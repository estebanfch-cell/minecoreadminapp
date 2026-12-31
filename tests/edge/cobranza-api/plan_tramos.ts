// MD-78 — Plan de pagos por tramos (escalera). Cálculo puro, sin BD. Lo usa cobranza-api para token_get / token_plan_preview / token_plan.
// Reglas EFCH (2026-12-31): entrada obligatoria según atraso; más entrada => más cuotas (máx. 4); cuotas cada 15 días;
// interés simple desde el vencimiento de cada factura a la tasa máxima convencional BCE + recargo por mora según días de atraso.
// Todos los parámetros salen de app.settings k='cxc_escalera' (editables). plan_tramos_activo=false vuelve al plan anterior.
import { addDays, r2 } from "./comun.ts";

export const PLAN_DEF = {
  plan_tramos_activo: true,
  // BCE, tasa máxima convencional anual por mes. REGLA PERMANENTE: cada día usa la tasa de su mes.
  plan_tasas_mensuales: {
    "2026-08": 7.86,
    "2026-09": 7.72,
    "2026-10": 7.89,
    "2026-11": 7.74,
    "2026-12": 7.57,
    "2027-01": 7.52
  },
  plan_cuentas_pago: "Banco Pichincha — Cuenta corriente: 2100267034 — Nombre de cuenta: MINECORE SAS — RUC: 1793194965001",
  plan_base_dias: 365,
  plan_monto_minimo: 1000,
  plan_atraso_max_dias: 90,
  plan_entrada_tramos: [
    { hasta_dias: 30, entrada_min_pct: 40 },
    { hasta_dias: 60, entrada_min_pct: 50 },
    { hasta_dias: 90, entrada_min_pct: 60 }
  ],
  plan_cuotas_por_entrada: [
    { entrada_desde_pct: 0, max_cuotas: 2 },
    { entrada_desde_pct: 50, max_cuotas: 3 },
    { entrada_desde_pct: 60, max_cuotas: 4 }
  ],
  plan_recargos_mora: [
    { hasta_dias: 15, recargo_pct: 5 },
    { hasta_dias: 30, recargo_pct: 7 },
    { hasta_dias: 60, recargo_pct: 9 },
    { hasta_dias: null, recargo_pct: 10 }
  ],
  plan_entrada_max_dias: 3,
  plan_primera_max_dias_tras_entrada: 7,
  plan_intervalo_dias: 15
};

export const TEXTO_LEGAL = "Interés simple sobre el capital vencido de cada factura, contado desde el día siguiente a su vencimiento, sin intereses sobre intereses (Código Civil, arts. 1575 y 2109). Tasa: tasa máxima convencional del Banco Central del Ecuador del mes de cada día más el recargo por mora según los días de atraso.";
export const TEXTO_INCUMPLIMIENTO = "Si incumple una cuota, el plan queda sin efecto, se exige el saldo total y el crédito queda bloqueado.";
export const TEXTO_ENTRADA = "La entrada es obligatoria y debe pagarse antes de que el plan entre en vigencia.";

const num = (x, d)=>Number.isFinite(Number(x)) ? Number(x) : d;
export function planCfg(c) {
  const o = { ...PLAN_DEF };
  for (const k of Object.keys(PLAN_DEF)) if (c && c[k] !== undefined && c[k] !== null) o[k] = c[k];
  o.plan_tasas_mensuales = limpiarTasas(o.plan_tasas_mensuales);
  o.plan_base_dias = num(o.plan_base_dias, 365) || 365;
  return o;
}
function limpiarTasas(t) {
  const out = {};
  if (t && typeof t === "object" && !Array.isArray(t)) for (const [k, v] of Object.entries(t)) {
    const x = Number(v);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(k) && Number.isFinite(x) && x > 0) out[k] = x;
  }
  return Object.keys(out).length ? out : { ...PLAN_DEF.plan_tasas_mensuales };
}
/** Tasa del mes del día; si ese mes no está cargado, la del último mes conocido. Nunca 0. */
export function tasaMes(P, fecha) {
  const t = P.plan_tasas_mensuales || PLAN_DEF.plan_tasas_mensuales;
  const m = String(fecha).slice(0, 7);
  if (Number(t[m]) > 0) return { mes: m, tasa: Number(t[m]), respaldo: false };
  const ks = Object.keys(t).sort();
  const last = ks[ks.length - 1];
  return { mes: last, tasa: Number(t[last]), respaldo: true };
}
export const diasEntre = (a, b)=>Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400e3);

