# -*- coding: utf-8 -*-
"""b769: ticket de bodega 57x102 (perfil ticket_bodega) en el puente cups-tt-769.
- Hoja de destino y Clientes: PDF idéntico byte a byte al puente cups-tt-768 (etiq/bridge-cups-tt-768.py).
- Ticket: página w167h288, rollo izquierdo; campos de la foto de EFCH (marca arriba a la derecha, código del proveedor,
  categoría con prefijo abajo a la izquierda, subcategoría con prefijo abajo a la derecha).
- Casos límite: sin foto, sin QR, foto inválida, nombre largo, sin código de barras. Tamaño distinto => job_ok False."""
from __future__ import print_function
import base64, hashlib, importlib.util, json, os, sys, unittest
import pymupdf

HERE = os.path.dirname(os.path.abspath(__file__))
ETIQ = os.path.join(HERE, "..", "etiq")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


B769 = load("bridge_769", os.path.join(ETIQ, "bridge.py"))
B768 = load("bridge_768", os.path.join(ETIQ, "bridge-cups-tt-768.py"))

HOJA = [{"profile": "hoja_destino", "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left",
         "fields": {"nombre": "FERRETERIA EL TORNILLO", "ov": "PRUEBA-SO-000001"}}]
CLI = [{"profile": "clientes", "width_mm": 51, "height_mm": 19,
        "fields": {"nombre": "FILTRO DE ACEITE", "sku": "PRUEBA000001", "qty": "2", "ov": "PRUEBA-SO-000001"}}]
QR = ["111111101010101111111", "100000101110101000001", "101110100010101011101", "101110101110101011101",
      "101110100100101011101", "100000101011101000001", "111111101010101111111"]
PNG_1PX = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")


def ticket(**kw):
    f = {"nombre": "GASKET VALVE COVER 435 - GLOINSER", "sku": "PRUEBA000049", "barcode": "0426060007504",
         "marca": "GLOINSER", "cod_prov": "GG1279675", "cat_contable": "MCOR-01.11 BOMBAS DE AGUA",
         "codigo_contable": "MCOR-01.11.2 BOMBA 435", "qr": QR, "foto_png": base64.b64encode(PNG_1PX).decode()}
    f.update(kw)
    return [{"profile": "ticket_bodega", "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left", "copies": 1, "fields": f}]


class TicketBodega(unittest.TestCase):
    def test_version(self):
        self.assertEqual(B769.BRIDGE_VERSION, "cups-tt-769")
        self.assertEqual(B768.BRIDGE_VERSION, "cups-tt-768")

    def test_hoja_y_clientes_identicos_a_768(self):
        for rot in ("ccw", "cw"):
            a = B768.render_job_pdf(HOJA, hoja_rot=rot)
            b = B769.render_job_pdf(HOJA, hoja_rot=rot)
            self.assertEqual(a[0], b[0], "hoja %s" % rot)
            self.assertEqual(a[1:], b[1:])
        for cr in (0, 90, 180, 270):
            a = B768.render_job_pdf(CLI, clientes_rot=cr)
            b = B769.render_job_pdf(CLI, clientes_rot=cr)
            self.assertEqual(a[0], b[0], "clientes %s" % cr)
            self.assertEqual(a[1:], b[1:])

    def test_ticket_pagina_y_rollo(self):
        labs = ticket()
        self.assertTrue(B769.job_ok({"labels": labs}))
        pdf, page, slot, title = B769.render_job_pdf(labs)
        self.assertEqual(page, "PageSize=w167h288")
        self.assertEqual(slot, "Left")
        self.assertEqual(title, "Minecore-ticket-bodega")
        d = pymupdf.open(stream=pdf, filetype="pdf")
        self.assertEqual(len(d), 1)
        r = d[0].rect
        self.assertAlmostEqual(r.width, 167.0, delta=1.0)
        self.assertAlmostEqual(r.height, 288.0, delta=1.0)

    def test_ticket_textos_como_la_foto(self):
        pdf = B769.render_job_pdf(ticket())[0]
        d = pymupdf.open(stream=pdf, filetype="pdf")
        # La página CUPS está girada; el texto existe igual.
        t = d[0].get_text()
        for s in ("GASKET VALVE COVER 435 - GLOINSER", "GLOINSER", "GG1279675", "PRUEBA000049", "CANTIDAD",
                  "MCOR-01.11 BOMBAS DE AGUA", "MCOR-01.11.2 BOMBA 435"):
            self.assertIn(s, t)
        self.assertNotIn("GROUP GLOBAL", t)
        # El código de barras y su texto son el SKU, no el EAN que viene en fields.barcode.
        self.assertNotIn("0426060007504", t)

    def test_casos_limite(self):
        for kw in ({"foto_png": "", "qr": []}, {"foto_png": "@@@"}, {"barcode": ""},
                   {"nombre": "BOMBA DE AGUA COMPLETA CON EMPAQUE Y POLEA PARA MOTOR DIESEL CUMMINS ISX 15 LITROS SERIE PESADA"},
                   {"marca": "", "cod_prov": ""}, {"cat_contable": "", "codigo_contable": ""}):
            pdf = B769.render_job_pdf(ticket(**kw))[0]
            self.assertTrue(pdf.startswith(b"%PDF"))

    def test_tamano_invalido(self):
        labs = ticket()
        labs[0]["width_mm"] = 51
        self.assertFalse(B769.job_ok({"labels": labs}))
        labs = ticket(sku="")
        self.assertFalse(B769.job_ok({"labels": labs}))


if __name__ == "__main__":
    unittest.main()
