-- Replacement confirmations are append-only receipts on the same return.
ALTER TABLE supplier_credit_receipts
  ADD COLUMN replaces_receipt_id uuid,
  ADD UNIQUE (company_id,claim_id,id),
  ADD CONSTRAINT supplier_credit_receipt_replaces_own_claim
    FOREIGN KEY (company_id,claim_id,replaces_receipt_id)
    REFERENCES supplier_credit_receipts(company_id,claim_id,id),
  ADD CHECK (replaces_receipt_id IS NULL OR replaces_receipt_id <> id),
  ADD UNIQUE (replaces_receipt_id);
