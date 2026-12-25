// Door scanner service worker: keeps the scanner page and its scripts available with no signal.
// Ticket data and queued scans live in the page's localStorage, not here.
const CACHE = "door-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  if (event.data?.type !== "cache") return;
  event.waitUntil(caches.open(CACHE).then((c) => Promise.all(
    (event.data.urls || []).slice(0, 60).map((u) => fetch(u, { credentials: "same-origin" }).then((res) => { if (res.ok) return c.put(u, res); }).catch(() => {})),
  )));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (u.pathname.includes("/api/")) return; // the page handles API calls going offline itself

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(async () => (await caches.match(req)) || (await caches.match(req, { ignoreSearch: true })) || new Response("Offline. Open the scanner once while online first.", { status: 503, headers: { "Content-Type": "text/plain" } })),
    );
    return;
  }
  // scripts, styles, fonts: cache first, then refresh in the background
  event.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok && (u.origin === location.origin || res.type === "cors")) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    }),
  );
});
