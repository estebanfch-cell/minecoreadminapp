
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

let source=readFileSync(new URL("./edge/costeo-codigo-anual-md80.js",import.meta.url),"utf8");
if(process.argv[2]){
 const live=readFileSync(process.argv[2],"utf8");
 const st=live.indexOf("function anioCosteoEcuador");
 const en=live.indexOf("\n}",live.indexOf("async function siguienteCodigo",st))+2;
 const cs=live.indexOf('  if (op === "costeo_new") {');
 const ce=live.indexOf("    const [i] = await sql"+String.fromCharCode(96)+"insert into app.costeo_imports",cs);
 assert.ok(st>=0 && cs>=0 && ce>cs);
 source=live.slice(st,en)+"\nasync function prepararCosteo(sql,b,actor1){\nconst op=\"costeo_new\";\n"+live.slice(cs,ce)+"return {codigo};\n  }\n}\n";
 assert.ok(live.includes('[1-9]'+String.fromCharCode(92)+'d*'+String.fromCharCode(92)+'.'+String.fromCharCode(92)+'d+$/.test(imp.codigo)'));
}
let now=Date.parse("2027-01-01T04:59:59Z");
class FakeDate extends Date {
 constructor(...args){super(...(args.length?args:[now]));}
 static now(){return now;}
}
const ctx={Date:FakeDate,Intl,Number,String,Set,Math,Error,cfgDef:async()=>({})};
vm.createContext(ctx);
vm.runInContext(source+"\nthis.api={anioCosteoEcuador,prefijoCosteo,siguienteCodigo,prepararCosteo};",ctx);
const api=ctx.api;

let rows=[
 {codigo:"MCOR-02.3.5.13",estado:"cerrado"},
 {codigo:"MCOR-02.3.5.19",estado:"pre_recibido"},
 {codigo:"MCOR-02.3.5.0-PRUEBA1027113927",estado:"anulado",prueba:true}
];
const writes=[];
async function sql(strings,...vals){
 const q=strings.join("?");
 if(q.startsWith("select codigo, estado from app.costeo_imports")){
   assert.ok(q.includes("not coalesce(prueba,false)"));
   const prefix=String(vals[0]).slice(0,-1);
   return rows.filter(r=>r.codigo.startsWith(prefix)&&!r.prueba);
 }
 if(q.includes("app.contadores")){writes.push({q,vals});return [];}
 throw new Error("Unexpected SQL: "+q);
}
const at=t=>{now=Date.parse(t);};

at("2027-01-01T04:59:59Z"); // 31 dic 2026 23:59:59 Ecuador
assert.equal(await api.siguienteCodigo(sql),"MCOR-02.3.5.20");
at("2027-01-01T05:00:00Z"); // 1 ene 2027 00:00 Ecuador
assert.equal((await api.prepararCosteo(sql,{},"test")).codigo,"MCOR-02.3.6.1");
assert.ok(writes.some(w=>w.vals.includes("import_2027")));
rows.push({codigo:"MCOR-02.3.6.1",estado:"borrador"});
assert.equal((await api.prepararCosteo(sql,{},"test")).codigo,"MCOR-02.3.6.2");
rows.push(
 {codigo:"MCOR-02.3.6.0-PRUEBA0101",estado:"borrador",prueba:true},
 {codigo:"MCOR-02.3.6.99",estado:"borrador",prueba:true},
 {codigo:"MCOR-02.3.6.88-PRUEBA1",estado:"borrador",prueba:false},
 {codigo:"MCOR-02.3.16.70",estado:"borrador"},
 {codigo:"MCOR-02.3.6.9-ANULADO-12345678",estado:"anulado"}
);
assert.equal(await api.siguienteCodigo(sql),"MCOR-02.3.6.2");
rows.push({codigo:"MCOR-02.3.6.2",estado:"anulado"});
assert.equal(await api.siguienteCodigo(sql),"MCOR-02.3.6.3");
assert.equal((await api.prepararCosteo(sql,{codigo:"MCOR-02.3.6.4"},"test")).codigo,"MCOR-02.3.6.4");
await assert.rejects(()=>api.prepararCosteo(sql,{codigo:"MCOR-02.3.5.20"},"test"),/MCOR-02.3.6.N/);
await assert.rejects(()=>api.prepararCosteo(sql,{codigo:"MCOR-02.3.6.4abc"},"test"),/MCOR-02.3.6.N/);
await assert.rejects(()=>api.prepararCosteo(sql,{codigo:"MCOR-02.3.5.0-PRUEBA0101"},"test"),/MCOR-02.3.6.N/);
await assert.rejects(()=>api.prepararCosteo(sql,{prueba:true},"test"),/código explícito/);
assert.equal((await api.prepararCosteo(sql,{prueba:true,codigo:"MCOR-02.3.5.0-PRUEBA0101"},"test")).codigo,"MCOR-02.3.6.0-PRUEBA0101");
at("2028-01-01T04:59:59Z");
assert.equal(await api.siguienteCodigo(sql),"MCOR-02.3.6.3");
at("2028-01-01T05:00:00Z");
assert.equal((await api.prepararCosteo(sql,{},"test")).codigo,"MCOR-02.3.7.1");
rows.push({codigo:"MCOR-02.3.7.1",estado:"borrador"});
assert.equal(await api.siguienteCodigo(sql),"MCOR-02.3.7.2");
assert.equal(await api.siguienteCodigo(sql,2031),"MCOR-02.3.10.1");

const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const front=html.split("\n").find(l=>l.includes("if(pr&&!cd){"));
assert.ok(front);
function frontend(t){
 at(t);
 const c={Date:FakeDate,pr:true,cd:""};
 vm.createContext(c);
 return vm.runInContext(front+"\ncd",c);
}
assert.equal(frontend("2027-01-01T04:59:59Z"),"MCOR-02.3.5.0-PRUEBA12312359");
assert.equal(frontend("2027-01-01T05:00:00Z"),"MCOR-02.3.6.0-PRUEBA01010000");
assert.equal(frontend("2028-01-01T05:00:00Z"),"MCOR-02.3.7.0-PRUEBA01010000");
console.log("OK numeración anual de costeos: cambio de año en Ecuador, reinicio, pruebas excluidas y portal");
