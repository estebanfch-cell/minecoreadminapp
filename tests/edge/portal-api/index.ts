import { mcRound } from './round.ts';
// portal-api — puerta DIRECTA del portal a Supabase (sin pasar por Apps Script).
// v178 t2216u: stockL incluye stk_buscar y stk_series (el buscador de Agregar producto las llama; sin ellas portal-api devolvía «Operación no válida» y no aparecía ningún producto).
// Sesión: token firmado que emite AdminAPI (ping / sbToken) tras validar NOMBRE+PIN en la hoja de usuarios.
//   token = b64url(JSON{v,u,r,m,iat,exp}) + "." + b64url(HMAC-SHA256(clave, parte1))
//   clave = HMAC-SHA256(SHEETS_SECRET, "minecore-portal-session-v1")  (derivada: el secreto nunca sale del servidor)
// Vida corta (15 min, el portal renueva solo) + revocación inmediata (app.portal_revocations, la llena AdminAPI
// al editar/borrar un usuario). Permisos por rol: copia exacta de apiVentas_ (VentasSupabase.gs v5) e invSbGetInventario_.
// Luego reenvía a ventas-api / inv-api con x-sheets-secret desde el servidor (no se tocan esas funciones).
import postgres from "npm:postgres@3.4.4";
let __SQLP = null; // b349-pool: UN pool por isolate, pooler en modo transacción (multiplexa; prepare:false). Locks solo xact.
const __sqlShared = ()=>__SQLP ??= postgres(String(Deno.env.get("SUPABASE_DB_URL") || "").replace(/:5432\//, ":6543/"), {
    prepare: false,
    max: 1,
    idle_timeout: 5,
    max_lifetime: 120,
    connect_timeout: 10
  });
import { ventasCliente } from "./cliente.ts";
import { provReporte } from "./provreporte.ts";
import { provAdm } from "./provadm.ts"; // r515d // r515c // r502
import { loteDeOrg } from "./consigown.ts"; // r508
import { proveedorApi, limpiarProv, provLimpiarMods } from "./proveedor.ts";
import { provOrg as __provOrg } from "./proveedor.ts"; // r518-prov
import { repScoped as __repScoped } from "./rep.ts"; // r518-prov // r509 · r515 provLimpiarMods (vista previa)
import { gateAction, filtrarAction, guardSub, filtrarSub, sub as permSub, decide, filtrarCampos, filtrarCliente, flag, explicitos, nivel, pv as permPv, puedeEtiqPortal, puedeHojaDestPortal, puedeDocPortal } from "./perm.ts"; // b348-perm
import { usuariosPublic, usuariosPriv } from "./usuarios.ts";
import { DEMO } from "./demo.ts"; // b427
import { kycPublic, kycLink, kycMarcarEnviado, kycClientes } from "./kyc.ts";
import { signupPublic, signupPriv } from "./signup.ts"; // b707 t2073u
import { pdfTmp } from "./pdftmp.ts"; // b729 t2154u
const SB = Deno.env.get("SUPABASE_URL"), SECRET = Deno.env.get("SHEETS_SECRET");
const ORIGINS = [
  "https://portal.minecore.ec",
  "https://clientes.minecore.ec",
  "https://estebanfch-cell.github.io"
];
const enc = new TextEncoder();
const b64u = (b)=>btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s)=>Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c)=>c.charCodeAt(0));
let KEY = null;
async function key() {
  if (KEY) return KEY;
  const k0 = await crypto.subtle.importKey("raw", enc.encode(SECRET), {
    name: "HMAC",
    hash: "SHA-256"
  }, false, [
    "sign"
  ]);
  const raw = new Uint8Array(await crypto.subtle.sign("HMAC", k0, enc.encode("minecore-portal-session-v1")));
  KEY = await crypto.subtle.importKey("raw", raw, {
    name: "HMAC",
    hash: "SHA-256"
  }, false, [
    "verify",
    "sign"
  ]);
  return KEY;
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
// b252: «Login sin Google» (alterno, apagado salvo PORTAL_LOGIN_ALT=1). NOMBRE + PIN contra app.portal_users (PIN solo como hash PBKDF2-SHA256 con sal).
// Mismos perfiles/permisos (rol + modulos) que la hoja de usuarios: AdminAPI los copia con action users_sync (servidor-a-servidor). Emite el MISMO token de sesión.
async function sign(c) {
  const p = b64u(enc.encode(JSON.stringify(c)));
  const sg = new Uint8Array(await crypto.subtle.sign("HMAC", await key(), enc.encode(p)));
  return p + "." + b64u(sg);
}
async function pbkdf2(pin, salt, iter) {
  const k = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, [
    "deriveBits"
  ]);
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2",
    hash: "SHA-256",
    salt,
    iterations: iter
  }, k, 256));
}
const eq = (a, b)=>{
  if (a.length !== b.length) return false;
  let d = 0;
  for(let i = 0; i < a.length; i++)d |= a[i] ^ b[i];
  return d === 0;
};
const ITER = 210000, MAX_INT = 5, BLOQ_MIN = 15;
/* r511-rt: refresh token opaco (256 bits), rotativo, revocable. En BD solo HMAC-SHA256(clave derivada, token). Vence 30 días sin uso (deslizante), tope 180 días por familia. */ const RT_DIAS = 30, RT_MAX_DIAS = 180, RT_GRACIA_S = 60;
let RTK = null;
async function rtHash(tok) {
  if (!RTK) {
    const k0 = await crypto.subtle.importKey("raw", enc.encode(SECRET), {
      name: "HMAC",
      hash: "SHA-256"
    }, false, [
      "sign"
    ]);
    const raw = new Uint8Array(await crypto.subtle.sign("HMAC", k0, enc.encode("minecore-portal-refresh-v1")));
    RTK = await crypto.subtle.importKey("raw", raw, {
      name: "HMAC",
      hash: "SHA-256"
    }, false, [
      "sign"
    ]);
  }
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", RTK, enc.encode(String(tok || "")))));
}
async function rtNew(nombre, fam, famCreado, req) {
  const tok = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60), ua = String(req.headers.get("user-agent") || "").slice(0, 200);
  await db()`insert into app.portal_refresh(nombre, fam, fam_creado, hash, expira, ip, ua) values (${nombre}, ${fam || crypto.randomUUID()}, ${famCreado || new Date()}, ${await rtHash(tok)}, now() + make_interval(days => ${RT_DIAS}), ${ip}, ${ua})`;
  return tok;
}
const rtRevocarFam = (fam, motivo)=>db()`update app.portal_refresh set revocado=now(), motivo=${motivo} where fam=${fam} and revocado is null`;
let sql = null;
const db = ()=>sql ??= postgres(String(Deno.env.get("SUPABASE_DB_URL") || "").replace(/:5432\//, ":6543/"), {
    prepare: false,
    max: 1,
    idle_timeout: 5,
    max_lifetime: 120,
    connect_timeout: 10
  });
// b276: permisos por entrada de la barra (mismo mapa que VentasSupabase v19 / index.html)
// r515b: identidad sintética de la vista previa (mismo perfil que tendría el usuario real)
const __pvwMe = (u)=>({
    nombre: u.u,
    rol: String(u.pvw.r || ""),
    modulos: u.pvw.m || [],
    activo: true,
    perfil: {
      empresa: u.pvw.emp || "",
      vendor_id: u.pvw.vid || "",
      aprobado: true
    }
  });
