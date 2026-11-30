/**
 * Entregar una transferencia no usa la lista de OV (ent-checklist). t2176u.
 *   node tests/entrega-st-checklist.mjs
 * Arranca la prueba visual en Playwright (datos ficticios).
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const py = join(dirname(fileURLToPath(import.meta.url)), 'entrega-st-checklist.py');
const run = spawnSync('python3', [py], { encoding: 'utf8', timeout: 40000 });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) process.exit(run.status || 1);
