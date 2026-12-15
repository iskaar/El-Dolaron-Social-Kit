/**
 * Cajas de mayoreo (#1134): los tres tamaños con precio fijo y las reglas para publicar una. Lo usan el servidor (src/mayoreo.ts, que decide)
 * y la pantalla de /bultos (que muestra el medidor). Importes en centavos MXN enteros.
 *
 * El precio no depende de lo que traiga la caja: lo que se controla es que su valor a precio de tienda caiga en el rango del tamaño. El
 * ahorro más grande es en el tope del rango (más valor por el mismo precio) y no pasa del tope de descuento de la caja (src/mayoreo.test.ts).
 */
export const TAMANOS = {
  chica: { nombre: 'Caja chica', plural: 'cajas chicas', piezas: 30, valor_min: 300_000, valor_max: 330_000, precio: 195_000 },
  mediana: { nombre: 'Caja mediana', plural: 'cajas medianas', piezas: 60, valor_min: 600_000, valor_max: 660_000, precio: 360_000 },
  grande: { nombre: 'Caja grande', plural: 'cajas grandes', piezas: 100, valor_min: 1_000_000, valor_max: 1_100_000, precio: 550_000 },
};
/** Unidades del mismo producto que caben en una caja: más ya no es surtido. */
export const MAX_IGUALES = 3;
/** Cajas vivas (en armado o publicadas) por tamaño: lo que se retiene fuera de piso tiene límite. */
export const TOPE_POR_TAMANO = 2;
/** Días publicada a partir de los que la pantalla avisa que hay que regresarla a piso. Solo aviso: nada se mueve solo. */
export const DIAS_AVISO = 7;
/** Categoría que no entra: caduca y se vende por pieza. */
export const CATEGORIA_FUERA = 'despensa';
/**
 * Una pieza sin marca necesita un nombre de al menos estas palabras («pañales» o «lata chica» no le dicen al cliente qué compra).
 * Se cuentan los espacios, igual que la sentencia que publica (src/mayoreo.ts).
 */
export const PALABRAS_SIN_MARCA = 3;
export const dicePoco = (pieza) => !String(pieza.marca ?? '').trim() && String(pieza.nombre ?? '').trim().split(' ').length < PALABRAS_SIN_MARCA;
/** El sistema no guarda fechas de caducidad: quien publica revisa la caja y lo confirma. */
export const CONFIRMA_CADUCIDAD = 'Revisé la caja: ninguna pieza trae fecha de caducidad.';

export const esTamano = (valor) => typeof valor === 'string' && Object.hasOwn(TAMANOS, valor);

/** % entero que el cliente ahorra contra el valor en tienda, hacia abajo: nunca se anuncia de más. 0 si el precio no baja del valor. */
export const ahorroDe = (valor, precio) => (valor > precio && precio > 0 ? Math.floor(((valor - precio) * 100) / valor) : 0);

const pesos = (centavos) => `$${(centavos / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lista = (items) => (items.length > 5 ? `${items.slice(0, 5).join(', ')} y ${items.length - 5} más` : items.join(', '));

/**
 * Lo que le falta o le sobra a una caja para publicarse; vacío = lista. `lineas`: una por renglón del bulto, con `producto_id`, `codigo`,
 * `nombre`, `marca`, `cantidad`, `precio`, `categoria`, `estado_fisico`, `sin_foto` y `nombre_interno`. Cada texto dice exactamente qué corregir.
 */
export function faltasDe(tamano, lineas) {
  const t = TAMANOS[tamano];
  if (!t) return ['Tamaño de caja desconocido.'];
  const faltas = [];
  const piezas = lineas.reduce((n, l) => n + l.cantidad, 0);
  const valor = lineas.reduce((n, l) => n + l.cantidad * l.precio, 0);
  const cuantas = (n) => (n === 1 ? ' 1 pieza' : `n ${n} piezas`);   // «Falta 1 pieza» / «Faltan 2 piezas»
  if (piezas < t.piezas) faltas.push(`Falta${cuantas(t.piezas - piezas)}: lleva ${piezas} de ${t.piezas}.`);
  if (piezas > t.piezas) faltas.push(`Sobra${cuantas(piezas - t.piezas)}: lleva ${piezas} de ${t.piezas}.`);
  const rango = `va de ${pesos(t.valor_min)} a ${pesos(t.valor_max)}`;
  if (valor < t.valor_min) faltas.push(`Faltan ${pesos(t.valor_min - valor)} de valor en tienda: lleva ${pesos(valor)} y ${rango}.`);
  if (valor > t.valor_max) faltas.push(`Sobran ${pesos(valor - t.valor_max)} de valor en tienda: lleva ${pesos(valor)} y ${rango}.`);

  const porPieza = new Map();
  for (const l of lineas) porPieza.set(l.producto_id, { ...l, cantidad: (porPieza.get(l.producto_id)?.cantidad ?? 0) + l.cantidad });
  const unicas = [...porPieza.values()];
  const codigos = (filtro, texto = (l) => l.codigo) => unicas.filter(filtro).map(texto);
  const iguales = codigos((l) => l.cantidad > MAX_IGUALES, (l) => `${l.codigo} (lleva ${l.cantidad})`);
  if (iguales.length) faltas.push(`Máximo ${MAX_IGUALES} iguales por caja. Quita de: ${lista(iguales)}.`);
  const despensa = codigos((l) => l.categoria === CATEGORIA_FUERA);
  if (despensa.length) faltas.push(`La despensa no entra a una caja de mayoreo. Quita: ${lista(despensa)}.`);
  const caducadas = codigos((l) => l.estado_fisico === 'caducado');
  if (caducadas.length) faltas.push(`Hay piezas caducadas. Quita: ${lista(caducadas)}.`);
  const sinNombre = codigos((l) => !String(l.nombre ?? '').trim());
  if (sinNombre.length) faltas.push(`Hay piezas sin nombre: el manifiesto no diría qué son. Quita o corrige: ${lista(sinNombre)}.`);
  const sinPrecio = codigos((l) => !(l.precio > 0));
  if (sinPrecio.length) faltas.push(`Hay piezas sin precio. Quita o corrige: ${lista(sinPrecio)}.`);
  // Presentable como en el catálogo del sitio: la lista se publica con foto y con un nombre que el cliente entienda.
  const sinFoto = codigos((l) => !!l.sin_foto);
  if (sinFoto.length) faltas.push(`Hay piezas sin foto. Quita o tómales foto: ${lista(sinFoto)}.`);
  const dicenPoco = codigos((l) => String(l.nombre ?? '').trim() && (!!l.nombre_interno || dicePoco(l)));
  if (dicenPoco.length) faltas.push(`Hay piezas con un nombre que el cliente no entendería. Quita o ponles marca o un nombre más completo: ${lista(dicenPoco)}.`);
  return faltas;
}
