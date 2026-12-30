/* ═══════════════════════════════════════════════════════════════
   Livre Conductor — app.js
   Toda la lógica: auth, viajes, GPS, estados.
   Las llamadas al backend están separadas en una sección clara.
   Hermes conecta: loadTrips(), changeStatus(), sendLocation().
═══════════════════════════════════════════════════════════════ */

/* ── Config ─────────────────────────────────────────────────── */
const DEFAULT_API = 'https://livre-cloud-production.up.railway.app';
function validatedHttpsApi(value) {
  if (!value) return DEFAULT_API;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash)
      return DEFAULT_API;
    return url.href.replace(/\/$/, '');
  } catch (_) {
    return DEFAULT_API;
  }
}
const API = validatedHttpsApi(new URLSearchParams(location.search).get('api'));

// Diagnóstico temporal: sólo métricas y estados, sin datos personales.
function diagLog(event, data = {}) {
  try { console.info('[LIVRE_DIAG]', JSON.stringify({ ts: new Date().toISOString(), event, ...data })); } catch (_) {}
}

function validDeviceId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function stableDeviceId() {
  const key = 'livre_driver_device_id';
  if (window.AndroidGps) {
    const nativeValue = window.AndroidGps.getDeviceId?.();
    if (!validDeviceId(nativeValue)) throw new Error('Android device identity unavailable');
    try { localStorage.setItem(key, nativeValue); } catch (_) {}
    return nativeValue;
  }
  let value = localStorage.getItem(key);
  if (!validDeviceId(value)) {
    value = crypto.randomUUID
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
      });
    localStorage.setItem(key, value);
  }
  return value;
}

const deviceId = stableDeviceId();

/* ── Estado global ──────────────────────────────────────────── */
// Migración one-shot: las versiones antiguas no deben rehidratar viajes
// operativos de otro momento o usuario. No se borra token, preferencias ni
// identidad del dispositivo; sólo claves de estado de viajes conocidas.
const CLIENT_STATE_VERSION = '20261021-trip-cache-v1';
const LEGACY_TRIP_STATE_KEYS = [
  'livre_driver_trips',
  'livre_driver_selected_trip',
  'livre_driver_active_trip',
  'livre_driver_trip_cache',
];
function clearLegacyTripState() {
  try {
    if (localStorage.getItem('livre_driver_client_state_version') === CLIENT_STATE_VERSION) return;
    LEGACY_TRIP_STATE_KEYS.forEach(key => localStorage.removeItem(key));
    sessionStorage.clear();
    localStorage.setItem('livre_driver_client_state_version', CLIENT_STATE_VERSION);
  } catch (_) {}
}
clearLegacyTripState();

let token       = localStorage.getItem('livre_driver_token');
let authEpoch   = 0;
let trips       = [];
let selected    = null;
let lastCancelledTrip = null;
// Último cambio de estado pedido por el conductor (para no confundir un "Failed to fetch" al finalizar con una cancelación).
let lastDriverStatusRequest = null;
let emptyTripsReads = 0;
let pendingNativeTripRetryTimer = null;
let pendingNativeTripRetryCount = 0;
const MAX_EMPTY_TRIPS_READS = 2;
const MAX_PENDING_NATIVE_TRIP_RETRIES = 8;
// Se conserva fuera de la tarjeta para que un refresh de viajes no corte
// el envío del GPS del viaje aceptado.
let activeTripId = null;
let watchId     = null;
let wakeLock    = null;
let gpsRecoveryTimer = null;
let gpsHeartbeatTimer = null;
let gpsSuspended = false;
const GPS_HEARTBEAT_MS = 30000;
const GPS_WATCHDOG_MS = 15000;
const GPS_MAX_CALLBACK_GAP_MS = 90000;
const PENDING_GPS_KEY = 'livre_driver_pending_gps';
const PENDING_GPS_MAX_AGE_MS = 5 * 60 * 1000;
const GPS_MAX_ACCURACY_METERS = 150;
const GPS_MAX_SPEED_MPS = 55;
const GPS_JUMP_CHECK_MAX_GAP_MS = 2 * 60 * 1000;
let lastAcceptedGpsPosition = null;
let lastNativeLocationAt = 0;
let gpsSendControllers = new Set();
let gpsPendingFlushInFlight = false;
const GPS_SEND_TIMEOUT_MS = 20000;
const traceQueue = createTraceQueue(localStorage);
let traceFlushInFlight = false;
const gpsState = { provider: 'STOPPED', backend: 'UNKNOWN' };
let marker      = null;
let directionMarker = null;
let lastMapPosition = null;
let routeLine   = null;
let routeCasing = null;
let routeSummary = null;
let routeLayers = {
  pickup: { line: null, casing: null, points: [], summary: null },
  trip: { line: null, casing: null, points: [], summary: null },
};
let plannedRoutePoints = [];
let lastDriverPoint = null;
let routeDeviation = { level: 'unknown', distanceM: null, consecutive: 0 };
let routeRequestController = null;
let routeRequestTimeout = null;
let routeRequestPhase = '';
let routeRequestSequence = 0;
const routeCache = new Map();
let ownTraceLine = null;
let ownTracePoints = [];
let ownTraceTripId = '';
let routeRefreshTimer = null;
let map         = null;
let otherDriversLayer = null;
let otherDriversRequestInFlight = false;
let otherDriversTimer = null;
let followOwnLocation = true;
let showOwnTrace = true;
let traceRequestSequence = 0;
let overviewResetTimer = null;
let currentDriverUserId = '';
const announcedTripIds = new Set();
// Los rechazos viven solo en esta sesión: al recargar, una oferta sin aceptar vuelve a aparecer.
const rejectedTripIds = new Set();
// Viajes programados ya aceptados (assigned) en los que el conductor tocó «Salir».
const ENROUTE_TRIPS_KEY = 'livre_driver_enroute_trips';
const enRouteTripIds = new Set((() => {
  try { return JSON.parse(localStorage.getItem(ENROUTE_TRIPS_KEY) || '[]'); } catch (_) { return []; }
})());
function persistEnRouteTrips() {
  try { localStorage.setItem(ENROUTE_TRIPS_KEY, JSON.stringify([...enRouteTripIds])); } catch (_) {}
}
const PENDING_TRIP_STATUSES = ['scheduled', 'searching', 'assigned'];
// Viaje ya aceptado por este conductor: assigned (en camino) → arriving (llegué) → in_progress.
function isActiveTrip(t) {
  if (!t) return false;
  if (['arriving', 'in_progress'].includes(t.status)) return true;
  return t.status === 'assigned' && (!t.scheduled_at || enRouteTripIds.has(String(t.id)));
}
// Oferta pendiente: todavía no está en camino ni en curso.
function isPendingOffer(t) {
  return Boolean(t) && PENDING_TRIP_STATUSES.includes(t.status) && !isActiveTrip(t);
}
let initialTripsLoaded = false;
let passengerInfoOpen = false; // "Ver info del viaje" se mantiene abierto entre redibujos
let tripsRequestInFlight = false;
let tripsPollTimer = null;
let tripsPollEpoch = 0;
const TRIPS_POLL_MS = 3000;
let pendingNativeTripId = null;
let acceptInFlight = false;
let statusChangeInFlight = false;
let authMode    = 'login';
let operationalStatus = 'available';
let lastCompletedTrip = null;

// Distancia real por calle, guardada por el backend al crear el viaje.
function tripKmApprox(t) {
  const km = Number(t?.route_distance_km);
  return Number.isFinite(km) && km > 0 ? Math.round(km * 10) / 10 : null;
}

function renderLastTripStrip() {
  let strip = document.getElementById('lastTripStrip');
  if (!strip) {
    strip = document.createElement('div');
    strip.id = 'lastTripStrip';
    strip.className = 'last-trip-strip hidden';
    document.getElementById('map')?.appendChild(strip);
  }
  if (!lastCompletedTrip) { strip.classList.add('hidden'); strip.innerHTML = ''; return; }
  const t = lastCompletedTrip;
  const km = tripKmApprox(t);
  const fare = t.driver_fare ?? t.fare ?? t.original_fare;
  const pasajero = t.passenger_name && !/^pasajero web$/i.test(String(t.passenger_name).trim()) ? esc(firstNameOf(t.passenger_name)) : 'Pasajero Livre';
  strip.innerHTML = `<div><strong>Último viaje · ${t.is_street ? 'Pasajero de la calle' : pasajero}</strong><span>${fare != null ? money(fare) : 'Importe no informado'} · ${km != null ? `${String(km).replace('.', ',')} km` : 'Distancia no informada'}</span></div><small>Se oculta al ponerte Disponible</small>`;
  strip.classList.remove('hidden');
}

function openTripDetail(t) {
  const km = tripKmApprox(t);
  const pasajero = t.passenger_name && !/^pasajero web$/i.test(String(t.passenger_name).trim()) ? firstNameOf(t.passenger_name) : 'Pasajero Livre';
  const fecha = t.completed_at ? new Date(t.completed_at).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }) : 'Sin fecha';
  $('tripDetailBody').innerHTML = `
    <dl class="trip-detail-list">
      ${t.is_street ? '<dt>Tipo</dt><dd>Viaje de la calle</dd>' : ''}
      <dt>Pasajero</dt><dd>${esc(pasajero)}</dd>
      <dt>Origen</dt><dd>${esc(t.origin || '—')}</dd>
      <dt>Destino</dt><dd>${esc(t.destination || '—')}</dd>
      <dt>Fecha</dt><dd>${esc(fecha)}</dd>
      <dt>Distancia</dt><dd>${km != null ? `${String(km).replace('.', ',')} km por calle` : 'No informada'}</dd>
      <dt>Importe</dt><dd>${t.driver_fare != null || t.fare != null ? money(t.driver_fare ?? t.fare) : 'No informado'}</dd>
    </dl>`;
  $('tripDetailModal').classList.remove('hidden');
  $('tripDetailModal').setAttribute('aria-hidden', 'false');
}

const streetTagHtml = item => item?.is_street ? '<em class="street-tag">Viaje de la calle</em>' : '';

async function loadTripsHistory() {
  const list = $('tripsHistoryList');
  const from = $('tripsHistoryFrom')?.value;
  const to = $('tripsHistoryTo')?.value;
  if (!from || !to) { list.innerHTML = '<p class="comms-notice">Elegí las dos fechas.</p>'; return; }
  if (from > to) { list.innerHTML = '<p class="comms-notice">La fecha "Desde" no puede ser posterior a "Hasta".</p>'; return; }
  list.innerHTML = '<p class="comms-notice">Cargando viajes…</p>';
  if (DEMO) { list.innerHTML = '<p class="comms-notice">Modo demo: sin viajes guardados.</p>'; return; }
  try {
    const r = await fetch(`${API}/mobility/driver/history?date_from=${encodeURIComponent(from)}&date_to=${encodeURIComponent(to)}`, { headers: h(), cache: 'no-store' });
    if (!r.ok) throw Error(r.status);
    const data = await r.json();
    const items = data.items || [];
    if (!items.length) { list.innerHTML = '<p class="comms-notice">No hay viajes finalizados en el período elegido.</p>'; return; }
    list.innerHTML = items.map((item, i) => `<button type="button" class="trip-history-row" data-trip-index="${i}">${streetTagHtml(item)}<strong>${esc(item.origin)} → ${esc(item.destination)}</strong><span>${esc(item.completed_at ? new Date(item.completed_at).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }) : 'Sin fecha')} · ${item.driver_fare != null ? money(item.driver_fare) : '—'}</span></button>`).join('');
    list.querySelectorAll('[data-trip-index]').forEach(btn => btn.addEventListener('click', () => openTripDetail({
      ...items[Number(btn.dataset.tripIndex)],
      origin: items[Number(btn.dataset.tripIndex)].origin,
      destination: items[Number(btn.dataset.tripIndex)].destination,
    })));
  } catch (e) {
    list.innerHTML = '<p class="comms-notice">No se pudieron cargar los viajes. Revisá la conexión.</p>';
  }
}

async function openTripsHistory() {
  const modal = $('tripsHistoryModal');
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  const today = localDateInput();
  const weekAgo = new Date(Date.now() - 7 * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  if ($('tripsHistoryFrom') && !$('tripsHistoryFrom').value) $('tripsHistoryFrom').value = weekAgo;
  if ($('tripsHistoryTo') && !$('tripsHistoryTo').value) $('tripsHistoryTo').value = today;
  await loadTripsHistory();
}

document.addEventListener('DOMContentLoaded', () => {
  $('tripsHistoryButton')?.addEventListener('click', openTripsHistory);
  $('tripsHistorySearch')?.addEventListener('click', loadTripsHistory);
  $('tripsHistoryClose')?.addEventListener('click', () => { $('tripsHistoryModal').classList.add('hidden'); $('tripsHistoryModal').setAttribute('aria-hidden', 'true'); });
  $('tripDetailClose')?.addEventListener('click', () => { $('tripDetailModal').classList.add('hidden'); $('tripDetailModal').setAttribute('aria-hidden', 'true'); });
});
let currentDriverSnapshot = null;
const PREFS_KEY = 'livre_driver_preferences';
const DEFAULT_PREFS = { theme: 'light', tone: 'livre', tapSound: true, volume: 70, fontScale: '16', voiceSpeed: '1' };
let preferences = { ...DEFAULT_PREFS };

const OPERATIONAL_STATUS_LABELS = {
  available: '🟢 Disponible',
  unavailable: '⚪ No disponible',
  out_of_service: '🔴 Fuera de servicio',
};
const DRIVER_MARKER_COLORS = {
  available: '#2de08b',
  unavailable: '#9aa0aa',
  out_of_service: '#e8003d',
};

const NATIVE_SHELL = typeof window !== 'undefined' && !!window.AndroidGps;

/* ══════════════════════════════════════════════════════════════
   MODO DEMO
   ─────────────────────────────────────────────────────────────
   Activado cuando el usuario ingresa demo / demo.
   • No hace ninguna llamada al backend.
   • Simula el flujo completo: assigned → arriving → in_progress → completed.
   • Para desactivarlo: setDemoMode(false) o recargar la página.
   Hermes no necesita tocar este bloque.
══════════════════════════════════════════════════════════════ */
let DEMO = false;

const DEMO_TRIP = {
  id:          'DEMO-001',
  origin:      'Av. Alem 945, Bahía Blanca',
  destination: 'Ruta Provincial 51, Km 7',
  fare:        4800,
  status:      'searching',
};

function setDemoMode(active) {
  DEMO = active;
  if (active) {
    console.info('[DEMO] Modo demo activo. Sin llamadas al backend.');
  }
}

/** En modo DEMO simula cambio de estado localmente */
function demoChangeStatus(status) {
  DEMO_TRIP.status = status;
  selected = { ...DEMO_TRIP };
  trips = [selected];
  render();
}

/** En modo DEMO simula GPS con coordenadas fijas de Bahía Blanca */
function demoStartGps() {
  // Posición inicial: centro de Bahía Blanca
  const lat = -38.7183;
  const lng = -62.2663;
  setMapMarker(lat, lng);
  gpsState.provider = 'ACTIVE';
  gpsState.backend = 'SYNCED';
    window._lastGpsSentAt = Date.now();
    updateGpsPill();
  updateGpsPill();
  let tick = 0;
  const demoGpsInterval = setInterval(() => {
    if (!DEMO) { clearInterval(demoGpsInterval); return; }
    tick++;
    setMapMarker(lat + (Math.random() - 0.5) * 0.001,
                 lng + (Math.random() - 0.5) * 0.001);
  }, 4000);
}

/* ── Utils ──────────────────────────────────────────────────── */
const $  = id => document.getElementById(id);
const h  = ()  => ({
  'Authorization': `Bearer ${token}`,
  'Content-Type': 'application/json',
  'X-Device-ID': deviceId,
});
const esc = v  => String(v || '').replace(/[&<>"']/g,
  c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;' }[c]));

// Avisos informativos (GPS, conexión, nuevos viajes) no se muestran: quedan en el diagnóstico.
const QUIET_NOTICE = /GPS|ubicaci|Brave|Sin conexi|Nuevo viaje|Reconectando|Livi|ruta|trazar/i;
function showNotice(msg) {
  if (QUIET_NOTICE.test(String(msg || ''))) { diagLog('notice_quiet', { msg: String(msg).slice(0, 80) }); return; }
  const el = $('notice');
  if (!el) return;
  // Se saca de la tarjeta: dentro de ella, un aviso fijo se movía con la tarjeta.
  if (el.parentElement !== document.body) document.body.appendChild(el);
  el.textContent = msg;
  el.classList.remove('hidden');
  // Se cierra con un toque y se va solo a los 7 s: antes quedaba fijo tapando la pantalla.
  el.onclick = clearNotice;
  clearTimeout(showNotice.timer);
  showNotice.timer = setTimeout(() => { if (el.textContent === msg) clearNotice(); }, 7000);
}
function clearNotice() { $('notice')?.classList.add('hidden'); }

function showTripNotice(msg) {
  const existing = $('tripNoticeOverlay');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = 'tripNoticeOverlay';
  overlay.className = 'trip-notice-overlay';
  overlay.innerHTML = `<div class="trip-notice-card"><span>${esc(msg)}</span><button type="button" aria-label="Cerrar">×</button></div>`;
  overlay.querySelector('button').onclick = () => overlay.remove();
  document.body.appendChild(overlay);
  window.setTimeout(() => {
    if (document.getElementById('tripNoticeOverlay') === overlay) overlay.remove();
  }, 60000);
}

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'es-AR'; u.rate = .94;
  speechSynthesis.speak(u);
}

const TONE_SOURCES = {
  // MP3 covers Safari versions without Ogg/Vorbis support. Ogg remains as
  // a fallback for browsers that prefer it or cannot decode MP3.
  livre: ['assets/audio/livre-viaje.mp3', 'assets/audio/livre-viaje.ogg'],
  car_horn: ['assets/audio/car-horn-3.mp3', 'assets/audio/car-horn-3.ogg'],
  bus_horn: ['assets/audio/bus-horn-real.mp3', 'assets/audio/bus-horn-real.ogg'],
  truck_horn: ['assets/audio/truck-horn-real.mp3', 'assets/audio/truck-horn-real.ogg'],
};
const TONE_MIME_TYPES = { mp3: 'audio/mpeg', ogg: 'audio/ogg; codecs="vorbis"' };

let alertAudio = null;
let alertAudioUnlocked = false;
let alertAudioUnlockPromise = null;

function toneSources(tone = preferences.tone) {
  return TONE_SOURCES[tone] || TONE_SOURCES.livre;
}

function supportedToneSource(tone = preferences.tone) {
  const probe = document.createElement('audio');
  return toneSources(tone).find(source => {
    const extension = source.split('.').pop();
    return !probe.canPlayType || probe.canPlayType(TONE_MIME_TYPES[extension]) !== '';
  }) || toneSources(tone)[0];
}

function createAlertAudio(tone = preferences.tone) {
  const audio = new Audio(supportedToneSource(tone));
  audio.preload = 'auto';
  audio.volume = Math.max(0, Math.min(1, Number(preferences.volume) / 100));
  return audio;
}

function unlockAlertAudio() {
  if (alertAudioUnlocked) return Promise.resolve(true);
  if (alertAudioUnlockPromise) return alertAudioUnlockPromise;
  try {
    alertAudio = createAlertAudio();
    // En el iPhone el volumen no se puede bajar desde la página: se silencia con
    // "muted", si no la bocina sonaba entera al abrir la app sin que hubiera viaje.
    alertAudio.muted = true;
    alertAudio.volume = 0;
    alertAudioUnlockPromise = Promise.resolve(alertAudio.play()).then(() => {
      alertAudio.pause();
      alertAudio.currentTime = 0;
      alertAudio.muted = false;
      alertAudio.volume = Math.max(0, Math.min(1, Number(preferences.volume) / 100));
      alertAudioUnlocked = true;
      diagLog('alert_audio_unlocked');
      return true;
    }).catch(e => {
      try { alertAudio.pause(); alertAudio.muted = false; } catch (_) {}
      diagLog('alert_audio_unlock_failed', { error: String(e?.name || e?.message || e).slice(0, 80) });
      alertAudioUnlockPromise = null;
      return false;
    });
    return alertAudioUnlockPromise;
  } catch (e) {
    diagLog('alert_audio_create_failed', { error: String(e?.name || e?.message || e).slice(0, 80) });
    return Promise.resolve(false);
  }
}

let tripAlertTimer = null;
let tripAlertStopTimer = null;
let tripAlertTripId = null;
let tripAlertGeneration = 0;

function stopTripAlert() {
  tripAlertGeneration += 1;
  if (tripAlertTimer !== null) window.clearInterval(tripAlertTimer);
  if (tripAlertStopTimer !== null) window.clearTimeout(tripAlertStopTimer);
  tripAlertTimer = null;
  tripAlertStopTimer = null;
  tripAlertTripId = null;
}

function startTripAlert(tripId, fallback) {
  stopTripAlert();
  const generation = tripAlertGeneration;
  tripAlertTripId = String(tripId);
  const ring = () => {
    if (generation !== tripAlertGeneration || tripAlertTripId !== String(tripId)) return;
    if (document.visibilityState === 'visible') {
      if (playNativeSound('trip_' + preferences.tone)) return;
      if (window.LivreSound?.isAvailable()) { window.LivreSound.play(supportedToneSource(), 1, 'trip'); return; }
      beep().then(played => {
        if (generation === tripAlertGeneration && tripAlertTripId === String(tripId) && !played) fallback();
      });
    } else {
      fallback();
    }
  };
  ring();
  tripAlertTimer = window.setInterval(ring, 5000);
  tripAlertStopTimer = window.setTimeout(stopTripAlert, 30000);
}
// APK v22+: el teléfono reproduce el sonido (no depende del permiso de audio del navegador).
function playNativeSound(name) {
  try {
    if (!NATIVE_SHELL || typeof window.AndroidGps?.playSound !== 'function') return false;
    if (Number(preferences.volume) <= 0) return true;
    return window.AndroidGps.playSound(String(name)) === true;
  } catch (_) { return false; }
}

// Toques de botón y sonidos cortos: js/livre-sound.js (librería SND), igual en toda la suite.
function configureLivreSound() {
  window.LivreSound?.configure({
    tapEnabled: () => preferences.tapSound !== false,
    volume: () => Math.max(0, Math.min(100, Number(preferences.volume))) / 100,
  });
}
function playTapSound() { window.LivreSound?.play('tap', 0.8); }
function installTapSound() { configureLivreSound(); }

async function beep() {
  try {
    const source = supportedToneSource();
    if (!alertAudio || alertAudio.src !== new URL(source, location.href).href) {
      alertAudio = createAlertAudio();
      alertAudioUnlocked = false;
      alertAudioUnlockPromise = null;
    }
    if (!alertAudioUnlocked) {
      const unlocked = await unlockAlertAudio();
      if (!unlocked) throw Error('audio_locked');
    }
    alertAudio.muted = false;
    alertAudio.volume = Math.max(0, Math.min(1, Number(preferences.volume) / 100));
    alertAudio.currentTime = 0;
    await alertAudio.play();
    console.info('[ALERT] web audio played', preferences.tone);
    return true;
  } catch (e) {
    diagLog('alert_audio_play_failed', { error: String(e?.name || e?.message || e).slice(0, 80) });
    console.warn('[ALERT] web audio blocked', e);
    return false;
  }
}

function playCancellationAlert() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const now = context.currentTime;
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(260, now);
    oscillator.frequency.exponentialRampToValueAtTime(130, now + 0.18);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.2);
    window.setTimeout(() => context.close().catch(() => {}), 350);
  } catch (_) {}
}

function installAudioGestureUnlock() {
  const events = ['pointerdown', 'touchstart', 'keydown'];
  const onGesture = () => {
    void unlockAlertAudio().then(unlocked => {
      if (unlocked) events.forEach(event => window.removeEventListener(event, onGesture, true));
    });
  };
  events.forEach(event => window.addEventListener(event, onGesture, { capture: true, passive: true }));
}

