import test from 'node:test';
import assert from 'node:assert/strict';
import { cuerpoRevision, existenciaNueva, distintaEnCola, faltaParaAprobar, filtrarAprobaciones, filtrarPorAprobar, filtrarRevision, iniciar, diaTienda, ocultoEnListo, origenPrecio, atorada } from '../public/inventario-revisar.js';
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
  hijos:any[]=[];id='';dataset:any={};atributos:any={};hidden=false;value='';texto:string;accion:any;tag:string;
  classList={toggle(){},remove(){},add(){}};
  constructor(tag='',texto?:string){this.tag=tag;this.texto=texto??'';}
  get children(){return this.hijos;}
  get textContent():string{return this.texto+this.hijos.map(h=>h.textContent??'').join(' ');}
  set textContent(t:string){this.texto=t;this.hijos=[];}
  append(...h:any[]){this.hijos.push(...h);} prepend(...h:any[]){this.hijos.unshift(...h);} replaceChildren(...h:any[]){this.hijos=h;}
  open=false;ontoggle:any;sel:any=null;setSelectionRange(a:number,b:number){this.sel=[a,b];}
  static foco:any=null;focus(){Nodo.foco=this;} closest(){return null;}
  setAttribute(k:string,v:string){this.atributos[k]=v;} addEventListener(){} querySelector(){return new Nodo();} querySelectorAll(){return [];} requestSubmit(){}
  botones():any[]{return this.hijos.flatMap(h=>h.tag==='button'?[h]:h.botones?.()??[]);}
}
async function revisar(t0:any,{dueno=true,enPC=false,porAprobar=[BLUSA,VASO],borradores=null as any,fallos={} as Record<string,string>}={}){
  const g=globalThis as any,previo={document:g.document,navigator:Object.getOwnPropertyDescriptor(g,'navigator')},ids:Record<string,Nodo>={};
  porAprobar.forEach((p,i)=>{porAprobar[i]={...p};});   // el «servidor» de esta prueba es suyo: PATCH lo modifica sin tocar las constantes compartidas
  const eventos:any[]=[],llamadas:any[]=[];g.document={addEventListener(){},dispatchEvent(e:any){eventos.push(e.detail);},body:new Nodo()};
  Object.defineProperty(g,'navigator',{value:{onLine:true},configurable:true});
  t0.after(()=>{g.document=previo.document;if(previo.navigator)Object.defineProperty(g,'navigator',previo.navigator);});
  const rota={...VASO,id:'e',nombre:'Sin analizar',upc:'',precio:0,estado_analisis:'error'},aprobadas:string[]=[],abiertas:string[]=[];let ultimo='',tipoUltimo:any;
  const nodo=(tag:string,texto?:string)=>new Nodo(tag,texto),$=(id:string)=>ids[id]??=new Nodo(id);
  const pantalla=await iniciar({$,nodo,boton:(texto:string,accion:any)=>Object.assign(new Nodo('button',texto),{accion}),mensaje:(t:string,tipo?:string)=>{ultimo=t;tipoUltimo=tipo;},hoja(){},pesos:(c:number)=>`$${c/100}`,dueno,confirmar:async()=>true,
    ficha:{abrir:async(id:string)=>{abiertas.push(id);},cerrar(){}},resultado:(p:any)=>new Nodo('li',p.nombre),pc:()=>enPC,identidad:{usuario:{}},cambiarModo:async()=>{},imprimir:async()=>true,
    api:async(ruta:string,cuerpo?:any,metodo?:string)=>{
      llamadas.push([ruta,cuerpo,metodo]);
      const clave=ruta.endsWith('/aprobar')?'aprobar':metodo??'POST';if(fallos[clave])throw Object.assign(new Error(fallos[clave]),{status:409});
      if(ruta.endsWith('/aprobar')){aprobadas.push(ruta);return {};}
      if(metodo==='PATCH')Object.assign(porAprobar.find(p=>ruta.endsWith(p.id))??{},cuerpo,{estado_analisis:'listo'});   // el servidor guarda
      if(metodo==='PATCH'||metodo==='DELETE')return {...(borradores??[BLUSA,VASO,rota]).find((p:any)=>ruta.endsWith(p.id)),...cuerpo,estado_analisis:'listo'};
      if(ruta==='/api/aprobaciones')return {piezas:porAprobar.filter(p=>!aprobadas.some(r=>r.includes(`/${p.id}/`))).map(p=>({...p})),sumas:[SUMA],conteo:porAprobar.length+1};
      if(ruta==='/api/borradores')return (borradores??[BLUSA,VASO,rota]).map((p:any)=>({...p}));
      return {solicitudes:[],grupos:[]};
    }} as any) as any;
  await pantalla.abrir();
  const derecha=$('modo-revisar').hijos[0].hijos[1] as Nodo;
  const [chips,,,,lista]=($('modo-revisar').hijos[0].hijos[0] as Nodo).hijos;
  const buscar=(raiz:Nodo,id:string):any=>raiz.id===id?raiz:raiz.hijos.map((h:any)=>h.hijos?buscar(h,id):null).find(Boolean);
  return {pantalla,lista,derecha,aprobadas,abiertas,eventos,llamadas,buscar:(id:string)=>buscar(lista,id),ultimo:()=>ultimo,tipo:()=>tipoUltimo,chip:(e:string)=>chips.hijos.find((b:any)=>b.dataset.estado===e),boton:(t:RegExp)=>lista.botones().find((b:any)=>t.test(b.texto))};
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
  assert.match(r.lista.textContent,/^2 por aprobar/);assert.equal(r.buscar('ap-b-nombre').value,'Vaso térmico');   // el nombre ahora vive en el campo de la tarjeta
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

// #1097: tarjetas de «Por aprobar»
const SIN={...VASO,destino:'etiqueta',categoria:'belleza',id:'f',codigo:'ED-000200',nombre:'Sin precio aún',upc:'0099',precio:0,estado_analisis:'error',creado_en:'2026-12-12T07:00:00Z'};
const SISTEMA={...BLUSA,destino:'etiqueta',id:'g',codigo:'ED-000201',nombre:'Precio sugerido',categoria:'hogar',precio:9000,precio_sugerido:8000,precio_lista:15000,capturado_por:'otra@prueba.mx'};
const MANO={...BLUSA,destino:'etiqueta',id:'h',codigo:'ED-000202',nombre:'Precio a mano',categoria:'hogar',precio:5000,precio_sugerido:0};

test('#1097: origen del precio, lo que falta y los filtros combinados de «Por aprobar»',()=>{
  assert.deepEqual([SIN,SISTEMA,MANO,{...SISTEMA,estado_analisis:'pendiente'},{...MANO,precio:0}].map(origenPrecio),['sin','sistema','mano','sin','sin']);
  assert.equal(faltaParaAprobar({nombre:'',precio:''}),'Falta nombre y precio');
  assert.equal(faltaParaAprobar({nombre:' ',precio:'10'}),'Falta nombre');
  for(const malo of ['','0','abc','-5'])assert.equal(faltaParaAprobar({nombre:'x',precio:malo}),'Falta precio',malo);
  assert.equal(faltaParaAprobar({nombre:'x',precio:'12.50'}),'');
  const todo={piezas:[SIN,SISTEMA,MANO],sumas:[SUMA]},ids=(busca:string,f:any)=>{const r=filtrarPorAprobar(todo,busca,f);return [...r.piezas,...r.sumas].map((p:any)=>p.id);};
  assert.deepEqual(ids('',{origen:'sin'}),['f']);assert.deepEqual(ids('',{origen:'sistema'}),['g']);assert.deepEqual(ids('',{origen:'mano'}),['h']);
  assert.deepEqual(ids('',{origen:'todas'}),['f','g','h','s'],'#1106: «Todas» incluye las sumas');assert.deepEqual(ids('',{origen:'sumas'}),['s']);
  assert.deepEqual(ids('',{origen:'todas',categoria:'hogar'}),['g','h']);assert.deepEqual(ids('',{origen:'todas',quien:'otra@prueba.mx'}),['g']);
  assert.deepEqual(ids('',{origen:'todas',dia:'2026-12-11'}),['g','h'],'creado 01:48 UTC = día anterior en la tienda');assert.deepEqual(ids('',{origen:'todas',dia:'2026-12-12'}),['f']);
  assert.deepEqual(ids('',{origen:'sumas',dia:'2026-12-30'}),[],'los demás filtros también valen para las sumas');
  assert.deepEqual(ids('precio',{origen:'todas',categoria:'hogar'}),['g','h'],'búsqueda + filtros');assert.deepEqual(ids('sugerido',{origen:'mano'}),[]);
  assert.deepEqual(ids('',{}),['f','g','h','s'],'sin filtros no esconde nada');
});

test('#1097: gerencia ve lo por aprobar solo en «Por aprobar»: no sale ni cuenta en Por revisar, Hoy, Error ni Todas; las demás cuentas no cambian',async(t0)=>{
  const p=[{...SIN,por_aprobar:1},{...VASO,id:'e2',precio:0,estado_analisis:'error',por_aprobar:0},{...BLUSA,por_aprobar:1}],f={estado:'revisar',busca:'',dia:'',categoria:'',min:'',max:'',sesion:''};
  assert.deepEqual(filtrarRevision(p,f,new Map(),undefined,true).map((x:any)=>x.id),['e2']);
  assert.deepEqual(filtrarRevision(p,f).map((x:any)=>x.id),['f','e2'],'sin el parámetro nada cambia');
  for(const estado of ['hoy','error','todas'])assert.ok(!filtrarRevision(p,{...f,estado},new Map(),diaTienda(SIN.creado_en),true).some((x:any)=>x.por_aprobar),estado);
  assert.deepEqual(filtrarRevision(p,{...f,estado:'todas'}).map((x:any)=>x.id),['f','e2','a']);
  const bor=[{...SIN,por_aprobar:1},{...VASO,id:'e2',precio:0,estado_analisis:'error',por_aprobar:0},{...BLUSA,por_aprobar:1}];
  const r=await revisar(t0,{porAprobar:[SIN,BLUSA],borradores:bor});
  assert.equal(r.chip('revisar').texto,'Por revisar 1');assert.equal(r.chip('error').texto,'Error 1');assert.equal(r.chip('aprobar').texto,'Por aprobar · 3');
  r.chip('todas').accion();assert.doesNotMatch(r.lista.textContent,/Sin precio aún|Blusa/);assert.match(r.lista.textContent,/Vaso/);
  const c=await revisar(t0,{dueno:false,porAprobar:[SIN,BLUSA],borradores:bor});
  assert.equal(c.chip('revisar').texto,'Por revisar 2');   // los dos sin precio de la lista, tal como antes
});

test('#1097 #1106: «Por aprobar» abre en «Todas» (se ve lo mismo que cuenta el chip), filtra por origen con conteos y deja una tarjeta por pieza',async(t0)=>{
  const r=await revisar(t0,{porAprobar:[SIN,SISTEMA,MANO]});
  r.chip('aprobar').accion();
  const chip=(o:string)=>r.buscar(`aprobar-origen-${o}`);
  assert.deepEqual(['sin','sistema','mano','todas','sumas'].map(o=>chip(o).texto),['Sin precio · 1','Precio del sistema · 1','A mano · 1','Todas · 4','Sumas · 1']);
  assert.equal(chip('todas').atributos['aria-pressed'],'true');assert.match(r.lista.textContent,/^4 por aprobar/);assert.ok(r.buscar('ap-g-nombre'));assert.ok(r.boton(/^Aprobar suma$/));
  chip('sin').accion();assert.equal(chip('sin').atributos['aria-pressed'],'true');
  assert.match(r.lista.textContent,/^1 de 4 por aprobar/);assert.ok(r.buscar('ap-f-nombre'));assert.equal(r.buscar('ap-g-nombre'),undefined);
  const nombre=r.buscar('ap-f-nombre');assert.equal(nombre.value,'Sin precio aún');assert.equal(nombre.maxLength,120);assert.match(nombre.atributos['aria-label'],/ED-000200/);
  assert.match(r.lista.textContent,/▲ Sin precio/);assert.equal(r.buscar('ap-f-precio').inputMode,'decimal');
  chip('sistema').accion();assert.ok(r.buscar('ap-g-nombre'));assert.match(r.lista.textContent,/✓ Precio del sistema/);assert.match(r.lista.textContent,/Lista \$150/);
  chip('sumas').accion();assert.ok(r.boton(/^Aprobar suma$/));assert.equal(r.buscar('ap-g-nombre'),undefined);assert.match(r.lista.textContent,/^1 de 4 por aprobar/);
  chip('todas').accion();assert.match(r.lista.textContent,/^4 por aprobar/);assert.equal(r.buscar('ap-f-nombre')&&r.buscar('ap-g-nombre')&&r.buscar('ap-h-nombre')?1:0,1,'las tres piezas');assert.ok(r.boton(/^Aprobar suma$/),'y la suma');
  r.buscar('aprobar-categoria').value='hogar';r.buscar('aprobar-categoria').onchange();
  assert.match(r.lista.textContent,/^2 de 4 por aprobar/);assert.equal(r.buscar('ap-f-nombre'),undefined);
  assert.equal(r.buscar('aprobar-quien').tag,'select');   // hay dos quién capturó
  r.buscar('aprobar-dia').value='2026-12-30';r.buscar('aprobar-dia').onchange();
  assert.match(r.lista.textContent,/Nada en este filtro/);r.boton(/^Quitar filtros$/).accion();assert.match(r.lista.textContent,/^4 por aprobar/);assert.ok(r.buscar('ap-g-nombre'));
  // Con un solo quién capturó no hay selector.
  const t=await revisar(t0,{porAprobar:[SISTEMA,{...MANO,capturado_por:SISTEMA.capturado_por}]});t.chip('aprobar').accion();
  assert.equal(t.buscar('aprobar-origen-todas').atributos['aria-pressed'],'true');assert.equal(t.buscar('aprobar-quien'),undefined);
});

test('#1097: la tarjeta sin precio dice qué falta sin llamar al servidor; con precio guarda, aprueba, imprime y sigue con la siguiente sin recargar',async(t0)=>{
  const F2={...SIN,id:'f2',codigo:'ED-000203',nombre:'Otra sin precio',creado_en:'2026-12-12T07:01:00Z'};
  const r=await revisar(t0,{porAprobar:[SIN,F2],borradores:[{...SIN,por_aprobar:1},{...F2,por_aprobar:1}]});
  r.chip('aprobar').accion();
  const boton=r.buscar('ap-f-aprobar'),precio=r.buscar('ap-f-precio'),nombre=r.buscar('ap-f-nombre');
  assert.equal(boton.texto,'Falta precio');assert.equal(boton.atributos['aria-disabled'],'true');
  const antes=r.llamadas.length;await boton.accion();assert.equal(r.llamadas.length,antes,'no llama al servidor');assert.equal(r.ultimo(),'Falta precio');
  nombre.value='';nombre.oninput();assert.equal(boton.texto,'Falta nombre y precio');
  nombre.value='Lámpara de mesa';nombre.oninput();assert.equal(boton.texto,'Falta precio');
  precio.value='120';precio.oninput();assert.equal(boton.texto,'Aprobar e imprimir');assert.equal(boton.atributos['aria-disabled'],'false');
  const cargas=()=>r.llamadas.filter((l:any)=>l[0]==='/api/borradores'&&!l[2]).length,cargasAntes=cargas();
  // Lo escrito sobrevive a un repintado.
  r.chip('aprobar').accion();assert.equal(r.buscar('ap-f-nombre').value,'Lámpara de mesa');assert.equal(r.buscar('ap-f-precio').value,'120');
  await r.buscar('ap-f-precio').onkeydown({key:'Enter',preventDefault(){}});
  assert.deepEqual(r.llamadas.slice(antes).map((l:any)=>`${l[2]??'POST'} ${l[0]}`),['PATCH /api/borradores/f','POST /api/aprobaciones/piezas/f/aprobar']);
  const cuerpo=r.llamadas.find((l:any)=>l[2]==='PATCH')[1];assert.equal(cuerpo.nombre,'Lámpara de mesa');assert.equal(cuerpo.precio,12000);assert.equal(cuerpo.destino,'etiqueta');assert.equal('stock' in cuerpo,false);
  assert.equal(cargas(),cargasAntes,'no recarga las 2000');
  assert.equal(r.buscar('ap-f-nombre'),undefined);assert.ok(r.buscar('ap-f2-nombre'));assert.equal(r.eventos.at(-1),2,'la insignia de la pestaña se entera (una pieza y la suma)');
  assert.equal(Nodo.foco,r.buscar('ap-f2-precio'),'el cursor pasa al precio de la siguiente');assert.match(r.ultimo(),/^Aprobada/);assert.match(r.lista.textContent,/^2 por aprobar/);
  // Sin impresora en este aparato la etiqueta no salió: aviso (no verde) que dice dónde queda; la aprobación no se revierte.
  assert.equal(r.tipo(),'aviso');assert.match(r.ultimo(),/sale en la PC/);
});

test('#1097: si el PATCH falla se muestra el error y la tarjeta se queda; si aprobar falla lo guardado queda y reintentar solo aprueba',async(t0)=>{
  const fallos:Record<string,string>={PATCH:'Ya existe ED-000100 con ese UPC'};
  const r=await revisar(t0,{porAprobar:[SIN],borradores:[{...SIN,por_aprobar:1}],fallos});
  r.chip('aprobar').accion();
  const precio=r.buscar('ap-f-precio');precio.value='99';precio.oninput();
  await r.buscar('ap-f-aprobar').accion();
  assert.equal(r.ultimo(),'Ya existe ED-000100 con ese UPC');assert.ok(r.buscar('ap-f-nombre'));assert.equal(r.llamadas.some((l:any)=>String(l[0]).endsWith('/aprobar')),false);
  delete fallos.PATCH;fallos.aprobar='La pieza aún no está lista';
  await r.buscar('ap-f-aprobar').accion();
  assert.equal(r.ultimo(),'La pieza aún no está lista');assert.ok(r.buscar('ap-f-nombre'),'la tarjeta sigue');assert.equal(r.buscar('ap-f-aprobar').atributos['aria-busy'],'false');
  delete fallos.aprobar;const patches=()=>r.llamadas.filter((l:any)=>l[2]==='PATCH').length,previos=patches();
  await r.buscar('ap-f-aprobar').accion();
  assert.equal(previos,2,'se intentó dos veces antes: el fallido y el que pasó');assert.equal(patches(),previos,'ya quedó listo: reintentar solo aprueba');assert.equal(r.buscar('ap-f-nombre'),undefined);
});

test('#1097: una pieza listo se edita en la tarjeta (el PATCH lleva lo escrito); sin cambios solo se aprueba',async(t0)=>{
  const r=await revisar(t0,{porAprobar:[SISTEMA,MANO],borradores:[{...SISTEMA,por_aprobar:1},{...MANO,por_aprobar:1}]});
  r.chip('aprobar').accion();r.chip('aprobar').accion();r.buscar('aprobar-origen-todas').accion();
  const nombre=r.buscar('ap-g-nombre');nombre.value='Nombre corregido';nombre.oninput();
  await r.buscar('ap-g-aprobar').accion();
  const parche=r.llamadas.find((l:any)=>l[2]==='PATCH');assert.equal(parche[0],'/api/borradores/g');assert.equal(parche[1].nombre,'Nombre corregido');assert.equal(parche[1].precio,9000);
  await r.buscar('ap-h-aprobar').accion();
  assert.equal(r.llamadas.filter((l:any)=>l[2]==='PATCH').length,1,'una listo sin cambios no se guarda otra vez');
  assert.deepEqual(r.aprobadas,['/api/aprobaciones/piezas/g/aprobar','/api/aprobaciones/piezas/h/aprobar']);
});

test('#1097: en ropa los escalones llenan el precio; descartar quita la tarjeta sin recargar; escanear lleva a «Por aprobar» aunque haya un filtro',async(t0)=>{
  const ROPA={...SIN,id:'r',codigo:'ED-000300',nombre:'Playera',categoria:'ropa',talla:'M'};
  const r=await revisar(t0,{porAprobar:[ROPA,SIN],borradores:[{...ROPA,por_aprobar:1},{...SIN,por_aprobar:1}]});
  r.chip('aprobar').accion();
  const escalon=r.lista.botones().find((b:any)=>b.texto==='$200'&&/Precio 200/.test(b.atributos['aria-label']));
  assert.ok(escalon);escalon.accion();assert.equal(r.buscar('ap-r-precio').value,'200');assert.equal(escalon.atributos['aria-pressed'],'true');assert.equal(r.buscar('ap-r-aprobar').texto,'Aprobar e imprimir');
  assert.equal(r.buscar('ap-f-aprobar').texto,'Falta precio','otra tarjeta no se toca');
  await r.lista.botones().filter((b:any)=>b.texto==='Descartar')[0].accion();
  assert.equal(r.llamadas.at(-1)[2],'DELETE');assert.equal(r.buscar('ap-r-nombre'),undefined);assert.equal(r.eventos.at(-1),2);
  // Con el filtro en «Sin precio», escanear una que no entra ahí la muestra de todos modos.
  const s=await revisar(t0,{porAprobar:[SIN,MANO],borradores:[{...SIN,por_aprobar:1},{...MANO,por_aprobar:1}]});
  s.chip('aprobar').accion();s.buscar('aprobar-origen-sin').accion();assert.equal(s.buscar('ap-h-nombre'),undefined);
  await s.pantalla.leer('ED-000202');assert.ok(s.buscar('ap-h-nombre'));assert.match(s.lista.textContent,/^1 de 3 por aprobar/);
  s.chip('todas').accion();await s.pantalla.leer('ED-000202');assert.ok(s.buscar('ap-h-nombre'),'desde «Todas» también');assert.equal(s.abiertas.length,0);
});

test('#1097: lo guardado en la ficha completa llega a la tarjeta: al volver se relee la cola y, antes de aprobar, no se aprueba con datos viejos',async(t0)=>{
  assert.equal(distintaEnCola(SISTEMA,{...SISTEMA}),false);assert.equal(distintaEnCola(SISTEMA,{...SISTEMA,precio:1}),true);assert.equal(distintaEnCola(SISTEMA,{...SISTEMA,estado_analisis:'error'}),true);assert.equal(distintaEnCola(SISTEMA,undefined),true);
  const tic=()=>new Promise(r=>setTimeout(r,0));
  const server=[{...SIN},{...MANO}],r=await revisar(t0,{porAprobar:server,borradores:[{...SIN,por_aprobar:1},{...MANO,por_aprobar:1}]});
  r.chip('aprobar').accion();r.buscar('aprobar-origen-todas').accion();
  const ficha=(id:string)=>r.lista.botones().filter((b:any)=>b.texto==='Abrir ficha completa')[id==='f'?0:1];
  // La ficha guardó un precio: al cerrarla la tarjeta lo muestra y ya no es «sin precio».
  await ficha('f').accion();await tic();assert.deepEqual(r.abiertas,['f']);
  Object.assign(server[0],{estado_analisis:'listo',precio:7000,nombre:'Corregida en la ficha'});
  r.pantalla.cerrar();await tic();
  assert.equal(r.buscar('ap-f-precio').value,'70');assert.equal(r.buscar('ap-f-nombre').value,'Corregida en la ficha');assert.match(r.lista.textContent,/✎ Precio a mano/);
  // Con la ficha de otra todavía abierta (PC) y cambios nuevos, aprobar relee y avisa en vez de aprobar con datos viejos.
  await ficha('h').accion();await tic();
  server[1].precio=6000;
  await r.buscar('ap-h-aprobar').accion();
  assert.equal(r.tipo(),'aviso');assert.match(r.ultimo(),/cambió en la ficha/);assert.equal(r.aprobadas.length,0);assert.equal(r.buscar('ap-h-precio').value,'60');
  await r.buscar('ap-h-aprobar').accion();
  assert.deepEqual(r.aprobadas,['/api/aprobaciones/piezas/h/aprobar']);
});

const hallar=(n:any,f:(x:any)=>boolean):any=>f(n)?n:n.hijos?.map((h:any)=>hallar(h,f)).find(Boolean);

test('#1097: con la ficha completa al lado (PC), lo guardado en «Corregir datos» llega a la tarjeta y aprobar no regresa el valor viejo',async(t0)=>{
  const tic=()=>new Promise(r=>setTimeout(r,0));
  const r=await revisar(t0,{enPC:true,porAprobar:[SIN,SISTEMA],borradores:[{...SIN,por_aprobar:1},{...SISTEMA,por_aprobar:1}]});
  r.chip('aprobar').accion();r.buscar('aprobar-origen-todas').accion();
  await r.lista.botones().find((b:any)=>b.texto==='Abrir ficha completa').accion();await tic();assert.deepEqual(r.abiertas,['f']);
  const campo=hallar(r.derecha,(n:any)=>n.tag==='label'&&n.texto==='Precio de venta ($)').hijos[0];
  campo.value='80';campo.oninput();
  await hallar(r.derecha,(n:any)=>n.tag==='button'&&n.texto==='Guardar cambios').accion();await tic();
  assert.equal(r.buscar('ap-f-precio').value,'80','la tarjeta nace de lo guardado');assert.equal(r.buscar('ap-f-aprobar').texto,'Aprobar e imprimir');
  await r.buscar('ap-f-aprobar').accion();
  const parches=r.llamadas.filter((l:any)=>l[2]==='PATCH');
  assert.deepEqual(parches.map((l:any)=>l[1].precio),[8000],'solo el de la ficha: la tarjeta no regresa el precio viejo');
  assert.deepEqual(r.aprobadas,['/api/aprobaciones/piezas/f/aprobar']);
  // Defensa: si el guardado ocurre por otro camino (la ficha compartida) y esta tarjeta ya se pintó, no manda sus campos.
  const server=[{...SISTEMA},{...MANO}],s=await revisar(t0,{enPC:true,porAprobar:server,borradores:[{...SISTEMA,por_aprobar:1},{...MANO,por_aprobar:1}]});
  s.chip('aprobar').accion();s.buscar('aprobar-origen-todas').accion();
  await s.lista.botones().find((b:any)=>b.texto==='Abrir ficha completa').accion();await tic();
  await s.buscar('ap-h-aprobar').accion();   // repinta la lista y suelta lo «visto»: la ficha de g sigue abierta
  Object.assign(server[0],{precio:7000});
  await s.buscar('ap-g-aprobar').accion();
  assert.match(s.ultimo(),/cambió en la ficha/);assert.equal(s.buscar('ap-g-precio').value,'70');assert.equal(s.llamadas.filter((l:any)=>l[2]==='PATCH').length,0);
});

test('#1097: al terminar de aprobar el cursor vuelve al control de otra tarjeta donde se estaba escribiendo, al final del texto; si no, va al precio de la siguiente',async(t0)=>{
  const I={...MANO,id:'i',codigo:'ED-000203'};
  const r=await revisar(t0,{porAprobar:[SISTEMA,MANO,I],borradores:[{...SISTEMA,por_aprobar:1},{...MANO,por_aprobar:1},{...I,por_aprobar:1}]});
  r.chip('aprobar').accion();r.buscar('aprobar-origen-todas').accion();
  const precio=r.buscar('ap-h-precio');precio.value='150';precio.oninput();
  (globalThis as any).document.activeElement={id:'ap-h-precio'};Nodo.foco=null;
  await r.buscar('ap-g-aprobar').accion();
  assert.equal(Nodo.foco,r.buscar('ap-h-precio'));assert.deepEqual(r.buscar('ap-h-precio').sel,[3,3]);assert.equal(r.buscar('ap-h-precio').value,'150','lo escrito se conserva');
  // Sin cursor en otra tarjeta: al precio de la siguiente, también con el cursor al final.
  (globalThis as any).document.activeElement={id:'ap-h-aprobar'};
  await r.buscar('ap-h-aprobar').accion();
  assert.equal(Nodo.foco,r.buscar('ap-i-precio'));assert.deepEqual(r.buscar('ap-i-precio').sel,[2,2]);
});

test('#1097: los filtros secundarios van plegados en «Más filtros» y se abren solos si hay alguno activo',async(t0)=>{
  const r=await revisar(t0,{porAprobar:[SIN,SISTEMA,MANO]});r.chip('aprobar').accion();
  const resumen=()=>hallar(r.lista,(n:any)=>n.tag==='summary'&&/^Más filtros/.test(n.texto)),detalle=()=>hallar(r.lista,(n:any)=>n.tag==='details'&&n.hijos[0]?.texto?.startsWith('Más filtros'));
  assert.equal(resumen().texto,'Más filtros');assert.equal(detalle().open,false);
  r.buscar('aprobar-categoria').value='hogar';r.buscar('aprobar-categoria').onchange();
  assert.equal(resumen().texto,'Más filtros (1)');assert.equal(detalle().open,true);
  r.buscar('aprobar-categoria').value='';r.buscar('aprobar-categoria').onchange();
  assert.equal(resumen().texto,'Más filtros');
});

test('DAT-05 (#1161): una pieza vieja sin precio ni código sigue en Revisar aunque haya más de 2000 piezas más nuevas; el tope sigue para las etiquetadas',async()=>{
  const t=tienda();
  try{
    const alta=(cambios:Record<string,unknown>)=>{const id=crypto.randomUUID();const f={id,nombre:'Camisa',categoria:'ropa',estado_analisis:'listo',precio:7900,stock:1,semana_ingreso:'S41',creado_en:new Date().toISOString(),actualizado_en:new Date().toISOString(),...cambios};
      t.db.prepare(`insert into productos (${Object.keys(f).join(',')}) values (${Object.keys(f).map(()=>'?').join(',')})`).run(...Object.values(f) as never[]);return id;};
    const vieja=alta({precio:0,creado_en:'2026-09-20T18:00:00.000Z'});                 // «listo» sin precio ni código desde hace meses
    const sinCodigo=alta({creado_en:'2026-09-21T18:00:00.000Z'});                       // con precio, sin código
    const etiquetadaVieja=alta({codigo:'ED-900000',creado_en:'2026-09-22T18:00:00.000Z'});
    const descartada=alta({precio:0,estado_analisis:'descartado',creado_en:'2026-09-20T18:00:00.000Z'});
    for(let i=0;i<2001;i++)alta({codigo:`ED-${String(100000+i)}`,creado_en:new Date(Date.parse('2026-11-01T18:00:00.000Z')+i*1000).toISOString()});
    const ids=(await t.pedir('/api/borradores')).cuerpo.map((p:any)=>p.id);
    assert.ok(ids.includes(vieja)&&ids.includes(sinCodigo),'las que siguen sin código no desaparecen');
    assert.ok(!ids.includes(etiquetadaVieja),'el tope de 2000 sigue para las etiquetadas');
    assert.ok(!ids.includes(descartada),'una descartada no regresa');
    assert.equal(ids.length,2002);
    // Solo se ven: listarlas no cambia su estado.
    assert.equal((t.db.prepare('select estado_analisis as e from productos where id = ?').get(vieja) as {e:string}).e,'listo');
  }finally{t.db.close();}
});

test('DAT-05 (#1161): «Sin etiqueta» junta las listas sin código de más de 7 días; no las que esperan aprobación ni las recientes',()=>{
  const ahora=Date.parse('2026-12-18T18:00:00.000Z'),hace=(d:number)=>new Date(ahora-d*86400000).toISOString();
  const p=(o:Record<string,unknown>)=>({id:crypto.randomUUID(),nombre:'P',codigo:null,estado_analisis:'listo',precio:0,por_aprobar:0,creado_en:hace(10),...o});
  assert.equal(atorada(p({}),ahora),true);
  assert.equal(atorada(p({precio:5000}),ahora),true,'con precio pero sin código también');
  assert.equal(atorada(p({creado_en:hace(3)}),ahora),false);
  assert.equal(atorada(p({codigo:'ED-000009'}),ahora),false);
  assert.equal(atorada(p({estado_analisis:'pendiente'}),ahora),false);
  assert.equal(atorada(p({por_aprobar:1}),ahora),false);
  const lista=[p({}),p({creado_en:new Date().toISOString()}),p({codigo:'ED-1'})];
  assert.equal(filtrarRevision(lista,{estado:'atoradas',busca:'',dia:'',categoria:'',min:'',max:'',sesion:''}).length,1);
});
