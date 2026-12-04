# -*- coding: utf-8 -*-
"""Puente saliente a ventas-api y a la DYMO LabelWriter 450 Twin Turbo.
CUPS solamente (sin DYMO Connect). InputSlot Left = Bodega/hoja 57x102 (30256),
InputSlot Right = Clientes 19x51 (30330). PPD lw450tt.ppd.

Corre en Python 2.7.16 (el de Catalina) o en un Python 3 real.
No abre puertos, no imprime el token y no habla con portal-api.
"""


from __future__ import print_function
BRIDGE_VERSION = "cups-tt-769"

import io
import json
import os
import re
import ssl
import struct
import zlib
import subprocess
import sys
import tempfile
import threading
import time

try:
    from urllib.request import Request, urlopen
    from urllib.parse import urlsplit
except ImportError:
    from urllib2 import Request, urlopen
    from urlparse import urlsplit

COMPAT = {
    "declared": "Python 2.7 o 3, biblioteca estándar, CUPS lp/lpstat, HTTPS saliente a ventas-api",
    "os_target": "macOS 10.15 Catalina",
    "validated_on_target": False,
    "validated_on": "Linux CPython 2.7.18 y 3.12, CUPS simulado. No corrido en el iMac.",
    "api": "https://bklbvwpkrdaojbezljsd.supabase.co/functions/v1/ventas-api",
    "notes": "No usa /usr/bin/python3 de Catalina: ese archivo abre el cuadro de Command Line Tools. No instala Homebrew ni esas herramientas. TLS se verifica; no se apaga. Pantalla bloqueada no detiene un LaunchAgent de la sesión. Reposo del sistema, apagado o cerrar sesión sí lo detienen.",
}
CA_FILES = (
    "/etc/ssl/cert.pem",
    "/private/etc/ssl/cert.pem",
    "/etc/ssl/certs/ca-certificates.crt",
)

PROFILE = "clientes"
WIDTH_MM = 51.0
HEIGHT_MM = 19.0
PAPER = "30330"
FIELDS = ("nombre", "sku", "qty", "ov")
ALLOWED_HOSTS = ("bklbvwpkrdaojbezljsd.supabase.co",)
FORBIDDEN = ("url", "cmd", "shell", "cups_queue", "lp", "argv", "printer", "destination")
class BridgeTimeout(Exception):
    pass


QUEUE_RX = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
CUPS_ID_RX = re.compile(r"request id is\s+([A-Za-z0-9_-]+)", re.I)


def resolve_base(url):
    parts = urlsplit(url or "")
    host = parts.hostname or ""
    if parts.scheme != "https" or host not in ALLOWED_HOSTS:
        raise ValueError("host no permitido")
    if parts.username or parts.password:
        raise ValueError("credencial en la URL")
    path = parts.path or "/functions/v1/ventas-api"
    if path.rstrip("/") != "/functions/v1/ventas-api":
        raise ValueError("solo ventas-api")
    return "https://" + host + path


def load_config(path):
    mode = os.stat(path).st_mode & 0o777
    if mode & 0o077:
        raise ValueError("el archivo de configuración debe ser chmod 600")
    data = {}
    with io.open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            data[key.strip()] = value.strip()
    token = data.get("BRIDGE_TOKEN", "")
    queue = data.get("CUPS_QUEUE", "")
    if len(token) < 16:
        raise ValueError("falta BRIDGE_TOKEN")
    # b762: solo CUPS. Si el conf no trae la línea CUPS_QUEUE, usamos la Twin Turbo USB;
    # si la trae vacía o con un nombre inválido, se rechaza (no se cambia de cola en silencio).
    via = "cups"
    if "CUPS_QUEUE" not in data:
        queue = "DYMO_BODEGA_Twin_Turbo"
    if not QUEUE_RX.match(queue or ""):
        raise ValueError("CUPS_QUEUE vacío o inválido")
    base = resolve_base(data.get("API_BASE") or ("https://%s/functions/v1/ventas-api" % ALLOWED_HOSTS[0]))
    printer = data.get("DYMO_PRINTER") or "DYMO BODEGA Twin Turbo"
    connect = (data.get("DYMO_CONNECT") or "https://127.0.0.1:41951").rstrip("/")
    dry = (data.get("DRY_RUN") or "0").strip() in ("1", "true", "True", "yes")
    hoja_rot = (data.get("HOJA_ROT") or "ccw").strip().lower()
    if hoja_rot not in ("ccw", "cw"):
        hoja_rot = "ccw"
    # b767: giro de Clientes 0/90/180/270 (grados, sentido antihorario alrededor del centro).
    # Por defecto 0 = el PDF aprobado de la Wireless, hasta que EFCH fije la foto.
    try:
        clientes_rot = int((data.get("CLIENTES_ROT") or "180").strip())
    except (TypeError, ValueError):
        clientes_rot = 180
    if clientes_rot not in (0, 90, 180, 270):
        clientes_rot = 180
    # b768: calibracion de Clientes (mm / escala) sin redeploy. Defaults de v5
    # (inicio a 7.5 mm, sin encoger al ImageableArea del 30330).
    def _fnum(key, default):
        try:
            return float((data.get(key) or "").strip() or default)
        except (TypeError, ValueError):
            return default
    clientes_dx = _fnum("CLIENTES_DX_MM", 0.0)
    clientes_dy = _fnum("CLIENTES_DY_MM", 0.0)
    clientes_escala = _fnum("CLIENTES_ESCALA", 1.0)
    if clientes_escala <= 0.05 or clientes_escala > 3.0:
        clientes_escala = 1.0
    if abs(clientes_dx) > 20:
        clientes_dx = 0.0
    if abs(clientes_dy) > 20:
        clientes_dy = 0.0
    return {
        "token": token,
        "queue": queue,
        "api_base": base,
        "print_via": via,
        "dymo_printer": printer,
        "dymo_connect": connect,
        "dry_run": dry,
        "hoja_rot": hoja_rot,
        "clientes_rot": clientes_rot,
        "clientes_dx": clientes_dx,
        "clientes_dy": clientes_dy,
        "clientes_escala": clientes_escala,
    }


def u_text(value):
    """Texto unicode en Python 2 y 3. No pasa por el encoding ascii del sistema."""
    if value is None:
        return u""
    if type(value) is type(u""):
        return value
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return u"%s" % value


def as_bytes(value):
    if isinstance(value, bytes) and type(value) is not type(u""):
        return value
    return u_text(value).encode("utf-8")


def pdf_escape(text):
    blob = u_text(text).encode("latin-1", "replace")
    return blob.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


# Helvetica-Bold, milésimas de em, caracteres 32..126. CapHeight 729.
# El signo × (U+00D7) mide 584.
_HB = (
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
    975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
    333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
    611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
)
_CAP = 0.729
_LEAD = 1.05
# El JSON del trabajo sigue en 51×19. El papel medido es 30 mm de ancho
# por 50 mm de avance, partido a lo largo en 20 mm y 10 mm.
PAGE_W_MM = 30.0
PAGE_H_MM = 51.0
LOGIC_W_MM = 51.0
LOGIC_H_MM = 30.0
SEAM_MM = 10.0
DRAW = "v5-dos-stickers"


def _mm(v):
    return float(v) / 25.4 * 72.0


def hb_units(ch):
    o = ord(ch)
    if o == 0xD7:
        return 584
    if 32 <= o <= 126:
        return _HB[o - 32]
    return 722


def hb_width(text, pt):
    total = 0
    for ch in u_text(text):
        total += hb_units(ch)
    return total * float(pt) / 1000.0


def wrap_words(text, size_pt, max_w_pt):
    """Parte por palabras. None si una palabra no cabe a este cuerpo."""
    words = u_text(text).split()
    if not words:
        return [u""]
    lines = []
    cur = u""
    for word in words:
        if hb_width(word, size_pt) > max_w_pt + 0.2:
            return None
        trial = word if not cur else cur + u" " + word
        if hb_width(trial, size_pt) <= max_w_pt + 0.2:
            cur = trial
        else:
            if cur:
                lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def _split_token(word, size_pt, max_w_pt):
    out = []
    cur = u""
    for ch in u_text(word):
        trial = cur + ch
        if cur and hb_width(trial, size_pt) > max_w_pt + 0.2:
            out.append(cur)
            cur = ch
        else:
            cur = trial
    if cur:
        out.append(cur)
    return out or [u""]


def fit_name(text, max_w, max_h):
    size = 8.6
    while size >= 2.8:
        lines = wrap_words(text, size, max_w)
        if lines is not None:
            block = (len(lines) - 1) * size * _LEAD + size * _CAP
            if block <= max_h + 0.15:
                return size, lines, block
        size = round(size - 0.1, 2)
    size = 2.8
    words = u_text(text).split() or [u""]
    lines = []
    cur = u""
    for word in words:
        parts = [word] if hb_width(word, size) <= max_w + 0.2 else _split_token(word, size, max_w)
        for part in parts:
            trial = part if not cur else cur + u" " + part
            if cur and hb_width(trial, size) > max_w + 0.2:
                lines.append(cur)
                cur = part
            else:
                cur = trial
    if cur:
        lines.append(cur)
    if not lines:
        lines = [u""]
    block = (len(lines) - 1) * size * _LEAD + size * _CAP
    return size, lines, block


_PAT = "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split()


