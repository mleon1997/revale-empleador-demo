CREATE TABLE IF NOT EXISTS revale.coverage_contacts (
 merchant_id text PRIMARY KEY REFERENCES revale.merchants(id), address text,
 changed_by text NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS revale.coverage_events (
 merchant_id text NOT NULL, tx text NOT NULL, kind text NOT NULL CHECK(kind IN ('invoice','note')),
 stage smallint NOT NULL CHECK(stage IN (24,48,72)), day date NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (merchant_id,tx,kind,stage)
);
CREATE INDEX IF NOT EXISTS coverage_day ON revale.coverage_events(day,merchant_id,stage);
CREATE TABLE IF NOT EXISTS revale.coverage_digests (
 day date NOT NULL, target text NOT NULL CHECK(target IN ('merchant','ops')), merchant_id text NOT NULL,
 first_count integer NOT NULL, second_count integer NOT NULL, escalated integer NOT NULL,
 state text NOT NULL CHECK(state IN ('portal','queued','sending','accepted','failed','skipped','review')),
 attempts smallint NOT NULL DEFAULT 0, lease uuid, provider_id text,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(day,target,merchant_id)
);
CREATE TABLE IF NOT EXISTS revale.coverage_runs (
 day date PRIMARY KEY, checked_at timestamptz NOT NULL
);
REVOKE ALL ON revale.coverage_contacts,revale.coverage_events,revale.coverage_digests,revale.coverage_runs FROM PUBLIC;
ALTER TABLE revale.coverage_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.coverage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.coverage_digests ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.coverage_runs ENABLE ROW LEVEL SECURITY;
