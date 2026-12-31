/* Carga la escena 3D sólo cuando hace falta, y arma los autos de los mapas. Es el mismo archivo en pasajeros, conductor y panel.
   LivreScene.load() · LivreScene.follow(contenedor, dueño, etapa, opciones): la escena existe mientras el dueño está a la vista. */
(function () {
  const source = new URL('livre-3d.js?v=3', document.currentScript.src).href;
  let loading = null;
  const load = () => (loading ||= import(source).catch(() => { loading = null; return null; }));

  function follow(host, owner, stage, { when = el => !el.hidden && !el.classList.contains('hidden'), leave = 600, ...options } = {}) {
    if (!host || !owner) return;
    let live = null, wanted = false, closing = 0;
    async function check() {
      const show = when(owner);
      if (show === wanted) return;
      wanted = show;
      clearTimeout(closing);
      if (!show) { closing = setTimeout(() => { live?.destroy(); live = null; }, leave); return; }
      if (live) return;
      const lib = await load();
      if (lib && wanted && !live) live = lib.mount(host, stage, options);
    }
    new MutationObserver(check).observe(owner, { attributes: true, attributeFilter: ['class', 'hidden'] });
    // La pantalla aparece primero; la escena se suma apenas el equipo queda libre.
    (window.requestIdleCallback || (fn => setTimeout(fn, 200)))(check, { timeout: 800 });
  }

  const pictures = new URL('vendor/3d-2/', document.currentScript.src).href;
  const PAINTS = ['blanco', 'gris', 'plata', 'negro', 'azul', 'celeste', 'rojo', 'bordo', 'verde', 'amarillo', 'naranja', 'beige', 'dorado', 'marron'];
  /* Color cargado en la ficha («Gris Plata», «NEGRO») → color dibujado. Sin dato, blanco. */
  function paint(name) {
    const words = String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/);
    return PAINTS.find(p => words.includes(p)) || (words.includes('plateado') ? 'plata' : 'blanco');
  }
  /* Auto visto desde arriba, girado según hacia dónde va, con un anillo del color del estado. */
  const mapCar = ({ color, heading = 42, ring = '#e8003d' } = {}) => `<span class="lv-car" style="--ring:${ring}"><img src="${pictures}mapa-${paint(color)}.webp" alt="" draggable="false" style="transform:rotate(${Math.round(Number(heading) || 0)}deg)"></span>`;
  const sideCar = color => `<img class="lv-car-side" src="${pictures}lado-${paint(color)}.webp" alt="" loading="lazy">`;
  // Puntos del recorrido: salida blanca y destino rojo, igual que en las tarjetas del viaje.
  const START = '<svg xmlns="http://www.w3.org/2000/svg" width="38" height="38" viewBox="0 0 38 38"><circle cx="19" cy="19" r="18" fill="#fff" fill-opacity=".22"/><circle cx="19" cy="19" r="11" fill="#fff"/><circle cx="19" cy="19" r="5" fill="#111317"/></svg>';
  const END = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="46" viewBox="0 0 36 46"><ellipse cx="18" cy="43.5" rx="7" ry="2.3" fill="#000" fill-opacity=".35"/><path d="M18 2C9.7 2 3 8.6 3 16.8 3 27.4 18 43 18 43s15-15.6 15-26.2C33 8.6 26.300 2 18 2z" fill="#e8003d" stroke="#fff" stroke-width="2"/><rect x="12.500" y="11" width="11" height="11" rx="3" fill="#fff"/></svg>';
  window.LivreScene = { load, follow, paint, mapCar, sideCar, START, END };
})();
