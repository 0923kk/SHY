/* 三合一票据整理 — 离线缓存
   - 页面走网络优先：改了 index.html 立刻生效，断网时用缓存
   - 其余走缓存优先，CDN 上的识别引擎与中文模型缓存后可离线复用
   - 缓存名带 ticket3in1- 前缀：与同域下的「里程本」互不干扰
     （清理只删自己的前缀，绝不能清空整个域的缓存）
*/
const PREFIX = 'ticket3in1-';
const CACHE = PREFIX + 'v2';
const SHELL = ['./', './index.html', './manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(k => k.indexOf(PREFIX) === 0 && k !== CACHE)
        .map(k => caches.delete(k))))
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