#!/usr/bin/env python3
"""b777 MD-56 (t2321u EFCH): ninguna ruta de PDF de OV puede salir del formato de la cotización.

Causa raíz que guarda: la OV facturada se generaba con la rama kind='invoice' de MCInflowDoc
(réplica letter de inFlow, título «Factura», columna «Discount», sin tachado/neto) desde
Print ▸ Factura, el correo de OV facturada (o.is_invoiced?'invoice':'so') y la impresora remota.
Falla si:
  - MCInflowDoc deja de convertir 'invoice' en 'so' ANTES de decidir A4/ramas;
  - alguien vuelve a pedir el PDF de una OV con kind 'invoice' (imprimir/pdfDe/MCInflowDoc);
  - imprimir() deja de normalizar 'invoice' a 'so';
  - el servidor (recibido_pdf.ts) genera OV con otro kind que no sea 'so';
  - el switch ~ov.e.pdf_completo deja de estar apagado por defecto o sin registrar.
  python3 tests/ov_pdf_rutas_b777.py
"""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parents[1]
html = (root / 'index.html').read_text(encoding='utf-8')
srv = (root / 'tests/edge/ventas-api/recibido_pdf.ts').read_text(encoding='utf-8')
bad = []
def need(cond, msg):
    if not cond: bad.append(msg)

# 1) generador: alias antes de A4
i = html.find('function MCInflowDoc(kind, d, opt){')
need(i > 0, 'falta MCInflowDoc')
head = html[i:i + 1200]
a = head.find("if(kind==='invoice')kind='so';")
b = head.find('var A4=')
need(a > 0 and b > a, "MCInflowDoc debe convertir 'invoice' en 'so' antes de var A4 (rama de la cotización)")

# 2) ninguna llamada pide 'invoice' para una OV
for pat, msg in [
    (r"is_invoiced\s*\?\s*'invoice'", "el correo/descarga de OV facturada vuelve a pedir kind 'invoice'"),
    (r"MCInflowDoc\(\s*'invoice'", "MCInflowDoc('invoice', …) directo"),
    (r"imprimir\(\s*'invoice'", "imprimir('invoice') directo"),
    (r"pdfDe\([^)]*'invoice'", "pdfDe(…,'invoice')"),
]:
    m = re.search(pat, html)
    need(not m, msg + (' en: ' + html[max(0, m.start() - 60):m.end() + 40] if m else ''))

# 3) imprimir normaliza
j = html.find('function imprimir(kind,id,num){')
need(j > 0, 'falta imprimir()')
body = html[j:j + 6000]
need("if(kind==='invoice')kind='so';" in body, "imprimir() debe normalizar 'invoice' → 'so'")
need(body.find("if(kind==='invoice')kind='so';") < body.find('MCInflowDoc(kind,r.doc,extra)'), 'la normalización debe ir antes de generar')

# 4) servidor: OV/Recibido siempre con 'so'
for fn in ('pdfOV', 'pdfRecibido'):
    k = srv.find('export async function ' + fn)
    need(k > 0, 'falta ' + fn + ' en recibido_pdf.ts')
    e = srv.find('export ', k + 10)
    seg = srv[k:e if e > k else k + 1500]
    kinds = re.findall(r"MCInflowDoc\(\s*['\"]([a-z_]+)['\"]", seg)
    need(kinds and all(x == 'so' for x in kinds), fn + " debe usar MCInflowDoc('so', …) (encontrado %r)" % kinds)

# 5) switch PDF completo: registrado, por token, apagado por defecto
need("function mcOvCompletaOn()" in html and "indexOf('~ov.e.pdf_completo=1')>=0" in html, 'mcOvCompletaOn debe leer el token ~ov.e.pdf_completo=1')
need("Ac('ov.e.pdf_completo'" in html, 'switch no registrado en Usuarios')
need("&&x[1]!=='ov.e.pdf_completo'" in html, 'el switch no debe encenderse por defecto')
need("base.push('~ov.e.pdf_completo=1')" in html, 'admin: el switch debe guardarse como token')
need('mcOvCompletaOn()?docsLista():null' in body, 'imprimir() debe consultar el switch antes de armar el PDF completo')

if bad:
    print('FAIL ov_pdf_rutas_b777:'); [print('  -', x) for x in bad]; sys.exit(1)
print('OK ov_pdf_rutas_b777: toda OV pasa por la rama so de MCInflowDoc (portal y servidor); switch PDF completo apagado por defecto')
