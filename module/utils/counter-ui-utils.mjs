/**
 * 角色计数器界面层纯工具函数：可见性判断、筛选排序、摘要格式化、复杂值不可变编辑与差异检测。
 * 本模块不依赖 Foundry DOM、全局游戏状态或网络，供快捷栏、管理窗口、编辑弹窗与 Node 回归共用。
 */
import {
  COUNTER_DISPLAYS,
  COUNTER_RESETS,
  COUNTER_TYPES,
  assertSafeObjectKey,
  cloneCounterValue,
  deepEqualJson,
  defaultInitialForType,
  isPlainObject,
  normalizeChoices,
  normalizeFieldLabels,
  sanitizeJsonValue,
  validateAndNormalizeValue
} from "./counter-utils.mjs";

/** 类型本地化键映射 */
export const COUNTER_TYPE_LABEL_KEYS = Object.freeze({
  number: "XJZL.Counters.Types.number",
  boolean: "XJZL.Counters.Types.boolean",
  string: "XJZL.Counters.Types.string",
  select: "XJZL.Counters.Types.select",
  array: "XJZL.Counters.Types.array",
  object: "XJZL.Counters.Types.object"
});

/** 重置周期本地化键映射 */
export const COUNTER_RESET_LABEL_KEYS = Object.freeze({
  manual: "XJZL.Counters.Resets.manual",
  turnStart: "XJZL.Counters.Resets.turnStart",
  turnEnd: "XJZL.Counters.Resets.turnEnd",
  combatStart: "XJZL.Counters.Resets.combatStart",
  combatEnd: "XJZL.Counters.Resets.combatEnd"
});

/** 展示方式本地化键映射 */
export const COUNTER_DISPLAY_LABEL_KEYS = Object.freeze({
  panel: "XJZL.Counters.Displays.panel",
  pinned: "XJZL.Counters.Displays.pinned",
  nonzero: "XJZL.Counters.Displays.nonzero"
});

/** 作用域本地化键映射 */
export const COUNTER_SCOPE_LABEL_KEYS = Object.freeze({
  actor: "XJZL.Counters.Scopes.actor",
  item: "XJZL.Counters.Scopes.item",
  effect: "XJZL.Counters.Scopes.effect"
});

/** 管理窗口筛选标签页 */
export const COUNTER_FILTER_MODES = Object.freeze(["all", "pinned", "auto", "custom"]);

/** 常见 Foundry UUID 前缀（用于识别并在界面上解析可辨认名称，同时保留原始 ID） */
const FOUNDRY_UUID_PATTERN = /^(?:Compendium\.[A-Za-z0-9_.-]+\.[A-Za-z0-9_.-]+\.[A-Za-z0-9]+|Scene\.[A-Za-z0-9]{16}(?:\.Token\.[A-Za-z0-9]{16}(?:\.Actor\.[A-Za-z0-9]{16})?(?:\.(?:Item|ActiveEffect)\.[A-Za-z0-9]{16})*)?|(?:Actor|Item|ActiveEffect|JournalEntry|Macro|RollTable|Combat|Combatant|User)\.[A-Za-z0-9]{16}(?:\.[A-Za-z]+\.[A-Za-z0-9]{16})*)$/;

/** 快捷栏排序权重：置顶优先，其次有值显示，最后仅面板 */
const DISPLAY_SORT_ORDER = Object.freeze({
  pinned: 0,
  nonzero: 1,
  panel: 2
});

/** 安全的展示模式归一化 */
export function getSafeDisplay(record) {
  return COUNTER_DISPLAYS.includes(record?.display) ? record.display : "panel";
}

/** 安全的重置周期归一化 */
export function getSafeReset(record) {
  return COUNTER_RESETS.includes(record?.reset) ? record.reset : "manual";
}

/** 安全的类型归一化 */
export function getSafeType(record) {
  return COUNTER_TYPES.includes(record?.type) ? record.type : "string";
}

/**
 * 判断记录当前是否处于“有值”状态（供 display="nonzero" 使用）。
 * 规则：数字非零、开关为真、文本或选择非空、集合非空时为真。
 * @param {object} record 计数器记录
 * @returns {boolean}
 */
export function isCounterNonZero(record) {
  if (!record || typeof record !== "object") return false;
  const value = record.value;
  switch (getSafeType(record)) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) && value !== 0;
    case "boolean":
      return value === true;
    case "string":
      return typeof value === "string" && value.length > 0;
    case "select":
      return value !== null && value !== undefined && value !== "";
    case "array":
      return Array.isArray(value) && value.length > 0;
    case "object":
      return isPlainObject(value) && Object.keys(value).length > 0;
    default:
      return value !== null && value !== undefined && value !== "" && value !== 0 && value !== false;
  }
}

/**
 * 判断记录当前值是否等于初始值（隐藏初始值筛选独立于 display="nonzero"）。
 * @param {object} record 计数器记录
 * @returns {boolean}
 */
export function isCounterAtInitial(record) {
  if (!record || typeof record !== "object") return true;
  const type = getSafeType(record);
  const initial = Object.hasOwn(record, "initial") && record.initial !== undefined
    ? record.initial
    : defaultInitialForType(type);
  return deepEqualJson(record.value, initial);
}

/**
 * 判断记录是否应在角色卡快捷栏显示。
 * - pinned：始终显示
 * - nonzero：有值时显示
 * - panel：仅管理面板显示
 * @param {object} record 计数器记录
 * @returns {boolean}
 */
