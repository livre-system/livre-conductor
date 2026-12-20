/* Livre · sonidos de la interfaz (iPhone, Android y computadora).
   Sonidos: SND (snd.dev, Dentsu), de uso libre incluso comercial.
   Un solo AudioContext que se habilita con el primer toque: así suenan
   los botones y los avisos también en Safari. */
(function () {
  if (window.LivreSound) return;
  var base = (document.currentScript && document.currentScript.dataset.base) || 'assets/audio/';
  var FILES = { tap: 'snd-tap.mp3', message: 'snd-mensaje.mp3', assigned: 'snd-asignado.mp3' };
  var options = { tapEnabled: function () { return true; }, volume: function () { return 1; } };
  var ctx = null;
  var buffers = {};
  function context() {
    try {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      if (!ctx) ctx = new C();
      if (ctx.state !== 'running') { var p = ctx.resume(); if (p && p.catch) p.catch(function () {}); }
      return ctx;
    } catch (_) { return null; }
  }
  function urlFor(name) { return FILES[name] ? base + FILES[name] : name; }
  function load(name) {
    var url = urlFor(name);
    if (buffers[url]) return buffers[url];
    var c = context();
    if (!c) return Promise.resolve(null);
    buffers[url] = fetch(url).then(function (r) { return r.arrayBuffer(); }).then(function (data) {
      return new Promise(function (resolve, reject) { c.decodeAudioData(data, resolve, reject); });
    }).catch(function () { delete buffers[url]; return null; });
    return buffers[url];
  }
  // Canales: un sonido nuevo en el mismo canal corta el anterior (ej. probar tonos).
  var channels = {};
  function stop(channel) {
    var current = channels[channel];
    if (current) { try { current.stop(0); } catch (_) {} delete channels[channel]; }
  }
  function play(name, level, channel) {
    var c = context();
    if (!c) return false;
    var volume = (level == null ? 1 : level) * Math.max(0, Math.min(1, Number(options.volume()) || 0));
    if (volume <= 0) return true;
    load(name).then(function (buffer) {
      if (!buffer) return;
      // Si el iPhone "durmió" el audio (cambio de pestaña o de app), se despierta antes de sonar.
      var ready = c.state === 'running' ? Promise.resolve() : Promise.race([
        Promise.resolve(c.resume()).catch(function () {}),
        new Promise(function (resolve) { setTimeout(resolve, 500); })
      ]);
      return ready.then(function () { start(buffer); });
    });
    function start(buffer) {
      try {
        var source = c.createBufferSource();
        var gain = c.createGain();
        source.buffer = buffer;
        gain.gain.value = volume;
        source.connect(gain);
        gain.connect(c.destination);
        if (channel) {
          stop(channel);
          channels[channel] = source;
          source.onended = function () { if (channels[channel] === source) delete channels[channel]; };
        }
        source.start(0);
      } catch (_) {}
    }
    return true;
  }
  var unlocked = false;
  function unlock() {
    var c = context();
    if (!c) return;
    if (unlocked && c.state === 'running') return;
    try {
      var silent = c.createBufferSource();
      silent.buffer = c.createBuffer(1, 1, 22050);
      silent.connect(c.destination);
      silent.start(0);
      unlocked = c.state === 'running';
    } catch (_) {}
    Object.keys(FILES).forEach(load);
  }
  // Al volver a la pestaña o a la app, se reactiva el audio que el iPhone suspendió.
  function wake() {
    if (!ctx || document.visibilityState !== 'visible') return;
    if (ctx.state !== 'running') { var p = ctx.resume(); if (p && p.catch) p.catch(function () {}); }
  }
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('focus', wake);
  ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'keydown', 'click'].forEach(function (type) {
    document.addEventListener(type, unlock, { capture: true, passive: true });
  });
  var CLICKABLE = 'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="option"], [role="link"], summary, select, label, input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], input[type="range"], [onclick], [data-action], [data-go], [data-filter], [data-view]';
  function isClickable(target) {
    if (!target || !target.closest) return false;
    if (target.closest('.leaflet-container') && !target.closest('.leaflet-control, .leaflet-popup, .leaflet-marker-icon')) return false;
    var hit = target.closest(CLICKABLE);
    if (hit) return !(hit.disabled || hit.getAttribute('aria-disabled') === 'true');
    if (target.closest('input, textarea, [contenteditable="true"]')) return false;
    for (var el = target, i = 0; el && el !== document.body && i < 6; el = el.parentElement, i++) {
      try { if (getComputedStyle(el).cursor === 'pointer') return true; } catch (_) { return false; }
    }
    return false;
  }
  document.addEventListener('pointerdown', function (event) {
    if (event.button > 0 || !options.tapEnabled()) return;
    if (isClickable(event.target)) play('tap', 0.8);
  }, { capture: true, passive: true });
  window.LivreSound = {
    configure: function (next) { for (var k in next) options[k] = next[k]; },
    play: play,
    stop: stop,
    preload: function () { Object.keys(FILES).forEach(load); },
    isReady: function () { return !!ctx && ctx.state === 'running'; },
    isAvailable: function () { return !!ctx; }
  };
})();
