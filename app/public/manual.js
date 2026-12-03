/* Todo es práctica: no hay llamadas de red ni WhatsApp. Los textos, chips y fechas salen de vender.js, el mismo código de la app. */
let V = null;
try { V = await import('/vender.js'); } catch { V = null; }

const H = 3_600_000, AHORA = Date.now();
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const PIEZAS = {
  a: { id: 'a', codigo: 'ED-009001', nombre: 'Blusa de algodón floral', talla: 'M', precio: 20000, emoji: '👚', tono: '#f7d6e0' },
  b: { id: 'b', codigo: 'ED-009002', nombre: 'Bolsa tejida color café', precio: 15000, emoji: '👜', tono: '#efe0c9' },
  c: { id: 'c', codigo: 'ED-009003', nombre: 'Playera deportiva azul', talla: 'L', precio: 12000, emoji: '👕', tono: '#d6e4f7' },
};
const CLIENTE = 'Ana Ejemplo';
const TIENDAS = [['soledad', 'Soledad'], ['salk', 'Avenida Salk'], ['romero', 'Coronel Romero']];
const CLAVE_EJEMPLO = 'EJEMPLO123ABC456';
// Ventas de ejemplo: `horas` es lo que falta para que venza (se usa 30.5 y 3.5 para que el redondeo no cambie en segundos).
const VENTAS = /*ventas*/[
  { folio: 9001, cliente: 'Carla Ejemplo', pieza: 'a', estado: 'apartado', horas: 30.5, entrega: 'tienda' },
  { folio: 9002, cliente: 'Berta Ejemplo', pieza: 'b', estado: 'apartado', horas: 3.5, entrega: 'envio' },
  { folio: 9003, cliente: 'Diana Ejemplo', pieza: 'c', estado: 'vendido', horas: 0, entrega: 'tienda' },
  { folio: 9004, cliente: 'Elena Ejemplo', pieza: 'a', estado: 'cancelado', horas: 0, entrega: 'tienda' },
]/*fin-ventas*/;
// `pago`: el comprobante que ella mandó ('pendiente' mientras la tienda lo revisa). La cobrada se cobró hoy: cuenta en su ganancia de la semana.
// Trae lo mismo que manda la app en «Mis ventas» (#1001): fechas, lo que falta, abonos, guía y lo devuelto.
const pedido = (v) => {
  const p = PIEZAS[v.pieza], envio = v.entrega === 'envio' ? 9900 : 0, hace = (h) => new Date(AHORA - h * H).toISOString();
  return { folio: v.folio, cliente: v.cliente, telefono: '4441234567', estado: v.estado, saldo: 0, entrega: v.entrega, subtotal: p.precio, envio, pieza: p,
    creado_en: hace(v.estado === 'apartado' ? 48 - v.horas : 72), actualizado_en: hace(v.estado === 'apartado' ? 48 - v.horas : 24),
    vence_en: new Date(AHORA + v.horas * H).toISOString(), lineas: [{ nombre: p.nombre, codigo: p.codigo, precio: p.precio, cantidad: 1 }],
    recoge_en_nombre: v.entrega === 'envio' ? null : TIENDAS[0][1], lista_para_entregar: true, faltante: v.estado === 'apartado' ? p.precio + envio : 0,
    liquidado_en: null, cobrado_en: v.estado === 'vendido' ? hace(0) : null, guia: '', viernes_envio: null, abonos: [], devuelto: null,
    pago_reportado: v.pago ? { estado: v.pago, reportado_en: hace(0) } : null };
};

/* ---------- piezas de la réplica ---------- */
const foto = (p) => `<div class="foto" role="img" aria-label="${esc(p.nombre)}" style="background:${p.tono}">${p.emoji}</div>`;
const nav = (activa = 'piezas') => `<nav aria-label="Vista de ventas">
  <button type="button" aria-pressed="${activa === 'piezas'}"><span class="ico" aria-hidden="true">🛍️</span><span data-etiqueta="Piezas">Piezas</span></button>
  <button type="button" aria-pressed="${activa === 'mias'}" data-acc="mias"><span class="ico" aria-hidden="true">💵</span><span data-etiqueta="Mis ventas">Mis ventas</span></button>
  <button type="button" aria-pressed="${activa === 'interesados'}" data-acc="preguntaron"><span class="ico" aria-hidden="true">💬</span><span data-etiqueta="Preguntaron">Preguntaron</span></button>
</nav>`;
function pieza(p, { botones = true, marca = '', check = '' } = {}) {
  return `<article class="pieza">${foto(p)}<div class="detalle">
    <h2>${esc(p.nombre)}</h2><div class="precio">${V.pesos(p.precio)}</div><div class="codigo">${p.codigo}</div>
    ${p.talla ? `<div class="nota">Talla ${p.talla}</div>` : ''}${marca}${check}
    ${botones ? `<button type="button" class="principal" data-acc="compartir" data-etiqueta="Compartir">Compartir</button>
    <button type="button" data-acc="vendi" data-etiqueta="Ya la vendí">Ya la vendí</button>
    <button type="button" class="texto" data-acc="anotar" data-etiqueta="Anotar a un cliente">Anotar a un cliente</button>` : ''}</div></article>`;
}
const elegir = (p, marcado) => `<label class="check resaltable"><input type="checkbox" data-acc="elegir" data-id="${p.id}" aria-label="Elegir ${esc(p.nombre)} ${p.codigo}"${marcado ? ' checked' : ''}><span data-etiqueta="Elegir">Elegir</span></label>`;
// Después de apartar la pieza A, la lista sigue con las otras de ejemplo (nunca queda vacía).
const otras = () => pieza(PIEZAS.b) + pieza(PIEZAS.c);
const resultado = (html, error = false, boton = '') => `<div class="resultado${error ? ' error' : ''}" role="status"><p>${error ? '⚠ ' : ''}${html}</p>${boton}</div>`;
const entendido = '<button type="button" data-acc="entendido" data-etiqueta="Entendido">Entendido</button>';
const etiqueta = (t) => `<span data-etiqueta="${t}">${t}</span>`;
const cuerpo = (base, dialogo = '') => `<div class="base${dialogo ? ' atenuada' : ''}">${base}</div>${dialogo}`;
const bandaEstado = (hora = AHORA) => `<div class="fila barra"><p class="aviso estado"><span data-etiqueta="Actualizado a las">Actualizado a las</span> ${V.horaLegible(hora)}</p><button type="button" data-acc="actualizar" data-etiqueta="Actualizar">Actualizar</button></div>`;
const mensajeEn = (texto) => `<p class="chat-etq">Así lo recibe tu cliente en WhatsApp:</p><div class="chat">${esc(texto)}</div>`;

