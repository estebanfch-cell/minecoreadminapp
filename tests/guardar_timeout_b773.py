#!/usr/bin/env python3
"""b773: si el guardado supera 20 s, el front verifica en el servidor (op get).
Si ya se guardó, limpia «Sin guardar» y recarga. Si no, avisa que no se guardó
(Reintentar / Recargar). Una OV despachada no pide chequeo de stock (op productos).
Datos sintéticos; el save se SIMULA (nunca llega al servidor).
"""
import http.server, socketserver, threading, json, os, sys, copy, time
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

def ok(c, msg, info=''):
    global bad
    print(('OK   ' if c else 'FAIL ') + msg + ((' — ' + str(info)[:220]) if (info and not c) else ''))
    if not c:
        bad += 1

ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
P = [
    ('bbbbbbbb-bbbb-4000-8000-000000000001', 'MCORT7731', 'Producto prueba T773-A'),
    ('bbbbbbbb-bbbb-4000-8000-000000000002', 'MCORT7732', 'Producto prueba T773-B'),
    ('bbbbbbbb-bbbb-4000-8000-000000000003', 'MCORT7733', 'Producto prueba T773-C'),
    ('bbbbbbbb-bbbb-4000-8000-000000000004', 'MCORT7734', 'Producto prueba T773-D'),
    ('bbbbbbbb-bbbb-4000-8000-000000000005', 'MCORT7735', 'Producto prueba T773-E'),
]
LIDS = ['cccccccc-cccc-4000-8000-00000000000%d' % i for i in range(1, 6)]
LOC = 'dddddddd-dddd-4000-8000-000000000001'
CUST = 'eeeeeeee-eeee-4000-8000-000000000001'

def lines():
    out = []
    for i, ((pid, sku, name), lid) in enumerate(zip(P, LIDS), start=1):
        out.append({
            'id': lid, 'line_num': i, 'product_id': pid, 'sku': sku,
            'description': name, 'quantity': 2, 'unit_price': 10 + i,
            'subtotal': 2 * (10 + i), 'discount_pct': 0, 'tax_rate': 15,
            'item_type': 'stockedProduct', 'nombre': name, 'uom': 'ea',
        })
    return out

def fx_get(lin=None):
    L = lin if lin is not None else lines()
    return {
        'ok': True,
        'orden': {
            'id': ID, 'order_number': 'MCOR-SO-T773', 'doc_type': 'SO', 'is_quote': False,
            'estado': 'despachada', 'customer_id': CUST, 'location_id': LOC,
            'order_date': '2026-12-04', 'inventory_status': 'fulfilled',
            'payment_status': 'uninvoiced', 'is_cancelled': False, 'is_completed': False,
            'is_invoiced': False, 'is_fully_picked': True, 'version': 8,
            'contact_name': 'Contacto T773', 'tax1_rate': 15, 'subtotal': sum(x['subtotal'] for x in L),
            'total': round(sum(x['subtotal'] for x in L) * 1.15, 2), 'freight': 0,
            'facturar_el': '2026-12-07', 'auto_enviar_factura': True, 'bodega': 'BODEGA PRINCIPAL',
            'updated_by': 'EFCH',
        },
        'cliente': {'id': CUST, 'name': 'Cliente prueba T773', 'ruc': '1790000000001', 'email': 't773@example.com', 'phone': '+593999000000', 'credit_days': 30, 'discount': 0},
        'lineas': L, 'picks': [], 'cajas': [], 'envios': [{'id': 'ship-t773', 'carrier': 'Entrega directa Minecore', 'shipped_date': '2026-12-04T19:34:08.402+00:00'}],
        'actas': [{'id': 'acta-t773', 'estado': 'entregado', 'entregado_at': '2026-12-04T19:34:08.402+00:00'}],
        'pagos': [], 'adjuntos': [], 'plan': [], 'partes': [], 'estados': {}, 'outbox': [],
        'restocks': [],
    }

INIT = """(function(){var x=9999999999;localStorage.setItem('mc_user_name','EFCH');localStorage.setItem('mc_profile',JSON.stringify({nombre:'EFCH',rol:'admin',modulos:['cotizaciones+','ventas+'],empresa:'',master:true,aprobado:true,vinculada:true}));
localStorage.setItem('mc_sess',JSON.stringify({u:'EFCH',p:'x',exp:x*1000}));sessionStorage.setItem('mc_sbt',JSON.stringify({u:'EFCH',t:'T',exp:x}));})();"""

