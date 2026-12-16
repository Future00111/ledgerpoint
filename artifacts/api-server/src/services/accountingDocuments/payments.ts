import { assertAfterSupplierReversals } from './supplierCreditReversal';
import { randomUUID } from 'node:crypto';
import { conditionalPaymentSnapshot, observePaymentOutcome, assertConditionalPaymentMutation } from './conditionalDiscount';
import { hasConditionalCompensationAuthority } from './conditionalCompensation';
import { isCompanyRole } from '../../security/roles';
import { canWriteDraft, fail, uuid } from '../financialDrafts/contract';
import { postCanonicalJournal, postCanonicalJournalInTransaction, roleHasAccountingCapability, type CanonicalLineDraft, type CanonicalPostingDependencies, type DatabaseTransaction, type LockedAuthority } from '../accounting/canonicalPosting';
import { scope, transact, exactFields, supportedCompany, hash, queryAdapter, type Queryable } from './core';
import { companyChart } from './accounts';
import { allocated, appliedTo, allocationSign, unappliedEffect, paymentEvents, documentOpen, syncSettlementProjection } from './settlement';

const roles=['bank','customer_credit','supplier_prepayment'];
const types:Record<string,string[]>= {bank:['asset','assets'],customer_credit:['liability','liabilities'],supplier_prepayment:['asset','assets']};
const validDate=(value:unknown):value is string=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const amount=(value:unknown)=>{
  if(typeof value!=='string'||!/^\d{1,16}$/.test(value)||BigInt(value)<=0n) fail(422,'POSITIVE_PENCE_REQUIRED');
  return BigInt(value as string).toString();
};
async function configuration(q:Queryable,company:string,lock=false) {
  return (await q.query(`SELECT * FROM accounting_payment_configuration WHERE company_id=$1${lock?' FOR UPDATE':''}`,[company])).rows[0]??null;
}
async function validateMappings(q:Queryable,company:string,mappings:any) {
  exactFields(mappings,roles);
  const ids=roles.map(r=>uuid(mappings[r]));
  if(new Set(ids).size!==3) fail(422,'PAYMENT_ACCOUNTS_MUST_DIFFER');
  const accounts=(await q.query('SELECT * FROM chart_of_accounts WHERE company_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[company,ids])).rows;
  const config=(await q.query('SELECT mappings FROM accounting_company_configuration WHERE company_id=$1',[company])).rows[0];
  const historical=(await q.query(`SELECT DISTINCT m.value account_id FROM accounting_document_sources d,
    jsonb_each_text(d.posting_accounts) m WHERE d.company_id=$1 AND d.status='posted'`,[company])).rows;
  const openingBanks=(await q.query('SELECT bank_ledger_account_id FROM accounting_bank_openings WHERE company_id=$1',[company])).rows;
  const history=(await q.query(`SELECT DISTINCT source->>'bank_account_id' bank,source->>'pool_account_id' pool
    FROM accounting_payment_events WHERE company_id=$1`,[company])).rows;
  for(const role of roles) {
    const a=accounts.find(a=>a.id===mappings[role]);
    if(!a || a.is_active!==true || !types[role]!.includes(String(a.account_type).toLowerCase())) fail(422,'PAYMENT_ACCOUNT_INVALID',`/mappings/${role}`);
    if(Object.values(config?.mappings??{}).includes(a.id)||historical.some(h=>h.account_id===a.id)) fail(422,'PAYMENT_CONTROL_ACCOUNT_CONFLICT',`/mappings/${role}`);
    if(role!=='bank'&&openingBanks.some(o=>o.bank_ledger_account_id===a.id)) fail(422,'PAYMENT_CONTROL_ACCOUNT_CONFLICT',`/mappings/${role}`);
    if(history.some(h=>role==='bank'?h.pool===a.id:h.bank===a.id)) fail(422,'PAYMENT_HISTORICAL_ACCOUNT_CONFLICT',`/mappings/${role}`);
  }
  return accounts;
}
export async function savePaymentConfiguration(company:string,actor:string,body:unknown) {
  const b=exactFields(body,['revision','mappings']);
  return transact(async q=>{
    supportedCompany(await scope(q,company,actor,true,true));
    const old=await configuration(q,company,true);
    if((old?.revision??null)!==b.revision) fail(409,'REVISION_CONFLICT');
    await validateMappings(q,company,b.mappings);
    const next={revision:randomUUID(),mappings:b.mappings};
    await q.query(`INSERT INTO accounting_payment_configuration(company_id,revision,mappings) VALUES($1,$2,$3)
      ON CONFLICT(company_id) DO UPDATE SET revision=$2,mappings=$3`,[company,next.revision,next.mappings]);
    await q.query(`INSERT INTO accounting_payment_config_audit(id,company_id,actor_id,before_config,after_config)
      VALUES($1,$2,$3,$4,$5)`,[randomUUID(),company,actor,old,next]);
    return next;
  });
}
export async function paymentContext(company:string,actor:string) {
  return transact(async q=>{
    await scope(q,company,actor);
    const members=(await q.query('SELECT role,is_active FROM company_users WHERE company_id=$1 AND user_id=$2 ORDER BY id',[company,actor])).rows;
    const active=members.length===1 && members[0].is_active===true;
    const capabilities={configure_payments:canWriteDraft(members[0]?.role,active),
      review_payments:canWriteDraft(members[0]?.role,active),
      post_payments:active && roleHasAccountingCapability(members[0]?.role,'accounting.post')};
    return {capabilities,configuration:await configuration(q,company),accounts:await companyChart(q,company),
      customers:(await q.query('SELECT id,name FROM customers WHERE company_id=$1 ORDER BY name',[company])).rows,
      suppliers:(await q.query('SELECT id,name FROM suppliers WHERE company_id=$1 ORDER BY name',[company])).rows};
  });
}
export async function listPayments(company:string,actor:string) {
  return transact(async q=>{
    await scope(q,company,actor);const events=await paymentEvents(q,company);
    return events.filter(e=>e.kind==='payment').map(p=>{
      const related=events.filter(e=>e.id===p.id||e.payment_id===p.id);
      const allocationBalances=new Map<string,bigint>();
      for(const e of related) for(const a of e.allocations) allocationBalances.set(a.document_id,
        (allocationBalances.get(a.document_id)??0n)+allocationSign(e)*BigInt(a.amount_minor));
      return {...p,unapplied_minor:related.reduce((n,e)=>n+unappliedEffect(e),0n).toString(),
        allocated_minor:related.reduce((n,e)=>n+allocationSign(e)*allocated(e),0n).toString(),
        refunded_minor:related.filter(e=>e.kind==='refund').reduce((n,e)=>n+BigInt(e.amount_minor),0n).toString(),
        reversed:related.some(e=>e.kind==='reversal'),
        allocation_balances:[...allocationBalances].map(([document_id,n])=>({document_id,amount_minor:n.toString()})),events:related};
    });
  },true);
}
/** Existing immutable events and their canonical effects are the only receipt authority. */
async function paymentRecoveryAccess(q:Queryable,company:string,actor:string) {
  await scope(q,company,actor);
  const membership=(await q.query('SELECT role FROM company_users WHERE company_id=$1 AND user_id=$2',[company,actor])).rows[0];
  if(!isCompanyRole(membership?.role)) fail(403,'CAPABILITY_DENIED');
}
const paymentReceiptQuery=`SELECT e.id,e.source,e.actor_id,e.request_hash,e.kind,e.party_type,e.reference,e.amount_minor::text,
  to_char(e.effective_date,'YYYY-MM-DD') effective_date,e.created_at recorded_at,
  j.source_revision,j.id verified_journal_id,p.id verified_effect_id FROM accounting_payment_events e
  LEFT JOIN canonical_journal_entries j ON j.id=e.journal_id AND j.company_id=e.company_id
    AND j.source_id=e.id::text AND j.source_type='accounting_payment_event' AND j.status='posted'
    AND j.currency_code='GBP' AND j.posting_kind='party_'||e.kind
    AND j.economic_effect_id='payment-event:'||e.id::text AND j.source_evidence_hash=j.source_revision
  LEFT JOIN accounting_posting_effects p ON p.company_id=e.company_id AND p.journal_id=j.id
    AND p.source_type=j.source_type AND p.source_id=j.source_id AND p.posting_kind=j.posting_kind
    AND p.economic_effect_id=j.economic_effect_id AND p.idempotency_key='payment-event:'||e.id::text
    AND p.status='posted' AND p.source_revision=j.source_revision AND p.source_evidence_hash=j.source_evidence_hash`;
function verifiedPaymentReceipt(event:any) {
  if(!event.verified_journal_id || !event.verified_effect_id || event.source_revision!==hash(event.source) || event.source?.intent?.id!==event.id || hash(event.source?.intent)!==event.request_hash) fail(503,'PAYMENT_HISTORY_INVALID');
  return {status:'recorded',id:event.id,journal_id:event.verified_journal_id};
}
// Company lock is acquired first. Every decision below is a fresh READ COMMITTED
// statement after the attempt lock; read-only recovery snapshots never authorize writes.
async function lockPaymentAttempt(q:Queryable,company:string,actor:string,id:string) {
  const isolation=(await q.query('SHOW transaction_isolation')).rows[0]?.transaction_isolation;
  if(isolation!=='read committed') fail(503,'PAYMENT_ISOLATION_UNSUPPORTED');
  await scope(q,company,actor,true,true);
  const member=(await q.query('SELECT role FROM company_users WHERE company_id=$1 AND user_id=$2',[company,actor])).rows[0];
  if(!roleHasAccountingCapability(member?.role,'accounting.post')) fail(403,'CAPABILITY_DENIED');
  await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${company}:payment-attempt:${id}`]);
}
async function attemptRows(q:Queryable,company:string,id:string) {
  const admission=(await q.query('SELECT * FROM payment_attempt_admissions WHERE company_id=$1 AND request_id=$2',[company,id])).rows[0];
  const terminal=(await q.query('SELECT * FROM payment_attempt_no_effect WHERE company_id=$1 AND request_id=$2',[company,id])).rows[0];
  if(terminal && (!admission || terminal.actor_id!==admission.actor_id || terminal.request_hash!==admission.request_hash || terminal.review_hash!==admission.review_hash)) fail(503,'PAYMENT_HISTORY_INVALID');
  return {admission,terminal};
}
function bindAttempt(admission:any,actor:string,requestHash:string,reviewHash:string) {
  if(admission && (admission.actor_id!==actor || admission.request_hash!==requestHash || admission.review_hash!==reviewHash)) fail(409,'IDEMPOTENCY_CONFLICT');
}
async function canonicalAttempt(q:Queryable,company:string,id:string) {
  const event=(await q.query(paymentReceiptQuery+' WHERE e.company_id=$1 AND e.id=$2',[company,id])).rows[0];
  if(event) {
    const {admission,terminal}=await attemptRows(q,company,id);
    if(terminal || (admission && (admission.actor_id!==event.actor_id || admission.request_hash!==event.request_hash || admission.review_hash!==hash(event.source)))) fail(503,'PAYMENT_HISTORY_INVALID');
    return verifiedPaymentReceipt(event);
  }
  // An orphan journal/effect is corruption, never permission to release a fence.
  const orphan=(await q.query(`SELECT 1 FROM canonical_journal_entries WHERE company_id=$1 AND
    (source_id=$2 OR economic_effect_id=$3) UNION ALL SELECT 1 FROM accounting_posting_effects
    WHERE company_id=$1 AND (source_id=$2 OR economic_effect_id=$3 OR idempotency_key=$3) LIMIT 1`,[company,id,`payment-event:${id}`])).rowCount;
  if(orphan) fail(503,'PAYMENT_HISTORY_INVALID');
  return null;
}
async function fenceOtherAttempts(q:Queryable,company:string,actor:string,id:string) {
  const rows=(await q.query('SELECT request_id FROM payment_attempt_admissions WHERE company_id=$1 AND actor_id=$2 AND request_id<>$3 ORDER BY request_id',[company,actor,id])).rows;
  for(const row of rows) {
    const {terminal}=await attemptRows(q,company,row.request_id);
    const outcome=await canonicalAttempt(q,company,row.request_id);
    if(terminal && outcome) fail(503,'PAYMENT_HISTORY_INVALID');
    if(!outcome && !terminal) fail(409,'PAYMENT_ATTEMPT_UNRESOLVED');
  }
}
/** Explicit no-effect resolution fences delayed same-ID writers permanently. */
export async function terminatePaymentAttempt(company:string,actor:string,requestId:string,body:unknown) {
  const id=uuid(requestId),b=exactFields(body,['request_hash','review_hash']);
  return transact(async q=>{
    await q.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await lockPaymentAttempt(q,company,actor,id);
    const {admission,terminal}=await attemptRows(q,company,id);
    if(!admission || admission.actor_id!==actor) fail(404,'RESOURCE_NOT_FOUND');
    bindAttempt(admission,actor,b.request_hash,b.review_hash);
    const outcome=await canonicalAttempt(q,company,id);
    if(outcome){if(terminal) fail(503,'PAYMENT_HISTORY_INVALID');return outcome;}
    if(!terminal) await q.query(`INSERT INTO payment_attempt_no_effect(company_id,request_id,actor_id,request_hash,review_hash)
      VALUES($1,$2,$3,$4,$5)`,[company,id,actor,admission.request_hash,admission.review_hash]);
    return {status:'no_effect',id};
  });
}

/** A bounded actor-owned discovery read, never evidence that a missing attempt failed. */
export async function discoverPayments(company:string,actor:string) {
  return transact(async q=>{
    await paymentRecoveryAccess(q,company,actor);
    const pending=(await q.query(`SELECT a.request_id id,a.kind,a.party_type,a.reference,a.amount_minor::text,
      to_char(a.effective_date,'YYYY-MM-DD') effective_date,a.admitted_at FROM payment_attempt_admissions a
      WHERE a.company_id=$1 AND a.actor_id=$2 AND NOT EXISTS(SELECT 1 FROM accounting_payment_events e WHERE e.company_id=a.company_id AND e.id=a.request_id)
      AND NOT EXISTS(SELECT 1 FROM payment_attempt_no_effect t WHERE t.company_id=a.company_id AND t.request_id=a.request_id)
      ORDER BY a.admitted_at,a.request_id`,[company,actor])).rows.map(row=>({...row,status:'pending'}));
    const rows=(await q.query(paymentReceiptQuery+`
      WHERE e.company_id=$1 AND e.actor_id=$2 ORDER BY e.created_at DESC,e.id DESC LIMIT 101`,[company,actor])).rows;
    return {pending,receipts:rows.slice(0,100).map(event=>({...verifiedPaymentReceipt(event),kind:event.kind,
      party_type:event.party_type,reference:event.reference,amount_minor:event.amount_minor,
      effective_date:event.effective_date,recorded_at:event.recorded_at})),has_more:rows.length>100};
  },true);
}
/** A read never retries a command; an absent row may still be an in-flight commit. */
export async function recoverPayment(company:string,actor:string,requestId:string) {
  const id=uuid(requestId);
  return transact(async q=>{
    await paymentRecoveryAccess(q,company,actor);
    const event=(await q.query(paymentReceiptQuery+' WHERE e.company_id=$1 AND e.id=$2',[company,id])).rows[0];
    if(event) return verifiedPaymentReceipt(event);
    const {admission,terminal}=await attemptRows(q,company,id);
    if(admission?.actor_id!==actor) return {status:'unknown',id};
    if(terminal) await canonicalAttempt(q,company,id);
    return {status:terminal?'no_effect':'pending',id,request_hash:admission.request_hash,review_hash:admission.review_hash,
      kind:admission.kind,party_type:admission.party_type,reference:admission.reference,amount_minor:String(admission.amount_minor)};
  },true);
}

function intent(body:unknown) {
  const b=exactFields(body,['id','kind','party_type','party_id','payment_id','date','reference','amount_minor','allocations','review_token']);
  if(!['payment','allocation','unallocation','refund','reversal'].includes(b.kind)) fail(422,'PAYMENT_ACTION_INVALID');
  if(!['customer','supplier'].includes(b.party_type)) fail(422,'PARTY_TYPE_INVALID');
  if(!validDate(b.date)) fail(422,'DATE_INVALID');
  if(typeof b.reference!=='string'||!b.reference.trim()||b.reference.length>200) fail(422,'REFERENCE_REQUIRED');
  if(!Array.isArray(b.allocations)||b.allocations.length>100) fail(422,'ALLOCATIONS_INVALID');
  const allocations=b.allocations.map((v:any)=>{exactFields(v,['document_id','amount_minor']);return {document_id:uuid(v.document_id),amount_minor:amount(v.amount_minor)};})
    .sort((a:any,b:any)=>a.document_id.localeCompare(b.document_id));
  if(new Set(allocations.map((a:any)=>a.document_id)).size!==allocations.length) fail(422,'DUPLICATE_ALLOCATION');
  if(b.kind==='payment' && b.payment_id!=null) fail(422,'PAYMENT_PARENT_INVALID');
  return {id:uuid(b.id),kind:b.kind as string,party_type:b.party_type as string,party_id:uuid(b.party_id),
    payment_id:b.kind==='payment'?null:uuid(b.payment_id),date:b.date,reference:b.reference.trim(),
    amount_minor:amount(b.amount_minor),allocations};
}
async function plan(q:Queryable,company:string,actor:string,b:ReturnType<typeof intent>,tx?:DatabaseTransaction) {
  supportedCompany(await scope(q,company,actor,true,true));
  const party=(await q.query(`SELECT id,name FROM ${b.party_type==='customer'?'customers':'suppliers'} WHERE company_id=$1 AND id=$2`,[company,b.party_id])).rows[0];
  if(!party) fail(404,'RESOURCE_NOT_FOUND');
  const config=await configuration(q,company,true);
  if(!config) fail(422,'PAYMENT_SETUP_REQUIRED');
  await validateMappings(q,company,config.mappings);
  const periods=(await q.query(`SELECT *,start_date::text,end_date::text FROM accounting_document_periods
    WHERE company_id=$1 AND start_date<=$2::date AND end_date>=$2::date ORDER BY id FOR UPDATE`,[company,b.date])).rows;
  if(periods.length!==1||periods[0].status!=='OPEN') fail(409,'PERIOD_NOT_WRITABLE');
  const events=await paymentEvents(q,company);
  if(!hasConditionalCompensationAuthority(tx,company,actor,b)) await assertConditionalPaymentMutation(q,company,b);
  const parent=b.payment_id?events.find(e=>e.id===b.payment_id&&e.kind==='payment'):null;
  const related=parent?events.filter(e=>e.id===parent.id||e.payment_id===parent.id):[];
  if(b.payment_id && (!parent||parent.party_id!==b.party_id||parent.party_type!==b.party_type)) fail(404,'RESOURCE_NOT_FOUND');
  if(related.some(e=>e.kind==='reversal')) fail(409,'PAYMENT_ALREADY_REVERSED');
  if(b.kind==='reversal' && (await q.query('SELECT 1 FROM accounting_bank_active_matches WHERE company_id=$1 AND payment_id=$2 LIMIT 1',[company,b.payment_id])).rowCount)
    fail(409,'PAYMENT_BANK_MATCHED_REVERSAL_UNSUPPORTED');
  if(related.some(e=>e.effective_date>b.date)) fail(409,'DATE_PRECEDES_PAYMENT_ACTIVITY');
  const remainder=related.reduce((n,e)=>n+unappliedEffect(e),0n);
  const value=BigInt(b.amount_minor),sum=b.allocations.reduce((n:bigint,a:any)=>n+BigInt(a.amount_minor),0n);
  if(b.kind==='payment' && sum>value) fail(422,'ALLOCATION_EXCEEDS_PAYMENT');
  if(['allocation','unallocation'].includes(b.kind) && (sum!==value||sum===0n)) fail(422,'ALLOCATION_TOTAL_MISMATCH');
  if(['refund','reversal'].includes(b.kind) && b.allocations.length) fail(422,'REFUND_ALLOCATIONS_INVALID');
  if(['allocation','refund','reversal'].includes(b.kind) && value>remainder) fail(409,'AMOUNT_EXCEEDS_UNAPPLIED');
  if(b.kind==='reversal' && (remainder!==BigInt(parent.amount_minor)||value!==remainder||related.some(e=>e.kind==='refund')))
    fail(409,'UNALLOCATE_BEFORE_REVERSAL');
  const customer=b.party_type==='customer';
  const creditRole=customer?'customer_credit':'supplier_prepayment';
  // Existing unapplied cash keeps the control account captured by its original
  // receipt/payment, even when later configuration chooses a different account.
  const poolAccount=parent?.source.pool_account_id??config.mappings[creditRole];
  const bankAccount=b.kind==='reversal'?parent.source.bank_account_id:config.mappings.bank;
  const lines:CanonicalLineDraft[]=[];
  const add=(id:string,n:bigint,debit:boolean,ref:string)=>{
    if(n) lines.push({accountId:id,debitMinor:debit?n.toString():'0',creditMinor:debit?'0':n.toString(),currencyCode:'GBP',sourceLineRef:ref,taxCode:null});
  };
  const openStates:any[]=[];
  for(const a of b.allocations) {
    const d=await documentOpen(q,company,a.document_id,events);
    if(d.party_id!==b.party_id || d.kind!==(customer?'sales_invoice':'purchase_bill')) fail(422,'ALLOCATION_PARTY_MISMATCH');
    await assertAfterSupplierReversals(q,company,d.id,b.date);
    if(d.posting_date>b.date) fail(409,'DATE_PRECEDES_DOCUMENT');
    if(d.latest_correction_date && d.latest_correction_date>b.date) fail(409,'DATE_PRECEDES_SETTLEMENT_ACTIVITY');
    // Do not let a backdated event invalidate a later allocation or credit.
    const later=(await q.query(`SELECT 1 FROM accounting_document_sources d JOIN canonical_journal_entries j ON j.id=d.journal_id
      WHERE d.company_id=$1 AND d.original_id=$2 AND d.status='posted' AND j.posting_date>$3::date LIMIT 1`,[company,d.id,b.date])).rowCount;
    if(later || events.some(e=>e.effective_date>b.date && e.allocations.some((x:any)=>x.document_id===d.id))) fail(409,'DATE_PRECEDES_SETTLEMENT_ACTIVITY');
    const n=BigInt(a.amount_minor),undo=b.kind==='unallocation';
    if(undo ? n>appliedTo(related,d.id) : n>BigInt(d.open_minor)) fail(409,undo?'UNALLOCATION_EXCEEDS_APPLIED':'ALLOCATION_EXCEEDS_OPEN_AMOUNT');
    add(d.posting_accounts[customer?'receivables':'payables'],n,undo?customer:!customer,d.id);
    openStates.push({id:d.id,revision:d.revision,open_minor:d.open_minor,applied_minor:parent?appliedTo(related,d.id).toString():'0',number:d.number});
  }
  if(b.kind==='payment') {add(bankAccount,value,customer,'cash');add(poolAccount,value-sum,!customer,'unapplied');}
  if(b.kind==='allocation') add(poolAccount,value,customer,'unapplied');
  if(b.kind==='unallocation') add(poolAccount,value,!customer,'unapplied');
  if(['refund','reversal'].includes(b.kind)) {add(poolAccount,value,customer,'unapplied');add(bankAccount,value,!customer,'cash');}
  const ids=[...new Set(lines.map(l=>l.accountId))];
  const accounts=(await q.query('SELECT id,company_id,code,name,account_type,is_active FROM chart_of_accounts WHERE company_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[company,ids])).rows;
  if(accounts.length!==ids.length||accounts.some(a=>a.is_active!==true)) fail(422,'PAYMENT_ACCOUNT_INVALID');
  const conditionalSnapshot=['payment','allocation'].includes(b.kind)
    ?{conditional_binding_snapshot:await conditionalPaymentSnapshot(q,company,b.party_type,b.party_id,b.kind,parent,b.allocations)}:{};
  const source={...conditionalSnapshot,intent:b,lines,bank_account_id:bankAccount,pool_account_id:poolAccount,party_name:party.name,
    configuration_revision:config.revision,period_id:periods[0].id,open_states:openStates,
    parent_remainder_minor:remainder.toString(),parent_events:related.map(e=>e.id),accounts};
  return {source,review_token:hash(source),lines,period:periods[0],configuration:config,party_name:party.name,
    allocated_minor:sum.toString(),unapplied_minor:(b.kind==='payment'?value-sum:remainder+unappliedEffect({...b,allocations:b.allocations})).toString()};
}
export async function previewPaymentInTransaction(q:Queryable,company:string,actor:string,body:unknown,tx?:DatabaseTransaction) {
  return plan(q,company,actor,intent(body),tx);
}
export async function previewPayment(company:string,actor:string,body:unknown) {
  const b=intent(body);return transact(q=>plan(q,company,actor,b));
}
class Replayed extends Error {constructor(public data:any){super('Payment event already recorded');}}
export async function postPayment(company:string,actor:string,body:unknown,testHook?:(tx:DatabaseTransaction)=>Promise<void>,existingTransaction?:DatabaseTransaction,afterAdmission?:()=>Promise<void>) {
  const b=intent(body),expected=(body as any).review_token;
  if(typeof expected!=='string'||!/^sha256:[a-f0-9]{64}$/.test(expected)) fail(428,'PAYMENT_REVIEW_REQUIRED');
  const requestHash=hash(b);
  // Admission read only supplies the command envelope. Locked calculation below
  // is the authority. Retries are checked before recalculating spent remainders.
  const admission=async(q:Queryable)=>{
    if(!existingTransaction) await q.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await lockPaymentAttempt(q,company,actor,b.id);
    const {admission:held,terminal}=await attemptRows(q,company,b.id);
    bindAttempt(held,actor,requestHash,expected);
    if(terminal) fail(409,'PAYMENT_ATTEMPT_TERMINATED');
    const prior=(await q.query('SELECT * FROM accounting_payment_events WHERE company_id=$1 AND id=$2',[company,b.id])).rows[0];
    if(prior){if(prior.request_hash!==requestHash || prior.actor_id!==actor || hash(prior.source)!==expected) fail(409,'IDEMPOTENCY_CONFLICT');await canonicalAttempt(q,company,b.id);return {replayed:prior};}
    await canonicalAttempt(q,company,b.id);
    if(!existingTransaction) await fenceOtherAttempts(q,company,actor,b.id);
    const p=await plan(q,company,actor,b,existingTransaction);if(p.review_token!==expected) fail(409,'PAYMENT_REVIEW_STALE');
    if(!existingTransaction && !held) await q.query(`INSERT INTO payment_attempt_admissions
      (company_id,request_id,actor_id,request_hash,review_hash,kind,party_type,reference,effective_date,amount_minor)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[company,b.id,actor,requestHash,expected,b.kind,b.party_type,b.reference,b.date,b.amount_minor]);
    return {plan:p};
  };
  const initial=existingTransaction?await admission(queryAdapter(existingTransaction)):await transact(admission);
  if(initial.replayed) return observePaymentOutcome({status:'duplicate',id:b.id,journal_id:initial.replayed.journal_id},company,actor,b.id,b.kind,!!existingTransaction);
  if(!existingTransaction) await afterAdmission?.();
  const first=initial.plan!;let current=first,transaction:DatabaseTransaction;
  const authority=<T>(value:T,keys:string[],token:string):LockedAuthority<T>=>({authority:value,recordKeys:keys,
    capturedToken:{revision:token},lockMode:'FOR UPDATE',transactionBound:true,
    validateCurrent:({command,companyId})=>companyId===company&&command.sourceRevision===expected&&command.sourceEvidenceHash===expected&&current.review_token===expected
      ?{ok:true}:{ok:false,code:'transaction_contract_invalid',message:'Reviewed payment state changed.'}});
  const deps:CanonicalPostingDependencies={
    sourceProvider:{async lockForPosting(_command,tx){
      transaction=tx;const q=queryAdapter(tx);await lockPaymentAttempt(q,company,actor,b.id);
      const {admission:held,terminal}=await attemptRows(q,company,b.id);
      bindAttempt(held,actor,requestHash,expected);
      if(terminal) fail(409,'PAYMENT_ATTEMPT_TERMINATED');
      const prior=(await q.query('SELECT * FROM accounting_payment_events WHERE company_id=$1 AND id=$2',[company,b.id])).rows[0];
      if(prior){if(prior.request_hash!==requestHash || prior.actor_id!==actor || hash(prior.source)!==expected) fail(409,'IDEMPOTENCY_CONFLICT');await canonicalAttempt(q,company,b.id);throw new Replayed({status:'duplicate',id:b.id,journal_id:prior.journal_id});}
      await canonicalAttempt(q,company,b.id);
      current=await plan(q,company,actor,b,tx);if(current.review_token!==expected) fail(409,'PAYMENT_REVIEW_STALE');
      return authority({companyId:company,sourceType:'accounting_payment_event',sourceId:b.id,status:'reviewed',isPostable:true,
        sourceRevision:expected,evidenceHash:expected},[`companies:${company}`,`accounting_payment_event:${b.id}`],expected);
    }},
    contextProvider:{async lockForPosting(){
      return authority({companyId:company,financialYearId:current.period.financial_year_id,accountingPeriodId:current.period.id,
        periodStatus:'OPEN',configurationVersionId:current.configuration.revision,currencyCode:'GBP',
        accounts:Object.fromEntries(current.source.accounts.map(a=>[a.id,{id:a.id,companyId:company,isActive:a.is_active,isEligible:true,currencyCode:'GBP'}])),
        metadata:{source_revision:expected,source_evidence_hash:expected,business_accounting_basis:'accrual',payment_kind:b.kind}},
        [`accounting_document_periods:${current.period.id}`,`accounting_payment_configuration:${company}`],current.configuration.revision);
    }},lineBuilder:{async build(){return current.lines;}},
    hooks:{afterJournalInsert:async({journal})=>{
      await testHook?.(transaction!);
      await queryAdapter(transaction!).query(`INSERT INTO accounting_payment_events
        (id,company_id,party_id,party_type,kind,payment_id,effective_date,reference,amount_minor,allocations,request_hash,source,journal_id,actor_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [b.id,company,b.party_id,b.party_type,b.kind,b.payment_id,b.date,b.reference,b.amount_minor,JSON.stringify(b.allocations),requestHash,JSON.stringify(current.source),journal.id,actor]);
      for(const a of b.allocations) await syncSettlementProjection(queryAdapter(transaction!),company,a.document_id);
    }}
  };
  try {
    const post=existingTransaction?(command:any,deps:CanonicalPostingDependencies)=>postCanonicalJournalInTransaction(existingTransaction,command,deps):postCanonicalJournal;
    const result=await post({principal:{kind:'user',userId:actor,requestedCompanyId:company},requestedCompanyId:company,
      sourceType:'accounting_payment_event',sourceId:b.id,sourceRevision:expected,sourceEvidenceHash:expected,sourceStatus:'reviewed',
      postingKind:`party_${b.kind}`,economicEffectId:`payment-event:${b.id}`,idempotencyKey:`payment-event:${b.id}`,
      accountIds:[...new Set(first.lines.map(l=>l.accountId))],postingDate:b.date,configurationVersionId:first.configuration.revision,
      currencyCode:'GBP',description:`${b.party_type} ${b.kind}: ${b.reference}`,reference:b.reference},deps);
    return observePaymentOutcome({status:result.status,id:b.id,journal_id:result.journalId},company,actor,b.id,b.kind,!!existingTransaction);
  } catch(error){if(error instanceof Replayed)return observePaymentOutcome(error.data,company,actor,b.id,b.kind,!!existingTransaction);throw error;}
}