export function shouldShowInQuickbar(record) {
  const display = getSafeDisplay(record);
  if (display === "pinned") return true;
  if (display === "nonzero") return isCounterNonZero(record);
  return false;
}

/**
 * 判断字符串是否像 Foundry 文档 UUID（用于引用显示与异步名称解析）。
 * @param {*} value 待检测值
 * @returns {boolean}
 */
export function isFoundryUuidLike(value) {
  return typeof value === "string" && FOUNDRY_UUID_PATTERN.test(value.trim());
}

/**
 * 将文本截断到指定长度（按 Unicode 码点切片，避免截断表情或生僻字代理对）。
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
export function truncateText(text, maxLength = 24) {
  const str = String(text ?? "");
  if (maxLength <= 0) return str;
  const chars = Array.from(str);
  if (chars.length <= maxLength) return str;
  return `${chars.slice(0, Math.max(1, maxLength - 1)).join("")}…`;
}

/**
 * 将选项值解析为对应的中文标签；无匹配时回退原值或未选文案。
 * @param {object} record
 * @param {*} value
 * @param {string} [emptyLabel="未选"]
 * @returns {string}
 */
export function formatChoiceLabel(record, value, emptyLabel = "未选") {
  if (value === null || value === undefined || value === "") return emptyLabel;
  const key = String(value);
  if (isPlainObject(record?.choices) && Object.hasOwn(record.choices, key)) {
    return String(record.choices[key]);
  }
  return key;
}

/**
 * 格式化单个嵌套元素为紧凑可读摘要。
 * @param {*} val
 * @param {object} [options]
 * @param {object} [options.fieldLabels]
 * @param {number} [options.maxLength=18]
 * @returns {string}
 */
export function formatInlineValue(val, { fieldLabels = null, maxLength = 18 } = {}) {
  if (val === null || val === undefined) return "空";
  if (typeof val === "boolean") return val ? "是" : "否";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "—";
  if (typeof val === "string") return val === "" ? "空" : truncateText(val, maxLength);
  if (Array.isArray(val)) return `${val.length} 项`;
  if (isPlainObject(val)) {
    const keys = Object.keys(val);
    if (keys.length === 0) return "空对象";
    const preview = keys.slice(0, 2).map(k => {
      const label = (isPlainObject(fieldLabels) && Object.hasOwn(fieldLabels, k)) ? fieldLabels[k] : k;
      return `${label}:${formatInlineValue(val[k], { fieldLabels, maxLength: 10 })}`;
    }).join(" ");
    const suffix = keys.length > 2 ? " …" : "";
    return truncateText(`${preview}${suffix}`, maxLength);
  }
  return truncateText(String(val), maxLength);
}

/**
 * 为管理窗口与快捷栏生成当前值的人类可读摘要。
 * @param {object} record 计数器记录
 * @param {object} [options]
 * @param {number} [options.maxLength=28]
 * @param {string} [options.boolTrue="已启用"]
 * @param {string} [options.boolFalse="未启用"]
 * @param {string} [options.emptyLabel="未选"]
 * @param {string} [options.emptyText="空"]
 * @returns {string}
 */
export function formatCounterValueSummary(record, {
  maxLength = 28,
  boolTrue = "已启用",
  boolFalse = "未启用",
  emptyLabel = "未选",
  emptyText = "空"
} = {}) {
  if (!record || typeof record !== "object") return emptyText;
  const type = getSafeType(record);
  const value = record.value;
  switch (type) {
    case "number": {
      const numStr = typeof value === "number" && Number.isFinite(value) ? String(value) : "0";
      return typeof record.max === "number" && Number.isFinite(record.max)
        ? `${numStr} / ${record.max}`
        : numStr;
    }
    case "boolean":
      return value ? boolTrue : boolFalse;
    case "string":
      return (typeof value === "string" && value.length > 0) ? truncateText(value, maxLength) : emptyText;
    case "select":
      return truncateText(formatChoiceLabel(record, value, emptyLabel), maxLength);
    case "array": {
      if (!Array.isArray(value) || value.length === 0) return `0 项`;
      const preview = value.slice(0, 3).map(item => formatInlineValue(item, { fieldLabels: record.fieldLabels, maxLength: 10 })).join("、");
      const suffix = value.length > 3 ? "…" : "";
      return truncateText(`${value.length} 项：${preview}${suffix}`, maxLength);
    }
    case "object": {
      if (!isPlainObject(value)) return "0 字段";
      const keys = Object.keys(value);
      if (keys.length === 0) return "0 字段";
      const preview = keys.slice(0, 2).map(k => {
        const label = (isPlainObject(record.fieldLabels) && Object.hasOwn(record.fieldLabels, k)) ? record.fieldLabels[k] : k;
        return `${label}:${formatInlineValue(value[k], { fieldLabels: record.fieldLabels, maxLength: 8 })}`;
      }).join(" ");
      const suffix = keys.length > 2 ? "…" : "";
      return truncateText(`${keys.length} 字段：${preview}${suffix}`, maxLength);
    }
    default:
      return truncateText(String(value ?? emptyText), maxLength);
  }
}

/** 构造可供模板直接使用的简洁数值范围文本（如 "0 ~ 3"、"≥ 0"、"≤ 5"） */
export function formatBoundsText(record) {
  const hasMin = typeof record?.min === "number" && Number.isFinite(record.min);
  const hasMax = typeof record?.max === "number" && Number.isFinite(record.max);
  if (hasMin && hasMax) return `${record.min} ~ ${record.max}`;
  if (hasMin) return `≥ ${record.min}`;
  if (hasMax) return `≤ ${record.max}`;
  return "";
}

