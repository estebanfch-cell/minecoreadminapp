// b769: «Imprimir ticket de bodega» 57×102 (rollo izquierdo del Twin Turbo) por el puente CUPS.
// Permiso explícito ~prep.e.ticket_bodega=1 (apagado por defecto). El servidor arma los datos del ticket con
// los mismos campos que «🏷 Etiqueta bodega» del portal (MCLbl.datos): nombre, sku, barcode, línea,
// marca (nombre corto, arriba a la derecha) y código del proveedor (línea de OC más reciente con código; si no, vendor_item_code),
// abajo: categoría contable a la izquierda y subcategoría (código contable) a la derecha, ambas con prefijo, como la foto de EFCH.
// El puente cups-tt-769 dibuja el perfil "ticket_bodega" en la misma página y giro que la hoja de destino.
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import QR from "npm:qrcode@1.5.4";

const PERM_TB = "~prep.e.ticket_bodega=1";
const MAX_TICKETS = 20;

export async function puedeTicketBodega(sql: any, actor: string) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false) return false;
  if (u.rol === "cliente" || u.rol === "proveedor") return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  return m.includes(PERM_TB);
}

function b64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function fotoPng(url: string) {
  if (!url || !/^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\//.test(url)) return "";
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(url, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return "";
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length > 12 * 1024 * 1024) return "";
    let im = await Image.decode(bytes);
    const k = Math.min(1, 420 / Math.max(im.width, im.height));
    if (k < 1) im = im.resize(Math.max(1, Math.round(im.width * k)), Math.max(1, Math.round(im.height * k)));
    let minx = im.width, miny = im.height, maxx = 0, maxy = 0;
    for (let y = 1; y <= im.height; y++) {
      for (let x = 1; x <= im.width; x++) {
        const [rr, gg, bb, aa] = Image.colorToRGBA(im.getPixelAt(x, y));
        const a = aa / 255;
        const l = (0.299 * rr + 0.587 * gg + 0.114 * bb) * a + 255 * (1 - a);
        const dark = l < 120;
        im.setPixelAt(x, y, dark ? Image.rgbaToColor(0, 0, 0, 255) : Image.rgbaToColor(255, 255, 255, 255));
        if (dark) {
          if (x < minx) minx = x;
          if (x > maxx) maxx = x;
          if (y < miny) miny = y;
          if (y > maxy) maxy = y;
        }
      }
    }
    if (maxx >= minx && maxy >= miny) {
      const pad = 8;
      const x0 = Math.max(1, minx - pad), y0 = Math.max(1, miny - pad);
      const x1 = Math.min(im.width, maxx + pad), y1 = Math.min(im.height, maxy + pad);
      im = im.clone().crop(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    }
    return b64(await im.encode(1));
  } catch (_e) {
    return "";
  }
}

function qrRows(text: string) {
  try {
    const q = QR.create(String(text || ""), { errorCorrectionLevel: "M" });
    const n = q.modules.size;
    const rows: string[] = [];
    for (let y = 0; y < n; y++) {
      let r = "";
      for (let x = 0; x < n; x++) r += q.modules.get(x, y) ? "1" : "0";
      rows.push(r);
    }
    return rows;
  } catch (_e) {
    return [];
  }
}

async function producto(sql: any, b: any) {
  const id = String(b.product_id || "");
  const sku = String(b.sku || "").trim();
  let p;
  if (/^[0-9a-f-]{36}$/i.test(id)) {
    [p] = await sql`select p.id, p.sku, p.name, p.linea, p.marca, p.categoria_contable, p.codigo_contable,
      (select b9.barcode from app.product_barcodes b9 where b9.product_id=p.id order by b9.line_num limit 1) barcode, v.img
      from app.products p left join app.v_inventario_portal v on v."productId"=p.id where p.id=${id}::uuid`;
  } else if (sku) {
    [p] = await sql`select p.id, p.sku, p.name, p.linea, p.marca, p.categoria_contable, p.codigo_contable,
      (select b9.barcode from app.product_barcodes b9 where b9.product_id=p.id order by b9.line_num limit 1) barcode, v.img
      from app.products p left join app.v_inventario_portal v on v."productId"=p.id where p.sku=${sku} limit 1`;
  }
  if (!p) throw new Error("Producto no encontrado.");
  /* Código del proveedor: el de la línea de orden de compra más reciente que tenga código (p.ej. GG1279675 en MCOR-PO-000136);
     si ninguna lo tiene, app.product_vendors.vendor_item_code. Nunca la razón social. */
  const [po] = await sql`select l.vendor_item_code from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id
    where l.product_id=${p.id} and coalesce(o.is_cancelled,false)=false and nullif(trim(l.vendor_item_code),'') is not null
    order by o.order_date desc nulls last, l.line_num desc limit 1`;
  let cod = String(po?.vendor_item_code || "").trim();
  if (!cod) {
    const [pv] = await sql`select pv.vendor_item_code from app.product_vendors pv left join app.vendors v on v.inflow_id=pv.vendor_inflow_id or v.id=pv.vendor_inflow_id
      where pv.product_id=${p.id} and nullif(trim(pv.vendor_item_code),'') is not null order by v.name limit 1`;
    cod = String(pv?.vendor_item_code || "").trim();
  }
  return { p, cod };
}

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function ticketBodegaUser(op: string, b: any, sql: any, actor: string) {
  if (!op.startsWith("ticket_bodega_")) return null;
  if (!await puedeTicketBodega(sql, actor)) {
    const e: any = new Error("Tu usuario no tiene permiso para «Imprimir ticket de bodega». Pídelo en Administración → Usuarios.");
    e.code = "sin_permiso";
    throw e;
  }
  for (const k of ["url", "cmd", "shell", "cups_queue", "lp", "argv", "printer", "destination", "twin_turbo_roll", "roll", "printerName", "labels", "labelXml", "printParamsXml", "foto_png", "qr"]) {
    if (k in (b || {})) throw new Error("entrada_rechazada");
  }
  if (op === "ticket_bodega_enqueue") {
    const copies = Math.max(1, Math.min(MAX_TICKETS, parseInt(String(b.copies ?? 1), 10) || 1));
    const { p, cod } = await producto(sql, b);
    const foto = await fotoPng(String(p.img || ""));
    const fields: any = {
      nombre: String(p.name || ""),
      sku: String(p.sku || ""),
      barcode: String(p.barcode || ""),
      linea: String(p.linea || ""),
      marca: String(p.marca || ""),
      cod_prov: cod,
      cat_contable: String(p.categoria_contable || ""),
      codigo_contable: String(p.codigo_contable || ""),
      qr: qrRows(String(p.sku || "")),
      foto_png: foto
    };
    const lab = { profile: "ticket_bodega", width_mm: 102, height_mm: 57, twin_turbo_roll: "Left", copies: 1, fields };
    const labels = [];
    for (let i = 0; i < copies; i++) labels.push(JSON.parse(JSON.stringify(lab)));
    let key = String(b.idempotency_key || "");
    if (!key || key.length > 4000) key = "tb:" + p.id + ":" + copies + ":" + Date.now();
    if (key.length > 200) key = "tb:" + await sha(key);
    const [prev] = await sql`select * from app.etiq_jobs where requested_by=${actor} and idempotency_key=${key}`;
    if (prev) return { ticket_bodega: 1, job: vista(prev), duplicate: true };
    const [job] = await sql`insert into app.etiq_jobs(ov_id, order_number, requested_by, idempotency_key, intent, status, labels)
      values (null, ${String(p.sku || "")}, ${actor}, ${key}, 'print', 'queued', ${sql.json(labels)}) returning *`;
    return { ticket_bodega: 1, job: vista(job), duplicate: false };
  }
  if (op === "ticket_bodega_status") {
    const id = String(b.job_id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("entrada_rechazada");
    const [job] = await sql`select * from app.etiq_jobs where id=${id}::uuid and requested_by=${actor}`;
    if (!job) throw new Error("Trabajo no encontrado.");
    return { ticket_bodega: 1, job: vista(job) };
  }
  if (op === "ticket_bodega_cuenta") {
    /* Mismo criterio que etiq_cuenta: cuenta etiquetas de trabajos que CUPS aceptó (accepted_by_cups). */
    const { p } = await producto(sql, b);
    const [r] = await sql`select coalesce(sum(coalesce((l->>'copies')::int, 1)), 0)::int n
      from app.etiq_jobs j, jsonb_array_elements(j.labels) l
      where j.status='accepted_by_cups' and coalesce(j.kind,'label')='label'
        and l->>'profile'='ticket_bodega' and l->'fields'->>'sku'=${String(p.sku || "")}`;
    return { ticket_bodega: 1, cuenta: "enviadas_a_impresora", enviadas: Number(r?.n || 0), sku: p.sku };
  }
  throw new Error("op desconocida: " + op);
}

function vista(job: any) {
  return { id: job.id, status: job.status, cups_job_id: job.cups_job_id || null, n: Array.isArray(job.labels) ? job.labels.length : 0 };
}
