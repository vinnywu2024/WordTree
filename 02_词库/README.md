# 词库说明

## 两套教材

- `pep_g3`：人教版 PEP（三年级起点），3–6 年级共 8 册
- `sl_g1`：人教版新起点（一年级起点），1–6 年级共 12 册

同一个单词在两套教材中出现时，只建一条记录，在 `textbook_refs` 中挂多个出处。

## 单词记录字段

| 字段 | 含义 |
| --- | --- |
| `id` | 唯一标识，一般用单词原形 |
| `word` | 单词 |
| `phonetic` | 音标 |
| `pos` | 词性 |
| `meaning` | 中文释义 |
| `image` | 配图（emoji 或 CC0 素材路径） |
| `spell` | 字母数组，用于显示与逐字母拼读；普通单词存小写，缩写词按实际书写（如 TV 存 `["T","V"]`），朗读时统一转小写 |
| `examples` | 2 个例句（英文 + 中文），自编或开源来源 |
| `textbook_refs` | 教材出处（教材、年级、册、单元） |
| `relations.sound` | 发音关联（押韵/音近） |
| `relations.topic` | 主题关联（词义词群） |
| `relations.morph` | 词形关联（词根/词缀/派生） |
| `source` | 例句与配图来源，用于开源合规标注 |

样例见 `sample_words.json`。

## 数据文件与构建流程

```
raw/             事实层：各册按单元列单词（拼写+教材归属，多源核对）
overrides.json   人工覆盖：按字段修正音标/词性/释义
morph_pairs.json 人工审核的词形关系白名单（派生/复合/不规则变形）
```

两阶段零依赖构建（在项目根目录执行）：

```bash
# 1. 合并 raw + ECDICT(MIT)，生成 words.json（音标规范化、词组拼接）
ECDICT_PATH=<ecdict.csv 路径> node tools/build_wordlib.js
# 2. 在全量词汇上计算知识树，回填 relations
node tools/build_relations.js
```

报告分别输出到 `04_测试/词库构建报告.md` 与 `04_测试/知识树关联报告.md`。

### 关联项结构

`relations` 三类（sound/topic/morph）均为对象数组：`{ "id": "目标词", "reason": "关联理由" }`。

- sound：同音词 + 闭韵脚押韵（元音后带辅音，如 cat/fat/hat），每词上限 8。
- topic：同教材单元词群，每词上限 12。
- morph：以 `morph_pairs.json` 白名单为准，避免纯字符串规则的假阳性。
- 关联在三上~五下全量 585 词上统一计算；目标词是否已学由前端按学习进度加锁。
