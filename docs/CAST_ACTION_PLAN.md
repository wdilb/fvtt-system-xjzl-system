# 出招施展动作（Cast Action）系统改造与合集包脚本升级计划

## 一、背景与总体目标

### 1.1 问题现状
在全库合集包（**846 套武学 / 2721 个招式**）及配套内功、装备中，存在大量「除招式默认标注动作外，还可以消耗**反应动作**、**不消耗动作**或**切换其他动作等级**施展」的设计：

1. **脚本内二次弹窗打断节奏**：已有约 10 处招式在脚本里使用 `DialogV2.confirm` 询问「是否作为反应/蓄力动作释放」，与出招配置弹窗叠加成两次弹窗。
2. **默认误触发反应/变体效果**：部分招式脚本未区分施展动作，主动出招时也会错误触发反应对抗、额外倒地、顺势起身、错骨或虚招优势。
3. **反应差异效果缺乏脚本上下文**：大量“反应动作释放时追加击倒/禁足/必中/无视格挡/伤害变化”的招式此前只能写“请手动处理”，导致无法自动化。
4. **`ActionTracker` 误扣动作**：改造前，[武学出招](../module/documents/item.mjs)固定扣除招式原动作，[趁虚而入](../module/documents/actor.mjs)误扣次要动作。
5. **跨物品反应联动无法感知**：部分 Buff、内功、武器、防具（如《焚江煮海》《五绝神典》绣春刀、破云指环、清玉套装）需要判断出招或受击时是否为反应动作，目前只能手动修正。

### 1.2 核心设计共识（已对齐，后续开发严格遵守）
1. **不消耗资源（`isFree`）与不消耗动作（`castAction === "free"`）完全正交解耦**
   - 武学招式的 `isFree` 免除基础内力、怒气、气血和士气消耗，依然正常消耗所选动作。趁虚而入按原规则消耗士气。
   - `castAction === "free"`（不消耗动作）仅跳过 `ActionTracker` 动作扣减，依然正常消耗资源。
   - 二者互不替代，各自独立控制。
2. **复用出招配置弹窗**：将「施展动作」放入已有配置弹窗（`templates/apps/roll-config.hbs`）。常规出招默认选中招式原动作，调用方也可传入预选动作。
3. **纯 Buff 气招改走精简配置弹窗，架招（`stance`）保持不弹窗**：纯 Buff 气招改弹窗以统一支持动作切换与无消耗开关；架招因高频开关且极少涉及替代动作，继续跳过弹窗。
4. **动作存储兼容等级公式，运行期严格枚举**
   - 全库 2721 个招式中，静态 `actionCost` 仅包含 7 个标准值，另有 **18 个招式**在 `actionCost` 中使用了等级公式（`@{...}`，经 `module/utils/level-formula.mjs#resolveActionCostFormula` 在 `prepareDerivedData` 时解析为标准中文动作名）。
   - 因此 DataModel 保留 `StringField` 以兼容公式；武学编辑器用 `<datalist>` 提供标准 7 项下拉候选同时允许输入公式；运行期统一归一化为 7 项标准枚举。
5. **弹窗提供全量 7 个标准动作**：`简要动作 / 次要动作 / 主要动作 / 蓄力动作 / 全回合动作 / 反应动作 / 不消耗动作`。可覆盖反应施展、免动作、蓄力强化、次要追击、全回合变体全部规则；仅涉及距离增加、位移、拉扯或选目标的条目仍交给玩家手动控制。
6. **反应动作默认不可造成暴击伤害（可暴击但无暴击伤害倍率）**
   - 暴击区按招式类型显示。可暴击的反应攻击可填写阈值修正或手动勾回暴击伤害。
   - 初始为反应动作或将施展动作切换至 `"reaction"` 时，自动取消勾选 `canCrit`；切换回非 `"reaction"` 时，自动恢复勾选 `canCrit`；玩家手动更改勾选状态后完全尊重玩家操作。
7. **`move.actionCost` 不被覆写**：保留为招式本身定义的动作（公式解析后），供聊天卡比对“是否覆写动作”及规则判断原动作需求使用。实际动作通过只读、不可枚举的 `args.castAction` / `args.isReaction` / `args.isFreeAction` 注入全链路脚本，并随聊天卡持久化透传至防御侧。
8. **两阶段推进与审阅停靠点**
   - **第一部分（系统底座改造）已完成**，Foundry 实机验收见第 2.8 节。
   - **第二部分（合集包武学及跨物品脚本改造）待启动**，改造完成后重建合集包（`game.xjzl.seed`）。

---

## 二、第一部分：系统底座改造计划（Phase 1）

> 实现、代码审阅和 Node 回归均已完成。Foundry V14 实机交互及武学合集包重建待验证。

### 2.1 统一动作枚举、本地化与工具函数
1. **`module/config.mjs`**
   - 新增标准施展动作枚举配置 `XJZL.castActions`（键为稳定英文枚举，值为本地化键）：
     - `swift`: `"XJZL.ActionCost.Swift"`（简要动作）
     - `minor`: `"XJZL.ActionCost.Minor"`（次要动作）
     - `major`: `"XJZL.ActionCost.Major"`（主要动作）
     - `charge`: `"XJZL.ActionCost.Charge"`（蓄力动作）
     - `full`: `"XJZL.ActionCost.Full"`（全回合动作）
     - `reaction`: `"XJZL.ActionCost.Reaction"`（反应动作）
     - `free`: `"XJZL.ActionCost.Free"`（不消耗动作）
   - 新增标准存储选项数组 `XJZL.actionCostChoices`（供武学编辑器 `<datalist>` 使用）：
     `["简要动作", "次要动作", "主要动作", "蓄力动作", "全回合动作", "反应动作", "无"]`。
2. **`lang/zh-cn.json`**
   - 补充 `XJZL.ActionCost.{Swift,Minor,Major,Charge,Full,Reaction,Free}`。
   - 补充 `XJZL.UI.RollConfig.CastAction`（`"施展动作"`）、`XJZL.UI.RollConfig.DefaultSuffix`（`"（默认）"`）；聊天卡覆写徽章直接通过 `getCastActionLabel` 复用 `XJZL.ActionCost.*`，不额外维护重复本地化键。
