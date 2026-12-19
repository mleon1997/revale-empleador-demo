import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import {PDFDocument} from 'pdf-lib';
import {employerFixture} from './employer-fixture.mjs';
import {createEmployerHandler} from '../api/employer.js';
import {nowMonth,sha} from '../lib/revale-audit-store.js';
import {precedingMonth} from '../lib/revale-audit-data.js';
import {evidenceDDL} from '../lib/revale-audit-evidence.js';
import {ensureTransferReports,submitReport} from '../lib/revale-transfer-reports.js';
const {db,sql,principal}=await employerFixture();
after(()=>db.close());
const month=precedingMonth(),sample={source:'example',month},books={source:'books',month:nowMonth()};
const operator={...principal,role:'finance'},demo={REVALE_MODE:'demo'},live={REVALE_MODE:'live'};
async function call(action,body=sample,post=false,actor=principal,env=demo){
  const h=createEmployerHandler({database:async()=>sql,authenticate:async()=>actor,ensureSchema:async()=>{},paymentEnv:env});
  const res={headers:{},status(v){this.code=v;return this;},setHeader(k,v){this.headers[k]=v;return this;},json(d){this.data=d;return this;},send(b){return this.json(b);}};
  await h({method:post?'POST':'GET',body:post?body:{},query:{action:'audit-'+action,...(post?{}:body)},headers:{host:'empresas.revale.app',origin:'https://empresas.revale.app'}},res);
  return res;
}
const excel=async bytes=>new ExcelJS.Workbook().xlsx.load(bytes);
const zip=bytes=>JSZip.loadAsync(bytes,{checkCRC32:true});
const xlsx=async b=>({name:'nomina.xlsx',content:Buffer.from(await b.xlsx.writeBuffer()).toString('base64')});
const review=(payroll,scope=sample)=>call('review',{...scope,payroll},true);
test('eight folders, integrity, pending XML, sample-only contracts and linked reversals',async()=>{
  assert.equal(evidenceDDL,readFileSync('db/migrations/20261224_audit_support.sql','utf8').trim());
  const summary=(await call('summary')).data;
  const {amount,settled,movements,rosterRevision}=summary.pack;
  assert.equal(amount,7500);assert.equal(settled,5);assert.equal(movements,5);
  const result=await call('zip',{...sample,revision:summary.revision,evidenceRevision:summary.pack.revision},true);
  assert.equal(result.code,200);
  const z=await zip(result.data),prefix='ReVale-'+month+'-Muestra/';
  for(const folder of ['01-Marco-contractual','02-Fondeos','03-Anticipos','04-Acreditaciones','05-Consumos','06-Comprobantes-fiscales','07-Liquidaciones','08-Cumplimiento-laboral'])
    assert.ok(z.file(new RegExp('/'+folder+'/')).length,folder);
  const hashes=await z.file(prefix+'SHA256.txt').async('string');
  for(const line of hashes.trim().split('\n')){
    const [digest,path]=line.split('  ');
    assert.equal(sha(await z.file(prefix+path).async('nodebuffer')),digest);
  }
  assert.equal(hashes.trim().split('\n').length,Object.values(z.files).filter(f=>!f.dir).length-1);
  assert.equal(z.file(/\.docx$/).length,3);
  for(const f of z.file(/\.docx$/)){
    const doc=await zip(await f.async('nodebuffer'));
    assert.match(await doc.file('word/document.xml').async('string'),/BORRADOR/);
  }
  const ledger=(await excel(await z.file(/Detalle-liquidaciones/)[0].async('nodebuffer'))).worksheets[0];
  assert.equal(ledger.getCell('H6').value,-10);
  assert.equal(ledger.getCell('K6').value,'Reverso conciliado');
  assert.equal((await call('mail',{...sample,mode:'valid'},true)).code,200);
  const current=(await call('summary')).data;
  assert.equal(current.pack.rosterRevision,rosterRevision);assert.notEqual(current.revision,summary.revision);
  assert.equal((await call('zip',{...sample,revision:summary.revision},true)).code,409);
});
test('payroll checks credit vs net, joint limit, missing values, cents, duplicates, hidden formulas and period boundaries',async()=>{
  const {payroll}= (await review({demo:true})).data;
  assert.equal(payroll.exceeded,1);assert.equal(payroll.different,1);
  assert.equal(payroll.rows.find(r=>r.role===8500).excess,1500);
  const b=await excel((await call('template')).data),sh=b.worksheets[0];
  const check=async(basis='credit')=>review({basis,file:await xlsx(b)});
  assert.equal((await check()).data.payroll.missing,2);
  sh.getCell('E2').value=1000;sh.getCell('F2').value=80;sh.getCell('G2').value=120;
  sh.getCell('E3').value=400.04;sh.getCell('F3').value=0.01;sh.getCell('G3').value=80;
  const r=(await check()).data.payroll;assert.equal(r.missing,0);assert.equal(r.different,0);
  assert.equal(r.rows[0].cap,8000);assert.equal(r.rows[0].excess,1);
  assert.equal(r.rows[1].excess,0);
  const byNet=(await check('net')).data.payroll;
  assert.equal(byNet.different,2);assert.equal(byNet.rows.find(r=>r.role===8000).difference,5250);
  const file=await xlsx(b);
  const output=await call('zip',{...sample,payroll:{file}},true);
  const z=await zip(output.data);
  const sheet=(await excel(await z.file(/Conciliacion-rol.xlsx/)[0].async('nodebuffer'))).worksheets[0];
  assert.equal(sheet.getCell('J3').value,.01);
  assert.equal((await review({file},{...sample,month:precedingMonth(month)})).code,400);
  assert.equal((await check('unknown')).code,400);
  sh.getCell('E2').value={formula:'100+100',result:200};assert.equal((await check()).code,400);
  sh.getCell('E2').value=-5;assert.equal((await check()).code,400);
  sh.getCell('E2').value=1000;sh.getCell('B2').value='Otra persona';assert.equal((await check()).code,409);
  sh.getRow(2).values=sh.getRow(3).values;assert.equal((await check()).code,400);
  assert.equal((await review({demo:true},books)).code,403);
  assert.equal((await call('review',{...sample,payroll:{file}},true,{...principal,role:'hr'})).code,403);
  assert.equal((await sql.query("SELECT count(*)::int n FROM revale.audit_access WHERE details::text LIKE '%400.04%'"))[0].n,0);
});
test('private company PDFs are scoped, checked, never assumed signed, and have optimistic replacement',async()=>{
  const before=(await call('summary')).data.pack;
  const content=(await call('pdf')).data.toString('base64'),input={...sample,kind:'policy',simulated:true};
  assert.equal((await call('support',{...input,content},true)).code,403);
  const upload={...books,kind:'agreement',content};
  assert.equal((await call('support',{...upload,content:'abc'},true,principal,live)).code,400);
  assert.equal((await call('support',upload,true,principal,live)).code,200);
  const real=await zip((await call('zip',books,true,operator,live)).data);
  assert.equal(await real.file(/Aportado-Convenio.pdf/)[0].async('base64'),content);
  assert.equal((await call('support',{...input,kind:'../../bad'},true)).code,400);
  assert.equal((await call('support',{...input,...books},true,operator,live)).code,403);
  const first=await call('support',input,true);assert.equal(first.code,200);
  assert.equal((await call('support',input,true)).code,409);
  assert.equal((await call('support',{...input,previous:first.data.digest},true)).code,200);
  assert.equal((await call('summary',sample,false,{...principal,employerUserId:'second'})).data.pack.docs.length,0);
  assert.equal((await call('summary',{...sample,month:precedingMonth(month)})).data.pack.docs.length,0);
  assert.equal((await call('zip',{...sample,evidenceRevision:before.revision},true)).code,409);
  const packed=await zip((await call('zip')).data);
  assert.equal(sha(await packed.file(/Aportado-Politica.pdf/)[0].async('nodebuffer')),(await call('summary')).data.pack.docs[0].digest);
  assert.equal(packed.file(/Aportado-Convenio.pdf/).length,0);
  await db.exec("UPDATE revale.audit_support SET digest='wrong' WHERE scope='example'");
  assert.equal((await call('zip')).code,409);
});
test('live evidence needs a matching bank entry for the same merchant and excludes another employer',async()=>{
  await db.exec(`ALTER TABLE revale.merchants ADD COLUMN tax_id text;UPDATE revale.merchants SET tax_id='1234567890001';
   CREATE TABLE revale.settlement_payouts(settlement_id text,id text,amount numeric,status text,attempt_no int);
   CREATE TABLE revale.settlement_reconciliations(merchant_id text,settlement_id text,payout_id text,bank_posted_on date,
     status text,currency text,bank_amount numeric,difference_amount numeric,expected_amount numeric);
   INSERT INTO revale.settlements(id,merchant_id,status,period_start,period_end) VALUES ('s','merchant_el_hornero','reconciled',now()-interval '1 day',now());
   INSERT INTO revale.settlement_items(transaction_id,settlement_id,item_type,amount) VALUES ('T1','s','consumption',10),('T2','s','consumption',20.95),('PRIVATE','s','consumption',999);
   INSERT INTO revale.settlement_payouts VALUES ('s','p',800,'paid',1);
   INSERT INTO revale.settlement_reconciliations VALUES ('merchant_el_hornero','s','p',(now() AT TIME ZONE 'America/Guayaquil')::date,'matched','USD',800,0,800);`);
  const summary=async()=>(await call('summary',books,false,operator,live)).data.pack;
  assert.equal((await summary()).amount,1000);assert.equal((await summary()).settled,1);
  const b=await excel((await call('settled',books,false,operator,live)).data);
  const vals=JSON.stringify(b.worksheets[0].getSheetValues());assert.doesNotMatch(vals,/PRIVATE|999|800[,\]]/);
  await db.exec("UPDATE revale.settlement_reconciliations SET status='mismatch',difference_amount=1");
  assert.equal((await summary()).settled,0);
  const pdf=await PDFDocument.load((await call('payments',books,false,operator,live)).data);
  assert.match(pdf.getTitle(),/Informe/);
  for(const a of ['payroll','support','template','kit','payments','settled','labor','zip'])
    assert.equal((await call(a,books,a==='support',{...principal,role:'viewer'},live)).code,403);
});
test('only verified bank proofs go in funding, without conflating a receipt with a submitted file',async()=>{
  await ensureTransferReports(sql);
  await db.exec(`INSERT INTO revale.funding_batches(id,employer_id,program_id,amount) VALUES ('batch','employer_demo_revale','program_demo_food',180);
    INSERT INTO revale.funding_batch_items(funding_batch_id,enrollment_id,account_id,amount) VALUES ('batch',1,'acct_demo_andrea',180)`);
  const bytes=(await call('pdf')).data;
  await submitReport(sql,principal,{id:'batch',amount:120,transferred_on:'2026-01-01',operation:'X120',file_base64:bytes.toString('base64')});
  const summary=async()=>(await call('summary',books,false,operator,live)).data.pack;
  assert.equal((await summary()).proofs,0);
  await db.exec("INSERT INTO revale.employer_funding_receipts(id,funding_batch_id,employer_id,amount,bank_reference,bank_posted_on) VALUES('bank1','batch','employer_demo_revale',120,'X120','2026-01-01')");
  assert.equal((await summary()).proofs,1);
  const out=await call('zip',books,true,operator,live);
  assert.equal(out.code,200,JSON.stringify(out.data?.error));
  const z=await zip(out.data);
  assert.deepEqual(await z.file(/02-Fondeos\/.*Transferencia-.*pdf/)[0].async('nodebuffer'),bytes);
  await db.exec("UPDATE revale.employer_transfer_reports SET proof_hash='bad'");
  assert.equal((await call('zip',books,true,operator,live)).code,409);
});
