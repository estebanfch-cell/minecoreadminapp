#!/usr/bin/env python3
"""b778 MD-57 (t2322u EFCH): mapa documento → generador canónico. Falla si una ruta de PDF usa otro generador.

  python3 tests/pdf_rutas_mapa_b778.py

MAPA (documento → generador canónico → rutas):
  Cotización / sin precio / sin categoría → MCInflowDoc('sq','sq_noprice','sq_nocat')  (imprimir, pdfDe, correo, WhatsApp, MCPlanillaCot, MCoffPdf, impresora remota)
  Orden de venta (con o sin factura)       → MCInflowDoc('so') (+ descCols); 'invoice' se convierte en 'so' (b777)
  OV completa (switch ~ov.e.pdf_completo)  → MCInflowDoc('so') + Recibido + FAC + RET (pdf-lib, mcOvCompletaPdf)
  Recibido / acta de entrega               → servidor pdfRecibido (= MCInflowDoc 'so' + recibido)
  OV a Conta (Enviar a facturar)           → portal MCInflowDoc('so') ; servidor pdfOV (= 'so')
  OC                                       → MCInflowDoc('po')
  Pick list / Lista de preparación         → MCInflowDoc('pick') (Ventas, Dashboard, lista inFlow, MCDocs, impresora remota)
  Box content / packing / box label        → MCInflowDoc('boxcontent'|'packing'|'boxlabel')
  Acta de transferencia / hoja de conteo   → MCInflowDoc('acta') ; servidor pdfActa
  Pendientes / en tránsito                 → MCInflowDoc('pend')
  Orden de manufactura                     → MCInflowDoc('mo')
  Recibo (resumen sin precios)             → MCInflowDoc('receipt')  [réplica inFlow letter; pendiente de decisión de EFCH]
  Acta de preparación / recepción borrador → MCPickListPdf (único generador de esos dos documentos)
  Etiquetas Clientes / bodega / ticket / hoja destino / DYMO → etiq/*.js, MCDymo (cada una con su generador)
  Estado de cuenta → MCEcPdf · Acta reconocimiento deuda → MCActaPdf · Propuesta → MCPropPdf · Historial pagos → MCPagH
  Recibo de pago → Ventas.recibo · Costeo → costeo pdf() · Consignación/alquiler → MCoffPdf · Caja chica/rutas → caja.js
"""
import re, sys, pathlib, difflib
root = pathlib.Path(__file__).resolve().parents[1]
html = (root / 'index.html').read_text(encoding='utf-8')
srv = (root / 'tests/edge/ventas-api/recibido_pdf.ts').read_text(encoding='utf-8')
bad = []
def need(c, m):
    if not c: bad.append(m)

# 1) kinds literales que llama el portal a MCInflowDoc
OK_KINDS = {'so', 'pick', 'boxcontent', 'acta', 'pend', 'po', 'mo'}
lit = set(re.findall(r"MCInflowDoc\(\s*'([a-z_]+)'", html))
need(lit <= OK_KINDS, 'MCInflowDoc llamado con un tipo fuera del mapa: %s' % sorted(lit - OK_KINDS))
# llamadas con kind variable: solo en las rutas conocidas (imprimir, pdfDe, docsLista, MCPlanillaCot, MCoffPdf, MCA4 → imprimir)
nvar = len(re.findall(r"MCInflowDoc\(\s*(?:kind|x\.kind|o\.is_quote\?'sq':'so')\s*,", html))
need(nvar == 7, 'llamadas a MCInflowDoc con kind variable: esperado 7, hay %d (si agregas una ruta, regístrala en el mapa)' % nvar)

# 2) la copia legacy de pick list ya no existe como ruta de descarga
for pat in ['viejo(', 'pickListOld', 'boxContentOld']:
    need(pat not in html, "ruta legacy de lista de preparación reapareció: " + pat)
