// t2129u/t2131u EFCH: «Utilidad real» e «Inventario comprado sin vender» en el Dashboard, desde la contabilidad de Migo
// (app.migo_pyg_mensual, cargada con /workspace/migo-utilidad/tools/cargar_migo_pyg.py). Solo lectura.
// Interruptor por usuario ~dash.e.utilidad_real=1 (apagado por defecto para todos; también admin). No lee inFlow.
// Cruce: ventas netas Migo (4.1.x) vs facturado del sistema con la MISMA regla del Dashboard (dash.ts facturado()).
// Inventario: kárdex del sistema app.stock_moves al costo (recibido − despachado ± ajustes) + estimado del panel de Migo.
export const MIGO_PERM = "~dash.e.utilidad_real=1";
const TZ = "America/Guayaquil";
const r2 = (n)=>Math.round((Number(n) || 0) * 100) / 100;
export async function migoPuede(sql, actor) {
  if (!actor) return false;
  const [u] = await sql`select modulos, coalesce(activo,true) activo, rol from app.portal_users where lower(nombre)=lower(${String(actor)}) limit 1`;
  return !!u && u.activo !== false && u.rol !== "cliente" && u.rol !== "proveedor" && (u.modulos || []).includes(MIGO_PERM);
}
export async function migo(op, b, sql, actor) {
  if (op !== "migo_pyg") return null;
  if (!await migoPuede(sql, actor)) return {
    ok: false,
    error: "«Utilidad real» está apagado para tu usuario. Pide acceso al administrador."
  };
  const anios = (await sql`select distinct anio from app.migo_pyg_mensual order by anio desc`).map((x)=>Number(x.anio));
  if (!anios.length) return {
    ok: true,
    vacio: true,
    anios: []
  };
  const anio = anios.includes(Number(b.anio)) ? Number(b.anio) : anios[0];
  const d0 = `${anio}-01-01`, d1 = `${anio}-12-31`;
  const excl = new Set(String(Deno.env.get("CFO_EXCLUIR_OV") || "").split(",").map((x)=>x.trim()).filter(Boolean));
  const [cuentas, [carga], ovs, inv, [ini], val] = await Promise.all([
    sql`select mes, cuenta_codigo cod, cuenta_nombre nom, grupo, monto::float monto from app.migo_pyg_mensual where anio=${anio} order by cuenta_codigo, mes`,
    sql`select id, archivo, cargado_en, meses, panel_ingresos::float panel_ingresos, panel_egresos::float panel_egresos, panel_fecha::text panel_fecha, costo::float costo, gastos::float gastos
        from app.migo_pyg_cargas where anio=${anio} order by id desc limit 1`,
    // misma base que dash.ts cargar()/facturado(): no anuladas, no cotización, facturadas (o con N° SRI externo), sin Minecore ni CFO_EXCLUIR_OV, subtotal ≠ 0
    sql`select s.order_number ov, coalesce(c.name,'') cliente, coalesce(s.subtotal,0)::float sub, coalesce(s.is_invoiced,false) fact,
        coalesce(nullif(i.numero_sri,''), nullif(s.factura_sri,''), s.custom_fields->>'custom1', '') nfact,
        coalesce(i.invoiced_date, (s.invoiced_date at time zone ${TZ})::date)::text ffact, left(s.paid_date::text,10) fpago,
        (s.order_date at time zone ${TZ})::date::text fecha, coalesce(cg.cogs,0)::float costo
      from app.sales_orders s left join app.customers c on c.id=s.customer_id left join app.so_invoices i on i.sales_order_id=s.id
        left join app.v_so_cogs_final cg on cg.order_number=s.order_number
      where not coalesce(s.is_cancelled,false) and not s.is_quote`,
    sql`select extract(month from m.at at time zone ${TZ})::int mes,
        coalesce(sum(m.total_cost) filter (where m.doc_type='po_receive'),0)::float recibido,
        coalesce(-sum(m.total_cost) filter (where m.doc_type='so_pick'),0)::float despachado,
        coalesce(sum(m.total_cost) filter (where m.doc_type='so_restock'),0)::float devuelto,
        coalesce(sum(m.total_cost) filter (where m.doc_type not in ('po_receive','so_pick','so_restock')),0)::float otros,
        coalesce(sum(m.total_cost),0)::float neto
      from app.stock_moves m where (m.at at time zone ${TZ})::date between ${d0}::date and ${d1}::date group by 1 order by 1`,
    sql`select coalesce(sum(total_cost),0)::float v from app.stock_moves where (at at time zone ${TZ})::date < ${d0}::date`,
    sql`select coalesce(sum(valor),0)::float v from app.v_inventory_valuation`
  ]);
  const sis = {};
  for (const o of ovs){
    let fact = !!o.fact, ff = o.ffact;
    if (!fact && /^\d{3}-\d{3}-\d{5,}$/.test(o.nfact || "")) {
      fact = true;
      ff = ff || o.fpago || o.fecha;
    }
    if (!fact || !ff || ff < d0 || ff > d1) continue;
    if (/minecore/i.test(o.cliente) || excl.has(o.ov) || !(Math.abs(o.sub) > 0.004)) continue;
    const m = +String(ff).slice(5, 7);
    const x = sis[m] ??= {
      sub: 0,
      n: 0,
      costo: 0
    };
    x.sub += o.sub;
    x.n++;
    x.costo += o.costo;
  }
  const sistema = Object.keys(sis).map((k)=>({
      mes: +k,
      facturado: r2(sis[+k].sub),
      facturas: sis[+k].n,
      costo: r2(sis[+k].costo)
    })).sort((a, b2)=>a.mes - b2.mes);
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  return {
    ok: true,
    anio,
    anios,
    cuentas: cuentas.map((c)=>({
        mes: c.mes,
        cod: c.cod,
        nom: c.nom,
        grupo: c.grupo,
        monto: r2(c.monto)
      })),
    carga: carga ? {
      id: Number(carga.id),
      archivo: carga.archivo,
      cargado_en: carga.cargado_en,
      meses: carga.meses,
      panel: carga.panel_egresos !== null ? {
        ingresos: carga.panel_ingresos,
        egresos: carga.panel_egresos,
        fecha: carga.panel_fecha
      } : null
    } : null,
    sistema,
    inventario: {
      meses: inv.map((x)=>({
          mes: x.mes,
          recibido: r2(x.recibido),
          despachado: r2(x.despachado),
          devuelto: r2(x.devuelto),
          otros: r2(x.otros),
          neto: r2(x.neto)
        })),
      inicio_anio: r2(ini.v),
      valuacion_actual: r2(val[0]?.v),
      hoy,
      fuente: "kárdex del sistema (app.stock_moves) al costo con importación"
    }
  };
}
