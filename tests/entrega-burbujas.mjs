import { createRequire } from 'module';
const { mcEntregaPcts } = createRequire(import.meta.url)('./entrega_pcts.js');
function eq(a,b,m){if(JSON.stringify(a)!==JSON.stringify(b)){console.error('FAIL',m,a,b);process.exitCode=1;}else console.log('OK',m);}
// SQ-001137: 147 / 2 / 33 de 182 → 81% / 1% / 18% (línea 2/8)
const E137 = [
  {cant:4,stock:'Sí'},{cant:10,stock:'Sí'},{cant:10,stock:'Sí'},{cant:10,stock:'Sí'},
  {cant:15,stock:'Sí'},{cant:50,stock:'Sí'},{cant:20,stock:'Sí'},{cant:12,stock:'No'},
  {cant:8,stock:'Parcial',stockSub:'2/8'},{cant:8,stock:'Sí'},{cant:15,stock:'No'},{cant:10,stock:'Sí'},{cant:10,stock:'Sí'}
];
const r = mcEntregaPcts(E137);
eq({inm:r.inm,par:r.par,des:r.des,tot:r.total}, {inm:147,par:2,des:33,tot:182}, 'unidades 001137 (2/8 → 2 parcial + 6 después)');
eq({a:r.pInm,b:r.pPar,c:r.pDes}, {a:81,b:1,c:18}, 'porcentajes 001137 81/1/18');
eq(r.pInm+r.pPar+r.pDes, 100, 'suma 100');
eq(mcEntregaPcts([]), {total:0,inm:0,par:0,des:0,pInm:0,pPar:0,pDes:0}, 'vacío');
eq(mcEntregaPcts([{cant:1,stock:'Sí'}]).pInm, 100, 'todo inmediata');
// 1,1,1 → 34+33+33
const t = mcEntregaPcts([{cant:1,stock:'Sí'},{cant:1,stock:'Parcial'},{cant:1,stock:'No'}]);
eq(t.pInm+t.pPar+t.pDes, 100, '1-1-1 suma 100');
eq([t.pInm,t.pPar,t.pDes], [34,33,33], '1-1-1 mayor residuo al primero por empate de fracción y mayor? wait all equal frac, tie by x equal, then i');
// t2206u: 2 de 8 disponibles → 2 Parcial + 6 Después (no las 8 a Parcial)
const p28 = mcEntregaPcts([{cant:8,stock:'Parcial',stockSub:'2/8'}]);
eq({inm:p28.inm,par:p28.par,des:p28.des,tot:p28.total}, {inm:0,par:2,des:6,tot:8}, '2/8 unidades');
eq({a:p28.pInm,b:p28.pPar,c:p28.pDes}, {a:0,b:25,c:75}, '2/8 porcentajes 25/75');
eq(mcEntregaPcts([{cant:8,stock:'Parcial',ahora:2}]).par, 2, 'fallback e.ahora=2');
eq(mcEntregaPcts([{cant:8,stock:'Sí'}]), {total:8,inm:8,par:0,des:0,pInm:100,pPar:0,pDes:0}, 'Sí toda Inmediata');
eq(mcEntregaPcts([{cant:8,stock:'No'}]), {total:8,inm:0,par:0,des:8,pInm:0,pPar:0,pDes:100}, 'No toda Después');
if(!process.exitCode) console.log('todos OK');
