import { tasaMes, PLAN_DEF, calcularPlan, condiciones, diasAtraso, maxCuotasPorEntrada, entradaMinPct, planCfg, recargoPct } from "./plan_tramos.ts";
let ok = 0, fail = 0;
function eq(name, a, b, tol = 0.011) {
  const pass = typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= tol : JSON.stringify(a) === JSON.stringify(b);
  if (pass) ok++; else { fail++; console.log("FAIL", name, "got", JSON.stringify(a), "want", JSON.stringify(b)); }
}
const hoy = "2026-12-31";
const P = planCfg({});
// tramos entrada
eq("entrada 0d", entradaMinPct(0, P), 40);
eq("entrada 30d", entradaMinPct(30, P), 40);
eq("entrada 31d", entradaMinPct(31, P), 50);
eq("entrada 60d", entradaMinPct(60, P), 50);
eq("entrada 61d", entradaMinPct(61, P), 60);
eq("entrada 90d", entradaMinPct(90, P), 60);
// cuotas por entrada
eq("max 40", maxCuotasPorEntrada(40, P), 2);
eq("max 49.99", maxCuotasPorEntrada(49.99, P), 2);
eq("max 50", maxCuotasPorEntrada(50, P), 3);
eq("max 59.99", maxCuotasPorEntrada(59.99, P), 3);
eq("max 60", maxCuotasPorEntrada(60, P), 4);
eq("max 99", maxCuotasPorEntrada(99, P), 4);
// recargos
eq("rec 1", recargoPct(1, P), 5); eq("rec 15", recargoPct(15, P), 5); eq("rec 16", recargoPct(16, P), 7);
eq("rec 30", recargoPct(30, P), 7); eq("rec 31", recargoPct(31, P), 9); eq("rec 60", recargoPct(60, P), 9); eq("rec 61", recargoPct(61, P), 10);

