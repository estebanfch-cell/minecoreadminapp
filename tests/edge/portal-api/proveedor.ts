import { mcRound } from './round.ts';
import { exclIds, quitarExcl } from "./provexcl.ts"; // r521
// r509 EFCH: PORTAL PROVEEDOR — solo lectura, solo datos de SU proveedor (perfil.vendor_id).
// Ve sus precios de compra, líneas/totales de sus OC, lo que Minecore le debe y sus pagos.
// NUNCA: precios de venta, clientes, márgenes, costeo/landed (non_vendor_costs), otros proveedores, notas internas.
export const PROV_MODS = {
  prov_oc: "Órdenes de compra",
  prov_prod: "Productos",
  prov_rec: "Recepciones",
  prov_pag: "Pagos y saldo",
  prov_dash: "Dashboard proveedor",
  prov_desp: "Despieces"
};
export const PROV_DEF = {
  prov_oc: 1,
  prov_prod: 1,
  prov_rec: 1,
  prov_pag: 0,
  prov_dash: 0,
  prov_desp: 0
};
export const PROV_OPS = {
  oc_list: "prov_oc",
  oc_get: "prov_oc",
  oc_pdf: "prov_oc",
  pendientes: "prov_oc",
  prod_list: "prov_prod",
  prod_get: "prov_prod",
  rec_list: "prov_rec",
  pend_list: "prov_rec",
  por_facturar: "prov_pag",
  pag: "prov_pag",
  dash: "prov_dash",
  desp_list: "prov_desp"
};
// Nunca sale nada de esto, aunque una consulta futura lo traiga:
const PROHIBIDO = /^(sale_price|precio_venta|precios?_venta|price_list|pricing.*|customer.*|cliente.*|cust_.*|margen.*|margin.*|utilidad.*|profit.*|markup.*|landed.*|non_vendor_costs|costeo.*|cost_provisional|cost_prov.*|unit_cost|avg_cost|cogs|sales_order.*|so_.*|asignado_a|created_by|campos|order_remarks|receive_remarks|sync_.*|outbox|inflow_.*)$/i;
export function limpiarProv(x) {
  if (Array.isArray(x)) {
    x.forEach(limpiarProv);
    return x;
  }
  if (x && typeof x === "object") for (const k of Object.keys(x)){
    if (PROHIBIDO.test(k)) delete x[k];
    else limpiarProv(x[k]);
  }
  return x;
}
export function provNivel(u, k) {
  const m = (u.m || []).map(String).find((t)=>t.startsWith("@" + k + "="));
  return m ? Math.min(1, +m.split("=")[1] || 0) : 0; // explícito; sin token = Nada (los valores por defecto los pone el editor al crear)
}
export function provLimpiarMods(mods) {
  const L = (Array.isArray(mods) ? mods : String(mods || "").split(",")).map((s)=>String(s).trim());
  return Object.keys(PROV_MODS).map((k)=>{
    const t = L.find((x)=>x.startsWith("@" + k + "="));
    return "@" + k + "=" + (t ? +t.split("=")[1] ? 1 : 0 : PROV_DEF[k]);
  });
}
export async function provOrg(sql, u) {
  if (u.pvw) {
    const [v] = /^[0-9a-f-]{36}$/i.test(String(u.pvw.vid || "")) ? await sql`select id::text id, inflow_id::text inflow_id, name from app.vendors where id=${u.pvw.vid}::uuid` : [];
    return v ? {
      vid: v.id,
      vinflow: v.inflow_id,
      nombre: v.name
    } : {
      error: "La invitación no está vinculada a un proveedor."
    };
  }
  const [me] = await sql`select perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo and rol='proveedor'`;
  const vid = String(me?.perfil?.vendor_id || "").trim();
  if (!me || !/^[0-9a-f-]{36}$/i.test(vid)) return {
    error: "Tu cuenta aún no está vinculada a un proveedor."
  };
  if (!me.perfil?.aprobado) return {
    error: "Tu acceso está pendiente de aprobación por Minecore."
  };
  const [v] = await sql`select id::text id, inflow_id::text inflow_id, name from app.vendors where id=${vid}::uuid`;
  if (!v) return {
    error: "Tu proveedor no está en la base de Minecore."
  };
  return {
    vid: v.id,
    vinflow: v.inflow_id,
    nombre: v.name
  };
}
const r2 = (x)=>mcRound((+x || 0) * 100) / 100;
// r515b: fotos de producto (mismo bucket que inventario admin), URL firmada temporal
async function fotos(sql, pids) {
  const ids = [
    ...new Set((pids || []).filter((x)=>/^[0-9a-f-]{36}$/i.test(String(x || ""))))
  ];
  if (!ids.length) return {};
  const R = await sql`select distinct on (product_id) product_id::text id, storage_path img_storage from app.product_images where product_id = any(${ids}::uuid[]) and storage_path is not null order by product_id, is_default desc nulls last, sort nulls last, created_at`;
  const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), out = {};
  if (!R.length || !SB || !SK) return out;
  try {
    const r = await fetch(`${SB}/storage/v1/object/sign/inflow`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + SK,
        apikey: SK,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        expiresIn: 43200,
        paths: [
          ...new Set(R.map((x)=>x.img_storage))
        ]
      })
    });
    const j = await r.json().catch(()=>[]), P = {};
    if (Array.isArray(j)) {
      for (const x of j)if (x.signedURL && x.path) P[x.path] = SB + "/storage/v1" + x.signedURL;
    }
    for (const x of R)if (P[x.img_storage]) out[x.id] = P[x.img_storage];
  } catch (_e) {}
  return out;
}
// r515b URGENTE (misma regla del informe admin de pendientes): demanda en OV abiertas mayor al stock, + SKUs/regla de nombre marcados por EFCH
const URG_SKUS = [
  "MCOR000842",
  "MCOR000874"
], URG_RX = /zapata.*\b(hwt|htw)\b|\b(hwt|htw)\b.*zapata/i;
async function urgentes(sql, pids) {
  const ids = [
    ...new Set((pids || []).filter(Boolean))
  ];
  if (!ids.length) return new Set();
  const R = await sql`with d as (select l.product_id, sum(greatest(l.quantity - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=l.sales_order_id and k.product_id=l.product_id),0),0)) q
      from app.sales_order_lines l join app.sales_orders so on so.id=l.sales_order_id
      where l.product_id = any(${ids}::uuid[]) and not coalesce(so.is_quote,false) and not coalesce(so.is_cancelled,false) and not coalesce(l.is_discarded,false) and coalesce(so.inventory_status,'') <> 'fulfilled' group by 1)
    select d.product_id::text pid from d where d.q > coalesce((select sum(s.quantity) from app.stock_levels s where s.product_id=d.product_id),0) + 1e-9`;
  return new Set(R.map((x)=>x.pid));
}
const esUrg = (S, l)=>S.has(String(l.pid || "")) || URG_SKUS.includes(String(l.sku || "")) || URG_RX.test(String(l.nombre || ""));
const d10 = (x)=>x ? String(x).slice(0, 10) : "";
export async function proveedorApi(b, u, sql) {
  const op = String(b.op || "");
  if (op === "whoami") {
    const o = await provOrg(sql, u);
    if (o.error) return {
      ok: false,
      error: o.error
    };
    return {
      ok: true,
      proveedor: o.nombre,
      modulos: Object.fromEntries(Object.keys(PROV_MODS).map((k)=>[
          k,
          provNivel(u, k)
        ]))
    };
  }
  const need = PROV_OPS[op];
  if (!need) return {
    ok: false,
    error: "Solo lectura: acción no disponible en el portal de proveedores.",
    status: 403
  };
  if (provNivel(u, need) < 1) return {
    ok: false,
    error: "Esta sección está apagada para tu usuario. Pide acceso a Minecore.",
    status: 403
  };
  const o = await provOrg(sql, u);
  if (o.error) return {
    ok: false,
    error: o.error
  };
  const XS = await exclIds(sql), XI = [
    ...XS
  ]; // r521 flete/envío fuera del portal proveedor
  const sinX = (A)=>(A || []).filter((x)=>!XS.has(String(x.pid || "")));
  let r;
  if (op === "oc_list") {
    const L = await sql`select p.id::text id, p.order_number numero, p.vendor_order_number ref_proveedor, p.order_date::text fecha, p.due_date::text vence, p.request_ship_date::text requerida,
        p.subtotal::float subtotal, p.tax1::float iva, p.freight::float flete, p.total::float total, p.amount_paid::float pagado, p.balance::float saldo, p.inventory_status estado_recepcion, p.payment_status estado_pago, p.factura_proveedor factura, p.is_completed completada,
        (select coalesce(sum(l.quantity),0)::float from app.po_lines l where l.purchase_order_id=p.id and not (coalesce(l.product_id::text,'') = any(${XI}::text[]))) uq
      from app.purchase_orders p where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) order by p.order_date desc nulls last limit 1000`;
    const F = L.length ? await sql`select i.purchase_order_id::text oid, i.numero, i.fecha::text fecha, i.monto::float monto from app.po_invoices i join app.purchase_orders p on p.id=i.purchase_order_id where p.vendor_id=${o.vid}::uuid and coalesce(i.numero,'')<>'' order by i.purchase_order_id, i.slot` : [];
    const FB = {};
    for (const f of F)(FB[f.oid] = FB[f.oid] || []).push({
      numero: f.numero,
      fecha: d10(f.fecha),
      monto: f.monto
    });
    r = {
      ok: true,
      ordenes: L.map((x)=>({
          ...x,
          facturas: FB[x.id] || (x.factura ? String(x.factura).split(/[,;/]+/).map((n)=>n.trim()).filter(Boolean).map((n)=>({
              numero: n
            })) : []),
          fecha: d10(x.fecha),
          vence: d10(x.vence),
          requerida: d10(x.requerida)
        }))
    };
  } else if (op === "oc_get" || op === "oc_pdf") {
    const id = String(b.id || ""), num = String(b.numero || "");
    const [p] = await sql`select p.id::text id, p.order_number numero, p.vendor_order_number ref_proveedor, p.order_date::text fecha, p.due_date::text vence, p.request_ship_date::text requerida, p.carrier transportista,
        p.subtotal::float subtotal, p.tax1::float iva, p.freight::float flete, p.total::float total, p.amount_paid::float pagado, p.balance::float saldo, p.inventory_status estado_recepcion, p.payment_status estado_pago, p.factura_proveedor factura,
        coalesce(loc.name,'') bodega
      from app.purchase_orders p left join app.locations loc on loc.id=p.location_id
      where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) and (p.id::text=${id} or upper(p.order_number)=upper(${num})) limit 1`;
    if (!p) return {
      ok: false,
      error: "Orden de compra no encontrada"
    };
    const lineas = await sql`select l.line_num n, pr.id::text pid, pr.sku, pr.name nombre, coalesce(nullif(l.vendor_item_code,''), '') sku_proveedor, l.description descripcion, l.quantity::float cantidad, l.unit_price::float precio, l.discount_pct::float descuento_pct, l.subtotal::float subtotal_linea,
        (select coalesce(sum(rl.quantity),0)::float from app.po_receive_lines rl where rl.purchase_order_id=l.purchase_order_id and rl.product_id=l.product_id) recibido
      from app.po_lines l left join app.products pr on pr.id=l.product_id where l.purchase_order_id=${p.id}::uuid order by l.line_num`.then(sinX);
    const recepciones = await sql`select rl.receive_date::text fecha, pr.sku, pr.name nombre, rl.quantity::float cantidad from app.po_receive_lines rl left join app.products pr on pr.id=rl.product_id where rl.purchase_order_id=${p.id}::uuid and not (coalesce(rl.product_id::text,'') = any(${XI}::text[])) order by rl.receive_date`;
    const pagos = provNivel(u, "prov_pag") >= 1 ? await sql`select date_paid::text fecha, amount::float monto, payment_method metodo, reference_number referencia from app.po_payments where purchase_order_id=${p.id}::uuid order by date_paid` : [];
    const facturas = (await sql`select numero, fecha::text fecha, monto::float monto from app.po_invoices where purchase_order_id=${p.id}::uuid and coalesce(numero,'')<>'' order by slot`).map((f)=>({
        ...f,
        fecha: d10(f.fecha)
      }));
    const [vi] = await sql`select name, ruc, to_jsonb(v)->>'contact_name' contacto, to_jsonb(v)->>'email' email, to_jsonb(v)->>'phone' telefono, to_jsonb(v)->>'payment_method' pago from app.vendors v where v.id=${o.vid}::uuid`;
    const FT = await fotos(sql, lineas.map((l)=>l.pid));
    for (const l of lineas){
      l.img = FT[l.pid] || "";
      l.pendiente = Math.max(0, r2((+l.cantidad || 0) - (+l.recibido || 0)));
    }
    r = {
      ok: true,
      orden: {
        ...p,
        fecha: d10(p.fecha),
        vence: d10(p.vence),
        requerida: d10(p.requerida)
      },
      lineas,
      recepciones: recepciones.map((x)=>({
          ...x,
          fecha: d10(x.fecha)
        })),
      pagos: pagos.map((x)=>({
          ...x,
          fecha: d10(x.fecha)
        })),
      facturas,
      proveedor: o.nombre,
      proveedor_info: vi || {
        name: o.nombre
      }
    };
  } else if (op === "prod_list") {
    // Sus productos: los que Minecore le compra (ficha de proveedor en inFlow) o que aparecen en sus OC. Precio = SU precio de compra. Stock = total disponible (sin bodegas).
    const L = await sql`with mine as (
        select pv.product_id, nullif(pv.vendor_item_code,'') code, pv.cost::float precio_compra, pv.lead_time_days from app.product_vendors pv where pv.vendor_inflow_id=${o.vinflow}::uuid
        union all select l.product_id, nullif(l.vendor_item_code,''), null, null from app.po_lines l join app.purchase_orders p on p.id=l.purchase_order_id where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false)),
      ult as (select distinct on (l.product_id) l.product_id, l.unit_price::float precio, p.order_date::text fecha, p.order_number numero from app.po_lines l join app.purchase_orders p on p.id=l.purchase_order_id
        where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) order by l.product_id, p.order_date desc)
      select pr.id::text pid, pr.sku, pr.name nombre, coalesce(max(m.code),'') sku_proveedor, max(m.precio_compra) precio_compra, max(m.lead_time_days) dias_entrega,
        max(u.precio) ultimo_precio_oc, max(u.fecha) ultima_oc_fecha, max(u.numero) ultima_oc,
        (select coalesce(sum(s.quantity),0)::float from app.stock_levels s where s.product_id=pr.id) stock
      from mine m join app.products pr on pr.id=m.product_id left join ult u on u.product_id=pr.id
      where coalesce(pr.is_active,true) group by pr.id, pr.sku, pr.name order by pr.name limit 3000`;
    const FT = b.fotos === false ? {} : await fotos(sql, L.map((x)=>x.pid));
    r = {
      ok: true,
      productos: L.map((x)=>({
          ...x,
          img: FT[x.pid] || "",
          ultima_oc_fecha: d10(x.ultima_oc_fecha)
        }))
    };
  } else if (op === "prod_get") {
    // r515b: ficha + historial de SUS compras de ese producto (solo nuestro costo de compra a ellos)
    const pid = String(b.pid || "");
    if (!/^[0-9a-f-]{36}$/i.test(pid)) return {
      ok: false,
      error: "Producto no válido"
    };
    const H = await sql`select p.id::text oid, p.order_number numero, p.order_date::text fecha, p.inventory_status estado, l.quantity::float cantidad, l.unit_price::float precio, l.discount_pct::float descuento_pct, l.subtotal::float subtotal,
        (select coalesce(sum(rl.quantity),0)::float from app.po_receive_lines rl where rl.purchase_order_id=p.id and rl.product_id=l.product_id) recibido, coalesce(nullif(l.vendor_item_code,''),'') sku_proveedor
      from app.po_lines l join app.purchase_orders p on p.id=l.purchase_order_id where l.product_id=${pid}::uuid and p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) order by p.order_date desc`;
    if (!H.length) {
      const [pv] = await sql`select 1 from app.product_vendors where product_id=${pid}::uuid and vendor_inflow_id=${o.vinflow}::uuid limit 1`;
      if (!pv) return {
        ok: false,
        error: "Producto no encontrado"
      };
    }
    const [pr] = await sql`select pr.id::text pid, pr.sku, pr.name nombre, pr.description descripcion, pr.uom unidad, c.name categoria, (select coalesce(sum(s.quantity),0)::float from app.stock_levels s where s.product_id=pr.id) stock
      from app.products pr left join app.categories c on c.id=pr.category_id where pr.id=${pid}::uuid`;
    const FT = await fotos(sql, [
      pid
    ]);
    const rec = await sql`select rl.receive_date::text fecha, p.order_number numero, rl.quantity::float cantidad from app.po_receive_lines rl join app.purchase_orders p on p.id=rl.purchase_order_id where rl.product_id=${pid}::uuid and p.vendor_id=${o.vid}::uuid and not p.is_quote order by rl.receive_date desc limit 500`;
    r = {
      ok: true,
      producto: {
        ...pr,
        img: FT[pid] || ""
      },
      compras: H.map((x)=>({
          ...x,
          fecha: d10(x.fecha),
          pendiente: Math.max(0, r2(x.cantidad - x.recibido))
        })),
      recepciones: rec.map((x)=>({
          ...x,
          fecha: d10(x.fecha)
        })),
      resumen: {
        ordenes: new Set(H.map((x)=>x.oid)).size,
        unidades: r2(H.reduce((t, x)=>t + x.cantidad, 0)),
        comprado: r2(H.reduce((t, x)=>t + (+x.subtotal || 0), 0)),
        ultimo_precio: H[0]?.precio ?? null
      }
    };
  } else if (op === "pendientes" || op === "pend_list") {
    // r515: pendientes por entregar a Minecore de SUS OC abiertas (sin demanda/stock de Minecore ni datos de otros)
    const L = await sql`select p.order_number num, p.order_date::text fecha, pr.id::text pid, pr.sku, coalesce(pr.name, l.description) nombre, coalesce(nullif(l.vendor_item_code,''),'') sku_proveedor, l.quantity::float pedido,
        (select coalesce(sum(rl.quantity),0)::float from app.po_receive_lines rl where rl.purchase_order_id=p.id and rl.product_id=l.product_id) recibido, (l.subtotal/nullif(l.quantity,0))::float precio
      from app.purchase_orders p join app.po_lines l on l.purchase_order_id=p.id left join app.products pr on pr.id=l.product_id
      where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) and not coalesce(p.is_completed,false) and p.estado in ('abierta','parcial') and l.product_id is not null and coalesce(pr.item_type,'')<>'service'
      order by p.order_date, p.order_number, l.line_num`;
    const LL = L.map((x)=>{
      const pend = Math.max(0, r2(x.pedido - x.recibido));
      return {
        ...x,
        fecha: d10(x.fecha),
        socio: o.nombre,
        pendiente: pend,
        valor: r2(pend * (+x.precio || 0))
      };
    }).filter((x)=>x.pendiente > 0);
    const US = await urgentes(sql, LL.map((x)=>x.pid)), FT = b.fotos ? await fotos(sql, LL.map((x)=>x.pid)) : {};
    for (const x of LL){
      x.urgente = esUrg(US, x);
      if (b.fotos) x.img = FT[x.pid] || "";
    }
    r = {
      ok: true,
      generado: new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " "),
      proveedor: o.nombre,
      regla_urgente: "Urgente = producto con demanda en órdenes de venta abiertas de Minecore mayor a su stock (o marcado urgente por Minecore)",
      lineas: LL.map((x)=>{
        delete x.pid_;
        return x;
      })
    };
  } else if (op === "por_facturar") {
    // b744 EFCH: «Falta de facturar» = lo que Minecore AÚN NO ha recibido de ESTE proveedor: (pedido − recibido) × costo unitario de la línea,
    // en OC abiertas o parciales (no canceladas, no cotización, no completadas), sin servicios ni flete/envío.
    const P = await sql`select p.id::text oid, p.order_number numero, p.order_date::text fecha, p.total::float total, p.inventory_status estado,
        coalesce((select sum(greatest(0, l.quantity - rq.q) * (l.subtotal/nullif(l.quantity,0)))
          from app.po_lines l join lateral (select coalesce(sum(rl.quantity),0) q from app.po_receive_lines rl where rl.purchase_order_id=p.id and rl.product_id=l.product_id) rq on true
          left join app.products pr on pr.id=l.product_id
          where l.purchase_order_id=p.id and l.product_id is not null and coalesce(pr.item_type,'')<>'service' and not (l.product_id::text = any(${XI}::text[]))),0)::float falta
      from app.purchase_orders p where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) and not coalesce(p.is_completed,false) and p.estado in ('abierta','parcial') order by p.order_date desc`;
    const L = P.map((x)=>({
        oid: x.oid,
        numero: x.numero,
        fecha: d10(x.fecha),
        estado: x.estado,
        total: x.total,
        falta: r2(x.falta),
        por_facturar_pedido: r2(x.falta)
      })).filter((x)=>x.falta > 0.05);
    const tf = r2(L.reduce((t, x)=>t + x.falta, 0));
    r = {
      ok: true,
      definicion: "Falta de facturar = productos que Minecore aún no ha recibido de este proveedor: (cantidad pedida − recibida) × costo unitario, en OC abiertas o parciales. No incluye servicios ni flete.",
      ordenes: L,
      total_falta: tf,
      total_pedido: tf
    };
  } else if (op === "desp_list") {
    // b744 EFCH: despieces del proveedor = SOLO las carpetas configuradas para ESTE proveedor (app.vendor_despiece_carpetas). Sin configuración = nada.
    // Solo raíz «despieces/» (nunca manuales/), sin piezas/códigos, sin precios.
    const C = await sql`select carpeta from app.vendor_despiece_carpetas where vendor_id=${o.vid}::uuid`;
    const carp = C.map((x)=>String(x.carpeta || "").trim()).filter((x)=>/^[A-Za-z0-9_-]+$/.test(x));
    const L = carp.length ? await sql`select distinct on (archivo) despiece, archivo from app.despieces where trim(coalesce(despiece,''))<>'' and split_part(archivo,'/',1)='despieces' and split_part(archivo,'/',2)=any(${carp}::text[]) order by archivo, orden, id` : [];
    r = {
      ok: true,
      despieces: L.filter((x)=>String(x.archivo || "").split("/").length >= 4).map((x)=>{
        const pa = String(x.archivo).split("/");
        return {
          nombre: String(x.despiece).trim(),
          archivo: x.archivo,
          proveedor: pa[1],
          categoria: pa[2]
        };
      })
    };
  } else if (op === "rec_list") {
    const L = await sql`select p.order_number numero, p.id::text oid, rl.receive_date::text fecha, pr.sku, pr.name nombre, rl.quantity::float cantidad
      from app.po_receive_lines rl join app.purchase_orders p on p.id=rl.purchase_order_id left join app.products pr on pr.id=rl.product_id
      where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) order by rl.receive_date desc limit 3000`;
    r = {
      ok: true,
      recepciones: L.map((x)=>({
          ...x,
          fecha: d10(x.fecha)
        }))
    };
  } else if (op === "pag") {
    const P = await sql`select p.id::text id, p.order_number numero, p.order_date::text fecha, p.due_date::text vence, p.factura_proveedor factura, p.total::float total, p.amount_paid::float pagado, p.balance::float saldo, p.payment_status estado
      from app.purchase_orders p where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) order by p.order_date desc`;
    const pagos = await sql`select pp.date_paid::text fecha, pp.amount::float monto, pp.payment_method metodo, pp.reference_number referencia, p.order_number numero, p.id::text oid, p.total::float oc_total
      from app.po_payments pp join app.purchase_orders p on p.id=pp.purchase_order_id where p.vendor_id=${o.vid}::uuid and not p.is_quote order by pp.date_paid desc limit 2000`;
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
    const ab = P.filter((x)=>(+x.saldo || 0) > 0.005).map((x)=>({
        ...x,
        fecha: d10(x.fecha),
        vence: d10(x.vence),
        vencida: !!x.vence && d10(x.vence) < hoy
      }));
    const FI = await sql`select i.purchase_order_id::text oid, i.numero, i.fecha::text fecha, i.monto::float monto from app.po_invoices i join app.purchase_orders p on p.id=i.purchase_order_id where p.vendor_id=${o.vid}::uuid and coalesce(i.numero,'')<>'' order by i.slot`;
    const FO = {};
    for (const f of FI)(FO[f.oid] = FO[f.oid] || []).push({
      numero: f.numero,
      fecha: d10(f.fecha),
      monto: f.monto
    });
    // Una transferencia = mismo día + misma referencia + mismo método; se reparte en varias OC (y las facturas de esas OC)
    const TR = {};
    for (const x of pagos){
      const k = d10(x.fecha) + "|" + String(x.referencia || "").trim().toUpperCase() + "|" + String(x.metodo || "");
      const T = TR[k] = TR[k] || {
        fecha: d10(x.fecha),
        referencia: x.referencia || "",
        metodo: x.metodo || "",
        monto: 0,
        ordenes: []
      };
      T.monto = r2(T.monto + (+x.monto || 0));
      const ya = T.ordenes.find((z)=>z.oid === x.oid);
      if (ya) ya.aplicado = r2(ya.aplicado + (+x.monto || 0));
      else T.ordenes.push({
        numero: x.numero,
        oid: x.oid,
        aplicado: r2(x.monto),
        oc_total: x.oc_total,
        facturas: FO[x.oid] || []
      });
    }
    const transferencias = Object.values(TR).sort((a, c)=>c.fecha.localeCompare(a.fecha)).map((t)=>({
        ...t,
        n_ordenes: t.ordenes.length,
        facturas: [
          ...new Set(t.ordenes.flatMap((x)=>x.facturas.map((f)=>f.numero)))
        ]
      }));
    r = {
      ok: true,
      transferencias,
      saldo_total: r2(ab.reduce((t, x)=>t + x.saldo, 0)),
      vencido: r2(ab.filter((x)=>x.vencida).reduce((t, x)=>t + x.saldo, 0)),
      por_pagar: ab,
      pagos: pagos.map((x)=>({
          ...x,
          fecha: d10(x.fecha)
        }))
    };
  } else if (op === "dash") {
    // Sin dinero: unidades, órdenes, productos, recepciones y tiempos.
    let desde = String(b.desde || "").slice(0, 10), hasta = String(b.hasta || "").slice(0, 10);
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta)) hasta = hoy;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) desde = hasta.slice(0, 4) + "-01-01";
    const dias = Math.round((Date.parse(hasta) - Date.parse(desde)) / 864e5) + 1;
    if (!(dias > 0) || dias > 3700) return {
      ok: false,
      error: "Rango no válido"
    };
    const pH = new Date(Date.parse(desde) - 864e5).toISOString().slice(0, 10), pD = new Date(Date.parse(desde) - dias * 864e5).toISOString().slice(0, 10);
    const ords = await sql`select p.id::text id, p.order_number numero, (p.order_date at time zone 'America/Guayaquil')::date::text fecha, p.inventory_status estado
      from app.purchase_orders p where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) and (p.order_date at time zone 'America/Guayaquil')::date between ${pD}::date and ${hasta}::date`;
    const ids = ords.map((x)=>x.id);
    const L = ids.length ? await sql`select l.purchase_order_id::text oid, pr.id::text pid, pr.sku, pr.name nombre, l.quantity::float q,
        (select coalesce(sum(rl.quantity),0)::float from app.po_receive_lines rl where rl.purchase_order_id=l.purchase_order_id and rl.product_id=l.product_id) rec
      from app.po_lines l left join app.products pr on pr.id=l.product_id where l.purchase_order_id = any(${ids}::uuid[]) and not (coalesce(l.product_id::text,'') = any(${XI}::text[]))` : [];
    const by = {};
    for (const x of ords)by[x.id] = {
      ...x,
      uq: 0,
      lineas: []
    };
    for (const l of L){
      const x = by[l.oid];
      if (!x) continue;
      x.uq = r2(x.uq + l.q);
      x.lineas.push({
        pid: l.pid,
        sku: l.sku,
        nombre: l.nombre,
        q: l.q,
        rec: l.rec
      });
    }
    const act = Object.values(by).filter((x)=>x.fecha >= desde), ant = Object.values(by).filter((x)=>x.fecha < desde);
    const kp = (A)=>({
        ordenes: A.length,
        uq: r2(A.reduce((t, x)=>t + x.uq, 0)),
        productos: new Set(A.flatMap((x)=>x.lineas.map((l)=>l.sku))).size
      });
    const gran = dias <= 62 ? "dia" : "mes", ser = {};
    for (const x of act){
      const k = gran === "dia" ? x.fecha : x.fecha.slice(0, 7);
      ser[k] = r2((ser[k] || 0) + x.uq);
    }
    const prod = {};
    for (const x of act)for (const l of x.lineas){
      const P = prod[l.sku] = prod[l.sku] || {
        pid: l.pid,
        sku: l.sku,
        nombre: l.nombre,
        q: 0,
        ords: []
      };
      P.q = r2(P.q + l.q);
      if (!P.ords.includes(x.id)) P.ords.push(x.id);
    }
    const recs = await sql`select p.order_number numero, p.id::text oid, (rl.receive_date at time zone 'America/Guayaquil')::date::text fecha, ((rl.receive_date at time zone 'America/Guayaquil')::date - (p.order_date at time zone 'America/Guayaquil')::date) dias, rl.quantity::float q
      from app.po_receive_lines rl join app.purchase_orders p on p.id=rl.purchase_order_id where p.vendor_id=${o.vid}::uuid and not p.is_quote and (rl.receive_date at time zone 'America/Guayaquil')::date between ${desde}::date and ${hasta}::date and not (coalesce(rl.product_id::text,'') = any(${XI}::text[])) order by rl.receive_date desc`;
    const pend = await sql`select p.id::text oid, p.order_number numero, (p.order_date at time zone 'America/Guayaquil')::date::text fecha, pr.id::text pid, pr.sku, pr.name nombre,
        (l.quantity - coalesce((select sum(rl.quantity) from app.po_receive_lines rl where rl.purchase_order_id=l.purchase_order_id and rl.product_id=l.product_id),0))::float q
      from app.po_lines l join app.purchase_orders p on p.id=l.purchase_order_id left join app.products pr on pr.id=l.product_id
      where p.vendor_id=${o.vid}::uuid and not p.is_quote and not coalesce(p.is_cancelled,false) and not coalesce(p.is_completed,false) and not (coalesce(l.product_id::text,'') = any(${XI}::text[]))`;
    const pe = {};
    for (const x of pend){
      if (!(x.q > 0)) continue;
      const P = pe[x.oid] = pe[x.oid] || {
        oid: x.oid,
        numero: x.numero,
        fecha: x.fecha,
        uq: 0,
        lineas: []
      };
      P.uq = r2(P.uq + x.q);
      P.lineas.push({
        pid: x.pid,
        sku: x.sku,
        nombre: x.nombre,
        q: r2(x.q)
      });
    }
    const dd = recs.map((x)=>+x.dias).filter((x)=>x >= 0);
    // r515b dinero con la regla del «Reporte al día» de proveedor (costeo-api prov_dash): total de la OC (con IVA/flete), sin cotizaciones, canceladas ni PRUEBA, por fecha de la OC;
    // período = 1-ene → hoy, comparado con las mismas fechas del año anterior.
    const OT = await sql`select (p.order_date at time zone 'America/Guayaquil')::date::text fecha, p.total::float total from app.purchase_orders p
      where p.vendor_id=${o.vid}::uuid and not coalesce(p.is_quote,false) and not coalesce(p.is_cancelled,false) and p.order_number not ilike '%PRUEBA%' and p.order_date is not null order by p.order_date`;
    const yA = hasta.slice(0, 4), yB = String(+yA - 1), mdH = hasta.slice(5), mdD = desde.slice(5);
    const enP = (f, y)=>f.slice(0, 4) === y && f.slice(5) >= (desde.slice(0, 4) === yA ? mdD : "01-01") && f.slice(5) <= mdH;
    const agg = (A)=>{
      const t = r2(A.reduce((s, x)=>s + x.total, 0));
      return {
        total: t,
        ordenes: A.length,
        ticket: A.length ? r2(t / A.length) : 0
      };
    };
    const cA = agg(OT.filter((x)=>enP(x.fecha, yA))), cB = agg(OT.filter((x)=>enP(x.fecha, yB)));
    const AN = {};
    for (const x of OT){
      const y = x.fecha.slice(0, 4);
      const a = AN[y] = AN[y] || {
        anio: +y,
        total: 0,
        ordenes: 0
      };
      a.total = r2(a.total + x.total);
      a.ordenes++;
    }
    const anios = Object.values(AN).sort((a, c)=>a.anio - c.anio).map((a, i, A)=>({
        ...a,
        ticket: a.ordenes ? r2(a.total / a.ordenes) : 0,
        crec: i && A[i - 1].total ? r2((a.total / A[i - 1].total - 1) * 100) : null
      }));
    const mes = (y)=>Array.from({
        length: 12
      }, (_, i)=>{
        const k = y + "-" + String(i + 1).padStart(2, "0");
        return r2(OT.filter((x)=>x.fecha.slice(0, 7) === k).reduce((s, x)=>s + x.total, 0));
      });
    const ym = hasta.slice(0, 7), nd = new Date(Date.UTC(+yA, +hasta.slice(5, 7), 0)).getUTCDate();
    const diario = Array.from({
      length: nd
    }, (_, i)=>{
      const k = ym + "-" + String(i + 1).padStart(2, "0");
      return {
        k,
        v: r2(OT.filter((x)=>x.fecha === k).reduce((s, x)=>s + x.total, 0))
      };
    });
    // sell-through: SOLO unidades (sin precios de venta ni clientes)
    const ST = await sql`select (so.order_date at time zone 'America/Guayaquil')::date::text fecha, l.quantity::float q from app.sales_order_lines l join app.sales_orders so on so.id=l.sales_order_id
      where l.product_id in (select distinct pl.product_id from app.po_lines pl join app.purchase_orders p on p.id=pl.purchase_order_id where p.vendor_id=${o.vid}::uuid and not p.is_quote and pl.product_id is not null and not (pl.product_id::text = any(${XI}::text[])))
        and not coalesce(so.is_quote,false) and not coalesce(so.is_cancelled,false) and so.order_number not ilike '%PRUEBA%' and not coalesce(l.is_discarded,false)
        and coalesce(so.customer_id::text,'') not in (select id::text from app.customers where name ilike 'minecore%') and so.order_date >= ${yB + "-01-01"}::date`;
    const uA = r2(ST.filter((x)=>enP(x.fecha, yA)).reduce((s, x)=>s + x.q, 0)), uB = r2(ST.filter((x)=>enP(x.fecha, yB)).reduce((s, x)=>s + x.q, 0));
    const dinero = {
      regla: "Compras = total de cada OC (incluye IVA y flete), sin cotizaciones, canceladas ni pruebas, por fecha de la OC. Período = 1 de enero a la fecha, comparado con las mismas fechas del año anterior.",
      anio: +yA,
      hasta,
      actual: cA,
      anterior: cB,
      crec: cB.total ? r2((cA.total / cB.total - 1) * 100) : null,
      anios,
      meses: {
        [yA]: mes(yA),
        [yB]: mes(yB)
      },
      mes_actual: {
        k: ym,
        total: r2(diario.reduce((s, x)=>s + x.v, 0)),
        diario
      },
      hoy: r2(OT.filter((x)=>x.fecha === hoy).reduce((s, x)=>s + x.total, 0)),
      vendido_u: {
        actual: uA,
        anterior: uB
      }
    };
    r = {
      ok: true,
      proveedor: o.nombre,
      dinero,
      desde,
      hasta,
      gran,
      kpi: {
        actual: kp(act),
        anterior: kp(ant),
        recepciones: recs.length,
        uq_recibidas: r2(recs.reduce((t, x)=>t + x.q, 0)),
        dias_entrega_prom: dd.length ? r2(dd.reduce((t, x)=>t + x, 0) / dd.length) : null,
        pendientes_ordenes: Object.keys(pe).length,
        pendientes_uq: r2(Object.values(pe).reduce((t, x)=>t + x.uq, 0))
      },
      serie: Object.keys(ser).sort().map((k)=>({
          k,
          v: ser[k]
        })),
      productos: Object.values(prod).sort((a, c)=>c.q - a.q),
      recepciones: recs,
      pendientes: Object.values(pe),
      ordenes: act.slice(0, 800)
    };
  }
  return limpiarProv(quitarExcl(r, XS));
}
