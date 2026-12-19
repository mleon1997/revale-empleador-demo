import {issueCertificates} from './revale-certificates.js';
import {createHash} from 'node:crypto';
import {isEmployerDemo, employees, problem, moneyValue, MAX_BULK_ROWS} from './revale-employer.js';
import {validatedBonuses} from './revale-bulk-funding.js';
import {isAndreaDemo} from './revale-demo-presentation.js';

// No real treasury configuration, bank reports, approvals, ledgers or balances are written here.
export const demoDDL = `-- Simulated orders and credits have no link to cash receipts, settlement or spendable balances.
CREATE TABLE IF NOT EXISTS revale.demo_bonus_orders (
  id text PRIMARY KEY, order_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  employer_id text NOT NULL CHECK(employer_id='employer_demo_revale'), creator text NOT NULL,
  program_id text NOT NULL, program_name text NOT NULL, concept text NOT NULL,
  total_cents bigint NOT NULL CHECK(total_cents>0), approvals int NOT NULL CHECK(approvals IN (1,2)),
  omitted int, roster jsonb NOT NULL, events jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),credited_at timestamptz
);
CREATE TABLE IF NOT EXISTS revale.demo_bonus_credits (
  order_id text NOT NULL REFERENCES revale.demo_bonus_orders(id), account_id text NOT NULL,
  person_id text NOT NULL, cents bigint NOT NULL CHECK(cents>0), after_cents bigint NOT NULL,
  PRIMARY KEY(order_id,account_id)
);
CREATE INDEX IF NOT EXISTS demo_bonus_account_idx ON revale.demo_bonus_credits(account_id,person_id);
REVOKE ALL ON revale.demo_bonus_orders,revale.demo_bonus_credits FROM PUBLIC;
ALTER TABLE revale.demo_bonus_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE revale.demo_bonus_credits ENABLE ROW LEVEL SECURITY;`;
const ready=new WeakMap();
async function ensure(sql){
  if(!ready.has(sql))ready.set(sql,(async()=>{
    for(const statement of demoDDL.split(';'))if(statement.trim())await sql.query(statement);
  })());
  try{await ready.get(sql);}catch(error){ready.delete(sql);throw error;}
}
export const demoAllowed=(actor,env=process.env)=>env.REVALE_MODE==='demo' && !!actor &&
  isEmployerDemo(actor) && actor.role==='admin' && !!actor.employerUserId;
const guard=(actor,env)=>{if(!demoAllowed(actor,env))throw problem(403,'Esta función es exclusiva de la empresa demo.');};
export const destination=Object.freeze({bank:'Banco Ficticio ReVale',beneficiary:'BENEFIZ S.A. (DEMO)',ruc:'DEMO-SIN-RUC',
  account_type:'Corriente',account_number:'DEMO-XXXX-0001'});
const ref=n=>'RV-DEMO-'+String(n).padStart(6,'0');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const baseFields='id,order_no::text,program_name,concept,total_cents,approvals,omitted,events,created_at,credited_at,jsonb_array_length(roster) AS people';
function stateOf(row){
  const events=row.events, last=events.at(-1), approvals=events.filter(e=>e.step==='approve').length;
  const received=events.filter(e=>e.step==='verify').reduce((s,e)=>s+e.cents,0);
  const due=Number(row.total_cents)-received;
  const next=row.credited_at?'done':approvals<row.approvals?'approve':last?.step==='transfer'?'report':
    last?.step==='report'?'verify':due>0?'transfer':'credit';
  return {id:row.id,reference:ref(row.order_no),program:row.program_name,concept:row.concept,
    created_at:row.created_at,credited_at:row.credited_at,people:row.people,omitted:row.omitted,
    total:Number(row.total_cents)/100,received:received/100,due:due/100,required:row.approvals,
    approvals,next,version:events.length};
}

export async function listDemoOrders(sql,actor,env,offset=0){
  guard(actor,env);await ensure(sql);
  const orders=await sql.query(`SELECT ${baseFields} FROM revale.demo_bonus_orders
    WHERE employer_id=$1 AND creator=$2 ORDER BY order_no::bigint DESC LIMIT 6 OFFSET $3`,
    [actor.employerId,actor.employerUserId,offset]);
  return {items:orders.slice(0,5).map(stateOf),more:orders.length>5};
}

