// Impresión remota Clientes. No llama a inFlow. No usa la credencial de servicio en el cliente.
// Permiso explícito ~prep.e.etiq=1. Un administrador sin ese interruptor no imprime.
const PERM = "~prep.e.etiq=1";
async function puedeTicketBodegaClaim(sql, actor) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false || u.rol === "cliente" || u.rol === "proveedor") return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  return m.includes("~prep.e.ticket_bodega=1");
}
const STALE_MS = 45000;
const STALE_DUP_MS = 60000; // b765/v477: duplicado de un trabajo terminado más viejo = clic nuevo
const PREP = /^(inventario|cotizaciones|picking|entrega)\+?$/;
const FINE = /^@(picking|entrega|inventario|ventas)=[123]$/;
export async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [
    ...new Uint8Array(d)
  ].map((b)=>b.toString(16).padStart(2, "0")).join("");
}
function rand(n, alphabet) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b)s += alphabet[x % alphabet.length];
  return s;
}
function fail(code) {
  const e = new Error(code);
  e.code = code;
  throw e;
}
function uuidOk(v) {
  return /^[0-9a-f-]{36}$/i.test(String(v || ""));
}
function entero(v, min, max) {
  const n = typeof v === "number" ? v : Number(String(v ?? "").trim());
  if (!Number.isInteger(n) || n < min || n > max) fail("entrada_rechazada");
  return n;
}
/* MD-50: Twin Turbo en bodega. IZQUIERDO=Bodega 57×102, DERECHO=Clientes 19×51.
   El puente CUPS actual ignora twin_turbo_roll; el puente Connect lo usa.
   Por defecto sigue siendo clientes (compatible). */
function perfilEtiq(profile) {
  const p = String(profile || "clientes").toLowerCase();
  if (p === "bodega") {
    return {
      profile: "bodega",
      width_mm: 102,
      height_mm: 57,
      twin_turbo_roll: "Left"
    };
  }
  if (p && p !== "clientes") fail("entrada_rechazada");
  return {
    profile: "clientes",
    width_mm: 51,
    height_mm: 19,
    paper: "30330",
    twin_turbo_roll: "Right"
  };
}
function etiqueta(nombre, sku, qty, ov, profile) {
  return {
    ...perfilEtiq(profile),
    copies: 1,
    fields: {
      nombre,
      sku,
      qty: String(qty),
      ov,
      barcode: sku
    }
  };
}
function repetir(lab, n) {
  const out = [];
  for(let i = 0; i < n; i++)out.push(JSON.parse(JSON.stringify(lab)));
  return out;
}
export async function puedeEtiq(sql, actor) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false) return false;
  if (u.rol === "cliente" || u.rol === "proveedor") return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  if (!m.includes(PERM)) return false;
  if (u.rol === "admin") return true;
  return m.some((x)=>PREP.test(x) || FINE.test(x));
}
async function labelsDe(sql, ovId) {
  const rows = await sql`select p.sku, coalesce(p.name, l.description, '') nombre, l.quantity::float qty
    from app.sales_order_lines l join app.products p on p.id=l.product_id
    where l.sales_order_id=${ovId}::uuid and not coalesce(l.is_discarded,false)
      and coalesce(p.item_type,'stockedProduct')<>'service' and l.quantity>0
    order by l.line_num`;
  return rows.map((r)=>({
      ...perfilEtiq("clientes"),
      copies: 1,
      fields: {
        nombre: String(r.nombre || ""),
        sku: String(r.sku || ""),
        qty: String(r.qty),
        ov: "",
        barcode: String(r.sku || "")
      }
    }));
}
function view(job) {
  return {
    id: job.id,
    ov_id: job.ov_id,
    order_number: job.order_number,
    status: job.status,
    intent: job.intent,
    reprint: job.intent === "reprint",
    cups_job_id: job.cups_job_id || null,
    physically_printed: false,
    labels: job.labels
  };
}
async function bridgeBeat(sql, id) {
  const [b] = await sql`select id, last_seen_at, printer_online, revoked_at from app.etiq_bridge where id=${id}`;
  if (!b || b.revoked_at) return null;
  const at = b.last_seen_at ? new Date(b.last_seen_at).getTime() : 0;
  return {
    id: b.id,
    fresh: Date.now() - at <= STALE_MS,
    printer_online: !!b.printer_online
  };
}
function pack(job, beat) {
  const bridge = beat && beat.fresh ? "conectado" : "desconectado";
  const printer = !beat || !beat.fresh ? "desconocida" : beat.printer_online ? "lista" : "offline";
  return {
    etiq: 1,
    physically_printed: false,
    bridge,
    printer,
    job: job ? view(job) : null
  };
}
/* b764: el panel pide «Enviadas a impresora N» con etiq_cuenta (desde b732) pero ninguna versión del
   servidor la aceptaba: portal-api respondía «Operación no válida». Solo lectura: cuenta etiquetas de
   Clientes/Bodega que CUPS aceptó (status accepted_by_cups), por OV o por producto (sku). */
