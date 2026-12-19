import JSZip from 'jszip';
import {pipeline} from 'node:stream/promises';
import {problem} from './revale-employer.js';
import {issueCertificates,ensureCertificates} from './revale-certificates.js';
import {demoAllowed} from './revale-demo-orders.js';
import {auditContext,loadPeriod} from './revale-audit-data.js';
import {dbScope,ensureAudit,access,argsFor,unpack,sha} from './revale-audit-store.js';
import {exampleBundle,monthOriginal,workbook} from './revale-audit-files.js';

function json(res,data){return res.status(200).setHeader('Cache-Control','private, no-store').json({ok:true,...data});}
function download(res,name,bytes){
  const type=name.endsWith('.zip')?'application/zip':name.endsWith('.xlsx')?
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'application/pdf';
  res.status(200).setHeader('Content-Type',type).setHeader('Content-Disposition','attachment; filename="'+name+'"')
    .setHeader('X-Content-Type-Options','nosniff').setHeader('Cache-Control','private, no-store');
  if(bytes instanceof JSZip){
    const options={compression:'DEFLATE',compressionOptions:{level:5},streamFiles:true};
    if(res.write&&res.on)return pipeline(bytes.generateNodeStream(options),res);
    return bytes.generateAsync({...options,type:'nodebuffer'}).then(b=>res.send(b));
  }
  if(bytes.length>4000000&&res.write&&res.on){
    for(let i=0;i<bytes.length;i+=64000)res.write(bytes.subarray(i,i+64000));
    return res.end();
  }
  return res.send(bytes);
}
async function original(sql,actor,env,code,asPdf,res){
  if(!['admin','finance'].includes(actor.role)||!actor.employerUserId)throw problem(403,'Acceso restringido.');
  const missing=()=>problem(404,'Documento no disponible en esta cuenta.');
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(code))throw missing();
  await ensureAudit(sql);
  const [r]=await sql.query(`SELECT scope,subject,kind,code,digest,facts,encode(content,'base64') payload
    FROM revale.audit_files WHERE employer_id=$1 AND code=$2::uuid AND kind IN ('month','receipt','credit')
    AND ((scope=$3 AND owner_id='') OR (scope IN ('example','simulation') AND owner_id=$4))`,
    [actor.employerId,code,dbScope(env),demoAllowed(actor,env)?actor.employerUserId:'']);
  if(!r)throw missing();
  const {bytes}=unpack(r),f=r.facts;
  await access(sql,{actor,scope:r.scope},asPdf?'original':'verify',code);
  if(asPdf)return download(res,'ReVale-'+r.subject+'-'+r.code.slice(0,8)+'.pdf',bytes);
  return json(res,{certificate:{code,digest:r.digest,kind:r.kind,employer:r.kind==='month'?f.company.name:f.employer,
    amount:r.kind==='month'?f.totals.net/100:f.cents/100,reference:f.month||f.reference,at:f.issued,signed:f.signed,
    sample:f.sample,people:f.people,operation:f.operation,open:f.open}});
}

