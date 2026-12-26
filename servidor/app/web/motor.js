/* animmusic — motor de audio: calidad según la conexión, precarga, reintentos y ecualizador.
   Se carga antes que app.js; usa $, E, audio, sub, avisar… cuando ya existen. */
'use strict';

const NIVELES = ['baja', 'media', 'alta', 'original'];
const CALIDAD = {
  auto: { n: 'Automática' }, original: { n: 'Original' },
  alta: { n: 'Alta', opus: 160, mp3: 256 }, media: { n: 'Media', opus: 112, mp3: 160 }, baja: { n: 'Ahorro', opus: 64, mp3: 96 },
};
const MIMES = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus', wav: 'audio/wav', wma: 'audio/x-ms-wma', ape: 'audio/ape', aiff: 'audio/aiff', aif: 'audio/aiff', wv: 'audio/wavpack', dsf: 'audio/dsf' };

const M = {
  kbps: Number(localStorage.getItem('am.kbps')) || 0, medido: 0, midiendo: false,
  tope: 3, topeHasta: 0,            // tras un corte no se sube de este nivel por un rato
  nivel: null, directo: true,       // directo: el navegador puede saltar a cualquier punto
  desfase: 0, pendiente: 0, buscando: null, tSalto: null,
  pre: null, preEspera: 0, urlBlob: null,
  reintentos: 0, tReintento: null, tCorte: null, sanoDesde: 0, forzar: false,
  ctx: null, pre_amp: null, filtros: [],
};
const esApple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.vendor || '').startsWith('Apple');
const formatoAhorro = () => (!esApple && audio.canPlayType('audio/ogg; codecs=opus') ? 'opus' : 'mp3');
const prefCalidad = () => { const c = localStorage.getItem('am.calidad'); return CALIDAD[c] ? c : 'auto'; };

/* ---------------------------------------------------------------- velocidad */
async function medirConexion() {
  if (M.midiendo || prefCalidad() !== 'auto' || navigator.onLine === false) return;
  M.midiendo = true;
  const corte = new AbortController();
  const limite = setTimeout(() => corte.abort(), 5000);
  const ini = performance.now(); let t0 = 0, bytes = 0;
  try {
    const lector = (await fetch('/api/velocidad?kb=192', { signal: corte.signal, cache: 'no-store' })).body.getReader();
    for (;;) { const { done, value } = await lector.read(); if (done) break; if (!t0) t0 = performance.now(); else bytes += value.length; }
  } catch { /* muy lenta o sin red: se usa lo que alcanzó a llegar */ }
  clearTimeout(limite);
  const ms = performance.now() - (t0 || ini);
  // pocos bytes tras el primer trozo = llegó casi de golpe (red local)
  const v = bytes > 20000 ? (bytes * 8) / Math.max(ms, 1) : (corte.signal.aborted ? (bytes * 8) / Math.max(ms, 1) + 1 : (192 * 8192) / Math.max(performance.now() - ini, 1));
  M.kbps = M.medido && !corte.signal.aborted ? M.kbps * 0.3 + v * 0.7 : v;
  M.medido = Date.now(); M.midiendo = false;
  localStorage.setItem('am.kbps', Math.round(M.kbps));
  const s = E.cola[E.i];   // si la canción aún no arranca y la red resultó más lenta, se pide más liviana de una vez
  if (s && M.nivel && !audio.paused && audio.readyState < 3 && pos() < 1 && !M.urlBlob && NIVELES.indexOf(nivelAuto(s)) < NIVELES.indexOf(M.nivel)) ponerFuente(s);
  mostrarCalidad();
}

function nivelAuto(s) {
  let i;
  if (!M.kbps) i = 1;
  else if (M.kbps > Math.max(s.bitRate || 1000, 320) * 2.5) i = 3;
  else if (M.kbps > 600) i = 2;
  else if (M.kbps > 260) i = 1;
  else i = 0;
  if (navigator.connection?.saveData) i = Math.min(i, 1);
  if (Date.now() < M.topeHasta) i = Math.min(i, M.tope);
  return NIVELES[i];
}

