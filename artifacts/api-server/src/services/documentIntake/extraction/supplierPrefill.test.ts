import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readSupplierCreditFields, readSupplierFields, supplierPrefill } from './supplierPrefill';

test('extracts the document number and source date from original PDF and JPEG bytes', async () => {
  for (const [name, media, number, date] of [
    ['SYN-PREFILL.pdf', 'application/pdf', 'LP-217', '2026-10-21'],
    ['SYN-PREFILL.jpg', 'image/jpeg', 'LP-324', '2026-10-22'],
  ] as const) {
    const bytes = await readFile('../../tools/accounting-flow/fixtures/' + name);
    assert.deepEqual(await supplierPrefill(bytes, media), { document_number: number, document_date: date });
  }
});

test('missing, conflicting and invalid fields stay blank independently', async () => {
  assert.equal(readSupplierFields('Credit note').document_number, '');
  assert.deepEqual(readSupplierFields('Invoice no. ABC-1\nIssue date: 31/02/2026'),
    { document_number: 'ABC-1', document_date: '' });
  assert.deepEqual(readSupplierFields('Invoice no. A\nInvoice no. B\nIssue date: 21/10/2026\nDue date: 22/11/2026'),
    { document_number: '', document_date: '2026-10-21' });
  assert.deepEqual(await supplierPrefill(Buffer.from('unreadable'), 'image/jpeg'),
    { document_number: '', document_date: '' });
});

const compactCredit = `Credit note
CN-1242
25 October 2026
Invoice no: SYN-BILL-120
Invoice date: 21 October 2026
Credit against SYN-BILL-120: 1 unit returned
Net GBP 10.00 VAT 20% GBP 2.00 Total GBP 12.00`;

test('compact credit keeps its own number and date alongside the original invoice labels', () => {
  assert.deepEqual(readSupplierCreditFields(compactCredit), {
    documentNumber: 'CN-1242', documentDate: '2026-10-25',
    evidence: { supplier: '', originalNumber: 'SYN-BILL-120', reason: '1 unit returned',
      lineItems: [{ description: '', quantity: '1', vatRate: '20' }], net: '1000', vat: '200', gross: '1200' },
  });
  assert.equal(readSupplierCreditFields(compactCredit.replace('CN-1242\n', ''))?.documentNumber, '');
  assert.equal(readSupplierCreditFields(compactCredit.replace('25 October 2026\n', ''))?.documentDate, '');
});

test('credit evidence requires consistent totals and an unambiguous identity', () => {
  for (const text of [
    compactCredit.replace('12.00', '13.00'),
    `${compactCredit}\nOriginal bill: SYN-BILL-OTHER`,
    `${compactCredit}\nCredit number: CN-OTHER`,
    `${compactCredit}\nCredit date: 26 October 2026`,
    `${compactCredit}\nSupplier:`,
  ]) assert.equal(readSupplierCreditFields(text)?.evidence, null);
});

test('labelled credits retain the supplier name and separate line quantities, prices and VAT rates', () => {
  const text = `Supplier credit note
Credit note no. CN-1243
Date: 26 October 2026
Original bill: SYN-BILL-120
Supplier: Synthetic Supplies
Reason: Items returned
Item: Filter | Qty 2 | Unit GBP 4 | VAT 20%
Item: Seal | Qty 1 | Unit GBP 2 | VAT 0%
Net GBP 10.00
VAT GBP 1.60
Total GBP 11.60`;
  assert.deepEqual(readSupplierCreditFields(text)?.evidence, {
    supplier: 'Synthetic Supplies', originalNumber: 'SYN-BILL-120', reason: 'Items returned',
    lineItems: [{ description: 'Filter', quantity: '2', unitPrice: '4', vatRate: '20' },
      { description: 'Seal', quantity: '1', unitPrice: '2', vatRate: '0' }], net: '1000', vat: '160', gross: '1160',
  });
});
