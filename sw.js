/* Champions Arena staff bookings v32 owner Invite identity fix invite + force-update fix kept, phone-number grouping, Carbon Lime. Old SW was cache-first ignoreSearch with no page self-check, so hub ?fresh= links still got old page. Now navigation network-first, ?fresh= bypass, own-cache-only cleanup. Sync/API POST + cross-origin untouched. */
var CACHE = "ca-staff-v32";
var CORE = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-maskable-192.png", "./icon-maskable-512.png", "./apple-touch-icon.png"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(CORE); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) {
      return (k.indexOf("ca-staff-") !== 0 || k === CACHE) ? null : caches.delete(k);
    }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("message", function (e) {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  var scope = new URL("./", self.location.href).pathname;
  if (url.pathname.indexOf(scope) !== 0) return;
  if (url.searchParams.has("fresh") || url.searchParams.has("check")) return;
  var isPage = req.mode === "navigate" || url.pathname === scope || /\/index\.html$/.test(url.pathname);
  if (isPage) {
    e.respondWith(fetch(req, { cache: "no-store" }).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put("./index.html", copy); }); }
      return res;
    }).catch(function () { return caches.match("./index.html", { ignoreSearch: true }); }));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    var network = fetch(req).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () { return hit; });
    return hit || network;
  }));
});
