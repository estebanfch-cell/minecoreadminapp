#!/usr/bin/env python3
"""Menú Acciones de la OC (t2210u MD-46): un solo WhatsApp, mismos permisos, texto que cabe en 390 px. Sin disparar WhatsApp, email ni cancelar."""
from __future__ import annotations

import re
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path("/workspace/md46-po-acciones/smoke")
OUT.mkdir(parents=True, exist_ok=True)
HTML = (ROOT / "index.html").read_text()
SW = (ROOT / "sw.js").read_text()

assert re.search(r"var MC_BUILD='(\d+)'", HTML) and int(re.search(r"var MC_BUILD='(\d+)'", HTML).group(1)) >= 753
assert re.search(r"SWV='b\d+'", SW)
assert "window.MCAcc=" in HTML
assert "function poAccHtml(" in HTML
assert "MCAcc.wa(" in HTML
assert "Compras.accRun('waBod')" in HTML or "Compras.accRun(\\'waBod\\')" in HTML
assert "vt-acc-danger" in HTML[HTML.find("function poAccHtml"):HTML.find("function poAccHtml") + 4000]

# Un solo WhatsApp en el HTML de la OC (el componente MCAcc.wa, no dos chips).
po = HTML[HTML.find("function poAccHtml"):HTML.find("function renderDet(){var o=cur.orden")]
assert po.count("MCAcc.wa(") == 2  # una vez en RO y una en no-RO, nunca dos en la misma rama
assert "MCWa.sib" not in po
assert po.count("💬") == 1 or po.count("'WhatsApp'") + po.count('"WhatsApp"') <= 2  # label default inside MCAcc.wa
assert "＋ Agregar producto" in po
assert "← Órdenes" in po
assert "Cancelar OC" in po
# Cancelar es el último ítem y va como danger
assert po.rfind("Cancelar OC") > po.rfind("Duplicar")
assert "vt-acc-danger" in po[po.rfind("Cancelar OC") - 80 : po.rfind("Cancelar OC") + 80]

# Genérico: nunca dos chips WhatsApp hermanos (MCWa.sib) en la misma barra.
sib = 'class="chip mc-wa-btn"'
start = 0
while True:
    i = HTML.find(sib, start)
    if i < 0:
        break
    window = HTML[max(0, i - 120) : i + 900]
    assert window.count(sib) == 1, "dos botones WhatsApp en la misma barra (MCWa.sib). Usar MCAcc.wa con submenú si hay más de un PDF.\n" + window[:400]
    start = i + len(sib)

# Permisos que no deben cambiar: pagos admin en no-RO; pagos siempre en RO; bodega/email/duplicar/cancelar/agregar solo no-RO.
assert "getProfile().rol==='admin'" in po
assert "Pagos por factura" in po
assert po.find("if(RO)") < po.find("PDF bodega (sin precios)")
# El PDF bodega (descarga) no está en la rama RO
ro_branch = po[po.find("if(RO){"):po.find("}else{")]
assert "pdfBod" not in ro_branch
assert "email" not in ro_branch
assert "duplicar" not in ro_branch
assert "cancel" not in ro_branch
assert "Agregar producto" not in ro_branch
assert "waBod" not in ro_branch  # el de bodega por WhatsApp solo en no-RO
assert "Pagos por factura" in ro_branch
assert "Recibido" in ro_branch and "Pendiente" in ro_branch

# Oswaldo / precios: no tocamos MCRO ni la generación del PDF bodega.
assert "function MCPoPdfBajar(conPrecio)" in HTML
assert "function MCRO(" in HTML

