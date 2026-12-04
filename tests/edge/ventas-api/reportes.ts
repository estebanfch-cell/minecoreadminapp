import { mcRound } from './round.ts';
// reportes.ts — b249: reportes con fecha de corte (solo lectura). Fechas en America/Guayaquil. Supabase es el original.
const TZ = "America/Guayaquil";
const dd = (s, def)=>{
  const x = String(s || def).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) throw new Error("Fecha inválida: " + x);
  return x;
};
export async function reportes(op, b, sql) {
  if (op !== "rep") return null;
  if (b.tipo === "recon") {
    if (!b.permisos?.costos) throw new Error("Sin permiso");
    if (b.run) await sql`select app.recon_build()`;
    const [r] = b.fecha ? await sql`select fecha::text, at, resumen from app.recon_runs where fecha=${String(b.fecha).slice(0, 10)}::date` : await sql`select fecha::text, at, resumen from app.recon_runs order by fecha desc limit 1`;
    if (!r) return {
      recon: null
    };
    const sec = b.seccion ? String(b.seccion) : null;
    const filas = await sql`select seccion, clave, ref, minecore, inflow, ok from app.recon_nightly where fecha=${r.fecha}::date and (${sec}::text is null or seccion=${sec}) and (${!b.todo} = false or not ok) order by seccion, ref limit 20000`;
    return {
      recon: r,
      n: filas.length,
      filas
    };
  }
  {
    const v2 = await reportesV2(String(b.tipo || ""), b, sql);
    if (v2) return v2;
  }
  {
    const v3 = await reportesV3(String(b.tipo || ""), b, sql);
    if (v3) return v3;
  }
  if (b.tipo === "opciones") return {
    clientes: await sql`select id, name from app.customers where coalesce(is_active,true) order by name`,
    proveedores: await sql`select id, name from app.vendors where coalesce(is_active,true) order by name`,
    bodegas: await sql`select id, name from app.locations where coalesce(is_active,true) order by name`,
    categorias: await sql`select id, name from app.categories order by name`,
    marcas: (await sql`select distinct marca m from app.products where coalesce(marca,'')<>'' order by 1`).map((x)=>x.m),
    vendedores: (await sql`select distinct sales_rep m from app.sales_orders where coalesce(sales_rep,'')<>'' order by 1`).map((x)=>x.m),
    estados: (await sql`select distinct estado m from app.sales_orders where estado is not null order by 1`).map((x)=>x.m),
    metodos: (await sql`select distinct payment_method m from app.so_payments where payment_method is not null order by 1`).map((x)=>x.m),
    esquemas: await sql`select id, name from app.price_lists where coalesce(is_active,true) order by markup_pct nulls first, name`
  };
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const corte = dd(b.corte, hoy), desde = dd(b.desde, corte.slice(0, 8) + "01"), tipo = String(b.tipo || "");
  if (desde > corte) throw new Error("«Desde» es posterior a la fecha de corte");
  const fin = sql`((${corte}::date + 1)::timestamp at time zone ${TZ})`, ini = sql`(${desde}::date::timestamp at time zone ${TZ})`;
  let filas = [], cols = [], tot = {};
  if (tipo === "ventas") {
    filas = await sql`select s.order_number ov, coalesce(s.factura_sri,'') factura, (s.invoiced_date at time zone ${TZ})::date::text fecha, c.name cliente, c.ruc, s.subtotal::float subtotal, s.tax1::float iva, s.total::float total
      from app.sales_orders s left join app.customers c on c.id=s.customer_id where not s.is_quote and not s.is_cancelled and s.is_invoiced and coalesce(c.name,'') not ilike '%rumi%' and s.invoiced_date >= ${ini} and s.invoiced_date < ${fin} order by s.invoiced_date, s.order_number`;
    cols = [
      "ov",
      "factura",
      "fecha",
      "cliente",
      "ruc",
      "subtotal",
      "iva",
      "total"
    ];
  } else if (tipo === "compras") {
    filas = await sql`select p.order_number oc, coalesce((select string_agg(i.numero, ' · ' order by i.slot) from app.po_invoices i where i.purchase_order_id=p.id), p.factura_proveedor, '') factura, (p.order_date at time zone ${TZ})::date::text fecha, v.name proveedor, v.ruc, p.subtotal::float subtotal, p.tax1::float iva, p.total::float total, p.estado
      from app.purchase_orders p left join app.vendors v on v.id=p.vendor_id where not p.is_quote and not p.is_cancelled and p.order_date >= ${ini} and p.order_date < ${fin} order by p.order_date, p.order_number`;
    cols = [
      "oc",
      "factura",
      "fecha",
      "proveedor",
      "ruc",
      "subtotal",
      "iva",
      "total",
      "estado"
    ];
  } else if (tipo === "cxc") {
    filas = await sql`select * from (select s.order_number ov, coalesce(s.factura_sri,'') factura, c.name cliente, (s.invoiced_date at time zone ${TZ})::date::text fecha, (s.due_date at time zone ${TZ})::date::text vence, s.total::float total,
        round((s.total - coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id and p.date_paid < ${fin}),0))::numeric,2)::float saldo,
        greatest(0, ${corte}::date - (s.due_date at time zone ${TZ})::date) dias_vencido
      from app.sales_orders s left join app.customers c on c.id=s.customer_id where not s.is_quote and not s.is_cancelled and s.is_invoiced and s.invoiced_date < ${fin}) x where saldo > 0.005 order by dias_vencido desc, cliente`;
    cols = [
      "ov",
      "factura",
      "cliente",
      "fecha",
      "vence",
      "total",
      "saldo",
      "dias_vencido",
      "grupo"
    ];
    // b263: Rumi Drilling incluido con su saldo real, marcado «En proceso judicial» y fuera del aging normal
    for (const r of filas)r.grupo = /rumi/i.test(r.cliente || "") ? "En proceso judicial" : "Cartera normal";
    filas.sort((a, b)=>a.grupo > b.grupo ? 1 : a.grupo < b.grupo ? -1 : 0);
  } else if (tipo === "cxp") {
    filas = await sql`select * from (select p.order_number oc, coalesce((select string_agg(i.numero, ' · ' order by i.slot) from app.po_invoices i where i.purchase_order_id=p.id), p.factura_proveedor, '') factura, v.name proveedor, (p.order_date at time zone ${TZ})::date::text fecha, (p.due_date at time zone ${TZ})::date::text vence, p.total::float total,
        round((p.total - coalesce((select sum(x.amount) from app.po_payments x where x.purchase_order_id=p.id and x.date_paid < ${fin}),0))::numeric,2)::float saldo,
        greatest(0, ${corte}::date - (p.due_date at time zone ${TZ})::date) dias_vencido
      from app.purchase_orders p left join app.vendors v on v.id=p.vendor_id where not p.is_quote and not p.is_cancelled and p.order_date < ${fin}) x where saldo > 0.005 order by dias_vencido desc nulls last, proveedor`;
    cols = [
      "oc",
      "factura",
      "proveedor",
      "fecha",
      "vence",
      "total",
      "saldo",
      "dias_vencido"
    ];
  } else if (tipo === "inventario") {
    if (!b.permisos?.costos) throw new Error("Sin permiso para ver costos");
    filas = await sql`select p.sku, p.name nombre, coalesce(p.categoria_contable,'') categoria, l.qty_after::float cantidad, round(l.cost_after::numeric,4)::float costo_unit, round((l.qty_after*l.cost_after)::numeric,2)::float valor
      from (select distinct on (m.product_id) m.product_id, m.qty_after, m.cost_after from app.stock_moves m where m.at < ${fin} order by m.product_id, m.at desc, m.seq_prio desc, m.id desc) l
      join app.products p on p.id=l.product_id where abs(coalesce(l.qty_after,0)) > 0.0001 order by valor desc nulls last, p.sku`;
    cols = [
      "sku",
      "nombre",
      "categoria",
      "cantidad",
      "costo_unit",
      "valor"
    ];
  } else throw new Error("tipo debe ser ventas, compras, cxc, cxp o inventario");
  for (const k of [
    "subtotal",
    "iva",
    "total",
    "saldo",
    "valor",
    "cantidad"
  ])if (cols.includes(k)) tot[k] = mcRound(filas.reduce((a, r)=>a + (Number(r[k]) || 0), 0) * 100) / 100;
  if (tipo === "cxc") {
    const sm = (L)=>mcRound(L.reduce((a, r)=>a + r.saldo, 0) * 100) / 100;
    tot.saldo_normal = sm(filas.filter((r)=>r.grupo === "Cartera normal"));
    tot.saldo_judicial = sm(filas.filter((r)=>r.grupo !== "Cartera normal"));
  }
  if (tipo === "cxc" || tipo === "cxp") {
    const g = (a, z)=>mcRound(filas.filter((r)=>r.grupo !== "En proceso judicial" && r.dias_vencido >= a && r.dias_vencido <= z).reduce((s, r)=>s + r.saldo, 0) * 100) / 100;
    tot.aging = {
      "por_vencer": g(0, 0),
      "1_30": g(1, 30),
      "31_60": g(31, 60),
      "61_90": g(61, 90),
      "mas_90": g(91, 1e9)
    };
  }
  return {
    tipo,
    corte,
    desde: [
      "ventas",
      "compras"
    ].includes(tipo) ? desde : null,
    cols,
    filas,
    totales: tot,
    n: filas.length
  };
}
// b255: anticipos fuera; filtro customer_id (estado de cuenta). b254: cartera CxC por cliente (Cobranza). Solo lectura. Reglas: sin Rumi; saldo <= $0.05 = cerrado (oculto);
// vence = fecha factura + días de crédito de la FICHA del cliente (t871; sin excepciones por nombre).
export async function cartera(op, b, sql) {
  if (op !== "cxc_cartera") return null;
  const TZ = "America/Guayaquil";
  const filas = await sql`with f as (
      select s.id, s.order_number ov, coalesce(i.numero_sri, s.factura_sri, '') factura, c.id customer_id, c.name cliente, coalesce(c.ruc,'') ruc, coalesce(s.sales_rep,'') vendedor,
        coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date) fecha,
        coalesce(i.plazo_override, c.credit_days, 0) /* t871: ficha; r468: salvo excepción explícita de la factura */ plazo,
        s.total::numeric total,
        coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id),0) pagado,
        coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id and p.payment_method ilike 'RETENCI%'),0) retencion
      from app.sales_orders s join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
      where not s.is_quote and not s.is_cancelled and s.is_invoiced
        and coalesce(i.numero_sri, s.factura_sri, '') !~ '^\s*-?\s*$' -- anticipo (facturada sin N° de factura) fuera de cobranza, igual que Código.gs v56
        and (${b.customer_id || null}::uuid is null or c.id=${b.customer_id || null}::uuid))
    select id, ov, factura, customer_id, cliente, ruc, vendedor, fecha::text fecha, plazo, (fecha + plazo)::text vence,
      round(total,2)::float total, round(pagado,2)::float pagado, round(retencion,2)::float retencion, round(total-pagado,2)::float saldo,
      ((now() at time zone ${TZ})::date - (fecha + plazo)) dias
    from f where round(total-pagado,2) > 0.05 order by cliente, fecha`;
  // r563 (EFCH t1282): OV con plan de pagos → vence = primera cuota pendiente y la mora se calcula POR CUOTA.
  // r571c (EFCH t1317): vence::text y dias en SQL (antes c.* devolvía Date → String() «Thu Nov 26» → vence «-» y dias NaN|0=0 «VENCE HOY»).
  // Cuotas con seq/monto/abonado/pendiente/estado (FIFO de app.so_plan_cuotas), incluidas las pagadas (r.cuotas_todas) para el estado de cuenta.
  {
    const ids = filas.map((r)=>r.id);
    const cs = ids.length ? await sql`select p.sales_order_id::text so, c.seq, c.kind, c.vence::text vence, round(c.amount,2)::float monto, round(c.pagado,2)::float abonado,
        round(c.pendiente,2)::float pendiente, c.estado, ((now() at time zone ${TZ})::date - c.vence::date)::int dias
      from app.so_payment_plans p cross join lateral app.so_plan_cuotas(p.sales_order_id) c
      where p.sales_order_id = any(${ids}::uuid[]) and p.status in ('activo','cumplido') order by p.sales_order_id, c.seq` : [];
    const M = {};
    for (const c of cs)(M[c.so] ??= []).push(cuotaFila(c));
    for (const r of filas){
      const todas = M[String(r.id)];
      if (!todas || !todas.length) continue;
      const q = todas.filter((c)=>c.estado !== "pagada" && c.pendiente > 0.005);
      // el saldo real manda: si el plan no cuadra con el saldo (±0.05), se recorta/ajusta FIFO
      const sp = q.reduce((a, c)=>a + c.pendiente, 0);
      if (Math.abs(sp - r.saldo) > 0.05) {
        let rest = r.saldo;
        for(let k = q.length - 1; k >= 0; k--){
          const m = Math.max(0, Math.min(q[k].pendiente, rest));
          rest = mcRound((rest - m) * 100) / 100;
          q[k].abonado = mcRound((q[k].monto - m) * 100) / 100;
          q[k].pendiente = mcRound(m * 100) / 100;
          if (m <= 0.005) q[k].estado = "pagada";
        }
        if (rest > 0.005 && q.length) q[0].pendiente = mcRound((q[0].pendiente + rest) * 100) / 100;
      }
      const qq = q.filter((c)=>c.pendiente > 0.005);
      const n = todas.length;
      todas.forEach((c, i)=>{
        c.n = n;
        c.i = i + 1;
      });
      r.cuotas_todas = todas;
      if (!qq.length) continue;
      r.cuotas = qq;
      r.vence = qq[0].vence;
      r.dias = qq[0].dias;
    }
  }
  const B = (d)=>d <= 0 ? "por_vencer" : d <= 30 ? "d1_30" : d <= 60 ? "d31_60" : d <= 90 ? "d61_90" : "d90";
  const vacio = ()=>({
      por_vencer: 0,
      d1_30: 0,
      d31_60: 0,
      d61_90: 0,
      d90: 0
    });
  // b263: Rumi Drilling en bloque aparte «En proceso judicial» (saldo real, fuera de los totales normales)
  const jud = {
    etiqueta: "En proceso judicial",
    saldo: 0,
    facturas: [],
    clientes: []
  };
  const norm = filas.filter((r)=>{
    if (!/rumi/i.test(r.cliente || "")) return true;
    jud.saldo += r.saldo;
    jud.facturas.push(r);
    if (!jud.clientes.includes(r.cliente)) jud.clientes.push(r.cliente);
    return false;
  });
  const cli = {}, tot = {
    ...vacio(),
    saldo: 0,
    vencido: 0,
    facturas: norm.length
  };
  for (const r of norm){
    const k = r.customer_id;
    const c = cli[k] ??= {
      customer_id: k,
      cliente: r.cliente,
      ruc: r.ruc,
      vendedores: new Set(),
      ...vacio(),
      saldo: 0,
      vencido: 0,
      max_dias: -9999,
      facturas: []
    };
    for (const pz of r.cuotas || [
      {
        dias: r.dias,
        pendiente: r.saldo
      }
    ]){
      const bk = B(pz.dias);
      c[bk] += pz.pendiente;
      tot[bk] += pz.pendiente;
      if (pz.dias > 0) {
        c.vencido += pz.pendiente;
        tot.vencido += pz.pendiente;
      }
    }
    c.saldo += r.saldo;
    tot.saldo += r.saldo;
    c.max_dias = Math.max(c.max_dias, r.dias);
    if (r.vendedor) c.vendedores.add(r.vendedor);
    c.facturas.push(r);
  }
  const r2 = (x)=>mcRound(x * 100) / 100;
  const clientes = Object.values(cli).map((c)=>{
    for (const k of [
      "por_vencer",
      "d1_30",
      "d31_60",
      "d61_90",
      "d90",
      "saldo",
      "vencido"
    ])c[k] = r2(c[k]);
    c.vendedores = [
      ...c.vendedores
    ];
    return c;
  }).sort((a, b)=>b.vencido - a.vencido || b.saldo - a.saldo);
  for (const k of [
    "por_vencer",
    "d1_30",
    "d31_60",
    "d61_90",
    "d90",
    "saldo",
    "vencido"
  ])tot[k] = r2(tot[k]);
  jud.saldo = r2(jud.saldo);
  jud.customer_id = jud.facturas[0]?.customer_id || null;
  // b297: saldo a favor (pagado de más) por cliente, en órdenes no canceladas
  const favor = await sql`select c.id customer_id, c.name cliente, round(sum(x.pag - s.total),2)::float saldo_favor, json_agg(json_build_object('ov', s.order_number, 'id', s.id, 'favor', round(x.pag - s.total,2)) order by s.order_date) ordenes
      from app.sales_orders s join app.customers c on c.id=s.customer_id cross join lateral (select coalesce(sum(p.amount),0) pag from app.so_payments p where p.sales_order_id=s.id) x
      where not s.is_quote and not coalesce(s.is_cancelled,false) and x.pag - s.total > 0.005 and (${b.customer_id || null}::uuid is null or c.id=${b.customer_id || null}::uuid) group by 1,2 order by 3 desc`;
  return {
    hoy: new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10),
    totales: tot,
    clientes,
    judicial: jud,
    favor,
    resumen: {
      cartera_normal: tot.saldo,
      judicial: jud.saldo,
      total: r2(tot.saldo + jud.saldo)
    }
  };
}
// b286: catálogo de reportes estilo inFlow (solo lectura). tipo = id del reporte; filtros en b.f. Fechas America/Guayaquil.
async function reportesV2(tipo, b, sql) {
  const TZ = "America/Guayaquil";
  const ids = [
    "product_sales",
    "so_summary",
    "so_profit",
    "so_by_rep",
    "operations",
    "sales_tax",
    "price_list",
    "inventory",
    "historical",
    "aging",
    "stock_reorder",
    "customer_payments",
    "vendor_payments",
    "taxes",
    "po_returns"
  ]; // b297 po_returns (executor)
  if (!ids.includes(tipo)) return null;
  const f = b.f || {};
  const cos = !!b.permisos?.costos;
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const D = (x, d)=>{
    const s = String(x || d).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Fecha inválida");
    return s;
  };
  const hasta = D(f.hasta, hoy), desde = D(f.desde, hasta.slice(0, 5) + "01-01");
  const ini = sql`(${desde}::date::timestamp at time zone ${TZ})`, fin = sql`((${hasta}::date + 1)::timestamp at time zone ${TZ})`;
  const U = (a)=>(Array.isArray(a) ? a : a ? [
      a
    ] : []).filter((x)=>/^[0-9a-f-]{36}$/i.test(String(x)));
  const cli = U(f.clientes), prov = U(f.proveedores), bod = U(f.bodegas);
  const q = String(f.q || "").trim();
  const ql = "%" + q + "%";
  const cat = f.categoria && /^[0-9a-f-]{36}$/i.test(f.categoria) ? f.categoria : null;
  const marca = f.marca ? String(f.marca) : null;
  const fechaCol = f.fecha === "factura" ? sql`s.invoiced_date` : sql`s.order_date`;
  const soW = sql`not s.is_quote and not coalesce(s.is_cancelled,false) and ${fechaCol} >= ${ini} and ${fechaCol} < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[]))
    and (${f.vendedor || null}::text is null or s.sales_rep = ${f.vendedor || null}) and (${!f.facturadas} or s.is_invoiced) and (${!!f.sinRumi} = false or coalesce(c.name,'') not ilike '%rumi%')`;
  const costoSO = sql`coalesce((select sum(m.costo) from app.v_so_costo_rep m where m.doc_id=s.id and m.doc_type in ('so_pick','so_restock')), (select sum(l2.quantity*p2.unit_cost) from app.sales_order_lines l2 join app.products p2 on p2.id=l2.product_id where l2.sales_order_id=s.id and not coalesce(l2.is_discarded,false)))`;
  const C = (k, l, t = "t")=>({
      k,
      l,
      t
    });
  let cols = [], filas = [];
  if (tipo === "product_sales") {
    const g = [
      "producto",
      "cliente",
      "categoria",
      "mes",
      "marca"
    ].includes(f.agrupar) ? f.agrupar : "producto";
    const key = g === "cliente" ? sql`c.name` : g === "categoria" ? sql`coalesce(cg.name,'Sin categoría')` : g === "mes" ? sql`to_char(${fechaCol} at time zone ${TZ},'YYYY-MM')` : g === "marca" ? sql`coalesce(p.marca,'—')` : sql`p.sku||' · '||p.name`;
    filas = await sql`select ${key} grupo, max(p.sku) filter (where ${g === "producto"}) sku, max(cg.name) filter (where ${g === "producto"}) categoria, max(p.marca) filter (where ${g === "producto"}) marca, max(v.img) filter (where ${g === "producto"}) img,
        sum(l.quantity)::float cantidad, round(sum(l.subtotal),2)::float ventas, count(distinct s.id)::int ordenes,
        round(sum(coalesce((select sum(m.costo) from app.v_so_costo_rep m where m.doc_id=s.id and m.product_id=l.product_id and m.doc_type in ('so_pick','so_restock')), l.quantity*p.unit_cost)),2)::float costo
      from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id join app.products p on p.id=l.product_id left join app.categories cg on cg.id=p.category_id left join app.v_inventario_portal v on v."productId"=p.id
      where ${soW} and not coalesce(l.is_discarded,false) and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql})
      group by 1 order by ventas desc nulls last limit 3000`;
    for (const r of filas){
      r.utilidad = cos ? mcRound(((r.ventas || 0) - (r.costo || 0)) * 100) / 100 : null;
      r.margen = cos && r.ventas ? Math.round(r.utilidad / r.ventas * 1000) / 10 : null;
      if (!cos) r.costo = null;
    }
    cols = [
      C("grupo", g === "producto" ? "Producto" : g === "cliente" ? "Cliente" : g === "categoria" ? "Categoría" : g === "mes" ? "Mes" : "Marca"),
      ...g === "producto" ? [
        C("sku", "SKU"),
        C("categoria", "Categoría"),
        C("marca", "Marca")
      ] : [],
      C("cantidad", "Cantidad", "n"),
      C("ordenes", "Órdenes", "i"),
      C("ventas", "Ventas", "m"),
      ...cos ? [
        C("costo", "Costo", "m"),
        C("utilidad", "Utilidad", "m"),
        C("margen", "Margen %", "p")
      ] : []
    ];
  } else if (tipo === "so_summary" || tipo === "so_profit") {
    filas = await sql`select s.id, s.order_number orden, (s.order_date at time zone ${TZ})::date::text fecha, c.name cliente, s.estado, coalesce(s.factura_sri,'') factura, (s.invoiced_date at time zone ${TZ})::date::text fecha_factura,
        (s.due_date at time zone ${TZ})::date::text vence, coalesce(s.sales_rep,'') vendedor, s.subtotal::float subtotal, coalesce(s.discount_total,0)::float descuento, s.tax1::float iva, s.total::float total,
        coalesce(s.amount_paid,0)::float pagado, s.balance::float saldo, s.payment_status pago, ${cos ? costoSO : sql`null`}::float costo
      from app.sales_orders s left join app.customers c on c.id=s.customer_id where ${soW} and (${f.estado || null}::text is null or s.estado=${f.estado || null}) and (${q} = '' or (s.order_number||' '||coalesce(s.factura_sri,'')||' '||coalesce(c.name,'')) ilike ${ql})
      order by s.order_date desc limit 3000`;
    for (const r of filas){
      r.utilidad = cos ? mcRound(((r.subtotal || 0) - (r.costo || 0)) * 100) / 100 : null;
      r.margen = cos && r.subtotal ? Math.round(r.utilidad / r.subtotal * 1000) / 10 : null;
    }
    cols = tipo === "so_summary" ? [
      C("orden", "Orden"),
      C("fecha", "Fecha", "d"),
      C("cliente", "Cliente"),
      C("estado", "Estado"),
      C("factura", "Factura"),
      C("fecha_factura", "Fecha factura", "d"),
      C("vence", "Vence", "d"),
      C("vendedor", "Vendedor"),
      C("subtotal", "Subtotal", "m"),
      C("descuento", "Descuento", "m"),
      C("iva", "IVA", "m"),
      C("total", "Total", "m"),
      C("pagado", "Pagado", "m"),
      C("saldo", "Saldo", "m"),
      C("pago", "Estado de pago")
    ] : [
      C("orden", "Orden"),
      C("fecha", "Fecha", "d"),
      C("cliente", "Cliente"),
      C("factura", "Factura"),
      C("vendedor", "Vendedor"),
      C("subtotal", "Venta (sin IVA)", "m"),
      ...cos ? [
        C("costo", "Costo", "m"),
        C("utilidad", "Utilidad", "m"),
        C("margen", "Margen %", "p")
      ] : []
    ];
    if (tipo === "so_profit" && !cos) throw new Error("Sin permiso para ver costos");
  } else if (tipo === "so_by_rep") {
    filas = await sql`select coalesce(nullif(s.sales_rep,''),'Sin vendedor') vendedor, count(*)::int ordenes, count(distinct s.customer_id)::int clientes, round(sum(s.subtotal),2)::float subtotal, round(sum(s.tax1),2)::float iva, round(sum(s.total),2)::float total,
        round(sum(coalesce(s.balance,0)),2)::float saldo, ${cos ? sql`round(sum(${costoSO}),2)` : sql`null`}::float costo
      from app.sales_orders s left join app.customers c on c.id=s.customer_id where ${soW} group by 1 order by total desc`;
    for (const r of filas){
      r.utilidad = cos ? mcRound(((r.subtotal || 0) - (r.costo || 0)) * 100) / 100 : null;
      r.margen = cos && r.subtotal ? Math.round(r.utilidad / r.subtotal * 1000) / 10 : null;
    }
    cols = [
      C("vendedor", "Vendedor"),
      C("ordenes", "Órdenes", "i"),
      C("clientes", "Clientes", "i"),
      C("subtotal", "Subtotal", "m"),
      C("iva", "IVA", "m"),
      C("total", "Total", "m"),
      C("saldo", "Saldo", "m"),
      ...cos ? [
        C("costo", "Costo", "m"),
        C("utilidad", "Utilidad", "m"),
        C("margen", "Margen %", "p")
      ] : []
    ];
  } else if (tipo === "operations") {
    filas = await sql`select s.id, s.order_number orden, c.name cliente, (s.order_date at time zone ${TZ})::date::text fecha, (s.requested_ship_date at time zone ${TZ})::date::text requerida, s.estado,
        s.inventory_status inventario, s.payment_status pago, coalesce(s.factura_sri,'') factura, s.total::float total, s.balance::float saldo,
        greatest(0, (now() at time zone ${TZ})::date - (s.requested_ship_date at time zone ${TZ})::date) atraso
      from app.sales_orders s left join app.customers c on c.id=s.customer_id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(s.is_completed,false) and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and (${f.estado || null}::text is null or s.estado=${f.estado || null})
      order by s.requested_ship_date nulls last, s.order_date limit 2000`;
    cols = [
      C("orden", "Orden"),
      C("cliente", "Cliente"),
      C("fecha", "Fecha", "d"),
      C("requerida", "Fecha requerida", "d"),
      C("atraso", "Días de atraso", "i"),
      C("estado", "Estado"),
      C("inventario", "Inventario"),
      C("pago", "Pago"),
      C("factura", "Factura"),
      C("total", "Total", "m"),
      C("saldo", "Saldo", "m")
    ];
  } else if (tipo === "sales_tax" || tipo === "taxes") {
    const ven = await sql`select to_char(coalesce(i.invoiced_date,(s.invoiced_date at time zone ${TZ})::date),'YYYY-MM') mes, round(sum(coalesce(i.subtotal,s.subtotal)),2)::float base, round(sum(coalesce(i.iva,s.tax1)),2)::float iva, count(*)::int docs
      from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id left join app.customers c on c.id=s.customer_id where not s.is_quote and not coalesce(s.is_cancelled,false) and s.is_invoiced and s.invoiced_date >= ${ini} and s.invoiced_date < ${fin} group by 1`;
    const com = tipo === "taxes" ? await sql`select to_char(p.order_date at time zone ${TZ},'YYYY-MM') mes, round(sum(p.subtotal),2)::float base, round(sum(coalesce(p.tax1,0)),2)::float iva, count(*)::int docs from app.purchase_orders p where not p.is_quote and not coalesce(p.is_cancelled,false) and p.order_date >= ${ini} and p.order_date < ${fin} group by 1` : [];
    const M = {};
    for (const r of ven)M[r.mes] = {
      mes: r.mes,
      ventas_base: r.base,
      iva_cobrado: r.iva,
      facturas: r.docs,
      compras_base: 0,
      iva_pagado: 0,
      ocs: 0
    };
    for (const r of com){
      const x = M[r.mes] ??= {
        mes: r.mes,
        ventas_base: 0,
        iva_cobrado: 0,
        facturas: 0
      };
      x.compras_base = r.base;
      x.iva_pagado = r.iva;
      x.ocs = r.docs;
    }
    filas = Object.values(M).sort((a, b2)=>a.mes.localeCompare(b2.mes));
    for (const r of filas)r.neto = mcRound(((r.iva_cobrado || 0) - (r.iva_pagado || 0)) * 100) / 100;
    cols = tipo === "taxes" ? [
      C("mes", "Mes"),
      C("facturas", "Facturas", "i"),
      C("ventas_base", "Ventas (base)", "m"),
      C("iva_cobrado", "IVA cobrado", "m"),
      C("ocs", "OC", "i"),
      C("compras_base", "Compras (base)", "m"),
      C("iva_pagado", "IVA pagado", "m"),
      C("neto", "IVA neto", "m")
    ] : [
      C("mes", "Mes"),
      C("facturas", "Facturas", "i"),
      C("ventas_base", "Ventas (base)", "m"),
      C("iva_cobrado", "IVA cobrado", "m")
    ];
  } else if (tipo === "price_list") {
    const esq = U(f.esquemas);
    filas = await sql`select p.sku, p.name producto, cg.name categoria, p.marca, x.name esquema, x.markup::float markup, x.precio::float precio, ${cos ? sql`p.unit_cost::float` : sql`null::float`} costo
      from app.v_precios x join app.products p on p.id=x.product_id left join app.categories cg on cg.id=p.category_id
      where coalesce(p.is_active,true) and (${esq.length === 0} and x.is_default or x.price_list_id = any(${esq}::uuid[])) and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql})
      order by p.sku, x.name limit 20000`;
    cols = [
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("marca", "Marca"),
      C("esquema", "Esquema"),
      ...cos ? [
        C("costo", "Costo", "m"),
        C("markup", "Markup %", "p")
      ] : [],
      C("precio", "Precio", "m")
    ];
  } else if (tipo === "inventory") {
    const g = [
      "producto",
      "bodega",
      "sububicacion"
    ].includes(f.agrupar) ? f.agrupar : "sububicacion";
    filas = await sql`select p.sku, p.name producto, cg.name categoria, p.marca, ${g === "producto" ? sql`'Todas'` : sql`l.name`} bodega, ${g === "sububicacion" ? sql`coalesce(nullif(s.sublocation,''),'—')` : sql`''`} sububicacion,
        round(sum(s.quantity),4)::float cantidad, ${cos ? sql`p.unit_cost::float` : sql`null::float`} costo, ${cos ? sql`round(sum(s.quantity)*p.unit_cost,2)::float` : sql`null::float`} valor
      from app.stock_levels s join app.products p on p.id=s.product_id join app.locations l on l.id=s.location_id left join app.categories cg on cg.id=p.category_id
      where (${bod.length === 0} or s.location_id = any(${bod}::uuid[])) and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql})
      group by p.id, p.sku, p.name, cg.name, p.marca, p.unit_cost, 5, 6 having (${!f.conCero} = false or true) and (${!!f.conCero} or abs(sum(s.quantity))>0.0001) order by p.sku, 5, 6 limit 20000`;
    cols = [
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("marca", "Marca"),
      C("bodega", "Bodega"),
      ...g === "sububicacion" ? [
        C("sububicacion", "Sububicación")
      ] : [],
      C("cantidad", "Cantidad", "n"),
      ...cos ? [
        C("costo", "Costo unit.", "m"),
        C("valor", "Valor", "m")
      ] : []
    ];
  } else if (tipo === "historical") {
    if (!cos) throw new Error("Sin permiso para ver costos");
    if (f.agrupar === "bodega") {
      filas = await sql`with q as (select m.product_id, m.location_id, sum(m.qty) q from app.stock_moves m where m.at < ${fin} and m.location_id is not null group by 1,2 having abs(sum(m.qty))>0.0001),
          c as (select distinct on (m.product_id) m.product_id, m.cost_after from app.stock_moves m where m.at < ${fin} order by m.product_id, m.at desc, m.id desc)
        select p.sku, p.name producto, cg.name categoria, p.marca, l.name bodega, q.q::float cantidad, round(c.cost_after::numeric,4)::float costo, round((q.q*c.cost_after)::numeric,2)::float valor
        from q join app.products p on p.id=q.product_id left join c on c.product_id=q.product_id left join app.locations l on l.id=q.location_id left join app.categories cg on cg.id=p.category_id
        where (${bod.length === 0} or q.location_id = any(${bod}::uuid[])) and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql}) order by p.sku, l.name`;
      cols = [
        C("sku", "SKU"),
        C("producto", "Producto"),
        C("categoria", "Categoría"),
        C("marca", "Marca"),
        C("bodega", "Bodega"),
        C("cantidad", "Cantidad al " + hasta, "n"),
        C("costo", "Costo unit.", "m"),
        C("valor", "Valor", "m")
      ];
    } else {
      filas = await sql`select p.sku, p.name producto, cg.name categoria, p.marca, l.qty_after::float cantidad, round(l.cost_after::numeric,4)::float costo, round((l.qty_after*l.cost_after)::numeric,2)::float valor
      from (select distinct on (m.product_id) m.product_id, m.qty_after, m.cost_after from app.stock_moves m where m.at < ${fin} order by m.product_id, m.at desc, m.seq_prio desc, m.id desc) l
      join app.products p on p.id=l.product_id left join app.categories cg on cg.id=p.category_id where abs(coalesce(l.qty_after,0)) > 0.0001 and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql})
      order by valor desc nulls last, p.sku`;
      cols = [
        C("sku", "SKU"),
        C("producto", "Producto"),
        C("categoria", "Categoría"),
        C("marca", "Marca"),
        C("cantidad", "Cantidad al " + hasta, "n"),
        C("costo", "Costo unit.", "m"),
        C("valor", "Valor", "m")
      ];
    }
  } else if (tipo === "aging") {
    // capas FIFO: el stock actual se asigna a las entradas más recientes (recepción, ajuste +, manufactura, transferencia entrante)
    const st = await sql`select s.product_id, sum(s.quantity)::float q from app.stock_levels s where (${bod.length === 0} or s.location_id = any(${bod}::uuid[])) group by 1 having sum(s.quantity)>0.0001`;
    const pids = st.map((x)=>x.product_id);
    const ent = pids.length ? await sql`select product_id, (at at time zone ${TZ})::date::text f, qty::float q from app.stock_moves where product_id = any(${pids}::uuid[]) and qty>0 and doc_type in ('po_receive','adjust','mo_put','count','so_restock','opening') order by product_id, at desc` : [];
    const info = pids.length ? await sql`select p.id, p.sku, p.name, cg.name categoria, p.marca, p.unit_cost::float c from app.products p left join app.categories cg on cg.id=p.category_id where p.id = any(${pids}::uuid[]) and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql})` : [];
    const E = {};
    for (const e of ent)(E[e.product_id] ??= []).push(e);
    const I = {};
    for (const x of info)I[x.id] = x;
    const dias = (d)=>Math.floor((Date.parse(hoy) - Date.parse(d)) / 864e5);
    for (const s of st){
      const p = I[s.product_id];
      if (!p) continue;
      let rest = s.q;
      const r = {
        sku: p.sku,
        producto: p.name,
        categoria: p.categoria,
        marca: p.marca,
        cantidad: s.q,
        b0: 0,
        b30: 0,
        b60: 0,
        b90: 0
      };
      for (const e of E[s.product_id] || []){
        if (rest <= 0) break;
        const t = Math.min(rest, e.q);
        rest -= t;
        const d = dias(e.f);
        r[d <= 30 ? "b0" : d <= 60 ? "b30" : d <= 90 ? "b60" : "b90"] += t;
      }
      if (rest > 0) r.b90 += rest;
      if (f.valor && cos) for (const k of [
        "b0",
        "b30",
        "b60",
        "b90"
      ])r[k] = mcRound(r[k] * (p.c || 0) * 100) / 100;
      filas.push(r);
    }
    filas.sort((a, b2)=>b2.b90 - a.b90);
    const t = f.valor && cos ? "m" : "n";
    cols = [
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("marca", "Marca"),
      C("cantidad", "Cantidad", "n"),
      C("b0", "0–30 días", t),
      C("b30", "31–60 días", t),
      C("b60", "61–90 días", t),
      C("b90", "90+ días", t)
    ];
  } else if (tipo === "stock_reorder") {
    filas = await sql`select p.sku, p.name producto, cg.name categoria, p.marca, coalesce(v.stock,0)::float stock, coalesce(v.ped_q,0)::float en_pedido, coalesce(v.v365,0)::float vendido_365,
        coalesce((select sum(r.reorder_point) from app.product_reorder r where r.product_id=p.id and r.enabled),0)::float punto, coalesce((select sum(r.reorder_qty) from app.product_reorder r where r.product_id=p.id and r.enabled),0)::float cant_reorden
      from app.products p left join app.v_inventario_portal v on v."productId"=p.id left join app.categories cg on cg.id=p.category_id
      where coalesce(p.is_active,true) and p.item_type='stockedProduct' and (${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql}) order by p.sku limit 5000`;
    for (const r of filas){
      r.sugerido = r.punto > 0 && r.stock + r.en_pedido <= r.punto ? Math.max(r.cant_reorden, r.punto - r.stock - r.en_pedido) : 0;
    }
    if (f.soloReorden) filas = filas.filter((r)=>r.sugerido > 0);
    cols = [
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("marca", "Marca"),
      C("stock", "Disponible", "n"),
      C("en_pedido", "En pedido", "n"),
      C("vendido_365", "Vendido 365 días", "n"),
      C("punto", "Punto de reorden", "n"),
      C("cant_reorden", "Cantidad de reorden", "n"),
      C("sugerido", "Sugerido a pedir", "n")
    ];
  } else if (tipo === "customer_payments") {
    if (f.modo === "cxc") {
      const r = await sql`select s.order_number orden, coalesce(i.numero_sri,s.factura_sri,'') factura, c.name cliente, coalesce(i.invoiced_date,(s.invoiced_date at time zone ${TZ})::date)::text fecha, coalesce(i.due_date,(s.due_date at time zone ${TZ})::date)::text vence,
          s.total::float total, round((s.total - coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id and p.date_paid < ${fin}),0))::numeric,2)::float saldo,
          (select max(p.date_paid at time zone ${TZ})::date::text from app.so_payments p where p.sales_order_id=s.id) ultimo_pago
        from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
        where not s.is_quote and not coalesce(s.is_cancelled,false) and s.is_invoiced and s.invoiced_date < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and (${!!f.sinRumi} = false or coalesce(c.name,'') not ilike '%rumi%')`;
      filas = r.filter((x)=>x.saldo > 0.05).map((x)=>({
          ...x,
          dias: x.vence ? Math.floor((Date.parse(hasta) - Date.parse(x.vence)) / 864e5) : null
        })).sort((a, b2)=>(b2.dias ?? -1e9) - (a.dias ?? -1e9));
      cols = [
        C("cliente", "Cliente"),
        C("orden", "Orden"),
        C("factura", "Factura"),
        C("fecha", "Fecha factura", "d"),
        C("vence", "Vence", "d"),
        C("dias", "Días vencido", "i"),
        C("total", "Total", "m"),
        C("saldo", "Saldo", "m"),
        C("ultimo_pago", "Último pago", "d")
      ];
    } else {
      filas = await sql`select (p.date_paid at time zone ${TZ})::date::text fecha, c.name cliente, s.order_number orden, coalesce(s.factura_sri,'') factura, coalesce(p.payment_method,'') metodo, coalesce(p.reference_number,'') referencia, p.amount::float monto, coalesce(p.remarks,'') nota
        from app.so_payments p join app.sales_orders s on s.id=p.sales_order_id left join app.customers c on c.id=s.customer_id
        where p.date_paid >= ${ini} and p.date_paid < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and (${f.metodo || null}::text is null or p.payment_method=${f.metodo || null}) order by p.date_paid desc limit 5000`;
      cols = [
        C("fecha", "Fecha", "d"),
        C("cliente", "Cliente"),
        C("orden", "Orden"),
        C("factura", "Factura"),
        C("metodo", "Forma de pago"),
        C("referencia", "Referencia"),
        C("monto", "Monto", "m"),
        C("nota", "Nota")
      ];
    }
  } else if (tipo === "vendor_payments") {
    filas = await sql`select (p.date_paid at time zone ${TZ})::date::text fecha, v.name proveedor, o.order_number orden, coalesce(o.factura_proveedor,'') factura, coalesce(p.payment_method,'') metodo, coalesce(p.payment_type,'') tipo, coalesce(p.reference_number,'') referencia, p.amount::float monto
      from app.po_payments p join app.purchase_orders o on o.id=p.purchase_order_id left join app.vendors v on v.id=o.vendor_id
      where p.date_paid >= ${ini} and p.date_paid < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[])) order by p.date_paid desc limit 5000`;
    cols = [
      C("fecha", "Fecha", "d"),
      C("proveedor", "Proveedor"),
      C("orden", "OC"),
      C("factura", "Factura proveedor"),
      C("metodo", "Forma de pago"),
      C("tipo", "Tipo"),
      C("referencia", "Referencia"),
      C("monto", "Monto", "m")
    ];
  } else if (tipo === "po_returns") {
    filas = await sql`select (r.return_date at time zone ${TZ})::date::text fecha, v.name proveedor, o.order_number orden, p.sku, p.name producto, pv.img, lo.name bodega, coalesce(r.sublocation,'') sububicacion, r.quantity::float cantidad,
        ${cos ? sql`round(r.quantity * coalesce((select sum(l.subtotal)/nullif(sum(l.quantity),0) from app.po_lines l where l.purchase_order_id=o.id and l.product_id=r.product_id),0),2)::float` : sql`null::float`} valor, coalesce(r.motivo,'') motivo, coalesce(r.created_by,'') usuario
      from app.po_return_lines r join app.purchase_orders o on o.id=r.purchase_order_id left join app.vendors v on v.id=o.vendor_id join app.products p on p.id=r.product_id left join app.v_inventario_portal pv on pv."productId"=p.id left join app.locations lo on lo.id=r.location_id
      where not coalesce(o.is_cancelled,false) and r.return_date >= ${ini} and r.return_date < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[])) and (${q} = '' or app.mc_match(p.busca, ${q})) order by r.return_date desc limit 5000`;
    cols = [
      C("fecha", "Fecha", "d"),
      C("proveedor", "Proveedor"),
      C("orden", "OC"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("bodega", "Bodega"),
      C("sububicacion", "Sububicación"),
      C("cantidad", "Cantidad", "n"),
      ...cos ? [
        C("valor", "Valor (costo OC)", "m")
      ] : [],
      C("motivo", "Motivo"),
      C("usuario", "Usuario")
    ];
  }
  const totales = {};
  for (const c of cols)if ([
    "m",
    "n",
    "i"
  ].includes(c.t) && !/^(dias|atraso|margen)$/.test(c.k)) totales[c.k] = mcRound(filas.reduce((a, r)=>a + (Number(r[c.k]) || 0), 0) * 100) / 100;
  if (totales.ventas != null && totales.utilidad != null) totales.margen = totales.ventas ? Math.round(totales.utilidad / totales.ventas * 1000) / 10 : null;
  if (totales.subtotal != null && totales.utilidad != null) totales.margen = totales.subtotal ? Math.round(totales.utilidad / totales.subtotal * 1000) / 10 : null;
  return {
    v2: true,
    tipo,
    desde,
    hasta,
    cols,
    filas,
    totales,
    n: filas.length
  };
}
// b290: reportes estilo inFlow faltantes (Compras, Manufactura, Auditoría, Reorden, Pagos, Ventas). Solo lectura. Fechas America/Guayaquil.
// Rumi Drilling se excluye por defecto en ventas/pagos (f.incluirRumi=true para incluirlo); en CxC se separa como «En proceso judicial».
const IDS_V3 = [
  "po_summary",
  "po_details",
  "vendors_summary",
  "vendors_details",
  "po_status",
  "purchasing_tax",
  "inventory_duration",
  "reorder_point",
  "product_sales_details",
  "sales_tax_detail",
  "so_backorder",
  "sales_returns",
  "sales_traceability",
  "cust_pay_summary",
  "cust_pay_by_order",
  "cust_pay_details",
  "vendor_payment_details",
  "mo_summary",
  "mo_materials",
  "mo_finished",
  "materials_variance",
  "wip_cost",
  "mo_timesheet",
  "op_variance",
  "mo_ops_curso",
  "inv_movement_summary",
  "inv_movement_details",
  "product_cost",
  "total_cost_log",
  "stock_count",
  "stock_transfers",
  "stock_adjustments",
  "user_actions"
];
async function reportesV3(tipo, b, sql) {
  if (!IDS_V3.includes(tipo)) return null;
  const TZ = "America/Guayaquil";
  const f = b.f || {};
  const cos = !!b.permisos?.costos;
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const D = (x, d)=>{
    const s = String(x || d).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Fecha inválida");
    return s;
  };
  const hasta = D(f.hasta, hoy), desde = D(f.desde, hasta.slice(0, 5) + "01-01");
  const ini = sql`(${desde}::date::timestamp at time zone ${TZ})`, fin = sql`((${hasta}::date + 1)::timestamp at time zone ${TZ})`;
  const U = (a)=>(Array.isArray(a) ? a : a ? [
      a
    ] : []).filter((x)=>/^[0-9a-f-]{36}$/i.test(String(x)));
  const cli = U(f.clientes), prov = U(f.proveedores), bod = U(f.bodegas), prods = U(f.productos);
  const q = String(f.q || "").trim();
  const ql = "%" + q + "%";
  const cat = f.categoria && /^[0-9a-f-]{36}$/i.test(f.categoria) ? f.categoria : null;
  const marca = f.marca ? String(f.marca) : null;
  const pW = sql`(${cat}::uuid is null or p.category_id=${cat}::uuid) and (${marca}::text is null or p.marca=${marca}) and (${prods.length === 0} or p.id = any(${prods}::uuid[])) and (${q} = '' or (p.sku||' '||p.name) ilike ${ql})`;
  const rumiOk = sql`(${!!f.incluirRumi} or coalesce(c.name,'') not ilike '%rumi%')`;
  const needCos = ()=>{
    if (!cos) throw new Error("Sin permiso para ver costos");
  };
  const C = (k, l, t = "t")=>({
      k,
      l,
      t
    });
  const r2 = (x)=>mcRound((x || 0) * 100) / 100;
  const dd = (col)=>sql`(${col} at time zone ${TZ})::date::text`;
  const estado = f.estado ? String(f.estado) : null;
  let cols = [], filas = [];
  // ---------------- COMPRAS ----------------
  if (tipo === "po_summary") {
    filas = await sql`select o.order_number orden, ${dd(sql`o.order_date`)} fecha, v.name proveedor, coalesce(o.factura_proveedor,'') factura, o.estado, o.inventory_status inventario, o.payment_status pago,
        (o.due_date at time zone ${TZ})::date::text vence, coalesce(o.subtotal,0)::float subtotal, coalesce(o.tax1,0)::float iva, coalesce(o.freight,0)::float flete, coalesce(o.total,0)::float total,
        coalesce(o.amount_paid,0)::float pagado, coalesce(o.balance,0)::float saldo
      from app.purchase_orders o left join app.vendors v on v.id=o.vendor_id
      where not o.is_quote and not coalesce(o.is_cancelled,false) and o.order_date >= ${ini} and o.order_date < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[]))
        and (${estado}::text is null or o.estado=${estado} or o.inventory_status=${estado} or o.payment_status=${estado}) and (${q} = '' or (o.order_number||' '||coalesce(v.name,'')||' '||coalesce(o.factura_proveedor,'')) ilike ${ql})
      order by o.order_date desc limit 5000`;
    cols = [
      C("orden", "OC"),
      C("fecha", "Fecha", "d"),
      C("proveedor", "Proveedor"),
      C("factura", "Factura proveedor"),
      C("inventario", "Estado inventario"),
      C("pago", "Estado de pago"),
      C("vence", "Vence", "d"),
      C("subtotal", "Subtotal", "m"),
      C("iva", "IVA", "m"),
      C("flete", "Flete", "m"),
      C("total", "Total", "m"),
      C("pagado", "Pagado", "m"),
      C("saldo", "Saldo", "m")
    ];
  } else if (tipo === "po_details") {
    filas = await sql`select o.order_number orden, ${dd(sql`o.order_date`)} fecha, v.name proveedor, p.sku, p.name producto, cg.name categoria, coalesce(l.vendor_item_code,'') codigo_proveedor,
        l.quantity::float cantidad, l.unit_price::float precio, coalesce(l.discount_pct,0)::float descuento, l.subtotal::float subtotal
      from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id left join app.vendors v on v.id=o.vendor_id join app.products p on p.id=l.product_id left join app.categories cg on cg.id=p.category_id
      where not o.is_quote and not coalesce(o.is_cancelled,false) and o.order_date >= ${ini} and o.order_date < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[])) and ${pW}
      order by o.order_date desc, o.order_number, l.line_num limit 20000`;
    cols = [
      C("orden", "OC"),
      C("fecha", "Fecha", "d"),
      C("proveedor", "Proveedor"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("codigo_proveedor", "Código proveedor"),
      C("cantidad", "Cantidad", "n"),
      C("precio", "Precio unit.", "m"),
      C("descuento", "Desc. %", "p"),
      C("subtotal", "Subtotal", "m")
    ];
  } else if (tipo === "vendors_summary") {
    filas = await sql`select v.name proveedor, coalesce(v.ruc,'') ruc, coalesce(v.contact_name,'') contacto, coalesce(v.email,'') email, coalesce(v.phone,'') telefono, v.credit_days dias_credito,
        coalesce(v.banco,'') banco, coalesce(v.numero_cuenta,'') cuenta, coalesce(v.lead_time_days,0)::int lead_time,
        (select count(*) from app.purchase_orders o where o.vendor_id=v.id and not o.is_quote and not coalesce(o.is_cancelled,false) and o.order_date >= ${ini} and o.order_date < ${fin})::int ocs,
        coalesce((select sum(o.total) from app.purchase_orders o where o.vendor_id=v.id and not o.is_quote and not coalesce(o.is_cancelled,false) and o.order_date >= ${ini} and o.order_date < ${fin}),0)::float comprado,
        coalesce((select sum(o.balance) from app.purchase_orders o where o.vendor_id=v.id and not o.is_quote and not coalesce(o.is_cancelled,false)),0)::float saldo
      from app.vendors v where (${!!f.inactivos} or coalesce(v.is_active,true)) and (${prov.length === 0} or v.id = any(${prov}::uuid[])) and (${q} = '' or (v.name||' '||coalesce(v.ruc,'')) ilike ${ql}) order by comprado desc, v.name`;
    cols = [
      C("proveedor", "Proveedor"),
      C("ruc", "RUC"),
      C("contacto", "Contacto"),
      C("email", "Email"),
      C("telefono", "Teléfono"),
      C("dias_credito", "Días crédito", "i"),
      C("lead_time", "Lead time (días)", "i"),
      C("banco", "Banco"),
      C("cuenta", "# Cuenta"),
      C("ocs", "OC en el periodo", "i"),
      C("comprado", "Comprado en el periodo", "m"),
      C("saldo", "Saldo por pagar", "m")
    ];
  } else if (tipo === "vendors_details") {
    filas = await sql`select v.name proveedor, p.sku, p.name producto, cg.name categoria, coalesce(pv.vendor_item_code,'') codigo_proveedor, pv.cost::float costo_proveedor, coalesce(pv.lead_time_days, v.lead_time_days)::int lead_time,
        (select ${dd(sql`max(o.order_date)`)} from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id where l.product_id=p.id and o.vendor_id=v.id and not o.is_quote and not coalesce(o.is_cancelled,false)) ultima_compra,
        (select l.unit_price::float from app.po_lines l join app.purchase_orders o on o.id=l.purchase_order_id where l.product_id=p.id and o.vendor_id=v.id and not o.is_quote and not coalesce(o.is_cancelled,false) order by o.order_date desc limit 1) ultimo_precio
      from app.product_vendors pv join app.vendors v on v.inflow_id=pv.vendor_inflow_id join app.products p on p.id=pv.product_id left join app.categories cg on cg.id=p.category_id
      where (${prov.length === 0} or v.id = any(${prov}::uuid[])) and ${pW} order by v.name, p.sku limit 20000`;
    cols = [
      C("proveedor", "Proveedor"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("codigo_proveedor", "Código proveedor"),
      C("costo_proveedor", "Costo proveedor", "m"),
      C("lead_time", "Lead time (días)", "i"),
      C("ultima_compra", "Última compra", "d"),
      C("ultimo_precio", "Último precio", "m")
    ];
  } else if (tipo === "po_status") {
    filas = await sql`with l as (select l.purchase_order_id, l.product_id, sum(l.quantity) q from app.po_lines l group by 1,2),
        r as (select purchase_order_id, product_id, sum(quantity) q, max(receive_date) f from app.po_receive_lines group by 1,2)
      select o.order_number orden, p.sku, p.name producto, o.inventory_status inventario, o.payment_status pago, ${dd(sql`o.order_date`)} fecha, v.name proveedor,
        l.q::float esperado, coalesce(r.q,0)::float recibido, greatest(l.q - coalesce(r.q,0),0)::float pendiente, ${dd(sql`r.f`)} ultima_recepcion
      from l join app.purchase_orders o on o.id=l.purchase_order_id left join r on r.purchase_order_id=l.purchase_order_id and r.product_id=l.product_id left join app.vendors v on v.id=o.vendor_id join app.products p on p.id=l.product_id
      where not o.is_quote and not coalesce(o.is_cancelled,false) and o.order_date >= ${ini} and o.order_date < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[])) and ${pW}
        and (${estado}::text is null or o.inventory_status=${estado} or o.payment_status=${estado}) and (${!f.soloPendiente} or l.q - coalesce(r.q,0) > 0.0001)
      order by o.order_date desc, o.order_number, p.sku limit 20000`;
    cols = [
      C("orden", "OC"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("inventario", "Estado inventario"),
      C("pago", "Estado de pago"),
      C("fecha", "Fecha", "d"),
      C("proveedor", "Proveedor"),
      C("esperado", "Cantidad esperada", "n"),
      C("recibido", "Recibido", "n"),
      C("pendiente", "Pendiente", "n"),
      C("ultima_recepcion", "Última recepción", "d")
    ];
  } else if (tipo === "purchasing_tax") {
    filas = await sql`select case when coalesce(o.tax1,0)=0 then 'Sin IVA 0%' else 'IVA '||round(o.tax1/nullif(o.subtotal,0)*100)::int||'%' end esquema, o.order_number orden, v.name proveedor, ${dd(sql`o.order_date`)} fecha,
        coalesce(o.factura_proveedor,'') factura, coalesce(o.subtotal,0)::float subtotal, case when coalesce(o.tax1,0)<>0 then coalesce(o.subtotal,0) else 0 end::float gravado, coalesce(o.tax1,0)::float iva, 0::float imp2, coalesce(o.freight,0)::float flete, coalesce(o.total,0)::float total
      from app.purchase_orders o left join app.vendors v on v.id=o.vendor_id
      where not o.is_quote and not coalesce(o.is_cancelled,false) and o.order_date >= ${ini} and o.order_date < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[]))
        and (${!f.soloPagadas} or o.payment_status='paid') and (${f.esquema || null}::text is null or (case when coalesce(o.tax1,0)=0 then 'Sin IVA 0%' else 'IVA '||round(o.tax1/nullif(o.subtotal,0)*100)::int||'%' end)=${f.esquema || null})
      order by 1, o.order_date limit 10000`;
    cols = [
      C("esquema", "Esquema de impuesto"),
      C("orden", "OC"),
      C("proveedor", "Proveedor"),
      C("fecha", "Fecha", "d"),
      C("factura", "Factura proveedor"),
      C("subtotal", "Subtotal", "m"),
      C("gravado", "Base gravada", "m"),
      C("iva", "IVA (primario)", "m"),
      C("imp2", "Impuesto secundario", "m"),
      C("flete", "Flete", "m"),
      C("total", "Total", "m")
    ];
  // ---------------- REORDEN ----------------
  } else if (tipo === "inventory_duration" || tipo === "reorder_point") {
    const dias = Math.max(1, Math.min(3650, Number(f.dias) || 90));
    const seg = Math.max(0, Number(f.seguridad ?? 50)) / 100;
    filas = await sql`with u as (select m.product_id, -sum(m.qty) q from app.stock_moves m where m.doc_type in ('so_pick','so_restock','mo_pick') and m.at >= now() - make_interval(days => ${dias}) and (${bod.length === 0} or m.location_id = any(${bod}::uuid[])) group by 1)
      select p.sku, p.name producto, cg.name categoria, p.marca, (current_date - ${dias}::int)::text inicio, greatest(coalesce(u.q,0),0)::float usado,
        coalesce(v.stock,0)::float stock, coalesce(v.ped_q,0)::float en_pedido, (coalesce(v.stock,0)+coalesce(v.ped_q,0))::float anticipado,
        coalesce((select max(coalesce(pv.lead_time_days, vv.lead_time_days)) from app.product_vendors pv left join app.vendors vv on vv.inflow_id=pv.vendor_inflow_id where pv.product_id=p.id), (select vv.lead_time_days from app.vendors vv where vv.id=p.last_vendor_id), 0)::int lead_time,
        coalesce((select sum(r.reorder_point) from app.product_reorder r where r.product_id=p.id and r.enabled),0)::float punto
      from app.products p left join u on u.product_id=p.id left join app.v_inventario_portal v on v."productId"=p.id left join app.categories cg on cg.id=p.category_id
      where coalesce(p.is_active,true) and p.item_type='stockedProduct' and ${pW} and (${prov.length === 0} or p.last_vendor_id = any(${prov}::uuid[]) or exists (select 1 from app.product_vendors pv join app.vendors vv on vv.inflow_id=pv.vendor_inflow_id where pv.product_id=p.id and vv.id = any(${prov}::uuid[])))
      order by p.sku limit 10000`;
    for (const r of filas){
      r.diario = mcRound(r.usado / dias * 10000) / 10000;
      if (tipo === "inventory_duration") {
        r.duracion = r.diario > 0 ? Math.floor(r.anticipado / r.diario) : null;
        r.agotado = r.duracion != null ? new Date(Date.parse(hoy) + r.duracion * 864e5).toISOString().slice(0, 10) : null;
      } else {
        r.ltd = mcRound(r.diario * r.lead_time * 100) / 100;
        r.seguridad = mcRound(r.ltd * seg * 100) / 100;
        r.recomendado = Math.ceil(r.ltd + r.seguridad);
      }
    }
    if (f.soloConUso) filas = filas.filter((r)=>r.usado > 0);
    if (tipo === "inventory_duration") {
      filas.sort((a, b2)=>(a.duracion ?? 1e12) - (b2.duracion ?? 1e12));
      cols = [
        C("sku", "SKU"),
        C("producto", "Producto"),
        C("categoria", "Categoría"),
        C("inicio", "Fecha inicio", "d"),
        C("usado", "Cantidad usada", "n"),
        C("anticipado", "Cantidad anticipada", "n"),
        C("duracion", "Duración est. (días)", "i"),
        C("agotado", "Fecha est. sin stock", "d")
      ];
    } else cols = [
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("diario", "Demanda diaria prom.", "n"),
      C("lead_time", "Lead time (días)", "i"),
      C("ltd", "Demanda en lead time", "n"),
      C("seguridad", "Stock de seguridad", "n"),
      C("recomendado", "Punto de reorden recomendado", "n"),
      C("punto", "Punto de reorden actual", "n")
    ];
  // ---------------- VENTAS ----------------
  } else if (tipo === "product_sales_details") {
    const fechaCol = f.fecha === "factura" ? sql`s.invoiced_date` : sql`s.order_date`;
    filas = await sql`select ${dd(fechaCol)} fecha, s.order_number orden, c.name cliente, coalesce(s.sales_rep,'') vendedor, p.sku, p.name producto, cg.name categoria, p.marca, l.quantity::float cantidad, l.unit_price::float precio,
        coalesce(l.discount_pct,0)::float descuento, l.subtotal::float subtotal, ${cos ? sql`round(coalesce((select sum(m.costo) from app.v_so_costo_rep m where m.doc_id=s.id and m.product_id=l.product_id and m.doc_type in ('so_pick','so_restock')), l.quantity*p.unit_cost),2)` : sql`null`}::float costo
      from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id join app.products p on p.id=l.product_id left join app.categories cg on cg.id=p.category_id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(l.is_discarded,false) and ${fechaCol} >= ${ini} and ${fechaCol} < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and ${rumiOk} and ${pW}
        and (${!f.facturadas} or s.is_invoiced) order by ${fechaCol} desc, s.order_number, l.line_num limit 20000`;
    for (const r of filas){
      r.utilidad = cos ? r2(r.subtotal - (r.costo || 0)) : null;
      r.margen = cos && r.subtotal ? Math.round(r.utilidad / r.subtotal * 1000) / 10 : null;
    }
    cols = [
      C("fecha", "Fecha", "d"),
      C("orden", "Orden"),
      C("cliente", "Cliente"),
      C("vendedor", "Vendedor"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("cantidad", "Cantidad", "n"),
      C("precio", "Precio unit.", "m"),
      C("descuento", "Desc. %", "p"),
      C("subtotal", "Subtotal", "m"),
      ...cos ? [
        C("costo", "Costo", "m"),
        C("utilidad", "Utilidad", "m"),
        C("margen", "Margen %", "p")
      ] : []
    ];
  } else if (tipo === "sales_tax_detail") {
    filas = await sql`select case when coalesce(coalesce(i.iva,s.tax1),0)=0 then 'Sin IVA 0%' else 'IVA '||coalesce(nullif(s.tax1_rate,0), round(coalesce(i.iva,s.tax1)/nullif(coalesce(i.subtotal,s.subtotal),0)*100))::int||'%' end esquema,
        s.order_number orden, coalesce(i.numero_sri,s.factura_sri,'') factura, c.name cliente, coalesce(i.invoiced_date,(s.invoiced_date at time zone ${TZ})::date)::text fecha_factura,
        coalesce(i.subtotal,s.subtotal)::float subtotal, case when coalesce(i.iva,s.tax1,0)<>0 then coalesce(i.subtotal,s.subtotal) else 0 end::float gravado, coalesce(i.iva,s.tax1,0)::float iva, coalesce(s.tax2,0)::float imp2, coalesce(s.freight,0)::float flete, coalesce(i.total,s.total)::float total
      from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id left join app.customers c on c.id=s.customer_id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and s.is_invoiced and s.invoiced_date >= ${ini} and s.invoiced_date < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and ${rumiOk}
        and (${estado}::text is null or s.payment_status=${estado}) order by 1, 5, 2 limit 10000`;
    if (f.esquema) filas = filas.filter((r)=>r.esquema === f.esquema);
    cols = [
      C("esquema", "Esquema de impuesto"),
      C("orden", "Orden"),
      C("factura", "Factura"),
      C("cliente", "Cliente"),
      C("fecha_factura", "Fecha factura", "d"),
      C("subtotal", "Subtotal", "m"),
      C("gravado", "Base gravada", "m"),
      C("iva", "IVA (primario)", "m"),
      C("imp2", "Impuesto secundario", "m"),
      C("flete", "Flete", "m"),
      C("total", "Total", "m")
    ];
  } else if (tipo === "so_backorder") {
    filas = await sql`with l as (select l.sales_order_id, l.product_id, sum(l.quantity) q, max(l.unit_price) precio from app.sales_order_lines l where not coalesce(l.is_discarded,false) and l.product_id is not null group by 1,2),
        k as (select m.doc_id, m.product_id, -sum(m.qty) q from app.v_so_kardex_rep m where m.doc_type in ('so_pick','so_restock') group by 1,2)
      select c.name cliente, s.order_number orden, ${dd(sql`s.order_date`)} fecha, ${dd(sql`s.requested_ship_date`)} requerida, p.sku, p.name producto, l.q::float pedido, coalesce(k.q,0)::float despachado,
        greatest(l.q-coalesce(k.q,0),0)::float pendiente, round(greatest(l.q-coalesce(k.q,0),0)*l.precio,2)::float valor_pendiente, coalesce(v.stock,0)::float disponible
      from l join app.sales_orders s on s.id=l.sales_order_id left join k on k.doc_id=l.sales_order_id and k.product_id=l.product_id left join app.customers c on c.id=s.customer_id join app.products p on p.id=l.product_id left join app.v_inventario_portal v on v."productId"=p.id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(s.is_completed,false) and p.item_type='stockedProduct' and l.q-coalesce(k.q,0) > 0.0001
        and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and ${rumiOk} and ${pW} order by c.name, s.order_date limit 10000`;
    cols = [
      C("cliente", "Cliente"),
      C("orden", "Orden"),
      C("fecha", "Fecha", "d"),
      C("requerida", "Fecha requerida", "d"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("pedido", "Pedido", "n"),
      C("despachado", "Despachado", "n"),
      C("pendiente", "Pendiente", "n"),
      C("valor_pendiente", "Valor pendiente", "m"),
      C("disponible", "Disponible en stock", "n")
    ];
  } else if (tipo === "sales_returns") {
    filas = await sql`select s.order_number orden, c.name cliente, p.sku, p.name producto, ${dd(sql`s.order_date`)} fecha_orden, ${dd(sql`r.restock_date`)} fecha_devolucion, r.quantity::float cantidad,
        round(r.quantity*coalesce((select l.subtotal/nullif(l.quantity,0) from app.sales_order_lines l where l.sales_order_id=s.id and l.product_id=r.product_id order by l.line_num limit 1),0),2)::float monto
      from app.so_restock_lines r join app.sales_orders s on s.id=r.sales_order_id left join app.customers c on c.id=s.customer_id join app.products p on p.id=r.product_id
      where r.restock_date >= ${ini} and r.restock_date < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and ${rumiOk} and ${pW} order by r.restock_date desc limit 10000`;
    cols = [
      C("orden", "Orden"),
      C("cliente", "Cliente"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("fecha_orden", "Fecha orden", "d"),
      C("fecha_devolucion", "Fecha devolución", "d"),
      C("cantidad", "Cantidad devuelta", "n"),
      C("monto", "Monto devuelto", "m")
    ];
  } else if (tipo === "sales_traceability") {
    const serie = String(f.serie || "").trim();
    filas = await sql`select p.sku, p.name producto, x.serie, s.order_number orden, ${dd(sql`s.order_date`)} fecha, c.name cliente, coalesce(s.contact_name, c.contact_name,'') contacto, coalesce(s.email, c.email,'') email
      from app.sales_order_lines l cross join lateral unnest(l.serials) x(serie) join app.sales_orders s on s.id=l.sales_order_id left join app.customers c on c.id=s.customer_id join app.products p on p.id=l.product_id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and (${serie} = '' or x.serie ilike ${"%" + serie + "%"}) and ${pW} order by s.order_date desc limit 5000`;
    cols = [
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("serie", "Serie"),
      C("orden", "Orden"),
      C("fecha", "Fecha", "d"),
      C("cliente", "Cliente"),
      C("contacto", "Contacto"),
      C("email", "Email")
    ];
  // ---------------- PAGOS ----------------
  } else if (tipo === "cust_pay_summary" || tipo === "cust_pay_by_order") {
    const base = await sql`select s.id, s.order_number orden, coalesce(i.numero_sri,s.factura_sri,'') factura, c.name cliente, coalesce(i.invoiced_date,(s.invoiced_date at time zone ${TZ})::date)::text fecha_factura,
        coalesce(i.due_date,(s.due_date at time zone ${TZ})::date)::text vence, coalesce(i.subtotal,s.subtotal)::float subtotal, coalesce(i.total,s.total)::float total,
        coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id and p.date_paid < ${fin}),0)::float pagado,
        coalesce((select sum(p.amount) from app.so_payments p where p.sales_order_id=s.id and p.date_paid >= ${ini} and p.date_paid < ${fin}),0)::float cobrado_periodo,
        (select ${dd(sql`max(p.date_paid)`)} from app.so_payments p where p.sales_order_id=s.id and p.date_paid < ${fin}) ultimo_pago,
        (select p.amount::float from app.so_payments p where p.sales_order_id=s.id and p.date_paid < ${fin} order by p.date_paid desc limit 1) ultimo_monto,
        coalesce(c.name,'') ilike '%rumi%' rumi, ${cos ? sql`coalesce((select sum(m.costo) from app.v_so_costo_rep m where m.doc_id=s.id and m.doc_type in ('so_pick','so_restock')), (select sum(l2.quantity*p2.unit_cost) from app.sales_order_lines l2 join app.products p2 on p2.id=l2.product_id where l2.sales_order_id=s.id and not coalesce(l2.is_discarded,false)),0)` : sql`null`}::float costo
      from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and s.is_invoiced and s.invoiced_date < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[]))`;
    let L = base.map((r)=>({
        ...r,
        saldo: r2(r.total - r.pagado),
        dias: r.vence ? Math.floor((Date.parse(hasta) - Date.parse(r.vence)) / 864e5) : null
      }));
    // por defecto: facturas del periodo o con saldo / cobro en el periodo
    L = L.filter((r)=>r.fecha_factura >= desde || r.saldo > 0.05 || r.cobrado_periodo !== 0);
    if (f.soloSaldo) L = L.filter((r)=>r.saldo > 0.05);
    const grupo = (r)=>r.rumi ? "En proceso judicial" : "Cartera";
    if (!f.incluirRumi) L = L.filter((r)=>!r.rumi);
    if (tipo === "cust_pay_by_order") {
      filas = L.map((r)=>({
          grupo: grupo(r),
          cliente: r.cliente,
          orden: r.orden,
          factura: r.factura,
          fecha_factura: r.fecha_factura,
          vence: r.vence,
          dias: r.saldo > 0.05 ? r.dias : null,
          total: r.total,
          pagado: r.pagado,
          saldo: r.saldo,
          ultimo_pago: r.ultimo_pago,
          ultimo_monto: r.ultimo_monto,
          utilidad: cos ? r2(r.subtotal - r.costo) : null
        })).sort((a, b2)=>a.grupo.localeCompare(b2.grupo) || String(a.cliente).localeCompare(String(b2.cliente)) || String(a.fecha_factura).localeCompare(String(b2.fecha_factura)));
      cols = [
        C("grupo", "Grupo"),
        C("cliente", "Cliente"),
        C("orden", "Orden"),
        C("factura", "Factura"),
        C("fecha_factura", "Fecha factura", "d"),
        C("vence", "Vence", "d"),
        C("dias", "Días vencido", "i"),
        C("total", "Total", "m"),
        C("pagado", "Pagado", "m"),
        C("saldo", "Saldo", "m"),
        C("ultimo_pago", "Último pago", "d"),
        C("ultimo_monto", "Monto último pago", "m"),
        ...cos ? [
          C("utilidad", "Utilidad bruta", "m")
        ] : []
      ];
    } else {
      const M = {};
      for (const r of L){
        const x = M[r.cliente + "|" + grupo(r)] ??= {
          grupo: grupo(r),
          cliente: r.cliente,
          facturas: 0,
          facturado: 0,
          cobrado_periodo: 0,
          saldo: 0,
          vencido: 0,
          ultimo_pago: null,
          ultimo_monto: null,
          utilidad: cos ? 0 : null
        };
        if (r.fecha_factura >= desde) {
          x.facturas++;
          x.facturado += r.total;
          if (cos) x.utilidad += r.subtotal - r.costo;
        }
        x.cobrado_periodo += r.cobrado_periodo;
        x.saldo += r.saldo;
        if ((r.dias ?? -1) > 0 && r.saldo > 0.05) x.vencido += r.saldo;
        if (r.ultimo_pago && (!x.ultimo_pago || r.ultimo_pago > x.ultimo_pago)) {
          x.ultimo_pago = r.ultimo_pago;
          x.ultimo_monto = r.ultimo_monto;
        }
      }
      filas = Object.values(M).map((x)=>({
          ...x,
          facturado: r2(x.facturado),
          cobrado_periodo: r2(x.cobrado_periodo),
          saldo: r2(x.saldo),
          vencido: r2(x.vencido),
          utilidad: cos ? r2(x.utilidad) : null
        })).sort((a, b2)=>a.grupo.localeCompare(b2.grupo) || b2.saldo - a.saldo);
      cols = [
        C("grupo", "Grupo"),
        C("cliente", "Cliente"),
        C("facturas", "Facturas del periodo", "i"),
        C("facturado", "Facturado del periodo", "m"),
        C("cobrado_periodo", "Cobrado en el periodo", "m"),
        C("saldo", "Saldo al corte", "m"),
        C("vencido", "Vencido", "m"),
        C("ultimo_pago", "Último pago", "d"),
        C("ultimo_monto", "Monto último pago", "m"),
        ...cos ? [
          C("utilidad", "Utilidad bruta", "m")
        ] : []
      ];
    }
  } else if (tipo === "cust_pay_details") {
    filas = await sql`select ${dd(sql`p.date_paid`)} fecha, c.name cliente, s.order_number orden, coalesce(s.factura_sri,'') factura, coalesce(p.payment_method,'') metodo, coalesce(p.payment_type,'') tipo_pago, coalesce(p.reference_number,'') referencia,
        p.amount::float monto, s.total::float total_orden, s.balance::float saldo_orden, coalesce(p.remarks,'') nota
      from app.so_payments p join app.sales_orders s on s.id=p.sales_order_id left join app.customers c on c.id=s.customer_id
      where p.date_paid >= ${ini} and p.date_paid < ${fin} and (${cli.length === 0} or s.customer_id = any(${cli}::uuid[])) and ${rumiOk} and (${f.metodo || null}::text is null or p.payment_method=${f.metodo || null})
      order by p.date_paid desc limit 10000`;
    cols = [
      C("fecha", "Fecha", "d"),
      C("cliente", "Cliente"),
      C("orden", "Orden"),
      C("factura", "Factura"),
      C("metodo", "Forma de pago"),
      C("tipo_pago", "Tipo"),
      C("referencia", "Referencia"),
      C("monto", "Monto", "m"),
      C("total_orden", "Total orden", "m"),
      C("saldo_orden", "Saldo orden", "m"),
      C("nota", "Nota")
    ];
  } else if (tipo === "vendor_payment_details") {
    filas = await sql`select v.name proveedor, ${dd(sql`p.date_paid`)} fecha, o.order_number orden, coalesce(o.factura_proveedor,'') factura, coalesce(p.payment_method,'') metodo, coalesce(p.payment_type,'') tipo_pago,
        coalesce(p.reference_number,'') referencia, p.amount::float monto, o.payment_status estado, l.name ubicacion
      from app.po_payments p join app.purchase_orders o on o.id=p.purchase_order_id left join app.vendors v on v.id=o.vendor_id left join app.locations l on l.id=o.location_id
      where p.date_paid >= ${ini} and p.date_paid < ${fin} and (${prov.length === 0} or o.vendor_id = any(${prov}::uuid[])) and (${f.metodo || null}::text is null or p.payment_method=${f.metodo || null})
        and (${estado}::text is null or o.payment_status=${estado} or o.inventory_status=${estado}) and (${bod.length === 0} or o.location_id = any(${bod}::uuid[])) order by v.name, p.date_paid desc limit 10000`;
    cols = [
      C("proveedor", "Proveedor"),
      C("fecha", "Fecha de pago", "d"),
      C("orden", "OC"),
      C("factura", "Factura proveedor"),
      C("metodo", "Forma de pago"),
      C("tipo_pago", "Tipo (pago/reembolso)"),
      C("referencia", "Referencia"),
      C("monto", "Monto", "m"),
      C("estado", "Estado de pago OC"),
      C("ubicacion", "Ubicación OC")
    ];
  // ---------------- MANUFACTURA ----------------
  } else if ([
    "mo_timesheet",
    "op_variance",
    "mo_ops_curso"
  ].includes(tipo)) {
    if (tipo === "mo_timesheet") {
      filas = await sql`select o.mo_number orden, p.name producto, op.name operacion, coalesce(s.worker,'') trabajador, to_char(s.start_at at time zone ${TZ},'YYYY-MM-DD HH24:MI') inicio,
          coalesce(to_char(s.end_at at time zone ${TZ},'YYYY-MM-DD HH24:MI'),'en curso') fin, round((extract(epoch from (coalesce(s.end_at,now())-s.start_at))/3600)::numeric,2)::float horas,
          ${cos ? sql`op.cost_per_hour::float` : sql`null::float`} costo_hora, ${cos ? sql`round((extract(epoch from (coalesce(s.end_at,now())-s.start_at))/3600*op.cost_per_hour)::numeric,2)::float` : sql`null::float`} costo, coalesce(s.nota,'') nota
        from app.mo_timesheets s join app.mo_operations op on op.id=s.operation_id join app.manufacturing_orders o on o.id=op.mo_id left join app.products p on p.id=o.finished_product_id
        where s.start_at >= ${ini} and s.start_at < ${fin} and (${f.mo || null}::text is null or o.mo_number ilike ${"%" + (f.mo || "") + "%"}) order by s.start_at desc limit 20000`;
      cols = [
        C("orden", "Orden de manufactura"),
        C("producto", "Producto terminado"),
        C("operacion", "Operación"),
        C("trabajador", "Trabajador"),
        C("inicio", "Inicio"),
        C("fin", "Fin"),
        C("horas", "Horas", "n"),
        C("costo_hora", "Costo/hora", "m"),
        C("costo", "Costo", "m"),
        C("nota", "Nota")
      ];
    } else {
      filas = await sql`select o.mo_number orden, o.estado estado_om, p.name producto, op.name operacion, op.estado,
          op.est_hours::float horas_est, round(coalesce((select sum(extract(epoch from (coalesce(s.end_at,now())-s.start_at)))/3600 from app.mo_timesheets s where s.operation_id=op.id),0)::numeric,2)::float horas_real,
          op.cost_per_hour::float costo_hora, (select coalesce(string_agg(distinct s.worker, ', '),'') from app.mo_timesheets s where s.operation_id=op.id) trabajadores,
          (select to_char(s.start_at at time zone ${TZ},'YYYY-MM-DD HH24:MI') from app.mo_timesheets s where s.operation_id=op.id and s.end_at is null limit 1) corriendo_desde
        from app.mo_operations op join app.manufacturing_orders o on o.id=op.mo_id left join app.products p on p.id=o.finished_product_id
        where ${tipo === "mo_ops_curso"} and o.estado='abierta' and op.estado<>'terminada' or ${tipo === "op_variance"} and op.created_at >= ${ini} and op.created_at < ${fin}
        order by o.mo_number, op.orden limit 20000`;
      for (const r of filas){
        r.varianza_h = r2(r.horas_real - r.horas_est);
        r.varianza_costo = cos ? r2(r.varianza_h * r.costo_hora) : null;
        if (!cos) r.costo_hora = null;
      }
      cols = tipo === "op_variance" ? [
        C("orden", "Orden de manufactura"),
        C("producto", "Producto terminado"),
        C("operacion", "Operación"),
        C("estado", "Estado"),
        C("horas_est", "Horas estimadas", "n"),
        C("horas_real", "Horas reales", "n"),
        C("varianza_h", "Varianza (h)", "n"),
        C("costo_hora", "Costo/hora", "m"),
        C("varianza_costo", "Varianza de costo", "m")
      ] : [
        C("orden", "Orden de manufactura"),
        C("producto", "Producto terminado"),
        C("operacion", "Operación"),
        C("estado", "Estado"),
        C("trabajadores", "Trabajador(es)"),
        C("corriendo_desde", "Corriendo desde"),
        C("horas_real", "Horas acumuladas", "n"),
        C("horas_est", "Horas estimadas", "n")
      ];
    }
  } else if ([
    "mo_summary",
    "mo_materials",
    "mo_finished",
    "materials_variance",
    "wip_cost"
  ].includes(tipo)) {
    needCos();
    const moW = sql`(${tipo === "wip_cost"} or (o.order_date >= ${ini} and o.order_date < ${fin})) and (${bod.length === 0} or o.location_id = any(${bod}::uuid[])) and (${f.mo || null}::text is null or o.mo_number ilike ${"%" + (f.mo || "") + "%"})
      and (${!!f.incluirCanceladas} or not coalesce(o.is_cancelled,false)) and (${estado}::text is null or o.estado=${estado})`;
    if (tipo === "mo_summary") {
      filas = await sql`select o.mo_number orden, ${dd(sql`o.order_date`)} fecha, o.estado, p.sku, p.name producto, o.quantity::float cantidad,
          round(coalesce((select sum(k.quantity*k.unit_cost) from app.mo_picks k where k.mo_id=o.id), o.cost_components*o.quantity, 0),2)::float material,
          round(coalesce((select sum((e->>'cost')::numeric) from jsonb_array_elements(case when jsonb_typeof(o.extra_costs)='array' then o.extra_costs else '[]'::jsonb end) e where e->>'name' ilike '%mano%' or e->>'name' ilike '%labor%'),0) + coalesce(o.cost_labor, (select sum(extract(epoch from (coalesce(s.end_at,now())-s.start_at))/3600*op.cost_per_hour) from app.mo_operations op join app.mo_timesheets s on s.operation_id=op.id where op.mo_id=o.id), 0),2)::float mano_obra,
          round(coalesce((select sum((e->>'cost')::numeric) from jsonb_array_elements(case when jsonb_typeof(o.extra_costs)='array' then o.extra_costs else '[]'::jsonb end) e where not (e->>'name' ilike '%mano%' or e->>'name' ilike '%labor%')),0),2)::float otros
        from app.manufacturing_orders o left join app.products p on p.id=o.finished_product_id where ${moW} order by o.order_date desc limit 5000`;
      for (const r of filas){
        r.total = r2(r.material + r.mano_obra + r.otros);
        r.unitario = r.cantidad ? mcRound(r.total / r.cantidad * 10000) / 10000 : null;
      }
      cols = [
        C("orden", "Orden de manufactura"),
        C("fecha", "Fecha", "d"),
        C("estado", "Estado"),
        C("sku", "SKU"),
        C("producto", "Producto terminado"),
        C("cantidad", "Cantidad", "n"),
        C("material", "Costo materiales", "m"),
        C("mano_obra", "Mano de obra", "m"),
        C("otros", "Otros costos", "m"),
        C("total", "Costo total", "m"),
        C("unitario", "Costo unitario", "m")
      ];
    } else if (tipo === "mo_materials" || tipo === "mo_finished") {
      const T = tipo === "mo_materials" ? sql`app.mo_picks` : sql`app.mo_puts`;
      filas = await sql`select cg.name categoria, p.sku, p.name producto, o.mo_number orden, o.estado, ${dd(sql`o.order_date`)} fecha, l.name ubicacion, coalesce(k.sublocation,'') sububicacion, k.quantity::float cantidad, round(k.unit_cost,4)::float costo_unit, round(k.quantity*k.unit_cost,2)::float costo
        from ${T} k join app.manufacturing_orders o on o.id=k.mo_id join app.products p on p.id=k.product_id left join app.categories cg on cg.id=p.category_id left join app.locations l on l.id=k.location_id
        where ${moW} and ${pW} order by o.order_date desc, o.mo_number, p.sku limit 20000`;
      cols = [
        C("categoria", "Categoría"),
        C("sku", "SKU"),
        C("producto", "Producto"),
        C("orden", "Orden de manufactura"),
        C("estado", "Estado"),
        C("fecha", "Fecha", "d"),
        C("ubicacion", "Ubicación"),
        C("sububicacion", "Sububicación"),
        C("cantidad", "Cantidad", "n"),
        C("costo_unit", "Costo unit.", "m"),
        C("costo", "Costo", "m")
      ];
    } else if (tipo === "materials_variance") {
      filas = await sql`with e as (select l.mo_id, l.product_id, sum(l.quantity) q from app.mo_lines l group by 1,2), u as (select k.mo_id, k.product_id, sum(k.quantity) q, sum(k.quantity*k.unit_cost) c from app.mo_picks k group by 1,2),
          x as (select coalesce(e.mo_id,u.mo_id) mo_id, coalesce(e.product_id,u.product_id) product_id, coalesce(e.q,0) eq, coalesce(u.q,0) uq, coalesce(u.c,0) uc from e full join u on u.mo_id=e.mo_id and u.product_id=e.product_id)
        select a.sku||' · '||a.name ensamble, p.sku, p.name producto, sum(x.uq)::float usado, sum(x.eq)::float esperado, (sum(x.uq)-sum(x.eq))::float varianza,
          round((sum(x.uq)-sum(x.eq))*coalesce(sum(x.uc)/nullif(sum(x.uq),0),p.unit_cost),2)::float costo_varianza, count(distinct x.mo_id)::int ordenes
        from x join app.manufacturing_orders o on o.id=x.mo_id join app.products a on a.id=o.finished_product_id join app.products p on p.id=x.product_id
        where o.estado='completada' and not coalesce(o.is_cancelled,false) and coalesce(o.completed_date,o.order_date) >= ${ini} and coalesce(o.completed_date,o.order_date) < ${fin} and (${bod.length === 0} or o.location_id = any(${bod}::uuid[]))
          and (${prods.length === 0} or a.id = any(${prods}::uuid[])) group by a.sku, a.name, p.sku, p.name, p.unit_cost order by abs(sum(x.uq)-sum(x.eq)) desc, 1, 2`;
      cols = [
        C("ensamble", "Ensamble"),
        C("sku", "SKU material"),
        C("producto", "Material"),
        C("ordenes", "Órdenes", "i"),
        C("usado", "Cantidad usada", "n"),
        C("esperado", "Cantidad esperada", "n"),
        C("varianza", "Varianza", "n"),
        C("costo_varianza", "Costo de la varianza", "m")
      ];
    } else {
      filas = await sql`select l.name ubicacion, o.mo_number orden, ${dd(sql`o.order_date`)} fecha, ${dd(sql`o.due_date`)} vence, o.estado, p.name producto,
          round(coalesce((select sum(k.quantity*k.unit_cost) from app.mo_picks k where k.mo_id=o.id),0),2)::float wip
        from app.manufacturing_orders o left join app.locations l on l.id=o.location_id left join app.products p on p.id=o.finished_product_id
        where not coalesce(o.is_cancelled,false) and o.estado not in ('completada','cancelada') and ${moW} order by l.name, o.order_date`;
      cols = [
        C("ubicacion", "Ubicación"),
        C("orden", "Orden de manufactura"),
        C("fecha", "Fecha", "d"),
        C("vence", "Vence", "d"),
        C("estado", "Estado"),
        C("producto", "Producto terminado"),
        C("wip", "Costo en proceso", "m")
      ];
    }
  // ---------------- AUDITORÍA ----------------
  } else if (tipo === "inv_movement_summary") {
    filas = await sql`with m as (select m.product_id, m.location_id, sum(m.qty) filter (where m.at < ${ini}) inicial, sum(m.qty) filter (where m.at >= ${ini} and m.at < ${fin} and m.qty>0) entradas,
          -sum(m.qty) filter (where m.at >= ${ini} and m.at < ${fin} and m.qty<0) salidas, sum(m.qty) filter (where m.at < ${fin}) final
        from app.stock_moves m where m.location_id is not null and (${bod.length === 0} or m.location_id = any(${bod}::uuid[])) group by 1,2)
      select l.name ubicacion, p.sku, p.name producto, cg.name categoria, coalesce(m.inicial,0)::float inicial, coalesce(m.entradas,0)::float entradas, coalesce(m.salidas,0)::float salidas, coalesce(m.final,0)::float final
      from m join app.products p on p.id=m.product_id left join app.locations l on l.id=m.location_id left join app.categories cg on cg.id=p.category_id
      where (coalesce(m.entradas,0)<>0 or coalesce(m.salidas,0)<>0 or (${!!f.conSaldo} and abs(coalesce(m.final,0))>0.0001)) and ${pW} order by l.name, p.sku limit 20000`;
    cols = [
      C("ubicacion", "Ubicación"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("categoria", "Categoría"),
      C("inicial", "Inicial", "n"),
      C("entradas", "Entradas", "n"),
      C("salidas", "Salidas", "n"),
      C("final", "Final", "n")
    ];
  } else if (tipo === "inv_movement_details") {
    const tipos = (Array.isArray(f.tipos) ? f.tipos : f.tipos ? [
      f.tipos
    ] : []).map(String);
    filas = await sql`select ${dd(sql`m.at`)} fecha, to_char(m.at at time zone ${TZ},'HH24:MI') hora, m.doc_type tipo, coalesce(m.doc_number,'') documento, p.sku, p.name producto, l.name ubicacion, coalesce(nullif(trim(m.sublocation),''),'') sububicacion,
        m.qty::float cantidad, m.qty_after::float cantidad_despues, ${cos ? sql`round(m.unit_cost,4)::float` : sql`null::float`} costo_unit, ${cos ? sql`round(m.total_cost,2)::float` : sql`null::float`} costo_total,
        coalesce(m.reason, r.name,'') motivo, coalesce(m.created_by, d.created_by,'') usuario
      from app.stock_moves m join app.products p on p.id=m.product_id left join app.locations l on l.id=m.location_id left join app.inv_docs d on d.id=m.doc_id left join app.adjustment_reasons r on r.id=d.reason_id
      where m.at >= ${ini} and m.at < ${fin} and m.doc_type<>'cost_adj' and (${bod.length === 0} or m.location_id = any(${bod}::uuid[])) and (${tipos.length === 0} or m.doc_type = any(${tipos}::text[])) and ${pW}
      order by m.at desc, m.id desc limit 20000`;
    cols = [
      C("fecha", "Fecha", "d"),
      C("hora", "Hora"),
      C("tipo", "Tipo"),
      C("documento", "Documento"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("ubicacion", "Ubicación"),
      C("sububicacion", "Sububicación"),
      C("cantidad", "Cantidad", "n"),
      C("cantidad_despues", "Cantidad después (total)", "n"),
      ...cos ? [
        C("costo_unit", "Costo unit.", "m"),
        C("costo_total", "Costo total", "m")
      ] : [],
      C("motivo", "Motivo"),
      C("usuario", "Usuario")
    ];
  } else if (tipo === "product_cost") {
    needCos();
    filas = await sql`select cg.name categoria, p.sku, p.name producto, m.doc_type tipo, coalesce(m.doc_number,'') documento, ${dd(sql`m.at`)} fecha, m.qty::float cambio_cantidad, m.qty_after::float cantidad_despues,
        round(m.total_cost,2)::float cambio_costo, round(m.qty_after*m.cost_after,2)::float costo_total, round(m.cost_after,4)::float costo_promedio
      from app.stock_moves m join app.products p on p.id=m.product_id left join app.categories cg on cg.id=p.category_id
      where m.at >= ${ini} and m.at < ${fin} and ${pW} order by p.sku, m.at, m.seq_prio, m.id limit 20000`;
    cols = [
      C("categoria", "Categoría"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("tipo", "Tipo"),
      C("documento", "Documento"),
      C("fecha", "Fecha", "d"),
      C("cambio_cantidad", "Cambio cantidad", "n"),
      C("cantidad_despues", "Cantidad después", "n"),
      C("cambio_costo", "Cambio costo", "m"),
      C("costo_total", "Costo total", "m"),
      C("costo_promedio", "Costo promedio", "m")
    ];
  } else if (tipo === "total_cost_log") {
    needCos();
    filas = await sql`with d as (select min(m.at) at, m.doc_type tipo, coalesce(m.doc_number, m.doc_id::text, '') documento, sum(m.total_cost) ajuste from app.stock_moves m where m.at < ${fin} group by 2,3),
        r as (select at, tipo, documento, ajuste, sum(ajuste) over (order by at, documento rows unbounded preceding) despues from d)
      select ${dd(sql`at`)} fecha, tipo, documento, round(ajuste,2)::float ajuste, round(despues,2)::float valor_despues from r where at >= ${ini} order by at desc, documento desc limit 20000`;
    cols = [
      C("fecha", "Fecha", "d"),
      C("tipo", "Tipo de transacción"),
      C("documento", "Documento"),
      C("ajuste", "Ajuste al inventario", "m"),
      C("valor_despues", "Valor del inventario después", "m")
    ];
  } else if (tipo === "stock_count") {
    filas = await sql`select l.name ubicacion, p.sku, p.name producto, d.number conteo, ${dd(sql`d.created_at`)} fecha, ${dd(sql`d.completed_at`)} completado, coalesce(x.from_sub, x.to_sub,'') sububicacion,
        x.sistema::float sistema, x.contado::float contado, (x.contado - x.sistema)::float ajuste, ${cos ? sql`round((x.contado - x.sistema)*p.unit_cost,2)::float` : sql`null::float`} valor_ajuste, d.estado
      from app.inv_docs d join app.inv_doc_lines x on x.doc_id=d.id join app.products p on p.id=x.product_id left join app.locations l on l.id=d.location_id
      where d.tipo='conteo' and d.created_at >= ${ini} and d.created_at < ${fin} and (${bod.length === 0} or d.location_id = any(${bod}::uuid[])) and ${pW} and (${estado}::text is null or d.estado=${estado})
      union all
      select l.name, p.sku, p.name, coalesce(m.doc_number,''), ${dd(sql`m.at`)}, ${dd(sql`m.at`)}, coalesce(trim(m.sublocation),''), null, null, m.qty::float, ${cos ? sql`round(m.total_cost,2)::float` : sql`null::float`}, 'inFlow'
      from app.stock_moves m join app.products p on p.id=m.product_id left join app.locations l on l.id=m.location_id
      where m.doc_type='count' and m.source='inflow' and m.at >= ${ini} and m.at < ${fin} and (${bod.length === 0} or m.location_id = any(${bod}::uuid[])) and ${pW}
      order by 5 desc, 4, 2 limit 20000`;
    cols = [
      C("ubicacion", "Ubicación"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("conteo", "Conteo #"),
      C("sububicacion", "Sububicación / hoja"),
      C("fecha", "Fecha inicio", "d"),
      C("sistema", "Cantidad en sistema", "n"),
      C("contado", "Cantidad contada", "n"),
      C("ajuste", "Ajuste", "n"),
      ...cos ? [
        C("valor_ajuste", "Valor del ajuste", "m")
      ] : []
    ];
  } else if (tipo === "stock_transfers") {
    filas = await sql`with o as (select doc_number, doc_id, product_id, min(at) at, max(location_id::text) loc, string_agg(distinct nullif(trim(sublocation),''),', ') sub, -sum(qty) q, -sum(total_cost) c from app.stock_moves where doc_type='transfer_out' group by 1,2,3),
        i as (select doc_number, doc_id, product_id, max(at) at, max(location_id::text) loc, string_agg(distinct nullif(trim(sublocation),''),', ') sub from app.stock_moves where doc_type='transfer_in' group by 1,2,3)
      select o.doc_number transferencia, p.sku, p.name producto, ${dd(sql`coalesce(d.created_at,o.at)`)} fecha, ${dd(sql`o.at`)} enviado, ${dd(sql`i.at`)} recibido, lo.name desde, coalesce(o.sub,'') desde_sub, li.name hacia, coalesce(i.sub,'') hacia_sub,
        o.q::float cantidad, ${cos ? sql`round(o.c,2)::float` : sql`null::float`} costo, coalesce(d.estado,'completado') estado
      from o left join i on i.doc_number is not distinct from o.doc_number and i.doc_id is not distinct from o.doc_id and i.product_id=o.product_id left join app.inv_docs d on d.id=o.doc_id join app.products p on p.id=o.product_id
        left join app.locations lo on lo.id=o.loc::uuid left join app.locations li on li.id=i.loc::uuid
      where o.at >= ${ini} and o.at < ${fin} and ${pW} and (${bod.length === 0} or o.loc::uuid = any(${bod}::uuid[]) or i.loc::uuid = any(${bod}::uuid[])) order by o.at desc, 1 limit 20000`;
    cols = [
      C("transferencia", "Transferencia #"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("fecha", "Fecha", "d"),
      C("enviado", "Enviado", "d"),
      C("recibido", "Recibido", "d"),
      C("desde", "Desde"),
      C("desde_sub", "Desde sububicación"),
      C("hacia", "Hacia"),
      C("hacia_sub", "A la sububicación"),
      C("cantidad", "Cantidad", "n"),
      ...cos ? [
        C("costo", "Costo", "m")
      ] : []
    ];
  } else if (tipo === "stock_adjustments") {
    filas = await sql`select coalesce(m.doc_number,'') ajuste, p.sku, p.name producto, ${dd(sql`m.at`)} fecha, l.name ubicacion, coalesce(nullif(trim(m.sublocation),''),'') sububicacion, coalesce(m.reason, r.name, '') motivo,
        m.qty::float diferencia, ${cos ? sql`round(m.total_cost,2)::float` : sql`null::float`} costo, coalesce(d.remarks,'') nota, coalesce(m.created_by, d.created_by,'') usuario
      from app.stock_moves m join app.products p on p.id=m.product_id left join app.locations l on l.id=m.location_id left join app.inv_docs d on d.id=m.doc_id left join app.adjustment_reasons r on r.id=d.reason_id
      where m.doc_type='adjust' and m.at >= ${ini} and m.at < ${fin} and (${bod.length === 0} or m.location_id = any(${bod}::uuid[])) and ${pW} and (${f.motivo || null}::text is null or coalesce(m.reason, r.name)=${f.motivo || null})
      order by m.at desc, m.id desc limit 20000`;
    cols = [
      C("ajuste", "Ajuste #"),
      C("sku", "SKU"),
      C("producto", "Producto"),
      C("fecha", "Fecha", "d"),
      C("ubicacion", "Ubicación"),
      C("sububicacion", "Sububicación"),
      C("motivo", "Motivo"),
      C("diferencia", "Diferencia", "n"),
      ...cos ? [
        C("costo", "Costo", "m")
      ] : [],
      C("nota", "Nota"),
      C("usuario", "Usuario")
    ];
  } else if (tipo === "user_actions") {
    const usr = f.usuario ? String(f.usuario) : null;
    filas = await sql`select * from (
        select a.at, coalesce(a.actor,'') usuario, a.op accion, 'Orden de venta' entidad, coalesce(s.order_number,'') nombre from app.so_audit a left join app.sales_orders s on s.id=a.sales_order_id
        union all select c.at, coalesce(c.actor,''), c.accion, 'Caja · '||coalesce(c.tabla,''), coalesce(c.row_id,'') from app.caja_audit c
        union all select g.at, coalesce(g.agent,''), g.op, 'Agente', coalesce(g.doc,'') from app.agent_audit g
        union all select l.at, coalesce(l.actor,''), l.accion, 'Minecore · '||coalesce(l.tabla,''), coalesce(l.ref_id,'') from app.audit_log l -- b303
        union all select d.created_at, coalesce(d.created_by,''), 'crear · '||d.estado, case d.tipo when 'ajuste' then 'Ajuste de stock' when 'transfer' then 'Transferencia' when 'conteo' then 'Conteo' else d.tipo end, coalesce(d.number,'') from app.inv_docs d
        union all select o.created_at, coalesce(o.created_by,''), 'crear OC', 'Orden de compra', o.order_number from app.purchase_orders o where o.source is distinct from 'inflow' and o.created_by is not null
      ) z where z.at >= ${ini} and z.at < ${fin} and (${usr}::text is null or z.usuario ilike ${"%" + (usr || "") + "%"}) and (${q} = '' or (z.accion||' '||z.entidad||' '||z.nombre) ilike ${ql}) order by z.at desc limit 10000`;
    filas = filas.map((r)=>({
        usuario: r.usuario,
        accion: r.accion,
        entidad: r.entidad,
        nombre: r.nombre,
        fecha: new Date(new Date(r.at).getTime() - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ")
      }));
    cols = [
      C("usuario", "Usuario"),
      C("accion", "Acción"),
      C("entidad", "Tipo de entidad"),
      C("nombre", "Nombre / #"),
      C("fecha", "Fecha y hora")
    ];
  }
  const noSum = /^(dias|margen|descuento|lead_time|duracion|diario|costo_unit|precio|costo_promedio|cantidad_despues|valor_despues|unitario|ultimo_monto|costo_proveedor|ultimo_precio|disponible|dias_credito|punto|recomendado|seguridad|ltd|anticipado|stock)$/;
  const totales = {};
  for (const c of cols)if ([
    "m",
    "n",
    "i"
  ].includes(c.t) && !noSum.test(c.k)) totales[c.k] = r2(filas.reduce((a, r)=>a + (Number(r[c.k]) || 0), 0));
  if (tipo === "product_sales_details" && cos) totales.margen = totales.subtotal ? Math.round(totales.utilidad / totales.subtotal * 1000) / 10 : null;
  return {
    v2: true,
    v3: true,
    tipo,
    desde,
    hasta,
    cols,
    filas,
    totales,
    n: filas.length
  };
}
// r571c: normaliza una fila de app.so_plan_cuotas (vence siempre YYYY-MM-DD; dias entero real).
export function cuotaFila(c) {
  const v = c.vence instanceof Date ? c.vence.toISOString().slice(0, 10) : String(c.vence ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("cuota sin vence válido: " + v);
  const d = Number(c.dias);
  if (!Number.isFinite(d)) throw new Error("cuota con dias inválido");
  return {
    seq: Number(c.seq),
    kind: c.kind || "cuota",
    vence: v,
    monto: Number(c.monto) || 0,
    abonado: Number(c.abonado) || 0,
    pendiente: Number(c.pendiente) || 0,
    estado: c.estado,
    dias: Math.trunc(d)
  };
}
