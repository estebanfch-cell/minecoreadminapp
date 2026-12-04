// t2097u: al convertir SQ→SO, order_date = hoy en America/Guayaquil.
// Se guarda quote_date (fecha en que se cotizó) y converted_at (fecha/hora de conversión).
export const TZ_EC = "America/Guayaquil";
export async function aplicarFechaConversion(sql, id) {
  const [antes] = await sql`select order_date, quote_date, converted_at from app.sales_orders where id=${id}::uuid`;
  const [despues] = await sql`update app.sales_orders set
      quote_date = coalesce(quote_date, order_date),
      converted_at = now(),
      order_date = (((now() at time zone 'America/Guayaquil')::date)::timestamp at time zone 'UTC')
    where id=${id}::uuid
    returning order_date, quote_date, converted_at`;
  return {
    antes,
    despues
  };
}
export function auditFechas(f) {
  if (!f) return {};
  return {
    quote_date: f.despues?.quote_date || f.antes?.order_date || null,
    order_date_antes: f.antes?.order_date || null,
    order_date: f.despues?.order_date || null,
    converted_at: f.despues?.converted_at || null
  };
}
