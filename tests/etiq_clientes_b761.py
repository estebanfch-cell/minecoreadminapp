# -*- coding: utf-8 -*-
"""b761: Clientes en la Twin Turbo = mismo PDF 30x51 y mismas opciones lp que el puente
CUPS viejo de la Wireless (bridge-cups-clientes.py), mas -o InputSlot=Right.
El codigo de barras queda en la franja 1,3-7,5 mm (pieza de abajo del corte).
La hoja de destino queda retenida en el puente (sin lp) hasta la version buena.
CUPS simulado: no imprime, no habla con Supabase."""
from __future__ import print_function

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "etiq"))
import bridge  # noqa: E402
import importlib.util  # noqa: E402
_spec = importlib.util.spec_from_file_location("bridge_cups_clientes", os.path.join(HERE, "..", "etiq", "bridge-cups-clientes.py"))
old = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(old)

PT_MM = 25.4 / 72.0

CASES = [
    {"nombre": u"HO LOCKING COUPLING FULL HOLE W/O HEAT TREATED - BOYLES BROS", "sku": "MCOR009999", "qty": "2", "ov": "PRUEBA-SO-000001"},
    {"nombre": u"3 7/8 TRICONE TC PIN SEALED/BEA THROUGH HOLE - BOYLES BROS", "sku": "MCOR000900", "qty": "38", "ov": "PRUEBA-SO-001289"},
    {"nombre": u"ALFA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIETT KILO LIMA", "sku": "MCOR001081", "qty": "1", "ov": ""},
    {"nombre": u"PIN", "sku": "MCOR000001", "qty": "300", "ov": "PRUEBA-SO-001044-5-2"},
]


def labels(fields):
    return [{"profile": "clientes", "width_mm": 51, "height_mm": 19, "paper": "30330", "copies": 1, "fields": fields}]


def barcode_band_mm(pdf):
    """Franja (x minimo, x maximo) en mm de los rectangulos del codigo de barras."""
    import re
    import zlib
    xs = []
    for m in re.finditer(rb"stream\n(.*?)\nendstream", pdf, re.S):
        body = m.group(1)
        try:
            body = zlib.decompress(body)
        except Exception:
            pass
        for line in body.split(b"\n"):
            parts = line.split()
            if len(parts) == 6 and parts[4] == b"re" and parts[5] == b"f":
                x = float(parts[0])
                w = float(parts[2])
                xs.append((x * PT_MM, (x + w) * PT_MM))
    return min(a for a, b in xs), max(b for a, b in xs)


class Recorder(object):
    def __init__(self):
        self.calls = []

    def __call__(self, argv, timeout):
        self.calls.append(list(argv))
        if argv[0] == "lpstat":
            return 0, "printer DYMO_BODEGA_Twin_Turbo is idle. enabled", ""
        if argv[0] == "lpoptions":
            return 0, "", ""
        return 0, "request id is DYMO_BODEGA_Twin_Turbo-1 (1 file(s))", ""


def lp_calls(rec):
    out = []
    for c in rec.calls:
        if c and c[0] == "lp":
            out.append([x for x in c if not str(x).endswith(".pdf")])
    return out


class ClientesB761(unittest.TestCase):
    def test_pdf_identico_al_puente_viejo(self):
        for fields in CASES:
            labs = labels(fields)
            ref = old.render_pdf(labs)
            got, media, slot, title = bridge.render_job_pdf(labs)
            self.assertEqual(got, ref, fields["sku"])
            self.assertIn(b"/MediaBox [0 0 85.04 144.57]", got)
            self.assertEqual(media, "media=Custom.30x51mm")
            self.assertEqual(slot, "Right")
            self.assertEqual(title, "Minecore-clientes")

    def test_barcode_en_la_pieza_de_abajo(self):
        for fields in CASES:
            labs = labels(fields)
            lo_ref, hi_ref = barcode_band_mm(old.render_pdf(labs))
            lo, hi = barcode_band_mm(bridge.render_job_pdf(labs)[0])
            self.assertAlmostEqual(lo_ref, 1.30, places=2)
            self.assertAlmostEqual(hi_ref, 7.50, places=2)
            self.assertAlmostEqual(lo, lo_ref, places=2)
            self.assertAlmostEqual(hi, hi_ref, places=2)

    def test_opciones_lp_viejo_mas_inputslot_right(self):
        labs = labels(CASES[0])
        rec_old = Recorder()
        old.submit("DYMO_BODEGA", old.render_pdf(labs), rec_old)
        rec_new = Recorder()
        pdf, media, slot, title = bridge.render_job_pdf(labs)
        bridge.submit("DYMO_BODEGA_Twin_Turbo", pdf, rec_new, media, slot, title)
        o = lp_calls(rec_old)[0]
        n = lp_calls(rec_new)[0]
        # quitar solo el nombre de cola para comparar el resto
        o = [x for x in o if x != "DYMO_BODEGA"]
        n_wo_slot = [x for x in n if x != "DYMO_BODEGA_Twin_Turbo"]
        self.assertEqual(n_wo_slot, o[:o.index("-o") + 2] + ["-o", "InputSlot=Right"] + o[o.index("-o") + 2:])
        self.assertIn("media=Custom.30x51mm", n)
        self.assertNotIn("PageSize=w54h144.1", n)
        self.assertNotIn("fit-to-page", " ".join(n))

    def test_step_clientes_manda_custom_y_right(self):
        rec = Recorder()
        job = {"id": "j1", "labels": labels(CASES[0])}

        def transport(op, body):
            if op == "claim":
                return {"job": job, "attempt_id": "a1"}
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_BODEGA_Twin_Turbo", rec, {})
        self.assertTrue(out["submitted"])
        n = lp_calls(rec)[0]
        self.assertEqual(n, ["lp", "-d", "DYMO_BODEGA_Twin_Turbo", "-t", "Minecore-clientes",
                             "-o", "media=Custom.30x51mm", "-o", "InputSlot=Right"])

    def test_hoja_retenida_sin_lp(self):
        rec = Recorder()
        reports = []
        job = {"id": "h1", "labels": [{"profile": "hoja_destino", "width_mm": 102, "height_mm": 57,
                                       "twin_turbo_roll": "Left", "fields": {"nombre": "DESTINO DE PRUEBA"}}]}

        def transport(op, body):
            if op == "claim":
                return {"job": job, "attempt_id": "a1"}
            if op == "report":
                reports.append(body)
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_BODEGA_Twin_Turbo", rec, {})
        self.assertEqual(out["did"], "hoja_retenida")
        self.assertEqual(out["lp"], 0)
        self.assertEqual(lp_calls(rec), [])
        self.assertEqual(reports[0]["outcome"], "send_error")


if __name__ == "__main__":
    unittest.main()
