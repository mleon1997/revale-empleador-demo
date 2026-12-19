import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { employerFixture } from './employer-fixture.mjs';
import { createEmployerHandler } from '../api/employer.js';
import { requestFunding, funding } from '../lib/revale-employer.js';
import { decideFunding } from '../lib/revale-employer-governance.js';
import { paymentReferenceDDL, ensurePaymentReferences } from '../lib/revale-payment-reference.js';
import { submitReport } from '../lib/revale-transfer-reports.js';
import { candidateScore, ensureBankReconciliationSchema, generateBankMatchSuggestions } from '../lib/revale-bank-reconciliation.js';

const {db,sql,principal}=await employerFixture();
after(()=>db.close());
const hr={...principal,employerUserId:'requester',role:'hr',authUserId:'21111111-1111-4111-8111-111111111111'};
await sql.query(`INSERT INTO revale.employer_users(id,employer_id,display_name,email,role,auth_user_id)
  VALUES('requester',$1,'Talento Humano','requester@example.test','hr',$2)`,[hr.employerId,hr.authUserId]);
await db.exec(`CREATE TABLE revale.treasury_bank_accounts(id text PRIMARY KEY,bank_name text,account_number_last4 text,
   purpose text,currency text,is_primary boolean,active boolean);
   INSERT INTO revale.treasury_bank_accounts VALUES ('qa','Banco de Prueba','0123','client_funds','USD',true,true);`);
const account={verified:true,treasury_id:'qa',bank:'Banco de Prueba',account_type:'Corriente',account_number:'0000000123',
  beneficiary:'BENEFIZ S.A.',ruc:'0000000000001'};
const env={REVALE_MODE:'live',REVALE_PAYMENT_ACCOUNT:JSON.stringify(account)};
const create=async request_id=>(await requestFunding(sql,hr,{request_id,program_id:'program_demo_food',external_reference:'Beneficio enero',amount_per_employee:50.05,expected_employee_count:2})).batch;
const approve=id=>decideFunding(sql,principal,{id,decision:'approve'});
async function call(id,action='payment-order',actor=principal,paymentEnv=env,revision=''){
  const h=createEmployerHandler({database:async()=>sql,authenticate:async()=>actor,ensureSchema:async()=>{},paymentEnv});
  const res={headers:{},status(n){this.code=n;return this;},setHeader(k,v){this.headers[k]=v;return this;},json(v){this.data=v;return this;},send(v){return this.json(v);}};
  await h({method:'GET',query:{action,id,revision,account_number:'123',amount:'40'},headers:{}},res);
  return res;
}
const download=(id,revision,actor=principal,config=env)=>call(id,'payment-order-pdf',actor,config,revision);

test('unique sequence, existing batches, retries, independent employer labels and long order numbers',async()=>{
  assert.equal(paymentReferenceDDL,readFileSync(new URL('../db/migrations/20261219_payment_references.sql',import.meta.url),'utf8').trim());
  const one=await create('order-retry-1');
  assert.match(one.payment_reference,/^RV-\d{6}$/);
  assert.equal((await create('order-retry-1')).payment_reference,one.payment_reference);
  assert.notEqual((await create('order-retry-2')).payment_reference,one.payment_reference);
  await ensurePaymentReferences(sql);
  const rows=await funding(sql,principal.employerId);
  assert.equal(rows.funding.find(r=>r.id===one.id).payment_reference,one.payment_reference);
  await db.exec(`ALTER TABLE revale.funding_batches ALTER COLUMN payment_number RESTART WITH 1000000`);
  assert.equal((await create('order-seven')).payment_reference,'RV-1000000');
});

