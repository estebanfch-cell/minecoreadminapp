# -*- coding: utf-8 -*-
"""hoja-v2 (cambios pedidos por EFCH sobre la hoja horizontal 102x57):
1) logo Minecore horizontal centrado arriba, solo;
2) remitente «Minecore S.A.S. · RUC · Tel.» como 2a linea debajo de la fila OV/OC/Factura/CAJA;
3) «Cédula/RUC:» y «Tel.:» con dos puntos;
4) bloques del destinatario repartidos en vertical (sin hueco grande en medio), sin achicar el nombre.
Se mantiene: nombre completo que se reduce solo si no cabe, OC/Factura solo si existen, pie proporcional
con >= 3 mm entre valores, y el puente (bridge.py) coincide con el PDF del portal (hoja-destino.js).
El PDF del portal se genera con jsPDF 2.5.1 (tests/vendor) en Chromium. Datos ficticios. No imprime."""
from __future__ import print_function

import base64
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "etiq"))
import bridge  # noqa: E402
import pymupdf  # noqa: E402

FIX = os.path.join(HERE, "hoja_b763_ref")
PT_MM = 25.4 / 72.0
LOGO = open(os.path.join(HERE, "..", "logo-login.png"), "rb").read()
REM = u"Minecore S.A.S.  \u00b7  RUC 1793194965001  \u00b7  Tel. +593 99 726 3425"


def casos():
    with open(os.path.join(FIX, "casos.json"), encoding="utf-8") as fh:
        return json.load(fh)


def labels(form):
    return [{"profile": "hoja_destino", "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left",
             "copies": 1, "fields": dict(form)}]


def spans(pdf_bytes):
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    page = doc[0]
    out = []
    for b in page.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            s = l["spans"][0]
            out.append({"t": s["text"].strip(), "size": round(s["size"], 2),
                        "x0": s["bbox"][0] * PT_MM, "x1": s["bbox"][2] * PT_MM,
                        "top": s["bbox"][1] * PT_MM, "bot": s["bbox"][3] * PT_MM,
                        "base": s["origin"][1] * PT_MM})
    lines = sorted(round(d["rect"].y0 * PT_MM, 2) for d in page.get_drawings() if d["rect"].height < 2)
    imgs = [[v * PT_MM for v in i["bbox"]] for i in page.get_image_info()]
    return page, out, lines, imgs


def portal_pdfs():
    from playwright.sync_api import sync_playwright
    res = {}
    logo64 = base64.b64encode(LOGO).decode("ascii")
    exe = "/usr/bin/google-chrome" if os.path.exists("/usr/bin/google-chrome") else None
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
        pg = b.new_page()
        pg.set_content("<html><body></body></html>")
        pg.add_script_tag(path=os.path.join(HERE, "vendor", "jspdf.umd.min.js"))
        pg.add_script_tag(path=os.path.join(HERE, "..", "etiq", "hoja-destino.js"))
        for c in casos():
            b64 = pg.evaluate("""([form, logo]) => {
                const doc = new window.jspdf.jsPDF({ unit: 'mm', format: [102, 57], orientation: 'landscape' });
                window.MCHojaDest._dibujar(doc, form, { url: 'data:image/png;base64,' + logo });
                return doc.output('datauristring').split(',')[1];
            }""", [c["form"], logo64])
            res[c["name"]] = base64.b64decode(b64)
        b.close()
    return res


