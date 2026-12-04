# -*- coding: utf-8 -*-
"""Puente con CUPS simulado y datos de prueba. No imprime y no habla con Supabase."""
import ast
import io
import os
import stat
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "etiq"))
import bridge  # noqa: E402


LABEL = {
    "profile": "clientes",
    "width_mm": 51,
    "height_mm": 19,
    "paper": "30330",
    "copies": 1,
    "fields": {
        "nombre": "PRODUCTO DE PRUEBA",
        "sku": "PRUEBA-SKU",
        "qty": "3",
        "ov": "PRUEBA-SO-0001",
    },
}


class Cups(object):
    def __init__(self, mode):
        self.mode = mode
        self.calls = []

    def __call__(self, argv, timeout):
        self.calls.append(list(argv))
        if argv[0] == "lpstat":
            if self.mode == "offline":
                return 0, "printer DYMO_PRUEBA is idle. enabled since today\nprinter DYMO_PRUEBA disabled\n", ""
            if self.mode == "missing":
                return 1, "", "unknown printer"
            if self.mode == "paused":
                return 0, "printer DYMO_PRUEBA is idle. enabled since today paused\n", ""
            if self.mode == "stuck":
                return 0, "printer DYMO_PRUEBA is idle. enabled since today\n\tUnable to connect to printer; connecting-to-device\n", ""
            return 0, "printer DYMO_PRUEBA is idle. enabled since today\n", ""
        if self.mode == "timeout":
            raise subprocess.TimeoutExpired(argv, timeout)
        if self.mode == "error":
            return 1, "", "printer not ready"
        if self.mode == "muddy":
            return 0, "ok without id", ""
        if self.mode == "both":
            return 1, "request id is DYMO_PRUEBA-9 (1 file(s))\n", "error after accept"
        return 0, "request id is DYMO_PRUEBA-7 (1 file(s))\n", ""


def job(extra=None):
    base = {"id": "job-prueba", "labels": [dict(LABEL)]}
    if extra:
        base.update(extra)
    return base


