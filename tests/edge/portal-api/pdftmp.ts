// @ts-nocheck
// b729 t2154u: PDF temporal privado para la app iOS (WKWebView no abre blob:).
// Sube con service role al bucket privado portal-tmp, devuelve URL firmada corta.
// Ruta {usuario}/{uuid}.pdf. Limpia archivos del mismo usuario de más de 24 h.
// Nunca registra el contenido del PDF.
const BUCKET = "portal-tmp";
const MAX_BYTES = 10 * 1024 * 1024;
const EXPIRES = 900;
const STALE_MS = 24 * 60 * 60 * 1000;
function sk() {
  return String(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "");
}
function sbUrl() {
  return String(Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
}
function userKey(u) {
  const s = String(u && u.u || "").trim().toUpperCase().replace(/[^A-Z0-9._-]/g, "_").slice(0, 40);
  return s || "user";
}
function b64ToBytes(s) {
  const clean = String(s || "").replace(/^data:application\/pdf;base64,/i, "").replace(/\s/g, "");
  if (!clean) throw new Error("PDF vacío");
  const bin = atob(clean);
  if (bin.length > MAX_BYTES) throw new Error("El PDF supera el límite de 10 MB");
  const out = new Uint8Array(bin.length);
  for(let i = 0; i < bin.length; i++)out[i] = bin.charCodeAt(i);
  return out;
}
function isPdf(bytes) {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}
function headers() {
  const k = sk();
  return {
    Authorization: "Bearer " + k,
    apikey: k
  };
}
async function storage(path, init) {
  const url = sbUrl();
  if (!url || !sk()) throw new Error("Almacenamiento no configurado");
  const r = await fetch(url + path, init);
  const txt = await r.text();
  let j = null;
  try {
    j = txt ? JSON.parse(txt) : null;
  } catch  {
    j = null;
  }
  if (!r.ok) {
    const msg = j && (j.error || j.message || j.msg) || "HTTP " + r.status;
    throw new Error(String(msg).slice(0, 180));
  }
  return j;
}
async function cleanup(prefix) {
  try {
    const listed = await storage("/storage/v1/object/list/" + BUCKET, {
      method: "POST",
      headers: {
        ...headers(),
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        prefix,
        limit: 100,
        sortBy: {
          column: "created_at",
          order: "asc"
        }
      })
    });
    const rows = Array.isArray(listed) ? listed : [];
    const now = Date.now();
    const stale = [];
    for (const x of rows){
      const name = String(x && x.name || "").replace(/^\/+/, "");
      if (!name || !/\.pdf$/i.test(name)) continue;
      const created = Date.parse(String(x.created_at || x.updated_at || "")) || 0;
      if (created && now - created > STALE_MS) stale.push(prefix + name);
    }
    // Si hay más de 20 vigentes, borra los más viejos (la lista ya viene ascendente).
    if (rows.length >= 20) {
      const fresh = rows.filter((x)=>{
        const name = String(x && x.name || "");
        const created = Date.parse(String(x.created_at || x.updated_at || "")) || 0;
        return name && !(created && Date.now() - created > STALE_MS);
      });
      const overflow = Math.max(0, fresh.length - 15);
      for(let i = 0; i < overflow; i++){
        const name = String(fresh[i].name || "").replace(/^\/+/, "");
        if (name) stale.push(prefix + name);
      }
    }
    const uniq = [
      ...new Set(stale)
    ];
    if (!uniq.length) return;
    await storage("/storage/v1/object/" + BUCKET, {
      method: "DELETE",
      headers: {
        ...headers(),
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        prefixes: uniq
      })
    });
  } catch  {
  /* la limpieza no debe impedir entregar el PDF nuevo */ }
}
export async function pdfTmp(b, u) {
  if (!u || !u.u) return {
    ok: false,
    error: "Sin sesión"
  };
  const bytes = b64ToBytes(b && b.pdf);
  if (!isPdf(bytes)) return {
    ok: false,
    error: "El archivo no es un PDF"
  };
  const prefix = userKey(u) + "/";
  const id = crypto.randomUUID();
  const path = prefix + id + ".pdf";
  await cleanup(prefix);
  const up = await fetch(sbUrl() + "/storage/v1/object/" + BUCKET + "/" + path, {
    method: "POST",
    headers: {
      ...headers(),
      "Content-Type": "application/pdf",
      "x-upsert": "false"
    },
    body: bytes
  });
  if (!up.ok) {
    const t = await up.text();
    let msg = "No se pudo guardar el PDF";
    try {
      const j = JSON.parse(t);
      msg = String(j.error || j.message || msg).slice(0, 180);
    } catch  {
    /* keep default */ }
    return {
      ok: false,
      error: msg
    };
  }
  const signed = await storage("/storage/v1/object/sign/" + BUCKET + "/" + path, {
    method: "POST",
    headers: {
      ...headers(),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      expiresIn: EXPIRES
    })
  });
  let rel = signed && (signed.signedURL || signed.signedUrl || signed.url) || "";
  rel = String(rel);
  if (!rel) return {
    ok: false,
    error: "No se pudo firmar el enlace"
  };
  if (!/^https?:/i.test(rel)) {
    if (!rel.startsWith("/")) rel = "/" + rel;
    if (!rel.startsWith("/storage/")) rel = "/storage/v1" + (rel.startsWith("/object/") ? rel : "/object/sign/" + BUCKET + "/" + path + (rel.startsWith("?") ? rel : ""));
    rel = sbUrl() + rel;
  }
  return {
    ok: true,
    url: rel,
    expires_in: EXPIRES
  };
}
