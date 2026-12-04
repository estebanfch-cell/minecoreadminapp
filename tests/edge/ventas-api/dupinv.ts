// dupinv.ts — t2069u: una OV nueva (Duplicar / save sin id) no hereda el N° de factura.
export function customFieldsSinFactura(cf) {
  if (!cf || typeof cf !== "object" || Array.isArray(cf)) return {
    custom1: ""
  };
  return {
    ...cf,
    custom1: ""
  };
}
