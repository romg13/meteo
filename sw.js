// Service worker : coquille de l'appli en cache, données météo réseau d'abord (repli sur le cache hors ligne)
const VERSION = 'meteo-v10';
const SHELL = ['./', 'index.html', 'style.css?v=10', 'app.js?v=10', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
const API = /open-meteo\.com|api\.met\.no|bigdatacloud|rainviewer\.com\/public|atmo-france\.org|geo\.api\.gouv\.fr|atmosud\.org/;
const LIBS = /unpkg\.com/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (API.test(url.hostname + url.pathname) || url.pathname.endsWith('/bulletins.json')) {
    // réseau d'abord
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(VERSION + '-data').then(c => c.put(req, cp)); }
      return r;
    }).catch(() => caches.match(req)));
    return;
  }
  if (url.origin === location.origin || LIBS.test(url.hostname)) {
    // cache puis mise à jour en arrière-plan
    e.respondWith(caches.match(req).then(hit => {
      const net = fetch(req).then(r => {
        if (r.ok) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(req, cp)); }
        return r;
      }).catch(() => hit);
      return hit || net;
    }));
  }
});
