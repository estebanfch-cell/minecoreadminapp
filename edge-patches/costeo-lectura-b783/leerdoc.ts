import { codClean } from "./codigos.ts";
// r-costeo-lectura (EFCH t2076u/t2078u): lectura tolerante de facturas / packing lists de cualquier proveedor.
// 1) IA sobre el PDF (como antes) con error visible y modelos de respaldo; 2) IA sobre el TEXTO del PDF; 3) lector por estructura (sin IA).
import { getDocumentProxy } from "npm:unpdf@0.12.1";
export async function pdfRows(bytes) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const out = [];
  let off = 0;
  for(let p = 1; p <= Math.min(pdf.numPages, 15); p++){
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const it = tc.items.filter((i)=>i && typeof i.str === "string" && i.str.trim() !== "").map((i)=>({
        x: i.transform[4],
        y: i.transform[5],
        w: i.width || 0,
        h: Math.abs(i.transform[3]) || i.height || 8,
        s: i.str
      }));
    it.sort((a, b)=>b.y - a.y || a.x - b.x);
    const rows = [];
    for (const i of it){
      const r = rows.find((r)=>Math.abs(r.y - i.y) <= Math.max(2, Math.min(r.h, i.h) * 0.45));
      if (r) r.it.push(i);
      else rows.push({
        y: i.y,
        h: i.h,
        it: [
          i
        ]
      });
    }
    rows.sort((a, b)=>b.y - a.y);
    for (const r of rows){
      r.it.sort((a, b)=>a.x - b.x);
      const cells = [];
      for (const i of r.it){
        const cw = i.s.length ? i.w / i.s.length : 4;
        const last = cells[cells.length - 1];
        const gap = last ? i.x - last.x1 : 1e9;
        if (last && gap < Math.max(2.2, cw * 1.6)) {
          last.t += (gap > cw * 0.25 && !/\s$/.test(last.t) && !/^\s/.test(i.s) ? " " : "") + i.s;
          last.x1 = Math.max(last.x1, i.x + i.w);
        } else cells.push({
          x0: i.x,
          x1: i.x + i.w,
          t: i.s
        });
      }
      for (const c of cells)c.t = c.t.replace(/\s+/g, " ").trim();
      const cc = cells.filter((c)=>c.t);
      if (cc.length) out.push({
        y: off + (100000 - r.y),
        cells: cc,
        text: cc.map((c)=>c.t).join("  ")
      });
    }
    off += 100000;
  }
  return out;
}
export const rowsText = (R)=>R.map((r)=>r.text).join("\n");
// ---- números ----
export function num(s, miles = false) {
  let t = String(s || "").replace(/(US\$|USD|S\/\.?|\$|€|EUR)/gi, "").replace(/\s/g, "");
  if (!/^-?[\d.,]+$/.test(t) || !/\d/.test(t)) return null;
  const c = t.lastIndexOf(","), d = t.lastIndexOf(".");
  if (c >= 0 && d >= 0) t = c > d ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  else if (c >= 0) t = /^-?\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, "") : t.replace(/,/g, ".");
  else if (d >= 0 && (/^-?\d{1,3}(\.\d{3}){2,}$/.test(t) || miles && /^-?\d{1,3}(\.\d{3})+$/.test(t))) t = t.replace(/\./g, "");
  const n = Number(t);
  return isFinite(n) ? n : null;
}
const isCode = (s)=>/^[A-Z0-9][A-Z0-9\-_.\/]{3,}$/i.test(s) && /\d/.test(s) && !/^\d{1,3}([.,]\d{3})*([.,]\d+)?$/.test(s) && !/^\d+[.,]\d{1,3}$/.test(s);
const isLongInt = (s)=>/^\d{7,}$/.test(s);
const UM = /^(UND|UNDS|UNID|UNIDAD|UNIDADES|UN|U|ZZ|NIU|PZA|PZAS|PZ|PCS|PC|EA|KG|KGS|M|MT|MTS|ML|LT|GL|JGO|SET|CJ|CAJA|PAR|ROLLO|RL|PK|PAQ)\.?$/i;
const MES = {
  ENE: 1,
  JAN: 1,
  FEB: 2,
  MAR: 3,
  ABR: 4,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AGO: 8,
  AUG: 8,
  SEP: 9,
  SET: 9,
  OCT: 10,
  NOV: 11,
  DIC: 12,
  DEC: 12
};
export function fecha(s) {
  const t = String(s || "").toUpperCase();
  let m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if (m) {
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    const a = Number(m[1]), b = Number(m[2]);
    const [dd, mm] = b > 12 && a <= 12 ? [
      b,
      a
    ] : [
      a,
      b
    ];
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  }
  m = t.match(/\b(\d{1,2})[\s\-\/.]*(ENE|FEB|MAR|ABR|APR|MAY|JUN|JUL|AGO|AUG|SEPT?|SET|OCT|NOV|DIC|DEC)[A-Z]*\.?[\s\-\/.,]*(\d{4})\b/);
  if (m) return `${m[3]}-${String(MES[m[2].slice(0, 3)] || 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}
// SUNAT F001-1688 ≡ F001-00001688 ; Ecuador 001-001-000001316 intacto
export function normNumero(s) {
  const t = String(s || "").trim().toUpperCase();
  if (!t) return null;
  const m = t.match(/^([A-Z]{1,2}\d{2,3}|\d{3})\s*-\s*0*(\d{1,8})$/);
  if (m && !/^\d{3}-\d{3}-/.test(t)) return `${m[1]}-${m[2].padStart(8, "0")}`;
  return t;
}
export function ocsDe(text) {
  const s = String(text || "").toUpperCase().replace(/[\s\-_.]/g, "");
  const R = new Set();
  for (const m of s.matchAll(/MC(?:OR|RO|0R|R0)PO(\d{6})/g))R.add("MCOR-PO-" + m[1]);
  return [
    ...R
  ];
}
const EMP = /\b(S\.?\s?A\.?\s?C\.?|S\.?\s?A\.?\s?S\.?|S\.?\s?A\.?|S\.?\s?R\.?\s?L\.?|E\.?I\.?R\.?L\.?|LTDA\.?|INC\.?|LLC|CORP\.?|CORPORATION|GMBH|LIMITED|LTD\.?|CIA\.?|SPA|S\.?\s?DE\s?R\.?L\.?)(?=$|[\s,.])/i;
// ---- lector por estructura (sin IA) ----
export function leerEstructura(R, tipoHint) {
  const full = rowsText(R);
  const U = full.toUpperCase();
  let tipo = /PACKING\s*LIST|LISTA\s+DE\s+EMPAQUE|PACKING\s+SLIP|LISTA\s+DE\s+BULTOS/.test(U) ? "packing" : /FACTURA|INVOICE|RIDE/.test(U) ? "factura" : tipoHint === "packing" ? "packing" : "factura";
  if (tipoHint === "packing" && tipo === "factura" && /PACKING/.test(U)) tipo = "packing";
  // proveedor
  let proveedor = null;
  const lab = /^(RAZ[OÓ]N\s+SOCIAL|EXPORTADOR|SHIPPER|SELLER|VENDEDOR\s*\/\s*SELLER|PROVEEDOR|EMISOR|BENEFICIARY|FROM)\s*:?\s*(.*)$/i;
  for(let i = 0; i < R.length && !proveedor; i++)for (const c of R[i].cells){
    const m = c.t.match(lab);
    if (!m) continue;
    let v = m[2].trim();
    if (!v) {
      const nx = R[i].cells.find((x)=>x.x0 > c.x1 - 1 && x.t && !/:$/.test(x.t));
      if (nx && !/MINECORE/i.test(nx.t)) v = nx.t;
    }
    for(let j = i + 1; !v && j < Math.min(R.length, i + 5); j++){
      const nx = R[j].cells.filter((x)=>x.x0 < c.x1 + 40 && x.x1 > c.x0 - 40).find((x)=>/[A-Z]{3}/i.test(x.t));
      if (nx && !/MINECORE|RUC|^DIRECCI/i.test(nx.t)) v = nx.t;
    }
    if (v && !/MINECORE/i.test(v)) {
      proveedor = v.replace(/\s{2,}.*$/, "").trim();
      break;
    }
  }
  if (!proveedor) for (const r of R.slice(0, Math.max(12, Math.ceil(R.length * 0.3)))){
    const c = r.cells.find((c)=>EMP.test(c.t) && !/MINECORE/i.test(c.t) && c.t.length <= 80 && /[A-Z]{3}/i.test(c.t));
    if (c) {
      proveedor = c.t.replace(/^(RAZ[OÓ]N SOCIAL|EXPORTADOR)\s*:?\s*/i, "").trim();
      break;
    }
  }
  // número
  let numero = null;
  const tryNum = (t, labeled)=>{
    let m = t.match(/\b(\d{3}-\d{3}-\d{9})\b/);
    if (m) return m[1];
    m = t.match(/\b([A-Z]{1,2}\d{2,3})\s*-\s*(\d{1,10})\b/i);
    if (m && /^[FEB]/i.test(m[1])) return `${m[1].toUpperCase()}-${m[2]}`;
    if (labeled) {
      m = t.match(/(?:N[°ºo.]|NO\.?|NRO\.?|#|NUMBER)\s*:?\s*([A-Z0-9][A-Z0-9\-\/]{2,})/i);
      if (m) return m[1];
    }
    return null;
  };
  for (const r of R){
    if (/(FACTURA|INVOICE)/i.test(r.text)) {
      numero = tryNum(r.text, true);
      if (numero && /\d/.test(numero)) break;
      numero = null;
    }
  }
  if (!numero) for (const r of R){
    numero = tryNum(r.text, false);
    if (numero) break;
  }
  numero = normNumero(numero);
  // fechas
  const D = [];
  for (const r of R)for (const c of r.cells){
    const f = fecha(c.t);
    if (f) D.push({
      y: r.y,
      x: (c.x0 + c.x1) / 2,
      f
    });
  }
  const near = (re, no)=>{
    let best = null, bd = 1e9;
    for (const r of R)for (const c of r.cells){
      if (!re.test(c.t) || no && no.test(c.t)) continue;
      const own = fecha(c.t);
      if (own) return own;
      const cx = (c.x0 + c.x1) / 2;
      for (const d of D){
        const dy = d.y - r.y, dx = d.x - cx;
        let dist = 1e9;
        if (Math.abs(dy) < 3 && d.x > c.x0) dist = Math.abs(dx);
        else if (dy > 0 && dy < 40 && Math.abs(dx) < 90) dist = dy * 3 + Math.abs(dx);
        if (dist < bd) {
          bd = dist;
          best = d.f;
        }
      }
    }
    return best;
  };
  const vencimiento = near(/VENC|DUE\s*DATE|FECHA\s+DE\s+PAGO/i);
  let fecha_emision = near(/EMISI[OÓ]N|INVOICE\s*DATE|^FECHA\s*:?$|^FECHA\s*:|^DATE\s*:?/i, /O\/C|VENC|PAGO|GU[IÍ]A/i);
  if (!fecha_emision) fecha_emision = D.find((d)=>d.f !== vencimiento)?.f || null;
  // condición de pago
  let condicion_pago = null;
  {
    const m = full.match(/(CONDICI[OÓ]N(?:ES)?\s+DE\s+PAGO|PAYMENT\s+TERMS|FORMA\s+DE\s+PAGO)\s*:?\s*([^\n]{2,40})/i);
    if (m) condicion_pago = m[2].replace(/\s{2,}.*/, "").trim() || null;
    if (condicion_pago && /^(VENC|FECHA|MONEDA|VENDEDOR|GU[IÍ]A|ORDEN)/i.test(condicion_pago)) condicion_pago = null;
  }
  if (!condicion_pago) {
    const m = U.match(/\b(CR[EÉ]DITO|CONTADO|FACTURA A \d+ D[IÍ]AS|\d+\s*D[IÍ]AS)\b/);
    if (m) condicion_pago = m[1];
  }
  // total
  let total = null;
  if (tipo === "factura") {
    for (const r of R){
      const t = r.text.toUpperCase();
      if (!/(^|\s)(IMPORTE\s+TOTAL|TOTAL\s+A\s+PAGAR|TOTAL\s+FACTURA|VALOR\s+TOTAL|GRAND\s+TOTAL|TOTAL\s+AMOUNT|PRECIO\s+VENTA|TOTAL)\b/.test(t)) continue;
      if (/GRATUIT|DSCTO|DESCUENT|PAQUETE|\bUNID|PESO|SUB\s*-?\s*TOTAL|IGV|IVA|OP\.|ANTICIPO|ICBPER|ISC|BULTO/.test(t)) continue;
      const ns = r.cells.map((c)=>num(c.t.replace(/^.*?(US\$|USD|\$)\s*/i, ""))).filter((n)=>n != null);
      if (ns.length) total = Math.max(total ?? 0, ns[ns.length - 1]);
    }
  }
  // líneas
  const lineas = [];
  const STOP = /^(SON\b|SON:|OBSERVACION|TOTAL|SUB\s*-?\s*TOTAL|DESCUENTOS|IGV|IVA|PESO|DETALLES|CUOTA|IMPORTE|OP\.|MONTO|REPRESENTACI)/i;
  if (tipo === "factura") {
    let last = null, lastY = 0, descX = [
      0,
      0
    ];
    for (const r of R){
      const cs = r.cells;
      const T = r.text.toUpperCase();
      const nums = cs.map((c, i)=>({
          i,
          n: isLongInt(c.t) ? null : num(c.t)
        })).filter((x)=>x.n != null);
      let hit = null;
      if (nums.length >= 3 && !/(SUB\s*-?\s*TOTAL|^TOTAL|IGV|IVA|CUOTA|DESCUENTOS)/.test(T)) {
        for(let k = nums.length - 1; k >= 2 && !hit; k--){
          const t = nums[k].n;
          if (!(t > 0)) continue;
          for(let j = k - 1; j >= 1 && !hit; j--){
            const u = nums[j].n;
            if (!(u > 0)) continue;
            for(let i = j - 1; i >= 0; i--){
              const q = nums[i].n;
              if (!(q > 0)) continue;
              const dsc = nums.slice(j + 1, k).reduce((s, x)=>s + x.n, 0);
              if (Math.abs(q * u - t) <= Math.max(0.011, t * 0.002) || dsc > 0 && Math.abs(q * u - dsc - t) <= Math.max(0.011, t * 0.002)) {
                hit = {
                  qi: nums[i].i,
                  ui: nums[j].i,
                  ti: nums[k].i,
                  q,
                  u,
                  t
                };
                break;
              }
            }
          }
        }
      }
      if (hit) {
        const txt = cs.map((c, i)=>({
            c,
            i
          })).filter(({ c, i })=>i !== hit.qi && i !== hit.ui && i !== hit.ti && num(c.t) == null);
        const umc = txt.find(({ c })=>UM.test(c.t));
        const code = cs.map((c, i)=>({
            c,
            i
          })).find(({ c, i })=>i < hit.ui && i !== hit.qi && (isCode(c.t) || isLongInt(c.t)) && !(i === 0 && /^\d{1,3}$/.test(c.t)) && !UM.test(c.t) && !/\s/.test(c.t));
        const ds = txt.filter(({ c, i })=>c !== umc?.c && i !== code?.i && /[A-Za-zÁÉÍÓÚÑ]{2}/.test(c.t)).sort((a, b)=>b.c.t.length - a.c.t.length)[0];
        last = {
          codigo_proveedor: code?.c.t ? codClean(code.c.t) : null,
          sku: null,
          descripcion: ds?.c.t || null,
          cantidad: hit.q,
          um: umc?.c.t || null,
          valor_u: hit.u,
          total: hit.t
        };
        const mc = String(last.descripcion || "").match(/\bMCOR\d{6}\b/i);
        if (mc) last.sku = mc[0].toUpperCase();
        lineas.push(last);
        lastY = r.y;
        descX = ds ? [
          ds.c.x0,
          ds.c.x1
        ] : [
          0,
          0
        ];
        continue;
      }
      if (last && r.y - lastY < 16 && !nums.length && cs.length <= 2 && !STOP.test(r.text) && cs[0].x0 >= descX[0] - 15 && cs[0].x0 <= descX[1]) {
        last.descripcion = ((last.descripcion || "") + " " + cs.map((c)=>c.t).join(" ")).trim();
        lastY = r.y;
        continue;
      }
      if (last && r.y - lastY > 40) last = null;
    }
  } else {
    // packing: columna de cantidad por encabezado
    let qcol = null, ccol = null, hdrY = -1;
    for(let i = 0; i < R.length && !qcol; i++){
      const band = R.filter((r)=>r.y >= R[i].y && r.y - R[i].y < 14);
      for (const r of band)for (const c of r.cells){
        if (/^(CANT(IDAD)?\.?|QTY|QUANTITY|UNIDADES|TOTAL\s+UNIDADES|PCS|PIEZAS)$/i.test(c.t)) {
          qcol = c;
          hdrY = Math.max(...band.map((b)=>b.y));
        }
        if (/^(C[OÓ]DIGO|CODE|PART\s*(NO|#)?|ITEM\s*CODE|SKU|REF\.?|N[°º]\s*PARTE)$/i.test(c.t)) ccol = c;
      }
      if (!qcol) ccol = null;
    }
    if (qcol) {
      let last = null, lastY = 0, descX = [
        0,
        0
      ];
      for (const r of R){
        if (r.y <= hdrY) continue;
        if (STOP.test(r.cells[0].t) || /^TOTAL\b/i.test(r.text)) {
          if (lineas.length) break;
          else continue;
        }
        const qc = r.cells.filter((c)=>num(c.t, true) != null && c.x1 > qcol.x0 - 25 && c.x0 < qcol.x1 + 25).sort((a, b)=>Math.abs((a.x0 + a.x1) / 2 - (qcol.x0 + qcol.x1) / 2) - Math.abs((b.x0 + b.x1) / 2 - (qcol.x0 + qcol.x1) / 2))[0];
        const ds = r.cells.filter((c)=>c !== qc && /[A-Za-zÁÉÍÓÚÑ]{3}/.test(c.t) && !UM.test(c.t)).sort((a, b)=>b.t.length - a.t.length)[0];
        if (qc && ds && (num(qc.t, true) || 0) > 0) {
          const umc = r.cells.find((c)=>UM.test(c.t));
          const cc = ccol ? r.cells.find((c)=>c !== qc && c !== ds && c.x1 > ccol.x0 - 20 && c.x0 < ccol.x1 + 20 && isCode(c.t)) : null;
          last = {
            codigo_proveedor: cc?.t ? codClean(cc.t) : null,
            sku: (ds.t.match(/\bMCOR\d{6}\b/i) || [
              null
            ])[0],
            descripcion: ds.t,
            cantidad: num(qc.t, true),
            um: umc?.t || null,
            valor_u: null,
            total: null
          };
          lineas.push(last);
          lastY = r.y;
          descX = [
            ds.x0,
            ds.x1
          ];
          continue;
        }
        if (last && r.y - lastY < 16 && r.cells.length <= 2 && !r.cells.some((c)=>num(c.t) != null) && r.cells[0].x0 >= descX[0] - 15 && r.cells[0].x0 <= descX[1]) {
          last.descripcion += " " + r.cells.map((c)=>c.t).join(" ");
          lastY = r.y;
        }
      }
    }
  }
  if (tipo === "factura" && total == null && lineas.length) total = Math.round(lineas.reduce((s, l)=>s + (l.total || 0), 0) * 100) / 100;
  return {
    tipo,
    proveedor,
    numero,
    fecha_emision,
    vencimiento,
    condicion_pago,
    total,
    ocs: ocsDe(full),
    lineas
  };
}
// ---- IA (Anthropic) con error visible ----
// b783: presupuesto total de lectura; incluye cuerpo de respuesta, modelos de respaldo y lectura por texto.
import { AsyncLocalStorage } from "node:async_hooks";
const IA_DEADLINE = new AsyncLocalStorage<number>();
export const LECTURA_BUDGET_MS = 105000;

export async function iaJson(content, maxTokens) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return { j: null, err: "sin ANTHROPIC_API_KEY" };
  const mods = [...new Set([
    Deno.env.get("ASISTENTE_MODEL"),
    "claude-sonnet-5-5",
    "claude-sonnet-4-5",
    "claude-3-5-sonnet-latest"
  ].filter(Boolean))];
  const deadline = IA_DEADLINE.getStore() ?? (Date.now() + LECTURA_BUDGET_MS);
  let err = null;
  let tokens = maxTokens;
  for (const model of mods) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { err = "La lectura del documento superó el tiempo máximo"; break; }
    const ctl = new AbortController();
    let to;
    try {
      const timeout = new Promise((_, reject) => {
        to = setTimeout(() => {
          ctl.abort();
          const e: any = new Error("La lectura del documento superó el tiempo máximo");
          e.name = "TimeoutError";
          reject(e);
        }, remaining);
      });
      const result: any = await Promise.race([timeout, (async () => {
        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          signal: ctl.signal,
          headers: {
            "x-api-key": key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json"
          },
          body: JSON.stringify({ model, max_tokens: tokens, messages: [{ role: "user", content }] })
        });
        const j = await r.json().catch(() => null);
        return { r, j };
      })()]);
      const { r, j } = result;
      if (!r.ok) {
        err = "HTTP " + r.status + " " + (j?.error?.type || "") + ": " + String(j?.error?.message || "").slice(0, 160) + " [" + model + "]";
        if (r.status === 401 || r.status === 403) break;
        continue;
      }
      if (j?.stop_reason === "max_tokens") {
        err = "La respuesta del lector quedó incompleta [" + model + "]";
        tokens = Math.max(tokens, 16000);
        continue;
      }
      const t = (j?.content || []).map((c) => c.text || "").join("");
      const m = t.match(/\{[\s\S]*\}/);
      if (!m) { err = "respuesta sin JSON [" + model + "]"; continue; }
      try {
        const parsed = JSON.parse(m[0]);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
            (parsed.lineas != null && (!Array.isArray(parsed.lineas) || parsed.lineas.some((l) => !l || typeof l !== "object" || Array.isArray(l))))) {
          err = "La respuesta del lector no contiene líneas válidas [" + model + "]";
          continue;
        }
        return { j: parsed, err: null, modelo: model, usage: j?.usage || null };
      } catch {
        err = "JSON inválido [" + model + "]";
        continue;
      }
    } catch (e) {
      if (e?.name === "TimeoutError" || Date.now() >= deadline) {
        err = "La lectura del documento superó el tiempo máximo";
        break;
      }
      err = "fetch: " + String(e?.message || e).slice(0, 120) + " [" + model + "]";
    } finally {
      clearTimeout(to);
    }
  }
  return { j: null, err };
}
const sumL = (px)=>(px?.lineas || []).reduce((s, l)=>s + (Number(l.total ?? l.cantidad * l.valor_u) || 0), 0);
const cuadra = (px)=>px && px.total != null && (px.lineas || []).length && Math.abs(sumL(px) - Number(px.total)) <= Math.max(1, Number(px.total) * 0.005);
/* t2101u: validación estricta ±$0.05 para marcar revisión; no se usa para elegir la fuente de lectura. Packing sin precios no se valida. */ export const TOL_005 = 0.05;
export function packingSinPrecios(px) {
  const ls = px?.lineas || [];
  return !!ls.length && ls.every((l)=>l && l.valor_u == null && l.total == null);
}
export function cuadra005(px) {
  if (!px) return false;
  if (packingSinPrecios(px)) return true;
  if (px.total == null || !(px.lineas || []).length) return false;
  return Math.abs(sumL(px) - Number(px.total)) <= TOL_005 + 1e-9;
}
function pushIa(info, a, fuente) {
  if (!a) return;
  info.ia_llamadas = info.ia_llamadas || [];
  info.ia_llamadas.push({
    fuente,
    modelo: a.modelo || null,
    usage: a.usage || null,
    err: a.err || null
  });
}
// Lectura completa. auto=false ⇒ solo IA sobre PDF (comportamiento anterior, con error visible).
export async function leerDoc(bytes, tipo, prompt, auto, deadline = Date.now() + LECTURA_BUDGET_MS) {
  return await IA_DEADLINE.run(deadline, () => leerDocInterno(bytes, tipo, prompt, auto));
}
async function leerDocInterno(bytes, tipo, prompt, auto) {
  const info = {
    fuente: null,
    ia_error: null,
    ia_llamadas: [],
    cuadra_005: null,
    aviso: null
  };
  const a = await iaJson([
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: b64(bytes)
      }
    },
    {
      type: "text",
      text: prompt
    }
  ], 8000);
  pushIa(info, a, "ia_pdf");
  let px = a.j;
  if (px) info.fuente = "ia_pdf";
  info.ia_error = a.err;
  if (!auto) return {
    px,
    info
  };
  let R = [];
  try {
    R = await pdfRows(bytes);
  } catch (e) {
    info.texto_error = String(e?.message || e).slice(0, 120);
  }
  const est = R.length ? leerEstructura(R, tipo) : null;
  info.texto_chars = rowsText(R).length;
  if (!px && R.length) {
    const t = rowsText(R).slice(0, 60000);
    const b = await iaJson([
      {
        type: "text",
        text: "Texto extraído (por filas) del PDF:\n\n" + t + "\n\n" + prompt
      }
    ], 8000);
    pushIa(info, b, "ia_texto");
    if (b.j) {
      px = b.j;
      info.fuente = "ia_texto";
    } else info.ia_error = info.ia_error || b.err;
  }
  if (est && (est.lineas.length || est.numero)) {
    if (!px || !(px.lineas || []).length && est.lineas.length || !cuadra(px) && cuadra(est)) {
      px = est;
      info.fuente = "estructura";
    } else for (const k of [
      "proveedor",
      "numero",
      "fecha_emision",
      "vencimiento",
      "condicion_pago",
      "total"
    ])if (px[k] == null || px[k] === "") px[k] = est[k];
  }
  if (px) {
    px.ocs = [
      ...new Set([
        ...(px.ocs || []).flatMap((o)=>ocsDe(o).length ? ocsDe(o) : [
            o
          ]),
        ...est?.ocs || []
      ])
    ].filter((o)=>/^MCOR-PO-\d{6}$/.test(o));
    px.numero = normNumero(px.numero);
    if (px.total != null && (px.lineas || []).length && !cuadra(px)) info.aviso = `suma líneas ${sumL(px).toFixed(2)} ≠ total ${Number(px.total).toFixed(2)}`;
    info.cuadra_005 = packingSinPrecios(px) || px.total == null && !(px.lineas || []).length ? true : cuadra005(px);
    if (info.cuadra_005 === false) info.aviso = `suma líneas ${sumL(px).toFixed(2)} ≠ total ${Number(px.total).toFixed(2)} (±$0.05)`;
  }
  return {
    px,
    info
  };
}
function b64(u8) {
  let s = "";
  for(let i = 0; i < u8.length; i += 0x8000)s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
