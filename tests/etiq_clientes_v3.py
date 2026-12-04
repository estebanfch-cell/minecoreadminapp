# -*- coding: utf-8 -*-
"""b767 Clientes v4 (aprobado): giro 180°, código solo en la franja angosta (~10 mm),
nombre + SKU ×cant + SO en la ancha (~20 mm), SO auto-reducida, todo en el ImageableArea.
CLIENTES_ROT sigue siendo 0/90/180/270 (defecto 180). Datos ficticios. No imprime."""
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
CUT_MM = 20.0  # corte fisico: 20 mm anchos + 10 mm angostos


def labs(fields=None):
    return [{"profile": "clientes", "fields": dict(fields or FIELDS)}]


def page_of(fields=None, rot=180):
    return pymupdf.open(stream=bridge.render_pdf(labs(fields), rot=rot), filetype="pdf")[0]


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


def content_bbox_pdf(page):
    H = page.rect.height
    xs, ys = [], []
    for kind, r in page.get_bboxlog():
        xs += [r[0], r[2]]
        ys += [H - r[3], H - r[1]]
    return min(xs), min(ys), max(xs), max(ys)


class ClientesV4(unittest.TestCase):
    def test_default_180_codigo_en_angosto_texto_en_ancho(self):
        page = page_of()
        bx, tx = bar_xs_mm(page), text_xs_mm(page)
        self.assertTrue(bx and tx)
        self.assertGreater(min(bx), CUT_MM - 0.2)
        self.assertLess(max(bx), 30.0)
        self.assertLess(max(tx), CUT_MM + 0.2)
        self.assertGreater(min(tx), 0.5)
        t = " ".join(texts(bridge.render_pdf(labs(), rot=180)))
        self.assertIn("MCOR-SO-001333", t)
        self.assertIn("MCOR000662", t)
        self.assertIn("PRODUCTO", t)

    def test_rot_parametro_0_y_180_conservan_el_texto(self):
        base = texts(bridge.render_pdf(labs(), rot=180))
        self.assertEqual(sorted(base), sorted(texts(bridge.render_pdf(labs(), rot=0))))

    def test_dentro_del_area_imprimible(self):
        for rot in (0, 180):
            page = page_of(rot=rot)
            x0, y0, x1, y1 = content_bbox_pdf(page)
            ml, mb, mr, mt = bridge.CLIENTES_MARGINS_PT
            ix0, iy0 = ml, mb
            ix1, iy1 = page.rect.width - mr, page.rect.height - mt
            self.assertGreaterEqual(x0, ix0 - 0.2, rot)
            self.assertGreaterEqual(y0, iy0 - 0.2, rot)
            self.assertLessEqual(x1, ix1 + 0.2, rot)
            self.assertLessEqual(y1, iy1 + 0.2, rot)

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


if __name__ == "__main__":
    unittest.main()
