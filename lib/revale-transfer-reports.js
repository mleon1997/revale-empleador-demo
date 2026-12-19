import { paymentReference } from './revale-payment-reference.js';
import { createHash, randomUUID } from 'node:crypto';
import { companyApprovalGuard } from './revale-employer-governance.js';

const MAX = 2 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// Kept in sync with the standalone migration by the test suite; no serverless file reads.
export const transferDDL = `-- Private evidence only. This table is never a source of balances or accounting entries.
CREATE TABLE IF NOT EXISTS revale.employer_transfer_reports (
  id uuid PRIMARY KEY, funding_batch_id text NOT NULL REFERENCES revale.funding_batches(id),
  employer_id text NOT NULL REFERENCES revale.employers(id), created_by text NOT NULL REFERENCES revale.employer_users(id),
  amount numeric(14,2) NOT NULL CHECK(amount>0), transferred_on date NOT NULL, operation text NOT NULL,
  mime text NOT NULL CHECK(mime IN ('application/pdf','image/jpeg','image/png')),
  proof bytea NOT NULL CHECK(octet_length(proof) BETWEEN 1 AND 2097152), proof_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), receipt_id text UNIQUE REFERENCES revale.employer_funding_receipts(id),
  reviewed_by text, reviewed_at timestamptz, rejection text,
  CHECK(receipt_id IS NULL OR rejection IS NULL)
);
CREATE INDEX IF NOT EXISTS transfer_reports_batch_idx ON revale.employer_transfer_reports(employer_id,funding_batch_id,created_at DESC);
CREATE INDEX IF NOT EXISTS transfer_reports_queue_idx ON revale.employer_transfer_reports(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS transfer_reports_operation_key ON revale.employer_transfer_reports(employer_id,upper(operation),transferred_on) WHERE rejection IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS transfer_reports_file_key ON revale.employer_transfer_reports(employer_id,proof_hash) WHERE rejection IS NULL;
REVOKE ALL ON revale.employer_transfer_reports FROM PUBLIC;
ALTER TABLE revale.employer_transfer_reports ENABLE ROW LEVEL SECURITY;`;
const cache = new WeakMap();
export function ensureTransferReports(sql) {
  if (!cache.has(sql)) cache.set(sql, (async () => {
    const steps=transferDDL.split(';').map(v=>v.trim()).filter(Boolean);
    await sql.transaction([sql.query('SELECT pg_advisory_xact_lock(72638624)'),...steps.map(stmt=>sql.query(stmt))],{isolationLevel:'Serializable'});
  })().catch(e=>{cache.delete(sql);throw e;}));
  return cache.get(sql);
}

function validate(body) {
  const amount=String(body.amount??''), date=String(body.transferred_on||''), op=String(body.operation||'').trim();
  const today=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'America/Guayaquil'}).format(new Date());
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount)||Number(amount)<=0) throw fail(400,'Ingresa un monto positivo con hasta dos decimales.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>today) throw fail(400,'Revisa la fecha de la transferencia.');
  if (!op || op.length>160 || /[\x00-\x1f\x7f]/.test(op)) throw fail(400,'Ingresa el número de operación de tu banco.');
  const encoded=body.file_base64;
  if(typeof encoded!=='string'||!encoded.length||encoded.length>4*Math.ceil(MAX/3)||!/^([A-Za-z0-9+/]+={0,2})$/.test(encoded)) throw fail(400,'Adjunta un PDF, JPG o PNG de hasta 2 MB.');
  const file=Buffer.from(encoded,'base64');
  if(!file.length||file.length>MAX||file.toString('base64')!==encoded) throw fail(400,'El comprobante no se pudo leer.');
  const pdf=file.subarray(0,5).toString('ascii')==='%PDF-' && file.subarray(-1024).includes(Buffer.from('%%EOF'));
  const png=file.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&file.subarray(12,16).toString()==='IHDR'&&file.subarray(-8).equals(Buffer.from('49454e44ae426082','hex'));
  const jpg=file.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))&&file.subarray(-2).equals(Buffer.from('ffd9','hex'));
  const mime=pdf?'application/pdf':png?'image/png':jpg?'image/jpeg':null;
  if(!mime) throw fail(400,'Formato no admitido. Adjunta el comprobante en PDF, JPG o PNG.');
  return { amount,date,op,mime,encoded,hash:createHash('sha256').update(file).digest('hex') };
}

