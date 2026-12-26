/* animmusic — interfaz
   Sin librerias: vistas con plantillas, delegacion de eventos y un solo <audio>. */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tiempo = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const portada = (id, t = 300) => (id ? `/rest/getCoverArt.view?id=${encodeURIComponent(id)}&size=${t}` : '/icon.svg');
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;

const ICONOS = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" class="relleno"/></svg>',
  pausa: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" class="relleno"/></svg>',
  mas: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  cola: '<svg viewBox="0 0 24 24"><path d="M4 6h12M4 11h12M4 16h7M17 14v6l4-3z"/></svg>',
  yt: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="4"/><path d="m10.5 9.5 4 2.5-4 2.5z" class="relleno"/></svg>',
  guardar: '<svg viewBox="0 0 24 24"><path d="M4 6h11M4 11h11M4 16h7M18 13v8M14 17h8"/></svg>',
  azar: '<svg viewBox="0 0 24 24"><path d="M3 7h3.5c3 0 4.5 10 8 10H21M3 17h3.5c1.3 0 2.3-1.8 3.2-4M14.3 11c.9-2.2 1.9-4 3.2-4H21M18 4l3 3-3 3M18 14l3 3-3 3"/></svg>',
  corazon: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  abajo: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  ant: '<svg viewBox="0 0 24 24"><path d="M6 5v14"/><path d="M19 5 9 12l10 7z" class="relleno"/></svg>',
  sig: '<svg viewBox="0 0 24 24"><path d="M18 5v14"/><path d="M5 5l10 7-10 7z" class="relleno"/></svg>',
  repetir: '<svg viewBox="0 0 24 24"><path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3M20 13v2a3 3 0 0 1-3 3H5l3 3"/></svg>',
  repetirUna: '<svg viewBox="0 0 24 24"><path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3M20 13v2a3 3 0 0 1-3 3H5l3 3"/><path d="M12 10.5v4" stroke-width="2.2"/></svg>',
  buscar: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
  eq: '<svg viewBox="0 0 24 24"><path d="M6 4v6M6 14v6M12 4v9M12 17v3M18 4v3M18 11v9M4 12h4M10 15h4M16 9h4"/></svg>',
  lista: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
};

/* ------------------------------------------------------------------ estado */
const E = {
  me: null,
  cola: [], i: -1, original: [],
  aleatorio: false, repetir: 'no',          // no | todo | una
  registrado: false,                         // scrobble enviado
  favoritas: new Set(),
  similares: new Map(),                      // id cancion -> items
  ytPlaylists: null,
  colorPortada: null,
  ultimaBusqueda: '',
  vistaToken: 0,
};
const LISTAS = new Map(); let secuencia = 0;
const registrar = (arr) => { const k = 'l' + (++secuencia); LISTAS.set(k, arr); if (LISTAS.size > 400) LISTAS.delete(LISTAS.keys().next().value); return k; };
const audio = $('#audio');

/* ------------------------------------------------------------------ red */
class ErrorApi extends Error { constructor(m, code, status) { super(m); this.code = code; this.status = status; } }

async function api(ruta, { method = 'GET', body } = {}) {
  const r = await fetch(ruta, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let d = {};
  try { d = await r.json(); } catch { /* vacio */ }
  if (r.status === 401 && d.code === 'sin_sesion') { mostrarEntrar(); throw new ErrorApi('Inicia sesión', 'sin_sesion', 401); }
  if (!r.ok) throw new ErrorApi(d.error || `Error ${r.status}`, d.code, r.status);
  return d;
}

async function sub(metodo, params = {}) {
  const q = new URLSearchParams({ f: 'json' });
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) q.append(k, v);
  const r = await fetch(`/rest/${metodo}.view?${q}`, { credentials: 'same-origin' });
  if (r.status === 401) { mostrarEntrar(); throw new ErrorApi('Inicia sesión', 'sin_sesion', 401); }
  const d = await r.json();
  const s = d['subsonic-response'] || {};
  if (s.status !== 'ok') throw new ErrorApi(s.error?.message || 'Navidrome respondió con un error', 'navidrome');
  return s;
}

/* ------------------------------------------------------------------ avisos y hojas */
function avisar(texto, tipo = '') {
  const el = document.createElement('div');
  el.className = 'aviso' + (tipo === 'error' ? ' error-aviso' : '');
  el.textContent = texto;
  $('#avisos').append(el);
  setTimeout(() => el.remove(), tipo === 'error' ? 6000 : 3800);
}

function errorAviso(e) {
  if (e?.code === 'sin_sesion') return;
  if (e?.code === 'youtube_desconectado' || e?.code === 'youtube_sin_llave') {
    avisar(e.message, 'error');
    return;
  }
  avisar(e?.message || 'Algo salió mal', 'error');
}

let alCerrarHoja = null;
function abrirHoja(html, { ancha = false, alCerrar = null } = {}) {
  if (alCerrarHoja) { const f = alCerrarHoja; alCerrarHoja = null; f(); }
  $('#hoja-contenido').innerHTML = html;
  $('.hoja-caja').classList.toggle('ancha', ancha);
  $('#hoja').hidden = false;
  alCerrarHoja = alCerrar;
  setTimeout(() => ($('#hoja-contenido [autofocus]') || $('.hoja .cerrar')).focus(), 30);
}
function cerrarHoja() {
  $('#hoja').hidden = true;
  $('#hoja-contenido').innerHTML = '';
  if (alCerrarHoja) { const f = alCerrarHoja; alCerrarHoja = null; f(); }
}
$('#hoja').addEventListener('click', (ev) => { if (ev.target.closest('[data-cerrar]')) cerrarHoja(); });
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { if (!$('#hoja').hidden) cerrarHoja(); else cerrarPantallaCompleta(); }
  if (ev.key === ' ' && !ev.target.closest('input, textarea, button, select, a') && E.i >= 0) { ev.preventDefault(); alternar(); }
});

/* ------------------------------------------------------------------ apariencia */
const ACENTOS = [
  { k: 'orquidea', n: 'Orquídea', c: '#b48cff' },
  { k: 'ambar', n: 'Ámbar', c: '#f2a93b' },
  { k: 'marea', n: 'Marea', c: '#2ec4b6' },
  { k: 'granada', n: 'Granada', c: '#f25c78' },
  { k: 'lima', n: 'Lima', c: '#9bd45a' },
  { k: 'cielo', n: 'Cielo', c: '#5aa9f2' },
];
const pref = {
  get tema() { return localStorage.getItem('am.tema') || 'sistema'; },
  set tema(v) { localStorage.setItem('am.tema', v); },
  get vinilo() { return localStorage.getItem('am.vinilo') !== 'no'; },
  set vinilo(v) { localStorage.setItem('am.vinilo', v ? 'si' : 'no'); },
  get acento() { return localStorage.getItem('am.acento') || 'orquidea'; },
  set acento(v) { localStorage.setItem('am.acento', v); },
  get propio() { return localStorage.getItem('am.acento.propio') || '#e07a5f'; },
  set propio(v) { localStorage.setItem('am.acento.propio', v); },
};
const oscuroSistema = matchMedia('(prefers-color-scheme: dark)');

function aplicarTema() {
  const t = pref.tema;
  const oscuro = t === 'oscuro' || (t === 'sistema' && oscuroSistema.matches);
  document.documentElement.dataset.tema = oscuro ? 'oscuro' : 'claro';
  aplicarAcento();
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--fondo').trim() || '#18151d';
}
oscuroSistema.addEventListener('change', () => { if (pref.tema === 'sistema') aplicarTema(); });

function hexARgb(h) { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function rgbAHex([r, g, b]) { return '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join(''); }
function luminancia([r, g, b]) { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }
function rgbAHsl([r, g, b]) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2; if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; } return [h, s, l]; }
function hslARgb([h, s, l]) { if (!s) return [l * 255, l * 255, l * 255]; const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; const t = (x) => { x = (x + 1) % 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p; }; return [t(h + 1 / 3) * 255, t(h) * 255, t(h - 1 / 3) * 255]; }

