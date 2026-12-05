#!/usr/bin/env python3
"""b772: Caja a 30 días muestra «Pagar X de Y total recibido» y «Cobrar X de Y cartera normal»;
retenciones pendientes y posibles aparecen en Por pagar; a 390 y 1280 el texto no desborda.
Si el payload viene filtrado ($saldos=0 / $precios=0 / sin dash.montos) no se ve ningún monto de Caja.
  python3 tests/caja_retenciones_ui_b772.py
"""
import http.server, socketserver, threading, json, os, sys
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
os.chdir(ROOT)

class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT = srv.server_address[1]
bad = 0

def ok(c, msg):
    global bad
    print(('OK   ' if c else 'FAIL ') + msg)
    if not c:
        bad += 1

# Fixture anónimo, misma forma que dash_cfo después de b772 (montos de Caja solo en total_caja.saldo_caja)
SALDO = {
    'neto': -616.35, 'cobrar': 500, 'pagar': 1116.35,
    'cobrarDe': 800, 'pagarDe': 3116.35,
    'cobrarDespues30': 300, 'cobrarMas90': 0, 'pagarDespues30': 2000
}
RET = {
    'n': 1, 'total': 43.03,
    'lista': [{'oc': 'MCOR-PO-T9', 'proveedor': 'Proveedor T9', 'fecha': '2026-08-01', 'monto': 43.03}],
    'posibles': [{'oc': 'MCOR-PO-T3', 'proveedor': 'Proveedor T3', 'saldo': 116.35, 'sugerencia': '2 % renta + 30 % IVA'}]
}
OP = {'n': 0, 'monto': 0, 'lista': []}
FIXTURE = {
    'ok': True,
    'facturado': {
        'periodo': {'desde': '2026-12-01', 'hasta': '2026-12-05', 'anteriorDesde': '2026-11-01', 'anteriorHasta': '2026-11-05'},
        'actual': {'subtotal': 1000, 'iva': 150, 'total': 1150, 'facturas': 2, 'utilidad': 200, 'margenPct': 20},
        'anterior': {'subtotal': 800}, 'vsAnteriorPct': 25, 'rangoAnterior': ['2026-11-01', '2026-11-05']
    },
    'margenAnterior': 22,
    'spark': {'facturado': [1, 2, 3], 'cobrado': [1, 2]},
    'cobrado': {'pagos': 0, 'retenciones': 0, 'n': 0},
    'cobradoAnterior': {'pagos': 0},
    'porFacturar': {'total': 0, 'n': 0, 'monto': 0, 'mas7': 0, 'lista': []},
    'programadas': {'n': 0, 'total': 0, 'lista': []},
    'historia': {'gran': 'dia', 'puntos': []},
    'cxc': {'porVencer': 500, 'd1_30': 0, 'd31_60': 0, 'd61_90': 300, 'mas90': 0, 'total': 800, 'vence30': 500, 'listas': {}, 'judicial': {'total': 0, 'n': 0, 'facturas': []}, 'normal': 800, 'totalGeneral': 800},
    'dso': {'dias': 40, 'semaforo': 'verde'},
    'caja30': {'total_caja': {'saldo_caja': SALDO}},
    'topClientes': {'items': [], 'concentracionTop5Pct': None},
    'topProductos': {'items': [], 'concentracionTop5Pct': None},
    'inventario': None,
    'operaciones': {k: dict(OP) for k in ('despFact', 'despSinFact', 'factSinDesp', 'niNi', 'abiertas', 'listas', 'atrasadas')},
    'cxp': {
        'deuda': 3116.35, 'vence30': 1116.35, 'pedidoNoRecibido': 0, 'n': 3, 'proveedores': [
            {'proveedor': 'Proveedor T1', 'deuda': 3000, 'vence30': 1000, 'ocs': [
                {'oc': 'MCOR-PO-T1', 'fecha': '2026-11-15', 'vence': '2026-12-15', 'deuda': 1000},
                {'oc': 'MCOR-PO-T2', 'fecha': '2026-11-25', 'vence': '2027-01-24', 'deuda': 2000}
            ]},
            {'proveedor': 'Proveedor T3', 'deuda': 116.35, 'vence30': 116.35, 'ocs': [
                {'oc': 'MCOR-PO-T3', 'fecha': '2026-11-05', 'vence': '2026-11-30', 'deuda': 116.35}
            ]}
        ],
        'total_retenciones': {'saldo_pendientes': RET}
    }
}

# Payload como lo entrega portal-api a quien tiene $saldos=0 o $precios=0 o sin dash.montos:
# total_caja / total_retenciones / deuda / vence30 desaparecen; caja30 queda vacío.
FIXTURE_FILTRADO = json.loads(json.dumps(FIXTURE))
FIXTURE_FILTRADO['caja30'] = {}
FIXTURE_FILTRADO['cxp'] = {'n': 3, 'proveedores': [
    {'proveedor': 'Proveedor T1', 'ocs': [{'oc': 'MCOR-PO-T1', 'fecha': '2026-11-15', 'vence': '2026-12-15'}, {'oc': 'MCOR-PO-T2', 'fecha': '2026-11-25', 'vence': '2027-01-24'}]},
    {'proveedor': 'Proveedor T3', 'ocs': [{'oc': 'MCOR-PO-T3', 'fecha': '2026-11-05', 'vence': '2026-11-30'}]}
]}  # sin deuda/vence30/total_retenciones (RX_SALDO / RX_PRECIO)

