import {PDFDocument, StandardFonts, PDFName, PDFString, rgb} from 'pdf-lib';
import qrcode from 'qrcode-generator';
import {X509Certificate,createPrivateKey} from 'node:crypto';

const color=hex=>rgb(...hex.match(/../g).map(n=>parseInt(n,16)/255));
const ink=color('27284A'),forest=color('13573C'),green=color('50CC80'),pale=color('D6F5DF'),
  fog=color('F0F7F2'),white=color('FFFFFF'),muted=color('51645D'),line=color('D7E4DA');
const money=n=>'USD '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const date=s=>new Intl.DateTimeFormat('es-EC',{day:'2-digit',month:'long',year:'numeric',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'America/Guayaquil'}).format(new Date(s));

// Signing is server-only, never enabled by a caller. Pin the authorized leaf certificate.
export async function sign(doc,env,issued){
  const [{pdflibAddPlaceholder},{SignPdf},{P12Signer},{default:forge}]=await Promise.all([
    import('@signpdf/placeholder-pdf-lib'),import('@signpdf/signpdf'),import('@signpdf/signer-p12'),import('node-forge')
  ]);
  const passphrase=env.REVALE_SIGN_P12_PASSWORD;
  const pin=String(env.REVALE_SIGN_SHA256||'').replace(/:/g,'').toLowerCase();
  if(!passphrase||!/^[a-f0-9]{64}$/.test(pin))throw Error('SIGNING_CONFIGURATION_REQUIRED');
  const buf=Buffer.from(env.REVALE_SIGN_P12_BASE64,'base64');
  const store=forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(buf.toString('binary')),false,passphrase);
  const bags=type=>store.getBags({bagType:type})[type]||[];
  const keys=bags(forge.pki.oids.pkcs8ShroudedKeyBag);
  if(keys.length!==1)throw Error('SIGNING_KEY_REQUIRED');
  const key=createPrivateKey(forge.pki.privateKeyToPem(keys[0].key));
  const matches=bags(forge.pki.oids.certBag).map(b=>new X509Certificate(forge.pki.certificateToPem(b.cert)))
    .filter(cert=>cert.checkPrivateKey(key));
  const [leaf]=matches;
  if(matches.length!==1||leaf.ca||leaf.fingerprint256.replace(/:/g,'').toLowerCase()!==pin||
    issued<new Date(leaf.validFrom)||issued>new Date(leaf.validTo))throw Error('INVALID_SIGNING_CERTIFICATE');
  pdflibAddPlaceholder({pdfDoc:doc,name:'BENEFIZ S.A.',location:'Ecuador',reason:'Certificado de ReVale',
    contactInfo:'ReVale Empresas',signatureLength:16384,signingTime:issued});
  const bytes=await doc.save({useObjectStreams:false});
  return new SignPdf().sign(Buffer.from(bytes),new P12Signer(buf,{passphrase}),issued);
}

export function verificationCode(doc,page,code,audit=false){
  const url='https://empresas.revale.app/#'+(audit?'respaldo/':'certificado/')+code;
  const qr=qrcode(0,'M');qr.addData(url);qr.make();
  const count=qr.getModuleCount(),unit=2,side=count*unit,x=480-side/2,y=842-672-side/2;
  page.drawRectangle({x:x-9,y:y-9,width:side+18,height:side+18,color:white});
  for(let i=0;i<count;i++)for(let j=0;j<count;j++){
    if(!qr.isDark(i,j))continue;
    let end=j+1;while(end<count&&qr.isDark(i,end))end++;
    page.drawRectangle({x:x+j*unit,y:y+(count-i-1)*unit,width:(end-j)*unit,height:unit,color:ink});
    j=end-1;
  }
  const annotation=doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[x-9,y-9,x+side+9,y+side+9],
    Border:[0,0,0],A:{Type:'Action',S:'URI',URI:PDFString.of(url)}});
  page.node.set(PDFName.of('Annots'),doc.context.obj([doc.context.register(annotation)]));
}

