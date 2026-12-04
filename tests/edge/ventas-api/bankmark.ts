import { mcRound } from './round.ts';
// bankmark.ts (r534) — marcar movimientos de app.bank_movements como aplicados y vincularlos al pago.
// Lo usa ag_banco_marcar_aplicado (agente) y ag_pago (regla permanente: al aplicar un pago del extracto se marca solo).
const UU = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const R2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
const APL = [
  "aplicado",
  "auto_aplicado"
];
const ESTADOS = [
  "aplicado",
  "ya_registrado"
];
const TOLB = 0.05;
const vista = (m)=>m && {
    id: m.id,
    cuenta: m.account,
    fecha: m.fecha,
    monto: Number(m.amount),
    direccion: m.direction,
    documento: m.reference,
    descripcion: m.description,
    estado: m.status,
    aplicado_por: m.applied_by,
    aplicado_en: m.applied_at,
    aplicado: m.applied
  };
const refsDe = (m)=>(Array.isArray(m.applied) ? m.applied : []).flatMap((a)=>[
      a.referencia,
      a.order_number,
      ...a.pay_ids || []
    ]).filter(Boolean).map(String);
async function resolver(sql, b) {
  const id = UU(b.id);
  const doc = String(b.documento ?? "").trim();
  if (!id && !doc) throw new Error("Falta id o documento");
  const monto = b.monto != null && b.monto !== "" ? R2(b.monto) : null;
  const fecha = b.fecha ? String(b.fecha).slice(0, 10) : null;
  if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error("fecha debe ser AAAA-MM-DD");
  const cuenta = b.cuenta ? String(b.cuenta).trim() : null;
  const rows = id ? await sql`select *, to_char(date,'YYYY-MM-DD') fecha from app.bank_movements where id=${id}::uuid` : await sql`select *, to_char(date,'YYYY-MM-DD') fecha from app.bank_movements
      where (reference=${doc} or (length(${doc})>=6 and description like ${"%" + doc + "%"}))
        and (${fecha}::date is null or date=${fecha}::date)
        and (${monto}::numeric is null or abs(amount-${monto}::numeric)<=0.01)
        and (${cuenta}::text is null or account ilike ${"%" + (cuenta || "") + "%"} or bank ilike ${"%" + (cuenta || "") + "%"})`;
  if (!rows.length) throw new Error(`Movimiento no encontrado (${id || doc}${fecha ? " " + fecha : ""}${monto != null ? " $" + monto : ""}). ¿Ya se importó el extracto?`);
  if (rows.length > 1) {
    const e = new Error(`Ambiguo: ${rows.length} movimientos coinciden; agrega fecha/monto/cuenta o usa id`);
    e.candidatos = rows.map(vista);
    throw e;
  }
  return rows[0];
}
async function pagosVinculados(sql, m, ref) {
  const tbl = m.direction === "D" ? "po" : "so";
  const pid = UU(ref);
  const mref = String(m.reference || "");
  if (tbl === "so") return await sql`select p.id, s.order_number, p.amount::float amount, p.reference_number from app.so_payments p join app.sales_orders s on s.id=p.sales_order_id
      where ${pid}::uuid is not null and p.id=${pid}::uuid
         or s.order_number=${ref} and (${mref}='' or coalesce(p.reference_number,'') like ${"%" + mref + "%"})
         or p.reference_number=${ref}
      order by p.date_paid`;
  return await sql`select p.id, o.order_number, p.amount::float amount, p.reference_number from app.po_payments p join app.purchase_orders o on o.id=p.purchase_order_id
      where ${pid}::uuid is not null and p.id=${pid}::uuid
         or o.order_number=${ref} and (${mref}='' or coalesce(p.reference_number,'') like ${"%" + mref + "%"})
         or p.reference_number=${ref}
      order by p.date_paid`;
}
export async function marcarBanco(sql, b, actor) {
  const ref = String(b.referencia ?? "").trim();
  if (!ref) throw new Error("Falta referencia (id de pago, OV/OC o factura)");
  const estado = String(b.estado || "aplicado");
  if (!ESTADOS.includes(estado)) throw new Error("estado debe ser: " + ESTADOS.join(", "));
  const dry = b.dry_run === true || b.dry_run === "true" || b.dry_run === 1;
  const m = await resolver(sql, b);
  if (APL.includes(m.status) || m.status === "ya_registrado" && Array.isArray(m.applied) && m.applied.length) {
    const prev = refsDe(m);
    if (prev.includes(ref)) return {
      ok_idempotente: true,
      dry_run: dry,
      cambia: false,
      nota: "Ya estaba aplicado con esa referencia; nada que hacer",
      movimiento: vista(m)
    };
    throw new Error(`Movimiento ya aplicado a otra referencia (${prev.join(", ") || m.applied_by || "sin referencia"}); no se cambia`);
  }
  const pagos = await pagosVinculados(sql, m, ref);
  const entry = {
    referencia: ref,
    order_number: pagos[0]?.order_number || null,
    amount: R2(pagos.reduce((t, p)=>t + p.amount, 0)) || Number(m.amount),
    pay_ids: pagos.map((p)=>p.id),
    pagos,
    by: actor,
    at: new Date().toISOString(),
    via: "ag_banco_marcar_aplicado"
  };
  const avisos = [];
  if (!pagos.length) avisos.push("No encontré el pago vinculado en Supabase; se guarda solo la referencia");
  else if (Math.abs(entry.amount - Number(m.amount)) > TOLB) avisos.push(`Pagos vinculados suman $${entry.amount} y el movimiento es $${Number(m.amount)}`);
  const despues = {
    status: estado,
    applied: [
      ...Array.isArray(m.applied) ? m.applied : [],
      entry
    ],
    applied_by: actor
  };
  if (dry) return {
    dry_run: true,
    cambia: true,
    antes: vista(m),
    despues,
    avisos
  };
  const [u] = await sql`update app.bank_movements set status=${estado}, applied=${sql.json(despues.applied)}, applied_at=now(), applied_by=${actor}, updated_at=now()
     where id=${m.id} and status=${m.status} returning *, to_char(date,'YYYY-MM-DD') fecha`;
  if (!u) throw new Error("El movimiento cambió mientras lo marcaba; reintenta");
  await sql`insert into app.bank_audit(movement_id,op,actor,before,after,result) values (${m.id},'ag_marcar',${actor},${sql.json({
    status: m.status,
    applied: m.applied ?? null
  })},${sql.json({
    status: estado,
    applied: despues.applied
  })},${sql.json({
    referencia: ref,
    pay_ids: entry.pay_ids,
    avisos
  })})`;
  return {
    dry_run: false,
    cambia: true,
    movimiento: vista(u),
    avisos
  };
}
// Regla permanente: al registrar un pago (ag_pago) se marca el movimiento del extracto con ese documento.
export async function autoMarcarBanco(sql, { tipo, ref, monto, fecha, order_number }, actor) {
  const r = String(ref || "").trim();
  if (r.length < 5) return {
    marcado: false,
    motivo: "referencia corta"
  };
  const dir = tipo === "po" ? "D" : "C";
  const rows = await sql`select *, to_char(date,'YYYY-MM-DD') fecha from app.bank_movements
     where direction=${dir} and status not in ('aplicado','auto_aplicado','ignorado','gasto_bancario','judicial')
       and (reference=${r} or (length(coalesce(reference,''))>=6 and ${r} like '%'||reference||'%'))
       and amount >= ${monto}::numeric - ${TOLB} and date between ${fecha}::date - 7 and ${fecha}::date + 7`;
  if (rows.length !== 1) return {
    marcado: false,
    motivo: rows.length ? "varios movimientos coinciden" : "movimiento no importado aún"
  };
  const m = rows[0];
  const [p] = tipo === "po" ? await sql`select p.id from app.po_payments p join app.purchase_orders o on o.id=p.purchase_order_id where o.order_number=${order_number} and p.reference_number=${r} and abs(p.amount-${monto})<=0.01 order by p.date_paid desc limit 1` : await sql`select p.id from app.so_payments p join app.sales_orders s on s.id=p.sales_order_id where s.order_number=${order_number} and p.reference_number=${r} and abs(p.amount-${monto})<=0.01 order by p.line_num desc limit 1`;
  const prev = Array.isArray(m.applied) ? m.applied : [];
  const applied = [
    ...prev,
    {
      referencia: r,
      order_number,
      amount: R2(monto),
      pay_ids: p ? [
        p.id
      ] : [],
      by: actor,
      at: new Date().toISOString(),
      via: "ag_pago"
    }
  ];
  const suma = R2(applied.reduce((t, a)=>t + (Number(a.amount) || 0), 0));
  const st = suma >= Number(m.amount) - TOLB ? "aplicado" : m.status;
  await sql`update app.bank_movements set status=${st}, applied=${sql.json(applied)}, applied_at=now(), applied_by=${actor}, updated_at=now() where id=${m.id} and status=${m.status}`;
  await sql`insert into app.bank_audit(movement_id,op,actor,before,after,result) values (${m.id},'ag_pago_auto',${actor},${sql.json({
    status: m.status,
    applied: m.applied ?? null
  })},${sql.json({
    status: st,
    applied
  })},${sql.json({
    order_number,
    ref: r,
    suma
  })})`;
  return {
    marcado: st === "aplicado",
    parcial: st !== "aplicado",
    movimiento_id: m.id,
    aplicado_suma: suma,
    monto_movimiento: Number(m.amount)
  };
}
