// r564 REGLA PERMANENTE (EFCH t1284): al cancelar una OV TODO vuelve a su estado original.
// Cada unidad alistada/despachada (todas las líneas) regresa a la MISMA bodega/sububicación de donde salió:
// so_restock_lines + stock_local_moves kind 'so_restock' (→ stock_moves so_restock por cost_ledger) + stock_levels; luego inFlow restockLines con relectura.
// Idempotente: solo se devuelve lo alistado-enviado menos lo ya devuelto. Los picks NO enviados siguen por revertPicks (anular movimiento pendiente).
const k = (x)=>`${x.product_id}|${x.location_id}|${String(x.sublocation || "").trim()}`;
export async function cancelPlan(t, soId) {
  const sent = await t`select k.product_id, k.location_id, btrim(coalesce(k.sublocation,'')) sublocation, sum(k.quantity)::float q, max(p.sku) sku, max(p.name) nombre, max(lo.name) bodega
    from app.so_pick_lines k join app.products p on p.id=k.product_id left join app.locations lo on lo.id=k.location_id
    where k.sales_order_id=${soId} and k.inflow_id is not null and coalesce(p.item_type,'')<>'service' group by 1,2,3`;
  const done = await t`select product_id, location_id, btrim(coalesce(sublocation,'')) sublocation, sum(quantity)::float q from app.so_restock_lines where sales_order_id=${soId} group by 1,2,3`;
  const pend = await t`select m.product_id, m.location_id, btrim(coalesce(m.sublocation,'')) sublocation, -sum(m.delta)::float q, max(p.sku) sku, max(p.name) nombre, max(lo.name) bodega
    from app.stock_local_moves m join app.products p on p.id=m.product_id left join app.locations lo on lo.id=m.location_id
    where m.sales_order_id=${soId} and m.kind='pick' and m.status='pendiente' group by 1,2,3`;
  const D = new Map(done.map((x)=>[
      k(x),
      x.q
    ]));
  const devolver = [];
  for (const x of sent){
    const q = Math.round((x.q - (D.get(k(x)) || 0)) * 10000) / 10000;
    if (q > 1e-9) devolver.push({
      ...x,
      q,
      via: "restock"
    });
  }
  for (const x of pend)if (x.q > 1e-9) devolver.push({
    ...x,
    via: "revertir_pick"
  });
  return devolver;
}
export const resumen = (pl)=>{
  const por = {};
  for (const x of pl){
    const r = por[x.sku] ||= {
      sku: x.sku,
      nombre: x.nombre,
      qty: 0,
      destinos: []
    };
    r.qty = Math.round((r.qty + x.q) * 10000) / 10000;
    r.destinos.push({
      bodega: x.bodega,
      subloc: x.sublocation,
      qty: x.q
    });
  }
  return Object.values(por);
};
// Devuelve en Minecore (dentro de la transacción t) lo enviado y aún no devuelto. Devuelve ids de so_restock_lines nuevas.
export async function restockLocal(t, so, actor) {
  await t`select id from app.sales_orders where id=${so.id} for update`;
  const pl = (await cancelPlan(t, so.id)).filter((x)=>x.via === "restock");
  const ids = [];
  const fecha = new Date().toISOString();
  for (const x of pl){
    const id = crypto.randomUUID();
    ids.push(id);
    await t`insert into app.so_restock_lines(id,sales_order_id,product_id,description,quantity,location_id,sublocation,restock_date) values (${id},${so.id},${x.product_id},${x.nombre},${x.q},${x.location_id},${x.sublocation || null},${fecha})`;
    await t`insert into app.stock_local_moves(actor,product_id,location_id,sublocation,delta,kind,sales_order_id,status,nota) values (${actor},${x.product_id},${x.location_id},${x.sublocation},${x.q},'so_restock',${so.id},'pendiente',${"cancelación " + so.order_number})`;
    await t`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity,updated_at) values (${x.product_id},${x.location_id},${x.sublocation},'',${x.q},now())
      on conflict (product_id,location_id,sublocation,serial) do update set quantity=app.stock_levels.quantity+excluded.quantity, updated_at=now()`;
  }
  return {
    ids,
    devueltas: pl.map((x)=>({
        sku: x.sku,
        nombre: x.nombre,
        qty: x.q,
        bodega: x.bodega,
        subloc: x.sublocation
      }))
  };
}
// Revierte picks no enviados (igual que revertPicks) dentro de t; devuelve lo revertido.
export async function revertPending(t, soId) {
  const mv = await t`update app.stock_local_moves set status='anulado' where sales_order_id=${soId} and status='pendiente' and kind='pick' returning product_id, location_id, sublocation, delta`;
  for (const r of mv)await t`update app.stock_levels set quantity=quantity-${r.delta} where product_id=${r.product_id} and location_id=${r.location_id} and sublocation=${r.sublocation} and serial=''`;
  await t`delete from app.so_pick_lines where sales_order_id=${soId} and inflow_id is null`;
  await t`delete from app.so_packages where sales_order_id=${soId} and not exists (select 1 from app.so_package_lines x where x.package_id=app.so_packages.id and x.inflow_id is not null)`;
  return mv;
}
// r566: inFlow solo acepta restockLines de lo que antes se registró como DEVOLUCIÓN: línea negativa (misma productId/precio/desc./impuesto)
// con returnDate (formato exacto de MCOR-SO-000182 y 000330). Orden de pasos (orden aún abierta): 1) líneas negativas + relectura,
// 2) restockLines + relectura, 3) quick-cancel (en index.ts). Las líneas de respaldo por ajuste (inflow_id puesto pero NO presentes en inFlow) se excluyen.
const n4 = (x)=>Math.round(Number(x || 0) * 10000) / 10000;
export const lineaDevolucion = (pos, qty, fecha)=>({
    salesOrderLineId: crypto.randomUUID(),
    productId: pos.productId,
    description: pos.description || "",
    quantity: {
      standardQuantity: String(-qty),
      uomQuantity: String(-qty),
      serialNumbers: [],
      ...pos.quantity?.uom ? {
        uom: pos.quantity.uom
      } : {}
    },
    unitPrice: pos.unitPrice,
    ...pos.discount ? {
      discount: pos.discount
    } : {},
    ...pos.taxCodeId ? {
      taxCodeId: pos.taxCodeId
    } : {},
    returnDate: fecha
  });
