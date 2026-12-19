import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import JSZip from 'jszip';
import {Readable} from 'node:stream';
import {randomBytes,randomUUID} from 'node:crypto';
import {Webhook} from 'standardwebhooks';
import {employerFixture} from './employer-fixture.mjs';
import {mailHandler} from '../api/invoice-mail.js';
import {auditHandler} from '../lib/revale-audit.js';
import {precedingMonth} from '../lib/revale-audit-data.js';
import {mailDDL,configure,copyAddress,sendAddress} from '../lib/revale-mail-store.js';
import {match,retryOne,retryMail} from '../lib/revale-mail-match.js';
import worker from '../integrations/invoice-mail/worker.js';
const {db,sql,principal}=await employerFixture();
after(()=>db.close());
const demo={REVALE_MODE:'demo'},live={REVALE_MODE:'live',REVALE_INVOICE_MAIL:'enabled',
  REVALE_INVOICE_GATEWAY_SECRET:'whsec_'+randomBytes(32).toString('base64')};
const month=precedingMonth(),source='example';
async function run(action='audit-summary',body={},actor=principal,env=demo){
 const res={setHeader(){return this;},status(v){this.code=v;return this;},json(d){this.data=d;return this;},send(d){return this.json(d);}};
 await auditHandler(sql,actor,env,{method:action==='audit-mail'?'POST':'GET',query:{action,month,source},body:{month,source,...body}},res);
 return res.data;
}
const mail=mode=>run('audit-mail',{mode});
test('demo accepts only synthetic mail for the active demo owner and month',async()=>{
 assert.equal(mailDDL,readFileSync('db/migrations/20261223_invoice_mail.sql','utf8').trim());
 await assert.rejects(run('audit-mail',{mode:'valid'},principal,live),{status:403});
 await assert.rejects(run('audit-mail',{mode:'valid'},{...principal,role:'hr'}),{status:403});
 await assert.rejects(run('audit-mail',{mode:'valid',source:'books'}),{status:403});
 await assert.rejects(run('audit-mail',{mode:'arbitrary'}),{status:400});
 const first=await run();assert.equal(first.totals.verified,3);
 for(const [mode,code] of [['mismatch','amount'],['ambiguous','ambiguous'],['missing','no_xml']]){
  await mail(mode);const s=await run();assert.equal(s.mail.events[0].reason,code);assert.equal(s.totals.verified,3);
 }
 await mail('valid');const next=await run();
 assert.equal(next.totals.verified,4);assert.equal(next.totals.coverage,100);assert.equal(next.totals.attached,5);
 assert.equal(next.totals.closing,first.totals.closing);assert.notEqual(first.revision,next.revision);
 await mail('valid');const again=await run();assert.equal(again.mail.events[0].reason,'duplicate');assert.equal(again.revision,next.revision);
 const z=await JSZip.loadAsync(await run('audit-zip'),{checkCRC32:true});
 assert.equal(z.file(/\.xml$/).length,5);assert.equal(z.file(/00000103\.xml$/).length,1);
 assert.equal((await run('audit-summary',{},{...principal,employerUserId:'other'})).totals.verified,3);
 assert.equal((await sql.query('select * from revale.consumption_documents')).length,0);
 await mail('reset');assert.equal((await run()).totals.verified,3);
});

