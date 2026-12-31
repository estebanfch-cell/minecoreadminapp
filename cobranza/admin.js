/* b782 MD-55: panel Escalera dentro de Cobranza. Solo admin (rol admin y body.mc-adm). No enciende interruptores solo. */
var MCEsc=(function(){
  var API='https://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/cobranza-api';
  var on=false,tab='config',cfg=null,buz=null,extra=null,sols=[],p10rows=[],foco='',tokBox='',prevHtml='',cfgMsg='',pendMsg='';
  var SWITCHES=[['activo','Escalera activa','Enciende los envíos de la escalera.'],['buzon_activo','Buzón de respuestas','Lee el buzón de cobranzas@.'],['acuse_activo','Acuse de recibo','Pide acuse en los correos.'],['enlaces_listos','Enlaces públicos listos','Incluye el enlace /cobranza. Enciéndelo solo cuando esta página ya está publicada.'],['whatsapp_activo','WhatsApp','Envía por WhatsApp.'],['actas_listas','Actas listas','Etapa 3. Déjalo apagado.']];
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function esAdmin(){try{var p=getProfile()||{};return p.rol==='admin'&&document.body.classList.contains('mc-adm');}catch(e){return false;}}
  function esAviso(x){if(!x)return false;var t=String(x.tipo||''),ref=String(x.ref||'');return t==='cxc_solicitud'||t==='cxc_respuesta'||/^cxcsol:/i.test(ref)||String(x.destino||'')==='vcxc';}
  function idSol(x){var m=String((x&&(x.ref||''))||'').match(/cxcsol:(\d+)/i);return m?m[1]:'';}
  function ocupa(){return on;}
  function api(op,extra){return (typeof MCsbTok==='function'?MCsbTok():Promise.resolve(null)).then(function(tk){if(!tk||!tk.sbt)return {ok:false,error:'Sesión vencida'};
    var body={op:op,t:tk.sbt};if(extra){for(var k in extra)if(extra[k]!==undefined)body[k]=extra[k];}
    return fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.text().then(function(tx){var j=null;try{j=JSON.parse(tx);}catch(e){}if(!j||typeof j!=='object')return {ok:false,error:tx||('Error '+r.status)};if(j.ok===false&&!j.error)j.error=tx||('Error '+r.status);return j;});},function(){return {ok:false,error:'Sin conexión con cobranza-api'};});});}
  function err(j){return (j&&typeof j.error==='string'&&j.error)?j.error:(j&&j.error?String(j.error):'No se pudo completar.');}
  function css(){if(document.getElementById('mc-esc-css'))return;var s=document.createElement('style');s.id='mc-esc-css';s.textContent=
    'body:not(.mc-adm) #mc-esc-open,body:not(.mc-adm) .mc-esc-btn{display:none!important}'+
    '#mc-esc .tabs{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}#mc-esc .warn{background:#3a2a10;color:#ffd27a;border:1px solid #f0c040;border-radius:10px;padding:10px 12px;margin:8px 0;font-size:13px}'+
    '#mc-esc .row{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid #1c2a3a;flex-wrap:wrap}'+
    '#mc-esc label.f{display:block;margin:8px 0;color:#8fa3b8;font-size:12px}#mc-esc input,#mc-esc select,#mc-esc textarea{display:block;width:100%;box-sizing:border-box;margin-top:4px;font-size:16px}'+
    '#mc-esc .g{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}#mc-esc .err{color:#ffb4b4;background:#3a1414;border-radius:8px;padding:8px 10px;margin:8px 0;white-space:pre-wrap}'+
    '#mc-esc .ok{color:#d9ffe4;background:#12261a;border-radius:8px;padding:8px 10px;margin:8px 0;white-space:pre-wrap}#mc-esc iframe{width:100%;min-height:320px;border:1px solid #243446;border-radius:10px;background:#fff}'+
    '#mc-esc .paso{display:flex;gap:8px;flex-wrap:wrap}#mc-esc .paso label{display:flex;gap:4px;align-items:center;background:#0b1219;border:1px solid #2a3d52;border-radius:8px;padding:6px 8px;color:#e8eef5}';
    document.head.appendChild(s);}
  function host(){return document.getElementById('cobranza-screen');}
  function box(html){var e=document.getElementById('mc-esc-b');if(e)e.innerHTML=html;}
  function shell(){css();var el=host();if(!el)return null;el.style.display='block';
    el.innerHTML='<div id="mc-esc"><div class="cbz-card-row" style="justify-content:space-between;gap:8px;flex-wrap:wrap"><h2 style="margin:0">Escalera de cobranza</h2><button type="button" class="cbz-btn-sec" id="mc-esc-back">← Cartera</button></div>'+
      '<div class="warn">Encender un interruptor envía mensajes reales a los clientes. El orden para salir en vivo es: buzón, acuse, enlaces listos (después de publicar esta página), pasos, activo y, al final, actas. El paso 10 nunca sale solo.</div>'+
      '<div class="tabs">'+[['config','Configuración'],['preview','Vista previa'],['pendientes','Solicitudes'],['paso10','Paso 10'],['token','Enlaces']].map(function(t){return '<button type="button" class="chip'+(tab===t[0]?' on':'')+'" data-tab="'+t[0]+'">'+t[1]+'</button>';}).join('')+'</div>'+
      '<div id="mc-esc-b"></div></div>';
    el.onclick=function(ev){var b=ev.target.closest?ev.target.closest('[data-tab],#mc-esc-back,[data-act]'):null;if(!b||!el.contains(b))return;
      if(b.id==='mc-esc-back'){cerrar();return;}
      var tb=b.getAttribute('data-tab');if(tb){tab=tb;shell();pintar();return;}
      var act=b.getAttribute('data-act');if(act)accion(act,b);};
    return el;}
  function pedir(msg,ok,lbl){if(window.mcAskOk){mcAskOk(msg,ok,lbl||'Sí, encender');return;}if(window.confirm(msg))ok();}
  function prende(k,v,prev){if(k==='pasos_habilitados')return (v||[]).length>(prev||[]).length;if(k==='umbral_sin_respuesta')return false;return !!v&&!prev;}
  function guardar(k,v,prev){function go(){var cambios={};cambios[k]=v;api('adm_config_set',{cambios:cambios}).then(function(r){if(!r||r.ok===false){cfgMsg=err(r);pintarConfig();return;}cfgMsg='';if(r.config)cfg=r.config;pintarConfig();});}
    if(prende(k,v,prev)){pintarConfig();pedir('Esto puede enviar mensajes reales a los clientes. ¿Continuar?',go);}else go();}
  function pintarConfig(){if(!cfg){box('<div class="cbz-loading">Cargando configuración…</div>');return;}
    var h='<div class="cbz-card"><div class="cbz-card-name">Interruptores</div>';
    SWITCHES.forEach(function(s){var onv=!!cfg[s[0]];h+='<div class="row"><div><b>'+esc(s[1])+'</b><div class="cbz-muted" style="font-size:12px">'+esc(s[2])+'</div></div><label class="cbz-switch"><input type="checkbox" data-sw="'+s[0]+'" '+(onv?'checked':'')+'><span class="cbz-slider"></span></label></div>';});
    var pasos=(cfg.pasos_habilitados||[]).map(function(x){return +x;});h+='<div style="margin-top:10px"><b>Pasos habilitados</b><div class="cbz-muted" style="font-size:12px">Solo 6 a 10. El 10 no se envía solo: hay que aprobarlo en Paso 10.</div><div class="paso">';
    for(var i=6;i<=10;i++)h+='<label><input type="checkbox" data-paso="'+i+'" '+(pasos.indexOf(i)>=0?'checked':'')+'> '+i+'</label>';
    h+='</div></div><label class="f">Umbral sin respuesta<input id="mc-esc-umbral" type="number" min="0" step="1" value="'+esc(cfg.umbral_sin_respuesta!=null?cfg.umbral_sin_respuesta:'')+'"></label>';
    h+='<div id="mc-esc-cfgmsg">'+(cfgMsg?'<div class="err">'+esc(cfgMsg)+'</div>':'')+'</div></div>';
    var B=buz||{};h+='<div class="cbz-card"><div class="cbz-card-name">Buzón</div><div class="cbz-muted" style="font-size:13px">Última corrida: '+esc(B.last_run||'—')+'<br>Último resultado: '+(B.last_ok?'correcto':'—')+(B.last_error?' · '+esc(B.last_error):'')+'<br>Rebotes: '+esc(B.n_rebotes!=null?B.n_rebotes:'—')+' · Respuestas: '+esc(B.n_respuestas!=null?B.n_respuestas:'—')+'<br>Solicitudes pendientes: '+esc(extra&&extra.pendientes!=null?extra.pendientes:'—')+' · Correos retenidos: '+esc(extra&&extra.correos_retenidos!=null?extra.correos_retenidos:'—')+'</div></div>';
    box(h);
    var root=document.getElementById('mc-esc');if(!root)return;
    [].forEach.call(root.querySelectorAll('[data-sw]'),function(inp){inp.onchange=function(){var k=inp.getAttribute('data-sw'),prev=!!(cfg&&cfg[k]);guardar(k,inp.checked,prev);};});
    [].forEach.call(root.querySelectorAll('[data-paso]'),function(inp){inp.onchange=function(){var L=[];[].forEach.call(root.querySelectorAll('[data-paso]'),function(x){if(x.checked)L.push(+x.getAttribute('data-paso'));});guardar('pasos_habilitados',L,(cfg&&cfg.pasos_habilitados)||[]);};});
    var u=document.getElementById('mc-esc-umbral');if(u)u.onchange=function(){var n=parseInt(u.value,10);if(!isFinite(n))return;guardar('umbral_sin_respuesta',n,cfg&&cfg.umbral_sin_respuesta);};}
  function cargarConfig(){box('<div class="cbz-loading">Cargando configuración…</div>');api('adm_config_get').then(function(r){if(!r||r.ok===false){box('<div class="err">'+esc(err(r))+'</div>');return;}cfg=r.config||{};buz=r.buzon||{};extra={pendientes:r.pendientes,correos_retenidos:r.correos_retenidos};if(tab==='config')pintarConfig();});}
  function pintarPreview(){box('<div class="cbz-card"><div class="cbz-card-name">Vista previa</div><div class="cbz-muted" style="font-size:12px">No envía nada. Muestra si el mensaje saldría y por qué.</div>'+
    '<label class="f">Cliente o customer_id<input id="mc-esc-cli" placeholder="Nombre del cliente"></label>'+
    '<div class="g"><label class="f" style="flex:1">Paso<input id="mc-esc-paso" type="number" min="1" max="10"></label><label class="f" style="flex:1">Variante<input id="mc-esc-var"></label><label class="f" style="flex:1">Canal<input id="mc-esc-can" placeholder="correo"></label></div>'+
    '<div class="g"><label class="f" style="flex:1">Sin respuesta<input id="mc-esc-ns" type="number" min="0"></label><label class="f" style="flex:1">Hoy<input id="mc-esc-hoy" type="date"></label></div>'+
    '<button type="button" class="cbz-btn" data-act="preview" style="margin-top:8px">Ver vista previa</button><div id="mc-esc-pv"></div></div>');
    var pv=document.getElementById('mc-esc-pv');if(pv&&prevHtml)pv.innerHTML=prevHtml;}
  function doPreview(){var cli=(document.getElementById('mc-esc-cli')||{}).value||'';cli=String(cli).trim();if(!cli){prevHtml='<div class="err">Escribe el cliente.</div>';pintarPreview();return;}
    var body={};if(/^[0-9a-f-]{16,}$/i.test(cli))body.customer_id=cli;else body.cliente=cli;
    ['paso','var','can','ns','hoy'].forEach(function(k){var map={paso:'paso',var:'variante',can:'canal',ns:'n_sin_respuesta',hoy:'hoy'},e=document.getElementById('mc-esc-'+k),v=e?String(e.value||'').trim():'';if(v==='')return;body[map[k]]=(k==='paso'||k==='ns')?+v:v;});
    prevHtml='<div class="cbz-loading">Armando la vista previa…</div>';pintarPreview();
    api('adm_preview',body).then(function(r){if(!r||r.ok===false){prevHtml='<div class="err">'+esc(err(r))+'</div>';pintarPreview();return;}
      var g=r.guard||{},env=!!g.enviaria;prevHtml='<div class="'+(env?'err':'ok')+'" style="margin-top:8px"><b>'+(env?'Sí se enviaría':'No se enviaría')+'</b>'+(g.motivo?' · '+esc(g.motivo):'')+'</div>'+
        '<div class="cbz-muted" style="margin-top:6px">'+esc(r.cliente||'')+' · paso '+esc(r.paso!=null?r.paso:'—')+' · variante '+esc(r.variante||'—')+' · '+esc(r.canal||'')+'</div>'+
        (r.asunto?'<div style="margin-top:6px"><b>'+esc(r.asunto)+'</b></div>':'')+(r.texto?'<div class="cbz-muted" style="white-space:pre-wrap;margin-top:4px">'+esc(r.texto)+'</div>':'')+
        '<div id="mc-esc-frame"></div>';
      pintarPreview();var slot=document.getElementById('mc-esc-frame');if(slot){var fr=document.createElement('iframe');fr.setAttribute('sandbox','');fr.setAttribute('referrerpolicy','no-referrer');fr.title='Vista previa del mensaje';fr.srcdoc=String(r.html||'');slot.appendChild(fr);}});
  }
  function dryOn(){var e=document.getElementById('mc-esc-dry');return !e||e.checked;}
  function dm(n){var x=Number(n)||0;var p=x.toFixed(2).split('.');return '$'+p[0].replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+p[1];}
  function df(s){var m=String(s||'').slice(0,10).match(/^(\d{4})-(\d{2})-(\d{2})$/);return m?m[3]+'/'+m[2]+'/'+m[1]:String(s||'—');}
  function dh(s){try{return new Date(s).toLocaleString('es-EC',{timeZone:'America/Guayaquil',hour12:false})+' (hora de Ecuador)';}catch(e){return String(s||'');}}
  function planTramosHtml(s){var t=s.tabla;if(typeof t==='string'){try{t=JSON.parse(t);}catch(e){return '';}}if(!t||t.modelo!=='tramos')return '';
    var x='<div style="margin:8px 0;overflow-x:auto"><div><b>Entrada: '+dm(t.filas[0].capital)+' ('+esc(t.entrada_pct)+'%)</b> · '+esc(t.dias_atraso)+' días de atraso</div><table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:6px;table-layout:fixed"><thead><tr><th style="text-align:left">Pago</th><th style="text-align:left">Fecha</th><th style="text-align:right">Capital</th><th style="text-align:right">Interés</th><th style="text-align:right">Total</th></tr></thead><tbody>'+
      (t.filas||[]).map(function(f){return '<tr><td>'+(f.tipo==='entrada'?'Entrada':'Cuota '+esc(f.n))+'</td><td>'+esc(df(f.fecha))+'</td><td style="text-align:right">'+dm(f.capital)+'</td><td style="text-align:right">'+dm(f.interes)+'</td><td style="text-align:right"><b>'+dm(f.monto)+'</b></td></tr>';}).join('')+
      '</tbody></table><div>Capital: '+dm(t.total_capital)+' · <b>Total interés: '+dm(t.total_interes)+'</b> · <b>Total a pagar: '+dm(t.total_a_pagar)+'</b></div></div>';
    var A=t.aceptacion;
    if(A){x+='<div style="margin:8px 0"><b>Aceptación electrónica</b><div>Términos y condiciones: '+(A.acepto_terminos?'Sí':'No')+' · Intereses por mora: '+(A.acepto_intereses?'Sí':'No')+'</div>'+
      '<div>'+esc(A.nombre)+' · Cédula/RUC '+esc(A.identificacion)+' · '+esc(A.cargo)+'</div>'+
      '<div class="cbz-muted" style="overflow-wrap:anywhere">'+esc(dh(A.fecha_hora))+' · IP '+esc(A.ip||'—')+'<br>Navegador: '+esc(A.user_agent||'—')+'<br>Versión '+esc(A.terminos_version)+'<br>SHA-256: '+esc(A.terminos_sha256)+'</div>'+
      '<details style="margin-top:6px"><summary class="cbz-muted" style="cursor:pointer">Términos y condiciones aceptados</summary><div class="cbz-muted" style="white-space:pre-wrap;overflow-wrap:anywhere;margin-top:6px">'+esc(A.terminos_texto)+'</div><div class="cbz-muted" style="white-space:pre-wrap;overflow-wrap:anywhere;margin-top:8px"><b>Aceptación de intereses:</b> '+esc(A.intereses_texto)+'</div></details>'+
      '<button type="button" class="cbz-btn-sec" style="margin-top:8px" data-act="acta-plan" data-id="'+esc(s.id)+'">Ver acta con aceptación</button></div>';}
    else x+='<div class="cbz-muted">Sin evidencia de aceptación.</div>';
    return x;}
  function actaPlan(id){var s=sols.filter(function(x){return String(x.id)===String(id);})[0];if(!s)return;var t=s.tabla;if(typeof t==='string'){try{t=JSON.parse(t);}catch(e){return;}}
    if(typeof MCActaPdf!=='function'){alert('No se pudo abrir el generador de actas.');return;}
    var w=window.open('','_blank'),A=t.aceptacion||{};
    MCActaPdf({cliente:s.cliente,monto:t.saldo,meses:t.cuotas,tasa:t.tasa_anual,firmante:'esteban',repNombre:A.nombre,repCedula:A.identificacion,repEmail:A.email||s.contacto_email||'',planTramos:t}).then(function(o){
      var url=URL.createObjectURL(o.blob);if(w)w.location=url;else window.open(url,'_blank');
    }).catch(function(e){if(w)w.close();alert('Error generando el acta: '+(e&&e.message||e));});}
  function pintarPend(){var h=(pendMsg?'<div class="ok">'+esc(pendMsg)+'</div>':'')+'<div class="cbz-card"><label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" id="mc-esc-dry" checked> No enviar correo (prueba)</label><div class="cbz-muted" style="font-size:12px">Desmarca la casilla solo si quieres que el correo salga de verdad.</div></div>';
    if(!sols.length)h+='<div class="cbz-muted">No hay solicitudes pendientes.</div>';
    sols.forEach(function(s){var id=s.id;h+='<div class="cbz-card" id="mc-esc-sol-'+esc(id)+'"'+(String(foco)===String(id)?' style="border-color:#E8FF00"':'')+'><b>'+esc(s.cliente||s.de||('Solicitud '+id))+'</b><div class="cbz-muted" style="font-size:12px">'+esc(s.tipo||'')+(s.estado?' · '+esc(s.estado):'')+(s.at?' · '+esc(s.at):'')+'</div>';
      if(s.fecha_pago)h+='<div>Fecha de pago: '+esc(String(s.fecha_pago).slice(0,10))+'</div>';
      if(s.cuotas)h+='<div>Cuotas: '+esc(s.cuotas)+(s.primera_cuota!=null?' · primera '+esc(s.primera_cuota):'')+(s.tasa!=null?' · tasa '+esc(s.tasa)+'%':'')+'</div>';
      h+=planTramosHtml(s);
      if(s.asunto)h+='<div><b>'+esc(s.asunto)+'</b></div>';
      if(s.respuesta_texto)h+='<div class="cbz-muted" style="white-space:pre-wrap">'+esc(s.respuesta_texto)+'</div>';
      if(s.correos)h+='<div class="cbz-muted">'+esc(typeof s.correos==='string'?s.correos:JSON.stringify(s.correos))+'</div>';
      h+='<div class="g"><button type="button" class="cbz-btn" data-act="aprobar" data-id="'+esc(id)+'">Aprobar</button><button type="button" class="cbz-btn-sec" data-act="rechazar" data-id="'+esc(id)+'">Rechazar</button></div>'+
        '<details style="margin-top:8px"><summary class="cbz-muted" style="cursor:pointer">Contraoferta</summary><div class="g"><label class="f">Cuotas<input data-co="cuotas" data-id="'+esc(id)+'" type="number"></label><label class="f">Tasa %<input data-co="tasa" data-id="'+esc(id)+'" type="number" step="0.01"></label><label class="f">Primera cuota<input data-co="primera_cuota" data-id="'+esc(id)+'" type="number" step="0.01"></label></div><label class="f">Texto<input data-co="texto" data-id="'+esc(id)+'"></label><button type="button" class="chip" data-act="contra" data-id="'+esc(id)+'">Enviar contraoferta</button></details>'+
        '<div id="mc-esc-msg-'+esc(id)+'"></div></div>';});
    box(h);}
  function cargarPend(){box('<div class="cbz-loading">Cargando solicitudes…</div>');api('adm_pendientes',{limit:100}).then(function(r){if(!r||r.ok===false){box('<div class="err">'+esc(err(r))+'</div>');return;}sols=r.solicitudes||[];pintarPend();if(foco){var n=document.getElementById('mc-esc-sol-'+foco);if(n&&n.scrollIntoView)n.scrollIntoView({block:'center'});}});}
  function decidir(id,decision,contra){var body={id:id,decision:decision,dry:dryOn()};
    if(contra){body.contraoferta=true;body.decision='aprobar';[].forEach.call(document.querySelectorAll('[data-co][data-id="'+id+'"]'),function(e){var v=String(e.value||'').trim();if(v==='')return;var k=e.getAttribute('data-co');body[k]=(k==='texto')?v:+v;});}
    function go(){var m=document.getElementById('mc-esc-msg-'+id);if(m)m.innerHTML='<div class="cbz-muted">Enviando…</div>';api('adm_decidir',body).then(function(r){if(!r||r.ok===false){pendMsg='';if(m)m.innerHTML='<div class="err">'+esc(err(r))+'</div>';return;}pendMsg=(r.estado||r.decision||'Listo')+(r.correo&&r.correo.para?' · '+r.correo.para:'');cargarPend();});}
    if(!body.dry)pedir('Se enviará un correo real al cliente. ¿Continuar?',go,'Sí, enviar');else go();}
  function pintarP10(){var h='<div class="cbz-card"><div class="cbz-card-name">Paso 10</div><div class="cbz-muted">El paso 10 nunca es automático. Solo sale si lo apruebas aquí, cliente por cliente.</div>'+
    '<label class="f">Cliente<input id="mc-esc-p10c" placeholder="Nombre del cliente"></label><label class="f">Nota<input id="mc-esc-p10n"></label><label class="f">Id (para revocar)<input id="mc-esc-p10id"></label>'+
    '<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:8px 0"><input type="checkbox" id="mc-esc-dry" checked> No enviar (prueba)</label>'+
    '<div class="g"><button type="button" class="chip" data-act="p10list">Listar</button><button type="button" class="cbz-btn" data-act="p10ok">Aprobar</button><button type="button" class="cbz-btn-sec" data-act="p10no">Revocar</button></div><div id="mc-esc-p10b"></div></div>';
    if(p10rows.length)h+='<div class="cbz-card">'+p10rows.map(function(x){return '<div style="padding:6px 0;border-bottom:1px solid #1c2a3a"><b>'+esc(x.cliente||x.id||'—')+'</b><div class="cbz-muted">'+esc(x.estado||x.nota||'')+(x.id?' · id '+esc(x.id):'')+'</div></div>';}).join('')+'</div>';
    box(h);}
  function p10(accion){var cliente=String((document.getElementById('mc-esc-p10c')||{}).value||'').trim(),nota=String((document.getElementById('mc-esc-p10n')||{}).value||'').trim(),id=String((document.getElementById('mc-esc-p10id')||{}).value||'').trim();
    var body={accion:accion,dry:dryOn()};if(cliente)body.cliente=cliente;if(nota)body.nota=nota;if(id)body.id=id;
    function go(){var b=document.getElementById('mc-esc-p10b');if(b)b.innerHTML='<div class="cbz-muted">Consultando…</div>';api('adm_paso10',body).then(function(r){if(!r||r.ok===false){if(b)b.innerHTML='<div class="err">'+esc(err(r))+'</div>';return;}
      var L=r.lista||r.items||r.paso10||r.aprobados||[];if(!Array.isArray(L)&&Array.isArray(r.clientes))L=r.clientes;p10rows=Array.isArray(L)?L:[];if(accion==='listar')pintarP10();else{if(b)b.innerHTML='<div class="ok">'+esc(r.estado||accion)+'</div>';}});}
    if(accion!=='listar'&&!dryOn())pedir('El paso 10 puede avisar al cliente de verdad. ¿Continuar?',go,'Sí, continuar');else go();}
  function pintarTok(){box('<div class="cbz-card"><div class="cbz-card-name">Enlace del cliente</div><div class="cbz-muted">El token se muestra una sola vez. Cópialo antes de salir.</div>'+
    '<label class="f">Cliente o customer_id<input id="mc-esc-tkc"></label><label class="f">Días de vigencia<input id="mc-esc-tkd" type="number" min="1" value="15"></label>'+
    '<div class="g"><button type="button" class="cbz-btn" data-act="tknew">Crear enlace</button></div>'+tokBox+'</div>'+
    '<div class="cbz-card"><div class="cbz-card-name">Revocar</div><label class="f">Id del enlace<input id="mc-esc-tkid"></label><button type="button" class="cbz-btn-sec" data-act="tkrev">Revocar</button><div id="mc-esc-tkm"></div></div>');}
  function copiar(t,btn){function ok(){if(btn){var o=btn.textContent;btn.textContent='Copiado';setTimeout(function(){btn.textContent=o;},1200);}}
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).then(ok,function(){window.prompt('Copia:',t);});else window.prompt('Copia:',t);}
  function crearTok(){var cli=String((document.getElementById('mc-esc-tkc')||{}).value||'').trim(),dias=parseInt((document.getElementById('mc-esc-tkd')||{}).value,10);
    if(!cli){tokBox='<div class="err">Escribe el cliente.</div>';pintarTok();return;}
    var body={};if(/^[0-9a-f-]{16,}$/i.test(cli))body.customer_id=cli;else body.cliente=cli;if(isFinite(dias)&&dias>0)body.dias=dias;
    tokBox='<div class="cbz-muted">Creando…</div>';pintarTok();
    api('adm_token_crear',body).then(function(r){if(!r||r.ok===false){tokBox='<div class="err">'+esc(err(r))+'</div>';pintarTok();return;}
      function fila(l,v){return '<div class="row"><div style="min-width:0;overflow-wrap:anywhere"><b>'+esc(l)+'</b><div class="cbz-muted">'+esc(v||'')+'</div></div><button type="button" class="chip" data-act="copy" data-copy="'+esc(v||'')+'">Copiar</button></div>';}
      tokBox='<div class="ok">Cópialo ahora. No se vuelve a mostrar.</div>'+fila('Token',r.token)+fila('Fecha de pago',r.url_fecha)+fila('Plan de pagos',r.url_plan)+'<div class="cbz-muted">Id '+esc(r.id||'')+' · vence '+esc(r.expira||'')+'</div>';pintarTok();});}
  function revocarTok(){var id=String((document.getElementById('mc-esc-tkid')||{}).value||'').trim(),m=document.getElementById('mc-esc-tkm');if(!id){if(m)m.innerHTML='<div class="err">Falta el id.</div>';return;}
    api('adm_token_revocar',{id:id}).then(function(r){if(m)m.innerHTML=!r||r.ok===false?'<div class="err">'+esc(err(r))+'</div>':'<div class="ok">Enlace revocado.</div>';});}
  function accion(act,b){if(act==='acta-plan')return actaPlan(b.getAttribute('data-id'));if(act==='preview')return doPreview();if(act==='aprobar'||act==='rechazar')return decidir(b.getAttribute('data-id'),act==='aprobar'?'aprobar':'rechazar',false);if(act==='contra')return decidir(b.getAttribute('data-id'),'aprobar',true);
    if(act==='p10list')return p10('listar');if(act==='p10ok')return p10('aprobar');if(act==='p10no')return p10('revocar');
    if(act==='tknew')return crearTok();if(act==='tkrev')return revocarTok();if(act==='copy')return copiar(b.getAttribute('data-copy')||'',b);}
  function pintar(){if(tab==='config')return cfg?pintarConfig():cargarConfig();if(tab==='preview')return pintarPreview();if(tab==='pendientes')return cargarPend();if(tab==='paso10')return pintarP10();return pintarTok();}
  function abrir(which,id){if(!esAdmin())return;on=true;if(which)tab=which;if(id)foco=String(id);shell();
    if(tab==='config')cargarConfig();else if(tab==='pendientes')cargarPend();else pintar();}
  function cerrar(){on=false;foco='';try{if(window.Cobranza&&Cobranza.init)Cobranza.init();}catch(e){}}
  function desdeAviso(x){if(!esAdmin()){try{openMod('cbz');}catch(e){}return;}try{openMod('cbz');}catch(e){}var id=idSol(x);setTimeout(function(){abrir('pendientes',id);},60);}
  return {abrir:abrir,cerrar:cerrar,ocupa:ocupa,esAviso:esAviso,desdeAviso:desdeAviso,esAdmin:esAdmin};
})();
