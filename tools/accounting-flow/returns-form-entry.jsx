import {createRoot} from 'react-dom/client';
import {BrowserRouter, Route, Routes} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import Form from '@/pages/AccountingDocumentForm.jsx';

const find = selector => document.querySelector(selector);
const button = (label, root = document) => [...root.querySelectorAll('button:enabled')].find(el => el.textContent.trim() === label);
async function wait(label, read) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error(label + ': ' + document.body.innerText.slice(-1500));
}
function enter(id, value) {
  const el = document.getElementById(id);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', {bubbles:true}));
}
const row = description => find('article[aria-label="Credit for '+description+'"]');
async function run() {
  const stage = window.syntheticCompany.stage;
  if (stage === 'post') {
    for (const id of ['button-post','button-confirm-posting']) {
      (await wait(id, () => find('[data-testid="'+id+'"]:enabled'))).click();
    }
    await wait('posted journal', () => find('[data-testid="link-journal"]'));
    return;
  }
  if (stage === 'track') {
    (await wait('open selector', () => button('Select lines awaiting credit'))).click();
    for (const [index, description] of ['Brake caliper','Brake caliper surcharge'].entries()) {
      (await wait(description, () => find('input[aria-label="Select line '+(index+1)+': '+description+'"]'))).click();
      await wait('selected line', () => document.getElementById('claim-job-'+index));
      enter('claim-job-'+index,'JOB-001');
    }
    enter('claim-reason','Synthetic warranty return');
    enter('claim-return-reference','RN-TEST-001');
    (await wait('track both', () => button('Track 2 items'))).click();
    await wait('two awaiting claims', () => row('Brake caliper') && row('Brake caliper surcharge'));
    return;
  }
  (await wait('review caliper', () => row('Brake caliper') && button('Review match',row('Brake caliper')))).click();
  (await wait('confirm caliper', () => button('Confirm match',row('Brake caliper')))).click();
  for (const [name, balance] of [['Brake caliper','£30.00'],['Brake caliper surcharge','£24.00']]) {
    await wait(name+' remaining and references', () => {
      const claim = row(name);
      const remaining = [...(claim?.querySelectorAll('dt') ?? [])].find(el => el.textContent === 'Still waiting');
      return remaining?.nextElementSibling?.textContent === balance &&
        ['JOB-001','RN-TEST-001'].every(ref => claim.innerText.includes(ref));
    });
  }
}
createRoot(find('#root')).render(<QueryClientProvider client={new QueryClient()}><BrowserRouter><Routes>
  <Route path="/bills/:id" element={<Form kind="purchase_bill"/>}/>
  <Route path="/supplier-credit-notes/:id" element={<Form kind="supplier_credit_note"/>}/>
</Routes></BrowserRouter></QueryClientProvider>);
run().then(() => ({}), error => ({error:error.message})).then(body =>
  fetch('/result',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));
