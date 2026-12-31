/* Escena 3D de Livre: un auto en la ciudad de noche. Es el mismo archivo en pasajeros, conductor y panel.
   mount(contenedor, etapa, { fps, paint, plate }) → { set(etapa), car({ paint, plate }), destroy() }.
   Etapas: buscando, encamino, afuera, enviaje, llegaste, portada, paseo (tira ancha) y ciudad (sin auto).
   Con fondo transparente: oferta, auto y cenital (el auto visto desde arriba, para los mapas).
   Si el equipo no puede dibujar en 3D, o va lento, sigue con un video corto ya preparado. */
import * as THREE from './vendor/three-0.170.module.min.js';

const RED = 0xe8003d;
const ASSETS = new URL('./vendor/3d-2/', import.meta.url).href;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const mix = (a, b, k) => a + (b - a) * k;
// Todo se mueve en ciclos de 6 segundos: así los videos de respaldo se repiten sin saltos.
const TURN = Math.PI / 3;
const CITY = 48;
const TALL = 1.12; // el modelo es bajo: un poco más de altura lo acerca a un sedán
const STAGES = {
  buscando: { cam: [-4.1, 1.75, -4.9], look: [0, .55, 0], speed: 0, spin: TURN / 2 },
  encamino: { cam: [4.1, 1.35, -4.7], look: [0, .62, .1], speed: 8, spin: 0 },
  afuera: { cam: [4.3, 1.4, -5.2], look: [0, .75, -.7], speed: 0, spin: 0 },
  enviaje: { cam: [2.1, 1.95, 6.1], look: [-.2, .7, -2.4], speed: 16, spin: 0 },
  llegaste: { cam: [0, 1.55, 7.2], look: [0, 1.15, 0], speed: 0, spin: TURN },
  portada: { cam: [.75, 1.75, 6.8], look: [-.3, 1.45, -6], speed: 8, spin: 0 },
  paseo: { cam: [5.6, 1.2, 2.2], look: [0, 1, 3.1], speed: 8, spin: 0 },
  ciudad: { cam: [-1.9, 3.2, 8], look: [-1.9, 3.4, -8], speed: 8, spin: 0 },
  oferta: { cam: [-3.6, 1.5, -4.9], look: [.2, .68, 0], speed: 0, spin: 0 },
  auto: { cam: [-4.2, 1.5, -4.2], look: [0, .55, 0], speed: 0, spin: 0 },
  cenital: { cam: [0, 9.4, .01], look: [0, 0, 0], speed: 0, spin: 0 },
};
const BARE = ['oferta', 'auto', 'cenital'];
const AVENUE = ['portada', 'ciudad'];
const PAINTS = { blanco: 0xc9ccd2, gris: 0x343940, plata: 0x858c96, plateado: 0x858c96, negro: 0x0b0c0f, azul: 0x123c94, celeste: 0x5aa3dc, rojo: 0xb00020, bordo: 0x4a0a18, verde: 0x0f5236, amarillo: 0xf0b010, naranja: 0xdc5210, beige: 0xcbb994, dorado: 0xa98842, marron: 0x46301f };
const paintOf = name => PAINTS[String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).find(word => PAINTS[word])] ?? PAINTS.blanco;

