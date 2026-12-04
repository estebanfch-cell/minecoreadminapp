# -*- coding: utf-8 -*-
"""b766 Clientes: el PDF sigue byte a byte igual al puente Wireless (30x51).
Solo cambia lp: InputSlot=Right, PageSize=Custom.85.04x144.57 (equivalente en puntos
de media=Custom.30x51mm), orientation-requested=3 y fitplot=false.
No se usa w54h144.1/30330 (19 mm). Datos ficticios. No imprime."""
from __future__ import print_function

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "etiq"))
import bridge  # noqa: E402

FIELDS_SHORT = {"nombre": "PRODUCTO DE PRUEBA", "sku": "MCOR000662", "qty": "2", "ov": "MCOR-SO-001333"}
FIELDS_LONG = {"nombre": "3 7/8 TRICONE TCI PIN SEALED/BEARING THROUGH HOLE",
               "sku": "MCOR000662", "qty": "2", "ov": "MCOR-SO-001333"}
OLD = os.path.join(HERE, "..", "etiq", "bridge-cups-clientes.py")


class ClientesV3(unittest.TestCase):
    def test_pdf_igual_al_puente_viejo(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("old", OLD)
        old = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(old)
        for fields in (FIELDS_SHORT, FIELDS_LONG):
            lab = [{"profile": "clientes", "width_mm": 51, "height_mm": 19, "paper": "30330", "fields": fields}]
            self.assertEqual(bridge.render_pdf(lab), old.render_pdf(lab), fields["nombre"])

    def test_lp_replica_wireless_mas_slot_y_sin_autorotar(self):
        argv = bridge._lp_argv("DYMO_BODEGA_Twin_Turbo", "Minecore-clientes",
                               "PageSize=Custom.85.04x144.57", "Right", "/tmp/x.pdf")
        self.assertEqual(argv[:-1], [
            "lp", "-d", "DYMO_BODEGA_Twin_Turbo", "-t", "Minecore-clientes",
            "-o", "InputSlot=Right", "-o", "PageSize=Custom.85.04x144.57",
            "-o", "orientation-requested=3", "-o", "fitplot=false",
        ])
        joined = " ".join(argv)
        self.assertNotIn("w54h144", joined)
        self.assertNotIn("fit-to-page", joined)
        self.assertNotIn("landscape", joined)

    def test_hoja_lp_no_cambia(self):
        argv = bridge._lp_argv("DYMO_BODEGA_Twin_Turbo", "Minecore-hoja",
                               "PageSize=w167h288", "Left", "/tmp/h.pdf")
        self.assertEqual(argv[:-1], [
            "lp", "-d", "DYMO_BODEGA_Twin_Turbo", "-t", "Minecore-hoja",
            "-o", "InputSlot=Left", "-o", "PageSize=w167h288",
        ])

    def test_nombre_largo_completo(self):
        import pymupdf
        pdf = bridge.render_pdf([{"profile": "clientes", "fields": FIELDS_LONG}])
        page = pymupdf.open(stream=pdf, filetype="pdf")[0]
        text = " ".join(s["text"] for b in page.get_text("dict")["blocks"]
                        for l in b.get("lines", []) for s in l["spans"])
        for w in FIELDS_LONG["nombre"].split():
            self.assertIn(w, text)
        self.assertIn("MCOR-SO-001333", text)


if __name__ == "__main__":
    unittest.main()
