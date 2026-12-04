// r502 (EFCH 22-oct): usuarios CLIENTE ven las mismas pantallas del equipo, SOLO LECTURA y SOLO su organización.
// Lista blanca de lecturas por módulo; todo lo demás → 403. Cada lectura se limita al customer_id de su organización.
import { clienteModulo } from "./cdash.ts"; // r508
import { nivel, filtrarCampos, quitar, RX_COSTO, RX_PRECIO, RX_SALDO } from "./perm.ts";
// op → módulo fino requerido (nivel 1 = Ver). Lo que no esté aquí no existe para un cliente.
export const CLI_READ = {
  list: [
    "ventas"
  ],
  get: [
    "ventas"
  ],
  doc: [
    "ventas",
    "picking"
  ],
  picklist: [
    "ventas",
    "picking"
  ],
  boxcontent: [
    "ventas",
    "picking"
  ],
  attachmentUrl: [
    "ventas"
  ],
  ent_list: [
    "entrega"
  ],
  ent_get: [
    "entrega"
  ],
  ent_hist: [
    "entrega",
    "picking"
  ],
  cli_list: [
    "clientes"
  ],
  cli_get: [
    "clientes"
  ],
  prod_list: [
    "productos"
  ],
  prod_get: [
    "productos"
  ],
  prod_catalogos: [
    "productos"
  ],
  productos: [
    "productos",
    "ventas"
  ],
  catalogos: [
    "productos",
    "ventas"
  ],
  categorias: [
    "productos",
    "ventas"
  ]
};
// r507: proveedores, OC, movimientos, comprometido de otros, costos provisionales: nunca para clientes
const INTERNO = /^(wa_conta|wa_conta_n|proveedores|pedidos|movs|cola|sub_defaults|subs_bod|comprometidoDocs|ped_pos|ped_oc|cod_prov|vendor.*|.*_vendor_id|last_vendor_id|cost_prov.*|cost_provisional|unificados|remarks|campos|busca_int)$/i;
const OCULTAR = /^(outbox|sync_error|sync_status|audit|historial|notas_internas|asignado_a|sales_rep|pick_remarks|pack_remarks|internal_notes|ret|pagado_sin_ret)$/;
import { repScoped } from "./rep.ts"; // r518-rep
export async function orgCustomers(sql, u) {
  if (u.pvw) {
    const emp = String(u.pvw.emp || "").trim();
    const C = emp ? await sql`select id::text id from app.customers where lower(trim(name))=lower(${emp})` : [];
    return C.length ? {
      emp,
      ids: C.map((x)=>x.id)
    } : {
      error: "La invitación no está vinculada a una organización de clientes."
    };
  }
  const [me] = await sql`select perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo and rol='cliente'`;
  const emp = String(me?.perfil?.empresa || "").trim();
  if (!me || !emp) return {
    error: "Tu cuenta aún no está vinculada a una organización."
  };
  if (!me.perfil?.aprobado) return {
    error: "Tu acceso está pendiente de aprobación por Minecore."
  };
  const C = await sql`select id::text id from app.customers where lower(trim(name))=lower(${emp})`;
  if (!C.length) return {
    error: "Tu organización no está en la base de clientes."
  };
  return {
    emp,
    ids: C.map((x)=>x.id)
  };
}
async function soDe(sql, b) {
  const id = String(b.id || b.so || b.sales_order_id || "").trim();
  if (/^[0-9a-f-]{36}$/i.test(id)) {
    const [s] = await sql`select id::text id, customer_id::text customer_id from app.sales_orders where id=${id}::uuid or inflow_id=${id}::uuid limit 1`;
    return s || null;
  }
  if (b.inflow_id && /^[0-9a-f-]{36}$/i.test(String(b.inflow_id))) {
    const [s] = await sql`select id::text id, customer_id::text customer_id from app.sales_orders where inflow_id=${String(b.inflow_id)}::uuid`;
    return s || null;
  }
  const num = String(b.order_number || b.numero || b.ov || "").trim();
  if (num) {
    const [s] = await sql`select id::text id, customer_id::text customer_id from app.sales_orders where upper(trim(order_number))=upper(${num}) limit 1`;
    return s || null;
  }
  return null;
}
const NO = (e = "Solo lectura: tu usuario no puede hacer esta acción.")=>({
    ok: false,
    error: e,
    status: 403
  });
