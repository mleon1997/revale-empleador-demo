// Session storage contains only the stage and IDs of synthetic examples.
const coverageView=(()=>{
  let generation=0,data=null,days='0',filter='all',search='',step=0,fixed='',selected='',offset=0;
  const panel=()=>q('coverageScreen');
  const date=value=>new Date(value).toLocaleString('es-EC',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Guayaquil'});
  const percent=n=>n===null?'Sin ventas':n.toLocaleString('es-EC',{maximumFractionDigits:1})+' %';
  const tag=(label,css='')=>`<span class="cv-tag ${css}">${esc(label)}</span>`;
  const stateNames={portal:['Solo portal'],sample:['Simulado','good'],queued:['En cola','warn'],sending:['En proceso','warn'],
    accepted:['Aceptado por el proveedor','good'],skipped:['Omitido'],review:['Revisar','bad'],failed:['Falló el envío','bad']};
  const button=(action,label,primary=false)=>`<button type="button" class="btn ${primary?'primary':'secondary'}" data-cv="${action}">${label}</button>`;
  const options=(choices,current)=>choices.map(([key,name])=>`<option value="${key}" ${current===key?'selected':''}>${name}</option>`).join('');
  const key=()=>'revale.coverage.sample.v1';
  function reset(){
    generation++;data=null;step=0;days='0';search=fixed=selected='';offset=0;filter='all';
    panel().replaceChildren();
  }
  async function show(mode){
    reset();hide();nav('navCoverage');panel().classList.remove('hidden');
    history.replaceState(null,'',location.pathname+location.search+'#cobertura');
    q('topTitle').textContent='Cobertura documental';
    if(mode==='unpaid')filter='unpaid';
    try{
      const sample=JSON.parse(sessionStorage.getItem(key()));
      if([0,1,2,3].includes(sample?.step)&&/^(RV-EJ-10[1-4]\.[0-3],?){0,4}$/.test(sample.fixed)){
        step=sample.step;fixed=sample.fixed;
      }
    }catch{}
    await load();
  }
  async function load(){
    const n=++generation;
    panel().innerHTML='<p role="status">Consultando respaldos…</p>';
    try{
      const result=await transferGet('invoice-coverage',{days,step,fixed});
      if(n!==generation||!s.principal)return;
      data=result;
      if(data.sample)try{sessionStorage.setItem(key(),JSON.stringify({step,fixed}));}catch{}
      if(!data.items.some(m=>m.id===selected))selected='';
      render();
      if(selected)await detail();
    }catch(err){
      if(n===generation)panel().innerHTML=`<div class="card"><p role="alert">${esc(err.message)}</p>${button('reset','Volver a consultar')} ${button('home','Inicio')}</div>`;
    }
  }
  function demo(){
    const stages=['Consumo','Primer aviso','Segundo aviso','Operaciones'];
    const help=['Avanza el reloj para generar el primer resumen por comercio.',
      'Abre un detalle y simula la recepción del XML antes del segundo aviso.',
      'El segundo aviso incluye solo los pendientes. El siguiente corte avisa a Operaciones.',
      'Revisa el historial y resuelve los pendientes desde cada comercio.'];
    return `<div class="cv-demo"><div class="cv-line"><div><strong>Simulador · Día ${step+1} de 4</strong>
      <p>Datos ficticios, sin envío de correos. ${data.totals.pending?help[step]:'Todos los respaldos están verificados.'}</p></div>
      <div class="cv-actions">${button('reset','Reiniciar')}${step<3?button('advance','Avanzar 24 h →',true):''}</div></div>
      <div class="cv-track">${stages.map((v,i)=>`<span class="${i<=step?'cv-done':''}" ${i===step?'aria-current="step"':''}>${24*i} h · ${v}</span>`).join('')}</div></div>`;
  }
  function render(){
    const t=data.totals;
    const kpi=(title,count,explanation)=>`<div class="card"><span>${title}</span><strong>${count}</strong><small>${explanation}</small></div>`;
    const summary=data.sample?demo():`<div class="cv-meta">Último control · ${data.lastRun?esc(date(data.lastRun)):'Sin ejecución registrada'} · Hora de Quito
      <br>${data.mail?'Correo habilitado para comercios con contacto confirmado.':'Avisos en el portal. Correo externo desactivado.'}
      ${data.opsMail?'Operaciones recibe un resumen por correo.':'Escalaciones visibles en el tablero.'}</div>`;
    panel().innerHTML=`<div class="cv-line"><div><div class="eyebrow">Operaciones · Control diario</div>
      <h1>Cobertura documental</h1><p>Facturas verificadas por consumo y notas de crédito por reversión.</p></div>
      <div class="cv-actions">${button('home','Inicio')}${data.sample?'':`<select id="cvDays" aria-label="Período de consumos">${options([['0','Todo el histórico'],['7','Últimos 7 días'],['30','Últimos 30 días'],['90','Últimos 90 días']],days)}</select>${button('refresh','Actualizar')}`}</div></div>
      ${summary}
      <div class="cv-grid" aria-live="polite">${kpi('Cobertura de facturas',percent(t.percent),t.verified+' de '+t.total+' verificadas')}
      ${kpi('Facturas pendientes',t.missing,'Sin verificar') }${kpi('Notas pendientes',t.notes,'Por reversiones')}
      ${kpi('Con 72 h o más',t.escalated,'Seguimiento de Operaciones')}</div>
      <div class="card"><div class="cv-line"><h2>Por comercio</h2>
      <div class="cv-actions"><input id="cvSearch" type="search" placeholder="Buscar comercio" aria-label="Buscar comercio" value="${esc(search)}">
      <select id="cvFilter" aria-label="Filtrar comercios">${options([['all','Todos los comercios'],['open','Con pendientes'],['escalated','Con 72 h o más'],['unpaid','Antes de liquidar'],['complete','Al día']],filter)}</select></div></div>
      <div id="cvTable" class="cv-table"></div></div>
      <div id="cvDetail"></div>
      <div class="card"><div class="cv-line"><h2>Historial de avisos</h2>${tag(data.sample?'Simulación':'Últimos 100 · Todos los períodos')}</div>
      <p class="cv-block">Un resumen por comercio al alcanzar 24 y 48 horas. A partir de 72 horas se avisa a Operaciones en el siguiente control diario.</p>
      ${data.history.length?data.history.map(d=>`<details class="cv-log"><summary>${esc(d.day)} · <b>${esc(d.target==='ops'?'Operaciones ReVale':d.name||d.merchant_id)}</b> · ${d.target==='ops'?d.escalated+' escalados':(d.first_count?'24 h × '+d.first_count:'')+(d.first_count&&d.second_count?' · ':'')+(d.second_count?'48 h × '+d.second_count:'')} ${tag(...(stateNames[d.state]||['Por revisar']))}</summary>
        <p><b>${esc(d.subject)}</b><br>${esc(d.text)}</p></details>`).join(''):'<p class="cv-empty">Todavía no hay avisos en este control.</p>'}</div>`;
    list();
    q('cvSearch').oninput=e=>{search=e.target.value;clearDetail();list();};
    q('cvFilter').onchange=e=>{filter=e.target.value;clearDetail();list();};
    if(q('cvDays'))q('cvDays').onchange=e=>{days=e.target.value;clearDetail();load();};
  }
  function clearDetail(){generation++;selected='';offset=0;q('cvDetail').replaceChildren();}
  function list(){
    const items=data.items.filter(m=>m.name.toLowerCase().includes(search.toLowerCase().trim())&&
      ({all:true,open:m.pending,escalated:m.escalated,unpaid:m.unpaid,complete:!m.pending&&m.total})[filter]);
    q('cvTable').innerHTML=`<p class="cv-meta">${filter==='unpaid'?'El detalle muestra pendientes aún sin liquidar. Las cifras de cobertura incluyen todo el período. Este control no bloquea pagos.':'La cobertura solo incluye facturas verificadas. Los filtros de comercio se aplican a la lista.'}</p>`+
      (items.length?`<div class="cv-row cv-label"><span>Comercio</span><span>Cobertura</span><span>Faltan facturas</span><span>Faltan notas</span><span>Seguimiento</span><span></span></div>`+items.map(m=>{
        const state=m.escalated?tag('Operaciones','bad'):m.second?tag('48 h · 2.º aviso','warn'):m.first?tag('24 h · 1.er aviso','warn'):
          m.pending?tag('Menos de 24 h'):m.total?tag('Al día','good'):tag('Sin consumos');
        return `<div class="cv-row"><div><b>${esc(m.name)}</b>${data.sample?'':`<small>${!m.active?'Inactivo':m.configured?'Contacto confirmado':'Sin contacto confirmado'}</small>`}</div>
          <div><b>${percent(m.percent)}</b> ${m.total?`<progress max="${m.total}" value="${m.verified}" aria-label="Facturas verificadas"></progress><small>${m.verified} de ${m.total}</small>`:''}</div>
          <div>${m.missing} <span class="cv-mobile">facturas pendientes</span></div><div>${m.notes} <span class="cv-mobile">notas pendientes</span></div>
          <div>${state}${m.pending?`<small>${m.oldest} h máx. · ${m.unpaid} sin liquidar</small>`:''}</div>
          <button class="btn secondary" data-cv="select" data-mid="${esc(m.id)}" aria-label="Ver detalle de ${esc(m.name)}">Ver detalle</button></div>`;
      }).join(''):'<p class="cv-empty">No hay comercios para este filtro.</p>');
  }
  async function detail(scroll=false){
    const n=++generation,m=data.items.find(x=>x.id===selected),box=q('cvDetail');
    if(!m)return;
    box.innerHTML='<p role="status">Consultando pendientes…</p>';
    try{
      const d=data.sample?{rows:data.byMerchant[m.id],remaining:m.pending}:
        await transferGet('invoice-coverage',{merchant:m.id,days,offset,unpaid:filter==='unpaid'?'1':'0'});
      if(n!==generation||!s.principal)return;
      box.innerHTML=`<div class="card" tabindex="-1"><div class="cv-line"><h2>${esc(m.name)} · ${d.remaining} ${d.remaining===1?'pendiente':'pendientes'}</h2>
        <div class="cv-actions">${data.sample&&d.remaining>1?button('all','Simular recepción de todos',true):''}${button('close','Cerrar')}</div></div>
        ${data.canConfigure&&m.active?`<details class="cv-config"><summary>Contacto para recordatorios · ${d.address?'Confirmado':'Sin configurar'}</summary>
        <form id="cvRecipient"><label>Correo de facturación <input type="email" name="address" value="${esc(d.address)}" placeholder="responsable@comercio.ec" maxlength="254"></label>
        <small>Deja el campo vacío para desactivar los correos de este comercio.</small>
        <label><input type="checkbox" required> Confirmo que verifiqué el destinatario con el comercio o que deseo retirar el contacto.</label>
        <button class="btn primary">Guardar contacto</button></form></details>`:''}
        <p class="cv-meta">${m.pending-m.first-m.second-m.escalated} con menos de 24 h · ${m.first} de 24 a 47 h · ${m.second} de 48 a 71 h · ${m.escalated} con 72 h o más</p>
        ${d.rows.length?d.rows.map((r,i)=>`<div class="cv-line cv-case"><div><b>${r.kind==='note'?'Nota de crédito':'Factura'} · ${esc(r.tx)}</b><p>${esc(date(r.occurred))} · ${money(r.amount)} · ${r.hours} h · ${r.unpaid?'Sin liquidar':'Liquidado'}</p></div>
          ${tag(r.registered?'Clave sin verificar':'Sin respaldo verificado',r.stage===72?'bad':'warn')}
          ${data.sample?button('verify-'+i,'Simular recepción del XML',true):''}</div>`).join(''):
          '<p class="cv-empty">No hay respaldos pendientes para esta selección.</p>'}
        <div class="cv-actions">${offset?button('prev','Anterior'):''}${offset+50<d.remaining?button('next','Siguiente'):''}</div></div>`;
      if(scroll){box.firstChild.focus({preventScroll:true});box.scrollIntoView({block:'center'});}
      if(q('cvRecipient'))q('cvRecipient').onsubmit=async e=>{
        e.preventDefault();
        const form=e.currentTarget,b=form.querySelector('button');
        b.disabled=true;
        try{
          await api('invoice-coverage',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({op:'contact',merchant:m.id,address:form.elements.address.value.trim(),confirmed:true})});
          if(n===generation){toast('Contacto actualizado');await load();}
        }catch(error){if(n===generation)toast(error.message);}finally{b.disabled=false;}
      };
    }catch(error){if(n===generation)box.textContent=error.message;}
  }
  function click(e){
    const b=e.target.closest('[data-cv]');
    if(!b)return;
    const op=b.dataset.cv;
    if(op==='home'){reset();showHome();return;}
    if(op==='close'){clearDetail();return;}
    if(op==='reset'){reset();return load();}
    if(op==='refresh')return load();
    if(op==='select'){selected=b.dataset.mid;offset=0;return detail(true);}
    if(op==='prev'||op==='next'){offset=Math.max(0,offset+(op==='prev'?-50:50));return detail(true);}
    if(!data?.sample)return;
    if(op==='advance'&&step<3){step++;return load();}
    if(op==='all'||op.startsWith('verify-')){
      const rows=data.byMerchant[selected].filter((r,i)=>op==='all'||op==='verify-'+i);
      fixed=[fixed,...rows.map(r=>r.tx+'.'+step)].filter(Boolean).join(',');
      toast('XML simulado y verificado');return load();
    }
  }
  panel().addEventListener('click',click);
  return {reset,show};
})();
function showCoverage(mode){return coverageView.show(mode);}
function resetCoverage(){coverageView.reset();}
