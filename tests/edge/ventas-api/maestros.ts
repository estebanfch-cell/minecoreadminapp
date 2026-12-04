// maestros.ts — b276: Clientes, Proveedores y Productos nacen en Supabase (original); inFlow es espejo vía app.inv_outbox
// (ops upsertCustomer / upsertVendor / upsertProduct, mismo UUID como ID de inFlow ⇒ reintentar no duplica; relectura y verificación).
import { moduloOn } from "./emisor.ts";
import { inflowOffSync } from "./corte.ts"; // b550
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const T = (x, n = 300)=>{
  const s = String(x ?? "").trim();
  return s ? s.slice(0, n) : null;
};
const RUC = (x)=>{
  const s = String(x || "").replace(/\D/g, "");
  if (s && !(s.length === 10 || s.length === 13)) throw new Error("La cédula/RUC debe tener 10 o 13 dígitos");
  return s || null;
};
const NUM = (x, lo, hi)=>x === "" || x == null || isNaN(Number(x)) ? null : Math.min(hi, Math.max(lo, Number(x)));
const HAS = (b, k)=>Object.prototype.hasOwnProperty.call(b, k);
export async function maestros(op, b, sql, actor) {
  // b368-costo-prov: calcular (prod_catalogos {costo_prov}) / guardar (prod_save {costo_prov}) costo provisional
  if ((op === "prod_catalogos" || op === "prod_save") && b.costo_prov) {
    if (!b.permisos?.costos) throw new Error("Solo administración puede ver o cambiar costos");
    const c = b.costo_prov, pid = /^[0-9a-f-]{36}$/i.test(String(c.product_id || "")) ? String(c.product_id) : null;
    const vd = /^[0-9a-f-]{36}$/i.test(String(c.vendor_id || "")) ? String(c.vendor_id) : null;
    const pr = Number(c.precio);
    if (!pid) throw new Error("Producto inválido");
    if (op === "prod_catalogos") {
      if (!(pr > 0)) {
        const [r] = await sql`select app.costo_prov_calc(${pid}::uuid, 0, ${vd}::uuid) r`;
        return {
          costo_prov: r.r
        };
      }
      const [r] = await sql`select app.costo_prov_calc(${pid}::uuid, ${pr}, ${vd}::uuid) r`;
      return {
        costo_prov: r.r
      };
    }
    if (!(pr > 0)) throw new Error("Precio del proveedor inválido");
    const [r] = await sql`select app.costo_prov_aplicar(${pid}::uuid, ${pr}, ${String(actor || "")}, ${vd}::uuid) r`;
    return {
      costo_prov: r.r
    };
  }
  // b516: costo manual (admin con costos) — libro de costo (cost_adj) + historial con motivo. inFlow: su API no permite escribir el costo; no se copia.
  if (op === "prod_save" && b.costo_manual) {
    if (!b.permisos?.costos) throw new Error("Solo administración puede cambiar costos");
    const c = b.costo_manual, pid = /^[0-9a-f-]{36}$/i.test(String(c.product_id || "")) ? String(c.product_id) : null;
    if (!pid) throw new Error("Producto inválido");
    const v = Number(c.costo);
    if (!(v >= 0) || String(c.costo ?? "") === "") throw new Error("Costo inválido");
    if (String(c.motivo || "").trim().length < 3) throw new Error("El motivo es obligatorio");
    const [r] = await sql`select app.costo_manual_aplicar(${pid}::uuid, ${v}, ${String(c.motivo).trim()}, ${String(actor || "")}) r`;
    return {
      costo_manual: r.r,
      nota: "Costo guardado en Minecore."
    };
  }
  // b516: proveedores del producto editables (Supabase primero, auditoría) + espejo inFlow vendorItems por outbox (syncVendorItems, idempotente).
  if (op === "prod_save" && b.proveedores_prod) {
    if (!b.permisos?.costos) throw new Error("Solo administración puede cambiar proveedores del producto");
    const c = b.proveedores_prod, pid = /^[0-9a-f-]{36}$/i.test(String(c.product_id || "")) ? String(c.product_id) : null;
    if (!pid) throw new Error("Producto inválido");
    const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
    const L = (Array.isArray(c.lineas) ? c.lineas : []).map((x)=>({
        vendor_id: U(x.vendor_id),
        codigo: String(x.codigo ?? "").slice(0, 120),
        costo: x.costo === "" || x.costo == null ? null : Number(x.costo)
      }));
    if (L.some((x)=>!x.vendor_id)) throw new Error("Proveedor inválido");
    if (L.some((x)=>x.costo != null && !(x.costo >= 0))) throw new Error("Costo inválido");
    const [r] = await sql`select app.prod_vendors_guardar(${pid}::uuid, ${sql.json(L)}, ${U(c.default_vendor)}::uuid, ${String(actor || "")}) r`;
    let ob = null;
    if (r.r?.cambio) {
      const on = moduloOn("syncVendorItems");
      const [o] = await sql`insert into app.inv_outbox(actor, op, entity_id, payload, status, mode) values (${actor}, 'syncVendorItems', ${pid}::uuid, ${sql.json({
        tabla: "product_vendors"
      })}, ${on ? "pendiente" : "simulado"}, ${on ? "real" : "prueba"}) returning id, status`;
      ob = o;
    }
    return {
      proveedores_prod: r.r,
      outbox: ob
    };
  }
  if (!/^(cli|vnd|prod)_/.test(op)) return null;
  const encolar = async (kind, id, tabla)=>{
    const on = moduloOn(kind);
    const [o] = await sql`insert into app.inv_outbox(actor, op, entity_id, payload, status, mode) values (${actor}, ${kind}, ${id}::uuid, ${sql.json({
      tabla
    })}, ${on ? "pendiente" : "simulado"}, ${on ? "real" : "prueba"}) returning id`;
    await sql.unsafe(`update app.${tabla} set sync_status=$2 where id=$1`, [
      id,
      on ? "pendiente" : "local"
    ]);
    return o.id;
  };
  const q = "%" + String(b.q || "").trim() + "%";
  const cola = (id)=>sql`select id, op, status, error, created_at from app.inv_outbox where entity_id=${id} order by id desc limit 5`;
  // b333: Eliminar por completo (como inFlow). Solo administración; solo si no hay órdenes, pagos ni historial; si no, se sugiere Archivar.
  if (/^(cli|vnd|prod)_save$/.test(op) && b.borrar) {
    if (!b.permisos?.costos) throw new Error("Solo administración puede eliminar");
    const tabla = {
      cli: "customers",
      vnd: "vendors",
      prod: "products"
    }[op.split("_")[0]];
    const id = U(b.id);
    if (!id) throw new Error("Falta el id");
    const [r] = await sql.unsafe(`select id, name, inflow_id from app.${tabla} where id=$1`, [
      id
    ]);
    if (!r) throw new Error("No existe");
    const fks = await sql`select conrelid::regclass::text tbl, a.attname col from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
      where c.contype='f' and c.confrelid=${"app." + tabla}::regclass and c.confdeltype<>'c'`;
    const usos = [];
    for (const f of fks){
      const extra = f.tbl === "app.stock_levels" ? " and quantity<>0" : "";
      const [n] = await sql.unsafe(`select count(*)::int n from ${f.tbl} where ${f.col}=$1${extra}`, [
        id
      ]);
      if (n.n) usos.push(f.tbl.replace("app.", "") + " (" + n.n + ")");
    }
    // referencias sin llave foránea: cobros/pagos/archivos/outbox vinculados
    if (usos.length) throw new Error("No se puede eliminar «" + r.name + "»: tiene historial (" + usos.join(", ") + "). Usa Archivar: deja de aparecer en listas y buscadores, sin perder el historial.");
    if (!inflowOffSync() && r.inflow_id && !(b.tambien_inflow && tabla !== "products")) throw new Error("«" + r.name + "» también existe en inFlow. Hasta el corte, usa Archivar (se desactiva también en inFlow); eliminarlo solo aquí haría que vuelva con la próxima sincronización.");
    await sql.begin(async (t)=>{
      await t`insert into app.maestro_borrados(tabla, entity_id, nombre, actor, fila) values (${tabla}, ${id}, ${r.name}, ${actor}, (select to_jsonb(x) from app.${t(tabla)} x where x.id=${id}))`;
      if (tabla === "products") await t`delete from app.stock_levels where product_id=${id} and quantity=0`;
      await t`delete from app.inv_outbox where entity_id=${id} and status in ('simulado','pendiente') and op not like 'delete%'`;
      if (r.inflow_id) {
        await t`insert into app.sync_tombstones(entity, inflow_id, nombre, actor) values (${tabla}, ${r.inflow_id}, ${r.name}, ${actor}) on conflict do nothing`;
        const kind = {
          customers: "deleteCustomer",
          vendors: "deleteVendor",
          products: "deleteProduct"
        }[tabla];
        await t`insert into app.inv_outbox(actor, op, entity_id, payload, status, mode) values (${actor}, ${kind}, ${id}::uuid, ${t.json({
          tabla,
          inflow_id: r.inflow_id,
          nombre: r.name
        })}, 'pendiente', 'real')`;
        await t.unsafe(`delete from inflow.${tabla === "customers" ? "customer_addresses where customer_id_parent=$1" : "vendor_addresses where vendor_id_parent=$1"}`, [
          r.inflow_id
        ]);
        await t.unsafe(`delete from inflow.${tabla} where inflow_id=$1`, [
          r.inflow_id
        ]);
      }
      await t.unsafe(`delete from app.${tabla} where id=$1`, [
        id
      ]);
    });
    return {
      borrado: true,
      nombre: r.name
    };
  }
  // ---------- CLIENTES ----------
  if (op === "cli_list") return {
    clientes: await sql`select c.id, c.name, c.ruc, c.email, c.phone, c.contact_name, c.credit_days, c.discount::float, c.is_active, c.sync_status, c.kyc_estado, c.inflow_id is not null en_inflow,
      (select coalesce(round(sum(x.sal),2),0)::float from (select round(s.total::numeric - coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id),0),2) sal
         from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id where s.customer_id=c.id and not s.is_quote and not s.is_cancelled and s.is_invoiced
           and coalesce(i.numero_sri, s.factura_sri, '') !~ '^\s*-?\s*$') x where x.sal > 0.05) saldo, (c.name ilike '%rumi%') judicial,
      (select count(*)::int from app.sales_orders s where s.customer_id=c.id and not s.is_quote) ovs
    from app.customers c where app.mc_tokens_in(concat_ws(' ', c.name, c.ruc, c.email), ${String(b.q || "").trim()}) /* r521 palabra completa AND */ order by c.is_active desc, c.name limit ${Math.min(+b.limit || 300, 500)}`
  };
  if (op === "cli_get") {
    const [c] = await sql`select c.*, c.discount::float from app.customers c where c.id=${U(b.id)}`;
    if (!c) throw new Error("Cliente no existe");
    const dir = await sql`select id, name, address from app.customer_addresses where customer_id=${c.id}`;
    const contactos = await sql`select id, name, email, phone, role, is_primary from app.customer_contacts where customer_id=${c.id} order by is_primary desc nulls last, name`;
    const [res] = await sql`select count(*) filter (where not is_quote and not coalesce(is_cancelled,false))::int ovs, count(*) filter (where is_quote and not coalesce(is_cancelled,false))::int cots,
        coalesce(sum(total) filter (where not is_quote and not coalesce(is_cancelled,false) and order_date>=date_trunc('year',now())),0)::float ventas_anio,
        coalesce(sum(total) filter (where not is_quote and not coalesce(is_cancelled,false)),0)::float ventas_total,
        coalesce(sum(balance) filter (where is_invoiced and not coalesce(is_cancelled,false) and balance>0.005),0)::float saldo,
        coalesce(-sum(total - coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=sales_orders.id),0)) filter (where not is_quote and not coalesce(is_cancelled,false) and total - coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=sales_orders.id),0) < -0.005),0)::float saldo_favor, -- b297
        coalesce(sum(balance) filter (where is_invoiced and not coalesce(is_cancelled,false) and balance>0.005 and due_date<current_date),0)::float vencido,
        max(order_date) filter (where not is_quote and not coalesce(is_cancelled,false))::text ultima
      from app.sales_orders where customer_id=${c.id}`;
    const ordenes = await sql`select id, order_number, is_quote, estado, order_date::text fecha, total::float, balance::float, factura_sri, due_date::text vence, is_cancelled from app.sales_orders where customer_id=${c.id} order by app.mc_fdoc(order_date) desc nulls last, app.mc_ndoc(order_number) desc, order_number desc limit 25`;
    const terminos = await sql`select id, name, days_due from app.payment_terms where coalesce(is_active,true) order by days_due nulls first, name`;
    const metodos = (await sql`select name m from app.payment_methods where is_active order by name`).map((x)=>x.m); // b290
    const transportes = (await sql`select name m from app.carriers where is_active order by name`).map((x)=>x.m); // b290
    const esquemas = await sql`select id, name, markup_pct::float markup, is_default from app.price_lists where coalesce(is_active,true) order by markup_pct nulls first, name`;
    return {
      cliente: c,
      direcciones: dir,
      contactos,
      resumen: res,
      ordenes,
      catalogos: {
        terminos,
        metodos,
        transportes,
        esquemas
      },
      cola: await cola(c.id)
    };
  }
  if (op === "cli_catalogos") {
    const terminos = await sql`select id, name, days_due from app.payment_terms where coalesce(is_active,true) order by days_due nulls first, name`;
    return {
      terminos
    };
  }
  if (op === "cli_save") {
    const name = T(b.name, 160);
    if (!name) throw new Error("El nombre es obligatorio");
    const id = U(b.id);
    const ruc = RUC(b.ruc);
    const [dup] = await sql`select id from app.customers where lower(trim(name))=lower(${name}) and id is distinct from ${id}::uuid limit 1`;
    if (dup) throw new Error("Ya existe un cliente con ese nombre");
    if (ruc) {
      const [d2] = await sql`select name from app.customers where ruc=${ruc} and id is distinct from ${id}::uuid limit 1`;
      if (d2) throw new Error("Ese RUC ya es del cliente " + d2.name);
    }
    const row = {
      name,
      ruc,
      email: T(b.email, 200),
      phone: T(b.phone, 60),
      contact_name: T(b.contact_name, 120),
      website: T(b.website, 200),
      remarks: T(b.remarks, 4000),
      credit_days: NUM(b.credit_days, 0, 365),
      discount: NUM(b.discount, 0, 100),
      is_active: b.is_active !== false,
      updated_at: new Date()
    };
    if (row.credit_days != null) row.credit_days = Math.round(row.credit_days);
    for (const k of [
      "default_payment_method",
      "default_carrier",
      "default_sales_rep",
      "fax",
      "tax_exempt_number"
    ])if (HAS(b, k)) row[k] = T(b[k], 120);
    if (HAS(b, "pricing_scheme_id")) row.pricing_scheme_id = U(b.pricing_scheme_id);
    if (HAS(b, "payment_terms_id")) {
      row.payment_terms_id = U(b.payment_terms_id);
      if (row.payment_terms_id) {
        const [pt] = await sql`select days_due from app.payment_terms where id=${row.payment_terms_id}`;
        if (!pt) throw new Error("Términos no válidos");
        if (pt.days_due != null) row.credit_days = pt.days_due;
      }
    }
    if (!id && !HAS(b, "is_active")) row.is_active = true;
    if (id) {
      for (const k of Object.keys(row))if (![
        "name",
        "updated_at",
        "credit_days"
      ].includes(k) && !HAS(b, k)) delete row[k];
      if (row.credit_days == null && !HAS(b, "credit_days")) delete row.credit_days;
    } // b281: editar solo toca lo enviado
    let cid = id;
    await sql.begin(async (t)=>{
      if (id) {
        const u = await t`update app.customers set ${t(row)} where id=${id} returning id`;
        if (!u.length) throw new Error("Cliente no existe");
      } else {
        const [c] = await t`insert into app.customers ${t({
          ...row,
          id: crypto.randomUUID(),
          source: "minecore"
        })} returning id`;
        cid = c.id;
      }
      if (Array.isArray(b.contactos)) {
        const keep = [];
        for (const k of b.contactos.slice(0, 50)){
          const nm = T(k.name, 120);
          if (!nm) continue;
          const kid = U(k.id) || crypto.randomUUID();
          keep.push(kid);
          const r = {
            name: nm,
            email: T(k.email, 200),
            phone: T(k.phone, 60),
            role: T(k.role, 80),
            is_primary: !!k.is_primary
          };
          const u = await t`update app.customer_contacts set ${t(r)} where id=${kid} and customer_id=${cid} returning id`;
          if (!u.length) await t`insert into app.customer_contacts ${t({
            ...r,
            id: kid,
            customer_id: cid,
            source: "minecore"
          })}`;
        }
        await t`delete from app.customer_contacts where customer_id=${cid} and not (id = any(${keep}::uuid[]))`;
      }
      const dir = T(b.direccion, 300);
      if (dir) {
        const [a] = await t`select id from app.customer_addresses where customer_id=${cid} limit 1`;
        const ad = {
          address1: dir,
          city: T(b.ciudad, 80) || "",
          country: "Ecuador"
        };
        if (a) await t`update app.customer_addresses set address=${t.json(ad)} where id=${a.id}`;
        else await t`insert into app.customer_addresses ${t({
          id: crypto.randomUUID(),
          customer_id: cid,
          name: name.slice(0, 60),
          address: t.json(ad)
        })}`;
      }
    });
    return {
      id: cid,
      creado: !id,
      outbox: await encolar("upsertCustomer", cid, "customers")
    };
  }
  // ---------- PROVEEDORES ----------
  if (op === "vnd_list") return {
    proveedores: await sql`select v.id, v.name, v.ruc, v.email, v.phone, v.contact_name, v.is_active, v.lead_time_days, v.sync_status,
      (select count(*)::int from app.purchase_orders p where p.vendor_id=v.id) ocs from app.vendors v where app.mc_tokens_in(concat_ws(' ', v.name, v.ruc, v.contact_name), ${String(b.q || "").trim()}) /* r521 palabra completa AND */ order by v.is_active desc, v.name limit 500`
  };
  if (op === "vnd_get") {
    const [v] = await sql`select v.*, v.discount::float, v.iva_pct::float from app.vendors v where v.id=${U(b.id)}`;
    if (!v) throw new Error("Proveedor no existe");
    const [res] = await sql`select count(*) filter (where not coalesce(is_cancelled,false) and not is_quote)::int ocs,
        coalesce(sum(total) filter (where not coalesce(is_cancelled,false) and not is_quote and order_date>=date_trunc('year',now())),0)::float compras_anio,
        coalesce(sum(total) filter (where not coalesce(is_cancelled,false) and not is_quote),0)::float compras_total,
        coalesce(sum(balance) filter (where not coalesce(is_cancelled,false) and not is_quote and balance>0.005),0)::float por_pagar,
        max(order_date) filter (where not coalesce(is_cancelled,false) and not is_quote)::text ultima from app.purchase_orders where vendor_id=${v.id}`;
    const ordenes = await sql`select id, order_number, estado, order_date::text fecha, total::float, balance::float, factura_proveedor, is_cancelled from app.purchase_orders where vendor_id=${v.id} and not is_quote order by app.mc_fdoc(order_date) desc nulls last, app.mc_ndoc(order_number) desc, order_number desc limit 25`;
    const terminos = await sql`select coalesce(inflow_id,id) id, name, days_due from app.payment_terms where coalesce(is_active,true) order by days_due nulls first, name`;
    const metodos = (await sql`select name m from app.payment_methods where is_active order by name`).map((x)=>x.m); // b290
    const esquemas = await sql`select id, name, markup_pct::float markup, is_default from app.price_lists where coalesce(is_active,true) order by markup_pct nulls first, name`;
    const transportes = (await sql`select name m from app.carriers where is_active order by name`).map((x)=>x.m); // b333
    return {
      proveedor: v,
      resumen: res,
      ordenes,
      catalogos: {
        terminos,
        metodos,
        transportes,
        esquemas
      },
      cola: await cola(v.id)
    };
  }
  if (op === "vnd_save") {
    const name = T(b.name, 160);
    if (!name) throw new Error("El nombre es obligatorio");
    const id = U(b.id);
    const [dup] = await sql`select id from app.vendors where lower(trim(name))=lower(${name}) and id is distinct from ${id}::uuid limit 1`;
    if (dup) throw new Error("Ya existe un proveedor con ese nombre");
    const row = {
      name,
      ruc: T(String(b.ruc || "").replace(/\s/g, ""), 20),
      contact_name: T(b.contact_name, 120),
      email: T(b.email, 200),
      phone: T(b.phone, 60),
      website: T(b.website, 200),
      discount: NUM(b.discount, 0, 100),
      lead_time_days: NUM(b.lead_time_days, 0, 999),
      payment_method: T(b.payment_method, 60),
      banco: T(b.banco, 80),
      tipo_cuenta: T(b.tipo_cuenta, 40),
      numero_cuenta: T(b.numero_cuenta, 40),
      swift: T(b.swift, 40),
      remarks: T(b.remarks, 4000),
      is_active: b.is_active !== false,
      updated_at: new Date()
    };
    if (row.lead_time_days != null) row.lead_time_days = Math.round(row.lead_time_days);
    for (const k of [
      "fax",
      "default_carrier",
      "regimen_retencion",
      "titular",
      "titular_id",
      "iban",
      "aba",
      "banco_intermedio",
      "banco_direccion"
    ])if (HAS(b, k)) row[k] = T(b[k], 200);
    if (HAS(b, "tipo")) row.tipo = [
      "local",
      "exterior"
    ].includes(b.tipo) ? b.tipo : null;
    if (HAS(b, "cobra_iva")) row.cobra_iva = !!b.cobra_iva;
    if (HAS(b, "pricing_scheme_id")) row.pricing_scheme_id = U(b.pricing_scheme_id);
    if (HAS(b, "iva_pct")) row.iva_pct = NUM(b.iva_pct, 0, 100);
    if (HAS(b, "credit_days")) {
      const n = NUM(b.credit_days, 0, 365);
      row.credit_days = n == null ? null : Math.round(n);
    }
    if (HAS(b, "cuentas")) row.cuentas = Array.isArray(b.cuentas) ? sql.json(b.cuentas.slice(0, 10).map((k)=>({
        banco: T(k.banco, 80),
        tipo: T(k.tipo, 40),
        numero: T(k.numero, 40),
        swift: T(k.swift, 40),
        moneda: T(k.moneda, 10)
      })).filter((k)=>k.banco || k.numero)) : null;
    if (HAS(b, "default_payment_terms_id")) {
      row.default_payment_terms_id = U(b.default_payment_terms_id);
      if (row.default_payment_terms_id) {
        const [pt] = await sql`select days_due from app.payment_terms where coalesce(inflow_id,id)=${row.default_payment_terms_id}`;
        if (!pt) throw new Error("Términos no válidos");
        if (pt.days_due != null) row.credit_days = pt.days_due;
      }
    }
    if (row.ruc && !HAS(b, "tipo")) row.tipo = /^\d{13}$/.test(row.ruc) ? "local" : "exterior";
    if (id) {
      for (const k of Object.keys(row))if (![
        "name",
        "updated_at",
        "credit_days"
      ].includes(k) && !HAS(b, k)) delete row[k];
      if (row.credit_days == null && !HAS(b, "credit_days")) delete row.credit_days;
    } // b281: editar solo toca lo enviado
    let vid = id;
    if (id) {
      const u = await sql`update app.vendors set ${sql(row)} where id=${id} returning id`;
      if (!u.length) throw new Error("Proveedor no existe");
    } else {
      const [v] = await sql`insert into app.vendors ${sql({
        ...row,
        id: crypto.randomUUID(),
        source: "minecore"
      })} returning id`;
      vid = v.id;
    }
    return {
      id: vid,
      creado: !id,
      outbox: await encolar("upsertVendor", vid, "vendors")
    };
  }
  // ---------- PRODUCTOS ----------
  const sugerido = async (t)=>{
    const [x] = await t`select coalesce(max(substring(sku from '^MCOR(\\d{6})$')::int),0)+1 n from app.products`;
    return "MCOR" + String(x.n).padStart(6, "0");
  };
  if (op === "prod_catalogos" && !b.bc) return {
    uoms: (await sql`select code from app.uoms where is_active order by code`).map((x)=>x.code),
    categorias: await sql`select id, name, parent_id from app.categories where is_active order by name`,
    bodegas: await sql`select id, name from app.locations where coalesce(is_active,true) order by name`,
    sugerido: await sugerido(sql),
    esquemas: await sql`select l.id, l.name, l.markup_pct::float markup, l.is_default, coalesce(l.is_active,true) is_active, coalesce(l.source,'inflow') source, (select count(*)::int from app.price_overrides o where o.price_list_id=l.id) excepciones,
      (select count(*)::int from app.customers c where c.pricing_scheme_id=l.id) clientes, (select count(*)::int from app.vendors v where v.pricing_scheme_id=l.id) proveedores from app.price_lists l order by coalesce(l.is_active,true) desc, l.markup_pct nulls first, l.name`
  };
  if (op === "prod_list") {
    const f = b.f || {};
    const cos = !!b.permisos?.costos;
    /* b464-cache: lista COMPLETA (sin q/desde/filtros, slim) se guarda 60 s en app.dash_cache; la consulta tarda ~1-2 s y el portal la pide al entrar */ const fk = Object.keys(f).filter((k)=>f[k] != null && f[k] !== "" && !(k === "estado" && f[k] === "todos"));
    const full = !b.q && !b.desde && !b.opciones && !Array.isArray(b.esq) && !!b.slim && !fk.length && f.estado === "todos";
    const ckey = "prod_list|" + (cos ? 1 : 0) + "|" + Math.min(+b.limit || 200, 5000);
    if (full && !b.fresh) {
      try {
        const [row] = await sql`select payload, extract(epoch from now()-at)::int edad from app.dash_cache where key=${ckey}`;
        if (row && row.edad < 60) return {
          ...row.payload,
          cache: "db"
        };
      } catch (_e) {}
    }
    const L = await sql`select p.id, p.sku, p.name, p.item_type, p.is_active, p.sync_status, c.name categoria, v.img, coalesce(v.stock,0)::float stock,
        p.marca, p.mm, p.descarga_agua, p.linea_n, p.linea_h, p.linea_p, p.linea_b, p.linea, p.codigo_contable, p.categoria_contable, p.track_serials, p.uom, ${b.slim ? sql`null::jsonb` : sql`p.custom_extra`} custom_extra, coalesce((select trim(lz.name) from app.locations lz where lz.id=p.default_location_id), (select trim(l2.name) from app.stock_levels s2 join app.locations l2 on l2.id=s2.location_id where s2.product_id=p.id group by 1 having sum(s2.quantity)>0 order by sum(s2.quantity) desc limit 1)) ubicacion,
        coalesce(nullif(p.default_sublocation,''), (select string_agg(z.sub, ', ' order by z.q desc) from (select s3.sublocation sub, sum(s3.quantity) q from app.stock_levels s3 where s3.product_id=p.id and coalesce(s3.sublocation,'')<>'' group by 1 having sum(s3.quantity)>0 order by 2 desc limit 3) z)) sububicacion, /* b355-ubi t644 */
        ${cos ? sql`p.unit_cost::float` : sql`null::float`} costo,
        (select jsonb_object_agg(x.name, x.precio) from app.v_precios x where x.product_id=p.id and x.precio is not null and (${Array.isArray(b.esq) ? b.esq : null}::text[] is null or x.name = any(${Array.isArray(b.esq) ? b.esq : null}::text[]))) precios, p.category_id,
        (select jsonb_object_agg(z.n, z.q) from (select trim(l.name) n, sum(sl.quantity)::float q from app.stock_levels sl join app.locations l on l.id=sl.location_id where sl.product_id=p.id group by 1 having sum(sl.quantity)<>0) z) stock_b,
        (select jsonb_object_agg(z.n, z.subs) from (select trim(l.name) n, string_agg(z0.sub, ', ' order by z0.q desc) subs from (select s3.location_id, s3.sublocation sub, sum(s3.quantity) q from app.stock_levels s3 where s3.product_id=p.id and coalesce(s3.sublocation,'')<>'' group by 1,2 having sum(s3.quantity)>0) z0 join app.locations l on l.id=z0.location_id group by 1) z) sub_b, /* b443: sububicaciones con stock por bodega */
        (select jsonb_object_agg(d.n, d.sub) from (select trim(l.name) n, upper(trim(r.default_sublocation)) sub from app.product_reorder r join app.locations l on l.id=r.location_id where r.product_id=p.id and coalesce(r.default_sublocation,'')<>''
          union all select trim(l.name), upper(trim(p.default_sublocation)) from app.locations l where coalesce(p.default_sublocation,'')<>'' and l.id=coalesce(p.default_location_id,'a4b0d9f6-9544-4200-aefa-43ed6c027484'::uuid) and not exists (select 1 from app.product_reorder r2 where r2.product_id=p.id and r2.location_id=l.id and coalesce(r2.default_sublocation,'')<>'')) d) def_b, /* b443: predeterminada por bodega */
        p.description codigo, concat_ws(' ', (select string_agg(distinct pv.vendor_item_code, ' ') from app.product_vendors pv where pv.product_id=p.id and coalesce(pv.vendor_item_code,'')<>''), (select string_agg(distinct c.code_raw, ' ') from app.product_vendor_codes c where c.product_id=p.id)) cod_prov, /* b441 */ (select string_agg(distinct d.despiece, ' · ') from app.despieces d where coalesce(trim(p.description),'')<>'' and upper(trim(d.codigo))=upper(trim(p.description))) despieces, (select jsonb_object_agg(d.despiece, (select count(*) from app.despieces d2 where d2.despiece=d.despiece and d2.orden<=d.orden)) from app.despieces d where coalesce(trim(p.description),'')<>'' and upper(trim(d.codigo))=upper(trim(p.description))) desp_pos, /* b449: posición = orden en la hoja del despiece */ /* b440: buscar por despiece (sheets.despieces.codigo = products.description) */
        pd.ped_q, pd.ped_llega, pd.ped_oc, pd.ped_llega_ini, pd.ped_llega_fin /* b440: En pedido / Llega — OC abiertas, Bodega principal */
      from app.products p left join lateral (select round(sum(y.pendiente)::numeric,2)::float ped_q, min(y.llega) ped_llega, min(y.fecha) ped_oc, (min(y.fecha)::date+20)::text ped_llega_ini, (min(y.fecha)::date+30)::text ped_llega_fin /* b448: llega = OC más antigua + 20..30 días */ from (select o.id po_id, o.order_number numero, vd.name proveedor, o.due_date::date::text llega, o.order_date::date::text fecha, o.estado,
            (sum(l.quantity) - coalesce((select sum(r.quantity) from app.po_receive_lines r where r.purchase_order_id=o.id and r.product_id=l.product_id),0))::float pendiente
          from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id left join app.vendors vd on vd.id=o.vendor_id
          where l.product_id=p.id and not o.is_quote and not coalesce(o.is_cancelled,false) and coalesce(o.inventory_status,'')<>'fulfilled' and o.location_id='a4b0d9f6-9544-4200-aefa-43ed6c027484'::uuid
          group by o.id, l.product_id, vd.name) y where y.pendiente>0) pd on true left join app.categories c on c.id=p.category_id left join app.v_inventario_portal v on v."productId"=p.id
        left join app.mc_prod_buscar(${String(b.q || "")}, true) sq on sq.id=p.id /* b459 ranking */
      where (${String(b.q || "").trim() === ""} or sq.id is not null or (${String(b.q || "")}<>'' and coalesce(trim(p.description),'')<>'' and exists (select 1 from app.despieces d9 where upper(trim(d9.codigo))=upper(trim(p.description)) and app.mc_match(app.mc_norm(d9.despiece), ${String(b.q || "")})))) -- b294: tokens AND, sin tildes ni puntuación
        and (${b.desde || null}::timestamptz is null or p.updated_at > ${b.desde || null}::timestamptz or exists (select 1 from app.stock_moves m where m.product_id=p.id and m.at > ${b.desde || null}::timestamptz) or exists (select 1 from app.po_lines l9 join app.purchase_orders o9 on o9.id=l9.purchase_order_id where l9.product_id=p.id and o9.updated_at > ${b.desde || null}::timestamptz))
        and (${f.categoria || null}::uuid is null or p.category_id=${f.categoria || null}::uuid)
        and (${f.marca || null}::text is null or p.marca=${f.marca || null})
        and (${f.tipo || null}::text is null or p.item_type=${f.tipo || null})
        and (${f.estado || "activos"}='todos' or (${f.estado || "activos"}='activos')=coalesce(p.is_active,true))
        and (${f.stock || null}::text is null or (${f.stock || null}='con')=(coalesce(v.stock,0)>0))
        and (${f.linea || null}::text is null or upper(${f.linea || ""}) = any(select upper(trim(x)) from unnest(string_to_array(coalesce(p.linea,''),',')) x)) /* b360 */
        and (${f.mm || null}::text is null or p.mm=${f.mm || null})
        and (${f.series == null ? null : !!f.series}::boolean is null or coalesce(p.track_serials,false)=${!!f.series})
      order by coalesce(sq.score,0) desc, (p.source='minecore') desc, coalesce(p.is_active,true) desc, p.name limit ${Math.min(+b.limit || 200, 5000)}`;
    let opciones = undefined;
    if (b.opciones) opciones = {
      categorias: await sql`select id, name, parent_id from app.categories where is_active order by name`,
      marcas: (await sql`select distinct marca m from app.products where coalesce(marca,'')<>'' order by 1`).map((x)=>x.m),
      mms: (await sql`select distinct mm m from app.products where coalesce(mm,'')<>'' order by 1`).map((x)=>x.m),
      lineas: (await sql`select distinct trim(x) m from app.products, unnest(string_to_array(coalesce(linea,''),',')) x where trim(x)<>'' order by 1`).map((x)=>x.m),
      /* b360 */ descargas: (await sql`select distinct descarga_agua m from app.products where coalesce(descarga_agua,'')<>'' order by 1`).map((x)=>x.m),
      esquemas: (await sql`select name from app.price_lists where coalesce(is_active,true) order by is_default desc, name`).map((x)=>x.name)
    };
    const out = {
      productos: L,
      opciones,
      ts: new Date().toISOString()
    };
    if (full) {
      try {
        await sql`insert into app.dash_cache(key, payload, at) values (${ckey}, ${sql.json(out)}, now()) on conflict (key) do update set payload=excluded.payload, at=now()`;
      } catch (_e) {}
    } /* b464-cache */ 
    return out;
  }
  if (op === "stk_sub_default") {
    const pid = String(b.product_id || ""), loc = String(b.location_id || "");
    if (!/^[0-9a-f-]{36}$/i.test(pid) || !/^[0-9a-f-]{36}$/i.test(loc)) throw new Error("Producto y bodega requeridos");
    const sub = String(b.sublocation || "").trim().toUpperCase().slice(0, 40);
    const guardado = await sql.begin(async (tx)=>{
      if (sub) {
        const [okSub] = await tx`select 1 ok where exists (select 1 from app.sublocations s where s.location_id=${loc}::uuid and upper(trim(s.code))=${sub} and coalesce(s.is_active,true)) or exists (select 1 from app.stock_levels sl where sl.location_id=${loc}::uuid and upper(trim(coalesce(sl.sublocation,'')))=${sub})`;
        if (!okSub) throw new Error("Esa sububicación no existe en la bodega");
      }
      const [antes] = await tx`select upper(trim(coalesce(default_sublocation,''))) sub from app.product_reorder where product_id=${pid}::uuid and location_id=${loc}::uuid and coalesce(default_sublocation,'')<>'' order by default_sublocation limit 1`;
      const u = await tx`update app.product_reorder set default_sublocation=${sub || null} where product_id=${pid}::uuid and location_id=${loc}::uuid returning product_id`;
      if (!u.length && sub) await tx`insert into app.product_reorder(product_id, location_id, default_sublocation) values (${pid}::uuid, ${loc}::uuid, ${sub})`;
      const [prod] = await tx`select default_location_id from app.products where id=${pid}::uuid`;
      if (!prod) throw new Error("Producto no existe");
      const esFicha = prod.default_location_id === loc || !prod.default_location_id && loc === "a4b0d9f6-9544-4200-aefa-43ed6c027484";
      if (esFicha) await tx`update app.products set default_sublocation=${sub || null}, updated_at=now() where id=${pid}::uuid`;
      const rows = await tx`select upper(trim(coalesce(default_sublocation,''))) sub from app.product_reorder where product_id=${pid}::uuid and location_id=${loc}::uuid`;
      if (rows.some((r)=>r.sub !== sub) || sub && !rows.length) throw new Error("La predeterminada no quedó guardada");
      if (esFicha) {
        const [pp] = await tx`select upper(trim(coalesce(default_sublocation,''))) sub from app.products where id=${pid}::uuid`;
        if (!pp || pp.sub !== sub) throw new Error("La predeterminada no quedó guardada");
      }
      await tx`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'sub_default', 'product_reorder', ${pid}, ${tx.json({
        location_id: loc,
        antes: antes?.sub || "",
        despues: sub
      })})`;
      return sub;
    });
    return {
      ok: true,
      product_id: pid,
      location_id: loc,
      sublocation: guardado
    };
  }
  if (op === "prod_get") {
    const [p] = await sql`select p.*, p.unit_cost::float, (select b9.barcode from app.product_barcodes b9 where b9.product_id=p.id order by b9.line_num limit 1) barcode, /* b360 */ (select array_agg(m.old_sku order by m.old_sku) from app.product_merges m where m.new_product_id=p.id and m.label_pending) unificados, c.name categoria_nombre, l.name bodega_nombre, v.img from app.products p left join app.categories c on c.id=p.category_id left join app.locations l on l.id=p.default_location_id left join app.v_inventario_portal v on v."productId"=p.id where p.id=${U(b.id)}`;
    if (!p) throw new Error("Producto no existe");
    const stock = await sql`select l.name bodega, s.location_id, upper(trim(coalesce(s.sublocation,''))) sublocation, sum(s.quantity)::float q, bool_or(s.serial<>'') ser from app.stock_levels s join app.locations l on l.id=s.location_id where s.product_id=${p.id} group by 1,2,3 having sum(s.quantity)<>0 order by 1,3`;
    const cos = !!b.permisos?.costos;
    const serials = p.track_serials ? await sql`select s.serial_no, s.status, l.name bodega, s.sublocation, c.name cliente, a.nickname as antena, a.en_linea, a.estado as antena_estado, a.kit as antena_kit, a.proyecto as antena_proyecto
      from app.serials s
      left join app.locations l on l.id=s.location_id
      left join app.customers c on c.id=s.customer_id
      left join app.antenas a on a.activo is true and coalesce(a.prueba,false) is not true and (
        upper(trim(s.serial_no)) = upper(trim(a.kit))
        or (coalesce(trim(a.serial),'') <> '' and upper(trim(s.serial_no)) = upper(trim(a.serial)))
        or (coalesce(trim(a.serial),'') <> '' and upper(trim(s.serial_no)) = upper(trim(a.serial) || '-' || trim(a.kit)))
      )
      where s.product_id=${p.id} order by (s.status='fuera'), l.name, s.sublocation, s.serial_no` : [];
    const precios = await sql`select price_list_id id, name, is_default, esquema_markup, override_markup, override_price, es_override, markup, precio from app.v_precios where product_id=${p.id} order by is_default desc, esquema_markup nulls first, name`;
    const bom = await sql`select b.quantity::float, c.id, c.sku, c.name, coalesce(v.stock,0)::float stock, ${cos ? sql`c.unit_cost::float` : sql`null::float`} costo from app.bom_lines b join app.products c on c.id=b.child_product_id left join app.v_inventario_portal v on v."productId"=c.id where b.product_id=${p.id} order by c.name`;
    const usado = await sql`select b.quantity::float, c.id, c.sku, c.name from app.bom_lines b join app.products c on c.id=b.product_id where b.child_product_id=${p.id} order by c.name limit 50`;
    const proveedores = await sql`select v.id, coalesce(v.name, pv.vendor_inflow_id::text) name, pv.vendor_item_code, ${cos ? sql`pv.cost::float` : sql`null::float`} costo, pv.lead_time_days from app.product_vendors pv left join app.vendors v on v.inflow_id=pv.vendor_inflow_id or v.id=pv.vendor_inflow_id where pv.product_id=${p.id} order by v.name`;
    const ordenes = await sql`(select case when s.is_quote then 'COT' else 'OV' end tipo, s.id, s.order_number, s.is_quote, s.order_date::text fecha, c.name tercero, l.quantity::float cant, l.unit_price::float precio, s.estado from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id where l.product_id=${p.id} and not coalesce(s.is_cancelled,false) order by app.mc_fdoc(s.order_date) desc nulls last, app.mc_ndoc(s.order_number) desc, s.order_number desc limit 40)
      union all (select case when o.is_quote then 'COC' else 'OC' end, o.id, o.order_number, o.is_quote, o.order_date::text, v.name, l.quantity::float, ${cos ? sql`l.unit_price::float` : sql`null::float`}, o.estado from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id left join app.vendors v on v.id=o.vendor_id where l.product_id=${p.id} and not coalesce(o.is_cancelled,false) order by app.mc_fdoc(o.order_date) desc nulls last, app.mc_ndoc(o.order_number) desc, o.order_number desc limit 40)`;
    const pedidos = await sql`select * from (select o.id po_id, o.order_number numero, vd.name proveedor, o.due_date::date::text llega, o.order_date::date::text fecha, o.estado,
            (sum(l.quantity) - coalesce((select sum(r.quantity) from app.po_receive_lines r where r.purchase_order_id=o.id and r.product_id=l.product_id),0))::float pendiente
          from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id left join app.vendors vd on vd.id=o.vendor_id
          where l.product_id=${p.id} and not o.is_quote and not coalesce(o.is_cancelled,false) and coalesce(o.inventory_status,'')<>'fulfilled' and o.location_id='a4b0d9f6-9544-4200-aefa-43ed6c027484'::uuid
          group by o.id, l.product_id, vd.name) y where y.pendiente>0 order by y.llega nulls last, y.numero`; /* b440 */ 
    const [sb] = await sql`select jsonb_object_agg(z.location_id, z.subs) subs_bod from (select location_id, jsonb_agg(sub order by sub) subs from (select distinct location_id, upper(trim(sublocation)) sub from app.stock_levels where coalesce(trim(sublocation),'')<>'' union select location_id, upper(trim(code)) from app.sublocations where coalesce(is_active,true) and coalesce(trim(code),'')<>'') y group by 1) z`; /* b440 + catálogo sin stock */ 
    const sub_defaults = await sql`select distinct on (location_id) location_id, bodega, sub from (
      select r.location_id, trim(l.name) bodega, upper(trim(r.default_sublocation)) sub from app.product_reorder r join app.locations l on l.id=r.location_id where r.product_id=${p.id} and coalesce(trim(r.default_sublocation),'')<>''
      union all select l.id, trim(l.name), upper(trim(${p.default_sublocation || ''}::text)) from app.locations l where coalesce(trim(${p.default_sublocation || ''}::text),'')<>'' and l.id=coalesce(${p.default_location_id || null}::uuid,'a4b0d9f6-9544-4200-aefa-43ed6c027484'::uuid) and not exists (select 1 from app.product_reorder r2 where r2.product_id=${p.id} and r2.location_id=l.id and coalesce(trim(r2.default_sublocation),'')<>'')
    ) d order by location_id, sub`; /* b570: una predeterminada por bodega, incluye la ficha si no hay fila */ 
    const comprometido = await sql`select s.id so_id, s.order_number so_number, c.name cliente, s.order_date::date::text fecha, s.estado, trim(lo.name) bodega, round((sum(l.quantity) - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=s.id and k.product_id=l.product_id),0))::numeric,4)::float qty
      from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id left join app.locations lo on lo.id=s.location_id
      where l.product_id=${p.id} and not s.is_quote and not coalesce(s.is_cancelled,false) and coalesce(s.inventory_status,'')<>'fulfilled' and not coalesce(l.is_discarded,false)
      group by s.id, c.name, lo.name, l.product_id having sum(l.quantity) - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=s.id and k.product_id=l.product_id),0) > 0 order by s.order_date, s.order_number`; /* t1655u: comprometido por OV (pedido - pickeado) */ 
    const movs = await sql`select m.at::text, m.doc_type, m.doc_number, l.name bodega, m.sublocation, m.qty::float, m.qty_after::float saldo, m.reason from app.stock_moves m left join app.locations l on l.id=m.location_id where m.product_id=${p.id} order by m.at desc, m.seq_prio desc nulls last limit 80`;
    const costos_hist = cos ? await sql`select h.at::text, h.unit_cost::float costo, h.costo_anterior::float anterior, h.source, h.actor, h.motivo from app.product_cost_history h where h.product_id=${p.id} order by h.at desc, h.id desc limit 30` : []; /* b516 */ 
    const vendors_all = cos ? await sql`select id, name from app.vendors where coalesce(is_active,true) order by name` : []; /* b516 */ 
    if (!cos) {
      delete p.unit_cost;
      for (const x of precios){
        x.markup = null;
        x.override_markup = null;
        x.esquema_markup = null;
      }
    }
    return {
      producto: p,
      stock,
      serials,
      precios,
      bom,
      usado,
      proveedores,
      pedidos,
      sub_defaults,
      comprometido,
      comprometido_total: Math.round(comprometido.reduce((t, x)=>t + x.qty, 0) * 1e4) / 1e4,
      subs_bod: sb?.subs_bod || {},
      ordenes: ordenes.sort((a, b2)=>String(b2.fecha).localeCompare(String(a.fecha))),
      movs,
      costos_hist,
      vendors_all,
      cola: await cola(p.id)
    };
  }
  if (op === "prod_save" && (b.esquema || Array.isArray(b.precios))) {
    if (!b.permisos?.costos) throw new Error("Solo administración puede cambiar precios");
    if (b.esquema) {
      const e = b.esquema;
      const id = U(e.id);
      const name = T(e.name, 60);
      const mk = NUM(e.markup, -100, 10000);
      if (!id && (!name || mk == null)) throw new Error("Nombre y markup son obligatorios");
      if (name) {
        const [d] = await sql`select id from app.price_lists where lower(name)=lower(${name}) and id is distinct from ${id}::uuid limit 1`;
        if (d) throw new Error("Ya existe un esquema con ese nombre");
      }
      if (id) {
        const [cur] = await sql`select source from app.price_lists where id=${id}`;
        if (!cur) throw new Error("Esquema no existe");
        const row = {
          updated_at: new Date(),
          updated_by: actor
        };
        if (mk != null) row.markup_pct = mk;
        if (HAS(e, "is_active")) row.is_active = e.is_active !== false;
        if (name && cur.source === "minecore") row.name = name; // los de inFlow conservan su nombre (inFlow lo reescribe)
        await sql`update app.price_lists set ${sql(row)} where id=${id}`;
        return {
          id,
          esquema: true
        };
      }
      const [n] = await sql`insert into app.price_lists ${sql({
        id: crypto.randomUUID(),
        name,
        markup_pct: mk,
        is_active: true,
        is_default: false,
        is_tax_inclusive: false,
        source: "minecore",
        updated_at: new Date(),
        updated_by: actor
      })} returning id`;
      return {
        id: n.id,
        esquema: true,
        creado: true
      };
    }
    const pid = U(b.id);
    if (!pid) throw new Error("Producto requerido");
    let n = 0;
    for (const x of b.precios.slice(0, 60)){
      const lid = U(x.price_list_id);
      if (!lid) continue;
      const mk = NUM(x.markup, -100, 10000), pr = NUM(x.price, 0, 1e9);
      if (mk == null && pr == null) await sql`delete from app.price_overrides where product_id=${pid} and price_list_id=${lid}`;
      else await sql`insert into app.price_overrides ${sql({
        product_id: pid,
        price_list_id: lid,
        markup_pct: pr != null ? null : mk,
        price: pr,
        updated_by: actor,
        updated_at: new Date()
      })} on conflict (product_id, price_list_id) do update set markup_pct=excluded.markup_pct, price=excluded.price, updated_by=excluded.updated_by, updated_at=excluded.updated_at`;
      n++;
    }
    return {
      id: pid,
      precios: n
    };
  }
  // b309: gestión de códigos de barras (varios por producto, como inFlow). prod_save {barcodes:{product_id, lista}} · prod_catalogos {bc:'calidad'|'siguiente'|'buscar'}
  const ean13ok = (c)=>{
    if (!/^\d{13}$/.test(c)) return false;
    let s2 = 0;
    for(let i = 0; i < 12; i++)s2 += Number(c[i]) * (i % 2 ? 3 : 1);
    return (10 - s2 % 10) % 10 === Number(c[12]);
  };
  const ean13 = (d12)=>{
    let s2 = 0;
    for(let i = 0; i < 12; i++)s2 += Number(d12[i]) * (i % 2 ? 3 : 1);
    return d12 + String((10 - s2 % 10) % 10);
  };
  const siguiente = async (q)=>{
    const [st] = await q`select v from app.settings where k='barcode_prefijo'`;
    const pre = String(st?.v?.prefijo || "0426060");
    const [m] = await q`select max(substr(barcode, ${pre.length + 1}, ${12 - pre.length})) mx from app.product_barcodes where barcode ~ ${"^" + pre + "\\d{" + (13 - pre.length) + "}$"}`;
    let n = (parseInt(m?.mx || "0", 10) || 0) + 1;
    for(;;){
      const c = ean13(pre + String(n).padStart(12 - pre.length, "0"));
      const [x] = await q`select 1 from app.product_barcodes where barcode=${c}`;
      if (!x) return c;
      n++;
    }
  };
  if (op === "prod_catalogos" && b.bc) {
    if (b.bc === "siguiente") return {
      codigo: await siguiente(sql)
    };
    if (b.bc === "producto") return {
      lista: (await sql`select barcode from app.product_barcodes where product_id=${U(b.product_id)}::uuid order by line_num`).map((r)=>r.barcode)
    };
    if (b.bc === "buscar") {
      const c = T(b.codigo, 60);
      return {
        productos: await sql`select p.id, p.sku, p.name, b2.barcode from app.product_barcodes b2 join app.products p on p.id=b2.product_id where b2.barcode=${c} or ltrim(b2.barcode,'0')=ltrim(${c},'0') union select p.id, p.sku, p.name, ${c} from app.products p where p.id=app.product_merge_resolver(${c})`
      };
    }
    const rows = await sql`select b2.id, b2.barcode, b2.line_num, p.id product_id, p.sku, p.name, coalesce(p.is_active,true) activo from app.product_barcodes b2 join app.products p on p.id=b2.product_id order by p.sku, b2.line_num`;
    const cnt = {};
    for (const r of rows)cnt[r.barcode] = (cnt[r.barcode] || 0) + 1;
    const prob = rows.map((r)=>{
      const c = String(r.barcode || "");
      const m = [];
      if (cnt[c] > 1) m.push("duplicado");
      if (/e\+|,|\s/i.test(c)) m.push("dañado por Excel (notación científica)");
      else if (/^\d{12}$/.test(c) && ean13ok("0" + c)) m.push("le falta el 0 inicial");
      else if (/^\d{13}$/.test(c) && !ean13ok(c)) m.push("dígito verificador inválido");
      if (r.sku && c.toUpperCase() === String(r.sku).toUpperCase()) m.push("es el SKU (no es código de barras)");
      return m.length ? {
        ...r,
        problemas: m,
        sugerido: /^\d{12}$/.test(c) && ean13ok("0" + c) ? "0" + c : null
      } : null;
    }).filter(Boolean);
    const [sin] = await sql`select count(*)::int n from app.products p where coalesce(p.is_active,true) and coalesce(p.item_type,'stockedProduct')<>'service' and not exists (select 1 from app.product_barcodes x where x.product_id=p.id)`;
    const [st] = await sql`select v from app.settings where k='barcode_prefijo'`;
    return {
      total: rows.length,
      productos_sin: sin.n,
      problemas: prob,
      prefijo: st?.v?.prefijo || "0426060",
      siguiente: await siguiente(sql)
    };
  }
  if (op === "prod_save" && b.barcodes) {
    const pid = U(b.barcodes.product_id);
    if (!pid) throw new Error("Producto requerido");
    const L = [
      ...new Set((b.barcodes.lista || []).map((x)=>String(x || "").trim()).filter(Boolean))
    ];
    if (L.length > 20) throw new Error("Máximo 20 códigos por producto");
    for (const c of L)if (!/^[A-Za-z0-9\-.]{3,60}$/.test(c) || /e\+/i.test(c)) throw new Error("Código inválido: " + c);
    await sql.begin(async (t)=>{
      await t`select pg_advisory_xact_lock(hashtext('prod_barcode'))`;
      for (const c of L){
        const [d] = await t`select p.sku, p.name from app.product_barcodes x join app.products p on p.id=x.product_id where x.barcode=${c} and x.product_id<>${pid}::uuid limit 1`;
        if (d) throw new Error(`El código ${c} ya es de ${d.sku} · ${d.name}`);
      }
      const antes = (await t`select barcode from app.product_barcodes where product_id=${pid}::uuid order by line_num`).map((r)=>r.barcode);
      await t`delete from app.product_barcodes where product_id=${pid}::uuid`;
      let i = 0;
      for (const c of L)await t`insert into app.product_barcodes(product_id, barcode, line_num) values (${pid}::uuid, ${c}, ${i++})`;
      await t`update app.products set updated_at=now() where id=${pid}::uuid`;
      await t`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'barcodes', 'products', ${pid}, ${t.json({
        antes,
        despues: L
      })})`;
    });
    return {
      guardado: true,
      lista: L,
      outbox: await encolar("upsertProduct", pid, "products")
    };
  }
  if (op === "prod_save" && b.bc_prefijo) {
    if (!b.permisos?.costos) throw new Error("Solo administración");
    const pre = String(b.bc_prefijo).trim();
    if (!/^\d{3,10}$/.test(pre)) throw new Error("Prefijo: 3 a 10 dígitos");
    await sql`insert into app.settings(k,v,updated_at,updated_by) values ('barcode_prefijo', ${sql.json({
      prefijo: pre
    })}, now(), ${actor}) on conflict (k) do update set v=excluded.v, updated_at=now(), updated_by=excluded.updated_by`;
    return {
      ok: true,
      prefijo: pre
    };
  }
  if (op === "prod_save") {
    const name = T(b.name, 250);
    if (!name) throw new Error("El nombre es obligatorio");
    const id = U(b.id);
    const tipo = b.item_type === "nonInventory" ? "nonstockedProduct" : [
      "stockedProduct",
      "nonstockedProduct",
      "service"
    ].includes(b.item_type) ? b.item_type : "stockedProduct";
    let sku = T(b.sku, 40);
    let pid = id;
    await sql.begin(async (t)=>{
      await t`select pg_advisory_xact_lock(hashtext('prod_sku'))`;
      if (!sku && !id) sku = await sugerido(t);
      if (sku) {
        const [d] = await t`select name from app.products where upper(sku)=upper(${sku}) and id is distinct from ${id}::uuid limit 1`;
        if (d) throw new Error("Ya existe un producto con ese código: " + sku + " (" + d.name + ")");
      }
      {
        const [dn] = await t`select p.sku from app.products p where app.product_name_key(p.name)=app.product_name_key(${name}) and p.id is distinct from ${id}::uuid
          and (${id}::uuid is null or app.product_name_key(${name}) is distinct from (select app.product_name_key(o.name) from app.products o where o.id=${id}::uuid)) limit 1`;
        if (dn) throw new Error("Ya existe un producto con ese nombre: " + dn.sku);
      }
      const row = {
        name,
        description: T(b.description, 2000),
        item_type: tipo,
        category_id: U(b.category_id),
        uom: T(b.uom, 30) || "Und",
        remarks: T(b.remarks, 4000),
        marca: T(b.marca, 80),
        is_active: b.is_active !== false,
        track_serials: !!b.track_serials,
        default_location_id: U(b.default_location_id),
        default_sublocation: T(String(b.default_sublocation || "").toUpperCase(), 80),
        updated_at: new Date()
      };
      if (sku) row.sku = sku;
      for (const k of [
        "mm",
        "descarga_agua",
        "linea_n",
        "linea_h",
        "linea_p",
        "linea_b",
        "linea",
        "codigo_contable",
        "categoria_contable"
      ])if (HAS(b, k)) row[k] = T(b[k], 120);
      if (id) {
        for (const k of Object.keys(row))if (![
          "name",
          "updated_at",
          "item_type",
          "uom"
        ].includes(k) && !HAS(b, k)) delete row[k];
        if (!HAS(b, "item_type")) delete row.item_type;
        if (!HAS(b, "uom")) delete row.uom;
      } // b282: editar solo toca lo enviado
      if (id) {
        const u = await t`update app.products set ${t(row)} where id=${id} returning id`;
        if (!u.length) throw new Error("Producto no existe");
      } else {
        const [p] = await t`insert into app.products ${t({
          ...row,
          id: crypto.randomUUID(),
          source: "minecore",
          created_at: new Date()
        })} returning id`;
        pid = p.id;
        if (b.sin_barcode !== true) {
          await t`select pg_advisory_xact_lock(hashtext('prod_barcode'))`;
          const bc = await siguiente(t);
          await t`insert into app.product_barcodes(product_id, barcode, line_num) values (${pid}::uuid, ${bc}, 0)`;
          await t`update app.products set updated_at=now() where id=${pid}::uuid`;
        }
      } // b310: EAN-13 interno automático al crear
    });
    return {
      id: pid,
      sku,
      creado: !id,
      barcode: !id ? (await sql`select barcode from app.product_barcodes where product_id=${pid}::uuid order by line_num limit 1`)[0]?.barcode || null : undefined,
      outbox: await encolar("upsertProduct", pid, "products")
    };
  }
  throw new Error("Operación no válida");
}
