// #1259: «No la encuentro» en un apartado que no es en línea. La usan /avisos y /pedidos. Primero se ofrece otra pieza; si el cliente no
// quiere, lo pagado queda como saldo a favor. El servidor decide y guarda; aquí solo se pregunta. El mismo `id` en cada reintento.
export async function abrirNoEncontrada({ folio, productoId, alTerminar, alFallar }) {
  const ruta = `/api/avisos/pedidos/${folio}/${encodeURIComponent(productoId)}/faltante`;
  let datos;
  try {
    const r = await fetch(ruta);
    datos = await r.json();
    if (!r.ok) return alFallar(datos.error ?? `Error ${r.status}`);
  } catch {
    return alFallar('Sin red: intenta otra vez.');
  }
  const id = crypto.randomUUID();
  const el = (tag, atributos = {}, texto = '') => Object.assign(document.createElement(tag), atributos, { textContent: texto });
  const caja = (className, ...hijos) => { const nodo = el('div', { className }); nodo.append(...hijos); return nodo; };
  const dialogo = el('dialog', { className: 'hoja' });
  dialogo.setAttribute('aria-labelledby', 'no-encontrada-titulo');
  const codigo = el('input', { id: 'no-encontrada-codigo', autocomplete: 'off', placeholder: 'Escanea o escribe el código' });
  const aviso = el('p', { className: 'aviso', role: 'status' });
  const decir = (texto, tono = 'mal') => { aviso.className = `aviso ${tono}`; aviso.textContent = texto; };
  const cambiar = el('button', { type: 'button', className: 'btn btn-navy' }, 'Cambiar por esta pieza');
  const sinOtra = el('button', { type: 'button', className: 'btn btn-ghost' }, 'No quiere otra');
  const regresar = el('button', { type: 'button', className: 'btn btn-ghost' }, 'Regresar');
  cambiar.style.flex = '1 0 100%';
  sinOtra.style.flex = regresar.style.flex = '1';
  const enviar = async (cuerpo) => {
    cambiar.disabled = sinOtra.disabled = true;
    decir('Guardando…', '');
    try {
      const r = await fetch(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, ...cuerpo }) });
      const d = await r.json();
      if (r.ok) {
        dialogo.close();
        return alTerminar(d.cancelado ? (d.saldo ? `P-${folio} cancelado. Lo pagado quedó como saldo a favor por 1 mes: se usa en caja con P-${folio}. No entregues efectivo.` : `P-${folio} cancelado: no tenía pagos.`)
          : `P-${folio} actualizado. Falta por pagar $${(d.faltante / 100).toFixed(2)}.`);
      }
      decir(d.error ?? `Error ${r.status}`);
    } catch {
      decir('Sin respuesta. Toca el mismo botón otra vez: no se registra dos veces.');
    }
    cambiar.disabled = sinOtra.disabled = false;
  };
  cambiar.addEventListener('click', () => (codigo.value.trim() ? enviar({ sustituto: codigo.value }) : decir('Escribe el código de la otra pieza.')));
  sinOtra.addEventListener('click', () => {
    if (confirm(datos.otras ? '¿Ya le ofreciste otra y no la quiere? Se quita esta pieza y su dinero se queda en el apartado.'
      : '¿Ya le ofreciste otra y no la quiere? Se cancela el apartado y lo pagado queda como saldo a favor.')) enviar({ sin_otra: true });
  });
  regresar.addEventListener('click', () => dialogo.close());
  dialogo.addEventListener('close', () => dialogo.remove());
  const pie = caja('hoja-pie', cambiar, sinOtra, regresar);
  pie.style.flexWrap = 'wrap';
  dialogo.append(
    caja('hoja-cabeza', el('h2', { id: 'no-encontrada-titulo' }, `No la encuentro · P-${folio}`)),
    caja('hoja-cuerpo', el('p', {}, `${datos.codigo} · ${datos.nombre}`),
      el('p', {}, `Ofrece primero otra pieza a ${datos.cliente} (WhatsApp ${datos.telefono}).`),
      caja('campo', el('label', { htmlFor: 'no-encontrada-codigo' }, 'Código de la otra pieza'), codigo), aviso),
    pie,
  );
  document.body.append(dialogo);
  dialogo.showModal();
}
