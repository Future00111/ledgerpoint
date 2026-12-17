import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { buildEmployeeIntent, employeeClient } from './employeeClient.mjs';

const blank = { name:'', payroll_number:'', start_date:'' };

export function EmployeeDirectory({ companyId, selectedId, onSelect, onDenied, disabled, client = employeeClient }) {
  const [rows, setRows] = useState([]);
  const [next, setNext] = useState(null);
  const [listLoading, setListLoading] = useState(false);
  const [listLoaded, setListLoaded] = useState(false);
  const [listError, setListError] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [intent, setIntent] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const listRequest = useRef(null);
  const saveRequest = useRef(null);
  const callbacks = useRef({ onDenied, onSelect });
  callbacks.current = { onDenied, onSelect };

  async function load(after = null) {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setListLoading(true);
    setListError('');
    try {
      const page = await client.list(companyId, after, controller.signal);
      if (controller.signal.aborted) return;
      setRows(previous => {
        const retained = after ? previous : [];
        return [...new Map([...retained, ...page.employees].map(row => [row.id, row])).values()];
      });
      setNext(page.next);
      setListLoaded(true);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error?.status === 401 || error?.status === 403) callbacks.current.onDenied();
      else setListError('Employees could not be loaded. Try again.');
    } finally {
      if (!controller.signal.aborted) { listRequest.current = null; setListLoading(false); }
    }
  }

  useEffect(() => () => { listRequest.current?.abort(); saveRequest.current?.abort(); }, [companyId, client]);

  async function save(event) {
    event.preventDefault();
    if (saveRequest.current || disabled) return;
    let body;
    try { body = intent ?? buildEmployeeIntent(crypto.randomUUID(), form); }
    catch {
      setSaveError('Check the employee name, payroll ID and start date. Payroll IDs use letters, numbers, hyphens or underscores.');
      return;
    }
    const controller = new AbortController();
    saveRequest.current = controller;
    setIntent(body);
    setSaving(true);
    setSaveError('');
    setSaveMessage('');
    try {
      const saved = await client.create(companyId, body, controller.signal);
      if (controller.signal.aborted) return;
      listRequest.current?.abort();
      setListLoading(false);
      setRows(previous => [...previous.filter(row => row.id !== saved.id), saved]);
      callbacks.current.onSelect(saved);
      setAdding(false);
      setForm(blank);
      setIntent(null);
      setSaveMessage('Employee saved.');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error?.status === 401 || error?.status === 403) callbacks.current.onDenied();
      else if (error?.code === 'SENSITIVE_REQUEST_CONFLICT' && error.status === 409) {
        setIntent(null);
        setSaveError('That payroll ID is already in use. Choose a different payroll ID.');
      } else if (error?.code === 'SENSITIVE_REQUEST_INVALID' && error.status === 400) {
        setIntent(null);
        setSaveError('Check the employee name, payroll ID and start date.');
      } else setSaveError('The save could not be confirmed. Retry the same request.');
    } finally {
      if (!controller.signal.aborted) { saveRequest.current = null; setSaving(false); }
    }
  }

  const selected = rows.find(row => row.id === selectedId);
  const ordered = [...rows].sort((a, b) => a.name.localeCompare(b.name) || a.payroll_number.localeCompare(b.payroll_number));
  return <section className="workspace-card space-y-4 p-4 sm:p-6" aria-labelledby="employees-heading">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="employees-heading" className="text-lg font-semibold">Employees</h2>
      {!adding && <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={disabled} onClick={() => { setAdding(true); setSaveMessage(''); }}>Add employee</Button>
        <Button type="button" variant="outline" disabled={disabled || listLoading || saving} onClick={() => load()}>
          {listLoaded ? 'Refresh employees' : 'Find employees'}
        </Button>
      </div>}
    </div>
    {adding && <form className="space-y-3" onSubmit={save} autoComplete="off">
      <fieldset className="space-y-3" disabled={Boolean(intent) || disabled}>
        <legend className="sr-only">New employee details</legend>
        <label className="block space-y-1 text-sm">Employee name<Input required maxLength={120} value={form.name}
          onChange={event => setForm({ ...form, name:event.target.value })} /></label>
        <label className="block space-y-1 text-sm">Payroll ID<Input required maxLength={32} value={form.payroll_number}
          onChange={event => setForm({ ...form, payroll_number:event.target.value })} /></label>
        <label className="block space-y-1 text-sm">Employment start date<Input type="date" required min="1900-01-01" max="2199-12-31" value={form.start_date}
          onChange={event => setForm({ ...form, start_date:event.target.value })} /></label>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving || disabled}>{saving ? 'Saving employee…' : intent ? 'Retry employee save' : 'Save employee'}</Button>
        {!intent && <Button type="button" variant="outline" disabled={disabled}
          onClick={() => { setAdding(false); setForm(blank); setSaveError(''); }}>Cancel</Button>}
      </div>
    </form>}
    {saveError && <p role="alert">{saveError}</p>}
    {saveMessage && <p role="status">{saveMessage}</p>}
    {listError && <p role="alert">{listError}</p>}
    {listLoading && <p className="text-sm" role="status">Loading employees…</p>}
    {ordered.length > 0 ? <label className="block space-y-1 text-sm">Employee for pay record
      <select className="block h-11 w-full rounded-md border bg-background px-3" value={selected?.id ?? ''}
        onChange={event => onSelect(rows.find(row => row.id === event.target.value) ?? null)} disabled={disabled || saving}>
        <option value="">Select by name</option>
        {ordered.map(row => <option key={row.id} value={row.id}>{row.name} · {row.payroll_number}</option>)}
      </select></label> : listLoaded && !listError && !listLoading && <p className="text-sm text-muted-foreground">No employees have been added to this company.</p>}
    {selected && <p className="text-sm text-muted-foreground">Employment start date <time dateTime={selected.start_date}>{selected.start_date}</time></p>}
    {next && <Button type="button" variant="outline" disabled={disabled || listLoading || saving} onClick={() => load(next)}>Load more employees</Button>}
  </section>;
}