/** 构造数组/对象在快捷栏展开抽屉内使用的只读行列表 */
export function buildCompactCollectionEntries(record) {
  const type = getSafeType(record);
  const fieldLabels = isPlainObject(record?.fieldLabels) ? record.fieldLabels : {};
  if (type === "array" && Array.isArray(record.value)) {
    return record.value.map((item, idx) => ({
      key: String(idx + 1),
      label: `#${idx + 1}`,
      value: formatInlineValue(item, { fieldLabels, maxLength: 26 }),
      rawIsUuid: isFoundryUuidLike(item)
    }));
  }
  if (type === "object" && isPlainObject(record.value)) {
    return Object.entries(record.value).map(([k, v]) => ({
      key: k,
      label: Object.hasOwn(fieldLabels, k) ? fieldLabels[k] : k,
      value: formatInlineValue(v, { fieldLabels, maxLength: 26 }),
      rawIsUuid: isFoundryUuidLike(v)
    }));
  }
  return [];
}

/**
 * 筛选并排序计数器记录列表。
 * @param {object[]} records 来自 `counters.list()` 的记录副本数组
 * @param {object} [options]
 * @param {"all"|"pinned"|"auto"|"custom"} [options.filter="all"]
 * @param {string} [options.query=""] 搜索名称、来源名、key 或说明
 * @param {boolean} [options.hideInitial=false] 独立隐藏当前值等于初始值的记录
 * @returns {object[]}
 */
export function filterAndSortCounters(records = [], {
  filter = "all",
  query = "",
  hideInitial = false
} = {}) {
  const normalizedFilter = COUNTER_FILTER_MODES.includes(filter) ? filter : "all";
  const normalizedQuery = typeof query === "string" ? query.trim().toLowerCase() : "";

  const filtered = (Array.isArray(records) ? records : []).filter(record => {
    if (!record || typeof record !== "object") return false;
    if (normalizedFilter === "pinned" && getSafeDisplay(record) !== "pinned") return false;
    if (normalizedFilter === "auto" && record.custom === true) return false;
    if (normalizedFilter === "custom" && record.custom !== true) return false;
    if (hideInitial && isCounterAtInitial(record)) return false;

    if (normalizedQuery) {
      const haystacks = [
        record.name,
        record.key,
        record.source?.name,
        record.description
      ].filter(v => typeof v === "string" && v.length > 0);
      const hit = haystacks.some(text => text.toLowerCase().includes(normalizedQuery));
      if (!hit) return false;
    }
    return true;
  });

  return filtered.sort((a, b) => {
    const orderA = DISPLAY_SORT_ORDER[getSafeDisplay(a)] ?? 9;
    const orderB = DISPLAY_SORT_ORDER[getSafeDisplay(b)] ?? 9;
    if (orderA !== orderB) return orderA - orderB;

    const nameA = String(a.name || a.key || "");
    const nameB = String(b.name || b.key || "");
    const cmpName = nameA.localeCompare(nameB, "zh-Hans-CN");
    if (cmpName !== 0) return cmpName;

    const cmpKey = String(a.key || "").localeCompare(String(b.key || ""), "zh-Hans-CN");
    if (cmpKey !== 0) return cmpKey;

    return String(a.id || "").localeCompare(String(b.id || ""));
  });
}

/** 构造可供 select 模板直接渲染的选项数组 */
export function buildChoiceOptionsList(record) {
  if (getSafeType(record) !== "select") return [];
  const choices = isPlainObject(record?.choices) ? record.choices : {};
  const currentStr = (record?.value === null || record?.value === undefined) ? "" : String(record.value);
  return Object.entries(choices).map(([value, label]) => ({
    value,
    label: String(label),
    selected: currentStr === value
  }));
}

/**
 * 将单条记录转换为界面展示视图模型（不包含原始存储字符串或墓碑）。
 * @param {object} record
 * @param {object} [options]
 * @param {Set<string>} [options.selectedIds]
 * @param {Set<string>} [options.highlightedIds]
 * @param {Set<string>} [options.expandedIds]
 * @param {boolean} [options.canEdit=false]
 * @param {function} [options.localize]
 * @returns {object}
 */
