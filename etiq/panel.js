/* Impresión remota. No hay LIVE fijo: se pregunta al gateway y solo se encola
   si responde el contrato etiq. Si portal-api todavía filtra la operación, no se envía nada. */
(function (root) {
  'use strict';
  var LIVE = false;
  var PERM = '~prep.e.etiq=1';
  var PREP = /^(inventario|cotizaciones|picking|entrega)\+?$/;
  var FINE = /^@(picking|entrega|inventario|ventas)=[123]$/;
  var CACHE = {};
  var CSS = '.etiq-box{box-sizing:border-box;margin:10px 0;padding:10px 12px;border:1px solid #26405c;border-radius:10px;background:#0f1a26;max-width:100%}' +
    '.etiq-acts{display:flex;flex-wrap:wrap;gap:8px;align-items:stretch}.etiq-acts .cbz-btn,.etiq-acts .chip,.etiq-acts .etiq-retry,.etiq-acts .etiq-reprint{min-height:40px;box-sizing:border-box}' +
    '.etiq-meta,.etiq-st,.etiq-help{overflow-wrap:anywhere;word-break:break-word}.etiq-meta{font-size:12px;color:#8fa3b8;margin:6px 0}' +
    '.etiq-st{margin-top:8px;font-size:13px;line-height:1.4;color:#dce6f0}.etiq-st.warn{color:#f0c040}.etiq-st.bad{color:#ff9a9a}' +
    '.etiq-retry{background:#3a2e00;color:#f0c040;border:1px solid #f0c040;border-radius:8px;padding:8px 12px;font-weight:700;cursor:pointer}' +
    '.etiq-reprint{background:#1c2a3a;color:#dce6f0;border:1px solid #2e4257;border-radius:8px;padding:8px 12px;cursor:pointer}' +
    '.etiq-help{font-size:11.5px;color:#8fa3b8;margin-top:4px}' +
    '.etiq-remote{flex:1 1 100%;max-width:100%;box-sizing:border-box;text-align:center;white-space:nowrap}' +
    '.etiq-count{font-size:12px;color:#8fa3b8;margin-top:4px;min-height:0}' +
    '.etiq-spin{display:inline-block;width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:etiqsp .7s linear infinite;vertical-align:-2px}' +
    '@keyframes etiqsp{to{transform:rotate(360deg)}}' +
    '@media(max-width:420px){.etiq-acts .cbz-btn,.etiq-acts .chip,.etiq-acts .etiq-retry,.etiq-acts .etiq-reprint{flex:1 1 100%}}' +
    '.etiq-mod{position:fixed;inset:0;z-index:9500;background:rgba(5,10,16,.78);overflow:auto;padding:12px;box-sizing:border-box}' +
    '.etiq-sheet{max-width:520px;width:100%;margin:0 auto;background:#111a26;color:#e8eef6;border:1px solid #2a3d52;border-radius:12px;padding:12px;box-sizing:border-box}' +
    '.etiq-row{display:flex;gap:8px;align-items:center;padding:8px 0;border-top:1px solid #1c2a3a}' +
    '.etiq-row .nm{flex:1;min-width:0}.etiq-row .nm b{display:block;overflow-wrap:anywhere}.etiq-row .nm span{color:#8fa3b8;font-size:12px}' +
    '.etiq-step{display:flex;align-items:center;gap:4px;flex:0 0 auto}.etiq-step button{width:36px;height:36px;border-radius:8px;border:1px solid #2f4258;background:#0f1720;color:#e8eef6;font-size:18px}' +
    '.etiq-step input{width:52px;height:36px;text-align:center;border-radius:8px;border:1px solid #2f4258;background:#0b1520;color:#e8eef6;font-size:16px}' +
    '.etiq-foot{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}.etiq-foot .etiq-go{margin-left:auto}';

  /* t2190u: huella corta y estable del contenido de la OV. La clave de impresión llevaba todas las líneas (sku|cant)
     y con ~12+ líneas superaba los 200 caracteres: el servidor la rechazaba («Error» sin imprimir). */
  function corto(s) {
    s = String(s == null ? '' : s);
    var a = 5381, b = 52711;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); a = ((a * 33) ^ c) >>> 0; b = ((b * 31) + c) >>> 0; }
    return a.toString(36) + b.toString(36) + '.' + s.length;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function permisos(modulos, rol) {
    var m = modulos || [];
    if (m.indexOf(PERM) < 0) return false;
    if (rol === 'admin') return true;
    return m.some(function (x) { return PREP.test(x) || FINE.test(x); });
  }
  function ok() {
    try {
      var P = root.getProfile ? root.getProfile() : null;
      if (!P) return false;
      if (P.rol === 'cliente' || P.rol === 'proveedor') return false;
      if (typeof root.mcEsCliV === 'function' && root.mcEsCliV()) return false;
      return permisos(P.modulos, P.rol);
    } catch (e) { return false; }
  }
  function norm(o) {
    o = o || {};
    var lines = (o.lineas || []).filter(function (l) {
      return l && l.item_type !== 'service' && (l.sku || l.nombre);
    }).map(function (l) {
      var q = l.cantidad != null ? l.cantidad : (l.pendiente != null ? l.pendiente : l.quantity);
      return { sku: String(l.sku || ''), nombre: String(l.nombre || l.description || ''), qty: q };
    }).filter(function (l) { return Number(l.qty) > 0; });
    return { id: String(o.id || o.so || ''), order_number: String(o.order_number || ''), cliente: String(o.cliente || ''), lineas: lines };
  }
  function texto(st, info) {
    info = info || {};
    if (st === 'servicio_no_publicado' && info.vincular) return 'No se obtuvo el código. El servidor no aceptó la solicitud. No se vinculó el iMac y no se imprimió nada.';
    if (st === 'retenido') return 'Retenido. No se imprimirá hasta que lo confirmes. No vuelvas a pulsar Imprimir: el trabajo ya está guardado.';
    if (st === 'en_cola' || st === 'puente_desconectado' || st === 'impresora_offline') return 'En cola';
    if (st === 'ambiguo') return 'Sin confirmar';
    if (st === 'aceptado_cups') return 'Enviada a impresora';
    if (st === 'sin_permiso') return 'Sin permiso';
    if (st === 'aviso' || st === 'espera') return '';
    /* t2190u: mensajes claros (antes todo era «Error» a secas) */
    if (st === 'sin_respuesta') return 'Sin respuesta del servidor. Espera un momento y revisa antes de volver a pulsar: puede que sí se haya enviado.';
    if (st === 'entrada_rechazada') return 'Error: el servidor rechazó la solicitud. No se imprimió nada.';
    if (st === 'nada_que_imprimir') return 'Esta orden no tiene productos para etiquetar. No se imprimió nada.';
    if (st === 'ov_ajena') return 'Error: la orden no existe o está cancelada. No se imprimió nada.';
    if (st === 'error_envio') return 'Error: la impresora no aceptó el trabajo. Revisa que la DYMO esté encendida y con papel.';
    if (st === 'servicio_no_publicado') return 'Error: el servicio de impresión no respondió bien. No se imprimió nada.';
    return 'Error';
  }
  function tone(st) {
    if (st === 'error_envio' || st === 'sin_permiso' || st === 'ov_ajena' || st === 'entrada_rechazada' || st === 'servicio_no_publicado' || st === 'nada_que_imprimir') return 'bad';
    if (st === 'aviso' || st === 'espera' || st === 'aceptado_cups') return '';
    return 'warn';
  }
  function boxHtml(model) {
    var st = model.state || 'aviso';
    var n = typeof model.enviadas === 'number' ? String(model.enviadas) : '';
    return '<div class="etiq-box" data-ok="1" data-state="' + esc(st) + '" data-ctx="' + esc(model.ctx || '') + '" data-id="' + esc(model.id || '') + '" data-key="' + esc(model.key || '') + '">' +
      '<div class="etiq-acts"><button type="button" class="chip etiq-remote" onclick="MCEtiq.click(this)">Imprimir tickets de clientes</button>' +
      '<button type="button" class="chip" onclick="MCEtiq.pdf(this)">PDF 19×51 en este equipo</button></div>' +
      '<div class="etiq-count">' + (n === '' ? '' : 'Enviadas a impresora ' + esc(n)) + '</div>' +
      '<div class="etiq-st ' + tone(st) + '">' + esc(texto(st, model)) + '</div></div>';
  }
  function cssTag() {
    try {
      if (!root.document || root.document.getElementById('etiq-css')) return;
      var s = root.document.createElement('style');
      s.id = 'etiq-css';
      s.textContent = CSS;
      root.document.head.appendChild(s);
    } catch (e) {}
  }
  function impresionHtml(model) {
    model = model || {};
    if (!ok() && model.state !== 'sin_permiso') return '';
    cssTag();
    var st = model.state || 'listo';
    var code = model.code ? '<div class="etiq-st etiq-code">Código para el instalador. Vale 10 minutos. Escríbelo en el iMac y no lo mandes por chat: <b>' + esc(model.code) + '</b></div>' : '';
    var msg = st === 'listo'
      ? 'El iMac que ya está vinculado sigue igual. Pide un código solo para vincular una Mac nueva. No aparece hasta que lo pidas.'
      : texto(st === 'aviso' ? 'servicio_no_publicado' : st, { vincular: true });
    if (st === 'aviso' && model.code) msg = 'Úsalo en el instalador de esa Mac. El puente que ya está cargado no se revoca.';
    return '<div class="etiq-box etiq-vinc" data-ok="1" data-id="vincular" data-state="' + esc(st) + '">' +
      '<div class="etiq-acts"><button type="button" class="cbz-btn" onclick="MCEtiq.pair(this)">Código para el iMac</button></div>' +
      code + '<div class="etiq-st ' + tone(st === 'listo' ? 'aviso' : st) + '">' + esc(msg) + '</div></div>';
  }
  function impresion() { return impresionHtml(); }
  function entero(v, min, max) {
    var s = String(v == null ? '' : v).trim();
    if (!/^\d+$/.test(s)) return null;
    var n = parseInt(s, 10);
    if (n < min || n > max) return null;
    return n;
  }
  function uuidOk(v) { return /^[0-9a-f-]{36}$/i.test(String(v || '')); }
  function ov() { return ''; }
  function pasoMs() {
    var n = root.MCEtiq && root.MCEtiq._paso;
    return n > 0 ? n : 2000;
  }
  /* b764: motivo real del servidor para mostrarlo (antes «operación no válida» se volvía un texto genérico). */
  var MOTIVO_TXT = {
    op_desconocida: 'el servidor no reconoce esta operación',
    sin_permiso: 'tu usuario no tiene el permiso para imprimir tickets de clientes',
    entrada_rechazada: 'el servidor rechazó los datos de la solicitud',
    ov_ajena: 'la orden no existe o está cancelada',
    nada_que_imprimir: 'la orden no tiene productos para etiquetar'
  };
  function motivoDe(r) {
    if (!r || typeof r !== 'object') return '';
    if (r.__timeout || r._transport) return '';
    var e = String(r.error || '').trim();
    if (!e && r.ok === false && r.code) e = String(r.code).trim();
    if (!e) return '';
    var k = e.toLowerCase().replace(/^op desconocida:\s*/, 'op_desconocida');
    if (MOTIVO_TXT[k]) return MOTIVO_TXT[k];
    if (/^op desconocida/i.test(e)) return 'el servidor no reconoce esta operación (' + e.replace(/^op desconocida:\s*/i, '') + ')';
    return e.slice(0, 160);
  }
  function estadoRes(r) {
    if (!r || typeof r !== 'object' || r.__timeout || r._transport) return 'sin_respuesta';
    var err = String(r.error || '');
    if (/operaci[oó]n no v[aá]lida/i.test(err)) return 'servicio_no_publicado';
    if (err === 'sin_permiso' || r.code === 'sin_permiso') return 'sin_permiso';
    if (err === 'nada_que_imprimir' || r.code === 'nada_que_imprimir') return 'nada_que_imprimir';
    if (err === 'ov_ajena' || r.code === 'ov_ajena') return 'ov_ajena';
    if (err === 'entrada_rechazada' || r.code === 'entrada_rechazada') return 'entrada_rechazada';
    var d = interpret(r);
    if (d.state === 'aceptado_cups' || d.state === 'error_envio' || d.state === 'ambiguo') return d.state;
    if (r.job && r.job.status === 'held') return 'retenido';
    if (r.job && (r.job.status === 'queued' || r.job.status === 'claimed')) return 'en_cola';
    if (d.state === 'en_cola' || d.state === 'puente_desconectado' || d.state === 'impresora_offline') return 'en_cola';
    return d.state || 'servicio_no_publicado';
  }
  function seguir(jobId, pintar) {
    var n = 0, t0 = Date.now();
    return new Promise(function (resolve) {
      function tick() {
        n += 1;
        post('etiq_status', { job_id: jobId }, 15000).then(function (r) {
          var st = estadoRes(r);
          if (st === 'aceptado_cups' || st === 'error_envio' || st === 'ambiguo' || st === 'retenido' || n >= 15 || Date.now() - t0 > 45000) {
            resolve(st === 'aceptado_cups' || st === 'error_envio' || st === 'ambiguo' ? st : 'en_cola');
            return;
          }
          pintar('en_cola', true);
          setTimeout(tick, pasoMs());
        });
      }
      setTimeout(tick, pasoMs());
    });
  }
  function marcar(el, st, vivo, motivo) {
    if (!el) return;
    el.className = 'etiq-st' + (tone(st) ? ' ' + tone(st) : '');
    var t = texto(st);
    if (motivo && esError(st)) t = 'Error: ' + motivo + '. No se imprimió nada.';
    if (vivo) el.innerHTML = '<span class="etiq-spin"></span> ' + esc(t);
    else el.textContent = t;
  }
  function esError(st) {
    return st === 'servicio_no_publicado' || st === 'entrada_rechazada' || st === 'sin_permiso' || st === 'ov_ajena' || st === 'nada_que_imprimir';
  }
  function girar(btn, on, etiqueta) {
    if (!btn) return;
    if (on) {
      btn.disabled = true;
      if (!btn.getAttribute('data-label')) btn.setAttribute('data-label', btn.textContent || etiqueta || '');
      /* b765: con texto al lado; el aro solo (lado derecho transparente) se ve como una «C» */
      btn.innerHTML = '<span class="etiq-spin"></span> Enviando…';
    } else {
      btn.disabled = false;
      btn.textContent = btn.getAttribute('data-label') || etiqueta || 'Imprimir ticket de clientes';
    }
  }
  function leerCuenta(r) {
    if (!r || r.etiq !== 1 || r.physically_printed !== false || r.cuenta !== 'enviadas_a_impresora') return null;
    var n = r.enviadas;
    if (typeof n !== 'number' || !isFinite(n) || n < 0 || Math.floor(n) !== n) return null;
    return n;
  }
  function pedirCuenta(el, extra) {
    if (!el) return Promise.resolve(null);
    return post('etiq_cuenta', extra).then(function (r) {
      var n = leerCuenta(r);
      if (n == null) return null;
      el.textContent = 'Enviadas a impresora ' + n;
      return n;
    });
  }
  function hostProd() {
    var host = root.document && root.document.getElementById('etiq-prod');
    if (!host) return null;
    if (!host.querySelector('.etiq-count')) host.innerHTML = '<div class="etiq-count"></div><div class="etiq-st"></div>';
    return host;
  }
  function despues(st, btn, etiqueta, el, cuentaEl, cuentaExtra) {
    var motivo = st && typeof st === 'object' ? st.motivo : '';
    st = String(st);
    girar(btn, false, etiqueta);
    marcar(el, st, false, motivo);
    if (st === 'aceptado_cups') return pedirCuenta(cuentaEl, cuentaExtra);
    return Promise.resolve(null);
  }
    /* b764: el motivo viaja como propiedad de un objeto envoltorio; en comparaciones === se usa String(st). */
  function conMotivo(st, motivo) {
    return { toString: function () { return String(st == null ? '' : st); }, motivo: motivo || '' };
  }
  function vigilar(r, pintar) {
    var st = estadoRes(r);
    var motivo = motivoDe(r);
    var jobId = r && r.job && r.job.id;
    if (st === 'en_cola' && uuidOk(jobId)) {
      pintar('en_cola', true);
      return seguir(jobId, pintar).then(function (s2) { return conMotivo(s2, ''); });
    }
    return Promise.resolve(conMotivo(st, motivo));
  }
  function toda(cur) {
    if (!ok() || !cur || !cur.orden || cur.orden.is_quote || cur.orden.is_cancelled || !uuidOk(cur.orden.id)) return;
    var id = String(cur.orden.id);
    var lock = 'all:' + id;
    if (busy[lock]) return;
    busy[lock] = 1;
    var key = claveDeClic('all:' + id, lock); /* b765: única por clic (antes nonce fijo en cur) */
    var host = root.document && root.document.getElementById('etiq-toda');
    var cuenta = root.document && root.document.getElementById('etiq-ov-n');
    marcar(host, 'espera', true);
    var wd = setTimeout(function () { if (busy[lock]) { busy[lock] = 0; marcar(host, 'sin_respuesta'); } }, 60000);
    seguro(post('etiq_enqueue', { ov_id: id, idempotency_key: key }).then(function (r) {
      return vigilar(r, function (st, vivo, motivo) { marcar(host, st, vivo, motivo); });
    })).then(function (st) {
      clearTimeout(wd);
      busy[lock] = 0;
      cerrarIntento(lock, st);
      var motivo = st && typeof st === 'object' ? st.motivo : '';
      st = String(st);
      marcar(host, st, false, motivo);
      if (st === 'aceptado_cups') pedirCuenta(cuenta, { ov_id: id });
    });
  }
  function ver(id) {
    if (!ok() || !uuidOk(id)) return;
    var host = hostProd();
    if (!host) return;
    pedirCuenta(host.querySelector('.etiq-count'), { product_id: String(id) });
  }
  function verOv(id) {
    if (!ok() || !uuidOk(id)) return;
    var el = root.document && root.document.getElementById('etiq-ov-n');
    pedirCuenta(el, { ov_id: String(id) });
  }
  var claves = {};
  var busy = {};
  function directo(btn, id) {
    if (!ok()) return;
    id = String(id || '');
    if (!uuidOk(id)) return;
    var lock = 'prod:' + id;
    if (busy[lock]) return;
    busy[lock] = 1;
    claves[id] = claveDeClic('uno:' + id + '::1:1', lock); /* b765: clave única por clic; se reusa solo si quedó sin respuesta */
    var host = hostProd();
    var stEl = host && host.querySelector('.etiq-st');
    var cuentaEl = host && host.querySelector('.etiq-count');
    girar(btn, true, 'Imprimir ticket de clientes');
    marcar(stEl, 'espera', true);
    var fin = false;
    var wd = setTimeout(function () { if (!fin) { fin = true; busy[lock] = 0; girar(btn, false, 'Imprimir ticket de clientes'); marcar(stEl, 'sin_respuesta'); } }, 60000);
    seguro(post('etiq_enqueue', { copies: 1, qty_etiqueta: 1, idempotency_key: claves[id], product_id: id }).then(function (r) {
      return vigilar(r, function (st, vivo, motivo) { if (!fin) marcar(stEl, st, vivo, motivo); });
    })).then(function (st) {
      clearTimeout(wd);
      busy[lock] = 0;
      cerrarIntento(lock, st);
      if (fin) return null;
      fin = true;
      return despues(st, btn, 'Imprimir ticket de clientes', stEl, cuentaEl, { product_id: id });
    });
  }
  function prod(id) { directo(null, id); }
  function panel(o, ctx) {
    if (!ok()) return '';
    cssTag();
    var n = norm(o);
    CACHE[n.id] = n;
    var fp = corto(n.lineas.map(function (l) { return l.sku + '|' + l.qty; }).join(','));
    var id = n.id;
    if (uuidOk(id)) setTimeout(function () {
      var box = root.document && root.document.querySelector('.etiq-box[data-id="' + id + '"]');
      if (box) pedirCuenta(box.querySelector('.etiq-count'), { ov_id: id });
    }, 0);
    return boxHtml({ state: 'aviso', ctx: ctx, id: id, key: 'print:' + id + ':' + fp });
  }
  function decide(input) {
    if (!input.permitted) return { state: 'sin_permiso', sent: false, job_id: null, duplicate: false, physically_printed: false };
    if (input.forbidden) return { state: 'entrada_rechazada', sent: false, job_id: null, duplicate: false, physically_printed: false };
    if (!input.live) return { state: 'servicio_no_publicado', sent: false, job_id: null, duplicate: !!input.sameKey, physically_printed: false };
    return { state: 'pendiente_respuesta', sent: true, job_id: null, duplicate: false, physically_printed: false };
  }
  function gatewayOpen(res) {
    if (!res || typeof res !== 'object') return false;
    var err = String(res.error || '');
    if (/operaci[oó]n no v[aá]lida/i.test(err)) return false;
    if (res.etiq === 1 && res.physically_printed === false) return true;
    var code = String(res.code || '');
    return code === 'ov_ajena' || code === 'sin_permiso' || code === 'entrada_rechazada' || code === 'nada_que_imprimir' || code === 'confirma_reintento' || code === 'confirma_reimpresion' || code === 'no_reintento';
  }
  /* t2190u: nunca esperar para siempre. Si el servidor no contesta en `ms`, se devuelve {__timeout:true}
     (la clave de idempotencia evita duplicar si la solicitud sí llegó). */
  function post(op, extra, ms) {
    if (typeof root.MCpost !== 'function') return Promise.resolve(null);
    var p = { action: 'ventas', op: op };
    try { p.user = root.getUserName ? root.getUserName() : ''; p.pin = root.getPin ? root.getPin() : ''; } catch (e) {}
    if (extra) for (var k in extra) p[k] = extra[k];
    var call;
    try { call = Promise.resolve(root.MCpost(p)).catch(function () { return null; }); } catch (e2) { return Promise.resolve(null); }
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; resolve({ ok: false, __timeout: true }); } }, (root.MCEtiq && root.MCEtiq._timeout > 0 ? root.MCEtiq._timeout : 0) || ms || 30000);
      call.then(function (r) { if (done) return; done = true; clearTimeout(t); resolve(r); });
    });
  }
  /* cualquier excepción dentro de la cadena termina en «sin_respuesta», nunca en un giro eterno */
  function seguro(pr) { return Promise.resolve(pr).catch(function () { return 'sin_respuesta'; }); }
  function interpret(res) {
    if (!res || typeof res !== 'object') return { state: 'servicio_no_publicado', sent: false, physically_printed: false, job_id: null };
    var err = String(res.error || '');
    if (/operaci[oó]n no v[aá]lida/i.test(err)) return { state: 'servicio_no_publicado', sent: false, physically_printed: false, job_id: null };
    if (res.code === 'sin_permiso') return { state: 'sin_permiso', sent: false, physically_printed: false, job_id: null };
    if (res.code === 'ov_ajena') return { state: 'ov_ajena', sent: false, physically_printed: false, job_id: null };
    if (!res.ok || res.etiq !== 1 || res.physically_printed !== false) {
      return { state: 'servicio_no_publicado', sent: false, physically_printed: false, job_id: null };
    }
    var job = res.job || {};
    var st = 'servicio_no_publicado';
    if (job.status === 'accepted_by_cups') st = 'aceptado_cups';
    else if (job.status === 'send_error') st = 'error_envio';
    else if (job.status === 'ambiguous') st = 'ambiguo';
    else if (res.bridge === 'desconectado') st = 'puente_desconectado';
    else if (res.printer === 'offline') st = 'impresora_offline';
    else if (job.status === 'held') st = 'retenido';
    else if (job.status === 'queued' || job.status === 'claimed') st = 'en_cola';
    return { state: st, sent: true, job_id: job.id || null, cups_job_id: job.cups_job_id || null, duplicate: !!res.duplicate, physically_printed: false };
  }
  function paint(box, d, extra) {
    if (!box) return;
    var id = box.getAttribute('data-id');
    var n = CACHE[id];
    var model = {
      state: d.state,
      ctx: box.getAttribute('data-ctx'),
      id: id,
      order_number: n ? n.order_number : '',
      cliente: n ? n.cliente : '',
      n: n ? n.lineas.length : null,
      key: box.getAttribute('data-key'),
      last: box.getAttribute('data-last'),
      job_id: d.job_id,
      cups_job_id: d.cups_job_id,
      code: d.code || ''
    };
    if (extra) for (var k in extra) model[k] = extra[k];
    var host = box.parentNode;
    var html = boxHtml(model);
    if (!host) return html;
    var wrap = root.document.createElement('div');
    wrap.innerHTML = html;
    host.replaceChild(wrap.firstChild, box);
    return html;
  }
  /* b765: la clave del cuadro («print:<ov>:<huella de líneas>») es fija por OV. Con ella, un segundo clic
     devolvía el trabajo VIEJO como duplicado (accepted_by_cups) y no se creaba nada. Ahora cada clic
     intencional lleva su propio sufijo (uuid/tiempo+aleatorio). Si el intento anterior quedó sin respuesta
     (pudo llegar al servidor), el siguiente clic reusa la misma clave para no duplicar. */
  var claveIntento = {};
  function nuevoSufijo() {
    try {
      var c = root.crypto || (typeof crypto !== 'undefined' ? crypto : null);
      if (c && typeof c.randomUUID === 'function') return c.randomUUID();
      if (c && typeof c.getRandomValues === 'function') {
        var a = new Uint32Array(4); c.getRandomValues(a);
        return Array.prototype.map.call(a, function (x) { return ('0000000' + x.toString(36)).slice(-7); }).join('');
      }
    } catch (e) {}
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
  }
  function claveDeClic(base, lock) {
    if (claveIntento[lock]) return claveIntento[lock];
    var k = String(base || lock) + ':' + nuevoSufijo();
    claveIntento[lock] = k;
    return k;
  }
  function cerrarIntento(lock, st) {
    st = String(st);
    if (st !== 'sin_respuesta') delete claveIntento[lock];
  }
  /* b765: si el cuadro se volvió a pintar mientras giraba, el botón original ya no está en pantalla;
     se usa el botón actual del mismo cuadro para quitar el giro. */
  function botonVivo(btn, sel) {
    try {
      if (btn && btn.isConnected === false && root.document) {
        var box = btn.closest ? btn.closest('.etiq-box') : null;
        var id = box && box.getAttribute('data-id');
        var nb = id && root.document.querySelector('.etiq-box[data-id="' + id + '"] ' + sel);
        if (nb) return nb;
      }
    } catch (e) {}
    return btn;
  }
  function click(btn) {
    var box = btn && btn.closest ? btn.closest('.etiq-box') : null;
    if (!box) return decide({ permitted: false, live: false });
    var id = box.getAttribute('data-id') || '';
    var base = box.getAttribute('data-key') || ('print:' + id);
    if (!ok()) { marcar(box.querySelector('.etiq-st'), 'sin_permiso'); return; }
    var lock = 'click:' + id;
    if (!uuidOk(id) || busy[lock]) return;
    busy[lock] = 1;
    var key = claveDeClic(base, lock);
    girar(btn, true, 'Imprimir tickets de clientes');
    marcar(box.querySelector('.etiq-st'), 'espera', true);
    var fin = false;
    var wd = setTimeout(function () {
      if (fin) return;
      fin = true;
      busy[lock] = 0;
      girar(botonVivo(btn, '.etiq-remote'), false, 'Imprimir tickets de clientes');
      marcar(box.querySelector('.etiq-st'), 'sin_respuesta', false);
    }, 60000);
    seguro(post('etiq_enqueue', { ov_id: id, idempotency_key: key }).then(function (r) {
      return vigilar(r, function (st, vivo, motivo) { if (!fin) marcar(box.querySelector('.etiq-st'), st, vivo, motivo); });
    })).then(function (st) {
      clearTimeout(wd);
      busy[lock] = 0;
      if (fin) {
        /* llegó tarde: solo se informa si el resultado es definitivo */
        var s2 = String(st);
        if (s2 === 'aceptado_cups' || s2 === 'error_envio' || s2 === 'ambiguo') { cerrarIntento(lock, s2); marcar(box.querySelector('.etiq-st'), st, false); }
        return null;
      }
      fin = true;
      cerrarIntento(lock, st);
      return despues(st, botonVivo(btn, '.etiq-remote'), 'Imprimir tickets de clientes', box.querySelector('.etiq-st'), box.querySelector('.etiq-count'), { ov_id: id });
    });
  }
  function blocked(btn, state) {
    var box = btn && btn.closest ? btn.closest('.etiq-box') : null;
    var d = decide({ permitted: !!(box && box.getAttribute('data-ok') === '1' && ok()), live: false, sameKey: false, forbidden: false });
    d.state = state;
    if (box) paint(box, d);
    return d;
  }
  function pdf(btn) {
    var box = btn && btn.closest ? btn.closest('.etiq-box') : null;
    var o = box ? CACHE[box.getAttribute('data-id')] : null;
    if (!o || !root.MCDymo || typeof root.MCDymo.abrir !== 'function') {
      try { root.alert('El PDF de etiquetas no está disponible en esta pantalla.'); } catch (e) {}
      return;
    }
    var items = o.lineas.map(function (l) {
      return { sku: l.sku, nombre: l.nombre, qty: l.qty, ov: o.order_number, copias: 1 };
    });
    if (!items.length) {
      try { root.alert('No hay líneas para etiquetar.'); } catch (e2) {}
      return;
    }
    root.MCDymo.abrir('despacho', items, 'Etiquetas clientes · ' + o.order_number);
  }
  function replaceBox(box, html) {
    if (!box || !box.parentNode || !root.document) return;
    var wrap = root.document.createElement('div');
    wrap.innerHTML = html;
    if (wrap.firstChild) box.parentNode.replaceChild(wrap.firstChild, box);
  }
  function pair(btn) {
    var box = btn && btn.closest ? btn.closest('.etiq-box') : null;
    if (!box) return;
    var vinc = box.className.indexOf('etiq-vinc') >= 0;
    var id = box.getAttribute('data-id') || '';
    if (!ok()) {
      if (vinc) replaceBox(box, impresionHtml({ state: 'sin_permiso' }));
      else paint(box, { state: 'sin_permiso', physically_printed: false });
      return;
    }
    post('etiq_pair_begin', {}).then(function (r) {
      var sel = vinc ? '.etiq-vinc' : '.etiq-box[data-id="' + id + '"]';
      var host = (root.document && root.document.querySelector(sel)) || box;
      var err = r && r.error ? String(r.error) : '';
      var codigo = r && r.etiq === 1 && r.physically_printed === false && r.code && String(r.code) !== 'sin_permiso' ? String(r.code) : '';
      var malo = !codigo || /operaci[oó]n no v[aá]lida/i.test(err);
      if (vinc) {
        var st = r && r.code === 'sin_permiso' && !codigo ? 'sin_permiso' : (malo ? 'servicio_no_publicado' : 'aviso');
        replaceBox(host, impresionHtml({ state: st, code: malo ? '' : codigo }));
        return;
      }
      if (malo) { paint(host, { state: 'servicio_no_publicado', physically_printed: false }); return; }
      paint(host, { state: 'aviso', physically_printed: false, code: codigo });
    });
  }
  var MAXC = 20;
  var SEL = null;
  function filasOv(cur) {
    var lines = cur && cur.lineas || [];
    return lines.filter(function (l) {
      return l && l.item_type !== 'service' && l.product_id && uuidOk(l.id) && Number(l.quantity) > 0;
    }).map(function (l) {
      return { id: String(l.id), sku: String(l.sku || ''), nombre: String(l.nombre || l.description || ''), qty: Math.max(1, Math.round(Number(l.quantity) || 1)), tickets: 1, on: true };
    });
  }
  function totalTickets(rows) {
    var n = 0;
    (rows || []).forEach(function (r) { if (r.on && r.tickets > 0) n += r.tickets; });
    return n;
  }
  function unaPorUnidad(rows) {
    (rows || []).forEach(function (r) { if (r.on) r.tickets = Math.max(1, r.qty); });
    return rows;
  }
  function trozos(n) {
    var out = [], left = Math.max(0, Math.floor(Number(n) || 0));
    while (left > 0) { var c = Math.min(MAXC, left); out.push(c); left -= c; }
    return out;
  }
  function pintarModal() {
    if (!SEL || !root.document) return;
    cssTag();
    var box = root.document.getElementById('etiq-mod');
    if (!box) { box = root.document.createElement('div'); box.id = 'etiq-mod'; box.className = 'etiq-mod'; root.document.body.appendChild(box); }
    var rows = SEL.rows.map(function (r, i) {
      return '<div class="etiq-row"' + (SEL.focus === r.id ? ' style="background:#13283a;border-radius:8px;padding:8px"' : '') + '>' +
        '<input type="checkbox"' + (r.on ? ' checked' : '') + ' onchange="MCEtiq.tixOn(' + i + ',this.checked)">' +
        '<div class="nm"><b>' + esc(r.sku) + '</b><span>' + esc(r.nombre) + ' · pedido ' + r.qty + '</span></div>' +
        '<div class="etiq-step"><button type="button" onclick="MCEtiq.tixN(' + i + ',-1)">−</button>' +
        '<input inputmode="numeric" value="' + r.tickets + '" onchange="MCEtiq.tixSet(' + i + ',this.value)">' +
        '<button type="button" onclick="MCEtiq.tixN(' + i + ',1)">+</button></div></div>';
    }).join('');
    var tot = totalTickets(SEL.rows);
    box.innerHTML = '<div class="etiq-sheet"><div style="display:flex;gap:8px;align-items:center"><b>Imprimir etiquetas</b></div>' +
      '<div class="etiq-meta">' + esc(SEL.num) + '</div>' +
      '<button type="button" class="chip" onclick="MCEtiq.porUnidad()">Una por unidad</button>' +
      (rows || '<div class="etiq-st">No hay productos para etiquetar.</div>') +
      '<div class="etiq-foot"><b>Total ' + tot + (tot === 1 ? ' etiqueta' : ' etiquetas') + '</b>' +
      '<button type="button" class="chip" onclick="MCEtiq.cerrar()">Cancelar</button>' +
      '<button type="button" class="cbz-btn etiq-go" onclick="MCEtiq.enviar()"' + (tot ? '' : ' disabled') + '>Imprimir</button></div>' +
      '<div class="etiq-help">No cambia la cantidad de la orden ni el stock.</div></div>';
  }
  function elegir(cur, focus) {
    if (!ok() || !cur || !cur.orden || cur.orden.is_quote || cur.orden.is_cancelled || !uuidOk(cur.orden.id)) return;
    var rows = filasOv(cur);
    SEL = { id: String(cur.orden.id), num: String(cur.orden.order_number || ''), rows: rows, focus: focus ? String(focus) : '', nonce: nuevoSufijo() };
    pintarModal();
  }
  function tixOn(i, on) { if (!SEL || !SEL.rows[i]) return; SEL.rows[i].on = !!on; if (on && !(SEL.rows[i].tickets > 0)) SEL.rows[i].tickets = 1; pintarModal(); }
  function tixN(i, d) { if (!SEL || !SEL.rows[i]) return; var r = SEL.rows[i]; r.tickets = Math.max(1, Math.min(999, (r.tickets || 1) + d)); r.on = true; pintarModal(); }
  function tixSet(i, v) { if (!SEL || !SEL.rows[i]) return; var n = entero(v, 1, 999); if (n == null) { pintarModal(); return; } SEL.rows[i].tickets = n; SEL.rows[i].on = true; pintarModal(); }
  function porUnidad() { if (!SEL) return; unaPorUnidad(SEL.rows); pintarModal(); }
  function cerrar() { SEL = null; var b = root.document && root.document.getElementById('etiq-mod'); if (b && b.remove) b.remove(); }
  function enviar() {
    if (!ok() || !SEL) return;
    var sel = SEL, rows = sel.rows.filter(function (r) { return r.on && r.tickets > 0; });
    if (!rows.length) return;
    cerrar();
    var host = root.document && root.document.getElementById('etiq-toda');
    marcar(host, 'espera', true);
    var jobs = [];
    rows.forEach(function (r) { trozos(r.tickets).forEach(function (c, i) { jobs.push({ line_id: r.id, copies: c, part: i }); }); });
    var k = 0;
    function sig() {
      if (k >= jobs.length) { marcar(host, 'en_cola'); return; }
      var j = jobs[k++];
      var key = 'tix:' + sel.id + ':' + j.line_id + ':' + j.copies + ':' + j.part + ':' + sel.nonce;
      seguro(post('etiq_enqueue', { ov_id: sel.id, line_id: j.line_id, copies: j.copies, qty_etiqueta: 1, idempotency_key: key }).then(function (r) {
        return vigilar(r, function (st, vivo, motivo) { marcar(host, st, vivo, motivo); });
      })).then(function (st) {
        var motivo = st && typeof st === 'object' ? st.motivo : '';
        st = String(st);
        if (st === 'sin_permiso' || st === 'entrada_rechazada' || st === 'servicio_no_publicado' || st === 'ov_ajena' || st === 'nada_que_imprimir' || st === 'sin_respuesta') { marcar(host, st, false, motivo); return; }
        sig();
      });
    }
    sig();
  }
  root.MCEtiq = {
    LIVE: false,
    gatewayOpen: gatewayOpen,
    PERM: PERM,
    CSS: CSS,
    permisos: permisos,
    ok: ok,
    panel: panel,
    impresion: impresion,
    ov: ov,
    toda: toda,
    prod: prod,
    directo: directo,
    ver: ver,
    verOv: verOv,
    leerCuenta: leerCuenta,
    estadoRes: estadoRes,
    decide: decide,
    interpret: interpret,
    texto: texto,
    boxHtml: boxHtml,
    click: click,
    retry: function (btn) { return blocked(btn, 'servicio_no_publicado'); },
    reprint: function (btn) { return blocked(btn, 'servicio_no_publicado'); },
    pdf: pdf,
    pair: pair,
    norm: norm,
    filasOv: filasOv,
    totalTickets: totalTickets,
    unaPorUnidad: unaPorUnidad,
    trozos: trozos,
    elegir: elegir,
    tixOn: tixOn,
    tixN: tixN,
    tixSet: tixSet,
    porUnidad: porUnidad,
    cerrar: cerrar,
    enviar: enviar
  };
})(typeof window !== 'undefined' ? window : globalThis);
