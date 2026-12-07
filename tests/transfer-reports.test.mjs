import test from 'node:test';
import assert from 'node:assert/strict';
import {employerFixture} from './employer-fixture.mjs';
import {createEmployerHandler} from '../api/employer.js';
import {fundingDetail} from '../lib/revale-employer.js';
import {readFileSync} from 'node:fs';
import {transferDDL,ensureTransferReports,submitReport,listBatchReports,reportFile,reviewQueue,reviewReport,candidates,sendProof} from '../lib/revale-transfer-reports.js';

test('migration matches the schema used by serverless handlers',()=>assert.equal(transferDDL,readFileSync(new URL('../db/migrations/20261207_transfer_reports.sql',import.meta.url),'utf8').trim()));

test('private employer evidence and bank verification are independent',async()=>{
  const {db,sql,principal}=await employerFixture();
  const h=createEmployerHandler({database:async()=>sql,authenticate:async(_sql,req)=>req.principal,ensureSchema:async()=>{}});
  async function call(action,principal,method='GET',body={},query={}){
    let result;const res={headers:{},status(n){this.code=n;return this;},setHeader(k,v){this.headers[k]=v;return this;},json(value){result={status:this.code,value,headers:this.headers};return this;},send(value){return this.json(value);}};
    await h({method,query:{action,...query},body,principal,headers:{host:'empresas.revale.app',origin:'https://empresas.revale.app'}},res);return result;
  }
  const today='2026-01-01',data=n=>Buffer.from('%PDF-1.4\n% fixture '+n+'\n%%EOF').toString('base64');
  const body=(op,amount,i=op)=>({id:'batch',amount,transferred_on:today,operation:op,file_base64:data(i)});
  const state=()=>fundingDetail(sql,principal.employerId,'batch').then(r=>r.batch);
  try{
    await ensureTransferReports(sql);
    await db.exec(`INSERT INTO revale.funding_batches(id,employer_id,program_id,amount) VALUES ('batch','employer_demo_revale','program_demo_food',180);
    INSERT INTO revale.funding_batch_items(funding_batch_id,enrollment_id,account_id,amount) VALUES ('batch',1,'acct_demo_andrea',180)`);
    const a=await call('report-transfer',principal,'POST',body('ABC-120',120));assert.equal(a.status,201,JSON.stringify(a.value));
    const aid=a.value.report.id;
    assert.equal((await state()).cash_net,0);assert.equal((await state()).funding_gap,180);
    assert.equal((await sql.query('SELECT count(*)::int AS n FROM revale.ledger_entries'))[0].n,0);
    assert.equal((await call('funding-detail',principal,'GET',{},{id:'batch'})).value.pending_reported,120);
    assert.equal((await call('report-transfer',principal,'POST',body('ABC-120',120))).status,409);
    assert.equal((await call('report-transfer',principal,'POST',body('ABC-061',61))).status,409);
    assert.equal((await call('report-transfer',principal,'POST',{...body('ABC-60',60),file_base64:''})).status,400);
    assert.equal((await call('report-transfer',principal,'POST',{...body('ABC-60',60),file_base64:Buffer.from('hello').toString('base64')})).status,400);
    assert.equal((await call('report-transfer',principal,'POST',{...body('ABC-60',60),file_base64:'a'.repeat(2800000)})).status,400);
    for(const role of ['hr','viewer']){
      assert.equal((await call('report-transfer',{...principal,role},'POST',body('x',1))).status,403);
      assert.equal((await call('transfer-proof',{...principal,role},'GET',{},{id:aid})).status,403);
      assert.deepEqual((await call('funding-detail',{...principal,role},'GET',{},{id:'batch'})).value.transfer_reports,[]);
    }
    assert.equal((await call('transfer-proof',{...principal,employerId:'other'},'GET',{},{id:aid})).status,404);
    assert.equal((await call('report-transfer',{...principal,employerId:'other'},'POST',body('ABC2',1))).status,409);
    assert.equal((await call('transfer-proof',null,'GET',{},{id:aid})).status,401);
    const download=await call('transfer-proof',principal,'GET',{},{id:aid});assert.equal(download.status,200);
    assert.equal(download.value.toString('base64'),data('ABC-120'));assert.match(download.headers['Content-Disposition'],/^attachment/);
    await sql.query("INSERT INTO revale.employer_funding_receipts(id,funding_batch_id,employer_id,amount,bank_reference,bank_posted_on) VALUES('bank1','batch',$1,120,'ABC-120',$2)",[principal.employerId,today]);
    assert.equal((await listBatchReports(sql,principal.employerId,'batch'))[0].status,'verified');assert.equal((await state()).funding_gap,60);
    assert.equal((await reviewQueue(sql,0)).reports.length,0);
    const c=await submitReport(sql,principal,body('BAD-60',60));const reviewer={adminUserId:'finance-reviewer'};
    await reviewReport(sql,reviewer,{id:c.id,decision:'reject',note:'La imagen corresponde a otra operación.'});
    const b=await submitReport(sql,principal,body('BANK-60',60));assert.equal((await reviewQueue(sql,0)).reports.length,1);
    assert.deepEqual(await candidates(sql,b.id),[]);
    await assert.rejects(reviewReport(sql,reviewer,{id:b.id,decision:'link',receipt_id:'bank1'}),{status:409});
    await sql.query("INSERT INTO revale.employer_funding_receipts(id,funding_batch_id,employer_id,amount,bank_reference,bank_posted_on) VALUES('bank2','batch',$1,60,'REF-DIFFERENT',$2)",[principal.employerId,today]);
    assert.deepEqual((await candidates(sql,b.id)).map(r=>r.id),['bank2']);
    await reviewReport(sql,reviewer,{id:b.id,decision:'link',receipt_id:'bank2'});
    assert.equal((await reviewQueue(sql,0)).reports.length,0);assert.equal((await state()).funding_gap,0);assert.equal((await state()).allocated_amount,0);
    assert.equal((await call('report-transfer',principal,'POST',body('new',10))).status,409);
    assert.equal((await sql.query('SELECT count(*)::int n FROM revale.employer_funding_receipts'))[0].n,2);
    await sql.query("UPDATE revale.funding_batches SET metadata=jsonb_build_object('company_approval_required',true) WHERE id='batch'");
    await sql.query("UPDATE revale.employer_funding_receipts SET status='voided'");
    assert.equal((await call('report-transfer',principal,'POST',body('pending-approval',5))).status,409);
  }finally{await db.close();}
});
