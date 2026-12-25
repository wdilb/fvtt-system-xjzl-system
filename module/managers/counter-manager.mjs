/**
 * 角色计数器权威管理器。
 *
 * 职责：
 * - 统一管理持久化于 `actor.system.counters` 的自动化与自定义计数器。
 * - 提供同步只读查询（get/has/getRecord/list）与异步原子写入（set/add/addDetailed/toggle/mutate/configure/restoreDefaults/reset/remove/batch/createCustom）。
 * - 所有写入口在产生 Promise 或排队之前同步调用 assertNoSyncScriptWrite，杜绝 passive/calc 误写。
 * - 以实际 Actor UUID（含非链接合成 Token Actor）为单位维护单一权威串行队列；
 *   存在活动 GM 时所有非本地 GM 写入经 socket 委托并在 GM 端重读最新值与复核权限；
 *   禁止通过 socket 传递回调函数。
 */
import { xjzlSocket } from "../socket-client.mjs";
import { assertNoSyncScriptWrite } from "../utils/sync-script-guard.mjs";
import {
  COUNTER_RESETS,
  COUNTER_SCOPES,
  applyConfigPatch,
  applyDeclarativeMutation,
  buildCounterUpdates,
  buildInitialCounterRecord,
  buildStorageId,
  clampCounterNumber,
  cloneCounterValue,
  deepEqualJson,
  defaultInitialForType,
  getEffectScopeKey,
  inferCounterType,
  isPlainObject,
  normalizeBounds,
  parseStoredCounterRecord,
  resolveCounterSource,
  restoreRecordDefaults,
  sanitizeJsonValue,
  stripUndefinedFields,
  validateAndNormalizeValue,
  validateBusinessKey,
  validateCastId,
  validateScopeId,
  validateStorageId
} from "../utils/counter-utils.mjs";

/** 按实际 Actor UUID 串行化的权威写入队列（活动 GM 与单机本地共用同一队列） */
const actorCounterQueues = new Map();

/** 记录单次出招 castId 写入过的目标 Actor UUID，供发卡前中止时一并清理跨目标临时记录（有界避免泄漏） */
const castTouchedActors = new Map();
const MAX_TRACKED_CASTS = 200;

/** 仅限脚本沙盒内部工厂使用的跨目标授权标记，公开 CounterManager.forActor 不暴露此能力 */
const SCRIPT_CROSS_TARGET_SYMBOL = Symbol("xjzl.counter.scriptCrossTarget");

function trackCastActor(castId, actorUuid) {
  if (!castId || !actorUuid) return;
  let set = castTouchedActors.get(castId);
  if (!set) {
    if (castTouchedActors.size >= MAX_TRACKED_CASTS) {
      const oldestKey = castTouchedActors.keys().next().value;
      if (oldestKey !== undefined) castTouchedActors.delete(oldestKey);
    }
    set = new Set();
    castTouchedActors.set(castId, set);
  }
  set.add(actorUuid);
}

function consumeTrackedCastActors(castId) {
  if (!castId) return [];
  const set = castTouchedActors.get(castId);
  castTouchedActors.delete(castId);
  return set ? [...set] : [];
}

/** 允许使用角色计数器的 Actor 类型（明确排除 container 等其他文档） */
const SUPPORTED_ACTOR_TYPES = new Set(["character", "npc", "creature"]);

/** 允许通过脚本跨目标委托执行的自动化操作白名单 */
const CROSS_TARGET_ALLOWED_OPS = new Set([
  "set",
  "add",
  "addDetailed",
  "toggle",
  "mutate",
  "reset",
  "remove",
  "removeByCastId"
]);

/** 构造带错误码的计数器错误 */
function createCounterError(message, code = "COUNTER_ERROR", name = "Error") {
  const err = new Error(message);
  err.name = name;
  err.code = code;
  return err;
}

/** 序列化错误信封（供 socket 传输） */
function wrapSocketError(err) {
  return {
    ok: false,
    error: {
      name: err?.name || "Error",
      message: err?.message || String(err),
      code: err?.code || "COUNTER_ERROR"
    }
  };
}

/** 解包 socket 结果信封；失败时显式抛错，不假成功 */
function unwrapSocketResult(envelope) {
  if (!envelope || typeof envelope !== "object" || !Object.hasOwn(envelope, "ok")) {
    throw createCounterError("XJZL | 计数器 GM 委托返回了无效响应", "INVALID_RESPONSE");
  }
  if (!envelope.ok) {
    const info = envelope.error || {};
    throw createCounterError(info.message || "XJZL | 计数器操作失败", info.code || "COUNTER_ERROR", info.name || "Error");
  }
  return envelope.result;
}

/** 序列化任意目标为 Actor 文档（同步，仅接受支持的角色/NPC/野兽 Actor 或其 Token） */
function resolveActorSync(target) {
  if (!target) return null;
  const actor = target.documentName === "Actor"
    ? target
    : (target.actor?.documentName === "Actor" ? target.actor : (target.actor ?? target));
  if (!actor || typeof actor !== "object") return null;
  if (actor.documentName && actor.documentName !== "Actor") return null;
  if (actor.type && !SUPPORTED_ACTOR_TYPES.has(actor.type)) return null;
  if (!actor.system && actor.documentName !== "Actor") return null;
  return actor;
}

/** 校验并解析写入目标 Actor（仅接受 character/npc/creature 及其 Token） */
function requireWritableActor(target) {
  if (!target) {
    throw createCounterError("XJZL | 计数器操作缺少有效的目标角色", "INVALID_TARGET", "TypeError");
  }
  const actor = target.documentName === "Actor"
    ? target
    : (target.actor?.documentName === "Actor" ? target.actor : (target.actor ?? target));
  if (!actor || typeof actor !== "object") {
    throw createCounterError("XJZL | 计数器操作目标不是有效的角色文档", "INVALID_TARGET", "TypeError");
  }
  if (actor.documentName && actor.documentName !== "Actor") {
    throw createCounterError("XJZL | 计数器操作目标必须是 Actor 文档", "INVALID_TARGET", "TypeError");
  }
  if (actor.type === "container") {
    throw createCounterError("XJZL | 物资容器不支持角色计数器", "CONTAINER_UNSUPPORTED", "TypeError");
  }
  if (!SUPPORTED_ACTOR_TYPES.has(actor.type)) {
    throw createCounterError(`XJZL | 不支持的角色类型: ${String(actor.type)}`, "INVALID_TARGET", "TypeError");
  }
  if (!actor.uuid || typeof actor.uuid !== "string") {
    throw createCounterError("XJZL | 目标角色缺少有效 UUID", "INVALID_TARGET", "TypeError");
  }
  return actor;
}

