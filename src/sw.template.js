/* STARK COMICS: service worker. O app inteiro fica em cache; os quadrinhos ficam no IndexedDB. */
const VERSION = '__VERSION__';
const CACHE = `stark-app-${VERSION}`;
const SHARE_CACHE = 'stark-share';
const FILES = __FILES__;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys())
        if (k.startsWith('stark-app-') && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'atualizar') self.skipWaiting();
});

/** Arquivos enviados pelo menu "Compartilhar" do Android. */
async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  let i = 0;
  for (const file of form.getAll('files')) {
    if (typeof file === 'string') continue;
    await cache.put(
      new URL(`./shared/${Date.now()}-${i++}`, self.registration.scope).href,
      new Response(file, { headers: { 'x-name': encodeURIComponent(file.name) } }),
    );
  }
  return Response.redirect(`${self.registration.scope}#recebidos`, 303);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET' || url.pathname.includes('/api/')) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const key = e.request.mode === 'navigate' ? new URL('./', self.registration.scope).href : e.request;
      const hit = await cache.match(key, { ignoreSearch: true });
      return hit ?? fetch(e.request);
    })(),
  );
});
