/** Native accounting documents client. All responses {data}, failures {error:{code,message}}. */
export const KINDS = {
  sales_invoice: { path: '/invoices', label: 'Sales invoice', plural: 'Sales invoices', party: 'customer', section: 'Sales', number: 'Invoice number', credit: false },
  sales_credit_note: { path: '/sales-credit-notes', label: 'Sales credit note', plural: 'Sales credit notes', party: 'customer', section: 'Sales', number: 'Credit note number', credit: true, original: 'sales_invoice' },
  purchase_bill: { path: '/bills', label: 'Purchase bill', plural: 'Purchase bills', party: 'supplier', section: 'Purchases', number: 'Bill number', credit: false },
  supplier_credit_note: { path: '/supplier-credit-notes', label: 'Supplier credit note', plural: 'Supplier credit notes', party: 'supplier', section: 'Purchases', number: 'Credit note number', credit: true, original: 'purchase_bill' },
};
export const SOURCE_TYPE_KIND = { ...Object.fromEntries(Object.keys(KINDS).map(k => [k, k])) };

export function docPath(kind, id) {
  if (kind === 'accounting_payment_event') return `/payments?event=${encodeURIComponent(id)}`;
  const k = KINDS[kind];
  return k && id ? `${k.path}/${encodeURIComponent(id)}` : null;
}

export function buildSource(form) {
  return {
    contract: 'w03.draft.v1', currency: 'GBP', customer_id: form.customer_id,
    invoice_number: form.invoice_number, issue_date: form.issue_date, due_date: form.due_date,
    payment_terms: Number(form.payment_terms) || 0, reference: form.reference ?? '', notes: form.notes ?? '',
    price_basis: form.price_basis ?? 'excluding_vat',
    conditional_discount: form.conditional_discount ?? null,
    discount: form.discount ? { type: form.discount.type, value: String(form.discount.value) } : null,
    discount_adjustment: form.discount_adjustment ? { type: form.discount_adjustment.type, value: String(form.discount_adjustment.value), original_revision: form.discount_adjustment.original_revision } : null,
    line_items: form.line_items.map(l => ({
      description: String(l.description), quantity: String(l.quantity), unit_price: String(l.unit_price), tax_code: String(l.tax_code),
    })),
  };
}

export function buildEnvelope(kind, form, extra) {
  const body = { kind, source: buildSource(form), purchase_vat_eligible: kind === 'purchase_bill' || kind === 'supplier_credit_note' ? extra.purchase_vat_eligible === true : false };
  // Always explicit for invoices/bills: null clears a previous override on PATCH (omission would preserve it).
  if (kind === 'sales_invoice' || kind === 'purchase_bill') body.posting_account_id = extra.posting_account_id || null;
  if (KINDS[kind]?.credit) {
    body.original_id = extra.original_id;
    body.reason = extra.reason;
    body.original_line_refs = (extra.original_line_refs ?? []).map(Number);
    body.adjustment_method = 'offset_outstanding';
    body.effective_adjustment_date = extra.effective_adjustment_date;
  }
  return body;
}

/** Copy all original lines in order; quantity left editable (defaults to original). */
export function copyOriginalLines(original) {
  return (original?.source?.line_items ?? []).map(l => ({ ...l }));
}

