#!/usr/bin/env python3
"""Ficha del cliente · Códigos: buscar en la lista, agregar y editar en el sitio (t2200u). Datos ficticios."""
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
assert b and int(b.group(1)) >= 746, "build"
assert "var SWV='b746'" in SW, "sw"
assert "function formCodHtml(" in HTML and "function bindPicker(" in HTML, "formulario en línea"
assert "Buscar código, MCOR o descripción" in HTML, "buscador de la lista"
assert "nuevo:true" in HTML, "alta rechaza duplicado"

start = HTML.find("  window.MCCodCli=(function(){")
end = HTML.find("  window.MCAtraso=(function(){", start)
ent = HTML[start:end]
assert "function pintarFicha(" in ent

PAGE = r"""<!doctype html><meta charset="utf-8"><title>codcli</title>
<div id="host" data-id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"></div>
<div id="result">WAIT</div>
<script>
window.alert=function(s){window._alert=String(s);};
window.confirm=function(){return true;};
function getProfile(){return {rol:'admin',modulos:['~cot.codcli=1']};}
function MCcan(k){return k==='cot.codcli';}
function MCsbGet(){return {t:'tok'};}
function mcEsCliV(){return false;}
var ROWS=[
  {codigo:'CLI-A',sku:'MCOR009001',nombre:'PRODUCTO PRUEBA A',descripcion:'ref A del cliente',product_id:'11111111-1111-1111-1111-111111111111',confirmado_por:'EFCH',confirmado_at:'2026-12-01T10:00:00'},
  {codigo:'CLI-B',sku:'MCOR009002',nombre:'PRODUCTO PRUEBA B',descripcion:'ref B',product_id:'22222222-2222-2222-2222-222222222222',confirmado_por:'EFCH',confirmado_at:'2026-12-01T11:00:00'}
];
var PRODS=[
  {id:'11111111-1111-1111-1111-111111111111',sku:'MCOR009001',nombre:'PRODUCTO PRUEBA A'},
  {id:'33333333-3333-3333-3333-333333333333',sku:'MCOR009003',nombre:'PRODUCTO PRUEBA C NUEVO'}
];
var calls=[];
window.fetch=function(url,opt){
  var b={};try{b=JSON.parse(opt&&opt.body||'{}');}catch(e){}
  calls.push(b);
  var j;
  if(b.op==='ficha')j={ok:true,codigos:JSON.parse(JSON.stringify(ROWS))};
  else if(b.op==='buscar'){var q=String(b.q||'').toUpperCase();j={ok:true,productos:PRODS.filter(function(p){return (p.sku+' '+p.nombre).toUpperCase().indexOf(q)>=0;})};}
  else if(b.op==='confirmar'){
    if(!b.nuevo) {j={ok:false,error:'esperado nuevo'};}
    else if(!b.product_id){j={ok:false,error:'ese producto no está en el inventario'};}
    else if(!String(b.codigo||'').trim()){j={ok:false,error:'datos'};}
    else if(ROWS.some(function(r){return r.codigo.toUpperCase()===String(b.codigo).trim().toUpperCase();})) j={ok:false,error:'Ese código ya está asignado a este cliente (MCOR009001).'};
    else {var p=PRODS.filter(function(x){return x.id===b.product_id;})[0];ROWS.push({codigo:String(b.codigo).trim().toUpperCase(),sku:p.sku,nombre:p.nombre,descripcion:b.descripcion||'',product_id:p.id,confirmado_por:'EFCH',confirmado_at:'2026-12-02T08:00:00'});j={ok:true,codigo:b.codigo,sku:p.sku};}
  }
  else if(b.op==='editar'){
    var i=-1;ROWS.forEach(function(r,k){if(r.codigo===b.codigo)i=k;});
    if(i<0)j={ok:false,error:'ese código no estaba guardado'};
    else if(b.codigo_nuevo && b.codigo_nuevo!==b.codigo && ROWS.some(function(r){return r.codigo===String(b.codigo_nuevo).toUpperCase();})) j={ok:false,error:'Ese código ya está asignado a este cliente (MCOR009001).'};
    else if(b.product_id && !PRODS.concat([{id:'22222222-2222-2222-2222-222222222222',sku:'MCOR009002',nombre:'PRODUCTO PRUEBA B'}]).some(function(x){return x.id===b.product_id;})) j={ok:false,error:'ese producto no está en el inventario'};
    else {var p=(PRODS.concat([{id:'22222222-2222-2222-2222-222222222222',sku:'MCOR009002',nombre:'PRODUCTO PRUEBA B'}])).filter(function(x){return x.id===b.product_id;})[0]||ROWS[i];
      ROWS[i]={codigo:String(b.codigo_nuevo||b.codigo).toUpperCase(),sku:p.sku,nombre:p.nombre,descripcion:b.descripcion==null?ROWS[i].descripcion:b.descripcion,product_id:p.id,confirmado_por:'EFCH',confirmado_at:'2026-12-02T08:10:00'};j={ok:true};}
  }
  else if(b.op==='borrar'){ROWS=ROWS.filter(function(r){return r.codigo!==b.codigo;});j={ok:true};}
  else j={ok:false,error:'op'};
  return Promise.resolve({json:function(){return Promise.resolve(j);}});
};
""" + ent + r"""
function mal(s){document.getElementById('result').textContent='FAIL '+s;document.title='FAIL';}
function ok(){document.getElementById('result').textContent='OK';document.title='OK';}
function wait(f,l){return new Promise(function(r,j){var i=0;(function t(){if(f())return r();if(++i>80)return j(new Error('timeout:'+l));setTimeout(t,50);})();});}
var host=document.getElementById('host');
MCCodCli.ficha(host);
wait(function(){return host.textContent.indexOf('CLI-A')>=0;},'ficha').then(function(){
  var q=document.getElementById('cc-q');if(!q)return mal('sin buscador');
  q.value='CLI-B';q.dispatchEvent(new Event('input'));
  if(host.textContent.indexOf('CLI-A')>=0)return mal('filtro no oculta A');
  if(host.textContent.indexOf('CLI-B')<0)return mal('filtro pierde B');
  q.value='';q.dispatchEvent(new Event('input'));
  /* agregar: producto obligatorio, código obligatorio, búsqueda al escribir, duplicado, alta ok */
  document.getElementById('cc-addcli').click();
  var f=host.querySelector('#cc-addbox .cc-form');if(!f)return mal('sin formulario de alta');
  if(document.getElementById('cc-addcli').hidden!==true)return mal('el botón no se oculta');
  f.querySelector('.cc-ok').click();
  if((f.querySelector('.cc-err').textContent||'').indexOf('producto')<0)return mal('no exige producto');
  var inp=f.querySelector('.cc-pq');inp.value='MCOR009003';inp.dispatchEvent(new Event('input'));
  return wait(function(){return f.querySelectorAll('.cc-nres [data-i]').length>0;},'buscar').then(function(){
    f.querySelector('.cc-nres [data-i]').click();
    if(f.getAttribute('data-pid')!=='33333333-3333-3333-3333-333333333333')return mal('no eligió producto');
    f.querySelector('.cc-ok').click();
    if((f.querySelector('.cc-err').textContent||'').indexOf('código')<0)return mal('no exige código');
    f.querySelector('.cc-nc').value='CLI-A';f.querySelector('.cc-nd').value='desc nueva';
    f.querySelector('.cc-ok').click();
    return wait(function(){return f.querySelector('.cc-err').textContent.indexOf('ya está asignado')>=0;},'dup').then(function(){
      f.querySelector('.cc-nc').value='CLI-C';
      f.querySelector('.cc-ok').click();
      return wait(function(){return host.textContent.indexOf('CLI-C')>=0 && !document.querySelector('#cc-addbox .cc-form');},'alta').then(function(){
        var c=calls.filter(function(x){return x.op==='confirmar'&&x.codigo&&String(x.codigo).toUpperCase()==='CLI-C';})[0];
        if(!c||!c.nuevo||c.descripcion!=='desc nueva')return mal('cuerpo alta '+JSON.stringify(c));
        /* editar en el sitio: cambia producto y código */
        var row=[].filter.call(host.querySelectorAll('.cc-row'),function(r){return r.getAttribute('data-cod')==='CLI-B';})[0];
        row.querySelector('[data-ed]').click();
        if(!row.querySelector('.cc-form')||!row.querySelector('.cc-vista').hidden)return mal('no abre en el sitio');
        if(host.textContent.indexOf('Agregar código')>=0 && document.getElementById('cc-addcli').hidden){}
        var ef=row.querySelector('.cc-form');
        ef.querySelector('.cc-pq').value='MCOR009003';ef.querySelector('.cc-pq').dispatchEvent(new Event('input'));
        return wait(function(){return ef.querySelectorAll('.cc-nres [data-i]').length>0;},'buscar-ed').then(function(){
          ef.querySelector('.cc-nres [data-i]').click();
          ef.querySelector('.cc-nc').value='CLI-B2';
          ef.querySelector('.cc-nd').value='ref B cambiada';
          ef.querySelector('.cc-ok').click();
          return wait(function(){return host.textContent.indexOf('CLI-B2')>=0 && host.textContent.indexOf('PRODUCTO PRUEBA C NUEVO')>=0;},'editar').then(function(){
            var e=calls.filter(function(x){return x.op==='editar';}).pop();
            if(!e||e.codigo!=='CLI-B'||e.codigo_nuevo!=='CLI-B2'||e.product_id!=='33333333-3333-3333-3333-333333333333'||e.descripcion!=='ref B cambiada')return mal('cuerpo editar '+JSON.stringify(e));
            /* Quitar sigue */
            var r2=[].filter.call(host.querySelectorAll('.cc-row'),function(r){return r.getAttribute('data-cod')==='CLI-A';})[0];
            r2.querySelector('[data-dl]').click();
            return wait(function(){return host.textContent.indexOf('CLI-A')<0;},'quitar').then(function(){ok();});
          });
        });
      });
    });
  });
}).catch(function(e){mal(String(e&&e.message||e));});
</script>
"""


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

    def log_message(self, *a):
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
                page = browser.new_page(viewport={"width": w, "height": 900})
                errs = []
                page.on("pageerror", lambda e: errs.append(str(e)))
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_function("document.title==='OK' || document.title==='FAIL'", timeout=15000)
                title, result = page.title(), page.inner_text("#result")
                if w == 390:
                    page.screenshot(path="/workspace/codcli-inline/shot-390.png")
                page.close()
                if title != "OK" or errs:
                    raise SystemExit(f"{w} {result} {errs}")
                print(w, "OK")
            browser.close()
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
