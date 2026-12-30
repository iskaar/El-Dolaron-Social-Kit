import { CATEGORIAS } from './categorias.js';
import { ESTADOS, nombreEstado } from './estados.js';
import { agruparSesiones } from './sesiones.js';
import { cuerpoCorreccion, resolverRepetida, avisoReimpresion, aCentavos } from './ficha.js';
import { estadoEnvio } from './envio-etiquetas.js';
import { enlacePreciosML } from './precios-ml.js';
import { copiarParaMarketplace } from './compartir.js';
import { cerrarHoja, bloquear } from './inventario-ui.js';
import { filaSolicitud, precios, refrescarPrecios } from './inventario-precio.js';
import { normalizarUpc } from './upc.js';
import { esRopa, PRECIOS_ROPA } from './ropa.js';
import { etiqueteraLista, noImprime } from './etiquetera.js';

const normalizar = t => String(t||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim();
export const diaTienda = iso => new Date(iso).toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'});
/** DAT-05 (#1161): pieza «lista» que sigue sin etiqueta (sin precio o sin código) desde hace más de `DIAS_ATORADA` días: no se cobra con el escáner ni sale en el catálogo. */
export const DIAS_ATORADA=7;
export const atorada=(p,ahora=Date.now())=>p.estado_analisis==='listo'&&!p.codigo&&!p.por_aprobar&&Date.parse(p.creado_en)<ahora-DIAS_ATORADA*86400000;
/** `sinPorAprobar` (#1097): gerencia aprueba lo de entrenamiento en «Por aprobar», así que no sale también en estos filtros. */
export function filtrarRevision(piezas, filtro, sesionDe = new Map(), hoy = diaTienda(new Date()), sinPorAprobar = false) {
  return piezas.filter(p=>{
    if(sinPorAprobar&&p.por_aprobar)return false;
    if(filtro.estado==='revisar'&&p.estado_analisis==='listo'&&p.precio>0)return false;
    if(filtro.estado==='hoy'&&diaTienda(p.creado_en)!==hoy)return false;
    if(filtro.estado==='error'&&p.estado_analisis!=='error')return false;
    if(filtro.estado==='atoradas'&&!atorada(p))return false;   // DAT-05 (#1161)
    if(filtro.busca&&!normalizar([p.nombre,p.codigo,p.upc].join(' ')).includes(normalizar(filtro.busca)))return false;
    if(filtro.dia&&diaTienda(p.creado_en)!==filtro.dia)return false;
    if(filtro.categoria&&p.categoria!==filtro.categoria)return false;
    if(filtro.min!==''&&p.precio<Number(filtro.min)*100)return false;
    if(filtro.max!==''&&p.precio>Number(filtro.max)*100)return false;
    return !filtro.sesion||sesionDe.get(p.id)===filtro.sesion;
  });
}

/** ¿Lo leído o escrito es justo el código ED- (con o sin prefijo ni ceros) o el UPC de esta pieza? */
const esCodigo=(p,codigo)=>p.codigo?.toUpperCase()===codigo.toUpperCase()||Number(p.codigo?.slice(3))===Number(codigo)||!!(p.upc&&normalizarUpc(p.upc)===normalizarUpc(codigo));

/** #1093: lo «Por aprobar» que coincide con la barra o el lector. Un código exacto gana y el UPC solo cuenta completo: tras aprobar la «7728» no queda en su lugar otra pieza cuyo UPC lo contenga. */
export function filtrarAprobaciones({piezas,sumas},busca){
  if(!busca)return {piezas,sumas,exacta:false};
  const exacta=[...piezas,...sumas].some(p=>esCodigo(p,busca));
  const palabras=normalizar(busca).split(' '),coincide=p=>{if(exacta)return esCodigo(p,busca);const t=normalizar([p.nombre,p.marca,p.codigo].join(' '));return palabras.every(w=>t.includes(w));};
  return {piezas:piezas.filter(coincide),sumas:sumas.filter(coincide),exacta};
}

/** #1097: de dónde salió el precio de una pieza por aprobar: `sin` (el sistema no lo encontró), `sistema` (hay precio sugerido) o `mano`. */
export const origenPrecio=p=>p.estado_analisis!=='listo'||!(p.precio>0)?'sin':p.precio_sugerido>0?'sistema':'mano';

/** #1097: lo que le falta a la tarjeta para poder aprobarse ('' si nada). */
export function faltaParaAprobar(campos){
  const nombre=!String(campos.nombre??'').trim(),precio=!(aCentavos(campos.precio)>0);
  return nombre&&precio?'Falta nombre y precio':nombre?'Falta nombre':precio?'Falta precio':'';
}

/** #1097: «Por aprobar» = búsqueda (filtrarAprobaciones) + origen del precio + categoría + quién capturó + día de tienda. `todas` (#1106) trae piezas y sumas: lo que se ve cuadra con el chip; `sumas`, solo las sumas; los demás orígenes, solo piezas. */
export function filtrarPorAprobar(todo,busca,{origen,categoria,quien,dia}={}){
  const v=filtrarAprobaciones(todo,busca);
  const ok=p=>(!categoria||p.categoria===categoria)&&(!quien||p.capturado_por===quien)&&(!dia||diaTienda(p.creado_en)===dia);
  const todas=!origen||origen==='todas';
  return {piezas:origen==='sumas'?[]:v.piezas.filter(p=>ok(p)&&(todas||origenPrecio(p)===origen)),sumas:todas||origen==='sumas'?v.sumas.filter(ok):[],exacta:v.exacta};
}

/** #1097: ¿la pieza de la cola de aprobaciones ya no es la que mostraba la tarjeta (se guardó desde la ficha completa o ya salió)? */
export const distintaEnCola=(a,nueva)=>!nueva||['nombre','marca','talla','categoria','estado_fisico','precio','precio_lista','destino','stock','estado_analisis'].some(k=>a[k]!==nueva[k]);

/** Existencia que el usuario tocó (la caja pudo vender desde que se abrió el formulario); null si no. `stock_visto` es la que se mostró. */
export function existenciaNueva(p,campos){
  const visto=campos.stock_visto??String(p.stock),t=String(campos.stock??'').trim();
  if(campos.stock===undefined||t===visto)return null;
  const n=Number(t);
  return t!==''&&Number.isInteger(n)&&n>=0&&n<=999?{valor:n,esperado:Number(visto)}:{error:'La existencia debe ser un entero de 0 a 999.'};
}

/** En una pieza `listo` la ficha compartida ya edita nombre, marca, talla y precios; aquí solo quedan categoría, estado, destino y existencia (#469). */
export const ocultoEnListo=(p,k)=>p.estado_analisis==='listo'&&['nombre','marca','talla','precio_lista','precio'].includes(k);

/** El PATCH de revisión lleva stock solo si se tocó y la pieza no es `listo` (esa va por el ajuste auditado, ver guardar); solo Recalcular omite precio deliberadamente. */
export function cuerpoRevision(p, campos, dueno, recalcular=false) {
  const puedePrecio=dueno;   // #1061: solo gerencia cambia un precio; el resto lo sugiere con «Pedir cambio de precio»
  const destino=campos.destino||p.destino;
  const r=cuerpoCorreccion({...p,destino},campos,puedePrecio);
  if(r.error)return r;
  const e=existenciaNueva(p,campos);if(e?.error)return e;
  const cuerpo={...r.cuerpo,...(e&&p.estado_analisis!=='listo'?{stock:e.valor,stock_esperado:e.esperado}:{}),categoria:campos.categoria||p.categoria,estado_fisico:campos.estado_fisico||p.estado_fisico};
  // #708: solo cambió el grado y el precio sigue igual → cuerpoCorreccion ya omitió el precio (el servidor recalcula con la banda).
  if(recalcular){if(!dueno)return {error:'El precio lo cambia gerencia'};delete cuerpo.precio;}
  return {cuerpo};
}

export async function iniciar(ctx) {
  const {$,nodo,boton,mensaje,hoja,api,pesos,dueno,confirmar,ficha,resultado,pc}=ctx;
  const puedeEditar=dueno||ctx.identidad.usuario?.editar_inventario===true;
  const raiz=$('modo-revisar'),columnas=nodo('div',undefined,'columnas'),izquierda=nodo('div'),derecha=nodo('div');izquierda.id='revision-entrada';derecha.id='detalle-revisar';columnas.append(izquierda,derecha);raiz.replaceChildren(columnas);
  const chips=nodo('div',undefined,'chips filtros-estado'),controles=nodo('div',undefined,'acciones barra-lista'),placeholder=nodo('p','Elige una pieza de la lista','vacio solo-pc'),activos=nodo('div',undefined,'chips'),lista=nodo('ul',undefined,'lista'),barra=nodo('div',undefined,'acciones-fijas'),nota=nodo('p',undefined,'ayuda');
  derecha.append(placeholder);
  let aprobaciones={piezas:[],sumas:[]};   // #1075: lo capturado en entrenamiento que gerencia aún no aprueba
  let piezas=[],visibles=[],familias=[],montos=[],sesiones,abierta=null,generacion=0,ocupada=false,temporizador;
  let repetidas = new Map(), siguienteRepetidas = null, cargandoRepetidas = false;
  const seleccion=new Set(),borradores=new Map();
  const filtro={estado:'revisar',busca:'',dia:'',categoria:'',min:'',max:'',sesion:''};
  // #1097 «Por aprobar»: filtros propios, lo escrito en cada tarjeta (como `borradores`), tarjetas en trámite y dónde seguir tras repintar ({y:scroll, foco:índice de tarjeta|id}).
  const fa={origen:'todas',categoria:'',quien:'',dia:''},aprobCampos=new Map(),ocupadasAp=new Set(),sincros=new Map(),fichasVistas=new Set(),controlesAp=new Map();let entradasPrecio=[],reponer=null,filtrosAbiertos=false;
  const cola=()=>dueno?piezas.filter(p=>!p.por_aprobar):piezas;   // #1097: gerencia aprueba lo de entrenamiento solo en «Por aprobar»
  const estadoTexto=p=>p.estado_analisis==='error'?'■ Con error':p.estado_analisis==='pendiente'?'⏳ Analizando':p.precio<=0?'▲ Sin precio':'✓ Lista';
  const normalizarNombre=p=>normalizar(p.nombre);
  const gemela=p=>piezas.find(o=>o.id!==p.id&&o.estado_fisico===p.estado_fisico&&o.estado_analisis==='listo'&&normalizarNombre(o)===normalizarNombre(p)&&!(p.codigo&&o.codigo));
  for(const [v,t]of [...(dueno?[['aprobar','Por aprobar'],['precios','Precios por revisar']]:[]),['revisar','Por revisar'],['hoy','Hoy'],['error','Error'],['atoradas','Sin etiqueta'],['todas','Todas']]){const b=boton(t,()=>{filtro.estado=v;pintar();});b.dataset.estado=v;chips.append(b);}
  if(puedeEditar){const b=boton('Repetidas · 0',()=>{filtro.estado='repetidas';abierta=null;ficha.cerrar();document.body.classList.remove('con-ficha');pintar();b.scrollIntoView({block:'nearest',inline:'nearest'});});b.dataset.estado='repetidas';chips.append(b);}
  const botonFiltros=boton('Filtros',filtros),guardarTodo=boton('Guardar todo',()=>masiva('guardar',visibles),'guardar-todo'),mas=boton('⋯',()=>{
    const c=nodo('div',undefined,'formulario'),errores=cola().filter(p=>p.estado_analisis==='error');
    c.append(boton('Actualizar',()=>{cerrarHoja();return cargar();}));
    if(puedeEditar){const r=boton(`Reintentar con error (${errores.length})`,()=>{cerrarHoja();return masiva('analizar',errores);});bloquear(r,errores.length?'':'Sin piezas con error');c.append(r);}
    hoja('Más acciones',c);});
  mas.setAttribute('aria-label','Más acciones');guardarTodo.hidden=true;
  controles.append(botonFiltros);
  if(puedeEditar)controles.append(guardarTodo);
  else controles.append(boton('Solo consulta',()=>hoja('Solo consulta',nodo('p','Tu cuenta no puede editar. Pídelo a gerencia.')),'solo-consulta'));
  controles.append(mas);
  izquierda.append(chips,controles,activos,nota,lista,barra);
  const quitarBusqueda=()=>{filtro.busca='';$('consulta').value='';pintar();},abrirEnBuscar=async codigo=>{await ctx.cambiarModo('buscar');$('consulta').value=codigo;$('busqueda').requestSubmit();};
  const vacio=(texto,accion)=>{const li=nodo('li',undefined,'vacio');li.append(nodo('p',texto));if(accion)li.append(accion);return li;};
  async function cargar(){
    if(!navigator.onLine){placeholder.hidden=true;lista.replaceChildren(vacio('Este modo necesita red',boton('Ir a Capturar',()=>ctx.cambiarModo('capturar'))));mensaje('Este modo necesita red','aviso');return;}
    const turno=++generacion;mensaje('Cargando piezas…');
    const avisos=dueno?Promise.all([refrescarPrecios().catch(()=>{}),api('/api/aprobaciones').then(a=>{aprobaciones=a;document.dispatchEvent(new CustomEvent('aprobaciones',{detail:a.conteo}));}).catch(()=>{})]):null;
    try{const [datos,grupos]=await Promise.all([api('/api/borradores'),puedeEditar?api('/api/piezas/repetidas').catch(()=>null):null]);await avisos;if(turno!==generacion)return;piezas=datos.reverse();repetidas=new Map();siguienteRepetidas=grupos?.siguiente||null;if(grupos)agregarRepetidas(grupos.grupos);sesiones=agruparSesiones(piezas);for(const id of seleccion)if(!piezas.some(p=>p.id===id))seleccion.delete(id);pintar();}
    catch(e){if(turno!==generacion)return;mensaje(e.message,'error');placeholder.hidden=true;lista.replaceChildren(vacio('Sin conexión',boton('Reintentar',cargar,'primario')));}
  }
  function pintar(){
    visibles=filtrarRevision(piezas,filtro,sesiones?.porPieza,undefined,dueno);
    const pendientes=cola().filter(p=>p.estado_analisis!=='listo'||p.precio<=0).length,errores=cola().filter(p=>p.estado_analisis==='error').length;
    etiquetasFiltro(pendientes,errores);
    controles.hidden=activos.hidden=filtro.estado==='precios'||filtro.estado==='aprobar';
    botonFiltros.hidden=filtro.estado==='repetidas';
    if(filtro.estado==='precios')return pintarPrecios();
    if(filtro.estado==='aprobar'){if(fichasVistas.size){const r=reponer;void refrescarAprobar().then(()=>{if(filtro.estado==='aprobar'){reponer=r&&{...r,y:globalThis.scrollY};pintar();}},()=>{});}return pintarAprobar();}
    if(filtro.estado==='repetidas'){pintarRepetidas();return;}
    const nFiltros=['dia','categoria','min','max','sesion'].filter(k=>filtro[k]).length;botonFiltros.textContent=nFiltros?`Filtros (${nFiltros})`:'Filtros';guardarTodo.hidden=!visibles.length;
    nota.hidden=piezas.length<2000;nota.textContent='Mostrando las 2000 más recientes y todas las que siguen sin etiqueta';
    activos.replaceChildren();for(const[k,t]of [['busca','Búsqueda'],['dia','Día'],['categoria','Categoría'],['min','Desde'],['max','Hasta'],['sesion','Sesión']])if(filtro[k])activos.append(boton(`${t}: ${filtro[k]} ✕`,()=>{filtro[k]='';pintar();}));
    lista.replaceChildren();
    if(puedeEditar&&visibles.length){const li=nodo('li'),l=nodo('label',undefined,'casilla'),c=nodo('input');c.type='checkbox';c.checked=visibles.every(p=>seleccion.has(p.id));c.indeterminate=!c.checked&&visibles.some(p=>seleccion.has(p.id));c.onchange=()=>{for(const p of visibles)c.checked?seleccion.add(p.id):seleccion.delete(p.id);pintar();};l.append(c,nodo('span',`Todas (${visibles.length})`));li.append(l);lista.append(li);}
    for(const p of visibles){const li=resultado(p,()=>abrir(p));li.className='fila-revision';
      if(puedeEditar){const l=nodo('label',undefined,'casilla'),c=nodo('input');c.type='checkbox';c.setAttribute('aria-label',`Elegir ${p.nombre||'pieza'}`);c.checked=seleccion.has(p.id);c.onchange=()=>{c.checked?seleccion.add(p.id):seleccion.delete(p.id);pintarBarra();};l.append(c);li.prepend(l);}
      li.append(nodo('small',`${estadoTexto(p)}${esRopa(p)?'':` · ${nombreEstado(p.estado_fisico)}`}`));
      if(puedeEditar){if(p.estado_analisis==='error')li.append(boton('Reintentar',()=>accion(p,'analizar')));else if(gemela(p))li.append(boton('Sumar a la existente',()=>fusionar(p,gemela(p))));}
      lista.append(li);
    }
    if(!visibles.length){const todoAlDia=filtro.estado==='revisar'&&!filtro.busca;lista.append(vacio(todoAlDia?'✓ Todo revisado':!piezas.length?'Aún no hay piezas':'Sin resultados',todoAlDia?boton('Ver todas',()=>{filtro.estado='todas';pintar();}):null));}
    pintarBarra();estadoLista();placeholder.hidden=!visibles.length;
    if(pc()&&!abierta&&visibles[0]){const primera=visibles[0];void abrir(primera).then(()=>{if(abierta===primera)estadoLista();},e=>mensaje(e.message,'error'));}
  }
  function etiquetasFiltro(pendientes=cola().filter(p=>p.estado_analisis!=='listo'||p.precio<=0).length,errores=cola().filter(p=>p.estado_analisis==='error').length){
    for(const b of chips.children){b.setAttribute('aria-pressed',String(b.dataset.estado===filtro.estado));b.textContent=({aprobar:`Por aprobar · ${aprobaciones.piezas.length+aprobaciones.sumas.length}`,precios:`Precios por revisar · ${precios.n}`,revisar:`Por revisar ${pendientes}`,hoy:'Hoy',error:`Error ${errores}`,atoradas:`Sin etiqueta +${DIAS_ATORADA} días · ${cola().filter(p=>atorada(p)).length}`,todas:'Todas',repetidas:`Repetidas · ${repetidas.size}${siguienteRepetidas?'+':''}`})[b.dataset.estado];}
    const atoradasChip=chips.querySelector('[data-estado=atoradas]'),nAtoradas=cola().filter(p=>atorada(p)).length;   // DAT-05 (#1161): solo se ve si hay alguna (o está elegida)
    if(atoradasChip){atoradasChip.hidden=!nAtoradas&&filtro.estado!=='atoradas';atoradasChip.classList.toggle('con-pendientes',nAtoradas>0&&filtro.estado!=='atoradas');}
    chips.querySelector('[data-estado=precios]')?.classList.toggle('con-pendientes',precios.n>0&&filtro.estado!=='precios');
    chips.querySelector('[data-estado=aprobar]')?.classList.toggle('con-pendientes',aprobaciones.conteo>0&&filtro.estado!=='aprobar');
    // En el celular el filtro elegido puede quedar fuera de la fila: se corre solo de lado, la página no se mueve.
    if(chips.dataset.visto!==filtro.estado){chips.dataset.visto=filtro.estado;const b=[...chips.children].find(b=>b.dataset.estado===filtro.estado);if(b)chips.scrollLeft=b.offsetLeft-chips.offsetLeft-16;}
  }
  // Solicitudes de precio (#451): el dueño decide aquí mismo; la fila se queda con «✓ Ahora $X» hasta recargar.
  function pintarPrecios(){
    lista.replaceChildren();placeholder.hidden=true;barra.hidden=true;nota.hidden=true;
    const n=precios.lista.length;
    const encabezado=nodo('li',undefined,'acciones');cuentaPrecios=nodo('b');encabezado.append(cuentaPrecios,boton('Actualizar',cargar));lista.append(encabezado);textoCuenta();
    for(const s of precios.lista){const li=nodo('li',undefined,'fila-precio');li.append(filaSolicitud(ctx,s,{alAbrir:()=>verPieza(s),alResolver:r=>{const p=piezas.find(o=>o.id===s.producto_id);if(p&&r.precio)p.precio=r.precio;}}));lista.append(li);}
    if(!n)lista.append(vacio('✓ Sin precios por revisar',boton('Ver por revisar',()=>{filtro.estado='revisar';pintar();})));
    mensaje(n?`${n} ${n===1?'precio por revisar':'precios por revisar'}`:'Sin precios por revisar');
  }
  // Entrenamiento (#1075, #1097): gerencia corrige y aprueba en la misma tarjeta (la etiqueta sale por el camino normal), descarta o deshace una suma.
  const quien=c=>String(c||'').split('@')[0];
  const ORIGENES=[['sin','Sin precio'],['sistema','Precio del sistema'],['mano','A mano'],['todas','Todas'],['sumas','Sumas']];
  const PILDORA={sin:'▲ Sin precio',sistema:'✓ Precio del sistema',mano:'✎ Precio a mano'};
  function pintarAprobar(){
    const activoId=String(document.activeElement?.id||'');   // dónde estaba el cursor: la impresión tarda y gerencia puede estar ya escribiendo en otra tarjeta
    lista.replaceChildren();placeholder.hidden=true;barra.hidden=true;nota.hidden=true;entradasPrecio=[];sincros.clear();controlesAp.clear();
    const quienes=[...new Set(aprobaciones.piezas.map(p=>p.capturado_por))];if(fa.quien&&!quienes.includes(fa.quien))fa.quien='';
    const total=aprobaciones.piezas.length+aprobaciones.sumas.length,base=filtrarAprobaciones(aprobaciones,filtro.busca),vistas=filtrarPorAprobar(aprobaciones,filtro.busca,fa),n=vistas.piezas.length+vistas.sumas.length;
    const filtrando=filtro.busca||fa.categoria||fa.quien||fa.dia||fa.origen!=='todas';
    const cuenta=!total?'Nada por aprobar':filtrando?`${n} de ${total} por aprobar`:`${total} por aprobar`;
    const encabezado=nodo('li',undefined,'acciones');encabezado.append(nodo('b',cuenta),boton('Actualizar',cargar));if(filtro.busca)encabezado.append(boton(`Búsqueda: ${filtro.busca} ✕`,quitarBusqueda));lista.append(encabezado);
    if(total){
      const todas=filtrarPorAprobar(aprobaciones,filtro.busca,{...fa,origen:'todas'}),contar=o=>o==='sumas'?todas.sumas.length:o==='todas'?todas.piezas.length+todas.sumas.length:todas.piezas.filter(p=>origenPrecio(p)===o).length;
      const origenes=nodo('li',undefined,'origenes-aprobar'),chipsOrigen=nodo('div',undefined,'chips');
      for(const[o,t]of ORIGENES){const b=boton(`${t} · ${contar(o)}`,()=>{fa.origen=o;reponer={foco:b.id};pintar();});b.id=`aprobar-origen-${o}`;b.setAttribute('aria-pressed',String(fa.origen===o));chipsOrigen.append(b);}
      origenes.append(chipsOrigen);lista.append(origenes);
      const filtros=nodo('div',undefined,'filtros-aprobar'),activos=['categoria','quien','dia'].filter(k=>fa[k]).length,mas=nodo('details',undefined,'mas-filtros'),resumen=nodo('summary',activos?`Más filtros (${activos})`:'Más filtros'),envoltura=nodo('li');
      mas.open=activos>0||filtrosAbiertos;mas.ontoggle=()=>{filtrosAbiertos=mas.open;};
      const selector=(clave,titulo,todas,opciones)=>{const l=nodo('label',titulo),sel=nodo('select'),t=nodo('option',todas);sel.id=`aprobar-${clave}`;t.value='';sel.append(t);for(const[v,x]of opciones){const o=nodo('option',x);o.value=v;sel.append(o);}sel.value=fa[clave];sel.onchange=()=>{fa[clave]=sel.value;reponer={foco:sel.id};pintar();};l.append(sel);return l;};
      filtros.append(selector('categoria','Categoría','Todas',CATEGORIAS));
      if(quienes.length>1)filtros.append(selector('quien','Quién capturó','Todos',quienes.map(c=>[c,quien(c)])));
      const ld=nodo('label','Día'),dia=nodo('input');dia.type='date';dia.id='aprobar-dia';dia.value=fa.dia;dia.onchange=()=>{fa.dia=dia.value;reponer={foco:dia.id};pintar();};ld.append(dia);filtros.append(ld);
      mas.append(resumen,filtros);envoltura.append(mas);lista.append(envoltura);
    }
    const llamar=async(ruta,ok)=>{try{await api(ruta,{});}catch(e){return mensaje(e.message,'error');}await cargar();mensaje(ok,'ok');};
    vistas.piezas.forEach((a,i)=>lista.append(tarjetaAprobar(a,i)));
    for(const a of vistas.sumas){
      const li=nodo('li',undefined,'fila-precio');
      li.append(nodo('p',`+${a.copias} a ${a.codigo||a.nombre} · ${a.nombre||''}${a.talla?` · talla ${a.talla}`:''} · hay ${a.stock} · ${quien(a.capturado_por)}`),
        boton('Aprobar suma',()=>llamar(`/api/aprobaciones/sumas/${a.id}/aprobar`,'Suma aprobada · sus etiquetas ya pueden imprimirse'),'primario'),
        boton('Deshacer suma',async()=>{if(await confirmar(`Quitar las ${a.copias} piezas sumadas a ${a.codigo||a.nombre}`))await llamar(`/api/aprobaciones/sumas/${a.id}/deshacer`,'Suma deshecha');}));
      lista.append(li);
    }
    if(!total)lista.append(vacio('✓ Nada por aprobar',boton('Ver por revisar',()=>{filtro.estado='revisar';pintar();})));
    else if(!base.piezas.length&&!base.sumas.length)lista.append(vacio(`«${filtro.busca}» no está por aprobar`,boton('Abrir en Buscar',()=>abrirEnBuscar(filtro.busca))));
    else if(!n)lista.append(vacio('Nada en este filtro',boton('Quitar filtros',()=>{Object.assign(fa,{origen:'todas',categoria:'',quien:'',dia:''});pintar();})));
    mensaje(cuenta);
    const r=reponer;reponer=null;
    if(typeof r?.y==='number')globalThis.scrollTo?.(0,r.y);
    // Foco: el mismo control de otra tarjeta si el cursor estaba ahí (con el cursor al final, no delante de lo escrito); si no, el precio de la siguiente.
    if(typeof r?.foco==='string')enfocar($(r.foco));
    else if(controlesAp.has(activoId))enfocar(controlesAp.get(activoId));
    else if(typeof r?.foco==='number')enfocar(entradasPrecio[Math.min(r.foco,entradasPrecio.length-1)]);
  }
  const enfocar=e=>{if(!e)return;e.focus({preventScroll:true});try{const n=String(e.value??'').length;e.setSelectionRange(n,n);}catch{/* select, fecha: sin cursor */}};
  // «Aprobar e imprimir»: tras aprobar, el camino normal de impresión (reclamo incluido, así no repite lo de la automática). Sin impresora aquí queda para la PC o la lista Imprimir.
  // Devuelve el texto y su tipo: solo «ok» si la etiqueta salió de este aparato; si no, «aviso» con dónde queda (la aprobación no se revierte).
  const imprimirAprobada=async a=>{
    if(noImprime())return {texto:'Aprobada · la etiqueta sale en la PC',tipo:'aviso'};
    if(!etiqueteraLista())return {texto:'Aprobada · sin impresora conectada: la etiqueta sale en la PC o desde Imprimir',tipo:'aviso'};
    const salio=await ctx.imprimir([a.id],new Map([[a.id,Math.max(1,a.stock)]]),{reimprimir:false});
    return salio?{texto:`Aprobada · etiqueta enviada${a.codigo?` · ${a.codigo}`:''}`,tipo:'ok'}:{texto:'Aprobada · falta etiqueta: sale en la PC o desde Imprimir',tipo:'aviso'};
  };
  /** Relee la cola (barata; lo caro es /api/borradores) tras abrir una ficha completa: ahí se pudo guardar lo que esta lista aún muestra viejo. */
  async function refrescarAprobar(){
    const ids=[...fichasVistas];fichasVistas.clear();
    aprobaciones=await api('/api/aprobaciones');for(const id of ids)aprobCampos.delete(id);
    document.dispatchEvent(new CustomEvent('aprobaciones',{detail:aprobaciones.conteo}));
  }
  /** La pieza ya no espera aprobación (aprobada o descartada): sale de la lista sin recargar las 2000 y la insignia de la pestaña se entera. */
  function quitarAprobada(id){
    if(!aprobaciones.piezas.some(p=>p.id===id))return;
    const quedan=aprobaciones.piezas.filter(p=>p.id!==id);aprobaciones={...aprobaciones,piezas:quedan,conteo:quedan.length+aprobaciones.sumas.length};aprobCampos.delete(id);
    document.dispatchEvent(new CustomEvent('aprobaciones',{detail:aprobaciones.conteo}));
  }
  const CAMPOS_TARJETA=['nombre','marca','talla','categoria','estado_fisico','precio','precio_lista'];
  /** Guarda lo editado (si la pieza no estaba `listo` o algo cambió), aprueba e imprime. Si aprobar falla, lo guardado queda y reintentar aprueba. */
  async function aprobarTarjeta(a,campos,indice){
    const p=piezas.find(o=>o.id===a.id)??a,d=desdePieza(a);
    if(a.estado_analisis!=='listo'||CAMPOS_TARJETA.some(k=>campos[k]!==d[k]))await guardar(p,campos,false,true);
    await api(`/api/aprobaciones/piezas/${a.id}/aprobar`,{});
    let r;try{r=await imprimirAprobada(a);}catch{r={texto:'Aprobada · falta etiqueta: sale en la PC o desde Imprimir',tipo:'aviso'};}
    p.por_aprobar=p.por_revisar=0;quitarAprobada(a.id);cerrarAbierta(a.id);
    reponer={y:globalThis.scrollY,foco:indice};pintar();reponer=null;mensaje(r.texto,r.tipo);
  }
  function tarjetaAprobar(a,indice){
    const campos=aprobCampos.get(a.id)??{...desdePieza(a),precio:a.precio>0?String(a.precio/100):''},que=a.codigo||a.nombre||'pieza sin nombre';
    const pintada={...a},li=nodo('li',undefined,'tarjeta-aprobar'),cabeza=nodo('div',undefined,'ta-cabeza'),foto=nodo('span','Sin foto','mini-foto');
    if(a.tiene_foto){const img=nodo('img');img.alt='';img.loading='lazy';img.src=`/api/foto/${a.id}`;img.onerror=()=>{foto.textContent='Sin foto';};foto.replaceChildren(img);}
    const control=(k,t,e)=>{e.id=`ap-${a.id}-${k}`;controlesAp.set(e.id,e);e.setAttribute('aria-label',`${t} · ${que}`);e.value=campos[k]??'';e.oninput=e.onchange=()=>{campos[k]=e.value;aprobCampos.set(a.id,campos);sincronizar();};return e;};
    const texto=(k,t,max)=>{const e=nodo('input');e.maxLength=max;return control(k,t,e);};
    const opciones=(k,t,pares)=>{const e=nodo('select');for(const[v,x]of pares){const o=nodo('option',x);o.value=v;e.append(o);}return control(k,t,e);};
    const nombre=texto('nombre','Nombre',120);nombre.className='ta-nombre';
    const cuando=new Date(a.creado_en).toLocaleString('es-MX',{timeZone:'America/Mexico_City',...(diaTienda(a.creado_en)===diaTienda(new Date())?{}:{day:'2-digit',month:'2-digit'}),hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).replace(', ',' ');
    const datos=nodo('small',[a.codigo,a.talla&&`talla ${a.talla}`,CATEGORIAS.find(([c])=>c===a.categoria)?.[1],`${a.stock} pz`,quien(a.capturado_por),cuando].filter(Boolean).join(' · '),'ta-datos');
    const origen=origenPrecio(a),pildora=nodo('span',PILDORA[origen],'pildora');pildora.dataset.origen=origen;
    const fila=nodo('div',undefined,'ta-origen');fila.append(pildora);if(a.precio_lista>0)fila.append(nodo('span',`Lista ${pesos(a.precio_lista)}`,'ta-lista'));
    cabeza.append(foto,nombre,fila,datos);
    const precio=nodo('input');precio.type='text';precio.inputMode='decimal';precio.maxLength=10;control('precio','Precio de venta',precio);
    const escalones=nodo('div',undefined,'ta-escalones'),botonesEscalon=PRECIOS_ROPA.map(v=>{const b=boton(`$${v/100}`,()=>{precio.value=campos.precio=String(v/100);aprobCampos.set(a.id,campos);sincronizar();});b.setAttribute('aria-label',`Precio ${v/100} pesos · ${que}`);return [b,v];});
    escalones.append(...botonesEscalon.map(([b])=>b));
    const campoPrecio=nodo('div',undefined,'campo-precio');campoPrecio.append(nodo('span','$'),precio);
    const ejecutar=async()=>{
      const falta=faltaParaAprobar(campos);if(falta)return mensaje(falta,'aviso');
      if(ocupadasAp.has(a.id))return;
      ocupadasAp.add(a.id);sincronizar();
      try{
        // Si se abrió la ficha completa, lo guardado allí no llega a esta tarjeta: se relee y, si cambió, se muestra antes de aprobar con datos viejos.
        let vigente=a;
        // Se compara con lo que esta tarjeta pintó (`pintada`), no con `a`: un guardado externo ya pudo sincronizar `a` y entonces `campos` serían los viejos.
        if(fichasVistas.has(a.id)||abierta?.id===a.id){
          await refrescarAprobar();vigente=aprobaciones.piezas.find(o=>o.id===a.id);
          if(distintaEnCola(pintada,vigente)){aprobCampos.delete(a.id);reponer={y:globalThis.scrollY,foco:indice};pintar();return mensaje('La pieza cambió en la ficha: revisa la tarjeta y aprueba de nuevo','aviso');}
        }
        await aprobarTarjeta(vigente,campos,indice);}catch(e){mensaje(e.message,'error');}
      finally{ocupadasAp.delete(a.id);sincros.get(a.id)?.();}
    };
    const principal=boton('Aprobar e imprimir',ejecutar,'primario');principal.id=`ap-${a.id}-aprobar`;principal.setAttribute('aria-label',`Aprobar e imprimir · ${que}`);
    precio.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();return ejecutar();}};
    const cobro=nodo('div',undefined,'ta-cobro');cobro.append(campoPrecio,principal);
    const mas=nodo('details',undefined,'ta-mas'),formulario=nodo('div',undefined,'formulario');mas.append(nodo('summary','Más datos'),formulario);
    const etiquetado=(t,e)=>{const l=nodo('label',t);l.append(e);return l;};
    const grado=etiquetado('Grado',opciones('estado_fisico','Grado',ESTADOS)),talla=texto('talla','Talla',30);talla.setAttribute('list','tallas');
    const ml=nodo('a','Ver precios en Mercado Libre');ml.target='_blank';ml.rel='noopener noreferrer';
    formulario.append(etiquetado('Marca',texto('marca','Marca',60)),etiquetado('Talla',talla),etiquetado('Categoría',opciones('categoria','Categoría',CATEGORIAS)),grado,etiquetado('Precio de lista ($)',texto('precio_lista','Precio de lista',12)),ml,
      boton('Abrir ficha completa',()=>verPieza({producto_id:a.id,codigo:a.codigo,nombre:a.nombre})),
      boton('Descartar',async()=>{reponer={y:globalThis.scrollY,foco:indice};try{await accion(a,'descartar');}finally{reponer=null;}},'peligro'));
    // Solo esta tarjeta cambia mientras se escribe: repintar la lista le quitaría el foco al campo.
    function sincronizar(){
      const falta=faltaParaAprobar(campos),ocupada=ocupadasAp.has(a.id),centavos=aCentavos(campos.precio),ropa=esRopa(campos),href=enlacePreciosML(campos.nombre,campos.marca);
      principal.textContent=ocupada?'Aprobando…':falta||'Aprobar e imprimir';bloquear(principal,ocupada?'Espera: se está aprobando':falta);principal.setAttribute('aria-busy',String(ocupada));
      for(const[b,v]of botonesEscalon)b.setAttribute('aria-pressed',String(centavos===v));
      escalones.hidden=!ropa;grado.hidden=ropa;ml.hidden=!href;if(href)ml.href=href;
    }
    sincros.set(a.id,sincronizar);sincronizar();entradasPrecio.push(precio);
    li.append(cabeza,escalones,cobro,mas);
    return li;
  }
  let cuentaPrecios;
  const textoCuenta=()=>{if(cuentaPrecios?.isConnected)cuentaPrecios.textContent=precios.n?`${precios.n} ${precios.n===1?'precio por revisar':'precios por revisar'}`:'Nadie ha pedido cambios';};
  // La ficha de Revisar; si la pieza no está en la cola cargada, la ficha de Buscar con el mismo flujo del lector.
  async function verPieza(s){const p=piezas.find(o=>o.id===s.producto_id);if(p)return abrir(p);await ctx.cambiarModo('buscar');$('consulta').value=s.codigo||s.nombre;$('busqueda').requestSubmit();}
  document.addEventListener('precios',()=>{etiquetasFiltro();textoCuenta();});
  function agregarRepetidas(grupos){
    for(const g of grupos){const key=`${g.upc}~${g.estado_fisico}~${g.talla??''}`,previo=repetidas.get(key);if(previo){for(const p of g.piezas)if(!previo.piezas.some(o=>o.id===p.id))previo.piezas.push(p);}else repetidas.set(key,g);}
  }
  async function cargarMasRepetidas(){
    if(cargandoRepetidas||!siguienteRepetidas)return;
    cargandoRepetidas=true;const turno=generacion;
    try{const d=await api('/api/piezas/repetidas?'+new URLSearchParams({cursor:siguienteRepetidas}));if(turno!==generacion)return;agregarRepetidas(d.grupos);siguienteRepetidas=d.siguiente;pintar();}
    finally{cargandoRepetidas=false;}
  }
  function pintarRepetidas(){
    visibles=[];guardarTodo.hidden=true;activos.replaceChildren();barra.hidden=true;placeholder.hidden=true;nota.hidden=true;lista.replaceChildren();
    for(const g of repetidas.values()){
      if(filtro.busca&&!normalizar([g.upc,...g.piezas.flatMap(p=>[p.codigo,p.nombre])].join(' ')).includes(normalizar(/^\d+$/.test(filtro.busca)?normalizarUpc(filtro.busca):filtro.busca)))continue;
      const li=nodo('li',undefined,'grupo-repetidas'),titulo=nodo('h3',`UPC ${g.upc}${g.talla?` · talla ${g.talla}`:''}${g.piezas.every(esRopa)?'':` · ${nombreEstado(g.estado_fisico)}`}`);
      const label=nodo('label','Conservar'),select=nodo('select');
      for(const p of g.piezas){const o=nodo('option',`${p.codigo||'Sin etiqueta'} · ${p.nombre||'Sin nombre'} · ×${p.stock}`);o.value=p.id;select.append(o);}
      select.id=`conservar-${g.upc}-${g.estado_fisico}`;select.value=g.destino_id;select.onchange=()=>{g.destino_id=select.value;pintar();$(select.id)?.focus();};label.append(select);li.append(titulo,label);
      const miembros=nodo('ul',undefined,'lista');
      const destino=g.piezas.find(p=>p.id===g.destino_id)||g.piezas[0];
      for(const p of g.piezas){const fila=resultado(p,()=>abrir(p));
        if(p.id!==destino.id)fila.append(boton(`Juntar en ${destino.codigo||destino.nombre}`,()=>resolverRepetida(p,destino,{...ctx,cerrar:cerrarHoja,upc:g.upc,alTerminar:async()=>{abierta=null;ficha.cerrar();document.body.classList.remove('con-ficha');await cargar();}})));
        miembros.append(fila);
      }
      li.append(miembros);lista.append(li);
    }
    if(!lista.children.length)lista.append(vacio(siguienteRepetidas?'Sigue buscando repetidas':'Sin piezas repetidas'));
    if(siguienteRepetidas){const li=nodo('li');li.append(boton('Cargar más',cargarMasRepetidas));lista.append(li);}
    mensaje(`${repetidas.size}${siguienteRepetidas?'+':''} ${repetidas.size===1&&!siguienteRepetidas?'grupo repetido':'grupos repetidos'}`);
  }
  function estadoLista(){
    const pendientes=cola().filter(p=>p.estado_analisis!=='listo'||p.precio<=0).length,n=visibles.length,pl=(k,s,p)=>`${k} ${k===1?s:p}`;
    mensaje(!piezas.length?'Aún no hay piezas':filtro.estado==='revisar'?(pendientes?`${pendientes} por revisar`:'Todo revisado'):filtro.estado==='hoy'?`${pl(n,'pieza de hoy','piezas de hoy')}`:filtro.estado==='error'?`${n} con error`:`${pl(n,'pieza','piezas')} · ${pendientes} por revisar`);
  }
  function pintarBarra(){barra.replaceChildren();barra.hidden=!puedeEditar||!seleccion.size;if(barra.hidden)return;barra.append(nodo('span',`${seleccion.size} elegidas`),boton('Guardar',()=>masiva('guardar',piezas.filter(p=>seleccion.has(p.id))),'primario'),boton('Descartar',()=>masiva('descartar',piezas.filter(p=>seleccion.has(p.id))),'peligro'),boton('⋯',()=>{const c=nodo('div',undefined,'formulario');for(const[accion,t]of [['analizar','Reanalizar'],['categoria','Cambiar categoría'],['destino','Cambiar destino'],['fusion','Sumar a existente']])c.append(boton(t,()=>{cerrarHoja();void masiva(accion,piezas.filter(p=>seleccion.has(p.id)));}));hoja('Piezas elegidas',c);}));}
  function filtros(){
    const c=nodo('div',undefined,'formulario');
    for(const[k,tipo,t]of [['dia','date','Día'],['categoria','select','Categoría'],['min','text','Precio desde ($)'],['max','text','Precio hasta ($)'],['sesion','select','Sesión']]){
      const l=nodo('label',t),input=nodo(tipo==='select'?'select':'input');
      if(tipo==='select'){const todas=nodo('option','Todas');todas.value='';input.append(todas);const opciones=k==='categoria'?CATEGORIAS:(sesiones?.sesiones||[]).map(s=>[s.clave,`${diaTienda(s.inicio)} · ${s.quien.split('@')[0]} · ${s.piezas} fotos`]);for(const[v,t]of opciones){const o=nodo('option',t);o.value=v;input.append(o);}}
      else{input.type=tipo;if(k!=='dia')input.inputMode='decimal';}input.value=filtro[k];input.onchange=()=>filtro[k]=input.value;l.append(input);c.append(l);
    }
    c.append(boton('Aplicar filtros',()=>{cerrarHoja();pintar();},'primario'),boton('Quitar filtros',()=>{for(const k of ['dia','categoria','min','max','sesion'])filtro[k]='';cerrarHoja();pintar();}));hoja('Filtros',c);
  }
  async function abrir(p){
    abierta=p;if(aprobaciones.piezas.some(o=>o.id===p.id))fichasVistas.add(p.id);derecha.replaceChildren($('ficha'));await ficha.abrir(p.id);if(abierta!==p)return;
    const pie=nodo('div',undefined,'acciones');pie.append(boton('Compartir',async()=>{await copiarParaMarketplace({img:$('foto'),nombre:p.nombre,precio:p.precio/100});mensaje('Copiado para Marketplace','ok');}));
    if(dueno){const a=nodo('a','Ver precios en Mercado Libre');a.href=enlacePreciosML(p.nombre,p.marca);a.target='_blank';a.rel='noopener noreferrer';pie.append(a);}derecha.append(pie);
    if(puedeEditar)avanzado(p);
  }
  async function destinos(){if(!familias.length){const d=await api('/api/familias');familias=d.familias;montos=d.montos;}return [['etiqueta','Etiqueta individual'],...familias.flatMap(f=>montos.map(p=>[`banda_${f.prefijo}${p}`,`${f.nombre} $${p}`]))];}
  const desdePieza=p=>({nombre:p.nombre,marca:p.marca||'',talla:p.talla||'',categoria:p.categoria,estado_fisico:p.estado_fisico,precio:String(p.precio/100),precio_lista:p.precio_lista?String(p.precio_lista/100):'',destino:p.destino,stock:String(p.stock),stock_visto:String(p.stock)});
  function camposDe(p){return borradores.get(p.id)||desdePieza(p);}
  function avanzado(p){
    const seccion=nodo('section'),form=nodo('form',undefined,'formulario'),campos=camposDe(p);seccion.append(nodo('h3','Corregir datos'),form);derecha.append(seccion);
    for(const[k,t]of [['nombre','Nombre'],['marca','Marca'],['talla','Talla'],['categoria','Categoría'],['estado_fisico','Estado'],['destino','Destino'],['precio_lista','Precio de lista ($)'],['precio','Precio de venta ($)'],['stock','Existencia']]){
      if((k==='precio'||k==='precio_lista')&&!dueno)continue;   // #1061
      if(ocultoEnListo(p,k))continue;
      const l=nodo('label',t),input=nodo(['categoria','estado_fisico','destino'].includes(k)?'select':'input');
      const poner=opciones=>{for(const[v,t]of opciones){const o=nodo('option',t);o.value=v;input.append(o);}input.value=campos[k];};
      if(k==='categoria')poner(CATEGORIAS);else if(k==='estado_fisico')poner(ESTADOS);else if(k==='destino'){/* #1061: quien no es gerencia no pasa a otra banda una pieza con precio (cambia el precio): lo pide */poner([[p.destino,p.destino==='etiqueta'?'Etiqueta individual':p.destino]]);void destinos().then(d=>{input.replaceChildren();poner(!dueno&&p.estado_analisis==='listo'&&p.precio>0?[[p.destino,p.destino==='etiqueta'?'Etiqueta individual':p.destino]]:d.some(([v])=>v===p.destino)?d:[...d,[p.destino,p.destino]]);}).catch(e=>mensaje(e.message,'error'));}
      else if(k==='stock'){input.type='number';input.min=0;input.max=999;input.step=1;input.inputMode='numeric';input.value=campos[k];}
      else{input.value=campos[k];input.maxLength=k==='nombre'?120:k==='marca'?60:k==='talla'?30:12;if(k==='talla')input.setAttribute('list','tallas');}   // el desplegable de tallas (#tallas, lo llena ficha.js con TALLAS): a mano daba «Talla invalida»
      input.oninput=()=>{campos[k]=input.value;borradores.set(p.id,campos);if(k==='categoria')actualizarGrado();};input.onchange=input.oninput;l.append(input);form.append(l);
      if(k==='estado_fisico')l.dataset.grado='';
    }
    function actualizarGrado(){form.querySelector('[data-grado]').hidden=esRopa(campos);}
    actualizarGrado();
    form.onsubmit=e=>e.preventDefault();
    form.append(boton('Guardar cambios',()=>guardar(p,campos),'primario'));
    const acciones=nodo('div',undefined,'acciones');
    if(dueno)acciones.append(boton('Recalcular precio',async()=>{if(await confirmar('Recalcular con la configuración vigente'))await guardar(p,campos,true);}));
    acciones.append(boton('Reintentar análisis',()=>accion(p,'analizar')),boton('Sumar a existente',()=>elegirFusion(p)),boton('Descartar',()=>accion(p,'descartar'),'peligro'),boton('Buscar imagen',()=>buscarImagen(p)));
    form.append(acciones);void recorte(p,form);
  }
  async function guardar(p,campos=camposDe(p),recalcular=false,tarjeta=false){
    // Lo que en `listo` se oculta aquí lo corrige la ficha: se manda lo vigente (la ficha abierta o la pieza), no un borrador viejo que pisaría esa edición.
    // La tarjeta de «Por aprobar» (#1097) sí edita nombre, marca, talla y precios de una `listo`: lo escrito ahí es lo que se manda.
    if(p.estado_analisis==='listo'&&!tarjeta){const f=ficha.pieza?.()?.id===p.id?ficha.pieza():p,d=desdePieza(f);campos={...campos,...Object.fromEntries(Object.keys(d).filter(k=>ocultoEnListo(p,k)).map(k=>[k,d[k]]))};}
    const r=cuerpoRevision(p,campos,dueno,recalcular);if(r.error)throw new Error(r.error);
    const e=existenciaNueva(p,campos),audita=e&&p.estado_analisis==='listo';
    const antes={...p},datos=await api(`/api/borradores/${p.id}`,r.cuerpo,'PATCH');Object.assign(p,datos,{estado_analisis:'listo'});borradores.delete(p.id);aprobCampos.delete(p.id);
    const espera=aprobaciones.piezas.find(o=>o.id===p.id);if(espera&&espera!==p)Object.assign(espera,p);
    // Y su tarjeta nace de lo guardado: con la ficha al lado (PC) conservaba el precio de antes y aprobar lo regresaba.
    if(espera&&!tarjeta&&filtro.estado==='aprobar'){reponer={y:globalThis.scrollY};pintar();}   // #1097: «Por aprobar» no se queda con lo de antes de corregir
    // Una pieza `listo` ya es vendible: su existencia se fija por el ajuste auditado con la que se vio (`esperado`), igual que en la ficha.
    let aviso;if(audita)try{p.stock=(await api(`/api/piezas/${p.id}/existencia`,{id:crypto.randomUUID(),fijar_a:e.valor,esperado:e.esperado,motivo:'correccion'})).despues;}catch(x){aviso=x.status===409?'Datos guardados, pero la existencia cambió desde que abriste la pieza (venta, apartado o ajuste). Revísala y corrígela de nuevo.':x.status===403?'Datos guardados, pero tu cuenta no puede ajustar la existencia.':`Datos guardados, pero la existencia no cambió: ${x.message}`;}
    if(aviso){if(abierta?.id===p.id)await abrir(p);throw new Error(aviso);}
    // #708: el precio nuevo de una pieza con etiqueta (o su grado) deja la etiqueta pegada desactualizada: mismo aviso que la ficha.
    const reimprimir=avisoReimpresion(estadoEnvio(antes).marca,antes,p);
    mensaje(datos.aviso||(reimprimir?`Cambios guardados. ${reimprimir} Reimprime la etiqueta.`:'Cambios guardados'),datos.aviso||reimprimir?'aviso':'ok');if(abierta?.id===p.id)await abrir(p);return datos;
  }
  const cerrarAbierta=id=>{if(abierta?.id===id){ficha.cerrar();derecha.replaceChildren($('ficha'),placeholder);abierta=null;document.body.classList.remove('con-ficha');}};
  async function accion(p,accion,confirmada=false){
    if(!puedeEditar)return;
    if(accion==='descartar'&&!confirmada&&!await confirmar('¿Descartar esta pieza? No se deshace.'))return;
    const r=await api(`/api/borradores/${p.id}${accion==='analizar'?'/analizar':''}`,{},accion==='analizar'?'POST':'DELETE');
    // #479: una pieza revisada no se reabre ni se sobrescribe: el análisis solo sugiere y pide aprobación al dueño.
    if(accion==='analizar'&&r?.sugerencia){mensaje(r.mensaje,'ok');clearTimeout(temporizador);temporizador=setTimeout(cargar,6000);}
    else if(accion==='analizar'){p.estado_analisis='pendiente';clearTimeout(temporizador);temporizador=setTimeout(cargar,6000);}else{piezas=piezas.filter(o=>o.id!==p.id);seleccion.delete(p.id);quitarAprobada(p.id);cerrarAbierta(p.id);}
    pintar();
  }
  async function fusionar(p,destino){
    if(!puedeEditar||!await confirmar(`Sumar ${p.stock} piezas a ${destino.nombre} (${destino.stock})`))return;
    const datos=await api(`/api/borradores/${p.id}/fusionar`,{destino_id:destino.id});destino.stock=datos.stock;seleccion.delete(p.id);if(abierta?.id===p.id){ficha.cerrar();abierta=null;document.body.classList.remove('con-ficha');}await cargar();
  }
  function elegirFusion(p){
    const c=nodo('form'),l=nodo('label','Código o nombre existente'),input=nodo('input'),lista=nodo('ul',undefined,'lista');l.append(input);c.append(l,boton('Buscar',async()=>{const d=await api('/api/piezas?'+new URLSearchParams({q:input.value}));lista.replaceChildren(...d.piezas.filter(o=>o.id!==p.id).map(o=>resultado(o,async()=>{cerrarHoja();await fusionar(p,o);})));}),lista);c.onsubmit=e=>e.preventDefault();hoja('Sumar a existente',c);
  }
  async function masiva(accion,elegidas){
    if(!puedeEditar||ocupada||!elegidas.length)return;
    if(accion==='fusion'){if(elegidas.length!==1)return mensaje('Elige una pieza para sumar','aviso');return elegirFusion(elegidas[0]);}
    let campo,valor;
    if(accion==='categoria'||accion==='destino'){
      campo=accion;const opciones=accion==='categoria'?CATEGORIAS:await destinos();
      valor=await new Promise(resolve=>{const c=nodo('div',undefined,'formulario'),select=nodo('select');select.setAttribute('aria-label',accion==='categoria'?'Categoría':'Destino');for(const[v,t]of opciones){const o=nodo('option',t);o.value=v;select.append(o);}c.append(select,boton('Aplicar',()=>{resolve(select.value);cerrarHoja();},'primario'));hoja('Cambiar '+accion,c);$('hoja').addEventListener('close',()=>resolve(null),{once:true});});if(valor===null)return;
    }
    if(!await confirmar(`${accion==='descartar'?'¿Descartar':accion==='analizar'?'Reanalizar':'Guardar'} ${elegidas.length} piezas${accion==='descartar'?'? No se deshace.':'.'}`))return;
    ocupada=true;let hechas=0;const fallidas=[];
    try{for(const p of elegidas){try{mensaje(`Guardando ${hechas+1}/${elegidas.length}…`);if(accion==='analizar'||accion==='descartar')await accionIndividual(p,accion);else await guardar(p,{...camposDe(p),...(campo?{[campo]:valor}:{})});hechas++;seleccion.delete(p.id);}catch(e){fallidas.push(p.id);mensaje(e.message,'error');}}await cargar();for(const id of fallidas)seleccion.add(id);pintarBarra();mensaje(fallidas.length?`Guardadas ${hechas} · fallaron ${fallidas.length}`:`Guardadas ${hechas}`,fallidas.length?'aviso':'ok');}finally{ocupada=false;}
  }
  const accionIndividual=(p,a)=>accion(p,a,true);
  async function buscarImagen(p){
    const d=await api(`/api/borradores/${p.id}/imagen/buscar`,{});const c=nodo('div',undefined,'formulario');
    for(const candidata of d.candidatas){const img=nodo('img');img.src=candidata.imagen;img.alt=candidata.titulo;img.referrerPolicy='no-referrer';const a=nodo('a',candidata.titulo);a.href=candidata.pagina;a.target='_blank';a.rel='noopener noreferrer';c.append(img,a,boton('Usar esta',async()=>{await api(`/api/borradores/${p.id}/imagen`,{imagen:candidata.imagen},'PUT');cerrarHoja();await abrir(p);mensaje('Foto guardada','ok');},'primario'));}if(!d.candidatas.length)c.append(nodo('p','Sin imágenes · toma foto'));hoja('Confirmar imagen',c);
  }
  async function recorte(p,contenedor){
    try{const d=await api('/api/recortes');if(abierta!==p)return;const r=d.find(x=>x.id===p.id);if(!r)return;
      const c=nodo('div'),par=nodo('div',undefined,'recorte-par');for(const[src,t]of [[`/api/foto/${p.id}?propia=1`,'Foto original'],[`/api/recortes/${p.id}/imagen`,'Recorte']]){const img=nodo('img');img.src=src;img.alt=t;par.append(img);}c.append(nodo('h3','Recorte'),par,nodo('p',r.recorte_estado==='error'?'■ Con error':r.recorte_revision==='ok'?'✓ Aprobado':'▲ Revisa el recorte'));
      if(puedeEditar)for(const[accion,t]of [['aprobar','El recorte está bien'],['reintentar','Reintentar recorte'],['original','Usar foto original']])c.append(boton(t,async()=>{await api(`/api/recortes/${p.id}/${accion}`,{});await abrir(p);mensaje('Recorte actualizado','ok');}));contenedor.append(c);
    }catch(e){if(e.status!==403&&e.status!==404)mensaje(e.message,'aviso');}
  }
  lista.addEventListener('keydown',e=>{if(filtro.estado==='aprobar'||e.target.closest('input,textarea,select'))return;const botones=[...lista.querySelectorAll('.resultado')],i=botones.indexOf(document.activeElement);if(e.ctrlKey&&e.key.toLowerCase()==='a'&&puedeEditar){e.preventDefault();for(const p of visibles)seleccion.add(p.id);pintar();}else if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();botones[Math.min(botones.length-1,Math.max(0,i+(e.key==='ArrowDown'?1:-1)))]?.focus();}else if(e.key===' '&&i>=0&&puedeEditar){e.preventDefault();const p=visibles[i];seleccion.has(p.id)?seleccion.delete(p.id):seleccion.add(p.id);pintarBarra();}});
  // #1093: la fila filtrada ya trae sus botones. La ficha que estaba abierta es de otra pieza: se cierra, y en PC se abre la de la única que coincide
  // (en el celular taparía el botón de aprobar).
  async function verAprobar(){
    filtro.estado='aprobar';abierta=null;ficha.cerrar();derecha.replaceChildren($('ficha'),placeholder);document.body.classList.remove('con-ficha');
    const v=filtrarAprobaciones(aprobaciones,filtro.busca);
    // #1097: lo que se busca o escanea se muestra, no se esconde tras un filtro de origen, categoría, quién o día; si solo coinciden sumas, en su chip.
    if(filtro.busca)Object.assign(fa,{origen:!v.piezas.length&&v.sumas.length?'sumas':'todas',categoria:'',quien:'',dia:''});
    pintar();
    const unica=v.piezas.length===1&&!v.sumas.length&&piezas.find(p=>p.id===v.piezas[0].id);
    if(pc()&&unica)await abrir(unica);
  }
  async function leer(codigo){
    filtro.busca=codigo;
    if(filtro.estado==='aprobar')return verAprobar();
    pintar();
    const p=(filtro.estado==='repetidas'?[...repetidas.values()].flatMap(g=>g.piezas):visibles).find(p=>esCodigo(p,codigo));
    if(p)return abrir(p);
    // #1093: no está en este filtro, pero espera la aprobación de gerencia: se muestra ahí, con su botón.
    const espera=filtrarAprobaciones(aprobaciones,codigo);
    if(codigo&&(espera.exacta||(!visibles.length&&filtro.estado!=='repetidas'&&espera.piezas.length+espera.sumas.length)))return verAprobar();
    if(!visibles.length){mensaje('Fuera de la cola','aviso');lista.append(boton('Abrir en Buscar',()=>abrirEnBuscar(codigo)));}
  }
  return {cerrar(){abierta=null;derecha.replaceChildren($('ficha'),placeholder);if(filtro.estado==='aprobar')pintar();},abrir:async()=>{abierta=null;filtro.busca='';Object.assign(fa,{origen:'todas',categoria:'',quien:'',dia:''});derecha.replaceChildren($('ficha'),placeholder);await cargar();},leer,pausar(){++generacion;clearTimeout(temporizador);}};
}