export function toCounterViewModel(record, {
  selectedIds = null,
  highlightedIds = null,
  expandedIds = null,
  canEdit = false,
  localize = null
} = {}) {
  const t = typeof localize === "function"
    ? localize
    : (key) => key;
  const type = getSafeType(record);
  const reset = getSafeReset(record);
  const display = getSafeDisplay(record);
  const scope = COUNTER_SCOPE_LABEL_KEYS[record.scope] ? record.scope : "actor";
  const hasMin = typeof record.min === "number" && Number.isFinite(record.min);
  const hasMax = typeof record.max === "number" && Number.isFinite(record.max);
  const atInitial = isCounterAtInitial(record);
  const hasDefaults = isPlainObject(record.defaults) && Object.keys(record.defaults).length > 0;
  const isCustom = record.custom === true;
  const choicesList = buildChoiceOptionsList(record);
  const summary = formatCounterValueSummary(record, {
    maxLength: 32,
    boolTrue: t("XJZL.Counters.BoolOn"),
    boolFalse: t("XJZL.Counters.BoolOff"),
    emptyLabel: t("XJZL.Counters.Unselected"),
    emptyText: t("XJZL.Counters.EmptyValue")
  });
  const shortSummary = formatCounterValueSummary(record, {
    maxLength: 16,
    boolTrue: t("XJZL.Counters.BoolOn"),
    boolFalse: t("XJZL.Counters.BoolOff"),
    emptyLabel: t("XJZL.Counters.Unselected"),
    emptyText: t("XJZL.Counters.EmptyValue")
  });
  const boundsText = formatBoundsText(record);
  const initialSummary = formatCounterValueSummary({
    ...record,
    value: Object.hasOwn(record, "initial") && record.initial !== undefined
      ? record.initial
      : defaultInitialForType(type)
  }, {
    maxLength: 24,
    boolTrue: t("XJZL.Counters.BoolOn"),
    boolFalse: t("XJZL.Counters.BoolOff"),
    emptyLabel: t("XJZL.Counters.Unselected"),
    emptyText: t("XJZL.Counters.EmptyValue")
  });

  const canDecrement = canEdit && type === "number" && (!hasMin || record.value > record.min);
  const canIncrement = canEdit && type === "number" && (!hasMax || record.value < record.max);

  return {
    id: record.id,
    key: record.key,
    name: record.name || record.key || record.id,
    description: record.description || "",
    type,
    typeLabelKey: COUNTER_TYPE_LABEL_KEYS[type],
    isNumber: type === "number",
    isBoolean: type === "boolean",
    isString: type === "string",
    isSelect: type === "select",
    isArray: type === "array",
    isObject: type === "object",
    isComplex: type === "array" || type === "object",
    value: cloneCounterValue(record.value),
    valueText: (type === "string" || type === "number") && record.value !== null && record.value !== undefined
      ? String(record.value)
      : "",
    selectValue: (type === "select" && record.value !== null && record.value !== undefined)
      ? String(record.value)
      : "",
    boolValue: type === "boolean" && record.value === true,
    hasUnselectedOption: type === "select" && (record.initial === null || record.initial === undefined || record.value === null || record.value === undefined),
    summary,
    shortSummary,
    initialSummary,
    choicesList,
    collectionCount: type === "array"
      ? (Array.isArray(record.value) ? record.value.length : 0)
      : (type === "object" && isPlainObject(record.value) ? Object.keys(record.value).length : 0),
    collectionEntries: (type === "array" || type === "object") ? buildCompactCollectionEntries(record) : [],
    hasMin,
    hasMax,
    min: hasMin ? record.min : null,
    max: hasMax ? record.max : null,
    boundsText,
    reset,
    resetLabelKey: COUNTER_RESET_LABEL_KEYS[reset],
    display,
    displayLabelKey: COUNTER_DISPLAY_LABEL_KEYS[display],
    isPinned: display === "pinned",
    isNonZeroMode: display === "nonzero",
    isPanelOnly: display === "panel",
    scope,
    scopeLabelKey: COUNTER_SCOPE_LABEL_KEYS[scope],
    scopeId: record.scopeId || "",
    castId: record.castId || "",
    isCastTemp: Boolean(record.castId),
    custom: isCustom,
    sourceName: record.source?.name || "",
    sourceIcon: record.source?.icon || "icons/svg/dice-target.svg",
    sourceUuid: record.source?.uuid || "",
    sourceMoveId: record.source?.moveId || "",
    sourceKind: record.source?.kind || "",
    hasSourceUuid: Boolean(record.source?.uuid),
    isAtInitial: atInitial,
    hasDefaults,
    canEdit: Boolean(canEdit),
    canReset: Boolean(canEdit) && !atInitial,
    canDecrement,
    canIncrement,
    isSelected: Boolean(selectedIds?.has?.(record.id)),
    isHighlighted: Boolean(highlightedIds?.has?.(record.id)),
    isExpanded: Boolean(expandedIds?.has?.(record.id)),
    isNonZero: isCounterNonZero(record)
  };
}

/** 构造角色卡/野兽卡快捷栏视图数据（按 pinned 优先排序，空时返回空数组不占空间） */
export function prepareQuickbarItems(records = [], options = {}) {
  const visible = (Array.isArray(records) ? records : []).filter(shouldShowInQuickbar);
  const sorted = filterAndSortCounters(visible, { filter: "all", query: "", hideInitial: false });
  return sorted.map(record => toCounterViewModel(record, options));
}

/** 构造管理窗口列表视图数据 */
export function preparePanelRows(records = [], options = {}) {
  const sorted = filterAndSortCounters(records, {
    filter: options.filter ?? "all",
    query: options.query ?? "",
    hideInitial: Boolean(options.hideInitial)
  });
  return sorted.map(record => toCounterViewModel(record, options));
}

/**
 * 对比前后两份记录列表，返回新增或内容发生变化的存储 ID 集合（仅用于打开期间短暂高亮，不持久化）。
 * @param {Map<string, object>} prevMap 上一次渲染的 id -> record 快照
 * @param {object[]} nextRecords 最新记录列表
 * @returns {Set<string>}
 */
export function computeCounterDiffIds(prevMap, nextRecords = []) {
  const changed = new Set();
  if (!(prevMap instanceof Map)) return changed;
  for (const record of nextRecords) {
    if (!record?.id) continue;
    const prev = prevMap.get(record.id);
    if (!prev || !deepEqualJson(prev, record)) {
      changed.add(record.id);
    }
  }
  return changed;
}

