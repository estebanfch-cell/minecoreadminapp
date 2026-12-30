#!/usr/bin/env python3
"""Regresión b785: tablas .cst-t.cards en móvil (<=760px) no se desbordan ni cuando MCnw aplica mc-nw/mc-fill,
escritorio queda como tabla horizontal, y Documentos resuelve SKU desde costeo_lines cuando doc.lineas[i].sku es null."""
import json, os, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
HTML = (ROOT / 'index.html').read_text('utf-8')
SW = (ROOT / 'sw.js').read_text('utf-8')

assert "var MC_BUILD='785';" in HTML, 'MC_BUILD debe ser 785'
assert "var SWV='b785';" in SW, 'SWV debe ser b785'

nw_css = HTML[HTML.index('<style id="mc-nw-css">'):HTML.index('</style>', HTML.index('<style id="mc-nw-css">')) + 8]
mcnw_js = HTML[HTML.index('var MCnw=(function(){'):HTML.index('})();', HTML.index('var MCnw=(function(){')) + 5]
cst_start = HTML.index('var MCCosteo=(function(){')
cst_end = HTML.index('/* ---------- b357: Configuración', cst_start)
cst_js = HTML[cst_start:cst_end]
fmt_start = HTML.index('/* MCCOSTEO-FMT-BEGIN */')
fmt_end = HTML.index('/* MCCOSTEO-FMT-END */') + len('/* MCCOSTEO-FMT-END */')
fmt_js = HTML[fmt_start:fmt_end]

MOCK = {
  'ok': True,
  'costeo': {
    'id': '00000000-0000-4000-8000-000000000785',
    'codigo': 'IMP-TEST-785',
    'estado': 'pre_recibido',
    'isd_rate': 0.05,
    'proveedores': 'PROVEEDOR DEMO S.A.',
    'historico': False,
  },
  'docs': [{
    'id': '00000000-0000-4000-8000-000000000001',
    'tipo': 'factura',
    'numero': 'FAC-DEMO-001',
    'proveedor': 'PROVEEDOR DEMO S.A.',
    'nombre': 'fac-demo-001.pdf',
    'parse_estado': 'leido',
    'fecha_emision': '2026-12-01',
    'vencimiento': '2027-03-01',
    'condicion_pago': '90 dias',
    'total': 1341.90,
    'lineas': [
      {
        'codigo_proveedor': 'PROV-001',
        'sku': None,
        'descripcion': 'ADAPTADOR LARGO DE PRUEBA PARA VERIFICAR SALTO DE LINEA COMPLETO SIN RECORTE EN PANTALLA MOVIL',
        'cantidad': 3,
        'valor_u': 73.50,
        'total': 220.50,
      },
      {
        'codigo_proveedor': None,
        'sku': None,
        'descripcion': 'EMPAQUE SIN CODIGO DE PROVEEDOR PERO CON CANTIDAD Y VALOR UNITARIO UNICOS EN FACTURA',
        'cantidad': 10,
        'valor_u': 12.40,
        'total': 124.00,
      },
      {
        'codigo_proveedor': None,
        'sku': None,
        'descripcion': 'PARTIDA GENERICA SIN MAPEO DE SKU',
        'cantidad': 1,
        'valor_u': None,
        'total': None,
      },
    ],
  }],
  'lineas': [
    {'id': 'l1', 'factura': 'FAC-DEMO-001', 'codigo_proveedor': 'PROV-001', 'sku': 'SKU-DEMO-001', 'descripcion': 'Adaptador demo', 'qty_factura': 3, 'valor_u': 73.50, 'estado': 'ok'},
    {'id': 'l2', 'factura': 'FAC-DEMO-001', 'codigo_proveedor': None, 'sku': 'SKU-DEMO-002', 'descripcion': 'Empaque demo', 'qty_factura': 10, 'valor_u': 12.40, 'estado': 'ok'},
  ],
  'discrepancias': [],
  'validaciones': [],
  'totales': {'M': 1000, 'Q': 1100, 'U': 1150, 'AE': 50, 'AF': 1300, 'V': 150},
  'conceptos': [],
  'historial': [
    {'at': '2026-12-30T15:00:00Z', 'actor': 'DEMO', 'accion': 'leer_doc', 'detalle': {'doc': 'FAC-DEMO-001', 'detalle_largo': 'x' * 160}},
  ],
  'markup': 0.35,
  'recibos_error': [],
  'conteo_packing': None,
}

