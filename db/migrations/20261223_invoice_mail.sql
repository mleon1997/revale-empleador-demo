CREATE TABLE IF NOT EXISTS revale.invoice_mailboxes (
  merchant_id text PRIMARY KEY REFERENCES revale.merchants(id),
  alias text UNIQUE NOT NULL, senders text[] NOT NULL, enabled boolean NOT NULL,
  updated_by text NOT NULL, updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS revale.invoice_mail_refs (
  token text PRIMARY KEY, merchant_id text NOT NULL REFERENCES revale.invoice_mailboxes(merchant_id),
  transaction_id text NOT NULL, UNIQUE(merchant_id,transaction_id)
);
CREATE TABLE IF NOT EXISTS revale.invoice_mail (
  id uuid PRIMARY KEY, merchant_id text NOT NULL REFERENCES revale.invoice_mailboxes(merchant_id),
  event_hash text NOT NULL, attachment_hash text NOT NULL,
  access_key text, transaction_id text, target text,
  state text NOT NULL CHECK(state IN ('processing','retry','review','matched','duplicate','dismissed')),
  reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 1, reviewed_by text, lease uuid NOT NULL,
  UNIQUE(merchant_id,event_hash,attachment_hash)
);
CREATE INDEX IF NOT EXISTS invoice_mail_recent ON revale.invoice_mail(merchant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS invoice_mail_work ON revale.invoice_mail(state,updated_at);
CREATE TABLE IF NOT EXISTS revale.example_mail (
  employer_id text NOT NULL CHECK(employer_id='employer_demo_revale'),
  owner_id text NOT NULL CHECK(owner_id<>''), period text NOT NULL,
  matched boolean NOT NULL, events jsonb NOT NULL,
  PRIMARY KEY(employer_id,owner_id,period)
);
REVOKE ALL ON revale.invoice_mailboxes,revale.invoice_mail_refs,revale.invoice_mail,revale.example_mail FROM PUBLIC;
ALTER TABLE revale.invoice_mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.invoice_mail_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.invoice_mail ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.example_mail ENABLE ROW LEVEL SECURITY;
