/**
 * 角色计数器纯工具函数：常量、身份编码、校验、序列化、来源快照与补丁构造。
 * 本模块不依赖 UI 或网络，供管理器、测试及后续界面层共用。
 */

/** 支持的计数器值类型 */
export const COUNTER_TYPES = Object.freeze([
  "number",
  "boolean",
  "string",
  "select",
  "array",
  "object"
]);

/** 支持的作用域 */
export const COUNTER_SCOPES = Object.freeze(["actor", "item", "effect"]);

/** 支持的自动重置周期（仅五个稳定周期；每日均按 manual 处理） */
export const COUNTER_RESETS = Object.freeze([
  "manual",
  "turnStart",
  "turnEnd",
  "combatStart",
  "combatEnd"
]);

/** 支持的展示模式：仅面板、始终置顶、有值时显示 */
export const COUNTER_DISPLAYS = Object.freeze(["panel", "pinned", "nonzero"]);

/** 玩家/脚本允许通过 configure 修改的配置字段；key/type/scope/scopeId/castId/custom 创建后不可变 */
export const EDITABLE_CONFIG_FIELDS = Object.freeze([
  "name",
  "description",
  "initial",
  "min",
  "max",
  "reset",
  "display",
  "choices",
  "itemType",
  "fieldLabels",
  "source"
]);

/** 创建后禁止改写的身份字段 */
export const IMMUTABLE_IDENTITY_FIELDS = Object.freeze([
  "id",
  "key",
  "type",
  "scope",
  "scopeId",
  "castId",
  "custom"
]);

/** 默认来源图标（无来源或来源缺失图标时回退） */
export const DEFAULT_COUNTER_ICON = "icons/svg/dice-target.svg";

/**
 * 非链接合成 Token 删除继承自基础 Actor 的计数器时写入的墓碑字符串。
 * 普通角色与 Token 自有临时记录仍使用 ForcedDeletion，避免产生多余墓碑。
 */
export const COUNTER_DELETED_TOMBSTONE = "{\"_deleted\":true}";

/** 原型污染防护禁用键名 */
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 简单安全单段标识符（不含点号、运算符前缀及特殊字符） */
const SIMPLE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** 存储 ID 白名单（严格单段安全字符） */
const STORAGE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

/** 判断是否为普通对象（排除 null、数组、Date、RegExp 及 Document 等类实例） */
export function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 校验对象键是否安全（防原型污染与空字符） */
export function assertSafeObjectKey(key, label = "键名") {
  if (typeof key !== "string" || key.length === 0) {
    throw new TypeError(`XJZL | 计数器${label}必须是非空字符串`);
  }
  if (key.includes("\0")) {
    throw new TypeError(`XJZL | 计数器${label}包含非法空字符`);
  }
  if (FORBIDDEN_KEYS.has(key)) {
    throw new TypeError(`XJZL | 计数器${label}禁止使用危险名称: ${key}`);
  }
  return key;
}

/** 校验业务 key（允许中文与常见标点，拒绝空串、空字符及原型污染键） */
export function validateBusinessKey(key) {
  if (typeof key !== "string") {
    throw new TypeError("XJZL | 计数器 key 必须是字符串");
  }
  const trimmed = key.trim();
  if (!trimmed) {
    throw new TypeError("XJZL | 计数器 key 不能为空");
  }
  if (trimmed.includes("\0")) {
    throw new TypeError("XJZL | 计数器 key 包含非法空字符");
  }
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw new TypeError(`XJZL | 计数器 key 禁止使用危险名称: ${trimmed}`);
  }
  if (trimmed.startsWith("-=") || trimmed.startsWith("==")) {
    throw new TypeError(`XJZL | 计数器 key 禁止以更新操作符开头: ${trimmed}`);
  }
  return trimmed;
}

/** 校验存储键 ID（严格安全单段） */
export function validateStorageId(id) {
  if (typeof id !== "string" || !STORAGE_ID_PATTERN.test(id) || FORBIDDEN_KEYS.has(id)) {
    throw new TypeError(`XJZL | 非法的计数器存储 ID: ${String(id)}`);
  }
  return id;
}

/** 校验可选作用域实例 ID */
export function validateScopeId(scopeId, scope) {
  if (scope === "actor") return undefined;
  if (typeof scopeId !== "string") {
    throw new TypeError(`XJZL | scope="${scope}" 必须提供有效的实例 ID`);
  }
  const trimmed = scopeId.trim();
  if (!trimmed || trimmed.includes("\0") || FORBIDDEN_KEYS.has(trimmed)) {
    throw new TypeError(`XJZL | 非法的 ${scope} 实例 ID: ${String(scopeId)}`);
  }
  return trimmed;
}

/**
 * 校验并生成 AE 实例的稳定作用域标识。
 * 优先使用完整 AE UUID，以区分 Actor 直属 AE 与不同物品下同 ID 的子 AE；
 * 无 UUID 时若父级是 Item，则组合父物品 ID 与 AE ID。
 * @param {ActiveEffect} effect AE 文档
 * @returns {string} 稳定作用域标识
 */
