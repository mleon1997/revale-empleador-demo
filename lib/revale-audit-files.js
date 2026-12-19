import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import ExcelJS from 'exceljs';
import {sign,verificationCode,renderCertificate} from './revale-certificate-pdf.js';
import {renderPaymentOrder} from './revale-payment-pdf.js';
import {configuredDestination} from './revale-payment-order.js';
import {destination} from './revale-demo-orders.js';
import {docStatus} from './revale-audit-data.js';
import {saveFile,sha} from './revale-audit-store.js';

const money=n=>n==null?'Por conciliar':'USD '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const color=hex=>rgb(...hex.match(/../g).map(x=>parseInt(x,16)/255));
const ink=color('27284A'),muted=color('496057'),green=color('13573C'),paper=color('F0F7F2'),
  lime=color('58D78D'),white=color('FFFFFF'),amber=color('FFF0C8');
async function monthlyPDF(f,code,env){
  const doc=await PDFDocument.create(),page=doc.addPage([595,842]),when=new Date(f.issued);
  const reg=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
  const allowed=new Set(reg.getCharacterSet());
  function write(s,x,y,size=11,font=reg,c=ink,max=506,right=false){
    let t=Array.from(String(s??'').normalize('NFC').replace(/[\p{C}\s]+/gu,' '),v=>allowed.has(v.codePointAt(0))?v:'?').join('').slice(0,200);
    while(font.widthOfTextAtSize(t,size)>max&&size>9)size-=.25;
    if(font.widthOfTextAtSize(t,size)>max){
      while(font.widthOfTextAtSize(t+'...',size)>max)t=t.slice(0,-1);
      t+='...';
    }
    page.drawText(t,{x:right?x-font.widthOfTextAtSize(t,size):x,y:842-y,size,font,color:c});
  }
  const rect=(x,y,width,height,c)=>page.drawRectangle({x,y:842-y-height,width,height,color:c});
  const right=(s,y,size=11,c=ink,w=260)=>write(s,551,y,size,bold,c,w,true);
  const title=f.open?'Informe provisional de consumos':'Certificado mensual de consumos',v=f.totals;
  doc.setTitle(title+' · '+f.month+(f.sample?' · MUESTRA':''));doc.setAuthor('ReVale Empresas');doc.setCreationDate(when);
  rect(0,0,595,6,lime);write('ReVale',43,51,23,bold,green);write('EMPRESAS',133,49,9,bold,muted);
  right('BENEFIZ S.A.'+(f.issuer?'   /   RUC '+f.issuer:''),49,10,muted);
  rect(43,69,509,27,f.sample||f.open?amber:paper);
  write(f.sample?'MUESTRA   /   SIN DINERO REAL   /   SIN VALIDEZ CONTABLE':f.open?'MES EN CURSO   /   CORTE PROVISIONAL':'CIERRE MENSUAL   /   REGISTROS DE REVALE',55,87,9,bold,green);
  write(title,43,134,25,bold);
  write(f.company.name,43,158,12,bold,ink,345);right('RUC '+(f.company.tax_id||'Pendiente'),158,10,muted,145);
  rect(43,178,509,78,ink);rect(43,178,5,78,lime);
  write('CONSUMOS NETOS',62,202,9,bold,lime);write(money(v.net),62,236,22,bold,white,265);
  write('PERÍODO   /   ECUADOR',357,202,9,bold,lime);write(f.month,357,236,21,bold,white);
  const rows=[['Saldo inicial según movimientos',money(v.initial)],['Bonos acreditados',money(v.credited)],
    ['Consumos aprobados',money(v.consumed)],['Devoluciones del período',money(v.refunds)],
    ['Saldo final según movimientos',money(v.closing)],['Facturas verificadas / transacciones',v.verified+' / '+v.count],
    ['Cobertura por transacciones',v.coverage==null?'Sin consumos':v.coverage.toFixed(2)+' %'],
    ['Facturas por verificar',v.pending],['Notas de crédito por verificar / devoluciones',v.notesPending+' / '+v.notes],
    ['XML disponibles para la empresa',v.attached]];
  rows.forEach(([k,val],i)=>{
    const y=286+i*25;write(k,43,y,10,reg,muted);right(val,y,11,i===4?green:ink,220);
    rect(43,y+8,509,.6,color('C8DBCF'));
  });
  write('Se cuentan una vez los consumos o devoluciones del mes. Los reintegros se registran en el mes de la devolución.',43,545,9,reg);
  write(v.closing===null?'Hay saldos por conciliar. Revisa los movimientos históricos antes de usar este corte.':
    'Los saldos reflejan asignaciones registradas y consumos netos del programa. No representan depósitos bancarios.',43,561,9,reg);
  write('Emitido el '+new Intl.DateTimeFormat('es-EC',{dateStyle:'long',timeStyle:'short',timeZone:'America/Guayaquil'}).format(when),43,581,9,bold,muted);
  rect(43,602,509,141,paper);
  write('Verifica el documento',60,631,15,bold,green);write('Escanea o pulsa el QR e ingresa a ReVale Empresas.',60,657,10,reg);
  write('Puedes comparar tu PDF con el original de este corte.',60,673,10,reg);
  write('CÓDIGO DE VERIFICACIÓN',60,703,9,bold,muted);write(code,60,721,10,bold,green);
  verificationCode(doc,page,code,true);
  write(f.signed?'Documento firmado electrónicamente.':'Documento sin firma electrónica.',43,770,10,bold,muted);
  rect(43,785,509,1,color('D4DFD0'));write('Este documento no sustituye las facturas de los comercios ni determina el tratamiento tributario.',43,809,9,reg,muted,452);
  right('1 / 1',809,10,green);
  return f.signed?sign(doc,env,when):Buffer.from(await doc.save());
}
export async function monthOriginal(sql,c,data){
  const signed=!c.sample&&!c.open&&!!(c.env.REVALE_SIGN_P12_BASE64||c.env.REVALE_SIGN_P12_PASSWORD||c.env.REVALE_SIGN_SHA256);
  const facts={...data.facts,issued:new Date().toISOString(),issuer:c.sample?'DEMO':configuredDestination(c.env)?.ruc,signed};
  const version=sha(JSON.stringify([data.revision,signed,facts.issuer,'v1']));
  return saveFile(sql,c,'month',c.month,version,facts,code=>monthlyPDF(facts,code,c.env));
}
export async function exampleBundle(sql,c,data){
  const o=data.batches[0],files=[];
  const common={reference:o.reference,concept:o.concept,program:'Alimentación',employer:data.facts.company.name,
    total:o.amount,people:2,issued:new Date(c.month+'-01T14:00:00Z').toISOString()};
  const order=await saveFile(sql,c,'order',o.id,'sample',common,()=>renderPaymentOrder({...common,people:2,tax_id:'DEMO',
    due:200,total:200,received:0,destination},{sample:true,issued:new Date(common.issued)}));
  files.push(['Orden',order]);
  for(const kind of ['receipt','credit']){
    const at=c.month+'-01T'+(kind==='receipt'?'15':'16')+':00:00.000Z';
    const facts={...common,issued:at,at,posted:o.date,kind,cents:o.amount,operation:'SIM-EJ-01',sample:true,
      issuer:'DEMO',taxId:'DEMO',audit:true,signed:false};
    const result=await saveFile(sql,c,kind,o.id,'sample',facts,code=>renderCertificate({...facts,code}));
    files.push([kind==='receipt'?'Anticipo':'Acreditacion',result]);
  }
  return files;
}
export async function workbook(d,omissions=[]){
  const book=new ExcelJS.Workbook();book.creator='ReVale Empresas';
  const {sample,month,company,totals:v}=d.facts;
  const title=(sample?'MUESTRA SIN VALIDEZ CONTABLE    /    ':'')+company.name+'    /    '+month;
  const dollars=n=>n==null?'Por conciliar':Number(n)/100;
  function sheet(name,headers,widths,rows,monetary=[]){
    const sh=book.addWorksheet(name,{views:[{state:'frozen',ySplit:2}],properties:{tabColor:{argb:'FF10583C'}}});
    widths.forEach((w,i)=>{sh.getColumn(i+1).width=w;});
    sh.mergeCells(1,1,1,headers.length);sh.getCell('A1').value=title;
    sh.addRow(headers);
    sh.autoFilter={from:{row:2,column:1},to:{row:2,column:headers.length}};
    for(const arr of rows)sh.addRow(arr.map(val=>typeof val==='string'?val.replace(/[\x00-\x1F]/g,' ').slice(0,300):val));
    sh.eachRow((row,i)=>{
      row.height=i===1?30:i===2?24:20;
      row.eachCell((cell,j)=>{
        if(i<3||i%2===0)cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:i===1?'FF10583C':i===2?'FF28294A':'FFF0F7F2'}};
        cell.font={name:'Calibri',size:i===1?12:11,bold:i<3,color:{argb:i<3?'FFFFFFFF':'FF27284A'}};
        cell.alignment={vertical:'middle',indent:1};
        if(i>=3&&monetary.includes(j))cell.numFmt='#,##0.00;[Red](#,##0.00);0.00';
      });
    });
  }
  sheet('Corte',['Concepto','Valor','Alcance'],[38,22,78],[
    ['Saldo inicial',dollars(v.initial),'USD según movimientos del programa'],
    ['Acreditaciones',dollars(v.credited),'USD'],['Consumos',dollars(v.consumed),'USD antes de devoluciones'],
    ['Devoluciones',dollars(v.refunds),'USD según fecha de devolución'],['Neto',dollars(v.net),'USD'],['Saldo final',dollars(v.closing),'USD según movimientos'],
    ['Cobertura',v.coverage==null?'Sin movimientos':v.coverage+' %',v.verified+' de '+v.count+' facturas verificadas, incluidas ventas con devolución'],
    ['Archivos XML',v.attached,'Solo archivos disponibles para la empresa en este corte'],
    ['Estado',d.facts.open?'Provisional':'Mes cerrado','Cada archivo representa los datos disponibles al emitirlo.']]);
  const usd=n=>dollars(Number(n));
  sheet('Consumos',['Colaborador','Beneficio','Fecha de venta','Comercio','RUC','Transacción','Referencia del consumo','Consumo USD','Fecha devolución','Devuelto USD','Neto USD','Factura','Estado de factura','XML de factura','Nota de crédito','Estado del ajuste','Verificación UTC','Origen factura'],
    [30,20,18,33,20,34,34,19,22,18,16,24,32,21,23,32,30,26],d.rows.map(r=>[r.person,r.program,r.date,r.merchant,r.ruc||'Pendiente',r.id,r.reference,
      usd(r.charge),r.returned||'',usd(r.refund),usd(r.charge-r.refund),r.invoice?.number||'',docStatus(r,'invoice',sample),
      r.invoice?.available?'Disponible':'Sin adjunto',r.note?.number||'',r.refund?docStatus(r,'note',sample):'',r.invoice?.at||'',r.invoice?.via==='mail'?(sample?'Correo de muestra':'Correo electrónico'):'']),[8,10,11]);
  sheet('Acreditaciones',['Colaborador','Referencia pedido','Fecha','Monto USD','Estado'],[32,28,18,20,22],
    d.allocations.map(r=>[r.person,r.reference||'Sin vínculo',r.date,usd(r.amount),({reversed:'Revertida',expired:'Vencida'})[r.status]||'Acreditada']),[4]);
  sheet('Pedidos',['Referencia','Concepto','Fecha','Total USD'],[28,44,20,20],d.batches.map(r=>[r.reference,r.concept,r.date||'En proceso',usd(r.amount)]),[4]);
  sheet('Pendientes',['Transacción o pedido','Documento','Motivo','Solicitud'],[34,30,55,28],
    [...d.docs.filter(x=>!x.available).map(x=>[x.tx,x.label,x.verified?'XML sin autorización de entrega':x.status,x.requested?'Solicitado':'Sin solicitar']),...omissions]);
  sheet('Notas de crédito',['Transacción','Fecha devolución','Comercio','Importe ReVale USD','Nota','Estado','XML'],[34,20,34,24,25,28,20],
    d.rows.filter(r=>r.refund).map(r=>[r.id,r.returned,r.merchant,usd(r.refund),r.note?.number||'',docStatus(r,'note',sample),r.note?.available?'Disponible':'Sin adjunto']),[4]);
  return Buffer.from(await book.xlsx.writeBuffer());
}
