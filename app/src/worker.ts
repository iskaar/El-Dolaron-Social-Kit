/**
 * Escaner de El Dolaron.
 * Paso 1: esqueleto (salud, config). Paso 2: captura desde el telefono.
 * El analisis, la cola del admin y las etiquetas llegan en los pasos siguientes
 * (docs/ARQUITECTURA-ESCANER.md).
 */

import { analizarBorrador, ejemplosDeIsaac, identificarUpc, LIMITES_MS, modeloPorDefecto, pesosDeLista, precioPorNombre, resolverPrecioConEjemplos, sugerirSobreListo, tieneLlaveGemini, type Modelo } from './analisis.ts';
import { fichaDeManifiesto, normalizarUpc, precioListaMxn, type FichaManifiesto } from './manifiesto.ts';
import { decodificarNombre } from './nombre.ts';
import { codigoLeido, SIN_CODIGO } from '../public/upc.js';
import { ESTADOS } from '../public/estados.js';
import { guardarImagenComoFoto, imagenGuardada, procesarFotosOficiales, procesarRellenoImagenes, procesarRellenoUpcitemdb, registrarUpcDesconocido, rutaImagenUpc, rutaImagenPieza } from './imagenes-upc.ts';
import { COLUMNAS_FOTO, TIENE_OFICIAL, abrirFoto, reevaluarFotoOficial, type FotosDePieza } from './foto-oficial.ts';
import { PARA_QUIEN, PARA_Y_CALZADO, PRENDAS_ROPA, PRECIOS_ROPA, nombreRopa, partesDeNombre, paqueteValido } from '../public/ropa.js';
import { procesarColaParaQuien, procesarColaRopa, rutaRopaAdmin } from './ropa-ia.ts';
import { calcularPrecio, ajustarManual, esDestinoBanda, prefijoParaFamilia, MONTOS_BANDA, montosBandaActivos, parsearMontosExtra, type Destino } from './precio.ts';
import { efectivoAlcanza, mixtoValido, promoInauguracion, CLAVE_DESDE, claveRastreoDe, precioBuenFin, ENVIO_ID, huellaTicket, LIBRE_ID, LIBRE_PRECIO_MIN, LIBRE_PRECIO_MAX, descripcionLibre, esGenerico } from '../public/venta.js';
import { semanaIngreso } from '../public/semana.js';
import { detalleVenta, cancelarPieza, devolverEnCupon, reimprimirCupon, retirarSolicitud, retirar, listarSolicitudes } from './devoluciones.ts';
import { cancelarVenta, listarCancelaciones, estadoSolicitud } from './cancelaciones.ts';
import { corregirFormaPago } from './correcciones-pago.ts';
import { BASES, AVISO } from './legal.ts';
import { CLAVES_CATEGORIA } from '../public/categorias.js';
import { tallaValida, esCalzado } from '../public/tallas.js';
import {
  permiso, puede, quienEs, leerUsuario, yo, pedirAcceso, listarCuentas, guardarCuenta, resolverSolicitud, propietarioDe,
  esDeCaja, soloComputadora, esRevendedora, esInversionista, esEntrenamiento, permitidaParaEntrenamiento, cajasDe, tiendaDe, TIENDAS, esTienda, TIENDA_CENTRAL, puedeEditarInventario, calibraSoledad, type Usuario, type Tienda,
} from './cuentas.ts';
import { rutaAprobaciones } from './aprobaciones.ts';
import { cajeroEnTurno, cajeroQueCobro, listarCajeros, listarVendedoras, esVendedora, entrar, salir, ponerPin } from './cajeros.ts';
import { rutaPush } from './push.ts';
import { correoACliente } from './correo-cliente.ts';
import { reportarRechazo, listarRechazadas, resolverRechazada } from './ventas-rechazadas.ts';
import { validarEnMano, sentenciasEnMano, avisarEnMano, listarEnMano, cubiertasPorAjuste, avisarReverso } from './venta-en-mano.ts';
import { marcarVistos } from './avisos.ts';
import { avisarSinEtiqueta, listarSinEtiqueta } from './venta-sin-etiqueta.ts';
import { listarFaltantes } from './faltantes.ts';
import { avisosDePedidos, marcarRenglon, avisarCompleto, type Accion } from './avisos-pedidos.ts';
import { avisarApartados } from './whatsapp-cliente.ts';
import { rutaCep, transferenciasPorValidar, validarTransferencia, vencerVerificaciones } from './cep.ts';
import { subirComprobante, verComprobante } from './comprobante.ts';
import { verFotoReportada, pagosDelSitio } from './pagos-reportados.ts';
import { configBienvenida, mandarBienvenida } from './bienvenida-whatsapp.ts';
import { registrarSocio, buscarSocio, buscarPorCodigo, basesListas, sentenciasDeVenta, saldo, bonoDeReinauguracion, referidosEnCaja } from './dolarones.ts';
import { mandarCodigoWhatsapp, verificarCodigoWhatsapp, codigoWhatsappListo } from './codigo-whatsapp.ts';
import { registrarCorte, registrarRetiro, rutaTerminal, ultimoCorte, cajaDe, cajaDeCobro, CajaAjena, CLAVE_TOPE_RETIRO, MIXTO_EFECTIVO, MIXTO_TARJETA } from './corte.ts';
import { rutaGastos } from './gastos.ts';
import { rutaDinero, recoleccionesSinFirma, firmarRecoleccion } from './dinero.ts';
import { aplicarOverridesEnv, rutaCm, historialConfig } from './cm.ts';
import { sentenciasMover, esExistenciaInsuficiente, piezasSinExistencia, fueraDeSoledad, tieneUnidadesFuera, MENSAJE_FUERA_DE_SOLEDAD, sucursales, enCaminoSql, enTiendaSql, existenciaTotalSql, folioEnCaminoSql } from './existencias.ts';
import { rutaBultos, planDeBulto, sentenciasDeBulto, delBulto, leerFolio, bultosPorRecibir } from './bultos.ts';
import { nombreDestino, cajaParaCobrar, ventaDeCajas, esCajaNoDisponible, MENSAJE_CAJA_SOLA, MENSAJE_CAJA_SIN_DOLARONES, cajasDeVenta, type VentaDeCajas } from './mayoreo.ts';
import { rutaTraspasos, avisosDeTraspasos } from './traspasos.ts';
import { rutaPiezas, buscarPiezas, escribirExistencia, autorizarPrecio, esGerencia, SOLO_GERENCIA_PRECIO, conExistencia } from './piezas.ts';
import { rutaSolicitudesPrecio, crearSolicitud } from './solicitudes-precio.ts';
import { UPC_VISIBLE, MISMO_UPC, claveTalla, PIEZA_UPC, CAPTURA_SUMADA, conflictoCapturaSumada, capturaSumada, sumarCaptura, conflictoUpc, corregirUpc, upcValido, type PiezaUpc } from './upc-inventario.ts';
import { rutaCamaraRemota } from './camara-remota.ts';
import { rutaEspejoCaptura } from './espejo-captura.ts';
import { rutaNomina } from './nomina.ts';
import { cerrarDias } from './nomina-reloj.ts';
import { reporteEquipo, registrarBonoSemana, CLAVE_BONO_DESDE, fechaBono } from './equipo.ts';
import { tarjetaEquipo } from './tarjeta-liga.ts';
import { reporteCapturas } from './reportes-capturas.ts';
import { reporteControl } from './reportes-control.ts';
import { reporteDolarones } from './reportes-dolarones.ts';
import { rutaPlano } from './plano.ts';
import { misRetos, metaCaja, otorgarLogros, esCorridaDiaria } from './retos.ts';
import { rutaTablero } from './tablero.ts';
import { respaldar, esHoraDeRespaldo } from './respaldo.ts';
import { acreditadaSql, lineasNetas } from './netas.ts';
import { diaTienda, hoyTienda, rangoDias, rangoDe, delDia, DIA, reportes, RangoInvalido } from './reportes.ts';
import { reporteResumen } from './reportes-resumen.ts';
import { reporteDia } from './reportes-dia.ts';
import { reporteInventario } from './reportes-inventario.ts';
import { reporteFrias } from './reportes-frias.ts';   // CRE-02 (#1161)
import { reporteVentas } from './reportes-ventas.ts';
import { reporteClientes } from './reportes-clientes.ts';
import { reporteFinanzas } from './reportes-finanzas.ts';
import { configInvalida } from '../public/reportes-finanzas.js';
import { esClaveFondoCaja } from '../public/fondos.js';

// Las pruebas importan estos dos desde aqui.
export { hoyTienda, rangoDias };
import { portal, llegada, identidad } from './portal.ts';
import { mensajesApi, responderApi } from './mensajes.ts';
import { rutaChat, ultimoDeChat, limpiarChat } from './chat.ts';
import { rutaAsistente, esperandoWhatsApp } from './asistente.ts';
import { limpiarContactos, rutaContactos, listarContactos, filtrosContactos, falloContactos, CSV_MAX as CONTACTOS_CSV_MAX } from './contactos.ts';
import { rutaClientes } from './clientes-admin.ts';
import { sentenciasVale, buscarVale, valeDeVenta, usadosEnVenta, papelDeVenta, reimprimirVale, valesAbiertos, emitirCuponManual, listarCupones, porcentajeCupon } from './vales.ts';
import { catalogoPublico, revisionCatalogo, COLUMNAS_UBICACION, tiendasDe, ORIGEN_SITIO } from './catalogo.ts';
import { rutaEnLinea, recibirAvisoMP, ejecutarReembolsos, aplicarSiCompleto, avisarListo, aplicarPendientes, avisarNoRecogidos, buscarPagosPerdidos, marcarFaltante, CAJA_EN_LINEA } from './en-linea.ts';
import { mpActivo } from './mercadopago.ts';
import { rutaPoint, validarOrden, cobroAprobadoDe, pointActivoPara } from './point-rutas.ts';
import { rescatarPendientes, esCorridaSemanal, reportarHuerfanosR2 } from './huerfanos.ts';
import { procesarDescripciones } from './descripciones.ts';
import { procesarRecortes, revisarRecortes, ajustarRecortesViejos, reiniciarRecorte, rutaRecortesAdmin } from './recortes.ts';
import { procesarPortadas, reiniciarPortada } from './portadas.ts';
import { rutaPortadasAdmin } from './portadas-admin.ts';
import { rutaML, recibirNotificacion, conciliarSeguro, sincronizar, publicacionViva, avisosPendientes, atenderVentaML, regresarVentaML, preguntasPendientes, responderPregunta } from './mercadolibre.ts';
import { pedirDescuento, quitarDescuento, validarDescuento, listarDescuentos, listarDuenos, promoDe, promoRestantes, buenFinDe } from './descuentos.ts';
import { listarAltoValor, revisarConteo, ajustarExistencia, listarAjustes } from './conteo.ts';
import { rutaPedidos, noLaEncuentro, vencerPedidos, sentenciasDePedido, saldoDe, enPedido, VENDEDORA_EN_LINEA } from './pedidos.ts';
import { leerTransferencia, sentenciaTransferencia, respuestaClaveUsada, esChoqueDeClave, excedenteDe } from './transferencias.ts';
import { rutaVender } from './vender.ts';
import { avisoBusqueda } from './busqueda.ts';

interface FilaConfig {
  clave: string;
  valor: string;
}

interface FilaBorrador {
  id: string;
  codigo: string | null;
  nombre: string;
  categoria: string;
  marca: string;
  talla: string | null;
  precio_lista: number;
  precio: number;
  estado_fisico: string;
  estado_analisis: string;
  destino: string;
  stock: number;
  semana_ingreso: string;
  creado_en: string;
  upc?: string | null;
  foto_key: string;
  propietario: string;
  por_revisar?: number;
}

/**
 * El host del capturista ofrece Capturar, Buscar y Revisar (#446, Isaac 22/10).
 * Access autentica; rol, propietario y casilla siguen autorizando cada operación.
 * Ajustes y configuración no se abren aquí. Imprimir etiquetas sí (#440): la AE240 por Web Bluetooth,
 * con el mismo registro de enviadas que la PC para no repetir ninguna.
 */
const RUTAS_VENDEDOR = new Set(['/captura', '/foto.js', '/tallas.js', '/api/salud', '/sin-acceso', '/api/yo',
  // Escanear del manifiesto (Issue #365): el telefono ve nombre y precio de lo que escanea, nada mas.
  '/escanear', '/categorias.js', '/upc.js', '/cola-fotos.js', '/estados.js',
  '/inventario-celular.js', '/inventario-enfocado.js', '/foto-pendiente.js', '/camara-inventario.js',
  '/inventario-revisar.js', '/inventario-precio.js', '/sesiones.js', '/precios-ml.js', '/compartir.js',
  '/inventario-capturar.js', '/inventario-ropa.js', '/envio-etiquetas.js', '/semana.js',
  // Imprimir desde el celular (#440, Isaac 23/10): el motor y su pestaña; el permiso se cobra en la API.
  '/inventario-imprimir.js', '/imprimir-lote.js', '/registro-busqueda.js',
  '/inventario', '/inventario.css', '/inventario.js', '/inventario-ui.js', '/lector.js', '/ficha.js',
  '/venta.js', '/etiquetera.js', '/letreros.js', '/impresora.js', '/camara.js', '/vendor/html5-qrcode.min.js', '/ropa.js',
  // #459: imports de /inventario que faltaban (code128.js vía impresora.js; camara-pc.js por import() dinámico).
  '/code128.js', '/camara-pc.js',
  // Espejo de captura (#775): reglas del cliente; la API se permite abajo.
  '/espejo-captura.js',
  // #463: «Cerrar sesión» del menú de /inventario (import dinámico).
  '/cerrar-sesion.js',
  // #1076: pantalla dedicada para confirmar vitrina ML en piso.
  '/piso']);
const CORRECCION_CAPTURA = /^\/api\/borradores\/([^/]+)\/(existencia|talla|revision)$/;

export function permitidaParaVendedor(pathname: string, metodo: string): boolean {
  if (/^\/(inventario|pieza|piso)(?:\.html)?\/?$/.test(pathname)) return metodo === 'GET';
  if (pathname === '/api/ml/piso/confirmar' && metodo === 'POST') return true;
  if (pathname === '/api/ml/piso/resumen' && metodo === 'GET') return true;
  if (pathname === '/api/ml/piso/mias' && metodo === 'GET') return true;
  if (pathname === '/api/ml/piso/quitar' && metodo === 'POST') return true;
  if (pathname === '/api/piezas' || /^\/api\/piezas\/[^/]+$/.test(pathname) || /^\/api\/foto\/[^/]+$/.test(pathname)) return metodo === 'GET';
  if (/^\/api\/piezas\/[^/]+\/(existencia|confirmar-existencia|juntar|solicitud-precio|foto-principal)$/.test(pathname)) return metodo === 'POST';
  // Precios por revisar (#451): el servidor exige el rol de dueño para listar y resolver.
  if (pathname === '/api/solicitudes-precio') return metodo === 'GET';
  if (/^\/api\/solicitudes-precio\/[^/]+$/.test(pathname)) return metodo === 'POST';
  if (pathname === '/api/borradores' && metodo === 'GET') return true;
  if (pathname === '/api/familias' || pathname === '/api/recortes') return metodo === 'GET';
  if (/^\/api\/recortes\/[^/]+\/imagen$/.test(pathname)) return metodo === 'GET';
  if (/^\/api\/recortes\/[^/]+\/(aprobar|original|reintentar)$/.test(pathname)) return metodo === 'POST';
  if (/^\/api\/borradores\/[0-9a-f-]{36}$/.test(pathname)) return ['PATCH', 'DELETE'].includes(metodo);
  if (/^\/api\/borradores\/[^/]+\/(fusionar|analizar|imagen\/buscar)$/.test(pathname)) return metodo === 'POST';
  if (/^\/api\/borradores\/[^/]+\/imagen$/.test(pathname)) return metodo === 'PUT';
  if (pathname === '/api/captura/espejo') return metodo === 'GET' || metodo === 'PUT';   // #775: el celular también publica
  if (pathname === '/api/busqueda') return metodo === 'POST';   // #1094: el aviso de lo buscado en Buscar; el permiso por rol lo cobra la ruta
  // Aprobar lo capturado en entrenamiento (#1075): el servidor exige gerencia en cada llamada.
  if (pathname === '/api/aprobaciones') return metodo === 'GET';
  if (/^\/api\/aprobaciones\/(?:piezas|sumas)\/[0-9a-f-]{36}\/(?:aprobar|deshacer)$/i.test(pathname)) return metodo === 'POST';
  if (pathname === '/camara-remota' || pathname === '/camara-remota.js') return metodo === 'GET';
  if (pathname === '/api/camara/solicitud') return metodo === 'GET';
  if (/^\/api\/camara\/solicitud\/[^/]+\/(tomar|lista|cancelar)$/.test(pathname)) return metodo === 'POST';
  if (RUTAS_VENDEDOR.has(pathname)) {
    return metodo === 'GET';
  }
  // Corregir cuantas piezas son o la talla, desde el carrusel de la camara. El
  // handler limita a lo que esa persona capturo en las ultimas 24 h.
  if (CORRECCION_CAPTURA.test(pathname)) {
    return metodo === 'PATCH' || (pathname.endsWith('/revision') && ['GET', 'DELETE'].includes(metodo));
  }
  // Quien entra por la camara sin cuenta tambien tiene que poder pedirla.
  if (pathname === '/api/solicitudes/acceso') {
    return metodo === 'POST';
  }
  if (/^\/api\/manifiesto\/[^/]+$/.test(pathname)) {
    return metodo === 'GET';
  }
  if (/^\/api\/manifiesto\/[^/]+\/imagen$/.test(pathname)) return ['GET', 'POST', 'PUT'].includes(metodo);
  if (/^\/api\/manifiesto\/[^/]+\/imagen\/catalogo$/.test(pathname)) return metodo === 'GET';
  // UPC desconocido (#373): buscarlo y ver cómo va.
  if (pathname === '/api/borradores/upc/manual') return ['POST', 'PATCH'].includes(metodo);
  // Etiquetas desde el celular (#440): la calibración se lee pero no se cambia aquí; se asigna el código,
  // se reclama la etiqueta antes de mandarla y se suelta si no salió. Lo demás de /api/etiquetas es de la PC.
  if (pathname === '/api/calibracion') return metodo === 'GET';
  if (pathname === '/api/etiquetas') return metodo === 'POST';
  if (pathname === '/api/etiquetas/enviadas') return ['POST', 'DELETE'].includes(metodo);
  if (pathname === '/api/etiquetas/pendientes') return metodo === 'GET';   // la lista corta de Imprimir (#493)
  if (pathname === '/api/etiquetas/deudas') return ['GET', 'POST', 'DELETE'].includes(metodo);   // etiquetas de un «+N» (#783): el celular que sumó las reclama; la automática las lee
  if (/^\/api\/borradores\/upc\/[^/]+$/.test(pathname)) return pathname.endsWith('/buscar') ? metodo === 'POST' : metodo === 'GET';
  return (pathname === '/api/borradores' || pathname === '/api/borradores/upc') && metodo === 'POST';
}

/** Todo ticket que se abre en una pantalla del sandbox (la caja, /reportes) dice que es de práctica (#821). */
const TICKET_PRACTICA = `.ventana-ticket::before { content: 'TICKET DE PRÁCTICA (SANDBOX) · no es una venta real'; display: block;
    background: #FFC400; color: #1a1f2b; font: 800 15px system-ui, sans-serif; text-align: center; padding: 6px 20px; }`;
const FRANJA_SANDBOX = `<style>${TICKET_PRACTICA}</style><div style="background:#D72B32;color:#fff;text-align:center;font:700 14px system-ui,sans-serif;padding:6px">
  SANDBOX · solo pruebas: aquí no se cobra de verdad ni se registran socios reales</div>`;
/**
 * Caja de práctica (#821): la caja del sandbox se distingue de la real a simple vista. La marca no se va al desplazarse, y cada ventana lleva la
 * suya porque un <dialog> modal tapa la página. Los botones conservan su color: lo que se practica es lo mismo que en la tienda.
 */
const RUTA_CAJA = /^\/caja(?:\.html)?\/?$/;
const FRANJA_PRACTICA = `<style>
  ${TICKET_PRACTICA}
  body { background: #FFE9A8; }
  #practica, body header { background: #5C3A00; }
  #practica { position: sticky; top: 0; z-index: 30; flex: none; text-align: center; padding: 3px 0;
    background: repeating-linear-gradient(-45deg, #1a1f2b 0 14px, #FFC400 14px 28px); }
  #practica span { display: inline-block; background: #FFC400; color: #1a1f2b; font: 700 14px/1.3 system-ui, sans-serif; padding: 1px 14px; }
  #practica b { font-size: 17px; letter-spacing: .08em; }
  dialog::before { content: 'PRÁCTICA (SANDBOX) · nada de esto es una venta real'; display: block; position: sticky; top: -18px; z-index: 2;
    margin: -18px -20px 12px; background: #FFC400; color: #1a1f2b; font: 800 15px system-ui, sans-serif; text-align: center; padding: 6px 20px; }
  dialog::backdrop, #dlg-dolarones::backdrop { background: #5C3A00B3; }
  #dialogo-cajero::backdrop { background: #5C3A00 !important; }
</style><div id="practica" role="note"><span><b>PRÁCTICA</b> · SANDBOX: ninguna venta es real; sin impresora ni cajón</span></div>`;

const ESTADOS_FISICOS = new Set(ESTADOS.map(([estado]) => estado));

// #733: pasar a D (caducidad) con la publicación de Mercado Libre activa la dejaría a la venta. El UPDATE de cada camino
// lleva `SIN_ML_ACTIVA` (sin carrera); si no escribe, `rechazoPorMl` da el mensaje.
const ERROR_ML_ACTIVA = 'Pausa primero su publicación de Mercado Libre.';
const SIN_ML_ACTIVA = `not (? = 'caducado' and estado_fisico <> 'caducado'
  and exists (select 1 from ml_publicaciones m where m.producto_id = productos.id and m.estado = 'activa'))`;
async function rechazoPorMl(env: Env, id: string, nuevo: string, anterior: string): Promise<Response | null> {
  if (nuevo !== 'caducado' || anterior === 'caducado') return null;
  const activa = await env.DB.prepare("select 1 as x from ml_publicaciones where producto_id = ? and estado = 'activa'").bind(id).first();
  return activa ? json({ error: ERROR_ML_ACTIVA }, 409) : null;
}
// Transferencia: confirmada por Isaac como forma de pago; sin ella se capturaba
// como efectivo o tarjeta y descuadraba el corte (Issue #93).
const FORMAS_PAGO = new Set(['efectivo', 'tarjeta', 'transferencia', 'mixto']);
const estacionValida = (valor: unknown, tienda: string): valor is string =>
  typeof valor === 'string' && cajasDe(tienda).includes(valor);
// R3: captura, «+N», suma por UPC, fusión, descarte y ajustes de Soledad. Una cuenta de sucursal no captura. (`/api/conteo/ajustes` ya no va aquí: #798
// lo hace actuar sobre la existencia de la tienda de la cuenta.)
const CAPTURA_SOLEDAD = /^\/api\/(?:borradores|piezas|ropa-ia)(?:\/.*)?$/;
/**
 * #1161: gerencia con tienda de sucursal sí ajusta la existencia de una SUCURSAL (`tienda` en POST /api/piezas/:id/existencia, que piezas.ts ya
 * reserva al dueño; es el ajuste de bultos.html al recibir). Soledad sigue cerrada para toda cuenta de sucursal (R3 de #793).
 */
async function ajusteDeSucursal(request: Request, pathname: string, usuario: Usuario | null): Promise<boolean> {
  if (request.method !== 'POST' || !usuario?.activo || !usuario.roles.includes('dueno') || !/^\/api\/piezas\/[^/]+\/existencia$/.test(pathname)) return false;
  const cuerpo = (await request.clone().json().catch(() => null)) as { tienda?: unknown } | null;
  return esTienda(cuerpo?.tienda) && cuerpo.tienda !== TIENDA_CENTRAL;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FOTO_MAX_BYTES = 6 * 1024 * 1024;
const textoCapturaRopa = (valor: unknown) => typeof valor === 'string' && valor.trim().length <= 40 && !/[\r\n]/.test(valor);
// nombreRopa / partesDeNombre (public/ropa.js, #714): el paquete ×N vive solo en el nombre; las respuestas llevan `prenda` y `paquete`.
/** Paquete del formulario: ausente, vacío o 0 = sin paquete; si viene, entero de 2 a 24. null = inválido. */
const paqueteDe = (valor: unknown): number | null => {
  if (valor === undefined || valor === null || valor === '' || valor === 0 || valor === '0') return 0;
  const n = typeof valor === 'number' ? valor : /^\d{1,3}$/.test(String(valor)) ? Number(valor) : NaN;
  return paqueteValido(n) ? n : null;
};
const capturaRopaDisponible = (env: Env) => !env.AMBIENTE || env.AMBIENTE === 'produccion' || env.AMBIENTE === 'sandbox';

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function leerConfig(env: Env): Promise<Record<string, string>> {
  const { results } = await env.DB.prepare('select clave, valor from config').all<FilaConfig>();
  return Object.fromEntries(results.map((fila) => [fila.clave, fila.valor]));
}

/** ?buscar=1 fuerza la busqueda web en una pieza; ?buscar=0 la apaga. */
function busquedaPedida(url: URL): boolean | undefined {
  const pedido = url.searchParams.get('buscar');
  return pedido === null ? undefined : pedido === '1';
}

function modeloPedido(url: URL, env: Env): Modelo {
  const pedido = url.searchParams.get('modelo');
  if (pedido === 'gemini' || pedido === 'claude') {
    return pedido;
  }
  return modeloPorDefecto(env);
}

/**
 * Guarda la foto y el borrador. Idempotente por id: el telefono genera el id
 * antes de subir, asi que un reintento tras una red caida no duplica la pieza.
 */
async function crearBorrador(request: Request, env: Env, ctx: ExecutionContext, url: URL, correo: string): Promise<Response> {
  const formulario = await request.formData();
  const id = String(formulario.get('id') ?? '');
  const estadoFisico = String(formulario.get('estado_fisico') ?? 'nuevo');
  // Muchas piezas vienen repetidas: una foto puede representar varias.
  const cantidad = Math.min(999, Math.max(1, Math.round(Number(formulario.get('cantidad') ?? 1)) || 1));
  const foto = formulario.get('foto');
  const upcCrudo = formulario.get('upc');
  const upc = !formulario.has('upc') ? null : upcCrudo === SIN_CODIGO ? SIN_CODIGO : codigoLeido(upcCrudo);
  if (formulario.has('upc') && upcCrudo !== SIN_CODIGO && !normalizarUpc(upc)) return json({ error: 'Código de barras inválido.' }, 400);
  const talla = String(formulario.get('talla') ?? '').trim() || null;
  const precioRopa = formulario.has('precio_ropa') ? Number(formulario.get('precio_ropa')) : null;
  const prendaRaw = formulario.get('prenda') ?? '';
  const marcaRaw = formulario.get('marca') ?? '';
  const prenda = typeof prendaRaw === 'string' ? prendaRaw.trim() : '\n';
  const marca = typeof marcaRaw === 'string' ? marcaRaw.trim() : '\n';
  const paquete = paqueteDe(formulario.get('paquete'));

  if (!UUID.test(id)) {
    return json({ error: 'Identificador invalido.' }, 400);
  }
  if (!ESTADOS_FISICOS.has(estadoFisico)) {
    return json({ error: 'Estado fisico invalido.' }, 400);
  }
  if (talla !== null && !tallaValida(talla)) {
    return json({ error: 'Talla invalida.' }, 400);
  }
  // Ropa sin código (#714): los escalones los usa cualquiera; un precio libre (entero de centavos > 0) solo quien fija precios (dueño).
  if (precioRopa !== null && (!capturaRopaDisponible(env) || !Number.isSafeInteger(precioRopa) || precioRopa <= 0)) {
    return json({ error: 'Precio de ropa invalido.' }, 400);
  }
  if (paquete === null) {
    return json({ error: 'Paquete invalido: de 2 a 24 piezas.' }, 400);
  }
  if (!textoCapturaRopa(prendaRaw) || (prenda && !PRENDAS_ROPA.includes(prenda)) || !textoCapturaRopa(marcaRaw)) {
    return json({ error: 'Prenda o marca invalida.' }, 400);
  }
  if (!(foto instanceof File) || foto.size === 0) {
    return json({ error: 'Falta la foto.' }, 400);
  }
  if (foto.size > FOTO_MAX_BYTES) {
    return json({ error: 'La foto pesa demasiado.' }, 413);
  }

  const usuario = await leerUsuario(env, correo);
  const propietario = propietarioDe(usuario);
  const porAprobar = esEntrenamiento(usuario) ? 1 : 0;   // #1075: lo que captura una cuenta en entrenamiento nace por aprobar
  // 400 y no 403: un 403 detiene la cola de fotos del celular como si hubiera vencido la sesión.
  if (precioRopa !== null && !PRECIOS_ROPA.includes(precioRopa) && !autorizarPrecio(usuario, { codigo: null, preciadaPorSistema: true })) {
    return json({ error: 'Solo gerencia escribe un precio fuera de los escalones de ropa.' }, 400);
  }
  const existente = await env.DB.prepare('select id, nombre, precio, estado_fisico, estado_analisis, stock, talla, propietario, foto_key from productos where id = ?')
    .bind(id).first<{ estado_analisis: string; propietario: string; foto_key: string }>();
  if (existente && existente.propietario !== propietario) return json({ error: 'Pieza no encontrada.' }, 404);
  if (existente?.estado_analisis === 'descartado' || (precioRopa !== null && existente && formulario.get('solo_foto') !== '1')) {
    return json(existente, 201);
  }

  // #1075: una cuenta en entrenamiento no reescribe (foto, grado, talla) una pieza que no capturó o que gerencia ya aprobó. 400 y no 403 por la cola de fotos.
  if (porAprobar && existente && !await env.DB.prepare('select 1 as x from productos where id = ? and por_aprobar = 1 and capturado_por = ?').bind(id, correo).first()) {
    return json({ error: 'En entrenamiento solo se cambia lo que capturaste y gerencia aún no aprueba.' }, 400);
  }

  if (upc && !existente) {
    const sumada = await sumarUpc(id, upc, estadoFisico, claveTalla(talla), cantidad, env, correo, undefined, propietario);
    if (sumada) return sumada;
  }

  const fotoKey = `fotos/${id}.jpg`;
  // La foto se sube hasta confirmar la fila (#481): un 409 o una captura sumada no dejan objeto huérfano en R2.
  // Si el put falla, el reintento del mismo id repite el alta (idempotente) y sube la foto.
  const subirFoto = () => env.FOTOS.put(fotoKey, foto.stream(), { httpMetadata: { contentType: 'image/jpeg' } });

  // Foto de respaldo del escáner: conserva identidad y precio conocidos, sin otro análisis.
  // Con edición de la tarjeta (#461) se enruta igual que la tarjeta: precioDeManifiesto no exige foto en la pieza del catálogo (#402).
  const edicion = formulario.has('nombre') || formulario.has('precio');
  if (upc && propietario === 'dolaron' && (
    await env.DB.prepare('select upc from manifiesto where upc = ?').bind(normalizarUpc(upc)).first()
    || (edicion && !((await precioDeManifiesto(upc, env)) instanceof Response))
    || await env.DB.prepare(`select id from productos where ltrim(upc, '0') = ? and propietario = 'dolaron'
      and foto_key <> '' and estado_analisis = 'listo' and precio > 0 limit 1`).bind(normalizarUpc(upc)).first()
  )) {
    const alta = (conEdicion: boolean) => capturarPorUpc(new Request('https://local/api/borradores/upc', {
      method: 'POST', body: JSON.stringify({ id, upc, stock: cantidad, estado_fisico: estadoFisico,
        // capturarPorUpc autoriza la edición igual que POST /api/borradores/upc.
        ...(talla ? { talla } : {}),
        ...(conEdicion && typeof formulario.get('nombre') === 'string' ? { nombre: formulario.get('nombre') } : {}),
        ...(conEdicion && formulario.has('precio') ? { precio: Number(formulario.get('precio')) } : {}) }),
    }), env, correo, undefined, true);   // #573: una foto no libera la etiqueta; la libera «Guardar» en la tarjeta de revisión (en entrenamiento, gerencia: #1075)
    let respuesta = await alta(true);
    // Una edición no autorizada se descarta y se guarda con los valores del manifiesto: un 403 aquí
    // detendría la cola de fotos con «Tu sesión venció». El 403 va antes de cualquier escritura.
    if (respuesta.status === 403 && edicion) respuesta = await alta(false);
    if (respuesta.ok) {
      const guardada = await respuesta.clone().json() as { id: string; existente?: boolean };
      // #549: capturaUpcGuardada responde la pieza del mismo id sin `existente` (reintento del alta). Si esa pieza ya tiene
      // foto (la del catálogo o una propia), esta subida no es un reintento: no se pisa. Reemplazar es `solo_foto`.
      if (!guardada.existente && !existente?.foto_key) {
        await subirFoto();
        await env.DB.prepare("update productos set foto_key = ? where id = ? and foto_key = ''").bind(fotoKey, guardada.id).run();
        await reevaluarFotoOficial(env, guardada.id);
      }
    }
    return respuesta;
  }

  // "Retomar foto" del admin: solo cambia la imagen. Existencia, talla, estado y
  // lo que el dueno ya corrigio se quedan; para volver a analizar esta "Reintentar
  // analisis". La camara no manda esta marca: su reenvio si actualiza todo.
  if (formulario.get('solo_foto') === '1') {
    // #1075: una cuenta en entrenamiento solo cambia la foto de lo que ella capturó y gerencia aún no aprueba.
    const { meta } = await env.DB.prepare(`update productos set foto_key = ?, actualizado_en = ?, recorte_estado=case when recorte_estado='original' then 'original' else null end, recorte_fecha=null, recorte_revision=null where id = ?
      and (? = 0 or (por_aprobar = 1 and capturado_por = ?))`)
      .bind(fotoKey, new Date().toISOString(), id, porAprobar, correo)
      .run();
    if (meta.changes) { await subirFoto(); await reevaluarFotoOficial(env, id); await reiniciarRecorte(env, id); await reiniciarPortada(env, id); }
    if (meta.changes > 0) return json({ id });
  }

  // El correo verificado de quien sube la foto (ver cuentas.ts): de el salen
  // las sesiones de captura y la correccion de existencia desde el carrusel.
  const capturadoPor = correo;

  const ahora = new Date();
  if (precioRopa !== null) {
    // El reenvío de una foto conserva el precio revisado, el código y el stock ya vendido.
    await env.DB.prepare(
      `insert into productos (id, nombre, marca, categoria, precio, estado_analisis, destino, semana_ingreso,
                              estado_fisico, stock, talla, foto_key, capturado_por, creado_en, actualizado_en, propietario, por_revisar, por_aprobar)
       values (?, ?, ?, 'ropa', ?, 'listo', 'etiqueta', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
       on conflict (id) do nothing`,
    ).bind(id, nombreRopa(prenda, marca, paquete), marca, precioRopa, semanaIngreso(ahora), estadoFisico, cantidad, talla, fotoKey,
      capturadoPor, ahora.toISOString(), ahora.toISOString(), propietario, porAprobar).run();
    await subirFoto();
    const guardada = await env.DB.prepare('select id, nombre, marca, precio, estado_fisico, estado_analisis, stock, talla, codigo, por_revisar from productos where id = ?')
      .bind(id).first<{ estado_analisis: string; nombre: string; marca: string; codigo: string | null }>();
    if (guardada?.estado_analisis === 'descartado' && !guardada.codigo) await env.FOTOS.delete(fotoKey);
    return json(guardada ? { ...guardada, ...partesDeNombre(guardada.nombre, guardada.marca) } : guardada, 201);
  }
  const fotoGuardada = await env.DB.prepare(
    `insert into productos (id, semana_ingreso, estado_fisico, stock, talla, foto_key, capturado_por, creado_en, actualizado_en, propietario, upc, por_revisar, por_aprobar)
     select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?
     where (exists (select 1 from productos where id = ?) or ? = ''
       or not exists (select 1 from productos where ${MISMO_UPC} and id <> ?))
       and not exists (select 1 from conteo_ajustes where id = ?)
     -- El stock no se toca: el reenvio de una foto no repone lo que la caja ya vendio (#312).
     on conflict (id) do update set
       estado_fisico = excluded.estado_fisico,
       talla = excluded.talla,
       foto_key = excluded.foto_key,
       -- #1204: foto nueva, pieza que se vuelve a mirar: también se borra lo puesto a mano.
       para = null,
       calzado = null,
       para_intentos = 0,
       recorte_estado = case when productos.recorte_estado='original' then 'original' else null end,
       recorte_revision = null,
       recorte_fecha = null,
       estado_analisis = 'pendiente',
       modificado_por = excluded.capturado_por,
       actualizado_en = excluded.actualizado_en
       where productos.estado_analisis <> 'descartado'
         and not (excluded.estado_fisico = 'caducado' and productos.estado_fisico <> 'caducado'
           and exists (select 1 from ml_publicaciones m where m.producto_id = productos.id and m.estado = 'activa'))
         and not exists (select 1 from productos otra where ${UPC_VISIBLE}
           and propietario = productos.propietario and ltrim(upc, '0') = ltrim(productos.upc, '0')
           and estado_fisico = excluded.estado_fisico and coalesce(talla, '') = coalesce(excluded.talla, '') and id <> productos.id)`,
  )
    .bind(id, semanaIngreso(ahora), estadoFisico, cantidad, talla, fotoKey, capturadoPor, ahora.toISOString(), ahora.toISOString(), propietario, upc, porAprobar,
      id, normalizarUpc(upc), propietario, normalizarUpc(upc), estadoFisico, claveTalla(talla), id, id)
    .run();
  if (!fotoGuardada.meta.changes) {
    const retenida = await env.DB.prepare('select upc, estado_analisis, estado_fisico from productos where id = ?')
      .bind(id).first<{ upc:string | null; estado_analisis:string; estado_fisico:string }>();
    if (retenida?.estado_analisis !== 'descartado') {
      const porMl = retenida ? await rechazoPorMl(env, id, estadoFisico, retenida.estado_fisico) : null;
      if (porMl) return porMl;
      if (!retenida && upc) {
        const sumada = await sumarUpc(id, upc, estadoFisico, claveTalla(talla), cantidad, env, correo, undefined, propietario);
        if (sumada) return sumada;
      }
      return await conflictoUpc(env, retenida?.upc || upc || '', estadoFisico, claveTalla(talla), propietario, id)
        ?? json({ error:'La pieza cambió o ese UPC ya existe con este grado. Revisa la pieza existente.' }, 409);
    }
  }
  await reiniciarRecorte(env, id);

  // Si descartaron la pieza mientras tanto, la foto recién subida no se queda sin fila.
  await subirFoto();
  await reevaluarFotoOficial(env, id);
  // Después de subir la foto: una portada que se esté generando ya ve la foto nueva y se descarta sola.
  await reiniciarPortada(env, id);
  const descartada = await env.DB.prepare("select id, estado_analisis, stock, codigo from productos where id = ? and estado_analisis = 'descartado'").bind(id).first<{ codigo: string | null }>();
  if (descartada) {
    if (!descartada.codigo) await env.FOTOS.delete(fotoKey);
    return json(descartada, 201);
  }

  // El analisis corre despues de responder: la camara nunca espera a la IA.
  ctx.waitUntil(analizarBorrador(id, env, modeloPedido(url, env), busquedaPedida(url)));

  return json({ id, estado_analisis: 'pendiente' }, 201);
}

/** Las columnas de la lista de piezas: la misma forma en `listarBorradores` y en `listarEtiquetasPendientes`. */
const COLUMNAS_LISTA = `id, codigo, nombre, categoria, marca, talla, precio_lista, precio, estado_fisico,
                           estado_analisis, destino, stock, semana_ingreso, capturado_por, creado_en, upc, foto_key, propietario,
                           etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen, por_revisar, por_aprobar, suma_por_aprobar`;

const LIMITE_PENDIENTES = 200;

/**
 * #1075: la pieza que nunca ha etiquetado y tiene un «+N» de entrenamiento sin aprobar (productos.suma_por_aprobar = 1) espera: su etiqueta normal
 * saldría con la existencia que incluye esas unidades, y ninguna etiqueta sale de lo capturado en entrenamiento antes de la aprobación. `p` = alias de productos.
 * Una pieza ya etiquetada no se frena: la deuda retenida es la que no sale, y reimprimir lo anterior sigue como siempre.
 */
const SIN_SUMA_RETENIDA = (p: string) => `${p}.suma_por_aprobar = 0`;

/**
 * #1161: la pieza tiene existencia en alguna tienda o en camino, no solo en Soledad. Una pieza que se mandó toda a una sucursal sigue
 * necesitando su etiqueta (cambio de precio, etiqueta caída): reimprimirla no toca existencia. `p` = alias de productos.
 */
const CON_EXISTENCIA = (p: string) => `${existenciaTotalSql(`${p}.stock`, `${p}.id`)} > 0`;

/**
 * Imprimir (#493): solo lo que falta por etiquetar, filtrado aqui y no en el telefono (antes bajaba hasta 2000 filas).
 * Pendiente = la lista de Imprimir (lista, de etiqueta, con precio y existencia) sin marca en `etiquetas_enviadas`, o
 * cuya marca ya no dice lo mismo que la pieza: la misma comparacion (precio, tachado, nombre y talla) que `reclamarEtiquetas`.
 * El grado no lo guarda la base: un cambio de grado despues de imprimir solo lo ve quien pide la lista completa.
 * Las 200 mas nuevas, en orden de captura (#417); al imprimir y recargar salen las siguientes.
 */
async function listarEtiquetasPendientes(env: Env, propietario: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    `select * from (select productos.rowid as fila, ${COLUMNAS_LISTA}
       from productos left join etiquetas_enviadas on producto_id = productos.id
       where sin_inventario = 0 and propietario = ? and estado_analisis = 'listo' and destino = 'etiqueta' and precio > 0 and ${CON_EXISTENCIA('productos')} and por_aprobar = 0
         and (producto_id is null or productos.stock > 0 or (etiqueta_precio = precio and etiqueta_precio_lista = case when precio_lista > precio then precio_lista else 0 end))
         and ${SIN_SUMA_RETENIDA('productos')} and (producto_id is null or etiqueta_precio <> precio
           or etiqueta_precio_lista <> case when precio_lista > precio then precio_lista else 0 end
           or etiqueta_nombre <> trim(nombre) or etiqueta_talla <> trim(coalesce(talla, '')))
       order by creado_en desc, productos.rowid desc limit ${LIMITE_PENDIENTES}) order by creado_en asc, fila asc`,
  ).bind(propietario).all<FilaBorrador & { fila: number }>();
  return json(await conExistencia(env, results.map(({ fila: _, ...pieza }) => pieza)));
}

