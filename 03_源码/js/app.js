/**
 * WordTree 学习卡
 * 流程：字母拼读 → 整词朗读，循环三遍 → 例句 2 个
 * TTS 采用适配器模式：默认走自有网关（edge-tts，预生成语音包），
 * 网关不可用时自动回退浏览器内置 Web Speech。
 */

// 各语音包音频资源版本：重新生成某语音包后递增对应版本，URL 随之变化，确保浏览器不使用旧缓存
const AUDIO_VERSIONS = { aria: '2', edge: '6.5', kokoro: '1.2' };

const state = {
  words: [],       // 全量词库（原始顺序，供查找、出题、抽屉分组使用）
  list: [],        // 当前学习顺序下的遍历数组（上下一个按钮在此数组上移动）
  index: 0,        // 当前词在 state.list 中的下标
  playing: false,
  cancelled: false,
  progressLevel: 4, // 已学到的册次序号（0=三上 … 5=五下），默认五上
  pack: 'aria',  // 当前语音包（aria / edge / kokoro），启动时优先从 localStorage 恢复
  order: 'alpha', // 学习顺序：alpha=字母序 / book=教材单元序，启动时优先从 localStorage 恢复
};

const el = {
  prevBtn: document.getElementById('prevBtn'),
  nextBtn: document.getElementById('nextBtn'),
  wordIndex: document.getElementById('wordIndex'),
  wordTotal: document.getElementById('wordTotal'),
  wordEmoji: document.getElementById('wordEmoji'),
  wordText: document.getElementById('wordText'),
  wordPhonetic: document.getElementById('wordPhonetic'),
  wordMeaning: document.getElementById('wordMeaning'),
  topicTags: document.getElementById('topicTags'),
  spellArea: document.getElementById('spellArea'),
  stageTip: document.getElementById('stageTip'),
  playBtn: document.getElementById('playBtn'),
  stopBtn: document.getElementById('stopBtn'),
  examplesArea: document.getElementById('examplesArea'),
  examples: [document.getElementById('example0'), document.getElementById('example1')],
  soundChips: document.getElementById('soundChips'),
  topicChips: document.getElementById('topicChips'),
  morphChips: document.getElementById('morphChips'),
  progressSelect: document.getElementById('progressSelect'),
  voicePackSelect: document.getElementById('voicePackSelect'),
  orderSelect: document.getElementById('orderSelect'),
};

/* ============ 学习进度与已学判定 ============ */

const BOOK_ORDER = { '3s': 0, '3x': 1, '4s': 2, '4x': 3, '5s': 4, '5x': 5 };

function bookCode(ref) {
  return `${ref.grade}${ref.volume === '上' ? 's' : 'x'}`;
}

// 教材序排序键：册次 → 单元 → 组内字母序
function bookOrderKey(w) {
  const r = earliestRef(w);
  return [BOOK_ORDER[bookCode(r)] * 100 + r.unit, w.word.toLowerCase()];
}

// 按当前学习顺序生成遍历数组；alpha 保持词库原始字母序，book 按教材册次/单元排列
function buildList() {
  if (state.order === 'book') {
    return state.words.slice().sort((a, b) => {
      const ka = bookOrderKey(a);
      const kb = bookOrderKey(b);
      if (ka[0] !== kb[0]) return ka[0] - kb[0];
      return ka[1].localeCompare(kb[1]);
    });
  }
  return state.words.slice();
}

// 词的最早教材出处不晚于当前进度，即已学
function isLearned(word) {
  return word.textbook_refs.some((ref) => BOOK_ORDER[bookCode(ref)] <= state.progressLevel);
}

function findWord(id) {
  return state.words.find((x) => x.id === id);
}

/* ============ TTS 适配层（可替换） ============ */

/**
 * TTS Provider 接口契约（替换语音时实现同接口即可，业务代码零改动）：
 *   speak(text: string, opts?: { rate?: number }): Promise<void>
 *     朗读 text，结束/取消/出错时 resolve
 *   cancel(): void
 *     立即停止朗读并清空队列
 *
 * 接入云端 TTS（如火山引擎）：
 *   1. 在 ttsProviders 下新增同接口实现，speak 内调用云端接口并播放返回音频；
 *   2. 把 activeProvider 切到该名称（也支持 URL 参数 ?tts=xxx）；
 *   3. 密钥走环境变量/服务端代理，禁止写入前端与 git。
 */
