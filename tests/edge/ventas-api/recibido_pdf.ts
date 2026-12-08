import { mcRound } from './round.ts';
// @ts-nocheck
// b355 EFCH: el PDF «Recibido» se arma en el SERVIDOR con precios reales (documento del cliente). Generado desde el index (MCInflowDoc + caja b353).
import { jsPDF as __jsPDF } from "https://esm.sh/jspdf@2.5.1?bundle&target=deno";
import { Image as __Img } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
const __DIMS = new Map();
let __F = null;
const __b64 = (u8)=>{
  let s = "";
  for(let i = 0; i < u8.length; i += 0x8000)s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};
function loadJsPDF() {
  return Promise.resolve(__jsPDF);
}
async function mcPickFonts() {
  if (__F) return __F;
  try {
    const g = async (w)=>{
      const r = await fetch("https://cdn.jsdelivr.net/fontsource/fonts/roboto@latest/latin-" + w + "-normal.ttf");
      if (!r.ok) throw 0;
      return __b64(new Uint8Array(await r.arrayBuffer()));
    };
    __F = {
      reg: await g(400),
      bold: await g(700)
    };
    return __F;
  } catch (_e) {
    return null;
  }
}
function __thumbUrl(src, max) {
  const m = String(src || "").match(/^(https:\/\/[^/]+)\/storage\/v1\/object\/(sign|public|authenticated)\/([^/]+)\/([^?]+)/);
  if (!m) return null;
  const px = Math.max(16, Math.round(max));
  const q = `?width=${px}&height=${px}&resize=contain&quality=85&format=origin`;
  if (m[2] === "public") return {
    url: `${m[1]}/storage/v1/render/image/public/${m[3]}/${m[4]}${q}`,
    h: {}
  };
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!k) return null;
  return {
    url: `${m[1]}/storage/v1/render/image/authenticated/${m[3]}/${m[4]}${q}`,
    h: {
      Authorization: "Bearer " + k,
      apikey: k
    }
  };
}
export async function cargarImg(src, max = 160, bytes = null) {
  try {
    let u8 = bytes;
    if (!u8) {
      if (!src) return null;
      let r = null;
      const tu = __thumbUrl(src, max); /* b446: pedir a Supabase la imagen ya reducida (render/image) → no decodificar fotos de 12 MP */ 
      if (tu) {
        try {
          r = await fetch(tu.url, {
            headers: tu.h
          });
          if (!r.ok || !/^image\/(jpeg|png)/.test(r.headers.get("content-type") || "")) r = null;
        } catch (_e) {
          r = null;
        }
      }
      if (!r) r = await fetch(src);
      if (!r.ok) return null;
      u8 = new Uint8Array(await r.arrayBuffer());
    }
    let im = await __Img.decode(u8);
    const k = Math.min(1, max / Math.max(im.width, im.height));
    if (k < 1) im = im.resize(Math.max(1, Math.round(im.width * k)), Math.max(1, Math.round(im.height * k)));
    const jpg = max > 300;
    const enc = jpg ? await im.encodeJPEG(85) : await im.encode();
    const d = (jpg ? "data:image/jpeg;base64," : "data:image/png;base64,") + __b64(enc);
    __DIMS.set(d, [
      im.width,
      im.height
    ]);
    return d;
  } catch (_e) {
    return null;
  }
}
let __LIG = false;
export function setLigero(v) {
  __LIG = !!v;
} /* b446: Recibido liviano sin miniaturas */ 
function mcLoadImg(src) {
  /* r467: las miniaturas de producto SIEMPRE van (render/image las trae ya reducidas); ligero solo achica fotos/firma */ return cargarImg(src, __LIG ? 120 : 160);
}
const MCStd = {
  fecha: (f)=>mcPickFecha(f)
};
function mcFechaISO(f) {
  /* b775: postgres.js devuelve las columnas date/timestamp como objeto Date; String(Date).slice(0,10) daba «Sat Dec 05».
     Se normaliza a YYYY-MM-DD por componentes UTC (las fechas se guardan a medianoche UTC), igual que el JSON del portal. */
  if (f instanceof Date && !isNaN(f.getTime())) return f.toISOString().slice(0, 10);
  var s = String(f || '').trim();
  if (/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) /.test(s)) {
    var dd = new Date(s);
    if (!isNaN(dd.getTime())) return dd.toISOString().slice(0, 10);
  }
  return s.slice(0, 10);
}
function mcPickFecha(f) {
  var s = mcFechaISO(f).trim();
  var M = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec'
  ];
  var iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return M[(parseInt(iso[2], 10) || 1) - 1] + ' ' + parseInt(iso[3], 10) + ', ' + iso[1];
  var dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmy) return M[(parseInt(dmy[2], 10) || 1) - 1] + ' ' + parseInt(dmy[1], 10) + ', ' + dmy[3];
  return s;
}
function mcCode128(text) {
  text = String(text || '');
  function digitsAt(i) {
    var n = 0;
    while(i + n < text.length && text.charCodeAt(i + n) >= 48 && text.charCodeAt(i + n) <= 57)n++;
    return n;
  }
  var codes = [], i = 0, set = digitsAt(0) >= 4 ? 'C' : 'B';
  codes.push(set === 'C' ? 105 : 104);
  while(i < text.length){
    var d = digitsAt(i);
    if (set === 'B' && d >= 4) {
      if (d % 2 === 1) {
        codes.push(text.charCodeAt(i) - 32);
        i++;
      }
      codes.push(99);
      set = 'C';
      continue;
    }
    if (set === 'C' && d < 2) {
      codes.push(100);
      set = 'B';
      continue;
    }
    if (set === 'C') {
      codes.push(parseInt(text.substr(i, 2), 10));
      i += 2;
    } else {
      var c = text.charCodeAt(i);
      if (c < 32 || c > 127) c = 32;
      codes.push(c - 32);
      i++;
    }
  }
  var sum = codes[0];
  for(var k = 1; k < codes.length; k++)sum += codes[k] * k;
  codes.push(sum % 103);
  codes.push(106);
  return codes;
}
function mcEan13(code) {
  var s = String(code || '').replace(/\D/g, '');
  if (s.length === 12) s = '0' + s;
  if (s.length !== 13) return null;
  var L = [
    '0001101',
    '0011001',
    '0010011',
    '0111101',
    '0100011',
    '0110001',
    '0101111',
    '0111011',
    '0110111',
    '0001011'
  ];
  var G = [
    '0100111',
    '0110011',
    '0011011',
    '0100001',
    '0011101',
    '0111001',
    '0000101',
    '0010001',
    '0001001',
    '0010111'
  ];
  var R = [
    '1110010',
    '1100110',
    '1101100',
    '1000010',
    '1011100',
    '1001110',
    '1010000',
    '1000100',
    '1001000',
    '1110100'
  ];
  var P = [
    'LLLLLL',
    'LLGLGG',
    'LLGGLG',
    'LLGGGL',
    'LGLLGG',
    'LGGLLG',
    'LGGGLL',
    'LGLGLG',
    'LGLGGL',
    'LGGLGL'
  ];
  var f = parseInt(s[0], 10), bits = '101';
  for(var i = 1; i < 7; i++){
    var d = parseInt(s[i], 10);
    bits += (P[f][i - 1] === 'L' ? L : G)[d];
  }
  bits += '01010';
  for(i = 7; i < 13; i++)bits += R[parseInt(s[i], 10)];
  bits += '101';
  return {
    bits: bits,
    txt: [
      s[0],
      s.slice(1, 7),
      s.slice(7)
    ]
  };
}
var MC_C128 = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112"
];
var MC_PICK_LOGO = 'data:image/png;base64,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';
var MC_DOC_BRANDS = [
  {
    img: "data:image/jpeg;base64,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",
    w: 220,
    h: 96
  },
  {
    img: "data:image/jpeg;base64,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",
    w: 220,
    h: 91
  },
  {
    img: "data:image/jpeg;base64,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",
    w: 220,
    h: 137
  }
];
function MCInflowDoc(kind, d, opt) {
  opt = opt || {};
  d = d || {};
  var A4 = kind === 'so' || kind.indexOf('sq') === 0 || kind === 'acta' || kind === 'pend', LAB = kind === 'labels';
  var K = A4 ? 1 : 0.95, OX = A4 ? 0 : 15, OY = A4 ? 0 : 15, PH = A4 ? 841.92 : 792, PW = A4 ? 594.96 : 612;
  var RIGHT = A4 ? 567.7 : 612, LEFT = A4 ? 28.5 : 0, BOTTOM = A4 ? 800 : (792 - 30) / 0.95 - 15;
  var lineas = d.lineas || [], cajas = (d.cajas || []).filter(function(k) {
    return (k.lineas || []).length;
  });
  var ordP = {};
  lineas.forEach(function(l, i) {
    if (l.product_id && ordP[l.product_id] == null) ordP[l.product_id] = i;
  });
  cajas.forEach(function(k) {
    k.lineas = (k.lineas || []).slice().sort(function(a, b) {
      return (ordP[a.product_id] || 0) - (ordP[b.product_id] || 0);
    });
  });
  var imgSrc = [];
  lineas.forEach(function(l) {
    imgSrc.push(l.img);
  });
  cajas.forEach(function(k) {
    (k.lineas || []).forEach(function(l) {
      imgSrc.push(l.img);
    });
  });
  var needImg = [
    'pend',
    'acta',
    'so',
    'sq',
    'sq_noprice',
    'sq_nocat',
    'receipt',
    'pick',
    'packing',
    'boxcontent',
    'invoice'
  ].indexOf(kind) >= 0;
  return Promise.all([
    typeof loadJsPDF === 'function' ? loadJsPDF() : Promise.reject(new Error('jspdf')),
    mcPickFonts(),
    Promise.all(needImg ? imgSrc.map(function(u) {
      return mcLoadImg(u);
    }) : [])
  ]).then(function(pack) {
    var jsPDF = pack[0], fonts = pack[1], imgs = pack[2], ii = 0;
    lineas.forEach(function(l) {
      l._im = imgs[ii++] || null;
    });
    cajas.forEach(function(k) {
      (k.lineas || []).forEach(function(l) {
        l._im = imgs[ii++] || null;
      });
    });
    var doc = LAB ? new jsPDF({
      unit: 'mm',
      format: [
        51,
        19
      ],
      orientation: 'landscape',
      compress: true
    }) : new jsPDF({
      unit: 'pt',
      format: A4 ? 'a4' : 'letter',
      compress: true
    });
    var roboto = false;
    if (fonts && fonts.reg && fonts.bold) {
      try {
        doc.addFileToVFS('Roboto-Regular.ttf', fonts.reg);
        doc.addFont('Roboto-Regular.ttf', 'Roboto', 'normal');
        doc.addFileToVFS('Roboto-Bold.ttf', fonts.bold);
        doc.addFont('Roboto-Bold.ttf', 'Roboto', 'bold');
        roboto = true;
      } catch (e) {}
    }
    var OLIVE = [
      68,
      72,
      36
    ], INK = [
      0,
      0,
      0
    ], QTYC = [
      96,
      96,
      96
    ], RULE = [
      74,
      74,
      74
    ], HAIR = [
      225,
      225,
      225
    ], ALT = [
      243,
      243,
      243
    ], WHITE = [
      255,
      255,
      255
    ], PILL = [
      235,
      235,
      235
    ];
    var ASC = 1900 / 2048;
    function X(x) {
      return OX + x * K;
    }
    function Y(y) {
      return OY + y * K;
    }
    function S(s) {
      return s * K;
    }
    function font(b, it) {
      if (it) {
        doc.setFont('helvetica', 'italic');
        return;
      }
      doc.setFont(roboto ? 'Roboto' : 'helvetica', b ? 'bold' : 'normal');
    }
    function col(c) {
      doc.setTextColor(c[0], c[1], c[2]);
    }
    function fill(c) {
      doc.setFillColor(c[0], c[1], c[2]);
    }
    function tw(t, size, b, it) {
      font(b, it);
      doc.setFontSize(S(size));
      return doc.getTextWidth(String(t || '')) / K;
    }
    function txt(t, x, top, size, b, c, align, it) {
      font(b, it);
      doc.setFontSize(S(size));
      col(c || INK);
      doc.text(String(t == null ? '' : t), X(x), Y(top + ASC * size), align ? {
        align: align
      } : undefined);
    }
    function rect(x, y, w, h, c) {
      fill(c);
      doc.rect(X(x), Y(y), S(w), S(h), 'F');
    }
    function wrap(t, maxW, size, b) {
      var words = String(t || '').split(/\s+/).filter(Boolean), out = [], cur = '';
      words.forEach(function(w) {
        var tr = cur ? cur + ' ' + w : w;
        if (!cur || tw(tr, size, b) <= maxW) cur = tr;
        else {
          out.push(cur);
          cur = w;
        }
      });
      if (cur) out.push(cur);
      return out;
    }
    function fmtD(f) {
      return mcPickFecha(f); /* b775: normaliza Date de postgres.js (antes «Sat Dec 05») */
    }
    function money(n) {
      var x = parseFloat(n) || 0;
      return (x < 0 ? '-' : '') + '$' + Math.abs(x).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    }
    function qty(n) {
      var x = parseFloat(n);
      if (!isFinite(x)) return String(n == null ? '' : n);
      return Math.abs(x - Math.round(x)) < 1e-6 ? String(Math.round(x)) : String(mcRound(x * 100) / 100);
    }
    function imgFmt(s) {
      s = String(s || '');
      return /^data:image\/jpe?g/i.test(s) ? 'JPEG' : /^data:image\/webp/i.test(s) ? 'WEBP' : 'PNG';
    }
    function image(im, x, y, w, h) {
      if (!im) return;
      try {
        doc.addImage(im, imgFmt(im), X(x), Y(y), S(w), S(h));
      } catch (e) {}
    }
    function code128(t, x, y, w, h) {
      var codes = mcCode128(t), mods = 0, i, k, p;
      for(i = 0; i < codes.length; i++){
        p = MC_C128[codes[i]] || '';
        for(k = 0; k < p.length; k++)mods += parseInt(p.charAt(k), 10) || 0;
      }
      if (!mods) return;
      var mw = w / mods, cx = x, black;
      fill(INK);
      for(i = 0; i < codes.length; i++){
        p = MC_C128[codes[i]] || '';
        black = true;
        for(k = 0; k < p.length; k++){
          var ww = (parseInt(p.charAt(k), 10) || 0) * mw;
          if (black && ww > 0) rect(cx, y, ww + 0.05, h, INK);
          cx += ww;
          black = !black;
        }
      }
    }
    /* código de barras del producto como en inFlow: EAN/UPC si es numérico, si no Code128 con el texto debajo */ function prodBarcode(code, x, y, w, h) {
      if (!code) return;
      var e = mcEan13(code);
      if (e) {
        var mw = w / (e.bits.length + 9), cx = x + 9 * mw;
        for(var i = 0; i < e.bits.length; i++){
          if (e.bits[i] === '1') {
            var guard = i < 3 || i >= 45 && i < 50 || i >= 92;
            rect(cx, y, mw + 0.03, guard ? h + 4 : h, INK);
          }
          cx += mw;
        }
        txt(e.txt[0], x, y + h - 1, 7.2, 0);
        txt(e.txt[1], x + 9 * mw + 3 * mw + 21 * mw, y + h - 1, 7.2, 0, INK, 'center');
        txt(e.txt[2], x + 9 * mw + 50 * mw + 21 * mw, y + h - 1, 7.2, 0, INK, 'center');
        return;
      }
      code128(code, x, y, w, h - 8);
      txt(code, x + w / 2, y + h - 7, 7.2, 0, INK, 'center');
    }
    var BOX_N = cajas.length;
    /* ---------- membrete ---------- */ /* b339: página 2 «Tiempos de entrega» de la cotización (como la Planilla del Cotizador): stock y plazo por producto, partes */ function entregasPag(E) {
      var G = [
        46,
        160,
        67
      ], O = [
        230,
        126,
        34
      ], R = [
        214,
        48,
        49
      ], N = [
        140,
        140,
        140
      ];
      function cPl(t) {
        t = String(t || '');
        if (!t || /confirmar/i.test(t)) return N;
        if (/inmediat/i.test(t)) return G;
        var m = t.match(/(\d+)\s*(?:-\s*(\d+))?\s*d/i);
        var dmax = m ? +(m[2] || m[1]) : 99;
        return /ensamblar/i.test(t) ? O : dmax <= 15 ? O : R;
      }
      function pill(t, x, y, c, al) {
        var w = tw(t, 8.3, 0) + 12;
        if (al === 'right') x -= w;
        var L = [
          Math.round(c[0] * .12 + 255 * .88),
          Math.round(c[1] * .12 + 255 * .88),
          Math.round(c[2] * .12 + 255 * .88)
        ];
        doc.setDrawColor(c[0], c[1], c[2]);
        doc.setLineWidth(S(0.6));
        fill(L);
        doc.roundedRect(X(x), Y(y), S(w), S(13), S(3), S(3), 'FD');
        txt(t, x + 6, y + 2.2, 8.3, 0, c);
        return w;
      }
      function mcEntregaPcts(E) {
        var inm = 0, par = 0, des = 0;
        (E || []).forEach(function(e) {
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
        var tot = inm + par + des, xs = [
          inm,
          par,
          des
        ];
        var fl = xs.map(function(x) {
          return tot ? Math.floor(x * 100 / tot) : 0;
        });
        var rem = tot ? 100 - fl.reduce(function(s, x) {
          return s + x;
        }, 0) : 0;
        xs.map(function(x, i) {
          return {
            i: i,
            f: tot ? x * 100 / tot - fl[i] : 0,
            x: x
          };
        }).sort(function(a, b) {
          return b.f - a.f || b.x - a.x || a.i - b.i;
        }).forEach(function(p, k) {
          if (k < rem) fl[p.i]++;
        });
        return {
          total: tot,
          inm: inm,
          par: par,
          des: des,
          pInm: fl[0],
          pPar: fl[1],
          pDes: fl[2]
        };
      }
      function burbujas(E, yTit) {
        var r = mcEntregaPcts(E), YW = [
          227,
          168,
          23
        ], R0 = 16, gap = 60;
        var items = [
          [
            r.pInm,
            r.inm,
            'Inmediata',
            G
          ],
          [
            r.pPar,
            r.par,
            'Parcial',
            YW
          ],
          [
            r.pDes,
            r.des,
            'Después',
            R
          ]
        ];
        var x0 = RIGHT - 3 - R0 - gap * 2;
        var cy = yTit + 6;
        items.forEach(function(it, i) {
          var cx = x0 + i * gap;
          fill(it[3]);
          doc.circle(X(cx), Y(cy), S(R0), 'F');
          txt(it[0] + '%', cx, cy - 8, 11, 1, [
            255,
            255,
            255
          ], 'center');
          txt(it[1] + ' u', cx, cy + 3, 6.5, 0, [
            255,
            255,
            255
          ], 'center');
          txt(it[2], cx, cy + R0 + 1, 7, 1, it[3], 'center');
        });
      }
      function cab() {
        txt('MINECORE S.A.S', 28.5, 30, 10.3, 1, OLIVE);
        txt('RUC 1793194965001', 28.5, 43, 8.9, 0);
        txt('www.minecore.ec', 28.5, 54, 8.9, 0);
        txt(TITLES[kind] || 'COTIZACIÓN DE VENTAS', RIGHT, 30, 14.8, 0, OLIVE, 'right');
        txt('Numero de Orden', 330, 46, 8.9, 1);
        txt(d.num || '', RIGHT, 46, 8.9, 0, INK, 'right');
        txt('Cliente', 330, 58, 8.9, 1);
        txt(d.cliente || '', RIGHT, 58, 8.9, 0, INK, 'right');
      }
      function hdr(y) {
        txt('Producto', 45.6, y, 8.9, 0);
        txt('Cant.', 372, y, 8.9, 0, INK, 'right');
        txt('Stock', 420, y, 8.9, 0, INK, 'right');
        txt('Entrega', 446, y, 8.9, 0);
        rect(LEFT, y + 13.6, RIGHT - LEFT, 0.8, RULE);
        return y + 20;
      }
      doc.addPage();
      cab();
      var y = 84;
      txt('TIEMPOS DE ENTREGA', 28.5, y, 12, 1, OLIVE);
      txt('Disponibilidad y plazo estimado de entrega por producto, contados desde la confirmación de la orden.', 28.5, y + 16, 8.3, 0, QTYC);
      burbujas(E, y); /* t2205u: más pequeñas, a la derecha, misma línea del título */ 
      y = hdr(y + 38);
      E.forEach(function(e, ri) {
        var ln = lineas.filter(function(l) {
          return e.line_id && l.line_id === e.line_id || !e.line_id && l.sku === e.sku;
        })[0] || {};
        var nm = wrap(e.nombre || ln.nombre, 250, 8.9, 0), sub = [
          e.codigo || ln.codigo,
          e.sku
        ].filter(Boolean), fh = e.filas.length * 16, h = Math.max(36, nm.length * 11 + sub.length * 10 + 8, fh + 8);
        if (y + h > BOTTOM - 90) {
          doc.addPage();
          cab();
          y = hdr(84);
        }
        if (ri % 2 === 1) rect(LEFT, y, RIGHT - LEFT, h, ALT);
        txt(String(ri + 1), 34.5, y + h / 2 - 5, 8.9, 0);
        if (ln._im) image(ln._im, 45.6, y + (h - 26) / 2, 26, 26);
        var ty = y + 4;
        nm.forEach(function(t) {
          txt(t, 76, ty, 8.9, 0);
          ty += 11;
        });
        sub.forEach(function(t) {
          txt(t, 76, ty, 7.6, 0, QTYC);
          ty += 10;
        });
        txt(qty(e.cant), 372, y + h / 2 - 5, 8.9, 0, INK, 'right');
        var sc = e.stock === 'Sí' ? G : e.stock === 'No' ? R : O;
        pill(e.stock, 424, y + h / 2 - (e.stockSub ? 11 : 6.5), sc, 'right');
        if (e.stockSub) txt(e.stockSub, 418, y + h / 2 + 4, 7.6, 0, O, 'right');
        var fy = y + (h - fh) / 2 + 1.5;
        e.filas.forEach(function(f) {
          pill(f, 446, fy, cPl(f));
          fy += 16;
        });
        y += h;
      });
      y += 18;
      if (y + 60 > BOTTOM) {
        doc.addPage();
        cab();
        y = 84;
      }
      var lx = 28.5;
      [
        [
          'Inmediata',
          G
        ],
        [
          'Hasta 15 días',
          O
        ],
        [
          'Más de 15 días',
          R
        ],
        [
          'Por confirmar',
          N
        ]
      ].forEach(function(z) {
        lx += pill(z[0], lx, y, z[1]) + 8;
      });
      y += 26;
      [
        '- Los plazos son estimados en días laborables y están sujetos a disponibilidad del fabricante y tiempos de importación.',
        '- La entrega parcial de los productos en stock puede realizarse de inmediato mientras se completa el saldo.'
      ].forEach(function(t) {
        wrap(t, 530, 8.3, 0).forEach(function(w) {
          txt(w, 28.5, y, 8.3, 0, QTYC);
          y += 11;
        });
      });
    }
    function letterhead(title, meta, sub) {
      if (A4) {
        image(MC_PICK_LOGO, 31, 36, 100.6, 62.7);
        txt('MINECORE S.A.S', 160.9, 29.4, 10.3, 1, OLIVE);
        [
          'RUC 1793194965001',
          'Alpallana y Diego de Almagro',
          'Quito, Pichincha',
          '170518 Ecuador',
          'www.minecore.ec'
        ].forEach(function(a, i) {
          txt(a, 160.9, 41.2 + i * 10.5, 8.9, 0);
        });
        txt(title, RIGHT, 30.1, 14.8, 0, OLIVE, 'right');
        code128(d.num || '', 317.2, 49.5, 250.5, 19);
        meta.forEach(function(m, i) {
          txt(m[0], 317.2, 74.4 + i * 12, 10.3, 1);
          txt(m[1], RIGHT, 74.9 + i * 12, 8.9, 0, INK, 'right');
        });
        return;
      }
      image(MC_PICK_LOGO, 10, 8, 108, 67.3);
      txt('MINECORE S.A.S', 132.4, 0.9, 10.3, 1, OLIVE);
      [
        'RUC 1793194965001',
        'Alpallana y Diego de Almagro',
        'Quito, Pichincha',
        '170518 Ecuador',
        'www.minecore.ec'
      ].forEach(function(a, i) {
        txt(a, 132.4, 12.7 + i * 10.5, 8.9, 0);
      });
      txt(title, RIGHT, 1.6, 14.8, 0, OLIVE, 'right');
      var by = 20;
      if (sub) {
        txt(sub, RIGHT, 19.4, 8.9, 0, INK, 'right');
        by = 31;
      }
      code128(d.num || '', 362, by, 250, 20.5);
      var mt = sub ? 56.4 : 45.9;
      meta.forEach(function(m, i) {
        txt(m[0], 361.5, mt + i * 12, 10.3, 1);
        txt(m[1], RIGHT, mt + 0.5 + i * 12, 8.9, 0, INK, 'right');
      });
    }
    /* ---------- bloque de datos (etiqueta oliva + valor) ---------- */ function grid(xs, rows, top) {
      var y = top;
      rows.forEach(function(r) {
        var maxL = 1;
        r.forEach(function(c, i) {
          if (!c) return;
          var w = (i + 1 < xs.length ? xs[i + 1] - xs[i] : RIGHT - xs[i]) - 8;
          txt(c[0], xs[i], y, 10.3, 1, OLIVE);
          var v = Array.isArray(c[1]) ? c[1] : [
            c[1]
          ];
          var ls = [];
          v.forEach(function(s) {
            ls = ls.concat(wrap(s, w, 8.9, 0));
          });
          if (!ls.length) ls = [
            ''
          ];
          ls.forEach(function(s, j) {
            txt(s, xs[i], y + 11.8 + j * 10.5, 8.9, 0);
          });
          maxL = Math.max(maxL, ls.length);
        });
        y += 11.8 + maxL * 10.5 + 12.2;
      });
      return y;
    }
    /* ---------- tabla ---------- */ function prodBlock(l, x, w, imSz) {
      var tx = x + (imSz && l._im ? imSz + 6 : imSz ? imSz + 6 : 0);
      var nm = wrap(l.nombre || l.sku || '', x + w - tx, 10.3, 1);
      if (nm.length > 3) nm = nm.slice(0, 3);
      var codes = [];
      if (l.codigo) wrap(l.codigo, x + w - tx, 8.9, 0).slice(0, 3).forEach(function(c) {
        codes.push([
          c,
          0
        ]);
      });
      if (l.sku) codes.push([
        l.sku,
        1
      ]);
      if (kind === 'pend' && l.categoria) codes.push([
        l.categoria,
        0
      ]);
      return {
        tx: tx,
        nm: nm,
        codes: codes,
        h: nm.length * 12 + codes.length * 10.4
      };
    }
    /* b775 (OV PDF descuento): copia EXACTA del helper del portal (index.html, b512/b513/b548) para que el PDF de OV del servidor
       («Enviar a facturar» / auto-facturar / Recibido) muestre el precio unitario tachado y el precio c/desc. como la cotización.
       Regla permanente: el PDF de OV y el de cotización usan el MISMO helper de columnas de descuento, en portal y en servidor. */
    function pdfDescPct(l) {
      var d = parseFloat(l && l.descuento);
      return isFinite(d) && d > 0 && d <= 100 ? d : 0;
    }
    function pdfNeto(l) {
      var p = parseFloat(l.precio) || 0, d = pdfDescPct(l);
      return mcRound(p * (100 - d) + 1e-6) / 100;
    }
    function sinDescCols(cols) {
      var i = cols.findIndex(function(c) {
        return c.type === 'pct' && c.key === 'descuento';
      });
      if (i < 0) return cols;
      var sh = 24;
      return cols.filter(function(c, j) {
        return j !== i;
      }).map(function(c) {
        c = Object.assign({}, c);
        if (c.key === 'subtotal') {
          c.x = 505;
          c.w = 56.7;
        } else if (c.type === 'money' && c.key === 'precio') {
          c.x = 436;
          c.w = 56;
        } else if (c.type === 'prod') c.w += sh;
        else if (c.type !== 'num' && c.x < 410) c.x += sh;
        return c;
      });
    }
    function descCols(cols, rows, pre) {
      if (!rows.some(function(l) {
        return pdfDescPct(l) > 0;
      })) return sinDescCols(cols);
      var i = cols.findIndex(function(c) {
        return c.key === 'precio';
      });
      if (i < 0) return cols;
      var out = cols.slice(0, i), sh = 32;
      out.forEach(function(c) {
        if (c.type === 'prod') c.w -= sh;
        else if (c.type !== 'num') c.x -= sh;
        if (c.type === 'qty' && c.head === 'Cantidad') c.head = 'Cant.';
      });
      return out.concat([
        {
          type: 'strike',
          key: 'precio',
          head: pre + '\nunitario',
          x: 368,
          w: 46,
          align: 'right'
        },
        {
          type: 'dpct',
          key: 'descuento',
          head: 'Desc.',
          x: 418,
          w: 28,
          align: 'right'
        },
        {
          type: 'neto',
          key: 'precio',
          head: pre + '\nc/desc.',
          x: 452,
          w: 50,
          align: 'right'
        },
        {
          type: 'money',
          key: 'subtotal',
          head: 'Subtotal',
          x: 506,
          w: 56,
          align: 'right'
        }
      ]);
    }
    function table(cols, rows, top, o) {
      o = o || {};
      function head(y) {
        var hh = 0;
        cols.forEach(function(c) {
          if (!c.head) return;
          var hs = String(c.head).split('\n');
          hs.forEach(function(h, j) {
            var yy = y + (hs.length > 1 ? j * 11 - 8 : 0);
            txt(h, c.align === 'right' ? c.x + c.w : c.x, yy, 8.9, 0, INK, c.align === 'right' ? 'right' : undefined);
          });
        });
        rect(LEFT - (A4 ? 0 : 0), y + 13.6, RIGHT - LEFT - (A4 ? 0 : 4), 0.8, RULE);
        return y + 14.4;
      }
      var y = head(top);
      var tot = 0;
      rows.forEach(function(l, ri) {
        var heights = [
          24
        ];
        var blocks = {};
        cols.forEach(function(c) {
          if (c.type === 'prod') {
            var b = prodBlock(l, c.x, c.w, c.img);
            blocks[c.key] = b;
            heights.push(Math.max(b.h, c.img && l._im ? c.img : 0) + 12);
          } else if (c.type === 'text') {
            var ls = wrap(l[c.key], c.w - 4, 8.9, 0);
            blocks[c.key] = ls;
            heights.push(ls.length * 14.2 + 10);
          } else if (c.type === 'barcode') {
            heights.push(40);
          }
        });
        var h = Math.max.apply(null, heights);
        if (y + h > BOTTOM) {
          doc.addPage();
          y = head(A4 ? 40 : 20);
        }
        if (ri % 2 === 1) rect(LEFT, y, RIGHT - LEFT - (A4 ? 0 : 4), h, ALT);
        var mid = y + h / 2;
        cols.forEach(function(c) {
          var v = l[c.key];
          if (c.type === 'num') txt(String((c.base || 0) + ri + 1), c.x, y + 6, 8.9, 0);
          else if (c.type === 'urg') {
            if (l[c.key]) {
              var uw = tw('URGENTE', 7.6, 1) + 14;
              fill([
                230,
                126,
                34
              ]);
              doc.roundedRect(X(c.x + c.w - uw), Y(mid - 7), S(uw), S(14), S(2), S(2), 'F');
              txt('URGENTE', c.x + c.w - uw / 2, mid - 4.2, 7.6, 1, WHITE, 'center');
            } else txt('—', c.x + c.w - 10, mid - 4.8, 8.9, 0, QTYC, 'center');
          } else if (c.type === 'check') {
            doc.setDrawColor(154, 154, 154);
            doc.setLineWidth(S(0.9));
            doc.roundedRect(X(c.x), Y(y + 5), S(11.5), S(11.5), S(2.2), S(2.2), 'S');
          } else if (c.type === 'prod') {
            var b = blocks[c.key];
            var bh = Math.max(b.h, c.img && l._im ? c.img : 0);
            var t0 = y + (h - bh) / 2;
            if (c.img && l._im) image(l._im, c.x, y + (h - c.img) / 2, c.img, c.img);
            var ty = y + (h - b.h) / 2;
            b.nm.forEach(function(s, j) {
              txt(s, b.tx, ty + j * 12, 10.3, 1);
            });
            b.codes.forEach(function(cd, j) {
              txt(cd[0], b.tx, ty + b.nm.length * 12 + j * 10.4, 8.9, 0, INK, undefined, cd[1] === 1);
            });
          } else if (c.type === 'text') {
            var ls = blocks[c.key];
            ls.forEach(function(s, j) {
              txt(s, c.x, mid - ls.length * 7.1 + j * 14.2 + 2.6, 8.9, 0);
            });
          } else if (c.type === 'qty') {
            var q = qty(v);
            var pw = Math.max(17.5, tw(q, 8.9, 1) + 9.5);
            var px = c.x + (c.pad || 0);
            rect(px, mid - 6.8, pw, 13.6, PILL);
            txt(q, px + pw / 2, mid - 4.6, 8.9, 1, QTYC, 'center');
            tot += parseFloat(v) || 0;
          } else if (c.type === 'strike') {
            /* b775: igual que el portal */ var pd = pdfDescPct(l), pv = v == null || v === '' ? '' : money(v);
            if (pd > 0) {
              rect(c.x - 3, mid - 8.5, c.w + 5, 17, PILL);
              var sw = tw(pv, 7.6, 0);
              txt(pv, c.x + c.w, mid - 4.2, 7.6, 0, QTYC, 'right');
              doc.setDrawColor(120, 120, 120);
              doc.setLineWidth(S(0.7));
              doc.line(X(c.x + c.w - sw), Y(mid - 0.4), X(c.x + c.w), Y(mid - 0.4));
            } else txt(pv, c.x + c.w, mid - 4.8, 8.9, 0, INK, 'right');
          } else if (c.type === 'dpct') {
            var pd2 = pdfDescPct(l);
            txt(pd2 > 0 ? qty(pd2) + ' %' : '—', c.x + c.w, mid - 4.2, 7.6, 0, INK, 'right');
          } else if (c.type === 'neto') txt(money(pdfNeto(l)), c.x + c.w, mid - 4.8, 8.9, 1, INK, 'right');
          else if (c.type === 'money') txt(v == null || v === '' ? '' : money(v), c.x + c.w, mid - 4.8, 8.9, 0, INK, 'right');
          else if (c.type === 'pct') txt(v == null || v === '' ? '' : qty(v) + ' %', c.x + c.w, mid - 4.8, 8.9, 0, INK, 'right');
          else if (c.type === 'kg') txt(v == null || v === '' ? '' : qty(v) + 'kg', c.x, mid - 4.8, 8.9, 0);
          else if (c.type === 'barcode') prodBarcode(v || l.sku, c.x, mid - 14, c.w, 26);
        });
        rect(LEFT, y + h - 0.4, RIGHT - LEFT - (A4 ? 0 : 4), 0.8, HAIR);
        y += h;
      });
      return {
        y: y,
        total: tot
      };
    }
    function totalQty(y, t) {
      var bx = 403, bw = 209, bh = 24;
      if (y + bh + 20 > BOTTOM) {
        doc.addPage();
        y = 20;
      }
      rect(bx, y + 18, bw, bh, OLIVE);
      txt('Total quantity', bx + 6, y + 18 + 6.5, 10.3, 1, WHITE);
      txt(qty(t), bx + bw - 6, y + 18 + 6.5, 10.3, 1, WHITE, 'right');
      return y + 18 + bh;
    }
    /* condiciones + caja de totales oliva + línea bancaria + marcas (OV y cotización) */ function cierre(y, conTotales) {
      var need = 230;
      if (y + need > BOTTOM) {
        doc.addPage();
        y = 30.7;
      } else y += 24;
      if (conTotales) {
        txt('CONDICIONES COMERCIALES', 28.5, y, 8.9, 0);
        [
          '- Los precios unitarios no incluyen IVA',
          '- Los precios son en dólares americanos',
          '- Los precios pueden variar sin previo aviso',
          '- Todas las ventas son finales, pasados los 7 días de facturación',
          'no se aceptara devolución de productos'
        ].forEach(function(s, i) {
          txt(s, 28.5, y + 19.5 + i * 19.5 - (i === 4 ? 6 : 0), 8.9, 0);
        });
        var tl = [
          [
            'Subtotal',
            money(d.subtotal)
          ]
        ];
        if (parseFloat(d.iva) > 0) tl.push([
          'IVA ' + qty(d.iva_pct) + '%',
          money(d.iva)
        ]);
        if (parseFloat(d.flete) > 0) tl.push([
          'Flete',
          money(d.flete)
        ]);
        var bh = 18 + tl.length * 16.5 + 24;
        rect(304, y + 5, 263.7, bh, OLIVE);
        tl.forEach(function(t, i) {
          txt(t[0], 310.1, y + 10.5 + i * 16.5, 8.9, 0, WHITE);
          txt(t[1], 561.7, y + 10.5 + i * 16.5, 8.9, 0, WHITE, 'right');
        });
        var ry = y + 10.5 + tl.length * 16.5 + 1;
        rect(310.1, ry, 251.6, 0.7, WHITE);
        txt('Total', 310.1, ry + 6, 10.3, 1, WHITE);
        txt(money(d.total), 561.7, ry + 6, 10.3, 1, WHITE, 'right');
        y += 135;
      } else y += 10;
      opt.__endY = y + 72;
      opt.__endP = doc.getNumberOfPages();
      txt('Minecore S.A.S - RUC 1793194965001 - Banco Pichincha - Cuenta Corriente - 2100267034', PW / 2, y, 8.9, 0, INK, 'center');
      if (typeof MC_DOC_BRANDS !== 'undefined') {
        var cx = [
          124,
          297,
          470
        ];
        MC_DOC_BRANDS.forEach(function(b, i) {
          var w = 72, h = w * b.h / b.w;
          if (h > 30) {
            h = 30;
            w = h * b.w / b.h;
          }
          image(b.img, cx[i] - w / 2, y + 50 - h / 2, w, h);
        });
      }
    }
    var TITLES = {
      so: 'ORDEN DE VENTA',
      sq: 'COTIZACIÓN DE VENTAS',
      sq_noprice: 'COTIZACIÓN DE VENTAS',
      sq_nocat: 'COTIZACIÓN DE VENTAS',
      receipt: 'Receipt',
      pick: 'Lista de preparación',
      packing: 'Packing List',
      boxlabel: 'Box label',
      boxcontent: 'Box content list',
      invoice: 'Invoice',
      pend: 'Informe de pendientes',
      acta: 'Acta de entrega y recepción'
    };
    var dir = d.direccion || [];
    var prodRows = lineas.filter(function(l) {
      return kind === 'so' || kind.indexOf('sq') === 0 || kind === 'invoice' || l.item_type !== 'service';
    });
    if (kind === 'so' || kind.indexOf('sq') === 0) {
      letterhead(opt && opt.recibido && kind === 'so' ? 'Acta de entrega y recepción' /* r490 EFCH t1066 REGLA: título fijo sin número; el número va en «Numero de Orden» */  : TITLES[kind], [
        [
          'Numero de Orden',
          d.num
        ],
        [
          'Fecha',
          fmtD(d.fecha)
        ],
        [
          'Cliente',
          d.cliente
        ],
        [
          'RUC',
          d.ruc
        ]
      ]);
      var rows = [
        [
          [
            'Dirección de Envio',
            dir
          ],
          [
            'Contacto',
            d.contacto
          ],
          [
            'Teléfono',
            d.telefono
          ]
        ]
      ];
      if (kind === 'so') {
        rows.push([
          [
            'Email',
            d.email
          ],
          [
            'Representante de ventas',
            d.representante
          ],
          [
            'Fecha de vencimiento',
            fmtD(d.vence)
          ]
        ]);
        rows.push([
          [
            'Términos de pago',
            d.terminos
          ],
          [
            'Factura',
            d.factura
          ],
          d.cotizacion ? [
            'Viene de cotización',
            d.cotizacion
          ] : null
        ]);
      } else rows.push([
        [
          'Email',
          d.email
        ],
        [
          'Representante de ventas',
          d.representante
        ],
        [
          'Términos de pago',
          d.terminos
        ]
      ]);
      var y = grid([
        28.5,
        206.4,
        384.4
      ], rows, 134.4);
      txt('A CONTINUACIÓN PRESENTAMOS NUESTRA OFERTA, QUE ESPERAMOS SEA DE SU CONFORMIDAD' + (kind === 'so' ? '.' : ''), 28.5, y - 1.5, 8.9, 0);
      var cols = [
        {
          type: 'num',
          x: 34.5
        },
        {
          type: 'prod',
          key: 'p',
          head: 'Producto',
          x: 45.6,
          w: 250,
          img: 26
        }
      ];
      if (kind !== 'sq_nocat') cols.push({
        type: 'text',
        key: 'categoria',
        head: 'Categoria',
        x: 304.1,
        w: 62
      });
      cols.push({
        type: 'qty',
        key: 'cantidad',
        head: 'Cantidad',
        x: 368.3,
        pad: 2
      });
      if (opt.entregas && kind.indexOf('sq') === 0) {
        cols[cols.length - 1].head = 'Cant.';
        if (kind !== 'sq_noprice') {
          prodRows.forEach(function(l) {
            var c = parseFloat(l.cantidad) || 0;
            l._pf = c ? mcRound((parseFloat(l.subtotal) || 0) / c * 100) / 100 : parseFloat(l.precio) || 0;
          });
          cols.push({
            type: 'money',
            key: '_pf',
            head: 'P. unitario',
            x: 440,
            w: 56,
            align: 'right'
          }, {
            type: 'money',
            key: 'subtotal',
            head: 'Subtotal',
            x: 508,
            w: 54,
            align: 'right'
          });
        }
      } else if (kind !== 'sq_noprice') cols.push({
        type: 'money',
        key: 'precio',
        head: 'Precio\nunitario',
        x: 410,
        w: 51.8,
        align: 'right'
      }, {
        type: 'pct',
        key: 'descuento',
        head: 'Descuento',
        x: 465,
        w: 46.8,
        align: 'right'
      }, {
        type: 'money',
        key: 'subtotal',
        head: 'Subtotal',
        x: 515,
        w: 46.7,
        align: 'right'
      });
      if (kind === 'sq_nocat') {
        cols[1].w = 310;
      }
      if (kind !== 'sq_noprice') cols = descCols(cols, prodRows, 'Precio'); /* b775: mismo helper que el portal */
      cols[1].x = 45.6;
      var t = prodRows.length ? table(cols, prodRows, y + 30) : {
        y: y + 20
      };
      cierre(t.y, kind !== 'sq_noprice');
      if (opt.entregas && kind.indexOf('sq') === 0) {
        txt('Tiempos de entrega por producto: ver página ' + (doc.internal.getNumberOfPages() + 1) + '.', 28.5, BOTTOM - 4, 8.9, 0, QTYC);
        entregasPag(opt.entregas);
      }
    } else if (kind === 'pend') {
      /* b341: Informe de pendientes por recibir (OC) / por entregar (OV), formato Stock Pilot */ var so = d.tipo === 'so', G = {}, ord = [];
      lineas.forEach(function(l) {
        if (!G[l.num]) {
          G[l.num] = {
            num: l.num,
            fecha: l.fecha,
            ls: []
          };
          ord.push(l.num);
        }
        G[l.num].ls.push(l);
      });
      var nurg = lineas.filter(function(l) {
        return l.urgente;
      }).length, tot = lineas.reduce(function(a, l) {
        return a + (+l.valor || 0);
      }, 0);
      function cab() {
        image(MC_PICK_LOGO, 31, 36, 100.6, 62.7);
        txt('MINECORE S.A.S', 160.9, 29.4, 10.3, 1, OLIVE);
        [
          'RUC 1793194965001',
          'Alpallana y Diego de Almagro',
          'Quito, Pichincha',
          '170518 Ecuador',
          'www.minecore.ec'
        ].forEach(function(a, i) {
          txt(a, 160.9, 41.2 + i * 10.5, 8.9, 0);
        });
        var tl = wrap(so ? 'INFORME DE PENDIENTES POR ENTREGAR' : 'INFORME DE PENDIENTES POR RECIBIR', 230, 14.8, 1), ty = 29;
        tl.forEach(function(t) {
          txt(t, RIGHT, ty, 14.8, 1, OLIVE, 'right');
          ty += 16;
        });
        if (d.socio) {
          txt((so ? 'Cliente: ' : 'Proveedor: ') + d.socio, RIGHT, ty, 12, 1, OLIVE, 'right');
          ty += 16;
        }
        txt('Fecha: ' + MCStd.fecha(d.fecha), RIGHT, ty, 8.9, 0, QTYC, 'right');
        ty += 12;
        txt((so ? 'OVs' : 'OCs') + ' con pendiente: ' + ord.length + ' · Líneas: ' + lineas.length, RIGHT, ty, 8.9, 0, QTYC, 'right');
      }
      cab();
      var y = 118, base = 0;
      ord.forEach(function(k) {
        var g = G[k], st = g.ls.reduce(function(a, l) {
          return a + (+l.valor || 0);
        }, 0), gu = g.ls.filter(function(l) {
          return l.urgente;
        }).length;
        if (y + 90 > BOTTOM) {
          doc.addPage();
          y = 40;
        }
        txt((so ? 'OV ' : 'OC ') + g.num + ' · ' + String(g.fecha || '').slice(0, 10) + (so && g.ls[0].socio && !d.socio ? ' · ' + g.ls[0].socio : '') + (!so && g.ls[0].socio && !d.socio ? ' · ' + g.ls[0].socio : '') + ' · Subtotal pendiente: ' + money(st), 28.5, y, 10.3, 1);
        var cols = [
          {
            type: 'num',
            x: 31,
            base: base,
            head: '#'
          },
          {
            type: 'prod',
            key: 'p',
            head: 'Foto    Producto',
            x: 50,
            w: 230,
            img: 26
          },
          {
            type: 'text',
            key: '_ped',
            head: 'Pedido',
            x: 300,
            w: 30
          },
          {
            type: 'text',
            key: '_rec',
            head: so ? 'Entreg.' : 'Recib.',
            x: 335,
            w: 30
          },
          {
            type: 'qty',
            key: 'pendiente',
            head: 'Pendiente',
            x: 372,
            pad: 4
          },
          {
            type: 'money',
            key: 'precio',
            head: so ? 'Precio unit.' : 'Costo unit.',
            x: 403,
            w: 48,
            align: 'right'
          },
          {
            type: 'money',
            key: 'valor',
            head: 'Valor pend.',
            x: 455,
            w: 52,
            align: 'right'
          },
          {
            type: 'urg',
            key: 'urgente',
            head: 'Estado',
            x: 520,
            w: 47
          }
        ];
        g.ls.forEach(function(l) {
          l._ped = qty(l.pedido);
          l._rec = qty(l.recibido);
        });
        var t = table(cols, g.ls, y + 16);
        y = t.y + 6;
        if (y + 16 > BOTTOM) {
          doc.addPage();
          y = 40;
        }
        txt('Total ' + (so ? 'OV ' : 'OC ') + g.num + ': ' + money(st) + ' (' + g.ls.length + ' líneas' + (gu ? ', ' + gu + ' URGENTE' : '') + ')', RIGHT, y, 10.3, 1, INK, 'right');
        y += 30;
        base += g.ls.length;
      });
      if (y + 40 > BOTTOM) {
        doc.addPage();
        y = 40;
      }
      txt('TOTAL GENERAL PENDIENTE · ' + ord.length + (so ? ' OVs' : ' OCs') + ' · ' + lineas.length + ' líneas · ' + nurg + ' URGENTE · ' + money(tot) + ' USD', PW / 2, y, 10.3, 1, OLIVE, 'center');
      txt('Generado ' + (d.generado || '') + ' America/Guayaquil · Minecore' + (d.socio ? ' · ' + (so ? 'Cliente: ' : 'Proveedor: ') + d.socio : '') + ' · uso interno · URGENTE = ' + (so ? 'sin stock ni OC que cubra la demanda' : 'producto con demanda en OV abiertas mayor al stock'), PW / 2, y + 18, 7.6, 0, QTYC, 'center');
      var np = doc.getNumberOfPages();
      for(var pg = 1; pg <= np; pg++){
        doc.setPage(pg);
        txt('Página ' + pg, PW / 2, BOTTOM + 20, 7.6, 0, QTYC, 'center');
      }
    } else if (kind === 'acta') {
      /* b341: documento estándar Minecore (mismo membrete/fuentes/títulos que cotización y OV) para acta, transferencia, OC y hoja de conteo.
         d.titulo, d.meta [[k,v]], d.grid [[[k,v]..]], d.cols (spec de table), d.totalTxt, d.totales [[k,v,bold]], d.nota {t,txt}, d.firmas */ letterhead(d.titulo || 'ACTA DE ENTREGA Y RECEPCIÓN', (d.meta || [
        [
          'Numero',
          d.num
        ],
        [
          'Fecha',
          fmtD(d.fecha)
        ],
        [
          'Cliente',
          d.cliente
        ],
        [
          'RUC',
          d.ruc
        ]
      ]).filter(function(m) {
        return m[1];
      }));
      var gr = (d.grid || [
        [
          [
            'Desde',
            d.desde
          ],
          [
            'Hacia',
            d.hacia
          ],
          [
            'Entregado por',
            d.entregado
          ]
        ]
      ]).map(function(r) {
        return r.map(function(c) {
          return c && c[1] ? c : null;
        });
      }).filter(function(r) {
        return r.some(Boolean);
      });
      var mt = 134.4 + Math.max(0, (d.meta || [
        1,
        1,
        1,
        1
      ]).filter(function(m) {
        return !m.length || m[1];
      }).length - 4) * 12 + (d.meta && d.meta.length > 4 ? 6 : 0);
      var ya = gr.length ? grid([
        28.5,
        206.4,
        384.4
      ], gr, mt) : mt;
      var ta = table(d.cols || [
        {
          type: 'num',
          x: 34.5
        },
        {
          type: 'prod',
          key: 'p',
          head: 'Producto',
          x: 45.6,
          w: 280,
          img: 26
        },
        {
          type: 'qty',
          key: 'cantidad',
          head: 'Cant.',
          x: 340,
          pad: 2
        },
        {
          type: 'text',
          key: 'from_sub',
          head: 'Desde sub.',
          x: 385,
          w: 80
        },
        {
          type: 'text',
          key: 'to_sub',
          head: 'Hacia sub.',
          x: 470,
          w: 97
        }
      ], lineas, ya + 6);
      var y = ta.y + 14;
      if (y + 20 > BOTTOM) {
        doc.addPage();
        y = 40;
      }
      if (d.totales && d.totales.length) {
        var bh = 10 + d.totales.length * 16.5;
        if (y + bh > BOTTOM) {
          doc.addPage();
          y = 40;
        }
        rect(304, y, 263.7, bh, OLIVE);
        d.totales.forEach(function(t, k) {
          txt(t[0], 310.1, y + 5 + k * 16.5, t[2] ? 10.3 : 8.9, t[2] ? 1 : 0, WHITE);
          txt(t[1], 561.7, y + 5 + k * 16.5, t[2] ? 10.3 : 8.9, t[2] ? 1 : 0, WHITE, 'right');
        });
        y += bh + 16;
      }
      txt(d.totalTxt || 'Total unidades: ' + qty(ta.total) + '   ·   Líneas: ' + lineas.length, 28.5, y, 8.9, 1);
      y += 24;
      var nota = d.nota || (d.disclaimer ? {
        t: 'Disclaimer',
        txt: d.disclaimer
      } : null);
      if (nota && nota.txt) {
        var dl = [];
        String(nota.txt).split(/\n/).forEach(function(par) {
          var w = wrap(par, RIGHT - 28.5, 8.9, 0);
          dl = dl.concat(w.length ? w : [
            ''
          ]);
        });
        if (y + 14 + dl.length * 11 > BOTTOM - (d.firmas === false ? 10 : 90)) {
          doc.addPage();
          y = 40;
        }
        txt(nota.t || 'Notas', 28.5, y, 10.3, 1, OLIVE);
        y += 15;
        dl.forEach(function(l) {
          txt(l, 28.5, y, 8.9, /FECHA DE CORTE/i.test(l) ? 1 : 0);
          y += 11;
        });
        y += 8;
      }
      if (d.firmas !== false) {
        if (y + 80 > BOTTOM) {
          doc.addPage();
          y = 40;
        }
        y = Math.max(y + 20, BOTTOM - 90);
        var F = d.firmas && d.firmas.length ? d.firmas : [
          [
            'Entregado por · MINECORE',
            d.entregado || ''
          ],
          [
            'Recibido por' + (d.cliente ? ' · ' + d.cliente : ''),
            'Nombre, C.I. y fecha',
            1
          ]
        ];
        [
          28.5,
          306
        ].forEach(function(fx, k) {
          var f = F[k];
          if (!f) return;
          txt(f[0], fx, y, 10.3, 1, OLIVE);
          if (f.im) image(f.im, fx, y + 4, k ? 120 : 110, 42); /* MD-20: firma capturada en Entregas; no toca el membrete */ 
          rect(fx, y + 48, k ? 261 : 230, 0.6, RULE);
          txt('Firma', fx, y + 52, 8.9, 0, QTYC);
          txt(f[1] || '', fx, y + 64, 8.9, 0, f[2] ? QTYC : INK);
        });
      }
      var np = doc.getNumberOfPages();
      for(var pg = 1; pg <= np; pg++){
        doc.setPage(pg);
        txt('Minecore S.A.S · ' + (d.num || '') + ' · pág. ' + pg + '/' + np, PW / 2, BOTTOM + 20, 7.6, 0, QTYC, 'center');
      }
    } else if (kind === 'receipt' || kind === 'invoice') {
      letterhead(TITLES[kind], kind === 'receipt' ? [
        [
          'Order number',
          d.num
        ],
        [
          'Invoiced date',
          fmtD(d.facturado)
        ]
      ] : [
        [
          'Order number',
          d.num
        ],
        [
          'Invoiced date',
          fmtD(d.facturado)
        ],
        [
          'Fecha de vencimiento',
          fmtD(d.vence)
        ]
      ]);
      var rr = [
        [
          [
            'Dirección de Envio',
            dir
          ],
          [
            'Dirección de envío',
            dir
          ]
        ],
        [
          [
            'Contacto',
            d.contacto
          ],
          [
            'Teléfono',
            d.telefono
          ]
        ],
        [
          [
            'Email',
            d.email
          ],
          [
            'Representante de ventas',
            d.representante
          ]
        ]
      ];
      if (kind === 'invoice') rr.push([
        [
          'Fecha de vencimiento',
          fmtD(d.vence)
        ],
        [
          'Términos de pago',
          d.terminos
        ]
      ]);
      rr.push([
        [
          'FACTURA',
          d.factura
        ],
        d.cotizacion ? [
          'Viene de cotización',
          d.cotizacion
        ] : null
      ]);
      var y2 = grid([
        0,
        306
      ], rr, kind === 'invoice' ? 93.9 : 87.9);
      if (kind === 'receipt') {
        table([
          {
            type: 'num',
            x: 6
          },
          {
            type: 'prod',
            key: 'p',
            head: 'Product',
            x: 17.1,
            w: 410,
            img: 16
          },
          {
            type: 'text',
            key: 'categoria',
            head: 'Category',
            x: 435.6,
            w: 112
          },
          {
            type: 'qty',
            key: 'cantidad',
            head: 'Cantidad',
            x: 555.4,
            pad: 4
          }
        ], prodRows, y2 + 5);
      } else {
        var ti = table([
          {
            type: 'prod',
            key: 'p',
            head: 'Product',
            x: 6,
            w: 262,
            img: 14
          },
          {
            type: 'qty',
            key: 'cantidad',
            head: 'Cantidad',
            x: 275.3,
            pad: 4
          },
          {
            type: 'money',
            key: 'precio',
            head: 'Precio unitario',
            x: 370,
            w: 67.7,
            align: 'right'
          },
          {
            type: 'pct',
            key: 'descuento',
            head: 'Discount',
            x: 460,
            w: 45,
            align: 'right'
          },
          {
            type: 'money',
            key: 'subtotal',
            head: 'Subtotal',
            x: 540,
            w: 66,
            align: 'right'
          }
        ], prodRows, y2 + 5);
        var ty = ti.y + 20;
        if (ty + 70 > BOTTOM) {
          doc.addPage();
          ty = 20;
        }
        txt('Subtotal', 412, ty, 8.9, 0, [
          90,
          90,
          90
        ]);
        txt(money(d.subtotal), 606, ty, 8.9, 0, [
          90,
          90,
          90
        ], 'right');
        if (parseFloat(d.iva) > 0) {
          txt('IVA ' + qty(d.iva_pct) + '%', 412, ty + 19, 8.9, 0, [
            90,
            90,
            90
          ]);
          txt(money(d.iva), 606, ty + 19, 8.9, 0, [
            90,
            90,
            90
          ], 'right');
        }
        rect(412, ty + 35, 194, 0.7, RULE);
        txt('Total', 412, ty + 42, 10.3, 1);
        txt(money(d.total), 606, ty + 42, 10.3, 1, INK, 'right');
      }
    } else if (kind === 'pick') {
      letterhead('Lista de preparación', [
        [
          'Order number',
          d.num
        ],
        [
          'Fecha',
          fmtD(d.fecha)
        ],
        [
          'Cliente',
          d.cliente
        ],
        [
          'RUC',
          d.ruc
        ]
      ]);
      var y3 = grid([
        0,
        201.9,
        403.9
      ], [
        [
          [
            'Cliente',
            d.cliente
          ],
          [
            'Contacto',
            d.contacto
          ],
          [
            'Teléfono',
            d.telefono
          ]
        ],
        [
          [
            'Email',
            d.email
          ],
          [
            'Representante de ventas',
            d.representante
          ],
          [
            'FACTURA',
            d.factura
          ]
        ],
        [
          [
            'Fecha de vencimiento',
            fmtD(d.vence)
          ]
        ]
      ], 105.9);
      /* inFlow ordena el pick list por sububicación para recorrer la bodega */ var pr = prodRows.slice().sort(function(a, b) {
        return String(a.sububicacion || '~').localeCompare(String(b.sububicacion || '~'), 'es', {
          numeric: true
        });
      });
      var tp = table([
        {
          type: 'num',
          x: 6
        },
        {
          type: 'check',
          x: 16
        },
        {
          type: 'prod',
          key: 'p',
          head: 'Product',
          x: 32.1,
          w: 330,
          img: 38
        },
        {
          type: 'text',
          key: 'categoria',
          head: 'Category',
          x: 366.2,
          w: 54
        },
        {
          type: 'text',
          key: 'ubicacion',
          head: 'Ubicación',
          x: 421.9,
          w: 62
        },
        {
          type: 'text',
          key: 'sububicacion',
          head: 'Sububicación',
          x: 485.5,
          w: 68
        },
        {
          type: 'qty',
          key: 'cantidad',
          head: 'Cantidad',
          x: 556.3,
          pad: 4
        }
      ], pr, y3 + 5);
      totalQty(tp.y, tp.total);
    } else if (kind === 'packing' || kind === 'boxlabel' || kind === 'boxcontent') {
      var groups = cajas.length ? cajas.map(function(k) {
        return {
          k: k,
          ls: k.lineas
        };
      }) : [
        {
          k: null,
          ls: prodRows
        }
      ];
      groups.forEach(function(g, gi) {
        if (gi > 0) doc.addPage();
        var sub = kind === 'packing' ? null : 'Box ' + (gi + 1) + ' of ' + groups.length;
        if (kind === 'packing') {
          letterhead('Packing List', [
            [
              'Order number',
              d.num
            ],
            [
              'Date',
              fmtD(d.fecha)
            ],
            [
              'Customer',
              d.cliente
            ],
            [
              'Customer ID',
              d.ruc
            ]
          ]);
          var y4 = grid([
            0,
            201.9,
            403.9
          ], [
            [
              [
                'Customer',
                d.cliente
              ],
              [
                'Id number',
                d.ruc
              ],
              [
                'Address',
                dir
              ]
            ],
            [
              [
                'Contact name',
                d.contacto
              ],
              [
                'Telephone',
                d.telefono
              ],
              [
                'Email',
                d.email
              ]
            ]
          ], 105.9);
          var ls = g.ls.map(function(l) {
            var o = {};
            for(var k in l)o[k] = l[k];
            o.peso_tot = l.peso != null && l.peso !== '' ? (parseFloat(l.peso) || 0) * (parseFloat(l.cantidad) || 0) : null;
            return o;
          });
          var tk = table([
            {
              type: 'num',
              x: 6
            },
            {
              type: 'prod',
              key: 'p',
              head: 'Product',
              x: 17.1,
              w: 395,
              img: 36
            },
            {
              type: 'kg',
              key: 'peso',
              head: 'Weight',
              x: 422.1
            },
            {
              type: 'qty',
              key: 'cantidad',
              head: 'Cantidad',
              x: 485.4,
              pad: 2
            },
            {
              type: 'kg',
              key: 'peso_tot',
              head: 'Total weight',
              x: 548.8
            }
          ], ls, y4 + 5);
          var pw = 0;
          ls.forEach(function(l) {
            pw += l.peso_tot || 0;
          });
          var gk = g.k || {};
          var vol = gk.largo && gk.ancho && gk.alto ? gk.largo * gk.ancho * gk.alto : 0;
          var yy = tk.y + 15;
          txt('Estimated Order Weight', 311, yy, 10.3, 1, OLIVE);
          txt('Estimated Order Volume', 462, yy, 10.3, 1, OLIVE);
          txt(qty(gk.peso || pw) + 'kg', 311, yy + 12, 8.9, 0);
          txt(qty(Math.round(vol * 1000) / 1000) + 'm³', 462, yy + 12, 8.9, 0);
          rect(0, yy + 45, 612, 0.7, [
            170,
            170,
            170
          ]);
          txt('WEIGHT AND DIMENSIONS', 306, yy + 66, 7.6, 1, INK, 'center');
          rect(0, yy + 95, 612, 0.7, [
            170,
            170,
            170
          ]);
          if (gk.peso || gk.largo) txt((gk.peso ? qty(gk.peso) + ' kg' : '') + (gk.largo ? '   ' + qty(gk.largo) + ' × ' + qty(gk.ancho) + ' × ' + qty(gk.alto) + ' m' : ''), 306, yy + 120, 8.9, 0, INK, 'center');
          rect(0, yy + 155, 612, 0.7, [
            170,
            170,
            170
          ]);
        } else {
          letterhead(kind === 'boxlabel' ? 'Box label' : 'Box content list', [
            [
              'Order number',
              d.num
            ],
            [
              'Fecha',
              fmtD(d.fecha)
            ],
            [
              'Cliente',
              d.cliente
            ],
            [
              'RUC',
              d.ruc
            ]
          ], sub);
          var y5 = grid([
            0,
            153,
            306,
            459
          ], [
            [
              [
                'Dirección de envío',
                dir
              ],
              [
                'Contacto',
                d.contacto
              ],
              [
                'Teléfono',
                d.telefono
              ],
              [
                'Email',
                d.email
              ]
            ],
            [
              [
                'FACTURA',
                d.factura
              ]
            ]
          ], 116.4);
          if (kind === 'boxcontent') {
            var tb = table([
              {
                type: 'num',
                x: 6
              },
              {
                type: 'prod',
                key: 'p',
                head: 'Product',
                x: 17.1,
                w: 430,
                img: 38
              },
              {
                type: 'qty',
                key: 'cantidad',
                head: 'Cantidad',
                x: 453.6,
                pad: 2
              },
              {
                type: 'barcode',
                key: 'barcode',
                head: 'Barcode',
                x: 503,
                w: 106
              }
            ], g.ls, y5 + 5);
            totalQty(tb.y, tb.total);
          }
        }
      });
    } else if (kind === 'labels') {
      /* Etiquetas de despacho DYMO 19×51 mm: una por bolsa (una por línea; cantidad en la etiqueta) */ var first = true;
      prodRows.forEach(function(l) {
        if (!first) doc.addPage([
          51,
          19
        ], 'landscape');
        first = false;
        font(1);
        doc.setFontSize(6.4);
        doc.setTextColor(0, 0, 0);
        var nm = doc.splitTextToSize(String(l.nombre || ''), 49);
        doc.text(nm.slice(0, 2), 1, 3.2);
        font(0);
        doc.setFontSize(5.6);
        doc.text(String(l.sku || '') + '   ×' + qty(l.cantidad), 1, 9);
        doc.text(String(d.num || ''), 50, 9, {
          align: 'right'
        });
        var codes = mcCode128(l.sku || ''), mods = 0, i, k, p;
        for(i = 0; i < codes.length; i++){
          p = MC_C128[codes[i]] || '';
          for(k = 0; k < p.length; k++)mods += parseInt(p.charAt(k), 10) || 0;
        }
        var mw = 47 / Math.max(mods, 1), cx = 2;
        doc.setFillColor(0, 0, 0);
        for(i = 0; i < codes.length; i++){
          p = MC_C128[codes[i]] || '';
          var bl = true;
          for(k = 0; k < p.length; k++){
            var w = (parseInt(p.charAt(k), 10) || 0) * mw;
            if (bl && w > 0) doc.rect(cx, 10.5, w + 0.02, 7, 'F');
            cx += w;
            bl = !bl;
          }
        }
      });
    }
    /* b355 EFCH t627/t635: «Recibido por» sobre el MISMO PDF de la OV, abajo de la pág. 1 (si cabe). Solo lo que existe: sin foto no hay casilla de foto; sin firma no hay casilla de firma. */ if (opt.recibido && kind === 'so') {
      var R = opt.recibido, np = doc.getNumberOfPages(), yy = opt.__endY != null ? opt.__endY : 9999, BH = 170;
      var FT = (R.fotos || []).filter(function(f) {
        return f && f.im;
      }), f0 = FT[0] || null, fi = R.firma && R.firma.im ? R.firma : null;
      /* r489 EFCH t1061 REGLA: el «Recibido por» va INMEDIATAMENTE después de las marcas (Christensen/Hydracore/Fordia), en la MISMA página donde terminó la OV (no solo la pág. 1). Página nueva solo si de verdad no cabe el alto del bloque. */ var endP = opt.__endP || np, PH0 = doc.internal.pageSize.getHeight ? doc.internal.pageSize.getHeight() : 842;
      /* r489b EFCH: separación de ~30 pt entre la fila de marcas (termina ≈ __endY-7) y el bloque */ if (opt.__endY != null) yy += 24;
      if (yy + BH > PH0 - 12) {
        doc.setPage(np);
        doc.addPage();
        yy = 40;
      } else doc.setPage(endP);
      doc.setFillColor(255, 255, 255);
      doc.rect(28.5, yy, 539, BH, 'F');
      var fit = function(im, w, h) {
        var dd = typeof __DIMS !== 'undefined' && __DIMS.get(im) || [
          im && (im.naturalWidth || im.width) || 4,
          im && (im.naturalHeight || im.height) || 3
        ], k = Math.min(w / dd[0], h / dd[1]);
        return [
          dd[0] * k,
          dd[1] * k
        ];
      };
      doc.setDrawColor(68, 72, 36);
      doc.setLineWidth(1);
      doc.rect(28.5, yy, 539, BH);
      rect(28.5, yy, 539, 20, OLIVE);
      txt('RECIBIDO POR', 36, yy + 5, 10.3, 1, WHITE);
      txt(R.num || d.num || '', 560, yy + 5, 10.3, 1, WHITE, 'right');
      var fx = fi ? 36 : 170, cx = f0 ? 431 : 297.5;
      var PH = fi || !R.receptor ? 112 : 96;
      if (f0) {
        var s1 = fit(f0.im, 255, PH);
        image(f0.im, fx + (255 - s1[0]) / 2, yy + 26 + (PH - s1[1]) / 2, s1[0], s1[1]);
        txt(f0.tipo + ' · ' + f0.ts, fx + 127.5, yy + 29 + PH, 7.8, 0, INK, 'center');
      }
      if (fi) {
        var s2 = fit(fi.im, 250, 68);
        image(fi.im, cx - 125 + (250 - s2[0]) / 2, yy + 26 + (68 - s2[1]) / 2, s2[0], s2[1]);
        doc.setDrawColor(120, 120, 120);
        doc.setLineWidth(.6);
        doc.line(cx - 125, yy + 97, cx + 125, yy + 97);
        txt(R.receptor || '', cx, yy + 100, 10.3, 1, INK, 'center');
        if (R.cedula) txt('C.I. ' + R.cedula, cx, yy + 114, 8.9, 0, INK, 'center');
        txt('Firmado: ' + fi.ts, cx, yy + 127, 7.8, 0, INK, 'center');
      } else if (R.receptor && !f0) {
        txt(R.receptor, cx, yy + 60, 10.3, 1, INK, 'center');
        if (R.cedula) txt('C.I. ' + R.cedula, cx, yy + 74, 8.9, 0, INK, 'center');
      } else if (R.receptor) {
        txt('Recibe: ' + R.receptor + (R.cedula ? ' · C.I. ' + R.cedula : ''), fx + 127.5, yy + 42 + PH, 8.9, 1, INK, 'center');
      }
      txt('Entregado por ' + (R.por || '') + ' · ' + (R.ts || '') + (R.gps ? ' · GPS ' + R.gps : ''), 297.5, yy + 156, 7.8, 0, INK, 'center');
      var ex = FT.slice(1), AR = R.archivos || [], pg = function() {
        doc.addPage();
        rect(28.5, 30, 539, 22, OLIVE);
        txt('RECIBIDO · EVIDENCIAS DE ENTREGA', 36, 36, 10.3, 1, WHITE);
        txt(R.num || d.num || '', 560, 36, 10.3, 1, WHITE, 'right');
      };
      for(var pi = 0; pi < ex.length; pi += 6){
        pg();
        ex.slice(pi, pi + 6).forEach(function(f, j) {
          var x0 = 28.5 + j % 2 * 274.5, y0 = 64 + Math.floor(j / 2) * 248;
          var s3 = fit(f.im, 262, 214);
          image(f.im, x0 + (264.5 - s3[0]) / 2, y0 + (214 - s3[1]) / 2, s3[0], s3[1]);
          txt(f.tipo + ' · ' + f.ts, x0 + 132, y0 + 220, 7.8, 0, INK, 'center');
        });
      }
      if (AR.length) {
        if (!ex.length || ex.length % 6 > 4 || ex.length % 6 === 0) {
          pg();
          var ay = 64;
        } else {
          var ay = 64 + Math.ceil(ex.length % 6 / 2) * 248;
        }
        txt('Archivos de la entrega (incluidos al final de este PDF):' /* b438 */ , 36, ay, 9.6, 1, INK);
        AR.forEach(function(a, k) {
          txt('• ' + a.nombre + ' · ' + a.ts, 44, ay + 16 + k * 14, 8.9, 0, INK);
        });
      }
    }
    try {
      doc.setProperties({
        title: (TITLES[kind] || 'Labels') + ' - ' + (d.num || ''),
        author: 'Minecore',
        creator: 'Minecore'
      });
    } catch (e) {}
    return doc.output('arraybuffer');
  });
}
export async function pdfRecibido(d, R) {
  const ab = await MCInflowDoc("so", d, {
    recibido: R
  });
  return __b64(new Uint8Array(ab));
}
// firma-api: PDF de la orden de venta (mismo generador que el Recibido, sin cuadro «Recibido por»)
export async function pdfOV(d) {
  const ab = await MCInflowDoc("so", d, {});
  return new Uint8Array(ab);
}
/* MD-20 t2119u: reutiliza el generador de acta de transferencia (kind=acta). MD-19 puede restylar el membrete; esta función no lo toca. */ export async function pdfActa(d) {
  const F = d && d.firmas || [];
  for (const f of F){
    if (!f || f.im) continue;
    const raw = f.b64 || f[3];
    if (!raw) continue;
    const bytes = raw instanceof Uint8Array ? raw : Uint8Array.from(atob(String(raw).replace(/^data:[^,]*,/, "").replace(/\s/g, "")), (c)=>c.charCodeAt(0));
    f.im = await cargarImg(null, 400, bytes);
  }
  const ab = await MCInflowDoc("acta", d);
  return new Uint8Array(ab);
}
