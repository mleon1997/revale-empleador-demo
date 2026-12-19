import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import JSZip from 'jszip';
import {sign} from './revale-certificate-pdf.js';
import {basisLabel} from './revale-audit-payroll.js';

const usd=n=>'USD '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const ink=rgb(.145,.155,.28),green=rgb(.07,.35,.24),lime=rgb(.32,.83,.53),gray=rgb(.31,.37,.35),
  light=rgb(.94,.97,.945),white=rgb(1,1,1),sand=rgb(1,.95,.8);
const label=when=>new Intl.DateTimeFormat('es-EC',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Guayaquil'}).format(when);
const advisory='BORRADOR PARA REVISIÓN LEGAL Y CONTABLE';
const sample='MUESTRA   /   SIN VALIDEZ CONTABLE NI FISCAL';
async function pdf(c,d,title,sections,{flag=advisory,signature=false,metrics}={}){
  const doc=await PDFDocument.create(),when=new Date(),company=d.facts.company;
  const reg=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
  const chars=new Set(reg.getCharacterSet());
  const clean=v=>Array.from(String(v??'').normalize('NFC').replace(/[\s\p{C}]+/gu,' '),x=>chars.has(x.codePointAt(0))?x:'?').join('').trim();
  const signed=signature&&!c.sample&&!c.open&&!!(c.env.REVALE_SIGN_P12_BASE64||c.env.REVALE_SIGN_P12_PASSWORD||c.env.REVALE_SIGN_SHA256);
  doc.setTitle(title+(c.sample?' · MUESTRA':''));doc.setAuthor('ReVale Empresas');doc.setCreationDate(when);
  let page,y;
  function line(text,x,top,size=10,font=reg,color=ink,width=507,right=false){
    let v=clean(text).slice(0,600);
    if(!v)return;
    while(font.widthOfTextAtSize(v,size)>width&&size>8.5)size-=.25;
    if(font.widthOfTextAtSize(v,size)>width){
      while(v.length&&font.widthOfTextAtSize(v+'...',size)>width)v=v.slice(0,-1);
      v+='...';
    }
    page.drawText(v,{x:right?x-font.widthOfTextAtSize(v,size):x,y:842-top,font,size,color});
  }
  const rect=(x,top,width,height,color)=>page.drawRectangle({x,y:842-top-height,width,height,color});
  function start(){
    page=doc.addPage([595,842]);rect(0,0,595,6,lime);
    line('ReVale',43,47,23,bold,green);line('EMPRESAS',133,45,9,bold,gray);
    line('BENEFIZ S.A.    /    '+c.month,552,44,10,bold,gray,285,true);
    rect(43,65,509,26,c.sample||c.open?sand:light);
    line(c.sample?sample+'    /    '+(flag===advisory?'BORRADOR':flag):flag,54,82,9,bold,green,487);
    line(title,43,128,23,bold);line(company.name,43,151,11,bold,ink,330);
    line('RUC '+(company.tax_id||'Pendiente'),552,151,10,reg,gray,160,true);
    y=183;
  }
  start();
  if(metrics){
    rect(43,y-9,509,71,ink);
    metrics.forEach(([k,v],i)=>{const x=58+i*167;line(k,x,y+14,8.5,bold,lime,153);line(v,x,y+42,17,bold,white,152);});
    y+=93;
  }
  for(const [heading,text] of sections){
    let s='';const lines=[];
    for(const w of clean(text).split(' ')){
      if(reg.widthOfTextAtSize(s+' '+w,11)>500&&s){lines.push(s);s='';}
      s+=(s?' ':'')+w;
    }
    if(s)lines.push(s);
    if(y+22+lines.length*16>756)start();
    line(heading,43,y,12,bold,green);y+=21;
    for(const t of lines){line(t,43,y,11);y+=16;}
    y+=18;
  }
  for(const [i,p] of doc.getPages().entries()){
    page=p;rect(43,770,509,1,light);
    line('Generado el '+label(when)+' · Ecuador',43,790,9,reg,gray,410);
    line((i+1)+' / '+doc.getPageCount(),552,790,9,bold,green,85,true);
    line(signature?(signed?'Firmado electrónicamente por BENEFIZ S.A.':'Sin firma electrónica. Contrasta el detalle con la liquidación del período.'):
      flag===advisory?'Modelo de trabajo. Requiere adaptación y aprobación antes de su uso.':'Documento de respaldo. No sustituye comprobantes fiscales.',43,809,9,reg,gray);
  }
  return signed?sign(doc,c.env,when):Buffer.from(await doc.save());
}
const models=[
  ['Politica','Política de alimentación',[
    ['1   Objeto y beneficiarios','[Empresa] otorga un beneficio destinado a alimentación a [grupo elegible], conforme a los criterios de [política o resolución]. Vigencia desde [fecha]. Recursos Humanos registra altas, cambios y bajas.'],
    ['2   Asignación y control','La asignación de [monto y frecuencia] se define con [criterio]. Antes del cierre, Nómina revisa la base aportable y las demás exenciones aplicables a cada persona. Consigna el beneficio en el rol según el criterio validado por la empresa.'],
    ['3   Uso del beneficio','Solo se admiten alimentos autorizados en los establecimientos habilitados. El beneficio es personal y no puede retirarse en efectivo. Los artículos excluidos y las diferencias de pagos mixtos se pagan por separado.'],
    ['4   Saldos y devoluciones','Documentar las reglas de [acumulación, caducidad, reversos y salida de la empresa]. Informar al trabajador antes de aplicar cambios y resolver las incidencias por [canal].'],
    ['5   Respaldo y privacidad','Finanzas concilia anticipos, asignaciones, consumos y saldos. El acceso a datos personales se limita al personal autorizado según el aviso de privacidad, la finalidad indicada y el plazo de conservación aprobado.'],
    ['6   Aprobación','Versión [número]     Responsable [nombre y cargo]     Aprobación [fecha y firma]. Revisar con asesoría laboral y tributaria antes de aplicar.']
  ]],
  ['Comunicacion','Comunicación al colaborador',[
    ['Hola, [nombre]','Desde [fecha], [empresa] te asignará [monto y periodicidad] para alimentación a través de ReVale. Puedes consultar tus movimientos y el saldo disponible en Mi ReVale.'],
    ['Cómo utilizar el beneficio','Elige un comercio habilitado, verifica el valor de la compra y confirma el consumo. Pide la factura a tu nombre. Si pagas una diferencia con otro medio, conserva los comprobantes.'],
    ['Qué puedes comprar','Usa el beneficio únicamente para alimentos permitidos por la política [versión]. No lo transfieras ni lo cambies por efectivo. Consulta [reglas sobre saldos, devoluciones y vigencia].'],
    ['Tus datos y tus derechos','La empresa y ReVale tratarán la información necesaria para gestionar el beneficio y respaldar los consumos conforme al aviso [enlace]. Revisa sus finalidades, destinatarios, plazos y canales para ejercer tus derechos.'],
    ['Ayuda y constancia de recepción','Si notas un error, contacta a [responsable y canal]. Identifica el movimiento sin enviar claves de acceso. Firma o constancia de entrega [fecha y referencia]. El acuse documenta la recepción de esta comunicación.']
  ]],
  ['Convenio','Convenio de administración de beneficios',[
    ['Partes y objeto','[Razón social, RUC y representante] y BENEFIZ S.A. [RUC y representante] acuerdan la administración de beneficios prepagados de alimentación para los trabajadores habilitados por la empresa.'],
    ['Fondeo y acreditación','La empresa aprueba los pedidos y transfiere los anticipos a la cuenta verificada con la referencia asignada. BENEFIZ S.A. acredita los importes una vez confirmada la recepción y cumplidos los controles acordados.'],
    ['Consumo y liquidación','El comercio factura al trabajador. BENEFIZ S.A. registra los consumos y reversos y gestiona la liquidación al comercio. Detallar [cortes, plazos, responsables, tarifas, impuestos y quién asume cada cargo].'],
    ['Control y cierre','Definir [saldo sin usar, reintegros, caducidad, reclamos, desvinculación y terminación]. Conciliar por período los aportes, movimientos y liquidaciones. Mantener el procedimiento de atención de observaciones [anexo].'],
    ['Documentación y datos','Anexar los acuerdos de privacidad y seguridad, roles, base de legitimación, plazo de conservación y reglas de acceso a facturas. Pactar las obligaciones de auditoría y los plazos para atender requerimientos.'],
    ['Formalización pendiente','Completar [vigencia, responsabilidades, solución de controversias, anexos, lugar, fechas y firmas]. Este borrador no acredita la celebración de un convenio.']
  ]]
];
const escapeXml=s=>String(s).replace(/[\x00-\x1f]/g,' ').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
async function editable(c,d,title,sections){
  const zip=new JSZip(),ns='http://schemas.openxmlformats.org/';
  zip.file('[Content_Types].xml','<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels','<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+ns+'officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const p=(s,size=22,b=false)=>'<w:p><w:pPr><w:spacing w:before="'+(b?210:50)+'" w:after="65" w:line="290"/></w:pPr><w:r><w:rPr>'+(b?'<w:b/>':'')+'<w:color w:val="'+(b?'106446':'29294B')+'"/><w:sz w:val="'+size+'"/></w:rPr><w:t>'+escapeXml(s)+'</w:t></w:r></w:p>';
  const body=p((c.sample?'MUESTRA    /    ':'')+advisory,17,true)+p(title,38,true)+p(d.facts.company.name+'    /    '+c.month,20)+sections.map(([h,t])=>p(h,23,true)+p(t)).join('');
  zip.file('word/document.xml','<w:document xmlns:w="'+ns+'wordprocessingml/2006/main"><w:body>'+body+'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1050" w:bottom="1050" w:left="1220" w:right="1220"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
export async function kit(c,d){
  const files=[];
  for(const [name,title,sections] of models){
    files.push(['Modelos/'+name+'.pdf',await pdf(c,d,title,sections)],['Modelos/'+name+'.docx',await editable(c,d,title,sections)]);
  }
  files.push(['Guia-contable.pdf',await pdf(c,d,'Guía para el cierre contable',[
    ['01   Transferencia de anticipos','Coteja el débito bancario con el pedido y el certificado de recepción. Si el contrato mantiene un derecho sobre los fondos, evalúa registrar un débito a anticipos y un crédito a bancos por el valor efectivamente transferido.'],
    ['02   Acreditación del beneficio','Compara la asignación individual con el pedido. Define con el contador si el beneficio se devenga al acreditarse o al consumirse, según el contrato y los derechos sobre los saldos. Documenta el criterio y aplícalo de forma consistente.'],
    ['03   Reconocimiento del gasto','Cuando se devengue el beneficio, evalúa debitar gasto de personal y acreditar anticipos. Evita registrar el mismo valor al acreditar y al consumir. Separa las tarifas efectivamente a cargo de la empresa y sus comprobantes.'],
    ['04   Reversos y saldos','Concilia saldo inicial más acreditaciones menos consumos más devoluciones. Investiga diferencias por vencimientos, reintegros y ajustes. Mantén separado el anticipo aún sin acreditar.'],
    ['05   Nómina y tributos','Corrobora la jornada, los beneficiarios y la finalidad alimentaria. Revisa rol, aportaciones y retenciones. La factura del trabajador respalda su consumo. Verifica con el asesor la deducibilidad y cualquier crédito tributario de la empresa.'],
    ['06   Archivo','Relaciona cada comprobante con la transacción y la liquidación. Conserva el asiento, el mayor, el rol y los comprobantes bancarios con el expediente, bajo controles de acceso.']
  ])]);
  return files;
}
export function settlementPdf(c,d,e){
  const v=e.summary;
  const complete=!c.open&&v.movements>0&&!v.pending;
  const title=complete?'Certificado mensual de liquidaciones':'Informe de liquidaciones';
  const groups=new Map();
  for(const r of e.lines){
    const key=JSON.stringify([r.merchant,r.ruc,r.ref,r.posted,r.state]);
    if(!groups.has(key))groups.set(key,{...r,amount:0,n:0});
    const g=groups.get(key);g.amount+=r.amount;g.n++;
  }
  const sections=[['Alcance del corte',v.movements?'BENEFIZ S.A. identifica los consumos y reversos del período que integran liquidaciones con pago bancario conciliado a la fecha de emisión. El importe mostrado corresponde a los movimientos de esta empresa. El anexo identifica cada transacción.':'No se encontraron consumos ni reversos en el período. No se certifican pagos.']];
  if(v.pending)sections.push(['Pendiente de verificar','Hay '+v.pending+' movimientos sin respaldo suficiente de liquidación. Se excluyen del importe conciliado.']);
  for(const g of [...groups.values()].slice(0,12))sections.push([g.merchant+'   /   '+(g.ruc||'RUC pendiente')+'   /   '+usd(g.amount),
    [g.state,g.ref||'Sin referencia',g.posted||'Fecha pendiente',g.n+' mov.'].join('   ·   ')]);
  if(groups.size>12)sections.push(['Detalle completo','Se muestran los primeros doce grupos. Consulta las '+v.movements+' filas del anexo de liquidaciones.']);
  return pdf(c,d,title,sections,{flag:c.open?'CORTE PROVISIONAL':complete?'PAGOS CONCILIADOS':'CORTE INFORMATIVO',signature:complete,
    metrics:[['NETO CONCILIADO',usd(v.amount)],['MOVIMIENTOS',v.settled+' de '+v.movements],['PENDIENTES',v.pending]]});
}
export const sampleSupport=(c,d,kind)=>pdf(c,d,({agreement:'Convenio de ejemplo',policy:'Política de ejemplo',notice:'Comunicación de ejemplo'})[kind]||'Adjunto de ejemplo',[
  ['Expediente de la empresa de demostración','Este archivo ficticio ilustra la incorporación de un respaldo al expediente mensual. No contiene firmas ni acredita obligaciones, aprobación o entrega.'],
  ['Al trabajar con documentos reales','Administración incorpora el PDF correspondiente al mes y conserva el original. Antes de usarlo, verifica las partes, firmas, versiones y fechas de vigencia.']
],{flag:'ADJUNTO SIMULADO'});
export const sampleTransfer=(c,d)=>pdf(c,d,'Transferencia de ejemplo',[
  ['Referencia del pedido',d.batches[0].reference],['Datos de simulación','Operación SIM-EJ-01 · '+c.month+'-01 · '+usd(d.batches[0].amount)],
  ['Uso exclusivo en la demo','Esta ficha reproduce el paso de fondeo con datos ficticios. No corresponde a una operación bancaria.']
],{flag:'SIMULACIÓN'});
export const payrollPdf=(c,d,p)=>pdf(c,d,'Conciliación de nómina',[
  ['Criterio de comparación','ReVale declarado en el rol menos '+basisLabel(p.basis)+' de cada persona. Origen de los valores del rol · '+p.origin+'. El anexo incluye a las personas con movimientos en el período.'],
  ['Límite conjunto','Se compara la suma de ReVale en rol y las demás exenciones de los numerales 1 a 5 del artículo 14 de la Ley de Seguridad Social con el 20 % de la retribución monetaria gravada declarada por la empresa.'],
  ['Revisión pendiente','Registros incompletos · '+p.missing+'. Diferencias con el rol · '+p.different+'. Una misma persona puede tener varias alertas. Un campo sin información no equivale a cero.'],
  ['Acción recomendada','Revisa diferencias, otros beneficios, ajustes y conceptos del rol con Nómina. Conserva el rol y la planilla correspondiente. Este cálculo orientativo no genera aportes ni certifica el cumplimiento tributario o laboral.']
],{flag:'CONTROL INTERNO',metrics:[['PERSONAS',p.total],['CON ALERTAS',p.alerts],['SOBRE EL LÍMITE',p.exceeded]]});
export const checklist=(c,d,status)=>pdf(c,d,'Lista de control del expediente',
  status.map(([name,summary])=>[name,summary]),{flag:c.open?'CORTE PROVISIONAL':'REVISIÓN DOCUMENTAL'});
