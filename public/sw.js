// KALIBER ONE service worker（v0.18 加快打开速度）
// - 页面本身（index.html）：先向服务器要最新版，2.5 秒没回应就先用手机里存的上一版，同时在后台更新
// - Firebase SDK、字体、图标：版本号固定，存一次以后直接从手机读取
// - 数据（Firestore / 登录 / Cloud Functions）不经过这里，始终直接连服务器
const VER = 'k1-v0.18';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-180.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VER).then(c => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VER).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const STATIC = u => u.origin === 'https://www.gstatic.com' && u.pathname.startsWith('/firebasejs/')
  || u.origin === 'https://fonts.gstatic.com' || u.origin === 'https://fonts.googleapis.com'
  || (u.origin === self.location.origin && (u.pathname.startsWith('/icons/') || u.pathname === '/manifest.webmanifest'));
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (r.mode === 'navigate' && u.origin === self.location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(VER);
      const net = fetch(r).then(res => { if (res.ok) c.put('/', res.clone()); return res; });
      const old = await c.match('/');
      if (!old) return net;
      return Promise.race([net.catch(() => old), new Promise(ok => setTimeout(() => ok(old), 2500))]);
    })());
    return;
  }
  if (STATIC(u)) {
    e.respondWith(caches.open(VER).then(async c => {
      const hit = await c.match(r); if (hit) return hit;
      const res = await fetch(r); if (res.ok || res.type === 'opaque') c.put(r, res.clone()); return res;
    }));
  }
});
