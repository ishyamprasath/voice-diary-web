// Service worker: offline app shell. API calls always go to the network.
const VERSION = "vd-web-v14-leather";
const SHELL = ["/", "/index.html", "/styles.css", "/manifest.webmanifest", "/js/app.js", "/js/db.js", "/js/dates.js",
  "/js/speech.js", "/js/assistant.js", "/js/ui.js", "/js/theme-boot.js", "/icons/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname === "/healthz") return;
  if (url.origin === location.origin) {
    // Network-first for our own files so updates show up; cache fallback when offline.
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); if (r.ok) caches.open(VERSION).then((c) => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request).then((m) => m || caches.match("/index.html"))));
  } else if (url.hostname.includes("fonts.g")) {
    e.respondWith(caches.match(e.request).then((m) => m || fetch(e.request).then((r) => { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return r; })));
  }
});
