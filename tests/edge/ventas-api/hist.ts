// b589 EFCH t1602u: Historial + Acta en Preparar orden / Entregar / Recibir packing list. SOLO LECTURA. Interruptor por usuario ~hist.e.actas=1 (servidor).
export const PERM = "~hist.e.actas=1";
export function puedeHist(modulos, rol) {
  if (rol === "cliente" || rol === "proveedor") return false;
  const m = Array.isArray(modulos) ? modulos : String(modulos || "").split(",");
  return m.map((x)=>String(x).trim()).includes(PERM);
}
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const IMG = (col)=>`(select i.storage_path from app.product_images i where i.product_id=${col} order by i.is_default desc nulls last, i.id limit 1)`;
export async function historial(op, b, sql, actor, signPaths) {
  if (op !== "historial_list" && op !== "acta_datos") return null;
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${actor}) limit 1`;
  if (!u || u.activo === false || !puedeHist(u.modulos, u.rol)) throw new Error("«Historial y actas» está apagado para tu usuario. El interruptor está en Usuarios.");
  const modulo = String(b.modulo || b.tipo || "");
  const lim = Math.min(Math.max(+b.limit || 50, 1), 200), off = Math.max(+b.offset || 0, 0), q = String(b.q || "").trim();
  const desde = b.desde ? String(b.desde).slice(0, 10) : null, hasta = b.hasta ? String(b.hasta).slice(0, 10) : null;
  if (op === "historial_list") {
    if (modulo === "preparar") {
      const R = await sql`select s.id, s.order_number numero, c.name cliente, max(l.pick_date) fecha, min(l.pick_date) desde,
          string_agg(distinct nullif(l.picked_by,''), ', ') por, count(*)::int lineas, sum(l.quantity)::float unidades,
          (select count(*)::int from app.so_packages k where k.sales_order_id=s.id) cajas,
          (select e.estado from app.so_entregas e where e.sales_order_id=s.id order by e.entregado_at desc nulls last limit 1) entrega
        from app.so_pick_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id
        where l.quantity<>0 and not coalesce(s.is_cancelled,false) and coalesce(c.name,'') not ilike '%rumi%'
          and (${q} = '' or s.order_number ilike ${"%" + q + "%"} or c.name ilike ${"%" + q + "%"})
          and (${desde}::date is null or l.pick_date >= ${desde}::date) and (${hasta}::date is null or l.pick_date < ${hasta}::date + 1)
        group by s.id, s.order_number, c.name order by max(l.pick_date) desc nulls last, s.order_number desc limit ${lim} offset ${off}`;
      return {
        modulo,
        filas: R.map((x)=>({
            ...x,
            tipo: "preparar",
            estado: x.entrega === "entregado" ? "Entregada" : "Preparada",
            acta: true
          })),
        limit: lim,
        offset: off
      };
    }
    if (modulo === "entregar") {
      const R = await sql`select e.id, s.id so_id, s.order_number numero, c.name cliente, e.entregado_at fecha, e.receptor, e.entregado_por por, e.estado, e.pdf_att is not null tiene_pdf
        from app.so_entregas e join app.sales_orders s on s.id=e.sales_order_id left join app.customers c on c.id=s.customer_id
        where e.estado='entregado' and coalesce(c.name,'') not ilike '%rumi%'
          and (${q} = '' or s.order_number ilike ${"%" + q + "%"} or c.name ilike ${"%" + q + "%"} or e.receptor ilike ${"%" + q + "%"})
          and (${desde}::date is null or e.entregado_at >= ${desde}::date) and (${hasta}::date is null or e.entregado_at < ${hasta}::date + 1)
        order by e.entregado_at desc limit ${lim} offset ${off}`;
      return {
        modulo,
        filas: R.map((x)=>({
            ...x,
            tipo: "entregar",
            estado: "Entregada",
            acta: x.tiene_pdf
          })),
        limit: lim,
        offset: off
      };
    }
    if (modulo === "packing") {
      const R = await sql`select d.id, d.numero, d.proveedor, i.codigo costeo, i.estado costeo_estado, jsonb_array_length(coalesce(d.lineas,'[]'))::int lineas, d.created_at,
          (select count(*)::int from app.packing_doc_conteo c where c.doc_id=d.id and c.qty_contada is not null) contadas,
          a.id acta_id, a.version acta_version, a.contado_por, a.contado_at, a.firmado_nombre, a.firmado_at, a.aprob_firma_nombre, a.aprob_firma_at, a.aprobado_por, a.aprobado_at, a.diferencias
        from app.costeo_docs d join app.costeo_imports i on i.id=d.import_id
        left join lateral (select * from app.recepcion_actas z where z.doc_id=d.id and z.storage_path is not null order by z.version desc limit 1) a on true
        where d.tipo='packing' and not coalesce(i.prueba,false) and i.estado<>'anulado'
          and (${q} = '' or d.numero ilike ${"%" + q + "%"} or i.codigo ilike ${"%" + q + "%"} or d.proveedor ilike ${"%" + q + "%"})
        order by coalesce(a.contado_at, d.created_at) desc, d.numero desc limit ${lim} offset ${off}`;
      return {
        modulo,
        filas: R.map((x)=>({
            ...x,
            tipo: "packing",
            fecha: x.contado_at || x.created_at,
            por: x.firmado_nombre || x.contado_por || null,
            estado: [
              "recibido",
              "cerrado"
            ].includes(x.costeo_estado) ? "Recibido" : x.acta_id ? "Conteo enviado" : x.contadas ? "Conteo en avance" : "Sin contar",
            acta: true,
            acta_firmada: !!x.firmado_at
          })),
        limit: lim,
        offset: off
      };
    }
    throw new Error("Historial: módulo inválido (preparar | entregar | packing)");
  }
  // acta_datos
  const id = U(b.id);
  if (!id) throw new Error("Falta id");
  if (modulo === "preparar") {
    const [s] = await sql`select s.id, s.order_number numero, s.order_date fecha, s.po_number po, s.contact_name contacto, s.factura_sri factura, c.name cliente, c.ruc, lo.name bodega
      from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.locations lo on lo.id=s.location_id where s.id=${id}::uuid`;
    if (!s) throw new Error("Orden no existe");
    const L = await sql.unsafe(`select l.line_num, p.sku, p.name nombre, nullif(l.description, p.sku) codigo, cat.name categoria, l.quantity::float cantidad, l.uom, l.serials, lo.name bodega, l.sublocation, l.pick_date fecha, l.picked_by por, ${IMG("l.product_id")} img_path
      from app.so_pick_lines l left join app.products p on p.id=l.product_id left join app.categories cat on cat.id=p.category_id left join app.locations lo on lo.id=l.location_id
      where l.sales_order_id=$1 and l.quantity<>0 order by l.pick_date, l.line_num`, [
      id
    ]);
    const sg = await signPaths(L.map((x)=>x.img_path));
    const cajas = await sql`select k.package_no, k.container, k.weight_kg::float peso, coalesce((select json_agg(json_build_object('sku',p.sku,'nombre',p.name,'cantidad',t.quantity::float) order by p.sku) from app.so_package_lines t left join app.products p on p.id=t.product_id where t.package_id=k.id),'[]') lineas from app.so_packages k where k.sales_order_id=${id}::uuid order by k.package_no`;
    return {
      modulo,
      orden: s,
      lineas: L.map((x)=>({
          ...x,
          img: sg[x.img_path] || ""
        })),
      cajas,
      faltan: {
        sin_usuario: L.filter((x)=>!x.por).length,
        sin_sububicacion: L.filter((x)=>!x.sublocation).length
      }
    };
  }
  if (modulo === "entregar") {
    const [e] = await sql`select e.id, s.order_number numero, c.name cliente, e.receptor, e.cedula, e.entregado_por por, e.entregado_at fecha, a.storage_path, a.nombre
      from app.so_entregas e join app.sales_orders s on s.id=e.sales_order_id left join app.customers c on c.id=s.customer_id left join app.doc_attachments a on a.id=e.pdf_att where e.id=${id}::uuid and e.estado='entregado'`;
    if (!e) throw new Error("Entrega no existe");
    const sg = e.storage_path ? await signPaths([
      e.storage_path
    ], 3600) : {};
    return {
      modulo,
      entrega: {
        ...e,
        storage_path: undefined
      },
      pdf_url: e.storage_path ? sg[e.storage_path] || null : null,
      pdf_nombre: e.nombre || "Recibido " + e.numero + ".pdf"
    };
  }
  if (modulo === "packing") {
    const [d] = await sql`select d.id, d.numero, d.proveedor, i.codigo costeo from app.costeo_docs d join app.costeo_imports i on i.id=d.import_id where d.id=${id}::uuid and d.tipo='packing'`;
    if (!d) throw new Error("Packing no existe");
    const [a] = await sql`select id, version, storage_path, contado_por, contado_at, firmado_nombre, firmado_at, aprob_firma_nombre, aprob_firma_at, aprobado_por, aprobado_at from app.recepcion_actas where doc_id=${id}::uuid and storage_path is not null order by version desc limit 1`;
    const sg = a ? await signPaths([
      a.storage_path
    ], 3600) : {};
    return {
      modulo,
      packing: d,
      acta: a ? {
        ...a,
        storage_path: undefined,
        pdf_url: sg[a.storage_path] || null,
        pdf_nombre: "Acta " + d.numero + " v" + a.version + ".pdf"
      } : null,
      detalle: "Para líneas, OC, factura y sububicación usar packing_get {doc_id} (action packing)."
    };
  }
  throw new Error("Acta: módulo inválido");
}