/** 在排队执行时以 Foundry 全局解析出的最新文档为准；已删除目标绝不回退旧引用 */
async function resolveLatestActor(actorUuid, fallbackActor = null) {
  if (typeof globalThis.fromUuid === "function" && actorUuid) {
    const doc = await globalThis.fromUuid(actorUuid);
    if (!doc) return null;
    const actor = doc.documentName === "Token" ? doc.actor : doc;
    if (!actor || actor.documentName !== "Actor") return null;
    return SUPPORTED_ACTOR_TYPES.has(actor.type) ? actor : null;
  }
  return fallbackActor;
}

/** 按单键读取并解析 Actor 的计数器记录（识别 JSON 字符串与墓碑） */
function getCounterEntry(actor, id) {
  const raw = actor?.system?.counters;
  if (!isPlainObject(raw) || !Object.hasOwn(raw, id)) return undefined;
  return parseStoredCounterRecord(raw[id]);
}

/** 从 Actor 读取已解析的全部有效计数器字典（跳过墓碑，只读安全访问） */
function getCounterMap(actor) {
  const raw = actor?.system?.counters;
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    const parsed = parseStoredCounterRecord(entry);
    if (parsed) out[id] = parsed;
  }
  return out;
}

/**
 * 收集非链接合成 Token 删除变更中继承自基础 Actor 的 ID 集合。
 * 仅对这些 ID 写入墓碑字符串，避免 ActorDelta.applyDelta 重新继承基础 Actor 的旧记录；
 * Token 自有临时记录（如 castId）仍走 ForcedDeletion，不留多余墓碑。
 */
function collectBaseInheritedDeletionIds(actor, changes) {
  if (!actor?.isToken || actor.token?.actorLink === true) return null;
  const hasDeletion = changes.some(c => !c.next);
  if (!hasDeletion) return null;
  const baseCounters = actor.token?.baseActor?.system?.counters
    ?? globalThis.game?.actors?.get?.(actor.token?.actorId)?.system?.counters;
  if (!isPlainObject(baseCounters)) return null;
  const ids = new Set();
  for (const { id, next } of changes) {
    if (next) continue;
    if (Object.hasOwn(baseCounters, id) && parseStoredCounterRecord(baseCounters[id])) {
      ids.add(id);
    }
  }
  return ids.size > 0 ? ids : null;
}

/** 按 Actor UUID 串行排队 */
function enqueueActorTask(actorUuid, task) {
  const previous = actorCounterQueues.get(actorUuid) || Promise.resolve();
  const current = previous
    .catch(err => {
      console.error(`XJZL | 计数器队列前序任务失败 [${actorUuid}]:`, err);
    })
    .then(task);
  let queued;
  queued = current.finally(() => {
    if (actorCounterQueues.get(actorUuid) === queued) actorCounterQueues.delete(actorUuid);
  });
  actorCounterQueues.set(actorUuid, queued);
  return queued;
}

/** 判断某个文档是否是 Item 实例 */
function isItemLike(doc) {
  if (!doc) return false;
  if (doc.documentName === "Item") return true;
  return typeof globalThis.Item === "function" && doc instanceof globalThis.Item;
}

/** 判断某个文档是否是 ActiveEffect 实例 */
function isEffectLike(doc) {
  if (!doc) return false;
  if (doc.documentName === "ActiveEffect") return true;
  return typeof globalThis.ActiveEffect === "function" && doc instanceof globalThis.ActiveEffect;
}

/** 校验 Item/Effect 实例是否属于目标 Actor，并返回实例 ID */
function resolveInstanceScopeId(scope, targetActor, options = {}, boundContext = null) {
  if (scope === "actor") return undefined;

  if (scope === "item") {
    if (options.item) {
      if (!isItemLike(options.item) || !options.item.id) {
        throw createCounterError("XJZL | options.item 必须是有效的物品实例", "INVALID_SCOPE", "TypeError");
      }
      if (options.item.parent?.uuid && targetActor?.uuid && options.item.parent.uuid !== targetActor.uuid) {
        throw createCounterError("XJZL | 指定的物品实例不属于目标角色", "SCOPE_MISMATCH", "RangeError");
      }
      return validateScopeId(options.item.id, "item");
    }
    if (options.scopeId !== undefined) {
      return validateScopeId(options.scopeId, "item");
    }
    if (boundContext?.source && isItemLike(boundContext.source) && boundContext.source.id) {
      if (boundContext.source.parent?.uuid && targetActor?.uuid && boundContext.source.parent.uuid !== targetActor.uuid) {
        throw createCounterError(
          "XJZL | 当前脚本物品不属于目标角色，跨目标使用 scope=\"item\" 请显式传入目标物品或改用 scope=\"actor\"",
          "SCOPE_MISMATCH",
          "RangeError"
        );
      }
      return validateScopeId(boundContext.source.id, "item");
    }
    throw createCounterError("XJZL | scope=\"item\" 必须绑定物品脚本来源或显式传入 item / scopeId", "INVALID_SCOPE", "TypeError");
  }

  if (scope === "effect") {
    if (options.effect) {
      if (!isEffectLike(options.effect) || !options.effect.id) {
        throw createCounterError("XJZL | options.effect 必须是有效的 ActiveEffect 实例", "INVALID_SCOPE", "TypeError");
      }
      const effectOwnerUuid = options.effect.parent?.documentName === "Actor"
        ? options.effect.parent.uuid
        : options.effect.parent?.parent?.uuid;
      if (effectOwnerUuid && targetActor?.uuid && effectOwnerUuid !== targetActor.uuid) {
        throw createCounterError("XJZL | 指定的 AE 实例不属于目标角色", "SCOPE_MISMATCH", "RangeError");
      }
      return getEffectScopeKey(options.effect);
    }
    if (options.scopeId !== undefined) {
      return validateScopeId(options.scopeId, "effect");
    }
    if (boundContext?.source && isEffectLike(boundContext.source) && (boundContext.source.uuid || boundContext.source.id)) {
      const effectOwnerUuid = boundContext.source.parent?.documentName === "Actor"
        ? boundContext.source.parent.uuid
        : boundContext.source.parent?.parent?.uuid;
      if (effectOwnerUuid && targetActor?.uuid && effectOwnerUuid !== targetActor.uuid) {
        throw createCounterError(
          "XJZL | 当前 AE 不属于目标角色，跨目标使用 scope=\"effect\" 请显式传入目标 AE 或改用 scope=\"actor\"",
          "SCOPE_MISMATCH",
          "RangeError"
        );
      }
      return getEffectScopeKey(boundContext.source);
    }
    throw createCounterError("XJZL | scope=\"effect\" 必须绑定 AE 脚本来源或显式传入 effect / scopeId", "INVALID_SCOPE", "TypeError");
  }

  throw createCounterError(`XJZL | 不支持的计数器作用域: ${String(scope)}`, "INVALID_SCOPE", "TypeError");
}

