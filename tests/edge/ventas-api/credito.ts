import { mcRound } from './round.ts';
// b423 · EFCH t866: módulo Crédito de la ficha del cliente (fuente única de tipo/cupo/días; checklist de documentos; historial de pago; calificación).
// Mora = días después del vencimiento de la factura (fecha de factura + días de crédito), igual que cartera/estado de cuenta.
import { cartera } from "./reportes.ts";
import { maestros } from "./maestros.ts";
import { flexVer, FORMULA_FLEX3, FORMULA_FLEX, histFlex, calificarFlex, propuesta, margenCliente, guardarSnap } from "./credito_flex.ts";
const FLEX = (b)=>flexVer(b); // t875: "flex2" | "flex3" | null
const TZ = "America/Guayaquil";
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
export const FORMULA = "Puntaje 0–100 = 40 × % de facturas pagadas a tiempo + 25 × (1 − atraso promedio/60 días) + 20 × (1 − mora actual máx./90 días) + 10 × (1 − bloqueos/extensiones en 12 meses/2) + 5 × (facturas pagadas/10, máx. 1). A ≥ 85 · B ≥ 70 · C ≥ 50 · D < 50. Sugerencia: días A 45 · B 30 · C 15 · D contado; cupo = compra mensual promedio (12 meses) × (días/30 + 1) × (A 1 · B 0,8 · C 0,5 · D 0), redondeado a $500.";
async function historial(sql, ids) {
  const rows = await sql`with f as (
      select s.customer_id, coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date) fecha,
        coalesce(c.credit_days, 0) /* t871: solo ficha */ plazo,
        s.total::numeric total, (s.paid_date at time zone ${TZ})::date pagada,
        coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id),0) pagado
      from app.sales_orders s join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
      where not s.is_quote and not s.is_cancelled and s.is_invoiced and s.customer_id = any(${ids}::uuid[])
        and coalesce(i.numero_sri, s.factura_sri, '') !~ '^\\s*-?\\s*$')
    select customer_id,
      count(*) filter (where pagada is not null and total-pagado <= 0.05)::int n_pagadas,
      count(*) filter (where pagada is not null and total-pagado <= 0.05 and pagada <= fecha+plazo)::int n_a_tiempo,
      round(avg(pagada - fecha) filter (where pagada is not null and total-pagado <= 0.05),1)::float prom_dias_pago,
      round(avg(plazo) filter (where pagada is not null and total-pagado <= 0.05),1)::float prom_plazo,
      round(avg(greatest(0, pagada-(fecha+plazo))) filter (where pagada is not null and total-pagado <= 0.05),1)::float prom_atraso,
      max(greatest(0, pagada-(fecha+plazo))) filter (where pagada is not null and total-pagado <= 0.05)::int max_atraso_hist,
      round(sum(total) filter (where fecha >= (now() at time zone ${TZ})::date - 365),2)::float ventas_12m,
      min(fecha)::text primera
    from f group by customer_id`;
  const ev = await sql`select customer_id, count(*)::int n from app.cxc_mora_decision where accion in ('bloquear','auto_bloqueo','extender') and created_at > now() - interval '12 months' and customer_id = any(${ids}::uuid[]) group by 1`;
  const E = {};
  for (const e of ev)E[e.customer_id] = e.n;
  const H = {};
  for (const r of rows)H[r.customer_id] = {
    ...r,
    eventos_12m: E[r.customer_id] || 0
  };
  for (const id of ids)if (!H[id]) H[id] = {
    n_pagadas: 0,
    n_a_tiempo: 0,
    eventos_12m: E[id] || 0,
    ventas_12m: 0
  };
  return H;
}
export function calificar(h, cur) {
  const n = h.n_pagadas || 0;
  const maxAct = Math.max(0, cur?.max_dias || 0);
  if (!n) return {
    letra: "N",
    score: null,
    texto: "Sin historial de pagos",
    sugerencia: {
      dias: 0,
      cupo: 0,
      tipo: "contado"
    }
  };
  const pct = h.n_a_tiempo / n;
  const p = {
    aTiempo: 40 * pct,
    atraso: 25 * Math.max(0, 1 - (h.prom_atraso || 0) / 60),
    moraActual: 20 * Math.max(0, 1 - maxAct / 90),
    eventos: 10 * Math.max(0, 1 - (h.eventos_12m || 0) / 2),
    volumen: 5 * Math.min(1, n / 10)
  };
  const score = Math.round(p.aTiempo + p.atraso + p.moraActual + p.eventos + p.volumen);
  const letra = score >= 85 ? "A" : score >= 70 ? "B" : score >= 50 ? "C" : "D";
  const dias = {
    A: 45,
    B: 30,
    C: 15,
    D: 0
  }[letra];
  const f = {
    A: 1,
    B: 0.8,
    C: 0.5,
    D: 0
  }[letra];
  const cupo = Math.round((h.ventas_12m || 0) / 12 * (dias / 30 + 1) * f / 500) * 500;
  return {
    letra,
    score,
    partes: Object.fromEntries(Object.entries(p).map(([k, v])=>[
        k,
        Math.round(v * 10) / 10
      ])),
    pct_a_tiempo: Math.round(pct * 1000) / 10,
    sugerencia: {
      dias,
      cupo,
      tipo: dias ? "credito" : "contado"
    }
  };
}
function autoDoc(a, cu) {
  const k = cu.kyc || {};
  const v = (x)=>String(k[x] || "").trim().length > 2;
  if (a === "ruc") return /^\d{13}$/.test(String(cu.ruc || "")) ? "RUC " + cu.ruc : "";
  if (a === "kyc") return cu.kyc ? "Formulario recibido" + (cu.kyc_fecha ? " el " + String(cu.kyc_fecha).slice(0, 10) : "") : "";
  if (a === "kyc_ci") return v("Créd: CI representante") ? "CI en formulario" : "";
  if (a === "kyc_refcom") return v("Créd: referencia comercial 1") ? "En formulario" : "";
  if (a === "kyc_refban") return v("Créd: referencia bancaria") ? "En formulario" : "";
  return "";
}
export async function credito(op, b, sql, actor) {
  if (!/^credito_/.test(op)) return null;
  if (op === "credito_defs_get") return {
    defs: await sql`select * from app.credito_docs_def order by orden, clave`,
    formula: FORMULA
  };
  if (op === "credito_get" || op === "credito_cupo_get" || op === "credito_propuesta") {
    const id = String(b.customer_id || "");
    const [cu] = await sql`select id, trim(name) name, ruc, credit_days, payment_terms_id, bloqueado, bloqueo_motivo, cupo_solicitado, requiere_credito, dias_pago_solicitado, kyc, kyc_fecha from app.customers where id=${id}::uuid`;
    if (!cu) throw new Error("Cliente no encontrado");
    const [cr] = await sql`select * from app.credito_cliente where customer_id=${id}::uuid`;
    const cart = await cartera("cxc_cartera", {
      customer_id: id
    }, sql);
    const c0 = (cart.clientes || []).find((x)=>x.customer_id === id) || {
      facturas: [],
      saldo: 0,
      vencido: 0,
      max_dias: 0
    };
    const [ab] = await sql`select coalesce(sum(s.total),0)::float pend from app.sales_orders s where s.customer_id=${id}::uuid and not s.is_quote and not s.is_cancelled and not s.is_invoiced`;
    const credito = {
      tipo: cr?.tipo || ((cu.credit_days || 0) > 0 ? "credito" : "contado"),
      cupo: cr?.cupo == null ? null : Number(cr.cupo),
      notas: cr?.notas || "",
      definido: !!cr,
      updated_at: cr?.updated_at || null,
      updated_by: cr?.updated_by || null
    };
    const uso = {
      saldo: r2(c0.saldo),
      vencido: r2(c0.vencido),
      max_mora: c0.max_dias > 0 ? c0.max_dias : 0,
      ov_sin_facturar: r2(ab.pend),
      usado: r2((c0.saldo || 0) + (ab.pend || 0))
    };
    if (op === "credito_cupo_get") return {
      cliente: cu.name,
      credito,
      uso
    };
    const H = (await historial(sql, [
      id
    ]))[id];
    const HF1 = FLEX(b) ? (await histFlex(sql, [
      id
    ], TZ))[id] : null;
    const cal = HF1 ? calificarFlex(H, HF1, c0, FLEX(b)) : calificar(H, c0);
    const snaps = HF1 && op === "credito_get" ? await guardarSnap(sql, id, cal, HF1, actor) : null; // t874: recálculo al abrir la pestaña
    if (op === "credito_propuesta") {
      const mg = b.margen_pct != null && b.margen_pct !== "" ? {
        margen: Number(b.margen_pct),
        fuente: "margen ingresado"
      } : await margenCliente(sql, id, b.items);
      return {
        cliente: cu.name,
        propuesta: propuesta(cal, HF1 || {
          v12: H?.ventas_12m || 0,
          cd: cu.credit_days || 0
        }, uso, b.monto, mg.margen, mg.fuente)
      };
    }
    const defs = await sql`select * from app.credito_docs_def where activo order by orden, clave`;
    const ds = {};
    for (const d of (await sql`select * from app.credito_docs where customer_id=${id}::uuid`))ds[d.clave] = d;
    const docs = defs.map((d)=>{
      const x = ds[d.clave] || {};
      const au = d.auto ? autoDoc(d.auto, cu) : "";
      return {
        clave: d.clave,
        nombre: d.nombre,
        tiene: !!x.tiene || !!au,
        manual: !!x.tiene,
        auto: au,
        archivo: x.archivo || "",
        nota: x.nota || "",
        updated_at: x.updated_at || null,
        updated_by: x.updated_by || null
      };
    });
    const eventos = await sql`select accion, dias_ext, hasta, dias_mora, por, created_at from app.cxc_mora_decision where customer_id=${id}::uuid order by created_at desc limit 50`;
    const log = await sql`select accion, motivo, por, at from app.customer_cobranza_log where customer_id=${id}::uuid order by at desc limit 50`;
    const terms = await sql`select id, name, days_due from app.payment_terms order by days_due nulls first, name`;
    let resumen = null;
    try {
      [resumen] = await sql`select * from app.v_cliente_resumen where customer_id=${id}::uuid`;
    } catch (_) {} // t881: Resumen de la empresa (SRI + Supercias + financiero)
    return {
      credito: {
        resumen: resumen || null,
        cliente: {
          id: cu.id,
          name: cu.name,
          ruc: cu.ruc,
          credit_days: cu.credit_days,
          payment_terms_id: cu.payment_terms_id,
          bloqueado: cu.bloqueado,
          bloqueo_motivo: cu.bloqueo_motivo,
          cupo_solicitado: cu.cupo_solicitado,
          requiere_credito: cu.requiere_credito,
          dias_pago_solicitado: cu.dias_pago_solicitado
        },
        config: credito,
        uso,
        historial: H,
        calificacion: cal,
        formula: HF1 ? FLEX(b) === "flex3" ? FORMULA_FLEX3 : FLEX(b) === "flex5" ? FORMULA_FLEX3 + " Flex4: + bono antigüedad empresa SRI (> 10 años +3 · 5–10 +2 · 2–5 +1). Flex5: + bono ingresos Supercias del último año (≥ $5M +3 · $1–5M +2 · $250k–1M +1) y +1 si superan los de 3 años antes; solo suma, nadie baja de letra, tope 100." : FLEX(b) === "flex4" ? FORMULA_FLEX3 + " Flex4: + bono por antigüedad de la empresa según SRI (> 10 años +3 · 5–10 +2 · 2–5 +1 · < 2 o sin dato 0); solo suma, nadie baja de letra." : FORMULA_FLEX : FORMULA,
        snapshots: snaps,
        flex: HF1 ? FLEX(b) : null,
        docs,
        eventos,
        log,
        facturas: c0.facturas || [],
        terminos: terms
      }
    };
  }
  if (op === "credito_save") {
    const id = String(b.customer_id || ""), campo = String(b.campo || "");
    const [cu] = await sql`select id, name from app.customers where id=${id}::uuid`;
    if (!cu) throw new Error("Cliente no encontrado");
    if (campo === "credit_days") {
      const n = parseInt(b.valor, 10);
      if (!(n >= 0 && n <= 365)) throw new Error("Días de crédito inválidos (0–365)");
      const r = await maestros("cli_save", {
        id,
        name: cu.name,
        credit_days: n
      }, sql, actor);
      return {
        campo,
        valor: n,
        outbox: r?.outbox || null
      };
    }
    let v = b.valor;
    if (campo === "tipo") {
      if (![
        "contado",
        "anticipo",
        "credito",
        "credito_garantia",
        "consignacion"
      ].includes(v)) throw new Error("Tipo inválido");
    } else if (campo === "cupo") {
      v = v === "" || v === null ? null : Number(String(v).replace(/[^\d.]/g, ""));
      if (v !== null && !(v >= 0)) throw new Error("Cupo inválido");
    } else if (campo === "notas") v = String(v || "").slice(0, 2000);
    else throw new Error("Campo inválido");
    await sql`insert into app.credito_cliente(customer_id, ${sql(campo)}, updated_at, updated_by) values (${id}::uuid, ${v}, now(), ${actor || "portal"})
      on conflict (customer_id) do update set ${sql(campo)}=excluded.${sql(campo)}, updated_at=now(), updated_by=excluded.updated_by`;
    return {
      campo,
      valor: v
    };
  }
  if (op === "credito_doc_save") {
    const id = String(b.customer_id || ""), clave = String(b.clave || "");
    const row = {
      tiene: b.tiene === true || b.tiene === "SI",
      archivo: b.archivo == null ? null : String(b.archivo).slice(0, 300),
      nota: b.nota == null ? null : String(b.nota).slice(0, 500)
    };
    await sql`insert into app.credito_docs(customer_id, clave, tiene, archivo, nota, updated_at, updated_by) values (${id}::uuid, ${clave}, ${row.tiene}, ${row.archivo}, ${row.nota}, now(), ${actor || "portal"})
      on conflict (customer_id, clave) do update set tiene=excluded.tiene, archivo=coalesce(excluded.archivo, app.credito_docs.archivo), nota=coalesce(excluded.nota, app.credito_docs.nota), updated_at=now(), updated_by=excluded.updated_by`;
    return {
      clave,
      ...row
    };
  }
  if (op === "credito_def_save") {
    const clave = String(b.clave || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40);
    if (!clave) throw new Error("Clave inválida");
    if (b.borrar) {
      await sql`update app.credito_docs_def set activo=false, updated_at=now(), updated_by=${actor || "portal"} where clave=${clave}`;
      return {
        clave,
        activo: false
      };
    }
    const nombre = String(b.nombre || "").trim().slice(0, 160);
    if (!nombre) throw new Error("Nombre obligatorio");
    await sql`insert into app.credito_docs_def(clave, nombre, orden, activo, updated_by) values (${clave}, ${nombre}, ${parseInt(b.orden, 10) || 100}, true, ${actor || "portal"})
      on conflict (clave) do update set nombre=excluded.nombre, orden=excluded.orden, activo=true, updated_at=now(), updated_by=excluded.updated_by`;
    return {
      clave,
      nombre
    };
  }
  if (op === "credito_snapshot_run") {
    if (!FLEX(b)) return {
      ok: false,
      error: "Calificación flexible desactivada (CREDITO_FLEX)"
    };
    const ids = (await sql`select distinct s.customer_id id from app.sales_orders s where s.is_invoiced and not s.is_cancelled and not s.is_quote`).map((x)=>x.id);
    const HF = await histFlex(sql, ids, TZ), H = await historial(sql, ids);
    const cart = await cartera("cxc_cartera", {}, sql);
    const C = {};
    for (const c of cart.clientes || [])C[c.customer_id] = c;
    let n = 0;
    for (const id of ids){
      const cal = calificarFlex(H[id], HF[id], C[id] || {
        max_dias: 0
      }, FLEX(b));
      if (cal.letra !== "N") {
        await guardarSnap(sql, id, cal, HF[id], actor || "nocturno");
        n++;
      }
    }
    return {
      n
    };
  }
  if (op === "credito_ratings") {
    const top = await sql`select c.id, trim(c.name) name, c.credit_days, cr.cupo, round(sum(s.total),2)::float ventas from app.sales_orders s join app.customers c on c.id=s.customer_id left join app.credito_cliente cr on cr.customer_id=c.id
      where s.is_invoiced and not s.is_quote and not s.is_cancelled and (coalesce(s.invoiced_date, s.order_date) at time zone ${TZ})::date >= (now() at time zone ${TZ})::date - 365 and c.name !~* '^minecore'
      group by c.id, cr.cupo order by ventas desc limit ${Math.min(parseInt(b.limit, 10) || 10, 100)}`;
    const ids = top.map((t)=>t.id);
    const H = await historial(sql, ids);
    const cart = await cartera("cxc_cartera", {}, sql);
    const C = {};
    for (const c of cart.clientes || [])C[c.customer_id] = c;
    const HF = FLEX(b) ? await histFlex(sql, ids, TZ) : null;
    return {
      formula: HF ? FLEX(b) === "flex3" ? FORMULA_FLEX3 : FLEX(b) === "flex5" ? FORMULA_FLEX3 + " Flex4: + bono antigüedad empresa SRI (> 10 años +3 · 5–10 +2 · 2–5 +1). Flex5: + bono ingresos Supercias del último año (≥ $5M +3 · $1–5M +2 · $250k–1M +1) y +1 si superan los de 3 años antes; solo suma, nadie baja de letra, tope 100." : FLEX(b) === "flex4" ? FORMULA_FLEX3 + " Flex4: + bono por antigüedad de la empresa según SRI (> 10 años +3 · 5–10 +2 · 2–5 +1 · < 2 o sin dato 0); solo suma, nadie baja de letra." : FORMULA_FLEX : FORMULA,
      clientes: top.map((t)=>({
          ...t,
          historial: H[t.id],
          calificacion: HF ? calificarFlex(H[t.id], HF[t.id], C[t.id] || {}, FLEX(b)) : calificar(H[t.id], C[t.id] || {}),
          saldo: r2(C[t.id]?.saldo),
          max_mora: C[t.id]?.max_dias > 0 ? C[t.id].max_dias : 0
        }))
    };
  }
  return null;
}
