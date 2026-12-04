#!/bin/bash
# Restaura el puente Twin Turbo a cups-tt-768 (el de b768 Clientes v5, antes de b769).
# curl -fsSL https://portal.minecore.ec/etiq/revertir-twinturbo.sh | /bin/bash
# Prefiere la copia publicada en el portal (bridge-cups-tt-768.py). Si no hay red,
# usa el último respaldo local. Restaura también conf y plist del último rollback.
# No imprime. No descarga el token. Bash 3.2 / Catalina.
set -e
say() { printf '%s\n' "$1"; }
die() { say "No se revirtió: $1"; exit 1; }

CURL="/usr/bin/curl"
[ -x "$CURL" ] || CURL="curl"
DEST="$HOME/.minecore-dymo"
[ -d "$DEST" ] || die "no hay $DEST"

STAMP=""
if [ -f "$DEST/rollback-latest.txt" ]; then
  STAMP="$(tr -d '[:space:]' < "$DEST/rollback-latest.txt")"
fi
RB=""
if [ -n "$STAMP" ] && [ -d "$DEST/rollback-$STAMP" ]; then
  RB="$DEST/rollback-$STAMP"
fi

HERE="$(/usr/bin/mktemp -d /tmp/mc-revert-tt.XXXXXX)"
cleanup() { rm -rf "$HERE"; }
trap cleanup EXIT

SRC=""
if "$CURL" -fsSL --max-time 60 -o "$HERE/bridge.py" "https://portal.minecore.ec/etiq/bridge-cups-tt-768.py" \
   && [ -s "$HERE/bridge.py" ] && grep -q 'BRIDGE_VERSION = "cups-tt-768"' "$HERE/bridge.py"; then
  SRC="$HERE/bridge.py"
  say "Puente cups-tt-768 descargado del portal."
elif [ -n "$RB" ] && [ -f "$RB/bridge.py" ]; then
  SRC="$RB/bridge.py"
  say "No se pudo descargar cups-tt-768 del portal. Uso el respaldo local $RB."
else
  die "no se obtuvo cups-tt-768 (ni del portal ni de un rollback local)."
fi

PLIST="$HOME/Library/LaunchAgents/com.minecore.dymo-clientes.plist"
launchctl unload "$PLIST" >/dev/null 2>&1 || true
cp "$SRC" "$DEST/bridge.py"
chmod 700 "$DEST/bridge.py"
if [ -n "$RB" ] && [ -f "$RB/bridge.conf" ]; then
  cp "$RB/bridge.conf" "$DEST/bridge.conf"
  chmod 600 "$DEST/bridge.conf"
fi
if [ -n "$RB" ] && [ -f "$RB/com.minecore.dymo-clientes.plist" ]; then
  cp "$RB/com.minecore.dymo-clientes.plist" "$PLIST"
fi
if [ -f "$PLIST" ]; then
  launchctl load "$PLIST"
fi
say "Restaurado el puente cups-tt-768. No se imprimió nada."
