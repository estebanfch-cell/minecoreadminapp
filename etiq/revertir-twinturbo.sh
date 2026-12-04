#!/bin/bash
# Restaura el puente CUPS anterior (solo Clientes) desde el último rollback.
# curl -fsSL https://portal.minecore.ec/etiq/revertir-twinturbo.sh | /bin/bash
# No imprime. No descarga el token. Bash 3.2 / Catalina.
set -e
say() { printf '%s\n' "$1"; }
die() { say "No se revirtió: $1"; exit 1; }

DEST="$HOME/.minecore-dymo"
[ -d "$DEST" ] || die "no hay $DEST"
STAMP=""
if [ -f "$DEST/rollback-latest.txt" ]; then
  STAMP="$(tr -d '[:space:]' < "$DEST/rollback-latest.txt")"
fi
[ -n "$STAMP" ] || die "no hay rollback-latest.txt. Revisa ~/.minecore-dymo/rollback-* "
RB="$DEST/rollback-$STAMP"
[ -f "$RB/bridge.py" ] || die "no está $RB/bridge.py"
[ -f "$RB/bridge.conf" ] || die "no está $RB/bridge.conf"

PLIST="$HOME/Library/LaunchAgents/com.minecore.dymo-clientes.plist"
launchctl unload "$PLIST" >/dev/null 2>&1 || true
cp "$RB/bridge.py" "$DEST/bridge.py"
cp "$RB/bridge.conf" "$DEST/bridge.conf"
chmod 600 "$DEST/bridge.conf"
if [ -f "$RB/com.minecore.dymo-clientes.plist" ]; then
  cp "$RB/com.minecore.dymo-clientes.plist" "$PLIST"
fi
if [ -f "$PLIST" ]; then
  launchctl load "$PLIST"
fi
say "Restaurado el puente anterior desde $RB. No se imprimió nada."
