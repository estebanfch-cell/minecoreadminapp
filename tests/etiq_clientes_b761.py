# -*- coding: utf-8 -*-
"""b761/b767: Clientes Twin Turbo. PageSize Custom.85.04x144.57 + InputSlot=Right.
v4: el PDF ya no es identico al de la Wireless (giro 180, codigo en la franja angosta).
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
    def test_pdf_v4_mismo_tamano_no_identico_al_viejo(self):
        """b767: el PDF de Clientes ya no es identico al de la Wireless (giro 180 + franjas + IA)."""
        for fields in CASES:
            labs = labels(fields)
            ref = old.render_pdf(labs)
            got, media, slot, title = bridge.render_job_pdf(labs)
            self.assertNotEqual(got, ref, fields["sku"])
            self.assertIn(b"/MediaBox [0 0 85.04 144.57]", got)
            self.assertEqual(media, "PageSize=Custom.85.04x144.57")
            self.assertEqual(slot, "Right")
            self.assertEqual(title, "Minecore-clientes")

    def test_barcode_en_la_pieza_angosta(self):
        """Tras el giro 180, el codigo queda en la franja angosta (~20-30 mm)."""
        import pymupdf
        for fields in CASES:
            labs = labels(fields)
            lo_ref, hi_ref = barcode_band_mm(old.render_pdf(labs))
            self.assertAlmostEqual(lo_ref, 1.30, places=2)
            self.assertAlmostEqual(hi_ref, 7.50, places=2)
            page = pymupdf.open(stream=bridge.render_job_pdf(labs)[0], filetype="pdf")[0]
            xs = []
            for kind, r in page.get_bboxlog():
                if kind == "fill-path":
                    xs += [r[0] * PT_MM, r[2] * PT_MM]
            self.assertTrue(xs, fields["sku"])
            self.assertGreater(min(xs), 19.0, fields["sku"])
            self.assertLess(max(xs), 30.0, fields["sku"])
            self.assertLess(max(xs) - min(xs), 12.0)

    def test_opciones_lp_custom_en_puntos_mas_inputslot_right(self):
        # b762: mismo tamano fisico que el puente viejo (30x51 mm = 85.04x144.57 pt),
        # pedido en puntos porque el PPD declara el custom en puntos. Nunca w54h144.1.
        labs = labels(CASES[0])
        rec_new = Recorder()
        pdf, media, slot, title = bridge.render_job_pdf(labs)
        bridge.submit("DYMO_BODEGA_Twin_Turbo", pdf, rec_new, media, slot, title)
        n = lp_calls(rec_new)
        self.assertEqual(n, [["lp", "-d", "DYMO_BODEGA_Twin_Turbo", "-t", "Minecore-clientes",
                              "-o", "InputSlot=Right", "-o", "PageSize=Custom.85.04x144.57"]])
        self.assertAlmostEqual(85.04 * 25.4 / 72.0, 30.0, places=2)
        self.assertAlmostEqual(144.57 * 25.4 / 72.0, 51.0, places=2)
        self.assertNotIn("w54h144.1", " ".join(n[0]))
        self.assertNotIn("fit-to-page", " ".join(n[0]))

    def test_step_clientes_manda_custom_en_puntos_y_right(self):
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
                             "-o", "InputSlot=Right", "-o", "PageSize=Custom.85.04x144.57"])

    def test_fallback_solo_si_lp_falla_sin_id(self):
        class FailFirst(Recorder):
            def __call__(self, argv, timeout):
                self.calls.append(list(argv))
                if argv[0] == "lpstat":
                    return 0, "printer DYMO_BODEGA_Twin_Turbo is idle. enabled", ""
                lps = [c for c in self.calls if c[0] == "lp"]
                if len(lps) == 1:
                    return 1, "", "lp: Bad page-size value"
                return 0, "request id is DYMO_BODEGA_Twin_Turbo-7 (1 file(s))", ""
        rec = FailFirst()
        pdf, media, slot, title = bridge.render_job_pdf(labels(CASES[0]))
        res = bridge.submit("DYMO_BODEGA_Twin_Turbo", pdf, rec, media, slot, title)
        self.assertEqual(res["outcome"], "accepted")
        n = lp_calls(rec)
        self.assertEqual(len(n), 2)
        self.assertIn("PageSize=Custom.85.04x144.57", n[0])
        self.assertIn("media=Custom.85.04x144.57", n[1])
        self.assertIn("Bad page-size value", bridge.LAST_LP["text"])

    def test_sin_fallback_si_hay_id_o_ambiguo(self):
        class IdButError(Recorder):
            def __call__(self, argv, timeout):
                self.calls.append(list(argv))
                if argv[0] == "lp":
                    return 1, "request id is DYMO_BODEGA_Twin_Turbo-8 (1 file(s))", "warning"
                return 0, "printer DYMO_BODEGA_Twin_Turbo is idle. enabled", ""
        rec = IdButError()
        pdf, media, slot, title = bridge.render_job_pdf(labels(CASES[0]))
        res = bridge.submit("DYMO_BODEGA_Twin_Turbo", pdf, rec, media, slot, title)
        self.assertEqual(res["outcome"], "ambiguous")
        self.assertEqual(len(lp_calls(rec)), 1)

    def test_todos_fallan_reporta_send_error_y_diag_con_stderr(self):
        class AllFail(Recorder):
            def __call__(self, argv, timeout):
                self.calls.append(list(argv))
                if argv[0] == "lp":
                    return 1, "", "lp: Unsupported option"
                if argv[0] == "lpoptions":
                    return 0, "PageSize/Media Size: *w167h288 w54h144.1 Custom.WIDTHxHEIGHT", ""
                return 0, "printer DYMO_BODEGA_Twin_Turbo is idle. enabled", ""
        rec = AllFail()
        beats = []
        job = {"id": "j2", "labels": labels(CASES[0])}

        def transport(op, body):
            if op == "heartbeat":
                beats.append(body)
            if op == "claim":
                return {"job": job, "attempt_id": "a2"}
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_BODEGA_Twin_Turbo", rec, {})
        self.assertEqual(out["did"], "send_error")
        self.assertEqual(len(lp_calls(rec)), len(bridge.CLIENTES_SIZES))
        # siguiente vuelta: el heartbeat lleva el stderr de lp y las opciones de la cola
        bridge.step(transport, "DYMO_BODEGA_Twin_Turbo", rec, {"dry_run": True})
        diag = beats[-1]["cups_diag"]
        self.assertIn("Unsupported option", diag)
        self.assertIn("Custom.WIDTHxHEIGHT", diag)
        self.assertEqual(beats[-1]["bridge_version"], bridge.BRIDGE_VERSION)

    def test_default_run_permite_lpoptions(self):
        import inspect
        src = inspect.getsource(bridge.default_run)
        self.assertIn('"lpoptions"', src)

    def test_hoja_ya_no_retenida_va_a_lp_left(self):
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
        self.assertEqual(out["did"], "accepted")
        n = lp_calls(rec)
        self.assertEqual(n, [["lp", "-d", "DYMO_BODEGA_Twin_Turbo", "-t", "Minecore-hoja",
                              "-o", "InputSlot=Left", "-o", "PageSize=w167h288"]])


if __name__ == "__main__":
    unittest.main()
