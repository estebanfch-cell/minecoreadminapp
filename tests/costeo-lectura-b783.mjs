// b783: lectura de documentos de Costeo. Simulación sin red ni datos reales.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const file=process.argv[2]||new URL('../index.html',import.meta.url);
const html=fs.readFileSync(file,'utf8');
function between(a,b,from=0){const i=html.indexOf(a,from);assert(i>=0,'falta '+a);const j=html.indexOf(b,i+a.length);assert(j>=0,'falta '+b);return html.slice(i,j);}
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};

function env(){
 let now=0,id=0;const timers=new Map();
 const c={console,Promise,AbortController,Error,String,Object,Array,JSON,Map,Set,Math,
  setTimeout(fn,ms=0){const k=++id;timers.set(k,{fn,at:now+ms});return k;},
  clearTimeout(k){timers.delete(k);},
  navigator:{onLine:true},window:{},document:{readyState:'complete'},
 };
 c.advance=async(ms)=>{const end=now+ms;await flush();for(;;){let next=null;for(const [k,t] of timers)if(t.at<=end&&(!next||t.at<next[1].at))next=[k,t];if(!next)break;now=next[1].at;timers.delete(next[0]);next[1].fn();await flush();}now=end;await flush();};
 vm.createContext(c);return c;
}

function transport(mode){
 const c=env();let calls=0;const bodies=[];
 Object.assign(c,{
  MCcliNoUsr:()=>false,MCoffInflow:()=>null,MCsbEligible:()=>true,
  MCsbGet:()=>({t:'test',exp:Date.now()/1000+3600}),MCsbRenew:()=>Promise.resolve(),
  MCsbSet:()=>{},MCsbRefresh:()=>{},MC_CAJA_RX:/$^/,MC_SB_ONLY:/$^/,MC_COT_W:/$^/,MC_SB_LECT2:/$^/,
  MC_SB_URL:'https://example.test',MC_SB_REF:null,
  MCnetMsg:()=> 'Sin respuesta',MCnetBanner:()=>{},
 });
 c.fetch=(_url,o)=>{
  calls++;bodies.push(JSON.parse(o.body));
  if(mode==='hang')return new Promise((_,rej)=>o.signal.addEventListener('abort',()=>{const e=new Error('abort');e.name='AbortError';rej(e);}));
  if(mode==='bodyhang')return Promise.resolve({status:200,json:()=>new Promise((_,rej)=>o.signal.addEventListener('abort',()=>{const e=new Error('abort');e.name='AbortError';rej(e);}))});
  if(mode==='badjson')return Promise.resolve({status:200,json:()=>Promise.reject(new SyntaxError('bad'))});
  return new Promise((resolve,rej)=>{
   const t=c.setTimeout(()=>resolve({status:200,json:async()=>({ok:true,leido:true})}),23000);
   o.signal.addEventListener('abort',()=>{c.clearTimeout(t);const e=new Error('abort');e.name='AbortError';rej(e);});
  });
 };
 vm.runInContext(between('function MCsbRetry(','(function(){var vuelve=')+'\n'+between('function MCpost0(','/* b552:'),c);
 return {c,get calls(){return calls;},bodies};
}

{
 const t=transport('slow');let result;
 t.c.MCpost0({action:'costeo',op:'costeo_detectar',base64:'AA=='}).then(r=>result=r);
 await t.c.advance(23000);
 assert.equal(result?.ok,true,'un documento de 23 s debe leerse');
 assert.equal(t.calls,1,'no debe repetir la lectura');
}
for(const mode of ['hang','bodyhang','badjson']){
 const t=transport(mode);let result;
 t.c.MCpost0({action:'costeo',op:'costeo_detectar'}).then(r=>result=r);
 await t.c.advance(125000);
 assert.equal(result?.ok,false,mode);
 assert.equal(t.calls,1,mode+' no reintenta automáticamente');
}
{
 const t=transport('slow');let result;
 t.c.MCpost0({action:'costeo',op:'costeo_list'}).then(r=>result=r);
 await t.c.advance(20000);
 assert.equal(result,undefined);
 await t.c.advance(600);
 assert.equal(t.calls,2,'las demás lecturas conservan su comportamiento');
}

