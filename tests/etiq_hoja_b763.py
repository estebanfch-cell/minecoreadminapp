# -*- coding: utf-8 -*-
"""b766/v3: hoja de destino 57x102 horizontal (logo centrado mas grande, remitente abajo, pie proporcional, area imprimible) (102 ancho x 57 alto) en el puente Twin Turbo.
- El diseno apaisado del puente coincide con el PDF del portal (hoja-destino.js), casos en tests/fixtures/hoja_b763.
- Pie: OV siempre; OC solo si existe; Factura solo si existe; CAJA siempre. Nunca «?» ni «—».
- Nombre largo completo, sin recorte y dentro del area util.
- Pagina CUPS w167h288 (57x102 vertical) con el diseno girado; HOJA_ROT=ccw (defecto) con el mismo
  sentido de texto que el PDF de Clientes del puente viejo; cw es el giro contrario.
Datos ficticios. No imprime."""
from __future__ import print_function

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


def casos():
    with open(os.path.join(FIX, "casos.json"), encoding="utf-8") as fh:
        return json.load(fh)


def labels(form):
    return [{"profile": "hoja_destino", "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left",
             "copies": 1, "fields": dict(form)}]


def spans(doc_or_bytes):
    doc = doc_or_bytes if isinstance(doc_or_bytes, pymupdf.Document) else pymupdf.open(stream=doc_or_bytes, filetype="pdf")
    page = doc[0]
    out = []
    for b in page.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            s = l["spans"][0]
            out.append({"t": s["text"].strip(), "size": round(s["size"], 2),
                        "x": s["origin"][0] * PT_MM, "y": s["origin"][1] * PT_MM,
                        "bbox": [v * PT_MM for v in s["bbox"]],
                        "dir": tuple(round(v, 2) for v in l["dir"])})
    return doc, page, out


