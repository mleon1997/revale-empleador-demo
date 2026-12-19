import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { employerFixture } from './employer-fixture.mjs';
import { createEmployerHandler } from '../api/employer.js';
import { bonusTemplate, previewBonuses, submitBonuses } from '../lib/revale-bulk-funding.js';
import { fundingDetail } from '../lib/revale-employer.js';

const { db, sql, principal } = await employerFixture();
after(() => db.close());
const options = { program_id: 'program_demo_food', external_reference: 'Alimentación enero 2027' };
await db.exec(`UPDATE revale.persons SET person_identification='0012345678' WHERE id='person_demo_andrea';
  UPDATE revale.employee_enrollments SET metadata='{"cost_center":"Quito"}' WHERE id=1`);
const template = await bonusTemplate(sql, principal, options);
const handler = createEmployerHandler({ database: async()=>sql, authenticate: async(_,req)=>req.actor, ensureSchema: async()=>{} });
async function call(action, actor, payload=options) {
  const result = { headers: {}, status(code) { this.code=code; return this; },
    setHeader(k,v) { this.headers[k]=v; return this; }, send(data) { this.data=data; }, json(data) { this.data=data; } };
  await handler({ method:action==='bonus-template'?'GET':'POST', actor, query:{action,...options}, body:payload,
    headers:{host:'empresas.revale.app',origin:'https://empresas.revale.app'} },result);
  return result;
}
const workbook = bytes => new ExcelJS.Workbook().xlsx.load(bytes);
async function upload(change) {
  const book = await workbook(template);
  change(book.worksheets[0], book);
  return { ...options, file:{name:'bonos.xlsx',content:Buffer.from(await book.xlsx.writeBuffer()).toString('base64')} };
}
const preview = data => previewBonuses(sql,principal,data);
const confirm = data => submitBonuses(sql,principal,data);
const count = async () => (await sql.query('SELECT COUNT(*)::int AS n FROM revale.funding_batches'))[0].n;

test('only authorized employees can download, review or submit; the roster is scoped and private', async()=>{
  for (const action of ['bonus-template','preview-bonuses','submit-bonuses']) {
    assert.equal((await call(action,null)).code,401);
    assert.equal((await call(action,{...principal,role:'viewer'})).code,403);
  }
  for (const role of ['admin','hr','finance']) {
    const result=await call('bonus-template',{...principal,role});
    assert.equal(result.code,200);
    assert.match(result.headers['Cache-Control'],/no-store/);
    const sheet=(await workbook(result.data)).worksheets[0];
    assert.equal(sheet.rowCount,3);
    assert.deepEqual(sheet.getRow(2).values.slice(1),['RV-1','0012345678','Andrea Martínez','Quito',0]);
    assert.equal(sheet.getCell('E3').value,0);
    assert.doesNotMatch(JSON.stringify(sheet.getSheetValues()),/Privado|Compartido|@|acct_demo/);
  }
  const filtered=await workbook(await bonusTemplate(sql,principal,{...options,cost_center:'Quito'}));
  assert.equal(filtered.worksheets[0].rowCount,2);
  await assert.rejects(bonusTemplate(sql,principal,{program_id:'other-program'}),{status:409});
});

test('mixed file: ignore zero rows, validate decimals, keep existing approvals and never credit the accounts', async()=>{
  const before=await count();
  const data=await upload(s=>{ s.getCell('E2').value='23,20'; s.getCell('E3').value='0.00'; });
  const {data:review}=await call('preview-bonuses',principal,data);
  assert.equal(review.total,23.2);
  assert.equal(review.rows.length,1);
  assert.equal(review.omitted,1);
  assert.deepEqual(review.errors,[]);
  assert.equal(await count(),before);
  const body={...data,revision:review.revision,items:[{account_id:'a3',amount:10000}],employerId:'other'};
  const {data:result,code}=await call('submit-bonuses',principal,body);
  assert.equal(code,200);
  assert.equal(result.batch.required_approvals,1);
  const details=await fundingDetail(sql,principal.employerId,result.batch.id);
  assert.equal(details.batch.progress,'company_pending');
  assert.equal(details.batch.excel_import.omitted,1);
  assert.deepEqual(details.items.map(i=>[i.account_id,i.amount]),[['acct_demo_andrea',23.2]]);
  assert.equal((await confirm(body)).idempotent,true);
  assert.equal(await count(),before+1);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM revale.ledger_entries'))[0].n,0);
  assert.equal(Number((await sql.query("SELECT balance FROM revale.benefit_accounts WHERE id='acct_demo_andrea'"))[0].balance),99.05);
  assert.equal((await sql.query("SELECT count(*)::int n FROM revale.audit_events WHERE resource_id=$1",[result.batch.id]))[0].n,1);
});

