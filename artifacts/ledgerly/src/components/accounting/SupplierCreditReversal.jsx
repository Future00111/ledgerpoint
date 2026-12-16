import { useEffect, useRef, useState } from 'react';
import { accounting } from '@/api/accountingDocuments.mjs';
import { Button } from '@/components/ui/button';
import { ErrorBox, JournalLink } from './AccountingUI';

export default function SupplierCreditReversal({ companyId, doc, canPost, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [attempt, setAttempt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [journal, setJournal] = useState(null);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  const journalId = doc.supplier_credit_reversal?.journal_id ?? journal;
  if (journalId) return <section role="status" aria-label="Supplier credit reversed">
    <p>Supplier credit reversed</p><JournalLink id={journalId}/>
  </section>;
  if (!canPost || !doc.supplier_credit_reversal_available) return null;
  if (!editing) return <Button type="button" variant="outline" onClick={() => setEditing(true)}>Reverse supplier credit</Button>;
  async function confirm(event) {
    event.preventDefault();
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const body = attempt ?? {request_id:crypto.randomUUID(), date, reason:reason.trim()};
    setAttempt(body);
    setBusy(true);
    setError(null);
    try {
      const result = await accounting.reverseSupplierCredit(companyId,doc.id,doc.revision,body,controller.signal);
      if (controller.signal.aborted) return;
      if (result?.request_id !== body.request_id || result.credit_id !== doc.id || !result.reversal_journal_id)
        throw Error('The reversal receipt could not be verified. Retry the same request.');
      setJournal(result.reversal_journal_id);
      onSaved?.();
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err);
        if ([400,403,422].includes(err.status) || (err.status === 409 &&
          ['PERIOD_NOT_WRITABLE','DATE_PRECEDES_SETTLEMENT_ACTIVITY','SUPPLIER_CREDIT_REVERSAL_UNSUPPORTED','ACCOUNT_UNAVAILABLE','CONFIGURATION_CHANGED','REVISION_CONFLICT'].includes(err.code))) setAttempt(null);
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <form onSubmit={confirm} className="space-y-3" aria-label="Reverse supplier credit">
    <p>Reversing this credit restores its eligible amount to the original bill.</p>
    <label className="block">Reversal date<input type="date" required value={date} disabled={Boolean(attempt)} onChange={e=>setDate(e.target.value)}/></label>
    <label className="block">Reason for reversal<textarea required maxLength={500} value={reason} disabled={Boolean(attempt)} onChange={e=>setReason(e.target.value)}/></label>
    <Button type="submit" disabled={busy || !date || !reason.trim()}>{attempt ? 'Retry same reversal' : 'Confirm reversal'}</Button>
    {!attempt && <Button type="button" variant="outline" onClick={()=>setEditing(false)}>Cancel</Button>}
    <ErrorBox error={error}/>
  </form>;
}
