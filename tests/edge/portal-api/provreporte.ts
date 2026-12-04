// r515c EFCH: el Dashboard del portal proveedor ES el «Reporte al día» de proveedor que ya existe (MCDash / costeo-api prov_dash + visor ?rep=),
// pero calculado en vivo y SIEMPRE para el vendor_id de la sesión (perfil.vendor_id o la vista previa firmada). El navegador nunca elige el proveedor.
// Se quita: ventas en dinero (nuestros precios de venta), nombres de clientes (se anonimizan «Cliente A…»), notas internas del proveedor.
import { provNivel, provOrg, limpiarProv } from "./proveedor.ts";
const D = /^\d{4}-\d{2}-\d{2}$/;
export async function provReporte(b, u, sql, fwd) {
  if (provNivel(u, "prov_dash") < 1) return {
    ok: false,
    error: "Esta sección está apagada para tu usuario. Pide acceso a Minecore."
  };
  const o = await provOrg(sql, u);
  if (o.error) return {
    ok: false,
    error: o.error
  };
  const q = {
    op: "prov_dash",
    vendor_id: o.vid,
    actor: "portal-proveedor",
    permisos: {
      costos: true
    }
  }; // gate de costeo-api; op fija a prov_dash y vendor fijado por el servidor
  for (const k of [
    "desde",
    "hasta",
    "prev_desde",
    "prev_hasta"
  ])if (D.test(String(b[k] || ""))) q[k] = String(b[k]);
  if (!q.desde || !q.hasta) return {
    ok: false,
    error: "Falta el período"
  };
  const d = await fwd("costeo-api", q);
  if (!d || !d.ok) return {
    ok: false,
    error: d && d.error || "No se pudo calcular el reporte"
  };
  // clientes → «Cliente A, B…» por participación en unidades (estable dentro del reporte)
  const V = d.ventas || null, CL = {};
  if (V) {
    for (const x of V.vdet || [])CL[x.c || ""] = (CL[x.c || ""] || 0) + (+x.q || 0);
    const K = Object.keys(CL).filter(Boolean).sort((a, c)=>CL[c] - CL[a]), AL = {};
    K.forEach((k, i)=>{
      AL[k] = /^minecore/i.test(k) ? k : "Cliente " + (i < 26 ? String.fromCharCode(65 + i) : String(i + 1));
    });
    V.vdet = (V.vdet || []).map((x)=>({
        s: x.s,
        n: "",
        c: AL[x.c] || "Cliente",
        f: x.f,
        q: x.q
      }));
    for (const k of [
      "todos",
      "top_q",
      "subiendo",
      "bajando",
      "rotacion"
    ])if (Array.isArray(V[k])) V[k] = V[k].map((z)=>{
      const y = {
        ...z
      };
      delete y.m;
      return y;
    });
    if (Array.isArray(V.por_anio)) V.por_anio = V.por_anio.map((a)=>({
        anio: a.anio,
        q: a.q
      }));
    if (V.clientes) V.clientes = {
      n: V.clientes.n,
      top: (V.clientes.top || []).map((c, i)=>({
          cliente: "Cliente " + String.fromCharCode(65 + i),
          part: c.part
        })),
      top3_part: V.clientes.top3_part
    };
    var nombres = K.filter((k)=>!/^minecore/i.test(k));
  }
  if (d.entidad) d.entidad = {
    id: o.vid,
    name: o.nombre
  };
  // carta / perspectivas: las del último reporte de proveedor emitido por Minecore para ESTE proveedor (sin líneas que nombren clientes)
  let ia = {
    carta: "",
    perspectivas: ""
  };
  const [L] = await sql`select data->'ia' ia, created_at::text creado from app.reporte_links where kind='prov' and ref_id=${o.vid} and data ? 'ia' order by created_at desc limit 1`;
  if (L && L.ia) {
    const N = (nombres || []).map((x)=>String(x).toLowerCase().replace(/[,.]?\s*(s\.?a\.?s?\.?|c[ií]a\.?\s*ltda\.?|ltda\.?)\s*$/i, "").trim()).filter((x)=>x.length > 3);
    const ok = (t)=>String(t || "").split(/\n+/).filter((ln)=>!N.some((n)=>ln.toLowerCase().includes(n))).join("\n");
    ia = {
      carta: ok(L.ia.carta),
      perspectivas: ok(L.ia.perspectivas),
      emitido: String(L.creado).slice(0, 10)
    };
  }
  delete d.vc_map_cli;
  return limpiarProv({
    ok: true,
    proveedor: o.nombre,
    vendor_id: o.vid,
    d,
    ia
  });
}
