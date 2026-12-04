import { exclIds, quitarExcl } from "./provexcl.ts"; // r521
// r515d EFCH 17:07: el proveedor ve EXACTAMENTE las vistas de admin (Órdenes de compra, Productos, Pagos) — mismo código de pantalla en el navegador —
// pero los datos los pide aquí: op fija (solo lecturas), SIEMPRE acotado al vendor_id de la sesión / vista previa, y sin nada interno:
// sin precios de venta, márgenes, costo promedio/landed, otros proveedores, notas internas, ubicaciones, colas de sync.
import { provNivel, provOrg, limpiarProv } from "./proveedor.ts";
const UUID = /^[0-9a-f-]{36}$/i;
// sa.sop → permiso del portal proveedor que lo habilita
const OPS = {
  "ventas.po_list": "prov_oc",
  "ventas.po_get": "prov_oc",
  "costeo.costeo_po_facturas": "prov_oc",
  "costeo.prov_po_pagos": "prov_oc",
  "ventas.prod_list": "prov_prod",
  "ventas.prod_get": "prov_prod",
  "costeo.prov_pago_list": "prov_pag",
  "costeo.prov_pago_alertas": "prov_pag",
  "costeo.prov_por_pagar": "prov_pag",
  "costeo.prov_factura_po_det": "prov_pag",
  "costeo.prov_eecc_fact": "prov_pag" // r530 b510 estado de cuenta inverso
};
const AD = {
  actor: "portal-proveedor",
  permisos: {
    costos: true
  },
  es_admin: true
}; // el servidor llama como admin SOLO para estas lecturas; el resultado se filtra abajo
function del(o, ks) {
  if (o) for (const k of ks)delete o[k];
}
export async function provAdm(b, u, sql, fwd) {
  const k = String(b.sa || "") + "." + String(b.sop || ""), perm = OPS[k];
  if (!perm) return {
    ok: false,
    error: "No disponible en el portal de proveedores."
  };
  if (provNivel(u, perm) < 1 && !(perm === "prov_oc" && provNivel(u, "prov_pag") >= 1 && /prov_po_pagos|costeo_po_facturas|po_get/.test(k))) return {
    ok: false,
    error: "Esta sección está apagada para tu usuario. Pide acceso a Minecore."
  };
  const o = await provOrg(sql, u);
  if (o.error) return {
    ok: false,
    error: o.error
  };
  const vid = o.vid, vname = String(o.nombre || "");
  const poDe = async (id)=>{
    if (!UUID.test(String(id || ""))) return false;
    const [r] = await sql`select 1 from app.purchase_orders where id=${id}::uuid and vendor_id=${vid}::uuid`;
    return !!r;
  };
  const poNumDe = async (n)=>{
    const [r] = await sql`select id::text id from app.purchase_orders where order_number=${String(n || "")} and vendor_id=${vid}::uuid`;
    return r ? r.id : null;
  };
  const prodSet = async ()=>{
    const R = await sql`select distinct l.product_id::text id from app.po_lines l join app.purchase_orders p on p.id=l.purchase_order_id where p.vendor_id=${vid}::uuid and l.product_id is not null`;
    return new Set(R.map((x)=>x.id).filter((i)=>!XS.has(i)));
  };
  const ultPrecio = async ()=>{
    const R = await sql`select distinct on (l.product_id) l.product_id::text id, l.unit_price::float8 p, l.vendor_item_code c from app.po_lines l join app.purchase_orders p on p.id=l.purchase_order_id where p.vendor_id=${vid}::uuid and not coalesce(p.is_cancelled,false) and l.product_id is not null order by l.product_id, p.order_date desc`;
    const M = {};
    for (const x of R)M[x.id] = x;
    return M;
  };
  const XS = await exclIds(sql); // r521 flete/envío fuera del portal proveedor
  let r;
  switch(k){
    case "ventas.po_list":
      {
        r = await fwd("ventas-api", {
          ...AD,
          op: "po_list",
          limit: 5000
        });
        const ids = new Set((await sql`select id::text id from app.purchase_orders where vendor_id=${vid}::uuid`).map((x)=>x.id));
        r.ordenes = (r.ordenes || []).filter((x)=>ids.has(String(x.id)));
        for (const x of r.ordenes){
          x.proveedor = vname;
          del(x, [
            "sync_status"
          ]);
        }
        break;
      }
    case "ventas.po_get":
      {
        if (!await poDe(b.id)) return {
          ok: false,
          error: "Esa orden no es de tu empresa."
        };
        r = await fwd("ventas-api", {
          ...AD,
          op: "po_get",
          id: String(b.id)
        });
        if (!r || !r.ok) return {
          ok: false,
          error: r && r.error || "No se pudo abrir la OC"
        };
        del(r.orden, [
          "order_remarks",
          "receive_remarks",
          "non_vendor_costs",
          "asignado_a",
          "campos",
          "created_by",
          "location_id",
          "payment_terms_id",
          "source",
          "version"
        ]);
        const v = r.proveedor || {};
        r.proveedor = {
          id: v.id,
          name: v.name,
          ruc: v.ruc,
          contact_name: v.contact_name,
          email: v.email,
          phone: v.phone
        };
        for (const l of r.lineas || [])del(l, [
          "subs",
          "sub_default",
          "loc_default"
        ]);
        for (const x of r.recepciones || [])del(x, [
          "sublocation",
          "created_by",
          "location_id"
        ]);
        for (const x of r.devoluciones || [])del(x, [
          "sublocation",
          "created_by"
        ]);
        for (const p of r.pagos || [])del(p, [
          "created_by",
          "remarks"
        ]);
        r.subsBodega = [];
        r.bodegas = [];
        r.cola = [];
        r.adjuntos = [];
        break;
      }
    case "costeo.costeo_po_facturas":
      {
        if (!await poDe(b.po_id)) return {
          ok: false,
          error: "Esa orden no es de tu empresa."
        };
        r = await fwd("costeo-api", {
          ...AD,
          op: "costeo_po_facturas",
          po_id: String(b.po_id),
          prueba: false
        });
        r.facturas = (r.facturas || []).filter((f)=>!f.prueba);
        for (const f of r.facturas){
          delete f.costeo;
          for (const l of f.lineas || [])del(l, [
            "costeo",
            "exceso"
          ]);
        }
        delete r.nota;
        break;
      }
    case "costeo.prov_po_pagos":
      {
        if (!await poDe(b.po_id)) return {
          ok: false,
          error: "Esa orden no es de tu empresa."
        };
        r = await fwd("costeo-api", {
          ...AD,
          op: "prov_po_pagos",
          po_id: String(b.po_id)
        });
        for (const f of r.oc && r.oc.facturas || [])del(f, [
          "fuente",
          "detalle"
        ]);
        for (const p of r.pagos || [])del(p, [
          "created_by",
          "origen",
          "comprobante_url"
        ]);
        break;
      }
    case "costeo.prov_pago_list":
      {
        r = await fwd("costeo-api", {
          ...AD,
          op: "prov_pago_list",
          proveedor: vname
        });
        r.pagos = (r.pagos || []).filter((p)=>String(p.proveedor || "") === vname);
        for (const p of r.pagos){
          del(p, [
            "created_by",
            "origen",
            "comprobante_nombre",
            "created_at"
          ]);
        }
        break;
      }
    case "costeo.prov_pago_alertas":
      r = {
        ok: true,
        alertas: []
      };
      break;
    case "costeo.prov_por_pagar":
      {
        r = await fwd("costeo-api", {
          ...AD,
          op: "prov_por_pagar",
          proveedor: vname
        });
        r.filas = (r.filas || []).filter((f)=>String(f.vendor_id || "") === vid);
        for (const f of r.filas)delete f.eecc;
        delete r.totales;
        break;
      }
    case "costeo.prov_eecc_fact":
      {
        r = await fwd("costeo-api", {
          ...AD,
          op: "prov_eecc_fact",
          vendor_id: vid
        });
        if (r && r.ok !== false) {
          r.vendors = (r.vendors || []).filter((v)=>String(v.id) === vid);
          const own = (x)=>{
            delete x.metodo_interno;
            return x;
          };
          for (const f of r.facturas || []){
            delete f.fuente;
            (f.pagos || []).forEach(own);
          }
        }
        break;
      }
    case "costeo.prov_factura_po_det":
      {
        if (!await poNumDe(b.po)) return {
          ok: false,
          error: "Esa orden no es de tu empresa."
        };
        r = await fwd("costeo-api", {
          ...AD,
          op: "prov_factura_po_det",
          po: String(b.po),
          factura: String(b.factura || "")
        });
        for (const f of r.filas || []){
          del(f, [
            "fuente",
            "costeo"
          ]);
          for (const x of f.detalle || [])delete x.origen;
        }
        break;
      }
    case "ventas.prod_list":
      {
        r = await fwd("ventas-api", {
          ...AD,
          op: "prod_list",
          f: {
            estado: "todos"
          },
          limit: 5000,
          slim: 1,
          opciones: 1
        });
        const S = await prodSet(), P = await ultPrecio();
        r.productos = (r.productos || []).filter((p)=>S.has(String(p.id))).map((p)=>{
          const z = P[p.id] || {};
          return {
            id: p.id,
            sku: p.sku,
            name: p.name,
            item_type: p.item_type,
            is_active: p.is_active,
            categoria: p.categoria,
            category_id: p.category_id,
            img: p.img,
            stock: p.stock,
            marca: p.marca,
            linea: p.linea,
            mm: p.mm,
            uom: p.uom,
            costo: z.p != null ? z.p : null,
            cod_prov: z.c || p.cod_prov || "",
            ped_q: p.ped_q,
            ped_llega: p.ped_llega,
            ped_oc: p.ped_oc
          };
        });
        const op = r.opciones || {};
        r.opciones = {
          categorias: op.categorias || [],
          marcas: op.marcas || [],
          lineas: op.lineas || [],
          mms: op.mms || [],
          esquemas: []
        };
        delete r.ts;
        break;
      }
    case "ventas.prod_get":
      {
        if (!UUID.test(String(b.id || "")) || !(await prodSet()).has(String(b.id))) return {
          ok: false,
          error: "Ese producto no es de tu empresa."
        };
        r = await fwd("ventas-api", {
          ...AD,
          op: "prod_get",
          id: String(b.id)
        });
        if (!r || !r.ok) return {
          ok: false,
          error: r && r.error || "No se pudo abrir el producto"
        };
        const p = r.producto || {}, P = (await ultPrecio())[String(b.id)] || {};
        r.producto = {
          id: p.id,
          sku: p.sku,
          name: p.name,
          description: p.description,
          item_type: p.item_type,
          uom: p.uom,
          is_active: p.is_active,
          marca: p.marca,
          linea: p.linea,
          linea_h: p.linea_h,
          linea_n: p.linea_n,
          linea_b: p.linea_b,
          linea_p: p.linea_p,
          mm: p.mm,
          barcode: p.barcode,
          categoria_nombre: p.categoria_nombre,
          category_id: p.category_id,
          img: p.img,
          n_fotos: p.n_fotos,
          track_serials: false,
          precio_compra: P.p != null ? P.p : null,
          cod_prov: P.c || ""
        };
        const tot = (r.stock || []).reduce((a, s)=>a + (+s.q || 0), 0);
        r.stock = tot ? [
          {
            bodega: "Minecore",
            sublocation: "",
            q: tot
          }
        ] : [];
        r.ordenes = (r.ordenes || []).filter((x)=>(x.tipo === "OC" || x.tipo === "COC") && String(x.tercero || "") === vname);
        r.pedidos = (r.pedidos || []).filter((x)=>String(x.proveedor || "") === vname);
        r.precios = [];
        r.serials = [];
        r.bom = [];
        r.usado = [];
        r.proveedores = [];
        r.movs = [];
        r.cola = [];
        r.sub_defaults = [];
        r.subs_bod = {};
        break;
      }
  }
  return limpiarProv(quitarExcl(r || {
    ok: false,
    error: "Sin datos"
  }, XS, /prod_/.test(k)));
}
