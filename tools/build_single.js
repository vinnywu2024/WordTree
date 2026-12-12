/**
 * 单文件构建脚本（零依赖，Node >= 16）
 * 将 03_源码 下的 HTML/CSS/全部 JS/词库内联为一个自包含 HTML，
 * 输出到 05_版本备份，便于直接托管或打开演示（file:// 下也能运行）。
 * 单文件不含 Service Worker / manifest，离线安装能力请用完整目录 + GitHub Pages。
 * 用法：node tools/build_single.js
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const src = path.join(root, '03_源码');

let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(src, 'css/style.css'), 'utf8');
const storageJs = fs.readFileSync(path.join(src, 'js/storage.js'), 'utf8');
let appJs = fs.readFileSync(path.join(src, 'js/app.js'), 'utf8');
const quizJs = fs.readFileSync(path.join(src, 'js/quiz.js'), 'utf8');
const reviewJs = fs.readFileSync(path.join(src, 'js/review.js'), 'utf8');
const wordsRaw = fs.readFileSync(path.join(src, 'data/words.json'), 'utf8');
JSON.parse(wordsRaw); // 校验词库合法性
// 内嵌应用图标（base64），让无 manifest 的单文件快捷方式也能显示真图标
const iconB64 = fs.readFileSync(path.join(src, 'assets', 'icon-192.png')).toString('base64');
const iconHref = `data:image/png;base64,${iconB64}`;

/* 1. 移除 PWA / 图标相关标签（单文件无配套资源），保留 viewport 与 theme-color */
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
headPatterns.forEach((re) => {
  html = html.replace(re, '');
});

// 注入内嵌图标：favicon + apple-touch-icon（无 manifest 时，桌面快捷方式优先参考后者）
const iconLinks =
  `  <link rel="icon" type="image/png" href="${iconHref}" />\n` +
  `  <link rel="apple-touch-icon" href="${iconHref}" />\n`;
html = html.replace('</head>', `${iconLinks}</head>`);

/* 2. 内联 CSS */
if (!html.includes('<link rel="stylesheet" href="css/style.css" />')) {
  throw new Error('未找到 CSS 引用');
}
html = html.replace(
  '<link rel="stylesheet" href="css/style.css" />',
  `<style>\n${css}\n</style>`
);

/* 3. app.js：用内联数据替换 fetch 启动块 */
const fetchBlock = /fetch\('data\/words\.json'\)[\s\S]*?\.catch\(\(err\) => \{[\s\S]*?\}\);/;
if (!fetchBlock.test(appJs)) throw new Error('未找到 fetch 启动块');
appJs = appJs.replace(fetchBlock, 'startWith(window.__WORDS__);');

/* 4. 按依赖顺序合并全部 JS，替换 5 个 script 标签 */
const merged = [
  '/* storage */', storageJs,
  '/* app（内联词库） */', `window.__WORDS__ = ${wordsRaw};`, appJs,
  '/* quiz */', quizJs,
  '/* review */', reviewJs,
].join('\n');

const scriptBlock = /<script src="js\/storage\.js"><\/script>[\s\S]*?<script src="js\/sw-register\.js"><\/script>/;
if (!scriptBlock.test(html)) throw new Error('未找到脚本引用块');
html = html.replace(scriptBlock, `<script>\n${merged}\n</script>`);

const out = path.join(root, '05_版本备份', 'WordTree_单文件演示.html');
fs.writeFileSync(out, html, 'utf8');
console.log('已生成:', out);
console.log('文件大小:', (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1), 'KB');
