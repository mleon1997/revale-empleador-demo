-- Simulated orders and credits have no link to cash receipts, settlement or spendable balances.
CREATE TABLE IF NOT EXISTS revale.demo_bonus_orders (
  id text PRIMARY KEY, order_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  employer_id text NOT NULL CHECK(employer_id='employer_demo_revale'), creator text NOT NULL,
  program_id text NOT NULL, program_name text NOT NULL, concept text NOT NULL,
  total_cents bigint NOT NULL CHECK(total_cents>0), approvals int NOT NULL CHECK(approvals IN (1,2)),
  omitted int, roster jsonb NOT NULL, events jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),credited_at timestamptz
);
CREATE TABLE IF NOT EXISTS revale.demo_bonus_credits (
  order_id text NOT NULL REFERENCES revale.demo_bonus_orders(id), account_id text NOT NULL,
  person_id text NOT NULL, cents bigint NOT NULL CHECK(cents>0), after_cents bigint NOT NULL,
  PRIMARY KEY(order_id,account_id)
);
CREATE INDEX IF NOT EXISTS demo_bonus_account_idx ON revale.demo_bonus_credits(account_id,person_id);
REVOKE ALL ON revale.demo_bonus_orders,revale.demo_bonus_credits FROM PUBLIC;
ALTER TABLE revale.demo_bonus_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.demo_bonus_credits ENABLE ROW LEVEL SECURITY;
