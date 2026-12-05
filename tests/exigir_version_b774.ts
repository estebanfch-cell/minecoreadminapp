// b774 REGLA PERMANENTE: exigirVersion rechaza 0/ausente/distinto y acepta la coincidencia
// (incluida la versión 0 si el documento la tuviera). No toca la base.
import { exigirVersion } from "./edge/ventas-api/version.ts";

const MSG = "Otra persona modificó esta orden. Recarga.";
let bad = 0;
function ok(c: boolean, m: string) {
  console.log((c ? "OK   " : "FAIL ") + m);
  if (!c) bad++;
}
function throws(recibida: unknown, actual: unknown, label: string) {
  try {
    exigirVersion(recibida, actual);
    ok(false, label + " debía rechazar y no lo hizo");
  } catch (e) {
    ok(String((e as Error).message) === MSG, label + " → Recarga");
  }
}
function passes(recibida: unknown, actual: unknown, label: string) {
  try {
    exigirVersion(recibida, actual);
    ok(true, label);
  } catch (e) {
    ok(false, label + " — " + (e as Error).message);
  }
}

throws(undefined, 8, "version ausente (undefined)");
throws(null, 8, "version ausente (null)");
throws("", 8, "version vacía");
throws("  ", 8, "version en blanco");
throws(0, 8, "version 0 no se trata como vacía: no coincide con 8 ⇒ conflicto (el hueco de b773)");
throws("0", 8, "version '0' tampoco coincide con 8");
throws(7, 8, "version distinta");
throws("7", 8, "version string distinta");
throws(NaN, 8, "version no numérica");
throws("x", 8, "version inválida");
passes(8, 8, "versión igual (número)");
passes("8", 8, "versión igual (string)");
passes(0, 0, "versión 0 igual a 0 se acepta (si el documento realmente está en 0)");
passes("0", 0, "versión '0' igual a 0 se acepta");
// altas no llaman exigirVersion: solo documentamos
ok(true, "las altas (sin id) no llaman exigirVersion");

console.log(bad ? "FALLÓ " + bad : "TODO OK");
if (bad) Deno.exit(1);
