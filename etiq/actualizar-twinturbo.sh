#!/bin/bash
# Actualiza el puente Minecore al Twin Turbo (CUPS, sin DYMO Connect) en la iMac de bodega.
# Pensado para: curl -fsSL https://portal.minecore.ec/etiq/actualizar-twinturbo.sh | /bin/bash
# Bash 3.2 / Catalina. Reutiliza ~/.minecore-dymo/bridge.conf (el token no se descarga ni se imprime).
# Guarda el puente anterior en ~/.minecore-dymo/rollback-FECHA/. No imprime etiquetas de prueba.
set -e
say() { printf '%s\n' "$1"; }
die() { say "No se instaló: $1"; exit 1; }

# Evitar /usr/bin/curl corto si hay el de sistema
CURL="/usr/bin/curl"
[ -x "$CURL" ] || CURL="curl"

BASE="https://portal.minecore.ec/etiq"
DEST="$HOME/.minecore-dymo"
[ -f "$DEST/bridge.conf" ] || die "no hay $DEST/bridge.conf. Este comando actualiza el puente ya vinculado. No se pidió un código nuevo."

mode=$(/bin/ls -l "$DEST/bridge.conf" 2>/dev/null | /usr/bin/awk '{print $1}')
# chmod 600 check like the .command (world/group must not be readable)
python_chmod_ok=0

HERE="$(/usr/bin/mktemp -d /tmp/mc-twinturbo.XXXXXX)"
cleanup() { rm -rf "$HERE"; }
trap cleanup EXIT

fetch() {
  name="$1"
  url="$2"
  "$CURL" -fsSL --max-time 60 -o "$HERE/$name" "$url" || die "no se pudo descargar $url"
  [ -s "$HERE/$name" ] || die "el archivo $name llegó vacío ($url)"
}

say "Descargando el puente Twin Turbo desde el portal (sin secretos)..."
fetch "bridge.py" "$BASE/bridge.py"
fetch "pick-python.sh" "$BASE/pick-python.sh"
fetch "logo-login.png" "https://portal.minecore.ec/logo-login.png"

# shellcheck disable=SC1090
. "$HERE/pick-python.sh"

if [ -x "${MINECORE_USR_PYTHON3:-/usr/bin/python3}" ]; then
  say "No ejecuto /usr/bin/python3. En Catalina ese comando abre el cuadro de herramientas de Apple. Cancelar está bien."
fi

PY="$(minecore_pick_python)"
[ -n "$PY" ] || die "no hay un Python usable. Catalina ya trae /usr/bin/python2.7. No instalo Homebrew, Python ni las herramientas de Apple."
VER="$("$PY" -c 'import sys; sys.stdout.write("%d.%d.%d" % sys.version_info[:3])')"
say "Python: $PY ($VER). No instalo otro."

STAMP="$(date +%Y%m%d-%H%M%S)"
RB="$DEST/rollback-$STAMP"
umask 077
mkdir -p "$RB"
chmod 700 "$DEST" "$RB"
[ -f "$DEST/bridge.py" ] && cp "$DEST/bridge.py" "$RB/bridge.py"
cp "$DEST/bridge.conf" "$RB/bridge.conf"
chmod 600 "$RB/bridge.conf"
PLIST="$HOME/Library/LaunchAgents/com.minecore.dymo-clientes.plist"
[ -f "$PLIST" ] && cp "$PLIST" "$RB/com.minecore.dymo-clientes.plist"
printf '%s\n' "$STAMP" > "$DEST/rollback-latest.txt"
say "Respaldo del puente anterior: $RB"

cp "$HERE/bridge.py" "$DEST/bridge.py"
cp "$HERE/logo-login.png" "$DEST/logo-login.png"
chmod 700 "$DEST/bridge.py"

# Añade claves Twin Turbo a la conf existente, sin tocar el token.
"$PY" - "$DEST/bridge.conf" <<'PY'
import io, os, sys
path = sys.argv[1]
mode = os.stat(path).st_mode & 0o777
if mode & 0o077:
    raise SystemExit("bridge.conf debe ser chmod 600")
raw = io.open(path, "r", encoding="utf-8").read()
def upsert(text, key, value):
    lines = text.splitlines()
    out, found = [], False
    for line in lines:
        if line.strip().startswith(key + "=") or line.strip().startswith("# " + key + "="):
            if not found:
                out.append("%s=%s" % (key, value))
                found = True
            continue
        out.append(line)
    if not found:
        out.append("%s=%s" % (key, value))
    return "\n".join(out) + "\n"