// La tarjeta de «Mis ventas» como en la app: foto, cliente, pieza, chip, ganancia, por dónde va y «Ver todo». Tocar la cabeza abre la venta completa.
function tarjetaMia(p, { chip = false, abrir = '', acciones = '', gana = null } = {}) {
  const e = V.estadoMia(p, Date.now()), donde = V.dondeMia(p, Date.now());
  const marca = chip ? `<button type="button" class="chip ${e.clase}" data-acc="chip" data-clase="${e.clase}">${esc(e.texto)}</button>` : `<span class="chip ${e.clase}">${esc(e.texto)}</span>`;
  return `<article class="mia"><div class="cabeza resaltable" data-acc="ver" data-folio="${p.folio}">${foto(p.pieza)}<div>
    <h3><button type="button" class="ver-venta">${esc(p.cliente)}</button></h3><p>${esc(p.lineas.map((l) => l.nombre).join(', '))} · ${V.pesos(p.subtotal + p.envio)}</p>
    <div>${marca}</div>${abrir === e.clase ? `<p class="significa">${SIGNIFICA[e.clase]}</p>` : ''}
    ${gana == null ? '' : `<p class="fuerte"><span data-etiqueta="Tu ganancia:">Tu ganancia:</span> ${V.pesos(gana)}</p>`}
    ${donde ? `<p class="nota">${esc(donde)}</p>` : ''}<p class="ver-todo" data-etiqueta="Ver todo ›">Ver todo ›</p></div></div>${acciones}</article>`;
}
const SIGNIFICA = {
  aviso: 'Esperando pago: tu cliente aún no paga en la tienda. Tiene esas horas. Avísale.',
  alerta: 'Se vence pronto: quedan pocas horas. Avísale hoy. Si no paga, la pieza vuelve a la venta.',
  ok: 'Cobrada: la tienda ya recibió el pago de tu cliente.',
  cerrada: 'Cerrada: ya no se cobra. La pieza volvió a la venta.',
};
// Los títulos de los grupos (con su ícono y su color) son los de la app: GRUPOS_MIAS.
const cuenta = (n) => `<span class="cuenta">${n}</span>`;
const seccion = (titulo, n) => `<h2 class="grupo"><span data-etiqueta="${titulo}">${titulo}</span>${cuenta(n)}</h2>`;
const subgrupo = (g, n) => `<h3 class="subgrupo ${g.clase}"><span aria-hidden="true">${g.icono}</span><span>${g.titulo}</span>${cuenta(n)}</h3>`;
const grupoDe = (p) => V.GRUPOS_MIAS.find((g) => g.clave === V.grupoMia(p, Date.now()));
// Una sola venta con su encabezado, para las prácticas «Ya me pagó» y «Cancelar».
const unaVenta = (p, acciones) => {
  const g = grupoDe(p);
  return (V.GRUPOS_MIAS.indexOf(g) < 5 ? seccion('Pendientes', 1) + subgrupo(g, 1) : `<h2 class="grupo"><span>${g.titulo}</span>${cuenta(1)}</h2>`) + tarjetaMia(p, { acciones });
};
const botonesMia = (p, extra = '') => `<div class="acciones-mia"><button type="button" class="principal"><span><span data-etiqueta="Avisarle a">Avisarle a</span> ${esc(p.cliente)}</span></button>${extra}</div>`;
const pasosDe = (p) => V.historiaMia(p, Date.now()).map((x) => `<li><span class="ico" aria-hidden="true">${x.icono}</span><div><b>${esc(x.texto)}</b>${x.cuando ? `<span class="nota">${esc(x.cuando)}</span>` : ''}</div></li>`).join('');

