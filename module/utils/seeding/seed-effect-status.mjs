import {normalizeImmunityRule} from "../effect-immunity.mjs";

function validateImmunityRules(effect) {
  const rules = effect.flags?.["xjzl-system"]?.immunityRules;
  if (rules !== undefined && (!Array.isArray(rules) || rules.some(rule => !normalizeImmunityRule(rule)))) {
    throw new Error(`XJZL | 状态 ${effect.flags?.["xjzl-system"]?.slug ?? effect.name ?? "未命名"} 含无效免疫规则`);
  }
}

function getStatusValues(effect) {
  return Array.isArray(effect.statuses)
    ? effect.statuses
    : effect.statuses instanceof Set
      ? [...effect.statuses]
      : effect.statuses && typeof effect.statuses === "object"
        ? Object.values(effect.statuses)
        : [];
}

function getSystemStatusSlug(effect, systemStatusId = effect.id) {
  const flags = effect.flags?.["xjzl-system"];
  const statusEffects = globalThis.CONFIG?.statusEffects ?? {};
  return getStatusValues(effect).find(slug => statusEffects[slug])
    ?? [effect.id, systemStatusId, flags?.slug].find(slug => slug && statusEffects[slug])
    ?? null;
}

function validateExplicitTier(effect, systemStatusId = effect.id) {
  const flags = effect.flags?.["xjzl-system"];
  if (!flags || !["basic", "powerful", "special", "custom"].includes(flags.statusCategory)
    || getSystemStatusSlug(effect, systemStatusId) || flags.tier == null) return;
  if (![1, 2, 3].includes(flags.tier)) {
    throw new Error(`XJZL | 状态 ${flags.slug ?? effect.name ?? "未命名"} 的品级无效：${flags.tier}`);
  }
}

/** 在播种器解锁或清理合集前校验 AE 免疫规则与显式品级。 */
export function validateSeedEffectStatusData(items) {
  for (const item of items ?? []) {
    for (const effect of item.effects ?? []) {
      validateImmunityRules(effect);
      validateExplicitTier(effect);
    }
  }
}

/**
 * 为非系统规则状态填入来源物品品级；系统状态始终保留 CONFIG 中的固定资料。
 * 返回新对象，避免合集生成过程改写源 JSON。
 * @param {object} effectData - AE 源模板。
 * @param {number|null} itemTier - 武学最终品级或内功品级。
 * @param {string} systemStatusId - 转换 AE 前保留的系统状态 ID。
 * @returns {object} 可用于合集生成的独立 AE 数据。
 */
export function applySeedEffectTier(effectData, itemTier, systemStatusId = effectData.id) {
  const result = foundry.utils.deepClone
    ? foundry.utils.deepClone(effectData)
    : structuredClone(effectData);
  validateImmunityRules(result);
  const systemSlug = getSystemStatusSlug(result, systemStatusId);
  if (systemSlug) {
    const statuses = getStatusValues(result);
    if (!statuses.includes(systemSlug)) result.statuses = [...statuses, systemSlug];
    return result;
  }

  const flags = result.flags?.["xjzl-system"];
  if (!flags || !["basic", "powerful", "special", "custom"].includes(flags.statusCategory)) return result;

  validateExplicitTier(result, systemStatusId);
  if (flags.statusCategory !== "special" && flags.tier == null && [1, 2, 3].includes(itemTier)) flags.tier = itemTier;
  return result;
}
