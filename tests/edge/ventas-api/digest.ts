// b552s (EFCH t1398u «haz que todo funcione de Supabase»): resumen semanal de cobranza desde Supabase.
// Reemplaza weeklyCxcDigest de Apps Script (leía la hoja OVs congelada). Solo a EFCH; nunca a clientes.
import { cartera } from "./reportes.ts";
const EFCH_WA = "593997263425"; // destino fijo: nunca otro número
const f = (x)=>"$" + Number(x || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
export function textoDigest(c) {
  const t = c.totales || {};
  const top = (c.clientes || []).filter((x)=>x.vencido > 0.005).sort((a, b)=>b.vencido - a.vencido).slice(0, 10);
  const L = [
    "🤖 Mensaje automático de Minecore (el sistema aún se está ajustando).",
    "📊 Resumen semanal de cobranza — " + c.hoy,
    "",
    "Cartera total: " + f(t.saldo),
    "Vencido: " + f(t.vencido) + " · Por vencer: " + f(t.por_vencer),
    "1–30 días: " + f(t.d1_30) + " · 31–60: " + f(t.d31_60) + " · 61–90: " + f(t.d61_90) + " · +90: " + f(t.d90)
  ];
  if ((c.judicial?.saldo || 0) > 0.005) L.push("En proceso judicial: " + f(c.judicial.saldo));
  if (top.length) {
    L.push("", "Mayores saldos vencidos:");
    top.forEach((x, i)=>L.push(`${i + 1}. ${String(x.cliente).trim()} — ${f(x.vencido)} (máx. ${x.max_dias} días)`));
  } else L.push("", "Sin saldos vencidos.");
  L.push("", "Fuente: Minecore (Supabase), cartera por facturas y pagos registrados.");
  return L.join("\n");
}
export async function cxcDigest(b, sql) {
  const c = await cartera("cxc_cartera", {}, sql);
  const texto = textoDigest(c);
  const dry = b.dry !== false; // por defecto NO envía; el cron debe pedir dry:false explícito
  if (dry) return {
    ok: true,
    dry: true,
    destino: EFCH_WA,
    texto
  };
  const TOK = Deno.env.get("WA_TOKEN") || "", PNID = Deno.env.get("WA_PHONE_NUMBER_ID") || "1344007645465048";
  if (!TOK) return {
    ok: false,
    error: "falta WA_TOKEN",
    texto
  };
  const r = await fetch(`https://graph.facebook.com/v21.0/${PNID}/messages`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + TOK,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: EFCH_WA,
      type: "text",
      text: {
        body: texto.slice(0, 4000)
      }
    })
  });
  const j = await r.json().catch(()=>({}));
  try {
    await sql`insert into app.so_audit(actor,op,sales_order_id,data) values ('cron','cxc_digest',null,${sql.json({
      ok: r.ok,
      resp: j
    })})`;
  } catch (_) {}
  return {
    ok: r.ok,
    dry: false,
    texto,
    wa: j?.messages?.[0]?.id || null,
    error: r.ok ? null : j?.error?.message || "HTTP " + r.status
  };
}
