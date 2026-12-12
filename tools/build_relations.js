#!/usr/bin/env node
/**
 * build_relations.js —— WordTree 知识树关联构建
 *
 * 在全量 words.json 上统一计算三类关联并回填 relations：
 *   sound  发音关联：同音词 + 尾韵押韵（基于音标）
 *   topic  主题关联：同教材单元词群（同册同单元）
 *   morph  词形关联：后缀派生 / 屈折变化（基于拼写规则）
 *
 * 零依赖。流程：先 build_wordlib 生成 words.json，再运行本脚本回填。
 * 关联项结构：{ id, reason }
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WORDS_PATH = path.join(ROOT, '03_源码/data/words.json');
const REL_REPORT = path.join(ROOT, '04_测试/知识树关联报告.md');

const data = JSON.parse(fs.readFileSync(WORDS_PATH, 'utf8'));
const words = data.words;
const byId = new Map(words.map((w) => [w.id, w]));
const idSet = new Set(words.map((w) => w.id));

// 双向关联收集：key -> { sound:Map, topic:Map, morph:Map }，用 Map 去重并保留 reason
const buckets = new Map(words.map((w) => [w.id, {
  sound: new Map(),
  topic: new Map(),
  morph: new Map(),
}]));

function addRel(kind, a, b, reason) {
  if (a === b || !idSet.has(a) || !idSet.has(b)) return;
  if (!buckets.get(a)[kind].has(b)) buckets.get(a)[kind].set(b, reason);
  if (!buckets.get(b)[kind].has(a)) buckets.get(b)[kind].set(a, reason);
}

/* ===================== 1. morph 词形关联 ===================== */

// morph 采用人工审核白名单，避免纯字符串规则的假阳性（如 see→seed、he→her）
const MORPH_PAIRS_PATH = path.join(ROOT, '02_词库/morph_pairs.json');
const morphPairs = JSON.parse(fs.readFileSync(MORPH_PAIRS_PATH, 'utf8')).pairs;
for (const { a, b, reason } of morphPairs) {
  addRel('morph', a, b, reason); // addRel 内部会校验两词存在性并双向写入
}

/* ===================== 2. sound 发音关联 ===================== */

const VOWEL_CHARS = new Set(['i', 'u', 'e', 'ə', 'ɔ', 'æ', 'ɒ', 'ɑ', 'ɜ', 'ɪ', 'ʊ', 'ɛ', 'a', 'o']);

// 取第一个发音，去斜杠/重音/括号可选音
function cleanPhonetic(w) {
  if (!w.phonetic) return '';
  let body = w.phonetic.split(';')[0].trim();
  body = body.replace(/^\/|\/$/g, '').replace(/[ˈˌ]/g, '').replace(/\(r\)/g, 'r');
  return body.trim();
}

// 取韵脚：最后一个元音组的起点到结尾
function rime(body) {
  let lastVowelStart = -1;
  for (let i = 0; i < body.length; i += 1) {
    if (VOWEL_CHARS.has(body[i])) {
      if (lastVowelStart === -1 || !VOWEL_CHARS.has(body[i - 1])) lastVowelStart = i;
    }
  }
  return lastVowelStart === -1 ? '' : body.slice(lastVowelStart);
}

// 闭韵脚：元音组之后必须还有真正的辅音（排除 -ə/-i/-iː 等纯元音尾的开放大组）
function isClosedRime(r) {
  let lastVowelIdx = -1;
  for (let i = 0; i < r.length; i += 1) {
    if (VOWEL_CHARS.has(r[i])) lastVowelIdx = i;
  }
  if (lastVowelIdx === -1) return false;
  return /[bdfɡhjklmnprstvwzðŋʃʒθ]/.test(r.slice(lastVowelIdx + 1));
}

// 同音词（整个音标相同）与押韵（闭韵脚相同）
const homophoneGroups = new Map(); // body -> [ids]
const rimeGroups = new Map();      // rime -> [ids]

for (const w of words) {
  if (w.id.includes(' ')) continue;
  const body = cleanPhonetic(w);
  if (!body) continue;

  if (!homophoneGroups.has(body)) homophoneGroups.set(body, []);
  homophoneGroups.get(body).push(w.id);

  const r = rime(body);
  if (r && body.length <= 6 && isClosedRime(r)) { // 仅短词的闭韵脚参与押韵
    if (!rimeGroups.has(r)) rimeGroups.set(r, []);
    rimeGroups.get(r).push(w.id);
  }
}

