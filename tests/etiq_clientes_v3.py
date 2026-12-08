# -*- coding: utf-8 -*-
"""b768 Clientes v5: giro 180°, código en la franja angosta (~10 mm),
nombre + SKU ×cant + SO en la ancha, texto grande, inicio a 7.5 mm,
sin encoger al ImageableArea (escala 1). CLIENTES_DX_MM / DY_MM / ESCALA.
Datos ficticios. No imprime."""
from __future__ import print_function

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "etiq"))
import bridge  # noqa: E402
import pymupdf  # noqa: E402

PT_MM = 25.4 / 72.0
FIELDS = {"nombre": "PRODUCTO DE PRUEBA", "sku": "MCOR000662", "qty": "2", "ov": "MCOR-SO-001333"}
LONG = dict(FIELDS, nombre="3 7/8 TRICONE TCI PIN SEALED/BEARING THROUGH HOLE")
REAL = dict(FIELDS, nombre="Packing cage CWS/CPSW - BOYLES BROS", sku="MCOR000663")
HW_T = bridge.CLIENTES_HW_SHIFT_T_MM
HW_L = bridge.CLIENTES_HW_SHIFT_L_MM
CUT_MM = 20.0  # corte fisico: 20 mm anchos + 10 mm angostos


def labs(fields=None):
    return [{"profile": "clientes", "fields": dict(fields or FIELDS)}]


def page_of(fields=None, rot=180, **kw):
    return pymupdf.open(stream=bridge.render_pdf(labs(fields), rot=rot, **kw), filetype="pdf")[0]


def texts(pdf):
    page = pymupdf.open(stream=pdf, filetype="pdf")[0]
    return [s["text"].strip() for b in page.get_text("dict")["blocks"]
            for l in b.get("lines", []) for s in l["spans"]]


def bar_xs_mm(page):
    xs = []
    for kind, r in page.get_bboxlog():
        if kind == "fill-path":
            xs += [r[0] * PT_MM, r[2] * PT_MM]
    return xs


def text_xs_mm(page):
    xs = []
    for b in page.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                xs += [s["bbox"][0] * PT_MM, s["bbox"][2] * PT_MM]
    return xs


def reading_bars(page):
    """L (desde abajo de pagina) y T (x_pdf) del codigo, en mm."""
    drs = [d for d in page.get_drawings() if d["rect"].width > 0.01]
    H = page.rect.height
    y0 = min(d["rect"].y0 for d in drs)
    y1 = max(d["rect"].y1 for d in drs)
    x0 = min(d["rect"].x0 for d in drs)
    x1 = max(d["rect"].x1 for d in drs)
    return (H - y1) * PT_MM, (H - y0) * PT_MM, x0 * PT_MM, x1 * PT_MM