const NAV_MASTER = [
  "EFCH"
];
const NAV_OPS = (()=>{
  var SO = [
    'ventas.ov',
    'ventas.cot',
    'crear.ov',
    'crear.cot',
    'inv.pick',
    'dash.home'
  ];
  var MO = [
    'manuf.mo',
    'manuf.ops',
    'crear.mo',
    'rep.manuf'
  ];
  var PO = [
    'compras.oc',
    'compras.pq',
    'crear.oc',
    'crear.pq',
    'inv.prod',
    'rep.compras'
  ];
  var STK = [
    'inv.tr',
    'inv.aj',
    'inv.co',
    'crear.tr',
    'crear.aj',
    'crear.co'
  ];
  var CBZ = [
    'fin.cbz',
    'rep.cxc'
  ];
  const MC_NAV_OPS = {};
  function g(list, keys) {
    keys.forEach(function(k) {
      MC_NAV_OPS[k] = list;
    });
  }
  /* r582 EFCH t1345u: interruptor por usuario — Recibir packing list (⚡ Bodega / atajo Recibir) y Actas de recepción */ g([
    'bod.recib',
    'recib.orden'
  ], [
    'k:packing'
  ]);
  g([
    'compras.actas',
    'bod.recib',
    'recib.orden'
  ], [
    'k:packing_actas'
  ]);
  g(SO, [
    'v:credito_cupo_get',
    'v:list',
    'v:get',
    'v:save',
    'v:convert',
    'v:convertToQuote',
    'v:split',
    'v:attach',
    'v:so_adjuntar',
    'v:so_adjunto_eliminar',
    'v:planPagos',
    'v:planPagosPropuesta',
    'v:pullOrder',
    'v:portal_revisar',
    'v:pick',
    'v:pack',
    'v:ship',
    'v:fulfill',
    'v:pick_edit',
    'v:pick_undo',
    'v:pack_undo',
    'v:ship_edit',
    'v:ship_undo',
    'v:invoice',
    'v:setFacturarEl',
    'v:payment',
    'v:cancel',
    'v:anularFactura',
    'v:so_factura_save',
    'v:restock',
    'v:payment_edit',
    'v:payment_delete',
    'v:paraPiquear'
  ]);
  g(MO, [
    'v:mo_list',
    'v:mo_get',
    'v:bom_get',
    'v:bom_productos',
    'v:mo_reconcile',
    'v:mo_save',
    'v:mo_complete',
    'v:mo_cancel',
    'v:bom_save',
    'v:mo_refresh'
  ]);
  g(PO, [
    'v:po_list',
    'v:po_get',
    'v:po_vendors',
    'v:po_save',
    'v:po_from_so',
    'v:po_recomendaciones',
    'v:po_reco_cotizar',
    'v:po_receive',
    'v:po_payment',
    'v:po_cancel',
    'v:po_facturas_save',
    'v:po_adjuntar',
    'v:po_payment_edit',
    'v:po_payment_delete',
    'v:po_aprobar'
  ]);
  g(STK, [
    'v:stk_list',
    'v:stk_get',
    'v:stk_reasons',
    'v:stk_buscar',
    'v:stk_series',
    'v:stk_transfer',
    'v:stk_adjust',
    'v:stk_count_start',
    'v:stk_count_save',
    'v:stk_count_complete',
    'v:stk_cancel'
  ]);
  g([
    'rep.rec',
    'rep.stock',
    'rep.compras',
    'rep.ventas'
  ], [
    'v:rep'
  ]);
  g([
    'dash.home',
    'rep.ventas',
    'rep.quedado'
  ], [
    'v:dash_cfo',
    'v:dash_home',
    'v:dash_hist',
    'a:getDashboard',
    'a:getLandingHome',
    'a:getCfo'
  ]);
  g(CBZ.concat([
    'ventas.cli',
    'crear.cli'
  ]), [
    'v:cxc_cartera',
    'v:cxc_pagos_get',
    'a:getKycClientes'
  ]);
  g(CBZ, [
    'v:credito_get',
    'v:credito_defs_get',
    'v:credito_ratings',
    'v:credito_save',
    'v:credito_doc_save',
    'v:credito_def_save',
    'v:credito_propuesta',
    'v:credito_snapshot_run',
    'v:cxc_config',
    'v:cxc_update',
    'v:cxc_acta_get',
    'v:cxc_acta_save',
    'v:cxc_ec_link',
    'a:getCxcConfig',
    'a:updateCxcClient',
    'a:sendNow',
    'a:generarActa',
    'a:aprobarActa',
    'a:getStatementPdf',
    'a:getStatementLink',
    'a:getActaAprobada'
  ]);
  g([
    'inv.reorden',
    'rep.reorden'
  ], [
    'v:nav_reorden',
    'v:reo_motor',
    'a:getReorder',
    'a:getReorderCsv',
    'a:getReorderSettings'
  ]);
  g([
    'rep.audit'
  ], [
    'v:nav_auditoria'
  ]);
  g([
    'admin.bots'
  ], [
    'v:bot_inbox_list',
    'v:bot_inbox_resumen',
    'v:bot_inbox_send'
  ]);
  g([
    'fin.edc'
  ], [
    'a:getEstadoCuenta',
    'a:miOrden',
    'a:miEstadoCuentaPdf'
  ]);
  g([
    'consig.consig',
    'consig.actas',
    'alq.alq'
  ], [
    'a:getConsignacion',
    'a:getConsignacionPdf',
    'a:solicitarExtension',
    'a:resolverExtension',
    'p:consig_data',
    'p:consig_ext',
    'p:consig_ext_res',
    'p:consig_cliente'
  ]);
  g([
    'compras.prov',
    'crear.prov'
  ], [
    'a:listVendors',
    'a:getVendor',
    'a:saveVendor',
    'v:vnd_list',
    'v:vnd_get',
    'v:vnd_save'
  ]);
  g([
    'ventas.cli',
    'crear.cli'
  ], [
    'v:cli_list',
    'v:cli_get',
    'v:cli_save',
    'v:credito_get',
    'v:credito_cupo_get',
    'v:credito_defs_get'
  ]);
  g([
    'inv.prod',
    'crear.prod'
  ], [
    'v:prod_get',
    'v:prod_save'
  ]);
  g([
    'fin.caja'
  ], [
    'a:mcBridge'
  ]);
  g([
    'admin.users'
  ], [
    'a:listUsers',
    'a:saveUser',
    'a:deleteUser',
    'a:listInvites',
    'a:createInvite'
  ]);
  g([
    'admin.mail'
  ], [
    'a:setMailConfig',
    'a:getMailConfig',
    'a:testMailConfig'
  ]);
  return MC_NAV_OPS;
})();
export function navDenied(u, key) {
  if (u.r === "cliente" || u.r === "admin" && NAV_MASTER.includes(String(u.u || "").trim().toUpperCase())) return false;
  const L = NAV_OPS[key];
  if (!L) return false;
  const ms = u.m || [];
  return L.every((e)=>ms.includes("-" + e) || ms.includes("-" + e.split(".")[0]));
}
const PERM = {
  lectura: [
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
    "paraPiquear",
    "doc",
    "refs",
    "categorias",
    "credito_cupo_get"
  ],
  escritura: [
    "save",
    "so_notas",
    "so_costos_save",
    "convert",
    "convertToQuote",
    "split",
    "attach",
    "planPagos",
    "planPagosPropuesta",
    "pullOrder"
  ],
  inventario: [
    "productoUbicaciones",
    "nav_reorden"
  ],
  inventarioW: [
    "reo_motor",
    "setUbicacionDefault",
    "reubicar"
  ],
  bodega: [
    "pick",
    "pack",
    "ship",
    "fulfill",
    "pick_edit",
    "pick_undo",
    "pack_undo",
    "ship_edit",
    "ship_undo"
  ],
  comprasW: [
    "po_receive"
  ],
  stockW: [
    "stk_transfer",
    "stk_adjust",
    "stk_count_start",
    "stk_count_save",
    "stk_count_complete",
    "stk_cancel"
  ],
  dash: [
    "dash_cfo",
    "dash_home",
    "dash_hist"
  ],
  cobro: [
    "invoice",
    "payment",
    "setFacturarEl" // r541: «Facturar el» + nota en OV (faltaba ⇒ «Operación no válida»)
  ],
  admin: [
    "cancel",
    "emit",
    "nav_auditoria"
  ]
};
// b433: acciones de Cotizaciones que ahora resuelve ventas-api (op cot) en lugar de Apps Script
const COT_ACC = /^(precot_bandeja|getCotDetalle|guardarCotizacion|guardarEntregasCot|guardarItemsCot|crearCotInflow|vincularClienteCot|getClienteInflowData|crearSolicitudInterna|editarCotCreada|editarOrdenInflow|convertirCotOrden|borrarPreCot|getUbicacionesCot|getPrecotsConvertidas|borrarPrecotsConvertidas|misCotizaciones|aprobarCotCliente|rechazarCotCliente|enviarCarrito)$/;
const COT_NEED = {
  precot_bandeja: "cotizaciones",
  getCotDetalle: "cotizaciones",
  getClienteInflowData: "cotizaciones",
  getUbicacionesCot: "cotizaciones",
  guardarCotizacion: "cotizaciones+",
  guardarEntregasCot: "cotizaciones+",
  guardarItemsCot: "cotizaciones+",
  crearCotInflow: "cotizaciones+",
  vincularClienteCot: "cotizaciones+",
  crearSolicitudInterna: "cotizaciones+",
  editarCotCreada: "cotizaciones+",
  editarOrdenInflow: "cotizaciones+",
  convertirCotOrden: "cotizaciones+",
  borrarPreCot: "cotizaciones+",
  getPrecotsConvertidas: "ADMIN",
  borrarPrecotsConvertidas: "ADMIN",
  misCotizaciones: "inventario",
  aprobarCotCliente: "inventario",
  rechazarCotCliente: "inventario",
  enviarCarrito: "inventario"
};
const PERM_FULL = {
  migo: [
    "migo_pyg"
  ],
  rp: [
    "rp_whoami",
    "rp_mis_roles",
    "rp_rol_get",
    "rp_empleados_list",
    "rp_empleado_get",
    "rp_empleado_save",
    "rp_novedades_list",
    "rp_novedad_save",
    "rp_novedad_anular",
    "rp_preview",
    "rp_generar",
    "rp_cerrar",
    "rp_reabrir",
    "rp_recibir",
    "rp_docs_list",
    "rp_doc_subir_url",
    "rp_doc_registrar",
    "rp_doc_url",
    "rp_doc_eliminar",
    "rp_audit_list",
    "rp_saldo",
    "rp_sol_list",
    "rp_sol_crear",
    "rp_sol_aprobar",
    "rp_sol_rechazar",
    "rp_sol_anular",
    "rp_firmar",
    "rp_no_firmar"
  ],
  hist: [
    "historial_list",
    "acta_datos"
  ],
  prepick: [
    "prepick_costeos",
    "prepick_list",
    "prepick_reservar",
    "prepick_dividir"
  ],
  entrega: [
    "so_adjunto_eliminar",
    "ent_hist",
    "ent_list",
    "ent_get",
    "ent_foto",
    "ent_quitar",
    "ent_firma",
    "ent_save",
    "ent_cerrar_sin_acta"
  ],
  conteoMio: [
    "cc_list",
    "cc_get",
    "cc_sec_get",
    "cc_sec_iniciar",
    "cc_sec_guardar",
    "cc_sec_cerrar",
    "cc_buscar"
  ],
  conteoA: [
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
  ],
  lectura: [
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
    "paraPiquear",
    "doc",
    "refs",
    "categorias",
    "credito_cupo_get"
  ],
  escritura: [
    "save",
    "so_notas",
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
  ],
  inventario: [
    "productoUbicaciones",
    "nav_reorden"
  ],
  inventarioW: [
    "reo_motor",
    "setUbicacionDefault",
    "reubicar"
  ],
  bodega: [
    "pick",
    "pack",
    "ship",
    "fulfill",
    "pick_edit",
    "pick_undo",
    "pack_undo",
    "ship_edit",
    "ship_undo"
  ],
  cobro: [
    "invoice",
    "payment",
    "setFacturarEl" // r541: «Facturar el» + nota en OV (faltaba ⇒ «Operación no válida»)
  ],
  admin: [
    "cancel",
    "emit",
    "anularFactura",
    "bot_inbox_list",
    "bot_inbox_resumen",
    "bot_inbox_send",
    "po_facturas_save",
    "po_adjuntar",
    "so_factura_save",
    "restock",
    "payment_edit",
    "payment_delete",
    "nav_auditoria",
    "po_payment_edit",
    "po_payment_delete",
    "po_aprobar"
  ],
  manufL: [
    "mo_list",
    "mo_get",
    "bom_get",
    "bom_productos",
    "mo_reconcile"
  ],
  manufW: [
    "mo_save",
    "mo_complete",
    "mo_cancel",
    "bom_save"
  ],
  manufA: [
    "mo_refresh"
  ],
  comprasL: [
    "po_list",
    "po_get",
    "po_costos",
    "po_vendors",
    "po_productos",
    "po_pendientes",
    "po_recomendaciones"
  ],
  comprasW: [
    "po_save",
    "po_from_so",
    "po_costos_extra_save",
    "po_reco_cotizar",
    "po_receive",
    "po_payment",
    "po_cancel"
  ],
  reportes: [
    "rep"
  ],
  cartera: [
    "credito_ratings",
    "cxc_cartera",
    "cxc_pagos_get",
    "cxc_config",
    "cxc_acta_get"
  ],
  carteraW: [
    "credito_save",
    "credito_doc_save",
    "credito_def_save",
    "credito_propuesta",
    "credito_snapshot_run",
    "cxc_update",
    "cxc_acta_save",
    "cxc_ec_link"
  ],
  dash: [
    "dash_cfo",
    "dash_home",
    "dash_hist"
  ],
  maestrosCli: [
    "cli_list",
    "cli_get",
    "credito_get",
    "credito_cupo_get",
    "credito_defs_get"
  ],
  maestrosCliW: [
    "cli_save"
  ],
  maestrosL: [
    "vnd_list",
    "vnd_get",
    "prod_list",
    "prod_get",
    "prod_catalogos"
  ],
  vndW: [
    "vnd_save"
  ],
  prodW: [
    "prod_save"
  ],
  stockL: [
    "stk_list",
    "stk_get",
    "stk_reasons",
    "stk_buscar",
    "stk_series"
  ],
  stockW: [
    "stk_transfer",
    "stk_adjust",
    "stk_count_start",
    "stk_count_save",
    "stk_count_complete",
    "stk_cancel"
  ],
  etiq: [
    "etiq_cuenta", // b764: «Enviadas a impresora N» (el panel la pide desde b732; faltaba ⇒ «Operación no válida»)
    "etiq_enqueue",
    "etiq_status",
    "etiq_retry",
    "etiq_reprint",
    "etiq_pair_begin",
    "etiq_revoke"
  ],
  ticketBodega: [
    "ticket_bodega_enqueue",
    "ticket_bodega_status",
    "ticket_bodega_cuenta"
  ],
  hojaDest: [
    "hoja_destino",
    "hoja_destino_enqueue",
    "hoja_destino_status",
    "hoja_destino_receptores_upsert"
  ],
  docprintL: [
    "doc_print_info",
    "doc_print_status",
    "doc_print_recent",
    "doc_sender_list"
  ],
  docprint: [
    "doc_print_enqueue",
    "doc_pair_begin",
    "doc_sender_revoke"
  ] // t1958 impresión remota A4: ventas-api exige ~doc.e.imprimir=1 (y $precios para los PDF con precios)
};
const LECT_ALL = [
  "lectura",
  "inventario",
  "manufL",
  "comprasL",
  "reportes",
  "cartera",
  "dash",
  "maestrosCli",
  "maestrosL",
  "stockL",
  "docprintL",
  "migo"
].flatMap((k)=>PERM_FULL[k]); // b345
// b262: login alterno por usuario (piloto). PORTAL_LOGIN_ALT=1 → todos; PORTAL_LOGIN_ALT_USERS="NOMBRE1,NOMBRE2" → solo esos. Por defecto: apagado.
function altOn(nombre) {
  if (Deno.env.get("PORTAL_LOGIN_ALT") === "1") return true;
  const L = String(Deno.env.get("PORTAL_LOGIN_ALT_USERS") || "").split(",").map((x)=>x.trim().toLowerCase()).filter(Boolean);
  return !!nombre && L.includes(String(nombre).trim().toLowerCase());
}
async function hmacFp(txt) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET + "|pinfp-v1"), {
    name: "HMAC",
    hash: "SHA-256"
  }, false, [
    "sign"
  ]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(txt))));
}
const CAJA_DIRECT = new Set([
  "getRutas",
  "getGastos",
  "getEntregas",
  "getBalanceCaja",
  "getConfig",
  "updateConfig",
  "crearRuta",
  "editarRuta",
  "aprobarRuta",
  "rechazarRuta",
  "crearGasto",
  "aprobarGasto",
  "rechazarGasto",
  "crearEntrega",
  "eliminarLineaCaja",
  "eliminarEntrega",
  "eliminarGasto",
  "eliminarRuta",
  "cerrarCorte",
  "savePhoto"
]);
const fwd = async (fn, body)=>{
  const r = await fetch(`${SB}/functions/v1/${fn}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sheets-secret": SECRET
    },
    body: JSON.stringify(body)
  });
  if (r.status !== 200) throw new Error(fn + " HTTP " + r.status);
  return await r.json();
};
function ventasBodega(b, u, op) {
  return ventas({
    ...b,
    __bod_ok: 1
  }, u);
}
function ventas(b, u) {
  const op = String(b.op || ""), esAdmin = u.r === "admin", mods = u.m;
  const v = (m)=>esAdmin || mods.includes(m) || mods.includes(m + "+");
  const w = (m)=>esAdmin || mods.includes(m + "+");
  if (u.r === "cliente") return ventasCliente(b, u, db(), fwd); // r502: mismas pantallas, solo lectura y solo su organización
  // b346 asignados-propios: cualquier usuario interno ve SOLO su lista «Asignado a ti» (sin «para», sin otros campos)
  if (op === "meta" && b.mis_asignados && u.r !== "cliente") return fwd("ventas-api", {
    op: "meta",
    mis_asignados: 1,
    actor: u.u,
    permisos: {
      costos: false
    }
  });
  // b345: tabla COMPLETA de permisos = VentasSupabase v19 (Apps Script) para que TODAS las operaciones de ventas-api vayan directo (sin Google)
  const P = PERM_FULL, inL = (k)=>P[k].includes(op);
  let p = false;
  if (inL("lectura")) p = v("cotizaciones") || v("dashboard") || (op === "paraPiquear" || op === "doc") && v("inventario");
  else if (inL("escritura")) p = w("cotizaciones");
  else if (inL("bodega")) p = w("cotizaciones") || w("dashboard") || w("inventario");
  else if (inL("inventario")) p = v("inventario") || v("cotizaciones") || v("dashboard") || v("transfers");
  else if (inL("inventarioW")) p = w("inventario");
  else if (inL("cobro")) p = w("cotizaciones") || w("cobranza");
  else if (inL("admin")) p = esAdmin;
  else if (inL("manufL")) p = v("inventario") || v("dashboard");
  else if (inL("manufW")) p = w("inventario");
  else if (inL("manufA")) p = esAdmin;
  else if (inL("comprasL")) p = v("proveedores") || v("inventario") || op === "po_productos" && v("transfers");
  else if (inL("comprasW")) p = w("proveedores") || op === "po_receive" && w("inventario");
  else if (inL("reportes")) p = v("dashboard");
  else if (inL("cartera")) p = v("cobranza") || v("dashboard");
  else if (inL("carteraW")) p = w("cobranza");
  else if (inL("dash")) p = v("dashboard");
  else if (inL("maestrosCli")) p = v("cobranza") || v("cotizaciones") || v("dashboard");
  else if (inL("maestrosCliW")) p = w("cotizaciones") || w("cobranza");
  else if (inL("maestrosL")) p = v("proveedores") || v("inventario") || v("cotizaciones") || v("dashboard");
  else if (inL("vndW")) p = w("proveedores");
  else if (inL("prodW")) p = w("inventario");
  else if (inL("entrega")) p = w("cotizaciones") || w("inventario") || w("dashboard"); // b353
  else if (inL("conteoMio")) p = true;
  else if (inL("conteoA")) p = esAdmin;
  else if (inL("stockL")) p = v("inventario") || v("transfers");
  else if (inL("stockW")) p = w("inventario") || w("transfers") && (op === "stk_transfer" || op === "stk_cancel");
  else if (inL("etiq")) p = puedeEtiqPortal(u);
  else if (inL("hojaDest")) p = puedeHojaDestPortal(u);
  else if (inL("ticketBodega")) p = u.r !== "cliente" && u.r !== "proveedor" && (u.m || []).includes("~prep.e.ticket_bodega=1"); // b769: ticket de bodega remoto (apagado por defecto); ventas-api lo valida otra vez
  else if (inL("docprint") || inL("docprintL")) p = puedeDocPortal(u); // t1958
  else if (inL("prepick")) p = true; // b583: ventas-api exige ~prep.e.prepick=1
  else if (inL("rp")) p = true; // b592: ventas-api exige ~rp.admin / ~rp.conta / ~rp.ver (nómina de Esteban Ferlito)
  else if (inL("migo")) p = u.r !== "cliente" && u.r !== "proveedor" && (u.m || []).includes("~dash.e.utilidad_real=1"); // t2129u
  else if (inL("hist")) p = true; // b589: ventas-api exige ~hist.e.actas=1 (solo lectura)
  else return {
    ok: false,
    error: "Operación no válida"
  };
  p = decide(u, op, p); // b348-fino: niveles explícitos por módulo (si los hay) mandan sobre la regla de siempre
  if (!p) return {
    ok: false,
    error: "Tu usuario no tiene permiso para esta acción. Pide acceso al administrador."
  };
  if (navDenied(u, "v:" + op)) return {
    ok: false,
    error: "Esta sección está apagada para tu usuario. Pide acceso al administrador."
  };
  /* b591 EFCH t1606u: ~solo.bodega=1 ⇒ nada de OV/OC/cotizaciones/costeo: solo Preparar, Entregar, Recibir packing, conteos, inventario sin precios, transferencias, caja */ if (u.r !== "admin" && (u.m || []).includes("~solo.bodega=1")) {
    if (/^(list|get|refs|so_costos|po_costos|planPagosPropuesta|convertirCotOrden|convertToQuote|crearCotInflow|editarCotCreada|editarOrdenInflow|precot_.*|cot_.*|po_.*)$/.test(op)) return {
      ok: false,
      error: "Tu usuario no tiene acceso a órdenes de venta, compras ni cotizaciones."
    };
    if (op === "doc" && !b.__bod_ok) return db()`select is_quote from app.sales_orders where id::text=${String(b.id || "")} or order_number=${String(b.id || b.numero || "")} limit 1`.then(([s])=>s && !s.is_quote ? ventasBodega(b, u, op) : {
        ok: false,
        error: "Tu usuario no tiene acceso a cotizaciones."
      });
  }
  // b546 EFCH t1359u: «Términos de pago» de la cotización = interruptor por usuario cot.e.terminos (Usuarios → Cotizaciones). Admin incluido (no NAV_MASTER).
  if (op === "planPagosPropuesta" && !(u.r === "admin" && NAV_MASTER.includes(String(u.u || "").trim().toUpperCase())) && (u.r === "admin" ? (u.m || []).includes("~cot.e.terminos=0") : !(u.m || []).includes("~cot.e.terminos=1"))) return {
    ok: false,
    error: "«Términos de pago» está apagado para tu usuario. Pide acceso al administrador."
  };
  // t2048u/t2049u: «Convertir en cotización» — interruptor por usuario ov.e.convertir, apagado por defecto (también admin).
  if (op === "convertToQuote" && !(u.m || []).includes("~ov.e.convertir=1")) return {
    ok: false,
    error: "«Convertir en cotización» está apagado para tu usuario. Pide acceso al administrador."
  };
  // t2208u MD-45: «Crear PO de OV» — interruptor por usuario ov.e.crear_po, apagado por defecto (también admin).
  if (op === "po_from_so" && !(u.m || []).includes("~ov.e.crear_po=1")) return {
    ok: false,
    error: "«Crear PO de OV» está apagado para tu usuario. El interruptor está en Usuarios."
  };
  const body = {};
  for (const k of Object.keys(b))if (![
    "action",
    "user",
    "pin",
    "token",
    "session",
    "t",
    "actor",
    "permisos"
  ].includes(k)) body[k] = b[k];
  body.op = op;
  body.actor = u.u;
  if (inL("docprint") || inL("docprintL")) {
    for (const k of [
      "url",
      "cmd",
      "shell",
      "cups_queue",
      "lp",
      "argv",
      "printer",
      "destination",
      "queue",
      "labels",
      "pdf_path"
    ])delete body[k];
  }
  if (inL("etiq")) {
    for (const k of [
      "url",
      "cmd",
      "shell",
      "cups_queue",
      "lp",
      "argv",
      "printer",
      "destination",
      "labels"
    ])delete body[k];
  }
  if (inL("ticketBodega")) {
    for (const k of [
      "url",
      "cmd",
      "shell",
      "cups_queue",
      "lp",
      "argv",
      "printer",
      "destination",
      "labels",
      "foto_png",
      "qr",
      "twin_turbo_roll",
      "roll",
      "printerName"
    ])delete body[k];
  }
  if (inL("hojaDest")) {
    for (const k of [
      "url",
      "cmd",
      "shell",
      "cups_queue",
      "lp",
      "argv",
      "printer",
      "destination",
      "labels",
      "labelXml",
      "printParamsXml",
      "twin_turbo_roll",
      "roll",
      "printerName"
    ])delete body[k];
  }
  body.permisos = {
    costos: esAdmin || flag(u, "costos"),
    hallazgo: permSub(u, "co.e.hallazgo")
  };
  body.es_admin = esAdmin; // r504: lo decide el servidor (sesión), nunca el navegador
  return guardSub(u, op, b, db()).then((ge)=>ge ? {
      ok: false,
      error: ge
    } : fwd("ventas-api", body).then((r)=>{
      if (r && r.productos && !body.permisos.costos) r.productos.forEach((x)=>delete x.unit_cost);
      if (inL("migo")) return r; // t2129u: solo quien tiene el interruptor; ventas-api lo valida otra vez
      if (inL("rp")) return r; // b592: rol de pagos propio/admin; montos NO se filtran (el permiso lo aplica ventas-api)
      filtrarCampos(u, r);
      filtrarSub(u, op, b, r); // b350-sub // b348: precios / costos / saldos según el usuario (servidor)
      if (r && !LECT_ALL.includes(op)) r._escritura = true; // el portal invalida su caché local
      return r;
    }));
}
async function banco(b, u) {
  const esAdmin = u.r === "admin", ver = esAdmin || u.m.includes("banco") || u.m.includes("banco+"), esc = esAdmin || u.m.includes("banco+");
  const op = String(b.op || "");
  const lectura = [
    "notice_list",
    "list",
    "open_items",
    "rules",
    "dryrun",
    "backtest",
    "audit"
  ], escritura = [
    "import",
    "confirm",
    "edit",
    "rematch",
    "rule_save",
    "undo",
    "reassign"
  ];
  if (!ver || u.r === "cliente") return {
    ok: false,
    error: "Sin permiso para este módulo"
  };
  if (escritura.includes(op) && !esc) return {
    ok: false,
    error: "Tu usuario puede ver Banco pero no registrar pagos."
  };
  if (!lectura.includes(op) && !escritura.includes(op)) return {
    ok: false,
    error: "Operación no válida"
  };
  if (navDenied(u, "v:banco")) return {
    ok: false,
    error: "Esta sección está apagada para tu usuario."
  };
  const body = {};
  for (const k of Object.keys(b))if (![
    "action",
    "user",
    "pin",
    "token",
    "session",
    "t",
    "actor"
  ].includes(k)) body[k] = b[k];
  body.op = op;
  body.actor = u.u;
  return fwd("banco-api", body);
}
async function inventario(u) {
  const esAdmin = u.r === "admin", esCliente = u.r === "cliente";
  if (!(esAdmin || (esCliente ? u.m.includes("inventario") || u.m.includes("inventario+") || u.m.includes("cotizaciones") || u.m.includes("cotizaciones+") || nivel(u, "ventas") >= 1 /* r508: clientes con Cotizaciones=Ver piden cotización desde el catálogo */  : decide(u, "getInventario", u.m.includes("inventario") || u.m.includes("inventario+"))))) return {
    ok: false,
    error: "Sin permiso para este módulo"
  }; // b348-inv
  const verPrecio = !esCliente && flag(u, "precios") && permSub(u, "inv.precios"), verCosto = !esCliente && (esAdmin || explicitos(u.m).f.costos === true) && permSub(u, "inv.costos"); // b350-sub
  const r = await fwd("inv-api", {
    op: "getInventario",
    actor: u.u
  });
  if (!r.ok) throw new Error(r.error || "inv-api");
  const cats = {}, marcas = {}, bodegas = {};
  const items = (r.items || []).map((x)=>{
    const it = {
      productId: x.productId,
      sku: x.sku || "",
      nombre: x.nombre || "",
      codigo: x.codigo || "",
      categoria: x.categoria || "",
      marca: x.marca || "",
      extra: x.extra || "",
      stock: x.stock || 0,
      ubicaciones: x.ubicaciones || "",
      img: x.img || ""
    };
    if (x.codigos && x.codigos.length) it.codigos = x.codigos; // b345
    if (x.stockPor) {
      it.stockPor = x.stockPor;
      Object.keys(x.stockPor).forEach((b)=>bodegas[b] = 1);
    }
    if (x.bom) {
      it.bom = 1;
      it.armablePor = x.armablePor || {};
    }
    if (!esCliente) {
      if (verPrecio) it.precio = x.precio || 0; // b348-precio
      if (x.ped_q) it.enPedido = {
        q: x.ped_q,
        pos: x.ped_pos || []
      };
      if (x.v90 != null || x.v365 != null) {
        it.v90 = x.v90 || 0;
        it.v180 = x.v180 || 0;
        it.v365 = x.v365 || 0;
        it.ultimaVenta = x.ultimaVenta || "";
      }
    }
    if (verCosto) {
      it.costo = x.costo || 0;
      if (it.precio > 0 && it.costo > 0) {
        it.margen = mcRound((it.precio - it.costo) * 100) / 100;
        it.margenPct = Math.round((it.precio - it.costo) / it.precio * 1000) / 10;
      }
    }
    if (it.categoria) cats[it.categoria] = true;
    if (it.marca) marcas[it.marca] = true;
    return it;
  });
  items.sort((a, b)=>a.nombre < b.nombre ? -1 : 1);
  const bod = Object.keys(bodegas).sort((a, b)=>(/principal/i.test(a) ? 0 : 1) - (/principal/i.test(b) ? 0 : 1) || a.localeCompare(b));
  return {
    ok: true,
    items,
    esAdmin,
    esCliente,
    categorias: Object.keys(cats).sort(),
    marcas: Object.keys(marcas).sort(),
    bodegas: bod,
    fuente: "supabase-directo",
    actualizado: r.refreshed_at || ""
  };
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
  if (req.method !== "POST") return out({
    ok: false,
    error: "método"
  }, 405);
  try {
    const b = await req.json().catch(()=>({}));
    {
      const kr = await kycPublic(b, db(), (req.headers.get("x-forwarded-for") || "").split(",")[0].trim());
      if (kr) return out(kr);
    }
    {
      const pr = await usuariosPublic(b, db(), {
        b64u,
        pbkdf2,
        hmacFp,
        ITER
      });
      if (pr) return out(pr);
    }
    {
      /* b707 t2073u: «Crear cuenta» público (interruptor global app.settings signup_publico) */ const sr = await signupPublic(b, db(), {
        b64u,
        pbkdf2,
        hmacFp,
        ITER
      }, (req.headers.get("x-forwarded-for") || "").split(",")[0].trim(), req.headers.get("user-agent") || "");
      if (sr) return out(sr);
    }
    // Revocación (solo servidor-a-servidor desde AdminAPI)
    if (b.action === "revoke") {
      if (req.headers.get("x-sheets-secret") !== SECRET) return out({
        ok: false
      }, 403);
      await db()`insert into app.portal_revocations(nombre, at) values (${String(b.nombre || "*").slice(0, 80)}, now())`;
      return out({
        ok: true
      });
    }
    if (b.action === "users_sync") {
      if (req.headers.get("x-sheets-secret") !== SECRET) return out({
        ok: false
      }, 403);
      const L = Array.isArray(b.usuarios) ? b.usuarios.slice(0, 500) : [];
      let n = 0;
      for (const x of L){
        const nombre = String(x.nombre || "").trim().slice(0, 80);
        if (!nombre) continue;
        {
          const [pz] = await db()`select (select origen from app.portal_users where lower(nombre)=lower(${nombre})) o, exists(select 1 from app.portal_perm_log where lower(nombre)=lower(${nombre}) and accion='eliminar') del`;
          if (pz.o === "portal" || pz.del) continue;
        }
        const rol = String(x.rol || "").trim();
        if (![
          "admin",
          "usuario",
          "cliente",
          "bodega"
        ].includes(rol) && !rol) continue;
        const mods = (Array.isArray(x.modulos) ? x.modulos : String(x.modulos || "").split(",")).map((m)=>String(m).trim()).filter(Boolean).slice(0, 60);
        let h = null, sl = null, fp = null;
        if (x.pin != null && String(x.pin) !== "") {
          fp = await hmacFp(nombre.toLowerCase() + "\u0000" + String(x.pin));
          const [ya] = await db()`select pin_fp from app.portal_users where nombre=${nombre}`;
          if (!ya || ya.pin_fp !== fp) {
            const salt = crypto.getRandomValues(new Uint8Array(16));
            h = b64u(await pbkdf2(String(x.pin), salt, ITER));
            sl = b64u(salt);
          }
        }
        const perfil = {
          empresa: String((x.perfil || {}).empresa || "").slice(0, 160),
          master: !!(x.perfil || {}).master,
          aprobado: !!(x.perfil || {}).aprobado,
          vinculada: (x.perfil || {}).vinculada !== false
        };
        await db()`insert into app.portal_users ${db()({
          nombre,
          email: x.email ? String(x.email).slice(0, 120) : null,
          rol,
          modulos: mods,
          pin_hash: h,
          pin_salt: sl,
          pin_iter: ITER,
          activo: x.activo !== false,
          origen: "hoja",
          perfil: db().json(perfil),
          pin_fp: fp,
          updated_at: new Date()
        })}
          on conflict (nombre) do update set email=excluded.email, rol=excluded.rol, modulos=excluded.modulos, activo=excluded.activo, updated_at=now(), origen=excluded.origen, perfil=excluded.perfil, pin_fp=coalesce(excluded.pin_fp, app.portal_users.pin_fp),
            pin_hash=coalesce(excluded.pin_hash, app.portal_users.pin_hash), pin_salt=case when excluded.pin_hash is null then app.portal_users.pin_salt else excluded.pin_salt end, pin_iter=excluded.pin_iter`;
        n++;
      }
      if (b.desactivar_resto === true) await db()`update app.portal_users set activo=false, origen='borrado' where coalesce(origen,'')<>'portal' /*b348-sync2*/ and nombre <> all(${L.map((x)=>String(x.nombre || "").trim())})`;
      return out({
        ok: true,
        n
      });
    }
    if (b.action === "precot_sync") {
      if (req.headers.get("x-sheets-secret") !== SECRET) return out({
        ok: false
      }, 403);
      const L = (Array.isArray(b.filas) ? b.filas : []).slice(0, 20000).filter((x)=>parseInt(x.fila, 10) >= 2).map((x)=>({
          fila: parseInt(x.fila, 10),
          fecha: String(x.fecha || "").slice(0, 20),
          usuario: String(x.usuario || "").slice(0, 120),
          empresa: String(x.empresa || "").slice(0, 200),
          contacto: String(x.contacto || "").slice(0, 200),
          n: parseInt(x.n, 10) || 0,
          estado: String(x.estado || "").slice(0, 40),
          inflow_num: String(x.inflowNum || "").slice(0, 60),
          num_ov: String(x.numOV || "").slice(0, 60),
          synced_at: new Date()
        }));
      await db().begin(async (t)=>{
        await t`delete from app.precots`;
        for(let i = 0; i < L.length; i += 500)await t`insert into app.precots ${t(L.slice(i, i + 500))}`;
      });
      return out({
        ok: true,
        n: L.length
      });
    }
    if (b.action === "login_alt_status") return out({
      ok: true,
      on: altOn(String(b.user || ""))
    }); // b262: solo dice si el login alterno aplica a ese nombre
    if (b.action === "login" || b.action === "sbToken") {
      const nombre = String(b.user || "").trim().slice(0, 80), pin = String(b.pin || "");
      if (!pin) return out({
        ok: false,
        error: "Falta el PIN"
      }, 400); // r511-rt: sin PIN no se consulta ni se cuenta intento
      if (b.action === "login" && !altOn(nombre) && b.v2 !== true) return out({
        ok: false,
        error: "Login alterno apagado"
      }, 403);
      const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60);
      const log = (ok, motivo)=>db()`insert into app.portal_login_log(nombre, ok, motivo, ip) values (${nombre}, ${ok}, ${motivo}, ${ip})`;
      const [x] = await db()`select * from app.portal_users where lower(nombre)=lower(${nombre})`;
      if (!x || !x.activo || !x.pin_hash) {
        await log(false, "usuario");
        return out({
          ok: false,
          error: "Usuario o PIN incorrecto"
        }, 401);
      }
      if (x.bloqueado_hasta && new Date(x.bloqueado_hasta) > new Date()) {
        await log(false, "bloqueado");
        return out({
          ok: false,
          error: "Demasiados intentos. Espera unos minutos."
        }, 429);
      }
      const good = eq(await pbkdf2(pin, unb64u(x.pin_salt), x.pin_iter || ITER), unb64u(x.pin_hash));
      if (!good) {
        const n = x.intentos + 1;
        await db()`update app.portal_users set intentos=${n >= MAX_INT ? 0 : n}, bloqueado_hasta=${n >= MAX_INT ? new Date(Date.now() + BLOQ_MIN * 60e3) : null} where nombre=${x.nombre}`;
        await log(false, "pin");
        return out({
          ok: false,
          error: "Usuario o PIN incorrecto"
        }, 401);
      }
      await db()`update app.portal_users set intentos=0, bloqueado_hasta=null, ultimo_login=now() where nombre=${x.nombre}`;
      await log(true, "ok");
      const rt = b.rt === true ? await rtNew(x.nombre, null, null, req) : undefined; // r511-rt
      const iat = Math.floor(Date.now() / 1000);
      const t = await sign({
        v: 1,
        u: x.nombre,
        r: x.rol,
        m: x.modulos || [],
        iat,
        exp: iat + 900
      });
      return out({
        ok: true,
        t,
        sbt: t,
        rt,
        exp: iat + 900,
        perfil: {
          ...x.perfil || {},
          nombre: x.nombre,
          rol: x.rol,
          modulos: x.modulos || []
        }
      });
    }
    /* r511-rt: renovación silenciosa sin PIN */ if (b.action === "rt_refresh" || b.action === "rt_issue" || b.action === "rt_revoke") {
      const no = (sb, st = 401)=>out({
          ok: false,
          auth: false,
          sb
        }, st);
      if (b.action === "rt_revoke") {
        if (b.rt) {
          const [r] = await db()`select fam from app.portal_refresh where hash=${await rtHash(b.rt)}`;
          if (r) await rtRevocarFam(r.fam, "logout");
        }
        return out({
          ok: true
        });
      }
      let nombre = "", fam = null, famCreado = null, row = null;
      if (b.action === "rt_issue") {
        const u1 = await verify(b.t);
        if (!u1 || u1.imp) return no("token");
        nombre = u1.u;
        const [rv1] = await db()`select extract(epoch from max(at))::float x from app.portal_revocations where nombre in (${nombre}, '*')`;
        if (rv1?.x && rv1.x >= u1.iat) return no("revocado");
      } else {
        if (!b.rt) return no("rt");
        [row] = await db()`select *, extract(epoch from now()-rotado)::float edad from app.portal_refresh where hash=${await rtHash(b.rt)}`;
        if (!row) return no("rt");
        if (row.revocado) return no("rt_revocado");
        if (row.rotado && row.edad > RT_GRACIA_S) {
          await rtRevocarFam(row.fam, "reuso");
          return no("rt_reuso");
        }
        if (new Date(row.expira) < new Date() || new Date(row.fam_creado) < new Date(Date.now() - RT_MAX_DIAS * 864e5)) return no("rt_vencido");
        nombre = row.nombre;
        fam = row.fam;
        famCreado = row.fam_creado;
        const [rv2] = await db()`select max(at) x from app.portal_revocations where nombre in (${nombre}, '*')`;
        if (rv2?.x && new Date(rv2.x) >= new Date(famCreado)) {
          await rtRevocarFam(fam, "revocado");
          return no("revocado");
        }
      }
      const [x] = await db()`select * from app.portal_users where nombre=${nombre}`;
      if (!x || !x.activo) {
        if (fam) await rtRevocarFam(fam, "inactivo");
        return no("revocado");
      }
      let rt;
      if (row && row.rotado) rt = undefined; // otra pestaña ya rotó hace < 60 s: solo token de acceso, se conserva el rt nuevo
      else if (row) {
        const [ok1] = await db()`update app.portal_refresh set rotado=now(), usado=now() where id=${row.id} and rotado is null returning id`;
        rt = ok1 ? await rtNew(nombre, fam, famCreado, req) : undefined;
      } else rt = await rtNew(nombre, null, null, req);
      const iat = Math.floor(Date.now() / 1000);
      return out({
        ok: true,
        t: await sign({
          v: 1,
          u: x.nombre,
          r: x.rol,
          m: x.modulos || [],
          iat,
          exp: iat + 900,
          is: iat
        }),
        rt,
        exp: iat + 900,
        perfil: {
          ...x.perfil || {},
          nombre: x.nombre,
          rol: x.rol,
          modulos: x.modulos || []
        }
      });
    }
    if (b.action === "refresh") {
      const u0 = await verify(b.t);
      if (!u0) return out({
        ok: false,
        auth: false
      }, 401);
      if (!altOn(u0.u)) return out({
        ok: false,
        error: "Login alterno apagado"
      }, 403);
      if (u0.imp) return out({
        ok: false,
        auth: false,
        sb: "imp"
      }, 401); // b354-imp: una sesión «Entrar como» no se renueva por aquí
      const [rv0] = await db()`select extract(epoch from max(at))::float x from app.portal_revocations where nombre in (${u0.u}, '*')`;
      if (rv0?.x && rv0.x >= u0.iat) return out({
        ok: false,
        auth: false,
        sb: "revocado"
      }, 401);
      const [x] = await db()`select * from app.portal_users where nombre=${u0.u} and activo`;
      if (!x) return out({
        ok: false,
        auth: false
      }, 401);
      const iat = Math.floor(Date.now() / 1000);
      return out({
        ok: true,
        t: await sign({
          v: 1,
          u: x.nombre,
          r: x.rol,
          m: x.modulos || [],
          iat,
          exp: iat + 900
        }),
        exp: iat + 900,
        perfil: {
          ...x.perfil || {},
          nombre: x.nombre,
          rol: x.rol,
          modulos: x.modulos || []
        }
      });
    }
    const u = await verify(b.t);
    if (!u) return out({
      ok: false,
      auth: false,
      sb: "token"
    }, 401);
    const [rv] = await db()`select extract(epoch from max(at))::float x from app.portal_revocations where nombre in (${u.u}, '*')`;
    if (rv?.x && rv.x >= u.iat) return out({
      ok: false,
      auth: false,
      sb: "revocado"
    }, 401);
    {
      const [lv] = u.pvw ? [
        {
          nombre: u.u,
          rol: String(u.pvw.r || ""),
          modulos: u.pvw.m || [],
          activo: !!u.imp,
          demo: false
        }
      ] : await db()`select nombre, rol, modulos, activo, coalesce((perfil->>'demo')::boolean,false) demo, coalesce((perfil->>'aprobado')::boolean,false) aprobado from app.portal_users where lower(nombre)=lower(${u.u})`;
      if (!lv || !lv.activo) return out({
        ok: false,
        auth: false,
        sb: "revocado"
      }, 401);
      u.r = lv.rol;
      u.m = lv.modulos || [];
      u.pv = permPv(lv);
      /* r509 PORTAL PROVEEDOR: cerrojo duro. Un proveedor solo puede usar action "proveedor" (solo lectura, filtrado por su vendor_id),
         su perfil (usr_me), renovar sesión y cerrar «Entrar como». Todo lo demás se rechaza ANTES de cualquier otra lógica. */ if (lv.rol === "proveedor" && !/^(proveedor|usr_me|whoami|sb_renew|imp_refresh|imp_end|deleteMyAccount|signup_estado)$/.test(String(b.action || ""))) return out({
        ok: false,
        error: "No disponible en el portal de proveedores.",
        _pv: u.pv
      }); // 200 + ok:false: el portal no reintenta ni cae a otro backend
      /* b707 t2073u: cliente SIN aprobar (p. ej. auto-registro pendiente) = solo catálogo/stock de Minecore, su perfil, su sesión y borrar su cuenta.
         Nada de su organización (órdenes, facturas, estado de cuenta, cotizaciones, proyectos, consignación…) hasta que lo aprueben. */ if (lv.rol === "cliente" && !u.pvw && !lv.aprobado && !lv.demo) {
        const k0 = String(b.action || "");
        if (k0 === "notificaciones") return out({
          ok: true,
          items: [],
          pendiente: true,
          _pv: u.pv
        });
        if (!/^(usr_me|whoami|sb_renew|imp_refresh|imp_end|deleteMyAccount|getInventario|signup_estado)$/.test(k0)) return out({
          ok: false,
          pendiente: true,
          error: "Tu cuenta está pendiente de aprobación. Por ahora puedes ver el catálogo de Minecore.",
          _pv: u.pv
        });
      }
      /* b426 cuenta DEMO (revisión Apple/Google): solo lectura, aislada; escrituras simuladas, nunca llegan a inFlow/ventas-api */ if (lv.demo) {
        u.demo = true;
        const k = String(b.action || ""), op = String(b.op || "");
        if (k === "deleteMyAccount") return out({
          ok: true,
          demo: true,
          alias: "demo"
        });
        /* b427: datos fijos de demostración (no existen en la base) */ if (k === "cli_estado") return out({
          ok: true,
          fuente: "supabase",
          empresa: "DEMO MINERA APPLE S.A.",
          ordenes: DEMO.ordenes,
          demo: true
        });
        if (k === "misCotizaciones") return out({
          ok: true,
          solicitudes: DEMO.sols,
          demo: true
        });
        if (k === "miOrden") {
          const L = DEMO.lines[String(b.ov || "")];
          return out(L ? {
            ok: true,
            lines: L,
            demo: true
          } : {
            ok: false,
            error: "Orden no encontrada"
          });
        }
        if (k === "miEstadoCuentaPdf") return out({
          ok: true,
          b64: DEMO.pdf,
          filename: "Estado_de_cuenta_DEMO.pdf",
          demo: true
        });
        if (k === "cli_recibidos") return out({
          ok: true,
          recibidos: [],
          demo: true
        });
        if (/^(enviarCarrito|aprobarCotCliente|rechazarCotCliente|solicitarEdc)$/.test(k)) return out({
          ok: true,
          demo: true,
          msg: "Cuenta de demostración: acción simulada, no se guardan cambios."
        });
        const kk = k === "ventas" || k === "inventario" || k === "inv" ? op : k;
        const lect = /^(list|get|meta|doc|picklist|refs|categorias|catalogos|productos|attachmentUrl|getInventario|whoami|pdf_tmp|usr_me|notificaciones|cli_recibidos|ent_list|ent_get|sb_renew|cli_estado)$/.test(kk) || /(_list|_get|_buscar|_catalogos|_productos|_data)$/.test(kk) || k === "notificaciones" || k === "usr_me" || k === "whoami" || k === "pdf_tmp" || k === "sb_renew";
        if (!lect) return out({
          ok: false,
          demo: true,
          error: "Cuenta de demostración: acción simulada, no se guardan cambios."
        });
      }
    }
    /* b372 renew */ if (b.action === "sb_renew" && !u.imp) {
      const iat = Math.floor(Date.now() / 1000), is = u.is || u.iat;
      if (iat - is > 12 * 3600) return out({
        ok: false,
        auth: false,
        sb: "sesion_fin"
      }, 401);
      return out({
        ok: true,
        t: await sign({
          v: 1,
          u: u.u,
          r: u.r,
          m: u.m || [],
          iat,
          exp: iat + 900,
          is
        }),
        exp: iat + 900
      });
    }
    {
      const ga = u.r === "proveedor" ? null : gateAction(u, b); // r509: proveedor ya pasó su cerrojo propio
      if (ga) return out({
        ok: false,
        error: ga,
        _pv: u.pv
      });
    }
    {
      // Todo lo que no sea lectura queda en app.portal_perm_log como «EFCH como X».
      if (b.action === "preview_start") {
        // r515 EFCH: «Vista previa» de una invitación aún no canjeada o de un proveedor/organización. Mismo token y mismo alcance del servidor que «Viendo como», solo lectura.
        if (u.imp || u.r !== "admin" || !NAV_MASTER.includes(String(u.u).trim().toUpperCase())) return out({
          ok: false,
          error: "Solo EFCH puede usar la vista previa"
        }, 403);
        let r = "", m = [], emp = "", vid = "", et = "";
        let exacto = false;
        if (b.usuario) {
          const [x] = await db()`select nombre, rol, modulos, perfil, activo from app.portal_users where lower(nombre)=lower(${String(b.usuario).slice(0, 80)})`;
          if (!x || !x.activo) return out({
            ok: false,
            error: "Usuario no existe o está inactivo"
          });
          if (x.rol === "proveedor" && !x.perfil?.aprobado) return out({
            ok: false,
            error: "Ese proveedor aún no está aprobado"
          });
          r = x.rol;
          m = x.modulos || [];
          emp = String(x.perfil?.empresa || "");
          vid = String(x.perfil?.vendor_id || "");
          et = "usuario " + x.nombre;
          exacto = true;
        } else if (b.token) {
          const [v] = await db()`select * from app.portal_invites where token=${String(b.token).slice(0, 60)} and not revocada`;
          if (!v) return out({
            ok: false,
            error: "Invitación no existe o fue revocada"
          });
          r = v.rol;
          m = v.modulos || [];
          emp = v.empresa || "";
          vid = v.vendor_id ? String(v.vendor_id) : "";
          et = "invitación " + String(v.token).slice(0, 6);
        } else if (b.vendor_id) {
          r = "proveedor";
          vid = String(b.vendor_id);
          m = b.modulos || [];
          et = "proveedor";
        } else if (b.empresa) {
          r = "cliente";
          emp = String(b.empresa).slice(0, 160);
          m = Array.isArray(b.modulos) ? b.modulos : String(b.modulos || "ventas").split(",");
          et = "organización";
        } else return out({
          ok: false,
          error: "Falta la invitación, el proveedor o la organización"
        });
        let label = emp;
        if (r === "proveedor") {
          const [vv] = /^[0-9a-f-]{36}$/i.test(vid) ? await db()`select id::text id, name from app.vendors where id=${vid}::uuid` : [];
          if (!vv) return out({
            ok: false,
            error: "Proveedor no existe"
          });
          label = String(vv.name).trim();
          emp = label;
          if (!exacto) m = provLimpiarMods(m);
        } else if (r === "cliente") {
          const [c] = emp ? await db()`select 1 from app.customers where lower(trim(name))=lower(${emp}) limit 1` : [];
          if (!c) return out({
            ok: false,
            error: "Organización no existe en clientes"
          });
        } else if (r === "admin") return out({
          ok: false,
          error: "Vista previa no disponible para administradores"
        });
        else label = label || "rol " + r;
        const nom = ("Vista previa · " + (b.usuario && exacto ? String(b.usuario).trim() + " · " : "") + label).slice(0, 80);
        const iat = Math.floor(Date.now() / 1000);
        const t = await sign({
          v: 1,
          u: nom,
          r,
          m,
          iat,
          exp: iat + 900,
          imp: u.u,
          is: iat,
          pvw: {
            r,
            vid,
            emp,
            m
          }
        });
        await db()`insert into app.portal_perm_log(actor,nombre,accion,despues) values (${u.u}, ${nom}, 'vista_previa_inicio', ${db().json({
          fuente: et,
          rol: r,
          vendor_id: vid || null,
          empresa: emp || null
        })})`;
        return out({
          ok: true,
          t,
          exp: iat + 900,
          preview: true,
          perfil: {
            nombre: nom,
            rol: r,
            modulos: m,
            empresa: emp,
            vendor_id: vid || undefined,
            aprobado: true,
            master: false,
            vinculada: true,
            preview: true
          }
        });
      }
      if (b.action === "imp_start") {
        if (u.imp || u.r !== "admin" || !NAV_MASTER.includes(String(u.u).trim().toUpperCase())) return out({
          ok: false,
          error: "Solo EFCH puede entrar como otro usuario"
        }, 403);
        const [x] = await db()`select nombre, rol, modulos, perfil, activo from app.portal_users where lower(nombre)=lower(${String(b.nombre || "")})`;
        if (!x || !x.activo) return out({
          ok: false,
          error: "Usuario no existe o está inactivo"
        });
        if (String(x.nombre).toUpperCase() === String(u.u).toUpperCase()) return out({
          ok: false,
          error: "Ya eres este usuario"
        });
        const iat = Math.floor(Date.now() / 1000);
        const t = await sign({
          v: 1,
          u: x.nombre,
          r: x.rol,
          m: x.modulos || [],
          iat,
          exp: iat + 900,
          imp: u.u,
          is: iat
        });
        await db()`insert into app.portal_perm_log(actor,nombre,accion) values (${u.u}, ${x.nombre}, 'impersonar_inicio')`;
        return out({
          ok: true,
          t,
          exp: iat + 900,
          perfil: {
            ...x.perfil || {},
            nombre: x.nombre,
            rol: x.rol,
            modulos: x.modulos || [],
            empresa: (x.perfil || {}).empresa || ""
          }
        });
      }
      if (u.imp) {
        const [im] = await db()`select rol, activo from app.portal_users where lower(nombre)=lower(${u.imp})`;
        if (!im || !im.activo || im.rol !== "admin" || !NAV_MASTER.includes(String(u.imp).trim().toUpperCase())) return out({
          ok: false,
          auth: false,
          sb: "revocado"
        }, 401);
        if (b.action === "imp_refresh") {
          if (Date.now() / 1000 - (u.is || 0) > 4 * 3600) return out({
            ok: false,
            auth: false,
            sb: "imp_fin"
          }, 401);
          const iat = Math.floor(Date.now() / 1000);
          return out({
            ok: true,
            t: await sign({
              v: 1,
              u: u.u,
              r: u.r,
              m: u.m || [],
              iat,
              exp: iat + 900,
              imp: u.imp,
              is: u.is,
              pvw: u.pvw
            }),
            exp: iat + 900
          });
        }
        if (b.action === "imp_end") {
          await db()`insert into app.portal_perm_log(actor,nombre,accion) values (${u.imp}, ${u.u}, 'impersonar_fin')`;
          return out({
            ok: true
          });
        }
        if (/^(listUsers|saveUser|deleteUser|createInvite|revokeInvite|permLog)$/.test(String(b.action))) return out({
          ok: false,
          error: "No disponible en «Entrar como»"
        });
        if (u.pvw && (b.action === "usr_me" || b.action === "whoami" && u.r !== "proveedor")) return out({
          ok: true,
          preview: true,
          perfil: {
            nombre: u.u,
            rol: u.r,
            modulos: u.m || [],
            empresa: u.pvw.emp || "",
            aprobado: true,
            master: false,
            vinculada: true,
            preview: true
          },
          usuario: {
            nombre: u.u,
            rol: u.r,
            modulos: u.m || [],
            empresa: u.pvw.emp || ""
          }
        });
        const op = String(b.op || ""), k = op || String(b.action || "");
        const lect = /^(packing_actas|historial_list|acta_datos|list|get|meta|doc|picklist|boxcontent|refs|categorias|catalogos|clientes|productos|attachmentUrl|paraPiquear|prepick_costeos|prepick_list|prepick_dividir|getInventario|whoami|pdf_tmp|usr_me|notificaciones|precot_bandeja|rep|cli_nombres|team_list|listInvites|invitePeek|cli_recibidos|ent_list|ent_get|reconcile|outbox)$/.test(k) || /^(cli_rep|cli_docs|cli_doc_url|cli_tablero|cli_proyectos)$/.test(k) || /(_list|_get|_buscar|_catalogos|_zonas|_usuarios|_reasons|_pendientes|_vendors|_productos|_cartera|_config|_data)$/.test(k) || /^dash_/.test(k);
        if (u.pvw && !lect && !(u.r === "proveedor" && b.action === "proveedor")) return out({
          ok: false,
          error: "Vista previa: solo lectura"
        }); // r515 (proveedorApi ya es solo lectura)
        if (!lect) await db()`insert into app.portal_perm_log(actor,nombre,accion,despues) values (${u.imp + " como " + u.u}, ${u.u}, ${String(b.action) + (op ? ":" + op : "")}, ${db().json({
          id: b.id ?? (b.orden && b.orden.id) ?? null
        })})`.catch(()=>null);
      }
    }
    if (u.r === "proveedor") {
      /* b707: estado del auto-registro y «Eliminar mi cuenta» (Apple 5.1.1(v)) también para proveedores */ if (b.action === "signup_estado" || b.action === "deleteMyAccount") {
        const H5 = {
          NAV_MASTER,
          b64u,
          pbkdf2,
          hmacFp,
          ITER
        };
        const ur = await signupPriv(b, db(), u, H5) || await usuariosPriv(b, db(), u, H5);
        return out({
          ...ur || {
            ok: false
          },
          _pv: u.pv
        });
      }
      /* r509: respuesta propia, nunca pasa por la lógica interna ni la de clientes */ if (b.action === "usr_me") {
        const ur = await usuariosPriv(b, db(), u, {
          NAV_MASTER,
          b64u,
          pbkdf2,
          hmacFp,
          ITER
        });
        ur._pv = u.pv;
        return out(ur);
      }
      if (b.action === "proveedor" && b.op === "adm") {
        const ra = await provAdm(b, u, db(), fwd);
        ra._pv = u.pv;
        return out(ra);
      }
      if (b.action === "proveedor" && b.op === "prov_rep") {
        const o = await __provOrg(db(), u);
        if (o.error) return out({
          ok: false,
          error: o.error,
          _pv: u.pv
        });
        const rr = await __repScoped("prov", {
          ids: [
            o.vid
          ],
          nombre: o.nombre
        }, {
          per: b.per,
          ref: b.ref,
          tipo: "completo",
          link: false
        }, u.imp ? u.imp + " como " + u.u : u.u, fwd);
        rr._pv = u.pv;
        return out(rr);
      }
      if (b.action === "proveedor" && b.op === "reporte") {
        const rr = await provReporte(b, u, db(), fwd);
        rr._pv = u.pv;
        return out(rr);
      }
      const pr = await proveedorApi(b.action === "whoami" ? {
        op: "whoami"
      } : b, u, db());
      delete pr.status;
      pr._pv = u.pv;
      return out(limpiarProv(pr));
    }
    let r;
    {
      const sp = await signupPriv(b, db(), u, {
        NAV_MASTER,
        b64u,
        pbkdf2,
        hmacFp,
        ITER
      }); // b707
      if (sp) {
        sp._pv = u.pv;
        return out(sp);
      }
      const ur = await usuariosPriv(b, db(), u, {
        NAV_MASTER,
        b64u,
        pbkdf2,
        hmacFp,
        ITER
      });
      if (ur) {
        ur._pv = u.pv;
        return out(ur);
      }
    }
    if (b.action === "proyectos_adm") {
      if (u.r !== "admin") return out({
        ok: false,
        error: "Proyectos es solo para administración",
        status: 403
      }, 403);
      const R = await db()`select p.id::text id, p.nombre, p.customer_id::text customer_id, c.name cliente, p.creado_por, coalesce(p.origen,'minecore') origen, p.creado_org,
          p.created_at::text creado, p.updated_at::text actualizado, p.actualizado_por, p.data->>'metros' metros, p.data->'cli'->>'mina' mina, jsonb_array_length(coalesce(p.data->'maquinas','[]'::jsonb)) maquinas, p.data->'cli' cli
        from app.planes_consumo p left join app.customers c on c.id = p.customer_id where p.customer_id is not null and not coalesce(p.ejemplo,false) order by p.created_at desc limit 1000`;
      return out({
        ok: true,
        proyectos: R
      });
    }
    /* r581 EFCH t1338u: Recibir packing list — quien tenga Proveedores (ver: lista; escribir: guardar conteo). Sin acceso a costos. */ if (b.action === "packing") {
      const mods = u.m || [], adm = u.r === "admin";
      const op = String(b.op || "");
      if (![
        "packing_list",
        "packing_get",
        "packing_guardar",
        "packing_actas",
        "packing_acta_url",
        "packing_acta_firmar"
      ].includes(op)) return out({
        ok: false,
        error: "Operación no válida"
      });
      /* r582: además de Proveedores, la recepción de bodega (~oc.e.recibir=1, p. ej. Oswal) habilita contar/firmar */ const rec = mods.includes("~oc.e.recibir=1");
      const okp = adm || (op === "packing_guardar" || op === "packing_acta_firmar" ? mods.includes("proveedores+") || rec : mods.includes("proveedores") || mods.includes("proveedores+") || rec);
      if (okp && navDenied(u, op === "packing_actas" || op === "packing_acta_url" ? "k:packing_actas" : "k:packing")) return out({
        ok: false,
        error: "Este módulo está apagado para tu usuario. Pide al administrador que lo encienda."
      });
      if (!okp) return out({
        ok: false,
        error: "Tu usuario no tiene permiso para recibir packing lists. Pide acceso al administrador."
      });
      return out(await fwd("costeo-api", {
        op,
        doc_id: b.doc_id,
        po_id: b.po_id,
        import_id: b.import_id,
        acta_id: b.acta_id,
        firma: b.firma,
        nombre: b.nombre,
        lineas: b.lineas,
        prueba: b.prueba === true,
        repetir: b.repetir === true,
        avance: b.avance === true,
        rol: b.rol === "aprueba" ? "aprueba" : undefined,
        actor: u.u,
        permisos: {
          packing: true
        }
      }));
    }
    if (b.action === "costeo") {
      if (u.r !== "admin") return out({
        ok: false,
        error: "Costeo es solo para administración"
      });
      const cb = {};
      for (const k of Object.keys(b))if (![
        "action",
        "user",
        "pin",
        "token",
        "session",
        "t",
        "actor",
        "permisos"
      ].includes(k)) cb[k] = b[k];
      cb.actor = u.u;
      cb.permisos = {
        costos: true
      };
      return out(await fwd("costeo-api", cb));
    }
    if (b.action === "costeo") {
      if (u.r !== "admin") return out({
        ok: false,
        error: "Costeo es solo para administración"
      });
      const cb = {};
      for (const k of Object.keys(b))if (![
        "action",
        "user",
        "pin",
        "token",
        "session",
        "t",
        "actor",
        "permisos"
      ].includes(k)) cb[k] = b[k];
      cb.actor = u.u;
      cb.permisos = {
        costos: true
      };
      return out(await fwd("costeo-api", cb));
    }
    if (b.action === "ventas") r = await ventas(b, u);
    else if (b.action === "kyc_link") r = u.r === "cliente" ? {
      ok: false,
      error: "Sin permiso"
    } : await kycLink(b, db(), u); // r508 b499: un cliente no genera links KYC de otros clientes
    else if (b.action === "kyc_enviado") r = await kycMarcarEnviado(b, db(), u);
    else if (b.action === "getKycClientes") r = navDenied(u, "a:getKycClientes") ? {
      ok: false,
      error: "Esta sección está apagada para tu usuario. Pide acceso al administrador."
    } : await kycClientes(db(), u); // b346-cli
    else if (b.action === "banco") r = await banco(b, u); // b277: módulo Banco
    else if (b.action === "getInventario") r = await inventario(u);
    else if (b.action === "cli_recibidos") {
      const [me] = u.pvw ? [
        __pvwMe(u)
      ] : await db()`select rol, perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
      const emp = me && me.rol === "admin" ? String(b.empresa || "") : String(me?.perfil?.empresa || "").trim();
      if (!me || !(me.rol === "cliente" || me.rol === "admin") || !emp) r = {
        ok: false,
        error: "Sin organización"
      };
      else r = await fwd("ventas-api", {
        op: "ent_cliente",
        empresa_srv: emp,
        actor: u.u
      });
    } else if (b.action === "cli_estado") {
      const [me] = u.pvw ? [
        __pvwMe(u)
      ] : await db()`select nombre, rol, perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
      const emp = String(me?.perfil?.empresa || "").trim();
      if (!me) r = {
        ok: false,
        error: "sin copia del usuario"
      }; // el portal usa la hoja de respaldo
      else if (!(me.rol === "admin" || (u.m || []).some((m)=>m.replace(/\+$/, "") === "estadocuenta"))) r = {
        ok: false,
        error: "Sin permiso para este módulo"
      };
      else if (me.rol === "cliente" && !me.perfil?.aprobado) r = {
        ok: false,
        error: "Tu acceso al estado de cuenta está pendiente de aprobación por Minecore."
      };
      else if (!emp) r = {
        ok: false,
        error: "Tu cuenta aún no está vinculada a una empresa. Pide a Minecore que active tu acceso."
      };
      else {
        const L = await db()`select s.order_number ov, (s.order_date at time zone 'America/Guayaquil')::date::text fecha, coalesce(s.subtotal,0)::float subtotal, coalesce(s.tax1,0)::float iva, coalesce(s.total,0)::float total,
            coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id),0)::float pagado, coalesce(s.is_invoiced,false) facturada,
            coalesce(nullif(i.numero_sri,''), nullif(s.factura_sri,''), '') factura, coalesce(i.invoiced_date, (s.invoiced_date at time zone 'America/Guayaquil')::date)::text ffact,
            (coalesce(i.invoiced_date, (s.invoiced_date at time zone 'America/Guayaquil')::date) + coalesce(c.credit_days, 0) /* t871: solo ficha */)::text vence,
            left(s.paid_date::text,10) fpago, coalesce(s.inventory_status,'') inv
          from app.sales_orders s join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
          where lower(trim(c.name))=lower(${emp}) and not s.is_quote and not coalesce(s.is_cancelled,false)`;
        const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), r2 = (x)=>mcRound(x * 100) / 100, rank = {
          vencida: 0,
          vigente: 1,
          pendiente: 2,
          pagada: 3
        };
        const ordenes = L.filter((x)=>!(x.facturada && /^\s*-?\s*$/.test(x.factura))).map((x)=>{
          const saldo = r2(x.total - x.pagado);
          let estado = "pendiente", diasMora = 0;
          if (x.facturada) {
            if (saldo > 0.005) {
              if (x.vence && x.vence < hoy) {
                estado = "vencida";
                diasMora = Math.round((Date.parse(hoy) - Date.parse(x.vence)) / 864e5);
              } else estado = "vigente";
            } else estado = "pagada";
          }
          return {
            ov: x.ov,
            fecha: x.fecha || "",
            subtotal: r2(x.subtotal),
            iva: r2(x.iva),
            total: r2(x.total),
            pagado: r2(x.pagado),
            saldo,
            factura: x.factura,
            fechaFactura: x.facturada ? x.ffact || "" : "",
            vence: x.facturada ? x.vence || "" : "",
            fechaPago: x.fpago || "",
            facturada: !!x.facturada,
            invStatus: x.inv,
            estado,
            diasMora
          };
        }).sort((a, b)=>rank[a.estado] - rank[b.estado] || (a.estado === "vencida" || a.estado === "vigente" ? (a.vence || "9999") < (b.vence || "9999") ? -1 : 1 : a.fecha > b.fecha ? -1 : 1));
        r = {
          ok: true,
          fuente: "supabase",
          empresa: emp,
          ordenes
        };
      }
    } else if (COT_ACC.test(String(b.action || ""))) {
      /* b433 · EFCH 17-oct: Cotizaciones 100 % Supabase (ventas-api op cot). Mismos permisos que AdminAPI. */ const k = String(b.action), esAdmin = u.r === "admin", esCli = u.r === "cliente", mods = u.m || [];
      const ver = (m)=>esAdmin || mods.includes(m) || mods.includes(m + "+"), esc = (m)=>esAdmin || mods.includes(m + "+");
      const need = COT_NEED[k] || "ADMIN";
      let okp = false;
      if (k === "misCotizaciones") okp = esCli || ver("inventario") || ver("cotizaciones");
      else if (k === "enviarCarrito" || k === "aprobarCotCliente" || k === "rechazarCotCliente") okp = esCli || ver("inventario");
      else if (esCli) okp = false;
      else if (need === "ADMIN") okp = esAdmin;
      else okp = need.endsWith("+") ? esc(need.slice(0, -1)) : ver(need);
      if (!esCli) okp = decide(u, k, okp);
      if (!okp) r = {
        ok: false,
        error: need.endsWith("+") && !esCli ? "Tu usuario puede ver este módulo pero no interactuar. Pide permiso al administrador." : "Sin permiso para este módulo"
      };
      else {
        const body = {};
        for (const x of Object.keys(b))if (![
          "action",
          "user",
          "pin",
          "token",
          "session",
          "t",
          "actor",
          "permisos",
          "rol",
          "empresa_srv",
          "aprobado_srv",
          "prueba"
        ].includes(x)) body[x] = b[x];
        let emp = "", apr = false;
        if (esCli) {
          const [me] = u.pvw ? [
            __pvwMe(u)
          ] : await db()`select perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
          emp = String(me?.perfil?.empresa || "").trim();
          apr = !!me?.perfil?.aprobado;
        }
        r = await fwd("ventas-api", {
          ...body,
          op: "cot",
          accion: k === "precot_bandeja" ? "getCotAdmin" : k,
          actor: u.u,
          rol: u.r,
          empresa_srv: emp,
          aprobado_srv: apr
        });
      }
    } else if (b.action === "precot_bandeja_hoja") {
      if (u.r === "cliente" || !decide(u, "precot_bandeja", u.r === "admin" || /* r508 b499: la bandeja trae solicitudes de TODAS las empresas */ (u.m || []).some((x)=>x.replace(/\+$/, "") === "cotizaciones"))) r = {
        ok: false,
        error: "Sin permiso para este módulo"
      };
      else {
        const [st] = await db()`select extract(epoch from now()-max(synced_at))::float age, count(*)::int n from app.precots`;
        if (!st?.n || st.age > 1800) r = {
          ok: false,
          error: "copia desactualizada"
        }; // el portal usa la hoja
        else {
          const L = await db()`select fila id, fecha, usuario, empresa, contacto, n, case when estado in ('NUEVA','EN REVISION') and trim(inflow_num)<>'' then 'CREADA' else coalesce(nullif(estado,''),'NUEVA') end estado, inflow_num "inflowNum", num_ov "numOV"
            from app.precots where coalesce(nullif(trim(estado),''),'NUEVA')<>'BORRADA' and (trim(empresa)<>'' or trim(usuario)<>'') order by fila desc limit 100`;
          r = {
            ok: true,
            fuente: "supabase",
            copiaSeg: Math.round(st.age),
            solicitudes: L
          };
        }
      }
    } else if (b.action === "acc_solicitar") {
      const MODS = {
        cdash: "Dashboard",
        proyectos: "Proyectos",
        inventario: "Inventario",
        cotizaciones: "Cotizaciones",
        estadocuenta: "Estado de cuenta",
        consignacion: "Consignación y alquiler",
        ventas: "Órdenes de venta y documentos"
      };
      const mod = String(b.modulo || ""), nota = String(b.nota || "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (u.r !== "cliente") r = {
        ok: false,
        error: "Solo para usuarios cliente"
      };
      else if (u.pvw || u.imp) r = {
        ok: false,
        error: "No disponible en «Viendo como» / vista previa"
      };
      else if (!MODS[mod]) r = {
        ok: false,
        error: "Elige un módulo"
      };
      else {
        const [me] = await db()`select nombre, perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
        if (!me) r = {
          ok: false,
          error: "Usuario no encontrado"
        };
        else {
          const [{ n }] = await db()`select count(*)::int n from app.avisos where tipo='acc_cliente' and ref like ${me.nombre + "|%"} and created_at > now() - interval '1 day'`;
          const [{ d }] = await db()`select count(*)::int d from app.avisos where tipo='acc_cliente' and ref=${me.nombre + "|" + mod} and coalesce(estado,'')<>'cerrado' and created_at > now() - interval '7 days'`;
          if (n >= 5) r = {
            ok: false,
            error: "Ya enviaste varias solicitudes hoy. Minecore las revisará."
          };
          else if (d) r = {
            ok: true,
            ya: true
          };
          else {
            const emp = String(me.perfil?.empresa || "").trim();
            await db()`insert into app.avisos(tipo, ref, texto, destino, para) values ('acc_cliente', ${me.nombre + "|" + mod}, ${"🔑 " + me.nombre + (emp ? " (" + emp + ")" : "") + " solicita acceso a «" + MODS[mod] + "»" + (nota ? " — " + nota : "")}, ${"usr:" + me.nombre}, 'admin')`;
            r = {
              ok: true
            };
          }
        }
      }
    } else if (b.action === "team_list") {
      r = {
        ok: false,
        error: "La gestión de usuarios la hace Minecore. Usa «Solicitar acceso»."
      };
    } else if (b.action === "team_list_r518_retirado") {
      const [me] = u.pvw ? [
        __pvwMe(u)
      ] : await db()`select nombre, rol, modulos, perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
      const emp = String(me?.perfil?.empresa || "").trim();
      if (!me || me.rol !== "cliente" || !me.perfil?.master || !emp) r = {
        ok: false,
        error: "Solo para usuarios máster"
      };
      else {
        const L = await db()`select nombre, modulos, activo, coalesce((perfil->>'master')::boolean,false) master from app.portal_users
          where rol='cliente' and coalesce(origen,'')<>'borrado' and lower(trim(perfil->>'empresa'))=lower(${emp}) order by nombre`;
        r = {
          ok: true,
          fuente: "supabase",
          empresa: emp,
          misModulos: (me.modulos || []).map((m)=>m.replace(/\+$/, "")),
          equipo: L.map((x)=>({
              nombre: x.nombre,
              modulos: (x.modulos || []).join(","),
              activo: !!x.activo,
              master: !!x.master,
              esYo: x.nombre.trim().toLowerCase() === u.u.trim().toLowerCase()
            }))
        };
      }
    } else if ([
      "ant_data",
      "ant_sol_crear",
      "ant_sol_visto"
    ].includes(b.action)) {
      const [me] = u.pvw ? [
        __pvwMe(u)
      ] : await db()`select nombre, rol, perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
      const esCli = u.r === "cliente", mods = (u.m || []).map((m)=>m);
      const ver = u.r === "admin" || mods.some((m)=>m.replace(/\+$/, "") === "consignacion");
      const emp = String(me?.perfil?.empresa || "").trim();
      if (navDenied(u, "p:consig_data")) r = {
        ok: false,
        error: "Esta sección está apagada para tu usuario. Pide acceso al administrador."
      };
      else if (!ver && !esCli) r = {
        ok: false,
        error: "Sin permiso para este módulo"
      };
      else if (esCli && (!me || !me.perfil?.aprobado)) r = {
        ok: false,
        error: "Tu acceso está pendiente de aprobación por Minecore."
      };
      else if (esCli && !emp) r = {
        ok: false,
        error: "Tu cuenta aún no está vinculada a una empresa."
      };
      else r = await fwd("ventas-api", {
        op: b.action,
        admin: !esCli,
        empresa: esCli ? emp : "",
        actor: u.u,
        antena_id: b.antena_id,
        tipo: b.tipo,
        ssid: b.ssid,
        password: b.password,
        detalle: b.detalle
      });
    } else if ([
      "consig_data",
      "consig_ext",
      "consig_ext_res",
      "consig_cliente"
    ].includes(b.action)) {
      const [me] = u.pvw ? [
        __pvwMe(u)
      ] : await db()`select nombre, rol, perfil from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
      const esCli = u.r === "cliente", mods = (u.m || []).map((m)=>m);
      const ver = u.r === "admin" || mods.some((m)=>m.replace(/\+$/, "") === "consignacion"), escr = u.r === "admin" || mods.includes("consignacion+");
      const emp = String(me?.perfil?.empresa || "").trim();
      if (navDenied(u, "p:" + b.action)) r = {
        ok: false,
        error: "Esta sección está apagada para tu usuario. Pide acceso al administrador."
      };
      else if (!ver && !esCli) r = {
        ok: false,
        error: "Sin permiso para este módulo"
      };
      else if (esCli && !me) r = {
        ok: false,
        error: "sin copia del usuario"
      };
      else if (esCli && !me.perfil?.aprobado) r = {
        ok: false,
        error: "Tu acceso está pendiente de aprobación por Minecore."
      };
      else if (esCli && !emp) r = {
        ok: false,
        error: "Tu cuenta aún no está vinculada a una empresa."
      };
      else if (b.action === "consig_data") r = await fwd("ventas-api", {
        op: "consig_data",
        admin: !esCli,
        empresa: emp,
        actor: u.u
      });
      else if (b.action === "consig_ext") r = esCli ? await loteDeOrg(fwd, emp, b.key, u.u) ? await fwd("ventas-api", {
        op: "consig_ext_sol",
        key: b.key,
        item: b.item,
        acta: b.acta,
        empresa: emp,
        actor: u.u
      }) : {
        ok: false,
        error: "Lote inválido"
      } : {
        ok: false,
        error: "Solo clientes solicitan extensión"
      };
      else if (esCli || !escr) r = {
        ok: false,
        error: "Tu usuario puede ver este módulo pero no interactuar. Pide permiso al administrador."
      };
      else if (b.action === "consig_ext_res") r = await fwd("ventas-api", {
        op: "consig_ext_res",
        key: b.key,
        aprobar: b.aprobar === true,
        actor: u.u
      });
      else r = await fwd("ventas-api", {
        op: "consig_cliente",
        sububicacion: b.sububicacion,
        cliente: b.cliente,
        actor: u.u
      });
    } else if (CAJA_DIRECT.has(String(b.action || "")) && u.r === "cliente") r = {
      ok: false,
      error: "Sin permiso para este módulo"
    }; // r502
    else if (CAJA_DIRECT.has(String(b.action || ""))) {
      const q = {};
      for(const k in b)if (k !== "t" && k !== "user" && k !== "pin" && k !== "usuarioSesion") q[k] = b[k];
      r = await fwd("caja-api", {
        ...q,
        op: "act",
        action: b.action,
        user: {
          usuario: u.u,
          rol: u.r,
          modulos: u.m
        }
      });
    } else if (b.action === "cli_nombres") {
      if (u.r === "cliente") r = {
        ok: false,
        error: "Sin permiso"
      };
      else r = {
        ok: true,
        fuente: "supabase",
        clientes: (await db()`select name from app.customers where coalesce(is_active,true) and trim(coalesce(name,''))<>'' order by name`).map((x)=>x.name)
      };
    } else if (b.action === "despieces") {
      {
        const L = await db()`select despiece, archivo, codigo, descripcion from app.despieces where trim(coalesce(despiece,''))<>'' order by orden, id`;
        const map = {}, orden = [];
        for (const x of L){
          const n = String(x.despiece).trim();
          if (!map[n]) {
            const ar = String(x.archivo || "").trim(), pa = ar.split("/");
            map[n] = {
              nombre: n,
              archivo: ar,
              proveedor: pa.length >= 3 ? pa[1] : "GENERAL",
              piezas: []
            };
            orden.push(n);
          }
          const c = String(x.codigo || "").trim();
          if (c) map[n].piezas.push({
            codigo: c,
            desc: String(x.descripcion || "").trim()
          });
        }
        r = {
          ok: true,
          fuente: "supabase",
          despieces: orden.map((n)=>map[n])
        };
      }
    } else if (b.action === "notificaciones") {
      const items = [];
      const q = db();
      const consigN = async (body)=>{
        try {
          const c = await fwd("ventas-api", body);
          if (!c?.ok) return 0;
          const lim = c.limiteExtendido || 60;
          let n = 0;
          const add = (L)=>(L || []).forEach((it)=>{
              if ((it.diasMax || 0) > lim) n++;
            });
          if (c.admin) (c.clientes || []).forEach((x)=>add(x.consignacion));
          else add(c.consignacion);
          return n;
        } catch (_) {
          return 0;
        }
      };
      if (u.r === "cliente") {
        const [pu] = await q`select perfil->>'empresa' emp, coalesce((perfil->>'master')::boolean,false) and coalesce((perfil->>'aprueba_registros')::boolean,false) aprueba from app.portal_users where nombre=${u.u}`;
        const emp = String(pu?.emp || "").trim();
        if (emp && pu?.aprueba) {
          /* b707 t2073u: personas que se registraron en la app con la organización del máster */ const [sg] = await q`select count(*)::int n from app.portal_users where rol='cliente' and activo and coalesce((perfil->>'autoregistro')::boolean,false) and not coalesce((perfil->>'aprobado')::boolean,false) and not coalesce((perfil->>'revisar_org')::boolean,false) and coalesce(perfil->>'customer_id','')<>'' and lower(trim(perfil->>'empresa_solicitada'))=lower(trim(${emp}))`;
          if (sg.n) items.push({
            tipo: "signupOrg",
            n: sg.n,
            texto: sg.n + " persona(s) piden unirse a tu organización",
            destino: "cequipo"
          });
        }
        if (emp) {
          const [x] = await q`select count(*)::int n from app.sales_orders s join app.customers c on c.id=s.customer_id where lower(trim(c.name))=lower(${emp}) and s.is_quote and not coalesce(s.is_cancelled,false) and s.portal ? 'revisado' and not (s.portal ? 'aprobado')`;
          /* r520 EFCH t1190: aviso de UNA cotización → lleva su número (MCDeep abre ese registro exacto) */ const [x1] = x.n === 1 ? await q`select s.order_number from app.sales_orders s join app.customers c on c.id=s.customer_id where lower(trim(c.name))=lower(${emp}) and s.is_quote and not coalesce(s.is_cancelled,false) and s.portal ? 'revisado' and not (s.portal ? 'aprobado') limit 1` : [];
          if (x.n) items.push({
            tipo: "cotLista",
            n: x.n,
            texto: x.n + (flag(u, "precios") ? " cotización(es) con precios lista(s) para aprobar" : " cotización(es) lista(s) para aprobar") + (x1?.order_number ? " · " + x1.order_number : ""),
            destino: "miscot"
          });
          try {
            const an = await fwd("ventas-api", {
              op: "ant_data",
              admin: false,
              empresa: emp,
              actor: u.u
            });
            const nv = (an?.solicitudes || []).filter((x)=>(x.estado === "hecha" || x.estado === "rechazada") && !x.visto_cliente_at).length;
            if (nv) items.push({
              tipo: "antResp",
              n: nv,
              texto: nv + " respuesta(s) a tus solicitudes de antenas Starlink",
              destino: "ant:resp"
            });
          } catch (_) {}
          const nA = await consigN({
            op: "consig_data",
            admin: false,
            empresa: emp,
            actor: u.u
          });
          if (nA) items.push({
            tipo: "aFacturar",
            n: nA,
            texto: nA + " producto(s) en consignación por facturar",
            destino: "consig"
          });
        }
      } else {
        const [c] = await q`select count(*) filter (where not (portal ? 'revisado'))::int nuevas, count(*) filter (where portal ? 'aprobado')::int aprob from app.sales_orders where is_quote and not coalesce(is_cancelled,false) and portal is not null`;
        /* r520: una sola → su número (abre el registro exacto) */ const [n1] = c.nuevas === 1 ? await q`select order_number from app.sales_orders where is_quote and not coalesce(is_cancelled,false) and portal is not null and not (portal ? 'revisado') limit 1` : [];
        const [a1] = c.aprob === 1 ? await q`select order_number from app.sales_orders where is_quote and not coalesce(is_cancelled,false) and portal ? 'aprobado' limit 1` : [];
        if (c.nuevas) items.push({
          tipo: "cotNueva",
          n: c.nuevas,
          texto: c.nuevas + " solicitud(es) de cotización nueva(s) por revisar" + (n1?.order_number ? " · " + n1.order_number : ""),
          destino: "vcot"
        });
        if (c.aprob) items.push({
          tipo: "cotAprobada",
          n: c.aprob,
          texto: c.aprob + " cotización(es) APROBADA(S) por el cliente — por convertir en Orden de Venta" + (a1?.order_number ? " · " + a1.order_number : ""),
          destino: "vcot"
        });
        const [e] = await q`select count(*)::int n from app.consig_ext where upper(estado)='SOLICITADA'`;
        if (e.n) items.push({
          tipo: "ext",
          n: e.n,
          texto: e.n + " extensión(es) de consignación por aprobar o rechazar",
          destino: "consig"
        });
        try {
          const ab = await q`select id, cliente, dias_mora, created_at from app.cxc_mora_decision where accion='auto_bloqueo' and created_at > now() - interval '14 days' order by created_at desc limit 20`;
          for (const x of ab)items.push({
            tipo: "bloqAuto",
            id: "mora:" + x.id,
            n: 1,
            texto: "⛔ " + x.cliente + " BLOQUEADO automáticamente por mora de " + x.dias_mora + " días (más de 60)",
            destino: "cobranza"
          });
          const ad = await q`select id, cliente, created_at from app.cxc_mora_decision where accion='auto_desbloqueo' and created_at > now() - interval '14 days' order by created_at desc limit 20`;
          for (const x of ad)items.push({
            tipo: "desbloqAuto",
            id: "desb:" + x.id,
            n: 1,
            texto: "✅ " + x.cliente + " desbloqueado automáticamente: pagó",
            destino: "cobranza"
          });
        } catch (_) {}
        const [us] = await q`select count(*)::int n from app.portal_users where rol='cliente' and activo and coalesce((perfil->>'aprobado')::boolean,false)=false and not coalesce((perfil->>'autoregistro')::boolean,false)`;
        /* b707 t2073u */ const [sg] = await q`select count(*)::int n from app.portal_users where rol in ('cliente','proveedor') and activo and coalesce((perfil->>'autoregistro')::boolean,false) and not coalesce((perfil->>'aprobado')::boolean,false) and nombre !~* '^zzqa'`;
        if (sg.n) items.push({
          tipo: "signup",
          n: sg.n,
          texto: sg.n + " registro(s) nuevo(s) desde la app por aprobar",
          destino: "sols"
        });
        if (us.n) items.push({
          tipo: "user",
          n: us.n,
          texto: us.n + " cliente(s) esperando aprobación de acceso",
          destino: "sols"
        });
        const nA = await consigN({
          op: "consig_data",
          admin: true,
          empresa: "",
          actor: u.u
        });
        if (nA) items.push({
          tipo: "aFacturar",
          n: nA,
          texto: nA + " producto(s) en consignación por facturar",
          destino: "consig"
        });
      }
      if (u.r === "admin") {
        /* b423-av · EFCH t870: app.avisos se leía DOS veces (bloque copiado) y sin id → el ✕ usaba la clave «t:av_<tipo>»
           con n = id de fila y se reescribía al id más bajo en cada carga, así reaparecían. Ahora una sola lectura y
           id estable = tipo + ref (la entidad: factura|orden), igual aunque la fila se vuelva a crear. */ try {
          const AV = await db()`select id, tipo, ref, texto, destino from app.avisos where estado='abierto' and para='admin' order by created_at desc limit 30`;
          for (const a of AV)items.push({
            tipo: "av_" + a.tipo,
            id: ("av:" + a.tipo + ":" + (a.ref ? a.ref : "#" + a.id)).replace(/[^A-Za-z0-9:_.|#\-]/g, "_").slice(0, 180),
            n: 1,
            texto: a.texto,
            destino: a.destino || "vcosteo"
          });
        } catch (_) {}
      }
      if (u.r !== "cliente") try {
        const AU = await db()`select id, tipo, ref, texto, destino from app.avisos where estado='abierto' and para=${"u:" + String(u.u || "").trim().toLowerCase()} order by created_at desc limit 20`;
        for (const a of AU)items.push({
          tipo: "av_" + a.tipo,
          id: ("av:" + a.tipo + ":" + (a.ref ? a.ref : "#" + a.id)).replace(/[^A-Za-z0-9:_.|#\-]/g, "_").slice(0, 180),
          n: 1,
          texto: a.texto,
          destino: a.destino || "vpersonal"
        });
      } catch (_) {}
      if (u.r !== "cliente") {
        try {
          const [cm] = await q`select count(*)::int n from app.inv_docs d where d.tipo='conteo' and d.estado='borrador' and lower(coalesce(d.asignado_a,''))=lower(${u.u}) and exists (select 1 from app.conteo_secciones s where s.doc_id=d.id and s.estado in ('pendiente','en_conteo'))
            and (exists (select 1 from app.conteo_plan p where p.doc_id=d.id and p.estado<>'cancelado' and p.fecha=(now() at time zone 'America/Guayaquil')::date) or exists (select 1 from app.conteo_secciones s where s.doc_id=d.id and s.estado='en_conteo'))`;
          if (cm.n) items.push({
            tipo: "conteoHoy",
            n: cm.n,
            texto: "Tienes un conteo físico asignado para hoy",
            destino: "misconteos"
          });
          if (u.r === "admin") {
            const [cr] = await q`select count(*)::int n from app.conteo_secciones s join app.inv_docs d on d.id=s.doc_id where s.estado='en_revision' and d.estado='borrador'`;
            if (cr.n) items.push({
              tipo: "conteoRev",
              n: cr.n,
              texto: await (async ()=>{
                try {
                  const D = await q`select p.sku, p.name, x.from_sub, coalesce(x.esperado,x.sistema)::float e, coalesce(x.contado,0)::float c, coalesce(x.otra_qty,0)::float oq, x.otra_sub,
                    coalesce((select sum((e->>'qty')::numeric) from jsonb_array_elements(coalesce(x.extras,'[]'::jsonb)) e),0)::float xq, x.extras
                  from app.inv_doc_lines x join app.conteo_secciones s on s.id=x.seccion_id join app.inv_docs d on d.id=s.doc_id join app.products p on p.id=x.product_id
                  where s.estado='en_revision' and d.estado='borrador' and (x.contado is not null or x.otra_qty is not null) order by p.sku limit 200`;
                  const r = (n)=>mcRound(n * 1e4) / 1e4, P = [];
                  for (const x of D){
                    const t = x.c + x.oq + x.xq, df = r(t - x.e), mv = [];
                    if (x.oq > 0) mv.push(x.otra_sub + " ×" + r(x.oq));
                    for (const y of x.extras || [])if (Number(y.qty) > 0) mv.push(y.sub + " ×" + r(Number(y.qty)));
                    if (Math.abs(df) > 1e-9) P.push(x.sku + " " + x.name + ": diferencia de cantidad " + (df > 0 ? "+" : "") + df);
                    if (mv.length) P.push(x.sku + " " + x.name + ": cambio de ubicación " + (x.from_sub || "sin sub.") + " → " + mv.join(", "));
                  }
                  return cr.n + " sección(es) de conteo físico por revisar" + (P.length ? " · " + P.slice(0, 3).join(" · ") + (P.length > 3 ? " · y " + (P.length - 3) + " más" : "") : " · sin diferencias");
                } catch (_e) {
                  return cr.n + " sección(es) de conteo físico por revisar y aprobar";
                }
              })(),
              destino: "misconteos"
            });
          }
        } catch (_) {}
      }
      try {
        if (u.r !== "cliente") {
          const [bp] = await db()`select count(*)::int n from app.so_entregas e join app.sales_orders s on s.id=e.sales_order_id where e.estado='borrador' and lower(e.creado_por)=lower(${u.u}) and s.entregado_at is null and e.creado_at < now()-interval '20 minutes' and (e.firma_att is not null or exists(select 1 from app.so_entrega_fotos f where f.entrega_id=e.id and not f.quitada))`;
          if (bp.n) items.push({
            tipo: "entPend",
            n: bp.n,
            texto: bp.n + " entrega(s) empezada(s) sin terminar: completa y guarda",
            destino: "vent"
          });
          if (u.r === "admin" && NAV_MASTER.includes(String(u.u).trim().toUpperCase())) {
            const [se] = await db()`select count(*)::int n from app.sales_orders s where s.customer_id not in (select id from app.customers where name ilike '%rumi%') and (s.entregado_at > now()-interval '30 days' or exists(select 1 from app.so_shipments h where h.sales_order_id=s.id and h.carrier ilike 'Entrega directa%' and h.shipped_date > now()-interval '30 days')) and not exists (select 1 from app.so_entregas e where e.sales_order_id=s.id and e.estado='entregado' and (e.firma_att is not null or exists(select 1 from app.so_entrega_fotos f where f.entrega_id=e.id and not f.quitada)))`;
            if (se.n) items.push({
              tipo: "entSinEvid",
              n: se.n,
              texto: "⚠️ " + se.n + " orden(es) marcada(s) entregada(s) sin evidencia (foto o firma)",
              destino: "vent"
            });
            // b350 REGLA FIJA (EFCH t650): auditoría de integridad stock/COGS cada 15 min → aviso inmediato
            try {
              const ia = await db()`select regla, texto from app.integridad_alertas where resuelto_at is null order by at desc limit 50`;
              if (ia.length) items.push({
                tipo: "integridad",
                n: ia.length,
                texto: "🚨 " + ia.length + " error(es) de stock/costo detectado(s): " + ia.slice(0, 3).map((x)=>x.texto).join(" · ") + (ia.length > 3 ? " · y " + (ia.length - 3) + " más" : ""),
                destino: "inv"
              });
            } catch (_) {}
          }
        }
      } catch (_) {}
      /* b590 EFCH t1603u: ~av.solo.mios=1 ⇒ solo avisos suyos (asignado a él) o de Preparar/Entregar/Recibir packing; nada de bloqueos, cotizaciones, consignación, usuarios, buzón */ if (u.r !== "admin" && (u.m || []).includes("~av.solo.mios=1")) {
        const okT = new Set([
          "conteoHoy",
          "entPend"
        ]), okD = /^(vpick|vent|vpack|misconteos|vasig|vpersonal)$/;
        const K = items.filter((x)=>okT.has(String(x.tipo)) || okD.test(String(x.destino || "")));
        items.length = 0;
        items.push(...K);
      }
      /* b423-av · ✕ guardado en el SERVIDOR por usuario (app.avisos_descartados) y filtrado aquí: no vuelve al recargar,
         en otro equipo ni con el siguiente registro. Clave = la misma del portal: «i:<id>» (fijo) o «t:<tipo>» (contador: se
         guarda el n descartado y solo reaparece si llegan más). «a:<tabla>:<id>» = Asignado a mí (se filtra en el portal). */ let descartados = [];
      try {
        const UK = String(u.u || "").trim().toUpperCase();
        const kA = (x)=>x.id ? "i:" + x.id : "t:" + x.tipo;
        {
          const vk = new Set(), vt = new Set(), U = [];
          for (const x of items){
            const k = kA(x), t = x.tipo + "|" + x.texto;
            if (vk.has(k) || vt.has(t)) continue;
            vk.add(k);
            vt.add(t);
            U.push(x);
          }
          items.length = 0;
          items.push(...U);
        }
        const cur = new Map(items.map((x)=>[
            kA(x),
            x
          ]));
        const lst = (v)=>v == null ? [] : Array.isArray(v) ? v : [
            v
          ];
        if (UK && !u.imp) {
          for (const d of lst(b.descartar).slice(0, 300)){
            const k = String((d && typeof d === "object" ? d.clave : d) || "").trim().slice(0, 200);
            if (!/^[ita]:/.test(k)) continue;
            const it = cur.get(k), nn = k.startsWith("t:") ? Math.round(Number(it ? it.n || 1 : d && d.n || 0)) : 0;
            await q`insert into app.avisos_descartados(usuario, clave, n) values (${UK}, ${k}, ${nn}) on conflict (usuario, clave) do update set n = excluded.n, at = now()`;
          }
          const R = lst(b.restaurar).map((k)=>String(k || "")).filter(Boolean).slice(0, 300);
          if (R.length) await q`delete from app.avisos_descartados where usuario = ${UK} and clave in ${q(R)}`;
        }
        if (UK) {
          const D = await q`select clave, n from app.avisos_descartados where usuario = ${UK}`;
          const dm = new Map(D.map((x)=>[
              x.clave,
              Number(x.n) || 0
            ]));
          const keep = [];
          for (const x of items){
            const k = kA(x);
            if (!dm.has(k)) {
              keep.push(x);
              continue;
            }
            if (k.startsWith("i:")) continue;
            const n = Number(x.n || 1), dn = dm.get(k);
            if (n <= dn) {
              if (n < dn && !u.imp) await q`update app.avisos_descartados set n = ${n} where usuario = ${UK} and clave = ${k}`;
              continue;
            }
            keep.push(x); /* llegaron más de los que descartó */ 
          }
          /* contadores que ya no existen: se olvidan (así el próximo vuelve a avisar) */ const gone = D.filter((x)=>String(x.clave).startsWith("t:") && !cur.has(x.clave)).map((x)=>x.clave);
          if (gone.length && !u.imp) await q`delete from app.avisos_descartados where usuario = ${UK} and clave in ${q(gone)}`;
          items.length = 0;
          items.push(...keep);
          descartados = D.filter((x)=>!String(x.clave).startsWith("t:")).map((x)=>x.clave);
        }
      } catch (e) {
        console.error("avisos_descartados", String(e?.message || e));
      }
      r = {
        ok: true,
        fuente: "supabase",
        items,
        descartados
      };
    } else if (b.action === "whoami") r = {
      ok: true,
      user: u.u,
      rol: u.r,
      exp: u.exp
    };
    else if (b.action === "pdf_tmp") r = await pdfTmp(b, u); // b729 t2154u: PDF temporal para visor iOS
    else return out({
      ok: false,
      error: "acción no disponible en directo"
    }, 400);
    /* b764: registra op + error de cada respuesta ok:false de etiquetas/hoja (sin datos del cliente ni credenciales). */
    try {
      const opLog = String(b.op || "");
      if (/^(etiq_|hoja_destino)/.test(opLog) && r && typeof r === "object" && r.ok === false) {
        console.error(JSON.stringify({
          mc: "etiq_hoja_error",
          action: String(b.action || ""),
          op: opLog.slice(0, 60),
          error: String(r.error || "").slice(0, 200),
          code: r.code ? String(r.code).slice(0, 60) : undefined,
          actor: String(u && u.u || "").slice(0, 40)
        }));
      }
    } catch (_) {}
    filtrarAction(u, b, r); // b352-fa
    filtrarCliente(u, b.action, r); // r501
    if (r && typeof r === "object" && !Array.isArray(r)) r._pv = u.pv; // b348-pv
    return out(r);
  } catch (e) {
    return out({
      ok: false,
      sb: "error",
      error: String(e?.message || e).slice(0, 200)
    }, 502);
  }
});
