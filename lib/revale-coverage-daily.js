import {randomUUID} from 'node:crypto';
import {dbScope} from './revale-audit-store.js';
import {source,ensureCoverage,localDay} from './revale-coverage.js';

export function validAddress(address){
  return typeof address==='string'&&address.length<=254&&/^[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(address)&&!address.includes('..');
}
export function mailReady(env){
  return dbScope(env)==='live'&&(!env.VERCEL_ENV||env.VERCEL_ENV==='production')&&
    env.REVALE_COVERAGE_MAIL==='enabled'&&
    validAddress(env.REVALE_COVERAGE_FROM)&&!!env.REVALE_COVERAGE_SEND_KEY;
}
export function message(d){
  const ops=d.target==='ops';
  const count=Number(d.first_count)+Number(d.second_count);
  const subject=ops?'ReVale · Respaldos pendientes de 72 horas o más':'ReVale · Respaldos pendientes de verificación';
  const text=ops?
    ['Control del '+d.day+' · '+d.escalated+(Number(d.escalated)===1?' comprobante pendiente':' comprobantes pendientes')+' con 72 horas o más.',
     'Revisa los casos y coordina el seguimiento con cada comercio en Cobertura documental.',
     'https://comercios.revale.app/admin/#cobertura']:
    ['En el control del '+d.day+' encontramos '+count+(count===1?' comprobante pendiente':' comprobantes pendientes')+' de verificación.',
     'Primer aviso (24 h) · '+d.first_count,'Segundo aviso (48 h) · '+d.second_count,
     'Ingresa con tu usuario de comercio. En Movimientos, abre Facturas pendientes y registra el XML o la clave de acceso del SRI de cada consumo.',
     'Si ya verificaste estos documentos, no hace falta volver a enviarlos.',
     'https://comercios.revale.app/#facturas-pendientes'];
  return {subject,text:text.join('\n\n')};
}
// The dashboard and the merchant inbox are authoritative. Never attach a receipt,
// an identifier, a balance, an employee name or an access key to these emails.
async function deliver(env,d,to){
  const payload={from:env.REVALE_COVERAGE_FROM,to:[to],...message(d)};
  const attempt=()=>fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(6500),headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+env.REVALE_COVERAGE_SEND_KEY,
      'Idempotency-Key':'rv-coverage/'+d.day+'/'+d.target+'/'+encodeURIComponent(d.merchant_id)},
    body:JSON.stringify(payload)});
  let r=await attempt().catch(()=>null);
  if(!r||r.status===429||r.status>=500){
    const seconds=Number(r?.headers?.get('retry-after')||1);
    if(seconds>=0&&seconds<=4){
      await new Promise(resolve=>setTimeout(resolve,Math.max(1000,seconds*1000)));
      r=await attempt();
    }
  }
  if(!r?.ok)throw new Error('El proveedor no aceptó el aviso.');
  return (await r.json()).id;
}