class ClientesV5(unittest.TestCase):
    def test_default_180_codigo_en_angosto_texto_en_ancho(self):
        page = page_of()
        bx, tx = bar_xs_mm(page), text_xs_mm(page)
        self.assertTrue(bx and tx)
        self.assertGreater(min(bx), CUT_MM - HW_T - 0.2)  # v776: x_pagina = T_fisico - 1.44
        self.assertLess(max(bx), 30.0 - HW_T)
        self.assertLess(max(tx), CUT_MM - HW_T + 0.2)
        self.assertGreater(min(tx), -1.6)  # bbox del span incluye el ascent (~1.9 mm sobre la tinta)
        t = " ".join(texts(bridge.render_pdf(labs(), rot=180)))
        self.assertIn("MCOR-SO-001333", t)
        self.assertIn("MCOR000662", t)
        self.assertIn("PRODUCTO", t)

    def test_rot_parametro_0_y_180_conservan_el_texto(self):
        base = texts(bridge.render_pdf(labs(), rot=180))
        self.assertEqual(sorted(base), sorted(texts(bridge.render_pdf(labs(), rot=0))))

    def test_lp_sin_orientation_requested(self):
        argv = bridge._lp_argv("DYMO_BODEGA_Twin_Turbo", "Minecore-clientes",
                               "PageSize=Custom.85.04x144.57", "Right", "/tmp/x.pdf")
        joined = " ".join(argv)
        self.assertIn("InputSlot=Right", joined)
        self.assertIn("PageSize=Custom.85.04x144.57", joined)
        self.assertNotIn("orientation-requested", joined)
        self.assertNotIn("w54h144", joined)

    def test_nombre_largo_y_so_completos(self):
        t = " ".join(texts(bridge.render_pdf(labs(LONG), rot=180)))
        for w in LONG["nombre"].split():
            self.assertIn(w, t)
        self.assertIn("MCOR-SO-001333", t)

    def test_rot_cm_0_y_180(self):
        a, b, c, d, e, f = bridge.clientes_rot_cm(0, 85.04, 144.57)
        self.assertEqual((a, b, c, d), (1.0, 0.0, 0.0, 1.0))
        a, b, c, d, e, f = bridge.clientes_rot_cm(180, 85.04, 144.57)
        self.assertEqual((a, b, c, d), (-1.0, 0.0, 0.0, -1.0))

    def test_sin_encoger_escala_default_1(self):
        a, b, c, d, e, f = bridge.clientes_wrap_cm(180, 85.04, 144.57, 0, 0, 1)
        # rot 180 * escala 1 = solo el giro
        self.assertAlmostEqual(a, -1.0, places=5)
        self.assertAlmostEqual(d, -1.0, places=5)
        self.assertAlmostEqual(e, 85.04, places=2)
        self.assertAlmostEqual(f, 144.57, places=2)

    def test_inicio_a_7_5_mm_y_barcode_grande(self):
        page = page_of(REAL)
        L0, L1, T0, T1 = reading_bars(page)
        # v776: L_pagina = L_fisico + 5.76 (compensa el corrido del hardware)
        self.assertGreaterEqual(L0, HW_L + 2.0)
        self.assertLessEqual(L1, 51.0 - 0.4)
        self.assertGreaterEqual(L1 - L0, 40.0)  # barras solas, sin quiet
        self.assertGreaterEqual(T1 - T0, 6.3)
        self.assertGreater(T0, CUT_MM - HW_T - 0.2)
        # el SKU no empieza a la izquierda de 7.5 mm
        H = page.rect.height
        sku_L = []
        for b in page.get_text("rawdict")["blocks"]:
            for l in b.get("lines", []):
                s = l["spans"][0]
                t = "".join(ch["c"] for ch in s["chars"])
                if t.startswith("MCOR000663"):
                    sku_L.append((H - s["bbox"][3]) * PT_MM)
        self.assertTrue(sku_L)
        self.assertGreaterEqual(min(sku_L), HW_L + 1.5)

    def test_nombre_mas_grande_que_b767(self):
        page = page_of(REAL)
        sizes = [s["size"] for b in page.get_text("dict")["blocks"]
                 for l in b.get("lines", []) for s in l["spans"]
                 if "Packing" in s["text"] or "BOYLES" in s["text"] or "CWS" in s["text"]]
        self.assertTrue(sizes)
        self.assertGreater(max(sizes), 10.0)

    def test_calibracion_dx_desplaza_a_la_derecha(self):
        base = page_of(REAL)
        moved = page_of(REAL, dx_mm=2.0)
        Lb0, Lb1, _, _ = reading_bars(base)
        Lm0, Lm1, _, _ = reading_bars(moved)
        self.assertAlmostEqual(Lm0 - Lb0, 2.0, delta=0.15)  # la rejilla de 300 dpi puede mover <0.09 mm
        self.assertAlmostEqual(Lm1 - Lb1, 2.0, delta=0.15)

    def test_version(self):
        self.assertEqual(bridge.BRIDGE_VERSION, "cups-tt-776")


if __name__ == "__main__":
    unittest.main()
