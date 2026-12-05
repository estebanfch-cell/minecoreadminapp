#!/usr/bin/env node
// b774 REGLA PERMANENTE: en ventas-api no se usa `foo.version &&` como guarda del
// chequeo de conflicto (0 o ausente se saltaba y se escribía). Usar exigirVersion.
const fs = require('fs'), path = require('path');
const dir = process.argv[2];
if (!dir) { console.error('uso: node lint_version_truthy_b774.cjs <dir-ts>'); process.exit(2); }
const re = /(?<![.\w])([A-Za-z_]\w*\.version)\s*&&/g;
let bad = 0, n = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const t = line.replace(/\/\/.*$/, '');
    if (t.includes('.version') && t.includes('&&')) n++;
    re.lastIndex = 0;
    if (re.test(t)) {
      bad++;
      console.log('FAIL ' + f + ':' + (i + 1) + ' usa `.version &&` (0/ausente se salta el chequeo): ' + line.trim().slice(0, 140));
    }
  });
}
console.log((bad ? 'FAIL' : 'PASS') + ' lint version truthy: ' + bad + ' usos de `.version &&`');
process.exit(bad ? 1 : 0);