/** Ajusta un color para que se lea bien sobre el fondo del tema actual. */
function ajustarAlTema(hex) {
  const [h, s, l] = rgbAHsl(hexARgb(hex));
  const oscuro = document.documentElement.dataset.tema === 'oscuro';
  const ll = oscuro ? Math.min(0.78, Math.max(0.6, l)) : Math.min(0.48, Math.max(0.36, l));
  return rgbAHex(hslARgb([h, Math.max(s, 0.45), ll]));
}

function aplicarAcento() {
  let c;
  const modo = pref.acento;
  if (modo === 'caratula') c = E.colorPortada ? ajustarAlTema(E.colorPortada) : ACENTOS[0].c;
  else if (modo === 'propio') c = ajustarAlTema(pref.propio);
  else c = ajustarAlTema((ACENTOS.find((a) => a.k === modo) || ACENTOS[0]).c);
  const raiz = document.documentElement.style;
  raiz.setProperty('--acento', c);
  raiz.setProperty('--sobre-acento', luminancia(hexARgb(c)) > 0.4 ? '#17121c' : '#ffffff');
  raiz.setProperty('--halo', E.colorPortada || c);
  localStorage.setItem('am.acento.hex', c);
}

/** Color dominante (con peso a lo saturado) de una caratula; la sirve el mismo origen. */
function colorDe(url) {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => {
      try {
        const cv = $('#lienzo'), cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, 24, 24);
        const d = cx.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, w = 0;
        for (let i = 0; i < d.length; i += 4) {
          const [, s, l] = rgbAHsl([d[i], d[i + 1], d[i + 2]]);
          const peso = 0.15 + s * (1 - Math.abs(l - 0.5) * 1.6);
          r += d[i] * peso; g += d[i + 1] * peso; b += d[i + 2] * peso; w += peso;
        }
        ok(w ? rgbAHex([r / w, g / w, b / w]) : null);
      } catch { ok(null); }
    };
    img.onerror = () => ok(null);
    img.src = url;
  });
}

/* ------------------------------------------------------------------ plantillas */
function filaCancion(s, clave, i, { numero = null, conPortada = true } = {}) {
  const actual = E.cola[E.i]?.id === s.id;
  return `<li class="cancion${numero === null ? ' sin-num' : ''}${actual ? ' sonando-ahora' : ''}" data-id="${esc(s.id)}">
    ${numero === null ? '' : `<span class="num">${numero}</span>`}
    <button class="principal${conPortada ? '' : ' sin-portada'}" data-accion="tocar" data-lista="${clave}" data-i="${i}" aria-label="Reproducir ${esc(s.title)}">
      ${conPortada ? `<img loading="lazy" src="${portada(s.coverArt, 96)}" alt="">` : ''}
      <span class="textos"><strong>${esc(s.title)}</strong><span>${esc(s.artist)}${s.album && conPortada ? `, ${esc(s.album)}` : ''}</span></span>
    </button>
    <span class="acciones">
      <button class="ico secundario" data-accion="a-continuacion" data-lista="${clave}" data-i="${i}" aria-label="Reproducir a continuación" title="Reproducir a continuación">${ICONOS.cola}</button>
    </span>
    <span class="dur">${tiempo(s.duration)}</span>
  </li>`;
}

function listaCanciones(canciones, opciones = {}) {
  if (!canciones?.length) return '<p class="vacio">No hay canciones aquí todavía.</p>';
  const k = registrar(canciones);
  return `<ol class="canciones">${canciones.map((s, i) => filaCancion(s, k, i, { ...opciones, numero: opciones.numerar ? (opciones.pista ? s.track || i + 1 : i + 1) : null })).join('')}</ol>`;
}

function tarjetaAlbum(a) {
  return `<div class="tarjeta">
    <a href="#/album/${encodeURIComponent(a.id)}"><img loading="lazy" src="${portada(a.coverArt, 300)}" alt=""></a>
    <a href="#/album/${encodeURIComponent(a.id)}"><strong>${esc(a.name)}</strong></a>
    <span>${esc(a.artist || '')}${a.year ? `, ${a.year}` : ''}</span>
    <button class="play-flotante" data-accion="tocar-album" data-id="${esc(a.id)}" aria-label="Reproducir ${esc(a.name)}">${ICONOS.play}</button>
  </div>`;
}
function tarjetaArtista(a) {
  return `<a class="tarjeta redonda" href="#/artista/${encodeURIComponent(a.id)}">
    <img loading="lazy" src="${portada(a.coverArt || ('ar-' + a.id), 300)}" alt="">
    <strong>${esc(a.name)}</strong><span>${plural(a.albumCount || 0, 'álbum', 'álbumes')}</span></a>`;
}
function tarjetaPlaylist(p) {
  return `<div class="tarjeta">
    <a href="#/playlist/${encodeURIComponent(p.id)}"><img loading="lazy" src="${portada(p.coverArt, 300)}" alt=""></a>
    <a href="#/playlist/${encodeURIComponent(p.id)}"><strong>${esc(p.name)}</strong></a>
    <span>${plural(p.songCount || 0, 'canción', 'canciones')}</span>
    <button class="play-flotante" data-accion="tocar-playlist" data-id="${esc(p.id)}" aria-label="Reproducir ${esc(p.name)}">${ICONOS.play}</button>
  </div>`;
}

/** Sugerencia: si ya la tienes se reproduce; si no, se busca en YouTube. */
function filaSugerencia(it, motivo = '') {
  const datos = registrar([it]);
  const imagen = it.song ? `<img loading="lazy" src="${portada(it.song.coverArt, 96)}" alt="">`
    : it.image ? `<img loading="lazy" src="${esc(it.image)}" alt="" referrerpolicy="no-referrer">`
      : `<span class="inicial" aria-hidden="true">${esc((it.artist || '?').trim()[0] || '?')}</span>`;
  return `<button class="sugerencia" data-accion="sugerencia" data-lista="${datos}">
    ${imagen}
    <span class="textos"><strong>${esc(it.title)}</strong><span>${esc(it.artist)}${motivo ? `, ${esc(motivo)}` : ''}</span></span>
    ${it.song ? '<span class="pastilla tuya">La tienes</span>' : '<span class="pastilla">YouTube</span>'}
  </button>`;
}

function filaVideo(v) {
  const k = registrar([v]);
  return `<div class="video">
    <button class="miniatura" data-accion="video" data-lista="${k}" aria-label="Escuchar vista previa de ${esc(v.title)}">
      <img loading="lazy" src="${esc(v.thumb)}" alt="" referrerpolicy="no-referrer">${v.duration ? `<span>${tiempo(v.duration)}</span>` : ''}
    </button>
    <button class="textos" data-accion="video" data-lista="${k}"><strong>${esc(v.title)}</strong><span>${esc(v.channel)}</span></button>
    <span class="acciones">
      <button class="ico secundario" data-accion="video" data-lista="${k}" aria-label="Vista previa" title="Vista previa">${ICONOS.yt}</button>
      <button class="ico" data-accion="guardar" data-lista="${k}" aria-label="Guardar en una playlist de YouTube" title="Guardar en una playlist de YouTube">${ICONOS.guardar}</button>
    </span>
  </div>`;
}

const esqueletoFila = (n = 6) => `<div class="fila">${'<div class="tarjeta"><div class="tapa esqueleto"></div></div>'.repeat(n)}</div>`;

/* ------------------------------------------------------------------ vistas */
const vista = $('#vista');

async function render(fn) {
  const token = ++E.vistaToken;
  try {
    const html = await fn();
    if (token !== E.vistaToken) return;
    if (html !== undefined) vista.innerHTML = html;
  } catch (e) {
    if (token !== E.vistaToken || e.code === 'sin_sesion') return;
    vista.innerHTML = `<p class="vacio">${esc(e.message)}</p>`;
  }
}

function saludo() {
  const h = new Date().getHours();
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
}