3. **`module/utils/utils.mjs`**
   - 新增 `normalizeCastAction(value, fallback = "major")`：
     - 若传入已属于 7 项英文枚举 key 之一，直接返回；
     - 兼容中文与常见别名：`"简要"`/`"简"` → `"swift"`，`"次要"`/`"次"` → `"minor"`，`"主要"`/`"主"` → `"major"`，`"蓄力"`/`"蓄"` → `"charge"`，`"全回合"`/`"全"` → `"full"`，`"反应"`/`"反"` → `"reaction"`，`"无"`/`"不消耗动作"`/`"免费"`/`"自由"` → `"free"`；
     - 空值或无法识别时返回 `fallback`（攻击招式默认 `"major"`，无招式来源的伤害调用允许传 `fallback = null`）。
   - 新增 `getCastActionLabel(actionKey)`：按 `XJZL.castActions[actionKey]` 本地化并返回显示文案；未知时返回空串。
   - 新增 `getCastActionChoices(defaultActionKey)`：按标准 7 项顺序构造下拉选项 `{ key: label }`，仅对 `key === defaultActionKey` 项追加 `（默认）`。
   - 新增 `injectCastActionArgs(context, castAction)`：
     - **关键约束（与同文件 `injectWeaponArg` 保持同一契约）**：必须使用 `Object.defineProperty` 以 **`enumerable: false, configurable: true`** 与**只读 `get` 访问器**注入 `castAction`、`isReaction`、`isFreeAction`。
     - 原因：脚本沙盒执行前会解构/展开上下文的可枚举顶层键作为函数参数，若设为可枚举，玩家自制脚本中已有的局部声明（如 `const isReaction = ...`）会直接报 `SyntaxError` 重复声明。
     - 属性语义：
       - `args.castAction`：归一化后的标准 key，或无招式动作来源时为 `null`；
       - `args.isReaction`：`normalized === "reaction"`（布尔值）；
       - `args.isFreeAction`：`normalized === "free"`（布尔值）。

### 2.2 武学编辑器兼容公式的枚举辅助
1. **`templates/item/wuxue/tab-details.hbs`**
   - 保持 `name="system.moves.{{i}}.actionCost"` 为 `<input type="text">`（**禁止改成 `<select>`**，否则会破坏全库 18 个含 `@{...}` 等级公式的招式）。
   - 为该 `<input>` 增加 `list="xjzl-action-cost-options-{{../document.id}}"`；并将唯一的 `<datalist id="xjzl-action-cost-options-{{document.id}}">` 放在 `{{#each system.moves}}` 循环外部，列出 7 个标准存储文本（`简要动作`、`次要动作`、`主要动作`、`蓄力动作`、`全回合动作`、`反应动作`、`无`），避免循环内重复生成或同时打开多本武学窗口时 DOM ID 冲突。
2. **`module/sheets/wuxue-sheet.mjs`**
   - 确认 `_prepareContext` 继续保持不将 `sourceMove.actionCost` 覆盖为 `preparedMove.actionCost`，确保自动保存不会破坏等级公式；传入 `actionCostChoices` 供 `<datalist>` 渲染（或直接引用 `CONFIG.XJZL.actionCostChoices`）。

### 2.3 出招配置弹窗改造与既有显隐 Bug 修复
1. **`templates/apps/roll-config.hbs`** & **`styles/apps/_roll-config.css`**
   - 顶部保留第一行 `overrideMoveType`（招式类型）和 `overrideDamageType`（伤害类型，外层补充 `data-field="damageType"` 以便纯 Buff 气招模式下隐藏）。
   - 新增一行整宽布局 `data-section="cast-action"`（通过 `{{#unless showCastAction}}style="display:none;"{{/unless}}` 控制，野兽攻击时隐藏），包含 `<select name="castAction">{{selectOptions castActionChoices selected=currentCastAction}}</select>`，避免 3 列拥挤截断文案。
   - **暴击区显隐与勾选解耦**：
     - `data-section="crit"` 的初始隐藏判断改为 `{{#unless showCritSection}}display:none;{{/unless}}`。
     - 内部 `<input type="checkbox" name="canCrit" {{checked canCrit}} class="xjzl-rc-checkbox" />` 独立控制是否默认勾选「允许暴击伤害」。
   - 底部 `isDesperate` 行增加 `data-section="desperate"` 包装（纯 Buff 气招模式隐藏）；`isFree`（无消耗出招）保持在所有人物招式模式（含纯 Buff 气招）中可见。
   - 在 `styles/apps/_roll-config.css` 中为 `.xjzl-rc-root` 下的新行提供规整间距与选择器作用域样式（不污染全局样式）。
2. **`module/documents/item.mjs`**（`_promptRollConfiguration` & `roll`）
   - **`roll(moveId, options = {})`**：
     - 解析招式默认动作：`const defaultCastAction = normalizeCastAction(originalMove.actionCost, "major");`
     - 解析预选动作：`const initialCastAction = options.castAction ? normalizeCastAction(options.castAction, defaultCastAction) : defaultCastAction;`（供未来宏或提示卡直接传入预选动作）。
     - **纯 Buff 气招改弹窗，架招保持不弹窗**：`const needsDialog = move.type !== "stance";`。
     - 若跳过弹窗（`options.skipDialog` 或 `move.type === "stance"`），`effectiveCastAction = initialCastAction`，且默认 `config.canCrit = (move.type !== "counter") && (effectiveCastAction !== "reaction")`。
     - 弹窗返回后提取 `effectiveCastAction = normalizeCastAction(config.castAction, initialCastAction)`。
     - **严禁覆写 `move.actionCost`**（保留招式自身定义的原始动作）。
   - **`_promptRollConfiguration(move, effectiveMode = "attack", options = {})`**：
     - 接收 `defaultCastAction` 与 `initialCastAction`，渲染模板时传入：
       - `showCastAction: true`
       - `castActionChoices: getCastActionChoices(defaultCastAction)`
       - `currentCastAction: initialCastAction`
       - `showCritSection: (effectiveMode === "attack") && (move.type !== "counter")`
       - `canCrit: (move.type !== "counter") && (initialCastAction !== "reaction")`（纯 Buff 与治疗气招仅初始隐藏暴击区，默认值仍由施展动作决定，便于临时切回实招/虚招时显示正确勾选状态）
       - `actionType: move.actionType || "buff"`（供前端区分气招子类型 `buff`/`heal`/`attack`）。
     - **修复 `refreshUI()` 既有缺陷与统一攻击气招命中规则**（原代码未识别纯 Buff 气招导致误显攻击与暴击区，同时出招端对所有气招跳过命中骰但聊天卡仍要求内外功攻击提供命中骰导致结算中断）：
       - 统一命中判定与弹窗命中区显隐条件：以最终生效模式为 `attack`、非 `counter`、伤害类型为 `waigong` / `neigong` 为前提（移除 `item.mjs` 投骰与弹窗显隐中对 `qi` 的一律跳过）；由此 **攻击型气招 + 内/外功** 正常显示命中区并掷命中骰，配 `none`/精神/流失等非内/外功类型仍免骰（仍走攻击流程），**治疗与纯 Buff 气招** 保持各自原有流程，**反击/野兽攻击/脚本必中** 保留既有规则；确保弹窗、出招投骰与 `chat-manager.mjs#_resolveHitRoll` 使用同一套条件。
       - 当 `mType === "qi"` 且原招式 `actionType === "buff"`（纯 Buff 模式）时，隐藏 `damageType` 字段、`attack`、`feint`、`damage`、`crit`、`desperate` 区，只留 `招式类型`、`施展动作` 与 `无消耗出招`。
       - 当玩家在弹窗内把 `overrideMoveType` 临时切为 `real`/`feint`/`counter` 时，立即按新招式类型展开对应板块；切回 `qi` 时若为 `heal` 则只显 `damage` 与 `desperate`（按现有逻辑），若为 `attack` 则显 `damage`、`crit` 并按所选伤害类型决定是否显示 `attack` 命中区。
     - **绑定 `[name="castAction"]` 的 `change` 联动**：
       - 记录上一次选择 `prevAction`；当切换到 `"reaction"` 时自动将 `canCrit` 复选框置为 `false`；当从 `"reaction"` 切出到非 `"reaction"` 时自动将 `canCrit` 复选框置为 `true`；其余切换（如 `"major"` ↔ `"charge"`）保持当前勾选状态不动。
     - `ok` 回调额外返回 `castAction: getVal("castAction")`。
