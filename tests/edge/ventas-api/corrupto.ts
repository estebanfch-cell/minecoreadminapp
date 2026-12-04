// r568: clasifica errores de inFlow causados por datos corruptos en la orden de inFlow.
// Devuelve mensaje en español (string) si requiere corrección humana; null si es un error normal (reintentable).
export const CORRUPTO_IDS = [
  "duplicate_ship_containers",
  "duplicate_pack_containers",
  "duplicate_containers"
];
export function dupContenedores(shipLines) {
  const visto = new Map(), dups = [];
  for (const l of shipLines || [])for (const c of l?.containers || []){
    const k = String(c);
    if (visto.has(k)) dups.push({
      contenedor: k,
      envio: l.salesOrderShipLineId || null,
      original: visto.get(k)
    });
    else visto.set(k, l.salesOrderShipLineId || null);
  }
  return dups;
}
export function esCorrupto(msg) {
  const m = String(msg || "");
  return CORRUPTO_IDS.some((x)=>m.includes(x)) || /can only be shipped once|is on more than one shipment/i.test(m);
}
export function mensajeDup(dups, msg) {
  if (dups.length) return dups.map((d)=>`Envío duplicado en inFlow (contenedor ${d.contenedor} en más de un envío): corregir el envío ${d.envio || "?"} en inFlow`).join("; ") + " [requiere corrección manual; sin reintento automático]";
  const n = (String(msg).match(/Container (\S+) is on more than one/i) || [])[1] || "?";
  return `Envío duplicado en inFlow (contenedor ${n} en más de un envío): corregir el envío en inFlow [requiere corrección manual; sin reintento automático]`;
}
export async function inflowCorrupto(msg, j, sql, inflow) {
  if (!esCorrupto(msg)) return null;
  let dups = [];
  try {
    const [s] = j?.sales_order_id ? await sql`select inflow_id from app.sales_orders where id=${j.sales_order_id}` : [];
    const id = s?.inflow_id || j?.inflow_request?.salesOrderId;
    if (id) dups = dupContenedores((await inflow("GET", `/sales-orders/${id}?include=shipLines`))?.shipLines);
  } catch (_) {}
  return mensajeDup(dups, msg);
}
