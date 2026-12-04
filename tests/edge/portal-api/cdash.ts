import { mcRound } from './round.ts';
// r508 (EFCH 22-oct): módulos SOLO CLIENTES — «Dashboard clientes» (cdash) y «Proyectos» (proyectos).
// Solo lectura, siempre limitado al customer_id de su organización. El tablero NO devuelve dinero (ni precios, ni totales, ni saldos, ni costos).
import { nivel, quitar, RX_COSTO, RX_PRECIO, RX_SALDO } from "./perm.ts";
const D10 = /^\d{4}-\d{2}-\d{2}$/;
const DIN = /(usd|presupuesto|subtotal|monto|precio|price|cost|costo|margen|total_usd|saldo|valor)/i;
function sinDinero(x, d = 0) {
  if (d > 14 || x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) {
    x.forEach((y)=>sinDinero(y, d + 1));
    return x;
  }
  for (const k of Object.keys(x)){
    if (DIN.test(k)) delete x[k];
    else sinDinero(x[k], d + 1);
  }
  return x;
}
const r1 = (n)=>mcRound((+n || 0) * 100) / 100;
function addDays(s, n) {
  const d = new Date(s + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export async function clienteModulo(op, b, u, sql, org) {
  if (op === "cli_tablero") {
    if (nivel(u, "cdash") < 1) return {
      ok: false,
      error: "Sin permiso para Dashboard clientes",
      status: 403
    };
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
    let desde = D10.test(String(b.desde || "")) ? String(b.desde) : hoy.slice(0, 4) + "-01-01";
    let hasta = D10.test(String(b.hasta || "")) ? String(b.hasta) : hoy;
    if (desde > hasta) [desde, hasta] = [
      hasta,
      desde
    ];
    const dias = Math.round((Date.parse(hasta) - Date.parse(desde)) / 864e5) + 1;
    if (dias > 3700) return {
      ok: false,
      error: "Rango demasiado largo (máx. 10 años)"
    };
    const pHasta = addDays(desde, -1), pDesde = addDays(desde, -dias);
    const ids = org.ids;
    const O = await sql`select id::text id, order_number numero, order_date::date::text fecha, coalesce(estado, inventory_status) estado, inventory_status, coalesce(is_completed,false) completa
      from app.sales_orders where customer_id::text = any(${ids}::text[]) and not coalesce(is_quote,false) and not coalesce(is_cancelled,false) and order_number not ilike '%PRUEBA%'
      and order_date::date between ${pDesde}::date and ${hasta}::date order by order_date desc, order_number desc`;
    const oid = O.map((o)=>o.id);
    const L = oid.length ? await sql`select l.sales_order_id::text oid, pr.id::text pid, coalesce(pr.sku,l.sku) sku, coalesce(pr.name,l.description) nombre, coalesce(c.name,'Sin categoría') categoria, l.quantity::float q
      from app.sales_order_lines l left join app.products pr on pr.id=l.product_id left join app.categories c on c.id=pr.category_id
      where l.sales_order_id = any(${oid}::uuid[]) and not coalesce(l.is_discarded,false) and not (coalesce(pr.item_type,'')='service' or coalesce(c.name,'') ilike '%servicio%')` : [];
    const byO = {};
    for (const o of O)byO[o.id] = {
      ...o,
      lineas: [],
      uq: 0
    };
    for (const l of L){
      const o = byO[l.oid];
      if (!o) continue;
      o.lineas.push({
        pid: l.pid,
        sku: l.sku,
        nombre: l.nombre,
        q: r1(l.q)
      });
      o.uq = r1(o.uq + (+l.q || 0));
    }
    const act = Object.values(byO).filter((o)=>o.fecha >= desde), ant = Object.values(byO).filter((o)=>o.fecha < desde);
    const kp = (A)=>({
        ordenes: A.length,
        uq: r1(A.reduce((t, o)=>t + o.uq, 0)),
        productos: new Set(A.flatMap((o)=>o.lineas.map((l)=>l.sku || l.nombre))).size
      });
    // serie: por día si ≤ 62 días, si no por mes
    const gran = dias <= 62 ? "dia" : "mes", ser = {};
    for (const o of act){
      const k = gran === "dia" ? o.fecha : o.fecha.slice(0, 7);
      ser[k] = r1((ser[k] || 0) + o.uq);
    }
    const serie = Object.keys(ser).sort().map((k)=>({
        k,
        v: ser[k]
      }));
    const prod = {}, cat = {};
    for (const o of act)for (const l of o.lineas){
      const k = l.sku || l.nombre, P = prod[k] = prod[k] || {
        pid: l.pid,
        sku: l.sku,
        nombre: l.nombre,
        q: 0,
        ords: []
      };
      P.q = r1(P.q + l.q);
      if (!P.ords.includes(o.id)) P.ords.push(o.id);
      const cc = (L.find((x)=>x.oid === o.id && (x.sku || x.nombre) === k) || {}).categoria || "Sin categoría";
      const C = cat[cc] = cat[cc] || {
        categoria: cc,
        q: 0,
        skus: []
      };
      C.q = r1(C.q + l.q);
      if (!C.skus.includes(k)) C.skus.push(k);
    }
    const productos = Object.values(prod).sort((a, c)=>c.q - a.q);
    const categorias = Object.values(cat).sort((a, c)=>c.q - a.q);
    // entregas en el período (actas de recepción firmadas)
    const E = await sql`select e.sales_order_id::text oid, s.order_number numero, s.order_date::date::text fecha_ov, (e.entregado_at at time zone 'America/Guayaquil')::date::text fecha, e.receptor
      from app.so_entregas e join app.sales_orders s on s.id=e.sales_order_id
      where s.customer_id::text = any(${ids}::text[]) and e.entregado_at is not null and e.estado='entregado'
      and (e.entregado_at at time zone 'America/Guayaquil')::date between ${desde}::date and ${hasta}::date order by e.entregado_at desc limit 500`;
    const tiempos = E.map((e)=>Math.max(0, Math.round((Date.parse(e.fecha) - Date.parse(e.fecha_ov)) / 864e5)));
    const entregas = E.map((e, i)=>({
        oid: e.oid,
        numero: e.numero,
        fecha: e.fecha,
        fecha_ov: e.fecha_ov,
        dias: tiempos[i],
        receptor: e.receptor
      }));
    // pendientes (todas las OV abiertas de la organización, sin importar el rango): unidades por entregar
    const P = await sql`select s.id::text oid, s.order_number numero, s.order_date::date::text fecha, coalesce(s.estado, s.inventory_status) estado, pr.id::text pid, coalesce(pr.sku,max(l.sku)) sku, coalesce(pr.name,max(l.description)) nombre,
        greatest(sum(l.quantity) - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=s.id and k.product_id=l.product_id),0),0)::float q
      from app.sales_orders s join app.sales_order_lines l on l.sales_order_id=s.id left join app.products pr on pr.id=l.product_id left join app.categories c on c.id=pr.category_id
      where s.customer_id::text = any(${ids}::text[]) and not coalesce(s.is_quote,false) and not coalesce(s.is_cancelled,false) and not coalesce(s.is_completed,false)
        and coalesce(s.inventory_status,'') <> 'fulfilled' and s.order_number not ilike '%PRUEBA%' and not coalesce(l.is_discarded,false)
        and not (coalesce(pr.item_type,'')='service' or coalesce(c.name,'') ilike '%servicio%')
      group by s.id, s.order_number, s.order_date, s.estado, s.inventory_status, pr.id, pr.sku, pr.name, l.product_id order by s.order_date desc`;
    const pend = {};
    for (const x of P){
      if (!(x.q > 0)) continue;
      const o = pend[x.oid] = pend[x.oid] || {
        oid: x.oid,
        numero: x.numero,
        fecha: x.fecha,
        estado: x.estado,
        uq: 0,
        lineas: []
      };
      o.uq = r1(o.uq + x.q);
      o.lineas.push({
        pid: x.pid,
        sku: x.sku,
        nombre: x.nombre,
        q: r1(x.q)
      });
    }
    const fechas = act.map((o)=>o.fecha).sort();
    let frec = null;
    if (fechas.length > 1) frec = r1((Date.parse(fechas[fechas.length - 1]) - Date.parse(fechas[0])) / 864e5 / (fechas.length - 1));
    const out = {
      ok: true,
      _solo_lectura: true,
      organizacion: org.emp,
      desde,
      hasta,
      prev_desde: pDesde,
      prev_hasta: pHasta,
      gran,
      kpi: {
        actual: kp(act),
        anterior: kp(ant),
        entregas: entregas.length,
        dias_entrega_prom: tiempos.length ? r1(tiempos.reduce((t, x)=>t + x, 0) / tiempos.length) : null,
        frecuencia_dias: frec,
        pendientes_ordenes: Object.keys(pend).length,
        pendientes_uq: r1(Object.values(pend).reduce((t, o)=>t + o.uq, 0))
      },
      serie,
      productos,
      categorias,
      entregas,
      pendientes: Object.values(pend),
      ordenes: act.slice(0, 800).map((o)=>({
          id: o.id,
          numero: o.numero,
          fecha: o.fecha,
          estado: o.estado,
          uq: o.uq,
          lineas: o.lineas
        }))
    };
    quitar(out, RX_PRECIO);
    quitar(out, RX_COSTO);
    quitar(out, RX_SALDO);
    return out;
  }
  if (op === "cli_proyectos") {
    if (nivel(u, "proyectos") < 1) return {
      ok: false,
      error: "Sin permiso para Proyectos",
      status: 403
    };
    const R = await sql`select id::text id, nombre, data, resultado, updated_at::text actualizado, created_at::text creado, creado_por, coalesce(origen,'minecore') origen from app.planes_consumo
      where customer_id::text = any(${org.ids}::text[]) and not coalesce(ejemplo,false) order by updated_at desc limit 200`;
    const proyectos = R.map((p)=>{
      const d = p.data || {}, r = p.resultado || {}, c = d.cli && typeof d.cli === "object" ? d.cli : {};
      const mq = r.maquinas && r.maquinas.length ? r.maquinas : p.origen === "cliente" ? (d.maquinas || []).map((m)=>({
          nombre: m && m.nombre
        })) : [];
      const pr = r.principales && r.principales.length ? r.principales : c.principales || [];
      return sinDinero({
        id: p.id,
        nombre: p.nombre,
        actualizado: p.actualizado,
        creado: p.creado,
        origen: p.origen,
        creado_por: p.origen === "cliente" ? p.creado_por : null,
        mina: c.mina || null,
        notas: c.notas || null,
        inicio: d.inicio || r.inicio || null,
        metros: r.metros_contrato || r.total_metros || +d.metros || null,
        duracion_dias: r.duracion_dias || null,
        duracion_meses: r.duracion_meses || null,
        prof_tipica_m: r.prof_tipica_m || null,
        pozo_mas_profundo_m: r.pozo_mas_profundo_m || null,
        angulo: r.angulo || null,
        disponibles_hoy_pct: r.disponibles_hoy_pct ?? null,
        maquinas: mq,
        principales: pr.map((x)=>({
            producto: x.producto,
            cantidad: x.cantidad,
            disponibilidad: x.disponibilidad
          })),
        por_importar: r.por_importar_boyles || []
      });
    });
    quitar(proyectos, RX_PRECIO);
    quitar(proyectos, RX_COSTO);
    quitar(proyectos, RX_SALDO);
    return {
      ok: true,
      _solo_lectura: true,
      organizacion: org.emp,
      proyectos,
      puede_crear: true
    };
  }
  if (op === "cli_proy_crear") {
    if (nivel(u, "proyectos") < 1) return {
      ok: false,
      error: "Sin permiso para Proyectos",
      status: 403
    };
    const T = (v, n)=>String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
    const N = (v, max)=>{
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const x = Number(String(v).replace(",", "."));
      return Number.isFinite(x) && x >= 0 && x <= max ? mcRound(x * 100) / 100 : null;
    };
    const nombre = T(b.nombre, 120);
    if (nombre.length < 2) return {
      ok: false,
      error: "Escribe el nombre del proyecto."
    };
    const mina = T(b.mina, 120), notas = String(b.notas ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, 2000);
    const metros = N(b.metros, 10000000), prof = N(b.prof, 5000);
    const inicio = D10.test(String(b.inicio || "")) ? String(b.inicio) : null;
    const maqs = (Array.isArray(b.maquinas) ? b.maquinas : []).map((m)=>T(typeof m === "object" && m ? m.nombre : m, 80)).filter(Boolean).slice(0, 20);
    const prin = (Array.isArray(b.principales) ? b.principales : []).map((x)=>({
        producto: T(x && x.producto, 160),
        cantidad: N(x && x.cantidad, 10000000)
      })).filter((x)=>x.producto).slice(0, 40);
    const [{ n: hoy }] = await sql`select count(*)::int n from app.planes_consumo where origen='cliente' and customer_id::text = any(${org.ids}::text[]) and created_at > now() - interval '1 day'`;
    if (hoy >= 20) return {
      ok: false,
      error: "Límite diario de proyectos nuevos alcanzado. Intenta mañana o escribe a Minecore."
    };
    const [cu] = await sql`select c.id::text id, c.name from app.customers c where c.id::text = any(${org.ids}::text[])
      order by (select count(*) from app.sales_orders s where s.customer_id = c.id) desc, c.id limit 1`;
    if (!cu) return {
      ok: false,
      error: "Tu organización no está en la base de clientes."
    };
    const deep = prof || 400;
    const data = {
      inicio,
      largo: 3,
      metros: metros ?? "",
      prof: prof || 350,
      profmax: "",
      casm: 60,
      ang: -60,
      param: {},
      maquinas: (maqs.length ? maqs : [
        "Máquina 1"
      ]).map((nm)=>({
          nombre: nm,
          metros: "",
          pozos: "",
          tramos: [
            {
              desde: 0,
              hasta: deep,
              linea: "",
              mohs: 6,
              ab: "media",
              fr: "compacto"
            }
          ],
          inv: {}
        })),
      cli: {
        origen: "cliente",
        mina,
        notas,
        principales: prin,
        creado_por: u.u,
        organizacion: org.emp,
        ...u.imp ? {
          creado_como: u.imp
        } : {}
      }
    };
    const [row] = await sql`insert into app.planes_consumo(customer_id, nombre, ejemplo, data, resultado, creado_por, actualizado_por, origen, creado_org)
      values (${cu.id}::uuid, ${nombre}, false, ${sql.json(data)}, null, ${u.u}, ${u.u}, 'cliente', ${org.emp}) returning id::text id, created_at::text creado`;
    try {
      await sql`insert into app.avisos(tipo, ref, texto, destino, para) values ('proy_cliente', ${row.id}, ${"📁 Nuevo proyecto «" + nombre + "» creado por " + u.u + " (" + (cu.name || org.emp) + ")"}, ${"vproy:" + row.id}, 'admin')`;
    } catch (e) {
      console.error("r513 aviso", String(e?.message || e));
    }
    return {
      ok: true,
      id: row.id,
      creado: row.creado
    };
  }
  return null;
}