class HojaV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.portal = portal_pdfs()
        cls.bridge = {}
        for c in casos():
            cls.bridge[c["name"]] = bridge.render_hoja_landscape(labels(c["form"]), logo=LOGO)

    def test_puente_coincide_con_portal(self):
        for c in casos():
            _, A, la, ia = spans(self.bridge[c["name"]])
            _, B, lb, ib = spans(self.portal[c["name"]])
            self.assertEqual(sorted(s["t"] for s in A), sorted(s["t"] for s in B), c["name"])
            for a in A:
                m = [b for b in B if b["t"] == a["t"]]
                b = min(m, key=lambda b: abs(b["x0"] - a["x0"]) + abs(b["base"] - a["base"]))
                self.assertLess(abs(b["x0"] - a["x0"]), 0.25, (c["name"], a["t"]))
                self.assertLess(abs(b["base"] - a["base"]), 0.25, (c["name"], a["t"]))
                self.assertLess(abs(b["size"] - a["size"]), 0.2, (c["name"], a["t"]))
            self.assertEqual(len(la), len(lb))
            for x, y in zip(la, lb):
                self.assertLess(abs(x - y), 0.1, c["name"])
            self.assertEqual(len(ia), 1)
            self.assertEqual(len(ib), 1)
            for x, y in zip(ia[0], ib[0]):
                self.assertLess(abs(x - y), 0.1, c["name"])

    def test_logo_centrado_arriba_solo(self):
        for src in (self.bridge, self.portal):
            for c in casos():
                _, S, lines, imgs = spans(src[c["name"]])
                self.assertEqual(len(imgs), 1)
                cx = (imgs[0][0] + imgs[0][2]) / 2.0
                self.assertLess(abs(cx - 51.0), 0.3, c["name"])
                self.assertLess(imgs[0][1], 3.0)
                # nada mas en la franja del logo
                for s in S:
                    self.assertGreater(s["top"], imgs[0][3] - 0.05, (c["name"], s["t"]))

    def test_remitente_debajo_del_pie(self):
        for src in (self.bridge, self.portal):
            for c in casos():
                _, S, lines, imgs = spans(src[c["name"]])
                rem = [s for s in S if s["t"] == REM]
                self.assertEqual(len(rem), 1, c["name"])
                r = rem[0]
                self.assertLess(abs((r["x0"] + r["x1"]) / 2.0 - 51.0), 0.5)
                valores = [s for s in S if 47.5 < s["top"] < 53.0 and s["t"] != REM]
                self.assertTrue(valores)
                self.assertGreater(r["top"], max(v["bot"] for v in valores) - 0.1, c["name"])
                self.assertLess(r["bot"], 57.0)

    def test_dos_puntos_cedula_tel(self):
        for src in (self.bridge, self.portal):
            for c in casos():
                _, S, _, _ = spans(src[c["name"]])
                txt = " ".join(s["t"] for s in S if s["top"] < 44)
                if c["form"].get("cedula"):
                    self.assertIn(u"Cédula/RUC: ", txt, c["name"])
                if c["form"].get("telefono"):
                    self.assertIn(u"Tel.: ", txt, c["name"])

    def test_pie_oc_factura_y_separacion(self):
        esperado = {"sin-oc-sin-factura": (False, False), "con-oc-con-factura": (True, True),
                    "signos-como-vacio": (False, False), "nombre-largo": (True, False)}
        for src in (self.bridge, self.portal):
            for c in casos():
                _, S, _, _ = spans(src[c["name"]])
                pie = [s for s in S if s["top"] > 44.5 and s["t"] != REM]
                texts = [s["t"] for s in pie]
                self.assertIn("OV", texts)
                self.assertIn("CAJA", texts)
                oc, fac = esperado[c["name"]]
                self.assertEqual("OC del cliente" in texts, oc, c["name"])
                self.assertEqual("Factura" in texts, fac, c["name"])
                for bad in ("?", u"\u2014", u"\u2013"):
                    self.assertFalse(any(bad in t for t in texts), (c["name"], texts))
                valores = sorted([s for s in pie if s["size"] > 6], key=lambda s: s["x0"])
                for a, b in zip(valores, valores[1:]):
                    self.assertGreaterEqual(b["x0"] - a["x1"], 3.0 - 0.05, (c["name"], a["t"], b["t"]))

    def test_reparto_vertical_y_nombre_no_achicado(self):
        viejo = {"nombre-largo": 12.2}
        for src in (self.bridge, self.portal):
            for c in casos():
                _, S, lines, _ = spans(src[c["name"]])
                head, foot = lines[0], lines[-1]
                cuerpo = sorted([s for s in S if head < s["top"] < foot], key=lambda s: s["top"])
                self.assertTrue(cuerpo)
                bordes = [head] + [v for s in cuerpo for v in (s["top"], s["bot"])] + [foot]
                huecos = [bordes[i + 1] - bordes[i] for i in range(len(bordes) - 1)]
                self.assertLess(max(huecos), 8.0, (c["name"], [round(h, 1) for h in huecos]))
                nombre = [s for s in cuerpo if s["size"] >= 7 and s["t"] and s["t"].split()[0] in c["form"]["nombre"].split()]
                if c["name"] in viejo and nombre:
                    self.assertGreaterEqual(min(s["size"] for s in nombre), viejo[c["name"]] - 0.01)
                drawn = " ".join(s["t"] for s in cuerpo).split()
                for w in c["form"]["nombre"].split():
                    self.assertIn(w, drawn, c["name"])


if __name__ == "__main__":
    unittest.main()
