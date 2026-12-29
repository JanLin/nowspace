// Nowspace service worker — offline layers 1+2.
//
// Layer 1 (shell): the app opens with no connectivity. Navigations are
// network-first with the last good index.html as fallback, also when the
// network neither answers nor fails (a VPN that is on, on a phone without
// internet) or a proxy answers for a server that is down. Hashed assets are
// cache-first (immutable by construction).
//
// Layer 2 (data): API GETs are network-first; when the backend is
// unreachable (offline, or Tailscale down) the last good response is
// served instead, marked with X-Nowspace-Offline so the app knows. Writes
// are never intercepted: src/api.ts keeps the ones that can wait, the rest
// fail honestly.
//
// Deliberately NOT cached: /version.json and /update-check, so the
// update pill never reports from cache.

// Bumping this empties the old caches on the next activate. v2: v1 kept
// unhashed files (/nowspace-mark-*.svg, icons) cache-first, so a changed
// drawing under the same name never reached anyone.
const VERSION = "v2";
const ASSETS = `nowspace-assets-${VERSION}`;
const DATA = `nowspace-data-${VERSION}`;
const NEVER_CACHE = ["/version.json", "/update-check"];
const DATA_PREFIXES = ["/plan/", "/time/", "/api/", "/health"];

// How long to wait for a server that says nothing. After one full wait the
// next ones are short for a while, so that opening the app is not a row of
// them. Only a full wait starts that, so a slow connection gets a fair try
// again and again.
const SHELL_WAIT = 3000;
const DATA_WAIT = 8000;
const SHORT_WAIT = 2000;
let shortUntil = 0;
function patience(full) {
  if (Date.now() < shortUntil) return { ms: Math.min(full, SHORT_WAIT), gaveUp() {} };
  return { ms: full, gaveUp() { shortUntil = Date.now() + 30000; } };
}

// A proxy in front (tailscale serve) answering for a server that is down.
// Nowspace itself never sends these; src/api.ts reads them the same way.
const serverDown = (res) => res.status >= 502 && res.status <= 504;

// Fetch, or reject when there is no answer in time or only a proxy's.
async function ask(req, full) {
  const wait = patience(full);
  try {
    const res = await fetch(req, { signal: AbortSignal.timeout(wait.ms) });
    if (serverDown(res)) throw new Error("server down");
    shortUntil = 0;
    return res;
  } catch (e) {
    if (e.name === "TimeoutError") wait.gaveUp();
    throw e;
  }
}

// Keep a page as the shell, but only a good one, and only once the assets it
// needs are here too: a shell without its script opens to nothing, and on the
// very first visit the page asks for them before this worker is in control.
async function keepShell(res) {
  if (!res.ok || !(res.headers.get("content-type") || "").includes("text/html")) return;
  const c = await caches.open(ASSETS);
  const html = await res.clone().text();
  const urls = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]);
  const needed = urls.filter((u) => u.startsWith("/assets/"));
  if (needed.length === 0) return;  // not this app
  await Promise.all(needed.map(async (u) => { if (!(await c.match(u))) await c.add(u); }));
  await c.put("/", res);
  await Promise.all(urls
    .filter((u) => u.endsWith(".svg") || u.endsWith(".webmanifest"))
    .map((u) => c.add(u).catch(() => { /* best effort */ })));
}

async function openShell(e) {
  const wait = patience(SHELL_WAIT);
  const isShell = new URL(e.request.url).pathname === "/";
  const net = fetch(e.request);
  // Stored even when it comes too late to be shown
  if (isShell) e.waitUntil(net.then((res) => keepShell(res.clone())).catch(() => { /* next time */ }));
  const kept = await caches.match("/");
  if (!kept) return net;
  let timer;
  const late = new Promise((done) => { timer = setTimeout(() => { wait.gaveUp(); done(null); }, wait.ms); });
  const res = await Promise.race([net.catch(() => null), late]);
  clearTimeout(timer);
  return res && !serverDown(res) ? res : kept;
}

self.addEventListener("install", (e) => {
  e.waitUntil(fetch("/").then(keepShell).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== ASSETS && k !== DATA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Store a response with the time it was fetched
function stamped(res) {
  const h = new Headers(res.headers);
  h.set("sw-cached-at", new Date().toISOString());
  return res.blob().then((b) => new Response(b, { status: res.status, statusText: res.statusText, headers: h }));
}

// Serve a cached response marked as an offline fallback
function asOffline(res) {
  const h = new Headers(res.headers);
  h.set("X-Nowspace-Offline", h.get("sw-cached-at") || "");
  return res.blob().then((b) => new Response(b, { status: res.status, statusText: res.statusText, headers: h }));
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.includes(url.pathname)) return;

  // App shell: network-first so deploys land, cached fallback so it opens
  if (req.mode === "navigate") {
    e.respondWith(openShell(e));
    return;
  }

  // Unhashed static files keep their name when their content changes:
  // network-first, so a new one lands, with the cached copy for offline.
  if (!url.pathname.startsWith("/assets/") && (url.pathname.startsWith("/help/")
    || url.pathname.endsWith(".svg") || url.pathname.endsWith(".png")
    || url.pathname === "/manifest.webmanifest")) {
    e.respondWith(
      ask(req, DATA_WAIT)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(ASSETS).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || Response.error()))
    );
    return;
  }

  // Hashed assets: the name changes with the content — cache-first
  if (url.pathname.startsWith("/assets/")) {
    e.respondWith(
      caches.match(req).then((hit) =>
        hit || fetch(req).then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(ASSETS).then((c) => c.put(req, copy)); }
          return res;
        })
      )
    );
    return;
  }

  // API data: network-first, last-good fallback marked offline.
  if (DATA_PREFIXES.some((p) => url.pathname.startsWith(p))) {
    e.respondWith(
      ask(req, DATA_WAIT)
        .then((res) => {
          if (res.ok) stamped(res.clone()).then((s) => caches.open(DATA).then((c) => c.put(req, s)));
          return res;
        })
        .catch(() =>
          caches.match(req).then((hit) => (hit ? asOffline(hit) : Response.error()))
        )
    );
  }
});
