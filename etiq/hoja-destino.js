/* MD-50 / t2224u / t2228u: hoja de destino = etiqueta DYMO 102×57 mm apaisada (rollo izquierdo).
   Interruptor ~prep.e.hoja_dest=1 (apagado por defecto). Sin precios.
   Destinatario editable, prellenado con la empresa cliente; destinatarios guardados por cliente, con título/alias único.
   Imprime por el puente remoto al Twin Turbo Left; el PDF 57×102 es el respaldo. */
(function (root) {
  'use strict';
  var PERM = 'prep.e.hoja_dest';
  var W = 102, H = 57;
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
      }, ms || 25000);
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
  var destMem = { empresa: { nombre: '', cedula: '', telefono: '', lugar: '' }, recs: [] };
  function close() {
    var m = root.document.getElementById('hd-mod');
    if (m) m.remove();
  }
  function destNorm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function destKey(d) {
    d = d || {};
    return [destNorm(d.nombre).toLowerCase(), destNorm(d.cedula), destNorm(d.telefono), destNorm(d.lugar).toLowerCase()].join('\n');
  }
  function pintarRecs() {
    var sel = root.document.getElementById('hd-rec');
    if (!sel) return;
    var cur = sel.value;
    var html = '<option value="empresa">Empresa</option>';
    var i, r, lab;
    for (i = 0; i < destMem.recs.length; i++) {
      r = destMem.recs[i] || {};
      lab = destNorm(r.titulo) || destNorm(r.nombre) || 'Sin título';
      html += '<option value="' + esc(r.id) + '">' + esc(lab) + '</option>';
    }
    sel.innerHTML = html;
    if (cur && Array.prototype.some.call(sel.options, function (o) { return o.value === cur; })) sel.value = cur;
    else sel.value = 'empresa';
  }
  function elegir(v) {
    var d = null, i;
    if (!v || v === 'empresa') d = destMem.empresa;
    else {
      for (i = 0; i < destMem.recs.length; i++) {
        if (String(destMem.recs[i].id) === String(v)) { d = destMem.recs[i]; break; }
      }
    }
    if (!d) d = destMem.empresa || {};
    setVal('hd-titulo', v && v !== 'empresa' ? (d.titulo || '') : '');
    setVal('hd-nombre', d.nombre);
    setVal('hd-cedula', d.cedula);
    setVal('hd-tel', d.telefono);
    setVal('hd-lugar', d.lugar);
  }
  function esEmpresa(form) {
    return destKey(form) === destKey(destMem.empresa);
  }
  function guardarReceptor(form) {
    if (!form || !form.nombre || esEmpresa(form)) return Promise.resolve();
    if (!form.titulo) {
      st('Escribe un título para guardar este destinatario (p. ej. Erickson Machala).', true);
      return Promise.resolve();
    }
    var extra = { titulo: form.titulo, nombre: form.nombre, cedula: form.cedula, telefono: form.telefono, lugar: form.lugar };
    if (form.receptor_id) extra.receptor_id = form.receptor_id;
    if (/^[0-9a-f-]{36}$/i.test(form.so)) extra.id = form.so;
    else extra.order_number = form.ov || form.so;
    return post('hoja_destino_receptores_upsert', extra).then(function (r) {
      if (!r || r.ok === false) { st((r && (r.error || r.message)) || 'No se pudo guardar el destinatario.', true); return; }
      if (!r.receptor) return;
      var got = r.receptor, i, found = false;
      for (i = 0; i < destMem.recs.length; i++) {
        if (destMem.recs[i].id === got.id) { destMem.recs[i] = got; found = true; break; }
      }
      if (!found) destMem.recs.push(got);
      destMem.recs.sort(function (a, b) {
        return destNorm(a.titulo || a.nombre).localeCompare(destNorm(b.titulo || b.nombre), 'es', { sensitivity: 'base' });
      });
      pintarRecs();
      var sel = root.document.getElementById('hd-rec');
      if (sel && got.id) sel.value = got.id;
    }).catch(function (e) { st((e && e.message) || 'No se pudo guardar el destinatario.', true); });
  }
  function abrir(btn) {
    if (!ok()) return;
    var so = (btn && btn.getAttribute && btn.getAttribute('data-so')) || '';
    var ov = (btn && btn.getAttribute && btn.getAttribute('data-ov')) || '';
    close();
    var d = root.document.createElement('div');
    d.id = 'hd-mod';
    d.style.cssText = 'position:fixed;inset:0;z-index:9600;background:rgba(5,10,16,.86);overflow:auto;padding:12px;box-sizing:border-box';
    d.innerHTML = '<div class="hd-sheet" style="max-width:520px;width:100%;margin:0 auto;background:#111a26;color:#e8eef6;border:1px solid #2a3d52;border-radius:12px;padding:14px;box-sizing:border-box">' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:16px">Hoja de destino</b>' +
      '<button type="button" class="chip" style="margin-left:auto;min-height:40px" onclick="MCHojaDest.cerrar()">Cerrar</button></div>' +
      '<div class="cbz-muted" style="font-size:12px;margin:6px 0">Etiqueta 57×102 mm apaisada · rollo izquierdo (Bodega) del Twin Turbo. Sin precios.</div>' +
      '<div id="hd-st" class="cbz-muted" style="margin:8px 0;font-size:12.5px">Cargando datos de la OV…</div>' +
      '<label class="cbz-muted" style="display:block;font-size:12px;margin-top:8px">Destinatario' +
      '<select class="uinput" id="hd-rec" style="width:100%;box-sizing:border-box;margin-top:4px;min-height:40px" onchange="MCHojaDest.elegir(this.value)">' +
      '<option value="empresa">Empresa</option></select></label>' +
      '<label class="cbz-muted" style="display:block;font-size:12px;margin-top:8px">Título' +
      '<input class="uinput" id="hd-titulo" style="width:100%;box-sizing:border-box;margin-top:4px" placeholder="p. ej. Erickson Machala" autocomplete="off"></label>' +
      '<div class="cbz-muted" style="font-size:11.5px;margin-top:4px">El título es el alias en la lista de este cliente. La misma persona puede tener varios (Machala, Zumba, …). Puedes cambiarlo. Si escribes uno nuevo, se guarda al imprimir o descargar.</div>' +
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
      '<div class="cbz-muted" style="font-size:11.5px;margin-top:6px">Si «de» es mayor que 1, se imprime una etiqueta por cada caja (1 de M, 2 de M, …).</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' +
      '<button type="button" class="cbz-btn" style="flex:1 1 100%;min-height:44px;box-sizing:border-box;white-space:normal;line-height:1.25;padding:8px 12px" id="hd-print" onclick="MCHojaDest.imprimirRemoto()">Imprimir en bodega (rollo izquierdo)</button>' +
      '<button type="button" class="chip" style="flex:1 1 100%;min-height:44px;box-sizing:border-box;white-space:normal;line-height:1.25;padding:8px 12px" id="hd-pdf" onclick="MCHojaDest.descargarPdf()">Descargar PDF (57×102 mm)</button>' +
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
      destMem.empresa = r.empresa || { nombre: r.nombre, cedula: r.cedula, telefono: r.telefono, lugar: r.lugar };
      destMem.recs = Array.isArray(r.receptores) ? r.receptores.slice() : [];
      pintarRecs();
      elegir('empresa');
      setVal('hd-po', r.po);
      destMem.factura = limpio(r.factura);
      if (r.ov) setVal('hd-ov', r.ov);
      var m = parseInt(r.cajas, 10);
      if (m > 1) {
        setVal('hd-caja-n', '1');
        setVal('hd-caja-m', String(m));
      }
      st('Revisa el destinatario. Elige Empresa o un título guardado de este cliente; los campos siguen editables. Si es otra persona o lugar, ponle un título y se guarda al imprimir o descargar. OV ' + (r.ov || ov || '') + '.');
    }).catch(function (e) {
      st((e && e.message) || 'No se pudieron cargar los datos de la OV.', true);
    });
  }
  function limpio(v) {
    var t = String(v == null ? '' : v).trim();
    return (t === '?' || t === '—' || t === '-' || t === '–') ? '' : t;
  }
  function entero(v, min) {
    var n = parseInt(v, 10);
    if (!isFinite(n) || n < min) return min;
    return n;
  }
  function leerForm() {
    var n0 = entero(val('hd-caja-n'), 1);
    var m = entero(val('hd-caja-m'), 1);
    if (n0 > m) n0 = 1;
    return {
      ov: val('hd-ov'),
      so: val('hd-so'),
      po: val('hd-po'),
      factura: destMem.factura || '',
      titulo: val('hd-titulo'),
      receptor_id: (function () {
        var sel = root.document.getElementById('hd-rec');
        var v = sel ? String(sel.value || '') : '';
        return /^[0-9a-f-]{36}$/i.test(v) ? v : '';
      })(),
      nombre: val('hd-nombre'),
      cedula: val('hd-cedula'),
      telefono: val('hd-tel'),
      lugar: val('hd-lugar'),
      n: n0,
      m: m
    };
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
      img.src = LOGO + (LOGO.indexOf('?') >= 0 ? '' : '?v=758');
    });
  }
  function loadJsPDF() {
    if (typeof root.mcPlanillaLoadJsPDF === 'function') return root.mcPlanillaLoadJsPDF();
    if (root.jspdf && root.jspdf.jsPDF) return Promise.resolve(root.jspdf.jsPDF);
    return Promise.reject(new Error('No se pudo cargar el generador de PDF'));
  }
  function fitLines(doc, text, font, style, maxSize, minSize, maxW, maxH) {
    var t = String(text || ''), size = maxSize, lines, lh;
    doc.setFont(font, style);
    while (size >= minSize) {
      doc.setFontSize(size);
      lines = t ? doc.splitTextToSize(t, maxW) : [''];
      lh = size * 0.38;
      if (lines.length * lh <= maxH + 0.05) {
        var wide = false, i;
        for (i = 0; i < lines.length; i++) {
          if (doc.getTextWidth(String(lines[i])) > maxW + 0.05) { wide = true; break; }
        }
        if (!wide) return { size: size, lines: lines, lh: lh };
      }
      size = Math.round((size - 0.15) * 100) / 100;
    }
    doc.setFontSize(minSize);
    return { size: minSize, lines: t ? doc.splitTextToSize(t, maxW) : [''], lh: minSize * 0.38 };
  }
  function dibujar(doc, d, logo) {
    var m = 1.8;
    /* fondo limpio */
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, W, H, 'F');
    var y = 1.4;
    var logoW = 22, logoH = 4.1;
    if (logo && logo.url && logo.w) logoH = logoW * ((logo.h || 118) / (logo.w || 640));
    if (logo && logo.url) {
      try { doc.addImage(logo.url, 'PNG', m, y, logoW, logoH); } catch (e) {}
    }
    var remX = (logo && logo.url) ? m + logoW + 1.6 : m;
    var remW = W - remX - m;
    var remTxt = REMITENTE.nombre + '  ·  RUC ' + REMITENTE.ruc + '  ·  Tel. ' + REMITENTE.telefono;
    var rem = fitLines(doc, remTxt, 'helvetica', 'normal', 5.2, 3.2, remW, 6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(rem.size);
    doc.setTextColor(50, 58, 68);
    var remY = y + Math.max(logoH, rem.lines.length * rem.lh) / 2 + rem.lh * 0.15;
    doc.text(rem.lines, remX, remY);
    y = y + Math.max(logoH, rem.lines.length * rem.lh) + 1.1;
    doc.setDrawColor(180, 188, 196);
    doc.setLineWidth(0.2);
    doc.line(m, y, W - m, y);
    y += 1.2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5);
    doc.setTextColor(90, 98, 108);
    doc.text('DESTINATARIO', m, y + 1.6);
    y += 3.0;
    var footTop = H - 11.2;
    var nameH = Math.max(7, Math.min(14, (footTop - y) * 0.42));
    var name = fitLines(doc, d.nombre || '—', 'helvetica', 'bold', 16, 7, W - 2 * m, nameH);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(name.size);
    doc.setTextColor(16, 24, 36);
    doc.text(name.lines, m, y + name.lh);
    y += name.lines.length * name.lh + 1.0;
    var meta = [];
    if (d.cedula) meta.push('Cédula / RUC ' + d.cedula);
    if (d.telefono) meta.push('Tel. ' + d.telefono);
    var metaTxt = meta.join('   ·   ');
    if (metaTxt) {
      var mt = fitLines(doc, metaTxt, 'helvetica', 'normal', 8, 5, W - 2 * m, 6);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(mt.size);
      doc.setTextColor(30, 38, 48);
      doc.text(mt.lines, m, y + mt.lh);
      y += mt.lines.length * mt.lh + 0.7;
    }
    var lugH = Math.max(5, footTop - y - 0.6);
    var lug = fitLines(doc, d.lugar || '—', 'helvetica', 'normal', 8.5, 5, W - 2 * m, lugH);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(lug.size);
    doc.setTextColor(30, 38, 48);
    doc.text(lug.lines, m, y + lug.lh);
    /* pie: OV + OC + CAJA, sin solaparse */
    var fy = H - 9.4;
    doc.setDrawColor(180, 188, 196);
    doc.line(m, fy, W - m, fy);
    /* b762: OV siempre; OC solo si existe; Factura solo si existe; CAJA siempre. Nunca «?» ni «—». */
    var cols = [['OV', limpio(d.ov)]];
    if (limpio(d.po)) cols.push(['OC del cliente', limpio(d.po)]);
    if (limpio(d.factura)) cols.push(['Factura', limpio(d.factura)]);
    cols.push(['CAJA', (d.n || 1) + ' de ' + (d.m || 1)]);
    var colW = (W - 2 * m) / cols.length;
    function pie(x, title, value, align) {
      var t1 = fitLines(doc, title, 'helvetica', 'normal', 5, 3.5, colW - 0.6, 3.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(t1.size);
      doc.setTextColor(90, 98, 108);
      var tx = align === 'right' ? x + colW : (align === 'center' ? x + colW / 2 : x);
      doc.text(t1.lines[0] || title, tx, fy + 2.8, align ? { align: align } : undefined);
      var t2 = fitLines(doc, value || '—', 'helvetica', 'bold', 8.5, 5, colW - 0.6, 5.2);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(t2.size);
      doc.setTextColor(16, 24, 36);
      doc.text(t2.lines[0] || '—', tx, fy + 7.2, align ? { align: align } : undefined);
    }
    for (var ci = 0; ci < cols.length; ci++) {
      var al = ci === 0 ? 'left' : (ci === cols.length - 1 ? 'right' : 'center');
      pie(m + ci * colW, cols[ci][0], cols[ci][1], al);
    }
  }
  function hacerPdf(form) {
    return Promise.all([loadJsPDF(), logoData()]).then(function (pack) {
      var jsPDF = pack[0], logo = pack[1];
      var doc = new jsPDF({ unit: 'mm', format: [W, H], orientation: 'landscape' });
      for (var n = form.n; n <= form.m; n++) {
        if (n > form.n) doc.addPage([W, H], 'landscape');
        dibujar(doc, {
          ov: form.ov, po: form.po, factura: form.factura, nombre: form.nombre, cedula: form.cedula,
          telefono: form.telefono, lugar: form.lugar, n: n, m: form.m
        }, logo);
      }
      return { doc: doc, blob: doc.output('blob') };
    });
  }
  function descargarPdf() {
    if (!ok()) return;
    var form = leerForm();
    if (!form.nombre) { st('Escribe el nombre del destinatario.', true); return; }
    if (!esEmpresa(form) && !form.titulo) { st('Escribe un título para guardar este destinatario (p. ej. Erickson Machala).', true); return; }
    guardarReceptor(form);
    var go = root.document.getElementById('hd-pdf');
    if (go) { go.disabled = true; }
    st('Generando PDF 57×102 mm…');
    hacerPdf(form).then(function (r) {
      var nm = 'Hoja_destino_' + (form.ov || 'OV') + '_caja_' + form.n + (form.m > form.n ? '-' + form.m : '') + '.pdf';
      if (typeof root.MCsaveBlob === 'function') root.MCsaveBlob(r.blob, nm);
      else {
        var a = root.document.createElement('a');
        a.href = URL.createObjectURL(r.blob);
        a.download = nm;
        root.document.body.appendChild(a);
        a.click();
        setTimeout(function () { a.remove(); }, 500);
      }
      st('PDF listo: ' + nm + ' (57×102 mm). No se envió a la impresora.');
      if (go) go.disabled = false;
    }).catch(function (e) {
      st((e && e.message) || 'No se pudo generar el PDF.', true);
      if (go) go.disabled = false;
    });
  }
  function tone(job) {
    var s = job && job.status;
    if (s === 'accepted_by_cups' || s === 'accepted') return 'Enviada al Twin Turbo (rollo izquierdo). Mira que salga el papel.';
    if (s === 'queued' || s === 'claimed') return 'En cola hacia la impresora de bodega…';
    if (s === 'send_error') return 'El puente de la iMac no pudo enviarla a la cola CUPS del Twin Turbo. Revisa que el puente esté corriendo y que la impresora esté encendida y con papel.';
    if (s === 'ambiguous') return 'El puente no confirmó la impresión. Revisa la impresora.';
    return s ? ('Estado: ' + s) : 'Enviada a la cola remota.';
  }
  function seguir(jobId) {
    var tries = 0;
    return new Promise(function (resolve) {
      function tick() {
        tries += 1;
        post('hoja_destino_status', { job_id: jobId }, 15000).then(function (r) {
          var job = r && (r.job || r);
          var s = job && job.status;
          if (s === 'queued' || s === 'claimed') {
            st(tone(job));
            if (tries < 24) setTimeout(tick, 1500);
            else resolve(job);
            return;
          }
          resolve(job || r);
        }).catch(function () {
          if (tries < 8) setTimeout(tick, 2000);
          else resolve({ status: 'sin_respuesta' });
        });
      }
      setTimeout(tick, 800);
    });
  }
  function imprimirRemoto() {
    if (!ok()) return;
    var form = leerForm();
    if (!form.nombre) { st('Escribe el nombre del destinatario.', true); return; }
    if (!esEmpresa(form) && !form.titulo) { st('Escribe un título para guardar este destinatario (p. ej. Erickson Machala).', true); return; }
    var go = root.document.getElementById('hd-print');
    guardarReceptor(form);
    if (go) { go.disabled = true; go.textContent = 'Enviando a bodega…'; }
    st('Encolando en el rollo izquierdo (Bodega 57×102)…');
    var extra = {
      caja_n: form.n,
      caja_m: form.m,
      nombre: form.nombre,
      cedula: form.cedula,
      telefono: form.telefono,
      lugar: form.lugar,
      po: form.po
    };
    if (/^[0-9a-f-]{36}$/i.test(form.so)) extra.id = form.so;
    else extra.order_number = form.ov || form.so;
    extra.idempotency_key = 'hoja:' + (form.so || form.ov) + ':' + form.n + '-' + form.m + ':' + Date.now();
    post('hoja_destino_enqueue', extra).then(function (r) {
      if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || 'No se pudo encolar');
      var job = r.job || r;
      var id = job && (job.id || job.job_id);
      st('En cola. Esperando al puente de la iMac…');
      if (!id) return job;
      return seguir(id);
    }).then(function (job) {
      var s = job && job.status;
      if (s === 'sin_respuesta') st('Se encoló, pero el puente de la iMac todavía no confirmó. Revisa que el puente esté corriendo en la iMac.', true);
      else st(tone(job), s === 'send_error');
      if (go) { go.disabled = false; go.textContent = 'Imprimir en bodega (rollo izquierdo)'; }
    }).catch(function (e) {
      st((e && e.message) || 'No se pudo enviar a la impresora.', true);
      if (go) { go.disabled = false; go.textContent = 'Imprimir en bodega (rollo izquierdo)'; }
    });
  }
  root.MCHojaDest = {
    ok: ok, boton: boton, abrir: abrir, cerrar: close, elegir: elegir,
    imprimirRemoto: imprimirRemoto, descargarPdf: descargarPdf,
    REMITENTE: REMITENTE, W: W, H: H
  };
})(typeof window !== 'undefined' ? window : this);
