/**
 * 词库批量构建脚本（零依赖，Node >= 16）
 * 输入：02_词库/raw/*.json（事实层：教材/册/单元/单词）
 * 依赖：ECDICT CSV（MIT），路径通过环境变量 ECDICT_PATH 传入
 * 输出：03_源码/data/words.json（应用消费）+ 04_测试/词库构建报告.md
 * 用法：ECDICT_PATH=/path/to/ecdict.csv node tools/build_wordlib.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, '02_词库/raw');
const OVERRIDES_PATH = path.join(ROOT, '02_词库/overrides.json');
const ENRICH_DIR = path.join(ROOT, '02_词库/enrich');
const EMOJI_PATH = path.join(ENRICH_DIR, 'emoji_map.json');
const EXAMPLES_ENRICH_PATH = path.join(ENRICH_DIR, 'examples.json');
const TOPIC_GROUPS_PATH = path.join(ENRICH_DIR, 'topic_groups.json');
const OUT_PATH = path.join(ROOT, '03_源码/data/words.json');
const REPORT_PATH = path.join(ROOT, '04_测试/词库构建报告.md');
const ECDICT_PATH = process.env.ECDICT_PATH;

if (!ECDICT_PATH || !fs.existsSync(ECDICT_PATH)) {
  console.error('请通过环境变量指定 ECDICT CSV：ECDICT_PATH=/path/to/ecdict.csv node tools/build_wordlib.js');
  process.exit(1);
}

/* ============ RFC4180 CSV 解析 ============ */

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function loadECDICT() {
  const raw = fs.readFileSync(ECDICT_PATH, 'utf8');
  const rows = parseCSV(raw);
  const header = rows[0];
  const map = new Map();
  for (let i = 1; i < rows.length; i += 1) {
    const obj = {};
    header.forEach((h, j) => {
      obj[h] = rows[i][j] || '';
    });
    map.set(obj.word.toLowerCase().trim(), obj);
  }
  return map;
}

/* ============ 字段处理 ============ */

// 从 ECDICT translation 首行提取词性与简短中文释义
function parseTranslation(translation) {
  const firstLine = translation.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
  const m = firstLine.match(/^((?:n|v|vt|vi|adj|a|adv|pron|art|num|prep|conj|int|modal|aux)\.\s*)/);
  let pos = '';
  let rest = firstLine;
  if (m) {
    pos = m[1].trim();
    rest = firstLine.slice(m[1].length);
  }
  // 取第一个分隔符前的核心释义，避免小学卡片过长
  const meaning = rest.split(/[,，;；]/)[0].trim();
  return { pos, meaning };
}

function buildSpell(word) {
  if (word.includes(' ')) return []; // 词组不做逐字母拼读
  return word.replace(/[^a-zA-Z]/g, '').split('');
}

