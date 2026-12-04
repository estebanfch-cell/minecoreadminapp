// b592 Roles de pago (EFCH t1619u–t1626u). Cálculo PURO (sin DB). Empleador: Esteban Ferlito (persona natural).
// Como los roles reales de EFCH (Excel): cada línea se muestra a centavos pero los totales usan la precisión interna de los décimos
// (13ro = base/12, 14to = SBU/12 sin redondear) ⇒ Carmen 703.48 / 656.23 y Piedad 391.38 cuadran exacto. Montos ingresados (sueldo, aporte, FR, cuotas) a centavos.
export const RP_TASAS = {
  personal: 0.0945,
  patronal: 0.1115,
  fondo: 0.0833,
  sbu: {
    2026: 482
  }
};
const r2 = (x)=>Math.round((x + Number.EPSILON) * 100) / 100;
export const MESES = [
  "ENERO",
  "FEBRERO",
  "MARZO",
  "ABRIL",
  "MAYO",
  "JUNIO",
  "JULIO",
  "AGOSTO",
  "SEPTIEMBRE",
  "OCTUBRE",
  "NOVIEMBRE",
  "DICIEMBRE"
];
export function perIdx(p) {
  const [y, m] = p.split("-").map(Number);
  return y * 12 + (m - 1);
}
export function perDe(i) {
  return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`;
}
const iso = (y, m, d)=>new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
export function rango(p, corte) {
  const [y, m] = p.split("-").map(Number);
  if (corte === "26-25") {
    const pv = perDe(perIdx(p) - 1).split("-").map(Number);
    return {
      desde: iso(pv[0], pv[1], 26),
      hasta: iso(y, m, 25)
    };
  }
  return {
    desde: iso(y, m, 1),
    hasta: iso(y, m + 1, 0)
  };
}
export function sbu(y) {
  const k = Object.keys(RP_TASAS.sbu).map(Number).filter((a)=>a <= y).sort((a, b)=>b - a)[0];
  if (!k) throw new Error("SBU no configurado para " + y);
  if (k !== y) throw new Error(`SBU ${y} no configurado (último ${k}). Actualiza RP_TASAS.sbu.`);
  return RP_TASAS.sbu[k];
}
// Días trabajados (base 30) según ingreso/salida dentro del mes calendario.
export function dias(p, ingreso, salida) {
  const { desde, hasta } = rango(p, "calendario");
  if (ingreso && ingreso > hasta) return 0;
  if (salida && salida < desde) return 0;
  const ultimo = +hasta.slice(8, 10);
  const d0 = ingreso && ingreso > desde ? +ingreso.slice(8, 10) : 1;
  const d1 = salida && salida < hasta ? +salida.slice(8, 10) : ultimo;
  if (d0 === 1 && d1 === ultimo) return 30;
  return Math.min(30, d1 - d0 + 1);
}
// Fondo de reserva: desde el mes siguiente a cumplir 1 año (13.º mes). Mes del aniversario: proporcional a los días posteriores.
export function fondoFactor(p, ingreso) {
  if (!ingreso) return 0;
  const [y, m, d] = ingreso.split("-").map(Number);
  const ani = iso(y + 1, m, d);
  const { desde, hasta } = rango(p, "calendario");
  if (ani <= desde) return 1;
  if (ani > hasta) return 0;
  return Math.max(0, 30 - (+ani.slice(8, 10) - 1)) / 30;
}
export function calcular(e, p, ext = {}) {
  const y = +p.slice(0, 4), d = dias(p, e.fecha_ingreso, e.fecha_salida);
  const ing = [];
  ing.push({
    clave: "sueldo",
    etiqueta: "Sueldo",
    valor: r2(+e.sueldo * d / 30),
    aporta: true,
    en13: true
  });
  const reem = [];
  if (e.bono_rutas) {
    if ((e.bono_tipo || "reembolso") === "reembolso") reem.push({
      clave: "reembolso",
      etiqueta: e.bono_etiqueta || "Reembolso",
      valor: r2(ext.bono || 0),
      detalle: ext.bono_detalle
    }); // t1629u: no remunerativo
    else ing.push({
      clave: "bono",
      etiqueta: e.bono_etiqueta || "Bono",
      valor: r2(ext.bono || 0),
      aporta: !!e.bono_aporta,
      en13: !!e.bono_en13,
      detalle: ext.bono_detalle
    });
  }
  for (const c of e.conceptos || [])ing.push({
    clave: c.clave || c.etiqueta,
    etiqueta: c.etiqueta,
    valor: r2(+c.monto * (c.prorrateo === false ? 1 : d / 30)),
    aporta: !!c.aporta,
    en13: !!c.en13
  });
  const egr = [], nov = ext.novedades || [], pi = perIdx(p);
  for (const n of nov){
    if (n.anulado_at) continue;
    const np = n.fecha ? n.fecha.slice(0, 7) : null;
    if (n.tipo === "ingreso" && np === p) ing.push({
      clave: "nov:" + n.id,
      etiqueta: n.etiqueta || "Otro ingreso",
      valor: r2(+n.monto),
      aporta: !!n.aporta,
      en13: !!n.en13
    });
  }
  const base = r2(ing.filter((l)=>l.aporta).reduce((s, l)=>s + l.valor, 0));
  const b13 = r2(ing.filter((l)=>l.en13).reduce((s, l)=>s + l.valor, 0));
  if (e.decimos_mensual !== false) {
    ing.push({
      clave: "d13",
      etiqueta: "Décimo tercer sueldo",
      valor: r2(b13 / 12),
      raw: b13 / 12
    });
    ing.push({
      clave: "d14",
      etiqueta: "Décimo cuarto sueldo",
      valor: r2(sbu(y) / 12 * d / 30),
      raw: sbu(y) / 12 * d / 30
    });
  }
  const ff = e.fondo_reserva_modo === "mensual" ? fondoFactor(p, e.fecha_ingreso) : 0;
  if (ff > 0) ing.push({
    clave: "fondo",
    etiqueta: "Fondos de reserva",
    valor: r2(base * RP_TASAS.fondo * ff)
  });
  if (e.iess !== false) egr.push({
    clave: "iess",
    etiqueta: "Aporte personal IESS (9.45%)",
    valor: r2(base * RP_TASAS.personal)
  });
  for (const n of nov){
    if (n.anulado_at) continue;
    const np = n.fecha ? n.fecha.slice(0, 7) : null;
    if (n.tipo === "anticipo" && np && perIdx(np) + 1 === pi) egr.push({
      clave: "nov:" + n.id,
      etiqueta: n.etiqueta || "Anticipo",
      valor: r2(+n.monto)
    });
    else if ((n.tipo === "descuento" || n.tipo === "multa") && np === p) egr.push({
      clave: "nov:" + n.id,
      etiqueta: n.etiqueta || (n.tipo === "multa" ? "Multa" : "Descuento"),
      valor: r2(+n.monto),
      detalle: n.motivo
    });
    else if (n.tipo === "prestamo_quiro" || n.tipo === "prestamo_hipo") {
      const a = n.desde_periodo || np;
      if (!a || pi < perIdx(a) || n.hasta_periodo && pi > perIdx(n.hasta_periodo)) continue;
      egr.push({
        clave: "nov:" + n.id,
        etiqueta: n.etiqueta || (n.tipo === "prestamo_quiro" ? "Préstamo quirografario" : "Préstamo hipotecario"),
        valor: r2(+n.monto)
      });
    } else if (n.tipo === "prestamo_empresa") {
      const a = n.desde_periodo || (np ? perDe(perIdx(np) + 1) : null);
      if (!a) continue;
      const k = pi - perIdx(a);
      if (k < 0 || k % (n.cada_meses || 1)) continue;
      const ni = (n.cuota_inicial || 1) + k / (n.cada_meses || 1), N = n.cuotas || 1;
      if (ni > N) continue;
      const restantes = N - (n.cuota_inicial || 1) + 1, cu = r2(+n.monto / restantes);
      const valor = ni === N ? r2(+n.monto - cu * (restantes - 1)) : cu; // la última cuota absorbe el centavo
      egr.push({
        clave: "nov:" + n.id,
        etiqueta: n.etiqueta || "Préstamo",
        valor,
        cuota: `${ni}/${N}`,
        detalle: n.motivo
      });
    }
  }
  for (const l of [
    ...ing,
    ...egr
  ])if (l.raw === undefined) delete l.raw;
  const reembolsos = reem.filter((l)=>l.valor !== 0), tr = r2(reembolsos.reduce((s, l)=>s + l.valor, 0));
  const ingresos = ing.filter((l)=>l.valor !== 0), egresos = egr.filter((l)=>l.valor !== 0);
  const tiR = ingresos.reduce((s, l)=>s + (l.raw ?? l.valor), 0), teR = egresos.reduce((s, l)=>s + (l.raw ?? l.valor), 0), ti = r2(tiR), te = r2(teR);
  const pat = e.iess !== false ? r2(base * RP_TASAS.patronal) : 0;
  return {
    periodo: p,
    mes: MESES[+p.slice(5, 7) - 1] + " " + y,
    del: rango(p, "calendario"),
    dias: d,
    base_aportable: base,
    base_13: b13,
    ingresos,
    egresos,
    total_ingresos: ti,
    total_egresos: te,
    total_reembolsos: tr,
    reembolsos,
    neto: r2(tiR + tr - teR),
    iess_patronal: pat,
    costo_empleador: r2(ti + pat),
    negativo: tiR + tr - teR < 0
  };
}
