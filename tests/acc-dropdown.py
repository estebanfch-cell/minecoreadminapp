#!/usr/bin/env python3
"""Menú Acciones anclado al botón (t2211u): baja como dropdown; solo sube si no cabe debajo; scroll si no entra. OV y OC, 390 y 1280. Sin disparar WhatsApp, email ni cancelar."""
from __future__ import annotations

import re
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path("/workspace/md47-acc-dropdown/smoke")
OUT.mkdir(parents=True, exist_ok=True)
HTML = (ROOT / "index.html").read_text()
SW = (ROOT / "sw.js").read_text()

assert re.search(r"var MC_BUILD='(\d+)'", HTML) and int(re.search(r"var MC_BUILD='(\d+)'", HTML).group(1)) >= 753
assert re.search(r"SWV='b\d+'", SW)
assert "window.MCAcc=" in HTML
# ya no se fuerza hoja inferior en el menú Acciones
css = HTML[HTML.find('<style id="vt-acc-css">'):HTML.find("</style>", HTML.find('<style id="vt-acc-css">'))]
assert "vt-acc-panel.open{left:0!important" not in css
assert "bottom:0!important" not in css
pos = HTML[HTML.find("function pos(){var p=el('vt-acc-panel')"):HTML.find("function sub(")]
assert "if(mobile())" not in pos
assert "below" in pos and "above" in pos

mcacc = re.search(r"window\.MCAcc=\(function\(\)\{.*?\n\}\)\(\);", HTML, re.S).group(0)
css_i = HTML.find('<style id="vt-acc-css">')
css_j = HTML.find("</style>", css_i)
acc_css = HTML[css_i : css_j + len("</style>")]
chip_css = """
body{background:#0b1219;color:#dce6f0;font-family:-apple-system,'Segoe UI',Roboto,sans-serif;font-size:14px;margin:0}
.chip{background:#0f1720;border:1px solid #223142;border-radius:20px;color:#dce6f0;padding:7px 14px;font-size:12px;cursor:pointer}
.cbz-btn{background:#1e4976;border:none;color:#fff;border-radius:8px;padding:7px 12px;font-size:12px;cursor:pointer;margin:0}
.cbz-card-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px}
.cbz-card{background:#0f1720;border:1px solid #223142;border-radius:12px;padding:12px;margin-bottom:10px}
.cbz-card-name{font-weight:700}
.cbz-muted{opacity:.6;font-size:12px}
#stage{padding:12px;max-width:1280px}
#po-title{font-size:17px;font-weight:700;margin:0 0 4px}
"""

