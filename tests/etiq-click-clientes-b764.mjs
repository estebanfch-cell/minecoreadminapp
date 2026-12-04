// b764: el clic de Clientes en Preparar llega a etiq_enqueue (sin ops inexistentes antes) y etiq_cuenta responde ok.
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
const OV = '2b557235-e54f-416d-814f-e3c70c56e4a8';
const posts = [];
const st = mkEl();
const count = mkEl();
const box = mkEl();
box.attrs['data-id'] = OV;
box.attrs['data-key'] = 'print:' + OV + ':abc';
box.closest = () => box;
box.querySelector = (sel) => sel === '.etiq-st' ? st : sel === '.etiq-count' ? count : null;
const btn = mkEl();
btn.closest = () => box;
const doc = { getElementById: () => null, querySelector: () => box, createElement: () => mkEl(), head: { appendChild() {} } };
const ctx = { console, setTimeout, clearTimeout, Promise, Date, Math, String, Object, JSON,
  document: doc, getUserName: () => 'EFCH', getPin: () => '',
  getProfile: () => ({ rol: 'admin', modulos: ['~prep.e.etiq=1'] }),
  MCpost: (p) => {
    posts.push({ op: p.op, ov_id: p.ov_id, key: p.idempotency_key });
    if (p.op === 'etiq_cuenta') return Promise.resolve({ ok: true, etiq: 1, physically_printed: false, cuenta: 'enviadas_a_impresora', enviadas: 5 });
    if (p.op === 'etiq_enqueue') return Promise.resolve({ ok: true, etiq: 1, physically_printed: false, bridge: 'conectado', printer: 'lista', job: { id: '11111111-1111-1111-1111-111111111111', status: 'accepted_by_cups' } });
    return Promise.resolve({ ok: false, error: 'Operación no válida' });
  } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
ctx.MCEtiq.click(btn);
await new Promise((r) => setTimeout(r, 80));
const ops = posts.map((p) => p.op);
let bad = 0;
const enq = posts.filter((p) => p.op === 'etiq_enqueue');
const before = ops.slice(0, ops.indexOf('etiq_enqueue'));
if (enq.length !== 1 || enq[0].ov_id !== OV || !enq[0].key) { console.log('FAIL enqueue', JSON.stringify(posts)); bad++; }
else console.log('OK   clic Clientes -> etiq_enqueue ov_id correcto; ops antes:', JSON.stringify(before));
if (before.some((o) => o !== 'etiq_cuenta')) { console.log('FAIL op inesperada antes de enqueue'); bad++; }
console.log('estado mostrado:', JSON.stringify(st.textContent));

// etiq_cuenta en portal-api y ventas-api (copias desplegadas)
const pa = fs.readFileSync(new URL('./edge/portal-api/index.ts', import.meta.url), 'utf8');
const va = fs.readFileSync(new URL('./edge/ventas-api/etiq.ts', import.meta.url), 'utf8');
const etiqList = pa.slice(pa.indexOf('  etiq: ['), pa.indexOf('],', pa.indexOf('  etiq: [')));
if (!/"etiq_cuenta"/.test(etiqList)) { console.log('FAIL portal-api no lista etiq_cuenta'); bad++; } else console.log('OK   portal-api lista etiq_cuenta');
if (!/op === "etiq_cuenta"/.test(va)) { console.log('FAIL ventas-api no acepta etiq_cuenta'); bad++; } else console.log('OK   ventas-api acepta etiq_cuenta');
if (bad) process.exit(1);