function loadPreferences() {
  try { preferences = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch (_) {}
  if (!['dark', 'light'].includes(preferences.theme)) preferences.theme = DEFAULT_PREFS.theme;
  // Rediseño: el tema oscuro pasa a ser el predeterminado una sola vez; después se respeta lo que elija el conductor.
  if (!preferences.darkDefaultApplied) {
    preferences.theme = 'dark';
    preferences.darkDefaultApplied = true;
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(preferences)); } catch (_) {}
  }
  // Tono nuevo de Livre: reemplaza una sola vez la bocina que venía por defecto.
  if (!preferences.livreToneApplied) {
    if (!preferences.tone || preferences.tone === 'car_horn') preferences.tone = 'livre';
    preferences.livreToneApplied = true;
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(preferences)); } catch (_) {}
  }
  if (!Object.prototype.hasOwnProperty.call(TONE_SOURCES, preferences.tone)) preferences.tone = DEFAULT_PREFS.tone;
  if (!Number.isFinite(Number(preferences.volume))) preferences.volume = DEFAULT_PREFS.volume;
  preferences.volume = Math.max(0, Math.min(100, Number(preferences.volume)));
  let fontScale = Number(preferences.fontScale);
  // Migra el porcentaje anterior (0.85–1.3) al mismo rango en px del CRM.
  if (fontScale >= 0.85 && fontScale <= 1.3) fontScale = Math.round(fontScale * 16);
  if (!Number.isFinite(fontScale) || fontScale < 12 || fontScale > 18) fontScale = Number(DEFAULT_PREFS.fontScale);
  preferences.fontScale = String(fontScale);
  document.documentElement.style.setProperty('--font-size-base', `${fontScale}px`);
  document.documentElement.style.setProperty('--ui-scale', String(fontScale / 16));
  document.body.dataset.theme = preferences.theme;
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = preferences.theme === 'light' ? '#f7f8fa' : '#07080a';
  if ($('themeSelect')) $('themeSelect').value = preferences.theme;
  applyDriverMapTheme();
  if ($('arrivalTone')) $('arrivalTone').value = preferences.tone;
  if ($('tapSoundSetting')) $('tapSoundSetting').checked = preferences.tapSound !== false;
  if ($('volumeRange')) { $('volumeRange').value = preferences.volume; $('volumeValue').textContent = `${preferences.volume}%`; }
  if ($('fontScaleRange')) { $('fontScaleRange').value = preferences.fontScale; $('fontScaleValue').textContent = `${Math.round(Number(preferences.fontScale) / 16 * 100)}%`; }
}
function savePreferences() { localStorage.setItem(PREFS_KEY, JSON.stringify(preferences)); }
// Dirección corta para mostrar: "Calle número, Localidad, Provincia". No cambia el dato guardado.
function shortAddress(address) {
  const raw = String(address || '').replace(/,\s*Argentina$/i, '').trim();
  if (!raw) return '';
  const clean = p => p.trim().replace(/^[A-Z]?\d{4}[A-Z]{0,3}\s+/i, '');
  const parts = raw.split(',').map(clean).filter(Boolean)
    .filter(p => !/^Provincia de /i.test(p) && !/^Buenos Aires$/i.test(p) && !/^[A-Z]?\d{4}[A-Z]{0,3}$/i.test(p));
  if (!parts.length) return raw;
  const isNumber = x => /^\d+[a-zA-Z]?$/.test(x);
  const isNoise = x => /^(Centro .*|Cuartel .*|Barrio .*|Partido de .*|Municipio .*)$/i.test(x);
  let street = parts[0];
  if (isNumber(parts[0]) && parts[1]) street = `${parts[1]} ${parts[0]}`;
  else if (parts[1] && isNumber(parts[1])) street = `${parts[0]} ${parts[1]}`;
  const streetName = street.split(' ').slice(0, -1).join(' ');
  const rest = parts.filter(x => x !== street && x !== streetName && !isNumber(x));
  const partido = parts.find(x => /^Partido de /i.test(x));
  const city = rest.find(x => !isNoise(x)) || (partido ? partido.replace(/^Partido de\s+/i, '') : '');
  return city ? `${street}, ${city}` : street;
}
function toggleTheme() { preferences.theme = preferences.theme === 'light' ? 'dark' : 'light'; savePreferences(); loadPreferences(); }
let activeModal = null;
let modalReturnFocus = null;
function setModalOpen(id, open) {
  const modal = $(id);
  if (!modal) return;
  if (open) {
    modalReturnFocus = document.activeElement;
    activeModal = modal;
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    const focusTarget = modal.querySelector('button, input, select, [tabindex]:not([tabindex="-1"])');
    focusTarget?.focus();
  } else {
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
    if (activeModal === modal) activeModal = null;
    if (modalReturnFocus && document.contains(modalReturnFocus)) modalReturnFocus.focus();
    modalReturnFocus = null;
  }
}
function closeActiveModal() { if (activeModal) setModalOpen(activeModal.id, false); }
function operationalControlsHtml() {
  return `<section class="operational-panel" aria-label="Estado operativo">
    <div class="operational-panel-title">Estado del conductor</div>
    <div class="operational-panel-buttons">
      ${Object.entries(OPERATIONAL_STATUS_LABELS).map(([status, label]) => `<button type="button" class="operational-panel-button" data-operational-status="${status}">${label.replace(/^\S+\s/, '')}</button>`).join('')}
    </div>
  </section>`;
}

function operationalStatusCompactHtml() {
  return '';
}

/* ── Formatear tarifa ───────────────────────────────────────── */
function formatFare(t) {
  const v = t?.driver_fare ?? t?.fare;
  if (v == null || v === '') return null;
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).format(Number(v));
}

function commercialFareValues(t) {
  const customerFare = t?.original_fare ?? t?.fare ?? t?.final_fare;
  if (customerFare == null || customerFare === '' || !Number.isFinite(Number(customerFare))) return null;
  const customer = Number(customerFare);
  // El chofer ve el mismo precio que el pasajero, sin descuentos.
  const driver = customer;
  if (!Number.isFinite(driver)) return null;
  return { customer, commission: customer - driver, driver };
}

function driverFareLabel() {
  return 'Valor';
}

function driverFareHtml(t) {
  const values = commercialFareValues(t);
  if (!values) return '';
  return `<div class="fare-row"><span class="fare-label">${driverFareLabel(t)}</span><span class="fare-value">${formatFare({ fare: values.driver })}</span></div>`;
}

function finalFareHtml(t) {
  const finalFare = t?.original_fare ?? t?.fare;
  if (finalFare == null || finalFare === '') return '';
  return `<div class="fare-row"><span class="fare-label">Tarifa cliente (100%)</span><span class="fare-value">${formatFare({ fare: finalFare })}</span></div>`;
}

function tripQueueHtml(current) {
  const pending = trips.filter(t => isPendingOffer(t) && String(t.id) !== String(current?.id));
  if (!pending.length) return '';
  return `<section class="trip-queue" aria-label="Pedidos nuevos">
    <div class="trip-queue-heading">
      <div><div class="trip-queue-title">Otros pedidos recibidos</div><small>${pending.length} pendiente${pending.length === 1 ? '' : 's'}</small></div>
      <div class="trip-queue-tools">
        <button type="button" class="trip-queue-tool" data-trip-refresh>Actualizar</button>
        <button type="button" class="trip-queue-tool danger" data-trip-clear>Limpiar</button>
      </div>
    </div>
    ${pending.map(t => `<button type="button" class="trip-queue-item" data-trip-select="${esc(t.id)}">
      <span><strong>${esc(t.origin)}</strong><small>${esc(t.destination)}</small></span>
      <span class="trip-queue-arrow">Ver ›</span>
    </button>`).join('')}
  </section>`;
}

function bindTripQueue() {
  document.querySelectorAll('[data-trip-select]').forEach(button => {
    button.onclick = () => {
      const found = trips.find(t => String(t.id) === String(button.dataset.tripSelect));
      if (!found) return;
      selected = found;
      render();
    };
  });
  document.querySelectorAll('[data-trip-refresh]').forEach(button => {
    button.onclick = () => { button.disabled = true; loadTrips().finally(() => { button.disabled = false; }); };
  });
  document.querySelectorAll('[data-trip-clear]').forEach(button => {
    button.onclick = () => clearPendingTrips();
  });
}

function clearPendingTrips() {
  const pendingIds = trips
    .filter(t => isPendingOffer(t) && String(t.id) !== String(selected?.id))
    .map(t => String(t.id));
  pendingIds.forEach(id => rememberRejectedTrip(id));
  trips = trips.filter(t => !pendingIds.includes(String(t.id)));
  if (selected && pendingIds.includes(String(selected.id))) selected = null;
  selectNextPendingTrip();
  showNotice(pendingIds.length ? 'Ofertas limpiadas de este dispositivo.' : 'No hay ofertas pendientes para limpiar.');
}

function selectNextPendingTrip() {
  const next = trips.find(isPendingOffer);
  selected = next || null;
  render();
  return next;
}

function serviceTypeLabel(t) {
  if (t?.service_type_name) return t.service_type_name;
  return String(t?.service_type_id) === '1' ? 'Express' : String(t?.service_type_id) === '2' ? 'Ahorro' : null;
}

function scheduledTripLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'full', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires',
  }).format(date);
}

// El API debe ordenar por fecha, pero la UI no depende del orden accidental
// en que el navegador resuelva o reciba una respuesta de polling.
function orderTripsNewestFirst(list) {
  return [...list].sort((a, b) => {
    const dateA = Date.parse(a?.created_at || '');
    const dateB = Date.parse(b?.created_at || '');
    if (Number.isFinite(dateA) && Number.isFinite(dateB) && dateA !== dateB) return dateB - dateA;
    if (Number.isFinite(dateA) !== Number.isFinite(dateB)) return Number.isFinite(dateB) - Number.isFinite(dateA);
    const idA = Number(a?.id);
    const idB = Number(b?.id);
    if (Number.isFinite(idA) && Number.isFinite(idB) && idA !== idB) return idB - idA;
    return 0;
  });
}

const DRIVER_CARD_STATUSES = ['scheduled', 'searching', 'assigned', 'arriving', 'in_progress'];

function operationalTripsOnly(list) {
  return Array.isArray(list)
    ? list.filter(trip => trip && DRIVER_CARD_STATUSES.includes(trip.status))
    : [];
}

function selectPrimaryTrip(list, current) {
  // Una solicitud nueva reemplaza solo otra solicitud pendiente. Si ya hay
  // un viaje aceptado/en curso, ese viaje sigue siendo la tarjeta principal.
  // Los viajes `searching` son ofertas globales y no son tarjetas del
  // conductor hasta que el backend los asigna.
  // Siempre devolvemos la instancia recién recibida: conservar `current`
  // podía dejar origen/destino/status de una respuesta anterior en pantalla.
  const latestCurrent = current && list.find(t => String(t.id) === String(current.id));
  if (latestCurrent && isActiveTrip(latestCurrent)) return latestCurrent;
  // Al recargar la página todavía no hay `current`: si el conductor ya tiene
  // un viaje en curso, ese es el principal y no se muestra una oferta nueva.
  const ongoing = list.find(isActiveTrip);
  if (ongoing) return ongoing;
  return list.find(isPendingOffer) || null;
}

/* ══════════════════════════════════════════════════════════════
   RENDER — la pantalla cambia según el estado del viaje
══════════════════════════════════════════════════════════════ */
const STATUS_LABEL = {
  scheduled:   'Viaje programado',
  assigned:    'En camino al pasajero',
  arriving:    'Esperando al pasajero',
  in_progress: 'Viaje en curso',
  completed:   'Viaje finalizado',
  cancelled:   'Viaje cancelado',
};

const ACTION_LABEL = {
  assigned:    '→ LLEGUÉ',
  arriving:    '→ INICIAR VIAJE',
  in_progress: '✓ FINALIZAR VIAJE',
};

// Paradas del viaje (cargadas desde el backend; se muestran en el resumen del viaje activo)
const tripStopsCache = {};
const tripStopsRequested = new Set();

function stopsRowsHtml(t) {
  const stops = tripStopsCache[t.id];
  if (!stops || !stops.length) return '';
  return stops.map((st) => `
        <div class="trip-row">
          <span class="trip-row-icon">🛑</span>
          <div class="trip-row-text">
            <small>Parada ${esc(String(st.position))}</small>
            ${esc(shortAddress(st.address))}
          </div>
        </div>`).join('');
}

// Se consulta en cada refresco (no una sola vez): si el pasajero agrega una parada
// con el viaje ya tomado, el conductor tiene que verla y el trazo tiene que cambiar.
async function loadTripStops(tripId) {
  if (!tripId || tripStopsRequested.has(String(tripId))) return;
  tripStopsRequested.add(String(tripId));
  try {
    const r = await fetch(`${API}/mobility/driver/trips/${encodeURIComponent(tripId)}/stops?_=${Date.now()}`, { headers: h(), cache: 'no-store' });
    if (!r.ok) return;
    const stops = await r.json();
    const key = String(tripId);
    const previous = tripStopsCache[key] || [];
    const next = Array.isArray(stops) ? stops : [];
    const before = JSON.stringify(previous);
    tripStopsCache[key] = next;
    if (JSON.stringify(next) !== before) {
      // Cambió el recorrido: descartar el trazo guardado y volver a dibujarlo.
      for (const cacheKey of [...routeCache.keys()]) {
        if (cacheKey.startsWith(`${key}:`)) routeCache.delete(cacheKey);
      }
      if (next.length > previous.length && selected && String(selected.id) === key) {
        const added = next[next.length - 1];
        showNotice(`Se agregó una parada: ${shortAddress(added.address)}. El recorrido cambió.`);
      }
      render();
      if (selected && String(selected.id) === key && tripUsesMapRoute(selected.status)) {
        void loadTripRoute(tripRoutePhase(selected.status));
      }
    }
  } catch (_) {
    // Se reintenta en el próximo refresco.
  } finally {
    tripStopsRequested.delete(String(tripId));
  }
}

let infoTrip = null;
function togglePassengerInfo(open) {
  passengerInfoOpen = Boolean(open);
  renderTripInfoSheet();
}
function renderTripInfoSheet() {
  let node = document.getElementById('tripInfoSheet');
  const t = infoTrip;
  if (!passengerInfoOpen || !t || !isActiveTrip(t)) {
    if (node) { node.classList.remove('open'); }
    if (!t || !isActiveTrip(t)) passengerInfoOpen = false;
    return;
  }
  if (!node) {
    node = document.createElement('div');
    node.id = 'tripInfoSheet';
    node.className = 'trip-info-sheet';
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-label', 'Info del viaje');
    document.body.appendChild(node);
  }
  const stops = (tripStopsCache[t.id] || []).map((st) => `<div class="tis-stop stop"><i></i><span><small>Parada ${esc(String(st.position))}</small>${esc(shortAddress(st.address))}</span></div>`).join('');
  const fare = t.driver_fare ?? t.fare;
  const km = formatRouteDistance(remainingRouteKm(plannedRoutePoints, lastDriverPoint) ?? routeSummary?.distance_km);
  const rawName = String(t.passenger_name || '').trim();
  const name = rawName && !/^pasajero( web| de prueba)?$/i.test(rawName) && !/^[+\d\s-]+$/.test(rawName) ? firstNameOf(rawName) : 'Pasajero';
  node.innerHTML = `
    <div class="tis-backdrop" onclick="togglePassengerInfo(false)"></div>
    <div class="tis-card">
      <span class="tis-handle"></span>
      <div class="tis-head"><strong>Info del viaje</strong><button type="button" class="tis-close" onclick="togglePassengerInfo(false)" aria-label="Cerrar">×</button></div>
      <div class="tis-route">
        <div class="tis-stop origin"><i></i><span><small>Origen</small>${esc(shortAddress(t.origin) || 'No informado')}</span></div>
        ${stops}
        <div class="tis-stop dest"><i></i><span><small>Destino</small>${esc(shortAddress(t.destination) || 'No informado')}</span></div>
      </div>
      <div class="tis-grid">
        <span><small>Tarifa</small><strong>${fare != null ? money(fare) : '—'}</strong></span>
        <span><small>Servicio</small><strong>${esc(serviceTypeLabel(t) || 'Livre')}</strong></span>
        <span><small>Distancia</small><strong>${esc(km)}</strong></span>
        <span><small>Pasajero</small><strong>${esc(name)}</strong></span>
      </div>
    </div>`;
  requestAnimationFrame(() => node.classList.add('open'));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && passengerInfoOpen) togglePassengerInfo(false); });

function passengerContactHtml(t) {
  infoTrip = t;
  if (passengerInfoOpen) setTimeout(() => renderTripInfoSheet(), 0);
  const rawName = String(t.passenger_name || '').trim();
  const name = rawName && !/^pasajero( web| de prueba)?$/i.test(rawName) && !/^[+\d\s-]+$/.test(rawName) ? firstNameOf(rawName) : 'Pasajero';
  const digits = String(t.passenger_phone || '').replace(/\D/g, '');
  const hasPhone = digits.length >= 8;
  const wa = digits.startsWith('54') ? digits : (digits.length === 10 ? '549' + digits : digits);
  return `<div class="passenger-contact">
    <span class="passenger-contact-avatar">${esc(name.charAt(0).toUpperCase())}</span>
    <span class="passenger-contact-text"><small>Pasajero</small><strong>${esc(name)}</strong><em>${hasPhone ? esc(t.passenger_phone) : 'Sin teléfono'}</em></span>
    ${hasPhone ? `<a class="passenger-contact-btn call" href="tel:${esc(String(t.passenger_phone).replace(/[^0-9+]/g, ''))}" aria-label="Llamar al pasajero"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg></a><a class="passenger-contact-btn wa" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener" aria-label="Escribir por WhatsApp"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-12.4 7.4L3 21l2.1-5.4A8.4 8.4 0 1 1 21 11.5z"/></svg></a>` : ''}
    <button type="button" class="passenger-contact-btn info" onclick="togglePassengerInfo(true)" aria-label="Ver info del viaje"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/></svg></button>
  </div>`;
}

function render() {
  clearNotice();

  // `searching` es una oferta global entregada a cada conductor disponible.
  const t = selected && DRIVER_CARD_STATUSES.includes(selected.status)
    ? selected
    : selected?.status === 'completed'
      ? selected
      : trips.find(isPendingOffer);
  if (!t || !isPendingOffer(t)) stopTripAlert();
  document.body.classList.toggle('trip-active', isActiveTrip(t));
  if (!isActiveTrip(t) && passengerInfoOpen) { passengerInfoOpen = false; renderTripInfoSheet(); }

  const sheet  = $('sheet');
  const inner  = $('sheetInner');

  // ── Sin viaje ────────────────────────────────────────────── */
  if (!t) {
    sheet.className = 'sheet empty-state';
    inner.innerHTML = `
      ${streetStartHtml()}
      ${operationalControlsHtml()}
      <div id="notice" class="notice hidden"></div>`;
    renderOperationalStatus();
    placeStreetStart();
    return;
  }

  selected = t;
  const st = t.status;

  // ── Viaje asignado (alerta) ──────────────────────────────── */
  if (isPendingOffer(t)) {
    const isScheduled = Boolean(t.scheduled_at);
    const scheduledAccepted = isScheduled && st === 'assigned';
    sheet.className = 'sheet alert-mode';
    inner.innerHTML = `
      <div class="trip-alert">
        <div class="alert-badge">
          <span class="alert-pulse"></span>
          ${DEMO ? '🧪 DEMO — ' : ''}${isScheduled ? 'Viaje programado' : 'Viaje nuevo'}
        </div>
        <div class="alert-title">${scheduledAccepted ? 'Viaje programado aceptado' : isScheduled ? '¿Aceptás este viaje programado?' : '¿Aceptás este viaje?'}</div>
        ${isScheduled ? `<div class="scheduled-trip-highlight"><small>HORA DEL VIAJE</small><strong>${esc(scheduledTripLabel(t.scheduled_at))}</strong><span>La búsqueda comienza con anticipación. Aceptá para reservar este horario.</span></div>` : ''}

        ${t.passenger_name && !/^pasajero web$/i.test(String(t.passenger_name).trim()) ? `<div class="passenger-card"><strong>Pasajero: ${esc(firstNameOf(t.passenger_name))}</strong>${t.passenger_phone ? `<small>Tel: <a class="passenger-phone-link" href="tel:${esc(String(t.passenger_phone).replace(/[^0-9+]/g, ""))}">${esc(t.passenger_phone)}</a></small>` : ""}</div>` : ""}
        <div class="route-card">
          <div class="route-stop">
            <div class="stop-marker">
              <span class="stop-dot origin"></span>
              <span class="stop-line"></span>
            </div>
            <div>
              <div class="stop-label">Origen</div>
              <div class="stop-address">${esc(shortAddress(t.origin))}</div>
            </div>
          </div>
          <div class="route-stop">
            <div class="stop-marker">
              <span class="stop-dot dest"></span>
            </div>
            <div>
              <div class="stop-label">Destino</div>
              <div class="stop-address">${esc(shortAddress(t.destination))}</div>
            </div>
          </div>
        </div>

        <div class="fare-row">
          <span class="fare-label">Tipo de servicio</span>
          <span class="fare-value">${serviceTypeLabel(t) ? esc(serviceTypeLabel(t)) : 'No informado'}</span>
        </div>
        ${driverFareHtml(t)}

        ${tripKmRowHtml(t)}
        <div class="alert-actions">
          ${scheduledAccepted
            ? '<button class="btn-accept" disabled>Viaje aceptado</button><button class="btn-primary green" onclick="startScheduledTrip()">Salir hacia el origen</button>'
            : (acceptInFlight ? '<button class="btn-accept" disabled>Aceptando…</button>' : '<button class="btn-accept" onclick="acceptTrip()">Aceptar viaje</button>')}
          ${st === 'assigned'
            ? '<button class="btn-reject" onclick="rejectTrip()">Rechazar</button>'
            : '<button class="btn-reject" onclick="dismissTrip()">No aceptar</button>'}
        </div>
        ${scheduledAccepted ? streetStartHtml() : ''}
      </div>
      ${tripQueueHtml(t)}
      <div id="notice" class="notice hidden" aria-live="polite"></div>`;
    bindTripQueue();
    return;
  }

  // ── Viaje en curso / en camino ───────────────────────────── */
  sheet.className = 'sheet active-mode';

  if (t.is_street) {
    inner.innerHTML = streetTripHtml(t);
    bindTripQueue();
    renderOperationalStatus();
    return;
  }

  const isEnRoute    = st === 'assigned';
  const isArriving   = st === 'arriving';
  const isInProgress = st === 'in_progress';
  const isCompleted  = st === 'completed';

  let statusHtml = '';
  if (isEnRoute)     statusHtml = `<div class="active-status"><span class="active-status-dot"></span><span class="active-status-text">${DEMO ? '🧪 DEMO — ' : ''}En camino al pasajero</span></div>`;
  if (isArriving)    statusHtml = `<div class="active-status amber"><span class="active-status-dot"></span><span class="active-status-text">${DEMO ? '🧪 DEMO — ' : ''}Esperando al pasajero</span></div>`;
  if (isInProgress)  statusHtml = `<div class="active-status amber"><span class="active-status-dot"></span><span class="active-status-text">${DEMO ? '🧪 DEMO — ' : ''}Viaje en curso</span></div>`;
  if (isCompleted)   statusHtml = `<div class="active-status"><span class="active-status-dot" style="background:#8b8d96;box-shadow:none"></span><span class="active-status-text" style="color:#8b8d96">Viaje finalizado</span></div>`;

  const toPickup = isEnRoute || isArriving;
  loadTripStops(t.id);
  const activeAddressLabel = toPickup ? 'Busca al pasajero' : 'Llevalo a su destino';
  const activeAddress = toPickup ? t.origin : t.destination;

  let primaryBtn = '';
  if (isEnRoute)     primaryBtn = `<button class="btn-primary green"${statusChangeInFlight ? ' disabled' : ''} onclick="nextStatus()">Llegué, estoy afuera</button>`;
  if (isArriving)    primaryBtn = `<button class="btn-primary green"${statusChangeInFlight ? ' disabled' : ''} onclick="nextStatus()">Iniciar viaje</button>`;
  if (isInProgress)  primaryBtn = `<button class="btn-primary"${statusChangeInFlight ? ' disabled' : ''} onclick="nextStatus()">Finalizar viaje</button>`;
  if (isCompleted)   primaryBtn = `<button class="btn-primary" disabled>Viaje finalizado</button>`;

  inner.innerHTML = `
    <div class="active-trip">
      ${statusHtml}
      <div class="active-compact-summary" aria-label="Resumen del viaje activo">
        <span class="active-compact-destination"><small>${activeAddressLabel}</small>${esc(shortAddress(activeAddress) || 'No informado')}</span>
        ${!isCompleted && (t.driver_fare ?? t.fare) != null ? `<span class="active-compact-mid"><small>${esc(serviceTypeLabel(t) || 'Tarifa')}</small><strong>${money(t.driver_fare ?? t.fare)}</strong></span>` : ''}
        ${!isCompleted ? `<span class="active-compact-km"><small>${toPickup ? 'Para origen' : 'Para destino'}</small><strong id="activeTripKm">${formatRouteDistance(remainingRouteKm(plannedRoutePoints, lastDriverPoint) ?? routeSummary?.distance_km)}</strong></span>` : ''}
      </div>

      ${!isCompleted ? passengerContactHtml(t) : ''}
      ${!isCompleted ? `<div id="tripInfoMarker" hidden></div>` : ''}

      <div class="trip-summary">
        <div class="trip-row">
          <span class="trip-row-icon">📍</span>
          <div class="trip-row-text">
            <small>Origen</small>
            ${esc(shortAddress(t.origin))}
          </div>
        </div>
        ${stopsRowsHtml(t)}
        <div class="trip-row">
          <span class="trip-row-icon">🏁</span>
          <div class="trip-row-text">
            <small>Destino final</small>
            ${esc(shortAddress(t.destination))}
          </div>
        </div>
        ${stopsRowsHtml(t)}
      </div>

      ${!isCompleted ? driverFareHtml(t) : ''}

      <div class="primary-actions">${primaryBtn}</div>

      ${isCompleted ? `<div class="final-fare-card">${finalFareHtml(t)}</div>` : ''}

      ${tripQueueHtml(t)}
    </div>
    <div id="notice" class="notice hidden"></div>`;

  bindTripQueue();
  renderOperationalStatus();
}