async function vInicio() {
  vista.innerHTML = `<h1 class="saludo">${saludo()}, ${esc(E.me.user)}</h1>
    <div class="cabecera-acciones"><button class="boton primario" data-accion="mezcla">${ICONOS.azar} Mezcla al azar</button>
    <button class="boton" data-accion="tocar-favoritas">${ICONOS.corazon} Tus favoritas</button></div>
    <section class="seccion"><div class="seccion-cabeza"><h2>Volver a escuchar</h2></div><div id="s-recientes">${esqueletoFila()}</div></section>
    <section class="seccion"><div class="seccion-cabeza"><div><h2>Para ti</h2><p>Canciones parecidas a lo que más escuchas y que aún no tienes.</p></div></div><div id="s-paraTi"><p class="cargando">Buscando sugerencias…</p></div></section>
    <section class="seccion"><div class="seccion-cabeza"><h2>Lo que más suena</h2></div><div id="s-frecuentes">${esqueletoFila()}</div></section>
    <section class="seccion"><div class="seccion-cabeza"><h2>Agregado hace poco</h2><a class="enlace" href="#/biblioteca/albumes">Ver todo</a></div><div id="s-nuevos">${esqueletoFila()}</div></section>`;
  const token = E.vistaToken;
  const fila = async (sel, tipo) => {
    try {
      const al = (await sub('getAlbumList2', { type: tipo, size: 14 })).albumList2?.album || [];
      if (token !== E.vistaToken) return;
      $(sel).innerHTML = al.length ? `<div class="fila">${al.map(tarjetaAlbum).join('')}</div>` : '<p class="vacio">Aún no hay nada aquí.</p>';
    } catch (e) { if (token === E.vistaToken) $(sel).innerHTML = `<p class="vacio">${esc(e.message)}</p>`; }
  };
  fila('#s-recientes', 'recent'); fila('#s-frecuentes', 'frequent'); fila('#s-nuevos', 'newest');
  try {
    const { items } = await api('/api/discover');
    if (token !== E.vistaToken) return;
    $('#s-paraTi').innerHTML = items.length
      ? `<div class="canciones-cols">${items.slice(0, 10).map((it) => filaSugerencia(it, it.because ? `por ${it.because.split(' — ')[0]}` : '')).join('')}</div>`
      : '<p class="vacio">Escucha más música y aquí aparecerán sugerencias.</p>';
  } catch (e) {
    if (token !== E.vistaToken) return;
    $('#s-paraTi').innerHTML = e.code === 'sugerencias'
      ? '<p class="vacio">Las sugerencias no están disponibles en este momento (ListenBrainz y Deezer no respondieron). Prueba de nuevo en un rato.</p>'
      : `<p class="vacio">${esc(e.message)}</p>`;
  }
}

async function vBuscar() {
  vista.innerHTML = `<div class="buscador"><form id="f-buscar" role="search">
      ${ICONOS.buscar}<input id="q" type="search" placeholder="Canciones, artistas o álbumes" autocomplete="off" value="${esc(E.ultimaBusqueda)}" aria-label="Buscar">
      <button class="boton primario" type="submit">Buscar</button></form></div>
    <div id="res-biblioteca"></div><div id="res-youtube"></div>`;
  const input = $('#q');
  let t = null;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => buscarBiblioteca(input.value.trim()), 280); });
  $('#f-buscar').addEventListener('submit', (ev) => { ev.preventDefault(); const q = input.value.trim(); buscarBiblioteca(q); if (q) buscarYoutube(q); });
  if (E.ultimaBusqueda) buscarBiblioteca(E.ultimaBusqueda); else mostrarAyudaBusqueda();
  if (matchMedia('(min-width: 761px)').matches) input.focus();
}

function mostrarAyudaBusqueda() {
  $('#res-biblioteca').innerHTML = `<p class="vacio">Escribe para buscar en tu música. Si no la tienes, presiona <strong>Buscar</strong> para traer resultados de YouTube y guardarlos en tu playlist.</p>`;
  $('#res-youtube').innerHTML = '';
}

async function buscarBiblioteca(q) {
  E.ultimaBusqueda = q;
  if (!q) return mostrarAyudaBusqueda();
  const token = E.vistaToken;
  try {
    const r = (await sub('search3', { query: q, songCount: 12, albumCount: 12, artistCount: 10 })).searchResult3 || {};
    if (token !== E.vistaToken || q !== E.ultimaBusqueda) return;
    const { song = [], album = [], artist = [] } = r;
    const yt = E.me.youtube.connected
      ? `<button class="boton" data-accion="buscar-youtube">${ICONOS.yt} Buscar «${esc(q)}» en YouTube</button>`
      : `<a class="enlace" href="#/ajustes">Conecta YouTube en Ajustes para buscar lo que no tienes</a>`;
    $('#res-biblioteca').innerHTML = (!song.length && !album.length && !artist.length)
      ? `<div class="vacio">No encontré «${esc(q)}» en tu música.<br>${yt}</div>`
      : `${song.length ? `<section class="seccion"><div class="seccion-cabeza"><h2>Canciones</h2></div>${listaCanciones(song)}</section>` : ''}
         ${artist.length ? `<section class="seccion"><div class="seccion-cabeza"><h2>Artistas</h2></div><div class="fila">${artist.map(tarjetaArtista).join('')}</div></section>` : ''}
         ${album.length ? `<section class="seccion"><div class="seccion-cabeza"><h2>Álbumes</h2></div><div class="fila">${album.map(tarjetaAlbum).join('')}</div></section>` : ''}
         <section class="seccion">${yt}</section>`;
    if ($('#res-youtube').dataset.q !== q) $('#res-youtube').innerHTML = '';
  } catch (e) { errorAviso(e); }
}