export async function createDemoOrder(sql,actor,env,body,bulk){
  guard(actor,env);await ensure(sql);
  const program=String(body.program_id||'');
  const batch=bulk?await validatedBonuses(sql,actor,body):null;
  const items=batch?.items??body.items, concept=batch?.reference||String(body.external_reference||'').trim();
  if(!program||!Array.isArray(items)||!items.length||items.length>MAX_BULK_ROWS||concept.length>120)
    throw problem(400,'Revisa el beneficio, la referencia y los colaboradores.');
  const available=new Map((await employees(sql,actor.employerId,program)).filter(e=>e.funding_ready).map(e=>[e.enrollment_id,e]));
  const unique=new Set();
  const roster=items.map(i=>{
    const employee=available.get(String(i?.enrollment_id));
    if(!employee||employee.account_id!==i.account_id||unique.has(employee.account_id))
      throw problem(409,'La nómina cambió. Actualiza los datos antes de continuar.');
    unique.add(employee.account_id);
    return {enrollment_id:employee.enrollment_id,person_id:employee.person_id,account_id:employee.account_id,
      name:[employee.first_name,employee.last_name].filter(Boolean).join(' '),cents:Math.round(moneyValue(i.amount)*100)};
  }).sort((a,b)=>a.enrollment_id.localeCompare(b.enrollment_id));
  const total=roster.reduce((n,i)=>n+i.cents,0);
  const id='sim_'+hash([actor.employerId,actor.employerUserId,program,concept,bulk?'excel':body.request_id,
    roster.map(i=>[i.enrollment_id,i.account_id,i.cents])]);
  const [saved]=await sql.query(`INSERT INTO revale.demo_bonus_orders
    (id,employer_id,creator,program_id,program_name,concept,total_cents,approvals,omitted,roster)
    SELECT $1,b.employer_id,$3,b.id,b.name,$5,$6::bigint,CASE WHEN $6::bigint>p.threshold*100 THEN 2 ELSE 1 END,$7,$8::jsonb
    FROM revale.benefit_programs b JOIN revale.employer_approval_policies p ON p.employer_id=b.employer_id
    WHERE b.employer_id=$2 AND b.id=$4 AND b.active AND b.currency='USD'
    ON CONFLICT(id) DO NOTHING RETURNING id`,
    [id,actor.employerId,actor.employerUserId,program,concept,total,batch?.preview.omitted??null,JSON.stringify(roster)]);
  if(!saved)await loadOrder(sql,actor,id);
  return {batch:{id},idempotent:!saved,simulation:true};
}
async function loadOrder(sql,actor,id){
  const [row]=await sql.query(`SELECT ${baseFields},roster,program_id FROM revale.demo_bonus_orders
    WHERE id=$1 AND employer_id=$2 AND creator=$3`,[id,actor.employerId,actor.employerUserId]);
  if(!row)throw problem(404,'No se encontró la recarga de prueba.');
  return row;
}

export async function demoDetail(sql,actor,env,id){
  guard(actor,env);await ensure(sql);
  const row=await loadOrder(sql,actor,id), data=stateOf(row);
  const after=new Map();
  if(row.credited_at){
    const balances=await sql.query('SELECT account_id,after_cents FROM revale.demo_bonus_credits WHERE order_id=$1',[id]);
    for(const b of balances)after.set(b.account_id,Number(b.after_cents)/100);
  }
  const items=row.roster.map(r=>({name:r.name,amount:r.cents/100,after:after.get(r.account_id)}));
  const order=data.next==='transfer'?{
    ...data,status:'ready',demo:true,destination,employer:'Empresa Demo ReVale',tax_id:'DEMO',
    revision:hash([id,data.version,data.due,destination])
  }:{status:'unavailable'};
  const certificates=data.received>0?await issueCertificates(sql,actor.employerId,id,env,actor.employerUserId):[];
  if(order.status==='ready'){
    const {archiveOrder}=await import('./revale-audit-store.js');
    await archiveOrder(sql,actor,env,id,order);
  }
  return {data,items,events:row.events,order,certificates};
}