test('order access is authenticated, tenant scoped, role gated and requires the actual approved roster',async()=>{
  const {id}=await create('order-private');
  assert.equal((await download(id,'',null)).code,401);
  assert.equal((await download(id,'',{...principal,employerId:'other'})).code,404);
  assert.equal((await download(id,'',{...principal,role:'viewer'})).code,403);
  assert.equal((await download(id,'')).code,409);
  assert.equal((await call(id)).data.order.status,'unavailable');
  await approve(id);
  const detail=(await call(id,'funding-detail',hr)).data;
  assert.equal(detail.payment_order.status,'ready');
  assert.equal(detail.batch.payment_reference,detail.payment_order.reference);
  assert.equal((await call(id,'funding-detail',{...principal,role:'viewer'})).data.payment_order,null);
  await sql.query('UPDATE revale.funding_batch_items SET amount=1 WHERE funding_batch_id=$1',[id]);
  assert.equal((await download(id,detail.payment_order.revision)).code,409);
  const rejected=await create('order-rejected');
  await decideFunding(sql,principal,{id:rejected.id,decision:'reject',note:'Las asignaciones requieren una corrección.'});
  assert.equal((await download(rejected.id,'')).code,409);
});

test('unverified, malformed, demo, mismatched or inactive bank accounts never yield payment instructions or a PDF',async()=>{
  const {id}=await create('order-blocked');
  await approve(id);
  const ok=(await call(id)).data.order;
  assert.equal(ok.status,'ready');
  const variants=[{}, {...env,REVALE_MODE:'demo'}, {...env,VERCEL_ENV:'preview'}, {...env,REVALE_PAYMENT_ACCOUNT:'bad'},
    ...[{verified:false},{bank:'Banco distinto'},{treasury_id:'wrong'},{account_number:'0000000124'},
      {account_number:123},{ruc:'1'},{account_type:'Cuenta'},{beneficiary:'Otra empresa'}]
      .map(fields=>({...env,REVALE_PAYMENT_ACCOUNT:JSON.stringify({...account,...fields})}))];
  for(const config of variants){
    const detail=await call(id,'funding-detail',principal,config);
    assert.equal(detail.code,200);
    assert.deepEqual(detail.data.payment_order,{status:'unverified'});
    assert.equal(JSON.stringify(detail.data).includes(account.account_number),false);
    assert.equal((await download(id,ok.revision,principal,config)).code,409);
  }
  for(const change of ["purpose='operating'","is_primary=false","active=false","currency='EUR'"]){
    await db.exec('UPDATE revale.treasury_bank_accounts SET '+change);
    assert.equal((await download(id,ok.revision)).code,409);
    await db.exec("UPDATE revale.treasury_bank_accounts SET purpose='client_funds',is_primary=true,active=true,currency='USD'");
  }
});

test('private PDF uses current totals, pauses during verification and cannot be replayed after a partial or full payment',async()=>{
  const {id,payment_reference}=await create('order-PDF-1');
  await approve(id);
  const order=(await call(id)).data.order;
  assert.equal(order.due,100.1);
  assert.equal(order.destination.account_number,account.account_number);
  assert.equal(order.people,2);
  assert.ok(!JSON.stringify(order).includes('Andrea'));
  assert.equal((await download(id,'')).code,409);
  const pdf=await download(id,order.revision);
  assert.equal(pdf.code,200);
  assert.equal(pdf.headers['Content-Type'],'application/pdf');
  assert.match(pdf.headers['Cache-Control'],/no-store/);
  assert.ok(pdf.headers['Content-Disposition'].includes(payment_reference+'.pdf'));
  const parsed=await PDFDocument.load(pdf.data);
  assert.equal(parsed.getPageCount(),1);
  assert.ok(parsed.getTitle().includes(payment_reference));
  await submitReport(sql,principal,{id,amount:60,operation:'AB-100',transferred_on:'2026-01-01',
    file_base64:Buffer.from('%PDF-1.4\n% demo\n%%EOF').toString('base64')});
  assert.deepEqual((await call(id)).data.order,{status:'verifying'});
  assert.equal((await download(id,order.revision)).code,409);
  const pay=(op,amount)=>sql.query(`INSERT INTO revale.employer_funding_receipts
   (id,funding_batch_id,employer_id,amount,bank_reference,bank_posted_on) VALUES ($1,$2,$3,$4,$1,'2026-01-01')`,[op,id,principal.employerId,amount]);
  await pay('AB-100',60);
  const partial=(await call(id)).data.order;
  assert.equal(partial.due,40.1);
  assert.equal(partial.reference,payment_reference);
  assert.equal((await download(id,order.revision)).code,409);
  assert.equal((await download(id,partial.revision)).code,200);
  await pay('AB-101',40.1);
  assert.equal((await download(id,partial.revision)).code,409);
  assert.equal((await sql.query('SELECT count(*)::int n FROM revale.ledger_entries'))[0].n,0);
});