export function penceToDisplay(value) {
  if (value === null || value === undefined || value === '') return '—';
  let n = BigInt(value);
  const neg = n < 0n; if (neg) n = -n;
  const pounds = (n / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '−' : ''}£${pounds}.${(n % 100n).toString().padStart(2, '0')}`;
}

export function createAccountingClient(fetcher = (...a) => fetch(...a)) {
  const call = async (url, { method = 'GET', body, revision, signal } = {}) => {
    const res = await fetcher(url, {
      method, credentials: 'include', signal,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(revision != null ? { 'If-Match': `"${revision}"` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const e = json?.error;
      throw Object.assign(new Error(({DISCOUNT_REQUIRES_UNPAID_BALANCE:'This document has no unpaid balance. Create a linked credit note and review any refund separately.',DISCOUNT_EXCEEDS_OUTSTANDING:'The discount exceeds the unpaid balance. Reduce it or use a linked credit note and review any refund separately.'})[e?.code] || e?.message || `Request failed (${res.status}).`), { status: res.status, code: e?.code, correctionAttemptAdmitted: e?.correction_attempt === 'admitted', issues: Array.isArray(e?.issues) ? e.issues : [] });
    }
    return json?.data;
  };
  const base = c => `/api/companies/${encodeURIComponent(c)}`;
  const docs = c => `${base(c)}/accounting-documents`;
  return {
    captureConditionalEvidence: (c, body) => call(`${base(c)}/conditional-discount-evidence`, { method: 'POST', body }),
    getConditionalEvidence: (c, id, signal) => call(`${base(c)}/conditional-discount-evidence/${encodeURIComponent(id)}`, { signal }),
    paymentContext: (c, signal) => call(`${base(c)}/accounting-payments/context`, { signal }),
    compensationContext: (c, signal) => call(`${base(c)}/accounting-conditional-compensations/context`, { signal }),
    reviewCompensation: (c, body, signal) => call(`${base(c)}/accounting-conditional-compensations/review`, { method: 'POST', body, signal }),
    commitCompensation: (c, body, signal) => call(`${base(c)}/accounting-conditional-compensations`, { method: 'POST', body, signal }),
    recoverCompensation: (c, id, signal) => call(`${base(c)}/accounting-conditional-compensations/operations/${encodeURIComponent(id)}`, { signal }),
    discoverPayments: (c, signal) => call(`${base(c)}/accounting-payments/operations`, { signal }),
    recoverPayment: (c, id, signal) => call(`${base(c)}/accounting-payments/operations/${encodeURIComponent(id)}`, { signal }),
    terminatePaymentAttempt: (c, id, body) => call(`${base(c)}/accounting-payments/operations/${encodeURIComponent(id)}/no-effect`, { method: 'POST', body }),
    payments: (c, signal) => call(`${base(c)}/accounting-payments`, { signal }),
    savePaymentConfiguration: (c, body) => call(`${base(c)}/accounting-payments/configuration`, { method: 'PUT', body }),
    reviewPayment: (c, body) => call(`${base(c)}/accounting-payments/review`, { method: 'POST', body }),
    postPayment: (c, body) => call(`${base(c)}/accounting-payments`, { method: 'POST', body }),
    list: (c, kind, signal) => call(`${docs(c)}?kind=${encodeURIComponent(kind)}`, { signal }),
    accounts: (c, signal) => call(`${base(c)}/accounting-accounts`, { signal }),
    createAccount: (c, body) => call(`${base(c)}/accounting-accounts`, { method: 'POST', body }),
    updateAccount: (c, id, body, revision) => call(`${base(c)}/accounting-accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body, revision }),
    context: (c, kind, signal) => call(`${docs(c)}/context?kind=${encodeURIComponent(kind)}`, { signal }),
    get: (c, id, signal) => call(`${docs(c)}/${encodeURIComponent(id)}`, { signal }),
    correctionContext: (c, id, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/correction-context`, { signal }),
    correctionHistory: (c, id, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/corrections`, { signal }),
    discoverCorrections: (c, id, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/corrections/operations`, { signal }),
    terminateCorrectionAttempt: (c, id, requestId, body) => call(`${docs(c)}/${encodeURIComponent(id)}/corrections/operations/${encodeURIComponent(requestId)}/no-effect`, { method: 'POST', body }),
    recoverCorrection: (c, id, requestId, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/corrections/operations/${encodeURIComponent(requestId)}`, { signal }),
    reviewCorrection: (c, id, body, revision) => call(`${docs(c)}/${encodeURIComponent(id)}/corrections/review`, { method: 'POST', body, revision }),
    commitCorrection: (c, id, body, revision) => call(`${docs(c)}/${encodeURIComponent(id)}/corrections`, { method: 'POST', body, revision }),
    create: (c, body) => call(docs(c), { method: 'POST', body }),
    update: (c, id, body, revision) => call(`${docs(c)}/${encodeURIComponent(id)}`, { method: 'PATCH', body, revision }),
    // Replacement history/terms/observation only; there is deliberately no redemption or commit method.
    replacementHistory: (c, id, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-replacements`, { signal }),
    appendReplacement: (c, id, body, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-replacements`, { method: 'POST', body, signal }),
    observeReplacement: (c, id, replacementId, signal) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-replacements/${encodeURIComponent(replacementId)}/observe`, { method: 'POST', body: {}, signal }),
    postConditionalOriginal: (c,id,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-original`, {method:'POST',body:{},revision}),
    observeConditionalOriginal: (c,id) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-original/observe`, {method:'POST',body:{}}),
    reviewConditionalDiscount: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-discount/review`, {method:'POST',body,revision}),
    commitConditionalDiscount: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-discount`, {method:'POST',body,revision}),
    recoverConditionalDiscount: (c,id,signal) => call(`${base(c)}/accounting-conditional-discounts/operations/${encodeURIComponent(id)}`, {signal}),
    reviewConditionalCredit: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/conditional-credit/review`, {method:'POST',body,revision}),
    reviewCommercialCredit: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/commercial-credit/review`, {method:'POST',body,revision}),
    commitCommercialCredit: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/commercial-credit`, {method:'POST',body,revision}),
    recoverCommercialCredit: (c,id,signal) => call(`${base(c)}/accounting-commercial-credits/operations/${encodeURIComponent(id)}`, {signal}),
    reviewPaidCredit: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/paid-credit/review`, {method:'POST',body,revision}),
    commitPaidCredit: (c,id,body,revision) => call(`${docs(c)}/${encodeURIComponent(id)}/paid-credit`, {method:'POST',body,revision}),
    reverseSupplierCredit: (c,id,revision,body,signal) => call(`${docs(c)}/${encodeURIComponent(id)}/supplier-credit-reversals`, {method:'POST',body,revision,signal}),
    post: (c, id, revision) => call(`${docs(c)}/${encodeURIComponent(id)}/post`, { method: 'POST', body: {}, revision }),
    journal: (c, id, signal) => call(`${base(c)}/accounting-journals/${encodeURIComponent(id)}`, { signal }),
    reports: (c, from, to, signal) => call(`${base(c)}/accounting-reports?from=${from}&to=${to}`, { signal }),
    configuration: (c, signal) => call(`${base(c)}/accounting-configuration`, { signal }),
    saveConfiguration: (c, revision, mappings) => call(`${base(c)}/accounting-configuration`, { method: 'PUT', body: { revision, business_accounting_basis: 'accrual', mappings } }),
    createPeriod: (c, body) => call(`${base(c)}/accounting-periods`, { method: 'POST', body }),
    bootstrapDemo: () => call('/api/dev/accounting-flow/bootstrap', { method: 'POST', body: {} }),
  };
}
export const accounting = createAccountingClient();
