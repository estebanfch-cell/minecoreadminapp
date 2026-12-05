// b772: regla permanente de retenciones a proveedor + «Caja a 30 días» con total.
//   deno run -A tests/cxp_retenciones_b772.ts
// Prueba el código REAL de ventas-api (dash.ts, compras.ts) y de portal-api (perm.ts) con un `sql` simulado:
//  1. Una OC con su retención ya registrada (pago RETENCIÓN) tiene saldo 0 → no cuenta como deuda en Por pagar ni en Caja.
//  2. Las retenciones sin N° de comprobante salen aparte como «pendientes de emitir» y NO suman a la deuda.
//  3. Una OC recibida cuyo saldo es una retención típica (2 % renta + 30 % IVA) se avisa como «posible retención sin registrar» (caso típico 2 % renta + 30 % IVA = $116.35).
//  4. Caja a 30 días trae «cobrar de total cartera normal» y «pagar de total recibido».
//  5. Quien tiene $saldos=0, $precios=0 o sin dash.montos NO recibe ninguno de los montos nuevos.
//  6. Registrar una retención: monto positivo, ≤ saldo, método normalizado, nota «pendiente de emitir» si no hay N°.
import { dash, retTipica } from "./edge/ventas-api/dash.ts";
import { compras, esRetencion, notaRetencion, RET_PENDIENTE_NOTA } from "./edge/ventas-api/compras.ts";
import { filtrarCampos, filtrarSub } from "./edge/portal-api/perm.ts";