export async function ventasCliente(b, u, sql, fwd) {
  const op = String(b.op || "");
  if (op === "cli_tablero" || op === "cli_proyectos" || op === "cli_proy_crear") {
    const org0 = await orgCustomers(sql, u);
    if (org0.error) return {
      ok: false,
      error: org0.error
    };
    return await clienteModulo(op, b, u, sql, org0);
  }
  if (op === "cli_rep_link") return {
    ok: false,
    error: "Los links de reporte los genera Minecore."
  }; /* r518-prov: EFCH 17:07 sin «Generar link» para clientes */ 
  if (op === "cli_rep" || op === "cli_rep_link" || op === "cli_docs" || op === "cli_doc_url") {
    const esRep = op === "cli_rep" || op === "cli_rep_link";
    if (esRep ? nivel(u, "cdash") < 1 : !(nivel(u, "ventas") >= 1 || nivel(u, "cdash") >= 1)) return NO("Sin permiso para este módulo");
    const org = await orgCustomers(sql, u);
    if (org.error) return {
      ok: false,
      error: org.error
    };
    if (esRep) {
      const ord = await sql`select c.id::text id from app.customers c where c.id::text = any(${org.ids}::text[]) order by (select count(*) from app.sales_orders s where s.customer_id=c.id) desc, c.id`;
      return await repScoped("cli", {
        ids: ord.map((x)=>x.id),
        nombre: org.emp
      }, {
        per: b.per,
        ref: b.ref,
        tipo: b.tipo,
        link: op === "cli_rep_link"
      }, u.imp ? u.imp + " como " + u.u : u.u, fwd);
    }
    const SO = await sql`select id::text id, inflow_id::text iid, order_number numero, order_date::date::text fecha, factura_sri from app.sales_orders
      where customer_id::text = any(${org.ids}::text[]) and not coalesce(is_cancelled,false) and order_number not ilike '%PRUEBA%'`;
    const byId = {};
    for (const o of SO){
      byId[o.id] = o;
      if (o.iid) byId[o.iid] = o;
    }
    const ids = SO.map((o)=>o.id), iids = SO.map((o)=>o.iid).filter(Boolean);
    if (op === "cli_docs") {
      const F = ids.length ? await sql`select f.id::text id, f.file_name nombre, f.file_size bytes, f.source_id::text sid, coalesce(f.inflow_modified, f.copied_at)::text fecha from app.files f
        where f.source_table='sales_orders' and f.status='copiado' and f.storage_path is not null and f.source_id::text = any(${ids.concat(iids)}::text[])` : [];
      const A = ids.length ? await sql`select a.id::text id, a.nombre, a.bytes, a.mime, a.order_id::text sid, a.created_at::text fecha, app.doc_tipo(a.nombre, a.fuente) tipo from app.doc_attachments a
        where a.order_id::text = any(${ids}::text[]) and coalesce(a.fuente,'')<>'EntregaTmp'` : [];
      const tipoDe = (n)=>/^\s*fac/i.test(n) || /factura/i.test(n) ? "Factura" : /^\s*(ret|cr)/i.test(n) || /retenci/i.test(n) ? "Retención" : /gu[ií]a/i.test(n) ? "Guía" : "Otro";
      const docs = [];
      for (const x of F){
        const o = byId[x.sid];
        if (o) docs.push({
          src: "inflow",
          id: x.id,
          nombre: x.nombre,
          bytes: x.bytes,
          fecha: x.fecha,
          tipo: tipoDe(x.nombre || ""),
          so: o.id,
          numero: o.numero,
          so_fecha: o.fecha,
          factura_sri: o.factura_sri || null
        });
      }
      for (const x of A){
        const o = byId[x.sid];
        if (o) docs.push({
          src: "mc",
          id: x.id,
          nombre: x.nombre,
          bytes: x.bytes,
          mime: x.mime,
          fecha: x.fecha,
          tipo: x.tipo || tipoDe(x.nombre || ""),
          so: o.id,
          numero: o.numero,
          so_fecha: o.fecha,
          factura_sri: o.factura_sri || null
        });
      }
      docs.sort((a, c)=>String(c.so_fecha || "").localeCompare(String(a.so_fecha || "")) || String(a.numero).localeCompare(String(c.numero)) || String(a.nombre).localeCompare(String(c.nombre)));
      return {
        ok: true,
        _solo_lectura: true,
        organizacion: org.emp,
        docs
      };
    }
    // cli_doc_url: solo descarga; el archivo debe pertenecer a una OV de su organización
    const src = String(b.src || ""), fid = String(b.id || "");
    if (!/^\d{1,15}$/.test(fid)) return NO("Documento no disponible");
    if (src === "inflow") {
      const [f] = await sql`select source_id::text sid from app.files where id=${Number(fid)} and source_table='sales_orders' and status='copiado'`;
      if (!f || !byId[f.sid]) return NO("Documento no disponible");
      const r = await fwd("ventas-api", {
        op: "attachmentUrl",
        file_id: Number(fid),
        actor: u.u,
        permisos: {
          costos: false
        }
      });
      return r && r.url ? {
        ok: true,
        url: r.url,
        nombre: r.file_name
      } : {
        ok: false,
        error: r && r.error || "Documento no disponible"
      };
    }
    if (src === "mc") {
      const [a] = await sql`select order_id::text sid from app.doc_attachments where id=${Number(fid)} and coalesce(fuente,'')<>'EntregaTmp'`;
      const o = a && byId[a.sid];
      if (!o) return NO("Documento no disponible");
      const r = await fwd("ventas-api", {
        op: "get",
        id: o.id,
        actor: u.u,
        permisos: {
          costos: false
        }
      });
      const x = (r && r.adjuntos_doc || []).find((z)=>String(z.id) === fid);
      return x && x.url ? {
        ok: true,
        url: x.url,
        nombre: x.nombre
      } : {
        ok: false,
        error: "Documento no disponible"
      };
    }
    return NO("Documento no disponible");
  }
  const mods = CLI_READ[op];
  if (!mods) return NO();
  if (!mods.some((m)=>nivel(u, m) >= 1)) return NO("Sin permiso para este módulo");
  const org = await orgCustomers(sql, u);
  if (org.error) return {
    ok: false,
    error: org.error
  };
  const mine = new Set(org.ids);
  const body = {};
  delete b.f; // r507: clientes siempre con filtro «activos» por defecto
  for (const k of [
    "id",
    "so",
    "sales_order_id",
    "inflow_id",
    "order_number",
    "numero",
    "file_id",
    "tipo",
    "q",
    "estado",
    "desde",
    "hasta",
    "pago",
    "inv",
    "orden",
    "limit",
    "offset",
    "limite",
    "kind",
    "doc",
    "formato",
    "con_precio",
    "incluir_preparadas"
  ])if (b[k] !== undefined) body[k] = b[k];
  body.op = op;
  body.actor = u.u;
  body.permisos = {
    costos: false
  };
  let soId = null; // r521
  // ---- verificación de pertenencia ANTES de leer ----
  if ([
    "get",
    "doc",
    "picklist",
    "boxcontent",
    "ent_get"
  ].includes(op)) {
    const s = await soDe(sql, b);
    if (!s || !mine.has(String(s.customer_id))) return NO("Orden no encontrada");
    soId = s.id; // r521
  }
  if (op === "attachmentUrl") {
    const [f] = await sql`select f.source_table, f.source_id::text sid from app.files f where f.id=${Number(b.file_id) || 0}`;
    let okf = false;
    if (f && f.source_table === "sales_orders") {
      const [s] = await sql`select customer_id::text c from app.sales_orders where id=${f.sid}::uuid or inflow_id=${f.sid}::uuid limit 1`;
      okf = !!s && mine.has(String(s.c));
    } else if (f && f.source_table === "products") okf = true;
    if (!okf) return NO("Adjunto no disponible");
  }
  if (op === "cli_get" && !mine.has(String(b.id || ""))) return NO("Cliente no encontrado");
  let r;
  if (op === "list") {
    const all = [];
    let mas = false;
    for (const cid of org.ids){
      const x = await fwd("ventas-api", {
        ...body,
        customer_id: cid,
        cliente: undefined,
        vendedor: undefined
      });
      if (!x?.ok && x?.ok !== undefined) return x;
      all.push(...x.ordenes || []);
      mas = mas || !!x.mas;
    }
    r = {
      ok: true,
      ordenes: all.filter((o)=>mine.has(String(o.customer_id || ""))),
      mas
    };
  } else r = await fwd("ventas-api", body);
  // ---- filtrado de salida por organización ----
  if (op === "prod_get" && r?.producto && r.producto.is_active === false) return NO("Producto no disponible"); // r507: clientes solo ven productos activos
  if (op === "prod_list" && Array.isArray(r?.productos)) r.productos = r.productos.filter((x)=>x.is_active !== false);
  let ordOwn = null;
  if (r && typeof r === "object") {
    if (op === "cli_list") r.clientes = (r.clientes || []).filter((c)=>mine.has(String(c.id)));
    if (op === "ent_list" || op === "ent_hist") {
      const keys = Object.keys(r).filter((k)=>Array.isArray(r[k]));
      const ids = [
        ...new Set(keys.flatMap((k)=>r[k].map((x)=>String(x?.id || x?.sales_order_id || ""))).filter((x)=>/^[0-9a-f-]{36}$/i.test(x)))
      ];
      const own = ids.length ? new Set((await sql`select id::text id from app.sales_orders where id = any(${ids}::uuid[]) and customer_id::text = any(${org.ids}::text[])`).map((x)=>x.id)) : new Set();
      for (const k of keys)r[k] = r[k].filter((x)=>own.has(String(x?.id || x?.sales_order_id || "")));
    }
    if (op === "get" || op === "doc") {
      const o = r.orden || r.so || r;
      if (o && o.customer_id && !mine.has(String(o.customer_id))) return NO("Orden no encontrada");
    }
    // r507 (fuga EFCH 22-oct): historial del producto = SOLO OV/COT de su organización; nada de OC, proveedores ni movimientos
    if (op === "prod_get") {
      const L = Array.isArray(r.ordenes) ? r.ordenes.filter((x)=>x && (x.tipo === "OV" || x.tipo === "COT") && /^[0-9a-f-]{36}$/i.test(String(x.id || ""))) : [];
      const ids = [
        ...new Set(L.map((x)=>String(x.id)))
      ];
      const own = ids.length ? new Set((await sql`select id::text id from app.sales_orders where id = any(${ids}::uuid[]) and customer_id::text = any(${org.ids}::text[])`).map((x)=>x.id)) : new Set();
      r.ordenes = L.filter((x)=>own.has(String(x.id)));
      ordOwn = r.ordenes.map((x)=>({
          ...x
        })); // sus propias líneas conservan precio
      if (Array.isArray(r.serials)) r.serials = r.serials.map((x)=>({
          serial_no: x.serial_no,
          status: x.status,
          bodega: x.bodega,
          sublocation: x.sublocation
        }));
    }
    quitar(r, INTERNO);
    quitar(r, OCULTAR);
    // r507: sus propias OV/COT (lista, detalle, PDF) se ven completas como el admin (precios, descuentos, IVA, totales, saldos); costos/márgenes nunca.
    // «Ver precios»/«Saldos» aplican solo a catálogo/productos/clientes.
    if ([
      "list",
      "get",
      "doc",
      "picklist",
      "boxcontent",
      "ent_list",
      "ent_get",
      "ent_hist"
    ].includes(op)) quitar(r, RX_COSTO);
    else filtrarCampos(u, r); // precios / costos / saldos según «Sensibles» (cliente: apagados por defecto)
    if (op.startsWith("prod_") || op === "productos") quitar(r, RX_COSTO);
    if (op.startsWith("prod_") || op === "productos") quitar(r, /^(busca|cod_prov|codigos_prov)$/);
    if (op === "prod_get") {
      r.ordenes = (ordOwn || []).map((x)=>{
        const y = {
          ...x
        };
        quitar(y, RX_PRECIO);
        quitar(y, RX_COSTO);
        quitar(y, RX_SALDO);
        return y;
      });
    } // r508 EFCH: historial del producto SIN precio ni total para clientes
    // r508: sus propias OV/COT conservan precios aunque «Ver precios» esté apagado (filtrarCliente respeta esta marca)
    // r521 EFCH item 11: una «Solicitud cliente» aún no cotizada por Minecore (misma regla que misCotizaciones: NUEVA) NO muestra precios en ningún lado
    if ([
      "list",
      "get",
      "doc"
    ].includes(op)) {
      const filas = op === "list" ? Object.values(r).filter(Array.isArray).flat() : [
        r.orden || r.so || r,
        {
          id: soId
        }
      ];
      const ids = [
        ...new Set(filas.map((x)=>String(x?.id || "")).filter((x)=>/^[0-9a-f-]{36}$/i.test(x)))
      ];
      const pend = ids.length ? new Set((await sql`select id::text id from app.sales_orders where id = any(${ids}::uuid[]) and is_quote and portal ? 'solicitud'
          and not (sync_status = 'synced' and (portal ? 'revisado' or portal ? 'aprobado'))`).map((x)=>x.id)) : new Set();
      if (pend.size) {
        if (op === "doc") return NO("Tu solicitud está en revisión por Minecore; verás el PDF con precios cuando esté cotizada.");
        if (op === "get") {
          quitar(r, RX_PRECIO);
          quitar(r, RX_SALDO);
          r.en_revision = true;
        } else for (const k of Object.keys(r))if (Array.isArray(r[k])) {
          for (const x of r[k])if (x && pend.has(String(x.id || ""))) {
            quitar(x, RX_PRECIO);
            quitar(x, RX_SALDO);
            x.en_revision = true;
          }
        }
      }
    }
    /* r525 (508.8) EFCH: estado de la «Solicitud cliente» para el detalle (Pendiente/Lista/Aprobada/Rechazada/Orden) ⇒ botones Aprobar para despacho / Rechazar */ if (op === "get" && soId && /^[0-9a-f-]{36}$/i.test(String(soId))) {
      try {
        const [cq] = await sql`select s.is_quote, s.order_number, s.sync_status, s.portal, (select p.id from app.precot p where p.sales_order_id=s.id order by p.id limit 1) precot,
            (select p.estado from app.precot p where p.sales_order_id=s.id order by p.id limit 1) pestado, (select p.num_ov from app.precot p where p.sales_order_id=s.id order by p.id limit 1) num_ov
          from app.sales_orders s where s.id=${String(soId)}::uuid and s.portal ? 'solicitud'`;
        if (cq) {
          const po = cq.portal || {};
          const est = po.rechazado || cq.pestado === "RECHAZADA" ? "rechazada" : !cq.is_quote || cq.pestado === "ORDEN" ? "orden" : po.aprobado || cq.pestado === "APROBADA" ? "aprobada" : po.revisado && cq.pestado === "CREADA" && cq.sync_status === "synced" ? "lista" : "pendiente";
          r.cot_cli = {
            estado: est,
            precot: cq.precot || null,
            so: cq.num_ov || po.conv?.so || ""
          };
          if (r.orden && typeof r.orden === "object") r.orden.cot_cli = r.cot_cli;
        }
      } catch (_) {}
    }
    if ([
      "list",
      "get",
      "doc",
      "picklist",
      "boxcontent",
      "ent_list",
      "ent_get",
      "ent_hist"
    ].includes(op)) Object.defineProperty(r, "_own", {
      value: true,
      enumerable: false,
      configurable: true
    });
    r._solo_lectura = true;
  }
  return r;
}
