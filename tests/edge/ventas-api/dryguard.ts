// r545 (EFCH 27/10) Regla permanente: dry_run:true NUNCA escribe. Guard común para todas las ops ag_* (agente SECRE y buzón de bots).
// Toda op ag_* debe estar en una de estas listas; si no está, con dry_run se rechaza ANTES de tocar nada (fail-closed).
// No se usa transacción+rollback porque varias ops escriben por d.self (otra invocación HTTP de ventas-api), costeo-api o inFlow,
// que una transacción local no cubre; por eso cada op con escritura corta antes de la primera escritura.
export const isDry = (b)=>b?.dry_run === true || b?.dry_run === "true" || b?.dry_run === 1;
// Solo lectura (no escriben nada de negocio; en dry tampoco auditoría).
export const DRY_LECTURA = new Set([
  "ag_get",
  "ag_plo_get",
  "ag_gasto_get",
  "ag_plo_listar",
  "ag_gasto_listar",
  "ag_ant_list",
  "ag_ant_sol_list",
  "ag_ant_sol_get",
  "ag_wa_outbox_list",
  "ag_inbox_list",
  "ag_banco_movimientos",
  "ag_banco_match"
]);
// Simulación propia verificada (calcula y devuelve sin escribir).
export const DRY_SIMULA = new Set([
  "ag_pago",
  "ag_prov_pago",
  "ag_banco_marcar_aplicado",
  "ag_banco_importar",
  "ag_fac_ingest",
  "ag_revertir_pago",
  "ag_plo_crear",
  "ag_gasto_crear",
  "ag_plo_pago",
  "ag_gasto_pago",
  "ag_plo_clasificar",
  "ag_gasto_clasificar",
  "ag_registrar_existente",
  "ag_facturar"
]);
// Sin simulación: con dry_run se rechazan sin escribir.
export const DRY_NO = new Set([
  "ag_set_factura",
  "ag_adjuntar",
  "ag_adjunto_eliminar",
  "ag_inbox_reply",
  "ag_wa_outbox_mark",
  "ag_ant_sol_estado",
  "ag_ant_estado"
]);
export function dryGuard(b) {
  if (!isDry(b)) return false;
  b.dry_run = true; // normaliza "true"/1 → true para las ops que comparan === true
  const op = String(b.op || "");
  if (op === "ag_inbox_list") b.marcar_leido = false; // listar marca leídos: en dry no
  if (DRY_LECTURA.has(op) || DRY_SIMULA.has(op)) return true;
  throw new Error(`dry_run no soportado en ${op || "(sin op)"}: no se escribió nada. Envía sin dry_run solo si quieres aplicarlo.`);
}