3. **配套合集包招式数据修正（纳入 Phase 1）**
   - **`data/wuxue/yuepu.json`**：《乐曲：送归咒》和《乐曲：送归咒·天籁》改回实招（`type: "real"`，移除 `actionType`），保留内功伤害与渡气对抗/延期伤害脚本。
   - **`data/wuxue/daofa.json`**：《雷劈五岳》改为纯 Buff 气招，移除雷霆增伤脚本。玩家手动击飞并选择实际击飞的目标，`hit_once` 按选中的非自身目标叠层。空放默认选中自身时不增加层数。
   - **`data/wuxue/other.json`**：《血遁》保留攻击气招和内功伤害，依赖本节统一命中规则正常掷骰命中与闪避，并保留气招不耗士气规则。

### 2.4 普通攻击 / 趁虚而入 / 野兽攻击适配（含修复既有 Bug）
- **`module/documents/actor.mjs`**（`rollBasicAttack` & `_promptBasicAttackConfig`）：
  1. 确定动作默认值：
     - `isCreatureAttack`：`defaultCastAction = null`，`showCastAction = false`（野兽攻击不展示施展动作下拉，也不走 `ActionTracker`）。
     - `isOpportunity`（趁虚而入）：`defaultCastAction = "reaction"`（若 `options.castAction` 传入则覆盖初始选中）。
     - 普通攻击：`defaultCastAction = "minor"`（若 `options.castAction` 传入则覆盖初始选中）。
  2. `_promptBasicAttackConfig` 与直接传参 / 未弹窗路径顺序（**先定实际动作，再补 `canCrit` 默认值**）：
     - 先合并 `options.config` 或等待 `_promptBasicAttackConfig` 弹窗返回值，再解析实际施展动作：`effectiveCastAction = isCreatureAttack ? null : normalizeCastAction(config.castAction ?? options.castAction, defaultCastAction)`。
     - 再按最终动作补齐 `config.canCrit` 默认值：若 `isCreatureAttack` 强制设为 `false`；否则若调用方（`options.config`）或弹窗显式传入了布尔值 `canCrit`（`typeof explicitCanCrit === "boolean"`）则保留该值，未显式传入时默认设为 `effectiveCastAction !== "reaction"`（防止宏只传 `options.config.castAction: "reaction"` 时 `canCrit` 错误沿用 `true`）。
     - `_promptBasicAttackConfig` 向 `roll-config.hbs` 传入 `showCastAction: !isCreatureAttack`、`castActionChoices`、`currentCastAction`、`showCritSection: !isCreatureAttack`、`canCrit: isCreatureAttack ? false : (initialCastAction !== "reaction")`。
     - 在 `render` 中绑定与 `item.mjs` 一致的 `castAction` → `canCrit` 自动取消/恢复勾选逻辑，并在 `ok` 回调中返回 `castAction`。
  3. **修复趁虚而入误扣次要动作的既有 Bug**：
     - 将当前写死的 `if (!isCreatureAttack) ActionTracker.consumeAction(this, "次要动作");` 替换为 `if (!isCreatureAttack && effectiveCastAction) ActionTracker.consumeAction(this, effectiveCastAction);`。
  4. 在 `rollBasicAttack` 的 `attackContext`、`checkContext` 调用 `injectCastActionArgs(ctx, effectiveCastAction)`，并在 `chatData.flags["xjzl-system"]` 中持久化 `castAction: effectiveCastAction` 与 `defaultCastAction`。

### 2.5 `ActionTracker` 兼容枚举与不消耗动作
1. **`module/applications/action-tracker.mjs#consumeAction(actor, actionCostStrOrKey)`**
   - 兼容英文标准 key（`swift`/`minor`/`major`/`charge`/`full`/`reaction`/`free`）及既有中文字符串。
   - 当结果为 `"free"`（即 `"free"` / `"无"` / `"不消耗动作"`）时直接 `return`，不扣减任何动作标记。
   - 保持现有权限检查与设置开关（`enableActionTracker`）逻辑不变。
2. **`module/documents/item.mjs#roll`**
   - 将 `if (move.actionCost) ActionTracker.consumeAction(actor, move.actionCost);` 改为 `if (effectiveCastAction) ActionTracker.consumeAction(actor, effectiveCastAction);`。
   - 保持在 `PRE_ATTACK` 脚本检查与资源余额校验/扣除**之后**执行，确保 `preAttack` 中因条件不足（如离恨层数不够）`args.abort = true` 时不会误扣动作。

### 2.6 全链路脚本只读注入（攻击侧 + 聊天卡持久化 + 防御侧透传）
1. **出招阶段（3 处聊天卡构建入口须全量对齐）**：
   - `item.mjs#roll` 对 `preAttackContext`、`attackContext`、`checkContext` 均调用 `injectCastActionArgs(ctx, effectiveCastAction)`（涵盖架招、纯 Buff 气招及常规招式）；`actor.mjs#rollBasicAttack` 对 `attackContext`、`checkContext` 调用 `injectCastActionArgs(ctx, effectiveCastAction)`。
   - **全部 3 处独立构建 `move-card.hbs` 与 `flags["xjzl-system"]` 的位置**（`item.mjs#roll` 的**架招提前返回分支**、`item.mjs#roll` 的**常规招式分支**、`actor.mjs#rollBasicAttack` 分支）均须保存 `castAction: effectiveCastAction` 与 `defaultCastAction`。