/**
 * 将记录列表转为 id -> record 克隆映射，供下一次差异对比使用。
 * @param {object[]} records
 * @returns {Map<string, object>}
 */
export function buildCounterSnapshotMap(records = []) {
  const map = new Map();
  for (const record of (Array.isArray(records) ? records : [])) {
    if (record?.id) map.set(record.id, cloneCounterValue(record));
  }
  return map;
}

/**
 * 严格解析用户输入的数值字符串。
 * @param {*} raw
 * @param {object} [options]
 * @param {boolean} [options.allowEmpty=false] 为 true 时空串返回 undefined
 * @returns {number|undefined}
 */
export function parseNumberInput(raw, { allowEmpty = false } = {}) {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new TypeError("请输入有效的有限数值");
    return Object.is(raw, -0) ? 0 : raw;
  }
  const str = String(raw ?? "").trim();
  if (!str) {
    if (allowEmpty) return undefined;
    throw new TypeError("请输入有效数值");
  }
  const num = Number(str);
  if (!Number.isFinite(num)) {
    throw new TypeError(`无效数值：${str}`);
  }
  return Object.is(num, -0) ? 0 : num;
}

/**
 * 将可编辑的选项行数组 `{ value, label }` 转换为合法 choices 对象。
 * 拒绝空键、空标签、重复键以及危险原型键；已有合法选项键（如含首尾空格）原样保留。
 * @param {Array<{value: string, label: string}>} rows
 * @param {object} [options]
 * @param {Iterable<string>} [options.preserveKeys] 允许原样保留的既有选项键
 * @returns {object}
 */
export function parseChoicesFromRows(rows = [], { preserveKeys = [] } = {}) {
  const map = {};
  const preserved = new Set(preserveKeys);
  const list = Array.isArray(rows) ? rows : [];
  for (const row of list) {
    const rawVal = String(row?.value ?? "");
    const val = preserved.has(rawVal) ? rawVal : rawVal.trim();
    const label = String(row?.label ?? "").trim();
    if (!val && !label) continue;
    if (!val) throw new TypeError("选项实际值不能为空");
    if (!label) throw new TypeError(`选项「${val}」缺少中文显示名`);
    assertSafeObjectKey(val, "选项值");
    if (Object.hasOwn(map, val)) throw new TypeError(`存在重复的选项值：${val}`);
    map[val] = label;
  }
  return normalizeChoices(map);
}

/**
 * 将可编辑的字段标签行数组 `{ key, label }` 转换为合法 fieldLabels 对象。
 * 空列表返回 undefined，避免写入无意义空对象。
 * @param {Array<{key: string, label: string}>} rows
 * @returns {object|undefined}
 */
export function parseFieldLabelsFromRows(rows = []) {
  const map = {};
  const list = Array.isArray(rows) ? rows : [];
  for (const row of list) {
    const key = String(row?.key ?? "").trim();
    const label = String(row?.label ?? "").trim();
    if (!key && !label) continue;
    if (!key) throw new TypeError("字段标签的键名不能为空");
    if (!label) throw new TypeError(`字段「${key}」缺少中文标签`);
    assertSafeObjectKey(key, "字段名");
    if (Object.hasOwn(map, key)) throw new TypeError(`存在重复的字段名：${key}`);
    map[key] = label;
  }
  return Object.keys(map).length > 0 ? normalizeFieldLabels(map) : undefined;
}

/**
 * 构造数组新增元素的默认值。
 * @param {string|undefined} itemType
 * @returns {*}
 */
export function defaultValueForItemType(itemType) {
  switch (itemType) {
    case "number": return 0;
    case "boolean": return false;
    case "object": return {};
    case "array": return [];
    case "string":
    default:
      return "";
  }
}

/** 推断 JSON 值的编辑器类型 */
export function detectRuntimeValueType(val) {
  if (typeof val === "number") return "number";
  if (typeof val === "boolean") return "boolean";
  if (Array.isArray(val)) return "array";
  if (isPlainObject(val)) return "object";
  return "string";
}

/**
 * 按路径不可变地读取复杂值节点。
 * @param {*} root
 * @param {Array<string|number>} path
 * @returns {*}
 */
export function getValueAtPath(root, path = []) {
  let cursor = root;
  for (const segment of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) return undefined;
      cursor = cursor[idx];
    } else if (isPlainObject(cursor)) {
      if (!Object.hasOwn(cursor, String(segment))) return undefined;
      cursor = cursor[String(segment)];
    } else {
      return undefined;
    }
  }
  return cursor;
}

/**
 * 按路径不可变地设置复杂值节点（防御原型污染与非法数组下标）。
 * @param {*} root
 * @param {Array<string|number>} path
 * @param {*} nextValue
 * @returns {*} 新副本
 */