/* ---------- las tarjetas con práctica ---------- */
const DEFS = {
  // La entrada por SMS no vive en vender.html (es vender-sms.js): sus textos se copian de ahí y no llevan data-etiqueta.
  entrar: {
    pasos: [
      { acc: 'num', texto: 'Escribe tu número de celular, el que le diste a la tienda. Aquí toca «Escribir mi número».' },
      { acc: 'pedir', texto: 'Toca «Recibir código por SMS».' },
      { acc: 'cod', texto: 'Te llega un mensaje con 6 números. Aquí toca «Escribir el código».' },
      { acc: 'entrar', texto: 'Toca «Entrar».' },
    ],
    fin: '¡Ya entraste! Así se ve la tienda. Abajo dice cómo ponerla en tu pantalla de inicio.',
    inicio: () => ({ fase: 'numero', tel: '', cod: '', falta: false }),
    final: () => ({ fase: 'dentro', tel: '4441234567', cod: '123456', falta: false }),
    vista(est) {
      const dir = '<div class="dir">🔒 vender.eldolaron.com</div>';
      if (est.fase === 'dentro') return cuerpo(nav() + `<section class="panel guia"><div class="fila cab"><h2 data-etiqueta="Así vendes en 3 pasos">Así vendes en 3 pasos</h2></div><ol>
        <li><strong data-etiqueta="Comparte.">Comparte.</strong> <span data-etiqueta="Toca “Compartir” en una pieza y envíala por WhatsApp.">Toca “Compartir” en una pieza y envíala por WhatsApp.</span></li>
        <li><strong data-etiqueta="Si te dicen “la quiero”,">Si te dicen “la quiero”,</strong> <span data-etiqueta="toca “Ya la vendí” y escribe quién la compró.">toca “Ya la vendí” y escribe quién la compró.</span></li>
        <li><strong data-etiqueta="La tienda cobra.">La tienda cobra.</strong> <span data-etiqueta="Tú no cobras. Mira “Mis ventas” para saber cuándo pagan.">Tú no cobras. Mira “Mis ventas” para saber cuándo pagan.</span></li></ol></section>` + pieza(PIEZAS.a));
      if (est.fase === 'codigo') return cuerpo(dir + `<div class="panel"><h2 style="margin:0 0 6px;font-size:22px;color:var(--azul)">Entra con tu celular</h2>
        <p>Enviamos un código al +52 ${esc(est.tel)}</p>
        <p class="chat-etq">Te llega este mensaje de texto:</p><div class="sms">💬 Tu código de verificación es <b>123456</b> (ejemplo)</div>
        <form data-acc="entrar"><label for="e-cod">Código de 6 dígitos</label><input id="e-cod" name="cod" inputmode="numeric" maxlength="6" autocomplete="off" value="${esc(est.cod)}">
          <button type="button" class="ayuda-practica" data-acc="cod">Escribir el código</button>
          <p class="aviso error" role="status">${est.falta ? 'Escribe los 6 números del mensaje.' : ''}</p>
          <div class="acciones columna" style="display:grid;gap:10px"><button class="principal" type="submit">Entrar</button><button type="button" class="texto" data-acc="corregir">Corregir número / reenviar</button></div></form></div>`);
      return cuerpo(dir + `<div class="panel"><h2 style="margin:0 0 6px;font-size:22px;color:var(--azul)">Entra con tu celular</h2>
        <p>Te mandamos un código por mensaje de texto (SMS). Usa el celular que le diste a la tienda.</p>
        <form data-acc="pedir"><label for="e-tel">Tu número de celular</label>
          <div class="fila"><span class="pref">+52</span><input id="e-tel" name="tel" type="tel" inputmode="numeric" maxlength="10" autocomplete="off" placeholder="10 dígitos" value="${esc(est.tel)}"></div>
          <button type="button" class="ayuda-practica" data-acc="num">Escribir mi número</button>
          <p class="aviso error" role="status">${est.falta ? 'Escribe los 10 números de tu celular.' : ''}</p>
          <button class="principal" type="submit" style="width:100%">Recibir código por SMS</button></form></div>`);
    },
    al: {
      num(est) { est.tel = '4441234567'; est.falta = false; },
      pedir(est) {
        est.tel = est.tel.replace(/\D/g, '');
        if (est.tel.length !== 10) { est.falta = true; return false; }
        Object.assign(est, { fase: 'codigo', falta: false });
      },
      cod(est) { est.cod = '123456'; est.falta = false; },
      entrar(est) {
        if (est.cod.replace(/\D/g, '').length !== 6) { est.falta = true; return false; }
        Object.assign(est, { fase: 'dentro', falta: false });
      },
      corregir(est) { Object.assign(est, { fase: 'numero', cod: '', falta: false }); return false; },
    },
  },

  compartir: {
    pasos: [
      { acc: 'compartir', texto: 'Toca «Compartir» en la pieza.' },
      { acc: 'enviar', texto: 'Espera la foto. Luego toca «Enviar por WhatsApp».' },
      { acc: 'chat', texto: 'Elige a quién se la mandas. Tú eliges el grupo o el cliente.' },
    ],
    fin: '¡Listo! Tu cliente recibe la foto con precio y código. Toca «Volver».',
    inicio: () => ({ dlg: null, lista: false, compartida: false }),
    final: () => ({ dlg: null, lista: true, compartida: true }),
    vista(est) {
      const p = PIEZAS.a, marca = est.compartida ? '<div><span class="chip ok" data-etiqueta="✓ Ya la compartiste">✓ Ya la compartiste</span></div>' : '';
      const base = nav() + pieza(p, { marca });
      if (est.dlg === 'hoja') return cuerpo(base, `<dialog open class="hoja" aria-labelledby="t-hoja"><h2 id="t-hoja" tabindex="-1">Compartir con...</h2>
        <p class="nota">Así se ve el menú del teléfono. En el tuyo salen tus chats.</p>
        <button type="button" data-acc="chat">💬 Grupo de ejemplo</button><button type="button" data-acc="chat">💬 Cliente Ejemplo</button></dialog>`);
      if (est.dlg !== 'compartir') return cuerpo(base);
      return cuerpo(base, `<dialog open aria-labelledby="t-comp"><h2 id="t-comp" tabindex="-1" data-etiqueta="Compartir en WhatsApp">Compartir en WhatsApp</h2>
        <div class="vista-previa"><div class="tarj">${foto(p)}<b class="precio-foto">${V.pesos(p.precio)}</b><span class="codigo-foto">${p.codigo}</span></div></div>
        <p class="aviso" role="status">${est.compartida ? '<span data-etiqueta="✓ Listo. Compartiste">✓ Listo. Compartiste</span> 1 pieza.'
          : est.lista ? '<span data-etiqueta="Fotos listas.">Fotos listas.</span> Revisa precio y código antes de enviar.' : '<span data-etiqueta="Preparando foto">Preparando foto</span> 1 de 1…'}</p>
        <div class="acciones columna"><button type="button" class="principal" data-acc="enviar" data-etiqueta="Enviar por WhatsApp"${est.lista && !est.compartida ? '' : ' disabled'}>Enviar por WhatsApp</button>
        <button type="button" class="texto" data-acc="volver" data-etiqueta="Volver">Volver</button></div>
        <details><summary data-etiqueta="¿No se abrió WhatsApp?">¿No se abrió WhatsApp?</summary>
          <label for="txt-wa" data-etiqueta="Texto para WhatsApp">Texto para WhatsApp</label><textarea id="txt-wa" rows="6" readonly>${esc(V.textoWhatsApp([p]))}</textarea>
          <p class="nota" data-etiqueta="El texto se copia antes de compartir. Si WhatsApp no lo incluye, pégalo. Tú eliges el grupo y envías.">El texto se copia antes de compartir. Si WhatsApp no lo incluye, pégalo. Tú eliges el grupo y envías.</p>
          <div class="acciones columna"><button type="button" data-etiqueta="Guardar las fotos y abrir WhatsApp">Guardar las fotos y abrir WhatsApp</button><button type="button" data-etiqueta="Abrir WhatsApp">Abrir WhatsApp</button></div>
        </details></dialog>`);
    },
    al: {
      compartir(est, el, esperar) {
        Object.assign(est, { dlg: 'compartir', lista: false, compartida: false });
        esperar(1000, (e) => { if (e.dlg === 'compartir') e.lista = true; });
      },
      enviar(est) { est.dlg = 'hoja'; },
      chat(est) { Object.assign(est, { dlg: 'compartir', compartida: true, lista: true }); },
      volver(est) { est.dlg = null; },
    },
  },

  varias: {
    pasos: [
      { acc: 'elegir', sel: ':not(:checked)', texto: 'Toca «Elegir» en la primera pieza.' },
      { acc: 'elegir', sel: ':not(:checked)', texto: 'Elige la segunda pieza.' },
      { acc: 'elegir', sel: ':not(:checked)', texto: 'Elige la tercera. Abajo sale cuántas llevas.' },
    ],
    fin: 'Listo: llevas 3 piezas. Abajo dice «Compartir 3 en WhatsApp». Para empezar de nuevo toca «Quitar elegidas».',
    inicio: () => ({ sel: {} }),
    final: () => ({ sel: { a: true, b: true, c: true } }),
    vista(est) {
      const n = Object.values(est.sel).filter(Boolean).length;
      return cuerpo(nav() + Object.values(PIEZAS).map((p) => pieza(p, { botones: false, check: elegir(p, est.sel[p.id]) })).join('')
        + (n ? `<div class="pie"><button type="button" class="principal"><span data-etiqueta="Compartir">Compartir</span> ${n} en WhatsApp</button><button type="button" class="texto" data-acc="quitar" data-etiqueta="Quitar elegidas">Quitar elegidas</button></div>` : '')
        + '<p class="nota" data-etiqueta="Máximo 10 piezas a la vez.">Máximo 10 piezas a la vez.</p>');
    },
    al: {
      elegir(est, el) { est.sel[el.dataset.id] = el.checked; return el.checked; },
      quitar(est) { est.sel = {}; },
    },
  },

  buscar: {
    pasos: [
      { acc: 'ejemplo', texto: 'Toca «Escribir el ejemplo». Así pegas lo que escribió tu cliente.' },
      { acc: 'buscar', texto: 'Toca «Buscar la pieza». Sale la pieza con su código.' },
    ],
    fin: 'Ya salió la pieza, con sus botones. En la tarea 5 la apartas con «Ya la vendí».',
    inicio: () => ({ texto: '', hallada: null, aviso: null }),
    final: () => ({ texto: 'la quiero ED-009001', hallada: 'a', aviso: null }),
    vista(est) {
      const base = (est.aviso ? resultado(etiqueta(est.aviso), true) : '') + nav()
        + '<p class="chat-etq">Tu cliente te escribió por WhatsApp:</p><div class="chat">Hola, la quiero ED-009001</div>'
        + `<details class="panel" open><summary data-etiqueta="Me escribieron con un código">Me escribieron con un código</summary>
          <form data-acc="buscar"><label for="codigo" data-etiqueta="Pega aquí el mensaje de tu cliente">Pega aquí el mensaje de tu cliente</label>
          <div class="fila"><input id="codigo" name="texto" maxlength="160" autocomplete="off" placeholder="Ejemplo: la quiero ED-002335" value="${esc(est.texto)}"><button class="principal" type="submit" data-etiqueta="Buscar la pieza">Buscar la pieza</button></div></form>
          <button type="button" class="ayuda-practica" data-acc="ejemplo">Escribir el ejemplo</button><p class="nota">Solo práctica: aquí no se puede pegar de verdad.</p></details>`
        + (est.hallada ? pieza(PIEZAS[est.hallada]) : '');
      return cuerpo(base);
    },
    al: {
      ejemplo(est) { est.texto = 'la quiero ED-009001'; est.aviso = null; },
      buscar(est) {
        const codigo = V.codigoDeRespuesta(est.texto);
        est.hallada = null;
        if (!codigo) { est.aviso = 'Pega el mensaje de tu cliente. Debe traer el código, por ejemplo ED-002335.'; return false; }
        const p = Object.values(PIEZAS).find((x) => x.codigo === codigo);
        if (!p) { est.aviso = 'Esa pieza ya no está disponible. Puede que otra persona la apartó.'; return false; }
        est.aviso = null; est.hallada = p.id;
      },
    },
  },

  vendi: {
    pasos: [
      { acc: 'vendi', texto: 'Toca «Ya la vendí» en la pieza.' },
      { acc: 'llenar', texto: 'Escribe quién la compró y su WhatsApp. Aquí toca «Llenar con ejemplo».' },
      { acc: 'guardar', texto: 'Elige en qué tienda la recoge y toca «Guardar venta».' },
    ],
    fin: '¡Venta guardada! La pieza ya no sale en la lista. Sigue con la tarea 6: avisarle a tu cliente.',
    inicio: () => ({ dlg: false, cliente: '', tel: '', entrega: 'tienda', recoge: 'soledad', err: '', guardada: false }),
    final: () => ({ dlg: true, cliente: CLIENTE, tel: '444 123 4567', entrega: 'tienda', recoge: 'soledad', err: '', guardada: false }),
    vista(est) {
      const p = PIEZAS.a;
      if (est.guardada) return cuerpo(nav() + otras());
      const base = nav() + pieza(p);
      if (!est.dlg) return cuerpo(base);
      return cuerpo(base, `<dialog open aria-labelledby="t-vendi"><h2 id="t-vendi" tabindex="-1" data-etiqueta="Ya la vendí">Ya la vendí</h2><p class="grande">${p.codigo} · ${esc(p.nombre)} · ${V.pesos(p.precio)}</p>
        <form data-acc="guardar">
          <label for="v-cliente" data-etiqueta="¿Quién la compró?">¿Quién la compró?</label><input id="v-cliente" name="cliente" maxlength="80" required autocomplete="off" value="${esc(est.cliente)}">
          <label for="v-tel" data-etiqueta="WhatsApp de quien la compró">WhatsApp de quien la compró</label><input id="v-tel" name="tel" type="tel" inputmode="tel" maxlength="24" required autocomplete="off" value="${esc(est.tel)}">
          <p class="nota" data-etiqueta="10 números. Ejemplo: 444 123 4567">10 números. Ejemplo: 444 123 4567</p>
          <label for="v-entrega" data-etiqueta="¿Cómo la recibe?">¿Cómo la recibe?</label>
          <select id="v-entrega" name="entrega" data-render="1"><option value="tienda"${est.entrega === 'tienda' ? ' selected' : ''}>La recoge en la tienda</option><option value="envio"${est.entrega === 'envio' ? ' selected' : ''}>Se la mandan a su casa (envío)</option></select>
          ${est.entrega === 'envio' ? '<p class="nota"><strong data-etiqueta="Envío $99. Gratis si compra $1,000 o más en piezas.">Envío $99. Gratis si compra $1,000 o más en piezas.</strong></p>'
            : `<label for="v-recoge" data-etiqueta="¿En qué tienda la recoge?">¿En qué tienda la recoge?</label>
          <select id="v-recoge" name="recoge">${TIENDAS.map(([clave, nombre]) => `<option value="${clave}"${est.recoge === clave ? ' selected' : ''}>${nombre}</option>`).join('')}</select>
          <p class="nota" data-etiqueta="Si la pieza está en otra tienda, esa tienda la manda y le avisan a tu cliente cuando llegue.">Si la pieza está en otra tienda, esa tienda la manda y le avisan a tu cliente cuando llegue.</p>`}
          <button type="button" class="ayuda-practica" data-acc="llenar">Llenar con ejemplo</button>
          <ul class="reglas"><li>La pieza queda apartada 48 horas.</li><li>Quien la compró paga en la tienda.</li><li>Si no paga a tiempo, la pieza vuelve a la venta.</li></ul>
          <p class="aviso error" role="status">${est.err ? `<span data-etiqueta="Escribe los 10 números del WhatsApp de quien la compró.">${esc(est.err)}</span>` : ''}</p>
          <div class="acciones"><button class="principal" type="submit" data-etiqueta="Guardar venta">Guardar venta</button><button type="button" data-acc="volver" data-etiqueta="Volver">Volver</button></div>
        </form></dialog>`);
    },
    al: {
      vendi(est) { est.dlg = true; est.err = ''; },
      llenar(est) { Object.assign(est, { cliente: CLIENTE, tel: '444 123 4567', err: '' }); },
      guardar(est) {
        if (!V.telefonoInteresado(est.tel)) { est.err = 'Escribe los 10 números del WhatsApp de quien la compró.'; return false; }
        Object.assign(est, { dlg: false, guardada: true, err: '' });
      },
      volver(est) { est.dlg = false; },
    },
  },

  avisar: {
    pasos: [
      { acc: 'avisar', texto: 'Toca el botón azul «Avisarle a… por WhatsApp» para avisarle a tu cliente.' },
    ],
    fin: 'Listo: así le llega tu aviso. Si no paga en 48 horas, la pieza vuelve a la venta sola. Luego toca «Seguir con otras piezas».',
    inicio: () => ({ dlg: true, aviso: false }),
    final: () => ({ dlg: true, aviso: true }),
    vista(est) {
      const p = PIEZAS.a, vence = new Date(AHORA + 48 * H).toISOString();
      const base = nav() + otras();
      if (!est.dlg) return cuerpo(base);
      return cuerpo('', `<dialog open aria-labelledby="titulo-listo"><div class="listo-icono" aria-hidden="true">✓</div>
        <h2 id="titulo-listo" tabindex="-1" data-etiqueta="¡Venta guardada!">¡Venta guardada!</h2>
        <p class="grande">${p.codigo} · ${esc(p.nombre)} para ${CLIENTE}.</p>
        <p class="grande"><strong><span data-etiqueta="Tienes hasta el">Tienes hasta el</span> ${V.fechaLegible(vence)} para que pague.</strong></p>
        <p class="nota" data-etiqueta="El pago se hace en la tienda. Si no paga a tiempo, la pieza vuelve a la venta.">El pago se hace en la tienda. Si no paga a tiempo, la pieza vuelve a la venta.</p>
        <div class="acciones columna"><button type="button" class="principal" data-acc="avisar"><span><span data-etiqueta="Avisarle a">Avisarle a</span> ${CLIENTE} por WhatsApp</span></button>
        <button type="button" data-acc="seguir" data-etiqueta="Seguir con otras piezas">Seguir con otras piezas</button></div>
        ${est.aviso ? mensajeEn(V.textoAvisoCliente(p, CLIENTE, vence)) + '<p class="nota">En la app de verdad se abre WhatsApp con este mensaje. Tú solo lo envías.</p>' : ''}</dialog>`);
    },
    al: {
      avisar(est) { est.aviso = true; },
      seguir(est) { est.dlg = false; },
    },
  },

  'mis-ventas': {
    pasos: [
      { acc: 'mias', texto: 'Toca «Mis ventas».' },
      { acc: 'chip', sel: '[data-clase="alerta"]', texto: 'Lo urgente va arriba. Toca la roja que dice «Se vence pronto».' },
      { acc: 'ver', sel: '[data-folio="9002"]', texto: 'Toca «Ver todo» en esa venta.' },
      { acc: 'cerrar', texto: 'Ahí está todo lo que ha pasado con esa venta. Toca «Volver».' },
      { acc: 'mes', texto: '¿Cuánto llevas este mes? Sube y toca «Ver mi mes».' },
      { acc: 'cerrar', texto: 'Ahí ves cada semana y lo que te pagamos el lunes. Toca «Volver».' },
    ],
    fin: '¡Muy bien! Arriba va lo urgente. Verde: la tienda ya cobró. Abajo puedes buscar cualquier venta.',
    inicio: () => ({ vista: 'piezas', abierto: '', hora: AHORA, venta: 0, mes: false, q: '', buscado: '', otro: false }),
    final: () => ({ vista: 'mias', abierto: '', hora: AHORA, venta: 0, mes: false, q: '', buscado: '', otro: false }),
    vista(est) {
      if (est.vista !== 'mias') return cuerpo(nav() + pieza(PIEZAS.a));
      const todos = VENTAS.map(pedido), ahora = Date.now(), mesHoy = V.inicioMesTienda(ahora).slice(0, 7);
      // Como el servidor de la app: la ganancia sale de lo cobrado en el mes, con los escalones de vender.js.
      const cobros = todos.filter((p) => p.estado === 'vendido').map((p) => ({ folio: p.folio, cobrado_en: p.cobrado_en, subtotal: p.subtotal }));
      const gana = V.gananciasDe(cobros, ahora);
      for (const p of todos) p.ganancia = gana.porFolio.get(p.folio) ?? null;
      const plano = (t) => t.toLowerCase(), q = plano(est.buscado);
      const pedidos = est.otro ? [] : todos.filter((p) => !q || [p.cliente, p.pieza.nombre, p.pieza.codigo].some((t) => plano(t).includes(q)));
      const t = V.tableroMias(pedidos, ahora);
      const tarjetas = (lote) => lote.map((p) => tarjetaMia(p, { chip: true, abrir: est.abierto, gana: p.estado === 'vendido' ? gana.porFolio.get(p.folio) : null,
        acciones: p.estado === 'apartado' ? botonesMia(p) : '' })).join('');
      const [concretadas, anteriores] = V.GRUPOS_MIAS.slice(5);
      const [anio, num] = mesHoy.split('-').map(Number), mesAntes = new Date(Date.UTC(anio, num - 2, 15)).toISOString().slice(0, 7);
      let html = nav('mias') + bandaEstado(est.hora)
        + `<button type="button" class="mes" data-acc="mes"><span class="etq"><span data-etiqueta="Mi mes:">Mi mes:</span> ${V.nombreMes(mesHoy)}</span>
          <span data-etiqueta="La tienda ya cobró este mes">La tienda ya cobró este mes</span><span class="cifra">${V.pesos(gana.mes)}</span>
          <span class="riel" aria-hidden="true"><i style="width:${V.avanceEscalon(gana.mes).avance}%"></i></span><span>${esc(V.textoEscalon(gana.mes))}</span>
          <span class="lunes"><span data-etiqueta="Te pagamos el lunes:">Te pagamos el lunes:</span> ${V.pesos(gana.semana)}</span>
          <span class="abre" data-etiqueta="Ver mi mes ›">Ver mi mes ›</span></button>`;
      if (est.buscado) html += `<div class="viendo"><h2><span data-etiqueta="Buscaste «">Buscaste «</span>${esc(est.buscado)}»</h2><p>${pedidos.length === 1 ? '1 venta' : `${pedidos.length} ventas`}.</p>
        <button type="button" data-acc="salir" data-etiqueta="Quitar la búsqueda">Quitar la búsqueda</button></div>`;
      if (est.otro) html += `<div class="viendo"><h2><span data-etiqueta="Ventas de">Ventas de</span> ${V.nombreMes(mesAntes)}</h2>
        <button type="button" data-acc="salir" data-etiqueta="Volver a este mes">Volver a este mes</button></div>`;
      if (!pedidos.length) html += est.otro ? '<p data-etiqueta="No tuviste ventas ese mes.">No tuviste ventas ese mes.</p>'
        : '<p data-etiqueta="No encontré esa venta. Prueba con otro nombre o código.">No encontré esa venta. Prueba con otro nombre o código.</p>';
      else {
        html += seccion('Pendientes', t.cuantosPendientes) + t.pendientes.map((g) => subgrupo(g, g.pedidos.length) + tarjetas(g.pedidos)).join('');
        for (const [g, lote] of [[concretadas, t.concretadas], [anteriores, t.anteriores]])
          if (lote.length) html += `<h2 class="grupo"><span>${g.titulo}</span>${cuenta(lote.length)}</h2>` + tarjetas(lote);
      }
      html += `<h2 class="grupo" data-etiqueta="Buscar y ver todo">Buscar y ver todo</h2>
        <form data-acc="buscar-venta"><label for="q-mias" data-etiqueta="Busca por cliente, pieza o código">Busca por cliente, pieza o código</label>
          <input id="q-mias" name="q" type="search" maxlength="80" autocomplete="off" value="${esc(est.q)}">
          <button class="principal ancho" type="submit" data-etiqueta="Buscar venta">Buscar venta</button></form>
        <h3 class="sub" data-etiqueta="Ver otro mes">Ver otro mes</h3>
        <button type="button" class="ancho" data-acc="otro-mes"><span><span data-etiqueta="‹ Ver">‹ Ver</span> ${V.nombreMes(mesAntes)}</span></button>
        <p class="nota" data-etiqueta="El cliente paga a la tienda: transferencia o en caja al recoger.">El cliente paga a la tienda: transferencia o en caja al recoger.</p>`;
      const volver = '<div class="acciones columna"><button type="button" data-acc="cerrar" data-etiqueta="Volver">Volver</button></div>';
      const v = todos.find((p) => p.folio === est.venta);
      if (v) {
        const e = V.estadoMia(v, ahora);
        return cuerpo(html, `<dialog open aria-labelledby="t-venta"><h2 id="t-venta" tabindex="-1">${esc(v.cliente)}</h2><div><span class="chip ${e.clase}">${esc(e.texto)}</span></div>
          <div class="pieza-venta">${foto(v.pieza)}<p class="fuerte">${esc(v.pieza.nombre)}</p><p class="codigo">${v.pieza.codigo} · ${V.pesos(v.pieza.precio)}</p></div>
          <p class="fuerte"><span data-etiqueta="Total:">Total:</span> ${V.pesos(v.subtotal + v.envio)}</p>
          ${v.envio ? `<p class="nota"><span data-etiqueta="Piezas">Piezas</span> ${V.pesos(v.subtotal)} + envío ${V.pesos(v.envio)}</p>` : ''}
          <h3 class="sub" data-etiqueta="Lo que ha pasado">Lo que ha pasado</h3><ol class="historia">${pasosDe(v)}</ol>
          <p class="nota"><span data-etiqueta="Folio P-">Folio P-</span>${v.folio}</p>${volver}</dialog>`);
      }
      if (est.mes) {
        const { actual } = V.mesesDe(cobros, ahora), voy = V.escalonDe(gana.mes).pct;
        return cuerpo(html, `<dialog open aria-labelledby="t-mes"><h2 id="t-mes" tabindex="-1"><span data-etiqueta="Mi mes:">Mi mes:</span> ${V.nombreMes(mesHoy)}</h2>
          <p class="grande"><span data-etiqueta="La tienda ya cobró:">La tienda ya cobró:</span> ${V.pesos(gana.mes)}</p>
          <p class="gana-mes"><span data-etiqueta="Tú ganas:">Tú ganas:</span> ${V.pesos(V.comisionMes(gana.mes))}</p>
          <ul class="escalones">${V.ESCALONES.map((x, i) => `<li${x.pct === voy ? ' class="voy"' : ''}><b>${x.pct} %</b><span>${Number.isFinite(x.hasta) ? `hasta ${V.pesos(x.hasta)}` : `más de ${V.pesos(V.ESCALONES[i - 1].hasta)}`}</span>
            ${x.pct === voy ? '<span class="fuerte" data-etiqueta="👈 Aquí vas">👈 Aquí vas</span>' : ''}</li>`).join('')}</ul>
          <p>${esc(V.textoEscalon(gana.mes))}</p><h3 class="sub" data-etiqueta="Semanas">Semanas</h3>
          ${[...actual.semanas].reverse().map((sem) => `<div class="semana-mes"><p class="fuerte">${V.semanaLegible(sem.desde, sem.hasta)}${sem.actual ? '<span data-etiqueta="· esta semana"> · esta semana</span>' : ''}</p>
            ${sem.cobrado > 0 ? `<p><span data-etiqueta="La tienda cobró:">La tienda cobró:</span> ${V.pesos(sem.cobrado)}</p><p><span data-etiqueta="Tu ganancia:">Tu ganancia:</span> ${V.pesos(sem.ganado)}</p>
            <p class="nota"><span data-etiqueta="Se paga el">Se paga el</span> ${V.diaLegible(sem.pago, ahora)}</p>` : '<p class="nota" data-etiqueta="Sin cobros">Sin cobros</p>'}</div>`).join('')}
          <h3 class="sub" data-etiqueta="Meses anteriores">Meses anteriores</h3><p class="nota" data-etiqueta="Todavía no hay meses anteriores.">Todavía no hay meses anteriores.</p>${volver}</dialog>`);
      }
      return cuerpo(html);
    },
    al: {
      mias(est) { est.vista = 'mias'; },
      chip(est, el) { est.abierto = el.dataset.clase; },
      ver(est, el) { est.venta = Number(el.dataset.folio); },
      mes(est) { est.mes = true; },
      cerrar(est) { est.venta = 0; est.mes = false; },
      'buscar-venta'(est) { est.buscado = est.q.replace(/\s+/g, ' ').trim(); est.otro = false; },
      'otro-mes'(est) { est.otro = true; est.buscado = est.q = ''; },
      salir(est) { est.otro = false; est.buscado = est.q = ''; },
      actualizar(est) { est.hora = Date.now(); },
    },
  },

  pago: {
    pasos: [
      { acc: 'pago', texto: 'Tu cliente ya transfirió. Toca «Ya me pagó: mandar comprobante».' },
      { acc: 'foto', texto: 'Sube la foto que te mandó tu cliente. Aquí toca «Usar foto de ejemplo».' },
      { acc: 'mandar', texto: 'La clave se llenó sola. Toca «Mandar a la tienda».' },
      { acc: 'entendido', texto: 'Lee el aviso verde y toca «Entendido».' },
    ],
    fin: 'Listo. La venta ahora dice «Pago enviado». La tienda lo revisa y, mientras tanto, la pieza no se vence.',
    inicio: () => ({ dlg: false, foto: false, clave: '', err: '', enviado: false, listo: false }),
    final: () => ({ dlg: false, foto: true, clave: CLAVE_EJEMPLO, err: '', enviado: true, listo: false }),
    vista(est) {
      const v = VENTAS[0], p = pedido(est.enviado ? { ...v, pago: 'pendiente' } : v);
      // Con el pago por revisar ya no se cancela aquí: como en la app, quedan solo «Avisarle».
      const botones = botonesMia(p, est.enviado ? '' : `<button type="button" class="principal" data-acc="pago" data-etiqueta="Ya me pagó: mandar comprobante">Ya me pagó: mandar comprobante</button>
        <button type="button" class="peligro" data-etiqueta="Cancelar venta">Cancelar venta</button>`);
      const base = (est.listo ? resultado(`${etiqueta('✓ Listo. La tienda revisa el pago de')} ${esc(p.cliente)}.`, false, entendido) : '')
        + nav('mias') + unaVenta(p, botones);
      if (!est.dlg) return cuerpo(base);
      return cuerpo(base, `<dialog open aria-labelledby="t-pago"><h2 id="t-pago" tabindex="-1" data-etiqueta="Mandar el comprobante">Mandar el comprobante</h2>
        <p class="grande">${esc(p.cliente)} · ${esc(p.lineas[0].nombre)} · ${V.pesos(p.subtotal + p.envio)}</p>
        <form data-acc="mandar">
          <label data-etiqueta="Foto del comprobante">Foto del comprobante</label>
          ${est.foto ? `<div class="comprobante" role="img" aria-label="Foto de ejemplo de un comprobante de transferencia">Transferencia enviada ✓<br>${V.pesos(p.subtotal + p.envio)}<br>Clave de rastreo:<br><mark>${CLAVE_EJEMPLO}</mark><br>Número de referencia: 0000001</div>
          <p class="aviso" role="status" data-etiqueta="Leí la clave de rastreo del comprobante. Compárala y corrígela si hace falta.">Leí la clave de rastreo del comprobante. Compárala y corrígela si hace falta.</p>`
            : '<button type="button" class="ayuda-practica" data-acc="foto">📷 Usar foto de ejemplo</button><p class="nota">Solo práctica: aquí no se sube tu foto de verdad.</p>'}
          <label for="p-clave" data-etiqueta="Clave de rastreo">Clave de rastreo</label><input id="p-clave" name="clave" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(est.clave)}">
          <p class="nota" data-etiqueta="Viene en el comprobante de tu cliente. No es el «número de referencia».">Viene en el comprobante de tu cliente. No es el «número de referencia».</p>
          <p class="nota" data-etiqueta="Manda la foto, la clave o las dos. La tienda revisa el pago y lo registra. Mientras tanto la pieza no se vence.">Manda la foto, la clave o las dos. La tienda revisa el pago y lo registra. Mientras tanto la pieza no se vence.</p>
          <p class="aviso error" role="status">${est.err ? `<span data-etiqueta="Sube la foto del comprobante o escribe la clave de rastreo.">${esc(est.err)}</span>` : ''}</p>
          <div class="acciones"><button class="principal" type="submit" data-etiqueta="Mandar a la tienda">Mandar a la tienda</button><button type="button" data-acc="volver" data-etiqueta="Volver">Volver</button></div>
        </form></dialog>`);
    },
    al: {
      pago(est) { est.dlg = true; est.err = ''; },
      foto(est) { Object.assign(est, { foto: true, clave: CLAVE_EJEMPLO, err: '' }); },
      mandar(est) {
        if (!est.foto && !est.clave.trim()) { est.err = 'Sube la foto del comprobante o escribe la clave de rastreo.'; return false; }
        Object.assign(est, { dlg: false, enviado: true, listo: true, err: '' });
      },
      volver(est) { est.dlg = false; },
      entendido(est) { est.listo = false; },
    },
  },

  cancelar: {
    pasos: [
      { acc: 'cancelar', texto: 'Toca «Cancelar venta».' },
      { acc: 'si', texto: 'Toca «Sí, cancelar».' },
      { acc: 'entendido', texto: 'Lee el aviso verde y toca «Entendido».' },
    ],
    fin: '¡Listo! La venta pasó a «Anteriores» y la pieza volvió a la venta.',
    inicio: () => ({ dlg: false, cancelada: false, aviso: false }),
    final: () => ({ dlg: false, cancelada: true, aviso: false }),
    vista(est) {
      const v = VENTAS[0], p = pedido(est.cancelada ? { ...v, estado: 'cancelado' } : v);
      const botones = est.cancelada ? '' : botonesMia(p, '<button type="button" class="peligro" data-acc="cancelar" data-etiqueta="Cancelar venta">Cancelar venta</button>');
      const base = (est.aviso ? resultado(`✓ Venta a ${esc(p.cliente)} ${etiqueta('cancelada. La pieza volvió a la venta.')}`, false, entendido) : '')
        + nav('mias') + unaVenta(p, botones);
      if (!est.dlg) return cuerpo(base);
      return cuerpo(base, `<dialog open aria-labelledby="t-canc"><h2 id="t-canc" tabindex="-1"><span data-etiqueta="¿Cancelar la venta a">¿Cancelar la venta a</span> ${esc(p.cliente)}?</h2>
        <p data-etiqueta="La pieza vuelve a estar en venta.">La pieza vuelve a estar en venta.</p>
        <div class="acciones"><button type="button" class="peligro" data-acc="si" data-etiqueta="Sí, cancelar">Sí, cancelar</button><button type="button" data-acc="no" data-etiqueta="No, dejarla">No, dejarla</button></div></dialog>`);
    },
    al: {
      cancelar(est) { est.dlg = true; },
      si(est) { Object.assign(est, { dlg: false, cancelada: true, aviso: true }); },
      no(est) { est.dlg = false; },
      entendido(est) { est.aviso = false; },
    },
  },

  anotar: {
    pasos: [
      { acc: 'anotar', texto: 'Solo preguntó, todavía no la quiere. Toca «Anotar a un cliente».' },
      { acc: 'llenar', texto: 'Escribe su nombre. Aquí toca «Llenar con ejemplo».' },
      { acc: 'guardar', texto: 'Toca «Guardar».' },
      { acc: 'preguntaron', texto: 'Toca «Preguntaron» para ver a quién anotaste.' },
    ],
    fin: 'Ahí está. La pieza sigue en venta. Si te dice «la quiero», toca «Ya la vendí» y la apartas.',
    inicio: () => ({ dlg: false, cliente: '', tel: '', nota: '', guardada: false, listo: false, vista: 'piezas' }),
    final: () => ({ dlg: false, cliente: 'Flor Ejemplo', tel: '444 123 4567', nota: 'Pregunta si hay talla M', guardada: true, listo: false, vista: 'interesados' }),
    vista(est) {
      const p = PIEZAS.c;
      if (est.vista === 'interesados') return cuerpo(nav('interesados') + '<p class="nota" data-etiqueta="Los que preguntaron en los últimos 7 días.">Los que preguntaron en los últimos 7 días.</p>'
        + (est.guardada ? `<article class="mia"><h3>${esc(est.cliente)}</h3><div><span class="chip ok" data-etiqueta="✓ Disponible">✓ Disponible</span></div>
          <p>${p.codigo} · ${esc(p.nombre)} · ${V.pesos(p.precio)}</p><p class="nota">${V.horaLegible(AHORA)}</p>${est.nota ? `<p>${esc(est.nota)}</p>` : ''}
          <div class="acciones-mia">${est.tel ? '<button type="button" data-etiqueta="WhatsApp">WhatsApp</button>' : ''}<button type="button" class="principal" data-etiqueta="Ya la vendí">Ya la vendí</button><button type="button" data-etiqueta="Descartar">Descartar</button></div></article>`
          : '<p data-etiqueta="Nadie ha preguntado todavía.">Nadie ha preguntado todavía.</p>'));
      const base = (est.listo ? resultado(etiqueta('✓ Anotado. La pieza sigue en venta.'), false, entendido) : '') + nav() + pieza(p);
      if (!est.dlg) return cuerpo(base);
      return cuerpo(base, `<dialog open aria-labelledby="t-anotar"><h2 id="t-anotar" tabindex="-1" data-etiqueta="Anotar a un cliente">Anotar a un cliente</h2><p>${p.codigo} · ${esc(p.nombre)}</p>
        <form data-acc="guardar">
          <label for="a-cliente" data-etiqueta="Nombre del cliente">Nombre del cliente</label><input id="a-cliente" name="cliente" maxlength="80" required autocomplete="off" value="${esc(est.cliente)}">
          <label for="a-tel" data-etiqueta="WhatsApp (opcional, 10 dígitos)">WhatsApp (opcional, 10 dígitos)</label><input id="a-tel" name="tel" type="tel" inputmode="tel" maxlength="24" autocomplete="off" value="${esc(est.tel)}">
          <label for="a-nota" data-etiqueta="Nota (opcional)">Nota (opcional)</label><textarea id="a-nota" name="nota" rows="2" maxlength="500">${esc(est.nota)}</textarea>
          <button type="button" class="ayuda-practica" data-acc="llenar">Llenar con ejemplo</button>
          <p class="aviso" role="status" data-etiqueta="Solo lo anotas. La pieza sigue en venta.">Solo lo anotas. La pieza sigue en venta.</p>
          <div class="acciones"><button class="principal" type="submit" data-etiqueta="Guardar">Guardar</button><button type="button" data-acc="volver" data-etiqueta="Volver">Volver</button></div>
        </form></dialog>`);
    },
    al: {
      anotar(est) { est.dlg = true; },
      llenar(est) { Object.assign(est, { cliente: 'Flor Ejemplo', tel: '444 123 4567', nota: 'Pregunta si hay talla M' }); },
      guardar(est) {
        if (!est.cliente.trim()) return false;
        Object.assign(est, { dlg: false, guardada: true, listo: true });
      },
      volver(est) { est.dlg = false; },
      entendido(est) { est.listo = false; },
      preguntaron(est) { if (!est.guardada) return false; Object.assign(est, { vista: 'interesados', listo: false }); },
    },
  },
};

