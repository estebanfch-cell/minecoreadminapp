#!/usr/bin/env python3
"""«Crear PO de OV» en Acciones (t2208u MD-45): interruptor por usuario, picker de proveedor, sin precios en la UI. Datos ficticios."""
from __future__ import annotations

import http.server
import json
import re
import socketserver
import threading
from pathlib import Path
from string import Template

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "index.html").read_text()
SW = (ROOT / "sw.js").read_text()

b = re.search(r"var MC_BUILD='(\d+)'", HTML)
assert b and int(b.group(1)) >= 750, "build"
assert "Crear PO de OV" in HTML, "etiqueta del menú"
assert "Duplicar a PO" not in HTML, "la etiqueta pedida es «Crear PO de OV», no «Duplicar a PO»"
assert "Ac('ov.e.crear_po'" in HTML, "registro del interruptor (Usuarios)"
assert "base.push('~ov.e.crear_po=1')" in HTML, "guardado admin"
assert "k==='ov.e.crear_po'" in HTML, "MCcan opt-in (apagado por defecto)"
assert "x[1]!=='ov.e.crear_po'" in HTML, "plantillas no lo encienden"
assert "api({op:'po_from_so'" in HTML, "alta va por po_from_so"
assert "api({op:'po_vendors'" in HTML, "busca proveedores con po_vendors"
assert "accRun(\\'crearPo\\')" in HTML or "accRun('crearPo')" in HTML
pov = HTML[HTML.find("function accPovOpen("):HTML.find("function renderDetalle()")]
assert "Crear OC" in pov
assert "unit_price" not in pov and "unitPrice" not in pov
assert "SWV='b752'" in SW or "b752" in SW

mc_ea = re.search(r"function MCea\(k\)\{.*\}\n", HTML).group(0)
mc_can = re.search(r"function MCcan\(k\)\{.*\}\n", HTML).group(0)
mc_toks = re.search(r"function MCPtoks\(m\)\{.*\}\n", HTML).group(0)
mcacc = re.search(r"window\.MCAcc=\(function\(\)\{.*?\n\}\)\(\);", HTML, re.S).group(0)
assert "vt-acc-lab" in mcacc
acc_item = mcacc + "\nfunction accItem(ico,lab,fn,opt){return MCAcc.item(ico,lab,fn,opt);}\n"
start = HTML.find("var _povVres=[],_povSel=null")
end = HTML.find("function renderDetalle()")
assert start > 0 and end > start
picker = HTML[start:end]

