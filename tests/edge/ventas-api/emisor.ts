import { inflowOffSync } from "./corte.ts"; // b550/SECRE: tras corte nada a inFlow
import { devYaEnInflow } from "./devdup.ts";
import { inflowCorrupto } from "./corrupto.ts";
import { mcRound, MC_TOL } from './round.ts';
// emisor.ts — Emisor REAL Supabase → inFlow (Supabase es el original; inFlow es espejo).
// Reglas: un trabajo a la vez por documento y en orden; bloqueo por fila (status 'enviando'); IDs fijos de Minecore como IDs de inFlow
// (reintentar = mismo PUT, sin duplicados); relectura (GET) y verificación después de cada envío; reintentos con espera 2^n min; 'fallido' tras 6.
// Interruptores (env): VENTAS_EMISOR_OPS = lista de módulos activos: quote (cotizaciones/OV), convert, cancel, fulfil (pick/pack/ship), ubic, manuf
//   VENTAS_EMISOR_CLIENTES = customerId de inFlow permitidos para ventas (vacío ⇒ todos)
//   VENTAS_EMISOR_PRODUCTOS = productId permitidos para ubic/manuf (vacío ⇒ todos)
const MOD = {
  upsertQuote: "quote",
  upsertOrder: "quote",
  convertQuote: "convert",
  cancelOrder: "cancel",
  pick: "fulfil",
  pack: "fulfil",
  ship: "fulfil",
  completeServices: "fulfil",
  restock: "restock",
  ubicacionDefault: "ubic",
  reubicar: "ubic",
  upsertMO: "manuf",
  completeMO: "manuf",
  cancelMO: "manuf",
  upsertBom: "manuf",
  invoice: "fact",
  uninvoice: "fact",
  setFacturaNum: "fact",
  setOrderNumber: "quote",
  repairSO: "quote",
  setPONumber: "compra",
  payment: "fact",
  splitOrder: "split",
  upsertPO: "compra",
  cancelPO: "compra",
  upsertTransfer: "stock",
  upsertAdjust: "stock",
  cancelStockDoc: "stock",
  upsertCustomer: "maestro",
  deleteCustomer: "maestro",
  relinkVendor: "maestro",
  syncVendorItems: "maestro",
  deleteVendor: "maestro",
  deleteProduct: "maestro",
  upsertVendor: "maestro",
  upsertProduct: "maestro"
};
const envList = (k)=>String(Deno.env.get(k) || "").split(",").map((x)=>x.trim()).filter(Boolean);
export const moduloDe = (op)=>MOD[op] || null;
// b271: cotizaciones/OV (quote) SIEMPRE se envían a inFlow (retiro de Precotizaciones). Apagar solo en emergencia con VENTAS_EMISOR_QUOTE_OFF=1.
export const moduloOn = (op)=>{
  if (inflowOffSync()) return false; // b550: corte_inflow / INFLOW_OFF ⇒ simulado, no pendiente/real
  const m = MOD[op];
  return !!m && (m === "maestro" && Deno.env.get("VENTAS_EMISOR_MAESTRO_OFF") !== "1" || m === "quote" && Deno.env.get("VENTAS_EMISOR_QUOTE_OFF") !== "1" || envList("VENTAS_EMISOR_OPS").includes(m) || m === "quote" && Deno.env.get("VENTAS_EMISOR") === "real");
};
// Lista por módulo (VENTAS_EMISOR_CLIENTES_FULFIL, …) para probar un módulo con un cliente sin afectar a los ya activos; "*" ⇒ todos
const clienteOk = (c, mod)=>{
  if (mod === "quote" && Deno.env.get("VENTAS_EMISOR_QUOTE_OFF") !== "1") return true; // b271: quote para TODOS los clientes
  const m = mod ? envList("VENTAS_EMISOR_CLIENTES_" + mod.toUpperCase()) : [];
  const l = m.length ? m : envList("VENTAS_EMISOR_CLIENTES");
  return !l.length || l.includes("*") || !!c && l.includes(c);
};
const productoOk = (p, mod = "ubic")=>{
  const m = envList("VENTAS_EMISOR_PRODUCTOS_" + mod.toUpperCase());
  const l = m.length ? m : envList("VENTAS_EMISOR_PRODUCTOS");
  return !l.length || l.includes("*") || !!p && l.includes(p);
};
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
const uuid = ()=>crypto.randomUUID();
const ACTIVOS = [
  "pendiente",
  "error",
  "enviando",
  "fallido"
];
export function makeEmisor(d) {
  const { sql, inflow } = d;
  const tomar = async (tabla, id)=>(await sql.unsafe(`update app.${tabla} set status='enviando', attempts=attempts+1, taken_at=now() where id=$1 and status in ('pendiente','error') returning *`, [
      id
    ]))[0];
  const fallo = async (tabla, j, e)=>{
    let msg = String(e?.message || e).slice(0, 600);
    // r568: datos corruptos en inFlow → requiere corrección humana, sin reintentos automáticos
    const corr = await inflowCorrupto(msg, j, sql, inflow);
    if (corr) msg = corr;
    const fin = !!corr || j.attempts >= 6;
    await sql.unsafe(`update app.${tabla} set status=$2, error=$3, next_at=now() + ($4 || ' minutes')::interval where id=$1`, [
      j.id,
      fin ? "fallido" : "error",
      msg,
      String(2 ** Math.min(j.attempts, 6))
    ]);
    if (tabla === "so_outbox" && j.sales_order_id) await sql`update app.sales_orders set sync_status='error', sync_error=${msg} where id=${j.sales_order_id}`; // b271: chip «Error inFlow»
    return msg;
  };
  const omitir = async (tabla, j, motivo)=>sql.unsafe(`update app.${tabla} set status='simulado', attempts=greatest(attempts-1,0), error=$2 where id=$1`, [
      j.id,
      motivo
    ]);
  const ok = async (tabla, j, extra)=>sql.unsafe(`update app.${tabla} set status='verificado', error=null, sent_at=now(), inflow_response=$2::jsonb, readback=$3::jsonb, inflow_request=coalesce($4::jsonb, inflow_request) where id=$1`, [
      j.id,
      JSON.stringify(extra.resp ?? null),
      JSON.stringify(extra.rb ?? null),
      extra.req ? JSON.stringify(extra.req) : null
    ]);
  const enviados = async (filtro, v)=>sql.unsafe(`update app.stock_local_moves set status='enviado', sent_at=now() where status='pendiente' and ${filtro}=$1`, [
      v
    ]);
  // ---------- VENTAS ----------
  async function ventas(j) {
    const [s] = await sql`select s.*, c.inflow_id c_inflow from app.sales_orders s left join app.customers c on c.id=s.customer_id where s.id=${j.sales_order_id}`;
    if (!s) throw new Error("orden no existe");
    if (!clienteOk(s.c_inflow, moduloDe(j.op))) return {
      omitido: "cliente fuera de VENTAS_EMISOR_CLIENTES"
    };
    if (!s.c_inflow && s.customer_id) {
      const [c] = await sql`select * from app.customers where id=${s.customer_id}`;
      if (!c?.name) throw new Error("Cliente sin nombre: no se puede crear en inFlow");
      const cid = c.id;
      const cb = {
        customerId: cid,
        name: c.name,
        isActive: true
      };
      if (c.email) cb.email = c.email;
      if (c.phone) cb.phone = c.phone;
      if (c.discount) cb.discount = String(c.discount);
      const ya = await inflow("GET", `/customers/${cid}`).catch(()=>null);
      if (!ya) {
        try {
          await inflow("PUT", "/customers", cb);
        } catch (e) {
          throw new Error("No se pudo crear el cliente en inFlow: " + String(e?.message || e).slice(0, 300));
        }
      }
      const rbc = await inflow("GET", `/customers/${cid}`).catch(()=>null);
      if (!rbc || rbc.name !== c.name) throw new Error("Cliente creado en inFlow pero la relectura no coincide: " + c.name);
      await sql`update app.customers set inflow_id=${cid}::uuid where id=${cid}`;
      s.c_inflow = cid;
    }
    const id = s.inflow_id || s.id;
    const get = (inc = "lines")=>inflow("GET", `/sales-orders/${id}?include=${inc}`).catch((e)=>{
        if (/ 404 /.test(String(e))) return null;
        throw e;
      });
    // b-svc: líneas de servicio (ENVIO DE MERCADERIA, etc.) no se pickean; inFlow solo pasa a «Fulfilled» si serviceCompleted=true.
    // Regla: al despachar (hay envío y todo lo físico está pickeado, o la OV es solo servicios) se marcan completadas. Solo toca serviceCompleted.
    const svcIds = async ()=>(await sql`select coalesce(l.inflow_id,l.id)::text lid from app.sales_order_lines l join app.products p on p.id=l.product_id where l.sales_order_id=${s.id} and p.item_type='service' and not coalesce(l.is_discarded,false)`).map((r)=>r.lid);
    const despachoCompleto = async ()=>{
      const [v] = await sql`select pick_estado, ship_estado from app.v_so_status where sales_order_id=${s.id}`;
      return !!v && v.ship_estado === "enviado" && (v.pick_estado === "completo" || v.pick_estado === "n/a");
    };
    const completarServicios = async (ids)=>{
      const cur = await get("lines");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const set = new Set(ids);
      const falt = (cur.lines || []).filter((l)=>set.has(String(l.salesOrderLineId)) && l.serviceCompleted !== true);
      let resp = null;
      if (falt.length) resp = await inflow("PUT", "/sales-orders", {
        salesOrderId: id,
        timestamp: cur.timestamp,
        lines: (cur.lines || []).map((l)=>set.has(String(l.salesOrderLineId)) ? {
            ...l,
            serviceCompleted: true
          } : l)
      });
      const rb = await get("lines");
      const noOk = (rb.lines || []).filter((l)=>set.has(String(l.salesOrderLineId)) && l.serviceCompleted !== true);
      if (noOk.length) throw new Error(`relectura servicio: ${noOk.length} línea(s) de servicio siguen sin completar en inFlow`);
      if ((rb.lines || []).length !== (cur.lines || []).length) throw new Error("relectura servicio: cambió el número de líneas");
      await sql`update app.sales_order_lines set service_completed=true where sales_order_id=${s.id} and coalesce(inflow_id,id)::text = any(${ids}::text[])`;
      return {
        marcadas: falt.length,
        timestamp: rb.timestamp,
        inventoryStatus: rb.inventoryStatus
      };
    };
    if (j.op === "completeServices") {
      if (!s.inflow_id || s.is_quote) throw new Error("la OV aún no está en inFlow");
      const ids = await svcIds();
      if (!ids.length) return {
        omitido: "la OV no tiene líneas de servicio"
      };
      if (!j.payload?.forzar && !await despachoCompleto()) return {
        omitido: "la OV aún no está despachada completa"
      };
      const c = await completarServicios(ids);
      const rb = await get("");
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      return {
        req: {
          completeServices: ids
        },
        resp: {
          marcadas: c.marcadas
        },
        rb: {
          servicios: ids.length,
          marcadas: c.marcadas,
          inventoryStatus: rb.inventoryStatus
        },
        pull: id
      };
    }
    if (j.op === "upsertQuote" || j.op === "upsertOrder" || j.op === "splitOrder") {
      if (s.is_cancelled) return {
        omitido: "orden cancelada"
      };
      const body = await d.buildReq(s.id);
      if (!body.customerId) throw new Error("cliente sin vínculo a inFlow");
      if (body.lines.some((l)=>!l.productId)) throw new Error("línea sin producto de inFlow");
      const cur = await get("lines,pickLines,packLines,shipLines");
      if (cur) {
        body.timestamp = cur.timestamp;
        // b-svc: no perder serviceCompleted=true que ya tiene inFlow al reenviar las líneas
        const hecho = new Set((cur.lines || []).filter((l)=>l.serviceCompleted === true).map((l)=>String(l.salesOrderLineId)));
        for (const l of body.lines)if (hecho.has(String(l.salesOrderLineId))) l.serviceCompleted = true;
        if (cur.isQuote !== s.is_quote) {
          if (s.is_quote) return {
            omitido: "en inFlow ya es OV"
          };
          body.isQuote = cur.isQuote;
        }
      }
      if (!s.is_quote && cur) {
        const f = await d.buildFulfil(s.id);
        for (const k of [
          "pickLines",
          "packLines",
          "shipLines"
        ])if ((cur[k] || []).length || f[k].length) body[k] = f[k].length ? f[k] : cur[k];
      }
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("lines");
      /* b469: tras dividir, el número (ROOT-1 / ROOT-n) debe quedar igual en inFlow; si no, error y reintento (nunca revertir el número local) */ if (j.op === "splitOrder" && rb && String(rb.orderNumber || "") !== String(body.orderNumber || "")) throw new Error(`relectura número: inFlow «${rb.orderNumber}» / esperado «${body.orderNumber}»`);
      const st = r2((rb?.lines || []).reduce((a, l)=>a + Number(l.subTotal || 0), 0));
      const okv = !!rb && rb.isQuote === s.is_quote && (rb.lines || []).length === body.lines.length && Math.abs(st - r2(s.subtotal)) <= MC_TOL + 1e-9;
      if (!okv) throw new Error(`relectura no coincide (inFlow: ${rb?.lines?.length} líneas, subtotal ${st}; Minecore ${body.lines.length} / ${r2(s.subtotal)})`);
      await sql.begin(async (t)=>{
        await t`update app.sales_orders set inflow_id=${id}::uuid, order_number=coalesce(${rb.orderNumber || null},order_number), inflow_timestamp=${rb.timestamp || null}, sync_status='synced', sync_error=null where id=${s.id}`;
        for (const l of body.lines)await t`update app.sales_order_lines set inflow_id=${l.salesOrderLineId}::uuid where (id=${l.salesOrderLineId}::uuid or inflow_id=${l.salesOrderLineId}::uuid) and sales_order_id=${s.id}`;
      });
      return {
        req: body,
        resp: {
          orderNumber: resp.orderNumber
        },
        rb: {
          orderNumber: rb.orderNumber,
          isQuote: rb.isQuote,
          lines: rb.lines.length,
          subtotal: st
        },
        pull: id
      };
    }
    if (j.op === "convertQuote") {
      if (!s.inflow_id) throw new Error("la cotización aún no está en inFlow");
      let rb = await get("");
      if (rb.isQuote === true) {
        const num = j.payload?.so || s.order_number;
        try {
          await inflow("PUT", "/sales-orders", {
            salesOrderId: id,
            timestamp: rb.timestamp,
            isQuote: false,
            orderNumber: num
          });
        } catch (_) {
          await inflow("POST", `/sales-orders/${id}/quick-convert-order`);
        }
        rb = await get("");
      }
      if (rb.isQuote !== false) throw new Error("inFlow no confirmó la conversión");
      return {
        rb: {
          orderNumber: rb.orderNumber,
          isQuote: rb.isQuote
        },
        pull: id
      };
    }
    if (j.op === "cancelOrder") {
      if (!s.inflow_id) return {
        omitido: "no existe en inFlow"
      };
      let rb = await get("");
      if (rb && rb.isCancelled !== true) {
        await inflow("POST", `/sales-orders/${id}/quick-cancel`);
        rb = await get("");
      }
      if (rb && rb.isCancelled !== true) throw new Error("inFlow no confirmó la cancelación");
      return {
        rb: {
          isCancelled: rb?.isCancelled,
          orderNumber: rb?.orderNumber
        },
        pull: id
      };
    }
    if ([
      "pick",
      "pack",
      "ship"
    ].includes(j.op)) {
      if (!s.inflow_id || s.is_quote) throw new Error("la OV aún no está en inFlow");
      const f = await d.buildFulfil(s.id);
      const cur = await get("pickLines,packLines,shipLines");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const body = {
        salesOrderId: id,
        timestamp: cur.timestamp,
        pickLines: f.pickLines,
        packLines: f.packLines,
        shipLines: f.shipLines
      };
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("pickLines,packLines,shipLines");
      const has = (arr, k, ids)=>ids.every((x)=>(arr || []).some((y)=>y[k] === x));
      const okv = has(rb.pickLines, "salesOrderPickLineId", f.pickLines.map((x)=>x.salesOrderPickLineId)) && has(rb.packLines, "salesOrderPackLineId", f.packLines.map((x)=>x.salesOrderPackLineId)) && has(rb.shipLines, "salesOrderShipLineId", f.shipLines.map((x)=>x.salesOrderShipLineId)) && (rb.pickLines || []).length === f.pickLines.length;
      if (!okv) throw new Error(`relectura no coincide (inFlow pick ${rb.pickLines?.length}/pack ${rb.packLines?.length}/ship ${rb.shipLines?.length}; Minecore ${f.pickLines.length}/${f.packLines.length}/${f.shipLines.length})`);
      await sql.begin(async (t)=>{
        for (const x of f.pickLines)await t`update app.so_pick_lines set inflow_id=${x.salesOrderPickLineId}::uuid where id=${x.salesOrderPickLineId}::uuid`;
        for (const x of f.packLines)await t`update app.so_package_lines set inflow_id=${x.salesOrderPackLineId}::uuid where id=${x.salesOrderPackLineId}::uuid`;
        for (const x of f.shipLines)await t`update app.so_shipments set inflow_id=${x.salesOrderShipLineId}::uuid where id=${x.salesOrderShipLineId}::uuid`;
        await t`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      });
      await enviados("sales_order_id", s.id);
      // b-svc: despacho completo ⇒ servicios completados y relectura de estado
      let svc = null, invSt = rb.inventoryStatus, aviso = null;
      const ids = await svcIds();
      if (ids.length && await despachoCompleto()) {
        svc = await completarServicios(ids);
        invSt = svc.inventoryStatus;
        await sql`update app.sales_orders set inflow_timestamp=${svc.timestamp} where id=${s.id}`;
      }
      if (await despachoCompleto() && String(invSt || "").toLowerCase() !== "fulfilled") aviso = `despachada en Minecore pero inFlow quedó «${invSt}»`;
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          pick: rb.pickLines.length,
          pack: rb.packLines.length,
          ship: rb.shipLines.length,
          servicios: svc ? {
            total: ids.length,
            marcadas: svc.marcadas
          } : undefined,
          inventoryStatus: invSt,
          aviso: aviso || undefined
        },
        pull: id
      };
    }
    if (j.op === "restock") {
      if (!s.inflow_id || s.is_quote) throw new Error("la OV aún no está en inFlow");
      const rs = await sql`select id, inflow_id, product_id, description, quantity::float q, location_id, sublocation, restock_date from app.so_restock_lines where sales_order_id=${s.id} order by restock_date nulls first, id`;
      const [pi] = await sql`select coalesce(json_object_agg(id::text, inflow_id::text),'{}') m from app.products where id in (select product_id from app.so_restock_lines where sales_order_id=${s.id})`;
      const [li] = await sql`select coalesce(json_object_agg(id::text, inflow_id::text),'{}') m from app.locations`;
      const cur = await get("restockLines");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const lines = rs.map((x)=>({
          salesOrderRestockLineId: x.inflow_id || x.id,
          productId: pi.m[x.product_id] || x.product_id,
          description: x.description || "",
          quantity: {
            standardQuantity: String(x.q),
            serialNumbers: []
          },
          locationId: li.m[x.location_id] || x.location_id,
          sublocation: x.sublocation || "",
          restockDate: new Date(x.restock_date || Date.now()).toISOString()
        }));
      const body = {
        salesOrderId: id,
        timestamp: cur.timestamp,
        restockLines: lines
      };
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("restockLines");
      const okv = lines.every((l)=>(rb.restockLines || []).some((y)=>y.salesOrderRestockLineId === l.salesOrderRestockLineId && Math.abs(Number(y.quantity?.standardQuantity) - Number(l.quantity.standardQuantity)) < 1e-6));
      if (!okv) throw new Error(`relectura restock no coincide (inFlow ${rb.restockLines?.length}; Minecore ${lines.length})`);
      await sql`update app.so_restock_lines set inflow_id=id where sales_order_id=${s.id} and inflow_id is null`;
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          restock: rb.restockLines.length
        },
        pull: id
      };
    }
    if (j.op === "invoice") {
      if (!s.inflow_id || s.is_quote) throw new Error("la OV aún no está en inFlow");
      const [f] = await sql`select i.invoiced_date, i.credit_days, i.numero_sri from app.so_invoices i where i.sales_order_id=${s.id}`;
      if (!f) return {
        omitido: "sin factura en Minecore"
      };
      // Regla EFCH: due date = fecha de la factura + días de crédito de la factura
      const fd = new Date(String(f.invoiced_date instanceof Date ? f.invoiced_date.toISOString() : f.invoiced_date).slice(0, 10) + "T12:00:00-05:00");
      const due = new Date(fd.getTime() + Number(f.credit_days || 0) * 86400000);
      const cur = await get("");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const body = {
        salesOrderId: id,
        timestamp: cur.timestamp,
        isInvoiced: true,
        invoicedDate: fd.toISOString(),
        dueDate: due.toISOString()
      };
      if (f.numero_sri) body.customFields = {
        ...cur.customFields || {},
        custom1: f.numero_sri
      }; // b276: N° de factura en custom1
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("");
      const d10 = (x)=>String(x || "").slice(0, 10);
      if (f.numero_sri && String(rb.customFields?.custom1 || "") !== String(f.numero_sri)) throw new Error(`relectura custom1: inFlow «${rb.customFields?.custom1}» / Minecore «${f.numero_sri}»`);
      if (rb.isInvoiced !== true || d10(rb.dueDate) !== d10(due.toISOString())) throw new Error(`relectura factura (inFlow facturada ${rb.isInvoiced}, vence ${d10(rb.dueDate)}; Minecore vence ${d10(due.toISOString())})`);
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          isInvoiced: rb.isInvoiced,
          invoicedDate: rb.invoicedDate,
          dueDate: rb.dueDate,
          paymentStatus: rb.paymentStatus,
          custom1: rb.customFields?.custom1
        },
        pull: id
      };
    }
    if (j.op === "repairSO") {
      const P = j.payload || {};
      const quitar = new Set((P.quitar || []).map(String));
      const cur = await get("lines,pickLines,packLines,shipLines");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const body = {
        salesOrderId: id,
        timestamp: cur.timestamp,
        lines: (cur.lines || []).filter((l)=>!quitar.has(String(l.productId))),
        pickLines: (cur.pickLines || []).filter((l)=>!quitar.has(String(l.productId))).concat((P.pick || []).map((x)=>({
            salesOrderPickLineId: crypto.randomUUID(),
            productId: x.productId,
            quantity: {
              standardQuantity: String(x.q),
              serialNumbers: []
            },
            locationId: x.locationId,
            sublocation: x.sublocation || "",
            pickDate: new Date().toISOString()
          }))),
        packLines: (cur.packLines || []).filter((l)=>!quitar.has(String(l.productId))).concat((P.pack || []).map((x)=>({
            salesOrderPackLineId: crypto.randomUUID(),
            productId: x.productId,
            quantity: {
              standardQuantity: String(x.q),
              serialNumbers: []
            },
            containerNumber: String(x.container || "1")
          }))),
        shipLines: (cur.shipLines || []).concat(P.ship ? [
          {
            salesOrderShipLineId: crypto.randomUUID(),
            carrier: P.ship.carrier || "",
            trackingNumber: "",
            containers: P.ship.containers || [
              "1"
            ],
            shippedDate: P.ship.shippedDate || new Date().toISOString()
          }
        ] : [])
      };
      if (P.orderNumber) body.orderNumber = String(P.orderNumber);
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("lines,pickLines,packLines,shipLines");
      const bad = [
        ...rb.lines || [],
        ...rb.pickLines || [],
        ...rb.packLines || []
      ].filter((l)=>quitar.has(String(l.productId)));
      if (bad.length) throw new Error("relectura: aún hay " + bad.length + " renglón(es) de productos a quitar");
      for (const x of P.pick || []){
        const q = (rb.pickLines || []).filter((l)=>String(l.productId) === String(x.productId) && (l.sublocation || "") === (x.sublocation || "")).reduce((a, l)=>a + Number(l.quantity?.standardQuantity || 0), 0);
        if (q + 1e-9 < Number(x.q)) throw new Error("relectura pick " + x.productId + ": " + q);
      }
      if (P.orderNumber && rb.orderNumber !== P.orderNumber) throw new Error("relectura número: " + rb.orderNumber);
      for (const x of P.pack || []){
        const q = (rb.packLines || []).filter((l)=>String(l.productId) === String(x.productId)).reduce((a, l)=>a + Number(l.quantity?.standardQuantity || 0), 0);
        if (q + 1e-9 < Number(x.q)) throw new Error("relectura pack " + x.productId + ": " + q);
      }
      if ((rb.shipLines || []).length !== (cur.shipLines || []).length + (P.ship ? 1 : 0)) throw new Error("relectura: envío no coincide");
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      // b350: lo que repairSO des-pickea en inFlow (quitar) vuelve al stock de Minecore; así mover unidades entre órdenes queda neto 0 y el COGS pasa a la orden nueva
      for (const l of (cur.pickLines || []).filter((l)=>quitar.has(String(l.productId)))){
        const q = Number(l.quantity?.standardQuantity || 0);
        if (!(q > 0) || !l.locationId) continue;
        const sub = String(l.sublocation || "");
        const [ya] = await sql`select 1 from app.stock_local_moves where outbox_id=${j.id} and product_id=${l.productId}::uuid and sublocation=${sub} and kind='pick' and delta>0 limit 1`;
        if (ya) continue;
        await sql`insert into app.stock_local_moves ${sql({
          actor: j.actor || "repairSO",
          product_id: l.productId,
          location_id: l.locationId,
          sublocation: sub,
          delta: q,
          kind: "pick",
          sales_order_id: s.id,
          outbox_id: j.id,
          status: "enviado",
          sent_at: new Date().toISOString(),
          nota: "repairSO quitar (devolución automática)"
        })}`;
        const u = await sql`update app.stock_levels set quantity=quantity+${q}, updated_at=now() where product_id=${l.productId}::uuid and location_id=${l.locationId}::uuid and sublocation=${sub} and serial='' returning 1`;
        if (!u.length) await sql`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${l.productId}::uuid,${l.locationId}::uuid,${sub},'',${q})`;
      }
      // b350 REGLA FIJA: todo pick que se manda a inFlow DEBE descontar stock en Minecore (kardex + COGS). Causa raíz MCOR-SO-001044-4-4-1:
      // repairSO pickeaba en inFlow sin movimiento local ⇒ stock de más y COGS estimado. 'enviado' = ya descontado en inFlow (no se reenvía).
      for (const x of P.pick || []){
        const q = Number(x.q);
        if (!(q > 0)) continue;
        const sub = String(x.sublocation || "");
        const [ya] = await sql`select 1 from app.stock_local_moves where outbox_id=${j.id} and product_id=${x.productId}::uuid and sublocation=${sub} and kind='pick' and delta<0 limit 1`;
        if (ya) continue;
        await sql`insert into app.stock_local_moves ${sql({
          actor: j.actor || "repairSO",
          product_id: x.productId,
          location_id: x.locationId,
          sublocation: sub,
          delta: -q,
          kind: "pick",
          sales_order_id: s.id,
          outbox_id: j.id,
          status: "enviado",
          sent_at: new Date().toISOString(),
          nota: "repairSO pick (descuento automático)"
        })}`;
        const u = await sql`update app.stock_levels set quantity=quantity-${q}, updated_at=now() where product_id=${x.productId}::uuid and location_id=${x.locationId}::uuid and sublocation=${sub} and serial='' returning 1`;
        if (!u.length) await sql`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${x.productId}::uuid,${x.locationId}::uuid,${sub},'',${-q})`;
      }
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          orderNumber: rb.orderNumber,
          lines: rb.lines.length,
          picks: rb.pickLines.length,
          packs: rb.packLines.length,
          ships: rb.shipLines.length
        },
        pull: id
      };
    }
    if (j.op === "setOrderNumber") {
      if (!s.inflow_id) return {
        omitido: "no existe en inFlow (se enviará con su número al crearse)"
      };
      const v = String(j.payload?.nuevo || s.order_number);
      const cur = await get("");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const resp = await inflow("PUT", "/sales-orders", {
        salesOrderId: id,
        timestamp: cur.timestamp,
        orderNumber: v
      });
      const rb = await get("");
      if (String(rb.orderNumber || "") !== v) throw new Error(`relectura número: inFlow «${rb.orderNumber}» / esperado «${v}»`);
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      return {
        req: {
          orderNumber: v
        },
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          orderNumber: rb.orderNumber
        },
        pull: id
      };
    }
    if (j.op === "setFacturaNum") {
      if (!s.inflow_id) return {
        omitido: "no existe en inFlow"
      };
      const v = String(j.payload?.v ?? "");
      const cur = await get("");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const body = {
        salesOrderId: id,
        timestamp: cur.timestamp,
        customFields: {
          ...cur.customFields || {},
          custom1: v
        }
      };
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("");
      if (String(rb.customFields?.custom1 || "") !== v) throw new Error(`relectura custom1: inFlow «${rb.customFields?.custom1}» / esperado «${v}»`);
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          custom1: rb.customFields?.custom1
        },
        pull: id
      };
    }
    if (j.op === "uninvoice") {
      if (!s.inflow_id) return {
        omitido: "no existe en inFlow"
      };
      if (s.is_invoiced) return {
        omitido: "la orden volvió a facturarse"
      };
      const cur = await get("");
      if (!cur) throw new Error("la OV no existe en inFlow");
      // r517: desfacturar también limpia custom1 (N° factura) y el vencimiento en inFlow
      const numU = String(j.payload?.numero_sri || "");
      const c1 = String(cur.customFields?.custom1 || "");
      const limpiarC1 = !!c1 && (c1 === numU || /^\d{3}-\d{3}-\d{9}$/.test(c1));
      if (cur.isInvoiced || limpiarC1 || cur.dueDate) {
        const body = {
          salesOrderId: id,
          timestamp: cur.timestamp,
          isInvoiced: false,
          dueDate: null
        };
        if (limpiarC1) body.customFields = {
          ...cur.customFields || {},
          custom1: ""
        };
        await inflow("PUT", "/sales-orders", body);
      }
      const rb = await get("");
      if (rb.isInvoiced !== false) throw new Error("inFlow no confirmó quitar la factura");
      if (limpiarC1 && String(rb.customFields?.custom1 || "")) throw new Error(`relectura custom1: inFlow «${rb.customFields?.custom1}» / esperado vacío`);
      if (rb.dueDate) throw new Error(`relectura vencimiento: inFlow ${String(rb.dueDate).slice(0, 10)} / esperado vacío`);
      await sql`update app.sales_orders set inflow_timestamp=${rb.timestamp}, inflow_due_date=${rb.dueDate || null}, sync_status=case when exists (select 1 from app.so_outbox o where o.sales_order_id=${s.id} and o.status in ('pendiente','error','enviando','fallido') and o.id<>${j.id}) then sync_status else 'synced' end, sync_error=null, custom_fields=coalesce(custom_fields,'{}'::jsonb)||jsonb_build_object('custom1',${String(rb.customFields?.custom1 || "")}::text) where id=${s.id}`;
      return {
        rb: {
          isInvoiced: rb.isInvoiced,
          paymentStatus: rb.paymentStatus,
          custom1: rb.customFields?.custom1 || "",
          dueDate: rb.dueDate || null
        },
        pull: id
      };
    }
    if (j.op === "payment") {
      if (!s.inflow_id || s.is_quote) throw new Error("la OV aún no está en inFlow");
      const ps = await sql`select id, inflow_id, line_num, amount::float a, date_paid, payment_method, payment_type, reference_number, remarks from app.so_payments where sales_order_id=${s.id} order by line_num`;
      const cur = await get("paymentLines");
      if (!cur) throw new Error("la OV no existe en inFlow");
      const loc = ps.map((x)=>({
          salesOrderPaymentHistoryLineId: x.inflow_id || x.id,
          amount: Math.abs(r2(x.a)).toFixed(2),
          datePaid: new Date(x.date_paid).toISOString(),
          paymentType: x.a < 0 ? "Refund" : x.payment_type === "Refund" ? "Refund" : "Payment",
          paymentMethod: x.payment_method || "",
          referenceNumber: x.reference_number || "",
          remarks: x.remarks || ""
        }));
      const ids = new Set(loc.map((x)=>x.salesOrderPaymentHistoryLineId));
      const borrar = new Set([].concat(...(await sql`select payload from app.so_outbox where sales_order_id=${s.id} and op='payment' and payload ? 'borrar'`).map((r)=>r.payload.borrar || [])));
      const ajenas = (cur.paymentLines || []).filter((x)=>!ids.has(x.salesOrderPaymentHistoryLineId) && !borrar.has(x.salesOrderPaymentHistoryLineId)); // nunca borrar lo que inFlow ya tenga, salvo lo que un admin eliminó (b272)
      for (const x of loc){
        const c = (cur.paymentLines || []).find((y)=>y.salesOrderPaymentHistoryLineId === x.salesOrderPaymentHistoryLineId);
        if (c) x.timestamp = c.timestamp;
      }
      const body = {
        salesOrderId: id,
        timestamp: cur.timestamp,
        paymentLines: [
          ...ajenas,
          ...loc
        ]
      };
      const resp = await inflow("PUT", "/sales-orders", body);
      const rb = await get("paymentLines");
      const faltan = loc.filter((x)=>!(rb.paymentLines || []).some((y)=>y.salesOrderPaymentHistoryLineId === x.salesOrderPaymentHistoryLineId));
      const paid = r2(ps.reduce((a, x)=>a + x.a, 0));
      if (faltan.length || Math.abs(r2(rb.amountPaid) - paid) > 0.01) throw new Error(`relectura pagos (inFlow pagado ${rb.amountPaid}, faltan ${faltan.length}; Minecore ${paid})`);
      // b343: Supabase manda — verificar también método, referencia y fecha de cada línea local (antes solo montos ⇒ ediciones de método/ref se daban por buenas)
      const difs = loc.filter((x)=>{
        const y = (rb.paymentLines || []).find((z)=>z.salesOrderPaymentHistoryLineId === x.salesOrderPaymentHistoryLineId);
        return y && (String(y.paymentMethod || "") !== x.paymentMethod || String(y.referenceNumber || "") !== x.referenceNumber || String(y.datePaid || "").slice(0, 10) !== x.datePaid.slice(0, 10));
      });
      if (difs.length) throw new Error(`relectura pagos: ${difs.length} línea(s) con método/referencia/fecha distintos en inFlow`);
      await sql.begin(async (t)=>{
        for (const x of loc)await t`update app.so_payments set inflow_id=${x.salesOrderPaymentHistoryLineId}::uuid where id=${x.salesOrderPaymentHistoryLineId}::uuid or inflow_id=${x.salesOrderPaymentHistoryLineId}::uuid`;
        await t`update app.sales_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${s.id}`;
      });
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          amountPaid: rb.amountPaid,
          balance: rb.balance,
          paymentStatus: rb.paymentStatus,
          lines: rb.paymentLines.length
        },
        pull: id
      };
    }
    return {
      omitido: "operación sin emisor real"
    };
  }
  // ---------- INVENTARIO (ubicaciones) ----------
  async function maestro(j) {
    const tabla = j.op === "upsertCustomer" ? "customers" : j.op === "upsertVendor" ? "vendors" : "products";
    const [r] = await sql.unsafe(`select * from app.${tabla} where id=$1`, [
      j.entity_id
    ]);
    if (!r) throw new Error("registro no existe");
    const iid = r.inflow_id || r.id;
    const s = (x)=>x == null ? null : String(x);
    try {
      let path = "", body = {}, chk = [];
      if (tabla === "customers") {
        path = "/customers";
        const cur = await inflow("GET", `/customers/${iid}?include=addresses`).catch(()=>null);
        const [ad] = await sql`select id, name, address from app.customer_addresses where customer_id=${r.id} limit 1`;
        body = {
          customerId: iid,
          name: r.name,
          email: r.email || "",
          phone: r.phone || "",
          website: r.website || "",
          contactName: r.contact_name || "",
          remarks: r.remarks || "",
          isActive: r.is_active !== false,
          discount: s(r.discount ?? 0),
          customFields: {
            ...cur?.customFields || {},
            custom1: r.ruc || ""
          },
          fax: r.fax || "",
          defaultPaymentMethod: r.default_payment_method || "",
          defaultCarrier: r.default_carrier || ""
        };
        if (r.payment_terms_id) {
          const [pt] = await sql`select inflow_id from app.payment_terms where id=${r.payment_terms_id}`;
          if (pt?.inflow_id) body.defaultPaymentTermsId = pt.inflow_id;
        }
        if (cur?.timestamp) body.timestamp = cur.timestamp;
        if (ad && !(cur?.addresses || []).length) body.addresses = [
          {
            customerAddressId: ad.id,
            name: ad.name || r.name.slice(0, 60),
            address: {
              address1: ad.address?.address1 || "",
              city: ad.address?.city || "",
              country: ad.address?.country || "Ecuador"
            }
          }
        ];
        chk = [
          [
            "name",
            r.name
          ],
          [
            "custom1",
            r.ruc || ""
          ]
        ];
      } else if (tabla === "vendors") {
        path = "/vendors";
        const cur = await inflow("GET", `/vendors/${iid}`).catch(()=>null);
        body = {
          vendorId: iid,
          name: r.name,
          email: r.email || "",
          phone: r.phone || "",
          website: r.website || "",
          contactName: r.contact_name || "",
          remarks: r.remarks || "",
          isActive: r.is_active !== false,
          discount: s(r.discount ?? 0),
          leadTimeDays: r.lead_time_days ?? null,
          fax: r.fax || "",
          defaultPaymentMethod: r.payment_method || "",
          defaultCarrier: r.default_carrier || "",
          customFields: {
            ...cur?.customFields || {},
            custom1: r.ruc || "",
            custom2: r.banco || "",
            custom3: r.tipo_cuenta || "",
            custom4: r.numero_cuenta || "",
            custom5: r.swift || ""
          }
        };
        if (r.default_payment_terms_id) {
          const [pt] = await sql`select 1 from app.payment_terms where inflow_id=${r.default_payment_terms_id}`;
          if (pt) body.defaultPaymentTermsId = r.default_payment_terms_id;
        }
        if (cur?.timestamp) body.timestamp = cur.timestamp;
        chk = [
          [
            "name",
            r.name
          ],
          [
            "custom1",
            r.ruc || ""
          ]
        ];
      } else {
        path = "/products";
        const cur = await inflow("GET", `/products/${iid}?include=productBarcodes`).catch(()=>null);
        const [c] = await sql`select inflow_id from app.categories where id=${r.category_id}`;
        body = {
          productId: iid,
          name: r.name,
          sku: r.sku || "",
          description: r.description || "",
          itemType: r.item_type === "nonInventory" ? "nonstockedProduct" : r.item_type || "stockedProduct",
          isActive: r.is_active !== false,
          remarks: r.remarks || "",
          trackSerials: !!r.track_serials
        };
        if (c?.inflow_id) body.categoryId = c.inflow_id;
        if (cur?.timestamp) body.timestamp = cur.timestamp;
        if (!cur && r.uom) body.standardUomName = r.uom;
        chk = [
          [
            "name",
            r.name
          ],
          [
            "sku",
            r.sku || ""
          ]
        ];
        {
          const bcs = await sql`select barcode from app.product_barcodes where product_id=${r.id} order by line_num`;
          const prev = cur?.productBarcodes || [];
          const same = prev.map((x)=>x.barcode).join("|") === bcs.map((x)=>x.barcode).join("|");
          if (!same) {
            body.productBarcodes = bcs.map((x, i)=>{
              const o = prev.find((y)=>y.barcode === x.barcode);
              return {
                productBarcodeId: o?.productBarcodeId || uuid(),
                barcode: x.barcode,
                lineNum: i
              };
            });
            body.__bc = bcs.map((x)=>x.barcode).join("|");
          }
        }
      }
      const bcWant = body.__bc;
      delete body.__bc;
      const resp = await inflow("PUT", path, body);
      const rb = await inflow("GET", `${path}/${iid}${bcWant != null ? "?include=productBarcodes" : ""}`);
      if (bcWant != null) {
        const got = (rb.productBarcodes || []).sort((a, b2)=>(a.lineNum || 0) - (b2.lineNum || 0)).map((x)=>x.barcode).join("|");
        if (got !== bcWant) throw new Error(`relectura: códigos de barras inFlow «${got}» ≠ Minecore «${bcWant}»`);
      }
      for (const [k, v] of chk){
        const g = k === "custom1" ? rb.customFields?.custom1 : rb[k];
        if (String(g ?? "") !== String(v ?? "")) throw new Error(`relectura: ${k} inFlow «${g}» ≠ Minecore «${v}»`);
      }
      await sql.unsafe(`update app.${tabla} set inflow_id=$2, sync_status='sincronizado', sync_error=null where id=$1`, [
        r.id,
        iid
      ]);
      return {
        req: body,
        resp: {
          timestamp: resp?.timestamp
        },
        rb: {
          name: rb.name,
          timestamp: rb.timestamp
        }
      };
    } catch (e) {
      await sql.unsafe(`update app.${tabla} set sync_status='error', sync_error=$2 where id=$1`, [
        r.id,
        String(e?.message || e).slice(0, 500)
      ]);
      throw e;
    }
  }
  async function inventario(j) {
    if (/^upsert(Customer|Vendor|Product)$/.test(j.op)) return await maestro(j);
    if (j.op === "syncVendorItems") {
      const [p] = await sql`select coalesce(inflow_id, id) iid from app.products where id=${j.entity_id}`;
      if (!p) throw new Error("producto no existe");
      const want = await sql`select inflow_id, vendor_inflow_id, vendor_item_code, cost::text cost, lead_time_days from app.product_vendors where product_id=${j.entity_id} order by vendor_inflow_id`;
      const cur = await inflow("GET", `/products/${p.iid}?include=vendorItems`);
      const vi = want.map((w)=>{
        const o = (cur.vendorItems || []).find((x)=>x.vendorId === w.vendor_inflow_id);
        return {
          ...o || {},
          vendorItemId: o?.vendorItemId || w.inflow_id,
          vendorId: w.vendor_inflow_id,
          vendorItemCode: w.vendor_item_code || "",
          cost: w.cost ?? "0",
          leadTimeDays: w.lead_time_days ?? null
        };
      });
      await inflow("PUT", "/products", {
        productId: p.iid,
        timestamp: cur.timestamp,
        vendorItems: vi
      });
      const rb = await inflow("GET", `/products/${p.iid}?include=vendorItems`);
      const k = (x)=>[
          x.vendorId,
          x.vendorItemCode || "",
          Number(x.cost || 0).toFixed(4)
        ].join("~");
      const got = (rb.vendorItems || []).map(k).sort().join("|"), exp = vi.map(k).sort().join("|");
      if (got !== exp) throw new Error(`relectura: proveedores inFlow «${got}» ≠ Minecore «${exp}»`);
      for (const x of rb.vendorItems || [])await sql`update app.product_vendors set inflow_id=${x.vendorItemId} where product_id=${j.entity_id} and vendor_inflow_id=${x.vendorId} and inflow_id is distinct from ${x.vendorItemId}`;
      return {
        vendorItems: (rb.vendorItems || []).length
      };
    }
    if (j.op === "relinkVendor") {
      const pl = j.payload || {};
      const pid = pl.product_inflow_id;
      const M = pl.map || {};
      const cur = await inflow("GET", `/products/${pid}?include=vendorItems,reorderSettings`);
      const ya = new Set((cur.vendorItems || []).map((x)=>x.vendorId).filter((v)=>!(v in M)));
      const vi = (cur.vendorItems || []).filter((x)=>!(x.vendorId in M) || M[x.vendorId] && !ya.has(M[x.vendorId])).map((x)=>x.vendorId in M ? {
          ...x,
          vendorId: M[x.vendorId]
        } : x);
      const rs = (cur.reorderSettings || []).map((x)=>x.vendorId in M ? M[x.vendorId] ? {
          ...x,
          vendorId: M[x.vendorId]
        } : {
          ...x,
          vendorId: null,
          enableReordering: false
        } : x);
      await inflow("PUT", "/products", {
        productId: pid,
        timestamp: cur.timestamp,
        vendorItems: vi,
        reorderSettings: rs
      });
      const rb = await inflow("GET", `/products/${pid}?include=vendorItems,reorderSettings`);
      const quedan = [
        ...rb.vendorItems || [],
        ...rb.reorderSettings || []
      ].filter((x)=>x.vendorId && x.vendorId in M).length;
      if (quedan) throw new Error("relectura: siguen " + quedan + " vínculos al proveedor viejo");
      return {
        vendorItems: (rb.vendorItems || []).map((x)=>x.vendorId),
        reorder: (rb.reorderSettings || []).map((x)=>[
            x.vendorId,
            x.enableReordering
          ])
      };
    }
    if (/^delete(Customer|Vendor|Product)$/.test(j.op)) {
      const k = j.op.slice(6), path = {
        Customer: "/customers",
        Vendor: "/vendors",
        Product: "/products"
      }[k], idf = {
        Customer: "customerId",
        Vendor: "vendorId",
        Product: "productId"
      }[k];
      const iid = j.payload?.inflow_id;
      if (!iid) throw new Error("falta inflow_id");
      try {
        await inflow("DELETE", `${path}/${iid}`);
        let sigue = true;
        try {
          await inflow("GET", `${path}/${iid}`);
        } catch (_) {
          sigue = false;
        }
        if (!sigue) return {
          borrado_inflow: true
        };
      } catch (e) {
        var errDel = String(e?.message || e).slice(0, 300);
      }
      const cur = await inflow("GET", `${path}/${iid}`);
      await inflow("PUT", path, {
        [idf]: iid,
        name: cur.name,
        isActive: false,
        timestamp: cur.timestamp
      });
      const rb = await inflow("GET", `${path}/${iid}`);
      if (rb.isActive !== false) throw new Error("relectura: sigue activo en inFlow");
      // @ts-ignore
      return {
        borrado_inflow: false,
        desactivado: true,
        delete_error: typeof errDel === "string" ? errDel : "DELETE aceptado pero el registro sigue"
      };
    }
    const [p] = await sql`select id, inflow_id from app.products where id=${j.entity_id}`;
    if (!productoOk(p?.inflow_id || null)) return {
      omitido: "producto fuera de VENTAS_EMISOR_PRODUCTOS"
    };
    if (j.op === "ubicacionDefault") {
      const b = j.payload || {};
      const sub = String(b.sublocation || "").trim().toUpperCase() || null;
      const [l] = await sql`select inflow_id from app.locations where id=${b.location_id || null}`;
      if (!l) throw new Error("bodega requerida");
      const cur = await inflow("GET", `/products/${p.inflow_id}?include=reorderSettings`);
      const rs = (cur.reorderSettings || []).map((x)=>({
          reorderSettingsId: x.reorderSettingsId,
          locationId: x.locationId,
          defaultSublocation: x.defaultSublocation,
          timestamp: x.timestamp
        }));
      const k = rs.find((x)=>x.locationId === l.inflow_id);
      if (k) k.defaultSublocation = sub;
      else rs.push({
        reorderSettingsId: uuid(),
        locationId: l.inflow_id,
        defaultSublocation: sub
      });
      const body = {
        productId: p.inflow_id,
        timestamp: cur.timestamp,
        reorderSettings: rs
      };
      const resp = await inflow("PUT", "/products", body);
      const rb = await inflow("GET", `/products/${p.inflow_id}?include=reorderSettings`);
      const got = (rb.reorderSettings || []).find((x)=>x.locationId === l.inflow_id);
      if ((got?.defaultSublocation || null) !== sub) throw new Error(`relectura: inFlow tiene «${got?.defaultSublocation}» y Minecore «${sub}»`);
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          defaultSublocation: got?.defaultSublocation,
          settings: rb.reorderSettings.length
        }
      };
    }
    if (j.op === "reubicar") {
      const req = j.inflow_request?.body || {};
      const stid = j.inflow_request?.stockTransferId || uuid();
      const lid = j.inflow_request?.lineId || uuid();
      if (!j.inflow_request?.stockTransferId) await sql`update app.inv_outbox set inflow_request=inflow_request || ${sql.json({
        stockTransferId: stid,
        lineId: lid
      })} where id=${j.id}`;
      const exist = await inflow("GET", `/stock-transfers/${stid}?include=lines`).catch(()=>null);
      let rb = exist;
      if (!exist) {
        const body = {
          stockTransferId: stid,
          fromLocationId: req.fromLocationId,
          toLocationId: req.toLocationId,
          transferDate: new Date().toISOString(),
          remarks: "Reubicación Minecore",
          status: "Completed",
          lines: (req.lines || []).map((x)=>({
              ...x,
              stockTransferLineId: lid
            }))
        };
        await inflow("PUT", "/stock-transfers", body);
        rb = await inflow("GET", `/stock-transfers/${stid}?include=lines`);
      }
      if (!rb || !(rb.lines || []).length || !/complet/i.test(String(rb.status))) throw new Error("relectura: transferencia no completada (" + rb?.status + ")");
      await enviados("outbox_id", j.id);
      return {
        rb: {
          transferNumber: rb.transferNumber,
          status: rb.status,
          lines: rb.lines.length
        }
      };
    }
    return {
      omitido: "operación sin emisor real"
    };
  }
  // ---------- MANUFACTURA ----------
  async function manuf(j) {
    if (j.op === "upsertBom") {
      const pid = j.payload?.product_id;
      const [p] = await sql`select inflow_id from app.products where id=${pid}`;
      if (!productoOk(p?.inflow_id || null, "manuf")) return {
        omitido: "producto fuera de VENTAS_EMISOR_PRODUCTOS"
      };
      const ls = await sql`select child_product_id c, quantity::float q from app.bom_lines where product_id=${pid}`; // estado actual de Supabase
      const cur = await inflow("GET", `/products/${p.inflow_id}?include=itemBoms`);
      const prev = {};
      for (const x of cur.itemBoms || [])prev[x.childProductId] = x;
      const body = {
        productId: p.inflow_id,
        timestamp: cur.timestamp,
        isManufacturable: ls.length > 0,
        itemBoms: ls.map((l)=>({
            itemBomId: prev[l.c]?.itemBomId || uuid(),
            childProductId: l.c,
            quantity: {
              standardQuantity: String(l.q)
            },
            ...prev[l.c] ? {
              timestamp: prev[l.c].timestamp
            } : {}
          }))
      };
      const resp = await inflow("PUT", "/products", body);
      const rb = await inflow("GET", `/products/${p.inflow_id}?include=itemBoms`);
      const okv = (rb.itemBoms || []).length === ls.length && ls.every((l)=>(rb.itemBoms || []).some((x)=>x.childProductId === l.c && Math.abs(Number(x.quantity?.standardQuantity ?? x.quantity) - l.q) < 1e-6));
      if (!okv) throw new Error(`relectura BOM no coincide (inFlow ${rb.itemBoms?.length} / Minecore ${ls.length})`);
      await sql`update app.bom_lines b set inflow_id=x.id from (select (e->>'itemBomId')::uuid id, (e->>'childProductId')::uuid c from jsonb_array_elements(${sql.json(rb.itemBoms)}) e) x where b.product_id=${pid} and b.child_product_id=x.c`;
      return {
        req: body,
        resp: {
          timestamp: resp.timestamp
        },
        rb: {
          itemBoms: rb.itemBoms.length
        }
      };
    }
    const [m] = await sql`select * from app.manufacturing_orders where id=${j.mo_id}`;
    if (!m) throw new Error("OM no existe");
    if (!productoOk(m.finished_product_id, "manuf")) return {
      omitido: "producto fuera de VENTAS_EMISOR_PRODUCTOS"
    };
    const id = m.inflow_id || m.id;
    const get = ()=>inflow("GET", `/manufacturing-orders/${id}?include=lines,pickLines,putLines`).catch((e)=>{
        if (/ 404 /.test(String(e))) return null;
        throw e;
      });
    let cur = await get();
    if (j.op === "cancelMO") {
      if (!cur) return {
        omitido: "no existe en inFlow"
      };
      if (cur.isCancelled !== true) {
        await inflow("PUT", "/manufacturing-orders", {
          manufacturingOrderId: id,
          timestamp: cur.timestamp,
          isCancelled: true
        });
        cur = await get();
      }
      if (cur.isCancelled !== true) throw new Error("inFlow no confirmó la cancelación de la OM");
      await sql`update app.manufacturing_orders set sync_status='synced', inflow_id=${id} where id=${m.id}`;
      await sql`update app.stock_local_moves set status='anulado' where mo_id=${m.id} and status='enviado'`;
      return {
        rb: {
          isCancelled: true,
          status: cur.status
        }
      };
    }
    if (m.estado === "cancelada" && !cur) return {
      omitido: "OM cancelada antes de llegar a inFlow"
    };
    if (m.estado === "cancelada") return {
      omitido: "OM cancelada en Minecore: se envía solo la cancelación"
    };
    const ls = await sql`select l.*, l.quantity::float q from app.mo_lines l where mo_id=${m.id} order by line_num`;
    const topId = cur?.lines?.find((x)=>!x.parentManufacturingOrderLineId)?.manufacturingOrderLineId || m.id;
    const body = {
      manufacturingOrderId: id,
      manufacturingOrderNumber: m.mo_number,
      locationId: m.location_id,
      orderDate: m.order_date,
      dueDate: m.due_date,
      remarks: m.remarks || "",
      extraCosts: (()=>{
        const t = (m.extra_costs || []).reduce((a, x)=>a + (Number(x.cost ?? x.amount) || 0), 0);
        return t > 0 ? t.toFixed(2) : null;
      })(),
      ...cur ? {
        timestamp: cur.timestamp
      } : {},
      lines: [
        {
          manufacturingOrderLineId: topId,
          productId: m.finished_product_id,
          quantity: {
            standardQuantity: String(m.quantity)
          },
          manufacturingOrderLines: ls.map((l)=>({
              manufacturingOrderLineId: l.inflow_id || l.id,
              parentManufacturingOrderLineId: topId,
              productId: l.product_id,
              description: l.description || "",
              quantity: {
                standardQuantity: String(l.q)
              }
            }))
        }
      ]
    };
    if (j.op === "completeMO" || m.estado === "completada") {
      const pk = await sql`select id, product_id, location_id, sublocation, quantity::float q, pick_date from app.mo_picks where mo_id=${m.id}`;
      const pu = await sql`select id, product_id, location_id, sublocation, quantity::float q from app.mo_puts where mo_id=${m.id}`;
      body.pickLines = pk.map((x)=>({
          manufacturingOrderPickLineId: x.id,
          productId: x.product_id,
          locationId: x.location_id,
          sublocation: x.sublocation || "",
          quantity: {
            standardQuantity: String(x.q)
          },
          pickDate: x.pick_date
        }));
      body.putLines = pu.map((x)=>({
          manufacturingOrderPutLineId: x.id,
          productId: x.product_id,
          locationId: x.location_id,
          sublocation: x.sublocation || "",
          quantity: {
            standardQuantity: String(x.q)
          }
        }));
      body.isCompleted = true;
      body.status = "Completed";
      body.completedDate = m.completed_date;
    }
    const resp = await inflow("PUT", "/manufacturing-orders", body);
    const rb = await get();
    const nComp = (rb?.lines || []).reduce((n, x)=>n + (x.parentManufacturingOrderLineId ? 1 : 0) + (x.manufacturingOrderLines || []).length, 0);
    let okv = !!rb && nComp === ls.length;
    if (okv && body.isCompleted) okv = rb.isCompleted === true && (rb.pickLines || []).length === body.pickLines.length && (rb.putLines || []).length === body.putLines.length;
    if (!okv) throw new Error(`relectura OM no coincide (inFlow comp ${nComp}, completada ${rb?.isCompleted}, pick ${rb?.pickLines?.length}, put ${rb?.putLines?.length})`);
    await sql`update app.manufacturing_orders set inflow_id=${id}, sync_status=${body.isCompleted || m.estado === "abierta" ? "synced" : "local"}, mo_number=coalesce(${rb.manufacturingOrderNumber || null}, mo_number) where id=${m.id}`;
    if (body.isCompleted) await enviados("mo_id", m.id);
    return {
      req: body,
      resp: {
        timestamp: resp.timestamp,
        number: resp.manufacturingOrderNumber
      },
      rb: {
        number: rb.manufacturingOrderNumber,
        isCompleted: rb.isCompleted,
        comps: nComp,
        pick: rb.pickLines?.length,
        put: rb.putLines?.length
      }
    };
  }
  // ---------- COMPRAS ----------
  async function compra(j) {
    const [p] = await sql`select p.*, v.inflow_id v_inflow, l.inflow_id l_inflow from app.purchase_orders p left join app.vendors v on v.id=p.vendor_id left join app.locations l on l.id=p.location_id where p.id=${j.po_id}`;
    if (!p) throw new Error("OC no existe");
    if (!clienteOk(p.v_inflow, "compra")) return {
      omitido: "proveedor fuera de VENTAS_EMISOR_CLIENTES_COMPRA"
    };
    const id = p.inflow_id || p.id;
    const get = ()=>inflow("GET", `/purchase-orders/${id}?include=lines,receiveLines,paymentLines,unstockLines`).catch((e)=>{
        if (/ 404 /.test(String(e))) return null;
        throw e;
      });
    let cur = await get();
    if (j.op === "setPONumber") {
      if (!cur) return {
        omitido: "no existe en inFlow"
      };
      const v = String(j.payload?.nuevo || p.order_number);
      await inflow("PUT", "/purchase-orders", {
        purchaseOrderId: id,
        timestamp: cur.timestamp,
        orderNumber: v
      });
      const rb = await get();
      if (String(rb?.orderNumber || "") !== v) throw new Error(`relectura número OC: inFlow «${rb?.orderNumber}» / esperado «${v}»`);
      await sql`update app.purchase_orders set inflow_timestamp=${rb.timestamp}, sync_status='synced', sync_error=null where id=${p.id}`;
      return {
        rb: {
          orderNumber: rb.orderNumber
        }
      };
    }
    if (j.op === "cancelPO" || p.is_cancelled && j.op === "upsertPO") {
      if (!cur) return {
        omitido: "no existe en inFlow"
      };
      if (cur.isCancelled !== true) {
        await inflow("POST", `/purchase-orders/${id}/quick-cancel`);
        cur = await get();
      }
      if (cur.isCancelled !== true) throw new Error("inFlow no confirmó la cancelación de la OC");
      await sql`update app.purchase_orders set inflow_id=${id}, sync_status='synced', sync_error=null, inflow_timestamp=${cur.timestamp} where id=${p.id}`;
      return {
        rb: {
          isCancelled: true,
          orderNumber: cur.orderNumber,
          receive: (cur.receiveLines || []).length
        }
      };
    }
    const ls = await sql`select l.*, l.quantity::float q, l.unit_price::float up, l.discount_pct::float dp from app.po_lines l where purchase_order_id=${p.id} order by line_num`;
    const rc = await sql`select r.*, r.quantity::float q, lo.inflow_id loc from app.po_receive_lines r left join app.locations lo on lo.id=r.location_id where purchase_order_id=${p.id}`;
    const pg = await sql`select *, amount::float a from app.po_payments where purchase_order_id=${p.id}`;
    const dv = await sql`select r.*, r.quantity::float q, lo.inflow_id loc from app.po_return_lines r left join app.locations lo on lo.id=r.location_id where purchase_order_id=${p.id}`; // b296 devoluciones
    const poBorrar = new Set([].concat(...(await sql`select payload from app.po_outbox where po_id=${p.id} and payload ? 'borrar'`).map((r)=>r.payload.borrar || []))); // b274: pagos que un admin eliminó
    const ts = (arr, k, v)=>(arr || []).find((y)=>y[k] === v)?.timestamp;
    const fac = (await sql`select numero from app.po_invoices where purchase_order_id=${p.id} order by slot nulls last, id limit 5`).map((x)=>x.numero);
    const cf = fac.length || j.payload?.motivo === "facturas" ? Object.fromEntries([
      1,
      2,
      3,
      4,
      5
    ].map((i)=>[
        "custom" + i,
        fac[i - 1] || ""
      ])) : null;
    const body = {
      purchaseOrderId: id,
      orderNumber: p.order_number,
      vendorId: p.v_inflow,
      isQuote: p.is_quote,
      orderDate: p.order_date,
      ...p.l_inflow ? {
        locationId: p.l_inflow
      } : {},
      ...p.due_date ? {
        dueDate: p.due_date
      } : {},
      ...p.vendor_order_number ? {
        vendorOrderNumber: p.vendor_order_number
      } : {},
      orderRemarks: p.order_remarks || "",
      ...cf ? {
        customFields: {
          ...cur?.customFields || {},
          ...cf
        }
      } : {},
      /* r536: enviar las facturas (custom1-5) que la relectura exige; antes solo se comparaban y un espacio/valor distinto en inFlow dejaba el pago sin espejo */ ...cur ? {
        timestamp: cur.timestamp
      } : {},
      ...p.freight != null ? {
        freight: Number(p.freight).toFixed(2)
      } : {},
      ...p.non_vendor_costs ? {
        nonVendorCosts: {
          value: Number(p.non_vendor_costs.value || 0).toFixed(5),
          isPercent: !!p.non_vendor_costs.isPercent
        }
      } : {},
      lines: ls.map((l)=>({
          purchaseOrderLineId: l.inflow_id || l.id,
          productId: l.product_id,
          description: l.description || undefined,
          quantity: {
            standardQuantity: String(l.q)
          },
          unitPrice: l.up.toFixed(4),
          ...l.dp > 0 ? {
            discount: {
              value: l.dp.toFixed(2),
              isPercent: true
            }
          } : {},
          ...cur ? {
            timestamp: ts(cur.lines, "purchaseOrderLineId", l.inflow_id || l.id)
          } : {}
        })),
      receiveLines: rc.map((r)=>({
          purchaseOrderReceiveLineId: r.inflow_id || r.id,
          productId: r.product_id,
          quantity: {
            standardQuantity: String(r.q),
            serialNumbers: r.serials || []
          },
          locationId: r.loc,
          sublocation: r.sublocation || "",
          receiveDate: r.receive_date,
          ...cur ? {
            timestamp: ts(cur.receiveLines, "purchaseOrderReceiveLineId", r.inflow_id || r.id)
          } : {}
        })),
      ...dv.length || (cur?.unstockLines || []).length ? {
        unstockLines: dv.map((r)=>({
            purchaseOrderUnstockLineId: r.inflow_id || r.id,
            productId: r.product_id,
            quantity: {
              standardQuantity: String(r.q),
              serialNumbers: []
            },
            locationId: r.loc,
            sublocation: r.sublocation || "",
            unstockDate: new Date(r.return_date).toISOString(),
            ...cur ? {
              timestamp: ts(cur.unstockLines, "purchaseOrderUnstockLineId", r.inflow_id || r.id)
            } : {}
          }))
      } : {},
      paymentLines: [
        ...(cur?.paymentLines || []).filter((x)=>!pg.some((y)=>(y.inflow_id || y.id) === x.purchaseOrderPaymentHistoryLineId) && !poBorrar.has(x.purchaseOrderPaymentHistoryLineId)),
        ...pg.map((x)=>({
            purchaseOrderPaymentHistoryLineId: x.inflow_id || x.id,
            amount: Math.abs(r2(x.a)).toFixed(2),
            datePaid: new Date(x.date_paid).toISOString(),
            paymentType: x.a < 0 ? "Refund" : "Payment",
            paymentMethod: x.payment_method || "",
            referenceNumber: x.reference_number || "",
            remarks: x.remarks || "",
            ...cur ? {
              timestamp: ts(cur.paymentLines, "purchaseOrderPaymentHistoryLineId", x.inflow_id || x.id)
            } : {}
          }))
      ]
    };
    if (!body.vendorId) throw new Error("proveedor sin vínculo a inFlow");
    const resp = await inflow("PUT", "/purchase-orders", body);
    const rb = await get();
    const has = (arr, k, ids)=>ids.every((x)=>(arr || []).some((y)=>y[k] === x));
    const paid = r2(pg.reduce((a, x)=>a + x.a, 0));
    const st = r2((rb?.lines || []).reduce((a, l)=>a + Number(l.subTotal || 0), 0));
    const okv = !!rb && (rb.lines || []).length === ls.length && Math.abs(st - r2(p.subtotal)) <= MC_TOL + 1e-9 && (rb.receiveLines || []).length === rc.length && has(rb.receiveLines, "purchaseOrderReceiveLineId", body.receiveLines.map((x)=>x.purchaseOrderReceiveLineId)) && Math.abs(r2(rb.amountPaid) - paid) <= 0.01 && (!cf || [
      1,
      2,
      3,
      4,
      5
    ].every((i)=>String(rb.customFields?.["custom" + i] || "").trim() === String(cf["custom" + i] || "").trim()));
    const okU = !body.unstockLines || (rb?.unstockLines || []).length === body.unstockLines.length && has(rb.unstockLines, "purchaseOrderUnstockLineId", body.unstockLines.map((x)=>x.purchaseOrderUnstockLineId));
    if (okv && !okU) throw new Error(`relectura OC: devoluciones no coinciden (inFlow ${rb?.unstockLines?.length}, Minecore ${body.unstockLines.length})`);
    if (!okv) throw new Error(`relectura OC no coincide (inFlow líneas ${rb?.lines?.length} subtotal ${st} recibido ${rb?.receiveLines?.length} pagado ${rb?.amountPaid} facturas ${JSON.stringify(rb?.customFields || {})}; Minecore ${ls.length}/${r2(p.subtotal)}/${rc.length}/${paid})`);
    await sql.begin(async (t)=>{
      for (const l of body.lines)await t`update app.po_lines set inflow_id=${l.purchaseOrderLineId}::uuid where id=${l.purchaseOrderLineId}::uuid`;
      for (const r of body.receiveLines)await t`update app.po_receive_lines set inflow_id=${r.purchaseOrderReceiveLineId}::uuid where id=${r.purchaseOrderReceiveLineId}::uuid`;
      for (const x of pg)await t`update app.po_payments set inflow_id=${x.inflow_id || x.id} where id=${x.id}`;
      for (const r of body.unstockLines || [])await t`update app.po_return_lines set inflow_id=${r.purchaseOrderUnstockLineId}::uuid where id=${r.purchaseOrderUnstockLineId}::uuid`;
      // impuestos y total los calcula el esquema de impuestos del proveedor en inFlow
      await t`update app.purchase_orders set inflow_id=${id}, order_number=coalesce(${rb.orderNumber || null},order_number), tax1=${Number(rb.tax1) || 0}, total=${Number(rb.total) || 0},
        balance=case when abs(${Number(rb.total) || 0}-amount_paid)<=0.05 and amount_paid<>0 then 0 else round(${Number(rb.total) || 0}-amount_paid,2) end, sync_status='synced', sync_error=null, inflow_timestamp=${rb.timestamp} where id=${p.id}`;
    });
    await sql`update app.stock_local_moves set status='enviado', sent_at=now() where status='pendiente' and po_id=${p.id}`;
    return {
      req: {
        lines: body.lines.length,
        receive: body.receiveLines.length,
        pagos: body.paymentLines.length
      },
      resp: {
        timestamp: resp.timestamp
      },
      rb: {
        orderNumber: rb.orderNumber,
        lines: rb.lines.length,
        subtotal: st,
        total: rb.total,
        receive: rb.receiveLines.length,
        inventoryStatus: rb.inventoryStatus,
        amountPaid: rb.amountPaid,
        paymentStatus: rb.paymentStatus
      }
    };
  }
  // ---------- STOCK (transferencias / ajustes; el conteo se espeja como ajuste) ----------
  async function stockDoc(j) {
    const [d] = await sql`select d.*, l.inflow_id l_in, l2.inflow_id l2_in, (select r.inflow_id from app.adjustment_reasons r where r.id=d.reason_id) r_in from app.inv_docs d left join app.locations l on l.id=d.location_id left join app.locations l2 on l2.id=d.to_location_id where d.id=${j.doc_id}`;
    if (!d) throw new Error("documento no existe");
    const ls = await sql`select x.*, x.quantity::float q from app.inv_doc_lines x where doc_id=${d.id} order by line_num`;
    if (ls.some((x)=>!productoOk(x.product_id, "stock"))) return {
      omitido: "producto fuera de VENTAS_EMISOR_PRODUCTOS_STOCK"
    };
    const id = d.inflow_id || d.id;
    const path = d.tipo === "transfer" ? "/stock-transfers" : "/stock-adjustments";
    const get = ()=>inflow("GET", `${path}/${id}?include=lines`).catch((e)=>{
        if (/ 404 /.test(String(e))) return null;
        throw e;
      });
    let cur = await get();
    // r568c: devolución por cancelación ya hecha por quick-cancel en inFlow ⇒ no mandar el ajuste (evita doble devolución)
    if (!cur && j.op === "upsertAdjust" && d.tipo === "ajuste" && d.estado !== "cancelado") {
      const g = await devYaEnInflow(sql, inflow, d, ls);
      if (g) return {
        omitido: g
      };
    }
    if (j.op === "cancelStockDoc" || d.estado === "cancelado") {
      if (!cur) return {
        omitido: "no existe en inFlow"
      };
      if (cur.isCancelled !== true) {
        await inflow("PUT", path, {
          [d.tipo === "transfer" ? "stockTransferId" : "stockAdjustmentId"]: id,
          timestamp: cur.timestamp,
          isCancelled: true
        });
        cur = await get();
      }
      if (cur.isCancelled !== true) throw new Error("inFlow no confirmó la cancelación");
      await sql`update app.inv_docs set sync_status='synced', sync_error=null, inflow_id=${id} where id=${d.id}`;
      return {
        rb: {
          isCancelled: true,
          number: cur.transferNumber || cur.adjustmentNumber
        }
      };
    }
    const quiere = d.tipo === "transfer" ? d.estado === "en_transito" ? "InTransit" : d.estado === "borrador" ? "Open" : "Completed" : "";
    const stOk = (x)=>quiere === "InTransit" ? /transit/i.test(String(x)) : quiere === "Open" ? /open/i.test(String(x)) : /complet/i.test(String(x));
    if (cur && d.tipo === "transfer" && !stOk(cur.status)) {
      const rbody = {
        stockTransferId: id,
        timestamp: cur.timestamp,
        status: quiere,
        ...quiere === "Completed" ? {
          receivedDate: new Date(d.completed_at || Date.now()).toISOString()
        } : {
          receivedDate: null
        },
        ...quiere === "Open" ? {
          sentDate: null
        } : {
          sentDate: new Date(d.sent_at || d.created_at).toISOString()
        },
        lines: ls.map((x)=>({
            stockTransferLineId: x.inflow_id || x.id,
            productId: x.product_id,
            quantity: {
              standardQuantity: String(x.q)
            },
            fromSublocation: x.from_sub || "",
            toSublocation: x.to_sub || ""
          }))
      };
      await inflow("PUT", path, rbody);
      cur = await get();
      j.inflow_request = rbody;
    } else if (cur) {
      if (!(cur.lines || []).length) throw new Error("existe en inFlow sin líneas");
      // b362: si Minecore renumeró el documento, el número se propaga a inFlow
      const numK = d.tipo === "transfer" ? "transferNumber" : "adjustmentNumber";
      if (d.number && cur[numK] !== d.number) {
        await inflow("PUT", path, {
          [d.tipo === "transfer" ? "stockTransferId" : "stockAdjustmentId"]: id,
          timestamp: cur.timestamp,
          [numK]: d.number
        });
        cur = await get();
        if (cur[numK] !== d.number) throw new Error(`inFlow no aceptó el número ${d.number} (tiene ${cur[numK]})`);
      }
    } else {
      const body = d.tipo === "transfer" ? {
        stockTransferId: id,
        transferNumber: d.number,
        fromLocationId: d.l_in,
        toLocationId: d.l2_in,
        status: quiere,
        transferDate: new Date(d.created_at).toISOString(),
        sentDate: new Date(d.sent_at || d.created_at).toISOString(),
        ...quiere === "Completed" ? {
          receivedDate: new Date(d.completed_at || d.created_at).toISOString()
        } : {},
        remarks: d.remarks || "Transferencia Minecore",
        ...d.cliente ? {
          customFields: {
            custom1: d.tipo_documento || "ACTA DE ENTREGA Y RECEPCIÓN",
            custom2: d.cliente,
            custom3: d.ruc || ""
          }
        } : {},
        lines: ls.map((x)=>({
            stockTransferLineId: x.inflow_id || x.id,
            productId: x.product_id,
            quantity: {
              standardQuantity: String(x.q)
            },
            fromSublocation: x.from_sub || "",
            toSublocation: x.to_sub || ""
          }))
      } : {
        stockAdjustmentId: id,
        adjustmentNumber: d.number,
        locationId: d.l_in,
        ...d.r_in ? {
          adjustmentReasonId: d.r_in
        } : {},
        date: new Date(d.created_at).toISOString(),
        remarks: d.remarks || "Ajuste Minecore",
        lines: ls.map((x)=>({
            stockAdjustmentLineId: x.inflow_id || x.id,
            productId: x.product_id,
            quantity: {
              standardQuantity: String(x.q)
            },
            sublocation: x.from_sub || ""
          }))
      };
      await inflow("PUT", path, body);
      cur = await get();
      j.inflow_request = body;
    }
    const sum = (a)=>mcRound((a || []).reduce((s, x)=>s + Number(x.quantity?.standardQuantity ?? x.quantity ?? 0), 0) * 1e4) / 1e4;
    const okv = !!cur && (cur.lines || []).length === ls.length && Math.abs(sum(cur.lines) - mcRound(ls.reduce((s, x)=>s + x.q, 0) * 1e4) / 1e4) < 1e-6 && (d.tipo !== "transfer" || stOk(cur.status));
    if (!okv) throw new Error(`relectura no coincide (inFlow ${cur?.lines?.length} líneas, suma ${sum(cur?.lines)}, ${cur?.status || ""}; Minecore ${ls.length})`);
    await sql`update app.inv_docs set inflow_id=${id}, sync_status='synced', sync_error=null where id=${d.id}`;
    await sql`update app.inv_doc_lines x set inflow_id=x.id where doc_id=${d.id} and inflow_id is null`;
    await sql`update app.stock_local_moves set status='enviado', sent_at=now() where status='pendiente' and doc_id=${d.id}`;
    return {
      req: j.inflow_request || null,
      rb: {
        number: cur.transferNumber || cur.adjustmentNumber,
        lines: cur.lines.length,
        status: cur.status
      }
    };
  }
  async function procesar(tabla, ent, fn, limit) {
    const out = [];
    const jobs = await sql.unsafe(`select o.id from app.${tabla} o where o.status in ('pendiente','error') and o.attempts<6 and (o.next_at is null or o.next_at<=now())
      and not exists (select 1 from app.${tabla} p where p.${ent} is not distinct from o.${ent} and p.id<o.id and p.status in ('pendiente','error','enviando','fallido') and o.${ent} is not null)
      order by o.id limit ${limit}`);
    for (const { id } of jobs){
      const j = await tomar(tabla, id);
      if (!j) continue;
      if (!moduloOn(j.op)) {
        await sql.unsafe(`update app.${tabla} set status='pendiente', attempts=greatest(attempts-1,0) where id=$1`, [
          j.id
        ]);
        continue;
      }
      try {
        const r = await fn(j);
        if (r?.omitido) {
          await omitir(tabla, j, r.omitido);
          out.push({
            tabla,
            id: j.id,
            op: j.op,
            omitido: r.omitido
          });
          continue;
        }
        await ok(tabla, j, r);
        // r565: recepción de OC (manual o de costeo) verificada en inFlow ⇒ refrescar espejo inFlow de esos productos + comparar + Aviso si no cuadra
        if (tabla === "po_outbox" && j.op === "upsertPO" && j.payload?.motivo === "recibir" && d.recepcionEspejo) {
          try {
            const pids = [
              ...new Set((j.payload?.lineas || []).map((x)=>x.product_id).filter(Boolean))
            ];
            await d.recepcionEspejo(sql, (path, params = {})=>inflow("GET", path + (params.include ? "?include=" + params.include : "")), j.po_id, {
              product_ids: pids.length ? pids : undefined
            });
          } catch (e) {
            console.error("recepcionEspejo", String(e).slice(0, 300));
          }
        }
        if (r.pull) {
          const [mas] = tabla === "so_outbox" ? await sql`select 1 from app.so_outbox where sales_order_id=${j.sales_order_id} and id>${j.id} and status not in ('verificado','cancelado','simulado','omitido') limit 1` : [];
          if (!mas) {
            try {
              await d.pullOrder(sql, r.pull);
            } catch (_) {}
          }
        }
        out.push({
          tabla,
          id: j.id,
          op: j.op,
          ok: true,
          rb: r.rb
        });
      } catch (e) {
        const msg = await fallo(tabla, j, e);
        if (tabla === "so_outbox") await sql`update app.sales_orders set sync_status='error', sync_error=${msg.slice(0, 300)} where id=${j.sales_order_id}`;
        out.push({
          tabla,
          id: j.id,
          op: j.op,
          ok: false,
          error: msg.slice(0, 300)
        });
      }
    }
    return out;
  }
  return {
    async run (limit = 10) {
      // destrabar trabajos que quedaron 'enviando' por un corte (más de 10 min)
      for (const t of [
        "so_outbox",
        "inv_outbox",
        "mo_outbox",
        "po_outbox",
        "stk_outbox"
      ])await sql.unsafe(`update app.${t} set status='error', error=coalesce(error,'')||' [destrabado]' where status='enviando' and taken_at < now() - interval '10 minutes'`);
      return [
        ...await procesar("so_outbox", "sales_order_id", ventas, limit),
        ...await procesar("inv_outbox", "entity_id", inventario, limit),
        ...await procesar("mo_outbox", "mo_id", manuf, limit),
        ...await procesar("po_outbox", "po_id", compra, limit),
        ...await procesar("stk_outbox", "doc_id", stockDoc, limit)
      ];
    }
  };
}
