import test from 'node:test';
import assert from 'node:assert/strict';
import { cuerpoRevision, existenciaNueva, filtrarAprobaciones, filtrarRevision, iniciar, diaTienda, ocultoEnListo } from '../public/inventario-revisar.js';
import worker from './worker.ts';
import { tienda, PRODUCTO } from './prueba-d1.ts';

test('Revisar preserva precio/destino, no manda stock sin tocarlo y solo gerencia recalcula una etiquetada',()=>{
  const p={nombre:'Lámpara',marca:'',talla:'',categoria:'hogar',estado_fisico:'nuevo',precio:24900,precio_lista:50000,destino:'etiqueta',stock:9,codigo:'ED-000001'};
  const campos={...p,precio:'200',precio_lista:'500',stock:'9'};
  assert.equal(cuerpoRevision(p,campos,false).cuerpo.precio,24900);
  assert.equal(cuerpoRevision(p,campos,false).cuerpo.destino,'etiqueta');
  assert.equal('stock' in cuerpoRevision(p,campos,false).cuerpo,false);
  assert.equal(cuerpoRevision(p,campos,true).cuerpo.precio,20000);
  assert.ok(cuerpoRevision(p,campos,false,true).error);
  assert.equal('precio' in cuerpoRevision(p,campos,true,true).cuerpo,false);
});

test('Revisar manda la existencia solo si se tocó: PATCH si no es listo, ajuste auditado si es listo (#469)',()=>{
  const p={nombre:'Lámpara',marca:'',talla:'',categoria:'hogar',estado_fisico:'nuevo',precio:24900,precio_lista:50000,destino:'etiqueta',stock:9,codigo:'ED-000001',estado_analisis:'pendiente'};
  const campos={...p,precio:'249',precio_lista:'500',stock:'9',stock_visto:'9'};
  assert.equal(existenciaNueva(p,campos),null);
  assert.equal('stock' in cuerpoRevision(p,campos,true).cuerpo,false);
  // Se tocó: la pieza aún no está lista conserva el PATCH de siempre.
  assert.deepEqual(existenciaNueva(p,{...campos,stock:'4'}),{valor:4,esperado:9});
  assert.equal(cuerpoRevision(p,{...campos,stock:'4'},true).cuerpo.stock,4);
  assert.equal(cuerpoRevision(p,{...campos,stock:'4'},true).cuerpo.stock_esperado,9);   // #473: si ya quedó lista, el servidor compara con lo que viste
  // «listo» ya es vendible: el PATCH no lleva stock (lo fija el ajuste auditado con la existencia vista).
  const listo={...p,estado_analisis:'listo'};
  assert.equal('stock' in cuerpoRevision(listo,{...campos,stock:'4'},true).cuerpo,false);
  assert.deepEqual(existenciaNueva(listo,{...campos,stock:'0'}),{valor:0,esperado:9});
  // Un borrador viejo que no se tocó no pisa lo que vendió la caja después.
  assert.equal(existenciaNueva({...p,stock:7},campos),null);
  for(const malo of ['','x','1.5','-1','1000'])assert.ok(cuerpoRevision(p,{...campos,stock:malo},true).error,malo);
});

test('Corregir datos de una pieza listo solo muestra categoría, estado, destino y existencia (#469)',()=>{
  const campos=['nombre','marca','talla','categoria','estado_fisico','destino','precio_lista','precio','stock'];
  const listo={estado_analisis:'listo'},pendiente={estado_analisis:'pendiente'};
  assert.deepEqual(campos.filter(k=>ocultoEnListo(listo,k)),['nombre','marca','talla','precio_lista','precio']);
  assert.deepEqual(campos.filter(k=>ocultoEnListo(pendiente,k)),[]);
});

test('filtros combinados de revisión usan el día de tienda, estado, precio y sesión',()=>{
  const p={id:'a',nombre:'Lámpara',codigo:'ED-000001',precio:24900,categoria:'hogar',creado_en:'2026-10-23T02:00:00Z',estado_analisis:'error'};
  const piezas=[p,{...p,id:'b',nombre:'Jeans',categoria:'ropa',precio:15000,estado_analisis:'listo'},{...p,id:'c',precio:0,estado_analisis:'listo'}];
  const f={estado:'revisar',busca:'',dia:'',categoria:'',min:'',max:'',sesion:''};
  assert.equal(diaTienda(p.creado_en),'2026-10-22');
  assert.deepEqual(filtrarRevision(piezas,f).map(p=>p.id),['a','c']);
  assert.deepEqual(filtrarRevision(piezas,{...f,estado:'hoy'},new Map(),'2026-10-22').map(p=>p.id),['a','b','c']);
  assert.deepEqual(filtrarRevision(piezas,{...f,busca:'lampara',min:'200',max:'300',categoria:'hogar',sesion:'x'},new Map([['a','x']])).map(p=>p.id),['a']);
  assert.deepEqual(filtrarRevision(piezas,{...f,estado:'error'}).map(p=>p.id),['a']);
});

