import {createRoot} from 'react-dom/client';
import {BrowserRouter, Route, Routes} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import Form from '@/pages/AccountingDocumentForm.jsx';

const scope = window.syntheticCompany;
const find = selector => document.querySelector(selector);
const byTest = id => find('[data-testid="'+id+'"]');
async function until(label, read) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw Error(label + ': ' + document.body.innerText.slice(-1000));
}
function enter(id, value) {
  const field = document.getElementById(id);
  const proto = Object.getPrototypeOf(field);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value);
  field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', {bubbles:true}));
}
async function click(id) {
  (await until(id, () => byTest(id) && !byTest(id).disabled && byTest(id))).click();
}
async function saveAndPost(total) {
  await click('button-save');
  await until('saved document '+total, () => /\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(location.pathname) &&
    byTest('totals')?.textContent.includes(total) && byTest('button-post') && !byTest('button-post').disabled);
  await click('button-post');
  await click('button-confirm-posting');
  await until('posted journal', () => find('a[href*="/accounting/journals/"]') && !byTest('button-confirm-posting') && !byTest('button-save'));
  return location.pathname.split('/').pop();
}
async function run() {
  await until('customer selection', () => find('#party')?.options.length > 1);
  enter('party', scope.customer);
  enter('number', 'BROWSER-100');
  enter('issue', '2026-10-21');
  enter('basis', 'including_vat');
  enter('d0', 'Synthetic supply');
  enter('q0', '10');
  enter('p0', '10');
  enter('t0', 'STANDARD_20');
  const invoice = await saveAndPost('£100.00');
  (await until('linked credit action', () => [...document.links].find(a => a.textContent === 'Create credit note'))).click();
  await until('original loaded', () => find('#d0')?.value === 'Synthetic supply' && find('#reason'));
  enter('number', 'BROWSER-CREDIT-10');
  enter('effective', '2026-10-21');
  enter('reason', 'One unit credited');
  enter('q0', '1');
  const credit = await saveAndPost('£10.00');
  return {invoice, credit};
}
createRoot(find('#root')).render(<QueryClientProvider client={new QueryClient()}><BrowserRouter><Routes>
  <Route path="/invoices/:id" element={<Form kind="sales_invoice"/>}/>
  <Route path="/sales-credit-notes/:id" element={<Form kind="sales_credit_note"/>}/>
</Routes></BrowserRouter></QueryClientProvider>);
run().catch(error => ({error:error.message})).then(result => fetch('/result', {
  method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(result),
}));