class HojaB763(unittest.TestCase):
    def test_apaisado_igual_al_pdf_del_portal(self):
        for c in casos():
            ref = pymupdf.open(os.path.join(FIX, "ref-%s.pdf" % c["name"]))
            got = bridge.render_hoja_landscape(labels(c["form"]), logo=LOGO)
            _, pr, A = spans(ref)
            _, pg, B = spans(got)
            self.assertAlmostEqual(pg.mediabox.width * PT_MM, 102.0, places=1, msg=c["name"])
            self.assertAlmostEqual(pg.mediabox.height * PT_MM, 57.0, places=1, msg=c["name"])
            self.assertGreater(pg.mediabox.width, pg.mediabox.height)
            self.assertEqual(len(A), len(B), c["name"])
            for a in A:
                m = [b for b in B if b["t"] == a["t"]]
                self.assertTrue(m, (c["name"], a["t"]))
                b = min(m, key=lambda b: abs(b["x"] - a["x"]) + abs(b["y"] - a["y"]))
                self.assertLess(abs(b["x"] - a["x"]), 0.25, (c["name"], a["t"]))
                self.assertLess(abs(b["y"] - a["y"]), 0.25, (c["name"], a["t"]))
                # el valor de Factura puede salir 0.15 pt mas chico (tablas de ancho)
                self.assertLess(abs(b["size"] - a["size"]), 0.2, (c["name"], a["t"]))

    def test_pie_oc_y_factura_solo_si_existen(self):
        esperado = {
            "sin-oc-sin-factura": {"OC del cliente": False, "Factura": False},
            "con-oc-con-factura": {"OC del cliente": True, "Factura": True},
            "signos-como-vacio": {"OC del cliente": False, "Factura": False},
            "nombre-largo": {"OC del cliente": True, "Factura": False},
        }
        for c in casos():
            pdf = bridge.render_hoja_landscape(labels(c["form"]), logo=LOGO)
            _, _, S = spans(pdf)
            texts = [s["t"] for s in S]
            self.assertIn("OV", texts, c["name"])
            self.assertIn("CAJA", texts, c["name"])
            for key, want in esperado[c["name"]].items():
                self.assertEqual(key in texts, want, (c["name"], key))
            pie = [s["t"] for s in S if s["y"] > 46]
            for bad in ("?", "\u2014", "\u2013"):
                self.assertFalse(any(bad in t for t in pie), (c["name"], pie))
            if c["form"].get("factura") and esperado[c["name"]]["Factura"]:
                self.assertIn(c["form"]["factura"], texts)

    def test_nombre_largo_completo_sin_recorte(self):
        c = [x for x in casos() if x["name"] == "nombre-largo"][0]
        pdf = bridge.render_hoja_landscape(labels(c["form"]), logo=LOGO)
        _, page, S = spans(pdf)
        nombre = c["form"]["nombre"].split()
        drawn = " ".join(s["t"] for s in S if 7 < s["y"] < 44 and s["t"] not in ("DESTINATARIO",)).split()
        for w in nombre:
            self.assertIn(w, drawn)
        for s in S:
            self.assertGreaterEqual(s["bbox"][0], 1.0, s["t"])
            self.assertLessEqual(s["bbox"][2], 101.0, s["t"])
            self.assertLessEqual(s["bbox"][3], 56.5, s["t"])

    def test_pagina_cups_vertical_y_giro(self):
        c = [x for x in casos() if x["name"] == "con-oc-con-factura"][0]
        for rot, want in (("ccw", (0.0, 1.0)), ("cw", (0.0, -1.0))):
            pdf = bridge.render_hoja_cups(labels(c["form"]), logo=LOGO, rot=rot)
            doc, page, S = spans(pdf)
            self.assertAlmostEqual(page.mediabox.width, 167.0, places=1)
            self.assertAlmostEqual(page.mediabox.height, 288.0, places=1)
            self.assertEqual(set(s["dir"] for s in S), set([want]), rot)
            # todo el contenido dentro de la pagina del PPD
            for s in S:
                self.assertGreaterEqual(min(s["bbox"][0], s["bbox"][2]), 0.5, s["t"])
                self.assertLessEqual(max(s["bbox"][0], s["bbox"][2]), 167 * PT_MM - 0.5, s["t"])
                self.assertGreaterEqual(min(s["bbox"][1], s["bbox"][3]), 0.5, s["t"])
                self.assertLessEqual(max(s["bbox"][1], s["bbox"][3]), 288 * PT_MM - 0.5, s["t"])
        # ccw = mismo sentido que Clientes del puente viejo
        import importlib.util
        spec = importlib.util.spec_from_file_location("old", os.path.join(HERE, "..", "etiq", "bridge-cups-clientes.py"))
        old = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(old)
        cl = old.render_pdf([{"profile": "clientes", "width_mm": 51, "height_mm": 19, "paper": "30330",
                              "fields": {"nombre": "PRODUCTO DE PRUEBA", "sku": "MCOR009999", "qty": "1", "ov": "PRUEBA-SO-1"}}])
        _, _, CS = spans(cl)
        self.assertEqual(set(s["dir"] for s in CS), set([(0.0, 1.0)]))

    def test_logo_en_pagina_cups(self):
        c = casos()[0]
        pdf = bridge.render_hoja_cups(labels(c["form"]), logo=LOGO, rot="ccw")
        doc = pymupdf.open(stream=pdf, filetype="pdf")
        self.assertGreaterEqual(len(doc[0].get_images()), 1)

    def test_step_hoja_envia_left_w167h288(self):
        calls = []

        def run(argv, timeout):
            calls.append(list(argv))
            if argv[0] == "lpstat":
                return 0, "printer DYMO_BODEGA_Twin_Turbo is idle. enabled", ""
            if argv[0] == "lp":
                return 0, "request id is DYMO_BODEGA_Twin_Turbo-5 (1 file(s))", ""
            return 0, "", ""
        job = {"id": "h9", "labels": labels(casos()[0]["form"])}

        def transport(op, body):
            if op == "claim":
                return {"job": job, "attempt_id": "a9"}
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_BODEGA_Twin_Turbo", run, {})
        self.assertEqual(out["did"], "accepted")
        lp = [[a for a in c if not str(a).endswith(".pdf")] for c in calls if c[0] == "lp"]
        self.assertEqual(lp, [["lp", "-d", "DYMO_BODEGA_Twin_Turbo", "-t", "Minecore-hoja",
                               "-o", "InputSlot=Left", "-o", "PageSize=w167h288"]])


if __name__ == "__main__":
    unittest.main()
