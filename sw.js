// App shell cache so the log opens at the bar with no signal.
// Data calls (script.google.com) and Google sign-in always go to the network.
const VERSION = 'mbl-v24';
const SHELL = [
  './', './index.html', './css/app.css', './manifest.webmanifest',
  './js/lib/world.js', './js/club.js', './js/app.js', './js/auth.js', './js/config.js', './js/data/data-layer.js', './js/lib/challenge.js', './js/lib/extras.js', './js/lib/ratings.js', './js/lib/pour.js', './js/lib/filters.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/mark.svg'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('mbl-v') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.href.startsWith(self.registration.scope)) {
    // network first so a new version shows up right away; cache when offline
    // no-cache: always ask GitHub Pages if the file changed, instead of trusting its 10-minute browser cache
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(res => {
      if (!res.ok) return res; const copy = res.clone();
      caches.open(VERSION).then(c => c.put(req, copy));
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
  } else if (url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com')) {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => {
      if (!res.ok) return res; const copy = res.clone();
      caches.open(VERSION).then(c => c.put(req, copy));
      return res;
    })));
  }
});
