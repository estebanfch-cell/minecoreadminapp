#!/usr/bin/env python3
"""b782 MD-55: página pública /cobranza/<token> y panel Escalera (solo admin).

No llama a cobranza-api en vivo para escribir: el fetch se intercepta.
El token falso muestra el texto del API. La vista válida es un mock.
El panel admin carga la config y no llama adm_config_set.
"""
from __future__ import annotations

import json
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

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

INDEX = (ROOT / "index.html").read_text(encoding="utf-8")
PUB = (ROOT / "cobranza" / "publico.js").read_text(encoding="utf-8")
ADM = (ROOT / "cobranza" / "admin.js").read_text(encoding="utf-8")
SW = (ROOT / "sw.js").read_text(encoding="utf-8")
PAGE404 = (ROOT / "404.html").read_text(encoding="utf-8")

API_INVALID = "Enlace no válido o vencido. Escríbanos a cobranzas@minecore.ec."

mb = re.search(r"var MC_BUILD='(\d+)'", INDEX)
# REGLA PERMANENTE: las pruebas de regresión aceptan builds posteriores y exigen que el portal y el service worker coincidan.
assert mb and int(mb.group(1)) >= 782, mb.group(0) if mb else "sin MC_BUILD"
assert ("var SWV='b" + mb.group(1) + "'") in SW, "SWV no coincide con MC_BUILD"
assert re.search(r"cobranza/admin\.js\?v=(\d+)", INDEX) and int(re.search(r"cobranza/admin\.js\?v=(\d+)", INDEX).group(1)) >= 782
assert re.search(r"cobranza/publico\.js\?v=(\d+)", PAGE404) and int(re.search(r"cobranza/publico\.js\?v=(\d+)", PAGE404).group(1)) >= 782
assert "/cobranza/" in PAGE404
assert "adm_" not in PUB
assert "token_get" in PUB and "token_fecha" in PUB and "token_plan_preview" in PUB and "token_plan" in PUB
assert "MCEcPdf" not in PUB and "MCEcPdf" not in ADM
assert "sandbox" in ADM and "srcdoc" in ADM
assert "body:not(.mc-adm)" in ADM
assert "dry:dryOn()" in ADM or "dry:dryOn()" in ADM.replace(" ", "")
assert "cxcsol:" in SW and "#/cbz/cxcsol/" in SW
assert "MCEsc.esAviso" in INDEX
assert "MC_COB_SOLO" in INDEX
assert "if(window.MCEsc&&MCEsc.ocupa&&MCEsc.ocupa())return;" in INDEX

