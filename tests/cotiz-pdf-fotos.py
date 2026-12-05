# b771: un PDF de cotización con productos que tienen foto no puede salir sin esas imágenes.
# Causa: mcLoadImg bajaba el original (0,7–5 MB) y el tope de 12 s, con muchas líneas, dejaba _im=null.
# Debe pedir primero la miniatura fotos/th160 (MCth) y caer al original si falta.
#   python3 tests/cotiz-pdf-fotos.py
import os, re, sys, json, base64, time, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
html = (ROOT / 'index.html').read_text(encoding='utf-8')
R = []

def ck(n, c, x=''):
    R.append(bool(c))
    print(('PASS ' if c else 'FAIL ') + n, (x if not c or x else ''))

m = re.search(r"function mcLoadImg\(src\)\{.*?\n\}\n", html, re.S)
ck('mcLoadImg está en index.html', bool(m))
body = m.group(0) if m else ''
ck('mcLoadImg usa MCth para pedir th160 primero', 'MCth(' in body and 'th160' in body)
ck('mcLoadImg cae al original si falta la miniatura', 'orig' in body and 'load(orig)' in body)
# b772: este test es permanente; no debe romper en builds posteriores. Exige MC_BUILD >= 771.
mb = re.search(r"var MC_BUILD='(\d+)'", html)
ck('MC_BUILD >= 771 (foto por miniatura th160)', mb is not None and int(mb.group(1)) >= 771, mb.group(0) if mb else 'sin MC_BUILD')

# Recorta las funciones que usa MCInflowDoc, como mo-pdf.mjs
def slice_fn(start, end):
    a = html.find(start)
    b = html.find(end, a)
    if a < 0 or b < 0 or b <= a:
        raise SystemExit('no encontré %r … %r' % (start[:40], end[:40]))
    return html[a:b]

mcth = html[html.find('var MC_SW_URL='):html.find('(function(){', html.find('MCth.orig='))]
# from MC_SW_URL through MCth.orig assignment, inclusive of the function
mcth = html[html.find('var MC_TH_BASE='):html.find('(function(){', html.find('function MCth('))]
# include MCth.orig line
mcth = html[html.find('var MC_TH_BASE='):html.find('\n(function(){', html.find('MCth.orig='))+1]
mcimg = slice_fn('function mcImgUrl(src){', 'function mcPickBin(')
loadimg = slice_fn('function mcLoadImg(src){', 'function mcPickFind(')
logo = slice_fn('var MC_PICK_LOGO=', 'var MC_C128=')
c128 = slice_fn('var MC_C128=', 'function mcCode128')
code128 = slice_fn('function mcCode128', 'function mcPickAsset')
# money/mcRound live elsewhere; provide stubs + mcPickFecha
docfn = slice_fn('function MCInflowDoc', 'var MC_DOC_BRANDS=')
jspdf = (ROOT / 'tests/vendor/jspdf.umd.min.js').read_text(encoding='utf-8')

N = 63
# 1×1 rojo PNG
PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
# 40×40 azul para que pdfimages lo cuente como foto de producto (no 1×1)
from PIL import Image
import io
im = Image.new('RGB', (80, 80), (20, 90, 180))
buf = io.BytesIO(); im.save(buf, format='PNG')
THUMB_B64 = base64.b64encode(buf.getvalue()).decode()

