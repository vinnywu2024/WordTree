/**
 * WordTree Service Worker：离线缓存
 *
 * 策略：
 *   - 安装时预缓存全部核心静态资源（路径相对 scope 解析，兼容 GitHub Pages 子目录）
 *   - 导航请求：网络优先（及时拿到新版），离线时回退缓存的 index.html
 *   - 静态资源：缓存优先，未命中再走网络并写入缓存
 * 升级缓存：修改 CACHE_VERSION 即可，activate 会清理旧版本。
 */

const CACHE_VERSION = 'wordtree-v7';
const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'js/storage.js',
  'js/app.js',
  'js/quiz.js',
  'js/review.js',
  'js/sw-register.js',
  'data/words.json',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/icon-maskable-512.png',
  'assets/apple-touch-icon.png',
  'assets/favicon-32.png',
];

function toAbsolute(rel) {
  return new URL(rel, self.registration.scope).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE.map(toAbsolute)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 跨域资源不处理

  // 导航请求：网络优先，离线回退缓存
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          return res;
        })
        .catch(() => caches.match(toAbsolute('index.html')))
    );
    return;
  }

  // 代码与数据文件（html/js/css/json）：网络优先，保证改动及时生效，离线再回退缓存
  if (/\.(html|js|css|json)(\?.*)?$/.test(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // 其余静态资源（图片等）：缓存优先
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
