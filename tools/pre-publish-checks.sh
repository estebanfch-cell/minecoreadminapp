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
echo "== b768: hoja v3 intacta; Clientes v5 (inicio 7.5 mm, sin escala 0.83); puente cups-tt-770 =="
timeout 90 python3 tests/etiq_hoja_v2.py
timeout 30 python3 tests/etiq_clientes_v3.py
echo "== b776: Clientes en mm fisicos + codigo de 4 puntos; hoja y ticket identicos a cups-tt-770 =="
timeout 60 python3 tests/etiq_clientes_b776.py
echo "== b770: ticket de bodega = pagina MCLbl.bodega; hoja y Clientes identicos a cups-tt-769 =="
timeout 60 python3 tests/etiq_ticket_bodega_b770.py
echo "== b770: «Imprimir ticket de bodega» en portal (Chromium 390 y 1280) =="
timeout 240 python3 tests/ticket_bodega_ui_b770.py
echo "== b771: PDF de cotización con productos que tienen foto no sale sin imágenes =="
timeout 90 python3 tests/cotiz-pdf-fotos.py
echo "== b772: retenciones a proveedor + Caja a 30 días con total; permisos de caja30 =="
timeout 30 deno run -A tests/cxp_retenciones_b772.ts
echo "== b772: Caja a 30 días y retenciones en el dashboard (Chromium 390 y 1280) =="
timeout 180 python3 tests/caja_retenciones_ui_b772.py
echo "== b773: sql.begin no usa el sql externo (deadlock max:1) =="
timeout 60 node tests/lint_sql_begin_b773.cjs tests/edge/ventas-api
echo "== b773: patrón corregido de save no se cuelga con postgres.js max:1 (pglite) =="
timeout 40 node tests/sql_begin_no_deadlock_b773.mjs
echo "== b773: ante timeout de guardado el front verifica en el servidor; OV despachada no pide stock =="
timeout 180 python3 tests/guardar_timeout_b773.py
echo "== b774: versión obligatoria al editar (0 o ausente = conflicto) =="
timeout 20 deno run -A tests/exigir_version_b774.ts
timeout 20 node tests/lint_version_truthy_b774.cjs tests/edge/ventas-api
timeout 10 python3 tests/guardar_version_front_b774.py
echo "== b775: PDF de OV del servidor usa el mismo helper de descuento que la cotización; fechas de documento normalizadas =="
timeout 30 python3 tests/ov_pdf_descuento_b775.py
echo "== b777 MD-56: toda ruta de PDF de OV usa la rama so de MCInflowDoc (formato cotización); PDF completo con switch =="
timeout 20 python3 tests/ov_pdf_rutas_b777.py
timeout 30 node tests/ov_pdf_completo_b777.mjs
echo "== b778 MD-57: mapa documento -> generador canónico (portal y servidor), sin copias legacy de lista de preparación =="
timeout 60 python3 tests/pdf_rutas_mapa_b778.py
echo "== b779: cod-cli api(): «Sin conexión» solo sin red; si el servidor falla se muestra el motivo real =="
timeout 30 node tests/cod_cli_api_b779.mjs
echo "== b780: menú Acciones en 390 px hace scroll hasta Cancelar y no vuelve al inicio (Chromium y WebKit) =="
timeout 180 python3 tests/acc-scroll-b780.py
echo "== b781: botón Claude en la barra superior, entre el logo y las iniciales (390 y 1280) =="
timeout 180 python3 tests/asistente-header-b781.py
echo "== b782 MD-55: página pública /cobranza/<token> y panel Escalera (admin), sin envíos =="
timeout 180 python3 tests/cobranza_escalera_b782.py
echo "== b783 MD-68: lectura de documentos de Costeo; tiempo suficiente, cola, errores y reintento =="
timeout 30 node tests/costeo-lectura-b783.mjs
timeout 60 deno run -A --no-check tests/costeo-lectura-backend-b783.ts
echo "== MD-69: Pre-preparar usa lo pre-recibido aunque no haya packing =="
timeout 60 node tests/prepick-qty-pre-md69.mjs
echo "== b784 MD-71: Cobranza con columnas alineadas y Acciones en la misma fila =="
timeout 120 python3 tests/cobranza_columnas_b784.py
echo "== MD-76: paquete anticipado a contabilidad antes de la recepción =="
timeout 30 node tests/paquete-anticipado-md76.mjs
echo "== MD-78: plan de pagos por tramos, tasas mensuales y aceptación =="
timeout 60 deno run -A --no-check tests/edge/cobranza-api/test_plan.ts
echo "== MD-80: numeración anual de costeos =="
timeout 30 node tests/costeo-codigo-anual-md80.mjs
echo "OK pre-publish-checks"