/** Dirección y nivel con que se pide una canción. */
function fuente(s) {
  const q = prefCalidad();
  let nivel = q === 'auto' ? nivelAuto(s) : q;
  const f = formatoAhorro();
  const mime = MIMES[(s.suffix || '').toLowerCase()];
  const noSuena = M.forzar || (mime && !audio.canPlayType(mime));
  // convertir algo que ya pesa eso o menos solo le quitaría calidad
  if (nivel !== 'original' && s.bitRate && s.bitRate <= CALIDAD[nivel][f] * 1.15 && !noSuena) nivel = 'original';
  if (noSuena && nivel === 'original') nivel = 'alta';
  const base = `/rest/stream.view?id=${encodeURIComponent(s.id)}`;
  if (nivel === 'original') return { url: base, nivel, directo: true };
  const real = M.forzar ? 'mp3' : f;
  return { url: `${base}&format=${real}&maxBitRate=${CALIDAD[nivel][real]}`, nivel, directo: false };
}

/* ---------------------------------------------------------------- posición y carga */
const pos = () => (M.buscando ?? (M.pendiente || M.desfase + (audio.currentTime || 0)));
const dur = () => { const s = E.cola[E.i]; return M.directo && Number.isFinite(audio.duration) ? audio.duration : (s?.duration || 0); };

function reproducir() { return audio.play().catch(() => {}); }

function ponerFuente(s, { desde = 0, play = true } = {}) {
  soltarGuardado();
  clearTimeout(M.tReintento); clearTimeout(M.tCorte); clearTimeout(M.tSalto);
  M.buscando = null;
  const vieja = M.urlBlob; M.urlBlob = null;
  if (M.pre?.id === s.id && M.pre.blob) {
    M.urlBlob = M.pre.blob; M.nivel = M.pre.nivel; M.directo = true; M.desfase = 0; M.pendiente = desde;
    M.pre = null; audio.src = M.urlBlob;
  } else {
    soltarPrecarga();
    const f = fuente(s);
    M.nivel = f.nivel; M.directo = f.directo;
    M.desfase = f.directo ? 0 : Math.floor(desde); M.pendiente = f.directo ? desde : 0;
    audio.src = f.url + (M.desfase ? `&timeOffset=${M.desfase}` : '');
  }
  if (vieja) URL.revokeObjectURL(vieja);
  if (play) reproducir();
  mostrarCalidad();
  if (Date.now() - M.medido > 180000) medirConexion();
}

function irA(t) {
  if (E.i < 0) return;
  t = Math.max(0, Math.min(t, (dur() || t) - 0.5));
  if (M.directo) { if (M.pendiente) M.pendiente = t; else audio.currentTime = t; return; }
  // el audio convertido no admite saltos: se pide de nuevo desde ese punto (sin repetir por cada movimiento)
  const sonaba = !audio.paused;
  M.buscando = t;
  clearTimeout(M.tSalto);
  M.tSalto = setTimeout(() => ponerFuente(E.cola[E.i], { desde: t, play: sonaba }), 250);
}

/* ---------------------------------------------------------------- precarga de la siguiente */
function soltarPrecarga() {
  if (!M.pre) return;
  M.pre.corte.abort();
  if (M.pre.blob) URL.revokeObjectURL(M.pre.blob);
  M.pre = null;
}
function proximaCancion() {
  if (E.repetir === 'una') return null;
  return E.cola[E.i + 1] || (E.repetir === 'todo' ? E.cola[0] : null);
}
function precargar() {
  const s = proximaCancion();
  if (M.pre && M.pre.id !== s?.id) soltarPrecarga();
  if (!s || M.pre || Date.now() < M.preEspera || s.id === E.cola[E.i]?.id) return;
  const d = dur(), b = audio.buffered;
  const fin = b.length ? M.desfase + b.end(b.length - 1) : 0;
  if (!d || (fin < d - 3 && pos() < d - 20)) return;     // primero termina de llegar la actual
  const f = fuente(s);
  if (f.directo && s.size > 60e6) return;
  const p = M.pre = { id: s.id, nivel: f.nivel, corte: new AbortController(), blob: null };
  new Image().src = portada(s.coverArt, 600);
  fetch(f.url, { signal: p.corte.signal }).then(async (r) => {
    if (!r.ok || !(r.headers.get('Content-Type') || '').startsWith('audio')) throw new Error('precarga');
    const datos = await r.blob();
    if (M.pre === p) p.blob = URL.createObjectURL(datos);
  }).catch(() => { if (M.pre === p) { M.pre = null; M.preEspera = Date.now() + 15000; } });
}