mcacc = re.search(r"window\.MCAcc=\(function\(\)\{.*?\n\}\)\(\);", HTML, re.S).group(0)
css_i = HTML.find('<style id="vt-acc-css">')
css_j = HTML.find("</style>", css_i)
acc_css = HTML[css_i : css_j + len("</style>")]
# estilos de botones/fondo del portal
chip_css = """
body{background:#0b1219;color:#dce6f0;font-family:-apple-system,'Segoe UI',Roboto,sans-serif;font-size:14px;margin:0}
.chip{background:#0f1720;border:1px solid #223142;border-radius:20px;color:#dce6f0;padding:7px 14px;font-size:12px;cursor:pointer}
.cbz-btn{background:#1e4976;border:none;color:#fff;border-radius:8px;padding:7px 12px;font-size:12px;cursor:pointer;margin:0}
.cbz-btn-primary{background:#3a6ea5}
.cbz-card-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px}
.cbz-card{background:#0f1720;border:1px solid #223142;border-radius:12px;padding:12px;margin-bottom:10px}
.cbz-card-name{font-weight:700}
.cbz-muted{opacity:.6;font-size:12px}
#stage{padding:12px;max-width:1280px}
#po-title{font-size:17px;font-weight:700;margin:0 0 4px}
"""

po_fn = re.search(r"function poAccHtml\(o,RO,PD,ab\)\{.*?\n  \}\n", HTML, re.S).group(0)
assert po_fn

PAGE = """<!doctype html><meta charset="utf-8"><title>po-acciones</title>
__CSS__
<style>__CHIP__</style>
<div id="stage">
  <div class="cbz-card">
    <div id="po-title">MCOR-PO-000411</div>
    <div class="cbz-muted">PERFO TOOLS PERU · ficha de prueba</div>
  </div>
  <div id="bar"></div>
</div>
<script>
window._calls = [];
window.RT = '';
function tabs(){return '';}
function getProfile(){return window._profile || {rol:'admin'};}
window.MCPagProv = {poPanel:function(id){window._calls.push('pagos:'+id);}};
window.MCWa = {go:function(fn){window._calls.push('wa-go'); /* no ejecuta fn: no genera ni comparte PDF */}, sib:function(){window._calls.push('wa-sib-no-debe');}};
window.MCPoPdfBajar = function(p){window._calls.push('pdf:'+p);};
window.Compras = {
  _cur:function(){return {orden:{id:'po-1',order_number:'MCOR-PO-000411'}};},
  init:function(){window._calls.push('init');},
  editar:function(){window._calls.push('editar');},
  email:function(){window._calls.push('email-no-debe');},
  duplicar:function(){window._calls.push('duplicar');},
  aprobar:function(){window._calls.push('aprobar');},
  cancelar:function(){window._calls.push('cancel-no-debe');},
  pG:function(){window._calls.push('guardar');},
  pD:function(){window._calls.push('descartar');},
  accRun:function(k){window._calls.push('accRun:'+k); if(window.MCAcc) MCAcc.close(); if(k==='waPdf'||k==='waBod'){ /* no llama MCWa.go */ } }
};
__MCACC__
__POACC__
function paint(opts){
  opts = opts || {};
  window._profile = {rol: opts.rol || 'admin'};
  window._calls = [];
  var o = {id:'po-1', order_number:'MCOR-PO-000411', is_quote:!!opts.quote, is_cancelled:!!opts.cancelled};
  document.getElementById('bar').innerHTML = poAccHtml(o, !!opts.RO, opts.PD || null, !!opts.ab);
}
function overflowOf(sel){
  var nodes = document.querySelectorAll(sel), bad=[];
  for(var i=0;i<nodes.length;i++){
    var n=nodes[i];
    if(n.scrollWidth > n.clientWidth + 1) bad.push({sel:sel, text:(n.innerText||'').replace(/\\s+/g,' ').trim(), sw:n.scrollWidth, cw:n.clientWidth});
  }
  return bad;
}
window.paint = paint;
window.overflowOf = overflowOf;
</script>
""".replace("__CSS__", acc_css).replace("__CHIP__", chip_css).replace("__MCACC__", mcacc).replace("__POACC__", po_fn)

tmp = OUT / "po-acciones-fixture.html"
tmp.write_text(PAGE, encoding="utf-8")

CHROME = "/usr/bin/google-chrome"

def overflow_ok(page, where):
    bad = page.evaluate("overflowOf('.vt-acc-bar > .chip, .vt-acc-bar > .cbz-btn, .vt-acc-item, .vt-acc-lab, .vt-acc-btn')")
    assert not bad, where + " texto se sale del botón: " + str(bad)

