// node --test src/nomina-calendario.test.ts
// #816: la vista Calendario de /nomina: su lectura (GET /api/nomina/calendario) contra la base completa y el HTML que arma. Personas e importes sintéticos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tienda, DUENO } from './prueba-d1.ts';
import { anotarDia, cerrarDias } from './nomina-reloj.ts';
import { calendarioNomina } from './nomina-calendario.ts';
import {
  mesValido, nombreMes, moverMes, rangoDelMes, mesDeSemana, semanaDelMes, textoSemana, gruposDe, cobertura, tablaMes, tablaSemana, leyenda,
  textoReloj, textoReglas, textoFestivos, diasDe, opcionesDe, efectoDe, efectoHtml, avisoDelDia, hojaHtml,
} from '../public/nomina-calendario.js';
import { MARCAS } from '../public/nomina-reglas.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const PAGO = 10_000;
/** 03:00 de la tienda de ese día. Noviembre de 2026 empieza en domingo y su lunes 16 es festivo. */
const corrida = (dia: string) => Date.parse(`${dia}T09:00:00Z`);

type T = ReturnType<typeof tienda>;
const poner = (t: T, clave: string, valor: string) =>
  t.db.prepare('insert into config (clave, valor) values (?, ?) on conflict (clave) do update set valor = excluded.valor').run(clave, valor);
function persona(t: T, id: string, mas: { nombre?: string; dias?: number[]; tienda?: string; correo?: string; ingreso?: string } = {}) {
  t.db.prepare(`insert into empleados (id, nombre, periodo, pago_dia, dias, pin_hash, creado_en, fecha_ingreso, tienda, correo) values (?, ?, 'quincenal', ?, ?, 'x:y', '2026-01-05T15:00:00.000Z', ?, ?, ?)`)
    .run(id, mas.nombre ?? `Persona ${id[0]}`, PAGO, JSON.stringify(mas.dias ?? [1, 2, 3, 4, 5, 6]), mas.ingreso ?? '', mas.tienda ?? '', mas.correo ?? '');
}
const cuenta = (t: T, correo: string, rol: string, suTienda = '') =>
  t.db.prepare(`insert into usuarios (correo, nombre, roles, activo, tienda, creado_en, actualizado_en) values (?, 'Cuenta de prueba', ?, 1, ?, '', '')`).run(correo, rol, suTienda);
const leer = async (t: T, desde: string, hasta: string, ahora = corrida('2026-11-20')) => {
  const r = await calendarioNomina(new URL(`https://caja.prueba/api/nomina/calendario?desde=${desde}&hasta=${hasta}`), t.env, ahora);
  return { status: r.status, cuerpo: await r.json() as Record<string, any> };
};
const anotar = async (t: T, fecha: string, marca: string, nota = '', ahora = corrida('2026-11-20')) => {
  const r = await anotarDia(new Request('https://caja.prueba/', { method: 'PUT', body: JSON.stringify({ empleado_id: A, fecha, marca, nota }) }), t.env, DUENO, ahora);
  assert.equal(r.status, 200);
  return await r.json() as Record<string, any>;
};
const marcas = (d: Record<string, any>, id = A) => Object.fromEntries(Object.entries(d.personas.find((p: any) => p.id === id).dias).map(([f, v]: any) => [f, v.marca]));

/* ---------- la lectura ---------- */

test('el calendario entra con el permiso de /nomina: gerencia y auxiliar sí, cajero no', async () => {
  const t = tienda();
  persona(t, A);
  cuenta(t, 'aux@prueba.mx', 'auxiliar'); cuenta(t, 'caja@prueba.mx', 'cajero');
  const ruta = '/api/nomina/calendario?desde=2026-11-01&hasta=2026-11-30';
  for (const [correo, status] of [[DUENO, 200], ['aux@prueba.mx', 200], ['caja@prueba.mx', 403]] as const) {
    (t.env as { DEV_USUARIO?: string }).DEV_USUARIO = correo;
    assert.equal((await t.pedir(ruta)).status, status, correo);
  }
});