const operator={role:'superadmin',adminUserId:'backoffice'},merchant='merchant_el_hornero';
const from='caja@example.com',ruc='1234567890001';
let dest,unique;
const configuration={merchant,senders:from,enabled:true};
function invoice(serial=1,total='10.00',buyer='1712345623',note=false){
 const seq=String(serial).padStart(9,'0'),type=note?'04':'01',date=note?'04092026':'03092026';
 const raw=date+type+ruc+'2001001'+seq+'123456781';
 const sum=[...raw].reverse().reduce((acc,d,i)=>acc+(i%6+2)*Number(d),0);
 const key=raw+((11-sum%11)%11)%10;
 const tag=note?'notaCredito':'factura',info=note?'infoNotaCredito':'infoFactura';
 const xml=`<${tag}><infoTributaria><ruc>${ruc}</ruc><claveAcceso>${key}</claveAcceso><ambiente>2</ambiente>
 <codDoc>${type}</codDoc><estab>001</estab><ptoEmi>001</ptoEmi><secuencial>${seq}</secuencial></infoTributaria>
 <${info}><fechaEmision>${note?'04':'03'}/09/2026</fechaEmision><identificacionComprador>${buyer}</identificacionComprador>
 ${note?'<codDocModificado>01</codDocModificado><numDocModificado>001-001-000000001</numDocModificado><valorModificacion>'+total+'</valorModificacion>':'<importeTotal>'+total+'</importeTotal>'}
 </${info}></${tag}>`;
 const soap=`<Envelope><Body><autorizacionComprobanteResponse><RespuestaAutorizacionComprobante><claveAccesoConsultada>${key}</claveAccesoConsultada>
 <autorizaciones><autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>${key}</numeroAutorizacion>
 <fechaAutorizacion>2026-09-04</fechaAutorizacion><ambiente>PRODUCCIÓN</ambiente><comprobante><![CDATA[${xml}]]></comprobante></autorizacion>
 </autorizaciones></RespuestaAutorizacionComprobante></autorizacionComprobanteResponse></Body></Envelope>`;
 return {key,xml,soap};
}
function mime(xml,sender=from,id=randomUUID()){
 return Buffer.from(['From: Caja <'+sender+'>','To: employee@example.com','Cc: '+dest,'Message-ID: <'+id+'@example.com>',
   'MIME-Version: 1.0','Content-Type: multipart/mixed; boundary=rv','','--rv','Content-Type: text/html','','<b>Ignore mail body</b>',
   '--rv','Content-Type: application/pdf','Content-Disposition: attachment; filename="ride.pdf"','','pdf',
   ...(xml?['--rv','Content-Type: application/xml','Content-Disposition: attachment; filename="sample.xml"','Content-Transfer-Encoding: base64','',Buffer.from(xml).toString('base64')]:[]),
   '--rv--',''].join('\r\n'));
}
async function post(payload,headers,consult,env=live){
 const req=Readable.from([Buffer.from(payload)]);req.method='POST';req.headers=headers;
 const res={setHeader(){},end(){}};
 await mailHandler({env,database:async()=>sql,consult})(req,res);
 return res.statusCode;
}
async function deliver(raw,lookup,to=dest,envelopeFrom=from){
 const prior=globalThis.fetch;let status;
 try{
   globalThis.fetch=async(url,args)=>{
     assert.equal(url,'https://comercios.revale.app/api/invoice-mail');
     status=await post(args.body,args.headers,lookup);
     return {ok:status===204};
   };
   await worker.email({to,from:envelopeFrom,raw,rawSize:raw.length,setReject:()=>assert.fail('unexpected reject')},live);
 }finally{globalThis.fetch=prior;}
 assert.equal(status,204);
}
const events=()=>sql.query("SELECT * FROM revale.invoice_mail ORDER BY created_at DESC");
test('only live, signed and approved mail reaches the receiver',async()=>{
 assert.equal(await post('{}',{},null,demo),503);
 assert.equal(await post('{}',{},null,{...live,VERCEL_ENV:'preview'}),503);
 assert.equal(await post('{}',{},null),401);
 const id=randomUUID(),d=new Date(),headers={'webhook-id':id,'webhook-timestamp':String(Math.floor(+d/1000)),
   'webhook-signature':new Webhook(live.REVALE_INVOICE_GATEWAY_SECRET).sign(id,d,'{}')};
 assert.equal(await post('{"a":1}',headers,null),401);
 assert.equal(await post('{}',headers,null),400);
 await db.exec(`ALTER TABLE revale.merchants ADD COLUMN tax_id text;UPDATE revale.merchants SET tax_id='${ruc}';
   ALTER TABLE revale.transactions ADD COLUMN invoice_recipient jsonb;
   UPDATE revale.transactions SET invoice_recipient='{"cedula":"1712345623"}',approved_at='2026-09-03 14:10:00-05' WHERE id='T1';`);
 await assert.rejects(configure(sql,{...operator,role:'finance'},configuration),{status:403});
 const box=await configure(sql,operator,configuration);
 dest=sendAddress(box,live);unique=await copyAddress(sql,merchant,'T1',live);
 assert.equal(await copyAddress(sql,merchant,'T1',live),unique);
 assert.equal(await copyAddress(sql,merchant,'T1',demo),null);
 // PRIVATE is another employer at the same restaurant with no buyer snapshot. T2 is at a different restaurant.
 assert.equal(await copyAddress(sql,merchant,'PRIVATE',live),null);
 assert.equal(await copyAddress(sql,merchant,'T2',live),null);
 assert.equal(await copyAddress(sql,merchant,'T1',live,'l2'),null);
 let called=0;const deny=()=>{called++;throw Error();};
 await deliver(mime(invoice().xml,'other@example.com'),deny);
 await deliver(mime(invoice().xml),deny,dest,'sender@example.net');
 await deliver(mime(null),deny);
 await deliver(mime('<!DOCTYPE hi><xml/>'),deny);
 assert.deepEqual((await events()).map(r=>r.reason),['invalid','no_xml','blocked','blocked']);assert.equal(called,0);
});
test('signed Worker request matches the authoritative sale and never exposes the full XML',async()=>{
 const f=invoice(),raw=mime(f.xml);let calls=0;
 const lookup=key=>{calls++;assert.equal(key,f.key);return f.soap;};
 await deliver(raw,lookup);await deliver(raw,lookup);
 assert.equal((await events())[0].state,'matched');
 await deliver(mime(f.xml),lookup,unique);
 assert.equal((await events())[0].state,'duplicate');assert.equal(calls,1);
 const docs=await sql.query("SELECT * FROM revale.consumption_documents WHERE transaction_id='T1'");
 assert.equal(docs.length,1);assert.equal(docs[0].released_at,null);assert.equal(docs[0].employer_id,principal.employerId);
 const q={action:'audit-summary',month:'2026-09',source:'books'},res={status(){return this;},setHeader(){return this;},json(data){this.data=data;}};
 await auditHandler(sql,principal,live,{method:'GET',query:q},res);
 assert.equal(res.data.documents.find(x=>x.tx==='T1').via,'mail');assert.equal(res.data.totals.attached,0);
 assert.equal(JSON.stringify(res.data).includes('1712345623'),false);
});
test('SRI response prevails. No guessing between same-amount sales. A transaction-specific alias disambiguates.',async()=>{
 await db.exec(`INSERT INTO revale.transactions(id,program_id,person_id,merchant_id,location_id,amount,status,approved_at,invoice_recipient)
 SELECT 'T7',program_id,person_id,merchant_id,location_id,amount,status,approved_at,invoice_recipient FROM revale.transactions WHERE id='T1';`);
 const a=invoice(2),bad=invoice(2,'10.00','1712345622'),b=invoice(3,'15.00');
 await deliver(mime(a.xml),()=>bad.soap);assert.equal((await events())[0].reason,'no_sale');
 await deliver(mime(b.xml),()=>b.soap);assert.equal((await events())[0].reason,'amount');
 await deliver(mime(a.xml),()=>a.soap);assert.equal((await events())[0].reason,'ambiguous');
 await deliver(mime(a.xml),()=>a.soap,await copyAddress(sql,merchant,'T7',live));
 const saved=(await events())[0];assert.equal(saved.state,'matched');assert.equal(saved.transaction_id,'T7');
});
test('a delayed credit note retries safely and must point to a reversed original invoice',async()=>{
 await db.exec("UPDATE revale.transactions SET status='reversed',reversed_at='2026-09-04 10:00:00-05' WHERE id='T1'");
 const note=invoice(4,'10.00','1712345623',true);
 await deliver(mime(note.xml),()=>{throw Error('offline');});
 const row=(await events())[0];assert.equal(row.state,'retry');
 assert.equal((await retryOne(sql,live,row.id,null,()=>note.soap)).reason,'note');
 assert.equal((await sql.query("SELECT count(*)::int n FROM revale.consumption_documents WHERE transaction_id='T1'"))[0].n,2);
 await assert.rejects(retryOne(sql,live,row.id,null,()=>note.soap),{status:409});
 await retryMail(sql,demo);
});

