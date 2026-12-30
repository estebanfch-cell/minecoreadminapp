import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const sw=readFileSync(new URL("../sw.js",import.meta.url),"utf8");
assert.equal(html.match(/var MC_BUILD='([0-9]+)'/)[1],sw.match(/var SWV='b([0-9]+)'/)[1]);
const permission=html.split(String.fromCharCode(10)).find(l=>l.startsWith("function mcCosteoAntOn()"));
assert.ok(permission);
const a=html.indexOf("  var paqAntBusy=false;"), b=html.indexOf("  function cerrar(){var pa=S.d",a);
assert.ok(a>0&&b>a);
let profile={rol:"admin",modulos:[]}, confirmed=true, resolveCall;
const calls=[],errors=[];
const S={id:"test",d:{costeo:{codigo:"TEST",estado:"pre_recibido",historico:false,cierre:{}},lineas:[{}],docs:[{tipo:"factura"}]}};
const ctx={S,getProfile:()=>profile,MCPtoks:x=>x||[],mcEsCliV:()=>false,
esc:s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])),
pinta(){},msg(){},err:e=>errors.push(e),recargar(){},confirm:()=>confirmed,
api:(op,b)=>{calls.push({op,b});return new Promise(r=>resolveCall=r);}};
vm.createContext(ctx);
vm.runInContext(permission+String.fromCharCode(10)+html.slice(a,b)+String.fromCharCode(10)+"this.ui={paqAntPuede,paqAntHtml,paqAnt};",ctx);
const ui=ctx.ui;
assert.equal(ui.paqAntHtml(),""); 
profile={rol:"cliente",modulos:["~costeo.e.paquete_anticipado=1"]};assert.equal(ui.paqAntPuede(),false);
profile={rol:"admin",modulos:["~costeo.e.paquete_anticipado=1"]};
for(const e of ["borrador","cruzado","recibido","cerrado","anulado","reabierto"]){S.d.costeo.estado=e;assert.equal(ui.paqAntPuede(),false,e);}
for(const e of ["aprobado","pre_recibido"]){S.d.costeo.estado=e;assert.ok(ui.paqAntHtml().includes("Enviar a contabilidad (anticipado / sin recepción)"));}
S.d.docs=[];assert.equal(ui.paqAntPuede(),false);S.d.docs=[{tipo:"factura"}];
S.d.costeo.historico=true;assert.equal(ui.paqAntHtml(),"");S.d.costeo.historico=false;
confirmed=false;ui.paqAnt();assert.equal(calls.length,0);
confirmed=true;const p=ui.paqAnt();ui.paqAnt();assert.equal(calls.length,1);assert.equal(calls[0].op,"costeo_paquete_anticipado");
resolveCall({ok:true,correo:{estado:"borrador_gmail"}});await p;
S.d.costeo.cierre={paquete_anticipado:{at:"2026-12-30T15:00:00Z",por:"EFCH",correo:{estado:"borrador_gmail"},zips:[{nombre:"<zip>",bytes:1024,por_recibir:3,path:"x"}]}};
S.d.costeo.estado="recibido";
let h=ui.paqAntHtml();assert.ok(!h.includes("cst-paqant-btn"));assert.match(h,/actualización post-recepción/);assert.match(h,/&lt;zip&gt;/);assert.match(h,/EFCH/);
S.d.costeo.estado="cerrado";S.d.costeo.cierre.zips=[{}];assert.match(ui.paqAntHtml(),/reemplazado por la actualización post-recepción/);
assert.equal(errors.length,0);
assert.ok(html.includes("Ac('costeo.e.paquete_anticipado'"));
assert.ok(html.includes("k==='costeo.e.paquete_anticipado'"));
assert.ok(html.includes("paqAnt:paqAnt,paqAntDl:paqAntDl"));
console.log("OK paquete anticipado: interruptor, estados, confirmación, historial y post-recepción");
