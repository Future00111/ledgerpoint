import { fail, uuid } from '../financialDrafts/contract';
import { reverseCanonicalJournalInTransaction, roleHasAccountingCapability, withCanonicalPostingTransaction, type DatabaseTransaction } from '../accounting/canonicalPosting';
import { document, exactFields, hash, queryAdapter, scope, supportedCompany, type Queryable } from './core';
import { journalLines } from './documentJournal';
import { sameJournalLines } from './amendmentsMath';
import { configuration } from './configuration';
import { syncSettlementProjection } from './settlement';

const kind = 'ordinary_supplier_credit_reversal';
const prefix = 'supplier-credit-reversal:';
const evidence = (d:any) => hash({source:d.source,money:d.money,tax_context:d.tax_context,accounts:d.posting_accounts});

/** The canonical effect, relation and journal constitute the committed receipt. */
export async function ordinarySupplierCreditReversals(q:Queryable, company:string, credit:any) {
  if (credit.kind !== 'supplier_credit_note' || !credit.journal_id) return [];
  const rows = (await q.query(`SELECT j.id journal_id,j.posting_date::text effective_date,j.created_at,j.created_by_id actor_id,
      j.correction_reason reason,j.economic_effect_id identity,j.status,j.source_revision,j.source_evidence_hash,
      j.reversal_of_id,j.source_type,j.source_id,j.created_by_type,r.reason relation_reason,r.actor_id relation_actor,
      r.economic_effect_id relation_identity,r.idempotency_key relation_key,r.relation_type,
      e.idempotency_key effect_key,e.status effect_status,e.source_evidence_hash effect_hash,e.source_revision effect_revision
    FROM canonical_journal_entries j
    LEFT JOIN canonical_journal_relations r ON r.company_id=j.company_id AND r.related_journal_id=j.id AND r.original_journal_id=$2
    LEFT JOIN accounting_posting_effects e ON e.company_id=j.company_id AND e.journal_id=j.id
    WHERE j.company_id=$1 AND j.reversal_of_id=$2 AND j.posting_kind=$3`,[company,credit.journal_id,kind])).rows;
  if (!rows.length) return [];
  const r = rows[0], requestId = String(r.identity).slice(prefix.length);
  const lines = (await q.query('SELECT * FROM canonical_journal_lines WHERE company_id=$1 AND journal_entry_id=$2 ORDER BY line_number',[company,r.journal_id])).rows;
  const inverse = journalLines(credit).map(line => ({...line,debitMinor:line.creditMinor,creditMinor:line.debitMinor}));
  if (rows.length !== 1 || r.identity !== prefix + requestId || !/^[0-9a-f-]{36}$/.test(requestId) ||
      r.status !== 'posted' || r.source_type !== 'canonical_journal' || r.source_id !== credit.journal_id ||
      r.source_revision !== credit.revision || r.source_evidence_hash !== evidence(credit) ||
      r.created_by_type !== 'user' || r.relation_type !== 'reversal' || r.relation_reason !== r.reason ||
      r.relation_actor !== r.actor_id || r.relation_identity !== r.identity || r.relation_key !== r.identity ||
      r.effect_key !== r.identity || r.effect_status !== 'posted' || r.effect_hash !== r.source_evidence_hash ||
      r.effect_revision !== credit.revision || !sameJournalLines(lines,inverse)) fail(503,'SUPPLIER_CREDIT_REVERSAL_HISTORY_INVALID');
  return [{request_id:requestId,journal_id:r.journal_id,effective_date:r.effective_date,created_at:r.created_at,actor_id:r.actor_id,reason:r.reason}];
}

export async function assertAfterSupplierReversals(q:Queryable, company:string, bill:string, date:string) {
  const later = await q.query(`SELECT 1 FROM accounting_document_sources c JOIN canonical_journal_entries j
    ON j.company_id=c.company_id AND j.reversal_of_id=c.journal_id AND j.posting_kind=$3
    WHERE c.company_id=$1 AND c.original_id=$2 AND j.posting_date>$4::date LIMIT 1`,[company,bill,kind,date]);
  if (later.rowCount) fail(409,'DATE_PRECEDES_SETTLEMENT_ACTIVITY');
}

