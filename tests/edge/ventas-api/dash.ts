import { mcRound } from './round.ts';
// b258: Dashboard (panel CFO + Operaciones) 100% desde Supabase. Port fiel de CfoOps.gs v2 (apiGetCfo_) con las hojas
// reemplazadas por tablas: OVs→sales_orders(+so_invoices, v_so_cogs_final), Pagos→so_payments, CxP_OCs→purchase_orders(+po_lines/po_receive_lines),
// Inventario/Ventas_Prod/En_Pedido→v_inventario_portal, Ventas_Lin→sales_order_lines, OV_Pend→lines−picks, stock→stock_levels.
// Vence = fecha factura + días de crédito de la ficha (t871), igual que cxc_cartera. Rumi nunca se nombra.
// + «Stock quedado» (90/180/365+ días sin venta ni salida) con sugerencias por producto (solo lectura).
const TZ = "America/Guayaquil";
const cache = {};
const r2 = (n)=>mcRound((n || 0) * 100) / 100;
const pct = (c, p)=>p ? Math.round((c - p) / Math.abs(p) * 1000) / 10 : null;
const juicio = (c)=>/rumi/i.test(String(c || ""));
function add(ymd, d) {
  const p = ymd.split("-");
  const x = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
  x.setUTCDate(x.getUTCDate() + d);
  return x.toISOString().slice(0, 10);
}
function dias(a, b) {
  const pa = a.split("-"), pb = b.split("-");
  return Math.round((Date.UTC(+pb[0], +pb[1] - 1, +pb[2]) - Date.UTC(+pa[0], +pa[1] - 1, +pa[2])) / 86400000);
}
const ymd = (v)=>{
  const s = String(v || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
};
const MESES = {
  ENERO: 1,
  FEBRERO: 2,
  MARZO: 3,
  ABRIL: 4,
  MAYO: 5,
  JUNIO: 6,
  JULIO: 7,
  AGOSTO: 8,
  SEPTIEMBRE: 9,
  SETIEMBRE: 9,
  OCTUBRE: 10,
  NOVIEMBRE: 11,
  DICIEMBRE: 12
};
function prog(txt, fecha) {
  const m = String(txt || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/FACTURA\w*\s+(\d{1,2})(?:\s*E?RO\b)?\s*(?:DE\s+)?([A-Z]+)/);
  if (!m || !MESES[m[2]] || !fecha) return "";
  let y = +fecha.slice(0, 4);
  const mes = MESES[m[2]];
  if (mes < +fecha.slice(5, 7)) y++;
  return y + "-" + ("0" + mes).slice(-2) + "-" + ("0" + m[1]).slice(-2);
}
const ord = (a, b)=>{
  const fa = a.fecha || "", fb = b.fecha || "";
  if (fa !== fb) return fa < fb ? 1 : -1;
  return String(a.ov || a.oc || "") < String(b.ov || b.oc || "") ? 1 : -1;
};
function prev(tab, d, h, n = 1) {
  if (tab === "hoy") return [
    add(d, -n),
    add(h, -n)
  ];
  if (tab === "semana") return [
    add(d, -7 * n),
    add(h, -7 * n)
  ];
  if (tab === "mes") {
    let y = +d.slice(0, 4), m = +d.slice(5, 7) - n;
    while(m < 1){
      m += 12;
      y--;
    }
    const ini = y + "-" + ("0" + m).slice(-2) + "-01", finMes = add((m === 12 ? y + 1 + "-01" : y + "-" + ("0" + (m + 1)).slice(-2)) + "-01", -1);
    const fin = add(ini, dias(d, h));
    return [
      ini,
      fin > finMes ? finMes : fin
    ];
  }
  if (tab === "anio") return [
    String(+d.slice(0, 4) - n) + d.slice(4),
    String(+h.slice(0, 4) - n) + h.slice(4)
  ];
  const L = dias(d, h) + 1;
  return [
    add(d, -L * n),
    add(h, -L * n)
  ];
}
function facturado(ovs, desde, hasta) {
  const m = {
    subtotal: 0,
    iva: 0,
    total: 0,
    facturas: 0,
    costo: 0,
    utilidad: 0,
    margenPct: null
  };
  for (const o of ovs){
    if (o.cot || !o.fact || o.auto || o.cero || !o.ffact || o.ffact < desde || o.ffact > hasta) continue;
    m.subtotal += o.sub;
    m.iva += o.iva;
    m.total += o.total;
    m.facturas++;
    m.costo += o.costo;
  }
  for (const k of [
    "subtotal",
    "iva",
    "total",
    "costo"
  ])m[k] = r2(m[k]);
  m.utilidad = r2(m.subtotal - m.costo);
  m.margenPct = m.subtotal ? Math.round(m.utilidad / m.subtotal * 1000) / 10 : null;
  return m;
}
function cobradoF(pg, auto, desde, hasta, lista) {
  const c = {
    pagos: 0,
    retenciones: 0,
    cruces: 0,
    n: 0
  }, l = [];
  for (const p of pg){
    if (!p.fecha || p.fecha < desde || p.fecha > hasta || auto.has(p.ov)) continue;
    if (p.tipo === "RETENCION") c.retenciones += p.monto;
    else if (p.tipo === "CRUCE") c.cruces += p.monto;
    else {
      c.pagos += p.monto;
      c.n++;
    }
    if (lista) l.push({
      ov: p.ov,
      cliente: juicio(p.cliente) ? "(excluido)" : p.cliente,
      fecha: p.fecha,
      monto: r2(p.monto),
      tipo: p.tipo
    });
  }
  c.pagos = r2(c.pagos);
  c.retenciones = r2(c.retenciones);
  c.cruces = r2(c.cruces);
  if (lista) c.lista = l.sort(ord).slice(0, 300);
  return c;
}
async function cargar(sql, desde, hasta) {
  const [ovs, pg, po, inv, lin, pend, stk, sq, ...rest] = await Promise.all([
    sql`select s.id, s.order_number ov, coalesce(c.name,'') cliente, (s.order_date at time zone ${TZ})::date::text fecha, coalesce(s.subtotal,0)::float sub, coalesce(s.tax1,0)::float iva,
        coalesce(s.total,0)::float total, coalesce(s.amount_paid,0)::float pagado, lower(coalesce(s.inventory_status,'')) inv, s.is_quote cot, coalesce(s.is_invoiced,false) fact,
        coalesce(nullif(i.numero_sri,''), nullif(s.factura_sri,''), s.custom_fields->>'custom1', '') nfact,
        coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text ffact,
        (coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date) + coalesce(c.credit_days, 0) /* t871: solo ficha */)::text vence,
        s.due_date::text vence_of, s.quote_number, left(s.paid_date::text,10) fpago, cg.cogs::float costo, (s.requested_ship_date at time zone ${TZ})::date::text entrega, coalesce(s.custom_fields->>'custom10','') tipo, s.location_id
      from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
        left join app.v_so_cogs_final cg on cg.order_number=s.order_number
      where not coalesce(s.is_cancelled,false)`,
    sql`select s.order_number ov, coalesce(c.name,'') cliente, left((p.date_paid at time zone ${TZ})::text,10) fecha,
        (case when p.payment_type ilike 'refund' then -1 else 1 end * coalesce(p.amount,0))::float monto,
        case when p.payment_method ilike 'RETENCI%' then 'RETENCION' when p.payment_method ~* 'cruce|nota de cr' then 'CRUCE' else 'PAGO' end tipo
      from app.so_payments p join app.sales_orders s on s.id=p.sales_order_id left join app.customers c on c.id=s.customer_id
      where not coalesce(s.is_cancelled,false) and not s.is_quote and coalesce(p.amount,0)<>0`,
    sql`select po.order_number oc, case when v.name ilike '%rumi%' then 'Proveedor (excluido)' else coalesce(v.name,'(sin proveedor)') end proveedor, (po.order_date at time zone ${TZ})::date::text fecha,
        coalesce((po.order_date at time zone ${TZ})::date + pt.days_due, (po.due_date at time zone ${TZ})::date, (po.order_date at time zone ${TZ})::date)::text vence, coalesce(po.total,0)::float total, coalesce(po.balance,0)::float saldo, coalesce(po.amount_paid,0)::float pagado,
        coalesce(po.subtotal,0)::float subtotal, coalesce(po.tax1,0)::float iva, lower(coalesce(po.inventory_status,'')) inv, coalesce(po.inventory_status,'') estado,
        coalesce((select sum(x.sub * least(1, coalesce(x.rec,0)/nullif(x.q,0))) from (select l.product_id, sum(l.subtotal) sub, sum(l.quantity) q,
          (select sum(r.quantity) from app.po_receive_lines r where r.purchase_order_id=po.id and r.product_id=l.product_id) rec
          from app.po_lines l where l.purchase_order_id=po.id and l.product_id is not null group by l.product_id) x where x.q>0),0)::float recsub
      from app.purchase_orders po left join app.vendors v on v.id=po.vendor_id left join app.payment_terms pt on pt.inflow_id=po.payment_terms_id or pt.id=po.payment_terms_id /* b326: OC guarda el id de inFlow del plazo */
      where not po.is_quote and not coalesce(po.is_cancelled,false) and coalesce(po.balance,0) > 0.05`,
    sql`select v."productId"::text pid, p.id, v.sku, v.nombre, coalesce(v.stock,0)::float stock, coalesce(v.costo,0)::float costo, left(v."ultimaVenta"::text,10) ultima,
        coalesce(v.ped_q,0)::float ped_q, v.img_storage, coalesce(v.precio,0)::float precio from app.v_inventario_portal v join app.products p on p.sku=v.sku where p.is_active`,
    sql`select s.order_number ov, l.product_id, coalesce(l.sku,'') sku, coalesce(l.description,'') nombre, coalesce(l.quantity,0)::float q, coalesce(l.subtotal,0)::float sub, s.subtotal::float osub,
        coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text ffact
      from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id left join app.so_invoices i on i.sales_order_id=s.id
      where s.is_invoiced and not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(l.is_discarded,false)
        and coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date) between ${desde}::date and ${hasta}::date`,
    sql`select s.id, s.location_id, l.product_id, sum(l.quantity)::float - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=s.id and k.product_id=l.product_id),0)::float q
      from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id
      where not s.is_quote and not coalesce(s.is_cancelled,false) and lower(coalesce(s.inventory_status,''))<>'fulfilled' and l.product_id is not null and not coalesce(l.is_discarded,false)
      group by s.id, s.location_id, l.product_id`,
    sql`select product_id, location_id, sum(quantity)::float q from app.stock_levels group by 1,2 having sum(quantity)<>0`,
    sql`with st as (select product_id, sum(quantity) q from app.stock_levels group by 1 having sum(quantity) > 0),
      vt as (select l.product_id, s.customer_id, c.name cliente, max(coalesce(s.invoiced_date, s.order_date)) f, sum(l.quantity) q
        from app.sales_order_lines l join app.sales_orders s on s.id=l.sales_order_id join app.customers c on c.id=s.customer_id
        where not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(l.is_discarded,false) and c.name not ilike '%minecore%'
        group by 1,2,3),
      sal as (select product_id, max(at) f from app.stock_moves where qty < 0 and coalesce(doc_type,'') !~* 'transfer|ajuste.*ubic|reubic' group by 1),
      ent as (select product_id, max(at) f from app.stock_moves where qty > 0 group by 1)
      select p.id, p.sku, p.name, st.q::float stock, coalesce(v.costo,0)::float costo, coalesce(v.precio,0)::float precio, v.img_storage,
        left((select max(f) from vt where vt.product_id=p.id)::text,10) ult_venta,
        left((sal.f at time zone ${TZ})::text,10) ult_salida, left((ent.f at time zone ${TZ})::text,10) ult_entrada,
        (select json_agg(json_build_object('cliente',x.cliente,'fecha',left(x.f::text,10),'q',x.q) order by x.f desc) from (select * from vt where vt.product_id=p.id and vt.cliente not ilike '%rumi%' order by f desc limit 6) x) compradores,
        (select string_agg(pp.name, ' · ') filter (where pp.name not ilike '%rumi%') from app.bom_lines b join app.products pp on pp.id=b.product_id where b.child_product_id=p.id and pp.is_active) en_kits,
        exists(select 1 from app.bom_lines b where b.product_id=p.id) es_kit,
        (select string_agg(distinct vv.name, ' · ') from app.product_vendors pv join app.vendors vv on vv.inflow_id=pv.vendor_inflow_id where pv.product_id=p.id and vv.name not ilike '%rumi%') proveedores,
        exists(select 1 from app.product_reorder r where r.product_id=p.id and r.enabled) reorden,
        coalesce(v.ped_q,0)::float ped_q
      from st join app.products p on p.id=st.product_id left join app.v_inventario_portal v on v.sku=p.sku
        left join sal on sal.product_id=p.id left join ent on ent.product_id=p.id
      where p.is_active and coalesce(p.item_type,'') !~* 'service|servicio'`,
    sql`select po.order_number oc, case when v.name ilike '%rumi%' then 'Proveedor (excluido)' else coalesce(v.name,'(sin proveedor)') end proveedor, (po.order_date at time zone ${TZ})::date::text fecha,
        coalesce(po.subtotal,0)::float sub, coalesce(po.total,0)::float total from app.purchase_orders po left join app.vendors v on v.id=po.vendor_id where not po.is_quote and not coalesce(po.is_cancelled,false)`,
    sql`select p.sku, p.name nombre, v.img_storage, r.reorder_point::float minimo, coalesce(r.reorder_qty,0)::float pedir, coalesce((select sum(sl.quantity) from app.stock_levels sl where sl.product_id=p.id and sl.location_id=r.location_id),0)::float stock, coalesce(v.ped_q,0)::float en_pedido
      from app.product_reorder r join app.products p on p.id=r.product_id left join app.v_inventario_portal v on v.sku=p.sku
      where r.enabled and p.is_active and coalesce(r.reorder_point,0) > 0 and coalesce((select sum(sl.quantity) from app.stock_levels sl where sl.product_id=p.id and sl.location_id=r.location_id),0) <= r.reorder_point`,
    // b772: retenciones que Minecore emite al proveedor (po_payments método RETENCIÓN) todavía sin N° de comprobante = «pendientes de emitir».
    // Ya restan del saldo de la OC (son un pago más), así que NO cuentan como deuda; aquí solo se listan aparte.
    sql`select po.order_number oc, case when v.name ilike '%rumi%' then 'Proveedor (excluido)' else coalesce(v.name,'(sin proveedor)') end proveedor,
        (p.date_paid at time zone ${TZ})::date::text fecha, coalesce(p.amount,0)::float monto
      from app.po_payments p join app.purchase_orders po on po.id=p.purchase_order_id left join app.vendors v on v.id=po.vendor_id
      where not po.is_quote and not coalesce(po.is_cancelled,false) and p.payment_method ~* '^retenci' and btrim(coalesce(p.reference_number,''))='' and coalesce(p.amount,0) > 0.005
      order by p.date_paid desc nulls last, po.order_number`
  ]);
  return {
    ovs,
    pg,
    po,
    inv,
    lin,
    pend,
    stk,
    sq,
    comp: rest[0],
    bajo: rest[1],
    ret: rest[2] || []
  };
}
// b772: retenciones típicas de Ecuador sobre una compra: renta (1 %, 1.75 %, 2 %, 2.75 %, 8 %, 10 % del subtotal) + IVA (10, 20, 30, 50, 70, 100 % del IVA).
// Sirve para avisar «posible retención sin registrar» cuando el saldo de una OC recibida es justo una retención típica (caso típico 2 % + 30 % IVA = 6.5 % del subtotal).
const RET_RENTA = [0, 1, 1.75, 2, 2.75, 8, 10], RET_IVA = [0, 10, 20, 30, 50, 70, 100];
export function retTipica(sub, iva, saldo) {
  if (!(saldo > 0.005) || !(sub > 0)) return null;
  let mejor = null;
  for (const r of RET_RENTA)for (const i of RET_IVA){
    if (!r && !i) continue;
    const v = r2(sub * r / 100 + iva * i / 100), d = Math.abs(v - saldo);
    if (d <= 0.02 && (!mejor || d < mejor.d || d === mejor.d && (r ? 1 : 0) + (i ? 1 : 0) > mejor.k)) mejor = {
      d,
      k: (r ? 1 : 0) + (i ? 1 : 0),
      txt: (r ? r + " % renta" : "") + (r && i ? " + " : "") + (i ? i + " % IVA" : ""),
      monto: v
    };
  }
  return mejor ? {
    sugerencia: mejor.txt,
    monto: mejor.monto
  } : null;
}
function stockQuedado(sq, hoy, sg) {
  const B = {
    d90: {
      n: 0,
      unidades: 0,
      valor: 0
    },
    d180: {
      n: 0,
      unidades: 0,
      valor: 0
    },
    d365: {
      n: 0,
      unidades: 0,
      valor: 0
    }
  };
  const items = [];
  for (const p of sq){
    const ult = [
      ymd(p.ult_venta),
      ymd(p.ult_salida)
    ].filter(Boolean).sort().pop() || "";
    const d = ult ? dias(ult, hoy) : ymd(p.ult_entrada) ? dias(ymd(p.ult_entrada), hoy) : 99999;
    if (d < 90) continue;
    const valor = r2(p.stock * p.costo), bk = d >= 365 ? "d365" : d >= 180 ? "d180" : "d90";
    B[bk].n++;
    B[bk].unidades += p.stock;
    B[bk].valor += valor;
    const comp = p.compradores || [], s = [];
    if (d >= 365) s.push("Liquidar: descuento escalonado 15% → 25% → 35% (cada 30 días) y publicarlo en «Productos de liquidación».");
    else if (d >= 180) s.push("Descuento 10–15% y agregarlo a «Productos de liquidación».");
    else s.push("Empujar en ventas: incluirlo en cotizaciones de la misma línea.");
    if (comp.length) s.push("Ofrecer a quienes lo compraron antes: " + comp.slice(0, 4).map((c)=>c.cliente).join(", ") + ".");
    else s.push("Nunca se ha vendido: revisar precio, ficha y fotos; ofrecer como muestra/demostración.");
    if (p.en_kits) s.push("Usarlo en armables/kits: " + String(p.en_kits).slice(0, 160) + ".");
    else if (p.es_kit) s.push("Es un armable: evaluar desarmarlo y vender los componentes por separado.");
    if (valor >= 1000 && d >= 180) s.push("Proponer consignación a clientes activos que usan esta línea.");
    if (p.proveedores && d >= 180) s.push("Consultar devolución o cambio con el proveedor: " + p.proveedores + ".");
    if (p.reorden || p.ped_q > 0) s.push((p.ped_q > 0 ? "Hay " + p.ped_q + " u. en pedido: revisar/cancelar la OC. " : "") + "Dejar de recomprar: desactivar el punto de reorden.");
    // Descuento sugerido: escalonado por días (90-180: 10% · 180-365: 20% · 365+: 30% +5% por año extra, tope 50%), ajustado por margen
    // (más margen → se puede bajar más), y NUNCA bajo el costo (se deja al menos el costo + 2%). Solo sugerencia: no cambia precios.
    const precio = r2(p.precio || 0), margen0 = precio > 0 ? (precio - p.costo) / precio : 0;
    let base = d >= 365 ? Math.min(50, 30 + 5 * Math.floor((Math.min(d, 99999 === d ? 730 : d) - 365) / 365)) : d >= 180 ? 20 : 10;
    if (margen0 >= 0.5) base += 5;
    else if (margen0 < 0.25) base -= 5;
    const tope = precio > 0 ? Math.max(0, Math.floor((precio - p.costo * 1.02) / precio * 100)) : 0;
    const descPct = Math.max(0, Math.min(base, tope)), precioSug = precio > 0 ? r2(precio * (1 - descPct / 100)) : 0;
    const desc = {
      precio,
      descPct,
      precioSugerido: precioSug,
      margenActualPct: precio > 0 ? Math.round(margen0 * 1000) / 10 : null,
      margenTrasPct: precioSug > 0 ? Math.round((precioSug - p.costo) / precioSug * 1000) / 10 : null,
      limitadoPorCosto: descPct < base,
      nota: !(precio > 0) ? "Sin precio de lista: definir precio antes de descontar." : descPct === 0 ? "El precio ya está en el costo: no hay margen para descontar." : descPct < base ? "Limitado para no vender bajo el costo." : ""
    };
    if (descPct > 0) s.unshift("Descuento sugerido " + descPct + "%: de $" + precio.toFixed(2) + " a $" + precioSug.toFixed(2) + " (margen " + desc.margenTrasPct + "%).");
    items.push({
      sku: p.sku,
      nombre: p.name,
      img: sg[p.img_storage] || "",
      img_storage: p.img_storage,
      stock: p.stock,
      costo: r2(p.costo),
      valor,
      dias: d >= 99999 ? null : d,
      tramo: bk,
      ultimaVenta: ymd(p.ult_venta) || "",
      ultimaSalida: ymd(p.ult_salida) || "",
      ultimoCliente: comp[0] ? comp[0].cliente : "",
      compradores: comp,
      enKits: p.en_kits || "",
      esKit: !!p.es_kit,
      proveedores: p.proveedores || "",
      reorden: !!p.reorden,
      enPedido: p.ped_q || 0,
      descuento: desc,
      sugerencias: s
    });
  }
  for(const k in B){
    B[k].unidades = r2(B[k].unidades);
    B[k].valor = r2(B[k].valor);
  }
  items.sort((a, b)=>b.valor - a.valor);
  const tot = {
    n: items.length,
    unidades: r2(items.reduce((x, i)=>x + i.stock, 0)),
    valor: r2(items.reduce((x, i)=>x + i.valor, 0))
  };
  return {
    total: tot,
    tramos: B,
    items
  };
}
export async function dash(op, b, sql, signPaths) {
  if (op === "dash_warm") {
    const hoy0 = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), res = {};
    const lunes0 = (()=>{
      const p = hoy0.split("-"), dw = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
      return add(hoy0, -((dw + 6) % 7));
    })();
    for (const [t, d] of [
      [
        "hoy",
        hoy0
      ],
      [
        "semana",
        lunes0
      ],
      [
        "mes",
        hoy0.slice(0, 8) + "01"
      ],
      [
        "anio",
        hoy0.slice(0, 5) + "01-01"
      ]
    ]){
      const r = await dash("dash_cfo", {
        tab: t,
        fromDate: d,
        toDate: hoy0,
        fresh: true
      }, sql, signPaths);
      res[t] = r && r.ms;
    }
    for (const w of [
      "l12m",
      "mtd",
      "ytd",
      "today"
    ]){
      const r = await home("dash_home", {
        customersWindow: w,
        fresh: true
      }, sql);
      res["home_" + w] = r && r.ms;
    }
    return {
      ok: true,
      warm: res
    };
  }
  if (op !== "dash_cfo") return null;
  const t0 = Date.now();
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const desde = ymd(b.fromDate) || hoy.slice(0, 8) + "01", hasta = ymd(b.toDate) || hoy, tab = String(b.tab || "");
  const key = [
    tab,
    desde,
    hasta,
    hoy
  ].join("|");
  const c = cache[key];
  if (c && Date.now() - c.t < 60000 && !b.fresh) return {
    ...c.v,
    cache: "mem",
    ms: Date.now() - t0
  };
  // b259: caché en tabla (app.dash_cache), precalculada por cron cada 5 min para Hoy/Semana/Mes/Año
  if (!b.fresh) {
    try {
      const [row] = await sql`select payload, extract(epoch from now()-at)::int edad from app.dash_cache where key=${key}`;
      if (row && row.edad < 900) {
        cache[key] = {
          t: Date.now() - row.edad * 1000,
          v: row.payload
        };
        return {
          ...row.payload,
          cache: "db",
          edadSeg: row.edad,
          ms: Date.now() - t0
        };
      }
    } catch (_e) {}
  }
  const D = await cargar(sql, desde, hasta);
  const excl = new Set(String(Deno.env.get("CFO_EXCLUIR_OV") || "").split(",").map((x)=>x.trim()).filter(Boolean));
  const ovs = D.ovs.map((r)=>{
    const o = {
      ...r,
      costo: r2(r.costo || 0),
      sub: r2(r.sub),
      iva: r2(r.iva),
      total: r2(r.total),
      pagado: r2(r.pagado),
      fecha: ymd(r.fecha),
      ffact: ymd(r.ffact),
      vence: ymd(r.vence) || ymd(r.vence_of),
      entrega: ymd(r.entrega),
      fpago: ymd(r.fpago)
    };
    o.factExt = !o.fact && /^\d{3}-\d{3}-\d{5,}$/.test(o.nfact);
    if (o.factExt) {
      o.fact = true;
      o.ffact = o.ffact || o.fpago || o.fecha;
    }
    o.prog = o.fact ? "" : prog(o.nfact, o.fecha);
    o.saldo = r2(o.total - o.pagado);
    o.anticipo = o.fact && /^\s*-?\s*$/.test(o.nfact);
    o.auto = /minecore/i.test(o.cliente) || excl.has(o.ov);
    o.cero = !(Math.abs(o.sub) > 0.004);
    o.juicio = juicio(o.cliente);
    return o;
  });
  const auto = new Set(ovs.filter((o)=>o.auto).map((o)=>o.ov));
  const pg = D.pg;
  const omitidos = [
    "Conversión cotización→OV (inFlow no guarda el vínculo SQ↔OV al convertir)"
  ];
  const cur = facturado(ovs, desde, hasta), pr = prev(tab, desde, hasta), pv = facturado(ovs, pr[0], pr[1]);
  const yoyD = String(+desde.slice(0, 4) - 1) + desde.slice(4), yoyH = String(+hasta.slice(0, 4) - 1) + hasta.slice(4), yoy = facturado(ovs, yoyD, yoyH);
  const fac = {
    actual: cur,
    anterior: pv,
    rangoAnterior: pr,
    anioPasado: yoy,
    vsAnteriorPct: pct(cur.subtotal, pv.subtotal),
    vsAnioPasadoPct: pct(cur.subtotal, yoy.subtotal),
    periodo: {
      desde,
      hasta,
      anteriorDesde: pr[0],
      anteriorHasta: pr[1],
      anioPasadoDesde: yoyD,
      anioPasadoHasta: yoyH
    }
  };
  const cobrado = cobradoF(pg, auto, desde, hasta, true);
  // CxC
  const cxc = {
    porVencer: 0,
    d1_30: 0,
    d31_60: 0,
    d61_90: 0,
    mas90: 0,
    total: 0,
    n: 0,
    excluidoJuicio: 0,
    judicial: {
      total: 0,
      n: 0,
      facturas: []
    },
    vence30: 0,
    listas: {
      porVencer: [],
      d1_30: [],
      d31_60: [],
      d61_90: [],
      mas90: []
    }
  };
  const d90 = {};
  for (const o of ovs){
    if (o.cot || o.anticipo || o.auto || !o.fact || !(o.saldo > 0.05)) continue;
    // b263: Rumi Drilling va en CxC con su saldo real, en bloque aparte «En proceso judicial» (fuera del aging normal)
    if (o.juicio) {
      cxc.excluidoJuicio = r2(cxc.excluidoJuicio + o.saldo);
      cxc.judicial.total = r2(cxc.judicial.total + o.saldo);
      cxc.judicial.n++;
      cxc.judicial.facturas.push({
        ov: o.ov,
        factura: o.nfact,
        cliente: o.cliente,
        saldo: o.saldo,
        fecha: o.ffact || o.fecha,
        vence: o.vence || o.ffact || o.fecha,
        dias: dias(o.vence || o.ffact || o.fecha, hoy)
      });
      continue;
    }
    const base = o.vence || o.ffact || o.fecha;
    if (!base) continue;
    const at = dias(base, hoy);
    cxc.total += o.saldo;
    cxc.n++;
    const tr = at <= 0 ? "porVencer" : at <= 30 ? "d1_30" : at <= 60 ? "d31_60" : at <= 90 ? "d61_90" : "mas90";
    cxc[tr] += o.saldo;
    if (tr === "mas90") d90[o.cliente] = (d90[o.cliente] || 0) + o.saldo;
    cxc.listas[tr].push({
      ov: o.ov,
      factura: o.nfact,
      cliente: o.cliente,
      saldo: o.saldo,
      fecha: o.ffact || o.fecha,
      vence: base,
      dias: at
    });
    if (at <= 90 && base <= add(hoy, 30)) cxc.vence30 += o.saldo;
  }
  for (const k of [
    "porVencer",
    "d1_30",
    "d31_60",
    "d61_90",
    "mas90",
    "total",
    "vence30"
  ])cxc[k] = r2(cxc[k]);
  for(const k in cxc.listas)cxc.listas[k] = cxc.listas[k].sort(ord).slice(0, 150);
  cxc.judicial.facturas.sort(ord);
  cxc.normal = cxc.total;
  cxc.totalGeneral = r2(cxc.total + cxc.judicial.total);
  cxc.top90 = Object.keys(d90).map((k)=>({
      cliente: k,
      saldo: r2(d90[k])
    })).sort((a, b)=>b.saldo - a.saldo).slice(0, 3);
  const v90 = facturado(ovs, add(hoy, -89), hoy), dso = v90.total ? Math.round(cxc.total / v90.total * 90) : null;
  // CxP (solo recibido)
  const posiblesRet = [], prov = {}, cxp = {
    deuda: 0,
    vence30: 0,
    pedidoNoRecibido: 0,
    n: 0,
    proveedores: [],
    soloRecibido: true
  };
  for (const x of D.po){
    const recib = x.inv === "fulfilled" ? x.total : x.subtotal > 0 ? x.recsub * x.total / x.subtotal : 0;
    let deu = Math.max(0, r2(r2(recib) - x.pagado));
    deu = Math.min(deu, x.saldo);
    cxp.pedidoNoRecibido += x.saldo - deu;
    if (!(deu > 0.05)) continue;
    const ven = ymd(x.vence) || ymd(x.fecha), en30 = ven && ven <= add(hoy, 30);
    const P = prov[x.proveedor] ??= {
      proveedor: x.proveedor,
      deuda: 0,
      vence30: 0,
      ocs: []
    };
    P.deuda += deu;
    const rt = x.inv === "fulfilled" ? retTipica(x.subtotal, x.iva, deu) : null;
    if (rt) posiblesRet.push({
      oc: x.oc,
      proveedor: x.proveedor,
      saldo: r2(deu),
      sugerencia: rt.sugerencia
    });
    if (en30) {
      P.vence30 += deu;
      cxp.vence30 += deu;
    }
    P.ocs.push({
      oc: x.oc,
      fecha: x.fecha,
      vence: ven,
      deuda: r2(deu),
      estado: x.estado
    });
    cxp.deuda += deu;
    cxp.n++;
  }
  cxp.proveedores = Object.values(prov).map((P)=>{
    P.deuda = r2(P.deuda);
    P.vence30 = r2(P.vence30);
    P.ocs.sort(ord);
    return P;
  }).sort((a, b)=>b.deuda - a.deuda);
  cxp.deuda = r2(cxp.deuda);
  cxp.vence30 = r2(cxp.vence30);
  cxp.pedidoNoRecibido = r2(cxp.pedidoNoRecibido);
  const caja30 = r2(cxc.vence30 - cxp.vence30);
  // b772: retenciones pendientes de emitir (aparte, NO son deuda: ya restan del saldo) y posibles retenciones sin registrar.
  // Permisos: el contenedor se llama total_… (RX_PRECIO) y el interior saldo_… (RX_SALDO), así que portal-api los quita a quien tenga $precios=0, $saldos=0 o sin dash.montos.
  cxp.total_retenciones = {
    saldo_pendientes: {
      n: D.ret.length,
      total: r2(D.ret.reduce((a, x)=>a + x.monto, 0)),
      lista: D.ret.slice(0, 50).map((x)=>({
          oc: x.oc,
          proveedor: x.proveedor,
          fecha: ymd(x.fecha),
          monto: r2(x.monto)
        })),
      posibles: posiblesRet.slice(0, 20)
    }
  };
  // Inventario + lento
  let valor = 0, v90s = 0, n180 = 0, v180 = 0, pend = 0;
  const l90 = [], nom = {};
  for (const q of D.inv){
    nom[q.id] = {
      sku: q.sku,
      nombre: q.nombre
    };
    pend += q.ped_q * q.costo;
    if (!(q.stock > 0)) continue;
    const val = q.stock * q.costo;
    valor += val;
    const u = ymd(q.ultima), dd = u ? dias(u, hoy) : 99999;
    if (dd > 90) {
      l90.push({
        sku: q.sku,
        nombre: q.nombre,
        stock: q.stock,
        valor: r2(val),
        ultimaVenta: u || "nunca"
      });
      v90s += val;
    }
    if (dd > 180) {
      n180++;
      v180 += val;
    }
  }
  const inventario = {
    valor: r2(valor),
    cogs90: v90.costo,
    diasInventario: v90.costo ? Math.round(valor / (v90.costo / 90)) : null,
    ocPendienteRecibir: r2(pend)
  };
  l90.sort((a, b)=>b.valor - a.valor);
  const lento = {
    sinVenta90: {
      n: l90.length,
      valor: r2(v90s)
    },
    sinVenta180: {
      n: n180,
      valor: r2(v180)
    },
    top10: l90.slice(0, 10)
  };
  // Por facturar / programadas
  const pf = {
    monto: 0,
    total: 0,
    n: 0,
    mas7: 0,
    maxDias: 0,
    lista: []
  }, pgm = {
    monto: 0,
    total: 0,
    n: 0,
    lista: []
  };
  for (const o of ovs){
    if (o.cot || o.fact || o.auto || o.cero || o.juicio || o.inv !== "fulfilled") continue;
    if (o.prog && o.prog > hoy) {
      pgm.monto += o.sub;
      pgm.total += o.total;
      pgm.n++;
      pgm.lista.push({
        ov: o.ov,
        cliente: o.cliente,
        monto: o.total,
        fecha: o.fecha,
        programada: o.prog
      });
      continue;
    }
    const dd = dias(o.prog || o.fecha || hoy, hoy);
    pf.monto += o.sub;
    pf.total += o.total;
    pf.n++;
    if (dd > 7) pf.mas7++;
    if (dd > pf.maxDias) pf.maxDias = dd;
    pf.lista.push({
      ov: o.ov,
      cliente: o.cliente,
      monto: o.total,
      fecha: o.fecha,
      dias: dd,
      programada: o.prog || ""
    });
  }
  pf.monto = r2(pf.monto);
  pf.total = r2(pf.total);
  pgm.monto = r2(pgm.monto);
  pgm.total = r2(pgm.total);
  pf.lista.sort(ord);
  pgm.lista.sort((a, b)=>a.programada < b.programada ? -1 : 1);
  // Top productos (costo de la OV prorrateado por subtotal de línea)
  const costoOv = {}, malas = new Set();
  for (const o of ovs){
    costoOv[o.ov] = o.costo;
    if (o.auto || o.cot || o.cero || o.juicio) malas.add(o.ov);
  }
  const byP = {};
  let totP = 0;
  for (const l of D.lin){
    const f = ymd(l.ffact);
    if (!f || f < desde || f > hasta || malas.has(l.ov)) continue;
    const k = l.product_id || l.sku, x = byP[k] ??= {
      id: l.product_id,
      sku: l.sku,
      nombre: l.nombre,
      cantidad: 0,
      subtotal: 0,
      costo: 0
    };
    x.cantidad += l.q;
    x.subtotal += l.sub;
    x.costo += l.osub ? (costoOv[l.ov] || 0) * l.sub / l.osub : 0;
    totP += l.sub;
  }
  const arrP = Object.values(byP).map((x)=>{
    const nm = nom[x.id] || {
      sku: x.sku,
      nombre: x.nombre
    };
    return {
      sku: nm.sku,
      nombre: nm.nombre,
      cantidad: x.cantidad,
      subtotal: r2(x.subtotal),
      utilidad: r2(x.subtotal - x.costo),
      margenPct: x.subtotal ? Math.round((x.subtotal - x.costo) / x.subtotal * 1000) / 10 : null,
      participacionPct: totP ? Math.round(x.subtotal / totP * 1000) / 10 : null
    };
  }).sort((a, b)=>b.subtotal - a.subtotal);
  const topP = {
    items: arrP.slice(0, 5),
    concentracionTop5Pct: totP ? Math.round(arrP.slice(0, 5).reduce((s, x)=>s + x.subtotal, 0) / totP * 1000) / 10 : null
  };
  // Top clientes (Rumi nunca se nombra)
  const byC = {};
  let totC = 0;
  for (const o of ovs){
    if (o.cot || !o.fact || o.auto || o.cero || o.juicio || !o.ffact || o.ffact < desde || o.ffact > hasta) continue;
    const x = byC[o.cliente] ??= {
      cliente: o.cliente,
      subtotal: 0,
      costo: 0
    };
    x.subtotal += o.sub;
    x.costo += o.costo;
    totC += o.sub;
  }
  const topC = Object.values(byC).map((x)=>({
      cliente: x.cliente,
      subtotal: r2(x.subtotal),
      margenPct: x.subtotal ? Math.round((x.subtotal - x.costo) / x.subtotal * 1000) / 10 : null,
      participacionPct: totC ? Math.round(x.subtotal / totC * 1000) / 10 : null
    })).sort((a, b)=>b.subtotal - a.subtotal);
  const top5 = topC.slice(0, 5);
  const cots = {
    n: 0,
    subtotal: 0
  };
  for (const o of ovs)if (o.cot && !o.cero && !o.juicio) {
    cots.n++;
    cots.subtotal += o.sub;
  }
  cots.subtotal = r2(cots.subtotal);
  // Stock quedado
  const sg = await signPaths(D.sq.map((p)=>p.img_storage).filter(Boolean));
  const sq = stockQuedado(D.sq, hoy, sg);
  // Alertas
  const alertas = [];
  if (cur.margenPct !== null && cur.margenPct < 25) alertas.push({
    tipo: "margen",
    texto: "Margen " + cur.margenPct + "% (menos de 25%)"
  });
  if (cxc.mas90 > 10000) alertas.push({
    tipo: "cxc90",
    texto: "CxC +90 días: $" + cxc.mas90.toFixed(2)
  });
  if (pf.mas7 > 0) alertas.push({
    tipo: "porFacturar",
    texto: pf.mas7 + " orden(es) por facturar con más de 7 días"
  });
  if (inventario.diasInventario !== null && inventario.diasInventario > 150) alertas.push({
    tipo: "inventario",
    texto: "Días de inventario: " + inventario.diasInventario
  });
  if (caja30 < 0) alertas.push({
    tipo: "caja",
    texto: "Caja proyectada a 30 días negativa: $" + caja30.toFixed(2)
  });
  // Historia + spark
  const y0 = hoy.slice(0, 4) + "-01-01";
  const lunes = (f)=>{
    const p = f.split("-"), dw = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
    return add(f, -((dw + 6) % 7));
  };
  const gran = tab === "anio" ? "anio" : tab === "mes" ? "mes" : tab === "semana" ? "semana" : "dia";
  const clave = (f)=>gran === "anio" ? f.slice(0, 4) : gran === "mes" ? f.slice(0, 7) : gran === "semana" ? lunes(f) : f;
  const claves = [];
  if (gran === "dia") for(let d = y0; d <= hoy; d = add(d, 1))claves.push(d);
  else if (gran === "semana") for(let w = lunes(y0); w <= hoy; w = add(w, 7))claves.push(w);
  else if (gran === "mes") for(let m = 1; m <= +hoy.slice(5, 7); m++)claves.push(hoy.slice(0, 5) + ("0" + m).slice(-2));
  else {
    let ym = +hoy.slice(0, 4);
    for (const o of ovs)if (o.fact && o.ffact && !o.cot && !o.cero && !o.auto) ym = Math.min(ym, +o.ffact.slice(0, 4));
    for(let y = ym; y <= +hoy.slice(0, 4); y++)claves.push(String(y));
  }
  const idx = {}, pts = claves.map((k, i)=>{
    idx[k] = i;
    return {
      k,
      facturado: 0,
      utilidad: 0,
      margenPct: null,
      cobrado: 0,
      n: 0
    };
  });
  for (const o of ovs){
    if (o.cot || !o.fact || o.auto || o.cero || !o.ffact || o.ffact > hoy) continue;
    const i = idx[clave(o.ffact)];
    if (i === undefined) continue;
    pts[i].facturado += o.sub;
    pts[i].utilidad += o.sub - o.costo;
    pts[i].n++;
  }
  for (const p of pg){
    if (p.tipo !== "PAGO" || !p.fecha || p.fecha > hoy) continue;
    const i = idx[clave(p.fecha)];
    if (i !== undefined) pts[i].cobrado += p.monto;
  }
  pts.forEach((x)=>{
    x.facturado = r2(x.facturado);
    x.utilidad = r2(x.utilidad);
    x.cobrado = r2(x.cobrado);
    x.margenPct = x.facturado ? Math.round(x.utilidad / x.facturado * 1000) / 10 : null;
  });
  const spark = {
    facturado: [],
    margen: [],
    cobrado: []
  };
  for(let s = 7; s >= 0; s--){
    const rr = s ? prev(tab, desde, hasta, s) : [
      desde,
      hasta
    ];
    const fm = facturado(ovs, rr[0], rr[1]);
    spark.facturado.push(fm.subtotal);
    spark.margen.push(fm.margenPct === null ? 0 : fm.margenPct);
    spark.cobrado.push(cobradoF(pg, auto, rr[0], rr[1]).pagos);
  }
  const facturas = ovs.filter((o)=>!(o.cot || !o.fact || o.auto || o.cero || !o.ffact || o.ffact < desde || o.ffact > hasta)).map((o)=>({
      ov: o.ov,
      factura: o.nfact,
      cliente: o.juicio ? "(excluido)" : o.cliente,
      fecha: o.ffact,
      subtotal: o.sub,
      iva: o.iva,
      total: o.total,
      utilidad: r2(o.sub - o.costo),
      margenPct: o.sub ? Math.round((o.sub - o.costo) / o.sub * 1000) / 10 : null
    })).sort((a, b)=>a.fecha !== b.fecha ? a.fecha < b.fecha ? 1 : -1 : String(a.factura) < String(b.factura) ? 1 : -1);
  // ===== b259: extras del Dashboard =====
  const enP = (f)=>f && f >= desde && f <= hasta, enPr = (f)=>f && f >= pr[0] && f <= pr[1];
  const imgOf = {};
  for (const q of D.inv)imgOf[q.id] = q.img_storage;
  // Top productos completo + contribución al margen + ABC
  const prodAll = Object.values(byP).map((x)=>({
      id: x.id,
      sku: (nom[x.id] || x).sku,
      nombre: (nom[x.id] || x).nombre,
      cantidad: r2(x.cantidad),
      subtotal: r2(x.subtotal),
      utilidad: r2(x.subtotal - x.costo),
      margenPct: x.subtotal ? Math.round((x.subtotal - x.costo) / x.subtotal * 1000) / 10 : null
    }));
  const utilTot = prodAll.reduce((a, x)=>a + Math.max(0, x.utilidad), 0), ventTot = prodAll.reduce((a, x)=>a + x.subtotal, 0);
  let acum = 0;
  prodAll.sort((a, b)=>b.subtotal - a.subtotal).forEach((x)=>{
    acum += x.subtotal;
    const c = ventTot ? acum / ventTot : 0;
    x.abc = c <= 0.8 ? "A" : c <= 0.95 ? "B" : "C";
    x.partVentaPct = ventTot ? Math.round(x.subtotal / ventTot * 1000) / 10 : null;
    x.partMargenPct = utilTot ? Math.round(Math.max(0, x.utilidad) / utilTot * 1000) / 10 : null;
  });
  const abc = {
    A: {
      n: 0,
      venta: 0,
      utilidad: 0
    },
    B: {
      n: 0,
      venta: 0,
      utilidad: 0
    },
    C: {
      n: 0,
      venta: 0,
      utilidad: 0
    }
  };
  for (const x of prodAll){
    abc[x.abc].n++;
    abc[x.abc].venta += x.subtotal;
    abc[x.abc].utilidad += x.utilidad;
  }
  for(const k in abc){
    abc[k].venta = r2(abc[k].venta);
    abc[k].utilidad = r2(abc[k].utilidad);
  }
  const top = (key)=>prodAll.slice().sort((a, b)=>(b[key] ?? -1e9) - (a[key] ?? -1e9)).slice(0, 20);
  const ranks = {
    facturacion: top("subtotal"),
    margen: top("utilidad"),
    margenPct: prodAll.filter((x)=>x.subtotal >= 200).sort((a, b)=>(b.margenPct ?? -1e9) - (a.margenPct ?? -1e9)).slice(0, 20),
    cantidad: top("cantidad")
  };
  let ac2 = 0;
  const pareto = prodAll.slice().sort((a, b)=>b.utilidad - a.utilidad).slice(0, 40).map((x)=>{
    ac2 += Math.max(0, x.utilidad);
    return {
      sku: x.sku,
      utilidad: x.utilidad,
      acumPct: utilTot ? Math.round(ac2 / utilTot * 1000) / 10 : 0
    };
  });
  // b266: TODOS los productos de cada clase A/B/C (compacto, ordenados por facturación)
  const abcItems = {
    A: [],
    B: [],
    C: []
  };
  for (const x of prodAll)abcItems[x.abc].push(x);
  const needImg = new Set();
  for(const k in ranks)for (const x of ranks[k])if (imgOf[x.id]) needImg.add(imgOf[x.id]);
  for (const x of prodAll.slice(0, 800))if (imgOf[x.id]) needImg.add(imgOf[x.id]);
  const sg2 = await signPaths([
    ...needImg
  ]);
  for(const k in ranks)ranks[k] = ranks[k].map((x)=>({
      ...x,
      img: sg2[imgOf[x.id]] || ""
    }));
  for(const k in abcItems)abcItems[k] = abcItems[k].map((x)=>({
      sku: x.sku,
      nombre: x.nombre,
      img: sg2[imgOf[x.id]] || "",
      cantidad: x.cantidad,
      subtotal: x.subtotal,
      utilidad: x.utilidad,
      margenPct: x.margenPct,
      partVentaPct: x.partVentaPct,
      partMargenPct: x.partMargenPct
    }));
  // Top clientes (10) con utilidad y nº facturas
  const cli10 = Object.values(byC).map((x)=>({
      cliente: x.cliente,
      subtotal: r2(x.subtotal),
      utilidad: r2(x.subtotal - x.costo),
      margenPct: x.subtotal ? Math.round((x.subtotal - x.costo) / x.subtotal * 1000) / 10 : null,
      participacionPct: totC ? Math.round(x.subtotal / totC * 1000) / 10 : null,
      facturas: ovs.filter((o)=>o.cliente === x.cliente && o.fact && !o.cot && !o.cero && !o.auto && enP(o.ffact)).length
    })).sort((a, b)=>b.subtotal - a.subtotal).slice(0, 10);
  // Compras: top proveedores del período + ventas vs compras por punto de la historia
  const byV = {};
  let compTot = 0, compPrev = 0;
  for (const c of D.comp){
    if (enP(c.fecha)) {
      const x = byV[c.proveedor] ??= {
        proveedor: c.proveedor,
        subtotal: 0,
        ocs: 0
      };
      x.subtotal += c.sub;
      x.ocs++;
      compTot += c.sub;
    }
    if (enPr(c.fecha)) compPrev += c.sub;
    const i = idx[clave(c.fecha || "")];
    if (c.fecha && c.fecha <= hoy && i !== undefined) pts[i].compras = r2((pts[i].compras || 0) + c.sub);
  }
  pts.forEach((x)=>{
    x.compras = x.compras || 0;
  });
  const topProv = Object.values(byV).map((x)=>({
      ...x,
      subtotal: r2(x.subtotal),
      participacionPct: compTot ? Math.round(x.subtotal / compTot * 1000) / 10 : null
    })).sort((a, b)=>b.subtotal - a.subtotal).slice(0, 10);
  // Ticket, nº OV, conversión cotización→OV
  const ovP = ovs.filter((o)=>!o.cot && !o.auto && !o.cero && !o.juicio && enP(o.fecha)), ovPv = ovs.filter((o)=>!o.cot && !o.auto && !o.cero && !o.juicio && enPr(o.fecha));
  const cotP = ovs.filter((o)=>o.cot && !o.cero && !o.juicio && enP(o.fecha)).length, convP = ovP.filter((o)=>o.quote_number).length;
  const cotPv = ovs.filter((o)=>o.cot && !o.cero && !o.juicio && enPr(o.fecha)).length, convPv = ovPv.filter((o)=>o.quote_number).length;
  const comercial = {
    ticketPromedio: cur.facturas ? r2(cur.subtotal / cur.facturas) : null,
    ticketAnterior: pv.facturas ? r2(pv.subtotal / pv.facturas) : null,
    ovs: ovP.length,
    ovsAnterior: ovPv.length,
    ovsMonto: r2(ovP.reduce((a, o)=>a + o.sub, 0)),
    cotizaciones: cotP,
    convertidas: convP,
    conversionPct: cotP + convP ? Math.round(convP / (cotP + convP) * 1000) / 10 : null,
    conversionAnteriorPct: cotPv + convPv ? Math.round(convPv / (cotPv + convPv) * 1000) / 10 : null,
    nota: "Conversión = OV del período que vienen de una cotización ÷ (cotizaciones abiertas del período + esas OV)."
  };
  // Inventario: rotación, días, stock bajo
  const c365 = facturado(ovs, add(hoy, -364), hoy).costo;
  const sgB = await signPaths(D.bajo.map((x)=>x.img_storage).filter(Boolean));
  const invK = {
    valor: inventario.valor,
    rotacion: inventario.valor ? mcRound(c365 / inventario.valor * 100) / 100 : null,
    cogs365: c365,
    diasInventario: inventario.diasInventario,
    stockBajo: {
      n: D.bajo.length,
      lista: D.bajo.map((x)=>({
          sku: x.sku,
          nombre: x.nombre,
          img: sgB[x.img_storage] || "",
          stock: x.stock,
          minimo: x.minimo,
          pedir: x.pedir,
          enPedido: x.en_pedido
        })).sort((a, b)=>a.stock - a.minimo - (b.stock - b.minimo)).slice(0, 150)
    }
  };
  const extras = {
    periodo: {
      desde,
      hasta,
      anteriorDesde: pr[0],
      anteriorHasta: pr[1]
    },
    productos: {
      ranks,
      abc,
      abcItems,
      pareto,
      totalVenta: r2(ventTot),
      totalUtilidad: r2(utilTot),
      n: prodAll.length
    },
    clientes: cli10,
    proveedores: {
      items: topProv,
      total: r2(compTot),
      anterior: r2(compPrev),
      vsAnteriorPct: pct(compTot, compPrev)
    },
    comercial,
    inventario: invK,
    margenTendencia: pts.map((x)=>({
        k: x.k,
        margenPct: x.margenPct
      }))
  };
  // Operaciones
  const pendM = {};
  for (const l of D.pend)if (l.q > 0.0001) (pendM[l.id] ??= []).push(l);
  const stock = {};
  for (const s of D.stk)(stock[s.product_id] ??= {})[s.location_id] = s.q;
  const it = (o, ex)=>({
      ov: o.ov,
      factura: o.fact ? o.nfact : "",
      cliente: o.cliente,
      monto: o.total,
      fecha: o.fecha,
      estado: o.inv,
      ...ex
    });
  const grupo = ()=>({
      n: 0,
      monto: 0,
      lista: []
    });
  const G = {
    abiertas: grupo(),
    listas: grupo(),
    porDespachar: grupo(),
    despachadasSinFacturar: grupo(),
    facturadasSinPagar: grupo(),
    atrasadas: grupo(),
    sinFechaEntrega: 0,
    despFact: grupo(),
    despSinFact: grupo(),
    factSinDesp: grupo(),
    niNi: grupo()
  };
  const ad = (g, o, ex, m)=>{
    g.n++;
    g.monto = r2(g.monto + (m !== undefined ? m : o.total));
    g.lista.push(it(o, ex || {}));
  };
  for (const o of ovs.filter((o)=>!(o.cot || o.auto || o.cero || o.juicio) && !(o.inv === "fulfilled" && o.fact && !(o.saldo > 0.05))).sort((a, b)=>a.fecha < b.fecha ? -1 : 1)){
    ad(G.abiertas, o);
    const desp = o.inv === "fulfilled";
    if (!desp) {
      ad(G.porDespachar, o);
      const ls = pendM[o.id] || [];
      let okk = true;
      for (const l of ls){
        const s = stock[l.product_id] && stock[l.product_id][l.location_id] || 0;
        if (s + 1e-9 < l.q) okk = false;
      }
      if (okk) {
        for (const l of ls){
          (stock[l.product_id] ??= {})[l.location_id] = ((stock[l.product_id] || {})[l.location_id] || 0) - l.q;
        }
        ad(G.listas, o);
      }
      if (o.entrega) {
        if (o.entrega < hoy) ad(G.atrasadas, o, {
          entrega: o.entrega,
          diasAtraso: dias(o.entrega, hoy)
        });
      } else G.sinFechaEntrega++;
    }
    if (desp && !o.fact) ad(G.despachadasSinFacturar, o);
    if (desp && o.fact) ad(G.despFact, o, {
      saldo: o.saldo
    });
    else if (desp) ad(G.despSinFact, o, {
      programada: o.prog || ""
    });
    else if (o.fact) ad(G.factSinDesp, o, {
      saldo: o.saldo
    });
    else ad(G.niNi, o, {
      programada: o.prog || ""
    });
    if (o.fact && !o.anticipo && o.saldo > 0.05) ad(G.facturadasSinPagar, o, {
      saldo: o.saldo,
      vence: o.vence
    }, o.saldo);
  }
  G.listasDisponible = true;
  for(const k in G)if (G[k] && G[k].lista) G[k].lista = G[k].lista.sort(ord).slice(0, 150);
  const v = {
    ok: true,
    version: "cfo2-sb",
    fuente: "supabase",
    tab,
    hoy,
    alertas,
    historia: {
      gran,
      puntos: pts
    },
    spark,
    facturas: facturas.slice(0, 300),
    cobradoAnterior: cobradoF(pg, auto, pr[0], pr[1]),
    margenAnterior: pv.margenPct,
    facturado: fac,
    cobrado,
    cxc,
    dso: {
      dias: dso,
      cxc: cxc.total,
      ventas90ConIva: v90.total,
      semaforo: dso === null ? "" : dso <= 45 ? "verde" : dso > 60 ? "rojo" : "amarillo"
    },
    caja30: {
      // b772: neto/cobrar/pagar van DENTRO de total_caja.saldo_caja (igual que los totales).
      // Las claves sueltas «neto»/«cobrar»/«pagar» no coinciden con RX_PRECIO ni RX_SALDO de perm.ts,
      // así que si quedaran arriba un usuario con $saldos=0, $precios=0 o sin dash.montos las seguiría viendo.
      total_caja: {
        saldo_caja: {
          neto: caja30,
          cobrar: cxc.vence30,
          pagar: cxp.vence30,
          cobrarDe: cxc.total,
          pagarDe: cxp.deuda,
          cobrarDespues30: r2(Math.max(0, cxc.total - cxc.vence30 - cxc.mas90)),
          cobrarMas90: cxc.mas90,
          pagarDespues30: r2(Math.max(0, cxp.deuda - cxp.vence30))
        }
      }
    },
    cxp,
    inventario,
    lento,
    porFacturar: {
      monto: pf.monto,
      total: pf.total,
      n: pf.n,
      mas7: pf.mas7,
      maxDias: pf.maxDias,
      lista: pf.lista.slice(0, 150)
    },
    programadas: pgm,
    topProductos: topP,
    topClientes: {
      items: top5,
      concentracionTop5Pct: totC ? Math.round(top5.reduce((s, x)=>s + x.subtotal, 0) / totC * 1000) / 10 : null
    },
    cotizaciones: cots,
    operaciones: G,
    stockQuedado: sq,
    extras,
    omitidos
  };
  cache[key] = {
    t: Date.now(),
    v
  };
  try {
    await sql`insert into app.dash_cache(key, payload, at) values (${key}, ${sql.json(v)}, now()) on conflict (key) do update set payload=excluded.payload, at=now()`;
    await sql`delete from app.dash_cache where at < now() - interval '2 days'`;
  } catch (_e) {}
  return {
    ...v,
    cache: "",
    ms: Date.now() - t0
  };
}
// ===== b260: Inicio (KPIs del home) e Historial de ventas desde Supabase (mismo formato que getLandingHome / getDashboard) =====
async function ovsBase(sql) {
  return await sql`select s.id::text sid, coalesce(s.inflow_id::text,'') id, s.order_number ov, coalesce(c.name,'') cliente, (s.order_date at time zone ${TZ})::date::text fecha,
      coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text ffact, coalesce(s.subtotal,0)::float sub, coalesce(s.tax1,0)::float iva, coalesce(s.total,0)::float total,
      coalesce(s.balance, s.total - coalesce(s.amount_paid,0), 0)::float saldo, coalesce(cg.cogs,0)::float costo, lower(coalesce(s.inventory_status,'')) inv, coalesce(s.payment_status,'') pago,
      s.is_quote cot, coalesce(s.is_invoiced,false) fact, coalesce(nullif(i.numero_sri,''), nullif(s.factura_sri,''), s.custom_fields->>'custom1', '') factura
    from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
      left join app.v_so_cogs_final cg on cg.order_number=s.order_number
    where not coalesce(s.is_cancelled,false)`;
}
export async function home(op, b, sql) {
  if (op !== "dash_home" && op !== "dash_hist") return null;
  const t0 = Date.now(), hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const key = op + "|" + hoy + "|" + (op === "dash_home" ? String(b.customersWindow || "l12m") : b.fromDate + "|" + b.toDate);
  if (!b.fresh) {
    try {
      const [row] = await sql`select payload, extract(epoch from now()-at)::int edad from app.dash_cache where key=${key}`;
      if (row && row.edad < 600) return {
        ...row.payload,
        cache: "db",
        ms: Date.now() - t0
      };
    } catch (_e) {}
  }
  const rows = (await ovsBase(sql)).map((r)=>({
      ...r,
      fecha: ymd(r.fecha),
      ffact: ymd(r.ffact),
      sub: r2(r.sub),
      iva: r2(r.iva),
      total: r2(r.total),
      saldo: r2(r.saldo),
      costo: r2(r.costo)
    }));
  let out;
  if (op === "dash_hist") {
    const from = ymd(b.fromDate), to = ymd(b.toDate);
    if (!from || !to) return {
      ok: false,
      error: "Rango de fechas inválido"
    };
    const agg = {
      subtotal: 0,
      iva: 0,
      total: 0,
      ordenes: 0,
      fulfilled: 0,
      started: 0,
      unfulfilled: 0,
      invoiced: 0,
      cotizaciones: 0,
      subtotalFact: 0,
      ivaFact: 0,
      totalFact: 0,
      costoFact: 0,
      utilFact: 0,
      subtotalNoFact: 0,
      ivaNoFact: 0,
      totalNoFact: 0,
      costoNoFact: 0,
      utilNoFact: 0
    };
    const orders = [], byC = {};
    for (const r of rows){
      const inF = r.fact && r.ffact && r.ffact >= from && r.ffact <= to, inO = r.fecha && r.fecha >= from && r.fecha <= to;
      if (!(r.cot ? inO : inF || inO && !r.fact)) continue;
      const rumi = juicio(r.cliente);
      orders.push({
        id: r.id,
        ov: r.ov,
        cliente: rumi ? "(excluido)" : r.cliente,
        fecha: r.fecha || r.ffact,
        fechaFactura: r.ffact || "",
        subtotal: r.sub,
        iva: r.iva,
        total: r.total,
        saldo: r.saldo,
        costo: r.costo,
        utilidad: r.costo > 0 ? r2(r.sub - r.costo) : null,
        inv: r.inv,
        pago: r.pago,
        cotizacion: !!r.cot,
        facturada: !!r.fact,
        factura: r.factura
      });
      if (r.cot) {
        agg.cotizaciones++;
        continue;
      }
      agg.subtotal += r.sub;
      agg.iva += r.iva;
      agg.total += r.total;
      agg.ordenes++;
      if (r.inv === "fulfilled") agg.fulfilled++;
      else if (r.inv === "started") agg.started++;
      else agg.unfulfilled++;
      if (inF) {
        agg.invoiced++;
        agg.subtotalFact += r.sub;
        agg.ivaFact += r.iva;
        agg.totalFact += r.total;
        agg.costoFact += r.costo;
        if (r.cliente && !rumi) {
          const x = byC[r.cliente] ??= {
            cliente: r.cliente,
            subtotal: 0,
            ordenes: 0
          };
          x.subtotal += r.sub;
          x.ordenes++;
        }
      } else {
        agg.subtotalNoFact += r.sub;
        agg.ivaNoFact += r.iva;
        agg.totalNoFact += r.total;
        agg.costoNoFact += r.costo;
      }
    }
    agg.utilFact = r2(agg.subtotalFact - agg.costoFact);
    agg.utilNoFact = r2(agg.subtotalNoFact - agg.costoNoFact);
    for (const k of [
      "subtotal",
      "iva",
      "total",
      "subtotalFact",
      "ivaFact",
      "totalFact",
      "costoFact",
      "subtotalNoFact",
      "ivaNoFact",
      "totalNoFact",
      "costoNoFact"
    ])agg[k] = r2(agg[k]);
    const top = Object.values(byC).map((x)=>({
        ...x,
        subtotal: r2(x.subtotal)
      })).sort((a, b)=>b.subtotal - a.subtotal).slice(0, 5);
    orders.sort((a, b)=>a.fecha < b.fecha ? 1 : -1);
    out = {
      ok: true,
      fuente: "supabase",
      agg,
      topClientes: top,
      orders: orders.slice(0, 300)
    };
  } else {
    const win = String(b.customersWindow || "l12m").toLowerCase(), y = +hoy.slice(0, 4), mo = +hoy.slice(5, 7), day = +hoy.slice(8, 10);
    const dim = (yy, mm)=>new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const pm = mo === 1 ? 12 : mo - 1, py = mo === 1 ? y - 1 : y, p2 = (n)=>("0" + n).slice(-2);
    const W = {
      today: [
        hoy,
        hoy
      ],
      mtd: [
        hoy.slice(0, 8) + "01",
        hoy
      ],
      momPrev: [
        py + "-" + p2(pm) + "-01",
        py + "-" + p2(pm) + "-" + p2(Math.min(day, dim(py, pm)))
      ],
      ytd: [
        y + "-01-01",
        hoy
      ],
      ytdPrev: [
        y - 1 + "-01-01",
        y - 1 + "-" + p2(mo) + "-" + p2(Math.min(day, dim(y - 1, mo)))
      ],
      l12m: [
        add(hoy, -364),
        hoy
      ],
      l12mPrev: [
        add(hoy, -729),
        add(hoy, -365)
      ]
    };
    const enW = (r, w)=>!r.cot && r.fact && r.ffact && r.ffact >= w[0] && r.ffact <= w[1];
    const agg = (w)=>{
      const m = {
        subTotal: 0,
        iva: 0,
        total: 0,
        margin: 0,
        marginPct: 0,
        orders: 0,
        customers: 0,
        aov: 0
      }, cu = {};
      for (const r of rows){
        if (!enW(r, w)) continue;
        m.subTotal += r.sub;
        m.iva += r.iva;
        m.total += r.total;
        m.orders++;
        if (r.cliente) cu[r.cliente] = 1;
        m.margin += r.sub - r.costo;
      }
      m.subTotal = r2(m.subTotal);
      m.iva = r2(m.iva);
      m.total = r2(m.total);
      m.margin = r2(m.margin);
      m.customers = Object.keys(cu).length;
      m.aov = m.orders ? r2(m.subTotal / m.orders) : 0;
      m.marginPct = m.subTotal > 0 ? Math.round(m.margin / m.subTotal * 1e6) / 1e6 : 0;
      return m;
    };
    const dl = (c, p)=>({
        current: c,
        previous: p,
        deltaSubTotal: r2(c.subTotal - p.subTotal),
        deltaSubTotalPct: p.subTotal === 0 ? null : Math.round((c.subTotal - p.subTotal) / p.subTotal * 1e6) / 1e6,
        deltaMarginPp: mcRound((c.marginPct - p.marginPct) * 100 * 100) / 100,
        deltaOrders: c.orders - p.orders
      });
    const tw = W[win] || W.l12m, byC = {};
    let ws = 0;
    for (const r of rows){
      if (!enW(r, tw)) continue;
      ws += r.sub;
      if (juicio(r.cliente)) continue; // Rumi suma al total pero nunca se nombra
      const k = r.cliente || "(sin nombre)", c = byC[k] ??= {
        name: k,
        subTotal: 0,
        iva: 0,
        total: 0,
        margin: 0,
        orders: 0
      };
      c.subTotal += r.sub;
      c.iva += r.iva;
      c.total += r.total;
      c.orders++;
      c.margin += r.sub - r.costo;
    }
    ws = r2(ws);
    const rk = Object.values(byC).map((c)=>({
        ...c,
        subTotal: r2(c.subTotal),
        iva: r2(c.iva),
        total: r2(c.total),
        margin: r2(c.margin),
        marginPct: c.subTotal > 0 ? Math.round(c.margin / c.subTotal * 1e6) / 1e6 : 0,
        aov: c.orders ? r2(c.subTotal / c.orders) : 0
      })).sort((a, b)=>b.subTotal - a.subTotal);
    const sm = (a)=>r2(a.reduce((s, x)=>s + x.subTotal, 0));
    // +90: mismo número que el panel CFO (dash_cfo usa vence por RIDE)
    let mas90 = 0;
    try {
      const [cr] = await sql`select payload->'cxc'->>'mas90' v from app.dash_cache where key like 'mes|%' order by at desc limit 1`;
      mas90 = parseFloat(cr && cr.v) || 0;
    } catch (_e) {}
    out = {
      ok: true,
      fuente: "supabase",
      meta: {
        asOf: new Date().toISOString(),
        timezone: TZ,
        currency: "USD",
        criterio: "facturado por fecha de factura (igual que Historial)",
        marginNote: "subtotal − costo (igual que Historial)"
      },
      today: agg(W.today),
      mtd: agg(W.mtd),
      mom: dl(agg(W.mtd), agg(W.momPrev)),
      yoyYtd: dl(agg(W.ytd), agg(W.ytdPrev)),
      l12m: dl(agg(W.l12m), agg(W.l12mPrev)),
      topCustomers: {
        window: W[win] ? win : "l12m",
        items: rk.slice(0, 5),
        concentrationTop5: ws > 0 ? Math.round(sm(rk.slice(0, 5)) / ws * 1e6) / 1e6 : 0,
        concentrationTop10: ws > 0 ? Math.round(sm(rk.slice(0, 10)) / ws * 1e6) / 1e6 : 0
      },
      ar90: {
        monto: mas90,
        opsExclRumi: mas90,
        note: ""
      }
    };
  }
  try {
    await sql`insert into app.dash_cache(key, payload, at) values (${key}, ${sql.json(out)}, now()) on conflict (key) do update set payload=excluded.payload, at=now()`;
  } catch (_e) {}
  return {
    ...out,
    ms: Date.now() - t0
  };
}
