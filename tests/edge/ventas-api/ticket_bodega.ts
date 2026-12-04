// b770: «Imprimir ticket de bodega» 57×102 (rollo izquierdo del Twin Turbo).
// El portal genera la página con MCLbl.bodega (el mismo PDF o PNG de la descarga local)
// y la manda en el trabajo. El servidor solo valida (PDF o PNG, una página, 102×57, tope de tamaño)
// y la guarda en labels. No arma campos ni redibuja el ticket.
// Permiso explícito ~prep.e.ticket_bodega=1 (apagado por defecto).
const PERM_TB = "~prep.e.ticket_bodega=1";
const MAX_TICKETS = 20;
const MAX_PAGE = 3_000_000;
const PT = 72 / 25.4;
const WANT_W = 102 * PT;
const WANT_H = 57 * PT;
const PT_TOL = 2;

export async function puedeTicketBodega(sql: any, actor: string) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false) return false;
  if (u.rol === "cliente" || u.rol === "proveedor") return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  return m.includes(PERM_TB);
}

function decodeB64(s: string): Uint8Array {
  let t = String(s || "").trim();
  if (/^data:/i.test(t)) t = t.replace(/^data:[^,]*,/, "");
  t = t.replace(/\s+/g, "");
  if (!t) throw new Error("Falta el PDF o la imagen del ticket.");
  if (t.length > Math.ceil(MAX_PAGE * 4 / 3) + 16) throw new Error("entrada_rechazada");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t)) throw new Error("entrada_rechazada");
  let bin: string;
  try {
    bin = atob(t);
  } catch (_e) {
    throw new Error("entrada_rechazada");
  }
  if (bin.length > MAX_PAGE) throw new Error("El ticket es demasiado grande.");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toB64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function kindOf(b: Uint8Array): "pdf" | "png" | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return "pdf";
  return null;
}

function pngSize(b: Uint8Array): { w: number; h: number } {
  if (b.length < 24) throw new Error("entrada_rechazada");
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const w = view.getUint32(16);
  const h = view.getUint32(20);
  if (!(w >= 200 && h >= 200 && w <= 4096 && h <= 4096)) throw new Error("La imagen del ticket no tiene un tamaño válido (102×57).");
  const ratio = w / h;
  const want = 102 / 57;
  if (Math.abs(ratio - want) / want > 0.02) throw new Error("La imagen del ticket no mide 102×57.");
  return { w, h };
}

function pdfInfo(b: Uint8Array): { pages: number; w: number; h: number } {
  const t = new TextDecoder("latin1").decode(b);
  if (/\/Encrypt\b/.test(t.slice(-8000))) throw new Error("entrada_rechazada");
  const pages = (t.match(/\/Type\s*\/Page(?![sA-Za-z])/g) || []).length;
  if (pages !== 1) throw new Error("El ticket debe ser un PDF de una sola página 102×57.");
  const boxes = [] as number[][];
  const rx = /\/MediaBox\s*\[\s*([0-9.+-]+)\s+([0-9.+-]+)\s+([0-9.+-]+)\s+([0-9.+-]+)\s*\]/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(t))) {
    const box = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (box.every((n) => Number.isFinite(n))) boxes.push(box);
  }
  if (!boxes.length) throw new Error("El PDF del ticket no tiene tamaño de página.");
  const ok = boxes.filter((box) => {
    const w = Math.abs(box[2] - box[0]), h = Math.abs(box[3] - box[1]);
    return Math.abs(w - WANT_W) <= PT_TOL && Math.abs(h - WANT_H) <= PT_TOL;
  });
  if (!ok.length) throw new Error("El ticket debe medir 102×57 mm.");
  const box = ok[0];
  return { pages, w: Math.abs(box[2] - box[0]), h: Math.abs(box[3] - box[1]) };
}

function validarPagina(b: any): { kind: "pdf" | "png"; b64: string } {
  const raw = b.pdf_b64 || b.png_b64 || b.page_b64;
  if (raw == null || raw === "") throw new Error("Falta el PDF o la imagen del ticket.");
  const bytes = decodeB64(String(raw));
  const kind = kindOf(bytes);
  if (!kind) throw new Error("El ticket solo puede ser PDF o PNG.");
  const hint = String(b.page_kind || (b.pdf_b64 ? "pdf" : b.png_b64 ? "png" : "")).toLowerCase();
  if (hint && hint !== kind) throw new Error("entrada_rechazada");
  if (kind === "pdf") pdfInfo(bytes);
  else pngSize(bytes);
  return { kind, b64: toB64(bytes) };
}

async function producto(sql: any, b: any) {
  const id = String(b.product_id || "");
  const sku = String(b.sku || "").trim();
  let p;
  if (/^[0-9a-f-]{36}$/i.test(id)) {
    [p] = await sql`select p.id, p.sku from app.products p where p.id=${id}::uuid`;
  } else if (sku) {
    [p] = await sql`select p.id, p.sku from app.products p where p.sku=${sku} limit 1`;
  }
  if (!p) throw new Error("Producto no encontrado.");
  return p;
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
    const p = await producto(sql, b);
    const page = validarPagina(b);
    const lab = {
      profile: "ticket_bodega",
      width_mm: 102,
      height_mm: 57,
      twin_turbo_roll: "Left",
      copies: 1,
      fields: { sku: String(p.sku || "") },
      page_kind: page.kind,
      page_b64: page.b64
    };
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
    const p = await producto(sql, b);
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
