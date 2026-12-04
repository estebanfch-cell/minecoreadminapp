import { mcRound } from './round.ts';
// b438 EFCH t938: solo se guarda el PDF «Recibido» (fotos/firma/PDFs subidos son temporales y quedan dentro del PDF).
// entregas.ts — b353 EFCH t624–t628: «Entregar orden» (recibido firmado). Supabase es el original: fotos y firma en Storage (adjuntos de la OV)
// con hora de captura registrada por el SERVIDOR (estampada en la imagen y guardada en app.so_entrega_fotos / app.so_entregas).
// El PDF «Recibido» lo arma el portal con el mismo generador del PDF de la OV (+ cuadro «Recibido por») y aquí se guarda como adjunto.
// Al firmar: la OV queda ENVIADA (so_shipments + shipped_date) y ENTREGADA (entregado_at/por). Espejo inFlow solo si la OV existe en inFlow.
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { pdfRecibido, cargarImg, setLigero } from "./recibido_pdf.ts";
import { borrarTmpEntrega } from "./adjuntos.ts"; // b438 EFCH t938: solo queda el PDF Recibido
import { tryEntSt, mergeEntList } from "./ent_st.ts"; // MD-20 t2119u: ST en tránsito en Entregas
import { PDFDocument } from "https://esm.sh/pdf-lib@1.17.1?target=deno";
export const CIERRE_SIN_ACTA_PERM = "~ent.e.cerrar_sin_acta=1"; // t2195u: interruptor por usuario (apagado por defecto)
const TMP = "EntregaTmp"; // b355: PDF Recibido en el servidor con precios reales
let FONT = null;
async function font() {
  if (FONT) return FONT;
  try {
    const r = await fetch("https://cdn.jsdelivr.net/fontsource/fonts/roboto@latest/latin-700-normal.ttf");
    if (r.ok) FONT = new Uint8Array(await r.arrayBuffer());
  } catch (_e) {}
  return FONT;
}
export const tsEC = (d)=>new Intl.DateTimeFormat("es-EC", {
    timeZone: "America/Guayaquil",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(d).replace(",", "") + " (EC)";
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
    const f = await font();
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
const TIPOS = {
  paquete: "Paquete",
  persona: "Persona que recibe",
  guia: "Guía / ticket",
  ticket: "Ticket de envío",
  otro: "Foto",
  archivo: "Archivo"
};
export async function puedeCerrarSinActa(sql, actor) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false || u.rol === "cliente" || u.rol === "proveedor") return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  return m.includes(CIERRE_SIN_ACTA_PERM);
}
export async function entregas(op, b, sql, actor, dep) {
  if (!/^ent_/.test(op)) return null;
  if (op !== "ent_list" && op !== "ent_hist" && op !== "ent_cliente" && op !== "ent_cerrar_sin_acta") {
    const st = await tryEntSt(op, b, sql, actor, dep); // MD-20
    if (st) return st;
  }
  const { guardarAdjunto, enqueue, audit, signPaths, self, autoPack } = dep;
  const so = async (id)=>{
    const [s] = await sql`select s.id, s.order_number, s.is_quote, s.is_cancelled, s.inflow_id, s.shipped_date, s.entregado_at, s.entregado_por, c.name cliente from app.sales_orders s left join app.customers c on c.id=s.customer_id where s.id=${String(id || "")}::uuid`;
    if (!s || /rumi/i.test(String(s.cliente || ""))) throw new Error("Orden no existe");
    if (s.is_quote) throw new Error("Solo órdenes de venta");
    return s;
  };
  const borrador = async (s)=>{
    let [e] = await sql`select * from app.so_entregas where sales_order_id=${s.id} and estado='borrador' order by creado_at desc limit 1`;
    if (!e) [e] = await sql`insert into app.so_entregas ${sql({
      sales_order_id: s.id,
      creado_por: actor
    })} returning *`;
    return e;
  };
  const firmar = async (ids)=>{
    if (!ids.length) return {};
    const R = await sql`select id, storage_path from app.doc_attachments where id = any(${ids}::bigint[])`;
    const sg = await signPaths(R.map((x)=>x.storage_path));
    const o = {};
    for (const x of R)o[x.id] = sg[x.storage_path] || "";
    return o;
  };
  if (op === "ent_list") {
    const L = await sql`select s.id, s.order_number, s.order_date, c.name cliente, v.pick_estado, v.pack_estado, v.ship_estado, s.shipped_date, s.entregado_at,
        (select count(*)::int from app.sales_order_lines l where l.sales_order_id=s.id) lineas, (select count(*)::int from app.so_entrega_fotos f join app.so_entregas e on e.id=f.entrega_id where e.sales_order_id=s.id and e.estado='borrador' and not f.quitada) fotos,
        coalesce(
          (select min(a.at) from app.so_audit a where a.sales_order_id=s.id and a.op in ('auto_pack','pack')),
          (select min(k.packed_at) from app.so_packages k where k.sales_order_id=s.id),
          (select max(p.pick_date) from app.so_pick_lines p where p.sales_order_id=s.id),
          (select max(a.at) from app.so_audit a where a.sales_order_id=s.id and a.op='pick')
        ) as enviado_entregas_at
      from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.v_so_status v on v.sales_order_id=s.id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and s.entregado_at is null and coalesce(c.name,'') not ilike '%rumi%' and coalesce(s.estado,'')<>'cerrada'
        and ((coalesce(v.ship_estado,'')<>'enviado' and (v.pack_estado='completo' or (${!!b.incluir_preparadas} and v.pick_estado='completo')))
          or (v.ship_estado='enviado' and s.shipped_date > now() - interval '7 days'))
      order by enviado_entregas_at desc nulls last, s.order_number desc limit 80`; /* t2112u: sin filtro de 120d sobre order_date (ocultaba splits viejos ya preparados); orden por envío Preparar→Entregas */ 
    const H = await sql`select s.id, s.order_number, c.name cliente, s.entregado_at, s.entregado_por, e.receptor, coalesce(e.sin_acta,false) sin_acta, e.cierre_motivo from app.sales_orders s left join app.customers c on c.id=s.customer_id
      left join lateral (select receptor, (x.cierre_sin_acta and x.firma_att is null and x.pdf_att is null) sin_acta, x.cierre_motivo from app.so_entregas x where x.sales_order_id=s.id and x.estado='entregado' order by x.entregado_at desc limit 1) e on true
      where s.entregado_at > now() - interval '3 days' and not coalesce(s.is_cancelled,false) and coalesce(s.estado,'')<>'cancelada' and exists (select 1 from app.so_entregas z where z.sales_order_id=s.id and z.estado='entregado') and coalesce(c.name,'') not ilike '%rumi%' order by s.entregado_at desc limit 20`; // b439
    return await mergeEntList(sql, actor, {
      ordenes: L,
      entregadas: H
    }); /* MD-20 t2119u: si ~ent.e.st=1, mezcla transferencias en tránsito (orden por sent_at) */ 
  }
  if (op === "ent_get") {
    const s = await so(b.id);
    const L = await sql`select l.line_num, l.sku, coalesce(l.description, p.name) nombre, l.quantity::float cantidad from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=${s.id} order by l.line_num`;
    const [e] = await sql`select * from app.so_entregas where sales_order_id=${s.id} and estado='borrador' order by creado_at desc limit 1`;
    const F = e ? await sql`select f.id, f.tipo, f.att_id, f.capturada_at, a.nombre from app.so_entrega_fotos f left join app.doc_attachments a on a.id=f.att_id where f.entrega_id=${e.id} and not f.quitada order by f.id` : [];
    const U = await firmar(F.map((f)=>f.att_id).concat(e && e.firma_att ? [
      e.firma_att
    ] : []));
    return {
      orden: s,
      lineas: L,
      entrega: e ? {
        id: e.id,
        receptor: e.receptor,
        cedula: e.cedula,
        firma_url: e.firma_att ? U[e.firma_att] : null,
        firma_ts: e.firma_at ? tsEC(new Date(e.firma_at)) : null
      } : null,
      fotos: F.map((f)=>({
          id: f.id,
          tipo: f.tipo,
          nombre: f.nombre,
          url: U[f.att_id],
          ts: tsEC(new Date(f.capturada_at)),
          capturada_at: f.capturada_at
        }))
    };
  }
  if (op === "ent_foto") {
    const s = await so(b.id);
    if (s.entregado_at) throw new Error("La orden ya fue entregada");
    const e = await borrador(s), now = new Date(), tipo = TIPOS[b.tipo] ? b.tipo : "otro";
    const [n] = await sql`select count(*)::int n from app.so_entrega_fotos where entrega_id=${e.id}`;
    const raw = b64d(b.base64), mime = String(b.mime || ""), nom0 = String(b.nombre || "").replace(/[^\w.\- ]+/g, "_").slice(0, 80);
    if (!raw.length || raw.length > 15e6) throw new Error("Archivo vacío o de más de 15 MB");
    const esImg = !mime || /^image\/(jpe?g|png|webp|heic|heif|gif|bmp)/i.test(mime); // b355 t635: archivos subidos (no imagen) se guardan tal cual
    if (!esImg) {
      if (!/pdf/i.test(mime) && !/\.pdf$/i.test(nom0)) throw new Error("Solo fotos o PDF: todo queda dentro del PDF «Recibido»"); // b438
      const a = await guardarAdjunto(sql, "so", s.id, `Entrega ${s.order_number} archivo ${n.n + 1} ${(nom0 || "archivo").replace(/\.pdf$/i, "")}.pdf`, b64e(raw), actor, TMP);
      const [f] = await sql`insert into app.so_entrega_fotos ${sql({
        entrega_id: e.id,
        tipo: "archivo",
        att_id: a.id,
        capturada_at: now,
        por: actor
      })} returning id`;
      const U = await firmar([
        a.id
      ]);
      return {
        foto: {
          id: f.id,
          tipo: "archivo",
          nombre: nom0 || a.nombre,
          url: U[a.id],
          ts: tsEC(now),
          capturada_at: now.toISOString(),
          sellada: false
        }
      };
    }
    const st = await sellar(raw, tsEC(now) + " · " + TIPOS[tipo] + " · " + s.order_number);
    if (!st.sellado && b.mime && !/jpe?g|png/i.test(mime)) throw new Error("No se pudo leer esa imagen; sube JPG o PNG");
    const a = await guardarAdjunto(sql, "so", s.id, `Entrega ${s.order_number} foto ${n.n + 1} ${tipo}.jpg`, b64e(st.bytes), actor, TMP);
    const [f] = await sql`insert into app.so_entrega_fotos ${sql({
      entrega_id: e.id,
      tipo,
      att_id: a.id,
      capturada_at: now,
      por: actor
    })} returning id`;
    const U = await firmar([
      a.id
    ]);
    return {
      foto: {
        id: f.id,
        tipo,
        url: U[a.id],
        ts: tsEC(now),
        capturada_at: now.toISOString(),
        sellada: st.sellado
      }
    };
  }
  if (op === "ent_quitar") {
    const [f] = await sql`update app.so_entrega_fotos f set quitada=true from app.so_entregas e where f.id=${Number(b.foto_id)} and e.id=f.entrega_id and e.estado='borrador' returning f.att_id`;
    if (f) {
      const n = await borrarTmpEntrega(sql, [
        f.att_id
      ]).catch(()=>0); // b438: temporal → fila + Storage
      if (!n) await sql`delete from app.doc_attachments where id=${f.att_id}`;
    }
    return {
      quitada: !!f
    };
  }
  if (op === "ent_firma") {
    const s = await so(b.id);
    if (s.entregado_at) throw new Error("La orden ya fue entregada");
    const rec = String(b.receptor || "").trim().slice(0, 120);
    if (rec.length < 3) throw new Error("Escribe el nombre de quien recibe");
    const ced = String(b.cedula || "").replace(/\D/g, "").slice(0, 13) || null;
    const e = await borrador(s), now = new Date();
    const st = await sellar(b64d(b.base64), tsEC(now) + " · " + rec + (ced ? " · C.I. " + ced : ""), true);
    const a = await guardarAdjunto(sql, "so", s.id, `Entrega ${s.order_number} firma.png`, b64e(st.bytes), actor, TMP);
    await sql`update app.so_entregas set receptor=${rec}, cedula=${ced}, firma_att=${a.id}, firma_at=${now} where id=${e.id}`;
    if (e.firma_att && Number(e.firma_att) !== Number(a.id)) await borrarTmpEntrega(sql, [
      e.firma_att
    ]).catch(()=>0); // b438
    const U = await firmar([
      a.id
    ]);
    return {
      firma: {
        url: U[a.id],
        ts: tsEC(now),
        firmada_at: now.toISOString(),
        receptor: rec,
        cedula: ced,
        sellada: st.sellado
      }
    };
  }
  if (op === "ent_cerrar_sin_acta") {
    /* t2195u EFCH: «Cerrar sin acta» — la orden preparada sale de Entregar orden SIN fotos ni firma. Interruptor por usuario ~ent.e.cerrar_sin_acta=1 (apagado por defecto).
       Mismo cierre que ent_save (entrega + envío directo + entregado_at; el estado lo recalcula el trigger) pero SIN evidencia, con motivo OBLIGATORIO y
       auditoría (actor, hora, motivo) en la misma transacción. No mueve stock, no arma PDF, no toca inFlow. Si el cliente firma después el enlace remoto,
       firma-api agrega esa firma a ESTA entrega (el enlace pendiente queda inofensivo). Deshacer: «Deshacer envío» (ship_undo) la reabre. */ if (!await puedeCerrarSinActa(sql, actor)) throw new Error("«Cerrar sin acta» está apagado para tu usuario. El interruptor está en Usuarios.");
    const motivo = String(b.motivo || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (motivo.length < 5) throw new Error("Escribe el motivo (al menos 5 letras) para cerrar sin acta.");
    const s = await so(b.id);
    if (s.is_cancelled) throw new Error("La orden está cancelada");
    if (s.entregado_at) {
      const [prev] = await sql`select entregado_at from app.so_entregas where sales_order_id=${s.id} and estado='entregado' and cierre_sin_acta order by entregado_at desc limit 1`;
      if (prev) return {
        entregada: true,
        sin_acta: true,
        already: true,
        entregado_at: prev.entregado_at,
        ts: tsEC(new Date(prev.entregado_at || Date.now()))
      };
      throw new Error("La orden ya fue entregada");
    }
    const [v] = await sql`select pick_estado from app.v_so_status where sales_order_id=${s.id}`;
    if (!v || v.pick_estado !== "completo") throw new Error("Solo se cierra una orden ya preparada (Preparar completo).");
    const [bd] = await sql`select e.id, e.firma_att, (select count(*)::int from app.so_entrega_fotos f where f.entrega_id=e.id and not f.quitada) n from app.so_entregas e where e.sales_order_id=${s.id} and e.estado='borrador' order by e.creado_at desc limit 1`;
    if (bd && (bd.n > 0 || bd.firma_att)) throw new Error("Esta orden ya tiene fotos o firma tomadas: ciérrala con «Guardar entrega» (con acta), no hace falta cerrar sin acta.");
    if (autoPack) await autoPack(s.id, null).catch(()=>null); // igual que ent_save: Preparar completo ⇒ Pack completo
    const now = new Date(), nota = ("CERRADA SIN ACTA · " + motivo).slice(0, 500);
    let eid = null;
    await sql.begin(async (t)=>{
      const [lk] = await t`select entregado_at from app.sales_orders where id=${s.id} for update`;
      if (lk && lk.entregado_at) throw new Error("La orden ya fue entregada");
      if (bd) {
        await t`update app.so_entregas set estado='entregado', entregado_at=${now}, entregado_por=${actor}, nota=${nota}, cierre_sin_acta=true, cierre_motivo=${motivo} where id=${bd.id} and estado='borrador'`;
        eid = bd.id;
      } else {
        const [n] = await t`insert into app.so_entregas ${t({
          sales_order_id: s.id,
          estado: "entregado",
          creado_por: actor,
          entregado_at: now,
          entregado_por: actor,
          nota,
          cierre_sin_acta: true,
          cierre_motivo: motivo
        })} returning id`;
        eid = n.id;
      }
      const [sh] = await t`select 1 from app.so_shipments where sales_order_id=${s.id} limit 1`;
      if (!sh) await t`insert into app.so_shipments ${t({
        sales_order_id: s.id,
        carrier: "Cierre sin acta Minecore",
        tracking_number: null,
        containers: null,
        shipped_date: now,
        shipped_by: actor
      })}`;
      await t`update app.sales_orders set shipped_date=coalesce(shipped_date, ${now}), entregado_at=${now}, entregado_por=${actor}, version=version+1 where id=${s.id}`;
      const [ck] = await t`select entregado_at from app.sales_orders where id=${s.id}`;
      if (!ck || !ck.entregado_at) throw new Error("No se pudo cerrar la orden (regla de acta en la base de datos). No se cambió nada.");
      await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},${"cerrar_sin_acta"},${s.id},${t.json({
        motivo,
        entrega_id: eid,
        sin_fotos: true,
        sin_firma: true,
        origen: "entregar_orden"
      })})`;
    });
    return {
      entregada: true,
      sin_acta: true,
      enviada: true,
      entregado_at: now.toISOString(),
      ts: tsEC(now),
      motivo
    };
  }
  if (op === "ent_save") {
    /* b446: primero se REGISTRA la entrega (sin imágenes, liviano); el PDF Recibido se arma después en otra invocación (ent_pdf) con reintento.
       Causa: MCOR-SO-001264 → WORKER_RESOURCE_LIMIT (546) al decodificar fotos/miniaturas dentro de ent_save → se perdía toda la entrega. */ const s = await so(b.id);
    if (s.entregado_at) throw new Error("La orden ya fue entregada");
    const [e] = await sql`select * from app.so_entregas where sales_order_id=${s.id} and estado='borrador' order by creado_at desc limit 1`;
    if (!e) throw new Error("Toma una foto o pide la firma de quien recibe");
    const [nf] = await sql`select count(*)::int n from app.so_entrega_fotos where entrega_id=${e.id} and not quitada`;
    if (!nf.n && !e.firma_att) throw new Error("Falta evidencia: toma al menos una foto o pide la firma de quien recibe"); // b355 t635: basta una (mejor ambas)
    if (!e.firma_att && b.receptor) {
      const rec = String(b.receptor).trim().slice(0, 120), ced = String(b.cedula || "").replace(/\D/g, "").slice(0, 13) || null;
      if (rec.length >= 3) {
        await sql`update app.so_entregas set receptor=${rec}, cedula=${ced} where id=${e.id}`;
        e.receptor = rec;
        e.cedula = ced;
      }
    }
    if (autoPack) await autoPack(s.id, null).catch(()=>null); // b470: Preparar completo ⇒ Pack completo antes de entregar
    const now = b.entregado_at && /^TEST_|^SYS_/.test(String(b.via || "")) ? new Date(b.entregado_at) : new Date(), g = b.gps || {};
    await sql.begin(async (t)=>{
      await t`update app.so_entregas set estado='entregado', entregado_at=${now}, entregado_por=${actor}, lat=${Number.isFinite(+g.lat) ? +g.lat : null}, lng=${Number.isFinite(+g.lng) ? +g.lng : null}, gps_acc=${Number.isFinite(+g.acc) ? +g.acc : null}, nota=${b.nota ? String(b.nota).slice(0, 500) : null} where id=${e.id}`;
      const [sh] = await t`select 1 from app.so_shipments where sales_order_id=${s.id} limit 1`;
      if (!sh) await t`insert into app.so_shipments ${t({
        sales_order_id: s.id,
        carrier: "Entrega directa Minecore",
        tracking_number: null,
        containers: null,
        shipped_date: now,
        shipped_by: actor
      })}`;
      await t`update app.sales_orders set shipped_date=coalesce(shipped_date, ${now}), entregado_at=${now}, entregado_por=${actor}, version=version+1 where id=${s.id}`; // r505: el estado lo recalcula el trigger app.trg_so_estado_self
    });
    await audit("entregar", s.id, {
      receptor: e.receptor,
      cedula: e.cedula,
      fotos: nf.n,
      gps: g.lat ? [
        g.lat,
        g.lng,
        g.acc
      ] : null,
      pdf: "pendiente"
    });
    if (s.inflow_id && !s.shipped_date) await enqueue("ship", s.id, {
      transportista: "Entrega directa Minecore"
    }).catch(()=>null); // espejo inFlow: secundario
    let pr = null, err = "";
    for (const lig of [
      false,
      false,
      true
    ]){
      try {
        pr = await self({
          op: "ent_pdf",
          id: s.id,
          entrega_id: e.id,
          actor,
          gps: g,
          ts: now.toISOString(),
          ligero: lig
        });
        if (pr && pr.ok !== false && pr.pdf) break;
        err = pr && pr.error || "sin PDF";
        pr = null;
      } catch (x) {
        err = String(x && x.message || x);
        pr = null;
      }
    }
    if (!pr) await audit("entregar_pdf_pendiente", s.id, {
      error: err.slice(0, 300)
    }).catch(()=>null);
    return {
      entregada: true,
      enviada: true,
      entregado_at: now.toISOString(),
      ts: tsEC(now),
      temporales_borrados: pr ? pr.temporales_borrados : 0,
      pdfs_anexados: pr ? pr.pdfs_anexados : 0,
      pdf: pr ? pr.pdf : null,
      pdf_pendiente: !pr,
      aviso: pr ? undefined : "Entrega registrada. El PDF Recibido no se pudo armar todavía; se puede regenerar (ent_pdf)."
    };
  }
  if (op === "ent_pdf") {
    const s = await so(b.id);
    const [e] = b.entrega_id ? await sql`select * from app.so_entregas where id=${b.entrega_id}::uuid and sales_order_id=${s.id}` : await sql`select * from app.so_entregas where sales_order_id=${s.id} and estado='entregado' order by entregado_at desc nulls last limit 1`;
    if (!e) throw new Error("No hay entrega registrada");
    /* r489: regen=true ⇒ re-arma el Recibido con el generador vigente y reemplaza el contenido del MISMO adjunto (pdf_att). firma_b64 = respaldo si la imagen de firma temporal ya fue borrada. */ const REGEN = !!b.regen && !!e.pdf_att;
    if (e.pdf_att && !REGEN) {
      const U0 = await firmar([
        e.pdf_att
      ]);
      const [a0] = await sql`select id, nombre from app.doc_attachments where id=${e.pdf_att}`;
      return {
        pdf: {
          id: e.pdf_att,
          url: U0[e.pdf_att],
          nombre: a0 && a0.nombre
        },
        temporales_borrados: 0,
        pdfs_anexados: 0,
        ya: true
      };
    }
    const actor2 = e.entregado_por || actor;
    const now = new Date(b.ts || e.entregado_at || Date.now()), g = b.gps || {
      lat: e.lat,
      lng: e.lng,
      acc: e.gps_acc
    };
    const [nf] = await sql`select count(*)::int n from app.so_entrega_fotos where entrega_id=${e.id} and not quitada`;
    try {
      setLigero(!!b.ligero);
    } catch (_e) {}
    // b355 EFCH: el Recibido es documento del CLIENTE → se arma aquí con precios reales, sin importar el permiso de precios de quien entrega (el navegador ya no manda PDF)
    if (typeof self !== "function") throw new Error("Recibido: falta generador");
    const d0 = await self({
      op: "doc",
      id: s.id,
      kind: "so"
    });
    if (!d0 || d0.ok === false || !d0.doc) throw new Error("No se pudo armar el recibido" + (d0 && d0.error ? ": " + d0.error : ""));
    // r493: entrega parcial ⇒ el acta lista SOLO las cantidades de ESTA entrega (app.so_entrega_lineas), no lo firmado antes.
    {
      const EL = await sql`select product_id::text p, quantity::float q from app.so_entrega_lineas where entrega_id=${e.id}`;
      const [otras] = await sql`select count(*)::int n from app.so_entregas x where x.sales_order_id=${s.id} and x.id<>${e.id} and x.estado='entregado' and exists (select 1 from app.so_entrega_lineas y where y.entrega_id=x.id)`;
      if (EL.length) {
        void otras;
        const Q = {};
        for (const x of EL)Q[x.p] = x.q;
        const dd = d0.doc;
        dd.lineas = (dd.lineas || []).filter((l)=>Q[String(l.product_id)] > 0).map((l)=>{
          const q = Q[String(l.product_id)], f = l.cantidad ? q / l.cantidad : 1;
          Q[String(l.product_id)] = 0;
          return {
            ...l,
            cantidad: q,
            subtotal: l.subtotal != null ? mcRound(l.subtotal * f * 100) / 100 : l.subtotal,
            pickeado: q
          };
        });
        const R = {};
        for (const x of EL)R[x.p] = x.q;
        dd.cajas = (dd.cajas || []).map((k)=>({
            ...k,
            lineas: (k.lineas || []).filter((x)=>R[String(x.product_id)] > 0).map((x)=>{
              const q = Math.min(x.cantidad, R[String(x.product_id)]);
              R[String(x.product_id)] -= q;
              return {
                ...x,
                cantidad: q
              };
            })
          })).filter((k)=>k.lineas.length);
        const sub = mcRound(dd.lineas.reduce((a, l)=>a + (Number(l.subtotal) || 0), 0) * 100) / 100, ip = Number(dd.iva_pct) || 0;
        dd.subtotal = sub;
        dd.iva = mcRound(sub * ip) / 100;
        dd.total = mcRound((sub + dd.iva) * 100) / 100;
        dd.entrega_parcial = true;
      }
    }
    const FF = await sql`select f.tipo, f.capturada_at, a.storage_path, a.nombre, a.mime from app.so_entrega_fotos f join app.doc_attachments a on a.id=f.att_id where f.entrega_id=${e.id} and not f.quitada order by f.id`;
    const [fa] = await sql`select storage_path from app.doc_attachments where id=${e.firma_att}`;
    const sg = await signPaths([
      ...FF.map((x)=>x.storage_path),
      fa && fa.storage_path
    ].filter(Boolean));
    const AR = FF.filter((x)=>x.tipo === "archivo").map((x)=>({
        nombre: String(x.nombre || "").replace(/^Entrega \S+ archivo \d+ /, ""),
        ts: tsEC(new Date(x.capturada_at))
      }));
    const fotosR = await Promise.all(FF.filter((x)=>x.tipo !== "archivo").map(async (x)=>({
        im: await cargarImg(sg[x.storage_path], b.ligero ? 700 : 1200),
        ts: tsEC(new Date(x.capturada_at)),
        tipo: TIPOS[x.tipo] || "Foto"
      })));
    const gtxt = g.lat != null && Number.isFinite(+g.lat) ? `${(+g.lat).toFixed(5)}, ${(+g.lng).toFixed(5)} ±${Math.round(+g.acc || 0)} m` : "";
    const pdf = await pdfRecibido(d0.doc, {
      num: s.order_number,
      receptor: e.receptor,
      cedula: e.cedula,
      por: actor2,
      ts: tsEC(now),
      gps: gtxt,
      fotos: fotosR,
      archivos: AR,
      firma: fa ? {
        im: await cargarImg(sg[fa.storage_path], b.ligero ? 500 : 800),
        ts: e.firma_at ? tsEC(new Date(e.firma_at)) : ""
      } : REGEN && b.firma_b64 ? {
        im: await cargarImg(null, 800, b64d(String(b.firma_b64))),
        ts: e.firma_at ? tsEC(new Date(e.firma_at)) : ""
      } : null
    });
    // b438: los PDF subidos en la entrega se anexan al final del recibido (un solo archivo)
    let pdfF = pdf, anexados = 0;
    const PDFS = FF.filter((x)=>x.tipo === "archivo" && /pdf/i.test(String(x.mime || "") + String(x.nombre || "")));
    if (PDFS.length) {
      const base = await PDFDocument.load(b64d(pdf));
      for (const x of PDFS){
        const r = await fetch(sg[x.storage_path]);
        if (!r.ok) throw new Error("No se pudo leer " + x.nombre + " para el recibido");
        const src = await PDFDocument.load(new Uint8Array(await r.arrayBuffer()), {
          ignoreEncryption: true
        });
        (await base.copyPages(src, src.getPageIndices())).forEach((p)=>base.addPage(p));
        anexados++;
      }
      pdfF = b64e(await base.save());
    }
    try {
      setLigero(false);
    } catch (_e) {}
    const a = await guardarAdjunto(sql, "so", s.id, `Recibido ${s.order_number}.pdf`, pdfF, actor2, "Entrega");
    if (REGEN) {
      const [old0] = await sql`select id, storage_path, sha256 from app.doc_attachments where id=${e.pdf_att}`;
      if (String(a.id) !== String(e.pdf_att)) {
        const [nw] = await sql`select storage_path, sha256, bytes from app.doc_attachments where id=${a.id}`;
        await sql`delete from app.doc_attachments where id=${a.id} and not exists (select 1 from app.so_entregas x where x.pdf_att=${a.id})`;
        await sql`update app.doc_attachments set storage_path=${nw.storage_path}, sha256=${nw.sha256}, bytes=${nw.bytes} where id=${e.pdf_att}`;
      }
      await audit("entregar_pdf_regen", s.id, {
        pdf: e.pdf_att,
        antes: old0 && old0.storage_path,
        antes_sha: old0 && old0.sha256
      });
      const UR = await firmar([
        e.pdf_att
      ]);
      const [ar] = await sql`select nombre from app.doc_attachments where id=${e.pdf_att}`;
      return {
        pdf: {
          id: e.pdf_att,
          url: UR[e.pdf_att],
          nombre: ar && ar.nombre
        },
        regenerado: true,
        antes: old0 && old0.storage_path,
        temporales_borrados: 0,
        pdfs_anexados: anexados
      };
    }
    /* r467: si otra invocación (reintento/loop) ya guardó el Recibido, gana la primera; esta descarta su copia */ const [won] = await sql`update app.so_entregas set pdf_att=${a.id} where id=${e.id} and pdf_att is null returning pdf_att`;
    if (!won) {
      const [w] = await sql`select pdf_att from app.so_entregas where id=${e.id}`;
      if (w && w.pdf_att && String(w.pdf_att) !== String(a.id)) await sql`delete from app.doc_attachments where id=${a.id} and not exists (select 1 from app.so_entregas x where x.pdf_att=${a.id})`;
      const U1 = await firmar([
        w.pdf_att
      ]);
      return {
        pdf: {
          id: w.pdf_att,
          url: U1[w.pdf_att],
          nombre: a.nombre
        },
        temporales_borrados: 0,
        pdfs_anexados: anexados,
        ya: true
      };
    }
    const TT = await sql`select id from app.doc_attachments where tipo='so' and order_id=${s.id} and fuente=${TMP}`;
    const borrados = await borrarTmpEntrega(sql, TT.map((x)=>x.id)).catch((err)=>{
      console.error("b438 tmp", String(err));
      return 0;
    });
    await audit("entregar_pdf", s.id, {
      pdf: a.id,
      temporales_borrados: borrados,
      pdfs_anexados: anexados,
      ligero: !!b.ligero
    });
    const U = await firmar([
      a.id
    ]);
    return {
      pdf: {
        id: a.id,
        url: U[a.id],
        nombre: a.nombre
      },
      temporales_borrados: borrados,
      pdfs_anexados: anexados
    };
  }
  if (op === "ent_hist") {
    const tipo = String(b.tipo || "");
    const lim = Math.min(Math.max(+b.limit || 60, 1), 200);
    const q = String(b.q || "").trim();
    if (tipo === "prep") {
      const R = await sql`select s.id, s.order_number numero, max(l.pick_date) fecha, max(l.picked_by) por,
          jsonb_agg(jsonb_build_object('sku', p.sku, 'nombre', coalesce(p.name, l.description), 'cant', l.quantity::float, 'sub', l.sublocation) order by l.line_num) productos
        from app.so_pick_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.products p on p.id=l.product_id left join app.customers c on c.id=s.customer_id
        where not coalesce(s.is_cancelled,false) and coalesce(c.name,'') not ilike '%rumi%' and l.quantity<>0 and (app.mc_tokens_in(concat_ws(' ', s.order_number), ${q}) /* r521 */)
        group by s.id, s.order_number order by max(l.pick_date) desc nulls last limit ${lim}`;
      return {
        tipo,
        filas: R
      };
    }
    if (tipo === "entr") {
      const R = await sql`select s.id, s.order_number numero, c.name cliente, e.entregado_at fecha, e.receptor, e.entregado_por por, e.pdf_att, a.storage_path, a.nombre
        from app.so_entregas e join app.sales_orders s on s.id=e.sales_order_id left join app.customers c on c.id=s.customer_id left join app.doc_attachments a on a.id=e.pdf_att
        where e.estado='entregado' and coalesce(c.name,'') not ilike '%rumi%' and (app.mc_tokens_in(concat_ws(' ', s.order_number, c.name), ${q}) /* r521 */)
        order by e.entregado_at desc limit ${lim}`;
      const sg = await signPaths(R.filter((x)=>x.storage_path).map((x)=>x.storage_path));
      return {
        tipo,
        filas: R.map((x)=>({
            id: x.id,
            numero: x.numero,
            cliente: x.cliente,
            fecha: x.fecha,
            receptor: x.receptor,
            por: x.por,
            pdf_nombre: x.nombre || "Recibido " + x.numero + ".pdf",
            pdf_url: x.storage_path ? sg[x.storage_path] || "" : ""
          }))
      };
    }
    if (tipo === "recib") {
      const R = await sql`select o.id, o.order_number numero, v.name proveedor, max(r.receive_date) fecha, max(r.created_by) por,
          jsonb_agg(jsonb_build_object('sku', p.sku, 'nombre', p.name, 'cant', r.quantity::float, 'sub', r.sublocation) order by p.sku) productos
        from app.po_receive_lines r join app.purchase_orders o on o.id=r.purchase_order_id left join app.vendors v on v.id=o.vendor_id left join app.products p on p.id=r.product_id
        where r.quantity<>0 and (app.mc_tokens_in(concat_ws(' ', o.order_number, v.name), ${q}) /* r521 */)
        group by o.id, o.order_number, v.name order by max(r.receive_date) desc nulls last limit ${lim}`;
      return {
        tipo,
        filas: R
      };
    }
    throw new Error("Historial inválido");
  }
  if (op === "ent_cliente") {
    const emp = String(b.empresa_srv || "").trim();
    if (!emp) throw new Error("Sin organización");
    const R = await sql`select s.id, s.order_number, s.entregado_at, e.receptor, a.id att, a.nombre, a.storage_path from app.so_entregas e join app.sales_orders s on s.id=e.sales_order_id join app.customers c on c.id=s.customer_id
      join app.doc_attachments a on a.id=e.pdf_att where e.estado='entregado' and lower(trim(c.name))=lower(${emp}) order by e.entregado_at desc limit 200`;
    const sg = await signPaths(R.map((x)=>x.storage_path));
    return {
      recibidos: R.map((x)=>({
          orden: x.order_number,
          entregado: tsEC(new Date(x.entregado_at)),
          receptor: x.receptor,
          nombre: x.nombre,
          url: sg[x.storage_path] || ""
        }))
    };
  }
  throw new Error("op desconocida: " + op);
}