export async function renderCertificate(f,env={}){
  const receipt=f.kind==='receipt',sample=f.sample;
  const title=receipt?'Certificado de recepción de anticipo':'Certificado de acreditación de beneficios';
  const issued=new Date(f.issued),doc=await PDFDocument.create();
  doc.setTitle(title+' · '+f.reference+(sample?' · MUESTRA':''));
  doc.setAuthor('ReVale Empresas');doc.setCreationDate(issued);doc.setModificationDate(issued);
  const p=doc.addPage([595,842]);
  const regular=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
  const chars=new Set(regular.getCharacterSet());
  function text(s,x,y,size=11,font=regular,c=ink,max=505,right=false){
    let v=Array.from(String(s??'').normalize('NFC').replace(/[\p{C}\s]+/gu,' ').trim(),
      a=>chars.has(a.codePointAt(0))?a:'?').join('').slice(0,250);
    const width=()=>font.widthOfTextAtSize(v,size);
    while(width()>max&&size>8.5)size-=.25;
    if(width()>max){
      while(v.length&&font.widthOfTextAtSize(v+'...',size)>max)v=v.slice(0,-1);
      v+='...';
    }
    p.drawText(v,{x:right?x-width():x,y:842-y,size,font,color:c});
  }
  const rect=(x,y,width,height,c)=>p.drawRectangle({x,y:842-y-height,width,height,color:c});
  const label=(v,x,y)=>text(v,x,y,9,bold,muted);
  rect(0,0,595,6,green);
  text('ReVale',43,51,23,bold,forest);label('EMPRESAS',133,49);
  text('BENEFIZ S.A.   /   RUC '+f.issuer,552,49,10,bold,muted,300,true);
  rect(43,70,509,26,sample?color('FFF0C8'):pale);
  text(sample?'MUESTRA   /   SIMULACIÓN SIN DINERO REAL   /   SIN VALIDEZ CONTABLE':
    'DOCUMENTO DE RESPALDO   /   '+(receipt?'FONDOS RECIBIDOS':'BENEFICIOS ACREDITADOS'),
    55,87,9,bold,sample?color('754309'):forest);
  text(title,43,135,25,bold,ink,509);
  text('Emitido el '+date(f.issued)+'   ·   Hora de Ecuador continental',43,159,10,regular,muted);
  rect(43,181,509,88,ink);rect(43,181,5,88,green);
  text(receipt?'IMPORTE RECIBIDO':'IMPORTE ACREDITADO',62,207,9,bold,pale);
  text(money(f.cents),62,244,24,bold,white,246);
  rect(326,201,1,48,color('63657E'));
  text('REFERENCIA DEL PEDIDO',346,207,9,bold,pale);
  text(f.reference,346,242,18,bold,white,192);
  label('EMPRESA',43,303);label('RUC DE LA EMPRESA',405,303);
  text(f.employer,43,324,13,bold,ink,350);text(f.taxId,405,324,12,bold,ink,148);
  const fields=[['Beneficio',f.program||'Beneficios'],['Concepto de la empresa',f.concept||'Recarga'],
    ['Total del pedido',money(f.total)],
    ...(receipt?[['Operación bancaria',f.operation],['Fecha en el banco',f.posted.split('-').reverse().join('/')],
      ['Ingreso verificado',date(f.at)]]:[['Personas beneficiarias',String(f.people)],['Fecha de acreditación',date(f.at)]])];
  fields.forEach(([k,v],i)=>{
    const y=359+i*31;rect(43,y-19,509,.6,line);text(k,43,y,10,regular,muted);
    text(v,552,y,11,bold,ink,337,true);
  });
  rect(43,529,509,.8,line);
  const note=receipt?[
    sample?'La empresa simuló un anticipo por el importe indicado para este pedido.':
      'BENEFIZ S.A. certifica la recepción del anticipo indicado de la empresa identificada en este documento.',
    'El importe corresponde a esta transferencia. La acreditación de beneficios se documenta por separado.'
  ]:[
    sample?'La simulación asignó los bonos de prueba a las personas incluidas en el pedido.':
      'BENEFIZ S.A. certifica la acreditación de los beneficios a las personas incluidas en el pedido.',
    'El detalle individual está disponible en Recargas, dentro del portal de la empresa.'
  ];
  note.forEach((s,i)=>text(s,43,554+17*i,10,regular,ink,508));
  rect(43,602,509,141,fog);
  text('Verifica el documento',60,632,15,bold,forest);
  text('Escanea o pulsa el QR e inicia sesión en ReVale Empresas.',60,655,10,regular,ink,356);
  text('Compara los datos o verifica tu archivo con el PDF original.',60,671,10,regular,ink,356);
  label('CÓDIGO DE VERIFICACIÓN',60,701);text(f.code,60,720,10,bold,forest);
  verificationCode(doc,p,f.code,f.audit);
  text(sample?'Demostración sin firma electrónica.':f.signed?'Documento firmado electrónicamente.':'Documento emitido sin firma electrónica.',43,772,10,bold,muted);
  rect(43,786,509,1,line);
  text('Este certificado no sustituye una factura ni acredita el consumo de alimentos.',43,808,9,regular,muted,404);
  text('1 / 1',552,808,9,bold,forest,80,true);
  if(!sample&&f.signed)return sign(doc,env,issued);
  return Buffer.from(await doc.save());
}
