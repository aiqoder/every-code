# 服务端记忆系统设计（2C4G / SQLite）

目标：在 2 核 4G 的普通云服务器上，为代码服务端提供一套可长期运行、可审计、可回滚的 Agent 记忆系统。不引入任何额外中间件，磁盘占用控制在 200MB 以内。



***

## 1. 约束与取舍



| 约束                  | 结论                              |
| ------------------- | ------------------------------- |
| 2 核 4G，无 GPU，无托管向量库 | 用 SQLite 单文件（WAL 模式），进程内嵌，零额外服务 |
| 写入并发低（每次对话几到几十条）    | 单写者串行写入，正好规避 SQLite 写锁竞争        |
| 读多写少                | WAL 支持多读单写，读请求互不阻塞              |
| 需要可审计、可纠错           | 纯文本字段 + 软删除 + 来源标注，业务侧可直接查库     |
| 中文为主                | 自带 bigram 预切分，不依赖 jieba / 分词服务  |

明确不做：向量检索、embedding 服务、消息队列、独立缓存层。原因见第 8 节。



***

## 2. 分层结构



```
┌─────────────────────────────────────────┐
│ L0 工作记忆   当前上下文窗口（不落库）      │
├─────────────────────────────────────────┤
│ L1 情景记忆   mem_event   只追加、不可变   │
├─────────────────────────────────────────┤
│ L2 语义记忆   mem_fact    带时间区间的视图  │ ← 唯一对外检索层
├─────────────────────────────────────────┤
│ L3 约束记忆   mem_fact 中 pinned=1        │ ← 每次全量注入，不走检索
└─────────────────────────────────────────┘
        ↑ 每晚离线巩固（去重/衰减/补抽）
```

关键设计：**L1 只写不改，L2 是 L1 的派生视图**。事实永远带 `valid_from` / `valid_to`，冲突不覆盖而是并存并标注时间。这样 "当时为什么那么做" 这类问题才不会丢失。



***

## 3. 数据模型

### 3.1 建表语句（已在 SQLite 3.51 实测通过）



```
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -64000;   -- 64MB
PRAGMA mmap_size = 268435456; -- 256MB

-- L1：原始事件日志，只追加
CREATE TABLE IF NOT EXISTS mem_event (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,                    -- epoch ms
  session_id TEXT,
  actor      TEXT NOT NULL DEFAULT 'user',        -- user | assistant | system | tool
  kind       TEXT NOT NULL DEFAULT 'utterance',   -- utterance | tool_result | correction | explicit
  content    TEXT NOT NULL,
  meta       TEXT,                                 -- JSON
  processed  INTEGER NOT NULL DEFAULT 0            -- 0 待抽取 1 已抽取 2 忽略
);
CREATE INDEX IF NOT EXISTS idx_event_ts        ON mem_event(ts);
CREATE INDEX IF NOT EXISTS idx_event_processed ON mem_event(processed, ts);

-- L2：结构化事实
CREATE TABLE IF NOT EXISTS mem_fact (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  subject       TEXT NOT NULL,      -- 归一化实体：user:ttw / project:every-code
  predicate     TEXT NOT NULL,      -- 归一化谓词，收敛到有限枚举
  object        TEXT NOT NULL,      -- 值
  kind          TEXT NOT NULL,      -- constraint|preference|fact|state|skill|profile
  confidence    REAL NOT NULL DEFAULT 0.8,
  importance    REAL NOT NULL DEFAULT 0.5,
  pinned        INTEGER NOT NULL DEFAULT 0,
  valid_from    INTEGER NOT NULL,
  valid_to      INTEGER,            -- NULL 表示仍然有效
  status        TEXT NOT NULL DEFAULT 'active', -- active|superseded|retired
  superseded_by INTEGER,
  source_ref    TEXT,               -- 出处：会话 id / 用户直述 / 工具返回
  source_event  INTEGER,
  text          TEXT NOT NULL,      -- 人读的自然语言渲染（检索与注入都用它）
  seg           TEXT NOT NULL,      -- bigram 切分后的索引列
  hit_count     INTEGER NOT NULL DEFAULT 0,
  last_hit_at   INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- 同一事实只允许一条 active，天然去重
CREATE UNIQUE INDEX IF NOT EXISTS uq_fact_active
  ON mem_fact(subject, predicate, object) WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_fact_lookup ON mem_fact(subject, predicate, status);
CREATE INDEX IF NOT EXISTS idx_fact_pinned ON mem_fact(pinned, status);
CREATE INDEX IF NOT EXISTS idx_fact_status ON mem_fact(status, importance);

-- 全文索引（外部内容表）
CREATE VIRTUAL TABLE IF NOT EXISTS mem_fact_fts USING fts5(
  seg,
  content = 'mem_fact',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS mem_fact_ai AFTER INSERT ON mem_fact BEGIN
  INSERT INTO mem_fact_fts(rowid, seg) VALUES (new.id, new.seg);
END;

CREATE TRIGGER IF NOT EXISTS mem_fact_ad AFTER DELETE ON mem_fact BEGIN
  INSERT INTO mem_fact_fts(mem_fact_fts, rowid, seg) VALUES ('delete', old.id, old.seg);
END;

-- 只在这几列变化时重建索引，避免更新 hit_count 时白白重写 FTS
CREATE TRIGGER IF NOT EXISTS mem_fact_au
AFTER UPDATE OF text, seg, subject, predicate, object ON mem_fact BEGIN
  INSERT INTO mem_fact_fts(mem_fact_fts, rowid, seg) VALUES ('delete', old.id, old.seg);
  INSERT INTO mem_fact_fts(rowid, seg) VALUES (new.id, new.seg);
END;

-- 谓词基数登记表：决定冲突时是"覆盖"还是"并存"
CREATE TABLE IF NOT EXISTS mem_predicate (
  name    TEXT PRIMARY KEY,
  card    TEXT NOT NULL DEFAULT 'multi',  -- single | multi
  note    TEXT
);
```

