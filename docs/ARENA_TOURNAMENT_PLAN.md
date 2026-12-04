# 「侠界系统工具」栏整合与「演武擂台」抽签对阵系统实施方案

> 本文档为 `xjzl-system`（Foundry VTT V14）的新功能工程设计规格书与分阶段实施蓝图。
>
> 实施任何阶段前，请先阅读仓库根目录 [`AGENTS.md`](../AGENTS.md)、[`.claude/CLAUDE.md`](../.claude/CLAUDE.md) 与 [`PROJECT_MAP.md`](../PROJECT_MAP.md)。

---

## 1. 项目目标与范围界定

### 1.1 核心目标
1. **工具栏收拢整合（系统优化）**：在左侧场景控件栏新增系统专属大类 **「侠界系统工具」**，将原分散在 `tokens` 控件栏的全局工具（`combat-meter`、`resource-sync`）迁入其中（高频选人的 `damage-tool`、`effect-picker` 保留在 `tokens` 栏），并补齐「江湖万卷阁」「随机人物生成」以及新功能「演武擂台」的统一入口。
2. **演武擂台抽签与对阵系统（核心新功能）**：提供贴合武侠跑团体验的多人实时抽签、全员抽签演出动画、聊天栏战报卡片、以及高自由度的 **「逐轮生长活树」** 淘汰/循环决胜对阵系统。

### 1.2 明确范围边界（Non-Goals / 暂不实现）
以下功能在当前版本 **明确不做**，后续按需扩展，实施时切勿擅自引入：
- 暂不实现车轮守擂、双败淘汰、全程瑞士轮等赛制（仅在数据结构预留 `mode: "single_elimination"` 字段用于扩展）。
- 暂不支持手填“无角色卡龙套”（仅支持拖入世界或合集中的 `character` / `npc` / `creature` Actor）。
- 暂不实现「筹备阶段对玩家全隐藏」「全隐藏暗箱抽签」及「GM 秘签预绑定」（GM 可通过排位互换直接调整对位）。
- 暂不强绑定 Foundry `Combat` 战斗追踪器（擂台专注于赛程组织、抽签演出与胜负记录）。

---

## 2. 已确认业务规则与核心设计

### 2.1 左侧「侠界系统工具」栏重构
- 新增场景控制主类 `xjzl`，标题为本地化键 `XJZL.UI.Toolbar.SystemTools`（“侠界系统工具”）。
- 迁出原 `xjzl-system.mjs` 中挂在 `controls.tokens.tools` 下的低频/全局系统工具（`combat-meter`、`resource-sync`），合并新入口如下；高频依赖 Token 框选目标的 `damage-tool` 与 `effect-picker` **保留在 `tokens` 控件栏**。

| 工具标识 (`name`) | 显示名称 | 所在分组与变更 | 可见条件 |
|---|---|---|---|
| `damage-tool` | 通用伤害/治疗工具 | 保留在 `tokens`（强依赖画布选人） | `isGM \|\| game.settings.get("xjzl-system", "allowPlayerDamageTool")` |
| `effect-picker` | 状态选取器 | 保留在 `tokens`（强依赖画布选人） | `isGM \|\| game.settings.get("xjzl-system", "allowPlayerEffectPicker")` |
| `combat-meter` | 战斗统计 | 从 `tokens` 迁入 `xjzl` | `game.settings.get("xjzl-system", "enableCombatStats")` |
| `resource-sync` | 同步角色资源 | 从 `tokens` 迁入 `xjzl` | `isGM` |
| `compendium-browser` | 江湖万卷阁 | 新增 `xjzl` 入口（**保留**物品/合集目录侧边栏原入口） | 所有人 |
| `character-generator` | 随机人物生成 | 新增 `xjzl` 入口（**保留**角色目录侧边栏原入口） | `isGM` |
| `arena` | **演武擂台** | 新增 `xjzl` 功能入口（阶段二挂载） | 所有人 |

- **不动项**：`module/region/xjzl-aura-quick.mjs` 注册在 `controls.regions.tools` 的 `auraQuick` 强依赖 Region 图层，**保持原位不迁移**。
- **V14 交互注意**：`xjzl` 工具组全是 `button: true` 触发弹窗的工具，没有专属 Canvas Layer。实现时需验证 V14 `SceneControls` 对自定义无图层分组的激活行为，保证点击主类或按钮不报错且切回 `tokens` 正常。

---

### 2.2 演武擂台生命周期与「逐轮生长活树」模型

> **禁止使用“首轮强行补齐 $2^n$ 产生大量轮空”的标准体育树算法。**
>
> 例如 22 人参赛，默认就是第 1 轮打 11 场（0 轮空），或由 GM 主动指定 2 人轮空、余下 20 人打 10 场。系统采用 **「逐轮生长的活树（Round-by-Round）」** 模型，打完一轮再按 GM 选择生成下一轮。

#### 2.2.1 擂台大厅与多擂台管理
- 点击「演武擂台」打开主窗口，默认进入**擂台大厅**（若仅有一个进行中的擂台，可提供快捷直达按钮）。
- GM 可**新建擂台**（输入擂台名称，可选默认播报开关，无需预设总人数）、**打开管理**、**删除擂台**。
- 玩家可查看所有擂台列表并随时打开任意擂台观战、查看历史战绩，或在抽签阶段参与抽签。

#### 2.2.2 选手入场与数据快照（筹备 / 点将台）
- GM 从角色目录（或合集包）向筹备区拖拽 Actor：
  - **允许类型**：`character`、`npc`、`creature`；明确拒绝 `container`（弹出提示）。
  - **去重规则**：同一擂台同一轮筹备名单中，按 `actorUuid` 去重，禁止重复添加同一张角色卡。