// 网关地址：默认与前端同一主机、端口 8766（同主机部署时自动适配），
// 可用 URL 参数 ?gateway= 覆盖（指向其它自建网关）
const gatewayBase =
  new URLSearchParams(location.search).get('gateway') ||
  `${location.protocol}//${location.hostname}:8766`;

const ttsProviders = {
  browser: {
    voice: null,
    current: null,

    pickVoice() {
      const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
      if (!voices.length) return;
      const en = voices.filter((v) => v.lang && v.lang.toLowerCase().startsWith('en'));
      this.voice =
        en.find((v) => /natural|google|siri|premium|enhanced/i.test(v.name)) ||
        en.find((v) => v.lang === 'en-US') ||
        en[0] ||
        null;
    },

    speak(text, opts = {}) {
      return new Promise((resolve) => {
        if (!('speechSynthesis' in window)) {
          resolve();
          return;
        }
        this.pickVoice();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-US';
        u.rate = opts.rate ?? 0.9;
        if (this.voice) u.voice = this.voice;
        u.onend = () => resolve();
        u.onerror = () => resolve();
        this.current = u; // 保持引用，避免被垃圾回收导致中断
        window.speechSynthesis.speak(u);
      });
    },

    cancel() {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        // 部分浏览器一次 cancel 不能清空排队，补一次
        setTimeout(() => window.speechSynthesis.cancel(), 60);
      }
    },
  },

  // 网关 provider：请求自有 TTS 网关（edge-tts 等），播放返回的音频；
  // 支持预取（提前把音频下载为本地 Blob），播放时零网络往返；
  // 网关不可用时自动回退浏览器内置 TTS，保证一定能出声。
  gateway: {
    current: null,
    blobs: new Map(), // key -> 本地 objectURL
    loading: new Map(), // key -> 进行中的预取 Promise

    _key(text, rate) {
      // 带语音包隔离，避免不同引擎同 rate|text 的音频互相串用
      return `${state.pack}|${rate}|${text}`;
    },

    _apiUrl(text, rate) {
      const version = AUDIO_VERSIONS[state.pack] || '1';
      return (
        `${gatewayBase}/api/tts?text=${encodeURIComponent(text)}` +
        `&rate=${rate}&pack=${state.pack}&v=${version}`
      );
    },

    // 切换语音包时清空全部本地 blob 与进行中的预取，释放内存并强制按新包重新获取
    clearBlobs() {
      this.blobs.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
      this.blobs.clear();
      this.loading.clear();
    },

    // 预取：发起请求并缓存为本地 Blob，返回播放用的 objectURL
    prefetch(text, opts = {}) {
      const rate = opts.rate ?? 0.9;
      const key = this._key(text, rate);
      if (this.blobs.has(key)) return Promise.resolve(this.blobs.get(key));
      if (!this.loading.has(key)) {
        const promise = fetch(this._apiUrl(text, rate))
          .then((r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return r.blob();
          })
          .then((blob) => {
            const objectUrl = URL.createObjectURL(blob);
            this.blobs.set(key, objectUrl);
            this.loading.delete(key);
            return objectUrl;
          })
          .catch((err) => {
            this.loading.delete(key);
            throw err;
          });
        this.loading.set(key, promise);
      }
      return this.loading.get(key);
    },

    speak(text, opts = {}) {
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const fallback = async () => {
          await ttsProviders.browser.speak(text, opts);
          done();
        };

        this.prefetch(text, opts)
          .then((objectUrl) => {
            const audio = new Audio(objectUrl);
            this.current = audio;
            audio.onended = done;
            audio.onerror = fallback;
            // play 被拒绝（如自动播放限制）也走浏览器兜底
            audio.play().catch(fallback);
          })
          .catch(fallback);
      });
    },

    cancel() {
      if (this.current) {
        this.current.pause();
        this.current.src = '';
        this.current = null;
      }
      ttsProviders.browser.cancel();
    },
  },
};

