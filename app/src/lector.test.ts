import test from 'node:test';
import assert from 'node:assert/strict';
import { crearLector } from '../public/lector.js';

test('ráfagas ED-, dígitos y UPC consumen Enter sobre un botón; caja y edición se distinguen', () => {
  let ahora = 0, timer: Function | undefined, prevenidos = 0, detenidos = 0;
  const lecturas: any[] = [], caja = { value:'', closest() { return this; } };
  const lector = crearLector({ emitir:(d) => lecturas.push(d), caja, ahora:() => ahora,
    esperar:(fn) => { timer = fn; return 1; }, cancelar:() => { timer = undefined; } });
  const boton = { closest:() => null }, editor = { closest() { return this; } };
  const tecla = (key: string, target = boton) => { ahora += 15; lector.tecla({ key, target,
    preventDefault() { prevenidos++; }, stopImmediatePropagation() { detenidos++; } }); };
  for (const codigo of ['ED-002318', '2318', '012345678905']) { for (const c of codigo) tecla(c); tecla('Enter'); }
  assert.deepEqual(lecturas.map((l) => l.codigo), ['ED-002318','2318','012345678905']);
  assert.equal(prevenidos,3); assert.equal(detenidos,3);
  caja.value = 'Chamarra Levi’s'; tecla('Enter', caja);
  assert.equal(lecturas.at(-1).codigo,'Chamarra Levi’s'); assert.equal(caja.value,'');
  for (const c of '45000') tecla(c, editor); tecla('Enter', editor);
  assert.equal(lecturas.length,4); assert.equal(prevenidos,4);
  tecla('Escape');
  // Un lector sin Enter, en una pantalla recién abierta: la ráfaga sale sola.
  const sinEnter = crearLector({ emitir:(d) => lecturas.push(d), ahora:() => ahora, esperar:(fn) => { timer = fn; return 1; }, cancelar:() => { timer = undefined; } });
  const suelta = (key: string) => { ahora += 15; sinEnter.tecla({ key, target: boton, preventDefault() { prevenidos++; }, stopImmediatePropagation() {} }); };
  for (const c of '1234') suelta(c); timer!(); suelta('Enter');
  assert.equal(lecturas.length,5); assert.equal(prevenidos,5); assert.equal(lecturas.at(-1).codigo,'1234');
});

test('una pausa rompe el código y las combinaciones de teclado no son lecturas', () => {
  let t=0; const lecturas:any[]=[];
  const lector=crearLector({ emitir:(d)=>lecturas.push(d), ahora:()=>t, esperar:()=>0, cancelar:()=>{} });
  const target={ closest:()=>null }, key=(key:string)=>lector.tecla({key,target,preventDefault(){},stopImmediatePropagation(){}});
  key('9'); t+=1100; for(const c of '2318'){key(c);t+=15;} key('Enter');
  assert.equal(lecturas[0].codigo,'2318');
  key('9'); t+=300; for(const c of '2318'){key(c);t+=15;} key('Enter'); assert.equal(lecturas.length,1,'menos de un segundo: pudo ser un solo código cortado');
  lector.tecla({ key:'a',ctrlKey:true,target }); key('Enter'); assert.equal(lecturas.length,1);
});

test('#982 una pausa a media ráfaga nunca entrega otro código: completo o «escanea otra vez»', () => {
  const corre = (codigo: string, pausaEn: number, pausa: number) => {
    let t = 10_000, timer: { f: Function; en: number } | null = null, cortes = 0; const lecturas: string[] = [];
    const lector = crearLector({ emitir: (d: any) => lecturas.push(d.codigo), alCortar: () => { cortes++; }, ahora: () => t,
      esperar: (f: Function, ms: number) => (timer = { f, en: t + ms }), cancelar: (x: unknown) => { if (timer === x) timer = null; } } as any);
    const pasar = (ms: number) => { const fin = t + ms; if (timer && timer.en <= fin) { const { f, en } = timer; timer = null; t = en; f(); } t = fin; };
    const leer = (texto: string, en = -1) => { [...texto, 'Enter'].forEach((key, i) => { pasar(i === en ? pausa : 10);
      lector.tecla({ key, target: { closest: () => null }, preventDefault() {}, stopImmediatePropagation() {} }); }); };
    leer('7777'); pasar(3000);          // el lector ya mostró que termina en Enter
    leer(codigo, pausaEn); pasar(3000);
    leer('8888');                       // la siguiente lectura entra bien
    assert.equal(lecturas[0], '7777'); assert.equal(lecturas.at(-1), '8888');
    return { medio: lecturas.slice(1, -1), cortes };
  };
  for (const codigo of ['1234', '12345', '012345678905']) for (let en = 1; en < codigo.length; en += 1) {
    assert.deepEqual(corre(codigo, en, 120), { medio: [codigo], cortes: 0 }, `${codigo} pausa corta en ${en}`);
    assert.deepEqual(corre(codigo, en, 300), { medio: [], cortes: 1 }, `${codigo} pausa larga en ${en}`);
  }
});

test('lector Bluetooth con Shift en pantallas fuera de caja (sin libre) emite ED- completo', () => {
  let ahora = 0;
  const lecturas: Array<{ codigo: string; origen: string }> = [];
  const lector = crearLector({ emitir: (d) => lecturas.push(d), ahora: () => ahora, esperar: () => 1, cancelar: () => {} });
  const target = { closest: () => null };
  for (const key of ['Shift', 'E', 'Shift', 'D', '-', '0', '0', '2', '3', '1', '8', 'Enter']) {
    ahora += 12;
    lector.tecla({ key, target, preventDefault() {}, stopImmediatePropagation() {} });
  }
  assert.deepEqual(lecturas, [{ codigo: 'ED-002318', origen: 'usb' }]);
});
