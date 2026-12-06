// Minimal service worker: makes the owner dashboard installable. No offline caching on purpose,
// so the owner never sees stale orders.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