// Only a confirmed bank receipt can produce a verified status. When bank identifiers
// differ Finance can link an existing receipt of the same company, batch and amount.
export const confirmedReportJoin = `LEFT JOIN LATERAL (SELECT min(r.id) AS id FROM revale.employer_funding_receipts r
 WHERE r.employer_id=t.employer_id AND r.funding_batch_id=t.funding_batch_id AND r.status='confirmed'
 AND r.amount=t.amount AND t.rejection IS NULL AND (r.id=t.receipt_id OR (t.receipt_id IS NULL
 AND r.bank_posted_on=t.transferred_on AND upper(trim(r.bank_reference))=upper(t.operation)
 AND NOT EXISTS(SELECT 1 FROM revale.employer_transfer_reports m WHERE m.receipt_id=r.id AND m.id<>t.id)))
 HAVING count(*)=1) confirmed ON true`;
const cols=`t.id::text,t.funding_batch_id,t.amount::float8,t.transferred_on::text,t.operation,t.created_at,t.rejection,
 CASE WHEN t.rejection IS NOT NULL THEN 'rejected' WHEN confirmed.id IS NOT NULL THEN 'verified' ELSE 'pending' END AS status`;
export async function listBatchReports(sql,employer,id){
  return sql.query(`SELECT ${cols} FROM revale.employer_transfer_reports t ${confirmedReportJoin} WHERE t.employer_id=$1 AND t.funding_batch_id=$2 ORDER BY t.created_at DESC`,[employer,id]);
}
export async function submitReport(sql,principal,body){
  if(!['admin','finance'].includes(principal.role))throw fail(403,'Solo Administración o Finanzas puede registrar transferencias.');
  const {amount,date,op,mime,encoded,hash}=validate(body),batch=String(body.id||'');
  const [rows]=await sql.transaction([sql.query(`WITH batch AS (
    SELECT fb.id FROM revale.funding_batches fb JOIN revale.employer_users u ON u.employer_id=fb.employer_id
    JOIN revale.employers e ON e.id=u.employer_id
    WHERE fb.id=$1 AND fb.employer_id=$2 AND fb.currency='USD' AND fb.status IN ('pending','received') AND ${companyApprovalGuard('fb')}
    AND u.id=$3 AND u.active AND u.role IN ('admin','finance') AND e.active FOR UPDATE OF fb
  ), available AS (
    SELECT GREATEST(COALESCE((SELECT sum(amount) FROM revale.funding_batch_items WHERE funding_batch_id=b.id),0)
      - COALESCE((SELECT sum(amount) FROM revale.employer_funding_receipts WHERE funding_batch_id=b.id AND status='confirmed'),0)
      + COALESCE((SELECT sum(amount) FROM revale.employer_funding_refunds WHERE funding_batch_id=b.id AND status='confirmed'),0)
      - COALESCE((SELECT sum(t.amount) FROM revale.employer_transfer_reports t ${confirmedReportJoin} WHERE t.funding_batch_id=b.id AND t.rejection IS NULL AND confirmed.id IS NULL),0),0) AS balance FROM batch b
  ), inserted AS (
    INSERT INTO revale.employer_transfer_reports(id,funding_batch_id,employer_id,created_by,amount,transferred_on,operation,mime,proof,proof_hash)
    SELECT $4::uuid,$1,$2,$3,$5::numeric,$6::date,$7,$8,decode($9,'base64'),$10 FROM available WHERE balance >= $5::numeric
    AND NOT EXISTS(SELECT 1 FROM revale.employer_funding_receipts r WHERE r.employer_id=$2 AND r.status='confirmed' AND r.bank_posted_on=$6::date AND upper(trim(r.bank_reference))=upper($7))
    ON CONFLICT DO NOTHING RETURNING id
  ), audit AS (INSERT INTO revale.audit_events(employer_id,actor_type,actor_id,action,resource_type,resource_id)
    SELECT $2,'employer_user',$3,'transfer.reported','transfer_report',id::text FROM inserted)
  SELECT id::text FROM inserted`,[batch,principal.employerId,principal.employerUserId,randomUUID(),amount,date,op,mime,encoded,hash])],{isolationLevel:'Serializable'});
  if(!rows.length)throw fail(409,'No se registró otro comprobante. Actualiza la recarga y revisa si está aprobada, si la transferencia ya consta o si el monto supera lo pendiente por reportar.');
  return rows[0];
}
export async function reportFile(sql,id,employer){
  if(!uuid(id))throw fail(404,'Comprobante no encontrado.');
  const [row]=await sql.query(`SELECT mime,encode(proof,'base64') AS data FROM revale.employer_transfer_reports
    WHERE id=$1::uuid AND ($2::text IS NULL OR employer_id=$2)`,[id,employer]);
  if(!row)throw fail(404,'Comprobante no encontrado.');
  return {mime:row.mime,data:Buffer.from(row.data,'base64')};
}
export function sendProof(res,file,id){
  const ext={'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'}[file.mime];
  return res.status(200).setHeader('Cache-Control','private, no-store').setHeader('X-Content-Type-Options','nosniff')
    .setHeader('Content-Security-Policy',"sandbox; default-src 'none'").setHeader('Content-Type','application/octet-stream')
    .setHeader('Content-Disposition',`attachment; filename="comprobante-${id}.${ext}"`).send(file.data);
}
export async function reviewQueue(sql,offset){
  const rows=await sql.query(`SELECT ${cols},e.name AS employer_name,${paymentReference()} AS payment_reference,fb.external_reference FROM revale.employer_transfer_reports t ${confirmedReportJoin}
    JOIN revale.employers e ON e.id=t.employer_id JOIN revale.funding_batches fb ON fb.id=t.funding_batch_id
    WHERE t.rejection IS NULL AND confirmed.id IS NULL ORDER BY t.created_at,t.id LIMIT 26 OFFSET $1`,[offset]);
  return {reports:rows.slice(0,25),has_more:rows.length>25};
}
export async function candidates(sql,id){
  if(!uuid(id))throw fail(400,'Comprobante inválido.');
  return sql.query(`SELECT r.id,r.bank_reference,r.bank_posted_on::text,r.amount::float8 FROM revale.employer_funding_receipts r
    JOIN revale.employer_transfer_reports x ON x.id=$1 AND x.employer_id=r.employer_id AND x.funding_batch_id=r.funding_batch_id AND x.amount=r.amount
    WHERE r.status='confirmed' AND NOT EXISTS(SELECT 1 FROM revale.employer_transfer_reports t ${confirmedReportJoin}
      WHERE t.funding_batch_id=r.funding_batch_id AND (t.receipt_id=r.id OR confirmed.id=r.id)) ORDER BY r.bank_posted_on DESC`,[id]);
}
export async function reviewReport(sql,principal,body){
  const id=String(body.id||''),decision=body.decision,note=String(body.note||'').trim(),receipt=String(body.receipt_id||'');
  if(!uuid(id)||!['reject','link'].includes(decision)|| (decision==='reject'&&(note.length<4||note.length>300)))throw fail(409,'Revisa la decisión e indica un motivo de 4 a 300 caracteres para observar.');
  if(decision==='link'&&!(await candidates(sql,id)).some(r=>r.id===receipt))throw fail(409,'Selecciona un ingreso bancario confirmado del mismo monto y recarga que esté libre.');
  const [r]=await sql.query(`WITH changed AS (UPDATE revale.employer_transfer_reports x SET receipt_id=$2,rejection=$3,reviewed_by=$4,reviewed_at=now()
    WHERE x.id=$1 AND x.rejection IS NULL AND NOT EXISTS(SELECT 1 FROM revale.employer_transfer_reports t ${confirmedReportJoin}
      WHERE t.id=x.id AND confirmed.id IS NOT NULL) RETURNING id,employer_id)
    INSERT INTO revale.audit_events(employer_id,actor_type,actor_id,action,resource_type,resource_id,metadata)
    SELECT employer_id,'revale_admin',$4,$5,'transfer_report',id::text,jsonb_build_object('receipt_id',$2::text,'reason',$3::text)
    FROM changed RETURNING id`,[id,decision==='link'?receipt:null,decision==='reject'?note:null,principal.adminUserId,decision==='link'?'transfer.linked':'transfer.rejected']);
  if(!r)throw fail(409,'El comprobante ya fue revisado. Actualiza la lista.');
}