let soundCount = 0;
for (const [, ids] of homophoneGroups) {
  if (ids.length > 1) {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        addRel('sound', ids[i], ids[j], '同音词');
        soundCount += 1;
      }
    }
  }
}
for (const [r, ids] of rimeGroups) {
  if (ids.length > 1) {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        addRel('sound', ids[i], ids[j], `押韵 /${r}/`);
        soundCount += 1;
      }
    }
  }
}

/* ===================== 3. topic 主题关联（同单元） ===================== */

const unitGroups = new Map(); // 单元key -> [ids]
for (const w of words) {
  for (const ref of w.textbook_refs) {
    const key = `${ref.grade}${ref.volume}-U${ref.unit}`;
    if (!unitGroups.has(key)) unitGroups.set(key, []);
    unitGroups.get(key).push(w.id);
  }
}

let topicCount = 0;
for (const [unitKey, ids] of unitGroups) {
  if (ids.length < 2) continue;
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      addRel('topic', ids[i], ids[j], `同单元 ${unitKey}`);
      topicCount += 1;
    }
  }
}

// 跨册同大类：把同主题大类的词（可能分布在不同册）关联，每词限量，补充同单元之外的词
const CROSS_TAG_LIMIT = 5;
const tagGroups = new Map();
for (const w of words) {
  for (const tag of w.topic_tags || []) {
    if (!tagGroups.has(tag)) tagGroups.set(tag, []);
    tagGroups.get(tag).push(w.id);
  }
}
for (const [tag, ids] of tagGroups) {
  const uniq = Array.from(new Set(ids));
  for (let i = 0; i < uniq.length; i += 1) {
    let added = 0;
    for (let j = 0; j < uniq.length && added < CROSS_TAG_LIMIT; j += 1) {
      if (j === i) continue;
      if (!buckets.get(uniq[i]).topic.has(uniq[j])) {
        addRel('topic', uniq[i], uniq[j], `同主题：${tag}`);
        added += 1;
      }
    }
  }
}

/* ===================== 回填并写回 ===================== */

const TOPIC_LIMIT = 12; // 同单元词较多，每词 topic 保留上限
const SOUND_LIMIT = 8;  // 每词发音关联上限
for (const w of words) {
  const b = buckets.get(w.id);
  const toList = (map) => Array.from(map, ([id, reason]) => ({ id, reason }));
  w.relations = {
    sound: toList(b.sound).slice(0, SOUND_LIMIT),
    topic: toList(b.topic).slice(0, TOPIC_LIMIT),
    morph: toList(b.morph),
  };
}

fs.writeFileSync(WORDS_PATH, JSON.stringify(data, null, 2));

/* ===================== 关联统计报告 ===================== */

const countKind = (kind) => words.reduce((n, w) => n + w.relations[kind].length, 0);
const withRel = words.filter((w) =>
  w.relations.sound.length + w.relations.topic.length + w.relations.morph.length > 0).length;

const report = [
  '# 知识树关联报告',
  '',
  `- 生成时间：${new Date().toISOString().slice(0, 10)}`,
  `- 词汇总量：${words.length}；有关联词的词：${withRel}`,
  '',
  '## 关联数量（双向边计数）',
  `- sound 发音关联：${countKind('sound')}（同音词 + 尾韵押韵）`,
  `- topic 主题关联：${countKind('topic')}（同单元，每词上限 ${TOPIC_LIMIT}）`,
  `- morph 词形关联：${countKind('morph')}（后缀派生/屈折）`,
  '',
  '## 关联项结构',
  '- `{ "id": "目标词", "reason": "关联理由" }`，按 sound/topic/morph 分组。',
  '- 关联在全量 6 册词汇上统一计算；目标词是否已学由前端按学习进度加锁。',
  '',
  '## 样例',
  ...['worker', 'cat', 'see', 'cloudy', 'mouse'].filter((id) => byId.has(id)).map((id) => {
    const w = byId.get(id);
    return `- **${id}**：` + JSON.stringify(w.relations, null, 0).replace(/\n/g, '');
  }),
  '',
].join('\n');

fs.writeFileSync(REL_REPORT, report);
console.log('知识树构建完成：');
console.log(`  sound=${countKind('sound')} topic=${countKind('topic')} morph=${countKind('morph')}；覆盖词 ${withRel}/${words.length}`);
