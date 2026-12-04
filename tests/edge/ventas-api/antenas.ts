import { dryGuard } from "./dryguard.ts";
// antenas.ts — r494: Antenas Starlink dentro de Alquiler (flujo MANUAL; listo para API Starlink futura).
// Portal (x-sheets-secret vía portal-api, que valida sesión y empresa): ant_data, ant_sol_crear, ant_sol_visto.
// Secre (x-bots-token, bot_id MINECORE SECRE): ag_ant_sol_list, ag_ant_sol_get (revelar), ag_ant_sol_estado, ag_ant_estado.
// La clave WiFi se guarda cifrada (pgp_sym_encrypt, ANTENAS_WIFI_KEY solo en el servidor), solo Secre la ve y se borra al cerrar.
export const SECRE_BOT = "3823e65f-b1cf-4561-ab73-8f0c00a5f0da";
const PORTAL = "https://portal.minecore.ec/";
const N = (s)=>String(s || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const KEY = ()=>{
  const k = Deno.env.get("ANTENAS_WIFI_KEY") || "";
  if (k.length < 32) throw new Error("ANTENAS_WIFI_KEY no configurada");
  return k;
};
const ESTADOS = [
  "pendiente",
  "en proceso",
  "hecha",
  "rechazada"
];
// misma regla que consig.ts (mia): nombre igual; Kluane Ecuador/no Ecuador
const mia = (c, emp)=>N(c) === N(emp) || N(emp).includes("KLUANE") && N(c).includes("KLUANE") && N(c).includes("ECUADOR") === N(emp).includes("ECUADOR");
const cols = (sql, admin)=>admin ? sql`a.id, a.kit, a.serial, a.cuenta_id, sc.email cuenta_email, a.service_line, a.nickname, a.router_id, a.plan, a.cliente, a.cliente_propuesto, a.customer_id, a.proyecto, a.contrato, a.estado, a.en_linea, a.last_seen, a.uso, a.alertas, a.estado_fuente, a.estado_at, a.prueba` : sql`a.id, a.kit, a.serial, a.nickname, a.cliente, a.proyecto, a.contrato, a.estado, a.en_linea, a.last_seen, a.uso, a.alertas, a.estado_at, a.prueba`;
const solCols = (sql, admin)=>admin ? sql`s.id, s.antena_id, s.tipo, s.estado, s.detalle, s.solicitado_por, s.empresa, coalesce(s.respuesta_admin, s.respuesta) respuesta, coalesce(s.resumen_admin, s.resumen) resumen, s.respuesta respuesta_cliente, s.atendido_por, s.created_at, s.updated_at, s.cerrado_at, s.visto_cliente_at, (s.wifi_ssid_enc is not null) trae_clave` : sql`s.id, s.antena_id, s.tipo, s.estado, s.detalle, s.solicitado_por, s.empresa, s.respuesta, s.resumen, s.atendido_por, s.created_at, s.updated_at, s.cerrado_at, s.visto_cliente_at, (s.wifi_ssid_enc is not null) trae_clave`;
// r498 regla EFCH: al cliente nunca plan, límite de datos ni lo que paga Minecore. Se limpia al guardar (Secre) y al leer (no-admin).
const PRIV = /\bplan(es)?\b|residential|\broam\b|priority|unlimited|\blite\b|ilimitad|l[ií]mite(s)? de datos|sin l[ií]mite|\$\s?\d|\bUSD\b|d[oó]lares|\bcost|\bpag(a|amos|o)\b|tarifa|precio|mensualidad|suscripci[oó]n/i;
const limpiaFrase = (f)=>{
  f = f.replace(/\s*\(([^()]*)\)/g, (m, inn)=>{
    if (!PRIV.test(inn)) return m;
    const k = inn.split(/,\s+/).filter((c)=>!PRIV.test(c));
    return k.length ? " (" + k.join(", ") + ")" : "";
  });
  if (!PRIV.test(f)) return f;
  const k = f.split(/,\s+|\s+así que\s+|\s+y\s+(?=con\b|sin\b|el plan|plan\b)/i).filter((c)=>c.trim() && !PRIV.test(c));
  return k.join(", ");
};
export const limpiaCliente = (t)=>{
  if (t == null || typeof t !== "string") return t;
  if (!PRIV.test(t)) return t;
  const out = (t.match(/[^.!?\n]+[.!?]*\s*|\n/g) || []).map((x)=>{
    if (x === "\n") return x;
    const end = (x.match(/[.!?]*\s*$/) || [
      ""
    ])[0];
    const c = limpiaFrase(x.slice(0, x.length - end.length)).trim();
    return c ? c.replace(/[,;:]$/, "") + end.trim() + " " : "";
  }).join("").replace(/[ \t]+\n/g, "\n").trim();
  return out || null;
};
const limpiaObj = (o)=>{
  if (!o || typeof o !== "object") return o;
  const r = {};
  for (const [k, v] of Object.entries(o)){
    if (/plan|costo|precio|limite/i.test(k)) continue;
    r[k] = typeof v === "string" ? limpiaCliente(v) : v;
  }
  return r;
};
async function ficha(sql, id) {
  const [x] = await sql`select s.id, s.tipo, s.estado, s.detalle, s.solicitado_por, s.empresa, s.inbox_id, s.prueba, a.id antena_id, a.kit, a.serial, a.cuenta_id, sc.email cuenta_email, a.service_line, a.nickname, a.router_id, a.cliente, a.cliente_propuesto, a.proyecto
    from app.antena_solicitudes s join app.antenas a on a.id=s.antena_id left join app.starlink_cuentas sc on sc.id=a.cuenta_id where s.id=${Number(id)}`;
  return x;
}
export async function antenas(op, b, sql, actor) {
  if (!/^ant_/.test(op)) return null;
  const admin = !!b.admin, empresa = String(b.empresa || "").trim();
  if (!admin && !empresa) throw new Error("Tu cuenta aún no está vinculada a una empresa.");
  const visibles = async ()=>{
    const L = await sql`select ${cols(sql, admin)} from app.antenas a left join app.starlink_cuentas sc on sc.id=a.cuenta_id where a.activo and (${admin} or not a.prueba or ${!!b.incluir_prueba}) order by a.cliente nulls last, a.proyecto, a.nickname`;
    return admin ? L : L.filter((a)=>a.cliente && mia(a.cliente, empresa)).map((a)=>({
        ...a,
        uso: limpiaCliente(a.uso),
        alertas: limpiaCliente(a.alertas),
        estado: limpiaCliente(a.estado)
      }));
  };
  if (op === "ant_data") {
    const L = await visibles();
    const ids = L.map((a)=>a.id);
    const S = ids.length ? await sql`select ${solCols(sql, admin)} from app.antena_solicitudes s where s.antena_id = any(${ids}::bigint[]) order by s.id desc limit 300` : [];
    return {
      admin,
      empresa,
      antenas: L,
      solicitudes: admin ? S : S.map((s)=>({
          ...s,
          respuesta: limpiaCliente(s.respuesta),
          resumen: limpiaObj(s.resumen)
        })),
      cuentas: admin ? await sql`select id, email, alias from app.starlink_cuentas order by id` : undefined
    };
  }
  if (op === "ant_sol_crear") {
    const L = await visibles();
    const a = L.find((x)=>Number(x.id) === Number(b.antena_id));
    if (!a) throw new Error("Antena no encontrada o no es de tu empresa");
    const tipo = b.tipo === "clave_wifi" ? "clave_wifi" : b.tipo === "revision" ? "revision" : "";
    if (!tipo) throw new Error("tipo inválido");
    const det = String(b.detalle || "").trim().slice(0, 1000);
    let ssid = null, pass = null;
    if (tipo === "clave_wifi") {
      ssid = String(b.ssid || "").trim();
      pass = String(b.password || "");
      if (!ssid && !pass) throw new Error("Escribe el nuevo nombre de red o la nueva clave");
      if (ssid.length > 32) throw new Error("El nombre de red admite máximo 32 caracteres");
      if (pass && (pass.length < 8 || pass.length > 63)) throw new Error("La clave WiFi debe tener entre 8 y 63 caracteres");
    } else if (!det) throw new Error("Cuéntanos qué revisar");
    const [ab] = await sql`select 1 from app.antena_solicitudes where antena_id=${a.id} and tipo=${tipo} and estado in ('pendiente','en proceso') limit 1`;
    if (ab) throw new Error("Ya hay una solicitud abierta de este tipo para esta antena");
    const k = KEY();
    const [s] = await sql`insert into app.antena_solicitudes(antena_id, tipo, detalle, wifi_ssid_enc, wifi_pass_enc, solicitado_por, empresa, prueba)
      values (${a.id}, ${tipo}, ${det || null}, ${ssid ? sql`pgp_sym_encrypt(${ssid}, ${k})` : null}, ${pass ? sql`pgp_sym_encrypt(${pass}, ${k})` : null}, ${actor || "portal"}, ${admin ? "MINECORE" : empresa}, ${!!a.prueba || !!b.prueba}) returning id`;
    const f = await ficha(sql, s.id);
    const msg = [
      `📡 Solicitud de antena #${s.id} · ${tipo === "clave_wifi" ? "CAMBIO DE CLAVE WIFI" : "REVISIÓN"}${f.prueba ? " · PRUEBA (no hacer nada)" : ""}`,
      `Cuenta: ${f.cuenta_id || "?"} (${f.cuenta_email || "?"})`,
      `Nickname: ${f.nickname || "—"}`,
      `Service line: ${f.service_line || "—"}`,
      `KIT: ${f.kit || "—"} · Serie: ${f.serial || "—"} · Router: ${f.router_id || "—"}`,
      `Cliente: ${f.cliente || f.cliente_propuesto || "—"} · Proyecto: ${f.proyecto || "—"}`,
      `Pidió: ${f.solicitado_por} (${f.empresa})`,
      tipo === "clave_wifi" ? `Trae ${ssid ? "nombre de red" : ""}${ssid && pass ? " y " : ""}${pass ? "clave" : ""} nuevos (cifrados). Léelos con ag_ant_sol_get id=${s.id} revelar=true.` : `Qué revisar: ${det}`,
      det && tipo === "clave_wifi" ? `Nota: ${det}` : "",
      tipo === "clave_wifi" && !f.prueba ? `REGLA PERMANENTE (EFCH 2026-10-28): aplica este cambio automáticamente en la app de Starlink, sin pedir OK a EFCH, y ciérralo con ag_ant_sol_estado estado=hecha` : "",
      `Abrir: ${PORTAL}#ant-sol-${s.id}`,
      `Cerrar: ag_ant_sol_estado id=${s.id} estado=hecha|rechazada respuesta=… resumen={online,router,bajada_mbps,subida_mbps,latencia_ms,obstruccion_pct}`
    ].filter(Boolean).join("\n");
    const [m] = await sql`insert into app.bot_inbox(bot_id, from_user, message) values (${SECRE_BOT}::uuid, ${"portal · " + (actor || "")}, ${msg}) returning id`;
    await sql`update app.antena_solicitudes set inbox_id=${m.id} where id=${s.id}`;
    if (!f.prueba) await sql`insert into app.avisos(tipo,ref,texto,destino,para) values ('antena_sol', ${"ant-sol-" + s.id}, ${`Antena · ${tipo === "clave_wifi" ? "cambio de clave WiFi" : "revisión"} pedida por ${actor} (${f.empresa}) · ${f.nickname || f.kit}. Enviada a Secre.`}, ${"ant:" + s.id}, 'admin') on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto`.catch(()=>null);
    return {
      id: s.id,
      estado: "pendiente",
      inbox_id: m.id
    };
  }
  if (op === "ant_sol_visto") {
    const L = await visibles();
    const ids = L.map((a)=>a.id);
    const r = await sql`update app.antena_solicitudes set visto_cliente_at=now() where antena_id = any(${ids}::bigint[]) and estado in ('hecha','rechazada') and visto_cliente_at is null returning id`;
    return {
      vistos: r.length
    };
  }
  throw new Error("op de antenas desconocida");
}
// --- Secre (buzón de bots) ---
export async function antenasBot(b, sql, bot) {
  const op = String(b.op || "");
  if (!/^ag_ant_/.test(op)) return null;
  if (bot !== SECRE_BOT) throw new Error("Solo MINECORE SECRE atiende solicitudes de antenas");
  const DRY = dryGuard(b); // r545
  const audit = (res)=>DRY ? null : sql`insert into app.agent_audit(agent,op,doc,request,result,ok) values (${"BOT:SECRE"},${op},${b.id ? String(b.id) : null},${sql.json({
      ...b,
      password: undefined,
      ssid: undefined
    })},${sql.json(res ?? null)},true)`;
  if (op === "ag_ant_sol_list") {
    const st = ESTADOS.includes(b.estado) ? b.estado : b.estado === "todos" ? "todos" : "abiertas";
    const L = await sql`select s.id, s.tipo, s.estado, s.detalle, s.solicitado_por, s.empresa, s.created_at, s.prueba, a.kit, a.serial, a.cuenta_id, a.nickname, a.service_line, a.cliente, a.proyecto
      from app.antena_solicitudes s join app.antenas a on a.id=s.antena_id
      where (${st}='todos' or (${st}='abiertas' and s.estado in ('pendiente','en proceso')) or s.estado=${st}) order by s.id limit 100`;
    await audit({
      n: L.length
    });
    return {
      solicitudes: L
    };
  }
  if (op === "ag_ant_sol_get") {
    const f = await ficha(sql, b.id);
    if (!f) throw new Error("Solicitud no existe");
    let wifi;
    if (b.revelar === true && f.tipo === "clave_wifi") {
      const k = KEY();
      const [w] = await sql`select pgp_sym_decrypt(wifi_ssid_enc, ${k}) ssid, pgp_sym_decrypt(wifi_pass_enc, ${k}) password from app.antena_solicitudes where id=${f.id}`;
      wifi = {
        ssid: w?.ssid || null,
        password: w?.password || null,
        nota: "Úsala solo en la app Starlink; no la copies en chats ni correos. Se borra al cerrar la solicitud."
      };
    }
    await audit({
      id: f.id,
      revelo: !!wifi
    }); // nunca se audita la clave
    return {
      solicitud: f,
      wifi
    };
  }
  if (op === "ag_ant_sol_estado") {
    const est = String(b.estado || "");
    if (![
      "en proceso",
      "hecha",
      "rechazada"
    ].includes(est)) throw new Error("estado: en proceso | hecha | rechazada");
    const resp = String(b.respuesta || "").trim().slice(0, 2000);
    if (est !== "en proceso" && !resp) throw new Error("respuesta requerida para cerrar");
    const R = b.resumen && typeof b.resumen === "object" ? b.resumen : null;
    const res = R ? {
      online: R.online ?? null,
      router: R.router ?? null,
      bajada_mbps: R.bajada_mbps ?? null,
      subida_mbps: R.subida_mbps ?? null,
      latencia_ms: R.latencia_ms ?? null,
      obstruccion_pct: R.obstruccion_pct ?? null,
      alertas: R.alertas ?? null,
      uso: R.uso ?? null
    } : null;
    const cierra = est !== "en proceso";
    const [s] = await sql`update app.antena_solicitudes set estado=${est}, respuesta=coalesce(${resp ? limpiaCliente(resp) : null}, respuesta), respuesta_admin=coalesce(${resp || null}, respuesta_admin), resumen=coalesce(${res ? sql.json(limpiaObj(res)) : null}, resumen), resumen_admin=coalesce(${res ? sql.json(res) : null}, resumen_admin),
        atendido_por='SECRE', updated_at=now(), cerrado_at=${cierra ? sql`now()` : null},
        wifi_ssid_enc=${cierra ? null : sql`wifi_ssid_enc`}, wifi_pass_enc=${cierra ? null : sql`wifi_pass_enc`}
      where id=${Number(b.id)} and estado in ('pendiente','en proceso') returning id, antena_id, estado, inbox_id, prueba, tipo, empresa, solicitado_por`;
    if (!s) throw new Error("Solicitud no existe o ya está cerrada");
    if (res) await sql`update app.antenas set en_linea=coalesce(${res.online}::boolean, en_linea), estado=coalesce(${res.online === true ? "En línea" : res.online === false ? "Sin conexión" : null}, estado),
        alertas=coalesce(${res.alertas}, alertas), uso=coalesce(${res.uso}, uso), estado_fuente='Secre (starlink.com) manual', estado_at=now(), updated_at=now() where id=${s.antena_id}`;
    if (s.inbox_id) await sql`update app.bot_inbox set status='respondido', reply=${est + (resp ? ": " + resp : "")}, replied_at=now() where id=${s.inbox_id}`;
    if (cierra && !s.prueba) {
      const [a] = await sql`select nickname, kit from app.antenas where id=${s.antena_id}`;
      await sql`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por='SECRE' where tipo='antena_sol' and ref=${"ant-sol-" + s.id} and estado='abierto'`.catch(()=>null);
      await sql`insert into app.avisos(tipo,ref,texto,destino,para) values ('antena_sol_cerrada', ${"ant-sol-" + s.id}, ${`Antena ${a?.nickname || a?.kit} · ${s.tipo === "clave_wifi" ? "cambio de clave WiFi" : "revisión"} ${est.toUpperCase()} (pidió ${s.solicitado_por}, ${s.empresa}): ${resp}`}, ${"ant:" + s.id}, 'admin') on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto`.catch(()=>null);
    }
    await audit({
      id: s.id,
      estado: est
    });
    return {
      id: s.id,
      estado: est
    };
  }
  if (op === "ag_ant_estado") {
    const kit = String(b.kit || "").trim();
    if (!kit) throw new Error("kit requerido");
    const [a] = await sql`update app.antenas set estado=coalesce(${b.estado ?? null}, estado), en_linea=coalesce(${typeof b.online === "boolean" ? b.online : null}::boolean, en_linea),
        alertas=${b.alertas === undefined ? sql`alertas` : String(b.alertas || "") || null}, uso=coalesce(${b.uso ?? null}, uso), last_seen=coalesce(${b.last_seen ?? null}::timestamptz, last_seen),
        estado_fuente='Secre (starlink.com) manual', estado_at=now(), updated_at=now() where kit=${kit} returning id, kit, estado`;
    if (!a) throw new Error("KIT no está en el módulo");
    await audit(a);
    return a;
  }
  if (op === "ag_ant_list") return {
    antenas: await sql`select a.id, a.kit, a.serial, a.cuenta_id, a.service_line, a.nickname, a.cliente, a.cliente_propuesto, a.proyecto, a.estado, a.alertas, a.uso, a.estado_at from app.antenas a where a.activo and not a.prueba order by a.cuenta_id, a.nickname`
  };
  throw new Error("op de antenas desconocida");
}
