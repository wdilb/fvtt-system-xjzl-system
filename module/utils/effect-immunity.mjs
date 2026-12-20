const STATUS_CATEGORIES = new Set(["basic", "powerful", "special", "custom"]);
const STATUS_SUBTYPES = new Set(["duration", "stack"]);
const DURATION_KINDS = new Set(["finite", "combatEnd", "permanent"]);
const RELATIONS = new Set(["self", "ally", "enemy"]);
export const DAMAGE_IMMUNITY_TYPES = Object.freeze(["waigong", "neigong", "bleed", "poison", "mental", "fire", "liushi"]);
const RULE_KINDS = new Set(["exact", "range", "damage", "manual"]);

/** 判断当前用户是否能查看免疫来源文档或其所属文档。 */
export function canViewImmunitySource(source, viewer = globalThis.game?.user) {
  const observer = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2;
  return !!viewer?.isGM || !!source?.testUserPermission?.(viewer, observer)
    || !!source?.parent?.testUserPermission?.(viewer, observer);
}

function stringList(value, allowed = null) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const validItems = value.filter(item => typeof item === "string" && item.trim()).map(item => item.trim());
  const values = [...new Set(validItems)];
  if (!values.length || validItems.length !== value.length
    || (allowed && values.some(item => !allowed.has(item)))) return null;
  return values;
}

function tierList(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const values = [...new Set(value)];
  return values.every(tier => [1, 2, 3].includes(tier)) ? values : null;
}

function addStatusFilters(rule, input) {
  for (const key of ["durations", "relations"]) {
    if (input[key] === undefined) continue;
    const allowed = key === "durations" ? DURATION_KINDS : RELATIONS;
    const values = stringList(input[key], allowed);
    if (!values) return false;
    rule[key] = values;
  }
  return true;
}

/** 将一个 AE 免疫条目校验为严格且不可放大权限的规范结构。 */
export function normalizeImmunityRule(input) {
  if (!input || typeof input !== "object" || !RULE_KINDS.has(input.kind)) return null;
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") return null;
  if (input.enabled === false) {
    const normalized = normalizeImmunityRule({ ...input, enabled: true });
    return normalized ? { ...normalized, enabled: false } : null;
  }
  const rule = { kind: input.kind, enabled: true };

  if (input.kind === "exact") {
    const slugs = stringList(input.slugs);
    if (!slugs) return null;
    rule.slugs = slugs;
    if (input.labels !== undefined) {
      if (!input.labels || typeof input.labels !== "object" || Array.isArray(input.labels)) return null;
      rule.labels = Object.fromEntries(Object.entries(input.labels).filter(([slug, label]) => slugs.includes(slug)
        && typeof label === "string" && label.trim()).map(([slug, label]) => [slug, label.trim()]));
    }
    if (!addStatusFilters(rule, input)) return null;
  } else if (input.kind === "range") {
    const categories = stringList(input.categories, new Set(["basic", "powerful", "custom"]));
    if (!categories) return null;
    rule.categories = categories;
    if (input.subtype !== undefined) {
      if (categories.length !== 1 || categories[0] !== "basic" || !STATUS_SUBTYPES.has(input.subtype)) return null;
      rule.subtype = input.subtype;
    }
    if (input.tiers !== undefined) {
      const tiers = tierList(input.tiers);
      if (!tiers) return null;
      rule.tiers = tiers;
    }
    if (!addStatusFilters(rule, input)) return null;
  } else if (input.kind === "damage") {
    // 表单保存会把单独勾选的内力流失编码为 types:[]，规范化须保持可重复读取。
    const emptyTypesForMpLoss = Array.isArray(input.types) && input.types.length === 0 && input.mpLoss === true;
    const types = input.types === undefined || emptyTypesForMpLoss
      ? [] : stringList(input.types, new Set(["all", ...DAMAGE_IMMUNITY_TYPES]));
    if (input.types !== undefined && !types) return null;
    if (input.mpLoss !== undefined && typeof input.mpLoss !== "boolean") return null;
    if (!types?.length && input.mpLoss !== true) return null;
    rule.types = types?.includes("all") ? [...DAMAGE_IMMUNITY_TYPES] : types;
    rule.mpLoss = input.mpLoss === true;
  } else {
    if (typeof input.key !== "string" || !input.key.trim() || typeof input.name !== "string" || !input.name.trim()) return null;
    rule.key = input.key.trim();
    rule.name = input.name.trim();
    if (input.note !== undefined) {
      if (typeof input.note !== "string") return null;
      rule.note = input.note.trim();
    }
    if (input.consumableType !== undefined) {
      if (typeof input.consumableType !== "string" || !input.consumableType.trim()
        || (globalThis.CONFIG?.XJZL?.consumableTypes && !Object.hasOwn(globalThis.CONFIG.XJZL.consumableTypes, input.consumableType))) return null;
      rule.consumableType = input.consumableType.trim();
    }
    if (input.qualities !== undefined) {
      if (!Array.isArray(input.qualities) || !input.qualities.length
        || input.qualities.some(value => !Number.isInteger(value) || value < 0
          || (globalThis.CONFIG?.XJZL?.qualities && !Object.hasOwn(globalThis.CONFIG.XJZL.qualities, value)))) return null;
      rule.qualities = [...new Set(input.qualities)];
    }
  }
  return rule;
}

