ALTER TABLE revale.persons
  ADD COLUMN IF NOT EXISTS mobile_phone text,
  ADD COLUMN IF NOT EXISTS billing_profile jsonb;

ALTER TABLE revale.transactions
  ADD COLUMN IF NOT EXISTS invoice_recipient jsonb;
