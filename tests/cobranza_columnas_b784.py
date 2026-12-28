#!/usr/bin/env python3
"""b784: Cobranza alinea montos y encabezados; Acciones en la misma fila en escritorio. Solo datos ficticios, sin red."""
import mimetypes
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "index.html").read_text()
import re, os
mb = re.search(r"var MC_BUILD='(\d+)'", HTML)
assert mb and int(mb.group(1)) >= 784
assert ("var SWV='b" + mb.group(1) + "'") in (ROOT / "sw.js").read_text(), "SWV no coincide con MC_BUILD"

def client(i, name, ruc, vals, days, n):
    keys=['por_vencer','d1_30','d31_60','d61_90','d90']
    c=dict(customer_id=str(i),cliente=name,ruc=ruc,max_dias=days,vendedores=['EFCH'])
    c.update(dict(zip(keys,vals)))
    c['saldo']=sum(vals); c['vencido']=sum(vals[1:])
    c['facturas']=[dict(id=str(j),factura=f'001-001-{1000+j:09d}',ov=f'MCOR-SO-{1000+j:06d}',fecha='2026-10-01',plazo=30,vence='2026-10-31',dias=days,total=100,retencion=0,pagado=0,saldo=100) for j in range(n)]
    return c

C=[
client(1,'CLIENTE FICTICIO UNO S.A','0000000000001',[109348.48,81623.88,36383.32,13913.86,0],72,3),
client(2,'CLIENTE FICTICIO DOS S.A.S','0000000000002',[24676.91,11895.23,20855.78,34969.39,0],65,2),
client(3,'CLIENTE FICTICIO CON NOMBRE LARGO S.A','0000000000003',[0,8139.88,8139.88,8601.98,8043.28],110,4),
client(4,'CLIENTE FICTICIO CUATRO','0000000000004',[1200,8791.61,0,0,0],40,1),
]
T={k:sum(c[k] for c in C) for k in ['por_vencer','d1_30','d31_60','d61_90','d90','saldo','vencido']}
T['facturas']=94
DATA=dict(ok=True,hoy='2026-12-28',clientes=C,totales=T,judicial=dict(saldo=194672.60,clientes=['CLIENTE FICTICIO JUDICIAL'],facturas=[]),resumen=dict(cartera_normal=T['saldo'],judicial=194672.60,total=T['saldo']+194672.60))

MEASURE = r"""() => {
 const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,r:r.right,b:r.bottom}};
 const text=e=>{const rg=document.createRange();const nodes=[...e.childNodes].filter(n=>!(n.nodeType===1&&getComputedStyle(n).display==='none')); 
   let rs=[];for(const n of nodes){rg.selectNodeContents(n);for(const q of rg.getClientRects())if(q.width&&q.height)rs.push(q);}
   if(!rs.length)return null;return {x:Math.min(...rs.map(q=>q.left)),r:Math.max(...rs.map(q=>q.right)),y:Math.min(...rs.map(q=>q.top)),b:Math.max(...rs.map(q=>q.bottom))};};
 const root=document.getElementById('cxc-sb');
 const rows=[...root.querySelectorAll('.cx-row')].map(row=>{
   const o={header:row.classList.contains('cx-hrow'),row:rect(row),cols:getComputedStyle(row).gridTemplateColumns,cells:{}};
   for(const k of ['n','cli','pv','d1','d31','d61','d90','saldo','act']){
     const e=row.querySelector('.cx-c-'+k);if(!e)continue;
     o.cells[k]={...rect(e),text:e.textContent.trim(),tr:text(e),display:getComputedStyle(e).display,align:getComputedStyle(e).textAlign,num:getComputedStyle(e).fontVariantNumeric};
   }
   o.buttons=[...row.querySelectorAll('.cx-act button')].map(b=>({...rect(b),text:b.textContent.trim(),whiteSpace:getComputedStyle(b).whiteSpace}));
   return o;
 });
 return {viewport:innerWidth,doc:document.documentElement.scrollWidth,rows};
}"""

