// b773 REGLA PERMANENTE: dentro de sql.begin(async (t)=>{...}) NUNCA se usa el `sql` externo
// (ni consultas ni helpers que lo reciben). ventas-api usa postgres.js con max:1: el `sql`
// externo espera la conexión que retiene la propia transacción ⇒ DEADLOCK silencioso
// (el guardado se colgaba hasta que el cliente cortaba a los 20 s y no escribía nada;
// b772 / MCOR-SO-001333 «borrar línea no se guarda»).
// Permitido dentro: t`...`, t.json(), sql.json() (no consulta).
// Si el callback sombrea el nombre (`sql.begin(async (sql)=>{...})`), se acepta.
const fs = require('fs'), path = require('path'), os = require('os');
function loadTs() {
  const tries = [];
  tries.push(() => require('typescript'));
  const roots = [
    process.cwd(),
    path.dirname(__filename),
    path.join(path.dirname(__filename), '..'),
    path.join(path.dirname(__filename), '../../t'),
    '/workspace/minecore-test-deps',
    path.join(os.tmpdir(), 'minecore-test-deps'),
    '/workspace/b773-so-borrar/t',
    process.env.B773_TS_ROOT || '',
  ].filter(Boolean);
  for (const r of roots) {
    tries.push(() => require(path.join(r, 'node_modules', 'typescript')));
  }
  let last;
  for (const t of tries) {
    try { return t(); } catch (e) { last = e; }
  }
  // REGLA PERMANENTE: la dependencia no debe depender de la carpeta de una tarea anterior.
  // Si falta, se instala la versión fijada fuera del repo; si no se puede instalar, el check falla.
  const tmp = path.join(os.tmpdir(), 'minecore-test-deps');
  try {
    fs.mkdirSync(tmp, { recursive: true });
    const manifest = path.join(tmp, 'package.json');
    if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, '{"name":"minecore-test-deps","private":true}\n');
    const r = require('child_process').spawnSync('npm', ['i', '--silent', '--no-audit', '--no-fund', '--ignore-scripts', 'typescript@5.9.3'], { cwd: tmp, stdio: 'inherit', timeout: 25000 });
    if (r.status !== 0) throw new Error('no se pudo instalar typescript@5.9.3');
    return require(path.join(tmp, 'node_modules', 'typescript'));
  } catch (e) {
    throw new Error('falta el paquete typescript (npm i typescript). ' + (last && last.message || '') + ' / ' + e.message);
  }
}
const ts = loadTs();
const dir = process.argv[2];
if (!dir) { console.error('uso: node lint_sql_begin_b773.cjs <dir-ts>'); process.exit(2); }
let bad = 0, n = 0;
const allow = new Set((process.argv[3] || '').split(',').filter(Boolean));
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'begin'
        && ts.isIdentifier(node.expression.expression)
        && node.expression.expression.text === 'sql') {
      n++;
      const cb = node.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
      const p0 = cb && cb.parameters[0];
      const sombra = p0 && ts.isIdentifier(p0.name) && p0.name.text === 'sql';
      if (cb && !sombra) {
        const inner = (x) => {
          if (ts.isIdentifier(x) && x.text === 'sql') {
            const p = x.parent;
            const esJson = p && ts.isPropertyAccessExpression(p) && p.expression === x && ['json', 'array', 'typed'].includes(p.name.text);
            const esDecl = p && ((ts.isParameter(p) && p.name === x) || ts.isBindingElement(p));
            const esProp = p && ts.isPropertyAccessExpression(p) && p.name === x;
            if (!esJson && !esDecl && !esProp) {
              const { line } = sf.getLineAndCharacterOfPosition(x.getStart());
              const key = f + ':' + (line + 1);
              if (!allow.has(key)) {
                bad++;
                console.log('FAIL ' + key + ' usa el `sql` externo dentro de sql.begin: ' + src.split('\n')[line].trim().slice(0, 110));
              }
            }
          }
          ts.forEachChild(x, inner);
        };
        inner(cb.body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
console.log((bad ? 'FAIL' : 'PASS') + ' lint sql.begin: ' + n + ' transacciones revisadas, ' + bad + ' usos del sql externo');
process.exit(bad ? 1 : 0);
