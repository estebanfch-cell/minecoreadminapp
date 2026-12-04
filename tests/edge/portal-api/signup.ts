// b707 t2073u EFCH: «Crear cuenta» público (app del App Store). Flujo:
//  1) signup_start  → datos personales + usuario + PIN → código de 6 dígitos al correo (no hay cuenta todavía).
//  2) signup_verify → código correcto ⇒ paso verificado (token de un solo uso, 2 h).
//  3) signup_org    → RUC. Org existente ⇒ usuario PENDIENTE (perfil.empresa vacío ⇒ ninguna función ve datos de la org) y aviso
//                     a su máster (si tiene «Aprobar registros») y a Minecore. Org nueva ⇒ se crea el cliente (local, sin inFlow) y
//                     la persona queda como máster. Proveedor ⇒ solo se registra (pendiente; vender por Minecore es fase 2).
// Interruptor global app.settings 'signup_publico'.on (apagado por defecto). QA: usuario ZZQA* + correo @qa.minecore.invalid (nunca se envía correo).
const enc = new TextEncoder();
const s = (x, n = 120)=>String(x ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const dig = (x)=>String(x ?? "").replace(/\D/g, "");
const hex = (b)=>Array.from(new Uint8Array(b)).map((x)=>x.toString(16).padStart(2, "0")).join("");
const sha = async (t)=>hex(await crypto.subtle.digest("SHA-256", enc.encode(String(t))));
const b64u = (b)=>btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const normOrg = (t)=>String(t || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(S\.?A\.?S?|C(IA)?\.?\s*LTDA|CIA|LTDA|S\.?A\.?|EP|SOCIEDAD ANONIMA|COMPAÑIA LIMITADA)\b/g, " ").replace(/[^A-Z0-9]/g, "");
export const esQA = (email, nombre)=>/@qa\.minecore\.invalid$/i.test(String(email || "")) && /^zzqa/i.test(String(nombre || ""));
const EMAIL_RX = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const fecha = ()=>new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
export async function signupCfg(db) {
  const [r] = await db`select v from app.settings where k='signup_publico'`;
  return r?.v || {
    on: false
  };
}
function codigo() {
  const a = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(a).padStart(6, "0");
}
async function enviarCodigo(c, row, code) {
  const MU = Deno.env.get("MC_MAILER_URL"), MT = Deno.env.get("MC_MAILER_TOKEN");
  if (!MU || !MT) return {
    ok: false,
    error: "correo no configurado"
  };
  const nom = s(row.datos?.nombreCompleto || row.nombre, 80).replace(/[<>&]/g, "");
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">Hola ' + nom + ',<br><br>' + 'Tu código para crear tu cuenta en la app de Minecore es:<br><br><div style="font-size:30px;font-weight:700;letter-spacing:6px">' + code + '</div><br>' + 'Vence en 30 minutos. Si no pediste crear una cuenta, ignora este correo.<br><br></div>';
  const body = {
    token: MT,
    mode: "send",
    to: row.email,
    subject: "Minecore — tu código de verificación " + code,
    htmlBody: html,
    firma: c.firma === "ninguna" || c.firma === "cobranzas" ? c.firma : "esteban"
  };
  if (c.from) body.from = c.from;
  if (row.qa) body.dryRun = true; // QA: jamás sale un correo
  try {
    const r = await fetch(MU, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });
    const j = await r.json().catch(()=>({
        ok: false
      }));
    return j && j.ok !== false ? {
      ok: true
    } : {
      ok: false,
      error: String(j?.error || "envío")
    };
  } catch (e) {
    return {
      ok: false,
      error: String(e?.message || e)
    };
  }
}
const ownRuc = async (db, r)=>(await db`select 1 from app.bank_match_rules where kind='own_ruc' and pattern=${r} limit 1`).length > 0;
async function buscarCliente(db, ruc) {
  const alt = ruc.length === 10 ? ruc + "001" : ruc.length === 13 && ruc.endsWith("001") ? ruc.slice(0, 10) : ruc;
  return await db`select id, trim(name) name, coalesce(is_active,true) activo from app.customers
    where not coalesce(demo,false) and coalesce(source,'')<>'demo' and trim(coalesce(name,''))<>''
      and (regexp_replace(coalesce(ruc,''),'\\D','','g') in (${ruc}, ${alt}) or regexp_replace(coalesce(custom_fields->>'custom1',''),'\\D','','g') in (${ruc}, ${alt}))
    order by coalesce(is_active,true) desc, updated_at desc nulls last limit 3`;
}
async function buscarProveedor(db, ruc) {
  return await db`select id::text id, trim(name) name from app.vendors where regexp_replace(coalesce(ruc,''),'\\D','','g')=${ruc} and trim(coalesce(name,''))<>'' limit 1`;
}
// ---------------- públicas ----------------
export async function signupPublic(b, db, H, ip, ua) {
  const a = String(b.action || "");
  if (!/^signup_(cfg|start|resend|verify|org)$/.test(a)) return null;
  const c = await signupCfg(db);
  if (a === "signup_cfg") return {
    ok: true,
    on: !!c.on
  };
  if (a === "signup_start") {
    if (s(b.web)) return {
      ok: false,
      error: "No se pudo procesar."
    }; // trampa para bots (campo oculto)
    const tipo = b.tipo === "proveedor" ? "proveedor" : b.tipo === "cliente" ? "cliente" : "";
    const nombre = s(b.nombre, 40), pin = String(b.userPin || ""), email = s(b.email, 120).toLowerCase();
    const datos = {
      nombreCompleto: s(b.nombreCompleto, 120),
      telefono: s(b.telefono, 30),
      cedula: dig(b.cedula).slice(0, 13),
      cargo: s(b.cargo, 80)
    };
    const qa = esQA(email, nombre);
    if (!c.on && !qa) return {
      ok: false,
      off: true,
      error: "El registro desde la app aún no está habilitado. Pide una invitación a Minecore."
    };
    if (!tipo) return {
      ok: false,
      error: "Elige si eres cliente o proveedor."
    };
    if (datos.nombreCompleto.length < 5 || !/\s/.test(datos.nombreCompleto)) return {
      ok: false,
      error: "Escribe tu nombre y apellido completos."
    };
    if (!EMAIL_RX.test(email)) return {
      ok: false,
      error: "Escribe un correo válido."
    };
    if (dig(datos.telefono).length < 7) return {
      ok: false,
      error: "Escribe un teléfono válido."
    };
    if (datos.cedula.length < 6 || datos.cedula.length > 13) return {
      ok: false,
      error: "Escribe tu cédula (6 a 13 dígitos)."
    };
    if (!/^[\p{L}0-9 ._-]{2,40}$/u.test(nombre) || /^(efch|admin|minecore|demo)/i.test(nombre) && !qa) return {
      ok: false,
      error: "Ese nombre de usuario no está disponible. Elige otro."
    };
    if (!/^\d{4,8}$/.test(pin) || /^(\d)\1+$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)) return {
      ok: false,
      error: "Elige un PIN de 4 a 8 dígitos que no sea fácil (no 1234 ni 1111)."
    };
    const ipx = s(ip, 60);
    const [lim] = await db`select count(*) filter (where ip=${ipx} and created_at > now() - interval '1 hour')::int h, count(*) filter (where ip=${ipx} and created_at > now() - interval '1 day')::int d,
      count(*) filter (where created_at > now() - interval '1 day' and not qa)::int g from app.portal_signups`;
    if (!qa && (lim.h >= 5 || lim.d >= 15)) return {
      ok: false,
      error: "Demasiados intentos desde esta conexión. Intenta más tarde."
    };
    if (!qa && lim.g >= (Number(c.max_dia) || 60)) return {
      ok: false,
      error: "Recibimos muchas solicitudes hoy. Intenta mañana."
    };
    if ((await db`select 1 from app.portal_users where lower(nombre)=lower(${nombre})`).length) return {
      ok: false,
      error: "Ese nombre de usuario ya existe. Elige otro."
    };
    if ((await db`select 1 from app.portal_signups where lower(nombre)=lower(${nombre}) and estado in ('verificando','verificado') and created_at > now() - interval '2 hours' and lower(email)<>${email}`).length) return {
      ok: false,
      error: "Ese nombre de usuario ya existe. Elige otro."
    };
    if ((await db`select 1 from app.portal_users where lower(coalesce(email,''))=${email} or lower(coalesce(perfil->>'email',''))=${email} limit 1`).length) return {
      ok: false,
      error: "Ya existe una cuenta con ese correo. Inicia sesión con tu usuario y PIN."
    };
    await db`update app.portal_signups set estado='vencido', updated_at=now(), pin_hash=null, pin_salt=null, pin_fp=null, code_hash=null where lower(email)=${email} and estado in ('verificando','verificado')`;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const [row] = await db`insert into app.portal_signups ${db({
      tipo,
      nombre,
      email,
      datos: db.json(datos),
      ip: ipx,
      ua: s(ua, 200),
      qa,
      pin_hash: H.b64u(await H.pbkdf2(pin, salt, H.ITER)),
      pin_salt: H.b64u(salt),
      pin_iter: H.ITER,
      pin_fp: await H.hmacFp(nombre.toLowerCase() + "\u0000" + pin)
    })} returning *`;
    const code = codigo();
    await db`update app.portal_signups set code_hash=${await sha(row.id + ":" + code)}, code_exp=now() + interval '30 minutes', code_envios=1, code_ult=now() where id=${row.id}`;
    const m = await enviarCodigo(c, row, code);
    if (!m.ok) {
      await db`update app.portal_signups set estado='vencido', motivo=${"correo: " + m.error.slice(0, 120)}, pin_hash=null, pin_salt=null, pin_fp=null, code_hash=null where id=${row.id}`;
      return {
        ok: false,
        error: "No pudimos enviar el correo de verificación. Revisa la dirección o intenta más tarde."
      };
    }
    return {
      ok: true,
      id: row.id,
      email,
      qa: qa || undefined
    };
  }
  const id = Number(b.id) || 0;
  const [row] = id ? await db`select * from app.portal_signups where id=${id}` : [];
  if (!row) return {
    ok: false,
    error: "Solicitud no encontrada. Empieza de nuevo."
  };
  if (a === "signup_resend") {
    if (row.estado !== "verificando") return {
      ok: false,
      error: "Esta solicitud ya no espera código. Empieza de nuevo."
    };
    if (row.code_envios >= 5) return {
      ok: false,
      error: "Ya enviamos varios códigos. Empieza de nuevo más tarde."
    };
    if (row.code_ult && Date.now() - new Date(row.code_ult).getTime() < 60e3) return {
      ok: false,
      error: "Espera un minuto antes de pedir otro código."
    };
    const code = codigo();
    await db`update app.portal_signups set code_hash=${await sha(row.id + ":" + code)}, code_exp=now() + interval '30 minutes', code_envios=code_envios+1, code_ult=now(), code_intentos=0, updated_at=now() where id=${row.id}`;
    const m = await enviarCodigo(c, row, code);
    return m.ok ? {
      ok: true
    } : {
      ok: false,
      error: "No pudimos enviar el correo. Intenta más tarde."
    };
  }
  if (a === "signup_verify") {
    if (row.estado !== "verificando" || !row.code_hash) return {
      ok: false,
      error: "Esta solicitud ya no espera código. Empieza de nuevo."
    };
    if (!row.code_exp || new Date(row.code_exp) < new Date()) return {
      ok: false,
      error: "El código venció. Pide uno nuevo."
    };
    if (row.code_intentos >= 5) return {
      ok: false,
      error: "Demasiados intentos. Pide un código nuevo."
    };
    const code = dig(b.code).slice(0, 6);
    if (code.length !== 6 || await sha(row.id + ":" + code) !== row.code_hash) {
      await db`update app.portal_signups set code_intentos=code_intentos+1, updated_at=now() where id=${row.id}`;
      return {
        ok: false,
        error: "Código incorrecto."
      };
    }
    const paso = b64u(crypto.getRandomValues(new Uint8Array(32)));
    await db`update app.portal_signups set estado='verificado', code_hash=null, paso_hash=${await sha(paso)}, paso_exp=now() + interval '2 hours', updated_at=now() where id=${row.id}`;
    return {
      ok: true,
      paso,
      tipo: row.tipo
    };
  }
  if (a === "signup_org") {
    if (row.estado !== "verificado" || !row.paso_hash || !row.paso_exp || new Date(row.paso_exp) < new Date() || await sha(String(b.paso || "")) !== row.paso_hash) return {
      ok: false,
      error: "La verificación venció. Empieza de nuevo."
    };
    if (row.org_intentos >= 8) return {
      ok: false,
      error: "Demasiados intentos. Empieza de nuevo."
    };
    await db`update app.portal_signups set org_intentos=org_intentos+1 where id=${row.id}`;
    const ruc = dig(b.ruc);
    if (!(ruc.length === 10 || ruc.length === 13)) return {
      ok: false,
      error: "Escribe el RUC de tu organización (13 dígitos) o tu cédula si eres persona natural (10)."
    };
    if (await ownRuc(db, ruc)) return {
      ok: false,
      error: "Ese RUC no se puede usar para registrarse."
    };
    const o = b.org && typeof b.org === "object" ? b.org : null;
    const org = o ? {
      razonSocial: s(o.razonSocial, 160),
      nombreComercial: s(o.nombreComercial, 160),
      direccion: s(o.direccion, 240),
      ciudad: s(o.ciudad, 80),
      telefono: s(o.telefono, 30),
      email: s(o.email, 120).toLowerCase(),
      web: s(o.web, 120)
    } : null;
    const D = row.datos || {};
    const base = {
      vinculada: true,
      autoregistro: true,
      signup_id: row.id,
      telefono: D.telefono || "",
      email: row.email,
      cedula: D.cedula || "",
      nombreCompleto: D.nombreCompleto || "",
      cargo: D.cargo || "",
      tipo: row.tipo,
      solicitud: fecha()
    };
    let cli = [], prov = [];
    if (row.tipo === "cliente") cli = await buscarCliente(db, ruc);
    else prov = await buscarProveedor(db, ruc);
    const existe = row.tipo === "cliente" ? cli[0] : prov[0];
    if (!existe && !org) return {
      ok: true,
      necesitaOrg: true
    };
    if (!existe) {
      if (org.razonSocial.length < 3) return {
        ok: false,
        error: "Escribe la razón social de tu organización."
      };
      if (org.direccion.length < 5) return {
        ok: false,
        error: "Escribe la dirección de tu organización."
      };
      if (org.ciudad.length < 2) return {
        ok: false,
        error: "Escribe la ciudad."
      };
      if (org.email && !EMAIL_RX.test(org.email)) return {
        ok: false,
        error: "El correo de la organización no es válido."
      };
    }
    return await db.begin(async (t)=>{
      const [r2] = await t`select * from app.portal_signups where id=${row.id} for update`;
      if (r2.estado !== "verificado") return {
        ok: false,
        error: "Esta solicitud ya fue procesada."
      };
      if ((await t`select 1 from app.portal_users where lower(nombre)=lower(${r2.nombre})`).length) return {
        ok: false,
        error: "Ese nombre de usuario ya existe. Empieza de nuevo con otro."
      };
      let perfil, rol = r2.tipo, mods = [], estado = "pendiente", empresa = "", customerId = null, vendorId = null, orgNueva = false, mensaje = "", aviso = "";
      const quien = (D.nombreCompleto || r2.nombre) + " (usuario " + r2.nombre + ")";
      if (r2.tipo === "proveedor") {
        empresa = existe ? existe.name : org.razonSocial;
        vendorId = existe ? existe.id : null;
        perfil = {
          ...base,
          empresa: "",
          empresa_solicitada: empresa,
          vendor_match: vendorId || "",
          ruc,
          org: existe ? undefined : org,
          master: false,
          aprobado: false
        };
        mensaje = "Registramos a «" + empresa + "» como proveedor. Minecore revisará tu solicitud y te avisará cuando el portal de proveedores esté disponible.";
        aviso = "🆕 Proveedor desde la app: " + quien + " · «" + empresa + "» RUC " + ruc + (existe ? " (ya es proveedor de Minecore)" : " (no está en la base)") + ". Queda pendiente.";
      } else if (existe) {
        empresa = existe.name;
        customerId = existe.id;
        mods = (Array.isArray(c.mods_existente) ? c.mods_existente : [
          "inventario"
        ]).map(String);
        perfil = {
          ...base,
          empresa: "",
          empresa_solicitada: empresa,
          customer_id: existe.id,
          ruc,
          master: false,
          aprobado: false
        };
        const [ms] = await t`select count(*)::int n from app.portal_users where rol='cliente' and activo and coalesce((perfil->>'master')::boolean,false) and coalesce((perfil->>'aprueba_registros')::boolean,false) and lower(trim(perfil->>'empresa'))=lower(trim(${empresa}))`;
        mensaje = "Tu solicitud para unirte a «" + empresa + "» fue enviada a " + (ms.n ? "su administrador" : "Minecore") + ". Mientras la aprueban puedes entrar y ver el catálogo de Minecore.";
        aviso = "🆕 Registro desde la app: " + quien + " pide unirse a «" + empresa + "». Aprueba " + (ms.n ? "su máster o Minecore" : "Minecore (la organización no tiene máster que apruebe)") + ".";
      } else {
        // organización nueva: nunca un nombre que ya use otro cliente (los datos se cruzan por nombre)
        const L = await t`select trim(name) n from app.customers where trim(coalesce(name,''))<>''`;
        const k = normOrg(org.razonSocial), choque = L.find((x)=>normOrg(x.n) === k || x.n.toLowerCase() === org.razonSocial.toLowerCase());
        empresa = org.razonSocial;
        if (choque) {
          mods = (Array.isArray(c.mods_existente) ? c.mods_existente : [
            "inventario"
          ]).map(String);
          perfil = {
            ...base,
            empresa: "",
            empresa_solicitada: empresa,
            ruc,
            org,
            master: false,
            aprobado: false,
            revisar_org: true
          };
          mensaje = "Recibimos tus datos. Minecore revisará tu organización antes de activarla; mientras tanto puedes ver el catálogo.";
          aviso = "🆕 Registro desde la app: " + quien + " · organización «" + empresa + "» RUC " + ruc + ". Su nombre se parece a un cliente existente («" + choque.n + "») con otro RUC: revisar antes de aprobar.";
        } else {
          const [cu] = await t`insert into app.customers ${t({
            name: empresa,
            ruc,
            email: org.email || r2.email,
            phone: org.telefono || D.telefono || null,
            contact_name: D.nombreCompleto || null,
            nombre_comercial: org.nombreComercial || null,
            direccion_fiscal: org.direccion,
            ciudad: org.ciudad,
            website: org.web || null,
            source: "minecore",
            sync_status: "local",
            is_active: true,
            custom_fields: t.json({
              custom1: ruc
            }),
            remarks: "Creado desde la app (Crear cuenta) por " + quien + " el " + fecha() + ". Pendiente de revisión de Minecore."
          })} returning id`;
          customerId = cu.id;
          orgNueva = true;
          estado = "activo";
          mods = (Array.isArray(c.mods_nueva) ? c.mods_nueva : [
            "inventario",
            "cotizaciones"
          ]).map(String);
          perfil = {
            ...base,
            empresa,
            customer_id: cu.id,
            ruc,
            master: true,
            aprueba_registros: true,
            aprobado: true,
            solicitud: ""
          };
          mensaje = "Listo: creamos «" + empresa + "» y tú eres su administrador (máster). Ya puedes entrar con tu usuario y PIN.";
          aviso = "🆕 Organización nueva desde la app: «" + empresa + "» RUC " + ruc + ", creada por " + quien + " (queda como su máster). Cliente local, no se envía a inFlow.";
        }
      }
      await t`insert into app.portal_users ${t({
        nombre: r2.nombre,
        email: r2.email,
        rol,
        modulos: mods,
        pin_hash: r2.pin_hash,
        pin_salt: r2.pin_salt,
        pin_iter: r2.pin_iter || H.ITER,
        activo: true,
        origen: "portal",
        perfil: t.json(perfil),
        pin_fp: r2.pin_fp,
        updated_at: new Date()
      })}`;
      await t`update app.portal_signups set estado=${estado}, ruc=${ruc}, org=${t.json(org || {})}, org_nueva=${orgNueva}, empresa=${empresa}, customer_id=${customerId}, vendor_id=${vendorId},
        pin_hash=null, pin_salt=null, pin_fp=null, paso_hash=null, updated_at=now() where id=${r2.id}`;
      await t`insert into app.portal_perm_log(actor,nombre,accion,despues) values (${"auto-registro " + r2.id},${r2.nombre},'alta',${t.json({
        rol,
        modulos: mods,
        empresa,
        estado
      })})`;
      if (!r2.qa) await t`insert into app.avisos(tipo, texto, destino, ref, para, estado) values ('signup', ${aviso}, 'sols', ${"signup:" + r2.id}, 'admin', 'abierto')`;
      return {
        ok: true,
        estado,
        empresa,
        rol,
        mensaje,
        usuario: r2.nombre
      };
    });
  }
  return null;
}
// ---------------- con sesión ----------------
async function soltarUsuario(t, nombre) {
  await t`delete from app.portal_refresh where lower(nombre)=lower(${nombre})`.catch(()=>null);
  await t`delete from app.portal_users where lower(nombre)=lower(${nombre})`;
  await t`insert into app.portal_revocations(nombre, at) values (${nombre}, now())`;
}
// Aprobar: la persona pasa a ver SU organización. Rechazar: se borra el usuario (no se conserva nada personal).
export async function resolverSignup(db, actor, nombre, decision, opts = {}) {
  return await db.begin(async (t)=>{
    const [x] = await t`select * from app.portal_users where lower(nombre)=lower(${nombre}) for update`;
    if (!x || !x.perfil?.autoregistro) return {
      ok: false,
      error: "Solicitud no encontrada"
    };
    const p = x.perfil || {}, sid = Number(p.signup_id) || 0;
    if (decision === "rechazar") {
      if (opts.soloPendiente && p.aprobado) return {
        ok: false,
        error: "Ese usuario ya fue aprobado."
      };
      let borroCli = false;
      if (p.customer_id && p.master && sid) {
        const [sg] = await t`select org_nueva from app.portal_signups where id=${sid}`;
        const [{ n }] = await t`select count(*)::int n from app.sales_orders where customer_id=${p.customer_id}`;
        const [{ u }] = await t`select count(*)::int u from app.portal_users where lower(nombre)<>lower(${x.nombre}) and (perfil->>'customer_id'=${String(p.customer_id)} or lower(trim(perfil->>'empresa'))=lower(trim(${p.empresa || "-"})))`;
        if (sg?.org_nueva && !n && !u) {
          await t`delete from app.customers where id=${p.customer_id} and source='minecore' and sync_status='local'`;
          borroCli = true;
        }
      }
      await soltarUsuario(t, x.nombre);
      if (sid) await t`update app.portal_signups set estado='rechazado', resuelto_por=${actor}, resuelto_at=now(), motivo=${s(opts.motivo, 200) || null}, datos='{}'::jsonb, updated_at=now() where id=${sid}`;
      await t`insert into app.portal_perm_log(actor,nombre,accion,antes) values (${actor},${x.nombre},'signup_rechazar',${t.json({
        rol: x.rol,
        empresa: p.empresa_solicitada || p.empresa || "",
        borroCliente: borroCli
      })})`;
      return {
        ok: true,
        decision,
        borroCliente: borroCli
      };
    }
    if (p.aprobado) return {
      ok: true,
      decision,
      ya: true
    };
    const empresa = s(opts.empresa || p.empresa_solicitada, 160);
    if (x.rol === "cliente") {
      if (!empresa || !(await t`select 1 from app.customers where lower(trim(name))=lower(${empresa}) limit 1`).length) return {
        ok: false,
        error: "La organización «" + empresa + "» no existe en la base de clientes. Escribe el nombre exacto."
      };
    } else if (x.rol === "proveedor") {
      return {
        ok: false,
        error: "Los proveedores se activan desde Usuarios (eligiendo el proveedor). Vender por Minecore es la fase 2."
      };
    }
    const np = {
      ...p,
      empresa,
      aprobado: true,
      solicitud: "",
      aprobado_por: actor,
      aprobado_at: new Date().toISOString()
    };
    delete np.revisar_org;
    const mods = Array.isArray(opts.modulos) ? opts.modulos : x.modulos || [];
    await t`update app.portal_users set perfil=${t.json(np)}, modulos=${mods}, updated_at=now() where nombre=${x.nombre}`;
    if (sid) await t`update app.portal_signups set estado='aprobado', empresa=${empresa}, resuelto_por=${actor}, resuelto_at=now(), updated_at=now() where id=${sid}`;
    await t`insert into app.portal_perm_log(actor,nombre,accion,antes,despues) values (${actor},${x.nombre},'signup_aprobar',${t.json({
      aprobado: false
    })},${t.json({
      empresa,
      modulos: mods
    })})`;
    return {
      ok: true,
      decision,
      empresa
    };
  });
}
export async function signupPriv(b, db, u, H) {
  const a = String(b.action || "");
  if (!/^signup_(estado|list|resolver|cfg_set)$/.test(a)) return null;
  const esMaster = u.r === "admin" && !u.imp && !u.pvw && H.NAV_MASTER.includes(String(u.u).trim().toUpperCase());
  if (a === "signup_estado") {
    const [x] = await db`select rol, perfil from app.portal_users where lower(nombre)=lower(${u.u})`;
    const p = x?.perfil || {};
    if (!x || !p.autoregistro) return {
      ok: true,
      autoregistro: false
    };
    let aprobador = "Minecore";
    if (!p.aprobado && x.rol === "cliente" && p.empresa_solicitada && p.customer_id && !p.revisar_org) {
      const [ms] = await db`select count(*)::int n from app.portal_users where rol='cliente' and activo and coalesce((perfil->>'master')::boolean,false) and coalesce((perfil->>'aprueba_registros')::boolean,false) and lower(trim(perfil->>'empresa'))=lower(trim(${p.empresa_solicitada}))`;
      if (ms.n) aprobador = "el administrador de tu organización";
    }
    return {
      ok: true,
      autoregistro: true,
      pendiente: !p.aprobado,
      rol: x.rol,
      empresa: p.aprobado ? p.empresa || "" : p.empresa_solicitada || "",
      master: !!p.master,
      aprobador
    };
  }
  if (!esMaster) return {
    ok: false,
    error: "Solo EFCH."
  };
  if (a === "signup_list") {
    const c = await signupCfg(db);
    const L = await db`select s.id, s.created_at, s.estado, s.tipo, s.nombre, s.email, s.datos, s.ruc, s.org, s.org_nueva, s.empresa, s.resuelto_por, s.resuelto_at, s.qa,
        u.perfil upf, u.modulos umods
      from app.portal_signups s left join app.portal_users u on lower(u.nombre)=lower(s.nombre)
      where s.estado in ('pendiente','activo','aprobado','rechazado') and s.created_at > now() - interval '60 days' order by (s.estado='pendiente') desc, s.id desc limit 200`;
    return {
      ok: true,
      on: !!c.on,
      cfg: {
        mods_nueva: c.mods_nueva || [],
        mods_existente: c.mods_existente || [],
        max_dia: c.max_dia || 60
      },
      solicitudes: L.map((x)=>({
          id: Number(x.id),
          fecha: new Date(x.created_at).toLocaleString("sv-SE", {
            timeZone: "America/Guayaquil"
          }).slice(0, 16),
          estado: x.estado,
          tipo: x.tipo,
          usuario: x.nombre,
          email: x.email,
          nombreCompleto: x.datos?.nombreCompleto || "",
          telefono: x.datos?.telefono || "",
          cedula: x.datos?.cedula || "",
          ruc: x.ruc || "",
          org: x.org || {},
          orgNueva: !!x.org_nueva,
          empresa: x.empresa || "",
          revisarOrg: !!x.upf?.revisar_org,
          aprobado: !!x.upf?.aprobado,
          existeUsuario: !!x.upf,
          qa: !!x.qa,
          resueltoPor: x.resuelto_por || ""
        }))
    };
  }
  if (a === "signup_cfg_set") {
    await db`update app.settings set v = v || ${db.json({
      on: !!b.on
    })}, updated_at=now(), updated_by=${u.u} where k='signup_publico'`;
    await db`insert into app.portal_perm_log(actor,nombre,accion,despues) values (${u.u},'*','signup_publico',${db.json({
      on: !!b.on
    })})`;
    return {
      ok: true,
      on: !!b.on
    };
  }
  if (a === "signup_resolver") {
    const d = b.decision === "rechazar" ? "rechazar" : b.decision === "aprobar" ? "aprobar" : "";
    if (!d) return {
      ok: false,
      error: "Decisión no válida"
    };
    return await resolverSignup(db, u.u, s(b.usuario, 40), d, {
      empresa: b.empresa,
      motivo: b.motivo
    });
  }
  return null;
}
