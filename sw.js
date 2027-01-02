/* Champions Arena staff bookings — v28 Analyst WhatsApp Invite demo v2, Akmal official number only (v27 phone-number grouping kept) (matte black + lime, design 17; Smart Wheel AM/PM side column kept), cache-first app shell.
   Opens instantly from cache (no logo-splash wait on slow network);
   fresh copy fetched in background for next open. Sync/API calls
   (POST, cross-origin) are never touched. */
var CACHE = "ca-staff-v28";
var CORE = ["./", "./index.html", "./manifest.webmanifest",
  "./icon-192.png", "./icon-512.png",
  "./icon-maskable-192.png", "./icon-maskable-512.png",
  "./apple-touch-icon.png"];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(CORE); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return (k.indexOf("ca-staff-") !== 0 || k === CACHE) ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit || caches.match("./index.html"); });
      /* Cache hit: show instantly, update in background.
         No cache: wait for network (first install only). */
      return hit || network;
    })
  );
});