async function listarBorradores(url: URL, env: Env, propietario: string, soloDe = ''): Promise<Response> {   // soloDe (#1075): una cuenta en entrenamiento solo ve lo que ella capturó
  const estado = url.searchParams.get('estado');
  const desde = url.searchParams.get('desde');
  // `cambios`: solo lo modificado despues (indice de la migracion 038), con las descartadas
  // para que la pantalla las quite. Es lo que pide /etiquetas cada 30 s en automatica.
  const cambios = url.searchParams.get('cambios');
  for (const fecha of [desde, cambios]) {
    if (fecha !== null && (!Number.isFinite(Date.parse(fecha)) || new Date(fecha).toISOString() !== fecha)) {
      return json({ error: 'Fecha de captura invalida.' }, 400);
    }
  }
  // Los botes son productos para la caja, no piezas que revisar.
  // Orden de captura (mas vieja primero), no de llegada: las piezas se quedan
  // fisicamente donde se capturaron hasta que se les pega su etiqueta, asi que
  // el orden de la pantalla tiene que ser el mismo que el de la mesa o se
  // vuelve un rompecabezas saber que etiqueta es de que pieza.
  // Las 2000 mas nuevas, en orden de captura (#417): con `asc limit` se quedaban fuera las recien capturadas.
  // Empates de hora: la fila (rowid) desempata igual que antes.
  // etiqueta_*: lo que dice la etiqueta ya enviada, desde la PC o el celular (#440); null si no ha salido.
  // DAT-05 (#1161): la lista completa (sin filtros) trae además TODA pieza sin código, aunque no esté entre las 2000: una pieza vieja sin
  // precio o sin etiqueta ya no desaparece de Revisar cuando la tienda pasa de 2000 piezas.
  const atoradas = !estado && !desde && !cambios;
  const consulta = `select ${COLUMNAS_LISTA}
                    from productos left join etiquetas_enviadas on producto_id = productos.id
                    where productos.rowid in (select rowid from productos
                    where sin_inventario = 0 and propietario = ? ${soloDe ? 'and capturado_por = ?' : ''} ${cambios ? 'and actualizado_en > ?' : "and estado_analisis <> 'descartado'"}
                      ${estado ? 'and estado_analisis = ?' : ''} ${desde ? 'and creado_en >= ?' : ''}
                    order by creado_en desc, rowid desc limit 2000)${atoradas ? ` or productos.rowid in (select rowid from productos
                    where sin_inventario = 0 and propietario = ? ${soloDe ? 'and capturado_por = ?' : ''} and estado_analisis <> 'descartado' and (codigo is null or codigo = ''))` : ''}
                    order by creado_en asc, productos.rowid asc`;
  const filtros = [propietario, ...(soloDe ? [soloDe] : []), ...(cambios ? [cambios] : []), ...(estado ? [estado] : []), ...(desde ? [desde] : []),
    ...(atoradas ? [propietario, ...(soloDe ? [soloDe] : [])] : [])];
  const sentencia = env.DB.prepare(consulta).bind(...filtros);
  const { results } = await sentencia.all<FilaBorrador>();
  return json(await conExistencia(env, results));   // #1161: /etiquetas ve también lo que está en una sucursal o en camino
}

const CATEGORIAS = new Set(CLAVES_CATEGORIA);

/** Etiqueta individual, o una banda de una familia del propietario de la pieza que existe en la tabla `familias`. */
async function destinoValido(destino: string, env: Env, propietario: string, extras: readonly number[] = []): Promise<boolean> {
  if (destino === 'etiqueta') return true;
  if (!esDestinoBanda(destino, extras)) return false;
  const prefijo = /^banda_([a-z]+)/.exec(destino)![1];
  // Solo una familia del mismo propietario que la pieza (#694): FEP no usa las bandas de la tienda ni al reves.
  return (await env.DB.prepare('select 1 from familias where prefijo = ? and propietario = ?').bind(prefijo, propietario).first()) !== null;
}

/**
 * Correcciones del admin. Solo llegan los campos que cambiaron; si no viene un
 * precio explicito, se recalcula con la configuracion vigente.
 * Con etiqueta (codigo) la pieza ya esta a la venta con ese precio impreso: solo
 * el dueno lo cambia (Issue #75). Antes de etiquetar, poner precio es parte de la captura.
 * Una pieza ya `listo` es vendible: con `existencia` (el PATCH del admin y de Revisar) su `stock` exige `stock_esperado`
 * (lo que vio quien corrige), es condicional y deja renglón en conteo_ajustes (#473, igual que #468). Sin `existencia`
 * (alta manual y su reintento, solicitudes de precio) la escritura directa nunca toca una `listo`.
 */
async function corregirBorrador(id: string, cambios: Record<string, unknown>, env: Env, usuario: Usuario | null, captura?: { correo: string; upc: string }, precioEsperado?: number, cierraSolicitudPor?: string, solicitudId?: string, existencia?: { ctx: ExecutionContext; correo: string }): Promise<Response> {
  if (!UUID.test(id)) {
    return json({ error: 'Identificador invalido.' }, 400);
  }
  const fila = await env.DB.prepare(
    "select nombre, categoria, marca, talla, precio_lista, precio, estado_fisico, destino, stock, codigo, upc, propietario, estado_analisis, por_revisar, para, calzado from productos where id = ? and estado_analisis <> 'descartado'",
  )
    .bind(id)
    .first<FilaBorrador & { codigo: string | null; estado_analisis: string; por_revisar: number; para: string | null; calzado: number | null }>();
  if (!fila) {
    return json({ error: 'La pieza no existe.' }, 404);
  }
  // Bitácora (#485): quien cambia la pieza. Sin sesión ni captura (no ocurre hoy) queda 'sistema'.
  const por = usuario?.correo ?? captura?.correo ?? existencia?.correo ?? cierraSolicitudPor ?? 'sistema';
  if (Object.keys(cambios).length === 1 && cambios.upc !== undefined) return corregirUpc(env, id, cambios.upc, fila.propietario, por);
  if (cambios.upc !== undefined && !upcValido(cambios.upc)) return json({ error:'Código de barras inválido.' }, 400);
  const upc = cambios.upc === undefined ? fila.upc : String(cambios.upc).trim();

  const nombre = cambios.nombre === undefined ? fila.nombre : decodificarNombre(String(cambios.nombre)).slice(0, 120);
  const categoria = cambios.categoria === undefined ? fila.categoria : String(cambios.categoria);
  const marca = cambios.marca === undefined ? fila.marca : String(cambios.marca).trim().slice(0, 60);
  const talla = cambios.talla === undefined ? fila.talla : String(cambios.talla).trim() || null;
  const estadoFisico = cambios.estado_fisico === undefined ? fila.estado_fisico : String(cambios.estado_fisico);
  const precioLista = cambios.precio_lista === undefined ? fila.precio_lista : Math.round(Number(cambios.precio_lista));
  const stock = cambios.stock === undefined ? fila.stock : Math.round(Number(cambios.stock));
  // #1204: corrección a mano de para quién / calzado; sin el campo no se toca (null en el coalesce).
  const para = cambios.para === undefined ? null : String(cambios.para);
  if (cambios.calzado !== undefined && cambios.calzado !== 0 && cambios.calzado !== 1) return json({ error: 'Calzado inválido.' }, 400);
  const calzado = cambios.calzado === undefined ? null : Number(cambios.calzado);
  if (para !== null && !PARA_QUIEN.includes(para)) return json({ error: 'Para quién inválido.' }, 400);
  // Juntos: el relleno solo mira `para`, así que un `calzado` en blanco se quedaría así para siempre.
  if ((para !== null || calzado !== null) && (!(para ?? fila.para) || (calzado ?? fila.calzado) === null)) {
    return json({ error: PARA_Y_CALZADO }, 400);
  }

  if (categoria && !CATEGORIAS.has(categoria)) {
    return json({ error: 'Categoria invalida.' }, 400);
  }
  if (!ESTADOS_FISICOS.has(estadoFisico)) {
    return json({ error: 'Estado fisico invalido.' }, 400);
  }
  const verificarUpc = cambios.upc !== undefined || estadoFisico !== fila.estado_fisico || claveTalla(talla) !== claveTalla(fila.talla);
  const conflicto = verificarUpc ? await conflictoUpc(env, upc || '', estadoFisico, claveTalla(talla), fila.propietario, id) : null;
  if (conflicto) return conflicto;
  if (talla !== null && !tallaValida(talla)) {
    return json({ error: 'Talla invalida.' }, 400);
  }
  if (!Number.isSafeInteger(precioLista) || precioLista < 0) {
    return json({ error: 'Precio de lista invalido.' }, 400);
  }
  // #969: el precio de lista también fija el precio (la fórmula): cambiarlo es escribir un precio.
  if (cambios.precio_lista !== undefined && precioLista !== fila.precio_lista && !esGerencia(usuario)) {
    return json({ error: SOLO_GERENCIA_PRECIO }, 403);
  }
  if (!Number.isFinite(stock) || stock < (captura ? 1 : 0) || stock > 999
      || (captura && cambios.stock !== undefined && !Number.isInteger(Number(cambios.stock)))) {
    return json({ error: 'Existencia invalida.' }, 400);
  }
  // #473: en una `listo` la existencia se escribe aparte (condicional y auditada), y solo si coincide con la que vio quien corrige.
  const listoAlLeer = fila.estado_analisis === 'listo';
  const esperado = cambios.stock_esperado;
  const aparte = !!existencia && listoAlLeer && cambios.stock !== undefined;
  const stockVencido = (actual: number, aviso = '') => json({ error: `${aviso}La existencia cambió desde que la abriste (venta, apartado o ajuste): ahora hay ${actual}. Revísala y vuelve a intentar.`, stock: actual }, 409);
  if (aparte && (typeof esperado !== 'number' || esperado !== fila.stock)) return stockVencido(fila.stock);

  const config = await leerConfig(env);
  const extrasBanda = parsearMontosExtra(config.bandas_extra);
  let precio: number;
  let destino: string;

  // #708: cambiar el grado de una pieza ya capturada sin escribir precio recalcula con la banda del grado nuevo.
  // Sin precio de lista, o en una banda (su precio es el de la banda), se conserva el precio.
  const porGrado = cambios.precio === undefined && estadoFisico !== fila.estado_fisico;
  // #733: grado D = merma sin precio. Pasar a D no pide precio al dueño; la pieza queda en $0 y nunca se vende.
  const esCaducado = estadoFisico === 'caducado';
  let precioPedido = null as number | null, notaPedido = 'Por cambio de grado';
  // #1061: quien no autoriza el precio de una pieza ya preciada guarda lo demás (grado, nombre…) y pide el precio nuevo a gerencia;
  // el destino también se queda como estaba (la banda llevaría su precio). Una pieza de banda no admite solicitud: solo gerencia la mueve.
  const pedirPrecio = (nuevo: number, nota: string): Response | null => {
    if (fila.destino !== 'etiqueta') return json({ error: 'Solo gerencia cambia el precio de una pieza de banda. Avisa a gerencia.' }, 403);
    precioPedido = nuevo; notaPedido = nota; precio = fila.precio; destino = fila.destino;
    return null;
  };
  if (cambios.precio === undefined) {
    const calculado = calcularPrecio({ precioLista, categoria, estadoFisico, config });
    destino = cambios.destino === undefined ? calculado.destino : String(cambios.destino);
    precio = porGrado && (precioLista <= 0 || esDestinoBanda(destino, extrasBanda)) ? fila.precio : calculado.precio;
    // #479/#1061: grado, «Recalcular» o cambio de banda sin precio escrito: el precio nuevo se pide.
    if (!esCaducado && precio !== fila.precio && !autorizarPrecio(usuario, fila)) {
      const error = pedirPrecio(precio, porGrado ? 'Por cambio de grado' : 'Por recálculo');
      if (error) return error;
    }
  } else {
    precio = Math.round(Number(cambios.precio));
    destino = cambios.destino === undefined ? fila.destino : String(cambios.destino);
    if (!Number.isSafeInteger(precio) || precio < 0) {
      return json({ error: 'Precio invalido.' }, 400);
    }
    // #969: un precio escrito solo lo acepta gerencia; repetir el actual no cuenta. El escalón de ropa sin código se elige al capturar
    // (pieza sin precio); cambiarlo después (#1061) es una solicitud.
    const escalonRopa = categoria === 'ropa' && !normalizarUpc(upc) && PRECIOS_ROPA.includes(precio);
    if (!esCaducado && precio !== fila.precio && !escalonRopa && !esGerencia(usuario)) return json({ error: SOLO_GERENCIA_PRECIO }, 403);
    if (!esCaducado && precio !== fila.precio && escalonRopa && !autorizarPrecio(usuario, fila)) {
      const error = pedirPrecio(precio, 'Escalón de ropa distinto');
      if (error) return error;
    }
    if (esDestinoBanda(destino, extrasBanda)) {
      // Banda: manda el precio de la banda. Etiqueta: el precio tecleado por el dueno se respeta tal cual.
      precio = ajustarManual({ precio, destino: destino as Destino, config });
    }
    // Misma regla que en el calculo automatico: el precio de venta nunca queda
    // por encima del precio de lista.
    if (precioLista > 0 && precio > precioLista) {
      return json({ error: 'El precio de venta no puede ser mayor al precio de lista.' }, 400);
    }
  }

  if (esCaducado) precio = 0;
  if (!await destinoValido(destino, env, fila.propietario, extrasBanda)) {
    return json({ error: 'Destino invalido.' }, 400);
  }
  // Guardar deja la pieza `listo`: una etiqueta sin nombre o sin precio bloquearia la cola de impresion (#335).
  // La D no tiene precio ni se imprime: solo necesita nombre.
  if (destino === 'etiqueta' && (!nombre.trim() || (precio <= 0 && !esCaducado))) {
    return json({ error: 'Una pieza con etiqueta necesita nombre y un precio mayor a cero para quedar lista.' }, 400);
  }
  // Mismo precio y otro destino: la banda pone el suyo (ajustarManual). Quien no autoriza el precio lo pide en vez de aplicarlo.
  if (precio !== fila.precio && !esCaducado && !autorizarPrecio(usuario, fila)) {
    const error = pedirPrecio(precio, `Pasar a ${esDestinoBanda(destino, extrasBanda) ? 'banda' : 'etiqueta'} $${precio / 100}`);
    if (error) return error;
  }

  const ahora = new Date().toISOString();
  const actualizar = env.DB.prepare(
    `update productos set nombre = ?, categoria = ?, marca = ?, talla = ?, precio_lista = ?, precio = ?,
                          estado_fisico = ?, destino = ?, stock = case when estado_analisis <> 'listo' then coalesce(?, stock) else stock end, estado_analisis = 'listo', actualizado_en = ?
                          , upc = ?, modificado_por = ?, para = coalesce(?, para), calzado = coalesce(?, calzado) ${captura ? `, codigo = ${CODIGO_NUEVO}` : ''}
     where id = ?
       and estado_analisis <> 'descartado'
       and (? = 0 or ? = '' or not exists (select 1 from productos where ${MISMO_UPC} and id <> ?))
       and upc is ? and estado_fisico = ? and ${SIN_ML_ACTIVA}
       ${captura ? `and capturado_por = ? and upc = ? and propietario = 'dolaron'
         and estado_analisis in ('pendiente', 'error') and (codigo is null or codigo = '')
         and not exists (select 1 from venta_lineas where producto_id = productos.id)` : ''}
       ${precioEsperado === undefined ? '' : 'and precio = ?'}
       ${solicitudId ? `and destino = 'etiqueta' and sin_inventario = 0
         and exists (select 1 from solicitudes_precio where id = ? and producto_id = productos.id
           and propietario = productos.propietario and estado = 'pendiente')` : ''}
     returning stock`,
  )
    .bind(nombre, categoria, marca, talla, precioLista, precio, estadoFisico, destino,
      // Sin `stock` en el cuerpo no se toca: la caja pudo vender piezas desde que se abrio la ficha. Una `listo` tampoco (#473).
      cambios.stock === undefined || listoAlLeer ? null : stock, ahora, upc ?? null, por, para, calzado, id,
      verificarUpc ? 1 : 0, normalizarUpc(upc), fila.propietario, normalizarUpc(upc), estadoFisico, claveTalla(talla), id,
      fila.upc ?? null, fila.estado_fisico, estadoFisico, ...(captura ? [captura.correo, captura.upc] : []),
      ...(precioEsperado === undefined ? [] : [precioEsperado]), ...(solicitudId ? [solicitudId] : []));
  // #451: si el dueño cambia el precio por esta vía y había una solicitud pendiente, se cierra en el mismo batch,
  // solo si la pieza sigue viva y el precio de verdad cambia.
  let guardada: { stock: number } | undefined | null;
  if (cierraSolicitudPor && (solicitudId || precio !== fila.precio)) {
    const [actualizada, cerrada] = await env.DB.batch([
      actualizar,
      // Cero filas no aborta el batch: changes() impide cerrar si el UPDATE no pasó sus guardas.
      env.DB.prepare(`update solicitudes_precio set estado = 'aplicada', precio_nuevo = ?, resuelto_por = ?, resuelto_en = ?
        where producto_id = ? and estado = 'pendiente' and changes() = 1
          ${solicitudId ? 'and id = ?' : ''}
          and exists (select 1 from productos where id = ? and precio = ? and actualizado_en = ?)`)
        .bind(precio, cierraSolicitudPor, ahora, id, ...(solicitudId ? [solicitudId] : []), id, precio, ahora),
    ]);
    guardada = actualizada.results?.[0] as { stock: number } | undefined;
    if (solicitudId && cerrada.meta.changes !== 1) guardada = undefined;
  } else guardada = await actualizar.first<{ stock: number }>();

  // `precioEsperado` (#451): el precio solo cambia si sigue valiendo lo que vio quien lo cambia.
  if (!guardada) {
    const porMl = await rechazoPorMl(env, id, estadoFisico, fila.estado_fisico);
    if (porMl) return porMl;
  }
  if (!guardada) return precioEsperado !== undefined ? json({ error: 'El precio de la pieza cambió. Revisa el precio actual.' }, 409)
    : await conflictoUpc(env, upc || '', estadoFisico, claveTalla(talla), fila.propietario, id) ?? json({ error: 'La pieza cambió o ya fue eliminada.' }, 409);
  // Otro proceso la dejó `listo` entre la lectura y el UPDATE: el guardado no escribió su existencia (#473).
  if (!listoAlLeer && cambios.stock !== undefined && guardada.stock !== stock)
    return stockVencido(guardada.stock, 'Los demás datos se guardaron, pero la pieza quedó lista mientras corregías. ');
  if (aparte && stock !== esperado) {
    const ajuste = await escribirExistencia(env, existencia.ctx, { id, propietario: fila.propietario, folio: crypto.randomUUID(),
      delta: stock - (esperado as number), motivo: 'correccion', correo: existencia.correo, esperado: esperado as number });
    if (!ajuste) {
      const actual = await env.DB.prepare('select stock from productos where id = ?').bind(id).first<{ stock: number }>();
      return stockVencido(actual?.stock ?? guardada.stock, 'Los demás datos se guardaron, pero no la existencia. ');
    }
    guardada.stock = ajuste.despues;
  }
  const salida = { id, nombre, categoria, marca, talla, upc, precio_lista: precioLista, precio, estado_fisico: estadoFisico, destino, stock: guardada.stock,
    ...(para === null ? {} : { para }), ...(calzado === null ? {} : { calzado }) };
  if (precioPedido === null) return json(salida);
  const pedida = await crearSolicitud(env, id, fila.propietario, por, { id: crypto.randomUUID(), sentido: precioPedido > fila.precio ? 'subir' : 'bajar', sugerido: precioPedido, nota: notaPedido });
  // 409 = ya había una pendiente de esta pieza: el dueño ya la tiene. Otro error: lo demás quedó guardado, el precio no.
  const error = pedida.status === 409 || pedida.ok ? '' : (await pedida.json().catch(() => ({})) as { error?: string }).error ?? 'No se pudo pedir el cambio de precio.';
  return json({ ...salida, solicitud_precio: !error, aviso: error || `${notaPedido === 'Por cambio de grado' ? 'Grado guardado' : 'Cambios guardados'}. El precio nuevo se pidió a gerencia` });
}

/**
 * Captura a mano, sin foto (Issue #115; solo el dueno, ver cuentas.ts). Nace
 * como una pieza de la cola y pasa por la misma correccion: mismas
 * validaciones y mismo calculo de precio. Idempotente por id, como la foto.
 */
async function capturarManual(request: Request, env: Env, correo: string): Promise<Response> {
  return await altaManual((await request.json().catch(() => ({}))) as Record<string, unknown>, env, correo, null, await leerUsuario(env, correo));
}

async function altaManual(cuerpo: Record<string, unknown>, env: Env, correo: string, upc: string | null = null, usuario: Usuario | null = null): Promise<Response> {
  const id = String(cuerpo.id ?? '');
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (!String(cuerpo.nombre ?? '').trim()) return json({ error: 'Falta el nombre.' }, 400);
  const grado = String(cuerpo.estado_fisico ?? 'nuevo');
  // Grado D (#733): merma sin precio.
  if (grado !== 'caducado' && !(Number(cuerpo.precio_lista) > 0) && !(Number(cuerpo.precio) > 0)) {
    return json({ error: 'Escribe el precio de lista o el de venta.' }, 400);
  }
  const cantidad = Number(cuerpo.stock ?? 1);
  if (!ESTADOS_FISICOS.has(grado) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 999)
    return json({ error:'Grado o cantidad inválidos.' }, 400);
  const talla = claveTalla(cuerpo.talla);
  if (upc) {
    const sumada = await sumarUpc(id, upc, grado, talla, cantidad, env, correo);
    if (sumada) return sumada;
  }
  const ahora = new Date().toISOString();
  const { meta } = await env.DB.prepare(
    `insert into productos (id, semana_ingreso, capturado_por, creado_en, actualizado_en, upc, estado_fisico)
     select ?, ?, ?, ?, ?, ?, ? where (? = '' or not exists (select 1 from productos where ${MISMO_UPC} and id <> ?))
       and not exists (select 1 from conteo_ajustes where id = ?) on conflict (id) do nothing`,
  )
    .bind(id, semanaIngreso(new Date()), correo, ahora, ahora, upc, grado,
      normalizarUpc(upc), 'dolaron', normalizarUpc(upc), grado, talla, id, id)
    .run();
  if (!meta.changes && upc && !await env.DB.prepare('select id from productos where id = ?').bind(id).first())
    return await sumarUpc(id, upc, grado, talla, cantidad, env, correo) ?? json({ error:'La captura cambió. Reintenta.' }, 409);
  const respuesta = await corregirBorrador(id, cuerpo, env, usuario, upc === null ? undefined : { correo, upc });
  // Datos invalidos: no queda una pieza vacia (salvo que fuera un reintento de una ya guardada).
  if (!respuesta.ok && meta.changes > 0) await env.DB.prepare(`delete from productos where id = ?
    ${upc === null ? '' : "and estado_analisis = 'pendiente' and (codigo is null or codigo = '') and actualizado_en = ?"}`)
    .bind(id, ...(upc === null ? [] : [ahora])).run();
  if (!respuesta.ok) return respuesta;
  // El dueno la da de alta para venderla ya: sin codigo la caja no la recibe. Es
  // el mismo que le pondria Etiquetas, asi que la etiqueta impresa despues coincide.
  // Las de banda se cobran con el codigo de la banda.
  await env.DB.prepare(
    `update productos set codigo = ${CODIGO_NUEVO}, actualizado_en = ?, modificado_por = ?
     where id = ? and (codigo is null or codigo = '') and destino not like 'banda%'`,
  ).bind(new Date().toISOString(), correo, id).run();
  return json(await respuesta.json(), 201);
}

/** Sin foto desde el escáner (#399): misma corrección, identidad y precio autorizados en servidor. */
async function capturarManualEscaner(request: Request, env: Env, correo: string): Promise<Response> {
  const cuerpo = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!cuerpo || typeof cuerpo.id !== 'string' || !UUID.test(cuerpo.id)) return json({ error: 'Identificador inválido.' }, 400);
  if (request.method === 'PATCH') {
    return await corregirCaptura(cuerpo.id, 'existencia', new Request(request.url, { method: 'PATCH', body: JSON.stringify(cuerpo) }), env, correo, true);
  }
  const upc = cuerpo.upc === SIN_CODIGO ? SIN_CODIGO : codigoLeido(cuerpo.upc);
  if (cuerpo.upc !== SIN_CODIGO && !normalizarUpc(upc)) return json({ error: 'Código de barras inválido.' }, 400);
  const existente = await env.DB.prepare('select upc, capturado_por, propietario, estado_analisis, codigo from productos where id = ?')
    .bind(cuerpo.id).first<{ upc: string | null; capturado_por: string; propietario: string; estado_analisis: string; codigo: string | null }>();
  if (existente && (existente.propietario !== 'dolaron' || existente.capturado_por !== correo)) return json({ error: 'Pieza no encontrada.' }, 404);
  if (existente && existente.upc !== upc) return json({ error: 'El código no corresponde a esta pieza.' }, 409);
  if (existente?.estado_analisis === 'listo') {
    const guardada = await capturaUpcGuardada(cuerpo.id, upc, env, undefined, correo);
    if (guardada && !guardada.ok) return guardada;
    return await estadoDesconocido(cuerpo.id, env, correo, 201);
  }
  if (existente && (existente.codigo || existente.estado_analisis === 'descartado')) return json({ error: 'La pieza ya tiene etiqueta o se canceló.' }, 409);
  if (upc && await fichaDeManifiesto(normalizarUpc(upc), env)) return json({ error: 'Ese código sí está en la hoja: vuelve a escanearlo.' }, 409);
  // #969: una pieza sin registro se aparta para gerencia; solo gerencia le escribe precio (de venta o de lista).
  const usuario = await leerUsuario(env, correo);
  if ((cuerpo.precio !== undefined || cuerpo.precio_lista !== undefined) && !esGerencia(usuario)) return json({ error: SOLO_GERENCIA_PRECIO }, 403);
  const respuesta = await altaManual({ id: cuerpo.id, nombre: cuerpo.nombre, categoria: cuerpo.categoria,
    estado_fisico: cuerpo.estado_fisico, precio_lista: cuerpo.precio_lista, precio: cuerpo.precio,
    stock: cuerpo.stock, destino: 'etiqueta' }, env, correo, upc, usuario);
  // Otro reintento pudo terminarla mientras se validaban los datos; nunca repone stock.
  if (respuesta.ok && (await respuesta.clone().json() as { existente?: boolean }).existente) return respuesta;
  if (!respuesta.ok) {
    const guardada = await capturaUpcGuardada(cuerpo.id, upc, env, undefined, correo);
    return guardada?.status === 201 ? await estadoDesconocido(cuerpo.id, env, correo, 201) : respuesta;
  }
  return await estadoDesconocido(cuerpo.id, env, correo, 201);
}

/**
 * Lo que el manifiesto dice de un UPC, con el precio de lista en pesos (Issue
 * #365). El precio de venta de una pieza nueva es solo para la pantalla: al
 * guardar se recalcula aquí mismo; solo el dueño puede sustituirlo (#461).
 */
async function precioDeManifiesto(upcCrudo: string, env: Env, consultar = false): Promise<Response | { ficha: FichaManifiesto; precioLista: number; precioManual?: number; config: Record<string, string> }> {
  const upc = normalizarUpc(upcCrudo);
  if (!upc || upc.length > 14) return json({ error: 'Código de barras inválido.' }, 400);
  const ficha = await fichaDeManifiesto(upc, env);
  const config = await leerConfig(env);
  if (!ficha) {
    // Lo ya identificado se reutiliza con o sin foto (#402): búsqueda por código (#373) o captura a mano.
    // productos.upc guarda el código tal cual se leyó: se prueban sus variantes con ceros para usar el índice productos_upc.
    const claves = Array.from({ length: 15 - upc.length }, (_, i) => upc.padStart(upc.length + i, '0'));
    const propia = await env.DB.prepare(`select nombre, marca, categoria, precio_lista, precio from productos
      where upc in (${claves.map(() => '?').join(', ')}) and propietario = 'dolaron' and estado_analisis = 'listo'
        and precio > 0 and trim(nombre) <> '' order by actualizado_en desc limit 1`)
      .bind(...claves).first<{ nombre: string; marca: string; categoria: string; precio_lista: number; precio: number }>();
    if (!propia) {
      // #965: solo al escanear. Si UPCitemdb lo conoce con confianza queda como renglón del manifiesto y sigue el camino de siempre.
      if (consultar && await registrarUpcDesconocido(upc, env)) return await precioDeManifiesto(upcCrudo, env);
      return json({ error: 'Ese código no está en el catálogo ni en el manifiesto: captura la pieza con foto.' }, 404);
    }
    return { ficha: { upc, nombre: propia.nombre, descripcion: propia.nombre, marca: propia.marca, categoria: propia.categoria,
      departamento: '', precio_usd: 0, tcin: '' }, precioLista: propia.precio_lista,
      ...(propia.precio_lista > 0 ? {} : { precioManual: propia.precio }), config };
  }
  const tipoCambio = Number.parseInt(config.tipo_cambio ?? '', 10);
  if (!(tipoCambio > 0)) return json({ error: 'Falta el tipo de cambio: ponlo en la configuración del admin.' }, 409);
  return { ficha, precioLista: precioListaMxn(ficha.precio_usd, tipoCambio), config };
}

async function buscarEnManifiesto(upcCrudo: string, env: Env, consultar = false): Promise<Response> {
  const resultado = await precioDeManifiesto(upcCrudo, env, consultar);
  if (resultado instanceof Response) return resultado;
  const { ficha, precioLista, precioManual, config } = resultado;
  const categoria = ficha.categoria || 'otros';
  return json({
    upc: ficha.upc, nombre: ficha.nombre || ficha.descripcion, traducido: !!ficha.nombre, descripcion: ficha.descripcion,
    marca: ficha.marca, categoria, departamento: ficha.departamento, calzado: esCalzado(ficha),
    precio_usd: ficha.precio_usd, precio_lista: precioLista,
    precio: precioManual ?? calcularPrecio({ precioLista, categoria, estadoFisico: 'nuevo', config }).precio,
    // Por grado A/B/C, para que el escáner muestre el que se va a guardar (#371).
    precios: Object.fromEntries([...ESTADOS_FISICOS].map((estado) =>
      [estado, precioManual ?? calcularPrecio({ precioLista, categoria, estadoFisico: estado, config }).precio])),
    enlace: ficha.tcin ? `https://www.target.com/p/-/A-${ficha.tcin}` : '',
    imagen: await imagenGuardada(ficha.upc, env),
  });
}

/**
 * Una sola lectura por código en Capturar (#491): piezas del propietario, si no la ficha del manifiesto
 * (solo quien tiene /api/manifiesto) o 404. Reutiliza buscarPiezas y buscarEnManifiesto tal cual; si la
 * imagen del UPC aún no está guardada, la busca en segundo plano (la misma ruta del POST de /imagen).
 */
async function resolverCodigo(env: Env, url: URL, usuario: Usuario | null, correo: string, ctx: ExecutionContext): Promise<Response> {
  const encontradas = await buscarPiezas(env, url, propietarioDe(usuario));
  if (!encontradas.ok) return encontradas;
  const datos = await encontradas.clone().json() as { piezas: unknown[]; siguiente: string | null };
  if (datos.piezas.length || datos.siguiente) return encontradas;
  const q = (url.searchParams.get('q') ?? '').trim();
  if (!/^\d{6,14}$/.test(q) || !puede(usuario, ['capturista'])) return json({ error: 'Sin coincidencias.' }, 404);
  // #965: solo las capturas de El Dolarón consultan UPCitemdb; la separación de FEP no cambia.
  const respuesta = await buscarEnManifiesto(q, env, propietarioDe(usuario) === 'dolaron');
  if (!respuesta.ok) return respuesta;
  const ficha = await respuesta.json() as { upc: string; imagen: unknown };
  if (!ficha.imagen) {
    const ruta = `/api/manifiesto/${ficha.upc}/imagen`;
    ctx.waitUntil(rutaImagenUpc(new Request(new URL(ruta, url.origin), { method: 'POST' }), env, ruta, correo, ctx).catch(() => null));
  }
  return json({ ficha });
}

/** Recupera una captura sin repetir el alta ni reponer existencias. */
async function capturaUpcGuardada(id: string, leido: string, env: Env, ctx?: ExecutionContext, correo?: string): Promise<Response | null> {
  const sumada = correo ? await capturaSumada(env, id, correo) : null;
  const existente = sumada ?? await env.DB.prepare(`select ${PIEZA_UPC} from productos where id = ?`)
    .bind(id).first<PiezaUpc>();
  if (!existente) return null;
  if (existente.propietario !== 'dolaron') return json({ error: 'Pieza no encontrada.' }, 404);
  if (normalizarUpc(existente.upc) !== normalizarUpc(leido) || existente.estado_analisis === 'descartado') return json({ error: 'La captura ya corresponde a otra pieza o está en revisión.' }, 409);
  await env.DB.prepare(`update productos set codigo = ${CODIGO_NUEVO}, modificado_por = ? where id = ? and (codigo is null or codigo = '')
    and estado_analisis = 'listo' and propietario = 'dolaron' and destino not like 'banda%'`)
    .bind(correo ?? 'sistema', existente.id).run();
  const codigo = await env.DB.prepare('select codigo from productos where id = ?').bind(existente.id).first<{ codigo: string | null }>();
  if (ctx && existente.estado_analisis === 'listo') ctx.waitUntil(guardarImagenComoFoto(leido, env));
  return json({ id:existente.id, upc:existente.upc, nombre:existente.nombre, precio:existente.precio, stock:existente.stock,
    estado_fisico:existente.estado_fisico, talla:existente.talla, estado_analisis:existente.estado_analisis, codigo:codigo?.codigo,
    tiene_foto:existente.tiene_foto, creado_en:existente.creado_en, por_revisar:existente.por_revisar,
    ...(sumada ? { existente:true, sumadas:sumada.sumadas } : {}) }, 201);
}

