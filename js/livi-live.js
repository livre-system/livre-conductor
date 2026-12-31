// Livi por voz con OpenAI (GPT-Live) sobre WebRTC.
// Mismo archivo en panel, conductor y pasajeros: tiene la forma de la conversación anterior
// (startSession, endSession, sendContextualUpdate), así cada app conserva sus herramientas.
const CONNECT_MS = 12000;
const TURN_MS = 1200;
const MAX_CONTEXT = 1400;

export async function startSession({ connect, clientTools = {}, idleCloseMs = 0, firstCloseMs = 0, onConnect, onFirstSpeech, onDisconnect, onError, onMessage, onModeChange, onStatusChange }) {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const peer = new RTCPeerConnection();
  const speaker = document.createElement('audio');
  speaker.autoplay = true;
  speaker.setAttribute('playsinline', '');
  speaker.hidden = true;
  document.body.appendChild(speaker);
  const channel = peer.createDataChannel('oai-events');
  let ready = false, closed = false, greeting = '', mode = 'listening';
  let idleTimer = 0, dropTimer = 0, spoken = false;
  const turn = { source: '', text: '', timer: 0 };

  const send = event => { if (channel.readyState === 'open') channel.send(JSON.stringify(event)); };
  const flush = () => {
    clearTimeout(turn.timer);
    const message = turn.text.trim();
    const source = turn.source;
    turn.text = '';
    if (message) onMessage?.({ source, message });
  };
  const setMode = next => { if (mode !== next) { mode = next; onModeChange?.({ mode }); } };
  const alive = () => {
    clearTimeout(idleTimer);
    // firstCloseMs: espera más corta mientras la persona todavía no habló.
    const wait = (!spoken && firstCloseMs) || idleCloseMs;
    if (wait) idleTimer = setTimeout(() => finish({ reason: 'silencio' }), wait);
  };
  const heard = (source, delta) => {
    if (!delta) return;
    if (source === 'user' && !spoken) { spoken = true; onFirstSpeech?.(); }
    alive();
    if (turn.source !== source) { flush(); turn.source = source; }
    turn.text += delta;
    setMode(source === 'ai' ? 'speaking' : 'listening');
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => { flush(); setMode('listening'); }, TURN_MS);
  };
  const release = () => {
    clearTimeout(idleTimer);
    clearTimeout(dropTimer);
    mic.getTracks().forEach(track => track.stop());
    try { channel.close(); } catch (_) {}
    try { peer.close(); } catch (_) {}
    speaker.srcObject = null;
    speaker.remove();
  };
  function finish(details, silent = false) {
    if (closed) return;
    flush();
    send({ type: 'session.close' });
    closed = true;
    // Un instante para que salga el aviso de cierre antes de cortar.
    setTimeout(release, 150);
    onStatusChange?.('disconnected');
    if (!silent) onDisconnect?.(details);
  }
  async function runTool(item) {
    let output;
    try {
      const tool = Object.hasOwn(clientTools, item.name) ? clientTools[item.name] : null;
      const result = tool ? await tool(JSON.parse(item.arguments || '{}')) : 'Esa acción no está disponible en esta pantalla.';
      output = typeof result === 'string' ? result : JSON.stringify(result ?? 'Listo.');
    } catch (error) {
      output = 'No se pudo completar: ' + (error?.message || 'error');
    }
    if (closed) return;
    alive();
    send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: item.call_id, output: output.slice(0, 6000) } });
    send({ type: 'response.create' });
  }

  const conversation = {
    endSession: async () => finish({ reason: 'user' }, true),
    // speak: además de saberlo, Livi se lo cuenta a la persona.
    sendContextualUpdate: (text, { speak = false } = {}) => {
      if (closed || channel.readyState !== 'open') throw new Error('Livi no está conectada');
      send({ type: speak ? 'session.commentary.append' : 'session.instructions.append', delegation_id: null, content: String(text).slice(0, MAX_CONTEXT) });
    },
  };

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Livi tardó demasiado en conectar')), CONNECT_MS);
      const fail = error => { clearTimeout(timer); reject(error); };
      peer.ontrack = event => { speaker.srcObject = event.streams[0] || new MediaStream([event.track]); speaker.play?.().catch(() => {
        // El navegador no deja sonar sin un toque: suena con el primero.
        document.addEventListener('pointerdown', () => { if (!closed) speaker.play().catch(() => {}); }, { once: true, capture: true });
      }); };
      peer.onconnectionstatechange = () => {
        clearTimeout(dropTimer);
        if (peer.connectionState === 'failed') {
          if (ready) finish({ reason: 'error', message: 'se perdió la conexión' }); else fail(new Error('No se pudo conectar el audio de Livi'));
        } else if (peer.connectionState === 'disconnected' && ready) {
          // Un corte corto de señal se recupera solo.
          dropTimer = setTimeout(() => finish({ reason: 'error', message: 'se perdió la conexión' }), 8000);
        }
      };
      channel.onclose = () => { if (ready) finish({ reason: 'error', message: 'se cerró la conexión' }); else fail(new Error('Livi cerró la conexión')); };
      channel.onmessage = event => {
        let data;
        try { data = JSON.parse(event.data); } catch (_) { return; }
        if (data.type === 'session.started') { ready = true; clearTimeout(timer); resolve(); }
        else if (data.type === 'session.output_transcript.delta') heard('ai', data.delta);
        else if (data.type === 'session.input_transcript.delta') heard('user', data.delta);
        else if (data.type === 'session.delegation.created') alive();
        else if (data.type === 'response.event') {
          const item = data.event?.type === 'response.output_item.done' ? data.event.item : null;
          if (item?.type === 'function_call') void runTool(item);
        } else if (data.type === 'session.closed') finish({ reason: data.reason || 'agent' });
        else if (data.type === 'error') {
          console.error('Livi:', data.error?.code || '', data.error?.message || '');
          if (!ready) fail(new Error('Livi no pudo iniciar'));
        }
      };
      (async () => {
        mic.getTracks().forEach(track => peer.addTrack(track, mic));
        await peer.setLocalDescription(await peer.createOffer());
        const answer = await connect(peer.localDescription.sdp);
        greeting = answer.greeting || '';
        await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      })().catch(fail);
    });
  } catch (error) {
    closed = true;
    release();
    throw error;
  }
  if (greeting) send({ type: 'session.commentary.append', delegation_id: null, content: greeting });
  alive();
  onStatusChange?.('connected');
  onConnect?.();
  return conversation;
}

// Abre la voz de OpenAI pidiéndole la sesión a Livre Cloud. Devuelve null si no se pudo:
// la app sigue entonces con la voz anterior.
export async function tryLive({ url, headers = {}, body = {}, ...options }) {
  try {
    return await startSession({
      ...options,
      connect: async sdp => {
        const response = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ ...body, sdp }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.sdp) throw new Error(data.detail || `HTTP ${response.status}`);
        return data;
      },
    });
  } catch (error) {
    if (error?.name === 'NotAllowedError' || error?.name === 'NotFoundError') throw error;
    console.info('Livi: se usa la voz anterior.', error?.message || error);
    return null;
  }
}
