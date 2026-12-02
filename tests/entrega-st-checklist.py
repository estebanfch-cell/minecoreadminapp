#!/usr/bin/env python3
"""Entregar una transferencia no usa la lista de OV (ent-checklist). t2176u."""
from __future__ import annotations

import http.server
import json
import re
import socketserver
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "index.html").read_text()
SW = (ROOT / "sw.js").read_text()
EDGE = (ROOT / "edge-patches" / "ent-checklist.ts").read_text()

assert int(re.search(r"var MC_BUILD='(\d+)'", HTML).group(1)) >= 736, "build"
assert re.search(r"var SWV='b(\d+)'", SW) and int(re.search(r"var SWV='b(\d+)'", SW).group(1)) >= 736, "sw"
assert "if(esSt()){S.chk={checklist:false}" in HTML, "guardia ST en chkCargar"
assert "select id from app.sales_orders where id=" in EDGE, "guardia SO en ent-checklist"

start = HTML.find("var MCEnt=(function(){")
end = HTML.find("/* b353 t628:")
ent = HTML[start:end]
assert "function chkCargar()" in ent and "function esSt(" in ent, "MCEnt slice"

ST_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
PAGE = f"""<!doctype html><meta charset="utf-8"><title>st-chk</title>
<div id="maes-screen"></div><div id="result">WAIT</div>
<script>
var fetches=[];
window.alert=function(){{}};
function getUserName(){{return 'Oswal';}}function getPin(){{return '1';}}
function getProfile(){{return {{rol:'usuario',modulos:['~ent.checklist=1','~ent.e.st=1','~ent.e.firma=1']}};}}
function MCcan(){{return false;}}function mcEntStOn(){{return true;}}
function MCerr(e){{return String(e&&e.message||e);}}function toast(){{}}
function MCsbGet(){{return {{t:'tok',u:'Oswal'}};}}
window.MCnom={{quien:function(s){{return s;}},nom:function(s){{return s;}}}};
var MCFirmaR={{boton:function(){{return '';}},abrir:function(){{}}}};
var ST_ID={json.dumps(ST_ID)};
var ST_LINES=[
  {{id:'l1',line_num:1,sku:'MCOR009001',nombre:'PRODUCTO PRUEBA A',cantidad:6,from_sub:'4-C',to_sub:'DESTINO PRUEBA'}},
  {{id:'l2',line_num:2,sku:'MCOR009002',nombre:'PRODUCTO PRUEBA B',cantidad:3,from_sub:'4-C',to_sub:'DESTINO PRUEBA'}}
];
function MCpost(b){{
  if(b.op==='ent_get')return Promise.resolve({{ok:true,kind:'st',orden:{{id:b.id,order_number:'MCOR-ST-009001',cliente:'CLIENTE PRUEBA · BODEGA PRINCIPAL → CONSIGNACIÓN',desde:'BODEGA PRINCIPAL',hacia:'CONSIGNACIÓN',estado:'en_transito'}},lineas:ST_LINES,fotos:[],entrega:null}});
  return Promise.resolve({{ok:false,error:'no'}});
}}
window.fetch=function(url){{fetches.push(String(url));
  return Promise.resolve({{json:function(){{return Promise.resolve({{ok:true,checklist:true,precios:false,lineas:[],marcadas:[],n:0,listo:false}});}}}});
}};
{ent}
function mal(s){{document.getElementById('result').textContent='FAIL '+s;document.title='FAIL';}}
MCEnt.abrir(ST_ID);
setTimeout(function(){{
  var d=document.getElementById('ent');
  var t=(d&&d.textContent)||'';
  if(fetches.some(function(u){{return u.indexOf('ent-checklist')>=0;}}))return mal('llamo checklist OV');
  if(document.getElementById('ent-chk-n'))return mal('contador OV');
  if(t.indexOf('Lista con el cliente')>=0)return mal('lista OV');
  if(t.indexOf('Marca todas las líneas')>=0)return mal('bloquea');
  if(t.indexOf('MCOR-ST-009001')<0)return mal('numero');
  if(t.indexOf('PRODUCTO PRUEBA A')<0||t.indexOf('MCOR009001')<0)return mal('linea1');
  if(t.indexOf('PRODUCTO PRUEBA B')<0||t.indexOf('MCOR009002')<0)return mal('linea2');
  if(!document.getElementById('ent-ts0')||!document.getElementById('ent-ts1'))return mal('destinos');
  var f=document.getElementById('ent-firmar'),g=document.getElementById('ent-guardar');
  if(!f||f.disabled)return mal('firmar bloqueado');
  if(!g||!g.disabled)return mal('entregar sin evidencia');
  if(t.indexOf('Toma una foto o pide la firma')<0)return mal('pide evidencia');
  document.getElementById('result').textContent='OK';
  document.title='OK';
}},80);
</script>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if "favicon" in self.path:
            self.send_response(204)
            self.end_headers()
            return
        data = PAGE.encode()
        self.send_response(200)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        return


def main():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{httpd.server_address[1]}/t.html"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                args=["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
            )
            for w in (390, 1280):
                page = browser.new_page(viewport={"width": w, "height": 1100})
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_function("document.title==='OK' || document.title==='FAIL'", timeout=8000)
                title = page.title()
                result = page.inner_text("#result")
                page.close()
                if title != "OK":
                    raise SystemExit(f"{w} {result}")
                print(w, "OK")
            browser.close()
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