async function sumarUpc(id: string, upc: string, grado: string, talla: string, cantidad: number, env: Env, correo: string, ctx?: ExecutionContext, propietario = 'dolaron'): Promise<Response | null> {
  try {
    // #1075: el «+N» de una cuenta en entrenamiento aplica la existencia pero deja su etiqueta retenida hasta que gerencia la apruebe.
    const sumada = await sumarCaptura(env, id, upc, grado, talla, cantidad, correo, propietario, esEntrenamiento(await leerUsuario(env, correo)));
    if (!sumada) return null;
    if (sumada.propietario !== propietario) return json({ error:'Pieza no encontrada.' }, 404);
    if (propietario !== 'dolaron') {
      const { propietario: _propietario, capturado_por: _capturado, ...pieza } = sumada;
      return json({ ...pieza, existente:true }, 201);
    }
    return await capturaUpcGuardada(id, upc, env, ctx, correo);
  } catch (error) {
    if (!String(error).includes('La captura cambió')) throw error;
    return json({ error: String((error as Error).message) }, 409);
  }
}

async function capturarPorUpc(request: Request, env: Env, correo: string, ctx?: ExecutionContext, porRevisar = false): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!cuerpo) return json({ error: 'Datos inválidos.' }, 400);
  const leido = codigoLeido(cuerpo.upc);
  if (!normalizarUpc(leido)) return json({ error: 'Código de barras inválido.' }, 400);
  if (typeof cuerpo.id !== 'string' || !UUID.test(cuerpo.id)) return json({ error: 'Identificador inválido.' }, 400);
  const nombreEditado = cuerpo.nombre === undefined ? undefined
    : typeof cuerpo.nombre === 'string' ? decodificarNombre(cuerpo.nombre).trim().slice(0, 120) : '';
  if (nombreEditado === '') return json({ error: 'El nombre no puede quedar vacío.' }, 400);
  if (cuerpo.precio !== undefined && (typeof cuerpo.precio !== 'number' || !Number.isSafeInteger(cuerpo.precio) || cuerpo.precio <= 0)) {
    return json({ error: 'Precio inválido.' }, 400);
  }
  // Calzado con UPC (#552): el número de la caja, en cm. La obligatoriedad vive en la tarjeta, no aquí.
  const talla = cuerpo.talla === undefined || cuerpo.talla === '' || cuerpo.talla === null ? null : cuerpo.talla;
  if (talla !== null && (typeof talla !== 'string' || !tallaValida(talla))) return json({ error: 'Talla invalida.' }, 400);
  const editando = nombreEditado !== undefined || cuerpo.precio !== undefined;
  const usuario = await leerUsuario(env, correo);
  const entrenando = esEntrenamiento(usuario);   // #1075: lo que captura nace por aprobar (y por revisar)
  const validarEdicion = (nombre: string, precio: number): Response | null => {
    // El precio de un alta por UPC sale del manifiesto: solo el dueño lo cambia (#479).
    if (cuerpo.precio !== undefined && cuerpo.precio !== precio && !autorizarPrecio(usuario, { codigo: null, preciadaPorSistema: true })) {
      return json({ error: 'Solo gerencia cambia el precio.' }, 403);
    }
    if (nombreEditado !== undefined && nombreEditado !== nombre && !puedeEditarInventario(usuario)) {
      return json({ error: 'Tu cuenta no tiene permiso para editar el inventario.' }, 403);
    }
    return null;
  };
  // Autorizar también los reintentos antes de asignar código o sumar stock.
  const previa = editando ? await capturaSumada(env, cuerpo.id, correo)
    ?? await env.DB.prepare(`select ${PIEZA_UPC} from productos where id = ?`).bind(cuerpo.id).first<PiezaUpc>() : null;
  if (previa?.propietario === 'dolaron' && normalizarUpc(previa.upc) === normalizarUpc(leido) && previa.estado_analisis !== 'descartado') {
    const error = validarEdicion(previa.nombre, previa.precio);
    if (error) return error;
  }
  const existente = await capturaUpcGuardada(cuerpo.id, leido, env, ctx, correo);
  if (existente) return existente;
  const stock = Number(cuerpo.stock);
  if (!Number.isInteger(stock) || stock < 1 || stock > 999) return json({ error: 'Cantidad inválida.' }, 400);
  const estado = cuerpo.estado_fisico ?? 'nuevo';
  if (typeof estado !== 'string' || !ESTADOS_FISICOS.has(estado)) return json({ error: 'Estado físico inválido.' }, 400);
  const manifiesto = editando ? await precioDeManifiesto(leido, env) : null;
  if (manifiesto instanceof Response) return manifiesto;
  if (manifiesto) {
    const { ficha, precioLista, precioManual, config } = manifiesto;
    const error = validarEdicion(decodificarNombre(ficha.nombre || ficha.descripcion).trim().slice(0, 120),
      precioManual ?? calcularPrecio({ precioLista, categoria: ficha.categoria || 'otros', estadoFisico: estado, config }).precio);
    if (error) return error;
    if (typeof cuerpo.precio === 'number' && precioLista > 0 && cuerpo.precio > precioLista) {
      return json({ error: 'El precio de venta no puede ser mayor al precio de lista.' }, 400);
    }
  }
  const sumada = await sumarUpc(cuerpo.id, leido, estado, claveTalla(talla), stock, env, correo, ctx);
  if (sumada) return sumada;
  const resultado = manifiesto ?? await precioDeManifiesto(leido, env);
  if (resultado instanceof Response) return resultado;
  const { ficha, precioLista, precioManual, config } = resultado;
  const nombre = nombreEditado ?? decodificarNombre(ficha.nombre || ficha.descripcion).trim().slice(0, 120), categoria = ficha.categoria || 'otros';
  const caducado = estado === 'caducado';   // #733: merma sin precio, siempre $0
  // #966: lo que calculó el servidor queda en precio_sugerido aunque gerencia escriba otro precio en la tarjeta.
  const sugerido = caducado ? 0 : precioManual ?? calcularPrecio({ precioLista, categoria, estadoFisico: estado, config }).precio;
  const precio = caducado ? 0 : cuerpo.precio === undefined ? sugerido : cuerpo.precio as number;
  if (!nombre || !CATEGORIAS.has(categoria) || !Number.isSafeInteger(precio) || (precio <= 0 && !caducado) || !Number.isSafeInteger(precioLista) || precioLista < 0) {
    return json({ error: 'El producto necesita nombre, categoría y precio válidos.' }, 400);
  }
  const ahora = new Date();
  // Una sola inserción completa: dos reintentos nunca restauran stock ni ven una pieza a medio llenar.
  await env.DB.prepare(`insert into productos
    (id, upc, nombre, marca, categoria, precio_lista, precio, precio_sugerido, estado_fisico, stock, talla, semana_ingreso,
     capturado_por, creado_en, actualizado_en, estado_analisis, destino, propietario, por_revisar, por_aprobar)
    select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'listo', 'etiqueta', 'dolaron', ${porRevisar || entrenando ? 1 : 0}, ${entrenando ? 1 : 0}
    where not exists (select 1 from productos where ${MISMO_UPC})
      and not exists (select 1 from conteo_ajustes where id = ?) on conflict (id) do nothing`)
    .bind(cuerpo.id, leido, nombre, ficha.marca.trim().slice(0, 60), categoria, precioLista, precio, sugerido, estado, stock, talla,
      semanaIngreso(ahora), correo, ahora.toISOString(), ahora.toISOString(), 'dolaron', normalizarUpc(leido), estado, claveTalla(talla), cuerpo.id).run();
  return (await capturaUpcGuardada(cuerpo.id, leido, env, ctx, correo))
    ?? await sumarUpc(cuerpo.id, leido, estado, claveTalla(talla), stock, env, correo, ctx) ?? json({ error: 'La captura cambió. Vuelve a intentarlo.' }, 409);
}

/**
 * UPC que no está en la hoja (Issue #373): la pieza nace `pendiente` con su código y cantidad,
 * se responde de inmediato y Gemini la busca por el código en segundo plano. El capturista sigue
 * escaneando; si no aparece, el escáner le pide foto para esta misma pieza (mismo id).
 */
async function capturarDesconocido(request: Request, env: Env, ctx: ExecutionContext, correo: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!cuerpo) return json({ error: 'Datos inválidos.' }, 400);
  const leido = codigoLeido(cuerpo.upc), upc = normalizarUpc(leido);
  if (!upc) return json({ error: 'Código de barras inválido.' }, 400);
  if (typeof cuerpo.id !== 'string' || !UUID.test(cuerpo.id)) return json({ error: 'Identificador inválido.' }, 400);
  const stock = Number(cuerpo.stock);
  if (!Number.isInteger(stock) || stock < 1 || stock > 999) return json({ error: 'Cantidad inválida.' }, 400);
  const estado = cuerpo.estado_fisico ?? 'nuevo';
  if (typeof estado !== 'string' || !ESTADOS_FISICOS.has(estado)) return json({ error: 'Estado físico inválido.' }, 400);
  const guardada = await capturaUpcGuardada(cuerpo.id, leido, env, undefined, correo);
  if (guardada) return guardada;
  const entrenando = esEntrenamiento(await leerUsuario(env, correo));   // #1075
  const sumada = await sumarUpc(cuerpo.id, leido, estado, '', stock, env, correo);
  if (sumada) return sumada;
  if (await fichaDeManifiesto(upc, env)) return json({ error: 'Ese código sí está en la hoja: vuelve a escanearlo.' }, 409);
  const ahora = new Date();
  const { meta } = await env.DB.prepare(`insert into productos
    (id, upc, nombre, estado_fisico, stock, semana_ingreso, capturado_por, creado_en, actualizado_en, estado_analisis, destino, propietario, por_revisar, por_aprobar)
    select ?, ?, '', ?, ?, ?, ?, ?, ?, 'pendiente', 'etiqueta', 'dolaron', 1, ${entrenando ? 1 : 0}
    where not exists (select 1 from productos where ${MISMO_UPC})
      and not exists (select 1 from conteo_ajustes where id = ?) on conflict (id) do nothing`)
    .bind(cuerpo.id, leido, estado, stock, semanaIngreso(ahora), correo, ahora.toISOString(), ahora.toISOString(), 'dolaron', upc, estado, '', cuerpo.id).run();
  if (!meta.changes) return (await capturaUpcGuardada(cuerpo.id, leido, env, undefined, correo))
    ?? await sumarUpc(cuerpo.id, leido, estado, '', stock, env, correo) ?? json({ error:'La captura cambió. Reintenta.' }, 409);
  // Un reintento del mismo id no vuelve a buscar ni repone stock. Se busca el código tal cual se leyó:
  // sin el 0 inicial, Google no encuentra el UPC-A. Sin cola (local, pruebas), en waitUntil.
  if (meta.changes) {
    if (env.BUSQUEDAS) await env.BUSQUEDAS.send({ id: cuerpo.id, upc: leido });
    else ctx.waitUntil(identificarPieza(cuerpo.id, leido, env));
  }
  return await estadoDesconocido(cuerpo.id, env, correo, 202);
}

/** En la cola no hay tope de 30 s: Vertex con Google tarda de 20 a 40 s (#406). */
const LIMITE_COLA_MS = 60_000;

/**
 * Busca el código de una pieza que no está en la hoja (Issue #373, cola #406). La usan la captura por
 * código desconocido y el análisis de una foto con código y sin precio. Con hallazgo seguro la pieza
 * queda lista con el nombre del código, que es más fiable que el de la foto (una cobija salió «gorro»).
 * Sin hallazgo, `error`: el escáner pide foto o la pieza queda aparte. `ultimo = false` deja que la
 * cola reintente un error de red o de tiempo.
 */
export async function identificarPieza(id: string, upc: string, env: Env, ultimo = true): Promise<void> {
  const inicio = Date.now();
  const ejemplosBase = await ejemplosDeIsaac(env);
  let ficha: Awaited<ReturnType<typeof identificarUpc>> | null = null;
  try {
    ficha = await identificarUpc(upc, env, env.BUSQUEDAS ? LIMITE_COLA_MS : undefined, ejemplosBase);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'upc sin identificar', id, upc, ultimo, error: String(error).slice(0, 200) }));
    if (!ultimo) throw error;
  }
  const fila = await env.DB.prepare(`select estado_fisico from productos where id = ? and estado_analisis in ('pendiente', 'error')`)
    .bind(id).first<{ estado_fisico: string }>();
  if (!fila) return;   // ya está lista (captura manual o análisis) o la descartaron
  const config = await leerConfig(env);
  // Pesos de la página, o sus dólares por el tipo de cambio como la hoja (eBay, tiendas de EE.UU.; #397).
  let precioLista = ficha ? pesosDeLista(ficha, config) * 100 : 0;
  let ejemplosParaPrecio = ejemplosBase;
  if (ficha && (ficha.categoria || ficha.marca)) {
    ejemplosParaPrecio = await ejemplosDeIsaac(env, ficha.categoria, ficha.marca);
  }
  // Segundo intento por marca + nombre si el UPC dio artículo seguro pero sin precio (#1067).
  if (ficha && precioLista <= 0 && ficha.nombre.trim() !== '' && ficha.confianza >= 0.7 && fila.estado_fisico !== 'caducado' && tieneLlaveGemini(env)) {
    try {
      const hallado = await precioPorNombre(ficha, env, env.BUSQUEDAS ? LIMITE_COLA_MS : LIMITES_MS.gemini, ejemplosParaPrecio);
      const pesos = pesosDeLista(hallado, config);
      if (pesos > 0 && hallado.confianza >= 0.5) {
        precioLista = pesos * 100;
        ficha.precio_lista_mxn = pesos;
        if (hallado.precio_venta_mxn > 0) {
          ficha.precio_venta_mxn = hallado.precio_venta_mxn;
          ficha.confianza = hallado.confianza;
        }
      }
    } catch (error) {
      console.warn(JSON.stringify({ mensaje: 'segundo intento precio upc fallido', id, upc, error: String(error).slice(0, 200) }));
    }
  }
  const { precio, destino } = ficha && precioLista > 0
    ? resolverPrecioConEjemplos({
        precioLista,
        categoria: ficha.categoria,
        precioVentaMxn: ficha.precio_venta_mxn,
        confianza: ficha.confianza,
        estadoFisico: fila.estado_fisico,
        config,
        ejemplos: ejemplosParaPrecio,
      })
    : ficha
      ? calcularPrecio({ precioLista, categoria: ficha.categoria, estadoFisico: fila.estado_fisico, config })
      : { precio: 0, destino: 'etiqueta' as Destino };
  // Sin nombre seguro o sin precio no se imprime: queda en `error` (con el nombre que diera la foto).
  const completa = !!ficha && ficha.nombre.trim() !== '' && ficha.confianza >= 0.5 && (precio > 0 || fila.estado_fisico === 'caducado');
  if (completa) {
    await env.DB.prepare(`update productos set nombre = ?, marca = ?, categoria = ?, precio_lista = ?, precio = ?, precio_sugerido = ?, destino = ?,
        estado_analisis = 'listo', actualizado_en = ?, modificado_por = 'cola' where id = ? and estado_analisis in ('pendiente', 'error')`)
      .bind(ficha!.nombre, ficha!.marca, ficha!.categoria, precioLista, precio, precio, destino, new Date().toISOString(), id).run();
  } else {
    // Sin precio, pero si el código dice con seguridad qué es, ese nombre va aparte en lugar del de la
    // foto: Haiku llamó «Laptop Intel Core» a un peluche de Mickey (#409). El admin solo pone el precio.
    const nombreSeguro = ficha && ficha.nombre.trim() !== '' && ficha.confianza >= 0.7 ? 1 : 0;
    await env.DB.prepare(`update productos set estado_analisis = 'error', actualizado_en = ?, modificado_por = 'cola',
        nombre = case when ? then ? else nombre end, marca = case when ? then ? else marca end,
        categoria = case when ? then ? else categoria end
      where id = ? and estado_analisis = 'pendiente'`)
      .bind(new Date().toISOString(), nombreSeguro, ficha?.nombre ?? '', nombreSeguro, ficha?.marca ?? '',
        nombreSeguro, ficha?.categoria ?? '', id).run();
  }
  if (completa) {
    await env.DB.prepare(`update productos set codigo = ${CODIGO_NUEVO}, modificado_por = 'cola' where id = ? and (codigo is null or codigo = '') and estado_analisis = 'listo'`)
      .bind(id).run();
  }
  console.log(JSON.stringify({ mensaje: completa ? 'upc identificado' : 'upc necesita foto', id, upc, ms: Date.now() - inicio, ficha }));
}

/** Busca el precio vigente en Google para una pieza solo-foto ya identificada por Claude (#1067). */
export async function buscarPrecioPieza(msg: BusquedaPrecio, env: Env, ultimo = true): Promise<void> {
  const inicio = Date.now();
  const fila = await env.DB.prepare("select estado_fisico, estado_analisis from productos where id = ? and estado_analisis in ('pendiente', 'error', 'listo')")
    .bind(msg.id).first<{ estado_fisico: string; estado_analisis: string }>();
  if (!fila) return;
  const [config, ejemplos] = await Promise.all([leerConfig(env), ejemplosDeIsaac(env, msg.categoria, msg.marca)]);
  let hallado: Awaited<ReturnType<typeof precioPorNombre>> | null = null;
  try {
    hallado = await precioPorNombre({ nombre: msg.nombre, marca: msg.marca, categoria: msg.categoria }, env, env.BUSQUEDAS ? LIMITE_COLA_MS : LIMITES_MS.gemini, ejemplos);
  } catch (error) {
    console.error(JSON.stringify({ mensaje: 'precio por nombre en cola fallido', id: msg.id, ultimo, error: String(error).slice(0, 200) }));
    if (!ultimo) throw error;
  }
  const precioLista = hallado && hallado.confianza >= 0.5 ? pesosDeLista(hallado, config) * 100 : 0;
  const { precio, destino } = precioLista > 0 && hallado
    ? resolverPrecioConEjemplos({
        precioLista,
        categoria: msg.categoria,
        precioVentaMxn: hallado.precio_venta_mxn,
        confianza: hallado.confianza,
        estadoFisico: fila.estado_fisico,
        config,
        ejemplos,
      })
    : calcularPrecio({ precioLista: 0, categoria: msg.categoria, estadoFisico: fila.estado_fisico, config });
  const completa = msg.nombre.trim() !== '' && (precio > 0 || fila.estado_fisico === 'caducado');
  if (fila.estado_analisis === 'listo') {
    await sugerirSobreListo(env, msg.id, { nombre: msg.nombre, precio, destino, completa }, msg.pedidoPor ?? 'ia');
  } else {
    await env.DB.prepare(
      `update productos set precio_lista = ?, precio = ?, precio_sugerido = ?, destino = ?,
          estado_analisis = ?, actualizado_en = ?, modificado_por = 'cola'
       where id = ? and estado_analisis in ('pendiente', 'error')`,
    )
      .bind(precioLista, precio, precio, destino, completa ? 'listo' : 'error', new Date().toISOString(), msg.id)
      .run();
  }
  console.log(JSON.stringify({ mensaje: completa ? 'precio en cola listo' : 'precio en cola incompleto', id: msg.id, ms: Date.now() - inicio, precioLista, precio, hallado }));
}

/** Lo que el escáner consulta mientras se busca una pieza desconocida. Solo quien la capturó. */
async function estadoDesconocido(id: string, env: Env, correo: string, status = 200): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  const sumada = await capturaSumada(env, id, correo);
  // El propietario de quien pregunta: FEP también sigue el análisis de sus capturas (antes siempre 'dolaron' y daba 404).
  const propietario = propietarioDe(await leerUsuario(env, correo));
  const fila = await env.DB.prepare(`select ${PIEZA_UPC} from productos
    where id = ? and propietario = ? ${sumada ? '' : 'and capturado_por = ?'}`)
    .bind(sumada?.id ?? id, propietario, ...(sumada ? [] : [correo])).first<PiezaUpc>();
  return fila ? json({ id:fila.id, upc:fila.upc, nombre:fila.nombre, precio:fila.precio, stock:fila.stock,
    codigo:fila.codigo, estado_fisico:fila.estado_fisico, estado_analisis:fila.estado_analisis,
    creado_en:fila.creado_en, con_foto:fila.tiene_foto, por_revisar:fila.por_revisar,
    ...(sumada ? { existente:true, sumadas:sumada.sumadas } : {}) }, status) : json({ error: 'Pieza no encontrada.' }, 404);
}

/** Cuanto dura abierta la correccion desde la camara. */
const VENTANA_CAPTURA_MS = 24 * 60 * 60 * 1000;

/**
 * La existencia o la talla de una pieza recien capturada, desde el carrusel de
 * /captura. Solo quien la capturo y solo en las primeras 24 h: el telefono del
 * pasillo no es la puerta para ajustar inventario viejo (eso es la cola de
 * revision), y pasado ese rato la pieza ya pudo venderse y un numero absoluto
 * pisaria la venta.
 */
/**
 * #1075: una cuenta en entrenamiento corrige, cancela o descarta lo suyo solo mientras gerencia no lo aprueba. Devuelve el 403 si ya la aprobó; si no, el
 * fragmento SQL (`and por_aprobar = 1`) que cada escritura suma a su propio alcance, así la precondición no depende de esta lectura.
 * Una fila `descartado` que solo reserva el UUID nace con por_aprobar = 1 para quien está en entrenamiento y sigue dentro del alcance.
 */
async function alcanceEntrenamiento(env: Env, correo: string, id: string): Promise<{ sql: string; rechazo: Response | null }> {
  if (!esEntrenamiento(await leerUsuario(env, correo))) return { sql: '', rechazo: null };
  const aprobada = await env.DB.prepare("select 1 as x from productos where id = ? and capturado_por = ? and por_aprobar = 0 and estado_analisis <> 'descartado'").bind(id, correo).first();
  return { sql: ' and por_aprobar = 1', rechazo: aprobada ? json({ error: 'Gerencia ya la aprobó: pídele el cambio.' }, 403) : null };
}

async function corregirCaptura(id: string, campo: string, request: Request, env: Env, correo: string, sinFoto = false, ctx?: ExecutionContext): Promise<Response> {
  if (!UUID.test(id)) {
    return json({ error: 'Identificador invalido.' }, 400);
  }
  const cuerpo = (await request.json()) as { stock?: unknown; talla?: unknown; esperado?: unknown };
  const ent = await alcanceEntrenamiento(env, correo, id);
  if (ent.rechazo) return ent.rechazo;
  let valor: number | string;
  if (campo === 'existencia') {
    valor = Number(cuerpo.stock);
    if (!Number.isInteger(valor) || valor < 0 || valor > 999) {
      return json({ error: 'Existencia invalida.' }, 400);
    }
  } else {
    valor = String(cuerpo.talla ?? '');
    if (!tallaValida(valor)) {
      return json({ error: 'Talla invalida.' }, 400);
    }
  }
  const columna = campo === 'existencia' ? 'stock' : 'talla';
  const desde = new Date(Date.now() - (sinFoto ? 5 * 60_000 : VENTANA_CAPTURA_MS)).toISOString();
  // Captura sin foto (#399): cinco minutos para cantidad; una venta o publicación cierra la corrección.
  const alcanceSinFoto = `propietario = 'dolaron' and upc is not null and foto_key = ''
    and not exists (select 1 from venta_lineas where producto_id = productos.id)
    and not exists (select 1 from ml_publicaciones where producto_id = productos.id)`;
  // Lo escaneado (con UPC) se corrige mientras está abierto en el escáner; ya guardado y `listo`,
  // /etiquetas lo imprime en seguida, así que solo se corrige lo que aún se identifica o espera foto (#381).
  // Una pieza `listo` ya es vendible y puede tener apartados, ajustes o ventas: nunca se le escribe una existencia absoluta a ciegas.
  // Con UPC (p. ej. una captura con foto del manifiesto) aquí no se corrige: va por POST /api/piezas/:id/existencia (#464).
  // Sin UPC (foto con análisis de IA o ropa) conserva el alcance y los permisos de la captura propia (24 h, sin casilla), pero la
  // escritura exige `esperado` (la existencia que vio quien corrige) y es condicional (`stock = esperado`) con renglón de
  // auditoría, igual que ese POST (#468). Falta `esperado` o está vencido → 409 con la existencia actual; nada se escribe.
  // Lo que aún no está `listo` (identificándose o esperando foto) conserva la escritura directa.
  // En 0 se cancela y sale de la cola (#377). Una foto se elimina desde su miniatura.
  if (valor === 0) {
    const ahora = new Date().toISOString();
    const cancelable = `id = ? and capturado_por = ? and upc is not null and creado_en > ?${ent.sql} and estado_analisis ${sinFoto ? "<> 'descartado'" : "not in ('listo', 'descartado')"}
        ${sinFoto ? `and ${alcanceSinFoto}` : ''}
        and not ${CAPTURA_SUMADA}
        and not ${fueraDeSoledad('productos.id')}
        and not exists (select 1 from venta_lineas where producto_id = productos.id)`;
    // Rastro (#480): mismo filtro en ambas sentencias del lote, así que solo hay renglón si la cancelación ocurre.
    const [, { meta }] = await env.DB.batch([
      env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
        select ?, id, coalesce(codigo, ''), nombre, 'descarte', stock, stock, 0, ?, ? from productos where ${cancelable} and stock > 0`)
        .bind(crypto.randomUUID(), correo, ahora, id, correo, desde),
      env.DB.prepare(`update productos set stock = 0, estado_analisis = 'descartado', actualizado_en = ?, modificado_por = ? where ${cancelable}`)
        .bind(ahora, correo, id, correo, desde),
    ]);
    if (!meta.changes) return await conflictoCapturaSumada(env, id, correo)
      ?? json({ error: sinFoto ? 'Ya no se puede cancelar: pasaron 5 minutos o la pieza tiene venta, foto o publicación.' : 'Ya tiene etiqueta: corrígela en el admin.' }, 404);
    return json({ id, stock: 0, descartado: true });
  }
  if (campo === 'existencia' && !sinFoto) {
    const fila = await env.DB.prepare(`select estado_analisis, stock, propietario from productos
      where id = ? and capturado_por = ? and creado_en > ?${ent.sql} and upc is null and estado_analisis <> 'descartado'`)
      .bind(id, correo, desde).first<{ estado_analisis: string; stock: number; propietario: string }>();
    if (fila?.estado_analisis === 'listo') {
      const vencida = (stock: number) => json({ error: `La existencia cambió desde que la abriste (venta, apartado o ajuste): ahora hay ${stock}. Revísala y vuelve a intentar.`, stock }, 409);
      const esperado = cuerpo.esperado;
      if (typeof esperado !== 'number' || esperado !== fila.stock) return vencida(fila.stock);
      if (valor === esperado) return json({ id, stock: valor });
      const ajuste = await escribirExistencia(env, ctx!, {
        id, propietario: fila.propietario, folio: crypto.randomUUID(), delta: valor as number - esperado, motivo: 'correccion', correo, esperado,
        donde: `and capturado_por = ? and creado_en > ?${ent.sql} and not ${CAPTURA_SUMADA}`, args: [correo, desde],
      });
      if (ajuste) return json({ id, stock: valor });
      const actual = await env.DB.prepare('select stock from productos where id = ?').bind(id).first<{ stock: number }>();
      return await conflictoCapturaSumada(env, id, correo) ?? vencida(actual?.stock ?? fila.stock);
    }
  }
  // #709: UPC + grado + talla identifican la pieza; cambiar la talla a una que ya existe con ese UPC y grado es conflicto.
  const sinOtraTalla = campo === 'talla' ? `and not exists (select 1 from productos otra where ${UPC_VISIBLE}
         and propietario = productos.propietario and ltrim(upc, '0') = ltrim(productos.upc, '0')
         and estado_fisico = productos.estado_fisico and coalesce(talla, '') = ? and id <> productos.id)` : '';
  // La existencia directa nunca toca una `listo`: si el análisis la terminó después de la lectura de arriba, 0 filas (#468).
  const resultado = await env.DB.prepare(
    `update productos set ${columna} = ?, actualizado_en = ?, modificado_por = ? where id = ? and capturado_por = ? and creado_en > ?${ent.sql}
       and (${sinFoto ? alcanceSinFoto : campo === 'existencia' ? "estado_analisis <> 'listo'" : "upc is null or estado_analisis <> 'listo' or por_revisar = 1"}) and estado_analisis <> 'descartado'
       ${campo === 'existencia' ? `and not ${CAPTURA_SUMADA}` : ''} ${sinOtraTalla}`,
  )
    .bind(valor, new Date().toISOString(), correo, id, correo, desde, ...(campo === 'talla' ? [claveTalla(valor)] : []))
    .run();
  if (resultado.meta.changes === 0) {
    if (campo === 'existencia') {
      const conflicto = await conflictoCapturaSumada(env, id, correo);
      if (conflicto) return conflicto;
    } else {
      const pieza = await env.DB.prepare('select upc, estado_fisico, propietario from productos where id = ? and capturado_por = ? and creado_en > ?')
        .bind(id, correo, desde).first<{ upc: string | null; estado_fisico: string; propietario: string }>();
      const conflicto = pieza && normalizarUpc(pieza.upc) ? await conflictoUpc(env, pieza.upc!, pieza.estado_fisico, claveTalla(valor), pieza.propietario, id) : null;
      if (conflicto) return conflicto;
    }
    return json({ error: sinFoto ? 'Ya no se puede cambiar: pasaron 5 minutos o la pieza tiene venta, foto o publicación.' : 'Ya no se puede cambiar desde la captura: no es tuya, pasaron 24 horas, o la pieza ya está lista con etiqueta (su existencia se ajusta con un ajuste auditado en Buscar).' }, 404);
  }
  return json({ id, [columna]: valor });
}

/** Corrección desde la miniatura; nunca cambia stock al editar precio/condición. */
async function revisarCaptura(id: string, request: Request, env: Env, correo: string): Promise<Response> {
  if (!capturaRopaDisponible(env)) return json({ error: 'Ruta no encontrada.' }, 404);
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  const ent = await alcanceEntrenamiento(env, correo, id);
  if (ent.rechazo && request.method !== 'GET') return ent.rechazo;   // leer la tarjeta de lo ya aprobado no cambia nada
  const ahora = new Date().toISOString();
  const desde = new Date(Date.now() - VENTANA_CAPTURA_MS).toISOString();
  const alcance = `id = ? and capturado_por = ? and creado_en > ? and sin_inventario = 0${request.method === 'GET' ? '' : ent.sql}`;
  // Conserva el UUID incluso si aún no llegó el POST: una subida retrasada no revive la captura.
  if (request.method === 'DELETE') {
    await env.DB.prepare(`insert into productos (id, stock, estado_analisis, semana_ingreso, capturado_por, creado_en, actualizado_en, por_aprobar)
      values (?, 0, 'descartado', ?, ?, ?, ?, ?) on conflict(id) do nothing`)
      .bind(id, semanaIngreso(new Date()), correo, ahora, ahora, ent.sql ? 1 : 0).run();
  }
  const fila = await env.DB.prepare(`select id, precio, precio_lista, estado_fisico, estado_analisis, stock, talla, codigo, nombre, marca, categoria, upc, propietario, por_revisar from productos where ${alcance}`)
    .bind(id, correo, desde).first<{ id: string; nombre: string; marca: string; categoria: string; estado_analisis: string; precio: number; precio_lista: number; estado_fisico: string; stock: number; talla: string | null; codigo: string | null; upc:string | null; propietario:string; por_revisar: number }>();
  if (!fila) return json({ error: 'Solo puedes corregir lo que capturaste en las últimas 24 horas.' }, 404);
  // Precio de banda: todo menos la ropa sin código. Ropa o calzado con UPC (manifiesto, catálogo o internet) trae su nombre y
  // su precio de lista; prenda + marca + precio fijo es solo de la ropa capturada por foto sin código (#705).
  const conBanda = fila.categoria !== 'ropa' || !!fila.upc;
  if (request.method === 'GET') {
    // Revisión de una pieza nueva (#573): el precio de cada grado, para que la tarjeta lo muestre al cambiar A/B/C.
    const config = fila.por_revisar && conBanda && fila.precio_lista > 0 ? await leerConfig(env) : null;
    const precios = config && Object.fromEntries([...ESTADOS_FISICOS].map((e) =>
      [e, calcularPrecio({ precioLista: fila.precio_lista, categoria: fila.categoria || 'otros', estadoFisico: e, config }).precio]));
    return json({ ...fila, ...partesDeNombre(fila.nombre, fila.marca), ...(precios ? { precios } : {}) });
  }
  if (request.method === 'DELETE') {
    const retirable = `${alcance}
        and not ${CAPTURA_SUMADA}
        and not ${fueraDeSoledad('productos.id')}
        and not exists (select 1 from venta_lineas where producto_id = productos.id)
        and not exists (select 1 from ml_publicaciones where producto_id = productos.id)`;
    // Rastro (#480): mismo filtro en ambas sentencias del lote, así que solo hay renglón si la baja ocurre.
    const [, resultado] = await env.DB.batch([
      env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
        select ?, id, coalesce(codigo, ''), nombre, 'descarte', stock, stock, 0, ?, ? from productos where ${retirable} and stock > 0`)
        .bind(crypto.randomUUID(), correo, ahora, id, correo, desde),
      env.DB.prepare(`update productos set stock = 0, precio = 0,
        foto_key = case when coalesce(codigo, '') = '' then '' else foto_key end,
        estado_analisis = 'descartado', actualizado_en = ?, modificado_por = ? where ${retirable}`)
        .bind(ahora, correo, id, correo, desde),
    ]);
    if (!resultado.meta.changes) return await conflictoCapturaSumada(env, id, correo)
      ?? json({ error: 'Tiene una venta o publicación. Revisa la pieza en el admin; no se eliminó.' }, 409);
    const conservada = await env.DB.prepare('select codigo from productos where id = ?').bind(id).first<{ codigo: string | null }>();
    if (!conservada?.codigo) await env.FOTOS.delete(`fotos/${id}.jpg`);
    if (!conservada?.codigo) await env.FOTOS.delete(`recortes/${id}.webp`);
    return json({ id, descartado: true });
  }
  if (request.method !== 'PATCH') return json({ error: 'Metodo no permitido.' }, 405);
  const cambios = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!cambios || Array.isArray(cambios) || typeof cambios !== 'object' || !Object.keys(cambios).length
      || Object.keys(cambios).some((k) => !['precio', 'estado_fisico', 'prenda', 'marca', 'paquete', 'nombre', 'confirmar'].includes(k))
      || (cambios.confirmar !== undefined && cambios.confirmar !== true)) {
    return json({ error: 'Corrección invalida.' }, 400);
  }
  // #573: en la revisión de una pieza nueva el precio y el nombre se editan como en la tarjeta UPC. Ropa conserva sus precios fijos.
  const libre = conBanda && !!fila.por_revisar;
  const usuario = await leerUsuario(env, correo);
  // #1075: quien está en entrenamiento no libera la revisión (#573): la aprueba gerencia.
  if (cambios.confirmar && esEntrenamiento(usuario)) return json({ error: 'En entrenamiento gerencia aprueba la pieza: no se confirma desde aquí.' }, 403);
  // Ropa sin código (#714): escalones para todos; un precio libre solo lo escribe quien fija precios (dueño). Repetir el precio actual no cuenta.
  const fijo = typeof cambios.precio === 'number' && PRECIOS_ROPA.includes(cambios.precio);
  if (cambios.precio !== undefined && (typeof cambios.precio !== 'number' || !Number.isSafeInteger(cambios.precio) || cambios.precio <= 0
      || (conBanda && !libre && !fijo))) {
    return json({ error: conBanda && !libre ? 'Escoge $300, $200, $150, $120, $100, $80 o $50 MXN.' : 'Escribe un precio mayor a cero en pesos.' }, 400);
  }
  if (!conBanda && cambios.precio !== undefined && !fijo && cambios.precio !== fila.precio && !autorizarPrecio(usuario, { codigo: null, preciadaPorSistema: true })) {
    return json({ error: 'Solo gerencia escribe un precio fuera de los escalones de ropa.' }, 403);
  }
  // #969: pieza con código de barras (o sin etiqueta): un precio escrito solo lo acepta gerencia. Con etiqueta ya confirmada sigue la solicitud de precio.
  if (conBanda && typeof cambios.precio === 'number' && cambios.precio !== fila.precio && (libre || !fila.codigo) && !esGerencia(usuario)) {
    return json({ error: SOLO_GERENCIA_PRECIO }, 403);
  }
  const nombreEditado = cambios.nombre === undefined ? undefined : typeof cambios.nombre === 'string' ? decodificarNombre(cambios.nombre).trim().slice(0, 120) : '';
  if (nombreEditado !== undefined && !libre) return json({ error: 'El nombre solo se corrige al revisar una pieza nueva (en ropa sale de prenda y marca).' }, 400);
  if (nombreEditado === '') return json({ error: 'El nombre no puede quedar vacío.' }, 400);
  if (nombreEditado !== undefined && nombreEditado !== fila.nombre.trim() && !puedeEditarInventario(usuario)) {
    return json({ error: 'Tu cuenta no tiene permiso para editar el inventario.' }, 403);
  }
  if (cambios.estado_fisico !== undefined && (typeof cambios.estado_fisico !== 'string' || !ESTADOS_FISICOS.has(cambios.estado_fisico))) {
    return json({ error: 'Estado fisico invalido.' }, 400);
  }
  if ((cambios.prenda !== undefined && (!textoCapturaRopa(cambios.prenda) || (String(cambios.prenda).trim() !== '' && !PRENDAS_ROPA.includes(String(cambios.prenda).trim()))))
      || (cambios.marca !== undefined && !textoCapturaRopa(cambios.marca))) return json({ error: 'Prenda o marca invalida.' }, 400);
  const paqueteNuevo = cambios.paquete === undefined ? undefined : typeof cambios.paquete === 'number' ? paqueteDe(cambios.paquete) : null;
  if (paqueteNuevo === null) return json({ error: 'Paquete invalido: de 2 a 24 piezas.' }, 400);
  if ((cambios.prenda !== undefined || cambios.marca !== undefined || paqueteNuevo !== undefined) && fila.categoria !== 'ropa') return json({ error: 'Solo se corrige prenda, marca y paquete en ropa.' }, 400);
  const actualRopa = partesDeNombre(fila.nombre, fila.marca);
  const prenda = cambios.prenda === undefined ? actualRopa.prenda : cambios.prenda as string;
  const marca = cambios.marca === undefined ? fila.marca : cambios.marca as string;
  const nombre = nombreEditado ?? (cambios.prenda === undefined && cambios.marca === undefined && paqueteNuevo === undefined ? fila.nombre : nombreRopa(prenda.trim(), marca.trim(), paqueteNuevo ?? actualRopa.paquete));
  const grado = String(cambios.estado_fisico ?? fila.estado_fisico);
  const conflicto = cambios.estado_fisico !== undefined ? await conflictoUpc(env, fila.upc || '', grado, claveTalla(fila.talla), fila.propietario, id) : null;
  if (conflicto) return conflicto;
  // #479: quien no autoriza el precio de una pieza con etiqueta lo pide al dueño; lo demás se guarda como siempre.
  // Cambiar el grado sin tocar el precio lo recalcula con la banda del grado, como al guardar la tarjeta UPC; también en una pieza ya
  // confirmada (#708). Sin precio de lista se conserva el precio.
  const aCaducado = grado === 'caducado';   // #733: la D queda en $0 y no pide precio a gerencia
  const porGrado = aCaducado ? 0 : cambios.precio === undefined && cambios.estado_fisico !== undefined && cambios.estado_fisico !== fila.estado_fisico
    && conBanda && fila.precio_lista > 0
    ? calcularPrecio({ precioLista: fila.precio_lista, categoria: fila.categoria || 'otros', estadoFisico: grado, config: await leerConfig(env) }).precio : null;
  const sugerido = aCaducado ? 0 : typeof cambios.precio === 'number' ? cambios.precio : porGrado;
  const pidePrecio = !aCaducado && sugerido !== null && sugerido !== fila.precio && !autorizarPrecio(usuario, fila);
  const precioNuevo = pidePrecio ? null : aCaducado ? 0 : cambios.precio ?? porGrado;
  const resultado = await env.DB.prepare(`update productos set precio = coalesce(?, precio),
      estado_fisico = coalesce(?, estado_fisico), nombre = ?, marca = ?, actualizado_en = ?, modificado_por = ?,
      por_revisar = case when ? = 1 then 0 else por_revisar end where ${alcance} and estado_analisis = 'listo'
      and upc is ? and estado_fisico = ? and ${SIN_ML_ACTIVA}
      and (? = 0 or ? = '' or not exists (select 1 from productos where ${MISMO_UPC} and id <> ?))
      and (? is null or precio_lista = 0 or precio_lista >= ?)`)
    .bind(precioNuevo, cambios.estado_fisico ?? null, nombre, marca.trim(), ahora, correo, cambios.confirmar ? 1 : 0, id, correo, desde,
      fila.upc, fila.estado_fisico, grado, cambios.estado_fisico === undefined ? 0 : 1, normalizarUpc(fila.upc), fila.propietario, normalizarUpc(fila.upc), grado, claveTalla(fila.talla), id,
      precioNuevo, precioNuevo).run();
  if (!resultado.meta.changes) return await rechazoPorMl(env, id, grado, fila.estado_fisico) ?? json({ error: 'La captura no está lista, fue eliminada o el precio supera el de lista.' }, 409);
  const guardada = await env.DB.prepare(`select id, precio, estado_fisico, estado_analisis, stock, talla, codigo, nombre, marca, por_revisar from productos where ${alcance}`)
    .bind(id, correo, desde).first<{ nombre: string; marca: string }>();
  if (guardada && pidePrecio) {
    const pedida = await crearSolicitud(env, id, fila.propietario, correo, { id: crypto.randomUUID(), sentido: sugerido! > fila.precio ? 'subir' : 'bajar', sugerido, nota: cambios.precio === undefined ? 'Por cambio de grado' : 'Desde la miniatura de captura' });
    // 409 = ya había una pendiente de esta pieza: el dueño ya la tiene. Otro error: lo demás quedó guardado, el precio no.
    const error = pedida.status === 409 || pedida.ok ? '' : (await pedida.json().catch(() => ({})) as { error?: string }).error ?? 'No se pudo pedir el cambio de precio.';
    return json({ ...guardada, ...partesDeNombre(guardada.nombre, guardada.marca), solicitud_precio: !error,
      aviso: error || 'Se pidió el cambio de precio a gerencia' });
  }
  return json(guardada ? { ...guardada, ...partesDeNombre(guardada.nombre, guardada.marca) } : guardada);
}

