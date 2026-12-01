/**
 * t2190u: «Imprimir etiquetas remotas» en una OV con muchas líneas daba «Error» (la clave de
 * idempotencia con todas las líneas pasaba de 200 caracteres y el servidor la rechazaba), y si el
 * servidor no contestaba el botón quedaba girando. DATOS DE PRUEBA, sin impresora ni red.
 *   node tests/etiq-clave-larga.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const panel = readFileSync(join(root, 'etiq/panel.js'), 'utf8');
const OVID = '22222222-2222-4222-8222-222222222222';

function el(attrs) {
  const o = { attrs: attrs || {}, textContent: '', innerHTML: '', className: '', disabled: false, kids: {} };
  o.getAttribute = (k) => (k in o.attrs ? o.attrs[k] : null);
  o.setAttribute = (k, v) => { o.attrs[k] = v; };
  o.querySelector = (sel) => o.kids[sel] || null;
  return o;
}
function cargar(responder, ms) {
  const sandbox = { console, setTimeout, clearTimeout };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  sandbox.getProfile = () => ({ rol: 'usuario', modulos: ['inventario', '~prep.e.etiq=1'] });
  sandbox.document = { getElementById: () => null, createElement: () => ({}), head: { appendChild() {} }, querySelector: () => null };
  vm.runInNewContext(panel, sandbox);
  sandbox.MCEtiq._paso = 10;
  if (ms) sandbox.MCEtiq._timeout = ms;
  const posts = [];
  sandbox.MCpost = (p) => { posts.push(JSON.parse(JSON.stringify(p))); return responder(p); };
  return { ui: sandbox.MCEtiq, posts };
}
function caja(ui, key) {
  const box = el({ 'data-id': OVID, 'data-key': key });
  box.kids['.etiq-st'] = el(); box.kids['.etiq-count'] = el();
  const btn = el(); btn.textContent = 'Imprimir etiquetas remotas';
  btn.closest = () => box;
  return { box, btn };
}
// 1) la clave de una OV de 21 líneas es corta (< 200) y estable
const lineas = [];
for (let i = 0; i < 21; i++) lineas.push({ sku: 'MCOR00' + (1000 + i), nombre: 'P' + i, cantidad: i + 1, item_type: 'product' });
const a = cargar(() => Promise.resolve({ ok: false, error: 'x' }));
const h1 = a.ui.panel({ id: OVID, order_number: 'X', cliente: 'C', lineas }, 'prep');
const k1 = /data-key="([^"]*)"/.exec(h1)[1];
if (k1.length >= 200) throw new Error('clave larga ' + k1.length);
const h2 = a.ui.panel({ id: OVID, order_number: 'X', cliente: 'C', lineas }, 'prep');
if (/data-key="([^"]*)"/.exec(h2)[1] !== k1) throw new Error('clave inestable');
const lineas2 = lineas.slice(); lineas2[3] = Object.assign({}, lineas2[3], { cantidad: 99 });
if (/data-key="([^"]*)"/.exec(a.ui.panel({ id: OVID, order_number: 'X', cliente: 'C', lineas: lineas2 }, 'prep'))[1] === k1) throw new Error('la clave no cambia si cambia la OV');

// 2) rechazo del servidor → mensaje claro y el botón se libera
const rech = cargar((p) => Promise.resolve(p.op === 'etiq_enqueue' ? { ok: false, code: 'entrada_rechazada', error: 'entrada_rechazada' } : { ok: false, error: 'Operación no válida' }));
let c = caja(rech.ui, 'k1');
rech.ui.click(c.btn);
await new Promise((r) => setTimeout(r, 60));
if (c.btn.disabled) throw new Error('botón trabado tras rechazo');
if (!/^Error: el servidor rechazó/.test(c.box.kids['.etiq-st'].textContent)) throw new Error('texto ' + c.box.kids['.etiq-st'].textContent);

// 3) el servidor nunca contesta → a los pocos segundos el giro se detiene con mensaje claro
const mudo = cargar(() => new Promise(() => {}), 80);
c = caja(mudo.ui, 'k2');
mudo.ui.click(c.btn);
if (!c.btn.disabled) throw new Error('no giró');
await new Promise((r) => setTimeout(r, 300));
if (c.btn.disabled) throw new Error('el giro no paró sin respuesta');
if (!/^Sin respuesta del servidor/.test(c.box.kids['.etiq-st'].textContent)) throw new Error('texto ' + c.box.kids['.etiq-st'].textContent);

// 4) si MCpost lanza una excepción tampoco queda girando
const roto = cargar(() => { throw new Error('boom'); });
c = caja(roto.ui, 'k3');
roto.ui.click(c.btn);
await new Promise((r) => setTimeout(r, 60));
if (c.btn.disabled) throw new Error('excepción dejó el giro');
console.log('OK etiq-clave-larga', k1.length);