/* ══════════════════════════════════════════════════════════════
   ACCIONES DE VIAJE
══════════════════════════════════════════════════════════════ */
async function acceptTrip() {
  if (acceptInFlight || !selected) return;
  stopTripAlert();
  const tripId = String(selected.id);
  acceptInFlight = true;
  render();
  try {
    const scheduled = selected.status === 'scheduled';
    const changed = await changeStatus('assigned', tripId);
    if (!changed || !selected || String(selected.id) !== tripId) return;
    if (scheduled) {
      speak('Viaje programado aceptado. La hora exacta está en pantalla.');
      return;
    }
    activeTripId = tripId;
    // Dibujar la tarjeta de viaje en activo de inmediato, sin esperar GPS ni ruta.
    render();
    startGps();
    const gpsSync = requestImmediateGpsSync();
    const routeLoad = loadTripRoute('pickup');
    await gpsSync;
    await routeLoad;
    speak('Viaje aceptado. Comenzando a compartir ubicación.');
  } finally {
    acceptInFlight = false;
  }
}

async function startScheduledTrip() {
  if (statusChangeInFlight || !selected || selected.status !== 'assigned') return;
  const tripId = String(selected.id);
  // El viaje sigue en `assigned` (en camino); «Llegué» es quien envía `arriving`.
  enRouteTripIds.add(tripId);
  persistEnRouteTrips();
  activeTripId = tripId;
  startGps();
  requestImmediateGpsSync();
  void loadTripRoute('pickup');
  render();
  speak('Saliendo hacia el origen.');
}

function rememberRejectedTrip(id) {
  const rejectedId = String(id);
  rejectedTripIds.add(rejectedId);
  try {
    localStorage.setItem('livre_driver_rejected_trips', JSON.stringify([...rejectedTripIds]));
  } catch (e) {
    diagLog('rejected_trip_persistence_failed', { error: String(e?.message || e).slice(0, 80) });
  }
  return rejectedId;
}

async function rejectTrip() {
  if (!selected || !confirm('¿Rechazar este viaje?')) return;
  stopTripAlert();
  if (DEMO) {
    await changeStatus('cancelled');
    return;
  }
  try {
    const rejectedId = String(selected.id);
    const r = await fetch(`${API}/mobility/driver/trips/${selected.id}/reject`, {
      method: 'POST', headers: h(),
    });
    if (!r.ok) throw Error(r.status);
    await r.json();
    rememberRejectedTrip(rejectedId);
    trips = trips.filter(t => String(t.id) !== rejectedId);
    selectNextPendingTrip();
    showNotice('Rechazo registrado. El viaje queda disponible para otro conductor.');
  } catch (e) {
    showNotice('No se pudo registrar el rechazo.');
  }
}

let dismissArmedUntil = 0;
function dismissTrip() {
  if (!selected) return;
  // Doble toque para no aceptar: evita que un toque accidental descarte el viaje.
  if (Date.now() > dismissArmedUntil) {
    dismissArmedUntil = Date.now() + 3000;
    const btn = document.querySelector('.alert-actions .btn-reject');
    if (btn) btn.textContent = 'Tocá otra vez para confirmar';
    setTimeout(() => { if (Date.now() >= dismissArmedUntil) render(); }, 3100);
    return;
  }
  dismissArmedUntil = 0;
  stopTripAlert();
  const dismissedId = rememberRejectedTrip(selected.id);
  trips = trips.filter(t => String(t.id) !== dismissedId);
  selected = null;
  selectNextPendingTrip();
  showNotice('Oferta ocultada en este dispositivo. Sigue disponible para otros conductores.');
}

async function nextStatus() {
  if (statusChangeInFlight || !selected) return;
  stopTripAlert();
  const next = { assigned: 'arriving', arriving: 'in_progress', in_progress: 'completed' }[selected.status];
  if (!next) return;
  const tripId = String(selected.id);
  let changed = false;
  statusChangeInFlight = true;
  render();
  try {
    changed = await changeStatus(next, tripId);
  } finally {
    statusChangeInFlight = false;
  }
  // changeStatus() renders the returned trip while the request is marked as
  // in flight. Render once more after clearing the guard so the next action
  // becomes usable again (especially the transition to finalization).
  if (next !== 'completed' || !changed) render();
  if (changed && next === 'in_progress') {
    // La ruta es auxiliar: no debe bloquear el botón de finalización.
    void loadTripRoute('trip');
  }
  if (changed && next === 'completed') {
    finishCompletedTrip(tripId);
  }
}

function finishCompletedTrip(tripId) {
  enRouteTripIds.delete(String(tripId));
  persistEnRouteTrips();
  activeTripId = null;
  // La tarjeta desaparece, pero la ruta y el importe quedan en el mapa hasta que el conductor vuelva a Disponible.
  if (selected && String(selected.id) === String(tripId)) lastCompletedTrip = { ...selected, status: 'completed' };
  renderLastTripStrip();
  // El viaje terminado no debe quedar visible hasta el próximo polling.
  trips = trips.filter(t => String(t.id) !== String(tripId));
  selected = null;
  document.body.classList.remove('trip-active');
  render();
  showNotice('Viaje finalizado correctamente.');
  if (!DEMO) void loadTrips();
}

/* ══════════════════════════════════════════════════════════════
   VIAJE DE LA CALLE
   Sin pedido ni destino: cuenta los kilómetros recorridos y al finalizar
   dice cuánto cobrar. Si no hay internet, el teléfono sigue contando.
══════════════════════════════════════════════════════════════ */
const STREET_TRIP_KEY = 'livre_driver_street_trip';
const STREET_FINISH_KEY = 'livre_driver_street_finish';
let streetArmed = { action: '', until: 0 };
let streetClosingId = null;
let streetStartRequest = null;
let streetFinishSyncing = false;
let streetDemoTimer = null;

function readStreet(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    return saved && saved.user === currentDriverUserId ? saved : null;
  } catch (_) { return null; }
}
function writeStreet(key, value) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify({ ...value, user: currentDriverUserId }));
    else localStorage.removeItem(key);
  } catch (_) {}
}

/** Primer toque pregunta, el segundo confirma: evita iniciar o cancelar sin querer. */
function streetConfirmed(action) {
  if (streetArmed.action === action && Date.now() < streetArmed.until) {
    streetArmed = { action: '', until: 0 };
    return true;
  }
  streetArmed = { action, until: Date.now() + 4000 };
  render();
  setTimeout(() => { if (streetArmed.action && Date.now() >= streetArmed.until) { streetArmed = { action: '', until: 0 }; render(); } }, 4100);
  return false;
}
const streetIsArmed = action => streetArmed.action === action && Date.now() < streetArmed.until;

/** La barra de estados cambia de alto y posición según la pantalla: el botón se ubica midiéndola. */
function placeStreetStart() {
  const bar = document.querySelector('.sheet.empty-state .operational-panel');
  if (!bar?.offsetHeight) return;
  const style = getComputedStyle(bar);
  const root = document.documentElement.style;
  root.setProperty('--street-start-bottom', `${(parseFloat(style.bottom) || 0) + (parseFloat(style.marginBottom) || 0) + bar.offsetHeight + 10}px`);
  const start = document.querySelector('.street-start').getBoundingClientRect();
  root.setProperty('--last-trip-bottom', `${Math.round(window.innerHeight - start.top + 10)}px`);
}
window.addEventListener('resize', placeStreetStart);

function streetStartHtml() {
  const label = streetStartRequest?.sending ? 'Iniciando…' : streetIsArmed('start') ? 'Tocá otra vez para iniciar' : 'Iniciar viaje';
  return `<button type="button" class="street-start${streetIsArmed('start') ? ' armed' : ''}"${streetStartRequest?.sending ? ' disabled' : ''} onclick="startStreetTrip()"><strong>${label}</strong><small>Pasajero de la calle</small></button>`;
}

function streetMeterNow(t) {
  if (!t?.meter) return { km: 0, fare: null };
  if (DEMO) return streetTotal(t.meter, Date.now(), []);
  const points = traceQueue.pendingPoints(currentDriverUserId, t.id);
  const now = streetTotal(t.meter, t.meterAt || Date.now(), points);
  // Al volver internet el servidor recibe primero lo nuevo y después lo guardado: que el contador no baje en ese momento.
  const shown = t.shown;
  return points.length > 2 && shown && shown.km > now.km ? shown : now;
}

function streetTripHtml(t) {
  const total = streetMeterNow(t);
  t.shown = total;
  const closing = streetClosingId === String(t.id);
  return `
    <div class="active-trip street-trip">
      <div class="street-status"><i></i>${DEMO ? '🧪 DEMO — ' : ''}Viaje en curso · Pasajero de la calle</div>
      <div class="street-meter" aria-live="off">
        <span><small>Recorrido</small><strong id="streetKm">${streetKmText(total.km)}</strong></span>
        <span><small>Va marcando</small><strong id="streetFare">${total.fare != null ? money(total.fare) : '—'}</strong></span>
      </div>
      <button type="button" class="btn-primary street-finish"${closing ? ' disabled' : ''} onclick="finishStreetTrip()">${closing ? 'Calculando…' : 'Finalizar viaje'}</button>
      <button type="button" class="street-cancel${streetIsArmed('cancel') ? ' armed' : ''}"${closing ? ' disabled' : ''} onclick="cancelStreetTrip()">${streetIsArmed('cancel') ? 'Tocá otra vez para cancelar sin cobrar' : 'Cancelar viaje'}</button>
      ${tripQueueHtml(t)}
    </div>
    <div id="notice" class="notice hidden"></div>`;
}
const streetKmText = km => `${Number(km || 0).toFixed(1).replace('.', ',')} km`;

/** Actualiza sólo los números, sin redibujar la tarjeta. */
function refreshStreetMeter() {
  if (!selected?.is_street || !$('streetKm')) return;
  const total = streetMeterNow(selected);
  selected.shown = total;
  $('streetKm').textContent = streetKmText(total.km);
  $('streetFare').textContent = total.fare != null ? money(total.fare) : '—';
}

/** Marca cuándo llegó el contador y lo guarda por si la app se reabre sin internet. */
function stampStreetTrips(list) {
  const finishing = readStreet(STREET_FINISH_KEY);
  const visible = finishing ? list.filter(t => String(t.id) !== finishing.trip) : list;
  const street = visible.find(t => t.is_street && t.status === 'in_progress');
  if (street) {
    street.meterAt = Date.now();
    if (selected?.is_street && String(selected.id) === String(street.id)) street.shown = selected.shown;
    writeStreet(STREET_TRIP_KEY, { trip: street });
  } else writeStreet(STREET_TRIP_KEY, null);
  return visible;
}

function restoreStreetTrip() {
  const saved = readStreet(STREET_TRIP_KEY)?.trip;
  if (DEMO || selected || !saved || readStreet(STREET_FINISH_KEY)?.trip === String(saved.id)) return;
  selected = { ...saved, restored: true };
  trips = [selected];
  activeTripId = String(saved.id);
  traceQueue.rememberTrip(currentDriverUserId, activeTripId);
  render();
}

/** Posición de este momento; si el GPS tarda, la última buena si es reciente. */
function streetPosition(maxAgeMs) {
  const recent = () => lastAcceptedGpsPosition && Date.now() - lastAcceptedGpsPosition.at < maxAgeMs ? lastAcceptedGpsPosition : null;
  if (lastAcceptedGpsPosition && Date.now() - lastAcceptedGpsPosition.at < 10000) return Promise.resolve(lastAcceptedGpsPosition);
  if (!navigator.geolocation) return Promise.resolve(recent());
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(recent()), 6000);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      clearTimeout(timer);
      resolve(acceptGpsPosition(coords.latitude, coords.longitude, coords.accuracy) ? lastAcceptedGpsPosition : recent());
    }, () => { clearTimeout(timer); resolve(recent()); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 5500 });
  });
}

async function streetRequest(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const r = await fetch(`${API}/mobility/driver/street-trips/${path}`, {
      method: 'POST', headers: h(), signal: controller.signal, body: JSON.stringify({ device_id: deviceId, ...body }),
    });
    const data = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, data, detail: typeof data?.detail === 'string' ? data.detail : '' };
  } catch (_) {
    return { ok: false, status: 0, data: null, detail: '' };
  } finally { clearTimeout(timer); }
}

async function startStreetTrip() {
  if (streetStartRequest?.sending) return;
  if (operationalStatus === 'out_of_service') { showTripNotice('Estás fuera de servicio. Ponete Disponible para iniciar un viaje.'); return; }
  if (!streetConfirmed('start')) return;
  if (DEMO) { startStreetDemo(); return; }
  // Si el pedido anterior quedó sin respuesta se repite el mismo: nunca se abren dos viajes.
  const id = streetStartRequest && Date.now() - streetStartRequest.at < 120000 ? streetStartRequest.id : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  streetStartRequest = { id, at: Date.now(), sending: true };
  render();
  let failure = '';
  try {
    if (navigator.onLine === false) { failure = 'Sin internet no se puede iniciar el viaje. Probá de nuevo cuando vuelva la señal.'; return; }
    const position = await streetPosition(20000);
    if (!position) { failure = 'No tengo tu ubicación todavía. Revisá que el GPS esté prendido y probá de nuevo.'; return; }
    await syncStreetFinish();
    const answer = await streetRequest('start', { request_id: id, latitude: position.lat, longitude: position.lng });
    if (!answer.ok) {
      failure = answer.status ? answer.detail || 'No se pudo iniciar el viaje. Probá de nuevo.' : 'Sin internet no se puede iniciar el viaje. Probá de nuevo cuando vuelva la señal.';
      return;
    }
    streetStartRequest = null;
    const [trip] = stampStreetTrips([answer.data]);
    if (!trip || trip.status !== 'in_progress') return;
    lastCompletedTrip = null;
    renderLastTripStrip();
    clearTripRoute();
    clearOtherDrivers();
    selected = trip;
    trips = [trip, ...trips.filter(t => String(t.id) !== String(trip.id))];
    activeTripId = String(trip.id);
    startGps();
  } finally {
    if (streetStartRequest) streetStartRequest.sending = false;
    render();
    if (failure) showTripNotice(failure);
  }
}

/** Espera a que el servidor tenga todos los puntos: sin eso no puede calcular el precio. */
async function sendWholeTrace(tripId, waitMs) {
  const until = Date.now() + waitMs;
  while (traceQueue.pending(currentDriverUserId, tripId).length) {
    if (navigator.onLine === false || Date.now() > until) return false;
    await flushTraceQueue();
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return true;
}

async function finishStreetTrip() {
  const trip = selected;
  if (!trip?.is_street || streetClosingId) return;
  const tripId = String(trip.id);
  streetClosingId = tripId;
  render();
  try {
    if (DEMO) { closeStreetTrip({ ...trip, ...streetDemoResult(trip) }); return; }
    const position = await streetPosition(30000);
    if (position) traceQueue.release(traceQueue.add(currentDriverUserId, tripId, position.lat, position.lng));
    const local = streetTotal(trip.meter, trip.meterAt || Date.now(), traceQueue.pendingPoints(currentDriverUserId, tripId));
    const finish = { trip: tripId, at: Date.now(), latitude: position?.lat ?? null, longitude: position?.lng ?? null, fare: local.fare };
    if (await sendWholeTrace(tripId, 8000)) {
      const answer = await streetRequest(`${tripId}/finish`, { latitude: finish.latitude, longitude: finish.longitude });
      if (answer.ok) { closeStreetTrip(answer.data); return; }
      if (answer.status === 404) { streetClosingId = null; await loadTrips(); return; }
      if (answer.status >= 400 && answer.status < 500) { showTripNotice(answer.detail || 'No se pudo finalizar el viaje. Probá de nuevo.'); return; }
    }
    // Sin internet: el teléfono dice el precio y el cierre se manda solo cuando vuelve la señal.
    writeStreet(STREET_FINISH_KEY, finish);
    closeStreetTrip({ ...trip, driver_fare: local.fare, fare: local.fare, original_fare: local.fare, route_distance_km: local.km }, true);
  } finally {
    streetClosingId = null;
    if (selected?.is_street) render();
  }
}

function closeStreetTrip(result, offline = false) {
  const tripId = String(result.id);
  clearInterval(streetDemoTimer);
  writeStreet(STREET_TRIP_KEY, null);
  traceQueue.rememberTrip(currentDriverUserId, null);
  activeTripId = null;
  lastCompletedTrip = { ...result, status: 'completed' };
  trips = trips.filter(t => String(t.id) !== tripId);
  selected = null;
  renderLastTripStrip();
  render();
  showStreetTotal(result, offline);
  if (!DEMO) void loadTrips();
}

function showStreetTotal(result, offline) {
  document.getElementById('streetTotal')?.remove();
  const fare = result.driver_fare ?? result.fare;
  const overlay = document.createElement('div');
  overlay.id = 'streetTotal';
  overlay.className = 'street-total';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `<div class="street-total-card"><small>Viaje finalizado · Cobrá</small><strong>${money(fare)}</strong><span>${streetKmText(result.route_distance_km)} recorridos</span>${offline ? '<em>No hay internet: el viaje quedó guardado en el teléfono y se envía solo.</em>' : ''}<button type="button" class="btn-primary green">Listo</button></div>`;
  overlay.querySelector('button').onclick = () => overlay.remove();
  document.body.appendChild(overlay);
  speak(`Viaje finalizado. Son ${Math.round(Number(fare) || 0)} pesos.`);
}

/** Manda el cierre que quedó guardado sin internet. */
async function syncStreetFinish() {
  const finish = !DEMO && token && currentDriverUserId ? readStreet(STREET_FINISH_KEY) : null;
  if (!finish || streetFinishSyncing || navigator.onLine === false) return;
  streetFinishSyncing = true;
  try {
    if (!await sendWholeTrace(finish.trip, 8000)) return;
    const answer = await streetRequest(`${finish.trip}/finish`, {
      latitude: finish.latitude, longitude: finish.longitude, charged_fare: finish.fare,
      age_ms: Math.min(86400000, Math.max(1, Date.now() - finish.at)),
    });
    // 404/409: la central ya lo cerró; no queda nada para mandar.
    if (answer.ok || answer.status === 404 || answer.status === 409) writeStreet(STREET_FINISH_KEY, null);
  } finally { streetFinishSyncing = false; }
}
setInterval(() => { void syncStreetFinish(); }, 10000);

async function cancelStreetTrip() {
  if (!selected?.is_street || streetClosingId || !streetConfirmed('cancel')) return;
  const tripId = String(selected.id);
  if (DEMO) { clearInterval(streetDemoTimer); selected = null; trips = []; render(); return; }
  streetClosingId = tripId;
  render();
  let changed = false;
  try { changed = await changeStatus('cancelled', tripId); } finally { streetClosingId = null; }
  if (!changed) { if (selected) render(); showTripNotice('No se pudo cancelar el viaje. Revisá la conexión y probá de nuevo.'); return; }
  writeStreet(STREET_TRIP_KEY, null);
  traceQueue.rememberTrip(currentDriverUserId, null);
  activeTripId = null;
  trips = trips.filter(t => String(t.id) !== tripId);
  selected = null;
  render();
  showTripNotice('Viaje cancelado. No se cobra.');
  void loadTrips();
}

function startStreetDemo() {
  selected = { id: 'DEMO-CALLE', is_street: true, status: 'in_progress', origin: 'Av. Alem 945', meter: { km: 0, price_per_km: 1610, fixed_cost: 2153 } };
  trips = [selected];
  lastCompletedTrip = null;
  renderLastTripStrip();
  render();
  clearInterval(streetDemoTimer);
  streetDemoTimer = setInterval(() => {
    if (!selected?.is_street) { clearInterval(streetDemoTimer); return; }
    selected.meter.km += 0.05;
    refreshStreetMeter();
  }, 1000);
}
function streetDemoResult(trip) {
  const total = streetTotal(trip.meter, Date.now(), []);
  return { driver_fare: total.fare, fare: total.fare, route_distance_km: total.km };
}

/** Solo en DEMO: reinicia el viaje mock para poder recorrer el flujo de nuevo */
function demoReset() {
  DEMO_TRIP.status = 'searching';
  selected = { ...DEMO_TRIP };
  trips = [selected];
  announcedTripIds.clear();
  render();
  announceNewTrip(selected);
}

/* ══════════════════════════════════════════════════════════════
   BACKEND CALLS — Hermes conecta estas funciones al API real
   En DEMO todas retornan inmediatamente sin tocar la red.
══════════════════════════════════════════════════════════════ */

/** Carga los viajes asignados al conductor */
function tripsPollingAllowed() {
  return !DEMO && !!token && document.visibilityState === 'visible' && navigator.onLine !== false && !$('appView')?.classList.contains('hidden');
}

function handleNetworkOnline() {
  if (!token || $('appView')?.classList.contains('hidden')) return;
  clearNotice();
  restartGpsAfterBackground();
  startTripsPolling();
  flushPendingGpsLocation();
  void flushTraceQueue().finally(() => syncStreetFinish());
}

function handleNetworkOffline() {
  stopTripsPolling();
  showNotice('Sin conexión. Se pausó la actualización de viajes; se reanudará al volver internet.');
}

function stopTripsPolling() {
  tripsPollEpoch += 1;
  if (tripsPollTimer !== null) clearTimeout(tripsPollTimer);
  tripsPollTimer = null;
  if (otherDriversTimer !== null) clearInterval(otherDriversTimer);
  otherDriversTimer = null;
}

function scheduleTripsPolling(epoch) {
  if (epoch !== tripsPollEpoch || !tripsPollingAllowed()) return;
  tripsPollTimer = setTimeout(async () => {
    tripsPollTimer = null;
    if (epoch !== tripsPollEpoch || !tripsPollingAllowed()) return;
    try { await loadTrips(); }
    finally { scheduleTripsPolling(epoch); }
  }, TRIPS_POLL_MS);
}

function startTripsPolling() {
  stopTripsPolling();
  if (!tripsPollingAllowed()) return;
  const epoch = tripsPollEpoch;
  void loadTrips().finally(() => scheduleTripsPolling(epoch));
  if (!otherDriversTimer) otherDriversTimer = setInterval(() => {
    if (tripsPollingAllowed() && !isActiveTrip(selected)) void loadOtherDrivers();
  }, TRIPS_POLL_MS);
}

async function loadTrips() {
  // Nunca consultar viajes desde el login: sin token el API responde 401,
  // y logout() recarga la página, generando un ciclo de recargas.
  // DEMO no tiene JWT, pero debe renderizar el sheet igual que una sesión real.
  if ((!token && !DEMO) || $('appView')?.classList.contains('hidden')) return false;
  // En la APK actual el estado de visibilidad del WebView puede quedar
  // desfasado después de pausar/reanudar o reiniciar su renderer. El panel
  // visible es el criterio confiable para mantener la lista sincronizada.
  if (tripsRequestInFlight) return false;
  const startedAt = performance.now();
  let httpStatus = null;
  let result = 'error';
  let receivedCount = null;
  diagLog('trips_start');
  const requestEpoch = authEpoch;
  const requestToken = token;
  tripsRequestInFlight = true;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);
  try {
    // ── DEMO ────────────────────────────────────────────────────
    if (DEMO) {
      trips   = [{ ...DEMO_TRIP }];
      selected = trips[0];
      render();
      initialTripsLoaded = true;
      resolvePendingNativeTrip();
      return true;
    }
    // ── REAL ────────────────────────────────────────────────────
    clearNotice();
    const r = await fetch(`${API}/mobility/driver/trips?_=${Date.now()}`, {
      headers: h(),
      cache: 'no-store',
      signal: controller.signal,
    });
    httpStatus = r.status;
    if (r.status === 401) { void handleUnauthorized(); return false; }
    if (!r.ok) throw Error(r.status);
    const receivedTrips = await r.json();
    if (requestEpoch !== authEpoch || requestToken !== token) return false;
    // Está iniciando o cerrando un viaje de la calle: esta foto puede ser anterior a ese cambio.
    if (streetClosingId || streetStartRequest?.sending) return true;
    const nextTrips = stampStreetTrips(receivedTrips);
    const operationalTrips = operationalTripsOnly(nextTrips);
    receivedCount = operationalTrips.length;
    const visibleTrips = nextTrips.filter(t => DRIVER_CARD_STATUSES.includes(t.status) && !rejectedTripIds.has(String(t.id)));
    const selectedStillPresent = selected && visibleTrips.some(t => String(t.id) === String(selected.id));
    // Cancelado desde el dashboard: el backend deja de listarlo. Si el viaje activo desaparece, se trata como cancelado.
    const selectedMissing = selected && isActiveTrip(selected) && !nextTrips.some(t => String(t.id) === String(selected.id));
    const selectedCancelled = selected && (selectedMissing || nextTrips.some(t => String(t.id) === String(selected.id) && t.status === 'cancelled'));
    // Si el conductor acaba de finalizar este viaje (aunque la respuesta se haya perdido), no es una cancelación del pasajero.
    const driverFinishedSelected = selectedCancelled && selected && lastDriverStatusRequest
      && lastDriverStatusRequest.tripId === String(selected.id)
      && lastDriverStatusRequest.status === 'completed'
      && selectedMissing && !nextTrips.some(t => String(t.id) === String(selected.id) && t.status === 'cancelled');
    if (driverFinishedSelected) {
      selected = { ...selected, status: 'completed' };
      lastDriverStatusRequest = null;
      emptyTripsReads = 0;
      clearTripRoute();
      render();
    } else if (selectedCancelled) {
      stopTripAlert();
      if (!selected.restored) {
        const reason = selected.is_street ? 'La central canceló el viaje.' : 'El pasajero canceló el viaje.';
        openCancellationPopup('Viaje cancelado', reason);
        addDriverNotification('Viaje cancelado', reason, false);
      }
      lastCancelledTrip = { ...selected, status: 'cancelled' };
      selected = null;
      emptyTripsReads = 0;
      clearTripRoute();
      void loadOtherDrivers();
    }
    if (visibleTrips.length) {
      emptyTripsReads = 0;
      trips = orderTripsNewestFirst(visibleTrips);
    } else if (selected && DRIVER_CARD_STATUSES.includes(selected.status)
        && emptyTripsReads < MAX_EMPTY_TRIPS_READS) {
      // Una consulta vacía aislada puede coincidir con la transición de
      // asignación o con el renderer de la APK volviendo del segundo plano.
      // No borrar una tarjeta operativa hasta confirmar la ausencia.
      emptyTripsReads += 1;
      trips = [selected];
    } else {
      emptyTripsReads += 1;
      trips = [];
    }
    // Si otro conductor tomó la oferta, el backend ya no la devuelve.
    // Cortar inmediatamente el alerta web y cualquier aviso nativo.
    if (!visibleTrips.some(t => isPendingOffer(t))) {
      stopTripAlert();
      document.getElementById('tripNoticeOverlay')?.remove();
    }
    // La tarjeta principal toma el pendiente más nuevo; los anteriores quedan en la cola.
    selected = selectPrimaryTrip(trips, selected);
    // Los viajes terminales pertenecen al historial, no a la tarjeta operativa.
    // Si no queda otro viaje activo, render() debe mostrar solo el panel
    // operativo; conservarlo dejaba una ruta histórica visible sin sentido.
    if (!selected || selected.status === 'completed' || selected.status === 'cancelled')
      selected = trips.find(t => DRIVER_CARD_STATUSES.includes(t.status)) || null;
    render();
    syncHandieTripContext();
    applyCloudTripLocation(selected);
    if (selected && isActiveTrip(selected)) clearOtherDrivers();
    else void loadOtherDrivers();
    // Sin viaje activo no debe quedar ninguna ruta de un viaje anterior en el mapa.
    if (!selected && !lastCompletedTrip && !['assigned', 'arriving', 'in_progress'].includes(String(selected?.status))) clearTripRoute();
    if (selected && !['assigned', 'arriving', 'in_progress'].includes(String(selected.status))) clearTripRoute();
    if (selected) {
      void loadTripTrace();
      if (tripUsesMapRoute(selected.status)) {
        const phase = tripRoutePhase(selected.status);
        const routeIsCurrent = routeSummary
          && routeSummary.trip_id === String(selected.id)
          && routeSummary.phase === phase;
        if (!routeIsCurrent && !routeRequestController) {
          activeTripId = String(selected.id);
          void loadTripRoute(phase);
        }
      }
    }
    // Anunciar cada ID nuevo evita que el primero silencie los siguientes.
    announcedTripIds.forEach(id => {
      if (!trips.some(t => String(t.id) === id && isPendingOffer(t)))
        announcedTripIds.delete(id);
    });
    const freshTrips = trips.filter(t => isPendingOffer(t) && !announcedTripIds.has(String(t.id)));
    if (!initialTripsLoaded) freshTrips.length = 0;
    freshTrips.forEach(announceNewTrip);
    initialTripsLoaded = true;
    resolvePendingNativeTrip();
    result = 'ok';
    // Si el aviso de error seguía en pantalla, se saca: tapaba los botones del tope.
    if (($('notice')?.textContent || '').startsWith('No se pudieron cargar los viajes')) clearNotice();
    return true;
  } catch(e) {
    diagLog('trips_error', { error: String(e?.name || e?.message || e).slice(0, 80) });
    showNotice('No se pudieron cargar los viajes. Revisá la conexión.');
    // El aviso se oculta solo a los 8 s: no debe tapar los botones si la conexión vuelve.
    setTimeout(() => { if (($('notice')?.textContent || '').startsWith('No se pudieron cargar los viajes')) clearNotice(); }, 8000);
    return false;
  } finally {
    clearTimeout(timeoutId);
    tripsRequestInFlight = false;
    diagLog('trips_end', {
      durationMs: Math.round(performance.now() - startedAt),
      httpStatus, result, receivedCount,
    });
  }
}

