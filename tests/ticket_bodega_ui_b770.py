#!/usr/bin/env python3
"""b770: «Imprimir ticket de bodega» en el portal (Chromium 390 y 1280), servidor local y MCpost simulado (no sale a la red).
- Con ~prep.e.ticket_bodega=1: botón y ⋯ presentes, texto completo (sin desbordar) a 390.
- Ventana: cantidad 1 por defecto, ＋ sube a 2, enviar -> ticket_bodega_enqueue copies=2 con clave, estado «Enviados a impresora», contador.
- Sin el permiso: ni botón ni ⋯."""
import http.server, socketserver, threading, json, os, sys
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
os.chdir(ROOT)
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT = srv.server_address[1]
bad = 0
def ok(c, msg):
    global bad
    print(('OK   ' if c else 'FAIL ') + msg)
    if not c: bad += 1
MOCK = """()=>{window.__calls=[];window.MCpost=(p)=>{window.__calls.push(p);const op=p.op;
  if(op==='prod_get')return Promise.resolve({ok:true,producto:{id:'11111111-2222-3333-4444-555555555555',sku:'PRUEBA000049',name:'PRODUCTO DE PRUEBA',barcode:'0426060007504',linea:'',categoria_contable:'',img:''},proveedores:[]});
  if(op==='prod_list')return Promise.resolve({ok:true,productos:[{id:'11111111-2222-3333-4444-555555555555',sku:'PRUEBA000049'}]});
  if(op==='ticket_bodega_cuenta')return Promise.resolve({ok:true,ticket_bodega:1,cuenta:'enviadas_a_impresora',enviadas:3});
  if(op==='ticket_bodega_enqueue')return Promise.resolve({ok:true,ticket_bodega:1,job:{id:'11111111-1111-1111-1111-111111111111',status:'accepted_by_cups'}});
  return Promise.resolve({ok:true});};}"""
STUB = """()=>{if(window.MCLblUI){window.MCLblUI.bodegaPdfB64=function(){return Promise.resolve('JVBERi0xLjQKc3R1Yg==');};}}"""
BUILD = """()=>{const d=document.createElement('div');d.id='tbtest';
  const o={product_id:'11111111-2222-3333-4444-555555555555',sku:'PRUEBA000049',nombre:'PRODUCTO DE PRUEBA'};
  d.innerHTML='<div style="display:flex;gap:6px;flex-wrap:wrap">'+MCTicketBodega.btnHtml(o)+'</div><div class="pk-nm" style="display:flex">'+MCTicketBodega.menuHtml(o)+'</div>';
  document.body.appendChild(d); var L=document.getElementById('login'); if(L) L.style.display='none';}"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for width, perm in ((390, True), (1280, True), (390, False)):
        pg = b.new_page(viewport={'width': width, 'height': 844})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        mods = ['inventario'] + (['~prep.e.ticket_bodega=1'] if perm else [])
        pg.add_init_script("localStorage.setItem('mc_profile',JSON.stringify(%s));" % json.dumps({'rol': 'usuario', 'modulos': mods}))
        pg.route('**/functions/v1/**', lambda r: r.fulfill(status=200, content_type='application/json', body='{"ok":true}'))
        pg.goto('http://127.0.0.1:%d/index.html' % PORT)
        pg.wait_for_timeout(1200)
        pg.evaluate(MOCK)
        pg.evaluate(STUB)
        pg.evaluate(BUILD)
        tag = 'Chromium %d %s' % (width, 'con permiso' if perm else 'sin permiso')
        nb, nm = pg.locator('#tbtest .tb-btn').count(), pg.locator('#tbtest .tb-more').count()
        if not perm:
            ok(nb == 0 and nm == 0, tag + ': sin botón ni ⋯')
        else:
            ok(nb == 1 and nm == 1, tag + ': botón y ⋯ presentes')
            btn = pg.locator('#tbtest .tb-btn').first
            ok(btn.inner_text().strip() == 'Imprimir ticket de bodega', tag + ': texto del botón')
            ok(not btn.evaluate("e=>e.scrollWidth>e.clientWidth+1"), tag + ': texto del botón sin desbordar')
            btn.click(); pg.wait_for_timeout(400)
            ok(pg.locator('#tb-ov').count() == 1, tag + ': abre la ventana de cantidad')
            ok(pg.input_value('#tb-n') == '1', tag + ': cantidad 1 por defecto')
            ok('3' in pg.locator('#tb-cnt').inner_text(), tag + ': contador «Enviados a impresora: 3»')
            pg.click('.tb-q button[data-d="1"]')
            ok(pg.input_value('#tb-n') == '2', tag + ': ＋ sube a 2')
            go = pg.locator('#tb-go')
            ok(not go.evaluate("e=>e.scrollWidth>e.clientWidth+1"), tag + ': botón de enviar sin desbordar')
            go.click(); pg.wait_for_timeout(1000)
            ok(pg.locator('#tb-st').inner_text().strip() == 'Enviados a impresora', tag + ': estado «Enviados a impresora»')
            calls = pg.evaluate("window.__calls.filter(c=>String(c.op||'').startsWith('ticket'))")
            enq = [c for c in calls if c.get('op') == 'ticket_bodega_enqueue']
            ok(len(enq) == 1 and enq[0].get('copies') == 2 and bool(enq[0].get('idempotency_key')) and bool(enq[0].get('pdf_b64')), tag + ': un ticket_bodega_enqueue copies=2 con clave y pdf_b64')
            pg.evaluate("()=>{const d=document.getElementById('tb-ov'); if(d) d.remove();}")
            pg.locator('#tbtest .tb-more').first.click(); pg.wait_for_timeout(300)
            ok(pg.locator('#tb-menu').count() == 1 and 'Imprimir ticket de bodega' in pg.locator('#tb-menu').inner_text(), tag + ': ⋯ abre «Imprimir ticket de bodega»')
        ok(not errs, tag + ': sin errores JS' + ('' if not errs else ' ' + str(errs[:2])))
        pg.close()
    b.close()
srv.shutdown()
sys.exit(1 if bad else 0)