2. **聊天卡结算阶段（`module/managers/chat-manager.mjs`）**：
   - 新增辅助函数 `resolveCardCastAction(flags, move)`：
     - 优先读取 `flags?.castAction` 并调用 `normalizeCastAction(flags.castAction, null)`；
     - 若是系统更新前遗留的旧聊天卡（无 `flags.castAction`）：
       - `flags.moveId === "creature-attack"` → `null`
       - `flags.moveId === "opportunity-attack"` → `"reaction"`
       - `flags.moveId === "basic-attack"` → `"minor"`
       - 其余读取 `move?.actionCost`，经 `normalizeCastAction(move.actionCost, "major")` 兜底（注意若传入的 `move` 未经衍生解析而含 `@{...}` 公式，先使用已解析的 `item.system.moves` 中的 `move`）。
   - 在全部 **9 处** `runScripts` 调用位置（与 `injectWeaponArg` 对齐：补算目标 `CHECK`、自动应用 `PRE_DAMAGE` / `HIT` / `HIT_ONCE`、手动应用 `PRE_DAMAGE` / `HIT` / `HIT_ONCE`、治疗与 Buff 应用 `HIT` / `HIT_ONCE`）调用 `injectCastActionArgs(ctx, cardCastAction)`。
   - 在调用 `targetActor.applyDamage({...})`（自动结算与手动结算两处）时显式传入 `castAction: cardCastAction`。
   - **对抗/豁免延期伤害透传（如《空空如也》《司空见惯》）**：在 `chat-manager.mjs` 结算 `Macros.requestContest` / `Macros.requestSave` 触发的 `targetDamage` 调用 `actor.applyDamage({...})` 时，支持透传 `...(damageConfig.castAction ? { castAction: damageConfig.castAction } : {})`（以及 `resourceConfig.castAction`），确保 Phase 2 在 `targetDamage` 写入 `castAction: args.castAction` 后，清玉套装等防御侧脚本对延期反应伤害同样生效。
3. **防御与受击阶段（`module/documents/actor.mjs#applyDamage`）**：
   - 在 `applyDamage(data = {})` 入口读取 `const castAction = data.castAction ? normalizeCastAction(data.castAction, null) : null;`。
   - 在 `avoidContext`（`AVOIDED`）、`preDefContext`（`PRE_DEFENSE`）、`takeContext`（`PRE_TAKE`）及 `damagedContext`（`DAMAGED`）均调用 `injectCastActionArgs(ctx, castAction)`。
   - 注：`actor.mjs#_applyDamage` 经 `serializeResourceContext(data)` 走 GM socket 转发时，纯字符串字段 `castAction` 会自动原样保留，无需修改 `module/socket.mjs`。

### 2.7 聊天卡动作覆写徽章
1. **3 处模板渲染入口对齐（`item.mjs#roll` 架招提前返回分支、`item.mjs#roll` 常规分支、`actor.mjs#rollBasicAttack` 分支）**：
   - 向 `move-card.hbs` 模板数据补充：
     - `isCastActionOverridden: Boolean(effectiveCastAction && defaultCastAction && effectiveCastAction !== defaultCastAction)`
     - `castActionKey: effectiveCastAction`
     - `castActionLabel: getCastActionLabel(effectiveCastAction)`
2. **`templates/chat/move-card.hbs`** & **`styles/base/_chat.css`**：
   - 仅当 `isCastActionOverridden` 为 `true` 时，在卡片头部的副标题行旁边渲染一个紧凑徽章（如 `<span class="move-card-action-badge is-{{castActionKey}}">{{castActionLabel}}</span>`），常规按默认动作施展时完全不显示，零视觉噪音。
   - `.move-card-action-badge` 样式限定在 `.xjzl-chat-card.move-card` 下，反应与免动作可采用醒目的暖色/青色描边胶囊区分。

### 2.8 文档同步、单测覆盖与阶段一验收点
1. **`docs/SCRIPT_ENGINE.md`**：
   - 同步在 `preAttack`、`attack`、`check`、`preDamage`、`hit`、`hit_once`、`avoided`、`preDefense`、`preTake`、`damaged` 的上下文表格中登记只读不可枚举属性 `args.castAction`、`args.isReaction`、`args.isFreeAction`，明确“通过 `args.*` 读取、不可直接写、未改变 `move.actionCost` 原值”的契约。
2. **`tests/cast-action.test.mjs`**：
   - 编写独立 Node 回归测试（并确认被 `npm test` 纳入），验证：
     - `normalizeCastAction` 对全部 7 项英文枚举、中文名、`"无"`、`"不消耗动作"`、未知值回退以及全库 18 个等级公式解析结果的正确映射；
     - `injectCastActionArgs` 的不可枚举性（`Object.keys(ctx)` 不包含这 3 个属性）与只读不可写语义；
     - `getCastActionChoices` 对默认项后缀的正确拼接；
     - `ActionTracker.consumeAction` 对英文 key、中文名与 `"free"`/`"无"` 跳过扣减的行为；
     - 旧聊天卡缺 `flags.castAction` 时的兜底推断逻辑。
3. **阶段一验收与审阅停靠点**：
   - **已通过** `npm test` 和代码审阅。
   - Foundry VTT V14 实机核验待办：
     1. 实招 / 虚招 / 反击 / 攻击气招 / 治疗气招 / 纯 Buff 气招 / 架招 / 普通攻击 / 趁虚而入 / 野兽攻击 弹窗布局与显隐正常；
     2. 切到「反应动作」自动取消 `canCrit`，切回「主要动作」恢复 `canCrit`，手动重勾生效；
     3. 趁虚而入默认扣反应动作，选「不消耗动作」时仍照常消耗士气。武学招式分别验证免基础资源和免动作两种配置；
     4. 动作被覆写时聊天卡显示徽章，未覆写时不显示；
     5. 已能正常结算的旧聊天卡缺少施展动作记录时仍可应用伤害；
     6. 武学编辑器输入等级公式（如《严阵以待》）与使用 `<datalist>` 选择动作均可正常保存且不覆盖公式；
     7. 重建武学合集包（`game.xjzl.seed.wuxue()`）后验证：《血遁》能正常掷骰、命中/闪避且不耗士气；《乐曲：送归咒》与《乐曲：送归咒·天籁》按实招消耗士气、命中后才发起渡气对抗且伤害只提交一次；《雷劈五岳》按有效击飞目标叠层，空放不因默认选中自身获得一层雷霆。

---

## 三、第二部分：合集包武学与跨物品脚本改造计划（Phase 2）

> 执行前必读 `.claude/SEEDING_GUIDELINES.md` 与 `docs/SCRIPT_ENGINE.md`。
>
> 严禁手工修改 `packs/` LevelDB；修改 `data/` 源 JSON 后校验 JSON 格式并通过 `game.xjzl.seed.<type>()` 重建合集包，同时同步更新对应 `automationNote`。

本次已对全库 **846 套武学 / 2721 个招式** 以及所有内功、武器、防具、奇珍、特性进行了全量人工审计，分类清单如下：

### 3.1 A 类：移除二次弹窗，改读 `args.castAction` / `args.isReaction`（共 10 条招式）

