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
echo "== etiquetas: hoja de destino horizontal = PDF del portal, pie OC/Factura, nombre largo, giro CUPS (b763) =="
python3 tests/etiq_hoja_b763.py
python3 tests/etiq_bridge.py
echo "== b764: panel muestra el motivo real del servidor =="
node tests/etiq-motivo-b764.mjs
echo "== b764: diagnóstico remoto solo lectura del puente =="
python3 tests/etiq_diag_b764.py
echo "== b764: ops que portal-api reenvía están aceptadas por ventas-api =="
python3 tests/ops_portal_ventas_b764.py
echo "== b764: clic Clientes llega a etiq_enqueue; etiq_cuenta aceptada =="
node tests/etiq-click-clientes-b764.mjs
echo "== b765: clave única por clic; duplicado viejo (>60 s) crea trabajo nuevo =="
timeout 60 node tests/etiq-clave-clic-b765.mjs
echo "== b766: hoja v3 coincide puente/portal; Clientes PDF identico y lp sin auto-giro =="
timeout 90 python3 tests/etiq_hoja_v2.py
timeout 30 python3 tests/etiq_clientes_v3.py
echo "OK pre-publish-checks"