function canvasTexture(w, h, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  paint(canvas.getContext('2d'));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
const glowTexture = () => canvasTexture(128, 128, g => {
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.18, 'rgba(255,255,255,.55)'); r.addColorStop(.5, 'rgba(255,255,255,.12)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
});
const signTexture = () => canvasTexture(512, 176, g => {
  const r = g.createLinearGradient(0, 0, 0, 176);
  r.addColorStop(0, '#ff1f58'); r.addColorStop(1, '#d40036');
  g.fillStyle = r; g.fillRect(0, 0, 512, 176);
  g.fillStyle = '#fff'; g.font = '900 124px Archivo, Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('LIVRE', 256, 96);
});
const skyTexture = () => canvasTexture(16, 512, g => {
  const r = g.createLinearGradient(0, 0, 0, 512);
  [[0, '#07080d'], [.3, '#0c0e17'], [.43, '#241425'], [.485, '#6a1431'], [.505, '#8d1737'], [.53, '#1a0d14'], [1, '#07070a']].forEach(([at, color]) => r.addColorStop(at, color));
  g.fillStyle = r; g.fillRect(0, 0, 16, 512);
});
/* Frente de un edificio: pisos con ventanas prendidas y apagadas, y un local iluminado abajo. */
const facadeTexture = (floors, columns, seed) => canvasTexture(256, floors * 36 + 54, g => {
  let n = seed;
  const random = () => ((n = (n * 16807) % 2147483647) / 2147483647);
  const H = floors * 36 + 54, w = 256 / columns;
  g.fillStyle = '#0b0c11'; g.fillRect(0, 0, 256, H);
  for (let y = 0; y < floors; y += 1) {
    g.fillStyle = '#14161d'; g.fillRect(0, y * 36, 256, 3);
    const office = random() < .18;
    for (let x = 0; x < columns; x += 1) {
      const on = office || random() < .34, k = .35 + random() * .65;
      const tone = office ? [205, 226, 255] : [[255, 205, 132], [255, 226, 180], [255, 184, 104]][Math.floor(random() * 3)];
      g.fillStyle = on ? `rgba(${tone},${k})` : 'rgba(70,84,108,.22)';
      g.fillRect(x * w + w * .16, y * 36 + 9, w * .68, 20);
      if (on && random() < .5) { g.fillStyle = 'rgba(10,10,14,.45)'; g.fillRect(x * w + w * .16, y * 36 + 9, w * .68 * random(), 20); }
    }
  }
  const shop = [['#ffd9a0', '#ffb35c'], ['#ffe9cf', '#f0c48a'], ['#ff5c86', '#e8003d']][seed % 3];
  const r = g.createLinearGradient(0, H - 46, 0, H);
  r.addColorStop(0, shop[0]); r.addColorStop(1, shop[1]);
  g.fillStyle = r; g.fillRect(10, H - 42, 236, 34);
  g.fillStyle = '#0b0c11';
  for (let x = 1; x < 5; x += 1) g.fillRect(x * 50, H - 42, 4, 34);
});

/* El auto: «Car Concept» de Eric Chadwick (DGG), CC BY 4.0, adaptado y aligerado. Ver CREDITOS.md. */
let model = null;
const loadModel = () => (model ||= fetch(ASSETS + 'auto.bin').then(r => { if (!r.ok) throw new Error('auto'); return r.arrayBuffer(); }).then(data => {
  const size = new DataView(data).getUint32(0, true), start = 4 + size;
  return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size))).map(part => {
    const raw = new Int16Array(data, start + part.p, part.v * 3), position = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) position[i] = raw[i] / 10000;
    return { name: part.k, position, normal: new Int8Array(data, start + part.n, part.v * 4), index: part.v < 65536 ? new Uint16Array(data, start + part.x, part.i) : new Uint32Array(data, start + part.x, part.i) };
  });
}).catch(error => { model = null; throw error; }));

