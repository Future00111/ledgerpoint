import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {MemoryRouter} from 'react-router-dom';
import ProfitLossReport from '@/components/accounting/ProfitLossReport.jsx';
import data from './report.json';

const root = createRoot(document.getElementById('root'));
flushSync(() => root.render(<MemoryRouter><ProfitLossReport data={data} company={{name:'Synthetic company'}}
  from="2026-10-01" to="2026-10-31" /></MemoryRouter>));
const expected = {
  sales_invoice: ['/invoices/', '£83.33'],
  sales_credit_note: ['/sales-credit-notes/', '−£8.33'],
};
function checkDetail() {
  const detail = document.querySelector('[aria-label="Profit and loss transactions"]');
  if (!detail) return;
  const rows = [...detail.querySelectorAll('tbody tr')];
  const traced = data.posted_documents.every(doc => {
    const [prefix, amount] = expected[doc.kind];
    return rows.some(row => row.cells[3].textContent === amount &&
      [...row.querySelectorAll('a')].some(link => link.textContent === doc.number &&
        link.getAttribute('href') === prefix + doc.id));
  });
  if (rows.length === 2 && traced && detail.querySelector('tfoot').textContent.includes('£75.00')) {
    document.title = 'Credit trace passed';
    observer.disconnect();
  }
}
const observer = new MutationObserver(checkDetail);
observer.observe(document.getElementById('root'), {childList:true, subtree:true});
document.querySelector('[aria-label="View revenue transactions"]').click();