- **数据快照字段**（只记录轻量展示数据，原卡修改或删除不会导致擂台崩溃）：
  - `id`：擂台内唯一选手 ID（`foundry.utils.randomID()`）
  - `actorUuid`：原 Actor UUID（用于识别权限与快捷开卡）
  - `actorType`：`character` | `npc` | `creature`
  - `name`：姓名（`actor.name`）
  - `title`：江湖称号（`actor.system?.info?.title || ""`，野兽为空）
  - `img`：立绘（通过 `resolveTargetPortrait(null, actor)` 获取，自动过滤视频路径避免 `<img>` 破图）
  - `gender`：性别展示文本（参考 `actor.system?.info?.gender` 本地化，野兽留空）
  - `sect`：门派展示文本（参考 `module/applications/character-preview.mjs`：`CONFIG.XJZL.sects[key]` 翻译，野兽可标记为“异兽/野兽”或留空）
  - `realmLevel`：数值境界等级（`Number(actor.system?.cultivation?.realmLevel || 0)`）
  - `realmLabel`：境界展示文本（`XJZL.Realm.<realmLevel>`，野兽留空）
  - `hideDetails`：布尔值（默认 `false`），GM 可勾选以对玩家隐藏该选手的门派与境界（玩家界面显示为“未知门派 / 境界莫测”，防剧透）
  - `ownerUserIds`：记录非 GM 的 `OWNER` 用户 ID 列表（同时在抽签权限检查时优先以实时 `fromUuidSync(actorUuid)` 权限校验为准，原卡不存在时回退快照）
- **玩家角色判定标准**：存在至少一名非 GM 用户（`!user.isGM`）对该 Actor 拥有 `CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER` 权限。
- **点击选手查看角色卡**：仅当当前用户为 GM 或对原 `actorUuid` 拥有至少 `OBSERVER` 权限时，点击头像/姓名才打开对应 `ActorSheet`；无权限玩家只能查看快照浮层，不得泄露原卡敏感数据。

#### 2.2.3 统一席位（`nodes[]`）与轮空排布规则
每一轮（`elimination` 淘汰模式）的产出不是拆开的“比赛列表 + 轮空列表”，而是一个**有序的席位数组 `nodes[]`**，每个席位要么是一场对决（`type: "match"`），要么是一个轮空晋级位（`type: "bye"`）。

- **本轮容量计算**：
  - 设本轮总参赛人数为 $N$，GM 手动指定轮空人数为 $B_{manual}$（限制 $0 \le B_{manual} \le N - 2$，当 $N \ge 2$ 时至少留 2 人对决，或 $N = 1$ 直接夺冠）。
  - 待抽签人数 $R = N - B_{manual}$。
  - 若 $R$ 为偶数：产生对决数 $P = R / 2$，随机轮空数 $B_{random} = 0$。
  - 若 $R$ 为奇数：产生对决数 $P = (R - 1) / 2$，随机轮空数 $B_{random} = 1$。
  - 本轮总轮空数 $B = B_{manual} + B_{random}$，本轮总席位数（同时也是本轮晋级人数）$S = P + B$。
  - 筹备界面实时展示公式摘要，例如：`共 22 人｜指定轮空 2 人｜待抽签 20 人 → 10 场对决 + 0 随机轮空（共 12 席位）`。
- **GM 指定轮空位置**：
  - GM 为某选手勾选「本轮轮空」后，可选择一个可选的**目标席位号 `preferredSlot`**（`null` 表示“自动分散”，或 `1` ~ `S` 的指定席位号，并标注上半区/下半区提示；多个轮空不得选同一席位号）。
- **轮空自动分散算法**（解决“两轮空强行互打”问题）：
  - 席位两两成对构成下一轮对位：`[0, 1], [2, 3], [4, 5], ...`（即偶数索引与紧邻奇数索引配对）。
  - 先放置所有指定了 `preferredSlot` 的手动轮空席位。
  - 对于剩余未指定位置的轮空席位（含随机轮空）：
    1. 若剩余轮空数 $\le$ 尚未包含轮空的对子数，按**跨半区均匀步长**将每个轮空放入不同对子的空位中（例如 12 席位放 2 个轮空 → 放入 0 号位与 6 号位，分镇上下半区，旁边各自配一场对决，**绝不扎堆互打**）。
    2. 仅当极端情况下总轮空数 $B > P$（轮空比对决还多，数学上无法全部分开）时，才在放满所有对子各 1 个后，将多余轮空放入剩余空位。
  - 其余空席位依次填入抽签产生的 `match` 节点。

#### 2.2.4 抽签配置与抽签流程（每轮独立）
- **每轮独立抽签选项**（挂载在 `Round.drawOptions`，新一轮默认继承上一轮设置，GM 可修改）：
  1. `avoidPlayerVsPlayer`（布尔，默认 `false` 或 `true` 由 GM 勾选）：本轮抽签尽量避免两名玩家角色互相对位（仅当存在合法非玩家对手时生效；若只剩玩家角色则自动回退允许互打，绝不死锁）。
  2. `allowPlayerBye`（布尔，默认 `true`）：当本轮存在随机轮空签（$B_{random} = 1$）时，是否允许玩家角色抽中该轮空签（关闭时，玩家抽签必定抽到对手，随机轮空签留给非玩家角色；若待抽池中全是玩家角色，则自动放开避免死锁）。
- **抽签阶段交互（演武签台）**：
  - GM 点击「确认名单 · 开启本轮抽签」后，进入 `drawing` 阶段：
    - GM 手动指定的轮空选手已直接锁定进入本轮轮空席位（不再参与抽签，即便他是玩家角色）。
    - 其余未配对选手进入待抽池 `pool`。
  - **玩家抽签规则**：
    - 玩家打开签台时，系统筛出 `pool` 中归属该玩家的未配对角色：
      - `0` 个：仅观战，不显示抽签按钮。
      - `1` 个：直接显示「我要抽签」按钮，点击即抽。
      - `≥ 2` 个：下拉框或角色卡片选择要为哪位角色抽签，再点「我要抽签」。
    - **即时揭晓对手模型**：玩家角色 A 抽签时，活动 GM 串行结算：
      - 若触发随机轮空（$B_{random}$ 仍未分配且允许玩家轮空，按均匀概率 $1 / |pool|$ 命中，或池中仅剩 1 人）：A 抽中「首轮/本轮轮空签」，进入预分配的轮空席位。
      - 否则从合规候选对手中随机抽取 B，组成 `A vs B` 写入空 `match` 席位，并同时将 A 与 B 从 `pool` 中移除。
      - **连带配对**：若 B 恰好是另一名玩家的角色，B 即刻视为已完成本轮配对，无需再抽（界面提示其已与 A 配对）。
    - **全员动画与聊天卡**：GM 落盘后广播抽签事件 → 全员客户端按本地队列依次播放抽签动画（约 3~4 秒，单人可点击跳过）；同时向聊天栏发送一张抽签结果卡片（抽签者 vs 对手，或抽中轮空，带双方立绘、称号、未隐藏的门派/境界）。
  - **GM 抽取剩余与防卡死兜底**：
    - 当 `pool` 中**已无玩家角色**时，GM 的「一键抽取剩余」按钮高亮，点击后一次性随机配齐剩余所有人员并落位。
    - 当 `pool` 中**仍有玩家角色未抽**（例如玩家请假或掉线）时，GM 仍可点击「代抽 / 强制抽取剩余」，弹出二次确认（提示尚有 X 名玩家角色未抽签），确认后代为一次性完成剩余配对。
    - **批量抽防刷屏**：GM 一键补全剩余时，不逐场循环播放单人动画，也不连发 N 张单场聊天卡；改为播放一段约 2 秒的「英雄榜定 · 本轮对阵全览」简短过场，并向聊天栏发送 **1 张本轮对阵总榜卡片**。
  - **抽签完成**：`pool` 清空后，本轮状态自动进入 `ongoing`，窗口自动切换至「对阵表树」视图（仍可点击切换查看本轮抽签记录）。

