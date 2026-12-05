// b774 REGLA PERMANENTE: al editar un documento existente la versión es obligatoria.
// `if (o.version && …)` trata 0, "" o ausente como vacío y se salta el chequeo de conflicto
// (b773: un test con version:0 escribió el encabezado de MCOR-SO-001333).
// Si falta o no coincide ⇒ error «Recarga», sin escribir. Las altas (sin id) no la exigen.
export function exigirVersion(recibida, actual, que = "esta orden") {
  const tiene = recibida !== null && recibida !== undefined && String(recibida).trim() !== "";
  const v = Number(recibida);
  if (!tiene || !Number.isFinite(v) || Number(actual) !== v) {
    throw new Error("Otra persona modificó " + que + ". Recarga.");
  }
}
