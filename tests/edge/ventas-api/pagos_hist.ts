// r578 (EFCH t1328u): historial de pagos por cliente — SOLO LECTURA. Cada pago (documento) con su desglose pago→factura,
// reversos visibles (no suman), retenciones, anticipos y saldo a favor. Cuadre contra el saldo del estado de cuenta (cxc_cartera).
const R2 = (x)=>Math.round((Number(x) || 0) * 100) / 100;
function forma(m) {
  const s = String(m || "").toUpperCase();
  if (/^RETENCI/.test(s)) return "retención";
  if (/ANTICIPO/.test(s)) return "anticipo";
  if (/CHEQUE/.test(s)) return "cheque";
  if (/TRANSF/.test(s)) return "transferencia";
  if (/CRUCE/.test(s)) return "cruce con factura";
  if (/NOTA DE CR/.test(s)) return "nota de crédito";
  if (/SALDO A FAVOR/.test(s)) return "saldo a favor";
  if (/REDONDEO/.test(s)) return "ajuste redondeo";
  if (/TARJETA/.test(s)) return "tarjeta";
  return s ? s.toLowerCase() : "sin forma";
}
// documento base: 220357329-3 → 220357329 (un solo depósito repartido); retenciones/SRI (001-001-…) se quedan tal cual
function docBase(ref, f) {
  const r = String(ref || "").trim().toUpperCase();
  if (!r) return "";
  if (f !== "retención" && /^\d{5,}-\d{1,2}$/.test(r)) return r.replace(/-\d{1,2}$/, "");
  return r;
}
export async function historialPagos(op, b, sql) {
  if (op !== "cxc_pagos_get") return null;
  const cid = String(b.customer_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(cid)) throw new Error("customer_id inválido");
  const TZ = "America/Guayaquil";
  const D = (x)=>/^\d{4}-\d{2}-\d{2}$/.test(String(x || "")) ? String(x) : null;
  const desde = D(b.desde), hasta = D(b.hasta);
  const [cli] = await sql`select id, name, coalesce(ruc,'') ruc from app.customers where id=${cid}::uuid`;
  if (!cli) throw new Error("Cliente no existe");
  const sos = await sql`select s.id::text id, s.order_number ov, coalesce(i.numero_sri, s.factura_sri, '') factura, s.total::float total,
      coalesce(s.is_invoiced,false) facturada, coalesce(s.is_cancelled,false) anulada, coalesce(s.is_quote,false) cot,
      coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text fecha_factura
    from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id where s.customer_id=${cid}::uuid and not coalesce(s.is_quote,false)`;
  const SO = Object.fromEntries(sos.map((s)=>[
      s.id,
      s
    ]));
  const ids = sos.map((s)=>s.id);
  const pays = ids.length ? await sql`select p.id::text id, p.sales_order_id::text so, p.line_num, p.amount::float amount, (p.date_paid at time zone ${TZ})::date::text fecha, p.date_paid,
      coalesce(p.payment_method,'') metodo, coalesce(p.reference_number,'') ref, coalesce(p.remarks,'') nota, coalesce(p.created_by,'') usuario
    from app.so_payments p where p.sales_order_id = any(${ids}::uuid[]) order by p.date_paid, p.sales_order_id, p.line_num` : [];
  const revs = ids.length ? await sql`select r.id, r.doc_id::text so, coalesce(r.referencia,'') ref, r.pay_id::text pay_id, coalesce(r.motivo,'') motivo, coalesce(r.actor,'') actor,
      (r.at at time zone ${TZ})::date::text fecha_rev, r.pago from app.pago_reversiones r where r.tipo='so' and r.doc_id = any(${ids}::uuid[]) order by r.at` : [];
  const bms = await sql`select m.id::text id, m.bank, m.account, m.date::text fecha, coalesce(m.reference,'') ref, m.amount::float amount, coalesce(m.applied_by,'') applied_by, m.applied
    from app.bank_movements m where m.direction is distinct from 'debit' and m.applied is not null and jsonb_typeof(m.applied)='array'
      and (m.customer_id=${cid}::uuid or exists (select 1 from jsonb_array_elements(m.applied) a, jsonb_array_elements_text(coalesce(a->'pay_ids','[]'::jsonb)) pid
        where pid ~ '^[0-9a-f-]{36}$' and pid::uuid in (select id from app.so_payments where sales_order_id = any(${ids}::uuid[]))))`.catch(()=>[]);
  const BM = {};
  for (const m of bms)for (const a of m.applied || [])for (const pid of a.pay_ids || [])BM[String(pid)] = m;
  // saldo de cada factura después de cada aplicación (cronológico, todos los pagos vigentes)
  const corre = {}, despues = {};
  for (const p of pays){
    corre[p.so] = R2((corre[p.so] || 0) + p.amount);
    despues[p.id] = R2((SO[p.so]?.total || 0) - corre[p.so]);
  }
  const G = {};
  const grupo = (key, base)=>G[key] ??= {
      ...base,
      aplicaciones: [],
      monto: 0,
      aplicado: 0,
      revertido: 0
    };
  for (const p of pays){
    const f = forma(p.metodo), so = SO[p.so], m = BM[p.id];
    const base = docBase(p.ref, f);
    const key = m ? "bm:" + m.id : base ? f + "|" + base + "|" + (f === "retención" ? "" : p.fecha) : "id:" + p.id;
    const g = grupo(key, {
      fecha: m?.fecha || p.fecha,
      forma: f,
      metodo: p.metodo,
      documento: m?.ref || base || "",
      banco: m ? m.account && m.bank && String(m.account).toUpperCase().includes(String(m.bank).toUpperCase()) ? String(m.account) : [
        m.bank,
        m.account
      ].filter(Boolean).join(" · ") : /Banco\s+([A-Z]+)/i.exec(p.nota)?.[1] || /Bco\.?\s*(Pich\w*|Guay\w*|Pac\w*|Prod\w*|Intern\w*|Bolivar\w*)/i.exec(p.nota)?.[1] || "",
      usuario: p.usuario || m?.applied_by || "",
      bank_monto: m ? R2(m.amount) : null,
      nota: p.nota.slice(0, 200)
    });
    if (!g.usuario && p.usuario) g.usuario = p.usuario;
    g.aplicaciones.push({
      pay_id: p.id,
      ov: so?.ov || "",
      factura: so?.factura || "",
      sin_factura: !(so?.factura || "").trim() || !/\d/.test(so?.factura || ""),
      monto: R2(p.amount),
      saldo_despues: despues[p.id],
      total_factura: R2(so?.total),
      estado: "aplicado",
      ref: p.ref
    });
    g.aplicado = R2(g.aplicado + p.amount);
  }
  for (const r of revs){
    const p = r.pago || {}, f = forma(p.payment_method), so = SO[r.so];
    const fecha = String(p.date_paid || "").slice(0, 10) || r.fecha_rev;
    const base = docBase(p.reference_number || r.ref, f);
    // reversos agrupados por documento+fecha (una fila «revertido» por depósito duplicado); nunca suman
    const g = grupo(base ? "rev|" + f + "|" + base + "|" + fecha : "rev:" + r.id, {
      fecha,
      forma: f,
      metodo: p.payment_method || "",
      documento: base,
      banco: "",
      usuario: r.actor,
      bank_monto: null,
      nota: ""
    });
    g.aplicaciones.push({
      pay_id: r.pay_id,
      ov: so?.ov || r.order_number || "",
      factura: so?.factura || "",
      monto: R2(p.amount),
      saldo_despues: null,
      total_factura: R2(so?.total),
      estado: "revertido",
      motivo: r.motivo,
      revertido_por: r.actor,
      fecha_reverso: r.fecha_rev,
      ref: p.reference_number || r.ref
    });
    g.revertido = R2(g.revertido + (Number(p.amount) || 0));
  }
  let pagos = Object.values(G).map((g)=>{
    const vig = g.aplicaciones.filter((a)=>a.estado === "aplicado");
    const anticipo = g.forma === "anticipo" || vig.some((a)=>a.sin_factura);
    const sinAplicar = vig.filter((a)=>a.sin_factura).reduce((t, a)=>t + a.monto, 0);
    const libre = g.bank_monto != null ? R2(g.bank_monto - g.aplicado) : 0;
    g.monto = g.bank_monto != null ? g.bank_monto : g.aplicado;
    g.saldo_favor = R2(Math.max(0, libre) + Math.max(0, sinAplicar));
    g.estado = !vig.length ? "revertido" : g.saldo_favor > 0.05 ? "saldo a favor" : "aplicado";
    g.tiene_reversos = g.aplicaciones.some((a)=>a.estado === "revertido");
    g.anticipo = anticipo;
    g.aplicaciones.sort((a, b)=>a.estado === b.estado ? String(a.ov).localeCompare(String(b.ov)) : a.estado === "aplicado" ? -1 : 1);
    return g;
  });
  pagos = pagos.filter((g)=>(!desde || g.fecha >= desde) && (!hasta || g.fecha <= hasta));
  pagos.sort((a, b)=>a.fecha === b.fecha ? String(b.documento).localeCompare(String(a.documento)) : a.fecha < b.fecha ? 1 : -1);
  const ok = pagos.filter((g)=>g.estado !== "revertido");
  const tot = {
    recibido: R2(ok.filter((g)=>g.forma !== "retención").reduce((t, g)=>t + g.monto, 0)),
    retenciones: R2(ok.filter((g)=>g.forma === "retención").reduce((t, g)=>t + g.aplicado, 0)),
    aplicado: R2(ok.reduce((t, g)=>t + g.aplicado, 0)),
    saldo_favor: R2(ok.reduce((t, g)=>t + g.saldo_favor, 0)),
    revertido: R2(pagos.reduce((t, g)=>t + g.revertido, 0)),
    n_pagos: ok.length,
    n_revertidos: pagos.reduce((t, g)=>t + g.aplicaciones.filter((a)=>a.estado === "revertido").length, 0)
  };
  // duplicados: mismo documento + misma factura + mismo monto vigentes más de una vez
  const dk = {}, duplicados = [];
  for (const p of pays){
    if (!p.ref.trim() || p.amount <= 0) continue;
    const k = p.so + "|" + p.ref.trim().toUpperCase() + "|" + R2(p.amount);
    if (dk[k]) duplicados.push({
      ov: SO[p.so]?.ov,
      ref: p.ref,
      monto: R2(p.amount)
    });
    else dk[k] = 1;
  }
  // cuadre (todo el historial, sin filtro de fechas): facturado − aplicado a facturas = saldo; vs estado de cuenta (solo saldos > $0.05)
  const fact = sos.filter((s)=>s.facturada && !s.anulada && /\d/.test(s.factura));
  let facturado = 0, aplicadoFact = 0, saldoEc = 0, sobrepagos = 0;
  for (const s of fact){
    const pg = R2(corre[s.id] || 0), sd = R2(s.total - pg);
    facturado += s.total;
    aplicadoFact += pg;
    if (sd > 0.05) saldoEc += sd;
    else if (sd < -0.05) sobrepagos += -sd;
  }
  const cuadre = {
    facturado: R2(facturado),
    aplicado_a_facturas: R2(aplicadoFact),
    saldo_calculado: R2(facturado - aplicadoFact),
    saldo_estado_cuenta: R2(saldoEc),
    sobrepagos_en_facturas: R2(sobrepagos),
    diferencia: R2(facturado - aplicadoFact - saldoEc + sobrepagos)
  };
  return {
    cliente: cli,
    desde,
    hasta,
    pagos,
    totales: tot,
    cuadre,
    duplicados,
    generado: new Date().toISOString()
  };
}
