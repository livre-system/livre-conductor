/* Mensajes con la central y lo que Livi puede hacer por el chofer.
   Se carga antes de app.js: usa sus funciones recién cuando se llaman. */

const centralChat = {
  tab: 'passenger',
  items: [],
  unread: 0,
  driver: '',
  loading: false,
  drafts: { passenger: '', central: '' },
  ANNOUNCED_KEY: 'livre_driver_central_announced',

  isOpen(tab) { return !$('passengerChatModal')?.classList.contains('hidden') && this.tab === tab; },
  lastId() { return this.items.length ? Number(this.items[this.items.length - 1].id) : 0; },

  async load() {
    if (!token || DEMO || this.loading) return;
    const driver = currentDriverUserId;
    if (this.driver !== driver) { this.driver = driver; this.items = []; this.unread = 0; }
    this.loading = true;
    try {
      const response = await fetch(`${API}/mobility/driver/central/messages?after=${this.lastId()}`, { headers: h(), cache: 'no-store' });
      if (!response.ok || driver !== currentDriverUserId) return;
      this.add(await response.json());
    } catch (_) { /* sin señal: se reintenta solo */ } finally { this.loading = false; }
  },

  add(messages) {
    const last = this.lastId();
    const fresh = messages.filter(item => Number(item.id) > last);
    if (!fresh.length) return;
    this.items = [...this.items, ...fresh].slice(-200);
    renderCommsMessages('centralMessages', this.items);
    const received = fresh.filter(item => item.sender_role === 'central' && !item.read_at);
    if (!received.length) return;
    if (this.isOpen('central') && document.visibilityState === 'visible') void this.markRead();
    else this.unread += received.length;
    updatePassengerMessageBadge();
    this.announce(received);
  },

  // Cada mensaje se avisa una sola vez, aunque se recargue la app.
  announce(received) {
    let announced = 0;
    try { announced = Number(localStorage.getItem(this.ANNOUNCED_KEY)) || 0; } catch (_) {}
    const pending = received.filter(item => Number(item.id) > announced);
    if (!pending.length) return;
    // Con la app detrás, la APK muestra la notificación: acá se avisa recién al volver.
    if (document.visibilityState !== 'visible' && typeof window.AndroidGps?.centralAnnounced === 'function') return;
    try { window.AndroidGps?.centralAnnounced?.(String(pending[pending.length - 1].id)); } catch (_) {}
    try { localStorage.setItem(this.ANNOUNCED_KEY, String(pending[pending.length - 1].id)); } catch (_) {}
    const text = pending.map(item => item.body).join(' / ');
    void playMessageNotification();
    if (document.visibilityState === 'visible' && navigator.vibrate) navigator.vibrate([120, 80, 120]);
    addDriverNotification('Mensaje de la central', text, false);
    if (!this.isOpen('central')) this.popup(text);
    if (handieConversation) {
      try { handieConversation.sendContextualUpdate(`Mensaje nuevo de la central: ${text}. Decile al conductor que es de la central, leéselo y preguntale si quiere contestar.`, { speak: true }); } catch (_) {}
    } else if (passengerSpeakEnabled() && !passengerRecognition) speak(`Mensaje de la central: ${text}`);
  },

  /** Al volver a la app: lo que llegó mientras estaba detrás y sigue sin leer. */
  announceMissed() {
    if (document.visibilityState !== 'visible') return;
    const missed = this.items.filter(item => item.sender_role === 'central' && !item.read_at);
    if (missed.length && !this.isOpen('central')) this.announce(missed);
  },

  popup(text) {
    document.getElementById('centralPopup')?.remove();
    const popup = document.createElement('div');
    popup.id = 'centralPopup';
    popup.className = 'central-popup';
    popup.setAttribute('role', 'alertdialog');
    popup.setAttribute('aria-label', 'Mensaje de la central');
    popup.innerHTML = `<strong>Mensaje de la central</strong><p>${esc(text)}</p><div><button type="button" data-reply>Responder</button><button type="button" data-close>Cerrar</button></div>`;
    popup.querySelector('[data-close]').onclick = () => popup.remove();
    popup.querySelector('[data-reply]').onclick = () => this.open('central');
    document.body.appendChild(popup);
  },

  open(tab) {
    document.getElementById('centralPopup')?.remove();
    const wanted = tab || (this.unread && !passengerUnreadMessageCount ? 'central' : commsTripId() ? 'passenger' : 'central');
    $('passengerChatModal').classList.remove('hidden');
    this.show(wanted);
  },

  show(tab) {
    const input = $('passengerMessageInput');
    if (tab !== this.tab) { this.drafts[this.tab] = input.value; input.value = this.drafts[tab]; }
    this.tab = tab;
    $('passengerChatNotice').textContent = '';
    $('passengerMessages').hidden = tab !== 'passenger';
    $('centralMessages').hidden = tab !== 'central';
    const closed = tab === 'passenger' && !commsTripId();
    input.placeholder = tab === 'central' ? 'Escribí a la central…' : 'Escribí al pasajero…';
    $('passengerMessageForm').hidden = closed;
    if (tab === 'central') {
      renderCommsMessages('centralMessages', this.items);
      void this.markRead();
      void this.load();
    } else if (closed) {
      $('passengerMessages').innerHTML = '<p class="comms-notice">El chat con el pasajero se abre cuando tenés un viaje.</p>';
    } else {
      acknowledgePassengerMessages(commsTripId(), [...seenPassengerMessageIds]);
      passengerUnreadMessageCount = 0;
      void loadPassengerMessages();
    }
    updatePassengerMessageBadge();
  },

  paintTabs() {
    const count = { passenger: passengerUnreadMessageCount, central: this.unread };
    document.querySelectorAll('[data-chat-tab]').forEach(button => {
      const tab = button.dataset.chatTab;
      button.setAttribute('aria-selected', String(tab === this.tab));
      const badge = button.querySelector('b');
      badge.hidden = !count[tab];
      badge.textContent = count[tab] || '';
    });
  },

  async markRead() {
    this.unread = 0;
    updatePassengerMessageBadge();
    const upTo = this.lastId();
    if (!upTo || !this.items.some(item => item.sender_role === 'central' && !item.read_at)) return;
    try {
      const response = await fetch(`${API}/mobility/driver/central/read`, { method: 'POST', headers: h(), body: JSON.stringify({ up_to: upTo }) });
      if (response.ok) this.items = this.items.map(item => Number(item.id) <= upTo && !item.read_at ? { ...item, read_at: new Date().toISOString() } : item);
    } catch (_) { /* queda sin leer y se marca la próxima vez */ }
  },

  async send(body, { urgent = false, viaLivi = false } = {}) {
    const response = await requestMessageWithRetry(`${API}/mobility/driver/central/messages`, {
      method: 'POST', headers: h(), body: JSON.stringify({ body, urgent, via_livi: viaLivi, client_message_id: newClientMessageId() }),
    });
    if (!response.ok) throw Error('No se pudo enviar');
    await this.load();
  },

  async sendFromForm() {
    const input = $('passengerMessageInput');
    const body = input.value.trim();
    if (!body || DEMO) return;
    input.disabled = true;
    try {
      await this.send(body);
      input.value = '';
      $('passengerChatNotice').textContent = '';
    } catch (_) { $('passengerChatNotice').textContent = 'No se pudo enviar el mensaje. Probá de nuevo.'; }
    finally { input.disabled = false; input.focus(); }
  },
};

