/* ReVale employee experience. All financial data and payment decisions come from the API. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = value => '$ ' + Number(value || 0).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2});
  const date = (value, long = false) => value ? new Intl.DateTimeFormat('es-EC', {day:'numeric',month:long?'long':'short',...(long?{year:'numeric'}:{}),timeZone:'America/Guayaquil'}).format(new Date(value)) : '—';
  const time = value => value ? new Intl.DateTimeFormat('es-EC', {hour:'2-digit',minute:'2-digit',timeZone:'America/Guayaquil'}).format(new Date(value)) : '';
  const searchText = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase();
  const safeImage = value => { try {const u=new URL(value);return u.protocol==='https:'?esc(u.href):'';}catch{return '';}};
  const paths = {
    home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
    fork:'<path d="M5 3v7m3-7v7m3-7v7M5 7h6M8 10v11M19 3c-3 3-4 6-4 9h4m0-9v18"/>',
    qr:'<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><path d="M15 15h3v3h3v3h-6v-3m6-6v3M12 3v3M3 12h5m4-3v3h3"/>',
    history:'<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6m3-3v5l3 2"/>',
    user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>',
    arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
    chevron:'<path d="m9 5 7 7-7 7"/>',
    back:'<path d="M19 12H5m5-5-5 5 5 5"/>',
    help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4.3 1.7c-.8.5-1.8 1.1-1.8 2.8M12 17h.01"/>',
    eye:'<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12"/><circle cx="12" cy="12" r="3"/>',
    eyeoff:'<path d="m3 3 18 18M10 5a12 12 0 0 1 12 7 18 18 0 0 1-3 4M6 6a18 18 0 0 0-4 6s3 7 10 7a12 12 0 0 0 5-1M10 10a3 3 0 0 0 4 4"/>',
    check:'<path d="m5 12 4 4L19 6"/>',
    shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
    wallet:'<path d="M20 8V5a2 2 0 0 0-2-2H5a3 3 0 0 0 0 6h15v11H5a3 3 0 0 1-3-3V6m18 7h-5v4h5"/>',
    pin:'<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0"/><circle cx="12" cy="10" r="2.5"/>',
    gift:'<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13m0-13H8a3 3 0 1 1 3-3Zm0 0h4a3 3 0 1 0-3-3Z"/>',
    search:'<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
    pizza:'<path d="m3 3 18 7-12 12Zm0 0c7-1 14 2 18 7"/><circle cx="10" cy="9" r="1"/><circle cx="10" cy="15" r="1"/><circle cx="15" cy="11" r="1"/>',
    fish:'<path d="M3 8v8l5-4Zm5 4c3-8 10-8 14 0-4 8-11 8-14 0M15 6l-2-3m2 15-2 3"/><circle cx="18" cy="11" r=".6"/>',
    plus:'<path d="M12 4v16M4 12h16"/>',
    return:'<path d="M4 8h10a6 6 0 0 1 0 12h-3M4 8l5-5M4 8l5 5"/>',
    close:'<path d="m6 6 12 12M6 18 18 6"/>',
    lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
    receipt:'<path d="M5 3v18l3-2 4 2 4-2 3 2V3l-3 2-4-2-4 2ZM9 9h6m-6 4h6m-6 4h3"/>',
    logout:'<path d="M9 4H4v16h5m6-4 4-4-4-4M8 12h11"/>',
    camera:'<path d="M4 6h4l2-3h4l2 3h4v15H4Z"/><circle cx="12" cy="13" r="4"/>',
    download:'<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
    refresh:'<path d="M20 8a9 9 0 0 0-16 0m16-5v5h-5M4 16a9 9 0 0 0 16 0M4 21v-5h5"/>',
    mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 6 9 7 9-7"/>',
    info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>'
  };
  const icon = (name, cls='') => `<svg class="icon ${cls}" aria-hidden="true" viewBox="0 0 24 24">${paths[name]||paths.info}</svg>`;
  const brand = (green=false) => `<div class="brand"><img src="/empleados/revale-logo${green?'-green':''}.webp" alt="ReVale"><span>Tus beneficios,<br>contigo.</span></div>`;
  const params = new URLSearchParams(location.search);
  const state = {data:null,view:'home',hideBalance:false,filter:'all',merchantSearch:'',activitySearch:'',charge:null,chargeError:'',busy:false,paying:false,camera:null,cameraFrame:0,scanRun:0,lastRefresh:0};
  let toastTimer, paymentTimer;
  const navs = [['home','home','Inicio'],['merchants','fork','Restaurantes'],['pay','qr','Pagar'],['activity','history','Movimientos'],['profile','user','Mi cuenta']];

  async function api(url, options={}) {
    const response = await fetch(url, {credentials:'same-origin',cache:'no-store',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}});
    const data = await response.json().catch(()=>({}));
    if (!response.ok) {const error=new Error(data.error||'No pudimos conectar. Intenta nuevamente.');error.status=response.status;error.code=data.code;throw error;}
    return data;
  }
  function toast(text) {clearTimeout(toastTimer);$('toast').textContent=text;$('toast').classList.add('show');toastTimer=setTimeout(()=>$('toast').classList.remove('show'),4200);}
  function empty(text, ico='receipt') {return `<div class="empty">${icon(ico)}${esc(text)}</div>`;}
  function initials(){const p=state.data.profile;return (p.firstName?.[0]||'')+(p.lastName?.[0]||'');}
  function heading(title,subtitle='') {return `<div class="page-head"><h1>${esc(title)}</h1>${subtitle?`<p>${esc(subtitle)}</p>`:''}</div>`;}
  function detail(label,value){return `<div class="detail-row"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;}
  function notifyError(error, target='view-error') {
    if(error.status===401){stopCamera();state.data=null;renderLogin('Tu sesión terminó. Ingresa de nuevo para continuar.');return;}
    if($(target)) {$(target).textContent=error.message;$(target).classList.remove('hidden');}else toast(error.message);
  }

  function renderLogin(message='') {
    clearInterval(paymentTimer);
    if ($('sheet').open) closeSheet();
    $('sheet').replaceChildren();
    const demo = params.get('demo')==='andrea';
    $('app').innerHTML=`
      <div class="login-shell">
        <section class="login-story" aria-labelledby="login-title">
          <div class="login-topbar">
            <img class="login-logo" src="/empleados/revale-logo-green.webp" alt="ReVale">
            <span class="login-product"><i></i> Mi ReVale</span>
          </div>
          <div class="login-intro">
            <span class="login-eyebrow">UN BENEFICIO QUE SE DISFRUTA</span>
            <h1 id="login-title">Tu día,<br><span>con más sabor.</span></h1>
            <p>Tu empresa pone el beneficio.<br>Tú eliges dónde disfrutarlo.</p>
          </div>
          <div class="login-scene" aria-hidden="true">
            <span class="login-orbit"></span>
            <span class="login-food">${icon('pizza')}</span>
            <div class="login-pass">
              <div class="login-pass-top"><span>Mi ReVale</span>${icon('gift')}</div>
              <strong>Un buen momento.<br>Y es para ti.</strong>
              <div class="login-pass-bottom"><span>ELIGE. ESCANEA. DISFRUTA.</span>${icon('qr')}</div>
            </div>
            <span class="login-sticker">Buen<br>provecho <span>✳</span></span>
          </div>
          <div class="login-story-foot"><span>${icon('fork')} Tu próxima mesa te espera.</span><span class="login-spark" aria-hidden="true">✳</span></div>
        </section>
        <main class="login-panel" id="main">
          <div class="login-panel-inner">
            <span class="login-welcome">TU BENEFICIO, CONTIGO</span>
            <h2>Qué bueno verte.</h2>
            <p class="login-description">Ingresa y haz que hoy sepa mejor.</p>
            <form id="login-form">
              <div class="login-field"><label for="email">Correo electrónico</label><div class="login-input">${icon('mail')}<input id="email" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="tu@empresa.com" aria-describedby="login-error" value="${demo?'andrea.demo@revale.app':''}"></div></div>
              <div class="login-field"><label for="password">Contraseña</label><div class="login-input">${icon('lock')}<input id="password" type="password" autocomplete="current-password" required placeholder="Tu contraseña" aria-describedby="login-error"><button class="login-password" type="button" data-action="toggle-password" aria-label="Mostrar contraseña">${icon('eye')}</button></div></div>
              <div id="login-error" role="alert" class="error ${message?'':'hidden'}">${esc(message)}</div>
              <button class="btn full login-submit" id="login-submit" type="submit">Entrar a mi ReVale ${icon('arrow')}</button>
            </form>
            <div class="login-trust">${icon('shield')} Acceso personal a tus beneficios</div>
            <button class="login-help" data-action="help">¿Necesitas una mano? ${icon('arrow')}</button>
            ${demo?`<div class="demo-access"><span class="pill demo">Cuenta de demostración</span><p>Conoce Mi ReVale con la cuenta de Andrea Martínez.</p><button class="btn light full" data-action="demo-login">Entrar como Andrea ${icon('arrow')}</button></div>`:''}
            <div class="login-signoff">Un beneficio de tu empresa.<br><b>Un momento para ti.</b></div>
          </div>
        </main>
      </div>`;
    $('login-form').addEventListener('submit',e=>{e.preventDefault();login($('email').value,$('password').value);});
  }
  async function login(email,password) {
    if(state.busy)return;state.busy=true;
    const button=$('login-submit');button.disabled=true;button.setAttribute('aria-busy','true');button.textContent='Ingresando…';$('login-error').classList.add('hidden');
    document.querySelector('[data-action="demo-login"]')?.setAttribute('disabled','');
    try{await api('/api/employee-auth?action=login',{method:'POST',body:JSON.stringify({email,password})});await loadDashboard();await openInitialView();}
    catch(error){if($('login-error')){$('login-error').textContent=error.message;$('login-error').classList.remove('hidden');}if($('login-submit')){$('login-submit').disabled=false;$('login-submit').removeAttribute('aria-busy');$('login-submit').innerHTML='Entrar a mi ReVale '+icon('arrow');}document.querySelector('[data-action="demo-login"]')?.removeAttribute('disabled');}
    finally{state.busy=false;}
  }
  async function loadDashboard(){state.data=await api('/api/employee?action=dashboard');state.lastRefresh=Date.now();}
  async function openInitialView(){if(params.get('tx')){state.view='pay';render();await loadCharge(params.get('tx'),params.get('token')||'');}else{state.view=navs.some(n=>n[0]===location.hash.slice(1))?location.hash.slice(1):'home';render();}}
  function render(){
    if(!state.data)return;
    const p=state.data.profile, active=state.view;
    $('app').innerHTML=`<div class="layout"><aside class="sidebar">${brand()}<nav class="side-nav" aria-label="Navegación principal">${navs.map(([v,i,n])=>`<button class="nav-link ${active===v?'active':''}" data-nav="${v}" ${active===v?'aria-current="page"':''}>${icon(i)}${n}</button>`).join('')}</nav><div class="side-bottom"><button class="text-btn" data-action="help">${icon('help')} Estamos para ayudarte</button><div class="side-note">Un beneficio de tu empresa.<br>Un momento para ti.</div><button class="side-user" style="margin-top:25px" data-nav="profile"><span class="avatar">${esc(initials())}</span><span><b>${esc(p.firstName)} ${esc(p.lastName)}</b><small>Mi cuenta${p.demo?' · Demo':''}</small></span></button></div></aside><div class="workspace"><header class="topbar"><div class="top-title">Mi ReVale <span style="margin:0 10px;color:#c8ccc4">/</span> ${esc(navs.find(n=>n[0]===active)?.[2]||'Inicio')}</div><div class="mobile-brand">${brand()}</div><div class="top-right">${p.demo?'<span class="pill demo">Cuenta demo</span>':''}<button class="round" data-action="help" aria-label="Ayuda">${icon('help')}</button><button class="round avatar" data-nav="profile" aria-label="Mi cuenta">${esc(initials())}</button></div></header><main id="main">${view()}</main></div><nav class="bottom-nav" aria-label="Navegación móvil">${navs.map(([v,i,n])=>`<button class="${active===v?'active ':''}${v==='pay'?'pay-nav':''}" data-nav="${v}" ${active===v?'aria-current="page"':''}>${v==='pay'?`<span>${icon(i)}</span>`:icon(i)}${n}</button>`).join('')}</nav></div>`;
    bindView();
  }
  function view(){switch(state.view){case'merchants':return merchantsView();case'activity':return activityView();case'profile':return profileView();case'pay':return payView();default:return homeView();}}
  function homeView(){
    const {profile:p,benefit:b,summary:s,merchants,activity:a}=state.data;
    return `<div class="page-head"><div class="salute">Hola, ${esc(p.firstName)} <span aria-hidden="true">✳</span></div><h1>Hoy también es para ti.</h1><p>Tu próximo buen momento empieza aquí.</p></div><div class="home-grid"><div class="home-left"><section class="card balance-card" aria-label="Saldo disponible"><div class="row between"><span class="balance-caption">${b?'Disponible para disfrutar':'Tu beneficio'}</span><button class="round" data-action="balance" aria-label="${state.hideBalance?'Mostrar':'Ocultar'} saldo" aria-pressed="${state.hideBalance}">${icon(state.hideBalance?'eyeoff':'eye')}</button></div><div><div class="money balance-amount" id="balance-amount">${state.hideBalance?'••••••':b?`<span class="symbol">$</span>${money(b.balance).slice(2)}`:'—'}</div><div class="balance-sub">${b?esc(b.name)+' · '+esc(String(b.currency||'USD').trim()):'No tienes un beneficio activo'}</div></div><div class="card-foot"><b>${esc(b?.employer_name||'ReVale')}</b><span class="pill">${b?'<i></i> Activo':'Sin asignación'}</span></div></section>${state.data.demoCredits?`<section class="card demo-bonus" aria-label="Bonos de prueba"><div class="row between"><b>Saldo de prueba</b><strong>${state.hideBalance?'••••••':money(state.data.demoCredits.total)}</strong></div><p>Último bono · ${esc(state.data.demoCredits.reference)} · ${state.hideBalance?'••••••':'+'+money(state.data.demoCredits.amount)}</p><small>Simulación de tu empresa. Este saldo no se puede usar para compras.</small></section>`:''}<div class="quick-actions"><button class="quick-action" data-nav="pay"><span class="icon-wrap">${icon('qr')}</span>Pagar con QR</button><button class="quick-action" data-action="benefit"><span class="icon-wrap">${icon('gift')}</span>Mi beneficio</button></div>${!b?'<div class="notice warning" style="margin-top:16px">Solicita a tu empresa que revise la asignación de tu beneficio.</div>':''}<section class="merchants-section"><div class="section-title"><h2>¿Dónde comemos?</h2><button class="text-btn" data-nav="merchants">Ver todos ${icon('arrow')}</button></div><div class="merchants-grid">${merchants.slice(0,2).map(merchantCard).join('')||empty('Aún no hay restaurantes habilitados para tu beneficio.','fork')}</div><p class="label" style="margin-top:12px">Restaurantes habilitados para ti.</p></section></div><div class="stack home-right"><section class="card summary"><div class="row between"><h3>Tu ${esc(s.month)} en ReVale</h3>${icon('wallet')}</div><div class="money summary-value">${money(Math.max(0,s.spent-s.returned))}</div><p class="label" style="margin-top:4px">Consumos netos de devoluciones este mes</p><div class="summary-line"><span>${Number(s.purchases)} ${Number(s.purchases)===1?'compra realizada':'compras realizadas'}</span><button class="text-btn" data-nav="activity" style="padding:0;font-size:12px">Ver movimientos ${icon('arrow')}</button></div></section><section class="card activity-card"><div class="section-title"><h2>Lo más reciente</h2><button class="text-btn" data-action="refresh" aria-label="Actualizar movimientos">${icon('refresh')}</button></div>${a.items.slice(0,4).map(activityRow).join('')||empty('Tu primer buen momento aparecerá aquí.')}<button class="text-btn" data-nav="activity" style="margin-top:12px">Todos mis movimientos ${icon('arrow')}</button></section><section class="card how-card"><div class="row between"><h3>Tu almuerzo, así de fácil.</h3>${icon('qr')}</div><p>Pide el QR de ReVale en caja, revisa el monto y confirma desde tu celular.</p><div class="steps"><span><b>1</b> Escanea</span>${icon('chevron')}<span><b>2</b> Confirma</span>${icon('chevron')}<span><b>3</b> Disfruta</span></div></section></div></div>`;
  }
  function merchantCard(m){
    const bogo=/bog[oö]/i.test(m.name),pizza=/hornero|pizza|bog[oö]/i.test(m.name),sea=/cebich|cevich/i.test(m.name),img=safeImage(m.logoUrl);
    return `<button class="merchant-card" data-merchant="${esc(m.id)}" aria-label="Ver sucursales de ${esc(m.name)}"><div class="merchant-art ${bogo?'bogo':sea?'sea':pizza?'':'generic'}">${icon(pizza?'pizza':sea?'fish':'fork')}${img?`<img class="merchant-mark" src="${img}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}</div><div class="merchant-content"><div class="row between"><h3>${esc(m.name)}</h3>${icon('chevron')}</div><p>${m.locations.length} ${m.locations.length===1?'sucursal disponible':'sucursales disponibles'}</p><div class="merchant-meta"><span>${icon('check')} Acepta tu beneficio</span><span>QR ${icon('qr')}</span></div></div></button>`;
  }
  function merchantsView(){return heading('Tu próxima mesa.','Descubre dónde disfrutar tu beneficio ReVale.')+`<label class="search" style="margin-bottom:22px">${icon('search')}<input id="merchant-search" type="search" aria-label="Buscar restaurante o sucursal" placeholder="Restaurante o sucursal" value="${esc(state.merchantSearch)}"></label><div id="merchant-results" class="merchants-grid all-merchants">${merchantResults()}</div><div class="notice" style="margin-top:25px">${icon('info')}<span>Indica en caja que pagarás con ReVale y pide que generen tu QR. La disponibilidad depende de las reglas de tu empresa.</span></div>`;}
  function merchantResults(){const q=searchText(state.merchantSearch);return state.data.merchants.filter(m=>searchText(m.name+' '+m.locations.map(l=>l.name).join(' ')).includes(q)).map(merchantCard).join('')||empty('No encontramos restaurantes con esa búsqueda.','search');}
  function entryTitle(item){return item.entry_type==='reversal'?'Devolución · '+(item.merchant_name||'ReVale'):Number(item.amount)>0?'Beneficio recibido':item.merchant_name||item.description||'Movimiento ReVale';}
  function entryKind(item){return item.entry_type==='reversal'?'reversal':Number(item.amount)>0?'credit':'debit';}
  function activityRow(item){const kind=entryKind(item);return `<button class="activity-row" data-entry="${esc(item.id)}"><span class="activity-icon ${kind}">${icon(kind==='reversal'?'return':kind==='credit'?'plus':'fork')}</span><span class="activity-copy"><span class="activity-name">${esc(entryTitle(item))}</span><span class="activity-desc">${esc(item.location_name|| (kind==='credit'?'Asignación de tu empresa':'Mi ReVale'))}</span></span><span class="money activity-amount ${Number(item.amount)>0?'positive':''}">${Number(item.amount)>0?'+':'−'}${money(Math.abs(item.amount))}<small>${esc(date(item.created_at))}</small></span></button>`;}
  function activityView(){return heading('Cada momento cuenta.','Tus consumos, asignaciones y devoluciones, en un solo lugar.')+`<div class="chips" role="group" aria-label="Filtrar movimientos">${[['all','Todos'],['debit','Consumos'],['credit','Recargas'],['reversal','Devoluciones']].map(([k,n])=>`<button class="chip ${state.filter===k?'active':''}" data-filter="${k}" aria-pressed="${state.filter===k}">${n}</button>`).join('')}</div><label class="search" style="margin-bottom:20px">${icon('search')}<input type="search" id="activity-search" aria-label="Buscar en movimientos cargados" placeholder="Buscar restaurante o movimiento" value="${esc(state.activitySearch)}"></label><div class="card" id="activity-results">${activityResults()}</div>${state.data.activity.hasMore?'<button class="btn light full" style="margin-top:18px" data-action="load-more" id="load-more">Cargar más movimientos</button>':''}<div class="row between" style="margin-top:15px"><span class="label">${state.data.activity.items.length} movimientos cargados · Hora de Ecuador</span><button class="text-btn" data-action="refresh" aria-label="Actualizar">${icon('refresh')}</button></div>`;}
  function activityResults(){const q=searchText(state.activitySearch);return state.data.activity.items.filter(i=>(state.filter==='all'||entryKind(i)===state.filter)&&searchText(entryTitle(i)+' '+(i.transaction_id||'')+' '+(i.location_name||'')).includes(q)).map(activityRow).join('')||empty('No hay movimientos para este filtro.');}
  function profileView(){const {profile:p,benefit:b}=state.data;return heading('Tu ReVale, a tu manera.')+`<div class="two-cols"><section class="card"><div class="profile-head"><span class="avatar">${esc(initials())}</span><div><h2>${esc(p.firstName)} ${esc(p.lastName)}</h2><p>${esc(p.email)}</p></div></div>${p.demo?'<span class="pill demo">Usuario de demostración</span>':''}<div class="detail-list">${detail('Empresa',b?.employer_name||'Sin beneficio activo')}${detail('Identificación',p.identification)}${detail('Beneficio',b?.name||'Sin asignación')}${detail('Cuenta',b?'•••• '+b.cardLast4:'—')}</div><div class="notice">${icon('receipt')}<span>Al pagar, tus datos se comparten con el restaurante para emitir la factura a tu nombre.</span></div></section><section class="card"><button class="settings-row" data-action="billing">${icon('receipt')} Datos de facturación ${icon('chevron','chevron')}</button><button class="settings-row" data-action="benefit">${icon('gift')} Detalles de mi beneficio ${icon('chevron','chevron')}</button><button class="settings-row" data-action="help">${icon('help')} Ayuda y preguntas frecuentes ${icon('chevron','chevron')}</button><button class="settings-row" data-action="install">${icon('download')} Añadir a mi pantalla de inicio ${icon('chevron','chevron')}</button><button class="settings-row" data-action="privacy">${icon('shield')} Mi información ${icon('chevron','chevron')}</button><button class="settings-row" data-action="logout" style="color:#9a4d45">${icon('logout')} Cerrar sesión ${icon('chevron','chevron')}</button><p class="label" style="margin-top:25px">Para actualizar tus datos o revisar una asignación, contacta al administrador de beneficios de tu empresa.</p></section></div>`;}

  function sheet(title,html){stopCamera();const d=$('sheet');d.innerHTML=`<div class="sheet-top"><h2 id="sheet-title">${esc(title)}</h2><button class="round" data-action="close" aria-label="Cerrar">${icon('close')}</button></div>${html}`;if(!d.open)d.showModal();}
  function closeSheet(){$('sheet').close();}
  function showBilling(){
    const billing=state.data.profile.billing;
    const values=billing.recipient;
    const fields=[
      ['fullName','Nombres y apellidos','type="text" autocomplete="name" maxlength="180"',billing.nameLocked],
      ['cedula','Número de cédula','type="text" inputmode="numeric" pattern="[0-9]{10}" minlength="10" maxlength="10"',billing.cedulaLocked],
      ['address','Dirección para la factura','type="text" autocomplete="street-address" minlength="3" maxlength="240"'],
      ['email','Correo electrónico','type="email" autocomplete="email" maxlength="254"'],
      ['phone','Número de teléfono','type="tel" autocomplete="tel" minlength="7" maxlength="32"']
    ];
    const readOnly=billing.readOnly;
    sheet('Datos de facturación',`<p class="sheet-copy">${readOnly?'La cuenta de demostración usa datos de ejemplo.':'Al aprobar un pago, el restaurante recibirá estos datos para emitir tu factura.'}</p>
      <form id="billing-form">${fields.map(([key,label,attributes,locked])=>`<label class="field"><span>${label}</span><input class="input" name="${key}" ${attributes} value="${esc(key==='fullName'?billing.suggestedName:values[key])}" ${locked||readOnly?'readonly':'required'}></label>`).join('')}
      ${!readOnly&&(billing.nameLocked||billing.cedulaLocked)?'<p class="sheet-copy">Para corregir los datos de identidad registrados por tu empresa, contacta a tu administrador.</p>':''}
      <div id="billing-error" class="error hidden" role="alert"></div>
      ${readOnly?'<button type="button" class="btn full" data-action="close">Cerrar</button>':'<button type="submit" class="btn full">Guardar datos</button>'}</form>`);
    if(!readOnly) $('billing-form').addEventListener('submit',saveBilling);
  }
  async function saveBilling(event){
    event.preventDefault();
    const form=event.currentTarget, button=form.querySelector('[type=submit]');
    if(button.disabled)return;
    button.disabled=true;
    button.textContent='Guardando…';
    try{
      const body=JSON.stringify(Object.fromEntries(new FormData(form)));
      const result=await api('/api/employee?action=billing-profile',{method:'POST',body});
      if(!state.data || !form.isConnected)return;
      state.data.profile.billing=result.billing;
      closeSheet();
      render();
      toast('Tus datos de facturación están guardados.');
    }catch(error){if(form.isConnected)notifyError(error,'billing-error');}
    finally{button.disabled=false;button.textContent='Guardar datos';}
  }
  function showMerchant(id){const m=state.data.merchants.find(x=>x.id===id);if(!m)return;sheet(m.name,`<p class="sheet-copy">Estas sucursales están habilitadas para tu beneficio.</p><div style="margin:15px 0 23px">${m.locations.map(l=>`<div class="branch-row">${icon('pin')}<div><b>${esc(l.name)}</b><small>Paga con QR de ReVale en caja</small></div></div>`).join('')}</div><button class="btn full" data-nav="pay">${icon('qr')} Ya estoy en caja</button>`);}
  function showBenefit(){const b=state.data?.benefit;if(!b){sheet('Mi beneficio',empty('Tu empresa aún no tiene un beneficio activo para ti.','gift'));return;}const frequency={monthly:'Mensual',weekly:'Semanal',biweekly:'Quincenal',one_time:'Una vez',custom:'Según tu empresa'};const rollover={no_rollover:'Sin acumulación al siguiente período',full_rollover:'Acumula al siguiente período',capped_rollover:'Acumula con un límite'};sheet('Tu beneficio, claro.',`<span class="pill"><i></i> ${esc(b.name)}</span><div class="detail-list">${detail('Saldo disponible',money(b.balance))}${detail('Empresa',b.employer_name)}${detail('Asignación configurada',b.allocation_amount!=null?money(b.allocation_amount):'Según tu empresa')}${detail('Frecuencia',frequency[b.allocation_frequency]||'Según tu empresa')}${detail('Acumulación',rollover[b.rollover_policy]||'Consulta con tu empresa')}${detail('Vigencia del programa',b.valid_until?date(b.valid_until+'T12:00:00Z',true):'Sin fecha final configurada')}${b.endsOn?detail('Tu participación termina',date(b.endsOn,true)):''}${state.data.rules.filter(r=>Number.isFinite(r.amount)).map(r=>detail(r.type==='daily_limit'?'Límite diario':'Máximo por compra',money(r.amount))).join('')}</div><div class="notice">${icon('info')}<span>La asignación configurada no es una recarga confirmada. Tu saldo cambia cuando la empresa acredita el beneficio o realizas un movimiento.</span></div>`);}
  function showReceipt(id){const item=state.data.activity.items.find(x=>x.id===id);if(!item)return;const positive=Number(item.amount)>0;sheet('Detalle del movimiento',`<div class="receipt-amount money">${positive?'+':'−'}${money(Math.abs(item.amount))}</div><div class="receipt-status"><span class="pill">${icon('check')}${item.entry_type==='reversal'?'Devuelto':positive?'Acreditado':'Consumo registrado'}</span></div><div class="detail-list">${detail('Concepto',entryTitle(item))}${item.location_name?detail('Sucursal',item.location_name):''}${detail('Fecha',date(item.created_at,true)+' · '+time(item.created_at))}${item.transaction_id?detail('Transacción',item.transaction_id):''}${detail('Saldo después',money(item.balance_after))}${item.transaction_id?detail('Factura',item.invoice_status==='matched'?'Registrada por el comercio':'Pendiente del comercio'):''}</div>${item.transaction_status==='reversed'&&item.entry_type==='consumption'?'<div class="notice">Este consumo fue devuelto. La devolución aparece como un movimiento separado.</div>':''}<button class="btn light full" data-receipt="${esc(item.id)}">${icon('download')} Descargar comprobante</button><p class="receipt-foot">Este comprobante de ReVale no reemplaza la factura del restaurante.</p>`);}
  function downloadReceipt(id){const i=state.data.activity.items.find(x=>x.id===id);if(!i)return;const p=state.data.profile;const text=['REVALE · COMPROBANTE DE MOVIMIENTO','',p.firstName+' '+p.lastName,entryTitle(i),'Monto: '+money(i.amount),'Sucursal: '+(i.location_name||'—'),'Fecha: '+date(i.created_at,true)+' '+time(i.created_at),'Transacción: '+(i.transaction_id||i.id),'Saldo después: '+money(i.balance_after),'','Este comprobante no reemplaza la factura del restaurante.'].join('\n');const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='ReVale-'+(i.transaction_id||i.id)+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function help(){sheet('Estamos para ayudarte.',`<p class="sheet-copy">Tu beneficio debe ser fácil de usar.</p>${[
    ['¿Cómo pago con ReVale?','Pide el QR de ReVale en caja. Desde Pagar abre tu cámara, escanea, revisa el restaurante y el monto, y confirma. También puedes usar la cámara de tu celular para abrir el enlace del QR.'],
    ['¿Por qué no puedo pagar?','Revisa tu saldo y las reglas de tu beneficio. El QR dura cinco minutos; si expiró, pide uno nuevo en caja. No vuelvas a pagar si ya aparece aprobado: revisa primero tus movimientos.'],
    ['¿Cuándo recibo mi próxima recarga?','Tu empresa gestiona las asignaciones. ReVale muestra el saldo una vez acreditado. Consulta la fecha con tu administrador de beneficios.'],
    ['¿Cómo recibo mi factura?','El restaurante debe emitirla a tu nombre con los datos que aparecen al confirmar el pago. Puedes consultar el estado del registro en el detalle de cada consumo.'],
    ['¿Necesito una devolución?','Solicítala al restaurante e indica el número de transacción. Cuando se apruebe, verás una devolución y el saldo actualizado en tus movimientos.'],
    ['¿No puedes ingresar o tus datos son incorrectos?','Contacta al administrador de beneficios de tu empresa para revisar tu acceso o corregir tu información.']
  ].map(([q,a])=>`<details class="help-details"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}`);}

  function payView(){
    if(state.chargeError)return heading('Vamos a revisarlo.')+`<div class="pay-wrap card"><div class="notice warning">${icon('info')}<span>${esc(state.chargeError)}</span></div><p class="sheet-copy" style="margin:20px 0">No confirmes otro pago si ya recibiste una aprobación. Puedes revisar tus movimientos.</p><button class="btn full" data-action="reset-pay">Escanear otro QR</button><button class="text-btn" data-nav="activity" style="display:flex;margin:15px auto 0">Ver mis movimientos ${icon('arrow')}</button></div>`;
    if(state.charge==='loading')return `<div class="boot" style="min-height:55vh"><span class="spinner"></span><p>Revisando el cobro…</p></div>`;
    if(state.charge?.status==='approved'&&state.charge.balanceAfter!=null)return successView();
    if(state.charge)return confirmView();
    return heading('Escanea. Confirma. Disfruta.','Pide el QR de ReVale en caja.')+`<div class="pay-wrap"><section class="card"><div class="row between"><h3>Pagar con QR</h3><span class="pill">${icon('lock')} Seguro</span></div><div class="scanner"><video id="camera" autoplay muted playsinline></video><div class="scan-frame"></div><p id="camera-label">Abre tu cámara y apunta<br>al QR que te muestra la caja.</p><div class="scan-line hidden" id="scan-line"></div></div><div id="scan-error" role="alert" class="error hidden"></div><button class="btn full" id="start-camera" data-action="start-camera">${icon('camera')} Abrir cámara</button><p class="receipt-foot">Siempre podrás revisar el monto antes de confirmar.</p><details class="scan-options"><summary>¿Ya tienes el enlace del cobro?</summary><p>Pega el enlace que contiene el QR de ReVale.</p><form id="link-form"><label class="field"><span>Enlace de ReVale</span><input class="input" type="url" id="payment-link" required placeholder="https://mi.revale.app/…"></label><button class="btn light full">Revisar cobro ${icon('arrow')}</button></form></details></section><div class="notice" style="margin-top:18px">${icon('info')}<span>También puedes escanear el QR con la cámara de tu celular. Se abrirá ReVale para que confirmes tu pago.</span></div></div>`;
  }
  function confirmView(){
    const c=state.charge,b=state.data.benefit,remaining=Number(c.currentBalance??b?.balance??0)-Number(c.amount),expired=c.status==='expired'||c.expiresAt<=Date.now();
    const canPay=b&&c.status==='pending'&&!expired&&remaining>=0;
    const billing=state.data.profile.billing;
    const needsBilling=canPay && !billing.complete;
    return heading('Revisa tu pago.')+`<div class="pay-wrap"><section class="card pay-card"><div class="pay-merchant-icon">${icon('fork','large')}</div><h2>${esc(c.merchant?.name)}</h2><p class="location">${esc(c.merchant?.locationName)}</p><div class="pay-caption">Vas a pagar</div><div class="money pay-total">${money(c.amount)}</div><div class="detail-list">${detail('Tu beneficio',b?.name||'Sin beneficio activo')}${detail('Saldo disponible',money(c.currentBalance??b?.balance))}${remaining>=0?detail('Saldo después del pago',money(remaining)):''}${detail('Transacción',c.tx)}${detail('Factura a nombre de',billing.recipient.fullName||'Completa tus nombres y apellidos')}</div>${!canPay?`<div class="notice warning">${icon('info')}<span>${!b?'No tienes un beneficio activo.':expired?'Este QR expiró. Pide uno nuevo en caja.':c.status!=='pending'?'Este cobro ya no está disponible.':`Te faltan ${money(-remaining)} de saldo. Pide al restaurante que revise el monto del cobro.`}</span></div>`:''}<div id="view-error" role="alert" class="error hidden"></div><button class="btn full" id="confirm-payment" data-action="${needsBilling?'billing':'confirm-payment'}" ${canPay?'':'disabled'}>${needsBilling?'Completar datos para facturar':icon('lock')+' Confirmar pago · '+money(c.amount)}</button><p class="timer" id="pay-timer">${canPay?'Calculando vigencia…':'No se realizará un cargo desde esta pantalla.'}</p><button class="text-btn" data-action="reset-pay">Volver sin pagar</button></section><p class="receipt-foot">Solo se descuenta saldo cuando confirmas el pago.</p></div>`;
  }
  function successView(){const c=state.charge;return `<div class="pay-wrap" style="padding-top:18px"><section class="card pay-card"><div class="success-ring">${icon('check')}</div><h1 class="success-title">¡Listo, a disfrutar!</h1><p class="sheet-copy" style="margin-top:12px">Tu pago en ${esc(c.merchant?.name)} fue aprobado.</p><div class="money pay-total">${money(c.amount)}</div><div class="success-balance"><p class="label">Tu saldo después del pago</p><div class="money">${money(c.balanceAfter)}</div></div><div class="detail-list">${detail('Restaurante',c.merchant?.name)}${detail('Sucursal',c.merchant?.locationName)}${detail('Transacción',c.tx)}${detail('Estado','Aprobado')}</div><div class="notice">${icon('receipt')}<span>El restaurante ya puede ver tu confirmación. Recuerda solicitar tu factura a nombre de ${esc(state.data.profile.firstName)}.</span></div><button class="btn full" data-action="payment-done">Volver a mi inicio ${icon('arrow')}</button><button class="text-btn" data-nav="activity" style="margin-top:12px">Ver mis movimientos</button></section></div>`;}
  async function loadCharge(tx,token){
    stopCamera();clearInterval(paymentTimer);state.charge='loading';state.chargeError='';state.view='pay';render();
    try {if(!tx||!token)throw new Error('El enlace del cobro está incompleto. Pide un nuevo QR en caja.');
      const c=await api('/api/revale-demo?action=get&tx='+encodeURIComponent(tx)+'&token='+encodeURIComponent(token));
      if(c.status==='approved'&&c.balanceAfter==null)throw new Error('Este QR ya fue utilizado por otra persona. Pide un nuevo cobro en caja.');
      if(!Number.isFinite(Number(c.amount))||Number(c.amount)<=0)throw new Error('El monto del cobro no es válido.');
      state.charge={...c,token};render();
    }catch(e){state.charge=null;state.chargeError=e.message;render();}
  }
  function tickPayment(){clearInterval(paymentTimer);const tick=()=>{const c=state.charge;if(!c||c.status!=='pending'||!$('pay-timer'))return;const left=Math.max(0,Math.ceil((c.expiresAt-Date.now())/1000));$('pay-timer').textContent=left?`Este QR vence en ${Math.floor(left/60)}:${String(left%60).padStart(2,'0')}`:'El QR expiró. Pide uno nuevo en caja.';if(!left){$('confirm-payment').disabled=true;clearInterval(paymentTimer);}};tick();if(state.charge?.status==='pending')paymentTimer=setInterval(tick,1000);}
  async function confirmPayment(){
    if(state.paying||!state.charge||state.charge.status!=='pending')return;
    state.paying=true;const c=state.charge;const button=$('confirm-payment');button.disabled=true;button.textContent='Confirmando tu pago…';
    try{const result=await api('/api/revale-demo?action=confirm',{method:'POST',body:JSON.stringify({tx:c.tx,token:c.token})});state.charge={...c,...result};try{await loadDashboard();}catch{}render();}
    catch(e){
      if(e.code==='BILLING_PROFILE_INCOMPLETE'){
        try{await loadDashboard();render();showBilling();}catch(error){notifyError(error);}
        return;
      }
      // A dropped response can follow a successful debit. Resolve server status before offering a retry.
      if(!e.status||e.status>=500){try{const resolved=await api('/api/revale-demo?action=get&tx='+encodeURIComponent(c.tx)+'&token='+encodeURIComponent(c.token));if(resolved.status==='approved'&&resolved.balanceAfter!=null){state.charge={...c,...resolved};try{await loadDashboard();}catch{}render();return;}}catch{}}
      notifyError(e);if($('confirm-payment')){$('confirm-payment').disabled=c.expiresAt<=Date.now();$('confirm-payment').innerHTML=icon('lock')+' Confirmar pago · '+money(c.amount);}
    }finally{state.paying=false;}
  }
  function resetPayment(){state.charge=null;state.chargeError='';params.delete('tx');params.delete('token');const u=new URL(location.href);u.searchParams.delete('tx');u.searchParams.delete('token');u.hash='pay';history.replaceState({},'',u);navigate('pay');}
  function parsePaymentLink(value){
    let u;try{u=new URL(value.trim());}catch{throw new Error('No es un enlace válido de ReVale.');}
    const hosts=['mi.revale.app','app.revale.app','comercios.revale.app','revale-empleador-demo.vercel.app',location.hostname];
    if(u.protocol!=='https:'||!hosts.includes(u.hostname)||!['/','/comercios','/comercios/','/empleados','/empleados/','/pagar','/pagar/'].includes(u.pathname))throw new Error('Escanea un QR de pago de ReVale.');
    const tx=u.searchParams.get('tx'),token=u.searchParams.get('token');
    if(!/^RV-[A-Z0-9]+$/.test(tx||'')||!token||token.length>300)throw new Error('El enlace está incompleto. Pide un nuevo QR de ReVale en caja.');
    return {tx,token};
  }
  async function useLink(value){try{const {tx,token}=parsePaymentLink(value);const u=new URL(location.href);u.searchParams.set('tx',tx);u.searchParams.set('token',token);u.hash='pay';history.replaceState({},'',u);params.set('tx',tx);params.set('token',token);await loadCharge(tx,token);}catch(e){notifyError(e,'scan-error');}}
  function stopCamera(){state.scanRun++;if(state.camera){state.camera.getTracks().forEach(t=>t.stop());state.camera=null;}cancelAnimationFrame(state.cameraFrame);}
  async function startCamera(){
    if(state.camera)return;
    if(!navigator.mediaDevices?.getUserMedia){notifyError(new Error('Este navegador no permite abrir la cámara. Escanea con la cámara de tu celular o pega el enlace del cobro.'),'scan-error');return;}
    const run=++state.scanRun;const button=$('start-camera');button.disabled=true;button.textContent='Abriendo cámara…';
    try{const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280}},audio:false});
      if(run!==state.scanRun||!$('camera')){stream.getTracks().forEach(t=>t.stop());return;}state.camera=stream;const video=$('camera');video.srcObject=stream;await video.play();$('camera-label').classList.add('hidden');$('scan-line').classList.remove('hidden');$('scan-error').classList.add('hidden');button.textContent='Cámara activa · apunta al QR';
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});let last=0;
      const scan=now=>{if(run!==state.scanRun)return;if(now-last>180&&video.readyState>=2){last=now;canvas.width=640;canvas.height=Math.round(640*video.videoHeight/video.videoWidth);ctx.drawImage(video,0,0,canvas.width,canvas.height);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);const code=window.jsQR?.(pixels.data,canvas.width,canvas.height,{inversionAttempts:'dontInvert'});if(code){try{parsePaymentLink(code.data);stopCamera();useLink(code.data);return;}catch(e){$('scan-error').textContent=e.message;$('scan-error').classList.remove('hidden');}}}state.cameraFrame=requestAnimationFrame(scan);};state.cameraFrame=requestAnimationFrame(scan);
    }catch(e){stopCamera();if($('start-camera')){$('start-camera').disabled=false;$('start-camera').innerHTML=icon('camera')+' Volver a abrir cámara';}notifyError(new Error(e.name==='NotAllowedError'?'No se habilitó la cámara. Permite el acceso desde tu navegador o usa la cámara de tu celular.':'No encontramos una cámara disponible. Puedes pegar el enlace del cobro.'),'scan-error');}
  }
  function bindView(){
    $('merchant-search')?.addEventListener('input',e=>{state.merchantSearch=e.target.value;$('merchant-results').innerHTML=merchantResults();});
    $('activity-search')?.addEventListener('input',e=>{state.activitySearch=e.target.value;$('activity-results').innerHTML=activityResults();});
    $('link-form')?.addEventListener('submit',e=>{e.preventDefault();useLink($('payment-link').value);});
    tickPayment();
  }
  function navigate(view){if(state.paying){toast('Espera un momento mientras confirmamos el pago.');return;}stopCamera();clearInterval(paymentTimer);if($('sheet').open)closeSheet();state.view=view;history.replaceState({},'','#'+view);render();window.scrollTo({top:0,behavior:'instant'});}
  async function refresh(){if(state.busy)return;state.busy=true;try{await loadDashboard();render();toast('Tu saldo y movimientos están actualizados.');}catch(e){notifyError(e);}finally{state.busy=false;}}
  async function loadMore(){const b=$('load-more');b.disabled=true;b.textContent='Cargando…';try{const d=await api('/api/employee?action=activity&offset='+state.data.activity.nextOffset);const known=new Set(state.data.activity.items.map(i=>i.id));state.data.activity={...d.activity,items:[...state.data.activity.items,...d.activity.items.filter(i=>!known.has(i.id))]};render();}catch(e){notifyError(e);if($('load-more')){b.disabled=false;b.textContent='Cargar más movimientos';}}}
  async function logout(){if(state.busy)return;state.busy=true;try{await api('/api/employee-auth?action=logout',{method:'POST',body:'{}'});stopCamera();state.data=null;state.charge=null;state.chargeError='';closeSheet();renderLogin();}catch(e){toast('No pudimos cerrar la sesión. Intenta nuevamente.');}finally{state.busy=false;}}
  const actions={
    'demo-login':()=>login('andrea.demo@revale.app','andrea-demo'),
    'toggle-password':()=>{const p=$('password'),b=document.querySelector('[data-action="toggle-password"]');p.type=p.type==='password'?'text':'password';b.innerHTML=icon(p.type==='password'?'eye':'eyeoff');b.setAttribute('aria-label',p.type==='password'?'Mostrar contraseña':'Ocultar contraseña');},
    billing:showBilling,balance:()=>{state.hideBalance=!state.hideBalance;render();},benefit:showBenefit,help,close:closeSheet,refresh,'load-more':loadMore,
    'start-camera':startCamera,'reset-pay':resetPayment,'confirm-payment':confirmPayment,
    'payment-done':()=>{state.charge=null;params.delete('tx');params.delete('token');const u=new URL(location.href);u.searchParams.delete('tx');u.searchParams.delete('token');history.replaceState({},'',u);navigate('home');},
    install:()=>sheet('ReVale, siempre a mano.',`<p class="sheet-copy">Abre esta página en el navegador de tu celular.</p><div class="detail-list">${detail('iPhone · Safari','Compartir → Añadir a pantalla de inicio')}${detail('Android · Chrome','Menú ⋮ → Añadir a pantalla de inicio')}</div><p class="sheet-copy">El acceso abrirá tu portal ReVale. Necesitas conexión a internet para consultar tu saldo y pagar.</p>`),
    privacy:()=>sheet('Tu información en ReVale.',`<div class="notice">${icon('shield')}<span>Tu historial se consulta desde tu sesión personal.</span></div><p class="sheet-copy" style="margin-top:20px">Al confirmar un consumo, el restaurante recibe los datos necesarios para identificar el pago y facturar a tu nombre. Tu empresa administra la asignación y las reglas del beneficio.</p><p class="sheet-copy" style="margin-top:15px">En un dispositivo compartido, cierra tu sesión al terminar. Puedes actualizar tus datos de contacto en Mi cuenta, en Datos de facturación.</p>`),
    logout:()=>sheet('¿Cerrar tu sesión?',`<p class="sheet-copy" style="margin-bottom:24px">Podrás volver a ingresar con tu correo y contraseña.</p><button class="btn full" data-action="confirm-logout">Sí, cerrar sesión</button><button class="btn light full" style="margin-top:10px" data-action="close">Seguir en ReVale</button>`),
    'confirm-logout':logout
  };
  document.addEventListener('load',e=>{if(e.target.matches?.('.merchant-mark')&&e.target.naturalWidth>0)e.target.classList.add('is-ready');},true);
  document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||b.disabled)return;if(b.dataset.nav)return navigate(b.dataset.nav);if(b.dataset.action)return actions[b.dataset.action]?.();if(b.dataset.merchant)return showMerchant(b.dataset.merchant);if(b.dataset.entry)return showReceipt(b.dataset.entry);if(b.dataset.receipt)return downloadReceipt(b.dataset.receipt);if(b.dataset.filter){state.filter=b.dataset.filter;render();}});
  $('sheet').addEventListener('click',e=>{if(e.target===$('sheet')){const r=$('sheet').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeSheet();}});
  $('sheet').addEventListener('close',()=>{if(state.data&&state.view==='pay'&&!state.charge)render();});
  window.addEventListener('pagehide',stopCamera);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){stopCamera();}else if(state.data&&!state.paying){if(state.view==='pay'&&!state.charge)render();else if(Date.now()-state.lastRefresh>60000){if(state.view==='pay'&&state.charge?.status==='pending')loadCharge(state.charge.tx,state.charge.token);else if(state.view!=='pay')loadDashboard().then(render).catch(()=>{});}}});
  (async()=>{try{await loadDashboard();await openInitialView();}catch(e){renderLogin(e.status===401?'':e.message);}})();
})();
