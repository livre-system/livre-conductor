/* Escena 3D de Livre: un auto en la ciudad. Es el mismo archivo en pasajeros, conductor y panel.
   mount(contenedor, etapa, { dark, fps, paint, plate }) → { set(etapa), car({ paint, plate }), destroy() }.
   Etapas: buscando, encamino, afuera, enviaje, llegaste, oferta y auto (sin ciudad, fondo transparente), portada, paseo (tira ancha) y ciudad (sin auto).
   Si el equipo no puede dibujar en 3D, o va lento, sigue con un video corto ya preparado. */
import * as THREE from './vendor/three-0.170.module.min.js';

const RED = 0xe8003d;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const mix = (a, b, k) => a + (b - a) * k;
// Todo se mueve en ciclos de 6 segundos: así los videos de respaldo se repiten sin saltos.
const TURN = Math.PI / 3;
const CITY = 48;
// Posición de cámara, punto al que mira y velocidad de cada etapa.
const STAGES = {
  buscando: { cam: [4.6, 2.7, 5.6], look: [0, .7, 0], speed: 0, spin: TURN / 2 },
  encamino: { cam: [5.2, 2.2, 5.4], look: [0, .8, -.2], speed: 8, spin: 0 },
  afuera: { cam: [3.9, 1.7, 4.5], look: [0, .8, 0], speed: 0, spin: 0 },
  enviaje: { cam: [2.5, 2.9, 7.6], look: [0, .9, -2.4], speed: 16, spin: 0 },
  llegaste: { cam: [0, 2.5, 8.6], look: [0, 1.55, 0], speed: 0, spin: TURN },
  oferta: { cam: [-4.2, 1.9, -5.6], look: [.35, .95, 0], speed: 0, spin: 0 },
  ciudad: { cam: [0, 4, 8], look: [0, 3.5, -8], speed: 8, spin: 0 },
  paseo: { cam: [7.6, 1.7, 3.6], look: [0, 1.35, 3.4], speed: 8, spin: 0 },
  auto: { cam: [-4, 1.7, -5], look: [0, .85, 0], speed: 0, spin: 0 },
  portada: { cam: [.9, 2.6, 8.6], look: [0, 2.1, -6], speed: 8, spin: 0 },
};
const PAINTS = { blanco: 0xf4f5f7, gris: 0x8d949e, plata: 0xc3c8cf, plateado: 0xc3c8cf, negro: 0x1b1d22, azul: 0x1f4fa8, celeste: 0x6fb1e0, rojo: 0xb3122b, bordo: 0x5e1020, verde: 0x1f6b4a, amarillo: 0xf0b91c, naranja: 0xe0661a, beige: 0xd2c4a5, dorado: 0xb99a5b, marron: 0x5a3d2b };
const paintOf = name => PAINTS[String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).find(word => PAINTS[word])] ?? PAINTS.blanco;

function box(w, h, d, material, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  return mesh;
}

// Perfil de costado con bordes redondeados: da la forma de auto sin cargar ningún modelo.
function profile(points, width, bevel, material) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, steps: 1 });
  geometry.translate(0, 0, -(width - bevel * 2) / 2);
  geometry.rotateY(Math.PI / 2); // el frente mira a -z
  return new THREE.Mesh(geometry, material);
}

function signTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 96;
  const g = canvas.getContext('2d');
  g.fillStyle = '#e8003d'; g.fillRect(0, 0, 256, 96);
  g.fillStyle = '#fff'; g.font = '900 64px Archivo, Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('LIVRE', 128, 52);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function plateTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 80;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 80);
  g.fillStyle = '#1c3f94'; g.fillRect(0, 0, 256, 16);
  g.fillStyle = '#111'; g.font = '800 50px Archivo, Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 50, 240);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function buildCar() {
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xf4f5f7, roughness: .28, metalness: .25 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x11161d, roughness: .08, metalness: .7 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: .8 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xc9ced6, roughness: .3, metalness: .8 });
  const red = new THREE.MeshStandardMaterial({ color: RED, roughness: .4 });
  car.add(profile([[-2, .42], [2, .42], [2.02, .78], [1.7, .98], [.95, 1.04], [-1.6, 1.06], [-2, .92]], 1.72, .1, paint));
  car.add(profile([[-1.5, 1.08], [1, 1.06], [.38, 1.56], [-1.02, 1.58]], 1.5, .07, glass));
  car.add(box(1.36, .07, 1.35, paint, 0, 1.66, .32));
  car.add(box(1.95, .1, 3.5, red, 0, .56, 0));
  [[.88, 1.25], [-.88, 1.25], [.88, -1.25], [-.88, -1.25]].forEach(([x, z]) => {
    const wheel = new THREE.Group();
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(.37, .37, .26, 28), dark);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(.21, .21, .28, 6), rim);
    tyre.rotation.z = disc.rotation.z = Math.PI / 2;
    wheel.add(tyre, disc);
    wheel.position.set(x, .37, z);
    wheel.userData.wheel = true;
    car.add(wheel);
  });
  const face = new THREE.MeshBasicMaterial({ map: signTexture() });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(.92, .3, .26), [red, red, red, red, face, face]);
  sign.position.set(0, 1.86, .2);
  car.add(sign);
  const head = new THREE.MeshBasicMaterial({ color: 0xfff4d6 });
  const tail = new THREE.MeshBasicMaterial({ color: 0xff1744 });
  const blink = new THREE.MeshBasicMaterial({ color: 0x5a3a10 });
  [-.62, .62].forEach(x => {
    car.add(box(.36, .13, .06, head, x, .8, -2.1), box(.34, .12, .06, tail, x, .84, 2.1));
    car.add(box(.1, .13, .07, blink, x * 1.42, .8, -2.08), box(.1, .12, .07, blink, x * 1.42, .84, 2.08));
  });
  // Luz de los faros sobre el asfalto.
  const beam = new THREE.Group();
  [1, .72, .45].forEach((k, i) => {
    const pool = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color: 0xffe9b0, transparent: true, opacity: .07, depthWrite: false }));
    pool.rotation.x = -Math.PI / 2; pool.scale.set(1.5 * k, 2.6 * k, 1); pool.position.set(0, .03 + i * .004, -4.1 + i * .35);
    beam.add(pool);
  });
  car.add(beam);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(.62, .19), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  plate.position.set(0, .62, 2.115); plate.visible = false;
  car.add(plate);
  car.userData = { blink, beam, paint, plate };
  return car;
}

function buildPin() {
  const pin = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .35 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(.42, 32, 24), white);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(.37, .78, 32), white);
  tip.rotation.x = Math.PI; tip.position.y = -.55;
  const eye = new THREE.MeshBasicMaterial({ color: RED });
  [-.15, .15].forEach(x => { const e = new THREE.Mesh(new THREE.SphereGeometry(.07, 12, 10), eye); e.position.set(x, .08, .39); pin.add(e); });
  const smile = new THREE.Mesh(new THREE.TorusGeometry(.17, .035, 8, 20, Math.PI), eye);
  smile.rotation.z = Math.PI; smile.position.set(0, -.04, .39);
  pin.add(ball, tip, smile);
  return pin;
}

/* Respaldo sin 3D: video en ciclo, o la imagen del auto cuando va sin fondo. */
function mountVideo(host, first) {
  const base = new URL('./vendor/3d-1/', import.meta.url).href;
  // El equipo es lento o no tiene aceleración: se apagan también los efectos pesados de la pantalla.
  document.documentElement.classList.add('livre-lite');
  let node = null, stage = '';
  function set(name) {
    if (!STAGES[name] || name === stage) return;
    stage = name;
    const old = node;
    if (name === 'oferta') {
      node = document.createElement('img');
      node.alt = ''; node.src = base + 'oferta.webp';
    } else {
      node = document.createElement('video');
      node.muted = true; node.loop = true; node.playsInline = true; node.autoplay = !calm.matches; node.preload = 'auto';
      node.disablePictureInPicture = true;
      node.src = base + name + '.mp4';
      if (!calm.matches) node.play?.().catch(() => {});
    }
    node.className = 'livre-3d-video';
    node.setAttribute('aria-hidden', 'true');
    host.appendChild(node);
    if (old) setTimeout(() => old.remove(), 400);
  }
  set(first);
  host.classList.add('is-ready');
  return { video: true, set, car() {}, destroy() { node?.remove(); host.classList.remove('is-ready'); } };
}

