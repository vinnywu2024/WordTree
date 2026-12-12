/**
 * 静态演示版构建脚本（零依赖，Node >= 16）
 *
 * 用途：从生产源码 03_源码 剥离出一套**纯静态、可公开托管**的演示单文件，
 * 供朋友通过 CDN 链接体验页面流程；不依赖 Mac mini 上的 TTS 网关 / 语音包 / 后端。
 *
 * 与生产版的差异（仅作用于产物副本，不改 03_源码 任何文件）：
 *   1. TTS 默认走浏览器内置 Web Speech（window.speechSynthesis），不连 8766 网关；
 *   2. 隐藏「语音包」下拉（aria/edge/kokoro 均为网关包，静态版不可用）；
 *   3. 词库、CSS、全部 JS、图标内联进一个 HTML，无外部 fetch、无 Service Worker；
 *   4. 其余功能（学习卡、测试、复习、统计、导航抽屉、知识树）原样保留，数据仍存本机 localStorage。
 *
 * 用法：node tools/build_demo_static.js
 * 产物：05_版本备份/WordTree_演示静态版.html（上传 CDN 后得到公开链接）
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const src = path.join(root, '03_源码');
const outDir = path.join(root, '05_版本备份');
const outFile = path.join(outDir, 'WordTree_演示静态版.html');

let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(src, 'css/style.css'), 'utf8');
const storageJs = fs.readFileSync(path.join(src, 'js/storage.js'), 'utf8');
let appJs = fs.readFileSync(path.join(src, 'js/app.js'), 'utf8');
const quizJs = fs.readFileSync(path.join(src, 'js/quiz.js'), 'utf8');
const reviewJs = fs.readFileSync(path.join(src, 'js/review.js'), 'utf8');
const wordsRaw = fs.readFileSync(path.join(src, 'data/words.json'), 'utf8');
JSON.parse(wordsRaw); // 校验词库合法性
const iconB64 = fs.readFileSync(path.join(src, 'assets', 'icon-192.png')).toString('base64');
const iconHref = `data:image/png;base64,${iconB64}`;

/* 1. 移除 PWA / manifest / iOS 主屏幕相关标签（单文件无配套 SW 与资源） */
const headPatterns = [
  /[ \t]*<!-- PWA -->\n/,
  /[ \t]*<link rel="manifest"[^>]*>\n/,
  /[ \t]*<link rel="icon"[^>]*>\n/,
  /[ \t]*<meta name="mobile-web-app-capable"[^>]*>\n/,
  /[ \t]*<!-- iOS 添加到主屏幕 -->\n/,
  /[ \t]*<link rel="apple-touch-icon"[^>]*>\n/,
  /[ \t]*<meta name="apple-mobile-web-app-capable"[^>]*>\n/,
  /[ \t]*<meta name="apple-mobile-web-app-status-bar-style"[^>]*>\n/,
  /[ \t]*<meta name="apple-mobile-web-app-title"[^>]*>\n/,
];
headPatterns.forEach((re) => { html = html.replace(re, ''); });

// 注入内联图标
const iconLinks =
  `  <link rel="icon" type="image/png" href="${iconHref}" />\n` +
  `  <link rel="apple-touch-icon" href="${iconHref}" />\n`;
html = html.replace('</head>', `${iconLinks}</head>`);

/* 2. 隐藏「语音包」下拉项（元素保留，避免 JS 取值空指针，仅视觉隐藏） */
const packItemRe = /<div class="setting-item">\s*<label for="voicePackSelect">[\s\S]*?<\/div>/;
if (!packItemRe.test(html)) throw new Error('未找到语音包下拉块');
html = html.replace(packItemRe, (m) => m.replace('<div class="setting-item">', '<div class="setting-item" style="display:none" data-demo-hide="voice-pack">'));

/* 3. 演示提示条：插到设置行之前 */
const demoNote =
  '<p class="demo-note">演示版 · 发音由设备自带语音合成，音色与正式版不同；学习数据仅保存在本浏览器。</p>\n    ';
html = html.replace('<div class="settings-row">', `${demoNote}<div class="settings-row">`);

/* 4. 内联 CSS，并追加演示版补丁样式 */
const cssLinkRe = /<link rel="stylesheet" href="css\/style\.css[^"]*" \/>/;
if (!cssLinkRe.test(html)) throw new Error('未找到 CSS 引用');
const demoCss = `
.demo-note { margin: 8px 4px 0; font-size: 12px; color: #6b7280; line-height: 1.5; }
`;
html = html.replace(cssLinkRe, `<style>\n${css}\n${demoCss}\n</style>`);

/* 5. app.js 补丁：默认 TTS 强制浏览器内置 Web Speech，不连网关 */
const providerRe = /(\.get\('tts'\) \|\| )'gateway'/;
if (!providerRe.test(appJs)) throw new Error('未找到默认 provider 赋值');
appJs = appJs.replace(providerRe, `$1'browser'`);

// 脱敏：去掉网关内部部署说明注释（gateway provider 在演示版不启用、不发起请求）
appJs = appJs.replace(
  /\/\/ 网关地址：[\s\S]*?const gatewayBase =/,
  '// 演示版未启用网关 TTS（下方 gateway 为保留的未用实现）\nconst gatewayBase ='
);

/* 6. app.js：词库改为内联数据，去掉对 data/words.json 的 fetch */
const fetchBlockRe = /fetch\('data\/words\.json'\)[\s\S]*?\.catch\(\(err\) => \{[\s\S]*?\}\);/;
if (!fetchBlockRe.test(appJs)) throw new Error('未找到词库 fetch 启动块');
appJs = appJs.replace(fetchBlockRe, 'startWith(window.__WORDS__);');

/* 7. 按依赖顺序合并 JS，替换全部 script 标签（不含 sw-register） */
const merged = [
  '/* storage */', storageJs,
  '/* 内联词库 */', `window.__WORDS__ = ${wordsRaw};`,
  '/* app（演示版：浏览器本地 TTS） */', appJs,
  '/* quiz */', quizJs,
  '/* review */', reviewJs,
].join('\n');

const scriptBlockRe = /<script src="js\/storage\.js"><\/script>[\s\S]*?<script src="js\/sw-register\.js[^"]*"><\/script>/;
if (!scriptBlockRe.test(html)) throw new Error('未找到脚本引用块');
html = html.replace(scriptBlockRe, `<script>\n${merged}\n</script>`);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, html, 'utf8');
console.log('已生成:', outFile);
console.log('文件大小:', (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1), 'KB');
