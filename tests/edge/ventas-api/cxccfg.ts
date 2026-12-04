import { mcRound } from './round.ts';
// t855
// b345-cxc: Cobranza (CxC) sin Apps Script. cxc_config = cartera Supabase + app.cxc_config + destinatarios de la ficha única (app.customer_contacts).
// Rumi Drilling: nunca en la lista normal (va en cxc_cartera.judicial «En proceso judicial»).
import { cartera } from "./reportes.ts";
export async function cxcCfg(op, b, sql, actor) {
  if (op === "cxc_config" && b.customer_id) {
    const id = String(b.customer_id);
    const [cfg] = await sql`select * from app.v_cxc_cliente where customer_id=${id}::uuid`;
    const [cu] = await sql`select id, trim(name) name, credit_days, credit_days_original, bloqueado, bloqueo_motivo, bloqueo_fecha, bloqueo_por, email, phone from app.customers where id=${id}::uuid`;
    if (!cu) throw new Error("Cliente no encontrado");
    const defs = {};
    for (const d of (await sql`select clave, valor, descripcion from app.cxc_defaults`))defs[d.clave] = {
      valor: d.valor,
      descripcion: d.descripcion
    };
    const decisiones = await sql`select id, accion, dias_ext, hasta, dias_mora, por, created_at from app.cxc_mora_decision where customer_id=${id}::uuid order by created_at desc limit 50`;
    const log = await sql`select accion, motivo, por, at from app.customer_cobranza_log where customer_id=${id}::uuid order by at desc limit 50`;
    const [dest] = await sql`select * from app.cobranza_destino(${id}::uuid)`;
    const contactos = await sql`select name nombre, role rol, cargo, email, coalesce(nullif(whatsapp,''),phone) whatsapp, recibe_cobranza from app.customer_contacts where customer_id=${id}::uuid order by recibe_cobranza desc nulls last, name`;
    const envios = await sql`select at, nivel, mora, total_vencido, para, dry, resultado, origen from app.cxc_envios where lower(trim(cliente))=lower(${cu.name}) order by at desc limit 20`;
    const cart = await cartera("cxc_cartera", {
      customer_id: id
    }, sql);
    const c0 = (cart.clientes || []).find((x)=>x.customer_id === id) || {
      facturas: [],
      vencido: 0,
      saldo: 0
    };
    return {
      ficha: {
        cliente: cu,
        config: cfg || null,
        defaults: defs,
        decisiones,
        log,
        destino: dest || null,
        contactos,
        envios,
        cartera: {
          facturas: c0.facturas || [],
          vencido: c0.vencido || 0,
          saldo: c0.saldo || 0
        }
      }
    };
  }
  if (op === "cxc_config") {
    const cart = await cartera("cxc_cartera", {}, sql);
    const conf = await sql`select x.*, coalesce((select json_agg(json_build_object('nombre',k.name,'rol',k.role,'email',k.email,'whatsapp',coalesce(nullif(k.whatsapp,''),k.phone)))
        from app.customer_contacts k where k.customer_id=x.customer_id and (k.recibe_cobranza or k.role ~ '(cobranzas|contador|facturacion)')),'[]') dest, d.wa d_wa, d.email d_em, d.wa_origen, d.email_origen, d.kyc d_kyc from app.v_cxc_cliente x left join lateral app.cobranza_destino(x.customer_id) d on true`;
    const byId = {};
    for (const c of cart.clientes)byId[c.customer_id] = c;
    const actas = {}; // b362-actas
    for (const a of (await sql`select cliente, to_char(fecha at time zone 'America/Guayaquil','YYYY-MM-DD') f from app.cxc_actas`))actas[String(a.cliente).trim().toLowerCase()] = a.f;
    const tp = {};
    for (const t of (await sql`select clave, saludo from app.cxc_mensajes where clave ~ '^(WA[1-5]|WHATSAPP)$'`))tp[t.clave] = t.saludo || "";
    const waTpls = {};
    for(let lv = 1; lv <= 5; lv++)waTpls[lv] = tp["WA" + lv] || tp.WHATSAPP || ""; // = getCxcConfig de Apps Script
    const out = conf.filter((r)=>!/rumi/i.test(r.cliente)).map((r)=>{
      const c = byId[r.customer_id] || {
        facturas: [],
        vencido: 0,
        saldo: 0,
        max_dias: 0
      };
      const facturas = c.facturas.map((f)=>({
          factura: f.factura,
          ov: f.ov,
          total: f.total,
          pagado: f.pagado,
          saldo: f.saldo,
          mora: f.dias
        })).sort((a, b)=>b.mora - a.mora);
      const dest = r.dest || [];
      // EFCH t594: por canal, contacto de Pagos del formulario KYC si existe; si no, el ya configurado (app.cobranza_destino)
      const em = r.d_em || "";
      const wa = r.d_wa || "";
      const maxMora = Math.max(0, ...facturas.map((f)=>f.mora));
      return {
        cliente: r.cliente,
        customer_id: r.customer_id,
        activo: r.activo,
        emails: em,
        frecuencia: r.frecuencia_ef,
        frecuenciaPropia: r.frecuencia,
        excluido: !!r.excluido_ef,
        escalamiento: r.escalamiento,
        ultimoEnvio: r.ultimo_envio ? new Date(r.ultimo_envio).toISOString().slice(0, 10) : "",
        ultimoAuto: r.ultimo_auto ? new Date(r.ultimo_auto).toISOString().slice(0, 10) : "",
        noMolestar: !!r.no_molestar,
        nivel: r.nivel || "",
        whatsapp: wa,
        origen: {
          whatsapp: r.wa_origen,
          email: r.email_origen
        },
        formulario: !!r.d_kyc,
        procesoLegal: r.proceso_legal,
        facturas,
        actaAprobada: actas[String(r.cliente).trim().toLowerCase()] || "",
        destinatarios: dest,
        vencido: c.vencido || 0,
        porVencer: mcRound(((c.saldo || 0) - (c.vencido || 0)) * 100) / 100,
        maxMora,
        nFacturas: facturas.length,
        nivelNum: r.proceso_legal || maxMora > 250 ? 5 : maxMora > 90 ? 4 : maxMora > 60 ? 3 : maxMora > 30 ? 2 : 1
      };
    }).sort((a, b)=>b.vencido - a.vencido);
    return {
      clientes: out,
      waTemplates: waTpls,
      judicial: cart.judicial ? {
        etiqueta: "En proceso judicial",
        saldo: cart.judicial.saldo,
        clientes: cart.judicial.clientes
      } : null,
      fuente: "supabase"
    };
  }
  if (op === "cxc_update") {
    const campo = String(b.campo || "");
    if (campo.startsWith("default:")) {
      const k = campo.slice(8);
      const n = parseInt(b.valor, 10);
      if (![
        "frecuencia",
        "mora_aviso_dias",
        "autobloqueo_dias",
        "gracia_desbloqueo_dias"
      ].includes(k) || !(n > 0 && n < 1000)) throw new Error("Valor por defecto inválido");
      if (k === "frecuencia" && ![
        7,
        14,
        21,
        28
      ].includes(n)) throw new Error("La cadencia debe ser 7, 14, 21 o 28 días");
      await sql`update app.cxc_defaults set valor=${n}, updated_at=now(), updated_by=${actor || "portal"} where clave=${k}`;
      return {
        campo,
        valor: n
      };
    }
    let cli = String(b.cliente || "").trim();
    if (b.customer_id) {
      const [x] = await sql`select cliente from app.cxc_config where customer_id=${String(b.customer_id)}::uuid`;
      if (x) cli = x.cliente;
    }
    let v = b.valor;
    const SI = (x)=>x === true || String(x).toUpperCase() === "SI";
    const col = {
      activo: "activo",
      emails: "emails",
      frecuencia: "frecuencia",
      escalamiento: "escalamiento",
      whatsapp: "whatsapp",
      proceso: "proceso_legal",
      no_molestar: "no_molestar",
      mora_aviso_dias: "mora_aviso_dias",
      autobloqueo_dias: "autobloqueo_dias",
      gracia_desbloqueo_dias: "gracia_desbloqueo_dias",
      excluir_mora: "excluir_mora",
      nota: "nota"
    }[campo];
    if (!col) throw new Error("Campo inválido: " + campo);
    if ([
      "activo",
      "escalamiento",
      "proceso",
      "no_molestar",
      "excluir_mora"
    ].includes(campo)) v = SI(v);
    else if (campo === "frecuencia") v = v === "" || v === null ? null : [
      7,
      14,
      21,
      28
    ].includes(parseInt(v, 10)) ? parseInt(v, 10) : 7; // t855: vacío = por defecto; los automáticos salen los lunes
    else if (/^(mora_aviso_dias|autobloqueo_dias|gracia_desbloqueo_dias)$/.test(campo)) {
      v = v === "" || v === null ? null : parseInt(v, 10);
      if (v !== null && !(v > 0 && v < 1000)) throw new Error("Días inválidos");
    } else if (campo === "nota") v = String(v || "").slice(0, 1000);
    else if (campo === "whatsapp") v = String(v).split(/[,;\s]+/).map((x)=>x.replace(/\D/g, "")).filter((x)=>x.length >= 8).join(", ");
    else if (campo === "emails") v = String(v).split(/[,;\s]+/).filter((x)=>/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).join(", ");
    const r = await sql`update app.cxc_config set ${sql({
      [col]: v,
      updated_at: new Date(),
      updated_by: actor || "portal"
    })} where lower(trim(cliente))=lower(${cli}) returning cliente`;
    if (!r.length) throw new Error("Cliente no encontrado: " + cli);
    return {
      cliente: cli,
      campo,
      valor: v
    };
  }
  if (op === "cxc_acta_get") {
    const [a] = await sql`select * from app.cxc_actas where lower(trim(cliente))=lower(trim(${String(b.cliente || "")}))`;
    if (!a) throw new Error("Este cliente no tiene acta aprobada");
    const out = {
      cliente: a.cliente,
      filename: a.archivo,
      fecha: a.fecha,
      meses: a.meses,
      tasa: Number(a.tasa),
      monto: Number(a.monto),
      firmante: a.firmante || "martin",
      repNombre: a.rep_nombre || "",
      repCedula: a.rep_cedula || "",
      repCiudad: a.rep_ciudad || "",
      clienteRuc: a.cliente_ruc || "",
      repEmail: a.rep_email || ""
    };
    if (b.conPdf !== false) out.url = await actaUrl(a.storage_path);
    return out;
  }
  if (op === "cxc_acta_save") {
    const cli = String(b.cliente || "").trim();
    const bytes = Uint8Array.from(atob(String(b.b64 || "")), (c)=>c.charCodeAt(0));
    if (!cli) throw new Error("Falta el cliente");
    if (bytes.length < 500 || bytes.length > 10e6 || String.fromCharCode(...bytes.slice(0, 4)) !== "%PDF") throw new Error("PDF inválido");
    const monto = mcRound((Number(b.monto) || 0) * 100) / 100;
    if (!(monto > 0)) throw new Error("El cliente no tiene cartera vencida");
    const archivo = "ACTA_TRANSACCIONAL_" + cli.replace(/[^A-Za-z0-9]+/g, "_") + ".pdf";
    const path = `actas/${crypto.randomUUID()}-${archivo}`;
    const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const upr = await fetch(`${SB}/storage/v1/object/inflow/${path}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + SK,
        apikey: SK,
        "Content-Type": "application/pdf"
      },
      body: bytes
    });
    if (!upr.ok) throw new Error("Storage: " + (await upr.text()).slice(0, 200));
    const [c] = await sql`select id from app.customers where lower(trim(name))=lower(trim(${cli})) limit 1`;
    const v = {
      meses: Math.max(1, Math.min(360, parseInt(b.meses, 10) || 24)),
      tasa: Math.max(0, Math.min(1000, parseFloat(b.tasa) || 8)),
      cuota: Number(b.cuota) || null,
      firmante: String(b.firmante || "martin"),
      rn: String(b.repNombre || ""),
      rc: String(b.repCedula || ""),
      ry: String(b.repCiudad || ""),
      ru: String(b.clienteRuc || ""),
      re: String(b.repEmail || "")
    };
    const [r] = await sql`insert into app.cxc_actas as x (cliente, customer_id, storage_path, archivo, fecha, meses, tasa, monto, cuota, firmante, rep_nombre, rep_cedula, rep_ciudad, cliente_ruc, rep_email, aprobado_por)
      values (${cli}, ${c?.id || null}, ${path}, ${archivo}, now(), ${v.meses}, ${v.tasa}, ${monto}, ${v.cuota}, ${v.firmante}, ${v.rn}, ${v.rc}, ${v.ry}, ${v.ru}, ${v.re}, ${actor})
      on conflict (cliente) do update set historial = x.historial || jsonb_build_array(jsonb_build_object('storage_path',x.storage_path,'fecha',x.fecha,'meses',x.meses,'tasa',x.tasa,'monto',x.monto,'aprobado_por',x.aprobado_por)),
        customer_id=excluded.customer_id, storage_path=excluded.storage_path, archivo=excluded.archivo, fecha=now(), meses=excluded.meses, tasa=excluded.tasa, monto=excluded.monto, cuota=excluded.cuota, firmante=excluded.firmante,
        rep_nombre=excluded.rep_nombre, rep_cedula=excluded.rep_cedula, rep_ciudad=excluded.rep_ciudad, cliente_ruc=excluded.cliente_ruc, rep_email=excluded.rep_email, aprobado_por=excluded.aprobado_por
      returning to_char(fecha at time zone 'America/Guayaquil','YYYY-MM-DD HH24:MI') fecha`;
    return {
      cliente: cli,
      fecha: r.fecha,
      cuota: v.cuota,
      meses: v.meses,
      tasa: v.tasa,
      monto
    };
  }
  if (op === "cxc_acta") {
    const [n] = await sql`select archivo, storage_path from app.cxc_actas where lower(trim(cliente))=lower(trim(${String(b.cliente || "")}))`; // b362-actas
    if (n) return {
      acta: {
        nombre: n.archivo,
        url: await actaUrl(n.storage_path)
      }
    };
    const a = null; // b552s: sheets.actas retirada; app.cxc_actas es la única fuente (RUMI ya migrada)
    if (!a) return {
      acta: null
    };
    const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const r = await fetch(`${SB}/storage/v1/object/sign/inflow/${a.storage_path.split("/").map(encodeURIComponent).join("/")}`, {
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
    if (!j.signedURL) throw new Error("No se pudo firmar el acta");
    return {
      acta: {
        nombre: a.archivo,
        url: SB + "/storage/v1" + j.signedURL
      }
    };
  }
  return null;
}
async function actaUrl(path) {
  const SB = Deno.env.get("SUPABASE_URL"), SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${SB}/storage/v1/object/sign/inflow/${path.split("/").map(encodeURIComponent).join("/")}`, {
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
  if (!j.signedURL) throw new Error("No se pudo firmar el acta");
  return SB + "/storage/v1" + j.signedURL;
}