| 序号 | 源文件 | 武学 / 招式 | 原配置 / 现状问题 | 改造要点 |
|---|---|---|---|---|
| A1 | `data/wuxue/canglancaobang.json` | **船拳 / 浑水摸鱼** | **源数据 Bug**：类型 `feint`，但 `actionCost` 错填为 `"反应动作"`（原文为 `"主要动作"`）；`check` 脚本弹窗问是否反应出招。 | 修正 `actionCost` 为 `"主要动作"`；`check` 删除 `DialogV2.confirm`，改为 `if (args.isReaction && unstable) { args.flags.grantFeint += 1; }`；同步更新 `automationNote`。 |
| A2 | `data/wuxue/emeipai.json` | **玉女剑法 / 青女素娥** | `real`, `主要动作`；`attack` 弹窗问是否蓄力释放以伤害 `+5 + (lvl-1)*5`。 | 删除 `DialogV2.confirm`，改为 `if (args.castAction === "charge")` 自动加伤（释放距离 +2 仍保持手动）；同步更新 `automationNote`。 |
| A3 | `data/wuxue/gongchuagn2026.json` | **皴山泼江九法（人/地）（玉阙书珍劫） / 悬泉飞瀑** | `real`, `主要动作`；**原脚本漏判**：原文主动命中即倒地，半空反应则立即落地并倒地；原 `hit` 弹窗确认反应后才给 `prone`。 | `hit` 删除 `DialogV2.confirm`；正常命中即自动添加 `prone`，当 `args.isReaction` 时追加半空落地倒地提示（不再要求手动扣反应）。 |
| A4 | `data/wuxue/jianfa.json` | **万剑诀 / 尘剑悠然** | `real`, `主要动作`；`hit` 弹窗问是否反应动作施展以发起悟性对抗。 | `hit` 删除 `DialogV2.confirm`，改为 `if (!args.isHit || !args.isReaction) return;` 直接发起 `Macros.requestContest`（移除手动扣反应提示）。 |
| A5 | `data/wuxue/qimen.json` | **天狼箭 / 射天狼** | `real`, `蓄力动作`；`attack` 弹窗问是否反应对空并写 `tianlangMidAir` 临时 flag。 | 保留 `preAttack` 持节减怒弹窗；删除 `attack` 中对空反应 `DialogV2.confirm` 与 `tianlangMidAir`。因本招为直线 AOE 且击落和破架只作用于**半空目标**，常规蓄力零弹窗；仅当 `args.isReaction` 时在命中结算阶段（如 `hit_once` 多选确认命中的半空目标，或由玩家确认/手动处理）仅对半空目标执行破架与倒地，避免误伤直线上地面目标。 |
| A6 | `data/wuxue/sanshou.json` | **鹿衔花 / 鹿衔花**（外功版、内功版 **共 2 条**） | `real`, `主要动作`；`attack` 问友方攻击人数，`hit` 再弹窗问是否连携反应攻击。 | 保留 `attack` 友方人数弹窗；`hit` 删除连携反应 `DialogV2.confirm`，改为 `if (args.isReaction)` 自动附加 1 回合 `unstable`（下盘不稳）。 |
| A7 | `data/wuxue/tushou.json` | **空明掌法 / 空空如也** | `real`, `主要动作`；`attack` 弹窗选主动/反应并写 `kongkongIsReaction` 临时 flag。 | 删除 `DialogV2.confirm` 与 `kongkongIsReaction`；`attack`/`preDamage`/`hit` 统一直接判断 `args.isReaction`；`targetDamage` 顺带透传 `castAction: args.castAction` 使防御侧反应联动生效。 |
| A8 | `data/wuxue/xiao.json` | **越瘴羽弓 / 瘴羽劲射** | `real`, `主要动作`；`hit` 弹窗问是否半空反应射击，原注释写必中需手动。 | 新增 `attack` 脚本 `if (args.isReaction) { args.flags.alwaysHit = true; }`；`hit` 删除 `DialogV2.confirm`，改为 `if (args.isReaction)` 自动倒地+`10 * lvl` 额外毒素伤害。另：**Phase 2 改动前需明确该直调 `target.applyDamage` 的额外毒伤是否计作反应动作伤害**——若计作反应伤害须显式传入 `castAction: args.castAction` 以触发清玉等防御侧效果，若按额外来源独立结算则不传，并在注释与验收中写明。 |
| A9 | `data/wuxue/qinwangfu.json` | **鸳鸯双刀 / 龙凤双笙** | `real`, `全回合动作`；`attack` 弹窗问是否消耗 1 层 `renzhe` 降为蓄力并伤害 +20。 | 删除 `DialogV2.confirm`；改为 `preAttack` 检查是否持有 `renzhe` 并在 `args.scriptFlags` 记账，待内置资源校验和扣费通过后在 `attack` 实际扣 1 层 `renzhe` 并加伤 +20（若无 `renzhe` 而因其他效果用蓄力，不强制阻断，仅提示未消耗仁者）。 |
| A10 | `data/wuxue/daofa.json` | **正两仪双刀 / 颠倒阴阳** | `real`, `主要动作`；**原脚本 Bug**：`attack` 弹窗问合击并写 `args.flags.isTeamAttack`，但 `hit` 错读了 `args.flags?.isTeamAttack`（应为 `args.scriptFlags`）。 | 常规主要动作零弹窗；仅当 `args.castAction === "charge"` 且自身有 `阴阳调和` 时，保留 `attack` 确认弹窗以确认“3 米内处于阴阳调和状态的队友是否参与合击”（队友动作与怒气继续手动处理），确认后再应用倍率补正（`+Math.floor(liliang * 0.2)`）并写 `args.flags.isTeamAttack = true`；`hit` 修复为 `args.isHit && (args.scriptFlags?.isTeamAttack || args.isManual)` 施加 2 回合 `阴阳逆乱`。 |

> 说明：`data/wuxue/daofa.json`、《山海剑式》《连山六气掌》等招式中的其余弹窗属于消耗层数/资源/选目标/投入怒气，与施展动作无关，**不在本次移除范围内**。

---

### 3.2 B 类：修复默认误触发反应/变体效果，补加动作守卫（共 11 条招式）

