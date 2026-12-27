import { iniciarEtiquetas } from './imprimir-lote.js';
import { estadoEnvio, noSalio, avisoPC } from './envio-etiquetas.js';
import { conectarEtiquetera, etiqueteraLista, imprimirBanda, detenerEnvio, historialTexto, precioImpreso, gradoImpreso, esPropia, noImprime, ponerNoImprime, MENSAJE_NO_IMPRIME } from './etiquetera.js';
import { enPractica, MENSAJE_PRACTICA } from './impresora.js';
import { nombreEstado } from './estados.js';
import { esRopa } from './ropa.js';
import { semanaIngreso } from './semana.js';
import { stepper, bloquear, cerrarHoja, ponerNeutro } from './inventario-ui.js';

export async function iniciar(ctx) {
  const { $, nodo, boton, mensaje, hoja, api, pesos, dueno, foco } = ctx;
  const raiz = $('modo-imprimir'); raiz.replaceChildren();
  const pestanas = nodo('div', undefined, 'segmentado'); pestanas.setAttribute('role','tablist'); pestanas.setAttribute('aria-label','Tipo de impresión');
  const etiquetas = nodo('section'), bandas = nodo('section'); etiquetas.id = 'panel-etiquetas'; bandas.id = 'panel-bandas'; bandas.hidden = true;
  const et = boton('Etiquetas', () => elegir(false)), ba = boton('Bandas', () => elegir(true));
  for (const [b,id,panel] of [[et,'tab-etiquetas',etiquetas],[ba,'tab-bandas',bandas]]) { b.id=id;b.setAttribute('role','tab');b.setAttribute('aria-controls',panel.id);panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',id); }
  function elegir(b,avisar=true) { if(avisar){const t=b?'Elige una banda':'Etiquetas por imprimir';ponerNeutro(t);mensaje(t);}etiquetas.hidden=b;bandas.hidden=!b;et.setAttribute('aria-selected',String(!b));ba.setAttribute('aria-selected',String(b));et.tabIndex=b?-1:0;ba.tabIndex=b?0:-1; }
  elegir(false,false); pestanas.append(et,ba); if(ctx.identidad.vendedor) ba.hidden=true;   // las bandas se imprimen en la computadora
  pestanas.onkeydown=(e)=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();elegir(bandas.hidden);}};
  const conectar = nodo('button','Conectar impresora','primario'); conectar.type='button'; conectar.id='conectar-impresora';
  const avisoConexion=nodo('div',undefined,'tarjeta conexion-aviso');avisoConexion.append(conectar);
  const lista=nodo('ul',undefined,'lista');lista.id='lista';
  const capturistas=nodo('div',undefined,'chips');capturistas.id='capturistas';capturistas.hidden=true;   // filtro por capturista (#779): lo pinta el motor
  const barra=nodo('div',undefined,'acciones-fijas');const seleccion=nodo('span','');
  const imprimir=nodo('button','Imprimir seleccionadas'); imprimir.type='button'; imprimir.id='imprimir';imprimir.className='primario';
  // Los botones que opera el motor comparten su contrato con la página anterior.
  const operaciones=nodo('div');operaciones.hidden=true;
  for(const id of ['automatica','nueva-sesion','todas','ninguna','marcar','ver-impresas','otra','detener']){const b=boton(id,()=>{});b.id=id;operaciones.append(b);}
  const resumen=nodo('span');resumen.id='resumen';resumen.hidden=true;
  const historial=nodo('pre');historial.id='historial';historial.hidden=true;
  const estado=nodo('span');estado.id='impresora-estado';estado.hidden=true;
  const ayuda=nodo('span');ayuda.id='ayuda-automatica';ayuda.hidden=true;
  const filtro=nodo('input');filtro.id='buscar-codigo';filtro.type='search';filtro.hidden=true;
  const mostrar=boton('Mostrar impresas',()=>motorBoton('ver-impresas').click());mostrar.setAttribute('role','switch');mostrar.setAttribute('aria-checked','false');
  const todas=boton('Todas',()=>{motorBoton('todas').click();contar();});
  const menu=boton('⋯',()=>{
    const c=nodo('div',undefined,'formulario');
    c.append(boton('Marcar como impresas',()=>{if(noImprime()){cerrarHoja();return mensaje(MENSAJE_NO_IMPRIME,'aviso');}motorBoton('marcar').click();cerrarHoja();}),boton('Historial de envíos',()=>hoja('Historial de envíos',nodo('pre',historialTexto()))));
    hoja('Etiquetas',c);
  });menu.setAttribute('aria-label','Acciones de etiquetas');
  const controles=nodo('div',undefined,'acciones');controles.append(todas,mostrar,menu);
  const detener=boton('Detener',()=>motorBoton('detener').click(),'peligro');detener.hidden=true;
  barra.append(seleccion,imprimir,detener);
  etiquetas.append(avisoConexion,controles,capturistas,lista,barra,operaciones,resumen,historial,estado,ayuda,filtro);raiz.append(pestanas,etiquetas,bandas);
  const motorBoton=(id)=>raiz.querySelector('#'+id);
  // Solo el nodo visual de estado anuncia: el motor conserva sus mensajes y sus controles.
  let estadoParcial=null,totalLote=0,enviadasLote=0;
  Object.defineProperty(resumen,'textContent',{get(){return this._texto||'';},set(t){this._texto=t;
    let texto=t,tipo=/fall|error|cort|detuvo|incierto|desconect|no se imprimi|no imprime/i.test(t)?'aviso':/enviad/i.test(t)?'etiqueta':'neutro';
    const avance=/etiqueta (\d+) de (\d+)/.exec(t);
    if(estadoParcial&&/cort|Detenido|detuvo/i.test(t)){texto=`Salieron ${estadoParcial.hechas} de ${estadoParcial.total}`;tipo='error';}
    else if(avance)texto=`Enviando ${enviadasLote+Number(avance[1])}/${totalLote||avance[2]}`;
    else if(/piezas enviadas/.test(t))texto=`Enviadas ${enviadasLote} etiquetas`;
    else if(t.startsWith('Pausa de'))texto=t.split(' para ')[0];
    mensaje(texto,tipo);
  }});
  let elegidas=[], parcial=false; const restantes=new Map();
  function contar(){elegidas=[...lista.querySelectorAll('input[type=checkbox]:checked')];const n=elegidas.reduce((n,c)=>n+Number(lista.querySelector(`.copias[data-id="${c.value}"]`)?.value||1),0);seleccion.textContent=`${elegidas.length} elegidas · ${n} etiquetas`;imprimir.textContent=parcial?`Reconectar y seguir (${n})`:`Imprimir ${n} etiquetas`;bloquear(imprimir,noImprime()?MENSAJE_NO_IMPRIME:!etiqueteraLista()&&!parcial?'Conecta la impresora':!n?'Elige piezas':'');}
  const puedeSumar=dueno||ctx.identidad.usuario?.editar_inventario===true;   // quien puede sumar existencia (el servidor lo vuelve a exigir)
  let avisoAuto='';   // la automática estaba encendida y la recarga no pudo reanudarla sola (#784)
  const vista={
  inicio(ids,pedidas){estadoParcial=null;enviadasLote=0;totalLote=[...pedidas.values()].reduce((n,v)=>n+v,0);},
  conexion(){actualizarConexion();contar();},
  controles({imprimiendo,automaticaActiva,avisoAutomatica}){if(avisoAutomatica&&avisoAutomatica!==avisoAuto)mensaje(avisoAutomatica,'aviso');avisoAuto=avisoAutomatica||'';conectar.textContent=avisoAuto?'Reconectar y reanudar la automática':'Conectar impresora';actualizarConexion();imprimir.disabled=false;detener.hidden=!(imprimiendo||automaticaActiva||parcial);contar();if(imprimiendo||automaticaActiva)bloquear(imprimir,imprimiendo?'Espera el envío':'Pausa la automática');},
  progreso(p,hechas,total){mensaje(`Enviando ${hechas}/${total}`);},
  // #825: pedir más etiquetas que piezas contadas abre esta hoja (no un confirm nativo, que bloquea Bluetooth). La opción segura va primero y es la principal; cerrar la hoja cancela.
  preguntarExistencia({texto,sumar,imprimir,pedida,contadas}){return new Promise(resolve=>{
    const c=nodo('div',undefined,'formulario');
    c.append(nodo('p',texto),boton(imprimir,()=>{totalLote-=pedida-contadas;resolve('contadas');cerrarHoja();},'primario'));
    if(puedeSumar)c.append(boton(sumar,()=>{resolve('sumar');cerrarHoja();}));
    hoja('¿Cuántas piezas hay?',c);$('hoja').addEventListener('close',()=>resolve(null),{once:true});
  });},
  resultado(p,hechas,total,ok){enviadasLote+=hechas;if(ok){restantes.delete(p.id);parcial=false;}else if(hechas>0){restantes.set(p.id,total-hechas);parcial=true;detener.hidden=false;estadoParcial={hechas:enviadasLote,total:totalLote||total};mensaje(`Salieron ${hechas} de ${total}`,'aviso');}},
  pintar({ piezas, hechas, pendientes, visibles, filtroCodigo, desmarcadas, idDudoso, copiasDe }){
    mostrar.setAttribute('aria-checked',String(visibles.length>pendientes.length));lista.replaceChildren();
    const filtro=filtroCodigo.trim().toUpperCase();
    const filtradas=visibles.filter(p=>!filtro||(p.codigo||'').toUpperCase().startsWith(filtro)||(/^\d+$/.test(filtro)&&Number(p.codigo?.slice(3))===Number(filtro)));
    for(const p of filtradas){
      const li=nodo('li',undefined,'fila-etiqueta'); const marca=hechas[p.id], vigente=estadoEnvio(p).vigente;
      li.classList.toggle('impresa',vigente);
      const label=nodo('label',undefined,'casilla'),check=nodo('input');check.type='checkbox';check.value=p.id;check.checked=!vigente&&!desmarcadas.has(p.id);check.setAttribute('aria-label',`Elegir ${p.nombre}`);label.append(check);
      const imagen=nodo('img');imagen.alt='';imagen.loading='lazy';imagen.onerror=()=>{imagen.hidden=true;};if(p.foto_key)imagen.src=`/api/foto/${p.id}`;else imagen.hidden=true;   // sin foto no se pide: era un 404 por pieza
      const texto=nodo('div');texto.append(nodo('b',p.nombre),nodo('div',p.codigo||'Sin código','codigo'),nodo('strong',pesos(p.precio),'precio'));
      const estado=nodo('small',p.id===idDudoso?'▲ Envío incierto':vigente?'✓ Salió':marca?`↻ La pegada dice ${precioImpreso(marca)!==precioImpreso(p)?pesos(marca.precio):!esRopa(p)&&gradoImpreso(marca)!==gradoImpreso(p)?`grado ${nombreEstado(gradoImpreso(marca))}`:`«${marca.nombre}${marca.talla?` · ${marca.talla}`:''}»`}`:'Nueva');texto.append(estado);
      if(p.existencia_donde)texto.append(nodo('small',`Está en ${p.existencia_donde}`,'donde'));   // #1161: la pieza está (también) fuera de Soledad: ahí se pega la etiqueta
      if(vigente&&esPropia(marca))texto.append(boton('No salió desde aquí',async()=>{const ok=await noSalio(p.id);motor.pintar();if(!ok)mensaje('Regresó a la lista, pero no se avisó a la base. Revisa la red y repítelo.','aviso');}));
      const cantidad=restantes.get(p.id)??copiasDe(p);const copia=stepper(cantidad,contar,{nombre:'Copias'});const output=copia.querySelector('output');output.className='copias';output.dataset.id=p.id;output.value=String(cantidad);
      li.append(label,imagen,texto,copia);lista.append(li);
    }
    if(!filtradas.length)lista.append(nodo('li','Nada por imprimir','vacio'));
    contar();actualizarConexion();
  }};
  // Celular y PC comparten el mismo motor y el mismo registro de enviadas (#440); la automática es solo de la PC.
  const motor=await iniciarEtiquetas(raiz,vista);
  lista.addEventListener('change',contar);lista.addEventListener('click',()=>queueMicrotask(contar));
  async function conexion(){
    const c=nodo('div',undefined,'formulario');
    if(enPractica()){c.append(nodo('p',MENSAJE_PRACTICA));hoja('Impresora',c);return;}   // #821: en el sandbox no hay interruptor que mover
    // «Este aparato no imprime» (#781): por aparato; encendido no conecta, no aparta etiquetas y la PC saca todo.
    const apagado=boton('Este aparato no imprime',()=>{const on=ponerNoImprime(!noImprime());if(on){motor.pausarAutomatica();detenerEnvio();}actualizarConexion();contar();mensaje(on?MENSAJE_NO_IMPRIME:'Este aparato vuelve a imprimir. Conecta la impresora.',on?'aviso':'neutro');conexion();});
    apagado.setAttribute('role','switch');apagado.setAttribute('aria-checked',String(noImprime()));c.append(apagado);
    if(noImprime()){c.append(nodo('p','Lo que captures aquí no aparta etiquetas: salen en la PC (automática) o en la lista Imprimir de otro aparato.','ayuda'));hoja('Impresora',c);return;}
    if(!navigator.bluetooth)c.append(nodo('p','Este navegador no imprime. Usa Chrome o Edge.'));
    else c.append(boton('Conectar impresora',async()=>{await motor.conexion(false);actualizarConexion();cerrarHoja();},'primario'),boton('¿No aparece?',async()=>{await motor.conexion(true);actualizarConexion();cerrarHoja();}));
    if(!ctx.identidad.vendedor){const auto=boton('Automática',async()=>{await motor.iniciarAutomatica();auto.setAttribute('aria-checked',String(motor.activa()));});auto.setAttribute('role','switch');auto.setAttribute('aria-checked',String(motor.activa()));c.append(auto,boton('Nueva sesión',()=>motorBoton('nueva-sesion').click()));}
    c.append(boton('Detener',()=>{motor.pausarAutomatica();detenerEnvio();},'peligro'));hoja('Impresora',c);
  }
  function actualizarConexion(){const lista=etiqueteraLista(),no=noImprime();$('chip-impresora').textContent=no?'○ No imprime':avisoAuto?'▲ Automática apagada · toca':lista?'● Impresora · Lista':'▲ Sin conectar';$('chip-impresora').classList.toggle('aviso',(!lista||!!avisoAuto)&&!no);avisoConexion.hidden=(lista&&!avisoAuto)||parcial||no;}
  setInterval(actualizarConexion,2000);
  let familiaElegida, cantidad=20;
  async function cargarBandas(elegir){
    const {familias,montos}=await api('/api/familias');bandas.replaceChildren();
    const chips=nodo('div',undefined,'chips');familiaElegida=familias.find(f=>f.prefijo===(elegir||localStorage.getItem('bandas-familia')))||familias[0];
    const rejilla=nodo('div',undefined,'rejilla-bandas');
    function pintarFamilia(f){familiaElegida=f;localStorage.setItem('bandas-familia',f.prefijo);for(const b of chips.children)b.setAttribute('aria-pressed',String(b.dataset.prefijo===f.prefijo));rejilla.replaceChildren();for(const monto of montos){const codigo=f.prefijo.toUpperCase()+monto;const b=boton('',async()=>{if(noImprime())return mensaje(MENSAJE_NO_IMPRIME,'aviso');if(!etiqueteraLista())return conexion();detenerEnvio(false);const n=cantidad;mensaje(`Enviando ${n} de ${codigo}`);const ok=await imprimirBanda({familia:f.nombre,precioPesos:monto,codigo,semana:semanaIngreso(new Date())},n,(hechas)=>mensaje(`Enviando ${hechas}/${n}`),(s)=>mensaje(`Pausa de ${s} s`,'aviso'));if(ok){b.append(nodo('small',`✓ ${n}`));mensaje(`Enviadas ${n} etiquetas`,'etiqueta');}else mensaje('Se cortó la impresora','error');});b.append(nodo('strong',`$${monto}`,'precio'),nodo('code',codigo));rejilla.append(b);}}
    for(const f of familias){const b=boton(f.nombre,()=>pintarFamilia(f));b.dataset.prefijo=f.prefijo;chips.append(b);}
    bandas.append(chips,nodo('h3','Cantidad por banda'),stepper(cantidad,n=>cantidad=n,{max:200,nombre:'Cantidad por banda'}),rejilla);
    if(familiaElegida)pintarFamilia(familiaElegida);else bandas.append(nodo('p','Aún no hay familias'));
    if(dueno||ctx.identidad.usuario?.roles.includes('finanzas'))bandas.append(boton('Crear familia',()=>{const c=nodo('form'),l=nodo('label','Nombre de familia'),input=nodo('input');input.maxLength=24;l.append(input);c.append(l,boton('Crear familia',async()=>{const f=await api('/api/familias',{nombre:input.value});await cargarBandas(f.prefijo);cerrarHoja();},'primario'));c.onsubmit=e=>e.preventDefault();hoja('Crear familia',c);}));
  }
  if(!ctx.identidad.vendedor)await cargarBandas();
  async function imprimirPiezas(ids,copias=new Map(),opciones={}){
    const ok=await motor.imprimir(ids,copias,false,opciones);const pc=avisoPC();if(pc)mensaje(pc,ok?'aviso':'error');/* #787: «Mandadas N a la PC» de un aparato que no imprime */contar();actualizarConexion();foco();return ok;
  }
  document.addEventListener('keydown',e=>{if(!raiz.hidden&&e.ctrlKey&&e.key.toLowerCase()==='p'){e.preventDefault();imprimir.click();}});
  return { conexion, imprimir:imprimirPiezas, abrir:()=>motor.cargar(), leer:codigo=>{elegir(false);motor.filtrar(codigo);}, pausar(){} };
}