#### 2.2.5 排位微调、胜负判定与推进下一轮
- **排位微调（GM 控场能力）**：
  - 在当前轮任意对决**尚未判定胜负前**（或新一轮刚生成未开打前），GM 可开启「调整排位」模式：
    - 点击任意两个席位（`match` 或 `bye`）即可互换它们在 `nodes[]` 中的位置（决定下一轮谁对谁）。
    - 点击任意两场未开打 `match` 中的单个选手，也可互换双方对位（应急纠错）。
- **逐场判胜与撤销**：
  - GM 点击任意已就绪 `match` 中的 A 或 B 判其获胜，可选填写一句简短战报评语（如“三招制敌”“险胜半招”）。
  - 若开启了擂台级 `broadcastMatchResult`（默认开启），判胜后自动向聊天栏发送简洁晋级战报卡片。
  - **撤销/改判**：只要下一轮还未创建（或下一轮对应场次未开打），GM 可点击已结算场次的「撤销结果」恢复为未开打状态（撤回不发刷屏消息）。
- **本轮结算与「推进下一轮」**：
  - 当本轮所有 `match` 均已决出胜者，汇总本轮全部晋级选手（按 `nodes[]` 顺序提取每个 `match` 的 `winnerId` 与每个 `bye` 的 `contestantId`，共 $M$ 人）：
    - **若 $M === 1$**：擂台自动进入 `finished` 阶段，加冕冠军，广播简短祝贺过场 + 聊天栏终章英雄榜。
    - **若 $M \ge 2$**：界面顶部为 GM 展示 **3 种推进方式**：
      1. **【按序直接晋级（不重抽）】**
         - 当 $M$ 为偶数：直接将本轮 `nodes[0]` 与 `nodes[1]` 晋级者配为下一轮第 1 场、`nodes[2]` 与 `nodes[3]` 配为第 2 场……保持经典连线树结构。
         - 当 $M$ 为奇数：弹窗让 GM 从这 $M$ 人中**指定 1 人轮空**或点**「随机抽 1 人轮空」**（随机优先避开上一轮刚轮空过的人，避免连空），可选指定其席位或自动分散，其余 $M - 1$ 名晋级者按原有顺序两两合并配对。
         - 标记新一轮 `transitionType: "sequential"`，对阵表渲染两轮之间的连线。
      2. **【开启新一轮抽签（重新抽签）】**
         - 将这 $M$ 名晋级者带入新一轮的筹备点将台（`draft`），GM 可沿用上一轮规则或重新调整：勾选本轮轮空与席位、调整 `avoidPlayerVsPlayer` / `allowPlayerBye` 开关，甚至可**临时移除退赛者**或**拖入新角色卡踢馆**，再点击「开启本轮抽签」走完整抽签流程。
         - 标记新一轮 `transitionType: "redraw"`，两轮之间以「第 N 轮重抽」分隔带展示，不画交叉乱线。
      3. **【切为循环决胜赛】**（当 $3 \le M \le 6$ 时显示，专治“最后剩 3 人”等跑团高潮场景）
         - 生成 `mode: "round_robin"` 的决胜轮，自动列出全部两两对阵（共 $M(M-1)/2$ 场，如 3 人打 3 场）与实时积分榜（胜场数、胜负关系）。
         - 所有循环场次判胜完毕后，按胜场自动排定冠/亚/季军；若出现头名胜场相同（如 3 人各 1 胜 1 负连环套），允许 GM 点击「开启加赛」或「手动裁定最终名次」完成落幕。

---

## 3. 数据模型契约（持久化与传输）

### 3.1 World Setting 存储
在 `xjzl-system.mjs` 的 `init` 阶段注册世界级隐藏设置：
- Setting Key：`xjzl-system` / `arenas`
- 配置：`{ scope: "world", config: false, type: Object, default: { version: 1, items: {} } }`
- 每次修改后由活动 GM 更新该设置，Foundry 原生 `onChange` 回调自动同步所有客户端并触发已打开 `XJZLArenaApp` 重绘。

