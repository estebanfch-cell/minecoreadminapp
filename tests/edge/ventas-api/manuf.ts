import { mcRound } from './round.ts';
import { exigirVersion } from "./version.ts"; // b774
import { moduloOn } from "./emisor.ts";
// manuf.ts — Manufactura nativa Minecore (b240). Supabase es la base; inFlow se espeja por app.mo_outbox en modo SIMULADO
// (se guarda la petición exacta que se mandaría a inFlow; nunca se llama a inFlow desde aquí).
// Costo del armado igual que inFlow: Σ(componentes consumidos × costo promedio al consumir) + costos extra, ÷ unidades.
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const n4 = (x)=>mcRound((Number(x) || 0) * 10000) / 10000;
export async function operaciones(q, moId) {
  const r = await q`select o.id, o.name, o.op_type_id, o.cost_per_hour::float cph, o.est_hours::float est_hours, o.estado, o.orden,
      coalesce((select sum(extract(epoch from (coalesce(s.end_at,now())-s.start_at)))/3600 from app.mo_timesheets s where s.operation_id=o.id),0)::float horas,
      (select min(s.start_at) from app.mo_timesheets s where s.operation_id=o.id) inicio, (select s.start_at from app.mo_timesheets s where s.operation_id=o.id and s.end_at is null limit 1) corriendo_desde,
      coalesce((select json_agg(json_build_object('id',s.id,'worker',s.worker,'start',s.start_at,'end',s.end_at,'nota',s.nota) order by s.start_at) from app.mo_timesheets s where s.operation_id=o.id),'[]') tiempos
    from app.mo_operations o where o.mo_id=${moId}::uuid order by o.orden, o.id`;
  return r.map((o)=>({
      ...o,
      horas: mcRound(o.horas * 100) / 100,
      costo_real: n4(o.horas * o.cph),
      costo_est: n4(o.est_hours * o.cph)
    }));
}
export async function manuf(op, b, sql, actor, signPaths) {
  if (!/^(mo_|bom_)/.test(op)) return null;
  const enqueue = async (t, kind, moId, payload, request)=>(await t`insert into app.mo_outbox(actor,op,mo_id,payload,inflow_request,status,mode) values (${actor},${kind},${moId},${t.json(payload)},${t.json(request)},${moduloOn(kind) ? "pendiente" : "simulado"},${moduloOn(kind) ? "real" : "simulado"}) returning id`)[0].id;
  const extraTot = (ec)=>(ec || []).reduce((s, x)=>s + (Number(x?.cost ?? x?.amount) || 0), 0);
  const moRequest = async (t, id)=>{
    const [m] = await t`select * from app.manufacturing_orders where id=${id}::uuid`;
    const ls = await t`select * from app.mo_lines where mo_id=${id}::uuid order by line_num`;
    return {
      manufacturingOrderId: m.inflow_id || m.id,
      manufacturingOrderNumber: m.mo_number,
      locationId: m.location_id,
      orderDate: m.order_date,
      dueDate: m.due_date,
      remarks: m.remarks || "",
      isCancelled: m.is_cancelled,
      isCompleted: m.estado === "completada",
      extraCosts: m.extra_costs,
      lines: [
        {
          productId: m.finished_product_id,
          quantity: {
            standardQuantity: String(m.quantity)
          },
          subLines: ls.map((l)=>({
              productId: l.product_id,
              description: l.description || "",
              quantity: {
                standardQuantity: String(l.quantity)
              }
            }))
        }
      ]
    };
  };
  const prodInfo = async (ids, loc)=>{
    if (!ids.length) return {};
    const rows = await sql`select p.id, p.sku, p.name, p.unit_cost::float costo, p.is_manufacturable, v.img_storage, v."armablePor" ap, v.ped_q::float ped_q, v.ped_pos,
        coalesce((select sum(quantity) from app.stock_levels s where s.product_id=p.id and (${loc}::uuid is null or s.location_id=${loc}::uuid)),0)::float stock,
        coalesce((select json_agg(json_build_object('sub',s.sublocation,'q',s.quantity) order by s.quantity desc) from app.stock_levels s where s.product_id=p.id and s.quantity>0 and (${loc}::uuid is null or s.location_id=${loc}::uuid)),'[]') subs
      from app.products p left join app.v_inventario_portal v on v.sku=p.sku where p.id = any(${ids}::uuid[])`;
    const sg = await signPaths(rows.map((r)=>r.img_storage));
    const o = {};
    for (const r of rows)o[r.id] = {
      ...r,
      img: sg[r.img_storage] || "",
      img_storage: undefined,
      enPedido: r.ped_q > 0 ? {
        q: r.ped_q,
        pos: r.ped_pos || []
      } : null,
      ped_q: undefined,
      ped_pos: undefined
    };
    return o;
  };
  const getMo = async (id)=>{
    const [m] = await sql`select * from app.manufacturing_orders where id=${id}::uuid`;
    if (!m) throw new Error("La orden de manufactura no existe");
    return m;
  };
  if (op === "mo_list") {
    const q = "%" + String(b.q || "").trim() + "%";
    const est = String(b.estado || "");
    const rows = await sql`select m.id, m.mo_number, m.estado, m.quantity::float quantity, m.order_date, m.due_date, m.completed_date, m.unit_cost::float unit_cost, m.source, m.sync_status,
        p.sku, p.name, l.name bodega, v.img_storage, (select count(*)::int from app.mo_lines x where x.mo_id=m.id) n_comp
      from app.manufacturing_orders m left join app.products p on p.id=m.finished_product_id left join app.locations l on l.id=m.location_id left join app.v_inventario_portal v on v.sku=p.sku
      where (${est}='' and m.estado<>'cancelada' or m.estado=${est} or ${est}='todas') and app.mc_tokens_in(concat_ws(' ', m.mo_number, p.sku, p.name, p.busca), ${String(b.q || "").trim()}) /* r521 palabra completa AND */ /* b441 código */
      order by app.mc_fdoc(m.order_date) desc, app.mc_ndoc(m.mo_number) desc, m.mo_number desc limit 200`;
    const sg = await signPaths(rows.map((r)=>r.img_storage));
    return {
      ordenes: rows.map((r)=>({
          ...r,
          img: sg[r.img_storage] || "",
          img_storage: undefined
        }))
    };
  }
  if (op === "mo_get") {
    const m = await getMo(String(b.id));
    const lines = await sql`select * from app.mo_lines where mo_id=${m.id} order by line_num`;
    const picks = await sql`select pk.*, pk.quantity::float q, pk.unit_cost::float uc, l.name bodega from app.mo_picks pk left join app.locations l on l.id=pk.location_id where mo_id=${m.id} order by pick_date`;
    const puts = await sql`select pu.*, pu.quantity::float q, pu.unit_cost::float uc, l.name bodega from app.mo_puts pu left join app.locations l on l.id=pu.location_id where mo_id=${m.id}`;
    const ids = [
      ...new Set([
        m.finished_product_id,
        ...lines.map((l)=>l.product_id),
        ...picks.map((p)=>p.product_id)
      ].filter(Boolean))
    ];
    const info = await prodInfo(ids, m.location_id);
    const [loc] = m.location_id ? await sql`select name from app.locations where id=${m.location_id}` : [
      null
    ];
    const ob = await sql`select id, at, op, status, mode from app.mo_outbox where mo_id=${m.id} order by id desc limit 10`;
    let estComp = 0;
    for (const l of lines)estComp += Number(l.quantity) * (info[l.product_id]?.costo || 0);
    const opers = await operaciones(sql, m.id);
    const lab = opers.reduce((s, o)=>s + o.costo_real, 0), labEst = opers.reduce((s, o)=>s + o.costo_est, 0);
    const labUse = m.estado === "completada" ? Number(m.cost_labor || 0) : lab > 0 ? lab : labEst;
    return {
      orden: {
        ...m,
        bodega: loc?.name || ""
      },
      producto: info[m.finished_product_id] || null,
      lineas: lines.map((l)=>({
          ...l,
          quantity: Number(l.quantity),
          prod: info[l.product_id] || null,
          falta: Math.max(0, Number(l.quantity) - (info[l.product_id]?.stock || 0))
        })),
      picks: picks.map((p)=>({
          ...p,
          prod: info[p.product_id] ? {
            sku: info[p.product_id].sku,
            name: info[p.product_id].name,
            img: info[p.product_id].img
          } : null
        })),
      puts,
      operaciones: opers,
      costoEstimado: {
        componentes: n4(estComp),
        extra: n4(extraTot(m.extra_costs)),
        mano_obra: n4(labUse),
        mano_obra_est: n4(labEst),
        mano_obra_real: n4(lab),
        unitario: Number(m.quantity) > 0 ? n4((estComp + extraTot(m.extra_costs) + labUse) / Number(m.quantity)) : null
      },
      outbox: ob
    };
  }
  if (op === "bom_get") {
    const pid = U(b.product_id);
    if (!pid) throw new Error("Producto requerido");
    const loc = U(b.location_id) || (await sql`select id from app.locations where name ilike 'BODEGA PRINCIPAL' limit 1`)[0]?.id || null;
    const ls = await sql`select child_product_id, quantity::float quantity from app.bom_lines where product_id=${pid}::uuid order by id`;
    const info = await prodInfo([
      pid,
      ...ls.map((l)=>l.child_product_id)
    ], loc);
    let c = 0, arm = Infinity;
    for (const l of ls){
      const i = info[l.child_product_id];
      c += l.quantity * (i?.costo || 0);
      arm = Math.min(arm, l.quantity > 0 ? Math.floor((i?.stock || 0) / l.quantity) : Infinity);
    }
    return {
      producto: info[pid],
      lineas: ls.map((l)=>({
          ...l,
          prod: info[l.child_product_id] || null
        })),
      costoEstimado: n4(c),
      armables: ls.length ? Number.isFinite(arm) ? arm : 0 : 0,
      location_id: loc
    };
  }
  if (op === "bom_productos") {
    const q = "%" + String(b.q || "").trim() + "%";
    const rows = await sql`select p.id, p.sku, p.name, count(bl.*)::int n_comp, v.img_storage, v."armablePor" ap, p.unit_cost::float costo from app.products p join app.bom_lines bl on bl.product_id=p.id left join app.v_inventario_portal v on v.sku=p.sku
      left join app.mc_prod_buscar(${String(b.q || "")}, true) sq on sq.id=p.id where (${String(b.q || "").trim() === ""} or sq.id is not null) group by p.id, v.img_storage, v."armablePor", sq.score order by coalesce(sq.score,0) desc, p.sku limit 100`; /* b459 ranking */ 
    const sg = await signPaths(rows.map((r)=>r.img_storage));
    return {
      productos: rows.map((r)=>({
          ...r,
          img: sg[r.img_storage] || "",
          img_storage: undefined
        }))
    };
  }
  if (op === "bom_save") {
    const pid = U(b.product_id);
    if (!pid) throw new Error("Producto requerido");
    const L = (b.lineas || []).filter((l)=>U(l.child_product_id) && Number(l.quantity) > 0);
    if (L.some((l)=>l.child_product_id === pid)) throw new Error("Un producto no puede ser componente de sí mismo");
    const seen = new Set();
    for (const l of L){
      if (seen.has(l.child_product_id)) throw new Error("Componente repetido en la lista de materiales");
      seen.add(l.child_product_id);
    }
    const ob = await sql.begin(async (t)=>{
      await t`delete from app.bom_lines where product_id=${pid}::uuid and child_product_id <> all(${L.map((l)=>l.child_product_id)}::uuid[])`;
      for (const l of L)await t`insert into app.bom_lines(product_id, child_product_id, quantity, updated_by, updated_at) values (${pid}::uuid, ${l.child_product_id}::uuid, ${Number(l.quantity)}, ${actor}, now())
        on conflict (product_id, child_product_id) do update set quantity=excluded.quantity, updated_by=excluded.updated_by, updated_at=now()`;
      await t`update app.products set is_manufacturable=${L.length > 0} where id=${pid}::uuid`;
      return await enqueue(t, "upsertBom", null, {
        product_id: pid,
        lineas: L
      }, {
        productId: pid,
        isManufacturable: L.length > 0,
        itemBoms: L.map((l)=>({
            childProductId: l.child_product_id,
            quantity: {
              standardQuantity: String(l.quantity)
            }
          }))
      });
    });
    return {
      guardado: true,
      outbox: ob,
      simulado: true
    };
  }
  // b304 #16: operaciones y mano de obra (tipos con costo/hora, operaciones por OM, timesheets). Viaja como mo_save {oper|optipos|optipos_get}.
  const audit = (t, accion, ref, det)=>t`insert into app.audit_log(actor,accion,tabla,ref_id,detalle) values (${actor},${accion},'manufacturing_orders',${String(ref || "")},${t.json(det)})`;
  if (op === "mo_save" && b.optipos_get) return {
    tipos: await sql`select id, name, cost_per_hour::float cost_per_hour, is_active from app.mo_op_types order by is_active desc, name`
  };
  if (op === "mo_save" && Array.isArray(b.optipos)) {
    await sql.begin(async (t)=>{
      for (const x of b.optipos){
        const nm = String(x.name || "").trim().slice(0, 80);
        if (!nm) continue;
        const c = Math.max(0, Number(x.cost_per_hour) || 0);
        if (Number(x.id)) await t`update app.mo_op_types set name=${nm}, cost_per_hour=${c}, is_active=${x.is_active !== false}, updated_by=${actor}, updated_at=now() where id=${Number(x.id)}`;
        else await t`insert into app.mo_op_types(name,cost_per_hour,updated_by) values (${nm},${c},${actor}) on conflict (name) do update set cost_per_hour=excluded.cost_per_hour, is_active=true, updated_by=excluded.updated_by, updated_at=now()`;
      }
      await audit(t, "mo_optipos", "", {
        tipos: b.optipos
      });
    });
    return {
      guardado: true,
      tipos: await sql`select id, name, cost_per_hour::float cost_per_hour, is_active from app.mo_op_types order by is_active desc, name`
    };
  }
  if (op === "mo_save" && b.oper) {
    const x = b.oper || {};
    const ac = String(x.accion || "");
    return await sql.begin(async (t)=>{
      let opr = null, moId = U(x.mo_id);
      if (ac !== "add") {
        [opr] = await t`select * from app.mo_operations where id=${Number(x.id) || 0} for update`;
        if (!opr) throw new Error("La operación no existe");
        moId = opr.mo_id;
      }
      const [m] = await t`select id, mo_number, estado from app.manufacturing_orders where id=${moId}::uuid`;
      if (!m) throw new Error("La orden de manufactura no existe");
      if (m.estado !== "abierta") throw new Error("La orden está " + m.estado + ": ya no se registran operaciones");
      const cerrar = ()=>t`update app.mo_timesheets set end_at=now() where operation_id=${opr.id} and end_at is null`;
      if (ac === "add") {
        let nm = String(x.name || "").trim(), c = Number(x.cost_per_hour);
        if (Number(x.op_type_id)) {
          const [ty] = await t`select * from app.mo_op_types where id=${Number(x.op_type_id)}`;
          if (!ty) throw new Error("Tipo de operación no existe");
          nm = nm || ty.name;
          if (!(c >= 0) || x.cost_per_hour == null) c = Number(ty.cost_per_hour);
        }
        if (!nm) throw new Error("Elige el tipo de operación");
        if (!(c >= 0)) c = 0;
        const [r] = await t`insert into app.mo_operations(mo_id,op_type_id,name,cost_per_hour,est_hours,orden,created_by) values (${m.id},${Number(x.op_type_id) || null},${nm.slice(0, 80)},${c},${Math.max(0, Number(x.est_hours) || 0)},(select coalesce(max(orden),0)+1 from app.mo_operations where mo_id=${m.id}),${actor}) returning id`;
        opr = {
          id: r.id,
          name: nm
        };
      } else if (ac === "del") {
        const [n] = await t`select count(*)::int n from app.mo_timesheets where operation_id=${opr.id}`;
        if (n.n) throw new Error("La operación ya tiene tiempos registrados; no se puede borrar");
        await t`delete from app.mo_operations where id=${opr.id}`;
      } else if (ac === "iniciar") {
        if (opr.estado === "terminada") throw new Error("La operación ya está terminada");
        const [ab] = await t`select 1 from app.mo_timesheets where operation_id=${opr.id} and end_at is null`;
        if (!ab) await t`insert into app.mo_timesheets(operation_id,worker) values (${opr.id},${String(x.worker || actor).slice(0, 80)})`;
        await t`update app.mo_operations set estado='en_curso' where id=${opr.id}`;
      } else if (ac === "pausar") {
        await cerrar();
        await t`update app.mo_operations set estado='pausada' where id=${opr.id}`;
      } else if (ac === "terminar") {
        await cerrar();
        await t`update app.mo_operations set estado='terminada' where id=${opr.id}`;
      } else if (ac === "reabrir") {
        await t`update app.mo_operations set estado='pausada' where id=${opr.id} and estado='terminada'`;
      } else if (ac === "horas") {
        const h = Number(x.horas);
        if (!(h > 0 && h <= 1000)) throw new Error("Horas inválidas");
        await t`insert into app.mo_timesheets(operation_id,worker,start_at,end_at,nota) values (${opr.id},${String(x.worker || actor).slice(0, 80)},now()-make_interval(secs => ${h * 3600}),now(),${String(x.nota || "manual").slice(0, 200)})`;
        if (opr.estado === "pendiente") await t`update app.mo_operations set estado='pausada' where id=${opr.id}`;
      } else throw new Error("Acción de operación desconocida");
      await audit(t, "mo_oper_" + ac, m.id, {
        mo: m.mo_number,
        operacion: opr.name,
        horas: x.horas,
        est_hours: x.est_hours
      });
      return {
        ok: true,
        operacion: opr.id
      };
    });
  }
  if (op === "mo_save") {
    const o = b.orden || {};
    const pid = U(o.finished_product_id);
    if (!pid) throw new Error("Elige el producto a fabricar");
    const q = Number(o.quantity);
    if (!(q > 0)) throw new Error("Cantidad inválida");
    const loc = U(o.location_id) || (await sql`select id from app.locations where name ilike 'BODEGA PRINCIPAL' limit 1`)[0]?.id;
    let L = (b.lineas || []).filter((l)=>U(l.product_id) && Number(l.quantity) > 0);
    if (!L.length) L = await sql`select child_product_id product_id, (quantity*${q})::float quantity from app.bom_lines where product_id=${pid}::uuid order by id`;
    if (!L.length) throw new Error("El producto no tiene lista de materiales (BOM). Créala primero o agrega componentes.");
    const ec = (o.extra_costs || []).filter((x)=>Number(x?.cost) > 0).map((x)=>({
        name: String(x.name || "Costo extra").slice(0, 80),
        cost: Number(x.cost)
      }));
    const res = await sql.begin(async (t)=>{
      let id = U(o.id);
      const base = {
        finished_product_id: pid,
        quantity: q,
        location_id: loc,
        put_sublocation: o.put_sublocation || null,
        due_date: o.due_date || null,
        remarks: o.remarks || null,
        extra_costs: t.json(ec),
        updated_by: actor,
        updated_at: new Date()
      };
      if (id) {
        const [m] = await t`select * from app.manufacturing_orders where id=${id}::uuid for update`;
        if (!m) throw new Error("No existe");
        if (m.estado !== "abierta") throw new Error("Solo se editan órdenes abiertas");
        exigirVersion(o.version, m.version, "esta orden de fabricación"); // b774: 0 o ausente también es conflicto
        await t`update app.manufacturing_orders set ${t(base)}, version=version+1 where id=${id}::uuid`;
        await t`delete from app.mo_lines where mo_id=${id}::uuid`;
      } else {
        const num = (await t`select app.mo_next_number() n`)[0].n;
        id = (await t`insert into app.manufacturing_orders ${t({
          ...base,
          mo_number: num,
          estado: "abierta",
          source: "minecore",
          sync_status: "local",
          created_by: actor
        })} returning id`)[0].id;
      }
      let i = 0;
      for (const l of L)await t`insert into app.mo_lines(mo_id,line_num,product_id,quantity,description) values (${id}::uuid, ${++i}, ${l.product_id}::uuid, ${Number(l.quantity)}, ${l.description || null})`;
      const req = await moRequest(t, id);
      const ob = await enqueue(t, "upsertMO", id, {
        orden: o,
        lineas: L
      }, req);
      return {
        id,
        outbox: ob
      };
    });
    return {
      ...res,
      simulado: true
    };
  }
  if (op === "mo_complete") {
    // Consume componentes (pick) desde la bodega de la orden y produce el terminado (put). Stock en Supabase al instante y movimientos locales pendientes de inFlow.
    const m = await getMo(String(b.id));
    if (m.estado === "completada" || m.estado === "cancelada") throw new Error("La orden ya está " + m.estado);
    const lines = await sql`select * from app.mo_lines where mo_id=${m.id} order by line_num`;
    const manual = {};
    for (const p of b.picks || [])if (U(p.product_id) && Number(p.quantity) > 0) (manual[p.product_id] ||= []).push(p);
    const res = await sql.begin(async (t)=>{
      // b586: bloqueos Pre-preparar de todos los componentes, en orden por product_id (igual que prepick_reservar), antes de cualquier movimiento.
      for (const pid of [
        ...new Set([
          ...lines.map((l)=>l.product_id),
          ...Object.keys(manual)
        ].filter(Boolean).map(String))
      ].sort())await t`select pg_advisory_xact_lock(hashtext(${"prepick:" + pid + ":" + m.location_id}))`;
      await t`select 1 from app.manufacturing_orders where id=${m.id} for update`;
      let comp = 0;
      const faltan = [];
      const moves = [];
      for (const l of lines){
        const [p] = await t`select id, sku, unit_cost::float c from app.products where id=${l.product_id}`;
        let need = Number(l.quantity);
        const subs = manual[l.product_id] ? manual[l.product_id].map((x)=>({
            sub: x.sublocation || "",
            q: Number(x.quantity)
          })) : await t`select sublocation sub, quantity::float q from app.stock_levels where product_id=${l.product_id} and location_id=${m.location_id} and quantity>0 and serial='' order by quantity desc`;
        for (const s of subs){
          if (need <= 0) break;
          const take = Math.min(need, s.q);
          if (take > 0) {
            moves.push({
              product_id: l.product_id,
              sub: s.sub,
              q: take,
              c: p?.c || 0
            });
            need -= take;
          }
        }
        if (need > 1e-9) faltan.push(`${p?.sku || l.product_id}: faltan ${n4(need)}`);
      }
      if (faltan.length && !b.permitirNegativo) throw new Error("Stock insuficiente en la bodega de la orden → " + faltan.join("; "));
      if (faltan.length) for (const l of lines){
        const got = moves.filter((x)=>x.product_id === l.product_id).reduce((s, x)=>s + x.q, 0);
        const rest = Number(l.quantity) - got;
        if (rest > 1e-9) {
          const [p] = await t`select unit_cost::float c from app.products where id=${l.product_id}`;
          moves.push({
            product_id: l.product_id,
            sub: "",
            q: rest,
            c: p?.c || 0
          });
        }
      }
      for (const mv of moves){
        comp += mv.q * mv.c;
        await t`insert into app.mo_picks(mo_id,product_id,location_id,sublocation,quantity,unit_cost) values (${m.id},${mv.product_id},${m.location_id},${mv.sub},${mv.q},${mv.c})`;
        await t`insert into app.stock_local_moves ${t({
          actor,
          product_id: mv.product_id,
          location_id: m.location_id,
          sublocation: mv.sub,
          delta: -mv.q,
          kind: "mo_pick",
          mo_id: m.id,
          nota: m.mo_number
        })}`;
        const u = await t`update app.stock_levels set quantity=quantity-${mv.q}, updated_at=now() where product_id=${mv.product_id} and location_id=${m.location_id} and sublocation=${mv.sub} and serial='' returning 1`;
        if (!u.length) await t`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${mv.product_id},${m.location_id},${mv.sub},'',${-mv.q})`;
      }
      await t`update app.mo_timesheets set end_at=now() where end_at is null and operation_id in (select id from app.mo_operations where mo_id=${m.id})`;
      await t`update app.mo_operations set estado='terminada' where mo_id=${m.id} and estado<>'pendiente'`;
      const lab = n4((await operaciones(t, m.id)).reduce((s, o)=>s + o.costo_real, 0));
      const ex = extraTot(m.extra_costs), q = Number(m.quantity), uc = n4((comp + ex + lab) / q);
      const [fp] = await t`select unit_cost::float c, coalesce((select sum(quantity) from app.stock_levels s where s.product_id=p.id),0)::float s from app.products p where id=${m.finished_product_id}`;
      const sub = m.put_sublocation || (await t`select default_sublocation from app.product_reorder where product_id=${m.finished_product_id} and location_id=${m.location_id}`)[0]?.default_sublocation || "";
      await t`insert into app.mo_puts(mo_id,product_id,location_id,sublocation,quantity,unit_cost) values (${m.id},${m.finished_product_id},${m.location_id},${sub},${q},${uc})`;
      await t`insert into app.stock_local_moves ${t({
        actor,
        product_id: m.finished_product_id,
        location_id: m.location_id,
        sublocation: sub,
        delta: q,
        kind: "mo_put",
        mo_id: m.id,
        nota: m.mo_number
      })}`;
      const u = await t`update app.stock_levels set quantity=quantity+${q}, updated_at=now() where product_id=${m.finished_product_id} and location_id=${m.location_id} and sublocation=${sub} and serial='' returning 1`;
      if (!u.length) await t`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${m.finished_product_id},${m.location_id},${sub},'',${q})`;
      // costo promedio del terminado (igual que inFlow): (stock previo × costo previo + producido × costo OM) ÷ stock nuevo
      const sPrev = Math.max(0, fp?.s || 0), cPrev = fp?.c || 0, nuevo = n4((sPrev * cPrev + q * uc) / (sPrev + q));
      await t`update app.products set unit_cost=${nuevo}, updated_at=now() where id=${m.finished_product_id}`;
      await t`insert into app.product_cost_history(product_id,unit_cost,costo_anterior,at,source,actor) values (${m.finished_product_id},${nuevo},${fp?.c ?? null},now(),${"minecore " + m.mo_number},${actor})`;
      await t`update app.manufacturing_orders set estado='completada', completed_date=now(), cost_components=${n4(comp)}, cost_extra=${n4(ex)}, cost_labor=${lab}, unit_cost=${uc}, prev_avg_cost=${cPrev}, updated_by=${actor}, updated_at=now(), version=version+1 where id=${m.id}`;
      const req = await moRequest(t, m.id);
      const ob = await enqueue(t, "completeMO", m.id, {
        picks: moves,
        put: {
          sub,
          q,
          uc
        }
      }, {
        ...req,
        pickLines: moves.map((x)=>({
            productId: x.product_id,
            locationId: m.location_id,
            sublocation: x.sub,
            quantity: {
              standardQuantity: String(x.q)
            }
          })),
        putLines: [
          {
            productId: m.finished_product_id,
            locationId: m.location_id,
            sublocation: sub,
            quantity: {
              standardQuantity: String(q)
            }
          }
        ]
      });
      return {
        costoUnitario: uc,
        componentes: n4(comp),
        extra: ex,
        mano_obra: lab,
        costoPromedioNuevo: nuevo,
        costoPromedioPrevio: cPrev,
        faltantes: faltan,
        outbox: ob
      };
    });
    return {
      completada: true,
      simulado: true,
      ...res
    };
  }
  if (op === "mo_cancel") {
    const m = await getMo(String(b.id));
    if (m.estado === "cancelada") throw new Error("Ya está cancelada");
    if (m.source !== "minecore") throw new Error("Orden histórica (importada de inFlow, hasta 30-oct): no se cancela desde aquí.");
    const res = await sql.begin(async (t)=>{
      const mv = await t`update app.stock_local_moves set status='anulado' where mo_id=${m.id} and status in ('pendiente','enviado') returning product_id, location_id, sublocation, delta`;
      for (const r of mv)await t`update app.stock_levels set quantity=quantity-${r.delta} where product_id=${r.product_id} and location_id=${r.location_id} and sublocation=${r.sublocation} and serial=''`;
      if (m.estado === "completada") {
        const [fp] = await t`select unit_cost::float c, coalesce((select sum(quantity) from app.stock_levels s where s.product_id=p.id),0)::float s from app.products p where id=${m.finished_product_id}`;
        const q = Number(m.quantity), uc = Number(m.unit_cost) || 0, sNew = Math.max(0, fp.s); // stock ya sin lo producido
        const prev = m.prev_avg_cost != null ? Number(m.prev_avg_cost) : sNew > 0 ? n4(((sNew + q) * fp.c - q * uc) / sNew) : fp.c;
        if (prev > 0) {
          await t`update app.products set unit_cost=${prev} where id=${m.finished_product_id}`;
          await t`insert into app.product_cost_history(product_id,unit_cost,costo_anterior,at,source,actor) values (${m.finished_product_id},${prev},${fp.c},now(),${"minecore anula " + m.mo_number},${actor})`;
        }
      }
      await t`update app.manufacturing_orders set estado='cancelada', is_cancelled=true, updated_by=${actor}, updated_at=now(), version=version+1 where id=${m.id}`;
      const ob = await enqueue(t, "cancelMO", m.id, {}, {
        manufacturingOrderId: m.inflow_id || m.id,
        isCancelled: true
      });
      return {
        movimientosRevertidos: mv.length,
        outbox: ob
      };
    });
    return {
      cancelada: true,
      simulado: true,
      ...res
    };
  }
  if (op === "mo_reconcile") throw new Error("inFlow cerrado: esta acción ya no existe"); /* inflow-cleanup F3 */ 
  if (op === "mo_inflow_check" || op === "mo_refresh") throw new Error("inFlow cerrado: esta acción ya no existe"); /* inflow-cleanup T2 */ 
  return null;
}
