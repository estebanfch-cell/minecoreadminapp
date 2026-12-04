import { normSRI } from "./sri.ts";
// adjuntos.ts — Adjuntos (PDF/imagen) y facturas de OC/OV. Supabase es el original: bytes en Storage (bucket inflow, prefijo adjuntos/),
// fila en app.doc_attachments (dedupe por nombre+sha256). inFlow no expone subida de adjuntos por API: solo se espeja el N° de factura (OC custom1..5).
const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const BUCKET = "inflow";
const MIMES = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  xml: "application/xml"
};
export const MAX_BYTES = 15 * 1024 * 1024;
export async function findDoc(sql, tipo, key) {
  const u = /^[0-9a-f-]{36}$/i.test(key) ? key : null;
  if (tipo === "po") {
    const [p] = await sql`select id, order_number, is_cancelled from app.purchase_orders where id=${u}::uuid or order_number=${key}`;
    return p;
  }
  if (tipo === "so") {
    const [s] = await sql`select id, order_number from app.sales_orders where id=${u}::uuid or order_number=${key}`;
    return s;
  }
  if (tipo === "plo") {
    const [ruc, num] = key.includes("|") ? key.split("|") : [
      null,
      null
    ];
    const [g] = await sql`select id, coalesce(codigo, proveedor_ruc || '_' || numero_factura) order_number from app.plo where id=${u}::uuid or codigo=${key.toUpperCase()} or (proveedor_ruc=${ruc} and numero_factura=${num})`;
    return g;
  }
  if (tipo === "st") {
    const [d] = await sql`select id, number as order_number from app.inv_docs where tipo='transfer' and (id=${u}::uuid or number=${key})`;
    return d;
  }
  throw new Error("tipo debe ser po, so, plo o st");
}
export async function guardarAdjunto(sql, tipo, key, nombre, b64, actor, fuente = "Minecore") {
  const d = await findDoc(sql, tipo, String(key || ""));
  if (!d) throw new Error("Orden no existe");
  nombre = String(nombre || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 150);
  if (!nombre) throw new Error("Falta nombre");
  const ext = (nombre.split(".").pop() || "").toLowerCase();
  const mime = MIMES[ext];
  if (!mime) throw new Error("Tipo de archivo no permitido (pdf, png, jpg, webp, xml)");
  let bytes;
  try {
    bytes = Uint8Array.from(atob(String(b64 || "").replace(/^data:[^,]*,/, "").replace(/\s/g, "")), (c)=>c.charCodeAt(0));
  } catch  {
    throw new Error("base64 inválido");
  }
  if (!bytes.length) throw new Error("Archivo vacío");
  if (bytes.length > MAX_BYTES) throw new Error("Archivo > 15 MB");
  const sha = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  ].map((x)=>x.toString(16).padStart(2, "0")).join("");
  const [ya] = await sql`select id, nombre, storage_path from app.doc_attachments where tipo=${tipo} and order_id=${d.id} and nombre=${nombre} and sha256=${sha}`;
  if (ya) return {
    duplicado: true,
    id: ya.id,
    nombre,
    sha256: sha,
    orden: d.order_number
  };
  const path = `adjuntos/${tipo}/${d.order_number}/${sha.slice(0, 10)}/${nombre}`; /* r467: nombre limpio al final de la URL (sin prefijo hash) */ 
  const r = await fetch(`${SB}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + SK,
      apikey: SK,
      "Content-Type": mime,
      "x-upsert": "true"
    },
    body: bytes
  });
  if (!r.ok) throw new Error("Storage " + r.status + " " + (await r.text()).slice(0, 150));
  const [row] = await sql`insert into app.doc_attachments ${sql({
    tipo,
    order_id: d.id,
    nombre,
    sha256: sha,
    bytes: bytes.length,
    mime,
    storage_path: path,
    fuente,
    created_by: actor
  })}
    on conflict (tipo, order_id, nombre, sha256) do update set nombre=excluded.nombre returning id`;
  return {
    duplicado: false,
    id: row.id,
    nombre,
    sha256: sha,
    bytes: bytes.length,
    orden: d.order_number
  };
}
export async function listarAdjuntos(sql, orderId, signPaths) {
  const rows = await sql`select id, nombre, bytes, mime, storage_path, fuente, created_by, created_at, app.doc_tipo(nombre, fuente) tipo from app.doc_attachments where order_id=${orderId} and coalesce(fuente,'')<>'EntregaTmp' order by created_at`;
  const sg = signPaths ? await signPaths(rows.map((x)=>x.storage_path)) : {};
  return rows.map((x)=>{
    const o = {
      ...x,
      url: sg[x.storage_path] || ""
    };
    delete o.storage_path;
    return o;
  });
}
// SO: la factura vive en app.so_invoices (1 por OV); se edita con op so_factura_save en index.ts
// SECRE (agent.ts): registra solo el N° SRI de una OV ya facturada (no cambia fecha/días). Columnas reales: numero_sri, invoiced_date.
export async function setFacturaSO(sql, key, f, actor, _fuente) {
  const d = await findDoc(sql, "so", key);
  if (!d) throw new Error("Orden no existe");
  f = {
    ...f,
    numero: normSRI(f.numero)
  }; // b313
  const [s] = await sql`select is_invoiced from app.sales_orders where id=${d.id}`;
  if (!s?.is_invoiced) throw new Error("La OV no está facturada");
  await sql`update app.so_invoices set numero_sri=${f.numero} where sales_order_id=${d.id}`;
  await sql`update app.sales_orders set factura_sri=${f.numero}, version=version+1 where id=${d.id}`;
  return {
    orden: d.order_number,
    facturas: await sql`select numero_sri numero, invoiced_date::text fecha, total::float monto from app.so_invoices where sales_order_id=${d.id}`
  };
}
// b438 EFCH t938: borra adjuntos TEMPORALES de entrega (bytes en Storage + fila). Solo filas fuente='EntregaTmp'.
export async function borrarTmpEntrega(sql, ids) {
  ids = (ids || []).map(Number).filter((x)=>Number.isFinite(x));
  if (!ids.length) return 0;
  const R = await sql`select id, storage_path from app.doc_attachments where id = any(${ids}::bigint[]) and fuente='EntregaTmp'`;
  if (!R.length) return 0;
  const P = R.map((x)=>x.storage_path).filter(Boolean);
  if (P.length) {
    const r = await fetch(`${SB}/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: {
        Authorization: "Bearer " + SK,
        apikey: SK,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        prefixes: P
      })
    });
    if (!r.ok) throw new Error("Storage borrar " + r.status + " " + (await r.text()).slice(0, 150));
  }
  await sql`delete from app.doc_attachments where id = any(${R.map((x)=>x.id)}::bigint[]) and fuente='EntregaTmp'`;
  return R.length;
}
// r504 EFCH 22-oct: «Eliminar» en Documentos de la OV. Borrado LÓGICO: la fila pasa a app.doc_attachments_eliminados / app.files_eliminados
// (con eliminado_por, eliminado_en, motivo); los bytes se quedan en Storage → se puede restaurar. Al salir de la tabla viva queda oculto en todo
// (Documentos, contadores, portal cliente, agentes). Solo documentos subidos (nunca los generados: pick list / OV no son filas).
// Permiso: admin o quien lo subió. inFlow: su API pública trata attachments como SOLO LECTURA (no hay DELETE) → se registra y el espejo no lo re-crea.
const INFLOW_RO = "no_soportado: la API pública de inFlow no permite borrar adjuntos (attachments es de solo lectura); queda oculto en Minecore y enqueue_files no lo vuelve a traer — quitar a mano en inFlow si se requiere";
const esDueno = (por, actor)=>{
  por = String(por || "").trim().toLowerCase();
  actor = String(actor || "").trim().toLowerCase();
  return !!actor && (por === actor || por.startsWith(actor + " ·"));
};
export async function eliminarAdjunto(sql, o) {
  const { tipo = "so", orden, src = "mc", id, actor, esAdmin = false, motivo = null, via = "portal" } = o || {};
  if (!actor) throw new Error("Falta actor");
  const nid = Number(id);
  if (!Number.isFinite(nid) || nid <= 0) throw new Error("Falta el id del documento");
  const d = orden ? await findDoc(sql, tipo, String(orden)) : null;
  if (orden && !d) throw new Error("Orden no existe");
  if (src === "mc") {
    const [a] = await sql`select * from app.doc_attachments where id=${nid}`;
    if (!a) {
      const [e] = await sql`select eliminado_por, eliminado_en from app.doc_attachments_eliminados where id=${nid} order by eliminado_en desc limit 1`;
      if (e) return {
        ya_eliminado: true,
        id: nid,
        eliminado_por: e.eliminado_por,
        eliminado_en: e.eliminado_en
      };
      throw new Error("Documento no existe");
    }
    if (d && (a.tipo !== tipo || String(a.order_id) !== String(d.id))) throw new Error("El documento no pertenece a esa orden");
    if (a.fuente === "EntregaTmp") throw new Error("Es un temporal de entrega; no se elimina desde aquí");
    if (!esAdmin && !esDueno(a.created_by, actor)) throw new Error("Solo el administrador o quien lo subió (" + (a.created_by || "—") + ") puede eliminarlo");
    const out = await sql.begin(async (t)=>{
      const ent = await t`update app.so_entregas set pdf_att=case when pdf_att=${nid} then null else pdf_att end, firma_att=case when firma_att=${nid} then null else firma_att end where pdf_att=${nid} or firma_att=${nid} returning id, ${nid}::bigint att`;
      const fot = await t`update app.so_entrega_fotos set quitada=true where att_id=${nid} and not quitada returning id`;
      const [r] = await t`insert into app.doc_attachments_eliminados select a.*, ${actor}, now(), ${via}, ${motivo}, ${"n/a: adjunto Minecore"}, ${t.json({
        entregas: ent.map((x)=>x.id),
        fotos: fot.map((x)=>x.id)
      })} from app.doc_attachments a where a.id=${nid} returning eliminado_en`;
      await t`delete from app.doc_attachments where id=${nid}`;
      return {
        eliminado_en: r.eliminado_en,
        entregas: ent.length,
        fotos: fot.length
      };
    });
    const [ov] = await sql`select order_number from app.sales_orders where id=${a.order_id}`.catch(()=>[
        null
      ]);
    return {
      ok: true,
      src,
      id: nid,
      nombre: a.nombre,
      orden: d?.order_number || ov?.order_number || null,
      order_id: a.order_id,
      eliminado_por: actor,
      eliminado_en: out.eliminado_en,
      inflow: "n/a (adjunto Minecore)",
      refs: out
    };
  }
  if (src === "inflow") {
    const [f] = await sql`select * from app.files where id=${nid} and kind='attachment'`;
    if (!f) {
      const [e] = await sql`select eliminado_por, eliminado_en from app.files_eliminados where id=${nid} order by eliminado_en desc limit 1`;
      if (e) return {
        ya_eliminado: true,
        id: nid,
        eliminado_por: e.eliminado_por,
        eliminado_en: e.eliminado_en
      };
      throw new Error("Documento no existe");
    }
    if (d) {
      const [s] = await sql`select id, inflow_id from app.sales_orders where id=${d.id}`;
      if (f.source_table !== "sales_orders" || ![
        String(s.id),
        String(s.inflow_id)
      ].includes(String(f.source_id))) throw new Error("El documento no pertenece a esa orden");
    }
    if (!esAdmin && !esDueno(f.uploaded_by, actor)) throw new Error("Solo el administrador o quien lo subió puede eliminarlo");
    const propio = String(f.src_url || "").startsWith("minecore:");
    const inf = propio ? "n/a: subido en Minecore" : INFLOW_RO;
    const [r] = await sql.begin(async (t)=>{
      const x = await t`insert into app.files_eliminados select f.*, ${actor}, now(), ${via}, ${motivo}, ${inf}, null from app.files f where f.id=${nid} returning eliminado_en`;
      await t`delete from app.files where id=${nid}`;
      return x;
    });
    return {
      ok: true,
      src,
      id: nid,
      nombre: f.file_name,
      orden: d?.order_number || null,
      eliminado_por: actor,
      eliminado_en: r.eliminado_en,
      inflow: inf
    };
  }
  throw new Error("src debe ser mc o inflow");
}
