// b361-corte: interruptor central de inFlow. Sin la marca todo sigue igual.
import postgres from "npm:postgres@3.4.4";
let _sql = null, _at = 0, _off = false;
export async function inflowApagado() {
  if (Deno.env.get("INFLOW_OFF") === "1") return true;
  if (Date.now() - _at < 60000) return _off;
  try {
    _sql ??= postgres(String(Deno.env.get("SUPABASE_DB_URL") || "").replace(/:5432\//, ":6543/"), {
      prepare: false,
      max: 1,
      idle_timeout: 5,
      connect_timeout: 10
    });
    const r = await _sql`select 1 from app.corte_inflow where clave='inflow_apagado' limit 1`;
    _off = r.length > 0;
    _at = Date.now();
  } catch (_) {}
  return _off;
}
// b550: lectura sincrónica (se calienta al inicio de cada request)
export function inflowOffSync() {
  return Deno.env.get("INFLOW_OFF") === "1" || _off;
}
export const INFLOW_APAGADO_MSG = "Desde el 30/10/2026 Minecore es el único sistema: esta acción ya no aplica.";