export function getEffectScopeKey(effect) {
  if (typeof effect?.uuid === "string" && effect.uuid.trim()) {
    return validateScopeId(effect.uuid.trim(), "effect");
  }
  const id = typeof effect?.id === "string" ? effect.id.trim() : "";
  if (!id) throw new TypeError("XJZL | AE 实例缺少有效的 id 或 uuid");
  const parent = effect?.parent;
  if (parent?.documentName === "Item" && typeof parent.id === "string" && parent.id.trim()) {
    return validateScopeId(`item:${parent.id.trim()}:effect:${id}`, "effect");
  }
  return validateScopeId(id, "effect");
}

/** 校验可选出招标识 castId */
export function validateCastId(castId) {
  if (castId === undefined || castId === null || castId === "") return undefined;
  if (typeof castId !== "string") {
    throw new TypeError("XJZL | 计数器 castId 必须是字符串");
  }
  const trimmed = castId.trim();
  if (!trimmed || trimmed.includes("\0") || FORBIDDEN_KEYS.has(trimmed)) {
    throw new TypeError(`XJZL | 非法的计数器 castId: ${castId}`);
  }
  return trimmed;
}

/**
 * 确定性 53 位字符串哈希，用于生成无冲突、单段安全的存储键后缀。
 * @param {string} input
 * @returns {string} 14 位十六进制字符串
 */