PAGE = """<!doctype html><meta charset="utf-8"><title>acc-dropdown</title>
__CSS__
<style>__CHIP__</style>
<div id="stage">
  <div class="cbz-card">
    <div id="po-title">Título</div>
    <div class="cbz-muted" id="po-sub">ficha de prueba</div>
  </div>
  <div id="bar"></div>
</div>
<script>
window._calls = [];
window.MCWa = {go:function(){window._calls.push('wa-go');}, sib:function(){window._calls.push('wa-sib');}};
__MCACC__
function overflowOf(sel){
  var nodes=document.querySelectorAll(sel), bad=[];
  for(var i=0;i<nodes.length;i++){
    var n=nodes[i];
    if(n.scrollWidth>n.clientWidth+1) bad.push({text:(n.innerText||'').replace(/\\s+/g,' ').trim(), sw:n.scrollWidth, cw:n.clientWidth});
  }
  return bad;
}
function geom(){
  var b=document.getElementById('vt-acc-btn').getBoundingClientRect();
  var p=document.getElementById('vt-acc-panel');
  var r=p.getBoundingClientRect();
  var vw=document.documentElement.clientWidth, vh=document.documentElement.clientHeight;
  return {btn:{top:b.top,bottom:b.bottom,left:b.left,right:b.right,width:b.width,height:b.height},
          pan:{top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height,sh:p.scrollHeight,ch:p.clientHeight},
          vw:vw,vh:vh};
}
function paintPO(){
  document.getElementById('po-title').textContent='MCOR-PO-000411';
  document.getElementById('po-sub').textContent='PERFO TOOLS PERU · orden de compra';
  var g1=[MCAcc.item('📄','PDF','void(0)'),
          MCAcc.wa([{lab:'PDF',fn:'void(0)'},{lab:'PDF bodega (sin precios)',fn:'void(0)'}]),
          MCAcc.item('✉','Email','void(0)'),
          MCAcc.item('💵','Pagos por factura','void(0)')];
  var g2=[MCAcc.item('📄','PDF bodega (sin precios)','void(0)'),
          MCAcc.item('📄','Duplicar','void(0)')];
  var g3=[MCAcc.item('✕','Cancelar OC','void(0)',{cls:'vt-acc-danger'})];
  document.getElementById('bar').innerHTML=MCAcc.bar({
    back:'<button class="chip" type="button">← Órdenes</button>',
    extra:'<button class="cbz-btn" type="button">＋ Agregar producto</button>',
    groups:[MCAcc.group(g1),MCAcc.group(g2),MCAcc.group(g3)]
  });
}
function paintOV(){
  document.getElementById('po-title').textContent='MCOR-SO-001330';
  document.getElementById('po-sub').textContent='orden de venta · ficha de prueba';
  var print=MCAcc.item('🖨','Imprimir',"MCAcc.sub('vt-acc-print',event)",{caret:1})+
    '<div id="vt-acc-print" class="vt-acc-sublist">'+
      '<button type="button" class="vt-acc-item vt-acc-sub">PDF</button>'+
      '<button type="button" class="vt-acc-item vt-acc-sub">Pick list</button>'+
    '</div>';
  var g1=[print,
          MCAcc.item('💬','WhatsApp','void(0)',{cls:'mc-wa-btn'}),
          MCAcc.item('✉','Email','void(0)'),
          MCAcc.item('📋','Duplicar','void(0)'),
          MCAcc.item('🛒','Crear PO de OV','void(0)')];
  var g2=[MCAcc.item('✕','Cancelar','void(0)',{cls:'vt-acc-danger'})];
  document.getElementById('bar').innerHTML=MCAcc.bar({
    back:'<button class="chip" type="button">← Órdenes de venta</button>',
    groups:[MCAcc.group(g1),MCAcc.group(g2)]
  });
}
function paintMany(n){
  document.getElementById('po-title').textContent='Menú largo';
  document.getElementById('po-sub').textContent='prueba de scroll';
  var items=[];
  for(var i=0;i<n;i++) items.push(MCAcc.item('•','Acción número '+(i+1)+' con texto largo','void(0)'));
  document.getElementById('bar').innerHTML=MCAcc.bar({
    back:'<button class="chip" type="button">← Atrás</button>',
    groups:[MCAcc.group(items)]
  });
}
function pinBtn(where){
  var btn=document.getElementById('vt-acc-btn');
  btn.style.position='fixed';
  if(where==='top'){btn.style.top='8px';btn.style.bottom='auto';btn.style.left='16px';btn.style.right='auto';}
  if(where==='bottom'){btn.style.top='auto';btn.style.bottom='8px';btn.style.left='16px';btn.style.right='auto';}
  if(where==='top-right'){btn.style.top='8px';btn.style.bottom='auto';btn.style.left='auto';btn.style.right='8px';}
}
window.paintPO=paintPO; window.paintOV=paintOV; window.paintMany=paintMany;
window.pinBtn=pinBtn; window.geom=geom; window.overflowOf=overflowOf;
</script>
""".replace("__CSS__", acc_css).replace("__CHIP__", chip_css).replace("__MCACC__", mcacc)

tmp = OUT / "acc-dropdown-fixture.html"
tmp.write_text(PAGE, encoding="utf-8")
CHROME = "/usr/bin/google-chrome"

def overflow_ok(page, where):
    bad = page.evaluate("overflowOf('.vt-acc-bar > .chip, .vt-acc-bar > .cbz-btn, .vt-acc-item, .vt-acc-lab, .vt-acc-btn')")
    assert not bad, where + " texto se sale: " + str(bad)

def assert_in_viewport(g, where):
    assert g["pan"]["left"] >= -1, (where, g)
    assert g["pan"]["right"] <= g["vw"] + 1, (where, g)
    assert g["pan"]["top"] >= -1, (where, g)
    assert g["pan"]["bottom"] <= g["vh"] + 1, (where, g)

def assert_not_sheet(g, where):
    # no ocupa todo el ancho pegado al fondo
    full_w = g["pan"]["width"] >= g["vw"] - 8
    at_bottom = g["pan"]["bottom"] >= g["vh"] - 4 and g["pan"]["left"] <= 2
    assert not (full_w and at_bottom), (where + " parece hoja inferior", g)

def assert_below(g, where):
    assert g["pan"]["top"] >= g["btn"]["bottom"] - 1, (where, g)
    assert g["pan"]["top"] <= g["btn"]["bottom"] + 12, (where, g)
    assert_in_viewport(g, where)
    assert_not_sheet(g, where)

def assert_above(g, where):
    assert g["pan"]["bottom"] <= g["btn"]["top"] + 1, (where, g)
    assert g["pan"]["bottom"] >= g["btn"]["top"] - 12, (where, g)
    assert_in_viewport(g, where)

