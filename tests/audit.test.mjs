import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import {PDFDocument} from 'pdf-lib';
import {employerFixture} from './employer-fixture.mjs';
import {createEmployerHandler} from '../api/employer.js';
import {auditDDL,nowMonth,sha} from '../lib/revale-audit-store.js';
import {precedingMonth} from '../lib/revale-audit-data.js';
import {merchantDocs} from '../lib/revale-consumption-docs.js';
import cron,{closeMonths} from '../api/audit-close.js';
const {db,sql,principal}=await employerFixture();
after(()=>db.close());
const demo={REVALE_MODE:'demo'},live={REVALE_MODE:'live'};
const sample={month:precedingMonth(),source:'example'};
const books={month:nowMonth(),source:'books'};
async function run(action,q,actor=principal,env=demo,post=false){
  const h=createEmployerHandler({database:async()=>sql,authenticate:async()=>actor,ensureSchema:async()=>{},paymentEnv:env});
  const r={headers:{},status(v){this.code=v;return this;},setHeader(k,v){this.headers[k]=v;return this;},json(d){this.data=d;return this;},send(b){return this.json(b);}};
  await h({method:post?'POST':'GET',body:post?q:{},query:{action,...(post?{}:q)},headers:{host:'empresas.revale.app',origin:'https://empresas.revale.app'}},r);
  return r;
}
test('audit permissions and sample isolation',async()=>{
  assert.equal(auditDDL,readFileSync('db/migrations/20261222_audit.sql','utf8').trim());
  assert.equal((await run('audit-zip',sample,null)).code,401);
  for(const role of ['viewer','hr'])for(const action of ['audit-summary','audit-pdf','audit-zip','audit-xlsx','audit-check'])
    assert.equal((await run(action,books,{...principal,role})).code,403);
  assert.equal((await run('audit-zip',sample,principal,live)).code,403);
  assert.equal((await run('audit-zip',sample,{...principal,employerId:'other'})).code,403);
  assert.equal((await run('audit-summary',{month:'2026-13'})).code,400);
  assert.equal((await run('audit-summary',{month:'2099-01'})).code,400);
  const r={setHeader(){},status(v){this.code=v;return this;},json(){}};
  await cron({method:'GET',headers:{}},r);assert.equal(r.code,401);
});
test('ZIP includes reconciled monthly PDF, Excel, order, two certificates, authorized sample XML and note',async()=>{
  const s=await run('audit-summary',sample);assert.equal(s.code,200);
  assert.deepEqual(s.data.totals,{initial:0,credited:20000,consumed:8500,refunds:1000,net:7500,closing:12500,
    count:4,verified:3,pending:1,coverage:75,notes:1,notesPending:0,attached:4,orders:1});
  const pending=s.data.documents.find(d=>!d.verified);
  for(let i=0;i<2;i++)assert.equal((await run('audit-request',{...sample,kind:'invoice',tx:pending.tx},principal,demo,true)).code,200);
  assert.equal((await run('audit-summary',{...sample,filter:'pending'})).data.documents[0].requested,true);
  const zip=await run('audit-zip',sample);assert.equal(zip.code,200);
  assert.equal(zip.headers['Content-Type'],'application/zip');
  assert.match(zip.headers['Cache-Control'],/no-store/);
  const files=await JSZip.loadAsync(zip.data,{checkCRC32:true});
  assert.equal(files.file(/\.pdf$/).length,12);
  for(const doc of ['Orden','Anticipo','Acreditacion','Liquidaciones','Control-laboral','Lista-de-control'])assert.ok(files.file(new RegExp(doc+'.*pdf$')).length,doc);
  assert.equal(Object.values(files.files).filter(f=>f.dir&&/\/0[1-8]-/.test(f.name)).length,8);
  assert.equal(files.file(/\.xml$/).length,4);
  const pdf=await files.file(/Consumos.*pdf$/)[0].async('nodebuffer');
  assert.deepEqual(pdf,(await run('audit-pdf',sample)).data);
  assert.match((await PDFDocument.load(pdf)).getTitle(),/MUESTRA/);
  const xls=await new ExcelJS.Workbook().xlsx.load(await files.file(/Anexo-.*xlsx$/)[0].async('nodebuffer'));
  assert.equal(xls.getWorksheet('Consumos').rowCount,6);
  assert.equal(xls.getWorksheet('Pendientes').getCell('D3').value,'Solicitado');
  assert.equal(xls.getWorksheet('Notas de crédito').rowCount,3);
  const [{code}]=await sql.query("SELECT code FROM revale.audit_files WHERE kind='month' AND scope='example'");
  assert.equal((await run('audit-check',{code})).data.certificate.digest,sha(pdf));
  assert.equal((await run('audit-original',{code},{...principal,employerUserId:'someone'})).code,404);
  assert.equal((await run('audit-check',{code},principal,live)).code,404);
  assert.equal((await run('audit-check',{code},{...principal,employerId:'other'})).code,404);
});
test('company transactions and reversals use Ecuador boundaries. A registered invoice is not verified',async()=>{
  await db.exec(`UPDATE revale.transactions SET approved_at='2026-07-31 23:59:59-05' WHERE id IN ('T1','T3','PRIVATE');
    UPDATE revale.transactions SET approved_at='2026-08-01 00:00:00-05' WHERE id='T2';
    UPDATE revale.transactions SET reversed_at='2026-08-01 00:00:01-05' WHERE id='T3';
    INSERT INTO revale.benefit_allocations(program_id,enrollment_id,account_id,amount,effective_at)
    VALUES('program_demo_food',1,'acct_demo_andrea',100,'2026-07-10 00:00:00-05');`);
  const jul=await run('audit-summary',{month:'2026-07'},principal,live);
  assert.equal(jul.code,200);assert.equal(jul.data.totals.closing,8500);
  assert.equal(jul.data.totals.pending,2);assert.equal(jul.data.totals.verified,0);
  const aug=await run('audit-summary',{month:'2026-08'},{...principal,role:'finance'},live);
  assert.equal(aug.data.totals.initial,8500);assert.equal(aug.data.totals.closing,6905);
  assert.equal(aug.data.totals.refunds,500);assert.equal(aug.data.totals.notesPending,1);
  assert.equal(aug.data.documents.some(d=>d.tx==='PRIVATE'),false);
  assert.equal((await run('audit-request',{month:'2026-07',tx:'PRIVATE',kind:'invoice'},principal,live,true)).code,404);
  assert.equal((await run('audit-zip',{month:'2026-07',revision:'changed'},principal,live)).code,409);
  const zip=await run('audit-zip',{month:'2026-07'},principal,live);
  assert.equal(zip.code,200);assert.equal((await JSZip.loadAsync(zip.data)).file(/\.xml$/).length,0);
  for(let i=0;i<2;i++)assert.equal((await closeMonths(sql,live,'2026-07')).failed,0);
  const [count]=await sql.query("SELECT count(*)::int n FROM revale.audit_files WHERE scope='live' AND kind='month' AND subject='2026-07' AND employer_id=$1",[principal.employerId]);
  assert.equal(count.n,1);
});
test('merchant scope, SRI authorization, buyer matching, credit note, controlled release and revocation',async()=>{
  const config={...live,REVALE_AUDIT_XML_RELEASE:'enabled'};
  const merchant={merchantId:'merchant_el_hornero',merchantUserId:'m1',role:'admin'};
  const ctx={month:'2026-07'},ruc='1234567890001',buyer='0000000001';
  await db.exec(`ALTER TABLE revale.merchants ADD COLUMN tax_id text;
    UPDATE revale.merchants SET tax_id='${ruc}' WHERE id='merchant_el_hornero';
    ALTER TABLE revale.transactions ADD COLUMN invoice_recipient jsonb;
    UPDATE revale.transactions SET invoice_recipient='{"cedula":"${buyer}"}' WHERE id='T3';`);
  const keyFor=type=>{
    const s=(type==='01'?'31072026':'01082026')+type+ruc+'2001001000000001123456781';
    const total=s.split('').reverse().reduce((acc,n,i)=>acc+(i%6+2)*Number(n),0);
    return s+((11-total%11)%11%10);
  };
  const soap=(key,recipient=buyer)=>{
    const invoice=key.slice(8,10)==='01',tag=invoice?'factura':'notaCredito',info=invoice?'infoFactura':'infoNotaCredito';
    return `<Envelope><Body><autorizacionComprobanteResponse><RespuestaAutorizacionComprobante>
      <claveAccesoConsultada>${key}</claveAccesoConsultada><autorizaciones><autorizacion><estado>AUTORIZADO</estado>
      <numeroAutorizacion>${key}</numeroAutorizacion><fechaAutorizacion>2026-08-01</fechaAutorizacion><ambiente>PRODUCCIÓN</ambiente>
      <comprobante><![CDATA[<${tag}><infoTributaria><ruc>${ruc}</ruc><claveAcceso>${key}</claveAcceso><ambiente>2</ambiente>
      <codDoc>${key.slice(8,10)}</codDoc><estab>001</estab><ptoEmi>001</ptoEmi><secuencial>000000001</secuencial></infoTributaria>
      <${info}><fechaEmision>${invoice?'31/07/2026':'01/08/2026'}</fechaEmision><identificacionComprador>${recipient}</identificacionComprador>
      ${invoice?'<importeTotal>8.00</importeTotal>':'<codDocModificado>01</codDocModificado><numDocModificado>001-001-000000001</numDocModificado><valorModificacion>5.00</valorModificacion>'}
      </${info}></${tag}>]]></comprobante></autorizacion></autorizaciones>
      </RespuestaAutorizacionComprobante></autorizacionComprobanteResponse></Body></Envelope>`;
  };
  const payload={tx:'T3',key:keyFor('01'),mixedPayment:true};
  const submit=(b,who=merchant,mode=config,lookup=soap)=>merchantDocs(sql,who,'POST',b,mode,lookup);
  await assert.rejects(submit(payload,{...merchant,role:'cashier'}),{status:403});
  await assert.rejects(submit(payload,{...merchant,role:'supervisor',locationId:'l2'}),{status:404});
  await assert.rejects(submit(payload,merchant,demo),{status:403});
  await assert.rejects(submit({...payload,xml:'<!DOCTYPE test><test/>'}),{status:422});
  await assert.rejects(submit(payload,merchant,config,k=>soap(k,'123')),{status:422});
  await assert.rejects(submit({...payload,key:keyFor('04')}),{status:422});
  await assert.rejects(submit({...payload,release:true}),{status:409});
  assert.equal((await submit({...payload,registerOnly:true})).verified,false);
  const xml='<factura><infoTributaria><claveAcceso>'+payload.key+'</claveAcceso></infoTributaria></factura>';
  await assert.rejects(submit({tx:'T3',xml}),{status:422});
  assert.equal((await submit({tx:'T3',xml,mixedPayment:true})).verified,true);
  const report=await run('reports',{from:'2026-07-01',to:'2026-07-31'},principal,live);
  assert.equal(report.code,200);
  assert.equal(report.data.items.find(t=>t.id==='T3').invoice_status,'matched');
  const noShare=await run('audit-zip',ctx,principal,config);
  assert.equal((await JSZip.loadAsync(noShare.data)).file(/\.xml$/).length,0);
  assert.equal((await run('audit-request',{...ctx,tx:'T3',kind:'invoice'},principal,config,true)).code,200);
  const list=await merchantDocs(sql,merchant,'GET',{},config);
  assert.equal(list.rows[0].id,'T3');
  await assert.rejects(submit({...payload,release:true},merchant,live),{status:403});
  assert.equal((await submit({...payload,release:true})).released,true);
  assert.equal((await submit({tx:'T3',key:keyFor('04')})).verified,true);
  const aug=await run('audit-summary',{month:'2026-08'},principal,config);
  assert.equal(aug.data.totals.notesPending,0);
  assert.equal(aug.data.totals.attached,1);
  assert.equal(JSON.stringify(aug.data).includes(buyer),false);
  const pack=await run('audit-zip',ctx,principal,config);
  const zip=await JSZip.loadAsync(pack.data);
  assert.equal(zip.file(/\.xml$/).length,1);
  assert.match(await zip.file(/\.xml$/)[0].async('string'),/AUTORIZADO/);
  assert.equal((await JSZip.loadAsync((await run('audit-zip',ctx,principal,live)).data)).file(/\.xml$/).length,0);
});
