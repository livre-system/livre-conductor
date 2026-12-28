/* Recorrido del viaje guardado en el teléfono.
   Cada punto se anota ANTES de mandarlo y se borra recién cuando el servidor lo confirma:
   si se corta internet o se cierra la app, el recorrido no se pierde. */
function createTraceQueue(storage, now = () => Date.now()) {
  const KEY = 'livre_driver_trace_queue';
  const TRIP_KEY = 'livre_driver_trace_trip';
  const MAX_POINTS = 6000;
  const MAX_AGE_MS = 24 * 60 * 60 * 1000 - 60 * 1000;
  const inFlight = new Set();
  let sequence = 0;
  let points = [];
  try { points = JSON.parse(storage.getItem(KEY) || '[]'); } catch (_) {}
  if (!Array.isArray(points)) points = [];

  function save() {
    points = points.filter(p => now() - p.at < MAX_AGE_MS).slice(-MAX_POINTS);
    try {
      if (points.length) storage.setItem(KEY, JSON.stringify(points));
      else storage.removeItem(KEY);
    } catch (_) {} // sin lugar en el teléfono: sigue en memoria
  }
  function remove(ids) {
    const gone = new Set(ids);
    ids.forEach(id => inFlight.delete(id));
    points = points.filter(p => !gone.has(p.id));
    save();
  }
  return {
    /** Anota un punto que se está por mandar. */
    add(user, trip, lat, lng, at = now()) {
      const id = `${at}-${sequence++}-${Math.random().toString(36).slice(2, 8)}`;
      points.push({ id, user: String(user), trip: String(trip), lat, lng, at });
      inFlight.add(id);
      save();
      return id;
    },
    /** El servidor lo confirmó. */
    confirm(id) { if (id) remove([id]); },
    /** No se pudo mandar: queda para el próximo envío. */
    release(id) { inFlight.delete(id); },
    remove,
    /** Próximo lote de un mismo viaje, o null. */
    next(user, limit = 300) {
      const ready = points.filter(p => p.user === String(user) && !inFlight.has(p.id) && now() - p.at < MAX_AGE_MS);
      if (!ready.length) return null;
      const batch = ready.filter(p => p.trip === ready[0].trip).slice(0, limit);
      return { trip: ready[0].trip, ids: batch.map(p => p.id), points: batch.map(p => ({ latitude: p.lat, longitude: p.lng, age_ms: Math.max(0, Math.round(now() - p.at)) })) };
    },
    pending(user, trip) {
      return points.filter(p => p.user === String(user) && p.trip === String(trip)).map(p => [p.lat, p.lng]);
    },
    /** Igual que pending, con la hora de cada punto. */
    pendingPoints(user, trip) {
      return points.filter(p => p.user === String(user) && p.trip === String(trip)).map(p => ({ lat: p.lat, lng: p.lng, at: p.at }));
    },
    /** Viaje en curso, para seguir anotando si la app se reabre sin internet. */
    rememberTrip(user, trip) {
      try {
        if (trip) storage.setItem(TRIP_KEY, JSON.stringify({ user: String(user), trip: String(trip) }));
        else storage.removeItem(TRIP_KEY);
      } catch (_) {}
    },
    rememberedTrip(user) {
      try {
        const saved = JSON.parse(storage.getItem(TRIP_KEY) || 'null');
        return saved && saved.user === String(user) ? saved.trip : null;
      } catch (_) { return null; }
    },
  };
}