test('host de captura: Revisar exige casilla para escribir y recortar; foto y stock siguen protegidos',async(t0)=>{
  const t=tienda();t0.after(()=>t.db.close());const correo='captura@prueba.mx';
  t.db.prepare("insert into usuarios(correo,roles,activo,editar_inventario,creado_en,actualizado_en) values(?,'capturista',1,0,'','')").run(correo);t.env.DEV_USUARIO=correo;t.env.HOST_VENDEDOR='caja.prueba';
  for(const[metodo,ruta,cuerpo]of [['PATCH',`/api/borradores/${PRODUCTO}`,{nombre:'Linterna',precio:25000,destino:'etiqueta'}],['POST',`/api/recortes/${PRODUCTO}/original`,{}],['POST',`/api/piezas/${PRODUCTO}/existencia`,{id:crypto.randomUUID(),delta:1,motivo:'entrada'}]] as const){
    assert.equal((await t.pedir(ruta,cuerpo,metodo)).status,403);
  }
  t.db.prepare('update usuarios set editar_inventario=1 where correo=?').run(correo);
  const r=await t.pedir(`/api/borradores/${PRODUCTO}`,{nombre:'Linterna',precio:25000,destino:'etiqueta'},'PATCH');assert.equal(r.status,200);
  assert.equal((await t.pedir(`/api/borradores/${PRODUCTO}`,{precio:1},'PATCH')).status,403);
  for(const ruta of ['/admin','/admin.html','/api/config','/api/cuentas'])assert.equal((await worker.fetch!(new Request('https://caja.prueba'+ruta) as never,t.env,t.ctx as never)).status,404);
});

const BLUSA={id:'a',codigo:'ED-007728',nombre:'Blusa tirantes',marca:'Wild Fable',talla:'M',categoria:'ropa',upc:'',precio:10000,stock:1,estado_analisis:'listo',estado_fisico:'nuevo',capturado_por:'ent@prueba.mx',creado_en:'2026-12-12T01:48:20.766Z'};
const VASO={...BLUSA,id:'b',codigo:null,nombre:'Vaso térmico',marca:'',upc:'0012377281',categoria:'hogar'};
const SUMA={id:'s',producto_id:'c',copias:3,codigo:'ED-000100',nombre:'Lámpara',marca:'',upc:'810001',stock:5,capturado_por:'ent@prueba.mx'};

test('#1093: «Por aprobar» se filtra por código, UPC o nombre; un código exacto no trae otros que lo contienen y el UPC va completo',()=>{
  const todo={piezas:[BLUSA,VASO],sumas:[SUMA]},ids=(busca:string)=>{const r=filtrarAprobaciones(todo,busca);return [...r.piezas,...r.sumas].map((p:any)=>p.id);};
  assert.deepEqual(ids(''),['a','b','s']);
  for(const q of ['7728','ED-007728','ed-007728','fable blusa'])assert.deepEqual(ids(q),['a'],q);
  for(const q of ['12377281','0012377281','termico'])assert.deepEqual(ids(q),['b'],q);
  for(const q of ['100','810001','lampara'])assert.deepEqual(ids(q),['s'],q);
  assert.deepEqual(ids('zapato'),[]);
});

