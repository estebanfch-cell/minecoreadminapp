import { SQL_DEV_DUP } from "./devdup.ts";
import { dupContenedores, mensajeDup } from "./corrupto.ts";
import { isDry as isDryR547 } from './dryguard.ts';
import { mcRound, MC_TOL } from './round.ts';
// ventas-api v484 (b775+: informe de pendientes del servidor normaliza la fecha del grupo)
// ventas-api v483 (b775: PDF de OV del servidor = mismo helper de descuento que la cotización del portal: precio unitario tachado + «Precio c/desc.»; fecha «Sat Dec 05» → «Dec 5, 2026»)
// ventas-api v482 (b774: al editar, la versión es obligatoria; 0 o ausente ya no se salta el chequeo de conflicto)
// ventas-api v481 (b773: save no llama actorTieneAuto/sql externo dentro de sql.begin; evita deadlock con postgres.js max:1 al editar una OV con «Facturar el», p. ej. MCOR-SO-001333)
// ventas-api v480 (b772: retenciones a proveedor = pago RETENCIÓN de la OC, pendiente si no tiene N° de comprobante; dash_cfo: Caja a 30 días con total «recibido»/«cartera normal», retenciones pendientes y posibles retenciones sin registrar). // ventas-api v479 (b770: ticket de bodega = PDF/PNG de MCLbl.bodega en el trabajo; el servidor solo valida, no arma campos). // ventas-api v478 (b769: ticket de bodega remoto, armado de campos en el servidor). // ventas-api v468 (t2219u: al aplicar una factura Migo/WhatsApp se borra el caché del dashboard para que «Facturado» del mismo día no quede en $0). v467 (t2212u/t2213u MD-48: stk_buscar cuenta stock serializado; stk_series lista series del origen con nombre de antena Starlink desde app.antenas, sin inventar nombres; filtro por cliente en alquiler según sububicación/antena). Base v466.
// ventas-api v458 (t2184u: solicitud vigente solo si es posterior al desfacturado/cambio de fecha; t2181u/t2182u: auto-envío de toda SO con facturar_el >= 2026-12-01, sin flag; t2179u: requested_by = quien programó, no cron; t2177u/t2178u: envío automático a facturar en la fecha «Facturar el», fin de semana→lunes 08:00 ECT; origen manual/automático en wa_conta_outbox). Base v454.
// ventas-api v447 (t2112u: Entregas lista órdenes preparadas sin filtro de 120d por order_date; orden y fecha de envío Preparar→Entregas) — Cotizaciones y Órdenes de Venta con Supabase como base principal (app.sales_orders & cía.).
// Auth: header x-sheets-secret (solo AdminAPI/Apps Script, que valida sesión y roles y manda actor/rol).
// Escritura: Supabase primero → app.so_outbox → espejo a inFlow.
// Emisor REAL solo para cotizaciones (crear/editar con lectura de vuelta). Interruptor: env VENTAS_EMISOR=real
// (sin valor ⇒ apagado: lo encolado queda 'pendiente'/'simulado' con la petición exacta, NUNCA llama a inFlow).
import postgres from "npm:postgres@3.4.4";
let __SQLP = null; // b349-pool: UN pool por isolate, pooler en modo transacción (multiplexa; prepare:false). Locks solo xact.
const __sqlShared = ()=>__SQLP ??= postgres(String(Deno.env.get("SUPABASE_DB_URL") || "").replace(/:5432\//, ":6543/"), {
    prepare: false,
    max: 1,
    idle_timeout: 5,
    max_lifetime: 120,
    connect_timeout: 10
  });
