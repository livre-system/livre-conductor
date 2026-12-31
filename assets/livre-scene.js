/* Carga la escena 3D sólo cuando hace falta. Es el mismo archivo en pasajeros, conductor y panel.
   LivreScene.load() · LivreScene.follow(contenedor, dueño, etapa, opciones): la escena existe mientras el dueño está a la vista. */
(function () {
  const source = new URL('livre-3d.js?v=2', document.currentScript.src).href;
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
  window.LivreScene = { load, follow };
})();
