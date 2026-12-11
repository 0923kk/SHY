/* 三合一票据整理 — 离线缓存 */
const CACHE = 'ticket3in1-v1';
const SHELL = ['./', './index.html'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const CDN_HOSTS = ['jsdelivr', 'npmmirror', 'unpkg', 'baomitu', 'projectnaptha', 'tessdata'];

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isHTML = req.mode === 'navigate' || /\.html?$/i.test(url.pathname) || url.pathname.endsWith('/');

  if (isHTML) {
    // 页面走网络优先：改了 index.html 立刻生效，断网时用缓存
    e.respondWith(
      fetch(req).then(r => {
        const cp = r.clone();
        caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
        return r;
      }).catch(() => caches.match(req).then(hit => hit || caches.match('./index.html')))
    );
    return;
  }

  // 其余走缓存优先，CDN 资源（识别引擎、模型）缓存下来后可离线复用
  e.respondWith(
    caches.match(req).then(hit => {
      if (hit) return hit;
      return fetch(req).then(r => {
        const cacheable = r.ok && CDN_HOSTS.some(h => url.hostname.includes(h));
        if (cacheable) {
          const cp = r.clone();
          caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
        }
        return r;
      });
    })
  );
});