function buildCar(glow) {
  const M = (color, roughness, metalness, more) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more });
  const skin = {
    paint: new THREE.MeshPhysicalMaterial({ color: PAINTS.blanco, roughness: .34, metalness: .3, clearcoat: 1, clearcoatRoughness: .04, envMapIntensity: 1.15 }),
    glass: M(0x06080c, .04, .2, { transparent: true, opacity: .88, envMapIntensity: 1.3 }),
    trim: M(0x0c0d10, .42, .4), cabin: M(0x101115, .7, .1), seat: M(0x2c0d15, .6, 0),
    head: new THREE.MeshBasicMaterial({ color: 0xf2f8ff, toneMapped: false }), tail: new THREE.MeshBasicMaterial({ color: 0xff1238, toneMapped: false }), blink: new THREE.MeshBasicMaterial({ color: 0x3a2006 }),
    w_rim: M(0xb9bec8, .24, 1), w_edge: M(0xe6e9ee, .12, 1), w_disc: M(0x70757d, .5, 1), w_tyre: M(0x0d0d0f, .82, 0),
  };
  const car = new THREE.Group(), body = new THREE.Group(), wheels = [];
  body.scale.y = TALL;
  car.add(body);
  const add = (parent, w, color, x, y, z, k = 1) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: k, fog: false }));
    s.scale.set(w, w, 1); s.position.set(x, y, z); parent.add(s);
    return s;
  };
  const face = new THREE.MeshBasicMaterial({ map: signTexture(), toneMapped: false }), side = new THREE.MeshBasicMaterial({ color: 0xc40032, toneMapped: false });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(.78, .25, .17), [side, side, side, side, face, face]);
  sign.position.set(0, 1.15 * TALL + .15, .1);
  const foot = new THREE.Mesh(new THREE.BoxGeometry(.5, .05, .12), skin.trim);
  foot.position.set(0, 1.15 * TALL + .01, .1);
  car.add(sign, foot);
  const lights = new THREE.Group();
  [-.62, .62].forEach(x => { add(lights, .75, 0xdcecff, x, .74, -2.22, .7); add(lights, .75, 0xff1238, x * .8, 1.07, 1.62, .7); });
  add(lights, 1.7, RED, 0, 1.15 * TALL + .15, .1, .3);
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 8), new THREE.MeshBasicMaterial({ map: glow, color: 0xdfeaff, blending: THREE.AdditiveBlending, transparent: true, opacity: .34, depthWrite: false }));
  beam.rotation.x = -Math.PI / 2; beam.position.set(0, .03, -5);
  const trail = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), new THREE.MeshBasicMaterial({ map: glow, color: 0xff1238, blending: THREE.AdditiveBlending, transparent: true, opacity: .32, depthWrite: false }));
  trail.rotation.x = -Math.PI / 2; trail.position.set(0, .03, 2.7);
  car.add(lights, beam, trail);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(.46, .15), new THREE.MeshBasicMaterial({ color: 0xdadada }));
  plate.position.set(0, .4, 1.955); plate.visible = false;
  car.add(plate);
  car.userData = { skin, beam, trail, lights, plate, wheels, body };
  car.userData.fill = parts => {
    const spin = [[-.98, -1.49, 0], [.98, -1.49, 1], [-.98, 1.315, 0], [.98, 1.315, 1]].map(([x, z, flip]) => {
      const hub = new THREE.Group(), wheel = new THREE.Group();
      hub.position.set(x, .4, z); hub.scale.setScalar(1.04); hub.rotation.y = flip ? Math.PI : 0;
      wheel.userData.way = flip ? 1 : -1;
      hub.add(wheel); car.add(hub); wheels.push(wheel);
      return wheel;
    });
    parts.forEach(({ name, position, normal, index }) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      const mesh = () => new THREE.Mesh(geometry, skin[name]);
      if (name.startsWith('w_')) spin.forEach(wheel => wheel.add(mesh())); else body.add(mesh());
    });
  };
  return car;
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

function buildPin() {
  const pin = new THREE.Group();
  const white = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: .3, clearcoat: 1, clearcoatRoughness: .06 });
  // Gota redondeada: la misma silueta que el ícono de Livi.
  const outline = [[0, -.95]];
  for (let i = 0; i <= 28; i += 1) { const t = -.62 + (Math.PI / 2 + .62) * i / 28; outline.push([Math.cos(t) * .46, Math.sin(t) * .46]); }
  const drop = new THREE.Mesh(new THREE.LatheGeometry(outline.map(([x, y]) => new THREE.Vector2(Math.max(x, 0), y)), 40), white);
  const eye = new THREE.MeshBasicMaterial({ color: RED });
  [-.15, .15].forEach(x => { const e = new THREE.Mesh(new THREE.SphereGeometry(.07, 12, 10), eye); e.position.set(x, .1, .42); pin.add(e); });
  const smile = new THREE.Mesh(new THREE.TorusGeometry(.17, .035, 8, 20, Math.PI), eye);
  smile.rotation.z = Math.PI; smile.position.set(0, -.02, .44);
  pin.add(drop, smile);
  pin.scale.setScalar(.72);
  return pin;
}

