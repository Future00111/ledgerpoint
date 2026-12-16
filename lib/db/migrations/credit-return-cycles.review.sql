ALTER TABLE supplier_credit_claims ADD COLUMN cycle_closed boolean NOT NULL DEFAULT false;
DROP INDEX supplier_credit_claims_active_line_idx;
CREATE UNIQUE INDEX supplier_credit_claims_active_line_idx
  ON supplier_credit_claims(company_id,bill_id,original_line_ref) WHERE NOT cancelled AND NOT cycle_closed;
GRANT UPDATE(cycle_closed) ON supplier_credit_claims TO ledgerly_api;
