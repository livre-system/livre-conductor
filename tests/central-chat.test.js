const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const chat = read('js', 'central-chat.js'), app = read('js', 'app.js'), html = read('index.html'), sw = read('sw.js');

test('el botón de mensajes abre pasajero y central, con o sin viaje', () => {
  assert.match(html, /data-chat-tab="passenger"/);
  assert.match(html, /data-chat-tab="central"/);
  assert.match(app, /\$\('passengerChatButton'\)\.onclick = \(\) => centralChat\.open\(\);/);
  assert.match(app, /void centralChat\.load\(\); \}, 5000\)/);
});

test('el módulo se carga antes que la app y queda guardado para usar sin señal', () => {
  assert.ok(html.indexOf('js/central-chat.js') < html.indexOf('js/app.js'));
  assert.match(sw, /central-chat\.js/);
});

test('un mensaje de la central suena, se ve y se dice que es de la central', () => {
  assert.match(chat, /playMessageNotification\(\)/);
  assert.match(chat, /<strong>Mensaje de la central<\/strong>/);
  assert.match(chat, /speak\(`Mensaje de la central: /);
  assert.match(chat, /<p>\$\{esc\(text\)\}<\/p>/);
});

test('Livi tiene en la app cada herramienta nueva y no mueve el viaje sin confirmación', () => {
  for (const tool of ['trip_step', 'notify_central', 'get_central_messages', 'set_availability', 'get_earnings']) assert.match(chat, new RegExp(`${tool}: async`));
  assert.match(chat, /if \(confirmed !== true\) return liviFail/);
  assert.match(app, /\.\.\.liviDriverTools/);
});

test('una consulta vieja no devuelve el viaje al paso anterior', () => {
  assert.match(app, /if \(requestVersion !== tripStatusVersion\) return true;/);
  assert.equal(app.match(/tripStatusVersion \+= 1;/g).length, 2);
});
