import {SaxesParser} from 'saxes';
import {problem} from './revale-employer.js';
import {ensureAudit,sha,dbScope} from './revale-audit-store.js';

const invalid=()=>problem(422,'Revisa la factura, su clave, el emisor, la identificación del cliente, el importe y la fecha de la venta.');
function parse(source){
  if(!source||Buffer.byteLength(source)>1500000||/<!DOCTYPE|<!ENTITY/i.test(source))throw invalid();
  const root={nodes:[]},stack=[root];
  const parser=new SaxesParser({xmlns:true});
  let count=0;
  parser.on('error',()=>{throw invalid();});
  parser.on('doctype',()=>{throw invalid();});
  parser.on('opentag',tag=>{
    if(++count>30000||stack.length>36)throw invalid();
    const n={name:tag.local,nodes:[],text:''};
    stack.at(-1).nodes.push(n);stack.push(n);
  });
  parser.on('closetag',()=>stack.pop());
  const add=s=>{if(stack.length>1)stack.at(-1).text+=s;};
  parser.on('text',add);parser.on('cdata',add);parser.write(source).close();
  if(root.nodes.length!==1)throw invalid();
  return root.nodes[0];
}
function child(n,key){
  const matches=n.nodes.filter(item=>item.name===key);
  if(matches.length!==1)throw invalid();
  return matches[0];
}
const value=(n,key)=>child(n,key).text.trim();
const keyFrom=doc=>value(child(doc,'infoTributaria'),'claveAcceso');
export function submitted(body){
  if(typeof body.xml!=='string'||!body.xml)return String(body.key||'').trim();
  const src=parse(body.xml);
  const doc=src.name==='autorizacion'?parse(value(src,'comprobante')):src;
  const key=keyFrom(doc);
  if(body.key&&body.key!==key)throw invalid();
  return key;
}
export function keyInfo(key){
  if(!/^\d{49}$/.test(key)||!['01','04'].includes(key.slice(8,10))||key[23]!=='2'||key[47]!=='1')throw invalid();
  const check=key.slice(0,48).split('').reverse().reduce((s,d,i)=>s+(2+i%6)*Number(d),0);
  if(Number(key[48])!==((11-check%11)%11)%10)throw invalid();
  const date=key.slice(4,8)+'-'+key.slice(2,4)+'-'+key.slice(0,2);
  if(!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw invalid();
  return {kind:key.slice(8,10)==='01'?'invoice':'note',ruc:key.slice(10,23),date,
    number:key.slice(24,27)+'-'+key.slice(27,30)+'-'+key.slice(30,39)};
}
// Only the SRI response is authoritative. Never store or forward an uploaded XML as a verified document.
export async function consultSRI(key){
  keyInfo(key);
  const response=await fetch('https://cel.sri.gob.ec/comprobantes-electronicos-ws/AutorizacionComprobantesOffline',{
    method:'POST',redirect:'error',headers:{'Content-Type':'text/xml; charset=utf-8',SOAPAction:'""'},
    body:`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:a="http://ec.gob.sri.ws.autorizacion"><s:Body><a:autorizacionComprobante><claveAccesoComprobante>${key}</claveAccesoComprobante></a:autorizacionComprobante></s:Body></s:Envelope>`,
    signal:AbortSignal.timeout(8500)
  });
  if(!response.ok)throw Error('SRI_UNAVAILABLE');
  const chunks=[];let bytes=0;
  for await(const chunk of response.body){
    bytes+=chunk.length;if(bytes>1500000)throw Error('SRI_SIZE');chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
const escape=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
export function authorizedFacts(raw,key,meta){
  const envelope=parse(raw);
  const result=child(child(child(envelope,'Body'),'autorizacionComprobanteResponse'),'RespuestaAutorizacionComprobante');
  if(value(result,'claveAccesoConsultada')!==key)throw invalid();
  const entries=child(result,'autorizaciones').nodes.filter(n=>n.name==='autorizacion'&&value(n,'estado')==='AUTORIZADO');
  if(!entries.length)return null;
  if(entries.length!==1)throw invalid();
  const a=entries[0],signed=value(a,'comprobante'),d=parse(signed),tax=child(d,'infoTributaria');
  const invoice=meta.kind==='invoice',info=child(d,invoice?'infoFactura':'infoNotaCredito');
  const amount=value(info,invoice?'importeTotal':'valorModificacion');
  const total=Math.round(Number(amount)*100);
  if(value(a,'numeroAutorizacion')!==key||!/^PRODUCCI[OÓ]N$/i.test(value(a,'ambiente'))||
    d.name!==(invoice?'factura':'notaCredito')||keyFrom(d)!==key||value(tax,'ruc')!==meta.ruc||
    value(tax,'ambiente')!=='2'||value(tax,'codDoc')!==key.slice(8,10)||
    ['estab','ptoEmi','secuencial'].map(k=>value(tax,k)).join('-')!==meta.number||
    value(info,'fechaEmision')!==meta.date.split('-').reverse().join('/')||
    !/^\d{1,10}(\.\d{1,2})?$/.test(amount)||total<=0||
    (!invoice&&value(info,'codDocModificado')!=='01'))throw invalid();
  const recipient=value(info,'identificacionComprador');
  const original=invoice?null:value(info,'numDocModificado');
  if(!recipient||recipient==='9999999999999'||(!invoice&&!original))throw invalid();
  const xml='<?xml version="1.0" encoding="UTF-8"?>\n<autorizacion>'+
    ['estado','numeroAutorizacion','fechaAutorizacion','ambiente','comprobante'].map(k=>'<'+k+'>'+escape(value(a,k))+'</'+k+'>').join('')+'</autorizacion>';
  return {...meta,xml,total,recipient,original};
}
export function verifyResponse(raw,key,tx,meta){
  const f=authorizedFacts(raw,key,meta);
  if(!f)return null;
  if(f.ruc!==tx.ruc||!tx.recipient||f.recipient!==tx.recipient||f.total<Number(tx.cents)||
    (f.kind==='note'&&(f.original!==tx.original||f.total>Number(tx.original_total))))throw invalid();
  return {xml:f.xml,total:f.total};
}
export async function merchantDocs(sql,actor,method,body,env=process.env,consult=consultSRI){
  if(!actor?.merchantId||!['admin','supervisor'].includes(actor.role))throw problem(403,'Acceso restringido.');
  await ensureAudit(sql);
  const scope=dbScope(env),loc=actor.role==='admin'?null:actor.locationId||'__none__';
  const user=actor.merchantUserId||actor.authUserId||actor.userId;
  const enabled=scope==='live'&&env.REVALE_AUDIT_XML_RELEASE==='enabled'&&actor.role==='admin';
  if(method==='GET'){
    const rows=await sql.query(`SELECT t.id,t.approved_at,t.amount::float8 amount,r.kind,r.created_at
      FROM revale.audit_requests r JOIN revale.transactions t ON t.id=r.transaction_id
      JOIN revale.benefit_programs b ON b.id=t.program_id AND b.employer_id=r.employer_id
      LEFT JOIN revale.consumption_documents d ON d.transaction_id=t.id AND d.kind=r.kind AND d.scope=r.scope
      WHERE r.scope=$1 AND t.merchant_id=$2 AND ($3::text IS NULL OR t.location_id=$3)
      AND r.owner_id='' AND d.released_at IS NULL ORDER BY r.created_at LIMIT 100`,[scope,actor.merchantId,loc]);
    return {rows,enabled,sample:scope!=='live'};
  }
  if(!user||method!=='POST'||scope!=='live')throw problem(403,'En la demo usa los documentos ficticios de ReVale Empresas.');
  const [tx]=await sql.query(`SELECT t.id,b.employer_id,t.status,m.tax_id ruc,
    round(t.amount*100)::bigint cents,(t.approved_at AT TIME ZONE 'America/Guayaquil')::date::text sale,
    t.invoice_recipient->>'cedula' AS recipient,i.number original,i.total_cents original_total
    FROM revale.transactions t JOIN revale.benefit_programs b ON b.id=t.program_id
    JOIN revale.merchants m ON m.id=t.merchant_id LEFT JOIN revale.consumption_documents i
    ON i.scope=$4 AND i.transaction_id=t.id AND i.kind='invoice' AND i.verified_at IS NOT NULL
    WHERE t.id=$1 AND t.merchant_id=$2 AND ($3::text IS NULL OR t.location_id=$3)
    AND t.status IN ('approved','reversed')`,[String(body.tx||''),actor.merchantId,loc,scope]);
  if(!tx)throw problem(404,'Movimiento no disponible.');
  const key=submitted(body),meta=keyInfo(key);
  if(body.requestedKind&&body.requestedKind!==meta.kind)throw invalid();
  if(tx.ruc!==meta.ruc||!tx.recipient||(meta.kind==='invoice'?tx.sale!==meta.date:
    tx.status!=='reversed'||!tx.original||meta.date<tx.sale))throw invalid();
  const params=[scope,tx.employer_id,actor.merchantId,tx.id,meta.kind];
  let verified=null;
  if(!body.registerOnly){
    let raw;
    try{raw=await consult(key);}catch{throw problem(503,'El SRI no respondió. Puedes guardar la clave como pendiente y volver a verificarla.');}
    verified=verifyResponse(raw,key,tx,meta);
  }
  if(verified&&verified.total>Number(tx.cents)&&body.mixedPayment!==true)
    throw problem(422,'El comprobante supera el monto de ReVale. Confirma si hubo un pago mixto y vuelve a verificar.');
  if(body.release!=null&&typeof body.release!=='boolean')throw invalid();
  if(body.release&&(!enabled||!verified))throw problem(403,'Entrega de XML no habilitada para este documento.');
  const [saved]=await sql.query(`INSERT INTO revale.consumption_documents AS d
    (scope,employer_id,merchant_id,transaction_id,kind,access_key,number,total_cents,verified_at,xml,digest,registered_by,release_by,released_at)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $9::text IS NOT NULL THEN now() END,$9,$10,$11,
      CASE WHEN $12 THEN $11 END,CASE WHEN $12 THEN now() END
    WHERE NOT $12::boolean OR EXISTS(SELECT 1 FROM revale.audit_requests WHERE scope=$1 AND employer_id=$2
      AND transaction_id=$4 AND kind=$5 AND owner_id='')
    ON CONFLICT(scope,transaction_id,kind) DO UPDATE SET access_key=EXCLUDED.access_key,number=EXCLUDED.number,
      total_cents=EXCLUDED.total_cents,verified_at=EXCLUDED.verified_at,xml=EXCLUDED.xml,digest=EXCLUDED.digest,
      registered_by=EXCLUDED.registered_by,registered_at=now(),release_by=COALESCE(EXCLUDED.release_by,d.release_by),
      released_at=COALESCE(EXCLUDED.released_at,d.released_at)
      WHERE d.employer_id=$2 AND d.merchant_id=$3 AND (NOT $13::boolean OR d.access_key=EXCLUDED.access_key)
        AND (d.verified_at IS NULL OR
        (d.access_key=EXCLUDED.access_key AND EXCLUDED.verified_at IS NOT NULL AND d.digest=EXCLUDED.digest))
    RETURNING number,verified_at IS NOT NULL AS verified,released_at IS NOT NULL AS released`,
    [...params,key,meta.number,verified?.total||null,verified?.xml||null,verified?sha(verified.xml):null,user,!!body.release,String(user).startsWith('invoice-mail/')]);
  if(!saved)throw problem(409,'Revisa la solicitud de respaldo o el documento que ya se verificó.');
  return saved;
}
