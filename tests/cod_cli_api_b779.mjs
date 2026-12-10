// b779: la capa api() de «Códigos del cliente» (cod-cli) solo dice «Sin conexión» si fetch rechaza (sin red).
// Si el servidor responde (500 sin JSON, 401, JSON con error) se muestra el motivo real en español.
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const i = html.indexOf("var ERR_CORTOS=");
const j = html.indexOf("function cargaIndice()");
if (i < 0 || j < 0) { console.error('FAIL: no encontré api() de cod-cli'); process.exit(1); }
const code = html.slice(i, j);
let falla = 0;
function t(nombre, cond) { if (!cond) { falla++; console.error('FAIL:', nombre); } else console.log('ok  ', nombre); }
async function correr(fetchImpl, body) {
  const ctx = { fetch: fetchImpl, JSON, tok: () => 'x', result: null };
  vm.createContext(ctx);
  vm.runInContext(code + '\nresult = api(' + JSON.stringify(body) + ');', ctx);
  return await ctx.result;
}
const resp = (st, tx) => Promise.resolve({ status: st, text: () => Promise.resolve(tx) });
let r = await correr(() => resp(500, 'Internal Server Error'), { op: 'confirmar' });
t('500 sin JSON => motivo con HTTP 500, no «Sin conexión»', r.ok === false && /HTTP 500/.test(r.error) && !/Sin conexi/.test(r.error));
r = await correr(() => resp(500, '{"ok":false,"error":"Ese código ya existe para este cliente."}'), {});
t('500 con JSON => se muestra el error del servidor', r.error === 'Ese código ya existe para este cliente.');
r = await correr(() => resp(401, '{"ok":false,"error":"sesión"}'), {});
t('401 sesión => mensaje en español', /sesión venció/.test(r.error));
r = await correr(() => resp(200, '{"ok":true,"sku":"MCOR000001"}'), {});
t('200 ok pasa tal cual', r.ok === true && r.sku === 'MCOR000001');
r = await correr(() => Promise.reject(new TypeError('Failed to fetch')), {});
t('fetch rechaza (sin red) => «Sin conexión»', r.ok === false && /Sin conexi/.test(r.error) && r._transport === true);
r = await correr(() => resp(502, '<html>bad gateway</html>'), {});
t('502 HTML => motivo con HTTP 502', /HTTP 502/.test(r.error));
if (falla) process.exit(1);
console.log('OK cod_cli_api_b779');