/**
 * 解析逻辑定位并生成安全存储 ID。
 * options.id 优先（用于按存储 ID 精确管理自定义或已有记录）。
 */
function resolveLocator(targetActor, keyOrId, options = {}, boundContext = null, { allowEmptyKey = false } = {}) {
  if (options?.id) {
    const id = validateStorageId(options.id);
    return { id, byId: true };
  }
  if (allowEmptyKey && (keyOrId === undefined || keyOrId === null || keyOrId === "")) {
    return { id: undefined, byId: false };
  }
  const normalizedKey = validateBusinessKey(keyOrId);
  const scope = options?.scope ?? "actor";
  if (!COUNTER_SCOPES.includes(scope)) {
    throw createCounterError(`XJZL | 不支持的计数器作用域: ${String(scope)}`, "INVALID_SCOPE", "TypeError");
  }
  const scopeId = resolveInstanceScopeId(scope, targetActor, options, boundContext);
  const castId = validateCastId(options?.castId);
  const id = buildStorageId({ scope, scopeId, key: normalizedKey, castId, custom: false });
  return { id, byId: false, key: normalizedKey, scope, scopeId, castId };
}

/** 从 options 提取可序列化的首次创建定义（过滤掉不可序列化字段及定位对象） */
function extractDefinitionOptions(options = {}, boundContext = null) {
  const source = resolveCounterSource(
    boundContext?.source ?? null,
    boundContext?.contextData ?? null,
    options.source
  );
  const def = {};
  if (options.name !== undefined) def.name = options.name;
  if (options.type !== undefined) def.type = options.type;
  if (options.initial !== undefined) def.initial = sanitizeJsonValue(options.initial, "initial");
  if (options.min !== undefined) def.min = options.min;
  if (options.max !== undefined) def.max = options.max;
  if (options.reset !== undefined) def.reset = options.reset;
  if (options.display !== undefined) def.display = options.display;
  if (options.description !== undefined) def.description = options.description;
  if (options.choices !== undefined) def.choices = sanitizeJsonValue(options.choices, "choices");
  if (options.itemType !== undefined) def.itemType = options.itemType;
  if (options.fieldLabels !== undefined) def.fieldLabels = sanitizeJsonValue(options.fieldLabels, "fieldLabels");
  if (source !== undefined) def.source = sanitizeJsonValue(source, "source");
  return def;
}

/** 对绑定上下文的 options 解析实际目标角色 */
function resolveTargetFromOptions(defaultActor, options) {
  if (options?.target !== undefined) return options.target;
  if (options?.actor !== undefined) return options.actor;
  return defaultActor;
}

/** 构造对外返回的完整记录副本（附带存储 id） */
function formatRecord(id, record) {
  if (!record || !isPlainObject(record)) return undefined;
  return { id, ...cloneCounterValue(record) };
}

/** 检查指定用户是否拥有该 Actor 的 OWNER 权限（严禁使用反映当前客户端 game.user 的 doc.isOwner） */
function userOwnsActor(actor, user) {
  if (!actor || !user) return false;
  if (user.isGM) return true;
  return actor.testUserPermission?.(user, "OWNER") === true;
}

/** 权威端核对绑定物品/AE 实例仍存在且归属于目标角色，防止延迟写入重建孤立记录 */
function assertScopeInstanceExists(actor, scope, scopeId) {
  if (scope === "actor" || !scopeId) return;
  if (scope === "item") {
    if (actor.items && typeof actor.items.get === "function" && !actor.items.get(scopeId)) {
      throw createCounterError("XJZL | 绑定的物品实例已不存在，已取消写入", "INSTANCE_NOT_FOUND");
    }
    return;
  }
  if (scope === "effect") {
    const hasCollection = actor.effects || actor.items;
    if (!hasCollection) return;
    if (actor.effects) {
      for (const effect of actor.effects) {
        if (effect && getEffectScopeKey(effect) === scopeId) return;
      }
    }
    if (actor.items) {
      for (const item of actor.items) {
        for (const effect of item?.effects ?? []) {
          if (effect && getEffectScopeKey(effect) === scopeId) return;
        }
      }
    }
    throw createCounterError("XJZL | 绑定的 AE 实例已不存在，已取消写入", "INSTANCE_NOT_FOUND");
  }
}

/**
 * 在本地/GM 端严格按实际发送者复核操作权限。
 * GM 端严禁读取 document.isOwner（其内部绑定的是 GM 自己的 game.user）。
 */
async function assertActorWritePermission(targetActor, user, payload) {
  if (!user) {
    throw createCounterError("XJZL | 无法识别计数器操作用户", "PERMISSION_DENIED");
  }
  if (userOwnsActor(targetActor, user)) return;

  // 非拥有者仅允许来自脚本沙盒的自动化跨目标写入（拒绝自定义管理/配置/批量、其他角色物品私有计数及真实自定义记录）
  if (
    payload?.allowCrossTarget === true
    && CROSS_TARGET_ALLOWED_OPS.has(payload.op)
    && payload.custom !== true
    && payload.scope !== "item"
    && typeof payload.originActorUuid === "string"
    && payload.originActorUuid
  ) {
    if (typeof payload.id === "string" && payload.id.startsWith("c_")) {
      throw createCounterError("XJZL | 无权限修改其他角色的自定义计数器", "PERMISSION_DENIED");
    }
    if (payload.id) {
      const existing = getCounterEntry(targetActor, payload.id);
      if (existing?.custom === true || existing?.scope === "item") {
        throw createCounterError("XJZL | 无权限修改其他角色的自定义或物品专属计数器", "PERMISSION_DENIED");
      }
    }
    const originActor = await resolveLatestActor(payload.originActorUuid, null);
    if (originActor && SUPPORTED_ACTOR_TYPES.has(originActor.type) && userOwnsActor(originActor, user)) {
      return;
    }
  }

  throw createCounterError(`XJZL | 没有权限修改角色「${targetActor.name}」的计数器`, "PERMISSION_DENIED");
}

/**
 * 在目标 Actor 的最新数据上执行单个操作并返回 { changes, result }。
 * 纯数据变更，不触发外部脚本/ask，杜绝锁内重入。
 */
/** 校验权威队列内的编辑基线（仅在调用方显式传入 expectedRecord 时启用） */
function assertExpectedRecord(id, existing, expectedRecord) {
  if (expectedRecord === undefined) return;
  const current = formatRecord(id, existing);
  if (!deepEqualJson(current ?? null, expectedRecord ?? null)) {
    throw createCounterError(
      "XJZL | 该记录已被其他客户端更新，当前编辑未提交。请重新读取后再保存。",
      "CONFLICT"
    );
  }
}

