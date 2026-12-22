/* Minimal network-first service worker for go-spokane (offline pass resilience).
 * Online: always fetches fresh files and updates the cache.
 * Offline / dead zone: falls back to the last cached copy so reloads never show a blank dinosaur page.
 */
'use strict';

const CACHE = 'go-spokane-v1';
const APP_SHELL = ['./', './index.html', './config.js', './app.js', './manifest.json', './live.json', './data/log.tsv'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP_SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Network-first; strip query strings like ?t=... or ?depart=4pm when matching cache fallback
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const cleanKey = new Request(url.origin + url.pathname);
          caches.open(CACHE).then((c) => c.put(cleanKey, res.clone())).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(url.origin + url.pathname)
        .then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : new Response('', { status: 503 }))))
  );
});
