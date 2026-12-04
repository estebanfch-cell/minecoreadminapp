// t2048u/t2049u: «Convertir en cotización» — invierte op convert (misma fila app.sales_orders).
// No llama a inFlow. No borra números: anula el MCOR-SO-… en app.document_numbers (is_void).
export function motivosBloqueo(info) {
  const m = [];
  if (info.is_quote) m.push("Esta ya es una cotización.");
  if (info.is_cancelled) m.push("No se puede convertir: la orden está cancelada.");
  if (info.split) m.push("No se puede convertir: la orden fue dividida.");
  if (info.picked) m.push("No se puede convertir: la orden ya está preparada o tiene producto escogido.");
  if (info.packed) m.push("No se puede convertir: la orden ya está empacada.");
  if (info.shipped) m.push("No se puede convertir: la orden ya fue despachada.");
  if (info.delivered) m.push("No se puede convertir: la orden ya fue entregada.");
  if (info.invoiced) m.push("No se puede convertir: la orden está facturada.");
  if (info.paid) m.push("No se puede convertir: la orden tiene un pago o anticipo aplicado.");
  return m;
}
function esSplit(s, hermanos) {
  if (s.parent_number || s.split_path) return true;
  if (/^MCOR-SO-\d+-\d+/i.test(String(s.order_number || ""))) return true;
  return (hermanos || 0) > 0;
}
export async function convertirEnCotizacion(sql, { s, actor, audit, recalc }) {
  if (!s) throw new Error("Orden no existe");
  const id = s.id;
  const [pick] = await sql`select coalesce(sum(quantity),0)::float q from app.so_pick_lines where sales_order_id=${id}::uuid`;
  const [pack] = await sql`select coalesce(sum(t.quantity),0)::float q from app.so_packages k join app.so_package_lines t on t.package_id=k.id where k.sales_order_id=${id}::uuid`;
  const [ship] = await sql`select count(*)::int n from app.so_shipments where sales_order_id=${id}::uuid`;
  const [ent] = await sql`select count(*)::int n from app.so_entregas where sales_order_id=${id}::uuid and (estado='entregado' or entregado_at is not null)`;
  const [fac] = await sql`select count(*)::int n from app.so_invoices where sales_order_id=${id}::uuid`;
  const [pag] = await sql`select coalesce(sum(amount),0)::float a from app.so_payments where sales_order_id=${id}::uuid`;
  const [planPago] = await sql`select coalesce(sum(i.paid_amount),0)::float a from app.so_payment_plans p join app.so_payment_plan_items i on i.plan_id=p.id where p.sales_order_id=${id}::uuid`;
  const [hnos] = await sql`select count(*)::int n from app.sales_orders where id<>${id}::uuid and not coalesce(is_cancelled,false) and (
    (root_number is not null and root_number=${s.root_number || ""} and ${s.root_number || ""}<>'')
    or (quote_number is not null and quote_number=${s.quote_number || ""} and ${s.quote_number || ""}<>'')
  )`;
  const info = {
    is_quote: !!s.is_quote,
    is_cancelled: !!s.is_cancelled,
    split: esSplit(s, hnos?.n),
    picked: (pick?.q || 0) > 0 || !!s.is_fully_picked || s.inventory_status === "started" || s.inventory_status === "fulfilled" || s.estado === "preparada" || s.estado === "en_proceso",
    packed: (pack?.q || 0) > 0,
    shipped: (ship?.n || 0) > 0 || !!s.shipped_date || s.estado === "despachada" || s.estado === "cerrada",
    delivered: !!s.entregado_at || (ent?.n || 0) > 0,
    invoiced: !!s.is_invoiced || !!String(s.factura_sri || "").trim() || (fac?.n || 0) > 0,
    paid: Math.abs(pag?.a || 0) > 0.05 || Math.abs(s.amount_paid || 0) > 0.05 || Math.abs(planPago?.a || 0) > 0.005 || s.payment_status && !/^(uninvoiced|unconfirmed|quote)$/i.test(s.payment_status)
  };
  const motivos = motivosBloqueo(info);
  if (motivos.length) throw new Error(motivos.join(" "));
  const soNum = s.order_number;
  let sqNum = String(s.quote_number || "").trim();
  let nueva = false;
  if (!sqNum) {
    sqNum = (await sql`select app.so_next_number('SQ') n`)[0].n;
    nueva = true;
  } else {
    const [clash] = await sql`select id, order_number from app.sales_orders where upper(order_number)=upper(${sqNum}) and id<>${id}::uuid`;
    if (clash) throw new Error("No se puede convertir: el número de cotización " + sqNum + " ya está en uso por " + clash.order_number + ".");
  }
  await sql.begin(async (t)=>{
    const lib = await t`update app.so_prepick set estado='liberada' where sales_order_id=${id}::uuid and estado='reservada' returning id`;
    await t`update app.so_payment_plans set status='borrador', updated_by=${actor}, updated_at=now() where sales_order_id=${id}::uuid and status='activo'`;
    const voided = await t`update app.document_numbers set is_void=true where number=${soNum} and doc_type='SO' returning number`;
    if (!voided.length) {
      await t`insert into app.document_numbers(number,doc_type,root_number,doc_id,is_void) values (${soNum},'SO',${s.root_number || soNum},${id}::uuid,true) on conflict (number) do update set is_void=true, doc_id=coalesce(app.document_numbers.doc_id, excluded.doc_id)`;
    }
    await t`insert into app.document_numbers(number,doc_type,root_number,doc_id,is_void) values (${sqNum},'SQ',${sqNum},${id}::uuid,false) on conflict (number) do update set doc_type='SQ', doc_id=coalesce(app.document_numbers.doc_id, excluded.doc_id), is_void=false`;
    await t`update app.sales_orders set
      is_quote=true, doc_type='SQ',
      quote_number=coalesce(nullif(quote_number,''), ${sqNum}),
      order_number=${sqNum}, root_number=${sqNum},
      split_path=null, parent_number=null,
      estado='cotizacion', inventory_status='quote', payment_status='quote',
      order_date=coalesce(quote_date, order_date),
      converted_at=null,
      updated_by=${actor}, version=version+1
      where id=${id}::uuid and not is_quote and not coalesce(is_cancelled,false)`;
    const [okrow] = await t`select order_number, is_quote from app.sales_orders where id=${id}::uuid`;
    if (!okrow || !okrow.is_quote || okrow.order_number !== sqNum) throw new Error("No se pudo convertir la orden en cotización. Recarga e inténtalo de nuevo.");
    await t`update app.precot set estado='CREADA', num_ov=null, inflow_num=${sqNum}, updated_at=now() where sales_order_id=${id}::uuid and estado in ('ORDEN','APROBADA')`;
    const [rest] = await t`select order_date, quote_date, converted_at from app.sales_orders where id=${id}::uuid`;
    await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'convertir_cotizacion',${id},${t.json({
      de: soNum,
      a: sqNum,
      nueva,
      reservas_liberadas: lib.length,
      order_date: rest?.order_date || null,
      quote_date: rest?.quote_date || null
    })})`;
  });
  if (recalc) await recalc(id);
  if (audit) {} // auditoría ya va en la transacción
  return {
    id,
    order_number: sqNum,
    quote_number: sqNum,
    so_number: soNum,
    nueva
  };
}
