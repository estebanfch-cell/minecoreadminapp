import { mcRound } from './round.ts';
// stock.ts — Transferencias, ajustes y conteos nativos Minecore (Supabase original; inFlow espejo por app.stk_outbox).
// El stock local cambia al instante (app.stock_local_moves); el conteo genera un ajuste por las diferencias.
import { moduloOn } from "./emisor.ts";
import { runStkTransfer, cancelInside, sqlIo } from "./serialtransfer.ts";
import { stkBuscar, stkSeries } from "./stock_buscar.ts";
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const SUB = (x)=>String(x || "").trim().toUpperCase();
export async function stock(op, b, sql, actor, LOC_PRINCIPAL) {
  if (!/^stk_/.test(op)) return null;
  const enqueue = async (kind, id)=>{
    const on = moduloOn(kind);
    const [o] = await sql`insert into app.stk_outbox(actor,op,doc_id,status,mode) values (${actor},${kind},${id}::uuid,${on ? "pendiente" : "simulado"},${on ? "real" : "prueba"}) returning id`;
    await sql`update app.inv_docs set sync_status=${on ? "pendiente" : "local"} where id=${id}::uuid`;
    return o.id;
  };
  const SOLO = !!b.solo_minecore; // b321: ajuste solo Minecore (no se envía a inFlow; movimiento queda 'aplicado')
  const mover = async (t, doc, kind, p, loc, sub, d)=>{
    const u = await t`update app.stock_levels set quantity=quantity+${d}, updated_at=now() where product_id=${p} and location_id=${loc} and sublocation=${sub} and serial='' returning 1`;
    if (!u.length) await t`insert into app.stock_levels(product_id,location_id,sublocation,serial,quantity) values (${p},${loc},${sub},'',${d})`;
    await t`insert into app.stock_local_moves ${t({
      actor,
      product_id: p,
      location_id: loc,
      sublocation: sub,
      delta: d,
      kind,
      doc_id: doc,
      status: SOLO && kind === "ajuste" ? "aplicado" : "pendiente"
    })}`;
  };
  const disp = async (t, p, loc, sub)=>(await t`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${p} and location_id=${loc} and sublocation=${sub}`)[0].q;
  const numero = async (t, pre, _m)=>{
    await t`select pg_advisory_xact_lock(hashtext(${pre}))`; // b290: numeración configurable (app.doc_numbering)
    const tipo = pre.includes("-ST-") ? "ST" : "SA";
    const [x] = await t`select app.doc_next(${tipo}) n`;
    return x.n;
  };
  const ajuste = async (t, loc, reason, remarks, L, conteo)=>{
    const num = await numero(t, "MCOR-SA-", "a");
    const [d] = await t`insert into app.inv_docs ${t({
      tipo: "ajuste",
      number: num,
      location_id: loc,
      reason_id: reason,
      remarks,
      conteo_id: conteo,
      created_by: actor,
      completed_at: new Date()
    })} returning id`;
    let n = 0;
    for (const x of L){
      const q = Number(x.quantity);
      if (!q) continue;
      const sub = SUB(x.sublocation);
      if (q < 0 && await disp(t, x.product_id, loc, sub) + q < -1e-9 && !x.permitirNegativo) throw new Error("El ajuste deja stock negativo en " + (sub || "sin sububicación"));
      await t`insert into app.inv_doc_lines ${t({
        doc_id: d.id,
        line_num: ++n,
        product_id: x.product_id,
        quantity: q,
        from_sub: sub
      })}`;
      await mover(t, d.id, conteo ? "conteo" : "ajuste", x.product_id, loc, sub, q);
    }
    if (!n) throw new Error("Sin diferencias para ajustar");
    return {
      id: d.id,
      number: num
    };
  };
  if (op === "stk_buscar") return await stkBuscar(sql, b, actor, LOC_PRINCIPAL);
  if (op === "stk_series") return await stkSeries(sql, b, actor);
  if (op === "stk_reasons") return {
    motivos: await sql`select id, name from app.adjustment_reasons where is_active order by name`,
    bodegas: await sql`select id, name from app.locations where coalesce(is_active,true) order by name`
  };
  if (op === "stk_list") {
    const q = "%" + String(b.q || "").trim() + "%";
    const tp = b.tipo || null;
    const est = String(b.estado || "");
    const docs = await sql`select * from (
        select d.id, d.tipo, d.number, d.estado, d.created_at, d.created_by, d.sync_status, d.remarks, d.asignado_a, coalesce(d.cliente, (select app.cliente_de_sub(x.to_sub) from app.inv_doc_lines x where x.doc_id=d.id and app.cliente_de_sub(x.to_sub) is not null limit 1)) cliente, l.name bodega, l2.name destino, (select count(*)::int from app.inv_doc_lines x where x.doc_id=d.id) lineas, 'minecore' origen
          from app.inv_docs d left join app.locations l on l.id=d.location_id left join app.locations l2 on l2.id=d.to_location_id
        union all
        select t.inflow_id, 'transfer', t.transfer_number, case when t.is_cancelled then 'cancelado' when t.status='inTransit' then 'en_transito' when t.status='open' then 'borrador' else 'completado' end, coalesce(t.transfer_date, t.last_modified), 'inFlow', 'synced', t.remarks, null, coalesce(t.cliente, (select app.cliente_de_sub(x.to_sublocation) from app.hist_inflow_stock_transfer_lines x where x.stock_transfer_id=t.inflow_id and app.cliente_de_sub(x.to_sublocation) is not null limit 1)), l.name, l2.name,
          (select count(*)::int from app.hist_inflow_stock_transfer_lines x where x.stock_transfer_id=t.inflow_id), 'inflow'
          from app.hist_inflow_stock_transfers t left join app.locations l on l.inflow_id=t.from_location_id left join app.locations l2 on l2.inflow_id=t.to_location_id
          where not exists (select 1 from app.inv_docs d where d.inflow_id=t.inflow_id or d.id=t.inflow_id)
        union all
        select a.inflow_id, 'ajuste', a.adjustment_number, case when a.is_cancelled then 'cancelado' else 'completado' end, coalesce(a.date, a.last_modified), 'inFlow', 'synced', a.remarks, null, null, l.name, null,
          (select count(*)::int from app.hist_inflow_stock_adjustment_lines x where x.stock_adjustment_id=a.inflow_id), 'inflow'
          from app.hist_inflow_stock_adjustments a left join app.locations l on l.inflow_id=a.location_id
          where not exists (select 1 from app.inv_docs d where d.inflow_id=a.inflow_id or d.id=a.inflow_id)
      ) z
      where (${tp}::text is null or z.tipo=${tp}) and app.mc_tokens_in(concat_ws(' ', z.number, z.remarks, z.cliente, z.bodega, z.destino), ${String(b.q || "").trim()}) /* r521 palabra completa AND */
        and (case when ${est}='todos' then true when ${est}='' then z.estado<>'cancelado' else z.estado=${est} end)
      order by z.created_at desc nulls last limit ${Math.min(Number(b.limit) || 1000, 3000)}`;
    return {
      docs
    };
  }
  if (op === "stk_get") {
    if (!(await sql`select 1 from app.inv_docs where id=${U(b.id)}`).length) {
      const [t] = await sql`select t.inflow_id id, 'transfer' tipo, t.transfer_number number, case when t.is_cancelled then 'cancelado' when t.status='inTransit' then 'en_transito' when t.status='open' then 'borrador' else 'completado' end estado, coalesce(t.transfer_date,t.last_modified) created_at, 'inFlow' created_by, 'synced' sync_status, t.remarks, coalesce(t.cliente, (select app.cliente_de_sub(x.to_sublocation) from app.hist_inflow_stock_transfer_lines x where x.stock_transfer_id=t.inflow_id and app.cliente_de_sub(x.to_sublocation) is not null limit 1)) cliente, t.ruc_cliente ruc, t.tipo_documento, l.name bodega, l2.name destino, true solo_inflow
        from app.hist_inflow_stock_transfers t left join app.locations l on l.inflow_id=t.from_location_id left join app.locations l2 on l2.inflow_id=t.to_location_id where t.inflow_id=${U(b.id)}`;
      if (t) return {
        doc: t,
        cola: [],
        lineas: await sql`select x.inflow_id id, x.product_id, x.quantity::float quantity, x.from_sublocation from_sub, x.to_sublocation to_sub, p.sku, coalesce(p.name, x.description) nombre, v.img from app.hist_inflow_stock_transfer_lines x left join app.products p on p.id=x.product_id left join app.v_inventario_portal v on v."productId"=x.product_id where x.stock_transfer_id=${t.id}`
      };
      const [a] = await sql`select a.inflow_id id, 'ajuste' tipo, a.adjustment_number number, case when a.is_cancelled then 'cancelado' else 'completado' end estado, coalesce(a.date,a.last_modified) created_at, 'inFlow' created_by, 'synced' sync_status, a.remarks, l.name bodega, true solo_inflow
        from app.hist_inflow_stock_adjustments a left join app.locations l on l.inflow_id=a.location_id where a.inflow_id=${U(b.id)}`;
      if (a) return {
        doc: a,
        cola: [],
        lineas: await sql`select x.inflow_id id, x.product_id, x.quantity::float quantity, x.sublocation from_sub, p.sku, coalesce(p.name, x.description) nombre, v.img from app.hist_inflow_stock_adjustment_lines x left join app.products p on p.id=x.product_id left join app.v_inventario_portal v on v."productId"=x.product_id where x.stock_adjustment_id=${a.id}`
      };
    }
    const [d] = await sql`select d.*, l.name bodega, l2.name destino from app.inv_docs d left join app.locations l on l.id=d.location_id left join app.locations l2 on l2.id=d.to_location_id where d.id=${U(b.id)}`;
    if (!d) throw new Error("Documento no existe");
    const lineas = await sql`select x.*, x.quantity::float quantity, x.sistema::float sistema, x.contado::float contado, p.sku, p.name nombre, v.img from app.inv_doc_lines x join app.products p on p.id=x.product_id left join app.v_inventario_portal v on v."productId"=p.id where x.doc_id=${d.id} order by x.line_num`;
    const cola = await sql`select id, op, status, error, attempts from app.stk_outbox where doc_id=${d.id} order by id desc limit 10`;
    if (!d.cliente && d.tipo === "transfer") {
      const [c] = await sql`select app.cliente_de_sub(x.to_sub) c from app.inv_doc_lines x where x.doc_id=${d.id} and app.cliente_de_sub(x.to_sub) is not null limit 1`;
      if (c?.c) {
        d.cliente = c.c;
        d.cliente_derivado = true;
      }
    } // b343
    return {
      doc: d,
      lineas,
      cola
    };
  }
  if (op === "stk_transfer") {
    const r = await runStkTransfer(sql, b, actor, LOC_PRINCIPAL);
    if (r && r.dry_run) return r;
    return {
      ...r,
      outbox: await enqueue("upsertTransfer", r.id)
    };
  }
  if (op === "stk_adjust") {
    const loc = U(b.location_id) || LOC_PRINCIPAL;
    let out;
    if (SOLO && !String(b.remarks || "").trim()) throw new Error("Un ajuste solo Minecore requiere motivo en observaciones");
    await sql.begin(async (t)=>{
      out = await ajuste(t, loc, U(b.reason_id), (SOLO ? "[Solo Minecore] " : "") + (b.remarks || ""), b.lineas || [], null);
      if (SOLO) {
        await t`update app.inv_docs set sync_status='solo_minecore' where id=${out.id}`;
        await t`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'ajuste_solo_minecore', 'inv_docs', ${out.id}, ${t.json({
          number: out.number
        })})`;
      }
    });
    if (SOLO) return {
      ...out,
      outbox: null,
      solo_minecore: true
    };
    return {
      ...out,
      outbox: await enqueue("upsertAdjust", out.id)
    };
  }
  if (op === "stk_count_save" && b.agregar) op = "stk_count_add"; // b313: vía stk_count_save (ya permitido en portal-api)
  if ((op === "stk_count_save" || op === "stk_count_add" || op === "stk_count_complete") && (await sql`select 1 from app.conteo_secciones where doc_id=${U(b.id)} limit 1`).length) throw new Error("Conteo general por secciones: usa la pantalla de secciones"); // b346 t609
  if (op === "stk_count_start") {
    const loc = U(b.location_id) || LOC_PRINCIPAL;
    const pre = SUB(b.sub_prefix);
    const pids = (b.product_ids || []).filter(U);
    let out;
    await sql.begin(async (t)=>{
      const [mx] = await t`select app.doc_next('SC') n`;
      const num = mx.n; // b290
      const [d] = await t`insert into app.inv_docs ${t({
        tipo: "conteo",
        number: num,
        location_id: loc,
        remarks: b.remarks || null,
        estado: "borrador",
        created_by: actor,
        asignado_a: String(b.asignado || "").trim() || null
      })} returning id`;
      const rows = await t`select s.product_id, s.sublocation, sum(s.quantity)::float q from app.stock_levels s where s.location_id=${loc} and (${pre}='' or s.sublocation like ${pre + "%"})
        and (${pids.length ? pids : null}::uuid[] is null or s.product_id = any(${pids.length ? pids : null}::uuid[])) and s.serial='' group by 1,2 having sum(s.quantity)<>0 or ${pids.length > 0} order by 2,1 limit 800`;
      let n = 0;
      for (const r of rows)await t`insert into app.inv_doc_lines ${t({
        doc_id: d.id,
        line_num: ++n,
        product_id: r.product_id,
        from_sub: r.sublocation,
        sistema: r.q
      })}`;
      for (const p of pids)if (!rows.some((r)=>r.product_id === p)) await t`insert into app.inv_doc_lines ${t({
        doc_id: d.id,
        line_num: ++n,
        product_id: p,
        from_sub: pre,
        sistema: 0
      })}`;
      out = {
        id: d.id,
        number: num,
        lineas: n
      };
    });
    return out;
  }
  if (op === "stk_count_save") {
    if (b.asignado !== undefined) await sql`update app.inv_docs set asignado_a=${String(b.asignado || "").trim() || null} where id=${U(b.id)} and tipo='conteo'`; // b295
    const [d] = await sql`select * from app.inv_docs where id=${U(b.id)} and tipo='conteo'`;
    if (!d || d.estado !== "borrador") throw new Error("Conteo no editable");
    for (const x of b.lineas || [])await sql`update app.inv_doc_lines set contado=${x.contado === "" || x.contado == null ? null : Number(x.contado)} where id=${U(x.id)} and doc_id=${d.id}`;
    return {};
  }
  if (op === "stk_count_add") {
    const [d] = await sql`select * from app.inv_docs where id=${U(b.id)} and tipo='conteo'`;
    if (!d || d.estado !== "borrador") throw new Error("Conteo no editable");
    const pid = U(b.product_id);
    if (!pid) throw new Error("Producto requerido");
    const sub = SUB(b.sublocation);
    const [ya] = await sql`select id from app.inv_doc_lines where doc_id=${d.id} and product_id=${pid} and from_sub=${sub}`;
    if (ya) return {
      id: ya.id,
      existia: true
    };
    const [st] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${pid} and location_id=${d.location_id} and sublocation=${sub} and serial=''`;
    const [mx] = await sql`select coalesce(max(line_num),0)+1 n from app.inv_doc_lines where doc_id=${d.id}`;
    const [l] = await sql`insert into app.inv_doc_lines ${sql({
      doc_id: d.id,
      line_num: mx.n,
      product_id: pid,
      from_sub: sub,
      sistema: st.q,
      contado: b.contado == null ? null : Number(b.contado)
    })} returning id`;
    return {
      id: l.id,
      sistema: st.q
    };
  }
  if (op === "stk_count_complete") {
    const [d] = await sql`select * from app.inv_docs where id=${U(b.id)} and tipo='conteo'`;
    if (!d || d.estado !== "borrador") throw new Error("Conteo no editable");
    let out = null;
    await sql.begin(async (t)=>{
      // diferencia contra el stock ACTUAL (lo que se movió durante el conteo también se respeta)
      const ls = await t`select x.product_id, x.from_sub, x.contado::float c, coalesce((select sum(quantity) from app.stock_levels s where s.product_id=x.product_id and s.location_id=${d.location_id} and s.sublocation=x.from_sub and s.serial=''),0)::float a from app.inv_doc_lines x where x.doc_id=${d.id} and x.contado is not null`;
      const L = ls.map((x)=>({
          product_id: x.product_id,
          sublocation: x.from_sub,
          quantity: mcRound((x.c - x.a) * 10000) / 10000,
          permitirNegativo: true
        })).filter((x)=>x.quantity !== 0);
      if (L.length) out = await ajuste(t, d.location_id, U(b.reason_id) || "c64e2b55-6613-40a9-8eb0-604bcefb8191", "Conteo " + d.number, L, d.id);
      await t`update app.inv_docs set estado='completado', completed_at=now(), ajuste_id=${out?.id || null} where id=${d.id}`;
    });
    if (!out) return {
      ajuste: null,
      nota: "Sin diferencias: no se generó ajuste"
    };
    return {
      ajuste: out,
      outbox: await enqueue("upsertAdjust", out.id)
    };
  }
  if (op === "stk_cancel") {
    const [d] = await sql`select * from app.inv_docs where id=${U(b.id)}`;
    if (!d) throw new Error("Documento no existe");
    if (d.estado === "cancelado") throw new Error("Ya está cancelado");
    if (d.tipo === "conteo") {
      if (d.estado !== "borrador") throw new Error("El conteo ya generó su ajuste: cancela el ajuste");
      await sql`update app.inv_docs set estado='cancelado', cancelled_at=now() where id=${d.id}`;
      return {};
    }
    await sql.begin(async (t)=>{
      await cancelInside(sqlIo(t, {
        dry: false
      }), d, actor);
    });
    if (d.sync_status === "solo_minecore") return {
      outbox: null
    };
    return {
      outbox: await enqueue("cancelStockDoc", d.id)
    };
  }
  return null;
}