function hashString(input) {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/**
 * 计算计数器记录的安全单段存储键。
 * - actor 共享且无 castId、key 满足简单 ASCII 标识符时使用 `a_<key>`，便于调试核对。
 * - 其他自动化定位（item/effect/castId/含中文或特殊字符 key）使用 `h_<hash>`，绝不与 `a_` 或 `c_` 冲突。
 * - 自定义记录使用 `c_<randomID>`，允许中文重名且不覆盖自动化键。
 * @param {object} identity
 * @returns {string} 安全单段存储 ID
 */
export function buildStorageId({ scope = "actor", scopeId, key, castId, custom = false, customId } = {}) {
  if (custom) {
    const suffix = typeof customId === "string" && SIMPLE_ID_PATTERN.test(customId)
      ? customId
      : (globalThis.foundry?.utils?.randomID?.() || Math.random().toString(36).slice(2, 18));
    return `c_${suffix}`;
  }
  const normalizedKey = validateBusinessKey(key);
  const normalizedCastId = validateCastId(castId);
  const normalizedScopeId = validateScopeId(scopeId, scope);
  if (scope === "actor" && !normalizedCastId && SIMPLE_ID_PATTERN.test(normalizedKey)) {
    return `a_${normalizedKey}`;
  }
  const tuple = JSON.stringify([scope, normalizedScopeId || "", normalizedKey, normalizedCastId || ""]);
  return `h_${hashString(tuple)}`;
}

/**
 * 递归校验并深复制 JSON 值；拒绝函数、Symbol、BigInt、NaN/Infinity、循环引用及原型污染键。
 * @param {*} value 待校验值
 * @param {string} [path="value"] 报错定位路径
 * @param {WeakSet<object>} [seen] 循环引用检测集合
 * @returns {*} 全新深复制值
 */
export function sanitizeJsonValue(value, path = "value", seen = new WeakSet()) {
  if (value === null) return null;
  const type = typeof value;
  if (type === "boolean" || type === "string") return value;
  if (type === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`XJZL | 计数器 ${path} 必须是有限数值`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (type === "undefined" || type === "function" || type === "symbol" || type === "bigint") {
    throw new TypeError(`XJZL | 计数器 ${path} 包含不可序列化的值 (${type})`);
  }
  if (seen.has(value)) {
    throw new TypeError(`XJZL | 计数器 ${path} 包含循环引用`);
  }
  if (Array.isArray(value)) {
    seen.add(value);
    try {
      return value.map((item, idx) => sanitizeJsonValue(item, `${path}[${idx}]`, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainObject(value)) {
    throw new TypeError(`XJZL | 计数器 ${path} 仅支持 JSON 基础值、数组和普通对象`);
  }
  seen.add(value);
  try {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      assertSafeObjectKey(k, `字段 ${path}`);
      if (v === undefined) continue;
      out[k] = sanitizeJsonValue(v, `${path}.${k}`, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** 深复制计数器记录或普通 JSON 值 */
export function cloneCounterValue(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (typeof globalThis.foundry?.utils?.deepClone === "function") {
    return globalThis.foundry.utils.deepClone(value);
  }
  return structuredClone(value);
}

/** 递归比较两个 JSON 值是否深度相等 */
export function deepEqualJson(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqualJson(a[key], b[key])) return false;
  }
  return true;
}

/** 清理对象顶层值为 undefined 的可选字段 */
export function stripUndefinedFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    assertSafeObjectKey(k, "记录字段");
    out[k] = v;
  }
  return out;
}

/** 按类型返回默认初始值 */
export function defaultInitialForType(type) {
  switch (type) {
    case "number": return 0;
    case "boolean": return false;
    case "string": return "";
    case "select": return null;
    case "array": return [];
    case "object": return {};
    default: throw new TypeError(`XJZL | 不支持的计数器类型: ${String(type)}`);
  }
}

/** 校验并规范化 choices 映射（实际值 → 中文标签） */
export function normalizeChoices(choices) {
  if (!isPlainObject(choices)) {
    throw new TypeError("XJZL | 计数器 choices 必须是实际值到显示标签的普通对象");
  }
  const out = {};
  const entries = Object.entries(choices);
  if (entries.length === 0) {
    throw new TypeError("XJZL | 计数器 choices 不能为空");
  }
  for (const [k, label] of entries) {
    assertSafeObjectKey(k, "选项键");
    if (typeof label !== "string" || !label.trim()) {
      throw new TypeError(`XJZL | 计数器选项「${k}」的显示标签必须是非空字符串`);
    }
    out[k] = label.trim();
  }
  return out;
}

/** 校验并规范化 fieldLabels（嵌套字段键 → 中文标签） */
export function normalizeFieldLabels(fieldLabels) {
  if (fieldLabels === undefined) return undefined;
  if (!isPlainObject(fieldLabels)) {
    throw new TypeError("XJZL | 计数器 fieldLabels 必须是普通对象");
  }
  const out = {};
  for (const [k, label] of Object.entries(fieldLabels)) {
    assertSafeObjectKey(k, "嵌套字段标签键");
    if (typeof label !== "string" || !label.trim()) {
      throw new TypeError(`XJZL | 计数器嵌套字段「${k}」的标签必须是非空字符串`);
    }
    out[k] = label.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 推断计数器类型。
 * 显式 options.type 优先；其次根据 options.choices 推断为 select；最后按值类型推断。
 */
export function inferCounterType(value, options = {}) {
  if (options.type !== undefined) {
    if (!COUNTER_TYPES.includes(options.type)) {
      throw new TypeError(`XJZL | 不支持的计数器类型: ${String(options.type)}`);
    }
    return options.type;
  }
  if (options.choices !== undefined && options.choices !== null) {
    return "select";
  }
  if (value === undefined) {
    return "number";
  }
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") return "string";
  if (Array.isArray(value)) return "array";
  if (isPlainObject(value)) return "object";
  throw new TypeError("XJZL | 无法根据当前值推断计数器类型，请显式指定 type");
}

/** 校验并规范化数值边界（默认无上下限） */
export function normalizeBounds({ min, max } = {}) {
  let normMin;
  let normMax;
  if (min !== undefined && min !== null) {
    if (typeof min !== "number" || !Number.isFinite(min)) {
      throw new TypeError("XJZL | 计数器 min 必须是有限数值");
    }
    normMin = Object.is(min, -0) ? 0 : min;
  }
  if (max !== undefined && max !== null) {
    if (typeof max !== "number" || !Number.isFinite(max)) {
      throw new TypeError("XJZL | 计数器 max 必须是有限数值");
    }
    normMax = Object.is(max, -0) ? 0 : max;
  }
  if (normMin !== undefined && normMax !== undefined && normMin > normMax) {
    throw new RangeError(`XJZL | 计数器下限 (${normMin}) 不能大于上限 (${normMax})`);
  }
  return { min: normMin, max: normMax };
}

/** 按声明边界截断数值；若结果仍溢出为 Infinity/-Infinity 或 NaN，则抛错并保留原值 */
export function clampCounterNumber(value, { min, max } = {}) {
  let next = Object.is(value, -0) ? 0 : value;
  if (typeof min === "number" && Number.isFinite(min) && next < min) next = min;
  if (typeof max === "number" && Number.isFinite(max) && next > max) next = max;
  if (!Number.isFinite(next)) {
    throw new RangeError("XJZL | 计数器数值运算溢出，结果必须是有限数值");
  }
  return Object.is(next, -0) ? 0 : next;
}

/** 校验值与计数器类型、选项及边界的兼容性，并返回可持久化副本 */
export function validateAndNormalizeValue(type, value, config = {}, { clamp = true } = {}) {
  switch (type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new TypeError("XJZL | 数值型计数器值必须是有限数值");
      }
      return clamp ? clampCounterNumber(value, config) : (Object.is(value, -0) ? 0 : value);
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        throw new TypeError("XJZL | 布尔型计数器值必须是 true 或 false");
      }
      return value;
    }
    case "string": {
      if (typeof value !== "string") {
        throw new TypeError("XJZL | 文本型计数器值必须是字符串");
      }
      return value;
    }
    case "select": {
      const choices = config.choices;
      if (!isPlainObject(choices) || Object.keys(choices).length === 0) {
        throw new TypeError("XJZL | 选项型计数器缺少有效的 choices 定义");
      }
      if (value === null || value === undefined) return null;
      if (typeof value !== "string" && typeof value !== "number") {
        throw new TypeError("XJZL | 选项型计数器值必须是选项键、数字或 null");
      }
      if (value === "" && !Object.hasOwn(choices, "")) return null;
      const key = String(value);
      if (!Object.hasOwn(choices, key)) {
        throw new RangeError(`XJZL | 选项值「${key}」不在允许的 choices 中`);
      }
      return typeof value === "number" ? value : key;
    }
    case "array": {
      if (!Array.isArray(value)) {
        throw new TypeError("XJZL | 数组型计数器值必须是数组");
      }
      const cloned = sanitizeJsonValue(value, "value");
      if (config.itemType) {
        for (let i = 0; i < cloned.length; i += 1) {
          validateArrayItemType(config.itemType, cloned[i], i);
        }
      }
      return cloned;
    }
    case "object": {
      if (!isPlainObject(value)) {
        throw new TypeError("XJZL | 对象型计数器值必须是普通对象");
      }
      return sanitizeJsonValue(value, "value");
    }
    default:
      throw new TypeError(`XJZL | 不支持的计数器类型: ${String(type)}`);
  }
}

function validateArrayItemType(itemType, item, index) {
  const actual = Array.isArray(item) ? "array" : (item === null ? "null" : typeof item);
  if (itemType === "object") {
    if (!isPlainObject(item)) {
      throw new TypeError(`XJZL | 数组元素 [${index}] 必须是普通对象`);
    }
    return;
  }
  if (actual !== itemType) {
    throw new TypeError(`XJZL | 数组元素 [${index}] 类型应为 ${itemType}，实际为 ${actual}`);
  }
}

/** 校验重置周期 */
export function normalizeReset(reset) {
  if (reset === undefined) return "manual";
  if (!COUNTER_RESETS.includes(reset)) {
    throw new TypeError(`XJZL | 不支持的计数器重置周期: ${String(reset)}`);
  }
  return reset;
}

/** 校验展示模式 */
export function normalizeDisplay(display) {
  if (display === undefined) return "panel";
  if (!COUNTER_DISPLAYS.includes(display)) {
    throw new TypeError(`XJZL | 不支持的计数器展示模式: ${String(display)}`);
  }
  return display;
}

/** 校验可选来源快照对象 */
export function normalizeSourceSnapshot(source) {
  if (source === undefined || source === null) return undefined;
  if (typeof source === "string") {
    const name = source.trim();
    return name ? { name, img: DEFAULT_COUNTER_ICON } : undefined;
  }
  if (!isPlainObject(source)) return undefined;
  const out = {};
  if (typeof source.name === "string" && source.name.trim()) out.name = source.name.trim();
  if (typeof source.img === "string" && source.img.trim()) out.img = source.img.trim();
  if (typeof source.uuid === "string" && source.uuid.trim()) out.uuid = source.uuid.trim();
  if (typeof source.moveId === "string" && source.moveId.trim()) out.moveId = source.moveId.trim();
  if (typeof source.kind === "string" && ["move", "item", "effect"].includes(source.kind)) out.kind = source.kind;
  if (!out.name && !out.uuid && !out.img) return undefined;
  if (!out.img) out.img = DEFAULT_COUNTER_ICON;
  return out;
}

/**
 * 从当前执行脚本条目解析来源快照。
 * 严格取当前条目自身来源（招式 → 所属武学 → 物品/AE/消耗品 → 通用图标），
 * 避免武器/AE 被其他招式触发时误用当前攻击招式名。
 * @param {Item|ActiveEffect|null} source 当前脚本条目 source
 * @param {object|null} [contextData] 若为武学招式脚本，传入对应 move 对象
 * @param {string|object|null} [overrideSource] 显式指定共同来源名称或对象
 * @returns {object|undefined} 规范化来源快照
 */
export function resolveCounterSource(source, contextData = null, overrideSource = undefined) {
  let derived;
  if (source) {
    const isEffect = source.documentName === "ActiveEffect"
      || (typeof globalThis.ActiveEffect === "function" && source instanceof globalThis.ActiveEffect);
    const isItem = source.documentName === "Item"
      || (typeof globalThis.Item === "function" && source instanceof globalThis.Item);
    if (contextData && typeof contextData === "object") {
      derived = {
        name: (typeof contextData.name === "string" && contextData.name.trim())
          ? contextData.name.trim()
          : (source.name || ""),
        img: (typeof contextData.img === "string" && contextData.img.trim())
          ? contextData.img.trim()
          : (source.img || DEFAULT_COUNTER_ICON),
        uuid: typeof source.uuid === "string" && source.uuid ? source.uuid : undefined,
        moveId: typeof contextData.id === "string" && contextData.id ? contextData.id : undefined,
        kind: "move"
      };
    } else if (isEffect) {
      derived = {
        name: source.name || "",
        img: source.img || source.icon || DEFAULT_COUNTER_ICON,
        uuid: typeof source.uuid === "string" && source.uuid ? source.uuid : undefined,
        kind: "effect"
      };
    } else if (isItem) {
      derived = {
        name: source.name || "",
        img: source.img || DEFAULT_COUNTER_ICON,
        uuid: typeof source.uuid === "string" && source.uuid ? source.uuid : undefined,
        kind: "item"
      };
    } else if (typeof source.name === "string" || typeof source.img === "string") {
      derived = {
        name: source.name || "",
        img: source.img || DEFAULT_COUNTER_ICON,
        uuid: typeof source.uuid === "string" && source.uuid ? source.uuid : undefined
      };
    }
  }

  if (overrideSource !== undefined) {
    const explicit = normalizeSourceSnapshot(overrideSource);
    if (typeof overrideSource === "string" && explicit) {
      return normalizeSourceSnapshot({
        ...(derived || {}),
        name: explicit.name,
        img: derived?.img || explicit.img
      });
    }
    if (explicit) {
      return normalizeSourceSnapshot({
        ...(derived || {}),
        ...explicit,
        img: explicit.img || derived?.img || DEFAULT_COUNTER_ICON
      });
    }
    return undefined;
  }
  return normalizeSourceSnapshot(derived);
}

/**
 * 构造首次创建的完整计数器记录。
 * 可选字段无值时省略，确保存储结构精简且符合文档契约。
 */
export function buildInitialCounterRecord({
  key,
  scope = "actor",
  scopeId,
  castId,
  custom = false,
  name,
  type,
  value,
  initial,
  min,
  max,
  reset,
  display,
  description,
  choices,
  itemType,
  fieldLabels,
  source
}) {
  if (!COUNTER_SCOPES.includes(scope)) {
    throw new TypeError(`XJZL | 不支持的计数器作用域: ${String(scope)}`);
  }
  const normalizedKey = validateBusinessKey(key);
  const normalizedScopeId = validateScopeId(scopeId, scope);
  const normalizedCastId = validateCastId(castId);

  const normChoices = choices !== undefined && choices !== null ? normalizeChoices(choices) : undefined;
  const resolvedType = inferCounterType(value !== undefined ? value : initial, { type, choices: normChoices });
  if (resolvedType === "select" && !normChoices) {
    throw new TypeError("XJZL | 选项型计数器必须提供 choices 映射");
  }
  const bounds = resolvedType === "number" ? normalizeBounds({ min, max }) : { min: undefined, max: undefined };
  if (resolvedType === "array" && itemType !== undefined) {
    const allowedItemTypes = ["number", "boolean", "string", "object", "array"];
    if (!allowedItemTypes.includes(itemType)) {
      throw new TypeError(`XJZL | 不支持的数组元素类型: ${String(itemType)}`);
    }
  }
  const normFieldLabels = normalizeFieldLabels(fieldLabels);
  const normReset = normalizeReset(reset);
  const normDisplay = normalizeDisplay(display);
  const normSource = normalizeSourceSnapshot(source);

  const config = {
    choices: normChoices,
    min: bounds.min,
    max: bounds.max,
    itemType: resolvedType === "array" ? itemType : undefined
  };

  const rawInitial = initial !== undefined ? initial : defaultInitialForType(resolvedType);
  const normInitial = validateAndNormalizeValue(resolvedType, rawInitial, config, { clamp: resolvedType === "number" });
  const rawValue = value !== undefined ? value : normInitial;
  const normValue = validateAndNormalizeValue(resolvedType, rawValue, config, { clamp: resolvedType === "number" });

  const trimmedName = typeof name === "string" ? name.trim() : "";
  const trimmedDesc = typeof description === "string" ? description.trim() : "";

  return stripUndefinedFields({
    key: normalizedKey,
    scope,
    scopeId: normalizedScopeId,
    castId: normalizedCastId,
    custom: Boolean(custom),
    name: trimmedName || normalizedKey,
    type: resolvedType,
    value: cloneCounterValue(normValue),
    initial: cloneCounterValue(normInitial),
    min: bounds.min,
    max: bounds.max,
    reset: normReset,
    display: normDisplay,
    description: trimmedDesc || undefined,
    choices: normChoices,
    itemType: resolvedType === "array" ? itemType : undefined,
    fieldLabels: normFieldLabels,
    source: normSource
  });
}

/**
 * 在现有记录上应用可编辑配置补丁，记录被覆盖字段的原始默认值用于恢复。
 * 拒绝修改身份字段（key/type/scope/scopeId/castId/custom）。
 * @param {object} existing 现有记录副本
 * @param {object} patch 配置补丁
 * @returns {object} 更新后的记录
 */
export function applyConfigPatch(existing, patch) {
  if (!isPlainObject(patch)) {
    throw new TypeError("XJZL | configure 补丁必须是普通对象");
  }
  for (const field of IMMUTABLE_IDENTITY_FIELDS) {
    if (Object.hasOwn(patch, field) && !deepEqualJson(patch[field], existing[field])) {
      throw new TypeError(`XJZL | 不允许修改计数器的不可变字段: ${field}`);
    }
  }
  const unknownKeys = Object.keys(patch).filter(
    k => !EDITABLE_CONFIG_FIELDS.includes(k) && !IMMUTABLE_IDENTITY_FIELDS.includes(k)
  );
  if (unknownKeys.length > 0) {
    throw new TypeError(`XJZL | 不支持的计数器配置字段: ${unknownKeys.join(", ")}`);
  }

  const next = cloneCounterValue(existing);
  const defaults = isPlainObject(next.defaults) ? cloneCounterValue(next.defaults) : {};

  const recordDefault = (field) => {
    if (Object.hasOwn(defaults, field)) return;
    defaults[field] = Object.hasOwn(existing, field) ? cloneCounterValue(existing[field]) : null;
  };
  const cleanupDefaultIfRestored = (field) => {
    if (!Object.hasOwn(defaults, field)) return;
    const orig = defaults[field];
    const curr = Object.hasOwn(next, field) ? next[field] : null;
    if (deepEqualJson(orig, curr)) delete defaults[field];
  };

  if (Object.hasOwn(patch, "name")) {
    const trimmed = typeof patch.name === "string" ? patch.name.trim() : "";
    if (!trimmed) throw new TypeError("XJZL | 计数器名称不能为空");
    if (trimmed !== existing.name) {
      recordDefault("name");
      next.name = trimmed;
      cleanupDefaultIfRestored("name");
    }
  }

  if (Object.hasOwn(patch, "description")) {
    const desc = patch.description === null || patch.description === undefined
      ? ""
      : (typeof patch.description === "string" ? patch.description.trim() : (() => {
        throw new TypeError("XJZL | 计数器说明必须是字符串或 null");
      })());
    const normDesc = desc || undefined;
    if (normDesc !== existing.description) {
      recordDefault("description");
      if (normDesc === undefined) delete next.description;
      else next.description = normDesc;
      cleanupDefaultIfRestored("description");
    }
  }

  if (Object.hasOwn(patch, "reset")) {
    const normReset = normalizeReset(patch.reset);
    if (normReset !== existing.reset) {
      recordDefault("reset");
      next.reset = normReset;
      cleanupDefaultIfRestored("reset");
    }
  }

  if (Object.hasOwn(patch, "display")) {
    const normDisplay = normalizeDisplay(patch.display);
    if (normDisplay !== existing.display) {
      recordDefault("display");
      next.display = normDisplay;
      cleanupDefaultIfRestored("display");
    }
  }

  if (Object.hasOwn(patch, "source")) {
    const normSource = normalizeSourceSnapshot(patch.source);
    if (!deepEqualJson(normSource, existing.source)) {
      recordDefault("source");
      if (normSource === undefined) delete next.source;
      else next.source = normSource;
      cleanupDefaultIfRestored("source");
    }
  }

  if (Object.hasOwn(patch, "fieldLabels")) {
    const normLabels = (patch.fieldLabels === null || patch.fieldLabels === undefined)
      ? undefined
      : normalizeFieldLabels(patch.fieldLabels);
    if (!deepEqualJson(normLabels, existing.fieldLabels)) {
      recordDefault("fieldLabels");
      if (normLabels === undefined) delete next.fieldLabels;
      else next.fieldLabels = normLabels;
      cleanupDefaultIfRestored("fieldLabels");
    }
  }

  if (Object.hasOwn(patch, "itemType")) {
    if (existing.type !== "array") {
      throw new TypeError("XJZL | 仅数组型计数器支持配置 itemType");
    }
    const nextItemType = patch.itemType === null || patch.itemType === undefined ? undefined : patch.itemType;
    if (nextItemType !== undefined && !["number", "boolean", "string", "object", "array"].includes(nextItemType)) {
      throw new TypeError(`XJZL | 不支持的数组元素类型: ${String(nextItemType)}`);
    }
    if (nextItemType !== existing.itemType) {
      if (nextItemType) {
        validateAndNormalizeValue("array", next.value, { itemType: nextItemType });
      }
      recordDefault("itemType");
      if (nextItemType === undefined) delete next.itemType;
      else next.itemType = nextItemType;
      cleanupDefaultIfRestored("itemType");
    }
  }

  if (Object.hasOwn(patch, "choices")) {
    if (existing.type !== "select") {
      throw new TypeError("XJZL | 仅选项型计数器支持配置 choices");
    }
    const normChoices = normalizeChoices(patch.choices);
    if (!deepEqualJson(normChoices, existing.choices)) {
      recordDefault("choices");
      next.choices = normChoices;
      cleanupDefaultIfRestored("choices");
    }
  }

  if (Object.hasOwn(patch, "min") || Object.hasOwn(patch, "max")) {
    if (existing.type !== "number") {
      throw new TypeError("XJZL | 仅数值型计数器支持配置 min/max");
    }
    const mergedMin = Object.hasOwn(patch, "min") ? patch.min : existing.min;
    const mergedMax = Object.hasOwn(patch, "max") ? patch.max : existing.max;
    const bounds = normalizeBounds({ min: mergedMin, max: mergedMax });
    if (bounds.min !== existing.min) {
      recordDefault("min");
      if (bounds.min === undefined) delete next.min;
      else next.min = bounds.min;
      cleanupDefaultIfRestored("min");
    }
    if (bounds.max !== existing.max) {
      recordDefault("max");
      if (bounds.max === undefined) delete next.max;
      else next.max = bounds.max;
      cleanupDefaultIfRestored("max");
    }
  }

  if (Object.hasOwn(patch, "initial")) {
    const normInitial = validateAndNormalizeValue(existing.type, patch.initial, next, { clamp: false });
    if (existing.type === "number") {
      if (typeof next.min === "number" && normInitial < next.min) {
        throw new RangeError(`XJZL | 初始值 (${normInitial}) 不能小于下限 (${next.min})`);
      }
      if (typeof next.max === "number" && normInitial > next.max) {
        throw new RangeError(`XJZL | 初始值 (${normInitial}) 不能大于上限 (${next.max})`);
      }
    }
    if (!deepEqualJson(normInitial, existing.initial)) {
      recordDefault("initial");
      next.initial = cloneCounterValue(normInitial);
      cleanupDefaultIfRestored("initial");
    }
  } else if (existing.type === "number") {
    // 调整上下限后校验现有 initial 是否越界；越界则视为无效组合拒绝
    if (typeof next.min === "number" && next.initial < next.min) {
      throw new RangeError(`XJZL | 当前初始值 (${next.initial}) 小于新下限 (${next.min})，请同时调整 initial`);
    }
    if (typeof next.max === "number" && next.initial > next.max) {
      throw new RangeError(`XJZL | 当前初始值 (${next.initial}) 大于新上限 (${next.max})，请同时调整 initial`);
    }
  }

  if (existing.type === "select" && Object.hasOwn(patch, "choices")) {
    if (next.initial !== null && !Object.hasOwn(next.choices, String(next.initial))) {
      throw new RangeError(`XJZL | 当前初始值「${next.initial}」不在新 choices 中，请同时调整 initial`);
    }
    if (next.value !== null && !Object.hasOwn(next.choices, String(next.value))) {
      throw new RangeError(`XJZL | 当前值「${next.value}」不在新 choices 中，请先调整当前值`);
    }
  }

  if (existing.type === "number") {
    next.value = clampCounterNumber(next.value, next);
  } else {
    // 统一复核完整记录（含 initial 与 value），避免出现配置与值不兼容的状态
    validateAndNormalizeValue(next.type, next.initial, next, { clamp: false });
    validateAndNormalizeValue(next.type, next.value, next, { clamp: false });
  }

  if (Object.keys(defaults).length > 0) next.defaults = defaults;
  else delete next.defaults;

  return stripUndefinedFields(next);
}

/**
 * 恢复记录被覆盖字段的原始默认值并清除 defaults。
 * 提交前统一校验 initial 与 value；数值型按恢复后的边界截断，其他类型不兼容时直接拒绝。
 * @param {object} existing 现有记录副本
 * @returns {object} 恢复后的记录
 */
export function restoreRecordDefaults(existing) {
  const next = cloneCounterValue(existing);
  const defaults = isPlainObject(next.defaults) ? next.defaults : null;
  if (!defaults) return next;
  for (const [field, original] of Object.entries(defaults)) {
    if (!EDITABLE_CONFIG_FIELDS.includes(field)) continue;
    // select 类型的 initial 允许合法 null（未选），其余可选字段的 null 代表原本未设置
    if (original === null && field !== "initial") delete next[field];
    else next[field] = cloneCounterValue(original);
  }
  delete next.defaults;
  if (next.type === "number") {
    if (typeof next.min === "number" && next.initial < next.min) {
      throw new RangeError(`XJZL | 恢复默认后初始值 (${next.initial}) 小于下限 (${next.min})，请先调整初始值`);
    }
    if (typeof next.max === "number" && next.initial > next.max) {
      throw new RangeError(`XJZL | 恢复默认后初始值 (${next.initial}) 大于上限 (${next.max})，请先调整初始值`);
    }
    next.value = clampCounterNumber(next.value, next);
  } else {
    validateAndNormalizeValue(next.type, next.initial, next, { clamp: false });
    validateAndNormalizeValue(next.type, next.value, next, { clamp: false });
  }
  return stripUndefinedFields(next);
}

/**
 * 将计数器记录序列化为单条 JSON 字符串存入 `system.counters.<id>`。
 * 原因：
 * 1. Foundry V14 DataModel/ObjectField 会把嵌套对象中的带点键（如 UUID `"Actor.abc"`、`"first.key"`）
 *    展开成多层对象，序列化为字符串后任意合法 JSON 键与选项键都能原样往返。
 * 2. Foundry V14 ActorDelta.applyDelta 会将合成 Token 的对象字段与基础 Actor 再次合并，
 *    字符串属于原子基本值，覆盖后不会再把基础 Actor 的旧嵌套字段合回。
 */
export function serializeCounterRecord(record) {
  return JSON.stringify(stripUndefinedFields(record));
}

/**
 * 解析存储在 `system.counters.<id>` 中的原始值。
 * 识别 JSON 字符串与墓碑标记；遇到损坏值或墓碑返回 undefined（视为不存在）。
 * @param {*} raw 数据库中的原始条目
 * @returns {object|undefined} 完整记录对象；不存在或已删除时为 undefined
 */
export function parseStoredCounterRecord(raw) {
  if (raw === undefined || raw === null || raw === COUNTER_DELETED_TOMBSTONE) return undefined;
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!isPlainObject(parsed) || parsed._deleted === true) return undefined;
  if (typeof parsed.key !== "string" || !parsed.key) return undefined;
  return parsed;
}

/**
 * 构造针对 actor.system.counters 的单条或批量更新补丁（在权威提交端调用，不经 Socket 传输）。
 * - 新增或覆盖统一写入 JSON 字符串 `system.counters.<id>`：
 *   避免 V14 ObjectField 展开带点键，也保证合成 Token 的 ActorDelta 整条原子覆盖。
 * - 删除继承自基础 Actor 的记录时写入墓碑字符串，防止 ActorDelta.applyDelta 重新继承；
 *   其余删除使用 Foundry V14 正式 `ForcedDeletion` 操作符，不留多余墓碑。
 * @param {Array<{id: string, prev?: object, next: object|null}>} changes 变更列表
 * @param {object} [options]
 * @param {Set<string>} [options.baseInheritedIds] 仅非链接 Token 传入：基础 Actor 确实存在的 ID 集合
 */
export function buildCounterUpdates(changes, { baseInheritedIds = null } = {}) {
  const ForcedDeletion = globalThis.foundry?.data?.operators?.ForcedDeletion;
  const updateData = {};
  for (const { id, next } of changes) {
    validateStorageId(id);
    if (!next) {
      if (baseInheritedIds?.has(id)) {
        updateData[`system.counters.${id}`] = COUNTER_DELETED_TOMBSTONE;
      } else {
        if (typeof ForcedDeletion !== "function") {
          throw new Error("XJZL | 缺少 Foundry V14 数据操作符 ForcedDeletion");
        }
        updateData[`system.counters.${id}`] = new ForcedDeletion();
      }
    } else {
      updateData[`system.counters.${id}`] = serializeCounterRecord(next);
    }
  }
  return updateData;
}

/**
 * 在数组/对象记录上执行可序列化的原子变更操作。
 * 不接受回调函数，保证本地与 Socket 传输行为完全一致。
 * @param {object} record 当前记录（若缺失则由调用方先构建）
 * @param {object} operation 变更描述
 * @returns {{ nextValue: *, changed: boolean, before: *, removed?: * }}
 */
export function applyDeclarativeMutation(record, operation) {
  if (!isPlainObject(operation) || typeof operation.op !== "string") {
    throw new TypeError("XJZL | mutate 操作必须是包含 op 字符串的普通对象");
  }
  const before = cloneCounterValue(record.value);
  const { op } = operation;

  if (record.type === "array") {
    const arr = Array.isArray(record.value) ? cloneCounterValue(record.value) : [];
    switch (op) {
      case "append":
      case "push": {
        const item = sanitizeJsonValue(operation.item, "item");
        if (record.itemType) validateArrayItemType(record.itemType, item, arr.length);
        arr.push(item);
        return { nextValue: arr, changed: true, before };
      }
      case "appendUnique":
      case "addUnique": {
        const item = sanitizeJsonValue(operation.item, "item");
        if (record.itemType) validateArrayItemType(record.itemType, item, arr.length);
        if (arr.some(entry => deepEqualJson(entry, item))) {
          return { nextValue: arr, changed: false, before };
        }
        arr.push(item);
        return { nextValue: arr, changed: true, before };
      }
      case "removeItem": {
        const target = sanitizeJsonValue(operation.item, "item");
        const index = arr.findIndex(entry => deepEqualJson(entry, target));
        if (index === -1) return { nextValue: arr, changed: false, before, removed: undefined };
        const [removed] = arr.splice(index, 1);
        return { nextValue: arr, changed: true, before, removed };
      }
      case "removeAt": {
        const idx = operation.index;
        if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length) {
          return { nextValue: arr, changed: false, before, removed: undefined };
        }
        const [removed] = arr.splice(idx, 1);
        return { nextValue: arr, changed: true, before, removed };
      }
      case "setAt": {
        const idx = operation.index;
        if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length) {
          throw new RangeError(`XJZL | 数组下标越界: ${String(idx)}`);
        }
        const item = sanitizeJsonValue(operation.value, "value");
        if (record.itemType) validateArrayItemType(record.itemType, item, idx);
        const changed = !deepEqualJson(arr[idx], item);
        arr[idx] = item;
        return { nextValue: arr, changed, before };
      }
      case "pop": {
        if (arr.length === 0) return { nextValue: arr, changed: false, before, removed: undefined };
        const removed = arr.pop();
        return { nextValue: arr, changed: true, before, removed };
      }
      case "shift": {
        if (arr.length === 0) return { nextValue: arr, changed: false, before, removed: undefined };
        const removed = arr.shift();
        return { nextValue: arr, changed: true, before, removed };
      }
      default:
        throw new TypeError(`XJZL | 数组型计数器不支持操作: ${op}`);
    }
  }

  if (record.type === "object") {
    const obj = isPlainObject(record.value) ? cloneCounterValue(record.value) : {};
    const prop = assertSafeObjectKey(operation.prop, "对象属性名");
    switch (op) {
      case "setProp": {
        const val = sanitizeJsonValue(operation.value, `value.${prop}`);
        const changed = !Object.hasOwn(obj, prop) || !deepEqualJson(obj[prop], val);
        obj[prop] = val;
        return { nextValue: obj, changed, before };
      }
      case "addProp": {
        const delta = operation.delta;
        if (typeof delta !== "number" || !Number.isFinite(delta)) {
          throw new TypeError("XJZL | addProp 的 delta 必须是有限数值");
        }
        const start = Object.hasOwn(obj, prop) ? obj[prop] : (operation.initial ?? 0);
        if (typeof start !== "number" || !Number.isFinite(start)) {
          throw new TypeError(`XJZL | 对象属性「${prop}」不是数值，无法执行 addProp`);
        }
        const bounds = normalizeBounds({ min: operation.min, max: operation.max });
        const nextNum = clampCounterNumber(start + delta, bounds);
        const changed = !Object.hasOwn(obj, prop) || nextNum !== obj[prop];
        obj[prop] = nextNum;
        return { nextValue: obj, changed, before };
      }
      case "deleteProp": {
        if (!Object.hasOwn(obj, prop)) {
          return { nextValue: obj, changed: false, before, removed: undefined };
        }
        const removed = obj[prop];
        delete obj[prop];
        return { nextValue: obj, changed: true, before, removed };
      }
      default:
        throw new TypeError(`XJZL | 对象型计数器不支持操作: ${op}`);
    }
  }

  throw new TypeError(`XJZL | 计数器类型 ${record.type} 不支持 mutate 操作`);
}