/* ---------- avance: qué tareas ya hizo (solo en este teléfono; sin memoria funciona igual) ---------- */
const TAREAS = [...document.querySelectorAll('.tarea')], IDS = TAREAS.map((s) => s.id);
let hechas = new Set();
try { hechas = new Set(JSON.parse(localStorage.getItem('manual-hechas') || '[]').filter((id) => IDS.includes(id))); } catch { /* sin memoria */ }
function pintarAvance() {
  for (const a of document.querySelectorAll('.indice a')) {
    const id = a.getAttribute('href').slice(1), b = a.querySelector('b');
    a.classList.toggle('ok', hechas.has(id));
    if (hechas.has(id)) { b.textContent = '✓'; b.setAttribute('aria-label', 'Ya la hiciste'); }
  }
  const n = hechas.size;
  document.getElementById('progreso').hidden = n === 0;
  document.getElementById('progreso-txt').textContent = `Llevas ${n} de ${IDS.length}`;
  document.getElementById('progreso-barra').style.width = `${Math.round(100 * n / IDS.length)}%`;
  document.getElementById('todo-listo').hidden = n < IDS.length;
}
function marcar(id) {
  if (hechas.has(id)) return;
  hechas.add(id);
  try { localStorage.setItem('manual-hechas', JSON.stringify([...hechas])); } catch { /* sin memoria */ }
  pintarAvance();
}

