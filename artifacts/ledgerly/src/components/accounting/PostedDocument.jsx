import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, FileText, ChevronDown, CheckCircle2 } from 'lucide-react';
import { KINDS, docPath } from '@/api/accountingDocuments.mjs';
import { Button } from '@/components/ui/button';
import { Money, StatusPill, SettlementPill, ErrorBox, SkeletonRows, JournalLink } from './AccountingUI';
import SupplierCreditReversal from './SupplierCreditReversal';
import DocumentPostingImpact from './DocumentPostingImpact';
import AwaitingCreditPanel from '@/features/creditRecovery/AwaitingCreditPanel';
import { SavedDiscountSummary } from '@/features/documentDiscounts/DiscountControls';
import { canPrepareCredit as canPrepareOrdinaryCredit, canApplyDiscount, isValidSettlementSnapshot, canPostDocuments, canEditDrafts, discountCreditPath } from '@/features/documentDiscounts/model.mjs';
import SourceAttachments from '@/features/documentIntake/SourceFiles';
import PageHeader from '@/components/workspace/PageHeader';
import DocumentCorrections from '@/features/documentCorrections/DocumentCorrections';
import ConditionalReplacementPanel from '@/features/conditionalReplacement/ConditionalReplacementPanel';
const date = v => v ? new Date(`${v}T12:00:00`).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : '—';
export default function PostedDocument(props) {
  if (props.kind === 'purchase_bill') return <AwaitingCreditPanel companyId={props.company.id} doc={props.doc}>
    {creditUI => <PostedDocumentLayout {...props} creditUI={creditUI} />}
  </AwaitingCreditPanel>;
  return <PostedDocumentLayout {...props} />;
}