async function buscarYoutube(q) {
  if (!E.me.youtube.connected) { avisar('Conecta tu cuenta de YouTube en Ajustes', 'error'); return; }
  const cont = $('#res-youtube');
  if (!cont) return;
  cont.dataset.q = q;
  cont.innerHTML = `<section class="seccion"><div class="seccion-cabeza"><h2>En YouTube</h2></div><p class="cargando">Buscando en YouTube…</p></section>`;
  try {
    const { items } = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`);
    if (cont.dataset.q !== q) return;
    cont.innerHTML = `<section class="seccion"><div class="seccion-cabeza"><div><h2>En YouTube</h2><p>Toca uno para escucharlo antes de guardarlo.</p></div></div>
      <div class="yt-resultados">${items.map(filaVideo).join('') || '<p class="vacio">YouTube no encontró resultados.</p>'}</div></section>`;
    cont.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    cont.innerHTML = `<p class="vacio">${esc(e.message)}</p>`;
  }
}

async function vBiblioteca(pestana = 'playlists') {
  const tabs = [['playlists', 'Playlists'], ['albumes', 'Álbumes'], ['artistas', 'Artistas'], ['favoritas', 'Favoritas']];
  vista.innerHTML = `<h1 class="saludo">Biblioteca</h1>
    <div class="pestanas" role="tablist">${tabs.map(([k, n]) => `<button role="tab" aria-selected="${k === pestana}" data-accion="ir" data-ruta="#/biblioteca/${k}">${n}</button>`).join('')}</div>
    <div id="bib"><p class="cargando">Cargando…</p></div>`;
  const token = E.vistaToken;
  let html = '';
  if (pestana === 'playlists') {
    const pls = (await sub('getPlaylists')).playlists?.playlist || [];
    html = pls.length ? `<div class="rejilla">${pls.map(tarjetaPlaylist).join('')}</div>` : '<p class="vacio">No tienes playlists en Navidrome todavía.</p>';
  } else if (pestana === 'albumes') {
    const al = (await sub('getAlbumList2', { type: 'alphabeticalByName', size: 500 })).albumList2?.album || [];
    html = `<div class="rejilla">${al.map(tarjetaAlbum).join('')}</div>`;
  } else if (pestana === 'artistas') {
    const idx = (await sub('getArtists')).artists?.index || [];
    const ar = idx.flatMap((g) => g.artist || []);
    html = `<div class="rejilla">${ar.map(tarjetaArtista).join('')}</div>`;
  } else {
    const st = (await sub('getStarred2')).starred2 || {};
    E.favoritas = new Set((st.song || []).map((s) => s.id));
    html = (st.song || []).length
      ? `<div class="cabecera-acciones"><button class="boton primario" data-accion="tocar-favoritas">${ICONOS.play} Reproducir</button></div><div class="seccion">${listaCanciones(st.song, { numerar: true })}</div>`
      : '<p class="vacio">Marca canciones con el corazón y aparecerán aquí.</p>';
  }
  if (token === E.vistaToken) $('#bib').innerHTML = html;
}

async function vAlbum(id) {
  const a = (await sub('getAlbum', { id })).album;
  const canciones = a.song || [];
  const k = registrar(canciones);
  return `<header class="cabecera"><img src="${portada(a.coverArt, 600)}" alt="">
    <div><p class="tipo">Álbum</p><h1>${esc(a.name)}</h1>
    <p class="meta"><a href="#/artista/${encodeURIComponent(a.artistId || '')}">${esc(a.artist || '')}</a>${a.year ? `, ${a.year}` : ''}, ${plural(canciones.length, 'canción', 'canciones')}, ${tiempo(a.duration)}</p>
    <div class="acciones"><button class="boton-redondo" data-accion="tocar" data-lista="${k}" data-i="0" aria-label="Reproducir álbum">${ICONOS.play}</button>
    <button class="ico secundario" data-accion="tocar-azar" data-lista="${k}" aria-label="Reproducir en aleatorio" title="Aleatorio">${ICONOS.azar}</button></div></div></header>
    ${listaCanciones(canciones, { numerar: true, pista: true, conPortada: false })}`;
}

async function vArtista(id) {
  const a = (await sub('getArtist', { id })).artist;
  const albumes = a.album || [];
  const portadaArtista = a.coverArt || albumes[0]?.coverArt;
  return `<header class="cabecera artista"><img src="${portada(portadaArtista, 600)}" alt="">
    <div><p class="tipo">Artista</p><h1>${esc(a.name)}</h1>
    <p class="meta">${plural(albumes.length, 'álbum', 'álbumes')}</p>
    <div class="acciones"><button class="boton primario" data-accion="tocar-artista" data-id="${esc(id)}">${ICONOS.azar} Mezclar canciones</button>
    ${E.me.youtube.connected ? `<button class="boton" data-accion="buscar-youtube-texto" data-q="${esc(a.name)}">${ICONOS.yt} Más de ${esc(a.name)} en YouTube</button>` : ''}</div></div></header>
    <section class="seccion"><div class="seccion-cabeza"><h2>Álbumes</h2></div><div class="rejilla">${albumes.map(tarjetaAlbum).join('')}</div></section>`;
}

async function vPlaylist(id) {
  const p = (await sub('getPlaylist', { id })).playlist;
  const canciones = p.entry || [];
  const k = registrar(canciones);
  marcarPlaylistLateral(id);
  return `<header class="cabecera"><img src="${portada(p.coverArt, 600)}" alt="">
    <div><p class="tipo">Playlist</p><h1>${esc(p.name)}</h1>
    <p class="meta">${plural(canciones.length, 'canción', 'canciones')}, ${tiempo(p.duration)}</p>
    <div class="acciones"><button class="boton-redondo" data-accion="tocar" data-lista="${k}" data-i="0" aria-label="Reproducir playlist">${ICONOS.play}</button>
    <button class="ico secundario" data-accion="tocar-azar" data-lista="${k}" aria-label="Reproducir en aleatorio" title="Aleatorio">${ICONOS.azar}</button></div></div></header>
    ${listaCanciones(canciones, { numerar: true })}`;
}

function vAjustes() {
  const yt = E.me.youtube;
  const temaBtn = (k, n) => `<button data-accion="tema" data-valor="${k}" aria-pressed="${pref.tema === k}">${n}</button>`;
  const actual = pref.acento;
  vista.innerHTML = `<div class="ajustes"><h1>Ajustes</h1>
    <section class="grupo"><h2>Apariencia</h2><p>El tema puede seguir al de tu celular o computador.</p>
      <div class="segmentado" role="group" aria-label="Tema">${temaBtn('sistema', 'Según el sistema')}${temaBtn('claro', 'Claro')}${temaBtn('oscuro', 'Oscuro')}</div>
      <h2 style="margin-top:22px">Color</h2><p>Se usa en botones, en lo que suena y en el halo de la portada.</p>
      <div class="colores">
        ${ACENTOS.map((a) => `<button class="color" style="--c:${a.c}" data-accion="acento" data-valor="${a.k}" aria-pressed="${actual === a.k}" aria-label="${a.n}" title="${a.n}"></button>`).join('')}
        <button class="color caratula" data-accion="acento" data-valor="caratula" aria-pressed="${actual === 'caratula'}" aria-label="Según la carátula" title="Según la carátula de lo que suena"></button>
        <label class="color propio" title="Elegir un color" style="${actual === 'propio' ? `box-shadow:0 0 0 2px var(--texto);background:${esc(pref.propio)}` : ''}">${ICONOS.mas}<input type="color" id="color-propio" value="${esc(pref.propio)}" aria-label="Elegir un color propio"></label>
      </div>
      <p class="nombres-color" id="nombre-color">${actual === 'caratula' ? 'Según la carátula: cambia con cada canción.' : actual === 'propio' ? 'Color propio.' : (ACENTOS.find((a) => a.k === actual)?.n || '')}</p>
    </section>
    <section class="grupo"><h2>Sonido</h2><p>${{ auto: 'Mide tu conexión y elige: si se pone lenta baja un poco la calidad para que no se corte, y vuelve a subir cuando mejora.', original: 'El archivo tal como está guardado. Gasta más datos.', alta: 'Casi igual al original, con menos datos.', media: 'Buena para datos móviles.', baja: 'La que menos gasta, para señal débil.' }[prefCalidad()]}</p>
      <div class="segmentado" role="group" aria-label="Calidad del audio">${Object.entries(CALIDAD).map(([k, v]) => `<button data-accion="calidad" data-valor="${k}" aria-pressed="${prefCalidad() === k}">${v.n}</button>`).join('')}</div>
      <p class="nombres-color">${E.i >= 0 ? 'Ahora suena en: ' : ''}<span class="js-calidad">${esc(textoCalidad())}</span></p>
      <div class="cabecera-acciones"><button class="boton" data-accion="ecualizador">${ICONOS.eq} Ecualizador</button><button class="boton" data-accion="vinilo" aria-pressed="${pref.vinilo}">${pref.vinilo ? 'Mostrar carátula' : 'Mostrar vinilo'}</button></div>
      ${matchMedia('(prefers-reduced-motion: reduce)').matches ? '<p class="nombres-color">Tu dispositivo tiene desactivadas las animaciones, por eso el vinilo no gira.</p>' : ''}
    </section>
    <section class="grupo"><h2>YouTube</h2>
      ${!yt.configured ? '<p>Falta poner la llave de Google en el servidor. La guía de instalación explica cómo crearla.</p>'
        : yt.connected ? `<p>animmusic busca en YouTube y guarda en tus playlists con esta cuenta.</p><div class="estado"><span class="punto si"></span><span>Conectado${yt.channel ? ` como <strong>${esc(yt.channel)}</strong>` : ''}</span><button class="boton" data-accion="yt-desconectar">Desconectar</button></div>`
          : `<p>Conecta tu cuenta para buscar canciones que no tienes y guardarlas en tus playlists. Cada persona conecta la suya.</p><button class="boton primario" data-accion="yt-conectar">${ICONOS.yt} Conectar YouTube</button>`}
    </section>
    <section class="grupo"><h2>Sugerencias</h2><div class="estado"><span class="punto si"></span><span>Sugerencias activas (ListenBrainz y Deezer de respaldo): verás canciones parecidas a lo que escuchas. No necesita clave.</span></div></section>
    <section class="grupo"><h2>Cuenta</h2><div class="estado"><span>Entraste como <strong>${esc(E.me.user)}</strong> (usuario de Navidrome)</span><button class="boton" data-accion="salir">Cerrar sesión</button></div></section>
    <section class="grupo"><h2>Instalar como app</h2>${window.Nativa ? '<p>Estás usando la app de Android.</p><button class="boton" data-accion="servidor">Cambiar dirección del servidor</button>' : matchMedia('(display-mode: standalone)').matches || navigator.standalone ? '<p>Ya estás usando la app instalada.</p>'
      : !window.isSecureContext ? '<p>Para instalarla como app abre animmusic por una dirección <strong>https</strong>. Con esta dirección el navegador solo deja crear un acceso directo.</p>'
        : E.instalar ? '<p>Se abre en su propia ventana, con su ícono, como cualquier otra app.</p><button class="boton primario" data-accion="instalar">Instalar animmusic</button>'
          : '<p>En Android abre el menú del navegador y elige <strong>Instalar app</strong> o <strong>Agregar a la pantalla principal</strong>. En iPhone toca <strong>Compartir</strong> y luego <strong>Agregar a inicio</strong>.</p>'}</section>
  </div>`;
  $('#color-propio').addEventListener('input', (ev) => { pref.propio = ev.target.value; pref.acento = 'propio'; aplicarAcento(); });
  $('#color-propio').addEventListener('change', () => vAjustes());
}

/* ------------------------------------------------------------------ rutas */
function marcarNav(clave) { $$('[data-nav]').forEach((a) => a.classList.toggle('activo', a.dataset.nav === clave)); }
function marcarPlaylistLateral(id) { $$('#lista-playlists a').forEach((a) => a.classList.toggle('activo', a.dataset.id === id)); }

function enrutar() {
  const h = decodeURIComponent(location.hash || '#/');
  const m = (re) => h.match(re);
  let r;
  marcarPlaylistLateral(null);
  cerrarPantallaCompleta();
  if ((r = m(/^#\/buscar/))) { marcarNav('buscar'); render(vBuscar); }
  else if ((r = m(/^#\/biblioteca(?:\/(\w+))?/))) { marcarNav('biblioteca'); render(() => vBiblioteca(r[1] || 'playlists')); }
  else if ((r = m(/^#\/album\/(.+)$/))) { marcarNav(''); render(() => vAlbum(r[1])); }
  else if ((r = m(/^#\/artista\/(.+)$/))) { marcarNav(''); render(() => vArtista(r[1])); }
  else if ((r = m(/^#\/playlist\/(.+)$/))) { marcarNav('biblioteca'); render(() => vPlaylist(r[1])); }
  else if (m(/^#\/ajustes/)) { marcarNav('ajustes'); render(vAjustes); }
  else { marcarNav('inicio'); render(vInicio); }
  vista.scrollTop = 0;
}
window.addEventListener('hashchange', enrutar);

/* ------------------------------------------------------------------ reproductor */
function barajar(lista, primero = -1) {
  const a = lista.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  if (primero >= 0) { const p = lista[primero]; a.splice(a.indexOf(p), 1); a.unshift(p); }
  return a;
}

function tocarLista(lista, i = 0, { azar = false } = {}) {
  if (!lista?.length) return;
  if (azar) E.aleatorio = true;
  E.original = lista.slice();
  if (E.aleatorio) { E.cola = barajar(lista, azar ? -1 : i); E.i = 0; } else { E.cola = lista.slice(); E.i = i; }
  cargar();
}

function cargar({ play = true, desde = 0 } = {}) {
  const s = E.cola[E.i];
  if (!s) return;
  M.reintentos = 0; M.forzar = false;
  ponerFuente(s, { desde, play });
  E.registrado = false;
  sub('scrobble', { id: s.id, submission: false }).catch(() => {});
  guardarSesionReproduccion();
  actualizarReproductor();
  actualizarSonando();
}

function alternar() {
  if (E.i < 0) return;
  if (!audio.paused) { audio.pause(); return; }
  if (audio.error) { M.reintentos = 0; ponerFuente(E.cola[E.i], { desde: pos() }); } else reproducir();
}

async function siguiente(automatico = false) {
  if (E.i < 0) return;
  if (automatico && E.repetir === 'una') { ponerFuente(E.cola[E.i]); return; }
  if (E.i < E.cola.length - 1) { E.i++; return cargar(); }
  if (E.repetir === 'todo') { E.i = 0; return cargar(); }
  if (automatico) {   // fin de la cola: sigue con canciones parecidas que ya tienes
    const extra = await radio(E.cola[E.i]);
    if (extra.length) { E.cola.push(...extra); E.i++; cargar(); avisar('Sigo con canciones parecidas de tu biblioteca'); }
  }
}

function anterior() {
  if (E.i < 0) return;
  if (pos() > 3 || E.i === 0) { irA(0); return; }
  E.i--; cargar();
}

async function radio(base) {
  const ya = new Set(E.cola.map((s) => s.id));
  let canciones = [];
  try {
    const items = await similaresDe(base);
    canciones = items.filter((it) => it.song && !ya.has(it.song.id)).map((it) => it.song);
  } catch { /* sin sugerencias: al azar */ }
  if (canciones.length < 5) {
    try {
      const r = (await sub('getRandomSongs', { size: 20 })).randomSongs?.song || [];
      canciones.push(...r.filter((s) => !ya.has(s.id)));
    } catch { /* nada */ }
  }
  return canciones.slice(0, 20);
}

function agregarAContinuacion(s) {
  if (E.i < 0) { tocarLista([s], 0); return; }
  E.cola.splice(E.i + 1, 0, s);
  avisar(`«${s.title}» suena a continuación`);
  guardarSesionReproduccion();
}

function guardarSesionReproduccion() {
  try { localStorage.setItem('am.cola', JSON.stringify({ cola: E.cola.slice(0, 300), i: E.i, t: pos() })); } catch { /* lleno */ }
}
function restaurarSesionReproduccion() {
  try {
    const d = JSON.parse(localStorage.getItem('am.cola') || 'null');
    if (d?.cola?.length && d.i >= 0) {
      E.cola = d.cola; E.original = d.cola.slice(); E.i = Math.min(d.i, d.cola.length - 1);
      cargar({ play: false, desde: d.t || 0 });
    }
  } catch { /* nada */ }
}

function actualizarReproductor() {
  const s = E.cola[E.i];
  $('#app').classList.toggle('sin-reproduccion', !s);
  $('#reproductor').hidden = !s;
  if (!s) return;
  $('#rep-cover').src = portada(s.coverArt, 120);
  $('#rep-titulo').textContent = s.title;
  $('#rep-artista').textContent = s.artist || '';
  document.title = `${s.title} — ${s.artist || ''} | animmusic`;
  const fav = E.favoritas.has(s.id);
  $$('[data-rol="fav"], #btn-fav').forEach((b) => { b.setAttribute('aria-pressed', fav); b.setAttribute('aria-label', fav ? 'Quitar de favoritas' : 'Agregar a favoritas'); });
  $$('[data-rol="aleatorio"], #btn-aleatorio').forEach((b) => b.setAttribute('aria-pressed', E.aleatorio));
  $$('[data-rol="repetir"], #btn-repetir').forEach((b) => {
    b.setAttribute('aria-pressed', E.repetir !== 'no');
    b.innerHTML = E.repetir === 'una' ? ICONOS.repetirUna : ICONOS.repetir;
    b.setAttribute('aria-label', { no: 'Repetir', todo: 'Repitiendo todo', una: 'Repitiendo esta canción' }[E.repetir]);
  });
  $$('.cancion').forEach((li) => li.classList.toggle('sonando-ahora', li.dataset.id === s.id));
  actualizarBotonPlay();
  if ('mediaSession' in navigator) {
    const url = new URL(portada(s.coverArt, 512), location.href).href;
    navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.artist || '', album: s.album || '', artwork: [{ src: url, sizes: '512x512', type: 'image/jpeg' }] });
  }
  colorDe(portada(s.coverArt, 64)).then((c) => { E.colorPortada = c; aplicarAcento(); });
}

function actualizarBotonPlay() {
  const sonando = !audio.paused;
  $$('#btn-play, [data-rol="play"]').forEach((b) => { b.innerHTML = sonando ? ICONOS.pausa : ICONOS.play; b.setAttribute('aria-label', sonando ? 'Pausar' : 'Reproducir'); });
  document.body.classList.toggle('reproduciendo', sonando);
}

function actualizarProgreso() {
  const d = dur(), t = pos();
  if (!E.registrado && d && (t > d / 2 || t > 240)) {
    E.registrado = true;
    sub('scrobble', { id: E.cola[E.i].id, submission: true }).catch(() => {});
  }
  if (document.hidden) return;   // con la pantalla apagada no hay nada que dibujar
  const p = d ? (t / d) * 100 : 0;
  $$('.js-barra, #barra').forEach((b) => { if (!b.matches(':active')) b.value = Math.round(p * 10); b.style.setProperty('--p', p + '%'); });
  $$('.js-t-actual, #t-actual').forEach((x) => (x.textContent = tiempo(t)));
  $$('.js-t-total, #t-total').forEach((x) => (x.textContent = tiempo(d)));
  $('#reproductor').style.setProperty('--progreso', p + '%');
}

audio.addEventListener('play', actualizarBotonPlay);
audio.addEventListener('pause', () => { actualizarBotonPlay(); guardarSesionReproduccion(); });
audio.addEventListener('timeupdate', actualizarProgreso);
document.addEventListener('visibilitychange', actualizarProgreso);
iniciarMotor();
setInterval(() => { if (!audio.paused) guardarSesionReproduccion(); }, 15000);

$('#btn-play').addEventListener('click', alternar);
$('#btn-siguiente').addEventListener('click', () => siguiente());
$('#btn-anterior').addEventListener('click', anterior);
$('#btn-aleatorio').addEventListener('click', () => alternarAleatorio());
$('#btn-repetir').addEventListener('click', () => alternarRepetir());
$('#btn-fav').addEventListener('click', () => alternarFavorita());
$('#btn-cola').addEventListener('click', () => mostrarCola());
$('#rep-info').addEventListener('click', () => {
  if (matchMedia('(max-width: 1180px)').matches) abrirPantallaCompleta();
  else { const s = E.cola[E.i]; if (s?.albumId) location.hash = `#/album/${encodeURIComponent(s.albumId)}`; }
});
const buscarEn = (v) => { const d = dur(); if (d) irA((v / 1000) * d); };
$('#barra').addEventListener('input', (ev) => buscarEn(ev.target.value));
$('#volumen').addEventListener('input', (ev) => { audio.volume = ev.target.value / 100; ev.target.style.setProperty('--p', ev.target.value + '%'); localStorage.setItem('am.volumen', ev.target.value); });