need('MCPickListPdf(mcPickCfg(' not in html, 'MCPickListPdf(mcPickCfg(...)) con datos de inFlow')
calls = re.findall(r"MCPickListPdf\(\s*(\{titulo:'[^']*'|[a-zA-Z_]+)", html)
need(sorted(calls) == sorted(["{titulo:'Acta de preparación'", "{titulo:'Acta de recepción (borrador, sin firmas)'", 'cfg']) or sorted(c for c in calls if c != 'cfg') == sorted(["{titulo:'Acta de preparación'", "{titulo:'Acta de recepción (borrador, sin firmas)'"]),
     'MCPickListPdf solo puede generar Acta de preparación / Acta de recepción borrador: %s' % calls)

# 3) constructores jsPDF del portal: cada generador nuevo debe registrarse aquí
n_idx = len(re.findall(r"new (?:window\.)?(?:jspdf\.)?jsPDF\(", html))
need(n_idx == 17, 'index.html tiene %d generadores jsPDF (mapa: 17). Registra el nuevo documento y su generador canónico en este test.' % n_idx)
for f, n in (('caja.js', 2), ('etiq/hoja-destino.js', 1)):
    t = (root / f).read_text(encoding='utf-8')
    need(len(re.findall(r"new (?:window\.)?(?:jspdf\.)?jsPDF\(", t)) == n, f + ': cambió el número de generadores jsPDF (mapa: %d)' % n)

# 4) servidor: un solo archivo genera PDF; solo exporta los 3 documentos del mapa
for f in (root / 'tests/edge/ventas-api').glob('*.ts'):
    if f.name == 'recibido_pdf.ts': continue
    need(not re.search(r"new\s+__?jsPDF|jsPDF\(", f.read_text(encoding='utf-8')), f.name + ' genera PDF con jsPDF fuera de recibido_pdf.ts')
exps = set(re.findall(r"export (?:async )?function (\w+)", srv))
need({'pdfRecibido', 'pdfOV', 'pdfActa'} <= exps, 'faltan exports de PDF en recibido_pdf.ts')
for fn, kinds in (('pdfOV', {'so'}), ('pdfRecibido', {'so'})):
    k = srv.find('export async function ' + fn); e = srv.find('export ', k + 10)
    ks = set(re.findall(r"MCInflowDoc\(\s*['\"]([a-z_]+)['\"]", srv[k:e if e > k else k + 1500]))
    need(ks == kinds, '%s debe usar MCInflowDoc%s, usa %s' % (fn, sorted(kinds), sorted(ks)))
k = srv.find('export async function pdfActa'); need(re.search(r"MCInflowDoc\(\s*['\"]acta['\"]", srv[k:k + 2500]) is not None, "pdfActa debe usar MCInflowDoc('acta')")

# 5) drift portal ↔ servidor del generador (copia hecha del index en b355). Línea base: NO puede crecer.
def tok(x):
    x = re.sub(r'/\*.*?\*/', '', x, flags=re.S); x = re.sub(r'(?m)^\s*//.*$', '', x); x = x.replace('"', "'")
    return [t for t in re.findall(r"[A-Za-z_$][\w$]*|\d+\.?\d*|'[^']*'|===|!==|==|!=|<=|>=|&&|\|\||=>|\S", x) if t not in (';', ',')]
a = html.index('function MCInflowDoc(kind, d, opt){'); b = html.index('var MC_DOC_BRANDS=', a)
i = [m.start() for m in re.finditer(r'(?:async )?function MCInflowDoc', srv)][0]; j = srv.find('export async function pdfRecibido', i)
tp, ts = tok(html[a:b]), tok(srv[i:j])
sm = difflib.SequenceMatcher(None, tp, ts, autojunk=False)
drift = sum(1 for op in sm.get_opcodes() if op[0] != 'equal')
BASE = 211
need(drift <= BASE, 'el generador del servidor se separó más del portal (%d diferencias > línea base %d). Sincroniza recibido_pdf.ts con MCInflowDoc o baja/ajusta la línea base conscientemente.' % (drift, BASE))
print('drift portal↔servidor MCInflowDoc: %d diferencias (línea base %d; pendiente resincronizar ventas-api)' % (drift, BASE))
if bad:
    print('FAIL pdf_rutas_mapa_b778:'); [print('  -', x) for x in bad]; sys.exit(1)
print('OK pdf_rutas_mapa_b778: cada documento sale de su generador canónico')