function computeCounterOperation(actor, payload) {
  const { op } = payload;
  const getExisting = id => getCounterEntry(actor, id);

  // 按逻辑键定位的写入在权威端重算存储 ID，防止伪造或错配客户端传入的 id
  const resolveAuthoritativeId = () => {
    const clientId = validateStorageId(payload.id);
    if (payload.key !== undefined) {
      const expectedId = buildStorageId({
        scope: payload.scope || "actor",
        scopeId: payload.scopeId,
        key: payload.key,
        castId: payload.castId,
        custom: false
      });
      if (clientId !== expectedId) {
        throw createCounterError(`XJZL | 计数器存储 ID 与逻辑身份不一致: ${clientId}`, "INVALID_ID", "TypeError");
      }
      return expectedId;
    }
    return clientId;
  };

  if (op === "set") {
    const id = resolveAuthoritativeId();
    const existing = getExisting(id);
    assertExpectedRecord(id, existing, payload.expectedRecord);
    const value = sanitizeJsonValue(payload.value, "value");
    if (existing) {
      const normalized = validateAndNormalizeValue(existing.type, value, existing, { clamp: existing.type === "number" });
      if (deepEqualJson(existing.value, normalized)) {
        return { changes: [], result: cloneCounterValue(normalized) };
      }
      const next = stripUndefinedFields({
        ...cloneCounterValue(existing),
        value: cloneCounterValue(normalized)
      });
      return {
        changes: [{ id, prev: existing, next }],
        result: cloneCounterValue(normalized)
      };
    }
    const def = payload.def || {};
    assertScopeInstanceExists(actor, payload.scope || "actor", payload.scopeId);
    const record = buildInitialCounterRecord({
      ...def,
      key: payload.key,
      scope: payload.scope || "actor",
      scopeId: payload.scopeId,
      castId: payload.castId,
      custom: false,
      value
    });
    return {
      changes: [{ id, prev: undefined, next: record }],
      result: cloneCounterValue(record.value)
    };
  }

  if (op === "add" || op === "addDetailed") {
    const id = resolveAuthoritativeId();
    const delta = payload.delta;
    if (typeof delta !== "number" || !Number.isFinite(delta)) {
      throw createCounterError("XJZL | 计数器 add 的 delta 必须是有限数值", "INVALID_VALUE", "TypeError");
    }
    const existing = getExisting(id);
    if (existing) {
      if (existing.type !== "number") {
        throw createCounterError(`XJZL | 计数器「${existing.name || existing.key}」不是数值型，无法执行 add`, "TYPE_MISMATCH", "TypeError");
      }
      const before = typeof existing.value === "number" && Number.isFinite(existing.value)
        ? existing.value
        : (typeof existing.initial === "number" ? existing.initial : 0);
      const after = clampCounterNumber(before + delta, existing);
      if (after === before) {
        return { changes: [], result: op === "addDetailed" ? { before, after } : after };
      }
      const next = stripUndefinedFields({ ...cloneCounterValue(existing), value: after });
      return {
        changes: [{ id, prev: existing, next }],
        result: op === "addDetailed" ? { before, after } : after
      };
    }
    const def = payload.def || {};
    assertScopeInstanceExists(actor, payload.scope || "actor", payload.scopeId);
    const bounds = normalizeBounds({ min: def.min, max: def.max });
    const startRaw = def.initial !== undefined ? def.initial : 0;
    if (typeof startRaw !== "number" || !Number.isFinite(startRaw)) {
      throw createCounterError("XJZL | 数值型计数器 initial 必须是有限数值", "INVALID_VALUE", "TypeError");
    }
    const before = clampCounterNumber(startRaw, bounds);
    const after = clampCounterNumber(before + delta, bounds);
    const record = buildInitialCounterRecord({
      ...def,
      key: payload.key,
      scope: payload.scope || "actor",
      scopeId: payload.scopeId,
      castId: payload.castId,
      custom: false,
      type: "number",
      initial: before,
      value: after
    });
    return {
      changes: [{ id, prev: undefined, next: record }],
      result: op === "addDetailed" ? { before, after } : after
    };
  }

  if (op === "toggle") {
    const id = resolveAuthoritativeId();
    const existing = getExisting(id);
    if (existing) {
      if (existing.type !== "boolean") {
        throw createCounterError(`XJZL | 计数器「${existing.name || existing.key}」不是布尔型，无法执行 toggle`, "TYPE_MISMATCH", "TypeError");
      }
      const after = !Boolean(existing.value);
      const next = stripUndefinedFields({ ...cloneCounterValue(existing), value: after });
      return {
        changes: [{ id, prev: existing, next }],
        result: after
      };
    }
    const def = payload.def || {};
    assertScopeInstanceExists(actor, payload.scope || "actor", payload.scopeId);
    const start = def.initial !== undefined ? Boolean(def.initial) : false;
    const after = !start;
    const record = buildInitialCounterRecord({
      ...def,
      key: payload.key,
      scope: payload.scope || "actor",
      scopeId: payload.scopeId,
      castId: payload.castId,
      custom: false,
      type: "boolean",
      initial: start,
      value: after
    });
    return {
      changes: [{ id, prev: undefined, next: record }],
      result: after
    };
  }

  if (op === "mutate") {
    const id = resolveAuthoritativeId();
    const existing = getExisting(id);
    let baseRecord = existing;
    let isNew = false;
    if (!baseRecord) {
      isNew = true;
      const def = payload.def || {};
      assertScopeInstanceExists(actor, payload.scope || "actor", payload.scopeId);
      const inferred = def.type || (["setProp", "addProp", "deleteProp"].includes(payload.mutation?.op) ? "object" : "array");
      if (inferred !== "array" && inferred !== "object") {
        throw createCounterError(`XJZL | mutate 仅适用于 array 或 object 类型计数器`, "TYPE_MISMATCH", "TypeError");
      }
      baseRecord = buildInitialCounterRecord({
        ...def,
        key: payload.key,
        scope: payload.scope || "actor",
        scopeId: payload.scopeId,
        castId: payload.castId,
        custom: false,
        type: inferred,
        initial: def.initial !== undefined ? def.initial : defaultInitialForType(inferred)
      });
    }
    const mutated = applyDeclarativeMutation(baseRecord, payload.mutation);
    const result = {
      value: cloneCounterValue(mutated.nextValue),
      changed: mutated.changed,
      before: cloneCounterValue(mutated.before),
      ...(Object.hasOwn(mutated, "removed") ? { removed: cloneCounterValue(mutated.removed) } : {})
    };
    if (!isNew && !mutated.changed) {
      return { changes: [], result };
    }
    const next = stripUndefinedFields({
      ...cloneCounterValue(baseRecord),
      value: cloneCounterValue(mutated.nextValue)
    });
    return {
      changes: [{ id, prev: isNew ? undefined : existing, next }],
      result
    };
  }

  if (op === "configure") {
    const id = validateStorageId(payload.id);
    const existing = getExisting(id);
    assertExpectedRecord(id, existing, payload.expectedRecord);
    if (!existing) {
      throw createCounterError("XJZL | 目标计数器不存在，无法修改配置", "NOT_FOUND");
    }
    const next = applyConfigPatch(existing, payload.patch);
    if (deepEqualJson(existing, next)) {
      return { changes: [], result: formatRecord(id, existing) };
    }
    return {
      changes: [{ id, prev: existing, next }],
      result: formatRecord(id, next)
    };
  }

  if (op === "restoreDefaults") {
    const id = validateStorageId(payload.id);
    const existing = getExisting(id);
    if (!existing) return { changes: [], result: undefined };
    if (!existing.defaults || !isPlainObject(existing.defaults) || Object.keys(existing.defaults).length === 0) {
      return { changes: [], result: formatRecord(id, existing) };
    }
    const next = restoreRecordDefaults(existing);
    return {
      changes: [{ id, prev: existing, next }],
      result: formatRecord(id, next)
    };
  }

  if (op === "reset") {
    const id = validateStorageId(payload.id);
    const existing = getExisting(id);
    if (!existing) return { changes: [], result: undefined };
    const nextVal = existing.initial !== undefined
      ? cloneCounterValue(existing.initial)
      : defaultInitialForType(existing.type);
    const normalized = validateAndNormalizeValue(existing.type, nextVal, existing, { clamp: existing.type === "number" });
    if (deepEqualJson(existing.value, normalized)) {
      return { changes: [], result: cloneCounterValue(normalized) };
    }
    const next = stripUndefinedFields({
      ...cloneCounterValue(existing),
      value: cloneCounterValue(normalized)
    });
    return {
      changes: [{ id, prev: existing, next }],
      result: cloneCounterValue(normalized)
    };
  }

  if (op === "remove") {
    const id = validateStorageId(payload.id);
    const existing = getExisting(id);
    if (!existing) return { changes: [], result: false };
    return {
      changes: [{ id, prev: existing, next: null }],
      result: true
    };
  }

  if (op === "createCustom") {
    const spec = payload.spec || {};
    const id = validateStorageId(payload.id || buildStorageId({ custom: true }));
    if (getExisting(id)) {
      throw createCounterError(`XJZL | 自定义计数器 ID 已存在: ${id}`, "ALREADY_EXISTS");
    }
    const businessKey = spec.key || id;
    const type = inferCounterType(spec.value !== undefined ? spec.value : spec.initial, spec);
    const record = buildInitialCounterRecord({
      ...spec,
      key: businessKey,
      scope: "actor",
      scopeId: undefined,
      castId: undefined,
      custom: true,
      type
    });
    return {
      changes: [{ id, prev: undefined, next: record }],
      result: formatRecord(id, record)
    };
  }

  if (op === "batch") {
    const ops = Array.isArray(payload.operations) ? payload.operations : [];
    const changes = [];
    const succeeded = [];
    const failed = [];
    const seenIds = new Set();
    for (const item of ops) {
      if (!isPlainObject(item) || typeof item.id !== "string" || typeof item.action !== "string") {
        failed.push({ id: item?.id ?? null, action: item?.action ?? null, message: "无效的批量操作项" });
        continue;
      }
      let id;
      try {
        id = validateStorageId(item.id);
      } catch (err) {
        failed.push({ id: item.id, action: item.action, message: err.message });
        continue;
      }
      if (seenIds.has(id)) {
        failed.push({ id, action: item.action, message: "同一批次中存在重复的计数器 ID" });
        continue;
      }
      seenIds.add(id);
      const existing = getExisting(id);
      if (!existing) {
        failed.push({ id, action: item.action, message: "计数器记录不存在" });
        continue;
      }
      if (item.action === "reset") {
        const nextVal = existing.initial !== undefined
          ? cloneCounterValue(existing.initial)
          : defaultInitialForType(existing.type);
        const normalized = validateAndNormalizeValue(existing.type, nextVal, existing, { clamp: existing.type === "number" });
        if (deepEqualJson(existing.value, normalized)) {
          succeeded.push({ id, action: "reset", value: cloneCounterValue(normalized), unchanged: true });
          continue;
        }
        const next = stripUndefinedFields({ ...cloneCounterValue(existing), value: cloneCounterValue(normalized) });
        changes.push({ id, prev: existing, next });
        succeeded.push({ id, action: "reset", value: cloneCounterValue(normalized) });
      } else if (item.action === "remove") {
        changes.push({ id, prev: existing, next: null });
        succeeded.push({ id, action: "remove" });
      } else {
        failed.push({ id, action: item.action, message: `不支持的批量操作: ${item.action}` });
      }
    }
    return { changes, result: { succeeded, failed } };
  }

  if (op === "removeByScope") {
    const scope = payload.scope;
    const scopeIds = Array.isArray(payload.scopeIds) ? new Set(payload.scopeIds) : new Set([payload.scopeId]);
    if (scope !== "item" && scope !== "effect") {
      throw createCounterError(`XJZL | removeByScope 仅支持 item 或 effect`, "INVALID_SCOPE", "TypeError");
    }
    const changes = [];
    for (const [id, record] of Object.entries(getCounterMap(actor))) {
      if (!isPlainObject(record)) continue;
      if (record.scope === scope && scopeIds.has(record.scopeId)) {
        changes.push({ id, prev: record, next: null });
      }
    }
    return { changes, result: changes.length };
  }

  if (op === "removeByCastId") {
    const castId = validateCastId(payload.castId);
    if (!castId) return { changes: [], result: 0 };
    const skipItemScope = payload.crossTargetOnly === true;
    const changes = [];
    for (const [id, record] of Object.entries(getCounterMap(actor))) {
      if (!isPlainObject(record) || record.custom === true) continue;
      if (skipItemScope && record.scope === "item") continue;
      if (record.castId === castId) {
        changes.push({ id, prev: record, next: null });
      }
    }
    return { changes, result: changes.length };
  }

  if (op === "resetByTiming") {
    const timing = payload.timing;
    if (!COUNTER_RESETS.includes(timing) || timing === "manual") {
      throw createCounterError(`XJZL | 无效的阶段重置时机: ${String(timing)}`, "INVALID_TIMING", "TypeError");
    }
    const changes = [];
    const failedKeys = [];
    for (const [id, record] of Object.entries(getCounterMap(actor))) {
      if (!isPlainObject(record) || record.reset !== timing) continue;
      const nextVal = record.initial !== undefined
        ? cloneCounterValue(record.initial)
        : defaultInitialForType(record.type);
      let normalized;
      try {
        normalized = validateAndNormalizeValue(record.type, nextVal, record, { clamp: record.type === "number" });
      } catch (err) {
        console.error(`XJZL | 阶段重置跳过异常计数器 [${actor.name}] [${record.key}]:`, err);
        failedKeys.push(record.name || record.key || id);
        continue;
      }
      if (deepEqualJson(record.value, normalized)) continue;
      const next = stripUndefinedFields({ ...cloneCounterValue(record), value: cloneCounterValue(normalized) });
      changes.push({ id, prev: record, next });
    }
    const partialError = failedKeys.length > 0
      ? createCounterError(`XJZL | 以下计数器重置校验失败: ${failedKeys.join("、")}`, "RESET_PARTIAL_FAILURE")
      : null;
    return { changes, result: changes.length, partialError };
  }

  throw createCounterError(`XJZL | 不支持的计数器操作: ${String(op)}`, "UNKNOWN_OP", "TypeError");
}

