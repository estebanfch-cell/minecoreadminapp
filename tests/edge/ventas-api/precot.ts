import { mcRound } from './round.ts';
// b433 · EFCH 17-oct-2026: Pre-cotizaciones 100 % Supabase (antes hoja «Cotizaciones» + Apps Script).
// Mismas acciones y mismas respuestas que AdminAPI/PrecotV133; la escritura a inFlow va SOLO por ventas-api save/convert (cola so_outbox).
const TZ = "America/Guayaquil";
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
const S = (v, n = 200)=>String(v ?? "").trim().slice(0, n);
const esc = (s)=>String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normEmp = (s)=>String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim();
const normLoc = (s)=>String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
const UBIC = [
  {
    key: "BP",
    label: "Bodega principal",
    re: /PRINCIPAL/
  },
  {
    key: "CONS",
    label: "Consignación",
    re: /CONSIGN/
  },
  {
    key: "ALQ",
    label: "Alquiler",
    re: /ALQUIL/
  }
];
const ubicKey = (n)=>(UBIC.find((u)=>u.re.test(normLoc(n))) || {
    key: ""
  }).key;
const CARRITO_DESTINO = "estebanferlito@minecore.ec";
const HERMANA_MIN = 120, JAC_LOTE = 0.5, JAC_AUTO = 0.8, CUBIERTA_DIAS = 30, DEDUP_MIN = 15, TODAS = "BORRAR TODAS";
const CREADOS = [
  "CREADA",
  "APROBADA",
  "ORDEN"
];
export async function precot(accion, b, ctx) {
  const { sql, self } = ctx;
  const actor = S(b.actor || "", 60);
  const prueba = b.prueba === true && /^TEST_/.test(actor); // modo prueba: sin inFlow ni correos reales
  const user = {
    nombre: actor,
    rol: S(b.rol || "", 20),
    empresa: S(b.empresa_srv || "", 120),
    aprobado: b.aprobado_srv === true
  };
  const get1 = async (id)=>(await sql`select * from app.precot where id=${Number(id) || 0}`)[0] || null;
  const getP = async (b)=>/^[0-9a-f-]{36}$/i.test(String(b.so_id || "")) ? (await sql`select * from app.precot where sales_order_id=${String(b.so_id)}::uuid order by id limit 1`)[0] || null : await get1(b.id); // r525
  const fecha = (d)=>d ? new Intl.DateTimeFormat("sv-SE", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(d)).replace(",", "") : "";
  const call = async (body)=>{
    const r = await self({
      ...body,
      actor,
      prueba: prueba || undefined
    });
    if (!r || r.ok === false) throw new Error(r && r.error || "ventas-api sin respuesta");
    return r;
  };
  // r525 (508.8): aviso in-app para EFCH (app.avisos, para=admin; el texto lleva el Nº ⇒ MCDeep abre el documento)
  const avisoAdmin = async (tipo, ref, texto, destino)=>{
    try {
      await sql`insert into app.avisos(tipo, ref, texto, destino, para) values (${tipo}, ${ref}, ${texto}, ${destino}, 'admin')`;
    } catch (_) {}
  };
  const autoConv = async (p)=>{
    const soId = p.sales_order_id;
    const [so] = await sql`select id, customer_id, is_quote, order_number from app.sales_orders where id=${soId}::uuid`;
    if (!so) return null;
    const sq = p.inflow_num || so.order_number;
    if (!so.is_quote) {
      await sql`update app.precot set estado='ORDEN', num_ov=${so.order_number}, updated_at=now() where id=${p.id}`;
      return {
        estado: "ORDEN",
        so: so.order_number
      };
    }
    const [c] = await sql`select name, bloqueado, bloqueo_motivo from app.customers where id=${so.customer_id}`;
    const [v] = await sql`select coalesce(max(greatest(0, (now() at time zone ${TZ})::date - (s.due_date at time zone ${TZ})::date)),0)::int d from app.sales_orders s
      where s.customer_id=${so.customer_id} and not s.is_quote and not coalesce(s.is_cancelled,false) and s.is_invoiced and s.due_date is not null
        and s.total - coalesce((select sum(x.amount) from app.so_payments x where x.sales_order_id=s.id),0) > 0.005`;
    const org = c?.name || p.empresa;
    const motivo = c?.bloqueado ? "cliente BLOQUEADO (" + (c.bloqueo_motivo || "compromiso de pago") + ")" : v.d > 30 ? "facturas vencidas hace " + v.d + " días (> 30)" : "";
    if (motivo) {
      await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
        conv: {
          estado: "retenida",
          motivo,
          at: new Date().toISOString()
        }
      })} where id=${so.id}`;
      await avisoAdmin("cot_retenida", "ret-" + p.id, "⚠️ " + actor + " (" + org + ") aprobó la cotización " + sq + " · NO se convirtió: " + motivo + ". Decide tú en Cotizaciones.", "vcot");
      return {
        estado: "RETENIDA",
        motivo
      };
    }
    let r;
    try {
      r = await call({
        op: "convert",
        id: so.id
      });
    } catch (e) {
      const m = String(e?.message || e).slice(0, 240);
      await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
        conv: {
          estado: "error",
          error: m,
          at: new Date().toISOString()
        }
      })} where id=${so.id}`;
      await avisoAdmin("cot_conv_error", "cerr-" + p.id, "⚠️ " + actor + " (" + org + ") aprobó la cotización " + sq + " · no se pudo convertir sola: " + m + ". Conviértela desde Cotizaciones.", "vcot");
      return {
        estado: "APROBADA",
        error: m
      };
    }
    const ov = r.order_number;
    await sql`update app.precot set estado='ORDEN', num_ov=${ov}, updated_at=now() where id=${p.id}`;
    let div = "", ovTxt = ov;
    try {
      const sp = await call({
        op: "split",
        id: so.id,
        auto: true
      });
      const [a] = await sql`select order_number from app.sales_orders where id=${so.id}::uuid`;
      const hijas = sp?.creadas?.length ? await sql`select order_number from app.sales_orders where id = any(${sp.creadas}::uuid[])` : [];
      ovTxt = a?.order_number || ov;
      div = " · dividida: " + ovTxt + " (en stock) va a Preparar; " + hijas.map((h)=>h.order_number).join(", ") + " queda pendiente (backorder)";
    } catch (e) {
      const m = String(e?.message || e);
      if (/Nada de esta orden tiene stock/.test(m)) div = " · ⚠️ nada tiene stock en Bodega principal: queda toda pendiente";
      else if (!/Todo tiene stock/.test(m)) div = " · ⚠️ no se pudo dividir sola: " + m.slice(0, 160);
    }
    await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
      conv: {
        estado: "ok",
        so: ovTxt,
        at: new Date().toISOString()
      }
    })} where id=${so.id}`;
    await avisoAdmin("cot_aprobada_ov", "apr-" + p.id, "✅ " + actor + " (" + org + ") aprobó la cotización " + sq + " → " + ovTxt + " · lista para preparar" + div, "vov");
    return {
      estado: "ORDEN",
      so: ovTxt,
      div
    };
  };
  // ---------- correo (mismo texto que Apps Script). Modo: prueba ⇒ solo registro; COT_MAIL=off ⇒ solo registro; si no ⇒ envío real por MC_MAILER
  const mail = async (tipo, precotId, to, subject, html, bcc = "")=>{
    if (!to) return "";
    const MU = Deno.env.get("MC_MAILER_URL"), MT = Deno.env.get("MC_MAILER_TOKEN");
    const real = !prueba && Deno.env.get("COT_MAIL") !== "off" && MU && MT;
    let modo = real ? "enviado" : prueba ? "prueba" : "registrado", resp = null;
    if (real) {
      try {
        const body = {
          token: MT,
          mode: "send",
          to,
          subject,
          htmlBody: html
        };
        const from = Deno.env.get("COT_MAIL_FROM");
        if (from) body.from = from;
        if (bcc) body.bcc = bcc;
        const r = await fetch(MU, {
          method: "POST",
          headers: {
            "content-type": "application/json"
          },
          body: JSON.stringify(body)
        });
        resp = await r.json().catch(()=>({
            status: r.status
          }));
        if (!resp || resp.ok === false) modo = "error";
      } catch (e) {
        modo = "error";
        resp = {
          error: String(e).slice(0, 300)
        };
      }
    }
    await sql`insert into app.precot_mail(tipo,precot_id,para,asunto,html,modo,respuesta,actor) values (${tipo},${precotId},${to},${subject},${html},${modo},${resp ? sql.json(resp) : null},${actor})`;
    return modo === "error" ? "" : to;
  };
  const notificarCot = async (p, customerId, num, lineas, esAct)=>{
    let dest = "";
    const m = String(p.contacto || "").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (m) dest = m[0];
    if (!dest && customerId) dest = S((await sql`select email from app.customers where id=${customerId}::uuid`)[0]?.email || "", 200);
    if (!dest) return "";
    let filas = "", tot = 0;
    for (const l of lineas){
      const d = Number(l.descuento) || 0, fin = r2(Number(l.precio) * (1 - d / 100)), sub = r2(fin * (parseInt(l.cantidad, 10) || 0));
      tot += sub;
      filas += `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(l.nombre || l.sku)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:center">${parseInt(l.cantidad, 10)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">$${fin.toFixed(2)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">$${sub.toFixed(2)}</td></tr>`;
    }
    const titulo = esAct ? "Tu cotización fue actualizada" : "Tu cotización está lista";
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px"><h2 style="color:#444824">${titulo}</h2><p>Hola,</p><p>${esAct ? "Minecore ajustó tu cotización <b>" + esc(num) + "</b>. Estos son los valores vigentes" : "Minecore preparó tu cotización <b>" + esc(num) + "</b>"} para <b>${esc(p.empresa)}</b>:</p><table style="border-collapse:collapse;width:100%;font-size:13px"><tr style="background:#444824;color:#fff"><td style="padding:6px 10px">Producto</td><td style="padding:6px 10px;text-align:center">Cant.</td><td style="padding:6px 10px;text-align:right">Precio unit.</td><td style="padding:6px 10px;text-align:right">Subtotal</td></tr>${filas}<tr><td colspan="3" style="padding:8px 10px;text-align:right"><b>Subtotal (sin IVA)</b></td><td style="padding:8px 10px;text-align:right"><b>$${tot.toFixed(2)}</b></td></tr></table><p style="font-size:12px;color:#666">Los precios no incluyen IVA. Revísala en la Minecore App, módulo 🧾 Cotizaciones.</p><p>Cualquier duda, respóndenos por aquí. ¡Gracias por confiar en Minecore!</p></div>`;
    return mail(esAct ? "cot_actualizada" : "cot_lista", p.id, dest, "🔔 " + titulo + " — " + num + " · Minecore", html, Deno.env.get("COT_MAIL_BCC") || "");
  };
  // ---------- vínculo empresa ↔ cliente
  const vinculoDe = async (empresa)=>{
    const [m] = await sql`select m.*, c.name cname, c.id cid, c.inflow_id cinflow from app.precot_cliente_map m left join app.customers c on c.id=m.customer_id where m.empresa_key=lower(trim(${empresa}))`;
    if (!m) return null;
    return {
      customerId: String(m.inflow_customer_id || m.cinflow || m.cid || ""),
      nombre: m.nombre || m.cname || "",
      supabaseId: m.cid || null
    };
  };
  const clientePorInflow = async (id)=>id && UUID.test(id) ? (await sql`select * from app.customers where inflow_id=${id}::uuid or id=${id}::uuid limit 1`)[0] || null : null;
  const vincular = async (empresa, customerId, nombre)=>{
    const cu = await clientePorInflow(customerId);
    await sql`insert into app.precot_cliente_map(empresa_key,empresa,inflow_customer_id,customer_id,nombre,updated_by) values (lower(trim(${empresa})),${empresa},${cu?.inflow_id || (UUID.test(customerId) ? customerId : null)},${cu?.id || null},${nombre || cu?.name || ""},${actor})
      on conflict (empresa_key) do update set inflow_customer_id=excluded.inflow_customer_id, customer_id=excluded.customer_id, nombre=excluded.nombre, updated_at=now(), updated_by=excluded.updated_by`;
    return cu;
  };
  const itemsMin = (items)=>(items || []).slice(0, 200).map((x)=>({
        sku: S(x.sku, 60),
        nombre: S(x.nombre, 120),
        cantidad: Math.max(1, Math.min(100000, parseInt(x.cantidad, 10) || 1))
      }));
  const lineasMin = (L)=>(L || []).slice(0, 200).filter((l)=>l && S(l.sku, 60)).map((l)=>({
        lineKey: S(l.lineKey, 40),
        sku: S(l.sku, 60),
        productId: S(l.productId, 40),
        nombre: S(l.nombre, 160),
        cantidad: Math.max(1, parseInt(l.cantidad, 10) || 1),
        precio: Number(l.precio) || 0,
        descuento: Number(l.descuento) || 0,
        lid: S(l.lid || l.salesOrderLineId || "", 40) || null
      }));
  const precioMaps = (b)=>({
      precios: b.precios || {},
      cantidades: b.cantidades || {},
      descuentos: b.descuentos || {}
    });
  // ---------- limpieza (copias / pedidos cubiertos) — mismo criterio que PrecotV133
  const skuSet = (items)=>new Set((Array.isArray(items) ? items : []).map((i)=>S(i && i.sku, 60)).filter(Boolean));
  const jac = (a, c)=>{
    if (!a.size || !c.size) return 0;
    let i = 0;
    a.forEach((k)=>{
      if (c.has(k)) i++;
    });
    return i / (a.size + c.size - i);
  };
  const pend = (r)=>(r.usuario || r.empresa) && [
      "NUEVA",
      "EN REVISION"
    ].includes(r.estado || "NUEVA") && !String(r.inflow_num || "").trim();
  const convertidas = async (soloCot)=>{
    const data = await sql`select id, fecha, usuario, empresa, contacto, n, estado, inflow_num, items, to_char(fecha at time zone 'America/Guayaquil','YYYY-MM-DD HH24:MI') ftxt from app.precot order by id`;
    const cre = data.filter((r)=>String(r.inflow_num || "").trim() && r.estado !== "BORRADA" && (!soloCot || r.id === soloCot)).map((r)=>({
        fila: r.id,
        emp: normEmp(r.empresa),
        t: r.fecha ? new Date(r.fecha).getTime() : 0,
        sk: skuSet(r.items),
        num: String(r.inflow_num).trim()
      }));
    const out = [];
    if (!cre.length) return out;
    const umbral = soloCot ? JAC_AUTO : JAC_LOTE;
    for (const r of data){
      if (!pend(r)) continue;
      const emp = normEmp(r.empresa), t = r.fecha ? new Date(r.fecha).getTime() : 0, sk = skuSet(r.items);
      if (!emp || !sk.size) continue;
      let best = null;
      for (const C of cre){
        if (C.emp !== emp || C.fila === r.id) continue;
        const j = jac(sk, C.sk), dMin = t && C.t ? Math.abs(C.t - t) / 60000 : Infinity;
        let cand = null;
        if (dMin <= HERMANA_MIN && j >= umbral) cand = {
          tipo: "copia",
          score: dMin,
          motivo: "Copia de " + C.num + " (fila " + C.fila + ", " + Math.round(j * 100) + "% mismos productos)"
        };
        else if (!soloCot && String(r.contacto || "").trim().toLowerCase().indexOf("interno:") !== 0 && t && C.t && C.t >= t - 60000 && C.t - t <= CUBIERTA_DIAS * 864e5 && [
          ...sk
        ].every((k)=>C.sk.has(k))) cand = {
          tipo: "cubierta",
          score: 1e9 + (C.t - t),
          motivo: "Pedido del cliente ya cotizado en " + C.num + " (fila " + C.fila + ")"
        };
        if (cand && (!best || cand.score < best.score)) {
          cand.C = C;
          best = cand;
        }
      }
      if (best) out.push({
        fila: r.id,
        fecha: r.ftxt || "",
        usuario: r.usuario,
        empresa: r.empresa,
        contacto: r.contacto,
        n: r.n || sk.size,
        estado: r.estado || "NUEVA",
        tipo: best.tipo,
        motivo: best.motivo,
        inflowNum: best.C.num,
        filaCot: best.C.fila
      });
    }
    return out;
  };
  const marcarBorradas = async (cands, origen)=>{
    const borradas = [], omitidas = [];
    for (const c of cands){
      const u = await sql`update app.precot set estado='BORRADA', borrado_por=${actor}, borrado_at=now(), borrado_motivo=${S(origen + ": " + (c.motivo || ""), 300)}, updated_at=now()
        where id=${c.fila} and coalesce(nullif(estado,''),'NUEVA') in ('NUEVA','EN REVISION') and trim(inflow_num)='' returning id`;
      (u.length ? borradas : omitidas).push(c.fila);
    }
    return {
      borradas,
      omitidas
    };
  };
  // ---------- precios de referencia / inventario (Supabase en lugar de las hojas Inventario/Ultimos_*)
  const refs = async (customerId, pids, excluirSo)=>{
    const P = pids.filter((x)=>UUID.test(x));
    const out = {
      upCli: {},
      upGlob: {},
      ucCli: {},
      ucGlob: {},
      mxCli: {},
      mxGlob: {}
    };
    if (!P.length) return out;
    const rows = await sql`with base as (
        select p.inflow_id::text pid, s.customer_id, l.unit_price::float pu, coalesce(s.order_date, s.created_at) f, coalesce(s.quote_number, s.order_number) n, (s.is_quote or s.quote_number is not null) cot, not s.is_quote vend, s.id sid, coalesce(s.customer_id=${customerId || null}::uuid,false) cli
        from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id join app.products p on p.id=l.product_id
        where p.inflow_id::text = any(${P}::text[]) and not coalesce(s.is_cancelled,false) and not coalesce(l.is_discarded,false) and l.unit_price > 0 and s.id is distinct from ${excluirSo || null}::uuid)
      select 'up' k, pid, cli, pu, f, n from (select distinct on (pid, cli) * from base where vend order by pid, cli, f desc) a
      union all select 'uc', pid, cli, pu, f, n from (select distinct on (pid, cli) * from base where cot order by pid, cli, f desc) c
      union all select 'mx', pid, cli, pu, f, n from (select distinct on (pid, cli) * from base where vend order by pid, cli, pu desc, f desc) m
      union all select 'mg', pid, true, pu, f, n from (select distinct on (pid) * from base where vend order by pid, pu desc, f desc) m2`; /* b450: más alto vendido al cliente / global (bruto) */ 
    // global = el más reciente de cualquier cliente
    const g = await sql`select distinct on (k, pid) * from (select 'up' k, p.inflow_id::text pid, l.unit_price::float pu, coalesce(s.order_date,s.created_at) f, coalesce(s.quote_number,s.order_number) n from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id join app.products p on p.id=l.product_id where p.inflow_id::text = any(${P}::text[]) and not s.is_quote and not coalesce(s.is_cancelled,false) and l.unit_price>0
        union all select 'uc', p.inflow_id::text, l.unit_price::float, coalesce(s.order_date,s.created_at), coalesce(s.quote_number,s.order_number) from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id join app.products p on p.id=l.product_id where p.inflow_id::text = any(${P}::text[]) and (s.is_quote or s.quote_number is not null) and not coalesce(s.is_cancelled,false) and l.unit_price>0 and s.id is distinct from ${excluirSo || null}::uuid) x order by k, pid, f desc`;
    const rec = (x)=>({
        p: r2(x.pu),
        f: x.f ? new Date(x.f).toISOString().slice(0, 10) : "",
        n: x.n || ""
      });
    for (const x of rows){
      if (x.k === "mg") {
        out.mxGlob[x.pid] = rec(x);
        continue;
      }
      if (x.k === "mx") {
        if (x.cli) out.mxCli[x.pid] = rec(x);
        continue;
      }
      if (x.cli) (x.k === "up" ? out.upCli : out.ucCli)[x.pid] = rec(x);
    }
    for (const x of g)(x.k === "up" ? out.upGlob : out.ucGlob)[x.pid] = rec(x);
    return out;
  };
  const inv = async (skus, pids)=>{
    const rows = await sql`select "productId"::text pid, sku, nombre, codigo, categoria, img, precio::float lista, stock::float stock, "stockPor" sp, "armablePor" ap, ped_q, ped_pos from app.v_inventario_portal where sku = any(${skus}::text[]) or "productId"::text = any(${pids}::text[])`;
    const bySku = {}, byPid = {};
    for (const r of rows){
      bySku[r.sku] = r;
      byPid[r.pid] = r;
    }
    return {
      bySku,
      byPid
    };
  };
  const bodegasLista = async ()=>{
    const r = await sql`select distinct l.name from app.stock_levels s join app.locations l on l.id=s.location_id where s.quantity>0 and coalesce(l.is_active,true)`;
    return r.map((x)=>String(x.name).trim()).sort((a, c)=>(/principal/i.test(a) ? 0 : 1) - (/principal/i.test(c) ? 0 : 1) || a.localeCompare(c));
  };
  const locDe = async (locationId, bodega)=>{
    const lid = S(locationId, 40), nb = normLoc(bodega);
    const L = await sql`select id, inflow_id::text iid, name from app.locations where coalesce(is_active,true)`;
    let hit = lid ? L.find((l)=>l.iid === lid || l.id === lid) : null;
    if (!hit && nb) hit = L.find((l)=>normLoc(l.name) === nb) || null;
    const k = /^(BP|CONS|ALQ)$/i.test(bodega || "") ? String(bodega).toUpperCase() : ubicKey(bodega);
    if (!hit && k) hit = L.find((l)=>UBIC.find((u)=>u.key === k).re.test(normLoc(l.name))) || null;
    return hit;
  };
  // ---------- detalle (= apiGetCotDetalle_)
  const detalle = async (p)=>{
    const empresa = String(p.empresa || "").trim();
    const g = p.guardado || {};
    const vinc = await vinculoDe(empresa);
    const cu = vinc ? await clientePorInflow(vinc.customerId) : null;
    let descCliente = r2(cu?.discount || 0);
    let base = [];
    let soLines = null;
    if (p.sales_order_id && CREADOS.includes(p.estado)) {
      soLines = await sql`select l.id::text lid, l.inflow_id::text liid, l.sku, l.description, l.quantity::float q, l.unit_price::float pu, coalesce(l.discount_pct,0)::float d, p.inflow_id::text pid from app.sales_order_lines l left join app.products p on p.id=l.product_id where l.sales_order_id=${p.sales_order_id} and not coalesce(l.is_discarded,false) order by l.line_num`;
    }
    const keys = g.lineKeys || {};
    if (soLines && soLines.length) base = soLines.map((l)=>({
        sku: l.sku || "",
        productId: l.pid || "",
        nombre: l.description || "",
        cantidad: Math.round(l.q),
        precio: l.pu,
        descuento: l.d,
        lid: l.lid,
        lineKey: keys[l.lid] || ""
      }));
    else if (Array.isArray(g.lineas) && g.lineas.length) base = g.lineas.map((l)=>({
        ...l
      }));
    else base = (Array.isArray(p.items) ? p.items : []).map((it)=>({
        sku: S(it.sku, 60),
        nombre: it.nombre || "",
        cantidad: it.cantidad,
        _mapa: true
      }));
    const skus = base.map((l)=>l.sku).filter(Boolean), pids0 = base.map((l)=>l.productId).filter(Boolean);
    const I = await inv(skus, pids0);
    const pids = base.map((l)=>l.productId || I.bySku[l.sku]?.pid || "").filter(Boolean);
    const R = await refs(cu?.id || null, pids, p.sales_order_id || null);
    const precG = g.precios || {}, cantG = g.cantidades || {}, descG = g.descuentos || {};
    const lineas = base.map((l)=>{
      const im = l.productId && I.byPid[l.productId] || I.bySku[l.sku] || {};
      const pid = l.productId || im.pid || "";
      const uc = R.upCli[pid] || null, ug = R.upGlob[pid] || null, qg = R.ucGlob[pid] || null;
      let qc = R.ucCli[pid] || null;
      if (qc && p.inflow_num && qc.n === p.inflow_num) qc = null;
      // b734 t2167u: predeterminado = MAYOR entre lista, último cotizado al cliente (otra), último vendido al cliente y más alto vendido al cliente
      const mxc = R.mxCli[pid] || null;
      const lista = r2(im.lista || 0), refP = Math.max(qc ? Number(qc.p) || 0 : 0, uc ? Number(uc.p) || 0 : 0, mxc ? Number(mxc.p) || 0 : 0);
      const sugerido = Math.max(lista, refP);
      const has = (o, k)=>o[k] !== undefined && o[k] !== null && o[k] !== "";
      const precio = l._mapa ? has(precG, l.sku) ? Number(precG[l.sku]) : sugerido : Number(l.precio ?? sugerido);
      const cantidad = l._mapa ? has(cantG, l.sku) ? parseInt(cantG[l.sku], 10) || 1 : parseInt(l.cantidad, 10) || 1 : parseInt(l.cantidad, 10) || 1;
      const descuento = l._mapa ? has(descG, l.sku) ? Number(descG[l.sku]) || 0 : descCliente : Number(l.descuento) || 0;
      const o = {
        sku: l.sku,
        productId: pid,
        nombre: im.nombre || l.nombre || "",
        codigo: im.codigo || "",
        categoria: im.categoria || "",
        img: im.img || "",
        cantidad,
        stock: im.stock || 0,
        stockPor: im.sp || {},
        lista,
        ultCliente: uc,
        ultGlobal: ug,
        ultCotCliente: qc,
        ultCotGlobal: qg,
        maxVendCli: R.mxCli[pid] || null,
        maxVendGlob: R.mxGlob[pid] || null,
        refTipo: sugerido <= lista ? "lista" : qc && Number(qc.p) >= refP ? "cotizado" : uc && Number(uc.p) >= refP ? "vendido" : "mas_alto",
        sugerido,
        precio,
        descuento
      };
      if (im.ap) o.armablePor = im.ap;
      if (im.ped_q) o.enPedido = {
        cantidad: im.ped_q,
        pos: im.ped_pos || null
      };
      if (l.lineKey) o.lineKey = l.lineKey;
      if (l.lid) {
        o.lid = l.lid;
        o.inflowLineId = l.lid;
        o.salesOrderLineId = l.lid;
        o.lineId = l.lid;
      }
      return o;
    });
    let candidatos = [];
    if (!vinc && empresa) {
      const e = empresa.toLowerCase();
      const cs = await sql`select inflow_id::text iid, id::text sid, trim(name) name from app.customers where is_active and (lower(trim(name))=${e} or lower(trim(name)) like '%'||${e}||'%' or ${e} like '%'||lower(trim(name))||'%' or lower(coalesce(nombre_comercial,''))=${e}) order by (lower(trim(name))=${e} or lower(coalesce(nombre_comercial,''))=${e}) desc, name limit 9`;
      candidatos = cs.map((c)=>({
          customerId: c.iid || c.sid,
          nombre: c.name,
          ...c.name.toLowerCase() === e ? {
            exacto: true
          } : {}
        }));
    }
    const ent = p.entregas && typeof p.entregas === "object" ? p.entregas : {};
    return {
      ok: true,
      cot: {
        id: p.id,
        fecha: p.fecha ? fecha(p.fecha) : p.fecha_txt || "",
        usuario: p.usuario,
        empresa,
        contacto: p.contacto,
        estado: p.estado || "NUEVA",
        inflowNum: p.inflow_num || "",
        fechaCreada: p.fecha_creada ? fecha(p.fecha_creada) : "",
        numOV: p.num_ov || ""
      },
      lineas,
      vinculo: vinc ? {
        customerId: vinc.customerId,
        nombre: vinc.nombre
      } : null,
      candidatos,
      descCliente,
      bodegas: await bodegasLista(),
      entregas: {
        bodega: String(ent.bodega || ""),
        lineas: ent.lineas || {},
        ...Array.isArray(ent.porLinea) ? {
          porLinea: ent.porLinea
        } : {}
      },
      ...g.campos ? {
        campos: g.campos
      } : {}
    };
  };
  // ---------- traducción de líneas del portal a líneas de ventas-api save
  // b435: plazo de la línea desde precot.entregas (porLinea por lineKey, si no por SKU)
  const entLin = (ent, sku, key, cant)=>{
    if (!ent || typeof ent !== "object") return null;
    const e = (Array.isArray(ent.porLinea) ? ent.porLinea.find((r)=>key && r && r.lineKey === key) : null) || (ent.lineas || {})[sku] || null;
    if (!e) return null;
    const P = (Array.isArray(e.partes) ? e.partes : []).map((x)=>({
        cantidad: Math.max(0, parseInt(x.cantidad, 10) || 0),
        plazo: S(x.plazo, 40) || "Por confirmar"
      })).filter((x)=>x.cantidad > 0);
    if (P.length >= 2 && P.reduce((a, x)=>a + x.cantidad, 0) === cant) return {
      plazo_entrega: P.map((x)=>x.cantidad + " und. · " + x.plazo).join(" + "),
      entrega: {
        partes: P,
        plazo: P[P.length - 1].plazo
      }
    };
    const pz = S(e.plazo, 40);
    const ah = Math.max(0, parseInt(e.ahora, 10) || 0);
    if (e.manual && ah > 0 && ah < cant && pz) return {
      plazo_entrega: ah + " und. inmediata + " + (cant - ah) + " und. " + pz,
      entrega: {
        manual: true,
        ahora: ah,
        plazo: pz
      }
    };
    if (!pz) return null;
    return {
      plazo_entrega: /^inmediat/i.test(pz) && !/ensamblar/i.test(pz) ? "Inmediata" : pz,
      entrega: {
        plazo: pz,
        ...e.manual ? {
          manual: true,
          ahora: ah
        } : {}
      }
    };
  };
  const lineasSave = async (L, soId, ent = null)=>{
    const pids = L.map((l)=>S(l.productId, 40)).filter((x)=>UUID.test(x));
    const skus = L.map((l)=>S(l.sku, 60)).filter(Boolean);
    const P = await sql`select id::text id, inflow_id::text iid, sku, name from app.products where inflow_id::text = any(${pids}::text[]) or id::text = any(${pids}::text[]) or sku = any(${skus}::text[])`;
    const old = soId ? await sql`select id::text id, inflow_id::text iid from app.sales_order_lines where sales_order_id=${soId}::uuid` : [];
    const usados = new Set();
    return L.map((l)=>{
      const p = P.find((x)=>x.iid === l.productId || x.id === l.productId) || P.find((x)=>x.sku === l.sku);
      if (!p) throw new Error("Línea sin producto en Minecore: " + (l.sku || "?") + ". Quita esa línea o corrige el SKU.");
      const lid = S(l.lid || l.salesOrderLineId || l.lineId || "", 40);
      const o = old.find((x)=>lid && (x.id === lid || x.iid === lid) && !usados.has(x.id));
      if (o) usados.add(o.id); // un id de línea se usa UNA sola vez (líneas duplicadas ⇒ la copia es línea nueva)
      return {
        ...o ? {
          id: o.id
        } : {},
        product_id: p.id,
        sku: p.sku,
        description: S(l.nombre, 300) || p.name,
        quantity: parseInt(l.cantidad, 10),
        unit_price: Number(l.precio),
        discount_pct: Number(l.descuento) || 0,
        ...(()=>{
          const x = entLin(ent, p.sku, S(l.lineKey, 40), parseInt(l.cantidad, 10) || 0);
          return x ? x : {};
        })(),
        _lineKey: S(l.lineKey, 40)
      };
    });
  };
  const guardarLineKeys = async (id, soId, L)=>{
    const ls = await sql`select id::text id from app.sales_order_lines where sales_order_id=${soId}::uuid and not coalesce(is_discarded,false) order by line_num`;
    const keys = {};
    ls.forEach((x, i)=>{
      if (L[i] && L[i]._lineKey) keys[x.id] = L[i]._lineKey;
    });
    await sql`update app.precot set guardado = guardado || ${sql.json({
      lineKeys: keys
    })}, updated_at=now() where id=${id}`;
  };
  // =================== ACCIONES ===================
  if (accion === "getCotAdmin" || accion === "precot_bandeja") {
    const L = await sql`select id, to_char(fecha at time zone 'America/Guayaquil','YYYY-MM-DD HH24:MI') f, fecha_txt, usuario, empresa, contacto, n, case when estado in ('NUEVA','EN REVISION') and trim(inflow_num)<>'' then 'CREADA' else coalesce(nullif(estado,''),'NUEVA') end estado, inflow_num, num_ov
      from app.precot where coalesce(nullif(trim(estado),''),'NUEVA')<>'BORRADA' and (trim(empresa)<>'' or trim(usuario)<>'') order by id desc limit 100`;
    return {
      ok: true,
      fuente: "supabase",
      solicitudes: L.map((r)=>({
          id: r.id,
          fecha: r.f || r.fecha_txt || "",
          usuario: r.usuario,
          empresa: r.empresa,
          contacto: r.contacto,
          n: r.n,
          estado: r.estado,
          inflowNum: r.inflow_num,
          numOV: r.num_ov
        }))
    };
  }
  if (accion === "getCotDetalle") {
    const p = await get1(b.id);
    if (!p || p.estado === "BORRADA") return {
      ok: false,
      error: "Solicitud no encontrada"
    };
    return detalle(p);
  }
  if (accion === "guardarCotizacion") {
    const p = await get1(b.id);
    if (!p) return {
      ok: false,
      error: "Solicitud no encontrada"
    };
    if (CREADOS.includes(p.estado) || String(p.inflow_num || "").trim()) return {
      ok: true,
      skippedEstado: true
    };
    const g = {
      ...p.guardado || {},
      ...precioMaps(b),
      ...Array.isArray(b.lineas) ? {
        lineas: lineasMin(b.lineas)
      } : {}
    };
    await sql`update app.precot set guardado=${sql.json(g)}, estado='EN REVISION', updated_at=now() where id=${p.id} and estado not in ('CREADA','APROBADA','ORDEN','BORRADA') and trim(inflow_num)=''`;
    return {
      ok: true
    };
  }
  if (accion === "guardarItemsCot") {
    const items = b.items || [];
    if (!items.length) return {
      ok: false,
      error: "La cotización debe tener al menos un producto"
    };
    if (items.length > 200) return {
      ok: false,
      error: "Máximo 200 productos"
    };
    const p = await get1(b.id);
    if (!p) return {
      ok: false,
      error: "Solicitud no encontrada"
    };
    if (CREADOS.includes(p.estado)) return {
      ok: false,
      error: "Esta cotización ya está creada: usa ✏️ Editar para cambiar líneas."
    };
    const L = lineasMin(Array.isArray(b.lineas) ? b.lineas : items);
    const im = L.map((l)=>({
        sku: l.sku,
        nombre: S(l.nombre, 120),
        cantidad: l.cantidad
      }));
    const g = {
      ...p.guardado || {},
      ...b.precios || b.cantidades || b.descuentos ? precioMaps(b) : {},
      lineas: L
    };
    await sql`update app.precot set items=${sql.json(im)}, n=${im.length}, guardado=${sql.json(g)}, estado='EN REVISION', updated_at=now() where id=${p.id} and estado not in ('CREADA','APROBADA','ORDEN')`;
    return {
      ok: true,
      n: im.length
    };
  }
  if (accion === "guardarEntregasCot") {
    const p = await get1(b.id);
    if (!p) return {
      ok: false,
      error: "Solicitud no encontrada"
    };
    const lineas = {};
    const src = b.lineas && typeof b.lineas === "object" ? b.lineas : {};
    for (const k of Object.keys(src).slice(0, 400)){
      const e = src[k] || {};
      const o = {
        ahora: Math.max(0, parseInt(e.ahora, 10) || 0),
        plazo: S(e.plazo, 40)
      };
      if (e.manual) o.manual = true;
      const partes = Array.isArray(e.partes) ? e.partes.slice(0, 20).map((x)=>({
          cantidad: Math.max(0, parseInt(x.cantidad, 10) || 0),
          plazo: S(x.plazo, 40)
        })).filter((x)=>x.cantidad > 0) : null;
      if (partes && partes.length) o.partes = partes;
      lineas[k] = o;
    }
    const porLinea = Array.isArray(b.porLinea) ? b.porLinea.slice(0, 200).map((r)=>({
        lineKey: S(r.lineKey, 40),
        sku: S(r.sku, 60),
        ahora: r.ahora == null ? null : Math.max(0, parseInt(r.ahora, 10) || 0),
        plazo: S(r.plazo, 40),
        manual: !!r.manual,
        cantidad: r.cantidad == null ? undefined : parseInt(r.cantidad, 10) || 0,
        partes: Array.isArray(r.partes) ? r.partes.slice(0, 20).map((x)=>({
            cantidad: Math.max(0, parseInt(x.cantidad, 10) || 0),
            plazo: S(x.plazo, 40)
          })).filter((x)=>x.cantidad > 0) : []
      })) : (p.entregas || {}).porLinea || [];
    const bodega = S(b.bodega, 80);
    const prev = String((p.entregas || {}).bodega || "");
    await sql`update app.precot set entregas=${sql.json({
      bodega,
      lineas,
      porLinea
    })}, updated_at=now() where id=${p.id}`;
    const out = {
      ok: true
    };
    // b435: si la cotización/OV ya existe, sus líneas toman el plazo nuevo (sin pick todavía)
    try {
      if (p.sales_order_id) {
        const [so0] = await sql`select id, is_cancelled from app.sales_orders where id=${p.sales_order_id}::uuid`;
        const [pk0] = so0 ? await sql`select count(*)::int n from app.so_pick_lines where sales_order_id=${so0.id}` : [
          {
            n: 1
          }
        ];
        if (so0 && !so0.is_cancelled && !pk0.n) {
          const keys = (p.guardado || {}).lineKeys || {};
          const ls = await sql`select id::text id, sku, quantity::float q from app.sales_order_lines where sales_order_id=${so0.id}`;
          let n = 0;
          for (const l of ls){
            const x = entLin({
              bodega,
              lineas,
              porLinea
            }, l.sku, keys[l.id] || "", Math.round(l.q));
            if (!x) continue;
            await sql`update app.sales_order_lines set plazo_entrega=${x.plazo_entrega}, entrega=${sql.json(x.entrega)} where id=${l.id}::uuid`;
            n++;
          }
          out.plazosLineas = n;
        }
      }
    } catch (_e) {}
    // v137: si cambió la bodega de una cotización ya creada y no empezó picking ⇒ cambia la bodega del documento (cola normal a inFlow)
    if (bodega && p.sales_order_id && normLoc(prev) !== normLoc(bodega)) {
      const loc = await locDe("", bodega);
      const [so] = await sql`select id, location_id, inventory_status, is_quote, version from app.sales_orders where id=${p.sales_order_id}`;
      const [pk] = await sql`select count(*)::int n from app.so_pick_lines where sales_order_id=${p.sales_order_id}`;
      if (!loc) out.avisoUbicacion = "No encontré la ubicación «" + bodega + "»: «Fulfilled from» no se cambió.";
      else if (so && so.location_id === loc.id) out.ubicacionInflow = loc.name;
      else if (so && [
        "quote",
        "unconfirmed",
        "unfulfilled",
        ""
      ].includes(String(so.inventory_status || "").toLowerCase()) && !pk.n) {
        const g = await call({
          op: "get",
          id: so.id
        });
        const L = (g.lineas || []).map((l)=>({
            id: l.id,
            product_id: l.product_id,
            sku: l.sku,
            description: l.description,
            quantity: l.quantity,
            unit_price: l.unit_price,
            discount_pct: l.discount_pct || 0
          }));
        await call({
          op: "save",
          orden: {
            id: so.id,
            customer_id: g.orden.customer_id,
            is_quote: so.is_quote,
            location_id: loc.id
          },
          lineas: L
        });
        out.ubicacionInflow = loc.name;
        out.locationId = loc.iid || loc.id;
      } else out.avisoUbicacion = "La orden ya empezó picking/despacho: «Fulfilled from» NO se cambió (sigue en la bodega original).";
    }
    return out;
  }
  if (accion === "crearSolicitudInterna") {
    const empresa = S(b.empresa, 120);
    const items = b.items || [];
    if (!empresa) return {
      ok: false,
      error: "Falta el cliente"
    };
    if (!items.length) return {
      ok: false,
      error: "La solicitud no tiene productos"
    };
    if (items.length > 200) return {
      ok: false,
      error: "Máximo 200 productos"
    };
    const reqId = String(b.clientReqId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60) || null;
    if (reqId) {
      const [h] = await sql`select id from app.precot where client_req_id=${reqId} and estado<>'BORRADA'`;
      if (h) return {
        ok: true,
        fila: h.id,
        dedup: "clientReqId"
      };
    }
    const im = itemsMin(items);
    const firma = im.map((i)=>i.sku + "x" + i.cantidad).join("|");
    const rec = await sql`select id, items from app.precot where lower(trim(usuario))=lower(${actor}) and coalesce(nullif(estado,''),'NUEVA') in ('NUEVA','EN REVISION') and trim(inflow_num)='' and fecha > now() - make_interval(mins => ${DEDUP_MIN}) order by id desc limit 60`;
    for (const r of rec)if (normEmp((await get1(r.id))?.empresa) === normEmp(empresa) && (r.items || []).map((i)=>S(i.sku, 60) + "x" + Math.max(1, parseInt(i.cantidad, 10) || 1)).join("|") === firma) return {
      ok: true,
      fila: r.id,
      dedup: "contenido"
    };
    const [n] = await sql`insert into app.precot(id,fecha,usuario,empresa,contacto,n,items,estado,entregas,origen,client_req_id) values (nextval('app.precot_id_seq'),now(),${actor},${empresa},${"interno: " + actor},${im.length},${sql.json(im)},'NUEVA',${sql.json(b.bodega ? {
      bodega: S(b.bodega, 80),
      lineas: {}
    } : {})},'app',${reqId}) returning id`;
    // vínculo automático si el nombre coincide exacto con un cliente
    try {
      if (!await vinculoDe(empresa)) {
        const [c] = await sql`select inflow_id::text iid, id::text sid, trim(name) name from app.customers where lower(trim(name))=lower(${empresa}) or lower(trim(coalesce(nombre_comercial,'')))=lower(${empresa}) limit 1`;
        if (c) await vincular(empresa, c.iid || c.sid, c.name);
      }
    } catch (_) {}
    return {
      ok: true,
      fila: n.id
    };
  }
  if (accion === "vincularClienteCot") {
    const empresa = S(b.empresa, 120), cid = S(b.customerId, 40);
    if (!empresa || !cid) return {
      ok: false,
      error: "Faltan datos del vínculo"
    };
    const ya = await vinculoDe(empresa);
    await vincular(empresa, cid, S(b.nombre, 160));
    return ya ? {
      ok: true,
      actualizado: true
    } : {
      ok: true
    };
  }
  if (accion === "getClienteInflowData") {
    const cu = await clientePorInflow(S(b.customerId, 40));
    if (!cu) return {
      ok: false,
      error: "Cliente no encontrado"
    };
    const [ad] = await sql`select address from app.customer_addresses where customer_id=${cu.id} order by (id=${cu.default_billing_address_id || null}::uuid) desc limit 1`;
    const a = ad?.address || {};
    const dir = [
      a.address1 || a.line1 || "",
      a.address2 || a.line2 || "",
      [
        a.city || "",
        a.state || ""
      ].filter(Boolean).join(", "),
      a.country || ""
    ].filter(Boolean).join("\n");
    const [pt] = cu.payment_terms_id ? await sql`select name from app.payment_terms where id=${cu.payment_terms_id}` : [
      null
    ];
    const ruc = String(cu.ruc || "").replace(/\D/g, "");
    return {
      ok: true,
      cliente: {
        nombre: String(cu.name || "").trim(),
        ruc: /^\d{13}$/.test(ruc) ? ruc : "",
        direccion: dir,
        contacto: cu.contact_name || "",
        telefono: cu.phone || "",
        email: cu.email || "",
        terminos: pt?.name || ""
      }
    };
  }
  if (accion === "getUbicacionesCot") {
    const L = await sql`select l.id, l.inflow_id::text iid, trim(l.name) name, coalesce(sum(s.quantity) filter (where s.quantity>0),0)::float tot, count(distinct s.product_id) filter (where s.quantity>0)::int np from app.locations l left join app.stock_levels s on s.location_id=l.id where coalesce(l.is_active,true) group by 1,2,3`;
    return {
      ok: true,
      defecto: "BP",
      inflowLocations: L.length,
      ubicaciones: UBIC.map((u)=>{
        const h = L.find((l)=>u.re.test(normLoc(l.name)));
        return {
          key: u.key,
          label: u.label,
          nombre: h ? h.name : "",
          locationId: h ? h.iid || h.id : "",
          stockTotal: h ? r2(h.tot) : 0,
          productos: h ? h.np : 0
        };
      })
    };
  }
  if (accion === "crearCotInflow") {
    const L0 = b.lineas || [];
    if (!L0.length) return {
      ok: false,
      error: "La cotización no tiene líneas"
    };
    for (const l of L0){
      if (!l.productId) return {
        ok: false,
        error: "Línea sin producto en Minecore: " + (l.sku || "?") + ". Quita esa línea o corrige el SKU."
      };
      if (!(Number(l.precio) > 0)) return {
        ok: false,
        error: "Precio inválido en " + l.sku
      };
      if (!(parseInt(l.cantidad, 10) > 0)) return {
        ok: false,
        error: "Cantidad inválida en " + l.sku
      };
      const d = Number(l.descuento) || 0;
      if (d < 0 || d >= 100) return {
        ok: false,
        error: "Descuento inválido en " + l.sku + " (0-99%)"
      };
    }
    const p = await get1(b.id);
    if (!p) return {
      ok: false,
      error: "Solicitud no encontrada"
    };
    if (String(p.inflow_num || "").trim()) return {
      ok: true,
      orderNumber: p.inflow_num,
      salesOrderId: p.so_inflow_id || p.sales_order_id || "",
      cliente: p.empresa,
      yaExistia: true,
      precotsBorradas: (await marcarBorradas(await convertidas(p.id), "auto al crear")).borradas
    };
    if (p.estado === "BORRADA") return {
      ok: false,
      error: "Esta pre-cotización ya fue borrada (era una copia de otra ya creada). Vuelve a Pre-cotizaciones."
    };
    const vinc = await vinculoDe(p.empresa);
    if (!vinc || !vinc.customerId) return {
      ok: false,
      error: 'Primero vincula "' + p.empresa + '" con su cliente (botón Vincular).'
    };
    const cu = await clientePorInflow(vinc.customerId);
    if (!cu) return {
      ok: false,
      error: "El cliente vinculado no existe en Supabase. Vuelve a vincularlo."
    };
    // bloqueo por id de Supabase (además del chequeo de save)
    if (cu.bloqueado) return {
      ok: false,
      error: `Cliente BLOQUEADO (${String(cu.name).trim()}): ${cu.bloqueo_motivo || "compromiso de pago incumplido"}. No se pueden crear cotizaciones hasta que administración lo desbloquee.`
    };
    // candado contra doble toque: se reserva la fila
    const lk = await sql`update app.precot set estado='CREANDO', updated_at=now() where id=${p.id} and estado in ('NUEVA','EN REVISION') and trim(inflow_num)='' returning id`;
    if (!lk.length) {
      const q = await get1(p.id);
      if (q && q.inflow_num) return {
        ok: true,
        orderNumber: q.inflow_num,
        salesOrderId: q.so_inflow_id || "",
        cliente: q.empresa,
        yaExistia: true,
        precotsBorradas: []
      };
      return {
        ok: false,
        error: "Esta cotización ya se está creando. Espera unos segundos y recarga."
      };
    }
    try {
      const loc = await locDe(b.locationId, b.bodega || (p.entregas || {}).bodega);
      const campos = b.campos || {};
      const cf = {};
      for(let i = 1; i <= 10; i++)if (campos["custom" + i]) cf["custom" + i] = S(campos["custom" + i], 200);
      const L = await lineasSave(L0, null, p.entregas);
      const r = await call({
        op: "save",
        orden: {
          customer_id: cu.id,
          is_quote: true,
          location_id: loc?.id || null,
          po_number: campos.poNumber ? S(campos.poNumber, 100) : null,
          order_remarks: "Cotización vía Minecore App" + (p.contacto ? " (contacto: " + p.contacto + ")" : "") + ". Revisada por " + actor + ".",
          ...Object.keys(cf).length ? {
            custom_fields: cf
          } : {}
        },
        lineas: L.map(({ _lineKey, ...x })=>x)
      });
      const [so] = await sql`select id, inflow_id, order_number from app.sales_orders where id=${r.id}::uuid`;
      const lm = lineasMin(L0);
      const g = {
        precios: {},
        cantidades: {},
        descuentos: {},
        campos,
        lineas: lm,
        modoDesc: "supabase"
      };
      for (const l of lm){
        g.precios[l.sku] = l.precio;
        g.cantidades[l.sku] = l.cantidad;
        g.descuentos[l.sku] = l.descuento;
      }
      const ent = {
        ...p.entregas || {},
        ...loc ? {
          bodega: loc.name
        } : {}
      };
      await sql`update app.precot set estado='CREADA', guardado=${sql.json(g)}, inflow_num=${so.order_number}, so_inflow_id=${so.inflow_id || so.id}, sales_order_id=${so.id}, fecha_creada=now(), entregas=${sql.json(ent)}, updated_at=now() where id=${p.id}`;
      await guardarLineKeys(p.id, so.id, L);
      const email = b.avisar === true ? await notificarCot(p, cu.id, so.order_number, L0, false) : "";
      const borr = (await marcarBorradas(await convertidas(p.id), "auto al crear")).borradas;
      return {
        ok: true,
        orderNumber: so.order_number,
        salesOrderId: so.inflow_id || so.id,
        supabaseId: so.id,
        cliente: vinc.nombre || cu.name,
        modoDescuento: "supabase",
        emailEnviado: email,
        precotsBorradas: borr,
        ...loc ? {
          locationId: loc.iid || loc.id,
          ubicacion: loc.name
        } : {},
        outbox: r.outbox
      };
    } catch (e) {
      await sql`update app.precot set estado=${p.estado || "NUEVA"}, updated_at=now() where id=${p.id} and estado='CREANDO'`;
      return {
        ok: false,
        error: "No se pudo crear la cotización: " + String(e?.message || e).slice(0, 300)
      };
    }
  }
  if (accion === "editarCotCreada" || accion === "editarOrdenInflow") {
    const L0 = b.lineas || [];
    if (!L0.length) return {
      ok: false,
      error: "Sin líneas"
    };
    let p = null, soId = "";
    if (accion === "editarCotCreada") {
      p = await get1(b.id);
      if (!p) return {
        ok: false,
        error: "Solicitud no encontrada"
      };
      if (!CREADOS.includes(p.estado)) return {
        ok: false,
        error: "Solo se editan cotizaciones u órdenes ya creadas"
      };
      soId = p.sales_order_id || "";
      if (!soId) return {
        ok: false,
        error: "Sin documento en Supabase; edítala desde Ventas"
      };
    } else {
      const iid = S(b.salesOrderId, 40);
      const [s] = UUID.test(iid) ? await sql`select id from app.sales_orders where inflow_id=${iid}::uuid or id=${iid}::uuid limit 1` : [];
      if (!s) return {
        ok: false,
        error: "Orden no encontrada en Supabase"
      };
      soId = s.id;
      p = (await sql`select * from app.precot where sales_order_id=${soId} limit 1`)[0] || null;
    }
    const g0 = await call({
      op: "get",
      id: soId
    });
    const L = await lineasSave(L0, soId, p ? p.entregas : null);
    const r = await call({
      op: "save",
      orden: {
        id: soId,
        customer_id: g0.orden.customer_id,
        is_quote: g0.orden.is_quote
      },
      lineas: L.map(({ _lineKey, ...x })=>x),
      ...b.forzar_facturada === true ? {
        forzar_facturada: true
      } : {}
    });
    const num = r.order_number;
    if (p) {
      const lm = lineasMin(L0);
      const g = {
        ...p.guardado || {},
        precios: {},
        cantidades: {},
        descuentos: {},
        lineas: lm
      };
      for (const l of lm){
        g.precios[l.sku] = l.precio;
        g.cantidades[l.sku] = l.cantidad;
        g.descuentos[l.sku] = l.descuento;
      }
      const im = lm.map((l)=>({
          sku: l.sku,
          nombre: S(l.nombre, 120),
          cantidad: l.cantidad
        }));
      await sql`update app.precot set guardado=${sql.json(g)}, items=${sql.json(im)}, n=${im.length}, fecha_actualizada=now(), updated_at=now() where id=${p.id}`;
      await guardarLineKeys(p.id, soId, L);
    }
    const [cu] = await sql`select id from app.customers where id=${g0.orden.customer_id}`;
    const email = b.avisar === true && p ? await notificarCot(p, cu?.id, num, L0, true) : "";
    return {
      ok: true,
      orderNumber: num,
      emailEnviado: email,
      outbox: r.outbox,
      ...r.stock_devuelto?.length ? {
        stockDevuelto: r.stock_devuelto
      } : {}
    };
  }
  if (accion === "convertirCotOrden") {
    let p = null, soId = "";
    if (Number(b.id) >= 2) {
      p = await get1(b.id);
      if (!p) return {
        ok: false,
        error: "Cotización no encontrada"
      };
      if (p.estado === "ORDEN") return {
        ok: false,
        error: "Ya es Orden de Venta (" + (p.num_ov || "") + ")"
      };
      if (p.estado !== "APROBADA" && p.estado !== "CREADA") return {
        ok: false,
        error: "Primero crea la cotización"
      };
      soId = p.sales_order_id || "";
      if (!soId) return {
        ok: false,
        error: "Sin documento en Supabase; conviértela desde Ventas"
      };
    } else {
      const iid = S(b.salesOrderId, 40);
      if (!UUID.test(iid)) return {
        ok: false,
        error: "Cotización inválida"
      };
      const [s] = await sql`select id from app.sales_orders where inflow_id=${iid}::uuid or id=${iid}::uuid limit 1`;
      soId = s?.id || "";
      if (!soId) {
        await call({
          op: "pullOrder",
          inflow_id: iid
        }).catch(()=>null);
        const [s2] = await sql`select id from app.sales_orders where inflow_id=${iid}::uuid limit 1`;
        soId = s2?.id || "";
      }
      if (!soId) return {
        ok: false,
        error: "Cotización no encontrada en Supabase"
      };
      p = (await sql`select * from app.precot where sales_order_id=${soId} limit 1`)[0] || null;
    }
    const [so0] = await sql`select is_quote, order_number, quote_number from app.sales_orders where id=${soId}`;
    if (so0 && !so0.is_quote) {
      if (p) await sql`update app.precot set estado='ORDEN', num_ov=${so0.order_number}, updated_at=now() where id=${p.id}`;
      return {
        ok: true,
        numOV: so0.order_number,
        numSQ: so0.quote_number || p?.inflow_num || "",
        renumerado: false,
        isQuote: false,
        yaEraOrden: true
      };
    }
    const r = await call({
      op: "convert",
      id: soId
    }); // bloqueo (chkBloq por id de Supabase) + espejo verificado a inFlow
    if (p) await sql`update app.precot set estado='ORDEN', num_ov=${r.order_number}, updated_at=now() where id=${p.id}`;
    return {
      ok: true,
      numOV: r.order_number,
      numSQ: r.quote_number || p?.inflow_num || "",
      renumerado: false,
      isQuote: false,
      inflow: r.inflow
    };
  }
  if (accion === "borrarPreCot") {
    const p = await get1(b.id);
    if (!p) return {
      ok: false,
      error: "No encontrada"
    };
    if (p.estado === "BORRADA") return {
      ok: true,
      estado: "BORRADA"
    };
    await sql`update app.precot set estado='BORRADA', borrado_por=${actor}, borrado_at=now(), borrado_motivo='manual', updated_at=now() where id=${p.id}`;
    return {
      ok: true,
      estado: "BORRADA",
      estadoAnterior: p.estado
    };
  }
  if (accion === "getPrecotsConvertidas") {
    const c = await convertidas(0);
    const pe = (await sql`select id, usuario, empresa, estado, inflow_num from app.precot order by id`).filter(pend).map((r)=>r.id);
    return {
      ok: true,
      n: c.length,
      filas: c.map((x)=>x.fila),
      detalle: c,
      pendientes: pe.length,
      pendientesFilas: pe,
      version: "supabase"
    };
  }
  if (accion === "borrarPrecotsConvertidas") {
    const filtro = Array.isArray(b.filas) && b.filas.length ? new Set(b.filas.map((f)=>parseInt(f, 10)).filter((n)=>n >= 2)) : null;
    let cands, origen;
    if (b.todas === true) {
      if (String(b.confirmar || "") !== TODAS) return {
        ok: false,
        error: "Falta la confirmación «" + TODAS + "». No se borró nada."
      };
      if (!filtro) return {
        ok: false,
        error: "Falta la lista de pre-cotizaciones confirmadas. No se borró nada."
      };
      cands = (await sql`select id, usuario, empresa, estado, inflow_num from app.precot order by id`).filter(pend).map((r)=>({
          fila: r.id,
          motivo: "todas las pendientes (doble confirmación)",
          inflowNum: ""
        }));
      origen = "lote TODAS";
    } else {
      cands = await convertidas(0);
      origen = "lote ya en inFlow";
    }
    if (filtro) cands = cands.filter((c)=>filtro.has(c.fila));
    const r = await marcarBorradas(cands, origen);
    return {
      ok: true,
      n: r.borradas.length,
      borradas: r.borradas,
      omitidas: r.omitidas,
      respaldo: "app.precot (estado BORRADA)"
    };
  }
  // ---------- portal del cliente (y usuarios internos con Inventario)
  if (accion === "misCotizaciones") {
    const rows = await sql`select p.*, to_char(p.fecha at time zone 'America/Guayaquil','YYYY-MM-DD HH24:MI') ftxt, to_char(p.fecha_creada at time zone 'America/Guayaquil','YYYY-MM-DD HH24:MI') fctxt, to_char(p.fecha_actualizada at time zone 'America/Guayaquil','YYYY-MM-DD HH24:MI') fatxt from app.precot p where lower(trim(usuario))=lower(trim(${actor})) and coalesce(nullif(estado,''),'NUEVA') not in ('BORRADA','CREANDO') order by id desc limit 50`;
    const skus = [
      ...new Set(rows.flatMap((r)=>(Array.isArray(r.items) ? r.items : []).map((i)=>S(i.sku, 60))))
    ];
    const im = {};
    for (const x of (await sql`select sku, img from app.v_inventario_portal where sku = any(${skus}::text[])`))im[x.sku] = x.img || "";
    const out = [];
    for (const r of rows){
      const items = (Array.isArray(r.items) ? r.items : []).map((it)=>({
          ...it,
          img: im[it.sku] || ""
        }));
      const sol = {
        id: r.id,
        fecha: r.ftxt || r.fecha_txt || "",
        empresa: r.empresa,
        n: r.n || items.length,
        items,
        estado: r.estado || "NUEVA",
        inflowNum: r.inflow_num || "",
        fechaCreada: r.fctxt || "",
        fechaActualizada: r.fatxt || "",
        numOV: r.num_ov || "",
        soId: r.sales_order_id || null // r528: el PDF/detalle del cliente usan el MISMO documento que el admin
      };
      if (CREADOS.includes(sol.estado)) {
        // precios vigentes: del documento en Supabase (fuente de verdad); respaldo: lo guardado al crear
        const ls = r.sales_order_id ? await sql`select sku, description, quantity::float q, unit_price::float pu, coalesce(discount_pct,0)::float d from app.sales_order_lines where sales_order_id=${r.sales_order_id} and not coalesce(is_discarded,false) order by line_num` : [];
        const g = r.guardado || {}, pr = g.precios || {}, ds = g.descuentos || {}, ca = g.cantidades || {};
        const base = ls.length ? ls.map((l)=>({
            sku: l.sku,
            nombre: l.description,
            cantidad: Math.round(l.q),
            precio: l.pu,
            descuento: l.d
          })) : items.map((it)=>({
            sku: it.sku,
            nombre: it.nombre,
            cantidad: parseInt(ca[it.sku] !== undefined ? ca[it.sku] : it.cantidad, 10) || 1,
            precio: Number(pr[it.sku]) || 0,
            descuento: Number(ds[it.sku]) || 0
          }));
        let tot = 0;
        sol.items = base.map((l)=>{
          const fin = r2(l.precio * (1 - l.descuento / 100));
          tot += fin * l.cantidad;
          return {
            sku: l.sku,
            nombre: l.nombre,
            img: im[l.sku] || "",
            cantidad: l.cantidad,
            precio: l.precio,
            descuento: l.descuento,
            precioFinal: fin,
            subtotal: r2(fin * l.cantidad)
          };
        });
        sol.subtotal = r2(tot);
      }
      out.push(sol);
    }
    return {
      ok: true,
      solicitudes: out
    };
  }
  if (accion === "aprobarCotCliente") {
    if (user.rol !== "cliente") return {
      ok: false,
      error: "Solo el cliente aprueba su cotización"
    };
    if (!user.aprobado) return {
      ok: false,
      error: "Tu acceso está pendiente de aprobación"
    };
    const p = await getP(b);
    if (!p) return {
      ok: false,
      error: "Cotización no encontrada"
    };
    if (String(p.empresa || "").trim().toLowerCase() !== user.empresa.toLowerCase() && String(p.usuario || "").trim().toLowerCase() !== actor.toLowerCase()) return {
      ok: false,
      error: "Esta cotización no pertenece a tu organización"
    };
    if (p.estado === "APROBADA") return {
      ok: true,
      ya: true
    };
    if (p.estado === "ORDEN") return {
      ok: true,
      ya: true,
      conv: {
        estado: "ORDEN",
        so: p.num_ov || ""
      }
    }; // r525 idempotente
    if (p.estado !== "CREADA") return {
      ok: false,
      error: "Aún no hay cotización con precios para aprobar"
    };
    const tr = await sql`update app.precot set estado='APROBADA', aprobacion=${"Aprobó: " + actor + " · " + fecha(new Date())}, updated_at=now() where id=${p.id} and estado='CREADA' returning id`;
    if (!tr.length) return {
      ok: true,
      ya: true
    }; // r525: idempotente (doble toque / carrera)
    if (p.sales_order_id) await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
      aprobado: {
        por: actor,
        at: new Date().toISOString(),
        precot: p.id
      }
    })} where id=${p.sales_order_id}`.catch(()=>null);
    await mail("cot_aprobada", p.id, Deno.env.get("COT_MAIL_DUENO") || CARRITO_DESTINO, "🟢 Cotización APROBADA por el cliente — " + p.inflow_num + " (" + p.empresa + ")", `<div style="font-family:Arial,sans-serif"><h3 style="color:#444824">El cliente aprobó su cotización</h3><p><b>${esc(p.empresa)}</b> aprobó la cotización <b>${esc(p.inflow_num)}</b> (${esc(actor)}).</p><p>Entra a la Minecore App → 🧾 Cotizaciones → conviértela en Orden de Venta para despachar.</p></div>`);
    // r525 (508.8) EFCH: aprobar ⇒ conversión automática por el MISMO camino admin (op convert) + división -1/-2 si falta stock en Bodega principal
    let conv = null;
    if (p.sales_order_id) conv = await autoConv(p);
    return {
      ok: true,
      ...conv ? {
        conv
      } : {}
    };
  }
  if (accion === "rechazarCotCliente") {
    if (user.rol !== "cliente") return {
      ok: false,
      error: "Solo el cliente rechaza su cotización"
    };
    if (!user.aprobado) return {
      ok: false,
      error: "Tu acceso está pendiente de aprobación"
    };
    const p = await getP(b);
    if (!p) return {
      ok: false,
      error: "Cotización no encontrada"
    };
    if (String(p.empresa || "").trim().toLowerCase() !== user.empresa.toLowerCase() && String(p.usuario || "").trim().toLowerCase() !== actor.toLowerCase()) return {
      ok: false,
      error: "Esta cotización no pertenece a tu organización"
    };
    if (p.estado === "RECHAZADA") return {
      ok: true,
      ya: true
    };
    if (p.estado !== "CREADA") return {
      ok: false,
      error: p.estado === "NUEVA" ? "Aún no hay cotización con precios" : "Esta cotización ya fue " + (p.estado === "ORDEN" ? "convertida en Orden de Venta" : "aprobada")
    };
    const motivo = S(b.motivo, 500);
    const tr = await sql`update app.precot set estado='RECHAZADA', aprobacion=${"Rechazó: " + actor + " · " + fecha(new Date()) + (motivo ? " · " + motivo : "")}, updated_at=now() where id=${p.id} and estado='CREADA' returning id`;
    if (!tr.length) return {
      ok: true,
      ya: true
    };
    if (p.sales_order_id) await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
      rechazado: {
        por: actor,
        at: new Date().toISOString(),
        motivo
      }
    })} where id=${p.sales_order_id}`.catch(()=>null);
    await avisoAdmin("cot_rechazada", "rech-" + p.id, "❌ " + actor + " (" + p.empresa + ") rechazó la cotización " + (p.inflow_num || "#" + p.id) + (motivo ? " — " + motivo : ""), "vcot");
    return {
      ok: true
    };
  }
  // r525 (508.8): migra una precot antigua (app.precot sin documento) al flujo nuevo ⇒ cotización real «Solicitud cliente». Solo por x-sheets-secret con rol admin (portal-api no la reenvía).
  if (accion === "migrarPrecot") {
    if (user.rol !== "admin") return {
      ok: false,
      error: "Solo admin"
    };
    const p = await get1(b.id);
    if (!p) return {
      ok: false,
      error: "Precot no existe"
    };
    if (p.sales_order_id) return {
      ok: true,
      ya: true,
      cotizacion: p.inflow_num
    };
    const rq = await self({
      op: "cli_solicitud",
      actor: S(p.usuario, 60),
      prueba: prueba || undefined,
      empresa: p.empresa,
      usuario: p.usuario,
      contacto: p.contacto,
      comentario: "Migrada de la precot #" + p.id,
      items: (Array.isArray(p.items) ? p.items : []).map((x)=>({
          sku: x.sku,
          cantidad: x.cantidad
        }))
    });
    if (!rq || rq.ok === false) return {
      ok: false,
      error: rq?.error || "No se pudo crear"
    };
    await sql`update app.precot set sales_order_id=${rq.id}::uuid, inflow_num=${rq.order_number}, updated_at=now() where id=${p.id} and sales_order_id is null`;
    await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
      precot: p.id,
      empresa: p.empresa,
      at: new Date(p.fecha || Date.now()).toISOString()
    })} where id=${rq.id}::uuid`;
    return {
      ok: true,
      cotizacion: rq.order_number,
      id: rq.id
    };
  }
  // r525: limpieza de datos de PRUEBA del flujo (solo actor TEST_ + prueba): cierra avisos y archiva precots de usuarios TEST_
  if (accion === "limpiarPrueba") {
    if (!prueba) return {
      ok: false,
      error: "Solo modo prueba"
    };
    const a = await sql`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${actor} where estado='abierto' and tipo like 'cot\\_%' and texto ~ '^\\S+ TEST_' returning id`;
    const p = await sql`update app.precot set estado='BORRADA', borrado_por=${actor}, borrado_at=now(), borrado_motivo='prueba r525' where usuario like 'TEST\\_%' and borrado_at is null returning id`;
    return {
      ok: true,
      avisos: a.length,
      precots: p.length
    };
  }
  if (accion === "enviarCarrito") {
    const items = b.items;
    if (!items || !items.length) return {
      ok: false,
      error: "El carrito está vacío"
    };
    if (items.length > 200) return {
      ok: false,
      error: "Máximo 200 productos por solicitud"
    };
    let empresa = S(b.empresa, 120);
    if (user.rol === "cliente" && user.empresa) empresa = user.empresa;
    const contacto = S(b.contacto, 160);
    if (!empresa || !contacto) return {
      ok: false,
      error: "Falta la empresa o el contacto"
    };
    const comentario = S(b.comentario, 1000);
    const im = itemsMin(items);
    const filas = im.map((it)=>`<tr><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(it.sku)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(String((items.find((x)=>x.sku === it.sku) || {}).nombre || "").slice(0, 200))}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right"><b>${it.cantidad}</b></td></tr>`).join("");
    const [n] = await sql`insert into app.precot(id,fecha,usuario,empresa,contacto,n,items,estado,origen) values (nextval('app.precot_id_seq'),now(),${actor},${empresa},${contacto},${im.length},${sql.json(im)},'NUEVA','carrito') returning id`;
    // r525 (508.8) EFCH: la solicitud del carrito crea una COTIZACIÓN REAL en sales_orders (portal.solicitud) → Aviso cotNueva + módulo Cotizaciones
    let soNum = "", soErr = "";
    try {
      const rq = await call({
        op: "cli_solicitud",
        empresa,
        usuario: actor,
        contacto,
        comentario,
        items: im.map((x)=>({
            sku: x.sku,
            cantidad: x.cantidad
          }))
      });
      soNum = rq.order_number || "";
      await sql`update app.precot set sales_order_id=${rq.id}::uuid, inflow_num=${soNum}, updated_at=now() where id=${n.id}`;
      await sql`update app.sales_orders set portal=coalesce(portal,'{}'::jsonb) || ${sql.json({
        precot: n.id,
        empresa
      })} where id=${rq.id}::uuid`;
    } catch (e) {
      soErr = String(e?.message || e).slice(0, 300);
    }
    const html = `<div style="font-family:Arial,sans-serif;max-width:640px"><h2 style="color:#1a4d7a">🛒 Solicitud de cotización</h2><p><b>Empresa:</b> ${esc(empresa)}<br><b>Contacto:</b> ${esc(contacto)}<br><b>Usuario de la app:</b> ${esc(actor)} (${esc(user.rol)})<br><b>Fecha:</b> ${fecha(new Date())}</p><table style="border-collapse:collapse;width:100%"><tr style="background:#1a4d7a;color:#fff"><th style="padding:8px 10px;text-align:left">SKU</th><th style="padding:8px 10px;text-align:left">Producto</th><th style="padding:8px 10px;text-align:right">Cantidad</th></tr>${filas}</table>${comentario ? "<p><b>Comentario:</b><br>" + esc(comentario).replace(/\n/g, "<br>") + "</p>" : ""}</div>`;
    await mail("carrito", n.id, CARRITO_DESTINO, "🛒 Cotización solicitada" + (soNum ? " " + soNum : "") + " — " + empresa + " (" + im.length + " producto" + (im.length === 1 ? "" : "s") + ")", html);
    return {
      ok: true,
      n: im.length,
      fila: n.id,
      cotizacion: soNum,
      ...soErr ? {
        aviso: soErr
      } : {}
    };
  }
  return null;
}
