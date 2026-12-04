import { mcRound } from './round.ts';
// t871/t872/t873/t874 (EFCH): calificación FLEXIBLE v2 + tiempo real de pago + propuesta puntual + snapshots.
// Todo detrás de bandera: CREDITO_FLEX=1 en la función, o b.formula="flex" (vista previa admin). Sin bandera, nada cambia.
export const FLEX_VER = "flex2";
// t875: versión de fórmula. CREDITO_FLEX=1 → flex2 · CREDITO_FLEX=3 → flex3 (con frecuencia de pago). b.formula="flex3" = vista previa.
export function flexVer(b) {
  const e = Deno.env.get("CREDITO_FLEX");
  if (b?.formula === "flex5" || e === "5" && !b?.formula) return "flex5";
  if (b?.formula === "flex4" || e === "4" && !b?.formula) return "flex4";
  if (b?.formula === "flex3") return "flex3";
  if (b?.formula === "flex2") return "flex2";
  if (e === "3") return "flex3";
  if (e === "1" || b?.formula === "flex") return "flex2";
  return null;
}
export const FORMULA_FLEX3 = "Igual que flex2 (Valor 30 + Confiabilidad 30 + Puntualidad 25 + Al día 15 − 5 por bloqueo/extensión) MÁS un bono por frecuencia de pago que solo suma (máx. 100): " + "Semanal (pagos cada ≤ 10 días) +8 · Quincenal (≤ 20 d) +6 · Mensual (≤ 40 d) +3 · Irregular 0. Intervalo = mediana de días entre fechas de pago distintas (últimos 6 meses; 12 si hay pocas; sin retenciones/NC); semanal/quincenal exige 3+ pagos en 90 días; sin pagos en 60 días = Irregular; sin pagos en 90 días no hay bono. " + "Quien paga seguido (3+ pagos en 90 días) tiene más gracia en la puntualidad: Semanal +15 días, Quincenal +10, Mensual +5 (máx. 60). " + "Quien paga semanal o quincenal y pagó en los últimos 30 días nunca cae en «dejó de pagar sin aviso». Nunca baja a nadie respecto a flex2.";
const FREQ = {
  Semanal: 8,
  Quincenal: 6,
  Mensual: 3,
  Irregular: 0
}; // t875: bono que SOLO suma sobre flex2
const GR_EXTRA = {
  Semanal: 15,
  Quincenal: 10,
  Mensual: 5,
  Irregular: 0
};
export const FORMULA_FLEX = "Puntaje 0–100 = Valor 30 + Confiabilidad 30 + Puntualidad 25 + Al día 15 − 5 por bloqueo/extensión (12 meses). " + "Valor: cuánto compra en 12 meses (15) y cuánto nos ha pagado en total (10) comparado con los demás clientes (percentil), + antigüedad (5, completo a los 3 años). " + "Confiabilidad: % cobrado de lo facturado que venció hace 60+ días (100% = 30; 80% o menos = 0). " + "Puntualidad: días de gracia según valor y antigüedad (15 días cliente nuevo/pequeño → 45 días cliente top antiguo); % del monto pagado dentro de la gracia (15) + atraso típico (mediana) vs la gracia (10). Últimos 12 meses (24 o todo si hay pocas facturas); cada factura pesa por su monto. " + "Al día: mora abierta más alta vs la gracia (0 puntos a los 90 días). " + "A ≥ 85 · B ≥ 70 · C el resto; si el atraso típico supera la gracia en más de 30 días, máximo C. " + "D solo por riesgo real: proceso legal/excluido, bloqueado, mora abierta > 90 días, o dejó de pagar sin aviso (vencido y sin pagos en 90 días, o 45 días con > 30% impago o mora > 60). Vencido sin pagos en 45+ días = máximo C. " + "Clientes nuevos: < 6 meses o < 6 facturas pagadas = máximo C con los días de la ficha y cupo reducido; < 12 meses o < 12 facturas = máximo B y hasta ficha + 15 días. " + "Días sugeridos (A/B): cubren su tiempo REAL de pago (promedio ponderado por monto de fecha de pago − fecha de factura, sin retenciones) redondeado a 30/45/60/75/90; C mantiene la ficha; D contado. " + "Cupo = compra mensual promedio (12 meses) × (días/30 + 1) × (A 1,3 · B 1,0 · C 0,6 · D 0), redondeado a $500 (en A/B se usan los días reales de pago si son más).";
const DD = (a, b)=>Math.round((new Date(a + "T00:00:00Z").getTime() - new Date(b + "T00:00:00Z").getTime()) / 86400000);
function wmed(p) {
  p = p.slice().sort((x, y)=>x[0] - y[0]);
  const t = p.reduce((s, x)=>s + x[1], 0);
  let a = 0;
  for (const [v, w] of p){
    a += w;
    if (a >= t / 2) return v;
  }
  return 0;
}
const STEPS = [
  30,
  45,
  60,
  75,
  90
];
const sube = (x)=>STEPS.find((s)=>s >= x) ?? 90;
const r1 = (v)=>Math.round(v * 10) / 10;
export async function histFlex(sql, ids, TZ) {
  const [{ hoy }] = await sql`select (now() at time zone ${TZ})::date::text hoy`;
  // percentiles: todos los clientes (sin Minecore)
  const all = await sql`with s as (select s.id, s.customer_id, s.total::float total, coalesce(s.invoiced_date, s.order_date) f from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id join app.customers c on c.id=s.customer_id
      where not s.is_quote and not s.is_cancelled and s.is_invoiced and coalesce(i.numero_sri, s.factura_sri, '') !~ '^\\s*-?\\s*$' and c.name !~* '^minecore')
    select s.customer_id, coalesce(sum(s.total) filter (where s.f > now() - interval '365 days'),0)::float v12,
      coalesce(sum(least(coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id),0), s.total)),0)::float pag
    from s group by 1`;
  const inv = await sql`select s.customer_id, coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text fecha, (s.paid_date at time zone ${TZ})::date::text pagada,
      s.total::float total, coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id),0)::float pagado,
      (select max(p.date_paid) from app.so_payments p where p.sales_order_id=s.id)::date::text ult, coalesce(c.credit_days,0)::int cd
    from app.sales_orders s join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
    where not s.is_quote and not s.is_cancelled and s.is_invoiced and s.customer_id = any(${ids}::uuid[]) and coalesce(i.numero_sri, s.factura_sri, '') !~ '^\\s*-?\\s*$'`;
  const pay = await sql`select s.customer_id, coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text fecha, p.date_paid::date::text dp, p.amount::float amt
    from app.so_payments p join app.sales_orders s on s.id=p.sales_order_id left join app.so_invoices i on i.sales_order_id=s.id
    where not s.is_quote and not s.is_cancelled and s.is_invoiced and s.customer_id = any(${ids}::uuid[]) and p.amount > 0 and p.date_paid is not null
      and coalesce(p.payment_method,'') !~* '^(retenc|nota de cr)' and coalesce(i.numero_sri, s.factura_sri, '') !~ '^\\s*-?\\s*$'`;
  const ex = await sql`select c.id, c.bloqueado, coalesce(v.excluido_ef,false) or coalesce(v.proceso_legal,false) legal from app.customers c left join app.v_cxc_cliente v on v.customer_id=c.id where c.id = any(${ids}::uuid[])`;
  const V12 = all.map((x)=>x.v12).filter((v)=>v > 0).sort((a, b)=>a - b), PAG = all.map((x)=>x.pag).filter((v)=>v > 0).sort((a, b)=>a - b);
  const A = {};
  for (const x of all)A[x.customer_id] = x;
  const pct = (arr, v)=>v > 0 && arr.length ? arr.filter((x)=>x <= v).length / arr.length : 0;
  const G = {}, P = {}, X = {};
  for (const r of inv)(G[r.customer_id] = G[r.customer_id] || []).push(r);
  for (const r of pay)(P[r.customer_id] = P[r.customer_id] || []).push(r);
  for (const e of ex)X[e.id] = e;
  const out = {};
  for (const id of ids){
    const L = G[id] || [], cd = L[0]?.cd ?? 0;
    const W = (r)=>Math.max(1, Math.abs(r.total));
    const paid = L.filter((r)=>r.pagada && r.total - r.pagado <= 0.05);
    const opn = L.filter((r)=>r.total - r.pagado > 0.05);
    const venc = opn.filter((r)=>DD(hoy, r.fecha) - cd > 15);
    const maxopen = Math.max(0, ...opn.map((r)=>DD(hoy, r.fecha) - cd));
    const ults = L.map((r)=>r.ult).filter(Boolean).sort();
    const sinPago = ults.length ? DD(hoy, ults[ults.length - 1]) : 9999;
    const mad = L.filter((r)=>DD(hoy, r.fecha) - cd >= 60), mt = mad.reduce((s, r)=>s + r.total, 0);
    const cob = mt > 0 ? mad.reduce((s, r)=>s + Math.min(r.pagado, r.total), 0) / mt : null;
    let rec = paid.filter((r)=>DD(hoy, r.pagada) <= 365);
    if (rec.length < 6) rec = paid.filter((r)=>DD(hoy, r.pagada) <= 730);
    if (rec.length < 6) rec = paid;
    const late = rec.map((r)=>[
        Math.max(0, DD(r.pagada, r.fecha) - cd),
        W(r)
      ]);
    // tiempo REAL de pago (t873): fecha de cada pago aplicado − fecha de factura, ponderado por monto, sin retenciones/NC
    let PR = (P[id] || []).filter((p)=>DD(hoy, p.dp) <= 365);
    if (PR.length < 6) PR = P[id] || [];
    const pr = PR.map((p)=>[
        Math.max(0, DD(p.dp, p.fecha)),
        p.amt
      ]), pt = pr.reduce((s, x)=>s + x[1], 0);
    const vida = L.reduce((s, r)=>s + r.total, 0);
    // t875: frecuencia de pago (fechas de pago distintas, sin retenciones/NC)
    const fechas = [
      ...new Set((P[id] || []).map((p)=>p.dp))
    ].sort();
    let fr = fechas.filter((d)=>DD(hoy, d) <= 180);
    if (fr.length < 4) fr = fechas.filter((d)=>DD(hoy, d) <= 365);
    if (fr.length < 4) fr = fechas;
    const iv = fr.slice(1).map((d, i)=>DD(d, fr[i])).sort((a, b)=>a - b);
    const ivMed = iv.length ? iv.length % 2 ? iv[(iv.length - 1) / 2] : (iv[iv.length / 2 - 1] + iv[iv.length / 2]) / 2 : null;
    const ultPago = fechas.length ? fechas[fechas.length - 1] : null, diasUlt = ultPago ? DD(hoy, ultPago) : null;
    const n90 = fechas.filter((d)=>DD(hoy, d) <= 90).length, m90 = (P[id] || []).filter((p)=>DD(hoy, p.dp) <= 90).reduce((s, p)=>s + p.amt, 0);
    let freqLbl = ivMed == null || diasUlt == null || diasUlt > 60 ? "Irregular" : ivMed <= 10 ? "Semanal" : ivMed <= 20 ? "Quincenal" : ivMed <= 40 ? "Mensual" : "Irregular";
    if ((freqLbl === "Semanal" || freqLbl === "Quincenal") && n90 < 3) freqLbl = "Mensual"; // semanal/quincenal exige 3+ pagos en 90 días
    const saldoAb = opn.reduce((s, r)=>s + r.total - r.pagado, 0);
    out[id] = {
      cd,
      hoy,
      v12: A[id]?.v12 || 0,
      pagado_total: A[id]?.pag || 0,
      vida,
      pct_pagado: vida > 0 ? (A[id]?.pag || 0) / vida : null,
      pv12: pct(V12, A[id]?.v12 || 0),
      ppag: pct(PAG, A[id]?.pag || 0),
      antig_anios: L.length ? DD(hoy, L.map((r)=>r.fecha).sort()[0]) / 365 : 0,
      n_pagadas: paid.length,
      late,
      cob,
      maxopen,
      sinPago,
      venc_n: venc.length,
      venc_monto: venc.reduce((s, r)=>s + r.total - r.pagado, 0),
      pago_med_fact: rec.length ? wmed(rec.map((r)=>[
          Math.max(0, DD(r.pagada, r.fecha)),
          W(r)
        ])) : null,
      prom_pago: pt > 0 ? Math.round(pr.reduce((s, [v, w])=>s + v * w, 0) / pt) : null,
      med_pago: pt > 0 ? wmed(pr) : null,
      n_pagos: pr.length,
      bloqueado: !!X[id]?.bloqueado,
      legal: !!X[id]?.legal,
      freq: {
        etiqueta: freqLbl,
        intervalo: ivMed == null ? null : Math.round(ivMed),
        ultimo_pago: ultPago,
        dias_ultimo: diasUlt,
        pagos_90d: n90,
        monto_90d: mcRound(m90 * 100) / 100,
        sin_saldo: saldoAb <= 0.05
      }
    };
  }
  /* t882: ingresos Supercias (último año y hace 3 años) para el bono flex5 */ try {
    for (const r of (await sql`select f.customer_id::text id, f.anio, f.ingresos::float ing, (select p.ingresos::float from app.cliente_financiero p where p.customer_id=f.customer_id and p.anio=f.anio-3) ing3 from app.cliente_financiero f where f.customer_id::text in ${sql(Object.keys(out))} and f.ingresos is not null and f.anio=(select max(anio) from app.cliente_financiero g where g.customer_id=f.customer_id and g.ingresos is not null)`))if (out[r.id]) out[r.id].fin = {
      anio: r.anio,
      ing: r.ing,
      ing3: r.ing3
    };
  } catch (_) {}
  /* t880: antigüedad de la empresa según SRI (app.v_cliente_sri) para el bono flex4 */ try {
    for (const r of (await sql`select customer_id::text id, antiguedad_anios::float a from app.v_cliente_sri where customer_id::text in ${sql(Object.keys(out))}`))if (out[r.id]) out[r.id].sri_anios = r.a;
  } catch (_) {}
  return out;
}
const RANK = {
  A: 4,
  B: 3,
  C: 2,
  D: 1,
  N: 0
};
export function calificarFlex(h, f, cur, ver = "flex2") {
  if (ver === "flex5") {
    const b4 = calificarFlex(h, f, cur, "flex4");
    if (b4.letra === "N" || b4.score == null) return {
      ...b4,
      flex: "flex5"
    };
    const fi = f?.fin, ing = fi?.ing;
    let bono = ing == null ? 0 : ing >= 5e6 ? 3 : ing >= 1e6 ? 2 : ing >= 2.5e5 ? 1 : 0;
    const crece = fi && fi.ing3 != null && ing > fi.ing3;
    if (crece) bono += 1;
    const score = Math.min(100, b4.score + bono);
    let letra = b4.letra;
    if (!b4.motivo && letra !== "D") {
      const L = score >= 85 ? "A" : score >= 70 ? "B" : "C";
      if (RANK[L] > RANK[letra]) letra = L;
    }
    const et = ing == null ? "sin datos" : "$" + Math.round(ing).toLocaleString("en-US") + " en " + fi.anio + (crece ? ", creció vs " + (fi.anio - 3) : "");
    return {
      ...b4,
      flex: "flex5",
      score,
      letra,
      bono_ingresos: bono,
      ingresos_supercias: fi || null,
      partes: {
        ...b4.partes || {},
        bono_ingresos: bono
      },
      partes_lista: [
        ...b4.partes_lista || [],
        [
          "Bono ingresos empresa (Supercias: " + et + ")",
          bono,
          4
        ]
      ]
    };
  }
  if (ver === "flex4") {
    const b3 = calificarFlex(h, f, cur, "flex3");
    if (b3.letra === "N" || b3.score == null) return {
      ...b3,
      flex: "flex4"
    };
    const a = f?.sri_anios, bono = a == null ? 0 : a > 10 ? 3 : a >= 5 ? 2 : a >= 2 ? 1 : 0;
    const score = Math.min(100, b3.score + bono);
    let letra = b3.letra;
    if (!b3.motivo && letra !== "D") {
      const L = score >= 85 ? "A" : score >= 70 ? "B" : "C";
      if (RANK[L] > RANK[letra]) letra = L;
    }
    const nota = a == null ? "Sin dato SRI" : a < 2 ? "Empresa nueva (SRI: " + a + " años)" : "Empresa con " + a + " años (SRI)";
    return {
      ...b3,
      flex: "flex4",
      score,
      letra,
      antiguedad_sri: a ?? null,
      bono_antiguedad: bono,
      nota_antiguedad: nota,
      partes: {
        ...b3.partes || {},
        bono_antiguedad: bono
      },
      partes_lista: [
        ...b3.partes_lista || [],
        [
          "Bono antigüedad empresa (" + nota + ")",
          bono,
          3
        ]
      ]
    };
  }
  if (ver !== "flex3") return calificarFlex0(h, f, cur, "flex2");
  const v2 = calificarFlex0(h, f, cur, "flex2"), v3 = calificarFlex0(h, f, cur, "flex3");
  if (v3.letra === "N" || v2.letra === "N") return v3;
  if ((v3.score ?? 0) < (v2.score ?? 0) || RANK[v3.letra] < RANK[v2.letra]) return {
    ...v2,
    flex: "flex3",
    frecuencia: v3.frecuencia,
    garantia: "flex2"
  }; // t875: nunca peor que flex2
  return v3;
}
function calificarFlex0(h, f, cur, ver) {
  const V3 = ver === "flex3";
  if (!f || !f.n_pagadas && !f.vida) return {
    letra: "N",
    score: null,
    flex: ver,
    frecuencia: f?.freq || null,
    texto: "Sin historial",
    sugerencia: {
      dias: 0,
      cupo: 0,
      tipo: "contado"
    }
  };
  const ten = f.antig_anios, cd = f.cd, maxAct = Math.max(0, cur?.max_dias ?? f.maxopen);
  const valor = 15 * f.pv12 + 10 * f.ppag + 5 * Math.min(1, ten / 3);
  const vf = (0.6 * f.pv12 + 0.4 * f.ppag) * Math.min(1, ten / 2);
  const fq = f.freq || {
    etiqueta: "Irregular",
    intervalo: null,
    pagos_90d: 0,
    dias_ultimo: null
  };
  const constante = fq.pagos_90d >= 3;
  const gr = Math.min(60, 15 + 30 * vf + (V3 && constante ? GR_EXTRA[fq.etiqueta] : 0));
  const frecPts = V3 && fq.dias_ultimo != null && fq.dias_ultimo <= 90 ? FREQ[fq.etiqueta] : 0;
  const conf = f.cob == null ? 15 : 30 * Math.max(0, (f.cob - 0.8) / 0.2);
  const tw = f.late.reduce((s, x)=>s + x[1], 0) || 1;
  const on = f.late.length ? f.late.reduce((s, [l, w])=>s + w * (l <= gr ? 1 : l <= gr + 30 ? .5 : 0), 0) / tw : .5;
  const med = f.late.length ? wmed(f.late) : 0;
  const punt = 15 * on + 10 * Math.max(0, 1 - Math.max(0, med - gr) / 60);
  const aldia = 15 * Math.max(0, 1 - Math.max(0, maxAct - gr) / Math.max(1, 90 - gr));
  const ev = h?.eventos_12m || 0;
  const score = Math.min(100, Math.round(Math.max(0, valor + conf + punt + aldia - 5 * ev)) + frecPts); // t875: flex3 = flex2 (con gracia extra) + bono de frecuencia
  const pagaSeguido = V3 && (fq.etiqueta === "Semanal" || fq.etiqueta === "Quincenal") && fq.dias_ultimo != null && fq.dias_ultimo <= 30;
  const impago = f.cob == null ? 0 : 1 - f.cob;
  const silencio = f.venc_n > 0 && f.sinPago >= 45;
  let riesgo = "";
  if (f.legal) riesgo = "Proceso legal / excluido";
  else if (f.bloqueado) riesgo = "Cliente bloqueado";
  else if (maxAct > 90) riesgo = "Mora abierta > 90 días";
  else if (!pagaSeguido && f.venc_n > 0 && (f.sinPago >= 90 || f.sinPago >= 45 && (impago > 0.3 || maxAct > 60))) riesgo = `Dejó de pagar sin aviso: vencido y sin pagos hace ${f.sinPago} días`;
  let letra = riesgo ? "D" : score >= 85 ? "A" : score >= 70 ? "B" : "C", motivo = riesgo;
  if ((letra === "A" || letra === "B") && med > gr + 30) {
    letra = "C";
    motivo = `Atraso típico (${med} d) muy por encima de su gracia (${Math.round(gr)} d)`;
  }
  if (!riesgo && silencio && !pagaSeguido) {
    if (letra !== "C") letra = "C";
    motivo = `Alerta: vencido sin pagos hace ${f.sinPago} días`;
  }
  const meses = ten * 12, np = f.n_pagadas, nuevo = meses < 6 || np < 6, crec = !nuevo && (meses < 12 || np < 12);
  if ((letra === "A" || letra === "B") && nuevo) {
    letra = "C";
    motivo = motivo || "Cliente nuevo (< 6 meses o < 6 facturas pagadas): empieza con la ficha";
  } else if (letra === "A" && crec) {
    letra = "B";
    motivo = motivo || "Cliente en crecimiento (< 12 meses o < 12 facturas): máximo B";
  }
  const real = f.prom_pago ?? f.pago_med_fact;
  let dias = letra === "A" || letra === "B" ? real != null && real > cd ? sube(real) : Math.max(cd, letra === "A" ? 30 : 15) : letra === "C" ? score >= 50 ? cd : Math.min(cd, 15) : 0;
  if (nuevo) dias = Math.min(dias, cd);
  else if (crec) dias = Math.min(dias, cd + 15);
  let fac = {
    A: 1.3,
    B: 1.0,
    C: 0.6,
    D: 0
  }[letra];
  if (nuevo) fac = Math.min(fac, 0.5);
  const dc = letra === "A" || letra === "B" ? Math.max(dias, Math.min(real || 0, 90)) : dias;
  const cupo = dias ? Math.round(f.v12 / 12 * (dc / 30 + 1) * fac / 500) * 500 : 0;
  const subir = (letra === "A" || letra === "B") && dias > cd ? dias : null;
  return {
    letra,
    score,
    flex: ver,
    motivo,
    frecuencia: fq,
    partes: V3 ? {
      valor: r1(valor),
      confiabilidad: r1(conf),
      puntualidad: r1(punt),
      al_dia: r1(aldia),
      eventos: -5 * ev,
      bono_frecuencia: frecPts
    } : {
      valor: r1(valor),
      confiabilidad: r1(conf),
      puntualidad: r1(punt),
      al_dia: r1(aldia),
      eventos: -5 * ev
    },
    partes_lista: V3 ? [
      [
        "Valor para Minecore (compras 12 m, total pagado, antigüedad)",
        r1(valor),
        30
      ],
      [
        "Confiabilidad (% cobrado de lo vencido 60+ días)",
        r1(conf),
        30
      ],
      [
        `Puntualidad (gracia ${Math.round(gr)} días: valor/antigüedad${constante && GR_EXTRA[fq.etiqueta] ? " + paga " + fq.etiqueta.toLowerCase() : ""})`,
        r1(punt),
        25
      ],
      [
        "Al día (mora abierta)",
        r1(aldia),
        15
      ],
      [
        "Bloqueos / extensiones 12 meses",
        -5 * ev,
        0
      ],
      [
        `Bono frecuencia de pago (${fq.etiqueta}${fq.intervalo ? ", cada " + fq.intervalo + " d" : ""}; ${fq.pagos_90d} pagos en 90 d)`,
        frecPts,
        8
      ]
    ] : [
      [
        "Valor para Minecore (compras 12 m, total pagado, antigüedad)",
        r1(valor),
        30
      ],
      [
        "Confiabilidad (% cobrado de lo vencido 60+ días)",
        r1(conf),
        30
      ],
      [
        `Puntualidad (gracia ${Math.round(gr)} días por valor/antigüedad)`,
        r1(punt),
        25
      ],
      [
        "Al día (mora abierta)",
        r1(aldia),
        15
      ],
      [
        "Bloqueos / extensiones 12 meses",
        -5 * ev,
        0
      ]
    ],
    gracia: Math.round(gr),
    atraso_tipico: med,
    pct_a_tiempo: Math.round(on * 1000) / 10,
    prom_pago: f.prom_pago,
    med_pago: f.med_pago,
    n_pagos: f.n_pagos,
    dias_ficha: cd,
    subir_a: subir,
    sugerencia_texto: subir ? `Sugerencia: subir a ${subir} días (paga en promedio a ${real} días; ficha ${cd})` : "",
    valor_pct: Math.round(f.pv12 * 100),
    pagado_total: Math.round(f.pagado_total),
    ventas_vida: Math.round(f.vida),
    pct_pagado: f.pct_pagado == null ? null : r1(f.pct_pagado * 100),
    cobrado_maduro: f.cob == null ? null : r1(f.cob * 100),
    sin_pagos_dias: f.sinPago >= 9999 ? null : f.sinPago,
    antiguedad_anios: r1(ten),
    facturas_pagadas: np,
    sugerencia: {
      dias,
      cupo,
      tipo: dias ? "credito" : "contado"
    }
  };
}
// t874: propuesta puntual para una compra grande. Reglas en PROP_REGLAS. Nunca baja del piso de margen.
export const PROP_REGLAS = "Anticipo base: A 0% · B 10% · C 30% · D 60% (100% si es por proceso legal, bloqueo o dejó de pagar). " + "Si lo financiado supera el cupo disponible (cupo sugerido − saldo − OV sin facturar), se agrega anticipo: A la mitad del exceso, B 3/4, C todo; tope A 30% · B 50% · C 70% · D 100%; si aun así excede, requiere aprobación de gerencia. " + "Plazo: A hasta sus días sugeridos (60–90) en 3 cuotas si lo financiado es ≥ $50.000 o ≥ 2 meses de compras, 2 cuotas si ≥ $20.000; B hasta 60 días y máximo 2 cuotas; C los días de la ficha en 1 cuota; D sin crédito (saldo contra entrega). " + "Descuento máximo: margen de la venta − piso 12% − costo del dinero (1% mensual sobre los días reales que tardará en pagar), se ofrece la mitad de ese espacio; tope A 6% · B 4% · C 2% · D 0%. Pronto pago (anticipo ≥ 50% o contado a 10 días): sin costo del dinero, mismo tope.";
export function propuesta(cal, f, uso, monto, margen, fuenteMargen) {
  const L = cal.letra === "N" ? "C" : cal.letra, M = Math.max(0, Number(monto) || 0);
  const r5 = (x)=>Math.ceil(x * 20 - 1e-9) / 20;
  const duro = L === "D" && /legal|bloquead|dej[oó] de pagar/i.test(cal.motivo || "");
  let ant = duro ? 1 : ({
    A: 0,
    B: 0.10,
    C: 0.30,
    D: 0.60
  })[L];
  const tope = {
    A: 0.30,
    B: 0.50,
    C: 0.70,
    D: 1
  }[L];
  const cupo = cal.sugerencia?.cupo || 0, usado = uso?.usado || 0, disp = Math.max(0, cupo - usado);
  const exceso = Math.max(0, M * (1 - ant) - disp);
  const k = {
    A: 0.5,
    B: 0.75,
    C: 1,
    D: 1
  }[L];
  let nota = "";
  if (exceso > 0) {
    const need = Math.min(tope, ant + k * exceso / (M || 1));
    ant = Math.max(ant, r5(need));
    if (M * (1 - ant) > disp + 0.01 && ant >= tope) nota = "Lo financiado excede el cupo disponible aun con el anticipo máximo: requiere aprobación de gerencia.";
  }
  ant = Math.min(1, ant);
  const fin = M * (1 - ant), mensual = (f?.v12 || 0) / 12;
  let plazo = 0, nC = 0;
  if (L === "A") {
    plazo = Math.max(30, cal.sugerencia?.dias || 60);
    nC = fin >= 50000 || fin >= 2 * mensual ? 3 : fin >= 20000 ? 2 : 1;
  } else if (L === "B") {
    plazo = Math.min(60, Math.max(30, cal.sugerencia?.dias || 45));
    nC = fin >= 20000 ? 2 : 1;
  } else if (L === "C") {
    plazo = cal.sugerencia?.dias || f?.cd || 0;
    nC = plazo ? 1 : 0;
  }
  if (fin <= 0.01) nC = 0;
  const cuotas = [];
  for(let i = 1; i <= nC; i++)cuotas.push({
    n: i,
    dias: Math.max(10, Math.round(plazo * i / nC / 5) * 5),
    monto: mcRound(fin / nC * 100) / 100
  });
  const promCuotas = cuotas.length ? cuotas.reduce((s, c)=>s + c.dias * c.monto, 0) / (fin || 1) : 0;
  const atraso = Math.max(0, (cal.prom_pago ?? 0) - (f?.cd ?? 0));
  const diasReal = cuotas.length ? promCuotas + (L === "A" || L === "B" ? Math.min(atraso, 15) : atraso) : 0;
  const costo = 1.0 * diasReal / 30; // % costo del dinero
  const piso = 12, capL = {
    A: 6,
    B: 4,
    C: 2,
    D: 0
  }[L];
  const m = Number(margen) || 0;
  const espacio = Math.max(0, m - piso - costo);
  const dMax = Math.min(capL, Math.floor(espacio / 2 * 10) / 10);
  const dPronto = Math.min(capL, Math.floor(Math.max(0, m - piso) / 2 * 10) / 10);
  const why = [
    `Calificación ${cal.letra}${cal.score != null ? " (" + cal.score + "/100)" : ""}${cal.motivo ? " · " + cal.motivo : ""}.`,
    `Compra $${M.toLocaleString("en-US")} vs compra mensual promedio $${Math.round(mensual).toLocaleString("en-US")} (${mensual ? r1(M / mensual) : "—"} meses de compras).`,
    `Cupo sugerido $${cupo.toLocaleString("en-US")}; ya usado $${Math.round(usado).toLocaleString("en-US")} (saldo + OV sin facturar) → disponible $${Math.round(disp).toLocaleString("en-US")}.`,
    `Anticipo ${Math.round(ant * 100)}%: base ${L} ${Math.round({
      A: 0,
      B: 0.10,
      C: 0.30,
      D: duro ? 1 : 0.60
    }[L] * 100)}%${exceso > 0 ? " + parte del exceso sobre el cupo (tope " + Math.round(tope * 100) + "%)" : ""}.`,
    cuotas.length ? `Saldo $${Math.round(fin).toLocaleString("en-US")} en ${nC} cuota${nC > 1 ? "s" : ""} (${cuotas.map((c)=>c.dias + " d").join(" / ")}); paga en promedio a ${cal.prom_pago ?? "—"} días (ficha ${f?.cd ?? 0}).` : "Sin crédito: saldo contra entrega.",
    `Margen ${r1(m)}% (${fuenteMargen}); piso 12%; costo del dinero ≈ ${r1(costo)}% por ${Math.round(diasReal)} días reales → descuento máx. ${dMax}% a crédito, ${dPronto}% con pronto pago. Margen final a crédito ≥ ${r1(m - dMax - costo)}%.`
  ];
  const fq = cal.frecuencia;
  if (fq) why.splice(5, 0, `Frecuencia de pago: ${fq.etiqueta}${fq.intervalo ? " (cada " + fq.intervalo + " días)" : ""}; ${fq.pagos_90d} pagos en 90 días por $${Math.round(fq.monto_90d || 0).toLocaleString("en-US")}; último pago ${fq.ultimo_pago || "—"}.` + ((fq.etiqueta === "Semanal" || fq.etiqueta === "Quincenal") && fq.pagos_90d >= 3 ? " Paga seguido: se puede ofrecer abonos " + (fq.etiqueta === "Semanal" ? "semanales" : "quincenales") + " en lugar de cuotas grandes." : ""));
  if (nota) why.push(nota);
  return {
    letra: cal.letra,
    score: cal.score,
    monto: M,
    anticipo_pct: Math.round(ant * 100),
    anticipo: mcRound(M * ant * 100) / 100,
    financiado: mcRound(fin * 100) / 100,
    plazo_dias: plazo,
    cuotas,
    descuento_max_pct: dMax,
    descuento_pronto_pago_pct: dPronto,
    margen_pct: r1(m),
    margen_fuente: fuenteMargen,
    costo_dinero_pct: r1(costo),
    cupo_sugerido: cupo,
    usado: mcRound(usado * 100) / 100,
    disponible: mcRound(disp * 100) / 100,
    requiere_aprobacion: !!nota,
    razones: why,
    reglas: PROP_REGLAS
  };
}
export async function margenCliente(sql, id, items) {
  if (Array.isArray(items) && items.length) {
    const skus = items.map((x)=>String(x.sku || "").trim()).filter(Boolean);
    const pr = skus.length ? await sql`select sku, unit_cost::float c from app.products where sku = any(${skus})` : [];
    const C = {};
    for (const p of pr)C[p.sku] = p.c;
    let v = 0, c = 0;
    for (const x of items){
      const q = Number(x.cantidad || x.qty || 0), p = Number(x.precio || x.price || 0);
      v += q * p;
      c += q * (C[String(x.sku || "").trim()] || 0);
    }
    if (v > 0 && c > 0) return {
      margen: 100 * (1 - c / v),
      fuente: "mezcla de productos ingresada"
    };
  }
  const [r] = await sql`select sum(l.subtotal)::float v, sum(l.quantity*p.unit_cost)::float c from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.products p on p.id=l.product_id
    where s.customer_id=${id}::uuid and s.is_invoiced and not s.is_cancelled and not s.is_quote and not coalesce(l.is_discarded,false) and s.invoiced_date > now() - interval '365 days' and coalesce(p.unit_cost,0) > 0`;
  if (r && r.v > 0) return {
    margen: 100 * (1 - r.c / r.v),
    fuente: "margen histórico del cliente 12 meses (costo actual)"
  };
  return {
    margen: 25,
    fuente: "margen por defecto 25%"
  };
}
// t874: snapshots (tabla app.credito_snapshot, migración en backup/t874/credito_snapshot.sql). Diario + al abrir la pestaña.
export async function guardarSnap(sql, id, cal, f, actor) {
  try {
    await sql`insert into app.credito_snapshot(customer_id, fecha, letra, score, prom_pago, med_pago, dias_sug, cupo_sug, datos, version, actor)
      values (${id}::uuid, ${f.hoy}::date, ${cal.letra}, ${cal.score}, ${cal.prom_pago}, ${cal.med_pago}, ${cal.sugerencia?.dias ?? null}, ${cal.sugerencia?.cupo ?? null}, ${JSON.stringify({
      partes: cal.partes,
      motivo: cal.motivo,
      gracia: cal.gracia,
      cobrado_maduro: cal.cobrado_maduro,
      valor_pct: cal.valor_pct,
      frecuencia: cal.frecuencia
    })}::text::jsonb, ${cal.flex || FLEX_VER}, ${actor || null})
      on conflict (customer_id, fecha) do update set letra=excluded.letra, score=excluded.score, prom_pago=excluded.prom_pago, med_pago=excluded.med_pago, dias_sug=excluded.dias_sug, cupo_sug=excluded.cupo_sug, datos=excluded.datos, version=excluded.version, actor=excluded.actor, updated_at=now()`;
    return await sql`select fecha::text, letra, score, prom_pago, dias_sug, cupo_sug::float from app.credito_snapshot where customer_id=${id}::uuid order by fecha desc limit 60`;
  } catch (_e) {
    return [];
  }
}