def code128_codes(text):
    text = u_text(text).encode("ascii", "replace").decode("ascii")
    def digits_at(i):
        n = 0
        while i + n < len(text) and "0" <= text[i + n] <= "9":
            n += 1
        return n
    codes = []
    i = 0
    setb = "C" if digits_at(0) >= 4 else "B"
    codes.append(105 if setb == "C" else 104)
    while i < len(text):
        d = digits_at(i)
        if setb == "B" and d >= 4:
            if d % 2 == 1:
                codes.append(ord(text[i]) - 32)
                i += 1
            codes.append(99)
            setb = "C"
            continue
        if setb == "C" and d < 2:
            codes.append(100)
            setb = "B"
            continue
        if setb == "C":
            codes.append(int(text[i:i + 2]))
            i += 2
        else:
            c = ord(text[i])
            if c < 32 or c > 126:
                c = 32
            codes.append(c - 32)
            i += 1
    checksum = codes[0]
    for k in range(1, len(codes)):
        checksum += codes[k] * k
    codes.append(checksum % 103)
    codes.append(106)
    return codes


def code128_bars(sku, page_w, y_pt, bar_h):
    """Rectángulos PDF en puntos. Módulo >= 0.19 mm y zona quieta de 10 módulos."""
    codes = code128_codes(sku)
    pats = [_PAT[c] for c in codes]
    mods = 0
    for p in pats:
        for ch in p:
            mods += int(ch)
    quiet = 10
    max_w = page_w - 2 * (1.5 / 25.4 * 72.0)
    module = max_w / float(mods + quiet * 2)
    min_mod = 0.19 / 25.4 * 72.0
    if module < min_mod:
        module = min_mod
    total = (mods + quiet * 2) * module
    x = (page_w - total) / 2.0 + quiet * module
    y = y_pt
    rects = []
    for p in pats:
        black = True
        for ch in p:
            ww = int(ch) * module
            if black and ww > 0:
                rects.append((x, y, ww, bar_h))
            x += ww
            black = not black
    return rects


# v768 / Clientes v5: el contenido se dibuja en coordenadas de LECTURA
# (L = izquierda->derecha a lo largo de 51 mm, T = arriba->abajo a lo ancho de 30 mm)
# y se coloca en la pagina 30x51 con CLIENTES_ROT=180 (el codigo queda en el pedazo
# angosto, abajo). Ya no se encoge al ImageableArea del PPD 30330 (escala 0.83).
# El inicio a 7.5 mm a la izquierda evita el corte del «MC» que midio EFCH.
# CLIENTES_DX_MM / CLIENTES_DY_MM / CLIENTES_ESCALA calibran un milimetro
# (via one-liner, como HOJA_ROT/CLIENTES_ROT) sin redeploy.
CLIENTES_PRINT_L0_MM = 7.5
CLIENTES_PRINT_L1_MM = 49.0
CLIENTES_SAFE_MM = 1.5
CLIENTES_CUT_T_MM = 20.0
CLIENTES_WIDE_T0_MM = 1.5
CLIENTES_WIDE_T1_MM = 19.0
CLIENTES_NARROW_T0_MM = 21.0
CLIENTES_NARROW_T1_MM = 29.0
CLIENTES_BAR_H_MM = 7.0
CLIENTES_BAR_LEN_TARGET_MM = 45.0
CLIENTES_QUIET_MODULES = 10
# Alias conservados por tests antiguos (area del PPD 30330). Ya no se usan para encajar.
CLIENTES_MARGINS_PT = (4.08, 4.32, 2.88, 16.32)
CLIENTES_SAFE_PAD_PT = 2.0


def clientes_text_max_w_pt():
    """Ancho maximo del texto (eje 51 mm) en el area imprimible de v5."""
    pad = CLIENTES_SAFE_MM * 0.5
    return _mm((CLIENTES_PRINT_L1_MM - pad) - (CLIENTES_PRINT_L0_MM + pad))


def place_ids(sku, qty, ov, maxw=None):
    """Una fila centrada. SKU, cantidad y OV al mismo tamaño, achicados juntos."""
    gap = _mm(1.15)
    sep = _mm(2.4) if ov else 0.0
    if maxw is None:
        maxw = clientes_text_max_w_pt()
    sz = 14.0
    while sz >= 4.0:
        sw, qw = hb_width(sku, sz), hb_width(qty, sz)
        ow = hb_width(ov, sz) if ov else 0.0
        if sw + gap + qw + sep + ow <= maxw + 0.3:
            return 1, sz, sw, qw, ow
        sz = round(sz - 0.1, 2)
    sz = 4.0
    ow = hb_width(ov, sz) if ov else 0.0
    return 1, sz, hb_width(sku, sz), hb_width(qty, sz), ow


def fit_name_v5(text, max_w, max_h, max_pt=26.0, min_pt=4.0, max_lines=3):
    """Elige el cuerpo mas grande que quepa, con penalizacion suave por linea extra."""
    best = None
    size = max_pt
    while size >= min_pt:
        lines = wrap_words(text, size, max_w)
        if lines is not None and len(lines) <= max_lines:
            block = (len(lines) - 1) * size * _LEAD + size * _CAP
            if block <= max_h + 0.15:
                score = size * _CAP - _mm(0.35) * (len(lines) - 1)
                if best is None or score > best[0]:
                    best = (score, size, lines, block)
        size = round(size - 0.1, 2)
    if best:
        return best[1], best[2], best[3]
    size = min_pt
    lines = wrap_words(text, size, max_w)
    if lines is None:
        words = u_text(text).split() or [u""]
        lines = []
        cur = u""
        for word in words:
            parts = [word] if hb_width(word, size) <= max_w + 0.2 else _split_token(word, size, max_w)
            for part in parts:
                trial = part if not cur else cur + u" " + part
                if cur and hb_width(trial, size) > max_w + 0.2:
                    lines.append(cur)
                    cur = part
                else:
                    cur = trial
        if cur:
            lines.append(cur)
        if not lines:
            lines = [u""]
    block = (len(lines) - 1) * size * _LEAD + size * _CAP
    return size, lines, block


def layout_label(fields, page_w=None, page_h=None):
    """v5 en mm de lectura: texto centrado en el pedazo ancho (~49x20),
    codigo centrado en el angosto. page_w/page_h se ignoran."""
    nombre = u_text(fields.get("nombre", ""))
    sku = u_text(fields.get("sku", ""))
    qty = u"\u00d7" + u_text(fields.get("qty", ""))
    ov = u_text(fields.get("ov", ""))
    pad = CLIENTES_SAFE_MM * 0.5
    text_l0 = _mm(CLIENTES_PRINT_L0_MM + pad)
    text_l1 = _mm(CLIENTES_PRINT_L1_MM - pad)
    max_w = text_l1 - text_l0
    mid_l = (text_l0 + text_l1) / 2.0
    rows, pt, sw, qw, ow = place_ids(sku, qty, ov, maxw=max_w)
    gap = _mm(1.15)
    sep = _mm(2.4) if ov else 0.0
    row = sw + gap + qw + (sep + ow if ov else 0.0)
    x0 = mid_l - row / 2.0
    ids_cap = pt * _CAP
    gap_nt = _mm(1.2)
    wide_t0, wide_t1 = _mm(CLIENTES_WIDE_T0_MM), _mm(CLIENTES_WIDE_T1_MM)
    name_h = (wide_t1 - wide_t0) - ids_cap - gap_nt
    if name_h < _mm(2.0):
        name_h = _mm(2.0)
    size, lines, block = fit_name_v5(nombre, max_w, name_h)
    total_h = block + gap_nt + ids_cap
    top = wide_t0 + ((wide_t1 - wide_t0) - total_h) / 2.0
    names = []
    y = top
    lead = size * _LEAD
    cap = size * _CAP
    for line in lines:
        w = hb_width(line, size)
        names.append(((mid_l - w / 2.0), y, w, cap, line))
        y += lead
    ids_top = top + block + gap_nt
    # barcode
    codes = code128_codes(sku)
    mods = 0
    for c in codes:
        for ch in _PAT[c]:
            mods += int(ch)
    quiet = CLIENTES_QUIET_MODULES
    avail = _mm(CLIENTES_PRINT_L1_MM - CLIENTES_PRINT_L0_MM)
    module = _mm(CLIENTES_BAR_LEN_TARGET_MM) / float(mods + quiet * 2)
    if module * (mods + quiet * 2) > avail:
        module = avail / float(mods + quiet * 2)
    total = (mods + quiet * 2) * module
    print_l0 = _mm(CLIENTES_PRINT_L0_MM)
    print_l1 = _mm(CLIENTES_PRINT_L1_MM)
    mid_print = (print_l0 + print_l1) / 2.0
    sym_start = mid_print - total / 2.0 + quiet * module
    bars = []
    x = sym_start
    for c in codes:
        black = True
        for ch in _PAT[c]:
            ww = int(ch) * module
            if black and ww > 0:
                bars.append((x, ww))
            x += ww
            black = not black
    bar_h = _mm(CLIENTES_BAR_H_MM)
    narrow_c = _mm((CLIENTES_NARROW_T0_MM + CLIENTES_NARROW_T1_MM) / 2.0)
    bar_top = narrow_c - bar_h / 2.0
    return {
        "sku": sku, "qty": qty, "ov": ov, "pt": pt, "size": size, "lines": lines,
        "names": names, "x0": x0, "sw": sw, "qw": qw, "ow": ow, "gap": gap, "sep": sep,
        "ids_top": ids_top, "ids_cap": ids_cap,
        "bars": bars, "bar_top": bar_top, "bar_h": bar_h, "module": module,
        "bars_L0": sym_start, "bars_L1": x,
    }