/**
 * Codigo ED- nuevo: el rowid, o el siguiente al mayor que ya existe si ese rowid ya
 * se uso. SQLite reutiliza el rowid mas alto al borrar (fusionar/descartar), y una
 * fusion deja vivo el codigo de la borrada: sin esto, la siguiente pieza chocaria
 * con el indice unico o heredaria una etiqueta ya pegada.
 * ponytail: max() recorre los codigos ED-; un contador en config si el catalogo crece mucho.
 */
const CODIGO_NUEVO = `'ED-' || printf('%06d', max(rowid,
  (select coalesce(max(cast(substr(codigo, 4) as integer)), 0) + 1 from productos where codigo like 'ED-%')))`;

// El reclamo registra exactamente el papel preparado, incluso si hay una edicion entre las dos peticiones.
const VERSION_ETIQUETA = `json_array(codigo, precio, case when precio_lista > precio then precio_lista else 0 end,
  trim(nombre), trim(coalesce(talla, '')), semana_ingreso, stock)`;

/** Los ids de un cuerpo `{ ids }`: de 1 a 100 UUID validos, sin repetir, o null. */
function idsDeEtiquetas(cuerpo: { ids?: unknown } | null): string[] | null {
  const ids = cuerpo?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100) return null;
  const limpios = [...new Set(ids.map(String))].filter((id) => UUID.test(id));
  return limpios.length > 0 ? limpios : null;
}

/**
 * Asigna el codigo de barras a las piezas que se van a etiquetar y las devuelve.
 * El codigo se mina una sola vez: una pieza que ya trae etiqueta impresa conserva
 * el suyo, porque reimprimir con otro codigo deja el papel del anaquel huerfano.
 * Con `reclamar: true` (+ `reimprimir`, `origen`, como en /api/etiquetas/enviadas) reclama ademas lo preparado en la misma
 * llamada y responde `{ piezas, reclamadas, ahora, marcas }` en vez de la lista sola (#492).
 */
async function prepararEtiquetas(request: Request, env: Env, propietario: string, correo: string, hostVendedor: boolean): Promise<Response> {
  const { ids, reclamar, reimprimir, origen } = (await request.json()) as { ids?: unknown; reclamar?: unknown; reimprimir?: unknown; origen?: unknown };
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100) {
    return json({ error: 'Selecciona entre 1 y 100 piezas.' }, 400);
  }
  const limpios = ids.map(String).filter((id) => UUID.test(id));
  if (limpios.length === 0) {
    return json({ error: 'Identificadores invalidos.' }, 400);
  }

  // Un solo parametro para los UUID: 100 piezas mas el propietario excederian el limite de 100 de D1.
  const seleccion = JSON.stringify(limpios);
  // Una por una y en orden de captura: cada codigo nuevo ve el anterior (CODIGO_NUEVO).
  const { results: porCodificar } = await env.DB.prepare(
    `select id from productos where id in (select value from json_each(?)) and propietario = ? and estado_analisis = 'listo' and precio > 0 and por_aprobar = 0 and (codigo is null or codigo = '') order by rowid`,
  )
    .bind(seleccion, propietario)
    .all<{ id: string }>();
  const ahora = new Date().toISOString();
  if (porCodificar.length) {
    await env.DB.batch(porCodificar.map(({ id }) => env.DB.prepare(
      `update productos set codigo = ${CODIGO_NUEVO}, actualizado_en = ?, modificado_por = ?
       where id = ? and estado_analisis = 'listo' and precio > 0 and por_aprobar = 0 and (codigo is null or codigo = '')`,
    ).bind(ahora, correo, id)));
  }

  const { results } = await env.DB.prepare(
    `select id, codigo, nombre, categoria, marca, talla, precio, precio_lista, semana_ingreso, destino, stock, estado_fisico, por_aprobar, suma_por_aprobar,
       ${VERSION_ETIQUETA} as etiqueta_version
     from productos where id in (select value from json_each(?)) and propietario = ? and estado_analisis <> 'descartado' order by rowid`,
  )
    .bind(seleccion, propietario)
    .all<{ id: string; etiqueta_version: string }>();

  const piezas = await conExistencia(env, results);   // #1161: la existencia de todas las tiendas, para el tope de copias
  if (reclamar !== true) return json(piezas);
  // Prepara y reclama en una sola llamada (#492): ahorra un viaje por pieza. Cada reclamo exige la version que se acaba de leer.
  const reclamo = await reclamarLote(env, propietario, results.map((p) => p.id), {
    reimprimir: reimprimir === true, origen: origenDe(origen, hostVendedor), versiones: new Map(results.map((p) => [p.id, p.etiqueta_version])),
  });
  return json({ piezas, ...reclamo });
}

/**
 * Registro compartido de etiquetas enviadas (Issue #440, migracion 049). Una fila por pieza con lo que
 * dice la etiqueta que salio y desde donde. La PC y el celular piden quedarse con la etiqueta ANTES de
 * mandarla: el primero que llega la imprime y el otro la omite. Cada pieza es UNA sentencia (insert o
 * upsert condicionado), asi que dos peticiones a la vez no pueden ganar las dos, y `changes` dice quien
 * gano: el batch no protege lecturas anteriores ni aborta con cero filas, por eso todas las condiciones
 * van dentro de la sentencia.
 *
 * Se queda con ella si no habia marca, si la marca ya no dice lo mismo que la pieza (precio, precio
 * tachado, nombre o talla: la misma regla que etiquetaVigente en etiquetera.js) o si se pide
 * `reimprimir` (la reimpresion explicita). Una pieza sin codigo, sin existencia o que no esta lista no
 * tiene etiqueta que registrar. Responde `reclamadas` (las que gano esta peticion) y `marcas` (la que
 * quedo para cada pieza; ninguna de piezas ajenas).
 */
async function reclamarEtiquetas(request: Request, env: Env, propietario: string, hostVendedor: boolean): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as { ids?: unknown; reimprimir?: unknown; version?: unknown; origen?: unknown } | null;
  const ids = idsDeEtiquetas(cuerpo);
  if (!ids) return json({ error: 'Selecciona entre 1 y 100 piezas.' }, 400);
  const version = cuerpo?.version ?? null;
  if (version !== null && (typeof version !== 'string' || version.length > 2000 || ids.length !== 1)) {
    return json({ error: 'Versión de etiqueta inválida.' }, 400);
  }
  return json(await reclamarLote(env, propietario, ids, {
    reimprimir: cuerpo?.reimprimir === true, origen: origenDe(cuerpo?.origen, hostVendedor), versiones: version === null ? undefined : new Map([[ids[0], version]]),
  }));
}

const origenDe = (origen: unknown, hostVendedor: boolean) => origen === 'pc' || origen === 'celular' ? origen : hostVendedor ? 'celular' : 'pc';

/** El reclamo en si, compartido por /api/etiquetas/enviadas y por /api/etiquetas con `reclamar` (#492). `versiones`: id -> version que debe seguir vigente. */
async function reclamarLote(env: Env, propietario: string, ids: string[], { reimprimir, origen, versiones }: { reimprimir: boolean; origen: string; versiones?: Map<string, string> }) {
  const ahora = new Date().toISOString();
  const forzar = reimprimir ? 1 : 0;
  const resultados = ids.length === 0 ? [] : await env.DB.batch(ids.map((id) => {
    const version = versiones?.get(id) ?? null;
    return env.DB.prepare(
    `insert into etiquetas_enviadas (producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen)
     select id, ?, precio, case when precio_lista > precio then precio_lista else 0 end, trim(nombre), trim(coalesce(talla, '')), ?
     from productos where id = ? and propietario = ? and estado_analisis = 'listo' and destino = 'etiqueta'
       and trim(nombre) <> '' and precio > 0 and codigo <> '' and ${CON_EXISTENCIA('productos')} and por_aprobar = 0 and ${SIN_SUMA_RETENIDA('productos')}
       and (? is null or ${VERSION_ETIQUETA} = ?)
     on conflict (producto_id) do update set etiqueta_en = excluded.etiqueta_en, etiqueta_precio = excluded.etiqueta_precio,
       etiqueta_precio_lista = excluded.etiqueta_precio_lista, etiqueta_nombre = excluded.etiqueta_nombre,
       etiqueta_talla = excluded.etiqueta_talla, etiqueta_origen = excluded.etiqueta_origen
     where ? = 1 or etiqueta_precio <> excluded.etiqueta_precio or etiqueta_precio_lista <> excluded.etiqueta_precio_lista
       or etiqueta_nombre <> excluded.etiqueta_nombre or etiqueta_talla <> excluded.etiqueta_talla`,
    ).bind(ahora, origen, id, propietario, version, version, forzar);
  }));
  const reclamadas = ids.filter((_, i) => (resultados[i]?.meta?.changes ?? 0) > 0);
  // Una etiqueta que sí salió (Buscar, Imprimir) ya no espera su revisión (#705): sin esto el ✎ de Capturar no se quitaba.
  // La impresión automática nunca llega aquí con una pieza por revisar: imprimir-lote la salta.
  if (reclamadas.length) await env.DB.prepare('update productos set por_revisar = 0 where por_revisar = 1 and id in (select value from json_each(?))')
    .bind(JSON.stringify(reclamadas)).run();
  const { results } = await env.DB.prepare(
    `select producto_id, etiqueta_en, etiqueta_precio, etiqueta_precio_lista, etiqueta_nombre, etiqueta_talla, etiqueta_origen
     from etiquetas_enviadas where producto_id in (select value from json_each(?))
       and producto_id in (select id from productos where propietario = ?)`,
  ).bind(JSON.stringify(ids), propietario).all<{ producto_id: string }>();
  // `ahora` es la hora de ESTE reclamo: la que quedo en cada fila de `reclamadas` al ganar. No se relee de `marcas`,
  // donde otra pantalla pudo reclamar de nuevo entre el batch y la lectura; con la hora ajena soltar borraria su reclamo.
  return {
    reclamadas,
    ahora,
    marcas: Object.fromEntries(results.map(({ producto_id, ...marca }) => [producto_id, marca])),
  };
}

/**
 * "No salio" (#440): la marca de esas piezas se borra para que la etiqueta pueda volver a salir. `etiquetas_en`
 * ({ id: ahora }, la hora del reclamo que el dispositivo hizo; es obligatorio) vuelve el borrado condicional, en la misma
 * sentencia: solo se borra la fila si sigue siendo ESE reclamo, asi un dispositivo nunca suelta el reclamo posterior de
 * otro. Una pieza sin hora en el mapa no se toca. `soltadas` = filas borradas.
 */
async function soltarEtiquetas(request: Request, env: Env, propietario: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => null)) as { ids?: unknown; etiquetas_en?: unknown } | null;
  const ids = idsDeEtiquetas(cuerpo);
  if (!ids) return json({ error: 'Selecciona entre 1 y 100 piezas.' }, 400);
  const en = cuerpo?.etiquetas_en;
  if (en === null || typeof en !== 'object' || Array.isArray(en)) return json({ error: 'Reclamos inválidos.' }, 400);
  const mapa = en as Record<string, unknown>;
  const pares = [];
  for (const id of ids) {
    const hora = mapa[id];
    if (hora === undefined) continue;
    if (typeof hora !== 'string' || hora.length === 0 || hora.length > 40) return json({ error: 'Reclamos inválidos.' }, 400);
    pares.push({ id, en: hora });
  }
  if (pares.length === 0) return json({ soltadas: 0 });
  const { meta } = await env.DB.prepare(
    `delete from etiquetas_enviadas
     where exists (select 1 from json_each(?) j where json_extract(j.value, '$.id') = producto_id and json_extract(j.value, '$.en') = etiqueta_en)
       and producto_id in (select id from productos where propietario = ?)`,
  ).bind(JSON.stringify(pares), propietario).run();
  return json({ soltadas: meta.changes });
}

/** Lo que la automática de la PC puede etiquetar de una pieza (alias `p`): lista, de etiqueta, con nombre, precio y existencia. El código (`p.codigo <> ''`) se pide aparte: se asigna al imprimir la primera vez. */
const PIEZA_ETIQUETABLE = `p.sin_inventario = 0 and p.estado_analisis = 'listo' and p.destino = 'etiqueta' and p.precio > 0 and ${CON_EXISTENCIA('p')}
  and p.por_revisar = 0 and p.por_aprobar = 0 and ${SIN_SUMA_RETENIDA('p')} and trim(p.nombre) <> ''`;

/**
 * POST `{ crear: [{ id, producto_id, copias }] }` (#787): un aparato que no imprime manda una REIMPRESIÓN explícita a la PC.
 * `id` lo genera el cliente: un reintento (`on conflict do nothing`) no duplica. `copias` 1..99; la automática las topa a la existencia al imprimir.
 * Solo si la etiqueta original YA salió (hay marca en etiquetas_enviadas): una pieza nunca impresa ya está en la cola normal de la PC,
 * que la saca con toda su existencia, y una deuda más la sacaría dos veces. Por pieza: `creada`, `ya` (reintento), `pendiente` o `rechazada`.
 */
async function crearDeudasEtiquetas(env: Env, propietario: string, crear: unknown): Promise<Response> {
  if (!Array.isArray(crear) || crear.length === 0 || crear.length > 50) return json({ error: 'Selecciona entre 1 y 50 etiquetas.' }, 400);
  const pedidas = new Map<string, { id: string; producto_id: string; copias: number }>();
  for (const c of crear as Array<Record<string, unknown>>) {
    const { id, producto_id: pieza, copias } = c ?? {};
    if (typeof id !== 'string' || !UUID.test(id) || typeof pieza !== 'string' || !UUID.test(pieza) || !Number.isInteger(copias) || (copias as number) < 1 || (copias as number) > 99) {
      return json({ error: 'Etiqueta inválida: id, pieza y copias de 1 a 99.' }, 400);
    }
    if (pedidas.has(id)) return json({ error: 'Etiqueta repetida.' }, 400);
    pedidas.set(id, { id, producto_id: pieza, copias: copias as number });
  }
  const lista = [...pedidas.values()], ahora = new Date().toISOString();
  const resultados = await env.DB.batch(lista.map((d) => env.DB.prepare(
    `insert into etiquetas_deuda (id, producto_id, copias, creado_en, reimpresion)
     select ?, p.id, ?, ?, 1 from productos p
     where p.id = ? and p.propietario = ? and ${PIEZA_ETIQUETABLE} and p.codigo <> '' and exists (select 1 from etiquetas_enviadas e where e.producto_id = p.id)
     on conflict (id) do nothing`).bind(d.id, d.copias, ahora, d.producto_id, propietario)));
  const piezas = new Map((await env.DB.prepare(
    `select p.id, ${existenciaTotalSql('p.stock', 'p.id')} as stock, ${PIEZA_ETIQUETABLE} as ok, exists (select 1 from etiquetas_enviadas e where e.producto_id = p.id) as impresa
     from productos p where p.propietario = ? and p.id in (select value from json_each(?))`)
    .bind(propietario, JSON.stringify([...new Set(lista.map((d) => d.producto_id))])).all<{ id: string; stock: number; ok: number; impresa: number }>()).results.map((r) => [r.id, r]));
  const existentes = new Set((await env.DB.prepare(
    `select d.id || '|' || d.producto_id as llave from etiquetas_deuda d join productos p on p.id = d.producto_id and p.propietario = ?
     where d.id in (select value from json_each(?))`)
    .bind(propietario, JSON.stringify(lista.map((d) => d.id))).all<{ llave: string }>()).results.map((r) => r.llave));
  return json({ resultados: lista.map((d, i) => {
    const pieza = piezas.get(d.producto_id);
    const copias = Math.min(d.copias, pieza?.stock ?? 0);
    if ((resultados[i]?.meta?.changes ?? 0) > 0) return { id: d.id, estado: 'creada', copias };
    if (existentes.has(`${d.id}|${d.producto_id}`)) return { id: d.id, estado: 'ya', copias };
    return { id: d.id, estado: pieza?.ok && !pieza.impresa ? 'pendiente' : 'rechazada', copias: 0 };
  }) });
}

/**
 * Etiquetas debidas (#783, migración 074; reimpresiones #787, migración 075). Una por «+N» de captura (folio de su ajuste) o por reimpresión pedida. Una fila por suma, con el folio de su ajuste.
 *  - GET `?desde=`: las pendientes creadas desde esa hora que la automática de la PC puede imprimir ya: la pieza sigue lista, con código,
 *    existencia y una etiqueta enviada ANTES de la suma (si aún no salió, la etiqueta normal ya trae la existencia con el +N).
 *    `copias` = lo debido topado a la existencia de ahora. Lee solo el índice parcial de pendientes.
 *  - POST `{ ids }` (folios): reclamarlas. Una sentencia condicional por folio (`reclamada_en = ''`), así que dos pantallas no ganan la
 *    misma. `reclamadas` = las que ganó esta petición, `existen` = las que hay (una que existe y no se ganó la tiene otra pantalla),
 *    `ahora` = la hora del reclamo, para soltar solo lo propio.
 *  - DELETE `{ ids, etiquetas_en }`: «no salió», mismo trato que soltarEtiquetas: solo se suelta si sigue siendo ESE reclamo.
 * #1260: con una sucursal en `tienda` (/api/etiquetas-tienda) es SU lista de cambios de precio (migración 147): GET la trae con la existencia
 * de esa tienda (`stock` = copias), y reclamar o soltar solo alcanza filas de esa tienda. Sin `tienda` = la cola de Soledad.
 */
async function deudasEtiquetas(request: Request, env: Env, url: URL, propietario: string, tienda: Tienda = TIENDA_CENTRAL): Promise<Response> {
  const sucursal = tienda !== TIENDA_CENTRAL;
  if (request.method === 'GET' && sucursal) {
    const { results } = await env.DB.prepare(
      `select d.id, p.codigo, p.nombre, p.categoria, p.marca, p.talla, p.precio, p.precio_lista, p.semana_ingreso, p.estado_fisico, x.unidades as stock
       from etiquetas_deuda d join productos p on p.id = d.producto_id join existencia_tienda x on x.producto_id = d.producto_id and x.tienda = d.tienda
       where d.tienda = ? and d.reclamada_en = '' and x.unidades > 0 and p.propietario = ? and p.sin_inventario = 0 and p.estado_analisis = 'listo'
         and p.destino = 'etiqueta' and p.precio > 0 and p.codigo <> '' and p.por_aprobar = 0
       order by d.creado_en, p.codigo limit ${LIMITE_PENDIENTES}`,
    ).bind(tienda, propietario).all();
    return json({ tienda: TIENDAS[tienda].nombre, piezas: results });
  }
  if (request.method === 'GET') {
    const desde = url.searchParams.get('desde');
    if (!desde || !Number.isFinite(Date.parse(desde)) || new Date(desde).toISOString() !== desde) return json({ error: 'Fecha inválida.' }, 400);
    const { results } = await env.DB.prepare(
      `select d.id, d.producto_id, min(d.copias, ${existenciaTotalSql('p.stock', 'p.id')}) as copias, d.reimpresion
       from etiquetas_deuda d join productos p on p.id = d.producto_id left join etiquetas_enviadas e on e.producto_id = d.producto_id
       where d.tienda = '${TIENDA_CENTRAL}' and d.reclamada_en = '' and d.por_aprobar = 0 and d.creado_en >= ? and p.propietario = ? and ${PIEZA_ETIQUETABLE} and p.codigo <> ''
         and (d.reimpresion = 1 or e.etiqueta_en < d.creado_en)
       order by d.creado_en limit 50`,
    ).bind(desde, propietario).all();
    return json(results);
  }
  const cuerpo = (await request.json().catch(() => null)) as { ids?: unknown; etiquetas_en?: unknown; crear?: unknown } | null;
  if (request.method === 'POST' && !sucursal && cuerpo?.crear !== undefined) return await crearDeudasEtiquetas(env, propietario, cuerpo.crear);
  const ids = idsDeEtiquetas(cuerpo);
  if (!ids) return json({ error: 'Selecciona entre 1 y 100 etiquetas.' }, 400);
  const propia = `etiquetas_deuda.tienda = '${tienda}' and exists (select 1 from productos where id = etiquetas_deuda.producto_id and propietario = ?)`;
  if (request.method === 'DELETE') {
    const en = cuerpo?.etiquetas_en;
    if (en === null || typeof en !== 'object' || Array.isArray(en)) return json({ error: 'Reclamos inválidos.' }, 400);
    const mapa = en as Record<string, unknown>;
    const pares = ids.filter((id) => mapa[id] !== undefined).map((id) => ({ id, en: mapa[id] }));
    if (pares.some((p) => typeof p.en !== 'string' || p.en.length === 0 || p.en.length > 40)) return json({ error: 'Reclamos inválidos.' }, 400);
    if (pares.length === 0) return json({ soltadas: 0 });
    const { meta } = await env.DB.prepare(
      `update etiquetas_deuda set reclamada_en = ''
       where exists (select 1 from json_each(?) j where json_extract(j.value, '$.id') = etiquetas_deuda.id and json_extract(j.value, '$.en') = etiquetas_deuda.reclamada_en) and ${propia}`,
    ).bind(JSON.stringify(pares), propietario).run();
    return json({ soltadas: meta.changes });
  }
  const ahora = new Date().toISOString();
  const resultados = await env.DB.batch(ids.map((id) => env.DB.prepare(
    `update etiquetas_deuda set reclamada_en = ? where id = ? and reclamada_en = '' and por_aprobar = 0 and ${propia}`).bind(ahora, id, propietario)));
  const { results } = await env.DB.prepare(`select id from etiquetas_deuda where id in (select value from json_each(?)) and ${propia}`)
    .bind(JSON.stringify(ids), propietario).all<{ id: string }>();
  return json({ reclamadas: ids.filter((_, i) => (resultados[i]?.meta?.changes ?? 0) > 0), existen: results.map((r) => r.id), ahora });
}

/** #1260: cada sucursal tiene su impresora, así que su calibración: `<clave>_<tienda>`. Soledad usa la clave sola, como siempre. */
const esSucursal = (tienda: string): tienda is Tienda => esTienda(tienda) && tienda !== TIENDA_CENTRAL;
const claveCalibracion = (clave: string, tienda: string) => (esSucursal(tienda) ? `${clave}_${tienda}` : clave);

/** Solo lo que la etiquetera necesita (Issue #89): el celular lo lee, no ve el resto de `config`. Sin calibración propia, la sucursal parte de la de Soledad. */
async function leerCalibracion(env: Env, tienda: string): Promise<Response> {
  const config = await leerConfig(env);
  return json(Object.fromEntries(['etiqueta_corrimiento', 'etiqueta_modulo']
    .map((clave) => [clave, config[claveCalibracion(clave, tienda)] ?? config[clave]]).filter(([, valor]) => valor !== undefined)));
}

/** Mismas restricciones de venta, pedido y publicación, comprobadas dentro del batch. */
const BORRADOR_RETIRABLE = `sin_inventario = 0
  and not ${fueraDeSoledad('productos.id')}
  and not exists (select 1 from venta_lineas where producto_id = productos.id)
  and not exists (select 1 from pedido_lineas where producto_id = productos.id)
  and not exists (select 1 from ml_publicaciones where producto_id = productos.id
    and estado not in ('cerrada', 'vendida') and (ml_item_id is not null
      or (estado = 'publicando' and actualizado_en >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 minutes'))))`;

/** Suma la repetida una sola vez y mantiene su etiqueta vendible en la original. */
async function fusionarBorrador(id: string, request: Request, env: Env, propietario: string, correo: string): Promise<Response> {
  const { destino_id } = (await request.json()) as { destino_id?: unknown };
  const destinoId = String(destino_id ?? '');
  if (!UUID.test(id) || !UUID.test(destinoId) || id === destinoId) {
    return json({ error: 'Identificador invalido.' }, 400);
  }
  const piezas = await env.DB.prepare(`select id, codigo, stock, estado_analisis from productos
    where id in (?, ?) and propietario = ?`).bind(id, destinoId, propietario)
    .all<{ id: string; codigo: string | null; stock: number; estado_analisis: string }>();
  if (piezas.results.length !== 2) return json({ error: 'Pieza no encontrada.' }, 404);
  const dosEtiquetas = 'Las dos piezas ya tienen etiqueta: son piezas distintas. Corrige la existencia de cada una o descarta la que no exista.';
  if (piezas.results.every((p) => p.codigo)) return json({ error: dosEtiquetas }, 409);
  const codigo = piezas.results.find((p) => p.id === id)!.codigo || '';
  if (piezas.results.some((p) => p.estado_analisis === 'descartado')) return json({ error: 'La pieza ya fue descartada.' }, 409);
  if (piezas.results.reduce((n, p) => n + p.stock, 0) > 999) {
    return json({ error: 'Con esa suma pasa de 999 piezas en existencia.' }, 409);
  }
  if (await publicacionViva(env, id)) return json({ error: 'Tiene publicación en Mercado Libre: ciérrala primero.' }, 409);
  if (await enPedido(env, id)) return json({ error: 'Está en un pedido: no se puede borrar.' }, 409);
  if (await tieneUnidadesFuera(env, id) || await tieneUnidadesFuera(env, destinoId)) return json({ error: MENSAJE_FUERA_DE_SOLEDAD }, 409);   // R3 de #793

  const ahora = new Date().toISOString();
  let borrado: D1Result;
  try {
    // Cero filas no aborta D1: cualquier precondición falsa fuerza el trigger stock_no_negativo.
    const resultados = await env.DB.batch([
      env.DB.prepare(`update productos set stock = case when
        exists (select 1 from productos where id = ?1 and propietario = ?3
          and coalesce(codigo, '') = ?4 and estado_analisis <> 'descartado' and ${BORRADOR_RETIRABLE})
        and exists (select 1 from productos where id = ?2 and propietario = ?3
          and estado_analisis <> 'descartado' and sin_inventario = 0
          and not ${fueraDeSoledad('productos.id')}
          and estado_fisico = (select estado_fisico from productos where id = ?1)
          and coalesce(talla, '') = (select coalesce(talla, '') from productos where id = ?1)
          and (?4 = '' or coalesce(codigo, '') = '')
          and stock + (select stock from productos where id = ?1) <= 999)
        then stock else -1 end where id in (?1, ?2)`).bind(id, destinoId, propietario, codigo),
      // Rastro (#480): la fila origen se borra; sus dos renglones conservan código y nombre. La guarda de arriba aborta si falla.
      env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
        select ?, id, coalesce(codigo, ''), nombre, 'fusion', stock, stock, 0, ?, ? from productos where id = ? and stock > 0`)
        .bind(crypto.randomUUID(), correo, ahora, id),
      env.DB.prepare(`update productos set stock = stock + (select stock from productos where id = ?),
        actualizado_en = ? where id = ?`).bind(id, ahora, destinoId),
      env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
        select ?, d.id, coalesce(nullif(d.codigo, ''), o.codigo, ''), d.nombre, 'fusion', o.stock, d.stock - o.stock, d.stock, ?, ?
        from productos d, productos o where d.id = ? and o.id = ? and o.stock > 0 and changes() = 1`)
        .bind(crypto.randomUUID(), correo, ahora, destinoId, id),
      // Liberar primero el código único: la etiqueta pegada debe resolver a la original vendible.
      env.DB.prepare('update productos set codigo = null, modificado_por = ? where id = ? and codigo = ?').bind(correo, id, codigo),
      env.DB.prepare(`update productos set codigo = ?, modificado_por = ? where id = ?
        and (codigo is null or codigo = '') and ? <> ''`).bind(codigo, correo, destinoId, codigo),
      env.DB.prepare("delete from productos where id = ? and (codigo is null or codigo = '')").bind(id),
    ]);
    borrado = resultados[6];
  } catch (error) {
    if (!String(error).includes('stock insuficiente')) throw error;
    const { results } = await env.DB.prepare('select id, codigo from productos where id in (?, ?) and propietario = ?')
      .bind(id, destinoId, propietario).all<{ id: string; codigo: string | null }>();
    return results.length !== 2 ? json({ error: 'Pieza no encontrada.' }, 404)
      : results.every((p) => p.codigo) ? json({ error: dosEtiquetas }, 409)
      : json({ error: 'La pieza cambió, tiene otro grado o talla, fue descartada o tiene venta, pedido o publicación. Revisa y vuelve a intentar.' }, 409);
  }
  if (borrado.meta.changes) await env.FOTOS.delete(`fotos/${id}.jpg`);
  if (borrado.meta.changes) await env.FOTOS.delete(`recortes/${id}.webp`);
  const final = await env.DB.prepare('select stock from productos where id = ?').bind(destinoId).first<{ stock: number }>();
  if (!final) return json({ error: 'Pieza no encontrada.' }, 404);
  return json({ id, destino_id: destinoId, stock: final.stock });
}

async function descartarBorrador(id: string, env: Env, propietario: string, correo: string): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  const fila = await env.DB.prepare('select propietario, estado_analisis from productos where id = ?')
    .bind(id).first<{ propietario: string; estado_analisis: string }>();
  if (fila && fila.propietario !== propietario) return json({ error: 'Pieza no encontrada.' }, 404);
  if (!fila || fila.estado_analisis === 'descartado') return json({ id, descartado: true });
  if (await publicacionViva(env, id)) return json({ error: 'Tiene publicación en Mercado Libre: ciérrala primero.' }, 409);
  if (await enPedido(env, id)) return json({ error: 'Está en un pedido: no se puede borrar.' }, 409);
  if (await tieneUnidadesFuera(env, id)) return json({ error: MENSAJE_FUERA_DE_SOLEDAD }, 409);   // R3 de #793
  let borrado: D1Result;
  try {
    const resultados = await env.DB.batch([
      env.DB.prepare(`update productos set stock = case when propietario = ? and ${BORRADOR_RETIRABLE}
        then stock else -1 end where id = ?`).bind(propietario, id),
      // Rastro (#480): lo que desaparece (cualquiera de las dos ramas de abajo) queda en conteo_ajustes con código y nombre.
      env.DB.prepare(`insert into conteo_ajustes (id, producto_id, codigo, nombre, motivo, cantidad, antes, despues, ajustado_por, ajustado_en)
        select ?, id, coalesce(codigo, ''), nombre, 'descarte', stock, stock, 0, ?, ? from productos
        where id = ? and stock > 0 and estado_analisis <> 'descartado'`)
        .bind(crypto.randomUUID(), correo, new Date().toISOString(), id),
      env.DB.prepare(`update productos set stock = 0, estado_analisis = 'descartado', actualizado_en = ?, modificado_por = ?
        where id = ? and codigo is not null and codigo <> ''`).bind(new Date().toISOString(), correo, id),
      env.DB.prepare(`delete from productos where id = ? and (codigo is null or codigo = '')
        and estado_analisis <> 'descartado'`).bind(id),
    ]);
    borrado = resultados[3];
  } catch (error) {
    if (!String(error).includes('stock insuficiente')) throw error;
    return json({ error: 'La pieza cambió o tiene venta, pedido o publicación. Revisa y vuelve a intentar.' }, 409);
  }
  if (borrado.meta.changes) await env.FOTOS.delete(`fotos/${id}.jpg`);
  if (borrado.meta.changes) await env.FOTOS.delete(`recortes/${id}.webp`);
  return json({ id, descartado: true });
}

/** Los porcentajes y limites que gobiernan el precio. Solo enteros. */
async function guardarConfig(request: Request, env: Env, correo = ''): Promise<Response> {
  const cambios = (await request.json()) as Record<string, unknown>;
  const entradas = Object.entries(cambios);
  if (entradas.length === 0 || entradas.length > 40) {
    return json({ error: 'Configuracion invalida.' }, 400);
  }
  // #1161: lo que se cambia aquí (metas, fondos, tope de retiro, comisión) también queda en el historial de /cm.
  const previos = new Map((await env.DB.prepare('select clave, valor from config').all<{ clave: string; valor: string }>()).results.map((f) => [f.clave, f.valor]));
  const historial: [string, string | null, string | null][] = [];
  for (const [clave, valor] of entradas) {
    // #863: null quita el fondo propio de una caja y la regresa al centralizado.
    if (valor === null && esClaveFondoCaja(clave)) {
      await env.DB.prepare('delete from config where clave = ?').bind(clave).run();
      historial.push([clave, previos.get(clave) ?? null, null]);
      continue;
    }
    const numero = Math.round(Number(valor));
    // El tope de retiros (#846) son centavos enteros; un monto con decimales o vacio no se redondea en silencio.
    const topeMalo = clave === CLAVE_TOPE_RETIRO && (valor === '' || valor === null || typeof valor === 'boolean' || !Number.isInteger(Number(valor)) || numero > 100_000_000);
    // La primera semana del bono por tienda (#930) es un lunes real como AAAAMMDD; 0 la apaga.
    if (clave === 'bono_dia_tienda_desde') return json({ error: 'Esa fecha se cambia en el Centro de Mando.' }, 400);   // #1263: allá se niega una fecha pasada
    const desdeMalo = clave === CLAVE_BONO_DESDE && (valor === '' || valor === null || typeof valor === 'boolean' || !Number.isInteger(Number(valor)) || (Number(valor) !== 0 && !fechaBono(Number(valor))));
    if (!/^[a-z_0-9]{1,40}$/.test(clave) || !Number.isFinite(numero) || numero < 0 || topeMalo || desdeMalo || configInvalida(clave, valor)) {
      return json({ error: `Valor invalido para ${clave}.` }, 400);
    }
    await env.DB.prepare(
      `insert into config (clave, valor) values (?, ?)
       on conflict (clave) do update set valor = excluded.valor`,
    )
      .bind(clave, String(numero))
      .run();
    historial.push([clave, previos.get(clave) ?? null, String(numero)]);
  }
  const filas = await historialConfig(env, correo, 'config', historial);
  if (filas.length) await env.DB.batch(filas);
  return json(await leerConfig(env));
}