function PostedDocumentLayout({ doc, kind, company, journal, settlement, openItem: rawOpenItem, error, creditUI = null, capabilities = null, sourceReturn = null, onReversalSaved, onCorrectionSaved }) {
  const invalidSettlement = rawOpenItem != null && !isValidSettlementSnapshot(rawOpenItem);
  const settlementError = settlement.error || (invalidSettlement ? { message: 'Settlement balance is unavailable. Reload before preparing a payment or credit.' } : null);
  const openItem = settlement.loading || settlementError ? null : rawOpenItem;
  const meta=KINDS[kind], source=doc.source, creditKind=kind==='sales_invoice' ? 'sales_credit_note' : 'supplier_credit_note';
  const hasBalance=openItem && BigInt(openItem.open_minor)>0n;
  const discountCredit = Boolean(source.discount_adjustment);
  const discounted = Boolean(source.discount);
  const originalDiscount = !discountCredit && meta.credit && Boolean(doc.tax_context?.original_discount);
  const canPrepareCredit = doc.status === 'posted' && doc.kind === kind && typeof doc.id === 'string' && doc.id.length > 0
    && openItem?.gross_minor === doc.money?.gross_pence
    && !error && !settlement.loading && !settlementError && canPrepareOrdinaryCredit(kind, openItem, capabilities);
  const canSettle = !meta.credit && hasBalance && !settlement.loading && !settlementError;
  const completed=openItem && BigInt(openItem.gross_minor)>0n ? Number((BigInt(openItem.gross_minor)-BigInt(openItem.open_minor))*100n/BigInt(openItem.gross_minor)) : 0;
  return <div className="workspace-page">
    <Link to={sourceReturn || meta.path} data-testid="button-back" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary"><ArrowLeft className="h-4 w-4" />{sourceReturn ? 'Source files' : meta.plural}</Link>
    <PageHeader eyebrow={meta.label} title={source.invoice_number} description={doc.party_name}
      context={<><StatusPill status="posted" /><JournalLink id={doc.journal_id} /></>}
      actions={<>
        {canSettle && canPostDocuments(capabilities) && <Button asChild className="min-h-11"><Link to={`/payments?party_type=${meta.party}&party_id=${doc.party_id}&document=${doc.id}`}>Record payment<ArrowRight /></Link></Button>}
        {canPrepareCredit && <Button asChild variant="outline" className="min-h-11"><Link to={`${KINDS[creditKind].path}/new?original=${doc.id}`}>Create credit note</Link></Button>}
        {creditUI?.action}
        {canPrepareCredit && canApplyDiscount(kind, openItem, capabilities) && <Button asChild variant="outline" className="min-h-11"><Link to={discountCreditPath(kind, doc.id)}>Apply discount</Link></Button>}
      </>} />
    <ErrorBox error={error} />
    {canPrepareCredit && !hasBalance && <p className="rounded-lg border p-4 text-sm">There is no unpaid balance to discount. Create a linked credit note, then review a refund separately. The original payment stays recorded; creating a credit does not move cash.</p>}
    {doc.correction_count > 0 && <p className="rounded-lg border bg-muted/30 p-4 text-sm">This document includes {doc.correction_count} recorded correction{doc.correction_count === 1 ? '' : 's'}. Original total: <Money value={doc.original_money?.gross_pence} />. Credits use the corrected amounts and preserve this history.</p>}
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_330px]">
      {meta.credit && <section className="workspace-panel p-5 xl:col-span-2" aria-label="Linked document outstanding balance">
        <h2 className="font-semibold">Original document outstanding balance</h2>
        <ErrorBox error={settlementError} onRetry={settlement.refresh} />
        {settlement.loading ? <SkeletonRows rows={1} /> : openItem
          ? <><p className="mt-2 text-2xl font-semibold"><Money value={openItem.open_minor} /></p><p className="text-sm text-muted-foreground">As at {date(settlement.to)}. Includes recorded corrections, credits and payments. This credit’s amount stays unchanged.</p></>
          : !settlementError && <p className="text-sm text-muted-foreground">Balance unavailable for this reporting date.</p>}
      </section>}
      <div className="space-y-6">
        <article className="workspace-panel" aria-label={`${meta.label} details`}>
          <div className="flex items-start justify-between gap-5 border-b bg-muted/25 p-5 sm:p-6"><div><span className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border bg-white text-primary"><FileText className="h-5 w-5" /></span><p className="text-lg font-semibold">{meta.label}</p><p className="mt-1 text-sm text-muted-foreground">{source.invoice_number}</p></div><div className="text-right"><p className="text-sm font-semibold">{company.name}</p><p className="mt-2 text-xs text-muted-foreground">{source.price_basis==='including_vat' ? 'Prices include VAT' : 'Prices exclude VAT'}</p></div></div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 p-6 text-sm sm:grid-cols-3 sm:p-8">
            <div><dt className="text-xs capitalize text-muted-foreground">{meta.party}</dt><dd className="mt-1.5 font-medium"><Link className="hover:text-primary hover:underline" to={meta.party==='customer' ? `/customers/${doc.party_id}` : '/suppliers'}>{doc.party_name}</Link></dd></div>
            <div><dt className="text-xs text-muted-foreground">Date</dt><dd className="mt-1.5">{date(source.issue_date)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Due date</dt><dd className="mt-1.5">{date(source.due_date)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Reference</dt><dd className="mt-1.5">{source.reference || '—'}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Payment terms</dt><dd className="mt-1.5">{source.payment_terms} days</dd></div>
            {meta.credit && <div><dt className="text-xs text-muted-foreground">Original document</dt><dd className="mt-1.5"><Link className="text-primary hover:underline" to={docPath(meta.original,doc.original_id)}>View original <span aria-hidden="true">↗</span></Link></dd></div>}
          </dl>
          {(discountCredit || discounted || originalDiscount) && <p className="border-y bg-primary/5 px-6 py-3 text-sm text-muted-foreground">{discountCredit ? "Discount credit: quantities and unit prices below are references from the original document. The line amounts show the allocated discount credit." : originalDiscount ? "Credit amounts use the original discounted prices." : "Line amounts below include the document discount shown in the totals."}</p>}
          <PostedLineCards doc={doc} creditUI={creditUI} discountCredit={discountCredit} originalDiscount={originalDiscount} discounted={discounted} />
          <div className="hidden overflow-x-auto md:block"><table className="workspace-table"><thead><tr><th>Description</th><th className="text-right">{discountCredit ? 'Original qty' : 'Qty'}</th><th className="text-right">{discountCredit ? 'Original unit price' : originalDiscount ? 'Unit price before original discount' : 'Unit price'}</th><th>VAT</th><th className="text-right">{discountCredit || originalDiscount ? 'Credit net' : discounted ? 'Net after discount' : 'Net'}</th>{creditUI && <th>Supplier credit</th>}</tr></thead><tbody>{source.line_items.map((l,i)=><tr key={i} data-testid={`row-line-${i}`}><td className="min-w-[180px] font-medium">{l.description}</td><td className="text-right tabular-nums">{l.quantity}</td><td className="whitespace-nowrap text-right tabular-nums">£{l.unit_price}</td><td className="text-xs text-muted-foreground">{doc.tax_context?.lines?.[i]?.label || l.tax_code}{doc.tax_context?.lines?.[i]?.rate != null && <span className="block mt-1">{doc.tax_context.lines[i].rate}%</span>}</td><td className="text-right"><Money value={doc.money?.lines?.[i]?.net_pence} /></td>{creditUI && <td className="min-w-[150px]">{creditUI.lineControl(i)}</td>}</tr>)}</tbody></table></div>
          <div className="grid gap-6 p-6 sm:grid-cols-2 sm:p-8"><div>{source.notes && <><h2 className="text-xs font-medium text-muted-foreground">Notes</h2><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{source.notes}</p></>}{meta.credit && <><h2 className="mt-4 text-xs font-medium text-muted-foreground">Reason for credit</h2><p className="mt-2 text-sm">{doc.reason}</p><p className="mt-2 text-xs text-muted-foreground">Effective {date(doc.effective_adjustment_date)}</p></>}</div><dl className="space-y-3 text-sm" data-testid="totals"><SavedDiscountSummary money={doc.money} /><div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd><Money value={doc.money.net_pence} /></dd></div><div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd><Money value={doc.money.vat_pence} /></dd></div><div className="flex justify-between border-t pt-4 text-xl font-semibold"><dt>Total</dt><dd><Money value={doc.money.gross_pence} /></dd></div></dl></div>
        </article>
        {!meta.credit && <section className="workspace-card p-6"><h2 className="font-semibold">Payments & credits</h2><p className="mt-1 text-xs text-muted-foreground">A clear history of changes to the outstanding balance.</p>{settlement.loading ? <div className="mt-4"><SkeletonRows rows={2} /></div> : openItem?.history?.length ? <ul className="mt-4 divide-y">{openItem.history.map((event,i)=><li key={`${event.id}-${i}`} className="flex flex-wrap items-center justify-between gap-3 py-4"><div><Link className="text-sm font-medium text-primary hover:underline" to={event.kind === 'financial_correction' ? `/accounting/journals/${encodeURIComponent(event.journal_id)}` : docPath(KINDS[event.kind] ? event.kind : 'accounting_payment_event', event.payment_id ?? event.id)}>{event.kind === 'financial_correction' ? 'Document correction' : event.number || 'Payment'}</Link><p className="mt-1 text-xs text-muted-foreground">{date(event.date)} · {KINDS[event.kind]?.label || ({financial_correction:'Amount corrected',payment:'Payment',allocation:'Balance allocated',unallocation:'Allocation removed'}[event.kind] || event.kind)}</p></div><div className="flex items-center gap-4"><Money value={event.amount_minor} className="text-sm font-medium" /><JournalLink id={event.journal_id} /></div></li>)}</ul> : <p className="mt-5 rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">{settlementError ? 'History could not be loaded.' : 'No payments or credit notes recorded.'}</p>}</section>}
        {!meta.credit && <DocumentCorrections key={`${company.id}:${doc.id}:${doc.revision}`} companyId={company.id} documentId={doc.id} onSaved={onCorrectionSaved} />}
        {!meta.credit && source.conditional_discount && <ConditionalReplacementPanel key={`${company.id}:${doc.id}`} companyId={company.id} doc={doc} kind={kind} canWrite={canEditDrafts(capabilities)} />}
        {creditUI?.panel}
        <SourceAttachments key={`${company.id}:${doc.id}`} companyId={company.id} documentId={doc.id} />
        <details className="workspace-card group p-5" data-testid="panel-accounts"><summary className="flex cursor-pointer list-none items-center justify-between text-sm font-medium">Accounting details<ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" /></summary><p className="mb-4 mt-2 text-xs text-muted-foreground">The original posting journal. Correction journals are listed separately in Corrections &amp; history.</p>{journal.status==='loading' ? <SkeletonRows rows={3} /> : journal.error ? <ErrorBox error={journal.error} /> : journal.data && <div className="overflow-x-auto"><table className="workspace-table"><thead><tr><th>Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead><tbody>{journal.data.lines.map((l,i)=><tr key={i} data-testid={`row-posted-line-${i}`}><td>{l.account_code} · {l.account_name}</td><td className="text-right">{l.debit_minor!=='0' && <Money value={l.debit_minor} />}</td><td className="text-right">{l.credit_minor!=='0' && <Money value={l.credit_minor} />}</td></tr>)}</tbody></table></div>}</details>
      </div>
      <aside className="space-y-4 xl:sticky xl:top-4">
        {!meta.credit ? <section className="workspace-hero p-6" aria-label="Settlement balance"><div className="flex items-center justify-between gap-2"><span className="eyebrow">Balance due</span><SettlementPill item={openItem} /></div><ErrorBox error={settlementError} onRetry={settlement.refresh} />{settlement.loading ? <SkeletonRows rows={2} /> : openItem ? <><p className="mb-2 mt-5 text-4xl font-semibold tracking-tight"><Money value={openItem.open_minor} /></p><p className="text-xs text-muted-foreground">As at {date(settlement.to)}</p><div className="mb-5 mt-5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true"><div className="h-full rounded-full bg-primary" style={{width:`${Math.max(0,Math.min(100,completed))}%`}} /></div><dl className="space-y-3 text-sm">{[[doc.correction_count ? 'Current total' : 'Original total',openItem.gross_minor],['Payments',openItem.paid_minor],['Credit notes',openItem.credited_minor]].map(([label,value])=><div key={label} className="flex justify-between"><dt className="text-muted-foreground">{label}</dt><dd><Money value={value} /></dd></div>)}</dl></> : !settlementError && <p className="mt-4 text-sm text-muted-foreground">Outside the current reporting date.</p>}</section> : <section className="workspace-hero p-6"><span className="eyebrow">{doc.supplier_credit_reversal ? 'Original credit' : 'Credit applied'}</span><p className="mt-4 text-3xl font-semibold"><Money value={doc.money.gross_pence} /></p><p className="mt-3 text-sm leading-relaxed text-muted-foreground">{doc.supplier_credit_reversal ? 'This credit has been reversed.' : 'This credit reduces the original document’s balance. No cash payment was recorded.'}</p><Button asChild variant="outline" className="mt-5 w-full"><Link to={docPath(meta.original,doc.original_id)}>View original document<ArrowRight /></Link></Button></section>}
        {kind === 'supplier_credit_note' && <SupplierCreditReversal key={company.id+doc.id+doc.revision} companyId={company.id} doc={doc} canPost={canPostDocuments(capabilities)} onSaved={onReversalSaved}/>}
        <DocumentPostingImpact doc={doc} kind={kind} journal={journal} />
        <div className="flex items-start gap-2.5 px-2 text-xs leading-relaxed text-muted-foreground"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><p>Posted to your accounts. The original document is preserved; payments and credits are recorded separately.</p></div>
      </aside>
    </div>
  </div>;
}


/** Mobile rows retain the original array index used by supplier-credit selection. */
export function PostedLineCards({ doc, creditUI, discountCredit, originalDiscount, discounted }) {
  return <div className="divide-y border-y md:hidden" aria-label="Document items">{doc.source.line_items.map((line, index) => <section key={index} className="space-y-3 p-5" data-testid={`mobile-row-line-${index}`} aria-label={`Line ${index + 1}: ${line.description}`}>
    <h3 className="break-words font-medium">{line.description}</h3>
    <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-muted-foreground">{discountCredit ? 'Original qty' : 'Quantity'}</dt><dd className="mt-1 tabular-nums">{line.quantity}</dd></div><div><dt className="text-muted-foreground">{discountCredit ? 'Original unit price' : originalDiscount ? 'Unit price before original discount' : 'Unit price'}</dt><dd className="mt-1 tabular-nums">£{line.unit_price}</dd></div><div><dt className="text-muted-foreground">VAT</dt><dd className="mt-1">{doc.tax_context?.lines?.[index]?.label || line.tax_code}</dd></div><div><dt className="text-muted-foreground">{discountCredit || originalDiscount ? 'Credit net' : discounted ? 'Net after discount' : 'Net'}</dt><dd className="mt-1 font-medium"><Money value={doc.money?.lines?.[index]?.net_pence} /></dd></div></dl>
    {creditUI && <div className="rounded-lg bg-muted/40 px-3 py-3">{creditUI.lineControl(index)}</div>}
  </section>)}</div>;
}
