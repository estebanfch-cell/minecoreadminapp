// r518-rep (EFCH 22-oct): informe de cliente/proveedor = el mismo «Reporte» de MCDash (visor ?rep=), con el alcance fijado SIEMPRE por el servidor.
// Genérico: kind 'cli' (todas las customer_ids de la organización) o 'prov' (vendor_id de la sesión). El servidor (costeo-api dash_rep) arma TODO el informe:
// nunca se acepta un snapshot del navegador; sin IA (perspectivas) ni carta; sin dinero; mismo saneamiento que los links (v68/v72/v74/v76).
const D10 = /^\d{4}-\d{2}-\d{2}$/;
const PER = /^(ytd|dia|sem|mes|tri|semes|anio)$/;
const TIPO = /^(completo|compras|pendientes|crecimiento)$/;
export async function repScoped(kind, scope, b, actor, fwd) {
  if (!scope || !Array.isArray(scope.ids) || !scope.ids.length) return {
    ok: false,
    error: "Sin organización vinculada"
  };
  const q = {
    op: "dash_rep",
    kind: kind === "prov" ? "prov" : "cli",
    scope: {
      ids: scope.ids.slice(0, 50).map(String),
      nombre: String(scope.nombre || "").slice(0, 160)
    },
    per: PER.test(String(b.per || "")) ? String(b.per) : "ytd",
    ref: D10.test(String(b.ref || "")) ? String(b.ref) : undefined,
    tipo: TIPO.test(String(b.tipo || "")) ? String(b.tipo) : "completo",
    link: b.link === true,
    actor: String(actor || "").slice(0, 60),
    permisos: {
      scoped: true
    }
  };
  const r = await fwd("costeo-api", q);
  if (!r || !r.ok) return {
    ok: false,
    error: r && r.error || "No se pudo calcular el informe"
  };
  const o = {
    ok: true,
    rep: r.rep
  };
  if (q.link) {
    o.slug = r.slug;
    o.url = r.slug ? "https://portal.minecore.ec/r/" + r.slug : null;
  }
  return o;
}