/** Cambia el estado de un viaje */
async function changeStatus(status, tripId = selected?.id) {
  // ── DEMO ────────────────────────────────────────────────────
  if (DEMO) {
    demoChangeStatus(status);
    return true;
  }
  // ── REAL ────────────────────────────────────────────────────
  if (tripId == null) return false;
  const normalizedTripId = String(tripId);
  lastDriverStatusRequest = { tripId: normalizedTripId, status, at: Date.now() };
  try {
    const r = await fetch(`${API}/mobility/driver/trips/${encodeURIComponent(normalizedTripId)}/status`, {
      method: 'POST',
      headers: h(),
      body: JSON.stringify({ status }),
    });
    const statusCode = r.status;
    if (!r.ok) {
      const errorBody = await r.json().catch(() => null);
      const detail = typeof errorBody?.detail === 'string' ? errorBody.detail : `HTTP ${statusCode}`;
      // 409 "ya está marcado como llegando": el estado ya quedó aplicado (doble toque), no es un error.
      // 409 al aceptar dos veces el mismo viaje: ya quedó aceptado, se recarga sin mostrar error.
      if (statusCode === 409 && status === 'assigned' && selected && String(selected.id) === normalizedTripId
          && /no permite esa transición/i.test(detail)) {
        await loadTrips();
        return true;
      }
      if (statusCode === 409 && status === 'arriving' && /ya está marcado como llegando/i.test(detail)) {
        if (selected && String(selected.id) === normalizedTripId) selected = { ...selected, status: 'arriving' };
        await loadTrips();
        return true;
      }
      if (statusCode === 404 || statusCode === 409) {
        const lostTripId = normalizedTripId;
        if (statusCode === 404) {
          trips = trips.filter(t => String(t.id) !== lostTripId);
          if (selected && String(selected.id) === lostTripId) selected = null;
        }
        render();
        showNotice(`${statusCode === 409 ? 'El backend rechazó el cambio' : 'Ese viaje ya no está disponible'}: ${detail}`);
        if (statusCode === 404) void loadTrips();
        return false;
      }
      throw Error(statusCode);
    }
    const payload = await r.json().catch(() => null);
    const returnedTrip = payload?.trip || payload;
    selected = returnedTrip && returnedTrip.id != null && returnedTrip.status
      ? returnedTrip
      : { ...selected, status };
    if (status === 'completed' || status === 'cancelled') {
      selected = { ...selected, status };
    }
    trips = trips.map(t => String(t.id) === String(selected.id) ? selected : t);
    render();
    return true;
  } catch(e) {
    showNotice(`No se pudo actualizar el estado del viaje: ${e?.message || 'error de conexión'}`);
    return false;
  }
}

/** Envía una posición GPS al backend */
function acceptGpsPosition(lat, lng, accuracy, now = Date.now()) {
  const latitude = Number(lat);
  const longitude = Number(lng);
  const precision = accuracy == null ? null : Number(accuracy);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (precision != null && (!Number.isFinite(precision) || precision > GPS_MAX_ACCURACY_METERS)) return false;

  const previous = lastAcceptedGpsPosition;
  if (previous) {
    const elapsedMs = now - previous.at;
    if (elapsedMs > 0 && elapsedMs <= GPS_JUMP_CHECK_MAX_GAP_MS) {
      const radians = Math.PI / 180;
      const dLat = (latitude - previous.lat) * radians;
      const dLng = (longitude - previous.lng) * radians;
      const a = Math.sin(dLat / 2) ** 2
        + Math.cos(previous.lat * radians) * Math.cos(latitude * radians) * Math.sin(dLng / 2) ** 2;
      const distanceM = 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      const elapsedSeconds = elapsedMs / 1000;
      const allowedDistanceM = Math.max(300, elapsedSeconds * GPS_MAX_SPEED_MPS);
      if (distanceM > allowedDistanceM) return false;
    }
  }
  lastAcceptedGpsPosition = { lat: latitude, lng: longitude, at: now };
  return true;
}

function queuePendingGpsLocation(lat, lng, accuracy, sessionEpoch = authEpoch) {
  if (sessionEpoch !== authEpoch || !token) return;
  try {
    localStorage.setItem(PENDING_GPS_KEY, JSON.stringify({
      latitude: Number(lat), longitude: Number(lng),
      accuracy: accuracy == null ? null : Number(accuracy), savedAt: Date.now(),
    }));
  } catch (_) {}
}

function clearPendingGpsLocation(lat, lng) {
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_GPS_KEY) || 'null');
    if (pending && Number(pending.latitude) === Number(lat) && Number(pending.longitude) === Number(lng)) {
      localStorage.removeItem(PENDING_GPS_KEY);
    }
  } catch (_) {}
}

function flushPendingGpsLocation() {
  if (gpsPendingFlushInFlight || DEMO || !token || navigator.onLine === false) return;
  let pending;
  try { pending = JSON.parse(localStorage.getItem(PENDING_GPS_KEY) || 'null'); } catch (_) { pending = null; }
  if (!pending) return;
  if (!Number.isFinite(Number(pending.latitude)) || !Number.isFinite(Number(pending.longitude)) || Date.now() - Number(pending.savedAt) > PENDING_GPS_MAX_AGE_MS) {
    try { localStorage.removeItem(PENDING_GPS_KEY); } catch (_) {}
    return;
  }
  const sessionEpoch = authEpoch;
  gpsPendingFlushInFlight = true;
  void sendLocation(pending.latitude, pending.longitude, pending.accuracy, sessionEpoch)
    .finally(() => { gpsPendingFlushInFlight = false; });
}

/** Viaje al que pertenece el punto GPS actual. */
function currentTraceTripId() {
  if (!initialTripsLoaded) return traceQueue.rememberedTrip(currentDriverUserId);
  const trip = activeTripId
    ? trips.find(t => String(t.id) === activeTripId) || (selected && String(selected.id) === activeTripId ? selected : null)
    : selected;
  const tripId = trip && tripUsesMapRoute(trip.status) ? String(trip.id) : null;
  traceQueue.rememberTrip(currentDriverUserId, tripId);
  return tripId;
}

/** Manda al servidor los puntos guardados mientras no había internet. */
async function flushTraceQueue() {
  if (traceFlushInFlight || DEMO || !token || !currentDriverUserId || navigator.onLine === false) return;
  traceFlushInFlight = true;
  const sessionEpoch = authEpoch;
  let sent = false;
  try {
    for (let batch = traceQueue.next(currentDriverUserId); batch; batch = traceQueue.next(currentDriverUserId)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GPS_SEND_TIMEOUT_MS);
      let status;
      try {
        const response = await fetch(`${API}/mobility/driver/trips/${batch.trip}/trace`, {
          method: 'POST', headers: h(), signal: controller.signal,
          body: JSON.stringify({ device_id: deviceId, points: batch.points }),
        });
        status = response.status;
      } finally { clearTimeout(timer); }
      if (sessionEpoch !== authEpoch) return;
      diagLog('gps_trace_flush', { httpStatus: status, points: batch.ids.length });
      // 404/422: el viaje ya no es de este conductor o el lote no sirve; reintentar no cambia nada.
      if ((status >= 200 && status < 300) || status === 404 || status === 422) traceQueue.remove(batch.ids);
      else return;
      sent = true;
    }
  } catch (_) {
    // Sigue sin conexión: los puntos quedan en el teléfono.
  } finally {
    traceFlushInFlight = false;
    if (sent && sessionEpoch === authEpoch) void loadTripTrace();
  }
}

async function sendLocation(lat, lng, accuracy = null, sessionEpoch = authEpoch) {
  if (sessionEpoch !== authEpoch || !token) return;
  const startedAt = performance.now();
  diagLog('gps_position_received');
  setMapMarker(lat, lng, accuracy);
  gpsState.provider = 'ACTIVE';
  gpsState.backend = 'SENDING';
  updateGpsPill();
  // ── DEMO ────────────────────────────────────────────────────
  if (DEMO) {
    gpsState.backend = 'SYNCED';
    window._lastGpsSentAt = Date.now();
    updateGpsPill();
    updateGpsPill();
    diagLog('gps_send_end', { durationMs: Math.round(performance.now() - startedAt), endpoint: 'demo', result: 'ok' });
    return;
  }
  // ── REAL ────────────────────────────────────────────────────
  const controller = new AbortController();
  gpsSendControllers.add(controller);
  let timedOut = false;
  const sendTimer = setTimeout(() => { timedOut = true; controller.abort(); }, GPS_SEND_TIMEOUT_MS);
  const traceTripId = currentTraceTripId();
  const traceId = traceTripId ? traceQueue.add(currentDriverUserId, traceTripId, Number(lat), Number(lng)) : null;
  refreshStreetMeter();
  const body = JSON.stringify({ latitude: lat, longitude: lng, device_id: deviceId });
  try {
    const liveResponse = await fetch(`${API}/mobility/driver/location`, {
      method: 'POST', headers: h(), body, signal: controller.signal,
    });
    if (sessionEpoch !== authEpoch || !token) return;
    diagLog('gps_send_response', { endpoint: 'driver', httpStatus: liveResponse.status });
    if (!liveResponse.ok) throw Error(`driver-location:${liveResponse.status}`);
    diagLog('gps_driver_location_confirmed');
    traceQueue.confirm(traceId); // el servidor ya lo sumó al recorrido
    void flushTraceQueue();

    const gpsTrip = activeTripId
      ? trips.find(t => String(t.id) === activeTripId) || (selected && String(selected.id) === activeTripId ? selected : null)
      : (selected && tripUsesMapRoute(selected.status) ? selected : null);
    if (gpsTrip && tripUsesMapRoute(gpsTrip.status)) {
      const tripResponse = await fetch(`${API}/mobility/driver/trips/${gpsTrip.id}/location`, {
        method: 'POST', headers: h(), body, signal: controller.signal,
      });
      diagLog('gps_send_response', { endpoint: 'trip', httpStatus: tripResponse.status });
      if (!tripResponse.ok) throw Error(`trip-location:${tripResponse.status}`);
    }
    if (gpsTrip && tripUsesMapRoute(gpsTrip.status)) scheduleRouteRefresh();
    gpsState.backend = 'SYNCED';
    window._lastGpsSentAt = Date.now();
    updateGpsPill();
    updateGpsPill();
    clearPendingGpsLocation(lat, lng);
    diagLog('gps_send_end', { durationMs: Math.round(performance.now() - startedAt), result: 'ok' });
  } catch(e) {
    if ((e?.name === 'AbortError' && !timedOut) || sessionEpoch !== authEpoch || !token) return;
    if (!traceId && (navigator.onLine === false || timedOut || e?.name === 'TypeError')) queuePendingGpsLocation(lat, lng, accuracy, sessionEpoch);
    diagLog('gps_send_end', { durationMs: Math.round(performance.now() - startedAt), result: 'error', error: String(e?.message || e).slice(0, 80) });
    if (String(e?.message || '').includes('driver-location:401')) {
      if (await refreshDriverToken(true)) return;
      try { window.AndroidGps?.clearSession?.(); } catch (_) {}
      clearWebSession();
      $('appView').classList.add('hidden');
      $('loginView').classList.remove('hidden');
      $('loginError').textContent = 'La sesión GPS expiró. Ingresá nuevamente.';
      $('loginError').classList.remove('hidden');
      return;
    }
    gpsState.backend = 'FAILED';
    updateGpsPill();
    showNotice('No se pudo enviar la ubicación GPS al backend.');
  } finally {
    clearTimeout(sendTimer);
    traceQueue.release(traceId);
    gpsSendControllers.delete(controller);
  }
}

// Fuerza una lectura puntual cuando cambia el estado operativo. El servicio
// nativo sigue enviando GPS en segundo plano; esto solo acelera la actualización.
function requestImmediateGpsSync() {
  if (DEMO || !token || !navigator.geolocation) return Promise.resolve(false);
  const sessionEpoch = authEpoch;
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(
      position => {
        void sendLocation(position.coords.latitude, position.coords.longitude, position.coords.accuracy, sessionEpoch).finally(() => resolve(true));
      },
      error => {
        diagLog('gps_status_sync_failed', { code: error?.code ?? null });
        resolve(false);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  });
}