raw = upsert(raw, "PRINT_VIA", "cups")
raw = upsert(raw, "CUPS_QUEUE", "DYMO_BODEGA_Twin_Turbo")
raw = upsert(raw, "DRY_RUN", "0")
# b762: giro de la hoja de destino dentro de la pagina del PPD. HOJA_ROT=ccw|cw (por defecto ccw).
# Si no se pasa el parametro y ya hay un valor valido, se conserva.
rot = (os.environ.get("HOJA_ROT") or "").strip().lower()
if rot not in ("ccw", "cw"):
    if rot:
        raise SystemExit("HOJA_ROT debe ser ccw o cw")
    actual = ""
    for line in raw.splitlines():
        if line.strip().startswith("HOJA_ROT="):
            actual = line.strip().split("=", 1)[1].strip().lower()
    rot = actual if actual in ("ccw", "cw") else "ccw"
raw = upsert(raw, "HOJA_ROT", rot)
# b767: giro de Clientes 0/90/180/270. Si no se pasa y ya hay un valor valido, se conserva.
crot = (os.environ.get("CLIENTES_ROT") or "").strip()
valid = ("0", "90", "180", "270")
if crot not in valid:
    if crot:
        raise SystemExit("CLIENTES_ROT debe ser 0, 90, 180 o 270")
    actual = ""
    for line in raw.splitlines():
        if line.strip().startswith("CLIENTES_ROT="):
            actual = line.strip().split("=", 1)[1].strip()
    crot = actual if actual in valid else "180"
raw = upsert(raw, "CLIENTES_ROT", crot)
io.open(path, "w", encoding="utf-8").write(raw)
os.chmod(path, 0o600)
PY

xml_escape() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }
PY_XML="$(xml_escape "$PY")"
BR_XML="$(xml_escape "$DEST/bridge.py")"
LOG_XML="$(xml_escape "$DEST/puente.log")"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.minecore.dymo-clientes</string>
<key>ProgramArguments</key>
<array><string>${PY_XML}</string><string>${BR_XML}</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${LOG_XML}</string>
<key>StandardErrorPath</key><string>${LOG_XML}</string>
</dict></plist>
PL
launchctl unload "$PLIST" >/dev/null 2>&1 || true
launchctl load "$PLIST"
say "Puente Twin Turbo cargado (CUPS, sin DYMO Connect, sin trabajo de prueba)."
say "Cola: DYMO_BODEGA_Twin_Turbo. Rollo IZQUIERDO = Bodega / hoja 57x102 (InputSlot=Left, 30256). Rollo DERECHO = Clientes 19x51 (InputSlot=Right, 30330)."
say "No hace falta abrir DYMO Connect."
ROT_NOW="$(/usr/bin/awk -F= '/^HOJA_ROT=/{print $2}' "$DEST/bridge.conf" | /usr/bin/tail -n 1 | tr -d ' \r')"
[ -n "$ROT_NOW" ] || ROT_NOW="ccw"
say "Hoja de destino (rollo izquierdo): horizontal 102x57, giro HOJA_ROT=$ROT_NOW."
if [ "$ROT_NOW" = "cw" ]; then
  say "Si la hoja sale de cabeza, vuelve a correr: curl -fsSL https://portal.minecore.ec/etiq/actualizar-twinturbo.sh | HOJA_ROT=ccw /bin/bash"
else
  say "Si la hoja sale de cabeza, vuelve a correr: curl -fsSL https://portal.minecore.ec/etiq/actualizar-twinturbo.sh | HOJA_ROT=cw /bin/bash"
fi
CROT_NOW="$(/usr/bin/awk -F= '/^CLIENTES_ROT=/{print $2}' "$DEST/bridge.conf" | /usr/bin/tail -n 1 | tr -d ' \r')"
[ -n "$CROT_NOW" ] || CROT_NOW="180"
say "Clientes (rollo derecho): CLIENTES_ROT=$CROT_NOW (0/90/180/270). v4 por defecto 180: código en la franja angosta, texto en la ancha."
say "Si hay que girar el código de barras: curl -fsSL https://portal.minecore.ec/etiq/actualizar-twinturbo.sh | CLIENTES_ROT=180 /bin/bash"
say "Para volver atras:"
say "curl -fsSL https://portal.minecore.ec/etiq/revertir-twinturbo.sh | /bin/bash"
