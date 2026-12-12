/**
 * WordTree M4：SRS 间隔复习 + 学习统计 + 全局导航
 *
 * 复习采用经典翻转卡片：正面显示单词（可听发音）→ 显示答案（音标/释义）
 * → 自评 😊记得 / 😣不记得，由 Storage 按 1/2/4/7/15/30 天节奏调度。
 * 本模块同时接管顶部 4 Tab 导航与复习队列（原错词本）列表。
 */

const rv = {
  queue: [],
  index: 0,
  remembered: 0,
};

const rel = {
  // 导航
  tabs: document.querySelectorAll('.tab'),
  badge: document.getElementById('dueBadge'),
  // 复习起始面板
  startPanel: document.getElementById('reviewStart'),
  doingPanel: document.getElementById('reviewDoing'),
  donePanel: document.getElementById('reviewDone'),
  dueInfo: document.getElementById('dueInfo'),
  startBtn: document.getElementById('startReviewBtn'),
  clearBtn: document.getElementById('reviewClearBtn'),
  countInfo: document.getElementById('reviewCountInfo'),
  list: document.getElementById('reviewList'),
  // 复习进行
  revIndex: document.getElementById('revIndex'),
  revTotal: document.getElementById('revTotal'),
  revWord: document.getElementById('revWord'),
  revSpeak: document.getElementById('revSpeak'),
  revealBtn: document.getElementById('revealBtn'),
  revAnswer: document.getElementById('revAnswer'),
  revPhonetic: document.getElementById('revPhonetic'),
  revMeaning: document.getElementById('revMeaning'),
  gradeBox: document.getElementById('gradeBox'),
  rememberBtn: document.getElementById('rememberBtn'),
  forgetBtn: document.getElementById('forgetBtn'),
  // 完成
  revDoneText: document.getElementById('revDoneText'),
  revDoneBtn: document.getElementById('revDoneBtn'),
  // 统计
  statGrid: document.getElementById('statGrid'),
  masterBarFill: document.getElementById('masterBarFill'),
  masterBarLabel: document.getElementById('masterBarLabel'),
  // 测试结算页"去复习"
  goReviewBtn: document.getElementById('quizGoReviewBtn'),
};

/* ============ 导航 ============ */

const VIEWS = ['learn', 'quiz', 'review', 'stats'];

function showView(name) {
  rel.tabs.forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  VIEWS.forEach((v) => {
    document.getElementById(`view${v.charAt(0).toUpperCase()}${v.slice(1)}`).classList.toggle('hidden', v !== name);
  });

  tts.cancel();
  if (typeof stopPlayback === 'function') stopPlayback();

  if (name === 'quiz' && typeof refreshStartPanel === 'function') refreshStartPanel();
  if (name === 'review') refreshReviewStart();
  if (name === 'stats') renderStats();
}

rel.tabs.forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

/* ============ 角标 ============ */

function updateBadge() {
  const n = Storage.getDueCards().length;
  rel.badge.textContent = n ? String(n) : '';
  rel.badge.classList.toggle('show', n > 0);
}

