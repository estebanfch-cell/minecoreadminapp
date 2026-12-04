#!/bin/bash
# Actualiza el puente Minecore en la iMac de bodega al Twin Turbo (DYMO Connect).
# Doble clic en ESA iMac (ubicación «iMac de Mac»), no en el Mini de oficina ni en otra Mac.
# No imprime ninguna etiqueta de prueba. No pide un código nuevo si ya hay puente.
# Guarda el puente CUPS anterior en ~/.minecore-dymo/rollback-FECHA/ para poder volver.
set -eu
say() { printf '%s\n' "$1"; }
die() { say "No se instaló: $1"; exit 1; }

HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HERE/bridge.py" ] || die "falta bridge.py junto a este instalador."
[ -f "$HERE/pick-python.sh" ] || die "falta pick-python.sh junto a este instalador."
# shellcheck disable=SC1091
. "$HERE/pick-python.sh"

if [ -x "${MINECORE_USR_PYTHON3:-/usr/bin/python3}" ]; then
  say "No ejecuto /usr/bin/python3. En Catalina ese comando abre el cuadro de herramientas de Apple. Cancelar está bien."
fi

PY="$(minecore_pick_python)"
[ -n "$PY" ] || die "no hay un Python usable. Catalina ya trae /usr/bin/python2.7. No instalo Homebrew, Python ni las herramientas de Apple."
VER="$("$PY" -c 'import sys; sys.stdout.write("%d.%d.%d" % sys.version_info[:3])')"
say "Python: $PY ($VER). No instalo otro."

DEST="$HOME/.minecore-dymo"
if [ ! -f "$DEST/bridge.conf" ]; then
  die "no hay $DEST/bridge.conf. Este instalador actualiza el puente ya vinculado. Si es la primera vez, usa antes instalar-bodega.command (código del portal) y luego este."
fi

# No listar ni mostrar el token.
STAMP="$(date +%Y%m%d-%H%M%S)"
RB="$DEST/rollback-$STAMP"
umask 077
mkdir -p "$RB"
chmod 700 "$DEST" "$RB"
if [ -f "$DEST/bridge.py" ]; then
  cp "$DEST/bridge.py" "$RB/bridge.py"
fi
if [ -f "$DEST/bridge.conf" ]; then
  # Copia de la conf para rollback, sin imprimirla.
  cp "$DEST/bridge.conf" "$RB/bridge.conf"
  chmod 600 "$RB/bridge.conf"
fi
PLIST="$HOME/Library/LaunchAgents/com.minecore.dymo-clientes.plist"
if [ -f "$PLIST" ]; then
  cp "$PLIST" "$RB/com.minecore.dymo-clientes.plist"
fi
printf '%s\n' "$STAMP" > "$DEST/rollback-latest.txt"
say "Respaldo del puente anterior: $RB"

cp "$HERE/bridge.py" "$DEST/bridge.py"
for L in "$HERE/logo-login.png" "$HERE/../logo-login.png"; do
  if [ -f "$L" ]; then
    cp "$L" "$DEST/logo-login.png"
    break
  fi
done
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
raw = upsert(raw, "PRINT_VIA", "dymo_connect")
raw = upsert(raw, "DYMO_PRINTER", "DYMO BODEGA Twin Turbo")
raw = upsert(raw, "DYMO_CONNECT", "https://127.0.0.1:41951")
raw = upsert(raw, "DRY_RUN", "0")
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
say "Puente Twin Turbo cargado (DYMO Connect, sin trabajo de prueba)."
say "Deja DYMO Connect abierto. Rollo IZQUIERDO = Bodega / hoja 57×102. Rollo DERECHO = Clientes 19×51."
say "La primera prueba física la hace EFCH desde el portal: una etiqueta de cada lado."
say "Para volver al puente CUPS anterior: doble clic en revertir-twinturbo.command"