// Compare-and-swap the exact phase. A retry cannot approve twice, duplicate a payment,
// or credit a second time. The final transition and all demo credits commit together.
export async function advanceDemoOrder(sql,actor,env,body){
  guard(actor,env);await ensure(sql);
  const row=await loadOrder(sql,actor,body.id), d=stateOf(row);
  if(d.next==='done'||body.version!==d.version||body.step!==d.next)
    throw problem(409,'La prueba cambió. Vuelve a abrirla desde Recargas.');
  const event={step:d.next,at:new Date().toISOString()};
  if(d.next==='transfer'){
    const amount=String(body.amount??'').trim().replace(',','.');
    if(!/^\d{1,10}(\.\d{1,2})?$/.test(amount))throw problem(400,'Usa hasta dos decimales.');
    const cents=Math.round(Number(amount)*100);
    if(!cents||cents>Math.round(d.due*100))throw problem(400,'El monto debe estar entre USD 0,01 y el saldo pendiente.');
    event.cents=cents;
    event.operation='SIM-'+row.order_no+'-'+String(d.version+1).padStart(2,'0');
  }else if(['report','verify'].includes(d.next)){
    const previous=row.events.at(-1);
    event.cents=previous.cents;event.operation=previous.operation;
  }
  const credit=d.next==='credit';
  if(credit){
    const active=new Map((await employees(sql,actor.employerId,row.program_id)).filter(e=>e.funding_ready).map(e=>[e.enrollment_id,e]));
    if(d.due!==0||row.roster.some(i=>active.get(i.enrollment_id)?.account_id!==i.account_id ||
        active.get(i.enrollment_id)?.person_id!==i.person_id))
      throw problem(409,'La nómina cambió o faltan fondos simulados. Prepara una nueva prueba.');
  }
  const mutation=`UPDATE revale.demo_bonus_orders SET events=events||jsonb_build_array($5::jsonb),
    credited_at=CASE WHEN $6::boolean THEN now() ELSE NULL END
    WHERE id=$1 AND employer_id=$2 AND creator=$3 AND credited_at IS NULL AND jsonb_array_length(events)=$4 RETURNING id,roster`;
  const statement=credit?`WITH done AS (${mutation}), credits AS (
    INSERT INTO revale.demo_bonus_credits(order_id,account_id,person_id,cents,after_cents)
    SELECT d.id,r.account_id,r.person_id,r.cents,r.cents+COALESCE((
      SELECT SUM(c.cents) FROM revale.demo_bonus_credits c WHERE c.account_id=r.account_id AND c.person_id=r.person_id),0)
    FROM done d CROSS JOIN LATERAL jsonb_to_recordset(d.roster) r(account_id text,person_id text,cents bigint)
    RETURNING order_id) SELECT DISTINCT order_id FROM credits`:mutation;
  const [updated]=await sql.transaction([sql.query(statement,[d.id,actor.employerId,actor.employerUserId,
    d.version,JSON.stringify(event),credit])],{isolationLevel:'Serializable'});
  if(!updated.length)throw problem(409,'La prueba cambió. Actualiza la recarga.');
  if(credit||d.next==='verify'){
    // The demo transaction has already committed. Reopening the order retries incomplete issuance.
    try{await issueCertificates(sql,actor.employerId,d.id,env,actor.employerUserId);}
    catch{console.error('REVALE_DEMO_CERTIFICATE_PENDING');}
  }
  return {id:d.id};
}

export async function employeeDemoCredits(sql,actor,env=process.env){
  if(env.REVALE_MODE!=='demo'||!isAndreaDemo(actor)||actor.benefit?.employer_id!=='employer_demo_revale'||!actor.benefit.account_id)return null;
  const [exists]=await sql.query("SELECT to_regclass('revale.demo_bonus_credits') IS NOT NULL AS ready");
  if(!exists?.ready)return null;
  const [row]=await sql.query(`SELECT d.order_no::text,(c.cents/100.0)::float8 AS amount,
    (sum(c.cents) OVER ()/100.0)::float8 AS total
    FROM revale.demo_bonus_credits c JOIN revale.demo_bonus_orders d ON d.id=c.order_id
    WHERE c.account_id=$1 AND c.person_id=$2 AND d.employer_id=$3 AND d.credited_at IS NOT NULL
    ORDER BY c.after_cents DESC LIMIT 1`,[actor.benefit.account_id,actor.personId,actor.benefit.employer_id]);
  return row?{reference:ref(row.order_no),amount:row.amount,total:row.total}:null;
}