### 3.2 核心数据结构定义
```js
/** 顶级存储结构 */
{
  version: 1,
  items: {
    [arenaId]: ArenaData
  }
}

/** 单个擂台数据 */
ArenaData = {
  id: string,                       // foundry.utils.randomID()
  name: string,                     // 擂台名称，如 "首届华山论剑"
  mode: "single_elimination",       // 预留模式字段，一期固定为 "single_elimination"
  status: "draft" | "drawing" | "ongoing" | "finished",
  createdAt: number,                // Date.now()
  updatedAt: number,
  settings: {
    broadcastDraw: true,            // 抽签发送聊天卡
    broadcastMatchResult: true,     // 胜负晋级发送聊天卡
    playAnimations: true            // 是否广播抽签动画
  },
  /** 所有参与过该擂台的选手字典（跨轮次复用快照，支持中途踢馆追加） */
  contestants: {
    [contestantId]: ContestantSnapshot
  },
  /** 当前处于筹备期的草稿数据（仅在新建首轮或开启新一轮重抽的 draft 阶段使用） */
  draft: {
    roundNumber: number,            // 准备创建的轮次号（1, 2, ...）
    transitionType: "initial" | "redraw",
    entrantIds: string[],           // 参与本轮的 contestantId 顺序列表
    manualByes: {                   // contestantId -> 指定席位号(1-based) 或 null(自动分散)
      [contestantId]: number | null
    },
    drawOptions: {
      avoidPlayerVsPlayer: boolean,
      allowPlayerBye: boolean
    }
  } | null,
  /** 已进入抽签或已开打/结束的历史与当前轮次列表 */
  rounds: ArenaRound[],
  /** 落幕后的荣誉榜（status === "finished" 时填充） */
  podium: {
    championId: string | null,
    runnerUpId: string | null,
    thirdPlaceIds: string[]
  } | null
}

/** 选手快照 */
ContestantSnapshot = {
  id: string,
  actorUuid: string,
  actorType: "character" | "npc" | "creature",
  name: string,
  title: string,
  img: string,
  gender: string,
  sect: string,
  realmLevel: number,
  realmLabel: string,
  hideDetails: boolean,             // 隐藏门派与境界
  ownerUserIds: string[]            // 非 GM 的 OWNER 用户 ID 快照
}

/** 单轮数据 */
ArenaRound = {
  id: string,
  roundNumber: number,              // 1, 2, 3...
  label: string,                    // 如 "第一轮" / "半决赛" / "三强循环决胜"
  mode: "elimination" | "round_robin",
  transitionType: "initial" | "sequential" | "redraw" | "round_robin",
  status: "drawing" | "ongoing" | "finished",
  drawOptions: {
    avoidPlayerVsPlayer: boolean,
    allowPlayerBye: boolean
  },
  /** 抽签阶段运行时状态（status === "drawing" 时活跃） */
  drawState: {
    poolIds: string[],              // 尚未配对的 contestantId
    remainingRandomByes: number,    // 剩余未抽出的随机轮空签数（0 或 1）
    reservedByeSlots: number[],     // 预留给随机轮空的 0-based 席位索引
    log: DrawLogEntry[]             // 本轮抽签记录，用于签台展示与回顾
  },
  /** 淘汰赛统一有序席位（mode === "elimination" 时使用） */
  nodes: ArenaNode[],
  /** 循环赛场次（mode === "round_robin" 时使用） */
  robinMatches: RobinMatch[],
  /** 循环赛最终手工/自动名次（仅 round_robin 完赛后写入） */
  robinRanking: string[]
}

/** 淘汰赛席位节点（match 或 bye） */
ArenaNode = {
  id: string,
  slotIndex: number,                // 0-based 席位序号
  type: "match" | "bye",
  // type === "match" 时有效：
  contestantAId: string | null,
  contestantBId: string | null,
  winnerId: string | null,
  note: string,                     // 简短战报评语
  sourceNodeIndices: [number, number] | null, // 上一轮来源席位（仅 sequential 模式用于画连线）
  // type === "bye" 时有效：
  contestantId: string | null,
  byeSource: "manual" | "random" | null,
  sourceNodeIndex: number | null
}

/** 循环赛单场 */
RobinMatch = {
  id: string,
  contestantAId: string,
  contestantBId: string,
  winnerId: string | null,
  note: string
}

/** 抽签日志条目（同时作为全员动画 payload 基础） */
DrawLogEntry = {
  eventId: string,
  timestamp: number,
  kind: "pair" | "bye" | "batch_complete",
  actorUserId: string,              // 发起操作的用户 ID
  drawerId: string | null,          // 抽签者 contestantId
  opponentId: string | null,        // 对手 contestantId（bye 时为 null）
  slotIndex: number | null,         // 落位席位（0-based）
  summaryCount?: number             // batch_complete 时记录本次补全场次数
}
```

---

## 4. 模块架构与文件规划

### 4.1 新增文件清单
| 文件路径 | 职责说明 |
|---|---|
| `module/utils/arena-engine.mjs` | **纯函数核心算法层**（不依赖 `game`/`canvas`/`ui` 全局变量，可直接在 Node 运行测试）：容量计算、轮空均匀分散与指定席位算法、单次玩家抽签撮合（含玩家回避与玩家轮空开关及防死锁回退）、批量剩余配对、席位互换、按序晋级生成（含奇数轮空插入）、重抽草稿生成、循环赛生成与积分统计、判胜与安全撤销校验。 |
| `module/managers/arena-manager.mjs` | **业务管理器 & GM 串行事务层**：注册 World 设置、构造 `ContestantSnapshot`、判断玩家可抽角色列表、提供 `ArenaManager.dispatch(action, payload)` 统一入口（玩家调用走 `socketlib` 发往 `activeGM` 串行队列；GM 本地直调也走同一串行队列）、发送抽签与战报聊天卡、向已打开界面分发刷新。 |
| `module/managers/arena-fx-manager.mjs` | **全员演出队列管理器**：参考 `module/managers/ultimate-fx-manager.mjs` 实现按 `eventId` 去重、FIFO 有界队列、客户端独立播放与跳过、单抽揭晓演出 / 批量总榜揭晓演出 / 冠军加冕演出。 |
| `module/applications/arena-app.mjs` | **AppV2 主界面**（`HandlebarsApplicationMixin(ApplicationV2)`）：单实例窗口（`id: "xjzl-arena-app"`），内置视图切换：`lobby`（擂台大厅）/ `draft`（筹备点将台）/ `drawing`（演武签台）/ `bracket`（对阵表树与循环战台）。 |
| `templates/apps/arena-app.hbs` | 主窗口外框与顶部导航栏 |
| `templates/apps/arena-lobby.hbs` | 擂台大厅（列表、状态徽章、新建/打开/删除） |
| `templates/apps/arena-draft.hbs` | 筹备点将台（Actor 拖放区、选手卡片列表、轮空与席位下拉、隐藏门派境界开关、本轮抽签选项、实时容量公式条） |
| `templates/apps/arena-drawing.hbs` | 演武签台（待抽池、玩家抽签操作区/多卡选择器、GM 一键补抽/代抽按钮、已揭晓对阵列表） |
| `templates/apps/arena-bracket.hbs` | 对阵表树视图（逐轮活树列、SVG/CSS 折线连线、重抽分隔带、循环决胜战台与积分榜、GM 排位微调与判胜/撤销交互、冠军横幅） |
| `templates/chat/arena-card.hbs` | 统一武侠风聊天卡片模板（兼容：单次抽签结果、抽中轮空、批量对阵总榜、单场晋级战报、冠军终章榜） |
| `styles/apps/_arena.css` | 演武擂台窗口与对阵表树样式（全部限定在 `.xjzl-arena-app` 作用域内） |
| `styles/components/_arena-fx.css` | 全员抽签动画与冠军演出浮层样式（限定在 `.xjzl-arena-fx-overlay` 作用域内） |
| `tests/arena-engine.test.mjs` | 针对 `module/utils/arena-engine.mjs` 的完整 Node 自动化单元测试 |

