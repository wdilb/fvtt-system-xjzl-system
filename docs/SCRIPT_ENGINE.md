# 脚本引擎手册

本手册面向物品、招式、特性和 Active Effect（AE）脚本作者，说明脚本触发器、上下文和公共 API。仅依赖本文列出的上下文字段、可写字段和公共方法。

| 想做什么 | 从这里开始 |
| --- | --- |
| 第一次给物品写脚本 | [快速开始](#快速开始) · [执行模型](#执行模型) |
| 判断某个效果放在哪一步 | [触发流程与选择速查](#触发流程与选择速查) · [触发器完整参数参考](#触发器完整参数参考) |
| 造成伤害、治疗或扣费 | [公共结算 API](#公共结算-api) · [失败与重试](#资源事务错误) |
| 添加状态、免疫或范围效果 | [状态 API](#状态-api) · [光环 API](#光环-api) |
| 询问玩家、发起检定 | [脚本交互](#脚本交互ask) · [Macros API](#macros-api) |
| 记录次数或随等级变化 | [角色计数器](#角色计数器counters) · [招式等级公式](#招式等级公式) |
| 排查异常 | [常用安全模式](#常用安全模式) · [调试与验收](#调试与验收) |

## 安全边界

`scripts` 中的代码是受系统注入变量约束的 JavaScript 字符串，不是安全隔离的权限沙盒。只运行可信数据中的脚本。

## 快速开始

### 在招式中试用

先在测试角色上选择一个攻击招式。打开武学中的招式详情，在 **脚本列表** 点击 **添加脚本**，填写名称，选择 `hit`，勾选 **启用**。在代码框中只粘贴以下两行：

```js
if (!args.isHit) return;
await game.xjzl.api.effects.addEffect(args.target, "dianxue");
```

对无免疫的测试目标分别结算命中和未命中。命中时尝试施加点穴，未命中时提前返回。多目标时逐人判断。如果想在整次招式结束后只处理一次，选择 `hit_once`，改用 `args.hitCount` 和 `args.targets`。

### 如何阅读脚本条目

下面是同一示例的完整数据。界面已将名称、触发器、代码和启用状态分开，代码框里不要粘贴整段 JSON。

```json
{
  "label": "命中施加点穴",
  "trigger": "hit",
  "script": "if (!args.isHit) return;\nawait game.xjzl.api.effects.addEffect(args.target, 'dianxue');",
  "active": true
}
```

| 字段 | 类型/默认值 | 说明 |
|---|---|---|
| `label` | `string`，默认“新特效” | 管理和报错时显示的名称。 |
| `trigger` | `string`，默认 `passive` | 必须是下文列出的触发器。 |
| `script` | `string`，默认空字符串 | JavaScript 源码；可信数据才可以执行。 |
| `active` | `boolean`，默认 `true` | 是否参与收集和执行。 |

- 武器、防具、奇珍和特性的脚本位于 `system.scripts`。
- 武学脚本位于具体招式的 `system.moves[].scripts`。
- 内功脚本位于阶段配置中，运行时读取 `system.current.scripts`。
- AE 脚本位于 `flags.xjzl-system.scripts`。

`trigger` 必须使用下文[触发器参考](#触发器完整参数参考)列出的名称；标准编辑界面也只提供这些选项。自定义名称不会在攻击、受伤或回合等标准时机执行。

## 脚本参数

每段脚本能看到两类参数：

1. **公用注入变量**：每个触发器都存在，例如 `actor`、`S`、`args`、`thisItem`。
2. **阶段上下文**：存放在 `args` 中，由当前触发器决定，例如 `hit` 的 `args.target` 和 `args.hpLost`。

下文参数表使用以下标记：

- **只读**：仅供判断；修改不属于公开契约。
- **可写**：系统会在后续流程读取该值。
- **条件提供**：只在特定动作类型、结算方式或可确定来源时存在；读取时应使用 `?.` 或 `??`。

## 全脚本公用注入变量

以下变量在所有触发器中都可用，不需要从 `args` 读取：

| 变量 | 类型 | 含义 |
|---|---|---|
| `actor` | `Actor` | 当前脚本的宿主。攻击侧触发器通常是攻击者，防御侧触发器是受击者。 |
| `system` / `S` | `Actor.system` | 每个脚本开始执行时绑定为当前 `actor.system`；`S` 是便捷别名。脚本通过 `await` 更新 Actor 后，如需读取最新状态应使用 `actor.system`。 |
| `args` | `Object` | 本次触发的阶段上下文。只有后文对应触发器列出的字段才是稳定公开契约。 |
| `trigger` | `string` | 当前触发器名称。 |
| `thisItem` | `Item` / `ActiveEffect` / `null` | 当前脚本来源。Item 脚本指向该 Item；AE 脚本指向该 AE。 |
| `thisEffect` | `ActiveEffect` / `null` | 当前脚本来自 AE 时指向该 AE，否则为 `null`。 |
| `Macros` | `XJZLMacros` | 系统公开宏工具，例如 `requestSave()`、`requestContest()` 和 `checkStance()`。 |
| `counters` | 计数器接口 | 绑定当前宿主与脚本来源的角色计数器接口；消耗品 `usageScript` 同样注入并绑定目标角色。详见[角色计数器（counters）](#角色计数器counters)。 |
| `ask` | `Function` | 用 `await ask(spec)` 收集玩家选择。详见[脚本交互（ask）](#脚本交互ask)。 |
| `game` / `ui` / `console` | Foundry 全局对象 | 游戏对象、通知对象和控制台。 |

脚本仍运行在 Foundry 客户端环境中，因此也能访问 `foundry`、`canvas`、`CONFIG`、`CONST`、`ChatMessage`、`Roll`、`fromUuid` 等 Foundry 全局对象。它们属于 Foundry API，不是脚本引擎额外封装；使用前仍要检查当前场景、画布或文档是否存在。生成随机 ID 时使用 `foundry.utils.randomID()`，不要依赖全局 `randomID`。

### `args` 与同名顶层变量

阶段上下文通常也提供同名顶层变量。例如 `args.target` 存在时，脚本也能读取顶层 `target`。例外见[出招武器快照](#出招武器快照)与[施展动作上下文](#施展动作上下文)。

但是：

- 只有对应触发器实际传入的字段才存在。
- `args` 是当前触发阶段的上下文。同一次触发中执行的所有脚本共享同一个 `args` 对象：前一个脚本对公开可写字段的修改，后续脚本可以立即读取。
- 当前触发结束后，这个 `args` 对象就会被丢弃；进入另一个触发阶段时会创建新的上下文。普通字段不会跨触发阶段保留，不能用 `args.myFlag = ...` 在不同触发器之间传值。
- 唯一的跨阶段传值通道是出招脚本标记：`preAttack` 可以把自定义键写入 `args.scriptFlags`，`attack` 可以把自定义键写入 `args.flags`。系统会先将前者合并到后者，再把最终结果随攻击卡保存为 `scriptFlags`；同卡后续的 `check`/`preDamage`/`hit`/`hit_once` 只能通过 `args.scriptFlags` 读取这份快照。
- 脚本运行中新增 `args.myFlag` 不会同步新建顶层 `myFlag`。
- 业务代码推荐统一从 `args` 读取阶段参数，并对 `args.target`、`args.attacker`、`args.move`、`args.item` 做空值检查。
- 脚本内声明变量不要与注入的顶层变量重名（如 `const move` 会与注入的 `move` 冲突直接抛错），局部变量请另起名。

可写容器以各触发器后文列出的字段为准：应修改 `args.output`、`args.config`、`args.costConfig`、`args.scriptFlags` 或 `args.flags` 的指定子字段，不要替换整个对象。其中 `args.scriptFlags` 只在 `preAttack` 中可写，后续阶段提供的同名对象是只读快照。`args.baseData`、`args.outcome` 等只读对象当前没有冻结，但修改它们不属于公开契约，也不保证影响结算。

后台武学、架招和战斗时机中的招式脚本会临时获得 `args.move` 和顶层 `move`，用来表示脚本所属的招式。它不代表角色正在施展该招式。只有 `preAttack`、`attack`、`check`、`preDamage`、`hit`、`hit_once` 会被系统记作当前主动招式，供后续伤害、治疗和资源变化判断来源。

## 执行模型

### 同步与异步

| 类型 | 触发器 | 约束 |
|---|---|---|
| 同步 | `passive`、`calc` | 禁止 `await`、Dialog、文档写入及任何 Promise 副作用。脚本必须可重复计算，不能把面板计算当成一次行动。 |
| 异步 | 其余全部触发器 | 文档写入、伤害、治疗、状态和宏调用都应 `await`。 |

所有脚本异常都会写入控制台；异步脚本异常和同步写入违规还会通知操作者。单个脚本失败不会回滚此前脚本或数据库操作。

### 同步脚本写入防护

系统会阻止 `passive`/`calc` 直接调用以下常用写入入口，包括对其他角色、物品或 AE 的操作：

- 文档操作：`Actor`、`Item`、`ActiveEffect` 的 `update` / `delete` / `setFlag` / `unsetFlag`；`Actor` 与 `Item` 的 `createEmbeddedDocuments` / `updateEmbeddedDocuments` / `deleteEmbeddedDocuments`。
- 角色计数器的全部写操作，包括通过 `game.xjzl.api.counters` 发起的写入。
- 资源与效果：`Actor.changeResources` / `applyDamage` / `applyHealing`、`Item.use()`、`game.xjzl.api.effects.addEffect` / `removeEffect`。
- GM 委托：`game.xjzl.socket.executeAsGM`。

被阻止的操作会抛错，未捕获时中止当前脚本。错误会定位角色、触发器和脚本来源；同一来源的界面通知会节流。一次性消耗或状态增删应放在 `attack`、`hit` 等异步触发器中并 `await`。

修改 `S`/`system` 的可重算派生字段、`args.output`、`actor.xjzlStatuses` 或调用 `actor.registerEffectImmunities(...)` 等内存计算不受影响。

防护只覆盖上述入口，不是安全沙盒。静态批量写入（`createDocuments` / `updateDocuments` / `deleteDocuments`）、`ChatMessage.create`、宏请求卡、光环写入和异步回调等仍可能产生副作用，同样禁止在同步脚本中使用。

### 脚本来源与生效范围

每次触发按以下来源收集并依次执行脚本：

1. 当前激活内功的当前阶段脚本。
2. 已装备的武器、防具和奇珍脚本；`ignoreArmorEffects` 会屏蔽头、衣、裤、鞋部位的防具脚本。
3. Actor 拥有的全部特性脚本。
4. 架招后台脚本，按下文的触发条件收集。
5. `passive` 时，已领悟轻功、散手和阵法招式的被动脚本。
6. 当前上下文招式的脚本。
7. 当前生效 AE 的脚本。
8. `combatStart`、`turnStart`、`turnEnd` 时，全部已领悟武学招式的对应脚本。

同一次触发按上述顺序逐段执行，并共享 `args` 对象。可以在同一业务的一组脚本中写入事件标记，但不要让不同物品暗中依赖彼此的执行顺序。

“已领悟招式”指 `move.computedLevel > 0`。第 5、8 类是额外的武学遍历规则，不影响内功、装备、特性和 AE 等通用来源。

### 架招后台白名单

架招被主动开启时，它作为当前招式参与 `preAttack` 和 `attack`，随后直接进入架招开启分支，不执行 `check`、`hit`、`hit_once`。架招强度在专用面板分支中提前返回，因此架招自身的 `calc` 也不会执行。开启后作为后台状态时，只收集以下触发器：

`passive`、`avoided`、`preDefense`、`preTake`、`damaged`、`dying`、`death`、`resourceChanged`。

因此，“开启架招后持续增强角色或后续攻击”不能只写在架招的 `attack` 脚本中；应使用 `passive` 提供持续生效的加成，或在开启时添加 `tiedToStance` AE。

攻击卡结算命中伤害并击破架招时，系统先解除架招，移除架招提供的格挡和 `tiedToStance` 效果。原架招仍可在本笔伤害进入的 `preDefense`、`preTake`、`dying`、`death` 和 `damaged` 阶段运行脚本。

破架脚本用 `args.isBroken` 判断破架，用 `move.computedLevel` 读取原架招等级，用 `thisItem` 访问原架招所属武学。常规格挡效果用 `Macros.checkStance(actor, args)` 判断，架招解除后该方法返回 `false`。

## 触发流程与选择速查

一次普通角色的常规攻击大致按以下顺序运行：

```text
passive / calc（持续被动与面板计算）
  → preAttack（余额检查和扣除资源前）
  → 扣除资源，派发 resourceChanged
  → attack（基础面板已计算，掷骰前）
  → check（逐目标修正）
  → 确定命中、暴击、破架
  → preDamage（攻击者逐目标修改伤害配置，仅命中时）
  → 目标 applyDamage：闪避走 avoided；命中走 preDefense → 常驻伤害免疫判定 → preTake → 扣资源
  → dying / death → damaged → resourceChanged
  → hit（攻击者逐目标后效，未命中也执行）
  → hit_once（整次招式后效）
```

治疗和 Buff 招式同样执行 `attack`、`check`、`hit`、`hit_once`，但不进入标准伤害防御链。`creature` 使用独立的体力伤害分支；`container` 不参与脚本、伤害或治疗生命周期。

普通攻击和趁虚而入都会触发 `attack` 脚本，也共用 `check`、`hit`、`hit_once` 流程，`args.move` 是 `type` 为 `basic` 的虚拟招式，`move.id` 分别为 `basic-attack`、`opportunity-attack`。在共用阶段编写仅限出招的后效时，需要显式排除普通攻击。是否同时排除治疗或增益按具体规则判断。

```javascript
// 是否排除治疗/Buff 卡按规则选用（hit/attack 上下文以动作类型区分）
if (['heal', 'buff'].includes(args.actionType)) return;
// 出招类效果：排除普攻（趁虚而入不算普攻）
if (args.move.type === 'basic' && args.move.id !== 'opportunity-attack') return;
```

野兽攻击使用 `creature-attack` 虚拟招式，但跳过攻击侧 `calc`、`attack`、`check`、`preDamage`、`hit`、`hit_once` 脚本，只计算特性基础伤害与本次手动修正；状态和检定由特性配置结算。目标侧仍按其 Actor 类型执行伤害流程。

| 需求 | 优先使用 |
|---|---|
| 持续增加属性、伤害修正或状态标记 | `passive` |
| 修改招式或普攻的面板数值与说明 | `calc` |
| 扣除资源前调整消耗或阻止出招 | `preAttack` |
| 修改整次动作的命中参数 | `attack` |
| 扣费前可取消的选择或施展前提 | `preAttack` |
| 不影响扣费的参数、落点选择或区域创建 | `attack` |
| 针对单个目标修改命中或穿透 | `check` |
| 攻击者在应用伤害前修改数值、类型、穿透或取消默认提交 | `preDamage` |
| 防御者响应未命中 | `avoided` |
| 防御者在减伤前修改防御配置 | `preDefense` |
| 防御者在减伤后修改最终伤害 | `preTake` |
| 阻止濒死或死亡状态 | `dying` / `death` |
| 防御者在资源提交后处理受击后效 | `damaged` |
| 响应资源的数据库实际差值 | `resourceChanged` |
| 攻击者处理逐目标后效或整次动作后效 | `hit` / `hit_once` |
| 处理进战、回合开始或回合结束 | `combatStart` / `turnStart` / `turnEnd` |

## 触发器完整参数参考

除特别标注为“可写”的字段外，本节所有参数均按只读处理。

### 出招武器快照

`attack`、`check`、`preDamage`、`hit`、`hit_once` 提供只读的 `args.weapon`，结构为 `{ id, name, type, subtype, damage, block, quality }`。无匹配武器时为 `null`。

- 普攻和趁虚而入取第一个已装备武器。武学招式取第一个已装备且大类与 `args.move.weaponType` 相同的武器。
- `type` 是武器大类 key，`subtype` 是 `CONFIG.XJZL.weaponSubtypes[type]` 中的中文值，空串表示无子类型。
- 后续结算（含手动结算与其他客户端结算）读取出招时的快照，更换装备不会改变该次记录。

效果取决于实际使用的武器时，读取 `args.weapon?.subtype`。效果取决于招式分类时，读取 `args.move?.weaponSubtype`，例如 `calc` 中的笔法、腿法加伤。

### 施展动作上下文

`preAttack`、`attack`、`check`、`preDamage`、`hit`、`hit_once`、`avoided`、`preDefense`、`preTake`、`damaged` 以**只读、不可枚举属性**提供本次出招的实际施展动作字段：

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `castAction` | `string` / `null` | 只读 | 本次实际施展动作标准枚举：`swift`（简要）、`minor`（次要）、`major`（主要）、`charge`（蓄力）、`full`（全回合）、`reaction`（反应）、`free`（不消耗动作）；无招式动作来源（如野兽攻击、环境/独立 `applyDamage`）时为 `null`。 |
| `isReaction` | `boolean` | 只读 | 等价于 `args.castAction === "reaction"`。 |
| `isFreeAction` | `boolean` | 只读 | 等价于 `args.castAction === "free"`。 |

通过 `args.*` 读取这些字段。它们不会作为顶层变量展开。`move.actionCost` 始终保留招式定义的动作（等级公式解析后）。

`args.isFreeAction` 表示跳过动作扣减。武学出招配置中的「无消耗出招」免除基础资源消耗，两项独立。

### `passive`（同步）

**时机：**角色完成第一轮派生计算后；所有 `passive` 完成后，系统再执行一次 `system.recalculate()`。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| 无固定阶段字段 | — | — | 通常 `args` 为空对象。 |
| `move` | `Object` | 条件提供 | 脚本来自架招、轻功、散手或阵法招式时，临时指向所属招式。 |

`passive` 不提供 `args.output`。应直接修改 `S` 中可重算的属性或修正字段（通常是 `mod`），也可修改 `actor.xjzlStatuses`。

```javascript
const bonus = Math.floor(Math.max(0, S.stats.neixi.total) / 20);
S.combat.damages.skill.mod += bonus;
```

`actor.xjzlStatuses` 位于 Actor Document 上，不在 `system` DataModel 内；不要写成 `S.xjzlStatuses`。写在武学招式上的 `passive` 只会从已开启架招，以及已领悟的轻功、散手和阵法招式中自动收集。

`S.checks` 是角色（`character`）和 NPC（`npc`）的运行时修正字段，每次数据准备时从 0 开始。共用的 `passive` 脚本读取时可用可选链（如 `S.checks?.checkMod ?? 0`），写入前用 `if (S.checks)` 判断。武器等级检定沿用独立规则。

| 字段 | 作用范围 |
|---|---|
| `S.checks.checkMod` | 全局属性、技能检定修正，适用于普通检定和属性或技能对抗 |
| `S.checks.artMod` | 全局技艺检定加值 |
| `S.checks.contestMod` | 全局虚招、看破对抗加值，计入 `S.combat.xuzhaoTotal` 和 `S.combat.kanpoTotal` |

`S.checks.checkMod` 排除悟性（`wuxing`）及其技能（`wuxue`、`jianding`、`bagua`、`shili`）。指定项的 `checkMod` 和单次检定传入的 `bonus` 照常生效。

### `calc`（同步）

**时机：**计算招式或普攻面板时。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `move` | `Object` | 只读 | 当前招式；普攻时为虚拟招式。 |
| `item` | `Item` / `Object` | 只读 | 所属武学 Item；普攻时为虚拟物品。 |
| `baseData` | `Object` | 只读 | 计算前的参考快照；修改它不会直接改变结果。 |
| `baseData.base` | `number` | 只读 | 基础伤害。 |
| `baseData.weapon` | `number` | 只读 | 武器伤害。 |
| `baseData.isWeaponMatch` | `boolean` | 只读 | 常规有系数招式是否装备同大类武器。普攻与局部固定值计算为 `true`。 |
| `baseData.level` | `number` | 条件提供 | 招式面板的招式等级。 |
| `baseData.rank` | `number` | 条件提供 | 普攻面板的武器等级加成。 |
| `output.damage` | `number` | **可写** | 当前面板伤害。 |
| `output.feint` | `number` | **可写** | 当前虚招值。 |
| `output.bonusDesc` | `string[]` | **可写** | 伤害详情的附加说明，通常使用 `.push()`。 |
| `output.feintBonusDesc` | `string[]` | **可写** | 虚招详情的附加说明。 |

```javascript
const bonus = Math.max(0, S.stats.neixi.total);
args.output.damage += bonus;
args.output.bonusDesc.push(`内息加成 +${bonus}`);
```

`calc` 的执行边界：

- 架招使用专用强度计算，不执行 `calc`。
- 常规有系数招式会收集当前内功、装备、特性、当前招式和 AE 的 `calc`。
- 无系数且 `move.calculation.isFixed === true` 时，只执行当前招式自身的 `calc`。
- 无系数且 `isFixed` 不为 `true` 时，不执行 `calc`。

### `preAttack`（异步）

**时机：**系统计算出基础消耗后，余额检查和资源扣除前。普攻不触发。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `move` | `Object` | 只读 | 当前招式。 |
| `item` | `Item` | 只读 | 所属武学。 |
| `attacker` | `Actor` | 只读 | 出招者，通常与 `actor` 相同。 |
| `costConfig.mp` | `number` | **可写** | 本次内力消耗。 |
| `costConfig.hp` | `number` | **可写** | 本次气血消耗。 |
| `costConfig.rage` | `number` | **可写** | 本次怒气消耗。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 本次是否为反应动作 / 不消耗动作。 |
| `allowDamageModifiers` | `boolean` | **可写** | 默认 `true`。确需固定后果、不接受后续外部数值修正时，在本招式自身脚本设为 `false`；详见[攻击侧数值修正](#攻击侧数值修正)。 |
| `scriptFlags` | `Object` | **可写** | 本次出招的自定义选择；系统会在进入 `attack` 时将其合并到 `args.flags`，并随攻击卡传给后续阶段。 |
| `abort` | `boolean` | **可写** | 设为 `true` 会在扣除资源前中止出招。 |
| `abortReason` | `string` | **可写** | 中止时向操作者显示的提示。 |

内置余额检查在所有 `preAttack` 脚本之后执行。若此阶段必须先消耗场上区域等对象，应先核对 `costConfig` 与当前资源，并检查消耗 API 的返回值；`abort` 只能阻止后续扣费，不能撤销脚本已完成的文档操作。需要把选择传到命中后结算时，写入 `args.scriptFlags`。

### `attack`（异步）

普通攻击和趁虚而入都进入此阶段。凡攻击即可触发的效果无需排除普通攻击。仅限出招的效果由脚本自行判断，例如 `if (args.move?.id === "basic-attack") return;`。即使普通攻击消耗反应动作，它仍是普通攻击。系统的出招回复单独判定，普通攻击不触发，趁虚而入可以触发。

**时机：**资源已扣除、基础面板已计算，但尚未掷骰。攻击、治疗、Buff 和主动开启架招都可进入。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `move` / `item` / `attacker` | `Object` / `Item` / `Actor` | 只读 | 当前招式、所属武学和出招者。 |
| `weapon` | `Object` / `null` | 只读 | [出招武器快照](#出招武器快照)。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 本次是否为反应动作 / 不消耗动作。 |
| `actionType` | `string` | 只读 | 动作类型，例如 `attack`、`heal` 或 `buff`。 |
| `allowDamageModifiers` | `boolean` | 只读 | 本招式在 `preAttack` 声明的值；人物普攻固定为 `true`。详见[攻击侧数值修正](#攻击侧数值修正)。 |
| `damageType` / `type` | `string` | 只读 | 原始伤害类型；两者同义。 |
| `element` | `string` | 只读 | 招式属性。 |
| `costConsumed` | `Object` | 只读 | 已实际消耗的 `mp`、`hp`、`rage`、`morale` 及 `desperateBonus`。 |
| `flags.level` / `flags.feintLevel` | `number` | **可写** | 本次命中/虚招优劣势计数；正数为优势，负数为劣势。 |
| `flags.bonusHit` / `flags.bonusFeint` | `number` | **可写** | 本次命中值/虚招值数值加成。 |
| `flags.critThresholdMod` | `number` | **可写** | 暴击阈值修正；正数表示更容易暴击。 |
| `flags.forceCrit` | `boolean` | **可写** | 强制本次动作暴击；存在攻击骰且命中时，无视暴击阈值。无攻击骰的动作（反击、必中等）不会暴击。仅自动结算生效，手动结算由弹窗自行勾选。 |
| `flags.forceHit` | `boolean` | **可写** | 跳过投掷的必中。 |
| `flags.alwaysHit` | `boolean` | **可写** | 仍投掷、仍可暴击的必定命中。 |
| `flags.abort` / `flags.abortReason` | `boolean` / `string` | **可写** | 中止出招及提示。此时资源和动作已消耗，需要退款时必须显式处理。 |
| `flags.autoApplied` | `boolean` | **可写** | 标记本次流程是否已由脚本自动应用。 |
| `flags.damageResult` | `Object` | **可写** | 当前面板结果引用。 |
| `flags.damageResult.damage` / `.feint` | `number` | **可写** | 当前面板伤害和虚招值。 |
| `flags.damageResult.breakdown` / `.feintBreakdown` | `string` | **可写** | 面板详情文本。 |

对上表之外的自定义键写入 `args.flags`（例如 `args.flags.myMark = true`）会随本次攻击卡持久化：卡片后续的 `check`（掷骰时与手动补算新目标时）、`preDamage`、`hit` 和 `hit_once` 可通过只读的 `args.scriptFlags` 读取这份快照。需要把出招阶段的决策传递给结算阶段时优先使用该机制，不要写 Actor 持久 flag——多张待结算卡片会互相污染，未结算的卡片还会造成残留。

### `check`（异步）

**时机：**对每个目标单独计算命中和虚招上下文时。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `target` | `Actor` | 只读 | 当前目标。 |
| `attacker` | `Actor` | 只读 | 出招者。 |
| `item` / `move` | `Item` / `Object` | 只读 | 所属武学和当前招式。 |
| `actionType` | `string` | 只读（不可枚举） | 动作类型，例如 `attack`、`heal` 或 `buff`。 |
| `weapon` | `Object` / `null` | 只读 | [出招武器快照](#出招武器快照)。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 本次是否为反应动作 / 不消耗动作。 |
| `scriptFlags` | `Object` | 只读 | `preAttack` 与 `attack` 阶段写入的出招标记快照；掷骰时与手动补算新目标时均提供。 |
| `flags.grantLevel` / `flags.grantFeintLevel` | `number` | **可写** | 仅针对当前目标的命中/虚招优劣势计数。 |
| `flags.targetKanpoLevel` | `number` | **可写** | 当前动作给予目标本次看破检定的优劣势计数；会随攻击卡固化，正数为优势，负数为劣势。 |
| `flags.grantHit` / `flags.grantFeint` | `number` | **可写** | 仅针对当前目标的命中值/虚招值加成。 |
| `flags.critThresholdMod` | `number` | **可写** | 仅针对当前目标的暴击阈值修正。 |
| `flags.forceCrit` | `boolean` | **可写** | 仅针对当前目标强制暴击。 |
| `flags.ignoreBlock` / `.ignoreDefense` / `.ignoreStance` | `boolean` | **可写** | 仅针对当前目标忽略格挡、防御或架招。 |
| `flags.ignoreDodge` | `boolean` | **可写** | 本次命中检定中，该目标的闪避按 `0` 计算，仍沿用原有的自然骰点和必中规则。 |
| `flags.forceHit` / `flags.alwaysHit` | `boolean` | **可写** | 仅针对当前目标的必中设置。 |

### `preDamage`（异步，攻击者侧）

**时机：**命中、暴击和破架已确定，但尚未调用目标的 `applyDamage()`。未命中时不执行。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `allowDamageModifiers` | `boolean` | 只读 | 随本次攻击卡保存的声明，各目标一致；未声明时为 `true`。详见下方说明。 |
| `targetCount` | `number` | 只读 | 本次实际结算的目标数量；仅在真实逐目标结算阶段提供。 |
| `targets` | `Actor[]` | 只读 | 本次实际结算的全部目标（自动与手动结算均提供）；需要跨目标统计（如按持有某状态的个数增伤）时使用。 |
| `attacker` / `target` | `Actor` | 只读 | 攻击者和当前目标。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `item` / `move` | `Item` / `Object` | 只读 | 所属武学和当前招式。 |
| `weapon` | `Object` / `null` | 只读 | [出招武器快照](#出招武器快照)。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 本次是否为反应动作 / 不消耗动作。 |
| `scriptFlags` | `Object` | 只读 | `preAttack` 与 `attack` 阶段写入的出招标记快照；每张攻击卡独立。 |
| `element` | `string` | 只读 | 招式原始属性。 |
| `outcome.isHit` / `.isCrit` / `.isBroken` | `boolean` | 只读 | 攻击方已确定的命中、暴击和破架结果。 |
| `targetKanpo` | `number`，默认 `0` | 只读 | 解除架招前的目标看破值；延期请求应传给宏，用于破架统计。 |
| `config.amount` | `number` | **可写** | 即将传入伤害 API 的原始数值。 |
| `config.skipDamage` | `boolean` | **可写** | 设为 `true` 取消本目标本次默认伤害提交：本笔不调用目标 `applyDamage`，不扣气血/护体/内力/体力，不进入目标伤害链；命中及 `hit`/`hit_once` 保留，`hit` 可从 `args.damageConfig` 读取输入。只由聊天结算层在全部 `preDamage` 后消费，不透传给 `applyDamage` 或请求真实后果；用法见[延期伤害](#延期伤害请求卡后果)。 |
| `config.type` / `config.element` | `string` | **可写** | 对当前目标实际应用的伤害类型和属性。 |
| `config.ignoreBlock` / `.ignoreDefense` / `.ignoreStance` | `boolean` | **可写** | 对当前目标的穿透配置。 |
| `config.applyCritDamage` | `boolean` | **可写** | 是否应用暴击伤害倍率；不改变 `outcome.isCrit`。 |
| `config.ignoreMinDamage` | `boolean` | **可写** | 是否忽略最低 1 点伤害保底。 |
| `isManual` | `boolean` | 条件提供 | 手动伤害结算时为 `true`。 |

`targets` 数组中直接存放的目标 Actor 与 `args.target` 一样受权限代理覆盖：非 owner 目标经数组元素调用 `update()` 等方法同样进入 GM 委托，同一文档（含同时出现在 `target` 与 `targets` 中的情况）复用同一个代理。代理只替换数组直接元素并在触发结束后还原；`hit_once.targets[].target` 等更深层嵌套数据不会自动代理，不要依赖任意嵌套位置拿到的文档具备 GM 委托。

#### 攻击侧数值修正

`allowDamageModifiers` 默认 `true`，声明只接纳本招式自身 `preAttack` 脚本的选择。外部来源的改写在该段脚本结束后还原；阶段结束后固定此布尔值，`attack`、`preDamage` 中只读，脚本改写不能解除限制或影响卡片保存值。有无系数、面板是否为零不会自动改变它，也不会改变 `calc` 的规则。

声明 `false` 后，核心在每段外部脚本执行前保存以下输入，执行后立即还原不应采纳的改写，异常路径同样恢复。

| 阶段 | 受限字段 |
|---|---|
| `attack` | `args.flags.damageResult.damage` |
| `preDamage` | `args.config.amount`、`args.config.applyCritDamage` |

“原始值”是该段外部脚本执行前的有效输入，不是整条动作的初始面板。自身与外部脚本按原始动作的招式来源区分；本招式自身的基础生成、数量计算、资源换算、条件倍率和目标条件公式照常保留。

此开关只拒绝数值改写，不取消脚本执行，也不自动撤销消耗、弹窗、状态或消息。伤害类型、属性、穿透、`ignoreMinDamage`、`skipDamage` 及受击侧防御、抗性、护体、增减伤和反伤不受限制。通用增伤/减伤脚本继续修改原有参数，无需读取开关。

### `avoided`（异步，防御者侧）

**时机：**标准 `applyDamage()` 收到 `isHit: false` 时。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `attacker` / `target` | `Actor` / `null` | 只读 | 攻击来源和受击者；环境伤害的 `attacker` 可为 `null`。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `type` | `string` | 只读 | 伤害类型。 |
| `baseDamage` | `number` | 只读 | 原始面板伤害。 |
| `isCrit` | `boolean` | 只读 | 调用方传入的暴击意图；即使未命中也会保留。 |
| `move` / `item` | `Object` / `Item` / `null` | 只读 | 系统能够确定时提供的招式和物品来源。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 攻击方是否为反应动作 / 不消耗动作。 |
| `outcome.isHit` / `.isBroken` | `boolean` | 只读 | 未命中和破架结果快照。 |

### `preDefense`（异步，防御者侧）

**时机：**命中后，暴击倍率、防御、格挡和抗性计算前。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `attacker` / `target` | `Actor` / `null` | 只读 | 攻击来源和受击者。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `type` / `damageType` | `string` | 只读 | 当前伤害类型；两者同义。 |
| `element` | `string` | 只读 | 当前伤害属性。 |
| `baseDamage` | `number` | 只读 | 原始面板伤害。 |
| `isBroken` | `boolean` | 只读 | 本次伤害携带的破架标记。 |
| `move` / `item` | `Object` / `Item` / `null` | 只读 | 招式和物品来源。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 攻击方是否为反应动作 / 不消耗动作。 |
| `output.damage` | `number` | **可写** | 暴击与防御/格挡/抗性结算前的伤害基准值，初始等于 `baseDamage`；改写后暴击倍率按新值计算。适用于"受到X类型伤害时+Y"类附加效果。 |
| `config.ignoreBlock` / `.ignoreDefense` / `.ignoreStance` | `boolean` | **可写** | 穿透配置。 |
| `config.isCrit` | `boolean` | **可写** | 防御侧最终暴击状态。 |
| `config.applyCritDamage` | `boolean` | **可写** | 是否应用暴击伤害倍率。 |
| `config.element` | `string` | **可写** | 进入抗性计算的最终属性。 |

### `preTake`（异步，防御者侧）

**时机：**防御、格挡和抗性计算完成后，资源扣除前。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `attacker` / `target` | `Actor` / `null` | 只读 | 攻击来源和受击者。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `type` / `damageType` | `string` | 只读 | 当前伤害类型。 |
| `element` | `string` | 只读 | `preDefense` 完成后的伤害属性。 |
| `baseDamage` | `number` | 只读 | 原始面板伤害。 |
| `calcDamage` | `number` | 只读 | 系统完成减伤后的理论值。 |
| `isCrit` / `isBroken` | `boolean` | 只读 | 最终暴击和破架状态。 |
| `move` / `item` | `Object` / `Item` / `null` | 只读 | 招式和物品来源。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 攻击方是否为反应动作 / 不消耗动作。 |
| `config` | `Object` | 只读 | 最终防御配置；可用于 `Macros.checkStance(actor, args)` 等判断。 |
| `output.damage` | `number` | **可写** | 即将进入资源分配的最终伤害。 |
| `output.abort` | `boolean` | **可写** | 设为 `true` 会完全免疫本次伤害。 |

### `dying`（异步，防御者侧）

**时机：**首次进入濒死，或 `source` 为 `move`、`basic`、`both` 的攻击继续伤害已濒死目标时。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `attacker` / `target` | `Actor` / `null` | 只读 | 攻击来源和受击者。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `damage` | `number` | 只读 | 本次进入资源分配的最终伤害。 |
| `isBroken` | `boolean` | 只读 | 本次伤害携带的破架标记。 |
| `preventDying` | `boolean` | **可写** | 设为 `true` 阻止本次添加濒死状态。 |
| `preventDeath` | `boolean` | 只读 | 与 `death` 共享的初始标记；在本阶段修改不代替 `death` 阶段的判定。 |

### `death`（异步，防御者侧）

**时机：**伤害结算判定死亡后、添加死亡状态前。人物和 NPC 因属性低于零而死亡时不触发 `death`，`preventDeath` 对此无效。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `attacker` / `target` | `Actor` / `null` | 只读 | 攻击来源和受击者。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `damage` | `number` | 只读 | 本次进入资源分配的最终伤害。 |
| `isBroken` | `boolean` | 只读 | 本次伤害携带的破架标记。 |
| `preventDying` | `boolean` | 只读 | 前序 `dying` 阶段留下的标记。 |
| `preventDeath` | `boolean` | **可写** | 设为 `true` 阻止本次添加死亡状态。 |

`preventDying` 和 `preventDeath` 只阻止本次状态处理，不会撤销已经提交的资源损失，也不会移除原本已有的濒死或死亡状态。`preventDying` 不等于 `preventDeath`；如果死亡条件同时成立，`death` 仍会执行。

### `damaged`（异步，防御者侧）

**时机：**资源已提交，濒死和死亡判定已完成；适合反伤与受击后效。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `attacker` / `target` | `Actor` / `null` | 只读 | 攻击来源和受击者。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际受击 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `type` / `damageType` | `string` | 只读 | 最终结算使用的伤害类型。 |
| `element` | `string` | 只读 | 最终结算使用的伤害属性。 |
| `finalDamage` | `number` | 只读 | 进入资源分配前的最终伤害。 |
| `hpLost` / `mpLost` / `hutiLost` | `number` | 只读 | 标准伤害部分造成的实际资源损失。 |
| `isCrit` / `isBroken` | `boolean` | 只读 | 防御侧最终暴击和破架状态。 |
| `isDying` / `isDead` | `boolean` | 只读 | 本次结算是否进入濒死或死亡。 |
| `source` | `string` | 只读 | 伤害来源标识：`move`、`basic`、`both`、`dot` 或 `extra`；用于区分“被攻击”与 dot 等非攻击性伤害。 |
| `move` / `item` | `Object` / `Item` / `null` | 只读 | 招式和物品来源。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 攻击方是否为反应动作 / 不消耗动作。 |
| `config` | `Object` | 只读 | 最终防御配置；可检查 `ignoreStance`、`isCrit` 等字段。 |

`finalDamage` 与 `hpLost/mpLost/hutiLost` 含义不同：前者是资源分配前的伤害值，后者是实际差值。以上标准防御触发器均不适用于 `creature` 的独立体力伤害分支。

### `resourceChanged`（异步）

**时机：**资源数据库更新已提交，并完成上限、下限和禁疗等裁剪后。没有实际差值时不触发。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `changes` | `Object[]` | 只读 | 本次事务的全部实际变化。 |
| `changes[].resource` | `string` | 只读 | `hp`、`mp`、`rage`、`huti`、`tili` 或 `morale`。 |
| `changes[].path` | `string` | 只读 | 对应 Foundry 更新路径。 |
| `changes[].oldValue` / `.newValue` / `.delta` | `number` | 只读 | 旧值、新值和实际差值；增加为正，减少为负。 |
| `byResource` | `Object` | 只读 | 按资源名索引同一批变化，例如 `args.byResource.hp`。 |
| `cause` | `string` | 只读 | 资源事务来源类别；未提供时为 `update`。 |
| `sourceActor` | `Actor` / `null` | 只读 | 发起普通资源事务的 Actor，能够确定时提供。 |
| `attacker` / `healer` | `Actor` / `null` | 条件提供 | 伤害或治疗来源。 |
| `target` | `Actor` / `null` | 条件提供 | 资源实际发生变化的目标。 |
| `item` / `move` | `Item` / `Object` / `null` | 条件提供 | 物品和招式来源。 |
| `type` | `string` | 条件提供 | 伤害或治疗事务能够确定时提供的资源/伤害类型。 |
| `damageType` / `element` | `string` | 条件提供 | 伤害事务的伤害类型和属性。 |
| `source` | `string` | 条件提供 | 业务来源标记，例如 `move`、`dot` 或自定义去重值。 |
| `chainId` | `string` | 只读 | 连锁资源事务标识。 |
| `depth` | `number` | 只读 | 当前连锁深度，范围为 `0..7`。 |

普通角色实际跟踪 `hp`、`mp`、`rage`、`huti`、`morale`；`creature` 实际跟踪 `tili`、`rage`。银两和休息次数不触发。脚本再次修改资源会继承 `chainId`，准备进入深度 `8` 时系统终止派发；业务脚本仍必须自行防循环。

```javascript
const hp = args.byResource?.hp;
if (!hp || hp.delta <= 0 || args.source === "double-heal") return;

await actor.applyHealing({
  amount: hp.delta,
  type: "hp",
  healer: args.healer || actor,
  item: args.item,
  move: args.move,
  source: "double-heal"
});
```

伤害会先完成 `dying`、`death`、`damaged`，治疗会先完成统计，然后才派发对应的 `resourceChanged`。

### `hit`（异步，攻击者侧）

**时机：**每个目标结算后执行一次。攻击未命中时也执行；治疗和 Buff 也使用该触发器。

**全部动作都提供：**

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `target` / `attacker` | `Actor` | 只读 | 当前目标和出招者。 |
| `targetTokenUuid` | `string` / `null` | 条件提供 | 实际目标 Token 的 UUID；无法确定具体 Token 时为 `null`。 |
| `item` / `move` | `Item` / `Object` | 只读 | 所属武学和当前招式。 |
| `weapon` | `Object` / `null` | 只读 | [出招武器快照](#出招武器快照)。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 本次是否为反应动作 / 不消耗动作。 |
| `actionType` | `string` | 只读 | `attack`、`heal` 或 `buff`。 |
| `damageType` / `type` | `string` | 只读 | 攻击保留招式原始伤害类型；治疗/Buff 为 `none`。 |
| `element` | `string` | 只读 | 招式原始属性。 |
| `isHit` / `isCrit` / `isBroken` | `boolean` | 只读 | 命中、攻击方暴击和破架结果。治疗/Buff 固定为 `true/false/false`。 |
| `hpLost` / `hutiLost` / `mpLost` | `number` | 只读 | 攻击的实际损失；治疗/Buff 固定为 `0`。 |

**攻击额外提供：**

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `baseDamage` | `number` | 只读 | 招式或卡片面板伤害。 |
| `damageConfig` | `Object` / `null` | 只读 | 本目标全部有效 `preDamage` 后的输入快照：`amount`、`type`、`element`、`ignoreBlock`、`ignoreDefense`、`ignoreStance`、`applyCritDamage`、`ignoreMinDamage`。`amount` 位于暴击倍率和防御计算前，不是已扣资源的最终伤害；未命中或未运行 `preDamage` 时为 `null`，各目标、各次结算独立。完整输入后果的取值时机见[延期伤害](#延期伤害请求卡后果)，多段复用见[多段伤害](#多段伤害招式)。 |
| `targetKanpo` | `number`，默认 `0` | 只读 | 解除架招前的目标看破值；延期请求应传给宏，用于破架统计。 |
| `finalDamage` | `number` | 条件提供 | 进入目标资源分配前的最终伤害。 |
| `isDying` / `isDead` | `boolean` | 条件提供 | 本次结算是否使目标进入濒死或死亡。 |
| `damageResult` | `Object` | 只读 | `applyDamage()` 返回的原始结果对象。 |
| `scriptFlags` | `Object` | 只读 | `preAttack` 与 `attack` 阶段写入的出招标记快照；每张卡片独立。 |
| `isAttack` / `isHeal` / `isBuff` | `boolean` | 条件提供 | 攻击结算（自动与手动）提供 `true/false/false`。 |
| `isManual` | `boolean` | 条件提供 | 自动结算为 `false`，手动结算为 `true`。 |

**治疗/Buff 额外提供：**

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `isAttack` / `isHeal` / `isBuff` | `boolean` | 只读 | 动作分类标记。 |
| `baseAmount` | `number` | 只读 | 原始治疗量或 Buff 强度。 |
| `finalAmount` | `number` | 只读 | 治疗时为实际恢复量；Buff 时为强度。 |
| `healAmount` | `number` | 只读 | 实际恢复量；Buff 时为 `0`。 |
| `ignoreBlock` / `ignoreDefense` | `boolean` | 只读 | 兼容字段，固定为 `false`。 |
| `isBuffOnly` | `boolean` | 只读 | 纯 Buff 或面板数值为 `0` 时为 `true`。 |

未命中、免疫、容器或其他提前返回路径可能只提供部分伤害结果字段。读取时使用 `args.hpLost ?? 0` 等空值兜底。`damageType/type/element` 保留招式或卡片原始值；`preDamage` 针对单个目标的改写不会回写这些字段。

### `hit_once`（异步，攻击者侧）

**时机：**本次动作的全部目标完成后执行一次。

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `targets` | `Object[]` | 只读 | 全部目标的汇总结果，元素结构见下文。 |
| `hitCount` | `number` | 只读 | 命中目标数；治疗/Buff 视为全部命中。 |
| `attacker` / `item` / `move` | `Actor` / `Item` / `Object` | 只读 | 出招者、所属武学和当前招式。 |
| `weapon` | `Object` / `null` | 只读 | [出招武器快照](#出招武器快照)。 |
| `castAction` | `string` / `null` | 只读（不可枚举） | [施展动作上下文](#施展动作上下文)。 |
| `isReaction` / `isFreeAction` | `boolean` | 只读（不可枚举） | 本次是否为反应动作 / 不消耗动作。 |
| `actionType` | `string` | 只读 | `attack`、`heal` 或 `buff`。 |
| `damageType` / `type` | `string` | 只读 | 攻击保留原始伤害类型；治疗/Buff 为 `none`。 |
| `element` | `string` | 只读 | 招式原始属性。 |
| `baseDamage` | `number` | 条件提供 | 攻击的面板伤害。 |
| `hasCrit` | `boolean` | 条件提供 | 攻击中是否至少有一个目标被判定为暴击（自动与手动结算均提供）。 |
| `totalHealAmount` | `number` | 条件提供 | 治疗/Buff 的总实际治疗量。 |
| `isHeal` | `boolean` | 条件提供 | 治疗为 `true`，Buff 为 `false`。 |
| `costConsumed` | `Object` | 条件提供 | 自动攻击和治疗/Buff 的实际消耗。 |
| `isManual` | `boolean` | 条件提供 | 手动攻击结算时为 `true`。 |
| `scriptFlags` | `Object` | 只读 | `preAttack` 与 `attack` 阶段写入的出招标记快照；每张卡片独立。 |

`targets` 的元素结构：

- 攻击：`target`、`isHit`、`isCrit`、`isBroken`、`baseDamage`、`finalDamage`、`hpLost`、`hutiLost`、`mpLost`、`isDying`、`isDead`、`damageResult`。
- 治疗/Buff：`target`、`name`、`amount`、`baseAmount`、`isHeal`、`isBlocked`。

`targets[].target` 是目标 Actor。需要 GM 权限代理的逐目标操作应在 `hit` 中通过 `args.target` 执行。

`hit` 和 `hit_once.targets[].isCrit` 保留攻击方判定的暴击状态。如果目标的 `preDefense` 改写了 `config.isCrit`，最终防御侧暴击状态应从 `damaged` 读取。

### `combatStart`（异步）

**时机：**战斗开始时，每个 Combatant 执行一次；战斗中途加入的 Combatant 也会单独触发一次。

### `turnStart`（异步）

**时机：**Actor 回合开始，自动回复或消耗完成后。

### `turnEnd`（异步）

**时机：**Actor 回合结束，自动回复或消耗完成后。

### 进战与回合的共用参数

| `args` 字段 | 类型 | 访问 | 含义 |
|---|---|---|---|
| `combat` | `Combat` | 只读 | 本次事件所属战斗。 |
| `combatant` | `Combatant` | 只读 | 本次事件的战斗单位；`turnEnd` 为结束回合的单位。 |
| `round` | `number` | 只读 | 本次事件轮次；`turnEnd` 为结束回合的轮次，中途加入为加入时轮次。 |
| `turn` | `number` / `null` | 只读 | 本次事件的零基回合位置；`turnEnd` 为结束回合的位置，无有效位置时为 `null`。 |
| `move` | `Object` | 条件提供 | 脚本来自已领悟武学招式时，临时指向所属招式。 |

这三个时机还会执行该 Actor 全部已领悟招式的对应脚本，由活动 GM 等待执行完成后继续战局结算。需要玩家选择时使用 [`ask`](#脚本交互ask)。

编写这三个时机的脚本时：

- 用 `args.round`、`args.turn` 判断本次事件的轮次和位置；等待玩家回答后，这两个值仍保持不变，`args.combat` 则反映战斗的当前状态。
- 用 `args.combatant.token` 定位来源 Token，其 `parent` 是所属场景；没有 Token 时跳过依赖位置的效果。创建光环以该 Token 为来源，查询、检查或移除时指定来源 Token 和所属场景，避免使用当前画布、`game.combat` 或第一个活动 Token 代替事件来源。

## 公共结算 API

### 伤害

```javascript
const result = await args.target.applyDamage({
  amount: 20,
  type: "poison",
  attacker: actor,
  isHit: true,
  item: args.item,
  move: args.move,
  source: "extra"
});
```

| 参数 | 类型/默认值 | 说明 |
|---|---|---|
| `amount` | `number` | 原始面板伤害。 |
| `type` | `string`，默认 `waigong` | 伤害类型；以 `CONFIG.XJZL.damageTypes` 为准。 |
| `element` | `string`，默认 `none` | 伤害属性。 |
| `attacker` | `Actor`，默认 `null` | 攻击来源；能确定时应传入。 |
| `isHit` / `isCrit` / `isBroken` | `boolean`，默认 `true` / `false` / `false` | 命中、暴击和破防状态。普通角色未命中时只触发防御侧 `avoided`；`creature` 例外见下文。 |
| `applyCritDamage` | `boolean`，默认 `true` | 是否应用暴击倍率；不影响 `isCrit` 标记。 |
| `ignoreBlock` / `ignoreDefense` / `ignoreStance` / `ignoreMinDamage` | `boolean`，默认 `false` | 穿透格挡、防御、架招和最低 1 点伤害。 |
| `targetKanpo` | `number`，默认 `0` | 战斗统计使用的看破值。 |
| `isSkill` | `boolean`，默认 `true` | 是否按招式伤害计入技能抗性。 |
| `move` / `item` | `Object` / `Item`，默认 `null` | 造成这次伤害的招式和物品，用于后续脚本与统计。 |
| `castAction` | `string` / `null`，默认 `null` | 透传本次攻击的施展动作枚举（如 `"reaction"`），供防御侧脚本读取 `args.castAction` / `args.isReaction` / `args.isFreeAction`。 |
| `source` | `string`，默认 `extra` | 常用值：`move`、`basic`、`both`、`dot`、`extra`；影响部分后效。 |

返回 `Promise<object>`，普通角色的常规结果包含 `finalDamage`、`hpLost`、`hutiLost`、`mpLost`、`tiliLost`、`isDying`、`isDead`、`rageGained`、`isHit`；未命中、免疫或其他提前返回路径可能只返回部分字段。容器 Actor 不受伤害，只返回 `{ finalDamage: 0 }`。

`creature` 使用独立体力结算：伤害超过防护后扣除 `system.resources.tili.value`，可触发 `resourceChanged` 并在体力归零时直接添加死亡状态；它不执行 `avoided`、`preDefense`、`preTake`、`dying`、`death`、`damaged`，不能仅靠这些触发器的脚本处理野兽体力伤害。返回的 `tiliLost` 是规则换算的理论体力损失，可能超过剩余体力；实际差值以 `resourceChanged` 为准。

伤害类型以 `CONFIG.XJZL.damageTypes` 为准。环境伤害可以把 `attacker` 设为 `null`；能确定来源时必须传入，以保留统计和反伤语义。

`source` 还影响部分标准角色后效：`move`、`basic`、`both`、`dot` 会参与易伤/流失附加伤害，`extra` 不参与；对已经濒死的目标继续触发 `dying` 只接受 `move`、`basic`、`both`。需要这些语义时使用约定值，不要随意自创新字符串替代它们。

### 治疗与直接资源增减

```javascript
const result = await args.target.applyHealing({
  amount: 15,
  type: "mp",
  healer: actor,
  showScrolling: true,
  item: args.item,
  move: args.move,
  source: "move"
});
```

| 参数 | 类型/默认值 | 说明 |
|---|---|---|
| `amount` | `number`，默认 `0` | 正数恢复，负数直接流失，`0` 不产生变化。 |
| `type` | `string`，默认 `hp` | `hp`、`mp`/`neili`、`huti`、`tili`、`rage`。 |
| `showScrolling` | `boolean`，默认 `true` | 是否显示飘字。 |
| `healer` | `Actor` 或 `null`，默认当前目标 Actor | 造成这次治疗或资源流失的 Actor，用于后续脚本与统计。跨 Actor 治疗时应显式传入脚本宿主，例如 `healer: actor`。 |
| `move` / `item` | `Object` / `Item`，默认 `null` | 显式参数优先；否则尝试沿用 `healer`（未传时为目标）当前动作脚本的招式和物品。 |
| `source` | `string`，默认 `extra` | 显式值优先；能确定当前主动招式来源时可沿用为 `move`。 |

常规返回 `Promise<object>`，包含 `actualHeal`、`type`、`oldVal`、`newVal`、`overflow`、`isBlocked`。正向治疗可能受满值、禁疗或上限影响；负数是直接资源流失。`amount: 0`、容器或部分不适用资源的安全返回可能只包含 `actualHeal` 等少数字段，调用方应对可选字段做空值处理。

负数 `applyHealing` 是直接资源事务，不经过防御、抗性、护体分配，也不触发 `avoided`、`preDefense`、`preTake`、`dying`、`death`、`damaged`。即使负数气血变化把目标降到 `0`，它也不会自动执行濒死/死亡流程；需要标准致伤和濒死语义时应使用 `applyDamage`。

跨 Actor 调用如果省略 `healer`，系统无法从 JavaScript 方法调用本身推断是谁发起了治疗，会把目标 Actor 当作来源。为了让统计、权限代理和 `resourceChanged` 获得正确的来源信息，攻击者、治疗者或 Buff 宿主已知时必须显式传入。

### 资源事务

需要设置绝对值或一次修改多个资源时使用：

```javascript
await actor.changeResources({
  "system.resources.rage.value": 0,
  "system.resources.mp.value": nextMp
}, {
  cause: "script",
  sourceActor: actor,
  item: args.item,
  move: args.move,
  source: "my-effect"
});
```

`changeResources(updates, context)` 的 `updates` 默认是 Foundry 更新路径到绝对值的对象；如果需要原子增减，可显式传入 `{ delta: n }`，例如 `{"system.resources.rage.value": { delta: 1 }}`。普通数字的绝对值语义保持不变。`context` 可包含 `cause`、`sourceActor`、`attacker`、`healer`、`target`、`item`、`move`、`source`。默认返回底层 Actor 更新结果，资源实际变化后触发 `resourceChanged`；不要用它模拟需要防御、抗性、护体、禁疗或统计语义的正常伤害/治疗。

需要确认本次实际消耗时，传 `context.returnChanges: true`，返回 `{ result, changes }`。`changes` 记录本次实际资源差值，字段与 `resourceChanged` 相同：`resource`、`path`、`oldValue`、`newValue`、`delta`；未发生变化时为空数组。固定费用必须足额扣除后才授予收益，例如：

```javascript
const pay = await actor.changeResources({ "system.resources.mp.value": { delta: -10 } }, { cause: "moveCost", returnChanges: true });
const paid = pay.changes.find(c => c.path === "system.resources.mp.value" && c.delta <= -10);
if (!paid) return;
```

正常返回不代表足额扣费；调用也可能抛错，处理方式见[资源事务错误](#资源事务错误)。

这 6 类资源字段——`system.resources.hp.value`、`system.resources.mp.value`、`system.resources.rage.value`、`system.resources.huti`、`system.resources.tili.value`、`system.resources.morale.value`——在脚本中必须通过 `changeResources`（或语义匹配的 `applyDamage` / `applyHealing`）写入。不要直接 `actor.update()` / `args.target.update()` 修改这些路径，以保留非 owner 的 GM 委托和按实际差值触发的 `resourceChanged` 语义。

### 资源事务错误

`changeResources`、`applyDamage`、`applyHealing` 及其跨权限代理在资源事务失败时可能抛出 `XJZLResourceCommitError`。该错误包含 `committed`、`phase`、`cause`、`actorUuid`、`resourceChanges` 和 `originalError`，用于判断能否安全重试：

| `committed` | 主资源更新 | 处理方式 |
| --- | --- | --- |
| `true` | 已提交 | 禁止重试整笔操作，核对失败的后续效果。 |
| `false` | 确认未提交 | 先检查脚本此前的扣费、发卡和其他写入，再决定能否重试。 |
| `"unknown"` | 未知 | 停止自动重试，请 GM 核对角色当前值。 |

- `phase` 标识失败阶段，例如 `database` 或 `resourceIntegrity`。
- `resourceChanges` 为 `null` 表示失败时未能可靠计算变化数组；它不能用于判断资源是否已经变更。

单个 `resourceChanged` 脚本的普通错误会被隔离并记录；宿主或脚本来源删除引起的中止会向上传播。已经发生的资源变化不会自动回滚。

## 状态 API

### 添加和移除

```javascript
await game.xjzl.api.effects.addEffect(args.target, "prone");
await game.xjzl.api.effects.removeEffect(args.target, "prone", 1);
```

`addEffect(actor, effectDataOrId, count = 1)` 接受系统状态 ID 或 AE 数据，负责权限委托、本地化、slug 匹配、叠层和刷新，返回 `Promise<ActiveEffect|undefined>`。`removeEffect(actor, effectIdOrSlug, amount = 1)` 按文档 ID 或 slug 移除/减层；成功删除时返回删除结果，减层时通常返回 `undefined`。对可叠层效果，`removeEffect` 的 `amount` 默认只减一层；需要整体移除时传入不小于当前层数的数值。

给系统状态指定来源、时长或叠层上限时，传入带状态 `id` 的对象，只填写需要覆盖的字段。

`addEffect` 返回 `undefined` 不等同于免疫：忍耐完全豁免剧痛、颤手转缴械、心火转走火入魔以及未创建成功也会走此返回路径。脚本仅凭返回值只能判断“未直接施加”。需要区分免疫、豁免或转化时，请查看请求卡。结果不明时不要据此重复施加。

消耗品的 `autoReplace` 按整份同类药效互斥：新 AE 全部被免疫时保留旧药效；只有部分被免疫时仍替换旧药效并施加允许的新效果，避免同时保留两份互斥药效。恢复资源、使用脚本和物品数量扣减仍按使用流程执行。

### 免疫规则

AE 配置页将免疫规则保存到 `flags["xjzl-system"].immunityRules`。旧字段 `immunities` 仍可填写系统状态 slug 数组。

系统状态沿用系统定义。自定义规则状态在同一命名空间填写稳定的 `slug` 和 `statusCategory: "custom"`，独立药效用 `"special"`。武学、内功生成合集时，普通自定义状态的 `tier` 默认取物品品级，模板可显式覆盖。技术标记不填分类，不参与净化。所有武器势共用 `wuqishi`，用 `weaponType` 和必要的 `weaponSubtype` 限定套路。

```json
{
  "flags": {
    "xjzl-system": {
      "slug": "wuxue_example_immunity",
      "immunityRules": [
        { "kind": "exact", "slugs": ["blind", "prone"] },
        { "kind": "range", "categories": ["basic"], "tiers": [1, 2] },
        { "kind": "damage", "types": ["mental", "poison"], "mpLoss": true },
        { "kind": "manual", "key": "launch", "name": "击飞", "note": "不执行击飞" }
      ]
    }
  }
}
```

物品被动可赋予免疫，自身不参与状态净化。每次派生计算从已应用 AE 重建规则。`enabled: false` 暂停单条规则。各规则独立生效，同一数组内任选其一，不同筛选条件须同时满足。

- `exact` 按 `slugs` 指名，可免疫特殊状态。各状态独立判定，免疫禁足不免疫定身。
- `range` 必填 `categories`，可选 `basic`、`powerful`、`custom`，始终排除特殊状态。配置页默认选中这三类，保存时须选择品级或明确勾选“不限品级”。仅选基础状态时可用 `subtype` 限定 `duration` 或 `stack`。可选 `tiers` 中的 1、2、3 分别表示人、地、天，未分级状态不满足品级限制。
- 两种规则均可用 `durations` 筛选目标期限（`finite`、`combatEnd`、`permanent`），用 `relations` 筛选施加者（`self`、`ally`、`enemy`）。仅文字写明脱战且无到期标记时无法识别为 `combatEnd`。关系不明或混合来源无法区分时，不按敌我整组净化。

`damage.types` 支持 `waigong`、`neigong`、`bleed`、`poison`、`mental`、`fire`、`liushi`。`all` 展开为这七种伤害。内力流失单独用 `mpLoss: true`，不影响正常支付。流血状态与流血伤害、毒药效果与毒素伤害分别判断。`manual` 只供显示和显式查询。

常驻伤害免疫命中后跳过 `preTake` 和本笔扣血。需要玩家选择的免疫放在 `preTake`，先检查 `args.output.abort` 与向下取整后的剩余伤害。问询返回后复核来源和资源，成功消费后再设 `args.output.abort = true`。装备 AE 脚本用 `thisEffect.parent` 取得物品实例。

依赖当前运功内功、阶段或其他来源条件时，在已有门控的 `passive` 脚本中调用同步注册方法；不要给提示标记叠加无条件免疫：

```javascript
actor.registerEffectImmunities(["blind", "prone"]);
actor.registerImmunityRules([{ kind: "range", categories: ["basic"], "tiers": [1, 2] }]);
```

`registerEffectImmunities(slugs, source = null)` 接受单个 slug 或 slug 数组，只注册当前派生周期的免疫。`registerImmunityRules(rules, source = null)` 接受上述规则，仅适合在派生脚本中按当前条件注册。省略 `source` 时从当前脚本上下文取得来源，显式传入时保留来源文档身份。不要在 `attack` 等异步脚本中用它创建持续免疫，应施加带 `immunityRules` 的来源 AE。

| 查询 | 返回值 |
|---|---|
| `actor.hasEffectImmunity(slug)` | 简查无条件指名免疫及凭系统定义可确定的范围免疫。涉及期限、敌我或自定义品级时请传完整 AE 给 `checkEffectImmunity` |
| `actor.getEffectImmunitySources(slug)` | 无条件指名免疫的来源名称数组副本 |
| `actor.effectImmunities` | 无条件指名免疫摘要，元素为 `{ slug, name, sources }` |
| `actor.checkEffectImmunity(effect, context?)` | 返回 `{ immune, matches, status }`，完整 AE 的同步纯查询 |
| `actor.hasDamageImmunity(type)` / `hasMpLossImmunity()` | 查询伤害类型或内力流失免疫 |
| `actor.hasManualImmunity(key)` | 查询手动条目，不自动拦截 |
| `actor.getImmunitySummary({ viewer? })` | 只读规则摘要。无来源查看权限时隐藏来源名称、UUID 和持续时间 |
| `actor.cleanseImmuneEffects()` | 权威端串行移除现存匹配 AE 全部层数，返回 `{ id, slug, name }[]` |

`addEffect` 在叠层、刷新、忍耐豁免和特殊转化前检查完整规则；直接创建 Actor AE 时也有兜底检查，Item 内嵌模板不受拦截。消耗品只有全部新药效都被免疫时才保留旧药效；部分被免疫仍替换旧药效并施加其余药效。免疫来源变更后系统排队清除现存匹配 Actor AE 的全部层数；来源失效不会恢复旧效果。手动规则不进入清理或自动拦截。

常驻伤害免疫在闪避和 `PRE_DEFENSE` 后、护盾与 `PRE_TAKE` 前结算；命中后独立附加状态仍照常判定。命中附加的气血流失与负恢复的气血/内力流失也走对应免疫。`applyDamage` 结果保留原字段，并可带 `immune: true`、`immunityReason`。“不受醉倒的负面影响”也不能录成精确状态免疫，因为状态本身仍须施加；这类局部影响按既有变更或手动规则处理。

### 时长与 AE 数据

限时效果的源数据使用 `duration: { value, units, expiry }`，例如持续 3 回合、在 `turnStart` 事件到期时设为 `{ value: 3, units: "rounds", expiry: "turnStart" }`。不限时设为 `{ value: null, expiry: null }`；新建效果不需要填写 `start`，由系统在施加时初始化。

GM 可通过世界设置「状态持续时间的到期规则」选择 `rounds` 的计时方式，默认关联角色；切换后刷新页面。角色模式统计施加时行动角色实际再次开始回合的次数，先攻变化不改变期限。来源参战者被移除后，转用施加时保存的 `start.initiative` 与原始大轮计算。

先攻模式从施加后的第 N 个大轮开始，在当轮首个先攻小于或等于 `start.initiative` 的角色回合开始时到期，同先攻不区分角色 ID；到期轮中无人满足阈值时，轮末到期。新效果自动保存角色计数基准；没有基准的旧运行效果在首次实际流转时按当前轮次和位置补建一次，此前发生过的先攻重排无法还原。

两种模式都不读取世界时间。`turns` 保留行动轮次语义；显式秒制、无限时长和配置的其他到期事件仍保留原用途。战斗外才按世界时间折算：`rounds` 每回合 2 秒，`turns` 每轮次 1 秒。

来源始终是施加当时的行动者：A 在 C 的回合中反击或支援时施加状态，计时来源仍为 C。客户端计数变化后同步刷新派生时长；跳转补发的回合、轮末和轮初事件使用各自的计数快照，不提前消耗终点角色的回合。来源删除后的先攻兜底只改变锚点，保留 `expiry`：`turnStart` 在符合先攻条件的回合开始结算，`turnEnd` 等到该回合结束；无人满足先攻条件时仍保留轮末兜底。

一时辰等长时效果及“持续到战斗脱离”的效果不设置自动过期的 `duration`，由玩家按规则清理，不用 99 回合等大数模拟。规则原文保留持续时间，`automationNote` 无需重复常规清理提示。需要随架招解除的来源 AE 使用下文的 `tiedToStance`，无需额外编写清理脚本。

AE 数据使用 `img`、`system.changes` 和字符串变更类型 `type`（如 `"add"`、`"override"`）。自行构造非被动的施加型效果时，显式设置 `transfer: false` 和 `showIcon: 2`，使无时长效果的图标也能常显：

```javascript
await game.xjzl.api.effects.addEffect(args.target, {
  name: "流注",
  img: "icons/svg/regen.svg",
  transfer: false,
  showIcon: 2,
  duration: { value: 3, units: "rounds", expiry: "turnStart" },
  system: { changes: [{ key: "system.resources.hp.bonus", type: "add", value: 5 }] },
  flags: { "xjzl-system": { slug: "liuzhu_example" } }
});
```

系统预置数据与脚本使用上述结构。读取已有 AE 时使用 `effect.system.changes`、`effect.duration.value`、`effect.duration.units` 和 `effect.duration.expiry`。

野兽的 `system.combat.speed`、`dodge`、`hit`、`protection` 使用 `{ value, mod, total }`：只有基础值 `value` 持久化，AE 修改 `mod`，读取最终值使用 `total` 或现有的 `speedTotal`、`dodgeTotal`、`hitWaigongTotal`、`hitNeigongTotal`、`protectionTotal`。共享 AE 的数字路径（如 `system.combat.speed`）会在野兽上转换成内存修正，人物仍沿用原路径；直接改写 `.value` 不用于状态加成。

`total` 会在 `recalculate()` 中重算，AE 对 `.total` 的直接写入会被覆盖。

从来源 Item 复制 AE 时先转为普通对象并清除 `_id`：

```javascript
const effectData = thisItem.effects.getName("中毒").toObject();
delete effectData._id;
effectData.origin = thisItem.uuid;
await game.xjzl.api.effects.addEffect(args.target, effectData);
```

### 查询状态定义

按 ID 查询系统状态定义（图标、描述、变更、flags 等）使用 `getStatus(id)`：

```javascript
const status = game.xjzl.api.effects.getStatus("pojia");
if (!status) return; // 未命中返回 undefined
const change = status.system.changes[0]; // 命中返回可安全修改的深拷贝
```

`getStatus(id)` 为同步查询，命中时返回状态定义的深拷贝，可随意修改而不影响系统配置；它只读定义，不负责创建或更新文档。需要施加时把副本（可按需改写）传给 `addEffect`。

### 随架招结束的效果

需要效果随架招结束时，将 `flags["xjzl-system"].tiedToStance` 设为 `true`，并用 `origin` 指定来源武学。

用 `await actor.stopStance()` 解除架招，系统会整条移除带有架招绑定的效果。切换武学架招时，系统会清理来源不同的绑定效果。

### 状态 flags

在世界加载完成后，可在浏览器控制台运行下列只读查询，查看当前系统支持的状态键和检定键。脚本中通过 `actor.xjzlStatuses` 读取角色当前值。

```javascript
console.table(Object.keys(CONFIG.XJZL.statusFlags));
console.table(Object.keys(CONFIG.XJZL.checkFlags));
```

常见分组如下：

- 优劣势：`attackLevel`、`grantAttackLevel`、`feintLevel`、`defendFeintLevel`、`globalCheckLevel`、`<属性或技能>CheckLevel`。
- 资源封锁：`noRecoverRage`、`noRecoverNeili`、`noRecoverHP`、`noRageOnHit`。
- 行为限制：`blockShiZhao`、`blockXuZhao`、`blockQiZhao`、`blockCounter`、`blockUltimate`、`blockStance`、`forceUnarmed`、`silence`、`stun`。
- 穿透与防御：`ignoreBlock`、`ignoreDefense`、`ignoreStance`、`passiveBlock`、`brokenDefense`、`ignoreArmorEffects`、`dyingTargetMpAbsorbOneToOne`。
- 自动资源变化：`regenHp/Mp/Rage` 加 `TurnStart`、`TurnEnd` 或 `Attack` 后缀。

悟性及其技能忽略全局优势，保留全局劣势。设置 `globalCheckLevel` 的 AE 使用 `type: "add"`，使两者可按来源处理。若使用覆盖等非加法变更，悟性系仅保留最终净值中的劣势。指定项的 `CheckLevel` 和单次检定传入的 `level` 照常生效。

AE 变更写在 `system.changes` 中：数值计数器通常使用 `type: "add"`，布尔覆盖通常使用 `type: "override"`。新增键必须先进入 `CONFIG.XJZL.statusFlags`，不能只在数据中自创系统状态键。

## 光环 API

光环用于持续存在的范围效果，例如跟随角色的增益、留在地上的烟雾、走入后触发的陷阱。可以在角色周围创建，也可以让玩家在画布上选择落点。

`game.xjzl.aura` 在 `ready` 后可用。创建、重建和删除时须使用 `await`，不能用于 `passive`、`calc`。创建成功后返回区域对象（RegionDocument）；它的 `id` 可用于单独操作这个区域。

### 方法速查

省略 `{scene}` 时，操作当前画布场景。查询、删除或重建时传 `{source: actor}`，可只处理这个角色施放的光环；省略 `source` 则不限施放者。也可以传具体 Token、TokenDocument 或 Token UUID。Actor 有自己的 Token 时使用该 Token，否则使用画布上的首个活动 Token；需要区分同一角色的多个 Token 时，请指定具体 Token。

| 方法 | 用途与返回值 |
|---|---|
| `await game.xjzl.aura.create(source, params)` | 创建光环，返回区域对象；是否替换已有光环由 `uniqueness` 决定。缺少标签、场景无网格、半径或来源等参数无效时返回 `null`；矩形参数及文档写入异常抛出。 |
| `await game.xjzl.aura.dismiss(labelOrRegionId, {scene, source})` | 传标签可删除全部匹配区域，传某个区域的 `id` 只删除它（ID 优先）。返回实际删除数量，`0` 表示没有删到。 |
| `game.xjzl.aura.query(label, {scene, source})` | 返回符合标签和施放者条件的区域数组；没有匹配区域时为空数组。数组的 `.length` 就是区域数量。 |
| `game.xjzl.aura.queryLabels({scene, source})` | 列出有哪些光环标签，每个标签只列一次；统计区域数量请用 `query`。 |
| `await game.xjzl.aura.refreshAura(labelOrRegionId, overrides, {scene, source})` | 根据当前配置和 `overrides` 重建区域，返回新区域对象。传标签只处理第一个匹配区域；要指定某个区域，传它的 `id`。目标不存在、来源不匹配或跟随的源 Token 已删除时返回 `null`；固定区域仍可在源 Token 删除后重建。 |
| `game.xjzl.aura.exists(label, source, {scene})` | 检查这个施放者是否已有该标签的光环，返回布尔值；省略 `source` 时不限施放者。改变已有光环的范围或效果，请用 `create` 或 `refreshAura`。 |
| `await game.xjzl.aura.queryTokens(source, opts)` | 查询指定范围内的角色，返回 Actor 数组，不创建区域。同一关联 Actor 有多个 Token 在范围内时，数组中可能多次出现这个 Actor。 |

如果 `create`、`refreshAura` 或 `auraQuick.place` 抛出的异常中，`error.code` 为 `"AURA_SYNC_PENDING"`，表示区域已经创建，只是当前客户端还没有收到它。不要立即重新创建，否则可能重复放置。异常的 `error.regionUuid` 保存了这个区域的 UUID；稍后可用 `fromUuid(error.regionUuid)` 获取区域对象，再用它的 `id` 继续操作或删除。返回 `null` 表示本次没有创建新区域，不表示这种同步延迟。

### 创建示例

在进行中的战斗内创建跟随光环，给范围内敌人施加目盲，战斗结束时清理：

```javascript
const auraCombat = game.combat;
if (!auraCombat?.round) return ui.notifications.warn("需要进行中的战斗。");
const region = await game.xjzl.aura.create(actor, {
  label: "blind-aura",
  displayName: "目盲光环",
  radius: 2,
  faction: "enemy",
  includeSelf: false,
  payloadStatusId: "blind",
  lifecycle: "combat",
  combatId: auraCombat.id
});
if (!region) ui.notifications.warn("光环未创建，请检查场景和光环参数。");
```

### 创建位置、范围与目标

创建时，第一个参数决定光环放在哪里：传 Actor、TokenDocument 或画布 Token，默认跟随该 Token 移动；加上 `follow: false` 则留在创建位置。传像素坐标 `{scene, x, y}` 时，光环固定在该处；另用 `params.source` 指定是谁施放的，可以传 Actor、TokenDocument、画布 Token 或 Token UUID。

| 参数 | 说明 |
|---|---|
| `label` | 给这一类光环起的查找名称，例如 `"smoke"`；查询和删除时使用同一个名称。必填，画布上显示的名字另填 `displayName`。 |
| `uniqueness` | 再次创建相同 `label` 的光环时如何处理旧区域，见下方“数量与替换”。 |
| `radius` | 圆形半径，非负整数，默认 `0`；单位为格。覆盖始终按单段 1-2-2-2 计算，不受场景对角线规则或 `customDistanceRule` 影响。 |
| `shapeKind: "rect"` | 改用矩形；`rectWidth`、`rectHeight` 为宽高格数，`anchorX`、`anchorY` 指定锚格。 |
| `quarterTurns` | 90° 转数；`"auto"` 按源 Token 朝向吸附。 |
| `displayName` / `color` | Region 显示名称与颜色。 |
| `levelIds` | 指定光环生效的楼层 ID 列表。 |
| `faction` | `"all"`（默认）影响全体，含中立；`"ally"` 只影响施放者的同阵营单位；`"enemy"` 只影响敌方，不含中立。后两种需要指定施放者，并能找到其 Token。 |
| `includeSelf` | 默认 `true`，包含施放者；设为 `false` 可排除自身，使用同一 Actor 的所有关联 Token 也会一起排除。 |

- **坐标放置的施放者**：在创建参数中填 `source: actor`，也可提供 `sourceActorUuid`，该角色须有可用 Token。这样才能按施放者查询区域、判断敌友和排除自身。`queryTokens` 直接查询坐标范围时不识别施放者，请使用 `faction: "all"`。
- **即时查询**：`queryTokens` 也接受形状生成器的相对 `offsets`（`i` 为列、`j` 为行），仅查平面覆盖，不按 `levelIds` 过滤。
- **无空间范围的效果**：若作用于场上所有其他角色，直接结算，无需创建 Region。

### 数量与替换

先按规则决定“再次施放时，旧光环应该保留还是消失”。下表只比较同一场景中、`label` 相同的光环：

| 规则需要 | 创建时填写 | 再次施放的结果 |
|---|---|---|
| 每个施放者只能保留一个 | `uniqueness: "source"` | 替换这个施放者的旧区域，其他人的保留；必须有施放者 Token。 |
| 整个场景只能保留一个，例如互斥天候 | `uniqueness: "scene"` | 替换场景中所有同标签的旧区域，不区分施放者。 |
| 同一个施放者可以放多个，例如烟雾或陷阱 | `uniqueness: "none"` | 每次新增一个区域，保留已有区域。 |

这里的“施放者”以指定的 Token 为准，同一角色的不同 Token 可以各自放置。脚本省略 `uniqueness` 时，有施放者 Token 的光环默认每个施放者一个；未指定施放者的坐标区域默认整个场景一个。手动快建窗口默认“允许多个”，可在窗口中改选。

例如要同时放多团烟雾，每团都使用 `label: "smoke"`、`uniqueness: "none"`，并传 `source: actor`。`label` 表示这一类烟雾的名字，具体哪一团由创建或查询得到的区域对象决定：

- **查询自己放了多少团**：`game.xjzl.aura.query("smoke", {source: actor})` 的 `.length` 就是团数；有数量上限的招式应先检查再放置。
- **只移除选定的一团**：拿到该区域对象 `region` 后，调用 `await game.xjzl.aura.dismiss(region.id, {scene: region.parent, source: actor})`。返回 `1` 表示删除成功；返回 `0` 表示没有删到，不能继续计算“消耗这团烟雾”的伤害或加值。修改这一团的范围或效果也用它的 `id` 调用 `refreshAura`。
- **清除自己的全部烟雾**：调用 `await game.xjzl.aura.dismiss("smoke", {source: actor})`。省略 `source` 会清除当前场景中所有人的同标签烟雾。

### 效果与触发

要让区域中的角色获得状态，选择下面一种状态来源（payload）。同时填写时，`payloadStatusId` 优先。

| 来源 | 参数 |
|---|---|
| 系统通用状态 | `payloadStatusId`：`CONFIG.statusEffects` 中的 ID，如 `bleed_stack`。 |
| 物品中的 AE | `payloadItemUuid` + `payloadEffectName`：源物品 UUID 与效果名称。 |

| 触发开关 | 默认 | 结算行为 |
|---|---|---|
| `enterEnabled` | `true` | 每次进入范围施加一次上面配置的状态，再执行 `enterAction`。 |
| `roundEnabled` | `false` | 在 `roundTiming` 指定的时机执行 `roundAction`；`kind: "effect"` 时施加一次上面配置的状态。 |
| `moveWithin` | `false` | 在区域内部移动时也执行 `enterAction`，但不再次施加上面配置的状态。 |

每次施加状态时，可叠层效果按其规则增加层数，不可叠层效果刷新数值与时长。只想在回合时施加状态，设置 `enterEnabled: false`、`roundEnabled: true`、`roundAction: {kind: "effect"}`。只想显示范围，则关闭 `enterEnabled`、`roundEnabled` 和 `moveWithin`。

`roundTiming` 默认 `"tokenRoundEnd"`，可选时机：

- 战斗轮开始/结束：`"tokenRoundStart"` / `"tokenRoundEnd"`。
- 目标回合开始/结束：`"tokenTurnStart"` / `"tokenTurnEnd"`。

`enterAction` 与 `roundAction` 使用以下字段：

| 字段 | 说明 |
|---|---|
| `kind` | `"none"`、`"damage"`、`"healing"`；`roundAction` 另支持 `"effect"`。 |
| `amount` | 伤害/治疗数值，或按源角色数据计算的公式。 |
| `type` | 伤害类型或治疗资源键。 |
| `pierce` | 仅用于伤害；开启后无视格挡、防御和最低伤害保底。 |

### 限制重复触发

两个开关默认均为 `false`；战斗外不限制每轮触发次数。

| 参数 | 同一目标每战斗轮的行为 |
|---|---|
| `throttlePerRound` | 同一目标在一轮内反复进出，只在第一次进入时施加状态并执行 `enterAction`。 |
| `oncePerRound` | 首次进入和所选回合时机合计只触发一次，先发生哪个就执行哪个的效果。 |

要实现“首次进入或在范围内开始回合时触发，每轮只触发一次”，同时开启 `enterEnabled`、`roundEnabled`、`oncePerRound`，并设置 `roundTiming: "tokenTurnStart"`。进入时配置 `enterAction`，回合时配置 `roundAction`；两者可以共用上面的状态来源。两边都要配置实际效果，否则没有效果的一次触发也可能使另一边本轮不再生效。

### 时长与生命周期

| 参数 | 说明 |
|---|---|
| `durationRounds` | 持续多少轮；创建时战斗已经开始才会计时，到期自动移除。 |
| `maintain: {resource, amount, perTarget}` | 在施放者回合末扣取 `resource`：固定消耗 `amount`，再按范围内每名敌方追加 `perTarget`。实际扣取不足时光环消失。 |
| `combatId` | 所属战斗；需要绑定战斗而未显式传入时，使用创建时的当前战斗。 |
| `sourceActorUuid` / `sourceItemUuid` | 分别指定施放者角色、来源物品的 UUID，供运功、架招或装备变化时清理光环。用 Token/Actor 创建时会自动记录角色 UUID，装备光环还需提供来源物品 UUID。 |

`lifecycle` 控制清理时机：

| 值 | 清理时机 |
|---|---|
| `"manual"`（默认） | 手动管理；时长和战斗绑定仍生效。 |
| `"combat"` | 所属战斗结束。 |
| `"equip"` | `sourceItemUuid` 对应物品卸下或删除。 |
| `"yungong"` | 源角色运功切换。 |
| `"stance"` | 源角色解除或切换架招。 |

### 退出清理与更新

`cleanupOnExit` 决定角色离开范围、或光环被删除/重建后，是否撤销光环施加的状态。默认开启；只处理上面指定的状态来源，不撤销已经造成的伤害或治疗，也不清理监听脚本额外添加的效果。

- **开启**：离开范围或光环消失时，撤销这个光环提供的效果。角色进入前已有的同一状态保留；可叠层状态只减去这个光环增加的层数。同一不可叠层状态还有其他光环提供时，会继续保留。
- **关闭**：离开范围或光环消失后，状态仍然保留。请为状态设置自己的到期时间，或安排手动清理；之后再开启此选项，也不会自动清除之前保留的效果。
- **中途改开关**：已经由光环管理的效果仍按原设置清理。要让新设置应用到当前所有目标，可重建区域，或让角色离开后重新进入；此前保留的效果仍须单独处理。

用 `refreshAura(region.id, overrides, {scene: region.parent, source: actor})` 可以改变指定光环的半径、动作或状态。也可以直接在区域配置页修改范围。若角色已经获得这个光环提供的可清理状态，配置页更换状态来源后，他仍保留原状态直到离开；要立即换用新状态，请重建区域。此前设置为保留的旧效果不会因重建而自动移除。

### 快建与画布选点

| 入口 | 用法 |
|---|---|
| 工具栏光环快建按钮 / `game.xjzl.auraQuick.open()` | 选择固定/跟随及同名手动光环的处理方式：允许多个（默认）、同源替换、全场替换。同源替换须选择来源 Token。默认仅标记范围，自动结算需配置区域行为。 |
| `await game.xjzl.auraQuick.place(params)` | 使用创建参数，由玩家点击落点，`follow` 固定为 `false`。成功时返回 `RegionDocument`。按 Esc 或单击右键可以取消选点。取消选点或选点期间画布卸载时返回 `null`。无网格或创建失败也返回 `null`。用 `params.source` 声明施展者可按阵营和自身过滤。 |

规则要求“自身周围生成、留在原地”时，用角色作为 `source` 创建并设 `follow: false`。规则允许自选落点时才用 `place`；选点不校验施展距离或格子占用，由玩家按规则选择。进出/回合效果仍由 Region 行为结算。

### 进阶用法

- **以移除光环为招式前提**：先查询，再按选定的 Region ID 调用 `dismiss`；查询后实例可能消失，返回 `0` 须停止结算。需要扣费前取消时，在 `preAttack` 完成选择并遵守该阶段的资源检查规则。
- **监听型光环**：用无数值、`showIcon: 0` 的 AE 作为 payload，通过宿主角色的已有触发器响应。模板在角色持有的物品中且未设 `origin` 时，复制品自动以模板 AE UUID 为 `origin`；可用 `fromUuid(thisEffect.origin)` 找回模板及所属物品、主人。监听脚本另加的 AE 须自行清理。
- **查目标脚下的光环**：Token 文档的 `regions` 是集合，先用 `[...(tokenDoc.regions ?? [])]` 展开，再调用 `filter` / `some`。

## Macros API

### 单向检定

```javascript
await Macros.requestSave({
  target: args.target,
  attacker: actor,
  type: "tipo",
  dc: 15,
  label: "抵抗点穴",
  onFail: "dianxue",
  failureText: "体魄检定失败，陷入点穴。"
});
```

`requestSave(options)` 的参数：

| 参数 | 类型/默认值 | 说明 |
|---|---|---|
| `target` | `Actor` / `Token` / `TokenDocument`，必填 | 接受检定的目标；传 `Token` 或 `TokenDocument` 时同步保留其受击 Token UUID。 |
| `targetTokenUuid` | `string`，可选 | 目标受击 Token 的 UUID；在 `preDamage`/`hit` 等带 `args.targetTokenUuid` 的脚本中按 `target: args.target` 调用时会自动继承，用于多 Token 链接角色结算时定位具体受击 Token。 |
| `type` | `string`，必填 | 属性、技能、技艺或武器类型键。 |
| `dc` | `number`，必填 | 难度；调用方应传入有效数值。 |
| `attacker` / `label` | `Actor` / `string`，可选 | 来源 Actor 和卡片标题。 |
| `level` / `bonus` | `number`，默认 `0` | 临时优劣势层级和数值修正。 |
| `onSuccess` / `onFail` | 状态 ID、AE 数据或数组，可选 | 结果状态；AE 对象可带一次施加层数 `count`，见[请求状态后果](#请求状态后果)。不能传函数，函数会被忽略并警告。 |
| `damageOnSuccess` / `damageOnFail` | `{ value, type, ... }`，可选 | 对应结果的伤害或资源流失；字段与默认值见[请求后果](#请求后果)。 |
| `item` | `Item` 或 UUID 字符串，可选 | 延期原攻击的来源 Item；卡片只保存 UUID，本地或 GM 结算时还原，使[空]、北冥护体等受击脚本读到正确来源。 |
| `move` | `Object`，可选 | 延期原攻击的招式；卡片只保存 `id`/`name`/`type`/`element`/`damageType`/`weaponType`/`weaponSubtype`/`currentCost` 普通字段，不保存描述或脚本数组。 |
| `source` | `string`，可选 | 真实伤害后果的 `applyDamage` 来源（如 `move`/`basic`/`both`）；不传保持缺省 `extra`。 |
| `isBroken` / `isSkill` | `boolean`，可选 | 真实伤害后果保留的破架状态（默认 `false`）与是否按招式伤害计入技能抗性（默认 `true`）。 |
| `targetKanpo` | `number`，默认 `0` | 从 `hit`/`preDamage` 的 `args.targetKanpo` 读取，随延期原攻击传递，用于破架统计。 |
| `successText` / `failureText` | `string`，可选 | 结果说明。 |
| `removeStanceOnSuccess` / `removeStanceOnFail` | `boolean`，默认 `false` | 对应结果出现时解除检定者架招。 |

返回创建聊天卡片的 `Promise<ChatMessage>`。结果执行顺序为：状态 → 伤害或资源变化 → 解除架招；资源流失以发起者为 `healer`。

### 双方对抗

```javascript
await Macros.requestContest({
  attacker: actor,
  defender: args.target,
  type: "neixi",
  defType: "dingli",
  label: "内息压制",
  outcome: {
    win: { text: "压制成功。", targetEffect: "qixu" },
    lose: { text: "对方抵住了压制。", selfDamage: { value: 10, type: "mp" } }
  }
});
```

`requestContest(options)` 中 `attacker`、`defender`、`type` 必填；`defType` 默认等于 `type`，`attBonus`/`defBonus` 默认 `0`。`defender` 支持传入 `Actor`、`Token` 或 `TokenDocument`。`outcome.win/lose` 从发起者视角定义，单独传入的 `winText`/`loseText` 会覆盖对应 `outcome` 文本。

**多目标对抗**。在同一次出招的 `hit` 脚本中，对每个目标分别调用一次 `Macros.requestContest` 即可。若多个不同目标的请求具有相同的 `attacker`、`type`、`attBonus` 和 `label`，发起方首次投骰或手动输入时可选择共用结果。各目标独立应对，每张卡分别判定胜负并执行后果。独立宏调用和直接判负不参与共用。

| 参数 | 类型/默认值 | 说明 |
|---|---|---|
| `targetTokenUuid` | `string`，可选 | 对抗者受击 Token 的 UUID；在 `preDamage`/`hit` 等带 `args.targetTokenUuid` 的脚本中按 `defender: args.target` 调用时会自动继承。 |
| `item` / `move` | `Item`/UUID / `Object`，可选 | 延期原攻击的来源恢复，随卡保存方式与 `requestSave` 相同。 |
| `source` / `isBroken` / `isSkill` / `targetKanpo` | `string` / `boolean` / `number`，可选 | 原攻击来源、破架/技能抗性标记与看破值；默认值同 `requestSave`。 |

| `outcome.win/lose` 字段 | 类型与作用 |
|---|---|
| `text` | 结果说明字符串。 |
| `selfEffect` / `targetEffect` | 状态 ID、AE 数据对象或它们的数组；数组按顺序逐个应用，AE 对象可带 `count`，见[请求状态后果](#请求状态后果)。 |
| `selfRecovery` | `{ value, type }`；给发起者恢复资源，`type` 应为 `applyHealing` 支持的资源类型。 |
| `targetDamage` / `selfDamage` | `{ value, type, ... }`；分别对目标或发起者造成伤害/流失，字段见[请求后果](#请求后果)。 |

返回创建请求卡的 `Promise<ChatMessage>`，不等待投骰结果。平局判发起者获胜。双方投骰后，活动 GM 按发起者状态 → 对抗者状态 → 发起者恢复 → 对抗者伤害/流失 → 发起者反噬的顺序执行自动后果。若执行中断，活动 GM 可核对后在原卡关闭对抗，不会重复执行后果。

伤害后果中，请求级来源参数只用于 `targetDamage`，包括发起者、`item`/`move`、`source`/`isBroken`/`isSkill` 和 `targetKanpo`。`selfDamage` 不继承原攻击来源，按伤害或资源 API 的默认行为结算；单笔后果不支持来源覆盖参数。

### 阻塞式双方对抗（`Macros.runContest`）

使用 `await Macros.runContest(options)` 在当前脚本阶段取得胜负。下面的 `check` 脚本在发起方获胜时忽略当前目标的闪避。

```javascript
const res = await Macros.runContest({
  attacker: actor,
  defender: args.target,
  type: "dingli",
  attBonus: 3,
  trigger,
  source: thisItem,
  label: "天魔策 - 定力对抗",
  winText: "目标精神陷入混沌！",
  loseText: "目标守住心神。"
});
if (res.status === "completed" && res.winner === "attacker") {
  args.flags.ignoreDodge = true;
}
```

- **检定参数**　传入 `attacker`、`defender` 和检定键 `type`。`defType` 默认与 `type` 相同，双方可分别设置 `attBonus` / `defBonus` 和 `attLevel` / `defLevel`。平局由发起方获胜。
- **配置与回退**　发起方在本机配置，防守方按[跨角色检定配置规则](#检定配置中继)选择控制者。两方可分别用 `skipAttackerDialog: true` 和 `skipDefenderDialog: true` 直接投骰。防守方需要配置时，传入当前 `trigger`，可选传入脚本来源 `source`（物品或效果）和所属战斗 `combat`。默认在防守方取消、超时或无法联系控制者时按默认配置投骰，返回 `defenderFallback: true`。设 `defenderFallbackOnCancel: false` 可关闭这项回退。
- **中止与返回值**　返回 `{ status, winner, attRoll, defRoll, defenderFallback, message, reason }`。完成时 `status` 为 `completed`，`winner` 为 `attacker` 或 `defender`。未回退的取消或所绑定战斗结束时返回 `cancelled`，中继或鉴权失败返回 `error`。任一方为野兽、容器或缺少对应检定项时，返回 `skipped`，原因为 `unsupported-actor`。防守方问询期间参与方或来源被删除时抛出 `XJZLScriptAbortError`。`passive` 和 `calc` 中的调用会同步抛错。
- **多目标**　同一脚本在一批目标上发起相同对抗时，默认共用发起方骰果。发起方取消后，该批对抗返回 `attacker-cancelled`。用 `shareAttackerRoll: false` 可分别投骰，也可显式传入 `attackerRoll`。
- **战报**　默认公开显示双方骰面、总值和胜负，公式和加值构成遵循敌对聊天卡设置。可用 `label`、`winText`、`loseText` 自定义文案。设 `chatMessage: false` 时跳过战报，战报跳过或发送失败时仍返回结算结果，`message` 为 `null`。

### 请求状态后果

`onSuccess` / `onFail` 和 `selfEffect` / `targetEffect` 均支持 `{ id: "chengfeng", count: 3, duration: { value: 1, units: "rounds", expiry: "turnStart" } }`：`id` 引用系统状态，其余 AE 字段覆盖该状态模板。

`count` 表示本次尝试添加的层数，省略或转为数字后不是正整数时按 `1` 处理。结算时移除该临时字段，并作为第三参数传给 `addEffect`；是否叠层、上限、刷新和免疫仍由状态管理器处理。直接调用 `addEffect` 时仍显式传第三参数，不把 `count` 当作 AE 持久字段或用 `flags.xjzl-system.stacks` 代替本次增量。

### 请求后果

以下字段适用于 `requestSave` 的 `damageOnSuccess`/`damageOnFail`，以及 `requestContest` 的 `targetDamage`/`selfDamage`。各笔后果独立配置。

| 字段 | 默认值/约束 | 作用 |
|---|---|---|
| `value` | 必填，非负有限 `number` | 伤害或流失输入；缺失、非 `number`、负数或非有限值会被拒绝并报告，不将字符串、布尔等折算为数值。 |
| `type` | `hp` | 伤害类型走 `applyDamage`；资源类型走负数 `applyHealing` 直接流失。 |
| `isCrit` | `false` | 本笔伤害的暴击标记。 |
| `applyCritDamage` | `true` | 是否计算暴击倍率；设为 `false` 仍保留暴击标记。 |
| `ignoreBlock` / `ignoreDefense` / `ignoreStance` | `false` | 是否忽略格挡、防御或架招。 |
| `element` | `none` | 伤害属性。 |
| `ignoreMinDamage` | `false` | 是否取消内外功最低 1 点伤害保底。 |
| `castAction` | `null` | 本笔伤害的施展动作。延期结算原攻击伤害时，可传入 `args.castAction`，供防御侧脚本读取。 |

结果伤害默认命中，按正常防御、抗性、护体和受击脚本结算。合法的零伤害输入也会调用一次 `applyDamage`；零资源流失不产生变化。无伤害的分支不配置伤害后果，不用零值模拟取消提交。

### 架招判断

```javascript
if (!Macros.checkStance(actor, args)) return;
```

`checkStance()` 要求架招已开启、攻击未被判定为闪避、伤害类型为 `waigong` 或 `neigong`，且 `args.config.ignoreStance` 不为真。适用于 `preTake`、`damaged` 等防御侧脚本。

## 脚本交互（ask）

需要玩家选择时，在异步触发器中调用 `await ask(spec)`。它会把问题显示给本次决策人并返回选择结果；脚本仍负责复核条件、扣费和应用效果。

### 决策人

| 触发器 | 决策归属 |
|---|---|
| `passive` / `calc` | 禁止交互；ask 调用入口立即同步抛错 |
| `preAttack` / `attack` / `check` / `preDamage` / `hit` / `hit_once` | 当前主动操作者 |
| `avoided` / `preDefense` / `preTake` / `dying` / `death` / `damaged` / `resourceChanged` | 宿主控制者 |
| `combatStart` / `turnStart` / `turnEnd` | 宿主控制者 |

主动操作的问询显示在当前操作者客户端。选择宿主控制者时，依次使用：当前操作者（须为在线非 GM 所有者）→ 在用户配置中指定该角色的在线非 GM 所有者 → 按用户 ID 排序的其他在线非 GM 所有者 → 活动 GM。所有者判断包含默认所有者权限。

一次问询固定决策人，脚本不能指定其他用户；无人可用时返回 `unavailable`，等待期间控制者失去权限时返回 `error`。

### 表单与结果

`spec` 必须包含 `title` 和至少一个 `buttons` 按钮，可选 `content`（HTML 说明）和 `fields`：

- 按钮必填 `action`、`label`，可选 `icon`、`default`；`action` 不可重复，最多一个默认按钮。
- 字段必填 `name`、`label`、`type`；`name` 以英文字母或下划线开头，后接字母、数字或下划线。
- `type: "integer"`：`value` 默认 `0`，可选 `min`、`max`。
- `type: "select"`：必填 `options`（非空数组，每项 `{ value, label }`，选项的 `value` 为不重复的非空字符串），字段的 `value` 默认取第一项且必须在选项内。答案按选项白名单校验，自由文本无效。

```javascript
const answer = await ask({
  title: "伏气功 - 护体决断",
  content: "<p>每消耗 1 点内力可抵消 3 点伤害。</p>",
  buttons: [{ action: "confirm", label: "确认消耗", default: true }],
  fields: [{ name: "mpCost", label: "消耗内力", type: "integer", value: 4, min: 0, max: 4 }]
});
if (answer.status === "answered" && answer.action === "confirm") {
  const wantCost = answer.values.mpCost;
}
```

结果为 `{ requestId, status, action, values, reason }`。`status` 有 `answered`（已回答）、`cancelled`（已取消）、`timedOut`（超时）、`unavailable`（无人可答）、`error`（问询失败）。只有 `answered` 时才能读取 `action` 和 `values`，不要用 `if (answer)` 判断成功；选择了消耗数量不代表已经扣费。

其他状态按脚本默认分支处理，通常放弃可选部分，同时保留规则要求的默认后果。宿主或脚本来源被删除会中止该宿主的后续脚本，不能当作普通取消继续执行。已发生的扣费和其他操作不会自动回滚。

约束：

- 每次问询最多等待 60 秒。
- 进战/回合脚本的问询随本次战斗结束：战斗删除或回退到第 0 轮时返回 `cancelled`。其他触发器的问询不受战斗结束影响。
- 整数输入必须在声明范围内，零值合法；空值、非整数、非有限数和越界值按 `error` 处理。
- 等待后重新读取 `actor.system`，复核来源仍生效、条件和余额；完成并核实实际消耗后，再修改伤害或授予收益。资源 API 的正常返回不一定代表足额支付，具体语义见[资源事务](#资源事务)。
- 用 `fields` 定义输入控件，`content` 只用于说明。

### 检定配置中继

`actor.rollAttributeTest(key, options)` 默认在当前客户端显示检定配置框。防御侧或回合脚本需要玩家配置时，传 `promptTarget: "controller"`，按[决策人](#决策人)规则选择回答者。玩家只填写临时加值和层级，掷骰、发卡及后果仍由脚本执行端处理：

```javascript
const roll = await actor.rollAttributeTest("yanzou", {
  promptTarget: "controller",
  interactionTrigger: trigger,
  interactionSource: thisItem,
  interactionCombat: args.combat // 进战/回合脚本传入本次战斗
});
if (!roll) return;
```

- 需要配置框时，`interactionTrigger` 必填，传当前脚本的 `trigger`；缺失、未知值及 `passive` / `calc` 会立即报错。
- `interactionSource` 传当前脚本来源，例如 `thisItem`，使来源被删除时中止交互；省略时不检查来源。可选 `interactionLabel` 用于标识脚本报错。
- 跨角色检定时，在 `args.target.rollAttributeTest(...)` 中传入 `interactionRequester: actor`。优先询问在用户配置中指定了受检角色、且拥有该角色的在线非 GM 玩家。无人匹配时，按[决策人](#决策人)中的宿主控制者顺序选择。中继时会检查发起角色是否存在，以及非 GM 发送者和接收者是否分别拥有发起角色和受检角色。
- 进战/回合脚本传 `interactionCombat: args.combat`，使配置框随本次战斗结束而取消；省略时不随战斗结束取消。
- 取消、超时、决策人不可用或问询失败时返回 `null`，脚本须判空并保留默认后果。
- `skipDialog: true` 直接投骰，不需要交互参数。
- 未传 `promptTarget` 或传 `"caller"` 时，配置框显示在本机，可用 `dialogTitle` 自定义标题。

## 常用安全模式

画布距离判定使用 `canvas.grid.measurePath(waypoints).distance`，路径点传画布像素坐标（如 Token 的 `center`）。开启自定义距离规则且方格场景的对角线规则为“等效”时，`.distance` 按 1-2-2-2 家规计算；其他场景使用核心结果。总 `cost` 保留核心累计成本，不能当作家规距离。

### 反伤

```javascript
if (!Macros.checkStance(actor, args)) return;
if (!args.attacker || args.attacker.uuid === actor.uuid) return;
if (actor.isReceivingReflection) return;

const defenderToken = actor.token?.object || actor.getActiveTokens()[0];
const attackerToken = args.attacker.token?.object || args.attacker.getActiveTokens()[0];
if (!defenderToken || !attackerToken) {
  return ui.notifications.warn("无法检测反伤距离，请手动处理。");
}

const distance = canvas.grid.measurePath([defenderToken.center, attackerToken.center]).distance;
if (distance > 1.1) return;

args.attacker.isReceivingReflection = true;
try {
  await args.attacker.applyDamage({
    amount: 10,
    type: "liushi",
    attacker: actor,
    isHit: true,
    source: "extra"
  });
} finally {
  args.attacker.isReceivingReflection = false;
}
```

### 共享事件去重

同一次触发的脚本共享 `args`。套装中多件装备可能响应同一事件时，可设置一个不易与其他脚本冲突的专用标记：

```javascript
if (args.ruanweiProcessed) return;
args.ruanweiProcessed = true;
```

不要使用过于通用的 `args.processed`，避免与其他脚本冲突。

### 延期伤害（请求卡后果）

原伤害由豁免或对抗决定时，在 `preDamage` 设 `args.config.skipDamage = true`，再创建请求卡。创建宏只返回卡片，不等待检定结果。

| 后果依赖 | 取值与发卡时机 |
|---|---|
| 固定公式，不依赖后续修正 | 可在 `preDamage` 取值并发卡。 |
| 需要全部有效攻击侧修正 | 在 `hit` 读取 `args.damageConfig` 后发卡。 |

伤害字段（数值、类型、属性、穿透、倍率、保底与暴击标记）逐项传递，不得只保存 value/type 后让其他字段落回默认值；只有规则要求时才改变配置。请求级 `item`、`move`、`source`、`isBroken`、`isSkill`、`targetKanpo` 保留原攻击来源与破架统计参数；真实后果不继承 `skipDamage` 或 `allowDamageModifiers`。

确需固定后果的招式先在自身 `preAttack` 声明不接受外部修正：

```javascript
// 本招式自身的 preAttack；后续自身数量/资源公式仍照常执行。
args.allowDamageModifiers = false;
```

固定后果不依赖后续修正，保留原创建时机，直接截取 `config.amount`（本招式声明 false 时该值不受外部修正影响）：

```javascript
// preDamage：保留固定值并取消默认提交，单笔字段逐项映射
const dmg = args.config.amount;
args.config.skipDamage = true;
const cfg = args.config;
await Macros.requestSave({
  target: args.target,
  attacker: actor,
  type: "dingli",
  dc: 13,
  label: "定力豁免",
  damageOnFail: {
    value: dmg,
    type: "mental",
    element: cfg.element ?? "none",
    ignoreBlock: cfg.ignoreBlock === true,
    ignoreDefense: cfg.ignoreDefense === true,
    ignoreStance: cfg.ignoreStance === true,
    applyCritDamage: cfg.applyCritDamage !== false,
    ignoreMinDamage: cfg.ignoreMinDamage === true,
    isCrit: args.outcome.isCrit === true
  },
  item: thisItem,
  move: args.move,
  source: "move",
  isBroken: args.outcome.isBroken === true,
  targetKanpo: args.targetKanpo || 0
});
```

依赖完整计算结果的后果，必须等 `hit` 读取 `args.damageConfig` 后再创建请求卡，不在 `preDamage` 提前截取中间值；后续修正是否有效按本招式声明决定，不按有无系数推断：

```javascript
// preDamage：只取消默认提交，保留数值
args.config.skipDamage = true;

// hit：读取最终攻击输入并创建对抗，单笔字段逐项映射
if (!args.isHit) return;
const cfg = args.damageConfig ?? {};
await Macros.requestContest({
  attacker: actor,
  defender: args.target,
  type: "wuxue",
  label: "武学化解",
  item: thisItem,
  move: args.move,
  source: "move",
  isBroken: args.isBroken === true,
  targetKanpo: args.targetKanpo || 0,
  outcome: {
    win: {
      text: "压制成功！",
      targetDamage: {
        value: Math.max(0, Number(cfg.amount) || 0),
        type: cfg.type ?? "neigong",
        element: cfg.element ?? "none",
        ignoreBlock: cfg.ignoreBlock === true,
        ignoreDefense: cfg.ignoreDefense === true,
        ignoreStance: cfg.ignoreStance === true,
        applyCritDamage: cfg.applyCritDamage !== false,
        ignoreMinDamage: cfg.ignoreMinDamage === true,
        isCrit: args.isCrit === true
      }
    }
  }
});
```

### 多段伤害招式

多段相同伤害在 `hit` 复用本目标的 `args.damageConfig`，各跳独立结算防御和抗性，无需临时 flag。不提前缓存 `preDamage` 中间值，也不使用已计算防御的 `finalDamage`，避免漏掉后续修正或重复减伤。

只判断快照是否存在；零输入也照常提交，受击脚本仍可能产生后果：

```javascript
// hit：按剩余段数逐跳补算，输入复用本目标的 damageConfig
if (args.isHit) {
  const cfg = args.damageConfig;
  if (cfg) {
    for (let i = 1; i < segmentCount; i++) {
      await args.target.applyDamage({
        amount: cfg.amount,
        type: cfg.type,
        element: cfg.element,
        attacker: actor,
        isHit: true,
        isCrit: args.isCrit,
        isBroken: args.isBroken,
        applyCritDamage: cfg.applyCritDamage,
        ignoreBlock: cfg.ignoreBlock,
        ignoreDefense: cfg.ignoreDefense,
        ignoreStance: cfg.ignoreStance,
        ignoreMinDamage: cfg.ignoreMinDamage,
        item: args.item,
        move: args.move,
        source: "move"
      });
    }
  }
}
```

### 玩家决策

自定义选择使用[脚本交互（ask）](#脚本交互ask)，属性检定配置使用[检定配置中继](#检定配置中继)，豁免或对抗使用 `Macros`。直接使用 `DialogV2` 会固定在脚本执行端弹窗。

### 共享数组并发更新

多个角色共用一个计数器时，常见做法是把它记在共享文档的数组 flag 里（例如记在 Combat 上），脚本每次“读取数组 → 本地修改 → 整体写回”。这种写法在并发下会丢更新：两个脚本都基于同一份旧值各自加一，后写回的数组会冲掉先写回的增量，而 Foundry 的更新是整字段覆盖，没有字段级自增可用。

使用系统提供的原子数组操作，可保留其他脚本对同一数组的并发修改：

```javascript
await game.xjzl.socket.executeAsGM("updateDocumentAtomic", documentUuid, {
  type: "arrayDelta",
  path: "flags.xjzl-system.exampleEntries",
  key: "uuid",
  keyValue: actor.uuid,
  delta: 1,
  entry: { name: actor.name }
});
```

`game.xjzl.socket.executeAsGM` 是系统 socket 的 GM 委托通道：Combat 这类文档只有 GM 可写，调用会被转交到当前活动 GM 的客户端执行。`updateDocumentAtomic(documentUuid, operation, context)` 只接受数据描述，不接受函数或脚本，支持三种操作：

| `operation.type` | 必填字段 | 作用 |
|---|---|---|
| `arrayRead` | `path` | 不写入，返回排队执行时文档中该数组的深拷贝；用于先拿到最新账目再计算结果的流程。 |
| `arrayDelta` | `path`、`key`、`keyValue`、`delta` | 找到 `entry[key] === keyValue` 的条目，对其 `valueField`（默认 `count`）加整数 `delta`；条目不存在且 `delta` 为正时，用 `entry` 提供其余初始字段创建。结果不大于 0 的条目会被移除。 |
| `arraySnapshot` | `path`、`key`、`base`、`desired` | 用于“弹窗确认后保存”：以打开弹窗时的数组快照 `base` 为基线，把 `desired` 相对 `base` 的修改量合并到执行时的最新数组，保留等待期间其他脚本产生的增量。 |

- `arrayDelta`、`arraySnapshot` 可用 `valueField` 指定数值字段。
- `arraySnapshot` 对没有 `key` 的旧手工条目按原数组顺序合并；`base` 与 `desired` 应传深拷贝，提交后不要再修改原对象。
- 返回值是读取或写入后的数组；文档不存在、参数不合法或执行端不是活动 GM 时返回 `null`；写入失败时 Promise 会拒绝，调用方应按业务回退或提示。

此接口用于 Combat 等共享文档上的数组账目，角色计数器请用下方的 `counters.mutate`；一次性的绝对值更新继续使用 `updateDocument`，资源字段必须使用资源事务 API。不要把它当作资源事务或任意脚本执行器。

## 角色计数器（counters）

服药次数、每场已用标记、招式进度，以及需要玩家查看或修正的选择和待结算值，统一通过脚本注入的 `counters` 读写。首次写入时声明名称和规则，系统自动记录来源名称与图标，后续写值保留玩家配置。

仅随本次聊天卡传递的只读快照使用 `args.scriptFlags`。效果的 slug、叠层等系统元数据沿用效果模板字段和效果 API，战斗文档上的共享账目使用对应的文档接口。

混世斧在 `attack` 中记录本回合出招次数。达到上限后继续出招会返回相同的前后值，不重复授予蓄劲。

```javascript
if (args.move?.type === "basic" && args.move.id !== "opportunity-attack") return;
const { before, after } = await counters.addDetailed("weapon_hunshifu_count", 1, {
  name: "连击蓄劲", min: 0, max: 3, reset: "turnStart", display: "nonzero"
});
if (before === 2 && after === 3) {
  await game.xjzl.api.effects.addEffect(actor, "xujin");
}
```

### 定位与生命周期

默认记录在宿主角色上，消耗品 `usageScript` 默认记录在用药对象上。角色、NPC 和野兽可用，物资容器除外。宏和界面通过 `game.xjzl.api.counters.forActor(actor)` 获取同一组方法。请通过 API 访问记录，勿直接读写 `actor.system.counters` 的序列化内容。

- **归属**　`scope` 默认 `"actor"`，同一角色的多个招式可共用同一个键，消耗或删除来源物品不影响记录。`"item"` 绑定所属物品，`"effect"` 绑定效果，可显式传入 `item` 或 `effect`；只有实例标识时可传 `scopeId`（物品 ID 或效果 UUID）。删除实例时清理对应记录，卸下或禁用时保留。
- **出招隔离**　同一招式有多张待结算卡时，读、写、删均带上相同的 `scope` 和 `castId: args.castId`。同次出招的多个目标共享该标识。发卡前中止时系统清理已跟踪的临时记录，成功发卡后由脚本在最后一次消费后删除。架招等不执行 `hit_once` 的路径应在实际终点清理。
- **重置**　`reset` 默认 `"manual"`，每日限制也由玩家手动重置。`"turnStart"`、`"turnEnd"` 在自身回合对应阶段的自动回复与脚本前重置。`"combatStart"` 在首次入战时按角色重置，同场多个链接 Token 仍各自执行进战脚本。回退到第 0 轮后重新开战会重新计数。`"combatEnd"` 在删除已开打的战斗时重置仍在场的角色。使用阶段重置后，省去同阶段仅负责清零的脚本，以保留玩家配置的初值和重置时机。
- **跨目标**　通过 `target` 指定目标 Actor 或 Token。活动 GM 在线时，脚本可委托修改其他角色的角色级或效果级自动化值，不能管理他人的自定义记录、物品专属记录或配置。公开管理入口要求目标编辑权限。消耗品委托以物品持有者为来源。
- **并发与权限**　活动 GM 按实际角色 UUID 串行提交，离线时只能本地修改有权限的角色。GM 会复核发送者权限及记录身份，无法独立验证客户端执行了哪段脚本，请仅在可信团内使用。`passive` 和 `calc` 只能同步读取，写入会同步抛出 `XJZLSyncScriptWriteError`。

例如针法在 `preAttack` 中取得玩家选择 `choice` 后保存，逐目标 `hit` 读取，整次 `hit_once` 清除。下列三段分别放入对应脚本。

```javascript
// preAttack
await counters.set("temp_needle_spleen", choice, {
  name: "针具选择", scope: "item", castId: args.castId, choices: { feng: "锋针", da: "大针" }
});

// hit
const needle = counters.get("temp_needle_spleen", { scope: "item", castId: args.castId });

// hit_once
await counters.remove("temp_needle_spleen", { scope: "item", castId: args.castId });
```

### 方法与配置

以下方法可在末尾追加 `options`。按存储 ID 管理已有记录时，传入 `{ id }` 代替逻辑定位，例如 `counters.get(null, { id })`。读操作不创建记录，复杂值返回副本。异步写入须 `await`，失败时处理异常。

| 方法 | 行为 |
|---|---|
| `get(key)`、`has(key)`、`getRecord(key)` | 返回值、是否存在、含 ID 和配置的记录。缺失时分别返回 `undefined`、`false`、`undefined`。 |
| `list(options?)` | 按 `scope`、`scopeId`、`castId`、`custom`、`reset`、`display`、`keyPrefix` 筛选。 |
| `set(key, value)`、`toggle(key)` | 设置值或切换布尔值，返回新值。 |
| `add(key, delta)`、`addDetailed(key, delta)` | 从当前值或初值原子增减，分别返回新值和 `{ before, after }`。 |
| `mutate(key, operation)` | 原子修改集合，返回 `{ value, changed, before, removed? }`。仅接受数据，不传回调。 |
| `configure(key, patch)`、`restoreDefaults(key)` | 修改配置或恢复首次定义。不能修改身份和类型。恢复时数字按边界截断，其他不兼容值会被拒绝。 |
| `reset(key)`、`remove(key)` | 恢复初值并保留配置，或删除整条记录。删除后再次写入须重新提供定义。 |
| `createCustom(spec)` | 创建可重名的自定义记录，返回带独立 ID 的记录。 |
| `batch(operations)` | 按 `{ id, action }` 列表（`reset` 或 `remove`）合并提交，返回 `{ succeeded, failed }`。重复 ID 仅处理第一项。 |

`set` 和 `configure` 可用 `expectedRecord` 校验写入前的记录。更新已有记录时传入 `getRecord` 返回的完整记录；首次写入时，`set` 可传入 `expectedRecord: null` 校验记录尚未创建。记录已变更时会抛出 `CONFLICT`。脚本需重试时，重新读取记录并计算结果后再提交。

首次写入可以指定 `type`，通常由值推断。`number`、`boolean`、`string`、`select`、`array`、`object` 的默认初值依次为 `0`、`false`、`""`、`null`、`[]`、`{}`。通过 `initial` 指定初值，数字可设 `min` 和 `max`，选项用 `choices` 映射中文名称。数组可设 `itemType`，对象可设 `fieldLabels`。另可设置 `name`、`description`、`source` 和 `reset`。

角色卡和野兽卡的计数器入口打开管理窗口。`display` 默认为 `"panel"`（仅面板），用于永久记录和自动结算的内部值。`"pinned"`（置顶）始终进入「关注」并计入入口角标。`"nonzero"`（有值时显示）仅在数值非零、开关为真、文本或选项非空、集合非空时进入「关注」并计入角标。三种记录都可在「全部管理」查看。

来源文档可查看时，悬停来源链接可预览招式、物品或状态效果的说明，点击可打开来源文档。预览按当前用户权限显示描述摘要。

`mutate` 的数组操作包括 `append`、`appendUnique`、`removeItem`（传 `item`）、`removeAt`（传 `index`）、`setAt`（传 `index` 和 `value`）、`pop`、`shift`。对象操作包括 `setProp`、`addProp`、`deleteProp`，均传 `prop`，设置时传 `value`，增减时传 `delta`。示例见下方。

```javascript
await counters.mutate("usedMoves", { op: "appendUnique", item: args.move.name }, { name: "已用招式" });
await counters.mutate("hits", { op: "addProp", prop: args.target.uuid, delta: 1 }, { name: "各目标命中次数" });
```

## 招式等级公式

等级公式不是任意 JavaScript。`description`、`range` 可嵌入 `@{表达式|回退文本}`，`actionCost` 公式必须占据整个字段。支持变量 `@level`、`@up`、`@maxLevel`，以及 `min`、`max`、`clamp`、`floor`、`ceil`、`round`、`abs`、`if`。描述中的 `action(...)` 把整数 `1..5` 映射为动作名称。

未领悟的招式按一级显示。`@up` 等于当前显示等级减一。支持加减乘除、取余和比较运算，比较成立为 1，否则为 0。`if(条件, 成立时的值, 其他值)` 只计算选中的分支。

| 字段 | 填写示例 | 结果 |
| --- | --- | --- |
| 距离 | `@{5 + @up * 2|5}米` | 一级 5 米，三级 9 米 |
| 施展动作 | `@{max(3, 5 - @up)|全回合动作}` | 一级全回合动作，二级蓄力动作，三级起主要动作 |
| 描述 | `消耗@{action(max(3, 5 - @up))|全回合动作}` | 与上方动作同步显示 |

动作公式须得到整数，超出范围时限制在 1 至 5，依次对应简要、次要、主要、蓄力和全回合动作。反应动作和无消耗动作直接填文本。公式无效、除数为零或动作结果不是整数时，使用竖线后的回退文本。单个表达式最长 256 个字符。

## 调试与验收

- 在脚本中临时使用 `console.log({ trigger, args, thisItem, thisEffect })` 检查上下文，确认后删除调试输出。
- 观察控制台的 `XJZL |` 日志和“特效脚本执行失败”通知。
- 分别验证命中/未命中、单体/多目标、自动/手动结算、普通角色/野兽、owner/非 owner、满资源/空资源和禁疗/资源上限等边界。
- 修改同步脚本后刷新并重新打开角色卡，确认派生数据没有 Promise、重复累加或计算循环；反复打开面板，确认 `calc` 没有持久化副作用。

### 常见问题

| 现象 | 先检查什么 |
|---|---|
| 修改后没有生效 | 确认修改的是角色身上的条目，检查启用状态和[来源限制](#脚本来源与生效范围)。合集中同名条目的改动不会自动覆盖已导入的副本。 |
| 未命中也触发 | `hit` 表示当前目标结算完毕，攻击命中效果需检查 `args.isHit`。 |
| 多目标重复扣费 | 逐目标效果留在 `hit`。整次扣费放在只执行一次的阶段，先明确零命中是否扣费。 |
| 重新打开角色卡就重复增长 | 检查 `passive` 和 `calc` 是否修改了持久数据，参阅[同步与异步](#同步与异步)。 |
| 更新后仍看到旧值 | 等待异步操作完成，再读取 `actor.system`。已保存的快照仍代表先前的时点。 |