function alternarAleatorio() {
  E.aleatorio = !E.aleatorio;
  const actual = E.cola[E.i];
  if (actual) {
    if (E.aleatorio) { E.cola = barajar(E.original.length ? E.original : E.cola, Math.max(0, (E.original.length ? E.original : E.cola).findIndex((s) => s.id === actual.id))); E.i = 0; }
    else if (E.original.length) { E.cola = E.original.slice(); E.i = Math.max(0, E.cola.findIndex((s) => s.id === actual.id)); }
  }
  avisar(E.aleatorio ? 'Aleatorio activado' : 'Aleatorio desactivado');
  actualizarReproductor();
}
function alternarRepetir() {
  E.repetir = { no: 'todo', todo: 'una', una: 'no' }[E.repetir];
  actualizarReproductor();
}
async function alternarFavorita() {
  const s = E.cola[E.i];
  if (!s) return;
  const es = E.favoritas.has(s.id);
  try {
    await sub(es ? 'unstar' : 'star', { id: s.id });
    if (es) E.favoritas.delete(s.id); else E.favoritas.add(s.id);
    avisar(es ? 'Quitada de favoritas' : 'Agregada a favoritas');
    actualizarReproductor();
  } catch (e) { errorAviso(e); }
}

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => { if (audio.paused) alternar(); });
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('previoustrack', anterior);
  ms.setActionHandler('nexttrack', () => siguiente());
  try { ms.setActionHandler('seekto', (d) => irA(d.seekTime)); } catch { /* no soportado */ }
}