def clientes_rot_cm(rot, page_w, page_h):
    """Matriz PDF que gira el diseño 0/90/180/270° antihorario alrededor del centro de la página."""
    rot = int(rot or 0)
    if rot not in (0, 90, 180, 270):
        rot = 0
    cx, cy = page_w / 2.0, page_h / 2.0
    if rot == 90:
        return 0.0, 1.0, -1.0, 0.0, cx + cy, cy - cx
    if rot == 180:
        return -1.0, 0.0, 0.0, -1.0, page_w, page_h
    if rot == 270:
        return 0.0, -1.0, 1.0, 0.0, cx - cy, cx + cy
    return 1.0, 0.0, 0.0, 1.0, 0.0, 0.0


def clientes_calib_cm(page_w, page_h, dx_mm=0.0, dy_mm=0.0, escala=1.0):
    """Escala alrededor del centro de la pagina y desplaza.
    dx_mm: + a la derecha de lectura (hacia +L = -y_pdf tras el giro 180).
    dy_mm: + hacia abajo de lectura (hacia +T = -x_pdf tras el giro 180).
    Se aplica ANTES del giro 180, en el espacio de lectura."""
    try:
        sc = float(escala)
    except (TypeError, ValueError):
        sc = 1.0
    if sc <= 0.05 or sc > 3.0:
        sc = 1.0
    try:
        dx = float(dx_mm or 0.0)
        dy = float(dy_mm or 0.0)
    except (TypeError, ValueError):
        dx, dy = 0.0, 0.0
    # En lectura: L' = sc*(L - Lmid) + Lmid + dx ; T' = sc*(T - Tmid) + Tmid + dy
    # Con L = y_pdf, T = x_pdf (antes del giro 180 que invierte ambos ejes):
    # x' = sc*x + (1-sc)*Tmid - dy_pt
    # y' = sc*y + (1-sc)*Lmid + dx_pt   wait: L' = sc*(y-Lmid)+Lmid+dx => y' = sc*y + (1-sc)*Lmid + dx
    tmid = page_w / 2.0
    lmid = page_h / 2.0
    # calib se aplica ANTES del giro 180, que invierte x e y. Para que +dx
    # quede a la derecha de lectura (y +dy hacia abajo) tras el giro, aqui
    # se restan ambos.
    e = (1.0 - sc) * tmid + _mm(dy)
    f = (1.0 - sc) * lmid - _mm(dx)
    return sc, 0.0, 0.0, sc, e, f


def clientes_wrap_cm(rot, page_w, page_h, dx_mm=0.0, dy_mm=0.0, escala=1.0):
    """rot ∘ calib. En PDF se escribe rot y luego calib (la mas cercana al contenido se aplica primero).
    El default v5 es rot=180, escala=1, dx=dy=0 (sin encoger)."""
    rot = int(rot or 0)
    if rot not in (0, 90, 180, 270):
        rot = 0
    ca, cb, cc, cd, ce, cf = clientes_calib_cm(page_w, page_h, dx_mm, dy_mm, escala)
    ra, rb, rc, rd, re, rf = clientes_rot_cm(rot, page_w, page_h)
    # compose rot * calib: x' = rot(calib(x))
    a = ra * ca + rc * cb
    b = rb * ca + rd * cb
    c = ra * cc + rc * cd
    d = rb * cc + rd * cd
    e = ra * ce + rc * cf + re
    f = rb * ce + rd * cf + rf
    return a, b, c, d, e, f


def _emit_read_text(parts, text, size, L_pt, baseline_T_pt, page_w, page_h):
    """Texto de lectura: avanza hacia +L, con la parte superior hacia -T.
    Tras el giro 180 del wrap, L queda a lo largo y T de arriba hacia abajo."""
    # En el espacio pre-giro (L=y, T=x): Tm 0 -1 1 0  e=page_w-T  f=page_h-L
    e = page_w - baseline_T_pt
    f = page_h - L_pt
    parts.append(b"/F2 %.2f Tf" % size)
    parts.append(b"0 -1 1 0 %.3f %.3f Tm (" % (e, f) + pdf_escape(text) + b") Tj")


