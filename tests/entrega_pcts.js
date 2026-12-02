/** t2206u: en líneas Parcial, solo las unidades disponibles (stockSub «2/8» o ahora) cuentan como Parcial; el resto, Después. Inmediata/Después no se parten. Suma 100 (mayor residuo). */
function mcEntregaPcts(E) {
  var inm = 0, par = 0, des = 0;
  (E || []).forEach(function (e) {
    var n = +e.cant || 0;
    if (e.stock === 'Parcial') {
      var a = n, sub = String(e.stockSub || '').match(/(\d+)\s*\/\s*\d+/);
      if (sub) a = +sub[1];
      else if (e.ahora != null && e.ahora !== '') a = parseInt(e.ahora, 10);
      if (!isFinite(a) || a < 0) a = 0;
      if (a > n) a = n;
      par += a;
      des += n - a;
    } else if (e.stock === 'Sí') inm += n;
    else des += n;
  });
  var tot = inm + par + des, xs = [inm, par, des];
  var fl = xs.map(function (x) { return tot ? Math.floor(x * 100 / tot) : 0; });
  var rem = tot ? 100 - fl.reduce(function (s, x) { return s + x; }, 0) : 0;
  xs.map(function (x, i) { return { i: i, f: tot ? x * 100 / tot - fl[i] : 0, x: x }; })
    .sort(function (a, b) { return b.f - a.f || b.x - a.x || a.i - b.i; })
    .forEach(function (p, k) { if (k < rem) fl[p.i]++; });
  return { total: tot, inm: inm, par: par, des: des, pInm: fl[0], pPar: fl[1], pDes: fl[2] };
}

if (typeof module !== 'undefined') module.exports = { mcEntregaPcts: mcEntregaPcts };
if (typeof window !== 'undefined') window.mcEntregaPcts = mcEntregaPcts;
