/** node tests/codcli-ficha-inline.mjs */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const py = join(dirname(fileURLToPath(import.meta.url)), 'codcli-ficha-inline.py');
const run = spawnSync('python3', [py], { encoding: 'utf8', timeout: 90000 });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) process.exit(run.status || 1);
