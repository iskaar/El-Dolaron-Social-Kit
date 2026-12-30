// PIN del cajero (Issue #112), para /caja y /socios. Script clasico en <head>:
// envuelve fetch antes de que la pantalla haga su primera llamada.
//
// Si la cuenta de Access es la de la computadora de caja, la pantalla se
// bloquea hasta que un cajero elige su nombre y escribe su PIN; cada llamada a
// /api/ lleva su token en `x-cajero`. Una hora sin tocar teclado ni pantalla
// (el lector de codigos cuenta como teclado) la vuelve a bloquear.
//
// #1255 (Isaac, 27/12): sin servidor no se bloquea, porque el PIN lo revisa el
// servidor y la caja se quedaria sin vender. El bloqueo queda pendiente y entra
// en cuanto conteste; esas ventas quedan a nombre del ultimo que firmo.
(() => {
  const LLAVE = 'cajero-en-turno';
  const ACTIVIDAD = 'cajero-actividad';   // compartida entre pestañas: usar /socios mantiene viva /caja
  const INACTIVIDAD = 60 * 60_000;        // Isaac, 28/09: una hora
  const ANTERIOR = 'cajero-anterior';     // el turno que habia al bloquear: es el que sigue si no hay servidor
  const PENDIENTE = 'cajero-bloqueo-pendiente';

  const leer = () => { try { return JSON.parse(localStorage.getItem(LLAVE)); } catch { return null; } };
  const guardar = (s) => { try { s ? localStorage.setItem(LLAVE, JSON.stringify(s)) : localStorage.removeItem(LLAVE); } catch { /* sin memoria */ } };
  const tocar = () => { try { localStorage.setItem(ACTIVIDAD, String(Date.now())); } catch { /* idem */ } };
  const ultima = () => { try { return Number(localStorage.getItem(ACTIVIDAD)) || Date.now(); } catch { return Date.now(); } };
  const anterior = () => { try { return JSON.parse(localStorage.getItem(ANTERIOR)); } catch { return null; } };
  const pendiente = () => { try { return !!localStorage.getItem(PENDIENTE); } catch { return false; } };
  const marcarPendiente = (si) => { try { si ? localStorage.setItem(PENDIENTE, '1') : localStorage.removeItem(PENDIENTE); } catch { /* idem */ } };
  const escapar = (t) => String(t ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

  let requiere = null;   // null: /api/yo no ha contestado (pantalla abierta sin red)
  const original = window.fetch.bind(window);
  window.fetch = async (recurso, opciones = {}) => {
    const s = leer();
    if (s?.token && String(recurso).startsWith('/api/')) {
      const headers = new Headers(opciones.headers);
      headers.set('x-cajero', s.token);
      opciones = { ...opciones, headers };
    }
    const r = await original(recurso, opciones);
    if (r.status === 401 && (await r.clone().json().catch(() => ({}))).pin) { requiere = true; bloquear(); }
    return r;
  };

  // La misma regla con la que caja.html manda una venta a la cola sin red: no contesta, 5xx o una respuesta que no es de la tienda.
  // navigator.onLine no sirve: dice que hay red aunque el servidor no llegue.
  async function hayServidor() {
    try {
      const r = await original('/api/cajeros', { signal: AbortSignal.timeout(5000) });
      await r.json();
      return r.status < 500;
    } catch { return false; }
  }

  let revisando = false;
  async function revisar() {
    if (revisando || requiere === false || !leer() || (!pendiente() && Date.now() - ultima() <= INACTIVIDAD)) return;
    revisando = true;
    marcarPendiente(true);   // se apunta antes de preguntar: usar la caja mientras tanto no lo borra
    if (await hayServidor()) await salir();
    revisando = false;
  }

  // El bloqueo ya estaba puesto cuando se fue el servidor: sigue el ultimo cajero, con el bloqueo pendiente.
  function seguirSinRed() {
    guardar(anterior());
    marcarPendiente(true);
    tocar();
    dialogo.close();
    document.getElementById('codigo')?.focus();
  }

  let dialogo;
  function armar() {
    if (dialogo) return;
    const estilo = document.createElement('style');
    estilo.textContent = `
      /* Los valores de respaldo son para las pantallas que no cargan /sistema.css. */
      #dialogo-cajero { width: min(520px, calc(100% - 24px)); padding: 18px 20px; border: 0; border-radius: 12px; color: var(--navy-deep, #0D2247); }
      #dialogo-cajero::backdrop { background: var(--navy-deep, #0D2247); }
      #dialogo-cajero h2 { margin: 0 0 12px; font-size: 22px; }
      #cajero-lista { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
      #cajero-lista button { min-height: 64px; padding: 10px; font: inherit; font-size: 18px; font-weight: 700; border-radius: 8px; border: 1px solid var(--line-control, #7C8BA8);
        background: #fff; color: var(--navy, #16366B); cursor: pointer; }
      #cajero-lista button:hover { background: var(--mist, #F2F5FA); }
      #cajero-pin { width: 100%; box-sizing: border-box; min-height: 60px; padding: 10px 14px; font-size: 28px; letter-spacing: 8px; text-align: center;
        border: 2px solid var(--navy, #16366B); border-radius: 8px; }
      #cajero-otro { min-height: 44px; margin-top: 8px; padding: 0 4px; background: none; border: 0; color: var(--navy, #16366B); text-decoration: underline; cursor: pointer; font: inherit; font-size: 16px; }
      #cajero-aviso { min-height: 24px; color: var(--mal-ink, #B3141B); margin-top: 8px; font-size: 16px; font-weight: 600; }
      #cajero-sin-red { width: 100%; min-height: 56px; margin-top: 10px; padding: 10px 14px; font: inherit; font-size: 17px; font-weight: 700; border-radius: 8px;
        border: 1px solid var(--navy, #16366B); background: var(--navy, #16366B); color: #fff; cursor: pointer; }
      #cajero-sin-red[hidden] { display: none; }
      .cajero-turno { min-height: 44px; border: 1px solid var(--line-control, #7C8BA8); background: #fff; color: var(--navy, #16366B); border-radius: 8px; padding: 6px 12px;
        font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; }`;
    document.head.append(estilo);
    dialogo = document.createElement('dialog');
    dialogo.id = 'dialogo-cajero';
    dialogo.innerHTML = `<h2 id="cajero-titulo">¿Quién cobra?</h2>
      <div id="cajero-lista"></div>
      <form id="cajero-form" hidden>
        <input id="cajero-pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" aria-label="PIN de 6 dígitos">
        <button type="button" id="cajero-otro">← Otro cajero</button>
      </form>
      <div id="cajero-aviso" role="alert"></div>
      <button type="button" id="cajero-sin-red" hidden></button>`;
    dialogo.addEventListener('cancel', (e) => e.preventDefault());   // Esc no la quita
    document.body.append(dialogo);

    let elegido = null;
    const $ = (id) => dialogo.querySelector(`#${id}`);
    const lista = () => {
      elegido = null;
      $('cajero-titulo').textContent = '¿Quién cobra?';
      $('cajero-form').hidden = true;
      $('cajero-lista').hidden = false;
    };
    $('cajero-otro').addEventListener('click', lista);
    $('cajero-sin-red').addEventListener('click', async () => {
      if (await hayServidor()) return dialogo.mostrarLista();   // ya volvio: se entra con PIN
      seguirSinRed();
    });
    dialogo.ofrecerSinRed = async () => {
      const a = anterior();
      if (!a || await hayServidor()) return;
      $('cajero-sin-red').textContent = `Sin internet: seguir como ${a.nombre || a.correo}`;
      $('cajero-sin-red').hidden = false;
    };
    $('cajero-lista').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-correo]');
      if (!b) return;
      elegido = b.dataset.correo;
      $('cajero-titulo').textContent = `${b.textContent}: tu PIN`;
      $('cajero-lista').hidden = true;
      $('cajero-form').hidden = false;
      $('cajero-aviso').textContent = '';
      $('cajero-pin').value = '';
      $('cajero-pin').focus();
    });
    // Al sexto digito entra solo: nada de buscar el boton.
    $('cajero-pin').addEventListener('input', async () => {
      const pin = $('cajero-pin').value.replace(/\D/g, '');
      $('cajero-pin').value = pin;
      if (pin.length !== 6 || !elegido) return;
      $('cajero-pin').disabled = true;
      try {
        const r = await original('/api/cajeros/entrar', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ correo: elegido, pin }),
        });
        const datos = await r.json();
        if (!r.ok) throw new Error(datos.error);
        guardar(datos);
        tocar();
        location.reload();   // la pantalla arranca de cero a nombre de quien entro (su caja, sus datos)
      } catch (error) {
        $('cajero-aviso').textContent = error instanceof TypeError ? 'Sin conexión.' : error.message || 'Sin conexión.';
        $('cajero-pin').value = '';
        await dialogo.ofrecerSinRed();
      } finally {
        $('cajero-pin').disabled = false;
        $('cajero-pin').focus();
      }
    });
    dialogo.mostrarLista = async () => {
      lista();
      $('cajero-aviso').textContent = '';
      $('cajero-sin-red').hidden = true;
      try {
        const r = await original('/api/cajeros', { signal: AbortSignal.timeout(5000) });
        if (!r.ok) throw new Error();
        const cajeros = await r.json();
        $('cajero-lista').innerHTML = cajeros.length
          ? cajeros.map((c) => `<button type="button" data-correo="${escapar(c.correo)}">${escapar(c.nombre || c.correo)}</button>`).join('')
          : '<p>Nadie tiene PIN todavía. Gerencia lo pone en Cuentas.</p>';
      } catch {
        $('cajero-aviso').textContent = 'Sin conexión: no se puede entrar.';
        await dialogo.ofrecerSinRed();
      }
    };
  }

  function bloquear() {
    const s = leer();
    if (s) { try { localStorage.setItem(ANTERIOR, JSON.stringify(s)); } catch { /* idem */ } }
    guardar(null);
    marcarPendiente(false);
    armar();
    if (!dialogo.open) { dialogo.showModal(); dialogo.mostrarLista(); }
  }

  async function salir() {
    const s = leer();
    if (s?.token) original('/api/cajeros/salir', { method: 'POST', headers: { 'x-cajero': s.token } }).catch(() => {});
    bloquear();
  }

  const listo = document.readyState === 'loading'
    ? new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }))
    : Promise.resolve();

  Promise.all([window.fetch('/api/yo').then((r) => r.json()), listo]).then(([{ usuario, cajero }]) => {
    const roles = usuario?.roles ?? [];
    requiere = roles.includes('computadora') && !roles.includes('cajero') && !roles.includes('dueno');
    if (!requiere) return marcarPendiente(false);
    if (!cajero) return bloquear();
    guardar({ ...leer(), ...cajero });
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.className = 'cajero-turno';
    boton.textContent = `${cajero.nombre} · Cambiar cajero`;
    boton.addEventListener('click', salir);
    document.querySelector('header')?.append(boton);
    revisar();   // se recargo con un bloqueo pendiente
  }).catch(() => {
    // Sin red: sigue quien estaba. Si la pantalla se habia bloqueado, el ultimo cajero, con el bloqueo pendiente.
    if (!leer() && anterior()) { guardar(anterior()); marcarPendiente(true); }
  });

  // Con un bloqueo pendiente, el primer toque o escaneo ya pregunta si volvio el servidor: no hay que esperar al reloj.
  for (const evento of ['keydown', 'pointerdown']) addEventListener(evento, () => { if (pendiente()) revisar(); tocar(); }, true);
  addEventListener('online', () => { if (dialogo?.open) dialogo.mostrarLista(); else if (pendiente()) revisar(); });
  addEventListener('offline', () => { if (dialogo?.open) dialogo.ofrecerSinRed(); });
  tocar();
  // Dentro de un marco (alta de socio en la caja, #820) el reloj lo lleva la pantalla de arriba: dos relojes mostrarian dos PIN.
  if (window === window.top) setInterval(revisar, 60_000);
})();
