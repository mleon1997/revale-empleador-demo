let mailView=0;
async function showInvoiceMail(filter='pending',offset=0,merchant=''){
  const user=s.principal,screen=q('mailScreen'),version=++mailView;
  if(!['superadmin','finance'].includes(user?.role))return;
  hide();screen.classList.remove('hidden');nav('navMail');q('topTitle').textContent='Facturas por correo';
  screen.innerHTML=`<div class="head"><div><div class="eyebrow">Respaldo de consumos</div><h1>Facturas por correo</h1>
    <p>La conciliación vincula el comprobante al consumo. Los saldos y las liquidaciones se mantienen sin cambios.</p></div></div>
    <section class="card" style="padding:22px" id="mailBox">Cargando bandeja…</section>`;
  const box=q('mailBox'),current=()=>user===s.principal&&mailView===version&&!screen.classList.contains('hidden');
  try{
    const data=await transferGet('invoice-mail',{filter,offset});
    if(!current())return;
    if(!data.active){
      box.innerHTML=data.sample?`<h3>Demo con correos de muestra</h3><p>En ReVale Empresas abre Respaldo documental y elige «Ejemplo con consumos». Puedes simular la recepción y revisar el resultado sin enviar correos externos.</p>
        <a class="btn secondary" href="https://empresas.revale.app/#audit" target="_blank" rel="noopener noreferrer">Abrir ReVale Empresas</a>`:
        '<h3>Recepción desactivada</h3><p>El canal de correo de ReVale aún no está habilitado en este entorno.</p>';
      return;
    }
    if(!data.items.length&&offset)return showInvoiceMail(filter,Math.max(offset-25,0),merchant);
    const states={review:'Revisión',retry:'Reintento',processing:'Procesando',matched:'Conciliado',duplicate:'Duplicado',dismissed:'Cerrado'};
    box.innerHTML=`<div class="section-head"><h3>${filter==='all'?'Historial':'Pendientes'}</h3><div class="actions">
      <button class="btn secondary" id="mailFilter">${filter==='all'?'Ver pendientes':'Ver todo'}</button><button class="btn secondary" id="mailRefresh">Actualizar</button></div></div>
      <div style="overflow:auto"><table class="table"><thead><tr><th>Recibido · Quito</th><th>Comercio</th><th>Comprobante</th><th>Estado</th><th>Detalle</th><th>Transacción</th><th></th></tr></thead>
      <tbody id="mailRows"></tbody></table></div><div class="actions"><button class="btn secondary" id="mailPrev">Anterior</button><button class="btn secondary" id="mailNext">Siguiente</button></div>
      <div id="mailReview" aria-live="polite"></div>`;
    const refresh=()=>showInvoiceMail(filter,offset,merchant);
    q('mailFilter').onclick=()=>showInvoiceMail(filter==='all'?'pending':'all');
    q('mailRefresh').onclick=refresh;
    q('mailPrev').disabled=!offset;q('mailPrev').onclick=()=>showInvoiceMail(filter,offset-25,merchant);
    q('mailNext').disabled=!data.more;q('mailNext').onclick=()=>showInvoiceMail(filter,offset+25,merchant);
    async function save(body){
      if(!current()||screen.getAttribute('aria-busy')==='true')return;
      screen.setAttribute('aria-busy','true');
      try{
        const result=await api('invoice-mail',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        if(current()){toast(result.message||'Configuración guardada');await refresh();}
      }catch(e){if(current())toast(e.message);}
      finally{screen.removeAttribute('aria-busy');}
    }
    function review(r){
      const panel=q('mailReview');
      panel.innerHTML=`<h3>${esc(r.merchant)} · ${esc(r.number||'Sin XML válido')}</h3><p>${esc(r.label)}</p>
        ${r.can_retry?`<form id="mailRetry"><p>Reintenta sin indicar una venta o ingresa el código verificado del cobro. Se comprobarán el emisor, el comprador y el comprobante con el SRI.</p>
         <label>Transacción <input id="mailTx" maxlength="100" placeholder="RV-…" value="${esc(r.target||'')}" ${r.target?'readonly':''}></label>
         <label><input style="width:auto" id="mailMixed" type="checkbox"> Verifiqué que el cliente pagó la diferencia por otro medio</label>
         <button class="btn">Volver a conciliar</button></form>`:'<p>Revisa el remitente y solicita el reenvío del XML al comercio.</p>'}
         <button class="btn secondary" id="mailClose">Cerrar sin vincular</button> <button class="btn secondary" id="mailCancel">Cancelar</button>`;
      if(r.can_retry)q('mailRetry').onsubmit=e=>{
        e.preventDefault();const tx=q('mailTx').value.trim(),mixed=q('mailMixed').checked;
        if(mixed&&!tx)return toast('Indica la transacción del pago mixto.');
        if(!tx||confirm('¿Verificar y vincular con '+tx+' si los datos coinciden?'))save({op:'retry',id:r.id,tx,mixed});
      };
      q('mailCancel').onclick=()=>panel.replaceChildren();
      q('mailClose').onclick=()=>{if(confirm('¿Cerrar este caso sin vincularlo a un consumo?'))save({op:'dismiss',id:r.id});};
      panel.scrollIntoView({block:'nearest'});
    }
    const rows=q('mailRows');
    for(const r of data.items){
      const tr=rows.insertRow();
      for(const v of [new Date(r.created_at).toLocaleString('es-EC',{timeZone:'America/Guayaquil'}),r.merchant,r.number||'—',states[r.state],r.label,r.transaction_id||r.target||'—'])tr.insertCell().textContent=v;
      const cell=tr.insertCell();
      if(['review','retry'].includes(r.state)){
        const b=document.createElement('button');b.className='btn secondary';b.textContent='Revisar';b.onclick=()=>review(r);cell.append(b);
      }
    }
    if(!data.items.length)rows.innerHTML='<tr><td colspan="7">Sin correos en esta vista.</td></tr>';
    if(data.canConfigure&&data.merchants.length){
      const el=document.createElement('section');el.className='card';el.style.cssText='padding:22px;margin-top:18px;overflow-wrap:anywhere';
      el.innerHTML=`<h3>Configuración por comercio</h3><p>Registra los remitentes del facturador. Utiliza la dirección en copia solo en ventas ReVale.</p>
        <form id="mailConfig"><label>Comercio <select id="mailMerchant"></select></label>
        <label>Correos autorizados, separados por comas <input required id="mailSenders" style="width:100%"></label>
        <label><input type="checkbox" style="width:auto" id="mailEnabled"> Recepción habilitada</label>
        <button class="btn">Guardar configuración</button></form><p id="mailAddress"></p>`;
      screen.append(el);
      const select=q('mailMerchant');
      for(const m of data.merchants)select.add(new Option(m.name,m.id,false,m.id===merchant));
      select.onchange=()=>{
        const m=data.merchants[select.selectedIndex];merchant=m.id;
        q('mailSenders').value=m.senders.join(', ');q('mailEnabled').checked=m.enabled;
        q('mailAddress').textContent=m.address?'Dirección en copia · '+m.address:'Recepción desactivada para este comercio.';
      };
      select.onchange();
      q('mailConfig').onsubmit=e=>{e.preventDefault();save({op:'configure',merchant,senders:q('mailSenders').value,enabled:q('mailEnabled').checked});};
    }
  }catch(e){if(current())box.textContent=e.message;}
}