| 序号 | 源文件 | 武学 / 招式 | 现状 Bug | 改造要点 |
|---|---|---|---|---|
| B1–B6 | `data/wuxue/huashanpai.json` | **独孤剑诀 / 破剑诀、破索诀（失传）、破掌诀（失传）、破刀诀（失传）、破枪诀（失传）、破鞭诀（失传）**（共 6 条） | `attack` 脚本未判断施展动作，主动释放时也会错误发起武学内功压制对抗。 | 在这 6 招的 `attack` 脚本开头增加 `if (!args.isReaction) return;`，仅反应施展时才发起压制对抗；同步更新 `automationNote`。 |
| B7 | `data/wuxue/qingtianmen.json` | **玄铁五剑 / 斩钢削铁**（`real`, `主要动作`） | `hit` 无条件添加 `prone`，但原文仅对半空目标用反应动作释放时才击倒。 | 改为 `if (args.isHit && args.isReaction)` 才添加 `prone`。 |
| B8 | `data/wuxue/other2.json` | **玄蛇索魂 / 地蟒翻身**（`real`, `蓄力动作`） | 原文“被击倒时可消耗反应施展并顺势立即站起”；原 `attack` 未判断 `args.isReaction` 就移除自身 `prone`。 | 起身逻辑改为 `if (args.isReaction && actor.effects.some(e => e.statuses?.has("prone")))`（尘沙区域照常生成）。 |
| B9 | `data/wuxue/sihaibiaomeng.json` | **地术拳 / 海底跤龙**（`real`, `主要动作`） | 原文“若自身与目标同时处于倒地状态，可消耗反应动作释放此招，且招式伤害+10”；原 `preDamage` 未判断 `args.isReaction`。 | 按规则应改为 `if (args.isReaction && actor.statuses.has("prone") && args.target.statuses.has("prone"))`。**（Phase 2 改动前再向用户最终确认主动倒地是否确不加伤）** |
| B10 | `data/wuxue/tushou.json` | **螳螂拳 / 螳螂叩首**（`real`, `主要动作`） | 原文“目标倒地时可消耗反应加错骨；若有展翅则可用蓄力动作凌空释放并击倒且移除展翅”；原 `hit` 未判反应就加错骨，且未实现蓄力分支。 | 错骨改为 `if (args.isHit && args.isReaction && isProne)`；新增蓄力分支：当 `args.castAction === "charge"` 且持有 `slug: "zhanchi"`（展翅）时，`attack` 记录 `scriptFlags` 标记（或校验），`hit` 对命中目标加 `prone`，`hit_once` 移除 `zhanchi`。 |
| B11 | `data/wuxue/xiao.json` | **长生绝 / 虚实相生**（`feint`, `主要动作`） | 原文“架招存在时可升级为蓄力动作，虚招对抗优势”；原 `attack` 仅判断 `stanceActive` 就给优势。 | 改为 `if (actor.system.martial.stanceActive && args.castAction === "charge") { args.flags.feintLevel += 1; ... }`。 |

---

### 3.3 C 类：新增反应与动作变体自动化（共 32 条招式）

#### C1. 反应施展具有不同效果（27 条）

| 序号 | 源文件 | 武学 / 招式 | 默认动作 | 改造要点 |
|---|---|---|---|---|
| C1 | `data/wuxue/bishou.json` | **百笔绘 / 山坠石** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，自动给目标添加 `prone`（击落）。 |
| C2 | `data/wuxue/bishou.json` | **囚徒刺 / 人入囚笼** | `主要动作` | 采用现有两段扣层模式：`preAttack` 若 `args.isReaction` 仅检查 `slug: "lihen"` 层数是否 `>= 6`（不足则 `args.abort = true`），并把本次要扣层数写入 `args.scriptFlags`；待内置资源校验和扣费通过后，再在 `attack` 实际扣减 6 层（沿用现有扣费行为，不为 `attack` 后续可能的中止引入额外事务/回滚机制）。**蓄劲层数口径待 Phase 2 前确认**：现有 `hit` 读取结算时剩余离恨，在 `attack` 先扣 6 层后，恰好持有 6 层的角色将获得 0 层蓄劲；若规则按**施展时持有的离恨**算，须在 `attack` 扣层前把原始层数写入出招快照（`args.flags` → `args.scriptFlags`），由 `hit` 优先读快照；若按**剩余离恨**算则保留现有读取方式。**验收须覆盖恰好持有 6 层离恨的用例。** |
| C3 | `data/wuxue/canglancaobang.json` | **孤峰狂剑 / 石破天惊** | `蓄力动作` | 反应时仅应对**半空目标**施加 `prone`：因本招为直线 AOE（可能同时命中地面与半空目标），反应施展时可在命中阶段确认半空目标后再加 `prone`（或由玩家确认/手动区分，避免误倒地面目标）。 |
| C4 | `data/wuxue/canglancaobang.json` | **破船锥法 / 凿船破板** | `主要动作` | 仅在**目标处于水中且以反应动作施展**时无视格挡：常规主要动作零弹窗；当 `args.isReaction` 时，因系统无法可靠识别水域，由玩家确认（或手动处理）目标处于水中后再启用无视格挡。脚本固定选用其一：`preDamage` 写 `args.config.ignoreBlock = true`，或 `check` 写 `args.flags.ignoreBlock = true`（勿混写）。 |
| C5 | `data/wuxue/canglancaobang.json` | **破船锥法 / 恶蛟索命** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，额外添加 1 回合 `root`（禁足）。 |
| C6 | `data/wuxue/canglancaobang.json` | **破船锥法 / 凿龙断骨** | `主要动作` | 同 C4：仅目标处于水中且 `args.isReaction` 时无视格挡；常规主要动作零弹窗，`args.isReaction` 时由玩家确认水域条件后再写 `preDamage` 的 `args.config.ignoreBlock = true`（或 `check` 的 `args.flags.ignoreBlock = true`）。 |
| C7 | `data/wuxue/daofa.json` | **三板斧 / 鬼剔牙** | **Bug: 填了`反应动作`** | **修正 `actionCost` 为 `"主要动作"`**（原文明确为主动作，仅因【劈脑袋】触发时用反应释放）；新增 `attack`：`if (args.isReaction) { args.flags.bonusFeint += Math.max(1, move.computedLevel || 1); }`（初始虚招 +1，每级 +1）。 |
| C8 | `data/wuxue/fenghuayuan.json` | **刃下心 / 玄天引地** | `主要动作` | `hit` 修改：当 `args.isHit && args.isReaction` 时自动添加 `prone`（不再仅发手动提醒）；非反应时保留无架招击飞 1 米提醒。 |
| C9 | `data/wuxue/gaibang.json` | **莲花掌法 / 藕断丝连** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C10 | `data/wuxue/gongchuagn2026.json` | **四藤绞虎阵 / 万藤穿心（战法）** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，自动添加 1 回合 `prone`；`hit_once` 仅在 `!args.isReaction` 时发阵眼反应回弹提醒。 |
| C11 | `data/wuxue/gunfa.json` | **疯魔棍法 / 疯癫乱棍** | `主要动作` | 新增 `hit`：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C12 | `data/wuxue/huashanpai.json` | **西岳三仙剑（地） / 一命归阴** | `主要动作` | 新增 `hit`：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C13 | `data/wuxue/jianfa.json` | **仙授剑法 / 白骨成丘山** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C14 | `data/wuxue/mingjiao.json` | **鹰爪擒拿手 / 鹰撮霆击** | `蓄力动作` | 新增 `hit`：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C15 | `data/wuxue/qimen.json` | **六合圈 / 羽飞双擎** | `蓄力动作` | 新增 `attack`：若 `args.isReaction`，`args.flags.damageResult.damage += 10;` 并补充 breakdown。 |
| C16 | `data/wuxue/qingtianmen.json` | **神剑四式 / 快势-惊雷闪电** | `主要动作` | 新增 `attack`：若 `args.isReaction`，`args.flags.alwaysHit = true;`（看破反应必中，保留投掷）。 |
| C17 | `data/wuxue/sihaibiaomeng.json` | **百鸟朝凤枪 / 鸾凤分飞** | `主要动作` | `hit` 修改：当 `args.isHit && args.isReaction && hasBainiao` 时自动添加 `prone`，代替原手动提示卡。 |
| C18 | `data/wuxue/tushou.json` | **碎石脚 / 碎石开山** | `主要动作` | 新增 `hit`：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C19 | `data/wuxue/tushou.json` | **惊涛骇浪掌 / 大浪淘沙** | `蓄力动作` | 采用与 C2 同一两段扣层模式：`preAttack` 若 `args.isReaction` 仅检查 `slug: "jingtao"`（惊涛）是否 `>= 1`（不足则 `args.abort = true`），并把待扣层数写入 `args.scriptFlags`；待内置资源校验和扣费通过后，再在 `attack` 实际扣减 1 层（沿用现有扣费行为，不做额外回滚）。 |
| C20 | `data/wuxue/wanfosi.json` | **八部天龙剑 / 天人掷电** | `主要动作` | **严格使用 `hit_once`（不可用 `hit`，避免多目标命中重复加层）**：保证每次施展最多获得 1 层 `化身`（`thisItem.effects.getName("化身")`，`slug: "wuxue_babu_huashen"`）。触发须同时满足 `args.isReaction`、至少命中一个目标（`args.hitCount > 0`）且满足**半空目标**条件；因半空条件无法可靠识别，常规主要动作零弹窗，仅在 `args.isReaction && args.hitCount > 0` 时由玩家确认本次命中了半空目标后再添加 1 层化身。 |
| C21 | `data/wuxue/xiao.json` | **沧澜水刃 / 浪涌穿舟** | `主要动作` | 新增 `attack`（`if (args.isReaction) args.flags.alwaysHit = true;`）与 `hit`（`if (args.isHit && args.isReaction)` 添加 `lvl` 回合 `unstable`）。 |
| C22 | `data/wuxue/xiao.json` | **长生绝 / 万象更新** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C23 | `data/wuxue/xiao.json` | **七秀七绝 / 梨花飘雪** | `主要动作` | **主目标照常结算 `0.6` 神采倍率（不可对主目标减伤）。** 当 `args.isReaction` 且持有 `slug: "jianying"`（剑影）时，在主目标命中后（`hit`），先通过 `args.targetTokenUuid` 解析主目标 Token 及其所在场景（不依赖当前画布与场景距离单位）；在主目标 Token 有效且所在场景有网格（`scene?.grid && !scene.grid.isGridless`）时，沿用光环范围口径调用 `await game.xjzl.aura.queryTokens(targetTokenDoc, { radius: 3, faction: "all", includeSelf: false })`，再按**出招者阵营**筛选敌方并按 `Actor.uuid` 去重；通过 `applyDamage` 逐个结算 `0.4` 神采倍率的内功伤害并显式透传 `castAction: args.castAction`（使清玉等防御侧效果正常生效），随后移除 `jianying`。附带伤害不另开攻击卡，统一发一张结果卡列出实际受伤目标，并提示这些目标虚招对抗结果减 `lvl`（由玩家手动处理）；找不到主目标 Token 或主目标所在场景无网格时，保留主目标正常结算，并在结果卡中提示手动处理附带伤害与虚招减值。 |
| C24 | `data/wuxue/zhenwujiao.json` | **太极剑法 / 剑化阴阳** | `蓄力动作` | 新增 `hit`：若 `args.isHit && args.isReaction`，自动添加 `prone`。 |
| C25 | `data/wuxue/zhenwujiao.json` | **全真剑法 / 一叶扁舟** | `主要动作` | `hit` 修改：条件改为 `if (args.isHit && (!args.target.system.martial.stanceActive || args.isReaction))` 添加 `prone`（反应对空不要求目标无架招）。 |
| C26 | `data/wuxue/zhenwujiao.json` | **青萍剑法 / 古月沉江** | `主要动作` | `hit` 新增：若 `args.isHit && args.isReaction`，自动添加 `prone`（非反应无架招保留击飞 1 米提示）。 |
| C27 | `data/wuxue/zhenwujiao.json` | **太极拳 / 蛟龙出海** | `蓄力动作` | 反应时仅对**半空目标**施加击落 `prone`：因本招为周围 AOE（可能同时命中地面与半空目标），仅对确认处于半空的命中目标添加 `prone`（避免误倒地面目标）。 |