let fallos = 0;
const ck = (n: string, c: unknown, x = "")=>{
  console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : " " + x));
  if (!c) fallos++;
};
const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const mas = (d: number)=>new Date(Date.parse(hoy + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);

// ---- fixtures: OCs con saldo abierto (balance>0.05), ya con las retenciones restadas como pagos
const po = [
  // T1: recibida, vence en 10 días → entra en 30 días
  { oc: "MCOR-PO-T1", proveedor: "Proveedor T1", fecha: mas(-20), vence: mas(10), total: 1000, saldo: 1000, pagado: 0, subtotal: 869.57, iva: 130.43, inv: "fulfilled", estado: "Fulfilled", recsub: 869.57 },
  // T2: recibida, vence en 60 días → total, pero no 30 días
  { oc: "MCOR-PO-T2", proveedor: "Proveedor T1", fecha: mas(-10), vence: mas(60), total: 2000, saldo: 2000, pagado: 0, subtotal: 1739.13, iva: 260.87, inv: "fulfilled", estado: "Fulfilled", recsub: 1739.13 },
  // T3 SIN retención registrada: saldo = 2 % de 1790 + 30 % de 268.50 = 116.35
  { oc: "MCOR-PO-T3", proveedor: "Proveedor T3", fecha: mas(-30), vence: mas(-5), total: 2058.5, saldo: 116.35, pagado: 1942.15, subtotal: 1790, iva: 268.5, inv: "fulfilled", estado: "Fulfilled", recsub: 1790 }
];
const retPend = [
  { oc: "MCOR-PO-T9", proveedor: "Proveedor T9", fecha: mas(-100), monto: 43.03 }
];
const ovs = [
  // factura abierta que vence en 5 días ($500) y otra que vence en 80 días ($300) → cartera normal 800, vence30 500
  { id: "o1", ov: "MCOR-SO-T1", cliente: "Cliente A", fecha: mas(-20), sub: 500, iva: 0, total: 500, pagado: 0, inv: "fulfilled", cot: false, fact: true, nfact: "001-001-000000001", ffact: mas(-25), vence: mas(5), vence_of: mas(5), quote_number: null, fpago: null, costo: 100, entrega: mas(-20), tipo: "", location_id: null },
  { id: "o2", ov: "MCOR-SO-T2", cliente: "Cliente B", fecha: mas(-20), sub: 300, iva: 0, total: 300, pagado: 0, inv: "fulfilled", cot: false, fact: true, nfact: "001-001-000000002", ffact: mas(-5), vence: mas(80), vence_of: mas(80), quote_number: null, fpago: null, costo: 50, entrega: mas(-20), tipo: "", location_id: null }
];

function mkSql(poRows: unknown[], retRows: unknown[]) {
  let n = 0;
  const f = (strings: TemplateStringsArray, ..._v: unknown[])=>{
    n++;
    const t = strings.join("?");
    if (/app\.dash_cache/.test(t)) return Promise.resolve([]);
    // cargar(): ovs, pg, po, inv, lin, pend, stk, sq, comp, bajo, ret (en este orden)
    const i = n;
    const R: Record<number, unknown[]> = { 1: ovs, 3: poRows, 11: retRows };
    return Promise.resolve(R[i] || []);
  };
  (f as unknown as { json: (x: unknown)=>unknown }).json = (x)=>x;
  return f;
}
async function cfo(poRows: unknown[], retRows: unknown[]) {
  // dash() toma `fresh` para saltarse el caché; el sql simulado devuelve [] para el caché igualmente
  const r = await dash("dash_cfo", { fresh: true, fromDate: hoy.slice(0, 8) + "01", toDate: hoy, tab: "mes" }, mkSql(poRows, retRows) as never, (async ()=>({})) as never) as Record<string, any>;
  return r;
}

// 1+2+3+4: con la OC de T3 AÚN sin retención
let r = await cfo(po, retPend);
const cxp = r.cxp || (r.cfo && r.cfo.cxp), caja = r.caja30 || (r.cfo && r.cfo.caja30);
ck("hay cxp y caja30 en la respuesta", !!cxp && !!caja, JSON.stringify(Object.keys(r)));
const deuda1 = cxp.deuda;
ck("Por pagar suma las 3 OC con saldo (1000+2000+116.35)", Math.abs(deuda1 - 3116.35) < 0.01, String(deuda1));
const sp = cxp.total_retenciones.saldo_pendientes;
ck("retenciones pendientes de emitir listadas aparte (n=1, 43.03)", sp.n === 1 && Math.abs(sp.total - 43.03) < 0.001 && sp.lista[0].oc === "MCOR-PO-T9");
ck("detecta posible retención sin registrar (2 % renta + 30 % IVA)", sp.posibles.length === 1 && sp.posibles[0].oc === "MCOR-PO-T3" && sp.posibles[0].sugerencia === "2 % renta + 30 % IVA", JSON.stringify(sp.posibles));
ck("las retenciones pendientes NO se suman a la deuda", Math.abs(deuda1 - 3116.35) < 0.01);
const sc = caja.total_caja.saldo_caja;
ck("caja30 no expone neto/cobrar/pagar sueltos (van en saldo_caja para que perm.ts los quite)", caja.neto===undefined && caja.cobrar===undefined && caja.pagar===undefined, JSON.stringify(caja));
ck("Caja: pagar a 30 días = 1000+116.35 (T3 vencida) de 3116.35 total", Math.abs(sc.pagar - 1116.35) < 0.01 && Math.abs(sc.pagarDe - 3116.35) < 0.01, JSON.stringify(caja));
ck("Caja: pagarDespues30 = 2000", Math.abs(sc.pagarDespues30 - 2000) < 0.01, String(sc.pagarDespues30));
ck("Caja: cobrar 500 de 800 cartera normal, después de 30 días 300", Math.abs(sc.cobrar - 500) < 0.01 && Math.abs(sc.cobrarDe - 800) < 0.01 && Math.abs(sc.cobrarDespues30 - 300) < 0.01, JSON.stringify(caja));
ck("Caja: neto = 500 - 1116.35", Math.abs(sc.neto - (500-1116.35)) < 0.01, String(sc.neto));

// Con la retención de T3 ya registrada la OC sale del saldo (balance 0 → no llega a la consulta)
const poSin = po.filter((x)=>x.oc !== "MCOR-PO-T3");
const retConMinga = [...retPend, { oc: "MCOR-PO-T3", proveedor: "Proveedor T3", fecha: hoy, monto: 116.35 }];
r = await cfo(poSin, retConMinga);
const c2 = r.cxp || r.cfo.cxp, k2 = r.caja30 || r.cfo.caja30;
ck("con la retención registrada la deuda baja a 3000 y Caja pagar a 1000", Math.abs(c2.deuda - 3000) < 0.01 && Math.abs(k2.total_caja.saldo_caja.pagar - 1000) < 0.01 && Math.abs(k2.total_caja.saldo_caja.pagarDe - 3000) < 0.01);
ck("…y la retención queda como pendiente de emitir (116.35 + 43.03), sin 'posibles'", Math.abs(c2.total_retenciones.saldo_pendientes.total - 159.38) < 0.001 && c2.total_retenciones.saldo_pendientes.posibles.length === 0);
ck("el proveedor T3 ya no figura entre los proveedores con deuda", !(c2.proveedores || []).some((p: any)=>/Proveedor T3/.test(p.proveedor)));

// detector de retención típica: sin falsos positivos groseros
ck("retTipica(1790, 268.5, 116.35) = 2 % renta + 30 % IVA", retTipica(1790, 268.5, 116.35)?.sugerencia === "2 % renta + 30 % IVA");
ck("retTipica no avisa un saldo grande ni 0", retTipica(1790, 268.5, 1500) === null && retTipica(1790, 268.5, 0) === null);
ck("retTipica no avisa sin subtotal", retTipica(0, 0, 10) === null);

// 5: permisos. Cada usuario lo ve o no EXACTAMENTE como el resto de montos del dashboard.
const clon = ()=>JSON.parse(JSON.stringify(r));
const tieneNuevos = (x: any)=>/saldo_caja|saldo_pendientes/.test(JSON.stringify(x)); // el contenedor vacío no filtra nada; lo que importa es que no queden montos
const admin = { r: "admin", m: [] }, ok = { r: "usuario", m: ["dashboard", "$saldos=1", "$precios=1"] };
const sinSaldos = { r: "usuario", m: ["dashboard", "$saldos=0", "$precios=1"] }, sinPrecios = { r: "usuario", m: ["dashboard", "$saldos=1", "$precios=0"] };
const sinMontos = { r: "usuario", m: ["dashboard", "$saldos=1", "$precios=1", "~dash.montos=0"] }, oswal = { r: "usuario", m: ["dashboard", "$saldos=0", "$precios=0"] };
const vista = (u: any)=>filtrarSub(u, "dash_cfo", {}, filtrarCampos(u, clon()));
ck("admin ve los montos nuevos", tieneNuevos(vista(admin)));
ck("usuario con $saldos=1 y $precios=1 ve los montos nuevos", tieneNuevos(vista(ok)));
ck("$saldos=0 NO ve ni totales de Caja ni retenciones", !tieneNuevos(vista(sinSaldos)));
ck("$precios=0 NO ve ni totales de Caja ni retenciones", !tieneNuevos(vista(sinPrecios)));
ck("sin dash.montos NO ve ni totales de Caja ni retenciones", !tieneNuevos(vista(sinMontos)));
ck("Oswal ($saldos=0, $precios=0) NO ve ninguno", !tieneNuevos(vista(oswal)));
ck("…y no queda ningún número nuevo suelto (cobrarDe, pagarDe, posibles, saldo_pendientes)", !/cobrarDe|pagarDe|saldo_pendientes|cobrarDespues30|pagarDespues30|posibles/.test(JSON.stringify(vista(oswal))));
const cajaFiltrada = (u: any)=>{
  const k = vista(u).caja30 || (vista(u).cfo && vista(u).cfo.caja30) || {};
  return JSON.stringify(k);
};
const veCaja30 = (u: any)=>/"neto"\s*:|"cobrar"\s*:|"pagar"\s*:|"cobrarDe"\s*:|"pagarDe"\s*:/.test(cajaFiltrada(u));
ck("admin ve caja30.neto/cobrar/pagar (dentro de saldo_caja)", veCaja30(admin));
ck("usuario con permisos ve caja30.neto/cobrar/pagar", veCaja30(ok));
ck("$saldos=0 NO ve caja30.neto/cobrar/pagar (el hueco de las claves sueltas quedó cerrado)", !veCaja30(sinSaldos), cajaFiltrada(sinSaldos));
ck("$precios=0 NO ve caja30.neto/cobrar/pagar", !veCaja30(sinPrecios), cajaFiltrada(sinPrecios));
ck("sin dash.montos NO ve caja30.neto/cobrar/pagar", !veCaja30(sinMontos), cajaFiltrada(sinMontos));
ck("Oswal NO ve caja30.neto/cobrar/pagar ni los totales", !veCaja30(oswal), cajaFiltrada(oswal));

// 6: registrar una retención en la OC
ck("esRetencion reconoce RETENCIÓN / retencion / Retención", esRetencion("RETENCIÓN") && esRetencion("retencion") && esRetencion(" Retención IVA") && !esRetencion("TRANSFERENCIA LOCAL"));
ck("nota sin N° = pendiente de emitir", notaRetencion("", "") === RET_PENDIENTE_NOTA && notaRetencion(null, undefined) === RET_PENDIENTE_NOTA);
ck("nota con N° = «Retención N° …»", notaRetencion("001-001-000000217", "") === "Retención N° 001-001-000000217");
ck("al poner el N° después, la nota automática se actualiza; una nota escrita a mano se respeta", notaRetencion("001-001-000000217", undefined, RET_PENDIENTE_NOTA) === "Retención N° 001-001-000000217" && notaRetencion("001-001-1", "Pagada por caja chica", RET_PENDIENTE_NOTA) === "Pagada por caja chica" && notaRetencion("", undefined, "Pagada por caja chica") === "Pagada por caja chica");

// po_payment con sql simulado: inserta el pago RETENCIÓN, valida monto y saldo
function sqlPago(saldoOC: number) {
  const calls: { t: string; v: unknown[] }[] = [];
  const f: any = (strings: TemplateStringsArray, ...v: unknown[])=>{
    const t = strings.join("?");
    calls.push({ t, v });
    if (/from app\.purchase_orders p where p\.id=/.test(t)) return Promise.resolve([{ r: saldoOC }]);
    if (/select .*from app\.purchase_orders/i.test(t) && /order_number|\bid\b/.test(t)) return Promise.resolve([{ id: "po1", order_number: "MCOR-PO-T3", total: 2058.5, amount_paid: 1942.15, balance: saldoOC, vendor_id: "v1", subtotal: 1790, tax1: 268.5, is_cancelled: false }]);
    return Promise.resolve([]);
  };
  f.json = (x: unknown)=>x;
  const origCall = f;
  // sql(obj) para `insert into app.po_payments ${sql({...})}` devuelve el objeto para inspeccionarlo
  const proxy: any = new Proxy(origCall, { apply(t, th, args) {
    if (args.length === 1 && args[0] && !Array.isArray(args[0]) && typeof args[0] === "object" && !("raw" in args[0])) { calls.push({ t: "OBJ", v: [args[0]] }); return args[0]; }
    return Reflect.apply(t, th, args);
  } });
  return { sql: proxy, calls };
}
{
  const { sql, calls } = sqlPago(116.35);
  let err = "";
  try { await compras("po_payment", { id: "po1", amount: 116.35, metodo: "retención", referencia: "" }, sql, "t", "efch"); } catch (e) { err = String((e as Error).message || e); }
  const ins = calls.find((c)=>c.t === "OBJ" && (c.v[0] as any).payment_method);
  ck("po_payment RETENCIÓN sin N°: se inserta con método normalizado, referencia vacía y nota pendiente", !!ins && (ins!.v[0] as any).payment_method === "RETENCIÓN" && (ins!.v[0] as any).reference_number === null && (ins!.v[0] as any).remarks === RET_PENDIENTE_NOTA, err + JSON.stringify(calls.map((c)=>c.t.slice(0, 60))));
}
{
  const { sql } = sqlPago(116.35);
  let err = "";
  try { await compras("po_payment", { id: "po1", amount: 500, metodo: "RETENCIÓN" }, sql, "t", "efch"); } catch (e) { err = String((e as Error).message || e); }
  ck("po_payment RETENCIÓN mayor al saldo se rechaza", /supera el saldo/.test(err), err);
  err = "";
  try { await compras("po_payment", { id: "po1", amount: -10, metodo: "RETENCIÓN" }, sql, "t", "efch"); } catch (e) { err = String((e as Error).message || e); }
  ck("po_payment RETENCIÓN negativa se rechaza", /positivo/.test(err), err);
}
if (fallos) { console.log("FALLOS:", fallos); Deno.exit(1); }
console.log("OK cxp_retenciones_b772");