document.querySelectorAll('[data-chat-tab]').forEach(button => { button.onclick = () => centralChat.show(button.dataset.chatTab); });

/* ── Lo que Livi puede hacer en la app del chofer ─────────────── */
const argentinaDay = (daysAgo = 0) => new Date(Date.now() - daysAgo * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const liviFail = message => ({ success: false, message });

async function liviTripStep(step) {
  const trip = step === 'accept' ? selected : handieOpenTrip();
  if (step === 'accept') {
    if (!trip || !['searching', 'scheduled'].includes(String(trip.status))) return liviFail('No hay ningún viaje para aceptar.');
    const id = String(trip.id);
    // La ruta y el GPS siguen cargando solos: Livi contesta apenas el viaje quedó tomado.
    await Promise.race([acceptTrip(), new Promise(resolve => {
      const check = setInterval(() => { if (selected && String(selected.id) === id && selected.status === 'assigned') { clearInterval(check); resolve(); } }, 200);
      setTimeout(() => { clearInterval(check); resolve(); }, 15000);
    })]);
    return selected && String(selected.id) === id && selected.status === 'assigned'
      ? { success: true, message: 'Viaje aceptado.', trip: handieTripInfo(selected) }
      : liviFail('No se pudo aceptar: puede que otro conductor lo haya tomado antes.');
  }
  if (!trip) return liviFail('No hay un viaje abierto.');
  const needs = { arrived: 'assigned', start: 'arriving', finish: 'in_progress' }[step];
  if (!needs) return liviFail('Paso desconocido.');
  if (trip.status !== needs) return liviFail(`Ahora no se puede: el viaje está ${handieTripInfo(trip).status_text}.`);
  if (step === 'arrived' && trip.scheduled_at && !enRouteTripIds.has(String(trip.id))) return liviFail('Es un viaje programado: primero tiene que tocar "Salir hacia el origen".');
  const id = String(trip.id);
  if (!selected || String(selected.id) !== id) { selected = trip; render(); }
  const info = handieTripInfo(trip);
  if (trip.is_street) {
    lastStreetTotal = null;
    await finishStreetTrip();
    return lastStreetTotal
      ? { success: true, message: 'Viaje finalizado.', charge: Math.round(Number(lastStreetTotal.driver_fare ?? lastStreetTotal.fare) || 0), payment: 'efectivo al conductor' }
      : liviFail('No se pudo finalizar. Que toque "Finalizar viaje" en la pantalla.');
  }
  await nextStatus();
  const now = selected && String(selected.id) === id ? selected.status : null;
  if (step === 'finish') return now === null || now === 'completed' ? { success: true, message: 'Viaje finalizado.', charge: info.fare, payment: info.payment } : liviFail('No se pudo finalizar el viaje.');
  return now === { arrived: 'arriving', start: 'in_progress' }[step]
    ? { success: true, message: step === 'arrived' ? 'Listo, el pasajero ya sabe que llegó.' : 'Viaje empezado.', destination: info.destination }
    : liviFail('No se pudo actualizar el viaje.');
}

const liviDriverTools = {
  trip_step: async ({ step, confirmed } = {}) => {
    if (confirmed !== true) return liviFail('Falta que el conductor confirme.');
    liviActing = true;
    try { return await liviTripStep(String(step || '')); } finally { setTimeout(() => { liviActing = false; }, 1500); }
  },
  notify_central: async ({ message, urgent } = {}) => {
    const body = String(message || '').trim().slice(0, 1000);
    if (!body) return liviFail('Falta qué avisarle a la central.');
    try {
      await centralChat.send(body, { urgent: urgent === true, viaLivi: true });
      return { success: true, message: `La central recibió: "${body}". Si contesta, le llega acá.` };
    } catch (_) { return liviFail('No se pudo avisar a la central.'); }
  },
  get_central_messages: async () => {
    await centralChat.load();
    const messages = centralChat.items.slice(-10).map(item => ({ de: item.sender_role === 'central' ? 'la central' : 'el conductor', texto: item.body, hora: commsMessageTime(item.created_at), nuevo: item.sender_role === 'central' && !item.read_at }));
    void centralChat.markRead();
    return messages.length ? { messages } : { messages: [], message: 'No hay mensajes con la central.' };
  },
  set_availability: async ({ status } = {}) => {
    if (!OPERATIONAL_STATUS_LABELS[status]) return liviFail('Estado no válido.');
    const changed = await changeOperationalStatus(status);
    return changed ? { success: true, message: `Quedó ${OPERATIONAL_STATUS_LABELS[status].replace(/^\S+\s/, '').toLowerCase()}.` } : liviFail('No se pudo cambiar el estado.');
  },
  get_earnings: async ({ period } = {}) => {
    const [from, to] = period === 'week' ? [argentinaDay(6), argentinaDay()] : period === 'yesterday' ? [argentinaDay(1), argentinaDay(1)] : [argentinaDay(), argentinaDay()];
    const response = await fetch(`${API}/mobility/driver/history?date_from=${from}&date_to=${to}`, { headers: h(), cache: 'no-store' });
    if (!response.ok) return liviFail('No se pudo consultar el historial.');
    const totals = historyTotals(await response.json());
    return { success: true, desde: from, hasta: to, viajes: totals.trips, facturado: totals.billed, para_el_conductor: totals.driver, comision: totals.commission };
  },
};
