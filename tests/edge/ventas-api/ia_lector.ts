// ia_lector.ts — fallback Claude (PDF/imagen) cuando el parser fijo no saca líneas o las sumas no cuadran ±$0.05.
// Compartido: copiar este archivo a cada edge function que lo use. No imprime ni registra secretos.
export const IA_PERM = "~ia.lector_pdf=1";
export const IA_MODEL = "claude-sonnet-5-5";
export const IA_TOL = 0.05;
export const IA_PRICING = {
  "claude-sonnet-5-5": [
    2.0,
    10.0
  ],
  "claude-sonnet-5": [
    2.0,
    10.0
  ],
  "claude-haiku-5-5": [
    0.10,
    0.50
  ],
  "claude-opus-5-5": [
    4.0,
    20.0
  ],
  "claude-sonnet-4-5": [
    3.0,
    15.0
  ]
};
const WORKSPACE = Deno.env.get("ANTHROPIC_WORKSPACE_ID") || "wrkspc_01UJZ7rAxV8Rzb3WgkpnW4nJ";
const near = (a, b, t = IA_TOL)=>Math.abs(Number(a) - Number(b)) <= t + 1e-9;
const num = (x)=>{
  if (x == null || x === "") return null;
  if (typeof x === "number" && Number.isFinite(x)) return x;
  const n = Number(String(x).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
export async function iaEnabled(sql) {
  const [r] = await sql`select 1 as ok from app.portal_users where ${IA_PERM} = any(modulos) and coalesce(activo,true) limit 1`;
  return !!r;
}
/** true si hay ≥1 línea y subtotal/total/IVA cuadran ±$0.05. */ export function ocCuadra(oc) {
  const lineas = oc?.lineas || [];
  if (!lineas.length) return {
    ok: false,
    motivo: "sin líneas",
    suma_lineas: null
  };
  const suma = lineas.reduce((s, l)=>s + (Number(l.total) || 0), 0);
  const issues = [];
  if (oc.subtotal != null && !near(suma, oc.subtotal)) issues.push(`suma líneas ${suma.toFixed(2)} ≠ subtotal ${Number(oc.subtotal).toFixed(2)}`);
  if (oc.total != null && oc.subtotal != null) {
    const calc = Number(oc.subtotal) + (Number(oc.iva) || 0);
    if (!near(calc, oc.total)) issues.push(`subtotal+IVA ${calc.toFixed(2)} ≠ total ${Number(oc.total).toFixed(2)}`);
  } else if (oc.total != null && oc.subtotal == null && !near(suma, oc.total)) {
    issues.push(`suma líneas ${suma.toFixed(2)} ≠ total ${Number(oc.total).toFixed(2)}`);
  }
  if (oc.total != null && Number(oc.total) === 0 && suma > IA_TOL) issues.push("total 0 con líneas > 0");
  return {
    ok: !issues.length,
    motivo: issues.length ? issues.join("; ") : null,
    suma_lineas: Math.round(suma * 100) / 100
  };
}
export const OC_PROMPT = `Eres un extractor de órdenes de compra (OC) de clientes (p.ej. Kluane Drilling). Lee TODO el PDF adjunto y devuelve SOLO un objeto JSON válido (sin markdown, sin comentarios) con esta estructura exacta:
{
  "oc_numero": string,           // número de la OC, solo dígitos (p.ej. "4595")
  "fecha": "YYYY-MM-DD"|null,    // fecha de la orden o de la solicitud
  "cliente": string|null,        // razón social del cliente que emite la OC (no el proveedor)
  "lineas": [ {
    "n": number|null,
    "ref": string|null,          // código / referencia del cliente, une fragmentos (p.ej. "08.02.BAN.0005")
    "producto": string|null,     // descripción completa, une renglones partidos
    "cantidad": number,
    "unitario": number,
    "descuento": number,         // 0 si no hay
    "total": number
  } ],
  "subtotal": number|null,
  "iva": number|null,
  "total": number|null
}
Reglas: números como JSON numbers con punto decimal (convierte "4,316.8000" a 4316.8). Copia los montos tal como están impresos; NO recalcules ni corrijas. No confundas "Total Descuento" con el total de la OC. Si un campo no existe, usa null (descuento 0).`;
function b64(u8) {
  let s = "";
  for(let i = 0; i < u8.length; i += 0x8000)s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function parseJson(text) {
  let t = String(text || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try {
    return JSON.parse(t);
  } catch  {
    const m = t.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("respuesta sin JSON");
    return JSON.parse(m[0]);
  }
}
function costoUsd(model, usage) {
  const [pin, pout] = IA_PRICING[model] || [
    2.0,
    10.0
  ];
  const tin = Number(usage?.input_tokens || 0);
  const tout = Number(usage?.output_tokens || 0);
  return Math.round(tin * pin + tout * pout) / 1e6;
}
export function normalizarOc(j, fallbackNumero) {
  const lineas = (j?.lineas || []).map((l, i)=>({
      n: num(l.n) ?? i + 1,
      ref: l.ref ? String(l.ref).replace(/\s+/g, "") : null,
      producto: l.producto || l.descripcion || l.codigo || null,
      cantidad: num(l.cantidad),
      unitario: num(l.unitario ?? l.precio_unitario),
      descuento: num(l.descuento) ?? 0,
      total: num(l.total ?? l.total_linea)
    })).filter((l)=>l.cantidad != null && l.total != null);
  let oc_numero = j?.oc_numero != null ? String(j.oc_numero).replace(/\D+/g, "") : "";
  if (!oc_numero && fallbackNumero) oc_numero = String(fallbackNumero).replace(/\D+/g, "");
  return {
    oc_numero: oc_numero || null,
    fecha: j?.fecha || null,
    cliente: j?.cliente || null,
    subtotal: num(j?.subtotal),
    iva: num(j?.iva),
    total: num(j?.total),
    lineas
  };
}
export async function logIa(sql, row) {
  if (!sql) return null;
  const [r] = await sql`insert into app.ia_lector_log ${sql({
    documento: row.documento,
    fuente: row.fuente || "oc-cliente-mail",
    modelo: row.modelo || null,
    tokens_in: row.tokens_in ?? null,
    tokens_out: row.tokens_out ?? null,
    tokens_cache: row.tokens_cache ?? null,
    costo_usd: row.costo_usd ?? null,
    resultado: row.resultado,
    detalle: row.detalle == null ? null : sql.json(row.detalle),
    message_id: row.message_id || null,
    oc_numero: row.oc_numero || null,
    actor: row.actor || "oc-cliente-mail"
  })} returning id`;
  return r?.id ?? null;
}
export async function llamarClaudePdf(bytes, prompt, model = IA_MODEL, mime = "application/pdf") {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return {
    j: null,
    text: "",
    modelo: model,
    usage: {},
    err: "sin ANTHROPIC_API_KEY"
  };
  const isXml = /xml/i.test(mime || "");
  const content = isXml ? [
    {
      type: "text",
      text: "Documento XML:\n\n" + new TextDecoder().decode(bytes).slice(0, 200000) + "\n\n" + prompt
    }
  ] : [
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: b64(bytes)
      }
    },
    {
      type: "text",
      text: prompt
    }
  ];
  const body = {
    model,
    max_tokens: 8000,
    messages: [
      {
        role: "user",
        content
      }
    ]
  };
  const headers = {
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
    "content-type": "application/json"
  };
  if (WORKSPACE) headers["anthropic-workspace-id"] = WORKSPACE;
  let err = null;
  for(let attempt = 0; attempt < 3; attempt++){
    try {
      const ctl = new AbortController();
      const to = setTimeout(()=>ctl.abort(), 110000);
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: ctl.signal,
        headers,
        body: JSON.stringify(body)
      });
      clearTimeout(to);
      const j = await r.json().catch(()=>null);
      if (!r.ok) {
        err = `HTTP ${r.status} ${j?.error?.type || ""}: ${String(j?.error?.message || "").slice(0, 160)}`;
        if (r.status === 401 || r.status === 403) break;
        if ([
          429,
          500,
          502,
          503,
          529
        ].includes(r.status)) {
          await new Promise((res)=>setTimeout(res, 2 ** attempt * 1500));
          continue;
        }
        break;
      }
      const text = (j?.content || []).map((c)=>c.text || "").join("");
      return {
        j: parseJson(text),
        text,
        modelo: j?.model || model,
        usage: j?.usage || {},
        err: null
      };
    } catch (e) {
      err = "fetch: " + String(e.message || e).slice(0, 160);
    }
  }
  return {
    j: null,
    text: "",
    modelo: model,
    usage: {},
    err
  };
}
/** Llama a Claude, normaliza, valida sumas ±$0.05 y registra el uso. */ export async function leerOcConIa(sql, opts) {
  const r = await llamarClaudePdf(opts.bytes, OC_PROMPT, IA_MODEL);
  const costo = r.err ? null : costoUsd(r.modelo, r.usage);
  if (r.err || !r.j) {
    const log_id = await logIa(sql, {
      documento: opts.documento,
      modelo: r.modelo,
      resultado: "error",
      tokens_in: r.usage?.input_tokens,
      tokens_out: r.usage?.output_tokens,
      tokens_cache: r.usage?.cache_read_input_tokens,
      costo_usd: costo,
      detalle: {
        error: r.err || "sin JSON"
      },
      message_id: opts.message_id,
      oc_numero: opts.fallbackNumero || null
    });
    return {
      ok: false,
      data: null,
      motivo: r.err || "sin JSON",
      modelo: r.modelo,
      costo_usd: costo,
      log_id
    };
  }
  const data = normalizarOc(r.j, opts.fallbackNumero);
  const v = ocCuadra(data);
  const resultado = !data.lineas.length ? "sin_lineas" : v.ok ? "ok" : "no_cuadra";
  const log_id = await logIa(sql, {
    documento: opts.documento,
    modelo: r.modelo,
    resultado,
    tokens_in: r.usage?.input_tokens,
    tokens_out: r.usage?.output_tokens,
    tokens_cache: r.usage?.cache_read_input_tokens,
    costo_usd: costo,
    detalle: {
      oc: data,
      validacion: v,
      usage: r.usage
    },
    message_id: opts.message_id,
    oc_numero: data.oc_numero
  });
  return {
    ok: resultado === "ok",
    data,
    motivo: v.motivo,
    modelo: r.modelo,
    costo_usd: costo,
    log_id
  };
}
export async function cerrarAvisoError(sql, messageId, actor) {
  await sql`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${actor}
    where tipo='oc_cliente_error' and ref=${"OCERR" + messageId} and estado='abierto'`;
}
export const FAC_PROMPT = `Eres un extractor de facturas electrónicas de venta (RIDE SRI de Ecuador) emitidas por MINECORE S.A.S. Lee TODO el PDF o XML y devuelve SOLO un objeto JSON válido (sin markdown, sin comentarios) con esta estructura exacta:
{
  "factura": string|null,          // "001-001-000001341" (establecimiento-punto-secuencial)
  "autorizacion": string|null,     // 49 dígitos si aparece
  "fecha_emision": "YYYY-MM-DD"|null,
  "fecha_autorizacion": "YYYY-MM-DD"|null,
  "so_number": string|null,        // ORDEN DE VENTA (p.ej. MCOR-SO-001297 o MCOR-SO-001266-1); conserva sufijos de división
  "total": number|null,            // VALOR TOTAL
  "plazo_dias": number|null,
  "ruc_emisor": string|null,
  "cliente": string|null,
  "ruc_cliente": string|null,
  "anulada": boolean
}
Reglas: números como JSON numbers con punto decimal. Normaliza la orden de venta a MCOR-SO-###### más sufijos -N si existen; no tomes una fecha como sufijo. Copia los montos tal como están impresos; NO recalcules. Si un campo no existe, usa null. anulada es true solo si el documento dice ANULADA.`;
export function normalizarFac(j) {
  const so0 = String(j?.so_number || "").trim().toUpperCase();
  const m = so0.match(/MCOR[\s\-\u2010-\u2015_.]*S\s*[O0][\s\-\u2010-\u2015_.]*(\d{4,7})((?:\s*[\-\u2010-\u2015]\s*\d{1,2})*)/);
  const so = m ? "MCOR-SO-" + m[1].padStart(6, "0") + (m[2].match(/\d{1,2}/g) || []).map((n)=>"-" + Number(n)).join("") : so0 || null;
  const fac = String(j?.factura || "").replace(/\s+/g, "");
  const facOk = /^\d{3}-\d{3}-\d{7,9}$/.test(fac) ? fac : fac || null;
  return {
    factura: facOk,
    autorizacion: j?.autorizacion ? String(j.autorizacion).replace(/\D/g, "") || null : null,
    fecha_emision: j?.fecha_emision || null,
    fecha_autorizacion: j?.fecha_autorizacion || null,
    so_number: so,
    total: num(j?.total),
    plazo_dias: num(j?.plazo_dias) == null ? null : Math.round(Number(num(j?.plazo_dias))),
    ruc_emisor: j?.ruc_emisor ? String(j.ruc_emisor).replace(/\D/g, "") || null : null,
    cliente: j?.cliente || null,
    ruc_cliente: j?.ruc_cliente ? String(j.ruc_cliente).replace(/\D/g, "") || null : null,
    anulada: !!j?.anulada
  };
}
export async function leerFacConIa(sql, opts) {
  const r = await llamarClaudePdf(opts.bytes, FAC_PROMPT, IA_MODEL, opts.mime || "application/pdf");
  const costo = r.err ? null : costoUsd(r.modelo, r.usage);
  if (r.err || !r.j) {
    const log_id = await logIa(sql, {
      documento: opts.documento,
      fuente: "fac_ingest",
      modelo: r.modelo,
      resultado: "error",
      tokens_in: r.usage?.input_tokens,
      tokens_out: r.usage?.output_tokens,
      tokens_cache: r.usage?.cache_read_input_tokens,
      costo_usd: costo,
      detalle: {
        error: r.err || "sin JSON"
      },
      message_id: opts.message_id,
      actor: "fac_ingest"
    });
    return {
      ok: false,
      data: null,
      motivo: r.err || "sin JSON",
      modelo: r.modelo,
      costo_usd: costo,
      log_id
    };
  }
  const data = normalizarFac(r.j);
  const falta = [
    !data.factura && "número de factura",
    !data.so_number && "ORDEN DE VENTA",
    data.total == null && "total"
  ].filter(Boolean);
  const resultado = falta.length ? "sin_lineas" : "ok";
  const log_id = await logIa(sql, {
    documento: opts.documento,
    fuente: "fac_ingest",
    modelo: r.modelo,
    resultado,
    tokens_in: r.usage?.input_tokens,
    tokens_out: r.usage?.output_tokens,
    tokens_cache: r.usage?.cache_read_input_tokens,
    costo_usd: costo,
    detalle: {
      fac: data,
      falta,
      usage: r.usage
    },
    message_id: opts.message_id,
    oc_numero: data.factura,
    actor: "fac_ingest"
  });
  return {
    ok: !falta.length,
    data,
    motivo: falta.length ? "IA no sacó: " + falta.join(", ") : null,
    modelo: r.modelo,
    costo_usd: costo,
    log_id
  };
}