async function fundingFiles(sql,c,data){
  const files=[],missing=[];
  if(c.scope==='example'){
    for(const [label,file] of await exampleBundle(sql,c,data))
      files.push(['Pedidos/'+data.batches[0].reference+'/'+label+'.pdf',file.bytes]);
    return {files,missing};
  }
  if(!data.batches.length)return {files,missing};
  await ensureCertificates(sql);
  const p=[...argsFor(c),data.batches.map(b=>b.id)];
  const orders=await sql.query(`SELECT subject,code,digest,encode(content,'base64') payload FROM revale.audit_files
    WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND kind='order' AND subject=ANY($4::text[]) ORDER BY created_at`,p);
  const certs=await sql.query(`SELECT batch_id AS subject,kind,code,digest,encode(pdf,'base64') payload FROM revale.funding_certificates
    WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND batch_id=ANY($4::text[]) ORDER BY issued_at`,p);
  for(const b of data.batches){
    const dir='Pedidos/'+b.reference+'/';
    const copies=orders.filter(r=>r.subject===b.id);
    for(const r of copies)files.push([dir+'Orden-'+r.code+'.pdf',unpack(r).bytes]);
    if(!copies.length)missing.push([b.reference,'Orden de pago','Sin original archivado','Consultar a Tesorería']);
    const valid=await issueCertificates(sql,c.actor.employerId,b.id,c.env,c.owner);
    const grouped=certs.filter(r=>r.subject===b.id);
    for(const expected of valid){
      let file=grouped.find(r=>r.code===expected.code);
      if(!file)[file]=await sql.query(`SELECT digest,encode(pdf,'base64') payload FROM revale.funding_certificates
        WHERE employer_id=$1 AND scope=$2 AND owner_id=$3 AND code=$4::uuid`,[...argsFor(c),expected.code]);
      if(!file)throw problem(409,'Los certificados cambiaron. Actualiza el período.');
      files.push([dir+(expected.kind==='credit'?'Acreditacion-':'Anticipo-')+expected.code+'.pdf',unpack(file).bytes]);
    }
    for(const [kind,name] of [['receipt','Recepción de anticipo'],['credit','Acreditación']]){
      if(!valid.some(d=>d.kind===kind))missing.push([b.reference,name,'Sin original vigente en este corte','Revisar recarga']);
    }
  }
  return {files,missing};
}

