// b313: N° de factura SRI SIEMPRE como 001-001-000001262 (establecimiento-punto-secuencial de 9 dígitos).
// Acepta «FAC-1262», «1262», «001-001-1262», « 001-001-000001262 » y devuelve el formato completo. Lanza error si no se puede interpretar.
export function normSRI(x) {
  const s = String(x ?? "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{3})\s*-\s*(\d{3})\s*-\s*(\d{1,9})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3].padStart(9, "0")}`;
  m = s.match(/^(?:FAC(?:TURA)?\s*[-#:Nº°.]*\s*)?(\d{1,9})$/i);
  if (m) return `001-001-${m[1].padStart(9, "0")}`;
  throw new Error(`N° de factura SRI inválido «${s}»: debe ser 001-001-000001262 (o solo el secuencial, p. ej. 1262)`);
}
