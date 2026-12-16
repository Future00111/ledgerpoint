import { useEffect, useRef, useState } from 'react';
import PageHeader from '@/components/workspace/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { payRecordsClient } from './client.mjs';
import { buildIntent, formatSalary, payrollPermissions } from './model.mjs';
import { PayExportButton } from './PayExportButton';
import { useSensitiveEntry } from './useSensitiveEntry';
import { RevisionReview } from './RevisionReview';
import { EmployeeDirectory } from '../records/EmployeeDirectory';
import { BankDetailsLookup } from './BankDetailsLookup';

const blankForm = () => ({ employee: '', date: '', salary: '' });

/** The same keyed boundary is used by the real route and disposable browser journey. */
export function PayRecordsWorkspace(props) {
  const { companyId, actorId, role } = props;
  if (actorId && props.companyLoadFailed) return <div className="workspace-page"><PageHeader title="Pay records" />
    <p role="alert">Your company access could not be loaded.</p>
    <Button variant="outline" onClick={props.onRefreshAccess}>Retry company access</Button></div>;
  if (!companyId) return <div className="workspace-page"><PageHeader title="Pay records" description="Choose a company to enter or look up annual pay." /></div>;
  if (!actorId || !payrollPermissions(role).read) return <div className="workspace-page"><PageHeader title="Pay records" />
    <p role="alert">Your current company role does not provide access to pay records.</p></div>;
  return <ScopedPayRecords key={JSON.stringify([actorId, companyId, role])} {...props} />;
}

function ScopedPayRecords({ companyId, companyName, actorId, role, client = payRecordsClient, bankClient, employeeClient, onRefreshAccess }) {
  const reviewRole = role === 'owner' || role === 'payroll_approver';
  const [serverReviewEnabled,setServerReviewEnabled] = useState(false);
  useEffect(() => {
    if (!reviewRole) return;
    const controller = new AbortController();
    async function discover() {
      try {
        const response = await fetch('/api/capabilities/pay-revision-review',{
          credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal
        });
        const enabled = response.status === 200 && (await response.json())?.enabled === true;
        if (!controller.signal.aborted) setServerReviewEnabled(enabled);
      } catch {
        if (!controller.signal.aborted) setServerReviewEnabled(false);
      }
    }
    discover();
    return () => controller.abort();
  },[reviewRole]);
  const canPrepare = payrollPermissions(role).prepare;
  const [chosenEmployee, setChosenEmployee] = useState(null);
  const { id, form, attempt, phase, lookupId, record, message, validation, busy, locked, save, lookup, fresh, update, changeLookup, denyAccess } =
    useSensitiveEntry({ companyId, role, client, canPrepare, blankForm, buildIntent, savedMessage: 'Pay record saved.' });
  const employee = chosenEmployee?.id === form.employee ? chosenEmployee : null;
  const selectEmployee = row => {
    setChosenEmployee(row);
    update('employee', row?.id ?? '');
  };
  return <div className="workspace-page">
    <PageHeader eyebrow="Payroll preparation" title="Pay records" context={companyName}
      description="Dated annual salaries in GBP. Payroll calculations and payments are not available here." />
    {message && <p className="rounded-xl border p-4 text-sm" role="status">{message}</p>}
    {validation && <p className="text-sm text-destructive" role="alert">{validation}</p>}
    {phase === 'blocked' && <div className="space-y-3 rounded-xl border p-4">
      <p role="alert">The record or your access could not be confirmed. Previous values have been cleared. This does not prove that a save failed. Check another record ID or refresh company access before entering pay.</p>
      {onRefreshAccess && <Button onClick={onRefreshAccess}>Refresh company access</Button>}
    </div>}
    {canPrepare && phase !== 'blocked' && <EmployeeDirectory companyId={companyId} client={employeeClient}
      selectedId={form.employee} onSelect={selectEmployee} onDenied={denyAccess} disabled={locked || busy} />}
    <div className={`grid gap-6${canPrepare && phase !== 'blocked' ? ' xl:grid-cols-2' : ''}`}>
      {canPrepare && phase !== 'blocked' && <section className="workspace-card space-y-4 p-4 sm:p-6" aria-labelledby="pay-entry-heading" aria-busy={busy}>
        <h2 id="pay-entry-heading" className="text-lg font-semibold">Enter annual pay</h2>
        {employee ? <p>Annual pay for <strong>{employee.name}</strong></p> :
          <p className="text-sm text-muted-foreground">Choose an employee above or use an existing employee reference.</p>}
        <form autoComplete="off" onSubmit={event => { event.preventDefault(); save(); }} className="space-y-4">
          {!employee && <label className="block space-y-1 text-sm">Employee reference<Input value={form.employee} onChange={event => update('employee', event.target.value)} disabled={locked} spellCheck={false} autoComplete="off" /></label>}
          <label className="block space-y-1 text-sm">Effective from<Input type="date" min="0001-01-01" max="9999-12-31" value={form.date} onChange={event => update('date', event.target.value)} disabled={locked} /></label>
          <label className="block space-y-1 text-sm">Annual salary (GBP)<Input inputMode="decimal" placeholder="48000.00" value={form.salary} onChange={event => update('salary', event.target.value)} disabled={locked} autoComplete="off" /></label>
          <p className="text-xs text-muted-foreground">Enter pounds and pence without commas. Currency is fixed to GBP.</p>
          <label className="block space-y-1 text-sm">Record ID<Input value={id} readOnly spellCheck={false} /></label>
          <p className="text-xs text-muted-foreground">Keep this ID for later lookup. Pay details clear when you leave, reload or switch company.</p>
          {phase === 'draft' && <Button type="submit" disabled={busy}>Save pay record</Button>}
          {phase === 'saving' && <Button disabled>Saving pay record…</Button>}
          {phase === 'uncertain' && <Button type="button" disabled={busy} onClick={save}>Retry same request</Button>}
          {['uncertain', 'conflict'].includes(phase) && <Button type="button" variant="outline" disabled={busy} onClick={() => lookup(attempt.id)}>Check saved record</Button>}
          {phase === 'conflict' && <Button type="button" variant="outline" disabled={busy} onClick={fresh}>Start a new entry</Button>}
          {phase === 'saved' && <Button type="button" variant="outline" disabled={busy} onClick={fresh}>Start another record</Button>}
        </form>
      </section>}
      <section className="workspace-card space-y-4 p-4 sm:p-6" aria-labelledby="pay-lookup-heading" aria-busy={busy}>
        <h2 id="pay-lookup-heading" className="text-lg font-semibold">Look up annual pay</h2>
        <form autoComplete="off" onSubmit={event => { event.preventDefault(); lookup(); }} className="space-y-3">
          <label className="block space-y-1 text-sm">Pay record ID<Input value={lookupId} onChange={event => changeLookup(event.target.value)} disabled={busy || ['uncertain', 'conflict'].includes(phase)} spellCheck={false} autoComplete="off" /></label>
          <Button type="submit" variant="outline" disabled={busy || ['uncertain', 'conflict'].includes(phase)}>Look up pay record</Button>
        </form>
        {canPrepare && phase === 'draft' && <OwnPayCreations companyId={companyId} role={role} client={client}
          busy={busy} onDenied={denyAccess} onSelect={target => { changeLookup(target); lookup(target); }} />}
        {record && <PayRecordDetails record={record} role={role} employeeName={record.employee_id === employee?.id ? employee?.name : null} />}
        {record && <PayExportButton key={record.id} companyId={companyId} record={record} role={role} client={client} onDenied={denyAccess} />}
      </section>
    </div>
    {serverReviewEnabled && phase !== 'blocked' && reviewRole && <RevisionReview companyId={companyId} onSessionExpired={denyAccess} />}
    {phase !== 'blocked' && <BankDetailsLookup companyId={companyId} actorId={actorId} role={role} client={bankClient} onSessionExpired={denyAccess} />}
  </div>;
}

