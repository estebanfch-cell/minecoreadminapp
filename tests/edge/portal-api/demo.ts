// b427 datos FIJOS de la cuenta DEMO APPLE (revisión App Store). No viven en la base: no cuentan en cartera, cobranza, crédito, reportes ni inFlow.
export const DEMO = {
  "sols": [
    {
      "id": "demo-q3",
      "fecha": "2026-10-14",
      "fechaCreada": "2026-10-14",
      "estado": "CREADA",
      "empresa": "DEMO MINERA APPLE S.A.",
      "items": [
        {
          "sku": "MCOR000014",
          "nombre": "BROCA-NO HERO9-13-8-REG-BIS NO - FORDIA",
          "cantidad": 4,
          "precioFinal": 640.0,
          "subtotal": 2560.0
        },
        {
          "sku": "MCOR000095",
          "nombre": "CORE LIFTER BROCHADO HO - FORDIA",
          "cantidad": 20,
          "precioFinal": 18.5,
          "subtotal": 370.0
        }
      ],
      "n": 2,
      "subtotal": 2930.0,
      "fuente": "supabase",
      "inflowNum": "DEMO-Q-0003"
    },
    {
      "id": "demo-q2",
      "fecha": "2026-09-22",
      "fechaCreada": "2026-09-22",
      "estado": "ORDEN",
      "empresa": "DEMO MINERA APPLE S.A.",
      "items": [
        {
          "sku": "MCOR000139",
          "nombre": "Rod NO 3m heat treated - FORDIA",
          "cantidad": 30,
          "precioFinal": 210.0,
          "subtotal": 6300.0
        },
        {
          "sku": "MCOR000634",
          "nombre": "REAMING SHELL ESCARIADOR, PO OVER, NG035, 15 PPQ, 8WW - BOYLES BROS",
          "cantidad": 2,
          "precioFinal": 520.0,
          "subtotal": 1040.0
        }
      ],
      "n": 2,
      "subtotal": 7340.0,
      "fuente": "supabase",
      "inflowNum": "DEMO-Q-0002",
      "numOV": "DEMO-SO-0002"
    },
    {
      "id": "demo-q1",
      "fecha": "2026-08-18",
      "fechaCreada": "2026-08-18",
      "estado": "ORDEN",
      "empresa": "DEMO MINERA APPLE S.A.",
      "items": [
        {
          "sku": "MCOR000646",
          "nombre": "BROCA IMP., NO, N0063, SERIE NG-11, DL, ZDL, 8WW WIDE, 13 MM - BOYLES BROS",
          "cantidad": 3,
          "precioFinal": 590.0,
          "subtotal": 1770.0
        },
        {
          "sku": "MCOR000095",
          "nombre": "CORE LIFTER BROCHADO HO - FORDIA",
          "cantidad": 10,
          "precioFinal": 18.5,
          "subtotal": 185.0
        }
      ],
      "n": 2,
      "subtotal": 1955.0,
      "fuente": "supabase",
      "inflowNum": "DEMO-Q-0001",
      "numOV": "DEMO-SO-0001"
    }
  ],
  "ordenes": [
    {
      "ov": "DEMO-SO-0002",
      "fecha": "2026-09-24",
      "subtotal": 7340.0,
      "iva": 1101.0,
      "total": 8441.0,
      "pagado": 0,
      "saldo": 8441.0,
      "factura": "001-001-000900002",
      "fechaFactura": "2026-09-26",
      "vence": "2026-10-26",
      "fechaPago": "",
      "facturada": true,
      "invStatus": "fulfilled",
      "estado": "vigente",
      "diasMora": 0
    },
    {
      "ov": "DEMO-SO-0001",
      "fecha": "2026-08-20",
      "subtotal": 1955.0,
      "iva": 293.25,
      "total": 2248.25,
      "pagado": 2248.25,
      "saldo": 0.0,
      "factura": "001-001-000900001",
      "fechaFactura": "2026-08-22",
      "vence": "2026-09-21",
      "fechaPago": "2026-09-15",
      "facturada": true,
      "invStatus": "fulfilled",
      "estado": "pagada",
      "diasMora": 0
    }
  ],
  "lines": {
    "DEMO-SO-0002": [
      {
        "sku": "MCOR000139",
        "producto": "Rod NO 3m heat treated - FORDIA",
        "desc": "",
        "cantidad": 30,
        "precio": 210.0,
        "subtotal": 6300.0
      },
      {
        "sku": "MCOR000634",
        "producto": "REAMING SHELL ESCARIADOR, PO OVER, NG035, 15 PPQ, 8WW - BOYLES BROS",
        "desc": "",
        "cantidad": 2,
        "precio": 520.0,
        "subtotal": 1040.0
      }
    ],
    "DEMO-SO-0001": [
      {
        "sku": "MCOR000646",
        "producto": "BROCA IMP., NO, N0063, SERIE NG-11, DL, ZDL, 8WW WIDE, 13 MM - BOYLES BROS",
        "desc": "",
        "cantidad": 3,
        "precio": 590.0,
        "subtotal": 1770.0
      },
      {
        "sku": "MCOR000095",
        "producto": "CORE LIFTER BROCHADO HO - FORDIA",
        "desc": "",
        "cantidad": 10,
        "precio": 18.5,
        "subtotal": 185.0
      }
    ]
  },
  "pdf": "JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoYW5vbnltb3VzKSAvQ3JlYXRpb25EYXRlIChEOjIwMjYxMDE3MTg0OTE4LTA1JzAwJykgL0NyZWF0b3IgKGFub255bW91cykgL0tleXdvcmRzICgpIC9Nb2REYXRlIChEOjIwMjYxMDE3MTg0OTE4LTA1JzAwJykgL1Byb2R1Y2VyIChSZXBvcnRMYWIgUERGIExpYnJhcnkgLSBcKG9wZW5zb3VyY2VcKSkgCiAgL1N1YmplY3QgKHVuc3BlY2lmaWVkKSAvVGl0bGUgKEVzdGFkbyBkZSBjdWVudGEgREVNTykgL1RyYXBwZWQgL0ZhbHNlCj4+CmVuZG9iago3IDAgb2JqCjw8Ci9Db3VudCAxIC9LaWRzIFsgNCAwIFIgXSAvVHlwZSAvUGFnZXMKPj4KZW5kb2JqCjggMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggNDI3Cj4+CnN0cmVhbQpHYXJvPjpRTCldJkI0KmVNS2ReKkRNNFBqTHEjQkVkP3NcXmRXamQiISUpTG5NO2ohYC9dRzU3ZWhoNjRmQXNYJmJaJyxiJyc7anRebUUhWzwnVy51Kmw+PGphOT1vYDBmaipoa2FxMkFsL0hJOiZwdG5FIjFsXE8uTkdZJCtYMCJQLDkmQi8mRTEwI2tuLldhakg+ZTk2SlMsYmJCNSk+XzBAIl9tJl0yUSYrVVwxckthQlJhPF4+a0dzZTJ1aFJMWTdBK2tjISY1RSFaNWQ4b209b3Q4YCU1Q2BRblZobWZlOVI1Qz5HWSglVnNHY3FrSFgmLUFPQktIVzJiMD5cQmMsJG9lZUkpWydrZEhKWjI5LE10Uz4tPGtFJzZtOEo4TmxUQTBUQGFDZDJgPyk4LGFzOmE7NXQ3IVc9cXU7UnFsVkdjaCpPTjBkJS5gXUc0U2tIUDJVMTFMUylFJENHPjhlayQtJT8/ayctR0pUNztmaHJfYGFOIiIyX1FqJl0zSCI/YzgjVyI2VklQRVsiJTtZOTBBUyQwLmhRPldyOTY+VWAlW2B0cn4+ZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwNjEgMDAwMDAgbiAKMDAwMDAwMDEwMiAwMDAwMCBuIAowMDAwMDAwMjA5IDAwMDAwIG4gCjAwMDAwMDAzMjEgMDAwMDAgbiAKMDAwMDAwMDUyNCAwMDAwMCBuIAowMDAwMDAwNTkyIDAwMDAwIG4gCjAwMDAwMDA4NjYgMDAwMDAgbiAKMDAwMDAwMDkyNSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9JRCAKWzxkMjY5ZWNmMjJlZGMwYzcwNzY2NzA1MzhjZjFlMzhlZj48ZDI2OWVjZjIyZWRjMGM3MDc2NjcwNTM4Y2YxZTM4ZWY+XQolIFJlcG9ydExhYiBnZW5lcmF0ZWQgUERGIGRvY3VtZW50IC0tIGRpZ2VzdCAob3BlbnNvdXJjZSkKCi9JbmZvIDYgMCBSCi9Sb290IDUgMCBSCi9TaXplIDkKPj4Kc3RhcnR4cmVmCjE0NDIKJSVFT0YK"
};
