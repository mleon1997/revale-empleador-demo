let gapGeneration=0;
const gapSampleKey='revale.coverage.sample.v1';
function clearGapNotice(){
  gapGeneration++;
  q('gapNotice').classList.add('hidden');
  q('gapNotice').textContent='';
  q('gapButton').textContent='Facturas pendientes';
}
async function getInvoiceGaps(offset){
  let sample;
  try{sample=JSON.parse(sessionStorage.getItem(gapSampleKey));}catch{}
  const params=new URLSearchParams({action:'invoice-gaps',offset});
  if([0,1,2,3].includes(sample?.step)&&/^(RV-EJ-10[1-4]\.[0-3],?){0,4}$/.test(sample.fixed)){
    params.set('step',sample.step);params.set('fixed',sample.fixed);
  }
  const response=await fetch('/api/revale-demo?'+params,{cache:'no-store',credentials:'same-origin'});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'No se pudo consultar la lista.');
  return data;
}
async function refreshGapNotice(){
  clearGapNotice();
  const generation=gapGeneration;
  if(!['admin','supervisor'].includes(state.role))return;
  try{
    const data=await getInvoiceGaps(0);
    if(generation!==gapGeneration||!data.remaining)return;
    const oldest=data.rows[0].stage;
    q('gapButton').textContent='Facturas pendientes ('+data.remaining+')';
    if(!oldest)return;
    const title=oldest===72?'Seguimiento de Operaciones':oldest===48?'Segundo recordatorio':'Primer recordatorio';
    const notice=q('gapNotice');
    notice.textContent=(data.sample?'Demo · Bistró Central · ':'')+title+' · Respaldos pendientes de verificar ('+data.remaining+'). Revisar →';
    notice.classList.remove('hidden');
  }catch{
    if(generation===gapGeneration){
      q('gapNotice').textContent='No se pudieron consultar los respaldos. Volver a consultar →';
      q('gapNotice').classList.remove('hidden');
    }
  }
}
async function openInvoiceGaps(offset=0){
  if(!['admin','supervisor'].includes(state.role))return;
  q('modalRoot').innerHTML=`<div class="modal-bg"><div class="modal" role="dialog" aria-label="Facturas pendientes">
    <span class="eyebrow">Control diario</span><h3>Facturas pendientes</h3>
    <div id="gapList" style="overflow:auto;max-height:55vh">Consultando respaldos…</div>
    <div class="modal-actions"><button class="btn btn-secondary" onclick="closeModal()">Cerrar</button></div></div></div>`;
  const list=q('gapList');
  try{
    const d=await getInvoiceGaps(offset);
    if(!list.isConnected)return;
    list.innerHTML=`<p>${d.sample?'Demo · Bistró Central. Cada recepción de XML es simulada.':'Verifica el XML o la clave en el SRI. Registrar la clave por sí sola deja el documento pendiente.'}</p>`+
      (d.rows.length?'':'<p>Sin respaldos pendientes en esta página.</p>');
    const add=(label,callback)=>{
      const b=document.createElement('button');
      b.className='btn btn-secondary';
      b.style.cssText='height:auto;display:block;white-space:normal;overflow-wrap:anywhere;text-align:left;margin:10px 0;width:100%;line-height:1.6';
      b.textContent=label;b.onclick=callback;list.appendChild(b);
    };
    for(const r of d.rows){
      const date=new Date(r.occurred).toLocaleString('es-EC',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Guayaquil'});
      const label=[r.kind==='invoice'?'Factura':'Nota de crédito',r.tx,date,money(r.amount),r.hours+' h',
        d.sample?'Simular recepción del XML →':r.registered?'Verificar clave →':'Registrar comprobante →'].join(' · ');
      add(label,()=>{
        if(!d.sample)return documentQueue(r.tx,r.kind);
        try{
          const current=JSON.parse(sessionStorage.getItem(gapSampleKey));
          const fixed=[current?.fixed,r.tx+'.'+d.step].filter(Boolean).join(',');
          sessionStorage.setItem(gapSampleKey,JSON.stringify({step:d.step,fixed}));
          refreshGapNotice();openInvoiceGaps();toast('XML simulado y verificado');
        }catch{toast('No pudimos guardar la simulación.');}
      });
    }
    if(offset)add('← Anterior',()=>openInvoiceGaps(offset-50));
    if(offset+50<d.remaining)add('Siguiente →',()=>openInvoiceGaps(offset+50));
    if(d.sample)add('Reiniciar simulación de 24 h',()=>{
      sessionStorage.removeItem(gapSampleKey);refreshGapNotice();openInvoiceGaps();
    });
  }catch(e){list.textContent=e.message;}
}
