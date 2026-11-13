const CACHE = 'tt-static-v1';
// Resized upload thumbnails. Content never changes for a given URL, so they're
// served cache-first from disk — scrolling back through the feed costs no network.
const THUMB_CACHE = 'tt-thumbs-v1';
// The app shell: the HTML for "/" so the PWA can still open with no signal.
// It holds no user data (everything on screen is fetched client-side, and the
// feed has its own localStorage snapshot), and it is only ever served when the
// network can't be reached, so the server-side auth check still runs whenever
// it possibly can.
const SHELL_CACHE = 'tt-shell-v1';
const SHELL_KEY = '/';
// On a connection that is technically up but going nowhere, stop waiting and
// open from the cached shell instead of a blank screen.
const SHELL_TIMEOUT_MS = 4000;

// No JSON caching here. The feed used to be served stale-while-revalidate from
// this worker, which made fetches *return the previous response*: right after a
// capture, a refetch could hand back the old feed and the new idea would vanish
// until the next load. The app keeps its own localStorage snapshot for instant
// cold opens, so the API always goes to the network.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e =>
  e.waitUntil(
    (async () => {
      // Drop retired caches (including the old tt-feed-v1 JSON cache).
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(n => n !== CACHE && n !== THUMB_CACHE && n !== SHELL_CACHE)
          .map(n => caches.delete(n)),
      );
      await clients.claim();
      // Save the shell right now. Without this the first open after an update
      // is still served by the previous worker, so the shell would only be
      // stored on the open after that, and going offline in between would fail.
      await warmShell();
    })(),
  ),
);

// The page asks for this on every start, which covers a worker that is already
// active but has no shell yet (or an out-of-date one).
self.addEventListener('message', e => {
  if (e.data === 'warm-shell') e.waitUntil(warmShell());
});

async function warmShell() {
  try {
    const res = await fetch(SHELL_KEY, { credentials: 'same-origin' });
    await storeShell(res);
  } catch {
    // Offline right now: keep whatever shell we already have.
  }
}

// Never store a redirect to /login or an error page as the shell.
async function storeShell(res) {
  if (!(res.ok && !res.redirected && res.type === 'basic')) return;
  const copy = res.clone();
  const cache = await caches.open(SHELL_CACHE);
  await cache.put(SHELL_KEY, copy.clone());
  await precacheShellAssets(copy);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // Only handle same-origin GET requests
  if (url.origin !== location.origin || e.request.method !== 'GET') return;

  if (url.pathname.startsWith('/api/flask/uploads/thumb/')) {
    e.respondWith(
      caches.open(THUMB_CACHE).then(async cache => {
        const cached = await cache.match(e.request);
        if (cached) return cached;
        const res = await fetch(e.request);
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      }),
    );
    return;
  }

  // Skip other API routes — always go to network
  if (url.pathname.startsWith('/api/')) return;

  // Cache-first for Next.js static chunks (content-hashed, safe to cache forever)
  if (url.pathname.startsWith('/_next/static/')) {
    e.respondWith(
      caches.open(CACHE).then(cache =>
        cache.match(e.request).then(cached => {
          if (cached) return cached;
          return fetch(e.request).then(res => {
            cache.put(e.request, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // Cache-first for icons and manifest
  if (
    url.pathname === '/manifest.json' ||
    url.pathname.startsWith('/icon') ||
    url.pathname === '/apple-touch-icon.png'
  ) {
    e.respondWith(
      caches.open(CACHE).then(cache =>
        cache.match(e.request).then(cached => {
          if (cached) return cached;
          return fetch(e.request).then(res => {
            cache.put(e.request, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // Opening the app ("/", with or without a query string such as a home-screen
  // shortcut): network first so auth middleware runs, cached shell if offline.
  if (e.request.mode === 'navigate' && url.pathname === '/') {
    e.respondWith(openShell(e.request));
    return;
  }

  // Every other HTML navigation — network only, no caching.
  // Auth middleware needs to run server-side on every navigation.
});

async function openShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(SHELL_KEY);
  try {
    const controller = new AbortController();
    // Only race the clock when there is something to fall back to.
    const timer = cached ? setTimeout(() => controller.abort(), SHELL_TIMEOUT_MS) : null;
    const res = await fetch(request, { signal: controller.signal });
    if (timer) clearTimeout(timer);
    storeShell(res.clone()).catch(() => {});
    return res;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

// The shell is useless offline without its JS and CSS. They are cached as the
// page loads them, but only the ones this visit happened to need; fetch every
// chunk the shell references so a later offline open has all of them.
async function precacheShellAssets(response) {
  try {
    const html = await response.text();
    const urls = [...new Set(html.match(/\/_next\/static\/[^"'\\\s)<>]+/g) || [])];
    const cache = await caches.open(CACHE);
    await Promise.all(
      urls.map(async u => {
        if (await cache.match(u)) return;
        const res = await fetch(u);
        if (res.ok) await cache.put(u, res);
      }),
    );
  } catch {
    // Best effort: a missed chunk is fetched normally next time online.
  }
}
