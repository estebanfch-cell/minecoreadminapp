// b764: el panel de etiquetas muestra el motivo real del servidor, no un texto genérico.
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../etiq/panel.js', import.meta.url), 'utf8');
function mkEl() {
  const el = { className: '', textContent: '', innerHTML: '', attrs: {}, children: [] };
  el.setAttribute = (k, v) => { el.attrs[k] = v; };
  el.getAttribute = (k) => el.attrs[k] == null ? null : el.attrs[k];
  el.querySelector = () => null;
  return el;
}
function run(resp) {
  const st = mkEl();
  const box = mkEl();
  box.attrs['data-id'] = '2b557235-e54f-416d-814f-e3c70c56e4a8';
  box.attrs['data-key'] = 'print:x';
  box.closest = () => box;
  box.querySelector = (sel) => sel === '.etiq-st' ? st : mkEl();
  const btn = mkEl();
  btn.closest = () => box;
  const doc = { getElementById: () => null, querySelector: () => box, createElement: () => mkEl(), head: { appendChild() {} } };
  const ctx = { console, setTimeout, clearTimeout, Promise, Date, Math, String, Object, JSON,
    document: doc, getUserName: () => 'EFCH', getProfile: () => ({ rol: 'admin', modulos: ['~prep.e.etiq=1'] }), getPin: () => '',
    MCpost: (p) => Promise.resolve(p.op === 'etiq_cuenta' ? { ok: false, error: 'Operación no válida' } : resp) };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  // permiso
  ctx.MCEtiq.ok = () => true;
  ctx.MCEtiq.click(btn);
  return new Promise((res) => setTimeout(() => res(st.textContent), 50));
}
const casos = [
  [{ ok: false, error: 'Operación no válida' }, /Operación no válida/],
  [{ ok: false, error: 'op desconocida: etiq_enqueue' }, /no reconoce esta operación/],
  [{ ok: false, error: 'sin_permiso', code: 'sin_permiso' }, /permiso/],
];
let bad = 0;
for (const [resp, rx] of casos) {
  const t = await run(resp);
  const ok = rx.test(t) && !/no respondió bien/.test(t);
  console.log((ok ? 'OK  ' : 'FAIL') + ' respuesta ' + JSON.stringify(resp) + ' -> «' + t + '»');
  if (!ok) bad++;
}
if (bad) process.exit(1);
