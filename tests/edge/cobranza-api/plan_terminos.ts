// MD-78 — Términos y condiciones del plan de pagos. El servidor genera el texto exacto que muestra la página y guarda su SHA-256.
import { fechaEs, money, r2, sha256hex } from "./comun.ts";
import { planCfg } from "./plan_tramos.ts";

export const TC_VERSION = "plan-pagos-2026-12-31-v1";
const NL = String.fromCharCode(10);

export async function terminosPlan(d, tabla, c) {
  const P = planCfg(c);
  const e = tabla.filas[0];
  const tasas = Object.keys(tabla.tasas_mensuales || {}).sort().map((m) => m + ": " + tabla.tasas_mensuales[m] + "%").join("; ");
  let previo = 0;
  const recargos = P.plan_recargos_mora.map((t) => {
    const desde = previo + 1;
    const txt = t.hasta_dias == null ? "más de " + previo + " días: " + t.recargo_pct + "%" : desde + " a " + t.hasta_dias + " días: " + t.recargo_pct + "%";
    previo = Number(t.hasta_dias);
    return txt;
  }).join("; ");
  const interesDetalle = "Tasa anual: tasa máxima convencional publicada por el Banco Central del Ecuador para el mes de cada día (" + tasas + "; si un mes aún no está registrado se usa la última tasa conocida), más un recargo por mora según los días de atraso de cada factura (" + recargos + "). Es interés simple sobre el capital vencido, contado desde el día siguiente al vencimiento de cada factura, sin interés sobre interés (Código Civil, arts. 1575 y 2109). Minecore S.A.S. facturará estos intereses mediante nota de débito (comprobante electrónico) que hará referencia a cada factura.";
  const textoIntereses = "Acepto el cobro de intereses por mora. " + interesDetalle;
  const L = [
    "TÉRMINOS Y CONDICIONES DEL PLAN DE PAGOS",
    "Versión " + TC_VERSION,
    "Cliente: " + d.cliente + ". Acreedor: Minecore S.A.S., RUC 1793194965001.",
    "",
    "1. DEUDA INCLUIDA",
    "Saldo de capital: " + money(tabla.saldo) + ". Facturas incluidas:",
    ...d.facturas.map((f) => "- Factura " + f.factura + (f.cuota ? " (cuota " + f.cuota + ")" : "") + (f.vence ? ", vencimiento " + fechaEs(String(f.vence).slice(0, 10)) : "") + ": saldo " + money(f.saldo) + "."),
    "",
    "2. ENTRADA",
    "El cliente pagará una entrada obligatoria del " + tabla.entrada_pct + "% del capital, equivalente a " + money(e.capital) + " de capital, más " + money(e.interes) + " de intereses, es decir " + money(e.monto) + " en total, hasta el " + fechaEs(tabla.fecha_entrada) + ". La entrada se aplica primero a las facturas más antiguas.",
    "",
    "3. CUOTAS",
    "El resto se pagará en " + tabla.cuotas + " cuota" + (tabla.cuotas > 1 ? "s" : "") + (tabla.cuotas > 1 ? ", con " + tabla.intervalo_dias + " días entre una cuota y la siguiente:" : ":"),
    ...tabla.filas.filter((f) => f.tipo === "cuota").map((f) => "- Cuota " + f.n + " — " + fechaEs(f.fecha) + ": capital " + money(f.capital) + " + interés " + money(f.interes) + " = " + money(f.monto) + "."),
    "Total capital: " + money(tabla.total_capital) + ". Total interés: " + money(tabla.total_interes) + ". Total a pagar: " + money(tabla.total_a_pagar) + ".",
    ...(tabla.interes_por_factura || []).filter((x) => Number(x.interes) > 0).map((x) => "- Intereses correspondientes a la factura " + x.factura + ": " + money(r2(x.interes)) + "."),
    "",
    "4. FORMA DE PAGO",
    "Los pagos se realizarán por transferencia bancaria a la cuenta de Minecore S.A.S.: " + P.plan_cuentas_pago + ". El cliente enviará el comprobante a cobranzas@minecore.ec.",
    "",
    "5. VIGENCIA",
    "Esta solicitud queda sujeta a aprobación de Minecore S.A.S. El plan solo entra en vigencia cuando Minecore S.A.S. lo apruebe y haya recibido la entrada.",
    "",
    "6. INTERESES",
    "El cliente acepta el cobro de intereses por mora. " + interesDetalle,
    "",
    "7. INCUMPLIMIENTO",
    "Si incumple una cuota, el plan queda sin efecto, se exige el saldo total y el crédito queda bloqueado. Si el cliente no paga la entrada o incumple una cuota, el plan quedará sin efecto, Minecore S.A.S. podrá exigir de inmediato el pago del saldo total, se bloquearán el crédito y los despachos al cliente y continuará la gestión de cobranza.",
    "",
    "8. SIN NOVACIÓN",
    "Este plan no constituye novación de la deuda. Las facturas originales y las obligaciones que constan en ellas se mantienen vigentes hasta su pago total.",
    "",
    "9. DECLARACIÓN",
    "Quien acepta declara que los datos proporcionados son verdaderos y que actúa en nombre del cliente."
  ];
  const texto = L.join(NL);
  return { version: TC_VERSION, texto, texto_intereses: textoIntereses, sha256: await sha256hex(texto + NL + NL + textoIntereses) };
}