def run():
 widths=[1440,1920,1280,1024,390]
 with sync_playwright() as p:
  engine=os.environ.get("MC_TEST_BROWSER","chromium")
  if engine=="webkit":
      browser=p.webkit.launch()
  else:
      try:
          browser=p.chromium.launch(args=["--no-sandbox","--disable-dev-shm-usage"])
      except Exception:
          browser=p.chromium.launch(executable_path="/usr/bin/google-chrome",args=["--no-sandbox","--disable-dev-shm-usage"])
  for w in widths:
   h=1080 if w>=1920 else 844 if w<761 else 900
   ctx=browser.new_context(viewport={"width":w,"height":h},service_workers="block",is_mobile=w<761,has_touch=w<761)
   page=ctx.new_page()
   errors=[]
   page.on("pageerror",lambda e:errors.append(str(e)[:200]))
   def handle(route):
    req=route.request; u=urlparse(req.url)
    if req.method not in ('GET','HEAD'):
      return route.fulfill(status=200,content_type='application/json',body='{"ok":false,"error":"test"}',headers={'access-control-allow-origin':'*'})
    if u.hostname=='mc.test':
      f=ROOT/(u.path.lstrip('/') or 'index.html')
      if f.is_file():
        return route.fulfill(status=200,body=f.read_bytes(),content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
      return route.fulfill(status=404,body='')
    return route.abort()
   page.route('**/*',handle)
   page.goto('http://mc.test/',wait_until='domcontentloaded',timeout=45000)
   page.wait_for_timeout(700)
   page.evaluate("""async data=>{
     const s=document.getElementById('cobranza-screen');
     for(let e=s;e;e=e.parentElement){
       e.hidden=false;
       if(getComputedStyle(e).display==='none')e.style.display='block';
       if(e.parentElement){for(const sib of e.parentElement.children){if(sib!==e&&!['SCRIPT','STYLE','LINK'].includes(sib.tagName))sib.style.setProperty('display','none','important');}}
     }
     s.style.display='block';
     document.body.classList.add('mc-adm');
     s.innerHTML='<h1 style="font-size:17px;letter-spacing:1px;margin:0 0 12px">COBRANZA</h1><div class="cbz-card-row" style="margin-bottom:10px;color:#8fa3b8;font-size:12px">Resumen de cartera. Toca un cliente para abrir su ficha: ahí están la configuración de cobranza, el estado y Bloquear / Desbloquear.</div><div id="cxc-sb"></div>';
     MCpost=async()=>data;
     getUserName=()=> 'TEST';getPin=()=> '';
     CxcSb.cargar();
     await new Promise(r=>setTimeout(r,250));
   }""",DATA)
   page.wait_for_timeout(300)
   m=page.evaluate(MEASURE)
   rows=m["rows"]
   assert len(rows)==4,(w,len(rows),page.locator("#cxc-sb").inner_text())
   assert m["doc"]<=w+1,(w,"desborde de página",m["doc"])
   head=rows[0]["cells"]

   def overlap(a,b):
      return min(a["r"],b["r"])-max(a["x"],b["x"])>1 and min(a["b"],b["b"])-max(a["y"],b["y"])>1

   for row in rows[1:]:
      c=row["cells"]; buttons=row["buttons"]
      assert len(buttons)==3,(w,buttons)
      for i,bt in enumerate(buttons):
         assert bt["whiteSpace"]=="nowrap",(w,bt)
         assert bt["x"]>=c["act"]["x"]-1 and bt["r"]<=c["act"]["r"]+1,(w,"botón fuera de Acciones",bt,c["act"])
         for other in buttons[i+1:]:
            assert not overlap(bt,other),(w,bt,other)
      if w>760:
         assert head["act"]["text"]=="Acciones" and head["act"]["display"]!="none"
         assert 200<=c["cli"]["w"]<=440,(w,c["cli"])
         order=["n","cli","pv","d1","d31","d61","d90","saldo","act"]
         for k in order:
            assert abs(c[k]["x"]-head[k]["x"])<=1 and abs(c[k]["r"]-head[k]["r"])<=1,(w,k,c[k],head[k])
         for left,right in zip(order,order[1:]):
            assert c[left]["r"]<=c[right]["x"]+1,(w,left,right,c[left],c[right])
         for k in order[2:8]:
            for cell in (c[k],head[k]):
               assert cell["align"]=="right" and "tabular-nums" in cell["num"],(w,k,cell)
            assert abs(c[k]["tr"]["r"]-head[k]["tr"]["r"])<=1.5,(w,k,c[k],head[k])
            assert c[k]["tr"]["x"]>=c[k]["x"]-1,(w,"monto desbordado",k,c[k])
         center=lambda q:(q["y"]+q["b"])/2
         for bt in buttons:
            assert bt["x"]>=c["saldo"]["r"]+8,(w,"acciones demasiado cerca de Saldo",bt,c["saldo"])
            assert abs(center(bt)-center(c["cli"]))<=3,(w,"acciones fuera de la fila",bt,c["cli"])
            assert abs(center(bt)-center(buttons[0]))<=1,(w,buttons)
      else:
         assert not page.locator("#cxc-sb .cx-hrow").is_visible()
         assert c["act"]["y"]>=c["saldo"]["b"]-1,(w,c)
         for bt in buttons:
            assert bt["x"]>=0 and bt["r"]<=w,(w,bt)

   sizes=page.evaluate("""() => {const e=document.querySelector('.cx-lista');return {client:e.clientWidth,scroll:e.scrollWidth,overflow:getComputedStyle(e).overflowX}}""")
   if w>=1280 or w==390:
      assert sizes["scroll"]<=sizes["client"]+1,(w,sizes)
   elif w>760:
      assert sizes["overflow"]=="auto",(w,sizes)
      page.evaluate("document.querySelector('.cx-lista').scrollLeft=10000")
      end=page.evaluate("""() => {const l=document.querySelector('.cx-lista').getBoundingClientRect();const b=[...document.querySelectorAll('.cx-act')][0].querySelector('button:last-child').getBoundingClientRect();return b.right<=l.right+1 && b.left>=l.left-1}""")
      assert end,(w,"no se alcanzan las acciones con scroll")
      page.evaluate("document.querySelector('.cx-lista').scrollLeft=0")

   page.locator(".cx-act button").first.click()
   page.wait_for_timeout(100)
   assert page.locator("#cxc-sb .cx-item .cx-t").count()==1,(w,"no abre facturas")
   expanded=page.evaluate(MEASURE)
   if w>760:
      for k in ["cli","pv","saldo","act"]:
         assert abs(expanded["rows"][1]["cells"][k]["x"]-head[k]["x"])<=1,(w,"detalle desalinea",k)
      detail=page.locator("#cxc-sb .cx-item .cx-t").bounding_box()
      item=page.locator("#cxc-sb .cx-item").first.bounding_box()
      assert detail["width"]>=item["width"]-2,(w,detail,item)
   page.locator(".cx-act button").first.click()
   assert page.locator("#cxc-sb .cx-item .cx-t").count()==0
   page.locator("#cxc-sb .cx-mas button").last.click()
   assert page.locator("#cxc-sb .cx-item").count()==4
   assert not [e for e in errors if "SyntaxError" in e],errors
   print("OK cobranza columnas",w)
   ctx.close()
  browser.close()
 print("OK cobranza-columnas-b784")

if __name__=="__main__":run()
