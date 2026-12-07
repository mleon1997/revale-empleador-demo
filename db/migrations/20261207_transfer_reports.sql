-- Private evidence only. This table is never a source of balances or accounting entries.
CREATE TABLE IF NOT EXISTS revale.employer_transfer_reports (
  id uuid PRIMARY KEY, funding_batch_id text NOT NULL REFERENCES revale.funding_batches(id),
  employer_id text NOT NULL REFERENCES revale.employers(id), created_by text NOT NULL REFERENCES revale.employer_users(id),
  amount numeric(14,2) NOT NULL CHECK(amount>0), transferred_on date NOT NULL, operation text NOT NULL,
  mime text NOT NULL CHECK(mime IN ('application/pdf','image/jpeg','image/png')),
  proof bytea NOT NULL CHECK(octet_length(proof) BETWEEN 1 AND 2097152), proof_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), receipt_id text UNIQUE REFERENCES revale.employer_funding_receipts(id),
  reviewed_by text, reviewed_at timestamptz, rejection text,
  CHECK(receipt_id IS NULL OR rejection IS NULL)
);
CREATE INDEX IF NOT EXISTS transfer_reports_batch_idx ON revale.employer_transfer_reports(employer_id,funding_batch_id,created_at DESC);
CREATE INDEX IF NOT EXISTS transfer_reports_queue_idx ON revale.employer_transfer_reports(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS transfer_reports_operation_key ON revale.employer_transfer_reports(employer_id,upper(operation),transferred_on) WHERE rejection IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS transfer_reports_file_key ON revale.employer_transfer_reports(employer_id,proof_hash) WHERE rejection IS NULL;
REVOKE ALL ON revale.employer_transfer_reports FROM PUBLIC;
ALTER TABLE revale.employer_transfer_reports ENABLE ROW LEVEL SECURITY;
