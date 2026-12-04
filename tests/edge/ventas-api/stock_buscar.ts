// stock_buscar.ts — b719 t2117u: búsqueda del picker de transferencia (stock en origen + destino / bodega principal).
// v467 t2212u/t2213u MD-48: el stock de origen incluye cantidades serializadas; stk_series
// lista las series disponibles en el origen y, si hay mapeo en app.antenas, el nombre de la antena
// (nickname) y si está en línea. No inventa nombres. Filtro opcional por cliente en subs/antenas.
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const SUB = (x)=>String(x || "").trim().toUpperCase();
const STK_EDIT = "~stk.e.editar=1";
const STOP = new Set([
  "S",
  "SA",
  "CIA",
  "LTDA",
  "ECUADOR",
  "DRILLING",
  "DEL",
  "LOS",
  "LAS",
  "THE",
  "AND",
  "DE",
  "LA"
]);
const BLOCKED = new Set([
  "vendida",
  "consumida",
  "devuelta_proveedor",
  "fuera",
  "en_transferencia"
]);
export async function puedeStkBuscar(sql, actor) {
  const [u] = await sql`select rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${String(actor || "")}) limit 1`;
  if (!u || u.activo === false || u.rol === "cliente" || u.rol === "proveedor") return false;
  const m = Array.isArray(u.modulos) ? u.modulos.map(String) : [];
  return m.includes(STK_EDIT);
}
/* Tokens significativos del nombre de cliente (misma idea que subCli del portal). */ export function cliTokens(name) {
  const raw = String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  return raw.split(/[^A-Z0-9]+/).filter((w)=>w.length > 2 && !STOP.has(w)).slice(0, 6);
}
/* Si el origen es consignación y hay sububicación de cliente, la etiqueta y el stock son de esa sub (ej. CONSIGNACIÓN KLUANE). */ export function stkOrigenLabel(locName, fromSub) {
  const loc = String(locName || "").trim();
  const sub = String(fromSub || "").trim();
  if (sub && /consig/i.test(loc)) return sub;
  return loc;
}
/* Empareja stock_levels.serial con app.antenas.kit / .serial / serial-kit (V3). Identificador fijo, nunca interpolado desde el cliente. */ export function ANTENA_ON(sql, ident = "sl.serial") {
  const expr = ident === "s.serial_no" ? sql`s.serial_no` : sql`sl.serial`;
  return sql`
  a.activo is true and coalesce(a.prueba,false) is not true and (
    upper(trim(${expr})) = upper(trim(a.kit))
    or (coalesce(trim(a.serial),'') <> '' and upper(trim(${expr})) = upper(trim(a.serial)))
    or (coalesce(trim(a.serial),'') <> '' and upper(trim(${expr})) = upper(trim(a.serial) || '-' || trim(a.kit)))
  )`;
}
function cliStockFilter(sql, tokens) {
  if (!tokens.length) return sql``;
  let acc = sql``;
  for(let i = 0; i < tokens.length; i++){
    const t = tokens[i];
    const part = sql`(upper(trim(sl.sublocation)) like ${"%" + t + "%"} or upper(trim(coalesce(a.cliente,''))) like ${"%" + t + "%"})`;
    acc = i === 0 ? part : sql`${acc} or ${part}`;
  }
  return sql`and (${acc})`;
}
/* b719 t2117u: catálogo del picker de transferencia con stock en origen (y sub de consignación del cliente) + bodega principal / destino. */ export async function stkBuscar(sql, b, actor, LOC_PRINCIPAL) {
  if (!await puedeStkBuscar(sql, actor)) throw new Error("«Editar transferencia abierta» está apagado para tu usuario. El interruptor está en Usuarios.");
  const fromLoc = U(b.from_location_id);
  if (!fromLoc) throw new Error("Falta bodega origen");
  const toLoc = U(b.to_location_id);
  const bp = U(LOC_PRINCIPAL);
  const fromSub = SUB(b.from_sub);
  const toSub = SUB(b.to_sub);
  const solo = !!b.solo_origen;
  const tokens = fromSub ? [] : cliTokens(b.cliente);
  const words = String(b.q || "").trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length && !solo) return {
    ok: true,
    items: []
  };
  const [fromBod] = await sql`select id, name from app.locations where id=${fromLoc}::uuid`;
  if (!fromBod) throw new Error("Bodega origen no existe");
  const destBod = toLoc ? (await sql`select id, name from app.locations where id=${toLoc}::uuid`)[0] : null;
  const bpBod = bp ? (await sql`select id, name from app.locations where id=${bp}::uuid`)[0] : null;
  const origenLabel = stkOrigenLabel(fromBod.name, fromSub);
  const destLabel = destBod ? destBod.name : "";
  const bpLabel = bpBod ? bpBod.name : "BODEGA PRINCIPAL";
  const qtxt = words.join(" ");
  const hasQ = words.length > 0;
  const origFilter = fromSub ? sql`and upper(trim(sl.sublocation))=${fromSub}` : sql``;
  const destFilter = toSub ? sql`and upper(trim(sl.sublocation))=${toSub}` : sql``;
  const cliFilt = cliStockFilter(sql, tokens);
  const qLike = hasQ ? "%" + qtxt.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "") + "%" : "";
  /* t2212u: el stock de origen suma todas las filas de stock_levels, incluidas las de serial <> ''. */ const origJoin = sql`left join lateral (
      select coalesce(sum(sl.quantity),0)::float q,
             count(*) filter (where trim(coalesce(sl.serial,'')) <> '' and sl.quantity>0)::int seriales
      from app.stock_levels sl
      left join app.antenas a on ${ANTENA_ON(sql)}
      where sl.product_id=p.id and sl.location_id=${fromLoc}::uuid
        ${origFilter}
        ${cliFilt}
    ) orig on true`;
  const joinQ = hasQ ? sql`left join app.mc_prod_buscar(${qtxt}) sq on sq.id=p.id` : sql``;
  const antQ = hasQ ? sql`or exists (
      select 1 from app.stock_levels sl
      left join app.antenas a on ${ANTENA_ON(sql)}
      where sl.product_id=p.id and sl.location_id=${fromLoc}::uuid and sl.quantity>0
        ${origFilter}
        ${cliFilt}
        and (
          upper(translate(trim(coalesce(sl.serial,'')),'áéíóúüñ','ÁÉÍÓÚÜÑ')) like ${qLike}
          or upper(translate(trim(coalesce(a.nickname,'')),'áéíóúüñ','ÁÉÍÓÚÜÑ')) like ${qLike}
          or upper(translate(trim(coalesce(a.kit,'')),'áéíóúüñ','ÁÉÍÓÚÜÑ')) like ${qLike}
          or upper(translate(trim(coalesce(a.serial,'')),'áéíóúüñ','ÁÉÍÓÚÜÑ')) like ${qLike}
          or upper(translate(trim(coalesce(a.proyecto,'')),'áéíóúüñ','ÁÉÍÓÚÜÑ')) like ${qLike}
        )
    )` : sql``;
  const soloW = solo ? sql`and coalesce(orig.q,0)>0` : sql``;
  const orderQ = hasQ ? sql`coalesce(sq.score,0) desc,` : sql``;
  const destJoin = toLoc ? sql`left join lateral (
        select sum(sl.quantity)::float q
        from app.stock_levels sl
        where sl.product_id=p.id and sl.location_id=${toLoc}::uuid
          ${destFilter}
      ) dest on true` : sql`left join lateral (select 0::float q) dest on true`;
  const bpJoin = bp ? sql`left join lateral (
        select sum(sl.quantity)::float q
        from app.stock_levels sl
        where sl.product_id=p.id and sl.location_id=${bp}::uuid
      ) bpq on true` : sql`left join lateral (select 0::float q) bpq on true`;
  const rows = await sql`
    select p.id, p.sku, p.name,
      coalesce(p.track_serials,false) as track_serials,
      coalesce(v.img,'') as img,
      coalesce(orig.q,0)::float as stock_origen,
      coalesce(orig.seriales,0)::int as seriales_origen,
      coalesce(osub.sub, ${fromSub}) as from_sub,
      ${origenLabel}::text as origen_label,
      coalesce(dest.q,0)::float as stock_destino,
      ${destLabel}::text as dest_label,
      coalesce(bpq.q,0)::float as stock_bp,
      ${bpLabel}::text as bp_label
    from app.products p
    ${joinQ}
    left join app.v_inventario_portal v on v.sku=p.sku
    ${origJoin}
    left join lateral (
      select sl.sublocation as sub
      from app.stock_levels sl
      left join app.antenas a on ${ANTENA_ON(sql)}
      where sl.product_id=p.id and sl.location_id=${fromLoc}::uuid
        and sl.quantity>0
        ${origFilter}
        ${cliFilt}
      group by sl.sublocation
      order by sum(sl.quantity) desc
      limit 1
    ) osub on true
    ${destJoin}
    ${bpJoin}
    where coalesce(p.is_active,true)
      and coalesce(p.item_type,'')<>'service'
      ${hasQ ? sql`and (sq.id is not null ${antQ})` : sql``}
      ${soloW}
    order by ${orderQ} coalesce(orig.q,0) desc, p.sku
    limit 60
  `;
  return {
    ok: true,
    items: rows
  };
}
export async function stkSeries(sql, b, actor) {
  if (!await puedeStkBuscar(sql, actor)) throw new Error("«Editar transferencia abierta» está apagado para tu usuario. El interruptor está en Usuarios.");
  const fromLoc = U(b.from_location_id);
  const pid = U(b.product_id);
  if (!fromLoc) throw new Error("Falta bodega origen");
  if (!pid) throw new Error("Falta producto");
  const fromSub = SUB(b.from_sub);
  const tokens = fromSub ? [] : cliTokens(b.cliente);
  const origFilter = fromSub ? sql`and upper(trim(sl.sublocation))=${fromSub}` : sql``;
  const cliFilt = cliStockFilter(sql, tokens);
  const rows = await sql`
    select sl.serial,
      sl.sublocation as from_sub,
      sl.quantity::float as quantity,
      s.status as status,
      a.nickname as antena,
      a.kit as kit,
      a.serial as antena_serial,
      a.cliente as antena_cliente,
      a.proyecto as proyecto,
      a.en_linea as en_linea,
      a.estado as estado
    from app.stock_levels sl
    left join app.serials s
      on s.product_id=sl.product_id
     and s.serial_no=sl.serial
    left join app.antenas a on ${ANTENA_ON(sql)}
    where sl.product_id=${pid}::uuid
      and sl.location_id=${fromLoc}::uuid
      and sl.quantity>0
      and trim(coalesce(sl.serial,''))<>''
      ${origFilter}
      ${cliFilt}
    order by sl.sublocation, sl.serial
  `;
  const usable = rows.filter((r)=>!BLOCKED.has(String(r.status || "")));
  const tok = tokens;
  usable.sort((a, c)=>{
    const am = tok.some((t)=>String(a.from_sub || "").toUpperCase().includes(t) || String(a.antena_cliente || "").toUpperCase().includes(t)) ? 0 : 1;
    const cm = tok.some((t)=>String(c.from_sub || "").toUpperCase().includes(t) || String(c.antena_cliente || "").toUpperCase().includes(t)) ? 0 : 1;
    if (am !== cm) return am - cm;
    const ae = a.en_linea === true || /en línea/i.test(String(a.estado || "")) ? 0 : 1;
    const ce = c.en_linea === true || /en línea/i.test(String(c.estado || "")) ? 0 : 1;
    if (ae !== ce) return ae - ce;
    const su = String(a.from_sub || "").localeCompare(String(c.from_sub || ""), "es");
    if (su) return su;
    return String(a.serial || "").localeCompare(String(c.serial || ""), "es");
  });
  return {
    ok: true,
    series: usable.map((r)=>({
        serial: r.serial,
        from_sub: r.from_sub || "",
        quantity: r.quantity,
        status: r.status || "",
        antena: r.antena || null,
        kit: r.kit || null,
        en_linea: r.en_linea === true || /en línea/i.test(String(r.estado || "")),
        estado: r.estado || null,
        cliente: r.antena_cliente || null,
        proyecto: r.proyecto || null
      }))
  };
}