class BridgeTest(unittest.TestCase):
    def test_compat_honest(self):
        self.assertFalse(bridge.COMPAT["validated_on_target"])
        self.assertIn("10.15", bridge.COMPAT["os_target"])
        with open(bridge.__file__, encoding="utf-8") as handle:
            src = handle.read()
        tree = ast.parse(src)
        banned = tuple(getattr(ast, name) for name in ("Match", "NamedExpr", "JoinedStr", "AsyncFunctionDef") if hasattr(ast, name))
        for node in ast.walk(tree):
            self.assertFalse(isinstance(node, banned), type(node).__name__)
        self.assertNotIn("shell=True", src)
        self.assertNotIn("service_role", src)
        self.assertNotIn(".listen(", src)
        self.assertNotIn("HTTPServer", src)

    def test_config_refuses_loose_file_and_bad_host(self):
        fd, path = tempfile.mkstemp()
        os.write(fd, b"BRIDGE_TOKEN=prueba-token-123456\nCUPS_QUEUE=DYMO_PRUEBA\nAPI_BASE=https://evil.example/x\n")
        os.close(fd)
        os.chmod(path, 0o644)
        with self.assertRaises(ValueError):
            bridge.load_config(path)
        os.chmod(path, 0o600)
        with self.assertRaises(ValueError):
            bridge.load_config(path)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("BRIDGE_TOKEN=\nCUPS_QUEUE=DYMO_PRUEBA\n")
        with self.assertRaises(ValueError):
            bridge.load_config(path)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("BRIDGE_TOKEN=prueba-token-123456\nCUPS_QUEUE=\n")
        with self.assertRaises(ValueError):
            bridge.load_config(path)
        os.remove(path)
        with self.assertRaises(ValueError):
            bridge.resolve_base("http://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/ventas-api")
        with self.assertRaises(ValueError):
            bridge.resolve_base("https://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/portal-api")
        ok = bridge.resolve_base("https://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/ventas-api")
        self.assertEqual(ok, "https://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/ventas-api")

    def test_pdf_size_and_fields(self):
        raw = bridge.render_pdf([LABEL])
        self.assertTrue(raw.startswith(b"%PDF-1.4"))
        text = raw.decode("latin-1", "replace")
        self.assertIn("PRODUCTO", text)
        self.assertIn("DE PRUEBA", text)
        self.assertIn("PRUEBA-SKU", text)
        width = round(51.0 / 25.4 * 72.0, 2)
        height = round(19.0 / 25.4 * 72.0, 2)
        self.assertIn("85.04 144.57", text)

    def test_rejects_bodega_shell_and_url(self):
        cups = Cups("ok")
        seen = []

        def transport(op, body):
            seen.append((op, body))
            if op == "claim":
                bad = job({"profile_override": True, "url": "https://evil.example", "shell": "lp -d x"})
                return {"job": bad, "attempt_id": "att-1", "etiq": 1, "physically_printed": False}
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_PRUEBA", cups)
        self.assertEqual(out["lp"], 0)
        self.assertEqual(out["did"], "rejected")
        self.assertFalse(any(c[0] == "lp" for c in cups.calls))
        self.assertEqual(seen[-1][1]["outcome"], "send_error")

    def test_malicious_name_stays_inside_pdf(self):
        nasty = dict(LABEL)
        nasty["fields"] = dict(LABEL["fields"])
        nasty["fields"]["nombre"] = "$(reboot); rm -rf /"
        cups = Cups("ok")

        def transport(op, body):
            if op == "claim":
                return {"job": {"id": "job-prueba", "labels": [nasty]}, "attempt_id": "att-2"}
            return {"etiq": 1, "physically_printed": False, "ok": True}

        out = bridge.step(transport, "DYMO_PRUEBA", cups)
        self.assertEqual(out["lp"], 1)
        self.assertEqual(out["physically_printed"], False)
        lp = [c for c in cups.calls if c[0] == "lp"]
        self.assertEqual(len(lp), 1)
        self.assertEqual(lp[0][0], "lp")
        self.assertNotIn("reboot", " ".join(lp[0]))
        self.assertTrue(lp[0][2] == "DYMO_PRUEBA")

    def test_paused_or_unreachable_does_not_submit(self):
        for mode in ("paused", "stuck"):
            cups = Cups(mode)
            ops = []

            def transport(op, body):
                ops.append(op)
                if op == "claim":
                    return {"job": job(), "attempt_id": "att"}
                return {"etiq": 1, "physically_printed": False}

            out = bridge.step(transport, "DYMO_PRUEBA", cups)
            self.assertEqual(out["did"], "printer_offline", mode)
            self.assertEqual(out["lp"], 0, mode)
            self.assertEqual(ops, ["heartbeat"], mode)
            self.assertFalse(any(c[0] == "lp" for c in cups.calls), mode)

    def test_layout_bands_for_real_names(self):
        page_w = round(51.0 / 25.4 * 72.0, 2)
        page_h = round(19.0 / 25.4 * 72.0, 2)
        self.assertGreater(page_w, page_h)
        names = [
            ("BO WIRELINE DRILL - BOYLES BROS", "MCOR000836", "38", "PRUEBA-SO-001289"),
            ("BO WIRELINE DRILL - BOYLES BROS", "MCOR000836", "38", ""),
            ("HO KH CORE LIFTER SLOTTED - BOYLES BROS", "MCOR001081", "3", "PRUEBA-SO-001289"),
            ("3 7/8 TRICONE TC PIN SEALED/BEA THROUGH HOLE - BOYLES BROS", "MCOR000900", "1", "PRUEBA-SO-001289"),
            ("HO KH STOP RING - BOYLES BROS", "MCOR000520", "3", ""),
            ("PIN", "MCOR000001", "1", ""),
            ("ALFA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIETT KILO LIMA MIKE NOVEMBER", "MCOR000900", "8", "PRUEBA-SO-001044-5-2"),
            ("SUPERCALIFRAGILISTICEXPIALIDOCIOUS PIEZA", "MCOR001081", "1", ""),
        ]
        labs = []
        for nombre, sku, qty, ov in names:
            fields = {"nombre": nombre, "sku": sku, "qty": qty, "ov": ov}
            lay = bridge.layout_label(fields, page_w, page_h)
            self.assertTrue(lay["lines"])
            blob = " ".join(lay["lines"])
            self.assertNotIn("...", blob)
            for word in nombre.split():
                self.assertIn(word, blob)
            # v5: names are (L, top, w, cap, line) in reading mm/pt; barcode in the narrow band.
            cut = bridge._mm(bridge.CLIENTES_CUT_T_MM)
            name_bottom = max(box[1] + box[3] for box in lay["names"])
            self.assertLessEqual(name_bottom, cut - 1.0)
            self.assertGreaterEqual(lay["bar_top"], cut + 1.0)
            self.assertGreater(lay["ids_top"], lay["names"][-1][1])
            print_l0 = bridge._mm(bridge.CLIENTES_PRINT_L0_MM)
            print_l1 = bridge._mm(bridge.CLIENTES_PRINT_L1_MM)
            for x, y, w, h, line in lay["names"]:
                self.assertGreaterEqual(x, print_l0 - 0.3, line)
                self.assertLessEqual(x + w, print_l1 + 0.3, line)
            row_right = lay["x0"] + lay["sw"] + lay["gap"] + lay["qw"]
            if ov:
                row_right += lay["sep"] + lay["ow"]
            self.assertLessEqual(row_right, print_l1 + 0.3)
            self.assertGreaterEqual(lay["x0"], print_l0 - 0.3)
            labs.append({"profile": "clientes", "width_mm": 51, "height_mm": 19, "paper": "30330", "copies": 1, "fields": fields})
        raw = bridge.render_pdf(labs)
        self.assertIn(b"/MediaBox [0 0 85.04 144.57]", raw)
        self.assertIn(b"Custom.30x51mm", open(bridge.__file__, encoding="utf-8").read().encode("utf-8"))
        self.assertIn(b"0 -1 1 0", raw)
        self.assertNotIn(b"fit-to-page", open(bridge.__file__, encoding="utf-8").read().encode("utf-8"))
        self.assertIn(b"/Encoding /WinAnsiEncoding", raw)
        self.assertIn("MCOR001081".encode("latin-1"), raw)
        self.assertIn(b"\xd7", raw)
        with open(bridge.__file__, encoding="utf-8") as handle:
            src = handle.read()
        self.assertIn("time.sleep(3)", src)
        self.assertNotIn("time.sleep(20)", src)

    def test_offline_does_not_submit(self):
        cups = Cups("offline")
        ops = []

        def transport(op, body):
            ops.append(op)
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_PRUEBA", cups)
        self.assertEqual(out["did"], "printer_offline")
        self.assertEqual(ops, ["heartbeat"])
        self.assertFalse(any(c[0] == "lp" for c in cups.calls))

    def test_timeout_is_ambiguous_and_not_repeated(self):
        cups = Cups("timeout")
        reports = []

        def transport(op, body):
            if op == "report":
                reports.append(body)
            if op == "claim":
                return {"job": job(), "attempt_id": "att-3"}
            return {"etiq": 1, "physically_printed": False}

        out = bridge.step(transport, "DYMO_PRUEBA", cups)
        self.assertEqual(out["did"], "ambiguous")
        self.assertEqual(reports[0]["outcome"], "ambiguous")
        self.assertEqual(len([c for c in cups.calls if c[0] == "lp"]), 1)
        bridge.step(lambda op, body: {"job": None, "etiq": 1, "physically_printed": False} if op == "claim" else {"etiq": 1, "physically_printed": False}, "DYMO_PRUEBA", Cups("ok"))

    def test_clear_error_and_muddy_accept(self):
        def once(mode):
            cups = Cups(mode)
            got = {}

            def transport(op, body):
                if op == "report":
                    got.update(body)
                if op == "claim":
                    return {"job": job(), "attempt_id": "att"}
                return {"etiq": 1, "physically_printed": False}

            bridge.step(transport, "DYMO_PRUEBA", cups)
            return got, cups

        err, cups = once("error")
        self.assertEqual(err["outcome"], "send_error")
        # b762: Clientes prueba las formas del custom 30x51 (en puntos) solo si lp falla sin id.
        self.assertEqual(len([c for c in cups.calls if c[0] == "lp"]), len(bridge.CLIENTES_SIZES))
        muddy, _ = once("muddy")
        self.assertEqual(muddy["outcome"], "ambiguous")
        both, _ = once("both")
        self.assertEqual(both["outcome"], "ambiguous")
        self.assertEqual(both["cups_job_id"], "DYMO_PRUEBA-9")

    def test_size_guard(self):
        wide = dict(LABEL)
        wide["width_mm"] = 102
        wide["height_mm"] = 57
        wide["profile"] = "bodega"
        self.assertFalse(bridge.job_ok({"id": "x", "labels": [wide]}))
        self.assertTrue(bridge.job_ok(job()))

    def test_main_takes_no_argv_secrets(self):
        with self.assertRaises(SystemExit):
            bridge.main(["bridge.py", "--token", "sekreto"])

    def test_tls_stays_on_and_same_size(self):
        with open(bridge.__file__, encoding="utf-8") as handle:
            src = handle.read()
        self.assertNotIn("CERT_NONE", src)
        self.assertNotIn("check_hostname = False", src)
        ctx = bridge.https_context()
        self.assertEqual(ctx.verify_mode, __import__("ssl").CERT_REQUIRED)
        self.assertTrue(ctx.check_hostname)
        rows, pt, sw, qw, ow = bridge.place_ids("PRUEBA000261", "\u00d73", "PRUEBA-SO-001285-2")
        self.assertEqual(rows, 1)
        long_rows, long_pt, sw2, qw2, ow2 = bridge.place_ids("PRUEBA000261", "\u00d712", "PRUEBA-SO-001044-5-2")
        self.assertEqual(long_rows, 1)
        self.assertLess(long_pt, pt)
        gap = 1.15 / 25.4 * 72.0
        sep = 2.4 / 25.4 * 72.0
        maxw = (51.0 - 3.0) / 25.4 * 72.0
        self.assertLessEqual(sw2 + gap + qw2 + sep + ow2, maxw + 0.5)

    def test_vincular_keeps_token_out_of_stdout(self):
        token = "prueba-token-123456"
        home = tempfile.mkdtemp()
        conf = os.path.join(home, "bridge.conf")
        spec = os.path.join(home, "code.json")
        with open(spec, "w", encoding="utf-8") as handle:
            handle.write('{"code":"AB23CD45EF67","queue":"DYMO_PRUEBA"}\n')
        os.chmod(spec, 0o600)
        seen = {}

        class Res(object):
            def read(self):
                return ('{"ok":true,"token":"%s","physically_printed":false,"etiq":1}' % token).encode("utf-8")

            def close(self):
                return None

        def opener(req):
            seen["url"] = req.full_url
            seen["body"] = req.data
            return Res()

        old = sys.stdout
        buf = io.StringIO()
        sys.stdout = buf
        try:
            bridge.vincular(spec, conf_path=conf, opener=opener)
        finally:
            out = buf.getvalue()
            sys.stdout = old
        self.assertNotIn(token, out)
        self.assertNotIn("AB23CD45EF67", out)
        self.assertFalse(os.path.exists(spec))
        self.assertIn("ventas-api", seen["url"])
        self.assertNotIn(token.encode("utf-8"), seen["body"])
        with open(conf, encoding="utf-8") as handle:
            body = handle.read()
        self.assertIn(token, body)
        self.assertEqual(stat.S_IMODE(os.stat(conf).st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
