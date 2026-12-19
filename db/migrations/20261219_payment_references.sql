ALTER TABLE revale.funding_batches ADD COLUMN IF NOT EXISTS payment_number bigint GENERATED ALWAYS AS IDENTITY;
CREATE UNIQUE INDEX IF NOT EXISTS funding_payment_number_unique ON revale.funding_batches(payment_number);