const FAMILIAS_MAX = 40;

/** Las familias de banda y los siete precios que comparten, para /bandas, el admin y la tarjeta. */
/**
 * Calibracion de la etiquetera (Issue #89): la guarda quien imprime, no solo el
 * dueno, y vive en `config` para que todos los navegadores y el sandbox la
 * compartan. Corrimiento en puntos (puede ser negativo); ancho de barra 2-8.
 */
async function guardarCalibracion(request: Request, env: Env, tienda: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { corrimiento?: unknown; modulo?: unknown };
  const cambios: [string, number][] = [];
  if (cuerpo.corrimiento !== undefined) {
    const puntos = Number(cuerpo.corrimiento);
    if (!Number.isInteger(puntos) || Math.abs(puntos) > 200) return json({ error: 'Corrimiento invalido.' }, 400);
    cambios.push(['etiqueta_corrimiento', puntos]);
  }
  if (cuerpo.modulo !== undefined) {
    const puntos = Number(cuerpo.modulo);
    if (!Number.isInteger(puntos) || puntos < 2 || puntos > 8) return json({ error: 'Ancho de barra invalido.' }, 400);
    cambios.push(['etiqueta_modulo', puntos]);
  }
  if (cambios.length === 0) return json({ error: 'Nada que guardar.' }, 400);
  await env.DB.batch(cambios.map(([clave, valor]) =>
    env.DB.prepare(
      `insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor`,
    ).bind(claveCalibracion(clave, tienda), String(valor))));
  const config = await leerConfig(env);
  const de = (clave: string) => Number(config[claveCalibracion(clave, tienda)] ?? config[clave] ?? 0);
  return json({ corrimiento: de('etiqueta_corrimiento'), modulo: de('etiqueta_modulo') });
}

/**
 * Cada quien ve las familias de su propietario (#694). `?todas=1` trae las de los dos
 * (la tarjeta de bandas de la caja), pero FEP nunca ve las de la tienda.
 */
async function listarFamilias(env: Env, propietario: string, todas: boolean): Promise<Response> {
  const verTodas = todas && propietario !== 'fep';
  const [{ results }, filaExtra] = await Promise.all([
    env.DB.prepare(
      `select clave, nombre, prefijo, propietario from familias ${verTodas ? '' : 'where propietario = ?'} order by rowid`,
    ).bind(...(verTodas ? [] : [propietario])).all(),
    env.DB.prepare(`select valor from config where clave = 'bandas_extra'`).first<{ valor: string }>(),
  ]);
  return json({ montos: montosBandaActivos({ bandas_extra: filaExtra?.valor }), familias: results });
}

/**
 * Da de alta una familia de banda: su fila en `familias` y sus siete productos
 * de catalogo (sin existencias, como las demas bandas), en un solo batch. El
 * prefijo del codigo sale del nombre y nunca choca con uno ya usado.
 */
