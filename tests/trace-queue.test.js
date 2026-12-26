const { describe, it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const code = fs.readFileSync('js/trace-queue.js', 'utf8');
function setup(store = new Map(), clock = { t: 1e12 }) {
  const storage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const context = {};
  vm.runInNewContext(`${code}; globalThis.make = createTraceQueue;`, context);
  return { store, clock, open: () => context.make(storage, () => clock.t) };
}

describe('recorrido guardado en el teléfono', () => {
  it('guarda cada punto antes de mandarlo y sobrevive al cierre de la app', () => {
    const s = setup();
    const q = s.open();
    for (let i = 0; i < 5; i++) { q.add('d1', '7', -38.7 - i / 1000, -62.2); s.clock.t += 10000; }
    const batch = s.open().next('d1'); // app reabierta
    assert.equal(batch.trip, '7');
    assert.equal(batch.points.length, 5);
    assert.deepEqual(Array.from(batch.points, p => p.age_ms), [50000, 40000, 30000, 20000, 10000]);
  });

  it('no reenvía lo confirmado ni lo que está viajando', () => {
    const q = setup().open();
    const a = q.add('d1', '7', 1, 1), b = q.add('d1', '7', 2, 2);
    assert.equal(q.next('d1'), null);
    q.confirm(a); q.release(a); q.release(b);
    assert.equal(q.next('d1').points.length, 1);
    q.remove(q.next('d1').ids);
    assert.equal(q.next('d1'), null);
  });

  it('no mezcla viajes ni conductores', () => {
    const q = setup().open();
    [['d1', '7'], ['d1', '8'], ['d2', '9']].forEach(([u, t]) => q.release(q.add(u, t, 1, 1)));
    assert.equal(q.next('d1').points.length, 1);
    assert.equal(q.pending('d1', '9').length, 0);
    assert.equal(q.next('d3'), null);
    q.rememberTrip('d1', '7');
    assert.equal(q.rememberedTrip('d1'), '7');
    assert.equal(q.rememberedTrip('d2'), null);
  });

  it('sigue andando si el teléfono no tiene lugar', () => {
    const context = {};
    vm.runInNewContext(`${code}; globalThis.make = createTraceQueue;`, context);
    const fail = () => { throw Error('quota'); };
    const q = context.make({ getItem: fail, setItem: fail, removeItem: fail });
    q.release(q.add('d1', '7', 1, 1));
    assert.equal(q.next('d1').points.length, 1);
  });
});