test('reference and roster determine duplicate requests even after sorting, but a new period is allowed', async()=>{
  const data=await upload(s=>{ s.getCell('E2').value=5000; s.getCell('E3').value=0.01; });
  const review=await preview(data);
  assert.equal(review.total,5000.01);
  const first=await confirm({...data,revision:review.revision});
  assert.equal(first.batch.required_approvals,2);
  const sorted=await upload(s=>{
    const a=s.getRow(2).values, b=s.getRow(3).values;
    a[5]=5000; b[5]='0,01'; s.getRow(2).values=b; s.getRow(3).values=a;
  });
  const again=await confirm({...sorted,revision:(await preview(sorted)).revision});
  assert.equal(again.batch.id,first.batch.id);
  const next={...data,external_reference:'Alimentación febrero 2027'};
  assert.notEqual((await confirm({...next,revision:(await preview(next)).revision})).batch.id,first.batch.id);
});

test('reject malformed workbooks, formulas, hidden positive rows, unknown recipients and partial submissions',async()=>{
  const before=await count();
  await assert.rejects(preview(await upload(()=>{})),{status:400});
  for (const file of [{name:'a.xlsx',content:'bad'},{name:'a.xlsx',content:'a'.repeat(2700000)},{name:'a.csv',content:'AAAA'}]) {
    await assert.rejects(preview({...options,file}),{status:400});
  }
  for (const change of [s=>s.getCell('E1').value='Importe',(_,b)=>b.addWorksheet('otra'),s=>s.getCell('E5002').value=1]) {
    await assert.rejects(preview(await upload(change)),{status:400});
  }
  const bad=await upload(s=>{
    s.getCell('E2').value=0.25;
    s.getCell('E3').value=3;
    s.getRow(3).hidden=true;
    const row=s.getRow(2).values.slice(1);
    s.addRow(row);
    s.addRow(['RV-3','TEST003','Privado Otro','',50]);
    for(const n of [-1,1.234,'1,000','1e3','',null,1000001,{formula:'1+1',result:2}])s.addRow([...row.slice(0,4),n]);
  });
  const review=await preview(bad);
  assert.deepEqual(review.errors.map(e=>e.row),Array.from({length:11},(_,i)=>i+3));
  assert.equal(review.revision,undefined);
  await assert.rejects(confirm(bad),{status:409});
  assert.equal(await count(),before);
});

test('revalidate eligibility, center, reference, amounts and account between preview and confirmation',async()=>{
  const before=await count();
  const data=await upload(s=>s.getCell('E3').value=10);
  const {revision}=await preview(data);
  const changed=await upload(s=>s.getCell('E3').value=1);
  for (const body of [data,{...changed,revision},{...data,revision,cost_center:'Quito'},{...data,revision,external_reference:'Otra referencia'}]) {
    await assert.rejects(confirm(body),{status:409});
  }
  await db.exec("UPDATE revale.employee_enrollments SET status='suspended' WHERE id=2");
  try {await assert.rejects(confirm({...data,revision}),{status:409});}
  finally {await db.exec("UPDATE revale.employee_enrollments SET status='active' WHERE id=2");}
  await db.exec("UPDATE revale.cards SET active=false WHERE card_number='C2'; INSERT INTO revale.cards VALUES ('C5','luis',true); INSERT INTO revale.benefit_accounts(id,card_number,balance) VALUES ('a5','C5',0)");
  await assert.rejects(confirm({...data,revision}),{status:409});
  assert.equal(await count(),before);
});