#### C2. 非反应动作变体（不消耗动作 / 全回合 / 次要，共 5 条）

| 序号 | 源文件 | 武学 / 招式 | 默认动作 | 改造要点 |
|---|---|---|---|---|
| C28 | `data/wuxue/daofa.json` | **三板斧 / 掏耳朵** | `蓄力动作` | 常规蓄力动作零弹窗；仅当 `args.isFreeAction` 时先弹窗确认是否为【鬼剔牙】派生（避免其他免动作来源误获 +50 或误覆盖整次 AOE），确认后再应用 `args.flags.damageResult.damage += 50`（单体选目标保持手动）。另注意：`RollConfig` 的 `canCrit` 仅控制暴击倍率而不提供“必暴”勾选，强制暴击对应脚本 `args.flags.forceCrit`（或由 GM 手动结算暴击）。 |
| C29 | `data/wuxue/sanshou.json` | **太阴伏魔掌 / 太阴伏魔掌** | `蓄力动作` | 原配置为 `0.5 * neixi`。新增 `attack`：若 `args.castAction === "full"`，补足 `0.5→0.7` 内息倍率差值 `+Math.floor((actor.system.stats.neixi?.total || 0) * 0.2)`。 |
| C30 | `data/wuxue/tushou.json` | **灭神掌 / 苍生尽灭** | `蓄力动作` | 改用 `preDamage` 实现对空变体零伤害：不在 `attack` 把伤害设 0（防止后续增伤脚本或 Shift 手动加值加回），而是在 `preDamage` 中当 `args.isReaction || args.castAction === "minor"` 时设置 `args.config.skipDamage = true`（保留命中与 `hit`/`hit_once` 后效，跳过默认伤害提交），并仅对确认处于半空的目标发送 GM 手动扣 5 点最大气血上限的提示；常规蓄力照常结算伤害且不发对空警告。 |
| C31 | `data/wuxue/qinwangfu.json` | **五郎八卦棍 / 挑纵手** | `主要动作` | 采用两段扣层：`preAttack` 若 `args.isFreeAction` 且持有 `slug: "gunshi"` 层数 `>= 3` 时写入 `args.scriptFlags` 标记（不足 3 层可能是外部效果免动作，仅提示不强行阻塞）；待内置资源校验和扣费通过后在 `attack` 实际扣除 3 层。 |
| C32 | `data/wuxue/yueqi.json` | **清平曲 / 白发谁家翁媪** | `蓄力动作` | 采用两段扣层：`preAttack` 若 `args.isFreeAction` 且同时持有 `qingping_qi`、`qingping_cheng`、`qingping_zhuan` 时写入 `args.scriptFlags` 标记（不足时仅提示）；待内置资源校验和扣费通过后在 `attack` 实际移除此三状态。 |

