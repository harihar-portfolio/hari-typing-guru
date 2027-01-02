// Hari Typing Guru v7 service worker — precaches the app shell (incl. the locally bundled Firebase SDK)
// so it works offline. It NEVER touches cross-origin requests (Google sign-in, Firestore, gstatic),
// so online auth/database calls always go straight to the network.
const C = 'htg-v7b';
const ASSETS = [
  './', './index.html', './admin.html', './manifest.json', './icon-192.png', './icon-512.png',
  './lib/fb.js', './lib/firebase-app.js', './lib/firebase-auth.js', './lib/firebase-firestore.js',
  './lib/gate.js', './lib/gate-core.js', './lib/admin-ui.js', './lib/qrcode.js',
  './robots.txt', './sitemap.xml'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // delete every old cache (htg-v5, htg-v4c, htg-v4, ...)
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;     // auth / Firestore / Google: straight to network
  if (url.pathname.includes('/__/')) return;             // Firebase auth helper paths, never cache
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).then(res => {
      if (res && res.ok) {
        const cp = res.clone();
        caches.open(C).then(c => c.put(e.request, cp)).catch(() => {});
      }
      return res;
    }).catch(() => (e.request.mode === 'navigate' ? caches.match('./index.html') : undefined)))
  );
});
