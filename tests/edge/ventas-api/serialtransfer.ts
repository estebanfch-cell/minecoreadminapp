// Serialización atómica de stk_transfer (ventas-api).
// Política de estado copiada de app.inv_refresh_from_inflow (fuente desplegada):
//   nombre de bodega ILIKE %ALQUILER% → alquilada
//   nombre de bodega ILIKE %CONSIGNA% → consignada
//   cualquier otra bodega → en_stock
// reservada y defectuosa no se convierten. No se escribe customer_id ni sales_order_id.
// No se lee remarks para inventar una serie. dry_run no toma advisory, secuencia, auditoría ni stock.
const EPS = 1e-9;
const near = (a, b)=>Math.abs(Number(a) - Number(b)) <= 1e-6;
const BLOCKED = new Set([
  "vendida",
  "consumida",
  "devuelta_proveedor",
  "fuera"
]);
const KEEP = new Set([
  "reservada",
  "defectuosa"
]);
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const SUB = (x)=>String(x || "").trim().toUpperCase();
export const isDryRun = (b)=>b?.dry_run === true || b?.dry_run === "true" || b?.dry_run === 1;
export function destinationStatus(locationName, prev) {
  if (KEEP.has(prev)) return prev;
  const n = String(locationName || "");
  if (/ALQUILER/i.test(n)) return "alquilada";
  if (/CONSIGNA/i.test(n)) return "consignada";
  return "en_stock";
}
export function explicitSerials(line) {
  const raw = [];
  if (!line || typeof line !== "object") return raw;
  if (Array.isArray(line.serials)) raw.push(...line.serials);
  else if (Array.isArray(line.serial_numbers)) raw.push(...line.serial_numbers);
  else if (line.serial != null && String(line.serial).trim()) raw.push(line.serial);
  return raw.map((s)=>String(s ?? "").trim()).filter(Boolean);
}
export function serialMetas(line) {
  const x = line && line.extras;
  const arr = Array.isArray(x) ? x : [];
  return arr.filter((e)=>e && e.serial && e.serial_id && e.status_before);
}
export function resolveChoice({ track, rows, cards, qty, explicit }) {
  const q = Number(qty);
  if (!(q > 0)) throw new Error("Línea inválida");
  const stockRows = rows || [];
  const cardRows = cards || [];
  const named = explicit || [];
  const positive = stockRows.filter((r)=>String(r.serial || "") !== "" && Number(r.quantity) > EPS);
  const blank = Number((stockRows.find((r)=>String(r.serial || "") === "") || {}).quantity || 0);
  const serialish = !!track || positive.length > 0 || cardRows.some((c)=>Number(c.quantity) > EPS);
  if (!serialish) return {
    mode: "plain"
  };
  if (Math.abs(q - Math.round(q)) > 1e-6) throw new Error("Producto con serie exige cantidad entera. No se movió stock.");
  const n = Math.round(q);
  if (positive.some((r)=>!cardRows.some((c)=>c.serial_no === r.serial))) throw new Error("Saldo con serie sin ficha en el origen. No se movió stock.");
  if (named.length) {
    if (named.length !== n) throw new Error(`La cantidad ${n} no coincide con ${named.length} series. No se movió stock.`);
    const seen = new Set();
    const chosen = [];
    for (const name of named){
      const key = name.toUpperCase();
      if (seen.has(key)) throw new Error("Serie repetida en la transferencia: " + name + ". No se movió stock.");
      seen.add(key);
      const exact = cardRows.filter((c)=>c.serial_no === name);
      const loose = exact.length ? exact : cardRows.filter((c)=>c.serial_no.toUpperCase() === key);
      if (loose.length !== 1) throw new Error("La serie " + name + " no está de forma inequívoca en el origen. No se movió stock.");
      const c = loose[0];
      if (BLOCKED.has(c.status) || c.status === "en_transferencia") throw new Error("La serie " + name + " no se puede transferir en estado " + c.status + ". No se movió stock.");
      if (!near(c.quantity, 1)) throw new Error("La serie " + name + " no tiene saldo 1 en el origen. No se movió stock.");
      chosen.push(c);
    }
    return {
      mode: "serial",
      serials: chosen
    };
  }
  const usable = cardRows.filter((c)=>near(c.quantity, 1) && !BLOCKED.has(c.status) && c.status !== "en_transferencia");
  if (blank <= EPS && usable.length === n) return {
    mode: "serial",
    serials: usable.slice().sort((a, b)=>a.serial_no < b.serial_no ? -1 : 1)
  };
  if (!usable.length) throw new Error("El producto controla series y no hay una serie inequívoca en el origen. Indique las series. No se movió stock.");
  throw new Error(`Serie ambigua (${usable.length} series útiles en origen, cantidad ${n}). Indique las series. No se movió stock.`);
}
function metaOf(c) {
  return {
    serial: c.serial_no,
    serial_id: c.id,
    status_before: c.status,
    loc_before: c.location_id,
    sub_before: c.sublocation || "",
    customer_id: c.customer_id || null
  };
}
function assertWrite(io) {
  if (io.dry) {
    const err = new Error("dry_run intentó escribir");
    err.dry = true;
    throw err;
  }
  io.writes = (io.writes || 0) + 1;
}
async function owned(io, serialId, docId) {
  const e = await io.lastEvent(serialId);
  if (e && e.doc_id && e.doc_id !== docId) throw new Error("Hay un movimiento de serie posterior. No se cambió stock.");
}
async function placeCard(io, spec) {
  const cur = await io.serialById(spec.id);
  if (!cur) throw new Error("Ficha de serie no encontrada. No se dejó stock a medias.");
  if ((cur.customer_id || null) !== (spec.customer_id || null)) throw new Error("La ficha de la serie cambió. No se dejó stock a medias.");
  const fromLoc = cur.location_id;
  const u = await io.updateSerial({
    id: spec.id,
    status: spec.status,
    location_id: spec.location_id,
    sublocation: spec.sublocation,
    expect: {
      status: cur.status,
      location_id: cur.location_id,
      sublocation: cur.sublocation || ""
    }
  });
  if (!u) throw new Error("La ficha de la serie cambió durante la transferencia. No se dejó stock a medias.");
  await io.insertEvent({
    serial_id: spec.id,
    event: "transferida",
    doc_type: "stock_transfer",
    doc_id: spec.doc_id,
    doc_number: spec.doc_number,
    from_location_id: fromLoc,
    to_location_id: spec.location_id,
    sublocation: spec.sublocation || "",
    source: "portal"
  });
  return cur;
}
async function applyQty(io, spec) {
  const before = await io.productSum(spec.product_id);
  await io.moveLevel(spec);
  if (spec.serial) await io.stampLedger({
    ...spec,
    qtyBefore: before,
    qtyAfter: before + Number(spec.delta)
  });
}
function previewLine(line, toName, transit) {
  if (line.mode === "plain") return {
    product_id: line.product_id,
    quantity: line.qty,
    from_sub: line.from_sub,
    to_sub: line.to_sub,
    mode: "plain",
    serials: []
  };
  return {
    product_id: line.product_id,
    quantity: line.qty,
    from_sub: line.from_sub,
    to_sub: line.to_sub,
    mode: "serial",
    serials: line.serials.map((c)=>({
        serial_no: c.serial_no,
        status_before: c.status,
        status_after: transit ? "en_transferencia" : destinationStatus(toName, c.status)
      }))
  };
}
async function planCrear(io, b, LOC) {
  const from = U(b.from_location_id) || LOC_OK(LOC);
  const to = U(b.to_location_id) || from;
  const L = b.lineas || [];
  if (!L.length) throw new Error("Sin líneas");
  const fromLoc = await io.location(from);
  const toLoc = await io.location(to);
  if (!fromLoc || !toLoc) throw new Error("Bodega no existe");
  const bins = [];
  const seenBin = new Set();
  for (const x of L){
    const pid = U(x.product_id);
    if (!pid) throw new Error("Línea inválida");
    const fs = SUB(x.from_sub);
    const key = pid + "|" + from + "|" + fs;
    if (!seenBin.has(key)) {
      seenBin.add(key);
      bins.push({
        product_id: pid,
        location_id: from,
        sub: fs
      });
    }
  }
  bins.sort((a, c)=>a.product_id < c.product_id ? -1 : a.product_id > c.product_id ? 1 : a.sub < c.sub ? -1 : 1);
  if (!io.dry) for (const bin of bins)await io.lockBin(bin.product_id, bin.location_id, bin.sub);
  const planned = [];
  const taken = new Set();
  for (const x of L){
    const pid = U(x.product_id);
    const q = Number(x.quantity);
    if (!(q > 0) || !pid) throw new Error("Línea inválida");
    const fs = SUB(x.from_sub), ts = SUB(x.to_sub);
    if (from === to && fs === ts) throw new Error("Origen = destino");
    const prod = await io.product(pid);
    if (!prod) throw new Error("Producto no existe");
    const levels = await io.levels(pid, from, fs);
    const disp = levels.reduce((a, r)=>a + Number(r.quantity || 0), 0);
    if (disp + 1e-9 < q) throw new Error(`Stock insuficiente en origen ${fs || "(sin sububicación)"}: ${disp}`);
    const cards = await io.serialCards(pid, from, fs);
    const choice = resolveChoice({
      track: !!prod.track_serials,
      rows: levels,
      cards,
      qty: q,
      explicit: explicitSerials(x)
    });
    if (choice.mode === "serial") {
      for (const c of choice.serials){
        const k = pid + "|" + c.serial_no.toUpperCase();
        if (taken.has(k)) throw new Error("Serie repetida en la transferencia: " + c.serial_no + ". No se movió stock.");
        taken.add(k);
        if (!io.dry) await io.lockSerial(c.id);
      }
    }
    planned.push({
      product_id: pid,
      qty: q,
      from_sub: fs,
      to_sub: ts,
      mode: choice.mode,
      serials: choice.serials || []
    });
  }
  const transit = !!b.en_transito;
  return {
    from,
    to,
    toName: toLoc.name,
    fromName: fromLoc.name,
    transit,
    lines: planned,
    preview: {
      dry_run: true,
      writes: false,
      number: null,
      from_location_id: from,
      to_location_id: to,
      en_transito: transit,
      lineas: planned.map((l)=>previewLine(l, toLoc.name, transit))
    }
  };
}
async function checkSums(io, before, delta) {
  for (const pid of Object.keys(before)){
    const got = await io.productSum(pid);
    if (!near(got, before[pid] + (delta[pid] || 0))) throw new Error("Invariante de stock roto");
  }
}
async function crear(io, b, actor, LOC) {
  const plan = await planCrear(io, b, LOC);
  if (io.dry) return {
    dry_run: true,
    writes: false,
    preview: plan.preview
  };
  const sums = {};
  const delta = {};
  for (const l of plan.lines){
    if (sums[l.product_id] == null) sums[l.product_id] = await io.productSum(l.product_id);
    delta[l.product_id] = (delta[l.product_id] || 0) + (plan.transit ? -l.qty : 0);
  }
  const num = await io.nextNumber();
  const doc = await io.insertDoc({
    tipo: "transfer",
    number: num,
    location_id: plan.from,
    to_location_id: plan.to,
    remarks: b.remarks || null,
    created_by: actor,
    estado: plan.transit ? "en_transito" : "completado",
    sent_at: true,
    completed_at: plan.transit ? null : true,
    cliente: String(b.cliente || "").trim() || null,
    ruc: String(b.ruc || "").trim() || null,
    tipo_documento: b.cliente ? String(b.tipo_documento || "").trim() || "ACTA DE ENTREGA Y RECEPCIÓN" : null
  });
  let n = 0;
  const touched = [];
  for (const l of plan.lines){
    const metas = l.serials.map(metaOf);
    await io.insertLine({
      doc_id: doc.id,
      line_num: ++n,
      product_id: l.product_id,
      quantity: l.qty,
      from_sub: l.from_sub,
      to_sub: l.to_sub,
      extras: metas
    });
    if (l.mode === "plain") {
      await applyQty(io, {
        product_id: l.product_id,
        location_id: plan.from,
        sub: l.from_sub,
        serial: "",
        delta: -l.qty,
        doc_id: doc.id,
        number: num,
        actor,
        kind: "transfer"
      });
      if (!plan.transit) await applyQty(io, {
        product_id: l.product_id,
        location_id: plan.to,
        sub: l.to_sub,
        serial: "",
        delta: l.qty,
        doc_id: doc.id,
        number: num,
        actor,
        kind: "transfer"
      });
    } else {
      for (const c of l.serials){
        await applyQty(io, {
          product_id: l.product_id,
          location_id: plan.from,
          sub: l.from_sub,
          serial: c.serial_no,
          delta: -1,
          doc_id: doc.id,
          number: num,
          actor,
          kind: "transfer"
        });
        if (!plan.transit) await applyQty(io, {
          product_id: l.product_id,
          location_id: plan.to,
          sub: l.to_sub,
          serial: c.serial_no,
          delta: 1,
          doc_id: doc.id,
          number: num,
          actor,
          kind: "transfer"
        });
        const status = plan.transit ? "en_transferencia" : destinationStatus(plan.toName, c.status);
        const loc = plan.transit ? plan.to : plan.to;
        const sub = l.to_sub;
        await placeCard(io, {
          id: c.id,
          customer_id: c.customer_id || null,
          status,
          location_id: loc,
          sublocation: sub,
          doc_id: doc.id,
          doc_number: num
        });
        touched.push({
          serial_no: c.serial_no,
          from_status: c.status,
          to_status: status
        });
      }
    }
  }
  await checkSums(io, sums, delta);
  if (touched.length) await io.insertAudit({
    actor,
    accion: "transfer_serial",
    tabla: "serials",
    ref_id: doc.id,
    detalle: {
      number: num,
      serials: touched,
      en_transito: plan.transit
    }
  });
  return {
    id: doc.id,
    number: num
  };
}
async function loadPaso(io, id) {
  if (!U(id)) throw new Error("Transferencia no existe");
  const d = await io.lockDoc(id);
  if (!d || d.tipo !== "transfer") throw new Error("Transferencia no existe");
  const lines = await io.lines(d.id);
  const toLoc = await io.location(d.to_location_id);
  const fromLoc = await io.location(d.location_id);
  const ids = [];
  for (const l of lines)for (const m of serialMetas(l))ids.push(m.serial_id);
  ids.sort();
  for (const sid of ids){
    if (!io.dry) await io.lockSerial(sid);
    await owned(io, sid, d.id);
  }
  return {
    d,
    lines,
    toName: toLoc && toLoc.name || "",
    fromName: fromLoc && fromLoc.name || ""
  };
}
function linePreviewFromDoc(lines, toName, phase) {
  return lines.map((l)=>{
    const metas = serialMetas(l);
    if (!metas.length) return {
      product_id: l.product_id,
      quantity: Number(l.quantity),
      from_sub: l.from_sub || "",
      to_sub: l.to_sub || "",
      mode: "plain",
      serials: []
    };
    return {
      product_id: l.product_id,
      quantity: Number(l.quantity),
      from_sub: l.from_sub || "",
      to_sub: l.to_sub || "",
      mode: "serial",
      serials: metas.map((m)=>({
          serial_no: m.serial,
          status_before: m.status_before,
          status_after: phase === "transit" ? "en_transferencia" : phase === "restore" ? m.status_before : destinationStatus(toName, m.status_before)
        }))
    };
  });
}
async function paso(io, b, actor) {
  const id = U(b.enviar || b.id);
  const ctx = await loadPaso(io, id);
  const d = ctx.d;
  const pasoN = b.enviar ? "enviar" : String(b.deshacer);
  if (pasoN === "recepcion") {
    if (d.estado !== "completado" || !d.sent_at) throw new Error("Solo se deshace la recepción de una transferencia en dos pasos ya recibida");
  } else if (pasoN === "envio") {
    if (d.estado !== "en_transito") throw new Error("Solo se deshace el envío de una transferencia en tránsito");
  } else if (pasoN === "enviar") {
    if (d.estado !== "borrador") throw new Error("Solo se envía una transferencia abierta");
  } else throw new Error("Paso inválido");
  if (io.dry) return {
    dry_run: true,
    writes: false,
    preview: {
      dry_run: true,
      writes: false,
      id: d.id,
      number: d.number,
      paso: pasoN,
      lineas: linePreviewFromDoc(ctx.lines, ctx.toName, pasoN === "enviar" ? "transit" : pasoN === "envio" ? "restore" : "transit")
    }
  };
  const sums = {};
  const delta = {};
  for (const l of ctx.lines){
    if (sums[l.product_id] == null) sums[l.product_id] = await io.productSum(l.product_id);
    const q = Number(l.quantity);
    delta[l.product_id] = (delta[l.product_id] || 0) + (pasoN === "envio" || pasoN === "enviar" ? pasoN === "enviar" ? -q : q : -q);
  }
  const touched = [];
  if (pasoN === "recepcion") {
    for (const l of ctx.lines){
      const metas = serialMetas(l);
      const s0 = (await io.levels(l.product_id, d.to_location_id, l.to_sub || "")).reduce((a, r)=>a + Number(r.quantity || 0), 0);
      if (s0 + 1e-9 < Number(l.quantity)) throw new Error(`No hay stock suficiente en destino ${l.to_sub || "(sin sub.)"} para deshacer: ${s0}`);
      if (!metas.length) await applyQty(io, {
        product_id: l.product_id,
        location_id: d.to_location_id,
        sub: l.to_sub || "",
        serial: "",
        delta: -Number(l.quantity),
        doc_id: d.id,
        number: d.number,
        actor,
        kind: "transfer"
      });
      else for (const m of metas){
        await applyQty(io, {
          product_id: l.product_id,
          location_id: d.to_location_id,
          sub: l.to_sub || "",
          serial: m.serial,
          delta: -1,
          doc_id: d.id,
          number: d.number,
          actor,
          kind: "transfer"
        });
        const cur = await io.serialById(m.serial_id);
        const arrived = destinationStatus(ctx.toName, m.status_before);
        if (!cur || cur.status !== arrived && cur.status !== "en_transferencia") throw new Error("La ficha de la serie no está en el destino esperado. No se dejó stock a medias.");
        await placeCard(io, {
          id: m.serial_id,
          customer_id: m.customer_id || null,
          status: "en_transferencia",
          location_id: d.to_location_id,
          sublocation: l.to_sub || "",
          doc_id: d.id,
          doc_number: d.number
        });
        touched.push({
          serial_no: m.serial,
          from_status: cur.status,
          to_status: "en_transferencia"
        });
      }
    }
    const ok = await io.updateDoc(d.id, {
      estado: "en_transito",
      completed_at: null,
      received_by: null,
      expect: "completado"
    });
    if (!ok) throw new Error("Solo se deshace la recepción de una transferencia en dos pasos ya recibida");
  } else if (pasoN === "envio") {
    for (const l of ctx.lines){
      const metas = serialMetas(l);
      if (!metas.length) await applyQty(io, {
        product_id: l.product_id,
        location_id: d.location_id,
        sub: l.from_sub || "",
        serial: "",
        delta: Number(l.quantity),
        doc_id: d.id,
        number: d.number,
        actor,
        kind: "transfer"
      });
      else for (const m of metas){
        const cur = await io.serialById(m.serial_id);
        if (!cur || cur.status !== "en_transferencia") throw new Error("La serie no está en transferencia. No se dejó stock a medias.");
        await applyQty(io, {
          product_id: l.product_id,
          location_id: d.location_id,
          sub: l.from_sub || "",
          serial: m.serial,
          delta: 1,
          doc_id: d.id,
          number: d.number,
          actor,
          kind: "transfer"
        });
        await placeCard(io, {
          id: m.serial_id,
          customer_id: m.customer_id || null,
          status: m.status_before,
          location_id: m.loc_before,
          sublocation: m.sub_before || "",
          doc_id: d.id,
          doc_number: d.number
        });
        touched.push({
          serial_no: m.serial,
          from_status: "en_transferencia",
          to_status: m.status_before
        });
      }
    }
    const ok = await io.updateDoc(d.id, {
      estado: "borrador",
      sent_at: null,
      expect: "en_transito"
    });
    if (!ok) throw new Error("Solo se deshace el envío de una transferencia en tránsito");
  } else {
    for (const l of ctx.lines){
      const metas = serialMetas(l);
      const s0 = (await io.levels(l.product_id, d.location_id, l.from_sub || "")).reduce((a, r)=>a + Number(r.quantity || 0), 0);
      if (s0 + 1e-9 < Number(l.quantity)) throw new Error(`Stock insuficiente en origen ${l.from_sub || "(sin sub.)"}: ${s0}`);
      if (!metas.length) await applyQty(io, {
        product_id: l.product_id,
        location_id: d.location_id,
        sub: l.from_sub || "",
        serial: "",
        delta: -Number(l.quantity),
        doc_id: d.id,
        number: d.number,
        actor,
        kind: "transfer"
      });
      else for (const m of metas){
        const cur = await io.serialById(m.serial_id);
        if (!cur || cur.status !== m.status_before || cur.location_id !== m.loc_before || SUB(cur.sublocation) !== SUB(m.sub_before)) throw new Error("La serie ya no está en el origen de la transferencia. No se movió stock.");
        await applyQty(io, {
          product_id: l.product_id,
          location_id: d.location_id,
          sub: l.from_sub || "",
          serial: m.serial,
          delta: -1,
          doc_id: d.id,
          number: d.number,
          actor,
          kind: "transfer"
        });
        await placeCard(io, {
          id: m.serial_id,
          customer_id: m.customer_id || null,
          status: "en_transferencia",
          location_id: d.to_location_id,
          sublocation: l.to_sub || "",
          doc_id: d.id,
          doc_number: d.number
        });
        touched.push({
          serial_no: m.serial,
          from_status: m.status_before,
          to_status: "en_transferencia"
        });
      }
    }
    const ok = await io.updateDoc(d.id, {
      estado: "en_transito",
      sent_at: true,
      expect: "borrador"
    });
    if (!ok) throw new Error("Solo se envía una transferencia abierta");
  }
  await checkSums(io, sums, delta);
  await io.insertAudit({
    actor,
    accion: "transfer_" + pasoN,
    tabla: "inv_docs",
    ref_id: d.id,
    detalle: {
      number: d.number
    }
  });
  if (touched.length) await io.insertAudit({
    actor,
    accion: "transfer_serial",
    tabla: "serials",
    ref_id: d.id,
    detalle: {
      number: d.number,
      paso: pasoN,
      serials: touched
    }
  });
  return {
    id: d.id,
    number: d.number
  };
}
async function recibir(io, b, actor) {
  const id = U(b.recibir);
  const ctx = await loadPaso(io, id);
  const d = ctx.d;
  if (d.estado !== "en_transito") throw new Error("La transferencia no está en tránsito (" + d.estado + ")");
  const ov = {};
  for (const x of b.lineas || [])if (x && U(x.id) && x.to_sub != null) ov[U(x.id)] = SUB(x.to_sub);
  if (io.dry) return {
    dry_run: true,
    writes: false,
    preview: {
      dry_run: true,
      writes: false,
      id: d.id,
      number: d.number,
      paso: "recibir",
      lineas: ctx.lines.map((l)=>{
        const ts = ov[l.id] != null ? ov[l.id] : l.to_sub || "";
        const metas = serialMetas(l);
        return {
          product_id: l.product_id,
          quantity: Number(l.quantity),
          from_sub: l.from_sub || "",
          to_sub: ts,
          mode: metas.length ? "serial" : "plain",
          serials: metas.map((m)=>({
              serial_no: m.serial,
              status_before: m.status_before,
              status_after: destinationStatus(ctx.toName, m.status_before)
            }))
        };
      })
    }
  };
  const sums = {};
  const delta = {};
  for (const l of ctx.lines){
    if (sums[l.product_id] == null) sums[l.product_id] = await io.productSum(l.product_id);
    delta[l.product_id] = (delta[l.product_id] || 0) + Number(l.quantity);
  }
  const ok = await io.updateDoc(d.id, {
    estado: "completado",
    completed_at: true,
    received_by: actor,
    expect: "en_transito"
  });
  if (!ok) throw new Error("Ya fue recibida");
  const touched = [];
  for (const l of ctx.lines){
    const ts = ov[l.id] != null ? ov[l.id] : l.to_sub || "";
    if (ts !== (l.to_sub || "")) await io.updateLineSub(l.id, ts);
    const metas = serialMetas(l);
    if (!metas.length) await applyQty(io, {
      product_id: l.product_id,
      location_id: d.to_location_id,
      sub: ts,
      serial: "",
      delta: Number(l.quantity),
      doc_id: d.id,
      number: d.number,
      actor,
      kind: "transfer"
    });
    else for (const m of metas){
      const cur = await io.serialById(m.serial_id);
      if (!cur || cur.status !== "en_transferencia") throw new Error("La serie no está en transferencia. No se dejó stock a medias.");
      await applyQty(io, {
        product_id: l.product_id,
        location_id: d.to_location_id,
        sub: ts,
        serial: m.serial,
        delta: 1,
        doc_id: d.id,
        number: d.number,
        actor,
        kind: "transfer"
      });
      const status = destinationStatus(ctx.toName, m.status_before);
      await placeCard(io, {
        id: m.serial_id,
        customer_id: m.customer_id || null,
        status,
        location_id: d.to_location_id,
        sublocation: ts,
        doc_id: d.id,
        doc_number: d.number
      });
      touched.push({
        serial_no: m.serial,
        from_status: "en_transferencia",
        to_status: status
      });
    }
  }
  await checkSums(io, sums, delta);
  if (touched.length) await io.insertAudit({
    actor,
    accion: "transfer_serial",
    tabla: "serials",
    ref_id: d.id,
    detalle: {
      number: d.number,
      paso: "recibir",
      serials: touched
    }
  });
  return {
    id: d.id,
    number: d.number
  };
}
export async function cancelInside(io, doc, actor) {
  assertWrite(io);
  const d = await io.lockAnyDoc(doc.id);
  if (!d) throw new Error("Documento no existe");
  if (d.estado === "cancelado") throw new Error("Ya está cancelado");
  const solo = d.sync_status === "solo_minecore";
  const lines = await io.lines(d.id);
  if (!io.dry) {
    const ids = [];
    for (const l of lines)for (const m of serialMetas(l))ids.push(m.serial_id);
    ids.sort();
    for (const sid of ids){
      await io.lockSerial(sid);
      await owned(io, sid, d.id);
    }
  }
  const ok = await io.markCancelled(d.id);
  if (!ok) throw new Error("Ya está cancelado");
  const mv = await io.annulMoves(d.id, solo ? [
    "aplicado"
  ] : [
    "pendiente",
    "enviado"
  ]);
  for (const r of mv){
    const serial = String(r.nota || "").startsWith("ser:") ? String(r.nota).slice(4) : "";
    const hit = await io.adjustLevel({
      product_id: r.product_id,
      location_id: r.location_id,
      sub: r.sublocation || "",
      serial,
      delta: -Number(r.delta)
    });
    if (serial && !hit) throw new Error("No se pudo revertir el saldo de la serie. No se canceló.");
  }
  const touched = [];
  for (const l of lines)for (const m of serialMetas(l)){
    const cur = await io.serialById(m.serial_id);
    if (!cur || cur.serial_no !== m.serial) throw new Error("Ficha de serie no encontrada. No se canceló.");
    if ((cur.customer_id || null) !== (m.customer_id || null)) throw new Error("La ficha de la serie cambió (cliente). No se canceló.");
    const home = cur.status === m.status_before && cur.location_id === m.loc_before && (cur.sublocation || "") === (m.sub_before || "");
    const transit = cur.status === "en_transferencia";
    const atDest = cur.location_id === d.to_location_id;
    if (!home && !transit && !atDest) throw new Error("La ficha de la serie no corresponde a esta transferencia. No se canceló.");
    if (!home) {
      await placeCard(io, {
        id: m.serial_id,
        customer_id: m.customer_id || null,
        status: m.status_before,
        location_id: m.loc_before,
        sublocation: m.sub_before || "",
        doc_id: d.id,
        doc_number: d.number
      });
      touched.push({
        serial_no: m.serial,
        to_status: m.status_before
      });
    }
  }
  if (touched.length) await io.insertAudit({
    actor,
    accion: "transfer_serial_cancel",
    tabla: "serials",
    ref_id: d.id,
    detalle: {
      number: d.number,
      serials: touched
    }
  });
}
async function editar(io, b, actor, LOC) {
  if (!io.puedeEditarTransfer || !await io.puedeEditarTransfer(actor)) throw new Error("«Editar transferencia abierta» está apagado para tu usuario. El interruptor está en Usuarios.");
  const id = U(b.editar);
  if (!id) throw new Error("Transferencia no existe");
  const d = await io.lockDoc(id);
  if (!d || d.tipo !== "transfer") throw new Error("Transferencia no existe");
  if (d.estado !== "borrador") throw new Error("Solo se edita una transferencia abierta (aún no enviada)");
  const plan = await planCrear(io, b, LOC);
  const prev = (await io.lines(d.id)).map((l)=>({
      product_id: l.product_id,
      quantity: Number(l.quantity),
      from_sub: l.from_sub || "",
      to_sub: l.to_sub || ""
    }));
  if (io.dry) return {
    dry_run: true,
    writes: false,
    preview: {
      dry_run: true,
      writes: false,
      id: d.id,
      number: d.number,
      paso: "editar",
      lineas: plan.preview.lineas
    }
  };
  await io.updateDocFields(d.id, {
    location_id: plan.from,
    to_location_id: plan.to,
    remarks: b.remarks || null,
    cliente: String(b.cliente || "").trim() || null,
    ruc: String(b.ruc || "").trim() || null,
    tipo_documento: String(b.cliente || "").trim() ? String(b.tipo_documento || "").trim() || "ACTA DE ENTREGA Y RECEPCIÓN" : null
  });
  const next = plan.lines.map((l, i)=>({
      doc_id: d.id,
      line_num: i + 1,
      product_id: l.product_id,
      quantity: l.qty,
      from_sub: l.from_sub,
      to_sub: l.to_sub,
      extras: (l.serials || []).map(metaOf)
    }));
  await io.replaceLines(d.id, next);
  await io.insertAudit({
    actor,
    accion: "transfer_editar",
    tabla: "inv_docs",
    ref_id: d.id,
    detalle: {
      number: d.number,
      antes: prev,
      despues: next.map((l)=>({
          product_id: l.product_id,
          quantity: l.quantity,
          from_sub: l.from_sub,
          to_sub: l.to_sub
        }))
    }
  });
  return {
    id: d.id,
    number: d.number
  };
}
async function dispatch(io, b, actor, LOC) {
  if (b && (b.deshacer || b.enviar)) return paso(io, b, actor);
  if (b && b.recibir) return recibir(io, b, actor);
  if (b && b.editar) return editar(io, b, actor, LOC);
  return crear(io, b, actor, LOC);
}
function LOC_OK(x) {
  return U(x) || null;
}
export async function runOnIo(io, b, actor, LOC) {
  if (isDryRun(b)) {
    const dry = io.dryView();
    const r = await dispatch(dry, b, actor, LOC);
    if ((dry.writes || 0) !== 0) throw new Error("dry_run escribió");
    return r;
  }
  return io.transaction((tx)=>dispatch(tx, b, actor, LOC));
}
export async function runStkTransfer(sql, b, actor, LOC) {
  if (isDryRun(b)) {
    const io = sqlIo(sql, {
      dry: true
    });
    const r = await dispatch(io, b, actor, LOC);
    if ((io.writes || 0) !== 0) throw new Error("dry_run escribió");
    return r;
  }
  return sql.begin(async (t)=>dispatch(sqlIo(t, {
      dry: false
    }), b, actor, LOC));
}
export function sqlIo(sql, opt = {}) {
  const dry = !!opt.dry;
  const io = {
    dry,
    writes: 0,
    stamped: new Set(),
    sql
  };
  io.location = async (id)=>{
    if (!id) return null;
    const [r] = await sql`select id, name from app.locations where id=${id}`;
    return r || null;
  };
  io.product = async (id)=>{
    const [r] = await sql`select id, coalesce(track_serials,false) track_serials from app.products where id=${id}`;
    return r || null;
  };
  io.levels = async (product, loc, sub)=>await sql`select serial, quantity::float quantity from app.stock_levels where product_id=${product} and location_id=${loc} and sublocation=${sub}`;
  io.serialCards = async (product, loc, sub)=>await sql`select s.id, s.serial_no, s.status, s.location_id, s.sublocation, s.customer_id, s.sales_order_id,
      coalesce((select l.quantity from app.stock_levels l where l.product_id=s.product_id and l.location_id=${loc} and l.sublocation=${sub} and l.serial=s.serial_no),0)::float quantity
      from app.serials s where s.product_id=${product} and s.location_id=${loc} and upper(trim(coalesce(s.sublocation,'')))=${sub}`;
  io.serialById = async (id)=>{
    const [r] = await sql`select id, serial_no, status, location_id, sublocation, customer_id, sales_order_id, product_id from app.serials where id=${id}`;
    return r || null;
  };
  io.productSum = async (product)=>{
    const [r] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${product}`;
    return Number(r.q);
  };
  io.lines = async (docId)=>await sql`select * from app.inv_doc_lines where doc_id=${docId} order by line_num`;
  io.lastEvent = async (serialId)=>{
    const [r] = await sql`select id, doc_id from app.serial_events where serial_id=${serialId} order by id desc limit 1`;
    return r || null;
  };
  io.lockBin = async (product, loc, sub)=>{
    if (dry) return;
    await sql`select serial from app.stock_levels where product_id=${product} and location_id=${loc} and sublocation=${sub} order by serial for update`;
    await sql`select id from app.serials where product_id=${product} and location_id=${loc} and upper(trim(coalesce(sublocation,'')))=${sub} order by id for update`;
  };
  io.lockSerial = async (id)=>{
    if (dry) return;
    await sql`select id from app.serials where id=${id} for update`;
  };
  io.lockDoc = async (id)=>{
    const [r] = dry ? await sql`select * from app.inv_docs where id=${id} and tipo='transfer'` : await sql`select * from app.inv_docs where id=${id} and tipo='transfer' for update`;
    return r || null;
  };
  io.lockAnyDoc = async (id)=>{
    const [r] = dry ? await sql`select * from app.inv_docs where id=${id}` : await sql`select * from app.inv_docs where id=${id} for update`;
    return r || null;
  };
  io.nextNumber = async ()=>{
    assertWrite(io);
    await sql`select pg_advisory_xact_lock(hashtext(${"MCOR-ST-"}))`;
    const [x] = await sql`select app.doc_next(${"ST"}) n`;
    return x.n;
  };
  io.insertDoc = async (f)=>{
    assertWrite(io);
    const completed = f.completed_at ? new Date() : null;
    const [d] = await sql`insert into app.inv_docs(tipo,number,location_id,to_location_id,remarks,created_by,estado,sent_at,completed_at,cliente,ruc,tipo_documento)
      values ('transfer',${f.number},${f.location_id},${f.to_location_id},${f.remarks},${f.created_by},${f.estado},now(),${completed},${f.cliente},${f.ruc},${f.tipo_documento}) returning id`;
    return {
      id: d.id,
      number: f.number
    };
  };
  io.insertLine = async (f)=>{
    assertWrite(io);
    await sql`insert into app.inv_doc_lines(doc_id,line_num,product_id,quantity,from_sub,to_sub,extras)
      values (${f.doc_id},${f.line_num},${f.product_id},${f.quantity},${f.from_sub},${f.to_sub},${sql.json(f.extras || [])})`;
  };
  io.updateLineSub = async (id, sub)=>{
    assertWrite(io);
    await sql`update app.inv_doc_lines set to_sub=${sub} where id=${id}`;
  };
  io.updateDoc = async (id, f)=>{
    assertWrite(io);
    if (f.expect === "borrador") {
      const [k] = await sql`update app.inv_docs set estado='en_transito', sent_at=now() where id=${id} and estado='borrador' returning id`;
      return !!k;
    }
    if (f.expect === "en_transito" && f.estado === "completado") {
      const [k] = await sql`update app.inv_docs set estado='completado', completed_at=now(), received_by=${f.received_by} where id=${id} and estado='en_transito' returning id`;
      return !!k;
    }
    if (f.expect === "en_transito" && f.estado === "borrador") {
      const [k] = await sql`update app.inv_docs set estado='borrador', sent_at=null where id=${id} and estado='en_transito' returning id`;
      return !!k;
    }
    if (f.expect === "completado") {
      const [k] = await sql`update app.inv_docs set estado='en_transito', completed_at=null, received_by=null where id=${id} and estado='completado' returning id`;
      return !!k;
    }
    throw new Error("Paso inválido");
  };
  io.markCancelled = async (id)=>{
    assertWrite(io);
    const [k] = await sql`update app.inv_docs set estado='cancelado', cancelled_at=now() where id=${id} and estado<>'cancelado' returning id`;
    return !!k;
  };
  io.annulMoves = async (docId, statuses)=>{
    assertWrite(io);
    return await sql`update app.stock_local_moves set status='anulado' where doc_id=${docId} and status = any(${statuses}) returning product_id, location_id, sublocation, delta, nota`;
  };
  io.moveLevel = async (spec)=>{
    assertWrite(io);
    const serial = spec.serial || "";
    const u = await sql`update app.stock_levels set quantity=quantity+${spec.delta}, updated_at=now() where product_id=${spec.product_id} and location_id=${spec.location_id} and sublocation=${spec.sub} and serial=${serial} returning 1`;
    if (!u.length) {
      if (Number(spec.delta) < 0) throw new Error("No se pudo descontar el saldo");
      await sql`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${spec.product_id},${spec.location_id},${spec.sub},${serial},${spec.delta})`;
    }
    const row = {
      actor: spec.actor,
      product_id: spec.product_id,
      location_id: spec.location_id,
      sublocation: spec.sub,
      delta: spec.delta,
      kind: spec.kind || "transfer",
      doc_id: spec.doc_id,
      status: "pendiente"
    };
    if (serial) row.nota = "ser:" + serial;
    await sql`insert into app.stock_local_moves ${sql(row)}`;
  };
  io.adjustLevel = async (spec)=>{
    assertWrite(io);
    const serial = spec.serial || "";
    const u = await sql`update app.stock_levels set quantity=quantity+${spec.delta}, updated_at=now() where product_id=${spec.product_id} and location_id=${spec.location_id} and sublocation=${spec.sub} and serial=${serial} returning 1`;
    return u.length;
  };
  io.stampLedger = async (spec)=>{
    assertWrite(io);
    if (!spec.serial) return;
    const docType = Number(spec.delta) < 0 ? "transfer_out" : "transfer_in";
    const rows = await sql`select id from app.stock_moves where doc_id=${spec.doc_id} and product_id=${spec.product_id}
      and coalesce(sublocation,'')=${spec.sub} and qty=${spec.delta} and serial_numbers is null order by id desc limit 5`;
    const hit = rows.find((r)=>!io.stamped.has(r.id));
    if (hit) {
      io.stamped.add(hit.id);
      await sql`update app.stock_moves set serial_numbers=array[${spec.serial}]::text[] where id=${hit.id} and serial_numbers is null`;
      return;
    }
    const src = spec.doc_id + ":" + docType + ":" + spec.sub + ":" + spec.serial + ":" + crypto.randomUUID();
    await sql`insert into app.stock_moves(at,product_id,location_id,sublocation,serial_numbers,qty,doc_type,doc_id,doc_number,source,source_line_id,created_by,qty_before,qty_after)
      values (now(),${spec.product_id},${spec.location_id},${spec.sub},array[${spec.serial}]::text[],${spec.delta},${docType},${spec.doc_id},${spec.number},'minecore',${src},${spec.actor},${spec.qtyBefore},${spec.qtyAfter})`;
  };
  io.updateSerial = async (spec)=>{
    assertWrite(io);
    const [r] = await sql`update app.serials set status=${spec.status}, location_id=${spec.location_id}, sublocation=${spec.sublocation}
      where id=${spec.id} and status=${spec.expect.status} and location_id=${spec.expect.location_id} and coalesce(sublocation,'')=${spec.expect.sublocation || ""}
      returning id, customer_id, sales_order_id`;
    return r || null;
  };
  io.insertEvent = async (f)=>{
    assertWrite(io);
    await sql`insert into app.serial_events(serial_id,event,doc_type,doc_id,doc_number,from_location_id,to_location_id,sublocation,at,source)
      values (${f.serial_id},${f.event},${f.doc_type},${f.doc_id},${f.doc_number},${f.from_location_id},${f.to_location_id},${f.sublocation},now(),'portal')`;
  };
  io.updateDocFields = async (id, f)=>{
    assertWrite(io);
    const [k] = await sql`update app.inv_docs set location_id=${f.location_id}, to_location_id=${f.to_location_id}, remarks=${f.remarks}, cliente=${f.cliente}, ruc=${f.ruc}, tipo_documento=${f.tipo_documento}
      where id=${id} and tipo='transfer' and estado='borrador' returning id`;
    if (!k) throw new Error("Solo se edita una transferencia abierta (aún no enviada)");
  };
  io.replaceLines = async (id, lines)=>{
    assertWrite(io);
    const [ok] = await sql`select 1 from app.inv_docs where id=${id} and tipo='transfer' and estado='borrador'`;
    if (!ok) throw new Error("Solo se edita una transferencia abierta (aún no enviada)");
    await sql`delete from app.inv_doc_lines where doc_id=${id}`;
    for (const l of lines)await sql`insert into app.inv_doc_lines(doc_id,line_num,product_id,quantity,from_sub,to_sub,extras)
      values (${l.doc_id},${l.line_num},${l.product_id},${l.quantity},${l.from_sub},${l.to_sub},${sql.json(l.extras || [])})`;
  };
  io.puedeEditarTransfer = async (actor)=>{
    const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
    if (!u || u.activo === false || u.rol === "cliente" || u.rol === "proveedor") return false;
    const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
    return m.includes("~stk.e.editar=1");
  };
  io.insertAudit = async (f)=>{
    assertWrite(io);
    await sql`insert into app.audit_log(actor,accion,tabla,ref_id,detalle) values (${f.actor},${f.accion},${f.tabla},${f.ref_id},${sql.json(f.detalle || {})})`;
  };
  return io;
}
function numId(state, _prefix) {
  state.n = (state.n || 0) + 1;
  return "00000000-0000-4000-8000-" + String(state.n).padStart(12, "0");
}
export function createMemoryIo(state) {
  const locks = new Map();
  async function acquire(key) {
    while(locks.has(key))await locks.get(key);
    let release;
    const p = new Promise((r)=>release = r);
    locks.set(key, p);
    return ()=>{
      if (locks.get(key) === p) locks.delete(key);
      release();
    };
  }
  function make(opt) {
    const dry = !!opt.dry;
    const undo = opt.undo;
    const held = opt.held;
    const io = {
      dry,
      writes: 0,
      stamped: opt.stamped || new Set()
    };
    const inTx = !!opt.inTx;
    function push(fn) {
      if (undo) undo.push(fn);
    }
    function needTx() {
      assertWrite(io);
      if (!inTx) throw new Error("escritura fuera de transacción");
    }
    io.dryView = ()=>make({
        dry: true,
        stamped: new Set()
      });
    io.transaction = async (fn)=>{
      if (dry) throw new Error("dry_run abrió transacción");
      const log = [];
      const h = [];
      const tx = make({
        dry: false,
        undo: log,
        held: h,
        inTx: true,
        stamped: new Set()
      });
      try {
        return await fn(tx);
      } catch (e) {
        for(let i = log.length - 1; i >= 0; i--)log[i]();
        throw e;
      } finally{
        for (const rel of h)rel();
      }
    };
    io.location = async (id)=>state.locations.find((l)=>l.id === id) || null;
    io.product = async (id)=>state.products.find((p)=>p.id === id) || null;
    io.levels = async (product, loc, sub)=>state.levels.filter((r)=>r.product_id === product && r.location_id === loc && r.sublocation === sub).map((r)=>({
          serial: r.serial,
          quantity: r.quantity
        }));
    io.serialCards = async (product, loc, sub)=>state.serials.filter((s)=>s.product_id === product && s.location_id === loc && SUB(s.sublocation) === sub).map((s)=>{
        const lv = state.levels.find((r)=>r.product_id === product && r.location_id === loc && r.sublocation === sub && r.serial === s.serial_no);
        return {
          ...s,
          quantity: lv ? lv.quantity : 0
        };
      });
    io.serialById = async (id)=>state.serials.find((s)=>s.id === id) || null;
    io.productSum = async (product)=>state.levels.filter((r)=>r.product_id === product).reduce((a, r)=>a + Number(r.quantity), 0);
    io.lines = async (docId)=>state.lines.filter((l)=>l.doc_id === docId).slice().sort((a, b)=>a.line_num - b.line_num);
    io.lastEvent = async (serialId)=>{
      const ev = state.events.filter((e)=>e.serial_id === serialId);
      return ev.length ? ev[ev.length - 1] : null;
    };
    io.lockBin = async (product, loc, sub)=>{
      if (dry) return;
      const rel = await acquire("bin|" + product + "|" + loc + "|" + sub);
      if (held) held.push(rel);
      if (state.afterLock) {
        const fn = state.afterLock;
        state.afterLock = null;
        await fn();
      }
    };
    io.lockSerial = async (id)=>{
      if (dry) return;
      const rel = await acquire("ser|" + id);
      if (held) held.push(rel);
    };
    io.lockDoc = async (id)=>{
      if (!dry) {
        const rel = await acquire("doc|" + id);
        if (held) held.push(rel);
      }
      return state.docs.find((d)=>d.id === id && d.tipo === "transfer") || null;
    };
    io.lockAnyDoc = async (id)=>{
      if (!dry) {
        const rel = await acquire("doc|" + id);
        if (held) held.push(rel);
      }
      return state.docs.find((d)=>d.id === id) || null;
    };
    io.nextNumber = async ()=>{
      needTx();
      const prevA = state.advisory, prevS = state.seq;
      push(()=>{
        state.advisory = prevA;
        state.seq = prevS;
      });
      state.advisory++;
      state.seq++;
      return "MCOR-ST-" + String(state.seq).padStart(6, "0");
    };
    io.insertDoc = async (f)=>{
      needTx();
      const id = numId(state, "doc");
      const row = {
        id,
        tipo: "transfer",
        number: f.number,
        location_id: f.location_id,
        to_location_id: f.to_location_id,
        remarks: f.remarks,
        created_by: f.created_by,
        estado: f.estado,
        sent_at: f.sent_at ? new Date().toISOString() : null,
        completed_at: f.completed_at ? new Date().toISOString() : null,
        cliente: f.cliente,
        ruc: f.ruc,
        tipo_documento: f.tipo_documento,
        sync_status: "local",
        received_by: null
      };
      state.docs.push(row);
      push(()=>state.docs.pop());
      return {
        id,
        number: f.number
      };
    };
    io.insertLine = async (f)=>{
      needTx();
      const row = {
        id: numId(state, "ln"),
        doc_id: f.doc_id,
        line_num: f.line_num,
        product_id: f.product_id,
        quantity: f.quantity,
        from_sub: f.from_sub,
        to_sub: f.to_sub,
        extras: f.extras || []
      };
      state.lines.push(row);
      push(()=>state.lines.pop());
    };
    io.updateLineSub = async (id, sub)=>{
      needTx();
      const l = state.lines.find((x)=>x.id === id);
      const prev = l.to_sub;
      l.to_sub = sub;
      push(()=>l.to_sub = prev);
    };
    io.updateDoc = async (id, f)=>{
      needTx();
      const d = state.docs.find((x)=>x.id === id);
      if (!d || d.estado !== f.expect) return false;
      const prev = {
        estado: d.estado,
        sent_at: d.sent_at,
        completed_at: d.completed_at,
        received_by: d.received_by
      };
      d.estado = f.estado;
      if (f.estado === "en_transito" && f.expect === "borrador") d.sent_at = new Date().toISOString();
      if (f.estado === "borrador") d.sent_at = null;
      if (f.estado === "completado") {
        d.completed_at = new Date().toISOString();
        d.received_by = f.received_by;
      }
      if (f.estado === "en_transito" && f.expect === "completado") {
        d.completed_at = null;
        d.received_by = null;
      }
      push(()=>Object.assign(d, prev));
      return true;
    };
    io.markCancelled = async (id)=>{
      needTx();
      const d = state.docs.find((x)=>x.id === id);
      if (!d || d.estado === "cancelado") return false;
      const prev = d.estado;
      d.estado = "cancelado";
      push(()=>d.estado = prev);
      return true;
    };
    io.annulMoves = async (docId, statuses)=>{
      needTx();
      const rows = state.localMoves.filter((m)=>m.doc_id === docId && statuses.includes(m.status));
      const prev = rows.map((m)=>m.status);
      rows.forEach((m)=>m.status = "anulado");
      push(()=>rows.forEach((m, i)=>m.status = prev[i]));
      return rows.map((m)=>({
          product_id: m.product_id,
          location_id: m.location_id,
          sublocation: m.sublocation,
          delta: m.delta,
          nota: m.nota || null
        }));
    };
    function touchLevel(product, loc, sub, serial, delta) {
      let row = state.levels.find((r)=>r.product_id === product && r.location_id === loc && r.sublocation === sub && r.serial === serial);
      if (!row) {
        if (delta < 0) return false;
        row = {
          product_id: product,
          location_id: loc,
          sublocation: sub,
          serial,
          quantity: 0
        };
        state.levels.push(row);
        push(()=>state.levels.pop());
      }
      const prev = row.quantity;
      row.quantity = Number(row.quantity) + Number(delta);
      push(()=>row.quantity = prev);
      return true;
    }
    io.moveLevel = async (spec)=>{
      needTx();
      state.moveN = (state.moveN || 0) + 1;
      if (state.fault === "move" && state.moveN === state.faultAt) throw new Error("fallo inyectado en movimiento");
      const serial = spec.serial || "";
      if (!touchLevel(spec.product_id, spec.location_id, spec.sub, serial, spec.delta)) throw new Error("No se pudo descontar el saldo");
      const mv = {
        id: numId(state, "mv"),
        actor: spec.actor,
        product_id: spec.product_id,
        location_id: spec.location_id,
        sublocation: spec.sub,
        delta: spec.delta,
        kind: "transfer",
        doc_id: spec.doc_id,
        status: "pendiente",
        nota: serial ? "ser:" + serial : null
      };
      state.localMoves.push(mv);
      push(()=>state.localMoves.pop());
      if (state.triggerLedger) {
        const docType = Number(spec.delta) < 0 ? "transfer_out" : "transfer_in";
        const led = {
          id: numId(state, "led"),
          product_id: spec.product_id,
          location_id: spec.location_id,
          sublocation: spec.sub,
          qty: spec.delta,
          doc_type: docType,
          doc_id: spec.doc_id,
          doc_number: spec.number,
          serial_numbers: null,
          source: "trigger"
        };
        state.ledger.push(led);
        push(()=>state.ledger.pop());
      }
    };
    io.adjustLevel = async (spec)=>{
      needTx();
      return touchLevel(spec.product_id, spec.location_id, spec.sub, spec.serial || "", spec.delta);
    };
    io.stampLedger = async (spec)=>{
      needTx();
      if (!spec.serial) return;
      const docType = Number(spec.delta) < 0 ? "transfer_out" : "transfer_in";
      const hit = [
        ...state.ledger
      ].reverse().find((r)=>r.doc_id === spec.doc_id && r.product_id === spec.product_id && (r.sublocation || "") === spec.sub && Number(r.qty) === Number(spec.delta) && r.serial_numbers == null && !io.stamped.has(r.id));
      if (hit) {
        io.stamped.add(hit.id);
        const prev = hit.serial_numbers;
        hit.serial_numbers = [
          spec.serial
        ];
        push(()=>hit.serial_numbers = prev);
        return;
      }
      const led = {
        id: numId(state, "led"),
        product_id: spec.product_id,
        location_id: spec.location_id,
        sublocation: spec.sub,
        qty: spec.delta,
        doc_type: docType,
        doc_id: spec.doc_id,
        doc_number: spec.number,
        serial_numbers: [
          spec.serial
        ],
        source: "minecore",
        qty_before: spec.qtyBefore,
        qty_after: spec.qtyAfter,
        created_by: spec.actor
      };
      state.ledger.push(led);
      push(()=>state.ledger.pop());
    };
    io.updateSerial = async (spec)=>{
      needTx();
      state.serialN = (state.serialN || 0) + 1;
      if (state.fault === "serial" && state.serialN === state.faultAt) throw new Error("fallo inyectado en ficha");
      const s = state.serials.find((x)=>x.id === spec.id);
      if (!s || s.status !== spec.expect.status || s.location_id !== spec.expect.location_id || (s.sublocation || "") !== (spec.expect.sublocation || "")) return null;
      const prev = {
        status: s.status,
        location_id: s.location_id,
        sublocation: s.sublocation
      };
      s.status = spec.status;
      s.location_id = spec.location_id;
      s.sublocation = spec.sublocation;
      push(()=>Object.assign(s, prev));
      return {
        id: s.id,
        customer_id: s.customer_id,
        sales_order_id: s.sales_order_id
      };
    };
    io.insertEvent = async (f)=>{
      needTx();
      const row = {
        ...f,
        id: numId(state, "ev")
      };
      state.events.push(row);
      push(()=>state.events.pop());
    };
    io.updateDocFields = async (id, f)=>{
      needTx();
      const d = state.docs.find((x)=>x.id === id);
      if (!d || d.tipo !== "transfer" || d.estado !== "borrador") throw new Error("Solo se edita una transferencia abierta (aún no enviada)");
      const prev = {
        location_id: d.location_id,
        to_location_id: d.to_location_id,
        remarks: d.remarks,
        cliente: d.cliente,
        ruc: d.ruc,
        tipo_documento: d.tipo_documento
      };
      Object.assign(d, {
        location_id: f.location_id,
        to_location_id: f.to_location_id,
        remarks: f.remarks,
        cliente: f.cliente,
        ruc: f.ruc,
        tipo_documento: f.tipo_documento
      });
      push(()=>Object.assign(d, prev));
    };
    io.replaceLines = async (id, lines)=>{
      needTx();
      const d = state.docs.find((x)=>x.id === id);
      if (!d || d.tipo !== "transfer" || d.estado !== "borrador") throw new Error("Solo se edita una transferencia abierta (aún no enviada)");
      const prev = state.lines.filter((l)=>l.doc_id === id);
      state.lines = state.lines.filter((l)=>l.doc_id !== id);
      const added = lines.map((l)=>({
          id: numId(state, "ln"),
          doc_id: l.doc_id,
          line_num: l.line_num,
          product_id: l.product_id,
          quantity: l.quantity,
          from_sub: l.from_sub,
          to_sub: l.to_sub,
          extras: l.extras || []
        }));
      state.lines.push(...added);
      push(()=>{
        state.lines = state.lines.filter((l)=>!added.includes(l)).concat(prev);
      });
    };
    io.puedeEditarTransfer = async ()=>state.puedeEditar !== false;
    io.insertAudit = async (f)=>{
      needTx();
      state.audits.push({
        ...f,
        id: numId(state, "au")
      });
      push(()=>state.audits.pop());
    };
    return io;
  }
  return make({
    dry: false
  });
}
