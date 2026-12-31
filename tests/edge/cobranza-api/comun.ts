// MD-55 Etapa 2 — utilidades compartidas (cobranza-api y cxc-buzon). Nunca imprime secretos.
import postgres from "npm:postgres@3.4.4";
let __P = null;
export const db = ()=>__P ??= postgres(String(Deno.env.get("SUPABASE_DB_URL") || "").replace(/:5432\//, ":6543/"), {
    prepare: false,
    types: {
      fecha: {
        to: 1082,
        from: [
          1082
        ],
        serialize: (x)=>x,
        parse: (x)=>x
      }
    },
    max: 1,
    idle_timeout: 5,
    max_lifetime: 120,
    connect_timeout: 10
  });
export const SB = Deno.env.get("SUPABASE_URL") || "";
export const SHEETS = Deno.env.get("SHEETS_SECRET") || "";
export const SYNC = Deno.env.get("SYNC_SECRET") || "";
export const ROLLBACK = "__MD55_DRY_ROLLBACK__";
export const DEF = {
  activo: false,
  pasos_habilitados: [],
  umbral_sin_respuesta: 3,
  enlaces_listos: false,
  actas_listas: false,
  acuse_activo: false,
  buzon_activo: false,
  whatsapp_activo: false,
  base_url_enlaces: "https://portal.minecore.ec",
  dias_habiles_fecha_limite: 5,
  token_dias: 30,
  fecha_max_dias: 60,
  plan_min_cuotas: 2,
  plan_max_cuotas: 12,
  plan_tasa_ref: 0,
  plan_primera_max_dias: 45,
  buzon_dias: 7
};
export async function cfg() {
  const [r] = await db()`select v from app.settings where k='cxc_escalera'`;
  return {
    ...DEF,
    ...r?.v || {}
  };
}
export const hoyEC = ()=>new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
export const addDays = (iso, n)=>{
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export function addMonths(iso, k) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + k, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}
const MESES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre"
];
export const fechaEs = (iso)=>{
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return `${d} de ${MESES[m - 1]} de ${y}`;
};
export const money = (n)=>"$" + Number(n || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
export const r2 = (n)=>Math.round((Number(n) + Number.EPSILON) * 100) / 100;
/** Amortización francesa (cuota fija). tasa = % anual; 0 => capital en partes iguales. */ export function amortizar(monto, cuotas, tasaAnual, primera) {
  const i = Number(tasaAnual || 0) / 12 / 100, n = cuotas, P = r2(monto);
  const cuota = i > 0 ? r2(P * i / (1 - Math.pow(1 + i, -n))) : r2(P / n);
  let saldo = P;
  const filas = [];
  for(let k = 1; k <= n; k++){
    const interes = r2(saldo * i);
    let capital = r2(cuota - interes);
    let c = cuota;
    if (k === n) {
      capital = r2(saldo);
      c = r2(capital + interes);
    }
    saldo = r2(saldo - capital);
    filas.push({
      n: k,
      fecha: addMonths(primera, k - 1),
      cuota: c,
      interes,
      capital,
      saldo
    });
  }
  return {
    monto: P,
    cuotas: n,
    tasa_anual: Number(tasaAnual || 0),
    cuota,
    total_a_pagar: r2(filas.reduce((s, f)=>s + f.cuota, 0)),
    total_interes: r2(filas.reduce((s, f)=>s + f.interes, 0)),
    filas
  };
}
export async function sha256hex(s) {
  return [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))
  ].map((b)=>b.toString(16).padStart(2, "0")).join("");
}
/** Cartera (misma fuente que el portal): ventas-api server-to-server. */ export async function ventas(body) {
  const r = await fetch(SB + "/functions/v1/ventas-api", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sheets-secret": SHEETS
    },
    body: JSON.stringify({
      actor: "cobranza-api",
      ...body
    })
  });
  return await r.json();
}
export const FIRMA = "Óscar Valle\nEncargado de Cobranzas\nMinecore S.A.S.\ncobranzas@minecore.ec";
export const htmlDe = (txt)=>"<div style='font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222'>" + txt.split("\n\n").map((b)=>"<p style='margin:0 0 12px'>" + b.split("\n").map((l)=>l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")).join("<br>") + "</p>").join("") + "</div>";
/** Envía un correo de cobranza SOLO si acuse_activo=true. Si no, queda 'retenido'. Siempre registra en app.cxc_correos_salida. */ export async function correoSalida(tx, c, o) {
  const [row] = await tx`insert into app.cxc_correos_salida(solicitud_id,cliente,tipo,para,asunto,cuerpo,reply_msg_id,estado,motivo)
    values (${o.solicitud_id ?? null},${o.cliente},${o.tipo},${o.para || null},${o.asunto},${o.cuerpo},${o.reply_msg_id ?? null},'retenido',${c.acuse_activo ? "pendiente de envío" : "acuse_activo=false"}) returning id`;
  return row.id;
}
/** Despacho real (llamar SOLO fuera de transacción y SOLO con acuse_activo=true). */ export async function despachar(c, id) {
  if (!c.acuse_activo) return {
    ok: false,
    motivo: "acuse_activo=false"
  };
  const [m] = await db()`select * from app.cxc_correos_salida where id=${id} and estado='retenido'`;
  if (!m || !m.para) return {
    ok: false,
    motivo: "sin destinatario"
  };
  const tok = Deno.env.get("MC_MAILER_TOKEN") || "";
  const body = {
    token: tok,
    mode: m.reply_msg_id ? "reply" : "send",
    subject: m.asunto,
    from: "cobranzas@minecore.ec",
    replyTo: "cobranzas@minecore.ec",
    fromName: "Óscar Valle — Cobranzas Minecore",
    firma: "ninguna",
    htmlBody: htmlDe(m.cuerpo),
    plainBody: m.cuerpo,
    attachments: [],
    cc: [],
    bcc: [],
    to: m.reply_msg_id ? [] : String(m.para).split(/[,;]/).map((x)=>x.trim()).filter(Boolean)
  };
  if (m.reply_msg_id) body.replyToMessageId = m.reply_msg_id;
  let res = {};
  try {
    res = await (await fetch(SB + "/functions/v1/mailer-api", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    })).json();
  } catch (e) {
    res = {
      ok: false,
      error: String(e)
    };
  }
  await db()`update app.cxc_correos_salida set estado=${res.ok ? "enviado" : "error"}, enviado_at=${res.ok ? new Date() : null}, motivo=${res.ok ? null : String(res.error || "error").slice(0, 200)} where id=${id}`;
  return {
    ok: !!res.ok
  };
}
export async function aviso(tx, tipo, texto, ref) {
  const [ya] = await tx`select id from app.avisos where ref=${ref} and tipo=${tipo} and estado='abierto' limit 1`;
  if (ya) {
    await tx`update app.avisos set texto=${texto} where id=${ya.id}`;
    return ya.id;
  }
  const [r] = await tx`insert into app.avisos(tipo,texto,destino,ref,para,estado) values (${tipo},${texto},'vcxc',${ref},'admin','abierto') returning id`;
  return r.id;
}
