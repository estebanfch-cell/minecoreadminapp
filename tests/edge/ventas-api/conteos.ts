import { mcRound } from './round.ts';
// conteos.ts — b346 · EFCH t608/t609: conteo físico GENERAL por secciones (zonas). Un conteo cubre todo el inventario y queda
// pendiente hasta que todas las secciones estén aprobadas. El contador elige la sección; al INICIARLA se toma el snapshot del
// stock del sistema; al CERRARLA se fija el «esperado» (= snapshot + movimientos durante el conteo = stock vivo al cierre).
// EFCH revisa y aprueba cada sección → ajuste (contado − esperado) por stk_adjust (espejo inFlow vía app.stk_outbox).
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const SUB = (x)=>String(x || "").trim().toUpperCase();
const normDest = (x)=>String(x ?? "").trim().toUpperCase().replace(/\s+/g, "");
const destOkForma = (s)=>/^[A-Z0-9][A-Z0-9./_-]{0,39}$/.test(s);
const CORRECTION = "c64e2b55-6613-40a9-8eb0-604bcefb8191";
const HOY = "(now() at time zone 'America/Guayaquil')::date";
export async function conteos(op, b, sql, actor, LOC_PRINCIPAL, stock, maestros) {
  if (!/^cc_/.test(op)) return null;
  const esAdmin = async ()=>actor === "cron" ? true : !!(await sql`select 1 from app.portal_users where lower(nombre)=lower(${actor}) and rol='admin' and coalesce(activo,true)`).length;
  const admin = async ()=>{
    if (!await esAdmin()) throw new Error("Solo administración");
  };
  const doc = async (id)=>{
    const [d] = await sql`select d.*, l.name bodega from app.inv_docs d left join app.locations l on l.id=d.location_id where d.id=${U(id)} and d.tipo='conteo'`;
    if (!d) throw new Error("Conteo no existe");
    return d;
  };
  const dueno = async (d)=>{
    if (!await esAdmin() && String(d.asignado_a || "").toLowerCase() !== actor.toLowerCase()) throw new Error("Este conteo está asignado a otra persona");
  };
  const sec = async (id)=>{
    const [s] = await sql`select s.*, z.nombre zona, z.prefijos, z.location_id from app.conteo_secciones s join app.conteo_zonas z on z.id=s.zona_id where s.id=${U(id)}`;
    if (!s) throw new Error("Sección no existe");
    const d = await doc(s.doc_id);
    await dueno(d);
    return {
      s,
      d
    };
  };
  const ultimos = ()=>sql`select z.id, max(s.aprobado_at) ultimo from app.conteo_zonas z left join app.conteo_secciones s on s.zona_id=z.id and s.estado='aprobada' group by 1`;
  const enPref = (prefs, sub)=>{
    const s = SUB(sub);
    return (prefs || []).some((p)=>{
      p = SUB(p);
      if (p === "=") return s === "";
      return !!p && s.startsWith(p);
    });
  };
  const serialesDe = (t, pid, loc, sub)=>t`select serial_no from app.serials where product_id=${pid} and location_id=${loc} and upper(trim(coalesce(sublocation,'')))=${SUB(sub)} and status in ('en_stock','alquilada','consignada')`;
  const resolverSeries = (rows, elegidas, qty)=>{
    const have = rows.map((r)=>String(r.serial_no));
    if (have.length > 1 && !elegidas.length) throw new Error("Elige la serie. No se escogió sola.");
    if (elegidas.length) {
      if (!elegidas.every((sn)=>have.includes(sn))) throw new Error("Esas series no están en la estantería donde figuraba.");
      if (Math.abs(elegidas.length - qty) > 1e-9) throw new Error("La cantidad tiene que coincidir con las series elegidas.");
      return elegidas;
    }
    if (have.length === 1 && Math.abs(qty - 1) < 1e-9) return [
      have[0]
    ];
    return [];
  };
  const extrasHallazgo = (prev, serials, destSec)=>{
    const keep = (prev || []).filter((e)=>e && e.sub && Number(e.qty) > 0);
    if (keep.length) throw new Error("Esa línea ya tiene otras sububicaciones. Usa las reglas de siempre.");
    return serials.map((sn)=>({
        serial: sn
      })).concat([
      {
        hallazgo: true,
        destino_seccion: destSec
      }
    ]);
  };
  // WhatsApp SOLO al número del usuario asignado, SOLO el día programado, SOLO con plantilla aprobada «conteo_asignado».
  const avisar = async (p)=>{
    // t610: el número sale del usuario del portal (perfil.telefono_wa); conteo_usuarios queda solo de respaldo
    const [u] = await sql`select coalesce(nullif(pu.perfil->>'telefono_wa',''), (select c.telefono_wa from app.conteo_usuarios c where lower(c.nombre)=lower(pu.nombre))) telefono_wa from app.portal_users pu where lower(pu.nombre)=lower(${p.asignado}) and pu.rol<>'cliente'`;
    const tel = String(u?.telefono_wa || "").replace(/\D/g, "");
    const TOK = Deno.env.get("WA_TOKEN") || "", PNID = Deno.env.get("WA_PHONE_NUMBER_ID") || "1344007645465048", WABA = Deno.env.get("WA_WABA_ID") || "2058725978847832";
    let st = "", er = null;
    if (Deno.env.get("CONTEO_WA") === "0") st = "apagado";
    else if (!tel) st = "sin_telefono";
    else if (!TOK) st = "sin_token";
    else {
      const tj = await (await fetch(`https://graph.facebook.com/v21.0/${WABA}/message_templates?name=conteo_asignado&fields=name,status`, {
        headers: {
          Authorization: "Bearer " + TOK
        }
      })).json().catch(()=>({}));
      if (!(tj?.data || []).some((x)=>x.name === "conteo_asignado" && x.status === "APPROVED")) st = "sin_plantilla";
      else {
        const r = await fetch(`https://graph.facebook.com/v21.0/${PNID}/messages`, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + TOK,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: tel,
            type: "template",
            template: {
              name: "conteo_asignado",
              language: {
                code: "es"
              },
              components: [
                {
                  type: "body",
                  parameters: [
                    {
                      type: "text",
                      text: String(p.asignado)
                    },
                    {
                      type: "text",
                      text: String(p.number || "")
                    },
                    {
                      type: "text",
                      text: String(p.zona || "la sección que elijas")
                    }
                  ]
                }
              ]
            }
          })
        });
        const j = await r.json().catch(()=>({}));
        st = r.ok ? "enviado" : "error";
        if (!r.ok) er = JSON.stringify(j?.error || j).slice(0, 300);
      }
    }
    await sql`update app.conteo_plan set wa_status=${st}, wa_at=now(), wa_error=${er} where id=${p.id}`;
    return st;
  };
  const avisarHoy = async (docId)=>{
    const L = await sql`select p.id, p.asignado, d.number, z.nombre zona from app.conteo_plan p join app.inv_docs d on d.id=p.doc_id left join app.conteo_zonas z on z.id=p.zona_id
      where p.estado<>'cancelado' and p.fecha=${sql.unsafe(HOY)} and p.wa_status is null and d.estado='borrador' and (${docId}::uuid is null or p.doc_id=${docId}::uuid)`;
    const out = [];
    for (const p of L)out.push({
      plan: p.id,
      wa: await avisar(p)
    });
    return out;
  };
  const resumen = async (d)=>{
    const S = await sql`select s.id, s.zona_id, z.nombre zona, z.prefijos, z.orden, z.frecuencia_dias, s.estado, s.iniciado_at, s.iniciado_por, s.cerrado_at, s.aprobado_at, s.aprobado_por, s.ajuste_id, s.revision_nota,
        (select count(*)::int from app.inv_doc_lines x where x.seccion_id=s.id) lineas, (select count(*)::int from app.inv_doc_lines x where x.seccion_id=s.id and (x.contado is not null or x.otra_qty is not null)) contadas,
        (select count(*)::int from app.inv_doc_lines x where x.seccion_id=s.id and x.buscar) buscar, (select count(*)::int from app.inv_doc_lines x where x.seccion_id=s.id and x.otra_sub is not null) movidas,
        (select count(*)::int from app.inv_doc_lines x where x.seccion_id=s.id and x.contado is not null and abs((x.contado + coalesce(x.otra_qty,0) + coalesce((select sum((e->>'qty')::numeric) from jsonb_array_elements(coalesce(x.extras,'[]'::jsonb)) e),0))-coalesce(x.esperado,x.sistema))>1e-9) difs, /* b355-difs: diferencia REAL (todas las sububicaciones) */ (select count(*)::int from app.inv_doc_lines x where x.seccion_id=s.id and (coalesce(x.otra_qty,0)>0 or exists (select 1 from jsonb_array_elements(coalesce(x.extras,'[]'::jsonb)) e where (e->>'qty')::numeric>0))) reubic,
        (select max(s2.aprobado_at) from app.conteo_secciones s2 where s2.zona_id=s.zona_id and s2.estado='aprobada') ultimo
      from app.conteo_secciones s join app.conteo_zonas z on z.id=s.zona_id where s.doc_id=${d.id} order by z.orden, z.nombre`;
    const plan = await sql`select p.id, p.fecha, p.zona_id, z.nombre zona, p.wa_status from app.conteo_plan p left join app.conteo_zonas z on z.id=p.zona_id where p.doc_id=${d.id} and p.estado<>'cancelado' order by p.fecha`;
    return {
      doc: {
        id: d.id,
        number: d.number,
        estado: d.estado,
        asignado_a: d.asignado_a,
        fecha_programada: d.fecha_programada,
        created_at: d.created_at,
        created_by: d.created_by,
        bodega: d.bodega,
        remarks: d.remarks,
        completed_at: d.completed_at
      },
      secciones: S,
      plan
    };
  };
  if (op === "cc_tick") return {
    avisos: await avisarHoy(null)
  };
  if (op === "cc_zonas") {
    const loc = U(b.location_id) || LOC_PRINCIPAL;
    const Z = await sql`select z.*, u.ultimo, case when u.ultimo is null then null else (${sql.unsafe(HOY)} - (u.ultimo at time zone 'America/Guayaquil')::date) end dias,
        (select count(distinct s.sublocation)::int from app.stock_levels s where s.location_id=z.location_id and s.serial='' and s.quantity<>0 and exists (select 1 from unnest(z.prefijos) p where (p='=' and s.sublocation='') or (p<>'=' and s.sublocation like p||'%'))) subs
      from app.conteo_zonas z left join (${ultimos()}) u on u.id=z.id where z.location_id=${loc} order by z.orden, z.nombre`;
    const sin = await sql`select distinct s.sublocation from app.stock_levels s where s.location_id=${loc} and s.serial='' and s.quantity<>0 and not exists (select 1 from app.conteo_zonas z, unnest(z.prefijos) p where z.activo and z.location_id=${loc} and ((p='=' and s.sublocation='') or (p<>'=' and s.sublocation like p||'%'))) order by 1 limit 50`;
    return {
      zonas: Z,
      sin_zona: sin.map((x)=>x.sublocation),
      admin: await esAdmin()
    };
  }
  if (op === "cc_zona_save") {
    await admin();
    if (b.borrar) {
      const id = U(b.id);
      if ((await sql`select 1 from app.conteo_secciones where zona_id=${id} limit 1`).length) await sql`update app.conteo_zonas set activo=false, updated_at=now() where id=${id}`;
      else await sql`delete from app.conteo_zonas where id=${id}`;
      return {};
    }
    const pre = (Array.isArray(b.prefijos) ? b.prefijos : String(b.prefijos || "").split(",")).map((x)=>SUB(x)).filter(Boolean);
    if (!String(b.nombre || "").trim()) throw new Error("Nombre requerido");
    if (!pre.length) throw new Error("Indica al menos una sububicación o prefijo");
    const v = {
      nombre: String(b.nombre).trim(),
      prefijos: pre,
      orden: Number(b.orden) || 0,
      frecuencia_dias: Math.max(1, Number(b.frecuencia_dias) || 30),
      activo: b.activo !== false
    };
    if (U(b.id)) {
      await sql`update app.conteo_zonas set ${sql(v)}, updated_at=now() where id=${U(b.id)}`;
      return {
        id: b.id
      };
    }
    const [z] = await sql`insert into app.conteo_zonas ${sql({
      ...v,
      location_id: U(b.location_id) || LOC_PRINCIPAL
    })} returning id`;
    return {
      id: z.id
    };
  }
  if (op === "cc_usuarios") {
    await admin();
    return {
      usuarios: await sql`select p.nombre, coalesce(nullif(p.perfil->>'telefono_wa',''), c.telefono_wa) telefono_wa from app.portal_users p left join app.conteo_usuarios c on lower(c.nombre)=lower(p.nombre) where p.rol<>'cliente' and coalesce(p.activo,true) order by 1`
    };
  }
  if (op === "cc_usuario_save") {
    await admin();
    const tel = String(b.telefono_wa || "").replace(/\D/g, "");
    if (tel && !/^593\d{9}$/.test(tel)) throw new Error("Número WhatsApp: formato 593XXXXXXXXX");
    await sql`insert into app.conteo_usuarios(nombre,telefono_wa) values (${String(b.nombre).trim()}, ${tel || null}) on conflict (nombre) do update set telefono_wa=excluded.telefono_wa, updated_at=now()`;
    return {};
  }
  if (op === "cc_list") {
    const ad = await esAdmin();
    const D = await sql`select d.id from app.inv_docs d where d.tipo='conteo' and exists (select 1 from app.conteo_secciones s where s.doc_id=d.id)
      and (${ad} or lower(coalesce(d.asignado_a,''))=lower(${actor})) and (${!!b.todos} or d.estado<>'cancelado') order by d.created_at desc limit 60`;
    const out = [];
    for (const x of D)out.push(await resumen(await doc(x.id)));
    return {
      conteos: out,
      admin: ad
    };
  }
  if (op === "cc_get") {
    const d = await doc(b.id);
    await dueno(d);
    return {
      ...await resumen(d),
      admin: await esAdmin()
    };
  }
  if (op === "cc_crear") {
    await admin();
    const asg = String(b.asignado || "").trim();
    if (!asg) throw new Error("Asigna a quién cuenta");
    const loc = U(b.location_id) || LOC_PRINCIPAL;
    const zs = (b.zona_ids || []).map(U).filter(Boolean);
    if ((await sql`select 1 from app.inv_docs d where d.tipo='conteo' and d.estado='borrador' and d.location_id=${loc} and exists (select 1 from app.conteo_secciones s where s.doc_id=d.id)`).length && !b.forzar) throw new Error("Ya hay un conteo general abierto en esta bodega; termínalo o cancélalo antes de crear otro");
    let out;
    await sql.begin(async (t)=>{
      const [mx] = await t`select app.doc_next('SC') n`;
      const [d] = await t`insert into app.inv_docs ${t({
        tipo: "conteo",
        number: mx.n,
        location_id: loc,
        remarks: b.remarks || "Conteo general por secciones",
        estado: "borrador",
        created_by: actor,
        asignado_a: asg,
        fecha_programada: b.fecha || null
      })} returning id`;
      const Z = await t`select id from app.conteo_zonas where activo and location_id=${loc} and (${zs.length ? zs : null}::uuid[] is null or id=any(${zs.length ? zs : null}::uuid[])) order by orden`;
      if (!Z.length) throw new Error("No hay secciones activas configuradas");
      for (const z of Z)await t`insert into app.conteo_secciones(doc_id,zona_id) values (${d.id},${z.id})`;
      const F = (b.fechas && b.fechas.length ? b.fechas : b.fecha ? [
        b.fecha
      ] : []).filter((x)=>/^\d{4}-\d{2}-\d{2}$/.test(x));
      for (const f of F)await t`insert into app.conteo_plan(doc_id,fecha,asignado,estado,created_by) values (${d.id},${f},${asg},'creado',${actor}) on conflict do nothing`;
      out = {
        id: d.id,
        number: mx.n,
        secciones: Z.length
      };
    });
    out.avisos = await avisarHoy(out.id);
    return out;
  }
  if (op === "cc_plan_mes") {
    // Reparte las secciones pendientes (la de conteo más antiguo primero) en los días hábiles del mes desde hoy; el contador puede contar otra si quiere.
    await admin();
    const d = await doc(b.id);
    const mes = /^\d{4}-\d{2}$/.test(String(b.mes || "")) ? b.mes : null;
    if (!mes) throw new Error("Mes requerido (AAAA-MM)");
    const dias = (b.dias_semana && b.dias_semana.length ? b.dias_semana : [
      1,
      2,
      3,
      4,
      5
    ]).map(Number);
    const F = (await sql`select g::date f from generate_series(greatest(${mes + "-01"}::date, ${sql.unsafe(HOY)}), (${mes + "-01"}::date + interval '1 month' - interval '1 day'), interval '1 day') g where extract(isodow from g)::int = any(${dias})`).map((x)=>String(x.f instanceof Date ? x.f.toISOString().slice(0, 10) : x.f).slice(0, 10));
    const S = await sql`select s.zona_id, z.nombre, (select max(s2.aprobado_at) from app.conteo_secciones s2 where s2.zona_id=s.zona_id and s2.estado='aprobada') u from app.conteo_secciones s join app.conteo_zonas z on z.id=s.zona_id where s.doc_id=${d.id} and s.estado in ('pendiente','en_conteo') order by u nulls first, z.orden`;
    if (!F.length) throw new Error("No quedan días en ese mes");
    const paso = Math.max(1, Math.floor(F.length / Math.max(1, S.length)));
    const plan = S.map((s, i)=>({
        fecha: F[Math.min(i * paso, F.length - 1)],
        zona_id: s.zona_id,
        zona: s.nombre
      }));
    if (b.preview) return {
      plan
    };
    await sql`update app.conteo_plan set estado='cancelado' where doc_id=${d.id} and estado<>'cancelado' and fecha>=${sql.unsafe(HOY)} and wa_status is null`;
    for (const p of plan)await sql`insert into app.conteo_plan(doc_id,zona_id,fecha,asignado,estado,created_by) values (${d.id},${p.zona_id},${p.fecha},${d.asignado_a},'creado',${actor}) on conflict do nothing`;
    return {
      plan,
      avisos: await avisarHoy(d.id)
    };
  }
  if (op === "cc_asignar") {
    await admin();
    const d = await doc(b.id);
    await sql`update app.inv_docs set asignado_a=${String(b.asignado || "").trim() || null} where id=${d.id}`;
    await sql`update app.conteo_plan set asignado=${String(b.asignado || "").trim()} where doc_id=${d.id} and wa_status is null`;
    return {};
  }
  if (op === "cc_cancelar") {
    await admin();
    const d = await doc(b.id);
    await sql`update app.inv_docs set estado='cancelado', cancelled_at=now() where id=${d.id}`;
    await sql`update app.conteo_plan set estado='cancelado' where doc_id=${d.id}`;
    return {};
  }
  if (op === "cc_sec_get") {
    const { s, d } = await sec(b.id);
    const L = await sql`select x.id, x.product_id, x.from_sub, x.sistema::float sistema, x.esperado::float esperado, x.contado::float contado, x.buscar, x.otra_loc, x.otra_sub, x.otra_qty::float otra_qty, x.extras, lo.name otra_bodega, p.sku, p.name nombre, v.img, (select array_agg(m.old_sku order by m.old_sku) from app.product_merges m where m.new_product_id=x.product_id and m.label_pending) unificados
      , (select coalesce(array_agg(b.barcode order by b.line_num), '{}') from app.product_barcodes b where b.product_id=x.product_id) barcodes
      from app.inv_doc_lines x join app.products p on p.id=x.product_id left join app.locations lo on lo.id=x.otra_loc left join app.v_inventario_portal v on v."productId"=x.product_id where x.seccion_id=${s.id} order by x.from_sub, p.sku`;
    const mv = s.iniciado_at ? await sql`select x.id, coalesce(sum(m.delta),0)::float d from app.inv_doc_lines x join app.stock_local_moves m on m.product_id=x.product_id and m.location_id=${d.location_id} and m.sublocation=x.from_sub and m.status<>'anulado' and m.at>=${s.iniciado_at} and (${s.cerrado_at}::timestamptz is null or m.at<=${s.cerrado_at}) where x.seccion_id=${s.id} group by 1` : [];
    const M = Object.fromEntries(mv.map((x)=>[
        x.id,
        x.d
      ]));
    L.forEach((l)=>{
      l.mov = M[l.id] || 0;
    });
    const bodegas = await sql`select id, name from app.locations where coalesce(is_active,true) order by (id=${d.location_id}) desc, name`;
    const subs = (await sql`select code s from app.sublocations where coalesce(is_active,true) union select distinct sublocation from app.stock_levels where sublocation<>'' and quantity<>0 order by 1 limit 3000`).map((x)=>x.s);
    return {
      bodegas,
      subs,
      seccion: {
        id: s.id,
        zona: s.zona,
        prefijos: s.prefijos,
        estado: s.estado,
        iniciado_at: s.iniciado_at,
        iniciado_por: s.iniciado_por,
        cerrado_at: s.cerrado_at,
        aprobado_at: s.aprobado_at,
        aprobado_por: s.aprobado_por,
        ajuste_id: s.ajuste_id,
        revision_nota: s.revision_nota
      },
      doc: {
        id: d.id,
        number: d.number,
        asignado_a: d.asignado_a,
        estado: d.estado,
        bodega: d.bodega
      },
      lineas: L,
      cruces_aqui: await sql`select x.id, p.sku, p.name nombre, x.from_sub, z.nombre zona, x.otra_sub, x.otra_qty::float otra_qty, x.buscar from app.inv_doc_lines x join app.conteo_secciones cs on cs.id=x.seccion_id join app.conteo_zonas z on z.id=cs.zona_id join app.products p on p.id=x.product_id where cs.doc_id=${d.id} and x.seccion_id<>${s.id} and x.otra_sub is not null and exists (select 1 from unnest(${s.prefijos}::text[]) pfx where (pfx='=' and coalesce(x.otra_sub,'')='') or (pfx<>'=' and upper(x.otra_sub) like upper(pfx)||'%'))`,
      admin: await esAdmin()
    };
  }
  if (op === "cc_sec_iniciar") {
    const { s, d } = await sec(b.id);
    if (d.estado !== "borrador") throw new Error("El conteo general no está abierto");
    if (s.estado !== "pendiente") return {
      ya: true
    };
    await sql.begin(async (t)=>{
      // snapshot AHORA (stock vivo): lo vendido/movido antes de este momento ya está reflejado
      const R = await t`select s.product_id, s.sublocation, sum(s.quantity)::float q from app.stock_levels s where s.location_id=${d.location_id} and s.serial=''
        and exists (select 1 from unnest(${s.prefijos}::text[]) p where (p='=' and coalesce(s.sublocation,'')='') or (p<>'=' and s.sublocation like p||'%')) group by 1,2 having sum(s.quantity)<>0 order by 2,1 limit 1500`;
      const [mx] = await t`select coalesce(max(line_num),0) n from app.inv_doc_lines where doc_id=${d.id}`;
      let n = mx.n;
      for (const r of R){
        const [ya] = await t`select id from app.inv_doc_lines where seccion_id=${s.id} and product_id=${r.product_id} and upper(trim(coalesce(from_sub,'')))=upper(trim(coalesce(${r.sublocation},'')))`;
        if (ya) {
          await t`update app.inv_doc_lines set sistema=${r.q}, buscar=case when otra_qty is not null and otra_qty < ${r.q} then true else buscar end where id=${ya.id}`;
          continue;
        }
        await t`insert into app.inv_doc_lines ${t({
          doc_id: d.id,
          seccion_id: s.id,
          line_num: ++n,
          product_id: r.product_id,
          from_sub: r.sublocation,
          sistema: r.q
        })}`;
      }
      await t`update app.conteo_secciones set estado='en_conteo', iniciado_at=now(), iniciado_por=${actor} where id=${s.id} and estado='pendiente'`;
    });
    return {};
  }
  if (op === "cc_sec_guardar") {
    const { s, d } = await sec(b.id);
    if (s.estado !== "en_conteo") throw new Error("La sección no está en conteo");
    if (b.cruzar) {
      if (!b.permisos || b.permisos.hallazgo !== true) throw new Error("Tu usuario no puede cruzar un producto encontrado en otra estantería.");
      if ((b.lineas || []).length || b.agregar) throw new Error("El cruce no se mezcla con otras cantidades.");
      const cz = b.cruzar || {};
      const pid = U(cz.product_id);
      if (!pid) throw new Error("Producto requerido");
      const dest = normDest(cz.sub);
      if (!destOkForma(dest)) throw new Error("La ubicación no tiene un formato válido.");
      if (!enPref(s.prefijos, dest)) throw new Error("La estantería real tiene que ser de este bloque.");
      const qty = Number(cz.qty);
      if (!(qty > 0)) throw new Error("La cantidad encontrada tiene que ser mayor a 0.");
      const serialsIn = Array.isArray(cz.serials) ? cz.serials.map((x)=>String(x || "").trim()).filter(Boolean) : [];
      return await sql.begin(async (t)=>{
        const [prod] = await t`select id from app.products where id=${pid} and coalesce(is_active,true)`;
        if (!prod) throw new Error("Ese código no está en el catálogo. No se creó un producto.");
        let lineaId = U(cz.linea_id);
        if (!lineaId && cz.preparar && U(cz.preparar.seccion_id)) {
          const [ex] = await t`select id from app.inv_doc_lines where seccion_id=${U(cz.preparar.seccion_id)} and product_id=${pid} and from_sub=${SUB(cz.preparar.from_sub)}`;
          if (ex) lineaId = ex.id;
        }
        const escribir = async (ln, sistema)=>{
          if (SUB(ln.from_sub) === dest) throw new Error("Esa estantería es la misma donde ya figuraba.");
          if (!(sistema > 0)) throw new Error("No hay cantidad registrada para cruzar.");
          if (qty > sistema + 1e-9) throw new Error("No se cruza más de lo que figuraba.");
          const chosen = resolverSeries(await serialesDe(t, pid, d.location_id, ln.from_sub), serialsIn, qty);
          const completo = Math.abs(qty - sistema) < 1e-9;
          const extras = extrasHallazgo(ln.extras, chosen, s.id);
          const prevSer = (ln.extras || []).map((e)=>e && e.serial).filter(Boolean).sort().join("|");
          const mismo = ln.otra_sub && SUB(ln.otra_sub) === dest && Number(ln.otra_qty) === qty && !!ln.buscar === !completo && prevSer === chosen.slice().sort().join("|");
          if (!mismo) {
            await t`update app.inv_doc_lines set otra_loc=${d.location_id}, otra_sub=${dest}, otra_qty=${qty}, buscar=${!completo}, extras=${t.json(extras)} where id=${ln.id} and contado is null`;
            await t`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'conteo_hallazgo', 'inv_doc_lines', ${String(ln.id)}, ${t.json({
              doc: d.id,
              desde: ln.from_sub,
              hacia: dest,
              qty,
              preparado: ln.estado === "pendiente",
              aplica_stock: false
            })})`;
          }
          return {
            cruzado: true,
            preparado: ln.estado !== "en_conteo",
            linea_id: ln.id,
            buscar_sigue: !completo,
            aplica_stock: false,
            ya: !!mismo
          };
        };
        if (lineaId) {
          const [ln] = await t`select x.id, x.product_id, x.from_sub, x.sistema::float sistema, x.contado, x.buscar, x.otra_sub, x.otra_qty::float otra_qty, x.extras, cs.estado, cs.doc_id from app.inv_doc_lines x join app.conteo_secciones cs on cs.id=x.seccion_id where x.id=${lineaId} for update of x`;
          if (!ln || ln.doc_id !== d.id || ln.product_id !== pid) throw new Error("Esa línea no es de este conteo.");
          if (ln.estado !== "en_conteo" && ln.estado !== "pendiente") throw new Error("La sección de origen ya no se puede preparar.");
          if (ln.contado != null) throw new Error("Esa estantería ya tiene cantidad contada. No se cruza encima.");
          if (ln.otra_sub && SUB(ln.otra_sub) !== dest) throw new Error("Esa línea ya tiene otro lugar. No se pisa.");
          return escribir(ln, Number(ln.sistema) || 0);
        }
        const sinSubFlag = !!(cz.preparar && cz.preparar.sin_sub === true);
        let fromSub = SUB(cz.preparar && cz.preparar.from_sub);
        let secId = U(cz.preparar && cz.preparar.seccion_id);
        let os = null;
        if (secId) {
          const [row] = await t`select cs.id, cs.estado, cs.doc_id, z.prefijos, z.location_id from app.conteo_secciones cs join app.conteo_zonas z on z.id=cs.zona_id where cs.id=${secId} for update`;
          os = row || null;
          if (!os || os.doc_id !== d.id) throw new Error("Esa sección no es de este conteo.");
        }
        if (sinSubFlag) {
          if (fromSub) throw new Error("El origen sin sububicación no lleva otra estantería.");
          fromSub = "";
          if (!os) {
            const rows = await t`select cs.id, cs.estado, cs.doc_id, z.prefijos, z.location_id from app.conteo_secciones cs join app.conteo_zonas z on z.id=cs.zona_id where cs.doc_id=${d.id} for update of cs`;
            const match = rows.filter((z)=>enPref(z.prefijos, ""));
            if (match.length !== 1) throw new Error("No encontré la sección Sin sububicación de este conteo.");
            os = match[0];
            secId = os.id;
          }
        } else if (!fromSub) {
          if (os && enPref(os.prefijos, "")) fromSub = "";
          else throw new Error("Elige la estantería donde figura. No se eligió sola.");
        }
        const sinSub = fromSub === "";
        if (!secId || !os || os.doc_id !== d.id) throw new Error("Esa sección no es de este conteo.");
        if (os.estado !== "pendiente" && os.estado !== "en_conteo") throw new Error("La sección de origen ya no se puede preparar.");
        if (!enPref(os.prefijos, fromSub)) throw new Error("Esa estantería no pertenece a la sección de origen.");
        if (os.location_id && os.location_id !== d.location_id) throw new Error("Esa existencia está en otra bodega. No se mueve el stock desde aquí.");
        const [st] = await t`select coalesce(sum(quantity),0)::float q, min(sublocation) sub from app.stock_levels where product_id=${pid} and location_id=${d.location_id} and upper(trim(coalesce(sublocation,'')))=${fromSub} and serial=''`;
        const sistema = Number(st.q) || 0;
        const fromReal = sinSub ? "" : st.sub != null && String(st.sub) !== "" ? String(st.sub) : fromSub;
        if (!(sistema > 0)) throw new Error("Ahí no hay existencia registrada.");
        if (qty > sistema + 1e-9) throw new Error("No se cruza más de lo que figuraba.");
        const chosen = resolverSeries(await serialesDe(t, pid, d.location_id, fromSub), serialsIn, qty);
        const completo = Math.abs(qty - sistema) < 1e-9;
        const [dup] = await t`select id from app.inv_doc_lines where seccion_id=${secId} and product_id=${pid} and upper(trim(coalesce(from_sub,'')))=${fromSub}`;
        if (dup) {
          const [ln] = await t`select x.id, x.product_id, x.from_sub, x.sistema::float sistema, x.contado, x.buscar, x.otra_sub, x.otra_qty::float otra_qty, x.extras, cs.estado, cs.doc_id from app.inv_doc_lines x join app.conteo_secciones cs on cs.id=x.seccion_id where x.id=${dup.id} for update of x`;
          if (!ln || ln.contado != null) throw new Error("Esa estantería ya tiene cantidad contada. No se cruza encima.");
          if (ln.otra_sub && SUB(ln.otra_sub) !== dest) throw new Error("Esa línea ya tiene otro lugar. No se pisa.");
          return escribir(ln, Number(ln.sistema) || sistema);
        }
        const [mx] = await t`select coalesce(max(line_num),0)+1 n from app.inv_doc_lines where doc_id=${d.id}`;
        const [l] = await t`insert into app.inv_doc_lines ${t({
          doc_id: d.id,
          seccion_id: secId,
          line_num: mx.n,
          product_id: pid,
          from_sub: fromReal,
          sistema
        })} returning id`;
        await t`update app.inv_doc_lines set otra_loc=${d.location_id}, otra_sub=${dest}, otra_qty=${qty}, buscar=${!completo}, extras=${t.json(extrasHallazgo([], chosen, s.id))} where id=${l.id}`;
        await t`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'conteo_hallazgo', 'inv_doc_lines', ${String(l.id)}, ${t.json({
          doc: d.id,
          desde: fromReal,
          hacia: dest,
          qty,
          preparado: true,
          aplica_stock: false
        })})`;
        return {
          cruzado: true,
          preparado: true,
          linea_id: l.id,
          buscar_sigue: !completo,
          aplica_stock: false
        };
      });
    }
    for (const x of b.lineas || []){
      if (x.contado !== undefined) await sql`update app.inv_doc_lines set contado=${x.contado === "" || x.contado == null ? null : Number(x.contado)} where id=${U(x.id)} and seccion_id=${s.id}`;
      if (x.buscar !== undefined) await sql`update app.inv_doc_lines set buscar=${!!x.buscar} where id=${U(x.id)} and seccion_id=${s.id}`;
      if (Array.isArray(x.extras)) {
        const [ln] = await sql`select from_sub from app.inv_doc_lines where id=${U(x.id)} and seccion_id=${s.id}`;
        if (!ln) throw new Error("Línea no existe");
        const E = [], vis = new Set();
        for (const e of x.extras.slice(0, 20)){
          const sb = SUB(e && e.sub), q = Number(e && e.qty);
          if (!sb) throw new Error("Elige la sububicación de cada ubicación agregada");
          if (!(q >= 0)) throw new Error("Cantidad inválida en " + sb);
          if (sb === ln.from_sub) throw new Error(sb + " es la sububicación de la línea; usa la cantidad principal");
          if (vis.has(sb)) throw new Error(sb + " está repetida");
          vis.add(sb);
          const [ok] = await sql`select 1 from app.sublocations where location_id=${d.location_id} and upper(code)=${sb} and coalesce(is_active,true)`;
          if (!ok) throw new Error("La sububicación «" + sb + "» no existe en la bodega");
          E.push({
            sub: sb,
            qty: q
          });
        }
        await sql`update app.inv_doc_lines set extras=${sql.json(E)}, contado=coalesce(contado, ${E.length ? 0 : null}) where id=${U(x.id)} and seccion_id=${s.id}`;
      }
      if (x.otra === null) await sql`update app.inv_doc_lines set otra_loc=null, otra_sub=null, otra_qty=null where id=${U(x.id)} and seccion_id=${s.id}`;
      else if (x.otra) {
        const q = Number(x.otra.qty);
        if (!(q > 0)) throw new Error("Cantidad encontrada en el otro lugar debe ser mayor a 0");
        const lo = U(x.otra.loc) || d.location_id, sb = SUB(x.otra.sub);
        const [ln] = await sql`select from_sub from app.inv_doc_lines where id=${U(x.id)} and seccion_id=${s.id}`;
        if (!ln) throw new Error("Línea no existe");
        if (lo === d.location_id && sb === ln.from_sub) throw new Error("El otro lugar es igual a la sububicación de la línea");
        await sql`update app.inv_doc_lines set otra_loc=${lo}, otra_sub=${sb}, otra_qty=${q}, buscar=false, contado=coalesce(contado,0) where id=${U(x.id)} and seccion_id=${s.id}`;
      }
    }
    if (b.agregar) {
      const pid = U(b.agregar.product_id);
      if (!pid) throw new Error("Producto requerido");
      const sub = SUB(b.agregar.sublocation);
      const [ya] = await sql`select id from app.inv_doc_lines where seccion_id=${s.id} and product_id=${pid} and from_sub=${sub}`;
      if (ya) return {
        id: ya.id,
        existia: true
      };
      const [st] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where product_id=${pid} and location_id=${d.location_id} and sublocation=${sub} and serial=''`;
      const [mx] = await sql`select coalesce(max(line_num),0)+1 n from app.inv_doc_lines where doc_id=${d.id}`;
      const [l] = await sql`insert into app.inv_doc_lines ${sql({
        doc_id: d.id,
        seccion_id: s.id,
        line_num: mx.n,
        product_id: pid,
        from_sub: sub,
        sistema: st.q,
        contado: b.agregar.contado == null ? null : Number(b.agregar.contado)
      })} returning id`;
      return {
        id: l.id,
        sistema: st.q
      };
    }
    return {};
  }
  if (op === "cc_buscar") {
    const q = String(b.q || "").trim();
    if (q.length < 2) return {
      productos: []
    };
    const compacto = q.replace(/\s/g, "");
    const mcor6 = /^\d+$/.test(compacto) && compacto.length <= 6 ? "MCOR" + compacto.padStart(6, "0") : "";
    const productos = await sql`select p.id, p.sku, p.name, v.img, (select array_agg(m.old_sku order by m.old_sku) from app.product_merges m where m.new_product_id=p.id and m.label_pending) unificados, (select coalesce(array_agg(bc.barcode order by bc.line_num), '{}') from app.product_barcodes bc where bc.product_id=p.id) barcodes, (p.id=app.product_merge_resolver(${q})) por_codigo_viejo, exists (select 1 from app.product_barcodes bc where bc.product_id=p.id and (upper(bc.barcode)=upper(${q}) or ltrim(bc.barcode,'0')=ltrim(${q},'0'))) por_barcode, (${mcor6}<>'' and upper(p.sku)=upper(${mcor6})) por_mcor, exists (select 1 from app.serials sr where sr.product_id=p.id and upper(sr.serial_no)=upper(${q})) por_serie from app.products p left join app.v_inventario_portal v on v."productId"=p.id where coalesce(p.is_active,true) and (upper(p.sku)=upper(${q}) or (${mcor6}<>'' and upper(p.sku)=upper(${mcor6})) or p.id=app.product_merge_resolver(${q}) or exists (select 1 from app.product_barcodes bc where bc.product_id=p.id and (upper(bc.barcode)=upper(${q}) or ltrim(bc.barcode,'0')=ltrim(${q},'0'))) or exists (select 1 from app.serials sr where sr.product_id=p.id and upper(sr.serial_no)=upper(${q})) or app.mc_tokens_in(concat_ws(' ', p.sku, p.name, p.busca), ${q})) order by exists (select 1 from app.product_barcodes bc where bc.product_id=p.id and (upper(bc.barcode)=upper(${q}) or ltrim(bc.barcode,'0')=ltrim(${q},'0'))) desc, (${mcor6}<>'' and upper(p.sku)=upper(${mcor6})) desc, p.sku limit 15`;
    if (!b.seccion || !b.permisos || b.permisos.hallazgo !== true) return {
      productos
    };
    const { s, d } = await sec(b.seccion);
    const ids = productos.map((p)=>p.id);
    if (!ids.length) return {
      productos,
      ubicaciones: [],
      series: [],
      lineas: [],
      secciones: [],
      location_id: d.location_id
    };
    const ubicaciones = await sql`select s.product_id, s.location_id, l.name bodega, upper(trim(coalesce(s.sublocation,''))) sub, sum(s.quantity)::float qty from app.stock_levels s join app.locations l on l.id=s.location_id where s.product_id = any(${ids}::uuid[]) and s.quantity<>0 and s.serial='' group by 1,2,3,4`;
    const series = await sql`select sr.product_id, sr.serial_no, sr.status, sr.location_id, l.name bodega, upper(trim(coalesce(sr.sublocation,''))) sub from app.serials sr left join app.locations l on l.id=sr.location_id where sr.product_id = any(${ids}::uuid[]) and sr.status not in ('vendida','consumida','devuelta_proveedor','fuera')`;
    for (const sr of series){
      if (![
        "en_stock",
        "alquilada",
        "consignada"
      ].includes(sr.status)) continue;
      if (ubicaciones.some((u)=>u.product_id === sr.product_id && u.location_id === sr.location_id && u.sub === sr.sub)) continue;
      ubicaciones.push({
        product_id: sr.product_id,
        location_id: sr.location_id,
        bodega: sr.bodega || "",
        sub: sr.sub,
        qty: 1
      });
    }
    const lineas = await sql`select x.id, x.product_id, x.seccion_id, x.from_sub, x.sistema::float sistema, x.contado, x.buscar, x.otra_sub, cs.estado estado_seccion, z.nombre zona, z.location_id, coalesce((select sum(quantity) from app.stock_levels s where s.product_id=x.product_id and s.location_id=${d.location_id} and upper(trim(coalesce(s.sublocation,'')))=upper(trim(coalesce(x.from_sub,''))) and s.serial=''),0)::float qty_viva from app.inv_doc_lines x join app.conteo_secciones cs on cs.id=x.seccion_id join app.conteo_zonas z on z.id=cs.zona_id where cs.doc_id=${d.id} and x.product_id = any(${ids}::uuid[])`;
    const secciones = await sql`select cs.id, z.nombre zona, z.prefijos, cs.estado, z.location_id from app.conteo_secciones cs join app.conteo_zonas z on z.id=cs.zona_id where cs.doc_id=${d.id}`;
    return {
      productos,
      ubicaciones,
      series,
      lineas,
      secciones,
      location_id: d.location_id,
      seccion_id: s.id
    };
  }
  if (op === "cc_sec_cerrar") {
    const { s } = await sec(b.id);
    if (s.estado !== "en_conteo") throw new Error("La sección no está en conteo");
    await sql`update app.inv_doc_lines x set buscar=true where x.seccion_id=${s.id} and x.contado is null and x.otra_qty is not null and x.extras @> '[{"hallazgo":true}]'::jsonb and x.otra_qty < coalesce((select sum(quantity) from app.stock_levels s where s.product_id=x.product_id and s.location_id=${s.location_id} and upper(trim(coalesce(s.sublocation,'')))=upper(trim(coalesce(x.from_sub,''))) and s.serial=''),0)`;
    const [bq] = await sql`select count(*)::int n from app.inv_doc_lines where seccion_id=${s.id} and buscar`;
    if (bq.n) throw new Error(bq.n + " producto(s) en «Buscar después»: encuéntralos antes de terminar la sección");
    const [f] = await sql`select count(*)::int n from app.inv_doc_lines where seccion_id=${s.id} and contado is null`;
    if (f.n && !b.forzar) return {
      faltan: f.n
    };
    await sql.begin(async (t)=>{
      // esperado = snapshot + movimientos durante el conteo = stock vivo al cierre
      await t`update app.inv_doc_lines x set esperado=coalesce((select sum(quantity) from app.stock_levels s where s.product_id=x.product_id and s.location_id=${s.location_id} and upper(trim(coalesce(s.sublocation,'')))=upper(trim(coalesce(x.from_sub,''))) and s.serial=''),0) where x.seccion_id=${s.id}`;
      await t`update app.conteo_secciones set estado='en_revision', cerrado_at=now(), cerrado_por=${actor}, revision_nota=null where id=${s.id}`;
    });
    return {};
  }
  if (op === "cc_sec_devolver") {
    await admin();
    const { s } = await sec(b.id);
    if (s.estado !== "en_revision") throw new Error("La sección no está en revisión");
    await sql`update app.conteo_secciones set estado='en_conteo', cerrado_at=null, revision_nota=${String(b.nota || "") || null} where id=${s.id}`;
    await sql`update app.inv_doc_lines set esperado=null where seccion_id=${s.id}`;
    return {};
  }
  if (op === "cc_sec_aprobar") {
    await admin();
    const { s, d } = await sec(b.id);
    if (s.estado !== "en_revision") throw new Error("La sección no está en revisión");
    if ((await sql`select 1 from app.inv_doc_lines where seccion_id=${s.id} and buscar limit 1`).length) throw new Error("Hay productos pendientes de encontrar");
    const X = await sql`select x.product_id, x.from_sub, x.contado::float c, coalesce(x.esperado,x.sistema)::float e, x.otra_loc, x.otra_sub, coalesce(x.otra_qty,0)::float oq, x.extras, p.name from app.inv_doc_lines x join app.products p on p.id=x.product_id where x.seccion_id=${s.id} and (x.contado is not null or x.otra_qty is not null)`;
    // en el lugar original: lo contado allí + lo hallado en otro lugar vs esperado; luego se transfiere lo hallado al lugar real
    const L = X.map((x)=>({
        product_id: x.product_id,
        sublocation: x.from_sub,
        quantity: mcRound(((x.c || 0) + x.oq + (x.extras || []).reduce((a, y)=>a + (Number(y.qty) || 0), 0) - x.e) * 10000) / 10000,
        permitirNegativo: true
      })).filter((x)=>x.quantity !== 0);
    for (const x of X){
      const serials = (x.extras || []).map((y)=>y && y.serial).filter(Boolean);
      if (serials.length && x.oq > 0 && serials.length !== x.oq) throw new Error("Las series del hallazgo no coinciden con la cantidad a reubicar");
    }
    let aj = null;
    if (L.length) {
      aj = await stock("stk_adjust", {
        location_id: d.location_id,
        reason_id: CORRECTION,
        remarks: "Conteo " + d.number + " · " + s.zona,
        lineas: L
      }, sql, actor, LOC_PRINCIPAL);
      await sql`update app.inv_docs set conteo_id=${d.id} where id=${aj.id}`;
    }
    const M = X.filter((x)=>x.oq > 0 && x.otra_sub != null), trs = [], movs = [];
    const porLoc = {};
    for (const x of M)(porLoc[x.otra_loc || d.location_id] ||= []).push(x);
    for (const lo of Object.keys(porLoc)){
      const tr = await stock("stk_transfer", {
        from_location_id: d.location_id,
        to_location_id: lo,
        remarks: "Conteo " + d.number + " · " + s.zona + " · reubicación",
        lineas: porLoc[lo].map((x)=>{
          const serials = (x.extras || []).map((y)=>y && y.serial).filter(Boolean);
          const row = {
            product_id: x.product_id,
            quantity: x.oq,
            from_sub: x.from_sub,
            to_sub: x.otra_sub
          };
          if (serials.length) row.serials = serials;
          return row;
        })
      }, sql, actor, LOC_PRINCIPAL);
      trs.push(tr.id);
    }
    for (const x of M){
      await maestros("prod_save", {
        id: x.product_id,
        name: x.name,
        default_location_id: x.otra_loc || d.location_id,
        default_sublocation: x.otra_sub
      }, sql, actor);
      movs.push(x.product_id);
    }
    {
      const XL = [];
      for (const x of X)for (const y of x.extras || [])if (y && y.sub && Number(y.qty) > 0) XL.push({
        product_id: x.product_id,
        quantity: Number(y.qty),
        from_sub: x.from_sub,
        to_sub: y.sub
      });
      if (XL.length) {
        const tr = await stock("stk_transfer", {
          from_location_id: d.location_id,
          to_location_id: d.location_id,
          remarks: "Conteo " + d.number + " · " + s.zona + " · varias sububicaciones",
          lineas: XL
        }, sql, actor, LOC_PRINCIPAL);
        trs.push(tr.id);
      }
    }
    if (trs.length) await sql`update app.conteo_secciones set transfer_ids=${trs}::uuid[] where id=${s.id}`;
    await sql`update app.conteo_secciones set estado='aprobada', aprobado_at=now(), aprobado_por=${actor}, ajuste_id=${aj?.id || null} where id=${s.id}`;
    const [p] = await sql`select count(*) filter (where estado<>'aprobada')::int n from app.conteo_secciones where doc_id=${d.id}`;
    if (!p.n) await sql`update app.inv_docs set estado='completado', completed_at=now() where id=${d.id}`;
    return {
      ajuste: aj,
      transferencias: trs,
      reubicados: movs.length,
      conteo_completo: !p.n,
      nota: aj || trs.length ? null : "Sin diferencias: no se generó ajuste"
    };
  }
  throw new Error("Operación de conteo no válida");
}
