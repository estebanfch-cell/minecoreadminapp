function anioCosteoEcuador(fecha = new Date()) {
  return Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Guayaquil",
    year: "numeric"
  }).format(fecha));
}
function prefijoCosteo(y = anioCosteoEcuador()) {
  return "MCOR-02.3." + (y - 2021) + ".";
}
async function siguienteCodigo(sql, y = anioCosteoEcuador()) {
  const prefijo = prefijoCosteo(y);
  const patron = "MCOR-02.3." + (y - 2021) + ".%";
  const R = await sql`select codigo, estado from app.costeo_imports where codigo like ${patron} and not coalesce(prueba,false)`;
  const nums = R.filter((r)=>typeof r.codigo === "string" && r.codigo.startsWith(prefijo) && /^[0-9]+$/.test(r.codigo.slice(prefijo.length)));
  const usados = new Set(nums.map((r)=>Number(r.codigo.slice(prefijo.length))));
  let n = Math.max(0, ...nums.filter((r)=>r.estado !== "anulado").map((r)=>Number(r.codigo.slice(prefijo.length)))) + 1;
  while(usados.has(n))n++;
  return prefijo + n;
}
async function prepararCosteo(sql,b,actor1){
const op="costeo_new";
  if (op === "costeo_new") {
    const cfg = await cfgDef(sql);
    const y = anioCosteoEcuador();
    const prefijoNuevo = prefijoCosteo(y);
    let codigo = String(b.codigo || "").trim().toUpperCase();
    if (!codigo && b.prueba) throw new Error("Un costeo de prueba necesita código explícito (no usa el contador)");
    if (!codigo) {
      await sql`insert into app.contadores(clave,ultimo,descripcion) values (${"import_" + y},0,${"Importaciones " + prefijoNuevo + "N del año " + y}) on conflict do nothing`;
      codigo = await siguienteCodigo(sql, y);
      await sql`update app.contadores set ultimo=greatest(ultimo,${Number(codigo.split(".").pop())}), updated_at=now(), updated_by=${actor1} where clave=${"import_" + y}`;
    }
    /* Un portal anterior en caché puede generar el código de prueba con la serie del año anterior: se pasa a la serie actual. */
    const pruebaAnterior = b.prueba ? codigo.match(/^MCOR-02\.3\.[1-9]\d*\.0(-PRUEBA\d*)$/) : null;
    if (pruebaAnterior) codigo = prefijoNuevo + "0" + pruebaAnterior[1];
    if (!(codigo.startsWith(prefijoNuevo) && /^\d+(-PRUEBA\d*)?$/.test(codigo.slice(prefijoNuevo.length)))) throw new Error("Código debe ser " + prefijoNuevo + "N");
return {codigo};
  }
}