// ECDICT 音标转为标准 IPA 字符
function normalizePhonetic(p) {
  return p
    .replace(/ә/g, 'ə')
    .replace(/є/g, 'e')
    .replace(/ε/g, 'ɛ')
    .replace(/'/g, 'ˈ')
    .replace(/[ˊ´ʹ]/g, 'ˈ')
    .replace(/,/g, 'ˌ')
    .replace(/:/g, 'ː')
    .replace(/\xa0/g, ' ')
    .replace(/\^/g, 'ɡ')
    // 句点：句点+空格是多发音分隔，单独句点是次重音
    .replace(/\.\s+/g, '; ')
    .replace(/\./g, 'ˌ')
    // ECDICT 简化音标 → 标准 IPA：先处理三元音，避免后续双元音规则误伤
    .replace(/auə/g, 'aʊə')
    .replace(/aiə/g, 'aɪə')
    .replace(/ɒː/g, 'ɔː')
    .replace(/əː/g, 'ɜː')
    .replace(/ou/g, 'əʊ')
    .replace(/əu/g, 'əʊ')
    .replace(/əj/g, 'əʊ')
    .replace(/ei/g, 'eɪ')
    .replace(/ai/g, 'aɪ')
    .replace(/au/g, 'aʊ')
    .replace(/ɔi/g, 'ɔɪ')
    .replace(/ɒi/g, 'ɔɪ')
    .replace(/iə/g, 'ɪə')
    .replace(/uə/g, 'ʊə')
    .replace(/hw/g, 'w');
}

// 词组缺直出音标时，用组成词音标拼接；任一组成词缺失则返回空
function composePhonetic(phrase) {
  const pieces = [];
  for (const part of phrase.split(/[\s-]+/)) {
    const clean = part.replace(/[^a-zA-Z']/g, '').toLowerCase();
    const e = ecdict.get(clean);
    if (!e || !e.phonetic) return '';
    pieces.push(normalizePhonetic(e.phonetic));
  }
  return `/${pieces.join(' ')}/`;
}

/* ============ 主流程 ============ */

const ecdict = loadECDICT();
const rawFiles = fs.readdirSync(RAW_DIR).filter((f) => f.endsWith('.json'));
const wordMap = new Map();
const missingInECDICT = [];

rawFiles.forEach((file) => {
  const book = JSON.parse(fs.readFileSync(path.join(RAW_DIR, file), 'utf8'));
  book.units.forEach((u) => {
    u.words.forEach((rawWord) => {
      const key = rawWord.toLowerCase().trim();
      const entry = ecdict.get(key);
      if (!entry && !missingInECDICT.includes(rawWord)) {
        missingInECDICT.push(rawWord);
      }

      const ref = {
        textbook: book.textbook,
        grade: book.grade,
        volume: book.volume,
        unit: u.unit,
      };

      if (!wordMap.has(key)) {
        const { pos, meaning } = entry ? parseTranslation(entry.translation) : { pos: '', meaning: '' };
        let phonetic = entry && entry.phonetic ? `/${normalizePhonetic(entry.phonetic)}/` : '';
        if (!phonetic && /[\s-]/.test(rawWord)) phonetic = composePhonetic(rawWord);
        wordMap.set(key, {
          id: key,
          word: rawWord,
          phonetic,
          pos,
          meaning,
          image: '',
          spell: buildSpell(rawWord),
          examples: [],
          textbook_refs: [ref],
          relations: { sound: [], topic: [], morph: [] },
          source: { ecdict: 'MIT', examples: '待补', image: '待补' },
        });
      } else {
        const rec = wordMap.get(key);
        const exists = rec.textbook_refs.some(
          (r) => r.textbook === ref.textbook && r.grade === ref.grade && r.unit === ref.unit
        );
        if (!exists) rec.textbook_refs.push(ref);
      }
    });
  });
});

// 人工覆盖：教材语境特定释义、缺失音标等，按字段合并
let overrides = {};
if (fs.existsSync(OVERRIDES_PATH)) {
  overrides = JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf8'));
}
const overridden = [];
Object.entries(overrides).forEach(([key, patch]) => {
  const rec = wordMap.get(key.toLowerCase());
  if (rec) {
    Object.assign(rec, patch);
    overridden.push(key);
  }
});

/* ============ 原创增强层：emoji / 例句 / 主题标签（可选文件，缺失即跳过） ============ */
function loadJsonIfExists(p) {
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
}
const emojiMap = loadJsonIfExists(EMOJI_PATH);
const examplesEnrich = loadJsonIfExists(EXAMPLES_ENRICH_PATH);
const topicGroups = loadJsonIfExists(TOPIC_GROUPS_PATH);
// 反转 大类->词 为 词->[大类]
const topicTagsReverse = new Map();
Object.entries(topicGroups).forEach(([tag, cfg]) => {
  (cfg.words || []).forEach((id) => {
    if (!topicTagsReverse.has(id)) topicTagsReverse.set(id, []);
    topicTagsReverse.get(id).push(tag);
  });
});
let emojiCount = 0;
let exampleCount = 0;
let tagCount = 0;

for (const rec of wordMap.values()) {
  if (emojiMap[rec.id]) {
    rec.image = `emoji:${emojiMap[rec.id]}`;
    rec.source.image = '原创 emoji';
    emojiCount += 1;
  }
  if (Array.isArray(examplesEnrich[rec.id]) && examplesEnrich[rec.id].length) {
    rec.examples = examplesEnrich[rec.id].slice(0, 2);
    rec.source.examples = '原创自编';
    exampleCount += 1;
  }
  if (topicTagsReverse.has(rec.id)) {
    rec.topic_tags = topicTagsReverse.get(rec.id);
    tagCount += 1;
  }
}

const words = Array.from(wordMap.values()).sort((a, b) => a.id.localeCompare(b.id));
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(
  OUT_PATH,
  JSON.stringify({ schema_version: '1.0', generated_at: new Date().toISOString().slice(0, 10), words }, null, 2)
);

/* ============ 构建报告 ============ */

const noExample = words.filter((w) => w.examples.length === 0).length;
const noImage = words.filter((w) => !w.image).length;
const finalMissingPhonetic = words.filter((w) => !w.phonetic).map((w) => w.word);
const report = [
  '# 词库构建报告',
  '',
  `- 生成时间：${new Date().toISOString().slice(0, 10)}`,
  `- 原始词表文件：${rawFiles.length} 个（${rawFiles.join('，')}）`,
  `- 去重后单词总数：${words.length}`,
  `- 待补例句：${noExample} 个；待补配图：${noImage} 个`,
  '',
  `## ECDICT 未命中（${missingInECDICT.length}）`,
  ...(missingInECDICT.length ? missingInECDICT.map((w) => `- ${w}`) : ['- 无']),
  '',
  `## 人工覆盖（${overridden.length}）`,
  ...(overridden.length ? overridden.map((w) => `- ${w}`) : ['- 无']),
  '',
  '## 原创增强层覆盖',
  `- emoji 配图：${emojiCount}/${words.length}；原创例句：${exampleCount}/${words.length}；主题标签：${tagCount}/${words.length}`,
  '',
  `## 最终音标缺失（${finalMissingPhonetic.length}）`,
  ...(finalMissingPhonetic.length ? finalMissingPhonetic.map((w) => `- ${w}`) : ['- 无']),
  '',
  '## 音标口径说明',
  '- 音标在 ECDICT（MIT）基础上经 normalizePhonetic 规范化：双元音（如 ei→eɪ、ai→aɪ、au→aʊ、ou/əu→əʊ）、长元音（əː→ɜː、ɒː→ɔː）、辅音（^→ɡ）、重音（.→次重音、wh→w）已统一为标准 IPA。',
  '- 短元音采用宽式标注：闭音节中的 ɪ 可能写作 i、ʊ 可能写作 u（如 finish、book），不影响认读；精确发音以 App 内 TTS 朗读为准。',
  '- 词组音标由组成词音标自动拼接；多发音用分号分隔。',
  '',
].join('\n');
fs.writeFileSync(REPORT_PATH, report);

console.log(`构建完成：${words.length} 个单词 -> ${path.relative(ROOT, OUT_PATH)}`);
console.log(`未命中 ${missingInECDICT.length}，最终音标缺失 ${finalMissingPhonetic.length}`);