async function crearFamilia(request: Request, env: Env, propietario: string): Promise<Response> {
  const { nombre: crudo } = (await request.json()) as { nombre?: unknown };
  const nombre = String(crudo ?? '').replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (nombre.length < 2 || nombre.length > 24) {
    return json({ error: 'El nombre debe tener entre 2 y 24 caracteres.' }, 400);
  }
  const clave = nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!clave) {
    return json({ error: 'El nombre necesita letras o numeros.' }, 400);
  }

  const { results } = await env.DB.prepare('select clave, prefijo from familias').all<{ clave: string; prefijo: string }>();
  if (results.length >= FAMILIAS_MAX) {
    return json({ error: `Ya hay ${FAMILIAS_MAX} familias.` }, 400);
  }
  if (results.some((f) => f.clave === clave)) {
    return json({ error: 'Esa familia ya existe.' }, 409);
  }
  const prefijo = prefijoParaFamilia(nombre, new Set(results.map((f) => f.prefijo)));
  if (!prefijo) {
    return json({ error: 'No se pudo armar un codigo con ese nombre.' }, 400);
  }

  const config = await leerConfig(env);
  const ahora = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('insert into familias (clave, nombre, prefijo, creado_en, propietario) values (?, ?, ?, ?, ?)')
      .bind(clave, nombre, prefijo, ahora, propietario),
    ...montosBandaActivos(config).map((monto) => env.DB.prepare(
      `insert into productos (id, codigo, nombre, categoria, precio_lista, precio, estado_fisico,
                              estado_analisis, destino, stock, sin_inventario, semana_ingreso,
                              foto_key, creado_en, actualizado_en, propietario)
       values (?, ?, ?, 'otros', 0, ?, 'nuevo', 'listo', ?, 0, 1, 'S00', '', ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(), `${prefijo.toUpperCase()}${monto}`, `${nombre} $${monto}`,
      Number.parseInt(config[`banda_${monto}`] ?? '', 10) || monto * 100,
      `banda_${prefijo}${monto}`, ahora, ahora, propietario,
    )),
  ]);
  return json({ clave, nombre, prefijo }, 201);
}

/**
 * #884: dónde sí hay la pieza que la caja vio con existencia 0 aquí. Solo nombres de tienda, nunca cuántas unidades. La tienda es la de la
 * sesión (como en catalogo()); el bulto y el apartado se leen con las mismas reglas que «La tengo en la mano» (folioEnCaminoSql, validarEnMano).
 */
async function existenciaEnOtras(env: Env, url: URL, tienda: string): Promise<Response> {
  const codigo = (url.searchParams.get('codigo') ?? '').trim();
  if (!codigo) return json({ error: 'Falta el codigo.' }, 400);
  const p = await env.DB.prepare(
    `select p.id, p.codigo, p.sin_inventario, ${COLUMNAS_UBICACION}, ${folioEnCaminoSql('p.id')} as bulto,
       (select b.destino from bultos b where b.folio = ${folioEnCaminoSql('p.id')}) as destino,
       (select pe.folio from pedido_lineas pl join pedidos pe on pe.id = pl.pedido_id
         where pl.producto_id = p.id and pe.estado = 'apartado' order by pe.folio limit 1) as apartada
     from productos p where p.codigo = ?`,
  ).bind(codigo).first<Record<string, any>>();
  if (!p) return json({ error: 'Codigo no encontrado.' }, 404);
  if (p.sin_inventario) return json({ tiendas: [], bulto: null, apartada: null });
  const propia = esTienda(tienda) ? TIENDAS[tienda].nombre : '';
  const del_bulto = await delBulto(env, tienda, p.id);
  return json({
    tiendas: tiendasDe(p).filter((n) => n !== propia),
    bulto: p.bulto ? { folio: p.bulto, destino: nombreDestino(String(p.destino)), aqui: p.destino === tienda } : null,   // una tienda o «Mayoreo» (#1134)
    // #993: un apartado de un genérico es de OTRA pieza con la misma etiqueta; no se manda a cobrar su folio.
    apartada: p.apartada && !esGenerico(p.codigo) ? `P-${p.apartada}` : null,
    // #1082: solo si la caja puede cobrarla de un bulto sellado hacia esta tienda sin recibirlo antes: folio y cuántas unidades vienen.
    ...(del_bulto ? { del_bulto } : {}),
  });
}

/**
 * Catalogo para la caja: se guarda en el navegador y se cobra sin red.
 * Con `?desde=` solo lo que cambio despues (indice de la migracion 038), incluidas
 * las piezas que ya no se venden (precio 0) para que la caja las quite. Traer las
 * ~3000 piezas cada minuto agotaba la cuota diaria de lecturas de D1 (15/10).
 */
async function catalogo(env: Env, url: URL, tienda: string): Promise<Response> {
  // #795: la caja de una sucursal recibe la existencia de SU tienda (existencia_tienda) en lugar de productos.stock (Soledad). Las bandas y
  // botes (sin_inventario) no cuentan existencia y conservan su valor. Un cambio de existencia de la sucursal no mueve productos.actualizado_en:
  // el catálogo incremental también trae lo que cambió en existencia_tienda.
  const sucursal = tienda !== TIENDA_CENTRAL;
  const stock = sucursal
    ? `case when sin_inventario = 1 then stock else coalesce((select e.unidades from existencia_tienda e where e.producto_id = productos.id and e.tienda = ?), 0) end as stock`
    : 'stock';
  const cambio = sucursal
    ? '(actualizado_en > ? or exists (select 1 from existencia_tienda e where e.producto_id = productos.id and e.tienda = ? and e.actualizado_en > ?))'
    : 'actualizado_en > ?';
  const desde = url.searchParams.get('desde');
  if (desde !== null) {
    if (!Number.isFinite(Date.parse(desde))) return json({ error: 'Fecha invalida.' }, 400);
    const ahora = new Date().toISOString();
    const { results } = await env.DB.prepare(
      `select id, codigo, nombre, case when estado_analisis = 'descartado' then 0 else precio end as precio, sin_inventario, ${stock}, propietario, estado_fisico, categoria, marca, talla
       from productos where ${cambio} and codigo is not null and codigo <> ''`,
    ).bind(...(sucursal ? [tienda, new Date(desde).toISOString(), tienda, new Date(desde).toISOString()] : [new Date(desde).toISOString()])).all();
    return json({ ahora, piezas: results });
  }
  const { results } = await env.DB.prepare(
    // Grado D (#733): sin precio, pero la caja la recibe para avisar que no se vende en vez de «código no encontrado».
    `select id, codigo, nombre, precio, sin_inventario, ${stock}, propietario, estado_fisico, categoria, marca, talla
     from productos where codigo is not null and codigo <> '' and (precio > 0 or estado_fisico = 'caducado') and estado_analisis <> 'descartado'
     order by nombre`,
  ).bind(...(sucursal ? [tienda] : [])).all();
  return json(results);
}

interface LineaVenta {
  codigo?: unknown;
  nombre?: unknown;
  precio?: unknown;
  // Precio de catalogo que vio la caja; con Buen Fin `precio` ya viene rebajado (#772). Solo sirve para el precio anterior.
  precio_lista?: unknown;
  cantidad?: unknown;
  producto_id?: unknown;
  // «La tengo en la mano» (#832): { motivo, esperado }. Solo si la trae.
  en_mano?: unknown;
  // «Sin etiqueta» (#880): lo que es la pieza. Solo cuenta en la linea del producto LIBRE_ID, junto con su `precio`.
  descripcion?: unknown;
  // Caja de mayoreo (#1134): el folio BU-XXXXX de una caja publicada. Ese renglón no trae producto: el servidor pone sus piezas y su precio.
  caja_mayoreo?: unknown;
}

interface ProductoVenta {
  id: string;
  codigo: string | null;
  nombre: string;
  precio: number;
  sin_inventario: number;
  propietario?: string;
  estado_fisico?: string;
  precio_anterior?: number | null;
  precio_cambiado_en?: string | null;
  categoria?: string;
  /** Precio pactado en un pedido apartado (#772): no entra al Buen Fin. */
  pactado?: boolean;
}

// El precio que mostro la caja gana si es el anterior y el cambio es reciente (decision 7/10).
const VENTANA_PRECIO_ANTERIOR = 10 * 60_000;

interface LineaPreparada {
  producto_id: string;
  codigo: string;
  nombre: string;
  precio: number;
  cantidad: number;
  sinInventario: boolean;
  propietario: string;
}

/**
 * Del navegador solo se confia el producto y la cantidad: precio, nombre y
 * codigo salen del catalogo del servidor. Unica excepcion: el precio de la caja
 * vale si es exactamente el precio anterior y el cambio fue hace menos de 10
 * min de la hora de la venta (la caja aun no refrescaba el catalogo). Es
 * pura a proposito, para poder probarla sin D1: worker.ts solo junta el mapa
 * de productos antes de llamarla.
 * Buen Fin (#772): dentro de la ventana el precio de cada pieza baja segun su categoria, con la hora de la venta
 * (una venta cobrada sin red conserva lo que vio el cliente). Nunca se escribe en productos.precio.
 */
export function prepararLineas(
  lineasCliente: LineaVenta[],
  productos: Map<string, ProductoVenta>,
  horaVenta = Date.now(),
  buenFin: { desde: string; hasta: string } | null = null,
): { ok: true; lineas: LineaPreparada[] } | { ok: false; error: string } {
  if (lineasCliente.length === 0) {
    return { ok: false, error: 'La venta no tiene piezas.' };
  }
  const lineas: LineaPreparada[] = [];
  for (const l of lineasCliente) {
    const cantidad = Number(l.cantidad);
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 999) {
      return { ok: false, error: 'Cantidad invalida.' };
    }
    const productoId = String(l.producto_id ?? '');
    const producto = productos.get(productoId);
    if (!producto) {
      return { ok: false, error: 'Producto inexistente.' };
    }
    // «Sin etiqueta» (#880): el unico producto cuyo precio y descripcion salen de la caja. Sin Buen Fin: lo escrito es lo final.
    if (producto.id === LIBRE_ID) {
      const precio = l.precio;
      if (typeof precio !== 'number' || !Number.isInteger(precio) || precio < LIBRE_PRECIO_MIN || precio > LIBRE_PRECIO_MAX)
        return { ok: false, error: 'Pieza sin etiqueta: el precio debe ir de $1 a $20,000.' };
      const descripcion = descripcionLibre(l.descripcion);
      if (!descripcion) return { ok: false, error: 'Pieza sin etiqueta: escribe qué es (de 1 a 40 letras).' };
      lineas.push({ producto_id: producto.id, codigo: producto.codigo ?? '', nombre: `Sin etiqueta: ${descripcion}`, precio, cantidad,
        sinInventario: true, propietario: producto.propietario ?? 'dolaron' });
      continue;
    }
    // Grado D (#733): merma caducada. El servidor la rechaza aunque la caja la haya dejado pasar.
    if (producto.estado_fisico === 'caducado') {
      return { ok: false, error: `${producto.nombre || producto.codigo || 'La pieza'} está caducada (grado D): no se vende.` };
    }
    const cambio = Date.parse(producto.precio_cambiado_en ?? '');
    const vistoCaja = l.precio_lista ?? l.precio;
    const precioCaja = Number.isInteger(vistoCaja) && vistoCaja === producto.precio_anterior
      && horaVenta <= cambio + VENTANA_PRECIO_ANTERIOR;
    const base = precioCaja ? (vistoCaja as number) : producto.precio;
    // Un solo lugar decide quien entra: excluir a FEP (propietario) o a otros seria una linea mas aqui.
    const entra = !producto.pactado && producto.id !== ENVIO_ID && producto.codigo !== 'ENVIO';
    lineas.push({
      producto_id: producto.id,
      codigo: producto.codigo ?? '',
      nombre: producto.nombre,
      precio: entra ? precioBuenFin(base, producto.categoria, horaVenta, buenFin) : base,
      cantidad,
      sinInventario: producto.sin_inventario === 1,
      propietario: producto.propietario ?? 'dolaron',
    });
  }
  return { ok: true, lineas };
}

/** #1134: las cajas de mayoreo de la venta, solo si las hay (la respuesta de una venta normal no cambia): el ticket impreso dice sus reglas. */
const conCajas = async (env: Env, id: string) => { const mayoreo = await cajasDeVenta(env, id); return mayoreo.length ? { mayoreo } : {}; };

/**
 * Registra una venta. Idempotente por `id`: la caja lo genera antes de cobrar,
 * asi que reenviar la cola despues de una red caida no duplica el ticket ni
 * vuelve a descontar existencias.
 */
async function registrarVenta(request: Request, env: Env, ctx: ExecutionContext, correo: string, tienda: string): Promise<Response> {
  const venta = (await request.json()) as {
    id?: unknown; lineas?: unknown; forma_pago?: unknown;
    efectivo?: unknown; creado_en?: unknown;
    cliente_id?: unknown; dolarones?: unknown; codigo_socio?: unknown; codigo_vale?: unknown; caja?: unknown; imprimir_en?: unknown;
    descuento_id?: unknown; promo?: unknown; sin_red?: unknown; pedido_id?: unknown; anticipo?: unknown;
    clave_rastreo?: unknown; monto_transferido?: unknown; vendedora?: unknown; point_orden?: unknown; cajero?: unknown;
  };
  const id = String(venta.id ?? '');
  if (!UUID.test(id)) {
    return json({ error: 'Identificador de venta invalido.' }, 400);
  }
  if (!Array.isArray(venta.lineas) || venta.lineas.length === 0) {
    return json({ error: 'La venta no tiene piezas.' }, 400);
  }
  if (venta.lineas.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) {
    return json({ error: 'Línea de venta inválida.' }, 400);
  }
  const formaPago = String(venta.forma_pago ?? 'efectivo');
  if (!FORMAS_PAGO.has(formaPago)) {
    return json({ error: 'Forma de pago invalida.' }, 400);
  }
  const imprimirEn = venta.imprimir_en === undefined ? null : venta.imprimir_en;
  if (venta.imprimir_en !== undefined && !estacionValida(imprimirEn, tienda)) {
    return json({ error: 'Caja invalida.' }, 400);
  }
  if (imprimirEn && formaPago === 'efectivo') {
    return json({ error: 'En el celular sólo tarjeta o transferencia; no se puede cobrar efectivo con impresión remota.' }, 400);
  }
  if (imprimirEn && formaPago === 'mixto') {
    return json({ error: 'El pago mixto no se cobra desde el celular: usa la caja de la computadora.' }, 400);
  }
  // Quien cobro sale de Access; la caja es la suya (Issue #105) o la de la computadora, y debe ser de esta tienda (#793).
  // Se resuelve antes de escribir nada: una caja ajena rechaza la venta completa. Una venta encolada antes del corte de caja llega sin caja: ''.
  // #942: una venta sin red queda a nombre de quien la cobró y en la caja donde se cobró, no de quien tenga la sesión al sincronizar. `cajero` no entra
  // al hash: el primer envío (con red, sin respuesta) no lo llevaba y su reintento debe valer.
  const cobro = venta.sin_red === true ? await cajeroQueCobro(env, venta.cajero, tienda) : null;
  if (cobro) correo = cobro;
  const caja = cobro ? await cajaDeCobro(env, correo, venta.caja, tienda) : await cajaDe(env, correo, venta.caja, tienda);

  // Se compara el pedido que mando la caja, no el catalogo actual: un precio
  // cambiado despues de una venta no debe romper un reintento legitimo.
  // imprimir_en es el destino del papel, no el pedido: el primer registro lo
  // fija; reintentar desde otra estación no mueve ni duplica el ticket.
  let vendedora = typeof venta.vendedora === 'string' ? venta.vendedora : '';
  const pedido = JSON.stringify({
    // La marca «en la mano» (#832) entra al hash solo si la trae: una venta sin ella conserva el suyo.
    // Igual la pieza «sin etiqueta» (#880): su precio y descripcion entran al hash solo en la linea de LIBRE_ID; ninguna otra venta cambia.
    // Y el folio de una caja de mayoreo (#1134), solo en su renglón.
    lineas:(venta.lineas as LineaVenta[]).map((l) => [String(l.producto_id ?? ''), l.cantidad, ...(l.en_mano === undefined ? [] : [l.en_mano]),
      ...(l.producto_id === LIBRE_ID ? [l.precio, l.descripcion] : []), ...(l.caja_mayoreo === undefined ? [] : [l.caja_mayoreo])]),
    forma_pago:formaPago, efectivo:venta.efectivo ?? 0, creado_en:venta.creado_en ?? null,
    cliente_id:venta.cliente_id ?? null, dolarones:venta.dolarones ?? 0,
    codigo_socio:venta.codigo_socio ?? '', codigo_vale:venta.codigo_vale ?? '',
    caja:venta.caja ?? null,
    // Solo si lo trae: el hash de las ventas sin descuento no cambia y sus reintentos siguen valiendo.
    ...(venta.descuento_id ? { descuento_id:venta.descuento_id } : {}),
    ...(venta.promo ? { promo:venta.promo } : {}),
    ...(vendedora ? { vendedora } : {}),
    ...(venta.pedido_id ? { pedido_id:venta.pedido_id, anticipo:venta.anticipo ?? 0 } : {}),
    // Igual: solo si la trae (#593), para que los reintentos de ventas sin clave sigan valiendo.
    ...(venta.clave_rastreo ? { clave_rastreo:claveRastreoDe(venta.clave_rastreo), monto_transferido:venta.monto_transferido ?? 0 } : {}),
  });
  const pedidoHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pedido)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const reintento = async (): Promise<Response | null> => {
    const previo = await env.DB.prepare('select pedido_hash, imprimir_en, anticipo, pedido_id, total, descuento, cambio from ventas where id = ?').bind(id)
      .first<{ pedido_hash:string | null; imprimir_en:string | null; anticipo:number; pedido_id:string | null; total:number; descuento:number; cambio:number }>();
    if (!previo) return null;
    // null: venta registrada antes de la migracion 021, se acepta como antes.
    if (previo.pedido_hash !== null && previo.pedido_hash !== pedidoHash)
      return json({ error:'El folio ya pertenece a otra venta. Revisa la venta original antes de reintentar.' }, 409);
    const ganado = await env.DB.prepare(`select coalesce(sum(importe), 0) as importe from dolarones_movimientos
      where venta_id = ? and tipo = 'compra'`).bind(id).first<{ importe:number }>();
    const referido = await env.DB.prepare(`select coalesce(sum(importe), 0) as importe from dolarones_movimientos
      where venta_id = ? and tipo = 'referido_nuevo'`).bind(id).first<{ importe:number }>();
    const bono = await env.DB.prepare(`select coalesce(sum(importe), 0) as importe from dolarones_movimientos
      where venta_id = ? and tipo = 'promo'`).bind(id).first<{ importe:number }>();
    // #943: el total, el descuento y el cambio registrados, como en el 201: la caja los compara con los suyos también en un reintento.
    const respuesta = json({ id, duplicada:true, total:previo.total, descuento:previo.descuento, cambio:previo.cambio, imprimir_en:previo.imprimir_en, ganados:ganado?.importe ?? 0,
      referido_liberado:referido?.importe ?? 0, bono_promo:bono?.importe ?? 0, bono_reinauguracion:await bonoDeReinauguracion(env, id),
      anticipo:previo.anticipo, saldo_pedido:previo.pedido_id ? await saldoDe(env, previo.pedido_id) : null,
      excedente_transferencia:await excedenteDe(env, 'venta', id), dolarones_papel:await papelDeVenta(env, id),
      vale_emitido:await valeDeVenta(env, id), ...(await usadosEnVenta(env, id)), ...(await conCajas(env, id)) }, 200);
    respuesta.headers.set('cache-control', 'no-store');
    return respuesta;
  };
  const yaExiste = await reintento();
  if (yaExiste) return yaExiste;
  // Quien atendio en piso (#750): opcional ('' = sin atribuir). Va despues del reintento: una venta ya registrada
  // sigue valiendo aunque esa cuenta se desactive despues.
  if (venta.vendedora != null && venta.vendedora !== '' && !(vendedora && await esVendedora(env, vendedora, tienda))) {
    // #1161 (CAJA-07): una venta que ya se cobró sin red no se rechaza por la atribución (la cuenta pudo cambiar de tienda o desactivarse
    // antes de sincronizar): se registra sin «quién atendió». La vendedora sigue en el hash: el reintento idéntico vale.
    if (venta.sin_red !== true) return json({ error: 'Quien atendió debe ser una cuenta activa de cajero o capturista.' }, 400);
    vendedora = '';
  }

  // Cajas de mayoreo (#1134): el ticket lleva solo cajas, cada una un renglón con su folio. De la caja registradora solo se confía el folio:
  // las piezas y el precio fijo salen de D1 (mayoreo.ts). No se mezcla con piezas, descuento ni pedido, y nunca se cobra sin red: la caja pudo
  // venderse o regresar a piso mientras tanto.
  const conCaja = (venta.lineas as LineaVenta[]).filter((l) => l.caja_mayoreo !== undefined);
  let cajas: VentaDeCajas | null = null;
  if (conCaja.length) {
    if (conCaja.length !== venta.lineas.length || venta.pedido_id || venta.descuento_id) return json({ error: MENSAJE_CAJA_SOLA }, 400);
    if (venta.sin_red === true) return json({ error: 'Una caja de mayoreo no se cobra sin red: escanéala otra vez con conexión.' }, 409);
    // Regla de Isaac (20/12/2026): por ahora la caja no da Dolarones y no se paga con Dolarones. El ticket va sin socio (así no hay lote de compra,
    // bono, promo, reinauguración ni referido calculado sobre ella, ni cuenta para metas futuras), sin canje de cuenta (código del portal o de
    // WhatsApp) y sin vale ni cupón impreso. Más abajo tampoco se emite el vale de una venta sin socio.
    const codigos = Array.isArray(venta.codigo_vale) ? venta.codigo_vale.length : String(venta.codigo_vale ?? '') !== '';
    if (venta.cliente_id || Number(venta.dolarones ?? 0) !== 0 || codigos || String(venta.codigo_socio ?? '') !== '')
      return json({ error: MENSAJE_CAJA_SIN_DOLARONES }, 400);
    const folios = conCaja.map((l) => leerFolio(l.caja_mayoreo));
    if (folios.some((f) => !f) || conCaja.some((l) => Number(l.cantidad) !== 1)) return json({ error: 'Caja de mayoreo inválida: escanea su etiqueta otra vez.' }, 400);
    const leidas = await ventaDeCajas(env, folios as string[], tienda);
    if (!leidas.ok) return json({ error: leidas.error }, leidas.status);
    cajas = leidas;
  }

  const idsPedidos = cajas ? [] : [...new Set((venta.lineas as LineaVenta[]).map((l) => String(l.producto_id ?? '')))];
  if (idsPedidos.some((pid) => !UUID.test(pid))) {
    return json({ error: 'Producto inexistente.' }, 400);
  }
  const huecos = idsPedidos.map(() => '?').join(',');
  const { results: filas } = cajas ? { results: [] as ProductoVenta[] } : await env.DB.prepare(
    `select id, codigo, nombre, precio, sin_inventario, propietario, estado_fisico, precio_anterior, precio_cambiado_en, categoria from productos where id in (${huecos})`,
  )
    .bind(...idsPedidos)
    .all<ProductoVenta>();
  const productos = new Map(filas.map((f) => [f.id, f]));
  if (venta.pedido_id) {
    // El precio pactado al apartar pertenece a D1, nunca al precio que envíe el navegador. Lo pagado en línea (#1118, R19) se entrega a
    // su precio pagado también para recoger; la línea ENVIO sigue siendo solo del envío.
    const { results: pactadas } = await env.DB.prepare(`select l.producto_id, l.precio from pedido_lineas l
      join pedidos p on p.id = l.pedido_id where p.id = ?1 and p.estado = 'apartado' and (p.entrega = 'envio' or p.vendedora = '${VENDEDORA_EN_LINEA}')
      union all select '00000000-0000-4000-8000-000000000099', envio from pedidos
      where id = ?1 and estado = 'apartado' and entrega = 'envio' and envio > 0`)
      .bind(String(venta.pedido_id)).all<{ producto_id: string; precio: number }>();
    for (const l of pactadas) {
      const producto = productos.get(l.producto_id);
      if (producto) productos.set(l.producto_id, { ...producto, precio: l.precio, precio_anterior: null, pactado: true });
    }
  }

  // Hora fiable de la venta (la de la caja): una hora futura no se acepta.
  const horaCaja = Date.parse(String(venta.creado_en ?? ''));
  const horaVenta = Number.isFinite(horaCaja) && horaCaja <= Date.now() + 300_000 ? horaCaja : Date.now();
  // Con cajas de mayoreo los renglones ya vienen de D1 con su precio repartido: no pasan por el precio de catálogo ni por el Buen Fin.
  const preparado = cajas ? { ok: true as const, lineas: cajas.lineas as LineaPreparada[] } : prepararLineas(venta.lineas as LineaVenta[], productos, horaVenta, buenFinDe(env, tienda));
  if (!preparado.ok) {
    return json({ error: preparado.error }, 400);
  }
  // #1082: con existencia 0 en esta tienda, una pieza que viene en un bulto sellado hacia ella se recibe y se vende en este mismo batch.
  // ponytail: un ticket con pedido queda fuera: sus piezas apartadas vuelven a la existencia dentro del batch y la lectura de 0 no las distingue.
  const decidirBulto = async () => {
    // #1134: las piezas de una caja de mayoreo no salen de un bulto sellado ni se venden «en la mano»: ya están retenidas en su caja.
    if (cajas) return { plan: new Map() as Awaited<ReturnType<typeof planDeBulto>>, enMano: { ok: true as const, marcas: [] } };
    const plan = venta.pedido_id ? new Map() : await planDeBulto(env, tienda, preparado.lineas);
    return { plan, enMano: await validarEnMano(env, tienda, venta.lineas as LineaVenta[], preparado.lineas, new Set(plan.keys())) };
  };
  const decidido = await decidirBulto();
  if (!decidido.enMano.ok) return json({ error: decidido.enMano.error }, decidido.enMano.status);
  let planBulto = decidido.plan, marcas = decidido.enMano.marcas;

  const subtotal = preparado.lineas.reduce((suma, l) => suma + l.precio * l.cantidad, 0);
  // Un descuento solo entra si el dueno lo aprobo (Issue #119); validarDescuento dice para que ticket.
  const descuentoId = venta.descuento_id ? String(venta.descuento_id) : null;
  let descuento = 0;
  let guardaDescuento: D1PreparedStatement | null = null;
  if (descuentoId) {
    // Atado a este ticket (piezas, cantidades, subtotal), a esta caja y a quien cobra (salvo una venta cobrada sin red, que puede sincronizarse
    // con otro cajero). La vigencia se mide a la hora de la venta de la caja (primer intento de un folio, o venta sin red) dentro de sus limites.
    const valido = await validarDescuento(env, descuentoId, { subtotal, huella: huellaTicket(venta.lineas as LineaVenta[], subtotal), correo, caja,
      ahoraMs: Date.now(), horaMs: horaVenta, sinRed: venta.sin_red === true });
    if (!valido.ok) return json({ error: valido.error }, valido.status);
    descuento = valido.monto;
    guardaDescuento = valido.guarda;
  }
  // Promo de inauguracion con la hora de la venta en la caja (una venta encolada
  // sin red conserva la promo que vio el cliente). Se guarda sumada en
  // `descuento`: devoluciones la prorratea igual.
  // La caja manda la promo que mostro (una caja vieja no la manda: se asume la que corresponde).
  const elegible = promoInauguracion(subtotal, horaVenta, promoDe(env));
  // #1134: el precio fijo de una caja de mayoreo no lleva promo encima.
  const promo = cajas ? 0 : venta.promo === undefined || Number(venta.promo) > 0 ? elegible : 0;
  // Con cupo agotado, un cobro en linea se rechaza y la caja vuelve a cobrar sin promo. Una venta
  // cobrada sin red ya se pago con la promo: se respeta aunque pase del tope (nunca se pierde).
  // ponytail: contar y luego insertar deja que dos cajas al mismo instante tomen el ultimo lugar; pasa por uno.
  if (promo && venta.sin_red !== true && await promoRestantes(env) === 0)
    return json({ error:'Ya se entregaron todos los descuentos de inauguración. Vuelve a cobrar: el ticket queda sin promo.', promo_agotada:true }, 409);
  descuento += promo;
  const total = subtotal - descuento;
  const efectivo = Math.max(0, Math.round(Number(venta.efectivo ?? 0)));
  const clienteId = venta.cliente_id ? String(venta.cliente_id) : null;
  const codigoVale = Array.isArray(venta.codigo_vale) ? venta.codigo_vale : String(venta.codigo_vale ?? '');
  const dolarones = Number(venta.dolarones ?? 0);
  // Anticipo = saldo de un pedido que paga parte del ticket (Issue #269). Sin pedido no hay anticipo.
  const pedidoId = venta.pedido_id ? String(venta.pedido_id) : null;
  const anticipo = pedidoId ? Number(venta.anticipo ?? 0) : 0;
  if (pedidoId ? !UUID.test(pedidoId) || !Number.isInteger(anticipo) || anticipo < 0 : Number(venta.anticipo ?? 0) !== 0)
    return json({ error: 'Pedido o anticipo invalido.' }, 400);
  const porPagar = total - (Number.isInteger(dolarones) ? dolarones : 0);
  if (anticipo > porPagar) return json({ error: 'El anticipo no puede pasar de lo que se cobra.' }, 400);
  const aPagar = porPagar - anticipo;
  // Mixto (#956): `efectivo` es la parte en efectivo, entera y estrictamente entre $0 y lo que se cobra; sin cambio (cambio = 0 al guardar).
  // Se revisa el valor crudo: el redondeo de `efectivo` convertiria 50.5 en 51.
  if (formaPago === 'mixto' && !(Number.isSafeInteger(venta.efectivo) && mixtoValido({ total: aPagar, efectivo: venta.efectivo as number }))) {
    return json({ error: 'En «Mixto» el efectivo debe ser más de $0 y menos de lo que se cobra; el resto va con tarjeta.' }, 400);
  }
  if (!efectivoAlcanza({ formaPago, total: aPagar, efectivo })) {
    return json({ error: 'El efectivo no alcanza para el total.' }, 400);
  }
  // Terminal Point (#1179): la orden que trae la caja debe ser de este folio, estar aprobada y ser por lo que ESTE ticket cobra con tarjeta (en «Mixto», solo esa parte).
  // Sin orden, una venta «a mano» no se registra encima de un cobro que la terminal ya aprobó para este folio: se cobraría dos veces.
  const tarjeta = formaPago === 'tarjeta' ? aPagar : formaPago === 'mixto' ? aPagar - efectivo : 0;
  if (venta.point_orden !== undefined) {
    if (typeof venta.point_orden !== 'string' || !venta.point_orden || tarjeta <= 0) return json({ error: 'Orden de la terminal inválida.' }, 400);
    const motivo = await validarOrden(env, { ventaId: id, orden: venta.point_orden, tarjeta, caja, tienda });
    if (motivo) return json({ error: motivo }, 409);
  } else if (tarjeta > 0 && pointActivoPara(env, caja) && await cobroAprobadoDe(env, id)) {
    return json({ error: 'La terminal ya aprobó el cobro de este ticket. Toca otra vez el mismo botón de cobro: se registra sin cobrar de nuevo.' }, 409);
  }
  // Transferencia (#593): desde $300 la clave de rastreo y el monto del comprobante son obligatorios; abajo, solo si la trae.
  // Se valida contra lo que se cobra por transferencia (despues de Dolarones y anticipo) y la clave queda «confirmada por cajero».
  const transf = formaPago === 'transferencia' && aPagar > 0 && (aPagar >= CLAVE_DESDE || venta.clave_rastreo)
    ? leerTransferencia(venta, aPagar) : null;
  if (transf && !transf.ok) return json({ error: transf.error, campo: transf.campo }, 400);
  const usada = transf && await respuestaClaveUsada(env, transf.clave);
  if (usada) return usada;

  const momento = new Date();
  const ahora = momento.toISOString();
  // La misma hora fiable: una fecha ilegible o futura (reloj de la caja mal puesto) mandaria la venta a otro
  // dia y fuera de los reportes y de la ventana de cancelacion. Una venta sin red conserva su hora.
  const creadoEn = new Date(horaVenta).toISOString();

  // Papel (vales y cupones) y cuenta del socio se pagan en el mismo batch (#927). `dolarones` es el importe TOTAL que manda la caja: el servidor
  // lo reparte, nunca el navegador. Primero el papel (hasta su saldo vigente); lo que sobre lo paga la cuenta, con el código del portal.
  // #1134: una venta de cajas de mayoreo no emite vale ni toca Dolarones (ya se rechazó arriba cualquier socio, código o vale): nada que escribir.
  const vale: Awaited<ReturnType<typeof sentenciasVale>> = cajas ? { ok:true, sentencias:[], emitido:null, papel:0 } : await sentenciasVale(env, {
    ventaId:id, clienteId, codigo:codigoVale, dolarones, total, autor:correo, ahora:momento,
  });
  if (!vale.ok) {
    const concurrente = await reintento();
    if (concurrente) return concurrente;
    return json({ error:vale.error }, vale.status);
  }
  // Valida socio, código y saldo de la cuenta; consumo y venta se confirman en el mismo batch.
  const recompensa: Awaited<ReturnType<typeof sentenciasDeVenta>> = cajas ? { ok: true, sentencias: [], ganados: 0 } : await sentenciasDeVenta(env, {
    ventaId: id, clienteId, dolarones:dolarones - vale.papel, papel:vale.papel, codigo: String(venta.codigo_socio ?? ''), total, autor: correo, ahora: momento, hora: new Date(horaVenta), tienda,
  });
  if (!recompensa.ok) {
    const concurrente = await reintento();
    if (concurrente) return concurrente;
    return json({ error: recompensa.error }, recompensa.status);
  }

  const conPedido = pedidoId ? await sentenciasDePedido(env, { pedidoId, ventaId: id, anticipo, ahora, tienda, total, porPagar, lineas: preparado.lineas }) : null;
  if (conPedido && !conPedido.ok) {
    const concurrente = await reintento();
    if (concurrente) return concurrente;
    return json({ error: conPedido.error }, conPedido.status);
  }

  const sentenciasDe = () => [
    // Primero: si el descuento venció o dejó de ser de este ticket mientras tanto, la venta completa no se escribe (Issue #845).
    ...(guardaDescuento ? [guardaDescuento] : []),
    // #1142: `tienda` es la de la caja que cobra (corte, existencias, devoluciones); `tienda_acreditada`, la que atendió al cliente (mérito), solo si
    // es otra: '' = la de la caja (mostrador y casi todo pedido).
    env.DB.prepare(
      `insert into ventas (id, total, forma_pago, efectivo, cambio, creado_en, registrado_en, cliente_id, dolarones,
                           caja, cajero, pedido_hash, imprimir_en, descuento, descuento_id, promo, anticipo, pedido_id, vendedora, tienda, tienda_acreditada)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, total, formaPago, efectivo, Math.max(0, efectivo - aPagar), creadoEn, ahora, clienteId, dolarones,
      caja, correo, pedidoHash, imprimirEn, descuento, descuentoId, promo, anticipo, pedidoId, vendedora, tienda, conPedido?.acreditada === tienda ? '' : conPedido?.acreditada ?? ''),
    ...(transf ? [sentenciaTransferencia(env, transf, correo, ahora, 'venta', { venta: id })] : []),
    // #1134: una venta de cajas de mayoreo escribe sus renglones, saca cada caja de la venta y la liga a este ticket (mayoreo.ts); si una caja
    // ya no está disponible, su candado deshace el batch completo.
    ...(cajas ? cajas.sentencias({ ventaId: id, correo, ahora }) : preparado.lineas.map((l) =>
      env.DB.prepare(
        `insert into venta_lineas (venta_id, producto_id, codigo, nombre, precio, cantidad, propietario)
         values (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, l.producto_id, l.codigo, l.nombre, l.precio, l.cantidad, l.propietario),
    )),
    // Con pedido: sus piezas apartadas vuelven a la venta y se gasta el saldo ANTES de descontar las de
    // este ticket (si no, el trigger de stock aborta), pero despues del insert de la venta (FK pedidos.venta_id).
    ...(conPedido?.sentencias ?? []),
    // #1082: las unidades que vienen en un bulto sellado hacia esta tienda se reciben aquí, antes de la baja normal que las descuenta.
    ...sentenciasDeBulto(env, planBulto, { ventaId: id, correo, tienda, ahora }),
    // Los bins no descuentan: nadie cuenta cuantas piezas quedan en un bote.
    // Sin `max(0, ...)`: si dos ventas concurrentes se pelean la ultima pieza,
    // el trigger `stock_no_negativo` (migracion 006) aborta esta sentencia y
    // con ella todo el batch, en vez de dejar que ambas "ganen".
    // #795: la existencia que baja es la de la tienda de la terminal (R3 de #793): Soledad = productos.stock, una sucursal = existencia_tienda.
    // Vender en sucursal una pieza que nunca llegó o ya se agotó ahí aborta el ticket completo (trigger existencia_tienda_no_negativa).
    // #832: la pieza «en la mano» sube su faltante justo antes de esta baja, condicionada a la existencia que vio la caja (venta-en-mano.ts).
    ...sentenciasEnMano(env, { tienda, ventaId: id, correo, caja, ahora, marcas }),
    // #1134: las piezas de una caja de mayoreo ya salieron de la existencia al armarla (mayoreo.ts): aquí no bajan otra vez.
    ...(cajas ? [] : preparado.lineas
      .filter((l) => !l.sinInventario)
      .flatMap((l) => sentenciasMover(env, tienda, l.producto_id, -l.cantidad, ahora))),
    ...recompensa.sentencias,
    ...vale.sentencias,
  ];

  // Todo junto: un ticket a medias descuadra el corte del dia, y un canje a
  // medias descuadra el saldo del cliente.
  try {
    // #1082: si entre la lectura y el batch alguien se llevó una de las unidades del bulto (la escaneó en /bultos, gerencia recibió el folio u otra
    // caja la vendió), cerrar su parte vacía aborta TODO el batch (trigger bulto_no_vacio): nada se escribió, ni la venta. Se decide otra vez con lo
    // que hay ahora y se reintenta, máximo 3 veces. Entre intentos solo se repiten lecturas y este mismo batch (el UUID de la venta es el mismo);
    // si otra solicitud ya registró esta venta, el error sale al catch y reintento() contesta con lo registrado.
    for (let intento = 1; ; intento += 1) {
      try {
        await env.DB.batch(sentenciasDe());
        break;
      } catch (error) {
        if (!planBulto.size || !/bulto vacio/.test(String(error)) || intento >= 3 || await reintento()) throw error;
        const otra = await decidirBulto();
        if (!otra.enMano.ok) return json({ error: otra.enMano.error }, otra.enMano.status);
        planBulto = otra.plan;
        marcas = otra.enMano.marcas;
      }
    }
  } catch (error) {
    // Un segundo cajero pudo confirmar este folio despues de la lectura inicial.
    // Solo el mismo pedido obtiene respuesta idempotente; otros errores siguen visibles.
    const concurrente = await reintento();
    if (concurrente) return concurrente;
    // Otra solicitud con la misma clave de rastreo gano el indice unico: nada de esta venta quedo (#593).
    if (transf && esChoqueDeClave(error)) return (await respuestaClaveUsada(env, transf.clave)) ?? json({ error:'Esa clave de rastreo ya se usó.', campo:'clave' }, 409);
    if (String(error).includes('saldo de vale invalido'))
      return json({ error:'El vale cambió, venció o se agotó. Vuelve a escanearlo.' }, 409);
    // #1134: entre la lectura y el batch la caja se vendió en otra caja registradora, se despublicó o se regresó a piso: nada se escribió.
    // Se lee otra vez solo para decir cuál de las tres cosas pasó.
    if (cajas && esCajaNoDisponible(error)) {
      const ahoraEsta = await ventaDeCajas(env, cajas.cajas.map((c) => c.folio), tienda);
      return json({ error: ahoraEsta.ok ? 'La caja de mayoreo cambió mientras se cobraba. Quítala del ticket y escanéala otra vez.' : `${ahoraEsta.error} Quítala del ticket.` }, 409);
    }
    if (String(error).includes('codigo de socio invalido')) {
      return json({ error: 'Código de socio usado, vencido o actualizado. Pide otro al cliente.' }, 409);
    }
    // 'bulto vacio' sin plan que lo explique no llega aquí; con él, tras 3 intentos, es una pieza que ya no está: el 409 de existencia de siempre.
    if (esExistenciaInsuficiente(error) || (planBulto.size && /bulto vacio/.test(String(error)))) {
      const base = tienda === TIENDA_CENTRAL ? 'No hay existencia suficiente para completar la venta.'
        : 'No hay existencia suficiente en esta sucursal para completar la venta.';
      // #819: qué pieza ya no está (lectura aparte, después del aborto; no cambia si se acepta la venta). Con pedido las apartadas vuelven a la
      // existencia dentro del batch, así que una lectura posterior no distingue cuál faltó: se queda el mensaje general.
      // #832: la pieza «en la mano» con la existencia que vio la caja estaba cubierta por su ajuste: no es la que faltó.
      const cubiertas = await cubiertasPorAjuste(env, tienda, id, marcas).catch(() => new Set<string>());
      const faltantes = pedidoId ? [] : await piezasSinExistencia(env, tienda, preparado.lineas.filter((l) => !cubiertas.has(l.producto_id))).catch(() => []);
      const quita = faltantes.map((f) => f.nombre || f.codigo).join(', ');
      return json({ error: quita ? `${base} Quita ${quita}: ya no está disponible.` : base, ...faltantes[0], faltantes }, 409);
    }
    if (String(error).includes('saldo insuficiente')) {
      return json({ error: 'El saldo de Dolarones cambio. Vuelve a buscar al socio.' }, 409);
    }
    // Trigger pedido_saldo_valido (migracion 033): otra venta gasto el saldo o ya vencio.
    if (pedidoId && String(error).includes('saldo de pedido invalido')) {
      return json({ error: 'El saldo del pedido cambió o venció. Vuelve a cargarlo.' }, 409);
    }
    if (descuentoId && String(error).includes('descuento_id')) {
      return json({ error: 'Ese descuento ya se uso en otra venta.' }, 409);
    }
    if (descuentoId && String(error).includes('solicitudes.datos'))
      return json({ error: 'El descuento venció o ya no es de este ticket: pide otro.' }, 409);
    throw error;
  }
  // Si una pieza publicada en Mercado Libre se agoto, se pausa alla (D1 manda). Despues de responder.
  // Solo Soledad publica en Mercado Libre: una venta de sucursal no toca su existencia.
  // #1134: una venta de cajas de mayoreo no mueve existencia: no hay nada que conciliar.
  if (tienda === TIENDA_CENTRAL && !cajas) ctx.waitUntil(conciliarSeguro(env, { productoIds: preparado.lineas.filter((l) => !l.sinInventario).map((l) => l.producto_id) }));
  if (marcas.length) ctx.waitUntil(avisarEnMano(env, request, id));
  if (idsPedidos.includes(LIBRE_ID)) ctx.waitUntil(avisarSinEtiqueta(env, request, id));   // #947
  const respuesta = json({
    id, total, descuento, dolarones, imprimir_en:imprimirEn, cambio: Math.max(0, efectivo - aPagar), ganados: recompensa.ganados, referido_liberado: recompensa.referido ?? 0, bono_promo: recompensa.bono_promo ?? 0,
    // #1069: el bono depende del cupo y de "una vez por socio", que se deciden en el batch: se avisa lo que quedó escrito, no lo esperado.
    bono_reinauguracion: recompensa.bono_reinauguracion ? await bonoDeReinauguracion(env, id) : 0,
    anticipo, saldo_pedido: pedidoId ? await saldoDe(env, pedidoId) : null,
    excedente_transferencia: transf?.ok ? transf.excedente : 0,
    saldo: clienteId ? await saldo(env, clienteId, ahora) : null,
    dolarones_papel: vale.papel,
    vale_emitido:vale.emitido,
    ...(await usadosEnVenta(env, id)),
    ...(cajas ? await conCajas(env, id) : {}),
  }, 201);
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}

/** Últimas 3 h desde la aceptación: una venta sin red entra al sincronizar. */
async function listarImpresiones(url: URL, env: Env, correo: string, tienda: string): Promise<Response> {
  const pedida = url.searchParams.get('caja');
  if (!estacionValida(pedida, tienda)) return json({ error: 'Estación de impresión inválida.' }, 400);
  const caja = await cajaDe(env, correo, pedida, tienda);
  const { results } = await env.DB.prepare(`select id from ventas
    where imprimir_en = ? and impreso_en is null and cancelada = 0 and registrado_en >= ?
    order by registrado_en, id limit 10`)
    .bind(caja, new Date(Date.now() - 3 * 3600_000).toISOString()).all<{ id:string }>();
  const tickets = [];
  for (const { id } of results) tickets.push(await (await detalleVenta(id, env, true)).json());
  const respuesta = json(tickets);
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}

async function tomarImpresion(id: string, request: Request, env: Env, correo: string, tienda: string): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador de venta inválido.' }, 400);
  const cuerpo = await request.json().catch(() => ({})) as { caja?: unknown } | null;
  const pedida = cuerpo?.caja;
  if (!estacionValida(pedida, tienda))
    return json({ error: 'Estación de impresión inválida.' }, 400);
  const caja = await cajaDe(env, correo, pedida, tienda);
  const ahora = new Date().toISOString();
  // ponytail: tomar antes del USB evita duplicados; si falla o se cierra la
  // pestaña después, se reimprime manualmente desde Ventas de hoy.
  const { meta } = await env.DB.prepare(`update ventas set impreso_en = ?
    where id = ? and imprimir_en = ? and impreso_en is null and cancelada = 0`)
    .bind(ahora, id, caja).run();
  if (!meta.changes) return json({ error: 'Ticket ya tomado, cancelado o no pendiente en esta estación.' }, 409);
  return json({ id, impreso_en:ahora });
}

// Lo que lleva un renglon de la lista de tickets (ticket.js `renglonTicket`), del dia o del rango.
const COLUMNAS_TICKET = `v.id, v.total, v.forma_pago, v.cancelada, v.creado_en, v.dolarones, v.devuelto, v.dolarones_devueltos,
            v.caja, v.cajero, v.vendedora, v.tienda, ${acreditadaSql('v')} as tienda_acreditada, v.cliente_id is not null as con_socio,
            (select group_concat(nombre, ' · ') from venta_lineas where venta_id = v.id) as piezas,
            (select coalesce(sum(cantidad), 0) from venta_lineas where venta_id = v.id) as cantidad,
            (select coalesce(sum(cancelada_cantidad), 0) from venta_lineas where venta_id = v.id) as cancelada_cantidad`;

/** Tickets de un dia (hoy si no se dice): la caja cancela el que se cobro mal; reportes solo los ve. */
async function ventasDelDia(url: URL, env: Env, tienda: string): Promise<Response> {
  const dia = url.searchParams.get('dia') ?? hoyTienda();
  if (!DIA.test(dia)) return json({ error: 'Dia invalido.' }, 400);
  const { results } = await env.DB.prepare(
    `select ${COLUMNAS_TICKET}
     from ventas v where v.creado_en >= ? and v.creado_en < ? and v.tienda = ?
     order by v.creado_en desc limit 300`,
  )
    .bind(...delDia(dia), tienda)
    .all();
  return json(results);
}

// ponytail: la ventana de busqueda de una devolucion es fija (no hay politica escrita de plazo, #764).
const DEVOLUCION_DIAS = 90;
const DEVOLUCION_MAX = 30;

/**
 * Buscar la venta de una devolucion (#764): por la pieza escaneada (etiqueta ED-… o numero suelto, como
 * en la caja; o su UPC con o sin ceros, como buscarPiezas), por palabras del nombre o por el inicio del
 * folio. Misma forma de renglon que `ventasDelDia` mas `lineas`: los ids de las lineas que coinciden.
 * Por la etiqueta (el codigo) o el folio (lo que trae impreso el cliente), cualquier tienda: se devuelve en una tienda lo comprado en otra
 * (R3 de #793, #1251). Por nombre o codigo de barras de fabrica, solo la tienda de la sesion (#912).
 */
async function buscarVentas(url: URL, env: Env, tienda: string): Promise<Response> {
  const q = (url.searchParams.get('buscar') ?? '').trim();
  if (q.length < 3 || q.length > 80) return json({ error: 'Escribe al menos 3 caracteres (máximo 80).' }, 400);
  const ed = /^ed-?(\d{1,10})$/i.exec(q);
  const digitos = /^\d{1,14}$/.test(q);
  const codigo = ed ? `ED-${ed[1].padStart(6, '0')}` : digitos && q.length <= 6 ? `ED-${q.padStart(6, '0')}` : q.toUpperCase();
  const upc = digitos && q.length >= 6 ? q.replace(/^0+/, '') || '0' : null;
  const variantes = upc ? Array.from({ length: 15 - upc.length }, (_, i) => upc.padStart(upc.length + i, '0')) : [];
  // Un numero suelto es una etiqueta o un UPC, no un nombre ("banda 119" si busca por nombre).
  const palabras = digitos ? [] : q.split(/\s+/).filter(Boolean).slice(0, 5);
  // shortcut: lower() de SQLite no pliega acentos, como en buscarPiezas.
  const etiqueta = '(l.codigo = ? or l.producto_id in (select id from productos where codigo = ?))';
  const cond = `(l.codigo = ? or l.producto_id in (select id from productos where codigo = ?
      ${upc ? `union select id from productos where upc in (${variantes.map(() => '?').join(',')})` : ''})
    ${palabras.length ? `or (${palabras.map(() => 'instr(lower(l.nombre), lower(?)) > 0').join(' and ')})` : ''})`;
  const datos = [codigo, codigo, ...variantes, ...palabras];
  const folio = /^[0-9a-f-]{8,36}$/i.test(q) ? `${q.toLowerCase()}%` : null;
  const desde = new Date(Date.now() - DEVOLUCION_DIAS * 86_400_000).toISOString();
  const { results } = await env.DB.prepare(
    `select ${COLUMNAS_TICKET},
            (select group_concat(l.id) from venta_lineas l where l.venta_id = v.id and ${cond}) as lineas
     from ventas v where v.creado_en >= ?
       and (${folio ? 'v.id like ? or ' : ''}exists (select 1 from venta_lineas l where l.venta_id = v.id and ${etiqueta})
         or (v.tienda = ? and exists (select 1 from venta_lineas l where l.venta_id = v.id and ${cond})))
     order by v.creado_en desc, v.id desc limit ?`,
  )
    .bind(...datos, desde, ...(folio ? [folio] : []), codigo, codigo, tienda, ...datos, DEVOLUCION_MAX)
    .all();
  return json(results);
}

/**
 * El boton «Abrir cajon» (Issue #97): quien y cuando. El cajon ya se abrio en
 * la caja; esto solo lo registra, y puede llegar tarde si no habia red.
 * Idempotente por id, como las ventas.
 */
async function registrarAperturaCajon(request: Request, env: Env, correo: string, tienda: string): Promise<Response> {
  const cuerpo = (await request.json().catch(() => ({}))) as { id?: unknown; abierto_en?: unknown; caja?: unknown };
  const id = String(cuerpo.id ?? '');
  const abiertoEn = String(cuerpo.abierto_en ?? '');
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  if (Number.isNaN(Date.parse(abiertoEn))) return json({ error: 'Fecha invalida.' }, 400);
  await env.DB.prepare(
    `insert into cajon_aperturas (id, abierto_por, abierto_en, registrado_en, caja) values (?, ?, ?, ?, ?)
     on conflict (id) do nothing`,
  )
    .bind(id, correo, new Date(abiertoEn).toISOString(), new Date().toISOString(), await cajaDe(env, correo, cuerpo.caja, tienda))
    .run();
  return json({ id }, 201);
}

/** Corte del dia: lo que hay que cuadrar contra el efectivo en la caja. */
async function corte(url: URL, env: Env, tienda: string): Promise<Response> {
  const dia = url.searchParams.get('dia') ?? hoyTienda();
  if (!DIA.test(dia)) return json({ error: 'Dia invalido.' }, 400);
  const rango = delDia(dia);
  // Las canceladas no cuentan: el corte es contra el efectivo que hay en el cajon.
  const { results } = await env.DB.prepare(
    `select forma_pago, sum(tickets) as tickets, sum(total) as total, sum(dolarones) as dolarones from (
       -- Lo devuelto en cupón (Issue #330) se quedó en el cajón.
       select forma_pago, count(*) as tickets, sum(total - dolarones - anticipo - devuelto + devuelto_cupon) as total,
              sum(dolarones - dolarones_devueltos) as dolarones
       from ventas where creado_en >= ? and creado_en < ? and cancelada = 0 and tienda = ? and caja <> '${CAJA_EN_LINEA}' group by forma_pago
       union all
       -- ponytail: pedidos y pedido_movimientos no guardan la tienda donde entro el dinero (solo caja; recoge_en es donde se recoge):
       -- siguen sumando todas. La caja solo pinta tickets y piezas (actualizarCorte), no estos importes (#912).
       select forma_pago, 0, sum(anticipo), 0 from pedidos where creado_en >= ? and creado_en < ? group by forma_pago
       union all
       -- #1118 (R6): lo pagado en línea no está en ningún cajón ni en la terminal; tampoco el ticket del envío que liquida.
       select forma_pago, 0, sum(importe), 0 from pedido_movimientos
       where tipo = 'abono' and creado_en >= ? and creado_en < ? and caja <> '${CAJA_EN_LINEA}' group by forma_pago
     ) group by forma_pago`,
  )
    .bind(...rango, tienda, ...rango, ...rango)
    .all<{ forma_pago: string; tickets: number; total: number; dolarones: number }>();

  const piezas = await env.DB.prepare(
    `select coalesce(sum(l.cantidad - l.cancelada_cantidad), 0) as piezas from venta_lineas l
     join ventas v on v.id = l.venta_id
     where v.creado_en >= ? and v.creado_en < ? and v.cancelada = 0 and v.tienda = ? and v.caja <> '${CAJA_EN_LINEA}'`,
  )
    .bind(...rango, tienda)
    .first<{ piezas: number }>();

  return json({
    dia,
    piezas: piezas?.piezas ?? 0,
    // Dinero que debe haber entre cajon y terminal; lo pagado con Dolarones va aparte. Los anticipos de
    // pedidos entran el dia que se recibieron y las ventas restan el saldo que gastaron (Issue #269).
    total: results.reduce((suma, fila) => suma + (fila.total ?? 0), 0),
    dolarones: results.reduce((suma, fila) => suma + (fila.dolarones ?? 0), 0),
    por_forma_pago: results,
  });
}

/** Una celda de CSV: entre comillas si trae coma, comilla o salto de linea. */
function celdaCsv(valor: unknown): string {
  const texto = String(valor ?? '');
  // Evitar inyeccion de formulas: si es texto y empieza con un caracter peligroso, prefijo con apostrofe.
  // Excepto si es un numero decimal (que puede ser negativo), que se deja tal cual.
  if (typeof valor === 'string' && /^[=+\-@\t\r]/.test(texto) && !/^-?\d+(\.\d+)?$/.test(texto)) {
    return /[",\r\n]/.test(texto) ? `"'${texto.replace(/"/g, '""')}"` : `'${texto}`;
  }
  return /[",\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

function respuestaCsv(nombreArchivo: string, encabezados: string[], filas: unknown[][]): Response {
  // BOM: sin el, Excel abre los acentos rotos.
  const texto = '﻿' + [encabezados, ...filas].map((fila) => fila.map(celdaCsv).join(',')).join('\r\n');
  return new Response(texto, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${nombreArchivo}"`,
    },
  });
}

const TICKETS_POR_PAGINA = 50;

/**
 * Los filtros de la lista de tickets de /reportes, en un solo lugar: la lista y su
 * exportacion a CSV tienen que ver exactamente los mismos tickets.
 */
function filtrosTickets(url: URL) {
  const q = url.searchParams;
  const { desde, hasta } = rangoDe(url);

  const filtros = ['v.creado_en >= ? and v.creado_en < ?'];
  const datos: string[] = [desde, hasta];
  const forma = q.get('forma_pago') ?? '';
  if (FORMAS_PAGO.has(forma)) { filtros.push('v.forma_pago = ?'); datos.push(forma); }
  for (const campo of ['caja', 'cajero']) {
    const valor = q.get(campo);
    if (valor) { filtros.push(`v.${campo} = ?`); datos.push(valor); }
  }
  // #798 / #1142: la tienda a la que se acredita la venta (la que atendió al cliente; sin pedido o antes de la migración 102, la que cobró), igual que
  // las tarjetas de /reportes: así la lista cuadra con ellas. Una clave que no existe no filtra nada: igual que `forma_pago` inválida.
  const tienda = q.get('tienda');
  if (esTienda(tienda)) { filtros.push(`${acreditadaSql('v')} = ?`); datos.push(tienda); }
  const estado = q.get('estado');
  if (estado === 'vigente') filtros.push('v.cancelada = 0');
  if (estado === 'cancelado') filtros.push('v.cancelada = 1');
  if (estado === 'devolucion') {
    filtros.push('v.cancelada = 0 and exists (select 1 from venta_lineas where venta_id = v.id and cancelada_cantidad > 0)');
  }
  const dia = q.get('dia') ?? '';
  if (DIA.test(dia)) { filtros.push('v.creado_en >= ? and v.creado_en < ?'); datos.push(...delDia(dia)); }
  if (q.get('socio') === '1') filtros.push('v.cliente_id is not null');
  if (q.get('dolarones') === '1') filtros.push('v.dolarones > 0');
  const donde = filtros.join(' and ');
  return { desde, hasta, donde, datos };
}

/**
 * Tickets del rango de /reportes (Issue #164), con filtros y paginacion. El rango
 * es el mismo de las tarjetas (`dias`), para que los totales cuadren. El detalle de
 * cada ticket es GET /api/ventas/:id. «Vendido» es lo que el ticket sigue valiendo:
 * sin los cancelados ni lo devuelto por piezas.
 */
async function ticketsDelRango(url: URL, env: Env): Promise<Response> {
  const { desde, hasta, donde, datos } = filtrosTickets(url);
  const pagina = Math.min(1000, Math.max(0, Math.floor(Number(url.searchParams.get('pagina'))) || 0));

  // #1161: «Vendido» y «Piezas» son solo de El Dolaron (lineasNetas), como las tarjetas de Resumen: un ticket con piezas de otro dueño (FEP) no las suma.
  const resumen = await env.DB.prepare(
    `${lineasNetas(donde)}
     select count(*) as tickets,
            (select coalesce(sum(neta), 0) from netas where propietario = 'dolaron') as vendido,
            coalesce(sum(case when v.cancelada = 0 then v.dolarones - v.dolarones_devueltos end), 0) as dolarones,
            coalesce(sum(case when v.cancelada = 1 then 1 end), 0) as cancelados,
            (select coalesce(sum(cant), 0) from netas where propietario = 'dolaron') as piezas
     from ventas v where ${donde}`,
  )
    .bind(...datos, ...datos)
    .first();
  const { results } = await env.DB.prepare(
    `select ${COLUMNAS_TICKET} from ventas v where ${donde}
     order by v.creado_en desc, v.id desc limit ? offset ?`,
  )
    .bind(...datos, TICKETS_POR_PAGINA + 1, pagina * TICKETS_POR_PAGINA)
    .all();
  // Para los selectores: lo que hubo en el rango, sin importar los filtros; con tienda, solo lo de sus ventas (acreditadas, como la lista, #1161).
  const tiendaSel = url.searchParams.get('tienda');
  const deTienda = esTienda(tiendaSel) ? ` and ${acreditadaSql('ventas')} = '${tiendaSel}'` : '';
  const { results: cajas } = await env.DB.prepare(
    `select distinct caja as valor from ventas where creado_en >= ? and creado_en < ? and caja != ''${deTienda} order by caja`,
  ).bind(desde, hasta).all<{ valor: string }>();
  const { results: cajeros } = await env.DB.prepare(
    `select distinct cajero as valor from ventas where creado_en >= ? and creado_en < ? and cajero != ''${deTienda} order by cajero`,
  ).bind(desde, hasta).all<{ valor: string }>();

  return json({
    resumen,
    tickets: results.slice(0, TICKETS_POR_PAGINA),
    hay_mas: results.length > TICKETS_POR_PAGINA,
    cajas: cajas.map((f) => f.valor),
    cajeros: cajeros.map((f) => f.valor),
  });
}

const pesosDe = (centavos: number) => (centavos / 100).toFixed(2);
/** El nombre de una tienda para los CSV (#1161); una clave desconocida va tal cual. */
const nombreTienda = (clave: string) => (esTienda(clave) ? TIENDAS[clave].nombre : clave);

// ponytail: tope de filas del CSV de tickets; un rango de 12 meses lo rebasaria solo con mucho volumen. Si
// pasa, hay que avisarlo en la pantalla o pasar a un export por tramos (hoy el tope ya cubre ~14 tickets al dia).
const TICKETS_CSV_MAX = 5000;

/** Los tickets de la lista de /reportes con sus mismos filtros, sin paginar, para abrirlos en una hoja de calculo. */
async function exportarTicketsCsv(url: URL, env: Env): Promise<Response> {
  const { donde, datos } = filtrosTickets(url);
  const { results } = await env.DB.prepare(
    `select ${COLUMNAS_TICKET},
            case when v.forma_pago = 'mixto' then ${MIXTO_EFECTIVO} end as parte_efectivo,
            case when v.forma_pago = 'mixto' then ${MIXTO_TARJETA} end as parte_tarjeta
     from ventas v where ${donde} order by v.creado_en desc, v.id desc limit ?`,
  )
    .bind(...datos, TICKETS_CSV_MAX)
    .all<{
      id: string; total: number; forma_pago: string; cancelada: number; creado_en: string; dolarones: number;
      devuelto: number; dolarones_devueltos: number; caja: string; cajero: string; con_socio: number;
      piezas: string | null; cantidad: number; cancelada_cantidad: number; parte_efectivo: number | null; parte_tarjeta: number | null;
      tienda: string; tienda_acreditada: string;
    }>();

  const filas = results.map((f) => [
    // Hora de la tienda (UTC-6), no la UTC con que se guarda: es la que el dueno reconoce.
    new Date(Date.parse(f.creado_en) - 6 * 3_600_000).toISOString().slice(0, 16).replace('T', ' '),
    f.id, f.caja, f.cajero, f.forma_pago,
    f.cancelada ? 'cancelado' : f.cancelada_cantidad > 0 ? 'con devoluciones' : 'vigente',
    f.piezas ?? '', f.cantidad, pesosDe(f.total), pesosDe(f.devuelto), pesosDe(f.dolarones), pesosDe(f.dolarones_devueltos),
    // Igual que «Vendido» en la lista: un cancelado ya no vale nada.
    pesosDe(f.cancelada ? 0 : f.total - f.devuelto - f.dolarones_devueltos),
    f.con_socio ? 'sí' : 'no',
    // Al final para no mover las columnas de siempre (#956): solo un ticket mixto las llena.
    f.parte_efectivo === null ? '' : pesosDe(f.parte_efectivo), f.parte_tarjeta === null ? '' : pesosDe(f.parte_tarjeta),
    // #1161: la tienda que cobró y la acreditada (#1142), también al final.
    nombreTienda(f.tienda), nombreTienda(f.tienda_acreditada),
  ]);
  return respuestaCsv(
    'tickets.csv',
    ['fecha', 'ticket', 'caja', 'cajero', 'forma_pago', 'estado', 'piezas', 'cantidad', 'total', 'devuelto',
      'dolarones', 'dolarones_devueltos', 'vendido', 'socio', 'parte_efectivo', 'parte_tarjeta', 'tienda', 'tienda_acreditada'],
    filas,
  );
}

/** #1045: contactos de WhatsApp con los mismos filtros de la pantalla. Lleva teléfonos: datos personales, solo gerencia. Tope CSV_MAX renglones. */
async function exportarContactosCsv(url: URL, env: Env): Promise<Response> {
  const f = filtrosContactos(url);
  if (!f) return json({ error: 'Filtro no válido.' }, 400);
  try {
    const { contactos } = await listarContactos(env.DB, f, CONTACTOS_CSV_MAX);
    const sn = (b: boolean) => b ? 'sí' : 'no';
    return respuestaCsv('contactos.csv',
      ['telefono', 'primer_mensaje', 'ultimo_mensaje', 'tienda', 'anuncio_tipo', 'anuncio_id', 'clic_grupo', 'clic_grupo_tienda', 'escalo',
        'en_grupo', 'grupo', 'socio', 'no_registrar'],
      contactos.map((c) => {
        const activos = c.grupos.filter((g) => !g.salio);
        return [c.telefono, c.primer_mensaje, c.ultimo_mensaje, c.tienda, c.anuncio_tipo, c.anuncio_id, c.clic_grupo, c.clic_grupo_tienda, c.escalo,
          sn(activos.length > 0), activos.map((g) => `${g.tienda} ${g.desde}`).join('; '), sn(c.socio), sn(c.no_registrar)];
      }));
  } catch (error) { return falloContactos(error); }
}

/** Un renglon por linea de venta: es el ledger completo, para lo que ningun dashboard cubre. */
async function exportarVentasCsv(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `select v.creado_en, v.forma_pago, v.cancelada, v.cancelada_por, v.motivo_cancelacion,
            l.codigo, coalesce(p.categoria, '') as categoria, l.nombre, l.precio, l.cantidad, l.cancelada_cantidad,
            v.id as ticket, v.caja, v.tienda, ${acreditadaSql('v')} as tienda_acreditada
     from venta_lineas l join ventas v on v.id = l.venta_id left join productos p on p.id = l.producto_id
     order by v.creado_en`,
  ).all<{
    creado_en: string; forma_pago: string; cancelada: number; cancelada_por: string;
    motivo_cancelacion: string; codigo: string; categoria: string; nombre: string;
    precio: number; cantidad: number; cancelada_cantidad: number;
    ticket: string; caja: string; tienda: string; tienda_acreditada: string;
  }>();

  const filas = results.map((f) => [
    // Hora de la tienda (UTC-6), como en tickets.csv: en UTC, una venta de la tarde caia al dia siguiente.
    new Date(Date.parse(f.creado_en) - 6 * 3_600_000).toISOString().slice(0, 16).replace('T', ' '),
    f.forma_pago, f.cancelada ? 'si' : 'no', f.cancelada_por, f.motivo_cancelacion,
    f.codigo, f.categoria, f.nombre, pesosDe(f.precio), f.cantidad, pesosDe(f.precio * f.cantidad),
    f.cancelada_cantidad,
    // #1161: al final para no mover columnas: de qué ticket, caja y tienda es cada renglón.
    f.ticket, f.caja, nombreTienda(f.tienda), nombreTienda(f.tienda_acreditada),
  ]);
  return respuestaCsv(
    'ventas.csv',
    ['fecha', 'forma_pago', 'cancelada', 'cancelada_por', 'motivo_cancelacion',
      'codigo', 'categoria', 'nombre', 'precio', 'cantidad', 'importe', 'piezas_canceladas', 'ticket', 'caja', 'tienda', 'tienda_acreditada'],
    filas,
  );
}

async function exportarInventarioCsv(env: Env): Promise<Response> {
  // #798: `stock` es la existencia total (Soledad + sucursales + en camino); con los datos de hoy es productos.stock. Al final, el desglose.
  const { results } = await env.DB.prepare(
    `select codigo, nombre, categoria, marca, precio_lista, precio, precio_sugerido, estado_fisico,
            estado_analisis, destino, ${existenciaTotalSql('stock', 'productos.id')} as stock, sin_inventario, semana_ingreso, capturado_por, creado_en,
            stock as en_soledad, ${sucursales().map((t) => `${enTiendaSql('productos.id', t)} as en_${t}`).join(', ')}, ${enCaminoSql('productos.id')} as en_camino
     from productos where propietario = 'dolaron' order by creado_en`,
  ).all<{
    codigo: string; nombre: string; categoria: string; marca: string; precio_lista: number; precio: number;
    precio_sugerido: number; estado_fisico: string; estado_analisis: string; destino: string;
    stock: number; sin_inventario: number; semana_ingreso: string; capturado_por: string; creado_en: string;
    en_soledad: number; en_camino: number;
  } & Record<string, number>>();

  const filas = results.map((f) => [
    f.codigo ?? '', f.nombre, f.categoria, f.marca, pesosDe(f.precio_lista), pesosDe(f.precio),
    f.precio_sugerido ? pesosDe(f.precio_sugerido) : '', f.estado_fisico, f.estado_analisis, f.destino,
    f.sin_inventario ? '' : f.stock, f.semana_ingreso, f.capturado_por, f.creado_en,
    f.sin_inventario ? '' : f.en_soledad, ...sucursales().map((t) => f.sin_inventario ? '' : f[`en_${t}`]), f.sin_inventario ? '' : f.en_camino,
  ]);
  return respuestaCsv(
    'inventario.csv',
    ['codigo', 'nombre', 'categoria', 'marca', 'precio_lista', 'precio', 'precio_sugerido', 'estado_fisico',
      'estado_analisis', 'destino', 'stock', 'semana_ingreso', 'capturado_por', 'creado_en',
      'en_soledad', ...sucursales().map((t) => `en_${t}`), 'en_camino'],
    filas,
  );
}

// Issue #202: esta pieza azul sigue retenida hasta corregir la identificación gato/perro.
const RETENIDO_MARKETPLACE = '87ddd327-2058-435d-98ea-651a6e54c09a';
const ELEGIBLE_MARKETPLACE = `stock >= 1 and sin_inventario = 0 and precio > 0 and estado_fisico <> 'caducado'
  and typeof(precio) = 'integer' and trim(nombre) != '' and destino = 'etiqueta'
  and foto_key = 'fotos/' || id || '.jpg' and estado_analisis = 'listo' and id != ? and propietario = 'dolaron'`;

async function marketplace(env: Env): Promise<Response> {
  // #513: `foto_tienda` = hay una imagen oficial y además la foto de la tienda; la pantalla ofrece las dos.
  const { results } = await env.DB.prepare(`select id, codigo, nombre, categoria, marca, precio,
    estado_fisico, estado_analisis, destino, stock, sin_inventario, foto_key, ${TIENE_OFICIAL} as foto_tienda from productos p
    where ${ELEGIBLE_MARKETPLACE} order by nombre`).bind(RETENIDO_MARKETPLACE).all();
  const respuesta = json({ products: results, updated_at: new Date().toISOString() });
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}

async function fotoMarketplace(id: string, env: Env, propia: boolean): Promise<Response> {
  if (!UUID.test(id)) return json({ error: 'Identificador invalido.' }, 400);
  const producto = await env.DB.prepare(`select id from productos where ${ELEGIBLE_MARKETPLACE} and id = ?`)
    .bind(RETENIDO_MARKETPLACE, id).first();
  if (!producto) return json({ error: 'Pieza no disponible para Marketplace.' }, 404);
  const respuesta = await servirFoto(id, env, propia);
  respuesta.headers.set('cache-control', 'no-store');
  return respuesta;
}

/** #513: la oficial si la pieza la enseña primero; `propia` (?propia=1) pide siempre la de la tienda (Mercado Libre, recortes y comparar con la pieza en la mano). */
async function servirFoto(id: string, env: Env, propia: boolean, portada = false): Promise<Response> {
  if (!UUID.test(id)) {
    return json({ error: 'Identificador invalido.' }, 400);
  }
  const p = await env.DB.prepare(`select p.estado_analisis, p.portada_estado, ${COLUMNAS_FOTO} from productos p where p.id = ?`).bind(id)
    .first<FotosDePieza & { estado_analisis: string; portada_estado: string | null }>();
  if (p?.estado_analisis === 'descartado') {
    return json({ error: 'Foto no encontrada.' }, 404);
  }
  const fotoKey = `fotos/${id}.jpg`;   // y no `p.foto_key`: durante un alta la foto puede estar en R2 antes que en la fila
  // #891: `portada` = solo la aprobada (la tarjeta de características); sin ella no hay respuesta, nunca otra foto en su lugar.
  const objeto = portada ? (p?.portada_estado === 'lista' ? await env.FOTOS.get(`extras/${id}/01.jpg`) : null)
    : p ? await abrirFoto(env, { ...p, foto_key: fotoKey }, propia) : await env.FOTOS.get(fotoKey);
  if (!objeto) {
    return json({ error: 'Foto no encontrada.' }, 404);
  }
  return new Response(objeto.body, {
    headers: {
      'content-type': objeto.httpMetadata?.contentType || 'image/jpeg',
      'cache-control': 'private, max-age=3600',
      // #1161: abierta sola en una pestaña, una foto nunca corre como página.
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox',
    },
  });
}

/**
 * CSP de los hosts sin Access (portal y revendedoras): Firebase Auth con reCAPTCHA y nada más. `scripts` suma el hash de un
 * script en línea; `imagenes` suma fuentes de imagen (blob: para las fotos que se bajan con token).
 */
function cspFirebase(env: Env, scripts = '', imagenes = ''): string {
  const authDomain = env.FIREBASE_AUTH_DOMAIN || `${env.FIREBASE_PROJECT_ID}.firebaseapp.com`;
  const frameAuth = /^[a-z0-9.-]+$/.test(authDomain) ? `https://${authDomain}` : '';
  return "default-src 'self'; script-src 'self' https://www.gstatic.com https://www.google.com https://www.recaptcha.net https://apis.google.com" + scripts + "; style-src 'self' 'unsafe-inline'; connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.google.com https://www.recaptcha.net; frame-src https://www.google.com https://www.recaptcha.net " + frameAuth + "; img-src 'self' data: https://www.gstatic.com" + imagenes + "; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
}

/** Lo único que /vender carga (#991). `/vender` y `/vender.html` son la misma pantalla; Assets no redirige hacia el index del personal. */
const ASSETS_REVENDEDORA: Record<string, string> = {
  '/vender': '/vender', '/vender.html': '/vender', '/vender.js': '/vender.js', '/vender-sms.js': '/vender-sms.js',
  '/categorias.js': '/categorias.js', '/comprobante.js': '/comprobante.js', '/el-dolaron-logo.png': '/el-dolaron-logo.png',
  '/favicon.svg': '/favicon.svg', '/favicon.png': '/favicon.png', '/apple-touch-icon.png': '/apple-touch-icon.png',
};
// La API que /vender llama (inventario en el PR). Cualquier otra ruta del Worker responde 404 en este host.
const API_REVENDEDORA = /^\/api\/(?:yo|vender|vender\/descripcion|vender\/apartar|vender\/mios|vender\/apartados\/\d{1,9}\/(?:cancelar|pago|comprobante)|interesados|interesados\/[^/]+|foto\/[^/]+|recortes\/[^/]+\/imagen)$/;
const FOTO_REVENDEDORA = /^\/api\/(?:foto\/([^/]+)|recortes\/([^/]+)\/imagen)$/;

// Identidades de Firebase ya verificadas, 30 s: una página de piezas pide dos docenas de fotos con el mismo token y cada
// verificación es una llamada a Google. Solo guarda la identidad; la cuenta (activa, revendedora) se lee de D1 en cada petición.
// ponytail: por isleta y sin invalidar; una sesión revocada en Firebase vale hasta 30 s más. Bajar el tiempo si estorba.
const IDENTIDADES_REVENDEDORA = new Map<string, { id: NonNullable<Awaited<ReturnType<typeof identidad>>>; vence: number }>();
const VIGENCIA_IDENTIDAD = 30_000;
const tokenDe = (request: Request) => request.headers.get('authorization') ?? '';
const identidadVigente = (request: Request) => {
  const guardada = IDENTIDADES_REVENDEDORA.get(tokenDe(request));
  return guardada && guardada.vence > Date.now() ? guardada.id : null;
};

/**
 * Todo lo que responde el host de las revendedoras (vender.eldolaron.com, #991): fuera de Access, entran con su celular
 * (SMS de Firebase, el mismo `identidad()` del portal). Lista cerrada de assets y API; lo demás es 404. La cuenta sale de
 * `usuarios.telefono`, nunca del navegador, y debe ser una revendedora activa.
 */
async function rutaRevendedora(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = url;
  const lectura = request.method === 'GET' || request.method === 'HEAD';
  if (pathname === '/' && lectura) return Response.redirect(`${url.origin}/vender`, 302);
  const archivo = ASSETS_REVENDEDORA[pathname];
  if (archivo && lectura) {
    const pantalla = await env.ASSETS.fetch(new Request(new URL(archivo, url.origin), { method: request.method }));
    if (pantalla.status >= 300 && pantalla.status < 400) return json({ error: 'Página no disponible.' }, 503);
    let respuesta: Response;
    let scripts = '';
    if (archivo !== '/vender') respuesta = new Response(pantalla.body, pantalla);
    else {
      // Aquí no hay Access ni PIN de cajero: en lugar de cajero.js entra el acceso por SMS. El script en línea de la pantalla
      // se permite por su hash (la CSP no lleva 'unsafe-inline' para scripts).
      const html = (await pantalla.text()).replace('<script src="/cajero.js"></script>', '<script src="/vender-sms.js"></script>');
      for (const [, codigo] of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
        // El navegador normaliza los saltos de línea antes de comparar el hash.
        const huella = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codigo.replace(/\r\n?/g, '\n')));
        scripts += ` 'sha256-${btoa(String.fromCharCode(...new Uint8Array(huella)))}'`;
      }
      const cabeceras = new Headers(pantalla.headers);
      cabeceras.delete('content-length'); cabeceras.delete('etag');
      respuesta = new Response(html, { status: pantalla.status, headers: cabeceras });
    }
    respuesta.headers.set('content-security-policy', cspFirebase(env, scripts, ' blob:'));
    return respuesta;
  }
  if (!pathname.startsWith('/api/')) return json({ error: 'Ruta no encontrada.' }, 404);
  // Sin sesión nadie paga el abuso: tope por IP (cada token cuesta una verificación en Firebase). Las fotos de quien ya
  // verificó su token no cuentan: una página de piezas pide dos docenas de golpe.
  if (env.LIMITE_PORTAL && !(FOTO_REVENDEDORA.test(pathname) && identidadVigente(request))) {
    const { success } = await env.LIMITE_PORTAL.limit({ key: request.headers.get('cf-connecting-ip') ?? 'sin-ip' });
    if (!success) {
      const r = json({ error: 'Demasiadas peticiones. Espera un minuto.' }, 429);
      r.headers.set('retry-after', '60');
      return r;
    }
  }
  if (pathname === '/api/revendedora/config' && request.method === 'GET') {
    return json({ firebase: env.FIREBASE_PROJECT_ID && env.FIREBASE_WEB_API_KEY ? {
      projectId: env.FIREBASE_PROJECT_ID, apiKey: env.FIREBASE_WEB_API_KEY,
      authDomain: env.FIREBASE_AUTH_DOMAIN || `${env.FIREBASE_PROJECT_ID}.firebaseapp.com`,
    } : null });
  }
  if (!API_REVENDEDORA.test(pathname)) return json({ error: 'Ruta no encontrada.' }, 404);
  let sesion = identidadVigente(request);
  if (!sesion) {
    sesion = await identidad(request, env);
    if (!sesion) return json({ error: 'Sin sesion. Vuelve a entrar.' }, 401);
    if (IDENTIDADES_REVENDEDORA.size >= 500) IDENTIDADES_REVENDEDORA.clear();
    IDENTIDADES_REVENDEDORA.set(tokenDe(request), { id: sesion, vence: Date.now() + VIGENCIA_IDENTIDAD });
  }
  const cuenta = await env.DB.prepare('select correo from usuarios where telefono = ? and activo = 1').bind(sesion.telefono).first<{ correo: string }>();
  const usuario = cuenta ? await leerUsuario(env, cuenta.correo) : null;
  if (!cuenta || !esRevendedora(usuario))
    return json({ error: 'Este teléfono no tiene cuenta de revendedora. Pídela a la tienda.', sin_cuenta: true }, 403);
  const correo = cuenta.correo;
  if (pathname === '/api/yo') return request.method === 'GET' ? yo(env, correo) : json({ error: 'Método no permitido.' }, 405);
  const foto = FOTO_REVENDEDORA.exec(pathname);
  if (foto) {
    const id = foto[1] ?? foto[2];
    if (!lectura) return json({ error: 'Método no permitido.' }, 405);
    if (!await env.DB.prepare("select id from productos where id = ? and propietario = 'dolaron'").bind(id).first()) return json({ error: 'Foto no encontrada.' }, 404);
    return foto[1] ? await servirFoto(id, env, new URL(request.url).searchParams.get('propia') === '1') : (await rutaRecortesAdmin(request, env, pathname)) ?? json({ error: 'Ruta no encontrada.' }, 404);
  }
  // #1161: la frase de venta usa el modelo de IA elegido en /cm, como en el host del personal.
  const envVender = pathname === '/api/vender/descripcion' ? await aplicarOverridesEnv(env) : env;
  return (await rutaVender(request, envVender, url, correo, ctx, true)) ?? json({ error: 'Ruta no encontrada.' }, 404);
}

