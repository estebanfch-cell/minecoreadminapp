// b348 t611: Usuarios + invitaciones directo en Supabase (sin Apps Script). PIN solo como hash PBKDF2 (nunca se devuelve).
// Solo EFCH (administrador máster) crea/edita/borra usuarios, cambia permisos e invita personal. Los cambios aplican al instante:
// portal-api relee rol/módulos de app.portal_users en CADA petición (ver index.ts) y el portal se refresca solo.
import { limpiarMods, pv } from "./perm.ts";
import { provLimpiarMods, PROV_MODS, PROV_DEF } from "./proveedor.ts"; // r509
const ALL = [
  "dashboard",
  "cobranza",
  "inventario",
  "cotizaciones",
  "proveedores",
  "transfers",
  "caja",
  "estadocuenta",
  "consignacion",
  "banco"
];
const LABELS = {
  dashboard: "Dashboard",
  cobranza: "Cobranza",
  inventario: "Inventario",
  cotizaciones: "Cotizaciones",
  proveedores: "Proveedores",
  transfers: "Stock Transfers",
  caja: "Rutas y Caja Chica",
  estadocuenta: "Estado de cuenta",
  consignacion: "Consignación y alquiler",
  banco: "Banco"
};
const CLI = [
  "inventario",
  "cotizaciones",
  "consignacion",
  "estadocuenta"
];
const s = (x, n = 120)=>String(x ?? "").trim().slice(0, n);
const norm = (t)=>String(t || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
async function candidatos(db, txt) {
  const toks = norm(txt).split(" ").filter((t)=>t.length >= 3);
  if (!toks.length) return [];
  const L = (await db`select distinct trim(name) n from app.customers where trim(coalesce(name,''))<>''`).map((x)=>x.n);
  const c = L.filter((n)=>{
    const m = norm(n);
    return toks.every((t)=>m.includes(t));
  }).sort();
  return c.length > 3 ? [] : c;
}
const existeCli = async (db, e)=>!!e && (await db`select 1 from app.customers where lower(trim(name))=lower(${e}) limit 1`).length > 0;
function fila(x) {
  const p = x.perfil || {};
  return {
    nombre: x.nombre,
    ultimoIngreso: x.ult_ingreso ? new Date(x.ult_ingreso).toISOString() : x.ultimo_login ? new Date(x.ultimo_login).toISOString() : "",
    rol: x.rol,
    modulos: (x.modulos || []).join(","),
    activo: !!x.activo,
    empresa: p.empresa || "",
    vendor_id: x.rol === "proveedor" ? p.vendor_id || "" : "",
    master: !!p.master,
    aprobado: !!p.aprobado,
    aprueba_registros: !!p.aprueba_registros,
    autoregistro: !!p.autoregistro,
    solicitud: p.solicitud || "",
    telefono: p.telefono || "",
    email: x.email || p.email || "",
    ultimoLogin: x.ultimo_login,
    origen: x.origen || "",
    tienePin: !!x.pin_hash,
    pv: pv(x)
  };
}
// r510 EFCH: UN solo limpiador de permisos para editor (saveUser) e invitación (createInvite) ⇒ la invitación guarda y aplica EXACTAMENTE el mismo set.
export function modsDeRol(rol, modulos) {
  return rol === "proveedor" ? provLimpiarMods(modulos) : limpiarMods(rol, modulos);
}
export async function usuariosPublic(b, db, H) {
  const a = String(b.action || "");
  if (a === "invitePeek") {
    const [v] = await db`select * from app.portal_invites where token=${s(b.token, 60)}`;
    if (!v || v.revocada) return {
      ok: false,
      error: "Invitación no válida"
    };
    if (v.usada_por) return {
      ok: false,
      error: "Esta invitación ya fue usada"
    };
    return {
      ok: true,
      rol: v.rol,
      modulos: (v.modulos || []).filter((m)=>!/^[-@$]/.test(m)).join(","),
      empresa: v.empresa || "",
      locked: (v.rol === "cliente" || v.rol === "proveedor") && !!v.empresa
    };
  }
  if (a === "matchEmpresa") {
    const [v] = await db`select 1 from app.portal_invites where token=${s(b.token, 60)} and usada_por is null and not revocada`;
    if (!v) return {
      ok: false,
      error: "Invitación no válida"
    };
    return {
      ok: true,
      candidatos: await candidatos(db, s(b.empresa, 160))
    };
  }
  if (a === "redeemInvite") {
    const nombre = s(b.nombre, 40), pin = String(b.userPin || "");
    if (!/^[\p{L}0-9 ._-]{2,40}$/u.test(nombre)) return {
      ok: false,
      error: "Nombre de usuario no válido"
    };
    if (!/^\d{4,8}$/.test(pin)) return {
      ok: false,
      error: "El PIN debe tener de 4 a 8 dígitos."
    };
    return await db.begin(async (t)=>{
      const [v] = await t`select * from app.portal_invites where token=${s(b.token, 60)} for update`;
      if (!v || v.revocada || v.usada_por) return {
        ok: false,
        error: "Invitación no válida o ya usada"
      };
      {
        const [cr] = await t`select rol from app.portal_users where lower(nombre)=lower(${String(v.creador || "")})`;
        if (cr && cr.rol !== "admin") return {
          ok: false,
          error: "Invitación no válida. Pide una nueva a Minecore."
        };
      }
      const [ya] = await t`select 1 from app.portal_users where lower(nombre)=lower(${nombre})`;
      if (ya) return {
        ok: false,
        error: "Ese nombre de usuario ya existe. Elige otro."
      };
      const empresa = v.rol === "cliente" ? v.empresa || s(b.empresa, 160) : v.rol === "proveedor" ? v.empresa || "" : "";
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const perfil = {
        empresa,
        master: false,
        aprobado: v.rol === "cliente" || v.rol === "proveedor" ? !!v.aprobado && !!empresa : false,
        ...v.rol === "proveedor" ? {
          vendor_id: v.vendor_id ? String(v.vendor_id) : ""
        } : {},
        vinculada: true,
        telefono: s(b.telefono, 30),
        email: s(b.email, 120),
        cedula: s(b.cedula, 13),
        nombreCompleto: s(b.nombreCompleto, 120),
        invitadoPor: v.creador || "",
        solicitud: (v.rol === "cliente" || v.rol === "proveedor") && !(v.aprobado && empresa) ? new Date().toISOString().slice(0, 10) : ""
      };
      await t`insert into app.portal_users ${t({
        nombre,
        email: perfil.email || null,
        rol: v.rol,
        modulos: v.modulos || [],
        pin_hash: H.b64u(await H.pbkdf2(pin, salt, H.ITER)),
        pin_salt: H.b64u(salt),
        pin_iter: H.ITER,
        activo: true,
        origen: "portal",
        perfil: t.json(perfil),
        pin_fp: await H.hmacFp(nombre.toLowerCase() + "\u0000" + pin),
        updated_at: new Date()
      })}`;
      await t`update app.portal_invites set usada_por=${nombre}, fecha_uso=now() where token=${v.token}`;
      await t`insert into app.portal_perm_log(actor,nombre,accion,despues) values (${"invitación " + v.token.slice(0, 6)},${nombre},'alta',${t.json({
        rol: v.rol,
        modulos: v.modulos
      })})`;
      return {
        ok: true,
        mensaje: v.rol === "cliente" && !perfil.aprobado ? "Usuario creado. Minecore revisará tu acceso." : "Usuario creado. Ya puedes ingresar con tu usuario y PIN."
      };
    });
  }
  return null;
}
export async function usuariosPriv(b, db, u, H) {
  const a = String(b.action || "");
  const esMaster = u.r === "admin" && H.NAV_MASTER.includes(String(u.u).trim().toUpperCase());
  const log = (nombre, accion, antes, despues)=>db`insert into app.portal_perm_log(actor,nombre,accion,antes,despues) values (${u.u},${nombre},${accion},${antes ? db.json(antes) : null},${despues ? db.json(despues) : null})`;
  /* b426 Apple 5.1.1(v): «Eliminar mi cuenta» — cualquier usuario logueado, confirma con su PIN.
     Máster (NAV_MASTER) bloqueado; otro admin requiere frase extra. Sesiones «Entrar como» no pueden. */ if (a === "deleteMyAccount") {
    if (u.imp) return {
      ok: false,
      error: "No disponible en «Entrar como»."
    };
    if (H.NAV_MASTER.includes(String(u.u).trim().toUpperCase())) return {
      ok: false,
      error: "La cuenta del administrador principal no se puede eliminar desde la app."
    };
    if (u.r === "admin" && String(b.frase || "").trim().toUpperCase() !== "ELIMINAR") return {
      ok: false,
      error: "Escribe ELIMINAR para confirmar.",
      frase: true
    };
    const [x] = await db`select * from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
    if (!x || !x.pin_hash) return {
      ok: false,
      error: "Usuario no encontrado"
    };
    const pin = String(b.confirmPin || "");
    const salt = Uint8Array.from(atob(String(x.pin_salt).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(x.pin_salt).length / 4) * 4, "=")), (c)=>c.charCodeAt(0));
    const h = H.b64u(await H.pbkdf2(pin, salt, x.pin_iter || H.ITER));
    if (!pin || h !== x.pin_hash) return {
      ok: false,
      error: "PIN incorrecto"
    };
    // b707 t2073u: auto-registro. Borrar datos de la solicitud y limpiar todas las sesiones (el proveedor también puede borrar su cuenta).
    const sid = Number(x.perfil?.signup_id) || 0;
    const [r] = await db`select app.eliminar_mi_cuenta(${x.nombre}) r`;
    if (r?.r?.ok && sid && x.perfil?.master && x.perfil?.customer_id) {
      const [sg] = await db`select org_nueva from app.portal_signups where id=${sid}`;
      const cid = String(x.perfil.customer_id);
      const [{ n }] = await db`select count(*)::int n from app.sales_orders where customer_id=${cid}::uuid`;
      const [{ k }] = await db`select count(*)::int k from app.portal_users where perfil->>'customer_id'=${cid} or lower(trim(perfil->>'empresa'))=lower(trim(${x.perfil.empresa || "-"})) or lower(trim(perfil->>'empresa_solicitada'))=lower(trim(${x.perfil.empresa || "-"}))`;
      if (sg?.org_nueva && !n && !k) await db`delete from app.customers where id=${cid}::uuid and source='minecore' and sync_status='local'`;
    }
    if (r?.r?.ok && sid) {
      await db`update app.portal_signups set estado='eliminado', nombre=${r.r.alias || "eliminado"}, email='', datos='{}'::jsonb, org='{}'::jsonb, ruc=null, empresa=null, customer_id=null, vendor_id=null, ip=null, ua=null,
        pin_hash=null, pin_salt=null, pin_fp=null, code_hash=null, paso_hash=null, updated_at=now() where id=${sid}`;
      await db`delete from app.portal_refresh where lower(nombre)=lower(${x.nombre})`;
    }
    return r.r;
  }
  if (a === "usr_me") {
    const [x] = await db`select * from app.portal_users where lower(nombre)=lower(${u.u})`;
    if (!x || !x.activo) return {
      ok: false,
      auth: false,
      sb: "revocado"
    };
    const f = fila(x);
    return {
      ok: true,
      perfil: {
        nombre: f.nombre,
        rol: f.rol,
        modulos: x.modulos || [],
        empresa: f.empresa,
        master: f.master,
        aprobado: f.aprobado,
        aprueba_registros: f.aprueba_registros,
        autoregistro: f.autoregistro
      },
      pv: f.pv
    };
  }
  if (a === "listUsers") {
    if (u.r !== "admin") return {
      ok: false,
      error: "Solo administradores"
    };
    // r519: sin usuarios de prueba ZZQA* + «Último ingreso» (login, refresh)
    const L = await db`select u.*, greatest(u.ultimo_login, (select max(l.at) from app.portal_login_log l where lower(l.nombre)=lower(u.nombre) and l.ok), (select max(greatest(r.usado, r.creado)) from app.portal_refresh r where lower(r.nombre)=lower(u.nombre))) ult_ingreso
      from app.portal_users u where coalesce(u.origen,'')<>'borrado' and u.nombre !~* '^zzqa' and coalesce(u.origen,'')<>'qa' order by (u.rol='cliente'), lower(u.nombre)`;
    return {
      ok: true,
      fuente: "supabase",
      puedeEditar: esMaster,
      usuarios: L.map(fila),
      modulosDisponibles: ALL,
      modulosLabels: LABELS,
      // r509 portal proveedor: lista de proveedores para el selector (solo id y nombre) + módulos
      // r510: TODOS los proveedores (sin límite); activo=false solo para mostrar el ya vinculado
      proveedores: (await db`select id::text id, name, coalesce(is_active,true) activo from app.vendors where trim(coalesce(name,''))<>'' order by upper(trim(name))`).map((v)=>({
          id: v.id,
          nombre: String(v.name).trim(),
          activo: !!v.activo
        })),
      provModulos: PROV_MODS,
      provDefault: PROV_DEF
    };
  }
  if (a === "listInvites") {
    if (u.r !== "admin") return {
      ok: false,
      error: "Solo administradores"
    };
    const L = await db`select * from app.portal_invites where not revocada order by creada desc limit 200`;
    return {
      ok: true,
      invitaciones: L.map((v)=>({
          token: esMaster && !v.usada_por ? v.token : "",
          rol: v.rol,
          modulos: (v.modulos || []).filter((m)=>!/^[-@$]/.test(m)).join(","),
          empresa: v.empresa || "",
          vendor_id: v.vendor_id ? String(v.vendor_id) : "",
          nPermisos: (v.modulos || []).length,
          creador: v.creador || "",
          usadoPor: v.usada_por || "",
          fecha: new Date(v.creada).toLocaleString("sv-SE", {
            timeZone: "America/Guayaquil"
          }).slice(0, 16),
          fechaUso: v.fecha_uso ? new Date(v.fecha_uso).toLocaleString("sv-SE", {
            timeZone: "America/Guayaquil"
          }).slice(0, 16) : ""
        }))
    };
  }
  if (a === "createInvite") {
    let rol = [
      "admin",
      "cliente",
      "proveedor"
    ].includes(String(b.rol)) ? String(b.rol) : "usuario", empresa = s(b.empresa, 160), mods;
    let aprob = false, vendorId = null;
    if (esMaster) {
      mods = modsDeRol(rol, b.modulos); // r510: mismo limpiador que saveUser
      aprob = b.aprobado !== undefined ? !!b.aprobado && !!empresa : !!empresa;
      if (rol === "proveedor") {
        const vid = s(b.vendor_id, 40);
        const [v] = /^[0-9a-f-]{36}$/i.test(vid) ? await db`select id::text id, name from app.vendors where id=${vid}::uuid` : [];
        if (!v) return {
          ok: false,
          error: "Elige el proveedor al que pertenece la invitación"
        };
        vendorId = v.id;
        empresa = v.name;
        aprob = b.aprobado !== undefined ? !!b.aprobado : true;
      }
    } else {
      return {
        ok: false,
        error: "Solo EFCH puede invitar usuarios o cambiar permisos."
      }; /* r518-team: el máster de un cliente ya NO invita */ 
      const [me] = await db`select * from app.portal_users where lower(nombre)=lower(${u.u}) and activo`;
      const p = me?.perfil || {};
      if (!(me && me.rol === "cliente" && p.master && p.empresa)) return {
        ok: false,
        error: "Solo EFCH (o el usuario máster de un cliente, para su equipo) puede invitar"
      };
      rol = "cliente";
      empresa = p.empresa;
      aprob = !!p.aprobado;
      const propios = (me.modulos || []).map((m)=>m.replace(/\+$/, ""));
      mods = limpiarMods("cliente", b.modulos).filter((m)=>propios.includes(m));
    }
    if (rol === "cliente") {
      if (!mods.length) return {
        ok: false,
        error: "Elige al menos un módulo del portal cliente"
      };
      if (!empresa) return {
        ok: false,
        error: "Para invitar un cliente debes elegir la organización"
      };
      if (!await existeCli(db, empresa)) return {
        ok: false,
        error: 'La organización "' + empresa + '" no existe en la base de clientes. Elige un nombre exacto.'
      };
    }
    const token = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    await db`insert into app.portal_invites(token,rol,modulos,creador,empresa,aprobado,vendor_id) values (${token},${rol},${mods},${u.u},${rol === "cliente" || rol === "proveedor" ? empresa : null},${aprob},${vendorId})`;
    return {
      ok: true,
      token,
      rol,
      modulos: mods.filter((m)=>!/^[-@$]/.test(m)).join(","),
      empresa
    };
  }
  if (a === "revokeInvite") {
    if (!esMaster) return {
      ok: false,
      error: "Solo EFCH"
    };
    await db`update app.portal_invites set revocada=true where token=${s(b.token, 60)} and usada_por is null`;
    return {
      ok: true
    };
  }
  if (a === "saveUser") {
    if (!esMaster) return {
      ok: false,
      error: "Solo EFCH puede crear usuarios o cambiar permisos."
    };
    const nombre = s(b.nombre, 40);
    if (!/^[\p{L}0-9 ._-]{2,40}$/u.test(nombre)) return {
      ok: false,
      error: "Nombre no válido"
    };
    const rol = [
      "admin",
      "cliente",
      "usuario",
      "proveedor"
    ].includes(String(b.rol)) ? String(b.rol) : "usuario";
    const pin = String(b.userPin ?? "").trim();
    if (pin && !/^\d{4,8}$/.test(pin)) return {
      ok: false,
      error: "El PIN debe tener de 4 a 8 dígitos"
    };
    const [x] = await db`select * from app.portal_users where lower(nombre)=lower(${nombre})`;
    if (b.nuevo === true && x) return {
      ok: false,
      error: "Ese usuario ya existe"
    };
    if (!x && !pin) return {
      ok: false,
      error: "Pon un PIN para el usuario nuevo"
    };
    const yo = x && x.nombre.toUpperCase() === String(u.u).toUpperCase();
    if (yo && (rol !== "admin" || b.activo === false)) return {
      ok: false,
      error: "No puedes quitarte a ti mismo el acceso de administrador"
    };
    const mods = modsDeRol(rol, b.modulos); // r510: mismo limpiador que createInvite
    const p0 = x?.perfil || {};
    const perfil = {
      ...p0
    };
    if (rol === "cliente") {
      if (b.empresa !== undefined) perfil.empresa = s(b.empresa, 160);
      if (b.master !== undefined) perfil.master = !!b.master;
      if (b.aprueba_registros !== undefined) perfil.aprueba_registros = !!b.aprueba_registros; // b707: interruptor por usuario, default OFF
      if (b.aprobado !== undefined) perfil.aprobado = !!b.aprobado;
      if (perfil.aprobado) perfil.solicitud = "";
    }
    if (rol === "proveedor") {
      // r509: un usuario proveedor queda atado a UN proveedor (app.vendors.id). Sin proveedor válido no se guarda.
      const vid = s(b.vendor_id ?? perfil.vendor_id, 40);
      const [v] = /^[0-9a-f-]{36}$/i.test(vid) ? await db`select id::text id, name from app.vendors where id=${vid}::uuid` : [];
      if (!v) return {
        ok: false,
        error: "Elige el proveedor (organización) al que pertenece este usuario"
      };
      perfil.vendor_id = v.id;
      perfil.empresa = v.name;
      perfil.master = false;
      if (b.aprobado !== undefined) perfil.aprobado = !!b.aprobado;
      if (perfil.aprobado) perfil.solicitud = "";
    } else delete perfil.vendor_id;
    if (rol !== "proveedor" && x?.rol === "proveedor" && rol !== "cliente") {
      delete perfil.empresa;
      perfil.aprobado = false;
    }
    if (b.telefono !== undefined) perfil.telefono = s(b.telefono, 30);
    if (b.email !== undefined) perfil.email = s(b.email, 120);
    let h = x?.pin_hash || null, sl = x?.pin_salt || null, it = x?.pin_iter || H.ITER, fp = x?.pin_fp || null;
    if (pin) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      h = H.b64u(await H.pbkdf2(pin, salt, H.ITER));
      sl = H.b64u(salt);
      it = H.ITER;
      fp = await H.hmacFp(nombre.toLowerCase() + "\u0000" + pin);
    }
    const row = {
      nombre: x ? x.nombre : nombre,
      email: perfil.email || x?.email || null,
      rol,
      modulos: mods,
      pin_hash: h,
      pin_salt: sl,
      pin_iter: it,
      activo: b.activo !== false,
      origen: "portal",
      perfil: db.json(perfil),
      pin_fp: fp,
      updated_at: new Date()
    };
    await db`insert into app.portal_users ${db(row)} on conflict (nombre) do update set email=excluded.email, rol=excluded.rol, modulos=excluded.modulos, pin_hash=excluded.pin_hash, pin_salt=excluded.pin_salt, pin_iter=excluded.pin_iter, activo=excluded.activo, origen='portal', perfil=excluded.perfil, pin_fp=excluded.pin_fp, updated_at=now(), intentos=case when ${!!pin} then 0 else app.portal_users.intentos end, bloqueado_hasta=case when ${!!pin} then null else app.portal_users.bloqueado_hasta end`;
    if (pin && x) await db`insert into app.portal_revocations(nombre, at) values (${x.nombre}, now())`; // PIN nuevo → cierra sesiones abiertas
    if (perfil.autoregistro && perfil.signup_id && perfil.aprobado && !p0.aprobado) {
      await db`update app.portal_signups set estado='aprobado', empresa=${perfil.empresa || null}, resuelto_por=${u.u}, resuelto_at=now(), updated_at=now() where id=${Number(perfil.signup_id)} and estado='pendiente'`;
    }
    await log(row.nombre, x ? "editar" : "alta", x ? {
      rol: x.rol,
      modulos: x.modulos,
      activo: x.activo
    } : null, {
      rol,
      modulos: mods,
      activo: row.activo,
      pin: pin ? "cambiado" : undefined
    });
    return {
      ok: true,
      accion: x ? "actualizado" : "creado",
      usuario: fila({
        ...row,
        perfil,
        ultimo_login: x?.ultimo_login
      })
    };
  }
  if (a === "deleteUser") {
    if (!esMaster) return {
      ok: false,
      error: "Solo EFCH puede eliminar usuarios."
    };
    const [x] = await db`select * from app.portal_users where lower(nombre)=lower(${s(b.nombre, 40)})`;
    if (!x) return {
      ok: false,
      error: "Usuario no encontrado"
    };
    if (x.nombre.toUpperCase() === String(u.u).toUpperCase() || H.NAV_MASTER.includes(x.nombre.toUpperCase())) return {
      ok: false,
      error: "No puedes eliminar este usuario"
    };
    await db`delete from app.portal_users where nombre=${x.nombre}`;
    await db`insert into app.portal_revocations(nombre, at) values (${x.nombre}, now())`;
    await log(x.nombre, "eliminar", {
      rol: x.rol,
      modulos: x.modulos,
      activo: x.activo
    }, null);
    return {
      ok: true
    };
  }
  if (a === "permLog") {
    if (u.r !== "admin") return {
      ok: false,
      error: "Solo administradores"
    };
    return {
      ok: true,
      items: await db`select at, actor, nombre, accion, antes, despues from app.portal_perm_log where ${b.nombre ? db`lower(nombre)=lower(${s(b.nombre, 40)})` : db`true`} order by id desc limit 50`
    };
  }
  return null;
}