/** 在权威队列内执行并提交单次计数器更新 */
async function executeAuthoritative(actorUuid, payload, user, fallbackActor = null) {
  return enqueueActorTask(actorUuid, async () => {
    const actor = await resolveLatestActor(actorUuid, fallbackActor);
    if (!actor || actor.type === "container") {
      throw createCounterError("XJZL | 目标角色不存在或不支持计数器", "INVALID_TARGET");
    }
    await assertActorWritePermission(actor, user, payload);
    const effectivePayload = (!userOwnsActor(actor, user) && payload.op === "removeByCastId")
      ? { ...payload, crossTargetOnly: true }
      : payload;
    const { changes, result, partialError } = computeCounterOperation(actor, effectivePayload);
    if (changes.length > 0) {
      const baseInheritedIds = collectBaseInheritedDeletionIds(actor, changes);
      const updateData = buildCounterUpdates(changes, { baseInheritedIds });
      const updated = await actor.update(updateData);
      if (updated === null || updated === false || updated === undefined) {
        throw createCounterError(`XJZL | 计数器更新被取消或未生效 [${actor.name}]`, "UPDATE_ABORTED");
      }
    }
    if (partialError) throw partialError;
    return result;
  });
}

/**
 * 供 socket.mjs 注册的 GM 端计数器操作入口。
 * 严格校验发送者身份、活动 GM、目标文档与操作权限。
 */