test('rechaza fechas que no existen, al revés o de más de 62 días', async () => {
  const t = tienda();
  for (const [desde, hasta] of [['', ''], ['2026-02-31', '2026-03-02'], ['2026-11-30', '2026-11-01'], ['2026-11-01', '2027-01-02'], ['2026-11-01', 'x']]) {
    assert.equal((await leer(t, desde, hasta)).status, 400, `${desde} a ${hasta}`);
  }
  assert.equal((await leer(t, '2026-11-01', '2027-01-01')).status, 200);
});

test('con el reloj apagado enseña lo normal y lo anotado, sin nada cerrado y sin escribir', async () => {
  const t = tienda();
  persona(t, A);
  await anotar(t, '2026-11-10', 'vacaciones', 'Semana pedida');
  const sentencias: string[] = [], base = t.env.DB;
  t.env.DB = { ...base, prepare: (sql: string) => { sentencias.push(sql); return base.prepare(sql); } } as typeof base;
  const { cuerpo } = await leer(t, '2026-11-08', '2026-11-16');
  assert.ok(sentencias.every((s) => /^\s*select/i.test(s)), 'solo lee');
  assert.deepEqual(cuerpo.reloj, { desde: '', checador: false, ultimo: null });
  assert.deepEqual(cuerpo.reglas, { festivo: null, dominical: null, minimo: null });
  assert.deepEqual(cuerpo.festivos, { '2026-11-16': 'Día de la Revolución' });
  assert.deepEqual(marcas(cuerpo), {
    '2026-11-08': 'descanso', '2026-11-09': 'trabaja', '2026-11-10': 'vacaciones', '2026-11-11': 'trabaja', '2026-11-12': 'trabaja', '2026-11-13': 'trabaja',
    '2026-11-14': 'trabaja', '2026-11-15': 'descanso', '2026-11-16': 'festivo_trabajado',
  });
  const { dias } = cuerpo.personas[0];
  assert.ok(Object.values(dias).every((d: any) => d.cerrado === false && d.importe === 0));
  assert.deepEqual({ ...dias['2026-11-10'], cuando: '' }, { marca: 'vacaciones', asignado: true, cerrado: false, importe: 0, pago_dia: PAGO, anotada: 'vacaciones', nota: 'Semana pedida', por: 'Isaac', cuando: '' });
  assert.equal(dias['2026-11-09'].anotada, undefined);
});

test('un día cerrado conserva su pago y sus días de entonces, y una corrección a mano se lee como quedó', async () => {
  const t = tienda();
  persona(t, A);
  poner(t, 'nomina_reloj_desde', '2026-11-02');
  await cerrarDias(t.env, corrida('2026-11-07'));   // cierra del lunes 2 al viernes 6
  t.db.prepare('update empleados set pago_dia = ?, dias = ? where id = ?').run(20_000, '[0]', A);
  const quitado = await t.pedir('/api/nomina/movimientos', { id: '44444444-4444-4444-8444-444444444444', empleado_id: A, tipo: 'ajuste', fecha: '2026-11-04', importe: PAGO, nota: '' });
  assert.ok(quitado.status < 300, JSON.stringify(quitado.cuerpo));
  const { cuerpo } = await leer(t, '2026-11-02', '2026-11-08', corrida('2026-11-07'));
  assert.equal(cuerpo.reloj.ultimo, '2026-11-06');
  const { dias } = cuerpo.personas[0];
  assert.deepEqual(dias['2026-11-03'], { marca: 'trabaja', asignado: true, cerrado: true, importe: PAGO, pago_dia: PAGO });
  assert.equal(dias['2026-11-04'].marca, 'falta');
  assert.equal(dias['2026-11-07'].cerrado, false);
  assert.equal(dias['2026-11-07'].marca, 'descanso');   // sus días de ahora: solo domingo
  assert.equal(dias['2026-11-08'].pago_dia, 20_000);
});

test('con el checador encendido un día pasado sin entrada es falta; hoy y lo que viene no', async () => {
  const t = tienda();
  persona(t, A);
  t.db.prepare('update nomina_config set checador_activo = 1 where id = 1').run();
  const { cuerpo } = await leer(t, '2026-11-18', '2026-11-21', corrida('2026-11-20'));
  assert.deepEqual(marcas(cuerpo), { '2026-11-18': 'falta', '2026-11-19': 'falta', '2026-11-20': 'trabaja', '2026-11-21': 'trabaja' });
});

