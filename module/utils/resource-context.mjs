const EMPTY_RESOURCE_CONTEXT = Object.freeze({});
const RESOURCE_TRANSACTION_OPTIONS = new Set([
  "xjzlResourceContext",
  "xjzlResourceTransaction",
  "xjzlResourceDelta"
]);

/**
 * 将资源触发上下文压缩为可通过 socket 传输的形式。
 * 文档对象由 GM 端按 UUID 恢复，招式数据保持为普通对象。
 */
export function serializeResourceContext(context = {}) {
  context = context || {};
  const { item, sourceActor, target, attacker, healer, ...plainContext } = context;
  const serialized = {
    ...plainContext,
    itemUuid: item?.uuid || context.itemUuid || null,
    sourceActorUuid: sourceActor?.uuid || context.sourceActorUuid || null,
    targetUuid: target?.uuid || context.targetUuid || null,
    attackerUuid: attacker?.uuid || context.attackerUuid || null,
    healerUuid: healer?.uuid || context.healerUuid || null
  };
  // 普通对象（如普通攻击的虚拟 item）没有 uuid，不能按 UUID 还原；保留原样跨 Socket 传输。
  if (item && !item.uuid) serialized.item = item;
  return serialized;
}

/**
 * 继承当前资源事件的连锁标识；只复制递归元数据，避免把整批变化重复塞进 socket。
 */
export function inheritResourceChain(context = null, inheritedContext = null) {
  if (!inheritedContext) return context || EMPTY_RESOURCE_CONTEXT;
  const normalized = { ...(context || EMPTY_RESOURCE_CONTEXT) };
  if (!normalized.chainId) normalized.chainId = inheritedContext.chainId;
  if (!Number.isInteger(normalized.depth)) normalized.depth = inheritedContext.depth + 1;
  return normalized;
}

/**
 * 从当前脚本调用栈补齐资源来源，使旧招式直接 update/applyHealing 时仍能识别当前动作。
 */
export function inheritScriptResourceContext(actor, context = {}) {
  const stack = actor?._scriptContextStack;
  const current = stack?.[stack.length - 1];
  if (!current) return context || EMPTY_RESOURCE_CONTEXT;

  const inherited = { ...(context || EMPTY_RESOURCE_CONTEXT) };
  if (!inherited.sourceActor) inherited.sourceActor = actor;
  if (!inherited.item && current.actionItem instanceof Item) inherited.item = current.actionItem;
  if (!inherited.item && current.item instanceof Item) inherited.item = current.item;
  if (!inherited.move && current.actionMove) inherited.move = current.actionMove;
  if (!inherited.cause) inherited.cause = "script";
  if (!inherited.source && current.actionSource) inherited.source = current.actionSource;
  return inherited;
}

/** 移除资源事务的内部选项；普通 update 直接复用原对象，保持 Foundry 原生调用语义。 */
export function getDatabaseOperation(operation = {}) {
  if (operation?.xjzlResourceContext === undefined
    && operation?.xjzlResourceTransaction === undefined
    && operation?.xjzlResourceDelta === undefined) return operation;
  const databaseOperation = { ...operation };
  for (const key of RESOURCE_TRANSACTION_OPTIONS) delete databaseOperation[key];
  return databaseOperation;
}