### 4.2 现有文件修改清单
| 文件路径 | 修改要点 |
|---|---|
| `xjzl-system.mjs` | 1. 重构 `getSceneControlButtons`：保留 `tokens.tools` 中的 `damage-tool` 与 `effect-picker`，将 `combat-meter` 与 `resource-sync` 迁入新增的 `controls.xjzl`（「侠界系统工具」）大类并挂载系统入口；<br>2. `init` 阶段调用 `ArenaManager.registerSettings()`；<br>3. `preloadHandlebarsTemplates()` 加入新增的所有 `arena-*.hbs` 模板；<br>4. `ready` 阶段挂载 `game.xjzl.arena = { open: () => XJZLArenaApp.open(), manager: ArenaManager }`。 |
| `module/socket.mjs` | 注册 2 个 RPC：<br>1. `arenaAction`（仅 `activeGM` 执行，接收 `{ action, payload, senderId }`，做权限二次校验后串行执行并返回结果）；<br>2. `arenaPlayFx`（`executeForEveryone` 广播，交由 `arena-fx-manager.mjs` 入队播放）。 |
| `system.json` | `styles` 数组末尾追加 `"styles/apps/_arena.css"` 和 `"styles/components/_arena-fx.css"`。 |
| `lang/zh-cn.json` | 在 `XJZL.UI.Toolbar` 下新增工具栏大类与按钮键；新增 `XJZL.Arena` 完整本地化命名空间。 |
| `PROJECT_MAP.md` | 全部完成后补充「侠界系统工具栏」与「演武擂台」索引条目（遵循 `.claude/CLAUDE.md` 文档同步规则）。 |

---

## 5. 分阶段实施蓝图（四阶段递进）

> **执行纪律**：每个阶段完成后必须完成本阶段验收，确认无控制台报错与功能回归，再进入下一阶段。

---

### 阶段一：左侧「侠界系统工具」栏整合重构

#### 目标
保留高频选人工具 `damage-tool` 与 `effect-picker` 在 `tokens` 控件栏，把 `combat-meter`、`resource-sync` 迁入新的 `xjzl` 工具大类，补充「江湖万卷阁」与「随机人物生成」入口（保留侧边栏双入口），并确保 Foundry V14 场景切换与画布交互零异常。

#### 具体步骤
1. 在 `lang/zh-cn.json` 的 `XJZL.UI.Toolbar` 中新增：
   - `"SystemTools": "侠界系统工具"`
   - `"CharacterGenerator": "随机人物生成"`
   - `"Arena": "演武擂台"`（预留文案，阶段二注册按钮）
2. 修改 `xjzl-system.mjs` 中的 `Hooks.on("getSceneControlButtons", (controls) => { ... })`：
   - **保留** `controls.tokens.tools` 中的 `damage-tool`（沿用 `allowPlayerDamageTool` 权限与 `openDamageTool()`）和 `effect-picker`（沿用 `allowPlayerEffectPicker` 权限与 `EffectSelectionDialog.open()`）。
   - **移除** `controls.tokens.tools` 中的 `resource-sync`、`combat-meter`。
   - **新增** `controls.xjzl` 控制组：
     - 图标建议：`fas fa-yin-yang` 或 `fas fa-fan` / `fas fa-scroll`
     - `name: "xjzl"`，`title: "XJZL.UI.Toolbar.SystemTools"`
     - `visible: true`（至少包含「江湖万卷阁」，对所有玩家都非空）
     - `order` 置于常规工具之后（如 `99`）
     - `tools` 包含：
       - `combat-meter`（沿用 `enableCombatStats` 权限与 `CombatMeterUI.instance` 开关逻辑）
       - `resource-sync`（仅 `isGM`，调用 `openResourceSync()`）
       - `compendium-browser`（所有人，调用 `game.xjzl?.compendiumBrowser?.render(true)`，未就绪给 `XJZL.UI.Toolbar.CompendiumNotReady` 提示）
       - `character-generator`（仅 `isGM`，调用 `game.xjzl?.characterGenerator?.open()`）
   - **保留** `renderItemDirectory`、`renderCompendiumDirectory`、`renderActorDirectory` 中的原有侧边栏按钮不删。
   - **不动** `module/region/xjzl-aura-quick.mjs` 中的 `regions` 工具栏注册。

#### Foundry V14 场景控件

`xjzl` 不绑定画布图层，组内工具均为 `button: true`，允许没有活动工具。Token 选择由 `tokens` 栏处理。

#### 阶段一验收清单
- [ ] `tokens` 栏保留伤害和状态工具，两项玩家可见性设置各自生效。打开窗口后可继续选取 Token。
- [ ] 「侠界系统工具」可展开。所有人可打开「江湖万卷阁」，GM 可打开「同步角色资源」与「随机人物生成」，战斗统计按设置显示且可开关。
- [ ] 原侧边栏入口和 `regions` 栏的「光环快建」可用。切回 `tokens` 栏或切换场景后，Token 框选和移动正常，浏览器控制台无报错。

---

### 阶段二：演武擂台核心引擎、持久化、筹备与抽签闭环

#### 目标
完成全部底层纯算法与单元测试、`socketlib` 串行事务、大厅 + 筹备点将台 + 演武签台 UI、抽签聊天卡片、以及初版全员抽签演出动画队列。