// 默认走网关 edge-tts；可用 ?tts=browser 强制只用浏览器本地 TTS
const requestedProvider = new URLSearchParams(location.search).get('tts') || 'gateway';
const activeProvider = ttsProviders[requestedProvider] ? requestedProvider : 'gateway';

// 业务层只调用 tts.speak / tts.prefetch / tts.cancel，与具体实现解耦
const tts = {
  speak: (text, opts) => ttsProviders[activeProvider].speak(text, opts),
  prefetch: (text, opts) => {
    const provider = ttsProviders[activeProvider];
    return provider.prefetch ? provider.prefetch(text, opts) : Promise.resolve();
  },
  cancel: () => ttsProviders[activeProvider].cancel(),
};

if ('speechSynthesis' in window) {
  ttsProviders.browser.pickVoice();
  window.speechSynthesis.onvoiceschanged = () => ttsProviders.browser.pickVoice();
}

/* ============ 工具函数 ============ */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function currentWord() {
  return state.list[state.index];
}

function clearHighlights() {
  el.wordText.classList.remove('speaking');
  el.spellArea.querySelectorAll('.letter').forEach((l) => l.classList.remove('active'));
  el.examples.forEach((e) => e.classList.remove('active'));
}

/* ============ 渲染 ============ */

function renderCard() {
  const w = currentWord();
  // 记住当前单词，下次打开自动回到这里
  if (w) localStorage.setItem('wordtree_current', w.id);
  el.wordIndex.textContent = String(state.index + 1);
  el.wordTotal.textContent = String(state.list.length);
  const emoji = w.image.startsWith('emoji:') ? w.image.slice(6) : '';
  el.wordEmoji.textContent = emoji;
  el.wordEmoji.classList.toggle('hidden', !emoji);
  el.wordText.textContent = w.word;
  el.wordPhonetic.textContent = w.phonetic;
  el.wordMeaning.textContent = `${w.pos} ${w.meaning}`;
  el.topicTags.innerHTML = '';
  (w.topic_tags || []).forEach((tag) => {
    const span = document.createElement('span');
    span.className = 'topic-tag';
    span.textContent = tag;
    el.topicTags.appendChild(span);
  });
  el.stageTip.textContent = '点击下方按钮开始';

  el.spellArea.innerHTML = '';
  w.spell.forEach((ch) => {
    const span = document.createElement('span');
    span.className = 'letter';
    span.textContent = ch;
    el.spellArea.appendChild(span);
  });

  el.examples.forEach((box) => {
    box.querySelector('.en').textContent = '';
    box.querySelector('.zh').textContent = '';
    box.classList.add('hidden');
  });
  w.examples.forEach((ex, i) => {
    const box = el.examples[i];
    box.classList.remove('hidden');
    box.querySelector('.en').textContent = ex.en;
    box.querySelector('.zh').textContent = ex.zh;
  });
  el.examplesArea.classList.toggle('hidden', w.examples.length === 0);

  renderRelations(w);

  el.prevBtn.disabled = state.index === 0;
  el.nextBtn.disabled = state.index === state.list.length - 1;
  clearHighlights();

  // 预取当前词与下一词音频，提前并行下载、掩盖网络往返，点播放时基本已就绪
  prefetchWord(w);
  prefetchWord(state.list[state.index + 1]);
}

// 预取一个词的整词、全部字母拼读与例句音频
function prefetchWord(w) {
  if (!w) return;
  tts.prefetch(w.word, { rate: 0.80 });
  (w.spell || []).forEach((ch) => tts.prefetch(ch.toLowerCase(), { rate: 0.85 }));
  (w.examples || []).forEach((ex) => tts.prefetch(ex.en, { rate: 0.9 }));
}

function renderRelations(w) {
  renderGroup(el.soundChips, w.relations.sound);
  renderGroup(el.topicChips, w.relations.topic);
  renderGroup(el.morphChips, w.relations.morph);
}

