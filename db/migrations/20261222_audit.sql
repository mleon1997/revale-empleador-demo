CREATE TABLE IF NOT EXISTS revale.audit_files (
  code uuid PRIMARY KEY, employer_id text NOT NULL, scope text NOT NULL, owner_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('order','month','receipt','credit')),
  subject text NOT NULL, version_key text NOT NULL, facts jsonb NOT NULL,
  content bytea NOT NULL, digest text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employer_id,scope,owner_id,kind,subject,version_key),
  CHECK ((scope IN ('example','simulation') AND owner_id<>'' AND employer_id='employer_demo_revale')
    OR (scope IN ('live','test') AND owner_id=''))
);
CREATE TABLE IF NOT EXISTS revale.consumption_documents (
  scope text NOT NULL CHECK(scope IN ('live','test')),
  employer_id text NOT NULL, merchant_id text NOT NULL, transaction_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('invoice','note')), access_key text NOT NULL,
  number text NOT NULL, total_cents bigint, verified_at timestamptz, xml text, digest text,
  release_by text, released_at timestamptz, registered_by text NOT NULL, registered_at timestamptz DEFAULT now(),
  CHECK((verified_at IS NULL AND xml IS NULL AND released_at IS NULL)
      OR (verified_at IS NOT NULL AND xml IS NOT NULL AND digest IS NOT NULL AND total_cents>0)),
  PRIMARY KEY(scope,transaction_id,kind), UNIQUE(scope,access_key)
);
CREATE TABLE IF NOT EXISTS revale.audit_requests (
  scope text NOT NULL, employer_id text NOT NULL, owner_id text NOT NULL,
  transaction_id text NOT NULL, kind text NOT NULL CHECK(kind IN ('invoice','note')),
  requested_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope,employer_id,owner_id,transaction_id,kind)
);
CREATE TABLE IF NOT EXISTS revale.audit_access (
  id bigserial PRIMARY KEY, employer_id text NOT NULL, actor_id text NOT NULL, scope text NOT NULL,
  action text NOT NULL, subject text NOT NULL, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz DEFAULT now()
);
REVOKE ALL ON revale.audit_files,revale.consumption_documents,revale.audit_requests,revale.audit_access FROM PUBLIC;
ALTER TABLE revale.audit_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.consumption_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.audit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.audit_access ENABLE ROW LEVEL SECURITY;
