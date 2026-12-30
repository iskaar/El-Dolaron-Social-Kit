// Acceso por SMS de /vender en vender.eldolaron.com (Issue #991). Script clásico en <head>: el Worker lo pone en lugar de cajero.js
// en ese host (en escaner.viste.com.mx, detrás de Access, la pantalla no lo carga). Mismo flujo del portal Dolarones: teléfono,
// código por SMS (Firebase) y token de ID. Envuelve fetch para mandar `Authorization: Bearer` en cada llamada a /api/ y deja las
// llamadas esperando hasta que haya sesión. El servidor decide quién es: el teléfono verificado por Firebase y su cuenta en Cuentas.
(() => {
  const original = window.fetch.bind(window);
  const AVISO = 'vender-sms-aviso';   // lo que se dice en la pantalla de entrada tras una salida forzada (sobrevive al reload)
  let auth, sdk, confirmacion, verificador, reenviarDesde = 0, huboSesion = false, entrada, estado;
  let abrirSesion;
  const sesion = new Promise((r) => { abrirSesion = r; });

  const recordar = (texto) => { try { sessionStorage.setItem(AVISO, texto); } catch { /* sin memoria: se pierde el aviso */ } };
  const aviso = () => { try { const t = sessionStorage.getItem(AVISO); sessionStorage.removeItem(AVISO); return t || ''; } catch { return ''; } };
  const decir = (texto = '', error = false) => { if (estado) { estado.textContent = texto; estado.className = error ? 'error' : ''; } };
  const errorDeAuth = (e) => ({
    'auth/invalid-verification-code': 'El código SMS no coincide. Revísalo e intenta otra vez.',
    'auth/code-expired': 'El código SMS venció. Solicita otro.',
    'auth/too-many-requests': 'Se hicieron demasiados intentos. Espera unos minutos antes de reintentar.',
    'auth/quota-exceeded': 'No se pueden enviar códigos en este momento. Intenta más tarde.',
    'auth/invalid-phone-number': 'Escribe un número mexicano de 10 dígitos.',
    'auth/captcha-check-failed': 'Repite la verificación de seguridad.',
    'auth/network-request-failed': 'No hay conexión. Revisa tu red e intenta otra vez.',
  })[e.code] || e.message || 'No se pudo entrar. Intenta de nuevo.';

  // Salida con aviso (token rechazado, teléfono sin cuenta): se cierra la sesión de Firebase y se recarga para pedir el SMS otra vez.
  async function salir(texto = '') {
    if (texto) recordar(texto);
    try { await sdk?.signOut(auth); } catch { /* igual se recarga */ }
    location.reload();
  }

  window.fetch = async (recurso, opciones = {}) => {
    if (!String(recurso).startsWith('/api/')) return original(recurso, opciones);
    const usuario = await sesion;
    for (let intento = 0; ; intento++) {
      const headers = new Headers(opciones.headers);
      headers.set('authorization', `Bearer ${await usuario.getIdToken(intento > 0)}`);
      const r = await original(recurso, { ...opciones, headers });
      if (r.status === 401 && intento === 0) continue;   // token vencido: se renueva una vez
      if (r.status === 401) salir('Tu sesión terminó. Vuelve a entrar con tu celular.');
      else if (r.status === 403 && (await r.clone().json().catch(() => ({}))).sin_cuenta) salir((await r.clone().json()).error);
      return r;
    }
  };

  // Las fotos de las piezas piden token y un <img> no lo manda: se bajan con fetch y se entregan como blob local. Una por ruta, en memoria.
  // ponytail: sin tope; una sesión larga de /vender junta unos cuantos MB de fotos. Soltar los blob si llegara a pesar.
  const fotos = new Map();
  window.fotoSms = (ruta) => {
    if (!fotos.has(ruta)) fotos.set(ruta, window.fetch(ruta).then(async (r) => {
      if (!r.ok) throw new Error('No cargó la foto.');
      return URL.createObjectURL(await r.blob());
    }).catch((e) => { fotos.delete(ruta); throw e; }));
    return fotos.get(ruta);
  };

  function pantalla() {
    const css = document.createElement('style');
    css.textContent = `
      #entrada-sms { position: fixed; inset: 0; z-index: 1000; background: var(--mist); overflow: auto; display: flex; align-items: flex-start; justify-content: center; padding: 24px 16px; }
      #entrada-sms[hidden] { display: none; }
      #entrada-sms .caja { background: var(--white); border: 1px solid var(--line); border-radius: 16px; padding: 22px; width: min(460px, 100%); }
      #entrada-sms .caja > img { width: 168px; height: auto; margin-bottom: 18px; }
      #entrada-sms h2 { margin: 0 0 8px; font-size: 24px; }
      #entrada-sms p { line-height: 1.5; margin: 0 0 12px; }
      #entrada-sms label { display: block; margin: 12px 0 4px; font-weight: 650; font-size: 16px; }
      #entrada-sms .telefono { display: flex; align-items: center; gap: 8px; }
      #entrada-sms input { width: 100%; min-height: 56px; padding: 12px 14px; font-size: 22px; }
      #entrada-sms button { margin-top: 12px; width: 100%; min-height: 56px; padding: 12px; font-size: 18px; font-weight: 700; border: 1px solid var(--navy); border-radius: var(--r-md); background: var(--navy); color: var(--white); cursor: pointer; }
      #entrada-sms button:disabled { border-color: transparent; background: var(--off-bg); color: var(--off-ink); cursor: default; }
      #entrada-sms button.otro { border-color: var(--line-control); background: var(--white); color: var(--navy); }
      #sms-estado { min-height: 24px; font-size: 16px; color: var(--ink-muted); margin-top: 12px; }
      #entrada-sms #sms-estado.error { padding: 12px 14px; border-radius: var(--r-md); background: var(--mal-bg); color: var(--mal-ink); font-weight: 600; }
      #sms-salir { background: none; border: 0; color: var(--yellow); padding: 8px 4px; font-size: 16px; font-weight: 650; min-height: 44px; cursor: pointer; }`;
    document.head.append(css);
    entrada = document.createElement('div');
    entrada.id = 'entrada-sms';
    entrada.hidden = true;
    entrada.innerHTML = `<div class="caja">
      <img src="/el-dolaron-logo.png" width="600" height="156" alt="El Dolarón">
      <h2>Entra con tu celular</h2>
      <p>Te mandamos un código por mensaje de texto (SMS). Usa el celular que le diste a la tienda.</p>
      <form id="sms-telefono">
        <label for="sms-numero">Tu número de celular</label>
        <div class="telefono"><span>+52</span><input id="sms-numero" type="tel" inputmode="numeric" autocomplete="tel-national" pattern="[0-9]{10}" maxlength="10" placeholder="10 dígitos" required></div>
        <button id="sms-enviar" type="submit">Recibir código por SMS</button>
      </form>
      <form id="sms-codigo" hidden>
        <p id="sms-destino"></p>
        <label for="sms-clave">Código de 6 dígitos</label>
        <input id="sms-clave" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
        <button id="sms-entrar" type="submit">Entrar</button>
        <button id="sms-corregir" class="otro" type="button">Corregir número / reenviar</button>
      </form>
      <p id="sms-estado" role="status" aria-live="polite"></p>
    </div>`;
    document.body.append(entrada);
    estado = entrada.querySelector('#sms-estado');
    const $ = (id) => entrada.querySelector(`#${id}`);
    const accion = async (boton, trabajo) => {
      boton.disabled = true; decir('Procesando…');
      try { await trabajo(); } catch (e) { decir(errorDeAuth(e), true); } finally { boton.disabled = false; }
    };
    $('sms-telefono').addEventListener('submit', (e) => {
      e.preventDefault();
      accion($('sms-enviar'), async () => {
        if (Date.now() < reenviarDesde) throw new Error('Espera un minuto antes de pedir otro SMS.');
        await sdk.setPersistence(auth, sdk.browserLocalPersistence);
        // Un verificador por página: con reCAPTCHA invisible, crear otro sobre el mismo botón falla con «already been rendered».
        verificador ??= new sdk.RecaptchaVerifier(auth, 'sms-enviar', { size: 'invisible' });
        confirmacion = await sdk.signInWithPhoneNumber(auth, `+52${$('sms-numero').value.trim()}`, verificador);
        reenviarDesde = Date.now() + 60_000;
        $('sms-destino').textContent = `Enviamos un código al +52 ${$('sms-numero').value.trim()}`;
        $('sms-telefono').hidden = true; $('sms-codigo').hidden = false; $('sms-clave').focus();
        decir('Revisa tus mensajes de texto.');
      });
    });
    $('sms-codigo').addEventListener('submit', (e) => {
      e.preventDefault();
      accion($('sms-entrar'), async () => { await confirmacion.confirm($('sms-clave').value.trim()); $('sms-clave').value = ''; });
    });
    // Al teclear (o autollenar) el sexto dígito se envía solo; el botón queda para quien pegue el código.
    $('sms-clave').addEventListener('input', () => {
      if (/^[0-9]{6}$/.test($('sms-clave').value.trim()) && !$('sms-entrar').disabled) $('sms-codigo').requestSubmit();
    });
    $('sms-corregir').addEventListener('click', () => {
      confirmacion = null; $('sms-clave').value = '';
      $('sms-codigo').hidden = true; $('sms-telefono').hidden = false; $('sms-numero').focus();
      decir('Revisa el número. El reenvío estará disponible un minuto después del último SMS.');
    });
    // «Salir» junto al título: la revendedora no tiene el menú de la tienda.
    const boton = document.createElement('button');
    boton.type = 'button'; boton.id = 'sms-salir'; boton.hidden = true; boton.textContent = 'Salir';
    boton.addEventListener('click', () => salir());
    document.querySelector('header')?.append(boton);
    return boton;
  }

  async function iniciar() {
    const salirBoton = pantalla();
    const texto = aviso();
    try {
      const r = await original('/api/revendedora/config', { cache: 'no-store' });
      const { firebase } = await r.json();
      if (!r.ok || !firebase) throw new Error('El acceso todavía no está disponible. Intenta más tarde.');
      const app = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js');
      sdk = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js');
      auth = sdk.getAuth(app.initializeApp(firebase));
      auth.languageCode = 'es';
      sdk.onAuthStateChanged(auth, (usuario) => {
        if (usuario) { huboSesion = true; entrada.hidden = true; salirBoton.hidden = false; abrirSesion(usuario); return; }
        if (huboSesion) { location.reload(); return; }   // la sesión se cerró en otra pestaña
        entrada.hidden = false; salirBoton.hidden = true;
        decir(texto, !!texto);
        entrada.querySelector('#sms-numero').focus();
      });
    } catch (e) { entrada.hidden = false; decir(e instanceof TypeError ? 'No hay conexión. Revisa tu red e intenta otra vez.' : e.message, true); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar, { once: true }); else iniciar();
})();
