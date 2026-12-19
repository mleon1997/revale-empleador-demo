CREATE TABLE IF NOT EXISTS revale.funding_certificates (
  code uuid PRIMARY KEY,
  scope text NOT NULL CHECK(scope IN ('live','test','simulation')),
  employer_id text NOT NULL, batch_id text NOT NULL,
  owner_id text NOT NULL, kind text NOT NULL CHECK(kind IN ('receipt','credit')),
  source_id text NOT NULL, event_key text NOT NULL,
  facts jsonb NOT NULL, pdf bytea NOT NULL, digest text NOT NULL,
  issued_at timestamptz NOT NULL,
  UNIQUE(scope,employer_id,batch_id,kind,source_id),
  CHECK ((scope='simulation' AND employer_id='employer_demo_revale' AND owner_id<>'')
     OR (scope<>'simulation' AND owner_id=''))
);
REVOKE ALL ON revale.funding_certificates FROM PUBLIC;
ALTER TABLE revale.funding_certificates ENABLE ROW LEVEL SECURITY;
