/* module/utils.mjs */

import { XJZL } from "../config.mjs";

/**
 * 将配置对象的值进行本地化
 * 输入: { key: "LOC.Key" }
 * 输出: { key: "翻译后的文本" }
 */
export function localizeConfig(config) {
  const localized = {};
  for (const [key, labelKey] of Object.entries(config)) {
    localized[key] = game.i18n.localize(labelKey);
  }
  return localized;
}

/**
 * 构造子武器类型下拉选项：首项为空串（无子类型），其后为指定武器大类分组的枚举值。
 * 存储值即规则书中文名，直接作为显示文本；type 不在 XJZL.weaponSubtypes
 * 分组内（含防具/奇珍等非武器类型）时只返回空项。
 * @param {String} type 武器大类 key，可为空或未知值
 * @returns {Object<String, String>} { 存储值: 显示文本 }
 */
export function getWeaponSubtypeChoices(type) {
  return {
    "": game.i18n.localize("XJZL.Weapon.SubtypeNone"),
    ...Object.fromEntries((XJZL.weaponSubtypes[type] || []).map(value => [value, value]))
  };
}

/**
 * 归一子武器类型：值不属于指定大类分组的枚举时返回空串。
 * 用于表单提交兜底——大类与子类型可能在同一次自动保存中变更，下拉携带的仍是
 * 旧分组的选中值；无分组的大类（含未知 key 与 none）只允许空串。
 * @param {String} type 武器大类 key，可为空或未知值
 * @param {String} subtype 当前子类型值，可为空
 * @returns {String} 合法子类型值或空串
 */
export function normalizeWeaponSubtype(type, subtype) {
  return subtype && XJZL.weaponSubtypes[type]?.includes(subtype) ? subtype : "";
}

/**
 * 构造攻击侧脚本上下文的武器快照（args.weapon）：只读纯数据对象，可序列化，
 * 随攻击卡 flag 保存，供卡片结算阶段（含手动与跨客户端）复用出招时的武器状态。
 * 徒手或无武器时返回 null。字段值域与武器 DataModel 对齐，subtype 为
 * CONFIG.XJZL.weaponSubtypes 中的规则书中文名，空串表示无子类型。
 * @param {Item|null} weapon 已装备武器 Item，可为空
 * @returns {Object|null} { id, name, type, subtype, damage, block, quality } 或 null
 */
export function buildWeaponSnapshot(weapon) {
  if (!weapon?.system) return null;
  return {
    id: weapon.id ?? null,
    name: weapon.name ?? "",
    type: weapon.system.type ?? "",
    subtype: weapon.system.subtype ?? "",
    damage: weapon.system.damage ?? 0,
    block: weapon.system.block ?? 0,
    quality: weapon.system.quality ?? 0
  };
}

/**
 * 向攻击侧阶段上下文注入只读武器快照 args.weapon（契约见 docs/SCRIPT_ENGINE.md）。
 * 必须用不可枚举属性注入：脚本沙盒会展开上下文的可枚举字段作为脚本同名顶层变量，
 * 顶层 `weapon` 会与既有脚本中的 `const weapon` 声明冲突导致编译失败；不可枚举可
 * 避开展开，脚本统一通过 args.weapon 读取。value 不可写，保持快照只读语义。
 * @param {Object} context 攻击侧触发器上下文对象
 * @param {Object|null} snapshot buildWeaponSnapshot 的结果；卡片未携带时传 null
 * @returns {Object} 原上下文对象
 */
export function injectWeaponArg(context, snapshot) {
  Object.defineProperty(context, "weapon", {
    value: snapshot ?? null,
    enumerable: false,
    writable: false,
    configurable: true
  });
  return context;
}

const CAST_ACTION_ALIASES = Object.freeze({
  swift: "swift",
  "简要": "swift",
  "简要动作": "swift",
  "简": "swift",
  minor: "minor",
  "次要": "minor",
  "次要动作": "minor",
  "次": "minor",
  major: "major",
  "主要": "major",
  "主要动作": "major",
  "主": "major",
  charge: "charge",
  "蓄力": "charge",
  "蓄力动作": "charge",
  "蓄": "charge",
  full: "full",
  "全回合": "full",
  "全回合动作": "full",
  "全": "full",
  reaction: "reaction",
  "反应": "reaction",
  "反应动作": "reaction",
  "反": "reaction",
  free: "free",
  "无": "free",
  "不消耗": "free",
  "不消耗动作": "free",
  "免费": "free",
  "自由": "free",
  "自由动作": "free"
});

