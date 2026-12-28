const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const code = fs.readFileSync(path.join(__dirname, '../js/street-trip.js'), 'utf8');
const { streetPendingKm, streetTotal } = new Function(`${code}; return { streetPendingKm, streetTotal };`)();

const M = 1 / 111195;
const at = (s, m) => ({ lat: -38.72 + m * M, lng: -62.27, at: s * 1000 });

test('suma lo recorrido sin internet', () => {
  const points = Array.from({ length: 100 }, (_, i) => at((i + 1) * 2, (i + 1) * 20));
  assert.ok(Math.abs(streetPendingKm(at(0, 0), points) - 2) < 0.05);
});

test('detenido no suma y un salto del GPS se ignora', () => {
  const quiet = Array.from({ length: 200 }, (_, i) => at(i + 1, (i % 5) * 4));
  assert.equal(streetPendingKm(at(0, 0), quiet), 0);
  assert.equal(streetPendingKm(at(0, 0), [at(2, 900), at(4, 10)]), 0);
});

test('lo que el servidor ya contó no se suma dos veces', () => {
  const meter = { km: 3, price_per_km: 1610, fixed_cost: 2153, latitude: -38.72, longitude: -62.27, age_ms: 0 };
  assert.deepEqual(streetTotal(meter, 100000, [at(40, 500), at(90, 900)]), { km: 3, fare: 6983 });
  assert.equal(streetTotal(meter, 100000, [at(150, 1000)]).km, 4);
});
