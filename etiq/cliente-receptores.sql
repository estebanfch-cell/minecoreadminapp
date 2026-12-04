-- Aplicado 4 dic 2026 (America/Guayaquil): app.cliente_receptores
-- Destinatarios de hoja de destino, por empresa cliente. Sin políticas para anon/authenticated.
-- El customer_id lo asigna ventas-api desde la OV; no se acepta del navegador.

create table if not exists app.cliente_receptores (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references app.customers(id) on delete cascade,
  nombre text not null,
  cedula text not null default '',
  telefono text not null default '',
  lugar text not null default '',
  nombre_norm text generated always as (lower(btrim(nombre))) stored,
  cedula_norm text generated always as (btrim(cedula)) stored,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id, nombre_norm, cedula_norm)
);
create index if not exists cliente_receptores_customer_idx on app.cliente_receptores (customer_id);
alter table app.cliente_receptores enable row level security;
revoke all on table app.cliente_receptores from public;
revoke all on table app.cliente_receptores from anon;
revoke all on table app.cliente_receptores from authenticated;

-- t2229u (4 dic 2026, America/Guayaquil): título/alias único por cliente.
alter table app.cliente_receptores add column if not exists titulo text not null default '';
update app.cliente_receptores set titulo = nombre where btrim(titulo) = '' and btrim(coalesce(nombre,'')) <> '';
alter table app.cliente_receptores add column if not exists titulo_norm text generated always as (lower(btrim(titulo))) stored;
alter table app.cliente_receptores drop constraint if exists cliente_receptores_customer_id_nombre_norm_cedula_norm_key;
create unique index if not exists cliente_receptores_customer_titulo_key on app.cliente_receptores (customer_id, titulo_norm);