import { recepcionEspejo } from "./recmirror.ts"; // r565
import { inflowApagado, INFLOW_APAGADO_MSG, inflowOffSync } from "./corte.ts"; // b361-corte / b550
import { manuf } from "./manuf.ts";
import { compras } from "./compras.ts";
import { stock } from "./stock.ts";
import { conteos } from "./conteos.ts";
import { roles } from "./roles.ts"; // b592 roles de pago (~rp.admin/~rp.conta/~rp.ver)
import { historial } from "./hist.ts"; // b589 historial + actas (~hist.e.actas)
import { prepick } from "./prepickSql.ts"; // b583 Pre-preparar (~prep.e.prepick)
import { convertirEnCotizacion } from "./convertToQuote.ts"; // t2048u Convertir en cotización
import { aplicarFechaConversion, auditFechas } from "./fechaConv.ts"; // t2097u fecha de conversión
import { solicitarFacturaConta, runAutoFacturar, actorTieneAuto, ORIGEN_MANUAL } from "./auto_facturar.ts"; // t2177u auto-facturar
import { exigirVersion } from "./version.ts"; // b774: versión obligatoria al editar
import { customFieldsSinFactura } from "./dupinv.ts"; // t2069u Duplicar sin factura
import { entregas } from "./entregas.ts"; // b353
import { consig } from "./consig.ts";
import { antenas, antenasBot } from "./antenas.ts"; // r494
import { maestros } from "./maestros.ts";
import { cxcDigest } from "./digest.ts"; // b552s
import { normSRI } from "./sri.ts";
import { agent, botsInbox } from "./agent.ts";
import { makeEmisor, moduloOn } from "./emisor.ts";
import { splitBase, siguienteHermano } from "./splitnum.ts";
import { listarAdjuntos, guardarAdjunto, eliminarAdjunto } from "./adjuntos.ts";
import { archivos } from "./archivos.ts";
import { ppSiPuede } from "./preparado.ts"; // t2092u Preparado por
import { cfg } from "./cfg.ts";
import { reportes, cartera } from "./reportes.ts";
import { historialPagos } from "./pagos_hist.ts"; // r578
import { cxcCfg } from "./cxccfg.ts";
import { credito } from "./credito.ts";
import { planPagos as planPagosOp, planCuotas } from "./plan.ts"; // r563
import { cancelar as cancelarOp, restockLocal, pushRestockInflow, revertPending, cancelPlan, aviso as avisoCancel, restockAjuste } from "./cancelar.ts"; // r564 r566
import { precot } from "./precot.ts"; // b433 pre-cotizaciones en Supabase
import { reoMotor } from "./reorden.ts"; // b362-reo
import { dash, home } from "./dash.ts";
import { migo } from "./migo.ts"; // t2129u Utilidad real (Migo) ~dash.e.utilidad_real
import { puedePrepPend, clasificar, planListo } from "./prep.ts"; // b556
import { etiqUser, etiqBridge, bridgeFromHeader, pairFinish, sha256 } from "./etiq.ts";
import { ticketBodegaUser, puedeTicketBodega } from "./ticket_bodega.ts"; // b769 ticket de bodega remoto
import { docUser, docBridge, docPairFinish, docSenderSubmit, MAX_BYTES as DOC_MAX } from "./docprint.ts"; // t1958 A4 remoto
// b435: número siguiente sin consumir (misma fórmula que app.doc_next, sin update)
async function peekNum(q, tipo) {
  const [r] = await q`select c.prefijo||lpad(greatest(c.siguiente, app.doc_num_max(c.tipo,c.prefijo,c.sufijo)+1, 1)::text, c.digitos, '0')||c.sufijo n from app.doc_numbering c where c.tipo=${tipo}`;
  return String(r?.n || "");
}
// b435: ¿es un número con formato automático (prefijo+dígitos+sufijo) que ya está ocupado? => sugerencia vieja, usar el contador
async function esAutoTomado(q, tipo, cust) {
  const [c] = await q`select prefijo, sufijo, digitos from app.doc_numbering where tipo=${tipo}`;
  if (!c) return false;
  const esc = (x)=>String(x || "").toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp("^" + esc(c.prefijo) + "\\d+" + esc(c.sufijo) + "$").test(cust)) return false;
  const [d] = await q`select 1 from app.sales_orders where upper(order_number)=${cust} union all select 1 from app.document_numbers where upper(number)=${cust} limit 1`;
  return !!d;
}
// --- espejo puntual inFlow → inflow.* (misma lógica que inflow-sync) para reflejar al instante una orden ---
const _val = (r, s)=>typeof s === "function" ? s(r) : r[s];
const _conv = (v, t)=>{
  if (v === undefined || v === null || v === "") return null;
  if (t === "j") return JSON.stringify(v);
  if (t === "n") {
    const x = typeof v === "object" ? v.standardQuantity ?? v.cost ?? null : v;
    return x === null || x === "" ? null : String(x);
  }
  if (t === "i") return Number.isFinite(+v) ? Math.trunc(+v) : null;
  if (t === "ta") return Array.isArray(v) ? v : null;
  if (t === "u") return /^[0-9a-f-]{36}$/i.test(String(v)) ? v : null;
  return v;
};
// inflow-cleanup F3: inFlow cerrado; ya no existe espejo inflow.* ni cliente API.
async function pullPO(_sql, _inflowId) {
  throw new Error(INFLOW_APAGADO_MSG);
}
async function pullOrder(_sql, _inflowId) {
  throw new Error(INFLOW_APAGADO_MSG);
}
// Interruptores del emisor real: VENTAS_EMISOR_OPS = "quote,convert,cancel" (o VENTAS_EMISOR=real ⇒ quote)
// y VENTAS_EMISOR_CLIENTES = lista de customerId de inFlow permitidos (vacío ⇒ todos).
function emisorOk(kind, customerInflowId) {
  if (inflowOffSync()) return false; // b550: tras el corte nada va a inFlow
  const ops = String(Deno.env.get("VENTAS_EMISOR_OPS") || "").split(",").map((x)=>x.trim());
  const on = ops.includes(kind) || kind === "quote" && (Deno.env.get("VENTAS_EMISOR") === "real" || Deno.env.get("VENTAS_EMISOR_QUOTE_OFF") !== "1"); // b271
  if (!on) return false;
  if (kind === "quote" && Deno.env.get("VENTAS_EMISOR_QUOTE_OFF") !== "1") return true; // b271: quote para TODOS los clientes
  const cl = String(Deno.env.get("VENTAS_EMISOR_CLIENTES") || "").split(",").map((x)=>x.trim()).filter(Boolean);
  return !cl.length || cl.includes("*") || !!customerInflowId && cl.includes(customerInflowId);
}
const IB = "https://cloudapi.inflowinventory.com/" + (Deno.env.get("INFLOW_COMPANY_ID") || "");
let IVA = 15; // b292: se lee de app.tax_schemes (predeterminado) en cada request
// b325: raíz y ruta de división salen del número (MCOR-SO-001044-4-4-1 → raíz MCOR-SO-001044, ruta 4-4-1), para que un número personalizado quede en su grupo
const rootOf = (n)=>{
  const m = String(n || "").trim().toUpperCase().match(/^([A-Z]+-[A-Z]+-\d+)(?:-\d+)*$/);
  return m ? m[1] : String(n || "").trim();
};
const splitOf = (n)=>{
  const m = String(n || "").trim().toUpperCase().match(/^[A-Z]+-[A-Z]+-\d+-((?:\d+-)*\d+)$/);
  return m ? m[1] : null;
};
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
const sleep = (ms)=>new Promise((r)=>setTimeout(r, ms));
const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const BUCKET = "inflow";
// ===== b435: plazos de entrega por línea (cotización → OV → partes) =====
// Lee la entrega de una línea: primero el jsonb `entrega` (partes), si no el texto `plazo_entrega` ("5 und. · 7-10 días + 5 und. · 30-40 días").
function entPartes(l) {
  const q = Number(l.quantity) || 0;
  const e = l.entrega && typeof l.entrega === "object" ? l.entrega : null;
  const P = (e?.partes || []).filter((x)=>x && Number(x.cantidad) > 0).map((x)=>({
      cantidad: Number(x.cantidad),
      plazo: String(x.plazo || "Por confirmar")
    }));
  if (P.length >= 2) return P;
  const t = String(l.plazo_entrega || "").trim();
  if (/\d+\s*und\./i.test(t)) {
    const out = [];
    for (const seg of t.split(/\s\+\s/)){
      const m = seg.match(/^\s*(\d+(?:[.,]\d+)?)\s*und\.\s*(?:·\s*)?(.*)$/i);
      if (!m) continue;
      let pz = m[2].trim().replace(/\s*\(\d+\s*por ensamblar\)\s*/i, "").trim();
      if (/^inmediat/i.test(pz) || !pz) pz = "Inmediato";
      out.push({
        cantidad: Number(m[1].replace(",", ".")),
        plazo: pz
      });
    }
    if (out.length && Math.abs(out.reduce((a, x)=>a + x.cantidad, 0) - q) < 1e-6) return out;
  }
  if (e?.manual && Number(e.ahora) > 0 && Number(e.ahora) < q) return [
    {
      cantidad: Number(e.ahora),
      plazo: "Inmediato"
    },
    {
      cantidad: q - Number(e.ahora),
      plazo: String(e.plazo || "Por confirmar")
    }
  ];
  return [
    {
      cantidad: q,
      plazo: String(e?.plazo || t || "Por confirmar")
    }
  ];
}
function entDias(pz) {
  const t = String(pz || "");
  if (/^inmediat/i.test(t)) return 0;
  if (/ensamblar/i.test(t)) return 1;
  const m = t.match(/(\d+)\s*(?:-\s*(\d+))?\s*(d[ií]as|semanas?)/i);
  if (!m) return 9999;
  const n = Number(m[2] || m[1]);
  return /semana/i.test(m[3]) ? n * 5 : n;
}
function entArmar(P) {
  const M = {};
  const L = [];
  for (const x of P){
    if (!(x.cantidad > 0)) continue;
    if (M[x.plazo]) M[x.plazo].cantidad += x.cantidad;
    else {
      M[x.plazo] = {
        cantidad: x.cantidad,
        plazo: x.plazo
      };
      L.push(M[x.plazo]);
    }
  }
  if (!L.length) return {
    entrega: null,
    texto: null
  };
  if (L.length === 1) return {
    entrega: {
      plazo: /^inmediat/i.test(L[0].plazo) && !/ensamblar/i.test(L[0].plazo) ? "Inmediato" : L[0].plazo
    },
    texto: /^inmediat/i.test(L[0].plazo) && !/ensamblar/i.test(L[0].plazo) ? "Inmediata" : L[0].plazo
  };
  return {
    entrega: {
      partes: L,
      plazo: L[L.length - 1].plazo
    },
    texto: L.map((x)=>x.cantidad + " und. · " + x.plazo).join(" + ")
  };
}
// Reparte la entrega de una línea: `queda` unidades se quedan (las de plazo más corto), el resto se va a la parte nueva.
function entRepartir(l, queda) {
  const P = entPartes(l).slice().sort((a, b)=>entDias(a.plazo) - entDias(b.plazo));
  const K = [], V = [];
  let r = queda;
  for (const x of P){
    const k = Math.max(0, Math.min(r, x.cantidad));
    if (k > 0) K.push({
      cantidad: k,
      plazo: x.plazo
    });
    if (x.cantidad - k > 0) V.push({
      cantidad: x.cantidad - k,
      plazo: x.plazo
    });
    r -= k;
  }
  return {
    queda: entArmar(K),
    va: entArmar(V)
  };
}
// b435: Dashboard liviano. lite:true quita las listas largas (≈860 KB → ≈150 KB); parte:'det' devuelve solo esas listas para cargarlas después.
function dashParte(d, b) {
  if (!d || typeof d !== "object") return d;
  const ex = d.extras || {}, P = ex.productos || {}, I = ex.inventario || {}, SQ = d.stockQuedado || {};
  if (b.parte === "det") return {
    det: true,
    stockQuedado: {
      items: SQ.items || []
    },
    extras: {
      productos: {
        abcItems: P.abcItems || null,
        ranks: P.ranks || {}
      },
      inventario: {
        stockBajo: I.stockBajo || null
      }
    },
    cache: d.cache,
    ms: d.ms
  };
  if (!b.lite) return d;
  const ranks = {};
  for (const k of Object.keys(P.ranks || {}))ranks[k] = (P.ranks[k] || []).slice(0, 10);
  return {
    ...d,
    _lite: true,
    stockQuedado: {
      ...SQ,
      items: []
    },
    extras: {
      ...ex,
      productos: {
        ...P,
        ranks,
        abcItems: null
      },
      inventario: {
        ...I,
        stockBajo: I.stockBajo ? {
          ...I.stockBajo,
          lista: []
        } : I.stockBajo
      }
    }
  };
}
const sinR = (x)=>typeof x === "string" ? x.replace(/rumi\s*/gi, "").trim() : x; // nunca mostrar ese nombre en la UI
async function signPaths(paths, secs = 43200) {
  const uniq = [
    ...new Set(paths.filter(Boolean))
  ];
  const out = {};
  for(let i = 0; i < uniq.length; i += 500){
    const r = await fetch(`${SB}/storage/v1/object/sign/${BUCKET}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + SK,
        apikey: SK,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        expiresIn: secs,
        paths: uniq.slice(i, i + 500)
      })
    });
    const j = await r.json().catch(()=>[]);
    if (Array.isArray(j)) {
      for (const x of j)if (x.signedURL && x.path) out[x.path] = SB + "/storage/v1" + x.signedURL;
    }
  }
  // b516: las fotos subidas en Minecore viven solo en el bucket público «fotos» (no en «inflow»): fallback a su URL pública
  for (const p of uniq)if (!out[p] && /^products\//.test(p)) out[p] = `${SB}/storage/v1/object/public/fotos/${p}`;
  return out;
}
async function inflow(method, path, body) {
  if (await inflowApagado()) throw new Error(INFLOW_APAGADO_MSG); // b361-corte
  for(let a = 0;; a++){
    const r = await fetch(IB + path, {
      method,
      headers: {
        Authorization: "Bearer " + Deno.env.get("INFLOW_API_KEY"),
        Accept: "application/json;version=2026-09-29",
        "Content-Type": "application/json"
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if ((r.status === 429 || r.status >= 500) && a < 4) {
      await sleep(1500 * 2 ** a);
      continue;
    }
    const t = await r.text();
    if (!r.ok) throw new Error(`inFlow ${r.status} ${method} ${path}: ${t.slice(0, 400)}`);
    try {
      return JSON.parse(t);
    } catch  {
      return {};
    }
  }
}
Deno.serve(async (req)=>{
  await inflowApagado().catch(()=>null); // b550: calienta inflowOffSync
  const cronOk = req.headers.get("x-sync-secret") && req.headers.get("x-sync-secret") === Deno.env.get("SYNC_SECRET");
  const AGT = Deno.env.get("AGENT_SECRE_TOKEN") || "";
  const BOT = Deno.env.get("AGENT_BOTS_TOKEN") || "";
  const self = async (body)=>(await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/ventas-api", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-sheets-secret": Deno.env.get("SHEETS_SECRET")
      },
      body: JSON.stringify(body)
    })).json();
  if (req.method === "POST" && BOT.length >= 32 && req.headers.get("x-bots-token") === BOT) {
    const b = await req.json().catch(()=>({}));
    const sql = __sqlShared();
    try {
      return Response.json({
        ok: true,
        ...await antenasBot(b, sql, String(b.bot_id || "")) ?? await botsInbox(b, sql, {
          self
        })
      });
    } catch (e) {
      return Response.json({
        ok: false,
        error: String(e?.message || e)
      });
    } finally{
    /* b349-pool: no se cierra (pool compartido) */ }
  }
  if (req.method === "POST" && AGT.length >= 32 && req.headers.get("x-agent-token") === AGT) {
    const b = await req.json().catch(()=>({}));
    const sql = __sqlShared();
    try {
      return Response.json({
        ok: true,
        ...await agent(b, sql, {
          self,
          inflow,
          pullOrder,
          pullPO
        })
      });
    } catch (e) {
      return Response.json({
        ok: false,
        error: String(e?.message || e)
      });
    } finally{
    /* b349-pool: no se cierra (pool compartido) */ }
  }
  if (req.method === "POST" && req.headers.get("x-etiq-bridge")) {
    const sqlB = __sqlShared();
    try {
      const bB = await req.json().catch(()=>({}));
      const br = await bridgeFromHeader(sqlB, req.headers.get("x-etiq-bridge"));
      if (!br) return Response.json({
        ok: false,
        code: "puente_revocado",
        physically_printed: false
      });
      const out = /^doc_/.test(String(bB.op || "")) ? await docBridge(bB, sqlB, br) : await etiqBridge(bB, sqlB, br); // t1958
      return Response.json({
        ok: true,
        ...out,
        physically_printed: false
      });
    } catch (e) {
      return Response.json({
        ok: false,
        code: e?.code || "error",
        error: String(e?.message || e).slice(0, 200),
        physically_printed: false
      });
    }
  }
  if (req.method === "POST" && req.headers.get("x-doc-sender")) {
    const sqlD = __sqlShared();
    try {
      const len = Number(req.headers.get("content-length") || 0);
      if (len > DOC_MAX + 1024) return Response.json({
        ok: false,
        code: "pdf_grande",
        physically_printed: false
      });
      const bytes = new Uint8Array(await req.arrayBuffer());
      let title = "";
      try {
        title = decodeURIComponent(req.headers.get("x-doc-title") || "");
      } catch (_) {
        title = "";
      }
      const out = await docSenderSubmit(sqlD, String(req.headers.get("x-doc-sender") || ""), bytes, title, Number(req.headers.get("x-doc-copies") || 1), String(req.headers.get("x-doc-key") || ""));
      return Response.json({
        ok: true,
        ...out,
        physically_printed: false
      });
    } catch (e) {
      return Response.json({
        ok: false,
        code: e?.code || "error",
        physically_printed: false
      });
    }
  }
  if (req.method === "POST" && req.headers.get("x-doc-pair") === "1") {
    const sqlQ = __sqlShared();
    try {
      const bQ = await req.json().catch(()=>({}));
      if (bQ.op !== "doc_pair_finish") return Response.json({
        ok: false,
        code: "entrada_rechazada"
      });
      return Response.json({
        ok: true,
        ...await docPairFinish(sqlQ, bQ.code, bQ.label),
        physically_printed: false
      });
    } catch (e) {
      return Response.json({
        ok: false,
        code: e?.code || "error",
        physically_printed: false
      });
    }
  }
  if (req.method === "POST" && req.headers.get("x-etiq-pair") === "1") {
    const sqlP = __sqlShared();
    try {
      const bP = await req.json().catch(()=>({}));
      if (bP.op !== "etiq_pair_finish") return Response.json({
        ok: false,
        code: "entrada_rechazada"
      });
      const out = await pairFinish(sqlP, bP.code);
      return Response.json({
        ok: true,
        ...out,
        physically_printed: false
      });
    } catch (e) {
      return Response.json({
        ok: false,
        code: e?.code || "error",
        error: String(e?.message || e).slice(0, 200),
        physically_printed: false
      });
    }
  }
  if (req.method !== "POST" || req.headers.get("x-sheets-secret") !== Deno.env.get("SHEETS_SECRET") && !cronOk) return new Response("forbidden", {
    status: 403
  });
  const b = await req.json().catch(()=>({}));
  if (cronOk && ![
    "emit",
    "dash_warm",
    "cuadre_stock_live",
    "cc_tick",
    "scan_dup_envios",
    "cxc_digest",
    "auto_facturar"
  ].includes(b.op)) return new Response("forbidden", {
    status: 403
  });
  const actor = String(b.actor || "").slice(0, 60);
  const PRUEBA = b.prueba === true && /^TEST_/.test(actor); // b433: modo prueba (sin inFlow) solo para actores TEST_
  // b278: disparo inmediato del emisor (fire-and-forget) tras cualquier op que encole trabajo; el cron de 1 min queda de respaldo
  let kick = false;
  const kickNow = ()=>{
    if (kick || b.op === "emit") return;
    kick = true;
    const p = fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/ventas-api", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-sheets-secret": Deno.env.get("SHEETS_SECRET")
      },
      body: JSON.stringify({
        op: "emit",
        actor: "auto",
        limit: 10
      })
    }).then((r)=>r.text()).catch(()=>null);
    try {
      globalThis.EdgeRuntime?.waitUntil(p);
    } catch (_) {}
  };
  const sql = __sqlShared();
  try {
    const [tx] = await sql`select rate::float r from app.tax_schemes where is_default and is_active limit 1`;
    if (tx && tx.r >= 0) IVA = tx.r;
  } catch (_) {}
  const ok = (x = {})=>Response.json({
      ok: true,
      ...x
    });
  if (b.op === "cxc_digest") {
    try {
      return Response.json(await cxcDigest(b, sql));
    } catch (e) {
      return Response.json({
        ok: false,
        error: String(e?.message || e)
      });
    }
  } // b552s
  const audit = (op, id, data)=>sql`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},${op},${id},${sql.json(data)})`;
  const LOC_PRINCIPAL = (await sql`select id from app.locations where name ilike 'BODEGA PRINCIPAL' limit 1`.catch(()=>[]))[0]?.id || null;
  // b340: escalera de cobranza — cliente Bloqueado (compromiso incumplido) no puede preparar/empacar/despachar. Solo admin desbloquea (webhook cobranza, con motivo).
  const chkBloq = async (so, que = "preparar, empacar ni despachar")=>{
    if (!so?.customer_id) return;
    const [c] = await sql`select name, bloqueado, bloqueo_motivo, bloqueo_fecha from app.customers where id=${so.customer_id}`;
    if (c?.bloqueado) throw new Error(`Cliente BLOQUEADO (${c.name}): ${c.bloqueo_motivo || "compromiso de pago incumplido"}${c.bloqueo_fecha ? " desde " + String(new Date(c.bloqueo_fecha).toISOString()).slice(0, 10) : ""}. No se puede ${que} hasta que administración lo desbloquee.`);
  };
  // b485 REGLA EFCH: consignación nunca se factura por encima del saldo del cliente (causa raíz: diferencia facturada sin acta).
  const MSG_CONSIG = (n)=>"Saldo en consignación: " + n + ". Sube el acta faltante o registra el traslado antes de facturar.";
  const guardConsig = async (soId)=>{
    const [so] = await sql`select s.id, s.location_id, l.name loc, c.name cli from app.sales_orders s left join app.locations l on l.id=s.location_id left join app.customers c on c.id=s.customer_id where s.id=${soId}`;
    if (!so || !/consign/i.test(String(so.loc || ""))) return null;
    const st = (x)=>String(x ?? "").trim().toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const cn = st(so.cli);
    const subs = (await sql`select distinct sublocation from app.stock_levels where location_id=${so.location_id}`).map((r)=>String(r.sublocation));
    const hit = [
      ...new Set(subs.filter((x)=>{
        const k = st(x).replace(/^CONSIGNACION\s+/, "");
        const w = k.split(/\s+/)[0];
        return /^CONSIGNACION\s+/.test(st(x)) && w && cn.startsWith(w);
      }).map((x)=>x.trim().toUpperCase()))
    ];
    const R = await sql`select l.product_id, max(p.sku) sku, max(p.name) nombre, sum(l.quantity)::float q,
        coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=${so.id} and k.product_id=l.product_id),0)::float picked,
        coalesce((select sum(x.quantity) from app.stock_levels x where x.product_id=l.product_id and x.location_id=${so.location_id} and upper(trim(x.sublocation))=${hit.length === 1 ? hit[0] : '§NINGUNA§'}),0)::float saldo
      from app.sales_order_lines l join app.products p on p.id=l.product_id where l.sales_order_id=${so.id} and coalesce(p.item_type,'')<>'service' group by l.product_id`;
    for (const r of R){
      const pend = mcRound((r.q - r.picked) * 1e4) / 1e4;
      if (pend > 1e-9 && hit.length !== 1) throw new Error(MSG_CONSIG(0) + " (no encuentro la sububicación de consignación de «" + (so.cli || "") + "»; revísala en Inventario)");
      if (pend > Math.max(r.saldo, 0) + 1e-9) {
        const e = new Error(MSG_CONSIG(Math.max(r.saldo, 0)) + " (" + r.sku + " " + r.nombre + ": se piden " + pend + ")");
        e.consig = {
          sku: r.sku,
          producto: r.nombre,
          saldo: Math.max(r.saldo, 0),
          piden: pend,
          sububicacion: hit[0]
        };
        throw e;
      }
    }
    return hit[0];
  };
  const getSo = async (x)=>{
    let [s] = x.id ? await sql`select * from app.sales_orders where id=${String(x.id)}::uuid` : x.inflow_id ? await sql`select * from app.sales_orders where inflow_id=${String(x.inflow_id)}::uuid` : await sql`select * from app.sales_orders where order_number=${String(x.order_number || "")}`;
    // r528 (508.91) EFCH: un número de cotización ya convertida resuelve a su OV ACTUAL (incluidas partes -1/-2; primero las no canceladas)
    if (!s && !x.id && !x.inflow_id && x.order_number) {
      const n = String(x.order_number);
      [s] = await sql`select * from app.sales_orders where quote_number=${n} order by coalesce(is_cancelled,false), order_number limit 1`;
      if (!s) [s] = await sql`select s.* from app.precot p join app.sales_orders s on s.id=p.sales_order_id where p.inflow_num=${n} order by p.id desc limit 1`;
    }
    if (!s) throw new Error("Orden no existe");
    return s;
  };
  const recalc = async (id)=>{
    await sql`update app.sales_orders s set subtotal=x.st, discount_total=x.dt, tax1=round(x.st*coalesce(s.tax1_rate,${IVA})/100,2), total=round(x.st+x.st*coalesce(s.tax1_rate,${IVA})/100+coalesce(s.freight,0),2)
      from (select coalesce(sum(subtotal),0) st, coalesce(sum(discount_value),0) dt from app.sales_order_lines where sales_order_id=${id}::uuid and not coalesce(is_discarded,false)) x where s.id=${id}::uuid`;
    await sql`update app.sales_orders s set amount_paid=p.a, balance=case when p.a>0 and s.total-p.a between -0.05 and 0.05 then 0 else round(s.total-p.a,2) end,
      payment_status=case when s.is_quote then 'quote' when p.a>=s.total-0.05 and s.total>0 then 'paid' when p.a>0 then 'partial' when s.is_invoiced then 'invoiced' else 'uninvoiced' end,
      paid_date=case when p.a>=s.total-0.05 and s.total>0 then coalesce(s.paid_date,now()) else null end,
      due_date=case when s.is_quote then null else (coalesce(s.invoiced_date, s.order_date) + make_interval(days => coalesce(s.credit_days, (select credit_days from app.customers c where c.id=s.customer_id), 0)::int)) end
      from (select coalesce(sum(amount),0) a from app.so_payments where sales_order_id=${id}::uuid) p where s.id=${id}::uuid`;
  };
  // petición exacta para inFlow (PUT /sales-orders) a partir de Supabase
  const buildReq = async (id)=>{
    const [s] = await sql`select s.*, c.inflow_id c_inflow, l.inflow_id l_inflow, pt.inflow_id pt_inflow, coalesce(s.credit_days, c.credit_days, pt.days_due, 0)::int dias_credito from app.sales_orders s left join app.customers c on c.id=s.customer_id
      left join app.locations l on l.id=s.location_id left join app.payment_terms pt on pt.id=s.payment_terms_id where s.id=${id}::uuid`;
    const ls = await sql`select l.*, p.inflow_id p_inflow from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=${id}::uuid order by line_num`;
    const body = {
      salesOrderId: s.inflow_id || s.id,
      orderNumber: s.order_number,
      customerId: s.c_inflow,
      isQuote: s.is_quote,
      orderDate: s.order_date,
      source: "Minecore App",
      lines: ls.filter((l)=>!l.is_discarded).map((l)=>({
          salesOrderLineId: l.inflow_id || l.id,
          productId: l.p_inflow,
          description: l.description || undefined,
          quantity: {
            standardQuantity: String(l.quantity),
            uomQuantity: String(l.quantity),
            ...l.uom ? {
              uom: l.uom
            } : {}
          },
          unitPrice: String(r2(l.unit_price).toFixed(2)),
          subTotal: String(r2(l.subtotal).toFixed(2)),
          // r568: SIEMPRE enviar descuento (también 0): si se omite, inFlow conserva/aplica el descuento del cliente y el subtotal no cuadra
          discount: {
            value: String((Number(l.discount_pct) || 0).toFixed(2)),
            isPercent: true
          }
        }))
    };
    if (s.inflow_timestamp) body.timestamp = s.inflow_timestamp;
    if (s.l_inflow) body.locationId = s.l_inflow;
    if (s.pt_inflow) body.paymentTermsId = s.pt_inflow;
    {
      const [ts] = await sql`select ts.inflow_id, ts.default_tax_code_id tc from app.hist_inflow_taxing_schemes ts join app.hist_inflow_tax_codes tc on tc.inflow_id=ts.default_tax_code_id where tc.tax1_rate=${Number(s.tax1_rate ?? IVA)} order by ts.name limit 1`.catch(()=>[]);
      if (ts?.inflow_id) {
        body.taxingSchemeId = ts.inflow_id;
        body.tax1Rate = String(Number(s.tax1_rate ?? IVA));
        if (ts.tc) for (const l of body.lines){
          l.taxCodeId = ts.tc;
          l.tax1Rate = String(Number(s.tax1_rate ?? IVA));
        }
      }
    }
    for (const [k, v] of [
      [
        "contactName",
        s.contact_name
      ],
      [
        "email",
        s.email
      ],
      [
        "phone",
        s.phone
      ],
      [
        "poNumber",
        s.po_number
      ],
      [
        "orderRemarks",
        s.order_remarks
      ]
    ])if (v) body[k] = v;
    if (s.requested_ship_date) body.requestedShipDate = s.requested_ship_date;
    // Regla EFCH: due date = fecha (factura si existe, si no la de la orden) + días de crédito
    if (!s.is_quote) body.dueDate = new Date(new Date(s.invoiced_date || s.order_date).getTime() + Number(s.dias_credito || 0) * 86400000).toISOString();
    // r563: con plan de pagos, inFlow recibe la PRIMERA CUOTA PENDIENTE (si todas pagadas, la última)
    if (!s.is_quote) {
      const [pv] = await sql`select app.so_plan_vence(${s.id}::uuid)::text v`;
      if (pv && pv.v) body.dueDate = new Date(pv.v + "T12:00:00-05:00").toISOString();
    }
    if (s.billing_address) {
      body.billingAddress = s.billing_address;
      body.shippingAddress = s.shipping_address || s.billing_address;
    }
    if (s.custom_fields && Object.keys(s.custom_fields).length) body.customFields = s.custom_fields;
    return body;
  };
  const buildFulfil = async (id)=>{
    const [s] = await sql`select inflow_id, id, inflow_timestamp from app.sales_orders where id=${id}::uuid`;
    const pk = await sql`select k.id, k.inflow_id, p.inflow_id p, k.quantity, k.serials, l.inflow_id loc, k.sublocation, k.pick_date from app.so_pick_lines k left join app.products p on p.id=k.product_id left join app.locations l on l.id=k.location_id where k.sales_order_id=${id}::uuid`;
    const pa = await sql`select t.id, t.inflow_id, p.inflow_id p, t.quantity, t.serials, k.container from app.so_package_lines t join app.so_packages k on k.id=t.package_id left join app.products p on p.id=t.product_id where k.sales_order_id=${id}::uuid`;
    const sh = await sql`select id, inflow_id, carrier, tracking_number, containers, shipped_date from app.so_shipments where sales_order_id=${id}::uuid`;
    return {
      salesOrderId: s.inflow_id || s.id,
      timestamp: s.inflow_timestamp || undefined,
      pickLines: pk.map((x)=>({
          salesOrderPickLineId: x.inflow_id || x.id,
          productId: x.p,
          quantity: {
            standardQuantity: String(x.quantity),
            serialNumbers: x.serials || []
          },
          locationId: x.loc,
          sublocation: x.sublocation || "",
          pickDate: x.pick_date
        })),
      packLines: pa.map((x)=>({
          salesOrderPackLineId: x.inflow_id || x.id,
          productId: x.p,
          quantity: {
            standardQuantity: String(x.quantity),
            serialNumbers: x.serials || []
          },
          containerNumber: x.container
        })),
      shipLines: sh.map((x)=>({
          salesOrderShipLineId: x.inflow_id || x.id,
          carrier: x.carrier || "",
          trackingNumber: x.tracking_number || "",
          containers: x.containers && x.containers.length ? x.containers.map(String) : [
            ...new Set(pa.map((y)=>String(y.container)))
          ],
          shippedDate: x.shipped_date
        }))
    };
  };
  const enqueue = async (op, id, payload)=>{
    const request = await ([
      "pick",
      "pack",
      "ship"
    ].includes(op) ? buildFulfil(id) : buildReq(id)).catch((e)=>({
        error: String(e)
      }));
    const on = moduloOn(op) && !PRUEBA; // b550: tras corte moduloOn=false ⇒ simulado
    const [o] = await sql`insert into app.so_outbox(actor,op,sales_order_id,payload,inflow_request,status,mode) values (${actor},${op},${id}::uuid,${sql.json(payload)},${sql.json(request)},
      ${on ? "pendiente" : "simulado"}, ${on ? "real" : "prueba"}) returning id`;
    if (on) await sql`update app.sales_orders set sync_status='pendiente' where id=${id}::uuid`;
    else if (inflowOffSync()) await sql`update app.sales_orders set sync_status=case when sync_status='pendiente' then 'local' else sync_status end where id=${id}::uuid`; // no dejar colgado en pendiente
    return o.id;
  };
  // b487: ¿inFlow ya tiene esta factura (mismo N°, fecha y vencimiento)? devuelve su timestamp o null
  const yaEnInflow = async (id, num, fecha, cd)=>{
    try {
      const [s] = await sql`select inflow_id from app.sales_orders where id=${id}::uuid`;
      if (!s?.inflow_id || PRUEBA) return null;
      const cur = await inflow("GET", `/sales-orders/${s.inflow_id}`);
      const d10 = (x)=>String(x || "").slice(0, 10);
      const fd = new Date(fecha + "T12:00:00-05:00"), due = new Date(fd.getTime() + Number(cd || 0) * 86400000);
      if (cur?.isInvoiced === true && String(cur.customFields?.custom1 || "") === String(num || "") && d10(cur.invoicedDate) === d10(fd.toISOString()) && d10(cur.dueDate) === d10(due.toISOString())) return cur.timestamp;
    } catch (_) {}
    return null;
  };
  // EMISOR REAL (solo cotizaciones): PUT + lectura de vuelta y verificación
  const emit = async (limit = 5)=>{
    if (!String(Deno.env.get("VENTAS_EMISOR_OPS") || "").includes("quote") && Deno.env.get("VENTAS_EMISOR") !== "real") return {
      apagado: true,
      pendientes: (await sql`select count(*)::int n from app.so_outbox where status='pendiente'`)[0].n
    };
    const jobs = await sql`select * from app.so_outbox where status in ('pendiente','error') and op='upsertQuote' and attempts<5 order by id limit ${limit}`;
    const out = [];
    for (const j of jobs){
      await sql`update app.so_outbox set status='enviando', attempts=attempts+1 where id=${j.id}`;
      try {
        const [cur] = await sql`select is_quote from app.sales_orders where id=${j.sales_order_id}`;
        if (!cur?.is_quote) {
          await sql`update app.so_outbox set status='simulado', error='ya no es cotización (convertida): requiere emisor de OV' where id=${j.id}`;
          out.push({
            id: j.id,
            ok: false,
            omitido: true
          });
          continue;
        }
        const body = await buildReq(j.sales_order_id); // siempre el estado actual de Supabase
        if (!body.customerId) throw new Error("cliente sin vínculo a inFlow");
        if (!emisorOk("quote", body.customerId)) {
          await sql`update app.so_outbox set status='pendiente', attempts=attempts-1 where id=${j.id}`;
          out.push({
            id: j.id,
            ok: false,
            omitido: "cliente fuera de VENTAS_EMISOR_CLIENTES"
          });
          continue;
        }
        if (body.lines.some((l)=>!l.productId)) throw new Error("línea sin producto de inFlow");
        const resp = await inflow("PUT", "/sales-orders", body);
        const rb = await inflow("GET", `/sales-orders/${body.salesOrderId}?include=lines`);
        const st = r2((rb.lines || []).reduce((a, l)=>a + Number(l.subTotal || 0), 0));
        const [s] = await sql`select subtotal from app.sales_orders where id=${j.sales_order_id}`;
        const okv = rb.isQuote === true && (rb.lines || []).length === body.lines.length && Math.abs(st - r2(s.subtotal)) <= MC_TOL + 1e-9;
        await sql.begin(async (t)=>{
          await t`update app.sales_orders set inflow_id=${body.salesOrderId}::uuid, order_number=coalesce(${rb.orderNumber || null},order_number), inflow_timestamp=${rb.timestamp || null},
            sync_status=${okv ? "synced" : "error"}, sync_error=${okv ? null : "lectura de vuelta no coincide (subtotal inFlow " + st + ")"} where id=${j.sales_order_id}`;
          for (const l of body.lines)await t`update app.sales_order_lines set inflow_id=${l.salesOrderLineId}::uuid where (id=${l.salesOrderLineId}::uuid or inflow_id=${l.salesOrderLineId}::uuid) and sales_order_id=${j.sales_order_id}`;
          await t`update app.so_outbox set status=${okv ? "verificado" : "error"}, sent_at=now(), inflow_request=${t.json(body)}, inflow_response=${t.json({
            orderNumber: resp.orderNumber,
            timestamp: resp.timestamp
          })},
            readback=${t.json({
            orderNumber: rb.orderNumber,
            isQuote: rb.isQuote,
            lines: (rb.lines || []).length,
            subtotal: st
          })}, error=${okv ? null : "verificación falló"} where id=${j.id}`;
        });
        if (okv) {
          try {
            await pullOrder(sql, body.salesOrderId);
          } catch (_) {}
        }
        out.push({
          id: j.id,
          ok: okv,
          orderNumber: rb.orderNumber
        });
      } catch (e) {
        await sql`update app.so_outbox set status='error', error=${String(e).slice(0, 500)} where id=${j.id}`;
        await sql`update app.sales_orders set sync_status='error', sync_error=${String(e).slice(0, 300)} where id=${j.sales_order_id}`;
        out.push({
          id: j.id,
          ok: false,
          error: String(e).slice(0, 200)
        });
      }
    }
    return {
      procesados: out
    };
  };
  const emisor = makeEmisor({
    sql,
    inflow,
    recepcionEspejo,
    pullOrder,
    buildReq,
    buildFulfil
  });
  const IMG_SQL = "(select i.storage_path from app.product_images i where i.product_id=p.id order by i.is_default desc nulls last limit 1)";
  const chkPrepick = async (pid, loc, soId, q, tx = null)=>{
    if (pid && loc && Number(q) > 0) await (tx || sql)`select app.prepick_chk(${pid}::uuid, ${loc}::uuid, ${soId || null}::uuid, ${Number(q)})`;
  }; // b584 EFCH t1591u
  const localMoves = async (rows, tx = null)=>{
    const run = async (sql)=>{
      for (const r of rows){
        await sql`insert into app.stock_local_moves ${sql({
          actor,
          product_id: r.product_id,
          location_id: r.location_id,
          sublocation: r.sublocation || "",
          delta: r.delta,
          kind: r.kind,
          sales_order_id: r.sales_order_id || null,
          pick_line_id: r.pick_line_id || null,
          outbox_id: r.outbox_id || null
        })}`;
        const u = await sql`update app.stock_levels set quantity=quantity+${r.delta}, updated_at=now() where product_id=${r.product_id}::uuid and location_id=${r.location_id}::uuid and sublocation=${r.sublocation || ""} and serial='' returning 1`;
        if (!u.length) await sql`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${r.product_id}::uuid,${r.location_id}::uuid,${r.sublocation || ""},'',${r.delta})`;
      }
    };
    return tx ? await run(tx) : await sql.begin(run);
  };
  /* b470 regla permanente EFCH: al completar el Preparar (pick), la orden queda empacada (Pack completo) para TODO usuario y por cualquier camino
     (pick, pick_edit, entrega). Lo picado que aún no está en una caja se agrega: a la caja elegida por línea (b.cajas_linea {line_id:[{caja,q}]}),
     si no a la primera caja existente, si no a la Caja 1. Espejo inFlow: trabajo «pack» de la cola (PUT completo pick+pack+ship). */ const autoPack = async (soId, cajasLinea)=>{
    const [v] = await sql`select * from app.v_so_status where sales_order_id=${soId}`;
    if (!v || v.pick_estado !== "completo" || v.pack_estado === "completo") return null;
    const add = await sql.begin(async (t)=>{
      const pk = await t`select k.product_id, sum(k.quantity)::float q, min(l.description) description, min(l.id::text) line_id from app.so_pick_lines k left join app.sales_order_lines l on l.sales_order_id=k.sales_order_id and l.line_num=k.line_num where k.sales_order_id=${soId} group by k.product_id`;
      const em = {};
      for (const r of (await t`select t.product_id, sum(t.quantity)::float q from app.so_packages k join app.so_package_lines t on t.package_id=k.id where k.sales_order_id=${soId} group by t.product_id`))em[String(r.product_id)] = r.q;
      const cajas = await t`select id, package_no, container from app.so_packages where sales_order_id=${soId} order by package_no`;
      const porCont = {};
      for (const c of cajas)porCont[String(c.container)] = c.id;
      let nmax = cajas.reduce((a, c)=>Math.max(a, Number(c.package_no) || 0), 0);
      const caja = async (cont)=>{
        cont = String(cont || "");
        if (cont && porCont[cont]) return porCont[cont];
        if (!cont && cajas.length) return cajas[0].id;
        const id = crypto.randomUUID();
        nmax++;
        await t`insert into app.so_packages ${t({
          id,
          sales_order_id: soId,
          package_no: nmax,
          container: cont || String(nmax),
          packed_by: actor || null,
          packed_at: new Date().toISOString() // t2092u
        })}`;
        porCont[cont || String(nmax)] = id;
        if (!cajas.length) cajas.push({
          id,
          package_no: nmax,
          container: cont || String(nmax)
        });
        return id;
      };
      const lineaPorProd = {};
      if (cajasLinea && typeof cajasLinea === "object") for (const lid of Object.keys(cajasLinea)){
        const [l] = await t`select product_id from app.sales_order_lines where id=${lid}::uuid and sales_order_id=${soId}`;
        if (l?.product_id) (lineaPorProd[String(l.product_id)] ||= []).push(...Array.isArray(cajasLinea[lid]) ? cajasLinea[lid] : []);
      }
      let n = 0;
      for (const p of pk){
        if (!p.product_id) continue;
        let falta = mcRound((p.q - (em[String(p.product_id)] || 0)) * 1e4) / 1e4;
        if (!(falta > 0)) continue;
        const put = async (cont, q)=>{
          const pid = await caja(cont);
          await t`insert into app.so_package_lines ${t({
            id: crypto.randomUUID(),
            package_id: pid,
            product_id: p.product_id,
            quantity: q,
            description: p.description || null
          })}`;
          n++;
        };
        for (const a of lineaPorProd[String(p.product_id)] || []){
          const q = Math.min(Number(a.q) || 0, falta);
          if (q > 0) {
            await put(a.caja, q);
            falta = mcRound((falta - q) * 1e4) / 1e4;
          }
        }
        if (falta > 0) await put("", falta);
      }
      if (n) await t`update app.so_packages set packed_by=${actor || null}, packed_at=now() where sales_order_id=${soId} and packed_by is null`; // t2092u
      return n;
    });
    if (!add) return null;
    await audit("auto_pack", soId, {
      lineas: add
    });
    const ob = await enqueue("pack", soId, {
      auto_pack: true
    });
    const [v2] = await sql`select * from app.v_so_status where sales_order_id=${soId}`;
    return {
      lineas: add,
      outbox: ob,
      estados: v2
    };
  };
  const reestadoSo = async (soId)=>{
    const [v] = await sql`select * from app.v_so_status where sales_order_id=${soId}`;
    if (!v) return;
    const [sh] = await sql`select max(shipped_date) d from app.so_shipments where sales_order_id=${soId}`;
    await sql`update app.sales_orders set shipped_date=${sh?.d || null}, is_fully_picked=${v.pick_estado === "completo"}, inventory_status=case when ${v.pick_estado}='completo' then 'fulfilled' when ${v.pick_estado}='pendiente' then 'unfulfilled' else 'started' end,
      estado=app.so_estado_calc(id) /* r505: regla única; el trigger la vuelve a aplicar */ where id=${soId}`;
  };
  const revertPicks = async (soId)=>{
    // b320 REGLA 7: un movimiento 'enviado' YA está descontado en inFlow ⇒ nunca se anula ni se devuelve su stock aquí (causa MCOR000463 +2)
    const mv = await sql`update app.stock_local_moves set status='anulado' where sales_order_id=${soId} and status='pendiente' and kind='pick' returning product_id, location_id, sublocation, delta`;
    for (const r of mv)await sql`update app.stock_levels set quantity=quantity-${r.delta} where product_id=${r.product_id} and location_id=${r.location_id} and sublocation=${r.sublocation} and serial=''`;
    await sql`delete from app.so_pick_lines where sales_order_id=${soId} and inflow_id is null`;
    await sql`delete from app.so_packages where sales_order_id=${soId} and not exists (select 1 from app.so_package_lines t where t.package_id=app.so_packages.id and t.inflow_id is not null)`;
  };
  const editable = (s)=>{
    if (s.is_cancelled) throw new Error("Orden cancelada");
    if (s.is_invoiced && !s.is_quote) throw new Error("Orden facturada: no se puede editar");
  };
  try {
    const op = String(b.op || "");
    if (op === "meta" && b.prefs) {
      const u = String(actor || "").trim().toUpperCase();
      if (!u) throw new Error("Sin usuario");
      const S = b.prefs.set && typeof b.prefs.set === "object" ? b.prefs.set : {};
      const ks = Object.keys(S).slice(0, 100);
      for (const k of ks){
        if (!/^mc_[^\u0000]{1,300}$/.test(k)) continue;
        const raw = S[k];
        const txt = raw == null ? null : JSON.stringify(raw);
        if (txt && txt.length > 65536) throw new Error("Preferencia muy grande: " + k);
        if (raw == null) await sql`delete from app.user_prefs where usuario=${u} and clave=${k}`;
        else await sql`insert into app.user_prefs(usuario,clave,valor,updated_at) values (${u},${k},${sql.json(raw)},now()) on conflict (usuario,clave) do update set valor=excluded.valor, updated_at=now()`;
      }
      if (b.prefs.solo_guardar) return ok({
        guardadas: ks.length
      });
      return ok({
        prefs: await sql`select clave, valor, updated_at from app.user_prefs where usuario=${u}`
      });
    }
    if (op === "meta") {
      if (b.asignar) {
        const T = {
          so: "sales_orders",
          po: "purchase_orders",
          mo: "manufacturing_orders",
          stk: "inv_docs"
        };
        const t = T[b.asignar.tabla];
        const id = String(b.asignar.id || "");
        if (!t || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Documento inválido");
        const v = String(b.asignar.a || "").trim().toUpperCase().slice(0, 60) || null;
        const r = await sql.unsafe(`update app.${t} set asignado_a=$1 where id=$2 returning id`, [
          v,
          id
        ]);
        if (!r.length) throw new Error("Documento no existe");
        await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor || ""}, 'asignar', ${t}, ${id}, ${sql.json({
          asignado_a: v
        })})`; // b301
        return ok({
          asignado_a: v
        });
      }
      if (b.campos_get || b.campos_set) {
        const E = {
          so: [
            "salesOrder",
            "sales_orders"
          ],
          po: [
            "purchaseOrder",
            "purchase_orders"
          ],
          cli: [
            "customer",
            "customers"
          ],
          vnd: [
            "vendor",
            "vendors"
          ],
          prod: [
            "product",
            "products"
          ],
          stk: [
            "stockTransfer",
            "inv_docs"
          ]
        };
        const q = b.campos_get || b.campos_set;
        const e = E[q.entidad];
        const id = String(q.id || "");
        if (!e || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Documento inválido");
        const defs = await sql`select slot, label, field_type, options from app.custom_field_defs where entity=${e[0]} and origen='minecore' and is_active order by coalesce(orden,99), slot`;
        if (b.campos_set) {
          const ok1 = new Set(defs.map((d)=>d.slot));
          const val = {};
          for (const [k, v] of Object.entries(q.valores || {})){
            if (!ok1.has(k)) continue;
            val[k] = v == null ? null : String(v).slice(0, 500);
          }
          const r = await sql.unsafe(`update app.${e[1]} set campos = coalesce(campos,'{}'::jsonb) || $1::text::jsonb where id=$2 returning campos`, [
            JSON.stringify(val),
            id
          ]);
          if (!r.length) throw new Error("Documento no existe");
          await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor || ""}, 'campos', ${e[1]}, ${id}, ${sql.json(val)})`;
          return ok({
            defs,
            valores: r[0].campos || {}
          });
        }
        const [r] = await sql.unsafe(`select campos from app.${e[1]} where id=$1`, [
          id
        ]);
        return ok({
          defs,
          valores: r?.campos || {}
        });
      }
      if (b.email_tpls) return ok({
        tpls: (await sql`select v from app.settings where k='email_tpl'`)[0]?.v || {}
      }); // b305 #19: plantillas de correo (solo lectura)
      if (b.email_log) {
        const x = b.email_log || {};
        await sql`insert into app.audit_log(actor,accion,tabla,ref_id,detalle) values (${actor},'email_preparado',${String(x.tabla || "").slice(0, 40)},${String(x.ref || "").slice(0, 80)},${sql.json({
          doc: x.doc,
          para: x.para,
          asunto: x.asunto,
          via: x.via
        })})`;
        return ok({
          ok: true
        });
      }
      if (b.campos_defs) return ok({
        defs: await sql`select entity, slot, label, field_type, options, is_active, origen, column_name, categorias /* b360 */ from app.custom_field_defs order by entity, coalesce(orden,99), slot`
      }); // b302: etiquetas para formularios
      if (b.mis_asignados) {
        const yo = String(b.para || actor || "").trim().toUpperCase();
        const rows = await sql`select * from (
            select 'so' tabla, id, coalesce(order_number,'') numero, case when is_quote then 'Cotización' else 'Orden de venta' end tipo, coalesce(estado,'') estado, (select name from app.customers c where c.id=customer_id) contraparte, coalesce(order_date, created_at) fecha from app.sales_orders where upper(asignado_a)=${yo} and not coalesce(is_cancelled,false) and coalesce(estado,'') not in ('cerrada','pagada','completada')
            union all select 'po', id, coalesce(order_number,''), case when is_quote then 'Cotización de compra' else 'Orden de compra' end, coalesce(estado,''), (select name from app.vendors v where v.id=vendor_id), order_date from app.purchase_orders where upper(asignado_a)=${yo} and not coalesce(is_cancelled,false) and coalesce(estado,'') not in ('cerrada','recibida')
            union all select 'mo', id, coalesce(mo_number,''), 'Orden de manufactura', coalesce(estado,''), null, created_at from app.manufacturing_orders where upper(asignado_a)=${yo} and coalesce(estado,'') not in ('completada','cancelada')
            union all select 'stk', id, coalesce(number,''), case tipo when 'transfer' then 'Transferencia' when 'ajuste' then 'Ajuste' else 'Conteo' end, estado, coalesce(cliente,''), created_at from app.inv_docs where upper(asignado_a)=${yo} and estado in ('borrador','en_transito')
          ) z order by fecha desc nulls last limit 300`;
        return ok({
          usuario: yo,
          docs: rows
        });
      }
      const [m] = await sql`select at, v from app.so_meta where k='refresh'`;
      const est = await sql`select estado, count(*)::int n from app.sales_orders group by 1`;
      return ok({
        refresh: m,
        emisor: Deno.env.get("VENTAS_EMISOR") === "real" ? "real" : "apagado",
        estados: est
      });
    }
    if (op === "clientes") {
      const q = "%" + String(b.q || "").trim() + "%";
      const rows = await sql`select c.id, c.name, c.ruc, c.email, c.phone, c.credit_days, c.discount::float discount, c.default_location_id, pt.name terminos, c.payment_terms_id, c.default_payment_method, c.default_carrier, c.default_sales_rep, c.pricing_scheme_id, (select name from app.price_lists where id=c.pricing_scheme_id) esquema, c.taxing_scheme_id,
        (select coalesce(json_agg(json_build_object('id',k.id,'name',k.name,'email',k.email,'phone',k.phone,'primary',k.is_primary) order by k.is_primary desc, k.name),'[]') from app.customer_contacts k where k.customer_id=c.id) contactos,
        (select coalesce(json_agg(json_build_object('id',a.id,'name',a.name,'address',a.address)),'[]') from app.customer_addresses a where a.customer_id=c.id) direcciones,
        c.default_billing_address_id, c.default_shipping_address_id, c.currency_id, c.contact_name, c.nombre_comercial, c.inflow_id, coalesce(c.bloqueado,false) bloqueado, c.bloqueo_motivo, (select tc.tax1_rate::float from app.hist_inflow_taxing_schemes ts join app.hist_inflow_tax_codes tc on tc.inflow_id=ts.default_tax_code_id where ts.inflow_id::text=c.taxing_scheme_id::text limit 1) tax_rate
        from app.customers c left join app.payment_terms pt on pt.id=c.payment_terms_id where c.is_active and app.mc_tokens_in(concat_ws(' ', c.name, c.nombre_comercial, c.ruc, c.contact_name), ${String(b.q || "")}) /* r506: palabras AND, prefijo */ order by c.name limit 300`;
      return ok({
        clientes: rows
      });
    }
    if (op === "catalogos") {
      const locs = await sql`select id, name from app.locations where is_active order by is_default desc, name`;
      const terms = await sql`select id, name, days_due from app.payment_terms where is_active order by days_due`;
      return ok({
        bodegas: locs,
        terminos: terms
      });
    }
    if (op === "productos") {
      // b239: igual que el Cotizador viejo: foto, stock por bodega, armables (BOM), en pedido (OC abiertas), precio de lista, categoría/marca/medidas
      const words = String(b.q || "").trim().split(/\s+/).filter(Boolean).slice(0, 6);
      const cat = String(b.categoria || "").trim();
      const rows = await sql`select p.id, p.sku, p.name, p.item_type, p.marca, p.unit_cost::float unit_cost, v.codigo, v.categoria, v.stock::float stock, v."stockPor" stock_por, v."armablePor" armable_por, v.ped_q::float ped_q, v.ped_pos,
          v.precio::float precio, v.img_storage, (select string_agg(z.sublocation||' ×'||trim(to_char(z.q,'FM999999990.##')), ' · ' order by z.q desc) from (select coalesce(nullif(sl.sublocation,''),'(sin sub.)') sublocation, sum(sl.quantity) q from app.stock_levels sl join app.locations l on l.id=sl.location_id where sl.product_id=p.id and l.name ilike 'BODEGA PRINCIPAL%' and sl.quantity>0 group by 1) z) subs_bp, coalesce(nullif(trim((select r.default_sublocation from app.product_reorder r join app.locations lr on lr.id=r.location_id where r.product_id=p.id and lr.name ilike 'BODEGA PRINCIPAL%' and coalesce(r.default_sublocation,'')<>'' limit 1)),''), nullif(trim(p.default_sublocation),''), (select sl.sublocation from app.stock_levels sl join app.locations ls on ls.id=sl.location_id where sl.product_id=p.id and ls.name ilike 'BODEGA PRINCIPAL%' and sl.quantity>0 and trim(sl.sublocation)<>'' order by sl.quantity desc limit 1)) sub_default, v.mm, v.linea_b, v.linea_n, v.linea_h, v.linea_p, v.v365, v."ultimaVenta" ultima_venta
        from app.products p left join app.v_inventario_portal v on v.sku=p.sku
          left join app.mc_prod_buscar(${words.join(" ")}) sq on sq.id=p.id /* b459: ranking frase > tokens > consecutivos */
        where p.is_active and (${cat}::text = '' or v.categoria=${cat})
          and (${words.length === 0} or sq.id is not null)
        order by coalesce(sq.score,0) desc, (coalesce(v.stock,0)>0) desc, p.sku limit ${Math.min(Number(b.limit) || 40, 120)}`.catch(async (e)=>{
        return await sql`select p.id, p.sku, p.name, p.item_type, p.marca, v.codigo, v.categoria, v.stock::float stock, v."stockPor" stock_por, v."armablePor" armable_por, v.ped_q::float ped_q, v.ped_pos, v.precio::float precio, v.img_storage
            from app.products p left join app.v_inventario_portal v on v.sku=p.sku where p.is_active and app.mc_tokens_in(concat_ws(' ', p.sku, p.name, p.busca), ${String(b.q || "")}) /* r521 */ /* b441 código */ order by p.sku limit 40`;
      });
      const cidP = /^[0-9a-f-]{36}$/i.test(String(b.customer_id || "")) ? String(b.customer_id) : null; // b283: precio según el esquema del cliente
      if (rows.length) {
        const [esq] = await sql`select pl.id from app.price_lists pl where coalesce(pl.is_active,true) and (pl.id=(select pricing_scheme_id from app.customers where id=${cidP}::uuid) or pl.is_default) order by (pl.id=(select pricing_scheme_id from app.customers where id=${cidP}::uuid)) desc nulls last limit 1`;
        if (esq) {
          const pr = await sql`select product_id, precio from app.v_precios where price_list_id=${esq.id} and product_id = any(${rows.map((r)=>r.id)}::uuid[])`;
          const M = {};
          for (const x of pr)M[x.product_id] = x.precio;
          for (const r of rows)if (M[r.id] != null) r.precio = M[r.id];
        }
      }
      // b461: comprometido en OV abiertas no piqueadas, por bodega (como inFlow). excluir_so = OV que se está editando
      const CM = {};
      if (rows.length) {
        const ex = String(b.excluir_so || "");
        const cm = await sql`select v.product_id::text pid, trim(l.name) bodega, v.order_number so, v.cliente, v.q from app.v_comprometido v left join app.locations l on l.id=v.location_id where v.product_id = any(${rows.map((r)=>r.id)}::uuid[]) and v.order_number <> ${ex}`.catch(()=>[]);
        for (const x of cm)(CM[x.pid] = CM[x.pid] || []).push({
          so: x.so,
          cliente: x.cliente,
          bodega: x.bodega,
          q: Number(x.q)
        });
      }
      const sg = await signPaths(rows.map((r)=>r.img_storage));
      return ok({
        productos: rows.map((r)=>({
            ...r,
            comprometidoPor: (CM[r.id] || []).reduce((o, x)=>{
              o[x.bodega] = (o[x.bodega] || 0) + x.q;
              return o;
            }, {}),
            comprometidoDocs: CM[r.id] || [],
            disponiblePor: Object.fromEntries(Object.entries(r.stock_por || {}).map(([k, v])=>[
                k,
                Math.max(0, Number(v) - (CM[r.id] || []).filter((x)=>x.bodega === k.trim()).reduce((t, x)=>t + x.q, 0))
              ])),
            img: sg[r.img_storage] || "",
            stockPor: r.stock_por || {},
            armablePor: r.armable_por || {},
            enPedido: r.ped_q > 0 ? {
              q: r.ped_q,
              pos: r.ped_pos || []
            } : null
          }))
      });
    }
    {
      const rp = await roles(op, b, sql, actor, SB, SK); // b592: antes del cierre contable (no aplica a nómina) y sin inFlow
      if (rp) return ok(rp);
    }
    {
      const RD = /^(get|list|po_get|po_list|po_vendors|po_productos|stk_get|stk_list|stk_reasons|stk_buscar|stk_series|doc|refs|picklist|boxcontent|attachmentUrl|outbox|reconcile|paraPiquear|productoUbicaciones|productos|clientes|catalogos|categorias|meta|rep|cxc_cartera|cxc_config|cxc_update|cxc_acta|dash.*|prod_get|prod_list|prod_catalogos|cli_get|cli_list|vnd_get|vnd_list|mo_get|mo_list|nav_.*|.*_list|.*_get|acta_datos)$/;
      if (!RD.test(op) && !(op === "prod_save" && b.cfg)) {
        const [cs] = await sql`select nullif(greatest(coalesce((select v #>> '{}' from app.settings where k='cierre_hasta' and jsonb_typeof(v)='string'),''),
              coalesce((select ((now() at time zone 'America/Guayaquil')::date - (v #>> '{}')::int)::text from app.settings where k='cierre_dias' and jsonb_typeof(v)='number'),'')),'') d`.catch(()=>[]); // b300: fecha fija y/o «más de N días»
        const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
        if (cs?.d) {
          const id = U(b.id) || U(b.orden?.id) || U(b.sales_order_id) || U(b.so_id);
          let fd = null;
          if (id) {
            const [x] = await sql`select coalesce((select coalesce(invoiced_date, order_date)::date::text from app.sales_orders where id=${id}), (select order_date::date::text from app.purchase_orders where id=${id}), (select (created_at at time zone 'America/Guayaquil')::date::text from app.inv_docs where id=${id}), (select created_at::date::text from app.manufacturing_orders where id=${id})) d`.catch(()=>[
                {
                  d: null
                }
              ]);
            fd = x?.d || null;
          }
          const fp = String(b.fecha || b.date_paid || "").slice(0, 10);
          if (fd && fd <= cs.d || /^\d{4}-\d{2}-\d{2}$/.test(fp) && fp <= cs.d) throw new Error(`Período cerrado hasta ${cs.d}: no se puede modificar${fd ? " un documento del " + fd : " con fecha " + fp}. Pide a administración que reabra el período.`);
        }
      }
    }
    {
      const mr = await manuf(op, b, sql, actor, signPaths);
      if (mr) return ok(mr);
    }
    if (op === "bot_inbox_list") return ok({
      mensajes: await sql`select * from app.bot_inbox where bot_id=${String(b.bot_id)}::uuid order by id desc limit 100`,
      resumen: await sql`select bot_id, count(*) filter (where status='pendiente')::int pendientes, count(*) filter (where status='respondido' and replied_at > now() - interval '7 days')::int respondidos7, max(coalesce(replied_at, created_at)) ultimo from app.bot_inbox group by 1`
    });
    if (op === "bot_inbox_resumen") return ok({
      resumen: await sql`select bot_id, count(*) filter (where status='pendiente')::int pendientes, count(*) filter (where status='respondido' and replied_at > now() - interval '7 days')::int respondidos7, max(coalesce(replied_at, created_at)) ultimo from app.bot_inbox group by 1`
    });
    if (op === "bot_inbox_send") {
      const t = String(b.message || "").trim();
      if (!t) throw new Error("Mensaje vacío");
      if (t.length > 8000) throw new Error("Mensaje muy largo");
      const [m] = await sql`insert into app.bot_inbox(bot_id, from_user, message) values (${String(b.bot_id)}::uuid, ${actor || "portal"}, ${t}) returning id`;
      return ok({
        id: m.id
      });
    }
    {
      const cr = await compras(op, b, sql, actor, LOC_PRINCIPAL, signPaths);
      if (cr) return ok(cr);
    }
    {
      const rr = await reportes(op, b, sql);
      if (rr) return ok(rr);
    }
    {
      const cc = await cartera(op, b, sql);
      if (cc) return ok(cc);
    }
    {
      const hp = await historialPagos(op, b, sql); // r578: historial de pagos por cliente (solo lectura)
      if (hp) return ok(hp);
    }
    {
      const hh = await historial(op, b, sql, actor, signPaths); // b589 solo lectura
      if (hh) return ok(hh);
    }
    {
      const pp = await prepick(op, b, sql, actor, LOC_PRINCIPAL); // b583
      if (pp) return ok(pp);
    }
    {
      const cn = await conteos(op, b, sql, actor, LOC_PRINCIPAL, stock, maestros);
      if (cn) return ok(cn);
    }
    {
      const en = await entregas(op, b, sql, actor, {
        guardarAdjunto,
        enqueue,
        audit,
        signPaths,
        self,
        autoPack
      }); // b353 Entregar orden
      if (en) return ok(en);
    }
    if (op === "cot") {
      const rc = await precot(String(b.accion || ""), b, {
        sql,
        self
      });
      return Response.json(rc || {
        ok: false,
        error: "Acción no válida"
      });
    }
    {
      const cq = await cxcCfg(op, b, sql, actor);
      if (cq) return ok(cq);
    }
    {
      const cr = await credito(op, b, sql, actor); // b423 t866
      if (cr) return ok(cr);
    }
    {
      const dd = await dash(op, b, sql, signPaths);
      if (dd) return ok(op === "dash_cfo" ? dashParte(dd, b) : dd); // b435: lite / det (compatible: sin parámetros = igual que antes)
    }
    {
      const hh = await home(op, b, sql);
      if (hh) return ok(hh);
    }
    {
      const mg = await migo(op, b, sql, actor); // t2129u
      if (mg) return ok(mg);
    }
    if (op === "stk_test_rb" && Array.isArray(b.pasos) && /^TEST_/.test(String(actor))) {
      const out = [];
      await sql.begin(async (t)=>{
        t.begin = (fn)=>t.savepoint(fn);
        const ctx = {};
        for (const p of b.pasos){
          const body = JSON.parse(JSON.stringify(p.b || {}).replace(/"\$(\w+)"/g, (_m, k)=>JSON.stringify(ctx[k] ?? null)));
          const t0 = Date.now();
          try {
            const r = p.sql ? await t.unsafe(p.sql, (p.args || []).map((x)=>typeof x === "string" && x[0] === "$" ? ctx[x.slice(1)] : x)) : /^(mo_|bom_)/.test(p.op) ? await manuf(p.op, body, t, actor, signPaths) : /^prod_/.test(p.op) ? await maestros(p.op, body, t, actor) : /^so_cancel_/.test(p.op) ? await cancelarOp(p.op, body, t, actor) : p.op === "recepcion_espejo" ? await recepcionEspejo(t, async ()=>{
              throw new Error("stk_test_rb: sin inFlow (usa fake)");
            }, body.po_id, {
              fake: body.fake || {},
              product_ids: body.product_ids,
              sin_aviso: body.sin_aviso
            }) : /^planPagos/.test(p.op) ? await planPagosOp(p.op, body, t, actor) : /^po_/.test(p.op) ? await compras(p.op, body, t, actor, LOC_PRINCIPAL) : await stock(p.op, body, t, actor, LOC_PRINCIPAL);
            if (p.as) ctx[p.as] = p.pick ? p.pick.split(".").reduce((o, k)=>o?.[k], r) : r;
            out.push({
              op: p.op || "sql",
              ms: Date.now() - t0,
              r
            });
          } catch (e) {
            out.push({
              op: p.op || "sql",
              error: String(e.message)
            });
            if (!p.puede_fallar) break;
          }
        }
        throw new Error("__RB__");
      }).catch((e)=>{
        if (e.message !== "__RB__") throw e;
      });
      return ok({
        revertido: true,
        pasos: out
      });
    }
    {
      const sr = await stock(op, b, sql, actor, LOC_PRINCIPAL);
      if (sr) return ok(sr);
    }
    {
      const cr = await consig(op, b, sql, actor);
      if (cr) return ok(cr);
    }
    {
      const an = await antenas(op, b, sql, actor); // r494 Antenas Starlink
      if (an) return ok(an);
    }
    {
      const ar = await archivos(op, b, sql, actor);
      if (ar) return ok(ar);
    }
    if ((op === "prod_catalogos" || op === "prod_save") && b.cfg) return ok(await cfg(op, b, sql, actor)); // b290 configuración
    {
      const mr = /^cli_(solicitud|cots|aprobar)$/.test(op) ? null : await maestros(op, b, sql, actor); // r525: estas cli_* son del portal (más abajo), no de Maestros
      if (mr) return ok(mr);
    }
    if (op === "reo_motor") return ok(await reoMotor(b, sql)); // b362-reo
    if (op === "nav_reorden") {
      const rows = await sql`select p.id, p.sku, p.name nombre, v.img_storage, coalesce(v.stock,0)::float stock, coalesce(v.ped_q,0)::float pedido, r.reorder_point::float punto, r.reorder_qty::float lote, coalesce(v.v90,0)::float v90, coalesce(v.v365,0)::float v365, l.name bodega
        from app.product_reorder r join app.products p on p.id=r.product_id left join app.v_inventario_portal v on v.sku=p.sku left join app.locations l on l.id=r.location_id
        where r.enabled and coalesce(r.reorder_point,0)>0 and p.is_active and coalesce(v.stock,0)+coalesce(v.ped_q,0) <= r.reorder_point order by (coalesce(v.stock,0)+coalesce(v.ped_q,0)) - r.reorder_point, p.sku limit 400`;
      const sg = await signPaths(rows.map((r)=>r.img_storage).filter(Boolean));
      return ok({
        items: rows.map((r)=>({
            ...r,
            img: sg[r.img_storage] || "",
            sugerido: Math.max(Number(r.lote) || 0, Math.ceil(r.punto - r.stock - r.pedido))
          }))
      });
    }
    if (op === "nav_auditoria") {
      const lim = Math.min(Number(b.limit) || 200, 500);
      const rows = await sql`select * from (
          select a.at, a.actor, a.op, 'Ventas' modulo, s.order_number doc, null::text status, null::text error from app.so_audit a left join app.sales_orders s on s.id=a.sales_order_id
          union all select o.created_at, o.actor, o.op, 'Ventas → inFlow (histórico)', s.order_number, o.status, left(o.error,300) from app.so_outbox o left join app.sales_orders s on s.id=o.sales_order_id
          union all select o.created_at, o.actor, o.op, 'Compras → inFlow (histórico)', p.order_number, o.status, left(o.error,300) from app.po_outbox o left join app.purchase_orders p on p.id=o.po_id
          union all select o.created_at, o.actor, o.op, 'Stock → inFlow (histórico)', null, o.status, left(o.error,300) from app.stk_outbox o
          union all select o.at, o.actor, o.op, 'Manufactura → inFlow (histórico)', null, o.status, left(o.error,300) from app.mo_outbox o
          union all select a.at, a.actor, case a.accion when 'asignar' then 'Asignado a' when 'campos' then 'Campos adicionales' when 'campo_def' then 'Definición de campo' when 'cierre' then 'Cierre de período' when 'transfer_recepcion' then 'Deshacer recepción' when 'transfer_envio' then 'Deshacer envío' when 'transfer_enviar' then 'Enviar transferencia' when 'mo_optipos' then 'Tipos de operación' when 'email_preparado' then 'Correo preparado' when 'email_tpl' then 'Plantilla de correo' when 'mo_oper_add' then 'Agregar operación OM' when 'mo_oper_del' then 'Quitar operación OM' when 'mo_oper_iniciar' then 'Iniciar operación OM' when 'mo_oper_pausar' then 'Pausar operación OM' when 'mo_oper_terminar' then 'Terminar operación OM' when 'mo_oper_reabrir' then 'Reabrir operación OM' when 'mo_oper_horas' then 'Horas manuales OM' else a.accion end, 'Minecore', -- b302: app.audit_log
            coalesce(case a.tabla when 'sales_orders' then (select order_number from app.sales_orders where id::text=a.ref_id) when 'purchase_orders' then (select order_number from app.purchase_orders where id::text=a.ref_id)
              when 'manufacturing_orders' then (select mo_number from app.manufacturing_orders where id::text=a.ref_id) when 'inv_docs' then (select number from app.inv_docs where id::text=a.ref_id)
              when 'customers' then (select name from app.customers where id::text=a.ref_id) when 'vendors' then (select name from app.vendors where id::text=a.ref_id) when 'products' then (select sku from app.products where id::text=a.ref_id) end, a.ref_id),
            null, left(a.detalle::text,300) from app.audit_log a
        ) x where (${b.q || null}::text is null or x.doc ilike ${"%" + (b.q || "") + "%"} or x.actor ilike ${"%" + (b.q || "") + "%"} or x.op ilike ${"%" + (b.q || "") + "%"}) order by 1 desc limit ${lim}`;
      return ok({
        items: rows
      });
    }
    if (op === "categorias") {
      return ok({
        categorias: (await sql`select distinct categoria from app.v_inventario_portal where categoria is not null order by 1`).map((r)=>r.categoria)
      });
    }
    if (op === "refs") {
      // b239: referencias de precio como el Cotizador viejo: lista, último cotizado/vendido al cliente y global, precio más alto vendido, historial del cliente y descuento del cliente
      const ids = (b.product_ids || []).filter((x)=>/^[0-9a-f-]{36}$/i.test(String(x))).slice(0, 80);
      const cid = /^[0-9a-f-]{36}$/i.test(String(b.customer_id || "")) ? String(b.customer_id) : null;
      const [cu] = cid ? await sql`select discount::float discount, name from app.customers where id=${cid}::uuid` : [
        null
      ];
      if (!ids.length) return ok({
        refs: {},
        descCliente: cu?.discount || 0
      });
      // b734 t2167u: la cotización que se está revisando (y sus divisiones/versiones) no es referencia de sí misma
      const exId = /^[0-9a-f-]{36}$/i.test(String(b.excluir_id || "")) ? String(b.excluir_id) : null;
      const [exO] = exId ? await sql`select order_number from app.sales_orders where id=${exId}::uuid` : [
        null
      ];
      const exNum = exO?.order_number || null;
      const rows0 = await sql`select l.product_id, s.id so_id, s.root_number, s.parent_number, s.customer_id, c.name cliente, s.is_quote, s.order_number, s.quote_number, s.order_date::date f, l.quantity::float q, l.unit_price::float precio, coalesce(l.discount_pct,0)::float descuento,
          round(l.unit_price*(1-coalesce(l.discount_pct,0)/100),2)::float neto
        from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id
        where l.product_id = any(${ids}::uuid[]) and not s.is_cancelled and l.quantity>0 and l.unit_price>0 and not coalesce(l.is_discarded,false) order by s.order_date desc, s.created_at desc`;
      const rows = rows0.filter((r)=>!(exId && (r.so_id === exId || exNum && r.is_quote && (r.order_number === exNum || r.root_number === exNum || r.parent_number === exNum))));
      // b283: precio de lista = esquema del cliente (o el por defecto) = costo × (1 + markup), con excepciones por producto
      const [esq] = await sql`select pl.id, pl.name from app.price_lists pl where coalesce(pl.is_active,true) and (pl.id=(select pricing_scheme_id from app.customers where id=${cid}::uuid) or pl.is_default) order by (pl.id=(select pricing_scheme_id from app.customers where id=${cid}::uuid)) desc nulls last limit 1`;
      const lista = esq ? await sql`select product_id, precio p from app.v_precios where price_list_id=${esq.id} and product_id = any(${ids}::uuid[])`.catch(()=>[]) : [];
      const refs = {};
      for (const id of ids)refs[id] = {
        lista: null,
        ultVendCli: null,
        ultCotCli: null,
        ultVendGlob: null,
        ultCotGlob: null,
        maxVendCli: null,
        maxVendGlob: null,
        historial: []
      };
      for (const x of lista)refs[x.product_id].lista = x.p;
      for (const r of rows){
        const R = refs[r.product_id];
        const mine = cid && r.customer_id === cid;
        const it = {
          p: r.precio,
          /* b450 EFCH: TODOS los históricos en precio BRUTO (antes del descuento de línea); el descuento del cliente se aplica encima */ neto: r.neto,
          f: String(r.f && r.f.toISOString ? r.f.toISOString() : r.f).slice(0, 10),
          n: r.order_number,
          q: r.q,
          lista: r.precio,
          d: r.descuento,
          cliente: mine ? r.cliente : undefined
        };
        if (r.is_quote) {
          if (mine && !R.ultCotCli) R.ultCotCli = it;
          if (!R.ultCotGlob) R.ultCotGlob = it;
        } else {
          if (mine && !R.ultVendCli) R.ultVendCli = it;
          if (!R.ultVendGlob) R.ultVendGlob = it;
          if (mine && (!R.maxVendCli || it.p > R.maxVendCli.p)) R.maxVendCli = it;
          if (!R.maxVendGlob || it.p > R.maxVendGlob.p) R.maxVendGlob = it;
          if (mine && r.quote_number && r.quote_number !== exNum && !R.ultCotCli) R.ultCotCli = {
            ...it,
            n: r.quote_number
          };
        }
        if (mine && R.historial.length < 8) R.historial.push({
          tipo: r.is_quote ? "Cotización" : "Venta",
          ...it
        });
      }
      const pv = await sql`select p.id, p.name, p.sku, v.categoria, v.codigo, v.stock::float stock, v."stockPor" sp, v."armablePor" ap, v.ped_q::float ped_q, v.ped_pos, v.img_storage from app.products p left join app.v_inventario_portal v on v.sku=p.sku where p.id = any(${ids}::uuid[])`;
      const sgp = await signPaths(pv.map((x)=>x.img_storage));
      for (const x of pv)refs[x.id].prod = {
        nombre: x.name,
        sku: x.sku,
        categoria: x.categoria,
        codigo: x.codigo,
        stock: x.stock,
        stockPor: x.sp || {},
        armablePor: x.ap || {},
        enPedido: x.ped_q > 0 ? {
          q: x.ped_q,
          pos: x.ped_pos || []
        } : null,
        img: sgp[x.img_storage] || ""
      };
      return ok({
        refs,
        descCliente: cu?.discount || 0,
        esquema: esq?.name || null
      });
    }
    if (op === "list") {
      if (b.por_facturar) {
        const r = await sql`select s.id, s.order_number, s.facturar_el, s.auto_enviar_factura, s.nota_facturacion, s.total::float, c.name cliente, v.ship_estado from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.v_so_status v on v.sales_order_id=s.id
          where not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(s.is_invoiced,false) and (s.facturar_el is not null or v.ship_estado='enviado') order by (v.ship_estado='enviado') desc, s.facturar_el nulls last, s.order_date`.catch(async ()=>await sql`select s.id, s.order_number, s.facturar_el, s.auto_enviar_factura, s.nota_facturacion, s.total::float, c.name cliente from app.sales_orders s left join app.customers c on c.id=s.customer_id
          where not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(s.is_invoiced,false) and s.facturar_el is not null order by s.facturar_el`);
        return ok({
          ordenes: r
        });
      }
      const tipo = b.tipo === "SQ" ? true : b.tipo === "SO" ? false : null;
      const q1 = (ids)=>sql`select s.id, s.order_number, s.root_number, s.split_path, s.is_quote, s.estado, s.order_date, s.quote_date, s.converted_at, s.requested_ship_date, s.invoiced_date, s.due_date, s.factura_sri, s.facturar_el, s.auto_enviar_factura, s.nota_facturacion, s.is_invoiced,
        (select w.origen from app.wa_conta_outbox w where w.so_id=s.id and coalesce(w.status,'')<>'error' and w.requested_at > coalesce(app.wa_conta_reinicio_solicitud(s.id), '-infinity'::timestamptz) order by w.requested_at desc nulls last, w.id desc limit 1) fac_sol_origen,
        s.subtotal::float, s.total::float, s.amount_paid::float, s.balance::float, s.payment_status, s.inventory_status, s.sync_status, s.sync_error, s.portal, s.sales_rep, s.entrega, s.quote_number, c.name cliente, c.id customer_id, l.name bodega,
        v.pick_estado, v.pack_estado, v.ship_estado,
        (select json_build_object('m', round(sum(pp.amount),2), 'ref', string_agg(nullif(pp.reference_number,''), ', ')) from app.so_payments pp where pp.sales_order_id=s.id and pp.payment_method ilike 'reten%' having sum(pp.amount)<>0) ret, -- b314
        (select coalesce(sum(pp.amount),0)::float from app.so_payments pp where pp.sales_order_id=s.id and coalesce(pp.payment_method,'') not ilike 'reten%') pagado_sin_ret,
        concat_ws(' ', s.po_number, s.asignado_a, s.factura_sri, s.quote_number, c.name, s.sales_rep, s.contact_name, (select string_agg(coalesce(pr.sku,'')||' '||coalesce(pr.name,''), ' ') from app.sales_order_lines l2 left join app.products pr on pr.id=l2.product_id where l2.sales_order_id=s.id)) busca, s.asignado_a,
        (select array_agg(x.ip) from (select (select i.storage_path from app.product_images i where i.product_id=l.product_id order by i.is_default desc nulls last limit 1) ip from app.sales_order_lines l where l.sales_order_id=s.id and l.product_id is not null order by l.line_num limit 4) x where x.ip is not null) thumbs
        from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.locations l on l.id=s.location_id left join app.v_so_status v on v.sales_order_id=s.id
        where (${ids}::uuid[] is not null and s.id = any(${ids}::uuid[])) or (${ids}::uuid[] is null and (${tipo}::boolean is null or s.is_quote=${tipo} or (${tipo}::boolean and ${!b.estado || b.estado === 'convertida'}::boolean and s.quote_number is not null and not s.is_quote))
          and (${b.estado === 'convertida'}::boolean = false or (s.quote_number is not null and not s.is_quote)) and (${b.customer_id || null}::uuid is null or s.customer_id=${b.customer_id || null}::uuid)
          and (${b.cliente || null}::text is null or c.name ilike '%'||${b.cliente || ""}||'%') and (${b.estado && b.estado !== 'convertida' ? b.estado : null}::text is null or s.estado=${b.estado || ""})
          and (${b.desde || null}::date is null or s.order_date >= ${b.desde || null}::date) and (${b.hasta || null}::date is null or s.order_date < ${b.hasta || null}::date + 1)
          and (${b.q || null}::text is null or app.mc_tokens_in(app.mc_so_hay(s.id), ${b.q || ""})) /* r500: búsqueda server-side sin tildes/mayúsculas por palabras: nº, cliente, RUC, comercial, contacto, proyecto/obs, OC, factura, vendedor, productos */
          and (${b.pago || null}::text is null or s.payment_status = any(string_to_array(${b.pago || ""}, ',')))
          and (${b.vendedor || null}::text is null or s.sales_rep ilike '%'||${b.vendedor || ""}||'%')
          and (${b.inv || null}::text is null or (${b.inv || ""}='pendiente_envio' and s.shipped_date is null) or (${b.inv || ""}='enviado' and s.shipped_date is not null)))
        order by ${sql.unsafe(({
          fecha_asc: 'app.mc_fdoc(s.order_date) asc nulls last, app.mc_ndoc(s.order_number) asc, s.order_number asc',
          total_desc: 's.total desc nulls last',
          total_asc: 's.total asc nulls last',
          saldo_desc: 's.balance desc nulls last',
          cliente: 'c.name asc, app.mc_fdoc(s.order_date) desc, app.mc_ndoc(s.order_number) desc, s.order_number desc',
          numero: 's.order_number desc',
          vence: 's.due_date asc nulls last'
        }[String(b.orden || '')] || 'app.mc_fdoc(s.order_date) desc nulls last, app.mc_ndoc(s.order_number) desc, s.order_number desc') + ', s.id')} limit ${ids ? 1000 : Math.min(Number(b.limit) || 300, 1000)} offset ${ids ? 0 : Math.max(0, Math.floor(Number(b.offset) || 0))}`;
      const rows = await q1(null);
      {
        const have = new Set(rows.map((r)=>r.id));
        const roots = [
          ...new Set(rows.filter((r)=>rootOf(String(r.order_number || "")) !== String(r.order_number || "").trim().toUpperCase()).map((r)=>rootOf(String(r.order_number || ""))))
        ];
        // b344: los filtros filtran estricto: con cualquier filtro activo NO se traen hermanas que no pasan (antes Estado=Abierta mostraba partes Cerradas)
        const filtrado = Number(b.offset) > 0 || !!(b.estado || b.cliente || b.customer_id || b.desde || b.hasta || b.q || b.pago || b.vendedor || b.inv);
        if (roots.length && !filtrado) {
          const sib = await sql`select id from app.sales_orders where upper(trim(coalesce(root_number,'')))=any(${roots}::text[]) or upper(trim(order_number))=any(${roots}::text[]) or upper(trim(order_number)) like any(${roots.map((r)=>r + "-%")}::text[])`;
          const faltan = sib.map((x)=>x.id).filter((id)=>!have.has(id));
          if (faltan.length) {
            for (const r of (await q1(faltan)))if (!r.is_quote === !rows.find((y)=>rootOf(String(y.order_number)) === rootOf(String(r.order_number)))?.is_quote && !(r.estado === "cancelada")) {
              r._hermana = true;
              rows.push(r);
            }
          }
        }
      }
      const sg = await signPaths(rows.flatMap((r)=>r.thumbs || []));
      for (const r of rows)r.thumbs = (r.thumbs || []).map((x)=>sg[x]).filter(Boolean);
      return ok({
        ordenes: rows,
        mas: rows.filter((r)=>!r._hermana).length >= Math.min(Number(b.limit) || 300, 1000) // b362-list
      });
    }
    if (op === "get" && b.next_number) return ok({
      numero: await peekNum(sql, b.next_number === "SQ" ? "SQ" : "SO")
    }); // b435: sugerido SIN consumir el contador (antes llamaba doc_next y dejaba huecos)
    if (op === "get") {
      const s = await getSo(b);
      const [c] = s.customer_id ? await sql`select id, name, ruc, email, phone, credit_days from app.customers where id=${s.customer_id}` : [
        null
      ];
      const lines = await sql`select l.*, l.quantity::float quantity, l.unit_price::float unit_price, l.subtotal::float subtotal, l.discount_pct::float discount_pct, p.item_type, p.marca, p.name nombre, coalesce(nullif(trim((select r.default_sublocation from app.product_reorder r join app.locations lr on lr.id=r.location_id where r.product_id=p.id and lr.name ilike 'BODEGA PRINCIPAL%' and coalesce(r.default_sublocation,'')<>'' limit 1)),''), nullif(trim(p.default_sublocation),''), (select sl.sublocation from app.stock_levels sl join app.locations ls on ls.id=sl.location_id where sl.product_id=p.id and ls.name ilike 'BODEGA PRINCIPAL%' and sl.quantity>0 and trim(sl.sublocation)<>'' order by sl.quantity desc limit 1)) sub_default, (select i.storage_path from app.product_images i where i.product_id=p.id order by i.is_default desc nulls last limit 1) img_path from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=${s.id} order by l.line_num, l.id`;
      const picks = await sql`select k.*, k.quantity::float quantity, p.sku, lo.name bodega from app.so_pick_lines k left join app.products p on p.id=k.product_id left join app.locations lo on lo.id=k.location_id where k.sales_order_id=${s.id} order by k.pick_date, k.line_num`;
      const cajas = await sql`select k.id, k.package_no, k.container, k.weight_kg, k.length_m, k.width_m, k.height_m, k.packing_type,
        coalesce((select json_agg(json_build_object('product_id',p.id,'sku',p.sku,'nombre',p.name,'description',coalesce(t.description,p.name),'quantity',t.quantity,'serials',t.serials,'uom',t.uom,'img_path',(select i.storage_path from app.product_images i where i.product_id=p.id order by i.is_default desc nulls last limit 1)) order by p.sku) from app.so_package_lines t left join app.products p on p.id=t.product_id where t.package_id=k.id),'[]') lineas
        from app.so_packages k where k.sales_order_id=${s.id} order by k.package_no`;
      const envios = await sql`select * from app.so_shipments where sales_order_id=${s.id} order by shipped_date`;
      // r571: actas de la orden (entrega y devolución) con sus productos
      const actas = await sql`select e.id, e.estado, e.receptor, e.entregado_at, e.entregado_por, e.nota, e.pdf_att, e.cierre_sin_acta, e.cierre_motivo,
          coalesce((select json_agg(json_build_object('sku',p.sku,'nombre',p.name,'quantity',x.quantity::float) order by p.sku) from app.so_entrega_lineas x left join app.products p on p.id=x.product_id where x.entrega_id=e.id),'[]') lineas
        from app.so_entregas e where e.sales_order_id=${s.id} and e.estado in ('entregado','devolucion') order by e.entregado_at`;
      const [factura] = await sql`select * from app.so_invoices where sales_order_id=${s.id}`;
      const pagos = await sql`select *, amount::float amount from app.so_payments where sales_order_id=${s.id} order by date_paid, line_num`;
      const adjuntos = await sql`select id, file_name, file_size, status, app.doc_tipo(file_name) tipo from app.files where source_table='sales_orders' and kind='attachment' and source_id in (${s.inflow_id || s.id}::uuid, ${s.id}::uuid) order by id`;
      const plan = await sql`select p.*, coalesce((select json_agg(i order by i.seq) from app.so_payment_plan_items i where i.plan_id=p.id),'[]') items from app.so_payment_plans p where p.sales_order_id=${s.id} and p.status<>'anulado'`;
      const plan_cuotas = plan.length ? await planCuotas(sql, s.id).catch(()=>[]) : []; // r563
      // b546: términos de pago propuestos (cotización) ya escalados al total actual por app.so_plan_escalar (misma regla que al convertir)
      const pbor = plan.find((p)=>p.status === "borrador");
      const plan_propuesta = pbor ? await sql`select seq, kind, pct::float pct, amount::float amount, due_date::text due_date, dias, nota from app.so_plan_escalar(${pbor.id}::uuid, ${s.total})`.catch(()=>[]) : [];
      const partes = await sql`select id, order_number, estado, total::float from app.sales_orders where root_number=${s.root_number} and id<>${s.id} order by order_number`;
      const [st] = await sql`select * from app.v_so_status where sales_order_id=${s.id}`;
      const outbox = await sql`select id, created_at, op, status, mode, error from app.so_outbox where sales_order_id=${s.id} order by id desc limit 10`;
      const [bod] = s.location_id ? await sql`select name from app.locations where id=${s.location_id}` : [
        null
      ];
      const sig = await signPaths([
        ...lines.map((l)=>l.img_path),
        ...cajas.flatMap((k)=>(k.lineas || []).map((x)=>x.img_path))
      ]);
      for (const l of lines)l.img = sig[l.img_path] || "";
      for (const k of cajas)for (const x of k.lineas || [])x.img = sig[x.img_path] || "";
      for (const k of picks)k.sublocation = sinR(k.sublocation);
      for (const l of lines)l.sub_default = sinR(l.sub_default);
      const [rep] = s.sales_rep ? [
        null
      ] : [
        null
      ];
      const adjuntosDoc = await listarAdjuntos(sql, s.id, signPaths);
      // r491 EFCH: «Preparado por» del packing (portal: so_packages.packed_by; respaldo so_audit 'pack'; si vino de inFlow, sin usuario)
      const [packInfo] = await sql`select coalesce(max(k.packed_by), (select a.actor from app.so_audit a where a.sales_order_id=${s.id} and a.op in ('pack','auto_pack') order by a.at desc limit 1)) por, coalesce(max(k.packed_at), (select a.at from app.so_audit a where a.sales_order_id=${s.id} and a.op in ('pack','auto_pack') order by a.at desc limit 1), min(k.created_at)) at, count(*)::int cajas from app.so_packages k where k.sales_order_id=${s.id}`;
      const restocks = await sql`select r.*, r.quantity::float quantity, p.sku, p.name nombre, lo.name bodega from app.so_restock_lines r left join app.products p on p.id=r.product_id left join app.locations lo on lo.id=r.location_id where r.sales_order_id=${s.id} order by r.restock_date nulls last, r.id`;
      const facturas = factura ? [
        {
          numero: factura.numero_sri || s.factura_sri || "",
          fecha: factura.invoiced_date ? String(factura.invoiced_date instanceof Date ? factura.invoiced_date.toISOString() : factura.invoiced_date).slice(0, 10) : null,
          credit_days: factura.credit_days,
          vence: factura.due_date || s.due_date || null,
          monto: Number(factura.total ?? s.total)
        }
      ] : s.factura_sri ? [
        {
          numero: s.factura_sri,
          fecha: s.invoiced_date,
          credit_days: s.credit_days,
          vence: s.due_date,
          monto: Number(s.total)
        }
      ] : [];
      const [waConta] = await sql`select id, status, requested_at, sent_at, error, origen from app.wa_conta_outbox where so_number=${s.order_number} and coalesce(status,'')<>'error' and requested_at > coalesce(app.wa_conta_reinicio_solicitud(${s.id}), '-infinity'::timestamptz) order by id desc limit 1`.catch(()=>[
          null
        ]);
      const [waN] = await sql`select count(*)::int n from app.wa_conta_outbox where so_number=${s.order_number} and wa_message_id is not null`.catch(()=>[
          {
            n: 0
          }
        ]);
      return ok({
        wa_conta: waConta || null,
        wa_conta_n: waN?.n || 0,
        orden: {
          ...s,
          bodega: bod?.name || ""
        },
        cliente: c,
        facturas,
        adjuntos_doc: adjuntosDoc,
        packing_info: packInfo && packInfo.cajas ? packInfo : null,
        preparado_por: await ppSiPuede(sql, actor, s.id),
        restocks: restocks.map((r)=>({
            ...r,
            sublocation: sinR(r.sublocation)
          })),
        lineas: lines,
        picks,
        cajas,
        envios,
        actas,
        factura: factura || null,
        pagos,
        adjuntos,
        plan,
        plan_cuotas,
        plan_propuesta,
        devolver_cancel: await cancelarOp("so_cancel_preview", {
          id: s.id
        }, sql, actor).catch(()=>null),
        partes,
        estados: st,
        outbox
      });
    }
    if (op === "save" && b.sol_factura) {
      const [so] = await sql`select id, order_number, is_quote, facturar_el::text facturar_el from app.sales_orders where id=${String(b.id)}::uuid`;
      if (!so || so.is_quote) throw new Error("Orden de venta no existe");
      // r512: la fecha programada (Facturar el) viaja con la solicitud (nombre del PDF; la plantilla Meta no cambia)
      const FEL = /^\d{4}-\d{2}-\d{2}$/.test(String(b.facturar_el || "")) ? String(b.facturar_el) : so.facturar_el ? String(so.facturar_el).slice(0, 10) : "";
      if (FEL && FEL !== String(so.facturar_el || "").slice(0, 10)) await sql`update app.sales_orders set facturar_el=${FEL}::date where id=${so.id}`;
      await guardConsig(so.id);
      let bytes;
      try {
        bytes = Uint8Array.from(atob(String(b.pdf_b64 || "").replace(/^data:[^,]*,/, "")), (c)=>c.charCodeAt(0));
      } catch  {
        throw new Error("PDF inválido");
      }
      const row = await solicitarFacturaConta(sql, {
        so,
        bytes,
        actor,
        facturar_el: FEL,
        origen: ORIGEN_MANUAL
      });
      // t2177u: si EFCH pulsa el botón antes de la fecha, se cancela el envío programado
      await sql`update app.sales_orders set auto_enviar_factura=false, auto_enviar_factura_por=null where id=${so.id} and auto_enviar_factura`;
      return ok({
        solicitud: row
      });
    }
    if (op === "save") {
      if (b.renombrar) {
        const nv = String(b.nuevo || "").trim().toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9\-_.\/]{2,40}$/.test(nv)) throw new Error("Número inválido: solo letras, números y - _ . /");
        const [s0] = await sql`select id, order_number, is_cancelled from app.sales_orders where id=${String(b.id)}::uuid`;
        if (!s0) throw new Error("Orden no existe");
        if (s0.order_number === nv) return ok({
          id: s0.id,
          order_number: nv,
          sin_cambio: true
        });
        const [d] = await sql`select 1 from app.sales_orders where upper(order_number)=${nv} and id<>${s0.id} union all select 1 from app.purchase_orders where upper(order_number)=${nv} union all select 1 from app.document_numbers where upper(number)=${nv} and doc_id is distinct from ${s0.id}::uuid limit 1`;
        if (d) throw new Error("El número " + nv + " ya existe. Usa otro.");
        await sql.begin(async (t)=>{
          await t`update app.sales_orders set order_number=${nv}, root_number=${rootOf(nv)}, split_path=${splitOf(nv)}, version=version+1, updated_by=${actor} where id=${s0.id}`;
          await t`update app.document_numbers set number=${nv} where doc_id=${s0.id}::uuid and number=${s0.order_number}`;
        });
        const [ob] = await sql`insert into app.so_outbox(actor,op,sales_order_id,payload,inflow_request,status,mode) values (${actor},'setOrderNumber',${s0.id},${sql.json({
          antes: s0.order_number,
          nuevo: nv
        })},'{}','pendiente','real') returning id`;
        await audit("renombrar", s0.id, {
          antes: s0.order_number,
          nuevo: nv
        });
        return ok({
          id: s0.id,
          order_number: nv,
          antes: s0.order_number,
          outbox: ob.id
        });
      }
      const o = b.orden || {};
      const L = b.lineas || [];
      if (!L.length) throw new Error("La orden no tiene líneas");
      for (const l of L){
        if (!(Number(l.quantity) > 0)) throw new Error("Cantidad inválida");
        if (Number(l.unit_price) < 0) throw new Error("Precio inválido");
        const d = Number(l.discount_pct) || 0;
        if (d < 0 || d >= 100) throw new Error("Descuento inválido (0-99%)");
        if (!l.product_id && !l.description) throw new Error("Línea sin producto");
      }
      let id = o.id || "";
      let isQuote = o.is_quote !== false;
      let facturadaEdit = false;
      const revEdit = {
        pick: [],
        pack: [],
        ship: 0
      };
      const antes = o.id ? await sql`select line_num, sku, description, quantity::float q, unit_price::float pu, discount_pct::float d from app.sales_order_lines where sales_order_id=${String(o.id)}::uuid order by line_num`.catch(()=>[]) : [];
      /* b773 REGLA: dentro de sql.begin NUNCA se usa el `sql` externo. ventas-api usa postgres.js con max:1: el `sql` externo espera la conexión que retiene
         la propia transacción ⇒ DEADLOCK silencioso (el guardado se colgaba hasta que el cliente cortaba a los 20 s y no escribía nada). Causa del «borrar línea
         no se guarda» de MCOR-SO-001333: toda orden con «Facturar el» pasaba por actorTieneAuto(sql, …) dentro de la transacción. Se resuelve ANTES de abrirla.
         Candado permanente: tests/lint_sql_begin_b773.cjs (pre-publish-checks). */
      const autoFactAlGuardar = "facturar_el" in o && o.facturar_el ? await actorTieneAuto(sql, actor) : false;
      const res = await sql.begin(async (t)=>{
        const [cu] = await t`select * from app.customers where id=${String(o.customer_id || "")}::uuid`;
        if (!cu) throw new Error("Cliente requerido");
        if (cu.bloqueado && !o.id) throw new Error(`Cliente BLOQUEADO (${cu.name}): ${cu.bloqueo_motivo || "compromiso de pago incumplido"}. No se pueden crear cotizaciones ni órdenes hasta que administración lo desbloquee.`);
        // b279: crédito/descuento SOLO de la ficha del cliente: días de crédito = términos elegidos (si cambian) o los del cliente ⇒ vencimiento = fecha de factura + días
        const ptId = o.payment_terms_id || cu.payment_terms_id || null;
        const [ptx] = ptId ? await t`select days_due from app.payment_terms where id=${ptId}::uuid` : [
          null
        ];
        const credDias = o.payment_terms_id && ptx ? Number(ptx.days_due) : cu.credit_days ?? (ptx ? Number(ptx.days_due) : 0);
        const base = {
          customer_id: cu.id,
          location_id: o.location_id || cu.default_location_id || LOC_PRINCIPAL,
          /* b445: OV directa sin bodega no entraba a Preparar */ order_date: o.order_date || new Date().toISOString(),
          requested_ship_date: o.requested_ship_date || null,
          entrega: o.entrega || null,
          plazo_dias: o.plazo_dias ?? null,
          contact_name: o.contact_name || null,
          email: o.email || cu.email,
          phone: o.phone || cu.phone,
          po_number: o.po_number || null,
          oc_cliente: o.oc_cliente || null,
          sales_rep: o.sales_rep || cu.default_sales_rep || null,
          order_remarks: o.order_remarks || null,
          payment_terms_id: ptId,
          credit_days: credDias,
          tax1_rate: o.tax1_rate ?? (id ? IVA : (await t`select tc.tax1_rate::float r from app.hist_inflow_taxing_schemes ts join app.hist_inflow_tax_codes tc on tc.inflow_id=ts.default_tax_code_id where ts.inflow_id::text=${String(cu.taxing_scheme_id || "")}`.catch(()=>[]))[0]?.r ?? IVA),
          freight: Number(o.freight) || 0,
          billing_address: o.billing_address || null,
          shipping_address: o.shipping_address || o.billing_address || null,
          updated_by: actor,
          ..."facturar_el" in o ? {
            facturar_el: o.facturar_el || null,
            ...!o.facturar_el ? {
              auto_enviar_factura: false,
              auto_enviar_factura_por: null
            } : autoFactAlGuardar ? {
              auto_enviar_factura: true,
              auto_enviar_factura_por: actor
            } : {}
          } : {},
          ..."nota_facturacion" in o ? {
            nota_facturacion: o.nota_facturacion || null
          } : {},
          ...o.custom_fields ? {
            custom_fields: sql.json(o.custom_fields)
          } : {}
        };
        if (id) {
          const [s] = await t`select * from app.sales_orders where id=${id}::uuid for update`;
          if (!s) throw new Error("Orden no existe");
          if (s.is_cancelled) throw new Error("Orden cancelada");
          if (s.is_invoiced && !s.is_quote && b.forzar_facturada !== true) throw new Error("FACTURADA: Esta orden ya está facturada. Si cambias las líneas, la factura debe anularse y emitirse de nuevo en el SRI."); // b310
          isQuote = s.is_quote;
          facturadaEdit = !!(s.is_invoiced && !s.is_quote);
          exigirVersion(o.version, s.version); // b774: 0 o ausente también es conflicto (no se escribe)
          await t`update app.sales_orders set ${t(base)}, version=version+1 where id=${id}::uuid`;
        } else {
          const tipoN = isQuote ? "SQ" : "SO";
          const cust = String(o.order_number || "").trim().toUpperCase(); // b313: número editable (p. ej. MCOR-SO-001044-4-4-1)
          // b435: el número se reserva SOLO aquí. Si el cliente manda el sugerido (o uno automático que otro ya tomó), se usa el contador; un número propio no consume el contador.
          let num = "";
          if (!cust || cust === await peekNum(t, tipoN) || await esAutoTomado(t, tipoN, cust)) num = (await t`select app.so_next_number(${tipoN}) n`)[0].n;
          if (!num) {
            if (!/^[A-Z0-9][A-Z0-9\-_.\/]{2,40}$/.test(cust)) throw new Error("Número inválido: solo letras, números y - _ . /");
            await t`select pg_advisory_xact_lock(hashtext('docnum:' || ${cust}))`;
            const [d] = await t`select 1 from app.sales_orders where upper(order_number)=${cust} union all select 1 from app.purchase_orders where upper(order_number)=${cust} union all select 1 from app.document_numbers where upper(number)=${cust} limit 1`;
            if (d) throw new Error("El número " + cust + " ya existe. Usa otro.");
            num = cust;
          }
          const [n] = await t`insert into app.sales_orders ${t({
            ...base,
            custom_fields: t.json(customFieldsSinFactura(o.custom_fields)),
            order_number: num,
            doc_type: isQuote ? "SQ" : "SO",
            root_number: rootOf(num),
            split_path: splitOf(num),
            is_quote: isQuote,
            estado: isQuote ? "cotizacion" : "abierta",
            inventory_status: isQuote ? "quote" : "unfulfilled",
            payment_status: isQuote ? "quote" : "uninvoiced",
            source: "minecore",
            sync_status: "local",
            created_by: actor
          })} returning id`;
          id = n.id;
          await t`insert into app.document_numbers(number,doc_type,root_number,doc_id) values (${num},${isQuote ? "SQ" : "SO"},${rootOf(num)},${id}::uuid) on conflict do nothing`;
        }
        const keep = [];
        const old = o.id ? await t`select id, line_num, product_id, quantity::float q from app.sales_order_lines where sales_order_id=${id}::uuid` : [];
        const nuevoNum = {}, nuevaQ = {};
        {
          let j = 0;
          for (const l of L){
            j++;
            if (l.id) {
              nuevoNum[String(l.id)] = j;
              nuevaQ[String(l.id)] = Number(l.quantity);
            }
          }
        }
        // b310: si una línea con pick se quita o baja de cantidad, el stock vuelve exacto a su bodega+sububicación (deshace ship/pack/pick de ese excedente, el más reciente primero)
        // b318: el excedente se calcula POR PRODUCTO (lo preparado de ese producto − la nueva cantidad pedida de ese producto). Antes se buscaba por line_num y
        // los picks traídos de inFlow vienen todos con line_num 0 ⇒ al borrar una línea se devolvía el stock de TODOS los productos (MCOR-SO-001044-4-4).
        const nuevaP = {};
        for (const l of L)if (l.product_id) nuevaP[String(l.product_id)] = r2((nuevaP[String(l.product_id)] || 0) + Number(l.quantity));
        const vistos = new Set();
        // b319 REGLA 1 (guardia): solo se devuelve stock de productos cuya cantidad pedida bajó o se quitaron; cualquier otro ⇒ abortar
        const oldP = {};
        for (const ol of old)if (ol.product_id) oldP[String(ol.product_id)] = r2((oldP[String(ol.product_id)] || 0) + Number(ol.q));
        const editados = new Set(Object.keys(oldP).filter((k)=>(nuevaP[k] ?? 0) < oldP[k] - 1e-9));
        if (old.length && !isQuote) for (const ol of old){
          if (!ol.product_id || vistos.has(String(ol.product_id))) continue;
          vistos.add(String(ol.product_id));
          const nq = nuevaP[String(ol.product_id)] ?? 0;
          const pk = await t`select id, product_id, location_id, sublocation, quantity::float q from app.so_pick_lines where sales_order_id=${id}::uuid and product_id=${ol.product_id}::uuid order by pick_date desc nulls last, id desc`;
          let exc = r2(pk.reduce((a, x)=>a + x.q, 0) - nq);
          if (!(exc > 1e-9)) continue;
          if (!editados.has(String(ol.product_id))) throw new Error("Guardia de stock: la edición intentó devolver stock de un producto que no se modificó (" + ol.product_id + "). No se guardó nada; avisa a soporte.");
          // pack: quitar el excedente de las cajas (las cajas que queden vacías se borran); ship: si la orden estaba enviada y se quitó lo empacado, el envío se deshace
          if (ol.product_id) {
            let e2 = exc;
            const pl = await t`select k.id, k.quantity::float q, k.package_id from app.so_package_lines k join app.so_packages g on g.id=k.package_id where g.sales_order_id=${id}::uuid and k.product_id=${ol.product_id} order by g.package_no desc, k.id desc`;
            for (const x of pl){
              if (e2 <= 1e-9) break;
              const d = Math.min(e2, x.q);
              if (d >= x.q - 1e-9) await t`delete from app.so_package_lines where id=${x.id}`;
              else await t`update app.so_package_lines set quantity=quantity-${d} where id=${x.id}`;
              e2 = r2(e2 - d);
              revEdit.pack.push({
                package_id: x.package_id,
                q: d
              });
            }
            await t`delete from app.so_packages g where g.sales_order_id=${id}::uuid and not exists (select 1 from app.so_package_lines k where k.package_id=g.id)`;
          }
          for (const x of pk){
            if (exc <= 1e-9) break;
            const d = Math.min(exc, x.q);
            if (x.product_id) {
              await t`insert into app.stock_local_moves ${t({
                actor,
                product_id: x.product_id,
                location_id: x.location_id,
                sublocation: x.sublocation || "",
                delta: d,
                kind: "pick",
                sales_order_id: id,
                pick_line_id: x.id
              })}`;
              const u = await t`update app.stock_levels set quantity=quantity+${d}, updated_at=now() where product_id=${x.product_id}::uuid and location_id=${x.location_id}::uuid and sublocation=${x.sublocation || ""} and serial='' returning 1`;
              if (!u.length) await t`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${x.product_id}::uuid,${x.location_id}::uuid,${x.sublocation || ""},'',${d})`;
            }
            if (d >= x.q - 1e-9) await t`delete from app.so_pick_lines where id=${x.id}`;
            else await t`update app.so_pick_lines set quantity=quantity-${d} where id=${x.id}`;
            revEdit.pick.push({
              linea: ol.line_num,
              product_id: x.product_id,
              location_id: x.location_id,
              sublocation: x.sublocation || "",
              q: d
            });
            exc = r2(exc - d);
          }
        }
        if (revEdit.pick.length) {
          const [np] = await t`select count(*)::int n from app.so_package_lines k join app.so_packages g on g.id=k.package_id where g.sales_order_id=${id}::uuid`;
          const [pk2] = await t`select coalesce(sum(quantity),0)::float q from app.so_pick_lines where sales_order_id=${id}::uuid`;
          if (revEdit.pack.length) {
            /* r570 REGLA EFCH t1313: con acta de entrega recibida la orden sigue ENTREGADA = DESPACHADA; editar no borra el Ship. */ const [actaE] = await t`select 1 from app.so_entregas where sales_order_id=${id}::uuid and estado='entregado' limit 1`;
            const sh = actaE ? [] : await t`delete from app.so_shipments where sales_order_id=${id}::uuid returning id`;
            revEdit.ship = sh.length;
            if (sh.length) {
              // r493: el acta es POR ENTREGA (app.so_entrega_lineas). Editar no anula actas que ya tienen sus líneas; solo las antiguas sin líneas.
              await t`update app.so_entregas e set estado='anulada', nota=left(concat_ws(' · ', nullif(nota,''), 'Anulada al editar la orden (se deshizo el envío)'), 500) where e.sales_order_id=${id}::uuid and e.estado='entregado' and not exists (select 1 from app.so_entrega_lineas x where x.entrega_id=e.id)`;
              await t`update app.sales_orders set entregado_at=null, entregado_por=null where id=${id}::uuid and entregado_at is not null and not coalesce((app.so_recibido(${id}::uuid)->>'completo')::boolean,false)`;
            }
          }
          void np;
          void pk2;
        }
        /* r571 REGLA EFCH t1314: quitar/reducir un producto ya ENTREGADO con acta ⇒ «acta de devolución» automática (app.so_entregas estado='devolucion'
           + app.so_entrega_lineas). Registro interno: no se envía nada. El stock vuelve con la regla vigente (b310: stock_local_moves kind='pick' +delta). */ if (revEdit.pick.length) {
          const devQ = new Map();
          for (const x of revEdit.pick)if (x.product_id) devQ.set(String(x.product_id), (devQ.get(String(x.product_id)) || 0) + Number(x.q || 0));
          const lineasDev = [];
          let origen = null;
          for (const [pid, q] of devQ){
            const [cv] = await t`select coalesce((select sum(x.quantity) from app.so_entrega_lineas x join app.so_entregas e on e.id=x.entrega_id where e.sales_order_id=${id}::uuid and e.estado='entregado' and x.product_id=${pid}::uuid),0)::float ent,
                coalesce((select sum(x.quantity) from app.so_entrega_lineas x join app.so_entregas e on e.id=x.entrega_id where e.sales_order_id=${id}::uuid and e.estado='devolucion' and x.product_id=${pid}::uuid),0)::float dev,
                (select e.id from app.so_entrega_lineas x join app.so_entregas e on e.id=x.entrega_id where e.sales_order_id=${id}::uuid and e.estado='entregado' and x.product_id=${pid}::uuid order by e.entregado_at desc limit 1) origen`;
            const d = Math.min(q, Math.max(0, cv.ent - cv.dev));
            if (d > 1e-9) {
              lineasDev.push({
                product_id: pid,
                quantity: r2(d)
              });
              origen = origen || cv.origen;
            }
          }
          if (lineasDev.length) {
            const devId = crypto.randomUUID(), nowD = new Date();
            await t`insert into app.so_entregas ${t({
              id: devId,
              sales_order_id: id,
              estado: "devolucion",
              entregado_at: nowD,
              entregado_por: actor,
              creado_por: actor,
              nota: ("Producto retirado de la orden · acta de entrega de origen " + (origen || "—")).slice(0, 500)
            })}`;
            for (const x of lineasDev)await t`insert into app.so_entrega_lineas ${t({
              entrega_id: devId,
              sales_order_id: id,
              product_id: x.product_id,
              quantity: x.quantity
            })}`;
            await t`update app.stock_local_moves set nota=left(concat_ws(' · ', nullif(nota,''), ${"Devolución (acta " + devId + ")"}::text), 500) where sales_order_id=${id}::uuid and kind='pick' and delta>0 and at>=now() and product_id = any(${lineasDev.map((x)=>x.product_id)}::uuid[])`;
            await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'acta_devolucion',${id}::uuid,${t.json({
              acta: devId,
              origen,
              lineas: lineasDev,
              motivo: "Producto retirado de la orden"
            })})`;
            revEdit.devolucion = {
              acta: devId,
              lineas: lineasDev
            };
          }
        }
        // renumerar picks a la nueva posición de su línea (las líneas se renumeran 1..n)
        if (old.length) {
          for (const ol of old)if (nuevoNum[ol.id] && nuevoNum[ol.id] !== ol.line_num) await t`update app.so_pick_lines set line_num=${-nuevoNum[ol.id]} where sales_order_id=${id}::uuid and line_num=${ol.line_num}`;
          await t`update app.so_pick_lines set line_num=-line_num where sales_order_id=${id}::uuid and line_num<0`;
        }
        let i = 0;
        for (const l of L){
          const [p] = l.product_id ? await t`select id, sku, name from app.products where id=${l.product_id}::uuid` : [
            null
          ];
          const q = Number(l.quantity), pr = Number(l.unit_price), d = Number(l.discount_pct) || 0, st = r2(q * pr * (1 - d / 100));
          const row = {
            sales_order_id: id,
            line_num: ++i,
            product_id: p?.id || null,
            sku: p?.sku || l.sku || null,
            description: l.description || p?.name || null,
            quantity: q,
            uom: l.uom || null,
            unit_price: pr,
            discount_pct: d,
            discount_is_percent: true,
            discount_value: r2(q * pr - st),
            subtotal: st,
            tax_rate: o.tax1_rate ?? IVA,
            plazo_entrega: l.plazo_entrega || null,
            entrega: l.entrega ? sql.json(l.entrega) : null
          };
          if (l.id) {
            const rowU = {
              ...row
            };
            if (l.plazo_entrega === undefined && l.entrega === undefined) {
              delete rowU.plazo_entrega;
              delete rowU.entrega;
            } // b435
            const [u] = await t`update app.sales_order_lines set ${t(rowU)} where id=${l.id}::uuid and sales_order_id=${id}::uuid returning id`;
            if (u) {
              keep.push(u.id);
              continue;
            }
          }
          const [n] = await t`insert into app.sales_order_lines ${t(row)} returning id`;
          keep.push(n.id);
        }
        await t`delete from app.sales_order_lines where sales_order_id=${id}::uuid and not (id = any(${keep}::uuid[]))`;
        return id;
      });
      await recalc(res);
      let obPick = null;
      if (revEdit.pick.length) {
        await reestadoSo(res);
        obPick = await enqueue("ship", res, {
          edicion_lineas: true
        });
      } // b310: PUT pick/pack/ship completo primero (inFlow no deja bajar una línea por debajo de lo pickeado)
      await audit(o.id ? "editar" : "crear", res, {
        orden: o,
        lineas: L.length,
        ...o.id ? {
          antes,
          despues: L.map((l)=>({
              sku: l.sku,
              description: l.description,
              q: Number(l.quantity),
              pu: Number(l.unit_price),
              d: Number(l.discount_pct) || 0
            }))
        } : {},
        ...revEdit.pick.length ? {
          stock_devuelto: revEdit
        } : {},
        ...facturadaEdit ? {
          facturada: true
        } : {}
      });
      const ob = await enqueue(isQuote ? "upsertQuote" : "upsertOrder", res, {
        origen: o.id ? "editar" : "crear"
      });
      const s = await getSo({
        id: res
      });
      // b272: si un usuario interno edita una «Solicitud cliente», queda revisada (el cliente ya puede ver precios)
      if (o.id && actor && actor !== "portal-cliente") await sql`update app.sales_orders set portal=portal || ${sql.json({
        revisado: {
          por: actor,
          at: new Date().toISOString(),
          como: "editada"
        }
      })} where id=${res}::uuid and portal is not null and not (portal ? 'revisado')`;
      // r525 (508.8): guardar la solicitud en el editor normal ⇒ queda «Lista» para el cliente (precot CREADA con su MCOR-SQ)
      if (o.id && actor && actor !== "portal-cliente") await sql`update app.precot set estado='CREADA', inflow_num=${s.order_number}, fecha_creada=coalesce(fecha_creada, now()), updated_at=now() where sales_order_id=${res}::uuid and estado='NUEVA'`.catch(()=>null);
      return ok({
        id: res,
        order_number: s.order_number,
        outbox: ob,
        outbox_pick: obPick,
        stock_devuelto: revEdit.pick,
        pack_quitado: revEdit.pack.length,
        envio_deshecho: revEdit.ship,
        facturada: facturadaEdit
      });
    }
    if (op === "convert") {
      // b432: cotización recién creada aún sin espejo ⇒ traerla de inFlow (mismo ID) y reintentar
      const s = await getSo(b).catch(async (e)=>{
        if (!b.inflow_id || !/^[0-9a-f-]{36}$/i.test(String(b.inflow_id))) throw e;
        await pullOrder(sql, String(b.inflow_id));
        return await getSo({
          inflow_id: b.inflow_id
        });
      });
      await chkBloq(s, "convertir la cotización");
      if (!s.is_quote) throw new Error("No es cotización");
      if (s.is_cancelled) throw new Error("Cotización cancelada");
      const [cu] = await sql`select inflow_id from app.customers where id=${s.customer_id}`;
      const real = emisorOk("convert", cu?.inflow_id || null) && !PRUEBA;
      if (real) {
        // Emisor REAL de conversión: la cotización ya existe en inFlow con el mismo ID ⇒ mismo camino que AdminAPI (PUT isQuote:false → quick-convert-order), lectura de vuelta y espejo inmediato.
        if (!s.inflow_id || s.sync_status !== "synced") throw new Error("La cotización aún no está en inFlow (estado: " + s.sync_status + "). Mándala primero a inFlow.");
        const num = (await sql`select app.so_next_number('SO') n`)[0].n;
        const [ob] = await sql`insert into app.so_outbox(actor,op,sales_order_id,payload,inflow_request,status,mode,attempts) values (${actor},'convertQuote',${s.id},${sql.json({
          quote: s.order_number
        })},${sql.json({
          salesOrderId: s.inflow_id,
          isQuote: false,
          orderNumber: num
        })},'enviando','real',1) returning id`;
        try {
          let resp = null, e1 = "";
          try {
            resp = await inflow("PUT", "/sales-orders", {
              salesOrderId: s.inflow_id,
              isQuote: false,
              orderNumber: num
            });
            if (resp?.isQuote === true) resp = null;
          } catch (e) {
            e1 = String(e).slice(0, 200);
          }
          if (!resp) resp = await inflow("POST", `/sales-orders/${s.inflow_id}/quick-convert-order`);
          let rb = await inflow("GET", `/sales-orders/${s.inflow_id}`);
          if (rb.isQuote === false && !/^MCOR-SO-/i.test(String(rb.orderNumber || ""))) {
            await inflow("PUT", "/sales-orders", {
              salesOrderId: s.inflow_id,
              isQuote: false,
              orderNumber: num
            });
            rb = await inflow("GET", `/sales-orders/${s.inflow_id}`);
          }
          const okv = rb.isQuote === false && /^MCOR-SO-/i.test(String(rb.orderNumber || ""));
          await sql`update app.so_outbox set status=${okv ? "verificado" : "error"}, sent_at=now(), inflow_response=${sql.json({
            orderNumber: resp?.orderNumber,
            put_error: e1 || null
          })}, readback=${sql.json({
            orderNumber: rb.orderNumber,
            isQuote: rb.isQuote
          })}, error=${okv ? null : "verificación falló"} where id=${ob.id}`;
          if (!okv) throw new Error("inFlow no confirmó la conversión (isQuote=" + rb.isQuote + ", nº " + rb.orderNumber + ")");
          await sql`update app.sales_orders set quote_number=coalesce(quote_number, order_number) where id=${s.id}`;
          await sql`insert into app.document_numbers(number,doc_type,root_number,doc_id) values (${rb.orderNumber},'SO',${rb.orderNumber},${s.id}) on conflict do nothing`;
          await pullOrder(sql, s.inflow_id); // OV en Supabase al instante con los datos de inFlow
          const fConv = await aplicarFechaConversion(sql, s.id); // t2097u: order_date = hoy ECT (después del pull, para que inFlow no la pise)
          await audit("convertir", s.id, {
            de: s.order_number,
            a: rb.orderNumber,
            inflow: true,
            ...auditFechas(fConv)
          });
          return ok({
            id: s.id,
            order_number: rb.orderNumber,
            quote_number: s.order_number,
            inflow: "verificado"
          });
        } catch (e) {
          await sql`update app.so_outbox set status='error', error=${String(e).slice(0, 400)} where id=${ob.id}`;
          throw e;
        }
      }
      const num = (await sql`select app.so_next_number('SO') n`)[0].n;
      await sql`update app.sales_orders set is_quote=false, doc_type='SO', quote_number=order_number, order_number=${num}, root_number=${num}, split_path=null, parent_number=null, estado='abierta',
        inventory_status='unfulfilled', payment_status='uninvoiced', updated_by=${actor}, version=version+1 where id=${s.id}`;
      await sql`insert into app.document_numbers(number,doc_type,root_number,doc_id) values (${num},'SO',${num},${s.id}) on conflict do nothing`;
      const fConv = await aplicarFechaConversion(sql, s.id); // t2097u: order_date = hoy ECT; se conservan quote_date y converted_at
      await audit("convertir", s.id, {
        de: s.order_number,
        a: num,
        ...auditFechas(fConv)
      });
      await recalc(s.id);
      await enqueue("convertQuote", s.id, {
        quote: s.order_number,
        so: num
      });
      return ok({
        id: s.id,
        order_number: num,
        quote_number: s.order_number,
        inflow: "pendiente (emisor de conversión apagado)"
      });
    }
    if (op === "convertToQuote") {
      const s = await getSo(b);
      const r = await convertirEnCotizacion(sql, {
        s,
        actor,
        audit,
        recalc
      });
      return ok(r);
    }
    // b356 t646/t647 (EFCH): «Detalle de costos» como inFlow, en OV y cotizaciones; costo de OC con costos adicionales. Cálculo en servidor.
    if (op === "so_costos" || op === "so_costos_save" || op === "po_costos" || op === "po_costos_extra_save") {
      if (b.permisos && b.permisos.costos === false) throw new Error("Tu usuario no tiene permiso para ver costos.");
      // r547 (EFCH t1259): costos adicionales MANUALES en la OC (p.ej. DHL puerta a puerta, sin costeo de importación).
      // Regla: app.purchase_orders.costos_extra = lista [{tipo:'flete'|'no_proveedor', concepto, monto, referencia}].
      // Su suma está INCLUIDA en freight / non_vendor_costs.value (se aplica como DELTA, así lo que suma el costeo de importación no se pisa ni se duplica).
      // Prorrateo (igual que app.v_po_landed_mc, que alimenta el costo de inventario al recibir): (flete + no_proveedor + líneas de servicio) por SUBTOTAL de líneas inventariables; si subtotal 0, por cantidad.
      if (op === "po_costos" || op === "po_costos_extra_save") {
        const PO = b.id ? (await sql`select * from app.purchase_orders where id=${String(b.id)}::uuid`)[0] : (await sql`select * from app.purchase_orders where order_number=${String(b.order_number || "")}`)[0];
        if (!PO) throw new Error("Orden de compra no existe");
        const nvVal = (p)=>{
          const nv = p.non_vendor_costs || null, v = Number(nv && nv.value || 0);
          return nv && nv.isPercent ? r2(Number(p.subtotal || 0) * v / 100) : r2(v);
        };
        const sumT = (L, t)=>r2((L || []).filter((x)=>(x.tipo || "no_proveedor") === t).reduce((a, x)=>a + (Number(x.monto) || 0), 0));
        const calc = async (p, extras)=>{
          const ls = await sql`select l.product_id, l.description, l.quantity::float q, l.unit_price::float pu, coalesce(l.subtotal, l.quantity*l.unit_price)::float st, coalesce(pr.sku,'') sku, coalesce(pr.item_type,'')<>'service' stocked from app.po_lines l left join app.products pr on pr.id=l.product_id where l.purchase_order_id=${p.id} order by l.line_num`;
          const sub = r2(p.subtotal), noProv = nvVal(p), fl = r2(p.freight), imp = r2(p.tax1);
          const inv = ls.filter((l)=>l.stocked && l.q > 0), svc = r2(ls.filter((l)=>!l.stocked).reduce((a, l)=>a + l.st, 0));
          const base = inv.reduce((a, l)=>a + l.st, 0), baseQ = inv.reduce((a, l)=>a + l.q, 0), extra = fl + noProv + svc;
          const costoTotal = r2(sub + fl + noProv);
          const [cst] = await sql`select string_agg(distinct i.codigo, ', ') c from app.costeo_lines l join app.costeo_imports i on i.id=l.import_id where l.po_id=${p.id} and coalesce(i.estado,'') not ilike 'anul%'`;
          return {
            id: p.id,
            order_number: p.order_number,
            subtotal: sub,
            flete: fl,
            costos_no_proveedor: noProv,
            costos_no_proveedor_pct: sub ? r2(noProv / sub * 100) : 0,
            costos_no_proveedor_es_pct: !!(p.non_vendor_costs && p.non_vendor_costs.isPercent),
            impuestos: imp,
            total_proveedor: r2(p.total),
            costo_total: costoTotal,
            costo_total_con_impuestos: r2(costoTotal + imp),
            extra_pct: sub ? r2((fl + noProv) / sub * 100) : 0,
            costos_extra: extras || [],
            manual_flete: sumT(extras, "flete"),
            manual_no_proveedor: sumT(extras, "no_proveedor"),
            costeo: cst && cst.c || null,
            recibida: p.inventory_status !== "unfulfilled",
            prorrateo: base > 0 ? "subtotal" : "cantidad",
            lineas: ls.map((l)=>{
              const ex = !l.stocked || !(l.q > 0) ? 0 : base > 0 ? l.st / base * extra : baseQ > 0 ? l.q / baseQ * extra : 0;
              return {
                sku: l.sku,
                product_id: l.product_id,
                descripcion: l.description,
                cantidad: l.q,
                costo_unit: r2(l.pu),
                subtotal: r2(l.st),
                extra: r2(ex),
                costo_unit_con_extras: l.stocked && l.q > 0 ? mcRound((l.st + ex) / l.q * 10000) / 10000 : null
              };
            })
          };
        };
        if (op === "po_costos") return ok({
          costos: await calc(PO, PO.costos_extra || [])
        });
        // ---- po_costos_extra_save ----
        if (PO.is_cancelled) throw new Error("La OC está anulada");
        if (PO.non_vendor_costs && PO.non_vendor_costs.isPercent) throw new Error("Esta OC tiene costos no relacionados en %; cámbialos a $ antes de agregar conceptos");
        const raw = Array.isArray(b.items) ? b.items : [];
        if (raw.length > 30) throw new Error("Máximo 30 conceptos");
        const items = raw.map((x)=>({
            tipo: x && x.tipo === "flete" ? "flete" : "no_proveedor",
            concepto: String(x && x.concepto || "").trim().slice(0, 120),
            monto: r2(x && x.monto),
            referencia: String(x && x.referencia || "").trim().slice(0, 160)
          })).filter((x)=>x.concepto || x.monto || x.referencia);
        for (const x of items){
          if (!x.concepto) throw new Error("Cada costo necesita un concepto");
          if (!(x.monto > 0)) throw new Error("Monto inválido en «" + x.concepto + "»");
        }
        const prev = Array.isArray(PO.costos_extra) ? PO.costos_extra : [];
        const dFl = r2(sumT(items, "flete") - sumT(prev, "flete")), dNv = r2(sumT(items, "no_proveedor") - sumT(prev, "no_proveedor"));
        const newFl = r2(Number(PO.freight || 0) + dFl), newNv = r2(nvVal(PO) + dNv);
        if (newFl < -MC_TOL || newNv < -MC_TOL) throw new Error("El resultado deja flete o costos negativos; revisa los montos");
        const sim = {
          ...PO,
          freight: Math.max(0, newFl),
          non_vendor_costs: {
            value: Math.max(0, newNv),
            isPercent: false
          },
          total: r2(Number(PO.subtotal || 0) + Number(PO.tax1 || 0) + Math.max(0, newFl))
        };
        const antes = await calc(PO, prev), despues = await calc(sim, items);
        // OC ya recibida: el costo promedio del stock recibido se ajusta por la diferencia (misma función que usa el costeo al reabrir), sin doble conteo
        const ajustes = [];
        if (PO.inventory_status !== "unfulfilled") {
          for (const l of despues.lineas){
            const a0 = antes.lineas.find((y)=>y.product_id === l.product_id && y.subtotal === l.subtotal && y.cantidad === l.cantidad);
            if (!l.product_id || l.costo_unit_con_extras == null || !a0 || a0.costo_unit_con_extras == null) continue;
            const du = l.costo_unit_con_extras - a0.costo_unit_con_extras;
            if (Math.abs(du) < 1e-6) continue;
            // r548 regla: cantidad recibida REAL = máx(recepción Minecore, app.po_receive_lines, recepción inFlow); antes una recepción parcial hecha en inFlow daba 0 y el ajuste se omitía.
            const [rq] = await sql`select greatest(
                coalesce((select sum(delta) from app.stock_local_moves where po_id=${PO.id} and product_id=${l.product_id} and kind='po_receive' and coalesce(status,'')<>'anulado'),0),
                coalesce((select sum(quantity) from app.po_receive_lines where purchase_order_id=${PO.id} and product_id=${l.product_id}),0))::float q`; /* inflow-cleanup T1: sin espejo inFlow (app.po_receive_lines ya contiene todo lo recibido en inFlow) */ 
            const q = rq.q > 0 ? Math.min(rq.q, l.cantidad) : PO.inventory_status === "fulfilled" ? l.cantidad : 0;
            ajustes.push({
              product_id: l.product_id,
              sku: l.sku,
              delta_unit: du,
              q
            });
          }
        }
        if (isDryR547(b)) return ok({
          simulacion: true,
          costos: despues,
          antes: {
            flete: antes.flete,
            costos_no_proveedor: antes.costos_no_proveedor
          },
          ajustes
        });
        const res = [];
        await sql.begin(async (t)=>{
          await t`update app.purchase_orders set costos_extra=${t.json(items)}, freight=${sim.freight}, non_vendor_costs=${t.json(sim.non_vendor_costs)}, total=round(subtotal+coalesce(tax1,0)+${sim.freight},2), version=version+1, updated_at=now() where id=${PO.id}`;
          await t`update app.purchase_orders p set balance=case when p.amount_paid<>0 and abs(p.total-p.amount_paid)<=0.05 then 0 else round(p.total-coalesce(p.amount_paid,0),2) end,
            payment_status=case when p.is_quote then 'quote' when coalesce(p.amount_paid,0)>=p.total-0.05 and p.total>0 then 'paid' when coalesce(p.amount_paid,0)>0 then 'partial' else 'unpaid' end where id=${PO.id}`;
          for (const a of ajustes){
            if (!(a.q > 0)) {
              res.push({
                ...a,
                omitido: "recepción sin cantidad local"
              });
              continue;
            }
            const [r] = await t`select app.costo_ajuste_costeo(${a.product_id}::uuid, ${a.delta_unit}, ${a.q}, ${"Costos adicionales " + PO.order_number}, ${actor}, ${"minecore costos OC " + PO.order_number}) r`;
            // t1971 regla (EFCH t1971u): lo ya vendido de esta OC/lote no se absorbe en el stock: se revaloriza el costo de venta de las OV que lo consumieron.
            const qv = r.r && r.r.omitido === "sin stock" ? a.q : Number(r.r && r.r.q_no_absorbida || 0);
            let reval = null;
            if (qv > 0) {
              const [rv] = await t`select app.oc_costo_propagar(${PO.id}::uuid, ${a.product_id}::uuid, ${a.delta_unit}, ${qv}, now(), ${"Costos adicionales " + PO.order_number}, ${actor}, ${"costos_extra:" + PO.id + ":v" + (Number(PO.version || 0) + 1) + ":" + Date.now()}) r`;
              reval = rv.r;
            }
            res.push({
              sku: a.sku,
              ...r.r,
              ...reval ? {
                reval_ov: reval
              } : {}
            });
          }
          await t`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'costos_extra', 'purchase_orders', ${PO.id}, ${t.json({
            antes: prev,
            despues: items,
            flete: [
              r2(PO.freight),
              sim.freight
            ],
            no_proveedor: [
              nvVal(PO),
              sim.non_vendor_costs.value
            ],
            ajustes_costo: res
          })})`;
        });
        let ob = null;
        if (PO.inflow_id || PO.sync_status === "synced") ob = await compras("po_costos_extra_enqueue", {
          id: PO.id
        }, sql, actor, LOC_PRINCIPAL, signPaths);
        const [P2] = await sql`select * from app.purchase_orders where id=${PO.id}`;
        return ok({
          costos: await calc(P2, P2.costos_extra || []),
          ajustes: res,
          outbox: ob
        });
      }
      let s = await getSo(b);
      if (op === "so_costos_save") {
        const v = Number(b.valor), pct = !!b.es_pct;
        if (!(v >= 0) || pct && v > 100) throw new Error("Valor inválido");
        await sql`update app.sales_orders set non_customer_costs=${sql.json({
          value: r2(v),
          isPercent: pct
        })}, version=version+1, updated_by=${actor} where id=${s.id}`;
        await audit("costos_no_cliente", s.id, {
          value: r2(v),
          isPercent: pct
        });
        s = await getSo({
          id: s.id
        });
      }
      // r548 regla: costo promedio = kardex Minecore (app.products.unit_cost, ya incluye adicionales al recibir); inflow.products solo si falta.
      const ls = await sql`select l.sku, l.description, l.quantity::float q, l.subtotal::float st, coalesce(ap.unit_cost,p.unit_cost,0)::float cu, l.product_id::text pid
        from app.sales_order_lines l left join app.hist_inflow_prod_cost p on p.product_id=l.product_id left join app.products ap on ap.id=l.product_id where l.sales_order_id=${s.id} and not coalesce(l.is_discarded,false) order by l.line_num`;
      const [cg] = await sql`select cogs::float cogs, fuente, nota from app.v_so_cogs_final where order_number=${s.order_number} limit 1`;
      // t1971: con kardex, el costo por línea es el real despachado (+ revalorización por costo de OC agregado después), no el promedio actual.
      const kx = await sql`select product_id::text pid, sum(q)::float q, sum(c)::float c, sum(rv)::float rv from (
          select product_id, -qty q, -total_cost c, 0 rv from app.stock_moves where doc_id=${s.id} and doc_type in ('so_pick','so_restock')
          union all select product_id, 0, delta_total, delta_total from app.so_cost_reval where so_id=${s.id}) x group by product_id`;
      const reval = r2(kx.reduce((a1, x)=>a1 + (x.rv || 0), 0));
      if (cg && cg.fuente === "kardex") for (const l of ls){
        const k = kx.find((x)=>x.pid === l.pid);
        if (k && k.q > 1e-9) l.cu = k.c / k.q;
      }
      // r548 (EFCH t1261): costo ESPERADO al recibir una OC pendiente (informativo; NO cambia costo promedio ni margen oficial).
      // Regla: OC abierta/parcial (no anulada, no cotización, inventory_status in unfulfilled|started), con cantidad pendiente>0 del producto.
      // Criterio: la OC más próxima (due_date, luego order_date) cuya cantidad pendiente CUBRE la cantidad de la línea; si ninguna cubre, la más próxima.
      // Costo unitario = app.v_po_landed_mc.unit_landed (el MISMO que usa cost_ledger_apply al recibir: incluye flete/no proveedor/servicios). Redondeo mcRound half-up.
      const pend = await sql`select v.product_id::text pid, o.order_number, v.unit_landed::float u, v.q::float q,
          coalesce((select sum(m.delta) from app.stock_local_moves m where m.po_id=o.id and m.product_id=v.product_id and m.kind='po_receive' and coalesce(m.status,'')<>'anulado'),0)::float rec
        from app.v_po_landed_mc v join app.purchase_orders o on o.id=v.po
        where v.product_id in (select product_id from app.sales_order_lines where sales_order_id=${s.id})
          and not coalesce(o.is_cancelled,false) and not coalesce(o.is_quote,false) and o.inventory_status in ('unfulfilled','started')
          and coalesce(o.estado,'') not in ('cancelada','anulada','cerrada','recibida')
        order by o.due_date nulls last, o.order_date nulls last, o.order_number`;
      const esperado = (l)=>{
        const pid = l.pid;
        if (!pid) return null;
        const c = pend.filter((x)=>x.pid === pid && x.q - x.rec > 1e-6 && x.u != null);
        if (!c.length) return null;
        const o = c.find((x)=>x.q - x.rec >= l.q - 1e-6) || c[0];
        const u = mcRound(o.u * 100) / 100;
        if (Math.abs(u - r2(l.cu)) < 0.005) return null;
        const tot = r2(l.q * u), st = r2(l.st), g = r2(st - tot);
        return {
          oc: o.order_number,
          costo_unit: u,
          costo_total: tot,
          pendiente: mcRound((o.q - o.rec) * 1e4) / 1e4,
          cubre: o.q - o.rec >= l.q - 1e-6,
          ganancia: g,
          margenPct: st ? Math.round(g / st * 1000) / 10 : null
        };
      };
      const est = r2(ls.reduce((a, l)=>a + l.q * l.cu, 0));
      const sub = r2(s.subtotal), cogs = cg ? r2(cg.cogs) : est, fuente = cg ? cg.fuente : "costo_promedio";
      const nc = s.non_customer_costs || null, ncv = Number(nc && nc.value || 0), noCli = r2(nc && nc.isPercent ? sub * ncv / 100 : ncv);
      const gan = r2(sub - cogs - noCli);
      return ok({
        costos: {
          order_number: s.order_number,
          is_quote: !!s.is_quote,
          subtotal: sub,
          costos_no_cliente: noCli,
          costos_no_cliente_valor: ncv,
          costos_no_cliente_es_pct: !!(nc && nc.isPercent),
          cogs,
          cogs_fuente: fuente,
          cogs_nota: cg ? cg.nota || (fuente === "kardex" ? "Costo real al despachar (kardex)" + (Math.abs(reval) >= 0.005 ? " + costo de OC agregado después " + (reval > 0 ? "+" : "") + reval.toFixed(2) : "") : "") : "Estimado con costo promedio actual del producto",
          cogs_reval_oc: reval,
          ganancia: gan,
          margenPct: sub ? Math.round(gan / sub * 1000) / 10 : null,
          lineas: ls.map((l)=>({
              sku: l.sku,
              descripcion: l.description,
              cantidad: l.q,
              costo_unit: r2(l.cu),
              costo_total: r2(l.q * l.cu),
              subtotal: r2(l.st),
              esperado_oc: esperado(l)
            }))
        }
      });
    }
    if (op === "split") {
      // partes: [[{line_id, quantity}], ...] cada parte = nueva orden ROOT-n (consecutivo); la original pasa a ROOT-1 si no tenía sufijo
      const s = await getSo(b);
      editable(s);
      let partes = b.partes || [];
      const [pk] = await sql`select count(*)::int n from app.so_pick_lines where sales_order_id=${s.id}`;
      if (pk.n) throw new Error("La orden ya tiene pick: no se puede dividir");
      // b556 EFCH: «Pendientes → Dividir»: la parte LISTA (stock del picking, mismo cálculo que paraPiquear) va a la OV nueva (-2…); la original queda -1 con lo que falta
      let listoRes = null;
      if (b.listo) {
        if (!await puedePrepPend(sql, actor)) throw new Error("Tu usuario no tiene permiso para «Preparar orden: Pendientes/dividir». Pídelo en Administración → Usuarios.");
        if (s.is_quote) throw new Error("Solo se dividen órdenes de venta");
        const loc = s.location_id || LOC_PRINCIPAL;
        const LL = await sql`select l.id line_id, l.product_id, l.sku, p.name nombre, l.quantity::float pedido, 0::float pickeado, l.quantity::float pendiente
          from app.sales_order_lines l join app.products p on p.id=l.product_id where l.sales_order_id=${s.id} and coalesce(p.item_type,'stockedProduct')<>'service' and not coalesce(l.is_discarded,false) order by l.line_num`;
        const ids = [
          ...new Set(LL.map((x)=>x.product_id))
        ];
        const st = ids.length ? await sql`select product_id, sum(quantity)::float q from app.stock_levels where product_id = any(${ids}::uuid[]) and location_id=${loc} group by 1` : [];
        const spp = {};
        for (const x of st)spp[x.product_id] = x.q;
        const plan = planListo(LL, spp);
        listoRes = {
          lineas: plan.lineas
        };
        if (!plan.ok) throw new Error(plan.motivo);
        if (b.preview) return ok({
          preview: true,
          ...listoRes,
          va: plan.va
        });
        partes = [
          plan.va
        ];
      }
      // b435: división automática. Lo que hay en stock (o inmediato) se queda en esta orden; lo pendiente va a UNA parte nueva (-2, o -3 si esta ya es -2).
      let autoRes = null;
      if (b.auto) {
        if (s.is_quote) throw new Error("Solo se dividen órdenes de venta");
        const [lso] = s.location_id ? await sql`select name from app.locations where id=${s.location_id}` : [
          null
        ];
        const loc = /consign/i.test(String(lso?.name || "")) ? s.location_id : LOC_PRINCIPAL || s.location_id;
        const root = s.root_number || s.order_number;
        const L = await sql`select l.id, l.line_num, l.product_id, l.quantity::float q, l.sku, p.item_type, p.name nombre,
            coalesce((select sum(sl.quantity) from app.stock_levels sl where sl.product_id=l.product_id and sl.location_id=${loc} and sl.quantity>0),0)::float stock,
            coalesce((select sum(o2.quantity) from app.sales_order_lines o2 join app.sales_orders s2 on s2.id=o2.sales_order_id
               where s2.root_number=${root} and s2.id<>${s.id} and not coalesce(s2.is_cancelled,false) and not coalesce(s2.is_quote,false) and o2.product_id=l.product_id),0)::float hermanas,
            coalesce((select sum(k.quantity) from app.so_pick_lines k join app.sales_orders s3 on s3.id=k.sales_order_id where s3.root_number=${root} and s3.id<>${s.id} and not coalesce(s3.is_cancelled,false) and k.product_id=l.product_id),0)::float hermanas_pick
          from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=${s.id} order by l.line_num`;
        const usado = {};
        const mover = [], det = [];
        let hayDisp = false;
        for (const l of L){
          if (!l.product_id || l.item_type === "service") continue;
          if (usado[l.product_id] === undefined) usado[l.product_id] = Math.max(0, l.hermanas - l.hermanas_pick); // lo que otras partes aún no han piqueado ya está comprometido
          const libre = Math.max(0, l.stock - usado[l.product_id]);
          const toma = Math.min(l.q, libre);
          usado[l.product_id] += toma;
          const falta = mcRound((l.q - toma) * 1e4) / 1e4;
          if (toma > 0) hayDisp = true;
          det.push({
            sku: l.sku,
            nombre: l.nombre,
            cantidad: l.q,
            disponible: toma,
            pendiente: falta
          });
          if (falta > 0) mover.push({
            line_id: l.id,
            quantity: falta
          });
        }
        autoRes = {
          lineas: det
        };
        if (!mover.length) throw new Error("Todo tiene stock ahora: no hace falta dividir esta orden.");
        if (!hayDisp) throw new Error("Nada de esta orden tiene stock todavía: no hace falta dividir, queda toda pendiente.");
        if (b.preview) return ok({
          preview: true,
          ...autoRes,
          va: mover
        });
        partes = [
          mover
        ];
      }
      if (!partes.length) throw new Error("Indica las partes");
      if (partes.some((x)=>!Array.isArray(x) || !x.length)) throw new Error("Cada parte debe tener al menos un producto");
      const creadas = [];
      await sql.begin(async (t)=>{
        const root = rootOf(s.root_number || s.order_number);
        const RX = "^" + root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-(\\d+)$";
        const maxN = async ()=>(await t`select greatest(coalesce((select max(substring(order_number from ${RX})::int) from app.sales_orders where root_number=${root} or order_number like ${root + "-%"}),0), coalesce((select max(substring(number from ${RX})::int) from app.document_numbers where root_number=${root} or number like ${root + "-%"}),0)) n`)[0].n; /* b469: siguiente hermano libre (también números ya usados) */ 
        const sb = splitBase(s.order_number); /* b581: con sufijo ⇒ siguiente hermano en el último nivel; original intacta */ 
        const usados = async (pre)=>(await t`select order_number n from app.sales_orders where order_number like ${pre + "-%"} union select number from app.document_numbers where number like ${pre + "-%"}`).map((x)=>x.n);
        if (!s.split_path && !splitOf(s.order_number)) {
          const [u1] = await t`select 1 x from app.sales_orders where order_number=${root + "-1"} union select 1 from app.document_numbers where number=${root + "-1"} limit 1`;
          const n1 = u1 ? await maxN() + 1 : 1;
          const nn = root + "-" + n1;
          await t`update app.sales_orders set order_number=${nn}, root_number=${root}, split_path=${String(n1)}, parent_number=${root}, version=version+1 where id=${s.id}`;
          await t`insert into app.document_numbers(number,doc_type,root_number,parent_number,split_seq,doc_id) values (${nn},${s.doc_type},${root},${null},${n1},${s.id}) on conflict do nothing`;
        }
        for (const parte of partes){
          const num = sb.sufijo ? siguienteHermano(sb.prefijo, await usados(sb.prefijo)) : root + "-" + (await maxN() + 1);
          const n = Number(num.split("-").pop());
          const { id: _i, inflow_id: _f, order_number: _o, created_at: _c, updated_at: _u, due_date: _d, version: _v, quote_date: _qd, converted_at: _ca, ...copy } = s;
          const [no] = await t`insert into app.sales_orders ${t({
            ...copy,
            order_number: num,
            root_number: root,
            split_path: splitOf(num) || String(n),
            parent_number: root,
            source: "minecore",
            sync_status: "local",
            inflow_timestamp: null,
            created_by: actor,
            subtotal: 0,
            total: 0,
            amount_paid: 0,
            balance: 0
          })} returning id`;
          await t`insert into app.document_numbers(number,doc_type,root_number,split_seq,doc_id) values (${num},${s.doc_type},${root},${n},${no.id}) on conflict do nothing`;
          let ln = 0;
          for (const x of parte){
            const [l] = await t`select * from app.sales_order_lines where id=${x.line_id}::uuid and sales_order_id=${s.id} for update`;
            if (!l) throw new Error("Línea no existe");
            const q = Number(x.quantity);
            if (!(q > 0) || q > Number(l.quantity)) throw new Error("Cantidad a dividir inválida en " + (l.sku || l.description));
            const rp = entRepartir(l, Number(l.quantity) - q);
            const f = (qq)=>r2(qq * Number(l.unit_price) * (1 - Number(l.discount_pct) / 100));
            await t`insert into app.sales_order_lines ${t({
              sales_order_id: no.id,
              line_num: ++ln,
              product_id: l.product_id,
              sku: l.sku,
              description: l.description,
              quantity: q,
              uom: l.uom,
              unit_price: l.unit_price,
              discount_pct: l.discount_pct,
              discount_is_percent: true,
              discount_value: r2(q * Number(l.unit_price) - f(q)),
              subtotal: f(q),
              tax_rate: l.tax_rate,
              // b435: el plazo ofrecido en la cotización viaja a la parte (antes solo se copiaba el texto y se perdía el reparto)
              plazo_entrega: Number(l.quantity) - q > 0 ? rp.va.texto || l.plazo_entrega : l.plazo_entrega,
              entrega: Number(l.quantity) - q > 0 ? rp.va.entrega ? t.json(rp.va.entrega) : null : l.entrega ? t.json(l.entrega) : entArmar(entPartes(l)).entrega ? t.json(entArmar(entPartes(l)).entrega) : null
            })}`;
            const rest = Number(l.quantity) - q;
            if (rest > 0) await t`update app.sales_order_lines set quantity=${rest}, subtotal=${f(rest)}, discount_value=${r2(rest * Number(l.unit_price) - f(rest))}, plazo_entrega=${rp.queda.texto || l.plazo_entrega}, entrega=${rp.queda.entrega ? t.json(rp.queda.entrega) : null} where id=${l.id}`;
            else await t`delete from app.sales_order_lines where id=${l.id}`;
          }
          creadas.push(no.id);
        }
        // b435: la orden original nunca queda vacía ($0)
        const [qq] = await t`select count(*)::int n from app.sales_order_lines where sales_order_id=${s.id}`;
        if (!qq.n) throw new Error("La orden original quedaría sin productos: no se divide así");
      });
      for (const id of [
        s.id,
        ...creadas
      ]){
        await recalc(id);
        await enqueue("splitOrder", id, {
          de: s.order_number
        });
      }
      await audit("dividir", s.id, {
        partes: creadas.length
      });
      const nums = await sql`select id, order_number from app.sales_orders where id = any(${[
        s.id,
        ...creadas
      ]}::uuid[]) order by order_number`;
      return ok({
        ordenes: nums,
        ...autoRes ? {
          auto: autoRes
        } : {},
        ...listoRes ? {
          listo: listoRes,
          nueva: creadas[0]
        } : {}
      });
    }
    if (op === "portal_revisar") {
      const [s] = await sql`update app.sales_orders set portal=portal || ${sql.json({
        revisado: {
          por: actor || "admin",
          at: new Date().toISOString(),
          como: "enviada"
        }
      })} where id=${String(b.id)}::uuid and portal is not null returning id, order_number`;
      if (!s) throw new Error("No es una solicitud de cliente");
      await audit("portal_revisar", s.id, {});
      await sql`update app.precot set estado='CREADA', inflow_num=${s.order_number}, fecha_creada=coalesce(fecha_creada, now()), updated_at=now() where sales_order_id=${s.id} and estado='NUEVA'`.catch(()=>null); // r525: «Marcar enviada» = Lista
      return ok({
        id: s.id,
        order_number: s.order_number
      });
    }
    if (op === "cancel_preview") return ok(await cancelarOp("so_cancel_preview", b, sql, actor)); // r564
    // r564 REGLA PERMANENTE: cancelar (o restock de una cancelada) devuelve TODO lo alistado/despachado a su bodega/sububicación de origen, en Minecore e inFlow, idempotente.
    const devolverTodo = async (s)=>{
      const rv = await sql.begin((t)=>revertPending(t, s.id));
      const out = {
        devueltas: [],
        revertidas: rv.map((x)=>({
            qty: -Number(x.delta),
            subloc: x.sublocation
          }))
      };
      let errInflow = null;
      try {
        await sql.begin(async (t)=>{
          const r = await restockLocal(t, s, actor);
          if (r.ids.length && !inflowOffSync()) {
            if (!s.inflow_id) throw new Error("La OV no está en inFlow");
            await pushRestockInflow(t, s, inflow);
          }
          out.devueltas = r.devueltas;
        });
      } catch (e) {
        errInflow = String(e.message || e).slice(0, 400);
      }
      let respaldo = null, errRespaldo = null;
      if (errInflow) {
        try {
          const r = await sql.begin((t)=>restockAjuste(t, s, actor, errInflow));
          if (r.ids.length) {
            respaldo = r.ajuste;
            out.devueltas = r.devueltas;
          }
        } catch (e) {
          errRespaldo = String(e.message || e).slice(0, 300);
        }
      }
      const sin = (await cancelPlan(sql, s.id)).reduce((a, x)=>a + x.q, 0);
      const todas = [
        ...out.devueltas,
        ...out.revertidas
      ];
      const res = {
        devueltas: out.devueltas,
        revertidas: out.revertidas,
        sin_devolver: sin,
        error_inflow: errInflow,
        respaldo_ajuste: respaldo,
        error_respaldo: errRespaldo,
        mensaje: avisoCancel(todas, sin) + (respaldo ? ` (por ajuste ${respaldo}; inFlow no aceptó la devolución en la orden)` : errInflow ? " (inFlow no aceptó la devolución: " + errInflow.slice(0, 160) + ")" : "")
      };
      if (todas.length) await audit("devolver_por_cancelacion", s.id, res);
      return res;
    };
    if (op === "cancel") {
      const s = await getSo(b);
      if (s.is_invoiced && !s.is_quote) throw new Error("Orden facturada: anula primero la factura SRI (no se toca la factura desde aquí)");
      if (s.is_cancelled) throw new Error("La orden ya está cancelada");
      const [cu] = await sql`select inflow_id from app.customers where id=${s.customer_id}`;
      if (s.inflow_id && emisorOk("cancel", cu?.inflow_id || null)) {
        const dev = await devolverTodo(s); // r564: primero devolver; si inFlow no acepta, se cancela igual pero con advertencia roja (sin_devolver>0)
        const [ob] = await sql`insert into app.so_outbox(actor,op,sales_order_id,payload,inflow_request,status,mode,attempts) values (${actor},'cancelOrder',${s.id},'{}',${sql.json({
          post: `/sales-orders/${s.inflow_id}/quick-cancel`
        })},'enviando','real',1) returning id`;
        try {
          await inflow("POST", `/sales-orders/${s.inflow_id}/quick-cancel`);
          const rb = await inflow("GET", `/sales-orders/${s.inflow_id}`);
          if (rb.isCancelled !== true) throw new Error("inFlow no confirmó la cancelación");
          await sql`update app.so_outbox set status='verificado', sent_at=now(), readback=${sql.json({
            isCancelled: rb.isCancelled,
            orderNumber: rb.orderNumber
          })} where id=${ob.id}`;
          await sql`update app.sales_orders set is_cancelled=true, estado='cancelada', sync_status='synced', sync_error=null, updated_by=${actor}, version=version+1 where id=${s.id}`;
          await audit("cancelar", s.id, {
            inflow: true,
            ...dev
          });
          try {
            await pullOrder(sql, s.inflow_id);
          } catch (e) {
            console.error("cancel pullOrder", String(e).slice(0, 300));
          }
          return ok({
            inflow: "verificado",
            ...dev
          });
        } catch (e) {
          await sql`update app.so_outbox set status='error', error=${String(e).slice(0, 400)} where id=${ob.id}`;
          throw new Error(String(e.message || e) + (dev.devueltas.length ? " · (el stock ya se devolvió: " + dev.mensaje + ")" : ""));
        }
      }
      // sin inFlow/emisor: solo revertir lo local; lo ya enviado a inFlow no puede devolverse sin inFlow ⇒ advertencia
      const rv = await sql.begin((t)=>revertPending(t, s.id));
      const aj = await sql.begin((t)=>restockAjuste(t, s, actor, "Cancelación en Minecore")); // r566: lo ya enviado vuelve igual (ajuste ligado)
      await sql`update app.sales_orders set is_cancelled=true, estado='cancelada', updated_by=${actor}, version=version+1 where id=${s.id}`;
      const sin = (await cancelPlan(sql, s.id)).reduce((a, x)=>a + x.q, 0);
      const revs = rv.map((x)=>({
          qty: -Number(x.delta),
          subloc: x.sublocation
        }));
      await audit("cancelar", s.id, {
        revertidas: revs,
        devueltas: aj.devueltas,
        respaldo_ajuste: aj.ajuste,
        sin_devolver: sin
      });
      await enqueue("cancelOrder", s.id, {});
      return ok({
        inflow: "pendiente",
        devueltas: aj.devueltas,
        revertidas: revs,
        respaldo_ajuste: aj.ajuste,
        sin_devolver: sin,
        mensaje: avisoCancel([
          ...aj.devueltas,
          ...revs
        ], sin)
      });
    }
    // r568: chequeo permanente — contenedores repetidos entre envíos en inFlow → Aviso que abre la OV
    if (op === "scan_dup_envios") {
      const halla = [];
      let after = null, n = 0;
      for(let pg = 0; pg < 60; pg++){
        const r = await inflow("GET", `/sales-orders?include=shipLines&count=100${after ? "&after=" + after : ""}`);
        if (!Array.isArray(r) || !r.length) break;
        for (const o of r){
          n++;
          const d = dupContenedores(o.shipLines);
          if (d.length) halla.push({
            ov: o.orderNumber,
            inflow_id: o.salesOrderId,
            dups: d
          });
        }
        after = r[r.length - 1].salesOrderId;
        if (r.length < 100) break;
      }
      if (!b.prueba) for (const h of halla){
        const tx = `${h.ov} · ${mensajeDup(h.dups, "")}`;
        await sql`insert into app.avisos(tipo,ref,texto,destino,para) values ('inflow_envio_dup', ${"dupenv:" + h.ov}, ${tx}, 'vov', 'admin') on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto`.catch(()=>null);
      }
      // r568c: devoluciones duplicadas (cancelOrder + ajuste enviados a inFlow para la misma OV)
      const devdup = await sql.unsafe(SQL_DEV_DUP);
      if (!b.prueba) for (const x of devdup)await sql`insert into app.avisos(tipo,ref,texto,destino,para) values ('inflow_dev_dup', ${"devdup:" + x.order_number + ":" + x.ajuste}, ${`${x.order_number} · posible devolución doble en inFlow: cancelación (quick-cancel) + ajuste ${x.ajuste}. Revisar stock en inFlow.`}, 'vov', 'admin') on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto`.catch(()=>null);
      return ok({
        revisadas: n,
        hallazgos: halla,
        devoluciones_dobles: devdup
      });
    }
    if (op === "cuadre_stock_live") return ok({
      apagado: true,
      nota: "inFlow cerrado: ya no se compara stock con inFlow"
    }); /* inflow-cleanup F3 */ 
    if (op === "pullOrder") {
      const id = String(b.inflow_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("inflow_id inválido");
      await sql`update app.sales_orders set sync_status='synced', sync_error=null where inflow_id=${id}::uuid and sync_status in ('pendiente','enviando','error')`;
      const r = await pullOrder(sql, id);
      const [x] = await sql`select id, order_number, is_quote, estado from app.sales_orders where inflow_id=${id}::uuid`;
      return ok({
        orden: x,
        inflow_number: r.orderNumber
      });
    }
    // ===== b274: sububicación obligatoria y con stock suficiente (causa raíz MCOR-SO-001223: pick en CONSIGNACIÓN con sububicación vacía)
    const nrm = (x)=>String(x ?? "").trim().toUpperCase();
    const sinTil = (x)=>x.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const consigSub = async (soId, loc)=>{
      const [c] = await sql`select c.name from app.sales_orders s join app.customers c on c.id=s.customer_id where s.id=${soId}`;
      const cn = sinTil(nrm(c?.name));
      const subs = (await sql`select distinct sublocation from app.stock_levels where location_id=${loc}`).map((r)=>String(r.sublocation));
      const hit = subs.filter((x)=>{
        const k = sinTil(nrm(x)).replace(/^CONSIGNACION\s+/, "");
        return /^CONSIGNACION\s+/.test(sinTil(nrm(x))) && k && cn.includes(k.split(/\s+/)[0]) && cn.startsWith(k.split(/\s+/)[0]);
      });
      if (new Set(hit.map(nrm)).size !== 1) throw new Error("No encuentro la sububicación de consignación del cliente «" + (c?.name || "") + "» (esperaba «CONSIGNACIÓN " + (cn.split(/\s+/)[0] || "…") + "»). Revísala en Inventario.");
      return hit[0];
    };
    // b466 REGLA EFCH: un pick/salida que deja stock negativo NO se bloquea ni pasa en silencio: pide aprobación (aprobar_negativo) y registra quién/cuándo.
    const negAprob = [];
    const negativo = async (pid, loc, sub, hay, q, sku)=>{
      const [px] = await sql`select p.sku, p.name, lo.name bodega from app.products p, app.locations lo where p.id=${pid} and lo.id=${loc}`;
      const n = Math.round((q - Math.max(hay, 0) + Math.min(hay, 0)) * 1000) / 1000;
      const queda = Math.round((hay - q) * 1000) / 1000;
      const info = {
        product_id: pid,
        sku: px?.sku || sku || "",
        producto: px?.name || "",
        bodega: px?.bodega || "",
        sublocation: sub || "",
        hay,
        piden: q,
        queda
      };
      if (/consign/i.test(String(px?.bodega || ""))) {
        const e = new Error(MSG_CONSIG(Math.max(hay, 0)) + " (" + info.sku + " " + info.producto + ": se piden " + q + ")");
        e.consig = info;
        throw e;
      }
      if (!b.aprobar_negativo) {
        const e = new Error("Tu stock va a quedar en −" + Math.abs(queda) + " (" + info.sku + " " + info.producto + ", " + info.bodega + (sub ? " " + sub : "") + "). ¿Aprobar?");
        e.negativo = info;
        throw e;
      }
      const i = negAprob.findIndex((y)=>y.product_id === pid && y.sublocation === info.sublocation);
      if (i >= 0) negAprob.splice(i, 1);
      negAprob.push(info);
      void n;
    };
    const avisarNeg = async (s)=>{
      for (const x of negAprob.splice(0)){
        const tx = "Stock negativo aprobado por " + actor + " · " + x.sku + " " + x.producto + " · " + x.bodega + (x.sublocation ? " " + x.sublocation : "") + " queda en " + x.queda + " · " + (s?.order_number || "");
        await sql`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'negativo_aprobado',${s?.id || null},${sql.json({
          ...x,
          at: new Date().toISOString()
        })})`;
        await sql`insert into app.avisos(tipo,ref,texto,destino) values ('stock_negativo',${(s?.order_number || "") + "|" + x.product_id + "|" + Date.now()},${tx},${"vov"})`.catch(()=>{});
      }
    };
    const stockEn = async (pid, loc, sub)=>{
      const r = await sql`select sublocation, quantity::float q from app.stock_levels where product_id=${pid} and location_id=${loc} and serial='' and upper(trim(coalesce(sublocation,'')))=${nrm(sub)} order by quantity desc`;
      return {
        sub: r[0]?.sublocation ?? nrm(sub),
        q: r.reduce((a, x)=>a + x.q, 0)
      };
    };
    const exigir = async (pid, loc, sub, q, sku)=>{
      if (!nrm(sub)) {
        const [lx] = await sql`select name from app.locations where id=${loc}`;
        if (/consign/i.test(String(lx?.name || ""))) throw new Error("Falta la sububicación de " + (sku || "un producto") + ": es obligatoria para piquear en consignación");
        const st0 = await stockEn(pid, loc, "");
        if (st0.q + 1e-9 < q) {
          const [tot] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${pid} and location_id=${loc} and serial=''`;
          if (tot.q + 1e-9 >= q) throw new Error("Falta la sububicación de " + (sku || "un producto") + ": sin sububicación solo hay " + st0.q + ", se piden " + q + ". Elige la sububicación.");
          await negativo(pid, loc, "", st0.q, q, sku);
        }
        return "";
      }
      const st = await stockEn(pid, loc, sub);
      if (st.q + 1e-9 < q) await negativo(pid, loc, st.sub, st.q, q, sku);
      return st.sub;
    };
    if (op === "fulfill") {
      const s = await getSo(b);
      await chkBloq(s);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      const [lso] = s.location_id ? await sql`select name from app.locations where id=${s.location_id}` : [
        null
      ];
      const esConsig = /consign/i.test(String(lso?.name || ""));
      const loc = esConsig ? s.location_id : LOC_PRINCIPAL || s.location_id;
      if (!loc) throw new Error("La orden no tiene bodega de despacho");
      const [ln] = await sql`select name from app.locations where id=${loc}`;
      const cSub = esConsig ? nrm(await consigSub(s.id, loc)) : null;
      const L = await sql`select l.id, l.line_num, l.product_id, l.description, l.uom, l.quantity::float q, p.sku, p.name nombre, p.item_type, coalesce(p.default_sublocation,'') sub_def,
          0::float picked
        from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=${s.id} order by l.line_num`;
      // r570 REGLA EFCH t1312: lo ya preparado se asigna POR PRODUCTO (line_num de so_pick_lines no es confiable tras editar/sync inFlow).
      // Fulfill solo exige stock de lo que AÚN falta preparar; lo preparado+empacado va directo a Ship.
      {
        const PK = await sql`select product_id, sum(quantity)::float q from app.so_pick_lines where sales_order_id=${s.id} and product_id is not null group by product_id`;
        const rest = new Map(PK.map((x)=>[
            String(x.product_id),
            x.q
          ]));
        for (const l of L){
          const k = String(l.product_id || "");
          const r0 = rest.get(k) || 0;
          const t = Math.min(r0, l.q);
          l.picked = t;
          if (k) rest.set(k, mcRound((r0 - t) * 1e4) / 1e4);
        }
      }
      // r570 REGLA EFCH t1313: acta de entrega recibida ⇒ ENTREGADA = DESPACHADA. Nunca se pide stock.
      const [actaF] = await sql`select id, receptor, entregado_at from app.so_entregas where sales_order_id=${s.id} and estado='entregado' order by entregado_at limit 1`;
      // r571 REGLA EFCH t1314: varias actas por orden; cada acta cubre SUS productos/cantidades (app.so_recibido_lineas, por producto).
      if (actaF) {
        const CV = await sql`select product_id::text p, cubierto::float c from app.so_recibido_lineas(${s.id}::uuid)`;
        const cub = new Map(CV.map((x)=>[
            x.p,
            x.c
          ]));
        for (const l of L){
          const k = String(l.product_id || "");
          const c0 = cub.get(k) || 0;
          const t = Math.min(c0, l.q);
          l.picked = Math.max(l.picked, t);
          if (k) cub.set(k, c0 - t);
        }
      }
      const plan = [], falta = [];
      for (const l of L){
        const pend = mcRound((l.q - l.picked) * 1e4) / 1e4;
        if (!(pend > 0)) continue;
        if (!l.product_id || l.item_type === "service") continue; // servicios / texto libre: no se pickean
        const st = await sql`select sublocation, quantity::float q from app.stock_levels where product_id=${l.product_id} and location_id=${loc} and serial='' and quantity>0 and trim(sublocation)<>''
            and (${cSub}::text is null or upper(trim(sublocation))=${cSub}) order by (upper(trim(sublocation))=upper(trim(${l.sub_def}))) desc, quantity desc`;
        let r = pend;
        const toma = [];
        for (const x of st){
          if (r <= 0) break;
          const t = Math.min(r, x.q);
          toma.push({
            sublocation: x.sublocation,
            q: mcRound(t * 1e4) / 1e4
          });
          r = mcRound((r - t) * 1e4) / 1e4;
        }
        const disp = st.reduce((a, x)=>a + x.q, 0);
        plan.push({
          line_id: l.id,
          sku: l.sku,
          nombre: l.nombre || l.description,
          pendiente: pend,
          disponible: disp,
          toma,
          falta: r > 0 ? r : 0
        });
        if (r > 0) falta.push({
          sku: l.sku,
          nombre: l.nombre,
          pendiente: pend,
          disponible: disp,
          falta: r
        });
      }
      const resumen = {
        bodega: ln?.name || "",
        consignacion: esConsig,
        acta: actaF || null,
        lineas: plan,
        faltantes: falta
      };
      if (!plan.length) {
        const sinPack = await sql`select k.product_id, max(k.description) description, (sum(k.quantity) - coalesce((select sum(pl.quantity) from app.so_package_lines pl join app.so_packages pp on pp.id=pl.package_id where pp.sales_order_id=${s.id} and pl.product_id is not distinct from k.product_id),0))::float q
          from app.so_pick_lines k where k.sales_order_id=${s.id} group by k.product_id having sum(k.quantity) - coalesce((select sum(pl.quantity) from app.so_package_lines pl join app.so_packages pp on pp.id=pl.package_id where pp.sales_order_id=${s.id} and pl.product_id is not distinct from k.product_id),0) > 0`;
        const [nsh] = await sql`select count(*)::int n from app.so_shipments where sales_order_id=${s.id}`;
        if (actaF && !sinPack.length && !nsh.n && !b.confirmar) return ok({
          ...resumen,
          preview: true,
          solo_pack_ship: true,
          solo_ship: true,
          sin_pack: []
        });
        if (!sinPack.length && nsh.n) return ok({
          ...resumen,
          ya: true,
          mensaje: "La orden ya está completamente despachada (nada pendiente)"
        });
        if (!b.confirmar) return ok({
          ...resumen,
          preview: true,
          solo_pack_ship: true,
          solo_ship: !sinPack.length,
          sin_pack: sinPack
        });
        const clave = String(b.clave || "");
        if (!clave) throw new Error("Falta clave de confirmación");
        const [prev] = await sql`select id from app.so_audit where sales_order_id=${s.id} and op='fulfill' and data->>'clave'=${clave} limit 1`;
        if (prev) return ok({
          ...resumen,
          ya: true,
          mensaje: "Este Fulfill ya se ejecutó"
        });
        await sql.begin(async (t)=>{
          await t`select id from app.sales_orders where id=${s.id} for update`;
          await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'fulfill',${s.id},${t.json({
            clave,
            solo_pack_ship: true
          })})`;
          const now = new Date().toISOString();
          const conts = [];
          if (sinPack.length) {
            const [pk] = await t`select coalesce(max(package_no),0)::int n from app.so_packages where sales_order_id=${s.id}`;
            const pkgId = crypto.randomUUID();
            await t`insert into app.so_packages ${t({
              id: pkgId,
              sales_order_id: s.id,
              package_no: pk.n + 1,
              container: String(pk.n + 1)
            })}`;
            conts.push(String(pk.n + 1));
            for (const x of sinPack)await t`insert into app.so_package_lines ${t({
              id: crypto.randomUUID(),
              package_id: pkgId,
              product_id: x.product_id,
              quantity: x.q,
              description: x.description || null
            })}`;
          }
          const enviados = (await t`select coalesce(array_agg(c),'{}') a from app.so_shipments, unnest(containers) c where sales_order_id=${s.id}`)[0].a;
          for (const c of (await t`select container from app.so_packages where sales_order_id=${s.id}`))if (!enviados.includes(String(c.container)) && !conts.includes(String(c.container))) conts.push(String(c.container));
          if (conts.length || actaF) await t`insert into app.so_shipments ${t({
            sales_order_id: s.id,
            carrier: b.transportista || null,
            tracking_number: b.guia || null,
            containers: conts.length ? conts : null,
            shipped_date: now,
            shipped_by: actor
          })}`;
          await t`update app.sales_orders set shipped_date=${now} where id=${s.id}`;
        });
        const [v] = await sql`select * from app.v_so_status where sales_order_id=${s.id}`;
        await sql`update app.sales_orders set is_fully_picked=${v.pick_estado === "completo"}, inventory_status=case when ${v.pick_estado}='completo' then 'fulfilled' else 'started' end, /* r505: estado lo deriva app.so_estado_calc (trigger) */ version=version+1 where id=${s.id}`;
        const ob = await enqueue("ship", s.id, {
          fulfill: clave
        });
        return ok({
          ...resumen,
          hecho: true,
          estados: v,
          outbox: ob
        });
      }
      if (!b.confirmar) return ok({
        ...resumen,
        preview: true
      });
      // idempotencia: misma clave ⇒ no repetir
      const clave = String(b.clave || "");
      if (!clave) throw new Error("Falta clave de confirmación");
      const [prev] = await sql`select id from app.so_audit where sales_order_id=${s.id} and op='fulfill' and data->>'clave'=${clave} limit 1`;
      if (prev) return ok({
        ...resumen,
        ya: true,
        mensaje: "Este Fulfill ya se ejecutó"
      });
      if (falta.length && !b.parcial) throw new Error("Falta stock en " + falta.length + " línea(s): " + falta.map((f)=>f.sku + " (faltan " + f.falta + ")").join(", ") + ". Confirma Fulfill parcial o repón stock.");
      {
        const ag = {};
        for (const x of plan)for (const tk of x.toma)if (tk.q > 0) {
          const [l] = L.filter((y)=>y.id === x.line_id);
          await exigir(l.product_id, loc, tk.sublocation, tk.q, l.sku);
          if (l.product_id) ag[l.product_id] = (ag[l.product_id] || 0) + Number(tk.q);
        }
        for(const k in ag)await chkPrepick(k, loc, s.id, ag[k]); // b584
      }
      const picks = [];
      await sql.begin(async (t)=>{
        // b586: bloqueos Pre-preparar de TODOS los productos, en orden por product_id (igual que prepick_reservar), antes de cualquier movimiento.
        for (const pid of [
          ...new Set(plan.flatMap((x)=>x.toma.some((tk)=>tk.q > 0) ? L.filter((y)=>y.id === x.line_id).map((l)=>l.product_id).filter(Boolean) : []))
        ].map(String).sort())await t`select pg_advisory_xact_lock(hashtext(${"prepick:" + pid + ":" + loc}))`;
        await t`select id from app.sales_orders where id=${s.id} for update`;
        await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'fulfill',${s.id},${t.json({
          clave,
          plan,
          parcial: !!b.parcial
        })})`;
        const now = new Date().toISOString();
        const [pk] = await t`select coalesce(max(package_no),0)::int n from app.so_packages where sales_order_id=${s.id}`;
        const pkgId = crypto.randomUUID();
        let algo = false;
        for (const x of plan)for (const tk of x.toma){
          if (!(tk.q > 0)) continue;
          const [l] = L.filter((y)=>y.id === x.line_id);
          const [pl] = await t`insert into app.so_pick_lines ${t({
            sales_order_id: s.id,
            line_num: l.line_num,
            product_id: l.product_id,
            description: l.description,
            quantity: tk.q,
            uom: l.uom,
            location_id: loc,
            sublocation: tk.sublocation || null,
            pick_date: now,
            picked_by: actor
          })} returning id`;
          picks.push({
            l,
            pl: pl.id,
            tk
          });
          if (l.product_id) await localMoves([
            {
              product_id: l.product_id,
              location_id: loc,
              sublocation: tk.sublocation,
              delta: -tk.q,
              kind: "pick",
              sales_order_id: s.id,
              pick_line_id: pl.id
            }
          ], t); // b584: dentro de la transacción del Fulfill
          algo = true;
        }
        if (!algo) throw new Error("Nada que despachar con el stock disponible");
        await t`insert into app.so_packages ${t({
          id: pkgId,
          sales_order_id: s.id,
          package_no: pk.n + 1,
          container: String(pk.n + 1)
        })}`;
        const agg = {};
        for (const p of picks){
          const k = p.l.product_id || p.l.description;
          (agg[k] ||= {
            product_id: p.l.product_id,
            description: p.l.description,
            q: 0
          }).q += p.tk.q;
        }
        for(const k in agg)await t`insert into app.so_package_lines ${t({
          id: crypto.randomUUID(),
          package_id: pkgId,
          product_id: agg[k].product_id,
          quantity: agg[k].q,
          description: agg[k].description || null
        })}`;
        await t`insert into app.so_shipments ${t({
          sales_order_id: s.id,
          carrier: b.transportista || null,
          tracking_number: b.guia || null,
          containers: [
            String(pk.n + 1)
          ],
          shipped_date: now,
          shipped_by: actor
        })}`;
        await t`update app.sales_orders set shipped_date=${now} where id=${s.id}`;
      });
      const [v] = await sql`select * from app.v_so_status where sales_order_id=${s.id}`;
      await sql`update app.sales_orders set is_fully_picked=${v.pick_estado === "completo"}, inventory_status=case when ${v.pick_estado}='completo' then 'fulfilled' else 'started' end, /* r505: estado lo deriva app.so_estado_calc (trigger) */ version=version+1 where id=${s.id}`;
      const ob = await enqueue("ship", s.id, {
        fulfill: clave
      }); // un trabajo = PUT completo pick+pack+ship (equivale al Fulfill de inFlow)
      return ok({
        ...resumen,
        hecho: true,
        estados: v,
        outbox: ob
      });
    }
    // ===== b272: edición de Pick / Pack / Ship (orden inverso como inFlow: deshaz Ship → Pack → Pick). Espejo: un PUT completo pick/pack/ship (mismos IDs).
    const reestado = async (soId)=>{
      const [v] = await sql`select * from app.v_so_status where sales_order_id=${soId}`;
      const [sh] = await sql`select max(shipped_date) d from app.so_shipments where sales_order_id=${soId}`;
      await sql`update app.sales_orders set shipped_date=${sh?.d || null}, is_fully_picked=${v.pick_estado === "completo"}, inventory_status=case when ${v.pick_estado}='completo' then 'fulfilled' when ${v.pick_estado}='pendiente' then 'unfulfilled' else 'started' end,
        /* r505: estado lo deriva app.so_estado_calc (trigger) */ version=version+1 where id=${soId}`;
      return v;
    };
    if (op === "pick_edit" || op === "pick_undo") {
      const s = await getSo(b);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      const [nsh] = await sql`select count(*)::int n from app.so_shipments where sales_order_id=${s.id}`;
      if (nsh.n) throw new Error("La orden ya fue enviada (Ship): deshaz el envío primero");
      const [npk] = await sql`select count(*)::int n from app.so_packages where sales_order_id=${s.id}`;
      if (npk.n) throw new Error("La orden ya está empacada (Pack): deshaz el empaque primero");
      const ids = op === "pick_undo" && b.todo ? (await sql`select id from app.so_pick_lines where sales_order_id=${s.id}`).map((x)=>x.id) : [
        String(b.pick_id)
      ];
      for (const pid of ids){
        const [k] = await sql`select * from app.so_pick_lines where id=${pid}::uuid and sales_order_id=${s.id}`;
        if (!k) throw new Error("Pick no existe");
        if (op === "pick_edit" && k.product_id && Number(b.quantity) > Number(k.quantity)) await chkPrepick(k.product_id, b.location_id || k.location_id, s.id, Number(b.quantity) - ((b.location_id || k.location_id) === k.location_id ? Number(k.quantity) : 0)); // b584
        if (k.product_id) await localMoves([
          {
            product_id: k.product_id,
            location_id: k.location_id,
            sublocation: k.sublocation || "",
            delta: Number(k.quantity),
            kind: "pick",
            sales_order_id: s.id,
            pick_line_id: k.id
          }
        ]);
        if (op === "pick_undo") {
          await sql`delete from app.so_pick_lines where id=${k.id}`;
          continue;
        }
        const q = Number(b.quantity);
        if (!(q > 0)) throw new Error("Cantidad inválida (para quitar usa Deshacer)");
        const [l] = await sql`select quantity::float q, (select coalesce(sum(quantity),0)::float from app.so_pick_lines where sales_order_id=${s.id} and line_num=${k.line_num} and id<>${k.id}) otros from app.sales_order_lines where sales_order_id=${s.id} and line_num=${k.line_num}`;
        if (l && q + l.otros > l.q + 1e-6) throw new Error("No puedes pickear más de lo pedido (" + l.q + ")");
        const loc = b.location_id || k.location_id;
        let sub = nrm(b.sublocation ?? k.sublocation);
        const [lso2] = await sql`select name from app.locations where id=${loc}`;
        if (/consign/i.test(String(lso2?.name || ""))) sub = nrm(await consigSub(s.id, loc));
        if (k.product_id) {
          try {
            sub = await exigir(k.product_id, loc, sub, q, k.description || "");
          } catch (e) {
            await localMoves([
              {
                product_id: k.product_id,
                location_id: k.location_id,
                sublocation: k.sublocation || "",
                delta: -Number(k.quantity),
                kind: "pick",
                sales_order_id: s.id,
                pick_line_id: k.id
              }
            ]);
            throw e;
          }
        }
        await sql`update app.so_pick_lines set quantity=${q}, location_id=${loc}, sublocation=${sub || null}, picked_by=${actor} where id=${k.id}`;
        if (k.product_id) await localMoves([
          {
            product_id: k.product_id,
            location_id: loc,
            sublocation: sub,
            delta: -q,
            kind: "pick",
            sales_order_id: s.id,
            pick_line_id: k.id
          }
        ]);
      }
      const v = await reestado(s.id);
      await audit(op, s.id, b);
      const ob = await enqueue("pick", s.id, {
        [op]: ids
      });
      const ap = op === "pick_edit" ? await autoPack(s.id, b.cajas_linea) : null; // b470
      const negativos = negAprob.slice();
      await avisarNeg(s);
      return ok({
        negativos,
        estados: ap?.estados || v,
        outbox: ob,
        auto_pack: ap
      });
    }
    if (op === "auto_pack") {
      const s = await getSo(b);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      const ap = await autoPack(s.id, null);
      const [v] = await sql`select * from app.v_so_status where sales_order_id=${s.id}`;
      return ok({
        auto_pack: ap,
        estados: v
      });
    }
    if (op === "pack_undo") {
      const s = await getSo(b);
      const [nsh] = await sql`select count(*)::int n from app.so_shipments where sales_order_id=${s.id}`;
      if (nsh.n) throw new Error("La orden ya fue enviada (Ship): deshaz el envío primero");
      if (b.package_id) await sql`delete from app.so_packages where id=${String(b.package_id)}::uuid and sales_order_id=${s.id}`;
      else await sql`delete from app.so_packages where sales_order_id=${s.id}`;
      const v = await reestado(s.id);
      await audit(op, s.id, b);
      const ob = await enqueue("pack", s.id, {
        pack_undo: b.package_id || "todo"
      });
      return ok({
        estados: v,
        outbox: ob
      });
    }
    if (op === "ship_edit" || op === "ship_undo") {
      const s = await getSo(b);
      const [x] = await sql`select id from app.so_shipments where id=${String(b.ship_id)}::uuid and sales_order_id=${s.id}`;
      if (!x) throw new Error("Envío no existe");
      if (op === "ship_undo") {
        await sql`delete from app.so_shipments where id=${x.id}`;
        // b439: sin envíos ⇒ la entrega deja de valer (vuelve a «Entregar orden»; el PDF Recibido queda como historial)
        const [rest] = await sql`select count(*)::int n from app.so_shipments where sales_order_id=${s.id}`;
        if (!rest.n) {
          const an = await sql`update app.so_entregas set estado='anulada', nota=left(concat_ws(' · ', nullif(nota,''), ${"Anulada al deshacer el envío · " + (actor || "") + " · " + new Date().toISOString()}::text), 500) where sales_order_id=${s.id} and estado='entregado' returning id`;
          await sql`update app.sales_orders set entregado_at=null, entregado_por=null where id=${s.id} and entregado_at is not null`;
          if (an.length) b.entregas_anuladas = an.length;
        }
      } else await sql`update app.so_shipments set shipped_date=coalesce(${b.fecha ? new Date(String(b.fecha).length <= 10 ? b.fecha + "T12:00:00-05:00" : b.fecha).toISOString() : null}::timestamptz, shipped_date), carrier=${b.transportista ?? null}, tracking_number=${b.guia ?? null} where id=${x.id}`;
      const v = await reestado(s.id);
      await audit(op, s.id, b);
      const ob = await enqueue("ship", s.id, {
        [op]: x.id
      });
      return ok({
        estados: v,
        outbox: ob
      });
    }
    // ===== b272: edición de pagos (admin). Supabase original; espejo inFlow con el mismo ID de línea (editar = mismo PUT; borrar = quitar esa línea).
    if (op === "payment_edit" || op === "payment_delete") {
      const s = await getSo(b);
      const [p] = await sql`select * from app.so_payments where id=${String(b.pay_id)}::uuid and sales_order_id=${s.id}`;
      if (!p) throw new Error("Pago no existe");
      await sql`update app.sales_orders set sync_status='pendiente' where id=${s.id}`; // b343: marcar ANTES de tocar el pago (el refresco desde inFlow no pisa OV pendientes)
      let borrar = [];
      if (op === "payment_delete") {
        borrar = [
          p.inflow_id || p.id
        ];
        await sql`delete from app.so_payments where id=${p.id}`;
      } else {
        const a = r2(b.amount ?? p.amount);
        if (!(a !== 0)) throw new Error("Monto inválido");
        const met = b.metodo ?? p.payment_method;
        const f = b.fecha ? new Date(String(b.fecha).length <= 10 ? b.fecha + "T12:00:00-05:00" : b.fecha).toISOString() : p.date_paid;
        if (/^RETENCI/i.test(String(met || "")) && a < 0) throw new Error("Una retención no puede ser negativa");
        const [ot] = await sql`select round(coalesce(sum(amount),0),2)::float o, (select total::float from app.sales_orders where id=${s.id}) tot from app.so_payments where sales_order_id=${s.id} and id<>${p.id}`;
        if (ot.o + a > ot.tot + 0.05) throw new Error("Los pagos (" + r2(ot.o + a) + ") superarían el total (" + ot.tot + ")");
        await sql`update app.so_payments set amount=${a}, date_paid=${f}, payment_method=${met || null}, payment_type=${a < 0 ? "Refund" : "Payment"}, reference_number=${b.referencia ?? p.reference_number}, remarks=${b.nota ?? p.remarks} where id=${p.id}`;
      }
      await recalc(s.id);
      await audit(op, s.id, {
        ...b,
        antes: p
      });
      const ob = await enqueue("payment", s.id, {
        [op]: p.id,
        borrar
      });
      const [x] = await sql`select amount_paid::float, balance::float, payment_status from app.sales_orders where id=${s.id}`;
      return ok({
        ...x,
        outbox: ob
      });
    }
    if (op === "pick") {
      const s = await getSo(b);
      await chkBloq(s);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      const [lso] = s.location_id ? await sql`select name from app.locations where id=${s.location_id}` : [
        null
      ];
      const esConsig = /consign/i.test(String(lso?.name || ""));
      {
        const locP = esConsig ? s.location_id : LOC_PRINCIPAL || s.location_id;
        const dem = {};
        const cs = esConsig ? await consigSub(s.id, locP) : "";
        for (const x of b.lineas || []){
          if (!(Number(x.quantity) > 0)) continue;
          const [l] = await sql`select l.product_id, p.sku, p.item_type, coalesce(p.default_sublocation,'') d from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.id=${x.line_id}::uuid and l.sales_order_id=${s.id}`;
          if (!l) throw new Error("Línea no existe");
          if (!l.product_id || l.item_type === "service") continue;
          const sub = esConsig ? nrm(cs) : nrm(x.sublocation) || (b.sub_exacta ? "" : nrm(l.d)); // b583 sub_exacta: pick de Pre-preparar, misma sububicación recibida
          const k = l.product_id + "|" + sub;
          (dem[k] ||= {
            pid: l.product_id,
            sub,
            q: 0,
            sku: l.sku
          }).q += Number(x.quantity);
        }
        for(const k in dem)await exigir(dem[k].pid, locP, dem[k].sub, dem[k].q, dem[k].sku);
        const agp = {};
        for(const k in dem)agp[dem[k].pid] = (agp[dem[k].pid] || 0) + dem[k].q;
        for(const k in agp)await chkPrepick(k, locP, s.id, agp[k]); // b584
      }
      for (const x of b.lineas || []){
        const [l] = await sql`select * from app.sales_order_lines where id=${x.line_id}::uuid and sales_order_id=${s.id}`;
        if (!l) throw new Error("Línea no existe");
        if (!(Number(x.quantity) > 0)) continue;
        // Regla EFCH: todo se pickea de BODEGA PRINCIPAL salvo que la OV sea de consignación (su «Fulfilled from»)
        const loc = esConsig ? s.location_id : LOC_PRINCIPAL || s.location_id;
        if (!loc) throw new Error("La orden no tiene bodega de despacho");
        const [pp] = l.product_id ? await sql`select sku, item_type, coalesce(default_sublocation,'') d from app.products where id=${l.product_id}` : [
          null
        ];
        let sub = nrm(x.sublocation);
        if (esConsig) sub = nrm(await consigSub(s.id, loc));
        else if (!sub && pp?.d && !b.sub_exacta) sub = nrm(pp.d);
        if (l.product_id && pp?.item_type !== "service") sub = await exigir(l.product_id, loc, sub, Number(x.quantity), pp?.sku || "");
        await sql.begin(async (t)=>{
          const [pl] = await t`insert into app.so_pick_lines ${t({
            sales_order_id: s.id,
            line_num: l.line_num,
            product_id: l.product_id,
            description: l.description,
            quantity: Number(x.quantity),
            uom: l.uom,
            serials: x.serials || null,
            location_id: loc,
            sublocation: sub || null,
            pick_date: x.fecha || new Date().toISOString(),
            picked_by: actor
          })} returning id`;
          if (l.product_id) await localMoves([
            {
              product_id: l.product_id,
              location_id: loc,
              sublocation: sub,
              delta: -Number(x.quantity),
              kind: "pick",
              sales_order_id: s.id,
              pick_line_id: pl.id
            }
          ], t);
        });
      }
      const [v] = await sql`select * from app.v_so_status where sales_order_id=${s.id}`;
      await sql`update app.sales_orders set is_fully_picked=${v.pick_estado === "completo"}, inventory_status=case when ${v.pick_estado}='completo' then 'fulfilled' else 'started' end, /* r505: estado lo deriva app.so_estado_calc (trigger) */ version=version+1 where id=${s.id}`;
      await audit("pick", s.id, b.lineas);
      await enqueue("pick", s.id, b.lineas);
      const ap = await autoPack(s.id, b.cajas_linea); // b470
      const negativos = negAprob.slice();
      await avisarNeg(s);
      return ok({
        negativos,
        estados: ap?.estados || v,
        auto_pack: ap
      });
    }
    if (op === "pack") {
      const s = await getSo(b);
      await chkBloq(s);
      if (s.is_quote) throw new Error("Solo OV");
      await sql.begin(async (t)=>{
        await t`delete from app.so_packages where sales_order_id=${s.id}`;
        let n = 0;
        for (const c of b.cajas || []){
          const [k] = await t`insert into app.so_packages ${t({
            id: crypto.randomUUID(),
            sales_order_id: s.id,
            package_no: ++n,
            container: String(c.caja || n),
            weight_kg: c.peso || null,
            length_m: c.largo || null,
            width_m: c.ancho || null,
            height_m: c.alto || null,
            packing_type: c.tipo || null,
            packed_by: actor || null,
            packed_at: new Date().toISOString()
          })} returning id`;
          for (const x of c.lineas || [])if (Number(x.quantity) > 0) await t`insert into app.so_package_lines ${t({
            id: crypto.randomUUID(),
            package_id: k.id,
            product_id: x.product_id,
            quantity: Number(x.quantity),
            description: x.description || null,
            serials: x.serials || null
          })}`;
        }
      });
      await audit("pack", s.id, b.cajas);
      await enqueue("pack", s.id, b.cajas);
      const [v] = await sql`select * from app.v_so_status where sales_order_id=${s.id}`;
      return ok({
        estados: v
      });
    }
    if (op === "ship") {
      const s = await getSo(b);
      await chkBloq(s);
      if (s.is_quote) throw new Error("Solo OV");
      const d = b.fecha || new Date().toISOString();
      await sql`insert into app.so_shipments ${sql({
        sales_order_id: s.id,
        carrier: b.transportista || null,
        tracking_number: b.guia || null,
        containers: b.cajas || null,
        shipped_date: d,
        shipped_by: actor
      })}`;
      await sql`update app.sales_orders set shipped_date=${d}, version=version+1 where id=${s.id}`;
      await audit("ship", s.id, b);
      await enqueue("ship", s.id, {
        transportista: b.transportista,
        guia: b.guia
      });
      return ok();
    }
    if (op === "so_notas") {
      const s0 = await getSo(b);
      if (s0.is_cancelled) throw new Error("La orden está cancelada");
      const rem = String(b.order_remarks ?? "").replace(/\r\n/g, "\n").slice(0, 4000);
      await sql`update app.sales_orders set order_remarks=${rem || null}, version=version+1, updated_at=now() where id=${s0.id}`;
      await audit("so_notas", s0.id, {
        antes: s0.order_remarks || null,
        despues: rem || null
      });
      const ob = await enqueue(s0.is_quote ? "upsertQuote" : "upsertOrder", s0.id, {
        origen: "so_notas"
      });
      return ok({
        id: s0.id,
        order_remarks: rem || null,
        outbox: ob
      });
    }
    if (op === "so_tax_fix") {
      const s0 = await getSo(b);
      const rate = Number(b.tax1_rate);
      if (!(rate >= 0 && rate <= 100)) throw new Error("tax1_rate inválido");
      const [ts] = await sql`select ts.inflow_id, ts.default_tax_code_id tc from app.hist_inflow_taxing_schemes ts join app.hist_inflow_tax_codes tc on tc.inflow_id=ts.default_tax_code_id where tc.tax1_rate=${rate} order by ts.name limit 1`;
      if (!ts) throw new Error("No hay esquema de impuesto con " + rate + "%");
      const antes = {
        tax1_rate: s0.tax1_rate,
        taxing_scheme_id: s0.taxing_scheme_id,
        tax1: s0.tax1,
        total: s0.total
      };
      await sql`update app.sales_orders set tax1_rate=${rate}, taxing_scheme_id=${ts.inflow_id}, updated_by=${actor} where id=${s0.id}`;
      await sql`update app.sales_order_lines set tax_rate=${rate}, tax_code_id=${ts.tc} where sales_order_id=${s0.id}`;
      await recalc(s0.id);
      await reestadoSo(s0.id).catch(()=>null);
      const s1 = await getSo({
        id: s0.id
      });
      await audit("tax_fix", s0.id, {
        antes,
        despues: {
          tax1_rate: rate,
          tax1: s1.tax1,
          total: s1.total
        }
      });
      const ob = await enqueue("upsertOrder", s0.id, {
        origen: "tax_fix"
      });
      return ok({
        orden: s1.order_number,
        antes,
        despues: {
          tax1_rate: rate,
          subtotal: Number(s1.subtotal),
          tax1: Number(s1.tax1),
          total: Number(s1.total),
          balance: Number(s1.balance)
        },
        outbox: ob
      });
    }
    if (op === "invoice") {
      const s = await getSo(b);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      await guardConsig(s.id);
      const [cu] = await sql`select credit_days from app.customers where id=${s.customer_id}`;
      const cd = b.credit_days != null ? Number(b.credit_days) : Number(s.credit_days ?? cu?.credit_days ?? 0);
      const f = String(b.fecha || new Date().toISOString().slice(0, 10)).slice(0, 10);
      b.numero_sri = normSRI(b.numero_sri);
      await sql`update app.sales_orders set is_invoiced=true, invoiced_date=(${f}::date + time '12:00') at time zone 'America/Guayaquil', factura_sri=${b.numero_sri || null}, credit_days=${cd}, version=version+1 where id=${s.id}`;
      await sql`insert into app.so_invoices(sales_order_id,numero_sri,invoiced_date,credit_days,subtotal,iva,total,created_by) values (${s.id},${b.numero_sri || null},${f}::date,${cd},${s.subtotal},${s.tax1},${s.total},${actor})
        on conflict (sales_order_id) do update set status='emitida', numero_sri=excluded.numero_sri, invoiced_date=excluded.invoiced_date, credit_days=excluded.credit_days, subtotal=excluded.subtotal, iva=excluded.iva, total=excluded.total`;
      await recalc(s.id);
      await audit("facturar", s.id, b);
      // b487: si inFlow ya tiene esta misma factura (aplicada a mano allá), no se empuja otra vez: solo se alinea el timestamp
      const ya = await yaEnInflow(s.id, b.numero_sri, f, cd);
      if (ya) await sql`update app.sales_orders set inflow_timestamp=${ya}, sync_status='synced', sync_error=null where id=${s.id}`;
      else await enqueue("invoice", s.id, b);
      const [x] = await sql`select due_date from app.sales_orders where id=${s.id}`;
      return ok({
        due_date: x.due_date
      });
    }
    if (op === "so_import_facturas_inflow") return ok({
      items: [],
      apagado: true,
      nota: "corte: ya no se importan facturas desde inFlow"
    }); /* inflow-cleanup F3 */ 
    if (op === "so_factura_save") {
      const s = await getSo(b);
      if (!s.is_invoiced) throw new Error("La orden no está facturada; usa Facturar");
      const num = normSRI(b.numero_sri) || "";
      b.numero_sri = num;
      const [cu] = await sql`select credit_days from app.customers where id=${s.customer_id}`;
      const [iv] = await sql`select * from app.so_invoices where sales_order_id=${s.id}`;
      const cd = b.credit_days != null && b.credit_days !== "" ? Number(b.credit_days) : Number(iv?.credit_days ?? s.credit_days ?? cu?.credit_days ?? 0);
      if (!(cd >= 0 && cd <= 365)) throw new Error("Días de crédito inválidos");
      const f = String(b.fecha || (iv?.invoiced_date ? new Date(iv.invoiced_date).toISOString() : new Date().toISOString())).slice(0, 10);
      await sql`update app.sales_orders set factura_sri=${num || null}, invoiced_date=(${f}::date + time '12:00') at time zone 'America/Guayaquil', credit_days=${cd}, version=version+1 where id=${s.id}`;
      await sql`insert into app.so_invoices(sales_order_id,numero_sri,invoiced_date,credit_days,subtotal,iva,total,created_by) values (${s.id},${num || null},${f}::date,${cd},${s.subtotal},${s.tax1},${s.total},${actor})
        on conflict (sales_order_id) do update set status='emitida', numero_sri=excluded.numero_sri, invoiced_date=excluded.invoiced_date, credit_days=excluded.credit_days`;
      await recalc(s.id);
      await audit("so_factura_save", s.id, b);
      await enqueue("invoice", s.id, {
        numero_sri: num,
        fecha: f,
        credit_days: cd
      });
      const [x] = await sql`select due_date from app.sales_orders where id=${s.id}`;
      return ok({
        due_date: x.due_date
      });
    }
    if (op === "restock") {
      const s = await getSo(b);
      if (s.is_cancelled && !s.is_quote) {
        if (b.confirmar !== true) return ok({
          simulado: true,
          ...await cancelarOp("so_cancel_preview", b, sql, actor)
        });
        return ok(await devolverTodo(s));
      }
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas o cerradas, no cotizaciones ni canceladas");
      if (!LOC_PRINCIPAL) throw new Error("No encuentro BODEGA PRINCIPAL");
      const real = Deno.env.get("VENTAS_RESTOCK_REAL") === "1" && b.dry_run === false;
      const [cu] = await sql`select c.name from app.customers c where c.id=${s.customer_id}`;
      const permitidos = String(Deno.env.get("VENTAS_RESTOCK_CLIENTES") || "ESTEBAN FERLITO").split(",").map((x)=>x.trim().toUpperCase()).filter(Boolean);
      if (real && !permitidos.includes("*") && !permitidos.includes(String(cu?.name || "").toUpperCase())) throw new Error("Restock real solo habilitado para órdenes de prueba (" + permitidos.join(", ") + ")");
      const pedidos = Array.isArray(b.lineas) ? b.lineas : [];
      if (!pedidos.length) throw new Error("Sin líneas");
      const dis = await sql`select l.product_id, p.sku, p.name, p.default_sublocation, p.item_type,
          coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=${s.id} and k.product_id=l.product_id),0)::float picked,
          coalesce((select sum(r.quantity) from app.so_restock_lines r where r.sales_order_id=${s.id} and r.product_id=l.product_id),0)::float restocked
        from (select distinct product_id from app.sales_order_lines where sales_order_id=${s.id} and product_id is not null) l join app.products p on p.id=l.product_id`;
      const plan = [];
      const errores = [];
      for (const x of pedidos){
        const d = dis.find((y)=>y.product_id === x.product_id);
        const q = Number(x.quantity);
        if (!d) {
          errores.push("Producto no está en la OV");
          continue;
        }
        if (d.item_type === "service") {
          errores.push(d.sku + ": es servicio");
          continue;
        }
        if (!(q > 0) || !Number.isFinite(q)) {
          errores.push(d.sku + ": cantidad inválida");
          continue;
        }
        const max = mcRound((d.picked - d.restocked) * 10000) / 10000;
        if (q > max + 1e-9) {
          errores.push(`${d.sku}: máximo ${max} (piqueado ${d.picked}, ya devuelto ${d.restocked})`);
          continue;
        }
        plan.push({
          id: crypto.randomUUID(),
          product_id: d.product_id,
          sku: d.sku,
          nombre: d.name,
          quantity: q,
          location_id: LOC_PRINCIPAL,
          sublocation: String(x.sublocation || d.default_sublocation || "").trim().slice(0, 60)
        });
      }
      if (errores.length) throw new Error(errores.join(" · "));
      const fecha = String(b.fecha || new Date().toISOString());
      if (!real) return ok({
        simulado: true,
        motivo: Deno.env.get("VENTAS_RESTOCK_REAL") === "1" ? "dry_run" : "candado VENTAS_RESTOCK_REAL apagado",
        plan,
        bodega: "BODEGA PRINCIPAL"
      });
      await sql.begin(async (t)=>{
        for (const x of plan)await t`insert into app.so_restock_lines ${t({
          id: x.id,
          sales_order_id: s.id,
          product_id: x.product_id,
          description: x.nombre,
          quantity: x.quantity,
          location_id: x.location_id,
          sublocation: x.sublocation || null,
          restock_date: fecha
        })}`;
      });
      if (b.nota) await sql`update app.sales_orders set restock_remarks=trim(coalesce(restock_remarks,'')||E'\n'||${String(b.nota).slice(0, 500)}) where id=${s.id}`;
      await audit("restock", s.id, {
        plan,
        nota: b.nota || null
      });
      const ob = await enqueue("restock", s.id, {
        lineas: plan.map((x)=>x.id),
        nota: b.nota || null
      });
      return ok({
        simulado: false,
        plan,
        outbox: ob
      });
    }
    if (op === "prueba_obj_borrar") {
      const pth = String(b.path || "");
      if (!(/PRUEBA/.test(pth) || pth === "caja/uploads/EFCH_test326a.png") || pth.includes("..")) throw new Error("solo archivos de PRUEBA");
      const r = await fetch(`${SB}/storage/v1/object/${BUCKET}`, {
        method: "DELETE",
        headers: {
          Authorization: "Bearer " + SK,
          apikey: SK,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          prefixes: [
            pth
          ]
        })
      });
      return ok({
        status: r.status,
        res: await r.json().catch(()=>null)
      });
    }
    if (op === "so_adjunto_eliminar") {
      // r504: borrado lógico de un documento subido (admin o quien lo subió). es_admin lo pone portal-api desde la sesión.
      const s = await getSo(b);
      const out = await eliminarAdjunto(sql, {
        tipo: "so",
        orden: s.id,
        src: b.src === "inflow" ? "inflow" : "mc",
        id: b.att_id,
        actor,
        esAdmin: b.es_admin === true,
        motivo: b.motivo || null,
        via: "portal"
      });
      if (!out.ya_eliminado) await audit("adjunto_eliminar", s.id, out);
      return ok(out);
    }
    if (op === "so_adjuntar") {
      const s = await getSo(b);
      return ok(await guardarAdjunto(sql, "so", s.id, b.nombre, b.base64, actor));
    }
    if (op === "setFacturarEl") {
      // r517: «Facturar el» + nota en OV por facturar (no toca líneas ni inFlow)
      const s = await getSo(b);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      if (s.is_invoiced) throw new Error("La orden ya está facturada");
      const FEL = /^\d{4}-\d{2}-\d{2}$/.test(String(b.facturar_el || "")) ? String(b.facturar_el) : null;
      if (b.facturar_el && !FEL) throw new Error("Fecha inválida (AAAA-MM-DD)");
      const NOTA = String(b.nota_facturacion ?? "").trim().slice(0, 500) || null;
      const autoFl = !FEL ? false : await actorTieneAuto(sql, actor) ? true : null;
      if (autoFl === null) await sql`update app.sales_orders set facturar_el=${FEL}::date, nota_facturacion=${NOTA}, version=version+1 where id=${s.id}`;
      else if (autoFl === true) await sql`update app.sales_orders set facturar_el=${FEL}::date, nota_facturacion=${NOTA}, auto_enviar_factura=true, auto_enviar_factura_por=${actor}, version=version+1 where id=${s.id}`;
      else await sql`update app.sales_orders set facturar_el=${FEL}::date, nota_facturacion=${NOTA}, auto_enviar_factura=false, auto_enviar_factura_por=null, version=version+1 where id=${s.id}`;
      const MOT = String(b.motivo ?? "").trim().slice(0, 300) || null;
      if (MOT) await sql`update app.so_invoice_history set motivo=${MOT} where id=(select id from app.so_invoice_history where sales_order_id=${s.id} and accion='desfacturar' order by replaced_at desc nulls last, id desc limit 1) and motivo is null`;
      if (b.sync_inflow === true) {
        const [h] = await sql`select numero_sri from app.so_invoice_history where sales_order_id=${s.id} and accion='desfacturar' order by replaced_at desc nulls last, id desc limit 1`;
        if (!PRUEBA) await enqueue("uninvoice", s.id, {
          numero_sri: h?.numero_sri || null
        });
      }
      await audit("facturar_el", s.id, {
        motivo: MOT,
        antes: {
          facturar_el: s.facturar_el || null,
          nota: s.nota_facturacion || null
        },
        facturar_el: FEL,
        nota: NOTA
      });
      return ok({
        facturar_el: FEL,
        nota_facturacion: NOTA
      });
    }
    if (op === "anularFactura" || op === "uninvoice") {
      // r512 Desfacturar: limpia N°/fecha/FAC, guarda historial (soft-delete, nunca borrado duro), vuelve a «por facturar»; cerrada -> despachada (trigger r512)
      const s = await getSo(b);
      if (s.is_quote || s.is_cancelled) throw new Error("Solo OV abiertas");
      if (!s.is_invoiced) throw new Error("La orden no está facturada");
      const FEL = /^\d{4}-\d{2}-\d{2}$/.test(String(b.facturar_el || "")) ? String(b.facturar_el) : null;
      const MOTIVO = String(b.motivo ?? "").trim().slice(0, 300) || null;
      const NOTA_D = String(b.nota_facturacion ?? "").trim().slice(0, 500) || null;
      const [inv] = await sql`select * from app.so_invoices where sales_order_id=${s.id}`;
      const num = inv?.numero_sri || s.factura_sri || null;
      const dig = String(num || "").split("-").pop().replace(/^0+/, "");
      const facs = await sql`select id, nombre, storage_path, created_at from app.doc_attachments where tipo='so' and order_id=${s.id} and coalesce(fuente,'')<>'EntregaTmp'
        and (app.doc_tipo(nombre, fuente)='Factura' or nombre ~* ${dig ? "^FAC[-_ ]*0*" + dig + "\\y" : "^FAC[-_ ]"})`;
      const antes = s.estado;
      const quitados = [];
      for (const a of facs){
        const r = await eliminarAdjunto(sql, {
          tipo: "so",
          id: a.id,
          actor,
          esAdmin: true,
          motivo: "Desfacturar " + (num || ""),
          via: "desfacturar"
        });
        quitados.push({
          id: a.id,
          nombre: a.nombre,
          storage_path: a.storage_path,
          eliminado_en: r.eliminado_en
        });
      }
      await sql.begin(async (t)=>{
        await t`update app.sales_orders set is_invoiced=false, invoiced_date=null, factura_sri=null, is_completed=false, facturar_el=coalesce(${FEL}::date, facturar_el), nota_facturacion=coalesce(${NOTA_D}, nota_facturacion), version=version+1 where id=${s.id}`;
        await t`update app.so_invoices set status='desfacturada', numero_sri=null where sales_order_id=${s.id}`;
        if (num) await t`update app.sales_orders set due_date=null, custom_fields=case when custom_fields->>'custom1'=${num} then custom_fields||'{"custom1":""}'::jsonb else custom_fields end where id=${s.id}`;
      });
      await recalc(s.id);
      const [y] = await sql`select estado, facturar_el::text facturar_el from app.sales_orders where id=${s.id}`;
      await sql`insert into app.so_invoice_history(sales_order_id, numero_sri, invoiced_date, credit_days, total, custom1_prev, attachments, replaced_by, nuevo_numero, accion, estado_antes, estado_despues, facturar_el, snapshot, motivo)
        values (${s.id}, ${num}, ${inv?.invoiced_date || (s.invoiced_date ? new Date(s.invoiced_date).toISOString().slice(0, 10) : null)}, ${inv?.credit_days ?? s.credit_days ?? null}, ${inv?.total ?? s.total}, ${num}, ${sql.json(quitados)}, ${actor}, ${null}, ${"desfacturar"}, ${antes}, ${y.estado}, ${y.facturar_el}, ${sql.json({
        so_invoice: inv || null,
        factura_sri: s.factura_sri,
        invoiced_date: s.invoiced_date,
        is_completed: s.is_completed,
        motivo: MOTIVO
      })}, ${MOTIVO})`;
      await audit("desfacturar", s.id, {
        numero_sri: num,
        facturar_el: y.facturar_el,
        estado_antes: antes,
        estado_despues: y.estado,
        fac: quitados.map((x)=>x.nombre),
        motivo: MOTIVO,
        nota: NOTA_D
      });
      if (!PRUEBA) await enqueue("uninvoice", s.id, {
        numero_sri: num
      });
      return ok({
        estado: y.estado,
        facturar_el: y.facturar_el,
        numero_sri_anterior: num,
        fac_quitados: quitados.map((x)=>x.nombre),
        inflow: PRUEBA ? "omitido (prueba)" : "encolado"
      });
    }
    if (op === "payment") {
      const s = await getSo(b);
      if (s.is_quote) throw new Error("Solo OV");
      const a = r2(b.amount);
      if (!(a !== 0)) throw new Error("Monto inválido");
      // r573 (EFCH doble clic HP 31304041): lock por OV + idempotencia por referencia + nunca saldo negativo
      const REF = String(b.referencia || "").trim();
      const PG = await sql.begin(async (sql)=>{
        await sql`select pg_advisory_xact_lock(hashtext(${"sopay:" + s.id}))`;
        if (REF && a > 0 && String(b.metodo || "").toUpperCase() !== "SALDO A FAVOR") {
          const [dup] = await sql`select amount::float amount, date_paid from app.so_payments where sales_order_id=${s.id} and amount>0 and upper(trim(reference_number))=upper(${REF}) limit 1`;
          if (dup) throw new Error(`Ya aplicado: el documento ${REF} ya está registrado en ${s.order_number} ($${dup.amount}). No se volvió a aplicar.`);
        }
        if (a > 0 && b.saldo_a_favor !== true) {
          const [sd] = await sql`select round(s.total - coalesce((select sum(amount) from app.so_payments where sales_order_id=s.id),0),2)::float saldo from app.sales_orders s where s.id=${s.id}`;
          if (a > sd.saldo + 0.05) throw new Error(sd.saldo <= 0.05 ? `Ya aplicado: ${s.order_number} ya está pagada (saldo $${sd.saldo}). No se registró el pago.` : `El pago ($${a}) supera el saldo pendiente de ${s.order_number} ($${sd.saldo}). No se registró.`);
        }
        const [n] = await sql`select coalesce(max(line_num),0)+1 n from app.so_payments where sales_order_id=${s.id}`;
        await sql`insert into app.so_payments ${sql({
          sales_order_id: s.id,
          line_num: n.n,
          amount: a,
          date_paid: b.fecha || new Date().toISOString(),
          payment_method: b.metodo || null,
          payment_type: a < 0 ? "Refund" : "Payment",
          reference_number: b.referencia || null,
          remarks: b.nota || null,
          plan_item_id: b.plan_item_id || null,
          created_by: actor
        })}`;
        // Regla EFCH: saldo residual de hasta $0.05 se cierra → línea de ajuste (queda igual en Supabase y en el espejo inFlow)
        const [rs] = await sql`select round(s.total - coalesce((select sum(amount) from app.so_payments where sales_order_id=s.id),0),2)::float r from app.sales_orders s where s.id=${s.id}`;
        if (rs && rs.r !== 0 && Math.abs(rs.r) <= 0.05) await sql`insert into app.so_payments ${sql({
          sales_order_id: s.id,
          line_num: n.n + 1,
          amount: rs.r,
          date_paid: b.fecha || new Date().toISOString(),
          payment_method: "Ajuste redondeo",
          payment_type: rs.r < 0 ? "Refund" : "Payment",
          reference_number: null,
          remarks: "Cierre automático de saldo ≤ $0.05",
          created_by: actor
        })}`;
        return true;
      });
      await sql`update app.sales_orders set sync_status='pendiente' where id=${s.id}`; // b343 (r573: tras validar)
      await recalc(s.id);
      await audit("pago", s.id, b);
      await enqueue("payment", s.id, b);
      const [x] = await sql`select amount_paid::float, balance::float, payment_status from app.sales_orders where id=${s.id}`;
      return ok(x);
    }
    {
      const pp = await planPagosOp(op, b, sql, actor);
      if (pp) return ok(pp);
    }
    if (op === "cxc_ec_link") {
      const cli = String(b.cliente || "").trim();
      const bytes = Uint8Array.from(atob(String(b.b64 || "")), (c)=>c.charCodeAt(0));
      if (!cli) throw new Error("Falta el cliente");
      if (bytes.length < 500 || bytes.length > 10e6 || String.fromCharCode(...bytes.slice(0, 4)) !== "%PDF") throw new Error("PDF inválido");
      const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
      const nom = ("Estado_de_cuenta_" + cli.replace(/[^A-Za-z0-9]+/g, "_") + "_" + hoy + ".pdf").slice(0, 140);
      const path = `estados_cuenta/${hoy}/${crypto.randomUUID()}-${nom}`;
      const up = await fetch(`${SB}/storage/v1/object/${BUCKET}/${path}`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + SK,
          apikey: SK,
          "Content-Type": "application/pdf"
        },
        body: bytes
      });
      if (!up.ok) throw new Error("Storage: " + (await up.text()).slice(0, 200));
      const dias = Math.min(365, Math.max(1, Number(b.dias) || 90));
      const r = await fetch(`${SB}/storage/v1/object/sign/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + SK,
          apikey: SK,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          expiresIn: dias * 86400
        })
      });
      const j = await r.json();
      if (!j.signedURL) throw new Error("No se pudo firmar el enlace");
      await audit("cxc_ec_link", null, {
        cliente: cli,
        path,
        dias
      }).catch(()=>{});
      return ok({
        url: SB + "/storage/v1" + j.signedURL,
        filename: nom,
        dias
      });
    }
    if (op === "attach") {
      const s = await getSo(b);
      const name = String(b.file_name || "archivo").replace(/[^\w.\- ]+/g, "_").slice(0, 120);
      const bytes = Uint8Array.from(atob(String(b.b64 || "")), (c)=>c.charCodeAt(0));
      if (!bytes.length || bytes.length > 15e6) throw new Error("Archivo vacío o > 15 MB");
      const path = `attachments/sales_orders/${s.inflow_id || s.id}/${crypto.randomUUID()}-${name}`;
      const up = await fetch(`${SB}/storage/v1/object/${BUCKET}/${path}`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + SK,
          apikey: SK,
          "Content-Type": String(b.mime || "application/octet-stream")
        },
        body: bytes
      });
      if (!up.ok) throw new Error("Storage: " + (await up.text()).slice(0, 200));
      const [f] = await sql`insert into app.files(kind,source_table,source_id,inflow_file_id,file_name,file_size,storage_path,status,uploaded_by,copied_at,src_url) values ('attachment','sales_orders',${s.inflow_id || s.id}::uuid,${crypto.randomUUID()}::uuid,${name},${bytes.length},${path},'copiado',${actor},now(),'minecore:'||${path}) returning id`;
      await audit("adjunto", s.id, {
        file: name
      });
      return ok({
        file_id: f.id
      });
    }
    if (op === "attachmentUrl") {
      const [f] = await sql`select storage_path, file_name from app.files where id=${Number(b.file_id)} and source_table in ('sales_orders','products','customers','vendors','purchase_orders')`;
      if (!f?.storage_path) throw new Error("Adjunto no disponible aún");
      const r = await fetch(`${SB}/storage/v1/object/sign/${BUCKET}/${f.storage_path.split("/").map(encodeURIComponent).join("/")}`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + SK,
          apikey: SK,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          expiresIn: 600
        })
      });
      const j = await r.json();
      if (!j.signedURL) throw new Error("No se pudo firmar el adjunto: " + JSON.stringify(j).slice(0, 150));
      return ok({
        url: SB + "/storage/v1" + j.signedURL,
        file_name: f.file_name
      });
    }
    const soDocPayload = async (s)=>{
      const [c] = s.customer_id ? await sql`select name, ruc, email, phone from app.customers where id=${s.customer_id}` : [
        {}
      ];
      const [lo] = s.location_id ? await sql`select name from app.locations where id=${s.location_id}` : [
        {}
      ];
      const [pt] = s.payment_terms_id ? await sql`select name from app.payment_terms where id=${s.payment_terms_id}` : [
        {}
      ];
      const rep = s.sales_rep || (s.inflow_id ? (await sql`select t.name from app.hist_inflow_sales_orders o join app.hist_inflow_team_members t on t.inflow_id=o.sales_rep_team_member_id where o.inflow_id=${s.inflow_id}`.catch(()=>[]))[0]?.name : "") || "";
      const a = s.shipping_address || {};
      const dir = [
        s.ship_to_company_name || c?.name || "",
        a.address1,
        a.address2,
        [
          a.city,
          a.state
        ].filter(Boolean).join(", "),
        [
          a.postalCode,
          a.country
        ].filter(Boolean).join(" ")
      ].map((x)=>String(x || "").trim()).filter(Boolean);
      const rows = await sql`select l.id line_id, l.line_num, p.id product_id, p.sku, p.name nombre, p.description codigo, cat.name categoria, p.weight::float peso, p.default_sublocation,
          l.quantity::float cantidad, l.unit_price::float precio, l.discount_pct::float descuento, coalesce(l.discount_is_percent,true) desc_pct, l.discount_value::float desc_valor, l.subtotal::float subtotal, l.plazo_entrega,
          coalesce(p.item_type,'stockedProduct') item_type, (select b2.barcode from app.product_barcodes b2 where b2.product_id=p.id order by b2.line_num limit 1) barcode,
          (select r.default_sublocation from app.product_reorder r where r.product_id=p.id and r.location_id=${s.location_id || LOC_PRINCIPAL} and coalesce(r.default_sublocation,'')<>'' limit 1) sub_def_loc,
          case when p.default_location_id is null or p.default_location_id=${s.location_id || LOC_PRINCIPAL} then p.default_sublocation end sub_def_prod,
          coalesce((select json_agg(sl.sublocation order by sl.quantity desc) from app.stock_levels sl where sl.product_id=l.product_id and sl.location_id=${s.location_id || LOC_PRINCIPAL} and sl.quantity>0 and coalesce(sl.sublocation,'')<>''),'[]') subs_stock,
          coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=l.sales_order_id and k.product_id=l.product_id),0)::float pickeado,
          coalesce((select json_agg(json_build_object('bodega',lo3.name,'sub',k.sublocation,'q',k.quantity::float)) from app.so_pick_lines k left join app.locations lo3 on lo3.id=k.location_id where k.sales_order_id=l.sales_order_id and k.product_id=l.product_id),'[]') picks,
          ${sql.unsafe(IMG_SQL)} img_path
        from app.sales_order_lines l left join app.products p on p.id=l.product_id left join app.categories cat on cat.id=p.category_id
        where l.sales_order_id=${s.id} and not coalesce(l.is_discarded,false) order by l.line_num, l.id`;
      const cajas = await sql`select k.package_no, k.container, k.weight_kg::float peso, k.length_m::float largo, k.width_m::float ancho, k.height_m::float alto,
        coalesce((select json_agg(json_build_object('product_id',p.id,'sku',p.sku,'nombre',p.name,'codigo',p.description,'categoria',cat.name,'cantidad',t.quantity::float,'peso',p.weight::float,'series',t.serials,
          'barcode',(select b2.barcode from app.product_barcodes b2 where b2.product_id=p.id order by b2.line_num limit 1),'img_path',${sql.unsafe(IMG_SQL)}) order by p.sku)
          from app.so_package_lines t left join app.products p on p.id=t.product_id left join app.categories cat on cat.id=p.category_id where t.package_id=k.id),'[]') lineas
        from app.so_packages k where k.sales_order_id=${s.id} order by k.package_no`;
      const sg = await signPaths([
        ...rows.map((r)=>r.img_path),
        ...cajas.flatMap((k)=>(k.lineas || []).map((x)=>x.img_path))
      ]);
      const lineas = rows.map((r)=>{
        // REGLA EFCH: todo se pickea de la ubicación de la orden («Fulfilled from», BODEGA PRINCIPAL salvo OV marcada de consignación). Nunca otra bodega por tener stock.
        // Sububicación (cuadrante): la del pick real; si no, la de inFlow para esa bodega (reorderSettings.defaultSublocation); si no, la editada en Minecore; si no, donde haya stock en esa bodega.
        const pk = (r.picks || []).filter((x)=>x.q > 0);
        const ubicacion = pk[0]?.bodega || lo?.name || "BODEGA PRINCIPAL";
        const sububicacion = pk.length ? [
          ...new Set(pk.map((x)=>sinR(x.sub)).filter(Boolean))
        ].join(" ") : sinR(r.sub_def_loc) || sinR(r.sub_def_prod) || (r.subs_stock || []).map((x)=>sinR(x)).filter(Boolean).slice(0, 2).join(" ");
        return {
          ...r,
          picks: undefined,
          subs_stock: undefined,
          img: sg[r.img_path] || "",
          codigo: r.codigo && r.codigo !== r.sku && r.codigo !== r.nombre ? r.codigo : "",
          ubicacion,
          sububicacion
        };
      });
      for (const k of cajas)for (const x of k.lineas || []){
        x.img = sg[x.img_path] || "";
        if (x.codigo === x.sku || x.codigo === x.nombre) x.codigo = "";
      }
      const [inv] = await sql`select numero_sri, invoiced_date, due_date from app.so_invoices where sales_order_id=${s.id}`;
      // b546: «Términos de pago» propuestos (cotización) para el PDF — mismo dato en descarga, correo y WhatsApp
      const [pbr] = s.is_quote ? await sql`select id from app.so_payment_plans where sales_order_id=${s.id} and status='borrador' order by created_at desc limit 1` : [];
      const propuesta = pbr ? await sql`select seq, kind, pct::float pct, amount::float amount, due_date::text due_date, dias, nota from app.so_plan_escalar(${pbr.id}::uuid, ${s.total})`.catch(()=>[]) : [];
      // si es OV convertida: su cotización; si es cotización: no hay OV aparte (inFlow usa el mismo registro)
      return {
        tipo: s.is_quote ? "SQ" : "SO",
        preparado_por: s.is_quote ? null : await ppSiPuede(sql, actor, s.id),
        propuesta,
        num: s.order_number,
        fecha: s.order_date,
        cliente: c?.name || "",
        ruc: c?.ruc || "",
        contacto: s.contact_name || "",
        telefono: s.phone || c?.phone || "",
        email: s.email || c?.email || "",
        representante: rep,
        direccion: dir,
        terminos: pt?.name || "",
        factura: inv?.numero_sri || s.factura_sri || "",
        vence: inv?.due_date || s.due_date || s.inflow_due_date,
        facturado: inv?.invoiced_date || s.invoiced_date || s.order_date,
        bodega: lo?.name || "",
        po: s.po_number || "",
        cotizacion: s.quote_number || "",
        notas: s.order_remarks || "",
        subtotal: Number(s.subtotal) || 0,
        iva_pct: Number(s.tax1_rate) || 0,
        iva: Number(s.tax1) || 0,
        flete: Number(s.freight) || 0,
        total: Number(s.total) || 0,
        descuento: Number(s.discount_total) || 0,
        lineas,
        cajas
      };
    };
    if (op === "doc") {
      const s = await getSo(b);
      return ok({
        doc: await soDocPayload(s)
      });
    }
    if (op === "hoja_destino") {
      /* MD-50: datos para la hoja de encomienda. Sin precios ni totales. Permiso ~prep.e.hoja_dest=1. */
      const [uHd] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
      const mHd = Array.isArray(uHd?.modulos) ? uHd.modulos.map(String) : [];
      const okHd = uHd && uHd.activo !== false && uHd.rol !== "cliente" && uHd.rol !== "proveedor" && mHd.includes("~prep.e.hoja_dest=1") && (uHd.rol === "admin" || mHd.some((x)=>/^(inventario|cotizaciones|picking|entrega)\+?$/.test(x) || /^@(picking|entrega|inventario|ventas)=[123]$/.test(x)));
      if (!okHd) throw new Error("Tu usuario no tiene permiso para «Imprimir hoja de destino». Pídelo en Administración → Usuarios.");
      const s = await getSo(b);
      const [c] = s.customer_id ? await sql`select name, ruc, email, phone from app.customers where id=${s.customer_id}` : [
        {}
      ];
      const a = s.shipping_address || s.billing_address || {};
      const lugar = [
        a.address1,
        a.address2,
        [
          a.city,
          a.state
        ].filter(Boolean).join(", "),
        [
          a.postalCode,
          a.country
        ].filter(Boolean).join(" ")
      ].map((x)=>String(x || "").trim()).filter(Boolean).join("\n");
      const [pkg] = await sql`select count(*)::int n from app.so_packages where sales_order_id=${s.id}`.catch(()=>[{ n: 0 }]);
      const emp = {
        nombre: s.ship_to_company_name || c?.name || "",
        cedula: c?.ruc || "",
        telefono: s.phone || c?.phone || "",
        lugar
      };
      const recs = s.customer_id ? await sql`select id, titulo, nombre, cedula, telefono, lugar from app.cliente_receptores where customer_id=${s.customer_id} order by lower(btrim(titulo)), updated_at desc` : [];
      const [hdInv] = await sql`select numero_sri, status from app.so_invoices where sales_order_id=${s.id}`.catch(()=>[]);
      const hdFactura = String((hdInv && hdInv.status !== "desfacturada" ? hdInv.numero_sri : "") || s.factura_sri || "").trim();
      return ok({
        ov: s.order_number || "",
        po: s.po_number || "",
        factura: hdFactura,
        customer_id: s.customer_id || null,
        nombre: emp.nombre,
        cedula: emp.cedula,
        telefono: emp.telefono,
        lugar: emp.lugar,
        empresa: emp,
        receptores: (recs || []).map((r)=>({
          id: r.id,
          titulo: r.titulo || r.nombre || "",
          nombre: r.nombre || "",
          cedula: r.cedula || "",
          telefono: r.telefono || "",
          lugar: r.lugar || ""
        })),
        cajas: Math.max(1, Number(pkg?.n) || 1)
      });
    }

    if (op === "hoja_destino_enqueue") {
      const [uHd] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
      const mHd = Array.isArray(uHd?.modulos) ? uHd.modulos.map(String) : [];
      const okHd = uHd && uHd.activo !== false && uHd.rol !== "cliente" && uHd.rol !== "proveedor" && mHd.includes("~prep.e.hoja_dest=1") && (uHd.rol === "admin" || mHd.some((x)=>/^(inventario|cotizaciones|picking|entrega)\+?$/.test(x) || /^@(picking|entrega|inventario|ventas)=[123]$/.test(x)));
      if (!okHd) throw new Error("Tu usuario no tiene permiso para «Imprimir hoja de destino». Pídelo en Administración → Usuarios.");
      for (const k of ["url", "cmd", "shell", "cups_queue", "lp", "argv", "printer", "destination", "twin_turbo_roll", "roll", "printerName", "labels", "labelXml", "printParamsXml"]){
        if (k in (b || {})) throw new Error("entrada_rechazada");
      }
      const s = await getSo(b);
      const clip = (v, n)=>String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, n);
      const n0 = Math.max(1, Math.min(99, parseInt(String(b.caja_n ?? 1), 10) || 1));
      let m = Math.max(1, Math.min(99, parseInt(String(b.caja_m ?? n0), 10) || n0));
      if (n0 > m) m = n0;
      const [hdInvE] = await sql`select numero_sri, status from app.so_invoices where sales_order_id=${s.id}`.catch(()=>[]);
      const hdFacturaEnq = String((hdInvE && hdInvE.status !== "desfacturada" ? hdInvE.numero_sri : "") || s.factura_sri || "").trim();
      const base = {
        nombre: clip(b.nombre, 120),
        cedula: clip(b.cedula, 32),
        telefono: clip(b.telefono, 40),
        lugar: clip(b.lugar, 300),
        po: clip(b.po ?? s.po_number, 60),
        ov: s.order_number || "",
        factura: clip(hdFacturaEnq, 40)
      };
      if (!base.nombre) throw new Error("Escribe el nombre del destinatario.");
      const labels = [];
      for (let n = n0; n <= m; n++){
        labels.push({
          profile: "hoja_destino",
          width_mm: 102,
          height_mm: 57,
          twin_turbo_roll: "Left",
          copies: 1,
          fields: {
            ...base,
            caja_n: String(n),
            caja_m: String(m)
          }
        });
      }
      let key = String(b.idempotency_key || "");
      if (!key || key.length > 4000) key = "hoja:" + s.id + ":" + n0 + "-" + m + ":" + Date.now();
      if (key.length > 200) key = "h:" + await sha256(key);
      const [prev] = await sql`select * from app.etiq_jobs where requested_by=${actor} and idempotency_key=${key}`;
      if (prev) return ok({
        job: {
          id: prev.id,
          status: prev.status,
          ov_id: prev.ov_id,
          order_number: prev.order_number,
          labels: prev.labels
        },
        duplicate: true
      });
      const [job] = await sql`insert into app.etiq_jobs(ov_id, order_number, requested_by, idempotency_key, intent, status, labels)
        values (${s.id}, ${s.order_number}, ${actor}, ${key}, 'print', 'queued', ${sql.json(labels)}) returning *`;
      return ok({
        job: {
          id: job.id,
          status: job.status,
          ov_id: job.ov_id,
          order_number: job.order_number,
          labels: job.labels
        },
        duplicate: false
      });
    }
    if (op === "hoja_destino_status") {
      const [uHd] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
      const mHd = Array.isArray(uHd?.modulos) ? uHd.modulos.map(String) : [];
      const okHd = uHd && uHd.activo !== false && uHd.rol !== "cliente" && uHd.rol !== "proveedor" && mHd.includes("~prep.e.hoja_dest=1") && (uHd.rol === "admin" || mHd.some((x)=>/^(inventario|cotizaciones|picking|entrega)\+?$/.test(x) || /^@(picking|entrega|inventario|ventas)=[123]$/.test(x)));
      if (!okHd) throw new Error("Tu usuario no tiene permiso para «Imprimir hoja de destino». Pídelo en Administración → Usuarios.");
      const id = String(b.job_id || b.id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("entrada_rechazada");
      const [job] = await sql`select * from app.etiq_jobs where id=${id}::uuid and requested_by=${actor}`;
      if (!job) throw new Error("Trabajo no encontrado.");
      return ok({
        job: {
          id: job.id,
          status: job.status,
          ov_id: job.ov_id,
          order_number: job.order_number,
          cups_job_id: job.cups_job_id || null,
          labels: job.labels
        }
      });
    }
    if (op === "hoja_destino_receptores_upsert") {
      /* MD-50 t2228u/t2229u: destinatario de la empresa de ESTA OV. Único por (cliente, título). El customer_id lo toma el servidor. */
      const [uHd] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
      const mHd = Array.isArray(uHd?.modulos) ? uHd.modulos.map(String) : [];
      const okHd = uHd && uHd.activo !== false && uHd.rol !== "cliente" && uHd.rol !== "proveedor" && mHd.includes("~prep.e.hoja_dest=1") && (uHd.rol === "admin" || mHd.some((x)=>/^(inventario|cotizaciones|picking|entrega)\+?$/.test(x) || /^@(picking|entrega|inventario|ventas)=[123]$/.test(x)));
      if (!okHd) throw new Error("Tu usuario no tiene permiso para «Imprimir hoja de destino». Pídelo en Administración → Usuarios.");
      if ("customer_id" in (b || {})) throw new Error("entrada_rechazada");
      const s = await getSo(b);
      if (!s.customer_id) throw new Error("Esta OV no tiene un cliente al que guardar el destinatario.");
      const clip = (v, n)=>String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, n);
      const rec = {
        titulo: clip(b.titulo, 80),
        nombre: clip(b.nombre, 120),
        cedula: clip(b.cedula, 32),
        telefono: clip(b.telefono, 40),
        lugar: clip(b.lugar, 300)
      };
      if (!rec.nombre) throw new Error("Escribe el nombre del destinatario.");
      if (!rec.titulo) throw new Error("Escribe un título para este destinatario (p. ej. Erickson Machala).");
      const uniqTitulo = (e)=>{
        const code = String((e && (e.code || e.cause && e.cause.code)) || "");
        const msg = String((e && e.message) || e || "");
        return code === "23505" || /cliente_receptores_customer_titulo|duplicate key|unique constraint/i.test(msg);
      };
      const payload = (row)=>({
        receptor: {
          id: row.id,
          titulo: row.titulo || "",
          nombre: row.nombre || "",
          cedula: row.cedula || "",
          telefono: row.telefono || "",
          lugar: row.lugar || ""
        },
        customer_id: row.customer_id
      });
      const recId = String(b.receptor_id || "").trim();
      if (/^[0-9a-f-]{36}$/i.test(recId)) {
        try {
          const [row] = await sql`update app.cliente_receptores
            set titulo=${rec.titulo}, nombre=${rec.nombre}, cedula=${rec.cedula}, telefono=${rec.telefono}, lugar=${rec.lugar}, updated_at=now()
            where id=${recId}::uuid and customer_id=${s.customer_id}
            returning id, titulo, nombre, cedula, telefono, lugar, customer_id`;
          if (row) return ok(payload(row));
        } catch (e) {
          if (uniqTitulo(e)) throw new Error("Ya existe un destinatario con ese título en este cliente.");
          throw e;
        }
      }
      try {
        const [row] = await sql`insert into app.cliente_receptores(customer_id, titulo, nombre, cedula, telefono, lugar, created_by, updated_at)
          values (${s.customer_id}, ${rec.titulo}, ${rec.nombre}, ${rec.cedula}, ${rec.telefono}, ${rec.lugar}, ${actor || ""}, now())
          on conflict (customer_id, titulo_norm)
          do update set nombre=excluded.nombre, cedula=excluded.cedula, telefono=excluded.telefono, lugar=excluded.lugar, titulo=excluded.titulo, updated_at=now()
          returning id, titulo, nombre, cedula, telefono, lugar, customer_id`;
        return ok(payload(row));
      } catch (e) {
        if (uniqTitulo(e)) throw new Error("Ya existe un destinatario con ese título en este cliente.");
        throw e;
      }
    }
    if (op === "auto_facturar") {
      // t2177u: mismo envío que el botón, PDF del servidor (pdfOV = MCInflowDoc so). dry=true no manda a Conta.
      const dry = b.dry === true;
      const out = await runAutoFacturar(sql, {
        actor: actor || "cron",
        dry,
        limit: b.limit,
        hoy: b.hoy,
        corte: b.corte,
        solo: b.solo,
        forzar: b.forzar === true,
        getDoc: async (so)=>{
          const s = await getSo({
            id: so.id
          });
          return await soDocPayload(s);
        },
        pdfOV: async (d)=>{
          const { pdfOV } = await import("./recibido_pdf.ts");
          return await pdfOV(d);
        },
        guardConsig
      });
      return ok(out);
    }
    if (op === "picklist" || op === "boxcontent") {
      // Mismos campos que el pick list del portal (MCPickListPdf): nombre, código, SKU, categoría, ubicación, sububicación, cantidad y foto
      const s = await getSo(b);
      const [c] = s.customer_id ? await sql`select name, ruc, email, phone from app.customers where id=${s.customer_id}` : [
        {}
      ];
      const [lo] = s.location_id ? await sql`select name from app.locations where id=${s.location_id}` : [
        {}
      ];
      const head = {
        num: s.order_number,
        fecha: s.order_date,
        cliente: c?.name || "",
        ruc: c?.ruc || "",
        contacto: s.contact_name || "",
        telefono: s.phone || c?.phone || "",
        email: s.email || c?.email || "",
        representante: s.sales_rep || (await sql`select t.name from app.hist_inflow_sales_orders o join app.hist_inflow_team_members t on t.inflow_id=o.sales_rep_team_member_id where o.inflow_id=${s.inflow_id}`.catch(()=>[]))[0]?.name || "",
        factura: s.factura_sri || "",
        bodega: lo?.name || "",
        notas: op === "picklist" ? s.pick_remarks : s.pack_remarks,
        po: s.po_number
      };
      if (op === "picklist") {
        const rows = await sql`select l.line_num, p.id product_id, p.sku, p.name nombre, l.description codigo, cat.name categoria, p.marca, p.default_sublocation,
          (select r.default_sublocation from app.product_reorder r where r.product_id=p.id and r.location_id=${s.location_id || LOC_PRINCIPAL} and coalesce(r.default_sublocation,'')<>'' limit 1) sub_def_loc,
          l.quantity::float pedido, coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=l.sales_order_id and k.product_id=l.product_id),0)::float pickeado,
          coalesce((select json_agg(json_build_object('loc_id',sl.location_id,'bodega',lo2.name,'sub',sl.sublocation,'stock',sl.quantity::float) order by (sl.location_id=${s.location_id}) desc, (sl.sublocation=p.default_sublocation) desc, sl.quantity desc)
            from app.stock_levels sl join app.locations lo2 on lo2.id=sl.location_id where sl.product_id=l.product_id and sl.quantity>0),'[]') ubicaciones, ${sql.unsafe(IMG_SQL)} img_path
          from app.sales_order_lines l left join app.products p on p.id=l.product_id left join app.categories cat on cat.id=p.category_id
          where l.sales_order_id=${s.id} and coalesce(p.item_type,'stockedProduct')<>'service' and not coalesce(l.is_discarded,false) order by l.line_num`;
        const sg = await signPaths(rows.map((r)=>r.img_path));
        const lineas = rows.map((r)=>{
          const u = (r.ubicaciones || []).map((x)=>({
              ...x,
              sub: sinR(x.sub)
            }));
          const enBod = u.filter((x)=>x.loc_id === s.location_id);
          const subs = (enBod.length ? enBod : u).map((x)=>x.sub).filter(Boolean);
          return {
            ...r,
            ubicaciones: u,
            img: sg[r.img_path] || "",
            ubicacion: head.bodega || "BODEGA PRINCIPAL",
            sububicacion: sinR(r.sub_def_loc) || sinR(r.default_sublocation) || enBod.map((x)=>x.sub).filter(Boolean).slice(0, 2).join(" "),
            codigo: r.codigo && r.codigo !== r.sku && r.codigo !== r.nombre ? r.codigo : "",
            cantidad: Math.max(r.pedido - r.pickeado, 0) || r.pedido
          };
        });
        return ok({
          ...head,
          orden: s.order_number,
          lineas
        });
      }
      const cajas = await sql`select k.package_no, k.container, k.weight_kg::float, k.length_m::float, k.width_m::float, k.height_m::float,
        coalesce((select json_agg(json_build_object('sku',p.sku,'nombre',p.name,'codigo',t.description,'categoria',cat.name,'cantidad',t.quantity::float,'series',t.serials,'img_path',${sql.unsafe(IMG_SQL)}) order by p.sku)
          from app.so_package_lines t left join app.products p on p.id=t.product_id left join app.categories cat on cat.id=p.category_id where t.package_id=k.id),'[]') lineas
        from app.so_packages k where k.sales_order_id=${s.id} order by k.package_no`;
      const sg = await signPaths(cajas.flatMap((k)=>(k.lineas || []).map((x)=>x.img_path)));
      for (const k of cajas)for (const x of k.lineas || []){
        x.img = sg[x.img_path] || "";
        if (x.codigo === x.sku || x.codigo === x.nombre) x.codigo = "";
      }
      return ok({
        ...head,
        orden: s.order_number,
        cajas
      });
    }
    if (op === "paraPiquear") {
      // b759 t2234u/t2235u: la lista principal ya no usa solo='listas'. Sin solo = OV con algún stock picable en la bodega de la OV (available o partial). solo='listas' (todo cubierto) se conserva. solo='pendientes' (faltantes, ~prep.pend). disponible se calcula SOLO en la bodega de la OV; stock_otras informa otras bodegas (p. ej. consignación) sin contarlas como picables.
      const solo = String(b.solo || "");
      if (solo === "pendientes" && !await puedePrepPend(sql, actor)) throw new Error("Tu usuario no tiene permiso para «Preparar orden: Pendientes/dividir». Pídelo en Administración → Usuarios.");
      const soloId = /^[0-9a-f-]{36}$/i.test(String(b.so_id || "")) ? String(b.so_id) : null;
      const rows = await sql`with ln as (
          select s.id so, s.order_number, s.order_date, coalesce(s.location_id, ${LOC_PRINCIPAL}::uuid) location_id, s.requested_ship_date, c.name cliente, l.id line_id, l.product_id, p.sku, p.name nombre, l.quantity q,
            coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=s.id and k.product_id=l.product_id),0) pk,
            coalesce((select sum(sl.quantity) from app.stock_levels sl where sl.product_id=l.product_id and sl.location_id=coalesce(s.location_id, ${LOC_PRINCIPAL}::uuid)),0) disp,
            ${sql.unsafe(IMG_SQL)} img_path,
            coalesce((select json_agg(json_build_object('sub',sl.sublocation,'stock',sl.quantity::float) order by (sl.sublocation=coalesce((select r.default_sublocation from app.product_reorder r where r.product_id=p.id and r.location_id=coalesce(s.location_id, ${LOC_PRINCIPAL}::uuid) limit 1),p.default_sublocation)) desc, sl.quantity desc) from app.stock_levels sl where sl.product_id=l.product_id and sl.location_id=coalesce(s.location_id, ${LOC_PRINCIPAL}::uuid) and sl.quantity>0),'[]') subs,
            coalesce((select json_agg(json_build_object('bodega',ob.bodega,'qty',ob.qty) order by ob.qty desc)
              from (
                select loc.name bodega, sum(sl2.quantity)::float qty
                from app.stock_levels sl2
                join app.locations loc on loc.id=sl2.location_id
                where sl2.product_id=l.product_id
                  and sl2.location_id is distinct from coalesce(s.location_id, ${LOC_PRINCIPAL}::uuid)
                group by loc.name
                having sum(sl2.quantity)<>0
              ) ob),'[]') stock_otras
          from app.sales_orders s join app.sales_order_lines l on l.sales_order_id=s.id join app.products p on p.id=l.product_id left join app.customers c on c.id=s.customer_id
          where not s.is_quote and not s.is_cancelled and not s.is_fully_picked and coalesce(p.item_type,'stockedProduct')<>'service' and not coalesce(l.is_discarded,false) and s.inventory_status in ('unfulfilled','started') and (${soloId}::uuid is null or s.id=${soloId}::uuid))
        select so, order_number, order_date, location_id, requested_ship_date, cliente, json_agg(json_build_object('line_id',line_id,'product_id',product_id,'sku',sku,'nombre',nombre,'pedido',q::float,'pickeado',pk::float,
          'pendiente',greatest(q-pk,0)::float,'disponible',least(greatest(q-pk,0),greatest(disp,0))::float,'img_path',img_path,'subs',subs,'stock_otras',stock_otras) order by sku) lineas
        from ln group by 1,2,3,4,5,6 order by order_date`;
      const sg = await signPaths(rows.flatMap((r)=>r.lineas.map((x)=>x.img_path)));
      const locs = await sql`select id, name from app.locations`;
      const ln = {};
      for (const l of locs)ln[l.id] = l.name;
      const out = [];
      for (const r of rows){
        const pend = r.lineas.filter((x)=>x.pendiente > 0);
        if (!pend.length) continue;
        const full = pend.every((x)=>x.disponible >= x.pendiente), any = pend.some((x)=>x.disponible > 0);
        const cl = clasificar(r);
        if (solo === "listas" && cl !== "lista") continue;
        if (solo === "pendientes" && cl !== "pendiente") continue;
        if (!any && solo !== "pendientes" && !soloId) continue;
        for (const x of r.lineas){
          x.img = sg[x.img_path] || "";
          x.subs = (x.subs || []).map((u)=>({
              ...u,
              sub: sinR(u.sub)
            }));
        }
        out.push({
          ...r,
          bodega: ln[r.location_id] || "",
          disponibilidad: full ? "available" : any ? "partial" : "none",
          ...solo === "pendientes" ? {
            faltan: pend.filter((x)=>x.disponible < x.pendiente).map((x)=>({
                line_id: x.line_id,
                sku: x.sku,
                nombre: x.nombre,
                pedido: x.pedido,
                disponible: x.disponible,
                falta: mcRound((x.pendiente - x.disponible) * 1e4) / 1e4
              })),
            divisible: any
          } : {}
        });
      }
      return ok({
        ordenes: out
      });
    }
    if (op === "productoUbicaciones") {
      const [p] = await sql`select p.id, p.sku, p.name, p.default_location_id, p.default_sublocation, ${sql.unsafe(IMG_SQL)} img_path from app.products p where (${/^[0-9a-f-]{36}$/i.test(String(b.product_id || "")) ? String(b.product_id) : null}::uuid in (p.id, p.inflow_id)) or p.sku=${String(b.sku || "")} limit 1`;
      if (!p) throw new Error("Producto no existe");
      const st = await sql`select sl.location_id, l.name bodega, sl.sublocation, sum(sl.quantity)::float stock from app.stock_levels sl join app.locations l on l.id=sl.location_id where sl.product_id=${p.id} group by 1,2,3 having sum(sl.quantity)<>0 order by 2,3`;
      /* t2094u EFCH: predeterminada por bodega (misma lógica que la ficha b570) para autollenar «Hacia sub.» en transferencias; aditivo, la UI solo lo usa con ~stk.e.subdest=1 */ const sub_defaults = await sql`select distinct on (location_id) location_id, bodega, sub from (
      select r.location_id, trim(l.name) bodega, upper(trim(r.default_sublocation)) sub from app.product_reorder r join app.locations l on l.id=r.location_id where r.product_id=${p.id} and coalesce(trim(r.default_sublocation),'')<>''
      union all select l.id, trim(l.name), upper(trim(${p.default_sublocation || ''}::text)) from app.locations l where coalesce(trim(${p.default_sublocation || ''}::text),'')<>'' and l.id=coalesce(${p.default_location_id || null}::uuid,'a4b0d9f6-9544-4200-aefa-43ed6c027484'::uuid) and not exists (select 1 from app.product_reorder r2 where r2.product_id=${p.id} and r2.location_id=l.id and coalesce(trim(r2.default_sublocation),'')<>'')
    ) d order by location_id, sub`.then((r)=>r.map((x)=>({
            ...x,
            sub: sinR(x.sub)
          })).filter((x)=>x.sub)).catch(()=>[]);
      if (b.lite) return ok({
        sub_defaults,
        producto: {
          id: p.id,
          sku: p.sku,
          name: p.name,
          default_location_id: p.default_location_id,
          default_sublocation: sinR(p.default_sublocation)
        },
        stock: st.map((x)=>({
            ...x,
            sublocation: sinR(x.sublocation)
          }))
      }); // b298: formulario de transferencia (rápido)
      const subs = await sql`select location_id, sublocation from app.sublocations order by 1,2`.catch(()=>[]);
      const sg = await signPaths([
        p.img_path
      ]);
      return ok({
        producto: {
          ...p,
          default_sublocation: sinR(p.default_sublocation),
          img: sg[p.img_path] || ""
        },
        stock: st.map((x)=>({
            ...x,
            sublocation: sinR(x.sublocation)
          })),
        sububicaciones: subs.filter((x)=>!/rumi/i.test(x.sublocation || "")),
        sub_defaults,
        bodegas: await sql`select id, name from app.locations where is_active order by is_default desc, name`
      });
    }
    if (op === "setUbicacionDefault" && b.solo_bodega) return ok(await maestros("stk_sub_default", b, sql, actor)); /* b440: predeterminada por bodega sin tocar la bodega por defecto del producto (permiso prod.e.ubicacion) */ 
    if (op === "setUbicacionDefault") {
      const pid = String(b.product_id || "");
      const sub = String(b.sublocation || "").trim().toUpperCase().slice(0, 40);
      const [p] = await sql`update app.products set default_location_id=${b.location_id || null}, default_sublocation=${sub || null}, updated_at=now() where id=${pid}::uuid returning id, inflow_id, sku`;
      if (!p) throw new Error("Producto no existe");
      if (b.location_id) {
        if (sub) {
          const [okSub] = await sql`select 1 ok where exists (select 1 from app.sublocations s where s.location_id=${b.location_id}::uuid and upper(trim(s.code))=${sub} and coalesce(s.is_active,true)) or exists (select 1 from app.stock_levels sl where sl.location_id=${b.location_id}::uuid and upper(trim(coalesce(sl.sublocation,'')))=${sub})`;
          if (!okSub) throw new Error("Esa sububicación no existe en la bodega");
        }
        const u = await sql`update app.product_reorder set default_sublocation=${sub || null} where product_id=${p.id} and location_id=${b.location_id}::uuid returning product_id`;
        if (!u.length && sub) await sql`insert into app.product_reorder(product_id, location_id, default_sublocation) values (${p.id}, ${b.location_id}::uuid, ${sub})`;
        const [chk] = await sql`select upper(trim(coalesce(default_sublocation,''))) sub from app.product_reorder where product_id=${p.id} and location_id=${b.location_id}::uuid order by 1 limit 1`;
        if ((chk?.sub || "") !== sub) throw new Error("La predeterminada no quedó guardada");
      }
      const [l] = b.location_id ? await sql`select inflow_id from app.locations where id=${b.location_id}` : [
        null
      ];
      await sql`insert into app.inv_outbox(actor, op, entity_id, payload, inflow_request, status, mode) values (${actor}, 'ubicacionDefault', ${p.id}, ${sql.json(b)},
        ${sql.json({
        put: "/products",
        body: {
          productId: p.inflow_id,
          defaultLocationId: l?.inflow_id || null,
          defaultSublocation: sub || null
        }
      })}, ${moduloOn("ubicacionDefault") ? "pendiente" : "simulado"}, ${moduloOn("ubicacionDefault") ? "real" : "prueba"})`;
      return ok({
        sku: p.sku
      });
    }
    if (op === "reubicar") {
      const pid = String(b.product_id || ""), loc = String(b.location_id || ""), q = Number(b.quantity), from = String(b.from_sub || "").toUpperCase(), to = String(b.to_sub || "").trim().toUpperCase();
      if (!(q > 0) || !to || from === to) throw new Error("Datos de reubicación inválidos");
      const [st] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${pid}::uuid and location_id=${loc}::uuid and sublocation=${from}`;
      if (st.q < q) throw new Error("Stock insuficiente en " + (from || "sin sububicación") + " (" + st.q + ")");
      const [p] = await sql`select inflow_id from app.products where id=${pid}::uuid`;
      const [l] = await sql`select inflow_id from app.locations where id=${loc}::uuid`;
      const [ob] = await sql`insert into app.inv_outbox(actor, op, entity_id, payload, inflow_request, status, mode) values (${actor}, 'reubicar', ${pid}::uuid, ${sql.json(b)},
        ${sql.json({
        put: "/stock-transfers",
        body: {
          fromLocationId: l.inflow_id,
          toLocationId: l.inflow_id,
          status: "Completed",
          lines: [
            {
              productId: p.inflow_id,
              quantity: {
                standardQuantity: String(q)
              },
              fromSublocation: from,
              toSublocation: to
            }
          ]
        }
      })}, ${moduloOn("reubicar") ? "pendiente" : "simulado"}, ${moduloOn("reubicar") ? "real" : "prueba"}) returning id`;
      await localMoves([
        {
          product_id: pid,
          location_id: loc,
          sublocation: from,
          delta: -q,
          kind: "reubicar",
          outbox_id: ob.id
        },
        {
          product_id: pid,
          location_id: loc,
          sublocation: to,
          delta: q,
          kind: "reubicar",
          outbox_id: ob.id
        }
      ]);
      return ok({
        outbox: ob.id
      });
    }
    if (op === "clienteByInflow") {
      const [c] = await sql`select id, name from app.customers where inflow_id=${String(b.inflow_id || "")}::uuid`;
      return ok({
        cliente: c || null
      });
    }
    if (op === "productosByInflow") {
      const rows = await sql`select id, inflow_id from app.products where inflow_id = any(${(b.ids || []).map(String)}::uuid[])`;
      const map = {};
      for (const r of rows)map[r.inflow_id] = r.id;
      return ok({
        map
      });
    }
    if (op === "linkInflow") {
      const s = await getSo(b);
      const num = String(b.inflow_number || "");
      await sql`update app.sales_orders set inflow_id=${s.id}, order_number=${num || s.order_number}, root_number=case when split_path is null then ${num || s.order_number} else root_number end, quote_number=coalesce(quote_number, case when is_quote then null end), sync_status='synced', sync_error=null where id=${s.id}`;
      await sql`update app.sales_order_lines set inflow_id=id where sales_order_id=${s.id} and inflow_id is null`;
      await sql`update app.so_outbox set status='enviado', sent_at=now(), error='enviado por AdminAPI (respaldo)', inflow_response=${sql.json({
        orderNumber: num
      })} where sales_order_id=${s.id} and status in ('pendiente','error')`;
      if (num && num !== s.order_number) await sql`insert into app.document_numbers(number,doc_type,root_number,doc_id) values (${num},'SQ',${num},${s.id}) on conflict do nothing`;
      await audit("linkInflow", s.id, {
        num
      });
      try {
        await pullOrder(sql, s.id);
      } catch (_) {}
      return ok({
        order_number: num || s.order_number
      });
    }
    // ===== b271: Portal cliente → Cotizaciones Supabase (retiro de Precotizaciones). Solo AdminAPI (x-sheets-secret), que valida al usuario cliente. =====
    if (op === "cli_solicitud" || op === "cli_cots" || op === "cli_aprobar") {
      const emp = String(b.empresa || "").trim();
      if (!emp) throw new Error("Tu cuenta aún no está vinculada a una empresa");
      const [cu] = await sql`select * from app.customers where lower(trim(name))=lower(${emp}) and coalesce(is_active,true) order by updated_at desc nulls last limit 1`;
      if (!cu) throw new Error("La empresa «" + emp + "» no está en el sistema. Minecore debe vincularla.");
      if (op === "cli_solicitud") {
        const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200);
        if (!items.length) throw new Error("El carrito está vacío");
        const skus = [
          ...new Set(items.map((x)=>String(x.sku || "").trim()).filter(Boolean))
        ];
        const P = await sql`select p.id, p.sku, p.name, coalesce(v.precio,0)::float precio from app.products p left join app.v_inventario_portal v on v.sku=p.sku where p.sku = any(${skus}) and p.is_active`;
        const by = {};
        for (const x of P)by[x.sku] = x;
        const faltan = skus.filter((k)=>!by[k]);
        if (faltan.length) throw new Error("Productos no disponibles: " + faltan.join(", "));
        let desc = Number(cu.discount) || 0;
        if (desc > 0 && desc <= 1) desc *= 100;
        desc = Math.max(0, Math.min(99, desc));
        const lineas = items.map((x)=>{
          const p0 = by[String(x.sku).trim()];
          return {
            product_id: p0.id,
            description: p0.name,
            quantity: Math.max(1, Math.min(100000, parseInt(x.cantidad, 10) || 1)),
            unit_price: p0.precio,
            discount_pct: desc
          };
        });
        const rem = ("Solicitud cliente (portal) · " + String(b.usuario || "") + (b.contacto ? " · contacto: " + String(b.contacto).slice(0, 160) : "") + (b.comentario ? "\n" + String(b.comentario).slice(0, 1000) : "")).slice(0, 1400);
        const self = async (body)=>(await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/ventas-api", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-sheets-secret": Deno.env.get("SHEETS_SECRET")
            },
            body: JSON.stringify(body)
          })).json();
        const r = await self({
          op: "save",
          actor: actor || "portal-cliente",
          prueba: PRUEBA || undefined,
          orden: {
            customer_id: cu.id,
            is_quote: true,
            contact_name: String(b.contacto || "").slice(0, 160) || null,
            order_remarks: rem
          },
          lineas
        });
        if (!r?.ok) throw new Error(r?.error || "No se pudo crear la cotización");
        await sql`update app.sales_orders set portal=${sql.json({
          solicitud: true,
          usuario: String(b.usuario || ""),
          contacto: String(b.contacto || ""),
          comentario: String(b.comentario || "").slice(0, 1000),
          at: new Date().toISOString()
        })} where id=${r.id}::uuid`;
        await audit("solicitud_cliente", r.id, {
          usuario: b.usuario,
          n: lineas.length
        });
        return ok({
          id: r.id,
          order_number: r.order_number,
          n: lineas.length,
          cliente: cu.name
        });
      }
      if (op === "cli_aprobar") {
        const [s] = await sql`select * from app.sales_orders where id=${String(b.id || "")}::uuid and customer_id=${cu.id}`;
        if (!s) throw new Error("Esta cotización no pertenece a tu organización");
        if (s.is_cancelled) throw new Error("Cotización cancelada");
        if (!s.is_quote) throw new Error("Esta cotización ya es una Orden de Venta");
        if (s.portal?.aprobado) return ok({
          ya: true,
          order_number: s.order_number
        });
        await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
          aprobado: {
            por: String(b.usuario || ""),
            at: new Date().toISOString()
          }
        })} where id=${s.id}`;
        await audit("aprobada_cliente", s.id, {
          usuario: b.usuario
        });
        return ok({
          order_number: s.order_number,
          cliente: cu.name
        });
      }
      // cli_cots: «Mis solicitudes» (mismas claves que AdminAPI misCotizaciones)
      const L = await sql`select s.id, s.order_number, s.order_date, s.is_quote, s.is_cancelled, s.sync_status, s.portal, s.subtotal::float subtotal,
          (select o.order_number from app.sales_orders o where o.quote_number=s.order_number and not o.is_quote and not coalesce(o.is_cancelled,false) order by o.order_date limit 1) num_ov,
          coalesce((select json_agg(json_build_object('sku',l.sku,'nombre',coalesce(p.name,l.description),'cantidad',l.quantity::float,'precio',l.unit_price::float,'descuento',coalesce(l.discount_pct,0)::float,'subtotal',l.subtotal::float,'img',(select i.storage_path from app.product_images i where i.product_id=l.product_id order by i.is_default desc nulls last limit 1)) order by l.line_num)
            from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=s.id and not coalesce(l.is_discarded,false)),'[]'::json) items
        from app.sales_orders s where s.customer_id=${cu.id} and s.portal is not null and not coalesce(s.is_cancelled,false) and (s.is_quote or s.quote_number is not null) order by app.mc_fdoc(s.order_date) desc, app.mc_ndoc(s.order_number) desc, s.order_number desc limit 50`;
      const imgs = new Set();
      for (const x of L)for (const it of x.items)if (it.img) imgs.add(it.img);
      const sg = await signPaths([
        ...imgs
      ]);
      const sol = L.map((x)=>{
        const enInflow = x.sync_status === "synced" || inflowOffSync(); // b550
        const estado = x.num_ov || !x.is_quote ? "ORDEN" : x.portal?.aprobado ? "APROBADA" : enInflow && (x.portal?.revisado || x.portal?.aprobado) ? "CREADA" : "NUEVA";
        const items = x.items.map((it)=>{
          const fin = r2(it.precio * (1 - it.descuento / 100));
          return estado === "NUEVA" ? {
            sku: it.sku,
            nombre: it.nombre,
            img: sg[it.img] || "",
            cantidad: it.cantidad
          } : {
            sku: it.sku,
            nombre: it.nombre,
            img: sg[it.img] || "",
            cantidad: it.cantidad,
            precio: it.precio,
            descuento: it.descuento,
            precioFinal: fin,
            subtotal: it.subtotal
          };
        });
        return {
          id: x.id,
          fuente: "supabase",
          fecha: new Date(new Date(x.order_date).getTime() - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " "),
          empresa: cu.name,
          n: items.length,
          items,
          estado,
          inflowNum: estado !== "NUEVA" ? x.order_number : "",
          revision: estado === "NUEVA",
          numOV: x.num_ov || "",
          ...estado !== "NUEVA" ? {
            subtotal: r2(x.subtotal)
          } : {}
        };
      });
      return ok({
        solicitudes: sol
      });
    }
    if (op === "so_estado") {
      const ids = (Array.isArray(b.ids) ? b.ids : [
        b.id
      ]).map(String).filter((x)=>/^[0-9a-f-]{36}$/i.test(x)).slice(0, 50);
      return ok({
        items: await sql`select id, sync_status, inventory_status, estado, (select count(*)::int from app.so_outbox o where o.sales_order_id=s.id and o.status in ('pendiente','enviando','error')) cola from app.sales_orders s where id = any(${ids}::uuid[])`
      });
    }
    if (op === "emit") {
      if (await inflowApagado()) return ok({
        apagado: true,
        nota: INFLOW_APAGADO_MSG
      }); // b361-corte: no toca el outbox
      if (b.reintentar) {
        const t = {
          ventas: "so_outbox",
          inventario: "inv_outbox",
          manufactura: "mo_outbox",
          compras: "po_outbox",
          stock: "stk_outbox"
        }[String(b.reintentar.modulo)];
        if (!t) throw new Error("módulo inválido");
        await sql.unsafe(`update app.${t} set status='pendiente', attempts=0, next_at=null where id=$1 and status in ('error','fallido')`, [
          Number(b.reintentar.id)
        ]);
      }
      return ok({
        procesados: await emisor.run(Math.min(Number(b.limit) || 10, 25))
      });
    }
    if (op === "inflowGet") {
      const pth = String(b.path || "");
      if (!/^\/(products|sales-orders|manufacturing-orders|stock-transfers|purchase-orders|stock-adjustments|stock-counts)\/[0-9a-f-]{36}(\?[a-zA-Z=,]*)?$/.test(pth)) throw new Error("ruta no permitida");
      return ok({
        data: await inflow("GET", pth)
      });
    } // solo lectura, para verificar
    if (op === "outboxErrores") return ok({
      items: await sql`select * from app.v_outbox_errores order by created_at desc limit 200`,
      activos: String(Deno.env.get("VENTAS_EMISOR_OPS") || "")
    });
    if (op === "outboxReintentar") {
      const t = {
        ventas: "so_outbox",
        inventario: "inv_outbox",
        manufactura: "mo_outbox",
        compras: "po_outbox",
        stock: "stk_outbox"
      }[String(b.modulo)];
      if (!t) throw new Error("módulo inválido");
      const r = await sql.unsafe(`update app.${t} set status='pendiente', attempts=0, next_at=null where id=$1 and status in ('error','fallido') returning id`, [
        Number(b.id)
      ]);
      return ok({
        reintentado: r.length,
        procesados: await emisor.run(5)
      });
    }
    if (op === "outbox") return ok({
      items: await sql`select id, created_at, actor, op, sales_order_id, status, mode, attempts, error from app.so_outbox order by id desc limit 100`,
      errores: await sql`select * from app.v_outbox_errores order by created_at desc limit 200`,
      activos: String(Deno.env.get("VENTAS_EMISOR_OPS") || ""),
      resumen: await sql`select modulo, status, count(*)::int n from (select 'ventas' modulo, status from app.so_outbox union all select 'inventario', status from app.inv_outbox union all select 'manufactura', status from app.mo_outbox union all select 'compras', status from app.po_outbox union all select 'stock', status from app.stk_outbox) x where status in ('pendiente','error','enviando','fallido','verificado') group by 1,2 order by 1,2`
    });
    if (op === "reconcile") return ok({
      rows: [],
      apagado: true,
      nota: "inFlow cerrado"
    }); /* inflow-cleanup F3 */ 
    if (/^doc_(print_|pair_begin$|sender_)/.test(String(op || ""))) {
      try {
        const out = await docUser(String(op), b, sql, actor);
        return Response.json({
          ok: true,
          ...out,
          physically_printed: false
        });
      } catch (e) {
        return Response.json({
          ok: false,
          code: e?.code || "error",
          error: String(e?.code || e?.message || e).slice(0, 200),
          physically_printed: false
        });
      }
    }
    if (String(op || "").startsWith("ticket_bodega_")) {
      /* b769: ticket de bodega remoto; permiso ~prep.e.ticket_bodega=1 validado dentro. */
      try {
        const out = await ticketBodegaUser(String(op), b, sql, actor);
        return Response.json({ ok: true, ...out });
      } catch (e) {
        return Response.json({ ok: false, ticket_bodega: 1, code: (e as any)?.code || (/entrada_rechazada/.test(String((e as any)?.message || e)) ? "entrada_rechazada" : "error"), error: String((e as any)?.message || e).slice(0, 200) });
      }
    }
    if (String(op || "").startsWith("etiq_")) {
      const out = await etiqUser(String(op), b, sql, actor);
      return Response.json({
        ok: true,
        ...out,
        physically_printed: false
      });
    }
    throw new Error("op desconocida: " + op);
  } catch (e) {
    return Response.json({
      ok: false,
      error: String(e.message || e).slice(0, 500),
      ...e?.negativo ? {
        necesita_aprobacion: true,
        negativo: e.negativo
      } : {},
      ...e?.consig ? {
        consig_saldo: e.consig
      } : {}
    });
  } finally{
    /* b349-pool: no se cierra (pool compartido) */ if (!/^(emit|meta|clientes|catalogos|productos|list|get|picklist|boxcontent|attachmentUrl|reconcile|outbox|outboxErrores|paraPiquear|doc|refs|categorias|productoUbicaciones|stk_buscar|stk_series|nav_.*|dash_.*|rep|cxc_cartera|cxc_config|.*_list|.*_get|.*_reasons|.*_productos|.*_vendors|prod_catalogos|consig_data|ant_data|inflowGet|bot_inbox_.*|so_estado|etiq_.*|doc_.*|acta_datos|rp_.*)$/.test(String(b.op || ""))) kickNow();
  }
});