export function diasAtraso(facturas, hoy) {
  let mx = 0;
  for (const f of facturas || []) if (f.vence && f.vence < hoy && Number(f.saldo) > 0.005) mx = Math.max(mx, diasEntre(f.vence, hoy));
  return mx;
}
export function entradaMinPct(atraso, P) {
  const tr = [...P.plan_entrada_tramos].sort((a, b)=>a.hasta_dias - b.hasta_dias);
  for (const t of tr) if (atraso <= t.hasta_dias) return Number(t.entrada_min_pct);
  return Number(tr[tr.length - 1].entrada_min_pct);
}
export function maxCuotasPorEntrada(pct, P) {
  let m = 1;
  for (const t of [...P.plan_cuotas_por_entrada].sort((a, b)=>a.entrada_desde_pct - b.entrada_desde_pct)) if (pct + 1e-9 >= Number(t.entrada_desde_pct)) m = Number(t.max_cuotas);
  return Math.min(4, Math.max(1, m));
}
export function recargoPct(dias, P) {
  if (dias <= 0) return 0;
  for (const t of P.plan_recargos_mora) if (t.hasta_dias == null || dias <= Number(t.hasta_dias)) return Number(t.recargo_pct);
  return Number(P.plan_recargos_mora[P.plan_recargos_mora.length - 1].recargo_pct);
}

/** Condiciones del plan para un cliente (lo que la página muestra). */ export function condiciones(d, c, hoy) {
  const P = planCfg(c);
  const saldo = r2(d.saldo);
  const atraso = diasAtraso(d.facturas, hoy);
  const motivos = [];
  if (atraso > Number(P.plan_atraso_max_dias)) motivos.push("atraso");
  if (saldo < Number(P.plan_monto_minimo) - 0.005) motivos.push("monto");
  if (saldo <= 0) motivos.push("sin_saldo");
  const emin = entradaMinPct(atraso, P);
  const elegible = motivos.length === 0;
  let mensaje = "";
  if (!elegible) {
    const partes = [];
    if (motivos.includes("atraso")) partes.push(`su factura más atrasada tiene ${atraso} días de atraso (más de ${P.plan_atraso_max_dias})`);
    if (motivos.includes("monto")) partes.push(`su saldo total es menor a $${Number(P.plan_monto_minimo).toLocaleString("en-US")}`);
    mensaje = motivos.includes("sin_saldo") ? "No hay saldo pendiente." : `Por ahora no hay plan de pagos en línea porque ${partes.join(" y ")}. Puede pagar el total o indicarnos una fecha de pago; si necesita otra alternativa, escríbanos a cobranzas@minecore.ec.`;
  }
  const opciones = [];
  if (elegible) for (let e = Math.ceil(emin); e <= 99; e++) opciones.push({ entrada_pct: e, max_cuotas: maxCuotasPorEntrada(e, P) });
  return {
    modelo: "tramos",
    elegible,
    motivos,
    mensaje,
    saldo,
    dias_atraso: atraso,
    entrada_min_pct: emin,
    entrada_min_monto: r2(saldo * emin / 100),
    entrada_max_pct: 99,
    entrada_min_fecha: hoy,
    entrada_max_fecha: addDays(hoy, Number(P.plan_entrada_max_dias)),
    primera_max_dias_tras_entrada: Number(P.plan_primera_max_dias_tras_entrada),
    intervalo_dias: Number(P.plan_intervalo_dias),
    tasa_anual: tasaMes(P, hoy).tasa,
    tasa_mes: tasaMes(P, hoy).mes,
    tasas_mensuales: P.plan_tasas_mensuales,
    recargos_mora: P.plan_recargos_mora,
    cuotas_por_entrada: P.plan_cuotas_por_entrada,
    opciones_entrada: opciones,
    texto_legal: TEXTO_LEGAL,
    texto_incumplimiento: TEXTO_INCUMPLIMIENTO,
    texto_entrada: TEXTO_ENTRADA
  };
}

/** Interés simple de una factura entre dos fechas: suma día a día sobre el capital vencido, con el recargo del día de atraso. */
function interesTramo(f, desde, hasta, P) {
  // días de mora d = fecha - vence; el interés corre en los días d = 1, 2, ... hasta (hasta - vence)
  if (!f.vence || f.capital <= 0.0000001) return { interes: 0, detalle: [] };
  const d0 = Math.max(1, diasEntre(f.vence, desde) + 1);
  const d1 = diasEntre(f.vence, hasta);
  let interes = 0;
  const det = [];
  for (let d = d0; d <= d1; d++) {
    const rec = recargoPct(d, P);
    const dia = addDays(f.vence, d);
    const tm = tasaMes(P, dia);
    const tasa = tm.tasa * (1 + rec / 100);
    const x = f.capital * tasa / 100 / Number(P.plan_base_dias);
    interes += x;
    const last = det[det.length - 1];
    if (last && last.recargo_pct === rec && last.mes === dia.slice(0, 7)) { last.dias++; last.interes += x; }
    else det.push({ desde_dia: d, mes: dia.slice(0, 7), mes_tasa: tm.mes, tasa_mensual: tm.tasa, tasa_respaldo: tm.respaldo, dias: 1, recargo_pct: rec, tasa_efectiva: Math.round(tasa * 10000) / 10000, interes: x });
  }
  return { interes, detalle: det };
}

