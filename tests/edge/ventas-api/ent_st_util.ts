// Helpers puros (sin Deno) — tests en Node y el edge los comparten.
export const ENT_ST_PERM = "~ent.e.st=1";
export function rutaSt(d) {
  return [
    d.desde,
    d.hacia
  ].filter(Boolean).join(" → ");
}
export function shapeStOrden(d) {
  const ruta = rutaSt(d);
  const cliente = [
    d.cliente,
    ruta
  ].filter(Boolean).join(" · ");
  return {
    id: d.id,
    kind: "st",
    order_number: d.order_number,
    cliente,
    desde: d.desde || "",
    hacia: d.hacia || "",
    enviado_entregas_at: d.enviado_entregas_at || null,
    lineas: d.lineas || 0,
    fotos: d.fotos || 0,
    estado: "en_transito"
  };
}
export function shapeStHecha(d) {
  const ruta = rutaSt(d);
  return {
    id: d.id,
    kind: "st",
    order_number: d.order_number,
    cliente: [
      d.cliente,
      ruta
    ].filter(Boolean).join(" · "),
    desde: d.desde || "",
    hacia: d.hacia || "",
    entregado_at: d.entregado_at || null,
    entregado_por: d.entregado_por_nom || d.entregado_por || null,
    receptor: d.receptor || null
  };
}
export function mergeEntListItems(ordenes, sts) {
  const L = (ordenes || []).concat(sts || []);
  L.sort((a, b)=>{
    const ta = Date.parse(a && a.enviado_entregas_at || "") || 0;
    const tb = Date.parse(b && b.enviado_entregas_at || "") || 0;
    if (tb !== ta) return tb - ta;
    return String(b && b.order_number || "").localeCompare(String(a && a.order_number || ""));
  });
  return L;
}
export function sinPrecios(obj) {
  const bad = [];
  const walk = (x, p)=>{
    if (!x || typeof x !== "object") return;
    for (const k of Object.keys(x)){
      if (/^(precio|price|unit_price|unit_cost|costo|subtotal|total|margen|iva_valor)$/i.test(k)) bad.push(p + k);
      else walk(x[k], p + k + ".");
    }
  };
  walk(obj, "");
  return bad;
}
