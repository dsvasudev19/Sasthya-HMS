// Keeps the few files of "Work without internet" in this browser, and nothing else. Only on computers that are kept ready (src/offline/engine.ts registers it).
// Written at build time by vite.config.ts, with the list of files and a name that changes with them. docs/OFFLINE.md.
const CACHE = 'hms-offline-__VERSION__', FILES = __FILES__

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k.startsWith('hms-offline-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()))
})
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  // Answers of the server are never looked at here, so nothing about a patient can end up in the browser's cache.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  if (e.request.mode === 'navigate') {
    // The network first, always: with a connection the newest version opens. The stored one is for no answer at all.
    e.respondWith((async () => {
      const kept = async () => (await (await caches.open(CACHE)).match('/index.html')) ?? Response.error()
      try { const r = await fetch(e.request, { signal: AbortSignal.timeout(8000) }); return r.status >= 502 && r.status <= 504 ? kept() : r } catch { return kept() }
    })())
    return
  }
  // Files with a fingerprint in their name never change, so the stored copy is the right one.
  if (FILES.includes(url.pathname)) e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(url.pathname)) ?? fetch(e.request)))
})
