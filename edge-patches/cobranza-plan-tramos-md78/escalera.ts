// MD-55 — vista previa de la escalera portada desde escalera.py (box). SOLO LECTURA: no envía, no escribe.
import { db, cfg, ventas, hoyEC, addDays, fechaEs, money } from "./comun.ts";
const sumarHabiles = (iso, n)=>{
  let d = iso;
  while(n > 0){
    d = addDays(d, 1);
    const w = new Date(d + "T12:00:00Z").getUTCDay();
    if (w !== 0 && w !== 6) n--;
  }
  return d;
};
const isoW = (iso)=>{
  const w = new Date(iso + "T12:00:00Z").getUTCDay();
  return w === 0 ? 7 : w;
};
const diff = (a, b)=>Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / 864e5);
function contacto(c) {
  const pref = {
    cobranzas: 0,
    pagos: 1,
    contador: 2,
    gerente: 3
  };
  const ds = (c.destinatarios || []).filter((d)=>d.nombre && !d.nombre.includes("@") && !d.nombre.toLowerCase().startsWith("facturaci"));
  ds.sort((a, b)=>(pref[(a.rol || "").toLowerCase()] ?? 9) - (pref[(b.rol || "").toLowerCase()] ?? 9));
  return ds.length ? ds[0].nombre.trim().toLowerCase().replace(/(^|\s)\S/g, (x)=>x.toUpperCase()) : "";
}
const facturasTxt = (l)=>{
  const n = [
    ...new Set(l.map((f)=>f.factura || f.ov))
  ]; /* MD-60: facturas distintas */ 
  return n.length <= 6 ? n.join(", ") : `${n.length} en total, detalladas en el estado de cuenta adjunto`;
};
export function pasoPara(c, P) {
  const ven = c.facturas.filter((f)=>f.mora > 0);
  if (ven.length) {
    const mx = Math.max(...ven.map((f)=>f.mora));
    for (const p of Object.keys(P).map(Number).sort((a, b)=>a - b)){
      const r = P[p];
      if (r.dias_desde > 0 && mx >= r.dias_desde && (r.dias_hasta == null || mx <= r.dias_hasta)) return [
        p,
        mx
      ];
    }
    return [
      null,
      mx
    ];
  }
  const pv = c.facturas.filter((f)=>f.saldo > 0 && P[1].dias_desde <= f.mora && f.mora <= P[1].dias_hasta);
  return pv.length ? [
    1,
    0
  ] : [
    null,
    0
  ];
}
/** Port de recordatorios_cxc.aplicar_planes (MD-60, REGLA PERMANENTE): facturas con plan => UNA FILA POR CUOTA PENDIENTE (saldo/mora/total de la cuota). */ export function aplicarPlanes(c, k) {
  if (!k) return c;
  const planes = Object.fromEntries((k.facturas || []).filter((f)=>f.cuotas_todas).map((f)=>[
      f.factura,
      f
    ]));
  if (!Object.keys(planes).length) return c;
  const nf = [];
  for (const f of c.facturas){
    const pf = planes[f.factura];
    const pend = (pf ? pf.cuotas_todas : []).filter((q)=>q.estado !== "pagada" && (q.pendiente || 0) > 0.005);
    if (!pend.length) {
      nf.push(f);
      continue;
    }
    for (const q of pend)nf.push({
      ...f,
      saldo: q.pendiente,
      mora: q.dias,
      total: q.monto,
      pagado: q.abonado || 0,
      vence: q.vence,
      cuota: `${q.i || q.seq}/${q.n || pf.cuotas_todas.length}`,
      factura_saldo_total: f.saldo
    });
  }
  const ven = Math.round(nf.filter((f)=>f.mora > 0).reduce((s, f)=>s + Number(f.saldo), 0) * 100) / 100;
  const out = {
    ...c,
    facturas: nf
  };
  if (Math.abs(ven - Math.round((k.vencido || 0) * 100) / 100) > 0.02) out._error = `vencido con planes ${ven} no cuadra con el servidor ${k.vencido}`;
  return out;
}
export async function carteraCliente(sel) {
  const r = await ventas({
    op: "cxc_config"
  });
  const L = r.clientes || [];
  const c = L.find((x)=>sel.customer_id && x.customer_id === sel.customer_id || sel.cliente && String(x.cliente).trim().toLowerCase() === String(sel.cliente).trim().toLowerCase()) || null;
  if (!c || !c.customer_id) return c;
  const k = ((await ventas({
    op: "cxc_cartera",
    customer_id: c.customer_id
  })).clientes || [])[0];
  return aplicarPlanes(c, k);
}
export async function preview(sel, o = {}) {
  const c0 = await cfg();
  const hoy = o.hoy || hoyEC();
  const canal = o.canal || "email";
  const c = await carteraCliente(sel);
  if (!c) return {
    ok: false,
    error: "cliente no está en Cobranzas"
  };
  const P = Object.fromEntries((await db()`select * from app.cxc_escalera_pasos`).map((r)=>[
      r.paso,
      r
    ]));
  const [pm] = pasoPara(c, P);
  const paso = o.paso ? Number(o.paso) : pm;
  if (!paso || !P[paso]) return {
    ok: false,
    error: "al corriente: ningún paso corresponde"
  };
  const cl = String(c.cliente).trim();
  const avisos = [];
  const ven = c.facturas.filter((f)=>f.mora > 0);
  const mx = ven.length ? Math.max(...ven.map((f)=>f.mora)) : 0;
  const base = ven.length ? ven : c.facturas.filter((f)=>f.saldo > 0 && P[1].dias_desde <= f.mora && f.mora <= P[1].dias_hasta);
  const total = base.reduce((s, f)=>s + Number(f.saldo), 0);
  const desde = mx ? addDays(hoy, -mx) : hoy;
  const [sr] = await db()`select * from app.cxc_envios_sin_respuesta(${cl}, ${desde}::date)`;
  const nSin = o.n != null && o.n !== "" ? Number(o.n) : Number(sr.n || 0);
  const primer = sr.primer ? String(sr.primer instanceof Date ? sr.primer.toISOString() : sr.primer).slice(0, 10) : o.n != null ? hoy : null;
  const [pv] = await db()`select count(*)::int n from app.cxc_envios where lower(trim(cliente))=lower(${cl}) and paso is not null and not dry and canal='email' and resultado like 'ok%'`;
  const umbral = Number(c0.umbral_sin_respuesta);
  const variante = o.variante || (P[paso].permite_c && nSin >= umbral ? "C" : pv.n % 2 === 0 ? "A" : "B");
  const [t] = await db()`select * from app.cxc_escalera_plantillas where paso=${paso} and variante=${variante} and canal=${canal} and activo`;
  if (!t) return {
    ok: false,
    error: `sin plantilla paso ${paso} variante ${variante} ${canal}`
  };
  let asunto = t.asunto || "", cuerpo = t.cuerpo;
  const minMora = base.length ? Math.min(...base.map((f)=>f.mora)) : 0;
  const ctx = {
    cliente: cl,
    total: money(total),
    dias_atraso: String(mx),
    facturas: facturasTxt(base),
    fecha_vencimiento: fechaEs(addDays(hoy, mx ? -mx : -minMora)),
    ENVIOS_SIN_RESPUESTA: String(nSin),
    FECHA_PRIMER_ENVIO: primer ? fechaEs(primer) : "—",
    link_portal: `${c0.base_url_enlaces}/cobranza/<TOKEN-ETAPA2>`,
    link_acta: `${c0.base_url_enlaces}/acta/<TOKEN-ETAPA3>`
  };
  const nombre = contacto(c);
  if (nombre) ctx.contacto = nombre;
  else {
    cuerpo = cuerpo.replace(/^Atención: \{contacto\}\n/m, "").replace(/Atención: \{contacto\}\.? ?/g, "");
  }
  if (!c0.actas_listas && canal === "email") cuerpo = cuerpo.replace(/^Acta de pago: \{link_acta\}\n?/m, "");
  const [b] = c.customer_id ? await db()`select bloqueado from app.customers where id=${c.customer_id}::uuid` : [
    null
  ];
  ctx.frase_bloqueo = b?.bloqueado ? "El crédito permanece bloqueado." : "";
  if (paso === 9) {
    const [e] = c.customer_id ? await db()`select * from app.cxc_escalera_estado where customer_id=${c.customer_id}::uuid` : [
      null
    ];
    let fl;
    const p9 = e?.paso9_primer_envio ? String(e.paso9_primer_envio instanceof Date ? e.paso9_primer_envio.toISOString() : e.paso9_primer_envio).slice(0, 10) : null;
    if (e?.paso9_fecha_limite && p9 && diff(hoy, p9) <= 60) fl = String(e.paso9_fecha_limite instanceof Date ? e.paso9_fecha_limite.toISOString() : e.paso9_fecha_limite).slice(0, 10);
    else {
      fl = sumarHabiles(hoy, Number(c0.dias_habiles_fecha_limite || 5));
      avisos.push(`fecha_limite proyectada (${fl}); se fija en el primer envío real del tramo y no se recalcula`);
    }
    ctx.fecha_limite = fechaEs(fl);
    let d = hoy;
    for(let k = 0; k < 14; k++){
      d = addDays(d, 1);
      if ((P[9].dias_semana || []).includes(isoW(d))) break;
    }
    if (!(d > fl)) {
      asunto = asunto.replace("Último aviso a {cliente} antes de acciones legales", "Aviso previo a acciones legales para {cliente}");
      cuerpo = cuerpo.replace("Este es nuestro último aviso administrativo.", "Este es un aviso previo a acciones legales.").replace("Este es el último aviso administrativo.", "Este es un aviso previo a acciones legales.");
    }
  }
  const sub = (s)=>Object.entries(ctx).reduce((a, [k, v])=>a.split("{" + k + "}").join(String(v)), s);
  asunto = sub(asunto);
  cuerpo = sub(cuerpo).replace(/ {2,}/g, " ").replace(/ \n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const sinResolver = [
    ...new Set((asunto + cuerpo).match(/\{[A-Za-z_]+\}/g) || [])
  ].sort();
  const conEnlace = /\[ (Indicar fecha de pago|Plan de pagos) \]|\/cobranza\/<|\/acta\/</.test(cuerpo);
  const esc = (x)=>x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/([\w.]+@minecore\.ec)/g, '<a href="mailto:$1">$1</a>');
  const BTN = {
    "Indicar fecha de pago": "fecha",
    "Plan de pagos": "plan"
  };
  const html = "<div style='font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222'>" + cuerpo.split("\n\n").map((bl)=>"<p style='margin:0 0 12px'>" + bl.split("\n").map((l)=>{
      const m = l.trim().match(/^\[ (Indicar fecha de pago|Plan de pagos) \]$/);
      return m ? `<a href="${ctx.link_portal}?accion=${BTN[m[1]]}" style="display:inline-block;background:#5e9e0a;color:#fff;text-decoration:none;padding:9px 18px;border-radius:6px;font-weight:bold;margin:2px 0">${m[1]}</a>` : esc(l);
    }).join("<br>") + "</p>").join("") + "</div>";
  // candado (mismo orden que escalera.py)
  let enviaria = true, motivo = "ok";
  const hab = (c0.pasos_habilitados || []).map(Number);
  if (!c0.activo) [enviaria, motivo] = [
    false,
    "interruptor cxc_escalera.activo = false"
  ];
  else if (canal !== "email") [enviaria, motivo] = [
    false,
    "WhatsApp de la escalera no está habilitado"
  ];
  else if (P[paso].manual_only) [enviaria, motivo] = [
    false,
    `paso ${paso} es solo manual (aprobación de EFCH, cliente por cliente)`
  ];
  else if (!hab.includes(paso)) [enviaria, motivo] = [
    false,
    `paso ${paso} no está en pasos_habilitados`
  ];
  else if (conEnlace && !c0.enlaces_listos) [enviaria, motivo] = [
    false,
    "el paso lleva enlace personal y enlaces_listos = false"
  ];
  else if (/\/acta\/</.test(cuerpo) && !c0.actas_listas) [enviaria, motivo] = [
    false,
    "el paso lleva enlace del acta y actas_listas = false"
  ];
  else if (sinResolver.length) [enviaria, motivo] = [
    false,
    "variables sin resolver: " + sinResolver.join(",")
  ];
  else if (!c.emails) [enviaria, motivo] = [
    false,
    "sin correos destinatarios"
  ];
  else if (c._error) [enviaria, motivo] = [
    false,
    c._error
  ];
  if (c._error) avisos.push(c._error);
  return {
    ok: true,
    cliente: cl,
    customer_id: c.customer_id,
    paso,
    paso_por_mora: pm,
    variante,
    canal,
    asunto,
    texto: cuerpo,
    html,
    mora_max: mx,
    total: Math.round(total * 100) / 100,
    ENVIOS_SIN_RESPUESTA: nSin,
    FECHA_PRIMER_ENVIO: primer,
    umbral,
    envios_contados: sr.detalle || [],
    ultima_respuesta: sr.ultima_respuesta,
    envios_escalera_previos: pv.n,
    sin_resolver: sinResolver,
    con_enlace: conEnlace,
    remitente: P[paso].remitente,
    manual_only: P[paso].manual_only,
    bloqueado: !!b?.bloqueado,
    para: c.emails,
    avisos,
    guard: {
      enviaria,
      motivo
    }
  };
}
