#!/usr/bin/env node
// MD-69 REGLA PERMANENTE: Pre-preparar usa qty_pre después de pre-recibir, aunque no haya packing.
// Base PostgreSQL local en memoria y datos sintéticos; no toca producción.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dep = [root, '/workspace/minecore-test-deps', path.join(os.tmpdir(), 'b773-pglite-mods')]
  .map(r => path.join(r, 'node_modules'))
  .find(n => fs.existsSync(path.join(n, '@electric-sql/pglite')));
if (!dep) throw new Error('Falta @electric-sql/pglite');
const req = createRequire(path.join(dep, 'x.js'));
const { PGlite } = req('@electric-sql/pglite');
const src = process.env.PREPICK_SRC || path.join(root, 'tests/edge/ventas-api');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prepick-md69-'));
const db = await PGlite.create();
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

try {
  for (const f of ['prepick', 'prepickSql']) {
    fs.copyFileSync(path.join(src, f + '.ts'), path.join(tmp, f + '.ts'));
  }
  const { prepick, cantidadPrepickSql } = await import(pathToFileURL(path.join(tmp, 'prepickSql.ts')).href);

  await db.exec(String.raw`
    create schema app;
    create table app.portal_users(nombre text, rol text, modulos text[], activo boolean);
    create table app.locations(id uuid, name text);
    create table app.costeo_imports(id uuid primary key, codigo text, estado text, fecha date, prueba boolean default false);
    create table app.costeo_lines(id uuid primary key, import_id uuid, product_id uuid, qty_packing numeric, qty_pre numeric default 0, qty_recibida numeric default 0, estado text default 'ok');
    create table app.so_prepick(id uuid, sales_order_id uuid, line_id uuid, product_id uuid, import_id uuid, qty_stock numeric, qty_pack numeric, estado text, created_by text);
    create table app.stock_levels(product_id uuid, location_id uuid, serial text, quantity numeric);
    create table app.customers(id uuid, name text);
    create table app.products(id uuid, sku text, name text, item_type text);
    create table app.sales_orders(id uuid, order_number text, order_date timestamptz, customer_id uuid, is_quote boolean default false, estado text default 'abierta', is_cancelled boolean default false);
    create table app.sales_order_lines(id uuid, sales_order_id uuid, product_id uuid, description text, quantity numeric, is_discarded boolean default false, line_num int default 1);
    create table app.so_pick_lines(sales_order_id uuid, product_id uuid, quantity numeric, line_num int);
    create function app.mc_fdoc(t timestamptz) returns date language sql as 'select t::date';
    create function app.mc_ndoc(n text) returns bigint language sql as 'select 1::bigint';
  `);

  class Raw { constructor(text) { this.text = text; } }
  const queries = [];
  const sql = async (parts, ...vals) => {
    let text = parts[0];
    const args = [];
    vals.forEach((v, i) => {
      if (v instanceof Raw) text += v.text;
      else { args.push(v); text += '$' + args.length; }
      text += parts[i + 1];
    });
    queries.push(text);
    assert.match(text.trim(), /^(select|set transaction read only)/i, 'la lectura no debe escribir');
    const r = await db.query(text, args);
    return r.rows;
  };
  sql.unsafe = text => new Raw(text);
  sql.begin = async fn => {
    await db.exec('begin');
    try { const r = await fn(sql); await db.exec('commit'); return r; }
    catch (e) { await db.exec('rollback'); throw e; }
  };

  const IMP = id(1), LOC = id(2);
  await db.query("insert into app.portal_users values ('demo','admin','{~prep.e.prepick=1}',true)");
  await db.query("insert into app.locations values ($1,'BODEGA PRINCIPAL')", [LOC]);
  await db.query("insert into app.costeo_imports values ($1,'TEST-COSTEO','pre_recibido','2026-01-01',false)", [IMP]);

  async function add(n, pre, packing, recibida = 0, estado = 'ok') {
    await db.query("insert into app.products values ($1,$2,$3,'inventory')", [id(100+n), 'DEMO-' + n, 'Producto demo ' + n]);
    await db.query("insert into app.costeo_lines(id,import_id,product_id,qty_pre,qty_packing,qty_recibida,estado) values ($1,$2,$3,$4,$5,$6,$7)",
      [id(200+n), IMP, id(100+n), pre, packing, recibida, estado]);
    await db.query("insert into app.sales_orders(id,order_number,order_date) values ($1,$2,'2026-01-01')", [id(300+n), 'TEST-SO-' + n]);
    await db.query("insert into app.sales_order_lines(id,sales_order_id,product_id,quantity) values ($1,$2,$3,100)", [id(400+n), id(300+n), id(100+n)]);
  }
  await add(1, 30, null);          // pre-recibido sin packing
  await add(2, 50, null, 20);      // recepción parcial
  await add(3, 8, 10);             // pre-recibido menor que packing
  await add(4, 12, 10);            // pre-recibido mayor que packing
  await add(5, 0, 9, 0, 'retenido'); // excluida al pre-recibir
  await add(6, 5, 5, 5);           // totalmente recibida
  await add(7, null, 4);           // dato antiguo sin qty_pre
  await add(8, 0, null);

  const leer = async () => {
    const c = await prepick('prepick_costeos', {}, sql, 'demo', LOC);
    const l = await prepick('prepick_list', { import_id: IMP }, sql, 'demo', LOC);
    const por = Object.fromEntries(l.ovs.map(o => [o.num, o.lineas[0].de_pack]));
    return { c: c.costeos.find(x => x.id === IMP), por };
  };
  let r = await leer();
  assert.deepEqual(r.por, { 'TEST-SO-1': 30, 'TEST-SO-2': 30, 'TEST-SO-3': 8, 'TEST-SO-4': 12, 'TEST-SO-7': 4 });
  assert.equal(Number(r.c.unidades), 84);
  assert.equal(Number(r.c.productos), 5);

  // Antes de pre-recibir: qty_pre = 0 por defecto o NULL; se usa packing.
  await db.exec("update app.costeo_imports set estado='aprobado'; update app.costeo_lines set qty_pre=0 where id <> '" + id(207) + "';");
  r = await leer();
  assert.deepEqual(r.por, { 'TEST-SO-3': 10, 'TEST-SO-4': 10, 'TEST-SO-5': 9, 'TEST-SO-7': 4 });
  assert.equal(Number(r.c.unidades), 33);

  // Un costeo sin ningún packing aparece en el selector si fue pre-recibido.
  await db.exec("delete from app.costeo_lines; update app.costeo_imports set estado='pre_recibido';");
  await db.query("insert into app.costeo_lines(id,import_id,product_id,qty_pre,qty_packing) values ($1,$2,$3,30,null)", [id(201), IMP, id(101)]);
  r = await leer();
  assert.equal(Number(r.c.unidades), 30);
  assert.deepEqual(r.por, { 'TEST-SO-1': 30 });

  // La protección de reservas en la base usa la misma regla.
  const migration = fs.readFileSync(path.join(root, 'edge-patches/prepick-qty-pre-md69.sql'), 'utf8');
  assert.ok(migration.includes(cantidadPrepickSql()), 'app.prepick_ajeno debe usar la misma regla');
  await db.exec(migration);
  await db.query("insert into app.so_prepick(id,sales_order_id,line_id,product_id,import_id,qty_stock,qty_pack,estado) values ($1,$2,$3,$4,$5,0,10,'reservada')",
    [id(501), id(301), id(401), id(101), IMP]);
  const ajeno = async () => Number((await db.query('select n from app.prepick_ajeno($1,$2,null)', [id(101), LOC])).rows[0].n);
  assert.equal(await ajeno(), 0, 'lo reservado que sigue en tránsito no bloquea el stock físico');
  await db.exec('update app.costeo_lines set qty_recibida=25');
  assert.equal(await ajeno(), 5, 'lo recibido protege el stock físico');

  // Ejecuta la consulta real de Compras → En tránsito sobre la misma base local.
  await db.exec(
    "alter table app.costeo_lines add column po_id uuid, add column vendor_id uuid, add column sku text, add column descripcion text, add column codigo_proveedor text, add column factura text, add column valor_u numeric, add column item int, add column proveedor text;" +
    "create table app.purchase_orders(id uuid, order_number text, order_date date, vendor_id uuid);" +
    "create table app.vendors(id uuid, name text);" +
    "create table app.categories(id uuid, name text);" +
    "alter table app.products add column category_id uuid;" +
    "create table app.po_lines(purchase_order_id uuid, product_id uuid, quantity numeric, line_num int);" +
    "create table app.product_images(id uuid, product_id uuid, storage_path text, is_default boolean);"
  );
  const compras = fs.readFileSync(path.join(src, 'compras.ts'), 'utf8');
  const a = compras.indexOf('async function transitoRows');
  const b = compras.indexOf('export async function puedeTransito');
  assert.ok(a >= 0 && b > a);
  const transitoRows = new Function('cantidadPrepickSql', compras.slice(a, b) + '; return transitoRows;')(cantidadPrepickSql);
  await db.exec('update app.costeo_lines set qty_recibida=0');
  const tr = await transitoRows(sql, null);
  assert.deepEqual(tr.map(x => [x.product_id, x.packing, Number(x.transito)]), [[id(101), null, 30]]);
  await db.exec("update app.costeo_imports set estado='aprobado'; update app.costeo_lines set qty_pre=0;");
  assert.equal((await transitoRows(sql, null)).length, 0);
  await db.query('update app.costeo_lines set qty_packing=7 where id=$1', [id(201)]);
  assert.equal(Number((await transitoRows(sql, null))[0].transito), 7);
  await db.exec("update app.costeo_imports set estado='pre_recibido';");

  // Costeos cerrados, anulados y de prueba siguen fuera del selector.
  for (const [estado, prueba] of [['cerrado', false], ['anulado', false], ['recibido', false], ['pre_recibido', true]]) {
    await db.query('update app.costeo_imports set estado=$1, prueba=$2', [estado, prueba]);
    const c = await prepick('prepick_costeos', {}, sql, 'demo', LOC);
    assert.equal(c.costeos.length, 0);
  }
  console.log('OK prepick qty_pre MD-69');
} finally {
  await db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
