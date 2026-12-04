/* MD-50: Imprimir hoja de destino (encomienda) en Preparar orden.
   Interruptor por usuario ~prep.e.hoja_dest=1 (apagado por defecto).
   PDF A4 retrato, sin precios. No envía trabajo a la impresora remota. */
(function (root) {
  'use strict';
  var PERM = 'prep.e.hoja_dest';
  /* Identidad ya usada en el portal / PDFs / privacidad.html / soporte.html. No inventar. */
  var REMITENTE = {
    nombre: 'Minecore S.A.S.',
    ruc: '1793194965001',
    direccion: 'Calle Alpallana E7-212 y Diego de Almagro',
    ciudad: 'Quito, Pichincha, 170518 Ecuador',
    telefono: '+593 99 726 3425',
    web: 'www.minecore.ec'
  };
  var LOGO = 'logo-login.png';

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function ok() {
    try { return typeof root.MCcan === 'function' && !!root.MCcan(PERM); } catch (e) { return false; }
  }
  function post(op, extra, ms) {
    if (typeof root.MCpost !== 'function') return Promise.reject(new Error('Sin conexión'));
    var p = { action: 'ventas', op: op };
    try {
      p.user = root.getUserName ? root.getUserName() : '';
      p.pin = root.getPin ? root.getPin() : '';
    } catch (e) {}
    if (extra) for (var k in extra) p[k] = extra[k];
    var call = Promise.resolve(root.MCpost(p));
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () {
        if (!done) { done = true; reject(new Error('Sin respuesta')); }
      }, ms || 20000);
      call.then(function (r) {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(r);
      }, function (e) {
        if (done) return;
        done = true;
        clearTimeout(t);
        reject(e);
      });
    });
  }
  function boton(o) {
    if (!ok() || !o) return '';
    var id = o.so || o.id || '';
    var ov = o.order_number || o.num || '';
    if (!id && !ov) return '';
    return '<div class="hd-box" style="margin:10px 0">' +
      '<div class="etiq-acts" style="display:flex;flex-wrap:wrap;gap:8px;align-items:stretch">' +
      '<button type="button" class="chip hd-btn" style="flex:1 1 100%;max-width:100%;min-height:40px;box-sizing:border-box;text-align:center;white-space:normal;line-height:1.25;padding:8px 12px" ' +
      'onclick="MCHojaDest.abrir(this)" data-so="' + esc(id) + '" data-ov="' + esc(ov) + '">Imprimir hoja de destino</button>' +
      '</div></div>';
  }
  function val(id) {
    var el = root.document.getElementById(id);
    return el ? String(el.value || '').trim() : '';
  }
  function setVal(id, v) {
    var el = root.document.getElementById(id);
    if (el) el.value = v == null ? '' : String(v);
  }
  function close() {
    var m = root.document.getElementById('hd-mod');
    if (m) m.remove();
  }
  function abrir(btn) {
    if (!ok()) return;
    var so = (btn && btn.getAttribute && btn.getAttribute('data-so')) || '';
    var ov = (btn && btn.getAttribute && btn.getAttribute('data-ov')) || '';
    close();
    var d = root.document.createElement('div');
    d.id = 'hd-mod';
    d.className = 'hd-mod';
    d.style.cssText = 'position:fixed;inset:0;z-index:9600;background:rgba(5,10,16,.86);overflow:auto;padding:12px;box-sizing:border-box';
    d.innerHTML = '<div class="hd-sheet" style="max-width:520px;width:100%;margin:0 auto;background:#111a26;color:#e8eef6;border:1px solid #2a3d52;border-radius:12px;padding:14px;box-sizing:border-box">' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:16px">Hoja de destino</b>' +
      '<button type="button" class="chip" style="margin-left:auto;min-height:40px" onclick="MCHojaDest.cerrar()">Cerrar</button></div>' +
      '<div id="hd-st" class="cbz-muted" style="margin:8px 0;font-size:12.5px">Cargando datos de la OV…</div>' +
      '<label class="cbz-muted" style="display:block;font-size:12px;margin-top:8px">Nombre del destinatario' +
      '<input class="uinput" id="hd-nombre" style="width:100%;box-sizing:border-box;margin-top:4px" autocomplete="name"></label>' +
      '<label class="cbz-muted" style="display:block;font-size:12px;margin-top:8px">Cédula / RUC' +
      '<input class="uinput" id="hd-cedula" style="width:100%;box-sizing:border-box;margin-top:4px" inputmode="numeric"></label>' +
      '<label class="cbz-muted" style="display:block;font-size:12px;margin-top:8px">Teléfono' +
      '<input class="uinput" id="hd-tel" style="width:100%;box-sizing:border-box;margin-top:4px" inputmode="tel"></label>' +
      '<label class="cbz-muted" style="display:block;font-size:12px;margin-top:8px">Lugar de destino' +
      '<textarea class="uinput" id="hd-lugar" rows="3" style="width:100%;box-sizing:border-box;margin-top:4px;min-height:72px;resize:vertical"></textarea></label>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' +
      '<label class="cbz-muted" style="flex:1 1 140px;font-size:12px">OC del cliente' +
      '<input class="uinput" id="hd-po" style="width:100%;box-sizing:border-box;margin-top:4px"></label>' +
      '<label class="cbz-muted" style="flex:0 1 90px;font-size:12px">Caja n.º' +
      '<input class="uinput" id="hd-caja-n" type="number" min="1" value="1" style="width:100%;box-sizing:border-box;margin-top:4px;min-height:40px"></label>' +
      '<label class="cbz-muted" style="flex:0 1 90px;font-size:12px">de' +
      '<input class="uinput" id="hd-caja-m" type="number" min="1" value="1" style="width:100%;box-sizing:border-box;margin-top:4px;min-height:40px"></label>' +
      '</div>' +
      '<div class="cbz-muted" style="font-size:11.5px;margin-top:6px">Si «de» es mayor que 1, se genera una hoja por cada caja (1 de M, 2 de M, …). Sin precios.</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' +
      '<button type="button" class="cbz-btn hd-go" style="flex:1 1 100%;min-height:44px;box-sizing:border-box;white-space:normal;line-height:1.25;padding:8px 12px" id="hd-go" onclick="MCHojaDest.imprimir()">Generar PDF de la hoja de destino</button>' +
      '</div>' +
      '<input type="hidden" id="hd-so" value="' + esc(so) + '">' +
      '<input type="hidden" id="hd-ov" value="' + esc(ov) + '">' +
      '</div>';
    root.document.body.appendChild(d);
    d.addEventListener('click', function (ev) { if (ev.target === d) close(); });
    cargar(so, ov);
  }
  function st(msg, bad) {
    var el = root.document.getElementById('hd-st');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = bad ? '#ff9a9a' : '#8fa3b8';
  }
  function cargar(so, ov) {
    var extra = {};
    if (/^[0-9a-f-]{36}$/i.test(so)) extra.id = so;
    else extra.order_number = ov || so;
    post('hoja_destino', extra).then(function (r) {
      if (!r || r.ok === false) {
        st((r && (r.error || r.message)) || 'No se pudieron cargar los datos de la OV.', true);
        return;
      }
      setVal('hd-nombre', r.nombre);
      setVal('hd-cedula', r.cedula);
      setVal('hd-tel', r.telefono);
      setVal('hd-lugar', r.lugar);
      setVal('hd-po', r.po);
      if (r.ov) setVal('hd-ov', r.ov);
      var m = parseInt(r.cajas, 10);
      if (m > 1) {
        setVal('hd-caja-n', '1');
        setVal('hd-caja-m', String(m));
      }
      st('Revisa el destinatario. Puedes editarlo si la encomienda va a otra persona. OV ' + (r.ov || ov || '') + '.');
    }).catch(function (e) {
      st((e && e.message) || 'No se pudieron cargar los datos de la OV.', true);
    });
  }
  function entero(v, min) {
    var n = parseInt(v, 10);
    if (!isFinite(n) || n < min) return min;
    return n;
  }
  function logoData() {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var c = root.document.createElement('canvas');
          c.width = img.naturalWidth || 640;
          c.height = img.naturalHeight || 118;
          c.getContext('2d').drawImage(img, 0, 0);
          resolve({ url: c.toDataURL('image/png'), w: c.width, h: c.height });
        } catch (e) { resolve(null); }
      };
      img.onerror = function () { resolve(null); };
      img.src = LOGO + (LOGO.indexOf('?') >= 0 ? '' : '?v=756');
    });
  }
  function loadJsPDF() {
    if (typeof root.mcPlanillaLoadJsPDF === 'function') return root.mcPlanillaLoadJsPDF();
    if (root.jspdf && root.jspdf.jsPDF) return Promise.resolve(root.jspdf.jsPDF);
    return Promise.reject(new Error('No se pudo cargar el generador de PDF'));
  }
  function dibujar(doc, d, logo) {
    var W = 210, H = 297, M = 16;
    var y = 14;
    if (logo && logo.url) {
      var lw = 78, lh = lw * ((logo.h || 118) / (logo.w || 640));
      doc.addImage(logo.url, 'PNG', (W - lw) / 2, y, lw, lh);
      y += lh + 6;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(20, 30, 45);
    doc.text('HOJA DE DESTINO', W / 2, y + 6, { align: 'center' });
    y += 12;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(60, 70, 80);
    doc.text('Para encomienda / courier', W / 2, y, { align: 'center' });
    y += 8;
    /* OV + caja */
    doc.setFillColor(240, 244, 248);
    doc.roundedRect(M, y, W - 2 * M, 22, 2, 2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(20, 30, 45);
    doc.text('OV ' + (d.ov || '—'), M + 4, y + 9);
    doc.setFontSize(14);
    doc.text('CAJA ' + d.n + ' de ' + d.m, W - M - 4, y + 9, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text(d.po ? ('OC del cliente: ' + d.po) : 'OC del cliente: —', M + 4, y + 17);
    y += 28;
    function caja(titulo, lineas) {
      var h = 8 + lineas.length * 6 + 6;
      doc.setDrawColor(30, 50, 70);
      doc.setLineWidth(0.4);
      doc.roundedRect(M, y, W - 2 * M, h, 2, 2, 'S');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(80, 90, 100);
      doc.text(titulo, M + 4, y + 6);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(11);
      doc.setTextColor(20, 30, 45);
      var ty = y + 13;
      lineas.forEach(function (ln) {
        var rows = doc.splitTextToSize(ln, W - 2 * M - 8);
        rows.forEach(function (r) {
          doc.text(r, M + 4, ty);
          ty += 6;
        });
      });
      y = ty + 6;
      return y;
    }
    caja('REMITENTE', [
      REMITENTE.nombre,
      'RUC ' + REMITENTE.ruc,
      REMITENTE.direccion,
      REMITENTE.ciudad,
      'Tel. ' + REMITENTE.telefono
    ]);
    y += 2;
    var dest = [];
    dest.push(d.nombre || '—');
    if (d.cedula) dest.push('Cédula / RUC ' + d.cedula);
    if (d.telefono) dest.push('Tel. ' + d.telefono);
    var lugar = String(d.lugar || '').split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (!lugar.length) lugar = ['—'];
    dest = dest.concat(lugar);
    caja('DESTINATARIO', dest);
    y += 8;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 110, 120);
    doc.text('Minecore S.A.S.  ·  ' + REMITENTE.web + '  ·  hoja de destino (sin valores)', W / 2, H - 12, { align: 'center' });
  }
  function imprimir() {
    if (!ok()) return;
    var ov = val('hd-ov');
    var d0 = {
      ov: ov,
      po: val('hd-po'),
      nombre: val('hd-nombre'),
      cedula: val('hd-cedula'),
      telefono: val('hd-tel'),
      lugar: val('hd-lugar')
    };
    var n0 = entero(val('hd-caja-n'), 1);
    var m = entero(val('hd-caja-m'), 1);
    if (n0 > m) n0 = 1;
    if (!d0.nombre) { st('Escribe el nombre del destinatario.', true); return; }
    var go = root.document.getElementById('hd-go');
    if (go) { go.disabled = true; go.textContent = 'Generando PDF…'; }
    st('Generando PDF…');
    Promise.all([loadJsPDF(), logoData()]).then(function (pack) {
      var jsPDF = pack[0], logo = pack[1];
      var doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
      for (var n = n0; n <= m; n++) {
        if (n > n0) doc.addPage('a4', 'portrait');
        dibujar(doc, {
          ov: d0.ov, po: d0.po, nombre: d0.nombre, cedula: d0.cedula,
          telefono: d0.telefono, lugar: d0.lugar, n: n, m: m
        }, logo);
      }
      var blob = doc.output('blob');
      var nm = 'Hoja_destino_' + (d0.ov || 'OV') + '_caja_' + n0 + (m > n0 ? '-' + m : '') + '.pdf';
      if (typeof root.MCsaveBlob === 'function') root.MCsaveBlob(blob, nm);
      else {
        var a = root.document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = nm;
        root.document.body.appendChild(a);
        a.click();
        setTimeout(function () { a.remove(); }, 500);
      }
      st('PDF listo: ' + nm + '. No se envió a la impresora.');
      if (go) { go.disabled = false; go.textContent = 'Generar PDF de la hoja de destino'; }
    }).catch(function (e) {
      st((e && e.message) || 'No se pudo generar el PDF.', true);
      if (go) { go.disabled = false; go.textContent = 'Generar PDF de la hoja de destino'; }
    });
  }
  root.MCHojaDest = { ok: ok, boton: boton, abrir: abrir, cerrar: close, imprimir: imprimir, REMITENTE: REMITENTE };
})(typeof window !== 'undefined' ? window : this);