/* ══════════════════════════════════════════════════════════════
   GPS
══════════════════════════════════════════════════════════════ */
async function requestGpsWakeLock() {
  if (DEMO || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (_) {
    wakeLock = null;
  }
}

function restartGpsAfterBackground() {
  if (DEMO || !token || !$('appView') || $('appView').classList.contains('hidden')) return;
  const sessionEpoch = authEpoch;
  flushPendingGpsLocation();
  diagLog('gps_recovery_start', { watcher: watchId !== null ? 'active' : 'missing' });
  if (gpsSuspended && watchId !== null) {
    navigator.geolocation?.clearWatch(watchId);
    watchId = null;
  }
  gpsSuspended = false;
  requestGpsWakeLock();
  if (watchId === null) startGps();
  else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      p => {
        if (!acceptGpsPosition(p.coords.latitude, p.coords.longitude, p.coords.accuracy)) return;
        void sendLocation(p.coords.latitude, p.coords.longitude, p.coords.accuracy, sessionEpoch);
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  }
}

function watchdogGps() {
  if (DEMO || !token || !$('appView') || $('appView').classList.contains('hidden')) return;
  if (document.visibilityState !== 'visible') return;
  const stale = watchId === null || (lastAcceptedGpsPosition && Date.now() - lastAcceptedGpsPosition.at > GPS_MAX_CALLBACK_GAP_MS);
  if (!stale) return;
  diagLog('gps_watchdog_restart', { watcher: watchId !== null ? 'stale' : 'missing' });
  gpsSuspended = true;
  restartGpsAfterBackground();
}

function startGps() {
  // ── DEMO ────────────────────────────────────────────────────
  if (DEMO) { demoStartGps(); return; }
  if (NATIVE_SHELL) {
    // The native service owns background GPS; WebView GPS keeps the foreground map marker live.
  }
  // ── REAL ────────────────────────────────────────────────────
  if (watchId !== null) { diagLog('gps_start_skipped', { reason: 'watcher_active' }); return; }
  diagLog('gps_start');
  gpsState.provider = 'STARTING';
  window._gpsStartingAt = Date.now();
  gpsState.backend = 'UNKNOWN';
  updateGpsPill();
  if (!navigator.geolocation) {
    showNotice('Este navegador no permite GPS. Habilitá la ubicación del navegador.');
    return;
  }
  requestGpsWakeLock();
  flushPendingGpsLocation();
  void flushTraceQueue();
  const gpsEpoch = authEpoch;
  const opts = { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 };
  const onPos = p => {
    const lat = Number(p.coords.latitude);
    const lng = Number(p.coords.longitude);
    if (!acceptGpsPosition(lat, lng, p.coords.accuracy)) return;
    diagLog('gps_position_callback');
    recordOwnGpsPoint(lat, lng);
    sendLocation(lat, lng, p.coords.accuracy, gpsEpoch);
  };
  const onErr = e => {
    // Un timeout o una pérdida momentánea no significa que el proveedor
    // haya terminado. Mantener watchPosition activo permite recuperar el
    // primer fix y evita dejar el viaje aceptado sin marcador ni trazo.
    const code = e?.code ?? null;
    diagLog('gps_provider_lost', { code, error: String(e?.message || '').slice(0, 80) });
    gpsState.provider = 'LOST';
    updateGpsPill();
    gpsProviderErrorMessage(e);
    // Timeout: reintenta solo, sin que el conductor tenga que hacer nada.
    if (code === 3) setTimeout(() => { if (gpsState.provider === 'LOST') restartGpsAfterBackground(); }, 8000);
    if (code === 1) {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      showNotice('Ubicación bloqueada. En Brave: tocá el candado de la barra de direcciones, elegí Ubicación y Permitir. Después recargá la página.');
    }
  };
  navigator.geolocation.getCurrentPosition(onPos, onErr, opts);
  watchId = navigator.geolocation.watchPosition(onPos, onErr, opts);
  // watchPosition may not emit anything while the driver is stationary. Keep
  // the CRM session alive by sending the current position periodically too.
  if (!gpsHeartbeatTimer) {
    gpsHeartbeatTimer = setInterval(() => {
      if (document.visibilityState !== 'visible' || !navigator.geolocation || !token) return;
      navigator.geolocation.getCurrentPosition(onPos, onErr, {
        enableHighAccuracy: true, maximumAge: 0, timeout: 15000,
      });
    }, GPS_HEARTBEAT_MS);
  }
  if (!gpsRecoveryTimer) {
    gpsRecoveryTimer = setInterval(() => {
      if (document.visibilityState === 'visible') watchdogGps();
    }, GPS_WATCHDOG_MS);
  }
}

function stopGps() {
  if (DEMO) { gpsState.provider = 'STOPPED'; gpsState.backend = 'UNKNOWN'; lastAcceptedGpsPosition = null; updateGpsPill(); return; }
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  lastAcceptedGpsPosition = null;
  gpsSendControllers.forEach(controller => controller.abort());
  gpsSendControllers.clear();
  if (gpsHeartbeatTimer) clearInterval(gpsHeartbeatTimer);
  gpsHeartbeatTimer = null;
  if (gpsRecoveryTimer) clearInterval(gpsRecoveryTimer);
  gpsRecoveryTimer = null;
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  gpsState.provider = 'STOPPED';
  gpsState.backend = 'UNKNOWN';
  diagLog('gps_stop');
  updateGpsPill();
}

function gpsProviderErrorMessage(error) {
  const code = Number(error?.code);
  const text = code === 1 ? 'Brave bloqueó el permiso de ubicación.'
    : code === 2 ? 'Brave no pudo obtener una posición GPS.'
    : code === 3 ? 'Brave agotó el tiempo buscando GPS.'
    : 'Brave no entregó una posición GPS.';
  diagLog('gps_provider_error_visible', { code, message: String(error?.message || '').slice(0, 120) });
  // Se avisa como máximo una vez cada 3 minutos; si no, el aviso parpadea y mueve la tarjeta del viaje.
  const now = Date.now();
  if (now - (window._lastGpsNoticeAt || 0) < 180000) return;
  window._lastGpsNoticeAt = now;
  showNotice(`${text} Código GPS: ${Number.isFinite(code) ? code : 'sin código'}`);
}

setInterval(() => updateGpsPill(), 3000);
function updateGpsPill() {
  // LED junto al botón Actualizar: verde = ubicación activa, rojo = apagada, gris = sin datos.
  const led = document.getElementById('gpsLed');
  if (!led) return;
  const at = window._lastGpsSentAt
    ? new Date(window._lastGpsSentAt).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  // Verde: el GPS da posición. Rojo: perdido, denegado o detenido. Gris: todavía arranca.
  const provider = gpsState.provider;
  const on = provider === 'ACTIVE' && gpsState.backend !== 'OFFLINE';
  // Si el navegador no responde en 12 s, el LED pasa a rojo en vez de quedar gris.
  const stuck = provider === 'STARTING' && Date.now() - (window._gpsStartingAt || 0) > 12000;
  const off = provider === 'LOST' || provider === 'STOPPED' || stuck;
  led.classList.toggle('is-on', on);
  led.classList.toggle('is-off', off);
  led.classList.toggle('is-unknown', !on && !off);
  led.title = on ? `GPS activo · último envío ${at}` : off ? 'GPS apagado o sin señal' : 'GPS: arrancando';
}

/* ══════════════════════════════════════════════════════════════
   MAPA
══════════════════════════════════════════════════════════════ */
async function loadTripTrace() {
  // Una oferta sin aceptar todavía no tiene recorrido propio.
  if (DEMO || !selected || !(tripUsesMapRoute(selected.status) || selected.status === 'completed')) return false;
  const tripId = String(selected.id);
  const requestSequence = ++traceRequestSequence;
  try {
    const response = await fetch(`${API}/mobility/driver/trips/${tripId}/trace?_=${Date.now()}`, {
      headers: h(), cache: 'no-store',
    });
    if (!response.ok) throw Error(response.status);
    const data = await response.json();
    const points = (data.points || [])
      .map(point => [Number(point.latitude), Number(point.longitude)])
      .concat(traceQueue.pending(currentDriverUserId, tripId))
      .filter(([lat, lng]) => pointIsInBahiaBlanca(lat, lng));
    if (requestSequence !== traceRequestSequence || !selected || String(selected.id) !== tripId) return false;
    if (points.length < 2) return false;
    if (ownTraceTripId !== tripId && ownTraceLine && map) map.removeLayer(ownTraceLine);
    if (ownTraceTripId !== tripId) ownTraceLine = null;
    ownTraceTripId = tripId;
    ownTracePoints = points.slice(-1000);
    if (!map || !showOwnTrace) return true;
    if (ownTraceLine) ownTraceLine.setLatLngs(ownTracePoints);
    else ownTraceLine = L.polyline(ownTracePoints, {
      color: routeDeviation.level === 'off_route' ? '#ef4444' : routeDeviation.level === 'warning' ? '#f59e0b' : '#ffffff', weight: 6, opacity: 0.95,
      lineCap: 'round', lineJoin: 'round',
    }).addTo(map);
    return true;
  } catch (error) {
    diagLog('gps_trace_load_failed', { error: String(error?.message || error).slice(0, 80) });
    return false;
  }
}

function updateMapFollowButton() {
  const button = $('mapFollowButton');
  if (!button) return;
  button.classList.toggle('active', followOwnLocation);
  button.setAttribute('aria-pressed', String(followOwnLocation));
  button.textContent = followOwnLocation ? '◎ Siguiendo' : '◎ Volver a mí';
}

function centerOnOwnLocation() {
  followOwnLocation = true;
  updateMapFollowButton();
  if (marker && map) map.setView(marker.getLatLng(), Math.max(map.getZoom(), 15), { animate: true });
  else showNotice('Todavía no hay una ubicación GPS válida.');
}

function fitActiveMapContent() {
  if (!map) return;
  const bounds = L.latLngBounds([]);
  let hasPoints = false;
  [routeLayers.pickup, routeLayers.trip].forEach(layer => {
    if (layer.points.length) { layer.points.forEach(point => bounds.extend(point)); hasPoints = true; }
  });
  if (showOwnTrace && ownTracePoints.length) {
    ownTracePoints.forEach(point => bounds.extend(point));
    hasPoints = true;
  }
  if (marker) { bounds.extend(marker.getLatLng()); hasPoints = true; }
  if (hasPoints) {
    followOwnLocation = false;
    updateMapFollowButton();
    map.fitBounds(bounds, { padding: [34, 34], maxZoom: 16, animate: true });
  } else showNotice('Todavía no hay una ruta o posición para encuadrar.');
}

function toggleOwnTrace() {
  showOwnTrace = !showOwnTrace;
  if (ownTraceLine && map) {
    if (showOwnTrace) ownTraceLine.addTo(map);
    else map.removeLayer(ownTraceLine);
  } else if (showOwnTrace && map && ownTracePoints.length > 1) {
    ownTraceLine = L.polyline(ownTracePoints, {
      color: routeDeviation.level === 'off_route' ? '#ef4444' : routeDeviation.level === 'warning' ? '#f59e0b' : '#ffffff',
      weight: 6, opacity: 0.95, lineCap: 'round', lineJoin: 'round',
    }).addTo(map);
  }
  const button = $('mapTraceButton');
  if (button) {
    button.classList.toggle('active', showOwnTrace);
    button.setAttribute('aria-pressed', String(showOwnTrace));
    button.textContent = showOwnTrace ? 'Trazo visible' : 'Mostrar trazo';
  }
}

function formatRouteDistance(km) {
  const value = Number(km);
  if (!Number.isFinite(value) || value <= 0) return 'Distancia no disponible';
  return value < 1 ? `${value.toFixed(2).replace('.', ',')} km` : `${value.toFixed(1).replace('.', ',')} km`;
}

function formatRouteDuration(minutes) {
  const value = Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return 'Tiempo no disponible';
  const rounded = Math.max(1, Math.round(value));
  return rounded >= 60
    ? `${Math.floor(rounded / 60)} h ${rounded % 60} min`
    : `${rounded} min`;
}

function routeDistanceToPointMeters(point, routePoints) {
  if (!Array.isArray(point) || routePoints.length < 2) return null;
  const [lat, lng] = point;
  const metersPerLat = 111320;
  const metersPerLng = Math.max(1, 111320 * Math.cos(lat * Math.PI / 180));
  let best = Infinity;
  for (let i = 1; i < routePoints.length; i += 1) {
    const [aLat, aLng] = routePoints[i - 1];
    const [bLat, bLng] = routePoints[i];
    const ax = (aLng - lng) * metersPerLng;
    const ay = (aLat - lat) * metersPerLat;
    const bx = (bLng - lng) * metersPerLng;
    const by = (bLat - lat) * metersPerLat;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

function updateRouteDeviationUi() {
  const panel = $('routeGuidance');
  const status = panel?.querySelector('.route-guidance-status');
  if (!status) return;
  const labels = {
    ok: ['En ruta', 'ok'],
    warning: ['Revisá la calle', 'warning'],
    off_route: ['DESVÍO: calle incorrecta', 'off-route'],
    unknown: [gpsState.provider === 'ACTIVE' ? 'GPS activo · ubicando en la ruta' : 'Esperando GPS preciso', 'unknown'],
  };
  const [label, className] = labels[routeDeviation.level] || labels.unknown;
  status.textContent = routeDeviation.distanceM == null
    ? label
    : `${label} · ${Math.round(routeDeviation.distanceM)} m de la ruta`;
  status.className = `route-guidance-status ${className}`;
}

function updateRouteDeviation(lat, lng, accuracy = null) {
  if (plannedRoutePoints.length < 2 || !pointIsInBahiaBlanca(lat, lng)) return;
  lastDriverPoint = [lat, lng];
  const distanceM = routeDistanceToPointMeters([lat, lng], plannedRoutePoints);
  if (!Number.isFinite(distanceM)) return;
  const gpsAccuracy = Number.isFinite(Number(accuracy)) ? Math.max(8, Math.min(60, Number(accuracy))) : 15;
  const warningLimit = Math.max(20, gpsAccuracy + 10);
  const redLimit = Math.max(40, gpsAccuracy + 25);
  if (distanceM > warningLimit) routeDeviation.consecutive += 1;
  else routeDeviation.consecutive = Math.max(0, routeDeviation.consecutive - 1);
  const previous = routeDeviation.level;
  routeDeviation.distanceM = distanceM;
  if (distanceM > redLimit && routeDeviation.consecutive >= 3) routeDeviation.level = 'off_route';
  else if (distanceM > warningLimit) routeDeviation.level = previous === 'off_route' && routeDeviation.consecutive > 0 ? 'off_route' : 'warning';
  else if (routeDeviation.consecutive === 0) routeDeviation.level = 'ok';
  const color = routeDeviation.level === 'off_route' ? '#ef4444'
    : routeDeviation.level === 'warning' ? '#f59e0b' : '#ffffff';
  if (ownTraceLine) ownTraceLine.setStyle({ color });
  updateRouteDeviationUi();
  const kmEl = document.getElementById('activeTripKm');
  if (kmEl) kmEl.textContent = formatRouteDistance(remainingRouteKm(plannedRoutePoints, lastDriverPoint));
  if (routeDeviation.level !== previous && routeDeviation.level === 'off_route') {
    showNotice('Desvío confirmado: el conductor está fuera de la calle indicada.');
  }
}

function remainingRouteKm(points, from) {
  if (!points || points.length < 2 || !from) return null;
  const hav = (a, b) => {
    const R = 6371;
    const dLat = (b[0] - a[0]) * Math.PI / 180;
    const dLng = (b[1] - a[1]) * Math.PI / 180;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  };
  let nearest = 0;
  let best = Infinity;
  points.forEach((pt, i) => {
    const d = hav(pt, from);
    if (d < best) { best = d; nearest = i; }
  });
  // Distancia restante = tramo desde el conductor hasta el punto más cercano de la ruta + el recorrido por la ruta hasta el final.
  let km = best;
  for (let i = nearest; i < points.length - 1; i += 1) km += hav(points[i], points[i + 1]);
  return km;
}

function activeTripInfoHtml(t, toPickup) {
  const service = serviceTypeLabel(t);
  const fare = t.driver_fare ?? t.fare;
  const km = remainingRouteKm(plannedRoutePoints, lastDriverPoint) ?? routeSummary?.distance_km;
  const duration = routeSummary?.duration_min != null ? formatRouteDuration(routeSummary.duration_min) : '—';
  return `<div class="trip-info-grid">
    <div class="trip-info-cell"><small>${service ? esc(service) : 'Servicio'}</small><strong>${fare != null ? money(fare) : 'Sin importe'}</strong></div>
    <div class="trip-info-cell"><small>${toPickup ? 'Para origen' : 'Para destino'}</small><strong id="activeTripKm">${formatRouteDistance(km)}</strong></div>
    <div class="trip-info-cell"><small>Estimado</small><strong>${esc(duration)}</strong></div>
  </div>`;
}

function renderRouteGuidance() {
  const panel = $('routeGuidance');
  if (!panel) return;
  if (!routeSummary || !selected) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }
  const pickup = routeSummary.phase === 'pickup';
  const address = pickup ? selected.origin : selected.destination;
  const remaining = remainingRouteKm(plannedRoutePoints, lastDriverPoint);
  const kmLeft = remaining ?? routeSummary.distance_km;
  const pasajero = selected.passenger_name && !/^pasajero web$/i.test(String(selected.passenger_name).trim())
    ? firstNameOf(selected.passenger_name) : 'Pasajero Livre';
  const fareValue = selected.driver_fare ?? selected.fare;
  const service = serviceTypeLabel(selected);
  panel.hidden = false;
  panel.innerHTML = `
    <div class="route-guidance-kicker"></div>
    <div class="route-guidance-title"></div>
    <div class="route-guidance-passenger"></div>
    <div class="route-guidance-address"></div>
    <div class="route-guidance-status unknown">${gpsState.provider === 'ACTIVE' ? 'GPS activo · ubicando en la ruta' : 'Esperando GPS preciso'}</div>
    <div class="route-guidance-metrics">
      <span><strong class="route-guidance-distance"></strong><small></small></span>
      <span><strong class="route-guidance-duration"></strong><small>estimado</small></span>
      <span><strong class="route-guidance-fare"></strong><small class="route-guidance-service"></small></span>
    </div>`;
  panel.querySelector('.route-guidance-kicker').textContent = pickup ? 'IR A BUSCAR' : 'TRASLADO EN CURSO';
  panel.querySelector('.route-guidance-title').textContent = pickup ? 'Ruta al pasajero' : 'Ruta al destino';
  panel.querySelector('.route-guidance-passenger').textContent = pasajero;
  panel.querySelector('.route-guidance-address').textContent = shortAddress(address) || 'Destino del viaje';
  panel.querySelector('.route-guidance-distance').textContent = formatRouteDistance(kmLeft);
  panel.querySelector('.route-guidance-metrics span:first-child small').textContent = pickup ? 'para buscar' : 'para llegar';
  panel.querySelector('.route-guidance-duration').textContent = formatRouteDuration(routeSummary.duration_min);
  panel.querySelector('.route-guidance-fare').textContent = fareValue != null ? money(fareValue) : 'Sin importe';
  panel.querySelector('.route-guidance-service').textContent = service || 'Servicio no informado';
}

function clearTripRoute() {
  routeRequestSequence += 1;
  if (routeRequestController) routeRequestController.abort();
  if (routeRequestTimeout) clearTimeout(routeRequestTimeout);
  routeRequestController = null;
  routeRequestTimeout = null;
  routeRequestPhase = '';
  if (routeRefreshTimer) clearTimeout(routeRefreshTimer);
  routeRefreshTimer = null;
  if (routeCasing && map) map.removeLayer(routeCasing);
  if (routeLine && map) map.removeLayer(routeLine);
  Object.values(routeLayers).forEach(layer => {
    if (layer.casing && map) map.removeLayer(layer.casing);
    if (layer.line && map) map.removeLayer(layer.line);
    layer.casing = null;
    layer.line = null;
    layer.points = [];
    layer.summary = null;
  });
  routeCasing = null;
  routeLine = null;
  plannedRoutePoints = [];
  routeDeviation = { level: 'unknown', distanceM: null, consecutive: 0 };
  routeSummary = null;
  traceRequestSequence += 1;
  if (map?._livreRouteEndpointMarkers) {
    map._livreRouteEndpointMarkers.forEach(layer => layer.remove());
    map._livreRouteEndpointMarkers = [];
  }
  renderRouteGuidance();
}

function tripUsesMapRoute(status) {
  return ['assigned', 'accepted', 'arriving', 'started', 'in_progress'].includes(status);
}

function tripRoutePhase(status) {
  return ['started', 'in_progress'].includes(status) ? 'trip' : 'pickup';
}

function scheduleRouteRefresh() {
  if (routeRefreshTimer) clearTimeout(routeRefreshTimer);
  if (!selected || !tripUsesMapRoute(selected.status)) return;
  routeRefreshTimer = setTimeout(async () => {
    routeRefreshTimer = null;
    if (!selected || !tripUsesMapRoute(selected.status)) return;
    await loadTripStops(selected.id);
    await loadTripRoute(tripRoutePhase(selected.status));
    scheduleRouteRefresh();
  }, 10000);
}

async function loadTripRoute(phase) {
  if (DEMO || !selected || !map || selected.is_street) return false; // sin destino no hay ruta
  const tripId = String(selected.id);
  const requestSequence = ++routeRequestSequence;
  if (routeRequestController && routeRequestPhase === phase) return false;
  if (routeRequestController) routeRequestController.abort();
  if (routeRequestTimeout) clearTimeout(routeRequestTimeout);
  routeRequestController = new AbortController();
  routeRequestPhase = phase;
  routeRequestTimeout = null;
  const batchController = routeRequestController;
  try {
    const phases = ['pickup', 'trip'];
    const routes = await Promise.all(phases.map(async routePhase => {
      const cacheKey = `${tripId}:${routePhase}`;
      const cachedRoute = routePhase === 'trip' ? routeCache.get(cacheKey) : null;
      if (cachedRoute) return [routePhase, cachedRoute];
      const timeoutId = setTimeout(() => batchController.abort(), 12000);
      try {
        const response = await fetch(`${API}/mobility/driver/trips/${tripId}/route?phase=${routePhase}`, {
          headers: h(),
          signal: batchController.signal,
        });
        if (!response.ok) throw Error(`${routePhase}:${response.status}`);
        const route = await response.json();
        if (routePhase === 'trip') {
          routeCache.set(cacheKey, route);
          if (routeCache.size > 20) routeCache.delete(routeCache.keys().next().value);
        }
        return [routePhase, route];
      } finally {
        clearTimeout(timeoutId);
      }
    }));
    if (requestSequence !== routeRequestSequence || !selected || String(selected.id) !== tripId) return false;
    clearTripRoute();
    routes.forEach(([routePhase, route]) => {
      const points = (route.coordinates || []).map(([lng, lat]) => [lat, lng]);
      if (points.length < 2 || points.some(([lat, lng]) => !pointIsInBahiaBlanca(lat, lng))) throw Error(`route-outside-bahia-blanca:${routePhase}`);
      routeLayers[routePhase] = {
        points,
        summary: { trip_id: tripId, phase: routePhase, distance_km: route.distance_km, duration_min: route.duration_min },
        casing: null,
        line: null,
      };
    });
  if (routeLayers.pickup.casing) routeLayers.pickup.casing.addTo(map);
  if (routeLayers.pickup.line) routeLayers.pickup.line.addTo(map);
  if (routeLayers.trip.casing) routeLayers.trip.casing.addTo(map);
  if (routeLayers.trip.line) routeLayers.trip.line.addTo(map);
    plannedRoutePoints = routeLayers[phase].points;
    routeDeviation = { level: 'unknown', distanceM: null, consecutive: 0 };
    renderRouteGuidance();
    map.invalidateSize({ pan: false });
      const passengerCarSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><circle cx="22" cy="22" r="20" fill="#101820" stroke="#fff" stroke-width="2.5"/><g transform="translate(22,22) rotate(0)"><path d="M0,-12 L-7,4 L-5,4 L-5,8 L5,8 L5,4 L7,4 Z" fill="#fff" opacity="0.95"/><rect x="-7" y="-13" width="14" height="5" rx="2" fill="#e8003d" opacity="0.9"/><rect x="-5" y="4" width="4" height="3" rx="1" fill="#555"/><rect x="1" y="4" width="4" height="3" rx="1" fill="#555"/><rect x="-6" y="-10" width="5" height="3" rx="1" fill="#101820" opacity="0.6"/><rect x="1" y="-10" width="5" height="3" rx="1" fill="#101820" opacity="0.6"/></g></svg>';
    const svgOrigin = '<svg xmlns="http://www.w3.org/2000/svg" width="38" height="38" viewBox="0 0 38 38"><circle cx="19" cy="19" r="17" fill="#e8003d" stroke="#fff" stroke-width="3"/><circle cx="19" cy="19" r="6" fill="#fff"/><circle cx="19" cy="19" r="3" fill="#e8003d"/></svg>';
    const svgDest = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="46" viewBox="0 0 36 46"><path d="M18 0C8.06 0 0 8.06 0 18c0 12.44 18 28 18 28S36 30.44 36 18C36 8.06 27.94 0 18 0z" fill="#e8003d" stroke="#fff" stroke-width="3"/><circle cx="18" cy="18" r="8" fill="#fff"/><circle cx="18" cy="18" r="4" fill="#e8003d"/></svg>';
    const taxiIcon = L.divIcon({ html: passengerCarSvg, className: 'passenger-car-icon', iconSize: [44, 44], iconAnchor: [22, 22] });
      const existingEndpointMarkers = map._livreRouteEndpointMarkers || [];
      existingEndpointMarkers.forEach(layer => layer.remove());
      map._livreRouteEndpointMarkers = [];
      const endpointIcon = html => L.divIcon({ html, className: '', iconSize: [44, 46], iconAnchor: [22, 23] });
      map._livreRouteEndpointMarkers.push(
        L.marker(routeLayers.pickup.points[routeLayers.pickup.points.length - 1], { icon: endpointIcon(svgOrigin), title: 'Punto de recogida', zIndexOffset: 900 }).addTo(map),
        L.marker(routeLayers.trip.points[routeLayers.trip.points.length - 1], { icon: endpointIcon(svgDest), title: 'Destino', zIndexOffset: 900 }).addTo(map),
      );
    // El autito conserva el color del estado (verde/gris/rojo); antes la ruta lo pintaba rojo.
    if (marker) { marker.setIcon(vehicleIconForStatus()); marker.setZIndexOffset(1000); }
    phases.forEach(routePhase => {
      const layer = routeLayers[routePhase];
      const active = routePhase === phase;
      layer.casing = L.polyline(layer.points, {
        color: routePhase === 'pickup' ? '#e8003d' : (active ? '#9d1237' : '#b0bec5'),
        weight: routePhase === 'pickup' ? 9 : (active ? 9 : 5),
        opacity: routePhase === 'pickup' ? 1 : (active ? 0.15 : 0.55),
        lineCap: 'round',
        lineJoin: 'round',
        smoothFactor: 0.1,
        dashArray: active || routePhase === 'pickup' ? null : '8 6',
      }).addTo(map);
      layer.line = L.polyline(layer.points, {
        color: routePhase === 'pickup' ? '#ffffff' : '#e8003d',
        weight: routePhase === 'pickup' ? 6 : (active ? 6 : 4),
        opacity: routePhase === 'pickup' ? 1 : (active ? 1 : 0.7),
        lineCap: 'round',
        lineJoin: 'round',
        smoothFactor: 0.1,
        // Pickup (conductor → pasajero): sólido blanco con borde oscuro. Viaje: rojo, sólido si está activo.
        dashArray: active || routePhase === 'pickup' ? null : '8 6',
      }).addTo(map);
    });
    routeCasing = routeLayers[phase].casing;
    routeLine = routeLayers[phase].line;
    const bounds = L.latLngBounds([]);
    phases.forEach(routePhase => routeLayers[routePhase].points.forEach(point => bounds.extend(point)));
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
    diagLog('trip_routes_loaded', { activePhase: phase, pickupPoints: routeLayers.pickup.points.length, tripPoints: routeLayers.trip.points.length });
    return true;
  } catch (error) {
    if (routeRequestController === batchController) {
      routeRequestController = null;
      routeRequestPhase = '';
    }
    if (requestSequence !== routeRequestSequence || error?.name === 'AbortError') return false;
    diagLog('trip_routes_failed', { activePhase: phase, status: String(error?.message || error).slice(0, 80) });
    showNotice('El viaje aceptó correctamente, pero todavía no se pudieron trazar las dos rutas.');
    return false;
  }
}

const DRIVER_DARK_LABELS = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}';
let driverBaseLayer = null;
let driverMapLabels = null;
function driverTileUrl(dark) {
  return dark
    ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
    : 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}';
}
function applyDriverMapTheme() {
  const dark = preferences.theme !== 'light';
  driverBaseLayer?.setUrl(driverTileUrl(dark));
  driverMapLabels?.setOpacity(dark ? 1 : 0);
}

function initMap() {
  map = L.map('map', { zoomControl: false }).setView([-38.7183, -62.2663], 12);
  const darkMap = preferences.theme !== 'light';
  const conductorTileLayer = L.tileLayer(
    driverTileUrl(darkMap),
    { attribution: '© Esri, HERE, Garmin, © OpenStreetMap contributors', maxZoom: 19 },
  ).addTo(map);
  driverMapLabels = L.tileLayer(DRIVER_DARK_LABELS, { maxZoom: 19, pane: 'overlayPane', opacity: darkMap ? 1 : 0 }).addTo(map);
  driverBaseLayer = conductorTileLayer;
  let conductorTileFallbackUsed = false;
  conductorTileLayer.on('tileerror', () => {
    if (conductorTileFallbackUsed || !map || preferences.theme !== 'light') return;
    conductorTileFallbackUsed = true;
    conductorTileLayer.setUrl('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}');
  });
  L.control.zoom({ position: 'topright' }).addTo(map);
  loadOtherDrivers();
  void loadTripTrace();
  otherDriversTimer = setInterval(loadOtherDrivers, 15000);
  setTimeout(() => map?.invalidateSize(), 0);
  if (overviewResetTimer) clearInterval(overviewResetTimer);
  overviewResetTimer = setInterval(() => {
    if (!map || selected) return;
    const points = [];
    if (marker) points.push(marker.getLatLng());
    Object.values(routeLayers).forEach(layer => (layer.points || []).forEach(point => points.push(point)));
    if (points.length > 1) map.fitBounds(L.latLngBounds(points), { padding: [28, 28], maxZoom: 14, animate: false });
    else if (points.length === 1) map.setView(points[0], 12, { animate: false });
    else map.setView([-38.7183, -62.2663], 12, { animate: false });
  }, 10000);
}

