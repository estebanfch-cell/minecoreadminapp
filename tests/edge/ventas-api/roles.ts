// b592 Roles de pago (EFCH t1619u–t1629u). Empleador persona natural (Esteban Ferlito), NO Minecore. Interruptores por usuario (servidor):
//   ~rp.admin=1 ve/edita todo · ~rp.conta=1 ve todo (solo lectura) · ~rp.ver=1 ve solo lo suyo (rp_empleado.portal_user = sesión).
import { calcular, rango } from "./rpcalc.ts";
const RP_BUCKET = "rp-docs";
const U = (x)=>/^[0-9a-f-]{36}$/i.test(String(x || "")) ? String(x) : null;
const PER = (x)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(String(x || "")) ? String(x) : null;
const TXT = (x, n = 200)=>x === undefined ? undefined : x === null || String(x).trim() === "" ? null : String(x).trim().slice(0, n);
const NUM = (x)=>x === undefined ? undefined : x === null || x === "" ? null : Number.isFinite(+x) ? Math.round(+x * 100) / 100 : (()=>{
    throw new Error("Número inválido: " + x);
  })();
export async function rpPermisos(sql, actor) {
  const [u] = await sql`select nombre, rol, modulos, coalesce(activo,true) activo from app.portal_users where lower(nombre)=lower(${actor}) limit 1`;
  const m = (u && u.activo !== false && u.rol !== "cliente" && u.rol !== "proveedor" ? Array.isArray(u.modulos) ? u.modulos : String(u.modulos || "").split(",") : []).map((x)=>String(x).trim());
  return {
    admin: m.includes("~rp.admin=1"),
    conta: m.includes("~rp.conta=1"),
    ver: m.includes("~rp.ver=1"),
    permisos: m.includes("~rp.permisos=1"),
    user: u?.nombre || null
  };
}
async function rutas(sql, e, p) {
  const r = rango(p, e.bono_corte || "26-25");
  const desde = !e.bono_antes_ingreso && e.fecha_ingreso && e.fecha_ingreso > r.desde ? e.fecha_ingreso : r.desde;
  const users = (e.caja_users || []).map((x)=>String(x).toUpperCase());
  if (!users.length) return {
    total: 0,
    n: 0,
    km: 0,
    desde,
    hasta: r.hasta,
    ids: []
  };
  const R = await sql`select id, fecha_servicio::text fecha, km::float km, valor::float valor from app.caja_rutas
    where upper(usuario) = any(${users}) and estado='Aprobada' and deleted_at is null and fecha_servicio between ${desde}::date and ${r.hasta}::date order by fecha_servicio, seq`;
  const total = Math.round(R.reduce((s, x)=>s + x.valor, 0) * 100) / 100;
  return {
    total,
    n: R.length,
    km: Math.round(R.reduce((s, x)=>s + x.km, 0) * 10) / 10,
    desde,
    hasta: r.hasta,
    ids: R.map((x)=>x.id),
    pendientes: (await sql`select count(*)::int n from app.caja_rutas where upper(usuario)=any(${users}) and estado not in ('Aprobada','Rechazada') and deleted_at is null and fecha_servicio between ${desde}::date and ${r.hasta}::date`)[0].n
  };
}
const fmtFecha = (x)=>x ? String(x).slice(0, 10) : null;
async function empleado(sql, id) {
  const [e] = await sql`select *, fecha_ingreso::text fecha_ingreso, fecha_salida::text fecha_salida, sueldo::float sueldo from app.rp_empleado where id=${id}::uuid`;
  if (!e) throw new Error("Empleado no existe");
  return e;
}
async function calc(sql, e, p) {
  const nov = await sql`select id::text, tipo, fecha::text fecha, monto::float monto, cuotas, cada_meses, cuota_inicial, desde_periodo, hasta_periodo, etiqueta, aporta, en13, motivo, anulado_at from app.rp_novedad where empleado_id=${e.id}::uuid and anulado_at is null`;
  const ru = e.bono_rutas ? await rutas(sql, e, p) : null;
  const [cfg] = await sql`select v from app.settings where k='rp_empleador'`.catch(()=>[]);
  const c = calcular(e, p, {
    bono: ru?.total || 0,
    bono_detalle: ru ? `${ru.n} ruta(s) aprobadas, ${ru.km} km, ${ru.desde} a ${ru.hasta}` : undefined,
    novedades: nov
  });
  return {
    ...c,
    empleado: {
      id: e.id,
      nombre_completo: e.nombre_completo,
      cedula: e.cedula,
      cargo: e.cargo,
      fecha_ingreso: e.fecha_ingreso,
      fecha_ingreso_confirmada: e.fecha_ingreso_confirmada,
      ciudad: e.ciudad
    },
    empleador: {
      nombre: e.empleador_nombre || cfg?.v?.nombre || null,
      ruc: e.empleador_ruc || cfg?.v?.ruc || null
    },
    rutas: ru ? {
      n: ru.n,
      km: ru.km,
      desde: ru.desde,
      hasta: ru.hasta,
      ids: ru.ids,
      pendientes: ru.pendientes
    } : null,
    faltan: [
      !e.nombre_completo && "nombre completo",
      !e.cedula && "cédula",
      !e.cargo && "cargo",
      !e.fecha_ingreso && "fecha de ingreso",
      e.fecha_ingreso && !e.fecha_ingreso_confirmada && "fecha de ingreso por confirmar"
    ].filter(Boolean)
  };
}
const audit = (sql, actor, accion, ref, antes, despues)=>sql`insert into app.rp_audit(actor,accion,ref,antes,despues) values (${actor},${accion},${ref},${antes ? sql.json(antes) : null},${despues ? sql.json(despues) : null})`;
async function sign(SB, SK, path, secs = 600, dl = null) {
  const r = await fetch(`${SB}/storage/v1/object/sign/${RP_BUCKET}/${path}`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + SK,
      apikey: SK,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      expiresIn: secs
    })
  });
  const j = await r.json();
  if (!j.signedURL) throw new Error("No se pudo firmar el archivo");
  return `${SB}/storage/v1${j.signedURL}${dl ? "&download=" + encodeURIComponent(dl) : ""}`;
}
const EMP_CAMPOS = [
  "dias_laborables",
  "portal_user",
  "caja_users",
  "nombre_completo",
  "cedula",
  "cargo",
  "fecha_ingreso",
  "fecha_ingreso_confirmada",
  "fecha_salida",
  "sueldo",
  "ciudad",
  "iess",
  "decimos_mensual",
  "fondo_reserva_modo",
  "bono_rutas",
  "bono_tipo",
  "bono_etiqueta",
  "bono_corte",
  "bono_aporta",
  "bono_en13",
  "bono_antes_ingreso",
  "conceptos",
  "notas",
  "activo",
  "empleador_nombre",
  "empleador_ruc"
];
export async function roles(op, b, sql, actor, SB, SK) {
  if (!/^rp_/.test(op)) return null;
  const P = await rpPermisos(sql, actor);
  if (!P.admin && !P.conta && !P.ver) throw new Error("«Roles de pago» está apagado para tu usuario. El interruptor está en Usuarios.");
  const todo = P.admin || P.conta;
  const soloAdmin = ()=>{
    if (!P.admin) throw new Error("Solo el administrador de Roles de pago puede hacer esto.");
  };
  const miEmp = async ()=>(await sql`select id::text from app.rp_empleado where lower(portal_user)=lower(${actor}) and activo`)[0]?.id || null;
  const puedeEmp = async (id)=>{
    if (todo) return true;
    const m = await miEmp();
    if (!m || m !== id) throw new Error("Solo puedes ver tus propios roles.");
    return true;
  };
  const rolDe = async (id)=>{
    const [r] = await sql`select r.*, r.periodo from app.rp_rol r where r.id=${U(id)}::uuid`;
    if (!r) throw new Error("Rol no existe");
    await puedeEmp(String(r.empleado_id));
    return r;
  };
  const rolOut = (r)=>({
      id: r.id,
      empleado_id: r.empleado_id,
      periodo: r.periodo,
      estado: r.estado,
      version: r.version,
      provisional: r.provisional,
      ...r.datos,
      generado_at: r.generado_at,
      generado_por: r.generado_por,
      cerrado_at: r.cerrado_at,
      cerrado_por: r.cerrado_por,
      recibido_at: r.recibido_at,
      recibido_nombre: r.recibido_nombre,
      firma_estado: r.firma_estado,
      firma_modo: r.firma_modo,
      firmado_at: r.recibido_at,
      firmado_nombre: r.recibido_nombre,
      no_firmado_at: r.no_firmado_at,
      no_firmado_motivo: r.no_firmado_motivo
    });
  if (/^rp_(sol_|saldo$)/.test(op)) return await permisosOp(op, b, sql, actor, P, todo, miEmp, puedeEmp);
  switch(op){
    case "rp_whoami":
      return {
        admin: P.admin,
        conta: P.conta,
        ver: P.ver,
        permisos: P.permisos,
        empleado_id: await miEmp()
      };
    case "rp_mis_roles":
      {
        const m = await miEmp();
        if (!m) return {
          roles: []
        };
        return {
          roles: await sql`select id, periodo, estado, datos->>'mes' mes, neto::float neto, total_ingresos::float total_ingresos, total_egresos::float total_egresos, total_reembolsos::float total_reembolsos, cerrado_at, firma_estado, firma_modo, recibido_at firmado_at, no_firmado_at from app.rp_rol where empleado_id=${m}::uuid and estado='cerrado' order by periodo desc`
        }; // todos los cerrados (historial)
      }
    case "rp_rol_get":
      {
        const r = await rolDe(b.id);
        if (!todo && r.estado !== "cerrado") throw new Error("El rol aún no está cerrado.");
        return {
          rol: {
            ...rolOut(r),
            firma_url: r.recibido_firma_path ? await sign(SB, SK, r.recibido_firma_path) : null
          }
        };
      }
    case "rp_empleados_list":
      {
        if (!todo) throw new Error("Sin acceso a todos los empleados.");
        const E = await sql`select e.id, e.nombre_completo, e.cedula, e.cargo, e.portal_user, e.fecha_ingreso::text fecha_ingreso, e.fecha_ingreso_confirmada, e.sueldo::float sueldo, e.activo,
        (select json_agg(json_build_object('id',r.id,'periodo',r.periodo,'estado',r.estado,'neto',r.neto) order by r.periodo desc) from app.rp_rol r where r.empleado_id=e.id) roles
        from app.rp_empleado e order by e.activo desc, e.nombre_completo nulls last, e.created_at`;
        return {
          empleados: E,
          puede_editar: P.admin
        };
      }
    case "rp_empleado_get":
      {
        const id = U(b.id) || await miEmp();
        if (!id) throw new Error("Falta id");
        await puedeEmp(id);
        const e = await empleado(sql, id);
        if (!todo) {
          for (const k of [
            "notas",
            "portal_user",
            "caja_users"
          ])delete e[k];
        }
        return {
          empleado: e
        };
      }
    case "rp_empleado_save":
      {
        soloAdmin();
        const id = U(b.id);
        const v = {};
        for (const k of EMP_CAMPOS)if (b[k] !== undefined) v[k] = b[k];
        for (const k of [
          "nombre_completo",
          "cargo",
          "ciudad",
          "notas",
          "empleador_nombre",
          "bono_etiqueta"
        ])if (k in v) v[k] = TXT(v[k]);
        if ("cedula" in v) {
          v.cedula = TXT(v.cedula, 13);
          if (v.cedula && !/^\d{10}$/.test(v.cedula)) throw new Error("Cédula: 10 dígitos");
        }
        if ("empleador_ruc" in v) {
          v.empleador_ruc = TXT(v.empleador_ruc, 13);
          if (v.empleador_ruc && !/^\d{13}$/.test(v.empleador_ruc)) throw new Error("RUC: 13 dígitos");
        }
        if ("sueldo" in v) v.sueldo = NUM(v.sueldo) ?? 0;
        for (const k of [
          "fecha_ingreso",
          "fecha_salida"
        ])if (k in v) {
          v[k] = TXT(v[k], 10);
          if (v[k] && !/^\d{4}-\d{2}-\d{2}$/.test(v[k])) throw new Error(k + " inválida");
        }
        if ("portal_user" in v) v.portal_user = TXT(v.portal_user, 60)?.toLowerCase() ?? null;
        if ("caja_users" in v) v.caja_users = (Array.isArray(v.caja_users) ? v.caja_users : String(v.caja_users || "").split(",")).map((x)=>String(x).trim().toUpperCase()).filter(Boolean);
        if ("dias_laborables" in v) {
          const d = [
            ...new Set((Array.isArray(v.dias_laborables) ? v.dias_laborables : []).map((x)=>parseInt(x)))
          ].sort();
          if (!d.length || d.some((x)=>!(x >= 1 && x <= 7))) throw new Error("Días laborables: 1=lunes … 7=domingo");
          v.dias_laborables = d;
        }
        if ("conceptos" in v) {
          if (!Array.isArray(v.conceptos)) throw new Error("conceptos: lista");
          v.conceptos = v.conceptos.map((c)=>({
              clave: TXT(c.clave || c.etiqueta, 40),
              etiqueta: TXT(c.etiqueta, 60),
              monto: NUM(c.monto) || 0,
              aporta: c.aporta === true,
              en13: c.en13 === true
            }));
        }
        v.updated_by = actor;
        v.updated_at = new Date();
        return await sql.begin(async (t)=>{
          let antes = null, row;
          if (id) {
            [antes] = await t`select * from app.rp_empleado where id=${id}::uuid for update`;
            if (!antes) throw new Error("Empleado no existe");
            [row] = await t`update app.rp_empleado set ${t(v, Object.keys(v))} where id=${id}::uuid returning *`;
          } else {
            v.created_by = actor;
            [row] = await t`insert into app.rp_empleado ${t(v, Object.keys(v))} returning *`;
          }
          await audit(t, actor, id ? "empleado_editar" : "empleado_crear", row.id, antes, row);
          return {
            empleado: row
          };
        });
      }
    case "rp_novedades_list":
      {
        const id = U(b.empleado_id) || await miEmp();
        if (!id) throw new Error("Falta empleado");
        await puedeEmp(id);
        return {
          novedades: await sql`select n.*, n.monto::float monto, n.fecha::text fecha, (select coalesce(sum(c.monto),0)::float from app.rp_cuota c where c.novedad_id=n.id) pagado, (select count(*)::int from app.rp_cuota c where c.novedad_id=n.id) cuotas_cerradas from app.rp_novedad n where n.empleado_id=${id}::uuid and (${!!b.anuladas} or n.anulado_at is null) order by n.fecha desc, n.created_at desc`
        };
      }
    case "rp_novedad_save":
      {
        soloAdmin();
        const emp = U(b.empleado_id);
        if (!emp) throw new Error("Falta empleado");
        await empleado(sql, emp);
        const tipo = String(b.tipo || "");
        if (![
          "anticipo",
          "prestamo_empresa",
          "prestamo_quiro",
          "prestamo_hipo",
          "ingreso",
          "descuento",
          "multa"
        ].includes(tipo)) throw new Error("Tipo inválido");
        const fecha = TXT(b.fecha, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) throw new Error("Fecha inválida");
        const monto = NUM(b.monto);
        if (!(monto > 0)) throw new Error("Monto debe ser > 0");
        const cuotas = Math.max(1, parseInt(b.cuotas) || 1), cada = Math.max(1, parseInt(b.cada_meses) || 1), ci = Math.max(1, parseInt(b.cuota_inicial) || 1);
        if (ci > cuotas) throw new Error("Cuota inicial mayor que el número de cuotas");
        const desde = b.desde_periodo ? PER(b.desde_periodo) : null, hasta = b.hasta_periodo ? PER(b.hasta_periodo) : null;
        if (b.desde_periodo && !desde || b.hasta_periodo && !hasta) throw new Error("Período inválido (AAAA-MM)");
        const v = {
          empleado_id: emp,
          tipo,
          fecha,
          monto,
          cuotas: tipo === "prestamo_empresa" ? cuotas : 1,
          cada_meses: cada,
          cuota_inicial: ci,
          desde_periodo: desde,
          hasta_periodo: hasta,
          etiqueta: TXT(b.etiqueta, 60),
          aporta: tipo === "ingreso" && b.aporta === true,
          en13: tipo === "ingreso" && b.en13 === true,
          motivo: TXT(b.motivo, 300),
          created_by: actor
        };
        return await sql.begin(async (t)=>{
          const id = U(b.id);
          if (id) {
            const [a] = await t`select * from app.rp_novedad where id=${id}::uuid for update`;
            if (!a) throw new Error("Novedad no existe");
            if ((await t`select 1 from app.rp_cuota where novedad_id=${id}::uuid limit 1`).length) throw new Error("Ya se descontó en un rol cerrado: anúlala y crea otra.");
            delete v.created_by;
            const [r] = await t`update app.rp_novedad set ${t(v, Object.keys(v))} where id=${id}::uuid returning *`;
            await audit(t, actor, "novedad_editar", id, a, r);
            return {
              novedad: r
            };
          }
          const [r] = await t`insert into app.rp_novedad ${t(v, Object.keys(v))} returning *`;
          await audit(t, actor, "novedad_crear", r.id, null, r);
          return {
            novedad: r
          };
        });
      }
    case "rp_novedad_anular":
      {
        soloAdmin();
        const id = U(b.id);
        return await sql.begin(async (t)=>{
          const [a] = await t`update app.rp_novedad set anulado_at=now(), anulado_by=${actor} where id=${id}::uuid and anulado_at is null returning *`;
          if (!a) throw new Error("No existe o ya anulada");
          await audit(t, actor, "novedad_anular", id, null, a);
          return {
            ok: true
          };
        });
      }
    case "rp_preview":
      {
        const id = U(b.empleado_id) || await miEmp();
        const p = PER(b.periodo);
        if (!id || !p) throw new Error("Falta empleado/período");
        await puedeEmp(id);
        if (!todo) throw new Error("Solo el administrador ve borradores.");
        return {
          preview: await calc(sql, await empleado(sql, id), p)
        };
      }
    case "rp_generar":
      {
        soloAdmin();
        const p = PER(b.periodo);
        if (!p) throw new Error("Período inválido (AAAA-MM)");
        const ids = U(b.empleado_id) ? [
          U(b.empleado_id)
        ] : (await sql`select id::text from app.rp_empleado where activo`).map((x)=>x.id);
        const out = [];
        for (const id of ids)out.push(await sql.begin(async (t)=>{
          await t`select pg_advisory_xact_lock(hashtext('rp:' || ${id} || ${p}))`;
          const e = await empleado(t, id), d = await calc(t, e, p);
          if (d.dias === 0) return {
            empleado_id: id,
            omitido: "sin días en el mes"
          };
          const [a] = await t`select * from app.rp_rol where empleado_id=${id}::uuid and periodo=${p} for update`;
          if (a && a.estado === "cerrado") return {
            empleado_id: id,
            rol_id: a.id,
            omitido: "cerrado"
          };
          const prov = d.faltan.length > 0;
          if (a) {
            await t`insert into app.rp_rol_version(rol_id,version,datos,por) values (${a.id},${a.version},${t.json(a.datos)},${actor})`;
            await t`update app.rp_rol set datos=${t.json(d)}, version=version+1, total_ingresos=${d.total_ingresos}, total_egresos=${d.total_egresos}, total_reembolsos=${d.total_reembolsos}, neto=${d.neto}, iess_patronal=${d.iess_patronal}, costo_empleador=${d.costo_empleador}, provisional=${prov}, generado_at=now(), generado_por=${actor} where id=${a.id}`;
            await audit(t, actor, "rol_regenerar", a.id, {
              neto: a.neto,
              version: a.version
            }, {
              neto: d.neto
            });
            return {
              empleado_id: id,
              rol_id: a.id,
              neto: d.neto,
              regenerado: true,
              faltan: d.faltan
            };
          }
          const [r] = await t`insert into app.rp_rol(empleado_id,periodo,datos,total_ingresos,total_egresos,total_reembolsos,neto,iess_patronal,costo_empleador,provisional,generado_por) values (${id},${p},${t.json(d)},${d.total_ingresos},${d.total_egresos},${d.total_reembolsos},${d.neto},${d.iess_patronal},${d.costo_empleador},${prov},${actor}) returning id`;
          await audit(t, actor, "rol_generar", r.id, null, {
            neto: d.neto
          });
          return {
            empleado_id: id,
            rol_id: r.id,
            neto: d.neto,
            faltan: d.faltan
          };
        }));
        return {
          periodo: p,
          resultados: out
        };
      }
    case "rp_cerrar":
      {
        soloAdmin();
        const id = U(b.id);
        return await sql.begin(async (t)=>{
          const [r] = await t`select * from app.rp_rol where id=${id}::uuid for update`;
          if (!r) throw new Error("Rol no existe");
          if (r.estado === "cerrado") return {
            ok: true,
            ya: true
          };
          if (r.provisional && b.forzar !== true) throw new Error("Faltan datos de la ficha (" + (r.datos.faltan || []).join(", ") + "). Complétalos y regenera antes de cerrar.");
          if (r.datos.negativo) throw new Error("El neto es negativo: ajusta anticipos/cuotas antes de cerrar.");
          const e = await empleado(t, String(r.empleado_id)), d = await calc(t, e, r.periodo);
          if (Math.abs(d.neto - +r.neto) > 0.004) throw new Error(`El rol cambió desde que se generó (neto ${r.neto} → ${d.neto}). Regenera y revisa antes de cerrar.`);
          for (const l of d.egresos)if (l.clave.startsWith("nov:")) {
            const [n] = await t`select tipo, cuotas from app.rp_novedad where id=${l.clave.slice(4)}::uuid`;
            const [ni, N] = (l.cuota || "1/1").split("/").map(Number);
            await t`insert into app.rp_cuota(novedad_id,rol_id,periodo,n,de,monto) values (${l.clave.slice(4)},${r.id},${r.periodo},${ni},${N},${l.valor}) on conflict (novedad_id,periodo) do nothing`;
            void n;
          }
          await t`update app.rp_rol set estado='cerrado', cerrado_at=now(), cerrado_por=${actor}, datos=${t.json(d)} where id=${r.id}`;
          await audit(t, actor, "rol_cerrar", r.id, null, {
            neto: d.neto
          });
          return {
            ok: true
          };
        });
      }
    case "rp_reabrir":
      {
        soloAdmin();
        const id = U(b.id);
        const motivo = TXT(b.motivo, 300);
        if (!motivo) throw new Error("Indica el motivo para reabrir.");
        return await sql.begin(async (t)=>{
          const [r] = await t`select * from app.rp_rol where id=${id}::uuid and estado='cerrado' for update`;
          if (!r) throw new Error("No está cerrado");
          if (r.firma_estado === "firmado") throw new Error("El empleado ya firmó este rol: no se reabre. Corrige con una novedad en el mes siguiente.");
          await t`insert into app.rp_rol_version(rol_id,version,datos,por) values (${r.id},${r.version},${t.json(r.datos)},${actor})`;
          await t`delete from app.rp_cuota where rol_id=${r.id}`;
          await t`update app.rp_rol set estado='borrador', cerrado_at=null, cerrado_por=null, recibido_at=null, recibido_nombre=null, recibido_firma_path=null, firma_estado='pendiente', firma_modo=null, no_firmado_at=null, no_firmado_motivo=null where id=${r.id}`;
          await audit(t, actor, "rol_reabrir", r.id, {
            estado: "cerrado",
            neto: r.neto
          }, {
            motivo
          });
          return {
            ok: true
          };
        });
      }
    case "rp_recibir":
    case "rp_firmar":
      {
        const r = await rolDe(b.id);
        const m = await miEmp();
        if (m !== String(r.empleado_id)) throw new Error("Solo el empleado firma su rol.");
        if (r.estado !== "cerrado") throw new Error("El rol aún no está cerrado.");
        if (r.firma_estado === "firmado") return {
          ok: true,
          ya: true,
          firma_estado: "firmado",
          firmado_at: r.recibido_at
        };
        const nombre = r.datos?.empleado?.nombre_completo;
        if (!nombre) throw new Error("El rol no tiene nombre completo del empleado.");
        let path = null;
        if (b.firma_png_base64) {
          const raw = String(b.firma_png_base64).replace(/^data:image\/png;base64,/, "");
          if (raw.length > 700000) throw new Error("Firma demasiado grande");
          const bin = Uint8Array.from(atob(raw), (c)=>c.charCodeAt(0));
          if (!(bin[0] === 0x89 && bin[1] === 0x50 && bin[2] === 0x4e && bin[3] === 0x47)) throw new Error("La firma debe ser PNG");
          path = `${r.empleado_id}/firmas/${r.periodo}-${crypto.randomUUID()}.png`;
          const up = await fetch(`${SB}/storage/v1/object/${RP_BUCKET}/${path}`, {
            method: "POST",
            headers: {
              Authorization: "Bearer " + SK,
              apikey: SK,
              "Content-Type": "image/png",
              "x-upsert": "false"
            },
            body: bin
          });
          if (!up.ok) throw new Error("No se pudo guardar la firma");
        }
        const [u] = await sql`update app.rp_rol set firma_estado='firmado', firma_modo=${path ? "dibujada" : "digital"}, recibido_at=now(), recibido_nombre=${nombre}, recibido_firma_path=${path} where id=${r.id} and firma_estado<>'firmado' returning recibido_at`;
        if (!u) return {
          ok: true,
          ya: true,
          firma_estado: "firmado"
        };
        await audit(sql, actor, "rol_firmado", r.id, {
          firma_estado: r.firma_estado
        }, {
          modo: path ? "dibujada" : "digital",
          path,
          nombre
        });
        await sql`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${actor} where tipo='rp_no_firmo' and ref like ${"rol:" + r.id + "%"} and estado='abierto'`.catch(()=>null);
        return {
          ok: true,
          firma_estado: "firmado",
          firmado_at: u.recibido_at,
          firma_url: path ? await sign(SB, SK, path) : null
        };
      }
    case "rp_no_firmar":
      {
        const r = await rolDe(b.id);
        const m = await miEmp();
        if (m !== String(r.empleado_id)) throw new Error("Solo el empleado responde su rol.");
        if (r.estado !== "cerrado") throw new Error("El rol aún no está cerrado.");
        if (r.firma_estado === "firmado") throw new Error("El rol ya está firmado (irreversible).");
        const motivo = TXT(b.motivo, 300), nombre = r.datos?.empleado?.nombre_completo || "Empleado";
        await sql`update app.rp_rol set firma_estado='no_firmado', no_firmado_at=now(), no_firmado_motivo=${motivo} where id=${r.id}`;
        await audit(sql, actor, "rol_no_firmado", r.id, {
          firma_estado: r.firma_estado
        }, {
          motivo
        });
        if (!b.prueba) {
          const adm = await sql`select nombre from app.portal_users where '~rp.admin=1' = any(modulos) and coalesce(activo,true)`;
          for (const a of adm)await sql`insert into app.avisos(tipo,ref,texto,destino,para) values ('rp_no_firmo', ${"rol:" + r.id + ":" + a.nombre.toLowerCase()}, ${`Personal · ${nombre} no firmó el rol ${r.datos?.mes || r.periodo}${motivo ? " · " + motivo : ""}`}, 'vpersonal', ${"u:" + a.nombre.toLowerCase()}) on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto, created_at=now()`.catch(()=>null);
        }
        return {
          ok: true,
          firma_estado: "no_firmado"
        };
      }
    case "rp_docs_list":
      {
        const id = U(b.empleado_id) || await miEmp();
        if (!id) return {
          documentos: []
        };
        await puedeEmp(id);
        return {
          documentos: await sql`select id, tipo, nombre, mime, bytes, subido_por, created_at from app.rp_documento where empleado_id=${id}::uuid and eliminado_at is null order by created_at desc`
        };
      }
    case "rp_doc_subir_url":
      {
        soloAdmin();
        const emp = U(b.empleado_id);
        if (!emp) throw new Error("Falta empleado");
        await empleado(sql, emp);
        const ext = (String(b.nombre || "").match(/\.([a-z0-9]{1,5})$/i)?.[1] || "pdf").toLowerCase();
        if (![
          "pdf",
          "jpg",
          "jpeg",
          "png",
          "webp",
          "heic"
        ].includes(ext)) throw new Error("Solo PDF o imagen");
        const path = `${emp}/${crypto.randomUUID()}.${ext}`;
        const r = await fetch(`${SB}/storage/v1/object/upload/sign/${RP_BUCKET}/${path}`, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + SK,
            apikey: SK,
            "Content-Type": "application/json"
          },
          body: "{}"
        });
        const j = await r.json();
        if (!j.url) throw new Error("No se pudo preparar la subida");
        return {
          path,
          upload_url: `${SB}/storage/v1${j.url}`,
          metodo: "PUT"
        };
      }
    case "rp_doc_registrar":
      {
        soloAdmin();
        const emp = U(b.empleado_id), path = String(b.path || "");
        if (!emp || !path.startsWith(emp + "/")) throw new Error("Ruta inválida");
        const tipo = [
          "aviso_entrada",
          "contrato",
          "aviso_salida",
          "rol_firmado",
          "otro"
        ].includes(b.tipo) ? b.tipo : "otro";
        const [d] = await sql`insert into app.rp_documento(empleado_id,tipo,nombre,storage_path,mime,bytes,subido_por) values (${emp},${tipo},${TXT(b.nombre, 150) || tipo},${path},${TXT(b.mime, 80)},${parseInt(b.bytes) || null},${actor}) returning id`;
        await audit(sql, actor, "doc_subir", d.id, null, {
          tipo,
          path
        });
        return {
          id: d.id
        };
      }
    case "rp_doc_url":
      {
        const [d] = await sql`select * from app.rp_documento where id=${U(b.id)}::uuid and eliminado_at is null`;
        if (!d) throw new Error("Documento no existe");
        await puedeEmp(String(d.empleado_id));
        return {
          url: await sign(SB, SK, d.storage_path, 600, b.descargar ? d.nombre : null),
          expira_seg: 600
        };
      }
    case "rp_doc_eliminar":
      {
        soloAdmin();
        const [d] = await sql`update app.rp_documento set eliminado_at=now(), eliminado_por=${actor} where id=${U(b.id)}::uuid and eliminado_at is null returning id`;
        if (!d) throw new Error("No existe");
        await audit(sql, actor, "doc_eliminar", d.id, null, null);
        return {
          ok: true
        };
      }
    case "rp_audit_list":
      {
        if (!todo) throw new Error("Sin acceso");
        return {
          audit: await sql`select * from app.rp_audit order by id desc limit ${Math.min(+b.limit || 100, 500)}`
        };
      }
  }
  throw new Error("Roles de pago: operación inválida");
}
// ── b593 Permisos y vacaciones (EFCH t1631u). Sin control de entrada/salida. Interruptor ~rp.permisos=1 (servidor).
const CLASIF = [
  "descuenta_vacaciones",
  "dia_cambiado",
  "permiso_corto"
];
const hoyEC = ()=>new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const isoDow = (f)=>{
  const d = new Date(f + "T12:00:00Z").getUTCDay();
  return d === 0 ? 7 : d;
};
export function mesesCumplidos(ingreso, hoy) {
  if (!ingreso) return 0;
  const [y0, m0, d0] = ingreso.split("-").map(Number), [y1, m1, d1] = hoy.split("-").map(Number);
  let n = (y1 - y0) * 12 + (m1 - m0);
  if (d1 < d0) n--;
  return Math.max(0, n);
}
async function nombreDe(sql, actor) {
  const [e] = await sql`select nombre_completo from app.rp_empleado where lower(portal_user)=lower(${actor}) and nombre_completo is not null`;
  if (e) return e.nombre_completo;
  const [c] = await sql`select v from app.settings where k='rp_nombres'`.catch(()=>[]);
  const n = c?.v?.[String(actor).toLowerCase()];
  if (n) return n;
  throw new Error("Falta el nombre completo de tu usuario (Personal → configuración rp_nombres).");
}
async function saldo(sql, empId, hoy = hoyEC()) {
  const [e] = await sql`select id, nombre_completo, fecha_ingreso::text fi from app.rp_empleado where id=${empId}::uuid`;
  if (!e) throw new Error("Empleado no existe");
  const [u] = await sql`select coalesce(sum(dias) filter (where estado='aprobada' and clasificacion='descuenta_vacaciones'),0)::float usados, coalesce(sum(dias) filter (where estado='pendiente'),0)::float pendientes from app.rp_solicitud where empleado_id=${empId}::uuid`;
  const meses = mesesCumplidos(e.fi, hoy), dev = Math.round(meses * 1.25 * 100) / 100;
  return {
    empleado_id: e.id,
    nombre_completo: e.nombre_completo,
    fecha_ingreso: e.fi,
    al: hoy,
    meses_cumplidos: meses,
    devengados: dev,
    usados: u.usados,
    saldo: Math.round((dev - u.usados) * 100) / 100,
    pendientes: u.pendientes,
    regla: "15 días/año = 1,25 por mes cumplido desde la fecha de ingreso − aprobadas «descuenta_vacaciones»"
  };
}
const avisar = (sql, tipo, ref, texto, para)=>sql`insert into app.avisos(tipo,ref,texto,destino,para) values (${tipo},${ref},${texto},'vpersonal',${para}) on conflict (tipo, coalesce(ref,'')) where estado='abierto' do update set texto=excluded.texto, created_at=now()`.catch(()=>null);
const cerrarAviso = (sql, tipo, ref, actor)=>sql`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${actor} where tipo=${tipo} and ref=${ref} and estado='abierto'`.catch(()=>null);
const fmtF = (fs)=>fs.map((f)=>f.slice(8, 10) + "/" + f.slice(5, 7)).join(", ");
async function permisosOp(op, b, sql, actor, P, todo, miEmp, puedeEmp) {
  if (!P.permisos) throw new Error("«Permisos y vacaciones» está apagado para tu usuario. El interruptor está en Usuarios.");
  const solOut = (r)=>({
      id: r.id,
      empleado_id: r.empleado_id,
      nombre_completo: r.nombre_completo,
      fechas: (r.fechas || []).map((x)=>String(x).slice(0, 10)),
      dias: +r.dias,
      motivo: r.motivo,
      estado: r.estado,
      clasificacion: r.clasificacion,
      creado_nombre: r.creado_nombre,
      created_at: r.created_at,
      resuelto_nombre: r.resuelto_nombre,
      resuelto_at: r.resuelto_at,
      motivo_rechazo: r.motivo_rechazo,
      anulado_at: r.anulado_at,
      anulado_motivo: r.anulado_motivo
    });
  const get = async (t, id)=>{
    const [r] = await t`select s.*, s.fechas::text[] fechas, e.nombre_completo, e.portal_user from app.rp_solicitud s join app.rp_empleado e on e.id=s.empleado_id where s.id=${U(id)}::uuid for update of s`;
    if (!r) throw new Error("Solicitud no existe");
    return r;
  };
  switch(op){
    case "rp_saldo":
      {
        const id = U(b.empleado_id) || await miEmp();
        if (!id) throw new Error("Tu usuario no tiene ficha de empleado.");
        await puedeEmp(id);
        return {
          saldo: await saldo(sql, id)
        };
      }
    case "rp_sol_list":
      {
        const mio = await miEmp();
        const id = todo ? U(b.empleado_id) : mio;
        if (!todo && !mio) return {
          solicitudes: []
        };
        const est = [
          "pendiente",
          "aprobada",
          "rechazada",
          "anulada"
        ].includes(b.estado) ? b.estado : null;
        const R = await sql`select s.*, s.fechas::text[] fechas, e.nombre_completo from app.rp_solicitud s join app.rp_empleado e on e.id=s.empleado_id
        where (${id}::uuid is null or s.empleado_id=${id}::uuid) and (${est}::text is null or s.estado=${est}) order by s.created_at desc limit ${Math.min(+b.limit || 100, 500)}`;
        return {
          solicitudes: R.map(solOut)
        };
      }
    case "rp_sol_crear":
      {
        const id = await miEmp();
        if (!id) throw new Error("Tu usuario no tiene ficha de empleado.");
        if (b.empleado_id && U(b.empleado_id) !== id) throw new Error("Solo puedes pedir permisos para ti.");
        const motivo = TXT(b.motivo, 500);
        if (!motivo) throw new Error("Escribe el motivo.");
        const fs = [
          ...new Set((Array.isArray(b.fechas) ? b.fechas : [
            b.fecha
          ]).map((x)=>String(x || "").slice(0, 10)))
        ].sort();
        if (!fs.length || fs.length > 60 || fs.some((f)=>!/^\d{4}-\d{2}-\d{2}$/.test(f) || isNaN(Date.parse(f)))) throw new Error("Fechas inválidas (AAAA-MM-DD).");
        return await sql.begin(async (t)=>{
          const [e] = await t`select id, nombre_completo, dias_laborables, fecha_ingreso::text fi from app.rp_empleado where id=${id}::uuid for update`;
          const no = fs.filter((f)=>!(e.dias_laborables || []).includes(isoDow(f)));
          if (no.length) throw new Error("No son tus días laborables: " + fmtF(no));
          if (e.fi && fs[0] < e.fi) throw new Error("Hay fechas anteriores a tu ingreso.");
          if (fs[0] < hoyEC()) throw new Error("No se pueden pedir fechas pasadas.");
          const dup = await t`select unnest(fechas)::text f from app.rp_solicitud where empleado_id=${id}::uuid and estado in ('pendiente','aprobada') intersect select unnest(${fs}::date[])::text`;
          if (dup.length) throw new Error("Ya tienes solicitud para: " + fmtF(dup.map((x)=>x.f)));
          const nombre = e.nombre_completo;
          if (!nombre) throw new Error("Tu ficha no tiene nombre completo.");
          const [r] = await t`insert into app.rp_solicitud(empleado_id,fechas,dias,motivo,creado_por,creado_nombre) values (${id},${fs}::date[],${fs.length},${motivo},${actor},${nombre}) returning *, fechas::text[] fechas`;
          await audit(t, actor, "sol_crear", r.id, null, r);
          if (!b.prueba) {
            const adm = await t`select nombre from app.portal_users where '~rp.admin=1' = any(modulos) and '~rp.permisos=1' = any(modulos) and coalesce(activo,true)`;
            for (const a of adm)await avisar(t, "rp_sol", "sol:" + r.id + ":" + a.nombre.toLowerCase(), `Personal · ${nombre} pide ${fs.length} día(s): ${fmtF(fs)} · ${motivo.slice(0, 80)}`, "u:" + a.nombre.toLowerCase());
          }
          return {
            solicitud: solOut({
              ...r,
              nombre_completo: nombre
            }),
            saldo: await saldo(t, id)
          };
        });
      }
    case "rp_sol_aprobar":
    case "rp_sol_rechazar":
      {
        if (!P.admin) throw new Error("Solo el administrador de Personal aprueba o rechaza.");
        const apr = op === "rp_sol_aprobar", cl = String(b.clasificacion || ""), mot = TXT(b.motivo, 300);
        if (apr && !CLASIF.includes(cl)) throw new Error("Clasificación: descuenta_vacaciones | dia_cambiado | permiso_corto");
        if (!apr && !mot) throw new Error("Escribe el motivo del rechazo.");
        const nombre = await nombreDe(sql, actor);
        return await sql.begin(async (t)=>{
          const r = await get(t, b.id);
          if (r.estado !== "pendiente") throw new Error("La solicitud ya está " + r.estado + ".");
          const [n] = apr ? await t`update app.rp_solicitud set estado='aprobada', clasificacion=${cl}, resuelto_por=${actor}, resuelto_nombre=${nombre}, resuelto_at=now() where id=${r.id} returning *, fechas::text[] fechas` : await t`update app.rp_solicitud set estado='rechazada', motivo_rechazo=${mot}, resuelto_por=${actor}, resuelto_nombre=${nombre}, resuelto_at=now() where id=${r.id} returning *, fechas::text[] fechas`;
          await audit(t, actor, apr ? "sol_aprobar" : "sol_rechazar", r.id, {
            estado: r.estado
          }, n);
          await t`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${actor} where tipo='rp_sol' and ref like ${"sol:" + r.id + ":%"} and estado='abierto'`.catch(()=>null);
          const CL = {
            descuenta_vacaciones: "descuenta vacaciones",
            dia_cambiado: "día cambiado",
            permiso_corto: "permiso corto"
          };
          if (r.portal_user && !b.prueba) await avisar(t, "rp_sol_res", "sol:" + r.id, `Personal · tu permiso del ${fmtF(n.fechas)} fue ${apr ? "APROBADO (" + CL[cl] + ")" : "RECHAZADO: " + mot} por ${nombre}`, "u:" + String(r.portal_user).toLowerCase());
          return {
            solicitud: solOut({
              ...n,
              nombre_completo: r.nombre_completo
            }),
            saldo: await saldo(t, String(r.empleado_id))
          };
        });
      }
    case "rp_sol_anular":
      {
        if (!P.admin) throw new Error("Solo el administrador de Personal anula.");
        const mot = TXT(b.motivo, 300);
        if (!mot) throw new Error("Escribe el motivo de la anulación.");
        return await sql.begin(async (t)=>{
          const r = await get(t, b.id);
          if (r.estado === "anulada") return {
            ok: true,
            ya: true
          };
          const [n] = await t`update app.rp_solicitud set estado='anulada', anulado_por=${actor}, anulado_at=now(), anulado_motivo=${mot} where id=${r.id} returning *, fechas::text[] fechas`;
          await audit(t, actor, "sol_anular", r.id, {
            estado: r.estado,
            clasificacion: r.clasificacion
          }, n);
          await t`update app.avisos set estado='cerrado', cerrado_at=now(), cerrado_por=${actor} where tipo in ('rp_sol','rp_sol_res') and ref like ${"sol:" + r.id + "%"} and estado='abierto'`.catch(()=>null);
          return {
            solicitud: solOut({
              ...n,
              nombre_completo: r.nombre_completo
            }),
            saldo: await saldo(t, String(r.empleado_id))
          };
        });
      }
  }
  throw new Error("Permisos: operación inválida");
}
void cerrarAviso;