// DOM mínimo: `iniciar` recibe sus ayudas por `ctx`, así que basta con nodos que guarden hijos y texto.
class Nodo {
  hijos:any[]=[];dataset:any={};atributos:any={};hidden=false;value='';texto:string;accion:any;tag:string;
  classList={toggle(){},remove(){},add(){}};
  constructor(tag='',texto?:string){this.tag=tag;this.texto=texto??'';}
  get children(){return this.hijos;}
  get textContent():string{return this.texto+this.hijos.map(h=>h.textContent??'').join(' ');}
  set textContent(t:string){this.texto=t;this.hijos=[];}
  append(...h:any[]){this.hijos.push(...h);} prepend(...h:any[]){this.hijos.unshift(...h);} replaceChildren(...h:any[]){this.hijos=h;}
  setAttribute(k:string,v:string){this.atributos[k]=v;} addEventListener(){} querySelector(){return new Nodo();} querySelectorAll(){return [];} requestSubmit(){}
  botones():any[]{return this.hijos.flatMap(h=>h.tag==='button'?[h]:h.botones?.()??[]);}
}
async function revisar(t0:any,{dueno=true,enPC=false}={}){
  const g=globalThis as any,previo={document:g.document,navigator:Object.getOwnPropertyDescriptor(g,'navigator')},ids:Record<string,Nodo>={};
  g.document={addEventListener(){},dispatchEvent(){},body:new Nodo()};
  Object.defineProperty(g,'navigator',{value:{onLine:true},configurable:true});
  t0.after(()=>{g.document=previo.document;if(previo.navigator)Object.defineProperty(g,'navigator',previo.navigator);});
  const rota={...VASO,id:'e',nombre:'Sin analizar',upc:'',precio:0,estado_analisis:'error'},aprobadas:string[]=[],abiertas:string[]=[];let ultimo='';
  const nodo=(tag:string,texto?:string)=>new Nodo(tag,texto),$=(id:string)=>ids[id]??=new Nodo(id);
  const pantalla=await iniciar({$,nodo,boton:(texto:string,accion:any)=>Object.assign(new Nodo('button',texto),{accion}),mensaje:(t:string)=>{ultimo=t;},hoja(){},pesos:(c:number)=>`$${c/100}`,dueno,confirmar:async()=>true,
    ficha:{abrir:async(id:string)=>{abiertas.push(id);},cerrar(){}},resultado:(p:any)=>new Nodo('li',p.nombre),pc:()=>enPC,identidad:{usuario:{}},cambiarModo:async()=>{},imprimir:async()=>true,
    api:async(ruta:string)=>{
      if(ruta.endsWith('/aprobar')){aprobadas.push(ruta);return {};}
      if(ruta==='/api/aprobaciones')return {piezas:[BLUSA,VASO].filter(p=>!aprobadas.some(r=>r.includes(`/${p.id}/`))),sumas:[SUMA],conteo:3};
      if(ruta==='/api/borradores')return [BLUSA,VASO,rota];
      return {solicitudes:[],grupos:[]};
    }} as any) as any;
  await pantalla.abrir();
  const [chips,,,,lista]=($('modo-revisar').hijos[0].hijos[0] as Nodo).hijos;
  return {pantalla,lista,aprobadas,abiertas,ultimo:()=>ultimo,chip:(e:string)=>chips.hijos.find((b:any)=>b.dataset.estado===e),boton:(t:RegExp)=>lista.botones().find((b:any)=>t.test(b.texto))};
}

test('#1093: buscar en «Por revisar» una pieza que espera aprobación lleva a «Por aprobar» con su botón, y de ahí se aprueba y se vuelve a ver todas',async(t0)=>{
  const r=await revisar(t0);
  assert.equal(r.chip('revisar').atributos['aria-pressed'],'true');
  await r.pantalla.leer('7728');
  assert.equal(r.chip('aprobar').atributos['aria-pressed'],'true');
  assert.match(r.lista.textContent,/1 de 3 por aprobar/);assert.match(r.lista.textContent,/ED-007728/);assert.doesNotMatch(r.lista.textContent,/Vaso|Lámpara/);
  assert.deepEqual(r.abiertas,[],'la ficha no tapa el botón de aprobar');
  await r.boton(/^Aprobar e imprimir$/).accion();
  assert.deepEqual(r.aprobadas,['/api/aprobaciones/piezas/a/aprobar']);
  assert.match(r.lista.textContent,/0 de 2 por aprobar/);assert.match(r.lista.textContent,/«7728» no está por aprobar/);
  r.boton(/^Búsqueda: 7728/).accion();
  assert.match(r.lista.textContent,/^2 por aprobar/);assert.match(r.lista.textContent,/Vaso/);
  // En PC hay lugar para las dos cosas: la ficha de la única que coincide, no la de otra pieza.
  const pc=await revisar(t0,{enPC:true});
  await pc.pantalla.leer('7728');
  assert.equal(pc.abiertas.at(-1),'a');assert.ok(pc.boton(/^Aprobar e imprimir$/));
  // Ya en «Por aprobar», la barra filtra ahí mismo.
  await r.pantalla.leer('lampara');
  assert.match(r.lista.textContent,/1 de 2 por aprobar/);assert.ok(r.boton(/^Aprobar suma$/));
  // Volver a entrar a Revisar limpia la barra: la búsqueda vieja no deja la lista filtrada.
  await r.pantalla.abrir();
  assert.match(r.lista.textContent,/^2 por aprobar/);
});

test('#1093: lo que sí está en el filtro abre su ficha, lo que no existe sigue «Fuera de la cola» y sin gerencia no hay salto',async(t0)=>{
  const r=await revisar(t0);
  await r.pantalla.leer('zapato');
  assert.equal(r.chip('revisar').atributos['aria-pressed'],'true');assert.equal(r.ultimo(),'Fuera de la cola');
  r.chip('todas').accion();await r.pantalla.leer('7728');
  assert.deepEqual(r.abiertas,['a']);assert.equal(r.chip('todas').atributos['aria-pressed'],'true');
  const c=await revisar(t0,{dueno:false});
  await c.pantalla.leer('7728');
  assert.equal(c.chip('aprobar'),undefined);assert.equal(c.ultimo(),'Fuera de la cola');
});
