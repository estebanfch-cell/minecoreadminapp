#!/usr/bin/env python3
"""b780: el menú Acciones (OV y cotización, el mismo MCAcc) se puede bajar en un iPhone
hasta Cancelar, queda por encima de la barra inferior, y no vuelve al inicio cuando
Safari dispara resize (el fallo: pos() ponía maxHeight en none y scrollTop quedaba en 0).

No abre el portal en vivo ni toca una orden real. El botón Cancelar del fixture no hace nada.
"""
from __future__ import annotations

import re
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path("/opt/cursor/artifacts")
try:
    OUT.mkdir(parents=True, exist_ok=True)
except OSError:
    # Fuera de la máquina de CI, guardar las capturas en un directorio temporal escribible.
    import tempfile
    OUT = Path(tempfile.gettempdir()) / "minecore-test-artifacts"
    OUT.mkdir(parents=True, exist_ok=True)
HTML = (ROOT / "index.html").read_text()

assert re.search(r"var MC_BUILD='(\d+)'", HTML) and int(re.search(r"var MC_BUILD='(\d+)'", HTML).group(1)) >= 780
pos = HTML[HTML.find("function pos(){var p=el('vt-acc-panel')"):HTML.find("function sub(")]
assert "maxHeight='none'" not in pos, "pos() no debe estirar el panel: eso pone scrollTop en 0"
assert "below" in pos and "above" in pos and "piso(" in pos
assert "MCAcc.restore(_accSnap)" in HTML

mcacc = re.search(r"window\.MCAcc=\(function\(\)\{.*?\n\}\)\(\);", HTML, re.S).group(0)
css_i = HTML.find('<style id="vt-acc-css">')
css_j = HTML.find("</style>", css_i)
acc_css = HTML[css_i : css_j + len("</style>")]

PAGE = """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>acc-scroll</title>
__CSS__
<style>
body{background:#0b1219;color:#dce6f0;font-family:-apple-system,sans-serif;font-size:14px;margin:0}
.chip{background:#0f1720;border:1px solid #223142;border-radius:20px;color:#dce6f0;padding:7px 14px;font-size:12px;cursor:pointer}
.cbz-card-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px}
.cbz-card{background:#0f1720;border:1px solid #223142;border-radius:12px;padding:12px;margin-bottom:10px}
#stage{padding:12px 12px 120px}
#po-title{font-size:17px;font-weight:700;margin:0 0 4px}
#mc-bbar{display:flex;position:fixed;left:0;right:0;bottom:0;height:96px;background:#1b1d4a;z-index:8000;align-items:flex-end;justify-content:space-around;box-sizing:border-box;color:#c9cdf5;font-size:10px}
#mc-bbar .mb-crear{position:absolute;left:50%;top:-18px;transform:translateX(-50%);width:52px;height:52px;border-radius:50%;background:#E8FF00;color:#1b1d4a;border:0;font-size:28px;font-weight:800}
@media(min-width:900px){#mc-bbar{display:none!important}}
</style>
<div id="stage">
  <div class="cbz-card" style="min-height:150px">
    <div id="po-title">ORDEN-PRUEBA</div>
    <div>Cliente de prueba · Abierta</div>
  </div>
  <div id="bar"></div>
</div>
<div id="mc-bbar"><button class="mb-crear" type="button" aria-label="crear">+</button><span>Ventas</span><span>Inventario</span><span>Bodega</span><span>Compras</span></div>
<script>
window._tap = '';
__MCACC__
function paint(){
  var labels = ['WhatsApp','Email','Enviar recepción digital','Solicitar factura','Facturar el…','Print','Duplicar','Crear PO de OV','Agregar producto','Convertir en cotización','Actualizar','Fulfill','Dividir orden'];
  var items = labels.map(function(lab){ return MCAcc.item('•', lab, 'void(0)'); });
  items.push(MCAcc.item('✕','Cancelar','window._tap="cancel"',{cls:'vt-acc-danger'}));
  document.getElementById('bar').innerHTML = MCAcc.bar({
    back:'<button class="chip" type="button">← Lista</button>',
    groups:[MCAcc.group(items)]
  });
}
function estado(){
  var p = document.getElementById('vt-acc-panel');
  var btn = [].slice.call(p.querySelectorAll('.vt-acc-item')).filter(function(b){ return /Cancelar/.test(b.innerText); })[0];
  var r = btn.getBoundingClientRect();
  var pr = p.getBoundingClientRect();
  var x = Math.round(r.left + r.width/2), y = Math.round(r.top + r.height/2);
  var hit = document.elementFromPoint(x, y);
  var bar = document.getElementById('mc-bbar');
  var visto = bar && getComputedStyle(bar).display !== 'none';
  var floor = 1e9;
  if(visto){
    floor = bar.getBoundingClientRect().top;
    var plus = bar.querySelector('.mb-crear');
    if(plus){ var q = plus.getBoundingClientRect(); if(q.height>8 && q.top<floor) floor = q.top; }
  }
  return {
    st: p.scrollTop, sh: p.scrollHeight, ch: p.clientHeight,
    panBottom: pr.bottom, floor: floor, visto: visto,
    cancelTop: r.top, cancelBottom: r.bottom,
    inPanel: r.top >= pr.top-1 && r.bottom <= pr.bottom+1,
    aboveNav: r.bottom <= floor-1,
    hitCancel: !!(hit && (hit===btn || btn.contains(hit)))
  };
}
window.paint = paint;
window.estado = estado;
</script>
""".replace("__CSS__", acc_css).replace("__MCACC__", mcacc)

