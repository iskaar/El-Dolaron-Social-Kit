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
  const dialogo = el('dialog');
  dialogo.style.maxWidth = '440px';
  const codigo = el('input', { autocomplete: 'off', placeholder: 'Escanea o escribe el código' });
  codigo.style.cssText = 'width:100%;font-size:18px;padding:10px;margin:4px 0 8px';
  const aviso = el('p', { role: 'status' });
  const cambiar = el('button', { type: 'button', className: 'boton relleno' }, 'Cambiar por esta pieza');
  const sinOtra = el('button', { type: 'button', className: 'boton' }, 'No quiere otra');
  const regresar = el('button', { type: 'button', className: 'boton' }, 'Regresar');
  for (const b of [cambiar, sinOtra, regresar]) b.style.cssText = 'display:block;width:100%;min-height:48px;margin-top:8px';
  const enviar = async (cuerpo) => {
    cambiar.disabled = sinOtra.disabled = true;
    aviso.textContent = 'Guardando…';
    try {
      const r = await fetch(ruta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, ...cuerpo }) });
      const d = await r.json();
      if (r.ok) {
        dialogo.close();
        return alTerminar(d.cancelado ? (d.saldo ? `P-${folio} cancelado. Lo pagado quedó como saldo a favor por 1 mes: se usa en caja con P-${folio}. No entregues efectivo.` : `P-${folio} cancelado: no tenía pagos.`)
          : `P-${folio} actualizado. Falta por pagar $${(d.faltante / 100).toFixed(2)}.`);
      }
      aviso.textContent = d.error ?? `Error ${r.status}`;
    } catch {
      aviso.textContent = 'Sin respuesta. Toca el mismo botón otra vez: no se registra dos veces.';
    }
    cambiar.disabled = sinOtra.disabled = false;
  };
  cambiar.addEventListener('click', () => (codigo.value.trim() ? enviar({ sustituto: codigo.value }) : (aviso.textContent = 'Escribe el código de la otra pieza.')));
  sinOtra.addEventListener('click', () => {
    if (confirm(datos.otras ? '¿Ya le ofreciste otra y no la quiere? Se quita esta pieza y su dinero se queda en el apartado.'
      : '¿Ya le ofreciste otra y no la quiere? Se cancela el apartado y lo pagado queda como saldo a favor.')) enviar({ sin_otra: true });
  });
  regresar.addEventListener('click', () => dialogo.close());
  dialogo.addEventListener('close', () => dialogo.remove());
  dialogo.append(
    el('h2', {}, `No la encuentro · P-${folio}`),
    el('p', {}, `${datos.codigo} · ${datos.nombre}`),
    el('p', {}, `Ofrece primero otra pieza a ${datos.cliente} (WhatsApp ${datos.telefono}).`),
    el('label', {}, 'Código de la otra pieza'), codigo, cambiar, sinOtra, regresar, aviso,
  );
  document.body.append(dialogo);
  dialogo.showModal();
}
