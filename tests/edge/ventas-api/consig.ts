import { mcRound } from './round.ts';
// consig.ts — b276: Consignación, Alquiler y Actas desde Supabase (antes: hojas Transfers/Stock_Ubicacion/Consig_Ext).
// Lo que el cliente tiene = stock_levels en CONSIGNACIÓN / EN ALQUILER; cada lote sale de las actas (transferencias de entrada), la más nueva primero.
// Cliente de cada sububicación: asignación manual (app.consig_clientes) → cliente del acta (inFlow custom2 / inv_docs.cliente) → la sububicación.
const N = (s)=>String(s || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const r2 = (x)=>mcRound(x * 100) / 100;
export async function consig(op, b, sql, actor) {
  if (!/^consig_/.test(op)) return null;
  if (op === "consig_data") {
    const esAdmin = !!b.admin, empresa = String(b.empresa || "").trim();
    if (!esAdmin && !empresa) throw new Error("Tu cuenta aún no está vinculada a una empresa.");
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
    const dias = (f)=>f ? Math.max(0, Math.round((Date.parse(hoy) - Date.parse(f)) / 864e5)) : 0;
    const stock = await sql`select s.product_id pid, l.name loc, trim(s.sublocation) sub, sum(s.quantity)::float q,
        case when l.name ilike '%consig%' then 'consig' else 'alq' end amb, p.sku, p.name nombre, coalesce(v.img,'') img, coalesce(v.categoria,'Sin categoría') cat
      from app.stock_levels s join app.locations l on l.id=s.location_id join app.products p on p.id=s.product_id left join app.v_inventario_portal v on v."productId"=p.id
      where (l.name ilike '%consig%' or l.name ilike '%alquil%') group by 1,2,3,5,6,7,8,9 having sum(s.quantity)>0.0001`;
    const actas = await sql`select m.doc_id, coalesce(m.doc_number,'') acta, (m.at at time zone 'America/Guayaquil')::date::text fecha, upper(trim(m.sublocation)) sub, m.product_id pid, m.qty::float q,
        case when l.name ilike '%consig%' then 'consig' else 'alq' end amb, l.name loc, p.sku, p.name nombre, coalesce(v.img,'') img,
        coalesce(nullif(trim(t.cliente),''), nullif(trim(d.cliente),''), '') cli, coalesce(nullif(trim(t.ruc_cliente),''), d.ruc, '') ruc, coalesce(nullif(trim(t.tipo_documento),''), d.tipo_documento, '') tipo, coalesce(t.remarks, d.remarks, '') obs
      from app.stock_moves m join app.locations l on l.id=m.location_id join app.products p on p.id=m.product_id left join app.v_inventario_portal v on v."productId"=p.id
        left join app.hist_inflow_stock_transfers t on t.inflow_id=m.doc_id left join app.inv_docs d on d.id=m.doc_id or d.inflow_id=m.doc_id
      where m.doc_type='transfer_in' and (l.name ilike '%consig%' or l.name ilike '%alquil%') and not coalesce(t.is_cancelled,false) order by m.at desc`;
    const asig = {};
    for (const x of (await sql`select upper(trim(sublocation)) s, cliente from app.consig_clientes`))asig[N(x.s)] = x.cliente;
    const cliSub = {};
    for (const a of actas)if (a.cli && !cliSub[a.amb + "|" + a.sub]) cliSub[a.amb + "|" + a.sub] = a.cli;
    const cliDe = (amb, sub)=>asig[N(sub)] || cliSub[amb + "|" + String(sub).toUpperCase()] || (sub ? sub.replace(/^CONSIGNACI[OÓ]N\s*/i, "") : "(sin cliente)");
    const lotesDe = {};
    for (const a of actas)(lotesDe[a.amb + "|" + a.sub + "|" + a.pid] ||= []).push(a);
    const extMap = {};
    const extPend = [];
    for (const x of (await sql`select * from app.consig_ext`)){
      extMap[x.key] = String(x.estado || "").toUpperCase();
      if (extMap[x.key] === "SOLICITADA") extPend.push({
        key: x.key,
        empresa: x.empresa,
        item: x.item,
        acta: x.acta,
        por: x.por,
        fecha: x.fecha
      });
    }
    const porCli = {};
    const enPoder = {};
    for (const s of stock){
      const cli = cliDe(s.amb, s.sub);
      let rem = s.q;
      const lots = [];
      for (const a of lotesDe[s.amb + "|" + String(s.sub).toUpperCase() + "|" + s.pid] || []){
        if (rem <= 1e-4) break;
        const take = Math.min(rem, a.q);
        lots.push({
          acta: a.acta || "(sin número)",
          fecha: a.fecha,
          qty: r2(take),
          dias: dias(a.fecha)
        });
        enPoder[a.acta + "|" + s.pid] = (enPoder[a.acta + "|" + s.pid] || 0) + take;
        rem -= take;
      }
      if (rem > 1e-4) lots.push({
        acta: "(sin acta registrada)",
        fecha: "",
        qty: r2(rem),
        dias: 0
      });
      const it = {
        nombre: s.nombre,
        sku: s.sku,
        img: s.img,
        categoria: s.cat,
        total: r2(s.q),
        lotes: lots,
        diasMax: Math.max(...lots.map((l)=>l.dias)),
        ubicacion: s.loc,
        sububicacion: s.sub
      };
      for (const l of lots){
        l.key = cli + "|" + s.sku + "|" + l.acta;
        l.ext = extMap[l.key] || "";
      }
      const pc = porCli[cli] ||= {
        consignacion: [],
        alqProy: {}
      };
      if (s.amb === "consig") pc.consignacion.push(it);
      else (pc.alqProy[s.sub || "SIN PROYECTO"] ||= []).push(it);
    }
    const armar = (pc)=>{
      pc.consignacion.sort((a, b)=>b.diasMax - a.diasMax);
      return Object.keys(pc.alqProy).sort().map((pr)=>({
          proyecto: pr,
          items: pc.alqProy[pr].sort((a, b)=>b.diasMax - a.diasMax)
        }));
    };
    const AM = {};
    for (const a of actas){
      const k = a.acta || a.doc_id;
      const cli = asig[N(a.sub)] || a.cli || cliDe(a.amb, a.sub);
      const x = AM[k] ||= {
        acta: a.acta || "(sin número)",
        fecha: a.fecha,
        cliente: cli,
        ruc: a.ruc,
        tipo: a.tipo,
        ambito: a.amb,
        sububicacion: a.sub,
        obs: a.obs,
        lineas: [],
        unidades: 0,
        enPoder: 0
      };
      const ep = Math.min(a.q, enPoder[a.acta + "|" + a.pid] || 0);
      if (ep) enPoder[a.acta + "|" + a.pid] -= ep;
      x.lineas.push({
        sku: a.sku,
        nombre: a.nombre,
        img: a.img,
        qty: r2(a.q),
        enPoder: r2(ep)
      });
      x.unidades = r2(x.unidades + a.q);
      x.enPoder = r2(x.enPoder + ep);
    }
    let actasOut = Object.values(AM).map((x)=>({
        ...x,
        dias: dias(x.fecha)
      }));
    const mia = (c)=>N(c) === N(empresa) || N(empresa).includes("KLUANE") && N(c).includes("KLUANE") && N(c).includes("ECUADOR") === N(empresa).includes("ECUADOR");
    const base = {
      ok: true,
      fuente: "supabase",
      limiteDias: 30,
      limiteExtendido: 60
    };
    if (esAdmin) {
      const clientes = Object.keys(porCli).sort().map((c)=>({
          cliente: c,
          consignacion: porCli[c].consignacion,
          alquiler: armar(porCli[c])
        }));
      const subs = [
        ...new Set(stock.map((s)=>s.amb + "|" + s.sub))
      ].map((k)=>{
        const [amb, sub] = k.split("|");
        return {
          ambito: amb,
          sububicacion: sub,
          cliente: cliDe(amb, sub),
          asignado: !!asig[N(sub)]
        };
      });
      return {
        ...base,
        admin: true,
        clientes,
        extensiones: extPend,
        actas: actasOut,
        sububicaciones: subs
      };
    }
    const k = Object.keys(porCli).find(mia);
    const mio = k && porCli[k] || {
      consignacion: [],
      alqProy: {}
    };
    actasOut = actasOut.filter((a)=>mia(a.cliente));
    return {
      ...base,
      empresa,
      consignacion: mio.consignacion,
      alquiler: armar(mio),
      actas: actasOut
    };
  }
  if (op === "consig_ext_sol") {
    const key = String(b.key || "").trim(), emp = String(b.empresa || "").trim();
    if (!key || !emp) throw new Error("Lote inválido");
    const [x] = await sql`select estado from app.consig_ext where key=${key}`;
    if (x?.estado === "SOLICITADA") return {
      ya: true
    };
    if (x?.estado === "APROBADA") throw new Error("Este lote ya tiene extensión aprobada");
    const f = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
    await sql`insert into app.consig_ext(key, empresa, item, acta, por, fecha, estado) values (${key}, ${emp}, ${String(b.item || "").slice(0, 120)}, ${String(b.acta || "").slice(0, 60)}, ${actor}, ${f}, 'SOLICITADA')
      on conflict (key) do update set por=excluded.por, fecha=excluded.fecha, estado='SOLICITADA', resuelto_por=null, resuelto_at=null, updated_at=now()`;
    return {};
  }
  if (op === "consig_ext_res") {
    const f = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
    const u = await sql`update app.consig_ext set estado=${b.aprobar === true ? "APROBADA" : "RECHAZADA"}, resuelto_por=${actor}, resuelto_at=${f}, updated_at=now() where key=${String(b.key || "")} returning estado`;
    if (!u.length) throw new Error("Solicitud no encontrada");
    return {
      estado: u[0].estado
    };
  }
  if (op === "consig_cliente") {
    const sub = String(b.sububicacion || "").trim().toUpperCase(), cli = String(b.cliente || "").trim();
    if (!sub) throw new Error("Falta la sububicación");
    if (!cli) {
      await sql`delete from app.consig_clientes where sublocation=${sub}`;
      return {
        borrado: true
      };
    }
    const [c] = await sql`select name from app.customers where lower(trim(name))=lower(${cli}) limit 1`;
    if (!c) throw new Error("Ese cliente no existe en Minecore: " + cli);
    await sql`insert into app.consig_clientes(sublocation, cliente, actor) values (${sub}, ${c.name}, ${actor}) on conflict (sublocation) do update set cliente=excluded.cliente, actor=excluded.actor, at=now()`;
    return {
      cliente: c.name
    };
  }
  if (op === "consig_ext_import") {
    let n = 0;
    for (const r of b.filas || []){
      const key = String(r[0] || "").trim();
      if (!key) continue;
      await sql`insert into app.consig_ext(key, empresa, item, acta, por, fecha, estado, resuelto_por, resuelto_at) values (${key}, ${String(r[1] || "")}, ${String(r[2] || "")}, ${String(r[3] || "")}, ${String(r[4] || "")}, ${String(r[5] || "")}, ${String(r[6] || "").toUpperCase()}, ${String(r[7] || "")}, ${String(r[8] || "")})
        on conflict (key) do nothing`;
      n++;
    }
    return {
      importadas: n
    };
  }
  throw new Error("Operación no válida");
}