def render_pdf(labels, rot=180, dx_mm=0.0, dy_mm=0.0, escala=1.0):
    """Página 30×51 mm. v5: giro 180° + texto grande en la franja ancha y código
    en la angosta, sin encoger al ImageableArea. Inicio a 7.5 mm a la izquierda.
    rot=0/90/180/270 (CLIENTES_ROT); el diseño aprobado usa 180.
    dx_mm/dy_mm/escala: CLIENTES_DX_MM, CLIENTES_DY_MM, CLIENTES_ESCALA."""
    width = round(_mm(PAGE_W_MM), 2)
    height = round(_mm(PAGE_H_MM), 2)
    contents = []
    for lab in labels:
        lay = layout_label(lab["fields"])
        parts = [b"q", b"BT"]
        for x_name, y_top, w_name, h_name, line in lay["names"]:
            _emit_read_text(parts, line, lay["size"], x_name, y_top + h_name, width, height)
        x_qty = lay["x0"] + lay["sw"] + lay["gap"]
        x_ov = x_qty + lay["qw"] + lay["sep"]
        base_t = lay["ids_top"] + lay["ids_cap"]
        _emit_read_text(parts, lay["sku"], lay["pt"], lay["x0"], base_t, width, height)
        _emit_read_text(parts, lay["qty"], lay["pt"], x_qty, base_t, width, height)
        if lay["ov"]:
            _emit_read_text(parts, lay["ov"], lay["pt"], x_ov, base_t, width, height)
        parts.append(b"ET")
        for L, w in lay["bars"]:
            x = width - (lay["bar_top"] + lay["bar_h"])
            y = height - (L + w)
            parts.append(("%.3f %.3f %.3f %.3f re f" % (x, y, lay["bar_h"], w)).encode("ascii"))
        parts.append(b"Q")
        blob = b"\n".join(parts)
        a, b, c, d, e, f = clientes_wrap_cm(rot, width, height, dx_mm, dy_mm, escala)
        blob = (b"q %.5f %.5f %.5f %.5f %.5f %.5f cm\n" % (a, b, c, d, e, f)) + blob + b"\nQ"
        contents.append(blob)

    objects = []

    def add(blob):
        objects.append(blob)
        return len(objects)

    font_id = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    bold_id = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    page_ids = []
    content_ids = []
    for blob in contents:
        content_ids.append(add(b"<< /Length %d >>\nstream\n" % len(blob) + blob + b"\nendstream"))
    for cid in content_ids:
        page = (
            "<< /Type /Page /Parent 0 0 R /MediaBox [0 0 %.2f %.2f] "
            "/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> /Contents %d 0 R >>"
            % (width, height, font_id, bold_id, cid)
        ).encode("ascii")
        page_ids.append(add(page))
    kids = " ".join("%d 0 R" % i for i in page_ids)
    pages_id = add(("<< /Type /Pages /Count %d /Kids [%s] >>" % (len(page_ids), kids)).encode("ascii"))
    fixed = []
    for obj in objects:
        if obj.startswith(b"<< /Type /Page "):
            obj = obj.replace(b"/Parent 0 0 R", ("/Parent %d 0 R" % pages_id).encode("ascii"), 1)
        fixed.append(obj)
    objects = fixed
    catalog_id = add(("<< /Type /Catalog /Pages %d 0 R >>" % pages_id).encode("ascii"))

    out = [b"%PDF-1.4\n"]
    offsets = [0]
    for i, obj in enumerate(objects, start=1):
        offsets.append(sum(len(x) for x in out))
        out.append(("%d 0 obj\n" % i).encode("ascii"))
        out.append(obj)
        out.append(b"\nendobj\n")
    xref_at = sum(len(x) for x in out)
    xref = ["xref\n0 %d\n" % (len(objects) + 1), "0000000000 65535 f \n"]
    for off in offsets[1:]:
        xref.append("%010d 00000 n \n" % off)
    out.append("".join(xref).encode("ascii"))
    out.append(
        ("trailer << /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, catalog_id, xref_at)).encode("ascii")
    )
    return b"".join(out)



def job_ok(job):
    if not isinstance(job, dict):
        return False
    for key in FORBIDDEN:
        if key in job:
            return False
    labels = job.get("labels") or []
    if not labels:
        return False
    for lab in labels:
        if not isinstance(lab, dict):
            return False
        profile = str(lab.get("profile") or "").lower()
        try:
            width = float(lab.get("width_mm"))
            height = float(lab.get("height_mm"))
        except (TypeError, ValueError):
            return False
        fields = lab.get("fields") or {}
        if not isinstance(fields, dict):
            return False
        if profile == "clientes":
            if abs(width - 51.0) > 0.2 or abs(height - 19.0) > 0.2:
                return False
            for name in FIELDS:
                if name not in fields:
                    return False
        elif profile == "hoja_destino":
            if abs(width - 102.0) > 0.2 or abs(height - 57.0) > 0.2:
                return False
            if not u_text(fields.get("nombre")):
                return False
        elif profile == "ticket_bodega":
            if abs(width - 102.0) > 0.2 or abs(height - 57.0) > 0.2:
                return False
            if not u_text(fields.get("sku")):
                return False
        else:
            return False
        for key in FORBIDDEN:
            if key in lab or key in fields:
                return False
    return True


def cups_online(queue, run):
    """La cola existe y no está parada ni sin enlace. No certifica papel ni el aparato."""
    code, out, err = run(["lpstat", "-p", "-l", queue], 15)
    text = ((out or "") + "\n" + (err or "")).lower()
    if code != 0:
        return False
    for word in (
        "disabled", "offline", "not available", "paused",
        "unable to connect", "cannot connect", "connecting-to-device",
        "offline-report", "unreachable",
    ):
        if word in text:
            return False
    return ("idle" in text) or ("printing" in text) or ("enabled" in text)


def parse_cups_id(text):
    match = CUPS_ID_RX.search(text or "")
    return match.group(1) if match else ""


def _run_ro(run, argv, timeout=15):
    """Ejecuta un comando de la lista fija de solo lectura. Devuelve (code, texto)."""
    try:
        code, out, err = run(argv, timeout)
    except Exception as exc:
        return None, "error: " + exc.__class__.__name__
    text = ((out or "") + "\n" + (err or "")).strip()
    return code, text


def _clip(text, n):
    text = text or ""
    if len(text) > n:
        return text[:n] + "\n[...]"
    return text


def _resumir_lpstat_t(text, queue):
    """lpstat -t: deja programador, destino por defecto, estado de colas y trabajos pendientes."""
    keep = []
    for line in (text or "").splitlines():
        low = line.lower()
        if (low.startswith("scheduler") or low.startswith("system default")
                or queue.lower() in low):
            keep.append(line.rstrip())
    return "\n".join(keep[:40])


def macos_version():
    try:
        import platform
        v = platform.mac_ver()[0]
        return v or platform.platform()
    except Exception:
        return "?"


def cups_diag(queue, run):
    """b764: diagnóstico remoto SOLO LECTURA para el iMac de bodega (Catalina, Python 2.7).
    Comandos fijos (lpoptions/lpstat); el servidor nunca manda comandos. No imprime nada."""
    if not QUEUE_RX.match(queue or ""):
        return ""
    parts = []
    parts.append("[puente] " + BRIDGE_VERSION + " | [macos] " + macos_version() + " | [python] " + sys.version.split()[0])
    code, text = _run_ro(run, ["lpstat", "-p", "-d", "-o"])
    parts.append("[lpstat -p -d -o] exit " + str(code) + "\n" + _clip(text, 1200))
    code, text = _run_ro(run, ["lpstat", "-t"])
    parts.append("[lpstat -t resumido] exit " + str(code) + "\n" + _clip(_resumir_lpstat_t(text, queue), 1500))
    code, text = _run_ro(run, ["lpstat", "-p", queue, "-l"])
    qlines = [ln.rstrip() for ln in (text or "").splitlines() if ln.strip()]
    parts.append("[cola " + queue + "] exit " + str(code) + "\n" + _clip("\n".join(qlines[:12]), 1200))
    code, text = _run_ro(run, ["lpstat", "-W", "completed", "-o", queue])
    done = [ln.rstrip() for ln in (text or "").splitlines() if ln.strip()]
    parts.append("[completados " + queue + "] exit " + str(code) + "\n" + _clip("\n".join(done[-10:]), 1200))
    code, text = _run_ro(run, ["lpoptions", "-p", queue, "-l"])
    parts.append("[lpoptions -l]\n" + _clip(text, 2500))
    out = "\n".join(parts)
    return out[:9000]


# b762: en la iMac (b761, 12:21) lp no acepto "-o media=Custom.30x51mm" en la cola Twin Turbo.
# El PPD lw450tt declara *CustomPageSize True con *ParamCustomPageSize en PUNTOS
# (Width 10-161.28 pt, Height 10-7680 pt). 30x51 mm = 85.04x144.57 pt = MediaBox del PDF.
# Se pide en puntos con PageSize=; si lp devuelve error SIN id de trabajo (no encolo nada),
# se prueba la siguiente forma. Nunca se usa w54h144.1 (19 mm, recorta el nombre).
CLIENTES_SIZES = (
    "PageSize=Custom.85.04x144.57",
    "media=Custom.85.04x144.57",
    "media=Custom.85.04x144.57pt",
    "media=Custom.30x51mm",
)


def cups_pagesize_slot(labels):
    """Nombres del PPD oficial lw450tt.ppd: InputSlot Left/Right, PageSize 30330/30256."""
    labels = labels or []
    lab = labels[0] if labels else {}
    profile = ""
    width = height = 0.0
    roll = ""
    if isinstance(lab, dict):
        profile = str(lab.get("profile") or "").lower()
        roll = str(lab.get("twin_turbo_roll") or "")
        try:
            width = float(lab.get("width_mm"))
        except (TypeError, ValueError):
            width = 0.0
        try:
            height = float(lab.get("height_mm"))
        except (TypeError, ValueError):
            height = 0.0
    is_hoja = (
        profile in ("hoja_destino", "bodega")
        or (abs(width - 102.0) <= 0.5 and abs(height - 57.0) <= 0.5)
    )
    if is_hoja:
        slot = "Left"
        if roll in ("Left", "Right", "Auto"):
            slot = roll
        return "PageSize=w167h288", slot, "Minecore-hoja"
    # Clientes: exactamente lo que pedia el puente CUPS viejo de la Wireless
    # (-o media=Custom.30x51mm, PDF 30x51), mas el rollo derecho.
    slot = "Right"
    if roll in ("Left", "Right", "Auto"):
        slot = roll
    return CLIENTES_SIZES[0], slot, "Minecore-clientes"


def es_hoja(labels):
    page, _slot, _title = cups_pagesize_slot(labels or [])
    return page == "PageSize=w167h288"


def render_job_pdf(labels, hoja_rot="ccw", clientes_rot=180, clientes_dx=0.0, clientes_dy=0.0, clientes_escala=1.0):
    labs = labels or []
    if es_ticket_bodega(labs):
        # b769: ticket de bodega por el rollo izquierdo, misma pagina y giro que la hoja.
        slot = "Left"
        lab0 = labs[0] if isinstance(labs[0], dict) else {}
        roll = str(lab0.get("twin_turbo_roll") or "")
        if roll in ("Left", "Right", "Auto"):
            slot = roll
        return render_ticket_bodega_cups(labs, rot=hoja_rot), "PageSize=w167h288", slot, "Minecore-ticket-bodega"
    page, slot, title = cups_pagesize_slot(labs)
    if page == "PageSize=w167h288":
        return render_hoja_cups(labs, rot=hoja_rot), page, slot, title
    return render_pdf(labs, rot=clientes_rot, dx_mm=clientes_dx, dy_mm=clientes_dy, escala=clientes_escala), page, slot, title


# --- b761: hoja de destino = diseno apaisado 102x57 del portal (hoja-destino.js), girado
# dentro de la pagina vertical w167h288 del PPD (rollo izquierdo). HOJA_ROT=ccw|cw. ---
def rgb_solid_black(rgb):
    """El amarillo del logo Minecore no marca en térmico. Todo el color a negro sólido; se conserva el alfa."""
    return b"\x00" * len(rgb)


def png_rgba(data):
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos = 8; idat = b""; pal = None; trns = None
    while pos < len(data):
        ln = struct.unpack(">I", data[pos:pos+4])[0]; typ = data[pos+4:pos+8]; body = data[pos+8:pos+8+ln]
        if typ == b"IHDR":
            w, h, bd, ct, comp, filt, inter = struct.unpack(">IIBBBBB", body)
        elif typ == b"PLTE": pal = body
        elif typ == b"tRNS": trns = body
        elif typ == b"IDAT": idat += body
        elif typ == b"IEND": break
        pos += 12 + ln
    if bd != 8 or inter != 0: raise ValueError("png no soportado")
    ch = {0:1, 2:3, 3:1, 4:2, 6:4}[ct]
    raw = zlib.decompress(idat)
    stride = w * ch
    out = bytearray(); prev = bytearray(stride); p = 0
    for y in range(h):
        ft = raw[p]; p += 1
        line = bytearray(raw[p:p+stride]); p += stride
        for i in range(stride):
            a = line[i-ch] if i >= ch else 0
            b = prev[i]
            c = prev[i-ch] if i >= ch else 0
            if ft == 1: line[i] = (line[i] + a) & 255
            elif ft == 2: line[i] = (line[i] + b) & 255
            elif ft == 3: line[i] = (line[i] + ((a + b) >> 1)) & 255
            elif ft == 4:
                pp = a + b - c; pa = abs(pp-a); pb = abs(pp-b); pc = abs(pp-c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        out += line; prev = line
    rgb = bytearray(); alpha = bytearray()
    for i in range(w*h):
        px = out[i*ch:(i+1)*ch]
        if ct == 6: rgb += px[:3]; alpha.append(px[3])
        elif ct == 2: rgb += px; alpha.append(255)
        elif ct == 0: rgb += bytes([px[0]])*3; alpha.append(255)
        elif ct == 4: rgb += bytes([px[0]])*3; alpha.append(px[1])
        elif ct == 3:
            k = px[0]; rgb += pal[k*3:k*3+3]; alpha.append(trns[k] if trns and k < len(trns) else 255)
    return w, h, bytes(rgb), bytes(alpha)


HD_PT = 72.0 / 25.4
HD_W = 102.0
HD_H = 57.0
_HR = (278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
       556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
       1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
       667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
       333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
       556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584)
_EXTRA = {0xB7: 278, 0xD7: 584, 0x2014: 1000, 0x2013: 556, 0xC9: 667, 0xE9: 556}
# b762: letras con tilde/dieresis/virgulilla miden lo mismo que la letra base (como jsPDF).
# Antes caian en el ancho por defecto (722 negrita) y el nombre largo se partia distinto al portal.
_ACCENT_BASE = {}
for _bases, _chars in (
    ("a", u"\u00e1\u00e0\u00e4\u00e2\u00e3"), ("e", u"\u00e9\u00e8\u00eb\u00ea"),
    ("i", u"\u00ed\u00ec\u00ef\u00ee"), ("o", u"\u00f3\u00f2\u00f6\u00f4\u00f5"),
    ("u", u"\u00fa\u00f9\u00fc\u00fb"), ("n", u"\u00f1"), ("c", u"\u00e7"), ("y", u"\u00fd\u00ff"),
    ("A", u"\u00c1\u00c0\u00c4\u00c2\u00c3"), ("E", u"\u00c9\u00c8\u00cb\u00ca"),
    ("I", u"\u00cd\u00cc\u00cf\u00ce"), ("O", u"\u00d3\u00d2\u00d6\u00d4\u00d5"),
    ("U", u"\u00da\u00d9\u00dc\u00db"), ("N", u"\u00d1"), ("C", u"\u00c7"), ("Y", u"\u00dd"),
):
    for _c in _chars:
        _ACCENT_BASE[ord(_c)] = ord(_bases)
REMITENTE = u"Minecore S.A.S.  \u00b7  RUC 1793194965001  \u00b7  Tel. +593 99 726 3425"


def width_mm(text, size_pt, bold):
    tab = _HB if bold else _HR
    total = 0
    for ch in u_text(text):
        o = ord(ch)
        if 32 <= o <= 126:
            total += tab[o - 32]
        elif o in _EXTRA:
            total += _EXTRA[o]
        elif o in _ACCENT_BASE:
            total += tab[_ACCENT_BASE[o] - 32]
        else:
            total += 722 if bold else 556
    return total * float(size_pt) / 1000.0 / HD_PT


def split_text(text, size_pt, bold, max_w):
    """Como jsPDF splitTextToSize: respeta saltos de linea y parte por espacios."""
    out = []
    for para in u_text(text).replace(u"\r", u"").split(u"\n"):
        words = para.split(u" ")
        cur = None
        for w in words:
            trial = w if cur is None else cur + u" " + w
            if cur is None or width_mm(trial, size_pt, bold) <= max_w:
                cur = trial
            else:
                out.append(cur)
                cur = w
        out.append(cur if cur is not None else u"")
    return out


def fit_lines(text, bold, max_size, min_size, max_w, max_h):
    t = u_text(text)
    size = max_size
    while size >= min_size:
        lines = split_text(t, size, bold, max_w) if t else [u""]
        lh = size * 0.38
        if len(lines) * lh <= max_h + 0.05 and all(width_mm(l, size, bold) <= max_w + 0.05 for l in lines):
            return size, lines, lh
        size = round(size - 0.15, 2)
    size = min_size
    return size, (split_text(t, size, bold, max_w) if t else [u""]), size * 0.38


def clean(v):
    s = u_text(v).strip()
    if s in (u"?", u"-", u"\u2014", u"\u2013"):
        return u""
    return s


class Canvas(object):
    """Dibuja en mm desde arriba-izquierda, como jsPDF unit mm."""
    def __init__(self):
        self.ops = []

    def text(self, s, x_mm, y_mm, size_pt, bold, color, align=None):
        s = u_text(s)
        if not s:
            return
        w = width_mm(s, size_pt, bold)
        if align == "center":
            x_mm -= w / 2.0
        elif align == "right":
            x_mm -= w
        r, g, b = color
        self.ops.append(b"BT /%s %.2f Tf %.3f %.3f %.3f rg %.2f %.2f Td (" % (
            b"FB" if bold else b"FR", size_pt, r / 255.0, g / 255.0, b / 255.0,
            x_mm * HD_PT, (HD_H - y_mm) * HD_PT) + pdf_escape(s) + b") Tj ET")

    def line(self, x1, y1, x2, y2, color, lw_pt):
        r, g, b = color
        self.ops.append(b"%.3f %.3f %.3f RG %.2f w %.2f %.2f m %.2f %.2f l S" % (
            r / 255.0, g / 255.0, b / 255.0, lw_pt, x1 * HD_PT, (HD_H - y1) * HD_PT, x2 * HD_PT, (HD_H - y2) * HD_PT))

    def image(self, x, y, w, h):
        self.ops.append(b"q %.2f 0 0 %.2f %.2f %.2f cm /Im0 Do Q" % (w * HD_PT, h * HD_PT, x * HD_PT, (HD_H - y - h) * HD_PT))


def footer_columns(d):
    cols = [(u"OV", u_text(d.get("ov")) or u"\u2014")]
    po = clean(d.get("po"))
    if po:
        cols.append((u"OC del cliente", po))
    fac = clean(d.get("factura"))
    if fac:
        cols.append((u"Factura", fac))
    cols.append((u"CAJA", u"%s de %s" % (u_text(d.get("n") or d.get("caja_n") or "1"), u_text(d.get("m") or d.get("caja_m") or "1"))))
    return cols


JSPDF_LINE_FACTOR = 1.15  # jsPDF separa las lineas de un doc.text([...]) con 1.15 * tamano


def drawn_lh(size_pt):
    """Separacion real entre lineas dibujadas, igual a jsPDF (mm)."""
    return JSPDF_LINE_FACTOR * float(size_pt) / HD_PT


def draw_hoja(c, d, have_logo):
    """hoja-v2 (EFCH): logo horizontal centrado arriba, solo; remitente como 2a linea bajo el pie;
    «Cédula/RUC:» y «Tel.:»; bloques del destinatario repartidos en vertical."""
    m = 1.8
    # --- cabecera: logo centrado, solo ---
    logo_w = 30.0  # v3: EFCH pide el logo centrado y un poco mas grande
    logo_h = logo_w * (118.0 / 640.0)
    top_y = 1.4
    if have_logo:
        c.image((HD_W - logo_w) / 2.0, top_y, logo_w, logo_h)
    head_line = top_y + logo_h + 1.1
    c.line(m, head_line, HD_W - m, head_line, (180, 188, 196), 0.2 * HD_PT)
    # --- pie: linea, fila OV/OC/Factura/CAJA, remitente debajo ---
    fy = HD_H - 12.6
    rem_size = 6.2  # b767: un poco mas grande (el de 5 pt se leia chico)
    rem_base = HD_H - 1.75
    c.line(m, fy, HD_W - m, fy, (180, 188, 196), 0.2 * HD_PT)
    rs, rl, rlh = fit_lines(REMITENTE, False, rem_size, 4.0, HD_W - 2 * m, 3.6)
    c.text(rl[0] or REMITENTE, HD_W / 2.0, rem_base, rs, False, (50, 58, 68), "center")
    # --- bloques del destinatario ---
    blocks = []
    blocks.append({"kind": "label", "size": 6.5, "lines": [u"DESTINATARIO"], "asc": 2.4, "step": 0.0, "desc": 0.0})
    ns, nl, nlh = fit_lines(u_text(d.get("nombre")) or u"\u2014", True, 16, 7, HD_W - 2 * m, 16)
    blocks.append({"kind": "name", "size": ns, "lines": nl, "asc": nlh, "step": drawn_lh(ns), "desc": ns * 0.21 / HD_PT})
    meta = []
    if u_text(d.get("cedula")).strip():
        meta.append(u"C\u00e9dula/RUC: " + u_text(d.get("cedula")).strip())
    if u_text(d.get("telefono")).strip():
        meta.append(u"Tel.: " + u_text(d.get("telefono")).strip())
    if meta:
        ms, ml, mlh = fit_lines(u"   \u00b7   ".join(meta), False, 8, 5, HD_W - 2 * m, 6)
        blocks.append({"kind": "meta", "size": ms, "lines": ml, "asc": mlh, "step": drawn_lh(ms), "desc": ms * 0.21 / HD_PT})
    lug = u_text(d.get("lugar")).strip()
    if lug and lug not in (u"?", u"-", u"\u2014", u"\u2013"):
        ls, ll, llh = fit_lines(lug, False, 8.5, 5, HD_W - 2 * m, 11)
        blocks.append({"kind": "lugar", "size": ls, "lines": ll, "asc": llh, "step": drawn_lh(ls), "desc": ls * 0.21 / HD_PT})
    for blk in blocks:
        blk["h"] = blk["asc"] + (len(blk["lines"]) - 1) * blk["step"] + blk["desc"]
    area_top = head_line
    area_bot = fy
    total_h = sum(blk["h"] for blk in blocks)
    n_gaps = len(blocks) + 1
    gap = (area_bot - area_top - total_h) / float(n_gaps)
    if gap < 0.8:
        gap = 0.8
    used = total_h + gap * n_gaps
    y = area_top + (area_bot - area_top - used) / 2.0 + gap
    for blk in blocks:
        base = y + blk["asc"]
        for i, ln in enumerate(blk["lines"]):
            yy = base + i * blk["step"]
            if blk["kind"] == "label":
                c.text(ln, m, yy, blk["size"], True, (90, 98, 108))
            elif blk["kind"] == "name":
                c.text(ln, m, yy, blk["size"], True, (16, 24, 36))
            else:
                c.text(ln, m, yy, blk["size"], False, (30, 38, 48))
        y += blk["h"] + gap
    cols = footer_columns(d)
    k = len(cols)
    # candidato b765-hoja: columnas proporcionales al contenido, con separacion minima de 3 mm entre valores
    GAP = 3.0
    avail = HD_W - 2 * m
    nat = []
    for title, value in cols:
        wt = width_mm(title, False, 5)
        wv = width_mm(value, True, 8.5)
        nat.append(max(wt, wv))
    libre = avail - GAP * (k - 1)
    tot = sum(nat) or 1.0
    widths = [max(6.0, libre * w / tot) for w in nat]
    sc = libre / sum(widths)
    widths = [w * sc for w in widths]
    xs = []
    acc = m
    for i, w in enumerate(widths):
        xs.append(acc)
        acc += w + GAP
    for i, (title, value) in enumerate(cols):
        x = xs[i]
        col_w = widths[i]
        if i == 0:
            align, tx = None, x
        elif i == k - 1:
            align, tx = "right", x + col_w
        else:
            align, tx = "center", x + col_w / 2.0
        t1 = fit_lines(title, False, 5, 3.5, col_w - 0.6, 3.5)
        c.text(t1[1][0] or title, tx, fy + 2.8, t1[0], False, (90, 98, 108), align)
        t2 = fit_lines(value, True, 8.5, 5, col_w - 0.6, 5.2)
        c.text(t2[1][0] or value, tx, fy + 7.2, t2[0], True, (16, 24, 36), align)


def build_pdf(contents, page_w_pt, page_h_pt, logo, rotate_cm=None):
    objects = []
    def add(blob):
        objects.append(blob)
        return len(objects)
    fr = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    fb = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    img_id = smask_id = None
    if logo:
        w, h, rgb, alpha = png_rgba(logo)
        rgb = rgb_solid_black(rgb)
        zr = zlib.compress(rgb, 9)
        za = zlib.compress(alpha, 9)
        smask_id = add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length %d >>\nstream\n" % (w, h, len(za)) + za + b"\nendstream")
        img_id = add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask %d 0 R /Length %d >>\nstream\n" % (w, h, smask_id, len(zr)) + zr + b"\nendstream")
    xobj = b" /XObject << /Im0 %d 0 R >>" % img_id if img_id else b""
    page_ids = []
    for blob in contents:
        if rotate_cm:
            blob = rotate_cm + b"\n" + blob
        cid = add(b"<< /Length %d >>\nstream\n" % len(blob) + blob + b"\nendstream")
        page = (b"<< /Type /Page /Parent 0 0 R /MediaBox [0 0 %.2f %.2f] /Resources << /Font << /FR %d 0 R /FB %d 0 R >>%s >> /Contents %d 0 R >>"
                % (page_w_pt, page_h_pt, fr, fb, xobj, cid))
        page_ids.append(add(page))
    pages_id = add(b"<< /Type /Pages /Count %d /Kids [%s] >>" % (len(page_ids), b" ".join(b"%d 0 R" % i for i in page_ids)))
    objects = [o.replace(b"/Parent 0 0 R", b"/Parent %d 0 R" % pages_id, 1) if o.startswith(b"<< /Type /Page ") else o for o in objects]
    cat = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages_id)
    out = [b"%PDF-1.4\n"]
    offsets = []
    pos = len(out[0])
    for i, o in enumerate(objects, start=1):
        rec = b"%d 0 obj\n" % i + o + b"\nendobj\n"
        offsets.append(pos)
        out.append(rec)
        pos += len(rec)
    xref = pos
    out.append(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1))
    for off in offsets:
        out.append(b"%010d 00000 n \n" % off)
    out.append(b"trailer << /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, cat, xref))
    return b"".join(out)


def logo_bytes():
    here = os.path.dirname(os.path.abspath(__file__))
    for path in (os.path.join(os.path.expanduser("~/.minecore-dymo"), "logo-login.png"),
                 os.path.join(here, "logo-login.png")):
        try:
            if os.path.isfile(path):
                data = open(path, "rb").read()
                if data:
                    return data
        except Exception:
            pass
    return None


def render_hoja_landscape(labels, logo=None):
    logo = logo if logo is not None else logo_bytes()
    contents = []
    for lab in labels or [{}]:
        c = Canvas()
        draw_hoja(c, (lab or {}).get("fields") or {}, bool(logo))
        contents.append(b"\n".join(c.ops))
    return build_pdf(contents, HD_W * HD_PT, HD_H * HD_PT, logo)


# v3: area imprimible del PPD lw450tt para w167h288 (30256): "4.08 4.32 163.68 271.20" (pt, origen abajo-izquierda).
# Margen grande (16.8 pt = 5.9 mm) en el borde SUPERIOR de la pagina; con HOJA_ROT=ccw ese borde queda a la
# IZQUIERDA de la hoja horizontal (coincide con la foto de EFCH: borde izquierdo cortado, sobra a la derecha).
HOJA_PAGE_PT = (167.0, 288.0)
HOJA_IMAGEABLE_PT = (4.08, 4.32, 163.68, 271.20)
SAFE_PAD_PT = 2.0  # ~0.7 mm extra de seguridad dentro del area imprimible


def cups_rotation_cm(rot):
    """Matriz que pone el diseno apaisado 102x57 (espacio PDF, y hacia arriba) dentro del AREA IMPRIMIBLE
    de la pagina del PPD w167h288 (57x102, vertical en el avance), centrado en esa area.
    ccw: al girar la etiqueta 90 grados en sentido antihorario se lee horizontal.
    cw:  al girarla 90 grados en sentido horario se lee horizontal (180 respecto a ccw)."""
    lw = HD_W * HD_PT
    lh = HD_H * HD_PT
    ix0, iy0, ix1, iy1 = HOJA_IMAGEABLE_PT
    ix0 += SAFE_PAD_PT
    iy0 += SAFE_PAD_PT
    ix1 -= SAFE_PAD_PT
    iy1 -= SAFE_PAD_PT
    # tras girar 90, el ancho de pagina (x) recibe los 57 mm del diseno y el alto (y) los 102 mm
    s = min((ix1 - ix0) / lh, (iy1 - iy0) / lw)
    cx = (ix0 + ix1) / 2.0
    cy = (iy0 + iy1) / 2.0
    if rot == "cw":
        # x_p = e - s*y_l ; y_p = f + s*x_l
        ex = cx + s * lh / 2.0
        ey = cy - s * lw / 2.0
        return b"q 0 %.5f %.5f 0 %.5f %.5f cm" % (s, -s, ex, ey)
    # ccw: x_p = e + s*y_l ; y_p = f - s*x_l
    ex = cx - s * lh / 2.0
    ey = cy + s * lw / 2.0
    return b"q 0 %.5f %.5f 0 %.5f %.5f cm" % (-s, s, ex, ey)


def render_hoja_cups(labels, logo=None, rot="ccw"):
    logo = logo if logo is not None else logo_bytes()
    contents = []
    for lab in labels or [{}]:
        c = Canvas()
        draw_hoja(c, (lab or {}).get("fields") or {}, bool(logo))
        contents.append(b"\n".join(c.ops) + b"\nQ")
    if rot not in ("ccw", "cw"):
        rot = "ccw"
    return build_pdf(contents, 167.0, 288.0, logo, rotate_cm=cups_rotation_cm(rot))



# --- b769: ticket de bodega 57x102 (horizontal 102x57), perfil "ticket_bodega".
# Misma pagina del PPD w167h288, mismo rollo izquierdo y mismo giro HOJA_ROT que la hoja de destino.
# Campos = los del generador «Etiqueta bodega» del portal (MCLbl.datos/bodega): nombre, foto, sku,
# barcode, linea, proveedor (nombre del proveedor), cod_prov (vendor_item_code), cat_contable. ---
import base64 as _b64

TICKET_LOGO_PNG = _b64.b64decode(
    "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"
)


def _tb_num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def es_ticket_bodega(labels):
    labs = labels or []
    if not labs:
        return False
    for lab in labs:
        if not isinstance(lab, dict) or str(lab.get("profile") or "").lower() != "ticket_bodega":
            return False
    return True


def _tb_wrap(text, size, bold, max_w, max_lines):
    t = u_text(text).strip()
    if not t:
        return []
    lines = split_text(t, size, bold, max_w)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
    return lines


def _tb_fit(text, bold, max_size, min_size, max_w, max_lines, one_line_first=False):
    """Si one_line_first: intenta primero una sola linea bajando el tamano hasta ~75 % del maximo."""
    if one_line_first:
        size = max_size
        floor = max(min_size, max_size * 0.75)
        while size >= floor:
            if width_mm(u_text(text).strip(), size, bold) <= max_w + 0.05:
                return size, [u_text(text).strip()]
            size = round(size - 0.25, 2)
    size = max_size
    while size > min_size:
        lines = _tb_wrap(text, size, bold, max_w, 99)
        if len(lines) <= max_lines and all(width_mm(l, size, bold) <= max_w + 0.05 for l in lines):
            return size, lines
        size = round(size - 0.25, 2)
    return min_size, _tb_wrap(text, min_size, bold, max_w, max_lines)


def _tb_text_box(c, text, x0, y0, x1, y1, bold, max_size, min_size, align="center", max_lines=1):
    """Texto centrado verticalmente dentro de la caja (mm desde arriba-izquierda)."""
    if not u_text(text).strip():
        return
    size, lines = _tb_fit(text, bold, max_size, min_size, x1 - x0, max_lines, one_line_first=(max_lines > 1 and align == "center"))
    lh = size * 1.15 / HD_PT
    total = len(lines) * lh
    top = y0 + ((y1 - y0) - total) / 2.0
    for i, l in enumerate(lines):
        base = top + i * lh + size * 0.80 / HD_PT
        if align == "center":
            c.text(l, (x0 + x1) / 2.0, base, size, bold, (0, 0, 0), "center")
        elif align == "right":
            c.text(l, x1, base, size, bold, (0, 0, 0), "right")
        else:
            c.text(l, x0, base, size, bold, (0, 0, 0))


def _tb_rect(c, x0, y0, x1, y1, lw_pt):
    c.line(x0, y0, x1, y0, (0, 0, 0), lw_pt)
    c.line(x1, y0, x1, y1, (0, 0, 0), lw_pt)
    c.line(x1, y1, x0, y1, (0, 0, 0), lw_pt)
    c.line(x0, y1, x0, y0, (0, 0, 0), lw_pt)


def _tb_fill(c, x, y, w, h):
    c.ops.append(b"0 0 0 rg %.3f %.3f %.3f %.3f re f" % (x * HD_PT, (HD_H - y - h) * HD_PT, w * HD_PT, h * HD_PT))


def _tb_code128(c, text, x0, y0, w, h):
    codes = code128_codes(text)
    pats = [_PAT[v] for v in codes]
    mods = 0
    for p in pats:
        for ch in p:
            mods += int(ch)
    quiet = 10
    module = w / float(mods + 2 * quiet)
    x = x0 + quiet * module
    for p in pats:
        black = True
        for ch in p:
            ww = int(ch) * module
            if black and ww > 0:
                _tb_fill(c, x, y0, ww + 0.005, h)
            x += ww
            black = not black
    return module


def _tb_qr(c, rows, x0, y0, size):
    rows = [u_text(r).strip() for r in (rows or []) if u_text(r).strip()]
    if not rows:
        return
    n = len(rows)
    quiet = 2
    m = size / float(n + 2 * quiet)
    for j, r in enumerate(rows):
        i = 0
        while i < len(r):
            if r[i] == "1":
                k = i
                while k < len(r) and r[k] == "1":
                    k += 1
                _tb_fill(c, x0 + (quiet + i) * m, y0 + (quiet + j) * m, (k - i) * m, m + 0.01)
                i = k
            else:
                i += 1


def _tb_png_ok(data):
    return bool(data) and data[:8] == b"\x89PNG\r\n\x1a\n"


def _tb_decode_b64(s):
    s = u_text(s).strip()
    if not s:
        return None
    if "," in s[:64] and s.startswith("data:"):
        s = s.split(",", 1)[1]
    try:
        data = _b64.b64decode(s)
    except Exception:
        return None
    return data if _tb_png_ok(data) else None


def draw_ticket_bodega(c, d, images):
    K = (0, 0, 0)
    _tb_text_box(c, d.get("nombre"), 2.0, 1.0, 100.0, 8.3, True, 17, 8, "center", 2)
    top, bot = 8.8, 50.2
    # foto a la izquierda, en recuadro
    fx0, fx1 = 2.0, 31.5
    _tb_rect(c, fx0, top, fx1, bot, 0.8)
    foto = images.get("foto")
    if foto:
        fw, fh = foto[0], foto[1]
        iw, ih = fx1 - fx0 - 2.0, bot - top - 2.0
        s = min(iw / float(fw), ih / float(fh))
        ww, hh = fw * s, fh * s
        cx, cy = (fx0 + fx1) / 2.0, (top + bot) / 2.0
        c.ops.append(b"q %.3f 0 0 %.3f %.3f %.3f cm /ImF Do Q" % (
            ww * HD_PT, hh * HD_PT, (cx - ww / 2.0) * HD_PT, (HD_H - cy - hh / 2.0) * HD_PT))
    # centro: logo hexagonal, CANTIDAD, recuadro, MCOR, barras, texto
    cx0, cx1 = 33.5, 69.0
    ccx = (cx0 + cx1) / 2.0
    logo = images.get("logo")
    if logo:
        lw, lh = logo[0], logo[1]
        lh_mm = 9.0
        lw_mm = lh_mm * lw / float(lh)
        c.ops.append(b"q %.3f 0 0 %.3f %.3f %.3f cm /ImL Do Q" % (
            lw_mm * HD_PT, lh_mm * HD_PT, (ccx - lw_mm / 2.0) * HD_PT, (HD_H - (top + 0.3) - lh_mm) * HD_PT))
    _tb_text_box(c, u"CANTIDAD", cx0, top + 9.6, cx1, top + 12.6, False, 8.5, 6)
    _tb_rect(c, cx0 + 1.5, top + 13.0, cx1 - 1.5, top + 23.5, 0.8)
    _tb_text_box(c, d.get("sku"), cx0, top + 24.0, cx1, top + 30.6, True, 17, 9)
    # Igual que el ticket de Clientes y la foto de EFCH: el código de barras y el texto debajo son el SKU (MCOR…), no el EAN.
    bc = u_text(d.get("sku")).strip()
    if bc:
        _tb_code128(c, bc, cx0, top + 31.0, cx1 - cx0, 6.8)
        _tb_text_box(c, bc, cx0, top + 38.0, cx1, bot, False, 7, 5)
    # derecha arriba: marca (nombre corto, p.ej. GLOINSER) y debajo el codigo del proveedor (p.ej. GG1279675). Nunca la razon social.
    rx0, rx1 = 71.0, 100.0
    y = top + 0.3
    _tb_text_box(c, d.get("marca"), rx0, y, rx1, y + 5.6, True, 12, 7, "center", 2)
    _tb_text_box(c, d.get("cod_prov"), rx0, y + 5.8, rx1, y + 10.6, False, 12, 7)
    qr_rows = d.get("qr")
    if isinstance(qr_rows, (list, tuple)) and qr_rows:
        qs = 22.0
        _tb_qr(c, qr_rows, (rx0 + rx1) / 2.0 - qs / 2.0, bot - qs - 0.3, qs)
    # abajo: como la foto de EFCH: categoria con prefijo a la izquierda, subcategoria (codigo contable) con prefijo a la derecha
    _tb_text_box(c, d.get("cat_contable"), 2.0, 51.0, 51.0, 56.2, False, 9.5, 6, "left")
    _tb_text_box(c, d.get("codigo_contable"), 51.0, 51.0, 100.0, 56.2, False, 9.5, 6, "right")


def _tb_image_obj(add, png, solid_black=False):
    w, h, rgb, alpha = png_rgba(png)
    if solid_black:
        rgb = rgb_solid_black(rgb)
    zr = zlib.compress(rgb, 9)
    za = zlib.compress(alpha, 9)
    sm = add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length %d >>\nstream\n" % (w, h, len(za)) + za + b"\nendstream")
    im = add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask %d 0 R /Length %d >>\nstream\n" % (w, h, sm, len(zr)) + zr + b"\nendstream")
    return im, (w, h)


def build_ticket_pdf(contents, images_png, rotate_cm):
    objects = []

    def add(blob):
        objects.append(blob)
        return len(objects)
    fr = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    fb = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    xo = []
    for name, png in images_png:
        if not png:
            continue
        try:
            oid, _dims = _tb_image_obj(add, png, solid_black=(name == "ImL"))
        except Exception:
            continue
        xo.append(b"/%s %d 0 R" % (name.encode("ascii"), oid))
    xobj = b" /XObject << " + b" ".join(xo) + b" >>" if xo else b""
    page_ids = []
    for blob in contents:
        if rotate_cm:
            blob = rotate_cm + b"\n" + blob
        cid = add(b"<< /Length %d >>\nstream\n" % len(blob) + blob + b"\nendstream")
        page = (b"<< /Type /Page /Parent 0 0 R /MediaBox [0 0 167.00 288.00] /Resources << /Font << /FR %d 0 R /FB %d 0 R >>%s >> /Contents %d 0 R >>"
                % (fr, fb, xobj, cid))
        page_ids.append(add(page))
    pages_id = add(b"<< /Type /Pages /Count %d /Kids [%s] >>" % (len(page_ids), b" ".join(b"%d 0 R" % i for i in page_ids)))
    objects = [o.replace(b"/Parent 0 0 R", b"/Parent %d 0 R" % pages_id, 1) if o.startswith(b"<< /Type /Page ") else o for o in objects]
    cat = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages_id)
    out = [b"%PDF-1.4\n"]
    pos = len(out[0])
    for i, o in enumerate(objects, start=1):
        rec = b"%d 0 obj\n" % i + o + b"\nendobj\n"
        offsets_placeholder = None
        out.append(rec)
    # xref
    offsets = []
    pos = len(out[0])
    for rec in out[1:]:
        offsets.append(pos)
        pos += len(rec)
    out.append(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1))
    for off in offsets:
        out.append(b"%010d 00000 n \n" % off)
    out.append(b"trailer << /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, cat, pos))
    return b"".join(out)


def render_ticket_bodega_cups(labels, rot="ccw"):
    logo = TICKET_LOGO_PNG
    contents = []
    foto = None
    for lab in labels or [{}]:
        fields = (lab or {}).get("fields") or {}
        if foto is None:
            foto = _tb_decode_b64(fields.get("foto_png"))
        images = {"logo": None, "foto": None}
        try:
            lw, lh = png_rgba(logo)[:2]
            images["logo"] = (lw, lh)
        except Exception:
            logo = None
        if foto:
            try:
                fw, fh = png_rgba(foto)[:2]
                images["foto"] = (fw, fh)
            except Exception:
                foto = None
        c = Canvas()
        draw_ticket_bodega(c, fields, images)
        contents.append(b"\n".join(c.ops) + b"\nQ")
    if rot not in ("ccw", "cw"):
        rot = "ccw"
    return build_ticket_pdf(contents, [("ImL", logo), ("ImF", foto)], cups_rotation_cm(rot))


LAST_LP = {"text": ""}


def _lp_argv(queue, title, size_opt, slot, path):
    """Clientes: mismo tamaño que la Wireless (Custom 30x51 mm = 85.04x144.57 pt)
    mas InputSlot=Right. El giro lo hace el PDF (CLIENTES_ROT), no opciones CUPS.
    No se usa w54h144.1 (30330, 19 mm): recorta el diseño de 30 mm."""
    if size_opt.startswith("media="):
        return ["lp", "-d", queue, "-t", title, "-o", size_opt, "-o", "InputSlot=" + slot, path]
    return ["lp", "-d", queue, "-t", title, "-o", "InputSlot=" + slot, "-o", size_opt, path]


def _note_lp(lines):
    text = "\n".join(lines).strip()
    if len(text) > 1500:
        text = text[-1500:]
    LAST_LP["text"] = text


def submit(queue, pdf_bytes, run, pagesize, slot, title):
    if not QUEUE_RX.match(queue or ""):
        return {"outcome": "send_error", "cups_job_id": None}
    if pagesize not in CLIENTES_SIZES and pagesize != "PageSize=w167h288":
        return {"outcome": "send_error", "cups_job_id": None}
    if slot not in ("Left", "Right", "Auto"):
        return {"outcome": "send_error", "cups_job_id": None}
    if pagesize in CLIENTES_SIZES:
        attempts = list(CLIENTES_SIZES)
    else:
        attempts = [pagesize]
    fd, path = tempfile.mkstemp(prefix="mc-etiq-", suffix=".pdf")
    notes = []
    try:
        os.write(fd, pdf_bytes)
        os.close(fd)
        fd = None
        for size_opt in attempts:
            argv = _lp_argv(queue, title, size_opt, slot, path)
            shown = " ".join(a for a in argv if a != path)
            try:
                code, out, err = run(argv, 30)
            except Exception as exc:
                if exc.__class__.__name__ not in ("TimeoutExpired", "BridgeTimeout", "TimeoutError"):
                    raise
                notes.append("%s -> timeout (%s)" % (shown, exc.__class__.__name__))
                _note_lp(notes)
                return {"outcome": "ambiguous", "cups_job_id": None}
            text = (out or "") + "\n" + (err or "")
            cups = parse_cups_id(text)
            notes.append("%s -> exit %s | %s" % (shown, code, " ".join(text.split())))
            if code == 0 and cups:
                _note_lp(notes)
                return {"outcome": "accepted", "cups_job_id": cups}
            if cups or code == 0:
                # Pudo encolarse: no se reintenta.
                _note_lp(notes)
                return {"outcome": "ambiguous", "cups_job_id": cups or None}
            # exit != 0 y sin id: lp no encolo nada; probar la siguiente forma.
        _note_lp(notes)
        return {"outcome": "send_error", "cups_job_id": None}
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.remove(path)
        except OSError:
            pass


def step(transport, queue, run, cfg=None):
    """Una vuelta CUPS. Un resultado ambiguo no dispara otro envío. dry_run no llama a lp."""
    cfg = cfg or {}
    if not queue:
        queue = "DYMO_BODEGA_Twin_Turbo"
    online = cups_online(queue, run)
    diag = cups_diag(queue, run)
    if LAST_LP["text"]:
        diag = (diag + "\n" if diag else "") + "[ultimo lp]\n" + LAST_LP["text"]
    beat = {
        "printer_online": bool(online),
        "cups_queue": queue,
        "bridge_version": BRIDGE_VERSION,
        "cups_diag": diag[:12000],
    }
    transport("heartbeat", beat)
    if not online:
        return {"did": "printer_offline", "submitted": False, "lp": 0}
    if cfg.get("dry_run"):
        return {"did": "dry_run", "submitted": False, "lp": 0}
    claimed = transport("claim", {}) or {}
    job = claimed.get("job")
    if not job:
        return {"did": claimed.get("held") or "idle", "submitted": False, "lp": 0}
    if not job_ok(job):
        transport("report", {
            "job_id": job.get("id"),
            "attempt_id": claimed.get("attempt_id"),
            "outcome": "send_error",
            "cups_job_id": "",
        })
        return {"did": "rejected", "submitted": False, "lp": 0}
    pdf, pagesize, slot, title = render_job_pdf(
        job.get("labels") or [],
        cfg.get("hoja_rot") or "ccw",
        cfg.get("clientes_rot") if cfg.get("clientes_rot") is not None else 180,
        cfg.get("clientes_dx") if cfg.get("clientes_dx") is not None else 0.0,
        cfg.get("clientes_dy") if cfg.get("clientes_dy") is not None else 0.0,
        cfg.get("clientes_escala") if cfg.get("clientes_escala") is not None else 1.0,
    )
    LAST_LP["text"] = ""
    result = submit(queue, pdf, run, pagesize, slot, title)
    lp_detail = ("job " + str(job.get("id") or "")[:8] + " | " + BRIDGE_VERSION + "\n" + (LAST_LP["text"] or "(lp no se ejecutó)"))[:1500]
    transport("report", {
        "job_id": job.get("id"),
        "attempt_id": claimed.get("attempt_id"),
        "outcome": result["outcome"],
        "cups_job_id": result.get("cups_job_id") or "",
        "lp_detail": lp_detail,
    })
    return {
        "did": result["outcome"],
        "submitted": result["outcome"] == "accepted",
        "cups_job_id": result.get("cups_job_id"),
        "lp": 1,
        "physically_printed": False,
    }


def _text(blob):
    if blob is None:
        return ""
    if isinstance(blob, bytes):
        return blob.decode("utf-8", "replace")
    return blob


def default_run(argv, timeout):
    if not isinstance(argv, list) or not argv:
        raise ValueError("argv")
    if argv[0] not in ("lp", "lpstat", "lpoptions"):
        raise ValueError("comando")
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    killed = {"v": False}

    def kill():
        killed["v"] = True
        try:
            proc.kill()
        except OSError:
            pass

    timer = threading.Timer(timeout, kill)
    timer.start()
    out, err = proc.communicate()
    timer.cancel()
    if killed["v"]:
        raise BridgeTimeout("lp")
    return proc.returncode, _text(out), _text(err)


def https_context():
    """Verifica el certificado. No baja verify_mode ni check_hostname."""
    ctx = ssl.create_default_context()
    for path in CA_FILES:
        if os.path.isfile(path):
            ctx.load_verify_locations(path)
            break
    if ctx.verify_mode != ssl.CERT_REQUIRED or not ctx.check_hostname:
        raise RuntimeError("tls")
    return ctx


def _open(req):
    return urlopen(req, timeout=25, context=https_context())


def post(cfg, op, body):
    payload = dict(body or {})
    payload["op"] = "etiq_" + op
    data = json.dumps(payload).encode("utf-8")
    req = Request(cfg["api_base"], data=data)
    req.add_header("Content-Type", "application/json")
    req.add_header("x-etiq-bridge", cfg["token"])
    res = _open(req)
    try:
        raw = _text(res.read())
    finally:
        res.close()
    parsed = json.loads(raw)
    if not isinstance(parsed, dict) or parsed.get("etiq") != 1 or parsed.get("physically_printed") is not False:
        raise RuntimeError("respuesta no reconocida")
    return parsed


def write_secret_file(path, text):
    blob = as_bytes(text)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    try:
        os.write(fd, blob)
    finally:
        os.close(fd)
    os.chmod(path, 0o600)
    if os.stat(path).st_mode & 0o077:
        raise RuntimeError("permisos")


def vincular(path, conf_path=None, opener=None):
    """Canjea el código de un solo uso. El token queda en bridge.conf y no se imprime."""
    if os.stat(path).st_mode & 0o077:
        raise ValueError("archivo del codigo")
    try:
        with io.open(path, "r", encoding="utf-8") as handle:
            spec = json.load(handle)
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    if not isinstance(spec, dict):
        raise ValueError("archivo del codigo")
    code = u_text(spec.get("code")).strip().upper()
    queue = u_text(spec.get("queue")).strip()
    if not code or not QUEUE_RX.match(queue) or "450" in queue:
        raise ValueError("codigo o cola")
    url = "https://%s/functions/v1/ventas-api" % ALLOWED_HOSTS[0]
    data = json.dumps({"op": "etiq_pair_finish", "code": code}).encode("utf-8")
    req = Request(url, data=data)
    req.add_header("Content-Type", "application/json")
    req.add_header("x-etiq-pair", "1")
    res = (opener or _open)(req)
    try:
        raw = _text(res.read())
    finally:
        closer = getattr(res, "close", None)
        if closer:
            closer()
    parsed = json.loads(raw)
    token = parsed.get("token") if isinstance(parsed, dict) else None
    token_s = u_text(token).strip()
    if (not isinstance(parsed, dict) or not parsed.get("ok") or not token_s
            or parsed.get("physically_printed") is not False or len(token_s) < 16):
        raise RuntimeError("codigo no sirvio")
    if u"\n" in token_s or u"\r" in token_s or u" " in token_s:
        raise RuntimeError("codigo no sirvio")
    dest = conf_path or os.path.expanduser("~/.minecore-dymo/bridge.conf")
    parent = os.path.dirname(dest)
    if parent and not os.path.isdir(parent):
        os.makedirs(parent)
    if parent:
        os.chmod(parent, 0o700)
    conf = u"BRIDGE_TOKEN=%s\nCUPS_QUEUE=%s\nAPI_BASE=%s\n" % (token_s, queue, url)
    write_secret_file(dest, conf)


def main(argv):
    if len(argv) == 3 and argv[1] == "--vincular":
        try:
            vincular(argv[2])
        except Exception as exc:
            sys.stdout.write("no-vinculado %s\n" % exc.__class__.__name__)
            return 2
        sys.stdout.write("vinculado\n")
        return 0
    if len(argv) > 1:
        raise SystemExit("sin argumentos: el token se lee del archivo, no de la linea de comandos")
    path = os.path.expanduser("~/.minecore-dymo/bridge.conf")
    cfg = load_config(path)

    def transport(op, body):
        return post(cfg, op, body)

    while True:
        try:
            step(transport, cfg.get("queue") or "", default_run, cfg)
        except Exception as exc:
            sys_msg = exc.__class__.__name__
            sys.stdout.write("puente: %s\n" % sys_msg)
            try:
                sys.stdout.flush()
            except Exception:
                pass
        time.sleep(3)


if __name__ == "__main__":
    sys.exit(main(sys.argv) or 0)