const CAST_ACTION_PREFIXES = Object.freeze([
  ["简要", "swift"],
  ["次要", "minor"],
  ["主要", "major"],
  ["蓄力", "charge"],
  ["全回合", "full"],
  ["反应", "reaction"],
  ["不消耗", "free"],
  ["免费", "free"],
  ["自由", "free"]
]);

/**
 * 将招式动作文本或枚举 key 归一化为 7 项标准施展动作枚举之一。
 * 支持英文标准 key、中文标准名及常见简称；空值或无法识别（含未解析的等级公式）时返回 fallback。
 * @param {String|null|undefined} value 输入动作文本或枚举 key
 * @param {String|null} [fallback="major"] 无法识别时的回退值
 * @returns {String|null} 标准枚举 key（swift/minor/major/charge/full/reaction/free）或 fallback
 */
export function normalizeCastAction(value, fallback = "major") {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;

  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(XJZL.castActions, lower)) return lower;
  if (Object.hasOwn(CAST_ACTION_ALIASES, trimmed)) return CAST_ACTION_ALIASES[trimmed];

  for (const [prefix, actionKey] of CAST_ACTION_PREFIXES) {
    if (trimmed.startsWith(prefix)) return actionKey;
  }
  return fallback;
}

/**
 * 获取标准施展动作枚举对应的本地化显示文案；未知 key 返回空串。
 * @param {String|null|undefined} actionKey 标准施展动作枚举 key
 * @returns {String} 本地化显示文案或空串
 */
export function getCastActionLabel(actionKey) {
  if (typeof actionKey !== "string") return "";
  const labelKey = XJZL.castActions[actionKey];
  return labelKey ? game.i18n.localize(labelKey) : "";
}

/**
 * 按标准 7 项顺序构造出招配置弹窗的施展动作下拉选项，仅对 defaultActionKey 项追加「（默认）」后缀。
 * @param {String|null|undefined} defaultActionKey 默认动作标准 key（或可归一化文本）
 * @returns {Object<String, String>} { key: label }
 */
export function getCastActionChoices(defaultActionKey) {
  const normalizedDefault = normalizeCastAction(defaultActionKey, null);
  const suffix = game.i18n.localize("XJZL.UI.RollConfig.DefaultSuffix");
  const choices = {};

  for (const [key, labelKey] of Object.entries(XJZL.castActions)) {
    const label = game.i18n.localize(labelKey);
    choices[key] = key === normalizedDefault ? `${label}${suffix}` : label;
  }
  return choices;
}

/**
 * 向脚本上下文注入只读、不可枚举的施展动作属性（args.castAction / args.isReaction / args.isFreeAction）。
 * 必须以 enumerable: false 定义：脚本沙盒会展开上下文可枚举顶层键作为函数参数，
 * 不可枚举可避免与用户脚本中的局部声明（如 const isReaction = ...）发生 SyntaxError 冲突。
 * @param {Object} context 脚本上下文对象
 * @param {String|null|undefined} castAction 实际施展动作枚举或文本；无招式动作来源时传 null
 * @returns {Object} 原上下文对象
 */
export function injectCastActionArgs(context, castAction) {
  const normalized = castAction ? normalizeCastAction(castAction, null) : null;
  const isReaction = normalized === "reaction";
  const isFreeAction = normalized === "free";

  Object.defineProperties(context, {
    castAction: {
      get: () => normalized,
      enumerable: false,
      configurable: true
    },
    isReaction: {
      get: () => isReaction,
      enumerable: false,
      configurable: true
    },
    isFreeAction: {
      get: () => isFreeAction,
      enumerable: false,
      configurable: true
    }
  });
  return context;
}

/**
 * 向脚本上下文注入只读、不可枚举的稳定出招标识 `args.castId`。
 * 与武器 snapshots / 施展动作一致使用 enumerable: false，避免顶层解构与脚本局部变量冲突。
 * @param {Object} context 脚本上下文对象
 * @param {string|null|undefined} castId 贯穿 preAttack → attack → check → preDamage → hit → hit_once 的出招标识
 * @returns {Object} 原上下文对象
 */
