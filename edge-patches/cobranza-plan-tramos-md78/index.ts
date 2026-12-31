// cobranza-api v1 — MD-55 Etapa 2 (2026-12-14). Puerta del enlace personal de cobranza (público con token) + operaciones admin de Cobranzas.
// Público: { op: "token_get" | "token_plan_preview" | "token_fecha" | "token_plan", token, ... }. Token = 32 bytes aleatorios (base64url); en BD solo su SHA-256.
// Admin:   { op: "adm_*", t: <token de sesión del portal> }  (mismo token firmado que valida portal-api; rol admin; sin «Entrar como»)
//          o servidor-a-servidor con header x-sheets-secret.
// Nada se envía al cliente mientras cxc_escalera.acuse_activo=false: los correos quedan 'retenido' en app.cxc_correos_salida.
import { db, cfg, SHEETS, ROLLBACK, hoyEC, addDays, fechaEs, money, r2, amortizar, sha256hex, ventas, FIRMA, correoSalida, despachar, aviso } from "./comun.ts";
import { preview } from "./escalera.ts";
import { condiciones, calcularPlan, planCfg } from "./plan_tramos.ts";
import { terminosPlan, validarAceptacion } from "./plan_terminos.ts";
const ORIGINS = [
  "https://portal.minecore.ec",
  "https://estebanfch-cell.github.io"
];
const enc = new TextEncoder();
const b64u = (b)=>btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s)=>Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c)=>c.charCodeAt(0));
let KEY = null;
async function key() {
  if (KEY) return KEY;
  const k0 = await crypto.subtle.importKey("raw", enc.encode(SHEETS), {
    name: "HMAC",
    hash: "SHA-256"
  }, false, [
    "sign"
  ]);
  const raw = new Uint8Array(await crypto.subtle.sign("HMAC", k0, enc.encode("minecore-portal-session-v1")));
  return KEY = await crypto.subtle.importKey("raw", raw, {
    name: "HMAC",
    hash: "SHA-256"
  }, false, [
    "verify"
  ]);
}
async function verify(t) {
  const [p, s] = String(t || "").split(".");
  if (!p || !s) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await key(), unb64u(s), enc.encode(p));
  } catch  {
    ok = false;
  }
  if (!ok) return null;
  const c = JSON.parse(new TextDecoder().decode(unb64u(p)));
  if (c.v !== 1 || !c.u || !c.r || !Array.isArray(c.m) || !(c.exp > Date.now() / 1000) || c.exp - c.iat > 3600) return null;
  return c;
}
async function admin(req, b) {
  if (SHEETS && req.headers.get("x-sheets-secret") === SHEETS) return {
    u: String(b.actor || "servidor"),
    servidor: true
  };
  const u = await verify(b.t);
  if (!u || u.imp || u.pvw) return null;
  const [rv] = await db()`select extract(epoch from max(at))::float x from app.portal_revocations where nombre in (${u.u}, '*')`;
  if (rv?.x && rv.x >= u.iat) return null;
  const [lv] = await db()`select nombre, rol, activo from app.portal_users where lower(nombre)=lower(${u.u})`;
  if (!lv || !lv.activo || String(lv.rol) !== "admin") return null;
  return {
    u: lv.nombre
  };
}
async function rl(k, max, seg) {
  const [r] = await db()`select count(*)::int n from app.cxc_rate where k=${k} and at > now() - make_interval(secs => ${seg})`;
  if (r.n >= max) return false;
  await db()`insert into app.cxc_rate(k) values (${k})`;
  if (Math.random() < 0.03) await db()`delete from app.cxc_rate where at < now() - interval '2 days'`;
  return true;
}
const NO = {
  ok: false,
  error: "Enlace no válido o vencido. Escríbanos a cobranzas@minecore.ec."
};
async function tokenRow(tok) {
  if (typeof tok !== "string") return null;
  const clean = tok.trim().replace(/[.,;:!?)\]>'"]+$/, "");
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(clean)) return null;
  const [r] = await db()`select * from app.cxc_tokens where token_hash=${await sha256hex(clean)} and revocado_at is null and expira_at > now()`;
  return r || null;
}
async function datosCliente(customer_id) {
  const r = await ventas({
    op: "cxc_cartera",
    customer_id
  });
  const c = (r.clientes || [])[0];
  if (!c) return null;
  const hoy = hoyEC();
  const facturas = [];
  for (const f of c.facturas || []){
    const pend = (f.cuotas_todas || []).filter((q)=>q.estado !== "pagada" && (q.pendiente || 0) > 0.005);
    if (pend.length) {
      for (const q of pend)facturas.push({
        factura: f.factura || f.ov,
        cuota: `${q.i || q.seq}/${q.n || f.cuotas_todas.length}`,
        emision: f.fecha,
        vence: q.vence,
        total: r2(q.monto),
        abonos: r2(q.abonado || 0),
        retencion: 0,
        saldo: r2(q.pendiente),
        estado: q.vence && q.vence < hoy ? "vencida" : "por vencer",
        dias_atraso: q.vence && q.vence < hoy ? Math.max(0, Number(q.dias) || 0) : 0
      });
      continue;
    }
    if (Number(f.saldo) > 0.005) facturas.push({
      factura: f.factura || f.ov,
      cuota: null,
      emision: f.fecha,
      vence: f.vence,
      total: r2(f.total),
      abonos: r2(f.pagado),
      retencion: r2(f.retencion || 0),
      saldo: r2(f.saldo),
      estado: f.vence && f.vence < hoy ? "vencida" : "por vencer",
      dias_atraso: f.vence && f.vence < hoy ? Math.max(0, Number(f.dias) || 0) : 0
    });
  }
  const saldo = r2(facturas.reduce((s, f)=>s + f.saldo, 0)), vencido = r2(facturas.filter((f)=>f.estado === "vencida").reduce((s, f)=>s + f.saldo, 0));
  return {
    cliente: String(c.cliente).trim(),
    saldo,
    vencido,
    por_vencer: r2(saldo - vencido),
    facturas
  };
}
function limites(c, d?) {
  const hoy = hoyEC();
  let fechaMax = Number(c.fecha_max_dias);
  if (d && planCfg(c).plan_tramos_activo !== false && !condiciones(d, c, hoy).elegible) fechaMax = Math.min(fechaMax, 15);
  return {
    fecha_min: addDays(hoy, 1),
    fecha_max: addDays(hoy, fechaMax),
    cuotas_min: Number(c.plan_min_cuotas),
    cuotas_max: Number(c.plan_max_cuotas),
    primera_min: addDays(hoy, 7),
    primera_max: addDays(hoy, Number(c.plan_primera_max_dias)),
    tasa_ref: Number(c.plan_tasa_ref || 0),
    plan_tramos_activo: planCfg(c).plan_tramos_activo !== false,
    nota_tasa: Number(c.plan_tasa_ref || 0) > 0 ? "Tabla referencial; la tasa definitiva se fija en el acta de pago." : "Tabla referencial sin intereses; las condiciones definitivas se fijan en el acta de pago."
  };
}
const isoOk = (s)=>typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T12:00:00Z"));
const limpio = (s, n)=>String(s ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);
async function crearSolicitud(tx, o) {
  // una sola solicitud pendiente por cliente: la nueva reemplaza a la anterior
  const viejas = await tx`update app.cxc_solicitudes set estado='reemplazada' where customer_id=${o.customer_id}::uuid and estado='por_aprobar' and tipo in ('fecha','plan') returning compromiso_id, aviso_id`;
  for (const v of viejas){
    if (v.compromiso_id) await tx`update app.cxc_compromisos set estado='anulado', updated_at=now() where id=${v.compromiso_id} and estado='por_aprobar'`;
    if (v.aviso_id) await tx`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por='reemplazada' where id=${v.aviso_id} and estado='abierto'`;
  }
  const [k] = await tx`insert into app.cxc_compromisos(cliente,customer_id,fecha,monto,origen,estado) values (${o.cliente},${o.customer_id}::uuid,${o.fecha_comp},${o.monto_comp},'enlace','por_aprobar') returning id`;
  const [rsp] = await tx`insert into app.cxc_respuestas(cliente,customer_id,canal,texto,origen) values (${o.cliente},${o.customer_id}::uuid,'enlace',${o.resumen},'enlace') returning id`;
  const [s] = await tx`insert into app.cxc_solicitudes(tipo,cliente,customer_id,token_id,respuesta_id,compromiso_id,fecha_pago,cuotas,tasa,monto,primera_cuota,tabla,contacto_nombre,contacto_email,nota,resumen,propuesta,ip_hash)
    values (${o.tipo},${o.cliente},${o.customer_id}::uuid,${o.token_id},${rsp.id},${k.id},${o.fecha_pago ?? null},${o.cuotas ?? null},${o.tasa ?? null},${o.monto},${o.primera_cuota ?? null},${o.tabla ? tx.json(o.tabla) : null},${o.nombre || null},${o.email || null},${o.nota || null},${o.resumen},${o.propuesta},${o.ip_hash}) returning id`;
  await tx`update app.cxc_respuestas set solicitud_id=${s.id} where id=${rsp.id}`;
  const av = await aviso(tx, "cxc_solicitud", `Cobranza · ${o.cliente}: ${o.resumen} — por aprobar`, "cxcsol:" + s.id);
  await tx`update app.cxc_solicitudes set aviso_id=${av} where id=${s.id}`;
  return s.id;
}
const textoAprobacion = (s)=>s.tipo === "fecha" ? `Estimados señores de ${s.cliente}:\n\nLes confirmamos que hemos registrado su compromiso de pago para el ${fechaEs(String(s.fecha_pago).slice(0, 10))} por el saldo de ${money(s.monto)}. Mientras el compromiso esté vigente no recibirán recordatorios de pago.\n\nSi el pago ya fue realizado, les agradeceremos enviarnos el comprobante a cobranzas@minecore.ec.\n\nAtentamente,\n${FIRMA}` : s.tipo === "plan" && s.tabla?.modelo === "tramos" ? `Estimados señores de ${s.cliente}:\n\nLes confirmamos que hemos aprobado el plan de pagos para el saldo de ${money(s.monto)}:\n\n${(s.tabla?.filas || []).map((f)=>`${f.tipo === "entrada" ? "Entrada" : "Cuota " + f.n} — ${fechaEs(f.fecha)} — capital ${money(f.capital)} + interés ${money(f.interes)} = ${money(f.monto)}`).join("\n")}\n\nTotal interés: ${money(s.tabla?.total_interes)}. Total a pagar: ${money(s.tabla?.total_a_pagar)}.\n\n${s.tabla?.texto_entrada || ""}\n${s.tabla?.texto_legal || ""}\n${s.tabla?.texto_incumplimiento || ""}\n\nPara formalizarlo les enviaremos el acta de pago con las instrucciones de firma (firma electrónica certificada o reconocimiento de firmas ante notario).\n\nAtentamente,\n${FIRMA}` : s.tipo === "plan" ? `Estimados señores de ${s.cliente}:\n\nLes confirmamos que hemos aprobado el plan de pagos para el saldo de ${money(s.monto)}: ${s.cuotas} cuotas mensuales de ${money(s.tabla?.cuota)}, la primera el ${fechaEs(String(s.primera_cuota).slice(0, 10))}.\n\n${(s.tabla?.filas || []).map((f)=>`Cuota ${f.n} — ${fechaEs(f.fecha)} — ${money(f.cuota)}`).join("\n")}\n\nPara formalizarlo les enviaremos el acta de pago con las instrucciones de firma (firma electrónica certificada o reconocimiento de firmas ante notario).\n\nAtentamente,\n${FIRMA}` : String(s.propuesta || "");
const textoRechazo = (s, contra)=>`Estimados señores de ${s.cliente}:\n\nAgradecemos su respuesta y el interés en regularizar el saldo de ${money(s.monto)}. En las condiciones propuestas no nos es posible aceptar la solicitud. Con el ánimo de llegar a un acuerdo, les proponemos la siguiente alternativa:\n\n${contra}\n\nPara aceptarla pueden responder a este correo.\n\nAtentamente,\n${FIRMA}`;
async function paraDe(s) {
  if (s.contacto_email) return s.contacto_email;
  const c = await ventas({
    op: "cxc_config"
  });
  const x = (c.clientes || []).find((y)=>y.customer_id === s.customer_id);
  return x?.emails || null;
}
Deno.serve(async (req)=>{
  const o = req.headers.get("origin") || "";
  const cors = {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type"
  };
  const out = (x, status = 200)=>new Response(JSON.stringify(x), {
      status,
      headers: {
        ...cors,
        "content-type": "application/json"
      }
    });
  if (req.method === "OPTIONS") return new Response(null, {
    status: 204,
    headers: cors
  });
  if (req.method === "GET") return out({
    ok: true,
    fn: "cobranza-api",
    v: 5
  }); // boot-ping
  if (req.method !== "POST") return out({
    ok: false
  }, 405);
  if (o && !ORIGINS.includes(o)) return out({
    ok: false,
    error: "origen no permitido"
  }, 403);
  const b = await req.json().catch(()=>({}));
  const op = String(b.op || "");
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const ipH = (await sha256hex("md55|" + SHEETS.slice(0, 8) + "|" + ip)).slice(0, 24);
  try {
    if (op === "ping") return out({
      ok: true,
      fn: "cobranza-api",
      v: 5
    });
    // ================= PÚBLICO (token) =================
    if (op.startsWith("token_")) {
      if (!await rl("ip:" + ipH, 60, 600)) return out({
        ok: false,
        error: "Demasiadas solicitudes. Intente en unos minutos."
      }, 429);
      const t = await tokenRow(b.token);
      if (!t) {
        await rl("bad:" + ipH, 1000, 600);
        return out(NO, 404);
      }
      if (!await rl("tok:" + t.id, 120, 3600)) return out({
        ok: false,
        error: "Demasiadas solicitudes. Intente más tarde."
      }, 429);
      const c = await cfg();
      if (op === "token_get") {
        await db()`update app.cxc_tokens set usos=usos+1, ultimo_uso_at=now() where id=${t.id}`;
        const d = await datosCliente(t.customer_id);
        if (!d) return out(NO, 404);
        const [p] = await db()`select tipo, fecha_pago, cuotas, primera_cuota, created_at from app.cxc_solicitudes where customer_id=${t.customer_id}::uuid and estado='por_aprobar' and tipo in ('fecha','plan') order by id desc limit 1`;
        return out({
          ok: true,
          ...d,
          pendiente: p ? {
            tipo: p.tipo,
            fecha_pago: p.fecha_pago,
            cuotas: p.cuotas,
            primera_cuota: p.primera_cuota,
            enviada: p.created_at
          } : null,
          limites: limites(c, d),
          plan: planCfg(c).plan_tramos_activo !== false ? condiciones(d, c, hoyEC()) : null,
          expira: t.expira_at
        });
      }
      const d = await datosCliente(t.customer_id);
      if (!d) return out(NO, 404);
      const L = limites(c, d);
      if (op === "token_plan" || op === "token_fecha") {
        if (limpio(b.nombre, 120).length < 2) return out({
          ok: false,
          error: "Indique su nombre."
        }, 400);
        if (!/^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(String(b.email || "").trim())) return out({
          ok: false,
          error: "Indique un correo electrónico válido."
        }, 400);
      }
      if (op === "token_plan_preview" || op === "token_plan") {
        const tramos = planCfg(c).plan_tramos_activo !== false;
        let tabla, n, f1, tasaSol;
        if (tramos) {
          // MD-78: reglas por tramos aplicadas SOLO en el servidor (la página solo muestra y valida).
          const R = calcularPlan(d, c, hoyEC(), {
            entrada_pct: b.entrada_pct,
            entrada_monto: b.entrada_monto,
            fecha_entrada: b.fecha_entrada,
            cuotas: b.cuotas,
            primera_cuota: b.primera_cuota
          });
          if (!R.ok) return out({
            ok: false,
            error: R.error,
            codigo: R.codigo || "plan_invalido",
            condiciones: R.condiciones,
            max_cuotas: R.max_cuotas ?? null
          }, R.codigo === "no_elegible" ? 409 : 400);
          const vacio = (x) => x == null || x === "";
          if (op === "token_plan" && ((vacio(b.entrada_pct) && vacio(b.entrada_monto)) || vacio(b.fecha_entrada) || vacio(b.cuotas) || vacio(b.primera_cuota))) return out({
            ok: false,
            codigo: "plan_incompleto",
            error: "Indique la entrada, la fecha de la entrada, el número de cuotas y la fecha de la primera cuota. Si no ve estos campos, actualice la página."
          }, 400);
          tabla = R.tabla;
          n = tabla.cuotas;
          f1 = tabla.primera_cuota;
          tasaSol = tabla.tasa_anual;
          if (op === "token_plan_preview") return out({
            ok: true,
            tabla,
            condiciones: R.condiciones,
            terminos: await terminosPlan(d, tabla, c)
          });
          const A = await validarAceptacion(b, d, tabla, c, req, ip);
          if (!A.ok) return out({ ok: false, codigo: A.codigo, error: A.error }, 400);
          tabla = { ...tabla, aceptacion: A.evidencia };
        } else {
          n = Number(b.cuotas), f1 = b.primera_cuota == null || b.primera_cuota === "" ? L.primera_min : b.primera_cuota; // sin fecha => la más próxima permitida
          if (!Number.isInteger(n) || n < L.cuotas_min || n > L.cuotas_max) return out({
            ok: false,
            error: `Número de cuotas entre ${L.cuotas_min} y ${L.cuotas_max}.`
          }, 400);
          if (!isoOk(f1) || f1 < L.primera_min || f1 > L.primera_max) return out({
            ok: false,
            error: `La primera cuota debe estar entre el ${fechaEs(L.primera_min)} y el ${fechaEs(L.primera_max)}.`
          }, 400);
          if (d.saldo <= 0) return out({
            ok: false,
            error: "No hay saldo pendiente."
          }, 400);
          tabla = amortizar(d.saldo, n, L.tasa_ref, f1);
          tasaSol = L.tasa_ref;
          if (op === "token_plan_preview") return out({
            ok: true,
            tabla,
            nota: L.nota_tasa
          });
        }
        if (!await rl("sub:" + t.id, 5, 86400)) return out({
          ok: false,
          error: "Ya recibimos varias solicitudes hoy. Le responderemos pronto."
        }, 429);
        const resumen = tabla.modelo === "tramos" ? `Solicita plan de pagos: entrada ${money(tabla.entrada_monto)} (${tabla.entrada_pct}%) el ${fechaEs(tabla.fecha_entrada)} + ${n} cuota${n > 1 ? "s" : ""} cada ${tabla.intervalo_dias} días desde el ${fechaEs(f1)}; interés ${money(tabla.total_interes)}; total ${money(tabla.total_a_pagar)} (saldo ${money(d.saldo)})` : `Solicita plan de pagos: ${n} cuotas de ${money(tabla.cuota)} desde el ${fechaEs(f1)} (saldo ${money(d.saldo)})`;
        let id = 0;
        let dryGuardada = null;
        try {
          await db().begin(async (tx)=>{
            id = await crearSolicitud(tx, {
              tipo: "plan",
              cliente: d.cliente,
              customer_id: t.customer_id,
              token_id: t.id,
              cuotas: n,
              tasa: tasaSol,
              monto: d.saldo,
              primera_cuota: f1,
              tabla,
              fecha_comp: tabla.modelo === "tramos" ? tabla.fecha_entrada : f1,
              monto_comp: tabla.modelo === "tramos" ? tabla.entrada_monto : tabla.cuota,
              nombre: tabla.modelo === "tramos" ? tabla.aceptacion.nombre : limpio(b.nombre, 120),
              email: limpio(b.email, 160),
              nota: limpio(b.nota, 1000),
              resumen,
              propuesta: null,
              ip_hash: ipH
            });
            if (b.dry === true) {
              const [guardada] = await tx`select estado, tabla from app.cxc_solicitudes where id=${id}`;
              dryGuardada = guardada || null;
              throw new Error(ROLLBACK);
            }
          });
        } catch (e) {
          if (String(e.message) !== ROLLBACK) throw e;
          return out({
            ok: true,
            dry: true,
            revertido: true,
            ...(dryGuardada ? { guardado_en_prueba: dryGuardada } : {}),
            tabla,
            resumen
          });
        }
        return out({
          ok: true,
          solicitud_id: id,
          estado: "por_aprobar",
          tabla,
          mensaje: "Recibimos su solicitud de plan de pagos. Cobranzas la revisará y le confirmará por correo."
        });
      }
      if (op === "token_fecha") {
        const f = b.fecha;
        if (!isoOk(f) || f < L.fecha_min || f > L.fecha_max) return out({
          ok: false,
          error: `La fecha debe estar entre el ${fechaEs(L.fecha_min)} y el ${fechaEs(L.fecha_max)}.`
        }, 400);
        if (!await rl("sub:" + t.id, 5, 86400)) return out({
          ok: false,
          error: "Ya recibimos varias solicitudes hoy. Le responderemos pronto."
        }, 429);
        const monto = planCfg(c).plan_tramos_activo !== false && !condiciones(d, c, hoyEC()).elegible ? d.saldo : d.vencido > 0 ? d.vencido : d.saldo;
        const resumen = `Indica fecha de pago: ${fechaEs(f)} por ${money(monto)}`;
        let id = 0;
        try {
          await db().begin(async (tx)=>{
            id = await crearSolicitud(tx, {
              tipo: "fecha",
              cliente: d.cliente,
              customer_id: t.customer_id,
              token_id: t.id,
              fecha_pago: f,
              monto,
              fecha_comp: f,
              monto_comp: monto,
              nombre: limpio(b.nombre, 120),
              email: limpio(b.email, 160),
              nota: limpio(b.nota, 1000),
              resumen,
              propuesta: null,
              ip_hash: ipH
            });
            if (b.dry === true) throw new Error(ROLLBACK);
          });
        } catch (e) {
          if (String(e.message) !== ROLLBACK) throw e;
          return out({
            ok: true,
            dry: true,
            revertido: true,
            resumen
          });
        }
        return out({
          ok: true,
          solicitud_id: id,
          estado: "por_aprobar",
          mensaje: "Recibimos su fecha de pago. Cobranzas la revisará y le confirmará por correo."
        });
      }
      return out(NO, 404);
    }
    // ================= ADMIN =================
    if (op.startsWith("adm_")) {
      const u = await admin(req, b);
      if (!u) return out({
        ok: false,
        auth: false,
        error: "No autorizado"
      }, 401);
      const c = await cfg();
      if (op === "adm_config_get") {
        const [be] = await db()`select * from app.cxc_buzon_estado where id=1`;
        const [n] = await db()`select count(*) filter (where estado='por_aprobar')::int pendientes from app.cxc_solicitudes`;
        const [ret] = await db()`select count(*)::int n from app.cxc_correos_salida where estado='retenido'`;
        return out({
          ok: true,
          config: c,
          buzon: be || null,
          pendientes: n.pendientes,
          correos_retenidos: ret.n
        });
      }
      if (op === "adm_config_set") {
        const ch = b.cambios || {};
        const BOOL = [
          "activo",
          "enlaces_listos",
          "acuse_activo",
          "whatsapp_activo",
          "buzon_activo",
          "actas_listas"
        ];
        const nv = {};
        for (const [k, v] of Object.entries(ch)){
          if (BOOL.includes(k)) {
            if (typeof v !== "boolean") return out({
              ok: false,
              error: `${k} debe ser true/false`
            }, 400);
            nv[k] = v;
          } else if (k === "pasos_habilitados") {
            if (!Array.isArray(v) || v.some((x)=>!Number.isInteger(x) || x < 1 || x > 10)) return out({
              ok: false,
              error: "pasos_habilitados: lista de enteros 1–10"
            }, 400);
            nv[k] = [
              ...new Set(v)
            ].sort((a, b)=>a - b);
          } else if (k === "umbral_sin_respuesta") {
            if (!Number.isInteger(v) || v < 1 || v > 50) return out({
              ok: false,
              error: "umbral_sin_respuesta: entero 1–50"
            }, 400);
            nv[k] = v;
          } else if (k === "plan_tasas_mensuales") {
            const ok = v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 && Object.entries(v).every(([m, x]) => /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(m) && typeof x === "number" && x > 0 && x < 30);
            if (!ok) return out({ ok: false, error: "plan_tasas_mensuales: objeto AAAA-MM con tasas mayores que 0 y menores que 30" }, 400);
            nv[k] = v;
          } else if (k === "plan_tramos_activo") {
            if (typeof v !== "boolean") return out({ ok: false, error: "plan_tramos_activo debe ser true/false" }, 400);
            nv[k] = v;
          } else return out({
            ok: false,
            error: `campo no editable: ${k}`
          }, 400);
        }
        if (!Object.keys(nv).length) return out({
          ok: false,
          error: "sin cambios"
        }, 400);
        const [r] = await db()`update app.settings set v = v || ${db().json(nv)}, updated_at=now(), updated_by=${"portal:" + u.u} where k='cxc_escalera' returning v`;
        return out({
          ok: true,
          config: {
            ...c,
            ...r.v
          }
        });
      }
      if (op === "adm_preview") {
        const r = await preview({
          cliente: b.cliente,
          customer_id: b.customer_id
        }, {
          paso: b.paso ? Number(b.paso) : undefined,
          variante: b.variante || undefined,
          canal: b.canal || "email",
          n: b.n_sin_respuesta ?? null,
          hoy: isoOk(b.hoy) ? b.hoy : undefined
        });
        return out(r);
      }
      if (op === "adm_pendientes") {
        const est = [
          "por_aprobar",
          "aprobada",
          "rechazada",
          "reemplazada",
          "anulada"
        ].includes(b.estado) ? b.estado : "por_aprobar";
        const lim = Math.min(Math.max(Number(b.limit) || 50, 1), 200);
        const rows = await db()`select s.*, r.texto respuesta_texto, r.asunto respuesta_asunto, r.de respuesta_de, r.at respuesta_at, r.msg_id respuesta_msg_id,
            coalesce((select json_agg(json_build_object('id',x.id,'tipo',x.tipo,'para',x.para,'asunto',x.asunto,'cuerpo',x.cuerpo,'estado',x.estado,'motivo',x.motivo,'created_at',x.created_at) order by x.id) from app.cxc_correos_salida x where x.solicitud_id=s.id),'[]') correos
          from app.cxc_solicitudes s left join app.cxc_respuestas r on r.id=s.respuesta_id where s.estado=${est} order by s.created_at desc limit ${lim}`;
        const p10 = await db()`select id, cliente, aprobado_por, aprobado_at, usado_at, nota from app.cxc_escalera_aprobaciones where aprobado_at > now() - interval '30 days' order by aprobado_at desc`;
        return out({
          ok: true,
          estado: est,
          solicitudes: rows,
          paso10: p10,
          acuse_activo: c.acuse_activo
        });
      }
      if (op === "adm_decidir") {
        const dec = b.decision;
        if (![
          "aprobar",
          "rechazar"
        ].includes(dec)) return out({
          ok: false,
          error: "decision: aprobar | rechazar"
        }, 400);
        const [s] = await db()`select * from app.cxc_solicitudes where id=${Number(b.id) || 0}`;
        if (!s) return out({
          ok: false,
          error: "solicitud no existe"
        }, 404);
        if (s.estado !== "por_aprobar") return out({
          ok: false,
          error: `ya está ${s.estado}`
        }, 409);
        const contra = limpio(b.contraoferta, 2000);
        if (dec === "rechazar" && contra.length < 10) return out({
          ok: false,
          error: "Para No aprobar escriba la contraoferta (mín. 10 caracteres)."
        }, 400);
        let s2 = {
          ...s
        };
        if (dec === "aprobar" && s.tipo === "plan" && s.tabla?.modelo === "tramos" && !(s.tabla?.aceptacion?.acepto_terminos === true && s.tabla?.aceptacion?.acepto_intereses === true)) return out({ ok: false, error: "Este plan no tiene la aceptación de los términos y de los intereses." }, 400);
        if (dec === "aprobar" && s.tipo === "plan" && s.tabla?.modelo === "tramos" && (b.cuotas || b.tasa != null || b.primera_cuota)) return out({
          ok: false,
          error: "Este plan se calculó con las reglas por tramos (entrada, cuotas cada 15 días e interés). Para cambiar condiciones use No aprobar con contraoferta."
        }, 400);
        if (dec === "aprobar" && s.tipo === "plan" && (b.cuotas || b.tasa != null || b.primera_cuota)) {
          const n = b.cuotas ? Number(b.cuotas) : s.cuotas, ta = b.tasa != null ? Number(b.tasa) : Number(s.tasa || 0), f1 = isoOk(b.primera_cuota) ? b.primera_cuota : String(s.primera_cuota instanceof Date ? s.primera_cuota.toISOString() : s.primera_cuota).slice(0, 10);
          if (!Number.isInteger(n) || n < 1 || n > 60 || !(ta >= 0 && ta < 30)) return out({
            ok: false,
            error: "cuotas 1–60 y tasa 0–30 % anual"
          }, 400);
          s2 = {
            ...s,
            cuotas: n,
            tasa: ta,
            primera_cuota: f1,
            tabla: amortizar(Number(s.monto), n, ta, f1)
          };
        }
        if (dec === "aprobar" && s.tipo === "respuesta" && b.texto) s2.propuesta = limpio(b.texto, 4000).replace(/ {2,}/g, " ");
        const para = await paraDe(s);
        let correoId = 0;
        try {
          await db().begin(async (tx)=>{
            if (dec === "aprobar") {
              await tx`update app.cxc_solicitudes set estado='aprobada', decidido_por=${u.u}, decidido_at=now(), cuotas=${s2.cuotas}, tasa=${s2.tasa}, primera_cuota=${s2.primera_cuota}, tabla=${s2.tabla ? tx.json(s2.tabla) : null}, propuesta=${s2.propuesta} where id=${s.id}`;
              if (s.compromiso_id) {
                // compromiso vigente SIN teléfono: pausa la escalera y el flujo antiguo; el recordatorio WhatsApp del día (cobranza.py) exige teléfono => no sale nada
                const f = s.tipo === "plan" ? s2.tabla?.modelo === "tramos" ? s2.tabla.fecha_entrada : s2.primera_cuota : s.fecha_pago, m = s.tipo === "plan" ? s2.tabla?.modelo === "tramos" ? s2.tabla.entrada_monto : s2.tabla?.cuota : s.monto;
                await tx`update app.cxc_compromisos set estado='pendiente', fecha=${f}, monto=${m}, updated_at=now() where id=${s.compromiso_id} and estado='por_aprobar'`;
              }
              correoId = await correoSalida(tx, c, {
                solicitud_id: s.id,
                cliente: s.cliente,
                tipo: "aprobacion",
                para,
                asunto: s.tipo === "respuesta" ? "Re: " + (await tx`select asunto from app.cxc_respuestas where id=${s.respuesta_id}`)[0]?.asunto : `Minecore S.A.S. — confirmación de ${s.tipo === "plan" ? "plan de pagos" : "fecha de pago"}`,
                cuerpo: textoAprobacion(s2),
                reply_msg_id: s.tipo === "respuesta" ? (await tx`select msg_id from app.cxc_respuestas where id=${s.respuesta_id}`)[0]?.msg_id?.replace(/^gmail:/, "") : null
              });
            } else {
              await tx`update app.cxc_solicitudes set estado='rechazada', contraoferta=${contra}, decidido_por=${u.u}, decidido_at=now() where id=${s.id}`;
              if (s.compromiso_id) await tx`update app.cxc_compromisos set estado='anulado', updated_at=now() where id=${s.compromiso_id} and estado='por_aprobar'`;
              correoId = await correoSalida(tx, c, {
                solicitud_id: s.id,
                cliente: s.cliente,
                tipo: "rechazo",
                para,
                asunto: "Minecore S.A.S. — respuesta a su propuesta de pago",
                cuerpo: textoRechazo(s, contra),
                reply_msg_id: null
              });
            }
            if (s.aviso_id) await tx`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${u.u} where id=${s.aviso_id} and estado='abierto'`;
            if (b.dry === true) throw new Error(ROLLBACK);
          });
        } catch (e) {
          if (String(e.message) !== ROLLBACK) throw e;
          return out({
            ok: true,
            dry: true,
            revertido: true,
            decision: dec,
            correo: {
              para,
              cuerpo: dec === "aprobar" ? textoAprobacion(s2) : textoRechazo(s, contra),
              estado: c.acuse_activo ? "se enviaría" : "retenido (acuse_activo=false)"
            }
          });
        }
        const env = c.acuse_activo ? await despachar(c, correoId) : {
          ok: false,
          motivo: "acuse_activo=false: correo retenido, no se envió"
        };
        return out({
          ok: true,
          id: s.id,
          estado: dec === "aprobar" ? "aprobada" : "rechazada",
          correo_id: correoId,
          correo_enviado: !!env.ok,
          motivo: env.motivo || null
        });
      }
      if (op === "adm_paso10") {
        const acc = b.accion || "listar";
        if (acc === "listar") return out({
          ok: true,
          aprobaciones: await db()`select * from app.cxc_escalera_aprobaciones order by aprobado_at desc limit 100`
        });
        if (acc === "aprobar") {
          const cl = limpio(b.cliente, 200);
          if (!cl) return out({
            ok: false,
            error: "cliente requerido"
          }, 400);
          const [cu] = await db()`select id, trim(name) name from app.customers where lower(trim(name))=lower(${cl}) order by is_active desc nulls last limit 1`;
          if (!cu) return out({
            ok: false,
            error: "cliente no existe"
          }, 404);
          let id = 0;
          try {
            await db().begin(async (tx)=>{
              [{ id }] = await tx`insert into app.cxc_escalera_aprobaciones(cliente,customer_id,paso,aprobado_por,nota) values (${cu.name},${cu.id},10,${u.u},${limpio(b.nota, 500) || null}) returning id`;
              if (b.dry === true) throw new Error(ROLLBACK);
            });
          } catch (e) {
            if (String(e.message) !== ROLLBACK) throw e;
            return out({
              ok: true,
              dry: true,
              revertido: true
            });
          }
          return out({
            ok: true,
            id,
            vigente_hasta: addDays(hoyEC(), 7),
            nota: "El envío del paso 10 sigue siendo manual (escalera.enviar_paso10) y exige activo=true y 10 en pasos_habilitados."
          });
        }
        if (acc === "revocar") {
          await db()`delete from app.cxc_escalera_aprobaciones where id=${Number(b.id) || 0} and usado_at is null`;
          return out({
            ok: true
          });
        }
        return out({
          ok: false,
          error: "accion: listar | aprobar | revocar"
        }, 400);
      }
      if (op === "adm_token_crear") {
        const [cu] = await db()`select id, trim(name) name from app.customers where ${b.customer_id ? db()`id=${b.customer_id}::uuid` : db()`lower(trim(name))=lower(${limpio(b.cliente, 200)})`} order by is_active desc nulls last limit 1`;
        if (!cu) return out({
          ok: false,
          error: "cliente no existe"
        }, 404);
        const dias = Math.min(Math.max(Number(b.dias) || Number(c.token_dias), 1), 90);
        const tok = b64u(crypto.getRandomValues(new Uint8Array(32)));
        const [r] = await db()`insert into app.cxc_tokens(token_hash,customer_id,cliente,origen,creado_por,expira_at) values (${await sha256hex(tok)},${cu.id},${cu.name},'admin',${u.u},now() + make_interval(days => ${dias})) returning id, expira_at`;
        return out({
          ok: true,
          id: r.id,
          expira: r.expira_at,
          url_fecha: `${c.base_url_enlaces}/cobranza/${tok}?accion=fecha`,
          url_plan: `${c.base_url_enlaces}/cobranza/${tok}?accion=plan`,
          token: tok
        });
      }
      if (op === "adm_token_revocar") {
        await db()`update app.cxc_tokens set revocado_at=now() where id=${Number(b.id) || 0}`;
        return out({
          ok: true
        });
      }
      return out({
        ok: false,
        error: "op admin no válida"
      }, 400);
    }
    return out({
      ok: false,
      error: "op no válida"
    }, 400);
  } catch (e) {
    console.error("cobranza-api", op, String(e?.message || e).slice(0, 300));
    return out({
      ok: false,
      error: op.startsWith("token_") ? "No se pudo procesar. Intente de nuevo." : String(e?.message || e).slice(0, 200)
    }, 500);
  }
});
