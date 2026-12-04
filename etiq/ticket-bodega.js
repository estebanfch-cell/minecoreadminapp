/* b770: «Imprimir ticket de bodega» (PDF de MCLbl.bodega en el trabajo). /* b769: «Imprimir ticket de bodega» 57×102 (rollo izquierdo del Twin Turbo de bodega) por la misma cola y puente que la hoja de destino.
   Permiso por usuario ~prep.e.ticket_bodega=1 (apagado por defecto; el servidor lo valida otra vez).
   Lugares: ficha del producto, tarjeta de Inventario y menú ⋯ de cada producto en «Recibir packing list».
   Antes de enviar pregunta cuántos tickets (1 por defecto). Contador = tickets de trabajos que CUPS aceptó (accepted_by_cups), mismo criterio que Clientes. */
(function (root) {
  var TXT = 'Imprimir ticket de bodega';
  var MAX = 20;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ok() {
    try {
      var p = root.getProfile ? root.getProfile() : null;
      if (!p || p.rol === 'cliente' || p.rol === 'proveedor') return false;
      var m = p.modulos;
      if (typeof m === 'string') m = m.split(',');
      m = Array.isArray(m) ? m.map(function (x) { return String(x).trim(); }) : [];
      return m.indexOf('~prep.e.ticket_bodega=1') >= 0;
    } catch (e) { return false; }
  }
  function css() {
    if (root.document.getElementById('tb-css')) return;
    var s = root.document.createElement('style');
    s.id = 'tb-css';
    s.textContent = '.tb-ov{position:fixed;inset:0;background:rgba(0,0,0,.68);z-index:10050;display:flex;align-items:center;justify-content:center;padding:12px}' +
      '.tb-dlg{background:#0f1a26;border:1px solid #2a3a4c;border-radius:12px;padding:14px;width:100%;max-width:360px;color:#e6edf5;box-sizing:border-box}' +
      '.tb-dlg h4{margin:0 0 6px;font-size:16px}.tb-prod{font-size:13px;color:#bcd0e4;margin-bottom:10px;word-break:break-word}' +
      '.tb-q{display:flex;align-items:center;gap:8px;margin:6px 0 10px}.tb-q input{width:80px;font-size:18px;text-align:center;padding:6px;border-radius:8px;border:2px solid #f0a020;background:#0b1420;color:#fff}' +
      '.tb-q button{width:38px;height:38px;font-size:20px;border-radius:8px;border:1px solid #2a3a4c;background:#16263a;color:#fff}' +
      '.tb-acts{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}.tb-st{min-height:18px;font-size:12.5px;margin-top:8px}.tb-st.bad{color:#ff8a80}.tb-st.warn{color:#f0c040}' +
      '.tb-cnt{font-size:12px;color:#9fc3e8;margin-top:4px}.tb-menu{position:absolute;z-index:10040;background:#0f1a26;border:1px solid #2a3a4c;border-radius:10px;padding:6px;box-shadow:0 6px 20px rgba(0,0,0,.5)}' +
      '.tb-menu button{display:block;width:100%;text-align:left;white-space:nowrap}' +
      '.tb-more{border:1px solid #2a3a4c;background:transparent;color:#bcd0e4;border-radius:8px;padding:0 8px;font-size:16px;line-height:22px;margin-left:6px;cursor:pointer;flex:0 0 auto}' +
      '.pk-nm .tb-more{align-self:flex-start}' +
      '.tb-inline{display:block;font-size:11.5px;color:#9fc3e8;margin-top:3px}' +
      '@keyframes tbsp{to{transform:rotate(360deg)}}.tb-spin{display:inline-block;width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:tbsp .7s linear infinite;vertical-align:-2px}';
    root.document.head.appendChild(s);
  }
  function post(op, extra, ms) {
    if (typeof root.MCpost !== 'function') return Promise.resolve(null);
    var p = { action: 'ventas', op: op };
    try { p.user = root.getUserName ? root.getUserName() : ''; p.pin = root.getPin ? root.getPin() : ''; } catch (e) {}
    if (extra) for (var k in extra) p[k] = extra[k];
    var call;
    try { call = Promise.resolve(root.MCpost(p)).catch(function () { return null; }); } catch (e2) { return Promise.resolve(null); }
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; resolve({ ok: false, __timeout: true }); } }, ms || 30000);
      call.then(function (r) { if (done) return; done = true; clearTimeout(t); resolve(r); });
    });
  }
  function nuevoSufijo() {
    try {
      var c = root.crypto;
      if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    } catch (e) {}
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }
  var claveIntento = {}; /* b765: clave única por clic; se reusa solo si el intento anterior quedó sin respuesta */
  function clave(lock, n) {
    if (claveIntento[lock]) return claveIntento[lock];
    claveIntento[lock] = 'tb:' + lock + ':' + n + ':' + nuevoSufijo();
    return claveIntento[lock];
  }
  function estado(r) {
    if (!r || typeof r !== 'object' || r.__timeout) return 'sin_respuesta';
    var err = String(r.error || '') + ' ' + String(r.code || '');
    if (/sin_permiso|no tiene permiso/i.test(err)) return 'sin_permiso';
    if (/entrada_rechazada/i.test(err)) return 'entrada_rechazada';
    if (/no encontrado/i.test(err)) return 'no_encontrado';
    if (/operaci[oó]n no v[aá]lida|op desconocida/i.test(err)) return 'servicio_no_publicado';
    if (r.ticket_bodega !== 1 || !r.ok) return 'servicio_no_publicado';
    var st = r.job && r.job.status;
    if (st === 'accepted_by_cups') return 'aceptado_cups';
    if (st === 'send_error') return 'error_envio';
    if (st === 'ambiguous') return 'ambiguo';
    if (st === 'held') return 'retenido';
    if (st === 'queued' || st === 'claimed') return 'en_cola';
    return 'servicio_no_publicado';
  }
  function texto(st, n) {
    var pl = n > 1;
    if (st === 'aceptado_cups') return pl ? 'Enviados a impresora' : 'Enviado a impresora';
    if (st === 'en_cola') return 'En cola';
    if (st === 'espera') return 'Enviando…';
    if (st === 'ambiguo') return 'Sin confirmar';
    if (st === 'retenido') return 'Retenido. No vuelvas a pulsar: el trabajo ya está guardado.';
    if (st === 'sin_permiso') return 'Tu usuario no tiene el permiso para imprimir ticket de bodega.';
    if (st === 'no_encontrado') return 'Producto no encontrado. No se imprimió nada.';
    if (st === 'entrada_rechazada') return 'Error: el servidor rechazó la solicitud. No se imprimió nada.';
    if (st === 'error_envio') return 'Error: la impresora no aceptó el trabajo. Revisa que la DYMO esté encendida y con papel.';
    if (st === 'sin_respuesta') return 'Sin respuesta del servidor. Espera un momento y revisa antes de volver a pulsar: puede que sí se haya enviado.';
    if (st === 'servicio_no_publicado') return 'Error: el servicio de impresión no respondió bien. No se imprimió nada.';
    return '';
  }
  function tono(st) {
    if (/sin_permiso|no_encontrado|entrada_rechazada|error_envio|servicio_no_publicado/.test(st)) return 'bad';
    if (/ambiguo|retenido|sin_respuesta/.test(st)) return 'warn';
    return '';
  }
  function seguir(jobId, pintar) {
    var n = 0, t0 = Date.now();
    return new Promise(function (resolve) {
      function tick() {
        n += 1;
        post('ticket_bodega_status', { job_id: jobId }, 15000).then(function (r) {
          var st = estado(r);
          if (st === 'aceptado_cups' || st === 'error_envio' || st === 'ambiguo' || st === 'retenido' || n >= 15 || Date.now() - t0 > 45000) {
            resolve(st === 'aceptado_cups' || st === 'error_envio' || st === 'ambiguo' ? st : (st === 'retenido' ? st : 'en_cola'));
            return;
          }
          pintar('en_cola');
          setTimeout(tick, 2000);
        });
      }
      setTimeout(tick, 2000);
    });
  }
  function ident(o) { return o.product_id ? { product_id: String(o.product_id) } : { sku: String(o.sku || '') }; }
  function llave(o) { return String(o.product_id || o.sku || ''); }
  function pedirCuenta(o, cb) {
    return post('ticket_bodega_cuenta', ident(o), 15000).then(function (r) {
      if (r && r.ok && r.ticket_bodega === 1 && typeof r.enviadas === 'number') { cb(r.enviadas); return r.enviadas; }
      return null;
    });
  }
  var busy = {};
  function cerrarDlg() { var d = root.document.getElementById('tb-ov'); if (d) d.remove(); }
  function abrir(o) {
    if (!ok()) return;
    css();
    cerrarMenu();
    cerrarDlg();
    o = o || {};
    var ov = root.document.createElement('div');
    ov.className = 'tb-ov'; ov.id = 'tb-ov'; ov.setAttribute('role', 'dialog');
    var nom = [o.sku, o.nombre].filter(Boolean).join(' · ');
    ov.innerHTML = '<div class="tb-dlg"><h4>' + TXT + '</h4><div class="tb-prod">' + esc(nom) + '</div>' +
      '<div class="tb-q"><span>¿Cuántos tickets?</span><button type="button" data-d="-1" aria-label="Menos">−</button>' +
      '<input id="tb-n" type="number" inputmode="numeric" min="1" max="' + MAX + '" step="1" value="1"><button type="button" data-d="1" aria-label="Más">＋</button></div>' +
      '<div class="tb-cnt" id="tb-cnt"></div><div class="tb-st" id="tb-st"></div>' +
      '<div class="tb-acts" style="margin-top:10px"><button type="button" class="cbz-btn-sec" id="tb-cancel">Cancelar</button>' +
      '<button type="button" class="cbz-btn" id="tb-go">' + TXT + '</button></div></div>';
    root.document.body.appendChild(ov);
    var inp = ov.querySelector('#tb-n');
    ov.addEventListener('click', function (ev) { if (ev.target === ov && !busy[llave(o)]) cerrarDlg(); });
    [].forEach.call(ov.querySelectorAll('.tb-q button'), function (b) {
      b.onclick = function () { var v = (parseInt(inp.value, 10) || 1) + (+b.getAttribute('data-d')); inp.value = Math.max(1, Math.min(MAX, v)); };
    });
    ov.querySelector('#tb-cancel').onclick = function () { if (!busy[llave(o)]) cerrarDlg(); };
    ov.querySelector('#tb-go').onclick = function () { enviar(o, ov); };
    pedirCuenta(o, function (n) { var c = root.document.getElementById('tb-cnt'); if (c) c.textContent = 'Enviados a impresora: ' + n; });
    setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) {} }, 50);
  }
  function marcar(ov, st, vivo, n) {
    var el = ov && ov.querySelector('#tb-st');
    if (!el) return;
    el.className = 'tb-st ' + tono(st);
    var t = texto(st, n);
    el.innerHTML = (vivo ? '<span class="tb-spin"></span> ' : '') + esc(t);
  }

  function cargarProd(o) {
    if (o && o.product_id) {
      return post('prod_get', { id: o.product_id }, 20000).then(function (r) {
        if (!r || r.ok === false || !(r.producto || r.sku || r.name)) throw new Error((r && r.error) || 'Producto no encontrado');
        return r;
      });
    }
    return post('prod_list', { q: o.sku, limit: 20, slim: 1, f: { estado: 'todos' } }, 20000).then(function (r) {
      var p = ((r && r.productos) || []).filter(function (x) { return x.sku === o.sku; })[0];
      if (!p) throw new Error('Producto ' + (o.sku || '') + ' no encontrado');
      return post('prod_get', { id: p.id }, 20000).then(function (r2) {
        if (!r2 || r2.ok === false || !(r2.producto || r2.sku || r2.name)) throw new Error((r2 && r2.error) || 'Producto no encontrado');
        return r2;
      });
    });
  }
  function armarPdf(o) {
    if (!(root.MCLblUI && typeof root.MCLblUI.bodegaPdfB64 === 'function')) return Promise.reject(new Error('MCLblUI'));
    return cargarProd(o).then(function (r) { return root.MCLblUI.bodegaPdfB64(r); });
  }
  function enviar(o, ov) {
    var lock = llave(o);
    if (!lock || busy[lock]) return;
    var inp = ov.querySelector('#tb-n');
    var n = Math.max(1, Math.min(MAX, parseInt(inp.value, 10) || 1));
    inp.value = n;
    busy[lock] = 1;
    var go = ov.querySelector('#tb-go');
    go.disabled = true;
    go.innerHTML = '<span class="tb-spin"></span> Enviando…';
    marcar(ov, 'espera', true, n);
    var fin = false;
    var wd = setTimeout(function () { if (!fin) { fin = true; busy[lock] = 0; restaurar(ov); marcar(ov, 'sin_respuesta', false, n); } }, 60000);
    var body = ident(o);
    body.copies = n;
    body.idempotency_key = clave(lock, n);
    armarPdf(o).then(function (b64) {
      if (!b64) throw new Error('PDF');
      body.pdf_b64 = b64;
      return post('ticket_bodega_enqueue', body, 30000);
    }).then(function (r) {
      var st = estado(r);
      var jobId = r && r.job && r.job.id;
      if (st === 'en_cola' && jobId) return seguir(jobId, function (s) { if (!fin) marcar(ov, s, true, n); });
      return st;
    }).catch(function () { return 'sin_respuesta'; }).then(function (st) {
      clearTimeout(wd);
      busy[lock] = 0;
      if (st !== 'sin_respuesta') delete claveIntento[lock];
      if (fin) return;
      fin = true;
      restaurar(ov);
      marcar(ov, st, false, n);
      if (st === 'aceptado_cups') pedirCuenta(o, function (c) {
        var el = root.document.getElementById('tb-cnt'); if (el) el.textContent = 'Enviados a impresora: ' + c;
        pintarInline(lock, c);
      });
    });
  }
  function restaurar(ov) { var go = ov && ov.querySelector('#tb-go'); if (go) { go.disabled = false; go.textContent = TXT; } }
  /* botones en línea */
  function btnHtml(o, extraStyle) {
    if (!ok()) return '';
    var d = esc(JSON.stringify({ product_id: o.product_id || '', sku: o.sku || '', nombre: o.nombre || '' }));
    return '<button type="button" class="chip tb-btn" data-tb="' + d + '" data-tb-k="' + esc(llave(o)) + '" style="' + (extraStyle || '') + '" onclick="event.stopPropagation();MCTicketBodega.desdeBoton(this)">' + TXT + '</button>';
  }
  function desdeBoton(b) { try { abrir(JSON.parse(b.getAttribute('data-tb'))); } catch (e) {} }
  function pintarInline(lock, c) {
    [].forEach.call(root.document.querySelectorAll('[data-tb-k]'), function (b) {
      if (b.getAttribute('data-tb-k') !== lock) return;
      var n = b.parentNode && b.parentNode.querySelector('.tb-inline');
      if (!n) { n = root.document.createElement('span'); n.className = 'tb-inline'; b.parentNode.insertBefore(n, b.nextSibling); }
      n.textContent = 'Tickets de bodega enviados a impresora: ' + c;
    });
  }
  /* menú ⋯ por producto (Recibir packing list) */
  function cerrarMenu() { var m = root.document.getElementById('tb-menu'); if (m) m.remove(); }
  function menuHtml(o) {
    if (!ok()) return '';
    var d = esc(JSON.stringify({ product_id: o.product_id || '', sku: o.sku || '', nombre: o.nombre || '' }));
    return '<button type="button" class="tb-more" aria-label="Más opciones" title="Más opciones" data-tb="' + d + '" onclick="event.stopPropagation();MCTicketBodega.menu(this)">⋯</button>';
  }
  function menu(b) {
    css();
    cerrarMenu();
    var m = root.document.createElement('div');
    m.className = 'tb-menu'; m.id = 'tb-menu';
    m.innerHTML = '<button type="button" class="chip" data-tb="' + esc(b.getAttribute('data-tb')) + '" onclick="event.stopPropagation();MCTicketBodega.desdeBoton(this)">' + TXT + '</button>';
    root.document.body.appendChild(m);
    var r = b.getBoundingClientRect();
    var left = Math.min(root.innerWidth - m.offsetWidth - 8, Math.max(8, r.right - m.offsetWidth));
    m.style.left = (left + root.scrollX) + 'px';
    m.style.top = (r.bottom + 4 + root.scrollY) + 'px';
    setTimeout(function () { root.document.addEventListener('click', cerrarMenu, { once: true }); }, 0);
  }
  root.MCTicketBodega = { ok: ok, abrir: abrir, btnHtml: btnHtml, desdeBoton: desdeBoton, menuHtml: menuHtml, menu: menu, _estado: estado, _texto: texto };
})(typeof window !== 'undefined' ? window : globalThis);
