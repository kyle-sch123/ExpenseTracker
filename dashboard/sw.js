// Service worker: keeps the app's own files so the dashboard opens on a weak or missing
// connection. Rules, in order of importance:
//
//  1. Answers from the API and download links are never stored and never served from here.
//  2. Nobody gets stuck on an old version: pages, scripts and styles are fetched from the
//     network first (the server answers "not changed" cheaply), and the copy kept here is
//     only used when the network fails.
//  3. Files under /vendor/ carry their version in the name and never change, so those are
//     served from the copy at once.

const CACHE = 'shell-v1';
const PAGES = ['/', '/transactions', '/plan', '/reports', '/settings'];

self.addEventListener('install', event => {
  // Take over as soon as possible; there is no old logic worth keeping alive.
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then(cache => cache.add(new Request('/', { cache: 'reload' }))).catch(() => {}));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/download/') || url.pathname.startsWith('/webhook') || url.pathname === '/health') return;

  if (url.pathname.startsWith('/vendor/')) {
    event.respondWith(caches.match(request).then(hit => hit || fetchAndKeep(request, request)));
    return;
  }
  // Every page is the same file, so they share one copy.
  const key = request.mode === 'navigate' && PAGES.includes(url.pathname) ? new Request('/') : request;
  event.respondWith(fetchAndKeep(request, key).catch(async () => (await caches.match(key)) || Response.error()));
});

async function fetchAndKeep(request, key) {
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    const copy = response.clone();
    caches.open(CACHE).then(cache => cache.put(key, copy)).catch(() => {});
  }
  return response;
}