---

### 3.4 D 类（推荐同步推进）：跨物品与延期联动（共 6 组 9 项）

| 序号 | 源文件 | 物品 / 武学 | 联动机制与改造要点 |
|---|---|---|---|
| D1 | `data/wuxue/gunfa.json` | **极烈神枪 / 焚江**（`焚江煮海` AE，`slug: "fenjiang"`） | `hit` 施加 AE 时把等级对应伤害加成（`10`/`20`/`30`）写入 AE flag，并在 `焚江煮海` AE 上绑定 `attack` 脚本：`if (args.isReaction && args.actionType === "attack") { args.flags.damageResult.damage += bonus; ... }`（**必须检查 `args.actionType === "attack"`，避免治疗气招复用 `damageResult.damage` 时误增治疗量**），取消“需玩家手填”的提示。**验收需覆盖：反应攻击命中加伤、反应治疗气招不加治疗量。** |
| D2 | `data/weapons/blade.json` | **绣春刀** | 为武器增加/挂接 `preAttack` 脚本：`if (args.isReaction && args.item?.type === "wuxue") { args.costConfig.mp = Math.max(0, args.costConfig.mp - 5); }`（需确认仅装备时收集执行，按 `collectScripts` 既有规则）。 |
| D3 | `data/weapons/unarmed.json` | **破云指环** | 为武器挂接 `attack` 脚本：`if (args.isReaction && args.actionType === "attack") { args.flags.damageResult.damage += 20; args.flags.damageResult.breakdown += ...; }`（同样须限定 `args.actionType === "attack"`，不加成反应治疗）。**验收需覆盖：反应攻击与反应治疗各一例。** |
| D4–D7 | `data/armor/{head,top,bottom,shoes}.json` | **清玉头饰、清玉上衣、清玉下衣、清玉鞋**（4 件） | 借助 Phase 1 透传至防御侧的 `args.isReaction`，在暴击倍率和常规减伤结算后各挂接 `preTake` 脚本：`if (args.isReaction) { args.output.damage = Math.max(0, args.output.damage - 10); }`（避免在 `preDefense` 被暴击倍率放大或被保底 1 伤抬回）。**验收需覆盖：普通反应命中、反应暴击、多件叠加（最低减至 0）。** |
| D8 | `data/neigong/jianghushili3.json` | **《五绝神典》** | 原文“你以反应动作释放的招式若需要命中检定且造成暴击，招式伤害现在可以翻倍”。可在 `preDamage` 中判断 `if (args.isReaction && ["waigong", "neigong"].includes(args.config?.type) && args.move?.type !== "counter" && args.move?.type !== "qi" && args.outcome?.isCrit) args.config.applyCritDamage = true;`（改造前与用户核对阶段界限）。 |
| D9 | `data/wuxue/tushou.json` | **空明掌法 / 司空见惯** | **补齐延期反应伤害透传**：修改 `hit` 脚本，在 `winObj.targetDamage` 中补充写入 `castAction: args.castAction`，配合 §2.6 结算端透传，确保《司空见惯》对抗胜利造成的反伤能被防御侧识别为反应动作。**验收需覆盖：对抗成功后的伤害正常触发清玉套装减伤。** |

---

### 3.5 E 类：明确保持原样 / 无需修改脚本的条目
1. **纯触发时机不同、无额外数值或状态差异的招式（50+ 条）**：
   - 例如：《阴沟石·静夜石出》《潇湘水云曲·云水奔腾》《滚地刀法·抛珠滚玉》《辛酉刀法·持刀击贼势》《苗刀十二式·朝天刀势》《居合·横一文字》《侍从之剑·英勇打击》《峨眉刺法·喜鹊穿枝》《峨眉绵掌·白水秋风》《无尘刀法·无香无味》《神雷九刀·撕天裂地/天雷屠龙》《虚寂剑法·视而不见》《太乙玄门剑·寒梅吐玉》《疾雷剑诀·惊蛰》《碧月剑法·碧月青天》《长生剑歌·情游四海》《巫鬼箓·判官醉酒》《破锋八刀·连环提柳》《射雕弓·弯弓饮羽》《荡寇刀法·马革裹尸》《醉梦笔录·尊酒相逢》《追魂夺命钩·命悬一线》《厚土弯刀·灰头土脸》《锐金箭法·强弓硬矢》《焚心圣火令·火中取栗》《夺命十三剑·封喉》《千丝万罗·千丝万缕/残丝断魂》《烈云神箭·烈矢惊天》《袖里回风》《风息刀法·风绝奔属》《梅花刀·欺身而上》《山秋指法·层楼问愁》《醉拳·叠臂栽碑》《摩柯伏魔掌·度尽众生》《无相戒刀·无念刀》《神龙爪·乌龙探爪/龙行乾坤》《如来神掌·第一式》《十二形拳·龙拳/虎拳》《山林钩·穿林打叶》《嵩山剑法·中门见岳》《摧魂掌·摧心夺命》《雨林缠丝手·毒蛙弹腿》《大南破山刀·石裂劈刀》《凶兽枪法·猪突猛进》《玄冥神掌·玄冰虚拍》《逍遥剑法·拨雾寻幽》《勾魂七杀·夺魂索命》《阎王棍·大热恼》《言实剑法·巧舌如簧》《周公剑·月明星稀》《玄虚刀法·岱宗如何》等。
   - **原因**：有了 Phase 1 后，玩家只需在出招弹窗把「施展动作」切为 `"反应动作"` 或 `"不消耗动作"`，即可自动完成动作扣减、取消默认暴击伤害、聊天卡徽章展示以及享受到 D 类跨物品联动，无需在这些招式上写脚本。
2. **仅涉及距离、位移、拉扯、AOE 范围变化或跨队友合击**（如《落英缤纷》蓄力距离+3、《乌云盖顶》反应距离+4、《神女舞·流逝水》拉扯、《佛山无影脚·防不胜防》击飞3米、《四象掌法·推窗望月》拉扯1米、《玉女剑法·凤舞天罗》击飞高空、《明月剑法·白云一片去悠悠》方向放光环、《反两仪双剑·阴阳易位》队友反应合击等）：按系统边界继续保持手动。
3. **架招 / 反击招式 / 仅发“另一招”连招提示卡的招式**（如《虎目圆瞪》《压城》《束带揽魂》《云山雾绕》《暗箭难防》等）：保持现有提示卡逻辑；系统底座已为 `item.roll(moveId, { castAction })` 预留参数，后续如需给提示卡加快捷出招按钮可平滑扩展。

---

## 四、执行节奏与验收清单

1. **Step 1（已完成）**：完成施展动作底座、配套武学源数据修正、Node 回归与代码审阅。Foundry 实机核验见第 2.8 节。
2. **Step 2（待启动）**：按第三章分批改造合集源数据（先 A、B 类，再 C 类，D 类确认后实施），校验 JSON 后在 Foundry 中重建对应合集包并抽样实测。
