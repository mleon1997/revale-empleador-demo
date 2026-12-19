import {createHash,randomUUID} from 'node:crypto';
import {problem} from './revale-employer.js';

export const auditDDL = `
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
`.trim();
const ready=new WeakMap();
export async function ensureAudit(sql){
  if(!ready.has(sql))ready.set(sql,(async()=>{
    const [r]=await sql.query("SELECT to_regclass('revale.audit_access') IS NOT NULL AS ready");
    if(!r.ready)await sql.transaction([sql.query('SELECT pg_advisory_xact_lock(72638629)'),
      ...auditDDL.split(';').filter(x=>x.trim()).map(x=>sql.query(x))],{isolationLevel:'Serializable'});
  })().catch(e=>{ready.delete(sql);throw e;}));
  return ready.get(sql);
}
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const dbScope=env=>env.REVALE_MODE==='live'&&env.VERCEL_ENV!=='preview'?'live':'test';
export const money=n=>Math.round(100*Number(n));
export const nowMonth=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Guayaquil'}).format(new Date()).slice(0,7);
export const argsFor=c=>[c.actor.employerId,c.scope,c.owner];
export async function access(sql,c,action,subject,data={}){
  await sql.query('INSERT INTO revale.audit_access(employer_id,actor_id,scope,action,subject,details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)',
    [c.actor.employerId,c.actor.employerUserId,c.scope,action,subject,JSON.stringify(data)]);
}
export function unpack(row){
  const bytes=Buffer.from(row.payload,'base64');
  if(sha(bytes)!==row.digest)throw problem(409,'El archivo no coincide con el original. Comunícate con ReVale.');
  return {...row,bytes};
}
export async function saveFile(sql,c,kind,subject,version,facts,make){
  await ensureAudit(sql);
  const params=[...argsFor(c),kind,subject,version];
  const read=async()=>(await sql.query(`SELECT code,digest,facts,encode(content,'base64') payload FROM revale.audit_files
    WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND kind=$4 AND subject=$5 AND version_key=$6`,params))[0];
  const old=await read();
  if(old)return unpack(old);
  const code=randomUUID();
  const bytes=Buffer.from(await make(code));
  const digest=sha(bytes);
  const [saved]=await sql.query(`INSERT INTO revale.audit_files
    (employer_id,scope,owner_id,kind,subject,version_key,code,facts,content,digest)
    VALUES($1,$2,$3,$4,$5,$6,$7::uuid,$8::jsonb,decode($9,'base64'),$10)
    ON CONFLICT DO NOTHING RETURNING code`,[...params,code,JSON.stringify(facts),bytes.toString('base64'),digest]);
  return saved?{code,bytes,digest,facts}:unpack(await read());
}
export async function archiveOrder(sql,actor,env,id,order){
  if(order?.status!=='ready')return;
  const c={actor,scope:order.demo?'simulation':dbScope(env),owner:order.demo?actor.employerUserId:''};
  const {renderPaymentOrder}=await import('./revale-payment-pdf.js');
  return saveFile(sql,c,'order',id,order.revision,{reference:order.reference,due:order.due},
    ()=>renderPaymentOrder(order,{sample:order.demo===true}));
}
