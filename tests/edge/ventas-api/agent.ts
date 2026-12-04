import { mcRound } from './round.ts';
import { normSRI } from "./sri.ts";
import { iaEnabled, leerFacConIa } from "./ia_lector.ts";
import { guardarAdjunto, setFacturaSO, eliminarAdjunto } from "./adjuntos.ts";
import { ploOp } from "./plo.ts";
import { marcarBanco, autoMarcarBanco } from "./bankmark.ts";
import { dryGuard } from "./dryguard.ts";
import { inflowOffSync } from "./corte.ts"; // b550
// agent.ts — Acceso de agentes (SECRE) con secreto propio y revocable (AGENT_SECRE_TOKEN).
// Solo: leer OC/OV y registrar pagos (OC y OV). Nada de cancelar, editar, recibir ni reintentar.
// Reglas: referencia única por documento, monto ≤ saldo + 0.05, fecha/método/banco/cuenta/confirmado_por obligatorios,
// auditoría de solo-agregar (app.agent_audit). Los pagos van por la cola normal a inFlow (relectura).
// Modo "registrar_existente": copia un pago que YA está en inFlow por su id de línea, sin emitir nada.
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const r2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
export async function agent(b, sql, d) {
  const AG = "SECRE";
  const op = String(b.op || "");
  const DRY = dryGuard(b); // r545: lanza si la op no soporta dry_run (antes de escribir)
  const audit = async (doc, res, ok)=>{
    if (DRY) return; // r545: dry_run no deja ni auditoría
    const req = {
      ...b
    };
    if (req.base64) req.base64 = `[${String(req.base64).length} chars]`;
    await sql`insert into app.agent_audit(agent,op,doc,request,result,ok) values (${AG},${op},${doc},${sql.json(req)},${sql.json(res ?? null)},${ok})`;
  };
  const doc = async (tipo)=>{
    const key = String(b.id || b.order_number || "");
    if (tipo === "po") {
      const [p] = await sql`select p.*, v.name proveedor from app.purchase_orders p left join app.vendors v on v.id=p.vendor_id where p.id=${U(key)}::uuid or p.order_number=${key}`;
      return p;
    }
    const [s] = await sql`select s.*, c.name cliente from app.sales_orders s left join app.customers c on c.id=s.customer_id where s.id=${U(key)}::uuid or s.order_number=${key}`;
    return s;
  };
  try {
    if (op.startsWith("ag_gasto") || op.startsWith("ag_plo") || op === "ag_get" && (b.tipo === "plo" || b.tipo === "gasto")) {
      const out = await ploOp(b, sql, AG);
      await audit(out.doc || null, out, true);
      return out;
    }
    if (op === "ag_get") {
      const tipo = b.tipo === "so" ? "so" : "po";
      const x = await doc(tipo);
      if (!x) throw new Error("Documento no existe");
      const pagos = tipo === "po" ? await sql`select id, inflow_id, amount::float amount, date_paid, payment_method, reference_number, remarks from app.po_payments where purchase_order_id=${x.id} order by date_paid` : await sql`select id, inflow_id, amount::float amount, date_paid, payment_method, reference_number, remarks from app.so_payments where sales_order_id=${x.id} order by date_paid, line_num`;
      const out = {
        tipo,
        id: x.id,
        numero: x.order_number,
        contraparte: x.proveedor || x.cliente,
        total: Number(x.total),
        pagado: Number(x.amount_paid),
        saldo: Number(x.balance),
        estado: x.estado,
        estado_pago: x.payment_status,
        cancelada: !!x.is_cancelled,
        pagos
      };
      if (tipo === "so") {
        const [inv] = await sql`select numero_sri, invoiced_date, credit_days, total::float total from app.so_invoices where sales_order_id=${x.id}`;
        const hist = await sql`select id, numero_sri as factura_anterior, nuevo_numero, invoiced_date, credit_days, total::float total, custom1_prev, replaced_by, replaced_at, accion, motivo from app.so_invoice_history where sales_order_id=${x.id} order by id`;
        out.facturada = !!x.is_invoiced;
        out.factura = inv?.numero_sri || x.factura_sri || x.custom_fields?.custom1 || null;
        out.factura_fecha = inv?.invoiced_date || null;
        out.factura_anterior = hist.length ? hist[hist.length - 1].factura_anterior || hist[hist.length - 1].custom1_prev || null : null;
        out.historial_facturas = hist;
      }
      await audit(x.order_number, {
        saldo: out.saldo
      }, true);
      return out;
    }
    if (op === "ag_pago") {
      const tipo = b.tipo === "so" ? "so" : "po";
      const metUp = String(b.metodo || "").trim().toUpperCase().normalize("NFD").replace(/\p{M}/gu, "");
      const esRet = metUp === "RETENCION";
      if (esRet) {
        // Retención SRI: banco/cuenta no aplican; defaults para no romper nota
        if (!String(b.banco || "").trim()) b.banco = "Retención SRI (sin banco)";
        if (!String(b.cuenta || "").trim()) b.cuenta = "N/A";
        b.metodo = "RETENCIÓN"; // canónico en app.payment_methods
      }
      for (const k of [
        "fecha",
        "metodo",
        "banco",
        "cuenta",
        "referencia",
        "confirmado_por"
      ])if (!String(b[k] || "").trim()) throw new Error("Falta " + k);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha))) throw new Error("fecha debe ser AAAA-MM-DD");
      const a = r2(b.monto);
      if (!(a > 0)) throw new Error("monto debe ser > 0 (las devoluciones no están permitidas para agentes)");
      const x = await doc(tipo);
      if (!x) throw new Error("Documento no existe");
      if (x.is_cancelled) throw new Error("Documento cancelado");
      if (x.is_quote) throw new Error("Es una cotización");
      if (a > r2(x.balance) + 0.05) throw new Error(`monto ${a} supera el saldo ${r2(x.balance)} (+0.05)`);
      const ref = String(b.referencia).trim();
      const dup = tipo === "po" ? await sql`select 1 from app.po_payments where purchase_order_id=${x.id} and reference_number=${ref}` : await sql`select 1 from app.so_payments where sales_order_id=${x.id} and reference_number=${ref}`;
      if (dup.length) throw new Error("Ya existe un pago con esa referencia en " + x.order_number);
      if (DRY) {
        const [k] = await sql`select 1 from app.agent_payment_keys where doc_type=${tipo} and doc_id=${x.id} and ref=${ref}`;
        if (k) throw new Error("Referencia ya usada en " + x.order_number);
        const nb = r2(r2(x.balance) - a);
        return {
          dry_run: true,
          cambia: true,
          tipo,
          numero: x.order_number,
          monto: a,
          referencia: ref,
          antes: {
            pagado: Number(x.amount_paid),
            saldo: Number(x.balance),
            estado_pago: x.payment_status
          },
          despues_estimado: {
            pagado: r2(Number(x.amount_paid) + a),
            saldo: nb,
            estado_pago: nb > 0.05 ? "partial" : "paid"
          },
          nota: "Simulación: no se registró nada (ni pago, ni banco, ni auditoría)"
        };
      }
      try {
        await sql`insert into app.agent_payment_keys(doc_type,doc_id,ref,agent) values (${tipo},${x.id},${ref},${AG})`;
      } catch (_) {
        throw new Error("Referencia ya usada en " + x.order_number);
      }
      const nota = `${b.nota ? b.nota + " · " : ""}${b.banco} cta ${b.cuenta} · confirmado por ${b.confirmado_por} · registrado por SECRE`;
      const fecha = b.fecha + "T12:00:00-05:00";
      let r;
      try {
        r = await d.self(tipo === "po" ? {
          op: "po_payment",
          actor: "SECRE",
          id: x.id,
          amount: a,
          fecha,
          metodo: b.metodo,
          referencia: ref,
          nota
        } : {
          op: "payment",
          actor: "SECRE",
          id: x.id,
          amount: a,
          fecha,
          metodo: b.metodo,
          referencia: ref,
          nota
        });
      } catch (e) {
        r = {
          ok: false,
          error: String(e)
        };
      }
      if (!r.ok) {
        await sql`delete from app.agent_payment_keys where doc_type=${tipo} and doc_id=${x.id} and ref=${ref}`;
        throw new Error(r.error || "no se pudo registrar");
      }
      let banco = null;
      try {
        banco = await autoMarcarBanco(sql, {
          tipo,
          ref,
          monto: a,
          fecha: b.fecha,
          order_number: x.order_number
        }, AG);
      } catch (e) {
        banco = {
          marcado: false,
          error: String(e?.message || e)
        };
      }
      const y = await doc(tipo);
      let adjunto = null;
      if (b.adjunto_base64 || b.base64) {
        const nom = String(b.adjunto_nombre || b.nombre || "").trim() || (esRet ? `RIDE_Retencion_${ref}.pdf` : `pago_${ref}.pdf`);
        adjunto = await guardarAdjunto(sql, tipo === "po" ? "po" : "so", x.order_number, nom, b.adjunto_base64 || b.base64, "SECRE", "SECRE");
      }
      const out = {
        tipo,
        banco,
        numero: x.order_number,
        monto: a,
        metodo: b.metodo,
        referencia: ref,
        pagado: Number(y.amount_paid),
        saldo: Number(y.balance),
        estado_pago: y.payment_status,
        adjunto,
        inflow: inflowOffSync() ? "solo Minecore" : "en cola (se envía y se relee en ~1 min)"
      };
      await audit(x.order_number, out, true);
      return out;
    }
    if (op === "ag_prov_pago") {
      if (b.dry_run !== true) {
        for (const k of [
          "confirmado_por"
        ])if (!String(b[k] || "").trim()) throw new Error("Falta " + k);
      }
      const body = {
        ...b,
        op: "prov_pago_multi",
        actor: AG,
        permisos: {
          costos: true
        },
        notas: [
          b.notas,
          b.confirmado_por ? "confirmado por " + b.confirmado_por : "",
          "registrado por " + AG
        ].filter(Boolean).join(" · ")
      };
      const r = await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/costeo-api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sheets-secret": Deno.env.get("SHEETS_SECRET")
        },
        body: JSON.stringify(body)
      });
      const j = await r.json().catch(()=>({
          ok: false,
          error: "costeo-api HTTP " + r.status
        }));
      if (!j.ok) throw new Error(j.error || "no se pudo registrar");
      delete j.ok;
      if (j.cambia) {
        for (const x of j.lineas || [])if (x.resultado === "creado") {
          try {
            x.banco = await autoMarcarBanco(sql, {
              tipo: "po",
              ref: j.referencia,
              monto: x.monto,
              fecha: j.fecha,
              order_number: x.po
            }, AG);
          } catch (e) {
            x.banco = {
              marcado: false,
              error: String(e?.message || e)
            };
          }
        }
      }
      await audit(String(b.referencia || ""), j, true);
      return j;
    }
    // b-agente (EFCH t1607, 2026-11-06): Banco para SECRE vía banco-api (misma lógica del portal). Sin borrar, sin aplicar.
    if (op === "ag_banco_importar" || op === "ag_banco_movimientos" || op === "ag_banco_match") {
      const bco = async (body)=>(await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/banco-api", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-sheets-secret": Deno.env.get("SHEETS_SECRET")
          },
          body: JSON.stringify({
            ...body,
            actor: AG
          })
        })).json();
      let r;
      if (op === "ag_banco_importar") {
        const real = b.dry_run === false || b.dry_run === "false"; // por defecto dry_run
        if (!b.base64 && !Array.isArray(b.rows)) throw new Error("Falta base64 (xlsx) o rows");
        r = await bco({
          op: real ? "import" : "dryrun",
          dry_run: !real,
          base64: b.base64,
          rows: b.rows,
          filename: b.filename,
          bank: b.banco || b.bank,
          account: b.cuenta || b.account
        });
        if (r?.ok) await audit(String(b.filename || ""), {
          dry_run: r.dry_run,
          total: r.total,
          nuevos: r.nuevos,
          duplicados: r.duplicados,
          por_estado: r.por_estado
        }, true);
      } else if (op === "ag_banco_movimientos") {
        r = await bco({
          op: "list",
          status: b.estado || b.status,
          desde: b.desde,
          hasta: b.hasta,
          q: b.q,
          limit: b.limit
        });
        const bk = b.banco || b.bank ? String(b.banco || b.bank).toUpperCase() : null, ct = b.cuenta ? String(b.cuenta) : null;
        if (r?.ok && (bk || ct)) r.movimientos = (r.movimientos || []).filter((m)=>(!bk || m.bank === bk) && (!ct || m.account === ct));
      } else {
        r = await bco({
          op: "match_preview",
          status: b.estado || b.status,
          desde: b.desde,
          hasta: b.hasta,
          bank: b.banco || b.bank,
          id: U(b.id),
          limit: b.limit
        });
      }
      if (!r?.ok) throw new Error(String(r?.error || "banco-api falló"));
      const { ok: _o, ...rest } = r;
      return rest;
    }
    if (op === "ag_banco_marcar_aplicado") {
      let out;
      try {
        out = await marcarBanco(sql, b, AG);
      } catch (e) {
        if (e?.candidatos) {
          await audit(String(b.documento || b.id || ""), {
            error: e.message,
            candidatos: e.candidatos
          }, false);
          return {
            error_ambiguo: e.message,
            candidatos: e.candidatos,
            ok_op: false
          };
        }
        throw e;
      }
      await audit(String(b.documento || b.id || ""), out, true);
      return out;
    }
    if (op === "ag_registrar_existente") {
      const tipo = b.tipo === "so" ? "so" : "po";
      if (inflowOffSync()) throw new Error("Ya no aplica: desde el 30/10/2026 los pagos se registran solo en Minecore."); // b550
      const lid = U(b.inflow_line_id);
      if (!lid) throw new Error("inflow_line_id requerido");
      const x = await doc(tipo);
      if (!x) throw new Error("Documento no existe");
      const ya = tipo === "po" ? await sql`select 1 from app.po_payments where inflow_id=${lid}` : await sql`select 1 from app.so_payments where inflow_id=${lid}`;
      if (ya.length) {
        const out = {
          numero: x.order_number,
          nota: "ya estaba registrado; nada que hacer"
        };
        await audit(x.order_number, out, true);
        return out;
      }
      const pend = tipo === "po" ? await sql`select 1 from app.po_outbox where po_id=${x.id} and status in ('pendiente','error','enviando','fallido')` : await sql`select 1 from app.so_outbox where sales_order_id=${x.id} and status in ('pendiente','error','enviando','fallido')`;
      if (pend.length) throw new Error("El documento tiene envíos pendientes a inFlow; reintenta en unos minutos");
      if (DRY) return {
        dry_run: true,
        cambia: true,
        numero: x.order_number,
        inflow_line_id: lid,
        nota: "Simulación: se copiaría ese pago desde inFlow (no se leyó inFlow ni se escribió nada)"
      };
      const id = x.inflow_id || x.id;
      const cur = await d.inflow("GET", `/${tipo === "po" ? "purchase-orders" : "sales-orders"}/${id}?include=paymentLines`);
      const line = (cur.paymentLines || []).find((p)=>(p.purchaseOrderPaymentHistoryLineId || p.salesOrderPaymentHistoryLineId) === lid);
      if (!line) throw new Error("Esa línea de pago no existe en inFlow para " + x.order_number);
      if (tipo === "po") await d.pullPO(sql, id);
      else await d.pullOrder(sql, id); // espejo inFlow → Supabase (mismo id; sin cola)
      const y = await doc(tipo);
      const ok = tipo === "po" ? (await sql`select 1 from app.po_payments where inflow_id=${lid}`).length : (await sql`select 1 from app.so_payments where inflow_id=${lid}`).length;
      if (!ok) throw new Error("No se reflejó en Supabase");
      const out = {
        numero: x.order_number,
        monto: Number(line.amount),
        pagado: Number(y.amount_paid),
        saldo: Number(y.balance),
        inflow_pagado: Number(cur.amountPaid),
        inflow_saldo: Number(cur.balance)
      };
      await audit(x.order_number, out, true);
      return out;
    }
    if (op === "ag_set_factura") {
      const tipo = b.tipo === "so" ? "so" : b.tipo === "po" ? "po" : "";
      if (!tipo) throw new Error("tipo debe ser po o so");
      const num = String(b.factura || "").trim().slice(0, 60);
      if (!num) throw new Error("Falta factura");
      const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || "") ? b.fecha : null;
      const monto = b.monto == null || b.monto === "" || isNaN(Number(b.monto)) ? null : mcRound(Number(b.monto) * 100) / 100;
      let out;
      if (tipo === "po") {
        const x = await doc("po");
        if (!x) throw new Error("OC no existe");
        const cur = await sql`select numero, fecha::text fecha, monto::float monto, link, fuente from app.po_invoices where purchase_order_id=${x.id} order by slot nulls last, id`;
        const i = cur.findIndex((f)=>f.numero === num);
        if (i >= 0) {
          cur[i].fecha = fecha || cur[i].fecha;
          cur[i].monto = monto ?? cur[i].monto;
        } else cur.push({
          numero: num,
          fecha,
          monto,
          link: null,
          fuente: "SECRE"
        });
        const r = await d.self({
          op: "po_facturas_save",
          actor: "SECRE",
          id: x.id,
          facturas: cur
        });
        if (!r.ok) throw new Error(r.error || "no se pudo guardar");
        out = {
          orden: x.order_number,
          facturas: r.facturas,
          outbox: r.outbox,
          nota: i >= 0 ? "ya existía; actualizada" : "agregada"
        };
      } else out = await setFacturaSO(sql, String(b.order_number || b.id || ""), {
        numero: num,
        fecha,
        monto
      }, "SECRE", "SECRE");
      await audit(out.orden, out, true);
      return out;
    }
    if (op === "ag_facturar") {
      const num = normSRI(b.factura);
      if (!num) throw new Error("Falta factura");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha || ""))) throw new Error("fecha debe ser AAAA-MM-DD");
      const x = await doc("so");
      if (!x) throw new Error("OV no existe");
      if (x.is_quote) throw new Error("Es una cotización");
      if (x.is_cancelled) throw new Error("OV cancelada");
      let cd;
      if (b.vencimiento != null && b.vencimiento !== "") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.vencimiento))) throw new Error("vencimiento debe ser AAAA-MM-DD");
        cd = Math.round((Date.parse(b.vencimiento) - Date.parse(b.fecha)) / 864e5);
        if (b.dias_credito != null && b.dias_credito !== "" && Number(b.dias_credito) !== cd) throw new Error(`dias_credito ${b.dias_credito} no cuadra con vencimiento (${cd} días)`);
      } else if (b.dias_credito != null && b.dias_credito !== "") cd = Math.round(Number(b.dias_credito));
      else {
        const [c] = await sql`select credit_days from app.customers where id=${x.customer_id}`;
        cd = Number(c?.credit_days || 0);
      }
      if (!(cd >= 0 && cd <= 365)) throw new Error("Días de crédito inválidos");
      if (b.monto != null && b.monto !== "") {
        const m = r2(b.monto);
        if (Math.abs(m - r2(x.total)) > 0.05 + 1e-9) throw new Error(`monto ${m} no coincide con el total de la OV ${r2(x.total)} (±0.05)`);
      }
      const [prev] = await sql`select * from app.so_invoices where sales_order_id=${x.id}`;
      if (DRY) return {
        dry_run: true,
        cambia: true,
        orden: x.order_number,
        factura: num,
        fecha: b.fecha,
        dias_credito: cd,
        vencimiento: new Date(Date.parse(b.fecha) + cd * 864e5).toISOString().slice(0, 10),
        refacturada: !!prev,
        factura_anterior: prev ? prev.numero_sri || null : null,
        nota: "Simulación: no se facturó ni se escribió nada"
      };
      const cf1 = String(x.custom_fields?.custom1 || "");
      if (prev || x.is_invoiced && x.factura_sri) {
        const adj = await sql`select id, nombre, created_at from app.doc_attachments where order_id=${x.id} and coalesce(fuente,'')<>'EntregaTmp' order by id` /* b438 */ ;
        await sql`insert into app.so_invoice_history(sales_order_id, numero_sri, invoiced_date, credit_days, total, custom1_prev, attachments, replaced_by, nuevo_numero)
          values (${x.id}, ${prev?.numero_sri || x.factura_sri || null}, ${prev?.invoiced_date || null}, ${prev?.credit_days ?? null}, ${prev?.total ?? x.total}, ${cf1 || null}, ${sql.json(adj)}, ${AG}, ${num})`;
      } else if (cf1 && cf1 !== num) await sql`insert into app.so_invoice_history(sales_order_id, custom1_prev, replaced_by, nuevo_numero, total) values (${x.id}, ${cf1}, ${AG}, ${num}, ${x.total})`; // nota previa de custom1
      await sql`update app.sales_orders set custom_fields=coalesce(custom_fields,'{}'::jsonb) || ${sql.json({
        custom1: num
      })} where id=${x.id}`;
      const r = await d.self({
        op: "invoice",
        actor: AG,
        id: x.id,
        fecha: b.fecha,
        credit_days: cd,
        numero_sri: num
      });
      if (!r.ok) throw new Error(r.error || "no se pudo facturar");
      const y = await doc("so");
      const venc = new Date(Date.parse(b.fecha) + cd * 864e5).toISOString().slice(0, 10);
      const hist = await sql`select id, numero_sri as factura_anterior, nuevo_numero, invoiced_date, credit_days, total::float total, custom1_prev, replaced_by, replaced_at, accion, motivo from app.so_invoice_history where sales_order_id=${x.id} order by id`;
      const ant = prev ? prev.numero_sri || prev.custom1_prev || x.factura_sri || null : hist.length ? hist[hist.length - 1].factura_anterior || hist[hist.length - 1].custom1_prev : null;
      const out = {
        orden: x.order_number,
        factura: num,
        fecha: b.fecha,
        dias_credito: cd,
        vencimiento: venc,
        total: r2(y.total),
        facturada: !!y.is_invoiced,
        refacturada: !!prev,
        factura_anterior: ant || null,
        historial: prev ? "la factura anterior quedó en historial" : null,
        historial_facturas: hist,
        inflow: inflowOffSync() ? "solo Minecore" : "en cola (se envía y se relee en ~1 min)"
      };
      await audit(x.order_number, out, true);
      return out;
    }
    if (op === "ag_adjunto_eliminar") {
      // r504: equivalente de agente a «Eliminar» en Documentos. Mismas reglas: solo lo que subió el agente (SECRE); borrado lógico con auditoría.
      // { tipo:'so'|'po'|'plo', order_number, att_id (doc_attachments.id, el «id» que devuelve ag_adjuntar) | file_id (adjunto espejo inFlow), motivo }
      const fid = b.file_id != null && b.att_id == null;
      const out = await eliminarAdjunto(sql, {
        tipo: String(b.tipo || "so"),
        orden: String(b.order_number || b.orden || "") || null,
        src: fid ? "inflow" : "mc",
        id: fid ? b.file_id : b.att_id,
        actor: "SECRE",
        esAdmin: false,
        motivo: b.motivo || null,
        via: "agente"
      });
      if (!out.ya_eliminado) await audit(out.orden, {
        op: "ag_adjunto_eliminar",
        ...out
      }, true);
      return out;
    }
    if (op === "ag_adjuntar") {
      if (b.tipo === "gasto") b.tipo = "plo";
      if (b.path && !b.base64) throw new Error("La función no lee rutas locales: envía el archivo en base64 (campo base64)");
      const out = await guardarAdjunto(sql, String(b.tipo || ""), String(b.tipo === "plo" ? b.id || b.codigo || b.plo_id || (b.ruc && b.factura ? b.ruc + "|" + b.factura : "") : b.order_number || b.id || ""), b.nombre, b.base64, "SECRE", "SECRE");
      await audit(out.orden, out, true);
      return out;
    }
    if (op === "ag_fac_ingest") {
      const __fr = await (async ()=>{
        if (b.ia_solicitada === true) {
          const on = await iaEnabled(sql);
          const raw = String(b.base64 || "").replace(/\s/g, "");
          if (on && raw) {
            const bytes = Uint8Array.from(atob(raw), (c)=>c.charCodeAt(0));
            const mime = /\.xml$/i.test(String(b.nombre || "")) ? "application/xml" : "application/pdf";
            const ia = await leerFacConIa(sql, {
              bytes,
              documento: "FAC " + (b.factura || b.nombre || "s/n"),
              message_id: b.msg_id || null,
              mime
            });
            if (ia.data) {
              for (const k of [
                "factura",
                "autorizacion",
                "fecha_emision",
                "fecha_autorizacion",
                "so_number",
                "total",
                "plazo_dias",
                "ruc_emisor",
                "cliente",
                "ruc_cliente",
                "anulada"
              ]){
                if (b[k] == null || b[k] === "") b[k] = ia.data[k];
              }
              b.lector = "ia";
            }
          }
        }
        let __fb = null;
        if (!String(b.so_number || "").trim() && !b.anulada) {
          const rc = String(b.ruc_cliente || "").replace(/\D/g, ""), tt = mcRound(Number(b.total) * 100) / 100;
          if (rc.length >= 10 && isFinite(tt)) {
            const cs = await sql`select distinct s.order_number from app.wa_conta_outbox w join app.sales_orders s on trim(s.order_number)=trim(w.so_number) join app.customers c on c.id=s.customer_id
            where w.status in ('pending','sent') and not s.is_quote and not coalesce(s.is_cancelled,false) and not coalesce(s.is_invoiced,false)
              and regexp_replace(coalesce(c.ruc,''),'\D','','g')=${rc} and abs(s.total::numeric - ${tt}) <= 0.05`;
            __fb = {
              ruc_cliente: rc,
              candidatas: cs.map((c)=>String(c.order_number).trim())
            };
            if (cs.length === 1) b.so_number = __fb.candidatas[0];
          }
        }
        const __o = await (async ()=>{
          const num = normSRI(b.factura);
          // b486: OV canónica aunque llegue con espacios/guiones raros/OCR (MCOR SO 1269 - 1 → MCOR-SO-001269-1)
          const so = (()=>{
            const r0 = String(b.so_number || "").trim().toUpperCase();
            const m = r0.match(/MCOR[\s\-\u2010-\u2015_.]*S\s*[O0][\s\-\u2010-\u2015_.]*(\d{4,7})((?:\s*[\-\u2010-\u2015]\s*\d{1,2})*)/);
            return m ? "MCOR-SO-" + m[1].padStart(6, "0") + (m[2].match(/\d{1,2}/g) || []).map((n)=>"-" + Number(n)).join("") : r0;
          })();
          const aut = String(b.autorizacion || "").replace(/\D/g, "");
          const reg = async (estado, motivo, det = {})=>{
            if (b.lector === "ia" && estado === "revisar" && !String(motivo || "").startsWith("revisar (leída por IA)")) motivo = "revisar (leída por IA): " + motivo;
            det = {
              ...det,
              ...b.lector === "ia" ? {
                lector: "ia"
              } : {}
            };
            if (b.dry_run !== true) await sql`insert into app.fac_ingest ${sql({
              fuente: String(b.fuente || "whatsapp"),
              msg_id: b.msg_id || null,
              archivo: b.nombre || null,
              factura: num || null,
              autorizacion: aut || null,
              so_number: so || null,
              total: b.total ?? null,
              fecha_emision: b.fecha_emision || null,
              fecha_autorizacion: b.fecha_autorizacion || null,
              plazo_dias: b.plazo_dias ?? null,
              estado,
              motivo,
              detalle: sql.json(det)
            })}`;
            return {
              estado,
              motivo,
              factura: num,
              orden: so,
              ...det
            };
          };
          if (!num) return await reg("revisar", "PDF sin número de factura");
          if (b.anulada === true) return await reg("revisar", "El documento dice ANULADA: no se registra");
          if (!so) return await reg("revisar", "El RIDE no trae ORDEN DE VENTA");
          if (aut) {
            const [ya] = await sql`select id, so_number from app.fac_ingest where autorizacion=${aut} and estado='aplicada'`;
            if (ya) return {
              estado: "duplicada",
              motivo: "Esa autorización ya se aplicó a " + ya.so_number,
              factura: num,
              orden: so
            };
          }
          const tot = r2(b.total);
          // la OV del RIDE puede estar partida en Minecore/inFlow (MCOR-SO-001044-4-2…): se elige la parte por total (±0.05), primero la que ya tiene esta factura, luego las sin factura
          const cands = await sql`select s.*, i.numero_sri inv_num, i.invoiced_date inv_fecha from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id
        where (trim(s.order_number)=${so} or s.order_number like ${so + "-%"}) and not s.is_quote and not coalesce(s.is_cancelled,false) order by s.order_number`;
          // b486: si el RIDE trae una parte (-N) que no existe, se buscan las partes hermanas de la OV base (se elige por total abajo)
          if (!cands.length && /-\d+$/.test(so) && /^MCOR-SO-\d+-/.test(so)) {
            const base = so.match(/^MCOR-SO-\d+/)[0];
            cands.push(...await sql`select s.*, i.numero_sri inv_num, i.invoiced_date inv_fecha from app.sales_orders s left join app.so_invoices i on i.sales_order_id=s.id
        where (trim(s.order_number)=${base} or s.order_number like ${base + "-%"}) and not s.is_quote and not coalesce(s.is_cancelled,false) order by s.order_number`);
          }
          if (!cands.length) return await reg("revisar", "OV " + so + " no existe en Minecore");
          const sn = (v)=>{
            try {
              return normSRI(v || "");
            } catch (_) {
              return "";
            }
          };
          const fnum = (c)=>sn(c.inv_num || c.factura_sri) || sn(c.custom_fields?.custom1);
          const okT = cands.filter((c)=>Math.abs(r2(c.total) - tot) <= 0.05 + 1e-9);
          let pick = okT.filter((c)=>fnum(c) === num);
          if (!pick.length) pick = okT.filter((c)=>!fnum(c));
          if (!pick.length && okT.length === 1) pick = okT;
          if (pick.length !== 1) {
            const ex = cands.find((c)=>String(c.order_number).trim() === so);
            if (!okT.length) return await reg("revisar", `Total RIDE ${tot} no cuadra (±0.05) con ${so}${cands.length > 1 ? " ni sus partes" : ""}: ` + cands.slice(0, 6).map((c)=>c.order_number + " $" + r2(c.total) + (fnum(c) ? " (" + fnum(c) + ")" : "")).join(", "), {
              delta: ex ? r2(tot - r2(ex.total)) : null
            });
            return await reg("revisar", "Varias partes posibles: " + pick.concat(pick.length ? [] : okT).map((c)=>c.order_number + (fnum(c) ? " (" + fnum(c) + ")" : "")).join(", "));
          }
          const x = pick[0];
          const delta = r2(tot - r2(x.total));
          const soReal = String(x.order_number).trim();
          if (!(Math.abs(delta) <= 0.05 + 1e-9)) return await reg("revisar", `Total RIDE ${tot} vs OV ${r2(x.total)} (dif ${delta} > ±0.05)`, {
            delta
          });
          if (b.lector === "ia") {
            const [tick] = await sql`select id, status from app.wa_conta_outbox where trim(so_number)=${soReal} and status in ('pending','sent') order by id desc limit 1`;
            if (!tick && x.is_invoiced) return await reg("revisar", soReal + " no tiene ticket abierto ni está pendiente de facturar");
          }
          const fe = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha_emision || "") ? b.fecha_emision : null, fa = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha_autorizacion || "") ? b.fecha_autorizacion : fe;
          if (!fa) return await reg("revisar", "Sin fecha de emisión/autorización");
          const pl = b.plazo_dias == null || b.plazo_dias === "" ? null : Math.round(Number(b.plazo_dias));
          const venc = pl != null && fe ? new Date(Date.parse(fe) + pl * 864e5).toISOString().slice(0, 10) : null; // regla EFCH: vence = emisión + plazo del RIDE
          const actual = fnum(x);
          const misma = actual === num, reemplaza = !!actual && !misma;
          const invF = x.inv_fecha instanceof Date ? x.inv_fecha.toISOString().slice(0, 10) : String(x.inv_fecha || "").slice(0, 10); /* r503: antes comparaba "Tue Oct 20" (Date→String) con "2026-10-21" y siempre mandaba a revisar */ 
          if (reemplaza && invF && fa < invF) return await reg("revisar", `La OV ya tiene ${actual} (más nueva, ${invF}) que ${num}: no se pisa`);
          const plan = {
            orden: soReal,
            orden_ride: so,
            factura: num,
            anterior: actual || null,
            accion: misma ? "solo adjuntar (ya registrada)" : reemplaza ? "reemplazar factura anterior" : "facturar",
            fecha: fa,
            vencimiento: venc,
            plazo_dias: pl,
            delta
          };
          if (b.dry_run === true) return {
            estado: "simulada",
            ...plan
          };
          let fac = null, quitados = [];
          if (!misma || !x.is_invoiced) fac = await agent({
            op: "ag_facturar",
            order_number: soReal,
            factura: num,
            fecha: fa,
            ...venc ? {
              vencimiento: venc
            } : {},
            monto: tot
          }, sql, d);
          if (reemplaza) {
            /* r503: regex con \\y (en Postgres \\b es backspace, nunca quitaba el PDF viejo) */ /* r503: regex con \\y (en Postgres \\b es backspace, nunca quitaba el PDF viejo) */ const dig = actual.split("-").pop().replace(/^0+/, ""); // la anterior queda en so_invoice_history (con lista de adjuntos); su PDF sale de la OV
            {
              const viejos = await sql`select id, nombre, storage_path from app.doc_attachments where tipo='so' and order_id=${x.id} and mime='application/pdf' and (nombre ~* ${"FAC[^0-9]*0*" + dig + "\\y"} or nombre ilike ${"%" + actual + "%"})`;
              for (const v of viejos){
                await eliminarAdjunto(sql, {
                  tipo: "so",
                  src: "mc",
                  id: v.id,
                  actor: AG || "SECRE",
                  esAdmin: true,
                  motivo: `Factura ${actual} reemplazada por ${num}`,
                  via: "fac_ingest"
                });
                quitados.push(v);
              }
            }
          }
          let adj = null;
          if (b.base64) {
            const by = Uint8Array.from(atob(String(b.base64).replace(/\s/g, "")), (c)=>c.charCodeAt(0));
            const sha = [
              ...new Uint8Array(await crypto.subtle.digest("SHA-256", by))
            ].map((z)=>z.toString(16).padStart(2, "0")).join("");
            const [ya] = await sql`select id from app.doc_attachments where tipo='so' and order_id=${x.id} and sha256=${sha}`; // mismo PDF con otro nombre (p. ej. lo subió SECRE) = no se duplica
            const ext = /\.xml$/i.test(String(b.nombre || "")) ? "xml" : "pdf";
            adj = ya ? {
              id: ya.id,
              duplicado: true
            } : await agent({
              op: "ag_adjuntar",
              tipo: "so",
              order_number: soReal,
              nombre: "FAC-" + num.split("-").pop().replace(/^0+/, "") + "." + ext,
              base64: b.base64
            }, sql, d);
          }
          return await reg("aplicada", plan.accion, {
            ...plan,
            facturar: fac,
            adjunto: adj ? {
              id: adj.id,
              duplicado: adj.duplicado
            } : null,
            pdf_anterior_quitado: quitados.map((q)=>q.nombre)
          });
        })();
        if (__fb) {
          __o.match_por = __fb.candidatas.length === 1 ? "ruc+total" : null;
          __o.candidatas_ruc = __fb.candidatas;
          if (__fb.candidatas.length !== 1 && __o.estado === "revisar") __o.motivo = "El RIDE no trae ORDEN DE VENTA y por RUC " + __fb.ruc_cliente + " + total hay " + (__fb.candidatas.length ? __fb.candidatas.length + " OV posibles (" + __fb.candidatas.join(", ") + ")" : "0 OV con Solicitar factura pendiente") + ": no se adivina";
        }
        return __o;
      })();
      try {
        if (b.dry_run !== true && __fr && __fr.estado !== "simulada") {
          const f = __fr.factura || b.factura || b.nombre || "?", o = __fr.orden || b.so_number || "sin OV";
          const tipo = __fr.estado === "aplicada" ? String(__fr.accion || "").startsWith("reemplazar") ? "fac_reemplazo" : "fac_aplicada" : __fr.estado === "duplicada" ? "fac_duplicada" : "fac_revisar";
          const tx = tipo === "fac_aplicada" ? `Factura ${f} aplicada a ${o}${__fr.match_por ? " (por RUC + total)" : ""}${__fr.vencimiento ? ", vence " + __fr.vencimiento : ""}${__fr.delta ? ", dif " + __fr.delta : ""}.` : tipo === "fac_reemplazo" ? `Factura ${f} reemplazó a ${__fr.anterior} en ${o}${__fr.vencimiento ? ", vence " + __fr.vencimiento : ""}.` : tipo === "fac_duplicada" ? `Factura ${f} llegó de nuevo: ${__fr.motivo || "ya aplicada"}. No se volvió a aplicar.` : `Revisar factura ${f} (${o}): ${__fr.motivo || "no se pudo aplicar"}.`;
          await sql`insert into app.avisos(tipo,ref,texto,destino) values (${tipo},${f + "|" + o},${(String(b.fuente || "").startsWith("migo") ? "Migo · " : "Conta WhatsApp · ") + tx /* t2201u: el aviso dice de dónde vino la factura */ },${"vov"}) on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto, created_at=now()`;
          __fr.aviso = tipo;
        }
      } catch (e) {
        __fr.aviso_error = String(e?.message || e).slice(0, 200);
      }
      /* t2219u: al aplicar o reemplazar una factura, invalidar el resumen del dashboard (si no, hasta 10 min de caché con Facturado $0) */ if (__fr && __fr.estado === "aplicada") {
        try {
          await sql`delete from app.dash_cache where key like 'dash_home|%' or key like 'hoy|%' or key like 'mes|%' or key like 'semana|%' or key like 'anio|%'`;
        } catch (_e) {}
      }
      return __fr;
    }
    if (op === "ag_revertir_pago") {
      const out = await revertirPago(b, sql, d.self, AG);
      await audit(out.orden, out, true);
      return out;
    }
    throw new Error("Operación no permitida para agentes");
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 300);
    await audit(String(b.id || b.order_number || ""), {
      error: msg
    }, false).catch(()=>null);
    throw new Error(msg);
  }
}
// b326: revertir un pago aplicado (incl. Retención) — SECRE (x-agent-token) y bots (x-bots-token). dry_run:true no escribe.
// Usa las mismas ops de admin (payment_delete / po_payment_delete): recalcula saldo/estado y quita esa línea en inFlow por la cola (espejo, sin pagos fantasma).
export async function revertirPago(b, sql, self, actor) {
  const tipo = b.tipo === "so" ? "so" : b.tipo === "po" ? "po" : "";
  if (!tipo) throw new Error("tipo debe ser po o so");
  const num = String(b.order_number || "").trim();
  const ref = String(b.referencia || "").trim();
  const motivo = String(b.motivo || "").trim();
  if (!num) throw new Error("Falta order_number");
  if (!ref) throw new Error("Falta referencia");
  if (!motivo && b.dry_run !== true) throw new Error("Falta motivo");
  const [x] = tipo === "po" ? await sql`select id, order_number, total::float total, amount_paid::float pagado, balance::float saldo, payment_status from app.purchase_orders where trim(order_number)=${num}` : await sql`select id, order_number, total::float total, amount_paid::float pagado, balance::float saldo, payment_status from app.sales_orders where trim(order_number)=${num}`;
  if (!x) throw new Error("Documento no existe: " + num);
  const pagos = tipo === "po" ? await sql`select id, inflow_id, amount::float amount, date_paid, payment_method, reference_number, remarks from app.po_payments where purchase_order_id=${x.id}` : await sql`select id, inflow_id, amount::float amount, date_paid, payment_method, reference_number, remarks from app.so_payments where sales_order_id=${x.id}`;
  let m = pagos.filter((p)=>String(p.reference_number || "").trim().toUpperCase() === ref.toUpperCase());
  if (b.pay_id) m = m.filter((p)=>p.id === String(b.pay_id));
  if (!m.length) {
    const [ya] = await sql`select id, at, actor, motivo, pago from app.pago_reversiones where tipo=${tipo} and doc_id=${x.id} and upper(referencia)=${ref.toUpperCase()} order by id desc limit 1`;
    if (ya) return {
      orden: x.order_number,
      ya_revertido: true,
      reversion: ya,
      nota: "ya estaba revertido; nada que hacer"
    };
    throw new Error(`Referencia ${ref} no encontrada en ${x.order_number}`);
  }
  if (m.length > 1) throw new Error(`Hay ${m.length} pagos con referencia ${ref}; indica pay_id (${m.map((p)=>p.id + " $" + p.amount).join(", ")})`);
  const p = m[0];
  const nuevoPagado = mcRound((x.pagado - p.amount) * 100) / 100, nuevoSaldo = mcRound((x.saldo + p.amount) * 100) / 100;
  const estado = nuevoPagado <= 0.004 ? "unpaid" : nuevoSaldo > 0.05 ? "partial" : "paid";
  const plan = {
    orden: x.order_number,
    tipo,
    pago: p,
    antes: {
      pagado: x.pagado,
      saldo: x.saldo,
      estado_pago: x.payment_status
    },
    despues_estimado: {
      pagado: nuevoPagado,
      saldo: nuevoSaldo,
      estado_pago: estado
    },
    inflow: inflowOffSync() ? "solo Minecore" : p.inflow_id ? "se quitará la línea de pago " + p.inflow_id + " en inFlow (cola, con relectura)" : "pago sin id inFlow: se reenvía la lista de pagos actual"
  };
  if (b.dry_run === true) return {
    dry_run: true,
    ...plan
  };
  await sql`insert into app.pago_reversiones(tipo,doc_id,order_number,referencia,pay_id,motivo,actor,antes,pago) values (${tipo},${x.id},${x.order_number},${ref},${p.id},${motivo},${actor},${sql.json(plan.antes)},${sql.json(p)})`;
  const r = await self(tipo === "po" ? {
    op: "po_payment_delete",
    actor,
    id: x.id,
    pay_id: p.id
  } : {
    op: "payment_delete",
    actor,
    id: x.id,
    pay_id: p.id
  });
  if (!r.ok) {
    await sql`delete from app.pago_reversiones where tipo=${tipo} and doc_id=${x.id} and pay_id=${p.id}`;
    throw new Error(r.error || "no se pudo revertir");
  }
  const [y] = tipo === "po" ? await sql`select amount_paid::float pagado, balance::float saldo, payment_status from app.purchase_orders where id=${x.id}` : await sql`select amount_paid::float pagado, balance::float saldo, payment_status from app.sales_orders where id=${x.id}`;
  if (tipo === "so") await relinkBanco(sql, x.id, x.order_number, p).catch(()=>null); // r573
  await sql`update app.pago_reversiones set despues=${sql.json(y)}, outbox=${sql.json(r.outbox ?? null)} where tipo=${tipo} and doc_id=${x.id} and pay_id=${p.id}`;
  return {
    ...plan,
    despues: {
      pagado: y.pagado,
      saldo: y.saldo,
      estado_pago: y.payment_status
    },
    revertido: true,
    inflow: inflowOffSync() ? "solo Minecore" : "en cola (se envía y se relee en ~1 min)"
  };
}
// Buzón de bots (token compartido AGENT_BOTS_TOKEN): solo leer pendientes y responder; auditado.
export async function botsInbox(b, sql, d) {
  const op = String(b.op || "");
  const bot = U(b.bot_id);
  const DRY = dryGuard(b); // r545
  const audit = async (res, ok)=>DRY ? null : sql`insert into app.agent_audit(agent,op,doc,request,result,ok) values (${"BOT:" + (bot || "?")},${op},${b.id ? String(b.id) : null},${sql.json(b)},${sql.json(res ?? null)},${ok})`;
  try {
    if (!bot) throw new Error("bot_id requerido");
    if (op === "ag_inbox_list") {
      const st = [
        "pendiente",
        "leído",
        "respondido",
        "todos"
      ].includes(b.status) ? b.status : "pendiente";
      const rows = await sql`select id, from_user, message, created_at, status, reply, replied_at from app.bot_inbox where bot_id=${bot} and (${st}='todos' or status=${st}) order by id limit ${Math.min(Number(b.limit) || 50, 200)}`;
      if (b.marcar_leido !== false) {
        const ids = rows.filter((r)=>r.status === "pendiente").map((r)=>r.id);
        if (ids.length) await sql`update app.bot_inbox set status='leído' where id = any(${ids}::bigint[]) and status='pendiente'`;
      }
      await audit({
        n: rows.length
      }, true);
      return {
        mensajes: rows
      };
    }
    if (op === "ag_inbox_reply") {
      const txt = String(b.reply || "").trim();
      if (!txt) throw new Error("reply vacío");
      if (txt.length > 8000) throw new Error("reply demasiado largo");
      const [m] = await sql`update app.bot_inbox set reply=${txt}, status='respondido', replied_at=now() where id=${Number(b.id)} and bot_id=${bot} returning id, status, replied_at`;
      if (!m) throw new Error("mensaje no existe para este bot");
      await audit({
        id: m.id
      }, true);
      return m;
    }
    if (op === "ag_wa_outbox_list") {
      const st = [
        "pending",
        "sent",
        "error",
        "todos"
      ].includes(b.status) ? b.status : "pending";
      const rows = await sql`select id, so_number, pdf_url, wa_message_id, requested_by, requested_at, status, sent_at, error from app.wa_conta_outbox where (${st}='todos' or status=${st}) order by id limit ${Math.min(Number(b.limit) || 50, 200)}`;
      await audit({
        n: rows.length
      }, true);
      return {
        solicitudes: rows
      };
    }
    if (op === "ag_wa_outbox_mark") {
      const st = String(b.status || "");
      if (![
        "sent",
        "error"
      ].includes(st)) throw new Error("status debe ser sent o error");
      const [m] = await sql`update app.wa_conta_outbox set status=${st}, sent_at=${st === "sent" ? new Date() : null}, error=${st === "error" ? String(b.error || "error").slice(0, 500) : null} where id=${Number(b.id)} and status='pending' returning id, so_number, status, sent_at, error`;
      if (!m) throw new Error("solicitud no existe o ya no está pendiente");
      await audit({
        id: m.id,
        status: m.status
      }, true);
      return m;
    }
    if (op === "ag_revertir_pago") {
      if (!d) throw new Error("no disponible");
      const out = await revertirPago(b, sql, d.self, "BOT:" + bot);
      await audit(out, true);
      return out;
    }
    throw new Error("Operación no permitida para el buzón");
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 300);
    await audit({
      error: msg
    }, false).catch(()=>null);
    throw new Error(msg);
  }
}
// r573: al revertir un pago, el movimiento bancario que lo apuntaba pasa al pago vigente con la misma referencia/monto (o se quita el vínculo)
export async function relinkBanco(sql, soId, orderNumber, p) {
  const mvs = await sql`select id, applied from app.bank_movements where applied::text like ${"%" + p.id + "%"}`;
  const out = [];
  for (const mv of mvs){
    const ap = Array.isArray(mv.applied) ? mv.applied : [];
    const nuevo = [];
    for (const e of ap){
      if (!Array.isArray(e?.pay_ids) || !e.pay_ids.includes(p.id)) {
        nuevo.push(e);
        continue;
      }
      const resto = e.pay_ids.filter((i)=>i !== p.id);
      const [alt] = await sql`select id from app.so_payments where sales_order_id=${soId} and amount=${p.amount} and upper(trim(coalesce(reference_number,'')))=upper(trim(${p.reference_number || ""})) and not (id = any(${resto}::uuid[])) order by line_num limit 1`;
      nuevo.push({
        ...e,
        pay_ids: alt ? [
          alt.id,
          ...resto
        ] : resto,
        relink_r573: alt ? "reapuntado" : "pago revertido"
      });
    }
    await sql`update app.bank_movements set applied=${sql.json(nuevo)}, updated_at=now() where id=${mv.id}`;
    out.push({
      id: mv.id,
      antes: ap,
      despues: nuevo
    });
  }
  return out;
}
