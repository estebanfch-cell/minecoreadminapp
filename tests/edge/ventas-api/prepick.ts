// Pre-preparar: reserva exclusiva. No mueve stock.
// El stock libre y el packing que aún no se recibió se reparten una sola vez, la OV más antigua primero.
export const PERM = "~prep.e.prepick=1";
const r4 = (n)=>Math.round(n * 10000) / 10000;
export function puedePrepick(modulos, rol) {
  if (rol === "cliente" || rol === "proveedor") return false;
  const m = Array.isArray(modulos) ? modulos : String(modulos || "").split(",");
  return m.map((x)=>String(x).trim()).includes(PERM);
}
// lineas ya vienen ordenadas: OV más antigua primero, luego line_num.
// stock y pack son lo que queda libre (físico menos reservas abiertas; packing menos recibido y menos reservas).
export function asignar(ordenes, stock, pack) {
  const S = {};
  const P = {};
  for (const k of Object.keys(stock || {}))S[k] = Math.max(0, Number(stock[k]) || 0);
  for (const k of Object.keys(pack || {}))P[k] = Math.max(0, Number(pack[k]) || 0);
  const out = [];
  for (const o of ordenes || []){
    const lineas = [];
    for (const l of o.lineas || []){
      let need = Math.max(0, Number(l.pendiente) || 0);
      if (!(need > 0)) continue;
      const deStock = Math.min(need, S[l.product_id] || 0);
      S[l.product_id] = r4((S[l.product_id] || 0) - deStock);
      need = r4(need - deStock);
      const dePack = Math.min(need, P[l.product_id] || 0);
      P[l.product_id] = r4((P[l.product_id] || 0) - dePack);
      need = r4(need - dePack);
      lineas.push({
        ...l,
        de_stock: deStock,
        de_pack: dePack,
        falta: need
      });
    }
    if (!lineas.some((l)=>l.de_stock + l.de_pack > 0)) continue;
    out.push({
      id: o.id,
      num: o.num,
      fecha: o.fecha,
      cliente: o.cliente,
      clase: lineas.some((l)=>l.falta > 0) ? "parcial" : "completa",
      lineas
    });
  }
  return out;
}
// Lo que llega se queda. Lo que falta pasa a la parte nueva (el split vivo numera).
export function planDividir(g) {
  const queda = g.lineas.filter((l)=>l.de_stock + l.de_pack > 0);
  const partes = g.lineas.filter((l)=>l.falta > 0).map((l)=>({
      line_id: l.line_id,
      quantity: l.falta,
      sku: l.sku
    }));
  if (!queda.length) return {
    ok: false,
    motivo: "Nada de esta orden llega en el packing ni hay stock. No se divide.",
    partes: []
  };
  if (!partes.length) return {
    ok: false,
    motivo: "Esta orden queda completa con lo que llega. No hace falta dividir.",
    partes: []
  };
  return {
    ok: true,
    motivo: "",
    partes
  };
}
export function aplicarRecepcion(reservas, recibo) {
  const key = String(recibo.key || "");
  if (!key) throw new Error("falta la clave de la recepción");
  const ya = (reservas || []).some((r)=>(r.keys || []).includes(key));
  if (ya) return {
    ya: true,
    tomas: [],
    reservas
  };
  let left = Math.max(0, Number(recibo.qty) || 0);
  const tomas = [];
  const next = (reservas || []).map((r)=>({
      ...r,
      keys: (r.keys || []).slice()
    }));
  for (const r of next){
    if (!(left > 0)) break;
    if (r.product_id !== recibo.product_id || !(r.qty_pack > 0)) continue;
    const q = Math.min(left, r.qty_pack);
    r.qty_pack = r4(r.qty_pack - q);
    r.keys.push(key);
    left = r4(left - q);
    tomas.push({
      id: r.id,
      line_id: r.line_id,
      qty: q,
      sublocation: String(recibo.sublocation || "")
    });
  }
  return {
    ya: false,
    tomas,
    reservas: next
  };
}
