import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readSupplierFields, supplierPrefill } from './supplierPrefill';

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