/* ------------------------------------------------------------------ panel "sonando" y pantalla completa */
async function similaresDe(s) {
  if (!s) return [];
  if (E.similares.has(s.id)) return E.similares.get(s.id);
  const p = api(`/api/similar?artist=${encodeURIComponent(s.artist || '')}&title=${encodeURIComponent(s.title || '')}`).then((d) => d.items || []);
  E.similares.set(s.id, p);
  try { return await p; } catch (e) { E.similares.delete(s.id); throw e; }
}

function htmlSonando(s, { completa = false } = {}) {
  const siguientes = E.cola.slice(E.i + 1, E.i + 6);
  const kSig = registrar(E.cola);
  const controles = completa ? `
    <div class="pc-controles">
      <div class="fila-titulo"><div><h2>${esc(s.title)}</h2><a class="artista-link" href="#/artista/${encodeURIComponent(s.artistId || '')}">${esc(s.artist || '')}</a></div>
        <button class="ico secundario" data-rol="fav" data-accion="fav" aria-pressed="${E.favoritas.has(s.id)}" aria-label="Favorita">${ICONOS.corazon}</button></div>
      <div class="rep-tiempo"><span class="js-t-actual">0:00</span><input type="range" class="js-barra" min="0" max="1000" value="0" aria-label="Posición"><span class="js-t-total">0:00</span></div>
      <div class="rep-botones">
        <button class="ico secundario" data-rol="aleatorio" data-accion="aleatorio" aria-pressed="${E.aleatorio}" aria-label="Aleatorio">${ICONOS.azar}</button>
        <button class="ico" data-accion="anterior" aria-label="Anterior">${ICONOS.ant}</button>
        <button class="ico play" data-rol="play" data-accion="alternar" aria-label="Reproducir">${audio.paused ? ICONOS.play : ICONOS.pausa}</button>
        <button class="ico" data-accion="siguiente" aria-label="Siguiente">${ICONOS.sig}</button>
        <button class="ico secundario" data-rol="repetir" data-accion="repetir" aria-pressed="${E.repetir !== 'no'}" aria-label="Repetir">${E.repetir === 'una' ? ICONOS.repetirUna : ICONOS.repetir}</button>
      </div>
    </div>` : `<h2>${esc(s.title)}</h2><a class="artista-link" href="#/artista/${encodeURIComponent(s.artistId || '')}">${esc(s.artist || '')}</a>`;
  const vinilo = pref.vinilo;
  return `<button class="sonando-portada${vinilo ? ' con-vinilo' : ''}" data-accion="vinilo" aria-label="Cambiar entre vinilo y carátula" title="Cambiar entre vinilo y carátula">
      <span class="disco"><img src="${portada(s.coverArt, 600)}" alt=""></span>
      <span class="brillo-disco"></span><svg class="brazo" viewBox="0 0 60 200" aria-hidden="true"><circle cx="42" cy="18" r="13"/><path d="M42 18v104l-20 46"/><path class="aguja" d="m25 160-11 24"/></svg>
    </button>
    <p class="calidad js-calidad">${esc(textoCalidad())}</p>
    ${controles}
    <section class="bloque"><h3>Si te gusta esta</h3><p>Parecidas, según ListenBrainz y Deezer.</p><div class="js-similares"><p class="cargando">Buscando…</p></div></section>
    ${siguientes.length ? `<section class="bloque"><h3>A continuación</h3><ol class="canciones">${siguientes.map((x, j) => filaCancion(x, kSig, E.i + 1 + j)).join('')}</ol></section>` : ''}`;
}

