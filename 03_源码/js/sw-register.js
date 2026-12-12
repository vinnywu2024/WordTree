/**
 * WordTree Service Worker 注册（含旧版本自愈）
 * 先注销历史 SW、清空旧缓存，再注册当前版本；任何一步失败都静默降级，
 * 不影响正常在线使用。仅在支持 Service Worker 的环境下执行。
 */
(async () => {
  if (!('serviceWorker' in navigator)) return;

  // 注销所有已注册的旧 Service Worker，解除旧缓存对页面的拦截
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
  } catch (e) {
    /* 忽略：环境不支持或已被清理 */
  }

  // 清空历史 CacheStorage，避免旧静态资源继续被命中
  if (window.caches) {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch (e) {
      /* 忽略 */
    }
  }

  // 重新注册当前版本 SW（新版本对 html/js/css/json 走网络优先）
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js').catch(() => {
      /* 注册失败时按纯在线模式使用 */
    });
  });
})();
