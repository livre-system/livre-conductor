/* Escenas 3D del conductor: la ciudad en el ingreso y el auto que se asoma sobre cada viaje nuevo.
   Durante el viaje no hay 3D: el mapa manda y se cuida la batería. */
(function () {
  const $ = id => document.getElementById(id);
  const sheet = $('sheet'), offer = $('offer3d');
  if (!window.LivreScene || !sheet) return;
  LivreScene.follow($('login3d'), $('loginView'), 'portada', { dark: true, fps: 30 });
  LivreScene.follow(offer, sheet, 'oferta', { when: el => el.classList.contains('alert-mode'), leave: 300, fps: 45 });
  // El auto se apoya en el borde de la tarjeta; si no hay lugar arriba, no se muestra.
  new ResizeObserver(() => {
    const height = sheet.offsetHeight;
    offer.style.bottom = `${height - 26}px`;
    offer.classList.toggle('no-room', window.innerHeight - height < 230);
  }).observe(sheet);
})();