async function llenarSimilares(cont, s) {
  try {
    const items = await similaresDe(s);
    if (E.cola[E.i]?.id !== s.id || !cont.isConnected) return;
    cont.innerHTML = items.length ? items.slice(0, 8).map((it) => filaSugerencia(it)).join('') : '<p class="vacio">No hay sugerencias para esta canción.</p>';
  } catch (e) {
    if (!cont.isConnected) return;
    cont.innerHTML = `<p class="vacio">${esc(e.message)}</p>`;
  }
}

function actualizarSonando() {
  const s = E.cola[E.i];
  const panel = $('#sonando');
  if (!s) {
    panel.innerHTML = `<div class="sonando-vacio"><span class="marca">anim<span>music</span></span>Elige algo para escuchar y aquí verás canciones parecidas.</div>`;
    return;
  }
  panel.innerHTML = htmlSonando(s);
  llenarSimilares($('.js-similares', panel), s);
  const pc = $('.pantalla-completa');
  if (pc) { $('.pc-cuerpo', pc).innerHTML = htmlSonando(s, { completa: true }); llenarSimilares($('.pc-cuerpo .js-similares', pc), s); actualizarProgreso(); }
}

function abrirPantallaCompleta() {
  const s = E.cola[E.i];
  if (!s || $('.pantalla-completa')) return;
  const el = document.createElement('section');
  el.className = 'pantalla-completa';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Reproductor');
  el.innerHTML = `<div class="pc-cabeza"><button class="ico" data-accion="cerrar-pc" aria-label="Cerrar reproductor">${ICONOS.abajo}</button><span>Sonando</span><button class="ico secundario" data-accion="ecualizador" aria-label="Ecualizador">${ICONOS.eq}</button><button class="ico secundario" data-accion="cola" aria-label="Ver cola">${ICONOS.lista}</button></div><div class="pc-cuerpo"></div>`;
  document.body.append(el);
  $('.pc-cuerpo', el).innerHTML = htmlSonando(s, { completa: true });
  llenarSimilares($('.pc-cuerpo .js-similares', el), s);
  el.addEventListener('input', (ev) => { if (ev.target.matches('.js-barra')) buscarEn(ev.target.value); });
  actualizarProgreso();
  history.pushState({ pc: true }, '');
}
function cerrarPantallaCompleta() { const pc = $('.pantalla-completa'); if (pc) pc.remove(); }
window.addEventListener('popstate', () => { if ($('.pantalla-completa')) cerrarPantallaCompleta(); });

function mostrarCola() {
  if (E.i < 0) return;
  const k = registrar(E.cola);
  const desde = Math.max(0, E.i - 2);
  abrirHoja(`<h2 id="hoja-titulo">Cola</h2><p class="ayuda">${plural(E.cola.length - E.i - 1, 'canción después de esta', 'canciones después de esta')}.</p>
    <ol class="canciones cola">${E.cola.slice(desde, desde + 80).map((s, j) => filaCancion(s, k, desde + j)).join('')}</ol>`);
}

/* ------------------------------------------------------------------ YouTube */
function abrirVideo(v) {
  const estaba = !audio.paused;
  if (estaba) audio.pause();
  const k = registrar([v]);
  abrirHoja(`<h2 id="hoja-titulo">${esc(v.title)}</h2><p class="ayuda">${esc(v.channel)}</p>
    <div class="embed"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.id)}?autoplay=1&rel=0" title="Vista previa de YouTube" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>
    <div class="cabecera-acciones"><button class="boton primario" data-accion="guardar" data-lista="${k}" autofocus>${ICONOS.guardar} Guardar en una playlist</button></div>`, { ancha: true });
}

async function elegirPlaylist(v) {
  if (!E.me.youtube.connected) { avisar('Conecta tu cuenta de YouTube en Ajustes', 'error'); location.hash = '#/ajustes'; return; }
  abrirHoja(`<h2 id="hoja-titulo">Guardar en YouTube</h2><p class="ayuda">«${esc(v.title)}»</p><div class="playlists-yt"><p class="cargando">Cargando tus playlists…</p></div>`);
  try {
    if (!E.ytPlaylists) E.ytPlaylists = await api('/api/youtube/playlists');
    const { items, last } = E.ytPlaylists;
    const ordenadas = [...items].sort((a, b) => (b.id === last) - (a.id === last));
    const k = registrar([v]);
    $('.playlists-yt').innerHTML = ordenadas.length ? ordenadas.map((p) => `
      <button class="playlist-yt${p.id === last ? ' ultima' : ''}" data-accion="guardar-en" data-lista="${k}" data-pl="${esc(p.id)}" data-nombre="${esc(p.title)}">
        ${p.thumb ? `<img class="tapa" src="${esc(p.thumb)}" alt="" referrerpolicy="no-referrer">` : `<span class="tapa">${ICONOS.lista}</span>`}
        <span class="textos"><strong>${esc(p.title)}</strong><span>${p.id === last ? 'La última que usaste' : plural(p.count, 'video', 'videos')}</span></span>${ICONOS.mas}
      </button>`).join('') : '<p class="vacio">Tu cuenta de YouTube no tiene playlists. Crea una en YouTube y vuelve aquí.</p>';
  } catch (e) {
    $('.playlists-yt').innerHTML = `<p class="vacio">${esc(e.message)}</p>`;
  }
}

async function guardarEn(v, plId, nombre, boton) {
  boton.disabled = true;
  try {
    const { status } = await api('/api/youtube/add', { method: 'POST', body: { playlistId: plId, videoId: v.id } });
    if (E.ytPlaylists) E.ytPlaylists.last = plId;
    cerrarHoja();
    avisar(status === 'ya_estaba' ? `Ya estaba en «${nombre}»` : `Guardada en «${nombre}». Quedó en tu playlist de YouTube.`);
  } catch (e) { boton.disabled = false; errorAviso(e); }
}

async function buscarSugerenciaEnYoutube(it) {
  if (!E.me.youtube.connected) { avisar('Conecta tu cuenta de YouTube en Ajustes para traer esta canción', 'error'); return; }
  abrirHoja(`<h2 id="hoja-titulo">${esc(it.title)}</h2><p class="ayuda">${esc(it.artist)}. No la tienes; estos son los resultados de YouTube.</p><div class="yt-resultados"><p class="cargando">Buscando en YouTube…</p></div>`, { ancha: true });
  try {
    const { items } = await api(`/api/youtube/find?artist=${encodeURIComponent(it.artist)}&title=${encodeURIComponent(it.title)}`);
    const cont = $('#hoja-contenido .yt-resultados');
    if (cont) cont.innerHTML = items.map(filaVideo).join('') || '<p class="vacio">YouTube no encontró resultados.</p>';
  } catch (e) {
    const cont = $('#hoja-contenido .yt-resultados');
    if (cont) cont.innerHTML = `<p class="vacio">${esc(e.message)}</p>`;
  }
}