function renderGroup(container, items) {
  container.innerHTML = '';
  const uniq = items.filter((it, i) => items.findIndex((x) => x.id === it.id) === i);
  if (!uniq.length) {
    const span = document.createElement('span');
    span.className = 'chip muted';
    span.textContent = '暂无';
    container.appendChild(span);
    return;
  }

  uniq.forEach(({ id, reason }) => {
    const target = findWord(id);
    const learned = target && isLearned(target);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = learned ? 'chip' : 'chip locked';
    btn.title = learned ? reason : `${reason}（未学，已锁定）`;
    btn.textContent = learned ? target.word : `🔒${target ? target.word : id}`;
    if (learned) {
      btn.addEventListener('click', () => {
        stopPlayback();
        state.index = state.list.findIndex((x) => x.id === id);
        renderCard();
      });
    }
    container.appendChild(btn);
  });
}

/* ============ 播放流程 ============ */

// 逐字母拼读一遍（词组无 spell 时直接跳过）
async function spellRead(w, letters) {
  for (let i = 0; i < w.spell.length; i += 1) {
    if (state.cancelled) break;
    letters[i].classList.add('active');
    // 显示按词库实际大小写（缩写词如 TV 存大写）；朗读统一转小写，避免 iOS 读 "capital D"
    await tts.speak(w.spell[i].toLowerCase(), { rate: 0.85 });
    letters[i].classList.remove('active');
    // 音频已含极短尾音，这里只留很轻的字母间隔
    await wait(20);
  }
}

// 整词朗读一遍
async function wordRead(w) {
  el.wordText.classList.add('speaking');
  await tts.speak(w.word, { rate: 0.80 });
  el.wordText.classList.remove('speaking');
}

async function play() {
  if (state.playing) return;
  const w = currentWord();
  state.playing = true;
  state.cancelled = false;
  el.playBtn.disabled = true;
  const letters = el.spellArea.querySelectorAll('.letter');

  // 0. 先整词朗读 3 遍，建立整体听感
  el.stageTip.textContent = '整词朗读';
  for (let i = 0; i < 3; i += 1) {
    if (state.cancelled) break;
    await wordRead(w);
    await wait(200);
  }

  // 1. 字母拼读 → 整词朗读，循环三遍，通过声音强化拼读记忆
  for (let round = 1; round <= 3; round += 1) {
    if (state.cancelled) break;
    el.stageTip.textContent = `第 ${round} 遍 · 字母拼读`;
    await spellRead(w, letters);
    if (state.cancelled) break;
    el.stageTip.textContent = `第 ${round} 遍 · 整词朗读`;
    await wordRead(w);
    await wait(150);
  }

  // 例句 2 个
  for (let i = 0; i < w.examples.length; i += 1) {
    if (state.cancelled) break;
    el.stageTip.textContent = '例句朗读';
    el.examples[i].classList.add('active');
    await tts.speak(w.examples[i].en, { rate: 0.9 });
    el.examples[i].classList.remove('active');
    await wait(350);
  }

  finishPlayback();
  if (!state.cancelled) el.stageTip.textContent = '完成，可重播或切换下一个';
}

function stopPlayback() {
  state.cancelled = true;
  tts.cancel();
  clearHighlights();
  finishPlayback();
  el.stageTip.textContent = '已停止';
}

function finishPlayback() {
  state.playing = false;
  el.playBtn.disabled = false;
}

/* ============ 事件绑定 ============ */

el.playBtn.addEventListener('click', play);
el.stopBtn.addEventListener('click', stopPlayback);

el.prevBtn.addEventListener('click', () => {
  if (state.index === 0) return;
  stopPlayback();
  state.index -= 1;
  renderCard();
});

el.nextBtn.addEventListener('click', () => {
  if (state.index === state.list.length - 1) return;
  stopPlayback();
  state.index += 1;
  renderCard();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.playing) stopPlayback();
});

/* ============ 单词导航抽屉 ============ */

const drawer = {
  mask: document.getElementById('drawerMask'),
  panel: document.getElementById('wordDrawer'),
  closeBtn: document.getElementById('drawerClose'),
  openBtn: document.getElementById('navToggleBtn'),
  search: document.getElementById('drawerSearch'),
  list: document.getElementById('drawerList'),
  sortBtns: document.querySelectorAll('.sort-btn'),
};
let drawerSort = 'alpha';

