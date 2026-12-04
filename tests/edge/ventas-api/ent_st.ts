// ent_st.ts — MD-20 EFCH t2119u: transferencias en tránsito en «Entregar orden».
// Interruptor por usuario ~ent.e.st=1 (default OFF). Sin el token no salen en la lista y el servidor rechaza.
// Entregar llama el mismo camino de Completar/Recibir (runStkTransfer {recibir}) — no hay doble movimiento.
// El PDF es el acta de la transferencia (recibido_pdf kind=acta), con firma. Sin precios.
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { runStkTransfer } from "./serialtransfer.ts";
import { pdfActa } from "./recibido_pdf.ts";
import { borrarTmpEntrega } from "./adjuntos.ts";
import { ENT_ST_PERM, rutaSt, shapeStOrden, shapeStHecha, mergeEntListItems, sinPrecios } from "./ent_st_util.ts";
export { ENT_ST_PERM, rutaSt, shapeStOrden, shapeStHecha, mergeEntListItems, sinPrecios } from "./ent_st_util.ts";
const tsEC = (d)=>new Intl.DateTimeFormat("es-EC", {
    timeZone: "America/Guayaquil",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(d).replace(",", "") + " (EC)";
const TMP = "EntregaTmp";
const TIPOS = {
  paquete: "Paquete",
  persona: "Persona que recibe",
  guia: "Guía / ticket",
  ticket: "Ticket de envío",
  otro: "Foto",
  archivo: "Archivo"
};
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : "";
const b64d = (s)=>Uint8Array.from(atob(String(s || "").replace(/^data:[^,]*,/, "").replace(/\s/g, "")), (c)=>c.charCodeAt(0));
function b64e(u) {
  let s = "";
  for(let i = 0; i < u.length; i += 0x8000)s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
async function sellar(bytes, txt, png = false) {
  try {
    let im = await Image.decode(bytes);
    if (im.width > 1600) im = im.resize(1600, Image.RESIZE_AUTO);
    if (png) {
      const bg = new Image(im.width, im.height).fill(0xffffffff);
      bg.composite(im, 0, 0);
      im = bg;
    }
    const r = await fetch("https://cdn.jsdelivr.net/fontsource/fonts/roboto@latest/latin-700-normal.ttf");
    const f = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    if (!f) return {
      bytes,
      sellado: false
    };
    const fs = Math.max(18, Math.round(im.width / 36)), h = Math.round(fs * 1.7);
    const bar = new Image(im.width, h).fill(0x000000b4);
    im.composite(bar, 0, im.height - h);
    const t = await Image.renderText(f, fs, txt, 0xffffffff);
    im.composite(t, Math.round(fs * 0.5), im.height - h + Math.round((h - t.height) / 2));
    return {
      bytes: png ? await im.encode(1) : await im.encodeJPEG(82),
      sellado: true
    };
  } catch (_e) {
    return {
      bytes,
      sellado: false
    };
  }
}
export async function puedeEntSt(sql, actor) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false) return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  return m.includes(ENT_ST_PERM);
}
export async function nombreCompleto(sql, actor) {
  if (!actor) return "";
  try {
    const [e] = await sql`select nombre_completo from app.rp_empleado where lower(portal_user)=lower(${String(actor)}) and nombre_completo is not null limit 1`;
    if (e && e.nombre_completo) return String(e.nombre_completo);
  } catch (_e) {}
  try {
    const [c] = await sql`select v from app.settings where k='rp_nombres'`;
    const n = c?.v?.[String(actor).toLowerCase()];
    if (n) return String(n);
  } catch (_e) {}
  return String(actor);
}
async function docSt(sql, id) {
  const uid = U(id);
  if (!uid) return null;
  const [d] = await sql`select d.id, d.number, d.estado, d.tipo, d.cliente, d.ruc, d.tipo_documento, d.remarks, d.created_by, d.received_by,
      d.sent_at, d.completed_at, d.created_at, d.location_id, d.to_location_id,
      l.name desde, l2.name hacia
    from app.inv_docs d
    left join app.locations l on l.id=d.location_id
    left join app.locations l2 on l2.id=d.to_location_id
    where d.id=${uid}::uuid and d.tipo='transfer'`;
  return d || null;
}
async function exigirPermiso(sql, actor) {
  if (!await puedeEntSt(sql, actor)) throw new Error("«Transferencias en tránsito en Entregar orden» está apagado para tu usuario. El interruptor está en Usuarios.");
}
async function borrador(sql, d, actor) {
  let [e] = await sql`select * from app.st_entregas where doc_id=${d.id} and estado='borrador' order by creado_at desc limit 1`;
  if (!e) [e] = await sql`insert into app.st_entregas ${sql({
    doc_id: d.id,
    creado_por: actor
  })} returning *`;
  return e;
}
async function firmarAtts(ids, dep) {
  if (!ids.length) return {};
  const { sql, signPaths } = dep;
  const R = await sql`select id, storage_path from app.doc_attachments where id = any(${ids}::bigint[])`;
  const sg = await signPaths(R.map((x)=>x.storage_path));
  const o = {};
  for (const x of R)o[x.id] = sg[x.storage_path] || "";
  return o;
}
async function listarSts(sql) {
  const L = await sql`select d.id, d.number as order_number, coalesce(d.sent_at, d.created_at) as enviado_entregas_at,
      d.cliente, l.name as desde, l2.name as hacia,
      (select count(*)::int from app.inv_doc_lines x where x.doc_id=d.id) lineas,
      (select count(*)::int from app.st_entrega_fotos f join app.st_entregas e on e.id=f.entrega_id
        where e.doc_id=d.id and e.estado='borrador' and not f.quitada) fotos
    from app.inv_docs d
    left join app.locations l on l.id=d.location_id
    left join app.locations l2 on l2.id=d.to_location_id
    where d.tipo='transfer' and d.estado='en_transito'
    order by enviado_entregas_at desc nulls last, d.number desc
    limit 80`;
  return L.map(shapeStOrden);
}
async function listarHechas(sql) {
  const H = await sql`select d.id, d.number as order_number, e.entregado_at, e.entregado_por, e.receptor,
      d.cliente, l.name as desde, l2.name as hacia
    from app.st_entregas e
    join app.inv_docs d on d.id=e.doc_id
    left join app.locations l on l.id=d.location_id
    left join app.locations l2 on l2.id=d.to_location_id
    where e.estado='entregado' and e.entregado_at > now() - interval '3 days'
      and d.tipo='transfer'
    order by e.entregado_at desc
    limit 20`;
  const out = [];
  for (const x of H){
    const nom = x.entregado_por ? await nombreCompleto(sql, x.entregado_por) : null;
    out.push(shapeStHecha({
      ...x,
      entregado_por_nom: nom
    }));
  }
  return out;
}
export async function mergeEntList(sql, actor, base) {
  const on = await puedeEntSt(sql, actor);
  if (!on) return base;
  const sts = await listarSts(sql);
  const hechas = await listarHechas(sql);
  return {
    ordenes: mergeEntListItems(base.ordenes || [], sts),
    entregadas: (hechas || []).concat(base.entregadas || []).sort((a, b)=>(Date.parse(b && b.entregado_at || "") || 0) - (Date.parse(a && a.entregado_at || "") || 0)).slice(0, 20)
  };
}
async function completarSiHaceFalta(sql, d, b, actor) {
  if (d.estado === "completado") return {
    already: true,
    id: d.id,
    number: d.number
  };
  if (d.estado !== "en_transito") throw new Error("La transferencia no está en tránsito (" + d.estado + ")");
  try {
    const r = await runStkTransfer(sql, {
      recibir: d.id,
      lineas: b.lineas || []
    }, actor, d.location_id);
    return {
      already: false,
      ...r || {
        id: d.id,
        number: d.number
      }
    };
  } catch (e) {
    const msg = String(e && e.message || e);
    if (/Ya fue recibida|no está en tránsito/i.test(msg)) {
      const [x] = await sql`select id, number, estado from app.inv_docs where id=${d.id}::uuid`;
      if (x && x.estado === "completado") return {
        already: true,
        id: x.id,
        number: x.number
      };
    }
    throw e;
  }
}
async function armarActa(sql, d, e, dep, actor) {
  const { signPaths, guardarAdjunto } = dep;
  const L = await sql`select l.id, l.line_num, p.sku, coalesce(p.name, '') nombre, l.quantity::float cantidad, l.from_sub, l.to_sub
    from app.inv_doc_lines l left join app.products p on p.id=l.product_id where l.doc_id=${d.id} order by l.line_num`;
  let firmaB64 = null;
  if (e.firma_att) {
    const [a] = await sql`select storage_path from app.doc_attachments where id=${e.firma_att}`;
    if (a && a.storage_path) {
      const sg = await signPaths([
        a.storage_path
      ]);
      const url = sg[a.storage_path];
      if (url) {
        try {
          const r = await fetch(url);
          if (r.ok) firmaB64 = b64e(new Uint8Array(await r.arrayBuffer()));
        } catch (_e) {}
      }
    }
  }
  const entregadoNom = await nombreCompleto(sql, e.entregado_por || actor || d.received_by || d.created_by);
  const recLine = [
    e.receptor,
    e.cedula ? "C.I. " + e.cedula : "",
    e.entregado_at ? tsEC(new Date(e.entregado_at)) : ""
  ].filter(Boolean).join(" · ");
  const hs = L.map((l)=>l.to_sub).filter((x, i, a)=>x && a.indexOf(x) === i).join(", ");
  const hacia = (d.hacia || "") + (hs ? " · " + hs : "");
  const payload = {
    num: d.number || "",
    titulo: d.cliente ? d.tipo_documento || "ACTA DE ENTREGA Y RECEPCIÓN" : "ACTA DE ENTREGA Y RECEPCIÓN",
    fecha: String(e.entregado_at || d.completed_at || d.sent_at || d.created_at || "").slice(0, 10),
    cliente: d.cliente || "",
    ruc: d.ruc || "",
    desde: d.desde || "",
    hacia,
    entregado: entregadoNom,
    disclaimer: d.remarks ? String(d.remarks).replace(/\*\*/g, "").replace(/^\s*Disclaimer\s*\n/i, "").trim() : "",
    lineas: L.map((l)=>({
        nombre: l.nombre || "",
        sku: l.sku || "",
        cantidad: l.cantidad,
        from_sub: l.from_sub || "—",
        to_sub: l.to_sub || "—"
      })),
    firmas: [
      [
        "Entregado por · MINECORE",
        entregadoNom
      ],
      {
        0: "Recibido por" + (d.cliente ? " · " + d.cliente : ""),
        1: recLine || "Nombre, C.I. y fecha",
        2: !recLine,
        b64: firmaB64
      }
    ]
  };
  const bytes = await pdfActa(payload);
  const nombre = "Acta de entrega-recepción - " + (d.number || "ST") + ".pdf";
  const a = await guardarAdjunto(sql, "st", d.id, nombre, b64e(bytes), actor, "Minecore");
  await sql`update app.st_entregas set pdf_att=${a.id} where id=${e.id}`;
  const U = await firmarAtts([
    a.id
  ], {
    sql,
    signPaths
  });
  return {
    pdf: {
      id: a.id,
      nombre,
      url: U[a.id] || ""
    }
  };
}
/** Intenta atender una op ent_* si es de transferencia. null = seguir con el flujo de OV. */ export async function tryEntSt(op, b, sql, actor, dep) {
  if (op === "ent_list") return null;
  if (op === "ent_hist" || op === "ent_cliente") return null;
  if (op === "ent_quitar") {
    const [f] = await sql`select f.id, f.att_id, e.doc_id
      from app.st_entrega_fotos f join app.st_entregas e on e.id=f.entrega_id
      where f.id=${Number(b.foto_id)} and e.estado='borrador'`;
    if (!f) return null;
    await exigirPermiso(sql, actor);
    await sql`update app.st_entrega_fotos set quitada=true where id=${f.id}`;
    if (f.att_id) {
      const n = await borrarTmpEntrega(sql, [
        f.att_id
      ]).catch(()=>0);
      if (!n) await sql`delete from app.doc_attachments where id=${f.att_id}`;
    }
    return {
      quitada: true
    };
  }
  const d = await docSt(sql, b.id);
  if (!d) return null;
  await exigirPermiso(sql, actor);
  if (op === "ent_get") {
    const L = await sql`select l.id, l.line_num, p.sku, coalesce(p.name,'') nombre, l.quantity::float cantidad, l.from_sub, l.to_sub
      from app.inv_doc_lines l left join app.products p on p.id=l.product_id where l.doc_id=${d.id} order by l.line_num`;
    const [e] = d.estado === "completado" ? await sql`select * from app.st_entregas where doc_id=${d.id} and estado='entregado' order by entregado_at desc nulls last limit 1` : await sql`select * from app.st_entregas where doc_id=${d.id} and estado='borrador' order by creado_at desc limit 1`;
    const F = e ? await sql`select f.id, f.tipo, f.att_id, f.capturada_at, a.nombre from app.st_entrega_fotos f left join app.doc_attachments a on a.id=f.att_id where f.entrega_id=${e.id} and not f.quitada order by f.id` : [];
    const Uurls = await firmarAtts(F.map((f)=>f.att_id).concat(e && e.firma_att ? [
      e.firma_att
    ] : []).concat(e && e.pdf_att ? [
      e.pdf_att
    ] : []), {
      sql,
      signPaths: dep.signPaths
    });
    const out = {
      kind: "st",
      orden: {
        id: d.id,
        order_number: d.number,
        cliente: [
          d.cliente,
          rutaSt(d)
        ].filter(Boolean).join(" · "),
        desde: d.desde || "",
        hacia: d.hacia || "",
        estado: d.estado,
        tipo_documento: d.tipo_documento || "ACTA DE ENTREGA Y RECEPCIÓN",
        entregado_at: e && e.estado === "entregado" ? e.entregado_at : d.estado === "completado" ? d.completed_at : null,
        entregado_por: e && e.entregado_por ? await nombreCompleto(sql, e.entregado_por) : null
      },
      lineas: L.map((l)=>({
          id: l.id,
          line_num: l.line_num,
          sku: l.sku,
          nombre: l.nombre,
          cantidad: l.cantidad,
          from_sub: l.from_sub || "",
          to_sub: l.to_sub || ""
        })),
      entrega: e ? {
        id: e.id,
        receptor: e.receptor,
        cedula: e.cedula,
        firma_url: e.firma_att ? Uurls[e.firma_att] : null,
        firma_ts: e.firma_at ? tsEC(new Date(e.firma_at)) : null,
        pdf_url: e.pdf_att ? Uurls[e.pdf_att] : null
      } : null,
      fotos: F.map((f)=>({
          id: f.id,
          tipo: f.tipo,
          nombre: f.nombre,
          url: Uurls[f.att_id],
          ts: tsEC(new Date(f.capturada_at)),
          capturada_at: f.capturada_at
        }))
    };
    const bad = sinPrecios(out);
    if (bad.length) throw new Error("No se exponen precios en la entrega de una transferencia");
    return out;
  }
  if (op === "ent_foto") {
    if (d.estado === "completado") {
      const [ya] = await sql`select 1 from app.st_entregas where doc_id=${d.id} and estado='entregado' limit 1`;
      if (ya) throw new Error("La transferencia ya fue entregada");
    }
    if (d.estado !== "en_transito" && d.estado !== "completado") throw new Error("Solo se entrega una transferencia en tránsito");
    const e = await borrador(sql, d, actor), now = new Date(), tipo = TIPOS[b.tipo] ? b.tipo : "otro";
    const [n] = await sql`select count(*)::int n from app.st_entrega_fotos where entrega_id=${e.id}`;
    const raw = b64d(b.base64), mime = String(b.mime || ""), nom0 = String(b.nombre || "").replace(/[^\w.\- ]+/g, "_").slice(0, 80);
    if (!raw.length || raw.length > 15e6) throw new Error("Archivo vacío o de más de 15 MB");
    const esImg = !mime || /^image\/(jpe?g|png|webp|heic|heif|gif|bmp)/i.test(mime);
    if (!esImg) {
      if (!/pdf/i.test(mime) && !/\.pdf$/i.test(nom0)) throw new Error("Solo fotos o PDF: todo queda dentro del PDF del acta");
      const a = await dep.guardarAdjunto(sql, "st", d.id, `Entrega ${d.number} archivo ${n.n + 1} ${(nom0 || "archivo").replace(/\.pdf$/i, "")}.pdf`, b64e(raw), actor, TMP);
      const [f] = await sql`insert into app.st_entrega_fotos ${sql({
        entrega_id: e.id,
        tipo: "archivo",
        att_id: a.id,
        capturada_at: now,
        por: actor
      })} returning id`;
      const Uurls = await firmarAtts([
        a.id
      ], {
        sql,
        signPaths: dep.signPaths
      });
      return {
        foto: {
          id: f.id,
          tipo: "archivo",
          nombre: nom0 || a.nombre,
          url: Uurls[a.id],
          ts: tsEC(now),
          capturada_at: now.toISOString(),
          sellada: false
        }
      };
    }
    const st = await sellar(raw, tsEC(now) + " · " + TIPOS[tipo] + " · " + d.number);
    if (!st.sellado && b.mime && !/jpe?g|png/i.test(mime)) throw new Error("No se pudo leer esa imagen; sube JPG o PNG");
    const a = await dep.guardarAdjunto(sql, "st", d.id, `Entrega ${d.number} foto ${n.n + 1} ${tipo}.jpg`, b64e(st.bytes), actor, TMP);
    const [f] = await sql`insert into app.st_entrega_fotos ${sql({
      entrega_id: e.id,
      tipo,
      att_id: a.id,
      capturada_at: now,
      por: actor
    })} returning id`;
    const Uurls = await firmarAtts([
      a.id
    ], {
      sql,
      signPaths: dep.signPaths
    });
    return {
      foto: {
        id: f.id,
        tipo,
        url: Uurls[a.id],
        ts: tsEC(now),
        capturada_at: now.toISOString(),
        sellada: st.sellado
      }
    };
  }
  if (op === "ent_firma") {
    if (d.estado === "completado") {
      const [ya] = await sql`select 1 from app.st_entregas where doc_id=${d.id} and estado='entregado' limit 1`;
      if (ya) throw new Error("La transferencia ya fue entregada");
    }
    const rec = String(b.receptor || "").trim().slice(0, 120);
    if (rec.length < 3) throw new Error("Escribe el nombre de quien recibe");
    const ced = String(b.cedula || "").replace(/\D/g, "").slice(0, 13) || null;
    const e = await borrador(sql, d, actor), now = new Date();
    const st = await sellar(b64d(b.base64), tsEC(now) + " · " + rec + (ced ? " · C.I. " + ced : ""), true);
    const a = await dep.guardarAdjunto(sql, "st", d.id, `Entrega ${d.number} firma.png`, b64e(st.bytes), actor, TMP);
    await sql`update app.st_entregas set receptor=${rec}, cedula=${ced}, firma_att=${a.id}, firma_at=${now} where id=${e.id}`;
    if (e.firma_att && Number(e.firma_att) !== Number(a.id)) await borrarTmpEntrega(sql, [
      e.firma_att
    ]).catch(()=>0);
    const Uurls = await firmarAtts([
      a.id
    ], {
      sql,
      signPaths: dep.signPaths
    });
    return {
      firma: {
        url: Uurls[a.id],
        ts: tsEC(now),
        firmada_at: now.toISOString(),
        receptor: rec,
        cedula: ced,
        sellada: st.sellado
      }
    };
  }
  if (op === "ent_save") {
    const [ya] = await sql`select * from app.st_entregas where doc_id=${d.id} and estado='entregado' order by entregado_at desc limit 1`;
    if (ya) {
      let pdf = null;
      if (ya.pdf_att) {
        const U0 = await firmarAtts([
          ya.pdf_att
        ], {
          sql,
          signPaths: dep.signPaths
        });
        const [a0] = await sql`select id, nombre from app.doc_attachments where id=${ya.pdf_att}`;
        pdf = {
          id: ya.pdf_att,
          nombre: a0 && a0.nombre,
          url: U0[ya.pdf_att] || ""
        };
      }
      return {
        entregada: true,
        kind: "st",
        already: true,
        entregado_at: ya.entregado_at,
        ts: tsEC(new Date(ya.entregado_at || Date.now())),
        pdf,
        pdf_pendiente: !pdf
      };
    }
    if (d.estado !== "en_transito" && d.estado !== "completado") throw new Error("Solo se entrega una transferencia en tránsito");
    const [e] = await sql`select * from app.st_entregas where doc_id=${d.id} and estado='borrador' order by creado_at desc limit 1`;
    if (!e) throw new Error("Toma una foto o pide la firma de quien recibe");
    const [nf] = await sql`select count(*)::int n from app.st_entrega_fotos where entrega_id=${e.id} and not quitada`;
    if (!nf.n && !e.firma_att) throw new Error("Falta evidencia: toma al menos una foto o pide la firma de quien recibe");
    if (!e.firma_att && b.receptor) {
      const rec = String(b.receptor).trim().slice(0, 120), ced = String(b.cedula || "").replace(/\D/g, "").slice(0, 13) || null;
      if (rec.length >= 3) {
        await sql`update app.st_entregas set receptor=${rec}, cedula=${ced} where id=${e.id}`;
        e.receptor = rec;
        e.cedula = ced;
      }
    }
    const now = b.entregado_at && /^TEST_|^SYS_/.test(String(b.via || "")) ? new Date(b.entregado_at) : new Date(), g = b.gps || {};
    const rec = await completarSiHaceFalta(sql, d, b, actor);
    await sql`update app.st_entregas set estado='entregado', entregado_at=${now}, entregado_por=${actor}, lat=${Number.isFinite(+g.lat) ? +g.lat : null}, lng=${Number.isFinite(+g.lng) ? +g.lng : null}, gps_acc=${Number.isFinite(+g.acc) ? +g.acc : null}, nota=${b.nota ? String(b.nota).slice(0, 500) : null} where id=${e.id} and estado='borrador'`;
    const [okE] = await sql`select * from app.st_entregas where id=${e.id}`;
    if (okE && okE.estado !== "entregado") {
      // carrera: otro pulsó primero
      const [otra] = await sql`select * from app.st_entregas where doc_id=${d.id} and estado='entregado' order by entregado_at desc limit 1`;
      if (otra) return {
        entregada: true,
        kind: "st",
        already: true,
        entregado_at: otra.entregado_at,
        ts: tsEC(new Date(otra.entregado_at || now)),
        pdf: null,
        pdf_pendiente: true
      };
      throw new Error("No se pudo registrar la entrega");
    }
    if (dep.audit) await dep.audit("st_entregar", d.id, {
      number: d.number,
      receptor: e.receptor,
      cedula: e.cedula,
      fotos: nf.n,
      already_recibida: !!rec.already
    });
    // Espejo inFlow apagado: enqueue deja constancia simulada, no mueve inFlow.
    if (!rec.already && dep.enqueue) await dep.enqueue("upsertTransfer", d.id).catch(()=>null);
    let pr = null, err = "";
    for (const _try of [
      1,
      2
    ]){
      try {
        pr = await armarActa(sql, d, okE || e, dep, actor);
        if (pr && pr.pdf) break;
        err = "sin PDF";
        pr = null;
      } catch (x) {
        err = String(x && x.message || x);
        pr = null;
      }
    }
    if (!pr && dep.audit) await dep.audit("st_entregar_pdf_pendiente", d.id, {
      error: err.slice(0, 300)
    }).catch(()=>null);
    return {
      entregada: true,
      kind: "st",
      already: !!rec.already,
      entregado_at: now.toISOString(),
      ts: tsEC(now),
      pdf: pr ? pr.pdf : null,
      pdf_pendiente: !pr,
      aviso: pr ? undefined : "Entrega registrada. El acta no se pudo armar todavía; se puede regenerar."
    };
  }
  if (op === "ent_pdf") {
    const [e] = b.entrega_id ? await sql`select * from app.st_entregas where id=${b.entrega_id}::uuid and doc_id=${d.id}` : await sql`select * from app.st_entregas where doc_id=${d.id} and estado='entregado' order by entregado_at desc nulls last limit 1`;
    if (!e) throw new Error("No hay entrega registrada");
    if (e.pdf_att && !b.regen) {
      const U0 = await firmarAtts([
        e.pdf_att
      ], {
        sql,
        signPaths: dep.signPaths
      });
      const [a0] = await sql`select id, nombre from app.doc_attachments where id=${e.pdf_att}`;
      return {
        pdf: {
          id: e.pdf_att,
          nombre: a0 && a0.nombre,
          url: U0[e.pdf_att] || ""
        }
      };
    }
    const pr = await armarActa(sql, d, e, dep, actor);
    return pr;
  }
  return null;
}
