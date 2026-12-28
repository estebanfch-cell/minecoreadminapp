-- MD-69: misma regla de cantidad que ventas-api/prepickSql.ts
CREATE OR REPLACE FUNCTION app.prepick_ajeno(p_prod uuid, p_loc uuid, p_so uuid)
 RETURNS TABLE(n numeric, ordenes text)
 LANGUAGE sql
 STABLE
AS $function$
  with r as (
    select x.sales_order_id, x.import_id, sum(x.qty_stock) qs, sum(x.qty_pack) qp
    from app.so_prepick x
    where x.estado='reservada' and x.product_id=p_prod and (p_so is null or x.sales_order_id<>p_so)
      and p_loc = (select id from app.locations where name ilike 'BODEGA PRINCIPAL' limit 1)
    group by 1,2),
  tr as (select l.import_id, sum(greatest((case when i.estado in ('pre_recibido','recibido','cerrado','reabierto') and l.qty_pre is not null then l.qty_pre else coalesce(nullif(l.qty_pre,0), l.qty_packing, 0) end)-coalesce(l.qty_recibida,0),0)) t
    from app.costeo_lines l join app.costeo_imports i on i.id=l.import_id
    where l.product_id=p_prod and l.import_id in (select import_id from r) group by 1),
  -- lo del packing que ya llegó cuenta como en bodega; lo que sigue en tránsito no.
  ri as (select r.import_id, sum(r.qs) qs, greatest(sum(r.qp) - coalesce(max(tr.t),0),0) qp from r left join tr on tr.import_id=r.import_id group by 1)
  select coalesce((select sum(qs+qp) from ri),0),
         (select string_agg(distinct o.order_number, ', ') from r join app.sales_orders o on o.id=r.sales_order_id where r.qs+r.qp>0)
$function$;
