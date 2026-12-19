import {randomUUID} from 'node:crypto';
import {problem} from './revale-employer.js';
import {sha} from './revale-audit-store.js';
import {submitted,keyInfo,consultSRI,authorizedFacts,merchantDocs} from './revale-consumption-docs.js';
import {ensureMail,cleanSender,domain,mailOn} from './revale-mail-store.js';

export const reasonText={
  matched:'Factura conciliada',note:'Nota de crédito conciliada',duplicate:'Comprobante ya conciliado',
  no_xml:'Falta el archivo XML',invalid:'XML o clave inválida',issuer:'El RUC no corresponde al comercio',
  waiting:'El SRI aún no confirma el comprobante',unavailable:'No se pudo consultar al SRI',
  no_sale:'Sin venta para esa fecha y comprador',amount:'El importe es distinto. Revisar posible pago mixto',
  ambiguous:'Varias ventas coinciden',target:'La referencia no corresponde a la venta',
  conflict:'La venta o la clave ya tienen otro vínculo',no_invoice:'Falta la factura original o el reverso',
  blocked:'Remitente no autorizado',large:'Archivo demasiado grande',excess:'Demasiados XML en un correo',
  download:'No se pudo recuperar el adjunto',closed:'Cerrado por Operaciones',new:'Recibiendo XML'
};
export const outcome=(state,reason,tx=null)=>({state,reason,tx});
const review=reason=>outcome('review',reason);
export function match(f,rows,tokenTx=null,picked=null,mixed=false){
  const eligible=rows.filter(r=>r.ruc===f.ruc&&r.recipient===f.recipient&&
    (f.kind==='invoice'?r.sale===f.date:r.status==='reversed'&&r.original===f.original&&r.sale<=f.date&&Number(r.original_total)>=f.total));
  if(!eligible.length)return review(f.kind==='note'?'no_invoice':'no_sale');
  const candidates=eligible.filter(r=>(!tokenTx||r.id===tokenTx)&&(!picked||r.id===picked));
  if(!candidates.length)return review('target');
  const exact=candidates.filter(r=>Number(r.cents)===f.total||(picked&&mixed===true&&Number(r.cents)<f.total));
  if(!exact.length)return review('amount');
  if(exact.length!==1)return review('ambiguous');
  return outcome('matched',f.kind==='note'?'note':'matched',exact[0].id);
}
export async function routing(sql,env,to,from){
  if(!mailOn(env)||!Array.isArray(to))return null;
  const recipients=[...new Set(to.map(cleanSender).filter(s=>s.endsWith('@'+domain(env))))];
  if(recipients.length!==1)return null;
  const parts=/^xml[+](rv-[0-9a-f]{22})(?:[.]([0-9a-f]{22}))?$/.exec(recipients[0].split('@')[0]);
  if(!parts)return null;
  await ensureMail(sql);
  const [box]=await sql.query(`SELECT b.merchant_id,b.senders,m.tax_id ruc,r.transaction_id target
   FROM revale.invoice_mailboxes b JOIN revale.merchants m ON m.id=b.merchant_id AND m.active
   LEFT JOIN revale.invoice_mail_refs r ON r.merchant_id=b.merchant_id AND r.token=$2
   WHERE b.alias=$1 AND b.enabled AND ($2::text IS NULL OR r.token IS NOT NULL)`,[parts[1],parts[2]||null]);
  if(!box)return null;
  return {...box,allowed:box.senders.includes(cleanSender(from))};
}
async function reconcile(sql,env,row,consult,manual){
  const key=row.access_key;
  if(!key)return review(row.reason);
  const meta=keyInfo(key);
  if(meta.ruc!==row.ruc)return review('issuer');
  const [used]=await sql.query(`SELECT transaction_id,verified_at FROM revale.consumption_documents
    WHERE scope='live' AND access_key=$1 AND merchant_id=$2`,[key,row.merchant_id]);
  if(used?.verified_at)return [row.target,manual?.tx].some(t=>t&&t!==used.transaction_id)?review('target'):outcome('duplicate','duplicate',used.transaction_id);
  let raw;
  try{raw=await consult(key);}catch{return outcome('retry','unavailable');}
  const f=authorizedFacts(raw,key,meta);
  if(!f)return outcome('retry','waiting');
  // Include all matching sales, even previously linked ones. A previous match is not evidence for assigning the next sale.
  const rows=await sql.query(`SELECT t.id,m.tax_id ruc,t.status,t.invoice_recipient->>'cedula' recipient,
    round(t.amount*100)::bigint cents,(t.approved_at AT TIME ZONE 'America/Guayaquil')::date::text sale,
    i.number original,i.total_cents original_total
    FROM revale.transactions t JOIN revale.merchants m ON m.id=t.merchant_id AND m.active
    JOIN revale.benefit_programs p ON p.id=t.program_id
    LEFT JOIN revale.consumption_documents i ON i.scope='live' AND i.kind='invoice' AND i.transaction_id=t.id
      AND i.merchant_id=m.id AND i.employer_id=p.employer_id AND i.verified_at IS NOT NULL
    WHERE t.merchant_id=$1 AND t.status IN ('approved','reversed') AND t.invoice_recipient->>'cedula'=$2
      AND (($4::text IS NULL AND t.approved_at>=($3::date::timestamp AT TIME ZONE 'America/Guayaquil')
        AND t.approved_at<(($3::date+1)::timestamp AT TIME ZONE 'America/Guayaquil')) OR i.number=$4)
      AND ($5::text IS NULL OR t.id=$5) LIMIT 501`,[row.merchant_id,f.recipient,f.date,f.original,row.target||manual?.tx||null]);
  if(rows.length>500)return review('ambiguous');
  const decision=match(f,rows,row.target,manual?.tx,manual?.mixed);
  if(decision.state!=='matched')return decision;
  const actor={merchantId:row.merchant_id,merchantUserId:'invoice-mail/'+row.id,role:'admin'};
  // The normal merchant path rechecks the authoritative response and sale. Never authorize disclosure here.
  await merchantDocs(sql,actor,'POST',{tx:decision.tx,key,mixedPayment:!!manual?.tx&&manual.mixed===true},env,async()=>raw);
  return decision;
}
async function finish(sql,row,result){
  if(result.state==='retry'&&row.attempts>=5)result={...result,state:'review'};
  const [done]=await sql.query(`UPDATE revale.invoice_mail SET state=$3,reason=$4,transaction_id=$5,updated_at=now()
     WHERE id=$1 AND lease=$2 AND state='processing' RETURNING state,reason,transaction_id tx`,
    [row.id,row.lease,result.state,result.reason,result.tx||null]);
  return done||outcome('processing','new');
}
async function processRow(sql,env,row,consult,manual){
  try{return await finish(sql,row,await reconcile(sql,env,row,consult,manual));}
  catch(e){
    if(e.status===422)return finish(sql,row,review('invalid'));
    if(e.code==='23505'||e.status===409||e.status===404)return finish(sql,row,review('conflict'));
    await finish(sql,row,outcome('retry','unavailable'));
    throw e;
  }
}
export async function ingest(sql,env,box,event,part,xml,issue=null,consult=consultSRI){
  if(!mailOn(env))throw problem(503,'Recepción desactivada.');
  if(!box.allowed)issue='blocked';
  let key=null;
  if(!issue){
    try{key=submitted({xml});keyInfo(key);}catch{key=null;issue='invalid';}
  }
  const ids=[box.merchant_id,sha(event),sha(part)];
  const [row]=await sql.query(`INSERT INTO revale.invoice_mail AS a
    (merchant_id,event_hash,attachment_hash,id,lease,state,reason,target,access_key)
    SELECT $1,$2,$3,$4::uuid,$5::uuid,$6,$7,$8,$9
    WHERE (SELECT count(*) FROM revale.invoice_mail WHERE merchant_id=$1 AND created_at>now()-interval '1 minute')<90
    ON CONFLICT(merchant_id,event_hash,attachment_hash) DO UPDATE SET
       lease=EXCLUDED.lease,attempts=a.attempts+1,updated_at=now(),state='processing'
       WHERE a.state='retry' OR (a.state='processing' AND a.updated_at<now()-interval '2 minutes')
    RETURNING *`,[...ids,randomUUID(),randomUUID(),issue?'review':'processing',issue||'new',box.target||null,key]);
  if(!row){
    const [old]=await sql.query('SELECT state,reason,transaction_id tx FROM revale.invoice_mail WHERE merchant_id=$1 AND event_hash=$2 AND attachment_hash=$3',ids);
    if(!old)throw problem(429,'Demasiados mensajes.');
    return old;
  }
  if(row.state==='review')return review(row.reason);
  return processRow(sql,env,{...row,ruc:box.ruc},consult);
}
export async function retryOne(sql,env,id,manual=null,consult=consultSRI){
  if(!mailOn(env))throw problem(503,'Recepción desactivada.');
  const [row]=await sql.query(`UPDATE revale.invoice_mail a SET lease=$2,attempts=a.attempts+1,state='processing',
    updated_at=now(),reviewed_by=COALESCE($3,a.reviewed_by) FROM revale.merchants m JOIN revale.invoice_mailboxes b
    ON b.merchant_id=m.id AND b.enabled WHERE a.id=$1 AND a.merchant_id=m.id AND m.active AND a.access_key IS NOT NULL
    AND (a.state='retry' OR (a.state='review' AND $3::text IS NOT NULL) OR (a.state='processing' AND a.updated_at<now()-interval '2 minutes'))
    RETURNING a.*,m.tax_id ruc`,[id,randomUUID(),manual?.actor||null]);
  if(!row)throw problem(409,'Este caso ya se procesó o requiere otro XML.');
  return processRow(sql,env,row,consult,manual);
}
export async function retryMail(sql,env){
  if(!mailOn(env))return;
  await ensureMail(sql);
  const rows=await sql.query(`SELECT a.id FROM revale.invoice_mail a JOIN revale.invoice_mailboxes b ON b.merchant_id=a.merchant_id AND b.enabled
    WHERE state IN ('retry','processing') AND access_key IS NOT NULL AND a.updated_at<now()-interval '2 minutes' ORDER BY a.updated_at LIMIT 6`);
  for(const {id} of rows)try{await retryOne(sql,env,id);}catch(e){if(e.status!==409)throw e;}
}
