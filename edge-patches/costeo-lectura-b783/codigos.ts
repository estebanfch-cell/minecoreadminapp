// t2106u: módulo ÚNICO de normalización/cruce de códigos de proveedor.
// 120, sufijo de letras, Q=O, marcas bidi, espacios/guiones/puntos.
// costeo-api, ventas-api y SQL (app.cod_keys) deben coincidir. No reimplementar.
const BIDI = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
/** Quita marcas invisibles y recorta. */ export function codClean(s) {
  return String(s ?? "").replace(BIDI, "").trim().toUpperCase();
}
/** Todas las variantes con las que un código debe cruzar. */ export function codKeys(s) {
  const n = codClean(s).replace(/[^A-Z0-9]/g, "");
  if (!n) return [];
  const S = new Set([
    n
  ]);
  const add = (x)=>{
    if (x.length >= 4) S.add(x);
  };
  const qo = n.replace(/([BNHP])Q(?=[0-9]|$)/g, "$1O");
  if (qo) S.add(qo); /* HQ=HO, HQ3=HO3, NQ=NO: la serie puede tener menos de 4 caracteres */ 
  for (const x of [
    ...S
  ]){
    add(x.replace(/[A-Z]+$/, ""));
  }
  for (const x of [
    ...S
  ]){
    if (/^120\d{11}$/.test(x)) add(x.slice(3));
    else if (/^\d{11}$/.test(x) && !x.startsWith("581")) add("120" + x);
  }
  return [
    ...S
  ];
}
export function codMatch(a, b) {
  const A = codKeys(a);
  if (!A.length) return false;
  const B = new Set(codKeys(b));
  return A.some((x)=>B.has(x));
}
/** Indexa un código y sus variantes; no pisa un product_id ya cargado. */ export function codIndex(map, code, productId) {
  if (!productId || code == null || code === "") return;
  const exact = codClean(code);
  if (exact && !map.has(exact)) map.set(exact, productId);
  for (const k of codKeys(code))if (!map.has(k)) map.set(k, productId);
}
/** Busca el product_id de un código impreso en los mapas ya indexados. */ export function codProducto(codigo, exact, alias, poCod) {
  const lookup = (k)=>exact.get(k) ?? alias.get(k) ?? poCod.get(k) ?? null;
  const c = codClean(codigo);
  if (c) {
    const hit = lookup(c);
    if (hit) return hit;
  }
  for (const k of codKeys(codigo)){
    const hit = lookup(k);
    if (hit) return hit;
  }
  return null;
}
/** Guarda el código de proveedor como alias del producto. No pisa un código de otro producto (el trigger lo omite). */ export async function codPersistir(sql, { productId, vendorId, codeRaw, source, sourceRef, actor }) {
  const raw = codClean(codeRaw);
  if (!productId || !raw) return {
    ok: false,
    reason: "sin_datos"
  };
  try {
    const [row] = await sql`insert into app.product_vendor_codes(product_id, vendor_id, code_raw, kind, source, source_ref, created_by)
      values (${productId}::uuid, ${vendorId || null}::uuid, ${raw}, 'alias', ${source || "confirmado"}, ${sourceRef ? String(sourceRef).slice(0, 200) : null}, ${actor || null})
      returning id`;
    return {
      ok: true,
      inserted: !!(row && row.id)
    };
  } catch (e) {
    return {
      ok: false,
      reason: String(e?.message || e)
    };
  }
}
/* alias de nombres históricos (pkpdf / ckeys) */ export const pkCod = codClean;
export const pkKeys = codKeys;
export const pkIndex = codIndex;
export const pkProducto = codProducto;
