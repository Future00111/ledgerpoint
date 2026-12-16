// Disposable Chromium entry. Both mounts resolve membership and use the native HTTP pay client.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AuthProvider} from '@/lib/AuthContext';
import {CompanyProvider} from '@/lib/useCompany';
import PayRecords from './PayRecords';

const fixture = window.syntheticPayFixture;
const nativeFetch = window.fetch.bind(window);
let writes = 0;
window.fetch = async (url, options = {}) => {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin || !/^\/api\/companies(?:\/|$)/.test(target.pathname)) throw Error('Unexpected route');
  const headers = new Headers(options.headers);
  headers.set('x-test-actor', fixture.sessionActor);
  const response = await nativeFetch((target.pathname.slice('/api/companies'.length) || '/') + target.search, {...options, headers});
  if (options.method === 'POST') {
    writes++;
    if (!response.ok) throw Error('Creation failed');
    await response.text();
    throw Error('Lost response after commit');
  }
  return response;
};
function mount() {
  const root = createRoot(document.getElementById('root'));
  root.render(<AuthProvider><CompanyProvider><PayRecords /></CompanyProvider></AuthProvider>);
  return root;
}
async function wait(read) {
  for (let i = 0; i < 250; i++) {
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw Error('Timed out');
}
const button = name => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === name && !el.disabled);
const input = name => [...document.querySelectorAll('label')].find(el => el.textContent.includes(name))?.control;
function fill(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', {bubbles:true}));
  el.dispatchEvent(new Event('change', {bubbles:true}));
}
let stage = 'preparer entry';
async function exercise() {
  const first = mount();
  fill(await wait(() => input('Employee reference')), fixture.employee);
  fill(input('Effective from'), '2026-04-06');
  fill(input('Annual salary'), '45250.75');
  (await wait(() => button('Save pay record'))).click();
  await wait(() => button('Retry same request'));
  first.unmount();
  stage = 'fresh preparer discovery';
  mount();
  const find = await wait(() => button('Find my saved pay entries'));
  if (input('Pay record ID').value || input('Employee reference').value || input('Annual salary').value) throw Error('Fresh form retained input');
  find.click();
  (await wait(() => button('View 2026-04-06 · ' + fixture.employee))).click();
  const detail = await wait(() => document.querySelector('[aria-label="Saved pay record"]'));
  if (!detail.textContent.includes('£45,250.75') || !detail.textContent.includes(fixture.employee) || writes !== 1) throw Error('Unexpected recovery');
}
exercise().then(() => ({ok:true}), () => ({ok:false,stage})).then(result =>
  nativeFetch('/pay-ui-result', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(result)}));
