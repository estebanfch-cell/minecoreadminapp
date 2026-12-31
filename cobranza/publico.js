/* b782 MD-55: página pública /cobranza/<token>?accion=fecha|plan. Sin login y sin el portal. */
(function(){
  if(window.MC_COB_PUB)return;window.MC_COB_PUB=1;
  var API='https://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/cobranza-api';
  var m=location.pathname.match(/^\/cobranza\/([^\/]+)\/?$/);
  var _rawTok=m?decodeURIComponent(m[1]):(window.MC_COB_TOKEN||'');
  var TOKEN=_rawTok.trim().replace(/[.,;:!?)\]>'"]+$/,'');
  if(m&&TOKEN&&TOKEN!==_rawTok){try{history.replaceState(null,'','/cobranza/'+encodeURIComponent(TOKEN)+location.search);}catch(e){}}
  var D=null,accion='',prevTimer=0,prevN=0,busy=0,flash='';
  function root(){var e=document.getElementById('mc-cob-pub');if(!e){e=document.createElement('div');e.id='mc-cob-pub';document.body.appendChild(e);}return e;}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function money(n){var x=Number(n);if(!isFinite(x))x=0;var p=(Math.round(x*100)/100).toFixed(2).split('.');p[0]=p[0].replace(/\B(?=(\d{3})+(?!\d))/g,',');return '$'+p.join('.');}
  function fecha(s){var m=String(s||'').slice(0,10).match(/^(\d{4})-(\d{2})-(\d{2})$/);return m?m[3]+'/'+m[2]+'/'+m[1]:(s?esc(s):'—');}
  function qAcc(){var a='';try{a=new URLSearchParams(location.search).get('accion')||'';}catch(e){}return a==='fecha'||a==='plan'?a:'';}
  function setAcc(a,push){accion=a==='fecha'||a==='plan'?a:'';var u=location.pathname+(accion?'?accion='+accion:'');try{if(push)history.pushState(null,'',u);else history.replaceState(null,'',u);}catch(e){}paint();}
  function errDe(j,fallback){if(j&&typeof j.error==='string'&&j.error)return j.error;if(j&&j.error&&typeof j.error!=='object')return String(j.error);return fallback||'No se pudo completar la solicitud.';}
  function post(body){return fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.text().then(function(tx){var j=null;try{j=JSON.parse(tx);}catch(e){}if(j&&typeof j==='object'){j._http=r.status;if(j.ok===false&&!j.error)j.error=tx||('Error '+r.status);return j;}return {ok:false,error:tx||('Error '+r.status),_http:r.status};});},function(){return {ok:false,error:'No se pudo conectar. Revisa tu internet e intenta de nuevo.',_net:true};});}
  function css(){if(document.getElementById('mc-cob-css'))return;var s=document.createElement('style');s.id='mc-cob-css';s.textContent=
    'html,body{background:#0b1219;color:#e8eef5;margin:0}#mc-cob-pub{font:15px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;max-width:720px;margin:0 auto;padding:16px 14px 48px;box-sizing:border-box}'+
    '#mc-cob-pub *{box-sizing:border-box}#mc-cob-pub img.lg{height:36px;width:auto;background:#fff;border-radius:8px;padding:4px 8px;display:block}'+
    '#mc-cob-pub h1{font-size:22px;margin:14px 0 4px;line-height:1.25;overflow-wrap:anywhere}#mc-cob-pub .sub{color:#8fa3b8;font-size:13px}'+
    '#mc-cob-pub .kpis{display:grid;grid-template-columns:1fr;gap:8px;margin:14px 0}#mc-cob-pub .kpi{background:#121c28;border:1px solid #243446;border-radius:12px;padding:10px 12px}'+
    '#mc-cob-pub .kpi span{display:block;color:#8fa3b8;font-size:11px;letter-spacing:.04em;text-transform:uppercase}#mc-cob-pub .kpi b{font-size:20px;font-variant-numeric:tabular-nums}'+
    '#mc-cob-pub .kpi.v b{color:#e05c5c}#mc-cob-pub .kpi.p b{color:#f0c040}'+
    '@media(min-width:560px){#mc-cob-pub .kpis{grid-template-columns:repeat(3,1fr)}}'+
    '#mc-cob-pub .card{background:#121c28;border:1px solid #243446;border-radius:12px;padding:12px;margin:10px 0}'+
    '#mc-cob-pub table{width:100%;border-collapse:collapse;font-size:13px}#mc-cob-pub th{text-align:left;color:#8fa3b8;font-weight:600;font-size:11px;padding:6px 4px;border-bottom:1px solid #26405c}'+
    '#mc-cob-pub td{padding:6px 4px;border-bottom:1px solid #1c2a3a;vertical-align:top}#mc-cob-pub .r{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}'+
    '@media(max-width:700px){#mc-cob-pub table,#mc-cob-pub tbody,#mc-cob-pub tr,#mc-cob-pub td{display:block;width:auto}#mc-cob-pub thead{display:none}#mc-cob-pub tr{padding:8px 0;border-bottom:1px solid #26405c}#mc-cob-pub td{display:flex;justify-content:space-between;gap:10px;border:0;padding:2px 0}#mc-cob-pub td::before{content:attr(data-l);color:#8fa3b8;font-size:11px}}'+
    '#mc-cob-pub .seg{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}#mc-cob-pub button{font:inherit;cursor:pointer}'+
    '#mc-cob-pub .btn{background:#E8FF00;color:#14200c;border:0;border-radius:10px;padding:12px 14px;font-weight:800;width:100%}'+
    '#mc-cob-pub .btn[disabled]{opacity:.55}#mc-cob-pub .sec{background:#1c2a3a;color:#e8eef5;border:1px solid #26405c;border-radius:10px;padding:10px 12px;font-weight:700}'+
    '#mc-cob-pub .sec.on{background:#E8FF00;color:#14200c;border-color:#E8FF00}'+
    '#mc-cob-pub label{display:block;margin:8px 0;color:#8fa3b8;font-size:12px}#mc-cob-pub input,#mc-cob-pub textarea,#mc-cob-pub select{display:block;width:100%;margin-top:4px;background:#0b1219;color:#fff;border:1px solid #2a3d52;border-radius:8px;padding:10px;font:inherit;font-size:16px}'+
    '#mc-cob-pub .err{background:#3a1414;color:#ffb4b4;border:1px solid #e05c5c;border-radius:10px;padding:10px 12px;margin:8px 0;white-space:pre-wrap}'+
    '#mc-cob-pub .ok{background:#12261a;color:#d9ffe4;border:1px solid #3d6b4a;border-radius:10px;padding:10px 12px;margin:8px 0;white-space:pre-wrap}'+
    '#mc-cob-pub .pend{background:#3a2a10;color:#ffd27a;border:1px solid #f0c040;border-radius:10px;padding:10px 12px;margin:8px 0}'+
    '#mc-cob-pub .badge{display:inline-block;font-size:11px;font-weight:800;border-radius:999px;padding:2px 8px}#mc-cob-pub .badge.v{background:#3a1414;color:#ffb4b4}#mc-cob-pub .badge.p{background:#3a3210;color:#f0c040}'+
    '#mc-cob-pub .ft{color:#5d7186;font-size:12px;text-align:center;margin-top:22px}#mc-cob-pub h2{font-size:16px;margin:0 0 8px}';
    document.head.appendChild(s);}
  function badge(est){var v=String(est||'')==='vencida';return '<span class="badge '+(v?'v':'p')+'">'+esc(est||'—')+'</span>';}
  function filas(F){if(!F||!F.length)return '<div class="sub">No hay cuotas pendientes.</div>';
    return '<div style="overflow-x:auto"><table><thead><tr><th>Factura</th><th>Cuota</th><th>Emisión</th><th>Vence</th><th class="r">Total</th><th class="r">Abonos</th><th class="r">Retención</th><th class="r">Saldo</th><th>Estado</th></tr></thead><tbody>'+
      F.map(function(f){return '<tr><td data-l="Factura"><b>'+esc(f.factura||'—')+'</b></td><td data-l="Cuota">'+esc(f.cuota||'—')+'</td><td data-l="Emisión">'+fecha(f.emision)+'</td><td data-l="Vence">'+fecha(f.vence)+'</td><td class="r" data-l="Total">'+money(f.total)+'</td><td class="r" data-l="Abonos">'+money(f.abonos)+'</td><td class="r" data-l="Retención">'+money(f.retencion)+'</td><td class="r" data-l="Saldo"><b>'+money(f.saldo)+'</b></td><td data-l="Estado">'+badge(f.estado)+(f.dias_atraso>0?' <span class="sub">'+esc(f.dias_atraso)+' d</span>':'')+'</td></tr>';}).join('')+
      '</tbody></table></div>';}
  function pendHtml(p){if(!p)return '';var t=p.tipo==='plan'?'plan de pagos':(p.tipo==='fecha'?'fecha de pago':(p.tipo||'solicitud'));
    return '<div class="pend"><b>Solicitud pendiente</b><div>'+esc(t)+(p.fecha_pago?' · pago el '+fecha(p.fecha_pago):'')+(p.cuotas?' · '+esc(p.cuotas)+' cuotas':'')+(p.primera_cuota!=null&&p.primera_cuota!==''?' · primera '+money(p.primera_cuota):'')+(p.enviada?' · enviada':' · por revisar')+'</div><div class="sub" style="margin-top:4px">Si envías otra, reemplaza esta solicitud.</div></div>';}
  function val(id){var e=document.getElementById(id);return e?String(e.value||'').trim():'';}
  function msg(id,cls,t){var e=document.getElementById(id);if(e)e.innerHTML=t?'<div class="'+cls+'">'+esc(t)+'</div>':'';}
  function resumen(r){var z=r&&r.resumen;if(z==null||z==='')return 'Solicitud enviada. La revisaremos y te escribimos.';if(typeof z==='string')return z;try{return Object.keys(z).map(function(k){return k+': '+(z[k]==null?'':z[k]);}).join('\n');}catch(e){return 'Solicitud enviada.';}}
  function formFecha(){var L=D.limites||{};return '<div class="card" id="mc-cob-fecha"><h2>Indicar fecha de pago</h2>'+
    '<label>Fecha de pago<input id="cf-fecha" type="date" min="'+esc(L.fecha_min||'')+'" max="'+esc(L.fecha_max||'')+'" required></label>'+
    '<label>Nombre<input id="cf-nom" type="text" autocomplete="name" required></label>'+
    '<label>Correo<input id="cf-mail" type="email" autocomplete="email" inputmode="email" required></label>'+
    '<label>Nota (opcional)<textarea id="cf-nota" rows="3"></textarea></label>'+
    '<div id="cf-msg"></div><button class="btn" type="button" id="cf-go">Enviar fecha de pago</button></div>';}
  function formPlan(){var L=D.limites||{},a=+L.cuotas_min||1,b=+L.cuotas_max||a,opts='';if(b<a)b=a;for(var i=a;i<=b;i++)opts+='<option value="'+i+'"'+(i===a?' selected':'')+'>'+i+'</option>';
    return '<div class="card" id="mc-cob-plan"><h2>Plan de pagos</h2>'+(L.nota_tasa?'<div class="sub">'+esc(L.nota_tasa)+'</div>':'')+
    '<label>Número de cuotas<select id="cp-n">'+opts+'</select></label>'+
    '<label>Primera cuota (opcional)<input id="cp-p" type="number" inputmode="decimal" min="'+esc(L.primera_min!=null?L.primera_min:'')+'" max="'+esc(L.primera_max!=null?L.primera_max:'')+'" step="0.01" placeholder="Si la dejas vacía, usamos el mínimo"></label>'+
    '<div id="cp-prev" class="sub">Calculando la vista previa…</div>'+
    '<label>Nombre<input id="cp-nom" type="text" autocomplete="name" required></label>'+
    '<label>Correo<input id="cp-mail" type="email" autocomplete="email" inputmode="email" required></label>'+
    '<label>Nota (opcional)<textarea id="cp-nota" rows="3"></textarea></label>'+
    '<div id="cp-msg"></div><button class="btn" type="button" id="cp-go">Enviar plan de pagos</button></div>';}
  function tablaPrev(t){if(!t)return '';var h='<div class="sub" style="margin-top:8px">Cuota '+money(t.cuota)+' · tasa '+esc(t.tasa_anual)+'% anual · total '+money(t.total_a_pagar)+' · interés '+money(t.total_interes)+'</div>';
    h+='<div style="overflow-x:auto;margin-top:6px"><table><thead><tr><th>#</th><th>Fecha</th><th class="r">Cuota</th><th class="r">Interés</th><th class="r">Capital</th><th class="r">Saldo</th></tr></thead><tbody>'+
      (t.filas||[]).map(function(f){return '<tr><td data-l="#">'+esc(f.n)+'</td><td data-l="Fecha">'+fecha(f.fecha)+'</td><td class="r" data-l="Cuota">'+money(f.cuota)+'</td><td class="r" data-l="Interés">'+money(f.interes)+'</td><td class="r" data-l="Capital">'+money(f.capital)+'</td><td class="r" data-l="Saldo">'+money(f.saldo)+'</td></tr>';}).join('')+
      '</tbody></table></div>';return h;}
  function preview(){var n=val('cp-n'),p=val('cp-p'),box=document.getElementById('cp-prev');if(!box||!n)return;var my=++prevN;box.textContent='Calculando la vista previa…';
    var body={op:'token_plan_preview',token:TOKEN,cuotas:+n};if(p!=='')body.primera_cuota=+p;
    post(body).then(function(r){if(my!==prevN)return;if(!r||r.ok===false){box.innerHTML='<div class="err">'+esc(errDe(r))+'</div>';return;}
      var t=r.tabla||{};box.innerHTML=(r.nota?'<div class="sub">'+esc(r.nota)+'</div>':'')+tablaPrev(t);});}
  function programarPrev(){clearTimeout(prevTimer);prevTimer=setTimeout(preview,300);}
  function enviarFecha(){if(busy)return;var fecha=val('cf-fecha'),nombre=val('cf-nom'),email=val('cf-mail');
    busy=1;var b=document.getElementById('cf-go');if(b){b.disabled=true;b.textContent='Enviando…';}
    post({op:'token_fecha',token:TOKEN,fecha:fecha,nombre:nombre,email:email,nota:val('cf-nota')}).then(function(r){busy=0;if(!r||r.ok===false){msg('cf-msg','err',errDe(r));if(b){b.disabled=false;b.textContent='Enviar fecha de pago';}return;}
      flash=resumen(r);cargar();});}
  function enviarPlan(){if(busy)return;var cuotas=+val('cp-n'),nombre=val('cp-nom'),email=val('cp-mail'),p=val('cp-p');
    busy=1;var b=document.getElementById('cp-go');if(b){b.disabled=true;b.textContent='Enviando…';}
    var body={op:'token_plan',token:TOKEN,cuotas:cuotas,nombre:nombre,email:email,nota:val('cp-nota')};if(p!=='')body.primera_cuota=+p;
    post(body).then(function(r){busy=0;if(!r||r.ok===false){msg('cp-msg','err',errDe(r));if(b){b.disabled=false;b.textContent='Enviar plan de pagos';}return;}
      flash=resumen(r);cargar();});}
  function bind(){var a=document.getElementById('go-fecha'),b=document.getElementById('go-plan');
    if(a)a.onclick=function(){setAcc('fecha',1);};if(b)b.onclick=function(){setAcc('plan',1);};
    var gf=document.getElementById('cf-go');if(gf)gf.onclick=enviarFecha;
    var gp=document.getElementById('cp-go');if(gp)gp.onclick=enviarPlan;
    var n=document.getElementById('cp-n'),p=document.getElementById('cp-p');
    if(n)n.onchange=programarPrev;if(p)p.oninput=programarPrev;
    if(accion==='plan')preview();}
  function paint(){css();var e=root();if(!D){e.innerHTML='<div class="sub">Cargando…</div>';return;}
    if(D.ok===false){e.innerHTML='<img class="lg" alt="Minecore" src="/logo-login.png?v=455"><h1>Estado de cuenta</h1><div class="err">'+esc(errDe(D,'Enlace no válido o vencido. Escríbanos a cobranzas@minecore.ec.'))+'</div>'+(D._net?'<button class="sec" type="button" id="mc-cob-retry">Reintentar</button>':'')+'<div class="ft">Minecore S.A.S. · cobranzas@minecore.ec</div>';var rb=document.getElementById('mc-cob-retry');if(rb)rb.onclick=function(){D=null;paint();cargar();};return;}
    var h='<img class="lg" alt="Minecore" src="/logo-login.png?v=455"><h1>'+esc(D.cliente||'Estado de cuenta')+'</h1>';
    h+='<div class="sub">Estado de cuenta'+(D.expira?' · este enlace vence el '+fecha(D.expira):'')+'</div>';
    h+='<div class="kpis"><div class="kpi"><span>Saldo</span><b>'+money(D.saldo)+'</b></div><div class="kpi v"><span>Vencido</span><b>'+money(D.vencido)+'</b></div><div class="kpi p"><span>Por vencer</span><b>'+money(D.por_vencer)+'</b></div></div>';
    if(flash)h+='<div class="ok">'+esc(flash)+'</div>';
    h+=pendHtml(D.pendiente);
    h+='<div class="card"><h2>Facturas</h2>'+filas(D.facturas)+'</div>';
    h+='<div class="seg"><button type="button" class="sec'+(accion==='fecha'?' on':'')+'" id="go-fecha">Indicar fecha de pago</button><button type="button" class="sec'+(accion==='plan'?' on':'')+'" id="go-plan">Plan de pagos</button></div>';
    if(accion==='fecha')h+=formFecha();else if(accion==='plan')h+=formPlan();
    h+='<div class="ft">Minecore S.A.S. · RUC 1793194965001 · Quito, Ecuador · cobranzas@minecore.ec</div>';
    e.innerHTML=h;bind();}
  function cargar(){post({op:'token_get',token:TOKEN}).then(function(r){D=r||{ok:false,error:'Enlace no válido o vencido. Escríbanos a cobranzas@minecore.ec.'};if(D.ok!==false)accion=qAcc();paint();});}
  css();root();if(!TOKEN){D={ok:false,error:'Enlace no válido o vencido. Escríbanos a cobranzas@minecore.ec.'};paint();return;}
  document.title='Minecore · Estado de cuenta';cargar();
  window.addEventListener('popstate',function(){if(!D||D.ok===false)return;accion=qAcc();paint();});
})();