VALID = {
    "cliente": "Minera Ejemplo S.A.",
    "saldo": 4520.5,
    "vencido": 2100,
    "por_vencer": 2420.5,
    "facturas": [
        {"factura": "001-001-000000123", "cuota": "1/3", "emision": "2026-10-01", "vence": "2026-11-01",
         "total": 1500, "abonos": 0, "retencion": 0, "saldo": 1500, "estado": "vencida", "dias_atraso": 43},
        {"factura": "001-001-000000123", "cuota": "2/3", "emision": "2026-10-01", "vence": "2026-12-01",
         "total": 1500, "abonos": 0, "retencion": 0, "saldo": 1500, "estado": "vencida", "dias_atraso": 13},
        {"factura": "001-001-000000456", "cuota": None, "emision": "2026-11-15", "vence": "2026-12-30",
         "total": 1520.5, "abonos": 0, "retencion": 0, "saldo": 1520.5, "estado": "por vencer", "dias_atraso": 0},
    ],
    "pendiente": {"tipo": "fecha", "fecha_pago": "2026-12-20", "cuotas": None, "primera_cuota": None, "enviada": False},
    "limites": {"fecha_min": "2026-12-15", "fecha_max": "2027-01-31", "cuotas_min": 2, "cuotas_max": 6,
                "primera_min": 100, "primera_max": 2000, "tasa_ref": 8,
                "nota_tasa": "Tasa referencial 8% anual. Amortización francesa."},
    "expira": "2027-01-14",
}
PREVIEW = {
    "tabla": {"monto": 4520.5, "cuotas": 3, "tasa_anual": 8, "cuota": 1580.25, "total_a_pagar": 4740.75,
              "total_interes": 220.25,
              "filas": [
                  {"n": 1, "fecha": "2027-01-15", "cuota": 1580.25, "interes": 30.14, "capital": 1550.11, "saldo": 2970.39},
                  {"n": 2, "fecha": "2027-02-15", "cuota": 1580.25, "interes": 19.80, "capital": 1560.45, "saldo": 1409.94},
                  {"n": 3, "fecha": "2027-03-15", "cuota": 1580.25, "interes": 9.40, "capital": 1409.94, "saldo": 0},
              ]},
    "nota": "Amortización francesa. La primera cuota usa el mínimo si no indicas otra.",
}
CONFIG = {
    "config": {"activo": False, "buzon_activo": False, "acuse_activo": False, "enlaces_listos": False,
               "whatsapp_activo": False, "actas_listas": False, "pasos_habilitados": [], "umbral_sin_respuesta": 3},
    "buzon": {"last_run": None, "last_ok": False, "last_error": None, "n_rebotes": 0, "n_respuestas": 0},
    "pendientes": 1, "correos_retenidos": 0,
}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/cobranza/") and path not in ("/cobranza/publico.js", "/cobranza/admin.js"):
            data = (ROOT / "404.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        return super().do_GET()

    def log_message(self, fmt, *args):
        return


def serve():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def fail(msg):
    raise SystemExit("FAIL " + msg)


INIT_ADMIN = r"""
(() => {
  const exp = Math.floor(Date.now()/1000) + 86400;
  localStorage.setItem('mc_user_name', 'SMOKE');
  localStorage.setItem('mc_rt', 'smoke-rt-not-a-real-token');
  localStorage.setItem('mc_sess', JSON.stringify({u:'SMOKE', exp: Date.now()+864e5}));
  localStorage.setItem('mc_profile', JSON.stringify({nombre:'SMOKE', rol:'admin', modulos:['cobranza','cobranza+','dashboard'], empresa:'Minecore'}));
  sessionStorage.setItem('mc_sbt', JSON.stringify({u:'SMOKE', t:'smoke-session-token', exp: exp}));
  window.__hits = [];
  window.fetch = function(input, init) {
    const u = (typeof input === 'string') ? input : (input && input.url) || '';
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (e) {}
    window.__hits.push({u: String(u), op: body.op || body.action || '', body: body});
    function R(obj, status) {
      return Promise.resolve(new Response(JSON.stringify(obj), {status: status || 200, headers:{'Content-Type':'application/json'}}));
    }
    if (String(u).indexOf('cobranza-api') >= 0) {
      if (body.op === 'adm_config_get') return R(%s);
      if (body.op === 'adm_config_set') return R({ok:false, error:'la prueba no debe guardar interruptores'});
      if (body.op === 'adm_preview') return R({cliente: body.cliente || '', paso: 6, variante: 'suave', canal: 'correo', asunto: 'Estado de cuenta Minera Ejemplo', texto: 'Tienen saldo vencido.', html: '<p>Vista previa de la escalera</p>', guard:{enviaria:false, motivo:'la escalera está apagada'}, avisos:[]});
      if (body.op === 'adm_pendientes') return R({solicitudes:[{id:9, cliente:'Minera Ejemplo S.A.', tipo:'plan', estado:'pendiente', cuotas:3, primera_cuota:500, at:'2026-12-14', asunto:'Plan de pagos'}], paso10:[], acuse_activo:false});
      if (body.op === 'adm_decidir') return R({ok:true, decision: body.decision, estado:'registrada', correo:{para:'cliente@ejemplo.test', cuerpo:'prueba'}});
      if (body.op === 'adm_paso10') return R({ok:true, lista:[{id:'p1', cliente: body.cliente || 'Minera Ejemplo S.A.', estado:'sin aprobar'}]});
      if (body.op === 'adm_token_crear') return R({id:'tok1', expira:'2027-01-14', token:'TOKENSOLAVEZ', url_fecha:'https://portal.minecore.ec/cobranza/TOKENSOLAVEZ?accion=fecha', url_plan:'https://portal.minecore.ec/cobranza/TOKENSOLAVEZ?accion=plan'});
      return R({ok:true});
    }
    if (body.op === 'cxc_cartera' || body.action === 'notificaciones') {
      if (body.op === 'cxc_cartera') return R({ok:true, hoy:'2026-12-14', totales:{saldo:0,vencido:0,por_vencer:0,facturas:0,d1_30:0,d31_60:0,d61_90:0,d90:0}, clientes:[], favor:[]});
      return R({ok:true, items:[], descartados:[]});
    }
    return R({ok:true, items:[], clientes:[], ordenes:[], modulos:['cobranza','dashboard']});
  };
})();
""" % json.dumps(CONFIG)


def shot(page, name):
    path = OUT / name
    page.screenshot(path=str(path), full_page=True)
    return path


def main():
    httpd = serve()
    base = "http://127.0.0.1:%d" % httpd.server_address[1]
    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--disable-dev-shm-usage", "--headless=new"])
            except Exception:
                browser = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
            page = browser.new_page(viewport={"width": 390, "height": 844})
            pub_hits = []
            mode = {"v": "bad"}

            def on_cob(route):
                body = {}
                try:
                    body = json.loads(route.request.post_data or "{}")
                except Exception:
                    body = {}
                pub_hits.append(body)
                op = body.get("op")
                if mode["v"] == "bad":
                    route.fulfill(status=404, content_type="application/json", body=json.dumps({"ok": False, "error": API_INVALID}))
                    return
                if op == "token_get":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(VALID))
                elif op == "token_plan_preview":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(PREVIEW))
                elif op == "token_plan":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "resumen": "Recibimos tu plan. Lo revisaremos."}))
                elif op == "token_fecha":
                    route.fulfill(status=400, content_type="application/json", body=json.dumps({"ok": False, "error": "Indica un correo válido."}))
                else:
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True}))

            page.route("**/cobranza-api", on_cob)
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.goto(base + "/cobranza/token-falso?accion=fecha", wait_until="domcontentloaded")
            page.wait_for_selector("text=" + API_INVALID, timeout=15000)
            body = page.inner_text("#mc-cob-pub")
            if API_INVALID not in body:
                fail("token falso: " + body[:240])
            if "Indicar fecha de pago" in body or "PIN" in body or "Ingresar" in body:
                fail("la página inválida no debe mostrar el formulario ni el login")
            shot(page, "cobranza-publico-invalido.png")

            mode["v"] = "ok"
            page.goto(base + "/cobranza/token-valido?accion=plan", wait_until="domcontentloaded")
            page.wait_for_selector("text=Minera Ejemplo S.A.", timeout=15000)
            page.wait_for_selector("text=1/3", timeout=10000)
            page.wait_for_selector("text=Amortización francesa", timeout=10000)
            fecha = page.locator("#cp-n")
            if fecha.count() != 1:
                fail("falta el selector de cuotas")
            mins = page.locator("#cp-n option").all_inner_texts()
            if mins[0] != "2" or mins[-1] != "6":
                fail("cuotas fuera de límite: " + str(mins))
            page.select_option("#cp-n", "3")
            page.wait_for_selector("text=15/01/2027", timeout=10000)
            txt = page.inner_text("#mc-cob-pub")
            for bit in ("$4,520.50", "$2,100.00", "$2,420.50", "Solicitud pendiente", "001-001-000000123"):
                if bit not in txt:
                    fail("falta en la vista válida: " + bit)
            if "Ingresar" in txt or page.locator("#login").count():
                fail("el visitante anónimo ve el login del portal")
            shot(page, "cobranza-publico-valido.png")
            page.fill("#cp-nom", "Ana Pérez")
            page.fill("#cp-mail", "ana@ejemplo.test")
            page.click("#cp-go")
            page.wait_for_selector("text=Recibimos tu plan", timeout=10000)
            sent = [h for h in pub_hits if h.get("op") == "token_plan"][-1] if any(h.get("op") == "token_plan" for h in pub_hits) else None
            if not sent or sent.get("dry") or sent.get("cuotas") != 3 or sent.get("token") != "token-valido":
                fail("token_plan: " + json.dumps(sent))
            if errs:
                fail("pageerror público: " + errs[0][:240])

            # fecha: el límite del date y el error del API tal cual
            page.goto(base + "/cobranza/token-valido?accion=fecha", wait_until="domcontentloaded")
            page.wait_for_selector("#cf-fecha", timeout=10000)
            lim = page.eval_on_selector("#cf-fecha", "e => ({min:e.min, max:e.max})")
            if lim["min"] != "2026-12-15" or lim["max"] != "2027-01-31":
                fail("límites de fecha: " + str(lim))
            page.fill("#cf-fecha", "2026-12-20")
            page.fill("#cf-nom", "Ana Pérez")
            page.fill("#cf-mail", "no-es-correo")
            page.click("#cf-go")
            page.wait_for_selector("text=Indica un correo válido.", timeout=10000)

            # admin
            adm = browser.new_page(viewport={"width": 390, "height": 900})
            adm.add_init_script(INIT_ADMIN)
            aerr = []
            adm.on("pageerror", lambda e: aerr.append(str(e)))
            adm.goto(base + "/", wait_until="domcontentloaded", timeout=60000)
            adm.wait_for_function("() => window.MCEsc && window.Cobranza && window.MCNav", timeout=30000)
            adm.evaluate("() => { try { MCNav.render(getProfile()); } catch (e) {} }")
            adm.wait_for_function("() => document.body.classList.contains('mc-adm')", timeout=5000)
            adm.evaluate("() => openMod('cbz')")
            adm.wait_for_selector("#mc-esc-open", timeout=20000)
            adm.click("#mc-esc-open")
            adm.wait_for_selector("text=Escalera de cobranza", timeout=10000)
            adm.wait_for_selector("text=Encender un interruptor envía mensajes reales", timeout=10000)
            adm.wait_for_selector("#mc-esc >> text=Buzón de respuestas", timeout=10000)
            shot(adm, "cobranza-admin-config.png")
            activo = adm.locator('input[data-sw="activo"]')
            if not activo.count() or activo.is_checked():
                fail("activo debe verse apagado")
            sets = adm.evaluate("() => (window.__hits||[]).filter(h => h.op==='adm_config_set').length")
            if sets:
                fail("la prueba guardó interruptores")
            adm.click("#mc-esc [data-tab=preview]")
            adm.fill("#mc-esc-cli", "Minera Ejemplo S.A.")
            adm.click("#mc-esc >> text=Ver vista previa")
            adm.wait_for_selector("text=No se enviaría", timeout=10000)
            adm.wait_for_selector("text=la escalera está apagada", timeout=10000)
            frame = adm.frame_locator("iframe")
            frame.locator("text=Vista previa de la escalera").wait_for(timeout=10000)
            adm.click("#mc-esc [data-tab=pendientes]")
            adm.wait_for_selector("text=Minera Ejemplo S.A.", timeout=10000)
            if not adm.locator("#mc-esc-dry").is_checked():
                fail("la prueba debe ir en dry")
            adm.click("#mc-esc >> text=Aprobar")
            adm.wait_for_selector("text=registrada", timeout=10000)
            dec = adm.evaluate("() => (window.__hits||[]).filter(h => h.op==='adm_decidir').pop()")
            if not dec or dec["body"].get("dry") is not True or dec["body"].get("t") != "smoke-session-token":
                fail("decidir: " + json.dumps(dec))
            adm.click("#mc-esc [data-tab=paso10]")
            adm.wait_for_selector("text=El paso 10 nunca es automático", timeout=10000)
            adm.fill("#mc-esc-p10c", "Minera Ejemplo S.A.")
            adm.click("#mc-esc >> text=Listar")
            adm.wait_for_selector("text=sin aprobar", timeout=10000)
            adm.click("#mc-esc [data-tab=token]")
            adm.fill("#mc-esc-tkc", "Minera Ejemplo S.A.")
            adm.click("#mc-esc >> text=Crear enlace")
            adm.wait_for_selector("text=TOKENSOLAVEZ", timeout=10000)
            adm.wait_for_selector("text=Copiar", timeout=5000)
            shot(adm, "cobranza-admin.png")
            sets = adm.evaluate("() => (window.__hits||[]).filter(h => h.op==='adm_config_set').length")
            if sets:
                fail("se llamó adm_config_set")
            adm.evaluate("() => { document.body.classList.remove('mc-adm'); if (window.MCEsc) MCEsc.cerrar(); }")
            adm.wait_for_timeout(500)
            if adm.locator("#mc-esc-open").count():
                fail("sin la clase mc-adm se ve Escalera")
            browser.close()
    finally:
        httpd.shutdown()
    print("OK cobranza escalera b782")


if __name__ == "__main__":
    main()
