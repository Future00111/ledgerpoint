import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { ErrorBox, SkeletonRows, Money } from '@/components/accounting/AccountingUI';
import { allAcknowledged } from './model.mjs';
import { SourceCard } from './SourceFiles';
import { sourceOpenPath } from './presentation.mjs';

export function CaptureSourceReview({ capture, companyId, creditProposal, creditPrefilled }) {
  const [wide, setWide] = useState(false);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1280px)');
    const sync = () => setWide(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  const source = capture.source;
  const sourceDate = creditProposal?.document_date || source?.suggestions?.document_date;
  return <section className="workspace-panel" aria-label="Source review">
    <h2 className="hidden border-b px-5 py-4 font-semibold xl:block">Original document</h2>
    {capture.error && <div className="space-y-2 p-4"><ErrorBox error={capture.error} onRetry={capture.refresh} />{!source && <p className="text-sm text-muted-foreground">No fields have been extracted.</p>}</div>}
    {capture.loading && <div className="p-4"><SkeletonRows rows={2} /></div>}
    {source && <details className="group" open={wide || opened} onToggle={event => { if (!wide) setOpened(event.currentTarget.open); }}>
      <summary className="workspace-disclosure xl:hidden"><span>Open original<span className="block break-all text-xs font-normal text-muted-foreground">{source.filename}</span></span><ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 group-open:rotate-180" /></summary>
      <div className="space-y-3 border-t p-4 xl:border-t-0">
        <SourceCard source={source} companyId={companyId} compact showOriginal={wide || opened} />
        {sourceDate && <p className="text-sm text-muted-foreground">Source issue date: {sourceDate}</p>}
        {creditPrefilled && <p role="status" className="text-sm text-primary">Credit details prefilled and matched to the original bill. Check the details before saving.</p>}
        {creditProposal?.status === 'duplicate' && <p role="status" className="text-sm text-muted-foreground">A supplier credit with this number already exists. Check for a duplicate before saving.</p>}
        {creditProposal && creditProposal.status !== 'duplicate' && !creditPrefilled && <p className="text-sm text-muted-foreground">Check any unfilled credit details against the original.</p>}
        {source.document_id && <p className="text-sm">This file already has a linked document. <Link className="text-primary underline" to={sourceOpenPath(source)}>Open the existing document</Link>.</p>}
        {!capture.canManage && !source.document_id && <p className="text-sm text-muted-foreground">You can view the source. Preparing a draft requires editing permission.</p>}
      </div>
    </details>}
  </section>;
}

export function CaptureDraftActions({ capture, canEdit, invalid = false }) {
  if (!canEdit || !capture.canManage) return null;
  const reviewed = Boolean(capture.currentReview);
  const fields = [['source_reviewed', 'I checked the entered lines and totals against the source file.'], ['supplier_confirmed', 'I confirmed the supplier and document reference.'], ['tax_treatment_confirmed', 'I checked the VAT codes, price basis and VAT recovery treatment.']];
  return <section className="space-y-3" aria-label="Review source before saving">
    <Button type="submit" name="capture_action" value="review" variant={reviewed ? 'ghost' : 'default'} className="min-h-11 w-full sm:w-auto" disabled={capture.busy || invalid}>{capture.busy ? 'Working…' : reviewed ? 'Review details again' : 'Review details & totals'}</Button>
    {reviewed ? <><dl className="space-y-2 rounded-lg bg-muted/40 p-4" aria-label="Reviewed source totals">{[['Net', 'net_pence'], ['VAT', 'vat_pence'], ['Total', 'gross_pence']].map(([label, field]) => <div key={field} className="flex flex-wrap items-baseline justify-between gap-2"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="text-base font-semibold"><Money value={capture.currentReview.money?.[field]} /></dd></div>)}</dl><fieldset disabled={capture.busy} className="space-y-2 rounded-lg border p-3"><legend className="px-1 text-sm font-semibold">Confirm your review</legend>{fields.map(([field, label]) => <label key={field} className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm"><input type="checkbox" checked={capture.acknowledgements[field]} onChange={event => capture.acknowledge(field, event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-primary" /><span>{label}</span></label>)}</fieldset><Button type="submit" name="capture_action" value="save" className="min-h-11 w-full sm:w-auto" disabled={capture.busy || invalid || !allAcknowledged(capture.acknowledgements)}>Save linked draft</Button></> : <p className="text-sm text-muted-foreground">Review the current details to calculate authoritative totals. Any edit requires another review.</p>}
    <p className="text-xs text-muted-foreground">Saving links this file to a draft. You will review and post that saved draft separately.</p>
  </section>;
}