export async function validarAceptacion(b, d, tabla, c, req, ip) {
  const a = b.aceptacion && typeof b.aceptacion === "object" ? b.aceptacion : {};
  const clean = (v, n) => Array.from(String(v ?? "")).map((ch) => ch.charCodeAt(0) < 32 || ch === "<" || ch === ">" ? " " : ch).join("").replace(/\s+/g, " ").trim().slice(0, n);
  if (a.terminos !== true) return { ok: false, codigo: "aceptacion_requerida", error: "Debe aceptar los términos y condiciones del plan de pagos." };
  if (a.intereses !== true) return { ok: false, codigo: "aceptacion_requerida", error: "Debe aceptar el cobro de intereses por mora." };
  const nombre = clean(a.nombre, 120);
  const identificacion = clean(a.identificacion, 20).replace(/[\s-]/g, "");
  const cargo = clean(a.cargo, 100);
  if (nombre.length < 5 || nombre.split(" ").filter((x) => x.length >= 2).length < 2) return { ok: false, codigo: "datos_aceptacion", error: "Indique el nombre completo de quien acepta el plan." };
  if (!/^([0-9]{10}|[0-9]{13})$/.test(identificacion) || /^0+$/.test(identificacion)) return { ok: false, codigo: "datos_aceptacion", error: "Indique una cédula (10 dígitos) o un RUC (13 dígitos) válido." };
  if (cargo.length < 2) return { ok: false, codigo: "datos_aceptacion", error: "Indique el cargo de quien acepta el plan." };
  const tc = await terminosPlan(d, tabla, c);
  if (a.version !== tc.version || a.sha256 !== tc.sha256) return { ok: false, codigo: "terminos_cambiaron", error: "Los términos del plan cambiaron o no coinciden con la vista previa. Revise la vista previa actualizada y vuelva a aceptar." };
  return {
    ok: true,
    evidencia: {
      acepto_terminos: true,
      acepto_intereses: true,
      nombre,
      identificacion,
      cargo,
      email: clean(b.email, 160),
      fecha_hora: new Date().toISOString(),
      ip: String(ip || "").slice(0, 100),
      user_agent: String(req.headers.get("user-agent") || "").slice(0, 500),
      terminos_version: tc.version,
      terminos_sha256: tc.sha256,
      terminos_texto: tc.texto,
      intereses_texto: tc.texto_intereses
    }
  };
}