export function setValueAtPath(root, path = [], nextValue) {
  const cleanNext = sanitizeJsonValue(nextValue, "value");
  if (!Array.isArray(path) || path.length === 0) return cleanNext;
  const clone = cloneCounterValue(root);
  let cursor = clone;
  for (let i = 0; i < path.length - 1; i += 1) {
    const seg = path[i];
    if (Array.isArray(cursor)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
        throw new RangeError(`数组索引越界：${seg}`);
      }
      cursor = cursor[idx];
    } else if (isPlainObject(cursor)) {
      const key = assertSafeObjectKey(String(seg), "字段名");
      if (!Object.hasOwn(cursor, key)) throw new RangeError(`字段不存在：${key}`);
      cursor = cursor[key];
    } else {
      throw new TypeError(`路径不可写入：${String(seg)}`);
    }
  }
  const last = path[path.length - 1];
  if (Array.isArray(cursor)) {
    const idx = Number(last);
    if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
      throw new RangeError(`数组索引越界：${last}`);
    }
    cursor[idx] = cleanNext;
  } else if (isPlainObject(cursor)) {
    const key = assertSafeObjectKey(String(last), "字段名");
    cursor[key] = cleanNext;
  } else {
    throw new TypeError(`目标容器不支持写入字段：${String(last)}`);
  }
  return clone;
}

/**
 * 按路径不可变地向数组末尾追加元素（保持顺序与合法重复项）。
 * @param {*} root
 * @param {Array<string|number>} path 指向目标数组的路径
 * @param {*} item 新元素
 * @returns {*} 新副本
 */
export function addArrayItemAtPath(root, path = [], item) {
  const target = getValueAtPath(root, path);
  if (!Array.isArray(target)) throw new TypeError("目标不是数组，无法追加项");
  const nextArr = [...cloneCounterValue(target), sanitizeJsonValue(item, "item")];
  return setValueAtPath(root, path, nextArr);
}

/**
 * 按路径不可变地调整数组元素顺序。
 * @param {*} root
 * @param {Array<string|number>} path 指向目标数组的路径
 * @param {number} index 元素下标
 * @param {number} delta 移动方向（-1 上移 / +1 下移）
 * @returns {*} 新副本
 */
export function moveArrayItemAtPath(root, path = [], index, delta) {
  const target = getValueAtPath(root, path);
  if (!Array.isArray(target)) throw new TypeError("目标不是数组，无法调整顺序");
  const nextIdx = index + delta;
  if (!Number.isInteger(index) || index < 0 || index >= target.length) return cloneCounterValue(root);
  if (!Number.isInteger(nextIdx) || nextIdx < 0 || nextIdx >= target.length) return cloneCounterValue(root);
  const nextArr = cloneCounterValue(target);
  const [moved] = nextArr.splice(index, 1);
  nextArr.splice(nextIdx, 0, moved);
  return setValueAtPath(root, path, nextArr);
}

/**
 * 按路径不可变地删除数组元素或对象属性。
 * @param {*} root
 * @param {Array<string|number>} path 指向待删除节点自身的路径
 * @returns {*} 新副本
 */
export function deleteNodeAtPath(root, path = []) {
  if (!Array.isArray(path) || path.length === 0) throw new TypeError("不能删除根节点");
  const parentPath = path.slice(0, -1);
  const last = path[path.length - 1];
  const parent = getValueAtPath(root, parentPath);
  if (Array.isArray(parent)) {
    const idx = Number(last);
    if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
      throw new RangeError(`数组索引越界：${last}`);
    }
    const nextArr = cloneCounterValue(parent);
    nextArr.splice(idx, 1);
    return setValueAtPath(root, parentPath, nextArr);
  }
  if (isPlainObject(parent)) {
    const key = assertSafeObjectKey(String(last), "字段名");
    const nextObj = cloneCounterValue(parent);
    delete nextObj[key];
    return setValueAtPath(root, parentPath, nextObj);
  }
  throw new TypeError("父节点不是数组或对象，无法删除");
}

/**
 * 按路径不可变地向对象新增字段（禁止覆盖已有键或危险原型键）。
 * @param {*} root
 * @param {Array<string|number>} path 指向目标对象的路径
 * @param {string} rawKey 新键名
 * @param {*} value 新值
 * @returns {*} 新副本
 */
export function addObjectPropertyAtPath(root, path = [], rawKey, value) {
  const key = assertSafeObjectKey(String(rawKey ?? "").trim(), "字段名");
  const target = getValueAtPath(root, path);
  if (!isPlainObject(target)) throw new TypeError("目标不是对象，无法新增字段");
  if (Object.hasOwn(target, key)) {
    throw new TypeError(`字段「${key}」已存在`);
  }
  const nextObj = cloneCounterValue(target);
  nextObj[key] = sanitizeJsonValue(value, key);
  return setValueAtPath(root, path, nextObj);
}

/**
 * 校验并规范化创建自定义计数器时的完整 spec。
 * @param {object} spec
 * @returns {object}
 */