function OwnPayCreations({ companyId, role, client, onSelect, onDenied, busy }) {
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function load(after) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError('');
    try {
      const result = await client.listOwn(companyId, role, after, controller.signal);
      if (!controller.signal.aborted) setPage(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err?.status === 401 || err?.status === 403) onDenied();
      else setError('Your saved entries could not be loaded. Try again.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return <div className="space-y-3">
    <Button type="button" variant="outline" disabled={busy || loading} onClick={() => load(null)}>Find my saved pay entries</Button>
    {error && <p role="alert">{error}</p>}
    {page && <div aria-label="My saved pay entries">
      {page.records.length === 0 && <p>No saved pay entries found for your account in this company.</p>}
      <ul>{page.records.map(row => <li key={row.id}><Button type="button" variant="outline" disabled={busy || loading}
        onClick={() => onSelect(row.id)}>View {row.effective_from} · {row.employee_id}</Button></li>)}</ul>
      {page.next && <Button type="button" variant="outline" disabled={busy || loading} onClick={() => load(page.next)}>Next entries</Button>}
    </div>}
  </div>;
}

export function PayRecordDetails({ record, role, employeeName }) {
  return <section className="space-y-3 rounded-xl border p-4" aria-label="Saved pay record">
    <h3 className="font-semibold">Saved pay record</h3>
    <dl className="space-y-3 text-sm">
      <div><dt className="text-muted-foreground">Record ID</dt><dd className="break-all">{record.id}</dd></div>
      <div><dt className="text-muted-foreground">Effective from</dt><dd>{record.effective_from}</dd></div>
      <div><dt className="text-muted-foreground">Annual salary (GBP)</dt><dd className="text-xl font-semibold tabular-nums">{formatSalary(record.annual_salary_pence)}</dd></div>
      {payrollPermissions(role).prepare && record.employee_id && <div><dt className="text-muted-foreground">{employeeName ? 'Employee' : 'Employee reference'}</dt><dd className="break-all">{employeeName || record.employee_id}</dd></div>}
    </dl>
  </section>;
}
