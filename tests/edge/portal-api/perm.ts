// v178 t2216u: lectura de transferencias incluye stk_buscar y stk_series (mismo nivel que stk_list).
import { mcRound } from './round.ts';
// b348 t611: permisos granulares por usuario (EFCH). Vocabulario en app.portal_users.modulos (compatible con lo anterior):
//   "mod" / "mod+"        → tokens de siempre (Ver / Interactuar). Sin tokens nuevos, TODO funciona exactamente igual que antes.
//   "@mod=0..3"           → nivel explícito por módulo fino: 0 nada · 1 ver · 2 crear/editar · 3 aprobar/anular/borrar. Si existe, MANDA.
//   "$precios=0|1", "$costos=0|1", "$saldos=0|1" → ver precios / costos y márgenes / saldos y pagos.
//   "-grupo" / "-grupo.item" → interruptores de la barra (b276), sin cambios.
// Clientes: reglas duras de siempre (solo su organización, nunca precios en inventario) — no se tocan desde aquí.
export const FINOS = [
  "ventas",
  "picking",
  "clientes",
  "productos",
  "inventario",
  "transferencias",
  "conteo",
  "manufactura",
  "compras",
  "cobranzas",
  "dashboard",
  "reportes",
  "entrega",
  "cdash",
  "proyectos"
]; // r508: cdash/proyectos = módulos solo-cliente (Nada/Ver)
export const DIRECTOS = [
  "caja",
  "banco",
  "consignacion",
  "estadocuenta"
]; // módulos con token propio (0/1/2)
export const MAXN = {
  ventas: 3,
  picking: 2,
  clientes: 2,
  productos: 2,
  inventario: 2,
  transferencias: 2,
  conteo: 3,
  manufactura: 3,
  compras: 3,
  cobranzas: 2,
  dashboard: 1,
  reportes: 1,
  entrega: 2,
  caja: 2,
  banco: 2,
  consignacion: 2,
  estadocuenta: 2,
  cdash: 1,
  proyectos: 1
};
export function explicitos(m) {
  const e = {}, f = {};
  for (const t of m || []){
    let x = /^@([a-z]+)=([0-3])$/.exec(t);
    if (x) {
      e[x[1]] = +x[2];
      continue;
    }
    x = /^\$(precios|costos|saldos)=([01])$/.exec(t);
    if (x) f[x[1]] = x[2] === "1";
  }
  return {
    e,
    f
  };
}
// Nivel que el usuario tenía con los tokens de siempre (misma lógica que ventas() en portal-api) → base para mostrar y migrar.
export function legado(r, m, mod) {
  if (r === "admin") return MAXN[mod] ?? 3;
  const v = (k)=>m.includes(k) || m.includes(k + "+"), w = (k)=>m.includes(k + "+");
  const L = (e, l)=>e ? 2 : l ? 1 : 0;
  switch(mod){
    case "ventas":
      return L(w("cotizaciones"), v("cotizaciones") || v("dashboard"));
    case "picking":
      return L(w("cotizaciones") || w("dashboard") || w("inventario"), v("cotizaciones") || v("inventario"));
    case "clientes":
      return L(w("cotizaciones") || w("cobranza"), v("cobranza") || v("cotizaciones") || v("dashboard"));
    case "productos":
      return L(w("inventario"), v("proveedores") || v("inventario") || v("cotizaciones") || v("dashboard"));
    case "inventario":
      return L(w("inventario"), v("inventario") || v("cotizaciones") || v("dashboard") || v("transfers"));
    case "transferencias":
      return L(w("inventario") || w("transfers"), v("inventario") || v("transfers"));
    case "conteo":
      return w("inventario") ? 2 : 1;
    case "manufactura":
      return L(w("inventario"), v("inventario") || v("dashboard"));
    case "compras":
      return L(w("proveedores"), v("proveedores") || v("inventario"));
    case "cobranzas":
      return L(w("cobranza"), v("cobranza") || v("dashboard"));
    case "dashboard":
    case "reportes":
      return v("dashboard") ? 1 : 0;
    case "entrega":
      return L(w("cotizaciones") || w("inventario") || w("dashboard"), false);
    default:
      return L(w(mod), v(mod));
  }
}
export function nivel(u, mod) {
  if (u.r === "admin") return MAXN[mod] ?? 3;
  const { e } = explicitos(u.m);
  if (u.r === "cliente") return Math.min(1, e[mod] !== undefined ? e[mod] : legado("usuario", u.m, mod)); // r502: cliente = mismo esquema que el equipo, solo VER
  return e[mod] !== undefined ? e[mod] : legado(u.r, u.m, mod);
}
export function flag(u, k) {
  if (u.r === "admin") return true;
  const { f } = explicitos(u.m);
  if (f[k] !== undefined) return f[k];
  if (k === "costos") return (u.m || []).includes("dashboard+");
  return u.r !== "cliente"; // r501: cliente sin precios / costos / saldos salvo «$x=1»
}
// op de ventas-api → alternativas [módulo fino, nivel requerido]
const G = {};
const g = (ops, alt)=>ops.forEach((o)=>G[o] = alt);
g([
  "meta",
  "clientes",
  "catalogos",
  "productos",
  "list",
  "get",
  "so_costos",
  "picklist",
  "boxcontent",
  "attachmentUrl",
  "reconcile",
  "outbox",
  "refs",
  "categorias"
], [
  [
    "ventas",
    1
  ]
]);
g([
  "paraPiquear",
  "doc"
], [
  [
    "ventas",
    1
  ],
  [
    "picking",
    1
  ]
]);
g([
  "save",
  "so_costos_save",
  "convert",
  "convertToQuote",
  "split",
  "attach",
  "so_adjuntar",
  "planPagos",
  "planPagosPropuesta",
  "pullOrder",
  "portal_revisar"
], [
  [
    "ventas",
    2
  ]
]);
g([
  "pick",
  "pack",
  "ship",
  "fulfill",
  "pick_edit",
  "pick_undo",
  "pack_undo",
  "ship_edit",
  "ship_undo"
], [
  [
    "picking",
    2
  ]
]);
g([
  "productoUbicaciones",
  "nav_reorden"
], [
  [
    "inventario",
    1
  ]
]);
g([
  "setUbicacionDefault",
  "reubicar"
], [
  [
    "inventario",
    2
  ]
]);
g([
  "invoice",
  "payment",
  "setFacturarEl"
], [
  [
    "ventas",
    2
  ],
  [
    "cobranzas",
    2
  ]
]);
g([
  "cancel",
  "emit",
  "anularFactura",
  "so_factura_save",
  "restock",
  "payment_edit",
  "payment_delete"
], [
  [
    "ventas",
    3
  ]
]);
g([
  "po_facturas_save",
  "po_adjuntar",
  "po_payment_edit",
  "po_payment_delete",
  "po_aprobar",
  "po_cancel"
], [
  [
    "compras",
    3
  ]
]);
g([
  "mo_list",
  "mo_get",
  "bom_get",
  "bom_productos",
  "mo_reconcile"
], [
  [
    "manufactura",
    1
  ]
]);
g([
  "mo_save",
  "mo_complete",
  "mo_cancel",
  "bom_save"
], [
  [
    "manufactura",
    2
  ]
]);
g([
  "mo_refresh"
], [
  [
    "manufactura",
    3
  ]
]);
g([
  "po_list",
  "po_get",
  "po_costos",
  "po_vendors",
  "po_pendientes",
  "po_recomendaciones",
  "vnd_list",
  "vnd_get"
], [
  [
    "compras",
    1
  ]
]);
g([
  "po_productos"
], [
  [
    "compras",
    1
  ],
  [
    "transferencias",
    1
  ]
]);
g([
  "po_save",
  "po_from_so",
  "po_costos_extra_save",
  "po_reco_cotizar",
  "po_payment",
  "vnd_save"
], [
  [
    "compras",
    2
  ]
]);
g([
  "po_receive"
], [
  [
    "compras",
    2
  ],
  [
    "picking",
    2
  ]
]);
g([
  "rep"
], [
  [
    "reportes",
    1
  ]
]);
g([
  "getInventario"
], [
  [
    "inventario",
    1
  ],
  [
    "productos",
    1
  ]
]);
g([
  "precot_bandeja"
], [
  [
    "ventas",
    1
  ]
]);
g([
  "cxc_cartera",
  "cxc_pagos_get",
  "cxc_config"
], [
  [
    "cobranzas",
    1
  ]
]);
g([
  "cxc_update"
], [
  [
    "cobranzas",
    2
  ]
]);
g([
  "dash_cfo",
  "dash_home",
  "dash_hist"
], [
  [
    "dashboard",
    1
  ]
]);
g([
  "cli_list",
  "cli_get"
], [
  [
    "clientes",
    1
  ]
]);
g([
  "cli_save"
], [
  [
    "clientes",
    2
  ]
]);
g([
  "prod_list",
  "prod_get",
  "prod_catalogos"
], [
  [
    "productos",
    1
  ]
]);
g([
  "prod_save"
], [
  [
    "productos",
    2
  ]
]);
g([
  "stk_list",
  "stk_get",
  "stk_reasons",
  "stk_buscar",
  "stk_series"
], [
  [
    "inventario",
    1
  ],
  [
    "transferencias",
    1
  ]
]);
g([
  "stk_transfer",
  "stk_cancel"
], [
  [
    "transferencias",
    2
  ]
]);
g([
  "stk_adjust"
], [
  [
    "inventario",
    2
  ]
]);
g([
  "stk_count_start",
  "stk_count_save",
  "stk_count_complete"
], [
  [
    "conteo",
    2
  ]
]);
g([
  "cc_list",
  "cc_get",
  "cc_sec_get",
  "cc_sec_iniciar",
  "cc_sec_guardar",
  "cc_sec_cerrar",
  "cc_buscar"
], [
  [
    "conteo",
    1
  ]
]);
g([
  "cc_zonas",
  "cc_zona_save",
  "cc_usuarios",
  "cc_usuario_save",
  "cc_crear",
  "cc_plan_mes",
  "cc_asignar",
  "cc_cancelar",
  "cc_sec_devolver",
  "cc_sec_aprobar"
], [
  [
    "conteo",
    3
  ]
]);
g([
  "ent_list",
  "ent_get"
], [
  [
    "entrega",
    1
  ]
]);
g([
  "ent_hist"
], [
  [
    "entrega",
    1
  ],
  [
    "picking",
    1
  ]
]); // b360 historiales de bodega (sin precios)
g([
  "ent_foto",
  "ent_quitar",
  "ent_firma",
  "ent_save",
  "ent_cerrar_sin_acta"
], [
  [
    "entrega",
    2
  ]
]);
// Decisión final: si el usuario tiene nivel explícito en alguno de los módulos de la op, mandan los explícitos; si no, la regla de siempre.
export function puedeDocPortal(u) {
  if (!u || u.r === "cliente" || u.r === "proveedor") return false;
  return (u.m || []).includes("~doc.e.imprimir=1");
}
export function puedeEtiqPortal(u) {
  if (!u || u.r === "cliente" || u.r === "proveedor") return false;
  const m = u.m || [];
  if (!m.includes("~prep.e.etiq=1")) return false;
  if (u.r === "admin") return true;
  return m.includes("inventario") || m.includes("inventario+") || m.includes("cotizaciones") || m.includes("cotizaciones+") || m.includes("dashboard") || m.includes("dashboard+") || nivel(u, "picking") >= 1 || nivel(u, "entrega") >= 1;
}
export function puedeHojaDestPortal(u) {
  if (!u || u.r === "cliente" || u.r === "proveedor") return false;
  const m = u.m || [];
  if (!m.includes("~prep.e.hoja_dest=1")) return false;
  if (u.r === "admin") return true;
  return m.includes("inventario") || m.includes("inventario+") || m.includes("cotizaciones") || m.includes("cotizaciones+") || m.includes("dashboard") || m.includes("dashboard+") || nivel(u, "picking") >= 1 || nivel(u, "entrega") >= 1;
}
export function decide(u, op, legacyOk) {
  if (u.r === "admin") return legacyOk;
  /* b590 EFCH t1603u: ~oc.e.ver=0 ⇒ sin «Órdenes por recibir» ni OC (solo Recibir packing list) */ if ((u.m || []).includes("~oc.e.ver=0") && /^po_/.test(String(op))) return false;
  if ([
    "po_list",
    "po_get",
    "po_pendientes",
    "po_productos",
    "po_vendors"
  ].includes(op) && sub(u, "oc.e.recibir") && nivel(u, "picking") >= 2) return true; // b354-recibir: quien recibe OC ve las pendientes
  const alt = G[op];
  if (!alt) return legacyOk;
  const { e } = explicitos(u.m);
  if (!alt.some(([m])=>e[m] !== undefined)) return legacyOk;
  return alt.some(([m, n])=>(e[m] !== undefined ? e[m] : legado(u.r, u.m, m)) >= n);
}
export const RX_PRECIO = /^(unit_price|price|precio|precios|precio_.*|.*_price|subtotal|total|total_.*|tax\d?|iva|discount|descuento|line_total|monto|valor|valor_.*)$/i;
export const RX_COSTO = /^(unit_cost|cost|costo|costos|costo_.*|.*_cost|margen|margen_.*|margin|margin_.*|margenPct|utilidad.*|cogs)$/i;
export const RX_SALDO = /^(balance|saldo|saldo_.*|amount_paid|pagado|pagado_.*|deuda|vencido|por_cobrar|cartera|abonos?)$/i;
export function quitar(x, rx, d = 0) {
  if (d > 12 || x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) {
    x.forEach((y)=>quitar(y, rx, d + 1));
    return x;
  }
  for (const k of Object.keys(x)){
    if (rx.test(k)) delete x[k];
    else quitar(x[k], rx, d + 1);
  }
  return x;
}
export function filtrarCampos(u, r) {
  if (!r || typeof r !== "object" || u.r === "admin") return r;
  if (!flag(u, "costos")) quitar(r, RX_COSTO);
  if (!flag(u, "precios")) quitar(r, RX_PRECIO);
  if (!flag(u, "saldos")) quitar(r, RX_SALDO);
  return r;
}
export function pv(x) {
  const s = [
    x.rol,
    x.activo ? 1 : 0,
    (x.modulos || []).join(",")
  ].join("|");
  let h = 5381;
  for(let i = 0; i < s.length; i++)h = h * 33 + s.charCodeAt(i) >>> 0;
  return h.toString(36);
}
const TOK_OK = /^(~[a-z]+(\.[a-z]+){1,2}=[01]|-[a-z]+(\.[a-z0-9]+)?|@[a-z]+=[0-3]|\$(precios|costos|saldos)=[01]|(dashboard|cobranza|inventario|cotizaciones|proveedores|transfers|caja|estadocuenta|consignacion|banco)\+?)$/;
const CLI_MODS = [
  "inventario",
  "cotizaciones",
  "consignacion",
  "estadocuenta"
];
export function limpiarMods(rol, mods) {
  let L = (Array.isArray(mods) ? mods : String(mods || "").split(",")).map((s)=>String(s).trim()).filter(Boolean);
  if (rol === "cliente") L = L.map((x)=>String(x).replace(/\+$/, "")).filter((x)=>TOK_OK.test(x) && !/^~.*=1$/.test(x)).map((x)=>{
    const m = /^@([a-z]+)=([0-3])$/.exec(x);
    return m ? "@" + m[1] + "=" + Math.min(+m[2], 1) : x;
  }).filter((x)=>!/^@/.test(x) || FINOS.includes(x.slice(1).split("=")[0])); // r501: «Ver precios» por cliente (por defecto apagado)
  else L = L.filter((x)=>TOK_OK.test(x)).map((x)=>{
    const m = /^@([a-z]+)=([0-3])$/.exec(x);
    return m && MAXN[m[1]] !== undefined ? "@" + m[1] + "=" + Math.min(+m[2], MAXN[m[1]]) : x;
  }).filter((x)=>!/^@/.test(x) || FINOS.includes(x.slice(1).split("=")[0]));
  L = derivarEA(rol, L); // b354
  return [
    ...new Set(L)
  ].slice(0, 160);
}
// b351 t617/t619/t620: sub-interruptores por pantalla. VER = qué campos ve («~ov.precios=0»); EDITAR = qué puede cambiar («~ov.e.precios=0»);
// acciones («~co.cerrar=0»). Por defecto encendidos; solo QUITAN (nunca dan más que el nivel del módulo o el flag global). Admin = todo.
// b354 t631 (EFCH): NADA editable por defecto. Las claves de Editar/Acciones se niegan salvo «~clave=1» explícito del admin.
export function esEA(k) {
  return /\.e\./.test(k) || /^co\.(iniciar|contar|otro|buscar|agregar|cerrar|crear|aprobar|config)$/.test(k) || k === "reo.oc" || /^rep\.[a-z]+\.exportar$/.test(k);
}
export function sub(u, k) {
  if (u.r === "admin") return true;
  const m = u.m || [];
  if (esEA(k)) return u.r !== "cliente" && m.includes("~" + k + "=1"); // r502: cliente nunca edita
  return !m.includes("~" + k + "=0");
}
const RX = {
  contacto: /^(phone|phones|telefono|telefonos|tel|celular|movil|mobile|whatsapp|email|emails|correo|correos|contact|contacto|contact_name|contacto_.*|.*_phone|.*_email|.*_telefono|.*_celular|.*_correo|direccion|address|.*_address|billing_.*|shipping_.*)$/i,
  descuentos: /^(discount.*|descuento.*)$/i,
  notas: /^(order_remarks|nota|notas|nota_.*|notes|remarks|comentario.*|observaci.*)$/i,
  adjuntos: /^(adjuntos|attachments|archivos|files)$/i,
  fotos: /^(foto|fotos|foto_.*|fotos_.*|imagen|imagenes|image|images|image_url|photo|photos|thumb.*)$/i,
  sistema: /^(sistema|esperado|difs|dif|diferencia.*|stock_sistema)$/i,
  credito: /^(credit.*|credito.*|cupo.*|limite_credito)$/i,
  preciosnivel: /^(precios|price_lists|listas_precio)$/i
};
function rxDe(t) {
  return t === "precios" ? RX_PRECIO : t === "costos" ? RX_COSTO : t === "saldos" ? RX_SALDO : RX[t];
}
function quitarVentas(u, x, kind, d = 0) {
  if (d > 12 || x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) {
    x.forEach((y)=>quitarVentas(u, y, kind, d + 1));
    return x;
  }
  if (typeof x.is_quote === "boolean") kind = x.is_quote ? "cot" : "ov";
  const rx = [
    "precios",
    "costos",
    "contacto",
    "saldos",
    "descuentos",
    "notas",
    "adjuntos"
  ].filter((t)=>!sub(u, kind + "." + t)).map(rxDe);
  for (const k of Object.keys(x)){
    if (rx.some((r)=>r.test(k))) delete x[k];
    else quitarVentas(u, x[k], kind, d + 1);
  }
  return x;
}
const REPCAT = (t)=>/cxc|cobr|cartera/i.test(t) ? "cxc" : /pay|pago|cont|cxp|banco|libro/i.test(t) ? "pay" : /purch|compra|prov/i.test(t) ? "compras" : /stock|inv|niveles|valor/i.test(t) ? "stock" : /reorden|pron/i.test(t) ? "reorden" : /quedad/i.test(t) ? "quedado" : "ventas";
export function filtrarSub(u, op, b, r) {
  if (!r || typeof r !== "object" || u.r === "admin" || u.r === "cliente") return r;
  const strip = (pref, ts)=>{
    for (const t of ts)if (!sub(u, pref + "." + t)) quitar(r, rxDe(t));
  };
  if (!sub(u, "ov.precios")) {
    if (/^ent_/.test(op)) {
      delete r.pdf;
      if (Array.isArray(r.entregadas)) r.entregadas.forEach((x)=>{
        if (x) {
          delete x.pdf;
          delete x.pdf_url;
        }
      });
    }
    const fx = (o)=>{
      if (o && Array.isArray(o.adjuntos_doc)) o.adjuntos_doc = o.adjuntos_doc.filter((x)=>!/^Recibido /i.test(String(x && x.nombre || "")));
    };
    fx(r);
    fx(r.orden);
    fx(r.so);
  }
  if (/^cli_/.test(op)) strip("cli", [
    "contacto",
    "saldos",
    "credito"
  ]);
  else if (/^(mo_|bom_)/.test(op)) strip("mo", [
    "costos"
  ]);
  /* b591: ~solo.bodega=1 ⇒ ficha de producto sin OV/OC/proveedores/precios/costos */ if ((u.m || []).includes("~solo.bodega=1") && /^prod_/.test(op)) for (const k of [
    "ordenes",
    "pedidos",
    "proveedores",
    "vendors_all",
    "precios",
    "costos_hist",
    "cola"
  ])delete r[k];
  else if (/^prod_/.test(op)) strip("prod", [
    "precios",
    "costos",
    "preciosnivel",
    "fotos"
  ]);
  else if (/^po_/.test(op)) {
    strip("oc", [
      "costos",
      "contacto",
      "descuentos",
      "notas",
      "adjuntos"
    ]);
    if (!sub(u, "oc.costos")) quitar(r, RX_PRECIO);
  } else if (/^vnd_/.test(op)) strip("prov", [
    "contacto"
  ]);
  else if (/^cxc_/.test(op)) strip("cbz", [
    "contacto",
    "saldos"
  ]);
  else if (op === "ent_list") {
    if (!sub(u, "ent.historial")) delete r.entregadas;
  } else if (/^cc_/.test(op)) {
    strip("co", [
      "sistema",
      "costos"
    ]);
    if (op === "cc_list" && !sub(u, "co.historial") && Array.isArray(r.conteos)) r.conteos = r.conteos.filter((c)=>!c || !c.estado || c.estado === "borrador");
  } else if (/^stk_/.test(op)) strip("tr", [
    "costos"
  ]);
  else if (/^dash_/.test(op)) {
    if (!sub(u, "dash.montos")) {
      quitar(r, RX_PRECIO);
      quitar(r, RX_SALDO);
    }
    strip("dash", [
      "costos"
    ]);
  } else if (op === "rep") {
    const c = REPCAT(String(b && b.tipo || ""));
    if (!sub(u, "rep." + c + ".montos")) {
      quitar(r, RX_PRECIO);
      quitar(r, RX_COSTO);
      quitar(r, RX_SALDO);
    }
  } else if ((G[op] || []).some(([m])=>m === "ventas" || m === "picking")) quitarVentas(u, r, b && (b.isQuote || b.is_quote) ? "cot" : "ov");
  return r;
}
// acciones prohibidas por sub-interruptor (op → clave)
const NO = {
  cancel: "ov.e.anular",
  emit: "ov.e.facturar",
  invoice: "ov.e.facturar",
  setFacturarEl: "ov.e.facturar",
  so_factura_save: "ov.e.facturar",
  anularFactura: "ov.e.facturar",
  payment: "ov.e.pagos",
  payment_edit: "ov.e.pagos",
  payment_delete: "ov.e.pagos",
  attach: "ov.e.adjuntos",
  so_adjuntar: "ov.e.adjuntos",
  split: "ov.e.dividir",
  po_costos: "oc.costos",
  po_costos_extra_save: "oc.e.precios",
  convert: "cot.e.convertir",
  convertToQuote: "ov.e.convertir",
  po_from_so: "ov.e.crear_po",
  mo_save: "mo.e.crear",
  planPagos: "ov.e.fechas",
  planPagosPropuesta: "cot.e.terminos",
  pick: "pick.e.cantidades",
  pick_edit: "pick.e.cantidades",
  pick_undo: "pick.e.cantidades",
  pack: "pick.e.empacar",
  pack_undo: "pick.e.empacar",
  ship: "pick.e.enviar",
  ship_edit: "pick.e.enviar",
  ship_undo: "pick.e.enviar",
  fulfill: "pick.e.enviar",
  po_receive: "oc.e.recibir",
  po_aprobar: "oc.e.aprobar",
  po_cancel: "oc.e.anular",
  po_payment: "oc.e.pagos",
  po_payment_edit: "oc.e.pagos",
  po_payment_delete: "oc.e.pagos",
  po_facturas_save: "oc.e.facturas",
  po_adjuntar: "oc.e.adjuntos",
  mo_complete: "mo.e.completar",
  mo_cancel: "mo.e.anular",
  bom_save: "mo.e.bom",
  stk_cancel: "tr.e.anular",
  stk_adjust: "aj.e.crear",
  setUbicacionDefault: "prod.e.ubicacion",
  reubicar: "prod.e.ubicacion",
  vnd_save: "prov.e.datos",
  dash_cfo: "dash.cfo",
  dash_hist: "dash.hist",
  cc_sec_iniciar: "co.iniciar",
  cc_sec_cerrar: "co.cerrar",
  cc_sec_aprobar: "co.aprobar",
  cc_sec_devolver: "co.aprobar",
  cc_crear: "co.crear",
  cc_asignar: "co.crear",
  cc_plan_mes: "co.crear",
  cc_cancelar: "co.crear",
  ent_foto: "ent.e.fotos",
  ent_quitar: "ent.e.quitar",
  ent_firma: "ent.e.firma",
  ent_save: "ent.e.firma",
  ent_cerrar_sin_acta: "ent.e.firma",
  restock: "ov.e.anular",
  stk_count_start: "co.contar",
  stk_count_save: "co.contar",
  stk_count_complete: "co.cerrar",
  pullOrder: "ov.e.lineas",
  portal_revisar: "ov.e.lineas",
  cc_zona_save: "co.config",
  cc_usuario_save: "co.config",
  cc_buscar: "co.buscar"
};
const MSG = "Tu usuario no tiene permiso para esta acción. Pide acceso al administrador.";
const n = (x)=>mcRound((Number(x) || 0) * 1e4) / 1e4;
async function difLineas(u, kind, cab, L, tabla, fk, id, sql) {
  const H = [
    "cliente",
    "fechas",
    "notas",
    "precios"
  ], camp = {
    cliente: [
      "customer_id",
      "vendor_id",
      "contact_name",
      "phone",
      "email",
      "billing_address",
      "shipping_address"
    ],
    fechas: [
      "order_date",
      "requested_ship_date",
      "due_date",
      "plazo_dias",
      "dueDate"
    ],
    notas: [
      "order_remarks",
      "nota_facturacion",
      "notes",
      "remarks"
    ],
    precios: [
      "tax",
      "freight"
    ]
  };
  const [o] = await sql.unsafe(`select * from app.${tabla === "po_lines" ? "purchase_orders" : "sales_orders"} where id=$1::uuid`, [
    id
  ]);
  if (!o) return null;
  for (const g of H)if (!sub(u, kind + ".e." + g)) {
    for (const c of camp[g])if (cab && cab[c] !== undefined && o[c] !== undefined && String(cab[c] ?? "").slice(0, 10) !== String(o[c] ?? "").slice(0, 10) && !(o[c] instanceof Date && String(cab[c]).slice(0, 10) === o[c].toISOString().slice(0, 10))) return g;
  }
  if (!Array.isArray(L)) return null;
  const A = await sql.unsafe(`select product_id::text p, quantity::float q, unit_price::float pu, coalesce(discount_pct,0)::float d from app.${tabla} where ${fk}=$1::uuid order by line_num`, [
    id
  ]);
  const key = (x)=>String(x.p ?? x.product_id ?? "") + "|" + n(x.q ?? x.quantity);
  if (!sub(u, kind + ".e.lineas") && A.map(key).sort().join(",") !== L.map(key).sort().join(",")) return "lineas";
  const used = new Set();
  for (const l of L){
    const i = A.findIndex((a, j)=>!used.has(j) && a.p === String(l.product_id ?? ""));
    if (i < 0) continue;
    used.add(i);
    if (!sub(u, kind + ".e.precios") && l.unit_price !== undefined && n(l.unit_price) !== n(A[i].pu)) return "precios";
    if (!sub(u, kind + ".e.descuentos") && l.discount_pct !== undefined && n(l.discount_pct) !== n(A[i].d)) return "descuentos";
  }
  if (!sub(u, kind + ".e.precios")) {
    for (const l of L)if (!A.some((a)=>a.p === String(l.product_id ?? "")) && l.unit_price !== undefined) return "precios";
  }
  return null;
}
const QUE = {
  lineas: "líneas o cantidades",
  precios: "precios",
  descuentos: "descuentos",
  cliente: "cliente o proveedor",
  fechas: "fechas",
  notas: "notas"
};
// b354 t632: la sububicación debe existir en la bodega (sin texto libre). Aplica a todos, admin incluido.
async function subNoExiste(sql, loc, code) {
  const c = String(code || "").trim().toUpperCase();
  if (!c) return null;
  if (!/^[0-9a-f-]{36}$/i.test(String(loc || ""))) return "Elige la bodega antes de la sububicación.";
  const [x] = await sql.unsafe(`select 1 from app.sublocations where location_id=$1::uuid and upper(code)=$2 and coalesce(is_active,true)`, [
    String(loc),
    c
  ]);
  return x ? null : "La sububicación «" + c + "» no existe en esa bodega. Elígela de la lista o créala primero.";
}
export async function guardSub(u, op, b, sql) {
  try {
    if (op === "prod_save" && b && b.default_sublocation) {
      let loc = b.default_location_id;
      if (loc === undefined && b.id) {
        const [c] = await sql.unsafe(`select default_location_id::text l from app.products where id=$1::uuid`, [
          String(b.id)
        ]);
        loc = c && c.l;
      }
      const e = await subNoExiste(sql, loc, b.default_sublocation);
      if (e) return e;
    }
    if (op === "stk_transfer" && b && Array.isArray(b.lineas)) {
      // t2197u: al RECIBIR una transferencia el destino lo define el documento (to_location_id), no el cliente: no se exige una bodega que la transferencia ya tiene.
      let toLoc = b.to_location_id;
      if (b.recibir && /^[0-9a-f-]{36}$/i.test(String(b.recibir))) {
        const [dd] = await sql.unsafe(`select to_location_id::text l from app.inv_docs where id=$1::uuid and tipo='transfer'`, [
          String(b.recibir)
        ]);
        if (dd && dd.l) toLoc = dd.l;
      }
      for (const l of b.lineas){
        const e = await subNoExiste(sql, toLoc, l.to_sub);
        if (e) return e;
      }
    }
  } catch (_e) {}
  if (!u || u.r === "admin" || u.r === "cliente") return null;
  try {
    const k = NO[op];
    if (k && !sub(u, k)) return MSG;
    // b356 t646/t647: Detalle de costos (OV/cotización) solo con costos encendidos; editar «costos no relacionados» con ov.e.costos / cot.e.costos
    if (op === "so_costos" || op === "so_costos_save" || op === "po_costos" || op === "po_costos_extra_save") {
      if (!flag(u, "costos")) return MSG;
      if (op === "po_costos_extra_save" && !sub(u, "oc.costos")) return MSG;
      if (op !== "po_costos" && op !== "po_costos_extra_save") {
        const [o] = b && b.id ? await sql.unsafe(`select is_quote from app.sales_orders where id=$1::uuid`, [
          String(b.id)
        ]) : await sql.unsafe(`select is_quote from app.sales_orders where order_number=$1`, [
          String(b && b.order_number || "")
        ]);
        const kind = o && o.is_quote ? "cot" : "ov";
        if (!sub(u, kind + ".costos")) return MSG;
        if (op === "so_costos_save" && !sub(u, kind + ".e.costos")) return MSG;
      }
    }
    if (/^ent_/.test(op)) {
      const m = u.m || [];
      if (m.includes("-entr") || m.includes("-entr.orden")) return MSG;
      if (op === "ent_list" && b && b.incluir_preparadas && !sub(u, "ent.preparadas")) b.incluir_preparadas = false;
    }
    if (op === "stk_transfer") {
      if (!sub(u, b && b.recibir ? "tr.e.recibir" : "tr.e.crear")) return MSG;
    }
    if (op === "cc_sec_guardar") {
      const L = b && b.lineas || [];
      if (!sub(u, "co.contar") && L.some((x)=>x.contado !== undefined)) return MSG;
      if (!sub(u, "co.buscar") && L.some((x)=>x.buscar !== undefined)) return MSG;
      if (!sub(u, "co.contar") && L.some((x)=>x.extras !== undefined)) return MSG; // b354-extras
      if (!sub(u, "co.otro") && L.some((x)=>x.otra)) return MSG;
      if (!sub(u, "co.agregar") && b.agregar) return MSG;
      if (b.cruzar && !sub(u, "co.e.hallazgo")) return "Tu usuario no puede cruzar un producto encontrado en otra estantería.";
    }
    if (op === "prod_save" && (b.foto || b.archivo) && !sub(u, "prod.e.fotos")) return MSG;
    if (/^(consig_ext_sol|consig_ext_res|consig_cliente|consig_ext_import)$/.test(op) && !sub(u, "consig.e.editar")) return MSG;
    if (op === "cxc_acta" && !sub(u, "actas.e.firmar")) return MSG;
    if (/^credito_(save|doc_save|def_save|propuesta|snapshot_run)$/.test(op) && u.r !== "admin") return MSG; // t866: crédito solo admin
    if (op === "cxc_update") {
      const c = String(b.campo || "");
      if (c.startsWith("default:") && u.r !== "admin") return MSG; // t855: defaults globales solo admin
      if (/^(emails|whatsapp)$/.test(c)) {
        if (!sub(u, "cli.e.contactos") || !sub(u, "cbz.e.gestionar")) return MSG;
      } else if (/^(activo|frecuencia|no_molestar|escalamiento)$/.test(c)) {
        if (!sub(u, "cbz.e.recordar")) return MSG;
      } else if (!sub(u, "cbz.e.gestionar")) return MSG;
    }
    if (op === "cli_save" && b.id && (!sub(u, "cli.e.datos") || !sub(u, "cli.e.credito"))) {
      const [c] = await sql.unsafe(`select * from app.customers where id=$1::uuid`, [
        String(b.id)
      ]);
      if (!c) return MSG;
      const dif = (k)=>b[k] !== undefined && c[k] !== undefined && String(b[k] ?? "") !== String(c[k] ?? "") && !(Number.isFinite(+b[k]) && Number.isFinite(+c[k]) && b[k] !== "" && c[k] !== null && +b[k] === +c[k]);
      if (!sub(u, "cli.e.credito") && [
        "credit_days",
        "discount"
      ].some(dif)) return "Tu usuario no puede cambiar crédito ni descuento del cliente. Pide acceso al administrador.";
      if (!sub(u, "cli.e.datos") && [
        "name",
        "ruc",
        "phone",
        "email",
        "contact_name",
        "website",
        "remarks",
        "is_active"
      ].some(dif)) return "Tu usuario no puede editar datos del cliente. Pide acceso al administrador.";
    }
    if (op === "cli_save" && !b.id && !sub(u, "cli.e.datos")) return MSG;
    if (op === "doc" && !sub(u, "cot.e.pdf")) {
      const id = String(b.id || b.so_id || b.sales_order_id || "");
      if (/^[0-9a-f-]{36}$/i.test(id)) {
        const [q] = await sql.unsafe(`select is_quote from app.sales_orders where id=$1::uuid`, [
          id
        ]);
        if (q && q.is_quote) return MSG;
      }
    }
    if (op === "prod_save") {
      if (b.cfg) {
        const t = String(b.cfg.tabla || "");
        if (t === "sububicaciones" ? !sub(u, "prod.e.subnueva") : t === "categorias" ? !sub(u, "prod.e.categoria") : true) return MSG;
      } else if (b.esquema || Array.isArray(b.precios)) {
        if (!sub(u, "prod.e.precios")) return MSG;
      } else if (b.barcodes || b.bc_prefijo) {
        if (!sub(u, "prod.e.sku")) return MSG;
      } else if (b.foto || b.archivo) {
        if (!sub(u, "prod.e.fotos")) return MSG;
      } else if (!b.id) {
        if (!sub(u, "prod.e.crear")) return MSG;
      } else {
        const [c] = await sql.unsafe(`select * from app.products where id=$1::uuid`, [
          String(b.id)
        ]);
        if (!c) return MSG;
        const GR = {
          nombre: [
            "name",
            "description",
            "remarks"
          ],
          sku: [
            "sku"
          ],
          categoria: [
            "category_id",
            "marca",
            "codigo_contable",
            "categoria_contable",
            "linea_b",
            "linea_n",
            "linea_h",
            "linea_p",
            "linea",
            "mm",
            "descarga_agua",
            "item_type",
            "track_serials"
          ],
          unidad: [
            "uom"
          ],
          ubicacion: [
            "default_location_id",
            "default_sublocation"
          ],
          archivar: [
            "is_active"
          ],
          costos: [
            "unit_cost",
            "cost"
          ]
        };
        const N = (x)=>x === null || x === undefined ? "" : String(x).trim().toUpperCase();
        for (const g of Object.keys(GR))if (!sub(u, "prod.e." + g)) for (const k of GR[g]){
          if (b[k] === undefined || !(k in c)) continue;
          if (k === "is_active" ? b[k] !== false !== (c[k] !== false) : k === "track_serials" ? !!b[k] !== !!c[k] : k === "item_type" ? false : N(b[k]) !== N(c[k])) return "Tu usuario no puede editar este campo del producto. Pide acceso al administrador.";
        }
      }
    }
    if (op === "save" && b) {
      if (b.sol_factura) return sub(u, "ov.e.facturar") ? null : MSG;
      const o = b.orden || {}, kind = o.is_quote ?? o.isQuote ?? b.isQuote ? "cot" : "ov";
      if (!o.id) return sub(u, kind + ".e.lineas") ? null : MSG; // crear = editar líneas
      const g = await difLineas(u, kind, o, b.lineas, "sales_order_lines", "sales_order_id", String(o.id), sql);
      if (g) return "Tu usuario no puede cambiar " + QUE[g] + " en " + (kind === "cot" ? "cotizaciones" : "órdenes de venta") + ". Pide acceso al administrador.";
    }
    if (op === "po_save" && b) {
      const o = b.orden || {};
      if (!o.id) return sub(u, "oc.e.lineas") ? null : MSG;
      const g = await difLineas(u, "oc", o, b.lineas, "po_lines", "purchase_order_id", String(o.id), sql);
      if (g) return "Tu usuario no puede cambiar " + QUE[g] + " en órdenes de compra. Pide acceso al administrador.";
    }
  } catch (_e) {
    return null;
  } // ante duda de lectura, manda la regla de nivel (ya validada)
  return null;
}
// b352: acciones fuera de ventas() (KYC, Banco, Estado de cuenta)
const BANCO_W = [
  "import",
  "confirm",
  "edit",
  "rematch",
  "rule_save",
  "undo",
  "reassign"
];
export function gateAction(u, b) {
  if (!u || u.r === "admin" || u.r === "cliente" || !b) return null;
  const a = String(b.action || "");
  if (/^(getKycClientes|kyc_get|kyc_link|kyc_enviado)$/.test(a) && !sub(u, "cli.kyc")) return MSG;
  if (a === "banco" && BANCO_W.includes(String(b.op || "")) && !sub(u, "banco.e.conciliar")) return MSG;
  if (a === "cli_estado" && !sub(u, "edc.e.generar")) return MSG;
  if (/^(crearGasto|editarGasto)$/.test(a) && !sub(u, "caja.e.gasto")) return MSG; // b354
  if (/^(crearRuta|editarRuta)$/.test(a) && !sub(u, "caja.e.ruta")) return MSG;
  return null;
}
export function filtrarAction(u, b, r) {
  if (!r || typeof r !== "object" || !u || u.r === "admin" || u.r === "cliente") return r;
  if (b && b.action === "banco" && !sub(u, "banco.saldos")) quitar(r, RX_SALDO);
  if (b && b.action === "getInventario" && !sub(u, "prod.fotos")) quitar(r, RX.fotos);
  return r;
}
// b354: catálogo de claves Editar/Acciones [clave, módulo, nivel]. Cliente viejo (sin «~ui.e.vdos=1») → se derivan las de siempre para no quitar nada sin querer.
export const EA_KEYS = [
  [
    "actas.e.firmar",
    "consignacion",
    2
  ],
  [
    "aj.e.crear",
    "inventario",
    2
  ],
  [
    "alq.e.editar",
    "consignacion",
    2
  ],
  [
    "banco.e.conciliar",
    "banco",
    2
  ],
  [
    "caja.e.gasto",
    "caja",
    2
  ],
  [
    "caja.e.ruta",
    "caja",
    2
  ],
  [
    "cbz.e.gestionar",
    "cobranzas",
    2
  ],
  [
    "cbz.e.recordar",
    "cobranzas",
    2
  ],
  [
    "cli.e.contactos",
    "clientes",
    2
  ],
  [
    "cli.e.credito",
    "clientes",
    2
  ],
  [
    "cli.e.datos",
    "clientes",
    2
  ],
  [
    "co.agregar",
    "conteo",
    1
  ],
  [
    "co.aprobar",
    "conteo",
    3
  ],
  [
    "co.buscar",
    "conteo",
    1
  ],
  [
    "co.cerrar",
    "conteo",
    1
  ],
  [
    "co.config",
    "conteo",
    3
  ],
  [
    "co.contar",
    "conteo",
    1
  ],
  [
    "co.crear",
    "conteo",
    3
  ],
  [
    "co.iniciar",
    "conteo",
    1
  ],
  [
    "co.otro",
    "conteo",
    1
  ],
  [
    "consig.e.editar",
    "consignacion",
    2
  ],
  [
    "cot.e.convertir",
    "ventas",
    2
  ],
  [
    "cot.e.pdf",
    "ventas",
    2
  ],
  [
    "cot.e.terminos",
    "ventas",
    2
  ],
  [
    "edc.e.generar",
    "estadocuenta",
    2
  ],
  [
    "ent.e.firma",
    "entrega",
    2
  ],
  [
    "ent.e.fotos",
    "entrega",
    2
  ],
  [
    "ent.e.quitar",
    "entrega",
    2
  ],
  [
    "mo.e.anular",
    "manufactura",
    2
  ],
  [
    "mo.e.bom",
    "manufactura",
    2
  ],
  [
    "mo.e.completar",
    "manufactura",
    2
  ],
  [
    "mo.e.crear",
    "manufactura",
    2
  ],
  [
    "oc.e.adjuntos",
    "compras",
    2
  ],
  [
    "oc.e.anular",
    "compras",
    3
  ],
  [
    "oc.e.aprobar",
    "compras",
    3
  ],
  [
    "oc.e.cliente",
    "compras",
    2
  ],
  [
    "oc.e.descuentos",
    "compras",
    2
  ],
  [
    "oc.e.facturas",
    "compras",
    3
  ],
  [
    "oc.e.fechas",
    "compras",
    2
  ],
  [
    "oc.e.lineas",
    "compras",
    2
  ],
  [
    "oc.e.notas",
    "compras",
    2
  ],
  [
    "oc.e.pagos",
    "compras",
    3
  ],
  [
    "oc.e.precios",
    "compras",
    2
  ],
  [
    "oc.e.recibir",
    "picking",
    2
  ],
  [
    "ov.e.adjuntos",
    "ventas",
    2
  ],
  [
    "ov.e.anular",
    "ventas",
    3
  ],
  [
    "ov.e.convertir",
    "ventas",
    2
  ],
  [
    "ov.e.dividir",
    "ventas",
    2
  ],
  [
    "ov.e.costos",
    "ventas",
    2
  ],
  [
    "cot.e.costos",
    "ventas",
    2
  ],
  [
    "ov.e.facturar",
    "ventas",
    3
  ],
  [
    "ov.e.pagos",
    "ventas",
    3
  ],
  [
    "pick.e.cantidades",
    "picking",
    2
  ],
  [
    "pick.e.empacar",
    "picking",
    2
  ],
  [
    "pick.e.enviar",
    "picking",
    2
  ],
  [
    "pq.e.editar",
    "compras",
    2
  ],
  [
    "prod.e.archivar",
    "productos",
    2
  ],
  [
    "prod.e.categoria",
    "productos",
    2
  ],
  [
    "prod.e.costos",
    "productos",
    2
  ],
  [
    "prod.e.crear",
    "productos",
    2
  ],
  [
    "prod.e.fotos",
    "productos",
    2
  ],
  [
    "prod.e.nombre",
    "productos",
    2
  ],
  [
    "prod.e.precios",
    "productos",
    2
  ],
  [
    "prod.e.sku",
    "productos",
    2
  ],
  [
    "prod.e.subnueva",
    "productos",
    2
  ],
  [
    "prod.e.ubicacion",
    "inventario",
    2
  ],
  [
    "prod.e.ubicacion",
    "productos",
    2
  ],
  [
    "prod.e.unidad",
    "productos",
    2
  ],
  [
    "prov.e.datos",
    "compras",
    2
  ],
  [
    "reo.oc",
    "compras",
    2
  ],
  [
    "rep.compras.exportar",
    "reportes",
    1
  ],
  [
    "rep.cxc.exportar",
    "reportes",
    1
  ],
  [
    "rep.pay.exportar",
    "reportes",
    1
  ],
  [
    "rep.reorden.exportar",
    "reportes",
    1
  ],
  [
    "rep.stock.exportar",
    "reportes",
    1
  ],
  [
    "rep.ventas.exportar",
    "reportes",
    1
  ],
  [
    "tr.e.anular",
    "transferencias",
    2
  ],
  [
    "tr.e.crear",
    "transferencias",
    2
  ],
  [
    "tr.e.recibir",
    "transferencias",
    2
  ]
];
export function derivarEA(rol, L) {
  if (rol === "admin" || rol === "cliente" || L.includes("~ui.e.vdos=1")) return L;
  const u = {
    r: rol,
    m: L
  }, out = L.slice();
  const lvl = (m)=>m === "caja" ? L.includes("caja+") ? 2 : L.includes("caja") ? 1 : 0 : nivel(u, m);
  for (const [k, m, l] of EA_KEYS){
    if (k === "ov.e.convertir" || k === "ov.e.crear_po") continue; // t2048u / t2208u: apagado por defecto, nunca se deriva
    if (L.includes("~" + k + "=0") || L.includes("~" + k + "=1")) continue;
    if (k.startsWith("prod.e.") ? !L.includes("~prod.e.datos=0") && lvl(m) >= l : lvl(m) >= l) out.push("~" + k + "=1");
  }
  out.push("~ui.e.vdos=1");
  return out;
}
// r501 (EFCH): clientes = solo su organización (ya en cada acción) + sin precios por defecto. «$precios=1» lo enciende por usuario.
const RX_PRECIO_CLI = /^(.*precio.*|.*price.*|subtotal.*|.*total.*|.*descuento.*|.*discount.*|iva.*|tax.*|monto.*|valor.*|importe.*|markup.*)$/i; // r501: camelCase (precioFinal, precioLista…)
export function filtrarCliente(u, action, r) {
  if (!r || typeof r !== "object" || u.r !== "cliente") return r;
  const a = String(action || "");
  if (a === "whoami") return r;
  quitar(r, RX_COSTO); // r508 b499 EFCH: costos y márgenes NUNCA para clientes, aunque tengan $costos=1
  const own = !!r._own; // r508
  if (!flag(u, "saldos") && !own) quitar(r, RX_SALDO); // r508: OV/COT propias → precios/descuentos/totales/saldos visibles; costos nunca
  if (!flag(u, "precios") && a !== "cli_estado" && !own) {
    quitar(r, RX_PRECIO);
    quitar(r, RX_PRECIO_CLI);
  } // estado de cuenta: montos de factura se rigen por «saldos» + módulo
  return r;
}
