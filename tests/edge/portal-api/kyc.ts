// b345-cxc: formulario «Conoce a tu cliente» (clientes.minecore.ec) directo a Supabase, sin Apps Script/Sheet.
// Público: kyc_get {c:token} (precarga), kyc_submit {...campos, c?:token}. Interno (login): kyc_link {customer_id} → token + link (NO envía nada).
const T = (v, m = 160)=>String(v ?? "").trim().slice(0, m);
const RX = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const tel = (p)=>{
  let d = String(p || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("593")) return "+" + d;
  if (d.startsWith("0")) return "+593" + d.slice(1);
  if (d.length === 9) return "+593" + d;
  return "+" + d;
};
export async function kycPublic(b, sql, ip) {
  if (b.action === "kyc_get") {
    const [c] = await sql`select name, ruc, email, phone, kyc_estado from app.customers where kyc_token=${T(b.c, 64)} and kyc_token is not null`;
    return c ? {
      ok: true,
      empresa: c.name,
      ruc: c.ruc || "",
      email: c.email || "",
      telefono: c.phone || "",
      estado: c.kyc_estado
    } : {
      ok: false,
      error: "Enlace no válido"
    };
  }
  if (b.action !== "kyc_submit") return null;
  if (T(b.hp_x9) || T(b.website)) return {
    ok: true
  };
  const empresa = T(b.empresa), ruc = T(b.ruc, 20).replace(/\D/g, "");
  if (empresa.length < 3) return {
    ok: false,
    error: "Escribe la razón social de tu empresa."
  };
  if (ruc.length !== 13) return {
    ok: false,
    error: "El RUC debe tener 13 dígitos."
  };
  if (T(b.ggNombre).length < 3 || !RX.test(T(b.ggEmail, 120))) return {
    ok: false,
    error: "Faltan los datos del Gerente General."
  };
  if (T(b.pagosNombre).length < 3 || !RX.test(T(b.pagosEmail, 120))) return {
    ok: false,
    error: "Faltan los datos de Pagos/Tesorería."
  };
  const fac = T(b.emailFacturacion, 300).split(",").map((x)=>x.trim()).filter(Boolean);
  for (const e of fac)if (!RX.test(e)) return {
    ok: false,
    error: "Email de facturación inválido: " + e
  };
  const [rl] = await sql`select count(*)::int n from app.customer_kyc_submissions where ip=${ip} and created_at > now() - interval '1 hour'`;
  if (rl.n >= 10) return {
    ok: false,
    error: "Demasiados envíos. Intenta más tarde."
  };
  const payload = {};
  for (const k of Object.keys(b))if (![
    "action",
    "hp_x9",
    "website"
  ].includes(k)) payload[k] = T(b[k], 2000);
  const tok = T(b.c, 64) || null;
  const [cu] = tok ? await sql`select id from app.customers where kyc_token=${tok}` : await sql`select id from app.customers where ruc=${ruc} order by is_active desc nulls last limit 1`;
  const cid = cu?.id || (await sql`select id from app.customers where ruc=${ruc} limit 1`)[0]?.id || null;
  await sql`insert into app.customer_kyc_submissions(customer_id, token, ruc, empresa, payload, ip) values (${cid}, ${tok}, ${ruc}, ${empresa}, ${payload}, ${ip})`;
  if (!cid) return {
    ok: true,
    pendiente: true
  }; // sin cliente: queda en la bandeja para revisión
  await sql.begin(async (q)=>{
    const [cur] = await q`select ruc from app.customers where id=${cid}`;
    if (cur.ruc && cur.ruc !== ruc) await q`insert into app.customer_kyc_import_log(customer_id,campo,valor_actual,valor_form,accion) values (${cid},'ruc',${cur.ruc},${ruc},'conflicto_no_sobrescrito')`;
    await q`update app.customers set ruc=coalesce(nullif(ruc,''),${ruc}), nombre_comercial=coalesce(nombre_comercial,${T(b.nombreComercial) || null}), direccion_fiscal=coalesce(direccion_fiscal,${T(b.direccionFiscal, 240) || null}),
      ciudad=coalesce(ciudad,${T(b.ciudad) || null}), direccion_entrega=coalesce(direccion_entrega,${T(b.direccionEntrega, 240) || null}), website=coalesce(nullif(website,''),${T(b.web, 120) || null}),
      emails_facturacion=coalesce(emails_facturacion,${fac.length ? fac : null}::text[]), dias_pago_solicitado=coalesce(dias_pago_solicitado,${T(b.diasPago, 80) || null}),
      requiere_credito=coalesce(requiere_credito,${/^s/i.test(T(b.requiereCredito))}), cupo_solicitado=coalesce(cupo_solicitado,${T(b.credCupo, 30) || null}),
      estado_cuenta_por=coalesce(estado_cuenta_por,${T(b.estadoCuentaPor, 60) || null}), kyc=${payload}, kyc_fecha=now(), kyc_estado='completo', updated_at=now() where id=${cid}`;
    const cons = [
      [
        "gerente_general",
        b.ggNombre,
        b.ggEmail,
        b.ggCel,
        false,
        false
      ],
      [
        "compras",
        b.comprasNombre,
        b.comprasEmail,
        b.comprasCel,
        false,
        false
      ],
      [
        "contador",
        b.contadorNombre,
        b.contadorEmail,
        b.contadorCel,
        true,
        true
      ],
      [
        "cobranzas",
        b.pagosNombre,
        b.pagosEmail,
        b.pagosCel,
        true,
        false
      ],
      ...fac.map((e)=>[
          "facturacion",
          "Facturación " + e,
          e,
          "",
          true,
          true
        ])
    ];
    try {
      for (const o of JSON.parse(String(b.otrosContactos || "[]")).slice(0, 10))cons.push([
        "otro",
        o.nombre,
        o.email,
        o.cel,
        false,
        false
      ]);
    } catch (_) {}
    for (const [role, n, e, p, cob, fa] of cons){
      const nm = T(n, 120), em = T(e, 120), ph = tel(p);
      if (!nm && !em) continue;
      await q`insert into app.customer_contacts(id,customer_id,name,email,phone,whatsapp,role,is_primary,source,recibe_cobranza,recibe_facturas)
        values (gen_random_uuid(),${cid},${nm || em},${em || null},${ph || null},${ph || null},${role},false,'kyc_form',${cob},${fa})
        on conflict (customer_id,name) do update set role=case when app.customer_contacts.role is null then excluded.role when ','||app.customer_contacts.role||',' like '%,'||excluded.role||',%' then app.customer_contacts.role else app.customer_contacts.role||','||excluded.role end,
          email=coalesce(nullif(app.customer_contacts.email,''),excluded.email), phone=coalesce(nullif(app.customer_contacts.phone,''),excluded.phone), whatsapp=coalesce(app.customer_contacts.whatsapp,excluded.whatsapp),
          recibe_cobranza=app.customer_contacts.recibe_cobranza or excluded.recibe_cobranza, recibe_facturas=app.customer_contacts.recibe_facturas or excluded.recibe_facturas, updated_at=now()`;
    }
  });
  return {
    ok: true
  };
}
export async function kycLink(b, sql, u) {
  if (u.r !== "admin" && !(u.m || []).some((m)=>/^(cobranza|cotizaciones)\+?$/.test(m))) return {
    ok: false,
    error: "Sin permiso"
  };
  const id = String(b.customer_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return {
    ok: false,
    error: "Cliente inválido"
  };
  const tok = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  const [c] = await sql`update app.customers set kyc_token=coalesce(kyc_token,${tok}) where id=${id} returning name, kyc_token, kyc_estado`;
  if (!c) return {
    ok: false,
    error: "Cliente no encontrado"
  };
  return {
    ok: true,
    link: "https://clientes.minecore.ec/?c=" + c.kyc_token,
    estado: c.kyc_estado,
    cliente: c.name
  };
}
export async function kycMarcarEnviado(b, sql, u) {
  if (u.r !== "admin") return {
    ok: false,
    error: "Solo administradores"
  };
  await sql`update app.customers set kyc_estado=case when kyc_estado='completo' then kyc_estado else 'enviado' end, kyc_enviado_at=now(), kyc_enviado_a=${T(b.a, 200)} where id=${String(b.customer_id)}::uuid`;
  return {
    ok: true
  };
}
// b346-cli: «Base de clientes» (antes getKycClientes en Apps Script → pestaña Clientes_KYC). Misma forma {headers, registros}, mismas columnas y orden de la hoja.
const KYC_H = [
  "Fecha",
  "Empresa (razón social)",
  "Nombre comercial",
  "RUC",
  "Dirección fiscal",
  "Ciudad/Provincia",
  "Dirección de entrega",
  "Teléfono empresa",
  "Sitio web",
  "GG Nombre",
  "GG Email",
  "GG Celular",
  "Compras Nombre",
  "Compras Email",
  "Compras Celular",
  "Contador Nombre",
  "Contador Email",
  "Contador Celular",
  "Pagos Nombre",
  "Pagos Email",
  "Pagos Celular",
  "Otros contactos clave",
  "Emails facturación electrónica",
  "Días de pago",
  "Requiere crédito",
  "Créd: años operación",
  "Créd: cupo mensual USD",
  "Créd: referencia comercial 1",
  "Créd: referencia comercial 2",
  "Créd: referencia bancaria",
  "Créd: representante legal",
  "Créd: CI representante",
  "Créd: autoriza verificación",
  "Autorizados a cotizar/aprobar OC",
  "Estado de cuenta por",
  "Comentarios"
];
const KYC_K = {
  "Empresa (razón social)": [
    "empresa"
  ],
  "Nombre comercial": [
    "nombreComercial"
  ],
  "RUC": [
    "ruc"
  ],
  "Dirección fiscal": [
    "direccionFiscal"
  ],
  "Ciudad/Provincia": [
    "ciudad"
  ],
  "Dirección de entrega": [
    "direccionEntrega"
  ],
  "Teléfono empresa": [
    "telefonoEmpresa"
  ],
  "Sitio web": [
    "web"
  ],
  "GG Nombre": [
    "ggNombre"
  ],
  "GG Email": [
    "ggEmail"
  ],
  "GG Celular": [
    "ggCel"
  ],
  "Compras Nombre": [
    "comprasNombre"
  ],
  "Compras Email": [
    "comprasEmail"
  ],
  "Compras Celular": [
    "comprasCel"
  ],
  "Contador Nombre": [
    "contadorNombre"
  ],
  "Contador Email": [
    "contadorEmail"
  ],
  "Contador Celular": [
    "contadorCel"
  ],
  "Pagos Nombre": [
    "pagosNombre"
  ],
  "Pagos Email": [
    "pagosEmail"
  ],
  "Pagos Celular": [
    "pagosCel"
  ],
  "Otros contactos clave": [
    "otrosContactos"
  ],
  "Emails facturación electrónica": [
    "emailFacturacion"
  ],
  "Días de pago": [
    "diasPago"
  ],
  "Requiere crédito": [
    "requiereCredito"
  ],
  "Créd: años operación": [
    "credAnios"
  ],
  "Créd: cupo mensual USD": [
    "credCupo"
  ],
  "Créd: referencia comercial 1": [
    "credRef1",
    "credRefComercial1"
  ],
  "Créd: referencia comercial 2": [
    "credRef2",
    "credRefComercial2"
  ],
  "Créd: referencia bancaria": [
    "credRefBanco",
    "credBanco",
    "credRefBancaria"
  ],
  "Créd: representante legal": [
    "credRepNombre"
  ],
  "Créd: CI representante": [
    "credRepCI"
  ],
  "Créd: autoriza verificación": [
    "credAutoriza"
  ],
  "Autorizados a cotizar/aprobar OC": [
    "autorizados",
    "autorizadosOC"
  ],
  "Estado de cuenta por": [
    "estadoCuentaPor"
  ],
  "Comentarios": [
    "comentarios"
  ]
};
const fGye = (d)=>{
  if (!d) return "";
  const x = new Date(new Date(d).getTime() - 5 * 3600e3);
  const p = (n)=>String(n).padStart(2, "0");
  return p(x.getUTCDate()) + "/" + p(x.getUTCMonth() + 1) + "/" + x.getUTCFullYear() + " " + p(x.getUTCHours()) + ":" + p(x.getUTCMinutes());
};
function kycFila(k, fecha) {
  k = k || {};
  return KYC_H.map((h)=>{
    if (h === "Fecha") return String(k["Fecha"] || "") || fGye(fecha);
    if (k[h] != null && String(k[h]) !== "") return String(k[h]);
    for (const a of KYC_K[h] || [])if (k[a] != null && String(k[a]) !== "") {
      if (a === "otrosContactos") {
        try {
          const L = JSON.parse(String(k[a]));
          if (Array.isArray(L)) return L.map((o)=>[
              o.nombre,
              o.cargo,
              o.email,
              o.cel
            ].filter(Boolean).join(" · ")).join("\n");
        } catch (_) {}
      }
      return String(k[a]);
    }
    return "";
  });
}
export async function kycClientes(sql, u) {
  if (u.r !== "admin") return {
    ok: false,
    error: "Solo administradores"
  };
  const C = await sql`select kyc, kyc_fecha from app.customers where kyc is not null and kyc <> '{}'::jsonb order by kyc_fecha asc nulls first`;
  const S = await sql`select payload, created_at from app.customer_kyc_submissions where customer_id is null order by created_at asc`;
  const L = [
    ...C.map((x)=>({
        f: x.kyc_fecha,
        r: kycFila(x.kyc, x.kyc_fecha)
      })),
    ...S.map((x)=>({
        f: x.created_at,
        r: kycFila(x.payload, x.created_at)
      }))
  ].sort((a, b)=>(a.f ? new Date(a.f).getTime() : 0) - (b.f ? new Date(b.f).getTime() : 0));
  return {
    ok: true,
    fuente: "supabase",
    headers: KYC_H,
    registros: L.map((x)=>x.r)
  };
}