export async function _socketCounterOperation(actorUuid, payload) {
  if (!globalThis.game?.users?.activeGM?.isSelf) {
    return wrapSocketError(createCounterError("XJZL | 非活动 GM 不处理计数器事务", "NOT_ACTIVE_GM"));
  }
  const senderId = this?.socketdata?.userId;
  const sender = globalThis.game?.users?.get?.(senderId);
  if (!sender) {
    return wrapSocketError(createCounterError("XJZL | 无法识别发送者用户", "PERMISSION_DENIED"));
  }
  if (typeof actorUuid !== "string" || !actorUuid || !isPlainObject(payload) || typeof payload.op !== "string") {
    return wrapSocketError(createCounterError("XJZL | 非法的计数器事务载荷", "INVALID_PAYLOAD", "TypeError"));
  }
  try {
    const result = await executeAuthoritative(actorUuid, payload, sender, null);
    return { ok: true, result };
  } catch (err) {
    return wrapSocketError(err);
  }
}

/** 内部统一派发器：始终在异步流程开始前同步调用权限/同步脚本防护 */
async function dispatchCounterOperation(targetActor, payload, boundContext = null) {
  const actorUuid = targetActor.uuid;
  const activeGM = globalThis.game?.users?.activeGM ?? null;

  if (activeGM?.isSelf) {
    const result = await executeAuthoritative(actorUuid, payload, globalThis.game.user, targetActor);
    if (payload.castId && payload.op !== "remove" && payload.op !== "removeByCastId") {
      trackCastActor(payload.castId, actorUuid);
    }
    return result;
  }

  if (activeGM) {
    const canCrossTarget = boundContext?.[SCRIPT_CROSS_TARGET_SYMBOL] === true
      && CROSS_TARGET_ALLOWED_OPS.has(payload.op)
      && payload.custom !== true
      && payload.scope !== "item"
      && Boolean(boundContext.actorUuid);
    const wirePayload = canCrossTarget
      ? { ...payload, allowCrossTarget: true, originActorUuid: boundContext.actorUuid }
      : payload;
    if (!targetActor.isOwner && !globalThis.game?.user?.isGM && !canCrossTarget) {
      throw createCounterError(`XJZL | 没有权限修改角色「${targetActor.name}」的计数器`, "PERMISSION_DENIED");
    }
    if (!xjzlSocket) {
      throw createCounterError("XJZL | Socket 未就绪，无法提交计数器修改", "SOCKET_UNAVAILABLE");
    }
    // socketlib 的 executeAsGM 在 GM 本机不会转发；非活动 GM 与玩家统一显式发往 activeGM.id
    const envelope = await xjzlSocket.executeAsUser("counterOperation", activeGM.id, actorUuid, wirePayload);
    const result = unwrapSocketResult(envelope);
    if (payload.castId && payload.op !== "remove" && payload.op !== "removeByCastId") {
      trackCastActor(payload.castId, actorUuid);
    }
    return result;
  }

  // 无在线 GM：仅允许修改本地拥有权限的角色，无权限时明确报错
  if (!targetActor.isOwner && !globalThis.game?.user?.isGM) {
    throw createCounterError(`XJZL | 当前没有在线的 GM，无法修改无权限角色「${targetActor.name}」的计数器`, "NO_ACTIVE_GM");
  }
  const result = await executeAuthoritative(actorUuid, payload, globalThis.game?.user, targetActor);
  if (payload.castId && payload.op !== "remove" && payload.op !== "removeByCastId") {
    trackCastActor(payload.castId, actorUuid);
  }
  return result;
}

/**
 * 角色计数器公开管理器。
 * 公开挂载为 `game.xjzl.api.counters`。
 */
export class CounterManager {
  /* -------------------------------------------- */
  /*  同步只读 API                                 */
  /* -------------------------------------------- */

  /** 同步读取计数器当前值；缺失返回 undefined，不创建记录，复杂值返回副本。 */
  static get(actor, key, options = {}, boundContext = null) {
    const target = resolveActorSync(resolveTargetFromOptions(actor, options));
    if (!target) return undefined;
    let locator;
    try {
      locator = resolveLocator(target, key, options, boundContext);
    } catch {
      return undefined;
    }
    const entry = getCounterEntry(target, locator.id);
    if (!entry) return undefined;
    return cloneCounterValue(entry.value);
  }

  /** 同步判断计数器记录是否存在（区分不存在与 0/false/空串/null）。 */
  static has(actor, key, options = {}, boundContext = null) {
    const target = resolveActorSync(resolveTargetFromOptions(actor, options));
    if (!target) return false;
    let locator;
    try {
      locator = resolveLocator(target, key, options, boundContext);
    } catch {
      return false;
    }
    return Boolean(getCounterEntry(target, locator.id));
  }