test('la tienda sale de la persona, luego de su cuenta y si no queda vacía; antes de su ingreso no hay celdas; la baja sin cierres no sale', async () => {
  const t = tienda();
  cuenta(t, 'sin@prueba.mx', 'cajero'); cuenta(t, 'salk@prueba.mx', 'cajero', 'salk');
  persona(t, A, { tienda: 'romero', correo: 'salk@prueba.mx', ingreso: '2026-11-04' });
  persona(t, B, { correo: 'sin@prueba.mx' });
  persona(t, C, { dias: [] });
  const antes = (await leer(t, '2026-11-02', '2026-11-05')).cuerpo;
  assert.deepEqual(antes.personas.map((p: any) => [p.id, p.tienda, p.sin_dias]), [[A, 'romero', false], [B, 'soledad', false], [C, '', true]]);
  assert.deepEqual(Object.keys(antes.personas[0].dias), ['2026-11-04', '2026-11-05']);
  t.db.prepare('update empleados set activo = 0 where id = ?').run(B);
  assert.deepEqual((await leer(t, '2026-11-02', '2026-11-05')).cuerpo.personas.map((p: any) => p.id), [A, C]);
});

/* ---------- fechas de la vista ---------- */

test('mes y semana: rango de semanas completas, a qué mes pertenece una semana y con cuál abre un mes', () => {
  assert.deepEqual(rangoDelMes('2026-11'), { desde: '2026-10-26', hasta: '2026-12-06' });   // 42 días: el caso más largo
  assert.deepEqual(rangoDelMes('2027-02'), { desde: '2027-02-01', hasta: '2027-02-28' });
  assert.equal(mesDeSemana('2026-10-26'), '2026-10');
  assert.equal(mesDeSemana('2026-11-30'), '2026-12');
  assert.equal(semanaDelMes('2026-11', '2026-11-18'), '2026-11-16');
  assert.equal(semanaDelMes('2026-11', '2026-11-01'), '2026-10-26', 'el domingo 1 abre con su propia semana');
  assert.equal(semanaDelMes('2026-12', '2026-11-18'), '2026-11-30');
  for (let i = 0; i < 48; i++) {   // toda semana a la que se llega cae dentro de lo que se pide para su mes
    const mes = moverMes('2025-01', i), { desde, hasta } = rangoDelMes(mes), lunes = semanaDelMes(mes, '2020-01-01');
    assert.ok(lunes >= desde && lunes <= hasta && mesDeSemana(lunes) === mes, mes);
  }
  assert.equal(moverMes('2026-12', 1), '2027-01');
  assert.equal(moverMes('2026-01', -1), '2025-12');
  assert.equal(nombreMes('2026-11'), 'noviembre de 2026');
  assert.equal(textoSemana('2026-11-09'), 'Del 9 al 15 de noviembre');
  assert.equal(textoSemana('2026-11-30'), 'Del 30 de noviembre al 6 de diciembre');
  for (const [v, ok] of [['2026-11', true], ['2026-13', false], ['', false], [null, false], ['2026-11-01', false]] as const) assert.equal(mesValido(v), ok);
});

/* ---------- el HTML ---------- */

async function ejemplo() {
  const t = tienda();
  persona(t, A, { nombre: 'Ana <b>', tienda: 'soledad' });
  persona(t, B, { nombre: 'Beto', tienda: 'soledad' });
  persona(t, C, { nombre: 'Caro', tienda: 'salk' });
  poner(t, 'nomina_reloj_desde', '2026-11-02');
  await cerrarDias(t.env, corrida('2026-11-20'));
  await anotar(t, '2026-11-24', 'falta');
  return { t, datos: (await leer(t, '2026-10-26', '2026-12-06')).cuerpo as any };
}
const TODO = { tienda: '', persona: '' };
const cuantas = (html: string, patron: RegExp) => (html.match(patron) ?? []).length;

