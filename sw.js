// Bump VERSION whenever you change any app file, so clients pick up the new shell.
const VERSION = 'mdv-v35';
// md-editor will run on the same origin (randomblog.hu/tools/md-editor/) and shares the Cache Storage, so only
// this app's own caches (this prefix) may be deleted.
const PREFIX = 'mdv-';
const SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'manifest.webmanifest',
  'about.md',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/icon.svg',
  'icons/favicon-32.png',
  'icons/apple-touch-icon.png',
  // The libraries index.html loads (same URLs, pinned): otherwise the first visit, which runs before the
  // worker controls the page, leaves them uncached and the app can't start offline
  'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.12.0/styles/github.min.css',
  'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.12.0/styles/github-dark.min.css',
  'https://cdn.jsdelivr.net/npm/marked@18.1.2/lib/marked.umd.js',
  'https://cdn.jsdelivr.net/npm/dompurify@3.4.17/dist/purify.min.js',
  'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.12.0/highlight.min.js',
];

// The site's bot check can answer any request with an HTML page (status 200). Never store that in place
// of a script, stylesheet or other file.
// Nor the challenge page in place of the app's own page: that one has the document pane.
async function usable(res) {
  if (!res.ok || htmlInstead(res)) return false;
  const url = new URL(res.url);
  if (url.origin !== self.location.origin || !/text\/html/i.test(res.headers.get('content-type') || '')) return true;
  return (await res.clone().text()).includes('id="scroller"');
}
const htmlInstead = (res) => /\.(js|css|md|png|svg|webmanifest)$/i.test(new URL(res.url).pathname)
  && /text\/html/i.test(res.headers.get('content-type') || '');

// The shell is fetched past the browser's HTTP cache. Otherwise a heuristically "fresh" old copy of one
// file (servers like python's http.server send no Cache-Control) can be cached next to new copies of the
// others, e.g. a new index.html with an old app.js.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION)
    .then((c) => Promise.all(SHELL.map(async (u) => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (!(await usable(res))) throw new Error('Could not cache ' + u);
      await c.put(u, res);
    })))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((k) => k.startsWith(PREFIX) && k !== VERSION)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Same-origin files are revalidated past the HTTP cache too (see install); CDN URLs are immutable. A
// navigation request can't be copied with new options, so it's fetched by URL, and if that was redirected
// (which a navigation can't be answered with) the original request is used after all.
function revalidate(req, sameOrigin) {
  if (!sameOrigin) return fetch(req);
  if (req.mode !== 'navigate') return fetch(new Request(req, { cache: 'no-cache' }));
  return fetch(req.url, { cache: 'no-cache' }).then((res) => (res.redirected ? fetch(req) : res));
}

// Stale-while-revalidate for the app shell and the CDN libraries
// (the CDN URLs are version-pinned, so caching them is safe).
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cdn = url.hostname === 'cdn.jsdelivr.net';
  if (!sameOrigin && !cdn) return;

  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: sameOrigin });
      let stored = null;
      const network = revalidate(req, sameOrigin)
        .then(async (res) => {
          if (await usable(res)) stored = cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached);
      // Answered from the cache: keep the worker alive until the fresh copy is stored
      event.waitUntil(network.then(() => stored).catch(() => {}));
      return cached || network;
    })
  );
});
