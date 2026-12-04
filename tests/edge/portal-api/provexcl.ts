// r521 EFCH 2026-10-22: líneas de flete/servicio de envío OCULTAS al proveedor (Productos, top, líneas de OC, descargas, totales de productos).
// Lista configurable: secreto/env PROV_EXCL_SKUS="SKU1,SKU2" (reemplaza la lista por defecto).
export const PROV_EXCL_DEF = [
  "MCOR000358",
  "MCOR001126"
]; // Shipping & Handling · ENVIO DE MERCADERIA
export function exclSkus() {
  let e = "";
  try {
    e = String(Deno.env.get("PROV_EXCL_SKUS") || "");
  } catch (_) {}
  const L = e.split(/[,\s]+/).map((x)=>x.trim().toUpperCase()).filter(Boolean);
  return L.length ? L : PROV_EXCL_DEF;
}
let C = null, CT = 0;
export async function exclIds(sql) {
  if (C && Date.now() - CT < 300000) return C;
  const S = exclSkus();
  const R = await sql`select id::text id from app.products where upper(sku) = any(${S}::text[])`;
  C = new Set(R.map((x)=>x.id));
  CT = Date.now();
  return C;
}
// Quita, en cualquier nivel, los objetos de un arreglo que sean una línea/producto excluido (por sku, product_id o pid; «id» solo si idEsProd).
export function quitarExcl(o, ids, idEsProd = false) {
  const S = new Set(exclSkus());
  const es = (x)=>x && typeof x === "object" && !Array.isArray(x) && (S.has(String(x.sku || "").toUpperCase()) || ids.has(String(x.product_id || "")) || ids.has(String(x.pid || "")) || idEsProd && ids.has(String(x.id || "")));
  const rec = (v, d)=>{
    if (d > 8 || !v || typeof v !== "object") return v;
    if (Array.isArray(v)) {
      for(let i = v.length - 1; i >= 0; i--)if (es(v[i])) v.splice(i, 1);
      else rec(v[i], d + 1);
    } else for (const k of Object.keys(v))rec(v[k], d + 1);
    return v;
  };
  return rec(o, 0);
}
