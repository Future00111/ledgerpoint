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
  if (stage === 'reverse') {
    (await wait('open reversal', () => button('Reverse supplier credit'))).click();
    const form = await wait('reversal form', () => find('form[aria-label="Reverse supplier credit"]'));
    const field = (selector,value) => {
      const input = form.querySelector(selector);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    };
    field('input[type="date"]','2026-10-20');
    field('textarea','First return credited in error');
    (await wait('submit early date', () => button('Confirm reversal'))).click();
    await wait('date rejection', () => form.innerText.includes('DATE_PRECEDES_SETTLEMENT_ACTIVITY') && !form.querySelector('input').disabled);
    field('input[type="date"]','2026-10-22');
    const nativeFetch = window.fetch;
    const attempts = [];
    window.fetch = async (url,options) => {
      if (options?.method !== 'POST' || !String(url).endsWith('/supplier-credit-reversals')) return nativeFetch(url,options);
      attempts.push(options.body);
      const response = await nativeFetch(url,options);
      if (attempts.length === 1 && response.ok) {
        await response.text();
        throw Error('Synthetic lost reversal receipt');
      }
      return response;
    };
    try {
      (await wait('confirm reversal', () => button('Confirm reversal'))).click();
      (await wait('retry after lost response', () => button('Retry same reversal'))).click();
      await wait('posted reversal', () => find('[aria-label="Supplier credit reversed"]'));
      if (attempts.length !== 2 || attempts[0] !== attempts[1]) throw Error('Reversal retry changed the command');
    } finally { window.fetch = nativeFetch; }
    return;
  }
  if (stage === 'post') {
    for (const id of ['button-post','button-confirm-posting']) {
      (await wait(id, () => find('[data-testid="'+id+'"]:enabled'))).click();
    }
    await wait('posted journal', () => find('[data-testid="link-journal"]'));
    return;
  }
  const reference = window.syntheticCompany.returnReference;
  if (reference) {
    const claimRow = () => [...document.querySelectorAll('article[data-testid^="credit-claim-"]')].find(el => el.innerText.includes(reference));
    if (stage === 'track') {
      (await wait('open return selector', () => button('Select lines awaiting credit'))).click();
      (await wait('select purchased line', () => find('input[aria-label^="Select line 1:"]'))).click();
      const quantity = await wait('selected quantity', () => document.getElementById('claim-quantity-0'));
      enter('claim-reason','Synthetic unit returned');
      if (reference === 'RETURN-002') {
        if (quantity.value !== '1') throw Error('Second return must default to the one unclaimed unit');
        const returnRef = document.getElementById('claim-return-reference');
        if (!returnRef.required || button('Track 1 item')) throw Error('Second return requires a new reference');
        enter('claim-return-reference','RETURN-001');
        if (button('Track 1 item')) throw Error('Prior return reference allowed');
      } else {
        if (quantity.value !== '2') throw Error('First return must offer both purchased units');
        enter('claim-quantity-0','1');
      }
      enter('claim-return-reference',reference);
      (await wait('track one unit', () => button('Track 1 item'))).click();
      await wait('reference saved',claimRow);
    } else {
      (await wait('review this return', () => claimRow() && button('Review match',claimRow()))).click();
      (await wait('confirm this return', () => button(stage === 'replace' ? 'Confirm replacement' : 'Confirm match',claimRow()))).click();
      await wait('receipt recorded', () => {
        const row = claimRow();
        const remaining = [...(row?.querySelectorAll('dt') ?? [])].find(el => el.textContent === 'Still waiting');
        return remaining?.nextElementSibling?.textContent === '£0.00' && row.innerText.includes('Quantity 1 · Received 1');
      });
      if (stage === 'replace') {
        if (!claimRow().innerText.toLowerCase().includes('revers') || !claimRow().innerText.toLowerCase().includes('replac'))
          throw Error('Missing reversal or replacement in first return history');
      }
    }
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