/* ---------- motor: un paso a la vez ---------- */
const motores = [], motorDe = {};
const enPantalla = (el) => { const r = el.getBoundingClientRect(); return r.top >= 8 && r.bottom <= innerHeight - 170; };
const suave = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
function montar(id, def) {
  const sec = document.getElementById(id), n = def.pasos.length, sig = sec.nextElementSibling?.id;
  sec.querySelector('.objetivo').insertAdjacentHTML('afterend', `<div class="telefono"><div class="franja">PRÁCTICA: no se manda nada de verdad</div><div class="pantalla"></div></div>
    <div class="barra-paso"><div class="puntos" aria-hidden="true">${'<i></i>'.repeat(n)}</div><p class="paso-texto" role="status" aria-live="polite"></p><div class="barra-fin"></div></div>
    <ol class="solo-imprimir">${[...def.pasos.map((p) => p.texto), def.fin].map((t) => `<li>${esc(t)}</li>`).join('')}</ol>`);
  sec.insertAdjacentHTML('beforeend', `<div class="ctl-fila"><button type="button" class="ctl repetir">↺ Repetir</button>${sig ? `<a class="ctl sig" href="#${sig}">Siguiente tarea →</a>` : ''}</div>`);
  const marco = sec.querySelector('.pantalla'), barra = sec.querySelector('.barra-paso'), pie = sec.querySelector('.paso-texto'), fin = sec.querySelector('.barra-fin');
  const puntos = [...sec.querySelectorAll('.puntos i')];
  let est, paso = 0, pista = false, reloj = 0, foco = '';
  const esperar = (ms, fn) => { clearTimeout(reloj); reloj = setTimeout(() => { fn(est); pintar(true); }, ms); };
  function pintar(mover = false) {
    marco.innerHTML = def.vista(est);
    const actual = def.pasos[paso];
    let blanco = actual && marco.querySelector(`[data-acc="${actual.acc}"]${actual.sel ?? ''}`);
    if (blanco?.tagName === 'FORM') blanco = blanco.querySelector('[type=submit]');   // se toca el botón, no todo el formulario
    blanco = blanco?.closest('.resaltable') ?? blanco;
    blanco?.classList.add('aqui');
    barra.classList.toggle('mal', pista);
    barra.classList.toggle('fin', !actual);
    puntos.forEach((p, i) => { p.className = i < paso ? 'ya' : i === paso ? 'hoy' : ''; });
    pie.textContent = (pista ? 'Ese botón aquí no hace nada. ' : '') + (actual ? `Paso ${paso + 1} de ${n}: ${actual.texto}` : def.fin);
    fin.innerHTML = !actual && sig ? `<a class="ctl sig" href="#${sig}">Siguiente tarea →</a>` : '';
    const titulo = marco.querySelector('dialog h2');
    if (titulo && titulo.id !== foco) titulo.focus({ preventScroll: true });
    foco = titulo?.id ?? '';
    // Lo que sigue queda a la vista: en un teléfono la réplica es más alta que la pantalla.
    if (mover && blanco && !enPantalla(blanco)) blanco.scrollIntoView({ block: 'center', behavior: suave() });
  }
  function actuar(el) {
    pista = false;
    // Una casilla ya cambió cuando llega el clic: su `sel` (:not(:checked)) solo sirve para resaltar la siguiente, no para reconocer el toque.
    const j = def.pasos.findIndex((s, i) => i >= paso && el.matches(`[data-acc="${s.acc}"]${el.type === 'checkbox' ? '' : s.sel ?? ''}`));
    const accion = def.al[el.dataset.acc];
    if (!accion && j < 0) pista = true;
    else if ((accion ? accion(est, el, esperar) : true) !== false && j >= 0) paso = j + 1;
    if (paso >= n && !sec.classList.contains('hecha')) { sec.classList.add('hecha'); marcar(id); }
    pintar(true);
  }
  marco.addEventListener('click', (e) => {
    const el = e.target.closest('[data-acc]');
    if (el && el.tagName !== 'FORM') actuar(el);
    else if (!el && e.target.closest('button, a')) { pista = true; pintar(); }
  });
  marco.addEventListener('submit', (e) => { e.preventDefault(); const f = e.target.closest('[data-acc]'); if (f) actuar(f); });
  marco.addEventListener('input', (e) => { if (e.target.name) est[e.target.name] = e.target.value; });
  marco.addEventListener('change', (e) => { if (e.target.name) est[e.target.name] = e.target.value; if (e.target.dataset.render) pintar(); });
  const poner = (nuevo, np) => { clearTimeout(reloj); est = nuevo; paso = np; pista = false; foco = ''; pintar(); };
  const m = { reiniciar: () => { sec.classList.remove('hecha'); poner(def.inicio(), 0); }, finalizar: () => poner(def.final(), n) };
  sec.querySelector('.repetir').addEventListener('click', () => { m.reiniciar(); marco.closest('.telefono').scrollIntoView({ block: 'nearest' }); });
  m.reiniciar();
  motores.push(m);
  motorDe[id] = m;
}