/* ---------------------------------------------------------------- pausas largas
   El navegador suelta la conexión y lo descargado al rato de pausar. Se guarda la canción completa en memoria
   para que al dar play siga al instante, aunque la red esté dormida. */
function soltarGuardado() { clearTimeout(M.tGuardar); M.guardando?.abort(); M.guardando = null; }
function guardarEnPausa() {
  soltarGuardado();
  M.tGuardar = setTimeout(async () => {
    const s = E.cola[E.i];
    if (!s || !audio.paused || M.urlBlob || M.buscando !== null || pos() < 1 || navigator.connection?.saveData) return;
    const f = fuente(s);
    if (f.directo && s.size > 60e6) return;
    const corte = M.guardando = new AbortController();
    try {
      const r = await fetch(f.url, { signal: corte.signal });
      if (!r.ok || !(r.headers.get('Content-Type') || '').startsWith('audio')) return;
      const datos = await r.blob();
      if (M.guardando !== corte || !audio.paused || E.cola[E.i] !== s) return;
      const t = pos();
      M.urlBlob = URL.createObjectURL(datos);
      M.nivel = f.nivel; M.directo = true; M.desfase = 0; M.pendiente = t;
      audio.src = M.urlBlob;
      mostrarCalidad();
    } catch { /* sin red: al dar play se pide de nuevo */ } finally { if (M.guardando === corte) M.guardando = null; }
  }, 5000);
}
/** Al retomar tras una pausa, si en unos segundos no avanza, pide la canción otra vez donde iba. */
function vigilarArranque() {
  clearTimeout(M.tVigia);
  const s = E.cola[E.i], t = pos();
  if (t < 1) return;
  M.tVigia = setTimeout(() => {
    if (!audio.paused && E.cola[E.i] === s && M.buscando === null && Math.abs(pos() - t) < 0.3) ponerFuente(s, { desde: t });
  }, 5000);
}

/* ---------------------------------------------------------------- cortes y errores */
function bajarNivel() {
  const i = NIVELES.indexOf(M.nivel);
  if (prefCalidad() !== 'auto' || i <= 0) return false;
  M.tope = i - 1; M.topeHasta = Date.now() + 180000;
  return true;
}
function corteDeRed() {
  clearTimeout(M.tCorte);
  if (audio.paused || audio.seeking) return;
  M.tCorte = setTimeout(() => {
    if (audio.paused || audio.readyState > 2 || E.i < 0) return;
    const p = pos();
    if (bajarNivel()) ponerFuente(E.cola[E.i], { desde: p });
  }, pos() < 1 ? 4000 : 2500);
}
/** Vuelve a pedir la canción donde iba. Devuelve false si ya no vale la pena insistir. */
function recuperar(sonaba) {
  if (M.reintentos >= 4 || E.i < 0) return false;
  const s = E.cola[E.i], p = pos();
  const espera = [300, 1500, 4000, 8000][M.reintentos++];
  clearTimeout(M.tReintento);
  M.tReintento = setTimeout(async () => {
    try { await sub('ping'); } catch (e) { if (e.code === 'sin_sesion') return; }
    if (E.cola[E.i] !== s) return;
    bajarNivel();
    ponerFuente(s, { desde: p, play: sonaba });
  }, espera);
  return true;
}

