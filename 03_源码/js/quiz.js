/**
 * WordTree M3：测试判分 + 错词本
 * 四种题型混合（看英选义 / 看义选英 / 听音选词 / 字母拼写），
 * 范围为当前学习进度内已学词，随机出题、即时判分；
 * 答错自动收录错词本，数据经 Storage 落 localStorage，为 M4 SRS 预留字段。
 * 复用 app.js 的 state / isLearned / findWord / tts，以及全局 Storage。
 */

const TYPES = [
  { key: 'en2zh', label: '看英选义' },
  { key: 'zh2en', label: '看义选英' },
  { key: 'listen', label: '听音选词' },
  { key: 'spell', label: '字母拼写' },
];

const QUIZ_SIZE = 20;

const quiz = {
  questions: [],
  index: 0,
  correct: 0,
  answered: false,
  byType: {},
};

const qel = {
  // 面板
  start: document.getElementById('quizStart'),
  doing: document.getElementById('quizDoing'),
  result: document.getElementById('quizResult'),
  poolInfo: document.getElementById('quizPoolInfo'),
  startBtn: document.getElementById('startQuizBtn'),
  // 答题
  index: document.getElementById('quizIndex'),
  total: document.getElementById('quizTotal'),
  typeLabel: document.getElementById('quizTypeLabel'),
  question: document.getElementById('quizQuestion'),
  options: document.getElementById('quizOptions'),
  spellBox: document.getElementById('quizSpellBox'),
  spellInput: document.getElementById('quizSpellInput'),
  spellSubmit: document.getElementById('quizSpellSubmit'),
  feedback: document.getElementById('quizFeedback'),
  nextBtn: document.getElementById('quizNextBtn'),
  // 结算
  score: document.getElementById('quizScore'),
  summary: document.getElementById('quizSummary'),
  againBtn: document.getElementById('quizAgainBtn'),
  goReviewBtn: document.getElementById('quizGoReviewBtn'),
};

/* ============ 工具 ============ */

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 取第一义项作为简洁中文释义
function shortZh(w) {
  const first = (w.meaning || '').split('\n').map((s) => s.trim()).filter(Boolean)[0];
  return first || w.id;
}