SETUP = """()=>{
  const L=document.getElementById('login'); if(L) L.style.display='none';
  const d=document.getElementById('dash-screen'); if(d){d.style.display='block';}
  if(!document.getElementById('dash-kpi')){
    const h=document.createElement('div'); h.id='dash-kpi'; document.body.appendChild(h);
  }
  window.MCpost=function(){return Promise.resolve({ok:true});};
  window.MCDashX={mount:function(){}};
  window.MCUtilReal={mount:function(){}};
}"""

def mount(pg, fixture):
    pg.evaluate(SETUP)
    pg.evaluate("(r)=>DashV2._set('dash-kpi', r, 'mes')", fixture)
    pg.wait_for_timeout(400)

def no_overflow(el):
    return el.evaluate("e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight>=0")

def page_no_hscroll(pg):
    return pg.evaluate("()=>document.documentElement.scrollWidth<=window.innerWidth+2")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for width in (390, 1280):
        tag = 'Chromium %d' % width
        # --- con montos (usuario que sí ve Caja) ---
        pg = browser.new_page(viewport={'width': width, 'height': 900})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.add_init_script("localStorage.setItem('mc_profile',JSON.stringify({rol:'usuario',modulos:['dashboard','$saldos=1','$precios=1']}));")
        pg.route('**/functions/v1/**', lambda r: r.fulfill(status=200, content_type='application/json', body='{"ok":true}'))
        pg.goto('http://127.0.0.1:%d/index.html' % PORT)
        pg.wait_for_timeout(800)
        mount(pg, FIXTURE)
        text = pg.locator('#dash-kpi').inner_text()
        ok('Pagar $1,116.35 de $3,116.35 total recibido' in text, tag + ': línea Pagar X de Y total recibido')
        ok('Cobrar $500.00 de $800.00 cartera normal' in text, tag + ': línea Cobrar X de Y cartera normal')
        ok('Retenciones pendientes de emitir' in text and '$43.03' in text, tag + ': retenciones pendientes de emitir')
        ok('Posible retención sin registrar' in text and 'MCOR-PO-T3' in text and '2 % renta + 30 % IVA' in text, tag + ': aviso de posible retención')
        ok(pg.locator('[data-cj="1"]').count() == 1, tag + ': bloque dv-cj presente')
        cj = pg.locator('[data-cj="1"]').first
        ok(cj.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), tag + ': líneas de Caja sin desbordar horizontalmente')
        ok(page_no_hscroll(pg), tag + ': la página no hace scroll horizontal')
        # detalle de Caja
        pg.evaluate("()=>DashV2.ver('caja')")
        pg.wait_for_timeout(300)
        det = pg.locator('#dash-kpi').inner_text()
        ok('Por pagar (recibido) que vence después' in det and '$2,000.00' in det, tag + ': detalle Caja muestra lo que vence después')
        ok('Total por pagar (recibido)' in det and '$3,116.35' in det, tag + ': detalle Caja muestra el total recibido')
        ok('Total cartera normal' in det and '$800.00' in det, tag + ': detalle Caja muestra total cartera normal')
        ok(not errs, tag + ': sin errores JS' + ('' if not errs else ' ' + str(errs[:2])))
        pg.close()

        # --- payload filtrado (Oswal / $saldos=0 / $precios=0 / sin dash.montos) ---
        pg = browser.new_page(viewport={'width': width, 'height': 900})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.add_init_script("localStorage.setItem('mc_profile',JSON.stringify({rol:'usuario',modulos:['dashboard','$saldos=0','$precios=0']}));")
        pg.route('**/functions/v1/**', lambda r: r.fulfill(status=200, content_type='application/json', body='{"ok":true}'))
        pg.goto('http://127.0.0.1:%d/index.html' % PORT)
        pg.wait_for_timeout(800)
        mount(pg, FIXTURE_FILTRADO)
        text = pg.locator('#dash-kpi').inner_text()
        ok('total recibido' not in text and 'cartera normal' not in text, tag + ' filtrado: no aparecen las líneas de totales')
        ok('Retenciones pendientes de emitir' not in text and 'Posible retención' not in text, tag + ' filtrado: no aparecen retenciones')
        ok('$1,116.35' not in text and '$3,116.35' not in text and '$116.35' not in text and '$43.03' not in text, tag + ' filtrado: no aparecen los montos de Caja/retención')
        # waterfall cae a «Sin montos» (no pinta $0.00 de indefinidos)
        ok('Sin montos' in text, tag + ' filtrado: Caja dice «Sin montos»')
        ok(not errs, tag + ' filtrado: sin errores JS' + ('' if not errs else ' ' + str(errs[:2])))
        pg.close()
    browser.close()

srv.shutdown()
sys.exit(1 if bad else 0)
