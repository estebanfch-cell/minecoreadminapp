// inflow-cleanup F3: inFlow cerrado; ya no se escribe ni compara la copia inflow.*.
export const TOL_COSTO = 0.0005;
export async function recepcionEspejo(_sql, _iget, _poId, _o = {}) {
  return {
    omitido: "inFlow cerrado",
    out: [],
    difs: 0
  };
}
