// b556: «Pendientes» + Dividir. b759: la lista principal incluye también OV parciales (algún stock picable en la bodega de la OV).
export const PERM_PREP_PEND = "~prep.pend=1";
export async function puedePrepPend(sql, actor) {
  const [u] = await sql`select rol, modulos from app.portal_users where lower(nombre)=lower(${String(actor || "")}) and activo limit 1`;
  if (!u) return false;
  return u.rol === "admin" || (u.modulos || []).includes(PERM_PREP_PEND);
}
// Clasifica una OV de paraPiquear: lista (todo cubierto), pendiente (algo falta). Sin stock negativo: disponible ya viene con greatest(stock,0).
export function clasificar(o) {
  const pend = (o.lineas || []).filter((x)=>x.pendiente > 0);
  if (!pend.length) return null;
  return pend.every((x)=>x.disponible >= x.pendiente) ? "lista" : "pendiente";
}
// Plan de dividir: lo cubierto pasa a la OV nueva. Stock por producto se reparte una sola vez entre líneas del mismo producto.
export function planListo(lineas, stockPorProducto) {
  const usado = {}, va = [], det = [];
  for (const l of lineas || []){
    const pend = Math.max(0, Number(l.pendiente) || 0);
    if (!(pend > 0)) continue;
    if (Number(l.pickeado) > 0) throw new Error("La orden ya tiene productos preparados: no se puede dividir.");
    const st = stockPorProducto ? Math.max(0, Number(stockPorProducto[l.product_id]) || 0) : Math.max(0, Number(l.disponible) || 0);
    const libre = stockPorProducto ? Math.max(0, st - (usado[l.product_id] || 0)) : st;
    const toma = Math.min(pend, libre);
    usado[l.product_id] = (usado[l.product_id] || 0) + toma;
    det.push({
      line_id: l.line_id,
      sku: l.sku,
      nombre: l.nombre,
      pedido: l.pedido,
      listo: toma,
      falta: Math.round((pend - toma) * 1e4) / 1e4
    });
    if (toma > 0) va.push({
      line_id: l.line_id,
      quantity: toma
    });
  }
  const falta = det.some((d)=>d.falta > 0);
  if (!va.length) return {
    ok: false,
    motivo: "Nada de esta orden tiene stock todavía: no se puede dividir.",
    lineas: det,
    va
  };
  if (!falta) return {
    ok: false,
    motivo: "Toda la orden tiene stock: ya está lista para preparar, no hace falta dividir.",
    lineas: det,
    va
  };
  return {
    ok: true,
    lineas: det,
    va
  };
}