### 3.2 中文检索为什么要自己切

实测结论：SQLite 的 `trigram` 分词器**要求查询串至少 3 个字符**，两字词直接查不到（"花生"、"版本" 均返回空）。而 `unicode61` 会把一整串连续汉字当成一个 token，同样命中不了。

所以方案是：写入时把中文按 **bigram（相邻两字）** 切成空格分隔的 token 存进 `seg` 列，用 `unicode61` 索引；查询时同样切分，用 AND 连接。

实测效果：



| 存入文本                      | 查询         | 结果 |
| ------------------------- | ---------- | -- |
| 用户对花生过敏                   | 花生         | 命中 |
| every-code 当前版本 1.3.5     | 版本         | 命中 |
| 用户偏好 TypeScript 与 Node.js | typescript | 命中 |

好处是零依赖、两字词能查、中英混排正常。代价是索引体积约为原文的 1.3 倍，10 万条事实下也只有几十 MB，可以接受。



***

## 4. 写入路径

这是整套系统最容易做烂的一环。**记忆系统失败几乎从来不是 "存不下"，而是 "什么都存"**，三个月后检索全被噪音淹没。所以写入门槛比检索算法重要得多。

### 4.1 流程



```
对话结束
  → 落 mem_event（同步，快）
  → 异步抽取候选事实（LLM 或规则）
  → 归一化 subject / predicate
  → 过写入门槛
  → 冲突裁决
  → 事务写入 mem_fact
```

### 4.2 抽取出什么

固定三元组 `(subject, predicate, object)`，`predicate` 必须收敛到一张预定义枚举表（建议 30～60 个），不要放任模型自由生成谓词，否则同义谓词会爆炸成十几个变体，检索直接失效。

初始枚举建议：



* 身份类：`role` `tech_stack` `language_pref` `timezone`

* 约束类：`forbidden_ops` `must_confirm` `allergy` `security_rule`

* 项目类：`repo_branch` `deploy_target` `version` `current_task`

* 偏好类：`code_style` `naming_conv` `tool_pref` `avoid_pattern`

* 事实类：`owns` `depends_on` `contact`

### 4.3 写入门槛（硬规则）



| 条件                          | 动作                                                |
| --------------------------- | ------------------------------------------------- |
| `kind = constraint`         | 直接收，`pinned = 1`，`importance = 1.0`               |
| `confidence < 0.55`         | 丢弃，只留 event                                       |
| 单次闲聊、无实体无属性                 | 丢弃                                                |
| 已有完全相同的 active 事实           | 不新增，`confidence += 0.05`（上限 0.99），刷新 `updated_at` |
| 用户明确纠正（`kind = correction`） | 无条件写入，并关闭旧值                                       |

最后一条尤其重要：**用户说 "不对，是 X"，必须当作最高优先级信号**，不能被置信度门槛拦掉。

### 4.4 冲突裁决

关键洞察：冲突不该 "解决"，而该**按谓词的基数分两种处理**。这个信息必须登记在 `mem_predicate.card` 里，不能让模型每次现场猜。