def run(browser_type, engine, width, do_shot):
    launch = {}
    if engine == "chromium":
        launch = dict(headless=True, executable_path=CHROME, args=["--headless=new", "--no-sandbox", "--disable-gpu"])
    else:
        launch = dict(headless=True)
    browser = browser_type.launch(**launch)
    page = browser.new_page(viewport={"width": width, "height": 844 if width < 800 else 900})
    page.goto(tmp.as_uri())
    # admin, OC abierta
    page.evaluate("paint({rol:'admin', RO:false, cancelled:false})")
    bar = page.locator("#bar")
    assert bar.get_by_role("button", name="← Órdenes").count() == 1
    assert bar.get_by_role("button", name="Acciones ▾").count() == 1
    assert bar.get_by_role("button", name="＋ Agregar producto").count() == 1
    # en la barra visible no hay WhatsApp suelto ni Cancelar ni PDF
    vis_btns = page.eval_on_selector_all(".vt-acc-bar button", "els => els.map(e => (e.innerText||'').trim())")
    assert vis_btns == ["← Órdenes", "Acciones ▾", "＋ Agregar producto"], vis_btns
    overflow_ok(page, f"{engine} {width} cerrado")
    if do_shot and engine == "chromium" and width == 390:
        page.screenshot(path=str(OUT / "po-acciones-390.png"), full_page=True)

    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    geo = page.evaluate("""() => {
      const b=document.getElementById('vt-acc-btn').getBoundingClientRect();
      const p=document.getElementById('vt-acc-panel').getBoundingClientRect();
      const vw=document.documentElement.clientWidth, vh=document.documentElement.clientHeight;
      return {b:{top:b.top,bottom:b.bottom,left:b.left,right:b.right}, p:{top:p.top,bottom:p.bottom,left:p.left,right:p.right,width:p.width}, vw:vw, vh:vh};
    }""")
    # Baja desde el botón (está arriba); no es una hoja pegada al fondo.
    assert geo["p"]["top"] >= geo["b"]["bottom"] - 1, geo
    assert geo["p"]["top"] <= geo["b"]["bottom"] + 12, geo
    assert geo["p"]["left"] >= -1 and geo["p"]["right"] <= geo["vw"] + 1, geo
    assert not (geo["p"]["bottom"] >= geo["vh"] - 4 and geo["p"]["width"] >= geo["vw"] - 8), geo
    labels = page.eval_on_selector_all("#vt-acc-panel .vt-acc-item:not(.vt-acc-sub)", "els => els.map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())")
    # Un solo WhatsApp de primer nivel; Cancelar al final y en danger
    wa = [x for x in labels if "WhatsApp" in x]
    assert len(wa) == 1, labels
    assert labels[-1].startswith("✕") or "Cancelar OC" in labels[-1], labels
    assert page.locator("#vt-acc-panel .vt-acc-item.vt-acc-danger").inner_text().find("Cancelar OC") >= 0
    expect = ["📄 PDF", "💬 WhatsApp", "✉ Email", "💵 Pagos por factura", "📄 PDF bodega (sin precios)", "📄 Duplicar", "✕ Cancelar OC"]
    # WhatsApp may include caret
    got = [re.sub(r"\s*▾\s*$", "", x).strip() for x in labels]
    assert got == expect, got
    overflow_ok(page, f"{engine} {width} abierto")
    if do_shot and engine == "chromium" and width == 390:
        page.screenshot(path=str(OUT / "po-acciones-390-open.png"), full_page=True)

    # submenú WhatsApp: las dos rutas, sin disparar envío (el panel sigue abierto)
    if not page.locator("#vt-acc-panel.open").count():
        page.locator("#vt-acc-btn").click(force=True)
        page.wait_for_selector("#vt-acc-panel.open")
    page.locator("#vt-acc-panel .mc-wa-btn").click()
    page.wait_for_selector("#vt-acc-wa.open")
    subs = page.eval_on_selector_all("#vt-acc-wa .vt-acc-sub", "els => els.map(e => (e.innerText||'').trim())")
    assert subs == ["PDF", "PDF bodega (sin precios)"], subs
    # no pulsar los subítems (no WhatsApp real). Cerrar.
    page.evaluate("MCAcc.close()")
    calls = page.evaluate("window._calls")
    assert "wa-go" not in calls and "wa-sib-no-debe" not in calls
    assert "email-no-debe" not in calls and "cancel-no-debe" not in calls

    # no-admin: sin Pagos por factura
    page.evaluate("paint({rol:'bodega', RO:false})")
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    labs = page.eval_on_selector_all("#vt-acc-panel .vt-acc-item:not(.vt-acc-sub)", "els => els.map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())")
    labs = [re.sub(r"\s*▾\s*$", "", x).strip() for x in labs]
    assert "💵 Pagos por factura" not in labs, labs
    assert "✉ Email" in labs and "✕ Cancelar OC" in labs
    page.evaluate("MCAcc.close()")

    # RO / proveedor: PDF, WhatsApp (uno, sin bodega), Pagos, Recibido, Pendiente. Sin agregar, sin cancelar, sin email.
    page.evaluate("paint({rol:'admin', RO:true})")
    vis = page.eval_on_selector_all(".vt-acc-bar button", "els => els.map(e => (e.innerText||'').trim())")
    assert vis == ["← Órdenes", "Acciones ▾"], vis
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    labs = [re.sub(r"\s*▾\s*$", "", x).strip() for x in page.eval_on_selector_all("#vt-acc-panel .vt-acc-item:not(.vt-acc-sub)", "els => els.map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())")]
    assert labs == ["📄 PDF", "💬 WhatsApp", "💵 Pagos por factura", "⬇ Recibido", "⬇ Pendiente"], labs
    assert page.locator("#vt-acc-wa").count() == 0  # un solo PDF → sin submenú
    page.evaluate("MCAcc.close()")

    # cotización: aparece Aprobar; cancelar al final
    page.evaluate("paint({rol:'admin', RO:false, quote:true})")
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    labs = [re.sub(r"\s*▾\s*$", "", x).strip() for x in page.eval_on_selector_all("#vt-acc-panel .vt-acc-item:not(.vt-acc-sub)", "els => els.map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())")]
    assert labs[0] == "✅ Aprobar (cotización → OC)", labs
    assert labs[-1] == "✕ Cancelar OC", labs
    overflow_ok(page, f"{engine} {width} cotización")
    page.evaluate("MCAcc.close()")

    # cancelada: sin Agregar ni Cancelar
    page.evaluate("paint({rol:'admin', RO:false, cancelled:true})")
    vis = page.eval_on_selector_all(".vt-acc-bar button", "els => els.map(e => (e.innerText||'').trim())")
    assert "＋ Agregar producto" not in vis
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    labs = [re.sub(r"\s*▾\s*$", "", x).strip() for x in page.eval_on_selector_all("#vt-acc-panel .vt-acc-item:not(.vt-acc-sub)", "els => els.map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())")]
    assert "✕ Cancelar OC" not in labs
    page.evaluate("MCAcc.close()")

    # MCAcc.wa genérico: dos PDFs → un solo ítem + submenú
    n = page.evaluate("""() => {
      document.body.insertAdjacentHTML('beforeend', '<div id=\"wbox\">'+MCAcc.wa([{lab:'A',fn:'void(0)'}, {lab:'B',fn:'void(0)'}])+'</div>');
      var top = document.querySelectorAll('#wbox > .vt-acc-item').length;
      var labs = [].map.call(document.querySelectorAll('#wbox > .vt-acc-item'), e => e.innerText);
      var subs = [].map.call(document.querySelectorAll('#wbox .vt-acc-sub'), e => e.innerText.trim());
      document.getElementById('wbox').remove();
      return {top:top, labs:labs, subs:subs};
    }""")
    assert n["top"] == 1 and n["subs"] == ["A", "B"], n

    browser.close()

def main():
    with sync_playwright() as p:
        run(p.chromium, "chromium", 390, True)
        run(p.chromium, "chromium", 1280, False)
        run(p.webkit, "webkit", 390, False)
        run(p.webkit, "webkit", 1280, False)
    print("OK po-acciones", OUT / "po-acciones-390.png")

if __name__ == "__main__":
    main()
