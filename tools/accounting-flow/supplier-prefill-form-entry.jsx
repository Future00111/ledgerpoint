import Inbox from "@/features/documentIntake/IntakeWorkspace.jsx";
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
async function run() {
  const network = window.fetch.bind(window);
  let replayCount = 0;
  window.fetch = async (url, options) => {
    const response = await network(url, options);
    if (options?.method === 'POST' && String(url).endsWith('/draft') && response.status === 201) {
      const retry = await network(url, options);
      const first = (await response.clone().json()).data;
      const again = (await retry.json()).data;
      if (retry.status !== 200 || !again.duplicate || first.source.document_id !== again.source.document_id) throw Error('Draft replay mismatch');
      replayCount++;
    }
    return response;
  };
  const names = ['SYN-PREFILL.pdf','SYN-PREFILL.jpg'];
  const files = new DataTransfer();
  for (const name of names) {
    const response = await fetch('/fixture-files/'+name);
    if (!response.ok) throw Error('Missing fixture '+name);
    files.items.add(new File([await response.blob()],name,{type:name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'}));
  }
  const input = await until('supplier upload',()=>find('input[aria-label="Choose source files"]'));
  const originals = Array.from(files.files);
  input.files = files.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
  await until("both uploaded originals", () => names.every(name =>
    find('article[aria-label="Source file '+name+'"]')));
  const ids = [];
  for (const [index, name] of names.entries()) {
    const row = await until(name,()=>find('article[aria-label="Source file '+name+'"]'));
    const action = index ? 'Prepare supplier credit' : 'Prepare bill';
    Array.from(row.querySelectorAll('a')).find(link=>link.textContent===action).click();
    const number = index ? 'LP-324' : 'LP-217';
    const sourceDate = index ? '2026-10-22' : '2026-10-21';
    await until('source suggestions', () => find('#number')?.value === number && find('#issue')?.value === sourceDate);
    if (!index) {
      enter('number','');
      enter('issue','2026-10-23');
      const previous = find('#number');
      mount();
      await until('edited date and cleared number survive form reload', () =>
        find('#number') && find('#number') !== previous && find('#number').value === '' &&
        find('#issue')?.value === '2026-10-23' && find('[aria-label="Source review"]')?.textContent.includes(sourceDate));
      enter('number', number);
    }
    if (index) {
      await until('original bill',()=>find('#original option[value="'+scope.prefillOriginal+'"]'));
      enter('original',scope.prefillOriginal);
      await until('original line',()=>find('#d0')?.value==='Synthetic ordinary supply');
      enter('effective','2026-10-23');
      enter('reason','One unit returned');
      enter('q0','1');
    } else {
      await until('supplier',()=>find('#party option[value="'+scope.customer+'"]'));
      enter('party',scope.customer);
      enter('issue','2026-10-23');
      enter('basis','including_vat');
      enter('d0','Synthetic supply');
      enter('q0','10');
      enter('p0','12');
      enter('t0','STANDARD_20');
    }
    const vat = byTest('checkbox-vat-eligible');
    if (vat && !vat.disabled && !vat.checked) vat.click();
    if (!find('[aria-label="Source review"]').textContent.includes(sourceDate)) throw Error('Lost source date after edit');
    const total = '£120.00';
    find('button[value="review"]').click();
    await until('review '+number,()=>find('[aria-label="Reviewed source totals"]')?.textContent.includes(total));
    const sourceId = new URLSearchParams(location.search).get('capture');
    const base = '/api/companies/' + scope.id;
    const source = (await (await fetch(base + '/document-intake/' + sourceId)).json()).data.source;
    if (source.document_id || replayCount !== index) throw Error('Review unexpectedly created a draft');
    const checks = document.querySelectorAll('[aria-label="Review source before saving"] fieldset input[type=checkbox]');
    if (checks.length !== 3) throw Error('Missing source confirmations');
    for (const box of checks) if (!box.checked) box.click();
    (await until('save linked draft',()=>find('button[value="save"]:enabled'))).click();
    await until('saved draft',()=>!location.pathname.endsWith('/new') && byTest('totals')?.textContent.includes(total));
    ids.push(location.pathname.split('/').pop());
    const download = await until('draft attachment '+name,()=>find('[aria-label="Source attachments"] button[aria-label="Download source file '+name+'"]'));
    let blobUrl;
    const captureDownload = event => {
      const link = event.target.closest('a[download]');
      if (link?.download === name) { blobUrl = link.href; event.preventDefault(); }
    };
    document.addEventListener('click',captureDownload);
    try {
      download.click();
      const bytes = await (await fetch(await until('download '+name,()=>blobUrl))).arrayBuffer();
      const hash = buffer => crypto.subtle.digest('SHA-256',buffer).then(value=>new Uint8Array(value).join(','));
      if (await hash(bytes) !== await hash(await originals[index].arrayBuffer())) throw Error('Original mismatch '+name);
    } finally { document.removeEventListener('click',captureDownload); }
    if (!index) byTest('button-back').click();
  }
  if (replayCount !== 2) throw Error('Missing draft replay');
  return {invoice:ids[0],credit:ids[1]};
}
const root = createRoot(find('#root'));
let generation = 0;
function mount() { root.render(<QueryClientProvider key={++generation} client={new QueryClient()}><BrowserRouter><Routes>
  <Route path="/documents" element={<Inbox companyId={scope.id}/>}/>
  <Route path="/bills/:id" element={<Form kind="purchase_bill"/>}/>
  <Route path="/supplier-credit-notes/:id" element={<Form kind="supplier_credit_note"/>}/>
</Routes></BrowserRouter></QueryClientProvider>); }
mount();
run().catch(error=>({error:error.message})).then(result=>fetch('/result',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(result),
}));
