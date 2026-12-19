import {createHash,randomUUID} from 'node:crypto';
import {paymentReference} from './revale-payment-reference.js';
import {configuredDestination} from './revale-payment-order.js';
import {problem} from './revale-employer.js';

// Immutable originals. There is no endpoint for clients to supply facts or create a certificate.
export const certificateDDL = `CREATE TABLE IF NOT EXISTS revale.funding_certificates (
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
ALTER TABLE revale.funding_certificates ENABLE ROW LEVEL SECURITY;`;
const ready=new WeakMap();
export async function ensureCertificates(sql){
  if(!ready.has(sql)){
    const commands=certificateDDL.split(';').filter(x=>x.trim());
    const bootstrap=async()=>{
      const [exists]=await sql.query("SELECT to_regclass('revale.funding_certificates') IS NOT NULL AS ready");
      if(!exists.ready)await sql.transaction([
        sql.query('SELECT pg_advisory_xact_lock(72638626)'),...commands.map(c=>sql.query(c))
      ],{isolationLevel:'Serializable'});
    };
    ready.set(sql,bootstrap().catch(err=>{ready.delete(sql);throw err;}));
  }
  return ready.get(sql);
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const cents=n=>Math.round(Number(n)*100);
const normalScope=env=>env.REVALE_MODE==='live'&&env.VERCEL_ENV!=='preview'?'live':'test';
const key=e=>hash(JSON.stringify([e.kind,e.source,e.cents,e.operation,e.posted,e.at,e.people]));
const missing=()=>problem(404,'Certificado no disponible para esta cuenta o movimiento.');

// A proof or an approval alone is never a cash receipt. Only settled ledger events qualify.
async function fundingEvents(sql,employer,id){
  const [r]=await sql.query(`SELECT ${paymentReference()} AS reference, e.name AS employer,e.tax_id,
    b.name AS program,fb.external_reference AS concept,fb.status,fb.amount::text AS total,
    i.people,i.allocated,i.complete,i.at,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('source',p.id,'amount',p.amount::text,
      'operation',p.bank_reference,'posted',p.bank_posted_on::text,'at',p.created_at) ORDER BY p.created_at,p.id)
      FROM revale.employer_funding_receipts p WHERE p.funding_batch_id=fb.id AND p.employer_id=e.id
      AND p.currency='USD' AND p.status='confirmed'),'[]'::jsonb) AS receipts,
    COALESCE((SELECT sum(f.amount) FROM revale.employer_funding_refunds f
      WHERE f.funding_batch_id=fb.id AND f.employer_id=e.id AND f.status='confirmed'),0)::text AS refunds
    FROM revale.funding_batches fb JOIN revale.employers e ON e.id=fb.employer_id
    LEFT JOIN revale.benefit_programs b ON b.id=fb.program_id AND b.employer_id=e.id
    CROSS JOIN LATERAL (SELECT count(*)::int AS people,sum(amount)::text AS allocated,
      bool_and(status='allocated' AND allocated_at IS NOT NULL) AS complete,max(allocated_at) AS at
      FROM revale.funding_batch_items WHERE funding_batch_id=fb.id) i
    WHERE fb.employer_id=$1 AND fb.id=$2 AND fb.currency='USD'`,[employer,id]);
  if(!r)return null;
  const events=r.receipts.map(p=>({kind:'receipt',source:p.source,cents:cents(p.amount),
    at:new Date(p.at).toISOString(),posted:p.posted,operation:p.operation}));
  const net=events.reduce((sum,e)=>sum+e.cents,0)-cents(r.refunds);
  if(r.status==='allocated'&&r.complete&&r.people>0&&cents(r.allocated)===cents(r.total)&&net>=cents(r.total))
    events.push({kind:'credit',source:id,cents:cents(r.allocated),people:r.people,at:new Date(r.at).toISOString()});
  return {reference:r.reference,employer:r.employer,taxId:r.tax_id,program:r.program,concept:r.concept,total:cents(r.total),events};
}

async function simulatedEvents(sql,employer,id,owner){
  const [r]=await sql.query(`SELECT 'RV-DEMO-'||lpad(o.order_no::text,GREATEST(6,length(o.order_no::text)),'0') AS reference,
    o.program_name,o.concept,o.total_cents,o.events,o.credited_at,jsonb_array_length(o.roster) AS people,
    (SELECT count(*)::int FROM revale.demo_bonus_credits WHERE order_id=o.id) AS credited,
    (SELECT sum(cents)::text FROM revale.demo_bonus_credits WHERE order_id=o.id) AS amount
    FROM revale.demo_bonus_orders o WHERE o.employer_id=$1 AND o.id=$2 AND o.creator=$3`,[employer,id,owner]);
  if(!r)return null;
  const events=r.events.filter(e=>e.step==='verify').map(e=>({
    kind:'receipt',source:e.operation,operation:e.operation,cents:e.cents,at:e.at,
    posted:new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Guayaquil'}).format(new Date(e.at))
  }));
  const total=Number(r.total_cents);
  if(r.credited_at&&r.people===r.credited&&r.people>0&&Number(r.amount)===total&&
    events.reduce((sum,e)=>sum+e.cents,0)===total)
    events.push({kind:'credit',source:id,cents:total,people:r.people,at:new Date(r.credited_at).toISOString()});
  return {reference:r.reference,employer:'Empresa Demo ReVale',taxId:'DEMO',program:r.program_name,concept:r.concept,total,events};
}

function metadata(row){
  const f=row.facts;
  return {code:row.code,kind:f.kind,at:f.at,reference:f.reference,amount:f.cents/100,
    operation:f.operation,people:f.people,sample:f.sample,signed:f.signed};
}

// Idempotent issuance at confirmation and at posting. Opening an older order also
// recovers missing originals. The winning insert always owns its QR and original bytes.
export async function issueCertificates(sql,employer,id,env=process.env,owner=''){
  const scope=owner?'simulation':normalScope(env);
  if(owner&&(env.REVALE_MODE!=='demo'||employer!=='employer_demo_revale'))throw missing();
  const source=owner?await simulatedEvents(sql,employer,id,owner):await fundingEvents(sql,employer,id);
  if(!source?.events.length)return [];
  await ensureCertificates(sql);
  const {events,...order}=source;
  const params=[scope,employer,id,owner];
  const read=()=>sql.query(`SELECT code,kind,source_id,event_key,facts FROM revale.funding_certificates
    WHERE scope=$1 AND employer_id=$2 AND batch_id=$3 AND owner_id=$4 ORDER BY issued_at,code`,params);
  let rows=await read();
  const sample=scope!=='live';
  const destination=sample?null:configuredDestination(env);
  let retry=false;
  for(const e of events){
    if(rows.some(r=>r.kind===e.kind&&r.source_id===e.source))continue;
    if(!sample&&(!destination||!/^\d{13}$/.test(order.taxId)))continue;
    const code=randomUUID(),issued=new Date();
    const facts={...order,kind:e.kind,cents:e.cents,at:e.at,people:e.people,posted:e.posted,
      operation:e.operation,code,sample,issued:issued.toISOString(),issuer:sample?'DEMO':destination.ruc,
      signed:!sample&&!!(env.REVALE_SIGN_P12_BASE64||env.REVALE_SIGN_P12_PASSWORD||env.REVALE_SIGN_SHA256)};
    let bytes;
    try{
      const {renderCertificate}=await import('./revale-certificate-pdf.js');
      bytes=await renderCertificate(facts,env);
    }catch{
      // No key data or banking data in logs. Never fall back to an unsigned PDF after a signing error.
      console.error('REVALE_CERTIFICATE_RENDER_FAILED',e.kind);
      continue;
    }
    const [created]=await sql.query(`INSERT INTO revale.funding_certificates
       (scope,employer_id,batch_id,owner_id,code,kind,source_id,event_key,facts,pdf,digest,issued_at)
       VALUES ($1,$2,$3,$4,$5::uuid,$6,$7,$8,$9::jsonb,decode($10,'base64'),$11,$12::timestamptz)
       ON CONFLICT(scope,employer_id,batch_id,kind,source_id) DO NOTHING
       RETURNING code,kind,source_id,event_key,facts`,
       [...params,code,e.kind,e.source,key(e),JSON.stringify(facts),bytes.toString('base64'),hash(bytes),facts.issued]);
    if(created)rows.push(created);else retry=true;
  }
  if(retry) rows=await read();
  const valid=new Set(events.map(key));
  return rows.filter(row=>valid.has(row.event_key)).map(metadata);
}

export async function certificateResponse(sql,actor,env,simulation,code,res,download){
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(code))throw missing();
  await ensureCertificates(sql);
  const [row]=await sql.query(`SELECT code,batch_id,owner_id,scope,event_key,facts,digest,issued_at,
    ${download?"encode(pdf,'base64')":"NULL"} AS original
    FROM revale.funding_certificates WHERE code=$1::uuid AND employer_id=$2
    AND ((scope=$3 AND owner_id='') OR (scope='simulation' AND owner_id=$4))`,
    [code,actor.employerId,normalScope(env),simulation?actor.employerUserId:'']);
  if(!row)throw missing();
  const source=row.scope==='simulation'
    ?await simulatedEvents(sql,actor.employerId,row.batch_id,row.owner_id)
    :await fundingEvents(sql,actor.employerId,row.batch_id);
  if(!source?.events.some(e=>key(e)===row.event_key))throw missing();
  const data=metadata(row);
  if(!download)return res.status(200).setHeader('Cache-Control','private, no-store')
    .json({ok:true,certificate:{...data,digest:row.digest,employer:row.facts.employer,issued:row.issued_at}});
  const bytes=Buffer.from(row.original,'base64');
  if(hash(bytes)!==row.digest)throw missing();
  const name=(data.kind==='receipt'?'Anticipo':'Acreditacion')+'-'+data.reference+'-'+code.slice(0,8)+'.pdf';
  return res.status(200).setHeader('Cache-Control','private, no-store').setHeader('X-Content-Type-Options','nosniff')
    .setHeader('Content-Type','application/pdf').setHeader('Content-Disposition','attachment; filename="ReVale-'+name+'"').send(bytes);
}
