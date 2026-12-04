# -*- coding: utf-8 -*-
"""b764: toda op que portal-api reenvía a ventas-api (listas PERM_FULL: etiq, hojaDest, ...)
debe estar aceptada por ventas-api. Evita «Operación no válida» como la de etiq_cuenta (b732→b763).
Usa copias del código vivo en tests/edge/ (portal-api v181+etiq_cuenta, ventas-api v475+etiq_cuenta)."""
from __future__ import print_function

import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PORTAL = os.path.join(HERE, "edge", "portal-api")
VENTAS = os.path.join(HERE, "edge", "ventas-api")


def portal_lists():
    with open(os.path.join(PORTAL, "index.ts")) as fh:
        s = fh.read()
    i = s.index("const PERM_FULL = {")
    j = s.index("\n};", i)
    blk = s[i:j]
    lists = {}
    for m in re.finditer(r"^\s{2}(\w+):\s*\[(.*?)^\s{2}\]", blk, re.S | re.M):
        lists[m.group(1)] = re.findall(r'"([^"]+)"', m.group(2))
    return lists


def ventas_src():
    out = []
    for f in sorted(os.listdir(VENTAS)):
        if f.endswith(".ts"):
            out.append(open(os.path.join(VENTAS, f)).read())
    return "\n".join(out)


def ventas_accepts(op, src):
    """Aceptada = ventas-api compara op === "x" / case "x", o la tiene en una lista includes([...])."""
    e = re.escape(op)
    return bool(re.search(r'op === "%s"' % e, src) or re.search(r'case "%s":' % e, src)
                or re.search(r'"%s"' % e, src))


class OpsTest(unittest.TestCase):
    def test_listas_encontradas(self):
        L = portal_lists()
        self.assertIn("etiq", L)
        self.assertIn("hojaDest", L)
        self.assertIn("etiq_cuenta", L["etiq"])

    def test_ops_reenviadas_aceptadas_por_ventas(self):
        L = portal_lists()
        src = ventas_src()
        ops = set()
        for v in L.values():
            ops.update(v)
        faltan = sorted(op for op in ops if not ventas_accepts(op, src))
        self.assertEqual(faltan, [], "ops que portal-api reenvía y ventas-api no acepta: %s" % faltan)

    def test_etiq_explicitas(self):
        src = ventas_src()
        etiq = open(os.path.join(VENTAS, "etiq.ts")).read()
        for op in ("etiq_enqueue", "etiq_status", "etiq_retry", "etiq_reprint", "etiq_pair_begin", "etiq_revoke", "etiq_cuenta"):
            self.assertTrue(('op === "%s"' % op) in etiq or ('op === "%s"' % op) in src
                            or re.search(r'op === "etiq_enqueue" \|\| op === "etiq_retry" \|\| op === "etiq_reprint"', etiq) and op in ("etiq_retry", "etiq_reprint"),
                            op)
        self.assertIn('startsWith("etiq_")', src)
        idx = open(os.path.join(VENTAS, "index.ts")).read()
        for op in ("hoja_destino", "hoja_destino_enqueue", "hoja_destino_status", "hoja_destino_receptores_upsert"):
            self.assertIn('op === "%s"' % op, idx, op)


if __name__ == "__main__":
    unittest.main()