/* ============ 复习队列列表 ============ */

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function renderReviewList() {
  const cards = Object.values(Storage.getWrongBook()).sort((a, b) => {
    const ta = a.due ? new Date(a.due).getTime() : Infinity;
    const tb = b.due ? new Date(b.due).getTime() : Infinity;
    return ta - tb;
  });

  rel.countInfo.textContent = `队列共 ${cards.length} 个词`;
  rel.clearBtn.disabled = cards.length === 0;
  rel.list.innerHTML = '';

  if (!cards.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-tip';
    empty.textContent = '复习队列为空，测试答错的词会自动加入。';
    rel.list.appendChild(empty);
    return;
  }

  cards.forEach((card) => {
    const w = findWord(card.id);
    const item = document.createElement('div');
    item.className = 'review-item';

    const main = document.createElement('div');
    main.className = 'review-main';
    const word = document.createElement('span');
    word.className = 'review-word';
    word.textContent = w ? w.word : card.id;
    const zh = document.createElement('span');
    zh.className = 'review-zh';
    zh.textContent = w ? shortZh(w) : '';
    const meta = document.createElement('span');
    meta.className = 'review-meta';
    const stateLabel = card.rstate === 2 ? '✅ 已掌握' : '🔁 复习中';
    const dueLabel = card.due ? `下次 ${fmtDate(card.due)}` : '';
    meta.textContent = `${stateLabel} · 错${card.wrong}次${dueLabel ? ` · ${dueLabel}` : ''}`;
    main.append(word, zh, meta);

    const ops = document.createElement('div');
    ops.className = 'review-ops';
    const speak = document.createElement('button');
    speak.type = 'button';
    speak.className = 'speak-mini';
    speak.textContent = '🔊';
    speak.addEventListener('click', () => {
      tts.cancel();
      tts.speak(card.id, { rate: 0.85 });
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ghost-btn small';
    remove.textContent = '移出';
    remove.addEventListener('click', () => {
      Storage.removeWrong(card.id);
      refreshReviewStart();
      updateBadge();
    });
    ops.append(speak, remove);

    item.append(main, ops);
    rel.list.appendChild(item);
  });
}

function refreshReviewStart() {
  const due = Storage.getDueCards().length;
  rel.dueInfo.textContent = due
    ? `今日有 ${due} 个单词到期，开始复习吧！`
    : '🎉 今日没有到期的复习，真棒！';
  rel.startBtn.disabled = due === 0;
  rel.startBtn.textContent = due ? '开始复习' : '已全部完成';
  renderReviewList();
  updateBadge();
}

/* ============ 翻转卡片复习流程 ============ */

function startReview() {
  rv.queue = Storage.getDueCards();
  if (!rv.queue.length) return;
  rv.index = 0;
  rv.remembered = 0;

  rel.startPanel.classList.add('hidden');
  rel.donePanel.classList.add('hidden');
  rel.doingPanel.classList.remove('hidden');
  renderRevCard();
}

function renderRevCard() {
  const card = rv.queue[rv.index];
  const w = findWord(card.id);
  rel.revIndex.textContent = String(rv.index + 1);
  rel.revTotal.textContent = String(rv.queue.length);
  rel.revWord.textContent = w ? w.word : card.id;

  // 每张卡回到"正面"状态
  rel.revAnswer.classList.add('hidden');
  rel.gradeBox.classList.add('hidden');
  rel.revealBtn.classList.remove('hidden');
}

function revealAnswer() {
  const card = rv.queue[rv.index];
  const w = findWord(card.id);
  if (w) {
    rel.revPhonetic.textContent = w.phonetic || '';
    rel.revMeaning.textContent = `${w.pos ? `${w.pos} ` : ''}${shortZh(w)}`;
  }
  rel.revAnswer.classList.remove('hidden');
  rel.gradeBox.classList.remove('hidden');
  rel.revealBtn.classList.add('hidden');

  tts.cancel();
  tts.speak(card.id, { rate: 0.85 });
}

function grade(remembered) {
  const card = rv.queue[rv.index];
  Storage.gradeCard(card.id, remembered);
  if (remembered) rv.remembered += 1;

  rv.index += 1;
  if (rv.index >= rv.queue.length) {
    finishReview();
  } else {
    renderRevCard();
  }
}

function finishReview() {
  rel.doingPanel.classList.add('hidden');
  rel.donePanel.classList.remove('hidden');
  rel.revDoneText.textContent =
    `本次复习 ${rv.queue.length} 个，记得 ${rv.remembered} 个，` +
    `不记得 ${rv.queue.length - rv.remembered} 个。`;
  updateBadge();
}

function backToStart() {
  rel.donePanel.classList.add('hidden');
  rel.doingPanel.classList.add('hidden');
  rel.startPanel.classList.remove('hidden');
  refreshReviewStart();
}

/* ============ 学习统计 ============ */

function renderStats() {
  const learnedCount = state.words.filter(isLearned).length;
  const s = Storage.getStats(learnedCount);

  const items = [
    { label: '已学单词', value: s.learned, icon: '📖' },
    { label: '复习中', value: s.reviewing, icon: '🔁' },
    { label: '已掌握', value: s.mastered, icon: '✅' },
    { label: '今日待复习', value: s.due, icon: '⏰' },
    { label: '今日已复习', value: s.todayReviewed, icon: '⭐' },
    { label: '测试正确率', value: s.accuracy === null ? '--' : `${s.accuracy}%`, icon: '🎯' },
    { label: '测试次数', value: s.testCount, icon: '📝' },
  ];

  rel.statGrid.innerHTML = '';
  items.forEach((it) => {
    const cell = document.createElement('div');
    cell.className = 'stat-cell';
    const icon = document.createElement('div');
    icon.className = 'stat-icon';
    icon.textContent = it.icon;
    const val = document.createElement('div');
    val.className = 'stat-value';
    val.textContent = String(it.value);
    const label = document.createElement('div');
    label.className = 'stat-label';
    label.textContent = it.label;
    cell.append(icon, val, label);
    rel.statGrid.appendChild(cell);
  });

  const pct = learnedCount ? Math.round((s.mastered / learnedCount) * 100) : 0;
  rel.masterBarFill.style.width = `${pct}%`;
  rel.masterBarLabel.textContent = `已掌握 ${s.mastered} / ${learnedCount}（${pct}%）`;
}

/* ============ 事件绑定 ============ */

rel.startBtn.addEventListener('click', startReview);
rel.revealBtn.addEventListener('click', revealAnswer);
rel.rememberBtn.addEventListener('click', () => grade(true));
rel.forgetBtn.addEventListener('click', () => grade(false));
rel.revDoneBtn.addEventListener('click', backToStart);
rel.clearBtn.addEventListener('click', () => {
  Storage.clearWrong();
  refreshReviewStart();
});
if (rel.goReviewBtn) {
  rel.goReviewBtn.addEventListener('click', () => showView('review'));
}

/* ============ 启动（等待词库异步加载完成） ============ */

(function init() {
  if (state.words && state.words.length) {
    updateBadge();
    return;
  }
  const timer = setInterval(() => {
    if (state.words && state.words.length) {
      clearInterval(timer);
      updateBadge();
    }
  }, 120);
})();
