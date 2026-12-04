// r542 regla permanente (EFCH): redondeo monetario decimal half-up (medio centavo hacia arriba, como inFlow y el SRI).
// Math.round(2762.505*100) da 276250 porque 2762.505*100 = 276250.49999999997 en binario.
// mcRound corrige el error binario a 15 dígitos significativos y redondea alejándose de cero en el .5 exacto.
export function mcRound(v) {
  const x = Number(v) || 0;
  const a = Number(Math.abs(x).toPrecision(15));
  const r = Math.floor(a + 0.5);
  return x < 0 ? -r : r;
}
export const mcR2 = (n)=>mcRound((Number(n) || 0) * 100) / 100;
// Tolerancia de cuadre con inFlow (igual que facturas): ±$0,05
export const MC_TOL = 0.05;
