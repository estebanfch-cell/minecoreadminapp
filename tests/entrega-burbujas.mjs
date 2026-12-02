import { createRequire } from 'module';
const { mcEntregaPcts } = createRequire(import.meta.url)('./entrega_pcts.js');
function eq(a,b,m){if(JSON.stringify(a)!==JSON.stringify(b)){console.error('FAIL',m,a,b);process.exitCode=1;}else console.log('OK',m);}
// SQ-001137: 147 / 8 / 27 de 182 → 81% / 4% / 15%
const E137 = [
  {cant:4,stock:'Sí'},{cant:10,stock:'Sí'},{cant:10,stock:'Sí'},{cant:10,stock:'Sí'},
  {cant:15,stock:'Sí'},{cant:50,stock:'Sí'},{cant:20,stock:'Sí'},{cant:12,stock:'No'},
  {cant:8,stock:'Parcial'},{cant:8,stock:'Sí'},{cant:15,stock:'No'},{cant:10,stock:'Sí'},{cant:10,stock:'Sí'}
];
const r = mcEntregaPcts(E137);
eq({inm:r.inm,par:r.par,des:r.des,tot:r.total}, {inm:147,par:8,des:27,tot:182}, 'unidades 001137');
eq({a:r.pInm,b:r.pPar,c:r.pDes}, {a:81,b:4,c:15}, 'porcentajes 001137 suman 100');
eq(r.pInm+r.pPar+r.pDes, 100, 'suma 100');
eq(mcEntregaPcts([]), {total:0,inm:0,par:0,des:0,pInm:0,pPar:0,pDes:0}, 'vacío');
eq(mcEntregaPcts([{cant:1,stock:'Sí'}]).pInm, 100, 'todo inmediata');
// 1,1,1 → 34+33+33
const t = mcEntregaPcts([{cant:1,stock:'Sí'},{cant:1,stock:'Parcial'},{cant:1,stock:'No'}]);
eq(t.pInm+t.pPar+t.pDes, 100, '1-1-1 suma 100');
eq([t.pInm,t.pPar,t.pDes], [34,33,33], '1-1-1 mayor residuo al primero por empate de fracción y mayor? wait all equal frac, tie by x equal, then i');
if(!process.exitCode) console.log('todos OK');