/** 校验免疫规则数组；无效项被逐条排除，不会扩大成全免疫。 */
export function normalizeImmunityRules(input) {
  if (!Array.isArray(input)) return [];
  return input.map(normalizeImmunityRule).filter(rule => rule?.enabled !== false && rule);
}

/** 按现存 AE duration 映射期限筛选；无法判断时返回 null 并使有限筛选失败。 */
export function getEffectDurationKind(effect) {
  const duration = effect?.duration ?? effect?._source?.duration ?? {};
  if (duration.combatEnd === true || duration.expiry === "combatEnd") return "combatEnd";
  if (Number.isFinite(duration.value) && duration.value > 0 && typeof duration.units === "string") return "finite";
  if (duration.remaining !== undefined && Number.isFinite(duration.remaining)) return duration.remaining > 0 ? "finite" : null;
  if (!Object.keys(duration).length || duration.expiry === null) return "permanent";
  return null;
}

/** 从明确的来源 Actor 与同场 Token disposition 推导敌我；资料不足时返回 null。 */
export function getEffectSourceRelation(effect, targetActor) {
  const flags = foundry.utils.getProperty(effect, "flags.xjzl-system") ?? {};
  if (RELATIONS.has(flags.sourceRelation)) return flags.sourceRelation;
  const sourceUuid = flags.sourceActorUuid;
  if (!sourceUuid) return null;
  if (sourceUuid === targetActor?.uuid) return "self";
  const sourceDocument = globalThis.fromUuidSync?.(sourceUuid);
  const sourceActor = sourceDocument?.documentName === "Actor" ? sourceDocument : sourceDocument?.actor;
  if (!sourceActor || sourceActor.uuid === targetActor?.uuid) return sourceActor ? "self" : null;
  const targetTokens = targetActor?.getActiveTokens?.(true, true) ?? [];
  const sourceTokens = sourceActor.getActiveTokens?.(true, true) ?? [];
  const targetToken = targetActor?.token ?? (targetTokens.length === 1 ? (targetTokens[0].document ?? targetTokens[0]) : null);
  const sourceToken = sourceTokens.length === 1 ? (sourceTokens[0].document ?? sourceTokens[0]) : null;
  if (!targetToken || !sourceToken || targetToken.parent?.id !== sourceToken.parent?.id) return null;
  const targetDisposition = Number(targetToken.disposition);
  const sourceDisposition = Number(sourceToken.disposition);
  if (![1, -1].includes(targetDisposition) || ![1, -1].includes(sourceDisposition)) return null;
  return targetDisposition === sourceDisposition ? "ally" : "enemy";
}

/** 尽可能将可验证的施加来源快照写入 Actor AE 实例，来源不明时不猜关系。 */
export function captureEffectSourceContext(effectData, targetActor) {
  const origin = effectData?.origin;
  if (typeof origin !== "string" || !origin || typeof globalThis.fromUuidSync !== "function") return effectData;
  const sourceDocument = globalThis.fromUuidSync(origin);
  const sourceActor = sourceDocument?.documentName === "Actor" ? sourceDocument : sourceDocument?.actor;
  if (!sourceActor) return effectData;
  const flags = foundry.utils.getProperty(effectData, "flags.xjzl-system") ?? {};
  flags.sourceActorUuid ??= sourceActor.uuid;
  const relation = getEffectSourceRelation({ flags: { "xjzl-system": flags }, origin }, targetActor);
  if (relation) flags.sourceRelation = relation;
  foundry.utils.setProperty(effectData, "flags.xjzl-system", flags);
  return effectData;
}

/** 依 2B 的 AND/OR 语义判断一条范围规则。 */
export function matchesRangeImmunity(rule, statusInfo, effect, relation = null) {
  if (!rule || rule.kind !== "range" || !statusInfo || statusInfo.category === "special") return false;
  if (!rule.categories.includes(statusInfo.category)) return false;
  if (rule.subtype && statusInfo.subtype !== rule.subtype) return false;
  if (rule.tiers && (!statusInfo.tier || !rule.tiers.includes(statusInfo.tier))) return false;
  if (rule.durations && !rule.durations.includes(getEffectDurationKind(effect))) return false;
  if (rule.relations && !rule.relations.includes(relation)) return false;
  return STATUS_CATEGORIES.has(statusInfo.category);
}