export function validateCustomCounterSpec(spec = {}) {
  const name = String(spec.name ?? "").trim();
  if (!name) throw new TypeError("计数器名称不能为空");
  const type = COUNTER_TYPES.includes(spec.type) ? spec.type : "number";
  const reset = COUNTER_RESETS.includes(spec.reset) ? spec.reset : "manual";
  const display = COUNTER_DISPLAYS.includes(spec.display) ? spec.display : "panel";
  const description = String(spec.description ?? "").trim() || undefined;

  const out = { name, type, reset, display };
  if (description) out.description = description;

  if (type === "number") {
    const min = spec.min !== undefined && spec.min !== null && spec.min !== "" ? parseNumberInput(spec.min) : undefined;
    const max = spec.max !== undefined && spec.max !== null && spec.max !== "" ? parseNumberInput(spec.max) : undefined;
    if (min !== undefined && max !== undefined && min > max) {
      throw new RangeError(`下限 (${min}) 不能大于上限 (${max})`);
    }
    const initial = spec.initial !== undefined && spec.initial !== "" ? parseNumberInput(spec.initial) : 0;
    const value = spec.value !== undefined && spec.value !== "" ? parseNumberInput(spec.value) : initial;
    if (min !== undefined && initial < min) throw new RangeError(`初始值 (${initial}) 不能小于下限 (${min})`);
    if (max !== undefined && initial > max) throw new RangeError(`初始值 (${initial}) 不能大于上限 (${max})`);
    if (min !== undefined) out.min = min;
    if (max !== undefined) out.max = max;
    out.initial = initial;
    out.value = validateAndNormalizeValue("number", value, out, { clamp: true });
    return out;
  }

  if (type === "boolean") {
    out.initial = Boolean(spec.initial);
    out.value = spec.value !== undefined ? Boolean(spec.value) : out.initial;
    return out;
  }

  if (type === "string") {
    out.initial = typeof spec.initial === "string" ? spec.initial : "";
    out.value = typeof spec.value === "string" ? spec.value : out.initial;
    return out;
  }

  if (type === "select") {
    const choices = isPlainObject(spec.choices) ? normalizeChoices(spec.choices) : parseChoicesFromRows(spec.choiceRows);
    if (Object.keys(choices).length === 0) throw new TypeError("选项型计数器至少需要一个选项");
    const rawInit = spec.initial === "" || spec.initial === undefined ? null : spec.initial;
    // 显式选择「未选」（空串/null）保存为 null，仅在未提供 value 时回退到 initial
    const rawVal = spec.value === undefined ? rawInit : (spec.value === "" ? null : spec.value);
    out.choices = choices;
    out.initial = validateAndNormalizeValue("select", rawInit, out, { clamp: false });
    out.value = validateAndNormalizeValue("select", rawVal, out, { clamp: false });
    return out;
  }

  if (type === "array") {
    if (spec.itemType && ["number", "boolean", "string", "object", "array"].includes(spec.itemType)) {
      out.itemType = spec.itemType;
    }
    const fieldLabels = isPlainObject(spec.fieldLabels)
      ? normalizeFieldLabels(spec.fieldLabels)
      : (Array.isArray(spec.fieldLabelRows) ? parseFieldLabelsFromRows(spec.fieldLabelRows) : undefined);
    if (fieldLabels) out.fieldLabels = fieldLabels;
    const initArr = Array.isArray(spec.initial) ? spec.initial : [];
    const valArr = Array.isArray(spec.value) ? spec.value : cloneCounterValue(initArr);
    out.initial = validateAndNormalizeValue("array", initArr, out, { clamp: false });
    out.value = validateAndNormalizeValue("array", valArr, out, { clamp: false });
    return out;
  }

  // object
  const fieldLabels = isPlainObject(spec.fieldLabels)
    ? normalizeFieldLabels(spec.fieldLabels)
    : (Array.isArray(spec.fieldLabelRows) ? parseFieldLabelsFromRows(spec.fieldLabelRows) : undefined);
  if (fieldLabels) out.fieldLabels = fieldLabels;
  const initObj = isPlainObject(spec.initial) ? spec.initial : {};
  const valObj = isPlainObject(spec.value) ? spec.value : cloneCounterValue(initObj);
  out.initial = validateAndNormalizeValue("object", initObj, out, { clamp: false });
  out.value = validateAndNormalizeValue("object", valObj, out, { clamp: false });
  return out;
}

/** Tooltip 文本基础 HTML 转义（不依赖 Foundry 全局） */
function escapeTooltipHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 单遍解码常见富文本实体，避免二次反转义 */
function decodeTooltipEntities(text) {
  return String(text ?? "").replace(/&(nbsp|lt|gt|quot|apos|#39|amp);/gi, (match, name) => {
    switch (name.toLowerCase()) {
      case "nbsp": return " ";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos":
      case "#39": return "'";
      case "amp": return "&";
      default: return match;
    }
  });
}

/** 移除未揭示的 Foundry 秘密段落（<section class="secret">），保留已揭示（secret revealed）段落 */
function stripUnrevealedSecrets(html) {
  // 浏览器/Foundry 环境优先使用真实 DOM 解析，保证属性边界、实体与嵌套语义与面板一致
  if (typeof globalThis.DOMParser === "function") {
    const parsed = new globalThis.DOMParser().parseFromString(html, "text/html");
    parsed.body.querySelectorAll("section.secret:not(.revealed)").forEach(el => el.remove());
    return parsed.body.innerHTML;
  }
  const tagRe = /<\/?section\b[^>]*>/gi;
  let secretDepth = 0;
  let result = "";
  let cursor = 0;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    const tag = match[0];
    const isClosing = tag.startsWith("</");
    if (secretDepth === 0) {
      result += html.slice(cursor, match.index);
    }
    if (!isClosing) {
      if (secretDepth > 0) {
        secretDepth += 1;
      } else {
        const classMatch = tag.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        const classes = (classMatch?.[1] ?? classMatch?.[2] ?? classMatch?.[3] ?? "")
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean);
        if (classes.includes("secret") && !classes.includes("revealed")) {
          secretDepth = 1;
        } else {
          result += tag;
        }
      }
    } else if (secretDepth > 0) {
      secretDepth -= 1;
    } else {
      result += tag;
    }
    cursor = tagRe.lastIndex;
  }
  if (secretDepth === 0) result += html.slice(cursor);
  return result;
}