function driverHeading(from, to) {
  const lat1 = from[0] * Math.PI / 180;
  const lat2 = to[0] * Math.PI / 180;
  const deltaLng = (to[1] - from[1]) * Math.PI / 180;
  const y = Math.sin(deltaLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLng);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function driverHeadingIcon(heading) {
  return L.divIcon({
    className: 'driver-heading-icon',
    html: `<span style="transform: rotate(${heading + 90}deg)">➤</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
}

function appendOwnTracePoint(lat, lng) {
  if (!map || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  const point = [lat, lng];
  const last = ownTracePoints[ownTracePoints.length - 1];
  if (last && Math.abs(last[0] - lat) < 0.000001 && Math.abs(last[1] - lng) < 0.000001) return;
  ownTracePoints.push(point);
  if (ownTracePoints.length > 1000) ownTracePoints.shift();
  if (!showOwnTrace) return;
  if (!ownTraceLine) {
    ownTraceLine = L.polyline(ownTracePoints, {
      color: routeDeviation.level === 'off_route' ? '#ef4444' : routeDeviation.level === 'warning' ? '#f59e0b' : '#ffffff', weight: 6, opacity: 0.95,
      lineCap: 'round', lineJoin: 'round',
    }).addTo(map);
  } else {
    ownTraceLine.setLatLngs(ownTracePoints);
  }
}

const BAHIA_BLANCA_BOUNDS = L.latLngBounds(
  [-38.90, -62.48],
  [-38.52, -62.05],
);

function pointIsInBahiaBlanca(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && BAHIA_BLANCA_BOUNDS.contains([lat, lng]);
}

function recordOwnGpsPoint(lat, lng) {
  if (!selected || !tripUsesMapRoute(selected.status)) return;
  const tripId = String(selected.id ?? '');
  if (!tripId || !pointIsInBahiaBlanca(lat, lng)) return;
  if (ownTraceTripId !== tripId) {
    ownTraceTripId = tripId;
    ownTracePoints = [];
    if (ownTraceLine && map) map.removeLayer(ownTraceLine);
    ownTraceLine = null;
  }
  appendOwnTracePoint(lat, lng);
}

function applyCloudTripLocation(trip) {
  const lat = Number(trip?.latitude);
  const lng = Number(trip?.longitude);
  if (!map || !pointIsInBahiaBlanca(lat, lng)) return false;
  setMapMarker(lat, lng);
  gpsState.provider = 'ACTIVE';
  updateGpsPill();
  return true;
}

function firstNameOf(name) {
  return String(name ?? '').trim().split(/\s+/)[0] || '';
}

function vehicleColorForStatus(status) {
  if (status === 'available') return '#2de08b';
  if (status === 'unavailable') return '#9aa0aa';
  return '#e8003d';
}

function passengerCarSvgForStatus(status = operationalStatus) {
  const color = vehicleColorForStatus(status);
  return passengerCarSvg.replace(/fill="#e8003d"/g, `fill="${color}"`);
}

function vehicleIconForStatus(status = operationalStatus) {
  return L.divIcon({
    className: 'passenger-car-icon',
    html: passengerCarSvgForStatus(status),
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

function setMapMarker(lat, lng, accuracy = null) {
  updateRouteDeviation(lat, lng, accuracy);
  const pos = [lat, lng];
  const heading = lastMapPosition ? driverHeading(lastMapPosition, pos) : 0;
  lastMapPosition = pos;
  const vehicleIcon = vehicleIconForStatus();
  if (!marker) {
    marker = L.marker(pos, {
      icon: vehicleIcon,
      keyboard: false,
    }).addTo(map);
  } else {
    marker.setLatLng(pos);
    marker.setIcon(vehicleIcon);
  }
  // El marcador de dirección queda desactivado: el SVG de pasajeros ya incluye la orientación visual.
  directionMarker = null;
  if (followOwnLocation) map.setView(pos, Math.max(map.getZoom(), 15));
}

const passengerCarSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><circle cx="22" cy="22" r="20" fill="#101820" stroke="#fff" stroke-width="2.5"/><g transform="translate(22,22) rotate(0)"><path d="M0,-12 L-7,4 L-5,4 L-5,8 L5,8 L5,4 L7,4 Z" fill="#fff" opacity="0.95"/><rect x="-7" y="-13" width="14" height="5" rx="2" fill="#e8003d" opacity="0.9"/><rect x="-5" y="4" width="4" height="3" rx="1" fill="#555"/><rect x="1" y="4" width="4" height="3" rx="1" fill="#555"/><rect x="-6" y="-10" width="5" height="3" rx="1" fill="#101820" opacity="0.6"/><rect x="1" y="-10" width="5" height="3" rx="1" fill="#101820" opacity="0.6"/></g></svg>';
function updateOwnMarkerStyle() {
  if (!marker) return;
  marker.setIcon(vehicleIconForStatus());
}

function tokenUserId() {
  const claims = tokenClaims();
  return String(claims.sub ?? claims.id ?? claims.user_id ?? '');
}

function tokenClaims() {
  try {
    const payload = token?.split('.')[1];
    if (!payload) return {};
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(normalized + '='.repeat((4 - normalized.length % 4) % 4)));
  } catch (_) { return {}; }
}

function driverLastSeenLabel(driver) {
  const timestamp = Date.parse(driver?.lastSee || '');
  if (!Number.isFinite(timestamp)) return 'Sin hora de actualización';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  return seconds < 60 ? 'Actualizado hace menos de 1 min' : `Actualizado hace ${Math.floor(seconds / 60)} min`;
}

function driverPopupHtml(driver, current = false) {
  const vehicle = driver?.vehicle || {};
  const trip = ['assigned', 'arriving', 'in_progress'].includes(driver?.tripStatus) ? 'En viaje' : 'Sin viaje';
  const gpsLabel = isFreshDriverLocation(driver) ? 'GPS activo' : 'GPS desactualizado';
  return `<div class="driver-popup ${current ? 'driver-popup-current' : ''}"><strong>${current ? 'Tu ubicación · ' : ''}${esc(driver?.driverName || 'Conductor')}</strong><div class="driver-popup-details" hidden>
    <div><b>Vehículo:</b> ${esc(vehicle.model || 'No informado')}</div><div><b>Patente:</b> ${esc(vehicle.plate || 'No informada')}</div><div><b>Estado operativo:</b> ${esc(driver?.operationalLabel || 'No informado')}</div><div><b>Estado de viaje:</b> ${trip}</div><div><b>GPS:</b> ${gpsLabel}</div><div class="driver-popup-last-seen">${driverLastSeenLabel(driver)}</div></div></div>`;
}

function otherDriverIcon(driver = {}) {
  const status = String(driver.operationalStatus ?? driver.operational_status ?? '').toLowerCase();
  const color = vehicleColorForStatus(status || 'available');
  const svg = passengerCarSvg.replace(/fill="#e8003d"/g, `fill="${color}"`);
  return L.divIcon({
    className: 'passenger-car-icon other-driver-car-icon',
    html: svg,
    iconSize: [38, 38],
    iconAnchor: [19, 19],
    popupAnchor: [0, -19],
  });
}

function otherDriversVisible() {
  return !isActiveTrip(selected);
}

function clearOtherDrivers() {
  if (otherDriversLayer) otherDriversLayer.clearLayers();
}

function isFreshDriverLocation(driver) {
  if (driver?.sessionActive === true) return true;
  if (driver?.sessionActive === false) return false;
  const timestamp = Date.parse(driver?.lastSee || '');
  return Number.isFinite(timestamp) && Date.now() - timestamp <= 120000;
}

async function loadOtherDrivers() {
  if (!token || DEMO || !map || otherDriversRequestInFlight) return false;
  const requestEpoch = authEpoch;
  const requestToken = token;
  otherDriversRequestInFlight = true;
  try {
    const r = await fetch(`${API}/mobility/driver/active-locations?_=${Date.now()}`, { headers: h(), cache: 'no-store' });
    if (r.status === 401) { void handleUnauthorized(); return false; }
    if (!r.ok) throw Error(r.status);
    const data = await r.json();
    if (requestEpoch !== authEpoch || requestToken !== token) return false;
    if (!otherDriversLayer) otherDriversLayer = L.layerGroup().addTo(map);
    otherDriversLayer.clearLayers();
    const drivers = Array.isArray(data) ? data : [];
    const ownId = String(currentDriverUserId || tokenUserId());
    const ownDriver = drivers.find(driver => String(driver.driver_user_id) === ownId);
    if (ownDriver) {
      const ownLat = Number(ownDriver.latitude);
      const ownLng = Number(ownDriver.longitude);
      if (Number.isFinite(ownLat) && Number.isFinite(ownLng)) {
        setMapMarker(ownLat, ownLng);
        lastNativeLocationAt = Date.now();
        diagLog('gps_map_refresh_from_active_feed');
      }
    }
    if (!ownDriver) {
      const currentLat = Number(lastMapPosition?.[0]);
      const currentLng = Number(lastMapPosition?.[1]);
      if (!Number.isFinite(currentLat) || !Number.isFinite(currentLng)) {
        diagLog('gps_map_marker_waiting_for_own_fix');
      }
    }
    if (!otherDriversVisible()) return true;
    const icon = otherDriverIcon();
    drivers.forEach(driver => {
      if (String(driver.driver_user_id) === ownId) return;
      const lat = Number(driver.latitude);
      const lng = Number(driver.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      L.marker([lat, lng], { icon: otherDriverIcon(driver), keyboard: false, title: driver.driverName || 'Conductor activo' })
        .bindPopup(driverPopupHtml(driver))
        .addTo(otherDriversLayer);
    });
    return true;
  } catch (_) {
    return false;
  } finally {
    otherDriversRequestInFlight = false;
  }
}

/* ══════════════════════════════════════════════════════════════
   NOTIFICACIÓN DE VIAJE NUEVO
══════════════════════════════════════════════════════════════ */
// Distancia en línea recta (aprox.) entre dos puntos, en km.
function kmBetween(a, b) {
  if (!a || !b || [a.lat ?? a.latitude, a.lng ?? a.longitude, b.lat ?? b.latitude, b.lng ?? b.longitude].some(v => !Number.isFinite(Number(v)))) return null;
  const lat1 = Number(a.lat ?? a.latitude), lng1 = Number(a.lng ?? a.longitude);
  const lat2 = Number(b.lat ?? b.latitude), lng2 = Number(b.lng ?? b.longitude);
  const rad = x => x * Math.PI / 180;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// Fila de kilómetros en la tarjeta del viaje: hasta el pasajero y del origen al destino.
function tripKmRowHtml(t) {
  // Solo el recorrido del viaje (origen → destino). Si no hay coordenadas válidas, no se muestra.
  const km = tripKmApprox(t);
  if (km == null) return '';
  return `<div class="trip-km-row"><span>Recorrido por calle</span><b>${String(km).replace('.', ',')} km</b></div>`;
}
function announceNewTrip(t) {
  stopTripAlert();
  document.getElementById("tripNoticeOverlay")?.remove();
  document.getElementById('driverCancellationPopup')?.remove();
  if (operationalStatus === 'out_of_service' || !t) {
    diagLog('trip_announce_skipped', { reason: !t ? 'empty' : 'out_of_service' });
    return;
  }
  const id = t.id != null ? String(t.id) : '';
  if (!id || announcedTripIds.has(id)) {
    diagLog('trip_announce_skipped', { reason: !id ? 'missing_id' : 'already_announced' });
    return;
  }
  diagLog('trip_announce_start');
  announcedTripIds.add(id);
  if (operationalStatus === 'unavailable') {
    // No disponible: el viaje le llega igual, pero sin sonido ni voz. No está obligado a aceptarlo.
    showNotice('Nuevo viaje disponible (estás No disponible: te llega sin sonido)');
    diagLog('trip_announce_end', { mode: 'silent_unavailable' });
    return;
  }
  showNotice('Nuevo viaje disponible');
  const fallback = () => window.AndroidGps?.notifyTripFallback?.(
    id, t.origin || '', t.destination || '', preferences.tone);
  startTripAlert(id, fallback);
  speak(`Nuevo viaje disponible. Origen: ${t.origin}. Destino: ${t.destination}.`);
  diagLog('trip_announce_end', { mode: document.visibilityState === 'visible' ? 'foreground' : 'background' });
}

function renderOperationalStatus() {
  document.querySelectorAll('[data-operational-status]').forEach(item => {
    item.classList.toggle('selected', item.dataset.operationalStatus === operationalStatus);
    item.onclick = async () => await changeOperationalStatus(item.dataset.operationalStatus);
  });
  document.querySelectorAll('[data-operational-label]').forEach(item => {
    item.textContent = OPERATIONAL_STATUS_LABELS[operationalStatus] || 'No informado';
  });
  document.querySelectorAll('[data-operational-dot]').forEach(item => {
    item.dataset.operationalStatus = operationalStatus;
  });
}

async function loadOperationalStatus() {
  if (!token || DEMO) { renderOperationalStatus(); return true; }
  const requestEpoch = authEpoch;
  const requestToken = token;
  try {
    const r = await fetch(`${API}/mobility/driver/operational-status`, { headers: h(), cache: 'no-store' });
    if (r.status === 401) { void handleUnauthorized(); return false; }
    if (!r.ok) throw Error(r.status);
    const data = await r.json();
    if (requestEpoch !== authEpoch || requestToken !== token) return false;
    if (!OPERATIONAL_STATUS_LABELS[data.status]) throw Error('invalid-status');
    operationalStatus = data.status;
    if (operationalStatus === 'available') await requestImmediateGpsSync();
    updateOwnMarkerStyle();
    renderOperationalStatus();
    return true;
  } catch (e) {
    showNotice('No se pudo sincronizar tu estado operativo.');
    return false;
  }
}

// Si la base cambia el estado desde el panel, el chofer lo ve sin reabrir la app.
async function syncOperationalStatusSilently() {
  if (!token || DEMO || document.visibilityState !== 'visible') return;
  const requestEpoch = authEpoch;
  const requestToken = token;
  try {
    const r = await fetch(`${API}/mobility/driver/operational-status`, { headers: h(), cache: 'no-store' });
    if (!r.ok) return;
    const data = await r.json();
    if (requestEpoch !== authEpoch || requestToken !== token) return;
    if (!OPERATIONAL_STATUS_LABELS[data.status] || data.status === operationalStatus) return;
    operationalStatus = data.status;
    updateOwnMarkerStyle();
    renderOperationalStatus();
    if (operationalStatus === 'available') await requestImmediateGpsSync();
  } catch (_) { /* se reintenta en el próximo ciclo */ }
}
setInterval(() => { void syncOperationalStatusSilently(); }, 20000);

async function changeOperationalStatus(status) {
  if (!OPERATIONAL_STATUS_LABELS[status]) return false;
  const previousStatus = operationalStatus;
  operationalStatus = status;
  updateOwnMarkerStyle();
  renderOperationalStatus();
  if (DEMO) return true;
  try {
    const r = await fetch(`${API}/mobility/driver/operational-status`, {
      method: 'PUT', headers: h(), body: JSON.stringify({ status }),
    });
    if (r.status === 401) { operationalStatus = previousStatus; renderOperationalStatus(); void handleUnauthorized(); return false; }
    if (!r.ok) throw Error(r.status);
    const data = await r.json().catch(() => ({ status }));
    if (!OPERATIONAL_STATUS_LABELS[data.status]) throw Error('invalid-status');
    operationalStatus = data.status;
    if (operationalStatus === 'available' && lastCompletedTrip) {
      lastCompletedTrip = null;
      clearTripRoute();
    }
    renderLastTripStrip();
    updateOwnMarkerStyle();
    renderOperationalStatus();
    await requestImmediateGpsSync();
    await loadTrips();
    return true;
  } catch (e) {
    operationalStatus = previousStatus;
    updateOwnMarkerStyle();
    renderOperationalStatus();
    showNotice('No se pudo actualizar tu estado operativo.');
    return false;
  }
}

/* ══════════════════════════════════════════════════════════════
   HISTORIAL, RECAUDACIÓN Y CIERRE DIARIO
══════════════════════════════════════════════════════════════ */
const money = value => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(Number(value || 0));
const knownAmount = value => value != null && Number.isFinite(Number(value)) ? Number(value) : null;
const displayMoney = value => value == null ? 'No informado' : money(value);
function historyTotals(data = {}) {
  return {
    trips: data.total ?? data.trip_count ?? null,
    billed: knownAmount(data.total_revenue ?? data.total_billed),
    driver: knownAmount(data.driver_revenue ?? data.total_driver_revenue ?? data.driver_amount),
    commission: knownAmount(data.commission ?? data.total_commission ?? data.commission_amount),
  };
}
function historyTotalsHtml(data, title = '') {
  const totals = historyTotals(data);
  return `${title ? `<h3 class="history-section-title">${title}</h3>` : ''}
    <div class="history-summary" aria-label="Resumen económico del día">
      <div class="history-stat"><small>Viajes realizados</small><strong>${totals.trips == null ? 'No informado' : totals.trips}</strong></div>
      ${Number(data.street_trips) > 0 ? `<div class="history-stat"><small>De la calle</small><strong>${Number(data.street_trips)}</strong></div>` : ''}
      <div class="history-stat"><small>Total facturado</small><strong>${displayMoney(totals.billed)}</strong></div>
      <div class="history-stat"><small>Importe del conductor</small><strong>${displayMoney(totals.driver)}</strong></div>
      <div class="history-stat"><small>Comisiones</small><strong>${displayMoney(totals.commission)}</strong></div>
    </div>`;
}
function localDateInput() { return new Date().toLocaleDateString('en-CA'); }
let historyRequestSequence = 0;
function historyNotice(message) {
  const el = $('historyNotice');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}
function renderHistory(data) {
  $('historySummary').innerHTML = historyTotalsHtml(data);
  $('historyList').innerHTML = data.items?.length
    ? data.items.map(item => `<div class="history-item">${streetTagHtml(item)}<strong>${esc(item.origin)} → ${esc(item.destination)}</strong><br><span>${item.status === 'completed' ? 'Finalizado' : esc(item.status)}${item.is_street && tripKmApprox(item) != null ? ` · ${String(tripKmApprox(item)).replace('.', ',')} km` : ''} · ${esc(item.completed_at ? new Date(item.completed_at).toLocaleString('es-AR') : 'Sin fecha')}</span><br><b>${money(item.fare)}</b></div>`).join('')
    : '<div class="history-item"><span>No hay viajes finalizados en el período.</span></div>';
  $('historyClosure').innerHTML = `<button id="closeShiftButton" class="settings-preview" type="button">Finalizar turno y guardar cierre</button>`;
  $('closeShiftButton').onclick = closeDriverShift;
}
async function loadDriverHistory() {
  if (!token || DEMO) {
    renderHistory({ total: DEMO ? 1 : 0, total_revenue: DEMO ? DEMO_TRIP.fare : 0, items: DEMO ? [{ ...DEMO_TRIP, origin: DEMO_TRIP.origin, destination: DEMO_TRIP.destination, completed_at: new Date().toISOString(), status: 'completed' }] : [] });
    return true;
  }
  const from = $('historyFrom').value;
  const to = $('historyTo').value;
  const requestSequence = ++historyRequestSequence;
  historyNotice('Cargando…');
  try {
    const r = await fetch(`${API}/mobility/driver/history?date_from=${encodeURIComponent(from)}&date_to=${encodeURIComponent(to)}`, { headers: h(), cache: 'no-store' });
    if (r.status === 401) { void handleUnauthorized(); return false; }
    if (!r.ok) throw Error(r.status);
    const data = await r.json();
    if (requestSequence !== historyRequestSequence) return false;
    renderHistory(data);
    historyNotice('');
    await loadDriverClosures();
    return true;
  } catch (_) {
    historyNotice('No se pudo cargar el historial. Revisá la conexión.');
    return false;
  }
}
async function loadDriverClosures() {
  if (!token || DEMO) return;
  try {
    const r = await fetch(`${API}/mobility/driver/shift-closures`, { headers: h(), cache: 'no-store' });
    if (!r.ok) return;
    const closures = await r.json();
    if (!closures.length) return;
    document.querySelector('[data-closures]')?.remove();
    $('historyClosure').insertAdjacentHTML('beforeend', `<div class="history-item" data-closures><strong>Cierres guardados</strong><br>${closures.slice(0, 5).map(c => `${esc(c.closure_date)} · ${c.trip_count} viajes${Number(c.street_trips) > 0 ? ` (${Number(c.street_trips)} de la calle)` : ''} · ${money(c.total_revenue)} <button class="settings-preview" type="button" data-pdf-id="${esc(c.id)}">PDF</button>`).join('<br>')}</div>`);
    document.querySelectorAll('[data-pdf-id]').forEach(button => { button.onclick = () => downloadShiftPdf(button.dataset.pdfId); });
  } catch (_) {}
}
async function closeDriverShift() {
  const closureDate = $('historyTo').value || localDateInput();
  if (!confirm(`¿Confirmar el cierre del turno del ${closureDate}?`)) return false;
  if (DEMO) { historyNotice('Cierre demo no persistido.'); return false; }
  try {
    const r = await fetch(`${API}/mobility/driver/shift-closures`, { method: 'POST', headers: h(), body: JSON.stringify({ closure_date: closureDate }) });
    const data = await r.json();
    if (r.status === 409) { historyNotice('Este turno ya está cerrado.'); await loadDriverClosures(); return false; }
    if (!r.ok) throw Error(data.detail || r.status);
    $('historyClosure').innerHTML = `<div class="history-item"><strong>Turno cerrado</strong>${historyTotalsHtml({ ...data, total: data.trip_count }, 'Resumen final del día')}<button id="downloadNewPdf" class="settings-preview" type="button">Descargar / compartir PDF</button></div>`;
    $('downloadNewPdf').onclick = () => downloadShiftPdf(data.id);
    historyNotice('Cierre guardado en Livre.');
    return true;
  } catch (_) {
    historyNotice('No se pudo guardar el cierre. Revisá la conexión.');
    return false;
  }
}
async function downloadShiftPdf(closureId) {
  try {
    const r = await fetch(`${API}/mobility/driver/shift-closures/${encodeURIComponent(closureId)}/pdf`, { headers: h(), cache: 'no-store' });
    if (!r.ok) throw Error(r.status);
    const blob = await r.blob();
    if (blob.type !== 'application/pdf') throw Error('invalid-pdf');
    const file = new File([blob], `livre-cierre-${closureId}.pdf`, { type: 'application/pdf' });
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      await navigator.share({ title: 'Resumen diario Livre', files: [file] });
      return true;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = file.name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch (_) {
    historyNotice('No se pudo generar o compartir el PDF.');
    return false;
  }
}
function openHistory() {
  setModalOpen('historyModal', true);
  const today = localDateInput();
  if (!$('historyFrom').value) $('historyFrom').value = today;
  if (!$('historyTo').value) $('historyTo').value = today;
  loadDriverHistory();
}

function onNativeTripNotification(tripId) {
  if (!tripId) return false;
  const id = String(tripId);
  if (applyNativeTrip(id)) return true;
  pendingNativeTripId = id;
  loadTrips();
  return false;
}

function applyNativeTrip(tripId) {
  const found = trips.find(t => String(t.id) === String(tripId));
  if (!found) return false;
  if (found.status === 'cancelled' || found.status === 'completed') {
    showNotice('Ese viaje ya no está disponible.');
    window.AndroidGps?.confirmTripUnavailable?.(String(tripId));
    return true;
  }
  selected = found;
  render();

  window.AndroidGps?.confirmTripOpened?.(String(tripId));
  return true;
}

function resolvePendingNativeTrip() {
  if (!pendingNativeTripId) return;
  const id = pendingNativeTripId;
  if (applyNativeTrip(id)) {
    pendingNativeTripId = null;
    pendingNativeTripRetryCount = 0;
    if (pendingNativeTripRetryTimer !== null) clearTimeout(pendingNativeTripRetryTimer);
    pendingNativeTripRetryTimer = null;
    return;
  }
  if (pendingNativeTripRetryCount < MAX_PENDING_NATIVE_TRIP_RETRIES) {
    pendingNativeTripRetryCount += 1;
    if (pendingNativeTripRetryTimer === null) {
      pendingNativeTripRetryTimer = setTimeout(() => {
        pendingNativeTripRetryTimer = null;
        void loadTrips();
      }, 1500);
    }
    return;
  }
  pendingNativeTripId = null;
  pendingNativeTripRetryCount = 0;
  showNotice('Ese viaje ya no está disponible.');
  window.AndroidGps?.confirmTripUnavailable?.(id);
}

window.onNativeLocationStatus = (status, latitude, longitude) => {
  if (!NATIVE_SHELL || !token) return;
  if (status === 'updated' && Number.isFinite(latitude) && Number.isFinite(longitude)) {
    lastNativeLocationAt = Date.now();
    setMapMarker(latitude, longitude);
    recordOwnGpsPoint(latitude, longitude);
    gpsState.provider = 'ACTIVE';
    updateGpsPill();
  } else if (status === 'provider_lost' || status === 'provider_stopped') {
    // Native FGS can briefly report a provider transition while its fused
    // request is being recreated. Do not overwrite a recent valid fix.
    if (!lastNativeLocationAt || Date.now() - lastNativeLocationAt > 45000)
      gpsState.provider = 'LOST';
    updateGpsPill();
  }
};

/* Renovación de sesión: el token del chofer vence y antes eso cortaba el GPS.
   Se renueva solo mientras la sesión del dispositivo siga activa. */
const TOKEN_REFRESH_MARGIN_MS = 6 * 60 * 60 * 1000;
let tokenRefreshPromise = null;
function tokenExpiresAtMs() {
  const exp = Number(tokenClaims().exp);
  return Number.isFinite(exp) ? exp * 1000 : 0;
}
function refreshDriverToken(force = false) {
  if (DEMO || !token) return Promise.resolve(false);
  if (!force && tokenExpiresAtMs() - Date.now() > TOKEN_REFRESH_MARGIN_MS) return Promise.resolve(false);
  if (tokenRefreshPromise) return tokenRefreshPromise;
  const previous = token;
  tokenRefreshPromise = (async () => {
    try {
      const r = await fetch(`${API}/auth/driver/refresh`, { method: 'POST', headers: { 'Authorization': `Bearer ${previous}` } });
      if (!r.ok) return false;
      const data = await r.json();
      if (!data?.token || token !== previous) return false;
      applyRefreshedToken(data.token, true);
      return true;
    } catch (_) { return false; }
    finally { setTimeout(() => { tokenRefreshPromise = null; }, 0); }
  })();
  return tokenRefreshPromise;
}
function applyRefreshedToken(newToken, notifyNative) {
  if (!newToken || newToken === token) return;
  token = newToken;
  try { localStorage.setItem('livre_driver_token', newToken); } catch (_) {}
  if (notifyNative && NATIVE_SHELL) startNativeBackgroundLocation();
  diagLog('driver_token_refreshed', { native: !!notifyNative });
}
async function handleUnauthorized() {
  if (await refreshDriverToken(true)) return;
  logout();
}
window.onNativeTokenRefreshed = newToken => { applyRefreshedToken(String(newToken || ''), false); return true; };
setInterval(() => { void refreshDriverToken(); }, 30 * 60 * 1000);

function onNativeSessionExpired() {
  logout();
  return true;
}

function onNativePermissionState(state) {
  const messages = {
    NEED_PRECISE_LOCATION: 'Habilitá la ubicación precisa para compartir tu posición.',
    NEED_BACKGROUND_LOCATION: 'Habilitá ubicación “Permitir todo el tiempo” para operar en segundo plano.',
    NEED_NOTIFICATIONS: 'Habilitá las notificaciones para recibir nuevos viajes.',
    LOCATION_DISABLED: 'Activá el GPS del dispositivo para compartir tu posición.',
  };
  if (messages[state]) showNotice(messages[state]);
  return true;
}

/* ══════════════════════════════════════════════════════════════
   AUTH
══════════════════════════════════════════════════════════════ */
function setAuthMode(mode) {
  // Las cuentas las crea Livre a partir del padrón de choferes.
  authMode = 'login';
  $('authTitle').textContent  = 'Hola de nuevo';
  $('authSub').textContent    = 'Ingresá con tu cuenta de conductor Livre.';
  $('nameField').classList.add('hidden');
  $('nameInput').required     = false;
  $('submitBtn').textContent  = 'Ingresar';
  $('toggleAuth').classList.add('hidden');
  $('loginError').classList.add('hidden');
}

async function login(e) {
  e.preventDefault();
  unlockAlertAudio();
  $('loginError').classList.add('hidden');

  const user = $('username').value.trim();
  const pass = $('password').value;

  // ── DEMO ────────────────────────────────────────────────────
  if (user === 'demo' && pass === 'demo') {
    setDemoMode(true);
    openApp({ name: 'Conductor Demo' });
    return;
  }
  // ── REAL ────────────────────────────────────────────────────
  const reg = false;
  try {
    const body = { username: user, password: pass, device_id: deviceId };
    if (reg) body.name = $('nameInput').value.trim();
    const endpoint = reg ? '/auth/driver/register' : '/auth/driver/login';
    const r    = await fetch(API + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) throw Error(data.detail || 'No se pudo completar la operación');
    token = data.token;
    authEpoch += 1;

    localStorage.setItem('livre_driver_token', token);
    openApp();
  } catch(err) {
    $('loginError').textContent = err.message || 'Error de conexión';
    $('loginError').classList.remove('hidden');
  }
}

function startNativeBackgroundLocation() {
  if (DEMO || !token || !window.AndroidGps) return;
  try {
    window.AndroidGps.startLocation(token, API);
    updateGpsPill(true);
  } catch (e) { console.warn('native GPS unavailable', e); }
}

function stopNativeBackgroundLocation() {
  if (window.AndroidGps) {
    try { window.AndroidGps.stopLocation(); } catch (e) {}
  }
}

function setNativeAppVisible(visible) {
  if (!NATIVE_SHELL || !window.AndroidGps?.setAppVisible) return;
  try { window.AndroidGps.setAppVisible(visible); } catch (e) {}
}

window.addEventListener('online', handleNetworkOnline);
window.addEventListener('offline', handleNetworkOffline);

function openApp() {
  void refreshDriverToken();
  const claims = tokenClaims();
  currentDriverUserId = String(claims.sub || '');
  ownTracePoints = [];
  if (ownTraceLine && map) map.removeLayer(ownTraceLine);
  ownTraceLine = null;
  // snapshot del conductor actual.
  trips = [];
  selected = null;
  initialTripsLoaded = false;
  announcedTripIds.clear();

  $('loginView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  // La sesión nueva no debe mostrar la tarjeta de la identidad anterior
  // mientras llega el primer snapshot del conductor actual.
  render();
  $('sheetInner').scrollTop = 0;
  initMap();
  maybeShowTutorial();
  startNativeBackgroundLocation();
  startGps();
  // La tarjeta de viaje no depende de que el estado operativo responda:
  // al abrir/reanudar, pedir el snapshot inmediatamente.
  restoreStreetTrip();
  startTripsPolling();
  void loadOperationalStatus();
}

function clearWebSession() {
  // El JWT es la única credencial web persistida. También limpiamos la sesión
  // de la pestaña para no dejar estado de autenticación en un WebView.
  token = null;
  activeTripId = null;
  authEpoch += 1;
  currentDriverUserId = '';
  currentDriverSnapshot = null;
  trips = [];
  selected = null;
  initialTripsLoaded = false;
  announcedTripIds.clear();
  DEMO = false;
  try {
    localStorage.removeItem('livre_driver_token');
    localStorage.removeItem(PENDING_GPS_KEY);
    sessionStorage.clear();
  } catch (e) {}
}

async function logout() {
  stopTripsPolling();
  stopGps();
  stopNativeBackgroundLocation();
  const sessionToken = token;
  if (sessionToken && !DEMO) {
    try {
      await fetch(`${API}/mobility/driver/location`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${sessionToken}`, 'X-Device-ID': deviceId },
        keepalive: true,
      });
    } catch (_) {}
  }
  if (window.AndroidGps?.clearSession) {
    try { window.AndroidGps.clearSession(); } catch (e) {}
  }
  clearWebSession();
  location.reload();
}