PAGE = f"""<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{{box-sizing:border-box}}
html,body{{margin:0;padding:0;background:#0b1520;color:#e8eef5;font:14px -apple-system,sans-serif;overflow-x:hidden}}
.cbz-card{{background:#0f1720;border:1px solid #223142;border-radius:12px;padding:12px;margin-bottom:10px;max-width:100%}}
#maes-screen{{padding:10px;max-width:100%}}
</style>
{nw_css}
</head><body><div id="maes-screen"></div><script>
window.MC_BUILD='785';
window.MCroute={{set:function(){{}}}};
window.MCnom={{quien:function(a){{return a||'';}}}};
function getProfile(){{return {{rol:'admin',name:'DEMO'}};}}
function getUserName(){{return 'DEMO';}}
function getPin(){{return '1';}}
function mcEsAdmin(){{return true;}}
function mcSetHead(){{}}
var _M={json.dumps(MOCK)};
function MCpost(b){{return Promise.resolve(b.op==='costeo_get'?_M:{{ok:true}});}}
{fmt_js}
{cst_js}
{mcnw_js}
MCCosteo.abrir(_M.costeo.id);
</script></body></html>"""

def launch(p, engine):
    if engine == 'webkit':
        return p.webkit.launch()
    if os.path.exists('/usr/bin/google-chrome'):
        return p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-dev-shm-usage', '--headless=new'])
    return p.chromium.launch(args=['--no-sandbox', '--disable-dev-shm-usage'])

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = launch(p, engine)
        try:
            for width in (375, 390, 430):
                page = browser.new_page(viewport={'width': width, 'height': 844})
                page.set_content(PAGE)
                page.wait_for_selector('#cst-body')
                page.evaluate("MCCosteo.tabG('docs'); window.MCnw && MCnw.run();")
                page.wait_for_timeout(150)
                m = page.evaluate("""() => {
                  const card = document.querySelector('.cbz-card');
                  const cr = card.getBoundingClientRect();
                  const tbl = card.querySelector('table.cst-t.cards');
                  const tds = [...tbl.querySelectorAll('tbody td')];
                  const over = tds.filter(td => td.getBoundingClientRect().right > cr.right + 2 || td.scrollWidth > td.clientWidth + 2).length;
                  const skus = [...tbl.querySelectorAll('tbody td[data-l="SKU"]')].map(td => td.textContent.trim());
                  const descH = tbl.querySelector('tbody td[data-l="Descripción"]').getBoundingClientRect().height;
                  // Historial too
                  MCCosteo.tabG('hist');
                  window.MCnw && MCnw.run();
                  const ht = document.querySelector('#cst-body table.cst-t.cards');
                  const wr = ht.closest('.cst-wrap').getBoundingClientRect();
                  const hOver = [...ht.querySelectorAll('tbody td')].filter(td => td.getBoundingClientRect().right > wr.right + 2 || td.scrollWidth > td.clientWidth + 2).length;
                  return {
                    hasMcNw: tbl.classList.contains('mc-nw'),
                    docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                    over, hOver, skus, descH
                  };
                }""")
                assert m['hasMcNw'], f'{engine}@{width}: MCnw no corrió'
                assert not m['docOverflow'], f'{engine}@{width}: overflow horizontal del documento'
                assert m['over'] == 0, f'{engine}@{width}: {m["over"]} celdas desbordadas en Documentos'
                assert m['hOver'] == 0, f'{engine}@{width}: {m["hOver"]} celdas desbordadas en Historial'
                assert m['descH'] > 32, f'{engine}@{width}: Descripción no envolvió (h={m["descH"]})'
                assert m['skus'] == ['SKU-DEMO-001', 'SKU-DEMO-002', '—'], f'{engine}@{width}: SKUs={m["skus"]}'

            # Desktop stays horizontal table
            page = browser.new_page(viewport={'width': 1280, 'height': 800})
            page.set_content(PAGE)
            page.wait_for_selector('#cst-body')
            page.evaluate("MCCosteo.tabG('docs'); window.MCnw && MCnw.run();")
            page.wait_for_timeout(150)
            dm = page.evaluate("""() => {
              const tbl = document.querySelector('.cbz-card table.cst-t.cards');
              const th = tbl.querySelector('thead');
              const desc = tbl.querySelector('tbody td[data-l="Descripción"]');
              return {
                tblDisplay: getComputedStyle(tbl).display,
                thDisplay: getComputedStyle(th).display,
                descAlign: getComputedStyle(desc).textAlign,
              };
            }""")
            assert dm['tblDisplay'] == 'table', f'{engine}@1280: tblDisplay={dm["tblDisplay"]}'
            assert dm['thDisplay'] != 'none', f'{engine}@1280: thead oculto en escritorio'
            assert dm['descAlign'] in ('left', 'start'), f'{engine}@1280: descAlign={dm["descAlign"]}'
            print(f'OK {engine}: 375/390/430 sin desborde, SKU resuelto, 1280 tabla intacta')
        finally:
            browser.close()