test('mes y semana: una celda por persona y día, con nombre completo para lector de pantalla y sin HTML ajeno', async () => {
  const { datos } = await ejemplo();
  const mes = tablaMes(datos, TODO, '2026-11'), sem = tablaSemana(datos, TODO, '2026-11-23');
  assert.equal(cuantas(mes, /data-celda=/g), 90);
  assert.equal(cuantas(sem, /data-celda=/g), 21);
  for (const html of [mes, sem]) {
    assert.doesNotMatch(html, /Ana <b>/);
    assert.match(html, /Ana &lt;b&gt;, martes, 24 de noviembre de 2026: Falta, anotado a mano, sin cerrar/);
    assert.match(html, new RegExp(`class="c m-falta abi anot" data-celda="${A}\\|2026-11-24"`));
  }
  assert.match(mes, new RegExp(`class="c m-trabaja cer" data-celda="${A}\\|2026-11-19"`));
  assert.equal(cuantas(mes, /class="dia[^"]*\bhoy\b/g), 1);
  assert.match(mes, /festivo oficial: Día de la Revolución/);
  assert.match(tablaMes(datos, { tienda: '', persona: 'nadie' }, '2026-11'), /Nadie coincide/);
});

test('el filtro enseña a quien se pidió, y la cobertura sigue contando a toda la tienda', async () => {
  const { datos } = await ejemplo();
  assert.deepEqual(gruposDe(datos, TODO).map((g: any) => [g.clave, g.personas.length]), [['soledad', 2], ['salk', 1]]);
  assert.deepEqual(gruposDe(datos, { tienda: 'salk', persona: '' }).map((g: any) => g.clave), ['salk']);
  assert.equal(cobertura(datos, 'soledad', '2026-11-23'), 2);
  assert.equal(cobertura(datos, 'soledad', '2026-11-24'), 1);   // una falta
  assert.equal(cobertura(datos, 'soledad', '2026-11-22'), 0);   // domingo
  assert.equal(cobertura(datos, 'soledad', '2026-11-16'), 2);   // festivo trabajado
  assert.match(tablaSemana(datos, { tienda: '', persona: A }, '2026-11-23'), /aria-label="2 personas trabajan el lunes, 23 de noviembre de 2026">2</);
});

test('la leyenda trae todas las marcas y cada una tiene su color en claro y oscuro', () => {
  const css = readFileSync('public/nomina-calendario.css', 'utf8'), html = leyenda();
  for (const [clave, m] of Object.entries(MARCAS)) {
    assert.ok(html.includes(`m-${clave}"`) && html.includes(m.nombre), clave);
    const regla = css.match(new RegExp(`\\.m-${clave} \\{([^}]*)\\}`));
    assert.ok(regla, `sin color: ${clave}`);
    for (const [, token] of regla[1].matchAll(/var\((--[\w-]+)\)/g)) assert.equal(css.split(`${token}:`).length - 1, 2, `${token} en claro y oscuro`);
  }
});

test('la hoja solo ofrece marcas que aplican, con la normal primero', async () => {
  const { datos } = await ejemplo();
  const { dias } = datos.personas[0];
  const de = (f: string) => opcionesDe(datos, f, dias[f]);
  assert.deepEqual(de('2026-11-24').marcas, ['trabaja', 'movido', 'vacaciones', 'con_goce', 'sin_goce', 'incapacidad', 'falta']);
  assert.deepEqual(de('2026-11-22').marcas, ['descanso', 'extra', 'incapacidad']);
  assert.equal(de('2026-11-16').normal, 'festivo_trabajado');
  assert.ok(!de('2026-11-16').marcas.includes('trabaja'));
  const hoja = hojaHtml(datos, datos.personas[0], '2026-11-24', () => 'hoy');
  assert.match(hoja, /value="falta" checked/);
  assert.match(hoja, /Lo aprobó Isaac/);
  assert.doesNotMatch(hoja, /Ana <b>/);
  assert.match(hojaHtml(datos, datos.personas[0], '2026-11-25', () => ''), /id="dia-nota" hidden/);   // lo normal no lleva nota
});

