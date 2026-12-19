import {dbScope,ensureAudit} from './revale-audit-store.js';
import {problem} from './revale-employer.js';

// Only an invoice verified for the same sale, merchant and employer closes a gap.
// A legacy "matched" row, a registered key or permission to share an XML are distinct.
export const coverageDDL=`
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
`.trim();
const schemas=new WeakMap();
export async function ensureCoverage(sql){
  await ensureAudit(sql);
  if(!schemas.has(sql))schemas.set(sql,(async()=>{
    const [r]=await sql.query("SELECT to_regclass('revale.coverage_runs') IS NOT NULL AS ready");
    if(!r.ready)await sql.transaction([sql.query('SELECT pg_advisory_xact_lock(72638634)'),
      ...coverageDDL.split(';').filter(x=>x.trim()).map(x=>sql.query(x))],{isolationLevel:'Serializable'});
  })().catch(e=>{schemas.delete(sql);throw e;}));
  return schemas.get(sql);
}
export function localDay(at){
  return new Date(+at-5*3600000).toISOString().slice(0,10);
}
export function period(days,at){
  const n=Number(days||0);
  if(![0,7,30,90].includes(n))throw problem(400,'Período no válido.');
  return n?localDay(+at-(n-1)*86400000)+'T00:00:00-05:00':null;
}
export const stageOf=h=>h>=72?72:h>=48?48:h>=24?24:0;
// $1 = cutoff, $2 = optional range start, $3 = merchant, $4 = location.
export const source=`WITH due AS (
 SELECT t.id tx,t.merchant_id mid,t.location_id,t.amount::float8 amount,k.kind,k.occurred,
   floor(extract(epoch FROM ($1::timestamptz-k.occurred))/3600)::int hours,
   d.verified_at IS NOT NULL verified,d.registered_at IS NOT NULL registered,
   CASE WHEN d.verified_at IS NULL THEN NOT EXISTS (
     SELECT 1 FROM revale.settlement_items si JOIN revale.settlements s ON s.id=si.settlement_id
     WHERE si.transaction_id=t.id AND s.merchant_id=t.merchant_id
       AND si.item_type=CASE WHEN k.kind='invoice' THEN 'consumption' ELSE 'reversal' END
       AND s.status IN ('paid','reconciled')) ELSE false END unpaid
 FROM revale.transactions t
 JOIN revale.benefit_programs p ON p.id=t.program_id
 JOIN revale.merchants m ON m.id=t.merchant_id
 CROSS JOIN LATERAL (VALUES ('invoice',t.approved_at),
    ('note',CASE WHEN t.status='reversed' THEN coalesce(t.reversed_at,t.approved_at) END)) k(kind,occurred)
 LEFT JOIN revale.consumption_documents d ON d.scope='live' AND d.transaction_id=t.id
    AND d.merchant_id=t.merchant_id AND d.employer_id=p.employer_id AND d.kind=k.kind
 WHERE t.status IN ('approved','reversed') AND t.approved_at IS NOT NULL
    AND k.occurred<=$1 AND ($2::timestamptz IS NULL OR k.occurred>=$2)
    AND ($3::text IS NULL OR t.merchant_id=$3) AND ($4::text IS NULL OR t.location_id=$4)
)`;
const groupTotals=`count(*) FILTER(WHERE kind='invoice')::int total,
 count(*) FILTER(WHERE verified AND kind='invoice')::int verified,
 count(*) FILTER(WHERE NOT verified AND kind='note')::int notes,
 count(*) FILTER(WHERE NOT verified AND hours>=24 AND hours<48)::int AS "first",
 count(*) FILTER(WHERE NOT verified AND hours>=48 AND hours<72)::int AS "second",
 count(*) FILTER(WHERE NOT verified AND hours>=72)::int escalated,
 count(*) FILTER(WHERE unpaid)::int unpaid,
 max(hours) FILTER(WHERE NOT verified) oldest`;
export async function summary(sql,at,start){
  return sql.query(source+`, grouped AS (SELECT mid,${groupTotals} FROM due GROUP BY mid)
    SELECT m.id,m.name,m.active,g.total,g.verified,g.notes,g.first,g.second,g.escalated,g.unpaid,g.oldest,
      c.address IS NOT NULL configured
    FROM revale.merchants m LEFT JOIN grouped g ON g.mid=m.id
    LEFT JOIN revale.coverage_contacts c ON c.merchant_id=m.id WHERE m.active OR g.mid IS NOT NULL
    ORDER BY m.name,m.id`,[at.toISOString(),start,null,null]);
}
export async function gaps(sql,at,merchant,{location=null,start=null,offset=0,unpaid=false}={}){
  const rows=await sql.query(source+` SELECT tx,kind,occurred,amount,hours,registered,unpaid,
    count(*) OVER()::int AS remaining FROM due WHERE NOT verified AND (NOT $5::boolean OR unpaid)
    ORDER BY occurred,tx,kind LIMIT 50 OFFSET $6`,[at.toISOString(),start,merchant,location,unpaid,offset]);
  return {rows:rows.map(r=>({...r,stage:stageOf(r.hours)})),remaining:rows[0]?.remaining||0,offset};
}
export function pageOffset(v){
  const n=Number(v||0);if(!Number.isSafeInteger(n)||n<0||n>10000000)throw problem(400,'Página no válida.');
  return n;
}
export async function merchantGaps(sql,actor,query={},env=process.env){
  if(!actor?.merchantId||!['admin','supervisor'].includes(actor.role))throw problem(403,'Acceso restringido.');
  if(env.REVALE_MODE==='demo'){
    const {demoCoverage}=await import('./revale-coverage-admin.js');
    const model=demoCoverage({step:query.step||'1',fixed:query.fixed});
    const rows=model.byMerchant.bistro;
    return {sample:true,rows,remaining:rows.length,offset:0,step:model.step};
  }
  if(dbScope(env)!=='live')throw problem(403,'Acción no disponible en este entorno.');
  const location=actor.role==='admin'?null:actor.locationId;
  if(actor.role==='supervisor'&&!location)throw problem(403,'Sucursal no disponible.');
  await ensureAudit(sql);
  return gaps(sql,new Date(),actor.merchantId,{location,offset:pageOffset(query.offset)});
}
export function normalizeRows(rows){
  const fields=['total','verified','notes','first','second','escalated','unpaid'];
  function format(row){
    for(const field of fields)row[field]=Number(row[field]||0);
    row.missing=row.total-row.verified;
    row.pending=row.missing+row.notes;
    row.percent=row.total?Math.floor(1000*row.verified/row.total)/10:null;
    return row;
  }
  const items=rows.map(format).sort((a,b)=>b.escalated-a.escalated||b.pending-a.pending||a.name.localeCompare(b.name,'es'));
  const totals=format(Object.fromEntries(fields.map(k=>[k,items.reduce((s,r)=>s+r[k],0)])));
  return {items,totals};
}