const GRADE_CN = { 3: '三', 4: '四', 5: '五' };

// 取词最早的教材出处用于按单元分组
function earliestRef(w) {
  return w.textbook_refs.slice().sort((a, b) => {
    const ca = BOOK_ORDER[bookCode(a)];
    const cb = BOOK_ORDER[bookCode(b)];
    if (ca !== cb) return ca - cb;
    return a.unit - b.unit;
  })[0];
}

function buildGroups(kw) {
  const q = (kw || '').trim().toLowerCase();
  const pool = state.words.filter((w) => {
    if (!q) return true;
    return w.word.toLowerCase().includes(q) || (w.meaning || '').toLowerCase().includes(q);
  });

  if (drawerSort === 'alpha') {
    const sorted = pool.slice().sort((a, b) =>
      a.word.toLowerCase().localeCompare(b.word.toLowerCase())
    );
    const map = new Map();
    sorted.forEach((w) => {
      const ch = w.word.toLowerCase()[0];
      const key = /[a-z]/.test(ch) ? ch.toUpperCase() : '#';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(w);
    });
    return [...map.entries()].map(([title, items]) => ({ title, items }));
  }

  // 按单元：组内带 order，最后按册次+单元排序
  const map = new Map();
  const arr = [];
  pool.forEach((w) => {
    const r = earliestRef(w);
    const title = `${GRADE_CN[r.grade]}${r.volume} U${r.unit}`;
    const order = BOOK_ORDER[bookCode(r)] * 100 + r.unit;
    if (!map.has(title)) {
      const g = { title, order, items: [] };
      map.set(title, g);
      arr.push(g);
    }
    map.get(title).items.push(w);
  });
  arr.sort((a, b) => a.order - b.order);
  return arr.map((g) => ({
    title: g.title,
    items: g.items.sort((a, b) => a.word.localeCompare(b.word)),
  }));
}

// 将当前单词在抽屉列表内滚动到居中位置；只滚动列表容器，不带动背景页面
function scrollToCurrent() {
  const list = drawer.list;
  const cur = list.querySelector('.drawer-item.current');
  if (!cur) return;
  if (list.clientHeight <= 0) return; // 面板尚未布局就绪，等下一次重试
  const listRect = list.getBoundingClientRect();
  const curRect = cur.getBoundingClientRect();
  const target =
    list.scrollTop +
    (curRect.top - listRect.top) -
    list.clientHeight / 2 +
    curRect.height / 2;
  const maxScroll = list.scrollHeight - list.clientHeight;
  list.scrollTop = Math.max(0, Math.min(target, Math.max(0, maxScroll)));
  // 兜底：手算后若当前项仍溢出可视区，用浏览器原生居中对齐
  const after = cur.getBoundingClientRect();
  if (after.top < listRect.top || after.bottom > listRect.bottom) {
    cur.scrollIntoView({ block: 'center' });
  }
}

function renderDrawer() {
  const groups = buildGroups(drawer.search.value);
  const curId = currentWord().id;
  drawer.list.innerHTML = '';

  if (!groups.length) {
    const empty = document.createElement('div');
    empty.className = 'drawer-empty';
    empty.textContent = '没有匹配的单词';
    drawer.list.appendChild(empty);
    return;
  }

  groups.forEach((g) => {
    const head = document.createElement('div');
    head.className = 'drawer-group-title';
    head.textContent = g.title;
    drawer.list.appendChild(head);

    g.items.forEach((w) => {
      const learned = isLearned(w);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'drawer-item' +
        (w.id === curId ? ' current' : '') +
        (learned ? '' : ' not-learned');

      const main = document.createElement('span');
      main.className = 'd-main';
      const wd = document.createElement('span');
      wd.className = 'd-word';
      wd.textContent = w.word;
      const zh = document.createElement('span');
      zh.className = 'd-zh';
      zh.textContent = shortZh(w);
      main.append(wd, zh);

      const lock = document.createElement('span');
      lock.className = 'd-lock';
      lock.textContent = learned ? '' : '🔒';

      btn.append(main, lock);
      btn.addEventListener('click', () => locateWord(w.id));
      drawer.list.appendChild(btn);
    });
  });

  scrollToCurrent();
}