/* Respaldo sin 3D: video en ciclo, o la imagen del auto cuando va sin fondo. */
function mountVideo(host, first) {
  // El equipo es lento o no tiene aceleración: se apagan también los efectos pesados de la pantalla.
  document.documentElement.classList.add('livre-lite');
  let node = null, stage = '';
  function set(name) {
    if (!STAGES[name] || name === stage) return;
    stage = name;
    const old = node;
    if (name === 'oferta') {
      node = document.createElement('img');
      node.alt = ''; node.src = ASSETS + 'oferta.webp';
    } else {
      node = document.createElement('video');
      node.muted = true; node.loop = true; node.playsInline = true; node.autoplay = true; node.preload = 'auto';
      node.disablePictureInPicture = true;
      node.src = ASSETS + name + '.mp4';
      // Hasta tener imagen queda oculto: Android dibuja un botón de «play» gigante en su lugar.
      // Con las animaciones apagadas se muestra quieto, en el primer cuadro.
      const video = node;
      video.style.visibility = 'hidden';
      video.addEventListener('playing', () => { video.style.visibility = ''; if (calm.matches) video.pause(); });
      video.play?.().catch(() => {});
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

export function mount(host, first = 'buscando', { fps = 60, paint = '', plate = '', force3d = false } = {}) {
  let inner = (!force3d && document.documentElement.classList.contains('livre-lite')) ? null : mount3d(host, first, { fps, paint, plate, force3d }, name => { inner?.destroy(); inner = mountVideo(host, name); });
  inner ||= mountVideo(host, first);
  return { set: name => inner.set(name), car: data => inner.car(data), step: dt => inner.step?.(dt), ready: inner.ready, destroy: () => inner.destroy() };
}

function mount3d(host, first, { fps, paint, plate, force3d }, giveUp) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: (devicePixelRatio || 1) < 2, alpha: true, powerPreference: 'low-power', preserveDrawingBuffer: force3d }); } catch (_) { return null; }
  if (!force3d) {
    const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    if (info && /swiftshader|llvmpipe|software|basic render/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))) { renderer.dispose(); renderer.forceContextLoss?.(); return null; }
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x2a0f1c, 14, 46);
  const camera = new THREE.PerspectiveCamera(36, 2, .1, 120);
  const basic = (color, more) => new THREE.MeshBasicMaterial({ color, ...more });

  // Lo que se refleja en la pintura: luces largas de estudio, faroles cálidos y un costado rojo.
  const studio = new THREE.Scene();
  studio.add(new THREE.Mesh(new THREE.SphereGeometry(20, 24, 16), basic(0x11131c, { side: THREE.BackSide })));
  [[0, 9, 0, 4, .1, 15, 9], [-9, 3.6, 0, .1, 1.1, 16, 5], [9, 3, -3, .1, .7, 10, 4], [4, 4, -11, 6, 1, .1, 4], [-4, 4, 11, 6, .9, .1, 3]].forEach(([x, y, z, w, h, d, k], i) => {
    const panel = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), basic(i === 2 ? 0xff2a5c : i === 1 ? 0xffe3c0 : 0xffffff));
    panel.material.color.multiplyScalar(k); panel.position.set(x, y, z); studio.add(panel);
  });
  const ground = new THREE.Mesh(new THREE.BoxGeometry(40, .1, 40), basic(0x07070a)); ground.position.y = -1.5; studio.add(ground);
  const baker = new THREE.PMREMGenerator(renderer), baked = baker.fromScene(studio, .02);
  baker.dispose();
  studio.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
  const sun = new THREE.DirectionalLight(0xfff1de, 1.3); sun.position.set(-4, 8, -5);
  const glowLight = new THREE.PointLight(RED, 18, 12); glowLight.position.set(-3.4, 2.4, 2);
  scene.add(sun, glowLight);

  const glow = glowTexture();
  const town = new THREE.Group();
  scene.add(town);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(70, 24, 24), new THREE.MeshBasicMaterial({ map: skyTexture(), side: THREE.BackSide, fog: false, toneMapped: false, depthWrite: false }));
  dome.renderOrder = -1;
  town.add(dome);
  // Las piezas repetidas van en grupo: una sola orden de dibujo por tipo, para que ande liviano.
  const dummy = new THREE.Object3D();
  const many = (geometry, material, count, parent = town) => {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.frustumCulled = false;
    parent.add(mesh);
    return mesh;
  };
  const place = (mesh, i, x, y, z, k = 1, turn = 0) => {
    dummy.position.set(x, y, z); dummy.rotation.set(0, turn, 0); dummy.scale.setScalar(k); dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  };
  // Asfalto mojado: deja ver, apagado, el reflejo del auto que está dibujado debajo.
  const road = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 130), new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: .38, metalness: .2, transparent: true, opacity: .82, envMapIntensity: .3 }));
  road.rotation.x = -Math.PI / 2; road.position.x = -1.9;
  town.add(road);
  const kerb = new THREE.MeshStandardMaterial({ color: 0x101116, roughness: .92, envMapIntensity: .25 });
  [-11.1, 7.3].forEach(x => { const walk = new THREE.Mesh(new THREE.BoxGeometry(10, .16, 130), kerb); walk.position.set(x, .06, 0); town.add(walk); });
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const dashes = many(flat.clone().scale(.12, 1, 1.7), basic(0xb9bec9, { transparent: true, opacity: .75 }), 24);
  const pools = many(flat.clone().scale(7, 1, 9), basic(0xffb765, { map: glow, blending: THREE.AdditiveBlending, transparent: true, opacity: .3, depthWrite: false }), 16);
  const poles = many(new THREE.CylinderGeometry(.04, .07, 5.2, 6).translate(0, 2.6, 0), new THREE.MeshStandardMaterial({ color: 0x191b21, roughness: .6 }), 16);
  const arms = many(new THREE.BoxGeometry(1.5, .06, .12).translate(-.7, 5.2, 0), basic(0x24262d), 16);
  const haloes = Array.from({ length: 16 }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0xffc27a, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    town.add(s); return s;
  });
  // Autos que vienen de frente por la otra mano: sólo se ven sus luces.
  const traffic = Array.from({ length: 6 }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0xe9f1ff, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    s.scale.set(1.1, 1.1, 1); town.add(s); return s;
  });
  const roof = new THREE.MeshStandardMaterial({ color: 0x0b0c10, roughness: 1, envMapIntensity: .2 });
  const kinds = [[5, 5, 7], [8, 6, 23], [13, 5, 40], [18, 6, 58]].map(([floors, columns, seed]) => {
    const wall = basic(0xffffff, { map: facadeTexture(floors, columns, seed) });
    return { h: floors * .62 + .93, mesh: many(new THREE.BoxGeometry(5.4, 1, 5.6), [wall, wall, roof, roof, wall, wall], 8), used: 0 };
  });
  kinds.forEach(kind => kind.mesh.geometry.scale(1, kind.h, 1).translate(0, kind.h / 2 + .1, 0));
  const blocks = Array.from({ length: 32 }, (_, i) => ({ side: i % 2 ? 1 : -1, z: Math.floor(i / 2) * 6, kind: kinds[(i * 7 + (i >> 2)) % 4] })).filter(b => b.kind.used < 8 && (b.i = b.kind.used++) >= 0);
  let travelled = 0;
  function city(name) {
    const avenue = AVENUE.includes(name), back = name === 'encamino' || name === 'afuera' || name === 'buscando';
    // Las cámaras que miran hacia atrás necesitan ciudad del otro lado.
    const from = back ? -14 : name === 'paseo' ? -46 : -82;
    // Del lado de la cámara no van edificios ni faroles cerca, para no tapar el auto.
    const near = z => avenue ? z < 6 : back ? z > 8 : name === 'paseo' ? false : z < -7;
    for (let i = 0; i < 24; i += 1) place(dashes, i, -1.95, .012, ((i * 4 + travelled) % 96) + from);
    blocks.forEach(b => {
      const z = ((b.z + travelled) % 96) + from;
      place(b.kind.mesh, b.i, b.side < 0 ? -11 : 7.6, 0, z, b.side < 0 || near(z) ? 1 : 0);
    });
    for (let i = 0; i < 16; i += 1) {
      const right = i % 2, z = ((Math.floor(i / 2) * 12 + travelled) % 96) + from, x = right ? 3 : -6.8, k = !right || near(z) ? 1 : 0;
      place(poles, i, x, 0, z, k); place(arms, i, x, 0, z, k, right ? 0 : Math.PI); place(pools, i, x + (right ? -1.6 : 1.6), .02, z, k);
      haloes[i].position.set(x + (right ? -1.4 : 1.4), 5.1, z); haloes[i].scale.setScalar(2.6 * k || .001);
    }
    traffic.forEach((s, i) => {
      const z = (((i >> 1) * 32 + travelled * 2) % 96) + from;
      s.visible = speed > 1; s.position.set(-4.1 + (i % 2 ? .6 : -.6), .7, z);
    });
    [dashes, pools, poles, arms, ...kinds.map(k => k.mesh)].forEach(o => { o.instanceMatrix.needsUpdate = true; });
  }

  const car = buildCar(glow);
  scene.add(car);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 6.6), new THREE.MeshBasicMaterial({ map: canvasTexture(64, 128, g => {
    g.shadowColor = '#000'; g.shadowBlur = 14; g.shadowOffsetX = 200; g.fillRect(-182, 26, 28, 76); // sólo queda la sombra difusa
  }), transparent: true, opacity: .85, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = .016;
  car.add(shadow);
  let mirror = null;
  const pin = buildPin();
  scene.add(pin);
  const rings = [0, 1, 2].map(() => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(.965, 1, 72), basic(0xff1f58, { transparent: true, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = .04;
    return ring;
  });
  scene.add(...rings);
  const papers = many(new THREE.PlaneGeometry(.11, .07), basic(0xffffff, { side: THREE.DoubleSide, toneMapped: false }), 90, scene);
  const paperColors = [RED, 0xffffff, 0xffc247, 0xff6d94].map(c => new THREE.Color(c));
  for (let i = 0; i < 90; i += 1) papers.setColorAt(i, paperColors[i % 4]);

  // El reflejo va en cada material: así cada superficie refleja lo suyo.
  scene.traverse(o => [].concat(o.material || []).forEach(m => { if (m.isMeshStandardMaterial) m.envMap = baked.texture; }));
  Object.values(car.userData.skin).forEach(m => { if (m.isMeshStandardMaterial) m.envMap = baked.texture; });
  let stage = STAGES[first] ? first : 'buscando', speed = STAGES[stage].speed, time = 0, last = 0, frame = 0, visible = true, dead = false, slow = 0, counted = 0, gap = 1000 / fps, filled = false;
  const eye = new THREE.Vector3(...STAGES[stage].cam), look = new THREE.Vector3(...STAGES[stage].look), goal = new THREE.Vector3();

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // En vertical se abre el ángulo para que el auto entre completo.
    camera.fov = 2 * Math.atan(Math.tan(Math.PI / 10.5) * Math.max(1, (AVENUE.includes(stage) ? .8 : 1.45) / camera.aspect)) * 180 / Math.PI;
    if (stage === 'cenital') camera.fov = 31;
    camera.updateProjectionMatrix();
  }
  function draw(dt) {
    const now = STAGES[stage], ease = 1 - Math.exp(-dt * 2.6), bare = BARE.includes(stage);
    time += dt;
    speed = mix(speed, now.speed, ease);
    eye.lerp(goal.set(...now.cam), ease);
    look.lerp(goal.set(...now.look), ease);
    camera.position.copy(eye);
    if (stage !== 'cenital') camera.position.y += Math.sin(time * TURN) * .04;
    camera.lookAt(look);

    travelled = (travelled + speed * dt) % 96;
    if (now.spin) car.rotation.y += now.spin * dt;
    else { car.rotation.y = Math.atan2(Math.sin(car.rotation.y), Math.cos(car.rotation.y)); car.rotation.y = mix(car.rotation.y, 0, ease); }
    const { skin, beam, trail, lights, wheels, body } = car.userData;
    body.position.y = Math.sin(time * TURN * 10) * .006 * Math.min(1, speed / 6);
    wheels.forEach(wheel => { wheel.rotation.x += wheel.userData.way * speed * dt / .4; });
    beam.visible = trail.visible = !bare;
    lights.visible = stage !== 'cenital' && stage !== 'auto';
    skin.glass.envMapIntensity = stage === 'cenital' ? .12 : 1.3; skin.trim.envMapIntensity = stage === 'cenital' ? .25 : 1;
    skin.blink.color.setHex((stage === 'afuera' || stage === 'oferta') && Math.sin(time * TURN * 6) > 0 ? 0xffa21f : 0x3a2006);

    town.visible = !bare;
    car.visible = stage !== 'ciudad';
    shadow.visible = true;
    if (mirror) { mirror.visible = !bare && car.visible; mirror.rotation.y = car.rotation.y; }
    if (!bare) city(stage);
    pin.visible = ['afuera', 'llegaste', 'oferta'].includes(stage);
    const jump = Math.abs(Math.sin(time * Math.PI)) * .16;
    if (stage === 'afuera') { pin.position.set(-.1, 1.05 + jump, -3.1); pin.rotation.y = Math.PI - .7; }
    else if (stage === 'oferta') { pin.position.set(1.75, 1.15 + jump * 1.6, .3); pin.rotation.y = Math.PI + .5 + Math.sin(time * TURN * 3) * .25; }
    else { pin.position.set(0, 2.35 + jump, .1); pin.rotation.y = Math.sin(time * TURN * 2) * .6; }
    rings.forEach((ring, i) => {
      ring.visible = stage === 'buscando' || stage === 'afuera' || stage === 'oferta';
      const k = (time / 3 + i / 3) % 1;
      ring.scale.setScalar(1.7 + k * (stage === 'buscando' ? 6 : 1.8));
      ring.material.opacity = (1 - k) * .8;
    });
    papers.visible = stage === 'llegaste';
    if (papers.visible) {
      for (let i = 0; i < 90; i += 1) {
        const y = 5 - ((i * .7549) % 1 * 5 + time * 5 / (i % 4 ? 6 : 3)) % 5;
        dummy.position.set((i * .618) % 1 * 7 - 3.5 + Math.sin(time * TURN + i) * .3, y, (i * .5698) % 1 * 5 - 2);
        dummy.rotation.set(time * TURN * 2 + i, time * TURN * 3 + i, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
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
    if (dead || frame || !filled || !visible || document.hidden) return;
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
    if (color !== undefined) car.userData.skin.paint.color.setHex(paintOf(color));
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
  const ready = loadModel().then(parts => {
    if (dead) return;
    car.userData.fill(parts);
    // El reflejo comparte las piezas del auto, dado vuelta debajo del asfalto.
    mirror = new THREE.Group();
    [car.userData.body, ...car.userData.wheels.map(w => w.parent)].forEach(o => mirror.add(o.clone()));
    mirror.scale.y = -1;
    scene.add(mirror);
    filled = true;
    schedule();
    host.classList.add('is-ready');
  }).catch(() => { if (!dead) giveUp(stage); });

  return {
    ready,
    car: dress,
    step: draw,
    set(name) { if (STAGES[name] && name !== stage) { stage = name;  resize(); schedule(); } },
    destroy() {
      if (dead) return;
      dead = true;
      cancelAnimationFrame(frame);
      sizes.disconnect(); sight.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      scene.traverse(o => { o.geometry?.dispose(); [].concat(o.material || []).forEach(m => { m.map?.dispose(); m.dispose(); }); });
      baked.dispose();
      renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove();
      host.classList.remove('is-ready');
    },
  };
}