def run_case(browser, width, mode, shots):
    saved_payloads = []
    gets_after_save = []
    ops = []
    productos_n = [0]
    live_lines = [lines()]
    save_hang = {'ms': 21000}

    def handler(route):
        u = route.request.url
        if u.startswith('http://127.0.0.1:%d/' % PORT) or u.startswith('http://local/'):
            path = u.split('://', 1)[1].split('/', 1)[-1].split('?')[0].split('#')[0] or 'index.html'
            f = os.path.join(ROOT, path)
            try:
                route.fulfill(path=f)
            except Exception:
                route.fulfill(status=404, body='')
            return
        if '/storage/v1/' in u or u.endswith(('.png', '.jpg', '.webp', '.ico')):
            route.fulfill(status=404, body='')
            return
        try:
            bd = json.loads(route.request.post_data or '{}')
        except Exception:
            bd = {}
        op = bd.get('op')
        ops.append(op)
        if op == 'productos':
            productos_n[0] += 1
        res = {'ok': True}
        if op == 'get':
            if saved_payloads:
                gets_after_save.append(bd)
                if mode == 'ya_guardo':
                    sent = saved_payloads[-1].get('lineas') or []
                    res = fx_get([{
                        'id': l.get('id') or ('new-%d' % i),
                        'line_num': i,
                        'product_id': l['product_id'], 'sku': l.get('sku'),
                        'description': l.get('description'), 'quantity': l['quantity'],
                        'unit_price': l['unit_price'], 'subtotal': l['quantity'] * l['unit_price'],
                        'discount_pct': l.get('discount_pct') or 0, 'tax_rate': 15,
                        'item_type': 'stockedProduct', 'nombre': l.get('description'),
                    } for i, l in enumerate(sent, start=1)])
                    res['orden']['version'] = 9
                else:
                    res = fx_get(live_lines[0])
            else:
                res = fx_get(live_lines[0])
        elif op == 'save':
            saved_payloads.append(bd)
            time.sleep(save_hang['ms'] / 1000.0)
            res = {'ok': True, 'id': ID, 'order_number': 'MCOR-SO-T773', 'stock_devuelto': []}
        elif op == 'list':
            res = {'ok': True, 'ordenes': []}
        elif op in ('catalogos', 'productos', 'refs', 'pt_refs', 'so_costos', 'clientes', 'meta'):
            res = {'ok': True, 'productos': [], 'bodegas': [], 'terminos': [], 'ordenes': []}
        route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(res, default=str))

    ctx = browser.new_context(viewport={'width': width, 'height': 900 if width > 500 else 844})
    pg = ctx.new_page()
    err = []
    pg.on('pageerror', lambda e: err.append(str(e)[:200]))
    pg.on('dialog', lambda d: d.accept())
    pg.route('**/*', handler)
    pg.add_init_script(INIT)
    pg.goto('http://127.0.0.1:%d/index.html' % PORT, wait_until='domcontentloaded')
    pg.wait_for_timeout(2000)
    pg.evaluate("""(id)=>{document.querySelectorAll('[id$="-screen"]').forEach(function(s){s.style.display='none';});var s=document.getElementById('ventas-screen');s.style.display='block';try{document.getElementById('home-screen').style.display='none';}catch(e){}if(window.Ventas)Ventas.abrir(id);}""", ID)
    pg.wait_for_timeout(2000)
    txt = pg.inner_text('#ventas-screen')
    ok('MCOR-SO-T773' in txt, f'{width}/{mode}: abre la OV despachada de prueba', txt[:200])
    ok(productos_n[0] == 0, f'{width}/{mode}: OV despachada no pide chequeo de stock (op productos={productos_n[0]})')
    # borrar la última línea y guardar
    pg.evaluate("Ventas.idelU('%s')" % LIDS[4])
    pg.wait_for_timeout(400)
    dirty = pg.evaluate("!!document.getElementById('vt-dirty')")
    ok(dirty, f'{width}/{mode}: aparece «Sin guardar» al borrar la línea')
    pg.evaluate('Ventas.ieG()')
    # el timeout de guardado es 20 s + hasta 3 verificaciones
    pg.wait_for_timeout(26000)
    if mode == 'ya_guardo':
        # puede tardar un get extra
        pg.wait_for_timeout(3000)
        dirty2 = pg.evaluate("!!document.getElementById('vt-dirty')")
        fallo = pg.evaluate("!!document.getElementById('mc-fallo')")
        ok(len(saved_payloads) == 1, f'{width}/{mode}: envió un save', len(saved_payloads))
        if saved_payloads:
            sent = [l.get('product_id') for l in saved_payloads[0].get('lineas') or []]
            ok(P[4][0] not in sent and len(sent) == 4, f'{width}/{mode}: el save no incluye la línea borrada', sent)
        ok(len(gets_after_save) >= 1, f'{width}/{mode}: tras el timeout consultó op get')
        ok(not dirty2 and not fallo, f'{width}/{mode}: si ya estaba guardado, quita «Sin guardar» y no deja el aviso de fallo (dirty={dirty2}, fallo={fallo})')
        txt2 = pg.inner_text('#ventas-screen')
        ok('MCORT7735' not in txt2, f'{width}/{mode}: recarga sin la línea borrada', txt2[:200])
    else:
        pg.wait_for_timeout(4000)
        dirty2 = pg.evaluate("!!document.getElementById('vt-dirty')")
        tfallo = pg.evaluate("(document.getElementById('mc-fallo')||{innerText:''}).innerText")
        btns = pg.evaluate("[...document.querySelectorAll('#mc-fallo button')].map(b=>b.textContent)")
        ok(dirty2, f'{width}/{mode}: si no se guardó, sigue «Sin guardar»')
        ok('no se guardó' in tfallo, f'{width}/{mode}: avisa que verificado en el servidor no se guardó', tfallo)
        ok(any('Reintentar' in b for b in btns) and any('Recargar' in b for b in btns), f'{width}/{mode}: botones Reintentar y Recargar', btns)
    pg.screenshot(path=os.path.join(shots, f'b773_{width}_{mode}.png'))
    ok(not err, f'{width}/{mode}: sin errores JS', err[:3])
    ctx.close()

def main():
    shots = os.environ.get('SHOTS', '/tmp/b773-guardar-shots')
    os.makedirs(shots, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--disable-dev-shm-usage'])
        run_case(b, 390, 'ya_guardo', shots)
        run_case(b, 1280, 'no_guardo', shots)
        b.close()
    print('FALLÓ', bad) if bad else print('TODO OK')
    sys.exit(1 if bad else 0)

if __name__ == '__main__':
    main()
