// Enganche: prepick(op, b, sql, actor, loc). Devuelve null si la op no es suya.
// prepick_list solo lee. prepick_reservar escribe la reserva, no el stock.
// prepick_convertir, al recibir, crea el pick de lo ya recibido y no repite la misma clave.
import { asignar, aplicarRecepcion, puedePrepick, planDividir, PERM } from "./prepick.ts";
// MD-69 REGLA PERMANENTE: cantidad esperada de una línea para Pre-preparar.
// Al pre-recibir, costeo-api guarda qty_pre = mínimo(qty_factura, qty_po_pend) si la línea está ok; si no, 0.
// Desde ese momento qty_pre manda, aunque sea menor o mayor que el packing o no exista packing.
// Antes de pre-recibir, qty_pre vale 0 por defecto: se usa qty_packing.
// Lo disponible siempre resta qty_recibida (lo que ya entró al inventario). Misma regla en app.prepick_ajeno.
export const cantidadPrepickSql = (l = "l", i = "i") =>
  `(case when ${i}.estado in ('pre_recibido','recibido','cerrado','reabierto') and ${l}.qty_pre is not null then ${l}.qty_pre else coalesce(nullif(${l}.qty_pre,0), ${l}.qty_packing, 0) end)`;
const CANT = cantidadPrepickSql();
const PENDIENTE = `greatest(${CANT}-coalesce(l.qty_recibida,0),0)`;
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : "";
async function actorOk(sql, actor) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${actor}) limit 1`;
  if (!u || u.activo === false || !puedePrepick(u.modulos, u.rol)) {
    throw new Error("Tu usuario no puede pre-preparar. El interruptor está en Usuarios, Preparar orden.");
  }
}
export async function prepick(op, b, sql, actor, loc) {
  if (op !== "prepick_costeos" && op !== "prepick_list" && op !== "prepick_reservar" && op !== "prepick_convertir" && op !== "prepick_dividir") return null;
  if (op !== "prepick_convertir") await actorOk(sql, actor);
  if (op === "prepick_costeos") {
    // b587 / MD-69: costeos con unidades pre-recibidas o en packing aún por recibir (para el selector de Pre-preparar).
    const rows = await sql`select i.id, i.codigo, i.estado, i.fecha::text fecha,
        count(distinct l.product_id)::int productos, sum(${sql.unsafe(PENDIENTE)})::float unidades
      from app.costeo_imports i join app.costeo_lines l on l.import_id=i.id
      where l.product_id is not null and ${sql.unsafe(PENDIENTE)} > 0
        and coalesce(i.estado,'') not ilike 'anul%' and coalesce(i.estado,'') not ilike 'cerrad%' and coalesce(i.estado,'') <> 'recibido' and not coalesce(i.prueba,false)
      group by i.id order by i.fecha desc nulls last, i.codigo desc`;
    return {
      tipo: "prepick_costeos",
      costeos: rows
    };
  }
  if (op === "prepick_list" || op === "prepick_reservar" || op === "prepick_dividir") {
    const codigo = String(b.codigo || "").trim();
    const id = U(b.import_id);
    if (!codigo && !id) throw new Error("Falta el costeo");
    const leer = op === "prepick_list" || op === "prepick_dividir";
    return await sql.begin(async (t)=>{
      if (leer) await t`set transaction read only`;
      const plan = await armar(t, codigo, id, loc, !leer);
      if (op === "prepick_dividir") {
        const g = plan.ovs.find((o)=>o.id === U(b.so_id) || o.num === String(b.num || ""));
        if (!g) throw new Error("Esa orden no está en este packing");
        const d = planDividir(g);
        if (!d.ok) throw new Error(d.motivo);
        return {
          tipo: "prepick_dividir",
          orden: g.num,
          partes: d.partes,
          permiso: PERM
        };
      }
      if (op === "prepick_reservar") {
        await t`delete from app.so_prepick where estado='reservada' and import_id=${plan.import_id}::uuid`;
        for (const o of plan.ovs){
          for (const l of o.lineas){
            if (!(l.de_stock + l.de_pack > 0)) continue;
            await t`insert into app.so_prepick (sales_order_id, line_id, product_id, import_id, qty_stock, qty_pack, estado, created_by)
              values (${o.id}::uuid, ${l.line_id}::uuid, ${l.product_id}::uuid, ${plan.import_id}::uuid, ${l.de_stock}, ${l.de_pack}, 'reservada', ${actor})
              on conflict (line_id) where estado = 'reservada' do update set qty_stock = excluded.qty_stock, qty_pack = excluded.qty_pack`;
          }
        }
      }
      return {
        tipo: "prepick",
        codigo: plan.codigo,
        import_id: plan.import_id,
        ovs: plan.ovs,
        reservado: op === "prepick_reservar"
      };
    });
  }
  const key = String(b.receipt_key || "");
  const pid = U(b.product_id);
  const qty = Number(b.qty);
  const sub = String(b.sublocation || "").trim().toUpperCase();
  if (b.revertir) {
    // El pick real falló: devuelve a la reserva lo que esa toma había tomado.
    const t0 = b.toma || {};
    if (!U(t0.id) || !(Number(t0.qty) > 0)) throw new Error("Toma inválida");
    // b584: la reserva solo se descuenta cuando el pick real entra (trigger app.tg_prepick_move); si el pick falló no hay nada que devolver.
    return {
      tipo: "prepick_convertir",
      revertido: true,
      nada: true
    };
  }
  if (!key || !pid || !(qty > 0)) throw new Error("Recepción incompleta");
  return await sql.begin(async (t)=>{
    const [visto] = await t`insert into app.so_prepick_recibo (receipt_key, product_id, qty) values (${key}, ${pid}::uuid, ${qty}) on conflict (receipt_key) do nothing returning receipt_key`;
    if (!visto) return {
      tipo: "prepick_convertir",
      ya: true,
      tomas: []
    };
    const rows = await t`select id, line_id, sales_order_id, product_id, qty_pack::float qty_pack, qty_stock::float qty_stock from app.so_prepick
      where product_id=${pid}::uuid and estado='reservada' and qty_pack>0 ${U(b.import_id) ? t`and import_id=${U(b.import_id)}::uuid` : t``} order by created_at, id for update`;
    const ap = aplicarRecepcion(rows.map((r)=>({
        id: r.id,
        line_id: r.line_id,
        product_id: r.product_id,
        qty_pack: r.qty_pack,
        keys: []
      })), {
      key,
      product_id: pid,
      qty,
      sublocation: sub
    });
    const tomas = [];
    for (const toma of ap.tomas){
      const r = rows.find((x)=>x.id === toma.id);
      // Nunca piquear más de lo que la línea aún tiene pendiente (si alguien la preparó a mano mientras tanto).
      const [pd] = await t`select greatest(l.quantity - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=l.sales_order_id and k.line_num=l.line_num and k.product_id=l.product_id),0),0)::float q
        from app.sales_order_lines l join app.sales_orders o on o.id=l.sales_order_id where l.id=${toma.line_id}::uuid and o.estado='abierta' and not coalesce(o.is_cancelled,false)`;
      let libre = Number(pd?.q || 0);
      const qp = Math.min(toma.qty, libre);
      libre -= qp;
      if (qp > 0) tomas.push({
        id: toma.id,
        so_id: r.sales_order_id,
        line_id: toma.line_id,
        qty: qp,
        sublocation: sub,
        de: "pack"
      });
      // La parte que venía del stock se piquea junto con la primera llegada de esa línea.
      const qs = Math.min(r.qty_stock || 0, libre);
      if (qs > 0) tomas.push({
        id: toma.id,
        so_id: r.sales_order_id,
        line_id: toma.line_id,
        qty: qs,
        sublocation: null,
        de: "stock"
      });
    // b584: no se descuenta aquí; el pick real consume la reserva de esta misma orden (trigger), una sola vez.
    }
    await t`update app.so_prepick_recibo set tomas=${t.json(tomas)} where receipt_key=${key}`;
    return {
      tipo: "prepick_convertir",
      ya: false,
      tomas
    };
  });
}
async function armar(sql, codigo, id, loc, bloquear) {
  // b587: código tolerante: con o sin «MCOR-», mayúsculas/minúsculas, espacios; o el uuid.
  const c0 = String(codigo || "").trim().toUpperCase().replace(/\s+/g, "");
  const cs = c0.replace(/^MCOR-?/, "");
  let [imp] = id ? await sql`select id, codigo from app.costeo_imports where id=${id}::uuid` : [];
  if (!imp && /^[0-9a-f-]{36}$/i.test(c0)) [imp] = await sql`select id, codigo from app.costeo_imports where id=${c0.toLowerCase()}::uuid`;
  if (!imp && cs) {
    const m = await sql`select id, codigo from app.costeo_imports where not coalesce(prueba,false) and coalesce(estado,'') not ilike 'anul%'
      and (upper(codigo) in (${cs}, ${"MCOR-" + cs}) or upper(regexp_replace(codigo,'^MCOR-?','','i')) = ${cs}) order by codigo limit 2`;
    if (m.length > 1) throw new Error("Hay más de un costeo con ese código: " + m.map((x)=>x.codigo).join(", "));
    imp = m[0];
  }
  if (!imp) throw new Error("No encontré el costeo «" + String(codigo || "").trim() + "». Usa el código, por ejemplo MCOR-02.3.5.13 o 02.3.5.13.");
  if (bloquear) await sql`lock table app.so_prepick in row exclusive mode`;
  const packRows = await sql`select l.product_id, sum(${sql.unsafe(PENDIENTE)})::float q
    from app.costeo_lines l join app.costeo_imports i on i.id=l.import_id
    where l.import_id=${imp.id} and l.product_id is not null group by 1`;
  const pack = {};
  for (const r of packRows)if (r.q > 0) pack[r.product_id] = r.q;
  const ids = Object.keys(pack);
  // b585: mismo bloqueo que el trigger prepick_move (producto+bodega), en orden fijo, ANTES de leer stock y reservas.
  if (bloquear) for (const pid of [
    ...ids
  ].sort())await sql`select pg_advisory_xact_lock(hashtext(${"prepick:" + pid + ":" + loc}))`;
  const reservado = await sql`select product_id, sum(qty_stock)::float stock, sum(qty_pack)::float pack from app.so_prepick where estado='reservada' and coalesce(import_id::text,'')<>${String(imp.id)} and product_id = any(${ids}::uuid[]) group by 1`;
  for (const r of reservado){
    if (pack[r.product_id]) pack[r.product_id] = Math.max(0, pack[r.product_id] - Number(r.pack || 0));
  }
  const st = ids.length ? await sql`select product_id, sum(quantity)::float q from app.stock_levels where location_id=${loc}::uuid and serial='' and product_id = any(${ids}::uuid[]) group by 1` : [];
  const stock = {};
  for (const r of st)stock[r.product_id] = Math.max(0, Number(r.q) || 0);
  for (const r of reservado)if (stock[r.product_id] != null) stock[r.product_id] = Math.max(0, stock[r.product_id] - Number(r.stock || 0));
  const ovl = ids.length ? await sql`select o.id oid, o.order_number num, o.order_date::text fecha, c.name cliente, l.id line_id, l.product_id, p.sku, coalesce(p.name,l.description) nombre,
      greatest(l.quantity - coalesce((select sum(k.quantity) from app.so_pick_lines k where k.sales_order_id=o.id and k.product_id=l.product_id),0),0)::float pendiente
    from app.sales_orders o
    join app.sales_order_lines l on l.sales_order_id=o.id
    left join app.products p on p.id=l.product_id
    left join app.customers c on c.id=o.customer_id
    where not o.is_quote and o.estado='abierta' and not coalesce(o.is_cancelled,false) and not coalesce(l.is_discarded,false)
      and l.product_id = any(${ids}::uuid[]) and coalesce(p.item_type,'')<>'service'
    order by app.mc_fdoc(o.order_date) nulls last, app.mc_ndoc(o.order_number), o.order_number, l.line_num` : [];
  const map = new Map();
  const ord = [];
  for (const r of ovl){
    if (!(Number(r.pendiente) > 0)) continue;
    if (!map.has(r.oid)) {
      map.set(r.oid, {
        id: r.oid,
        num: r.num,
        fecha: r.fecha,
        cliente: r.cliente || "",
        lineas: []
      });
      ord.push(r.oid);
    }
    map.get(r.oid).lineas.push({
      line_id: r.line_id,
      product_id: r.product_id,
      sku: r.sku || "",
      nombre: r.nombre || "",
      pendiente: Number(r.pendiente)
    });
  }
  return {
    import_id: imp.id,
    codigo: imp.codigo,
    ovs: asignar(ord.map((k)=>map.get(k)), stock, pack)
  };
}