if (V) {
  for (const [id, def] of Object.entries(DEFS)) montar(id, def);
  // Al imprimir, cada tarjeta se ve en su estado final y sin botones.
  addEventListener('beforeprint', () => motores.forEach((m) => m.finalizar()));
  addEventListener('afterprint', () => motores.forEach((m) => m.reiniciar()));

  /* Cuánto ganas (#997): se toca lo vendido en el mes y salen la ganancia y su desglose, con los escalones de la app (vender.js). */
  const calc = document.getElementById('calc'), gradas = [...document.querySelectorAll('#escalera div')];
  let mes = 10_000_000;
  const cuenta = () => {
    const tramos = V.tramosMes(mes);
    for (const b of calc.querySelectorAll('[data-mes]')) b.setAttribute('aria-pressed', String(Number(b.dataset.mes) === mes));
    gradas.forEach((grada, i) => grada.classList.toggle('ya', i < tramos.length));
    document.getElementById('calc-gana').textContent = V.pesos(V.comisionMes(mes));
    document.getElementById('calc-tramos').innerHTML = tramos.map((t, i) =>
      `<li><b>${t.pct} %</b> de los ${i ? 'siguientes' : 'primeros'} ${V.pesos(t.base)} = ${V.pesos(Math.round(t.base * t.pct / 100))}</li>`).join('');
    document.getElementById('calc-pieza').textContent = `Tu siguiente pieza de $200 te deja ${V.pesos(V.comisionMes(mes + 20000) - V.comisionMes(mes))}.`;
  };
  calc.addEventListener('click', (e) => { const b = e.target.closest('[data-mes]'); if (b) { mes = Number(b.dataset.mes); cuenta(); } });
  calc.hidden = false;
  cuenta();
} else {
  // Sin vender.js no hay réplica: se muestran los pasos como texto fijo.
  document.getElementById('aviso-modulo').hidden = false;
  document.body.classList.add('sin-practica');
  for (const [id, def] of Object.entries(DEFS)) {
    const sec = document.getElementById(id);
    sec.insertAdjacentHTML('beforeend', `<ol class="solo-imprimir">${[...def.pasos.map((p) => p.texto), def.fin].map((t) => `<li>${esc(t)}</li>`).join('')}</ol>`);
  }
}

