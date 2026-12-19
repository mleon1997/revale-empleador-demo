import {problem} from './revale-employer.js';
import {demoAllowed,listDemoOrders} from './revale-demo-orders.js';
import {paymentReference,ensurePaymentReferences} from './revale-payment-reference.js';
import {argsFor,nowMonth,dbScope,ensureAudit,sha} from './revale-audit-store.js';

export const precedingMonth=(s=nowMonth())=>new Date(Date.UTC(+s.slice(0,4),+s.slice(5)-2,1)).toISOString().slice(0,7);
export function auditContext(actor,env,query){
  if(!actor?.employerId||!actor.employerUserId||!['admin','finance'].includes(actor.role))
    throw problem(403,'Restringido a Administración y Finanzas.');
  const mode=String(query.source||'books'),month=String(query.month||'');
  if(!['books','simulation','example'].includes(mode)||mode!=='books'&&!demoAllowed(actor,env))
    throw problem(403,'Este ejemplo solo está disponible para la cuenta de demostración.');
  if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)||month>nowMonth())
    throw problem(400,'Elige un mes válido hasta el mes actual.');
  const scope=mode==='books'?dbScope(env):mode;
  const next=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),1)).toISOString().slice(0,10);
  return {actor,env,scope,owner:mode==='books'?'':actor.employerUserId,month,source:mode,
    start:month+'-01T00:00:00-05:00',end:next+'T00:00:00-05:00',sample:scope!=='live',
    open:month===nowMonth(),allowXML:scope==='live'&&env.REVALE_AUDIT_XML_RELEASE==='enabled'};
}
const baseDemo={name:'Empresa Demo ReVale',tax_id:'DEMO'};
const sum=(rows,k)=>rows.reduce((s,r)=>s+Number(r[k]),0);
const monthOf=(m,d)=>m+'-'+String(d).padStart(2,'0');
export function example(c){
  const {month}=c,day=i=>monthOf(month,c.open?1:i),ref='RV-EJ-'+month.replace('-','');
  const batch={id:ref,reference:ref,amount:20000,concept:'Alimentación de ejemplo',date:day(1)};
  const rows=[
    ['Andrea Martínez','Café del Parque',3500,2,true,false],
    ['Luis Vega','Comedor del Río',2750,4,true,false],
    ['Andrea Martínez','Bistró Central',1250,5,false,false],
    ['Luis Vega','Comedor del Río',1000,6,true,true]
  ].map(([person,merchant,amount,d,verified,reversed],i)=>{
    const id=ref+'-T'+(i+1),date=day(d),number='EJ-001-00000'+(101+i);
    const file=(kind,num)=>({number:num,verified:true,available:true,xml:
      '<?xml version="1.0" encoding="UTF-8"?>\n<muestra validezFiscal="ninguna"><tipo>'+kind+'</tipo><numero>'+num+
      '</numero><transaccion>'+id+'</transaccion><importeUSD>'+(amount/100).toFixed(2)+'</importeUSD></muestra>'});
    return {id,personId:person.startsWith('Andrea')?'A':'L',person,merchant,ruc:'DEMO-0'+[1,2,3,2][i],date,amount,program:'Alimentación',
      charge:amount,refund:reversed?amount:0,returned:reversed?day(7):null,reference:id,
      invoice:verified?file('Factura',number):null,note:reversed?file('Nota de crédito','EJ-NC-0001'):null};
  });
  return {company:baseDemo,initial:0,credited:20000,rows,batches:[batch],allocations:[
    {personId:'A',person:'Andrea Martínez',amount:12000,reference:ref,date:day(1)},
    {personId:'L',person:'Luis Vega',amount:8000,reference:ref,date:day(1)}]};
}
async function simulations(sql,c){
  await listDemoOrders(sql,c.actor,c.env);
  const params=[c.actor.employerId,c.owner,c.start,c.end];
  const batch=await sql.query(`SELECT id,'RV-DEMO-'||lpad(order_no::text,GREATEST(6,length(order_no::text)),'0') AS reference,
    concept,total_cents amount,roster,(credited_at AT TIME ZONE 'America/Guayaquil')::date::text AS date
    FROM revale.demo_bonus_orders o WHERE employer_id=$1 AND creator=$2 AND
    (created_at>=$3 AND created_at<$4 OR credited_at>=$3 AND credited_at<$4 OR EXISTS
    (SELECT 1 FROM jsonb_array_elements(o.events) v WHERE v->>'step'='verify' AND (v->>'at')::timestamptz>=$3
       AND (v->>'at')::timestamptz<$4)) ORDER BY order_no`,params);
  const [opening]=await sql.query('SELECT COALESCE(sum(total_cents),0)::text initial FROM revale.demo_bonus_orders WHERE employer_id=$1 AND creator=$2 AND credited_at<$3',params.slice(0,3));
  const allocations=batch.filter(b=>b.date?.startsWith(c.month)).flatMap(b=>b.roster.map(r=>({
    personId:r.person_id,person:r.name,amount:Number(r.cents),date:b.date,reference:b.reference})));
  return {company:baseDemo,initial:Number(opening.initial),credited:sum(allocations,'amount'),
    rows:[],allocations,batches:batch.map(({roster,...b})=>b)};
}
const day=col=>"("+col+" AT TIME ZONE 'America/Guayaquil')::date::text";
async function books(sql,c){
  await ensurePaymentReferences(sql);
  const params=[c.actor.employerId,c.start,c.end];
  const posted="COALESCE(t.reversed_at,CASE WHEN t.status='reversed' THEN t.approved_at END)";
  const [companies,totals,rows,allocations,batches]=await sql.transaction([
    sql.query('SELECT name,tax_id FROM revale.employers WHERE id=$1',[params[0]]),
    sql.query(`WITH alloc AS (
       SELECT COALESCE(sum(a.amount) FILTER (WHERE a.effective_at<$2),0) prior,
         COALESCE(sum(a.amount) FILTER (WHERE a.effective_at>=$2),0) credited,
         COALESCE(bool_or(a.status<>'active' OR a.expires_at<$3),false) uncertain
       FROM revale.benefit_allocations a JOIN revale.benefit_programs p ON p.id=a.program_id
       WHERE p.employer_id=$1 AND a.effective_at<$3),
     spent AS (SELECT COALESCE(sum(t.amount) FILTER(WHERE t.approved_at<$2 AND (${posted} IS NULL OR ${posted}>=$2)),0) prior,
       COALESCE(bool_or(t.status='reversed' AND t.reversed_at IS NULL),false) uncertain
       FROM revale.transactions t JOIN revale.benefit_programs p ON p.id=t.program_id
       WHERE p.employer_id=$1 AND t.approved_at<$3 AND t.status IN ('approved','reversed'))
     SELECT round((a.prior-s.prior)*100)::text initial,round(a.credited*100)::text credited,
       a.uncertain OR s.uncertain AS uncertain FROM alloc a CROSS JOIN spent s`,params),
    sql.query(`SELECT t.id,p.id "personId",p.first_name||' '||p.last_name person,b.name program,m.name merchant,to_jsonb(m)->>'tax_id' ruc,
       COALESCE(nullif(to_jsonb(t)->>'reference',''),t.id) reference, ${day('t.approved_at')} date,
       CASE WHEN ${posted}<$3 THEN ${day(posted)} END AS returned,
       round(t.amount*100)::bigint amount,CASE WHEN t.approved_at>=$2 THEN round(t.amount*100)::bigint ELSE 0 END charge,
       CASE WHEN ${posted}>=$2 AND ${posted}<$3 THEN round(t.amount*100)::bigint ELSE 0 END refund,
       EXISTS(SELECT 1 FROM revale.invoices i WHERE i.transaction_id=t.id AND i.status='matched') registered,
       (SELECT jsonb_object_agg(d.kind,jsonb_build_object('number',d.number,'verified',d.verified_at IS NOT NULL,
         'at',d.verified_at,'total',d.total_cents,'available',d.released_at IS NOT NULL AND $5::boolean,
         'via',CASE WHEN d.registered_by LIKE 'invoice-mail/%' THEN 'mail' END,'fingerprint',d.digest)) FROM revale.consumption_documents d
         WHERE d.scope=$4 AND d.transaction_id=t.id AND d.employer_id=$1 AND d.merchant_id=t.merchant_id) docs
       FROM revale.transactions t JOIN revale.benefit_programs b ON b.id=t.program_id
       JOIN revale.persons p ON p.id=t.person_id JOIN revale.merchants m ON m.id=t.merchant_id
       WHERE b.employer_id=$1 AND t.status IN ('approved','reversed') AND t.approved_at<$3
         AND (t.approved_at>=$2 OR ${posted}>=$2 AND ${posted}<$3) ORDER BY t.approved_at,t.id LIMIT 25001`,
       [...params,c.scope,c.allowXML]),
    sql.query(`SELECT p.id "personId",p.first_name||' '||p.last_name person,round(a.amount*100)::bigint amount,
      ${day('a.effective_at')} date,${paymentReference()} reference,a.status
      FROM revale.benefit_allocations a JOIN revale.benefit_programs b ON b.id=a.program_id
      JOIN revale.employee_enrollments e ON e.id=a.enrollment_id AND e.program_id=a.program_id
      JOIN revale.persons p ON p.id=e.person_id LEFT JOIN revale.funding_batches fb ON fb.id=a.funding_batch_id AND fb.employer_id=$1
      WHERE b.employer_id=$1 AND a.effective_at>=$2 AND a.effective_at<$3 ORDER BY a.effective_at,a.id LIMIT 25001`,params),
    sql.query(`SELECT fb.id,${paymentReference()} reference,fb.external_reference concept,round(fb.amount*100)::bigint amount,
      ${day('fb.created_at')} date,fb.status FROM revale.funding_batches fb WHERE fb.employer_id=$1 AND (
        fb.created_at>=$2 AND fb.created_at<$3 OR EXISTS (SELECT 1 FROM revale.employer_funding_receipts r
        WHERE r.funding_batch_id=fb.id AND r.employer_id=$1 AND r.created_at>=$2 AND r.created_at<$3)
        OR EXISTS (SELECT 1 FROM revale.funding_batch_items i WHERE i.funding_batch_id=fb.id AND i.allocated_at>=$2 AND i.allocated_at<$3))
      ORDER BY fb.created_at,fb.id`,params)
  ],{isolationLevel:'Serializable'});
  if(!companies[0])throw problem(404,'Empresa no disponible.');
  if(rows.length>25000||allocations.length>25000)throw problem(413,'El mes excede las 25.000 filas por hoja. Solicita el consolidado a ReVale.');
  for(const r of rows){
    r.invoice=r.docs?.invoice||null;r.note=r.docs?.note||null;delete r.docs;
    for(const k of ['charge','refund','amount'])r[k]=Number(r[k]);
  }
  for(const r of allocations)r.amount=Number(r.amount);
  const t=totals[0];
  return {company:companies[0],initial:Number(t.initial),credited:Number(t.credited),
    uncertain:t.uncertain||sum(allocations,'amount')!==Number(t.credited),rows,batches,allocations};
}
export const docStatus=(r,k,sample)=>r[k]?.verified?(sample?'Verificada · muestra':'Verificada en el SRI'):
  r[k]||k==='invoice'&&r.registered?'Registrada sin verificar':'Pendiente';
