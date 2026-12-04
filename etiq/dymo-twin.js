/* MD-50: DYMO LabelWriter 450 Twin Turbo en la iMac de bodega.
   Impresora macOS: "DYMO BODEGA Twin Turbo".
   Rollo IZQUIERDO = Bodega 57×102 mm. Rollo DERECHO = Clientes 19×51 mm.
   Confirmado por EFCH (foto, 4 dic 2026).
   CUPS no elige el rollo; hace falta DYMO Connect (localhost:41951) y TwinTurboRoll.
   Este archivo no envía trabajos de impresión. */
(function (root) {
  'use strict';
  var PRINTER = 'DYMO BODEGA Twin Turbo';
  var DEFAULTS = { bodega: 'Left', clientes: 'Right' };
  var ROLLS = { Left: 1, Right: 1, Auto: 1 };

  function tipoKey(tipo) {
    var t = String(tipo || '').toLowerCase();
    if (t === 'cliente' || t === 'clientes' || t === 'despacho') return 'clientes';
    return 'bodega';
  }
  function stored(key, fallback) {
    try {
      var v = root.localStorage && localStorage.getItem(key);
      if (v && ROLLS[v]) return v;
    } catch (e) {}
    return fallback;
  }
  function rollFor(tipo) {
    var k = tipoKey(tipo);
    var def = DEFAULTS[k] || 'Auto';
    return stored('mc_dymo_twin_roll_' + k, def);
  }
  function isTwin(p) {
    var s = ((p && p.name) || '') + ' ' + ((p && p.model) || '');
    return /twin\s*turbo/i.test(s) || /450\s*twin/i.test(s);
  }
  function pickName(ps, pref) {
    var list = ps || [];
    var names = list.map(function (p) { return p.name; });
    if (pref && names.indexOf(pref) >= 0) return pref;
    var twin = list.filter(isTwin)[0];
    if (twin) return twin.name;
    var exact = list.filter(function (p) { return p.name === PRINTER; })[0];
    return exact ? exact.name : '';
  }
  function isSelected(p, pref, tipo, ps) {
    var want = pickName(ps, pref);
    if (want) return p.name === want;
    var t = tipoKey(tipo);
    var blob = (p.name || '') + (p.model || '');
    /* Respaldo si no está el Twin Turbo: la 450 era clientes; Wireless era bodega. */
    return t === 'bodega' ? /wireless/i.test(blob) : /450/.test(blob);
  }
  function printParamsXml(copies, tipo) {
    var n = Math.max(1, parseInt(copies, 10) || 1);
    var roll = rollFor(tipo);
    return '<LabelWriterPrintParams><Copies>' + n + '</Copies><TwinTurboRoll>' + roll + '</TwinTurboRoll></LabelWriterPrintParams>';
  }
  function setRoll(tipo, roll) {
    var k = tipoKey(tipo);
    if (!ROLLS[roll]) return rollFor(k);
    try { localStorage.setItem('mc_dymo_twin_roll_' + k, roll); } catch (e) {}
    return roll;
  }
  root.MCDymoTwin = {
    PRINTER: PRINTER,
    DEFAULTS: DEFAULTS,
    tipoKey: tipoKey,
    rollFor: rollFor,
    setRoll: setRoll,
    isTwin: isTwin,
    pickName: pickName,
    isSelected: isSelected,
    printParamsXml: printParamsXml
  };
})(typeof window !== 'undefined' ? window : this);
