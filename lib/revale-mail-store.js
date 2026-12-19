import {randomBytes} from 'node:crypto';
import {problem} from './revale-employer.js';
import {dbScope,ensureAudit} from './revale-audit-store.js';

export const mailDDL = `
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
`.trim();
const ready=new WeakMap();
export async function ensureMail(sql){
  if(!ready.has(sql))ready.set(sql,(async()=>{
    await ensureAudit(sql);
    const [r]=await sql.query("SELECT to_regclass('revale.example_mail') IS NOT NULL AS ready");
    if(!r.ready)await sql.transaction([sql.query('SELECT pg_advisory_xact_lock(72638630)'),
      ...mailDDL.split(';').filter(x=>x.trim()).map(x=>sql.query(x))],{isolationLevel:'Serializable'});
  })().catch(e=>{ready.delete(sql);throw e;}));
  return ready.get(sql);
}
export const uniqueName=()=>randomBytes(11).toString('hex');
export const domain=env=>String(env.REVALE_INVOICE_DOMAIN||'facturas.revale.app').toLowerCase();
export function mailOn(env){
  return dbScope(env)==='live'&&env.REVALE_INVOICE_MAIL==='enabled'&&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain(env))&&
    /^whsec_[A-Za-z0-9+/]{43}=$/.test(env.REVALE_INVOICE_GATEWAY_SECRET||'');
}
export const sendAddress=(box,env,token='')=>'xml+'+box.alias+(token?'.'+token:'')+'@'+domain(env);
export async function copyAddress(sql,merchant,tx,env=process.env,location=null){
  if(!mailOn(env))return null;
  await ensureMail(sql);
  const [box]=await sql.query('SELECT alias FROM revale.invoice_mailboxes WHERE merchant_id=$1 AND enabled',[merchant]);
  if(!box)return null;
  if(!tx)return sendAddress(box,env);
  const [ref]=await sql.query(`INSERT INTO revale.invoice_mail_refs AS r (token,merchant_id,transaction_id)
    SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM revale.transactions WHERE id=$3 AND merchant_id=$2 AND status='approved'
      AND COALESCE(invoice_recipient->>'cedula','')<>'' AND ($4::text IS NULL OR location_id=$4))
    ON CONFLICT(merchant_id,transaction_id) DO UPDATE SET token=r.token RETURNING token`,[uniqueName(),merchant,tx,location]);
  return ref?sendAddress(box,env,ref.token):null;
}
export function cleanSender(from){
  const addr=String(from||'').trim().toLowerCase().replace(/^[^<>\r\n]*<([^<>]+)>$/,'$1');
  return addr.length<=254&&/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(addr)?addr:'';
}
export async function configure(sql,principal,body){
  if(!principal?.adminUserId||principal.role!=='superadmin')throw problem(403,'Acceso restringido.');
  const raw=String(body.senders||'').split(/[,;\n]/).map(s=>s.trim()).filter(Boolean);
  const list=[...new Set(raw.map(cleanSender))];
  if(!body.merchant||!list.length||list.includes('')||list.length>15||typeof body.enabled!=='boolean')
    throw problem(400,'Indica el comercio y de 1 a 15 correos de facturación válidos.');
  await ensureMail(sql);
  const [box]=await sql.query(`INSERT INTO revale.invoice_mailboxes (merchant_id,alias,senders,enabled,updated_by)
    SELECT id,$2,$3::text[],$4,$5 FROM revale.merchants WHERE id=$1 AND active
    ON CONFLICT(merchant_id) DO UPDATE SET senders=EXCLUDED.senders,enabled=EXCLUDED.enabled,
      updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING alias`,
    [String(body.merchant),'rv-'+uniqueName(),list,body.enabled,principal.adminUserId]);
  if(!box)throw problem(404,'Comercio no disponible.');
  return box;
}
