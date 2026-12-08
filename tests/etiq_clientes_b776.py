# -*- coding: utf-8 -*-
"""b776 Clientes: layout en mm fisicos, compensacion del corrido del hardware,
codigo con modulo entero de puntos 300 dpi (>=0.25 mm) y hoja/ticket sin cambios
(byte a byte frente al puente cups-tt-770 congelado). Datos ficticios. No imprime."""
from __future__ import print_function
import importlib.util, os, subprocess, sys, tempfile, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
ETIQ = os.path.join(HERE, "..", "etiq")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


NEW = load("bridge_776", os.path.join(ETIQ, "bridge.py"))
OLD = load("bridge_770", os.path.join(ETIQ, "bridge-cups-tt-770.py"))
sys.path.insert(0, HERE)
import etiq_ticket_bodega_b770 as T770  # noqa: E402

F = {"nombre": 'DISCO DIAMANTADO X 14" 0.10" X 1" CHRISTENSEN - BOYLES BROS', "sku": "MCOR000391", "qty": "6", "ov": "MCOR-SO-001337"}


class B776(unittest.TestCase):
    def test_version(self):
        self.assertEqual(NEW.BRIDGE_VERSION, "cups-tt-776")
        self.assertEqual(OLD.BRIDGE_VERSION, "cups-tt-770")

    def test_hoja_y_ticket_identicos_a_770(self):
        for rot in ("ccw", "cw"):
            self.assertEqual(OLD.render_job_pdf(T770.HOJA, hoja_rot=rot), NEW.render_job_pdf(T770.HOJA, hoja_rot=rot))
        labs = T770.ticket()
        self.assertEqual(OLD.render_job_pdf(labs), NEW.render_job_pdf(labs))

    def test_barcode_modulo_entero_y_ancho(self):
        lay = NEW.layout_label(F)
        self.assertGreaterEqual(lay["dots"], 3)
        self.assertGreaterEqual(lay["module_mm"], 0.25)
        self.assertGreaterEqual((lay["bars_L1"] - lay["bars_L0"]) / NEW._mm(1.0), 40.0)
        self.assertGreater(lay["module"] / NEW.CLIENTES_BAR_DOT_PT, 3.99)
        self.assertAlmostEqual(lay["module"] / NEW.CLIENTES_BAR_DOT_PT, round(lay["module"] / NEW.CLIENTES_BAR_DOT_PT), places=6)
        # centrado en la franja angosta fisica 20..30 mm
        mid = (lay["bar_top"] + lay["bar_h"] / 2.0) / NEW._mm(1.0)
        self.assertAlmostEqual(mid, 25.0, delta=0.05)
        # simbolo centrado en la ventana imprimible
        c = (lay["bars_L0"] + lay["bars_L1"]) / 2.0 / NEW._mm(1.0)
        self.assertAlmostEqual(c, (NEW.CLIENTES_PRINT_L0_MM + NEW.CLIENTES_PRINT_L1_MM) / 2.0, delta=0.05)

    def test_sku_largo_cae_a_modulo_menor_sin_salirse(self):
        lay = NEW.layout_label(dict(F, sku="MCOR-ABC-0000391"))
        self.assertGreaterEqual(lay["module_mm"], 0.19)
        self.assertLessEqual((lay["bars_L1"] - lay["bars_L0"]) / NEW._mm(1.0), NEW.CLIENTES_BAR_SYMBOL_MAX_MM + 0.05)

    def test_barras_en_rejilla_300dpi_de_la_pagina(self):
        import pymupdf
        for dy in (0.0, 0.37):
            page = pymupdf.open(stream=NEW.render_pdf([{"fields": F}], dx_mm=0.0, dy_mm=dy), filetype="pdf")[0]
            H = page.rect.height
            ys = sorted({round(H - d["rect"].y1, 3) for d in page.get_drawings() if d["rect"].width > 0.01} |
                        {round(H - d["rect"].y0, 3) for d in page.get_drawings() if d["rect"].width > 0.01})
            dot = NEW.CLIENTES_BAR_DOT_PT
            for y in ys:
                top = (H - y) / dot
                self.assertAlmostEqual(top, round(top), delta=0.03)

    def test_decodifica_en_render_300dpi(self):
        try:
            import zxingcpp, numpy as np
            from PIL import Image
        except ImportError:
            self.skipTest("sin zxingcpp")
        pdf = NEW.render_pdf([{"fields": F}])
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "x.pdf")
            open(p, "wb").write(pdf)
            subprocess.check_call(["pdftoppm", "-r", "300", "-gray", "-singlefile", "-png", p, os.path.join(d, "x")])
            im = Image.open(os.path.join(d, "x.png")).convert("L").rotate(-90, expand=True)
        r = zxingcpp.read_barcodes(np.array(im))
        self.assertEqual([x.text for x in r], ["MCOR000391"])


if __name__ == "__main__":
    unittest.main()
