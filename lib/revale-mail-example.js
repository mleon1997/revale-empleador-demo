import {problem} from './revale-employer.js';
import {ensureMail} from './revale-mail-store.js';
import {match,outcome,reasonText} from './revale-mail-match.js';
import {readMessage} from './revale-mail-mime.js';
import {submitted,keyInfo,authorizedFacts} from './revale-consumption-docs.js';

const choices=['valid','mismatch','ambiguous','missing','reset'];
export const sampleName='copia@revale.example';
const params=c=>[c.actor.employerId,c.owner,c.month];
function guard(c){
  if(c.scope!=='example'||c.env.REVALE_MODE!=='demo'||!c.owner||c.actor.role!=='admin'||c.owner!==c.actor.employerUserId||
    c.actor.employerId!=='employer_demo_revale')throw problem(403,'Solo disponible en el ejemplo de la demo.');
}
function fixture(r,mode){
  // This for-test RUC is not issuable. No sample ever goes to the SRI.
  const ruc='0000000000003',recipient='DEMO-01';
  const date=r.date.split('-').reverse().join('/');
  const raw=date.replaceAll('/','')+'01'+ruc+'2001001000000103000000031';
  const sum=[...raw].reverse().reduce((s,d,i)=>s+(2+i%6)*Number(d),0);
  const key=raw+((11-sum%11)%11)%10;
  const invoice='<factura><infoTributaria><ruc>'+ruc+'</ruc><ambiente>2</ambiente><codDoc>01</codDoc>'+
    '<estab>001</estab><ptoEmi>001</ptoEmi><secuencial>000000103</secuencial><claveAcceso>'+key+
    '</claveAcceso></infoTributaria><infoFactura><fechaEmision>'+date+'</fechaEmision><identificacionComprador>'+
    recipient+'</identificacionComprador><importeTotal>'+(mode==='mismatch'?'18.50':'12.50')+'</importeTotal></infoFactura></factura>';
  const soap='<Envelope><Body><autorizacionComprobanteResponse><RespuestaAutorizacionComprobante>'+
    '<claveAccesoConsultada>'+key+'</claveAccesoConsultada><autorizaciones><autorizacion>'+
    '<estado>AUTORIZADO</estado><numeroAutorizacion>'+key+'</numeroAutorizacion><fechaAutorizacion>'+r.date+
    '</fechaAutorizacion><ambiente>PRODUCCIÓN</ambiente><comprobante><![CDATA['+invoice+
    ']]></comprobante></autorizacion></autorizaciones></RespuestaAutorizacionComprobante></autorizacionComprobanteResponse></Body></Envelope>';
  const mime=['From: caja@bistro.example','To: andrea@example.com','Cc: '+sampleName,'Subject: Muestra de consumo',
    'MIME-Version: 1.0','Content-Type: multipart/mixed; boundary=rv','', '--rv','Content-Type: text/plain','','Muestra sin validez',
    ...(mode==='missing'?[]:['--rv','Content-Type: application/xml','Content-Disposition: attachment; filename="Muestra.xml"',
    'Content-Transfer-Encoding: base64','',Buffer.from(invoice).toString('base64')]),'--rv--',''].join('\r\n');
  const tx={id:r.id,recipient,ruc,cents:r.amount,sale:r.date};
  return {raw:Buffer.from(mime),soap,rows:mode==='ambiguous'?[tx,{...tx,id:'otra-venta-de-prueba'}]:[tx]};
}
export async function exampleAction(sql,c,data,mode){
  guard(c);
  if(!choices.includes(mode))throw problem(400,'Elige un correo de muestra.');
  await ensureMail(sql);
  if(mode==='reset'){
    await sql.transaction([
      sql.query("DELETE FROM revale.example_mail WHERE employer_id=$1 AND owner_id=$2 AND period=$3",params(c)),
      sql.query("DELETE FROM revale.audit_requests WHERE scope='example' AND employer_id=$1 AND owner_id=$2 AND transaction_id=$3",
        [c.actor.employerId,c.owner,data.rows[2].id])
    ],{isolationLevel:'Serializable'});
    return {reset:true};
  }
  const r=data.rows[2],sample=fixture(r,mode);
  const msg=await readMessage(sample.raw);
  let result=outcome('review',msg.reason||'invalid');
  if(msg.items?.[0]?.xml){
    const key=submitted(msg.items[0]);
    result=match(authorizedFacts(sample.soap,key,keyInfo(key)),sample.rows);
  }
  const item={mode,reason:result.reason,at:new Date().toISOString()};
  // Decide duplicate vs first receipt while holding the per-owner row lock.
  const [saved]=await sql.query(`INSERT INTO revale.example_mail AS m(employer_id,owner_id,period,matched,events)
    VALUES ($1,$2,$3,$4,jsonb_build_array($5::jsonb))
    ON CONFLICT(employer_id,owner_id,period) DO UPDATE SET matched=m.matched OR EXCLUDED.matched,
    events=jsonb_build_array(CASE WHEN m.matched AND EXCLUDED.matched
      THEN $5::jsonb || '{"reason":"duplicate"}'::jsonb ELSE $5::jsonb END) || (m.events - 5)
    RETURNING events`,[...params(c),result.state==='matched',JSON.stringify(item)]);
  return {message:reasonText[saved.events[0].reason]};
}
export async function applyExampleMail(sql,c,data){
  guard(c);await ensureMail(sql);
  const [m]=await sql.query('SELECT matched,events FROM revale.example_mail WHERE employer_id=$1 AND owner_id=$2 AND period=$3',params(c));
  if(m?.matched){
    const r=data.rows[2];
    r.invoice={verified:true,available:true,number:'EJ-001-00000103',via:'mail',
      xml:'<?xml version="1.0" encoding="UTF-8"?>\n<muestra validezFiscal="ninguna"><tipo>Factura</tipo><numero>EJ-001-00000103</numero><transaccion>'+
        r.id+'</transaccion><importeUSD>12.50</importeUSD></muestra>'};
  }
  return {address:sampleName,matched:!!m?.matched,events:(m?.events||[]).map(x=>({...x,label:reasonText[x.reason]}))};
}
