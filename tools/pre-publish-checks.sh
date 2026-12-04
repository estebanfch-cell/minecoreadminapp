#!/usr/bin/env bash
# Checks locales antes de publicar un build del portal.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
echo "== sintaxis JS =="
bash tools/check-js-syntax.sh --all
echo "== parser sintético =="
if [[ -f tests/solicitud-parse.mjs ]]; then
  node tests/solicitud-parse.mjs
fi
echo "== etiquetas: Clientes Twin Turbo = puente CUPS viejo + InputSlot=Right (b761) =="
python3 tests/etiq_clientes_b761.py
echo "OK pre-publish-checks"
