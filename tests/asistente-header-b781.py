#!/usr/bin/env python3
"""b781: un solo botón del asistente, en la barra superior, entre el logo y las iniciales.

En 390 px muestra ✦ IA y no empuja EOF ni la campana fuera de la pantalla.
En escritorio muestra ✦ Claude. Sin la clase mc-adm (vista cliente / no admin) no se ve.
Al abrirlo, el panel tapa la barra inferior: Cerrar y Enviar se pueden tocar.
No llama a la red.
"""
from __future__ import annotations

import re
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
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
PATCH = (ROOT / "assistant_patch.js").read_text()

mb = re.search(r"var MC_BUILD='(\d+)'", HTML)
assert mb and int(mb.group(1)) >= 781, mb.group(0) if mb else "sin MC_BUILD"
assert 'assistant_patch.js?v=781' in HTML, "falta ?v=781 en assistant_patch.js"
assert HTML.count('assistant_patch.js?v=') == 1
assert "body:not(.mc-adm) #mca-btn" in HTML
assert "position:fixed;right:20px" not in PATCH
assert "insertBefore(btn,who)" in PATCH
assert PATCH.count("btn.id='mca-btn'") == 1

logo = re.search(r"var LOGO_PNG='(data:image/png;base64,[^']+)'", HTML).group(1)

PAGE = """<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>asistente-header</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#0b1219;color:#dce6f0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px}
#shell{max-width:640px;margin:0 auto;padding:16px}
@media(min-width:1024px){#shell{max-width:1120px;padding:22px 28px}}
.topbar{display:flex;align-items:center;gap:8px;padding:6px 0 14px;flex-wrap:nowrap!important;min-width:0}
.topbar .dot{width:10px;height:10px;border-radius:50%;background:#2e9e5b;flex:none!important}
.topbar button{background:#1c2a3a;border:1px solid #26405c;color:#fff;border-radius:999px;width:38px;height:38px;padding:0;font-size:15px;cursor:pointer;flex:none!important;display:inline-flex;align-items:center;justify-content:center}
.topbar button .lbl{display:none}
.topbar #whoami{flex:0 1 auto!important;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.topbar #hdrLogo{flex:0 1 auto!important;min-width:0;max-width:52vw;object-fit:contain;object-position:left center;height:30px}
.topbar>*{min-width:0}
body.mc-nav .topbar .mc-acc-btn{display:none!important}
body:not(.mc-adm) #mca-btn,body:not(.mc-adm) #mca{display:none!important}
@media(min-width:560px){.topbar button{width:auto;padding:0 14px;font-size:12px;border-radius:10px}.topbar button .lbl{display:inline;margin-left:6px}}
#mc-bbar{display:flex;position:fixed;left:0;right:0;bottom:0;height:62px;background:#1b1d4a;z-index:8000;align-items:center;justify-content:space-around;color:#c9cdf5;font-size:10px}
@media(min-width:900px){#mc-bbar{display:none!important}}
#page{min-height:70vh;padding-top:8px;color:#8fa3b8}
</style>
<body class="mc-nav mc-adm">
<div id="shell">
  <div class="topbar">
    <span class="dot"></span>
    <img id="hdrLogo" alt="Minecore">
    <span style="flex:1"></span>
    <span id="whoami" style="color:#8fa3b8;font-size:12px;font-weight:700;margin-right:6px">EOF</span>
    <button id="mc-bell" type="button" title="Avisos" style="position:relative">🔔<span class="lbl">Avisos</span></button>
    <button class="mc-acc-btn" type="button">👤<span class="lbl">Cuenta</span></button>
  </div>
  <div id="page">Inicio</div>
</div>
<div id="mc-bbar"><span>Inicio</span><span>Preparar</span><span>Entregar</span><span>Más</span></div>
<script src="/assistant_patch.js?v=781"></script>
</body>
"""

JS = r"""
() => {
  function box(el){
    if(!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height,
      d:cs.display,p:cs.position,v:cs.visibility,txt:(el.innerText||'').replace(/\s+/g,' ').trim()};
  }
  const btn = document.getElementById('mca-btn');
  const logo = document.getElementById('hdrLogo');
  const who = document.getElementById('whoami');
  const bell = document.getElementById('mc-bell');
  const panel = document.getElementById('mca');
  const x = document.getElementById('mca-x');
  const send = document.querySelector('#mca form button[type="submit"]');
  const bar = document.getElementById('mc-bbar');
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  function hit(el){
    if(!el) return null;
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.left + r.width/2), cy = Math.round(r.top + r.height/2);
    const n = document.elementFromPoint(cx, cy);
    return {cx, cy, id: n && n.id, tag: n && n.tagName, ok: !!(n && (n===el || el.contains(n)))};
  }
  return {
    n: document.querySelectorAll('#mca-btn').length,
    inBar: !!(btn && btn.closest('.topbar') && btn.nextElementSibling === who),
    btn: box(btn), logo: box(logo), who: box(who), bell: box(bell),
    panel: box(panel), x: box(x), send: box(send), bar: box(bar),
    hx: hit(x), hs: hit(send),
    scrollW: document.documentElement.scrollWidth, vw, vh,
    adm: document.body.classList.contains('mc-adm'),
    on: !!(panel && panel.classList.contains('on'))
  };
}
"""


def fail(msg, info):
    raise SystemExit("FAIL " + msg + " " + str(info))