export function mount(host, first = 'buscando', { dark = document.documentElement.dataset.theme !== 'light', fps = 60, paint = '', plate = '', force3d = false } = {}) {
  let inner = (!force3d && document.documentElement.classList.contains('livre-lite')) ? null : mount3d(host, first, { dark, fps, paint, plate, force3d }, name => { inner?.destroy(); inner = mountVideo(host, name); });
  inner ||= mountVideo(host, first);
  return { set: name => inner.set(name), car: data => inner.car(data), step: dt => inner.step?.(dt), destroy: () => inner.destroy() };
}

function mount3d(host, first, { dark, fps, paint, plate, force3d }, giveUp) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: (devicePixelRatio || 1) < 2, alpha: true, powerPreference: 'low-power', preserveDrawingBuffer: force3d }); } catch (_) { return null; }
  if (!force3d) {
    const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    if (info && /swiftshader|llvmpipe|software|basic render/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))) { renderer.dispose(); renderer.forceContextLoss?.(); return null; }
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const light = !dark;
  const sky = light ? 0xe9edf3 : 0x15171d;
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(sky, 11, 30);
  const camera = new THREE.PerspectiveCamera(36, 2, .1, 60);
  scene.add(new THREE.HemisphereLight(0xffffff, light ? 0xb9c0cc : 0x3a1a26, light ? 2.4 : 1.7));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(5, 8, 6);
  const glow = new THREE.PointLight(RED, 26, 12); glow.position.set(-3, 2.4, 2);
  scene.add(sun, glow);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: light ? 0xdde2ea : 0x111318, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -.02;
  const road = box(5.4, .02, 80, new THREE.MeshStandardMaterial({ color: light ? 0xb3bac6 : 0x23262e, roughness: .95 }));
  scene.add(floor, road);
  // Las piezas repetidas van en grupo: una sola orden de dibujo por tipo, para que ande liviano.
  const dummy = new THREE.Object3D();
  const many = (geometry, material, count) => {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  };
  const place = (mesh, i, x, y, z, sx = 1, sy = 1, sz = 1) => {
    dummy.position.set(x, y, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(sx, sy, sz); dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  };
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const dashes = many(cube, new THREE.MeshBasicMaterial({ color: light ? 0xffffff : 0x7a808c }), 14);
  const wall = new THREE.MeshStandardMaterial({ color: light ? 0xc7ceda : 0x1d2028, roughness: .9 });
  const lit = [0xffd99a, 0xffffff, RED].map(c => new THREE.Color(c));
  const blocks = Array.from({ length: 24 }, (_, i) => {
    const side = i % 2 ? 1 : -1, h = 1.6 + ((i * 37) % 11) * .42;
    return { side, h, x: side * (5 + (i % 3) * .5), z: Math.floor(i / 2) * 4 };
  });
  const walls = many(cube, wall, blocks.length);
  const windows = many(cube, new THREE.MeshBasicMaterial({ transparent: true, opacity: light ? .75 : .85 }), blocks.length * 9);
  blocks.forEach((b, i) => { for (let n = 0; n < 9; n += 1) windows.setColorAt(i * 9 + n, lit[(i + n) % 7 === 0 ? 2 : n % 2]); });
  let travelled = 0;
  function city(name) {
    for (let i = 0; i < 14; i += 1) place(dashes, i, 1.75, .02, ((i * 4 + travelled) % 56) - 42, .13, .02, 1.5);
    const tall = name === 'portada' || name === 'ciudad' ? 1.5 : 1;
    blocks.forEach((b, i) => {
      const z = ((b.z + travelled) % CITY) - 38;
      // Del lado de la cámara los edificios se van antes, para no tapar el auto.
      const show = name === 'portada' || name === 'ciudad' ? z < 7 : (b.side < 0 || (z < -5 && name !== 'paseo'));
      const h = b.h * tall, k = show ? 1 : 0;
      place(walls, i, b.x, h / 2, z, 2.3 * k, h * k, 2.7 * k);
      for (let n = 0; n < 9; n += 1) {
        const front = n > 6; // dos ventanas miran a la calle de frente
        const y = .5 + ((n * 53 + i * 17) % 100) / 100 * (h - .9);
        if (front) place(windows, i * 9 + n, b.x + (n - 7.5) * .9, y, z + 1.36, .3 * k, .22 * k, .04 * k);
        else place(windows, i * 9 + n, b.x - b.side * 1.17, y, z - 1 + (n % 4) * .66, .05 * k, .22 * k, .32 * k);
      }
    });
    dashes.instanceMatrix.needsUpdate = walls.instanceMatrix.needsUpdate = windows.instanceMatrix.needsUpdate = true;
  }
  // Sol rojo de la portada, al fondo de la avenida.
  const sunset = new THREE.Mesh(new THREE.CircleGeometry(5.2, 64), new THREE.MeshBasicMaterial({ color: RED, fog: false }));
  sunset.position.set(0, 4.2, -44);
  const halo = new THREE.Mesh(new THREE.CircleGeometry(9.5, 64), new THREE.MeshBasicMaterial({ color: RED, transparent: true, opacity: .14, fog: false, depthWrite: false }));
  halo.position.set(0, 4.2, -44.5);
  scene.add(halo, sunset);

  const car = buildCar();
  scene.add(car);
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: light ? .16 : .42, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = .025; shadow.scale.set(1.35, 2.5, 1);
  car.add(shadow);
  const pin = buildPin();
  scene.add(pin);
  const rings = [0, 1, 2].map(() => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(.96, 1, 64), new THREE.MeshBasicMaterial({ color: RED, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = .04;
    return ring;
  });
  scene.add(...rings);
  const papers = many(new THREE.PlaneGeometry(.15, .09), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), 70);
  const paperColors = [RED, 0xffffff, 0xffc247, 0x2de08b].map(c => new THREE.Color(c));
  for (let i = 0; i < 70; i += 1) papers.setColorAt(i, paperColors[i % 4]);

  let stage = STAGES[first] ? first : 'buscando', speed = STAGES[stage].speed, time = 0, last = 0, frame = 0, visible = true, dead = false, slow = 0, counted = 0, gap = 1000 / fps;
  const eye = new THREE.Vector3(...STAGES[stage].cam), look = new THREE.Vector3(...STAGES[stage].look);

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // En vertical se abre el ángulo para que el auto entre completo.
    camera.fov = 2 * Math.atan(Math.tan(Math.PI / 10) * Math.max(1, (stage === 'portada' || stage === 'ciudad' ? .85 : 1.5) / camera.aspect)) * 180 / Math.PI;
    camera.updateProjectionMatrix();
  }
  function draw(dt) {
    const now = STAGES[stage], ease = 1 - Math.exp(-dt * 2.6);
    time += dt;
    speed = mix(speed, now.speed, ease);
    eye.lerp(new THREE.Vector3(...now.cam), ease);
    look.lerp(new THREE.Vector3(...now.look), ease);
    camera.position.copy(eye);
    camera.position.y += Math.sin(time * TURN) * .05;
    camera.lookAt(look);

    travelled = (travelled + speed * dt) % (CITY * 56);
    if (now.spin) car.rotation.y += now.spin * dt;
    else { car.rotation.y %= Math.PI * 2; car.rotation.y = mix(car.rotation.y, 0, ease); }
    car.position.y = Math.sin(time * TURN * 10) * .012 * Math.min(1, speed / 6) + (stage === 'llegaste' ? Math.abs(Math.sin(time * Math.PI)) * .12 : 0);
    car.rotation.x = speed / 16 * .012;
    car.children.forEach(c => { if (c.userData.wheel) c.rotation.x -= speed * dt / .37; });
    car.userData.beam.visible = !light && ['encamino', 'enviaje', 'portada', 'paseo'].includes(stage);
    const on = (stage === 'afuera' || stage === 'oferta') && Math.sin(time * TURN * 6) > 0;
    car.userData.blink.color.setHex(on ? 0xffa722 : 0x5a3a10);

    const bare = stage === 'oferta' || stage === 'auto';
    [floor, road, dashes, walls, windows].forEach(o => { o.visible = !bare; });
    const aside = stage === 'paseo';
    sunset.visible = halo.visible = stage === 'portada' || aside;
    sunset.position.set(aside ? -34 : 0, aside ? 3.4 : 4.2, aside ? 2 : -44); halo.position.set(aside ? -34.5 : 0, aside ? 3.4 : 4.2, aside ? 2 : -44.5);
    sunset.rotation.y = halo.rotation.y = aside ? Math.PI / 2 : 0;
    car.visible = stage !== 'ciudad';
    if (!bare) city(stage);
    pin.visible = ['afuera', 'llegaste', 'oferta'].includes(stage);
    const jump = Math.abs(Math.sin(time * Math.PI)) * .22;
    if (stage === 'afuera') { pin.position.set(1.75, 1.35 + jump, .5); pin.rotation.y = .75; }
    else if (stage === 'oferta') { pin.position.set(-1.9, 1.35 + jump * 1.6, .4); pin.rotation.y = Math.PI + .55 + Math.sin(time * TURN * 3) * .25; }
    else { pin.position.set(0, 2.95 + jump, .2); pin.rotation.y = Math.sin(time * TURN * 2) * .6; }
    rings.forEach((ring, i) => {
      ring.visible = stage === 'buscando' || stage === 'afuera' || stage === 'oferta';
      const k = (time / 3 + i / 3) % 1;
      ring.scale.setScalar(1.6 + k * (stage === 'buscando' ? 6 : 2));
      ring.material.opacity = (1 - k) * .75;
    });
    papers.visible = stage === 'llegaste';
    if (papers.visible) {
      for (let i = 0; i < 70; i += 1) {
        const y = 6 - ((i * .7549) % 1 * 6 + time * (i % 4 ? 1 : 2)) % 6;
        dummy.position.set((i * .618) % 1 * 8 - 4 + Math.sin(time * TURN + i) * .3, y, (i * .5698) % 1 * 5 - 2.5);
        dummy.rotation.set(time * TURN * 2 + i, time * TURN * 3 + i, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
        papers.setMatrixAt(i, dummy.matrix);
      }
      papers.instanceMatrix.needsUpdate = true;
    }
    renderer.render(scene, camera);
  }
  function loop(at) {
    frame = 0;
    if (dead) return;
    // Se dibuja a la frecuencia pedida, no más: ahorra batería.
    if (at - last < gap - 3) { schedule(); return; }
    const passed = at - last;
    last = at;
    draw(Math.min(passed / 1000 || .016, .05));
    // Si el equipo no llega, primero baja la definición y la frecuencia; si igual no alcanza, pasa al video.
    if (passed < 1000 && ++counted > 15) {
      slow = passed > Math.max(gap, 20) * 1.7 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 25) {
        slow = 0; counted = 0;
        if (renderer.getPixelRatio() > 1) { renderer.setPixelRatio(1); resize(); }
        else if (gap < 33) gap = 1000 / 30;
        else { giveUp(stage); return; }
      }
    }
    schedule();
  }
  function schedule() {
    if (dead || frame || !visible || document.hidden) return;
    if (calm.matches) { draw(5); return; }
    if (force3d) return;
    frame = requestAnimationFrame(loop);
  }
  const sizes = new ResizeObserver(() => { resize(); schedule(); });
  sizes.observe(host);
  const sight = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); });
  sight.observe(host);
  document.addEventListener('visibilitychange', schedule);
  renderer.domElement.addEventListener('webglcontextlost', () => { if (!dead) giveUp(stage); });
  function dress({ paint: color, plate: text } = {}) {
    if (color !== undefined) car.userData.paint.color.setHex(paintOf(color));
    const tag = car.userData.plate;
    if (text !== undefined && tag.userData.text !== text) {
      tag.userData.text = text;
      tag.material.map?.dispose();
      tag.material.map = text ? plateTexture(text) : null;
      tag.material.needsUpdate = true;
      tag.visible = Boolean(text);
    }
  }
  dress({ paint, plate });
  resize();
  schedule();
  host.classList.add('is-ready');

  return {
    car: dress,
    step: draw,
    set(name) { if (STAGES[name] && name !== stage) { stage = name; if (name === 'llegaste') car.rotation.y = .6; resize(); schedule(); } },
    destroy() {
      if (dead) return;
      dead = true;
      cancelAnimationFrame(frame);
      sizes.disconnect(); sight.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      scene.traverse(o => { o.geometry?.dispose(); [].concat(o.material || []).forEach(m => { m.map?.dispose(); m.dispose(); }); });
      renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove();
      host.classList.remove('is-ready');
    },
  };
}