export function injectCastIdArg(context, castId) {
  const normalized = typeof castId === "string" && castId.trim() ? castId.trim() : null;
  if (!normalized || !context || typeof context !== "object") return context;
  Object.defineProperty(context, "castId", {
    get: () => normalized,
    enumerable: false,
    configurable: true
  });
  return context;
}

/* -------------------------------------------- */
/*  残疾表系统 (Disability Logic)               */
/* -------------------------------------------- */

/**
 * [内部工具] 查表逻辑
 * @param {Number} rollResult 
 */
export function getDisabilityResult(rollResult) {
  const table = CONFIG.XJZL.disabilityTable; // 确保在 config.mjs 里导出了这个
  if (!table) return "配置缺失";

  const entry = table.find(e => rollResult >= e.min && rollResult <= e.max);
  if (!entry) return "未知结果";

  return game.i18n.localize(`XJZL.Disability.Table.${entry.key}`);
}

/**
 * [系统功能] 投掷残疾表
 * @param {Actor} [actor] - 关联角色
 */
export async function rollDisabilityTable(actor) {
  // 1. 投掷 d100
  const roll = await new Roll("1d100").evaluate();
  const total = roll.total;

  // 2. 查表
  const resultText = getDisabilityResult(total);

  // 3. 渲染卡片内容
  const content = `
  <div class="xjzl-chat-card">
      <header class="card-header" style="border-bottom: 2px solid #8b0000; margin-bottom: 10px;">
          <h3 style="color:#8b0000; font-weight:900;">${game.i18n.localize("XJZL.Disability.Label")}</h3>
      </header>
      <div style="font-size: 1.1em; text-align: center; margin-bottom: 10px;">
          <span style="font-weight:bold; font-size:1.5em; color:#333;">${total}</span>
          <span style="font-size:0.8em; color:#666;">(d100)</span>
      </div>
      <div style="background:rgba(0,0,0,0.05); padding:10px; border-radius:4px; color:#444; line-height:1.5; font-size: 0.9em; text-align: left;">
          ${resultText}
      </div>
  </div>
  `;

  // 4. 发送消息（author 标识发送者）
  const chatData = {
    author: game.user.id,
    speaker: actor ? ChatMessage.getSpeaker({ actor }) : { alias: "命运" },
    flavor: game.i18n.localize("XJZL.Disability.Flavor"),
    content: content,
    // 移除 type/style，让系统自动推断
    // 必须传入 rolls 数组，系统才会触发 3D 骰子和声音
    rolls: [roll]
  };

  ChatMessage.applyMode(chatData, game.settings.get("core", "messageMode"));

  // 移除 game.dice3d.showForRoll(...)，防止双重播放
  await ChatMessage.create(chatData);
}

/**
 * [UI功能] 打开查询弹窗
 */
export async function promptDisabilityQuery() {
  const formId = `disability-query-${foundry.utils.randomID()}`;

  const content = `
  <div style="text-align:center; padding:10px;">
      <p>${game.i18n.localize("XJZL.Disability.QueryHint")}</p>
      <input type="number" id="${formId}" min="1" max="100" autofocus 
             style="width:80px; font-size:2em; text-align:center; border:2px solid var(--xjzl-gold); border-radius:4px;">
      <div id="${formId}-result" style="margin-top:15px; text-align:left; min-height:60px; padding:10px; background:rgba(0,0,0,0.05); border-radius:4px; font-size:0.9em;">
          ...
      </div>
  </div>
  `;

  return foundry.applications.api.DialogV2.prompt({
    window: { title: game.i18n.localize("XJZL.Disability.QueryTitle"), icon: "fas fa-search", width: 400 },
    content: content,
    render: (event) => {
      const input = document.getElementById(formId);
      const output = document.getElementById(`${formId}-result`);
      if (!input || !output) return;

      input.addEventListener("input", (e) => {
        const val = parseInt(e.target.value);
        if (!val || val < 1 || val > 100) {
          output.innerHTML = "...";
          return;
        }
        output.innerHTML = getDisabilityResult(val);
      });
    },
    ok: { label: "关闭", callback: () => { } },
    rejectClose: false
  });
}