/**
 * #1201: el monedero también funciona desde la portada (eldolaron.com). Lista cerrada por ruta exacta y método; fuera de
 * ella, o desde otro origen, no hay CORS. Sin credenciales: la identidad va en `Authorization: Bearer`.
 */
const CORS_SITIO = new Map([
  ['/api/portal/config', ['GET']],
  ['/api/portal/yo', ['GET']],
  ['/api/portal/saldo', ['GET']],
  ['/api/portal/codigo', ['POST', 'DELETE']],
  ['/api/portal/registro', ['POST']],
  ['/api/portal/movimientos', ['GET']],   // #1306: historial, compras y apartados del monedero; solo lectura
  ['/api/portal/recibos', ['GET']],
  ['/api/portal/apartados', ['GET']],
  ['/api/en-linea/comprar', ['POST']],   // #1316: la compra con tarjeta, sin salir de eldolaron.com
]);
/** El ticket del cliente (#1316): su ruta lleva la clave, así que no cabe en la lista exacta de arriba. */
const TICKET_SITIO = /^\/api\/en-linea\/ticket\/[A-Za-z0-9_-]{43}(\/cancelar)?$/;
/** Un recibo del socio (#1306): su ruta lleva el id de la venta. Cancelar un apartado o reportar su pago sigue solo en el portal. */
const RECIBO_SITIO = /^\/api\/portal\/recibos\/[0-9a-f-]{36}$/i;
const metodosSitio = (pathname: string) => {
  if (RECIBO_SITIO.test(pathname)) return ['GET'];
  const ticket = TICKET_SITIO.exec(pathname);
  return ticket ? [ticket[1] ? 'POST' : 'GET'] : CORS_SITIO.get(pathname);
};

/** Todo lo que responde el host del portal (dolarones.eldolaron.com): assets fijos, catálogo público y /api/portal/*. */
async function rutaPortalPublico(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = url;
  const archivos: Record<string, string> = {
    '/': '/portal', '/portal': '/portal', '/portal.html': '/portal', '/v': '/portal',
    '/portal.js': '/portal.js', '/catalogo-ficha.js': '/catalogo-ficha.js', '/apartar.js': '/apartar.js', '/apartados.js': '/apartados.js', '/pedidos-por-pagar.js': '/pedidos-por-pagar.js', '/origen-compra.js': '/origen-compra.js', '/carrito.js': '/carrito.js', '/pagos.js': '/pagos.js', '/comprobante.js': '/comprobante.js', '/portal.css': '/portal.css', '/code128.js': '/code128.js', '/vendor/qrcode-generator.js': '/vendor/qrcode-generator.js',
    // El script del ticket del cliente (#1118). No es `/ticket.js`: ese es el desglose de tickets de la caja y del personal.
    '/ticket-cliente.js': '/ticket-cliente.js',
    '/el-dolaron-logo.png': '/el-dolaron-logo.png',
    '/favicon.svg': '/favicon.svg',
    '/favicon.png': '/favicon.png',
    '/apple-touch-icon.png': '/apple-touch-icon.png',
    '/fuentes/anton-400.woff2': '/fuentes/anton-400.woff2',
    '/fuentes/archivo-variable.woff2': '/fuentes/archivo-variable.woff2',
    '/fuentes/fraunces-normal.woff2': '/fuentes/fraunces-normal.woff2',
    '/fuentes/fraunces-italic.woff2': '/fuentes/fraunces-italic.woff2',
    // Manual de la revendedora (#623): práctica con datos de ejemplo, sin API. Importa vender.js (solo funciones puras de texto y fechas).
    '/manual': '/manual', '/manual.js': '/manual.js', '/vender.js': '/vender.js',
  };
  // #1118: el ticket del cliente. Toda clave bien formada sirve la misma página (ella pide sus datos a la API); no lleva datos del pedido.
  // La clave va en la URL: con `no-referrer` (abajo) no sale hacia otros sitios.
  const ruta = /^\/pedido\/[A-Za-z0-9_-]{43}$/.test(pathname) ? '/ticket' : archivos[pathname];
  if (ruta && (request.method === 'GET' || request.method === 'HEAD')) {
    const asset = new URL(ruta, url.origin);
    const pantalla = await env.ASSETS.fetch(new Request(asset, { method: request.method }));
    // Assets no hace redirección de HTML hacia el index del personal.
    if (pantalla.status >= 300 && pantalla.status < 400)
      return json({ error: 'Página no disponible.' }, 503);
    const respuesta = new Response(pantalla.body, pantalla);
    respuesta.headers.set('content-security-policy', cspFirebase(env));
    respuesta.headers.set('cache-control', pathname.startsWith('/fuentes/') ? 'public, max-age=31536000, immutable' : 'no-store');
    respuesta.headers.set('referrer-policy', 'no-referrer');
    respuesta.headers.set('x-content-type-options', 'nosniff');
    return respuesta;
  }
  // Sin sesión nadie paga el abuso: tope por IP a la API pública (cada petición con token
  // cuesta un lookup a Firebase; cada búsqueda, un barrido de productos en D1). Las fotos
  // del catálogo quedan fuera: una página del sitio pide dos docenas de golpe.
  // ponytail: tope único por IP; si un NAT grande lo tropieza, subir el limit en wrangler.jsonc.
  if (env.LIMITE_PORTAL && pathname.startsWith('/api/') && !/^\/api\/catalogo\/(foto|recorte)\//.test(pathname)) {
    const { success } = await env.LIMITE_PORTAL.limit({ key: request.headers.get('cf-connecting-ip') ?? 'sin-ip' });
    if (!success) {
      const r = json({ error: 'Demasiadas peticiones. Espera un minuto.' }, 429);
      r.headers.set('retry-after', '60');
      return r;
    }
  }
  const publico = await catalogoPublico(request, env, url);
  if (publico) return publico;
  // Compra con tarjeta del invitado (#1118): sin sesión, detrás del mismo tope por IP; 404 sin los secretos de Mercado Pago.
  // Como portal(): una falla responde 503 sin detalle; el log lleva solo el tipo de error (nunca teléfono, correo ni dirección).
  let enLinea: Response | null;
  try { enLinea = await rutaEnLinea(request, env, url, ctx); }
  catch (error) {
    console.error(JSON.stringify({ mensaje: 'compra en línea fallida', tipo: (error as Error)?.name ?? '' }));
    return json({ error: 'Servicio no disponible.' }, 503);
  }
  if (enLinea) return enLinea;
  if (!pathname.startsWith('/api/portal/') || pathname === '/api/portal/llegada')
    return json({ error: 'Ruta no encontrada.' }, 404);
  try { return await portal(request, await aplicarOverridesEnv(env), url, ctx); }
  catch { return json({ error: 'Servicio no disponible.' }, 503); }
}

/** #1161: un cambio (no GET/HEAD/OPTIONS) con `Origin` de otro sitio u otro host se rechaza; sin `Origin` pasa (no viene de un navegador). */
export function origenPermitido(request: Request, url: URL): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
  const origen = request.headers.get('origin');
  if (origen !== null) return origen === url.origin;
  // Sin Origin, un navegador que avisa que viene de otro sitio tampoco entra.
  const sitio = request.headers.get('sec-fetch-site');
  return sitio === null || sitio === 'same-origin' || sitio === 'none';
}

function sinCondicion(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete('if-none-match');
  headers.delete('if-modified-since');
  return new Request(request, { headers });
}