  /** 同步读取完整计数器记录副本（含 id 与元信息）；缺失返回 undefined。 */
  static getRecord(actor, key, options = {}, boundContext = null) {
    const target = resolveActorSync(resolveTargetFromOptions(actor, options));
    if (!target) return undefined;
    let locator;
    try {
      locator = resolveLocator(target, key, options, boundContext);
    } catch {
      return undefined;
    }
    const entry = getCounterEntry(target, locator.id);
    return formatRecord(locator.id, entry);
  }

  /** 同步列出满足筛选条件的计数器记录副本数组。 */
  static list(actor, options = {}, boundContext = null) {
    const target = resolveActorSync(resolveTargetFromOptions(actor, options));
    if (!target) return [];
    const map = getCounterMap(target);
    let expectedScopeId;
    if (options.scope && options.scope !== "actor" && (options.item || options.effect || options.scopeId !== undefined || boundContext?.source)) {
      try {
        expectedScopeId = resolveInstanceScopeId(options.scope, target, options, boundContext);
      } catch {
        return [];
      }
    }
    const out = [];
    for (const [id, entry] of Object.entries(map)) {
      if (!isPlainObject(entry)) continue;
      if (options.scope !== undefined && entry.scope !== options.scope) continue;
      if (expectedScopeId !== undefined && entry.scopeId !== expectedScopeId) continue;
      if (options.scopeId !== undefined && entry.scopeId !== options.scopeId) continue;
      if (options.castId !== undefined && entry.castId !== options.castId) continue;
      if (options.custom !== undefined && Boolean(entry.custom) !== Boolean(options.custom)) continue;
      if (options.reset !== undefined && entry.reset !== options.reset) continue;
      if (options.display !== undefined && entry.display !== options.display) continue;
      if (options.keyPrefix !== undefined && (typeof entry.key !== "string" || !entry.key.startsWith(options.keyPrefix))) continue;
      out.push(formatRecord(id, entry));
    }
    return out;
  }

  /* -------------------------------------------- */
  /*  异步写入 API（入口必须保持同步以先执行防护）  */
  /* -------------------------------------------- */

