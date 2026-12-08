# -*- coding: utf-8 -*-
"""b770: ticket de bodega = pagina de MCLbl.bodega (PDF/PNG 102x57) en el puente cups-tt-770.
- Hoja de destino y Clientes: PDF identico byte a byte al puente cups-tt-769.
- El puente no redibuja el ticket: incrusta la pagina, la gira y la escala al ImageableArea (HOJA_ROT).
- job_ok exige PDF o PNG, una pagina, 102x57, y sku; rechaza URL y tamanos distintos."""
from __future__ import print_function
import base64, importlib.util, os, struct, sys, unittest, zlib
import pymupdf

HERE = os.path.dirname(os.path.abspath(__file__))
ETIQ = os.path.join(HERE, "..", "etiq")
FIX_JS = os.path.join(HERE, "ticket_bodega_jspdf.pdf")


def mini_pdf():
    """PDF minimo 102x57 mm, una pagina, texto de control."""
    w = 102 * 72 / 25.4
    h = 57 * 72 / 25.4
    content = b"BT /F1 12 Tf 40 80 Td (MCLbl fixture HELLO) Tj ET"
    body = b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream"
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.5f %.5f] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>" % (w, h),
        body,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = [b"%PDF-1.4\n"]
    offsets = []
    pos = len(out[0])
    recs = []
    for i, o in enumerate(objs, 1):
        rec = b"%d 0 obj\n" % i + o + b"\nendobj\n"
        recs.append(rec)
        offsets.append(pos)
        pos += len(rec)
        out.append(rec)
    out.append(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for off in offsets:
        out.append(b"%010d 00000 n \n" % off)
    out.append(b"trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, pos))
    return b"".join(out)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


B770 = load("bridge_770", os.path.join(ETIQ, "bridge.py"))
B769 = load("bridge_769", os.path.join(ETIQ, "bridge-cups-tt-769.py"))

HOJA = [{"profile": "hoja_destino", "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left",
         "fields": {"nombre": "FERRETERIA EL TORNILLO", "ov": "PRUEBA-SO-000001"}}]
CLI = [{"profile": "clientes", "width_mm": 51, "height_mm": 19,
        "fields": {"nombre": "FILTRO DE ACEITE", "sku": "PRUEBA000001", "qty": "2", "ov": "PRUEBA-SO-000001"}}]


def b64(data):
    return base64.b64encode(data).decode()


def ticket(data=None, kind="pdf", **kw):
    if data is None:
        data = mini_pdf()
    lab = {"profile": "ticket_bodega", "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left", "copies": 1,
           "fields": {"sku": "PRUEBA000049"}, "page_kind": kind,
           "page_b64": b64(data)}
    lab.update(kw)
    return [lab]


def png(w, h, rgb):
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    raw = b"".join(b"\x00" + rgb[y * w * 3:(y + 1) * w * 3] for y in range(h))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


class TicketBodega(unittest.TestCase):
    def test_version(self):
        self.assertEqual(B770.BRIDGE_VERSION, "cups-tt-776")
        self.assertEqual(B769.BRIDGE_VERSION, "cups-tt-769")
        self.assertFalse(hasattr(B770, "draw_ticket_bodega"))
        self.assertFalse(hasattr(B770, "TICKET_LOGO_PNG"))

    def test_hoja_y_clientes_identicos_a_769(self):
        for rot in ("ccw", "cw"):
            a = B769.render_job_pdf(HOJA, hoja_rot=rot)
            b = B770.render_job_pdf(HOJA, hoja_rot=rot)
            self.assertEqual(a[0], b[0], "hoja %s" % rot)
            self.assertEqual(a[1:], b[1:])
        # b776 cambio Clientes a proposito (ver tests/etiq_clientes_b776.py); la pagina y la ranura siguen igual
        for cr in (0, 90, 180, 270):
            a = B769.render_job_pdf(CLI, clientes_rot=cr)
            b = B770.render_job_pdf(CLI, clientes_rot=cr)
            self.assertEqual(a[1:], b[1:])

    def test_ticket_pagina_y_rollo(self):
        labs = ticket()
        self.assertTrue(B770.job_ok({"labels": labs}))
        pdf, page, slot, title = B770.render_job_pdf(labs)
        self.assertEqual(page, "PageSize=w167h288")
        self.assertEqual(slot, "Left")
        self.assertEqual(title, "Minecore-ticket-bodega")
        d = pymupdf.open(stream=pdf, filetype="pdf")
        self.assertEqual(len(d), 1)
        r = d[0].rect
        self.assertAlmostEqual(r.width, 167.0, delta=1.0)
        self.assertAlmostEqual(r.height, 288.0, delta=1.0)
        self.assertIn("MCLbl fixture HELLO", d[0].get_text())

    def test_jspdf_textos_se_conservan(self):
        with open(FIX_JS, "rb") as fh:
            data = fh.read()
        pdf = B770.render_job_pdf(ticket(data))[0]
        t = pymupdf.open(stream=pdf, filetype="pdf")[0].get_text()
        for s in ("GASKET VALVE COVER 435 - GLOINSER", "PRUEBA000049", "0426060007504", "BOMBAS DE AGUA", "1-279-675"):
            self.assertIn(s, t)

    def test_misma_matriz_que_la_hoja(self):
        self.assertEqual(B770.cups_rotation_cm("ccw"), B769.cups_rotation_cm("ccw"))
        self.assertEqual(B770.cups_rotation_cm("cw"), B769.cups_rotation_cm("cw"))

    def test_png(self):
        w, h = 1020, 570
        img = png(w, h, b"\xff\xff\xff" * (w * h))
        labs = ticket(img, kind="png")
        self.assertTrue(B770.job_ok({"labels": labs}))
        pdf = B770.render_job_pdf(labs)[0]
        d = pymupdf.open(stream=pdf, filetype="pdf")
        self.assertAlmostEqual(d[0].rect.width, 167.0, delta=1.0)
        self.assertTrue(d[0].get_images())

    def test_rechazos(self):
        labs = ticket()
        labs[0]["width_mm"] = 51
        self.assertFalse(B770.job_ok({"labels": labs}))
        labs = ticket()
        labs[0]["fields"] = {"sku": ""}
        self.assertFalse(B770.job_ok({"labels": labs}))
        labs = ticket()
        del labs[0]["page_b64"]
        labs[0].pop("page_kind", None)
        self.assertFalse(B770.job_ok({"labels": labs}))
        labs = ticket()
        labs[0]["url"] = "https://example.com/x.pdf"
        self.assertFalse(B770.job_ok({"labels": labs}))
        labs = ticket(b"not-a-pdf")
        self.assertFalse(B770.job_ok({"labels": labs}))


if __name__ == "__main__":
    unittest.main()