#### 具体步骤
1. **编写纯函数核心算法 `module/utils/arena-engine.mjs`**（严禁引用 `game`/`ui`/`canvas`/`foundry` 全局对象；随机数生成器可传可选参数 `rng = Math.random`，ID 生成器可传可选参数 `idGen`，方便确定性测试）：
   - `computeRoundCapacity(entrantCount, manualByeCount)`：计算 `{ matchCount, randomByeCount, totalByeCount, totalSlots }`，校验边界（如 $N < 2$、$B_{manual} > N - 2$ 抛出明确中文错误）。
   - `planByeSlotIndices(totalSlots, manualByesMap, randomByeCount)`：
     - 先落位所有带 `preferredSlot`（1-based → 0-based）的手动轮空，校验不越界、不冲突。
     - 为未指定位置的手动轮空与随机轮空按**跨半区均匀分散算法**分配席位：优先放入尚未含轮空的相邻对子 `[2k, 2k+1]` 中（按等距步长遍历对子索引，如 6 对放 2 个选对子 0 和对子 3，即席位 0 和席位 6）；仅当所有对子都已含 1 个轮空后，再填充剩余空位。
   - `buildDrawingRound(draft, contestants, options)`：由筹备 `draft` 生成初始 `status: "drawing"` 的 `ArenaRound`（已落位所有手动轮空节点，预留 `reservedByeSlots` 和空 `match` 节点，初始化 `poolIds`）。
   - `performSingleDraw(round, drawerId, contestants, { rng, isPlayerFn })`：
     - 校验 `drawerId` 仍在 `poolIds` 中。
     - 判定是否抽中随机轮空：若 `remainingRandomByes > 0`，且（`!isPlayer` 或 `drawOptions.allowPlayerBye` 或池中仅剩 1 人或池中全是玩家导致无法保证其他人拿走轮空），按概率 `remainingRandomByes / eligibleForByeCount` 判定；命中则把 `drawerId` 写入 `reservedByeSlots.shift()` 对应的 `bye` 节点并移出 `poolIds`。
     - 未轮空时构建候选对手列表 `candidates`：
       - 若 `drawOptions.avoidPlayerVsPlayer` 且 `isPlayer(drawerId)`，优先过滤掉其他玩家角色；若过滤后为空（只剩玩家）则回退为全部未配对对手。
       - 特别约束：如果 `!drawOptions.allowPlayerBye` 且 `remainingRandomByes > 0`，确保本次抽走对手后池中至少还留有 1 名非玩家角色来承接随机轮空（除非池中本来就不存在多余非玩家）。
     - 随机选出对手 `opponentId`，写入首个空 `match` 节点，将两人移出 `poolIds`，记录 `DrawLogEntry`。
     - 若 `poolIds.length === 0`，自动将 `round.status` 置为 `"ongoing"`。
   - `performBatchDrawRemaining(round, contestants, { rng, isPlayerFn })`：循环配对完 `poolIds` 中所有剩余选手（依然遵守 `avoidPlayerVsPlayer` 和 `allowPlayerBye` 约束），全部落位后置 `round.status = "ongoing"`。
   - `swapRoundNodes(round, slotIndexA, slotIndexB)` & `swapMatchContestants(round, matchIdA, sideA, matchIdB, sideB)`：在对应场次未开打前交换席位或交换选手。
   - `setMatchWinner(round, matchId, winnerId, note)` & `clearMatchWinner(round, matchId)`：判胜与撤销校验（支持 `elimination` 与 `round_robin`）。
   - `getRoundAdvancers(round)`：校验本轮全场次完赛后，按 `nodes[]` 顺序返回晋级 `contestantId[]`（或循环赛排名）。
   - `buildSequentialNextRound(prevRound, { oddByeContestantId, oddByePreferredSlot, prevByeIds, rng })`：
     - 偶数直接两两合并，写入 `sourceNodeIndices`。
     - 奇数由 `oddByeContestantId` 指定或自动随机选取（优先避开 `prevByeIds` 中上一轮刚轮空的人），经 `planByeSlotIndices` 放置轮空位，其余按序两两合并。
   - `buildRedrawDraftFromRound(prevRound)`：生成下一轮重抽 `draft`（默认继承上一轮 `drawOptions`）。
   - `buildRoundRobinRound(prevRound, advancerIds)` & `computeRobinStandings(round)`：生成 $M(M-1)/2$ 场循环赛，统计胜场/负场/并列状态。

2. **编写 Node 单元测试 `tests/arena-engine.test.mjs` 并运行 `npm test` 全部通过**：
   - 覆盖 2 人、3 人、6 人、10 人、21 人、22 人（含指定 2 轮空、指定席位号、随机轮空）；
   - 验证 22 人指定 2 轮空时，自动分散落位绝不互打（如落位在上下半区不同对子）；
   - 验证 `avoidPlayerVsPlayer` 生效及全玩家时不死锁回退；
   - 验证 `allowPlayerBye: false` 时玩家必不抽到轮空且非玩家能接住轮空，以及全玩家时不死锁；
   - 验证玩家 A 抽中玩家 B 后两人同时出池，B 无法重复抽签；
   - 验证席位互换、按序晋级（偶数/奇数避连空）、重抽草稿继承、三强循环积分与连环套平局识别。

3. **实现 `module/managers/arena-manager.mjs` 与 `module/socket.mjs` 接线**：
   - 维护模块级串行 Promise 链（`let txQueue = Promise.resolve()`），所有修改世界设置 `xjzl-system.arenas` 的操作在 `activeGM` 端严格串行执行，彻底杜绝并发抽签竞态。
   - **后端权限二次校验**（绝不能只靠前端隐藏按钮）：
     - GM 专属操作（新建/删除擂台、增删改选手、开关轮空与选项、开启抽签、GM 批量抽/代抽、调整排位、判胜/撤销、推进下一轮）必须校验发送者 `game.users.get(senderId)?.isGM`。
     - 玩家抽签操作（`playerDraw`）必须校验发送者对 `drawerId` 对应的 Actor 具有 `OWNER` 权限（或为 GM）。
   - 构造快照工具函数 `buildContestantSnapshot(actor)`：复用 `module/utils/portrait.mjs#resolveTargetPortrait`，按 `character-preview.mjs` 规则解析门派/境界/性别；对 `creature` 做好字段兜底。
   - 聊天卡片发送：渲染 `templates/chat/arena-card.hbs` 并通过 `ChatMessage.create(...)` 发布（遵守 `arena.settings.broadcastDraw`）。注意：单人抽签聊天卡可在广播动画后延迟约 2.5 秒发出（或在卡片上自然呈现），避免动画还没转完聊天栏提前剧透；即使延迟异常也不得吞错或阻断状态落盘。