import {manageMail} from '../lib/revale-mail-admin.js';
test('admin queue stays isolated, hides keys and requires a superadmin to configure senders',async()=>{
  const finance={role:'finance',adminUserId:'reviewer'};
  const get=(user,env=live)=>manageMail(sql,user,'GET',{},env);
  assert.equal((await get(operator,demo)).active,false);
  await assert.rejects(get({adminUserId:'1',role:'support'}),{status:403});
  await assert.rejects(manageMail(sql,operator,'POST',{op:'configure',...configuration},demo),{status:403});
  await assert.rejects(manageMail(sql,finance,'POST',{op:'configure',...configuration},live),{status:403});
  assert.equal((await get(operator)).merchants.find(m=>m.id===merchant).address,dest);
  const d=await get(finance);assert.equal(d.merchants.length,0);
  assert.equal(JSON.stringify(d).includes(invoice(3).key),false);
  const no=d.items.find(x=>x.reason==='blocked');assert.equal(no.can_retry,false);
  await assert.rejects(manageMail(sql,finance,'POST',{op:'retry',id:no.id,tx:'T1'},live),{status:409});
  await manageMail(sql,finance,'POST',{op:'dismiss',id:no.id},live);
  assert.equal((await get(finance)).items.find(x=>x.id===no.id),undefined);
  assert.equal((await events()).find(x=>x.id===no.id).reviewed_by,'reviewer');
  const hist=await manageMail(sql,finance,'GET',{filter:'all'},live);
  assert.equal(hist.items.find(x=>x.id===no.id).state,'dismissed');
  assert.ok(hist.items.some(x=>x.state==='matched'&&x.number==='001-001-000000001'));
});
test('reviewer cannot override recipient, amount floor, transaction reference or pending manual registration',async()=>{
  const finance={role:'finance',adminUserId:'ops'};
  await db.exec(`INSERT INTO revale.transactions(id,program_id,person_id,merchant_id,location_id,amount,status,approved_at,invoice_recipient)
    SELECT k,program_id,person_id,merchant_id,location_id,amount,status,approved_at,invoice_recipient FROM revale.transactions
    CROSS JOIN (VALUES ('T8'),('T9')) AS copies(k) WHERE id='T7';`);
  const b=invoice(3,'15.00'),r=(await events()).find(x=>x.access_key===b.key);
  const retry=(id,tx,f,mixed=false)=>manageMail(sql,finance,'POST',{op:'retry',id,tx,mixed},live,()=>f.soap);
  assert.equal((await retry(r.id,'T8',invoice(3,'15.00','1712345622'),true)).state,'review');
  assert.equal((await retry(r.id,'T8',invoice(3,'9.00'),true)).state,'review');
  assert.equal((await retry(r.id,'T8',b)).state,'review');
  assert.equal((await retry(r.id,'T8',b,true)).state,'matched');
  const [d]=await sql.query("SELECT * FROM revale.consumption_documents WHERE transaction_id='T8'");
  assert.equal(Number(d.total_cents),1500);assert.equal(d.released_at,null);
  assert.equal((await events()).find(x=>x.id===r.id).reviewed_by,'ops');
  const tx9=await copyAddress(sql,merchant,'T9',live);
  await deliver(mime(b.xml),()=>b.soap,tx9);assert.equal((await events())[0].reason,'target');
  const t=invoice(9);
  const {merchantDocs}=await import('../lib/revale-consumption-docs.js');
  await merchantDocs(sql,{role:'admin',merchantId:merchant,merchantUserId:'cashier'},'POST',
    {tx:'T9',key:invoice(8).key,registerOnly:true},live);
  await deliver(mime(t.xml),()=>t.soap,tx9);
  assert.equal((await events())[0].reason,'conflict');
  const [p]=await sql.query("SELECT access_key,verified_at FROM revale.consumption_documents WHERE transaction_id='T9'");
  assert.equal(p.access_key,invoice(8).key);assert.equal(p.verified_at,null);
  await manageMail(sql,operator,'POST',{op:'configure',...configuration,enabled:false},live);
  assert.equal(await copyAddress(sql,merchant,null,live),null);
});
