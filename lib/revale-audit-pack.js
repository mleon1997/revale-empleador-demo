import JSZip from 'jszip';
import {problem} from './revale-employer.js';
import {sha,access} from './revale-audit-store.js';
import {workbook,monthOriginal} from './revale-audit-files.js';
import {payroll,previewPayroll,payrollTemplate,payrollWorkbook,peopleFor} from './revale-audit-payroll.js';
import {evidence,saveSupport,supportFiles,proofFiles,settlementWorkbook} from './revale-audit-evidence.js';
import {kit,settlementPdf,checklist,payrollPdf,sampleTransfer,sampleSupport} from './revale-audit-kit.js';

const folders=['01-Marco-contractual','02-Fondeos','03-Anticipos','04-Acreditaciones','05-Consumos','06-Comprobantes-fiscales','07-Liquidaciones','08-Cumplimiento-laboral'];
const withRole=new Set(['audit-zip','audit-payroll','audit-review','audit-labor']);
const includesEvidence=new Set(['audit-zip','audit-payments','audit-settled','audit-xlsx']);
const downloads=new Set([...withRole,...includesEvidence,'audit-kit','audit-template']);
export async function packSummary(sql,c,d){
  const {summary}=await evidence(sql,c,d);
  const roster=peopleFor(c,d);
  return {...summary,people:roster.length,rosterRevision:sha(JSON.stringify(roster)),exampleRoll:c.scope==='example'?previewPayroll(await payroll(c,d,{demo:true})):null};
}
export async function packAction(sql,c,d,action,q,post,send,json,fundingFiles,invoiceFiles){
  if(q.revision&&q.revision!==d.revision)throw problem(409,'El período cambió. Actualiza el corte.');
  if(action==='audit-support'&&post){
    const generated=c.sample&&c.scope!=='test'&&q.simulated===true&&!q.content?await sampleSupport(c,d,q.kind):null;
    return json(await saveSupport(sql,c,q,generated));
  }
  if(!downloads.has(action)||(!post&&action==='audit-review')||(post&&!withRole.has(action)))
    throw problem(405,'Acción no admitida.');
  const suffix=c.month+(c.sample?'-Muestra':'');
  const deliver=async(label,ext,bytes,info={})=>{
    await access(sql,c,action.slice(6),c.month,{revision:d.revision,...info});
    return send('ReVale-'+label+'-'+suffix+'.'+ext,bytes);
  };
  if(action==='audit-template')return deliver('Plantilla-rol','xlsx',await payrollTemplate(c,d));
  if(action==='audit-kit'){
    const zip=new JSZip();
    for(const [name,bytes] of await kit(c,d))zip.file(name,bytes);
    return deliver('Kit','zip',zip);
  }
  const p=withRole.has(action)?await payroll(c,d,post&&q.payroll?q.payroll:{demo:c.scope==='example'}):null;
  if(action==='audit-review'){
    await access(sql,c,'payroll-preview',c.month,{basis:p.basis,source:p.origin});
    return json({payroll:previewPayroll(p)});
  }
  if(action==='audit-payroll')return deliver('Conciliacion-rol','xlsx',await payrollWorkbook(c,d,p));
  if(action==='audit-labor')return deliver('Control-laboral','pdf',await payrollPdf(c,d,p));
  const e=await evidence(sql,c,d),s=e.summary;
  if(q.evidenceRevision&&q.evidenceRevision!==s.revision)throw problem(409,'Los respaldos cambiaron. Actualiza el período.');
  if(action==='audit-payments')return deliver('Liquidaciones','pdf',await settlementPdf(c,d,e),{evidence:s.revision});
  if(action==='audit-settled')return deliver('Detalle-liquidaciones','xlsx',await settlementWorkbook(c,d,e));
  const {files,missing}=await fundingFiles(sql,c,d);
  for(const ref of e.gaps)missing.push([ref,'Transferencia','Falta el comprobante vinculado al ingreso','Consultar a Tesorería']);
  for(const line of e.lines)if(!line.settled)missing.push([line.tx,'Liquidación',line.state,'Consultar a Tesorería']);
  const excel=await workbook(d,missing);
  if(action==='audit-xlsx')return deliver('Anexo','xlsx',excel);
  const zip=new JSZip(),prefix='ReVale-'+suffix+'/',index=[];
  const put=(i,name,bytes)=>{
    const path=(i?folders[i-1]+'/':'')+name;
    if(/(^|\/)\.\.?($|\/)|[\\\x00-\x1F]/.test(path)||zip.file(prefix+path))throw problem(409,'Nombre de archivo no válido o duplicado.');
    zip.file(prefix+path,bytes);index.push(sha(bytes)+'  '+path);
  };
  for(const f of folders)zip.folder(prefix+f);
  const report=await monthOriginal(sql,c,d),docs=await invoiceFiles(sql,c,d),v=d.facts.totals;
  put(5,'Consumos-'+suffix+'.pdf',report.bytes);put(5,'Anexo-'+suffix+'.xlsx',excel);
  for(const [path,bytes] of files){
    const [,ref,name]=path.split('/');
    const folder=name.startsWith('Orden')?2:name.startsWith('Anticipo')?3:4;
    put(folder,ref+'-'+name,bytes);
  }
  for(const [name,bytes] of await proofFiles(sql,c,d,e.proofs))put(2,name.replace('/','-'),bytes);
  if(c.scope==='example')put(2,'Transferencia-simulada.pdf',await sampleTransfer(c,d));
  for(const [name,bytes] of await kit(c,d))put(name==='Guia-contable.pdf'?8:1,name.replace('Modelos/','Modelo-'),bytes);
  for(const [name,bytes] of await supportFiles(sql,c,s.docs))put(1,name,bytes);
  for(const [name,bytes] of docs)put(6,name.replace('/','-'),bytes);
  put(7,'Liquidaciones-'+suffix+'.pdf',await settlementPdf(c,d,e));
  put(7,'Detalle-liquidaciones.xlsx',await settlementWorkbook(c,d,e));
  put(8,'Conciliacion-rol.xlsx',await payrollWorkbook(c,d,p));
  put(8,'Control-laboral.pdf',await payrollPdf(c,d,p));
  if(p.total&&p.total<=25000)put(8,'Plantilla-rol.xlsx',await payrollTemplate(c,d));
  const count=n=>Object.values(zip.files).filter(f=>!f.dir&&f.name.startsWith(prefix+folders[n-1]+'/')).length;
  const labels={agreement:'convenio',policy:'política',notice:'comunicación'};
  const absent=Object.keys(labels).filter(k=>!s.docs.some(r=>r.kind===k)).map(k=>labels[k]);
  const checks=[
    ['01   Marco contractual',absent.length?'Por incorporar o conservar aparte · '+absent.join(', ')+'. Los modelos son borradores.':'Tres PDF aportados. Verifica firmas, vigencia y constancia de entrega.'],
    ['02   Fondeos','Pedidos · '+v.orders+'. Comprobantes incluidos · '+s.proofs+'. Ingresos sin soporte bancario adjunto · '+s.missingProofs+'. Revisa las órdenes en el anexo.'],
    ['03   Anticipos','Certificados de recepción · '+count(3)+'. Comprueba los importes con el banco y revisa los pendientes de cada pedido.'],
    ['04   Acreditaciones','Certificados de acreditación · '+count(4)+'. Compara el detalle de asignaciones con los pedidos y el rol.'],
    ['05   Consumos',v.closing==null?'Saldo sin conciliar. Consulta los ajustes en el mayor.':'Saldo según movimientos del programa, sujeto a conciliación con el mayor contable.'],
    ['06   Comprobantes fiscales',docs.length+' de '+(v.count+v.notes)+' XML incluidos. Facturas por verificar · '+v.pending+'. Notas por verificar · '+v.notesPending+'. Revisa los faltantes en el anexo.'],
    ['07   Liquidaciones',s.settled+' de '+s.movements+' movimientos conciliados. Verifica la referencia y la fecha bancaria en el detalle.'],
    ['08   Cumplimiento laboral',p.origin+' · '+p.total+' personas y '+p.alerts+' con alertas. Adjunta por separado el rol oficial y las planillas aplicables.']
  ];
  for(let i=0;i<8;i++)if(!count(i+1))put(i+1,'Estado.txt',Buffer.from(checks[i].join('\n')+'\nSin documentos disponibles para este corte.\n'));
  put(0,'Lista-de-control.pdf',await checklist(c,d,checks));
  const info=[c.sample?'MUESTRA DE REVALE SIN VALIDEZ CONTABLE':'ReVale Empresas · Respaldo documental',
    d.facts.company.name+' · '+c.month+(c.open?' · Corte provisional':' · Mes cerrado'),
    'Los pedidos y documentos corresponden a altas, ingresos o acreditaciones del período. Las órdenes son históricas. No las utilices para transferir.',
    'Los consumos se agrupan por programa. Una compra no se atribuye a un pedido concreto sin una vinculación contable.',
    'Se registran los reversos por su fecha de devolución. Solo se adjuntan XML disponibles y habilitados.',
    'Los PDF aportados por la empresa se incluyen sin validar firmas ni contenido. Verifica su procedencia antes de abrirlos.',
    'Guarda el expediente de forma segura. Contiene información personal. Limita su acceso a las personas autorizadas.',
    ...checks.map(r=>r.join(' · ')),...missing.map(r=>r.join(' · '))];
  put(0,'Leer-primero.txt',Buffer.from(info.join('\r\n')));
  zip.file(prefix+'SHA256.txt',index.join('\n')+'\n');
  return deliver('Expediente','zip',zip,{code:report.code,xml:docs.length,missing:missing.length,evidence:s.revision,basis:p.basis,payroll:p.origin});
}