// The normal posted-credit form uses the paid-credit command even when every
// penny offsets the bill and the command releases no payment allocations.
function ordinaryOffsetOperation(op:any,company:string,credit:any) {
  const review=op.intent,result=op.result;
  if(!review || !result || ['purpose','conditional_admission','commercial_admission','conditional_credit_payload'].some(key=>key in review) ||
    review.intent?.request_id!==op.request_id || typeof review.intent.reason!=='string' ||
    review.document_id!==credit.id || review.original_id!==credit.original_id || review.original_kind!=='purchase_bill' ||
    review.revision!==credit.revision || review.date!==credit.source.issue_date ||
    review.credit_minor!==credit.money.gross_pence || review.offset_minor!==review.credit_minor || review.released_minor!=='0' ||
    !Array.isArray(review.releases) || review.releases.length || !Array.isArray(result.releases) || result.releases.length ||
    result.status!=='posted' || result.document_id!==credit.id || result.journal_id!==credit.journal_id || result.request_id!==op.request_id) return false;
  return op.request_hash===hash({company,actor:op.actor_id,id:credit.id,expected:credit.revision,
    request_id:op.request_id,reason:review.intent.reason,review_token:review.review_token,releases:[]});
}

async function eligible(q:Queryable, company:string, credit:any) {
  if (credit.kind!=='supplier_credit_note'||credit.status!=='posted'||!credit.original_id||
      credit.source.discount_adjustment||credit.adjustment_method!=='offset_outstanding') return false;
  const bill=await document(q,company,credit.original_id);
  if (bill.kind!=='purchase_bill'||bill.status!=='posted'||bill.party_id!==credit.party_id||
      bill.source.conditional_discount||credit.tax_context.original_revision!==bill.revision) return false;
  const sources=(await q.query(`SELECT id,source_id,source_type,source_revision,source_evidence_hash,status
    FROM canonical_journal_entries WHERE company_id=$1 AND id IN ($2,$3)`,[company,bill.journal_id,credit.journal_id])).rows;
  for(const d of [bill,credit]) {
    const j=sources.find(entry=>entry.id===d.journal_id);
    if(!j||j.status!=='posted'||j.source_type!==d.kind||j.source_id!==d.id||j.source_revision!==d.revision||
      j.source_evidence_hash!==evidence(d)) return false;
  }
  const related=await q.query(`SELECT 1 FROM canonical_journal_relations WHERE company_id=$1
    AND (original_journal_id IN ($2,$3) OR related_journal_id IN ($2,$3)) LIMIT 1`,[company,bill.journal_id,credit.journal_id]);
  if (related.rowCount) return false;
  if ((await q.query("SELECT to_regclass('public.accounting_paid_credit_operations') present")).rows[0].present) {
    const ops=(await q.query('SELECT * FROM accounting_paid_credit_operations WHERE company_id=$1 AND credit_id=$2',[company,credit.id])).rows;
    if(ops.length>1 || (ops.length===1 && !ordinaryOffsetOperation(ops[0],company,credit))) return false;
  }
  // Paid/allocated bills and legacy bank matches need their own reviewed cash workflow.
  const activity=await q.query(`SELECT 1 FROM purchase_bills WHERE company_id=$1 AND id=$2 AND amount_paid<>0
    UNION ALL SELECT 1 FROM accounting_payment_events WHERE company_id=$1 AND allocations @> jsonb_build_array(jsonb_build_object('document_id',$2::text))
    UNION ALL SELECT 1 FROM bank_transactions b WHERE company_id=$1 AND (to_jsonb(b)->>'linked_bill_id'=$2::text OR matched_record_id=$2::text) LIMIT 1`,[company,bill.id]);
  return !activity.rowCount;
}
async function mayReverse(q:Queryable, company:string, actor:string) {
  const role=(await q.query('SELECT role FROM company_users WHERE company_id=$1 AND user_id=$2 AND is_active=true',[company,actor])).rows[0]?.role;
  return roleHasAccountingCapability(role,'accounting.reverse') && roleHasAccountingCapability(role,'accounting.post');
}
export async function supplierCreditReversalView(q:Queryable,company:string,actor:string,credit:any) {
  if(credit.kind!=='supplier_credit_note'||credit.status!=='posted') return {};
  const [r]=await ordinarySupplierCreditReversals(q,company,credit);
  return {supplier_credit_reversal:r?{journal_id:r.journal_id,date:r.effective_date,reason:r.reason}:null,
    supplier_credit_reversal_available:!r && await mayReverse(q,company,actor) && await eligible(q,company,credit)};
}

