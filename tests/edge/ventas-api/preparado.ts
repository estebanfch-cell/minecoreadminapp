// t2092u EFCH: «Preparado por» en packing list / Preparar / historial. Interruptor por usuario ~ov.e.preparado_por=1 (por defecto solo EFCH).
// Fuente: app.so_pick_lines.picked_by/pick_date (quien ejecutó el Preparar). Si el pick salió del Pre-preparar al recibir un costeo
// (so_prepick 'convertida' + costeo_audit 'recibir' ±3 min), se marca automático con el código del costeo. Sin precios.
export const PP_PERM = "~ov.e.preparado_por=1";
export async function ppPuede(sql, actor) {
  if (!actor) return false;
  const [u] = await sql`select modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor)}) limit 1`;
  return !!u && u.activo !== false && (u.modulos || []).includes(PP_PERM);
}
export async function preparadoPor(sql, soId) {
  const r = await sql`with k as (select k.product_id, k.quantity, k.pick_date, nullif(trim(k.picked_by),'') por from app.so_pick_lines k where k.sales_order_id=${soId}::uuid),
    a as (select k.*, (select i.codigo from app.so_prepick pp join app.costeo_imports i on i.id=pp.import_id
       where pp.sales_order_id=${soId}::uuid and pp.product_id=k.product_id and pp.estado='convertida'
         and exists(select 1 from app.costeo_audit ca where ca.import_id=pp.import_id and ca.accion='recibir' and ca.at between k.pick_date - interval '3 minutes' and k.pick_date + interval '3 minutes') limit 1) costeo from k)
    select a.por, a.costeo, max(a.pick_date) at, count(*)::int lineas, sum(a.quantity)::float unidades,
      coalesce(nullif(trim(max(u.perfil->>'nombreCompleto')),''), a.por) nombre
    from a left join app.portal_users u on lower(u.nombre)=lower(a.por) group by a.por, a.costeo order by 3`;
  return r.map((x)=>({
      por: x.por || null,
      nombre: x.nombre || null,
      at: x.at,
      lineas: x.lineas,
      unidades: x.unidades,
      auto_costeo: x.costeo || null
    }));
}
export async function ppSiPuede(sql, actor, soId) {
  try {
    return await ppPuede(sql, actor) ? await preparadoPor(sql, soId) : null;
  } catch (e) {
    console.error("t2092 pp", String(e?.message || e));
    return null;
  }
}