tmp = OUT / "acc-scroll-b780.html"
tmp.write_text(PAGE, encoding="utf-8")
CHROME = "/usr/bin/google-chrome"


def run(browser_type, engine, width):
    if engine == "chromium":
        launch = dict(headless=True, executable_path=CHROME, args=["--headless=new", "--no-sandbox", "--disable-gpu"])
    else:
        launch = dict(headless=True)
    browser = browser_type.launch(**launch)
    ctx = dict(
        viewport={"width": width, "height": 844 if width < 800 else 720},
        device_scale_factor=2 if width < 800 else 1,
        has_touch=True,
        is_mobile=False,
    )
    if width < 800:
        ctx["user_agent"] = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
    context = browser.new_context(**ctx)
    page = context.new_page()
    page.goto(tmp.as_uri())
    page.evaluate("paint()")
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    # El contenido no cabe: hay que hacer scroll. En 390 el panel termina arriba de la barra.
    base = page.evaluate("estado()")
    assert base["sh"] > base["ch"] + 8, (engine, width, base)
    if width < 800:
        assert base["visto"], base
        assert base["panBottom"] <= base["floor"] + 1, (engine, width, "el menú tapa la barra", base)
    # Bajar hasta el final (lo que haría el dedo) y comprobar que se queda.
    page.evaluate("document.getElementById('vt-acc-panel').scrollTop = document.getElementById('vt-acc-panel').scrollHeight")
    page.wait_for_timeout(50)
    low = page.evaluate("estado()")
    assert low["st"] > 40, (engine, width, "no bajó", low)
    assert low["inPanel"] and low["aboveNav"] and low["hitCancel"], (engine, width, low)
    st = low["st"]
    # El fallo de iPhone: resize (barra de Safari) llamaba pos() y el menú volvía arriba.
    page.evaluate("MCAcc.pos(); window.dispatchEvent(new Event('resize'))")
    page.wait_for_timeout(1600)
    held = page.evaluate("estado()")
    assert held["st"] > st - 5, (engine, width, "el scroll volvió al inicio", st, held)
    assert held["inPanel"] and held["aboveNav"] and held["hitCancel"], (engine, width, held)
    # Un repintado de la ficha (ciclo de refresco) no cierra el menú ni pierde el scroll.
    page.evaluate("""() => {
      var s = MCAcc.snap();
      window._snap = s;
      paint();
      MCAcc.restore(s);
    }""")
    page.wait_for_timeout(80)
    back = page.evaluate("estado()")
    assert back["st"] > st - 5, (engine, width, "el refresco devolvió el scroll", st, back)
    assert page.evaluate("document.getElementById('vt-acc-panel').classList.contains('open')")
    assert back["hitCancel"] and back["aboveNav"], (engine, width, back)
    # Gesto: arrastrar hacia arriba dentro del panel también mueve el scroll y se queda.
    page.evaluate("MCAcc.close()")
    page.click("#vt-acc-btn")
    page.wait_for_selector("#vt-acc-panel.open")
    box = page.locator("#vt-acc-panel").bounding_box()
    assert box and box["height"] > 80, box
    x = box["x"] + 28
    y1 = box["y"] + box["height"] - 30
    y2 = box["y"] + 36
    page.mouse.move(x, y1)
    page.mouse.down()
    page.mouse.move(x, y2, steps=18)
    page.mouse.up()
    page.wait_for_timeout(200)
    dragged = page.evaluate("document.getElementById('vt-acc-panel').scrollTop")
    if dragged < 20:
        # algunos headless no trasladan el arrastre del mouse a overflow. La rueda sí es el gesto de scroll.
        page.mouse.move(x, box["y"] + box["height"] / 2)
        page.mouse.wheel(0, 500)
        page.wait_for_timeout(200)
        dragged = page.evaluate("document.getElementById('vt-acc-panel').scrollTop")
    assert dragged > 20, (engine, width, "el gesto no hizo scroll", dragged)
    page.evaluate("window.dispatchEvent(new Event('resize'))")
    page.wait_for_timeout(400)
    stayed = page.evaluate("document.getElementById('vt-acc-panel').scrollTop")
    assert stayed > 20, (engine, width, "el gesto se regresó", dragged, stayed)
    if width < 800:
        page.evaluate("document.getElementById('vt-acc-panel').scrollTop = document.getElementById('vt-acc-panel').scrollHeight")
        page.wait_for_timeout(100)
        shot = OUT / f"acciones-cancelar-{engine}-390.png"
        page.screenshot(path=str(shot), full_page=False)
        # Cancelar se lee en la captura: el último ítem visible es el botón, no la barra.
        assert page.evaluate("estado()").get("hitCancel")
    # Escritorio: el menú sigue anclado y Cancelar, al bajar, se puede apuntar. No se pulsa una acción real.
    page.evaluate("MCAcc.close()")
    context.close()
    browser.close()


def main():
    with sync_playwright() as p:
        run(p.chromium, "chromium", 390)
        run(p.chromium, "chromium", 1280)
        run(p.webkit, "webkit", 390)
        run(p.webkit, "webkit", 1280)
    print("OK acc-scroll-b780")


if __name__ == "__main__":
    main()