export async function loadPeriod(sql,c){
  await ensureAudit(sql);
  const data=c.scope==='example'?example(c):c.scope==='simulation'?await simulations(sql,c):await books(sql,c);
  const mail=c.scope==='example'?await (await import('./revale-mail-example.js')).applyExampleMail(sql,c,data):undefined;
  const {company,rows,batches,initial,credited,allocations}=data;
  const reqs=await sql.query(`SELECT transaction_id,kind FROM revale.audit_requests
    WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND transaction_id=ANY($4::text[])`,[...argsFor(c),rows.map(r=>r.id)]);
  const requested=new Set(reqs.map(r=>r.transaction_id+'|'+r.kind));
  const docs=[];
  for(const r of rows)for(const k of r.refund?['invoice','note']:['invoice']){
    const requestedBefore=requested.has(r.id+'|'+k);
    docs.push({tx:r.id,kind:k,label:k==='invoice'?'Factura':'Nota de crédito',date:k==='note'?r.returned:r.date,merchant:r.merchant,
      via:r[k]?.via,amount:k==='invoice'?r.amount:r.refund,status:docStatus(r,k,c.sample),available:!!r[k]?.available,
      verified:!!r[k]?.verified,number:r[k]?.number||'',requested:requestedBefore});
  }
  const consumed=sum(rows,'charge'),refunds=sum(rows,'refund'),net=consumed-refunds;
  const valid=initial>=0&&initial+credited-net>=0&&!data.uncertain;
  const invoices=docs.filter(d=>d.kind==='invoice'),verified=invoices.filter(d=>d.verified).length;
  const totals={initial:valid?initial:null,credited,consumed,refunds,net,closing:valid?initial+credited-net:null,
    count:invoices.length,verified,pending:invoices.length-verified,coverage:invoices.length?Math.round(10000*verified/invoices.length)/100:null,
    notes:docs.length-invoices.length,notesPending:docs.filter(d=>d.kind==='note'&&!d.verified).length,
    attached:docs.filter(d=>d.available).length,orders:batches.length};
  const facts={month:c.month,scope:c.scope,sample:c.sample,open:c.open,company,totals};
  const revision=sha(JSON.stringify([facts,rows,allocations,batches]));
  return {facts,rows,docs,batches,allocations,revision,mail};
}
