import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const usd = n => 'USD '+Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const color = hex => rgb(...hex.match(/../g).map(v=>parseInt(v,16)/255));
const ink=color('262646'),green=color('126043'),mint=color('CCF4DA'),soft=color('F0F9F3'),
  line=color('D8E3DD'),muted=color('52625E'),white=color('FFFFFF');
const dateTime = date => new Intl.DateTimeFormat('es-EC',{
  dateStyle:'medium',timeStyle:'short',timeZone:'America/Guayaquil'
}).format(date);

// Native, selectable text. The employer's own labels are always single-line
// values and cannot overflow into the bank instructions. No employee roster.
export async function renderPaymentOrder(o,{sample=false,issued=new Date()}={}) {
  const doc=await PDFDocument.create();
  doc.setTitle(`Orden de pago · ${o.reference}${sample?' · MUESTRA':''}`);
  doc.setAuthor('ReVale Empresas');
  doc.setCreationDate(issued);
  const page=doc.addPage([595,842]);
  const regular=await doc.embedFont(StandardFonts.Helvetica);
  const bold=await doc.embedFont(StandardFonts.HelveticaBold);
  const supported=new Set(regular.getCharacterSet());
  function write(value,x,y,size=11,face=regular,fill=ink,max=505,align='left'){
    let text=Array.from(String(value??'').normalize('NFC').replace(/\s+/gu,' ').trim(),
      c=>supported.has(c.codePointAt(0))?c:'?').join('').slice(0,240);
    const width=()=>face.widthOfTextAtSize(text,size);
    while(size>9&&width()>max)size-=0.25;
    if(width()>max){
      while(text.length&&face.widthOfTextAtSize(text+'...',size)>max)text=text.slice(0,-1);
      text+='...';
    }
    page.drawText(text,{x:align==='right'?x-width():x,y:842-y,font:face,size,color:fill});
  }
  const right=(text,x,y,size,face,fill,max)=>write(text,x,y,size,face,fill,max,'right');
  const rect=(x,y,w,h,fill)=>page.drawRectangle({x,y:842-y-h,width:w,height:h,color:fill});
  const label=(text,x,y)=>write(text,x,y,9,bold,muted);
  const bank=o.destination;
  rect(0,0,595,6,green);
  write('ReVale',43,51,23,bold,green);
  write('EMPRESAS',132,50,9,bold,muted);
  right('Emitida el '+dateTime(issued)+' · Ecuador',552,49,9,regular,muted,302);
  write('Orden de pago',43,103,28,bold);
  right('TRANSFERENCIA BANCARIA',552,102,9,bold,green);
  rect(43,120,509,87,ink);
  write('MONTO POR TRANSFERIR',60,145,9,bold,mint);
  write(usd(o.due),60,180,23,bold,white,266);
  rect(336,137,1,53,color('696980'));
  write('REFERENCIA DEL PEDIDO',355,145,9,bold,mint);
  write(o.reference,355,180,20,bold,white,182);
  if(sample){
    rect(43,217,509,23,color('FFEDC1'));
    write('MUESTRA  /  DATOS FICTICIOS  /  NO REALIZAR TRANSFERENCIAS',53,232,10,bold,color('744706'));
  }else{
    write('Copia la referencia exacta en el concepto de la transferencia.',43,231,10,regular,muted);
  }
  label('EMPRESA SOLICITANTE',43,266);
  write(o.employer,43,285,13,bold,ink,360);
  label('RUC',420,266);
  write(o.tax_id||'Sin registrar',420,285,12,bold,ink,132);
  label('BENEFICIO',43,316);
  write(o.program||'Recarga de beneficios',43,334,11,bold,ink,192);
  label('CONCEPTO INTERNO',249,316);
  write(o.concept||'Recarga',249,334,11,bold,ink,191);
  label('PERSONAS',462,316);
  write(String(o.people),462,334,11,bold,ink,90);
  rect(43,355,509,1,line);
  write('Total del pedido',43,378,10,regular,muted);
  right(usd(o.total),552,378,11,bold,ink);
  write('Fondos netos confirmados por ReVale',43,399,10,regular,muted);
  right(usd(o.received),552,399,11,bold,ink);
  rect(43,423,509,216,soft);
  rect(43,423,4,216,green);
  write('Cuenta de destino',61,451,15,bold,green);
  const fields=[['Beneficiario',bank.beneficiary],['RUC',bank.ruc],['Banco',bank.bank],
    ['Tipo de cuenta',bank.account_type],['Número de cuenta',bank.account_number],['Referencia obligatoria',o.reference]];
  fields.forEach(([name,value],i)=>{
    const y=478+27*i;
    if(i)rect(61,y-17,472,0.6,line);
    write(name,61,y,10,regular,muted);
    right(value,533,y,11,bold,i===5?green:ink,334);
  });
  write(sample?'Simulación en ReVale Empresas':'Antes de transferir',43,676,14,bold);
  const tips=sample?[
    'Usa únicamente el botón Simular transferencia dentro del portal de demostración.',
    'Registra el comprobante ficticio y simula la verificación del ingreso en ReVale.',
    'Los bonos de prueba se muestran por colaborador y no se pueden gastar.'
  ]:[
    'Verifica en ReVale Empresas que la orden siga pendiente y coincidan el monto y la cuenta.',
    'Incluye la referencia en el concepto del pago. Si ya transferiste, evita repetir la operación.',
    'Registra el comprobante en Recargas. ReVale verificará el ingreso antes de acreditar los bonos.'
  ];
  tips.forEach((tip,i)=>{
    write(String(i+1)+'.',43,700+i*22,10,bold,green);
    write(tip,60,700+i*22,10,regular,ink,490);
  });
  rect(43,775,509,1,line);
  write(sample?'Documento de prueba sin validez para pagos.':'Esta orden no acredita el pago ni sustituye una factura.',43,797,9,regular,muted);
  right(o.reference+'   /   1 de 1',552,797,9,bold,green,190);
  return Buffer.from(await doc.save());
}