/**
 * Calcula el plan. sel = { entrada_pct | entrada_monto, fecha_entrada, cuotas, primera_cuota }.
 * Devuelve { ok:false, error } o { ok:true, tabla, condiciones }.
 */ export function calcularPlan(d, c, hoy, sel) {
  const P = planCfg(c);
  const C = condiciones(d, c, hoy);
  if (!C.elegible) return { ok: false, error: C.mensaje, condiciones: C, codigo: "no_elegible" };
  const saldo = C.saldo;
  // entrada
  let montoEntrada;
  if (sel.entrada_monto != null && sel.entrada_monto !== "") montoEntrada = r2(Number(sel.entrada_monto));
  else if (sel.entrada_pct != null && sel.entrada_pct !== "") montoEntrada = r2(saldo * Number(sel.entrada_pct) / 100);
  else montoEntrada = C.entrada_min_monto;
  if (!Number.isFinite(montoEntrada) || montoEntrada <= 0) return { ok: false, error: "Indique la entrada.", condiciones: C };
  const pct = Math.round(montoEntrada / saldo * 10000) / 100;
  if (montoEntrada + 0.005 < C.entrada_min_monto) return { ok: false, error: `La entrada mínima es ${C.entrada_min_pct}% (${C.entrada_min_monto.toFixed(2)} USD) según sus ${C.dias_atraso} días de atraso.`, condiciones: C };
  if (pct > 99 + 1e-9 || montoEntrada >= saldo - 0.005) return { ok: false, error: "La entrada debe ser menor al saldo total. Para pagar todo use «Indicar fecha de pago».", condiciones: C };
  const maxN = maxCuotasPorEntrada(montoEntrada / saldo * 100, P);
  const n = sel.cuotas == null || sel.cuotas === "" ? 1 : Number(sel.cuotas);
  if (!Number.isInteger(n) || n < 1 || n > maxN) return { ok: false, error: `Con una entrada de ${pct}% puede elegir entre 1 y ${maxN} cuota${maxN > 1 ? "s" : ""}.`, condiciones: C, max_cuotas: maxN };
  // fechas
  const iso = (s)=>typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T12:00:00Z")) && new Date(s + "T12:00:00Z").toISOString().slice(0, 10) === s;
  const fe = sel.fecha_entrada == null || sel.fecha_entrada === "" ? hoy : sel.fecha_entrada;
  if (!iso(fe) || fe < C.entrada_min_fecha || fe > C.entrada_max_fecha) return { ok: false, error: `La fecha de la entrada debe estar entre el ${C.entrada_min_fecha} y el ${C.entrada_max_fecha}.`, condiciones: C };
  const pMin = fe, pMax = addDays(fe, Number(P.plan_primera_max_dias_tras_entrada));
  const f1 = sel.primera_cuota == null || sel.primera_cuota === "" ? pMax : sel.primera_cuota;
  if (!iso(f1) || f1 < pMin || f1 > pMax) return { ok: false, error: `La fecha de la primera cuota debe estar entre el ${pMin} y el ${pMax}.`, condiciones: C };

  // facturas ordenadas de la más antigua a la más nueva
  const F = (d.facturas || []).filter((f)=>Number(f.saldo) > 0.005).map((f, i)=>({
    factura: f.factura, cuota: f.cuota || null, vence: f.vence ? String(f.vence).slice(0, 10) : null,
    capital: r2(f.saldo), interes_pend: 0, i
  })).sort((a, b)=>String(a.vence || "9999").localeCompare(String(b.vence || "9999")) || a.i - b.i);
  const sumaCap = r2(F.reduce((s, f)=>s + f.capital, 0));
  if (Math.abs(sumaCap - saldo) > 0.05) return { ok: false, error: "No se pudo calcular el plan con el detalle de facturas. Escríbanos a cobranzas@minecore.ec.", condiciones: C };

  const fechas = [fe];
  for (let k = 0; k < n; k++) fechas.push(addDays(f1, k * Number(P.plan_intervalo_dias)));
  const restante = r2(saldo - montoEntrada);
  const pagos = [montoEntrada];
  for (let k = 1; k <= n; k++) pagos.push(k === n ? r2(restante - r2(restante / n) * (n - 1)) : r2(restante / n));

  const filas = [];
  let prev = "1900-01-01"; // desde el vencimiento de cada factura: incluye el interés corrido hasta hoy, que se cobra junto con la entrada
  const detalleFacturas = {};
  for (let k = 0; k < fechas.length; k++) {
    const fecha = fechas[k];
    let intPeriodo = 0;
    const detFila = [];
    for (const f of F) {
      const r = interesTramo(f, prev, fecha, P);
      if (r.interes > 0) {
        f.interes_pend += r.interes;
        intPeriodo += r.interes;
        const key = f.factura + (f.cuota ? " " + f.cuota : "");
        detFila.push({
          factura: key,
          capital_base: r2(f.capital),
          dias_atraso_al_pago: f.vence ? Math.max(0, diasEntre(f.vence, fecha)) : 0,
          interes: r2(r.interes),
          tramos: r.detalle.map((t)=>({ ...t, interes: r2(t.interes) }))
        });
        (detalleFacturas[key] ??= { factura: key, vence: f.vence, interes: 0 }).interes += r.interes;
      }
    }
    // El pago de capital de esta fila es fijo (entrada elegida o parte igual del resto); el interés vencido se cobra encima, nunca se capitaliza.
    let cap = pagos[k];
    const aplic = [];
    for (const f of F) {
      if (cap <= 0.0000001) break;
      const x = Math.min(cap, f.capital);
      if (x > 0) {
        f.capital -= x;
        cap -= x;
        aplic.push({ factura: f.factura, cuota: f.cuota, capital: r2(x) });
      }
    }
    let intPag = 0;
    for (const f of F) {
      if (f.interes_pend > 0) {
        intPag += f.interes_pend;
        const a = aplic.find((z)=>z.factura === f.factura && z.cuota === f.cuota);
        if (a) a.interes = r2(f.interes_pend);
        else aplic.push({ factura: f.factura, cuota: f.cuota, interes: r2(f.interes_pend) });
        f.interes_pend = 0;
      }
    }
    const saldoCap = F.reduce((s, f)=>s + f.capital, 0);
    filas.push({
      n: k,
      tipo: k === 0 ? "entrada" : "cuota",
      fecha,
      capital: r2(pagos[k] - cap),
      interes: r2(intPag),
      monto: r2(pagos[k] - cap + intPag),
      interes_generado_periodo: r2(intPeriodo),
      saldo_capital: r2(saldoCap),
      saldo: r2(saldoCap),
      detalle: detFila,
      aplicacion: aplic
    });
    prev = fecha;
  }
  const tasasUsadas = {};
  for (const f of filas) for (const x of f.detalle) for (const t of x.tramos) tasasUsadas[t.mes] = t.tasa_mensual;
  tasasUsadas[hoy.slice(0, 7)] = tasaMes(P, hoy).tasa;
  const totalInteres = r2(filas.reduce((s, f)=>s + f.interes, 0));
  const totalPagar = r2(filas.reduce((s, f)=>s + f.monto, 0));
  const cuotasFilas = filas.filter((f)=>f.tipo === "cuota");
  return {
    ok: true,
    condiciones: C,
    tabla: {
      modelo: "tramos",
      saldo,
      dias_atraso: C.dias_atraso,
      entrada_min_pct: C.entrada_min_pct,
      entrada_pct: pct,
      entrada_monto: filas[0].monto,
      fecha_entrada: fe,
      cuotas: n,
      max_cuotas: maxN,
      cuotas_permitidas: Array.from({ length: maxN }, (_, i)=>i + 1),
      primera_cuota: f1,
      primera_min: pMin,
      primera_max: pMax,
      intervalo_dias: Number(P.plan_intervalo_dias),
      tasa_anual: tasaMes(P, hoy).tasa,
      tasa_mes: tasaMes(P, hoy).mes,
      tasas_mensuales: tasasUsadas,
      base_dias: Number(P.plan_base_dias),
      cuota: cuotasFilas.length ? cuotasFilas[0].monto : 0,
      total_capital: saldo,
      total_interes: totalInteres,
      total_a_pagar: totalPagar,
      filas,
      interes_por_factura: Object.values(detalleFacturas).map((x)=>({ ...x, interes: r2(x.interes) })),
      texto_legal: TEXTO_LEGAL,
      texto_incumplimiento: TEXTO_INCUMPLIMIENTO,
      texto_entrada: TEXTO_ENTRADA
    }
  };
}