async function cuenta(b, sql) {
  const ovId = String(b.ov_id || "");
  const prodId = String(b.product_id || "");
  let n = 0;
  if (uuidOk(ovId)) {
    const [r] = await sql`select coalesce(sum(coalesce((l->>'copies')::int, 1)), 0)::int n
      from app.etiq_jobs j, jsonb_array_elements(j.labels) l
      where j.ov_id=${ovId}::uuid and j.status='accepted_by_cups' and coalesce(j.kind,'label')='label'
        and coalesce(l->>'profile','clientes') <> 'hoja_destino'`;
    n = Number(r?.n || 0);
  } else if (uuidOk(prodId)) {
    const [p] = await sql`select sku from app.products where id=${prodId}::uuid`;
    if (p && p.sku) {
      const [r] = await sql`select coalesce(sum(coalesce((l->>'copies')::int, 1)), 0)::int n
        from app.etiq_jobs j, jsonb_array_elements(j.labels) l
        where j.status='accepted_by_cups' and coalesce(j.kind,'label')='label'
          and coalesce(l->>'profile','clientes') <> 'hoja_destino' and l->'fields'->>'sku'=${String(p.sku)}`;
      n = Number(r?.n || 0);
    }
  }
  return {
    etiq: 1,
    physically_printed: false,
    cuenta: "enviadas_a_impresora",
    enviadas: n
  };
}
export async function etiqUser(op, b, sql, actor) {
  if (!op.startsWith("etiq_")) return null;
  if (!await puedeEtiq(sql, actor)) fail("sin_permiso");
  if (op === "etiq_pair_begin") {
    const code = rand(12, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789");
    const hash = await sha256(code);
    await sql`insert into app.etiq_pair(code_hash, created_by, expires_at) values (${hash}, ${actor}, now() + interval '10 minutes')`;
    return {
      etiq: 1,
      physically_printed: false,
      code,
      expires_min: 10
    };
  }
  if (op === "etiq_revoke") {
    const id = String(b.bridge_id || "");
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) fail("entrada_rechazada");
    const r = await sql`update app.etiq_bridge set revoked_at=now() where id=${id} and revoked_at is null returning id`;
    return {
      etiq: 1,
      physically_printed: false,
      revoked: r.length
    };
  }
  if (op === "etiq_status") {
    const [job] = await sql`select * from app.etiq_jobs where id=${String(b.job_id || "")}::uuid`;
    if (!job) fail("ov_ajena");
    const beat = job.claimed_by ? await bridgeBeat(sql, job.claimed_by) : null;
    return pack(job, beat);
  }
  if (op === "etiq_enqueue" || op === "etiq_retry" || op === "etiq_reprint") return await enqueue(op, b, sql, actor);
  if (op === "etiq_cuenta") return await cuenta(b, sql);
  fail("op_desconocida");
}
async function enqueue(op, b, sql, actor) {
  const intent = op === "etiq_reprint" ? "reprint" : op === "etiq_retry" ? "retry" : "print";
  for (const k of [
    "url",
    "cmd",
    "shell",
    "cups_queue",
    "lp",
    "argv",
    "printer",
    "destination",
    "twin_turbo_roll",
    "roll",
    "printerName"
  ]){
    if (k in (b || {})) fail("entrada_rechazada");
  }
  /* profile opcional: solo "clientes" (defecto) o "bodega". El rollo lo asigna el servidor. */
  const profileJob = String(b.profile || "clientes").toLowerCase() === "bodega" ? "bodega" : (String(b.profile || "clientes").toLowerCase() === "clientes" || !b.profile ? "clientes" : null);
  if (profileJob == null) fail("entrada_rechazada");
  let key = String(b.idempotency_key || "");
  // t2190u: una clave larga (p.ej. «print:<uuid>:<sku|qty,…>» de una OV con ~12+ líneas) se rechazaba y la OV no imprimía.
  // Se acepta hasta 4000 y se reduce a un hash estable (misma clave → mismo hash → sigue siendo idempotente).
  if (!key || key.length > 4000) fail("entrada_rechazada");
  if (key.length > 200) key = "h:" + await sha256(key);
  /* b765/v477: clave vieja reutilizada por un portal antiguo (panel b764 y anteriores usan
     «print:<ov>:<huella>», fija por OV). Si el trabajo con esa clave ya terminó (accepted_by_cups /
     send_error / ambiguous) hace más de 60 s, es un clic nuevo: se usa una clave derivada
     «<clave>:redo:<id del anterior>» y se crea un trabajo nuevo. Si el derivado también terminó hace
     >60 s, se encadena. Reintentos de red del mismo clic (segundos) siguen devolviendo el duplicado. */
  for (let i = 0; i < 50; i++) {
    const [prev] = await sql`select *, extract(epoch from (now() - greatest(created_at, updated_at))) * 1000 as age_ms from app.etiq_jobs where requested_by=${actor} and idempotency_key=${key}`;
    if (!prev) break;
    const terminal = prev.status === "accepted_by_cups" || prev.status === "send_error" || prev.status === "ambiguous";
    const viejo = Number(prev.age_ms) > STALE_DUP_MS;
    if (intent !== "print" || !terminal || !viejo) {
      const beat = prev.claimed_by ? await bridgeBeat(sql, prev.claimed_by) : null;
      return {
        ...pack(prev, beat),
        duplicate: true
      };
    }
    key = key + ":redo:" + String(prev.id);
    if (key.length > 200) key = "h:" + await sha256(key);
  }
  if (intent === "print") {
    for (const k of [
      "sku",
      "nombre",
      "ov",
      "labels",
      "order_number"
    ]){
      if (k in (b || {})) fail("entrada_rechazada");
    }
    const suelto = !!(b.product_id || b.line_id || b.qty_etiqueta != null || b.copies != null);
    if (!suelto) {
      const id = String(b.ov_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) fail("ov_ajena");
      const [ov] = await sql`select id, order_number from app.sales_orders where id=${id}::uuid and not coalesce(is_cancelled,false)`;
      if (!ov) fail("ov_ajena");
      const labels = await labelsDe(sql, ov.id);
      if (!labels.length) fail("nada_que_imprimir");
      for (const lab of labels){
        lab.fields.ov = ov.order_number;
        if (profileJob === "bodega") Object.assign(lab, perfilEtiq("bodega"));
      }
      const [job] = await sql`insert into app.etiq_jobs(ov_id, order_number, requested_by, idempotency_key, intent, status, labels)
        values (${ov.id}, ${ov.order_number}, ${actor}, ${key}, 'print', 'queued', ${sql.json(labels)}) returning *`;
      return {
        ...pack(job, null),
        duplicate: false
      };
    }
    const copies = entero(b.copies == null ? 1 : b.copies, 1, 20);
    if (b.product_id && !b.ov_id && !b.line_id) {
      if (!uuidOk(b.product_id)) fail("entrada_rechazada");
      const qty = entero(b.qty_etiqueta == null ? 1 : b.qty_etiqueta, 1, 999);
      const [p] = await sql`select sku, coalesce(name,'') nombre from app.products where id=${String(b.product_id)}::uuid and coalesce(is_active,true) and coalesce(item_type,'stockedProduct')<>'service'`;
      if (!p || !p.sku) fail("nada_que_imprimir");
      const labels = repetir(etiqueta(String(p.nombre || ""), String(p.sku), qty, "", profileJob), copies);
      const [job] = await sql`insert into app.etiq_jobs(ov_id, order_number, requested_by, idempotency_key, intent, status, labels)
        values (${null}, ${""}, ${actor}, ${key}, 'print', 'queued', ${sql.json(labels)}) returning *`;
      return {
        ...pack(job, null),
        duplicate: false
      };
    }
    if (!uuidOk(b.ov_id) || !uuidOk(b.line_id) || b.product_id) fail("entrada_rechazada");
    const [row] = await sql`select o.id ov_id, o.order_number, p.sku, coalesce(p.name, l.description, '') nombre, l.quantity::float q
      from app.sales_order_lines l
      join app.sales_orders o on o.id=l.sales_order_id
      join app.products p on p.id=l.product_id
      where l.id=${String(b.line_id)}::uuid and o.id=${String(b.ov_id)}::uuid
        and not coalesce(o.is_cancelled,false) and not coalesce(l.is_discarded,false)
        and coalesce(p.item_type,'stockedProduct')<>'service' and l.quantity>0`;
    if (!row || !row.sku) fail("ov_ajena");
    const qty = entero(b.qty_etiqueta == null ? Math.max(1, Math.round(Number(row.q) || 1)) : b.qty_etiqueta, 1, 999);
    const labels = repetir(etiqueta(String(row.nombre || ""), String(row.sku), qty, String(row.order_number || ""), profileJob), copies);
    const [job] = await sql`insert into app.etiq_jobs(ov_id, order_number, requested_by, idempotency_key, intent, status, labels)
      values (${row.ov_id}, ${row.order_number}, ${actor}, ${key}, 'print', 'queued', ${sql.json(labels)}) returning *`;
    return {
      ...pack(job, null),
      duplicate: false
    };
  }
  const parentId = String(b.job_id || "");
  const [parent] = await sql`select * from app.etiq_jobs where id=${parentId}::uuid`;
  if (!parent || parent.kind && parent.kind !== "label") fail("ov_ajena"); // t1958: los PDF A4 no se reintentan por aquí
  if (!b.confirm) fail(intent === "retry" ? "confirma_reintento" : "confirma_reimpresion");
  if (intent === "retry") {
    if (parent.status === "accepted_by_cups") fail("no_reintento");
    const beat = parent.claimed_by ? await bridgeBeat(sql, parent.claimed_by) : null;
    const staleClaim = parent.status === "claimed" && !(beat && beat.fresh);
    if (!(parent.status === "ambiguous" || parent.status === "send_error" || staleClaim)) fail("no_reintento");
    if (staleClaim) await sql`update app.etiq_jobs set status='ambiguous', updated_at=now() where id=${parent.id}`;
  } else if (!(parent.status === "accepted_by_cups" || parent.status === "send_error" || parent.status === "ambiguous")) fail("no_reintento");
  const [job] = await sql`insert into app.etiq_jobs(ov_id, order_number, requested_by, idempotency_key, intent, status, labels, reprint_of, retry_of)
    values (${parent.ov_id}, ${parent.order_number}, ${actor}, ${key}, ${intent}, 'queued', ${sql.json(parent.labels)},
      ${intent === "reprint" ? parent.id : null}, ${intent === "retry" ? parent.id : null}) returning *`;
  return {
    ...pack(job, null),
    duplicate: false
  };
}
export async function etiqBridge(b, sql, bridge) {
  const op = String(b.op || "");
  if (op === "etiq_heartbeat") {
    const online = !!b.printer_online;
    const diag = String(b.cups_diag || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").slice(0, 12000);
    const q = String(b.cups_queue || "").trim();
    const qOk = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(q);
    if (diag) {
      if (qOk) await sql`update app.etiq_bridge set last_seen_at=now(), printer_online=${online}, cups_diag=${diag}, cups_diag_at=now(), cups_queue=${q} where id=${bridge.id}`;
      else await sql`update app.etiq_bridge set last_seen_at=now(), printer_online=${online}, cups_diag=${diag}, cups_diag_at=now() where id=${bridge.id}`;
    } else {
      await sql`update app.etiq_bridge set last_seen_at=now(), printer_online=${online} where id=${bridge.id}`;
    }
    return {
      etiq: 1,
      physically_printed: false,
      bridge: "conectado",
      printer: online ? "lista" : "offline",
      job: null
    };
  }
  if (op === "etiq_claim") {
    const beat = await bridgeBeat(sql, bridge.id);
    if (!beat || !beat.fresh) return {
      etiq: 1,
      physically_printed: false,
      held: "sin_latido",
      job: null,
      bridge: "desconectado",
      printer: "desconocida"
    };
    if (!beat.printer_online) return {
      etiq: 1,
      physically_printed: false,
      held: "impresora_offline",
      job: null,
      bridge: "conectado",
      printer: "offline"
    };
    const job = await sql.begin(async (tx)=>{
      const rows = await tx`select id from app.etiq_jobs where status='queued' and coalesce(kind,'label')='label' order by created_at for update skip locked limit 8`;
      for (const row of rows){
        const [j] = await tx`select * from app.etiq_jobs where id=${row.id}`;
        if (!await puedeEtiq(tx, j.requested_by)) {
          /* b769: un trabajo que solo trae tickets de bodega se entrega si su solicitante tiene ~prep.e.ticket_bodega=1. */
          const labs = Array.isArray(j.labels) ? j.labels : [];
          const soloTicket = labs.length > 0 && labs.every((l) => String((l && l.profile) || "").toLowerCase() === "ticket_bodega");
          if (!soloTicket || !await puedeTicketBodegaClaim(tx, j.requested_by)) continue;
        }
        const attempt = crypto.randomUUID();
        const [u] = await tx`update app.etiq_jobs set status='claimed', claimed_by=${bridge.id}, attempt_id=${attempt}::uuid, updated_at=now() where id=${j.id} and status='queued' returning *`;
        if (u) return u;
      }
      return null;
    });
    await sql`update app.etiq_bridge set last_seen_at=now(), printer_online=true where id=${bridge.id}`;
    return {
      ...pack(job, {
        fresh: true,
        printer_online: true
      }),
      attempt_id: job ? job.attempt_id : null
    };
  }
  if (op === "etiq_report") {
    const [job] = await sql`select * from app.etiq_jobs where id=${String(b.job_id || "")}::uuid`;
    if (!job || job.claimed_by !== bridge.id || String(job.attempt_id) !== String(b.attempt_id)) fail("intento_no_coincide");
    const outcome = String(b.outcome || "");
    /* b764: diagnóstico por trabajo: salida/código de lp que manda el puente, guardado en cups_state
       solo para etiquetas (kind label). Los PDF A4 usan cups_state para su propio avance. */
    const lpDetail = String(b.lp_detail || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").slice(0, 1500);
    const guardarLp = !!lpDetail && String(job.kind || "label") === "label";
    if (outcome === "printer_offline") {
      const [u] = await sql`update app.etiq_jobs set status='queued', claimed_by=null, attempt_id=null, updated_at=now() where id=${job.id} returning *`;
      await sql`update app.etiq_bridge set last_seen_at=now(), printer_online=false where id=${bridge.id}`;
      return pack(u, {
        fresh: true,
        printer_online: false
      });
    }
    if (outcome === "send_error") {
      const [u] = guardarLp
        ? await sql`update app.etiq_jobs set status='send_error', cups_job_id=null, cups_state=${lpDetail}, updated_at=now() where id=${job.id} returning *`
        : await sql`update app.etiq_jobs set status='send_error', cups_job_id=null, updated_at=now() where id=${job.id} returning *`;
      return pack(u, {
        fresh: true,
        printer_online: true
      });
    }
    const cups = String(b.cups_job_id || "");
    const cupsOk = /^[A-Za-z0-9_-]{1,80}$/.test(cups);
    if (outcome === "accepted" && cupsOk) {
      const [u] = guardarLp
        ? await sql`update app.etiq_jobs set status='accepted_by_cups', cups_job_id=${cups}, cups_state=${lpDetail}, updated_at=now() where id=${job.id} returning *`
        : await sql`update app.etiq_jobs set status='accepted_by_cups', cups_job_id=${cups}, updated_at=now() where id=${job.id} returning *`;
      return pack(u, {
        fresh: true,
        printer_online: true
      });
    }
    const [u] = guardarLp
      ? await sql`update app.etiq_jobs set status='ambiguous', cups_job_id=${cupsOk ? cups : null}, cups_state=${lpDetail}, updated_at=now() where id=${job.id} returning *`
      : await sql`update app.etiq_jobs set status='ambiguous', cups_job_id=${cupsOk ? cups : null}, updated_at=now() where id=${job.id} returning *`;
    return pack(u, {
      fresh: true,
      printer_online: true
    });
  }
  fail("op_desconocida");
}
export async function bridgeFromHeader(sql, token) {
  if (!token || token.length < 16) return null;
  const hash = await sha256(token);
  const [b] = await sql`select * from app.etiq_bridge where token_hash=${hash} and revoked_at is null`;
  return b || null;
}
export async function pairFinish(sql, code) {
  const raw = String(code || "").trim().toUpperCase();
  if (!/^[A-Z2-9]{12}$/.test(raw)) fail("entrada_rechazada");
  const hash = await sha256(raw);
  const token = rand(32, "abcdefghijklmnopqrstuvwxyz0123456789");
  const tokenHash = await sha256(token);
  const id = "br_" + rand(10, "abcdefghijklmnopqrstuvwxyz0123456789");
  const out = await sql.begin(async (tx)=>{
    const [p] = await tx`select * from app.etiq_pair where code_hash=${hash} for update`;
    if (!p || p.used_at || new Date(p.expires_at).getTime() < Date.now() || p.attempts >= 5) {
      if (p) await tx`update app.etiq_pair set attempts=attempts+1 where code_hash=${hash}`;
      return null;
    }
    await tx`update app.etiq_pair set used_at=now() where code_hash=${hash}`;
    await tx`insert into app.etiq_bridge(id, token_hash, created_by) values (${id}, ${tokenHash}, ${p.created_by})`;
    return {
      id
    };
  });
  if (!out) fail("codigo_invalido");
  return {
    etiq: 1,
    physically_printed: false,
    bridge_id: out.id,
    token
  };
}