def run(browser_type, engine, width, do_shot):
    if engine == "chromium":
        launch = dict(headless=True, executable_path=CHROME, args=["--headless=new", "--no-sandbox", "--disable-gpu"])
    else:
        launch = dict(headless=True)
    browser = browser_type.launch(**launch)
    page = browser.new_page(viewport={"width": width, "height": 844 if width < 800 else 900})
    page.goto(tmp.as_uri())

    # --- OC, botón arriba: el menú baja ---
    page.evaluate("paintPO()")
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    g = page.evaluate("geom()")
    assert_below(g, f"{engine} {width} PO top")
    overflow_ok(page, f"{engine} {width} PO")
    if do_shot and engine == "chromium" and width == 390:
        page.screenshot(path=str(OUT / "acciones-390-open.png"), full_page=False)
        page.screenshot(path=str(OUT / "acciones-po-390-open.png"), full_page=False)
    # submenú WhatsApp sigue funcionando y cabe
    page.locator("#vt-acc-panel .mc-wa-btn").click()
    page.wait_for_selector("#vt-acc-wa.open")
    subs = page.eval_on_selector_all("#vt-acc-wa .vt-acc-sub", "els => els.map(e => (e.innerText||'').trim())")
    assert subs == ["PDF", "PDF bodega (sin precios)"], subs
    g = page.evaluate("geom()")
    assert_in_viewport(g, f"{engine} {width} PO wa-sub")
    overflow_ok(page, f"{engine} {width} PO wa-sub")
    assert "wa-go" not in page.evaluate("window._calls")
    # Esc cierra
    page.keyboard.press("Escape")
    page.wait_for_function("() => !document.getElementById('vt-acc-panel').classList.contains('open')")
    # reopen + click fuera cierra
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    page.locator("#vt-acc-bg").click(position={"x": 2, "y": 2}, force=True)
    page.wait_for_function("() => !document.getElementById('vt-acc-panel').classList.contains('open')")

    # --- OV, botón arriba: también baja ---
    page.evaluate("paintOV()")
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    g = page.evaluate("geom()")
    assert_below(g, f"{engine} {width} OV top")
    overflow_ok(page, f"{engine} {width} OV")
    labs = [re.sub(r"\s*▾\s*$", "", x).strip() for x in page.eval_on_selector_all(
        "#vt-acc-panel .vt-acc-item:not(.vt-acc-sub)", "els => els.map(e => (e.innerText||'').replace(/\\s+/g,' ').trim())")]
    assert "🛒 Crear PO de OV" in labs or any("Crear PO de OV" in x for x in labs), labs
    if do_shot and engine == "chromium" and width == 390:
        page.screenshot(path=str(OUT / "acciones-ov-390-open.png"), full_page=False)
    page.evaluate("MCAcc.close()")

    # --- No cabe debajo: sube ---
    page.evaluate("paintPO(); pinBtn('bottom')")
    page.locator("#vt-acc-btn").click(force=True)
    page.wait_for_selector("#vt-acc-panel.open")
    g = page.evaluate("geom()")
    assert_above(g, f"{engine} {width} PO bottom-up")
    overflow_ok(page, f"{engine} {width} PO up")
    page.evaluate("MCAcc.close()")

    # --- Botón arriba a la derecha: se alinea para no salirse ---
    page.evaluate("paintPO(); pinBtn('top-right')")
    page.locator("#vt-acc-btn").click(force=True)
    page.wait_for_selector("#vt-acc-panel.open")
    g = page.evaluate("geom()")
    assert_below(g, f"{engine} {width} PO top-right")
    assert g["pan"]["right"] <= g["vw"] + 1, g
    page.evaluate("MCAcc.close()")

    # --- Más alto que el espacio: scroll ---
    page.evaluate("paintMany(24); pinBtn('top')")
    page.locator("#vt-acc-btn").click(force=True)
    page.wait_for_selector("#vt-acc-panel.open")
    g = page.evaluate("geom()")
    assert_below(g, f"{engine} {width} many")
    assert g["pan"]["sh"] > g["pan"]["ch"] + 2, g
    assert page.evaluate("document.getElementById('vt-acc-panel').scrollHeight > document.getElementById('vt-acc-panel').clientHeight")
    overflow_ok(page, f"{engine} {width} many")
    page.evaluate("MCAcc.close()")

    browser.close()

def main():
    with sync_playwright() as p:
        run(p.chromium, "chromium", 390, True)
        run(p.chromium, "chromium", 1280, False)
        run(p.webkit, "webkit", 390, False)
        run(p.webkit, "webkit", 1280, False)
    print("OK acc-dropdown", OUT / "acciones-390-open.png")

if __name__ == "__main__":
    main()
