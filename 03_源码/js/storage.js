/**
 * WordTree 本地存储层：错词本（复习队列）+ 测试历史 + SRS 间隔复习
 * 数据全部保存在浏览器 localStorage，不上传。
 *
 * 复习卡片（错词本条目）字段：
 *   wrong/right     测试中累计答错/答对次数
 *   types           出错题型
 *   interval        当前间隔（天）
 *   due             下次到期时间（ISO）
 *   reps            连续答对次数（决定下一档间隔）
 *   lapses          忘记次数
 *   rstate          0=未纳入 1=复习中 2=已掌握
 */
const Storage = (() => {
  const WRONG_KEY = 'wordtree_wrong';
  const HISTORY_KEY = 'wordtree_quiz_history';
  const DAILY_KEY = 'wordtree_review_daily';

  // 答对后的间隔档位（天）；达到 MASTER_INTERVAL 即视为掌握
  const INTERVALS = [1, 2, 4, 7, 15, 30];
  const MASTER_INTERVAL = 15;

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function write(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      /* 隐私模式等写入失败时静默降级，不影响本次答题 */
    }
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function dateKey(d) {
    return d.toISOString().slice(0, 10);
  }

  function addDays(base, days) {
    const d = new Date(base);
    d.setDate(d.getDate() + days);
    return d;
  }

  function initCard(id) {
    return {
      id,
      wrong: 0,
      right: 0,
      first_wrong: nowIso(),
      last_wrong: nowIso(),
      types: [],
      interval: 0,
      due: null,
      reps: 0,
      lapses: 0,
      rstate: 0,
      last_reviewed: null,
    };
  }

  function bumpDaily() {
    const daily = read(DAILY_KEY, {});
    const key = dateKey(new Date());
    daily[key] = (daily[key] || 0) + 1;
    write(DAILY_KEY, daily);
  }

  return {
    /* ============ 错词本 / 复习队列 ============ */

    getWrongBook() {
      return read(WRONG_KEY, {});
    },

    // 测试答错：累计次数、记录题型，并确保进入复习队列、尽快到期
    recordWrong(id, type) {
      const book = read(WRONG_KEY, {});
      const entry = book[id] || initCard(id);
      const now = nowIso();
      entry.wrong += 1;
      entry.last_wrong = now;
      if (type && !entry.types.includes(type)) entry.types.push(type);
      entry.rstate = Math.max(entry.rstate, 1);
      entry.due = now; // 到期，可立即复习
      book[id] = entry;
      write(WRONG_KEY, book);
      return entry;
    },

    // 测试答对：仅当该词已在队列时累计，辅助判定掌握
    recordRight(id) {
      const book = read(WRONG_KEY, {});
      if (book[id]) {
        book[id].right += 1;
        write(WRONG_KEY, book);
      }
    },

    // 手动加入复习（如学习卡上的"加入复习"）
    addToReview(id) {
      const book = read(WRONG_KEY, {});
      const entry = book[id] || initCard(id);
      if (entry.rstate === 0) {
        entry.rstate = 1;
        entry.due = nowIso();
      }
      book[id] = entry;
      write(WRONG_KEY, book);
      return entry;
    },

    removeWrong(id) {
      const book = read(WRONG_KEY, {});
      delete book[id];
      write(WRONG_KEY, book);
    },

    clearWrong() {
      write(WRONG_KEY, {});
    },

    /* ============ SRS 复习评分 ============ */

    // remembered=true 间隔推进；false 重置为 1 天后再见
    gradeCard(id, remembered) {
      const book = read(WRONG_KEY, {});
      const card = book[id] || initCard(id);
      if (remembered) {
        card.reps += 1;
        const idx = Math.min(card.reps - 1, INTERVALS.length - 1);
        card.interval = INTERVALS[idx];
        card.rstate = card.interval >= MASTER_INTERVAL ? 2 : 1;
      } else {
        card.reps = 0;
        card.interval = 1;
        card.lapses += 1;
        card.rstate = 1;
      }
      card.due = addDays(new Date(), card.interval).toISOString();
      card.last_reviewed = nowIso();
      book[id] = card;
      write(WRONG_KEY, book);
      bumpDaily();
      return card;
    },

    // 到期卡片（due 不晚于现在），按到期时间升序
    getDueCards() {
      const now = Date.now();
      return Object.values(read(WRONG_KEY, {}))
        .filter((c) => c.rstate >= 1 && c.due && new Date(c.due).getTime() <= now)
        .sort((a, b) => new Date(a.due) - new Date(b.due));
    },

    /* ============ 测试历史 ============ */

    addHistory(rec) {
      const hist = read(HISTORY_KEY, []);
      hist.unshift(rec);
      write(HISTORY_KEY, hist.slice(0, 50));
    },

    getHistory() {
      return read(HISTORY_KEY, []);
    },

    /* ============ 统计 ============ */

    getDailyCount() {
      const daily = read(DAILY_KEY, {});
      return daily[dateKey(new Date())] || 0;
    },

    // learnedCount 由学习进度判定后传入
    getStats(learnedCount) {
      const cards = Object.values(read(WRONG_KEY, {}));
      const due = this.getDueCards().length;
      const reviewing = cards.filter((c) => c.rstate === 1).length;
      const mastered = cards.filter((c) => c.rstate === 2).length;

      const hist = read(HISTORY_KEY, []);
      const totalQ = hist.reduce((s, h) => s + (h.total || 0), 0);
      const correctQ = hist.reduce((s, h) => s + (h.correct || 0), 0);
      const accuracy = totalQ ? Math.round((correctQ / totalQ) * 100) : null;

      return {
        learned: learnedCount,
        reviewing,
        mastered,
        due,
        todayReviewed: this.getDailyCount(),
        accuracy,
        testCount: hist.length,
      };
    },
  };
})();
