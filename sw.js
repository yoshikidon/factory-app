// 画面の部品だけを控える。GitHub から読んだデータと鍵は控えない。
// 同じ住所に別のアプリがあるため、消すのは factory- で始まる控えだけ。
const CACHE = "factory-v13";
const SHELL = ["./", "index.html", "app.js", "style.css", "manifest.webmanifest", "icon-180.png", "icon-192.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: "reload"})))));
  self.skipWaiting();
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("factory-") && k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const r = await fetch(e.request, {cache: "no-cache"});
      if (r.ok) await cache.put(e.request, r.clone());
      return r;
    } catch (err) {
      const hit = await cache.match(e.request, {ignoreSearch: true});
      if (hit) return hit;
      throw err;
    }
  })());
});
// Mac から届いた通知を出す。押したら、その画面を開く
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "アプリ工場", {body: d.body || "", icon: "icon-192.png", data: {url: d.url}}));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = /^#\/[\w/-]*$/.test(e.notification.data?.url || "") ? e.notification.data.url : "#/today";
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({type: "window", includeUncontrolled: true})).find(c => c.url.startsWith(self.registration.scope));
    if (!open) return self.clients.openWindow(self.registration.scope + url);
    await open.focus().catch(() => {});
    open.postMessage({go: url});
  })());
});