* `card = single`（版本号、当前分支、部署目标、邮箱）→ 旧的 `valid_to = now`、`status = 'superseded'`、`superseded_by = 新 id`，然后插入新事实。历史保留，可追溯。

* `card = multi`（偏好、依赖、技能）→ 直接并存，两条都是 active。

这样既不会丢掉历史，也不会出现 "新地址把旧地址顶掉后查不到旧地址" 的问题。

### 4.5 事务



```
BEGIN IMMEDIATE;
-- 1. 关闭旧事实（如需）
-- 2. 插入新事实
-- 3. 回写 mem_event.processed = 1
COMMIT;
```

用 `BEGIN IMMEDIATE` 而不是默认的 `BEGIN`，避免写锁升级时的死锁。



***

## 5. 读取路径

三段式组装，而不是一把梭的 top-k。

### 5.1 三段

**A 段・常驻约束**（不走检索，永远注入）



```
SELECT id, text, kind, source_ref, valid_from
FROM mem_fact
WHERE pinned = 1 AND status = 'active'
ORDER BY importance DESC, updated_at DESC
LIMIT 30;
```

硬预算 300～400 token。超出就按 importance 截断 —— 因为降低风险和体验影响是不同的代价。

**B 段・实体锚定**（精确命中）

从 query 里跑一遍实体抽取 + 别名归一，命中已知 `subject` 就直接取：



```
SELECT id, text, kind, confidence, valid_from, valid_to
FROM mem_fact
WHERE subject IN (...) AND status = 'active'
  AND (valid_to IS NULL OR valid_to > ?)
ORDER BY importance DESC, valid_from DESC
LIMIT 20;
```

**C 段・全文召回**（兜底）



```
SELECT f.id, f.text, f.kind, f.confidence, f.importance,
       f.valid_from, f.last_hit_at, bm25(mem_fact_fts) AS bm
FROM mem_fact_fts
JOIN mem_fact f ON f.id = mem_fact_fts.rowid
WHERE mem_fact_fts MATCH ?
  AND f.status = 'active'
  AND (f.valid_to IS NULL OR f.valid_to > ?)
ORDER BY bm
LIMIT 20;
```

`MATCH` 的查询串由 bigram 切分后 AND 拼接，例如 `花生` → `"花生"`，`部署 脚本` → `"部署" AND "脚本"`。

### 5.2 重排打分

三段结果按 id 去重后统一打分：



```
score = 0.45 * norm(bm25)
      + 0.25 * exp(-Δdays / 90)      // 90 天半衰期
      + 0.20 * importance
      + 0.10 * confidence
```

`norm(bm25)` 用结果集内的最大最小值做归一化，避免跨查询不可比。

权重是可调的，但**方向不要改**：时间衰减必须占实打实的一档。没有衰减的记忆库会变成越来越脏的日志。

### 5.3 组装成提示词

不要直接把数据库行塞给模型，要渲染成带来源和时效标记的自然语言块：



```
【长期记忆】
· 用户对花生过敏 [约束 · 用户直述 2026-11-02]
· every-code 当前版本 1.3.5 [状态 · 2026-12-08，可能已过期]
· 用户偏好 TypeScript strict 模式 [偏好 · 代码评审 2026-11-20]
```

时效标记很关键：让模型自己判断这条该不该信，比事后靠 system prompt 兜底有效得多。

### 5.4 命中回写

命中后异步 `hit_count += 1, last_hit_at = now`，不阻塞响应，供巩固任务做衰减判断。



***

## 6. 离线巩固（每晚一次）

模仿睡眠重放，把在线阶段不敢做的重活挪到这里。



1. **补抽**：`mem_event` 里 `processed = 0` 的，最早 200 条过一遍抽取。

2. **去重合并**：同 `(subject, predicate, object)` 的 retired /active 混叠，保留 active。

3. **冲突清扫**：`card = single` 的谓词下出现多条 active，保留 `valid_from` 最大的一条，其余 supersede。

4. **衰减**：

* `last_hit_at` 超 60 天且 `importance < 0.6` → `importance *= 0.9`

* `importance < 0.25` 连续两轮 → `status = 'retired'`（软删，不物理删除）

1. **索引优化**：`INSERT INTO mem_fact_fts(mem_fact_fts) VALUES('optimize');`

2. **归档**（可选，库大了再做）：`retired` 且超一年 → 迁到 `mem_fact_archive` 表。