// Only the latest applicable stage is created after a missed run. A repeated
// same-day invocation must not add an event to an already composed digest.
async function record(sql,at,env){
  const day=localDay(at),send=mailReady(env);
  const capture=source+`, reached AS (
    SELECT mid,tx,kind,CASE WHEN hours>=72 THEN 72 WHEN hours>=48 THEN 48 ELSE 24 END AS stage
    FROM due WHERE NOT verified AND hours>=24
  ) INSERT INTO revale.coverage_events(merchant_id,tx,kind,stage,day)
    SELECT mid,tx,kind,stage,$5 FROM reached r WHERE NOT EXISTS(
      SELECT 1 FROM revale.coverage_events e WHERE e.merchant_id=r.mid AND e.tx=r.tx AND e.kind=r.kind AND e.stage>=r.stage)
    AND NOT EXISTS (SELECT 1 FROM revale.coverage_runs WHERE day=$5) ON CONFLICT DO NOTHING`;
  const digest=`INSERT INTO revale.coverage_digests(day,target,merchant_id,first_count,second_count,escalated,state)
    SELECT $1,'merchant',e.merchant_id,count(*) FILTER(WHERE e.stage=24),count(*) FILTER(WHERE e.stage=48),0,
      CASE WHEN $2::boolean AND m.active AND c.address IS NOT NULL THEN 'queued' ELSE 'portal' END
    FROM revale.coverage_events e JOIN revale.merchants m ON m.id=e.merchant_id
    LEFT JOIN revale.coverage_contacts c ON c.merchant_id=m.id
    WHERE e.day=$1 AND e.stage<72 GROUP BY e.merchant_id,m.active,c.address ON CONFLICT DO NOTHING`;
  const escalation=`INSERT INTO revale.coverage_digests(day,target,merchant_id,first_count,second_count,escalated,state)
    SELECT $1,'ops','',0,0,count(*),CASE WHEN $2::boolean THEN 'queued' ELSE 'portal' END
    FROM revale.coverage_events WHERE day=$1 AND stage=72 HAVING count(*)>0 ON CONFLICT DO NOTHING`;
  await sql.transaction([sql.query('SELECT pg_advisory_xact_lock(72638635)'),
    sql.query(capture,[at.toISOString(),null,null,null,day]),
    sql.query(digest,[day,send]),sql.query(escalation,[day,send&&validAddress(env.REVALE_COVERAGE_OPS)]),
    sql.query('INSERT INTO revale.coverage_runs(day,checked_at) VALUES ($1,$2) ON CONFLICT DO NOTHING',[day,at.toISOString()])
  ],{isolationLevel:'Serializable'});
}
async function dispatch(sql,env,day,send){
  const counters={accepted:0,failed:0,skipped:0};
  if(!mailReady(env))return counters;
  // Outside the transaction. An interrupted dispatch is retried with the same
  // provider key only within its day. Never redeliver a stale or modified batch.
  await sql.query(`UPDATE revale.coverage_digests SET state='review'
    WHERE state IN ('sending','queued','failed') AND day<$1`,[day]);
  const ids=await sql.query(`SELECT merchant_id,target FROM revale.coverage_digests
    WHERE day=$1 AND attempts<3 AND (state IN ('queued','failed')
       OR (state='sending' AND updated_at<now()-interval '10 minutes')) ORDER BY target DESC,attempts,merchant_id`,[day]);
  for(const id of ids){
    const lease=randomUUID(),keys=[day,id.target,id.merchant_id,lease];
    const [d]=await sql.query(`UPDATE revale.coverage_digests SET lease=$4,state='sending',updated_at=now(),attempts=attempts+1
      WHERE day=$1 AND target=$2 AND merchant_id=$3 AND attempts<3 AND
      (state IN ('queued','failed') OR (state='sending' AND updated_at<now()-interval '10 minutes'))
      RETURNING day::text,target,merchant_id,first_count,second_count,escalated`,keys);
    if(!d)continue;
    let state='skipped',provider=null;
    const ops=d.target==='ops';
    const [contact]=ops?[{address:env.REVALE_COVERAGE_OPS}]:await sql.query(`
      SELECT c.address FROM revale.coverage_contacts c JOIN revale.merchants m ON m.id=c.merchant_id
      JOIN revale.coverage_runs r ON r.day=$2
      WHERE m.active AND c.merchant_id=$1 AND c.changed_at<=r.checked_at`,[id.merchant_id,day]);
    const [stillOpen]=await sql.query(`SELECT count(*)::int n FROM revale.coverage_events e
      JOIN revale.transactions t ON t.id=e.tx AND t.merchant_id=e.merchant_id
      JOIN revale.benefit_programs p ON p.id=t.program_id
      WHERE e.day=$1 AND (CASE WHEN $2::boolean THEN e.stage=72 ELSE e.stage<72 AND e.merchant_id=$3 END)
      AND t.status IN ('approved','reversed') AND NOT EXISTS (
       SELECT 1 FROM revale.consumption_documents d WHERE d.scope='live' AND d.transaction_id=e.tx
        AND d.merchant_id=e.merchant_id AND d.employer_id=p.employer_id AND d.kind=e.kind AND d.verified_at IS NOT NULL)`,
    [day,ops,id.merchant_id]);
    if(validAddress(contact?.address)&&stillOpen.n>0){
      try{
        provider=await send(env,d,contact.address);
        state=typeof provider==='string'&&provider.length>0?'accepted':'failed';
      }catch{state='failed';}
    }
    await sql.query(`UPDATE revale.coverage_digests SET state=$5,provider_id=$6,updated_at=now(),lease=NULL
      WHERE day=$1 AND target=$2 AND merchant_id=$3 AND lease=$4`,[...keys,state,provider||null]);
    counters[state]++;
  }
  return counters;
}
export async function dailyCoverage(sql,env=process.env,at=new Date(),sender=deliver){
  if(dbScope(env)!=='live')return {sample:true,accepted:0,failed:0};
  await ensureCoverage(sql);
  await record(sql,at,env);
  return {day:localDay(at),...await dispatch(sql,env,localDay(at),sender)};
}
