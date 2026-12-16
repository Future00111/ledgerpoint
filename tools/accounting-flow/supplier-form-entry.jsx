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
async function click(id) {
  (await until(id, () => byTest(id) && !byTest(id).disabled && byTest(id))).click();
}
async function run() {
  const numbers = ['SYN-BILL-120','SYN-CREDIT-12'];
  const files = new DataTransfer();
  for (const number of numbers) {
    const name = number+'.pdf';
    const response = await fetch('/fixture-files/'+name);
    if (!response.ok) throw Error('Missing fixture '+name);
    files.items.add(new File([await response.blob()],name,{type:'application/pdf'}));
  }
  const input = await until('supplier upload',()=>find('input[aria-label="Choose source files"]'));
  const originals = Array.from(files.files);
  input.files = files.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
  await until("both uploaded originals", () => numbers.every(number =>
    find('article[aria-label="Source file '+number+'.pdf"]')));
  const ids = [];
  for (const [index, number] of numbers.entries()) {
    const name = number+'.pdf';
    const row = await until(name,()=>find('article[aria-label="Source file '+name+'"]'));
    const action = index ? 'Prepare supplier credit' : 'Prepare bill';
    Array.from(row.querySelectorAll('a')).find(link=>link.textContent===action).click();
    if (index) {
      await until('original bill',()=>find('#original option[value="'+ids[0]+'"]'));
      enter('original',ids[0]);
      await until('original line',()=>find('#d0')?.value==='Synthetic supply');
      enter('effective','2026-10-21');
      enter('reason','One unit returned');
      enter('q0','1');
    } else {
      await until('supplier',()=>find('#party option[value="'+scope.customer+'"]'));
      enter('party',scope.customer);
      enter('issue','2026-10-21');
      enter('basis','including_vat');
      enter('d0','Synthetic supply');
      enter('q0','10');
      enter('p0','12');
      enter('t0','STANDARD_20');
    }
    const vat = byTest('checkbox-vat-eligible');
    if (vat && !vat.disabled && !vat.checked) vat.click();
    enter('number',number);
    const total = index ? '£12.00' : '£120.00';
    find('button[value="review"]').click();
    await until('review '+number,()=>find('[aria-label="Reviewed source totals"]')?.textContent.includes(total));
    const checks = document.querySelectorAll('[aria-label="Review source before saving"] fieldset input[type=checkbox]');
    if (checks.length !== 3) throw Error('Missing source confirmations');
    for (const box of checks) if (!box.checked) box.click();
    (await until('save linked draft',()=>find('button[value="save"]:enabled'))).click();
    await until('saved draft',()=>!location.pathname.endsWith('/new') && byTest('totals')?.textContent.includes(total));
    await click('button-post');
    await click('button-confirm-posting');
    await until('posted '+number,()=>byTest('link-journal') && !byTest('button-save'));
    ids.push(location.pathname.split('/').pop());
    const download = await until('posted attachment '+name,()=>find('[aria-label="Source attachments"] button[aria-label="Download source file '+name+'"]'));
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
  return {invoice:ids[0],credit:ids[1]};
}
createRoot(find('#root')).render(<QueryClientProvider client={new QueryClient()}><BrowserRouter><Routes>
  <Route path="/documents" element={<Inbox companyId={scope.id}/>}/>
  <Route path="/bills/:id" element={<Form kind="purchase_bill"/>}/>
  <Route path="/supplier-credit-notes/:id" element={<Form kind="supplier_credit_note"/>}/>
</Routes></BrowserRouter></QueryClientProvider>);
run().catch(error=>({error:error.message})).then(result=>fetch('/result',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(result),
}));