4. **实现初版全员演出队列 `module/managers/arena-fx-manager.mjs`**：
   - 参考 `module/managers/ultimate-fx-manager.mjs` 的 `seenEvents` 去重 + FIFO 队列结构。
   - 挂载在 `document.body` 下的独立 DOM 浮层 `.xjzl-arena-fx-overlay`（纯 DOM/CSS 动画，不侵入 Foundry 窗口定位）。
   - 初版视觉先做到干净可读的**宣纸水墨 + 红金签牌风格**：
     - 单人抽签：抽签者立绘登场 → 签筒/滚动悬念（约 1.5s）→ 定格揭晓对手立绘、姓名、称号与未隐藏门派/境界（或“上上签 · 本轮轮空”）（停留约 2s）→ 淡出。
     - 批量补抽：「英雄榜定 · 本轮对阵全览」简短过场（约 1.8s）。
     - 右上角提供「跳过」按钮，点击立即结束当前条并播队列下一条。

5. **实现大厅 / 筹备 / 签台界面与工具栏挂载**：
   - 在 `xjzl-system.mjs` 的 `controls.xjzl.tools` 中挂载 `arena` 按钮（图标如 `fas fa-trophy` 或 `fas fa-swords`）。
   - `XJZLArenaApp` 继承 `HandlebarsApplicationMixin(ApplicationV2)`：
     - 大厅视图：新建擂台弹窗、擂台卡片列表（名称、状态标签、当前轮次、参赛人数、进入/删除）。
     - 筹备视图（`draft`）：支持 Foundry 原生 `drop` 事件拖入 Actor（`TextEditor.getDragEventData(event)` 解析 `type === "Actor"` + `fromUuid(data.uuid)`）；选手列表中 GM 可移除、勾选「隐藏门派境界」、勾选「本轮轮空」并选席位（`自动分散` / `1~S 号位`）；底部配置本轮 `avoidPlayerVsPlayer` 与 `allowPlayerBye`；实时显示容量公式；点击「确认名单 · 开启本轮抽签」。
     - 签台视图（`drawing`）：左侧待抽池（标注“玩家”徽章）、中间操作区（玩家单卡直抽 / 多卡先选再抽；GM「一键抽取剩余」或带二次确认的「代抽剩余」）、右侧已揭晓对阵/轮空卡片列表。

#### 阶段二验收清单
- [ ] `npm test` 全部通过（含新增的 `tests/arena-engine.test.mjs`）。
- [ ] 在 Foundry V14 中可从「侠界系统工具 → 演武擂台」打开大厅，新建多个擂台，刷新浏览器后数据完整保留。
- [ ] GM 可拖入 `character`、`npc`、`creature`（拖入 `container` 被友好拒绝；重复拖同一卡被拦截）。
- [ ] 22 人指定 2 轮空（测试自动分散和指定席位号）容量提示准确；开启抽签后玩家可正常抽签（测单卡、多卡选择、玩家 A 抽中玩家 B 连带完成）。
- [ ] 两名玩家几乎同时点抽签时，GM 端串行处理无撞车，所有客户端按队列依次播放抽签动画并收到聊天卡片。
- [ ] GM 批量补全剩余（及有玩家未抽时的代抽确认）正常完成，只播一次简短过场并只发 1 张汇总聊天卡。

---

### 阶段三：对阵表树、胜负流转、循环决胜与落幕归档

#### 目标
完成 `bracket` 视图（逐轮活树展示、连线、排位微调、判胜与撤销、推进下一轮三大模式、三强循环决胜与积分榜、冠军加冕与终章归档）。

#### 具体步骤
1. **对阵表树渲染（`templates/apps/arena-bracket.hbs` + `styles/apps/_arena.css`）**：
   - 采用横向滚动容器（支持大场次 22~32 人舒适浏览，后续可在阶段四加鼠标拖拽平移/缩放）。
   - 每一轮渲染为一列 `.xjzl-arena-round-col`：
     - 顶部展示轮次标题（如“第一轮”“第二轮”“半决赛”“决赛”）、状态标签。
     - 若相邻两轮的 `transitionType === "sequential"`：使用清晰折线/连线连接上一轮对应席位到下一轮场次。
     - 若 `transitionType === "redraw"`：在两列之间渲染竖向分隔带与「重新抽签」印章徽章，视觉干净不拉乱线。
     - 每个 `match` 卡片展示上下两位选手（头像、姓名、称号、未隐藏门派/境界）、胜者金边+「胜」印章、败者灰显、战报评语标签。
     - 每个 `bye` 卡片展示轮空晋级样式+「轮空晋级」徽章（区分指定/抽中）。
   - **排位微调交互（GM）**：
     - 在最新一轮尚未开打（没有任何场次产生胜者）时，GM 可点击顶部「调整排位」切换编辑模式：先后点击两个席位即互换席位顺序；或点击两场中的两名选手互换对位。
2. **胜负判定、战报评语与撤销**：
   - GM 点击就绪场次的某位选手弹出轻量确认或直接判胜（提供可选输入框填一句简短战报评语，也可快捷一键判胜）；判胜后按开关发简洁晋级战报卡片。
   - 若尚未推进下一轮，每场已决出胜负的卡片显示「撤销」图标，GM 点击可安全回退。
   - 所有人点击选手头像/姓名：有 `OBSERVER`+ 权限（或 GM）直接 `actor.sheet.render(true)`；无权限玩家弹出轻量快照浮层（仅显示未隐藏字段）。
3. **推进下一轮交互条（仅 GM 且本轮全部决出、晋级人数 $M \ge 2$ 时显示）**：
   - **「按序直接晋级」**：
     - $M$ 为偶数：直接调用 `advanceSequential` 生成下一轮并切入开打。
     - $M$ 为奇数：弹窗列出全部 $M$ 位晋级者（标注上一轮刚轮空者），GM 可指定 1 人轮空或点「随机抽 1 人轮空（避连空）」，并可选席位号或自动分散，确认后生成下一轮。
   - **「开启新一轮抽签（重抽）」**：调用 `startRedrawDraft` 切回 `draft` 视图，带入 $M$ 名晋级者，支持临时退赛移除/拖入踢馆、设轮空、改本轮抽签开关。
   - **「切为循环决胜赛」**（当 $3 \le M \le 6$ 时显示）：调用 `startRoundRobin` 生成最后一列「循环决胜战台」。
