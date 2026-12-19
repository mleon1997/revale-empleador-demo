CREATE TABLE IF NOT EXISTS revale.audit_support (
  employer_id text NOT NULL REFERENCES revale.employers(id), scope text NOT NULL, owner_id text NOT NULL,
  period text NOT NULL, kind text NOT NULL CHECK(kind IN ('agreement','policy','notice')),
  actor_id text NOT NULL, digest text NOT NULL, content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 2000000),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(employer_id,scope,owner_id,period,kind),
  CHECK((scope='live' AND owner_id='') OR (scope IN ('example','simulation') AND employer_id='employer_demo_revale' AND owner_id<>''))
);
REVOKE ALL ON revale.audit_support FROM PUBLIC;
ALTER TABLE revale.audit_support ENABLE ROW LEVEL SECURITY;
