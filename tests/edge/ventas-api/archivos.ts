// archivos.ts — b287: fotos de producto (bucket público "fotos"; la nueva queda como principal) y archivos de producto/cliente/proveedor
// (bucket privado "inflow", app.files). Supabase es el original; nada se manda a inFlow. Ops reutilizadas: *_save con b.archivo/b.foto, *_get con b.solo_archivos.
const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const H = {
  Authorization: "Bearer " + SK,
  apikey: SK
};
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const TAB = {
  prod: "products",
  cli: "customers",
  vnd: "vendors"
};
const IMG = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif"
};
const DOC = {
  ...IMG,
  pdf: "application/pdf",
  xml: "application/xml",
  txt: "text/plain",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  zip: "application/zip",
  dwg: "application/acad"
};
const limpio = (n)=>String(n || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 140);
const bytesDe = (b64)=>{
  let x;
  try {
    x = Uint8Array.from(atob(String(b64 || "").replace(/^data:[^,]*,/, "").replace(/\s/g, "")), (c)=>c.charCodeAt(0));
  } catch  {
    throw new Error("Archivo inválido");
  }
  if (!x.length) throw new Error("Archivo vacío");
  return x;
};
async function subir(bucket, path, mime, bytes) {
  const r = await fetch(`${SB}/storage/v1/object/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: {
      ...H,
      "Content-Type": mime,
      "x-upsert": "true"
    },
    body: bytes
  });
  if (!r.ok) throw new Error("Storage: " + (await r.text()).slice(0, 200));
}
const pub = (path)=>`${SB}/storage/v1/object/public/fotos/${path.split("/").map(encodeURIComponent).join("/")}`;
export async function archivos(op, b, sql, actor) {
  const m = /^(prod|cli|vnd)_(save|get)$/.exec(op);
  if (!m) return null;
  const ent = m[1], tabla = TAB[ent];
  if (m[2] === "get" && b.solo_archivos) {
    const id = U(b.id);
    if (!id) throw new Error("Falta id");
    const archivos = await sql`select id, file_name nombre, file_size bytes, uploaded_by por, coalesce(copied_at, inflow_modified) fecha, src_url like 'minecore:%' propio from app.files where kind='attachment' and source_table=${tabla} and source_id=${id} and status='copiado' order by id desc`;
    const fotos = ent === "prod" ? await sql`select id, coalesce(public_url, inflow_url) url, is_default principal, fuente, created_by por from app.product_images where product_id=${id} order by is_default desc nulls last, id desc` : [];
    return {
      archivos,
      fotos
    };
  }
  if (m[2] !== "save") return null;
  if (b.archivo && !b.foto) {
    const id = U(b.id);
    if (!id) throw new Error("Falta id");
    const [ex] = await sql.unsafe(`select 1 from app.${tabla} where id=$1`, [
      id
    ]);
    if (!ex) throw new Error("No existe");
    const nombre = limpio(b.archivo.nombre);
    const ext = (nombre.split(".").pop() || "").toLowerCase();
    const mime = DOC[ext];
    if (!nombre || !mime) throw new Error("Tipo de archivo no permitido (" + Object.keys(DOC).join(", ") + ")");
    const by = bytesDe(b.archivo.base64);
    if (by.length > 15 * 1024 * 1024) throw new Error("Máximo 15 MB");
    const path = `archivos/${tabla}/${id}/${crypto.randomUUID().slice(0, 8)}-${nombre}`;
    await subir("inflow", path, mime, by);
    const [f] = await sql`insert into app.files(kind,source_table,source_id,inflow_file_id,file_name,file_size,storage_path,status,uploaded_by,copied_at,src_url) values ('attachment',${tabla},${id}::uuid,${crypto.randomUUID()}::uuid,${nombre},${by.length},${path},'copiado',${actor},now(),${"minecore:" + path}) returning id`;
    return {
      archivo_id: f.id,
      nombre
    };
  }
  if (b.foto && ent === "prod") {
    const fo = b.foto;
    if (fo.accion === "copiar_inflow") {
      if (!b.permisos?.costos) throw new Error("Sin permiso");
      const rows = await sql`select id, product_id, storage_path from app.product_images where public_url is null and storage_path is not null order by id limit ${Math.min(+fo.limit || 60, 200)}`;
      let okn = 0;
      const errs = [];
      for(let i = 0; i < rows.length; i += 2)await Promise.all(rows.slice(i, i + 2).map(async (r)=>{
        try {
          const g = await fetch(`${SB}/storage/v1/object/inflow/${r.storage_path.split("/").map(encodeURIComponent).join("/")}`, {
            headers: H
          });
          if (!g.ok) throw new Error("get " + g.status);
          const by = new Uint8Array(await g.arrayBuffer());
          const ext = (r.storage_path.split(".").pop() || "jpg").toLowerCase();
          await subir("fotos", r.storage_path, IMG[ext] || "image/jpeg", by);
          await sql`update app.product_images set public_url=${pub(r.storage_path)} where id=${r.id}`;
          okn++;
        } catch (e) {
          errs.push({
            id: r.id,
            e: String(e.message || e).slice(0, 120)
          });
        }
      }));
      const [p] = await sql`select count(*) filter (where public_url is null and storage_path is not null)::int pendientes from app.product_images`;
      return {
        copiadas: okn,
        errores: errs,
        pendientes: p.pendientes
      };
    }
    const id = U(b.id);
    if (!id) throw new Error("Falta id");
    if (fo.accion === "principal") {
      const fid = Number(fo.foto_id);
      const [x] = await sql`select 1 from app.product_images where id=${fid} and product_id=${id}`;
      if (!x) throw new Error("Foto no existe");
      await sql.begin(async (t)=>{
        await t`update app.product_images set is_default=false where product_id=${id} and id<>${fid}`;
        await t`update app.product_images set is_default=true where id=${fid}`;
      });
      return {
        principal: fid
      };
    }
    const nombre = limpio(fo.nombre || "foto.jpg");
    const ext = (nombre.split(".").pop() || "").toLowerCase();
    const mime = IMG[ext];
    if (!mime) throw new Error("La foto debe ser jpg, png, webp o gif");
    const by = bytesDe(fo.base64);
    if (by.length > 10 * 1024 * 1024) throw new Error("Máximo 10 MB");
    const path = `products/${id}/mc-${crypto.randomUUID()}.${ext === "jpeg" ? "jpg" : ext}`;
    await subir("fotos", path, mime, by);
    const fid = await sql.begin(async (t)=>{
      await t`update app.product_images set is_default=false where product_id=${id}`;
      const [r] = await t`insert into app.product_images(product_id, is_default, storage_path, public_url, fuente, created_by) values (${id}, true, ${path}, ${pub(path)}, 'minecore', ${actor}) returning id`;
      return r.id;
    });
    return {
      foto_id: fid,
      url: pub(path)
    };
  }
  return null;
}
