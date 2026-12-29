// Guarda a página no telemóvel, para abrir sem internet. Os dados não passam por aqui.
const NOME = 'horas-2.3';
const FICHEIROS = ['./', 'index.html', 'estilo.css', 'app.js', 'config.js', 'manifest.webmanifest',
  'icone-180.png', 'icone-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(NOME).then((c) => c.addAll(FICHEIROS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(
    ks.filter((k) => k !== NOME && k.startsWith('horas-')).map((k) => caches.delete(k))
  )).then(() => self.clients.claim()));
});
// primeiro a rede, para as versões novas aparecerem logo; sem rede, o que está guardado
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) {
      const copia = r.clone();
      caches.open(NOME).then((c) => c.put(e.request, copia));
    }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./'))));
});
