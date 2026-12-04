// ventas-api v458 t2184u (solicitud previa no bloquea tras desfacturar o re-guardar facturar_el) / t2181u/t2182u (auto-envío de TODA SO con facturar_el >= 2026-12-01, sin flag) / t2179u (guarda Manuelito + requested_by = quien programó) / t2177u/t2178u: envío automático a facturar en la fecha «Facturar el»
// (fin de semana → siguiente lunes). Reutiliza el mismo camino que «Solicitar factura»
// (PDF imprimible + plantilla WhatsApp a EFCH + app.wa_conta_outbox). No crea un
// segundo envío a Conta. origen=automatico|manual en el outbox (t2178u).
const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const BUCKET = "inflow";
export const AUTO_PERM = "~ov.e.auto_facturar=1";
export const ORIGEN_MANUAL = "manual";
export const ORIGEN_AUTO = "automatico";
// Corte del backlog anterior (oct/nov): el cron no automanda facturar_el anteriores
// hasta que EFCH decida. Las fechas >= este corte (hoy y futuras) sí salen solas, sin re-guardar.
export const AUTO_CORTE = "2026-12-01";
export const ACTOR_DEFECTO = "EFCH";
const EFCH_WA = "593997263425";
const PNID_DEF = "1344007645465048";
const WABA_DEF = "2058725978847832";
function ymd(d) {
  if (!d) return "";
  const s = String(d).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}
