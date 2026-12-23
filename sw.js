/* 改咗 index.html／app.js／style.css 之後，將 VERSION 加一，朋友部機就會換新版 */
const VERSION = "trip-v15";
const SHELL = ["./", "index.html", "app.js", "style.css", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // 行程資料：網絡優先，離線先用上次儲低嘅
  if (url.origin === location.origin && url.pathname.endsWith("/trip.json")) {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put("trip.json", copy)); }
      return res;
    }).catch(() => caches.match("trip.json").then((hit) => {
      if (!hit) return Response.error();
      // 加個記號，等頁面知道呢份係離線舊檔
      const headers = new Headers(hit.headers); headers.set("X-From-Cache", "1");
      return new Response(hit.body, { status: hit.status, headers });
    })));
    return;
  }

  // 頁面同字型：先用快取，背景更新
  if (url.origin === location.origin || url.hostname.endsWith("fonts.googleapis.com") || url.hostname.endsWith("fonts.gstatic.com")) {
    e.respondWith(caches.open(VERSION).then((c) => c.match(req, { ignoreSearch: url.origin === location.origin }).then((hit) => {
      const net = fetch(req).then((res) => { if (res.ok || res.type === "opaque") c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    })));
  }
});
