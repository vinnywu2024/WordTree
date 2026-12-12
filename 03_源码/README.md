# 源码运行说明

## 本地运行（需要静态服务器，fetch 词库不支持 file://）

任选一种：

```bash
# Python
python3 -m http.server 8765

# Node（需安装 npx）
npx serve -l 8765 .
```

浏览器打开 `http://127.0.0.1:8765`，手机调试时用电脑局域网 IP 访问。

## 单文件演示版

```bash
node ../tools/build_single.js
```

生成 `../05_版本备份/WordTree_M1_单文件演示.html`，无需服务器，双击即可运行。

## 目录

```
├── index.html      # 页面结构
├── css/style.css   # 移动端优先样式
├── js/app.js       # TTS 适配器、播放流程、渲染
└── data/words.json # 词库
```
