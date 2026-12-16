const cachePrefix = `training-journal:${self.registration.scope}:`;
const cacheName = cachePrefix + "c4abbd82a2ae1f09";
const shell = ["index.html","app.js?v=c4abbd82a2ae1f09","catalog.js?v=c4abbd82a2ae1f09","model.js?v=c4abbd82a2ae1f09","backup.js?v=c4abbd82a2ae1f09","style.css?v=c4abbd82a2ae1f09","telegram.js?v=c4abbd82a2ae1f09","telegram.css?v=c4abbd82a2ae1f09","supabase.js?v=c4abbd82a2ae1f09","cloud-config.js?v=c4abbd82a2ae1f09","cloud.js?v=c4abbd82a2ae1f09"];
const media = new Set(["art-a01-hip-thrust.png","detail-a01-hip-thrust.png","art-a02-seated-cable-row.png","detail-a02-seated-cable-row.png","art-a03-reverse-lunge.png","detail-a03-reverse-lunge.png","art-a04-cable-pullover.png","detail-a04-cable-pullover.png","art-a05-lateral-raise.png","detail-a05-lateral-raise.png","art-a06-glute-hyperextension.png","detail-a06-glute-hyperextension.png","art-a07-knee-push-up.png","detail-a07-knee-push-up.png","art-a08-ball-sit-up.png","detail-a08-ball-sit-up.png","art-b01-rdl.png","detail-b01-rdl.png","art-b02-lat-pulldown.png","detail-b02-lat-pulldown.png","art-b03-leg-extension.png","detail-b03-leg-extension.png","art-b04-pec-deck.png","detail-b04-pec-deck.png","art-b05-lying-leg-curl.png","detail-b05-lying-leg-curl.png","art-b06-cable-hip-abduction.png","detail-b06-cable-hip-abduction.png","art-b07-seated-dumbbell-press.png","detail-b07-seated-dumbbell-press.png","art-b08-stability-ball-crunch.png","detail-b08-stability-ball-crunch.png","training-a-portrait.png","training-b-portrait.png","training-ab-landscape.png"].map(path => new URL(path, self.registration.scope).href));
const appUrl = new URL("index.html", self.registration.scope).href;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell.map(path =>
    new Request(new URL(path, self.registration.scope), { cache: "reload" })))));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key =>
    key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)))));
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  const url = new URL(request.url);
  url.search = "";
  if (request.mode === "navigate" && [self.registration.scope, appUrl].includes(url.href)) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(appUrl)) ?? Response.error()));
    return;
  }
  if (shell.some(path => new URL(path, self.registration.scope).href === request.url)) {
    event.respondWith(caches.match(request).then(response => response ?? fetch(request)));
    return;
  }
  if (media.has(url.href)) {
    event.respondWith(fetch(request).then(async response => {
      if (response.ok) {
        try { await (await caches.open(cacheName)).put(request, response.clone()); }
        catch { /* The illustration can still be displayed if the cache is full. */ }
      }
      return response;
    }).catch(async () => (await caches.match(request)) ?? Response.error()));
  }
});