  /** 设置计数器值；首次写入保存定义，后续写入保留玩家配置。返回实际保存值。 */
  static set(actor, key, value, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.set", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const def = extractDefinitionOptions(options, boundContext);
    const payload = {
      op: "set",
      id: locator.id,
      ...(locator.byId ? {} : { key: locator.key, scope: locator.scope, scopeId: locator.scopeId, castId: locator.castId }),
      value: sanitizeJsonValue(value, "value"),
      ...(options.expectedRecord !== undefined ? { expectedRecord: sanitizeJsonValue(options.expectedRecord, "expectedRecord") } : {}),
      def
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 原子增减数值型计数器；缺失时从 initial 或 0 起算并按边界截断。返回提交后数值。 */
  static add(actor, key, delta, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.add", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    if (typeof delta !== "number" || !Number.isFinite(delta)) {
      throw createCounterError("XJZL | 计数器 add 的 delta 必须是有限数值", "INVALID_VALUE", "TypeError");
    }
    const def = extractDefinitionOptions(options, boundContext);
    const payload = {
      op: "add",
      id: locator.id,
      ...(locator.byId ? {} : { key: locator.key, scope: locator.scope, scopeId: locator.scopeId, castId: locator.castId }),
      delta,
      def
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 原子增减并返回 { before, after }，供需判断是否本次抵达上限的脚本使用。 */
  static addDetailed(actor, key, delta, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.addDetailed", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    if (typeof delta !== "number" || !Number.isFinite(delta)) {
      throw createCounterError("XJZL | 计数器 addDetailed 的 delta 必须是有限数值", "INVALID_VALUE", "TypeError");
    }
    const def = extractDefinitionOptions(options, boundContext);
    const payload = {
      op: "addDetailed",
      id: locator.id,
      ...(locator.byId ? {} : { key: locator.key, scope: locator.scope, scopeId: locator.scopeId, castId: locator.castId }),
      delta,
      def
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 原子切换布尔型计数器开关，返回新值。 */
  static toggle(actor, key, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.toggle", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const def = extractDefinitionOptions(options, boundContext);
    const payload = {
      op: "toggle",
      id: locator.id,
      ...(locator.byId ? {} : { key: locator.key, scope: locator.scope, scopeId: locator.scopeId, castId: locator.castId }),
      def
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /**
   * 对数组/对象型计数器执行可序列化的原子串行变更（append/appendUnique/removeItem/removeAt/setAt/pop/shift/setProp/addProp/deleteProp）。
   * 返回 { value, changed, before, removed? }。
   */
  static mutate(actor, key, operation, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.mutate", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const cleanOp = sanitizeJsonValue(operation, "operation");
    if (!isPlainObject(cleanOp) || typeof cleanOp.op !== "string") {
      throw createCounterError("XJZL | mutate 操作必须是包含 op 字符串的普通对象", "INVALID_OPERATION", "TypeError");
    }
    const def = extractDefinitionOptions(options, boundContext);
    const payload = {
      op: "mutate",
      id: locator.id,
      ...(locator.byId ? {} : { key: locator.key, scope: locator.scope, scopeId: locator.scopeId, castId: locator.castId }),
      mutation: cleanOp,
      def
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 显式修改计数器允许的配置项，拒绝身份字段与无效组合。 */
  static configure(actor, key, patch, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.configure", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const cleanPatch = sanitizeJsonValue(patch, "patch");
    const payload = {
      op: "configure",
      id: locator.id,
      ...(options.expectedRecord !== undefined ? { expectedRecord: sanitizeJsonValue(options.expectedRecord, "expectedRecord") } : {}),
      patch: cleanPatch
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 恢复被 configure 覆盖过的默认配置并清除 defaults。 */
  static restoreDefaults(actor, key, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.restoreDefaults", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const payload = {
      op: "restoreDefaults",
      id: locator.id
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 将计数器恢复为 initial（保留配置）；不存在时不创建并返回 undefined。 */
  static reset(actor, key, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.reset", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const payload = {
      op: "reset",
      id: locator.id
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 删除整条计数器记录；重复删除安全（缺失返回 false）。 */
  static remove(actor, key, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.remove", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const locator = resolveLocator(target, key, options, boundContext);
    const payload = {
      op: "remove",
      id: locator.id
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 创建自定义计数器（自动分配独立 c_ ID，允许重名，不覆盖自动化键）。 */
  static createCustom(actor, spec = {}, options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.createCustom", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const cleanSpec = sanitizeJsonValue(spec, "spec");
    const id = buildStorageId({ custom: true });
    const payload = {
      op: "createCustom",
      id,
      custom: true,
      spec: cleanSpec
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 批量处理明确选中的存储 ID（reset/remove），合并为一次 Actor 更新并反馈失败。 */
  static batch(actor, operations = [], options = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.batch", { document: actor?.name });
    const target = requireWritableActor(resolveTargetFromOptions(actor, options));
    const cleanOps = sanitizeJsonValue(operations, "operations");
    const payload = {
      op: "batch",
      operations: cleanOps
    };
    return dispatchCounterOperation(target, payload, boundContext);
  }

  /** 清理绑定到已删除物品或 AE 实例的计数器记录。 */
  static removeByScope(actor, scope, scopeIdOrIds) {
    assertNoSyncScriptWrite("counters.removeByScope", { document: actor?.name });
    const target = resolveActorSync(actor);
    if (!target || !target.uuid) return Promise.resolve(0);
    const scopeIds = Array.isArray(scopeIdOrIds) ? scopeIdOrIds.filter(Boolean) : (scopeIdOrIds ? [scopeIdOrIds] : []);
    if (scopeIds.length === 0) return Promise.resolve(0);
    const payload = {
      op: "removeByScope",
      scope,
      scopeIds
    };
    return dispatchCounterOperation(target, payload, null);
  }

  /**
   * 清理明确绑定到指定出招标识 castId 的临时计数器记录（不影响长期记录及其他出招）。
   * 传入 `{ includeTrackedTargets: true }` 时一并清理本次出招期间写入过的其他目标角色上的同 castId 记录。
   */
  static removeByCastId(actor, castId, { includeTrackedTargets = false } = {}, boundContext = null) {
    assertNoSyncScriptWrite("counters.removeByCastId", { document: actor?.name });
    const target = resolveActorSync(actor);
    const normalizedCastId = validateCastId(castId);
    if (!normalizedCastId) return Promise.resolve(0);
    if (!includeTrackedTargets) {
      if (!target || !target.uuid) return Promise.resolve(0);
      return dispatchCounterOperation(target, { op: "removeByCastId", castId: normalizedCastId }, boundContext);
    }
    const trackedUuids = consumeTrackedCastActors(normalizedCastId);
    const uuids = new Set(trackedUuids);
    if (target?.uuid) uuids.add(target.uuid);
    if (uuids.size === 0) return Promise.resolve(0);
    const cleanupBound = target?.uuid
      ? { actorUuid: target.uuid, [SCRIPT_CROSS_TARGET_SYMBOL]: true }
      : boundContext;
    return (async () => {
      let total = 0;
      const failedUuids = [];
      for (const uuid of uuids) {
        try {
          const doc = uuid === target?.uuid ? target : await resolveLatestActor(uuid, null);
          if (!doc) continue;
          total += await dispatchCounterOperation(doc, { op: "removeByCastId", castId: normalizedCastId }, cleanupBound);
        } catch (err) {
          failedUuids.push(uuid);
          console.error(`XJZL | 清理出招临时计数器失败 [castId=${normalizedCastId}] [${uuid}]:`, err);
        }
      }
      // 保留失败目标的有限跟踪记录，便于后续重试清理；其余成功目标已从集合中移除。
      if (failedUuids.length > 0) {
        for (const uuid of failedUuids) trackCastActor(normalizedCastId, uuid);
        globalThis.ui?.notifications?.warn?.(
          `出招临时记录（${normalizedCastId}）有 ${failedUuids.length} 个目标清理失败，已保留跟踪信息，请检查控制台或手动清理。`
        );
      }
      return total;
    })();
  }

  /** 按战斗生命周期时机重置该角色所有匹配的计数器（在权威队列内判断是否需要写入）。 */
  static resetByTiming(actor, timing) {
    assertNoSyncScriptWrite("counters.resetByTiming", { document: actor?.name });
    const target = resolveActorSync(actor);
    if (!target || !target.uuid) return Promise.resolve(0);
    return dispatchCounterOperation(target, { op: "resetByTiming", timing }, null);
  }

  /**
   * 构造绑定到指定角色的公开计数器门面对象（供 UI、宏与外部脚本使用，不授予跨目标委托能力）。
   */
  static forActor(actor, context = null) {
    return buildBoundFacade(actor, context, false);
  }
}

/**
 * 构造仅限系统脚本执行器（actor.mjs / item.mjs）使用的绑定门面。
 * 与公开 CounterManager.forActor 分离，防止外部代码通过上下文伪造跨目标委托资格。
 */
export function createScriptCounters(actor, context = null) {
  return buildBoundFacade(actor, context, true);
}

function buildBoundFacade(actor, context, allowCrossTarget) {
  const boundContext = context ? {
    source: context.source ?? null,
    contextData: context.contextData ?? null,
    castId: validateCastId(context.castId),
    trigger: context.trigger ?? null,
    label: context.label ?? null,
    [SCRIPT_CROSS_TARGET_SYMBOL]: Boolean(allowCrossTarget),
    // 允许消耗品等场景将默认读写目标（target）与 GM 跨目标委托来源（originActorUuid）分离
    actorUuid: context.originActorUuid ?? actor?.uuid ?? null
  } : (allowCrossTarget ? { [SCRIPT_CROSS_TARGET_SYMBOL]: true, actorUuid: actor?.uuid ?? null } : null);

  const facade = {
    get: (key, options) => CounterManager.get(actor, key, options, boundContext),
    has: (key, options) => CounterManager.has(actor, key, options, boundContext),
    getRecord: (key, options) => CounterManager.getRecord(actor, key, options, boundContext),
    list: (options) => CounterManager.list(actor, options, boundContext),
    set: (key, value, options) => CounterManager.set(actor, key, value, options, boundContext),
    add: (key, delta, options) => CounterManager.add(actor, key, delta, options, boundContext),
    addDetailed: (key, delta, options) => CounterManager.addDetailed(actor, key, delta, options, boundContext),
    toggle: (key, options) => CounterManager.toggle(actor, key, options, boundContext),
    mutate: (key, operation, options) => CounterManager.mutate(actor, key, operation, options, boundContext),
    configure: (key, patch, options) => CounterManager.configure(actor, key, patch, options, boundContext),
    restoreDefaults: (key, options) => CounterManager.restoreDefaults(actor, key, options, boundContext),
    reset: (key, options) => CounterManager.reset(actor, key, options, boundContext),
    remove: (key, options) => CounterManager.remove(actor, key, options, boundContext),
    createCustom: (spec, options) => CounterManager.createCustom(actor, spec, options, boundContext),
    batch: (operations, options) => CounterManager.batch(actor, operations, options, boundContext)
  };
  if (boundContext?.castId) {
    Object.defineProperty(facade, "castId", {
      get: () => boundContext.castId,
      enumerable: true
    });
  }
  return facade;
}
