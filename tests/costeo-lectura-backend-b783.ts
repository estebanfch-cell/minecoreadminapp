// b783: pruebas del lector de Costeo sin red. Extrae el código del parche guardado en el repo.
import assert from "node:assert/strict";
import { leerDoc, iaJson } from "../edge-patches/costeo-lectura-b783/leerdoc.ts";

const original = globalThis.fetch;
let calls = 0;
const response = (obj: any, stop_reason = "end_turn") => new Response(JSON.stringify({
  content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }],
  stop_reason, usage: { input_tokens: 1, output_tokens: 1 }
}), { status: 200 });
Deno.env.set("ANTHROPIC_API_KEY", "test-only");
Deno.env.delete("ASISTENTE_MODEL");
const doc = { tipo: "packing", proveedor: "Proveedor Demo", numero: "TEST-1", lineas: [
  { codigo_proveedor: "A", descripcion: "Producto demo", cantidad: 2, valor_u: null, total: null }
] };
try {
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1 ? response(doc, "max_tokens") : response(doc);
  }) as any;
  const r = await leerDoc(new Uint8Array([1,2,3]), "auto", "extraer", false);
  assert.equal(calls, 2);
  assert.equal(r.px.lineas.length, 1);

  calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({}), { status: 200 });
  }) as any;
  const expired = await iaJson([], 100);
  assert.equal(expired.j, null);

  calls = 0;
  globalThis.fetch = (async (_u: any, o: any) => {
    calls++;
    return { ok: true, status: 200, json: () => new Promise((_resolve, reject) => {
      o.signal.addEventListener("abort", () => reject(new Error("aborted")));
    }) };
  }) as any;
  const t = await leerDoc(new Uint8Array([1]), "auto", "extraer", false, Date.now() + 30);
  assert.equal(t.px, null);
  assert.match(t.info.ia_error, /tiempo máximo/);
  assert.equal(calls, 1, "un timeout total no inicia más lecturas");
  console.log("OK costeo lectura backend b783");
} finally {
  globalThis.fetch = original;
}
