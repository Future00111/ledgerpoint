import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {MemoryRouter} from 'react-router-dom';
import ProfitLossReport from '@/components/accounting/ProfitLossReport.jsx';
import {docPath} from '@/api/accountingDocuments.mjs';
import data from './report.json';

const root = createRoot(document.getElementById('root'));
flushSync(() => root.render(<MemoryRouter><ProfitLossReport data={data} company={{name:'Synthetic company'}}
  from="2026-10-01" to="2026-10-31" /></MemoryRouter>));
const revenue = document.querySelector('[aria-label="View revenue transactions"]');
flushSync(() => revenue.click());
const rows = [...document.querySelectorAll('tbody tr')];
const traced = data.posted_documents.every(doc => rows.some(row =>
  [...row.querySelectorAll('a')].some(link => link.textContent === doc.number && link.getAttribute('href') === docPath(doc.kind, doc.id))));
if (rows.length === 2 && traced && document.querySelector('tfoot').textContent.includes('£75.00')) {
  document.title = 'Credit trace passed';
}