/* La pregunta de la tarea 11: la regla que más se confunde. */
const quiz = document.getElementById('quiz'), respuesta = document.getElementById('quiz-r');
quiz.hidden = false;
quiz.addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]');
  if (!b) return;
  const bien = b.dataset.r === 'si';
  respuesta.className = bien ? 'si' : 'no';
  respuesta.textContent = bien ? '✓ Sí. Paga a la tienda: en caja al recoger o por transferencia.' : '✕ No. Tu cliente nunca te paga a ti. Paga a la tienda.';
  for (const x of quiz.querySelectorAll('[data-r]')) x.setAttribute('aria-pressed', String(x === b));
  if (bien) marcar('ganancia');
});

/* ---------- una tarea por pantalla: #tarea abre esa sola; sin # (o #inicio) se ve el índice ---------- */
function ver() {
  const id = location.hash.slice(1), una = IDS.includes(id);
  document.body.classList.toggle('una', una);
  for (const s of TAREAS) s.classList.toggle('fuera', !una || s.id !== id);
  document.getElementById('inicio').classList.toggle('fuera', una);
  document.getElementById('volver').classList.toggle('fuera', !una);
  if (!una) return;
  motorDe[id]?.reiniciar();
  if (id === 'ayuda') marcar(id);
  scrollTo(0, 0);
}
addEventListener('hashchange', ver);
pintarAvance();
ver();
