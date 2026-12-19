import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {employerFixture} from './employer-fixture.mjs';
import {createEmployerHandler} from '../api/employer.js';
import {requestFunding} from '../lib/revale-employer.js';
import {decideFunding} from '../lib/revale-employer-governance.js';
import {certificateDDL,issueCertificates} from '../lib/revale-certificates.js';
import {registerFundingReceipt,confirmFundingBatchAtomic} from '../lib/revale-admin-funding.js';
import {ensureSafeguardingSchema} from '../lib/revale-safeguarding.js';

const {db,sql,principal}=await employerFixture();
after(()=>db.close());
const hr={...principal,role:'hr',employerUserId:'maker',authUserId:'21111111-1111-4111-8111-111111111111'};
await sql.query(`INSERT INTO revale.employer_users(id,employer_id,display_name,email,role,auth_user_id)
  VALUES('maker',$1,'Nómina','maker@example.test','hr',$2)`,[principal.employerId,hr.authUserId]);
await db.exec("CREATE TABLE IF NOT EXISTS revale.settlement_payouts(id text PRIMARY KEY)");
await ensureSafeguardingSchema(sql);
await db.exec(`INSERT INTO revale.treasury_bank_accounts(id,bank_name,account_name,account_number_last4,purpose,is_primary)
  VALUES('qa','Banco de Prueba','QA','0123','client_funds',true)`);
const env={REVALE_MODE:'demo'};
const live={REVALE_MODE:'live',REVALE_PAYMENT_ACCOUNT:JSON.stringify({verified:true,treasury_id:'qa',
  bank:'Banco de Prueba',account_type:'Corriente',account_number:'0000000123',beneficiary:'BENEFIZ S.A.',ruc:'0000000000001'})};
async function call(action,params,actor=principal,config=env){
  const h=createEmployerHandler({database:async()=>sql,authenticate:async()=>actor,ensureSchema:async()=>{},paymentEnv:config});
  const res={headers:{},status(n){this.code=n;return this;},setHeader(k,v){this.headers[k]=v;return this;},json(v){this.data=v;return this;},send(v){return this.json(v);}};
  await h({method:'GET',query:{action,...params},headers:{}},res);
  return res;
}
const count=async id=>(await sql.query('SELECT count(*)::int n FROM revale.funding_certificates WHERE batch_id=$1',[id]))[0].n;
async function create(request_id){
  const {batch}=await requestFunding(sql,hr,{request_id,program_id:'program_demo_food',external_reference:'Alimentación enero',amount_per_employee:50.05,expected_employee_count:2});
  await decideFunding(sql,principal,{id:batch.id,decision:'approve'});
  return batch.id;
}
const pay=(id,amount,ref)=>registerFundingReceipt(sql,{fundingBatchId:id,amount,actorId:'QA',
  bankReference:ref,bankPostedOn:'2026-12-19',treasuryAccountId:'qa'});
const detail=async id=>(await call('funding-detail',{id})).data.certificates;

test('real funding workflow issues one immutable PDF per confirmed deposit and one after the last credit',async()=>{
  assert.equal(certificateDDL,readFileSync(new URL('../db/migrations/20261221_funding_certificates.sql',import.meta.url),'utf8').trim());
  const id=await create('receipt-check-1');
  assert.deepEqual(await detail(id),[]);
  assert.equal((await pay(id,40.10,'OP-A')).code,'ok');
  assert.equal(await count(id),1);
  const [doc]=await detail(id);
  assert.equal(doc.kind,'receipt');assert.equal(doc.amount,40.10);assert.equal(doc.operation,'OP-A');
  assert.equal((await confirmFundingBatchAtomic(sql,id)).code,'funds_not_received');
  assert.equal((await pay(id,40.10,'OP-A')).idempotent,true);
  assert.equal((await pay(id,60,'OP-B')).ready,true);
  assert.equal(await count(id),2);
  assert.deepEqual((await detail(id)).map(c=>c.kind),['receipt','receipt']);
  assert.equal((await confirmFundingBatchAtomic(sql,id)).code,'ok');
  assert.equal(await count(id),3);
  const certificates=await detail(id);
  const credited=certificates.find(c=>c.kind==='credit');
  assert.equal(credited.people,2);assert.equal(credited.amount,100.10);assert.equal(credited.sample,true);
  assert.equal(credited.reference,doc.reference);
  assert.equal((await confirmFundingBatchAtomic(sql,id)).idempotent,true);
  assert.equal(await count(id),3);
  for(const {code} of certificates){
    const pdf=await call('certificate-pdf',{code});
    assert.equal(pdf.code,200);
    assert.match(pdf.headers['Cache-Control'],/private, no-store/);
    assert.equal(pdf.headers['Content-Type'],'application/pdf');
    const parsed=await PDFDocument.load(pdf.data);
    assert.equal(parsed.getPageCount(),1);assert.match(parsed.getTitle(),/MUESTRA/);
    const check=await call('certificate-check',{code});
    assert.equal(check.data.certificate.digest,createHash('sha256').update(pdf.data).digest('hex'));
    assert.deepEqual((await call('certificate-pdf',{code,amount:1,operation:'tamper'},hr)).data,pdf.data);
  }
});

test('private certificates are restricted by account, role, mode and current posting status',async()=>{
  const id=await create('receipt-check-2');
  const {receipt}=await pay(id,100.10,'OP-C');
  assert.equal((await confirmFundingBatchAtomic(sql,id)).code,'ok');
  const list=await detail(id);
  assert.equal(list.length,2);
  for(const {code} of list)for(const a of ['certificate-pdf','certificate-check']){
    assert.equal((await call(a,{code},null)).code,401);
    assert.equal((await call(a,{code},{...principal,employerId:'other'})).code,404);
    assert.equal((await call(a,{code},{...principal,role:'viewer'})).code,403);
    assert.equal((await call(a,{code},principal,live)).code,404);
    assert.equal((await call(a,{code:'not-a-code'})).code,404);
  }
  await sql.query("UPDATE revale.employer_funding_receipts SET status='voided' WHERE id=$1",[receipt.id]);
  for(const {code} of list)assert.equal((await call('certificate-pdf',{code})).code,404);
  assert.deepEqual(await detail(id),[]);
});

test('live and preview are isolated, missing configuration cannot issue live originals, historical receipts recover once',async()=>{
  const id=await create('receipt-check-3');
  await pay(id,100.10,'OP-D');
  const issue=config=>issueCertificates(sql,principal.employerId,id,config);
  assert.deepEqual(await issue({REVALE_MODE:'live'}),[]);
  assert.equal((await issue({...live,VERCEL_ENV:'preview'}))[0].sample,true);
  const [f]=await issue(live);
  assert.equal(f.sample,false);assert.equal(f.signed,false);
  const grab=()=>call('certificate-pdf',{code:f.code},principal,live);
  const original=await grab();
  assert.equal(original.code,200);
  assert.doesNotMatch((await PDFDocument.load(original.data)).getTitle(),/MUESTRA/);
  assert.equal((await call('certificate-check',{code:f.code})).code,404);
  await sql.query("UPDATE revale.employers SET name='Otra denominación' WHERE id=$1",[principal.employerId]);
  assert.equal((await issue(live))[0].code,f.code);
  assert.deepEqual((await grab()).data,original.data);
  await sql.query("UPDATE revale.funding_certificates SET pdf='bad' WHERE code=$1",[f.code]);
  assert.equal((await grab()).code,404);
});
