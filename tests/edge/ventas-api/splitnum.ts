// b581 EFCH: numeración de partes al dividir. Sin sufijo: original→ROOT-1, partes ROOT-2…
// Con sufijo (ROOT-7-1, ROOT-4): original intacta; partes = siguiente hermano libre en el ÚLTIMO nivel (ROOT-7-2, ROOT-5).
const esc = (s)=>s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const splitBase = (orderNumber)=>{
  const n = String(orderNumber || "").trim().toUpperCase();
  const m = n.match(/^([A-Z]+-[A-Z]+-\d+)((?:-\d+)*)$/);
  if (!m) return {
    root: n,
    prefijo: n,
    sufijo: false
  };
  if (!m[2]) return {
    root: m[1],
    prefijo: m[1],
    sufijo: false
  };
  return {
    root: m[1],
    prefijo: n.replace(/-\d+$/, ""),
    sufijo: true
  };
};
// existentes: números ya usados (sales_orders + document_numbers); devuelve el siguiente libre ≥ desde
export const siguienteHermano = (prefijo, existentes, desde = 1)=>{
  const rx = new RegExp("^" + esc(prefijo) + "-(\\d+)$");
  let mx = desde - 1;
  for (const e of existentes){
    const m = String(e || "").toUpperCase().match(rx);
    if (m) mx = Math.max(mx, Number(m[1]));
  }
  return prefijo + "-" + (mx + 1);
};