/**
 * 获取所有可修正属性的列表 (用于 Actor 自定义修正 和 Item 内功特效)
 * 返回结构: { "分组名": { "key": "Label" }, ... }
 */
export function getModifierChoices() {
  const groups = {};

  // 辅助: 添加到指定分组
  const add = (groupName, key, label) => {
    if (!groups[groupName]) groups[groupName] = {};
    groups[groupName][key] = label;
  };

  // 9. 资源上限 (Resources) 移动到最前面，这个用的多
  const groupRes = game.i18n.localize("XJZL.Resources.Label");
  add(groupRes, "resources.hp.bonus", `${game.i18n.localize("XJZL.Resources.HP")} (Bonus)`);
  add(groupRes, "resources.mp.bonus", `${game.i18n.localize("XJZL.Resources.MP")} (Bonus)`);
  add(groupRes, "resources.alcohol.bonus", `${game.i18n.localize("XJZL.Resources.Alcohol")} (Bonus)`);
  add(groupRes, "resources.satiety.bonus", `${game.i18n.localize("XJZL.Resources.Satiety")} (Bonus)`);

  // 1. 七维属性 (Stats)和自由属性
  const groupStats = game.i18n.localize("XJZL.Stats.Label");
  for (const [k, labelKey] of Object.entries(CONFIG.XJZL.attributes)) {
    add(groupStats, `stats.${k}.mod`, `${game.i18n.localize(labelKey)} (Mod)`);
    // 检定加值修正 (如：力量检定 +2)
    add(groupStats, `stats.${k}.checkMod`, `${game.i18n.localize(labelKey)} (检定 Mod)`);
  }
  add(groupStats, `stats.freePoints.mod`, `自由属性点 (Mod)`);
  add(groupStats, `stats.wuxing.breakLimit`, `悟性 (突破上限)`);

  // 2. 战斗属性 (Combat Base)
  const groupCombat = game.i18n.localize("XJZL.Combat.Label");
  const combatInputs = {
    "speed": "XJZL.Combat.Speed", "dodge": "XJZL.Combat.Dodge",
    "block": "XJZL.Combat.Block", "kanpo": "XJZL.Combat.Kanpo",
    "initiative": "XJZL.Combat.Initiative", "xuzhao": "XJZL.Combat.XuZhao",
    "def_waigong": "XJZL.Combat.DefWaigong", "def_neigong": "XJZL.Combat.DefNeigong",
    "hit_waigong": "XJZL.Combat.HitWaigong", "hit_neigong": "XJZL.Combat.HitNeigong",
    "crit_waigong": "XJZL.Combat.CritWaigong", "crit_neigong": "XJZL.Combat.CritNeigong"
  };
  for (const [k, labelKey] of Object.entries(combatInputs)) {
    add(groupCombat, `combat.${k}`, `${game.i18n.localize(labelKey)} (Base/Mod)`);
  }

  // 3. 兵器造诣 (Weapon Ranks)
  const groupWeaponRank = game.i18n.localize("XJZL.Combat.WeaponRanks");
  for (const [k, labelKey] of Object.entries(CONFIG.XJZL.weaponTypes)) {
    if (k === 'none') continue;
    add(groupWeaponRank, `combat.weaponRanks.${k}.mod`, `${game.i18n.localize(labelKey)} (Mod)`);
  }

  // 4. 伤害加成 (Damages)
  const groupDmg = "伤害加成";
  // 基础类型
  add(groupDmg, "combat.damages.global.mod", "全局伤害 (Mod)");
  add(groupDmg, "combat.damages.weapon.mod", "通用武器伤害 (Mod)");
  // 特定武器类型伤害 (Sword, Blade, etc.)
  // 遍历配置中的武器类型，生成 combat.damages.weaponTypes.sword.mod 等
  for (const [k, labelKey] of Object.entries(CONFIG.XJZL.weaponTypes)) {
    if (k === 'none') continue;
    // labelKey 对应如 "XJZL.Combat.Rank.Sword" (翻译为 "剑")
    // 最终显示为: "剑伤害 (Mod)"
    add(groupDmg, `combat.damages.weaponTypes.${k}.mod`, `${game.i18n.localize(labelKey)}伤害 (Mod)`);
  }
  add(groupDmg, "combat.damages.skill.mod", "招式伤害 (Mod)");
  add(groupDmg, "combat.damages.normal.mod", "普攻伤害 (Mod)");
  add(groupDmg, "combat.damages.neigong.mod", "内功伤害 (Mod)");
  add(groupDmg, "combat.damages.waigong.mod", "外功伤害 (Mod)");
  // 五行类型
  for (const k of ["yang", "yin", "gang", "rou", "taiji"]) {
    add(groupDmg, `combat.damages.${k}.mod`, `${game.i18n.localize("XJZL.Combat.Dmg." + k.charAt(0).toUpperCase() + k.slice(1))} (Mod)`);
  }

  // 5. 抗性修正 (Resistances)
  const groupResist = "抗性修正";
  // 基础类型
  add(groupResist, "combat.resistances.global.mod", "全局抗性 (Mod)");
  add(groupResist, "combat.resistances.skill.mod", "招式抗性 (Mod)");
  // 特殊类型
  for (const k of ["poison", "bleed", "fire", "mental", "liushi", "neigong", "waigong"]) {
    add(groupResist, `combat.resistances.${k}.mod`, `${game.i18n.localize("XJZL.Combat.Res." + k.charAt(0).toUpperCase() + k.slice(1))} (Mod)`);
  }

  // 6. 消耗减少 (Costs) - [这次主要补全的部分]
  const groupCost = "消耗减少"; // game.i18n.localize("XJZL.Combat.ReduceCost")
  add(groupCost, "combat.costs.neili.mod", "内力消耗减少 (Mod)");
  add(groupCost, "combat.costs.rage.mod", "怒气消耗减少 (Mod)");
  add(groupCost, "combat.costs.ultimateRageDiscount.mod", "绝招怒气消耗减少 (至少1)");

  // 6.5 全局检定加成 (Checks)
  const groupChecks = "全局检定加成";
  add(groupChecks, "checks.checkMod", "属性/技能检定 (全局，不含悟性系)");
  add(groupChecks, "checks.artMod", "技艺检定 (全局 Mod)");
  add(groupChecks, "checks.contestMod", "虚招/看破对抗 (全局 Mod)");

  // 7. 技能 (Skills)
  const groupSkills = game.i18n.localize("XJZL.Skills.Label");
  // 确保 CONFIG.XJZL.skills 存在
  if (CONFIG.XJZL.skills) {
    for (const [k, labelKey] of Object.entries(CONFIG.XJZL.skills)) {
      add(groupSkills, `skills.${k}.mod`, `${game.i18n.localize(labelKey)} (Mod)`);
      // 技能检定修正 (用于 Roll D20 + checkMod)
      add(groupSkills, `skills.${k}.checkMod`, `${game.i18n.localize(labelKey)} (检定 Mod)`);
    }
  }

  // 8. 技艺 (Arts)
  const groupArts = game.i18n.localize("XJZL.Arts.Label");
  // 确保 CONFIG.XJZL.arts 存在
  if (CONFIG.XJZL.arts) {
    for (const [k, labelKey] of Object.entries(CONFIG.XJZL.arts)) {
      const label = game.i18n.localize(labelKey);
      add(groupArts, `arts.${k}.mod`, `${label} (等级 Mod)`);
      add(groupArts, `arts.${k}.checkMod`, `${label} (检定 Mod)`);
    }
  }

  return groups;
}

/**
 * 根据本次资源事务提交的实际变化数组，生成中止时的原子增量返还更新对象。
 * 仅对本笔实际发生的负增量（delta < 0）按 { delta: -delta } 返还。
 * @param {Array<{path?: string, delta?: number}>|null|undefined} changes
 * @returns {Record<string, {delta: number}>|null}
 */
export function buildResourceRefundUpdates(changes) {
  if (!Array.isArray(changes) || changes.length === 0) return null;
  const updates = {};
  for (const change of changes) {
    if (change?.path && Number.isFinite(change.delta) && change.delta < 0) {
      updates[change.path] = { delta: -change.delta };
    }
  }
  return Object.keys(updates).length > 0 ? updates : null;
}