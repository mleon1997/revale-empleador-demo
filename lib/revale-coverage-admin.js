import {dbScope} from './revale-audit-store.js';
import {problem} from './revale-employer.js';
import {ensureCoverage,localDay,period,gaps,pageOffset,summary,normalizeRows,stageOf} from './revale-coverage.js';
import {mailReady,message,validAddress} from './revale-coverage-daily.js';

const sampleMerchants=[
  ['bistro','Bistró Central',7,[['RV-EJ-101',12.50],['RV-EJ-102',8.75]]],
  ['parque','Café del Parque',16,[]],
  ['rio','Comedor del Río',12,[['RV-EJ-103',10,'note']]],
  ['terraza','La Terraza',20,[['RV-EJ-104',14]]]
];
// The sandbox is entirely synthetic. Reconstruct its timeline from a tiny scenario,
// never from live credentials, merchants, employee records or the dispatch queue.
export function demoCoverage(query,at=new Date()){
  const step=Number(query.step||0);
  if(![0,1,2,3].includes(step))throw problem(400,'Etapa no disponible.');
  const fixed=new Map();
  for(const tok of String(query.fixed||'').split(',').filter(Boolean)){
    const [tx,s]=tok.split('.');
    if(!sampleMerchants.some(m=>m[3].some(([t])=>t===tx))||!/^([0-3])$/.test(s)||+s>step)
      throw problem(400,'Usa únicamente comprobantes de muestra.');
    fixed.set(tx,+s);
  }
  const base=+at-3*86400000;
  const items=[],history=[];
  const byMerchant={};
  for(const [id,name,total,docs] of sampleMerchants){
    const open=docs.filter(([tx])=>!fixed.has(tx));
    const rows=open.map(([tx,amount,kind='invoice'])=>({
      tx,amount,kind,hours:step*24,stage:stageOf(step*24),unpaid:true,registered:false,
      occurred:new Date(base).toISOString()
    }));
    const missing=rows.filter(r=>r.kind==='invoice').length;
    items.push({id,name,total,active:true,verified:total-missing,notes:rows.length-missing,oldest:rows.length?step*24:null,
      first:step===1?rows.length:0,second:step===2?rows.length:0,escalated:step===3?rows.length:0,unpaid:rows.length});
    byMerchant[id]=rows;
    for(let i=1;i<=Math.min(2,step);i++){
      const n=docs.filter(([tx])=>(fixed.get(tx)??4)>=i).length;
      if(n)history.push({day:localDay(base+i*86400000),target:'merchant',merchant_id:id,name,state:'sample',
        first_count:i===1?n:0,second_count:i===2?n:0,escalated:0});
    }
  }
  if(step===3){
    const n=sampleMerchants.flatMap(m=>m[3]).filter(([tx])=>(fixed.get(tx)??4)>=3).length;
    if(n)history.push({day:localDay(at),target:'ops',state:'sample',first_count:0,second_count:0,escalated:n});
  }
  return {sample:true,step,...normalizeRows(items),byMerchant,
    history:history.reverse().sort((a,b)=>b.day.localeCompare(a.day)).map(d=>({...d,...message(d)}))};
}
export async function manageCoverage(sql,actor,method,query={},env=process.env,at=new Date()){
  if(!actor?.adminUserId||!['ops','finance','superadmin'].includes(actor.role))throw problem(403,'Acceso restringido.');
  if(!['GET','POST'].includes(method))throw problem(405,'Método no disponible.');
  if(env.REVALE_MODE==='demo'&&method==='GET')return demoCoverage(query,at);
  if(dbScope(env)!=='live')throw problem(403,'Acción no disponible en este entorno.');
  const canConfigure=actor.role==='superadmin';
  if(method==='POST'&&!canConfigure)throw problem(403,'Solo Superadmin administra los destinatarios.');
  await ensureCoverage(sql);
  const merchant=String(query.merchant||'');
  if(method==='POST'){
    const address=String(query.address??'').trim().toLowerCase();
    if(query.op!=='contact'||typeof query.address!=='string'||query.confirmed!==true||!merchant||(address&&!validAddress(address)))
      throw problem(400,'Confirma el correo de la persona responsable de facturación.');
    const [row]=await sql.query(`INSERT INTO revale.coverage_contacts(merchant_id,address,changed_by)
      SELECT id,$2,$3 FROM revale.merchants WHERE id=$1 AND active ON CONFLICT(merchant_id)
      DO UPDATE SET address=EXCLUDED.address,changed_by=EXCLUDED.changed_by,changed_at=now()
      RETURNING merchant_id`,[merchant,address||null,actor.adminUserId]);
    if(!row)throw problem(404,'Comercio no disponible.');
    return {saved:true};
  }
  const start=period(query.days,at);
  if(merchant){
    const detail=await gaps(sql,at,merchant,{start,offset:pageOffset(query.offset),unpaid:query.unpaid==='1'});
    if(canConfigure){
      const [contact]=await sql.query('SELECT address FROM revale.coverage_contacts WHERE merchant_id=$1',[merchant]);
      detail.address=contact?.address||'';
    }
    return detail;
  }
  const [items,history,[last]]=await Promise.all([
    summary(sql,at,start),
    sql.query(`SELECT d.day::text,d.target,d.merchant_id,m.name,d.state,d.attempts,d.first_count,d.second_count,d.escalated
      FROM revale.coverage_digests d LEFT JOIN revale.merchants m ON d.merchant_id=m.id
      ORDER BY d.day DESC,d.target DESC,d.updated_at DESC,d.merchant_id LIMIT 100`),
    sql.query('SELECT checked_at FROM revale.coverage_runs ORDER BY day DESC LIMIT 1')
  ]);
  return {...normalizeRows(items),history:history.map(d=>({...d,...message(d)})),
    sample:false,lastRun:last?.checked_at||null,canConfigure,mail:mailReady(env),
    opsMail:mailReady(env)&&validAddress(env.REVALE_COVERAGE_OPS)};
}