4. **循环决胜战台与落幕荣誉榜**：
   - 循环赛列同时渲染：左侧/上方两两对阵卡片列表（同样支持 GM 判胜、填评语、撤销）+ 右侧/下方实时积分榜（名次、选手、胜场、负场）。
   - 所有循环赛打完后：
     - 若排名明确：GM 点击「确认终榜 · 落幕」（或自动结算），写入 `podium` 并切入 `finished`。
     - 若前几名同分平局（如 3 人各 1 胜 1 负）：界面高亮平局提示，GM 可选「对同分选手开启加赛」或「手动指定最终名次」完成落幕。
   - **冠军诞生**：`status` 变为 `finished` 时，对阵表顶部展示金红「魁首荣登」荣誉榜（冠/亚/季军），触发全员简短冠军祝贺演出，并发送终章英雄榜聊天卡片。
5. **补充 `PROJECT_MAP.md` 与全量回归**：
   - 更新 `PROJECT_MAP.md` 新增条目。
   - 运行 `npm test`，并确认 `npm run release` 的构建校验逻辑兼容新增 CSS/模板/JS（无需修改 `build-release.mjs` 即可正确打包）。

#### 阶段三验收清单
- [ ] 完整跑通 **22 人大会用例**：指定 2 人轮空 → 抽签 20 人打 10 场 → 12 席位（2 轮空分守上下半区）→ 排位互换 → 按序晋级 12→6→3 → 切三强循环赛 → 决出冠军并落幕归档。
- [ ] 完整跑通 **每轮重抽用例**：首轮抽完打完 → 点「开启新一轮抽签」→ 临时拖入 1 名踢馆 NPC / 移除 1 名退赛者 → 修改本轮玩家回避开关 → 二轮抽签播动画 → 打至决赛。
- [ ] 完整跑通 **奇数按序晋级用例**：6 人首轮打 3 场剩 3 人 → 按序晋级弹窗指定或随机 1 人轮空 → 正确生成半决赛与决赛。
- [ ] 玩家端权限隔离核查：无法查看无权限 NPC 的隐藏门派/境界，也无法通过点击打开无权限角色卡；无法通过控制台直接伪造 GM 事务 RPC。
- [ ] `npm test` 全部通过，无控制台异常。

---

### 阶段四：视觉风格统一与演出动画精修（收尾打磨）

#### 目标
在所有业务逻辑、多人同步和边界用例完全稳定后，集中打磨 UI 美术细节与抽签演出仪式感，不做业务逻辑大改。

#### 打磨方向清单
1. **武侠主题视觉精修（`styles/apps/_arena.css`）**：
   - 统一接入 `styles/base/_variables.css` 系统配色体系（宣纸底纹/深墨底、朱砂红印章、鎏金胜者描边、宗门徽章质感）。
   - 对阵表树大场次体验优化：鼠标按住拖拽平移画布、缩放比例切换（75% / 100% / 125%）、当前玩家自身所在场次高亮定位。
2. **抽签动画与冠军演出升级（`styles/components/_arena-fx.css` & `arena-fx-manager.mjs`）**：
   - 升级签牌翻转/竹筒出签/水墨卷轴展开动效、对手头像高速滚轮减速定格的节奏感、VS 剑气碰撞细节、冠军加冕金榜动效。
   - 增加客户端个人设置开关（如 `enableArenaAnimations`，允许怕卡的客户端关闭本地全屏动画但不影响别人观看，参考 `enableUltimateEffects`）。
3. **聊天卡片排版精修（`templates/chat/arena-card.hbs`）**：
   - 核对在 Foundry 默认宽度的聊天栏内不溢出、头像裁切居中、长名字/称号优雅省略。

---

## 6. 公共开发规范与避坑红线（交接必读）

1. **CSS 作用域红线**：
   - 严禁裸写 `.window-content`、`#tooltip`、`.dialog` 等全局选择器；所有样式必须加 `.xjzl-arena-app`、`.xjzl-arena-fx-overlay`、`.xjzl-arena-chat-card` 前缀。
   - 不覆盖 Foundry 框架管理的窗口/Tooltip/侧边栏的 `position`、`transform`、`inset`、`z-index`（仅本系统内部组件和独立的 `.xjzl-arena-fx-overlay` 可自定定位）。
2. **Foundry V14 API 规范**：
   - 禁止使用已废弃的全局 `Application`、`loadTemplates`、`renderTemplate`、`mergeObject`、`deepClone` 等旧 API；统一使用 `foundry.applications.api.ApplicationV2`、`foundry.applications.api.HandlebarsApplicationMixin`、`foundry.applications.handlebars.loadTemplates`、`foundry.applications.handlebars.renderTemplate`、`foundry.utils.*`。
   - 所有新增 `.hbs` 模板必须在 `xjzl-system.mjs#preloadHandlebarsTemplates()` 中登记。
   - 所有新增 `.css` 文件必须在 `system.json` 的 `styles` 数组中按顺序登记。
3. **多媒体与立绘安全**：
   - 角色立绘可能使用 `.webm` 等动态视频，直接塞进 `<img>` 会破图；必须统一调用 `module/utils/portrait.mjs#resolveTargetPortrait(null, actor)`。
4. **多人同步与并发安全**：
   - 严禁在客户端直接调用 `game.settings.set("xjzl-system", "arenas", ...)` 绕过串行队列；所有写入统一走 `ArenaManager` 在 `activeGM` 端排队执行。
   - 若场上没有活动 GM（`!game.users.activeGM`），玩家点击抽签应立即给出友好中文提示（“当前无在线 GM，无法执行抽签”），不得静默失败或抛出未捕获异常。
5. **纯逻辑与 UI 解耦**：
   - 任何涉及抽签概率、轮空分散、回避判断、晋级连线、积分排名的规则都必须写在 `module/utils/arena-engine.mjs` 中并配齐 `tests/arena-engine.test.mjs` 回归用例，严禁把业务算法直接糊在模板或 App 事件处理器里。
6. **本地化与日志**：
   - 所有界面文案与通知使用 `XJZL.Arena.*` / `XJZL.UI.Toolbar.*` 本地化键，事实源在 `lang/zh-cn.json`。
   - 所有控制台日志统一带 `XJZL |` 前缀；禁止空 `catch` 吞异常。
