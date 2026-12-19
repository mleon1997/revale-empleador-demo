import {PDFDocument} from 'pdf-lib';
import {problem} from './revale-employer.js';
import {sha,argsFor,unpack,access} from './revale-audit-store.js';
import {confirmedReportJoin,reportFile} from './revale-transfer-reports.js';
import {gridExcel} from './revale-audit-payroll.js';

export const legalKinds={agreement:'Convenio',policy:'Politica',notice:'Comunicacion'};
export const evidenceDDL=`CREATE TABLE IF NOT EXISTS revale.audit_support (
  employer_id text NOT NULL REFERENCES revale.employers(id), scope text NOT NULL, owner_id text NOT NULL,
  period text NOT NULL, kind text NOT NULL CHECK(kind IN ('agreement','policy','notice')),
  actor_id text NOT NULL, digest text NOT NULL, content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 2000000),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(employer_id,scope,owner_id,period,kind),
  CHECK((scope='live' AND owner_id='') OR (scope IN ('example','simulation') AND employer_id='employer_demo_revale' AND owner_id<>''))
);
REVOKE ALL ON revale.audit_support FROM PUBLIC;
ALTER TABLE revale.audit_support ENABLE ROW LEVEL SECURITY;`;
const params=c=>[...argsFor(c),c.month];
export async function saveSupport(sql,c,input,sampleBytes){
  const {kind,previous}=input;
  if(c.sample&&(!sampleBytes||input.content))throw problem(403,'En la demo usa los PDF ficticios de ReVale.');
  const content=c.sample?sampleBytes.toString('base64'):input.content;
  if(c.actor.role!=='admin'||c.scope==='test')throw problem(403,'Solo Administración puede adjuntar archivos en este entorno.');
  if(typeof kind!=='string'||!Object.hasOwn(legalKinds,kind)||typeof content!=='string'||content.length>2666668||!content)
    throw problem(400,'Adjunta un PDF de hasta 2 MB.');
  const bytes=Buffer.from(content,'base64');
  if(bytes.length>2000000||bytes.toString('base64')!==content||bytes.subarray(0,5).toString()!=='%PDF-'||
    !bytes.subarray(-1024).includes(Buffer.from('%%EOF')))throw problem(400,'El PDF está incompleto o supera 2 MB.');
  try{
    const file=await PDFDocument.load(bytes,{updateMetadata:false});
    if(!file.getPageCount()||file.getPageCount()>300)throw Error();
  }catch{throw problem(400,'Adjunta un PDF legible, sin contraseña y de hasta 300 páginas.');}
  const [table]=await sql.query("SELECT to_regclass('revale.audit_support') IS NOT NULL AS present");
  if(!table.present)await sql.transaction([sql.query('SELECT pg_advisory_xact_lock(72638631)'),
    ...evidenceDDL.split(';').filter(x=>x.trim()).map(x=>sql.query(x))],{isolationLevel:'Serializable'});
  const [r]=await sql.query(`INSERT INTO revale.audit_support AS a
    (employer_id,scope,owner_id,period,kind,actor_id,digest,content)
    VALUES ($1,$2,$3,$4,$5,$6,$7,decode($8,'base64'))
    ON CONFLICT(employer_id,scope,owner_id,period,kind) DO UPDATE
    SET actor_id=EXCLUDED.actor_id,digest=EXCLUDED.digest,content=EXCLUDED.content,uploaded_at=now()
    WHERE a.digest=$9 RETURNING digest`,[...params(c),kind,c.actor.employerUserId,sha(bytes),content,previous||null]);
  if(!r)throw problem(409,'El respaldo cambió. Actualiza antes de reemplazarlo.');
  await access(sql,c,'support',c.month,{kind,digest:r.digest,previous:previous||null});
  return {kind,digest:r.digest};
}
export async function supportFiles(sql,c,docs){
  if(!docs.length)return [];
  const rows=await sql.query(`SELECT kind,digest,encode(content,'base64') payload FROM revale.audit_support
    WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND period=$4 ORDER BY kind`,params(c));
  if(rows.length!==docs.length||rows.some((r,i)=>r.kind!==docs[i].kind||r.digest!==docs[i].digest))
    throw problem(409,'Los adjuntos cambiaron. Actualiza el período.');
  return rows.map(r=>['Aportado-'+legalKinds[r.kind]+'.pdf',unpack(r).bytes]);
}
async function settlementLines(sql,c,d,present){
  const ids=d.rows.map(r=>r.id);
  const records=present&&ids.length?await sql.query(`SELECT i.transaction_id tx,i.item_type kind,
      round(i.amount*100)::bigint cents,s.id ref,s.status,r.bank_posted_on::text posted,
      (s.status='reconciled' AND s.currency='USD' AND r.status='matched' AND r.currency='USD'
        AND p.amount=r.expected_amount AND r.bank_amount=r.expected_amount AND r.difference_amount=0
        AND r.bank_posted_on <= (now() AT TIME ZONE 'America/Guayaquil')::date) matched
    FROM revale.settlement_items i JOIN revale.transactions t ON t.id=i.transaction_id
    JOIN revale.benefit_programs b ON b.id=t.program_id AND b.employer_id=$1
    JOIN revale.settlements s ON s.id=i.settlement_id AND s.merchant_id=t.merchant_id
    LEFT JOIN LATERAL (SELECT id,amount FROM revale.settlement_payouts
      WHERE settlement_id=s.id AND status='paid' ORDER BY attempt_no DESC LIMIT 1) p ON true
    LEFT JOIN revale.settlement_reconciliations r ON r.settlement_id=s.id AND r.payout_id=p.id::text AND r.merchant_id=s.merchant_id
    WHERE i.transaction_id=ANY($2::text[]) AND i.item_type IN ('consumption','reversal')`,[c.actor.employerId,ids]):[];
  const index=new Map(records.map(r=>[r.tx+'/'+r.kind,r])),lines=[];
  for(const row of d.rows)for(const [kind,amount] of [['consumption',row.charge],['reversal',-row.refund]]){
    if(!amount)continue;
    const item=index.get(row.id+'/'+kind),example=c.scope==='example';
    const date=kind==='consumption'?row.date:row.returned;
    const settled=example||!!(item?.matched&&item.posted>=date&&Number(item.cents)===amount);
    const ref=example?'LIQ-EJ-'+row.ruc:item?.ref?'LIQ-'+sha(c.actor.employerId+'|'+item.ref).slice(0,16).toUpperCase():'';
    lines.push({tx:row.id,merchant:row.merchant,ruc:row.ruc,date,kind,amount,ref,settled,
      posted:example?c.month+(c.open?'-01':'-09'):settled?item.posted:'',
      state:settled?(amount<0?'Reverso conciliado':'Pago conciliado'):item?'Por conciliar':'Sin liquidación'});
  }
  return lines;
}
export async function evidence(sql,c,d){
  const [table]=await sql.query(`SELECT to_regclass('revale.audit_support') IS NOT NULL AS docs,
    to_regclass('revale.employer_transfer_reports') IS NOT NULL AS transfers,
    to_regclass('revale.settlement_items') IS NOT NULL AND to_regclass('revale.settlements') IS NOT NULL
    AND to_regclass('revale.settlement_payouts') IS NOT NULL AND to_regclass('revale.settlement_reconciliations') IS NOT NULL AS payouts`);
  const docs=table.docs&&c.scope!=='test'?await sql.query(`SELECT kind,digest FROM revale.audit_support
    WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND period=$4 ORDER BY kind`,params(c)):[];
  const lines=await settlementLines(sql,c,d,table.payouts&&c.source==='books');
  const proofs=table.transfers&&c.source==='books'&&d.batches.length?await sql.query(`SELECT t.id::text,t.proof_hash,t.funding_batch_id,confirmed.id receipt,
    t.mime,octet_length(t.proof) bytes FROM revale.employer_transfer_reports t ${confirmedReportJoin}
    WHERE t.employer_id=$1 AND t.funding_batch_id=ANY($2::text[]) AND confirmed.id IS NOT NULL ORDER BY t.id`,
    [c.actor.employerId,d.batches.map(b=>b.id)]):[];
  const missingProofs=c.source==='books'&&d.batches.length?await sql.query(`SELECT funding_batch_id,id FROM revale.employer_funding_receipts
    WHERE employer_id=$1 AND funding_batch_id=ANY($2::text[]) AND status='confirmed' ORDER BY id`,
    [c.actor.employerId,d.batches.map(b=>b.id)]):[];
  const seen=new Set(proofs.map(p=>p.receipt));
  const gaps=missingProofs.filter(p=>!seen.has(p.id)).map(p=>d.batches.find(b=>b.id===p.funding_batch_id)?.reference);
  const settled=lines.filter(r=>r.settled),total=arr=>arr.reduce((s,r)=>s+r.amount,0);
  return {lines,proofs,gaps,summary:{docs,canUpload:c.actor.role==='admin'&&c.scope!=='test',
    settled:settled.length,movements:lines.length,amount:total(settled),pending:lines.length-settled.length,
    proofs:c.scope==='example'?1:proofs.length,missingProofs:gaps.length,
    revision:sha(JSON.stringify([lines,proofs,gaps,docs]))}};
}
export async function proofFiles(sql,c,d,proofs){
  const files=[];
  if(proofs.reduce((s,p)=>s+Number(p.bytes),0)>64000000)
    throw problem(413,'Los comprobantes superan 64 MB. Solicita una exportación dividida a ReVale.');
  for(const proof of proofs){
    const {data,mime}=await reportFile(sql,proof.id,c.actor.employerId);
    if(sha(data)!==proof.proof_hash||mime!==proof.mime)throw problem(409,'El comprobante cambió. Actualiza antes de descargar.');
    const ext={'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'}[mime];
    const batch=d.batches.find(b=>b.id===proof.funding_batch_id);
    files.push([batch.reference+'/Transferencia-'+proof.id+'.'+ext,data]);
  }
  return files;
}
export const settlementWorkbook=(c,d,e)=>gridExcel([{
  title:c.sample?'Liquidaciones de muestra':'Liquidaciones',
  columns:['Empresa','Mes','Comercio','RUC','Transacción','Tipo','Fecha','Movimiento USD','Referencia de liquidación','Fecha bancaria','Estado'],
  widths:[34,15,36,20,39,17,16,24,35,22,26],amounts:[7],
  rows:e.lines.map(r=>[d.facts.company.name,c.month,r.merchant,r.ruc||'Pendiente',r.tx,r.amount<0?'Reverso':'Consumo',r.date,r.amount/100,r.ref,r.posted,r.state])
}]);