function ui(){
 const c=env();const calls=[],messages=[];let readerMode='ok';
 const root={innerHTML:'',querySelectorAll:()=>[]};
 Object.assign(c,{
  S:{nf:{files:[],busy:false},sel:{},det:{},id:'test'},
  document:{getElementById:(id)=>id==='cst-nuevo'?root:null},
  esc:(x)=>String(x??''),msg:(m)=>messages.push(m),fpo:()=>{},
  recargar:()=>{c.reloaded=(c.reloaded||0)+1;},
 });
 c.FileReader=class{
  readAsDataURL(f){this.readyState=1;if(readerMode==='hang')return;c.setTimeout(()=>{if(readerMode==='error'){this.readyState=2;this.onerror?.();return;}this.readyState=2;this.result='data:application/pdf;base64,'+Buffer.from(f.name).toString('base64');this.onload?.();},1);}
  abort(){this.readyState=2;this.onabort?.();}
 };
 c.api=(op,b)=>new Promise((resolve,reject)=>calls.push({op,b,resolve,reject}));
 const start=html.indexOf('var MCCosteo=(function(){');
 const code=between('  function nfPinta(){','  function fpo(){',start);
 vm.runInContext(code+'\n'+between('  function nfLimite(','  function msg(',start)+'\n'+between('  function subir(files,tz){','  function _sustOn(){',start)+'\n'+between('  function crear(){','  /* ---------- detalle ---------- */',start)+'\nthis.T={nfFiles,subir,crear};',c);
 c.err=(e)=>messages.push(e.message);
 return {c,calls,messages,root,setReader:(m)=>readerMode=m};
}
const pdf=(n)=>({name:'doc-'+n+'.pdf',size:100+n});
const ok=(n=1)=>({ok:true,leido:true,tipo:'packing',extraido:{lineas:Array.from({length:n},()=>({}))},candidatas:[]});

{
 const u=ui(),c=u.c;
 c.T.nfFiles([pdf(1),pdf(2),pdf(3)],'factura');
 c.T.nfFiles([pdf(4),pdf(5)],'packing');
 await c.advance(5);
 assert.equal(u.calls.length,2,'máximo 2 lecturas entre ambas zonas');
 assert(u.root.innerHTML.includes('En cola'));
 u.calls[0].resolve(ok(25));
 u.calls[1].reject(new Error('fallo de prueba'));
 await c.advance(5);
 assert.equal(u.calls.length,4);
 assert.equal(c.S.nf.files[0].st,'ok');
 assert.equal(c.S.nf.files[1].st,'error');
 assert(u.root.innerHTML.includes('Reintentar'));
 c.T.crear();
 assert.equal(u.calls.length,4,'no crea un costeo omitiendo archivos con error');
 u.calls[2].resolve({ok:true,leido:false,lectura:{ia_error:'PDF ilegible'}});
 u.calls[3].resolve(ok());
 await c.advance(5);
 assert.equal(u.calls.length,5);
 u.calls[4].resolve(ok());
 await c.advance(5);
 assert.equal(c.S.nf.files[2].st,'error');
 c.S_nfRetry=c.window.S_nfRetry;
 c.window.S_nfRetry(1);
 await c.advance(5);
 assert.equal(u.calls.length,6,'reintenta solo el archivo elegido');
 assert.equal(u.calls[5].b.nombre,'doc-2.pdf');
 u.calls[5].resolve(ok());
 await c.advance(5);
 c.window.S_nfManual(2);
 assert(c.S.nf.files.every(x=>x.st==='ok'));
 assert.equal(c.S.nf.files[2].r.leido,false);
}
{
 const u=ui(),c=u.c;
 c.T.nfFiles([pdf(1),pdf(2),pdf(3)],'packing');
 await c.advance(5);
 await c.advance(135000);
 await c.advance(5);
 assert.equal(c.S.nf.files[0].st,'error');
 assert.equal(c.S.nf.files[1].st,'error');
 assert.equal(u.calls.length,3,'la cola continúa después de un timeout');
 assert.equal(u.calls[0].b._docCtl.signal.aborted,true);
 u.calls[0].resolve(ok());await flush();
 assert.equal(c.S.nf.files[0].st,'error','respuesta tardía ignorada');
 c.window.S_nfOff();
 await c.advance(5);
 assert.equal(c.S.nf,null);
}
for(const mode of ['hang','error']){
 const u=ui(),c=u.c;u.setReader(mode);
 c.T.nfFiles([pdf(1)],'packing');
 await c.advance(135001);
 assert.equal(c.S.nf.files[0].st,'error');
 assert.equal(u.calls.length,0);
}
{
 const u=ui(),c=u.c;
 c.T.nfFiles([pdf(1),pdf(2),pdf(3)],'packing');
 await c.advance(5);
 c.window.S_nfDel(2);
 c.window.S_nfDel(0);
 await c.advance(5);
 assert.equal(u.calls.length,2);
 assert.equal(u.calls[0].b._docCtl.signal.aborted,true);
 u.calls[1].resolve(ok());await c.advance(5);
 assert.equal(c.S.nf.files[0].st,'ok');
}
{
 const u=ui(),c=u.c;u.setReader('error');
 const drop={textContent:''};const get=c.document.getElementById;
 c.document.getElementById=(id)=>id==='cd-drop'?drop:get(id);
 c.T.subir([pdf(1),pdf(2)],'packing');
 await c.advance(5);
 assert.equal(c.reloaded,1,'la carga en un costeo existente continúa si falla el archivo');
 assert.equal(u.messages.length,2);
}
assert(html.includes('_nf:function(f,tz){nfFiles(f,tz);}'),'el selector conserva la zona Packing lists');
console.log('OK costeo lectura b783');
