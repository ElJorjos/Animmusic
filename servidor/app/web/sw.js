/* animmusic: guarda la interfaz para que abra rapido. La musica y los datos siempre van a la red. */
const VERSION = 'animmusic-12';
const BASE = ['/', '/app.css', '/motor.js', '/app.js', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(BASE))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/rest/') || u.pathname.startsWith('/api/')) return;
  const red = fetch(e.request).then((r) => { if (r.ok) { const copia = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copia)); } return r; });
  // Con mala señal no espera a la red: a los 2,5 s abre con la copia guardada
  const guardada = () => caches.match(e.request).then((r) => r || caches.match('/'));
  e.respondWith(Promise.race([red, new Promise((_, no) => setTimeout(no, 2500))]).catch(() => guardada().then((r) => r || red)));
  e.waitUntil(red.catch(() => {}));
});
