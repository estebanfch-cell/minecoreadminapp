import { mcRound } from './round.ts';
// plo.ts — Purchase Local Order (PLO, EFCH 15/10): facturas recibidas sin OC real, código MCOR-PLO-######. Módulo SEPARADO: sin vínculo a OV ni a OC/inventario. Supabase es el original (no va a inFlow).
// Tablas: app.plo, app.plo_pagos (trigger recalcula pagado/saldo/estado_pago; ±0.05 cierra), app.clasif_reglas_ruc, vista app.plo_adjuntos (doc_attachments tipo 'plo').
// Ops de agente (SECRE, x-agent-token): ag_get{tipo:'plo'}, ag_plo_crear, ag_plo_pago (incl. Retención), ag_plo_clasificar (aprende regla RUC), ag_plo_listar; alias ag_gasto_*.
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const ESTADOS = [
  "gasto",
  "inventario",
  "descartado",
  "por_clasificar"
];
export function numSRI(x, campo = "factura") {
  const s = String(x ?? "").trim();
  const m = s.match(/^(\d{1,3})\s*-\s*(\d{1,3})\s*-\s*(\d{1,9})$/) || s.match(/^(\d{3})(\d{3})(\d{9})$/);
  if (!m) throw new Error(`${campo} inválido «${s}»: debe ser 002-056-000000310`);
  return `${m[1].padStart(3, "0")}-${m[2].padStart(3, "0")}-${m[3].padStart(9, "0")}`;
}
const ruc13 = (x)=>{
  const s = String(x || "").replace(/\D/g, "");
  if (!/^\d{10}(\d{3})?$/.test(s)) throw new Error("RUC/cédula inválido");
  return s;
};
async function findGasto(sql, b) {
  const id = U(b.id || b.plo_id || b.gasto_id);
  if (id) {
    const [g] = await sql`select * from app.plo where id=${id}::uuid`;
    return g;
  }
  if (b.codigo) {
    const [g] = await sql`select * from app.plo where codigo=${String(b.codigo).trim().toUpperCase()}`;
    return g;
  }
  if (b.ruc && b.factura) {
    const [g] = await sql`select * from app.plo where proveedor_ruc=${ruc13(b.ruc)} and numero_factura=${numSRI(b.factura)}`;
    return g;
  }
  throw new Error("Indica id, codigo (MCOR-PLO-…) o ruc + factura");
}
export async function detallePLO(sql, id) {
  const [g] = await sql`select g.*, g.fecha::text fecha_txt, p.order_number po_numero, c.clave_acceso sri_clave, c.estado sri_estado
    from app.plo g left join app.purchase_orders p on p.id=g.purchase_order_id left join app.sri_comprobantes c on c.id=g.sri_comprobante_id where g.id=${id}`;
  if (!g) return null;
  const pagos = await sql`select id, fecha::text fecha, metodo, monto::float monto, referencia, banco, ret_numero, ret_codigo, ret_impuesto, ret_porcentaje::float ret_porcentaje, ret_base::float ret_base, origen, notas, created_by from app.plo_pagos where plo_id=${id} order by fecha, id`;
  const adjuntos = await sql`select id, nombre, mime, bytes, created_at from app.plo_adjuntos where plo_id=${id} order by id`;
  const num = (k)=>g[k] == null ? null : Number(g[k]);
  return {
    tipo: "plo",
    id: g.id,
    doc: g.codigo || g.proveedor_ruc + " " + g.numero_factura,
    proveedor: g.proveedor_nombre,
    ruc: g.proveedor_ruc,
    factura: g.numero_factura,
    fecha: g.fecha ? String(g.fecha_txt) : null,
    autorizacion: g.autorizacion,
    base: num("base"),
    base_0: num("base_0"),
    iva: num("iva"),
    total: num("total"),
    pagado: num("pagado"),
    saldo: num("saldo"),
    estado_pago: g.estado_pago,
    clasificacion: g.estado,
    categoria: g.categoria,
    clasif_origen: g.clasif_origen,
    clasif_detalle: g.clasif_detalle,
    oc: g.po_numero,
    codigo: g.codigo,
    lineas: g.lineas,
    posible_costeo_importacion: g.posible_costeo_importacion,
    costeo_cruce: g.costeo_cruce,
    sri: g.sri_comprobante_id ? {
      id: g.sri_comprobante_id,
      estado: g.sri_estado,
      clave: g.sri_clave
    } : null,
    anulado: g.anulado,
    notas: g.notas,
    pagos,
    adjuntos
  };
}
export async function ploOp(b, sql, actor) {
  const op = String(b.op || "").replace(/^ag_gasto_/, "ag_plo_"); // ag_gasto_* = alias
  if (b.so != null && b.so !== "") throw new Error("PLO es un módulo separado: no se vincula a órdenes de venta");
  const dry = b.dry_run === true;
  if (op === "ag_get" || op === "ag_plo_get") {
    const g = await findGasto(sql, b);
    if (!g) throw new Error("PLO no existe");
    return await detallePLO(sql, g.id);
  }
  if (op === "ag_plo_listar") {
    const lim = Math.min(Number(b.limit) || 50, 300);
    const rows = await sql`select g.id, g.proveedor_nombre proveedor, g.proveedor_ruc ruc, g.numero_factura factura, g.fecha::text fecha, g.total::float total, g.saldo::float saldo, g.estado_pago, g.estado clasificacion, g.categoria, g.codigo, g.posible_costeo_importacion
      from app.plo g where not g.anulado
      and (${b.costeo === true}::boolean = false or g.posible_costeo_importacion)
      and (${b.clasificacion || null}::text is null or g.estado=${b.clasificacion || null}) and (${b.estado_pago || null}::text is null or g.estado_pago=${b.estado_pago || null}) and (${b.ruc ? String(b.ruc).replace(/\D/g, "") : null}::text is null or g.proveedor_ruc=${b.ruc ? String(b.ruc).replace(/\D/g, "") : null})
      and (${FECHA.test(b.desde || "") ? b.desde : null}::date is null or g.fecha >= ${FECHA.test(b.desde || "") ? b.desde : null}::date) and (${FECHA.test(b.hasta || "") ? b.hasta : null}::date is null or g.fecha <= ${FECHA.test(b.hasta || "") ? b.hasta : null}::date)
      order by g.fecha desc nulls last limit ${lim}`;
    return {
      doc: null,
      n: rows.length,
      plo: rows
    };
  }
  if (op === "ag_plo_crear") {
    const ruc = ruc13(b.ruc);
    const fac = numSRI(b.factura);
    const nombre = String(b.proveedor || "").trim().slice(0, 200);
    if (!FECHA.test(String(b.fecha || ""))) throw new Error("fecha debe ser AAAA-MM-DD");
    const total = r2(b.total);
    if (!(total > 0)) throw new Error("total debe ser > 0");
    const iva = r2(b.iva);
    const base0 = r2(b.base_0);
    const base = b.base == null || b.base === "" ? r2(total - iva - base0) : r2(b.base);
    if (Math.abs(base + base0 + iva - total) > 0.05 + 1e-9) throw new Error(`base ${base} + base_0 ${base0} + iva ${iva} ≠ total ${total} (±0.05)`);
    const cl = String(b.clasificacion || "gasto");
    if (!ESTADOS.includes(cl)) throw new Error("clasificacion debe ser " + ESTADOS.join("|"));
    const [ya] = await sql`select id from app.plo where proveedor_ruc=${ruc} and numero_factura=${fac}`;
    if (ya) return {
      doc: ruc + " " + fac,
      duplicado: true,
      nota: "ya existe; no se crea otra vez",
      plo: await detallePLO(sql, ya.id)
    };
    const [v] = await sql`select id, name from app.vendors where regexp_replace(coalesce(ruc,''),'\\D','','g')=${ruc} limit 1`;
    const [c] = await sql`select id, total::float total, estado, numero_autorizacion, razon_emisor from app.sri_comprobantes where direccion='RECIBIDO' and tipo='01' and regexp_replace(coalesce(ruc_emisor,''),'\\D','','g')=${ruc} and numero=${fac} limit 1`;
    const avisos = [];
    if (c?.estado === "ANULADO") throw new Error("Esa factura está ANULADA en el SRI");
    if (c && Math.abs(Number(c.total) - total) > 0.05 + 1e-9) avisos.push(`El SRI registra total ${c.total} (dif ${r2(total - c.total)})`);
    if (!c) avisos.push("Aún no aparece en comprobantes recibidos del SRI; se enlazará solo cuando llegue en el barrido diario");
    const row = {
      proveedor_ruc: ruc,
      proveedor_nombre: nombre || c?.razon_emisor || v?.name || null,
      vendor_id: v?.id || null,
      numero_factura: fac,
      fecha: b.fecha,
      autorizacion: c?.numero_autorizacion || (b.autorizacion ? String(b.autorizacion).replace(/\D/g, "") : null),
      base,
      base_0: base0,
      iva,
      total,
      categoria: b.categoria ? String(b.categoria).toLowerCase().slice(0, 60) : null,
      estado: cl,
      clasif_origen: "manual",
      clasif_detalle: "Creado por " + actor,
      lineas: sql.json(Array.isArray(b.lineas) ? b.lineas.slice(0, 500).map((l)=>({
          descripcion: String(l.descripcion || '').slice(0, 300),
          cantidad: Number(l.cantidad) || 0,
          precio_unitario: Number(l.precio_unitario) || 0,
          subtotal: l.subtotal != null ? Number(l.subtotal) : r2((Number(l.cantidad) || 0) * (Number(l.precio_unitario) || 0))
        })) : []),
      posible_costeo_importacion: b.posible_costeo_importacion === true,
      sri_comprobante_id: c?.id || null,
      vence: FECHA.test(b.vence || "") ? b.vence : null,
      notas: b.notas ? String(b.notas).slice(0, 1000) : null,
      created_by: actor,
      updated_by: actor
    };
    if (dry) return {
      doc: ruc + " " + fac,
      dry_run: true,
      crearia: row,
      avisos
    };
    const [g] = await sql`insert into app.plo ${sql(row)} returning id`;
    const gg = await detallePLO(sql, g.id);
    return {
      doc: gg?.doc,
      codigo: gg?.codigo,
      creado: true,
      avisos,
      plo: gg
    };
  }
  if (op === "ag_plo_pago") {
    const g = await findGasto(sql, b);
    if (!g) throw new Error("PLO no existe");
    if (g.anulado) throw new Error("PLO anulada");
    if (!FECHA.test(String(b.fecha || ""))) throw new Error("fecha debe ser AAAA-MM-DD");
    const monto = r2(b.monto);
    if (!(monto > 0)) throw new Error("monto debe ser > 0");
    if (monto > r2(g.saldo) + 0.05 + 1e-9) throw new Error(`monto ${monto} supera el saldo ${r2(g.saldo)} (+0.05)`);
    const metodo = /^reten/i.test(String(b.metodo || "")) || b.retencion ? "Retención" : String(b.metodo || "").trim();
    if (!metodo) throw new Error("Falta metodo");
    const avisos = [];
    let row;
    if (metodo === "Retención") {
      const rt = b.retencion || b;
      const num = numSRI(rt.numero || rt.ret_numero || b.referencia, "numero de retención");
      const codigo = String(rt.codigo || rt.ret_codigo || "").trim();
      if (!codigo) throw new Error("Falta código de retención");
      const pct = Number(rt.porcentaje ?? rt.ret_porcentaje);
      if (!(pct >= 0 && pct <= 100)) throw new Error("porcentaje inválido");
      const imp = String(rt.impuesto || (Number(codigo) <= 10 && pct >= 10 ? "IVA" : "RENTA")).toUpperCase();
      if (![
        "RENTA",
        "IVA",
        "ISD"
      ].includes(imp)) throw new Error("impuesto debe ser RENTA|IVA|ISD");
      const baseR = rt.base != null && rt.base !== "" ? r2(rt.base) : imp === "IVA" ? r2(g.iva) : r2(Number(g.base) + Number(g.base_0));
      if (Math.abs(r2(baseR * pct / 100) - monto) > 0.05 + 1e-9) avisos.push(`base ${baseR} × ${pct}% = ${r2(baseR * pct / 100)}, monto ${monto}`);
      const sri = await sql`select c.id, c.estado, d.valor::float valor, d.codigo_retencion from app.sri_comprobantes c left join app.sri_retencion_detalle d on d.comprobante_id=c.id and d.codigo_retencion=${codigo}
        where c.direccion='EMITIDO' and c.tipo='07' and c.numero=${num}`;
      if (sri.some((x)=>x.estado === "ANULADO")) throw new Error("Retención " + num + " está ANULADA en el SRI: no se aplica");
      const s0 = sri.find((x)=>x.valor != null);
      if (s0 && Math.abs(s0.valor - monto) > 0.05 + 1e-9) avisos.push(`SRI registra ${s0.valor} para código ${codigo}`);
      if (!sri.length) avisos.push("Retención aún no aparece en el SRI (se valida en el barrido diario)");
      const dup = await sql`select id from app.plo_pagos where plo_id=${g.id} and metodo='Retención' and ret_numero=${num} and ret_codigo=${codigo} and coalesce(ret_impuesto,'')=${imp}`;
      if (dup.length) return {
        doc: g.codigo || g.proveedor_ruc + " " + g.numero_factura,
        duplicado: true,
        nota: "esa retención ya está aplicada",
        plo: await detallePLO(sql, g.id)
      };
      row = {
        plo_id: g.id,
        fecha: b.fecha,
        metodo,
        monto,
        referencia: num,
        ret_numero: num,
        ret_codigo: codigo,
        ret_impuesto: imp,
        ret_porcentaje: pct,
        ret_base: baseR,
        sri_comprobante_id: sri[0]?.id || null,
        origen: "agente",
        notas: b.nota || null,
        created_by: actor
      };
    } else {
      for (const k of [
        "referencia",
        "confirmado_por"
      ])if (!String(b[k] || "").trim()) throw new Error("Falta " + k);
      const ref = String(b.referencia).trim();
      const dup = await sql`select id from app.plo_pagos where plo_id=${g.id} and metodo=${metodo} and referencia=${ref}`;
      if (dup.length) throw new Error("Ya existe un pago con esa referencia");
      row = {
        plo_id: g.id,
        fecha: b.fecha,
        metodo,
        monto,
        referencia: ref,
        banco: b.banco || null,
        cuenta: b.cuenta || null,
        origen: "agente",
        notas: `${b.nota ? b.nota + " · " : ""}confirmado por ${b.confirmado_por}`,
        created_by: actor
      };
    }
    if (dry) return {
      doc: g.codigo || g.proveedor_ruc + " " + g.numero_factura,
      dry_run: true,
      registraria: row,
      saldo_despues: r2(Number(g.saldo) - monto),
      avisos
    };
    await sql`insert into app.plo_pagos ${sql(row)}`;
    return {
      doc: g.codigo || g.proveedor_ruc + " " + g.numero_factura,
      registrado: true,
      avisos,
      plo: await detallePLO(sql, g.id)
    };
  }
  if (op === "ag_plo_clasificar") {
    const g = await findGasto(sql, b);
    if (!g) throw new Error("PLO no existe");
    const cl = String(b.clasificacion || b.estado || "");
    if (!ESTADOS.includes(cl)) throw new Error("clasificacion debe ser " + ESTADOS.join("|"));
    const cat = b.categoria != null ? String(b.categoria).toLowerCase().slice(0, 60) || null : g.categoria;
    let po = null;
    if (b.oc) {
      [po] = await sql`select id, order_number from app.purchase_orders where id::text=${String(b.oc)} or trim(order_number)=${String(b.oc).trim()} or trim(order_number)=${"MCOR-PO-" + String(b.oc).replace(/\D/g, "").padStart(6, "0")} limit 1`;
      if (!po) throw new Error("OC no existe: " + b.oc);
    }
    const regla = b.guardar_regla !== false && cl !== "por_clasificar";
    if (dry) return {
      doc: g.codigo || g.proveedor_ruc + " " + g.numero_factura,
      dry_run: true,
      clasificacion: cl,
      categoria: cat,
      oc: po?.order_number,
      regla_ruc: regla
    };
    await sql`update app.plo set estado=${cl}, categoria=${cat}, purchase_order_id=${po ? po.id : cl === "inventario" ? g.purchase_order_id : null},
      clasif_origen='manual', clasif_detalle=${"Clasificado por " + actor + (b.nota ? ": " + String(b.nota).slice(0, 200) : "")}, updated_by=${actor}, updated_at=now() where id=${g.id}`;
    if (regla) await sql`insert into app.clasif_reglas_ruc(ruc,nombre,tipo,categoria,origen,veces,updated_by) values (${g.proveedor_ruc},${g.proveedor_nombre},${cl},${cat},'aprendida',1,${actor})
      on conflict (ruc) do update set tipo=excluded.tipo, categoria=excluded.categoria, nombre=excluded.nombre, veces=app.clasif_reglas_ruc.veces+1, updated_by=excluded.updated_by, updated_at=now()`;
    // aplica la regla a otras facturas del mismo RUC aún por clasificar
    const otras = regla ? await sql`update app.plo set estado=${cl}, categoria=${cat}, clasif_origen='regla', clasif_detalle=${"Regla RUC " + g.proveedor_ruc}, updated_at=now() where proveedor_ruc=${g.proveedor_ruc} and estado='por_clasificar' and id<>${g.id} returning id` : [];
    return {
      doc: g.codigo || g.proveedor_ruc + " " + g.numero_factura,
      clasificado: true,
      regla_guardada: regla,
      otras_reclasificadas: otras.length,
      plo: await detallePLO(sql, g.id)
    };
  }
  throw new Error("Operación PLO no reconocida: " + op);
}