test('statement suggestions recognize RV codes in reference or description, and avoid conflicting orders',()=>{
  const order={type:'funding_batch',paymentReference:'RV-000125',signedAmount:200,date:'2026-12-19'};
  const score=(reference,description='',amount=200)=>candidateScore({bank_reference:reference,description,amount,booking_date:order.date},order).score;
  assert.equal(score('RV-000125'),100);
  assert.ok(score('Bank-123','pago rv000125',50)>=55);
  assert.equal(score('RV-000126'),0);
  assert.equal(score('RV-000125','RV-000126'),0);
  assert.equal(score('RV-0001251'),0);
});

test('bank import suggests the exact approved order even after 14 days and never posts cash',async()=>{
  await db.exec(`ALTER TABLE revale.employer_funding_receipts ADD COLUMN treasury_account_id text;
    ALTER TABLE revale.employer_funding_refunds ADD COLUMN treasury_account_id text;
    CREATE TABLE revale.settlement_payouts (id text,amount numeric,payout_reference text,completed_at timestamptz,
      scheduled_at timestamptz,status text,settlement_id text,source_treasury_account_id text);
    CREATE TABLE revale.treasury_internal_transfers (id text,amount numeric,bank_reference text,bank_posted_on date,
      transfer_type text,to_account_id text,from_account_id text,status text);`);
  await ensureBankReconciliationSchema(sql);
  const order=await create('order-recon-1'), other=await create('order-recon-2');
  await approve(order.id);
  await approve(other.id);
  await sql.query("UPDATE revale.funding_batches SET created_at=now()-interval '30 days' WHERE id=$1",[order.id]);
  await sql.query(`INSERT INTO revale.bank_statement_imports(id,treasury_account_id,filename,file_format,file_hash)
    VALUES('demo','qa','extracto.csv','csv','demo')`);
  await sql.query(`INSERT INTO revale.bank_statement_entries(id,import_id,treasury_account_id,booking_date,
    description,bank_reference,amount,fingerprint) VALUES ('entry','demo','qa',current_date,$1,'NRO1234',100.10,'unique')`,
    ['PAGO '+order.payment_reference]);
  assert.equal((await generateBankMatchSuggestions(sql,'demo')).suggested,1);
  const [suggestion]=await sql.query("SELECT * FROM revale.bank_statement_entries WHERE id='entry'");
  assert.equal(suggestion.suggested_id,order.id);
  assert.equal(suggestion.match_status,'suggested');
  assert.equal((await call(order.id)).data.order.due,100.1);
});

test('migration backfills old records once and preserves the reference on subsequent startups', async()=>{
  const {db:legacy,sql:client}=await employerFixture();
  try{
    await legacy.exec(`ALTER TABLE revale.funding_batches DROP COLUMN payment_number;
      INSERT INTO revale.funding_batches(id,employer_id,program_id,amount)
      VALUES ('legacy-a','employer_demo_revale','program_demo_food',100), ('legacy-b','employer_demo_revale','program_demo_food',100);`);
    await ensurePaymentReferences(client);
    const select=()=>client.query('SELECT id,payment_number::text FROM revale.funding_batches ORDER BY id');
    const rows=await select();
    assert.notEqual(rows[0].payment_number,rows[1].payment_number);
    await ensurePaymentReferences(client);
    assert.deepEqual(await select(),rows);
  }finally{await legacy.close();}
});
