/* Evidence is private. Only the separate bank reconciliation workflow records cash. */
let transferOffset=0, transferGeneration=0;
async function transferGet(action,params={}){
  const r=await fetch('/api/admin?'+new URLSearchParams({action,...params}),{cache:'no-store',credentials:'same-origin'});
  const data=await r.json();if(!r.ok)throw Error(data.error||'No se pudo consultar el comprobante.');return data;
}
async function loadTransferQueue(offset=0){
  const panel=q('transferQueue'),body=q('transferQueueBody'),generation=++transferGeneration;
  panel.hidden=!['finance','superadmin'].includes(s.principal?.role);
  body.replaceChildren();if(panel.hidden)return;
  try{
    const d=await transferGet('transfer-queue',{offset});if(generation!==transferGeneration)return;
    if(offset&&!d.reports.length)return loadTransferQueue(Math.max(0,offset-25));
    transferOffset=offset;
    for(const r of d.reports){
      const tr=document.createElement('tr');for(const value of [r.employer_name,[r.payment_reference,r.external_reference].filter(Boolean).join(" · ")||r.funding_batch_id,r.transferred_on,r.operation,money(r.amount)]){
        const td=tr.insertCell();td.textContent=value;
      }
      const td=tr.insertCell(),link=document.createElement('a');link.className='btn secondary';link.textContent='Comprobante';link.download='';link.href='/api/admin?'+new URLSearchParams({action:'transfer-proof',id:r.id});td.append(link);
      const button=document.createElement('button');button.className='btn secondary';button.textContent='Revisar';button.onclick=()=>openTransferReview(r);td.append(' ',button);body.append(tr);
    }
    if(!d.reports.length)body.innerHTML='<tr><td colspan="6">Sin transferencias pendientes de verificar.</td></tr>';
    q('transferPrev').hidden=offset===0;q('transferNext').hidden=!d.has_more;
  }catch(e){if(generation!==transferGeneration)return;body.innerHTML='<tr><td colspan="6">No se pudo cargar la bandeja. Usa Actualizar para volver a intentar.</td></tr>';toast(e.message);}
}
async function openTransferReview(report){
  try{
    const d=await transferGet('transfer-candidates',{id:report.id});
    q('modalRoot').innerHTML=`<div class="modal-bg"><div class="modal"><div class="eyebrow">Comprobante del empleador</div><h3>Revisar transferencia</h3>
      <p>${esc(report.employer_name)} · ${money(report.amount)} · ${esc(report.transferred_on)}<br>Operación ${esc(report.operation)} · ${esc(report.funding_batch_id)}</p>
      <p>Contrasta la operación con el estado de cuenta. Si el banco ya confirmó el ingreso, puedes vincularlo aquí. Esta acción no registra dinero ni acredita beneficios.</p>
      <div class="field"><label for="transferReceipt">Ingreso confirmado de la misma recarga y monto</label><select class="input" id="transferReceipt"><option value="">Elige un ingreso verificado</option>${d.receipts.map(r=>`<option value="${esc(r.id)}">${esc(r.bank_reference)} · ${esc(r.bank_posted_on)} · ${money(r.amount)}</option>`).join('')}</select></div>
      ${!d.receipts.length?'<p>Sin ingresos compatibles. Si el depósito ya consta en el banco, regístralo con el flujo habitual de Fondeos. Si aún no consta, puedes dejar el comprobante pendiente.</p>':''}
      <div class="field"><label for="transferReason">Motivo de observación (visible para la empresa)</label><input class="input" id="transferReason" maxlength="300"></div>
      <div class="modal-actions"><button class="btn secondary" id="transferClose">Cerrar</button><button class="btn secondary" id="transferReject">Observar</button><button class="btn primary" id="transferLink" disabled>Vincular ingreso</button></div></div></div>`;
    const select=q('transferReceipt'),link=q('transferLink'),reject=q('transferReject');
    select.onchange=()=>link.disabled=!select.value;q('transferClose').onclick=closeModal;
    async function review(decision){
      const note=q('transferReason').value.trim();if(decision==='reject'&&note.length<4){toast('Escribe el motivo de la observación.');return;}
      link.disabled=reject.disabled=true;
      try{await api('transfer-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:report.id,decision,receipt_id:select.value,note})});
        closeModal();await loadTransferQueue(transferOffset);toast('Revisión guardada.');
      }catch(e){toast(e.message);reject.disabled=false;link.disabled=!select.value;}
    }
    link.onclick=()=>review('link');reject.onclick=()=>review('reject');
  }catch(e){toast(e.message);}
}
