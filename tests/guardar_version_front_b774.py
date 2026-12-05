#!/usr/bin/env python3
"""b774: el front siempre manda la versión al editar OV/cotización, OC y orden de fabricación.
Prueba estática sobre index.html (no toca el servidor ni órdenes reales).
"""
import os, sys, re
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
s = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
bad = 0

def ok(c, m):
    global bad
    print(('OK   ' if c else 'FAIL ') + m)
    if not c:
        bad += 1

# OV / cotización: ieSaveReal y el editor formal
ok('function ieSaveReal(o,lineas,cb,_rb){' in s and 'var O={id:o.id,version:o.version,is_quote:o.is_quote' in s,
   'ieSaveReal (OV/cotización en ficha) manda version:o.version')
ok("form={orden:{id:o.id,version:o.version,is_quote:o.is_quote,customer_id:o.customer_id" in s,
   'editor formal de OV/cotización manda version:o.version')
# OC: editar + guardado sucio (pG)
n_po = s.count("form={orden:{id:o.id,version:o.version,is_quote:o.is_quote,vendor_id:o.vendor_id")
ok(n_po == 2, f'Compras.editar y pG mandan version:o.version ({n_po} sitios)')
ok("form={orden:{id:o.id,is_quote:o.is_quote,vendor_id:o.vendor_id,vendor_order_number" not in s,
   'no queda un guardado de OC existente sin versión')
# MO
ok('form={orden:{id:o.id,version:o.version,finished_product_id:o.finished_product_id' in s,
   'editor de orden de fabricación manda version:o.version')
# altas no exigen versión
ok('function nueva(q){form={orden:q===true?{is_quote:true}:{},vendor:null,lineas:[]};renderForm();}' in s
   or re.search(r'function nueva\(q\)\{form=\{orden:q===true\?\{is_quote:true\}:\{\}', s),
   'alta de OC no envía versión (no hay id)')
print('FALLÓ', bad) if bad else print('TODO OK')
sys.exit(1 if bad else 0)