function iniciarMotor() {
  audio.addEventListener('loadedmetadata', () => { if (M.pendiente) { const t = M.pendiente; M.pendiente = 0; if (t < (audio.duration || 0) - 1) audio.currentTime = t; } });
  if (window.Nativa) for (const ev of ['play', 'playing', 'pause', 'seeked', 'loadedmetadata']) audio.addEventListener(ev, contarANativa);
  audio.addEventListener('waiting', corteDeRed);
  audio.addEventListener('playing', () => { clearTimeout(M.tCorte); M.sanoDesde = Date.now(); });
  audio.addEventListener('timeupdate', () => {
    if (!audio.paused && M.reintentos && Date.now() - M.sanoDesde > 15000) M.reintentos = 0;
    precargar();
  });
  audio.addEventListener('pause', guardarEnPausa);
  audio.addEventListener('play', () => { soltarGuardado(); vigilarArranque(); clearTimeout(M.tEq); if (EQ.on) activarEq(); else M.ctx?.resume(); });
  // en pausa, el ecualizador encendido seguiría gastando batería
  audio.addEventListener('pause', () => { clearTimeout(M.tEq); M.tEq = setTimeout(() => { if (audio.paused) M.ctx?.suspend(); }, 60000); });
  audio.addEventListener('ended', () => {
    const d = dur(), p = pos();
    if (d && p < d - 6 && recuperar(true)) return;       // se cortó antes de tiempo
    siguiente(true);
  });
  audio.addEventListener('error', () => {
    if (E.i < 0 || !audio.getAttribute('src')) return;
    if (audio.error?.code === 4 || audio.error?.code === 3) M.forzar = M.reintentos >= 1;
    if (!recuperar(true)) avisar('No se pudo reproducir esta canción. Revisa la conexión.', 'error');
  });
  window.addEventListener('online', () => { medirConexion(); if (audio.error) { M.reintentos = 0; recuperar(true); } });
  navigator.connection?.addEventListener?.('change', () => { M.medido = 0; medirConexion(); });
  window.addEventListener('pagehide', () => { if (E.i >= 0) guardarSesionReproduccion(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && E.i >= 0) guardarSesionReproduccion();
    if (!document.hidden && M.ctx && !audio.paused) M.ctx.resume(); });
}

/* ---------------------------------------------------------------- app de Android
   La app abre esta página en un WebView y ofrece window.Nativa; con eso muestra los controles del sistema. */
function contarANativa() {
  const s = E.cola[E.i];
  if (!window.Nativa || !s) return;
  Nativa.estado(s.title || '', s.artist || '', s.album || '', new URL(portada(s.coverArt, 512), location.href).href, !audio.paused, pos(), dur());
}
window.ordenNativa = (accion, valor) => {
  if (accion === 'play') { if (audio.paused) alternar(); }
  else if (accion === 'pausa') audio.pause();
  else if (accion === 'siguiente') siguiente();
  else if (accion === 'anterior') anterior();
  else if (accion === 'saltar') irA(valor);
};

function textoCalidad() {
  if (!M.nivel || E.i < 0) return '';
  const s = E.cola[E.i];
  if (M.nivel === 'original') return `Original${s.bitRate ? `, ${s.bitRate} kbps` : ''}`;
  return `${CALIDAD[M.nivel].n}, ${CALIDAD[M.nivel][M.forzar ? 'mp3' : formatoAhorro()]} kbps`;
}
function mostrarCalidad() {
  document.querySelectorAll('.js-calidad').forEach((x) => { x.textContent = textoCalidad(); });
}

