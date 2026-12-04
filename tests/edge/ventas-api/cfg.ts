// cfg.ts — b290: Configuración (catálogos propios en Supabase + numeración de transacciones).
// Lectura: op prod_catalogos con cfg:true. Escritura: op prod_save con cfg:{tabla, fila} (solo administración: permisos.costos).
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const T = (x, n = 120)=>{
  const s = String(x ?? "").trim();
  return s ? s.slice(0, n) : null;
};
const I = (x)=>x === "" || x == null || isNaN(Number(x)) ? null : Math.round(Number(x));
export async function cfg(op, b, sql, actor) {
  if (op === "prod_catalogos") {
    const c = b.cfg || {};
    if (c.bodega) return {
      sububicaciones: await sql`select s.id, s.code, s.pasillo, s.estante, s.nivel, coalesce(s.is_active,true) is_active,
        (select coalesce(sum(x.quantity),0)::float from app.stock_levels x where x.location_id=s.location_id and x.sublocation=s.code) stock
      from app.sublocations s where s.location_id=${U(c.bodega)} order by s.code`
    };
    return {
      terminos: await sql`select id, name, days_due, coalesce(is_active,true) is_active, (select count(*)::int from app.customers c where c.payment_terms_id=t.id) usos from app.payment_terms t order by days_due nulls first, name`,
      metodos: await sql`select id, name, is_active from app.payment_methods order by name`,
      transportes: await sql`select id, name, is_active from app.carriers order by name`,
      motivos: await sql`select id, name, is_active, is_internal, inflow_id is not null en_inflow from app.adjustment_reasons order by name`,
      bodegas: await sql`select l.id, l.name, coalesce(l.is_active,true) is_active, l.is_default, l.inflow_id is not null en_inflow, (select count(*)::int from app.sublocations s where s.location_id=l.id) subs from app.locations l order by l.name`,
      categorias: await sql`select c.id, c.name, c.parent_id, c.is_active, c.inflow_id is not null en_inflow, (select count(*)::int from app.products p where p.category_id=c.id) productos from app.categories c order by c.name`,
      uoms: await sql`select code, name, is_default, is_active from app.uoms order by code`,
      impuestos: await sql`select id, name, rate::float rate, is_default, is_active from app.tax_schemes order by rate`,
      numeracion: await sql`select n.*, app.doc_preview(n.tipo) proximo, app.doc_num_max(n.tipo,n.prefijo,n.sufijo) ultimo from app.doc_numbering n order by orden`,
      campos: await sql`select entity, slot, label, field_type, options, is_active, origen, column_name, orden, categorias /* b360 */ from app.custom_field_defs order by entity, coalesce(orden,99), (regexp_replace(slot,'[^0-9]','','g'))::int`,
      general: {
        markup: (await sql`select markup_pct::float m, name from app.price_lists where is_default and coalesce(is_active,true) limit 1`)[0] || null,
        costeo: {
          comision: 100,
          isd_rate: 0.05,
          isd_base: "cif",
          iva_rate: 0.15,
          tol_precio_pct: 0.5,
          tol_precio_abs: 0.01,
          alerta_salto_pct: 15,
          ...(await sql`select v from app.settings where k='costeo_cfg'`)[0]?.v || {}
        },
        lote_proximo: (await sql`select ultimo+1 n from app.contadores where clave='lote_mcor06'`.catch(()=>[]))[0]?.n ?? null
      },
      ajustes: Object.fromEntries((await sql`select k, v from app.settings`).map((r)=>[
          r.k,
          r.v
        ]))
    };
  }
  // ---- escritura ----
  if (!b.permisos?.costos) throw new Error("Solo administración puede cambiar la configuración");
  const { tabla } = b.cfg || {};
  const f = b.cfg?.fila || {};
  const act = f.is_active !== false;
  const nom = (n = 80)=>{
    const s = T(f.name, n);
    if (!s) throw new Error("El nombre es obligatorio");
    return s;
  };
  const up = (s)=>s ? s.toUpperCase() : s;
  const dupe = async (t, col, v, idc, id)=>{
    const r = await sql.unsafe(`select 1 from app.${t} where lower(trim(${col}))=lower(trim($1)) and ${idc}::text is distinct from $2 limit 1`, [
      v,
      id == null ? null : String(id)
    ]);
    if (r.length) throw new Error("Ya existe «" + v + "»");
  };
  let out;
  if (tabla === "campos") {
    const ENT = [
      "salesOrder",
      "purchaseOrder",
      "customer",
      "vendor",
      "product",
      "stockTransfer"
    ];
    const ent = String(f.entity || "");
    if (!ENT.includes(ent)) throw new Error("Entidad inválida");
    const label = String(f.label || "").trim().slice(0, 60);
    if (!label) throw new Error("Pon un nombre");
    const ty = [
      "text",
      "number",
      "date",
      "dropdown",
      "checkbox"
    ].includes(f.field_type) ? f.field_type : "text";
    const opts = ty === "dropdown" ? [
      ...new Set((Array.isArray(f.options) ? f.options : String(f.options || "").split(/[\n,]/)).map((x)=>String(x).trim()).filter(Boolean))
    ].slice(0, 100) : null;
    let slot = String(f.slot || "");
    if (!slot) {
      const used = new Set((await sql`select slot from app.custom_field_defs where entity=${ent}`).map((x)=>x.slot));
      for(let i = 1; i <= 10; i++)if (!used.has("custom" + i)) {
        slot = "custom" + i;
        break;
      }
      if (!slot) throw new Error("Ya hay 10 campos en esta entidad (límite)");
      await sql`insert into app.custom_field_defs(entity, slot, label, field_type, is_active, options, origen, orden, updated_at, updated_by) values (${ent}, ${slot}, ${label}, ${ty}, ${f.is_active !== false}, ${opts ? sql.json(opts) : null}, 'minecore', ${Number(f.orden) || null}, now(), ${actor})`;
    } else {
      const [d] = await sql`select * from app.custom_field_defs where entity=${ent} and slot=${slot}`;
      if (!d) throw new Error("Campo no existe");
      if (d.origen !== "minecore" && ty !== d.field_type) throw new Error("El tipo de un campo histórico no se cambia aquí");
      await sql`update app.custom_field_defs set label=${label}, field_type=${ty}, options=${opts ? sql.json(opts) : d.options}, is_active=${f.is_active !== false}, orden=${Number(f.orden) || null}, updated_at=now(), updated_by=${actor} where entity=${ent} and slot=${slot}`;
    }
    if (Array.isArray(f.categorias)) {
      const cs = f.categorias.map((x)=>String(x)).filter((x)=>/^[0-9a-f-]{36}$/i.test(x));
      await sql`update app.custom_field_defs set categorias=${cs.length ? cs : null}::uuid[] where entity=${ent} and slot=${slot}`;
    }
    await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'campo_def', 'custom_field_defs', ${ent + "." + slot}, ${sql.json({
      label,
      field_type: ty,
      options: opts,
      is_active: f.is_active !== false
    })})`;
    return {
      ok: true,
      slot
    };
  }
  if (tabla === "markup") {
    const mk = Number(f.markup);
    if (!isFinite(mk) || mk < 0 || mk > 1000) throw new Error("Markup inválido");
    const [ant] = await sql`select markup_pct::float m from app.price_lists where is_default limit 1`;
    let [pl] = await sql`select id from app.price_lists where coalesce(is_active,true) and markup_pct=${mk} order by (source='inflow') desc, name limit 1`;
    if (!pl) [pl] = await sql`insert into app.price_lists(id,name,markup_pct,is_default,is_active,source) values (gen_random_uuid(), ${"PVP " + mk + "%"}, ${mk}, false, true, 'minecore') returning id`;
    await sql.begin(async (t)=>{
      await t`update app.price_lists set is_default=false where is_default and id<>${pl.id}`;
      await t`update app.price_lists set is_default=true where id=${pl.id}`;
    });
    await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'markup_default', 'price_lists', ${pl.id}, ${sql.json({
      antes: ant?.m ?? null,
      despues: mk
    })})`;
    return {
      guardado: {
        markup: mk,
        margen: Math.round(mk / (100 + mk) * 1000) / 10
      }
    };
  }
  if (tabla === "costeo_cfg") {
    const n = (x, lo, hi)=>{
      const v = Number(x);
      if (!isFinite(v) || v < lo || v > hi) throw new Error("Valor fuera de rango");
      return v;
    };
    const v = {
      comision: n(f.comision, 0, 100000),
      isd_rate: n(f.isd_rate, 0, 1),
      isd_base: f.isd_base === "fob" ? "fob" : "cif",
      iva_rate: n(f.iva_rate, 0, 1),
      tol_precio_pct: n(f.tol_precio_pct, 0, 100),
      tol_precio_abs: n(f.tol_precio_abs, 0, 1000),
      alerta_salto_pct: n(f.alerta_salto_pct, 0, 1000)
    };
    await sql`insert into app.settings(k,v,updated_at,updated_by) values ('costeo_cfg', ${sql.json(v)}, now(), ${actor}) on conflict (k) do update set v=excluded.v, updated_at=now(), updated_by=excluded.updated_by`;
    await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'costeo_cfg', 'settings', 'costeo_cfg', ${sql.json(v)})`;
    return {
      guardado: v
    };
  }
  if (tabla === "email_tpl") {
    const doc = String(f.doc || "");
    if (!/^(ov|cot|oc|factura|recibo|estado_cuenta)$/.test(doc)) throw new Error("Documento de plantilla inválido");
    const as = String(f.asunto || "").slice(0, 300), cu = String(f.cuerpo || "").slice(0, 8000);
    if (!as.trim() || !cu.trim()) throw new Error("Asunto y cuerpo son obligatorios");
    const [cur] = await sql`select v from app.settings where k='email_tpl'`;
    const v = {
      ...cur?.v || {},
      [doc]: {
        asunto: as,
        cuerpo: cu,
        updated_by: actor,
        updated_at: new Date().toISOString()
      }
    };
    await sql`insert into app.settings(k,v,updated_at,updated_by) values ('email_tpl', ${sql.json(v)}, now(), ${actor}) on conflict (k) do update set v=excluded.v, updated_at=now(), updated_by=excluded.updated_by`;
    await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'email_tpl', 'settings', ${doc}, ${sql.json({
      asunto: as
    })})`;
    return {
      ok: true,
      tpls: v
    };
  }
  if (tabla === "cierre") {
    const d = f.fecha ? String(f.fecha).slice(0, 10) : null;
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error("Fecha inválida");
    const nd = f.dias === "" || f.dias == null ? null : Math.floor(Number(f.dias));
    if (nd != null && !(nd >= 1 && nd <= 3650)) throw new Error("Días inválidos (1–3650)");
    await sql`insert into app.settings(k,v,updated_at,updated_by) values ('cierre_dias', ${nd != null ? sql.json(nd) : null}, now(), ${actor}) on conflict (k) do update set v=excluded.v, updated_at=now(), updated_by=excluded.updated_by`;
    await sql`insert into app.settings(k,v,updated_at,updated_by) values ('cierre_hasta', ${d ? sql.json(d) : null}, now(), ${actor}) on conflict (k) do update set v=excluded.v, updated_at=now(), updated_by=excluded.updated_by`;
    await sql`insert into app.audit_log(actor, accion, tabla, ref_id, detalle) values (${actor}, 'cierre', 'settings', 'cierre', ${sql.json({
      cierre_hasta: d,
      cierre_dias: nd
    })})`;
    return {
      ok: true,
      cierre_hasta: d
    };
  }
  if (tabla === "terminos") {
    const name = nom();
    const d = I(f.days_due);
    if (d == null || d < 0 || d > 730) throw new Error("Días entre 0 y 730");
    const id = U(f.id);
    await dupe("payment_terms", "name", name, "id", id);
    out = id ? (await sql`update app.payment_terms set name=${name}, days_due=${d}, is_active=${act}, updated_at=now() where id=${id} returning id`)[0] : (await sql`insert into app.payment_terms(name,days_due,is_active,updated_at) values (${name},${d},${act},now()) returning id`)[0];
  } else if (tabla === "metodos" || tabla === "transportes") {
    const t = tabla === "metodos" ? "payment_methods" : "carriers";
    const name = up(nom());
    const id = I(f.id);
    await dupe(t, "name", name, "id", id);
    out = id ? (await sql.unsafe(`update app.${t} set name=$1, is_active=$2, updated_at=now(), updated_by=$3 where id=$4 returning id`, [
      name,
      act,
      actor,
      id
    ]))[0] : (await sql.unsafe(`insert into app.${t}(name,is_active,updated_by) values ($1,$2,$3) returning id`, [
      name,
      act,
      actor
    ]))[0];
  } else if (tabla === "motivos") {
    const name = nom();
    const id = U(f.id);
    await dupe("adjustment_reasons", "name", name, "id", id);
    if (id) {
      const [r] = await sql`select is_internal from app.adjustment_reasons where id=${id}`;
      if (r?.is_internal && !act) throw new Error("Es un motivo del sistema, no se puede desactivar");
    }
    out = id ? (await sql`update app.adjustment_reasons set name=${name}, is_active=${act}, updated_at=now(), updated_by=${actor} where id=${id} returning id`)[0] : (await sql`insert into app.adjustment_reasons(name,is_active,updated_by) values (${name},${act},${actor}) returning id`)[0];
  } else if (tabla === "bodegas") {
    const name = up(nom());
    const id = U(f.id);
    await dupe("locations", "name", name, "id", id);
    if (id && !act) {
      const [s] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where location_id=${id}`;
      if (s.q > 0.0001) throw new Error("La bodega tiene stock (" + s.q + "); muévelo antes de desactivarla");
    }
    out = id ? (await sql`update app.locations set name=${name}, is_active=${act}, updated_at=now() where id=${id} returning id`)[0] : (await sql`insert into app.locations(name,is_active,is_default,updated_at) values (${name},${act},false,now()) returning id`)[0];
  } else if (tabla === "sububicaciones") {
    const loc = U(f.location_id);
    if (!loc) throw new Error("Falta la bodega");
    const code = up(T(f.code, 60));
    if (!code) throw new Error("El código es obligatorio");
    const id = I(f.id);
    const [d] = await sql`select 1 from app.sublocations where location_id=${loc} and upper(code)=${code} and id is distinct from ${id}::bigint`;
    if (d) throw new Error("Ya existe «" + code + "» en esa bodega");
    if (id) {
      const [o] = await sql`select code from app.sublocations where id=${id}`;
      const [s] = await sql`select coalesce(sum(quantity),0)::float q from app.stock_levels where location_id=${loc} and sublocation=${o?.code}`;
      if (s.q > 0.0001 && (o?.code !== code || !act)) throw new Error("La sububicación tiene stock (" + s.q + "); no se puede renombrar ni desactivar");
    }
    const v = {
      location_id: loc,
      code,
      pasillo: T(f.pasillo, 20),
      estante: T(f.estante, 20),
      nivel: T(f.nivel, 20),
      is_active: act
    };
    out = id ? (await sql`update app.sublocations set ${sql(v)} where id=${id} returning id`)[0] : (await sql`insert into app.sublocations ${sql(v)} returning id`)[0];
  } else if (tabla === "categorias") {
    const name = nom();
    const id = U(f.id);
    const par = U(f.parent_id);
    if (par && par === id) throw new Error("Una categoría no puede ser su propio padre");
    if (id && par) {
      const [cy] = await sql`with recursive a as (select id, parent_id from app.categories where id=${par} union select c.id, c.parent_id from app.categories c join a on c.id=a.parent_id) select 1 from a where id=${id}`;
      if (cy) throw new Error("Eso crearía un ciclo de categorías");
    }
    await dupe("categories", "name", name, "id", id);
    out = id ? (await sql`update app.categories set name=${name}, parent_id=${par}, is_active=${act}, updated_at=now() where id=${id} returning id`)[0] : (await sql`insert into app.categories(name,parent_id,is_active,is_default,updated_at) values (${name},${par},${act},false,now()) returning id`)[0];
  } else if (tabla === "uoms") {
    const code = T(f.code, 20);
    if (!code) throw new Error("El código es obligatorio");
    const orig = T(f.orig, 20);
    if (orig && orig !== code) throw new Error("El código no se puede cambiar (lo usan los productos); crea otra unidad");
    if (orig) out = (await sql`update app.uoms set name=${T(f.name, 60)}, is_active=${act} where code=${orig} returning code`)[0];
    else {
      await dupe("uoms", "code", code, "code", null);
      out = (await sql`insert into app.uoms(code,name,is_default,is_active) values (${code},${T(f.name, 60)},false,${act}) returning code`)[0];
    }
  } else if (tabla === "impuestos") {
    const name = nom(40);
    const r = Number(f.rate);
    if (!(r >= 0 && r <= 100)) throw new Error("Tasa entre 0 y 100");
    const id = I(f.id);
    await dupe("tax_schemes", "name", name, "id", id);
    const def = f.is_default === true;
    if (def && !act) throw new Error("El predeterminado debe estar activo");
    await sql.begin(async (t)=>{
      if (def) await t`update app.tax_schemes set is_default=false where is_default and id is distinct from ${id}::bigint`;
      out = id ? (await t`update app.tax_schemes set name=${name}, rate=${r}, is_active=${act}, is_default=${def}, updated_at=now(), updated_by=${actor} where id=${id} returning id`)[0] : (await t`insert into app.tax_schemes(name,rate,is_active,is_default,updated_by) values (${name},${r},${act},${def},${actor}) returning id`)[0];
    });
  } else if (tabla === "numeracion") {
    const tipo = String(f.tipo || "");
    const [c] = await sql`select * from app.doc_numbering where tipo=${tipo}`;
    if (!c) throw new Error("Tipo desconocido");
    const pre = c.bloquear_prefijo ? c.prefijo : String(f.prefijo ?? c.prefijo).trim();
    const suf = String(f.sufijo ?? c.sufijo).trim();
    const dig = I(f.digitos) ?? c.digitos;
    const sig = I(f.siguiente) ?? c.siguiente;
    if (!pre || pre.length > 20 || suf.length > 20 || /\s/.test(pre + suf)) throw new Error("Prefijo/sufijo inválido (sin espacios, máx. 20)");
    if (/\d$/.test(pre) || /^\d/.test(suf)) throw new Error("El prefijo no puede terminar en número ni el sufijo empezar con número");
    if (!(dig >= 3 && dig <= 10)) throw new Error("Dígitos entre 3 y 10");
    if (!(sig >= 1 && sig < 10 ** dig)) throw new Error("Siguiente número fuera de rango");
    const mx = (await sql`select app.doc_num_max(${tipo},${pre},${suf}) n`)[0].n;
    if (sig <= mx) throw new Error("Ya existe el número " + mx + " con ese formato; el siguiente debe ser mayor que " + mx);
    await sql`update app.doc_numbering set prefijo=${pre}, sufijo=${suf}, digitos=${dig}, siguiente=${sig}, updated_at=now(), updated_by=${actor} where tipo=${tipo}`;
    out = (await sql`select tipo, app.doc_preview(tipo) proximo from app.doc_numbering where tipo=${tipo}`)[0];
  } else throw new Error("Tabla de configuración desconocida");
  return {
    ok: true,
    guardado: out
  };
}
