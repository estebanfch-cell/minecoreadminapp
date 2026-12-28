#!/usr/bin/env node
// b773 REGLA PERMANENTE: el patrón de save (consultar permisos ANTES de sql.begin, no el sql
// externo dentro) no se cuelga con postgres.js max:1. Reproduce el deadlock de MCOR-SO-001333
// (actorTieneAuto(sql) dentro de begin) en un proceso hijo, y exige que el patrón
// corregido responda en < 2 s.
import { createRequire } from 'module';
import { spawn, spawnSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createServer } from 'net';
import { fileURLToPath } from 'url';

const self = fileURLToPath(import.meta.url);

function loadMods() {
  const roots = [
    process.cwd(),
    path.join(path.dirname(self), '../../t'),
    path.join(path.dirname(self), '..'),
    '/workspace/minecore-test-deps',
    '/workspace/b773-so-borrar/t',
    process.env.B773_TS_ROOT || '',
  ].filter(Boolean);
  for (const r of roots) {
    const nm = path.join(r, 'node_modules');
    if (fs.existsSync(path.join(nm, 'postgres')) && fs.existsSync(path.join(nm, '@electric-sql/pglite'))) {
      const req = createRequire(path.join(nm, 'x.js'));
      return { postgres: req('postgres'), PGlite: req('@electric-sql/pglite').PGlite, PGLiteSocketServer: req('@electric-sql/pglite-socket').PGLiteSocketServer };
    }
  }
  const tmp = path.join(os.tmpdir(), 'b773-pglite-mods');
  fs.mkdirSync(tmp, { recursive: true });
  if (!fs.existsSync(path.join(tmp, 'node_modules', 'postgres')) || !fs.existsSync(path.join(tmp, 'node_modules', '@electric-sql/pglite-socket'))) {
    const r = spawnSync('npm', ['i', '--silent', 'postgres@3', '@electric-sql/pglite', '@electric-sql/pglite-socket'], { cwd: tmp, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('no pude instalar postgres/pglite para el test');
  }
  const req = createRequire(path.join(tmp, 'node_modules', 'x.js'));
  return { postgres: req('postgres'), PGlite: req('@electric-sql/pglite').PGlite, PGLiteSocketServer: req('@electric-sql/pglite-socket').PGLiteSocketServer };
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

if (process.argv[2] === '--one') {
  const modo = process.argv[3];
  const { postgres, PGlite, PGLiteSocketServer } = loadMods();
  const db = await PGlite.create();
  await db.exec(`create table portal_users(nombre text, modulos jsonb);
    create table so(id int primary key, v int);
    insert into so values (1,1);
    insert into portal_users values ('EFCH','["~fac.e.auto=1"]');`);
  const port = await freePort();
  const srv = new PGLiteSocketServer({ db, port, host: '127.0.0.1' });
  await srv.start();
  const sql = postgres(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 1, idle_timeout: 2 });
  const actorTieneAuto = async (s, a) => {
    const [u] = await s`select modulos from portal_users where lower(nombre)=lower(${a}) limit 1`;
    return !!(u && u.modulos);
  };
  const T0 = Date.now();
  const auto = modo === 'corregido' ? await actorTieneAuto(sql, 'EFCH') : null;
  const r = await Promise.race([
    sql.begin(async (t) => {
      const x = modo === 'actual' ? await actorTieneAuto(sql, 'EFCH') : auto;
      await t`update so set v=v+1 where id=1`;
      return x;
    }),
    new Promise((res) => setTimeout(() => res('TIMEOUT'), 2000)),
  ]);
  const ms = Date.now() - T0;
  process.stdout.write(JSON.stringify({ modo, r, ms }) + '\n');
  // el patrón viejo deja la transacción colgada: matar el proceso basta (nos llama el padre con timeout)
  if (r !== 'TIMEOUT') {
    await sql.end({ timeout: 1 }).catch(() => {});
    try { await srv.stop(); } catch (_) {}
    try { await db.close(); } catch (_) {}
  }
  process.exit(0);
}

function runChild(modo) {
  return new Promise((resolve, reject) => {
    const ch = spawn(process.execPath, [self, '--one', modo], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    ch.stdout.on('data', (d) => { out += d; });
    const kill = setTimeout(() => { try { ch.kill('SIGKILL'); } catch (_) {} }, 8000);
    ch.on('close', () => { clearTimeout(kill); resolve(out); });
    ch.on('error', (e) => { clearTimeout(kill); reject(e); });
  });
}

let bad = 0;
const bugRaw = await runChild('actual');
let bug;
try { bug = JSON.parse(bugRaw.trim().split('\n').pop()); } catch (e) { bug = null; }
if (!bug || bug.r !== 'TIMEOUT') { console.log('FAIL el patrón viejo debería colgarse con max:1, obtuvo', bugRaw); bad++; }
else console.log('OK   patrón viejo (sql externo dentro de begin) se cuelga: TIMEOUT', bug.ms + 'ms');

const fixRaw = await runChild('corregido');
let fix;
try { fix = JSON.parse(fixRaw.trim().split('\n').pop()); } catch (e) { fix = null; }
if (!fix || fix.r === 'TIMEOUT' || fix.ms >= 2000) { console.log('FAIL el patrón corregido se colgó o tardó ≥2 s:', fixRaw); bad++; }
else if (!fix.r) { console.log('FAIL el patrón corregido no devolvió el permiso', fixRaw); bad++; }
else console.log('OK   patrón corregido (consulta ANTES de begin) respondió en', fix.ms + 'ms, valor=', !!fix.r);

console.log(bad ? 'FALLÓ ' + bad : 'TODO OK');
process.exit(bad ? 1 : 0);