// 拼写判分规范化：忽略首尾空格、大小写与重复空格
function normSpell(s) {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function learnedPool() {
  return state.words.filter(isLearned);
}

/* ============ 出题 ============ */

function buildQuestions() {
  const pool = learnedPool();
  const total = Math.min(QUIZ_SIZE, pool.length);

  // 四种题型均衡分配题量，余数分给前三类
  const base = Math.floor(total / TYPES.length);
  const quotas = TYPES.map((t, i) => base + (i < total % TYPES.length ? 1 : 0));

  const questions = [];
  TYPES.forEach((t, ti) => {
    const order = shuffle(pool); // 每题型独立打乱，保证同题型内不重复
    for (let k = 0; k < quotas[ti]; k += 1) {
      const target = order[k];
      questions.push({ type: t.key, word: target, options: makeOptions(t.key, target, pool) });
    }
  });

  return shuffle(questions);
}

// 选择题生成 4 个选项（含正确项），返回 {text, correct} 数组
function makeOptions(type, target, pool) {
  const getText = (w) => (type === 'en2zh' ? shortZh(w) : w.word);
  const correctText = getText(target);
  const seen = new Set([correctText]);
  const distractors = [];

  for (const w of shuffle(pool)) {
    if (w.id === target.id) continue;
    const text = getText(w);
    if (seen.has(text)) continue;
    seen.add(text);
    distractors.push(text);
    if (distractors.length === 3) break;
  }

  return shuffle([
    { text: correctText, correct: true },
    ...distractors.map((text) => ({ text, correct: false })),
  ]);
}

/* ============ 面板切换 ============ */

function showPanel(name) {
  qel.start.classList.toggle('hidden', name !== 'start');
  qel.doing.classList.toggle('hidden', name !== 'doing');
  qel.result.classList.toggle('hidden', name !== 'result');
}

function refreshStartPanel() {
  const n = learnedPool().length;
  qel.poolInfo.textContent = `当前进度内已学单词 ${n} 个`;
  qel.startBtn.disabled = n === 0;
  showPanel('start');
}

/* ============ 答题渲染 ============ */

function startQuiz() {
  const questions = buildQuestions();
  if (!questions.length) return;
  quiz.questions = questions;
  quiz.index = 0;
  quiz.correct = 0;
  quiz.byType = {};
  TYPES.forEach((t) => { quiz.byType[t.key] = { correct: 0, total: 0 }; });
  showPanel('doing');
  renderQuestion();
}

function renderQuestion() {
  const q = quiz.questions[quiz.index];
  quiz.answered = false;
  qel.index.textContent = String(quiz.index + 1);
  qel.total.textContent = String(quiz.questions.length);
  qel.typeLabel.textContent = TYPES.find((t) => t.key === q.type).label;
  qel.feedback.textContent = '';
  qel.feedback.className = 'quiz-feedback';
  qel.nextBtn.classList.add('hidden');

  qel.question.innerHTML = '';
  qel.options.innerHTML = '';
  qel.spellBox.classList.add('hidden');

  const speakBtn = document.createElement('button');
  speakBtn.type = 'button';
  speakBtn.className = 'speak-mini';
  speakBtn.textContent = '🔊';
  speakBtn.addEventListener('click', () => {
    tts.cancel();
    tts.speak(q.word.word, { rate: 0.85 });
  });

  if (q.type === 'en2zh') {
    const word = document.createElement('div');
    word.className = 'q-big';
    word.textContent = q.word.word;
    qel.question.appendChild(word);
    qel.question.appendChild(speakBtn);
    renderOptions(q);
  } else if (q.type === 'zh2en') {
    const zh = document.createElement('div');
    zh.className = 'q-big';
    zh.textContent = shortZh(q.word);
    qel.question.appendChild(zh);
    renderOptions(q);
  } else if (q.type === 'listen') {
    const tip = document.createElement('div');
    tip.className = 'q-tip';
    tip.textContent = '听发音，选单词';
    qel.question.appendChild(tip);
    qel.question.appendChild(speakBtn);
    renderOptions(q);
    tts.cancel();
    tts.speak(q.word.word, { rate: 0.85 }); // 自动播放
  } else {
    const zh = document.createElement('div');
    zh.className = 'q-big';
    zh.textContent = shortZh(q.word);
    qel.question.appendChild(zh);
    qel.question.appendChild(speakBtn);
    qel.spellBox.classList.remove('hidden');
    qel.spellInput.value = '';
    qel.spellInput.disabled = false;
    qel.spellSubmit.disabled = false;
    setTimeout(() => qel.spellInput.focus(), 50);
    tts.cancel();
    tts.speak(q.word.word, { rate: 0.85 });
  }
}

function renderOptions(q) {
  q.options.forEach((opt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'option';
    btn.textContent = opt.text;
    btn.addEventListener('click', () => judgeChoice(q, btn, opt));
    qel.options.appendChild(btn);
  });
}

/* ============ 判分 ============ */

function judgeChoice(q, btn, opt) {
  if (quiz.answered) return;
  quiz.answered = true;
  qel.options.querySelectorAll('.option').forEach((b) => {
    b.disabled = true;
  });

  const isRight = opt.correct;
  if (isRight) {
    btn.classList.add('correct');
  } else {
    btn.classList.add('wrong');
    // 标出正确项
    qel.options.querySelectorAll('.option').forEach((b) => {
      const o = q.options.find((x) => x.text === b.textContent);
      if (o && o.correct) b.classList.add('correct');
    });
  }
  recordResult(q, isRight);
}

function judgeSpell(q) {
  if (quiz.answered) return;
  const value = qel.spellInput.value;
  if (!value.trim()) return;
  quiz.answered = true;
  qel.spellInput.disabled = true;
  qel.spellSubmit.disabled = true;
  const isRight = normSpell(value) === normSpell(q.word.word);
  recordResult(q, isRight);
}

function recordResult(q, isRight) {
  // 看英选义反馈中文释义，其余题型反馈英文单词
  const answerText = q.type === 'en2zh' ? shortZh(q.word) : q.word.word;
  quiz.byType[q.type].total += 1;
  if (isRight) {
    quiz.correct += 1;
    quiz.byType[q.type].correct += 1;
    Storage.recordRight(q.word.id);
    qel.feedback.textContent = '✅ 答对了！';
    qel.feedback.classList.add('ok');
  } else {
    Storage.recordWrong(q.word.id, q.type);
    qel.feedback.textContent = `❌ 正确答案：${answerText}`;
    qel.feedback.classList.add('bad');
  }
  qel.nextBtn.classList.remove('hidden');
}

function nextQuestion() {
  quiz.index += 1;
  tts.cancel();
  if (quiz.index >= quiz.questions.length) {
    renderResult();
  } else {
    renderQuestion();
  }
}

/* ============ 结算 ============ */

function renderResult() {
  const total = quiz.questions.length;
  const pct = Math.round((quiz.correct / total) * 100);
  qel.score.textContent = `${quiz.correct} / ${total} 题正确，得分 ${pct} 分`;

  qel.summary.innerHTML = '';
  TYPES.forEach((t) => {
    const r = quiz.byType[t.key];
    if (!r.total) return;
    const row = document.createElement('p');
    row.className = 'summary-row';
    row.textContent = `${t.label}：对 ${r.correct} / ${r.total}`;
    qel.summary.appendChild(row);
  });

  Storage.addHistory({
    date: new Date().toISOString(),
    total,
    correct: quiz.correct,
    score: pct,
    byType: quiz.byType,
  });

  showPanel('result');
}

/* ============ 事件绑定（测试流程；导航与复习队列由 review.js 负责） ============ */

qel.startBtn.addEventListener('click', startQuiz);
qel.nextBtn.addEventListener('click', nextQuestion);
qel.againBtn.addEventListener('click', startQuiz);
qel.spellSubmit.addEventListener('click', () => {
  qel.spellSubmit.disabled = true;
  judgeSpell(quiz.questions[quiz.index]);
});
qel.spellInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') judgeSpell(quiz.questions[quiz.index]);
});