/** #1161: las pantallas del personal solo se muestran dentro de un marco propio (la caja abre /socios así). */
function sinMarcoAjeno(pantalla: Response): Response {
  const respuesta = new Response(pantalla.body, pantalla);
  respuesta.headers.set('x-frame-options', 'SAMEORIGIN');
  respuesta.headers.append('content-security-policy', "frame-ancestors 'self'");
  return respuesta;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const envBase = env;
    // Los textos aprobados viven en legal.ts: una variable de Cloudflare no pasa
    // de 5 KB. Siguen cerrados hasta que exista BASES_APROBADAS_VERSION.
    env.PORTAL_BASES_TEXTO ||= BASES;
    env.PORTAL_AVISO_TEXTO ||= AVISO;

    try {
      // Revendedoras (#991): segundo host sin Access, con acceso por SMS. Va antes que todo: lista cerrada, lo demás es 404.
      if (env.HOST_REVENDEDORA && url.hostname === env.HOST_REVENDEDORA) {
        const privada = await rutaRevendedora(request, env, url, ctx);
        const respuesta = new Response(privada.body, privada);
        respuesta.headers.set('cache-control', 'no-store');
        respuesta.headers.set('referrer-policy', 'no-referrer');
        respuesta.headers.set('x-content-type-options', 'nosniff');
        respuesta.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
        return respuesta;
      }
      // Mercado Libre avisa aquí, sin Access: la ruta secreta es la puerta. También
      // llega por el host público del portal (único fuera de Access), por eso va antes.
      const aviso = pathname.match(/^\/api\/ml\/notificaciones\/([^/]+)$/);
      if (aviso && request.method === 'POST') return await recibirNotificacion(aviso[1], request, env, ctx);
      // Mercado Pago (#1118) igual: ruta secreta, firma y el pago se vuelve a pedir con el token. 404 sin sus secretos.
      const avisoMP = pathname.match(/^\/api\/mp\/notificaciones\/([^/]+)$/);
      if (avisoMP && request.method === 'POST') return await recibirAvisoMP(avisoMP[1], request, env, ctx);
      // Puerta pública cerrada por defecto. Nunca comparte rutas ni assets del personal.
      if (env.HOST_PORTAL && url.hostname === env.HOST_PORTAL) {
        const metodos = request.headers.get('origin') === ORIGEN_SITIO ? metodosSitio(pathname) : undefined;
        const consulta = !!metodos && request.method === 'OPTIONS';
        // La consulta previa (preflight) se contesta aquí: no gasta el tope por IP ni toca D1 o Firebase.
        const publica = consulta
          ? new Response(null, { status: 204, headers: { 'access-control-allow-methods': metodos!.join(', '),
              'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '600' } })
          : await rutaPortalPublico(request, env, url, ctx);
        // Sin Access (como el de revendedoras): el navegador no vuelve a entrar por http.
        const respuesta = new Response(publica.body, publica);
        respuesta.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
        // También en los errores (401, 409, 429, 503…): sin esto el sitio no puede leer el mensaje.
        if (consulta || metodos?.includes(request.method)) {
          respuesta.headers.set('access-control-allow-origin', ORIGEN_SITIO);
          respuesta.headers.set('access-control-expose-headers', 'retry-after');
          respuesta.headers.append('vary', 'Origin');
        }
        return respuesta;
      }
      if (pathname.startsWith('/api/portal/') && pathname !== '/api/portal/llegada')
        return json({ error: 'Ruta no encontrada.' }, 404);
      // #1161: de aquí en adelante es el host del personal (Access). Un cambio que llega desde una página de otro sitio u
      // otro host (incluido el sandbox) no entra con la sesión de quien la abrió. Sin `Origin` (service token, Worker de WhatsApp, guiones) pasa igual.
      if (!origenPermitido(request, url)) return json({ error: 'Petición de otro sitio rechazada.' }, 403);
      if (env.HOST_VENDEDOR && url.hostname === env.HOST_VENDEDOR) {
        if (pathname === '/') {
          return Response.redirect(`${url.origin}/captura`, 302);
        }
        if (!permitidaParaVendedor(pathname, request.method)) {
          return json({ error: 'Esta pantalla no esta disponible aqui.' }, 404);
        }
      }

      if (pathname === '/api/salud') {
        return json({ estado: 'ok', ambiente: env.AMBIENTE || 'produccion', ahora: new Date().toISOString() });
      }

      // Issue #296: el Worker de WhatsApp consulta la tienda por service binding, sin Access, con token.
      // Va antes de quienEs; cualquier otra ruta /api/asistente/* responde 404 dentro de rutaAsistente.
      if (pathname.startsWith('/api/asistente/')) return await rutaAsistente(request, await aplicarOverridesEnv(env), url, ctx);

      // #603: la PC de la caja verifica transferencias con Banxico. Entra solo con su service token de Access
      // (cep.ts lo verifica); va antes de quienEs porque ese token no trae correo de persona.
      if (pathname.startsWith('/api/cep/')) return await rutaCep(request, env, url, ctx);

      // Quien es (JWT de Access verificado) y si su cuenta le deja entrar aqui.
      const regla = permiso(pathname, request.method);
      const acceso = await quienEs(request, env, url.hostname);
      if (!acceso) {
        return json({ error: 'Sin sesion. Vuelve a entrar.' }, 401);
      }
      let correo = acceso;
      const usuario = regla !== 'cuenta' ? await leerUsuario(env, acceso) : null;
      // La tienda de lo que se cobra es la de esta cuenta de Access (R1 de #793), nunca la que mande el navegador.
      const tienda = tiendaDe(usuario);
      if (regla !== 'cuenta') {
        // Entrenamiento (#1075): lista cerrada por identidad (aplica además de la del host del celular). Lo que no está: 403 en la API y de vuelta a /inventario en las pantallas.
        if (esEntrenamiento(usuario) && !permitidaParaEntrenamiento(pathname, request.method)) {
          if (!pathname.startsWith('/api/') && request.method === 'GET') return Response.redirect(`${url.origin}/inventario`, 302);
          return json({ error: 'Tu cuenta es de entrenamiento: solo captura en Inventario.' }, 403);
        }
        if (!puede(usuario, regla)) {
          // Una pantalla lleva a donde se pide acceso; una llamada de la API
          // recibe el error tal cual.
          if (!pathname.startsWith('/api/') && request.method === 'GET') {
            if (soloComputadora(usuario)) return Response.redirect(`${url.origin}/caja`, 302);
            // Revendedora (#575): su unica pantalla es /vender; el menu de la tienda no es para ella.
            if (esRevendedora(usuario) && /^\/(?:index(?:\.html)?)?$/.test(pathname)) return Response.redirect(`${url.origin}/vender`, 302);
            // Inversionista (#610): su unica pantalla es /tablero.
            if (esInversionista(usuario) && /^\/(?:index(?:\.html)?)?$/.test(pathname)) return Response.redirect(`${url.origin}/tablero`, 302);
            return Response.redirect(`${url.origin}/sin-acceso?desde=${encodeURIComponent(pathname)}`, 302);
          }
          return json({ error: usuario?.activo ? 'Tu cuenta no tiene permiso para esto.' : 'No tienes cuenta activa.' }, 403);
        }
        // Issue #112: la computadora de caja no cobra sola. Lo de caja queda a
        // nombre del cajero que entro con su PIN; sin el, la API no responde.
        if (esDeCaja(regla) && soloComputadora(usuario) && !pathname.startsWith('/api/cajeros')
            && pathname !== '/api/nomina/entrada' && pathname !== '/api/nomina/checador') {
          const cajero = await cajeroEnTurno(request, env, tienda);
          if (cajero) correo = cajero.correo;
          else if (pathname.startsWith('/api/')) return json({ error: 'Escribe tu PIN de cajero.', pin: true }, 401);
          // R2: una computadora de caja sin tienda no cobra.
          if (!tienda && pathname.startsWith('/api/')) return json({ error: 'Esta computadora no tiene tienda asignada. Pídele a gerencia que se la asigne en Cuentas.' }, 403);
        }
        if (tienda !== TIENDA_CENTRAL && request.method !== 'GET' && CAPTURA_SOLEDAD.test(pathname) && !await ajusteDeSucursal(request, pathname, usuario)) {
          // #1161: la cola de fotos lee un 403 como sesión vencida y se detiene; el alta por foto recibe 409 con el motivo y sigue con las demás.
          return json({ error: 'Una cuenta de sucursal no captura ni ajusta la existencia de Soledad: la mercancía se captura y etiqueta allá.' },
            pathname === '/api/borradores' && request.method === 'POST' ? 409 : 403);
        }
      }

      // #1260: calibrar la impresora de Soledad sigue siendo de quien captura; la caja de una sucursal entra a calibrar la suya.
      if (/^\/calibrar-etiqueta(?:\.html)?\/?$/.test(pathname) && !esSucursal(tienda) && !calibraSoledad(usuario)) {
        return Response.redirect(`${url.origin}/sin-acceso?desde=${encodeURIComponent(pathname)}`, 302);
      }

      // Solo las rutas que leen overrides de env (analisis, conteo, promos, vales, socios, ML, /cm y /clientes) pagan la consulta a D1.
      if (/^\/api\/(?:borradores|ml|conteo|vales|ventas|socios|portal\/llegada|cm|clientes|vender\/descripcion)(?:\/|$)/.test(pathname)) {
        env = await aplicarOverridesEnv(env);
      }

      if (/^\/pieza(?:\.html)?\/?$/.test(pathname) && request.method === 'GET') {
        const destino = new URL('/inventario', url.origin); destino.search = url.search; destino.hash = 'buscar';
        return Response.redirect(destino.href, 302);
      }

      if (pathname === '/api/yo') {
        const cuentaYo = await leerUsuario(env, correo);
        return await yo(env, correo, soloComputadora(cuentaYo) ? await cajeroEnTurno(request, env, tiendaDe(cuentaYo)) : null, !!env.HOST_VENDEDOR && url.hostname === env.HOST_VENDEDOR);
      }
      if (pathname === '/api/aprobaciones' || pathname.startsWith('/api/aprobaciones/')) return await rutaAprobaciones(request, env, ctx, pathname, correo);   // solo gerencia (cuentas.ts, DUENO)
      if (pathname === '/api/captura/espejo') return await rutaEspejoCaptura(request, env, usuario!);
      if (pathname === '/api/camara/solicitud' || pathname.startsWith('/api/camara/solicitud/')) {
        return await rutaCamaraRemota(request, env, pathname, usuario!);
      }
      if (pathname === '/api/solicitudes-precio' || pathname.startsWith('/api/solicitudes-precio/') || /^\/api\/piezas\/[^/]+\/solicitud-precio$/.test(pathname)) {
        // Aplicar un precio pasa por corregirBorrador: las mismas reglas que la corrección de la ficha.
        return await rutaSolicitudesPrecio(request, env, url, usuario!, (id, precio, esperado, solicitudId) => corregirBorrador(id, { precio }, env, usuario, undefined, esperado, correo, solicitudId));
      }
      // #1094: lo que buscaron las pantallas que consultan mientras se escribe (inventario, pieza, Mercado Libre); el permiso es el de esas pantallas (cuentas.ts).
      if (pathname === '/api/busqueda') {
        return request.method === 'POST' ? await avisoBusqueda(request, env, !!usuario?.roles.includes('dueno')) : json({ error: 'Metodo no permitido.' }, 405);
      }
      if (pathname === '/api/piezas/resolver' && request.method === 'GET') {
        return await resolverCodigo(env, url, await leerUsuario(env, correo), correo, ctx);
      }
      if (pathname === '/api/piezas' || pathname.startsWith('/api/piezas/')) {
        const respuesta = await rutaPiezas(request, env, url, await leerUsuario(env, correo), ctx);
        if (respuesta) return respuesta;
      }
      // #441: revisar ropa, recortes y portadas (#890) modifica inventario; sus lecturas conservan el permiso por rol.
      if (request.method === 'POST' && /^\/api\/(ropa-ia|recortes|portadas)\//.test(pathname)
          && !puedeEditarInventario(await leerUsuario(env, correo))) {
        return json({ error: 'Tu cuenta no tiene permiso para editar el inventario.' }, 403);
      }
      const respuestaVender = await rutaVender(request, env, url, correo, ctx, esRevendedora(usuario));
      if (respuestaVender) return respuestaVender;
      const respuestaRopaIA = await rutaRopaAdmin(request, env, pathname, correo);
      if (respuestaRopaIA) return respuestaRopaIA;
      if (request.method === 'POST' && /^\/api\/recortes\/[^/]+\/(aprobar|original|reintentar)$/.test(pathname)
          && !puedeEditarInventario(await leerUsuario(env, correo))) return json({ error: 'Tu cuenta no tiene permiso para editar el inventario.' }, 403);
      const respuestaRecortes = await rutaRecortesAdmin(request, env, pathname);
      if (respuestaRecortes) return respuestaRecortes;
      const respuestaPortadas = await rutaPortadasAdmin(request, env, pathname);   // #890
      if (respuestaPortadas) return respuestaPortadas;
      const respuestaImagen = await rutaImagenUpc(request, env, pathname, correo, ctx);
      if (respuestaImagen) return respuestaImagen;
      if (pathname === '/api/cajeros' && request.method === 'GET') return await listarCajeros(env, tienda);
      if (pathname === '/api/vendedoras' && request.method === 'GET') return await listarVendedoras(env, tienda);
      if (pathname === '/api/cajeros/entrar' && request.method === 'POST') return await entrar(request, env, tienda);
      if (pathname === '/api/cajeros/salir' && request.method === 'POST') return await salir(request, env);
      if (pathname === '/api/cuentas/pin' && request.method === 'PUT') return await ponerPin(request, env);
      if (pathname === '/api/solicitudes/acceso' && request.method === 'POST') {
        return await pedirAcceso(request, env, correo, ctx);
      }
      if (pathname === '/api/cuentas') {
        if (request.method === 'GET') return await listarCuentas(env);
        if (request.method === 'PUT') return await guardarCuenta(request, env);
        return json({ error: 'Metodo no permitido.' }, 405);
      }
      if (pathname === '/api/correo/prueba' && request.method === 'POST') {
        const { para } = (await request.json().catch(() => ({}))) as { para?: unknown };
        return json({ enviado: typeof para === 'string' && await correoACliente(env, para, 'Prueba de correo', 'Si lo lees, el correo a clientes de El Dolarón llega.') });
      }
      if (pathname === '/api/descuentos' && request.method === 'POST') return await pedirDescuento(request, env, correo, ctx, tienda);
      const quitar = pathname.match(/^\/api\/descuentos\/([^/]+)\/quitar$/);
      if (quitar && request.method === 'POST') return await quitarDescuento(env, quitar[1], correo);
      if (pathname === '/api/descuentos/duenos' && request.method === 'GET') return await listarDuenos(env);
      if (pathname === '/api/solicitudes/descuentos' && request.method === 'GET') return await listarDescuentos(env);
      if (pathname === '/api/solicitudes/cancelaciones' && request.method === 'GET') return await listarCancelaciones(env);
      if (pathname === '/api/solicitudes/cupones' && request.method === 'GET') return await listarCupones(env);
      const solicitud = pathname.match(/^\/api\/solicitudes\/([^/]+)$/);
      if (solicitud && request.method === 'GET') return await estadoSolicitud(env, solicitud[1], correo);
      const resolver = pathname.match(/^\/api\/solicitudes\/([^/]+)\/resolver$/);
      if (resolver && request.method === 'POST') {
        const resuelta = await resolverSolicitud(resolver[1], request, env, correo);
        // #832: la cancelación aprobada a distancia regresa sus piezas; la respuesta trae la venta (id) y `cancelada`.
        const cuerpoResuelta = resuelta.ok ? await resuelta.clone().json().catch(() => null) as Record<string, unknown> | null : null;
        if (cuerpoResuelta?.cancelada && !cuerpoResuelta.ya_estaba && typeof cuerpoResuelta.id === 'string')
          ctx.waitUntil(avisarReverso(env, request, cuerpoResuelta.id, 'Cancelación aprobada de una venta'));
        // #837: la devolución de dinero de una pieza aprobada a distancia también regresa una unidad (solo la primera vez: sin `duplicada`).
        if (cuerpoResuelta?.estado === 'aprobada' && typeof cuerpoResuelta.linea_id === 'number' && typeof cuerpoResuelta.venta_id === 'string' && !cuerpoResuelta.duplicada)
          ctx.waitUntil(avisarReverso(env, request, cuerpoResuelta.venta_id, 'Devolución aprobada de una pieza', cuerpoResuelta.linea_id));
        // #1241: la devolución en cupón aprobada a distancia también regresa piezas.
        if (cuerpoResuelta?.en_cupon && typeof cuerpoResuelta.venta_id === 'string')
          ctx.waitUntil(avisarReverso(env, request, cuerpoResuelta.venta_id, 'Devolución en cupón aprobada'));
        return resuelta;
      }

      // Botón «Ayuda» de la caja y notificaciones push al dueño (Issue #600, push.ts).
      if (pathname === '/api/ayuda' || pathname.startsWith('/api/push/')) {
        const respuestaPush = await rutaPush(request, env, pathname, correo, acceso);
        if (respuestaPush) return respuestaPush;
      }

      // Mis retos (Issue #752): solo lo de quien pregunta; el correo es el del servidor (PIN del cajero o su cuenta).
      if (pathname === '/api/retos/mios' && request.method === 'GET') return await misRetos(env, correo);
      // Franja de metas de la caja (#935): solo porcentajes de la tienda de la cuenta de Access (nunca la que mande el navegador).
      if (pathname === '/api/caja/meta' && request.method === 'GET') return await metaCaja(env, tienda);
      // Plano del local (Issue #756): áreas por letrero; leer es de piso, escribir solo del dueño.
      if (pathname === '/api/plano') return await rutaPlano(request, env, usuario, correo);
      // Centro de avisos (Issue #429): ventas de ML por atender, a nombre del cajero que la marca.
      if (pathname === '/api/avisos' && request.method === 'GET') {
        // Ventas de ML + transferencias que Banxico no confirmo (#603): la caja las ve como aviso, el dueño las valida.
        // #800: más los avisos de apartados de la tienda de esta terminal (el dueño ve las de todas).
        // #921: las transferencias son de la tienda que cobró; las ventas de ML, de Soledad (solo existencia de Soledad) y gerencia.
        const gerencia = !!usuario?.roles.includes('dueno');
        const tiendas = gerencia ? Object.keys(TIENDAS) : [tienda];
        const ml = gerencia || tienda === TIENDA_CENTRAL ? { ...await (await avisosPendientes(env)).json() as object, ml: true } : { ventas_ml: [], ml: false };   // #1161: `ml` = ¿se muestra la sección?
        return json({ ...ml, preguntas_ml: gerencia ? await preguntasPendientes(env) : [],   // #566: las contesta gerencia
          pagos_por_revisar: gerencia ? (await pagosDelSitio(env)).filter((p) => p.por_revisar).map(({ por_revisar, ...p }) => p) : [],   // #1291
          transferencias: await transferenciasPorValidar(env, gerencia ? null : tiendas), ...await avisosDePedidos(env, tiendas), traspasos: await avisosDeTraspasos(env, tiendas, gerencia),   // #1141: pedir una pieza a otra tienda
          recolecciones: await recoleccionesSinFirma(env, tiendas, correo),   // #1018: entregas de hoy que la caja aún no firma
          bultos: await bultosPorRecibir(env, tienda),   // T3-05 (#1161): bultos cerrados hacia la tienda de esta terminal (sin traspasos)
          whatsapp: await esperandoWhatsApp(env, [tienda]),
          chat: await ultimoDeChat(env, tienda, gerencia) });   // #1114: id del último mensaje interno que no escribió esta tienda (0 = nada)   // #1041: personas que eligieron esta tienda y esperan respuesta (solo la de esta terminal, también para gerencia)
      }
      // #1291: pagos desde el sitio, piezas que no aparecen y «Visto» de lo informativo. Las rutas /api/avisos/* son de CAJA: aquí se exige gerencia (la cuenta de Access).
      if ((['/api/avisos/pagos', '/api/avisos/faltantes'].includes(pathname) && request.method === 'GET') || (pathname === '/api/avisos/vistos' && request.method === 'POST')) {
        if (!usuario?.roles.includes('dueno')) return json({ error: 'Tu cuenta no tiene permiso para esto.' }, 403);
        if (pathname === '/api/avisos/vistos') return await marcarVistos(request, env, correo);
        if (pathname === '/api/avisos/faltantes') return json(await listarFaltantes(env));
        return json({ pagos: (await pagosDelSitio(env)).map(({ por_revisar, ...p }) => p) });
      }
      // #1018: la caja firma la entrega que gerencia recogió. Firma el cajero en turno (`correo` ya es el del PIN; la cuenta compartida
      // de la computadora sin PIN no llega: 401 arriba) o gerencia; el resto de reglas van en el update.
      const firmar = pathname.match(/^\/api\/avisos\/recolecciones\/([0-9a-f-]{36})\/firmar$/i);
      if (firmar && request.method === 'POST') {
        if (correo === acceso && soloComputadora(usuario)) return json({ error: 'Escribe tu PIN de cajero.', pin: true }, 401);
        const gerenciaFirma = !!usuario?.roles.includes('dueno');
        if (!gerenciaFirma && !tienda) return json({ error: 'Esta cuenta no tiene tienda asignada.' }, 403);
        return await firmarRecoleccion(env, firmar[1].toLowerCase(), correo, gerenciaFirma ? '' : tienda);
      }
      // #800: un toque cierra un aviso de apartado, a nombre de quien lo hace. Quien no es dueño solo marca lo de su tienda.
      // #1118: «No la encuentro» (faltante) va por la misma puerta y la misma regla de tienda; reembolsa y avisa por su cuenta.
      const marcarPedido = pathname.match(/^\/api\/avisos\/pedidos\/(\d{1,9})\/([0-9a-f-]{36})\/(separar|mandar|llego|regreso|faltante)$/i);
      if (marcarPedido && (request.method === 'POST' || /faltante/i.test(marcarPedido[3]))) {
        const terminal = usuario?.roles.includes('dueno') ? '' : tienda;
        const accion = marcarPedido[3].toLowerCase();
        // #1259: en un apartado que no es en línea no hay reembolso: otra pieza o saldo a favor. null = compra en línea.
        if (accion === 'faltante') {
          const enTienda = await noLaEncuentro(request, env, ctx, Number(marcarPedido[1]), marcarPedido[2].toLowerCase(), correo, terminal);
          if (enTienda) return enTienda;
          if (request.method !== 'POST') return json({ error: 'Metodo no permitido.' }, 405);
        }
        const r = accion === 'faltante'
          ? await marcarFaltante(env, ctx, Number(marcarPedido[1]), marcarPedido[2].toLowerCase(), correo, terminal)
          : await marcarRenglon(env, Number(marcarPedido[1]), marcarPedido[2].toLowerCase(), accion as Accion, correo, terminal);
        // #1118: separar la última pieza de una compra en línea pagada registra su pago. No cambia la respuesta; se espera para que la
        // lista que se lee después ya lo traiga (aplicarSiCompleto nunca lanza). Que llegue la última pieza a su tienda avisa al cliente
        // que su pedido está listo (avisarListo manda un solo correo y tampoco lanza).
        if (r === 'ok' && (accion === 'separar' || accion === 'llego')) {
          const enLinea = await env.DB.prepare('select id from pedidos where folio = ? and vendedora = ?')
            .bind(Number(marcarPedido[1]), VENDEDORA_EN_LINEA).first<{ id: string }>().catch(() => null);
          if (enLinea && accion === 'separar') await aplicarSiCompleto(env, ctx, enLinea.id);
          else if (enLinea) ctx.waitUntil(avisarListo(env, ctx, enLinea.id));
          else if (accion === 'llego') ctx.waitUntil(avisarCompleto(env, Number(marcarPedido[1])));   // #1161: la tienda que recoge avisa al cliente
        }
        return r === 'ok' ? json({ ok: true }) : r === 'no_existe' ? json({ error: 'Esa pieza no está en ese pedido.' }, 404)
          : json({ error: 'Alguien más ya lo marcó, o ya no aplica. Recarga la lista.' }, 409);
      }
      // Comprobante de transferencia (#603): leerlo al cobrar (caja) y verlo después (solo el dueño, ya filtrado por permiso()).
      if (pathname === '/api/transferencias/comprobante' && request.method === 'POST') return await subirComprobante(request, env);
      const verComp = pathname.match(/^\/api\/transferencias\/(\d+)\/comprobante$/);
      if (verComp && request.method === 'GET') return await verComprobante(env, Number(verComp[1]));
      const verFotoRep = pathname.match(/^\/api\/pagos-reportados\/(\d+)\/comprobante$/);
      if (verFotoRep && request.method === 'GET') return await verFotoReportada(env, Number(verFotoRep[1]));
      const validarTransf = pathname.match(/^\/api\/avisos\/transferencias\/(\d+)\/validar$/);
      if (validarTransf && request.method === 'POST') return await validarTransferencia(env, Number(validarTransf[1]), correo);
      // #1262: `/regreso` = el paquete volvió y la unidad entra otra vez a la existencia.
      const atender = pathname.match(/^\/api\/avisos\/ml\/([^/]+)\/([^/]+?)(\/regreso)?$/);
      if (atender && request.method === 'POST') {
        // #921: Mercado Libre vende solo existencia de Soledad; una sucursal no las atiende.
        const gerencia = !!usuario?.roles.includes('dueno');
        if (!gerencia && tienda !== TIENDA_CENTRAL) return json({ error: 'Las ventas de Mercado Libre se atienden en Soledad.' }, 403);
        if (atender[3]) return await regresarVentaML(env, ctx, decodeURIComponent(atender[1]), decodeURIComponent(atender[2]), correo, gerencia);
        return await atenderVentaML(env, decodeURIComponent(atender[1]), decodeURIComponent(atender[2]), correo);
      }
      const preguntaML = pathname.match(/^\/api\/avisos\/preguntas\/(\d{1,20})$/);
      if (preguntaML && request.method === 'POST') {
        if (!usuario?.roles.includes('dueno')) return json({ error: 'Las preguntas de Mercado Libre las contesta gerencia.' }, 403);
        return await responderPregunta(env, preguntaML[1], request, correo);
      }

      // Conteo de piezas de alto valor (Issue #219, conteo.ts). Contar: cualquier cuenta de piso; ajustar y el rastro: dueno.
      // #1161: gerencia elige la tienda con `?tienda=` (una clave de TIENDAS); las demás cuentas cuentan siempre la de su cuenta de Access.
      const tiendaConteo = (pathname === '/api/conteo' || pathname === '/api/conteo/ajustes') && usuario?.roles.includes('dueno') && esTienda(url.searchParams.get('tienda'))
        ? url.searchParams.get('tienda')! : tienda;
      if (pathname === '/api/conteo' && request.method === 'GET') return await listarAltoValor(env, propietarioDe(usuario), tiendaConteo);
      if (pathname === '/api/conteo' && request.method === 'POST') return await revisarConteo(request, env, propietarioDe(usuario), tiendaConteo, correo);
      if (pathname === '/api/conteo/ajustes' && request.method === 'GET') return await listarAjustes(env, propietarioDe(usuario));
      if (pathname === '/api/conteo/ajustes' && request.method === 'POST') return await ajustarExistencia(request, env, correo, ctx, propietarioDe(usuario), tiendaConteo, usuario);

      if (pathname.startsWith('/api/ml/') || pathname === '/ml/callback') {
        const respuestaML = await rutaML(request, env, url, usuario, correo, tienda);
        if (respuestaML) return respuestaML;
      }

      if (pathname === '/api/cm' || pathname.startsWith('/api/cm/')) {
        return await rutaCm(request, env, envBase, url, correo, usuario);
      }

      if (pathname === '/api/config') {
        if (request.method === 'PUT') {
          return await guardarConfig(request, env, correo);
        }
        const config = await leerConfig(env);
        // El tope de retiros sin aprobacion (#846) es politica de efectivo: lo ve el dueno, no quien captura ni FEP.
        // Lo mismo la linea de ventas de cada tienda y los valores del bono (#930): con ellas y el porcentaje de /retos se despejaria la venta de la tienda.
        // Y el reto de bultos (#1059): la persona, el periodo y el premio son solo de gerencia y de esa persona (por /api/retos/mios).
        // Las muestras de descripciones (#723) se ven solo en /cm.
        if (!usuario?.roles.includes('dueno')) {
          delete config[CLAVE_TOPE_RETIRO];
          for (const clave of Object.keys(config)) if (/^(?:bono_(?:tienda|d)_|reto_bultos_|reto_d_bultos$|descripciones_|env_)/.test(clave)) delete config[clave];
        }
        return json(config);
      }

      if (pathname === '/api/borradores') {
        if (request.method === 'POST') {
          return await crearBorrador(request, env, ctx, url, correo);
        }
        if (request.method === 'GET') {
          const lector = await leerUsuario(env, correo);
          return await listarBorradores(url, env, propietarioDe(lector), esEntrenamiento(lector) ? correo : '');
        }
        return json({ error: 'Metodo no permitido.' }, 405);
      }

      // Issue #298: una pieza de FEP no se abre ni se cambia desde la cuenta de la tienda, y al revés.
      const fusion = pathname.match(/^\/api\/borradores\/([^/]+)\/fusionar$/);
      const idPieza = pathname.match(/^\/api\/(?:borradores|foto)\/([0-9a-f-]{36})(?:\/|$)/);
      if (idPieza) {
        const ids = [idPieza[1]];
        if (fusion && request.method === 'POST') {
          const { destino_id } = await request.clone().json() as { destino_id?: unknown };
          ids.push(String(destino_id ?? ''));
        }
        const propietario = propietarioDe(await leerUsuario(env, correo));
        for (const id of ids) {
          const fila = await env.DB.prepare('select propietario from productos where id = ?').bind(id).first<{ propietario: string }>();
          if (fila && fila.propietario !== propietario) return json({ error: 'Pieza no encontrada.' }, 404);
        }
      }

      // #441 PR D: editar, fusionar, descartar, reanalizar y poner imagen exigen la casilla «Editar
      // inventario» (el dueño siempre). La corrección de captura propia de 24 h (existencia, talla y
      // revision) no pasa por aquí: es el carrusel de la cámara y no pide casilla.
      const escritura = pathname.match(/^\/api\/borradores\/[^/]+(?:\/(fusionar|analizar|imagen(?:\/buscar)?))?$/);
      if (escritura && (escritura[1] || ['PATCH', 'DELETE'].includes(request.method))
          && !puedeEditarInventario(await leerUsuario(env, correo))) {
        return json({ error: 'Tu cuenta no tiene permiso para editar el inventario.' }, 403);
      }

      const imagenPieza = await rutaImagenPieza(request, env, pathname);
      if (imagenPieza) return imagenPieza;

      const fotoMarket = pathname.match(/^\/api\/marketplace\/foto\/([^/]+)$/);
      if (pathname === '/api/marketplace' || fotoMarket) {
        if (request.method !== 'GET') return json({ error: 'Metodo no permitido.' }, 405);
        return fotoMarket ? await fotoMarketplace(fotoMarket[1], env, url.searchParams.get('propia') === '1') : await marketplace(env);
      }

      const foto = pathname.match(/^\/api\/foto\/([^/]+)$/);
      if (foto) {
        return await servirFoto(foto[1], env, url.searchParams.get('propia') === '1', url.searchParams.get('portada') === '1');
      }

      if (pathname === '/api/calibracion' && request.method === 'PUT') {
        // #1260: la de Soledad la cambia quien captura, como siempre; la de una sucursal, también su caja (con PIN).
        if (!esSucursal(tienda) && !calibraSoledad(usuario)) return json({ error: 'Tu cuenta no tiene permiso para esto.' }, 403);
        return await guardarCalibracion(request, env, tienda);
      }
      if (pathname === '/api/calibracion' && request.method === 'GET') return await leerCalibracion(env, tienda);

      if (pathname === '/api/familias') {
        if (request.method === 'POST') {
          return await crearFamilia(request, env, propietarioDe(usuario));
        }
        return await listarFamilias(env, propietarioDe(usuario), url.searchParams.get('todas') === '1');
      }

      if (pathname === '/api/catalogo') {
        return await catalogo(env, url, tienda);
      }
      if (pathname === '/api/existencia' && request.method === 'GET') {
        return await existenciaEnOtras(env, url, tienda);
      }
      // #1134: la caja registradora escaneó un folio BU-: ¿es una caja de mayoreo que se puede cobrar aquí? Solo lectura; quien decide es la venta.
      if (pathname === '/api/mayoreo/caja' && request.method === 'GET') {
        const folio = leerFolio(url.searchParams.get('folio'));
        if (!folio) return json({ error: 'Folio inválido: BU- y cinco caracteres.' }, 400);
        const r = await cajaParaCobrar(env, folio, tienda);
        if (!r.ok) return json({ error: r.error, ...(r.es_bulto ? { es_bulto: true } : {}) }, r.status);
        const { folio: f, tamano, nombre, precio, piezas } = r.caja;
        return json({ folio: f, tamano, nombre, precio, piezas });
      }
      // Issue #220: piezas que no pueden salir en el sitio, para corregir en /admin. Solo el dueno (cuentas.ts).
      if (pathname === '/api/catalogo/revision' && request.method === 'GET') {
        return await revisionCatalogo(env);
      }

      if (pathname === '/api/bultos' || pathname.startsWith('/api/bultos/')) {
        return await rutaBultos(request, env, ctx, url, usuario, correo, tienda);
      }

      if (pathname === '/api/traspasos' || pathname.startsWith('/api/traspasos/')) {
        return await rutaTraspasos(request, env, ctx, url, correo, tienda, !!usuario?.roles.includes('dueno'));   // gerencia = la cuenta de Access, como /api/avisos
      }

      if (pathname.startsWith('/api/pedidos')) {
        const respuestaPedidos = await rutaPedidos(request, env, ctx, pathname, correo, tienda, !!usuario?.roles.includes('dueno'));   // #920: gerencia = la cuenta de Access, como /api/avisos
        if (respuestaPedidos) return respuestaPedidos;
      }

      if (pathname.startsWith('/api/point/')) return await rutaPoint(request, env, url, correo, tienda);   // #1179: cobrar con la terminal Mercado Pago Point

      if (pathname === '/api/ventas') {
        if (request.method === 'POST') {
          return await registrarVenta(request, env, ctx, correo, tienda);
        }
        if (url.searchParams.has('buscar')) return await buscarVentas(url, env, tienda);
        return url.searchParams.get('lista') ? await ventasDelDia(url, env, tienda) : await corte(url, env, tienda);
      }

      if (pathname === '/api/impresiones' && request.method === 'GET') return await listarImpresiones(url, env, correo, tienda);
      const impresion = /^\/api\/impresiones\/([^/]+)\/tomar$/.exec(pathname);
      if (impresion && request.method === 'POST') return await tomarImpresion(impresion[1], request, env, correo, tienda);

      if (pathname === '/api/contactos.csv' && request.method === 'GET') return await exportarContactosCsv(url, env);
      if (pathname === '/api/contactos' || pathname.startsWith('/api/contactos/')) return await rutaContactos(request, env, url);   // #1045: solo gerencia (cuentas.ts)
      if (pathname === '/api/clientes' || pathname.startsWith('/api/clientes/')) return await rutaClientes(request, env, url, correo);   // solo gerencia (cuentas.ts)
      if (pathname === '/api/mensajes' && request.method === 'GET') return await mensajesApi(env);
      if (pathname === '/api/mensajes/responder' && request.method === 'POST') return await responderApi(request, env, correo);
      // #1114: chat de la caja. Autor = cajero del PIN; tienda = la de la cuenta de Access.
      if (pathname === '/api/chat' || pathname.startsWith('/api/chat/')) return await rutaChat(request, env, url, { correo, tienda, gerencia: !!usuario?.roles.includes('dueno') });
      if (pathname === '/api/socios') {
        if (request.method === 'POST') return await registrarSocio(request, env, correo, tienda);   // #1147: grupo de la sucursal en la bienvenida
        if (request.method === 'GET') return await buscarSocio(url, env);
        return json({ error: 'Metodo no permitido.' }, 405);
      }
      if (pathname === '/api/portal/llegada' && request.method === 'POST') {
        try { return await llegada(request, env, correo); }
        catch (error) {
          if (String(error).includes('saldo insuficiente'))
            return json({ error: 'El premio cambió durante la acreditación. Requiere revisión presencial.' }, 409);
          throw error;
        }
      }
      if (pathname === '/api/vales/config' && request.method === 'GET')
      {
        const promo = promoDe(env), restantes = promo && await promoRestantes(env);
        return json({ habilitado:valesAbiertos(env), prueba:env.AMBIENTE === 'sandbox', promo:promo && (restantes === null ? promo : { ...promo, restantes }),
          buenfin:buenFinDe(env, tienda),
          cupon_porcentaje:await porcentajeCupon(env),
          whatsapp_codigo:codigoWhatsappListo(env) });
      }
      if (pathname === '/api/vales/buscar' && request.method === 'POST')
        return await buscarVale(request, env);
      const valeVenta = /^\/api\/ventas\/([^/]+)\/vale$/.exec(pathname);
      if (valeVenta && request.method === 'POST') return await reimprimirVale(env, valeVenta[1]);

      if (pathname === '/api/socios/codigo' && request.method === 'POST')
        return await buscarPorCodigo(request, env);
      // #1150: bienvenida automática por WhatsApp del socio que esta sesión acaba de registrar.
      if (pathname === '/api/socios/bienvenida') {
        if (request.method === 'GET') return configBienvenida(env);
        if (request.method === 'POST') return await mandarBienvenida(request, env, correo);
        return json({ error: 'Metodo no permitido.' }, 405);
      }
      // #1137: código para gastar mandado al WhatsApp del socio; la cajera teclea los 6 dígitos que le dicen.
      if (pathname === '/api/socios/whatsapp' && request.method === 'POST')
        return await mandarCodigoWhatsapp(request, env, correo, tienda);
      if (pathname === '/api/socios/whatsapp/verificar' && request.method === 'POST')
        return await verificarCodigoWhatsapp(request, env);
      if (pathname === '/api/socios/legal' && request.method === 'GET')
        return json({ disponible:basesListas(env), bases:env.PORTAL_BASES_TEXTO || '', aviso:env.PORTAL_AVISO_TEXTO || '',
          referidos:referidosEnCaja(env) });   // #1265: con referidos cerrados el alta no ofrece el campo

      if (pathname === '/api/cortes') {
        if (request.method === 'POST') return await registrarCorte(request, env, correo, tienda);
        if (request.method === 'GET') return await ultimoCorte(url, env, correo, tienda);
        return json({ error: 'Metodo no permitido.' }, 405);
      }
      if (pathname === '/api/retiros' && request.method === 'POST') {
        return await registrarRetiro(request, env, correo, tienda);
      }
      if (pathname === '/api/terminal') return await rutaTerminal(request, env, correo);   // solo gerencia (cuentas.ts)
      if (pathname === '/api/gastos' || pathname.startsWith('/api/gastos/')) {
        return await rutaGastos(request, env, url, correo, tienda);
      }
      if (pathname === '/api/dinero' || pathname.startsWith('/api/dinero/')) return await rutaDinero(request, env, url, correo);   // solo gerencia (cuentas.ts)
      if (pathname === '/api/nomina' || pathname.startsWith('/api/nomina/')) {
        return await rutaNomina(request, env, url, correo, tienda, !!usuario?.roles.includes('dueno'), usuario?.tienda ?? '');
      }

      if (pathname === '/api/cajon' && request.method === 'POST') {
        return await registrarAperturaCajon(request, env, correo, tienda);
      }

      // #819: la caja avisa de una venta cobrada sin red que el servidor rechazó; listarla y resolverla es del dueño (permiso()).
      const rechazo = pathname.match(/^\/api\/ventas\/([^/]+)\/rechazo$/);
      if (rechazo && request.method === 'POST') return await reportarRechazo(rechazo[1], request, env, ctx, correo, tienda);
      if (pathname === '/api/ventas-rechazadas' && request.method === 'GET') return await listarRechazadas(env);
      // #832: lo vendido con la pieza «en la mano»; solo lectura y solo el dueño (permiso() por omisión).
      if (pathname === '/api/ventas-sin-existencia' && request.method === 'GET') return await listarEnMano(env);
      if (pathname === '/api/ventas-sin-etiqueta' && request.method === 'GET') return await listarSinEtiqueta(env);   // #947: igual, solo gerencia
      const resolverRechazo = pathname.match(/^\/api\/ventas-rechazadas\/([^/]+)\/resolver$/);
      if (resolverRechazo && request.method === 'POST') return await resolverRechazada(resolverRechazo[1], request, env, correo);

      // #832: si lo que regresa una cancelación o devolución se vendió después «en la mano», el dueño lo sabe (no cambia ninguna existencia).
      const conAvisoReverso = async (r: Response, ventaId: string, que: string, lineaId?: number) => {
        const c = r.ok ? await r.clone().json().catch(() => null) as Record<string, unknown> | null : null;
        if (c && !c.ya_estaba && !c.duplicada && !c.pendiente) ctx.waitUntil(avisarReverso(env, request, ventaId, que, lineaId));
        return r;
      };
      const cancelacion = pathname.match(/^\/api\/ventas\/([^/]+)\/cancelar$/);
      if (cancelacion && request.method === 'POST') {
        return await conAvisoReverso(await cancelarVenta(cancelacion[1], request, env, correo, tienda, ctx), cancelacion[1], 'Cancelación de una venta');
      }
      // #831: corregir efectivo/tarjeta/transferencia de un ticket que no ha entrado a un corte; la regla de rol es la de /api/ventas/... (permiso()).
      const correccionPago = pathname.match(/^\/api\/ventas\/([^/]+)\/corregir-pago$/);
      if (correccionPago && request.method === 'POST') return await corregirFormaPago(correccionPago[1], request, env, ctx, correo, tienda);
      const cancelacionPieza = pathname.match(/^\/api\/ventas\/([^/]+)\/lineas\/(\d+)\/cancelar$/);
      if (cancelacionPieza && request.method === 'POST') {
        return await conAvisoReverso(await cancelarPieza(cancelacionPieza[1], Number(cancelacionPieza[2]), request, env, correo, tienda, ctx), cancelacionPieza[1],
          'Devolución de una pieza', Number(cancelacionPieza[2]));
      }
      // #837: las devoluciones de dinero que esta caja pidio al dueño (pendientes y de las ultimas 24 h) y retirar la propia; antes de /api/ventas/:id.
      if (pathname === '/api/ventas/devoluciones-pedidas' && request.method === 'GET')
        return await listarSolicitudes(env, correo, await cajaDe(env, correo, url.searchParams.get('caja'), tienda).catch(() => ''), url.searchParams.get('cancelaciones') === '1',
          url.searchParams.get('cupones') === '1');
      const retiro = pathname.match(/^\/api\/ventas\/([^/]+)\/retirar-solicitud$/);
      if (retiro && request.method === 'POST') return await retirarSolicitud(retiro[1], request, env, correo);
      // Cupones en lugar de devolver dinero (Issue #330).
      const cupon = pathname.match(/^\/api\/ventas\/([^/]+)\/cupon(?:\/([^/]+))?$/);
      if (cupon && request.method === 'POST') {
        return cupon[2] ? await reimprimirCupon(cupon[1], cupon[2], env) : await conAvisoReverso(await devolverEnCupon(cupon[1], request, env, correo, tienda, ctx), cupon[1], 'Devolución en cupón');
      }
      if (pathname === '/api/cupones' && request.method === 'POST') return await emitirCuponManual(request, env, correo, tienda, ctx);
      const retiroCupon = pathname.match(/^\/api\/cupones\/([^/]+)\/retirar$/);   // #1241
      if (retiroCupon && request.method === 'POST') return await retirar(null, retiroCupon[1], env, correo);
      const ticket = pathname.match(/^\/api\/ventas\/([^/]+)$/);
      if (ticket && request.method === 'GET') {
        return await detalleVenta(ticket[1], env, url.searchParams.get('imprimir') === '1',
          { tienda, dueno: !!(await leerUsuario(env, correo))?.roles.includes('dueno'), caja: await cajaDe(env, correo, url.searchParams.get('caja'), tienda).catch(() => '') });
      }

      if (pathname === '/api/tablero') return await rutaTablero(request, env, ctx);

      if (pathname === '/api/reportes') {
        return await reportes(url, env);
      }
      if (pathname === '/api/reportes/dolarones' && request.method === 'GET') return await reporteDolarones(url, env);
      if (pathname === '/api/reportes/resumen' && request.method === 'GET') return await reporteResumen(url, env);
      if (pathname === '/api/reportes/dia' && request.method === 'GET') return await reporteDia(url, env);
      if (pathname === '/api/reportes/inventario' && request.method === 'GET') return await reporteInventario(url, env);
      if (pathname === '/api/reportes/frias' && request.method === 'GET') return await reporteFrias(url, env);   // CRE-02 (#1161): piezas frías por tienda
      if (pathname === '/api/reportes/ventas' && request.method === 'GET') return await reporteVentas(url, env);
      if (pathname === '/api/reportes/clientes' && request.method === 'GET') return await reporteClientes(url, env);
      if (pathname === '/api/reportes/finanzas' && request.method === 'GET') return await reporteFinanzas(url, env);
      if (pathname === '/api/reportes/equipo' && request.method === 'GET') return await reporteEquipo(url, env);
      if (pathname === '/api/reportes/equipo/tarjeta' && request.method === 'GET') return await tarjetaEquipo(url, env);
      if (pathname === '/api/reportes/equipo/bono' && request.method === 'POST') return await registrarBonoSemana(request, env, correo);
      if (pathname === '/api/reportes/capturas' && request.method === 'GET') return await reporteCapturas(url, env);
      if (pathname === '/api/reportes/control' && request.method === 'GET') return await reporteControl(url, env);
      if (pathname === '/api/reportes/tickets') {
        return await ticketsDelRango(url, env);
      }
      if (pathname === '/api/reportes/tickets.csv') {
        return await exportarTicketsCsv(url, env);
      }
      if (pathname === '/api/reportes/ventas.csv') {
        return await exportarVentasCsv(env);
      }
      if (pathname === '/api/reportes/inventario.csv') {
        return await exportarInventarioCsv(env);
      }

      if (pathname === '/api/etiquetas/pendientes' && request.method === 'GET') {
        return await listarEtiquetasPendientes(env, propietarioDe(await leerUsuario(env, correo)));
      }
      if (pathname === '/api/etiquetas/deudas' && ['GET', 'POST', 'DELETE'].includes(request.method)) {
        return await deudasEtiquetas(request, env, url, propietarioDe(await leerUsuario(env, correo)));
      }
      // #1260: la lista de etiquetas de una sucursal. La tienda sale de la cuenta, nunca de la petición.
      if (pathname === '/api/etiquetas-tienda' && ['GET', 'POST', 'DELETE'].includes(request.method)) {
        if (!esSucursal(tienda)) return json({ error: 'Esta lista es de las sucursales. En Soledad las etiquetas se imprimen en Etiquetas.' }, 409);
        return await deudasEtiquetas(request, env, url, propietarioDe(usuario), tienda);
      }
      if (pathname === '/api/etiquetas' && request.method === 'POST') {
        return await prepararEtiquetas(request, env, propietarioDe(await leerUsuario(env, correo)), correo, !!env.HOST_VENDEDOR && url.hostname === env.HOST_VENDEDOR);
      }
      if (pathname === '/api/etiquetas/enviadas' && request.method === 'POST') {
        return await reclamarEtiquetas(request, env, propietarioDe(await leerUsuario(env, correo)), !!env.HOST_VENDEDOR && url.hostname === env.HOST_VENDEDOR);
      }
      if (pathname === '/api/etiquetas/enviadas' && request.method === 'DELETE') {
        return await soltarEtiquetas(request, env, propietarioDe(await leerUsuario(env, correo)));
      }

      if (pathname === '/api/borradores/manual' && request.method === 'POST') {
        return await capturarManual(request, env, correo);
      }
      if (pathname === '/api/borradores/upc' && request.method === 'POST') {
        return await capturarPorUpc(request, env, correo, ctx);
      }
      if (pathname === '/api/borradores/upc/buscar' && request.method === 'POST') return await capturarDesconocido(request, env, ctx, correo);
      if (pathname === '/api/borradores/upc/manual' && ['POST', 'PATCH'].includes(request.method)) return await capturarManualEscaner(request, env, correo);
      const desconocida = pathname.match(/^\/api\/borradores\/upc\/([^/]+)$/);
      if (desconocida && request.method === 'GET') return await estadoDesconocido(desconocida[1], env, correo);
      const upcBuscado = pathname.match(/^\/api\/manifiesto\/([^/]+)$/);
      if (upcBuscado && request.method === 'GET') {
        return await buscarEnManifiesto(decodeURIComponent(upcBuscado[1]), env);
      }

      const pieza = pathname.match(/^\/api\/borradores\/([^/]+)$/);
      if (pieza) {
        if (request.method === 'PATCH') {
          const editor = await leerUsuario(env, correo);
          return await corregirBorrador(pieza[1], await request.json(), env, editor, undefined, undefined, editor?.roles.includes('dueno') ? correo : undefined, undefined, { ctx, correo });
        }
        if (request.method === 'DELETE') {
          return await descartarBorrador(pieza[1], env, propietarioDe(await leerUsuario(env, correo)), correo);
        }
        return json({ error: 'Metodo no permitido.' }, 405);
      }

      const correccion = pathname.match(CORRECCION_CAPTURA);
      if (correccion?.[2] === 'revision') return await revisarCaptura(correccion[1], request, env, correo);
      if (correccion && request.method === 'PATCH') {
        return await corregirCaptura(correccion[1], correccion[2], request, env, correo, false, ctx);
      }

      if (fusion && request.method === 'POST') {
        return await fusionarBorrador(fusion[1], request, env, propietarioDe(await leerUsuario(env, correo)), correo);
      }

      // Reintento manual, y la via para la prueba comparativa: ?modelo=gemini
      const reintento = pathname.match(/^\/api\/borradores\/([^/]+)\/analizar$/);
      if (reintento && request.method === 'POST') {
        if (!UUID.test(reintento[1])) {
          return json({ error: 'Identificador invalido.' }, 400);
        }
        const modelo = modeloPedido(url, env);
        // Reintento explícito: vuelve a abrir el análisis, a diferencia de una respuesta tardía (#399).
        // Una pieza `listo` no se reabre (#479): el análisis solo sugiere y, si cambia el precio, pide aprobación al dueño.
        await env.DB.prepare("update productos set estado_analisis = 'pendiente', modificado_por = ? where id = ? and upc is not null and estado_analisis not in ('descartado', 'listo')")
          .bind(correo, reintento[1]).run();
        const lista = (await env.DB.prepare('select estado_analisis from productos where id = ?').bind(reintento[1]).first<{ estado_analisis: string }>())?.estado_analisis === 'listo';
        ctx.waitUntil(analizarBorrador(reintento[1], env, modelo, busquedaPedida(url), correo));
        return json(lista ? { id: reintento[1], modelo, estado_analisis: 'listo', sugerencia: true, mensaje: 'Sugerencia enviada para aprobación' }
          : { id: reintento[1], modelo, estado_analisis: 'pendiente' }, 202);
      }

      // Issue #281: errores de JavaScript de la caja, al mismo log que los del servidor.
      if (pathname === '/api/errores' && request.method === 'POST') {
        const cuerpo = await request.json().catch(() => ({})) as Record<string, unknown>;
        const campo = (valor: unknown, max: number) => String(valor ?? '').slice(0, max);
        console.error(JSON.stringify({ mensaje: 'error en el navegador', origen: campo(cuerpo.origen, 40),
          pantalla: campo(cuerpo.pantalla, 200), error: campo(cuerpo.error, 500), pila: campo(cuerpo.pila, 2000),
          caja: campo(cuerpo.caja, 40), correo: acceso }));
        return new Response(null, { status: 204 });
      }

      if (pathname.startsWith('/api/')) {
        return json({ error: 'Ruta no encontrada.' }, 404);
      }

      // Todo lo demas son las pantallas, servidas por el Worker para que el
      // filtro de arriba alcance tambien a los HTML.
      const sandbox = env.AMBIENTE === 'sandbox';
      // En el sandbox se pide siempre la pantalla completa: con un 304 el navegador usaría su copia, escrita con las marcas de un despliegue anterior (#821).
      let pantalla = await env.ASSETS.fetch(sandbox ? sinCondicion(request) : request);
      if (sandbox) {
        // #821: ninguna pantalla del sandbox alcanza la impresora, el cajón ni la etiquetera, aunque el navegador recuerde el permiso.
        pantalla = new Response(pantalla.body, pantalla);
        pantalla.headers.set('permissions-policy', 'usb=(), serial=(), bluetooth=(), hid=()');
      }
      if (/^\/marketplace(?:\.html)?\/?$/.test(pathname)) {
        pantalla = new Response(pantalla.body, pantalla);
        pantalla.headers.set('cache-control', 'no-store');
      }
      // Los precios llegan del servidor; solo sandbox lleva la franja de pruebas.
      if (pantalla.headers.get('content-type')?.includes('text/html')
          && (sandbox || (capturaRopaDisponible(env) && /^\/captura(?:\.html)?\/?$/.test(pathname)))) {
        const enCaja = RUTA_CAJA.test(pathname);
        const cambios = new HTMLRewriter();
        if (sandbox) {
          cambios.on('html', { element: (e) => { e.setAttribute('data-ambiente', 'sandbox'); } });   // lo lee enPractica() en impresora.js
          if (enCaja) cambios.on('head > title', { element: (e) => { e.prepend('PRÁCTICA · '); } });
        }
        return sinMarcoAjeno(cambios
          .on('body', { element: (e) => {
            e.setAttribute('data-precios-ropa', JSON.stringify(PRECIOS_ROPA));
            if (sandbox) e.prepend(enCaja ? FRANJA_PRACTICA : FRANJA_SANDBOX, { html: true });
          } })
          .transform(pantalla));
      }
      return sinMarcoAjeno(pantalla);
    } catch (error) {
      if (error instanceof CajaAjena || error instanceof RangoInvalido) return json({ error: error.message }, 400);
      // El segmento secreto de /api/ml|mp/notificaciones/<secreto> y la clave del ticket del cliente (/pedido/<clave>, /api/en-linea/ticket/<clave>) no van al log.
      console.error(JSON.stringify({ mensaje: 'fallo en la peticion', pathname: pathname.replace(/^(\/api\/m[lp]\/notificaciones\/).+/, '$1<secreto>')
        .replace(/^(\/pedido\/|\/api\/en-linea\/ticket\/).+/, '$1<clave>'), error: String(error),
        pila: error instanceof Error ? error.stack?.slice(0, 2000) : undefined }));
      return json({ error: 'Error interno. Intenta de nuevo.' }, 500);
    }
  },

  // Cron de wrangler.jsonc, cada 15 min: ordenes de Mercado Libre perdidas y
  // conciliacion de existencias. Sin cuenta conectada no hace nada.
  /** Búsquedas por código (#406) o precio (#1067): en paralelo, cada una con su reintento. */
  async queue(lote, env): Promise<void> {
    env = await aplicarOverridesEnv(env);
    await Promise.all(lote.messages.map(async (mensaje) => {
      try {
        const ultimo = mensaje.attempts >= 2;
        if ('tipo' in mensaje.body && mensaje.body.tipo === 'precio') {
          await buscarPrecioPieza(mensaje.body, env, ultimo);
        } else {
          await identificarPieza(mensaje.body.id, (mensaje.body as BusquedaUpc).upc, env, ultimo);
        }
        mensaje.ack();
      } catch {
        mensaje.retry();
      }
    }));
  },

  async scheduled(evento, env, ctx): Promise<void> {
    env = await aplicarOverridesEnv(env);
    // #1161: cada tarea con su propio catch y su log en JSON: una que falla no se lleva a las demás ni sale sin `mensaje`.
    const fallo = (mensaje: string) => (error: unknown) => console.error(JSON.stringify({ mensaje, error: String(error).slice(0, 200) }));
    ctx.waitUntil(sincronizar(env).catch(fallo('sincronización de Mercado Libre fallida')));
    // Apartados cuyo plazo llego: vuelven a la venta (Issue #269). Aparte, para que uno no frene al otro.
    ctx.waitUntil(vencerPedidos(env).catch(fallo('vencimiento de pedidos fallido')));
    // #1253: «ya está listo» y recordatorio antes de vencer, por WhatsApp (solo gratis, dentro de la ventana de 24 h).
    ctx.waitUntil(avisarApartados(env, new Date(evento.scheduledTime ?? Date.now())).catch(fallo('avisos a clientes fallidos')));
    // #1154: pagos reportados por WhatsApp que el script de Banxico no alcanzó a verificar: pasan a revisión de la tienda. No lanza.
    ctx.waitUntil(vencerVerificaciones(env));
    // #1118: reembolsos del pago en línea que quedaron pendientes (R13). Aparte; `ejecutarReembolsos` no lanza.
    if (mpActivo(env)) ctx.waitUntil(ejecutarReembolsos(env));
    // #1118: pagos en línea con todas sus piezas separadas que no se aplicaron al separar (una falla). Aparte; `aplicarPendientes` no lanza.
    if (mpActivo(env)) ctx.waitUntil(aplicarPendientes(env, ctx));
    // #1118 (R12): pedidos pagados en línea que a los 7 días siguen sin recogerse: un push a gerencia y nada más. Aparte; `avisarNoRecogidos` no lanza.
    if (mpActivo(env)) ctx.waitUntil(avisarNoRecogidos(env));
    // #1118 (R3): pagos aprobados en Mercado Pago que ni la notificación ni el regreso del cliente registraron. Aparte; `buscarPagosPerdidos` no lanza.
    if (mpActivo(env)) ctx.waitUntil(buscarPagosPerdidos(env, ctx));
    ctx.waitUntil(procesarColaRopa(env).catch(fallo('cola de ropa fallida')));
    ctx.waitUntil(procesarDescripciones(env).catch(fallo('descripciones fallidas')));
    ctx.waitUntil(procesarColaParaQuien(env).catch(fallo('cola de para quién fallida')));
    // En orden, pero un paso que falla no se salta los siguientes (#1161).
    ctx.waitUntil((async () => {
      await procesarRecortes(env).catch(fallo('recortes fallidos'));
      await revisarRecortes(env).catch(fallo('revisión de recortes fallida'));
      await ajustarRecortesViejos(env).catch(fallo('ajuste de recortes viejos fallido'));
    })());
    // #888: portadas con IA (apagado por omisión). Aparte de los recortes: tarda más y un fallo no frena al otro.
    ctx.waitUntil(procesarPortadas(env).catch((error) => console.error(JSON.stringify({ mensaje: 'portadas fallidas', error: String(error).slice(0, 200) }))));
    // #718: UPCitemdb va después, para no competir con el relleno de las referencias de Target.
    ctx.waitUntil(procesarRellenoImagenes(env).then(() => procesarRellenoUpcitemdb(env)).catch((error) => console.error(JSON.stringify({ mensaje: 'relleno de imágenes fallido', error: String(error).slice(0, 200) }))));
    // #513: imagen oficial primero (apagado por omisión). Aparte: puede descargar de Target y un fallo no frena al relleno.
    ctx.waitUntil(procesarFotosOficiales(env).catch(fallo('fotos oficiales fallidas')));
    // Piezas que se quedaron en `pendiente` y fotos/recortes de R2 sin pieza (#481).
    ctx.waitUntil(rescatarPendientes(env).catch((error) => console.error(JSON.stringify({ mensaje: 'rescate de pendientes fallido', error: String(error).slice(0, 200) }))));
    // Logros de las empleadas (#752): una vez al dia, 03:00 de la tienda. Idempotente.
    if (esCorridaDiaria(evento.scheduledTime ?? Date.now())) {
      // #816: antes, el reloj de nómina cierra los días pendientes hasta ayer (apagado sin `nomina_reloj_desde`): la racha lee los días trabajados. Si falla, los logros siguen.
      ctx.waitUntil(cerrarDias(env, evento.scheduledTime ?? Date.now()).catch(fallo('cierre de nómina fallido'))
        .then(() => otorgarLogros(env, evento.scheduledTime ?? Date.now())).catch((error) => console.error(JSON.stringify({ mensaje: 'logros de retos fallidos', error: String(error).slice(0, 200) }))));
      // #1045: contactos de WhatsApp con último mensaje de hace más de 12 meses.
      ctx.waitUntil(limpiarContactos(env.DB).catch((error) => console.error(JSON.stringify({ mensaje: 'limpieza de contactos fallida', error: String(error).slice(0, 200) }))));
      // #1114: mensajes internos del chat de más de 30 días.
      ctx.waitUntil(limpiarChat(env.DB).catch((error) => console.error(JSON.stringify({ mensaje: 'limpieza del chat fallida', error: String(error).slice(0, 200) }))));
    }
    // #1275: copia semanal de la base (se revisa a diario a las 04:00 de la tienda). Sola avisa si falla.
    if (esHoraDeRespaldo(evento.scheduledTime ?? Date.now())) {
      ctx.waitUntil(respaldar(env, evento.scheduledTime ?? Date.now()).catch(fallo('respaldo semanal fallido')));
    }
    if (esCorridaSemanal(evento.scheduledTime ?? Date.now())) {
      ctx.waitUntil(reportarHuerfanosR2(env).catch((error) => console.error(JSON.stringify({ mensaje: 'reporte de huerfanos fallido', error: String(error).slice(0, 200) }))));
    }
  },
} satisfies ExportedHandler<Env, BusquedaCola>;