function closeCommsModal(id) { $(id)?.classList.add('hidden'); }
function commsTripId() {
  // Un viaje ya terminado o cancelado no tiene chat ni mensajes activos.
  if (activeTripId) {
    const known = trips.find(t => String(t.id) === String(activeTripId));
    if (!known || ['assigned', 'arriving', 'in_progress'].includes(String(known.status))) return String(activeTripId);
    activeTripId = null;
  }
  if (selected && ['assigned', 'arriving', 'in_progress'].includes(String(selected.status))) return String(selected.id);
  return '';
}
function renderCommsMessages(targetId, items) {
  const target = $(targetId);
  if (!target) return;
  target.innerHTML = (items || []).map(item => {
    const mine = item.sender_role === 'driver';
    const safeMedia = typeof item.media_data === 'string' && /^data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(item.media_data) ? item.media_data : '';
    const audio = safeMedia ? `<audio controls preload="metadata" src="${safeMedia}"></audio>` : esc(item.body);
    return `<div class="comms-message${mine ? ' mine' : ''}"><small>${mine ? 'Vos' : item.sender_role === 'base' ? 'Base' : 'Pasajero'}</small>${audio}</div>`;
  }).join('') || '<p class="comms-notice">Todavía no hay mensajes.</p>';
  target.scrollTop = target.scrollHeight;
}
function newClientMessageId() {
  return crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
async function requestMessageWithRetry(url, options, attempts = 2) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, options);
      if (response.ok || (response.status >= 400 && response.status < 500)) return response;
      lastError = Error(`HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 350));
  }
  throw lastError || Error('No se pudo enviar');
}
const MESSAGE_TONE_SOURCES = ['assets/audio/snd-mensaje.mp3'];

function createMessageNotificationAudio() {
  const source = MESSAGE_TONE_SOURCES.find(path => {
    const probe = document.createElement('audio');
    const extension = path.split('.').pop();
    return !probe.canPlayType || probe.canPlayType(extension === 'mp3' ? 'audio/mpeg' : 'audio/ogg; codecs="vorbis"') !== '';
  }) || MESSAGE_TONE_SOURCES[0];
  const audio = new Audio(source);
  audio.preload = 'auto';
  audio.volume = Math.max(0, Math.min(1, Number(preferences.volume) / 100));
  return audio;
}

// El archivo de sonido es bajo: se amplifica con Web Audio (el volumen del
// elemento HTML no puede pasar de 1). A 70% de volumen queda ~2x el nivel anterior.
async function playMessageNotification() {
  if (playNativeSound('message')) return;
  // Usa el audio ya habilitado por un toque; si el iPhone lo suspendió al cambiar de pestaña, lo despierta.
  if (window.LivreSound?.isAvailable()) { window.LivreSound.play('message', 1); return; }
  try {
    // Sin esperar a que se "desbloquee" el audio: antes podía quedar trabado y no sonar nunca.
    const audio = createMessageNotificationAudio();
    audio.volume = Math.max(0, Math.min(1, Number(preferences.volume) / 100 * 1.3));
    await audio.play();
  } catch (_) {
    diagLog('message_audio_play_failed');
  }
}
let driverNotifications = [];
let driverUnreadNotificationCount = 0;
const DRIVER_NOTIFICATIONS_KEY = 'livre_driver_notifications';
const DRIVER_NOTIFICATION_READ_KEY = 'livre_driver_notification_read';
function loadDriverNotifications() {
  try { return JSON.parse(localStorage.getItem(DRIVER_NOTIFICATIONS_KEY) || '[]'); } catch (_) { return []; }
}
function saveDriverNotifications() { try { localStorage.setItem(DRIVER_NOTIFICATIONS_KEY, JSON.stringify(driverNotifications.slice(-50))); } catch (_) {} }
function loadDriverNotificationReadId() { try { return localStorage.getItem(DRIVER_NOTIFICATION_READ_KEY) || ''; } catch (_) { return ''; } }
function renderDriverNotifications() {
  const list = $('driverNotificationsList');
  if (!list) return;
  list.innerHTML = driverNotifications.length ? driverNotifications.slice().reverse().map(item => `<div class="comms-message"><strong>${esc(item.title)}</strong><br><span>${esc(item.body)}</span><br><small>${esc(item.time)}</small></div>`).join('') : '<p class="comms-notice">No hay notificaciones nuevas.</p>';
}
function updateDriverNotificationBadge() {
  const button = $('driverNotificationsButton');
  if (!button) return;
  let badge = button.querySelector('.message-unread-badge');
  if (!driverUnreadNotificationCount) { badge?.remove(); return; }
  if (!badge) { badge = document.createElement('span'); badge.className = 'message-unread-badge'; button.appendChild(badge); }
  badge.textContent = driverUnreadNotificationCount > 99 ? '99+' : String(driverUnreadNotificationCount);
  button.setAttribute('aria-label', `${driverUnreadNotificationCount} notificación${driverUnreadNotificationCount === 1 ? '' : 'es'} sin leer`);
}
function addDriverNotification(title, body, showPopup = true) {
  driverNotifications.push({ id: `${Date.now()}-${Math.random()}`, title, body, time: new Date().toLocaleString('es-AR') });
  driverUnreadNotificationCount += 1;
  saveDriverNotifications(); renderDriverNotifications(); updateDriverNotificationBadge();
  if (showPopup) showTripNotice(body);
}
function openCancellationPopup(title, body) {
  document.getElementById('driverCancellationPopup')?.remove();
  const popup = document.createElement('div');
  popup.id = 'driverCancellationPopup';
  popup.className = 'driver-cancellation-popup';
  popup.setAttribute('role', 'alertdialog');
  popup.innerHTML = `<div class="driver-cancellation-popup__card"><div class="driver-cancellation-popup__icon">!</div><div><strong>${esc(title)}</strong><p>${esc(body)}</p></div><button type="button" aria-label="Cerrar">×</button></div>`;
  popup.querySelector('button').onclick = () => popup.remove();
  document.body.appendChild(popup);
  window.setTimeout(() => popup.remove(), 12000);
}
function openDriverNotifications() {
  driverUnreadNotificationCount = 0;
  const last = driverNotifications[driverNotifications.length - 1];
  if (last?.id) { try { localStorage.setItem(DRIVER_NOTIFICATION_READ_KEY, last.id); } catch (_) {} }
  renderDriverNotifications(); updateDriverNotificationBadge(); setModalOpen('driverNotificationsModal', true);
}


let passengerMessageInitialized = false;
let passengerUnreadMessageCount = 0;
let passengerMessageTripId = '';
let seenPassengerMessageIds = new Set();
let acknowledgedPassengerMessageIds = new Set();
const ACKNOWLEDGED_MESSAGES_KEY = 'livre_driver_acknowledged_messages';
const MESSAGE_COUNTER_RESET_KEY = 'livre_driver_message_counter_reset_v22';
function loadAcknowledgedPassengerMessages() {
  try {
    if (localStorage.getItem(MESSAGE_COUNTER_RESET_KEY) !== '1') {
      localStorage.removeItem(ACKNOWLEDGED_MESSAGES_KEY);
      localStorage.setItem(MESSAGE_COUNTER_RESET_KEY, '1');
    }
    const saved = JSON.parse(localStorage.getItem(ACKNOWLEDGED_MESSAGES_KEY) || '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch (_) { return {}; }
}
function saveAcknowledgedPassengerMessages(data) {
  try { localStorage.setItem(ACKNOWLEDGED_MESSAGES_KEY, JSON.stringify(data)); } catch (_) {}
}
function acknowledgePassengerMessages(tripId, ids) {
  const data = loadAcknowledgedPassengerMessages();
  data[String(tripId)] = [...new Set(ids)].slice(-500);
  saveAcknowledgedPassengerMessages(data);
  acknowledgedPassengerMessageIds = new Set(data[String(tripId)]);
}
function updatePassengerMessageBadge() {
  const button = $('passengerChatButton');
  if (!button) return;
  let badge = button.querySelector('.message-unread-badge');
  if (!passengerUnreadMessageCount) {
    badge?.remove();
    button.classList.remove('has-unread');
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'message-unread-badge';
    button.appendChild(badge);
  }
  badge.textContent = passengerUnreadMessageCount > 99 ? '99+' : String(passengerUnreadMessageCount);
  button.classList.add('has-unread');
  button.setAttribute('aria-label', `${passengerUnreadMessageCount} mensaje${passengerUnreadMessageCount === 1 ? '' : 's'} nuevo${passengerUnreadMessageCount === 1 ? '' : 's'}`);
}

async function loadPassengerMessages() {
  const tripId = commsTripId();
  if (!tripId || DEMO) return;
  const response = await fetch(`${API}/mobility/driver/trips/${encodeURIComponent(tripId)}/messages`, { headers: h() });
  if (response.status === 404) {
    // El servidor dice que ese viaje ya no es de este chofer: soltarlo para no seguir preguntando por él.
    if (String(activeTripId) === tripId) activeTripId = null;
    if (passengerUnreadMessageCount) {
      passengerUnreadMessageCount = 0;
      updatePassengerMessageBadge();
    }
    void loadTrips();
    return;
  }
  if (!response.ok) return;
  const items = await response.json();
  if (passengerMessageTripId !== tripId) {
    passengerMessageTripId = tripId;
    passengerMessageCount = 0;
    passengerMessageInitialized = false;
    passengerUnreadMessageCount = 0;
    seenPassengerMessageIds = new Set();
    const acknowledged = loadAcknowledgedPassengerMessages();
    acknowledgedPassengerMessageIds = new Set(acknowledged[tripId] || []);
  }
  const passengerItems = items.filter(item => item.sender_role === 'passenger');
  const firstLoadForTrip = !passengerMessageInitialized;
  const newPassengerItems = passengerItems.filter(item => !seenPassengerMessageIds.has(String(item.id)));
  const newPassengerMessage = !firstLoadForTrip && newPassengerItems.length > 0;
  passengerItems.forEach(item => seenPassengerMessageIds.add(String(item.id)));
  passengerMessageCount = passengerItems.length;
  if (firstLoadForTrip) {
    acknowledgePassengerMessages(tripId, passengerItems.map(item => String(item.id)));
    passengerUnreadMessageCount = 0;
  } else {
    passengerUnreadMessageCount = passengerItems.filter(item => !acknowledgedPassengerMessageIds.has(String(item.id))).length;
  }
  updatePassengerMessageBadge();
  passengerMessageInitialized = true;
  renderCommsMessages('passengerMessages', items);
  if (newPassengerMessage) {
    showNotice(newPassengerItems.length === 1 ? 'Nuevo mensaje del pasajero.' : `${newPassengerItems.length} mensajes nuevos del pasajero.`);
    // Es un aviso breve: se oculta solo y no queda tapando los botones del viaje.
    const passengerNoticeText = $('notice')?.textContent || '';
    setTimeout(() => { if (($('notice')?.textContent || '') === passengerNoticeText) clearNotice(); }, 4000);
    if (handieConversation) {
      try { handieConversation.sendContextualUpdate(`Mensaje nuevo del pasajero: ${newPassengerItems.map(item => item.body).join(' / ')}. Leéselo al conductor.`); } catch (_) {}
    } else speakPassengerMessages(newPassengerItems);
    addDriverNotification('Nuevo mensaje del pasajero', newPassengerItems.length === 1 ? 'Recibiste un mensaje nuevo.' : `Recibiste ${newPassengerItems.length} mensajes nuevos.`);
    void playMessageNotification();
    if (document.visibilityState === 'visible' && navigator.vibrate) navigator.vibrate([120, 80, 120]);
  }
}
async function sendPassengerMessage(event) {
  event.preventDefault();
  const tripId = commsTripId();
  const input = $('passengerMessageInput');
  const body = input.value.trim();
  if (!tripId || !body || DEMO) return;
  input.disabled = true;
  try {
    const response = await requestMessageWithRetry(`${API}/mobility/driver/trips/${encodeURIComponent(tripId)}/messages`, { method: 'POST', headers: h(), body: JSON.stringify({ body, client_message_id: newClientMessageId() }) });
    if (!response.ok) throw Error('No se pudo enviar');
    input.value = '';
    await loadPassengerMessages();
  } catch (_) { $('passengerChatNotice').textContent = 'No se pudo enviar el mensaje.'; }
  finally { input.disabled = false; input.focus(); }
}
// Voz en el chat con el pasajero: dictar (mic) y leer en voz alta los mensajes que llegan.
const PASSENGER_SPEAK_KEY = 'livre_driver_speak_passenger';
let passengerRecognition = null;
function passengerSpeakEnabled() {
  return localStorage.getItem(PASSENGER_SPEAK_KEY) !== '0';
}
function setPassengerMicState(active) {
  const button = $('passengerMicButton');
  if (!button) return;
  button.classList.toggle('is-recording', active);
  button.setAttribute('aria-pressed', active ? 'true' : 'false');
}
function togglePassengerDictation() {
  if (passengerRecognition) { passengerRecognition.stop(); return; }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    $('passengerChatNotice').textContent = 'Este navegador no permite dictar por voz. Escribí el mensaje.';
    return;
  }
  if (!hasActiveChatTrip()) return;
  const recognition = new Recognition();
  recognition.lang = 'es-AR';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.continuous = false;
  let transcript = '';
  recognition.onresult = event => {
    transcript = Array.from(event.results).map(r => r[0]?.transcript || '').join(' ').trim();
  };
  recognition.onerror = event => {
    $('passengerChatNotice').textContent = event.error === 'not-allowed' ? 'Falta permiso para usar el micrófono.' : 'No se entendió el audio. Probá de nuevo.';
  };
  recognition.onend = () => {
    passengerRecognition = null;
    setPassengerMicState(false);
    if (!transcript) return;
    // Por voz se envía directo: el chofer no tiene que tocar la pantalla mientras maneja.
    const input = $('passengerMessageInput');
    input.value = transcript.slice(0, 1000);
    $('passengerMessageForm').requestSubmit();
  };
  passengerRecognition = recognition;
  setPassengerMicState(true);
  $('passengerChatNotice').textContent = 'Escuchando… hablá y se envía al terminar.';
  try { recognition.start(); } catch (_) { passengerRecognition = null; setPassengerMicState(false); }
}
function hasActiveChatTrip() {
  return !!commsTripId() && !DEMO;
}
function speakPassengerMessages(items) {
  if (!passengerSpeakEnabled() || passengerRecognition) return;
  const text = items.map(item => String(item.body || '').trim()).filter(Boolean).join('. ');
  if (text) speak(`Mensaje del pasajero: ${text}`);
}
function initPassengerVoiceControls() {
  $('passengerMicButton').onclick = togglePassengerDictation;
  const setting = $('passengerSpeakSetting');
  if (setting) {
    setting.checked = passengerSpeakEnabled();
    setting.onchange = () => {
      localStorage.setItem(PASSENGER_SPEAK_KEY, setting.checked ? '1' : '0');
      if (!setting.checked && 'speechSynthesis' in window) speechSynthesis.cancel();
    };
  }
}
let handieSessionId = null;
let handieConversation = null;
let handieSpeedOverrideOff = false;
let handieReconnectAttempts = 0;
let handieStarting = false;
let handieClosingPromise = null;
let handiePermissionStream = null;
let handieUserClosing = false;
let handieReconnectTimer = null;
function handieOpenTrip() {
  const open = t => t && ['assigned', 'arriving', 'waiting', 'in_progress'].includes(String(t.status));
  return open(selected) ? selected : (trips || []).find(open) || null;
}

function handiePassengerName(trip) {
  const name = String(trip.passenger_name || '').trim();
  return name && !/^pasajero( web| de prueba)?$/i.test(name) && !/^[+\d\s-]+$/.test(name) ? firstNameOf(name) : null;
}

function handieTripInfo(trip) {
  if (!trip) return null;
  if (trip.is_street) {
    const total = streetMeterNow(trip);
    return {
      has_trip: true, trip_id: trip.id, status: trip.status, status_text: 'viaje de la calle en curso',
      passenger_first_name: null, requested_by_first_name: null, passenger_phone: null,
      origin: trip.origin, destination: 'sin destino cargado: se cobra lo recorrido al finalizar', stops: [],
      service: 'Livre Express', payment: 'efectivo al conductor', fare: null,
      distance_km: total.km, scheduled_at: null, notes: 'Pasajero levantado en la calle: no tiene chat ni teléfono, y el viaje no se puede pasar a otro conductor.',
      can_message_passenger: false,
    };
  }
  const statusText = { assigned: 'aceptado, yendo a buscar al pasajero', arriving: 'yendo a buscar al pasajero', waiting: 'esperando al pasajero en el origen', in_progress: 'en viaje con el pasajero' }[String(trip.status)] || trip.status;
  const stops = (tripStopsCache[trip.id] || []).map(st => st.address).filter(Boolean);
  return {
    has_trip: true, trip_id: trip.id, status: trip.status, status_text: statusText,
    passenger_first_name: handiePassengerName(trip),
    requested_by_first_name: trip.requested_by_name || null,
    passenger_phone: trip.passenger_phone || trip.whatsapp_phone || null,
    origin: trip.origin, destination: trip.destination, stops,
    service: trip.service_type_name || (Number(trip.service_type_id) === 2 ? 'Livre Ahorro' : 'Livre Express'),
    payment: Number(trip.service_type_id) === 2 ? 'Mercado Pago (lo paga por la app)' : 'efectivo al conductor',
    fare: trip.driver_fare ?? trip.original_fare ?? trip.fare ?? null,
    distance_km: trip.distance_km ?? null,
    scheduled_at: trip.scheduled_at || null,
    notes: trip.notes || trip.observations || trip.comment || null,
    can_message_passenger: true,
  };
}

function handieTripContext() {
  const info = handieTripInfo(handieOpenTrip());
  if (!info) return 'El conductor no tiene ningún viaje abierto ahora.';
  const parts = [
    `pasajero que espera el auto: ${info.passenger_first_name || 'sin nombre cargado'}`,
    info.requested_by_first_name ? `el viaje lo pidió ${info.requested_by_first_name}, dueño del teléfono, para ${info.passenger_first_name}` : '',
    `teléfono ${info.passenger_phone || 'sin teléfono cargado'}`,
    `estado: ${info.status_text}`,
    `origen ${info.origin || '-'}`,
    info.stops.length ? `paradas ${info.stops.join('; ')}` : '',
    `destino ${info.destination || '-'}`,
    `servicio ${info.service}`,
    `pago ${info.payment}`,
    info.fare != null ? `tarifa $${info.fare}` : '',
    info.scheduled_at ? `programado para ${info.scheduled_at}` : '',
    info.notes ? `notas: ${info.notes}` : '',
  ].filter(Boolean).join(', ');
  if (!info.can_message_passenger) return `Datos del viaje actual del conductor: ${parts}. Para cerrarlo, el conductor toca «Finalizar viaje» y la pantalla le dice cuánto cobrar. Funcionás como manos libres: seguí escuchando, no cortes la conversación.`;
  return `Datos del viaje actual del conductor: ${parts}. Si pregunta por el pasajero o el viaje, dale todos estos datos; nunca digas que no tenés información. Podés mandarle mensajes al pasajero con la herramienta send_passenger_message: si el conductor te pide avisarle o decirle algo al pasajero, mandalo y confirmale que se envió. Funcionás como manos libres: seguí escuchando, no cortes la conversación.`;
}

// Si el viaje cambia con Livi abierta (otro viaje, estado, pasajero), se lo avisa.
let handieLastContext = '';
function syncHandieTripContext(force = false) {
  if (!handieConversation) { handieLastContext = ''; return; }
  const info = handieTripContext();
  if (!force && info === handieLastContext) return;
  try { handieConversation.sendContextualUpdate(info); handieLastContext = info; } catch (_) { /* se reintenta en la próxima consulta */ }
}

function setHandieState(active, text) {
  const button = $('handieButton');
  const state = $('handieState');
  button?.classList.toggle('voice-active', active);
  button?.setAttribute('aria-pressed', active ? 'true' : 'false');
  if (state) state.textContent = text;
}
async function ensureHandieSession() {
  if (handieSessionId || DEMO) return handieSessionId;
  // Solo se asocia un viaje activo del conductor; un viaje terminado o solo ofrecido devuelve 404.
  const activeTrip = selected && ['assigned', 'arriving', 'in_progress'].includes(String(selected.status)) ? Number(selected.id) : null;
  const response = await fetch(`${API}/mobility/driver/handie`, { method: 'POST', headers: h(), body: JSON.stringify({ trip_id: activeTrip }) });
  if (!response.ok) throw Error('No se pudo abrir la sesión de Livi');
  handieSessionId = (await response.json()).id;
  return handieSessionId;
}
async function saveHandieVoiceEvent(role, body, conversationId) {
  if (!handieSessionId || DEMO || !body?.trim()) return;
  try {
    const response = await fetch(`${API}/mobility/driver/handie/${encodeURIComponent(handieSessionId)}/voice-events`, {
      method: 'POST', headers: h(),
      body: JSON.stringify({ role, body: body.trim().slice(0, 2000), conversation_id: conversationId || null, event_id: newClientMessageId() }),
    });
    if (!response.ok) diagLog('handie_voice_event_failed', { role, httpStatus: response.status });
  } catch (_) { diagLog('handie_voice_event_failed', { role }); }
}
async function closeHandieSession(sessionId) {
  if (!sessionId || DEMO) return;
  try { await fetch(`${API}/mobility/driver/handie/${encodeURIComponent(sessionId)}/close`, { method: 'POST', headers: h() }); } catch (_) {}
}
async function endHandieConversation() {
  if (handieClosingPromise) return handieClosingPromise;
  handieUserClosing = true;
  handieSpeedOverrideOff = false;
  handieReconnectAttempts = 0;
  window.clearTimeout(handieReconnectTimer);
  const conversation = handieConversation;
  const sessionId = handieSessionId;
  handieConversation = null;
  handieSessionId = null;
  setHandieState(false, 'Cerrando Livi…');
  handieClosingPromise = (async () => {
    if (conversation) {
      try { await conversation.endSession(); } catch (_) {}
    }
    handiePermissionStream?.getTracks().forEach(track => track.stop());
    handiePermissionStream = null;
    try { window.AndroidGps?.setVoiceActive?.(false); } catch (_) {}
    await closeHandieSession(sessionId);
    setHandieState(false, 'Livi inactiva');
  })().finally(() => { handieClosingPromise = null; });
  return handieClosingPromise;
}
async function startHandieConversation() {
  if (handieStarting || handieConversation) return;
  if (handieClosingPromise) await handieClosingPromise;
  if (handieStarting || handieConversation) return;
  handieStarting = true;
  handieUserClosing = false;
  setHandieState(false, 'Solicitando micrófono…');
  try {
    if (!DEMO) {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('Este dispositivo no permite usar el micrófono desde la aplicación.');
      // Solo confirma el permiso. ElevenLabs abre su propio micrófono con
      // cancelación de eco: mantener esta captura abierta en paralelo hacía
      // que Livi se escuchara cortada y no entendiera bien al chofer.
      const permissionStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      permissionStream.getTracks().forEach(track => track.stop());
      handiePermissionStream = null;
      try { window.AndroidGps?.setVoiceActive?.(true); } catch (_) {}
    }
    setHandieState(false, 'Conectando con Livi…');
    const sessionId = await ensureHandieSession();
    if (DEMO) { setHandieState(true, 'Livi activa (demo)'); return; }
    const tokenResponse = await fetch(`${API}/mobility/driver/handie/${encodeURIComponent(sessionId)}/voice-token`, { headers: h() });
    const token = await tokenResponse.json();
    if (!tokenResponse.ok || !token.signed_url) throw Error(token.detail || 'No se pudo iniciar la voz');
    const { Conversation } = await import('https://cdn.jsdelivr.net/npm/@elevenlabs/client@1.33.0/+esm');
    // WebRTC: audio de llamada real (en Android el websocket se escuchaba desafinado al arrancar).
    const handieOptions = {
      onConnect: () => {
        if (handieSessionId === sessionId) {
          handieReconnectAttempts = 0;
          setHandieState(true, 'Livi activa');
          // El SDK puede resolver la conexión antes de emitir audio; enviar
          // una señal de inicio evita que el agente quede esperando silencio.
          void saveHandieVoiceEvent('driver', 'Inicio de conversación de Livi', null);
          // Livi recibe los datos del viaje sin depender de que llame a la herramienta.
          setTimeout(() => {
            try {
              if (handieSessionId === sessionId) syncHandieTripContext(true);
            } catch (_) { /* sin datos extra */ }
          }, 800);
        }
      },
      dynamicVariables: { ...(token.dynamic_variables || {}), livi_voice_speed: String(preferences.voiceSpeed || '1') },
      clientTools: {
        get_current_trip: async () => {
          const trip = handieOpenTrip();
          if (trip) return handieTripInfo(trip);
          const notifications = await fetch(`${API}/mobility/driver/handie/${encodeURIComponent(sessionId)}/notifications`, { headers: h() }).then(r => r.ok ? r.json() : ({ notifications: [] }));
          return { has_trip: false, last_trip_status: lastCancelledTrip ? 'cancelled' : null, last_cancelled_trip: lastCancelledTrip, notifications: notifications.notifications || [], message: 'Consultá las notificaciones para informar el historial reciente.' };
        },
        send_passenger_message: async ({ message }) => {
          const body = String(message || '').trim();
          const trip = handieOpenTrip();
          if (!trip) return { success: false, message: 'No hay un viaje abierto para mandar el mensaje.' };
          if (!body) return { success: false, message: 'Falta el texto del mensaje.' };
          try {
            const response = await requestMessageWithRetry(`${API}/mobility/driver/trips/${encodeURIComponent(trip.id)}/messages`, { method: 'POST', headers: h(), body: JSON.stringify({ body, client_message_id: newClientMessageId() }) });
            if (!response.ok) return { success: false, message: 'No se pudo enviar el mensaje.' };
            void loadPassengerMessages();
            return { success: true, message: `Mensaje enviado al pasajero: "${body}"` };
          } catch (_) { return { success: false, message: 'No se pudo enviar el mensaje.' }; }
        },
        reassign_trip: async ({ reason, confirmed }) => {
          const response = await fetch(`${API}/mobility/driver/handie/${encodeURIComponent(sessionId)}/reassign`, {
            method: 'POST', headers: h(), body: JSON.stringify({ reason: String(reason || '').trim(), confirmed: confirmed === true }),
          });
          const result = await response.json();
          if (!response.ok) return { success: false, message: result.detail || 'No se pudo reasignar el viaje.' };
          const reassignedTrip = selected ? { ...selected } : null;
          const reassignedTripId = String(result.trip_id || selected?.id || '');
          stopTripAlert();
          if (selected && String(selected.id) === reassignedTripId) selected = null;
          trips = trips.filter(t => String(t.id) !== reassignedTripId);
          lastCancelledTrip = reassignedTrip ? { ...reassignedTrip, status: 'cancelled' } : lastCancelledTrip;
          clearTripRoute();
          render();
          void loadTrips();
          addDriverNotification('Viaje reasignado correctamente', 'El viaje dejó de estar asignado a este conductor.');
          return { success: true, message: 'El viaje volvió a la búsqueda de conductores.', trip_id: result.trip_id, status: result.status };
        },
        handle_in_progress_incident: async ({ reason, can_continue, replace_driver, confirmed }) => {
          const response = await fetch(`${API}/mobility/driver/handie/${encodeURIComponent(sessionId)}/incident`, {
            method: 'POST', headers: h(),
            body: JSON.stringify({ reason: String(reason || '').trim(), current_location: 'Última ubicación GPS registrada', can_continue: can_continue === true, replace_driver: replace_driver === true, confirmed: confirmed === true }),
          });
          const result = await response.json();
          if (!response.ok) return { success: false, message: result.detail || 'No se pudo resolver el incidente.' };
          if (result.status === 'replacement_requested') addDriverNotification('Reemplazo solicitado', `${selected?.origin || 'Origen'} → ${selected?.destination || 'Destino'}`);
          return { success: true, ...result };
        },
      },
      onMessage: message => {
        const text = String(message?.message || message?.text || '').trim();
        if (!text || handieSessionId !== sessionId) return;
        const source = message?.source === 'user' || message?.role === 'user' ? 'driver' : 'assistant';
        window.clearTimeout(window._handieEventDelay);
        window._handieEventDelay = window.setTimeout(() => void saveHandieVoiceEvent(source, text, message?.conversation_id), 350);
      },
      onError: error => {
        if (handieSessionId !== sessionId) return;
        diagLog('handie_voice_error', { error: String(error?.message || error).slice(0, 120) });
        setHandieState(false, 'No se pudo mantener la conexión con Livi.');
      },
      onStatusChange: status => {
        if (handieSessionId !== sessionId) return;
        if (status === 'connected') setHandieState(true, 'Livi activa');
        if (status === 'disconnected') setHandieState(false, 'Livi inactiva');
      },
      onDisconnect: (details) => {
        if (handieSessionId !== sessionId || handieUserClosing) return;
        diagLog('handie_voice_disconnected', { reconnecting: true, reason: String(details?.reason || details?.message || '').slice(0, 160) });
        handieReconnectAttempts += 1;
        if (handieReconnectAttempts > 5) {
          handieConversation = null;
          try { window.AndroidGps?.setVoiceActive?.(false); } catch (_) {}
          setHandieState(false, 'Livi no pudo conectarse. Tocá el botón para reintentar.');
          return;
        }
        // Si el corte viene con el override de velocidad, reintenta sin él.
        handieSpeedOverrideOff = true;
        setHandieState(false, 'Reconectando Livi…');
        handieConversation = null;
        handieStarting = true;
        window.clearTimeout(handieReconnectTimer);
        handieReconnectTimer = window.setTimeout(() => {
          if (handieSessionId !== sessionId || handieUserClosing) { handieStarting = false; return; }
          void startHandieConversation();
        }, 1200);
      },
    };
    try {
      handieConversation = await Conversation.startSession(token.conversation_token
        ? { conversationToken: token.conversation_token, connectionType: 'webrtc', ...handieOptions }
        : { signedUrl: token.signed_url, connectionType: 'websocket', ...handieOptions });
    } catch (error) {
      if (!token.conversation_token) throw error;
      handieConversation = await Conversation.startSession({ signedUrl: token.signed_url, connectionType: 'websocket', ...handieOptions });
    }
    setHandieState(true, 'Livi activa');
  } catch (error) {
    handieConversation = null;
    handiePermissionStream?.getTracks().forEach(track => track.stop());
    handiePermissionStream = null;
    try { window.AndroidGps?.setVoiceActive?.(false); } catch (_) {}
    setHandieState(false, error?.message || 'No se pudo iniciar Livi.');
    showNotice(error?.message || 'No se pudo iniciar Livi.');
    diagLog('handie_voice_start_failed', { error: String(error?.message || error).slice(0, 120) });
  } finally { handieStarting = false; }
}
function initComms() {
  $('passengerChatButton').onclick = async () => {
    if (!commsTripId()) return;
    const items = [...seenPassengerMessageIds];
    acknowledgePassengerMessages(commsTripId(), items);
    passengerUnreadMessageCount = 0;
    updatePassengerMessageBadge();
    $('passengerChatModal').classList.remove('hidden');
    $('passengerChatButton').setAttribute('aria-label', 'Chat con pasajero');
    await loadPassengerMessages();
  };
  $('passengerChatClose').onclick = () => closeCommsModal('passengerChatModal');
  $('passengerMessageForm').onsubmit = sendPassengerMessage;
  initPassengerVoiceControls();
  $('handieButton').onclick = () => { if (handieConversation) void endHandieConversation(); else void startHandieConversation(); };
  setHandieState(false, 'Livi inactiva');
  setInterval(() => { if (commsTripId()) void loadPassengerMessages(); }, 5000);
}

/* ── Bootstrap ──────────────────────────────────────────────── */
loadPreferences();
driverNotifications = loadDriverNotifications();
const readNotificationId = loadDriverNotificationReadId();
const readIndex = driverNotifications.findIndex(item => item.id === readNotificationId);
driverUnreadNotificationCount = readIndex >= 0 ? driverNotifications.length - readIndex - 1 : driverNotifications.length;
renderDriverNotifications();
updateDriverNotificationBadge();
installAudioGestureUnlock();
installTapSound();
initComms();
$('loginForm').onsubmit = login;
$('toggleAuth').onclick = () => setAuthMode(authMode === 'login' ? 'register' : 'login');
$('logoutBtn').onclick = logout;
$('voiceSpeed').value = String(preferences.voiceSpeed || '1');
// La velocidad de Livi se fija al abrir la conversación: si está activa, se reinicia con la nueva velocidad.
$('voiceSpeed').onchange = async e => {
  preferences.voiceSpeed = ['1','1.15','1.2'].includes(e.target.value) ? e.target.value : '1';
  savePreferences();
  if (handieConversation || handieStarting) {
    await endHandieConversation();
    await startHandieConversation();
  }
};

$('refreshAppButton').onclick = () => window.location.reload();
$('settingsButton').onclick = () => { openSettingsView('menu'); setModalOpen('settingsModal', true); };
$('driverNotificationsButton').onclick = openDriverNotifications;
$('driverNotificationsClose').onclick = () => setModalOpen('driverNotificationsModal', false);
$('driverNotificationsModal').onclick = e => { if (e.target.id === 'driverNotificationsModal') setModalOpen('driverNotificationsModal', false); };
$('historyClose').onclick = () => setModalOpen('historyModal', false);
$('historyRefresh').onclick = loadDriverHistory;
$('historyModal').onclick = e => { if (e.target.id === 'historyModal') setModalOpen('historyModal', false); };
$('settingsClose').onclick = () => { window.LivreSound?.stop('preview'); setModalOpen('settingsModal', false); };
$('settingsModal').onclick = e => { if (e.target.id === 'settingsModal') setModalOpen('settingsModal', false); };
$('tonePreview').onclick = () => { if (playNativeSound('trip_' + preferences.tone)) return; if (window.LivreSound) { window.LivreSound.play(supportedToneSource(), 1); return; } unlockAlertAudio(); beep(); };
$('arrivalTone').onchange = e => { preferences.tone = e.target.value; alertAudioUnlocked = false; alertAudioUnlockPromise = null; alertAudio = null; savePreferences(); void unlockAlertAudio(); };
$('themeSelect').onchange = e => { preferences.theme = e.target.value === 'light' ? 'light' : 'dark'; savePreferences(); loadPreferences(); };
$('tapSoundSetting').onchange = e => { preferences.tapSound = e.target.checked; savePreferences(); if (e.target.checked) playTapSound(); };
$('volumeRange').oninput = e => { preferences.volume = Number(e.target.value); if (alertAudio) alertAudio.volume = preferences.volume / 100; $('volumeValue').textContent = `${preferences.volume}%`; savePreferences(); };
$('fontScaleRange').oninput = e => { preferences.fontScale = String(Number(e.target.value)); $('fontScaleValue').textContent = `${Math.round(Number(preferences.fontScale) / 16 * 100)}%`; savePreferences(); loadPreferences(); };

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeActiveModal();
});

document.addEventListener('dblclick', e => {
  if (e.target.closest('#map, .leaflet-container')) return;
  e.preventDefault();
  e.stopPropagation();
}, { capture: true });

document.addEventListener('visibilitychange', () => {
  setNativeAppVisible(document.visibilityState === 'visible');
  if (document.visibilityState === 'visible') {
    restartGpsAfterBackground();
    startTripsPolling();
  } else {
    gpsSuspended = true;
    stopTripsPolling();
  }
});
window.addEventListener('pageshow', () => {
  restartGpsAfterBackground();
  startTripsPolling();
});
window.onNativeAppResume = () => {
  void refreshDriverToken();
  void syncOperationalStatusSilently();
  gpsSuspended = true;
  restartGpsAfterBackground();
  startTripsPolling();
};
window.addEventListener('focus', () => {
  restartGpsAfterBackground();
  if (token) {
    if ($('loginView')?.classList.contains('hidden') === false) openApp();
    startTripsPolling();
  }
});
if (token) openApp();

/* ── Recorrido guiado de primer ingreso (flechas sobre cada botón) ── */
const TOUR_STEPS = [
  { target: '#settingsButton', text: '⚙ Ajustes: acá cambiás el tono y el tema, y podés volver a ver este recorrido.' },
  { target: '#tripsHistoryButton', text: '📋 Mis viajes: acá ves los viajes que hiciste.' },
  { target: '#handieButton', text: 'Livi: tocá este botón y hablale. Te ayuda por voz.' },
  { target: '.operational-panel', text: 'Estado del conductor: tocá 🟢 Disponible para empezar a recibir viajes. Si no vas a trabajar, tocá ⚪ No disponible.' },
  { target: '#sheet', text: 'Cuando entra un viaje, tocá Aceptar viaje. Después seguí la ruta, tocá Llegué al llegar, Iniciar viaje con el pasajero y Finalizar viaje al terminar.' },
];
let tourIndex = 0;
let tourPersist = false;
let tourActive = false;

function tourVisibleSteps() {
  return TOUR_STEPS.filter(step => {
    const el = document.querySelector(step.target);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

function positionTour() {
  if (!tourActive) return;
  const steps = tourVisibleSteps();
  if (!steps.length) { closeTour(); return; }
  if (tourIndex >= steps.length) tourIndex = steps.length - 1;
  const step = steps[tourIndex];
  const el = document.querySelector(step.target);
  const r = el.getBoundingClientRect();
  const hl = $('tourHighlight');
  const pad = 6;
  hl.style.left = `${r.left - pad}px`;
  hl.style.top = `${r.top - pad}px`;
  hl.style.width = `${r.width + pad * 2}px`;
  hl.style.height = `${r.height + pad * 2}px`;

  const card = $('tourCard');
  const arrow = $('tourArrow');
  const vw = window.innerWidth, vh = window.innerHeight;
  const cardW = Math.min(300, vw - 24);
  card.style.width = `${cardW}px`;
  $('tourText').textContent = step.text;
  $('tourCount').textContent = `${tourIndex + 1} de ${steps.length}`;
  $('tourNext').textContent = tourIndex === steps.length - 1 ? 'Terminar' : 'Siguiente';

  const above = r.top > 190;
  const cx = Math.min(Math.max(r.left + r.width / 2, 24), vw - 24);
  // Flecha: encima del elemento apuntando hacia abajo, o debajo apuntando hacia arriba.
  arrow.className = `tour-arrow ${above ? 'down' : 'up'}`;
  arrow.style.left = `${cx}px`;
  arrow.style.top = above ? `${r.top - pad - 34}px` : `${r.bottom + pad + 4}px`;
  const cardLeft = Math.min(Math.max(cx - cardW / 2, 12), vw - cardW - 12);
  card.style.left = `${cardLeft}px`;
  card.style.top = above ? `${Math.max(12, r.top - pad - 34 - card.offsetHeight - 14)}px` : `${Math.min(vh - card.offsetHeight - 12, r.bottom + pad + 44)}px`;
  $('tourPrev').disabled = tourIndex === 0;
}

function startTour(persist) {
  tourIndex = 0;
  tourPersist = persist;
  tourActive = true;
  $('tourOverlay').classList.remove('hidden');
  positionTour();
}

function closeTour() {
  tourActive = false;
  $('tourOverlay').classList.add('hidden');
  if (tourPersist) {
    tourPersist = false;
    fetch(`${API}/mobility/driver/tutorial/seen`, { method: 'POST', headers: h() }).catch(() => {});
  }
}

async function maybeShowTutorial() {
  try {
    const r = await fetch(`${API}/mobility/driver/tutorial`, { headers: h() });
    if (!r.ok) return;
    const data = await r.json();
    if (!data.seen) startTour(true);
  } catch (e) { /* sin conexión: se intenta en el próximo ingreso */ }
}

$('tourNext').onclick = () => {
  if (tourIndex >= visibleCount() - 1) { closeTour(); return; }
  tourIndex += 1;
  positionTour();
};
$('tourPrev').onclick = () => {
  if (tourIndex === 0) return;
  tourIndex -= 1;
  positionTour();
};
$('tourSkip').onclick = closeTour;
$('tutorialReplay').onclick = () => {
  setModalOpen('settingsModal', false);
  startTour(false);
};
window.addEventListener('resize', positionTour);

function visibleCount() { return tourVisibleSteps().length; }


/* ── Ajustes por secciones (mismo formato que "Mi cuenta" de pasajeros) ── */
const TONE_CHOICES = [
  ['livre', 'Livre', 'Tono suave de la app (recomendado)'],
  ['car_horn', 'Bocina de auto', 'Bocina real de auto'],
  ['bus_horn', 'Bocina de colectivo', 'Bocina real de colectivo'],
  ['truck_horn', 'Bocina de camión', 'Bocina real de camión'],
];
function renderToneChoices() {
  const box = $('toneChoices');
  if (!box) return;
  box.innerHTML = TONE_CHOICES.map(([value, label, hint]) => `<div class="lv-tone${preferences.tone === value ? ' on' : ''}" role="radio" aria-checked="${preferences.tone === value}" tabindex="0" data-tone="${value}"><span class="lv-tone-dot" aria-hidden="true"></span><span class="lv-tone-text"><strong>${label}</strong><small>${hint}</small></span><button type="button" class="lv-tone-play" data-tone-play="${value}" aria-label="Escuchar ${label}">▶ Escuchar</button></div>`).join('');
}
let tonePreviewTimer = null;
function previewTone(tone) {
  if (tonePreviewTimer) clearTimeout(tonePreviewTimer);
  document.querySelectorAll('.lv-tone-play').forEach(b => b.classList.toggle('playing', b.dataset.tonePlay === tone));
  tonePreviewTimer = setTimeout(() => document.querySelectorAll('.lv-tone-play.playing').forEach(b => b.classList.remove('playing')), 2200);
  if (window.LivreSound) { window.LivreSound.play(supportedToneSource(tone), 1, 'preview'); return; }
  stopTripAlert(); unlockAlertAudio(); beep();
}
function syncSettingsControls() {
  document.querySelectorAll('#settingsModal [data-seg-for]').forEach(seg => {
    const select = $(seg.dataset.segFor);
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', select && b.dataset.value === String(select.value)));
  });
  $('settingsModal')?.classList.toggle('lv-light', preferences.theme === 'light');
  renderToneChoices();
}
function openSettingsView(view) {
  const modal = $('settingsModal');
  if (!modal) return;
  let title = 'Ajustes';
  modal.querySelectorAll('[data-set-view]').forEach(section => {
    const show = section.dataset.setView === view;
    section.hidden = !show;
    if (show) title = section.dataset.setTitle || title;
  });
  $('settingsTitle').textContent = title;
  $('settingsBack')?.classList.toggle('hidden', view === 'menu');
  modal.querySelector('.lv-set-body')?.scrollTo(0, 0);
  if (view !== 'sounds') window.LivreSound?.stop('preview');
  syncSettingsControls();
}
(function initSectionedSettings() {
  const modal = $('settingsModal');
  if (!modal) return;
  $('settingsBack').onclick = () => openSettingsView('menu');
  modal.addEventListener('click', event => {
    const go = event.target.closest('[data-set-go]');
    if (go) { openSettingsView(go.dataset.setGo); return; }
    const play = event.target.closest('[data-tone-play]');
    if (play) { event.stopPropagation(); previewTone(play.dataset.tonePlay); return; }
    const tone = event.target.closest('[data-tone]');
    if (tone) {
      $('arrivalTone').value = tone.dataset.tone;
      $('arrivalTone').dispatchEvent(new Event('change'));
      renderToneChoices();
      previewTone(tone.dataset.tone);
      return;
    }
    const seg = event.target.closest('[data-seg-for] button');
    if (seg) {
      const select = $(seg.closest('[data-seg-for]').dataset.segFor);
      if (select) { select.value = seg.dataset.value; select.dispatchEvent(new Event('change')); }
      syncSettingsControls();
    }
  });
  modal.addEventListener('keydown', event => {
    const tone = event.target.closest?.('[data-tone]');
    if (tone && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); tone.click(); }
  });
  syncSettingsControls();
})();
