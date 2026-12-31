// Keeps a copy of the app on the phone so it opens without internet.
// Change VERSION whenever any file below changes, or phones keep the old copy.
const VERSION = 'fitness-1';
const FILES = [
  './',
  'styles.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/calc.js',
  'js/chart.js',
  'js/db.js',
  'js/zip.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fitness-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(
    caches
      .open(VERSION)
      .then((cache) => cache.match(event.request.mode === 'navigate' ? './' : event.request, { ignoreSearch: true }))
      .then((hit) => hit || fetch(event.request)),
  );
});