// $10,000, 90 días de atraso: vence 2026-10-02 -> 90 días al 2026-12-31
const d90 = { saldo: 10000, vencido: 10000, facturas: [{ factura: "F1", vence: "2026-10-02", saldo: 10000 }] };
eq("atraso 90", diasAtraso(d90.facturas, hoy), 90);
const c90 = condiciones(d90, {}, hoy);
eq("90 elegible", c90.elegible, true);
eq("90 entrada min", c90.entrada_min_pct, 60);
// interés si se pagara todo hoy: día a día
let exp = 0;
const T = PLAN_DEF.plan_tasas_mensuales;
function dia(v, n) { const d = new Date(v + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); }
function rate(v) { const m=v.slice(0,7); const ks=Object.keys(T).sort(); return T[m] ?? T[ks[ks.length-1]]; }
for (let dd = 1; dd <= 90; dd++) { const rec = dd <= 15 ? 5 : dd <= 30 ? 7 : dd <= 60 ? 9 : 10; exp += 10000 * rate(dia("2026-10-02",dd)) / 100 * (1 + rec / 100) / 365; }
console.log("interés 10,000 a 90 días (pieza a pieza) =", exp.toFixed(2), "; tasa constante 10% recargo =", (10000 * 7.57 / 100 * 1.1 * 90 / 365).toFixed(2));
const r90 = calcularPlan(d90, {}, hoy, { entrada_pct: 60, cuotas: 4 });
eq("90 plan ok", r90.ok, true);
if (r90.ok) {
  const T = r90.tabla;
  console.log(JSON.stringify(T.filas.map((f) => [f.tipo, f.fecha, f.capital, f.interes, f.monto, f.saldo_capital])));
  eq("entrada fecha hoy", T.fecha_entrada, hoy);
  eq("entrada capital 6000", T.filas[0].capital, 6000);
  eq("entrada interés = todo lo corrido", T.filas[0].interes, Math.round(exp * 100) / 100, 0.02);
  eq("primera por defecto = entrada+7", T.primera_cuota, "2027-01-07");
  eq("fechas cuotas cada 15", T.filas.slice(1).map((f) => f.fecha), ["2027-01-07", "2027-01-22", "2027-02-06", "2027-02-21"]);
  eq("capital cuotas suma 4000", T.filas.slice(1).reduce((s, f) => s + f.capital, 0), 4000);
  eq("capital total = saldo", T.filas.reduce((s, f) => s + f.capital, 0), 10000);
  eq("total = saldo + interés", T.total_a_pagar, 10000 + T.total_interes);
  eq("saldo final 0", T.filas[T.filas.length - 1].saldo, 0);
  // interés total > interés a hoy (sigue corriendo sobre saldo restante)
  eq("interés total mayor", T.total_interes > exp, true);
}
// 5 cuotas no permitidas
eq("5 cuotas rechazado", calcularPlan(d90, {}, hoy, { entrada_pct: 60, cuotas: 5 }).ok, false);
// entrada bajo mínimo
eq("entrada 50 < 60 rechazada", calcularPlan(d90, {}, hoy, { entrada_pct: 50, cuotas: 1 }).ok, false);
// 91 días: no elegible
const d91 = { saldo: 10000, facturas: [{ factura: "F1", vence: "2026-10-01", saldo: 10000 }] };
eq("91 no elegible", condiciones(d91, {}, hoy).elegible, false);
eq("91 plan rechazado", calcularPlan(d91, {}, hoy, { cuotas: 1 }).ok, false);
// < 1000
const dchico = { saldo: 999.99, facturas: [{ factura: "F1", vence: "2026-12-20", saldo: 999.99 }] };
eq("999 no elegible", condiciones(dchico, {}, hoy).elegible, false);
const dmil = { saldo: 1000, facturas: [{ factura: "F1", vence: "2026-12-20", saldo: 1000 }] };
eq("1000 elegible", condiciones(dmil, {}, hoy).elegible, true);
// atraso 0 (nada vencido) -> 40%
const d0 = { saldo: 5000, facturas: [{ factura: "F1", vence: "2027-01-15", saldo: 5000 }] };
const c0 = condiciones(d0, {}, hoy);
eq("atraso 0", c0.dias_atraso, 0); eq("atraso 0 entrada 40", c0.entrada_min_pct, 40);
const r0 = calcularPlan(d0, {}, hoy, { entrada_pct: 40, cuotas: 2, fecha_entrada: "2027-01-03", primera_cuota: "2027-01-10" });
eq("plan atraso 0 ok", r0.ok, true);
if (r0.ok) {
  console.log("atraso0", JSON.stringify(r0.tabla.filas.map((f) => [f.tipo, f.fecha, f.capital, f.interes, f.monto])));
  // vence 15-ene; entrada 3-ene sin interés; cuota1 10-ene sin interés; cuota2 25-ene: 10 días de mora sobre 1500
  let e2 = 0; for (let dd = 1; dd <= 10; dd++) e2 += 1500 * 7.52 / 100 * 1.05 / 365;
  eq("interés solo tras vencer", r0.tabla.total_interes, Math.round(e2 * 100) / 100, 0.02);
  eq("max cuotas con 40%", r0.tabla.max_cuotas, 2);
}
eq("40% con 3 cuotas rechazado", calcularPlan(d0, {}, hoy, { entrada_pct: 40, cuotas: 3 }).ok, false);
eq("50% con 3 cuotas ok", calcularPlan(d0, {}, hoy, { entrada_pct: 50, cuotas: 3 }).ok, true);
eq("50% con 4 cuotas rechazado", calcularPlan(d0, {}, hoy, { entrada_pct: 50, cuotas: 4 }).ok, false);
eq("entrada fecha +4 rechazada", calcularPlan(d0, {}, hoy, { fecha_entrada: "2027-01-04" }).ok, false);
eq("entrada fecha +3 ok", calcularPlan(d0, {}, hoy, { fecha_entrada: "2027-01-03" }).ok, false === false && true);
eq("primera > entrada+7 rechazada", calcularPlan(d0, {}, hoy, { fecha_entrada: "2027-01-02", primera_cuota: "2027-01-10" }).ok, false);
eq("primera = entrada ok", calcularPlan(d0, {}, hoy, { fecha_entrada: "2027-01-02", primera_cuota: "2027-01-02" }).ok, true);
eq("primera antes de entrada rechazada", calcularPlan(d0, {}, hoy, { fecha_entrada: "2027-01-02", primera_cuota: "2027-01-01" }).ok, false);
eq("entrada 100% rechazada", calcularPlan(d0, {}, hoy, { entrada_pct: 100 }).ok, false);
// varias facturas: entrada se aplica a la más antigua primero
const dm = { saldo: 3000, facturas: [{ factura: "NUEVA", vence: "2026-12-20", saldo: 1500 }, { factura: "VIEJA", vence: "2026-11-15", saldo: 1500 }] };
const rm = calcularPlan(dm, {}, hoy, { entrada_pct: 50, cuotas: 3 });
eq("multi ok", rm.ok, true);
if (rm.ok) {
  console.log("multi", JSON.stringify(rm.tabla.filas.map((f) => [f.tipo, f.fecha, f.capital, f.interes, f.aplicacion])));
  eq("entrada a la más antigua", rm.tabla.filas[0].aplicacion[0].factura, "VIEJA");
  eq("atraso max", rm.tabla.dias_atraso, 46);
  eq("entrada min 31-60", rm.tabla.entrada_min_pct, 50);
}
// monto de entrada explícito
const rmonto = calcularPlan(d0, {}, hoy, { entrada_monto: 3000, cuotas: 4 });
eq("entrada monto 60% -> 4 cuotas", rmonto.ok && rmonto.tabla.max_cuotas, 4);

