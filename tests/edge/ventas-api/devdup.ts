// r568c: evita la doble devolución en inFlow al cancelar una OV pickeada.
// Si el ajuste es «Devolución por cancelación <OV>», la OV está cancelada en inFlow (quick-cancel ya devolvió lo pickeado)
// y el stock de inFlow ya alcanza lo que tiene Minecore (que incluye la devolución), el ajuste NO se manda (queda solo el registro local).
export function yaCubierto(lineas) {
  // lineas: [{inflow, minecore}] ; cubierto si en todas inFlow >= Minecore
  return lineas.length > 0 && lineas.every((x)=>Number(x.inflow) + 1e-6 >= Number(x.minecore));
}
export function esDevCancel(d) {
  return /^Devoluci[oó]n por cancelaci[oó]n /i.test(String(d?.remarks || ""));
}
export async function devYaEnInflow(sql, inflow, d, ls) {
  if (!esDevCancel(d)) return null;
  const [so] = await sql`select s.order_number, s.inflow_id from app.stock_local_moves m join app.sales_orders s on s.id=m.sales_order_id where m.doc_id=${d.id} and m.kind='so_restock' limit 1`;
  if (!so?.inflow_id) return null;
  const o = await inflow("GET", `/sales-orders/${so.inflow_id}`).catch(()=>null);
  if (o?.isCancelled !== true) return null;
  const lineas = [];
  for (const x of ls){
    const sub = String(x.from_sub || "");
    const [m] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${x.product_id} and location_id=${d.location_id} and coalesce(sublocation,'')=${sub}`;
    const [p] = await sql`select inflow_id from app.products where id=${x.product_id}`;
    const r = await inflow("GET", `/products/${p?.inflow_id || x.product_id}?include=inventoryLines`).catch(()=>null);
    if (!r) return null; // sin lectura ⇒ no se puede verificar ⇒ se manda como antes
    const q = (r.inventoryLines || []).filter((l)=>String(l.locationId) === String(d.l_in) && String(l.sublocation || "") === sub).reduce((a, l)=>a + Number(l.quantityOnHand ?? l.quantity ?? 0), 0);
    lineas.push({
      inflow: q,
      minecore: Number(m?.q || 0)
    });
  }
  if (!yaCubierto(lineas)) return null;
  await sql`update app.stock_local_moves set status='enviado', sent_at=now() where status='pendiente' and doc_id=${d.id}`;
  await sql`update app.inv_docs set sync_status='local' where id=${d.id}`;
  return `omitido: inFlow ya devolvió el stock al cancelar ${so.order_number} (quick-cancel); ajuste solo local, sin doble devolución`;
}
// chequeo: OV con cancelOrder verificado en inFlow + ajuste de devolución también enviado a inFlow ⇒ posible doble devolución
export const SQL_DEV_DUP = `select s.order_number, d.number ajuste, d.id doc_id
  from app.inv_docs d join app.stk_outbox k on k.doc_id=d.id and k.op='upsertAdjust' and k.status='verificado'
  join app.stock_local_moves m on m.doc_id=d.id and m.kind='so_restock'
  join app.sales_orders s on s.id=m.sales_order_id
  join app.so_outbox c on c.sales_order_id=s.id and c.op='cancelOrder' and c.status='verificado'
  where d.remarks ilike 'Devoluci%n por cancelaci%n %' and coalesce(d.estado,'')<>'cancelado'
  group by 1,2,3 order by 1`;