function parseYmd(s) {
  const t = ymd(s);
  if (!t) return null;
  const [Y, M, D] = t.split("-").map(Number);
  return new Date(Y, M - 1, D);
}
function fmtYmd(dt) {
  const p = (n)=>String(n).padStart(2, "0");
  return dt.getFullYear() + "-" + p(dt.getMonth() + 1) + "-" + p(dt.getDate());
}
function addDays(dt, n) {
  const x = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + n);
  return x;
}
// Hook de feriados de Ecuador: pasar un Set de 'YYYY-MM-DD' para saltarlos.
// No se activa (feriados = null) hasta que EFCH lo pida.
export function siguienteDiaLaborable(iso, feriados = null) {
  const dt = parseYmd(iso);
  if (!dt) return "";
  let d = dt;
  for(let i = 0; i < 16; i++){
    const dow = d.getDay(); // 0=dom, 6=sáb
    const key = fmtYmd(d);
    const finde = dow === 0 || dow === 6;
    const feriado = feriados && feriados.has(key);
    if (!finde && !feriado) return key;
    d = addDays(d, 1);
  }
  return fmtYmd(d);
}
// Día en que el cron (lun–vie 08:00 ECT) realmente enviará esta fecha.
// Si la fecha (ya corrida al laborable) ya pasó o es hoy después de las 08:00, cae en el siguiente run.
export function proximoEnvio(iso, hoyIso, horaEct = "08:00", feriados = null) {
  const target = siguienteDiaLaborable(iso, feriados);
  const hoy = ymd(hoyIso) || fmtYmd(new Date());
  const runHoy = siguienteDiaLaborable(hoy, feriados);
  const hm = String(horaEct || "08:00");
  const [h, m] = hm.split(":").map((x)=>parseInt(x, 10) || 0);
  const now = new Date();
  const minsNow = now.getHours() * 60 + now.getMinutes();
  const minsRun = h * 60 + m;
  const hoyEsLaborable = runHoy === hoy;
  let nextRun = runHoy;
  if (!hoyEsLaborable) nextRun = runHoy;
  else if (minsNow >= minsRun) nextRun = siguienteDiaLaborable(fmtYmd(addDays(parseYmd(hoy), 1)), feriados);
  else nextRun = hoy;
  return target && target > nextRun ? target : nextRun;
}
export function etiquetaEnvio(iso) {
  const dt = parseYmd(iso);
  if (!dt) return "";
  const dias = [
    "dom",
    "lun",
    "mar",
    "mié",
    "jue",
    "vie",
    "sáb"
  ];
  const meses = [
    "ene",
    "feb",
    "mar",
    "abr",
    "may",
    "jun",
    "jul",
    "ago",
    "sep",
    "oct",
    "nov",
    "dic"
  ];
  return "Se enviará a facturar el " + dias[dt.getDay()] + " " + dt.getDate() + " " + meses[dt.getMonth()];
}
export function usuarioAutorizadoFacturar(nombre) {
  const n = String(nombre || "").trim().toLowerCase();
  return n === "efch" || n === "mpinto90";
}
export function esPruebaFacturar(actor, soNumber) {
  return /^test_/i.test(String(actor || "")) || /test|zzqa|mcor-so-t\d/i.test(String(soNumber || ""));
}
export async function actorTieneAuto(sql, actor) {
  const [u] = await sql`select modulos from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  const m = Array.isArray(u?.modulos) ? u.modulos.map(String) : [];
  return m.includes(AUTO_PERM);
}
// Qué poner en auto_enviar_factura al guardar una fecha. null = no tocar la columna.
export async function autoFlagAlGuardar(sql, actor, fel) {
  if (!ymd(fel)) return false;
  return await actorTieneAuto(sql, actor) ? true : null;
}
async function signOne(path, secs = 7 * 86400) {
  const r = await fetch(`${SB}/storage/v1/object/sign/${BUCKET}`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + SK,
      apikey: SK,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      expiresIn: secs,
      paths: [
        path
      ]
    })
  });
  const j = await r.json().catch(()=>[]);
  const x = Array.isArray(j) ? j.find((row)=>row && row.path === path && row.signedURL) : null;
  return x ? SB + "/storage/v1" + x.signedURL : "";
}
async function plantillaFacturar(tok, waba) {
  let TPL = "";
  for (const nm of [
    "facturar_ov",
    "solicitud_factura_orden",
    "solicitar_factura"
  ]){
    const tj = await (await fetch(`https://graph.facebook.com/v21.0/${waba}/message_templates?name=${nm}&fields=name,status`, {
      headers: {
        Authorization: "Bearer " + tok
      }
    })).json().catch(()=>({}));
    if ((tj?.data || []).some((x)=>x.name === nm && x.status === "APPROVED")) {
      TPL = nm;
      break;
    }
  }
  return TPL;
}
// Mismo camino que op save+sol_factura: sube el PDF, manda la plantilla a EFCH, escribe wa_conta_outbox.
// dry=true: no llama a WhatsApp, no escribe outbox, no sube el PDF. Solo valida y reporta.
export async function solicitarFacturaConta(sql, { so, bytes, actor, facturar_el, origen, dry }) {
  const FEL = ymd(facturar_el);
  const org = origen === ORIGEN_AUTO ? ORIGEN_AUTO : ORIGEN_MANUAL;
  if (!so || so.is_quote) throw new Error("Orden de venta no existe");
  if (!bytes || bytes.length < 500 || bytes.length > 15e6) throw new Error("PDF inválido");
  // Nunca encolar a Manuelito una prueba, un dry-run o un actor que él no acepta.
  if (esPruebaFacturar(actor, so.order_number)) {
    if (dry) {
      return {
        dry: true,
        so_id: so.id,
        so_number: so.order_number,
        bytes: bytes.length,
        origen: org,
        requested_by: actor || null,
        facturar_el: FEL || null,
        would_send: false,
        razon: "prueba"
      };
    }
    throw new Error("No se envía a facturar una prueba");
  }
  if (!usuarioAutorizadoFacturar(actor)) {
    if (dry) {
      return {
        dry: true,
        so_id: so.id,
        so_number: so.order_number,
        bytes: bytes.length,
        origen: org,
        requested_by: actor || null,
        facturar_el: FEL || null,
        would_send: false,
        razon: "usuario_no_autorizado"
      };
    }
    throw new Error("Usuario no autorizado para enviar a facturar: " + String(actor || ""));
  }
  if (dry) {
    return {
      dry: true,
      so_id: so.id,
      so_number: so.order_number,
      bytes: bytes.length,
      origen: org,
      requested_by: actor,
      facturar_el: FEL || null,
      would_send: true
    };
  }
  const TOK = Deno.env.get("WA_TOKEN") || "", PNID = Deno.env.get("WA_PHONE_NUMBER_ID") || PNID_DEF, WABA = Deno.env.get("WA_WABA_ID") || WABA_DEF;
  if (!TOK) throw new Error("WhatsApp no configurado en el servidor (falta WA_TOKEN)");
  const TPL = await plantillaFacturar(TOK, WABA);
  if (!TPL) throw new Error("La plantilla de WhatsApp aún no está aprobada por Meta");
  const path = `wa_conta/${so.order_number}/${Date.now()}.pdf`;
  const up = await fetch(`${SB}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + SK,
      apikey: SK,
      "Content-Type": "application/pdf",
      "x-upsert": "true"
    },
    body: bytes
  });
  if (!up.ok) throw new Error("Storage " + up.status);
  const url = await signOne(path, 7 * 86400);
  if (!url) throw new Error("No se pudo firmar el PDF");
  const fname = "Orden de venta " + so.order_number + (FEL ? " · facturar el " + FEL : "") + ".pdf";
  const wr = await fetch(`https://graph.facebook.com/v21.0/${PNID}/messages`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + TOK,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: EFCH_WA,
      type: "template",
      template: {
        name: TPL,
        language: {
          code: "es"
        },
        components: [
          {
            type: "header",
            parameters: [
              {
                type: "document",
                document: {
                  link: url,
                  filename: fname
                }
              }
            ]
          },
          {
            type: "body",
            parameters: [
              {
                type: "text",
                text: so.order_number
              }
            ]
          }
        ]
      }
    })
  });
  const wj = await wr.json().catch(()=>({}));
  const mid = wj?.messages?.[0]?.id || null;
  const rowBase = {
    so_id: so.id,
    so_number: so.order_number,
    pdf_url: url,
    pdf_path: path,
    requested_by: actor,
    origen: org
  };
  if (!wr.ok || !mid) {
    const er = String(wj?.error?.message || "HTTP " + wr.status).slice(0, 300);
    await sql`insert into app.wa_conta_outbox ${sql({
      ...rowBase,
      status: "error",
      error: "WhatsApp a EFCH: " + er
    })}`;
    throw new Error("No se pudo enviar por WhatsApp: " + er);
  }
  const [row] = await sql`insert into app.wa_conta_outbox ${sql({
    ...rowBase,
    wa_message_id: mid,
    status: "pending"
  })} returning id, status, requested_at, origen`;
  await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, ${"solicitar_factura"}, ${"sales_orders"}, ${so.id}, ${sql.json({
    outbox: row.id,
    wa: mid,
    origen: org
  })})`;
  return row;
}
export async function runAutoFacturar(sql, opts) {
  const actor = String(opts?.actor || "cron").slice(0, 60);
  const dry = opts?.dry === true;
  const limit = Math.min(Math.max(Number(opts?.limit) || 30, 1), 80);
  const hoy = ymd(opts?.hoy) || fmtYmd(new Date());
  const corte = ymd(opts?.corte) || AUTO_CORTE;
  const feriados = null; // hook presente en siguienteDiaLaborable; no se activa
  const getDoc = opts.getDoc;
  const pdfOV = opts.pdfOV;
  const guardConsig = opts.guardConsig;
  if (siguienteDiaLaborable(hoy, feriados) !== hoy && !opts?.forzar) {
    return {
      ok: true,
      skipped: "fin_de_semana",
      hoy,
      enviados: [],
      omitidos: []
    };
  }
  const candAll = await sql`
    select s.id, s.order_number, s.facturar_el::text facturar_el, s.is_quote, s.is_cancelled, s.is_invoiced, s.factura_sri,
           s.auto_enviar_factura_por
    from app.sales_orders s
    where s.facturar_el is not null
      and s.facturar_el >= ${corte}::date
      and not coalesce(s.is_quote,false)
      and not coalesce(s.is_cancelled,false)
      and not coalesce(s.is_invoiced,false)
      and coalesce(trim(s.factura_sri),'')=''
      and app.siguiente_dia_laborable(s.facturar_el, false) <= ${hoy}::date
    order by s.facturar_el, s.order_number
    limit ${limit}`;
  const solo = Array.isArray(opts?.solo) ? opts.solo.map((x)=>String(x || "").trim()).filter(Boolean) : [];
  const allow = solo.length ? new Set(solo) : null;
  const enviados = [], omitidos = [];
  const cand = allow ? candAll.filter((s)=>allow.has(s.order_number)) : candAll;
  for (const so of cand){
    const [ya] = await sql`select id, status, origen from app.wa_conta_outbox
      where (so_id=${so.id} or so_number=${so.order_number}) and coalesce(status,'')<>'error'
        and requested_at > coalesce(app.wa_conta_reinicio_solicitud(${so.id}), '-infinity'::timestamptz)
      order by requested_at desc nulls last, id desc limit 1`;
    if (ya) {
      if (!dry) await sql`update app.sales_orders set auto_enviar_factura=false, auto_enviar_factura_por=null where id=${so.id} and auto_enviar_factura`;
      omitidos.push({
        id: so.id,
        order_number: so.order_number,
        razon: "ya_solicitada",
        outbox: ya.id,
        origen: ya.origen || null
      });
      continue;
    }
    const por = String(so.auto_enviar_factura_por || "").trim();
    const who = usuarioAutorizadoFacturar(por) ? por : ACTOR_DEFECTO;
    try {
      if (guardConsig) await guardConsig(so.id);
      if (!getDoc || !pdfOV) throw new Error("Falta generador de PDF");
      const doc = await getDoc(so);
      const bytes = await pdfOV(doc);
      const row = await solicitarFacturaConta(sql, {
        so,
        bytes,
        actor: who,
        facturar_el: so.facturar_el,
        origen: ORIGEN_AUTO,
        dry
      });
      if (!dry) await sql`update app.sales_orders set auto_enviar_factura=false, auto_enviar_factura_por=null where id=${so.id} and auto_enviar_factura`;
      enviados.push({
        id: so.id,
        order_number: so.order_number,
        outbox: row?.id || null,
        dry: !!dry,
        origen: ORIGEN_AUTO,
        requested_by: who,
        bytes: row?.bytes || null,
        would_send: row?.would_send ?? !dry
      });
    } catch (e) {
      omitidos.push({
        id: so.id,
        order_number: so.order_number,
        razon: "error",
        error: String(e?.message || e).slice(0, 300)
      });
      if (!dry) {
        await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, ${"auto_facturar_error"}, ${"sales_orders"}, ${so.id}, ${sql.json({
          error: String(e?.message || e).slice(0, 300)
        })})`.catch(()=>null);
      }
    }
  }
  return {
    ok: true,
    hoy,
    dry,
    corte,
    enviados,
    omitidos,
    candidatos: cand.length
  };
}