// tasas mensuales
eq("no existe tasa única", "plan_tasa_anual" in PLAN_DEF, false);
eq("tasa dic", tasaMes(P, "2026-12-31").tasa, 7.57);
eq("tasa ene", tasaMes(P, "2027-01-01").tasa, 7.52);
eq("mes sin tasa usa último conocido", tasaMes(P, "2027-02-01").tasa, 7.52);
eq("mes anterior sin tasa usa último conocido", tasaMes(P, "2026-01-01").tasa, 7.52);
eq("tabla vacía nunca 0", tasaMes(planCfg({plan_tasas_mensuales:{}}), "2027-02-01").tasa, 7.52);
eq("tasa inválida 0 se descarta", tasaMes(planCfg({plan_tasas_mensuales:{"2026-12":7.57,"2027-01":0}}), "2027-01-02").tasa, 7.57);
eq("tabla toda inválida nunca 0", tasaMes(planCfg({plan_tasas_mensuales:{"2026-12":0}}), "2026-12-31").tasa > 0, true);
{
  // vence 29-dic-2026; verifica cada día entre diciembre y enero usando objeto propio
  const dd1 = { cliente:"Cliente Ejemplo", saldo:2000, facturas:[{factura:"EJ-1",vence:"2026-12-29",saldo:2000},{factura:"EJ-2",vence:"2027-02-01",saldo:0}] };
  dd1.facturas.pop();
  const rr=calcularPlan(dd1,{},hoy,{entrada_pct:40,cuotas:2,fecha_entrada:"2027-01-02",primera_cuota:"2027-01-09"});
  eq("cruce de mes ok",rr.ok,true);
  let a=0;
  for(let n=1;n<=4;n++){a += 2000 * rate(dia("2026-12-29",n))/100*1.05/365;}
  eq("entrada cruza dic-ene",rr.tabla.filas[0].interes,Math.round(a*100)/100);
  const tr=rr.tabla.filas.flatMap(f=>f.detalle.flatMap(x=>x.tramos));
  eq("tramo diciembre",tr.some(t=>t.mes==="2026-12"&&t.tasa_mensual===7.57),true);
  eq("tramo enero",tr.some(t=>t.mes==="2027-01"&&t.tasa_mensual===7.52),true);

  const cust={plan_tasas_mensuales:{"2026-12":8,"2027-01":6}};
  const cc=calcularPlan(d90,cust,hoy,{entrada_pct:60,cuotas:4});
  eq("config editable usa tasas propias",cc.tabla.filas[1].detalle[0].tramos[0].tasa_mensual,6);
  eq("febrero fallback última tasa",cc.tabla.tasas_mensuales["2027-02"],6);
  eq("interés positivo en fallback",cc.tabla.filas.every(f=>f.interes>0),true);
  eq("fecha inexistente rechazada",calcularPlan(d90,{},hoy,{entrada_pct:60,cuotas:1,primera_cuota:"2027-02-30"}).ok,false);

  const {terminosPlan,validarAceptacion}=await import("./plan_terminos.ts");
  const DD={...d90,cliente:"Cliente Ejemplo"};
  const R=calcularPlan(DD,{},hoy,{entrada_pct:60,cuotas:4});
  const tc=await terminosPlan(DD,R.tabla,{});
  const NL=String.fromCharCode(10);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(tc.texto+NL+NL+tc.texto_intereses)))).map(x=>x.toString(16).padStart(2,"0")).join("");
  eq("hash términos",tc.sha256,hash);
  for(const w of ["2. ENTRADA","3. CUOTAS","Banco Pichincha","2100267034","solo entra en vigencia","bloque","despachos","gestión de cobranza","8. SIN NOVACIÓN","nota de débito","1575","2109"]) eq("términos contienen "+w,tc.texto.toLowerCase().includes(w.toLowerCase()),true);
  eq("términos incluyen cuota 4",tc.texto.includes("Cuota 4"),true);
  const req=new Request("https://example.test",{headers:{"user-agent":"Prueba UA"}});
  const base={email:"ana@ejemplo.test",aceptacion:{terminos:true,intereses:true,nombre:"Ana Pérez",identificacion:"1710000000",cargo:"Gerente",version:tc.version,sha256:tc.sha256}};
  const V=async(ch)=>{const b=JSON.parse(JSON.stringify(base));Object.assign(b.aceptacion,ch);return await validarAceptacion(b,DD,R.tabla,{},req,"192.0.2.1");};
  eq("sin aceptación", (await validarAceptacion({},DD,R.tabla,{},req,"192.0.2.1")).ok,false);
  eq("sin términos",(await V({terminos:false})).ok,false);
  eq("sin intereses",(await V({intereses:false})).ok,false);
  eq("aceptación string rechazada",(await V({terminos:"true"})).ok,false);
  eq("sin nombre completo",(await V({nombre:"Ana"})).ok,false);
  eq("identificación inválida",(await V({identificacion:"123"})).ok,false);
  eq("sin cargo",(await V({cargo:""})).ok,false);
  eq("hash distinto",(await V({sha256:"0"})).ok,false);
  eq("versión distinta",(await V({version:"otra"})).ok,false);
  const good=await V({});
  eq("aceptación completa",good.ok,true);
  eq("evidencia ip",good.evidencia.ip,"192.0.2.1");
  eq("evidencia ua",good.evidencia.user_agent,"Prueba UA");
  eq("RUC 13 dígitos",(await V({identificacion:"1793194965001"})).ok,true);
}
console.log("RESULT ok="+ok+" fail="+fail);
if (fail) Deno.exit(1);
