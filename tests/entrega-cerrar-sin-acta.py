#!/usr/bin/env python3
"""«Cerrar sin acta» en Entregar orden (t2195u): interruptor por usuario, último ítem del menú, aviso + motivo obligatorio. Datos ficticios."""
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

b = re.search(r"var MC_BUILD='(\d+)'", HTML)
assert b and int(b.group(1)) >= 745, "build"
assert "ent.e.cerrar_sin_acta" in HTML and "Ac('ent.e.cerrar_sin_acta'" in HTML, "registro del interruptor (Usuarios)"
assert "base.push('~ent.e.cerrar_sin_acta=1')" in HTML, "guardado admin"
assert "k==='ent.e.cerrar_sin_acta'" in HTML, "MCcan opt-in (apagado por defecto)"

start = HTML.find("var MCEnt=(function(){")
end = HTML.find("/* b353 t628:")
ent = HTML[start:end]
assert "function cerrarSinActa(" in ent, "MCEnt slice"
mc_ea = re.search(r"function MCea\(k\)\{.*\}\n", HTML).group(0)
mc_can = re.search(r"function MCcan\(k\)\{.*\}\n", HTML).group(0)
mc_toks = re.search(r"function MCPtoks\(m\)\{.*\}\n", HTML).group(0)


def page_for(mods: list[str]) -> str:
    return f"""<!doctype html><meta charset="utf-8"><title>csa</title>
<div id="maes-screen"></div><div id="result">WAIT</div>
<script>
var calls=[],cerrada=false,failNext=false;
window.alert=function(){{}};
function getUserName(){{return 'Oswal';}}function getPin(){{return '1';}}
var PROFILE={{rol:'usuario',modulos:{json.dumps(mods)}}};
function getProfile(){{return PROFILE;}}
{mc_toks}
{mc_ea}
{mc_can}
function mcEntStOn(){{return true;}}
function MCerr(e){{return String(e&&e.message||e);}}function toast(){{}}
function MCsbGet(){{return {{t:'tok',u:'Oswal'}};}}
window.MCnom={{quien:function(s){{return s;}},nom:function(s){{return s;}}}};
var MCFirmaR={{boton:function(){{return '';}},abrir:function(){{}},_fir:{{}},_cnt:{{}}}};
var MCrow={{html:function(o){{return '<div class="mcrow" '+(o.attrs||'')+'><b>'+o.num+'</b>'+o.tags+'<span>'+o.right+'</span>'+o.lines.map(function(l){{return '<div>'+(typeof l==='string'?l:l.h)+'</div>';}}).join('')+'</div>';}}}};
var SO={{id:'11111111-1111-1111-1111-111111111111',order_number:'MCOR-SO-009001',cliente:'CLIENTE PRUEBA SA',ship_estado:'pendiente',lineas:2,enviado_entregas_at:'2026-12-01T10:00:00Z'}};
var ST={{id:'22222222-2222-2222-2222-222222222222',kind:'st',order_number:'MCOR-ST-009001',cliente:'BODEGA → CONSIG',ship_estado:'pendiente',lineas:1,enviado_entregas_at:'2026-12-01T09:00:00Z'}};
var HECHA={{id:'33333333-3333-3333-3333-333333333333',order_number:'MCOR-SO-009002',cliente:'OTRO CLIENTE',entregado_at:'2026-12-01T15:00:00Z',entregado_por:'Oswal',sin_acta:true,cierre_motivo:'retiró sin firma'}};
function MCpost(b){{calls.push(b);
  if(b.op==='ent_list')return Promise.resolve({{ok:true,ordenes:cerrada?[ST]:[JSON.parse(JSON.stringify(SO)),ST],entregadas:cerrada?[HECHA]:[]}});
  if(b.op==='ent_cerrar_sin_acta'){{if(failNext){{failNext=false;return Promise.resolve({{ok:false,error:'Escribe el motivo (al menos 5 letras) para cerrar sin acta.'}});}}cerrada=true;return Promise.resolve({{ok:true,entregada:true,sin_acta:true}});}}
  return Promise.resolve({{ok:true}});
}}
window.fetch=function(){{return Promise.resolve({{json:function(){{return Promise.resolve({{ok:true,checklist:false}});}}}});}};
{ent}
function mal(s){{document.getElementById('result').textContent='FAIL '+s;document.title='FAIL';}}
function ok(){{document.getElementById('result').textContent='OK';document.title='OK';}}
var WL='';function wait(f,l){{WL=l||WL;return new Promise(function(r,j){{var i=0;(function t(){{if(f())return r();if(++i>60)return j(new Error('timeout:'+(l||'?')));setTimeout(t,50);}})();}});}}
function menuItems(id){{var b=document.querySelector('[data-ent="'+id+'"] .ent-acta');b.click();return wait(function(){{return document.getElementById('ent-mn');}},'menu').then(function(){{return Array.prototype.map.call(document.querySelectorAll('#ent-mn button'),function(x){{return x.textContent;}});}});}}
MCEnt.init();
wait(function(){{return document.querySelector('[data-ent="'+SO.id+'"]');}}).then(function(){{
  return menuItems(SO.id);}}).then(function(items){{
  var tiene=items.indexOf('Cerrar sin acta…')>=0;
  var ON={json.dumps('~ent.e.cerrar_sin_acta=1' in mods)};
  if(!ON){{if(tiene)return mal('apagado: no debe aparecer');
    if(items.length!==5)return mal('menú original cambió: '+items.join('|'));return ok();}}
  if(!tiene)return mal('encendido: falta la opción');
  if(items[items.length-1]!=='Cerrar sin acta…')return mal('no es la última: '+items.join('|'));
  /* ST: sin menú de acta ni cierre */
  if(document.querySelector('[data-ent="'+ST.id+'"] .ent-acta'))return mal('la ST tiene menú de acta');
  if(MCEnt.puedeCierre(ST.id))return mal('puedeCierre(ST)');
  var op=Array.prototype.filter.call(document.querySelectorAll('#ent-mn button'),function(x){{return x.textContent==='Cerrar sin acta…';}})[0];
  op.click();
  var d=document.getElementById('ent-csa');if(!d)return mal('sin diálogo');
  var t=d.textContent;
  if(t.indexOf('no tiene fotos ni firmas')<0)return mal('aviso fotos/firmas');
  if(t.indexOf('¿Seguro?')<0)return mal('¿Seguro?');
  var s=document.getElementById('ent-csa-s'),m=document.getElementById('ent-csa-m');
  if(!s.disabled)return mal('confirmar habilitado sin motivo');
  s.click();if(calls.some(function(c){{return c.op==='ent_cerrar_sin_acta';}}))return mal('envió sin motivo');
  m.value='ab';m.dispatchEvent(new Event('input'));if(!s.disabled)return mal('habilitado con motivo corto');
  m.value='   ';m.dispatchEvent(new Event('input'));if(!s.disabled)return mal('habilitado con espacios');
  /* error del servidor: el diálogo queda abierto con el mensaje */
  failNext=true;m.value='cliente retiró sin firma';m.dispatchEvent(new Event('input'));if(s.disabled)return mal('no se habilita con motivo válido');
  s.click();
  return wait(function(){{return document.getElementById('ent-csa-e').textContent.length>0;}},'error').then(function(){{
    if(!document.getElementById('ent-csa'))return mal('el diálogo se cerró tras el error');
    if(s.disabled)return mal('no se puede reintentar');
    s.click();
    return wait(function(){{return !document.getElementById('ent-csa');}},'cierra').then(function(){{
      var c=calls.filter(function(x){{return x.op==='ent_cerrar_sin_acta';}});
      if(c.length!==2)return mal('llamadas '+c.length);
      if(c[1].id!==SO.id||c[1].motivo!=='cliente retiró sin firma')return mal('cuerpo '+JSON.stringify(c[1]));
      return wait(function(){{return !document.querySelector('[data-ent="'+SO.id+'"]:not([data-hecha])')&&document.querySelector('[data-hecha="1"]');}},'hecha').then(function(){{
        var h=document.querySelector('[data-hecha="1"]').textContent;
        if(h.indexOf('Cerrada sin acta')<0)return mal('etiqueta Entregadas: '+h);
        if(document.querySelector('[data-hecha="1"] .e-mini.ok:nth-of-type(2)'))return mal('marca acta ✓ falsa');
        ok();}});}});}});
}}).catch(function(e){{mal('excepción '+(e&&e.message||e));}});
</script>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if "favicon" in self.path:
            self.send_response(204)
            self.end_headers()
            return
        data = PAGES[self.path.split("?")[0]].encode()
        self.send_response(200)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        return


PAGES = {
    "/on.html": page_for(["~ent.e.firma=1", "~ent.e.cerrar_sin_acta=1"]),
    "/off.html": page_for(["~ent.e.firma=1"]),
}


def main():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                args=["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
            )
            for name in ("off", "on"):
                for w in (390, 1280):
                    page = browser.new_page(viewport={"width": w, "height": 900})
                    errs = []
                    page.on("pageerror", lambda e: errs.append(str(e)))
                    page.goto(f"{base}/{name}.html", wait_until="domcontentloaded", timeout=15000)
                    page.wait_for_function("document.title==='OK' || document.title==='FAIL'", timeout=12000)
                    title = page.title()
                    result = page.inner_text("#result")
                    page.close()
                    if title != "OK" or errs:
                        raise SystemExit(f"{name} {w} {result} {errs}")
                    print(name, w, "OK")
            browser.close()
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
