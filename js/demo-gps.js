/* Sólo en la demo: auto de prueba cuando el equipo no da una ubicación en Bahía Blanca (PC, permiso
   bloqueado o alguien probando desde otra ciudad). Recorre la ruta real del viaje. En la suite real no hace nada. */
(function () {
  if (!/^livre-demo-/.test(location.hostname)) return;
  const REAL = navigator.geolocation;
  const HOME = [-38.7183, -62.2663];
  const SPEED = 14; // metros por segundo
  const WAIT_MS = 3000;
  const STREET = [[-38.71838,-62.26422],[-38.71831,-62.26413],[-38.71829,-62.26411],[-38.71827,-62.26407],[-38.71825,-62.26405],[-38.7182,-62.26399],[-38.71819,-62.26398],[-38.71817,-62.26397],[-38.71815,-62.26397],[-38.71813,-62.26398],[-38.71804,-62.26401],[-38.71798,-62.26394],[-38.71779,-62.26372],[-38.71776,-62.26368],[-38.71771,-62.26362],[-38.71684,-62.26261],[-38.71691,-62.26253],[-38.7174,-62.26193],[-38.71773,-62.26152],[-38.71867,-62.26046],[-38.71958,-62.25938],[-38.72049,-62.25824],[-38.72138,-62.25715],[-38.72229,-62.25605],[-38.72293,-62.25525],[-38.72394,-62.25525],[-38.72415,-62.25531],[-38.7248,-62.25527],[-38.72494,-62.25517],[-38.72516,-62.2549],[-38.7254,-62.25483],[-38.72731,-62.25462],[-38.72829,-62.25461],[-38.72965,-62.25458],[-38.72969,-62.25455],[-38.72971,-62.25451],[-38.72973,-62.25446],[-38.72974,-62.25441],[-38.72975,-62.25434],[-38.72975,-62.25399],[-38.72975,-62.25366],[-38.72975,-62.25326],[-38.72992,-62.25326],[-38.73023,-62.25326],[-38.73027,-62.25325],[-38.73031,-62.25323],[-38.73035,-62.25321],[-38.73038,-62.25317],[-38.73047,-62.25307],[-38.73082,-62.25261],[-38.73085,-62.25257],[-38.7319,-62.25119],[-38.73197,-62.25111],[-38.73203,-62.25104],[-38.73208,-62.25098],[-38.73215,-62.25092],[-38.73224,-62.25084],[-38.73235,-62.25076],[-38.7325,-62.25065],[-38.73257,-62.25059],[-38.73264,-62.25052],[-38.73271,-62.25043],[-38.73314,-62.2498],[-38.73348,-62.2493],[-38.73354,-62.24923],[-38.7336,-62.24916],[-38.73366,-62.24911],[-38.73374,-62.24906],[-38.73385,-62.24902],[-38.73392,-62.24897],[-38.73398,-62.24892],[-38.73404,-62.24886],[-38.7341,-62.24878],[-38.73415,-62.24871],[-38.73419,-62.24862],[-38.73426,-62.24841],[-38.7343,-62.2483],[-38.73435,-62.2482],[-38.73441,-62.2481],[-38.73449,-62.24799],[-38.73482,-62.24838],[-38.73494,-62.24854],[-38.73467,-62.24889],[-38.73467,-62.2489]];
  const meters = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));
  const near = c => meters(HOME, [c.latitude, c.longitude]) < 60000;
  const fix = () => ({ coords: { latitude: car[0], longitude: car[1], accuracy: 8, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() });

  let car = STREET[Math.floor(Math.random() * STREET.length)].slice();
  let path = STREET, step = 0, dir = 1, source = null, last = Date.now();
  let simulated = null; // null: todavía no se sabe; true: auto de prueba; false: ubicación del equipo
  const watchers = new Map();
  let nextId = 1;

  const closest = points => points.reduce((best, p, i) => (meters(car, p) < meters(car, points[best]) ? i : best), 0);
  function drive(distance, loop) {
    while (distance > 0) {
      if (step < 0 || step >= path.length) {
        if (!loop) return;
        dir = -dir;
        step = dir > 0 ? 0 : path.length - 1;
      }
      const to = path[step], left = meters(car, to);
      if (left > distance) {
        car = [car[0] + (to[0] - car[0]) * distance / left, car[1] + (to[1] - car[1]) * distance / left];
        return;
      }
      distance -= left;
      car = to.slice();
      step += dir;
    }
  }
  function tick() {
    const seconds = Math.min((Date.now() - last) / 1000, 5);
    last = Date.now();
    if (!simulated) return;
    const trip = typeof selected === 'undefined' ? null : selected;
    if (trip?.is_street && trip.status === 'in_progress') {
      // Viaje de la calle: no hay destino, va y viene por la última calle recorrida.
      if (source !== trip.id) { source = trip.id; dir = 1; step = closest(path); }
      drive(SPEED * seconds, true);
    } else if (trip && ['assigned', 'in_progress'].includes(trip.status)) {
      const phase = trip.status === 'assigned' ? 'pickup' : 'trip';
      const points = routeLayers?.[phase]?.points;
      if (points?.length > 1 && String(routeLayers[phase].summary?.trip_id) === String(trip.id)) {
        if (source !== points) {
          source = points; path = points; dir = 1; step = closest(points);
          // Tocó un botón antes de llegar: el auto aparece en la ruta, no la cruza en línea recta.
          if (meters(car, points[step]) > 60) { car = points[step].slice(); lastAcceptedGpsPosition = null; }
        }
        drive(SPEED * seconds, false);
      }
    }
    watchers.forEach(w => w.ok(fix()));
  }
  setInterval(tick, 2000);

  const ask = (ok, options) => {
    if (simulated) { setTimeout(() => ok(fix()), 0); return; }
    let done = false;
    const use = real => { if (done) return; done = true; simulated = !real; ok(real || fix()); };
    // Si ya venía dando ubicación real, una lectura lenta no lo pasa al auto de prueba.
    setTimeout(() => { if (simulated === null) use(null); }, WAIT_MS);
    if (!REAL) { use(null); return; }
    REAL.getCurrentPosition(p => use(near(p.coords) ? p : null), e => { if (simulated === null || e.code === 1) use(null); }, options);
  };
  const demoGeolocation = {
    getCurrentPosition: (ok, _fail, options) => ask(ok, options),
    watchPosition(ok, fail, options) {
      const id = nextId++;
      const watcher = { ok, real: null };
      watchers.set(id, watcher);
      if (REAL) watcher.real = REAL.watchPosition(p => { if (simulated === false && near(p.coords)) ok(p); }, e => { if (simulated === false) fail?.(e); }, options);
      ask(ok, options);
      return id;
    },
    clearWatch(id) {
      const watcher = watchers.get(id);
      if (watcher?.real != null) REAL.clearWatch(watcher.real);
      watchers.delete(id);
    },
  };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: demoGeolocation });

  // «No aceptar»: se avisa al servidor de la demo para que lo tome enseguida otro auto.
  addEventListener('load', () => {
    const remember = window.rememberRejectedTrip;
    window.rememberRejectedTrip = id => {
      fetch(`${API}/demo/trips/${encodeURIComponent(id)}/dismiss`, { method: 'POST', headers: h() }).catch(() => {});
      return remember(id);
    };
  });
})();