export async function reverseSupplierCredit(company:string,actor:string,id:string,expected:string,body:unknown,hook?:(tx:DatabaseTransaction)=>Promise<void>) {
  const b=exactFields(body,['request_id','date','reason']),requestId=uuid(b.request_id).toLowerCase();
  if(typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>1000) fail(422,'SUPPLIER_CREDIT_REVERSAL_REASON_REQUIRED');
  if(typeof b.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.date)||!Number.isFinite(Date.parse(b.date+'T00:00:00Z'))||
    new Date(b.date+'T00:00:00Z').toISOString().slice(0,10)!==b.date) fail(422,'DATE_INVALID');
  const reason=b.reason.trim(),identity=prefix+requestId;
  return withCanonicalPostingTransaction(async tx=>{
    const q=queryAdapter(tx),c=await scope(q,company,actor,true,true);
    supportedCompany(c);
    if(!await mayReverse(q,company,actor)) fail(403,'CAPABILITY_DENIED');
    const credit=await document(q,company,id,true);
    if(credit.revision!==expected) fail(409,'REVISION_CONFLICT');
    const [prior]=await ordinarySupplierCreditReversals(q,company,credit);
    const result=(journal:string,status:string)=>({status,request_id:requestId,original_id:credit.original_id,credit_id:credit.id,reversal_journal_id:journal});
    if(prior) {
      if(prior.request_id!==requestId||prior.actor_id!==actor||prior.effective_date!==b.date||prior.reason!==reason) fail(409,'IDEMPOTENCY_CONFLICT');
      return result(prior.journal_id,'duplicate');
    }
    if((await q.query('SELECT 1 FROM accounting_posting_effects WHERE company_id=$1 AND idempotency_key=$2',[company,identity])).rowCount) fail(409,'IDEMPOTENCY_CONFLICT');
    if(!await eligible(q,company,credit)) fail(409,'SUPPLIER_CREDIT_REVERSAL_UNSUPPORTED');
    if(b.date<credit.source.issue_date) fail(409,'DATE_PRECEDES_SETTLEMENT_ACTIVITY');
    const latest=await q.query("SELECT 1 FROM accounting_document_sources WHERE company_id=$1 AND original_id=$2 AND status='posted' AND (source->>'issue_date')>$3 LIMIT 1",[company,credit.original_id,b.date]);
    if(latest.rowCount) fail(409,'DATE_PRECEDES_SETTLEMENT_ACTIVITY');
    await assertAfterSupplierReversals(q,company,credit.original_id,b.date);
    const config=await configuration(q,company,true);
    if(config.revision!==credit.mapping_revision) fail(409,'CONFIGURATION_CHANGED');
    const lines=(await q.query('SELECT * FROM canonical_journal_lines WHERE company_id=$1 AND journal_entry_id=$2 ORDER BY line_number',[company,credit.journal_id])).rows;
    if(!sameJournalLines(lines,journalLines(credit))) fail(503,'SUPPLIER_CREDIT_REVERSAL_HISTORY_INVALID');
    const period=(await q.query('SELECT * FROM accounting_document_periods WHERE company_id=$1 AND start_date<=$2::date AND end_date>=$2::date ORDER BY id FOR UPDATE',[company,b.date])).rows;
    if(period.length!==1||period[0].status!=='OPEN') fail(409,'PERIOD_NOT_WRITABLE');
    const reversal=await reverseCanonicalJournalInTransaction(tx,{principal:{kind:'user',userId:actor,requestedCompanyId:company},
      requestedCompanyId:company,originalJournalId:credit.journal_id,reason,postingDate:b.date,economicEffectId:identity,
      idempotencyKey:identity,postingKind:kind,configurationVersionId:credit.mapping_revision},{contextProvider:{async lockForPosting({accountIds}){
        const accounts=(await q.query('SELECT id,is_active FROM chart_of_accounts WHERE company_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[company,accountIds])).rows;
        if(accounts.length!==accountIds.length||accounts.some(a=>!a.is_active)) fail(409,'ACCOUNT_UNAVAILABLE');
        const p=period[0];
        return {authority:{companyId:company,financialYearId:p.financial_year_id,accountingPeriodId:p.id,periodStatus:'OPEN',
          configurationVersionId:config.revision,currencyCode:'GBP',accounts:Object.fromEntries(accounts.map(a=>[a.id,{id:a.id,companyId:company,isActive:true,isEligible:true,currencyCode:'GBP'}]))},
          recordKeys:[`accounting_document_periods:${p.id}`],capturedToken:{revision:expected},lockMode:'FOR UPDATE',transactionBound:true,
          validateCurrent:({command,companyId})=>companyId===company&&command.sourceRevision===expected&&command.sourceEvidenceHash===evidence(credit)&&command.postingDate===b.date
            ?{ok:true}:{ok:false,code:'transaction_contract_invalid',message:'Supplier credit changed.'}};
      }}});
    await syncSettlementProjection(q,company,credit.original_id);
    await hook?.(tx);
    return result(reversal.journalId,'posted');
  });
}