async function invoiceFiles(sql,c,d){
  const files=[],lookup=new Map();
  if(c.allowXML){
    const ids=[...new Set(d.docs.filter(t=>t.available).map(t=>t.tx))];
    for(let i=0;i<ids.length;i+=20){
      const rows=await sql.query(`SELECT a.transaction_id,a.kind,a.xml,a.digest FROM revale.consumption_documents a
        JOIN revale.transactions t ON t.id=a.transaction_id AND t.merchant_id=a.merchant_id
        JOIN revale.benefit_programs b ON b.id=t.program_id AND b.employer_id=a.employer_id
        WHERE a.employer_id=$1 AND a.scope=$2 AND a.verified_at IS NOT NULL AND a.released_at IS NOT NULL
          AND a.transaction_id=ANY($3::text[])`,[c.actor.employerId,c.scope,ids.slice(i,i+20)]);
      for(const a of rows)lookup.set(a.transaction_id+'/'+a.kind,a);
    }
  }
  for(const [i,r] of d.rows.entries())for(const k of ['invoice','note']){
    if(!r[k]?.available)continue;
    const file=c.scope==='example'?r[k]:lookup.get(r.id+'/'+k);
    if(!file||!file.xml||c.scope!=='example'&&(file.digest!==r[k].fingerprint||sha(file.xml)!==file.digest))
      throw problem(409,'La autorización o el XML cambiaron. Actualiza el período.');
    files.push([(k==='invoice'?'Facturas/':'Notas-de-credito/')+String(i+1).padStart(5,'0')+'-'+r[k].number+'.xml',Buffer.from(file.xml)]);
  }
  return files;
}
export async function auditHandler(sql,actor,env,req,res){
  const {action}=req.query,read=req.method==='GET',q=read?req.query:req.body||{};
  if(read&&(action==='audit-check'||action==='audit-original'))
    return original(sql,actor,env,String(q.code||''),action==='audit-original',res);
  const c=auditContext(actor,env,q);
  if(action==='audit-mail'&&req.method==='POST'){
    if(c.scope!=='example')throw problem(403,'Selecciona el ejemplo con consumos.');
    const {exampleAction}=await import('./revale-mail-example.js');
    const data=await loadPeriod(sql,c);
    return json(res,await exampleAction(sql,c,data,q.mode));
  }
  if(!read&&(action!=='audit-request'||req.method!=='POST'))throw problem(405,'Acción no admitida.');
  const d=await loadPeriod(sql,c);
  if(!read){
    const doc=d.docs.find(v=>v.kind===q.kind&&v.tx===q.tx&&!v.available);
    if(!doc)throw problem(404,'Este documento no está pendiente.');
    await sql.query(`INSERT INTO revale.audit_requests(employer_id,scope,owner_id,transaction_id,kind,requested_by)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[...argsFor(c),doc.tx,doc.kind,actor.employerUserId]);
    return json(res,{requested:true,simulated:c.sample});
  }
  if(action==='audit-summary'){
    const page=Math.max(0,Math.floor(+q.page||0)),offset=page*30;
    const list=d.docs.filter(r=>q.filter==='pending'?!r.verified:q.filter==='missing'?!r.available:q.filter==='notes'?r.kind==='note':true);
    return json(res,{...d.facts,mail:d.mail,revision:d.revision,documents:list.slice(offset,offset+30),total:list.length,page});
  }
  if(!['audit-pdf','audit-xlsx','audit-zip'].includes(action))throw problem(405,'Acción no admitida.');
  if(q.revision&&q.revision!==d.revision)throw problem(409,'El período cambió. Actualízalo antes de descargar.');
  const suffix=c.month+(c.sample?'-Muestra':'');
  if(action==='audit-pdf'){
    const file=await monthOriginal(sql,c,d);
    await access(sql,c,'pdf',c.month,{code:file.code});
    return download(res,'ReVale-Consumos-'+suffix+'.pdf',file.bytes);
  }
  const {files,missing}=await fundingFiles(sql,c,d);
  const excel=await workbook(d,missing);
  if(action==='audit-xlsx'){
    await access(sql,c,'xlsx',c.month,{revision:d.revision});
    return download(res,'ReVale-Anexo-'+suffix+'.xlsx',excel);
  }
  const zip=new JSZip(),report=await monthOriginal(sql,c,d),docs=await invoiceFiles(sql,c,d);
  const entries=[['Consumos-'+suffix+'.pdf',report.bytes],['Anexo-'+suffix+'.xlsx',excel],...files,...docs];
  const prefix='ReVale-'+suffix+'/';
  const index=entries.map(([name,bytes])=>{zip.file(prefix+name,bytes);return sha(bytes)+'  '+name;});
  zip.file(prefix+'SHA256.txt',index.join('\n')+'\n');
  const v=d.facts.totals;
  const info=[c.sample?'MUESTRA DE REVALE SIN VALIDEZ CONTABLE':'ReVale Empresas · Respaldo documental',
    d.facts.company.name+' · '+c.month+(c.open?' · Corte provisional':' · Mes cerrado'),
    'Los pedidos y sus documentos vigentes se incluyen si hubo alta, recepción o acreditación durante el mes.',
    'Las órdenes archivadas son copias históricas. No las utilices para realizar nuevas transferencias.',
    'Los consumos se agrupan por programa. Una compra no se atribuye a un pedido concreto sin una vinculación contable.',
    'Las devoluciones se reflejan por fecha de devolución. El anexo identifica las notas de crédito y los pendientes.',
    'Facturas pendientes de verificación · '+v.pending+'   /   Notas pendientes · '+v.notesPending+'   /   XML adjuntos · '+docs.length,
    'El PDF no sustituye comprobantes fiscales. Solo se adjuntan XML disponibles y habilitados para esta empresa.',
    'Consulta las hojas Pendientes y Notas de crédito del anexo. Archiva también la política de beneficios y los roles de pago.',
    ...missing.map(r=>r.join(' · '))];
  zip.file(prefix+'Leer-primero.txt',info.join('\r\n'));
  await access(sql,c,'zip',c.month,{code:report.code,revision:d.revision,xml:docs.length,missing:missing.length});
  return download(res,'ReVale-Expediente-'+suffix+'.zip',zip);
}
