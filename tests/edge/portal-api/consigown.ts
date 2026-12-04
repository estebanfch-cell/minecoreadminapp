// r508 EFCH: consig_ext — un cliente solo pide extensión sobre lotes de SU organización (según consig_data de su empresa).
export async function loteDeOrg(fwd, emp, key, actor) {
  const k = String(key || "").trim();
  if (!k || !emp) return false;
  const d = await fwd("ventas-api", {
    op: "consig_data",
    admin: false,
    empresa: emp,
    actor
  });
  if (!d || !d.ok) return false;
  const keys = new Set();
  const walk = (x)=>{
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) {
      x.forEach(walk);
      return;
    }
    if (typeof x.key === "string") keys.add(x.key);
    for (const v of Object.values(x))if (v && typeof v === "object") walk(v);
  };
  walk(d.consignacion);
  walk(d.alquiler);
  return keys.has(k);
}