def check_header(info, wide):
    if info["n"] != 1:
        fail("debe haber un solo #mca-btn", info["n"])
    if not info["inBar"]:
        fail("el botón no está en .topbar justo antes de #whoami", info["inBar"])
    b, logo, who, bell = info["btn"], info["logo"], info["who"], info["bell"]
    if b["d"] == "none" or b["w"] < 30 or b["h"] < 30:
        fail("botón admin no visible", b)
    if b["p"] != "static":
        fail("el botón no puede ser fixed/absolute", b["p"])
    if logo["r"] > b["l"] + 1:
        fail("el botón pisa el logo", {"logo": logo, "btn": b})
    if b["r"] > who["l"] + 1:
        fail("el botón pisa las iniciales", {"btn": b, "who": who})
    if who["r"] > bell["l"] + 1:
        fail("las iniciales pisan la campana", {"who": who, "bell": bell})
    if bell["r"] > info["vw"] - 4 or bell["l"] < 0:
        fail("la campana se sale de la pantalla", {"bell": bell, "vw": info["vw"]})
    if b["r"] > info["vw"] - 4 or b["l"] < 0:
        fail("el botón se sale de la pantalla", {"btn": b, "vw": info["vw"]})
    if abs(b["t"] - bell["t"]) > 6:
        fail("el botón no está en la misma fila que la campana", {"btn": b, "bell": bell})
    if info["scrollW"] > info["vw"] + 1:
        fail("la página hace scroll horizontal", {"scrollW": info["scrollW"], "vw": info["vw"]})
    if who["txt"] != "EOF" or who["w"] < 18:
        fail("EOF no se lee", who)
    if logo["w"] < 70:
        fail("el logo quedó demasiado chico", logo)
    if wide:
        if "Claude" not in b["txt"] or "IA" in b["txt"]:
            fail("en escritorio debe decir Claude", b["txt"])
    else:
        if b["txt"] != "✦ IA":
            fail("en 390 debe decir ✦ IA, en una sola línea", b["txt"])
        if b["w"] > 78:
            fail("en 390 el botón es demasiado ancho", b["w"])


def check_drawer(info, wide):
    if not info["on"] or info["panel"]["d"] != "flex":
        fail("el panel no abrió", info["panel"])
    if info["panel"]["t"] > 1:
        fail("el panel no llega arriba", info["panel"])
    if info["panel"]["b"] < info["vh"] - 2:
        fail("el panel no llega abajo", {"panel": info["panel"], "vh": info["vh"]})
    if not wide and info["panel"]["w"] < info["vw"] - 2:
        fail("en el teléfono el panel no ocupa el ancho", info["panel"])
    if info["x"]["t"] < 0 or info["x"]["b"] > info["vh"]:
        fail("Cerrar queda fuera", info["x"])
    if info["send"]["t"] < 0 or info["send"]["b"] > info["vh"] - 1:
        fail("Enviar queda fuera o bajo el borde", {"send": info["send"], "vh": info["vh"]})
    if not info["hx"]["ok"]:
        fail("Cerrar no se puede tocar", info["hx"])
    if not info["hs"]["ok"]:
        fail("Enviar no se puede tocar (¿barra inferior encima?)", info["hs"])
    if not wide:
        if info["bar"]["v"] != "hidden":
            fail("la barra inferior sigue visible con el chat abierto", info["bar"])


def shot(page, name):
    page.screenshot(path=str(OUT / name))


def main():
    fix = ROOT / "tests" / "_asistente-header-b781.html"
    fix.write_text(PAGE, encoding="utf-8")
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(ROOT)))
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = "http://127.0.0.1:%d/tests/_asistente-header-b781.html" % httpd.server_address[1]
    try:
      _run(url)
    finally:
      httpd.shutdown()
      fix.unlink(missing_ok=True)


def _run(url):
    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--disable-dev-shm-usage", "--headless=new"])
        except Exception:
            browser = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.route("**/*supabase.co/**", lambda route: route.abort())
        page.goto(url, wait_until="domcontentloaded")
        page.evaluate("(src)=>{document.getElementById('hdrLogo').src=src}", logo)
        page.wait_for_function("() => { const i=document.getElementById('hdrLogo'); return i && i.complete && i.naturalWidth>0 && document.getElementById('mca-btn'); }")

        info = page.evaluate(JS)
        check_header(info, wide=False)
        shot(page, "claude-header-390.png")

        page.click("#mca-btn")
        page.wait_for_selector("#mca.on")
        info = page.evaluate(JS)
        check_drawer(info, wide=False)
        shot(page, "claude-drawer-390.png")
        page.click("#mca-x")
        page.wait_for_function("() => !document.getElementById('mca').classList.contains('on')")

        page.evaluate("() => document.body.classList.remove('mc-adm')")
        hidden = page.evaluate(JS)
        if hidden["btn"]["d"] != "none" or hidden["panel"]["d"] != "none":
            fail("sin mc-adm (vista cliente) el botón o el panel siguen visibles", {"btn": hidden["btn"], "panel": hidden["panel"]})
        if hidden["who"]["txt"] != "EOF" or hidden["bell"]["r"] > hidden["vw"]:
            fail("ocultar el botón rompe EOF o la campana", hidden)
        shot(page, "claude-header-390-cliente.png")

        page.evaluate("() => document.body.classList.add('mc-adm')")
        page.set_viewport_size({"width": 1280, "height": 800})
        page.wait_for_timeout(50)
        info = page.evaluate(JS)
        check_header(info, wide=True)
        shot(page, "claude-header-1280.png")
        page.click("#mca-btn")
        page.wait_for_selector("#mca.on")
        info = page.evaluate(JS)
        check_drawer(info, wide=True)
        shot(page, "claude-drawer-1280.png")
        browser.close()
    print("OK b781 header Claude")


if __name__ == "__main__":
    main()
