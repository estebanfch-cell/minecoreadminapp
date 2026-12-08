#!/usr/bin/env python3
"""b775 regla permanente: el PDF de OV del servidor (ventas-api recibido_pdf.ts: «Enviar a facturar», auto-facturar, Recibido)
usa el MISMO helper de columnas de descuento que el portal (index.html: cotización/OV) — precio unitario tachado + «Precio c/desc.» —
y las fechas de documento se normalizan (objeto Date de postgres.js ⇒ «Dec 5, 2026», nunca «Sat Dec 05»)."""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
portal = (root / 'index.html').read_text(encoding='utf-8')
server = (root / 'tests/edge/ventas-api/recibido_pdf.ts').read_text(encoding='utf-8')
fails = []
def norm(s):
    s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
    s = re.sub(r'\s+', '', s)
    return s.replace(';', '')
def block(src, start, end_pat):
    i = src.find(start)
    if i < 0: return None
    m = re.compile(end_pat).search(src, i + len(start))
    return src[i:m.start()] if m else None
# 1) helpers iguales (sin espacios/comentarios)
for name, start, end in [
    ('pdfDescPct', 'function pdfDescPct(l)', r'function pdfNeto'),
    ('pdfNeto', 'function pdfNeto(l)', r'/\* b513|function sinDescCols'),
    ('sinDescCols', 'function sinDescCols(cols)', r'function descCols'),
    ('descCols', 'function descCols(cols, rows, pre)', r'function table'),
]:
    a = block(portal, start.replace(', ', ','), end); b = block(server, start, end)
    if a is None or b is None: fails.append(f'{name}: no encontrado portal={a is not None} server={b is not None}'); continue
    if norm(a) != norm(b):
        fails.append(f'{name}: el helper del servidor difiere del portal')
# 2) celdas strike/dpct/neto en servidor
for t in ["c.type === 'strike'", "c.type === 'dpct'", "c.type === 'neto'"]:
    if t not in server: fails.append(f'servidor sin celda {t}')
# 3) llamada descCols en rama so/sq del servidor
if not re.search(r"if \(kind !== 'sq_noprice'\) cols = descCols\(cols, prodRows, 'Precio'\);", server):
    fails.append('servidor: la rama so/sq no llama a descCols')
# 4) fecha normalizada
for nm, src in [('portal', portal), ('servidor', server)]:
    if 'function mcFechaISO(f)' not in src: fails.append(f'{nm}: sin mcFechaISO')
    if re.search(r"function fmtD\(f\) ?\{\s*return mcPickFecha\(String\(f", src): fails.append(f'{nm}: fmtD sigue cortando String(f).slice(0,10)')
# 5) b775: ningún campo de fecha del generador del servidor (recibido_pdf.ts) corta String(fecha).slice(0,10)
for nm, src in [('servidor', server)]:
    for m in re.finditer(r"String\(\s*[\w.]*(?:fecha|vence|facturado|entrega|order_date)\w*\s*\|\|\s*''\s*\)\.slice\(\s*0\s*,\s*10\s*\)", src):
        fails.append(f'{nm}: fecha sin normalizar: {m.group(0)}')
if fails:
    print('FALLA b775:'); [print(' -', f) for f in fails]; sys.exit(1)
print('OK b775: helper de descuento idéntico portal/servidor; fechas normalizadas')