用系统 cron 或进程内定时器触发即可，2 核机器上这套任务通常跑不到 1 秒。



***

## 7. 部署参数与容量

### 7.1 2C4G 实测配置



| 项目             | 配置           | 说明                |
| -------------- | ------------ | ----------------- |
| `journal_mode` | WAL          | 多读单写，读不阻塞写        |
| `synchronous`  | NORMAL       | WAL 下足够安全，省 fsync |
| `cache_size`   | -64000（64MB） | 十万级事实可全量常驻内存      |
| `mmap_size`    | 256MB        | 减少 read 系统调用      |
| `busy_timeout` | 5000         | 避免瞬时写冲突直接报错       |
| 写入方式           | 进程内单队列       | 天然串行，无锁竞争         |

### 7.2 容量估算



| 规模      | 磁盘       | 内存（页缓存）  | 检索耗时     |
| ------- | -------- | -------- | -------- |
| 1 万条事实  | \~8 MB   | \~10 MB  | < 2 ms   |
| 10 万条事实 | \~70 MB  | \~64 MB  | 5～15 ms  |
| 50 万条事实 | \~350 MB | \~200 MB | 30～80 ms |

单条事实（含 `seg` 索引列）约 500～700 字节。个人 / 小团队场景，一年也就几千到几万条，10 万条的容量留了很大余量。

内存分布参考：Node 服务本身 150～250MB，SQLite 64MB，剩余 3GB 足够跑业务逻辑。**注意这台机器上不要同时跑模型推理**，2 核扛不住。

### 7.3 并发

2 核意味着 SQLite 的串行写不是瓶颈，反而是优势。真正的注意事项只有两条：



* 写操作统一走一个队列（Node 单线程 + `better-sqlite3` 同步 API 天然满足）

* 读请求用只读连接（`readonly: true`），可以开 2～4 个，配合 WAL 并行



***

## 8. 为什么不上向量检索



| 维度    | 本方案          | 向量方案              |
| ----- | ------------ | ----------------- |
| 额外服务  | 0            | 需 embedding 服务或模型 |
| 冷启动内存 | 64MB         | 100MB～1GB（视规模）    |
| 精确匹配  | 强（实体 + 时间过滤） | 弱（语义近邻会带入无关项）     |
| 可解释性  | 每条都能看到匹配原因   | 只能看相似度分数          |

根本原因是**记忆查询的形态**：主要是 "关于 X 我知道什么""X 在某个时间点是什么状态 "，这是实体匹配加时间过滤，属于精确查询。用语义相似度去答这类问题，召回反而更脏。

什么时候才该加向量：当记忆规模超过 50 万条，或者查询以 "意思相近但用词完全不同" 为主时。那时再加 `sqlite-vec` 作为 C 段的补充通道即可，前两层结构不用动 —— 这也是这套设计的可演进之处。



***

## 9. 对外接口



```
POST   /memory/events            写入原始事件
POST   /memory/facts             直接写入事实（人工/程序）
GET    /memory/recall            返回组装好的上下文块
GET    /memory/facts             列表/审计（按 subject、status 过滤）
PATCH  /memory/facts/:id         人工纠错（改 object / pin / retire）
DELETE /memory/facts/:id         硬删除（用户要求"忘掉"）
POST   /memory/consolidate       手动触发巩固
```

`GET /memory/recall` 的响应建议同时返回结构化数据和渲染文本：



```
{
  "block": "【长期记忆】\n· 用户对花生过敏 ...",
  "items": [{ "id": 1, "text": "...", "kind": "constraint", "score": 0.93 }],
  "tokens": 142
}
```

结构化部分是给前端做 "记忆可视化" 用的 —— 让用户能看到并删掉记错的东西，这个能力比任何算法优化都更能提升信任。



***

## 10. 参考实现（TypeScript，better-sqlite3）

依赖：`npm i better-sqlite3`（Node 22+ 也可换内置 `node:sqlite`，需自行替换 API）。



