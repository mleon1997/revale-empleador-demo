import ExcelJS from 'exceljs';
import {problem} from './revale-employer.js';
import {sha} from './revale-audit-store.js';
import {loadWorkbook,uploadBytes} from './revale-spreadsheet.js';

const heads=['Código de control','Colaborador','Acreditado USD','Consumo neto USD','Base aportable USD','Otras exenciones USD','ReVale en rol USD'];
export function peopleFor(c,d){
  const people=new Map();
  function person(r){
    if(!r.personId)throw problem(409,'Un movimiento carece de identificador individual. Revisa el período.');
    const code='RV-'+sha(JSON.stringify([c.actor.employerId,c.scope,c.scope==='example'?'synthetic':c.owner,c.month,r.personId])).slice(0,20);
    if(!people.has(code))people.set(code,{code,name:r.person,credit:0,net:0,review:false});
    return people.get(code);
  }
  for(const r of d.allocations){
    const p=person(r);p.credit+=r.amount;
    if(r.status&&r.status!=='active')p.review=true;
  }
  for(const r of d.rows)person(r).net+=r.charge-r.refund;
  return Array.from(people.values());
}
export async function gridExcel(sheets,template=false){
  const book=new ExcelJS.Workbook();book.creator='ReVale Empresas';
  for(const {title,columns,rows,amounts=[],widths=[]} of sheets){
    const sh=book.addWorksheet(title,{views:[{state:'frozen',xSplit:1,ySplit:1}],properties:{tabColor:{argb:'FF13804C'}}});
    sh.columns=columns.map((header,i)=>({header,width:widths[i]||Math.max(header.length+6,20)}));
    for(const r of rows)sh.addRow(r);
    sh.autoFilter={from:{row:1,column:1},to:{row:rows.length+1,column:columns.length}};
    sh.eachRow((row,i)=>{
      row.height=i===1?32:23;
      columns.forEach((_,k)=>{
        const cell=row.getCell(k+1),editable=template&&k>=4;
        cell.font={name:'Calibri',size:11,bold:i===1,color:{argb:i===1?'FFFFFFFF':'FF262847'}};
        cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:i===1?(editable?'FF136444':'FF262847'):editable?'FFE0F7E9':i%2?'FFF2F5F1':'FFFFFFFF'}};
        cell.alignment={vertical:'middle',indent:1};
        if(i>1&&amounts.includes(k))cell.numFmt='#,##0.00;[Red](#,##0.00);0.00';
      });
    });
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
const usd=v=>v==null?null:v/100;
const baseRow=p=>[p.code,p.name,usd(p.credit),usd(p.net)];
const payrollName=c=>(c.sample?'Muestra ':'Rol ')+c.month;
export async function payrollTemplate(c,d){
  const roster=peopleFor(c,d);
  if(!roster.length)throw problem(400,'El período no tiene colaboradores con movimientos.');
  return gridExcel([{title:payrollName(c),columns:heads,rows:roster.map(p=>[...baseRow(p),null,null,null]),
    amounts:[2,3,4,5,6],widths:[31,39]}],true);
}
function cents(cell,n){
  if(cell==null||cell==='')return null;
  if(!['number','string'].includes(typeof cell)||!/^\d{1,8}([.,]\d{1,2})?$/.test(String(cell).trim()))
    throw problem(400,'Fila '+n+' · Ingresa montos positivos o cero, sin fórmulas y con hasta dos decimales.');
  return Math.round(Number(String(cell).trim().replace(',','.'))*100);
}
async function imported(c,roster,file){
  const b=await loadWorkbook(uploadBytes(file)),sh=b.worksheets[0];
  if(b.worksheets.length!==1||sh.state!=='visible'||sh.name!==payrollName(c)||sh.columnCount!==7||
      sh.rowCount>25001||heads.some((h,i)=>sh.getCell(1,i+1).value!==h))
    throw problem(400,'Conserva la hoja, el período y las siete columnas de la plantilla original.');
  const have=new Map(roster.map(p=>[p.code,p])),out=new Map();
  sh.eachRow((r,n)=>{
    if(n===1||!r.hasValues)return;
    const code=r.getCell(1).value,p=have.get(code);
    if(!p||p.name!==r.getCell(2).value||p.credit!==cents(r.getCell(3).value,n)||
       Math.round(Number(r.getCell(4).value)*100)!==p.net||typeof r.getCell(4).value!=='number')
      throw problem(409,'Fila '+n+' · El colaborador o sus movimientos no coinciden. Descarga una plantilla actualizada.');
    if(out.has(code))throw problem(400,'Fila '+n+' · Colaborador repetido.');
    out.set(code,[5,6,7].map(i=>cents(r.getCell(i).value,n)));
  });
  return out;
}
// Keep salaries only in this request. A blank amount is unknown, including other exemptions.
export async function payroll(c,d,request={}){
  const roster=peopleFor(c,d),basis=request.basis||'credit';
  if(!['credit','net'].includes(basis))throw problem(400,'Elige el criterio de comparación.');
  if(request.demo&&c.scope!=='example')throw problem(403,'Los importes de muestra solo se aplican al ejemplo.');
  if(request.demo&&request.file)throw problem(400,'Elige un único origen del rol.');
  const values=request.file?await imported(c,roster,request.file):new Map();
  if(request.demo)for(const p of roster)values.set(p.code,p.name==='Andrea Martínez'?[100000,3000,12000]:[50000,3000,8500]);
  const rows=roster.map(p=>{
    const [base=null,other=null,role=null]=values.get(p.code)||[];
    // The ceiling in cents must never exceed one fifth of the reported taxable base.
    const cap=base==null?null:Math.floor(base/5);
    const missing=[base,other,role].includes(null);
    const difference=role==null?null:role-p[basis];
    const excess=missing?null:Math.max(0,other+role-cap);
    const issues=[];
    if(missing)issues.push('Faltan datos');
    if(p.review||p[basis]<0)issues.push('Revisar movimiento');
    if(difference)issues.push('Diferencia con rol');
    if(excess)issues.push('Supera límite conjunto');
    return {...p,base,other,role,cap,difference,excess,missing,state:issues.join(' · ')||'Sin alertas'};
  });
  return {basis,rows,origin:request.demo?'Ejemplo':request.file?'Excel':'Sin cargar',
    total:rows.length,missing:rows.filter(r=>r.missing).length,alerts:rows.filter(r=>r.state!=='Sin alertas').length,
    exceeded:rows.filter(r=>r.excess>0).length,different:rows.filter(r=>r.difference).length};
}
export const basisLabel=b=>b==='net'?'consumo neto':'acreditación';
export const previewPayroll=({rows,...r})=>({...r,rows:rows.slice().sort((a,b)=>Number(a.state==='Sin alertas')-Number(b.state==='Sin alertas')).slice(0,40)});
export const payrollWorkbook=(c,d,p)=>gridExcel([{
  title:payrollName(c),columns:[...heads,'Límite conjunto USD','Rol menos '+basisLabel(p.basis)+' USD','Exceso conjunto USD','Resultado','Empresa','Período'],
  rows:p.rows.map(r=>[...baseRow(r),...[r.base,r.other,r.role,r.cap,r.difference,r.excess].map(usd),r.state,d.facts.company.name,c.month]),
  widths:[31,38,22,24,23,27,23,27,37,28,69,34,16],amounts:[2,3,4,5,6,7,8,9]
},{
  title:'Criterio',columns:['Campo','Interpretación'],widths:[31,115],rows:[
    ['Empresa',d.facts.company.name+' · '+c.month+(c.sample?' · MUESTRA SIN VALIDEZ CONTABLE':'')],
    ['Origen',p.origin+' · Importes en USD. Las celdas vacías indican información pendiente.'],
    ['Conciliación','Valor de ReVale en el rol menos '+basisLabel(p.basis)+' del mes. Verifica el criterio con Contabilidad.'],
    ['Alcance','Colaboradores con acreditación, consumo o reverso en el período. Revisa por separado los demás roles.'],
    ['Límite','20 % de la base aportable monetaria, calculado en centavos sin exceder el tope.'],
    ['Otras exenciones','Suma de los demás importes de los numerales 1 a 5 del art. 14 de la Ley de Seguridad Social, sin duplicar ReVale.'],
    ['Exceso conjunto','Parte de la suma de otras exenciones y ReVale en rol que supera el límite. Requiere revisión de nómina.'],
    ['Efecto','Control orientativo. No determina obligaciones, no modifica saldos y no reemplaza el rol ni la planilla del IESS.']
  ]
}]);