const lineaPut = (l)=>({
    salesOrderLineId: l.salesOrderLineId,
    productId: l.productId,
    description: l.description || "",
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    ...l.discount ? {
      discount: l.discount
    } : {},
    ...l.taxCodeId ? {
      taxCodeId: l.taxCodeId
    } : {},
    ...l.returnDate ? {
      returnDate: l.returnDate
    } : {},
    ...l.serviceCompleted != null ? {
      serviceCompleted: l.serviceCompleted
    } : {}
  });
// Calcula las líneas negativas que faltan: devuelto_requerido(prod) − ya devuelto en inFlow (−Σ líneas negativas con returnDate).
export function faltanDevoluciones(curLines, restock, fecha) {
  const req = {};
  for (const r of restock)req[r.productId] = n4((req[r.productId] || 0) + Number(r.quantity.standardQuantity));
  const out = [];
  for (const [pid, q] of Object.entries(req)){
    const ls = (curLines || []).filter((l)=>l.productId === pid && !l.isDiscarded);
    const ya = n4(-ls.filter((l)=>l.returnDate && Number(l.quantity?.standardQuantity) < 0).reduce((a, l)=>a + Number(l.quantity.standardQuantity), 0));
    const falta = n4(q - ya);
    if (falta <= 1e-9) continue;
    const pos = ls.find((l)=>Number(l.quantity?.standardQuantity) > 0);
    if (!pos) throw new Error("inFlow: la OV no tiene línea del producto " + pid + " para registrar la devolución");
    out.push(lineaDevolucion(pos, falta, fecha));
  }
  return out;
}
export async function pushRestockInflow(t, so, inflow) {
  const id = so.inflow_id;
  const rs = await t`select r.id, r.inflow_id, r.description, r.quantity::float q, r.sublocation, r.restock_date, p.inflow_id pinf, l.inflow_id linf from app.so_restock_lines r join app.products p on p.id=r.product_id left join app.locations l on l.id=r.location_id where r.sales_order_id=${so.id} order by r.restock_date nulls first, r.id`;
  let cur = await inflow("GET", `/sales-orders/${id}?include=lines,restockLines`);
  const enInflow = new Set((cur.restockLines || []).map((y)=>y.salesOrderRestockLineId));
  const lines = rs.filter((x)=>!x.inflow_id || enInflow.has(x.inflow_id)).map((x)=>({
      salesOrderRestockLineId: x.inflow_id || x.id,
      productId: x.pinf,
      description: x.description || "",
      quantity: {
        standardQuantity: String(x.q),
        serialNumbers: []
      },
      locationId: x.linf,
      sublocation: x.sublocation || "",
      restockDate: new Date(x.restock_date || Date.now()).toISOString()
    }));
  if (lines.some((l)=>!l.productId || !l.locationId)) throw new Error("Producto o bodega sin id de inFlow: no se puede devolver");
  const pendientes = lines.filter((l)=>!enInflow.has(l.salesOrderRestockLineId));
  let lineasDev = 0;
  if (pendientes.length) {
    // paso 1: líneas de devolución negativas (idempotente: solo lo que falta)
    const neg = faltanDevoluciones(cur.lines, lines, new Date().toISOString());
    if (neg.length) {
      await inflow("PUT", "/sales-orders", {
        salesOrderId: id,
        timestamp: cur.timestamp,
        lines: [
          ...(cur.lines || []).map(lineaPut),
          ...neg
        ]
      });
      cur = await inflow("GET", `/sales-orders/${id}?include=lines,restockLines`);
      if (faltanDevoluciones(cur.lines, lines, new Date().toISOString()).length) throw new Error("inFlow no confirmó las líneas de devolución (relectura)");
      lineasDev = neg.length;
    }
    // paso 2: restockLines (a la bodega/sububicación de origen)
    try {
      await inflow("PUT", "/sales-orders", {
        salesOrderId: id,
        timestamp: cur.timestamp,
        restockLines: lines
      });
    } catch (e) {
      const chk = await inflow("GET", `/sales-orders/${id}?include=restockLines`).catch(()=>null); // ¿llegó igual? (evita doble suma con el respaldo)
      if (!chk || !pendientes.every((l)=>(chk.restockLines || []).some((y)=>y.salesOrderRestockLineId === l.salesOrderRestockLineId))) throw e;
    }
  }
  const rb = await inflow("GET", `/sales-orders/${id}?include=restockLines`);
  const okv = lines.every((l)=>(rb.restockLines || []).some((y)=>y.salesOrderRestockLineId === l.salesOrderRestockLineId && Math.abs(Number(y.quantity?.standardQuantity) - Number(l.quantity.standardQuantity)) < 1e-6 && String(y.sublocation || "") === l.sublocation));
  if (!okv) throw new Error(`inFlow no confirmó la devolución (relectura ${rb.restockLines?.length} líneas; Minecore ${lines.length})`);
  await t`update app.so_restock_lines set inflow_id=id where sales_order_id=${so.id} and inflow_id is null`;
  await t`update app.stock_local_moves set status='enviado', sent_at=now() where sales_order_id=${so.id} and kind='so_restock' and status='pendiente' and doc_id is null`;
  await t`update app.sales_orders set inflow_timestamp=${rb.timestamp} where id=${so.id}`;
  return {
    restock: rb.restockLines.length,
    lineas_devolucion: lineasDev
  };
}
// r566 RESPALDO automático (camino probado con MCOR-SA-001762): si inFlow rechaza, devolver por AJUSTE de stock ligado a la OV.
// Idempotente (candado de la OV + cancelPlan descuenta lo ya devuelto). so_restock_lines con inflow_id=id ⇒ nunca se reenvían como restockLines.
export const REASON_AJUSTE = "c64e2b55-6613-40a9-8eb0-604bcefb8191";
export async function restockAjuste(t, so, actor, motivo, outboxOn = true) {
  await t`select id from app.sales_orders where id=${so.id} for update`;
  const pl = (await cancelPlan(t, so.id)).filter((x)=>x.via === "restock");
  if (!pl.length) return {
    ids: [],
    devueltas: [],
    ajuste: null
  };
  const nota = `devolución por cancelación ${so.order_number} (respaldo ajuste: ${String(motivo || "").slice(0, 160)})`;
  const porLoc = new Map();
  for (const x of pl)(porLoc.get(x.location_id) || porLoc.set(x.location_id, []).get(x.location_id)).push(x);
  const ajustes = [], ids = [];
  const fecha = new Date().toISOString();
  for (const [loc, xs] of porLoc){
    await t`select pg_advisory_xact_lock(hashtext('MCOR-SA-'))`;
    const [{ n: num }] = await t`select app.doc_next('SA') n`;
    const [d] = await t`insert into app.inv_docs(tipo,number,location_id,reason_id,remarks,created_by,completed_at) values ('ajuste',${num},${loc},${REASON_AJUSTE},${"Devolución por cancelación " + so.order_number},${actor},now()) returning id`;
    let ln = 0;
    for (const x of xs){
      const rid = crypto.randomUUID();
      ids.push(rid);
      await t`insert into app.inv_doc_lines(doc_id,line_num,product_id,quantity,from_sub) values (${d.id},${++ln},${x.product_id},${x.q},${x.sublocation})`;
      await t`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity,updated_at) values (${x.product_id},${loc},${x.sublocation},'',${x.q},now())
        on conflict (product_id,location_id,sublocation,serial) do update set quantity=app.stock_levels.quantity+excluded.quantity, updated_at=now()`;
      await t`insert into app.stock_local_moves(actor,product_id,location_id,sublocation,delta,kind,sales_order_id,doc_id,status,nota) values (${actor},${x.product_id},${loc},${x.sublocation},${x.q},'so_restock',${so.id},${d.id},'pendiente',${nota})`;
      await t`insert into app.so_restock_lines(id,inflow_id,sales_order_id,product_id,description,quantity,location_id,sublocation,restock_date) values (${rid},${rid},${so.id},${x.product_id},${x.nombre},${x.q},${loc},${x.sublocation || null},${fecha})`;
    }
    const [ob] = await t`insert into app.stk_outbox(actor,op,doc_id,status,mode) values (${actor},'upsertAdjust',${d.id},${outboxOn ? "pendiente" : "simulado"},${outboxOn ? "real" : "prueba"}) returning id`;
    await t`update app.inv_docs set sync_status=${outboxOn ? "pendiente" : "local"} where id=${d.id}`;
    await t`insert into app.audit_log(actor,accion,tabla,ref_id,detalle) values (${actor},'restock_cancel_ajuste','inv_docs',${d.id},${t.json({
      so: so.order_number,
      number: num,
      outbox: ob.id
    })})`;
    ajustes.push(num);
  }
  await t`insert into app.so_audit(actor,op,sales_order_id,data) values (${actor},'restock_ajuste',${so.id},${t.json({
    nota,
    ajustes,
    restock_lines: ids,
    motivo: String(motivo || "").slice(0, 400)
  })})`;
  await t`update app.sales_orders set restock_remarks=trim(coalesce(restock_remarks,'')||E'\n'||${nota}) where id=${so.id}`;
  return {
    ids,
    ajuste: ajustes.join(", "),
    devueltas: pl.map((x)=>({
        sku: x.sku,
        nombre: x.nombre,
        qty: x.q,
        bodega: x.bodega,
        subloc: x.sublocation,
        via: "ajuste"
      }))
  };
}
export function aviso(devueltas, sin) {
  const n = devueltas.reduce((a, x)=>a + x.qty, 0);
  return sin > 1e-9 ? `⚠️ Quedan ${sin} unidades SIN devolver al inventario` : n > 0 ? `Se devolvieron ${n} unidades al inventario` : "No había unidades alistadas que devolver";
}
// Ops para stk_test_rb (todo local, sin inFlow) y vista previa.
export async function cancelar(op, b, t, actor) {
  const [so] = await t`select id, order_number, is_cancelled, is_invoiced, is_quote, inflow_id from app.sales_orders where ${b.id ? t`id=${b.id}` : t`order_number=${String(b.order_number || "")}`}`;
  if (!so) throw new Error("OV no existe");
  if (op === "so_cancel_preview") {
    const pl = await cancelPlan(t, so.id);
    const sin = pl.filter((x)=>x.via === "restock").reduce((a, x)=>a + x.q, 0);
    return {
      order_number: so.order_number,
      cancelada: so.is_cancelled,
      facturada: so.is_invoiced,
      devolver: resumen(pl),
      total: pl.reduce((a, x)=>a + x.q, 0),
      sin_devolver: so.is_cancelled ? sin : 0,
      advertencia: so.is_cancelled && sin > 0 ? aviso([], sin) : null
    };
  }
  if (op === "so_cancel_local") {
    const rv = await revertPending(t, so.id);
    const r = await restockLocal(t, so, actor);
    await t`update app.sales_orders set is_cancelled=true, estado='cancelada', updated_by=${actor} where id=${so.id}`;
    const sin = (await cancelPlan(t, so.id)).reduce((a, x)=>a + x.q, 0);
    const dev = [
      ...r.devueltas,
      ...rv.map((x)=>({
          qty: -Number(x.delta),
          subloc: x.sublocation,
          revertido: true
        }))
    ];
    return {
      devueltas: r.devueltas,
      revertidas: rv.length,
      sin_devolver: sin,
      mensaje: aviso(dev, sin)
    };
  }
  if (op === "so_cancel_fallback") {
    const rv = await revertPending(t, so.id);
    const r = await restockAjuste(t, so, actor, "simulado: inFlow 422", false);
    await t`update app.sales_orders set is_cancelled=true, estado='cancelada', updated_by=${actor} where id=${so.id}`;
    const sin = (await cancelPlan(t, so.id)).reduce((a, x)=>a + x.q, 0);
    return {
      devueltas: r.devueltas,
      ajuste: r.ajuste,
      revertidas: rv.length,
      sin_devolver: sin,
      mensaje: aviso([
        ...r.devueltas,
        ...rv.map((x)=>({
            qty: -Number(x.delta)
          }))
      ], sin)
    };
  }
  if (op === "so_cancel_neg") return {
    neg: faltanDevoluciones(b.cur_lines || [], b.restock || [], "2026-01-01T00:00:00Z")
  }; // prueba pura
  return null;
}
