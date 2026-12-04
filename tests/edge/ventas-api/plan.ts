// r563 · EFCH t1282: Plan de pagos por cuotas en la OV (también facturadas; no toca la factura SRI).
// Cuotas = días desde la factura o fecha fija + monto. Suma = total de la orden (±0.02). Pagado FIFO por app.so_plan_cuotas.
// due_date de la OV (trigger app.so_due_date_trg) = primera cuota pendiente → es el único vencimiento que viaja a inFlow.
import { mcRound } from "./round.ts";
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
export async function planCuotas(sql, soId) {
  const c = await sql`select id, seq, kind, amount::float amount, vence::text vence, dias, nota, pagado::float pagado, pendiente::float pendiente, estado, dias_mora from app.so_plan_cuotas(${soId}::uuid)`;
  return c;
}
export async function planPagos(op, b, sql, actor) {
  if (![
    "planPagos",
    "planPagosVer",
    "planPagosQuitar",
    "planPagosPropuesta"
  ].includes(op)) return null;
  if (op === "planPagosPropuesta") return planPropuesta(b, sql, actor);
  const [s] = await sql`select id, order_number, total::float total, is_quote, is_cancelled, coalesce(amount_paid,0)::float pagado from app.sales_orders where ${b.id ? sql`id=${String(b.id)}::uuid` : sql`order_number=${String(b.order_number || "")}`}`;
  if (!s) throw new Error("Orden no existe");
  const ver = async ()=>{
    const [p] = await sql`select id, status, notas, created_by, updated_by, updated_at, neto_ret, anticipo::float anticipo, retencion::float retencion, n_cuotas, ult_dias, reparto, ret_esquema from app.so_payment_plans where sales_order_id=${s.id} and status in ('activo','cumplido') order by created_at desc limit 1`;
    const [d] = await sql`select due_date::text due_date from app.sales_orders where id=${s.id}`;
    return {
      orden: s.order_number,
      total: r2(s.total),
      retencion: r2((await sql`select app.so_ret_total(${s.id}::uuid)::float r`)[0].r),
      plan: p || null,
      cuotas: p ? await planCuotas(sql, s.id) : [],
      due_date: d.due_date
    };
  };
  if (op === "planPagosVer") return ver();
  if (s.is_quote || s.is_cancelled) throw new Error("El plan de pagos es solo para órdenes de venta activas");
  if (op === "planPagosQuitar" || op === "planPagos" && b.quitar === true) {
    await sql.begin(async (t)=>{
      await t`update app.so_payment_plans set status='anulado', updated_by=${actor}, updated_at=now() where sales_order_id=${s.id} and status<>'anulado'`;
      await t`update app.sales_orders set updated_at=now() where id=${s.id}`; // trigger recalcula due_date
      await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'plan_pagos_quitar',${s.id},${t.json({})})`;
    });
    return ver();
  }
  const items = (Array.isArray(b.items) ? b.items : []).map((i)=>({
      amount: r2(i.amount),
      dias: i.due_date ? null : i.dias == null || i.dias === "" ? null : Math.trunc(Number(i.dias)),
      due_date: i.due_date ? String(i.due_date).slice(0, 10) : null,
      nota: i.nota ? String(i.nota).slice(0, 200) : null,
      kind: [
        "anticipo",
        "cuota",
        "saldo"
      ].includes(i.kind) ? i.kind : null
    }));
  if (!items.length) throw new Error("Agrega al menos una cuota");
  if (items.length > 36) throw new Error("Máximo 36 cuotas");
  for (const [k, i] of items.entries()){
    if (!(i.amount > 0)) throw new Error("Cuota " + (k + 1) + ": monto inválido");
    if (i.due_date == null && (i.dias == null || !(i.dias >= 0) || i.dias > 1095)) throw new Error("Cuota " + (k + 1) + ": pon días (0–1095) o una fecha");
    if (i.due_date && !/^\d{4}-\d{2}-\d{2}$/.test(i.due_date)) throw new Error("Cuota " + (k + 1) + ": fecha inválida");
  }
  const tot = r2(items.reduce((a, i)=>a + i.amount, 0));
  // r579 EFCH t1331u: plan neto de retención. Anticipo BRUTO (incluye la retención); cuota anticipo = anticipo − retención; suma = total − retención.
  const neto = b.neto === true;
  const ret = neto ? r2((await sql`select app.so_ret_total(${s.id}::uuid)::float r`)[0].r) : 0;
  let antic = null;
  if (neto && b.anticipo != null && b.anticipo !== "") {
    antic = r2(b.anticipo);
    if (!(antic >= 0)) throw new Error("El anticipo no puede ser negativo");
    if (antic > r2(s.total) + 0.005) throw new Error("El anticipo (" + antic.toFixed(2) + ") no puede ser mayor que el total de la orden (" + r2(s.total).toFixed(2) + ")");
  }
  if (neto) {
    const obj = r2(s.total - ret);
    if (Math.abs(tot - obj) > 0.02) throw new Error("La suma de las cuotas (" + tot.toFixed(2) + ") no cuadra con total − retención (" + obj.toFixed(2) + "). Diferencia " + r2(obj - tot).toFixed(2));
  } else if (Math.abs(tot - r2(s.total)) > 0.02) throw new Error("La suma de las cuotas (" + tot.toFixed(2) + ") no cuadra con el total de la orden (" + r2(s.total).toFixed(2) + "). Diferencia " + r2(s.total - tot).toFixed(2));
  await sql.begin(async (t)=>{
    await t`update app.so_payment_plans set status='anulado', updated_by=${actor}, updated_at=now() where sales_order_id=${s.id} and status<>'anulado'`;
    const [p] = await t`insert into app.so_payment_plans(sales_order_id,status,total,notas,created_by,updated_by,neto_ret,anticipo,retencion,n_cuotas,ult_dias,reparto,ret_esquema) values (${s.id},'activo',${tot},${b.notas ? String(b.notas).slice(0, 500) : null},${actor},${actor},${neto},${antic},${ret},${b.n_cuotas == null ? null : Math.trunc(Number(b.n_cuotas)) || null},${b.ult_dias == null ? null : Math.trunc(Number(b.ult_dias))},${b.reparto ? String(b.reparto).slice(0, 10) : null},${neto ? 2 : null}) returning id`;
    let q = 0;
    for (const i of items){
      q++;
      await t`insert into app.so_payment_plan_items(plan_id,seq,kind,amount,due_date,dias,nota) values (${p.id},${q},${i.kind || (q === 1 && items.length > 1 && i.dias === 0 ? "anticipo" : "cuota")},${i.amount},${i.due_date},${i.dias},${i.nota})`;
    }
    await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'plan_pagos',${s.id},${t.json({
      items,
      notas: b.notas || null
    })})`;
    await t`update app.sales_orders set updated_at=now() where id=${s.id}`; // trigger → due_date = primera cuota pendiente
  });
  return ver();
}
// b546 · EFCH t1359u: «Términos de pago» propuestos en la COTIZACIÓN. Mismo esquema que el plan de la OV (so_payment_plans/items),
// guardado como status='borrador' (no cuenta para cartera ni vencimientos). Al convertir a OV, el trigger app.so_propuesta_conv lo activa tal cual
// (app.so_plan_propuesta_activar: re-escala por pct solo si el total cambió; neto_ret/ret_esquema=2 ⇒ la retención se reparte en cuotas pendientes).
// Validación en servidor: anticipo y cuotas en % o monto, ≥0; suma = 100 % del total (±0.02); días 0–1095 o fecha ≥ fecha de la cotización; vencimientos en orden.
export async function planPropuesta(b, sql, actor) {
  const [s] = await sql`select id, order_number, total::float total, is_quote, is_cancelled, (order_date at time zone 'America/Guayaquil')::date::text fecha from app.sales_orders where ${b.id ? sql`id=${String(b.id)}::uuid` : sql`order_number=${String(b.order_number || "")}`}`;
  if (!s) throw new Error("Cotización no existe");
  const T = r2(s.total);
  const ver = async ()=>{
    const [p] = await sql`select id, status, notas, created_by, updated_by, updated_at, anticipo::float anticipo, n_cuotas, ult_dias, reparto from app.so_payment_plans where sales_order_id=${s.id} and status='borrador' order by created_at desc limit 1`;
    const items = p ? await sql`select seq, kind, pct::float pct, amount::float amount, due_date::text due_date, dias, nota from app.so_plan_escalar(${p.id}::uuid, ${T})` : [];
    return {
      orden: s.order_number,
      total: T,
      es_cotizacion: !!s.is_quote,
      propuesta: p ? {
        ...p,
        items
      } : null
    };
  };
  if (b.ver === true) return ver();
  if (!s.is_quote) throw new Error("Los términos de pago propuestos son solo para cotizaciones; en la orden de venta usa «Plan de pagos»");
  if (s.is_cancelled) throw new Error("Cotización cancelada");
  if (b.quitar === true) {
    await sql.begin(async (t)=>{
      await t`update app.so_payment_plans set status='anulado', updated_by=${actor}, updated_at=now() where sales_order_id=${s.id} and status='borrador'`;
      await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'plan_propuesta_quitar',${s.id},${t.json({})})`;
    });
    return ver();
  }
  if (!(T > 0)) throw new Error("La cotización no tiene total; agrega productos antes de proponer términos de pago");
  const raw = Array.isArray(b.items) ? b.items : [];
  if (!raw.length) throw new Error("Agrega al menos una cuota");
  if (raw.length > 36) throw new Error("Máximo 36 cuotas");
  const items = raw.map((i, k)=>{
    const n = "Cuota " + (k + 1) + ": ";
    const hasP = i.pct != null && i.pct !== "", hasA = i.amount != null && i.amount !== "";
    if (!hasP && !hasA) throw new Error(n + "pon % o monto");
    const pct = hasP ? Number(i.pct) : null, am = hasA ? Number(i.amount) : null;
    if (hasP && !(pct >= 0 && pct <= 100)) throw new Error(n + "el % debe estar entre 0 y 100");
    if (hasA && !(am >= 0)) throw new Error(n + "el monto no puede ser negativo");
    const amount = hasA && !hasP ? r2(am) : r2(T * pct / 100);
    const due = i.due_date ? String(i.due_date).slice(0, 10) : null;
    const dias = due ? null : i.dias == null || i.dias === "" ? null : Math.trunc(Number(i.dias));
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error(n + "fecha inválida");
    if (due && s.fecha && due < s.fecha) throw new Error(n + "la fecha (" + due + ") es anterior a la cotización (" + s.fecha + ")");
    if (!due && (dias == null || !(dias >= 0) || dias > 1095)) throw new Error(n + "pon días (0–1095) o una fecha");
    const kind = [
      "anticipo",
      "cuota",
      "saldo"
    ].includes(i.kind) ? i.kind : k === 0 && dias === 0 && raw.length > 1 ? "anticipo" : "cuota";
    return {
      amount,
      pct: hasP ? Math.round(pct * 1e6) / 1e6 : null,
      dias,
      due_date: due,
      kind,
      nota: i.nota ? String(i.nota).slice(0, 200) : null
    };
  }).filter((i)=>i.amount > 0.004 || i.pct > 0);
  if (!items.length) throw new Error("Todas las cuotas están en 0");
  if (items.filter((i)=>i.kind === "anticipo").length > 1) throw new Error("Solo puede haber un anticipo");
  if (items.some((i, k)=>i.kind === "anticipo" && k > 0)) throw new Error("El anticipo debe ser la primera cuota");
  // vencimientos coherentes: con días, en orden no decreciente; con fecha fija, idem
  for(let k = 1; k < items.length; k++){
    const a = items[k - 1], c = items[k];
    if (a.dias != null && c.dias != null && c.dias < a.dias) throw new Error("Cuota " + (k + 1) + ": vence antes (" + c.dias + " días) que la cuota " + k + " (" + a.dias + " días)");
    if (a.due_date && c.due_date && c.due_date < a.due_date) throw new Error("Cuota " + (k + 1) + ": la fecha es anterior a la cuota " + k);
  }
  // cuadre exacto: los centavos van a la última cuota; % faltante/excedente → error claro
  const tot = r2(items.reduce((x, i)=>x + i.amount, 0));
  if (Math.abs(tot - T) > 0.02) throw new Error("Las cuotas suman " + tot.toFixed(2) + " (" + (tot / T * 100).toFixed(2) + " %) y deben sumar el 100 % del total de la cotización (" + T.toFixed(2) + "). Diferencia " + r2(T - tot).toFixed(2));
  if (Math.abs(tot - T) > 0.004) items[items.length - 1].amount = r2(items[items.length - 1].amount + T - tot);
  for (const i of items)if (i.pct == null) i.pct = Math.round(i.amount / T * 100 * 1e6) / 1e6;
  const antic = items[0].kind === "anticipo" ? items[0].amount : null;
  await sql.begin(async (t)=>{
    await t`update app.so_payment_plans set status='anulado', updated_by=${actor}, updated_at=now() where sales_order_id=${s.id} and status='borrador'`;
    const [p] = await t`insert into app.so_payment_plans(sales_order_id,status,total,notas,created_by,updated_by,neto_ret,anticipo,retencion,n_cuotas,ult_dias,reparto,ret_esquema) values (${s.id},'borrador',${T},${b.notas ? String(b.notas).slice(0, 500) : null},${actor},${actor},true,${antic},0,${b.n_cuotas == null ? null : Math.trunc(Number(b.n_cuotas)) || null},${b.ult_dias == null ? null : Math.trunc(Number(b.ult_dias))},${b.reparto ? String(b.reparto).slice(0, 10) : null},2) returning id`;
    let q = 0;
    for (const i of items){
      q++;
      await t`insert into app.so_payment_plan_items(plan_id,seq,kind,pct,amount,due_date,dias,nota) values (${p.id},${q},${i.kind},${i.pct},${i.amount},${i.due_date},${i.dias},${i.nota})`;
    }
    await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'plan_propuesta',${s.id},${t.json({
      items,
      notas: b.notas || null
    })})`;
  });
  return ver();
}
