import { mcRound } from './round.ts';
// b362-reo: Motor de reorden sin Apps Script. Port fiel de AdminAPI v151 (reorderData_, apiGetReorderSettings_, CSVs) +
// Ventas_Prod de InflowSync (cod4.gs): solo órdenes reales (no cotizaciones, no canceladas), sin 1044-*, 1020-*, 1045-3*.
// Paridad verificada 2026-10-16 contra la hoja Ventas_Prod: 803/803 productos idénticos (qTotal, órdenes, q365).
const COBERTURA_POR_COSTO = [
  {
    hastaCosto: 5,
    factor: 4
  },
  {
    hastaCosto: 25,
    factor: 2.5
  },
  {
    hastaCosto: 100,
    factor: 1.5
  },
  {
    hastaCosto: 300,
    factor: 1
  },
  {
    hastaCosto: Infinity,
    factor: 0.75
  }
];
const PRODUCTOS_CONTRA_PEDIDO = [
  "PVC",
  "CAJA PLAST",
  "CAJAS PLAST",
  "PORTATESTIGO",
  "SEPARADOR"
];
const REORDER_OVERRIDES = [
  {
    contiene: "P3169",
    enable: true,
    punto: 1,
    qty: 1,
    vendor: "BOYLES BROS DIAMANTINA S.A"
  },
  {
    contiene: "ZENEZIZ",
    enable: false
  }
];
const REORDER_SKUS_SERIALIZADOS = [
  "MCOR000330",
  "MCOR000940"
];
const up = (s)=>String(s || "").toUpperCase().replace(/Á/g, "A").replace(/É/g, "E").replace(/Í/g, "I").replace(/Ó/g, "O").replace(/Ú/g, "U");
const factorPorCosto = (c)=>{
  for (const x of COBERTURA_POR_COSTO)if (c <= x.hastaCosto) return x.factor;
  return 1;
};
const override = (n)=>REORDER_OVERRIDES.find((o)=>o.contiene && up(n).indexOf(up(o.contiene)) >= 0) || null;
const contraPedido = (n)=>PRODUCTOS_CONTRA_PEDIDO.some((k)=>up(n).indexOf(k) >= 0);
function clase(r) {
  if (!r || !r.qT) return "nunca";
  if ((r.o365 || 0) >= 3) return "recurrente";
  return (r.oAnios || []).filter((o)=>o >= 2).length >= 3 ? "recurrente" : "esporadico";
}
const r1 = (x)=>Math.round(x * 10) / 10, r2 = (x)=>mcRound(x * 100) / 100;
const hoyEC = ()=>new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const b64 = (t)=>{
  const u = new TextEncoder().encode(t);
  let s = "";
  for(let i = 0; i < u.length; i += 0x8000)s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const q = (v)=>{
  v = v == null ? "" : String(v);
  return v.indexOf(",") >= 0 || v.indexOf('"') >= 0 ? '"' + v.replace(/"/g, '""') + '"' : v;
};
async function base(sql) {
  const anio = Number(hoyEC().slice(0, 4));
  const inv = await sql`select p.id, p.sku, p.name nombre, coalesce(p.marca,'') marca, coalesce(v.stock,0)::float stock, coalesce(v.costo,0)::float costo, coalesce(v.precio,0)::float precio
    from app.products p join app.v_inventario_portal v on v.sku=p.sku where p.is_active`;
  const vs = await sql`with s as (select s.id, (s.order_date at time zone 'America/Guayaquil')::date f from app.sales_orders s
      where not s.is_quote and not coalesce(s.is_cancelled,false) and s.order_date is not null
      and not (regexp_replace(coalesce(substring(s.order_number from '(\\d[\\d-]*)$'), s.order_number), '^0+', '') ~ '^(1044-|1020-|1045-3($|-))'))
    select l.product_id pid, sum(l.quantity)::float "qT", count(*)::int orders, max(s.f)::text last,
      coalesce(sum(l.quantity) filter (where s.f > current_date-90),0)::float q90, coalesce(sum(l.quantity) filter (where s.f > current_date-180),0)::float q180,
      coalesce(sum(l.quantity) filter (where s.f > current_date-365),0)::float q365, (count(*) filter (where s.f > current_date-365))::int o365,
      array[${anio},${anio - 1},${anio - 2},${anio - 3}]::int[] ys, array_agg(extract(year from s.f)::int) ya, array_agg(l.quantity::float) yq
    from s join app.sales_order_lines l on l.sales_order_id=s.id where l.product_id is not null and coalesce(l.quantity,0)<>0 group by 1`;
  const rot = {};
  for (const r of vs){
    const ys = [
      anio,
      anio - 1,
      anio - 2,
      anio - 3
    ];
    r.anios = ys.map((y)=>r.ya.reduce((a, x, i)=>a + (x === y ? r.yq[i] : 0), 0));
    r.oAnios = ys.map((y)=>r.ya.filter((x)=>x === y).length);
    rot[r.pid] = r;
  }
  return {
    inv,
    rot
  };
}
export async function reoData(b, sql, B) {
  const lead = Math.max(1, parseInt(b.leadDias, 10) || 20), colchon = Math.max(0, parseInt(b.coberturaDias, 10) || 10), ciclo = Math.max(7, parseInt(b.cicloDias, 10) || 30);
  const horizonte = ciclo + lead + colchon;
  const { inv, rot } = B || await base(sql);
  const hoy = Date.now(), diasDesde = (f)=>f ? Math.round((hoy - new Date(f).getTime()) / 864e5) : 99999;
  const reordenar = [], volumenAlto = [], promo = [], pausar = [], noReponer = [];
  for (const p of inv){
    const { sku, nombre, marca, stock, costo, precio } = p;
    const r = rot[p.id] || {
      q90: 0,
      q180: 0,
      q365: 0,
      last: ""
    };
    const rate = Math.max(r.q90 / 3, r.q180 / 6, r.q365 / 12), dUlt = diasDesde(r.last);
    if (contraPedido(nombre)) {
      if (rate > 0) noReponer.push({
        sku,
        nombre,
        marca,
        stock,
        velMes: r1(rate),
        ultimaVenta: r.last || "",
        razon: "Entrega local en ~1 semana (PVC/plásticos): se compra al proveedor contra el pedido del cliente, sin stock"
      });
      continue;
    }
    const cl = clase(r);
    if (rate > 0 && cl === "recurrente") {
      const hProd = Math.max(ciclo + lead, Math.round(horizonte * factorPorCosto(costo)));
      const objetivo = Math.max(1, Math.ceil(rate * hProd / 30)), puntoReorden = Math.max(1, Math.ceil(rate * (lead + colchon) / 30));
      const qty = Math.ceil(objetivo - stock);
      if (qty > 0) reordenar.push({
        sku,
        nombre,
        marca,
        stock,
        velMes: r1(rate),
        objetivo,
        puntoReorden,
        sugerido: qty,
        diasCobertura: hProd,
        cubreDias: stock > 0 ? Math.round(stock / rate * 30) : 0,
        costoPedido: r2(qty * costo)
      });
      if (rate >= 10 && qty > 0) volumenAlto.push({
        sku,
        nombre,
        marca,
        stock,
        velMes: r1(rate),
        sugerido: qty,
        costoPedido: r2(qty * costo),
        duraDias: horizonte
      });
    } else if (rate > 0 && cl === "esporadico") {
      const o = r.o365 || 0;
      noReponer.push({
        sku,
        nombre,
        marca,
        stock,
        velMes: r1(rate),
        ultimaVenta: r.last || "",
        razon: "Solo " + o + " venta" + (o === 1 ? "" : "s") + " en los últimos 12 meses (" + r.orders + " en 4 años) — la cantidad no compensa la falta de frecuencia: comprar contra pedido"
      });
    }
    if (stock > 0 && (cl === "nunca" || dUlt > 365)) {
      const tipo = cl === "nunca" ? "costo" : "lote";
      promo.push({
        sku,
        nombre,
        marca,
        stock,
        tipo,
        ultimaVenta: r.last || "nunca",
        dias: dUlt === 99999 ? null : dUlt,
        precioLista: precio,
        precioSugerido: tipo === "costo" ? r2(costo) : r2(precio > 0 ? precio * 0.7 : costo * 1.15),
        valorCosto: r2(stock * costo)
      });
    }
    if (Math.abs(stock) < 0.001 && dUlt > 365 && cl !== "recurrente") pausar.push({
      sku,
      nombre,
      marca,
      ultimaVenta: r.last || "nunca"
    });
  }
  reordenar.sort((a, b)=>b.velMes - a.velMes);
  volumenAlto.sort((a, b)=>b.velMes - a.velMes);
  promo.sort((a, b)=>b.valorCosto - a.valorCosto);
  noReponer.sort((a, b)=>b.velMes - a.velMes);
  return {
    lead,
    colchon,
    ciclo,
    horizonte,
    reordenar,
    volumenAlto: volumenAlto.slice(0, 30),
    promo,
    pausar,
    noReponer
  };
}
async function settings(b, sql) {
  const lead = Math.max(1, parseInt(b.leadDias, 10) || 20), cobertura = Math.max(0, parseInt(b.coberturaDias, 10) || 10), cicloD = Math.max(7, parseInt(b.cicloDias, 10) || 30);
  const B = await base(sql);
  const byId = {};
  for (const p of B.inv)byId[p.id] = p;
  // Base = lo que inFlow exportaba (Import_Reorder_Base): cada producto activo en BODEGA PRINCIPAL + su configuración actual (app.product_reorder)
  const rows = await sql`select p.id, p.name, p.sku, r.enabled, r.reorder_point::float punto, r.reorder_qty::float qty, r.method, r.default_sublocation sub, vv.name vendor, fl.name from_loc
    from app.products p cross join (select id from app.locations where name='BODEGA PRINCIPAL' limit 1) bp
    left join app.product_reorder r on r.product_id=p.id and r.location_id=bp.id left join app.vendors vv on vv.inflow_id=r.vendor_inflow_id left join app.locations fl on fl.id=r.from_location_id
    where p.is_active order by p.name`;
  const out = [
    "ProductName,Location,DefaultSublocation,EnableReordering,ReorderPoint,ReorderQuantity,ReorderMethod,Vendor,FromLocation"
  ];
  const st = {
    evaluados: 0,
    encendidos: 0,
    apagados: 0,
    subieron: 0,
    bajaron: 0,
    iguales: 0,
    sinMatch: 0
  };
  const difs = [];
  for (const x of rows){
    if (REORDER_SKUS_SERIALIZADOS.includes(String(x.sku || "").toUpperCase())) {
      st.serializadosExcluidos = (st.serializadosExcluidos || 0) + 1;
      continue;
    }
    const fila = [
      x.name,
      "BODEGA PRINCIPAL",
      x.sub || "",
      x.enabled == null ? "" : x.enabled ? "True" : "False",
      x.punto ?? "",
      x.qty ?? "",
      x.method || "",
      x.vendor || "",
      x.from_loc || ""
    ];
    const ov = override(x.name);
    if (ov) {
      st.evaluados++;
      st.forzados = (st.forzados || 0) + 1;
      if (ov.enable) {
        fila[3] = "True";
        fila[4] = ov.punto || 1;
        fila[5] = ov.qty || 1;
        if (!fila[6]) fila[6] = "Purchase Order";
        if (ov.vendor && !String(fila[7]).trim()) fila[7] = ov.vendor;
        st.encendidos++;
      } else {
        fila[3] = "False";
        fila[4] = 0;
        fila[5] = "";
        st.apagados++;
      }
      out.push(fila.map(q).join(","));
      continue;
    }
    const p = byId[x.id];
    if (!p) st.sinMatch++;
    else {
      st.evaluados++;
      const r = B.rot[x.id] || {
        q90: 0,
        q180: 0,
        q365: 0
      }, rate = Math.max(r.q90 / 3, r.q180 / 6, r.q365 / 12);
      const pv = Number(x.punto) || 0, ev = x.enabled === true;
      if (rate > 0 && clase(r) === "recurrente" && !contraPedido(x.name)) {
        const punto = Math.max(1, Math.ceil(rate * (lead + cobertura) / 30)), qty = Math.max(1, Math.ceil(rate * cicloD * factorPorCosto(p.costo) / 30));
        fila[3] = "True";
        fila[4] = punto;
        fila[5] = qty;
        if (!fila[6]) fila[6] = "Purchase Order";
        st.encendidos++;
        const d = punto - pv;
        if (d > 0) st.subieron++;
        else if (d < 0) st.bajaron++;
        else st.iguales++;
        difs.push({
          nombre: x.name,
          manual: pv,
          calculado: punto,
          dif: Math.abs(d),
          velMes: r1(rate)
        });
      } else {
        fila[3] = "False";
        fila[4] = 0;
        fila[5] = "";
        st.apagados++;
        if (ev && pv > 0) difs.push({
          nombre: x.name,
          manual: pv,
          calculado: 0,
          dif: pv,
          velMes: r1(rate)
        });
      }
    }
    out.push(fila.map(q).join(","));
  }
  difs.sort((a, b)=>b.dif - a.dif);
  return {
    ok: true,
    filename: "inFlow_ReorderSettings_Minecore_" + hoyEC() + ".csv",
    b64: b64(out.join("\r\n")),
    driveUrl: "",
    stats: st,
    topDifs: difs.slice(0, 15),
    lead,
    cobertura
  };
}
export async function reoMotor(b, sql) {
  const t = String(b.tipo || "data"), f = hoyEC();
  if (t === "settings") return await settings(b, sql);
  if (t === "precios") {
    const mk = Math.max(0, Math.min(1000, parseFloat(b.markup) || 50));
    const inv = (await base(sql)).inv.filter((p)=>p.costo > 0);
    const L = [
      "ProductName,SKU,DefaultUnitPrice,Markup"
    ].concat(inv.map((p)=>'"' + String(p.nombre).replace(/"/g, '""') + '","' + p.sku + '",' + r2(p.costo * (1 + mk / 100)) + "," + mk));
    return {
      ok: true,
      filename: "Precios_markup" + mk + "_" + f + ".csv",
      b64: b64(L.join("\r\n")),
      n: inv.length,
      markup: mk,
      margenPct: Math.round(mk / (100 + mk) * 1000) / 10
    };
  }
  const d = await reoData(b, sql);
  if (t === "data") return {
    ok: true,
    ...d
  };
  if (t === "csv") {
    const L = [
      "SKU,Nombre,Stock actual,Venta mensual,Punto de reorden,Cantidad sugerida,Costo del pedido"
    ].concat(d.reordenar.map((r)=>'"' + r.sku + '","' + r.nombre.replace(/"/g, '""') + '",' + r.stock + "," + r.velMes + "," + r.puntoReorden + "," + r.sugerido + "," + r.costoPedido));
    return {
      ok: true,
      filename: "Reorden_Minecore_" + f + ".csv",
      b64: b64(L.join("\r\n")),
      n: d.reordenar.length
    };
  }
  if (t === "pausar") {
    const L = [
      "ProductName,SKU,IsActive"
    ].concat(d.pausar.map((p)=>'"' + p.nombre.replace(/"/g, '""') + '","' + p.sku + '",False'));
    return {
      ok: true,
      filename: "Pausar_SKUs_" + f + ".csv",
      b64: b64(L.join("\r\n")),
      n: d.pausar.length
    };
  }
  if (t === "promo") {
    const L = [
      "ProductName,SKU,Stock,Última venta,Tipo promoción,Precio sugerido,Capital a recuperar"
    ].concat(d.promo.map((p)=>'"' + p.nombre.replace(/"/g, '""') + '","' + p.sku + '",' + p.stock + ',"' + p.ultimaVenta + '","' + (p.tipo === "costo" ? "AL COSTO" : "LOTE/DESCUENTO") + '",' + p.precioSugerido + "," + p.valorCosto));
    return {
      ok: true,
      filename: "Promociones_" + f + ".csv",
      b64: b64(L.join("\r\n")),
      n: d.promo.length
    };
  }
  throw new Error("tipo inválido");
}
