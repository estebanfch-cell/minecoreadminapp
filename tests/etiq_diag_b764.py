# -*- coding: utf-8 -*-
"""b764: diagnóstico remoto SOLO LECTURA del puente Twin Turbo (iMac Catalina, Python 2.7).
CUPS simulado; no imprime y no habla con Supabase."""
from __future__ import print_function

import ast
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "etiq"))
import bridge  # noqa: E402

Q = "DYMO_BODEGA_Twin_Turbo"


class FakeCups(object):
    def __init__(self, lp_mode="ok"):
        self.calls = []
        self.lp_mode = lp_mode

    def __call__(self, argv, timeout):
        self.calls.append(list(argv))
        if argv[0] == "lpoptions":
            return 0, "PageSize/Media Size: w167h288 Custom.WIDTHxHEIGHT\nInputSlot/Media Source: *Auto Left Right\n", ""
        if argv[0] == "lpstat":
            if "-W" in argv:
                return 0, "%s-90 EFCH 1024 Fri Dec 4 11:29:05 2026\n%s-93 EFCH 2048 Fri Dec 4 11:45:16 2026\n" % (Q, Q), ""
            if argv[:2] == ["lpstat", "-t"]:
                return 0, ("scheduler is running\nsystem default destination: %s\ndevice for %s: usb://DYMO/LabelWriter\n"
                           "device for OTRA: usb://x\n%s accepting requests since ...\nprinter %s is idle. enabled since ...\n"
                           "printer OTRA is idle.\n") % (Q, Q, Q, Q), ""
            return 0, "printer %s is idle. enabled since ...\n" % Q, ""
        if argv[0] == "lp":
            if self.lp_mode == "error":
                return 1, "", "lp: Unsupported document-format\n"
            return 0, "request id is %s-99 (1 file(s))\n" % Q, ""
        raise AssertionError("comando inesperado")


class DiagTest(unittest.TestCase):
    def test_heartbeat_lleva_diagnostico_solo_lectura(self):
        cups = FakeCups()
        sent = []
        bridge.step(lambda op, body: sent.append((op, body)) or {}, Q, cups, {"dry_run": True})
        beat = [b for op, b in sent if op == "heartbeat"][0]
        d = beat["cups_diag"]
        for marca in ("[puente] " + bridge.BRIDGE_VERSION, "[macos]", "[lpstat -p -d -o]", "[lpstat -t resumido]",
                      "[cola " + Q + "]", "[completados " + Q + "]", "[lpoptions -l]", "Custom.WIDTHxHEIGHT"):
            self.assertIn(marca, d)
        self.assertIn(Q + "-93", d)
        self.assertNotIn("device for OTRA", d)
        cmds = set(tuple(c[:1]) for c in cups.calls)
        self.assertTrue(cmds <= {("lpstat",), ("lpoptions",)}, cmds)
        self.assertFalse([c for c in cups.calls if c[0] == "lp"])

    def test_solo_comandos_fijos_permitidos(self):
        for bad in (["sh", "-c", "id"], ["bash"], ["sw_vers"], ["cat", "/etc/passwd"]):
            with self.assertRaises(ValueError):
                bridge.default_run(bad, 5)

    def test_report_lleva_salida_de_lp_por_trabajo(self):
        cups = FakeCups(lp_mode="error")
        sent = []
        job = {"id": "555e753f-0000-0000-0000-000000000000", "labels": [{
            "profile": "clientes", "width_mm": 51, "height_mm": 19, "paper": "30330", "copies": 1,
            "fields": {"nombre": "PRODUCTO DE PRUEBA", "sku": "PRUEBA-SKU", "qty": "1", "ov": "PRUEBA-SO-0001"}}]}

        def transport(op, body):
            sent.append((op, body))
            if op == "claim":
                return {"job": job, "attempt_id": "a1"}
            return {}
        bridge.step(transport, Q, cups, {})
        rep = [b for op, b in sent if op == "report"]
        self.assertTrue(rep)
        self.assertEqual(rep[0]["outcome"], "send_error")
        self.assertIn("exit 1", rep[0]["lp_detail"])
        self.assertIn("Unsupported document-format", rep[0]["lp_detail"])
        self.assertIn("555e753f", rep[0]["lp_detail"])

    def test_sintaxis_python27(self):
        path = os.path.join(os.path.dirname(__file__), "..", "etiq", "bridge.py")
        src = open(path).read()
        ast.parse(src)
        for bad in ("yield from", "async def", "await "):
            self.assertNotIn(bad, src)


if __name__ == "__main__":
    unittest.main()