/* ---------------------------------------------------------------- ecualizador */
const BANDAS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const AJUSTES_EQ = {
  plano: ['Plano', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  graves: ['Más graves', [6, 5, 4, 2, 0, 0, 0, 0, 0, 0]],
  voz: ['Voz clara', [-3, -2, -1, 1, 3, 4, 4, 3, 1, 0]],
  reggaeton: ['Reguetón', [6, 5, 3, 0, -1, 0, 1, 2, 3, 3]],
  regional: ['Regional', [2, 2, 1, 1, 2, 3, 3, 3, 2, 2]],
  rock: ['Rock', [4, 3, 2, 0, -1, 0, 2, 3, 4, 4]],
  electronica: ['Electrónica', [5, 4, 2, 0, -2, 0, 1, 2, 4, 5]],
  suave: ['Noche', [-3, -2, 0, 1, 1, 0, -1, -2, -3, -4]],
};
const EQ = (() => {
  const base = { on: false, k: 'plano', g: AJUSTES_EQ.plano[1].slice(), propio: null };
  try {
    const d = JSON.parse(localStorage.getItem('am.eq') || '{}');
    const ok = (g) => Array.isArray(g) && g.length === 10 && g.every(Number.isFinite);
    return { on: !!d.on, k: d.k || 'plano', g: ok(d.g) ? d.g : base.g, propio: ok(d.propio) ? d.propio : null };
  } catch { return base; }
})();
function guardarEq() { localStorage.setItem('am.eq', JSON.stringify(EQ)); }

/** Conecta el audio al ecualizador. Solo se crea si se usa: en iPhone puede cortar el sonido con la pantalla bloqueada. */
function activarEq() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!M.ctx) {
    M.ctx = new AC({ latencyHint: 'playback' });
    M.pre_amp = M.ctx.createGain();
    M.filtros = BANDAS.map((f, i) => {
      const n = M.ctx.createBiquadFilter();
      n.type = i === 0 ? 'lowshelf' : i === 9 ? 'highshelf' : 'peaking';
      n.frequency.value = f; n.Q.value = 1.4; n.gain.value = 0;
      return n;
    });
    const cadena = [M.ctx.createMediaElementSource(audio), M.pre_amp, ...M.filtros, M.ctx.destination];
    cadena.reduce((a, b) => { a.connect(b); return b; });
  }
  if (!audio.paused) M.ctx.resume();
  aplicarEq();
}
function aplicarEq() {
  if (!M.ctx) return;
  const t = M.ctx.currentTime, g = EQ.on ? EQ.g : AJUSTES_EQ.plano[1];
  M.filtros.forEach((n, i) => n.gain.setTargetAtTime(g[i], t, 0.03));
  M.pre_amp.gain.setTargetAtTime(10 ** (-Math.max(0, ...g) / 20), t, 0.03);   // deja margen para que no distorsione
}
function cambiarEq(on) { EQ.on = on; guardarEq(); if (on) activarEq(); else aplicarEq(); }

function mostrarEcualizador() {
  const nombre = (f) => (f >= 1000 ? `${f / 1000}k` : f);
  const op = (k, n) => `<button data-eq="${k}" aria-pressed="${EQ.k === k}">${n}</button>`;
  abrirHoja(`<h2 id="hoja-titulo">Ecualizador</h2>
    <label class="interruptor"><input type="checkbox" id="eq-on" ${EQ.on ? 'checked' : ''}><span>Usar ecualizador</span></label>
    <div class="eq-ajustes" role="group" aria-label="Preajustes">${Object.entries(AJUSTES_EQ).map(([k, [n]]) => op(k, n)).join('')}${op('propio', 'El mío')}</div>
    <div class="eq-bandas">${BANDAS.map((f, i) => `<label><output>${EQ.g[i]}</output><span class="eq-riel"><input type="range" min="-12" max="12" step="1" value="${EQ.g[i]}" data-banda="${i}" aria-label="${f} Hz"></span><span>${nombre(f)}</span></label>`).join('')}</div>
    <p class="ayuda">Mueve una banda y se guarda como «El mío» en este dispositivo.${esApple ? ' En iPhone, el ecualizador puede detener la música al bloquear la pantalla.' : ''}</p>`, { ancha: true });
  const caja = $('#hoja-contenido');
  const pintar = () => {
    $('#eq-on').checked = EQ.on;
    caja.querySelectorAll('[data-eq]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.eq === EQ.k));
    caja.querySelectorAll('[data-banda]').forEach((r) => { const v = EQ.g[r.dataset.banda]; r.value = v; r.style.setProperty('--p', `${((v + 12) / 24) * 100}%`); r.closest('label').querySelector('output').textContent = v > 0 ? `+${v}` : v; });
  };
  pintar();
  $('#eq-on').addEventListener('change', (ev) => cambiarEq(ev.target.checked));
  $('.eq-ajustes').addEventListener('click', (ev) => {
    const k = ev.target.dataset.eq; if (!k) return;
    EQ.k = k; EQ.g = (k === 'propio' ? EQ.propio || EQ.g : AJUSTES_EQ[k][1]).slice();
    cambiarEq(true); pintar();
  });
  $('.eq-bandas').addEventListener('input', (ev) => {
    EQ.g[ev.target.dataset.banda] = Number(ev.target.value);
    EQ.k = 'propio'; EQ.propio = EQ.g.slice();
    cambiarEq(true); pintar();
  });
}
