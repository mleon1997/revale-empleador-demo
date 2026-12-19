import {problem} from './revale-employer.js';
import {configure,ensureMail,mailOn,sendAddress} from './revale-mail-store.js';
import {reasonText,retryOne} from './revale-mail-match.js';

export async function manageMail(sql,principal,method,body={},env=process.env,consult){
  const actor=principal?.adminUserId,canConfigure=principal?.role==='superadmin';
  if(!actor||(!canConfigure&&principal.role!=='finance'))throw problem(403,'Acceso restringido.');
  if(!mailOn(env)){
    if(method!=='GET')throw problem(403,'Recepción de correo desactivada en este entorno.');
    return {active:false,sample:env.REVALE_MODE==='demo',items:[],merchants:[]};
  }
  await ensureMail(sql);
  if(method==='GET'){
    const offset=Math.min(100000,Math.max(0,Number.parseInt(body.offset,10)||0));
    const rows=await sql.query(`SELECT a.id,m.name merchant,a.created_at,a.state,a.reason,a.transaction_id,a.target,
        a.attempts,b.enabled AND a.access_key IS NOT NULL AND m.active AS can_retry,
        CASE WHEN a.access_key IS NOT NULL THEN substring(a.access_key,25,3)||'-'||substring(a.access_key,28,3)||'-'||substring(a.access_key,31,9) END AS number
      FROM revale.invoice_mail a JOIN revale.merchants m ON m.id=a.merchant_id
      JOIN revale.invoice_mailboxes b ON b.merchant_id=m.id
      WHERE ($1::boolean OR a.state IN ('review','retry','processing'))
      ORDER BY a.created_at DESC,a.id LIMIT 26 OFFSET $2`,[body.filter==='all',offset]);
    const merchants=canConfigure?await sql.query(`SELECT m.id,m.name,b.alias,b.enabled,b.senders FROM revale.merchants m
      LEFT JOIN revale.invoice_mailboxes b ON b.merchant_id=m.id WHERE m.active ORDER BY m.name,m.id`):[];
    return {active:true,canConfigure,more:rows.length>25,offset,
      items:rows.slice(0,25).map(r=>({...r,label:reasonText[r.reason]})),
      merchants:merchants.map(m=>({id:m.id,name:m.name,enabled:!!m.enabled,
        senders:m.senders||[],address:m.enabled?sendAddress(m,env):null}))};
  }
  if(method!=='POST')throw problem(405,'Método no disponible.');
  if(body.op==='configure'){
    const box=await configure(sql,principal,body);
    return {address:body.enabled?sendAddress(box,env):null};
  }
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.id))throw problem(400,'Selecciona un caso.');
  if(body.op==='dismiss'){
    const [row]=await sql.query(`UPDATE revale.invoice_mail SET state='dismissed',reviewed_by=$2,updated_at=now()
      WHERE id=$1 AND state IN ('review','retry') RETURNING id`,[body.id,actor]);
    if(!row)throw problem(409,'El caso ya se procesó.');
    return {message:'Caso cerrado sin vincular.'};
  }
  if(body.op!=='retry')throw problem(400,'Acción no disponible.');
  const tx=String(body.tx||'').trim()||null;
  if((tx&&!/^[A-Za-z0-9_-]{1,100}$/.test(tx))||(!tx&&body.mixed===true))throw problem(400,'Verifica el código de la transacción.');
  const r=await retryOne(sql,env,body.id,{actor,tx,mixed:body.mixed===true},consult);
  return {state:r.state,message:reasonText[r.reason]};
}
