import { SCRIPT_TRIGGERS } from "../data/common.mjs";

// 只有这些阶段代表角色正在施展招式；回合与受击脚本即使归属于某招式，也不能冒充“出招来源”。
const MOVE_ACTION_RESOURCE_TRIGGERS = new Set([
  SCRIPT_TRIGGERS.PRE_ATTACK,
  SCRIPT_TRIGGERS.ATTACK,
  SCRIPT_TRIGGERS.CHECK,
  SCRIPT_TRIGGERS.PRE_DAMAGE,
  SCRIPT_TRIGGERS.HIT,
  SCRIPT_TRIGGERS.HIT_ONCE
]);

/** 在注入后台招式前捕获主动动作，避免把被动来源误判为出招。 */
export function captureActionContext(trigger, context) {
  return MOVE_ACTION_RESOURCE_TRIGGERS.has(trigger) && context?.move
    ? { item: context.item instanceof Item ? context.item : null, move: context.move, source: "move" }
    : null;
}

/** 兼容 AE 同时作为 thisItem 和 thisEffect；招式脚本回退到所属武学。 */
export function resolveScriptSource(source, item) {
  if (source instanceof Item) return { thisItem: source, thisEffect: null };
  if (source instanceof ActiveEffect) return { thisItem: source, thisEffect: source };
  return { thisItem: item instanceof Item ? item : null, thisEffect: null };
}

/**
 * 攻击侧数值修正资格：仅 attack/preDamage 且本次动作明确传入 allowDamageModifiers === false 时锁定。
 * 在阶段开始时求值一次并以布尔值固定，脚本改写只读标志不能解除核心限制；
 * 缺少招式信息的旧调用不传该参数，保持原行为（允许修正），不默认禁止。
 */
export function isExternalDamageInputLocked(trigger, args) {
  return (trigger === SCRIPT_TRIGGERS.ATTACK || trigger === SCRIPT_TRIGGERS.PRE_DAMAGE)
    && args?.allowDamageModifiers === false;
}

/**
 * 外部脚本运行前快照受保护的攻击侧输入。
 * preAttack 是声明点：只保护 allowDamageModifiers，外部来源（AE/背景注入）的改写——
 * 包括把声明改回 true——在脚本结束后还原，核心最终只接纳本招式自身脚本的声明。
 * attack/preDamage 锁定后保护面板值与数值/倍率开关：自身与外部脚本按“执行前保存的
 * 原始动作招式引用”区分（entry.source 即原始动作招式的是本招式自身脚本）：本招式的
 * 基础生成、数量计算、资源换算、条件倍率照常保留；外部来源对加伤、降伤与倍率开关的
 * 修改才在脚本结束后还原。
 * 不扫描脚本文本、不按显示名称或临时注入的 args.move 判断。
 */
export function captureExternalDamageInput(sandbox, actionMove, entry) {
  // 本招式自身脚本的改写照常保留：声明与基础公式都归属原始动作。
  if (entry.source === actionMove) return null;
  if (sandbox.trigger === SCRIPT_TRIGGERS.PRE_ATTACK) {
    return { declaration: sandbox.args?.allowDamageModifiers };
  }
  if (!isExternalDamageInputLocked(sandbox.trigger, sandbox.args)) return null;
  return {
    panelDamage: sandbox.args?.flags?.damageResult?.damage,
    configAmount: sandbox.args?.config?.amount,
    configApplyCritDamage: sandbox.args?.config?.applyCritDamage
  };
}

/** 脚本结束后立即还原无资格的修改，保证下一段脚本读取声明、伤害或创建请求前数值已复原。 */
export function restoreExternalDamageInput(sandbox, snapshot) {
  if (!snapshot) return;
  // hasOwnProperty 而非 !== undefined：声明字段即使缺省为 undefined 也要还原外部写入。
  if (Object.prototype.hasOwnProperty.call(snapshot, "declaration") && sandbox.args) {
    sandbox.args.allowDamageModifiers = snapshot.declaration;
  }
  if (snapshot.panelDamage !== undefined && sandbox.args?.flags?.damageResult) {
    sandbox.args.flags.damageResult.damage = snapshot.panelDamage;
  }
  if (snapshot.configAmount !== undefined && sandbox.args?.config) {
    sandbox.args.config.amount = snapshot.configAmount;
  }
  if (snapshot.configApplyCritDamage !== undefined && sandbox.args?.config) {
    sandbox.args.config.applyCritDamage = snapshot.configApplyCritDamage;
  }
}

// 将构造器缓存在模块作用域，避免每次 runScripts 重复创建
export const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;
const SCRIPT_FUNCTION_CACHE_LIMIT = 256;
const SCRIPT_FUNCTION_CACHE = new Map();

/**
 * 缓存已编译脚本并限制容量；仅在真正执行脚本时调用，不影响无脚本快速路径。
 * @param {Function} constructor - Function 或 AsyncFunction 构造器。
 * @param {string[]} paramNames - 本次沙盒的参数名及顺序。
 * @param {string} script - 脚本源码。
 * @returns {Function} 可复用的已编译函数。
 */
export function getCompiledScript(constructor, paramNames, script) {
  const cacheKey = JSON.stringify([constructor === AsyncFunction ? "async" : "sync", paramNames, script]);
  const cached = SCRIPT_FUNCTION_CACHE.get(cacheKey);
  if (cached) {
    SCRIPT_FUNCTION_CACHE.delete(cacheKey);
    SCRIPT_FUNCTION_CACHE.set(cacheKey, cached);
    return cached;
  }

  const compiled = new constructor(...paramNames, script);
  SCRIPT_FUNCTION_CACHE.set(cacheKey, compiled);
  if (SCRIPT_FUNCTION_CACHE.size > SCRIPT_FUNCTION_CACHE_LIMIT) {
    SCRIPT_FUNCTION_CACHE.delete(SCRIPT_FUNCTION_CACHE.keys().next().value);
  }
  return compiled;
}