page = f'''<!doctype html><meta charset="utf-8"><title>cotiz-fotos</title>
<script>
{jspdf}
{mcth}
{mcimg}
{loadimg}
{logo}
{c128}
{code128}
function mcRound(v){{var x=+v||0;var a=Number(Math.abs(x).toPrecision(15));var r=Math.floor(a+0.5);return x<0?-r:r;}}
function mcPickFecha(f){{f=String(f||'').slice(0,10);var p=f.split('-');return p.length===3?p[2]+'/'+p[1]+'/'+p[0]:f;}}
function mcEan13(){{return null;}}
function mcPickFonts(){{return Promise.resolve(null);}}
function mcEntregaPcts(){{return {{pInm:0,inm:0,pPar:0,par:0,pDes:0,des:0}};}}
function MCtimeout(p,ms,val){{var t;return Promise.race([Promise.resolve(p),new Promise(function(res,rej){{t=setTimeout(function(){{if(val instanceof Error)rej(val);else res(val);}},ms);}})]).then(function(x){{clearTimeout(t);return x;}},function(e){{clearTimeout(t);throw e;}});}}
(function(){{var _li=mcLoadImg;mcLoadImg=function(src){{return MCtimeout(_li(src),12000,null);}};}})();
{docfn}
var Real=window.jspdf.jsPDF;
function loadJsPDF(){{return Promise.resolve(Real);}}

// Los originales tardan 20 s (más que el tope de 12 s). Las miniaturas salen al instante.
var THUMB_B64={json.dumps(THUMB_B64)};
var nOrig=0,nTh=0;
var _fetch=window.fetch;
window.fetch=function(url,opt){{
  url=String(url);
  if(url.indexOf('/th160/')>=0){{
    nTh++;
    var bin=atob(THUMB_B64),arr=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
    return Promise.resolve(new Response(arr,{{status:200,headers:{{'content-type':'image/png'}}}}));
  }}
  if(/\\/storage\\/v1\\/object\\//.test(url)){{
    nOrig++;
    return new Promise(function(res){{
      setTimeout(function(){{
        res(new Response('slow',{{status:200,headers:{{'content-type':'image/jpeg'}}}}));
      }},20000);
    }});
  }}
  return _fetch.apply(this,arguments);
}};

var lineas=[];
for(var i=0;i<{N};i++){{
  var sku='MCOR'+String(i+1).padStart(6,'0');
  lineas.push({{
    sku:sku,nombre:'Producto de prueba '+sku+' — pieza '+ (i+1),
    codigo:'COD-'+i,categoria:'CAT',cantidad:1,precio:10,subtotal:10,
    img:'https://bklbvwpkrdaojbezljsd.supabase.co/storage/v1/object/public/fotos/products/demo/file-'+i+'.jpg'
  }});
}}
var t0=Date.now();
MCInflowDoc('sq',{{
  num:'MCOR-SQ-009999',fecha:'2026-12-04',cliente:'PRUEBA FOTOS S.A.',
  ruc:'1790000000001',contacto:'Test',telefono:'0999999999',email:'test@example.com',
  direccion:['PRUEBA FOTOS S.A.'],terminos:'30 DÍAS',lineas:lineas,cajas:[],
  subtotal:{N}*10,iva:0,total:{N}*10
}}).then(function(blob){{
  var r=new FileReader();
  r.onload=function(){{
    window.__OUT={{
      ok:true,ms:Date.now()-t0,nTh:nTh,nOrig:nOrig,
      bytes:blob.size,b64:String(r.result).split(',')[1]
    }};
  }};
  r.readAsDataURL(blob);
}}).catch(function(e){{
  window.__OUT={{ok:false,error:String(e&&e.message||e),nTh:nTh,nOrig:nOrig,ms:Date.now()-t0}};
}});
</script>
<div id="s">WAIT</div>
'''

td = Path(tempfile.mkdtemp(prefix='cotiz-fotos-'))
(td / 't.html').write_text(page, encoding='utf-8')
pdf_path = td / 'out.pdf'

def run():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--headless=new'])
        page = browser.new_page()
        page.goto(td.as_uri() + '/t.html', wait_until='load')
        out = None
        for _ in range(80):
            out = page.evaluate('window.__OUT || null')
            if out:
                break
            page.wait_for_timeout(250)
        browser.close()
        return out

out = run()
if not out:
    ck('el navegador generó el PDF', False, 'sin resultado')
    print('RESULT', sum(R), '/', len(R))
    sys.exit(1)

ck('MCInflowDoc terminó bien', out.get('ok'), out.get('error') or ('ms=%s nTh=%s nOrig=%s bytes=%s' % (out.get('ms'), out.get('nTh'), out.get('nOrig'), out.get('bytes'))))
if out.get('ok'):
    pdf_path.write_bytes(base64.b64decode(out['b64']))
    lst = subprocess.check_output(['pdfimages', '-list', str(pdf_path)], text=True, errors='replace')
    # líneas de imagen (no smask, no logo 316x197)
    imgs = []
    for line in lst.splitlines():
        if not re.match(r'\s*\d+\s+\d+\s+image', line):
            continue
        parts = line.split()
        # page num type width height ...
        try:
            w, h = int(parts[3]), int(parts[4])
        except Exception:
            continue
        if (w, h) == (316, 197):
            continue  # logo
        imgs.append((w, h))
    ck('pidió las %d miniaturas th160 (no se quedó en los originales)' % N, out.get('nTh', 0) >= N, 'nTh=%s nOrig=%s' % (out.get('nTh'), out.get('nOrig')))
    ck('el PDF de cotización trae una foto por cada producto que tiene foto (%d)' % N, len(imgs) >= N, 'fotos=%d lista=%s' % (len(imgs), imgs[:8]))
    ck('el PDF salió en menos de 12 s (miniaturas, no originales)' , out.get('ms', 99999) < 12000, 'ms=%s' % out.get('ms'))

print('PDF', pdf_path, 'bytes', pdf_path.stat().st_size if pdf_path.exists() else 0)
print('RESULT', sum(R), '/', len(R))
sys.exit(0 if all(R) and R else 1)