test('lo que la hoja anuncia antes de guardar es lo que el servidor escribe en el libro', async () => {
  const { t, datos } = await ejemplo();
  for (const marca of ['falta', 'vacaciones', 'sin_goce', 'trabaja', 'incapacidad']) {
    const { personas } = (await leer(t, '2026-11-18', '2026-11-18')).cuerpo;
    const anunciado = efectoDe(datos, '2026-11-18', personas[0].dias['2026-11-18'], marca).ajuste;
    assert.equal((await anotar(t, '2026-11-18', marca)).diferencia, anunciado, marca);
  }
  const { dias } = datos.personas[0];
  assert.equal(efectoDe(datos, '2026-11-24', dias['2026-11-24'], 'falta').ajuste, null, 'un día abierto no mueve el libro');
  assert.match(efectoHtml(datos, '2026-11-18', dias['2026-11-18'], 'falta'), /el libro recibe <b>.*100\.00/);
  assert.match(efectoHtml(datos, '2026-11-18', dias['2026-11-18'], 'vacaciones'), /no cambia/);
  assert.match(efectoHtml(datos, '2026-11-16', dias['2026-11-16'], 'festivo_trabajado'), /Falta confirmar cuánto se paga el festivo trabajado/);
});

test('lo que falta confirmar y el estado del reloj se dicen con palabras; sin faltantes no hay aviso', () => {
  assert.match(textoReloj({ desde: '', checador: false, ultimo: null }).texto, /no mueve dinero/);
  const encendido = textoReloj({ desde: '2026-11-02', checador: true, ultimo: '2026-11-19' });
  assert.match(encendido.chip, /desde el lun 2 nov/);
  assert.match(encendido.texto, /Cerrado hasta el jue 19 nov.*entradas reales/);
  assert.match(textoReglas({ festivo: null, dominical: null, minimo: null }), /festivo trabajado, la prima dominical y el salario mínimo del día\. No se aplican todavía/);
  assert.match(textoReglas({ festivo: 300, dominical: 2500, minimo: null }), /: el salario mínimo del día\. No se aplica todavía\.$/);
  assert.equal(textoReglas({ festivo: 300, dominical: 2500, minimo: 30_000 }), '');
  const datos = { hoy: '2026-11-20', reloj: { desde: '2026-11-02' }, festivos: { '2026-11-16': 'Día de la Revolución' } };
  assert.equal(textoFestivos(datos, diasDe('2026-11')), 'Festivo oficial: lun 16 nov, Día de la Revolución.');
  assert.equal(textoFestivos(datos, diasDe('2026-10')), '');
  assert.match(avisoDelDia(datos, '2026-11-01', { cerrado: false }).texto, /anterior al arranque/);
  assert.match(avisoDelDia(datos, '2026-11-25', { cerrado: false }).texto, /sin cerrar/);
  assert.match(avisoDelDia({ ...datos, reloj: { desde: '' } }, '2026-11-25', { cerrado: false }).texto, /apagado/);
});

/* ---------- la página ---------- */

test('/nomina conserva todo lo que hacía y cada vista del riel existe', () => {
  const html = readFileSync('public/nomina.html', 'utf8');
  const vistas = [...html.matchAll(/data-v="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(vistas, ['calendario', 'pagos', 'personas']);
  for (const v of vistas) { assert.match(html, new RegExp(`data-vista="${v}"`)); assert.match(html, new RegExp(`id="h-${v}" tabindex="-1"`)); }
  for (const tipo of ['pago', 'adelanto', 'devengo', 'ajuste', 'historial', 'editar', 'baja']) assert.match(html, new RegExp(`data-tipo="${tipo}"`));
  for (const campo of ['nombre', 'periodo', 'pago_dia', 'dias', 'hora_entrada', 'correo', 'telefono_socia', 'pin', 'fecha', 'importe', 'abono', 'bono', 'origen', 'pagado_con', 'caja', 'nota']) {
    assert.match(html.slice(html.indexOf('id="accion-form"')), new RegExp(`name="${campo}"`), campo);
  }
  for (const id of ['alta', 'checador-activo', 'config-bono', 'recibo']) assert.match(html, new RegExp(`id="${id}"`));
  // El recibo se imprime: fuera de las vistas (que se ocultan) y de las ventanas.
  assert.ok(html.indexOf('id="recibo"') > html.lastIndexOf('</dialog>') && html.indexOf('id="recibo"') > html.indexOf('</main>'));
});