async function conectarYoutube() {
  let activo = true;
  abrirHoja(`<h2 id="hoja-titulo">Conectar YouTube</h2><p class="cargando">Pidiendo un código a Google…</p>`, { alCerrar: () => { activo = false; } });
  try {
    const d = await api('/api/youtube/connect', { method: 'POST' });
    $('#hoja-contenido').innerHTML = `<h2 id="hoja-titulo">Conectar YouTube</h2>
      <ol class="pasos"><li>Abre <a class="enlace" href="${esc(d.url)}" target="_blank" rel="noopener"><strong>${esc(d.url.replace('https://', ''))}</strong></a> en cualquier dispositivo.</li>
      <li>Escribe este código:</li></ol>
      <div class="codigo">${esc(d.code)}</div>
      <ol class="pasos" start="3"><li>Elige tu cuenta de Google y permite el acceso a YouTube.</li></ol>
      <p class="ayuda" id="yt-estado">Esperando a que lo autorices…</p>`;
    const fin = Date.now() + d.expiresIn * 1000;
    while (activo && Date.now() < fin) {
      await new Promise((r) => setTimeout(r, Math.max(2, d.interval) * 1000));
      if (!activo) return;
      const p = await api('/api/youtube/connect/poll', { method: 'POST' });
      if (p.status === 'conectado') {
        E.me = await api('/api/me'); E.ytPlaylists = null;
        cerrarHoja(); avisar(`YouTube conectado${p.channel ? ` como ${p.channel}` : ''}`);
        if (location.hash.startsWith('#/ajustes')) vAjustes();
        return;
      }
      if (p.status !== 'pendiente') {
        $('#yt-estado').textContent = p.status === 'rechazado' ? 'Cancelaste el acceso en Google. Cierra e inténtalo de nuevo cuando quieras.' : 'El código venció. Cierra e inténtalo de nuevo.';
        return;
      }
    }
  } catch (e) {
    if (activo) $('#hoja-contenido').innerHTML = `<h2 id="hoja-titulo">Conectar YouTube</h2><p class="vacio">${esc(e.message)}</p>`;
  }
}

/* ------------------------------------------------------------------ acciones (delegacion) */
async function cancionesDeArtista(id) {
  const a = (await sub('getArtist', { id })).artist;
  const listas = await Promise.all((a.album || []).map((al) => sub('getAlbum', { id: al.id }).then((r) => r.album.song || []).catch(() => [])));
  return listas.flat();
}

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-accion]');
  if (!b) return;
  const accion = b.dataset.accion;
  const lista = b.dataset.lista ? LISTAS.get(b.dataset.lista) : null;
  const i = Number(b.dataset.i || 0);
  try {
    switch (accion) {
      case 'tocar': tocarLista(lista, i); if (b.closest('.hoja')) cerrarHoja(); break;
      case 'tocar-azar': tocarLista(lista, 0, { azar: true }); break;
      case 'a-continuacion': agregarAContinuacion(lista[i]); break;
      case 'tocar-album': { const a = (await sub('getAlbum', { id: b.dataset.id })).album; tocarLista(a.song || [], 0); break; }
      case 'tocar-playlist': { const p = (await sub('getPlaylist', { id: b.dataset.id })).playlist; tocarLista(p.entry || [], 0); break; }
      case 'tocar-artista': tocarLista(await cancionesDeArtista(b.dataset.id), 0, { azar: true }); break;
      case 'tocar-favoritas': {
        const st = (await sub('getStarred2')).starred2?.song || [];
        if (!st.length) { avisar('Aún no tienes favoritas. Marca canciones con el corazón.'); break; }
        tocarLista(st, 0, { azar: true }); break;
      }
      case 'mezcla': { const r = (await sub('getRandomSongs', { size: 60 })).randomSongs?.song || []; E.aleatorio = false; tocarLista(r, 0); break; }
      case 'sugerencia': {
        const it = lista[0];
        if (it.song) { if (E.i < 0) tocarLista([it.song], 0); else { E.cola.splice(E.i + 1, 0, it.song); E.i++; cargar(); } }
        else buscarSugerenciaEnYoutube(it);
        break;
      }
      case 'video': abrirVideo(lista[0]); break;
      case 'guardar': elegirPlaylist(lista[0]); break;
      case 'guardar-en': guardarEn(lista[0], b.dataset.pl, b.dataset.nombre, b); break;
      case 'buscar-youtube': buscarYoutube(E.ultimaBusqueda); break;
      case 'buscar-youtube-texto': E.ultimaBusqueda = b.dataset.q; location.hash = '#/buscar'; setTimeout(() => buscarYoutube(b.dataset.q), 50); break;
      case 'ir': location.hash = b.dataset.ruta; break;
      case 'tema': pref.tema = b.dataset.valor; aplicarTema(); vAjustes(); break;
      case 'acento': pref.acento = b.dataset.valor; aplicarAcento(); vAjustes(); break;
      case 'yt-conectar': conectarYoutube(); break;
      case 'yt-desconectar': await api('/api/youtube/disconnect', { method: 'POST' }); E.me = await api('/api/me'); E.ytPlaylists = null; avisar('YouTube desconectado'); vAjustes(); break;
      case 'salir': await api('/api/logout', { method: 'POST' }); localStorage.removeItem('am.cola'); audio.pause(); location.hash = '#/'; location.reload(); break;
      case 'alternar': alternar(); break;
      case 'siguiente': siguiente(); break;
      case 'anterior': anterior(); break;
      case 'aleatorio': alternarAleatorio(); break;
      case 'repetir': alternarRepetir(); break;
      case 'fav': alternarFavorita(); break;
      case 'cola': mostrarCola(); break;
      case 'servidor': window.Nativa?.cambiarServidor(); break;
      case 'ecualizador': mostrarEcualizador(); break;
      case 'vinilo': pref.vinilo = !pref.vinilo; $$('.sonando-portada').forEach((x) => x.classList.toggle('con-vinilo', pref.vinilo)); if (location.hash.startsWith('#/ajustes')) vAjustes(); break;
      case 'calidad': localStorage.setItem('am.calidad', b.dataset.valor); M.topeHasta = 0; M.medido = 0; soltarPrecarga(); await medirConexion(); if (E.i >= 0) ponerFuente(E.cola[E.i], { desde: pos(), play: !audio.paused }); vAjustes(); break;
      case 'instalar': if (E.instalar) { E.instalar.prompt(); await E.instalar.userChoice; E.instalar = null; vAjustes(); } break;
      case 'cerrar-pc': history.back(); cerrarPantallaCompleta(); break;
      default: break;
    }
  } catch (e) { errorAviso(e); }
});

/* ------------------------------------------------------------------ entrar e inicio */
function mostrarEntrar() {
  $('#app').hidden = true;
  $('#entrar').hidden = false;
  setTimeout(() => $('#form-entrar input[name=user]').focus(), 30);
}

$('#form-entrar').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const boton = $('button[type=submit]', ev.target);
  boton.disabled = true;
  $('#entrar-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { user: f.get('user'), password: f.get('password') } });
    ev.target.reset();
    await iniciar();
  } catch (e) {
    $('#entrar-error').textContent = e.message;
  } finally { boton.disabled = false; }
});

async function cargarPlaylistsLateral() {
  try {
    const pls = (await sub('getPlaylists')).playlists?.playlist || [];
    $('#lista-playlists').innerHTML = pls.map((p) => `<li><a href="#/playlist/${encodeURIComponent(p.id)}" data-id="${esc(p.id)}">${esc(p.name)}</a></li>`).join('') || '<li class="vacio" style="padding:4px 10px">Aún no hay playlists.</li>';
  } catch { /* nada */ }
}

async function iniciar() {
  aplicarTema();
  try { E.me = await api('/api/me'); } catch (e) {
    if (e.code === 'sin_sesion') { $('#sin-red').hidden = true; return; }
    $('#entrar').hidden = true; $('#sin-red').hidden = false;                       // antes quedaba la página en blanco
    clearTimeout(E.tInicio); E.tInicio = setTimeout(iniciar, 4000);
    return;
  }
  clearTimeout(E.tInicio);
  $('#sin-red').hidden = true;
  medirConexion();
  $('#entrar').hidden = true;
  $('#app').hidden = false;
  const vol = Number(localStorage.getItem('am.volumen') || 90);
  audio.volume = vol / 100; $('#volumen').value = vol; $('#volumen').style.setProperty('--p', vol + '%');
  sub('getStarred2').then((r) => { E.favoritas = new Set((r.starred2?.song || []).map((s) => s.id)); actualizarReproductor(); }).catch(() => {});
  cargarPlaylistsLateral();
  restaurarSesionReproduccion();
  actualizarReproductor();
  actualizarSonando();
  enrutar();
}

window.addEventListener('beforeinstallprompt', (ev) => { ev.preventDefault(); E.instalar = ev; if (E.me && location.hash.startsWith('#/ajustes')) vAjustes(); });
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
iniciar();
