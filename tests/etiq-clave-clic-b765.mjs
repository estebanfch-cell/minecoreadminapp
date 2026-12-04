// b765: cada clic intencional en «Imprimir etiquetas remotas» (Preparar) usa una clave de idempotencia única;
// solo se reusa si el intento anterior quedó sin respuesta (pudo llegar al servidor).
// Reproduce el fallo de EFCH 12:55: con la clave fija «print:<ov>:<huella>» el servidor devolvía el
// trabajo viejo 0ac38a68 (accepted_by_cups) como duplicado y no se creaba fila nueva.
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../etiq/panel.js', import.meta.url), 'utf8');
let bad = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) bad++; };
function mkEl() {
  const el = { className: '', _t: '', _h: '', attrs: {} };
  Object.defineProperty(el, 'textContent', { get() { return this._t; }, set(v) { this._t = String(v); this._h = String(v); } });
  Object.defineProperty(el, 'innerHTML', { get() { return this._h; }, set(v) { this._h = String(v); this._t = String(v).replace(/<[^>]*>/g, ''); } });
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => el.attrs[k] == null ? null : el.attrs[k];
  el.querySelector = () => null;
  return el;
}
const OV = '2b557235-e54f-416d-814f-e3c70c56e4a8';
const KEY_VIEJA = 'print:' + OV + ':1e7lsnvegrqhh.64'; // clave guardada en 0ac38a68 (11:29)
// Servidor simulado con la regla v477: duplicado solo si el trabajo previo no terminó o terminó hace <=60 s.
function servidor() {
  const jobs = new Map();
  jobs.set('EFCH|' + KEY_VIEJA, { id: '0ac38a68', status: 'accepted_by_cups', age_ms: 90 * 60 * 1000 });
  let n = 0;
  return {
    jobs,
    enqueue(actor, key) {
      for (let i = 0; i < 50; i++) {
        const prev = jobs.get(actor + '|' + key);
        if (!prev) break;
        const terminal = ['accepted_by_cups', 'send_error', 'ambiguous'].includes(prev.status);
        if (!terminal || prev.age_ms <= 60000) return { ok: true, etiq: 1, physically_printed: false, bridge: 'conectado', printer: 'lista', duplicate: true, job: { id: prev.id, status: prev.status } };
        key = key + ':redo:' + prev.id;
      }
      const j = { id: 'nuevo' + (++n), status: 'queued', age_ms: 0 };
      jobs.set(actor + '|' + key, j);
      return { ok: true, etiq: 1, physically_printed: false, bridge: 'conectado', printer: 'lista', duplicate: false, job: { id: j.id, status: j.status } };
    }
  };
}
function entorno(srv, modo) {
  const posts = [];
  const st = mkEl(), count = mkEl(), box = mkEl();
  box.attrs['data-id'] = OV; box.attrs['data-key'] = KEY_VIEJA;
  box.querySelector = (sel) => sel === '.etiq-st' ? st : sel === '.etiq-count' ? count : null;
  const btn = mkEl(); btn.closest = () => box; btn.textContent = 'Imprimir etiquetas remotas';
  const doc = { getElementById: () => null, querySelector: () => null, createElement: () => mkEl(), head: { appendChild() {} } };
  const ctx = { console, setTimeout, clearTimeout, Promise, Date, Math, String, Object, JSON, Array, Uint32Array,
    document: doc, getUserName: () => 'EFCH', getPin: () => '',
    getProfile: () => ({ rol: 'admin', modulos: ['~prep.e.etiq=1'] }),
    MCpost: (p) => {
      posts.push(p);
      if (p.op === 'etiq_cuenta') return Promise.resolve({ ok: true, etiq: 1, physically_printed: false, enviadas: 5 });
      if (p.op === 'etiq_status') return Promise.resolve({ ok: true, etiq: 1, physically_printed: false, bridge: 'conectado', printer: 'lista', job: { id: p.job_id, status: 'accepted_by_cups' } });
      if (p.op === 'etiq_enqueue') {
        if (modo === 'sin_red') return new Promise(() => {});
        return Promise.resolve(srv.enqueue('EFCH', p.idempotency_key));
      }
      return Promise.resolve({ ok: false, error: 'Operación no válida' });
    } };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return { ctx, posts, st, btn, box };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) panel antiguo (simulado): clave fija -> duplicado del viejo (antes de v477)
{
  const srv = servidor();
  const r1 = srv.enqueue('EFCH', KEY_VIEJA);
  // v477 convierte ese duplicado viejo en trabajo nuevo derivado
  ok(r1.duplicate === false && r1.job.status === 'queued', 'v477: clave fija vieja con trabajo terminado hace >60 s -> trabajo NUEVO (' + r1.job.id + ')');
  const r2 = srv.enqueue('EFCH', KEY_VIEJA);
  ok(r2.duplicate === true && r2.job.id === r1.job.id, 'v477: reintento inmediato con la misma clave -> duplicado del trabajo recién creado (no doble)');
}

// 2) panel b765: dos clics intencionales -> dos claves distintas y dos trabajos nuevos
{
  const srv = servidor();
  const e = entorno(srv);
  e.ctx.MCEtiq.click(e.btn); await wait(60);
  ok(!/etiq-spin/.test(e.btn.innerHTML) && /Imprimir etiquetas remotas/.test(e.btn.textContent), 'tras la respuesta el botón recupera su texto: ' + JSON.stringify(e.btn.textContent));
  e.ctx.MCEtiq.click(e.btn); await wait(60);
  const ks = e.posts.filter((p) => p.op === 'etiq_enqueue').map((p) => p.idempotency_key);
  ok(ks.length === 2, 'dos clics -> dos etiq_enqueue');
  ok(ks[0] && ks[1] && ks[0] !== ks[1], 'claves distintas por clic: ' + ks.map((k) => k.slice(-14)).join(' | '));
  ok(ks.every((k) => k.startsWith(KEY_VIEJA + ':') && k !== KEY_VIEJA), 'clave = base del cuadro + sufijo único');
  const nuevos = [...srv.jobs.values()].filter((j) => /^nuevo/.test(j.id));
  ok(nuevos.length === 2, 'se crearon 2 trabajos nuevos (' + nuevos.length + ')');
}

// 3) sin respuesta: el siguiente clic reusa la clave (no duplica si la primera sí llegó)
{
  const srv = servidor();
  const e = entorno(srv, 'sin_red');
  e.ctx.MCEtiq._timeout = 40;
  e.ctx.MCEtiq.click(e.btn); await wait(120);
  ok(String(e.btn.textContent).indexOf('Imprimir etiquetas remotas') >= 0 && !/etiq-spin/.test(e.btn.innerHTML), 'timeout de red: el botón deja de girar');
  e.ctx.MCEtiq._timeout = 0;
  e.ctx.MCEtiq.click(e.btn); await wait(120);
  const ks = e.posts.filter((p) => p.op === 'etiq_enqueue').map((p) => p.idempotency_key);
  ok(ks.length === 2 && ks[0] === ks[1], 'tras «sin respuesta» el reintento reusa la clave');
}

// 4) ventas-api v477 tiene la regla de duplicado viejo
const va = fs.readFileSync(new URL('./edge/ventas-api/etiq.ts', import.meta.url), 'utf8');
ok(/STALE_DUP_MS = 60000/.test(va) && /:redo:/.test(va), 'ventas-api (copia) aplica duplicado viejo >60 s con clave derivada :redo:');
process.exit(bad ? 1 : 0);