PAGE = Template(r"""<!doctype html><meta charset="utf-8"><title>pov</title>
<style>.vt-acc-item{display:block}.chip{padding:8px 12px}</style>
<div id="acc"></div><div id="result">WAIT</div>
<script>
var calls=[];
window.alert=function(s){window._alert=String(s||'');};
window.toast=function(s){window._toast=String(s||'');};
function getUserName(){return 'Prueba';}function getPin(){return '1';}
var PROFILE={rol:'admin',modulos:__MODS__};
function getProfile(){return PROFILE;}
__MC_TOKS__
__MC_EA__
__MC_CAN__
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function MCerr(e){return String(e&&e.message||e);}
function openMod(m){window._mod=m;}
window.Compras={abrir:function(id){window._opened=id;}};
var VENDORS=[{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',name:'PROVEEDOR PRUEBA SA',ruc:'1790000000001'},{id:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',name:'OTRO PROVEEDOR CIA LTDA',ruc:'1790000000002'}];
function api(b){calls.push(JSON.parse(JSON.stringify(b)));
  if(b.op==='po_vendors'){var q=String(b.q||'').toUpperCase();var L=VENDORS.filter(function(v){return !q||v.name.indexOf(q)>=0;});return Promise.resolve({ok:true,vendors:L});}
  if(b.op==='po_from_so'){if(!b.vendor_id)return Promise.resolve({ok:false,error:'Elige el proveedor'});return Promise.resolve({ok:true,id:'cccccccc-cccc-cccc-cccc-cccccccccccc',order_number:'MCOR-PO-009001',so:'MCOR-SO-009001',n_lineas:2,sin_precio:0});}
  return Promise.resolve({ok:true});
}
__ACC_ITEM__
function accGroup(items){items=(items||[]).filter(Boolean);return items.length?'<div class="vt-acc-g">'+items.join('')+'</div>':'';}
var cur={orden:{id:'11111111-1111-1111-1111-111111111111',order_number:'MCOR-SO-009001',is_quote:__ES_Q__,is_cancelled:__CANC__}};
function accHtml(o,esQ,w){
  var doc=[];
  if(w)doc.push(accItem('📋','Duplicar','Ventas.accRun(\'duplicar\')'));
  if(w&&!esQ&&!o.is_cancelled&&typeof MCcan==='function'&&MCcan('ov.e.crear_po'))doc.push(accItem('🛒','Crear PO de OV','Ventas.accRun(\'crearPo\')'));
  return accGroup(doc);
}
var Ventas={};
function accOnKey(e){if(e.key==='Escape'||e.key==='Esc'){if(document.getElementById('vt-pov-sheet'))accPovClose();}}
function accClose(){}
__PICKER__
Ventas.accPovOpen=accPovOpen;Ventas.accPovClose=accPovClose;Ventas.accPovBuscar=accPovBuscar;Ventas.accPovElegir=accPovElegir;Ventas.accPovOk=accPovOk;
Ventas.accRun=function(k){if(k==='crearPo')return accPovOpen();};
function mal(s){document.getElementById('result').textContent='FAIL '+s;document.title='FAIL';}
function ok(){document.getElementById('result').textContent='OK';document.title='OK';}
function wait(f,l){return new Promise(function(r,j){var i=0;(function t(){if(f())return r();if(++i>80)return j(new Error('timeout:'+(l||'?')));setTimeout(t,50);})();});}
(function(){
var o=cur.orden;
document.getElementById('acc').innerHTML=accHtml(o,!!o.is_quote,true);
var labels=Array.prototype.map.call(document.querySelectorAll('.vt-acc-lab'),function(x){return x.textContent;});
var ON=__ON__;
var tiene=labels.indexOf('Crear PO de OV')>=0;
if(!ON){if(tiene)return mal('apagado: no debe aparecer');if(labels.indexOf('Duplicar')<0)return mal('falta Duplicar');ok();}
else if(o.is_quote){if(tiene)return mal('cotización: no debe aparecer');ok();}
else if(o.is_cancelled){if(tiene)return mal('cancelada: no debe aparecer');ok();}
else {
  if(!tiene)return mal('encendido: falta la opción');
  if(!MCcan('ov.e.crear_po'))return mal('MCcan');
  Ventas.accRun('crearPo');
  wait(function(){return document.getElementById('vt-pov-sheet');},'sheet').then(function(){
    var t=document.getElementById('vt-pov-sheet').textContent;
    if(t.indexOf('Crear PO de OV')<0)throw new Error('título');
    if(/\$\s*\d/.test(t)||/precio de venta/i.test(t))throw new Error('no debe mostrar precios: '+t);
    return wait(function(){return document.querySelectorAll('.vt-pov-item').length>=1;},'lista-inicial');
  }).then(function(){
    var q=document.getElementById('vt-pov-q');
    q.value='PRUEBA';q.dispatchEvent(new Event('input',{bubbles:true}));
    return wait(function(){
      var items=document.querySelectorAll('.vt-pov-item');
      return items.length===1 && items[0].textContent.indexOf('PROVEEDOR PRUEBA SA')>=0;
    },'filtro');
  }).then(function(){
    var items=document.querySelectorAll('.vt-pov-item');
    if(/\$/.test(items[0].textContent))throw new Error('precio en la lista');
    items[0].click();
    var okb=document.getElementById('vt-pov-ok');
    if(okb.disabled)throw new Error('botón sigue deshabilitado');
    okb.click();
    return wait(function(){return window._opened==='cccccccc-cccc-cccc-cccc-cccccccccccc';},'abrir');
  }).then(function(){
    var sent=calls.filter(function(c){return c.op==='po_from_so';})[0];
    if(!sent)throw new Error('no llamó po_from_so');
    if(sent.vendor_id!=='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')throw new Error('vendor');
    if(sent.so_id!==cur.orden.id)throw new Error('so_id');
    if(sent.unit_price!=null||(sent.lineas&&sent.lineas.length))throw new Error('el cliente no debe mandar precios ni líneas');
    if(window._mod!=='voc')throw new Error('no abrió voc');
    if(document.getElementById('vt-pov-sheet'))throw new Error('el diálogo no se cerró');
    ok();
  }).catch(function(e){mal(String(e&&e.message||e));});
}
})();
</script>
""")


PAGE_RAW = PAGE.template

def page_for(mods, es_q=False, cancelled=False):
    return (PAGE_RAW
        .replace("__MODS__", json.dumps(mods))
        .replace("__MC_TOKS__", mc_toks)
        .replace("__MC_EA__", mc_ea)
        .replace("__MC_CAN__", mc_can)
        .replace("__ACC_ITEM__", acc_item)
        .replace("__PICKER__", picker)
        .replace("__ES_Q__", "true" if es_q else "false")
        .replace("__CANC__", "true" if cancelled else "false")
        .replace("__ON__", "true" if "~ov.e.crear_po=1" in mods else "false")
    )


def serve(pages):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = pages.get(self.path)
            if body is None:
                self.send_response(404); self.end_headers(); return
            data = body.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        def log_message(self, *a):
            pass
    httpd = socketserver.TCPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main():
    pages = {
        "/off.html": page_for([]),
        "/on.html": page_for(["~ov.e.crear_po=1"]),
        "/sq.html": page_for(["~ov.e.crear_po=1"], es_q=True),
        "/canc.html": page_for(["~ov.e.crear_po=1"], cancelled=True),
        "/oswaldo.html": page_for(["$precios=0", "$costos=0"]),
    }
    httpd = serve(pages)
    host = f"http://127.0.0.1:{httpd.server_address[1]}"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--headless=new","--no-sandbox","--disable-gpu"])
        for path, label in [("/off.html", "off"), ("/on.html", "on"), ("/sq.html", "sq"), ("/canc.html", "canc"), ("/oswaldo.html", "oswaldo")]:
            page = browser.new_page()
            page.goto(host + path, wait_until="domcontentloaded")
            page.wait_for_function("() => document.title==='OK' || document.title==='FAIL'", timeout=15000)
            title = page.title()
            if title != "OK":
                txt = page.inner_text("#result")
                raise SystemExit(f"{label}: {txt}")
            page.close()
        browser.close()
    httpd.shutdown()
    print("OK ov-crear-po")


if __name__ == "__main__":
    main()
