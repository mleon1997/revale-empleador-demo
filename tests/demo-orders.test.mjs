import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {readFileSync} from 'node:fs';
import {employerFixture} from './employer-fixture.mjs';
import {createEmployerHandler} from '../api/employer.js';
import {demoDDL,employeeDemoCredits} from '../lib/revale-demo-orders.js';

const {db,sql,principal}=await employerFixture();
after(()=>db.close());
const env={REVALE_MODE:'demo',REVALE_PAYMENT_ACCOUNT:'{"verified":true,"bank":"Must not appear"}'};
const user={personId:'person_demo_andrea',email:'andrea.demo@revale.app',benefit:{account_id:'acct_demo_andrea',employer_id:principal.employerId}};
const call=async (action,input={},actor=principal,config=env)=>{
  const handler=createEmployerHandler({database:async()=>sql,authenticate:async()=>actor,ensureSchema:async()=>{},paymentEnv:config});
  const response={headers:{},status(code){this.code=code;return this;},setHeader(k,v){this.headers[k]=v;return this;},json(v){this.data=v;return this;},send(v){return this.json(v);}};
  const post=['preview-bonuses','demo-submit-excel','demo-submit-manual','demo-advance'].includes(action);
  await handler({method:post?'POST':'GET',body:post?input:{},query:{action,...(post?{}:input)},
    headers:{host:'empresas.revale.app',origin:'https://empresas.revale.app'}},response);
  return response;
};
const upload=async(name,value=35.15,second=0)=>{
  const opts={program_id:'program_demo_food',external_reference:name};
  const result=await call('bonus-template',opts);
  const book=await new ExcelJS.Workbook().xlsx.load(result.data);
  book.worksheets[0].getCell('E2').value=value;
  book.worksheets[0].getCell('E3').value=second;
  const payload={...opts,file:{name:'bonos.xlsx',content:Buffer.from(await book.xlsx.writeBuffer()).toString('base64')}};
  const preview=await call('preview-bonuses',payload);
  return {...payload,revision:preview.data.revision};
};
const detail=async id=>(await call('demo-detail',{id})).data;
const step=async(id,step,amount)=>{
  const {data}=await detail(id);
  assert.equal(data.next,step);
  const result=await call('demo-advance',{id,version:data.version,step,amount});
  assert.equal(result.code,200,JSON.stringify(result.data));
  return await detail(id);
};
test('demo routes require the exact demo employer, administrator and environment',async()=>{
  assert.equal(demoDDL,readFileSync(new URL('../db/migrations/20261220_demo_bonus_orders.sql',import.meta.url),'utf8').trim());
  assert.equal((await call('demo-orders',{},null)).code,401);
  for(const action of ['demo-submit-excel','demo-submit-manual','demo-orders','demo-detail','demo-advance','demo-order','demo-pdf']){
    for(const diff of [{email:'another@demo.revale.app'},{employerId:'other'},{role:'viewer'},{role:'hr'},{role:'finance'}])
      assert.equal((await call(action,{demo:true},{...principal,...diff})).code,403);
    for(const config of [{},{REVALE_MODE:'live'}])assert.equal((await call(action,{demo:true},principal,config)).code,403);
  }
  assert.equal((await call('dashboard',{},principal,{REVALE_MODE:'live'})).data.simulation,null);
  assert.equal((await call('demo-detail',{id:'fund_real'})).code,404);
  assert.equal(await employeeDemoCredits(sql,user),null);
});
test('Excel to individual demo credit with partial transfer, mock proof, bank confirmation and idempotency',async()=>{
  const body=await upload('QA');
  assert.equal((await call('demo-submit-excel',{...body,revision:'stale'})).code,409);
  const result=await call('demo-submit-excel',body);
  const id=result.data.batch.id;
  assert.equal((await call('demo-submit-excel',body)).data.idempotent,true);
  assert.equal((await call('demo-detail',{id},{...principal,employerUserId:'other'})).code,404);
  assert.equal((await call('demo-pdf',{id})).code,409);
  assert.equal((await call('demo-advance',{id,step:'credit',version:0})).code,409);
  const {order}=await step(id,'approve');
  assert.equal(order.omitted,1);
  assert.equal(order.people,1);
  assert.equal(order.due,35.15);
  assert.match(order.reference,/^RV-DEMO-/);
  assert.match(order.destination.account_number,/DEMO/);
  assert.equal((await call('payment-order-pdf',{id,revision:order.revision})).code,404);
  const res=await call('demo-pdf',{id,revision:order.revision});
  assert.equal(res.code,200);
  assert.match(res.headers['Cache-Control'],/no-store/);
  assert.match((await PDFDocument.load(res.data)).getTitle(),/MUESTRA/);
  for(const amount of [0,-2,100,'1.101'])assert.equal((await call('demo-advance',{id,version:1,step:'transfer',amount})).code,400);
  await step(id,'transfer','5,15');
  assert.equal((await call('demo-pdf',{id,revision:order.revision})).code,409);
  await step(id,'report');
  assert.deepEqual((await detail(id)).certificates,[]);
  const partial=await step(id,'verify');
  assert.equal(partial.certificates.length,1);
  const [receipt]=partial.certificates;
  assert.equal(receipt.kind,'receipt');assert.equal(receipt.amount,5.15);
  assert.equal(receipt.signed,false);assert.equal(receipt.sample,true);
  assert.equal(receipt.reference,order.reference);
  const pdf=await call('certificate-pdf',{code:receipt.code,amount:999});
  assert.equal(pdf.code,200);
  assert.match((await PDFDocument.load(pdf.data)).getTitle(),/MUESTRA/);
  for(const action of ['certificate-pdf','certificate-check']){
    const params={code:receipt.code};
    assert.equal((await call(action,params,{...principal,employerUserId:'other'})).code,404);
    assert.equal((await call(action,params,{...principal,role:'finance'})).code,404);
    assert.equal((await call(action,params,principal,{REVALE_MODE:'live'})).code,404);
  }
  assert.equal(partial.order.due,30);
  assert.equal(partial.order.reference,order.reference);
  assert.equal((await call('demo-pdf',{id,revision:order.revision})).code,409);
  assert.equal((await call('demo-advance',{id,step:'credit',version:4})).code,409);
  await step(id,'transfer',30);await step(id,'report');await step(id,'verify');
  assert.equal(await employeeDemoCredits(sql,user),null);
  const done=await step(id,'credit');
  assert.equal(done.data.next,'done');
  assert.deepEqual(done.certificates.map(c=>[c.kind,c.amount]),[['receipt',5.15],['receipt',30],['credit',35.15]]);
  assert.equal(done.certificates[2].people,1);
  assert.equal(new Set(done.certificates.map(c=>c.code)).size,3);
  for(const {code} of done.certificates){
    const original=await call('certificate-pdf',{code});
    assert.equal(original.code,200);
    const {certificate}= (await call('certificate-check',{code})).data;
    assert.equal(certificate.digest,createHash('sha256').update(original.data).digest('hex'));
    assert.equal(certificate.sample,true);assert.equal(certificate.signed,false);
  }
  assert.deepEqual((await call('certificate-pdf',{code:receipt.code})).data,pdf.data);
  assert.deepEqual((await detail(id)).certificates,done.certificates);
  assert.equal(done.items[0].after,35.15);
  assert.equal((await call('demo-advance',{id,step:'credit',version:7})).code,409);
  assert.equal((await call('demo-orders')).data.items[0].next,'done');
  assert.equal((await employeeDemoCredits(sql,user)).total,35.15);
  assert.equal(await employeeDemoCredits(sql,user,{REVALE_MODE:'live'}),null);
  assert.equal(await employeeDemoCredits(sql,{...user,personId:'luis'}),null);
  assert.equal(await employeeDemoCredits(sql,{...user,benefit:{...user.benefit,account_id:'a2'}}),null);
});
test('two mock approvals, one post per collaborator, previous demo balance and untouched financial tables',async()=>{
  const {id}=(await call('demo-submit-excel',await upload('QA 2',30,5000))).data.batch;
  assert.equal((await step(id,'approve')).data.next,'approve');
  assert.equal((await call('demo-advance',{id,version:0,step:'approve'})).code,409);
  await step(id,'approve');await step(id,'transfer',5030);await step(id,'report');await step(id,'verify');
  const d=await step(id,'credit');
  assert.equal(d.items.length,2);
  assert.equal((await employeeDemoCredits(sql,user)).total,65.15);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM revale.demo_bonus_credits'))[0].n,3);
  for(const table of ['funding_batches','employer_funding_receipts','benefit_allocations','ledger_entries','employer_funding_approvals','employer_transfer_reports'])
    assert.equal((await sql.query('SELECT count(*)::int n FROM revale.'+table))[0].n,0,table);
  assert.equal(Number((await sql.query("SELECT balance FROM revale.benefit_accounts WHERE id='acct_demo_andrea'"))[0].balance),99.05);
});
test('manual demo uses the same pathway and refuses ineligible accounts and roster changes',async()=>{
  const body={program_id:'program_demo_food',request_id:'request-1',items:[{account_id:'acct_demo_andrea',enrollment_id:'1',amount:10}]};
  assert.equal((await call('demo-submit-manual',{...body,items:[{...body.items[0],account_id:'foreign'}]})).code,409);
  const {id}=(await call('demo-submit-manual',body)).data.batch;
  await step(id,'approve');await step(id,'transfer',10);await step(id,'report');await step(id,'verify');
  await db.exec("UPDATE revale.employee_enrollments SET status='ended' WHERE id=1");
  assert.equal((await call('demo-advance',{id,step:'credit',version:4})).code,409);
  assert.equal((await employeeDemoCredits(sql,user)).total,65.15);
});
