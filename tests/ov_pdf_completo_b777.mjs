/**
 * b777 MD-56: selección de piezas del PDF completo de OV (Recibido → factura → retención).
 *   node tests/ov_pdf_completo_b777.mjs
 * (la unión con pdf-lib se prueba en el render del box; aquí solo la lógica, sin red)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const html = readFileSync(join(root, "index.html"), "utf8");
const cut = (a, b) => { const i = html.indexOf(a); assert.ok(i >= 0, a); const j = html.indexOf(b, i); assert.ok(j > i, b); return html.slice(i, j); };
const src = cut("function mcOvCompletaOn(){", "function mcPdfLib(){");
const lib = new Function(src + "\nreturn {mcOvCompletaOn,mcOvCompletaPartes};")();
const D = (nombre, tipo, fecha, mime = "application/pdf") => ({ src: "mc", url: "https://x/" + nombre, nombre, tipo, fecha, mime });

test("switch apagado sin token; cliente nunca", () => {
  globalThis.MCPtoks = (m) => String(m || "").split(",").map((x) => x.trim()).filter(Boolean);
  globalThis.getProfile = () => ({ rol: "admin", modulos: "dashboard" });
  assert.equal(lib.mcOvCompletaOn(), false);
  globalThis.getProfile = () => ({ rol: "admin", modulos: "~ov.e.pdf_completo=1" });
  assert.equal(lib.mcOvCompletaOn(), true);
  globalThis.getProfile = () => ({ rol: "cliente", modulos: "~ov.e.pdf_completo=1" });
  assert.equal(lib.mcOvCompletaOn(), false);
});

test("elige la factura del N° SRI de la OV (no otra guardada), el último Recibido y solo retenciones PDF", () => {
  const L = [
    D("FAC-1358.pdf", "Factura", "2026-12-03"), D("FAC-1360.pdf", "Factura", "2026-12-04"),
    D("Recibido MCOR-SO-X.pdf", "Acta de entrega y recepción", "2026-12-04T10"), D("Recibido MCOR-SO-X.pdf", "Acta de entrega y recepción", "2026-12-05"),
    D("RET-001-001-000000073.pdf", "Retención", "2026-12-06"), D("RET-001-001-000000073.xml", "Retención", "2026-12-06", "text/xml"),
    { src: "gen", kind: "so", tipo: "Orden de venta", nombre: "Orden de venta MCOR-SO-X.pdf" },
  ];
  const P = lib.mcOvCompletaPartes(L, "001-001-000001360");
  assert.equal(P.factura.nombre, "FAC-1360.pdf");
  assert.equal(P.recibido.fecha, "2026-12-05");
  assert.deepEqual(P.retenciones.map((x) => x.nombre), ["RET-001-001-000000073.pdf"]);
});

test("sin factura que coincida no se adjunta otra; faltantes se omiten", () => {
  const P = lib.mcOvCompletaPartes([D("FAC-1358.pdf", "Factura", "2026-12-03")], "001-001-000001360");
  assert.equal(P.factura, null);
  assert.equal(P.recibido, null);
  assert.equal(P.retenciones.length, 0);
});

test("clave de acceso SRI (49 dígitos) en el nombre", () => {
  const clave = "04122026" + "01" + "1792000000001" + "1" + "001001" + "000001360" + "12345678" + "1" + "1";
  assert.equal(clave.length, 49);
  const P = lib.mcOvCompletaPartes([D(clave + ".pdf", "Factura", "2026-12-04")], "001-001-000001360");
  assert.ok(P.factura);
});