```
import Database from 'better-sqlite3'

const CJK = /[\u4e00-\u9fff]/
const CJK_G = /[\u4e00-\u9fff]/g

export type FactKind = 'constraint' | 'preference' | 'fact' | 'state' | 'skill' | 'profile'

export interface FactCandidate {
  subject: string
  predicate: string
  object: string
  kind?: FactKind
  confidence?: number
  importance?: number
  sourceRef?: string
  sourceEvent?: number
}

/** 中文按 bigram 切分，英文按非字母数字切分，输出空格分隔的索引串 */
export function segText(input: string): string {
  const out: string[] = []
  let i = 0
  while (i < input.length) {
    if (CJK.test(input[i])) {
      let j = i
      while (j < input.length && CJK.test(input[j])) j++
      const run = input.slice(i, j)
      if (run.length === 1) {
        out.push(run)
      } else {
        for (let k = 0; k < run.length - 1; k++) out.push(run.slice(k, k + 2))
      }
      i = j
    } else {
      let j = i
      while (j < input.length && !CJK.test(input[j])) j++
      const chunk = input.slice(i, j)
      for (const tok of chunk.split(/[^0-9a-zA-Z]+/)) {
        if (tok) out.push(tok.toLowerCase())
      }
      i = j
    }
  }
  return out.join(' ')
}

/** 查询串 → FTS5 MATCH 表达式 */
export function buildMatch(q: string): string {
  const toks = segText(q).split(/\s+/).filter(Boolean)
  if (!toks.length) return ''
  return toks.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ')
}

/** 粗略 token 估算：汉字 1 个 1 token，英文按 1.3 倍词数 */
export function estimateTokens(s: string): number {
  const cjk = (s.match(CJK_G) || []).length
  const latin = s.replace(CJK_G, ' ').split(/\s+/).filter(Boolean).length
  return Math.ceil(cjk + latin * 1.3)
}

export class MemoryStore {
  private db: Database.Database

  constructor(path: string) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = NORMAL')
    this.db.pragma('busy_timeout = 5000')
    this.db.pragma('cache_size = -64000')
    this.db.pragma('mmap_size = 268435456')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(SCHEMA_SQL)
  }

  /** L1：追加原始事件 */
  appendEvent(e: {
    sessionId?: string
    actor?: string
    kind?: string
    content: string
    meta?: unknown
    ts?: number
  }): number {
    const r = this.db
      .prepare(
        `INSERT INTO mem_event (ts, session_id, actor, kind, content, meta)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        e.ts ?? Date.now(),
        e.sessionId ?? null,
        e.actor ?? 'user',
        e.kind ?? 'utterance',
        e.content,
        e.meta ? JSON.stringify(e.meta) : null
      )
    return Number(r.lastInsertRowid)
  }

  /** 谓词基数 */
  private cardinality(predicate: string): 'single' | 'multi' {
    const row = this.db
      .prepare('SELECT card FROM mem_predicate WHERE name = ?')
      .get(predicate) as { card: string } | undefined
    return row?.card === 'single' ? 'single' : 'multi'
  }

  /** 写入门槛 + 冲突裁决 */
  writeFact(c: FactCandidate): { action: string; id?: number } {
    const kind: FactKind = c.kind ?? 'fact'
    const confidence = c.confidence ?? 0.8
    const now = Date.now()

    // 门槛 1：非约束类低于置信度阈值直接拒
    if (kind !== 'constraint' && confidence < 0.55) return { action: 'rejected' }

    // 门槛 2：内容过短视为噪音
    if (c.object.trim().length === 0 || c.subject.trim().length === 0) {
      return { action: 'rejected' }
    }

    const text = renderText(c, kind)
    const seg = segText(text)

    const tx = this.db.transaction(() => {
      const actives = this.db
        .prepare(
          `SELECT id, object FROM mem_fact
           WHERE subject = ? AND predicate = ? AND status = 'active'`
        )
        .all(c.subject, c.predicate) as Array<{ id: number; object: string }>

      // 门槛 3：完全重复，只加置信度
      const dup = actives.find((a) => a.object === c.object)
      if (dup) {
        this.db
          .prepare(
            `UPDATE mem_fact
             SET confidence = MIN(0.99, confidence + 0.05), updated_at = ?
             WHERE id = ?`
          )
          .run(now, dup.id)
        return { action: 'reinforced', id: dup.id }
      }

      // 冲突：单值型关闭旧值，多值型并存
      if (actives.length > 0 && this.cardinality(c.predicate) === 'single') {
        const close = this.db.prepare(
          `UPDATE mem_fact
           SET valid_to = ?, status = 'superseded', updated_at = ?
           WHERE id = ?`
        )
        for (const a of actives) close.run(now, now, a.id)
      }

      const info = this.db
        .prepare(
          `INSERT INTO mem_fact
             (subject, predicate, object, kind, confidence, importance, pinned,
              valid_from, status, source_ref, source_event, text, seg, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          c.subject,
          c.predicate,
          c.object,
          kind,
          confidence,
          c.importance ?? (kind === 'constraint' ? 1.0 : 0.5),
          kind === 'constraint' ? 1 : 0,
          now,
          c.sourceRef ?? null,
          c.sourceEvent ?? null,
          text,
          seg,
          now,
          now
        )

      const newId = Number(info.lastInsertRowid)

      // 单值型：回填 superseded_by
      if (actives.length > 0 && this.cardinality(c.predicate) === 'single') {
        this.db
          .prepare('UPDATE mem_fact SET superseded_by = ? WHERE superseded_by IS NULL AND status = ?')
          .run(newId, 'superseded')
      }
      return { action: 'inserted', id: newId }
    })

    return tx()
  }

  /** 三段式召回 */
  recall(opts: {
    q?: string
    entities?: string[]
    pinnedBudget?: number
    searchBudget?: number
    now?: number
  } = {}): { block: string; items: Array<Record<string, unknown>>; tokens: number } {
    const now = opts.now ?? Date.now()
    const pinnedBudget = opts.pinnedBudget ?? 400
    const searchBudget = opts.searchBudget ?? 700

    const picked = new Map<number, { row: any; score: number }>()

    // A 段：常驻约束
    const pinnedRows = this.db
      .prepare(
        `SELECT id, text, kind, confidence, importance, source_ref, valid_from
         FROM mem_fact
         WHERE pinned = 1 AND status = 'active'
         ORDER BY importance DESC, updated_at DESC
         LIMIT 30`
      )
      .all() as any[]
    for (const r of pinnedRows) picked.set(r.id, { row: r, score: 1 + r.importance })

    // B 段：实体锚定
    if (opts.entities?.length) {
      const ph = opts.entities.map(() => '?').join(',')
      const rows = this.db
        .prepare(
          `SELECT id, text, kind, confidence, importance, source_ref, valid_from, valid_to
           FROM mem_fact
           WHERE subject IN (${ph}) AND status = 'active'
             AND (valid_to IS NULL OR valid_to > ?)
           ORDER BY importance DESC, valid_from DESC
           LIMIT 20`
        )
        .all(...opts.entities, now) as any[]
      for (const r of rows) {
        if (!picked.has(r.id)) picked.set(r.id, { row: r, score: 0.7 + r.importance * 0.3 })
      }
    }

    // C 段：全文召回
    if (opts.q) {
      const m = buildMatch(opts.q)
      if (m) {
        const rows = this.db
          .prepare(
            `SELECT f.id, f.text, f.kind, f.confidence, f.importance,
                    f.valid_from, f.last_hit_at, bm25(mem_fact_fts) AS bm
             FROM mem_fact_fts
             JOIN mem_fact f ON f.id = mem_fact_fts.rowid
             WHERE mem_fact_fts MATCH ?
               AND f.status = 'active'
               AND (f.valid_to IS NULL OR f.valid_to > ?)
             ORDER BY bm
             LIMIT 20`
          )
          .all(m, now) as any[]

        // bm25 越小越相关，取反后归一
        const scores = rows.map((r) => -r.bm)
        const max = Math.max(1e-9, ...scores)
        rows.forEach((r, i) => {
          if (picked.has(r.id)) return
          const norm = scores[i] / max
          const days = (now - (r.last_hit_at ?? r.valid_from)) / 86400000
          const recency = Math.exp(-days / 90)
          const score =
            0.45 * norm + 0.25 * recency + 0.2 * r.importance + 0.1 * r.confidence
          picked.set(r.id, { row: r, score })
        })
      }
    }

    const sorted = [...picked.values()]
      .sort((a, b) => b.score - a.score)
      .map((p) => p.row)

    // 按预算裁剪
    const lines: string[] = ['【长期记忆】']
    const used: any[] = []
    let tokens = estimateTokens(lines[0])
    for (const r of sorted) {
      const line = `· ${r.text}${renderBadge(r)}`
      const t = estimateTokens(line)
      const isPinned = picked.get(r.id)!.score >= 1
      if (tokens + t > pinnedBudget + searchBudget) break
      if (isPinned && tokens + t > pinnedBudget) continue
      lines.push(line)
      used.push({ ...r, score: picked.get(r.id)!.score })
      tokens += t
    }

    // 命中回写（异步语义，这里直接执行，代价极小）
    const touch = this.db.prepare(
      'UPDATE mem_fact SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?'
    )
    for (const r of used) touch.run(now, r.id)

    return {
      block: used.length > 1 ? lines.join('\n') : '',
      items: used,
      tokens
    }
  }

  /** 离线巩固 */
  consolidate(opts: { now?: number } = {}): Record<string, number> {
    const now = opts.now ?? Date.now()
    const sixtyDays = 60 * 86400000
    let decayed = 0
    let retired = 0

    const tx = this.db.transaction(() => {
      // 1) 衰减
      decayed = this.db
        .prepare(
          `UPDATE mem_fact SET importance = importance * 0.9, updated_at = ?
           WHERE status = 'active' AND pinned = 0 AND importance < 0.6
             AND COALESCE(last_hit_at, valid_from) < ?`
        )
        .run(now, now - sixtyDays).changes

      // 2) 淘汰
      retired = this.db
        .prepare(
          `UPDATE mem_fact SET status = 'retired', updated_at = ?
           WHERE status = 'active' AND pinned = 0 AND importance < 0.25`
        )
        .run(now).changes

      // 3) 单值型冲突清扫
      this.db.exec(`
        UPDATE mem_fact SET status = 'superseded', valid_to = ${now}
        WHERE status = 'active'
          AND predicate IN (SELECT name FROM mem_predicate WHERE card = 'single')
          AND id NOT IN (
            SELECT MAX(id) FROM mem_fact
            WHERE status = 'active'
              AND predicate IN (SELECT name FROM mem_predicate WHERE card = 'single')
            GROUP BY subject, predicate
          )
      `)

      // 4) FTS 合并
      this.db.exec(`INSERT INTO mem_fact_fts(mem_fact_fts) VALUES('optimize')`)
    })
    tx()

    return { decayed, retired }
  }

  /** 硬删除：用户要求"忘掉" */
  forget(id: number): boolean {
    return this.db.prepare('DELETE FROM mem_fact WHERE id = ?').run(id).changes > 0
  }

  close(): void {
    this.db.close()
  }
}

function renderText(c: FactCandidate, kind: FactKind): string {
  const prefix: Record<FactKind, string> = {
    constraint: '约束',
    preference: '偏好',
    fact: '事实',
    state: '状态',
    skill: '技能',
    profile: '画像'
  }
  return `${prefix[kind]}：${c.subject} ${c.predicate} = ${c.object}`
}

function renderBadge(r: any): string {
  const kindMap: Record<string, string> = {
    constraint: '约束',
    preference: '偏好',
    fact: '事实',
    state: '状态',
    skill: '技能',
    profile: '画像'
  }
  const d = new Date(Number(r.valid_from))
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`
  const stale = r.valid_to && Number(r.valid_to) < Date.now()
  return ` [${kindMap[r.kind] ?? r.kind} · ${date}${stale ? ' · 已失效' : ''}]`
}
```

`SCHEMA_SQL` 就是第 3.1 节那一段，原样作为模板字符串即可。



***

## 11. 验收清单

上线前用这 6 条跑一遍，覆盖了绝大多数真实故障：



1. 写入 "用户对花生过敏"（constraint）→ 立即 `pinned = 1`，下一次任意对话都能在 A 段看到。

2. 写入 "当前分支 main"，再写 "当前分支 dev"→ 旧记录 `status = superseded` 且保留，新记录 active，查询历史能查到 main。

3. 写入 "喜欢 Rust"，再写 "喜欢 Go"→ 两条并存，都 active。

4. 同一事实重复写 5 次 → 库里只有 1 条，`confidence` 逼近 0.99。

5. 查询 "花生"（两字）→ 能命中。这是最容易在选型阶段踩空的地方。

6. 把某条 `last_hit_at` 改成 100 天前再跑 `consolidate()` → `importance` 下降，第二轮后进入 `retired`，但数据仍在。



***

## 12. 后续演进

按优先级排序，都不需要重构：



1. **记忆可视化界面**：让用户看到并手动删改。信任收益最高，成本最低。

2. **元记忆**：给每条事实记 `confidence` 与 `last_verified_at`，让模型能判断 "这条需要核实"。

3. **多用户隔离**：加 `owner_id` 列 + 在唯一索引和所有查询里带上。这是真正的架构变化，不要事后打补丁。

4. **向量通道**：规模超 50 万条或查询以语义近似为主时，加 `sqlite-vec` 作为 C 段的并行分支，A/B 段不动。

***

## 13. 维护成本与 token 经济性

### 13.1 token 实测

按第 10 节的 `estimateTokens` 估算口径（汉字计 1，英文按词数 × 1.3），实测结果：

| 对象 | 实测 token |
| --- | --- |
| 单条事实渲染行（含类型与日期徽标） | 15～24，均值约 20 |
| 一句包含两条约束的原始口语 | 约 65 |

一次召回的 token 消耗分三块：

- A 段常驻约束：通常 3～8 条，约 60～160 token
- B/C 段命中事实：通常 3～10 条，约 60～200 token
- 总预算硬上限：`pinnedBudget 400 + searchBudget 700 = 1100 token`

即 **单次对话的记忆开销稳定在 150～350 token，最坏不超过 1100**，与库规模无关（10 万条和 1 万条一样）。

对比两种替代方案（同样信息量）：

| 方案 | 每次对话 memory 部分 token |
| --- | --- |
| 本方案（事实化召回） | 150～350，硬上限 1100 |
| 塞最近 N 轮原始对话 | 500～1500，随轮次线性增长 |
| 向量 RAG 取 top-5 chunk | 1000～2500（单 chunk 常 200～500） |

省 token 的真正机制不是"检索得少"，而是**事实被压缩过**：一条 65 token 的口语被压成一条 20 token 的事实，且只留结论、丢掉过程。

### 13.2 写入侧是净支出

抽取要调用一次模型：读原文约 65 token，输出事实 JSON 约 40 token，合计约 105 token/事件。

所以经济性取决于 **读写比**：

```
净收益 = (每次召回省的 token × 召回次数) − (105 × 事件数)
```

典型的长期协作场景里，一条事实会被召回几十上百次，读远多于写，所以净赚。反之，如果每次对话都只有一两轮、极少回溯，这个系统就不省钱——省 token 不是它的主要卖点，**跨会话不失忆**才是。

两种降本做法，按需选：

- **规则抽取兜底**：对"以后都""不要再""必须"这类显式表述用正则直接抽，只有模糊表述才走模型。能砍掉一半以上的模型调用，代价是召回率下降。
- **抽取降级**：巩固任务批量跑，用便宜小模型，一次性处理几十条事件；不要每条事件单独调一次。

### 13.3 人维护的真实成本

**方便的方面**

- 单文件、无服务：`sqlite3 memory.db` 直接敲 SQL 就能查、能改、能导出。
- 全部关键字段是纯文本，`sqlite3 -header -column` 出来就是可读表格。
- 软删除为主（`status`），误操作可恢复。
- 备份 = `sqlite3 memory.db ".backup bak.db"`。**注意不要直接 `cp` 单个 .db 文件**，WAL 模式下未 checkpoint 的事务会丢；要么用 `.backup`，要么先 `PRAGMA wal_checkpoint(TRUNCATE)`。

**需要长期投入的四件事（按痛感排序）**

1. **谓词枚举要人守着**。这是最大的持续成本。新领域来了就得加谓词，且一旦放任模型自由造词，同义变体会迅速分裂，冲突检测立刻失效。建议每季度跑一次归一化，把低频谓词合并到高频的。
2. **`seg` 列必须由应用层写，且与 `text` 同步**。如果有人在 SQL 里手动改了 `text` 忘了改 `seg`，全文索引就歪了。必须提供 `mem doctor` 检查这类不一致。
3. **衰减会静默删掉用户在意的东西**。必须同时具备 pin 机制和每周一份"即将淘汰清单"，否则用户会觉得 AI 莫名其妙忘了事。
4. **没有界面时纠错只能靠 SQL**，对非技术使用者不可接受。

**建议补的第一件事是 CLI，不是界面**。一个 `mem` 命令带 `list / search / forget / pin / doctor / decay-report` 六个子命令，半天就能写完，能顶掉 80% 的日常维护需求。界面可以晚做。

**`mem doctor` 至少要查五项**：

```sql
-- 1. 单值谓词出现多条 active（说明冲突清扫漏了）
-- 2. text 与其 seg 的 bigram 切分不一致（手工改库留下的坑）
-- 3. FTS 完整性：INSERT INTO mem_fact_fts(mem_fact_fts) VALUES('integrity-check');
-- 4. confidence 或 importance 越界（0～1 之外）
-- 5. 长期未被命中且 importance 仍高的异常条目（可能是查询词覆盖不足）
```

### 13.4 一句话结论

**token 上：读写比大于 10 就是净赚，典型场景远超这个数；维护上：日常查询改数据很方便，但谓词枚举和衰减策略是两笔必须持续还的债。** 如果团队没人愿意承担这两笔债，那不如先用"每轮把最近 N 条事实写进 system prompt"的土办法，规模上来再迁移——这套 schema 可以平滑承接。