/**
 * 将来源文档/招式的富文本描述清洗为适合 Tooltip 展示的安全 HTML。
 * 保留换行与系统生成的等级公式结果标记，按权限过滤未揭示的秘密段落，去除其余标签并转义正文文本。
 * @param {string} description 原始富文本 HTML
 * @param {object} [options]
 * @param {number} [options.maxLength=0] 可选最大字符数（0 表示不截断）
 * @param {boolean} [options.includeSecrets=true] 是否保留未揭示的 <section class="secret"> 段落
 * @returns {string}
 */
export function formatSourceRichTextForTooltip(description, { maxLength = 0, includeSecrets = true } = {}) {
  if (typeof description !== "string" || !description.trim()) return "";
  const visibleSource = includeSecrets ? description : stripUnrevealedSecrets(description);
  const formulaResults = [];
  const tokenized = visibleSource.replace(
    /<span\s+class=(["'])xjzl-level-formula-result\1>([^<]*)<\/span>/gi,
    (_match, _quote, result) => {
      const idx = formulaResults.push(decodeTooltipEntities(result)) - 1;
      return `\u0000XJZLFR${idx}\u0000`;
    }
  );
  const plain = decodeTooltipEntities(
    tokenized
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|li|ul|ol)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!plain) return "";

  const expandedPlain = plain.replace(/\u0000XJZLFR(\d+)\u0000/g, (_m, i) => formulaResults[Number(i)] ?? "");
  const isTruncated = maxLength > 0 && Array.from(expandedPlain).length > maxLength;
  if (isTruncated) {
    return escapeTooltipHtml(truncateText(expandedPlain, maxLength));
  }

  let html = escapeTooltipHtml(plain);
  for (let i = 0; i < formulaResults.length; i += 1) {
    html = html.replace(
      `\u0000XJZLFR${i}\u0000`,
      `<span class='xjzl-level-formula-result'>${escapeTooltipHtml(formulaResults[i])}</span>`
    );
  }
  return html;
}

/**
 * 从已解析且已校验查看权限的来源文档中提取 Tooltip 展示信息。
 * 明确标记为 item/effect 的来源不会误匹配同名招式；旧记录缺少 sourceKind 时仅在武学内同名唯一匹配时回退。
 * 状态效果自身无描述时，回退展示其所属 Item 的自动化说明与描述。
 * @param {object} row 计数器视图模型
 * @param {object|null} doc `fromUuid()` 解析出的 Item 或 ActiveEffect 文档
 * @returns {{kind: "move"|"effect"|"item", title: string, typeKey: string, parentName: string, automationNote: string, description: string, fromParent: boolean, descriptionDoc: object}|null}
 */
export function resolveCounterSourceTooltipInfo(row, doc) {
  if (!row || !doc || typeof doc !== "object") return null;
  const docName = doc.documentName;

  if (docName === "Item") {
    const moves = Array.isArray(doc.system?.moves) ? doc.system.moves : [];
    const canLookupMove = doc.type === "wuxue"
      && moves.length > 0
      && row.sourceKind !== "item"
      && row.sourceKind !== "effect";
    if (canLookupMove) {
      let move = null;
      if (row.sourceMoveId) {
        move = moves.find(m => m && m.id === row.sourceMoveId) || null;
      } else if (row.sourceName && (row.sourceKind === "move" || row.sourceName !== doc.name)) {
        const matches = moves.filter(m => m && m.name === row.sourceName);
        if (matches.length === 1) move = matches[0];
      }
      if (move) {
        return {
          kind: "move",
          title: move.name || row.sourceName || doc.name || "",
          typeKey: move.type ? `XJZL.Wuxue.Type.${move.type}` : "",
          parentName: doc.name || "",
          automationNote: typeof move.automationNote === "string" ? move.automationNote.trim() : "",
          description: typeof move.description === "string" ? move.description : "",
          fromParent: false,
          descriptionDoc: doc
        };
      }
    }

    return {
      kind: "item",
      title: doc.name || row.sourceName || "",
      typeKey: doc.type ? `TYPES.Item.${doc.type}` : "",
      parentName: "",
      automationNote: typeof doc.system?.automationNote === "string" ? doc.system.automationNote.trim() : "",
      description: typeof doc.system?.description === "string" ? doc.system.description : "",
      fromParent: false,
      descriptionDoc: doc
    };
  }

  if (docName === "ActiveEffect") {
    const ownDesc = typeof doc.description === "string" ? doc.description : "";
    const hasOwnDesc = Boolean(formatSourceRichTextForTooltip(ownDesc, { includeSecrets: true }));
    const parentItem = doc.parent?.documentName === "Item" ? doc.parent : null;
    if (!hasOwnDesc && parentItem) {
      return {
        kind: "effect",
        title: doc.name || row.sourceName || "",
        typeKey: "XJZL.Counters.SourceTooltip.Effect",
        parentName: parentItem.name || "",
        automationNote: typeof parentItem.system?.automationNote === "string" ? parentItem.system.automationNote.trim() : "",
        description: typeof parentItem.system?.description === "string" ? parentItem.system.description : "",
        fromParent: true,
        descriptionDoc: parentItem
      };
    }
    return {
      kind: "effect",
      title: doc.name || row.sourceName || "",
      typeKey: "XJZL.Counters.SourceTooltip.Effect",
      parentName: parentItem?.name || "",
      automationNote: "",
      description: ownDesc,
      fromParent: false,
      descriptionDoc: doc
    };
  }

  return null;
}
