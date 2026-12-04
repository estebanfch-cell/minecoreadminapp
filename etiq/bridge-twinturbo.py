#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Borrador MD-50: impresión Twin Turbo vía DYMO Connect (no CUPS).

Por defecto DRY_RUN=1: solo registra qué se habría enviado. No llama a
PrintLabel ni a lp. No instalar ni activar en la iMac sin el OK de EFCH.

Uso previsto (en la iMac, cuando EFCH lo autorice):
  PRINT_VIA=dymo_connect
  DYMO_PRINTER=DYMO BODEGA Twin Turbo
  DYMO_CONNECT=https://127.0.0.1:41951
  DRY_RUN=1

Rollos confirmados (4 dic 2026):
  Bodega 57x102 -> TwinTurboRoll Left
  Clientes 19x51 -> TwinTurboRoll Right
"""
from __future__ import print_function

import json
import os
import sys

PRINTER = os.environ.get("DYMO_PRINTER", "DYMO BODEGA Twin Turbo")
CONNECT = (os.environ.get("DYMO_CONNECT") or "https://127.0.0.1:41951").rstrip("/")
DRY_RUN = os.environ.get("DRY_RUN", "1").strip() not in ("0", "false", "False", "no")

ROLL = {"bodega": "Left", "clientes": "Right"}


def roll_for(lab):
    preset = (lab or {}).get("twin_turbo_roll")
    if preset in ("Left", "Right", "Auto"):
        return preset
    profile = str((lab or {}).get("profile") or "clientes").lower()
    return ROLL.get(profile, "Right")


def print_params_xml(copies, lab):
    n = int(copies or (lab or {}).get("copies") or 1)
    if n < 1:
        n = 1
    return (
        "<LabelWriterPrintParams><Copies>%d</Copies>"
        "<TwinTurboRoll>%s</TwinTurboRoll></LabelWriterPrintParams>"
        % (n, roll_for(lab))
    )


def describe(lab):
    return {
        "printerName": PRINTER,
        "printParamsXml": print_params_xml((lab or {}).get("copies"), lab),
        "profile": (lab or {}).get("profile"),
        "roll": roll_for(lab),
        "width_mm": (lab or {}).get("width_mm"),
        "height_mm": (lab or {}).get("height_mm"),
        "dry_run": DRY_RUN,
    }


def send(label_xml, lab):
    """Si DRY_RUN, no abre red. Si DRY_RUN=0, POST a PrintLabel (solo cuando EFCH lo autorice)."""
    info = describe(lab)
    if DRY_RUN:
        info["sent"] = False
        info["reason"] = "DRY_RUN=1: no se envio a DYMO Connect ni a CUPS"
        print(json.dumps(info, ensure_ascii=True))
        return info
    # Import tardío: en dry_run no se toca la red.
    try:
        from urllib2 import Request, urlopen  # py2 Catalina
    except ImportError:
        from urllib.request import Request, urlopen
    try:
        from urllib import urlencode
    except ImportError:
        from urllib.parse import urlencode
    body = urlencode({
        "printerName": PRINTER,
        "printParamsXml": info["printParamsXml"],
        "labelXml": label_xml or "",
        "labelSetXml": "",
    }).encode("utf-8")
    req = Request(CONNECT + "/DYMO/DLS/Printing/PrintLabel", data=body)
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    resp = urlopen(req, timeout=20)
    info["sent"] = True
    info["http"] = getattr(resp, "code", None) or getattr(resp, "status", None)
    return info


if __name__ == "__main__":
    # Solo una descripción de ejemplo. No imprime.
    demo = {"profile": "clientes", "copies": 1, "width_mm": 51, "height_mm": 19, "twin_turbo_roll": "Right"}
    if len(sys.argv) > 1 and sys.argv[1] == "bodega":
        demo = {"profile": "bodega", "copies": 1, "width_mm": 102, "height_mm": 57, "twin_turbo_roll": "Left"}
    send("", demo)
