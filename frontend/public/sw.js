// v2 (2026-12-05): v1 stored whatever came back, including the 502 the proxy
// returns while the app restarts during a deploy, and then served it forever,
// so pages needing that chunk showed "This page couldn't load". Renaming the
// cache makes every phone's worker delete v1 (see activate) on its next update.
const CACHE = 'tt-static-v2';
// Resized upload thumbnails. Content never changes for a given URL, so they're
// served cache-first from disk — scrolling back through the feed costs no network.
const THUMB_CACHE = 'tt-thumbs-v2'; // v2: v1 could hold error responses, see CACHE below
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
        if (storable(res)) cache.put(e.request, res.clone()).catch(() => {});
        return res;
      }),
    );
    return;
  }

  // Skip other API routes — always go to network
  if (url.pathname.startsWith('/api/')) return;

  // Cache-first for Next.js static chunks (content-hashed, safe to cache forever).
  if (url.pathname.startsWith('/_next/static/')) {
    e.respondWith(cacheFirst(e.request));
    return;
  }

  // Theme art, icons and manifest keep their names when they are updated, so
  // show the saved copy at once but refresh it in the background: an update
  // (such as sharper theme images) arrives on the next open, not never.
  if (
    url.pathname === '/manifest.json' ||
    url.pathname.startsWith('/themes/') ||
    url.pathname.startsWith('/icon') ||
    url.pathname === '/apple-touch-icon.png'
  ) {
    e.respondWith(staleWhileRevalidate(e));
    return;
  }

  // Opening the app ("/", with or without a query string such as a home-screen
  // shortcut): network first so auth middleware runs, cached shell if offline.
  if (e.request.mode === 'navigate' && url.pathname === '/') {
    e.respondWith(openShell(e.request));
    return;
  }

  // Every other HTML navigation: network only, no caching (auth middleware
  // needs to run server-side), but never a browser or proxy error page.
  if (e.request.mode === 'navigate') e.respondWith(openPage(e.request));
});

// What the proxy answers while the app restarts during a deploy.
const restarting = res => res.status === 502 || res.status === 503 || res.status === 504;
const RETRY_MS = [700, 2000, 4000];

// Waits out a restart. Returns the last answer, or throws if there never was one.
async function fetchThroughRestart(request) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(request);
      if (!restarting(res) || i === RETRY_MS.length) return res;
    } catch (err) {
      if (i === RETRY_MS.length) throw err;
    }
    await new Promise(done => setTimeout(done, RETRY_MS[i]));
  }
}

// Reloads itself, slower each time (at most every 15 s), and as soon as the
// connection returns. The count lives in the tab so it survives the reloads.
const RECONNECTING = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>think tank</title>
<body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;font-family:system-ui,sans-serif;background:#0a0a0a;color:#fafafa">
<p style="margin:0;font-size:17px;font-weight:600">Reconnecting…</p>
<p style="margin:0;font-size:14px;opacity:.7">Your notes are safe. This page reloads by itself.</p>
<button onclick="location.reload()" style="padding:12px 24px;border-radius:12px;border:0;font-size:15px;font-weight:600;background:#fafafa;color:#0a0a0a">Try now</button>
<script>
var n=0,k='tt-reconnect';try{var s=JSON.parse(sessionStorage.getItem(k));if(s&&Date.now()-s.at<60000)n=s.n}catch(e){}
setTimeout(function(){try{sessionStorage.setItem(k,JSON.stringify({n:n+1,at:Date.now()}))}catch(e){}location.reload()},Math.min(15000,2000+n*2000));
addEventListener('online',function(){location.reload()});
</script>`;

const reconnecting = () =>
  new Response(RECONNECTING, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

async function openPage(request) {
  try {
    const res = await fetch(request);
    return restarting(res) ? reconnecting() : res;
  } catch {
    return reconnecting();
  }
}

// Only real successes are stored. An error (a 404 for a chunk from an older
// build, or a 502 while the app restarts) is passed through once and never
// saved, so it can't keep breaking pages afterwards.
function storable(res) {
  return res.ok && res.status === 200 && res.type === 'basic';
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetchThroughRestart(request);
  if (storable(res)) cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function staleWhileRevalidate(e) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(e.request);
  const fresh = fetch(e.request).then(res => {
    if (storable(res)) return cache.put(e.request, res.clone()).then(() => res);
    return res;
  });
  if (cached) {
    e.waitUntil(fresh.catch(() => {}));
    return cached;
  }
  return fresh;
}

async function openShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(SHELL_KEY);
  try {
    const controller = new AbortController();
    // Only race the clock when there is something to fall back to.
    const timer = cached ? setTimeout(() => controller.abort(), SHELL_TIMEOUT_MS) : null;
    const res = await fetch(request, { signal: controller.signal });
    if (timer) clearTimeout(timer);
    if (restarting(res)) return cached || reconnecting();
    storeShell(res.clone()).catch(() => {});
    return res;
  } catch {
    return cached || reconnecting();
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
        if (storable(res)) await cache.put(u, res);
      }),
    );
  } catch {
    // Best effort: a missed chunk is fetched normally next time online.
  }
}
