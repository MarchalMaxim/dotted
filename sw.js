// Keeps the app working with no connection. The list of files is filled in by the build.
const CACHE = 'dotted-858-my2tjknw';
const FILES = ["./","assets/arimo-latin-400-italic-xqrvcx6M.woff2","assets/arimo-latin-400-normal-Bqnq6eT5.woff2","assets/arimo-latin-700-italic-B1UitvUd.woff2","assets/arimo-latin-700-normal-DhEW593l.woff2","assets/atkinson-hyperlegible-next-latin-wght-normal-BcXVPD7q.woff2","assets/cousine-latin-400-italic-CtEGp3M_.woff2","assets/cousine-latin-400-normal-BhCTjpdJ.woff2","assets/cousine-latin-700-italic-Ylj-NGcM.woff2","assets/cousine-latin-700-normal-CwJ0o97b.woff2","assets/detect.worker-DYHKeJd1.js","assets/editor-BIYNMvzI.js","assets/es-BpeVMa0W.js","assets/export-wT3sKVb3.js","assets/index-7gQwdPXa.js","assets/index-CyTSt-z5.css","assets/pdf.worker.min-B5Yc7dP4.js","assets/sample-yjrgMs0v.js","assets/source-DQM-KhnH.js","assets/tinos-latin-400-italic-BYAl0kbZ.woff2","assets/tinos-latin-400-normal-rilFpyjL.woff2","assets/tinos-latin-700-italic-vJg8Axdx.woff2","assets/tinos-latin-700-normal-qGf2y18O.woff2"];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('dotted-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // The page itself comes from the network when there is one, so that updates arrive.
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put('./', copy)); return r; }).catch(() => caches.match('./')));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  })));
});
