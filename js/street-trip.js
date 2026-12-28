/* Viaje de la calle: cuánto sumar en el teléfono por los puntos que todavía no llegaron al servidor.
   Mismo criterio que app/mobility/street_trips.py en livre-cloud. */
function streetMeters(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Kilómetros recorridos desde `start` ({lat, lng, at}) por los puntos pendientes. */
function streetPendingKm(start, points) {
  let last = start;
  let total = 0;
  let rejected = 0;
  [...points].sort((a, b) => a.at - b.at).forEach(point => {
    if (point.at <= start.at) return;
    const distance = streetMeters(last, point);
    const elapsed = (point.at - last.at) / 1000;
    if (distance < (elapsed > 15 ? 60 : 30)) return;
    if (distance > 45 * Math.max(elapsed, 1) + 20 && rejected < 3) { rejected += 1; return; }
    rejected = 0;
    total += distance;
    last = point;
  });
  return total / 1000;
}

/** Contador que ve el conductor: lo del servidor más lo pendiente en el teléfono. */
function streetTotal(meter, meterAt, points) {
  const base = Number(meter?.km) || 0;
  const start = { lat: Number(meter?.latitude), lng: Number(meter?.longitude), at: meterAt - (Number(meter?.age_ms) || 0) };
  const extra = meter?.latitude != null && meter?.longitude != null ? streetPendingKm(start, points) : 0;
  const km = Math.round((base + extra) * 100) / 100;
  return { km, fare: Math.floor(km * (Number(meter?.price_per_km) || 0) + (Number(meter?.fixed_cost) || 0) + 0.5) };
}