function locateWord(id) {
  stopPlayback();
  state.index = state.list.findIndex((x) => x.id === id);
  renderCard();
  closeDrawer();
}

function openDrawer() {
  drawer.search.value = '';
  renderDrawer();
  drawer.mask.classList.add('open');
  drawer.panel.classList.add('open');
  drawer.panel.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(scrollToCurrent);
  setTimeout(scrollToCurrent, 300); // 抽屉滑入过渡结束后再校正一次位置
}

function closeDrawer() {
  drawer.mask.classList.remove('open');
  drawer.panel.classList.remove('open');
  drawer.panel.setAttribute('aria-hidden', 'true');
}

drawer.openBtn.addEventListener('click', openDrawer);
drawer.closeBtn.addEventListener('click', closeDrawer);
drawer.mask.addEventListener('click', closeDrawer);
drawer.search.addEventListener('input', renderDrawer);
drawer.sortBtns.forEach((b) => {
  b.addEventListener('click', () => {
    drawerSort = b.dataset.sort;
    drawer.sortBtns.forEach((x) => x.classList.toggle('active', x === b));
    renderDrawer();
  });
});

/* ============ 启动 ============ */

// 恢复本地保存的学习进度
const savedProgress = localStorage.getItem('wordtree_progress');
if (savedProgress !== null) state.progressLevel = Number(savedProgress);
el.progressSelect.value = String(state.progressLevel);

// 切换进度：持久化并立即重渲染（锁定/解锁即时生效）
el.progressSelect.addEventListener('change', () => {
  state.progressLevel = Number(el.progressSelect.value);
  localStorage.setItem('wordtree_progress', String(state.progressLevel));
  stopPlayback();
  renderCard();
});

// 一次性迁移：本次默认语音包由 kokoro 改为 aria，清除旧的包选择记忆以落到新默认；之后手动切换正常持久化
if (!localStorage.getItem('wordtree_pack_v2')) {
  localStorage.removeItem('wordtree_pack');
  localStorage.setItem('wordtree_pack_v2', '1');
}
const savedPack = localStorage.getItem('wordtree_pack');
if (savedPack && Object.prototype.hasOwnProperty.call(AUDIO_VERSIONS, savedPack)) {
  state.pack = savedPack;
}
el.voicePackSelect.value = state.pack;

// 切换语音包：持久化、停止播放、清空旧包 blob，重新渲染并按新包预取
el.voicePackSelect.addEventListener('change', () => {
  state.pack = el.voicePackSelect.value;
  localStorage.setItem('wordtree_pack', state.pack);
  stopPlayback();
  ttsProviders.gateway.clearBlobs();
  renderCard();
});

// 恢复本地保存的学习顺序（alpha=字母序 / book=教材单元序）
const savedOrder = localStorage.getItem('wordtree_order');
if (savedOrder === 'alpha' || savedOrder === 'book') state.order = savedOrder;
el.orderSelect.value = state.order;

// 切换学习顺序：持久化、重建遍历数组并保持当前单词不变，再重渲染
el.orderSelect.addEventListener('change', () => {
  state.order = el.orderSelect.value;
  localStorage.setItem('wordtree_order', state.order);
  stopPlayback();
  const curId = currentWord() ? currentWord().id : null;
  state.list = buildList();
  state.index = curId ? state.list.findIndex((x) => x.id === curId) : 0;
  if (state.index < 0) state.index = 0;
  renderCard();
});

// 按上次保存的单词 id 恢复位置；id 失效时保持默认（第一个单词）
function restoreCurrentWord() {
  const savedId = localStorage.getItem('wordtree_current');
  if (!savedId) return;
  const i = state.list.findIndex((x) => x.id === savedId);
  if (i >= 0) state.index = i;
}

function startWith(data) {
  state.words = data.words;
  state.list = buildList();
  restoreCurrentWord();
  renderCard();
}

fetch('data/words.json')
  .then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  })
  .then(startWith)
  .catch((err) => {
    el.stageTip.textContent = '词库加载失败，请通过静态服务器访问';
    console.error(err);
  });
