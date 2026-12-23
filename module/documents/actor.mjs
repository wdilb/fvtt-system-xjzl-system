/**
 * 扩展核心 Actor 类
 */
import { SCRIPT_TRIGGERS } from "../data/common.mjs";
import * as MacrosModule from "../utils/macros.mjs";
import { xjzlSocket } from "../socket.mjs";
import { ActiveEffectManager } from "../managers/active-effect-manager.mjs";
import { XJZLActiveEffect } from "./active-effect.mjs";
import { canViewImmunitySource, getEffectDurationKind, getEffectSourceRelation, matchesRangeImmunity, normalizeImmunityRule } from "../utils/effect-immunity.mjs";
import { CounterManager, createScriptCounters } from "../managers/counter-manager.mjs";
import { ScriptInteractionManager } from "../managers/script-interaction-manager.mjs";
import { isScriptAbortError, INTERACTION_DECISION, resolveInteractionDecision, XJZLScriptInteractionForbiddenError } from "../utils/script-interaction-policy.mjs";
import { queueHitEffect } from "../managers/combat-fx-manager.mjs";
import { queueActionEffect } from "../managers/action-fx-manager.mjs";
import { AuraManager } from "../region/xjzl-aura-manager.mjs";
import { ActionTracker } from "../applications/action-tracker.mjs";
import { TargetManager, getTargetSelectionMode } from "../managers/target-manager.mjs";
import { XJZLResourceCommitError, unwrapResourceSocketResult } from "../utils/resource-commit-error.mjs";
import {
  buildResourceRefundUpdates,
  buildWeaponSnapshot,
  getCastActionChoices,
  getCastActionLabel,
  injectCastActionArgs,
  injectCastIdArg,
  injectWeaponArg,
  normalizeCastAction
} from "../utils/utils.mjs";
import { DEFAULT_CONTAINER_IMAGES } from "../data/actor/container.mjs";
import {
  createAutomaticDetailAccess,
  createFollowUpDetailAccess,
  shouldHideNameForPlayers
} from "../utils/chat-detail-access.mjs";
import {
  enterSyncScriptContext,
  assertNoSyncScriptWrite,
  notifySyncScriptViolation
} from "../utils/sync-script-guard.mjs";

const { XJZLMacros, buildCreatureSaveOutcome, buildCreatureContestOutcome, buildCreatureEffectConfigs } = MacrosModule;

// 尝试突破经脉花费固定为500
const JINGMAI_ATTEMPT_COST = 500;

// 资源事务只关注会参与战斗脚本的数值字段；银两、休息次数等非战斗数据不进入该触发器。
const RESOURCE_FIELDS = Object.freeze([
  { key: "hp", path: "system.resources.hp.value" },
  { key: "mp", path: "system.resources.mp.value" },
  { key: "rage", path: "system.resources.rage.value" },
  {
    key: "huti",
    path: "system.resources.huti",
    updatePaths: ["system.resources.huti", "system.resources.huti.value"]
  },
  { key: "tili", path: "system.resources.tili.value" },
  { key: "morale", path: "system.resources.morale.value" }
]);
const RESOURCE_SCRIPT_MAX_DEPTH = 8;
const EMPTY_RESOURCE_CONTEXT = Object.freeze({});
const effectImmunityCleanseQueues = new Map();
// 只有这些阶段代表角色正在施展招式；回合与受击脚本即使归属于某招式，也不能冒充“出招来源”。
const MOVE_ACTION_RESOURCE_TRIGGERS = new Set([
  SCRIPT_TRIGGERS.PRE_ATTACK,
  SCRIPT_TRIGGERS.ATTACK,
  SCRIPT_TRIGGERS.CHECK,
  SCRIPT_TRIGGERS.PRE_DAMAGE,
  SCRIPT_TRIGGERS.HIT,
  SCRIPT_TRIGGERS.HIT_ONCE
]);
const RESOURCE_TRANSACTION_OPTIONS = new Set([
  "xjzlResourceContext",
  "xjzlResourceTransaction",
  "xjzlResourceDelta"
]);

// 架招作为“背景状态”时允许响应的触发器白名单：只有这些时机才收集架招脚本。
// 严禁包含 'attack', 'hit', 'calc' 等进攻性时机，防止架招逻辑污染主动攻击。
const STANCE_BACKGROUND_TRIGGERS = Object.freeze([
  SCRIPT_TRIGGERS.PASSIVE,
  SCRIPT_TRIGGERS.AVOIDED,     // 我闪避时
  SCRIPT_TRIGGERS.PRE_DEFENSE, // 防御计算前
  SCRIPT_TRIGGERS.PRE_TAKE,    // 扣血前 (护盾)
  SCRIPT_TRIGGERS.DAMAGED,     // 受伤后 (反伤)
  SCRIPT_TRIGGERS.DYING,
  SCRIPT_TRIGGERS.DEATH,
  SCRIPT_TRIGGERS.RESOURCE_CHANGED
]);

// 架招在本次受击中被击破后，仍允许随 brokenStance 快照补收的防御侧触发器。
// stopStance() 已在减伤前清空 martial 状态；补收只覆盖本次命中受击链，不包含 passive/avoided/resourceChanged。
const STANCE_BROKEN_TRIGGERS = Object.freeze([
  SCRIPT_TRIGGERS.PRE_DEFENSE,
  SCRIPT_TRIGGERS.PRE_TAKE,
  SCRIPT_TRIGGERS.DYING,
  SCRIPT_TRIGGERS.DEATH,
  SCRIPT_TRIGGERS.DAMAGED
]);

// 宿主本身作为受击目标的防御侧触发器：仅在这些阶段中未显式传目标时，
// 可将当前受击 Token 关联到宿主自身的请求卡。
const DEFENSIVE_TARGET_TOKEN_TRIGGERS = new Set([
  SCRIPT_TRIGGERS.AVOIDED,
  SCRIPT_TRIGGERS.PRE_DEFENSE,
  SCRIPT_TRIGGERS.PRE_TAKE,
  SCRIPT_TRIGGERS.DYING,
  SCRIPT_TRIGGERS.DEATH,
  SCRIPT_TRIGGERS.DAMAGED
]);

// 战斗开始、回合开始、回合结束：全部武学招式都可以触发的时机。
const GLOBAL_WUXUE_TRIGGERS = Object.freeze([
  SCRIPT_TRIGGERS.COMBAT_START,
  SCRIPT_TRIGGERS.TURN_START,
  SCRIPT_TRIGGERS.TURN_END
]);

/**
 * 将资源触发上下文压缩为可通过 socket 传输的形式。
 * 文档对象由 GM 端按 UUID 恢复，招式数据保持为普通对象。
 */
function serializeResourceContext(context = {}) {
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
function inheritResourceChain(context = null, inheritedContext = null) {
  if (!inheritedContext) return context || EMPTY_RESOURCE_CONTEXT;
  const normalized = { ...(context || EMPTY_RESOURCE_CONTEXT) };
  if (!normalized.chainId) normalized.chainId = inheritedContext.chainId;
  if (!Number.isInteger(normalized.depth)) normalized.depth = inheritedContext.depth + 1;
  return normalized;
}

/**
 * 从当前脚本调用栈补齐资源来源，使旧招式直接 update/applyHealing 时仍能识别当前动作。
 */
function inheritScriptResourceContext(actor, context = {}) {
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
function getDatabaseOperation(operation = {}) {
  if (operation?.xjzlResourceContext === undefined
    && operation?.xjzlResourceTransaction === undefined
    && operation?.xjzlResourceDelta === undefined) return operation;
  const databaseOperation = { ...operation };
  for (const key of RESOURCE_TRANSACTION_OPTIONS) delete databaseOperation[key];
  return databaseOperation;
}

/**
 * 攻击侧数值修正资格：仅 attack/preDamage 且本次动作明确传入 allowDamageModifiers === false 时锁定。
 * 在阶段开始时求值一次并以布尔值固定，脚本改写只读标志不能解除核心限制；
 * 缺少招式信息的旧调用不传该参数，保持原行为（允许修正），不默认禁止。
 */
function isExternalDamageInputLocked(trigger, args) {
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
function captureExternalDamageInput(sandbox, actionMove, entry) {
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
function restoreExternalDamageInput(sandbox, snapshot) {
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
const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;
const SCRIPT_FUNCTION_CACHE_LIMIT = 256;
const SCRIPT_FUNCTION_CACHE = new Map();
const renderTemplate = foundry.applications.handlebars.renderTemplate;

/**
 * 缓存已编译脚本并限制容量；仅在真正执行脚本时调用，不影响无脚本快速路径。
 * @param {Function} constructor - Function 或 AsyncFunction 构造器。
 * @param {string[]} paramNames - 本次沙盒的参数名及顺序。
 * @param {string} script - 脚本源码。
 * @returns {Function} 可复用的已编译函数。
 */
function getCompiledScript(constructor, paramNames, script) {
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

export class XJZLActor extends Actor {

  /**
   * Registry 已完成时长计算，回调只刷新角色卡，避免再次遍历和计算 AE。
   * @param {ActiveEffect[]} effects 核心通知的时长变化效果。
   * @param {string} event 触发刷新所用的核心事件。
   * @param {object} [context] 核心事件快照；保持透传给基类。
   */
  async onUpdateEffectDurations(effects, event, context) {
    await super.onUpdateEffectDurations(effects, event, context);
    if (this.type === "container") return;
    this.render(false);
  }

  /**
   * 统一资源事务入口：提交成功后按实际差值触发 resourceChanged。
   * 入口保持同步：passive/calc 同步脚本调用时在任何 await 之前抛错阻断。
   * @param {Object} updates - Actor.update 使用的绝对值对象；资源路径也支持显式 { delta: number }
   * @param {Object} context - cause、item、move、sourceActor 等触发上下文；
   *   returnChanges: true 时本笔提交在资源锁内快照前后差值，返回改为
   *   { result, changes }（changes 为真实单笔提交凭证），供固定费用核实消耗，
   *   默认仍返回原始更新结果，既有调用不受影响。
   * @returns {Promise<Document|null|undefined|{result, changes}>} 原始 Actor 更新结果或 socket 空结果
   */
  changeResources(updates = {}, context = null) {
    assertNoSyncScriptWrite("Actor.changeResources", { document: this.name });
    return this._changeResources(updates, context);
  }

  /** changeResources 的异步实现体；除同步防护入口外与原行为一致。 */
  async _changeResources(updates = {}, context = null) {
    context = inheritScriptResourceContext(this, inheritResourceChain(context, this._resourceEventContext));
    if (!this.isOwner) {
      const socketResult = await xjzlSocket.executeAsGM(
        "changeResources",
        this.uuid,
        updates,
        serializeResourceContext(context)
      );
      return unwrapResourceSocketResult(socketResult);
    }

    const returnChanges = context?.returnChanges === true;
    const operation = this._hasResourceDeltaUpdates(updates)
      ? { xjzlResourceDelta: true }
      : {};
    const transaction = await this._commitResourceChanges(updates, context, operation, { forceChanges: returnChanges });
    if (transaction.changes.length > 0) {
      await this._dispatchResourceChanges(transaction.changes, context);
    }
    return returnChanges ? { result: transaction.result, changes: transaction.changes } : transaction.result;
  }

  /**
   * 统一包装 Actor 更新，使未迁移的直接 update 也能获得资源变动兜底。
   * 无资源字段或当前没有脚本时直接走父类更新，不创建快照、不构建沙盒。
   * 入口保持同步：passive/calc 同步脚本调用时在进入任何 await 之前抛错阻断，
   * 避免产生被丢弃的 rejected Promise。
   */
  update(changes = {}, operation = {}) {
    assertNoSyncScriptWrite("Actor.update", { document: this.name });
    return this._updateWithResourceFallback(changes, operation);
  }

  /** update 的异步实现体；除同步防护入口外与原 update 行为一致。 */
  async _updateWithResourceFallback(changes = {}, operation = {}) {
    const context = inheritScriptResourceContext(
      this,
      inheritResourceChain(operation?.xjzlResourceContext, this._resourceEventContext)
    );
    const contextItem = context.move || null;
    const contextScripts = contextItem?.scripts;
    const contextHasResourceScript = Array.isArray(contextScripts) && contextScripts.some(script =>
      script.trigger === SCRIPT_TRIGGERS.RESOURCE_CHANGED && script.active
    );
    if (this._resourceScriptCache === false
      && !contextHasResourceScript
      && !this._changesResourceScriptSources(changes)) {
      const databaseOperation = getDatabaseOperation(operation);
      if (this._resourceCommitQueue && this._getChangedResourceFields(changes).length > 0) {
        return await this._withResourceCommitLock(() => super.update(changes, databaseOperation));
      }
      return await super.update(changes, databaseOperation);
    }
    const transaction = await this._commitResourceChanges(changes, context, operation);
    if (transaction.changes.length > 0) {
      await this._dispatchResourceChanges(transaction.changes, context);
    }
    return transaction.result;
  }

  /* ------------------------------------------------------------------
   * 同步脚本写入防护入口：以下覆写只在 passive/calc 执行期间生效，
   * 常规流程直接透传父类行为。入口必须同步（非 async），保证阻断时
   * 抛出的是可被同步执行器捕获的异常，而不是被丢弃的 rejected Promise。
   * ------------------------------------------------------------------ */

  delete(options) {
    assertNoSyncScriptWrite("Actor.delete", { document: this.name });
    return super.delete(options);
  }

  createEmbeddedDocuments(embeddedName, data, context) {
    assertNoSyncScriptWrite(`Actor.createEmbeddedDocuments(${embeddedName})`, { document: this.name });
    return super.createEmbeddedDocuments(embeddedName, data, context);
  }

  deleteEmbeddedDocuments(embeddedName, ids, context) {
    assertNoSyncScriptWrite(`Actor.deleteEmbeddedDocuments(${embeddedName})`, { document: this.name });
    return super.deleteEmbeddedDocuments(embeddedName, ids, context);
  }

  updateEmbeddedDocuments(embeddedName, documents, context) {
    assertNoSyncScriptWrite(`Actor.updateEmbeddedDocuments(${embeddedName})`, { document: this.name });
    return super.updateEmbeddedDocuments(embeddedName, documents, context);
  }

  setFlag(scope, key, value) {
    assertNoSyncScriptWrite(`Actor.setFlag(${scope}.${key})`, { document: this.name });
    return super.setFlag(scope, key, value);
  }

  unsetFlag(scope, key) {
    assertNoSyncScriptWrite(`Actor.unsetFlag(${scope}.${key})`, { document: this.name });
    return super.unsetFlag(scope, key);
  }

  /**
   * 提交资源更新并计算真实差值；此方法不负责触发脚本，供伤害结算延迟派发。
   * @param {Object} [options]
   * @param {boolean} [options.lockHeld=false] - 调用方已持有资源锁时跳过再次加锁。
   * @param {boolean} [options.forceChanges=false] - 跳过快速路径，强制走锁内快照提交，
   *   保证返回的 changes 是本笔真实差值（returnChanges 凭证依赖此保证）。
   */
  async _commitResourceChanges(updates = {}, context = {}, operation = {}, { lockHeld = false, forceChanges = false } = {}) {
    // 增量描述必须在资源锁内解析；否则 current + delta 仍可能读取到旧值。
    if (operation?.xjzlResourceDelta && !lockHeld) {
      return await this._withResourceCommitLock(async () => {
        const resolvedUpdates = this._resolveResourceDeltaUpdates(updates);
        return await this._commitResourceChanges(
          resolvedUpdates,
          context,
          operation,
          { lockHeld: true, forceChanges }
        );
      });
    }
    if (operation?.xjzlResourceDelta) updates = this._resolveResourceDeltaUpdates(updates);

    const commitWithLock = callback => lockHeld
      ? callback()
      : this._withResourceCommitLock(callback);
    const commitFastPath = callback => (lockHeld || this._resourceCommitQueue)
      ? commitWithLock(callback)
      : callback();

    const contextItem = context.move || null;
    const contextScripts = contextItem?.scripts;
    const contextHasResourceScript = Array.isArray(contextScripts) && contextScripts.some(script =>
      script.trigger === SCRIPT_TRIGGERS.RESOURCE_CHANGED && script.active
    );
    // 缓存确认没有宿主脚本且本次没有招式脚本时，连资源路径解析也跳过。
    // 需要提交凭证（forceChanges）时跳过快速路径，让锁内快照产出真实 changes。
    const scriptSourcesChanged = this._changesResourceScriptSources(updates);
    if (!forceChanges && this._resourceScriptCache === false && !contextHasResourceScript && !scriptSourcesChanged) {
      const databaseOperation = getDatabaseOperation(operation);
      const result = this._getChangedResourceFields(updates).length > 0
        ? await commitFastPath(() => super.update(updates, databaseOperation))
        : await super.update(updates, databaseOperation);
      return { result, changes: [] };
    }

    const changedFields = this._getChangedResourceFields(updates);
    const hasResourceScripts = changedFields.length > 0
      && (scriptSourcesChanged || this._hasResourceScripts(contextItem));
    const databaseOptions = getDatabaseOperation(operation);

    // 快速路径：没有资源字段，或 Actor 没有该触发器脚本时，行为等同原始 update。
    if (!forceChanges && !hasResourceScripts) {
      const result = changedFields.length > 0
        ? await commitFastPath(() => super.update(updates, databaseOptions))
        : await super.update(updates, databaseOptions);
      return { result, changes: [] };
    }

    return await commitWithLock(async () => {
      // 快照全部“实际适用且持久化”的资源字段，确保完整性检查额外裁剪的资源也能进入本次 changes。
      const applicableFields = this._getApplicableResourceFields();
      const before = this._snapshotResources(applicableFields);

      let result;
      try {
        result = await super.update(updates, {
          ...databaseOptions,
          xjzlResourceTransaction: true
        });
      } catch (err) {
        throw new XJZLResourceCommitError(`XJZL | 资源事务数据库提交失败 [${this.uuid}]`, {
          committed: "unknown",
          phase: "database",
          cause: context.cause,
          actorUuid: this.uuid,
          resourceChanges: null,
          originalError: err
        });
      }

      // 上限可能因同一更新中的其他字段或派生数据而变化；等待截断完成后再读取真实结果。
      try {
        await this._enforceResourceIntegrity({ resourceTransaction: true });
      } catch (err) {
        throw new XJZLResourceCommitError(`XJZL | 资源事务完整性检查失败 [${this.uuid}]`, {
          committed: true,
          phase: "resourceIntegrity",
          cause: context.cause,
          actorUuid: this.uuid,
          resourceChanges: null,
          originalError: err
        });
      }

      return { result, changes: this._computeResourceChanges(applicableFields, before) };
    });
  }

  /**
   * 串行执行同一 Actor 的资源写入，保证脚本事务的前后快照不混入并发更新。
   * @param {Function} callback - 获得写锁后执行的异步提交函数。
   * @returns {Promise<*>} 提交函数的结果。
   */
  async _withResourceCommitLock(callback) {
    const previousCommit = this._resourceCommitQueue || Promise.resolve();
    let releaseCommit;
    const currentCommit = new Promise(resolve => { releaseCommit = resolve; });
    this._resourceCommitQueue = currentCommit;
    await previousCommit;

    try {
      return await callback();
    } finally {
      releaseCommit();
      if (this._resourceCommitQueue === currentCommit) this._resourceCommitQueue = null;
    }
  }

  /**
   * 判断本次更新涉及哪些受支持的资源字段。
   */
  _getChangedResourceFields(changes = {}) {
    return RESOURCE_FIELDS.filter(field => (field.updatePaths || [field.path]).some(path =>
      foundry.utils.getProperty(changes, path) !== undefined
    ));
  }

  /**
   * 判断资源更新中是否包含显式增量描述。
   * 普通数字仍表示绝对值；只有 { delta: number } 才表示在锁内基于当前值增减。
   * 增量契约：显式增量必须以完整资源路径作为 updates 的顶层键，
   * 例如 { "system.resources.rage.value": { delta: 1 } }；不解析更深层的嵌套对象。
   */
  _hasResourceDeltaUpdates(updates = {}) {
    return Object.values(updates).some(value => value
      && typeof value === "object"
      && !Array.isArray(value)
      && Object.prototype.hasOwnProperty.call(value, "delta"));
  }

  /**
   * 将显式资源增量解析为锁内读取到的绝对值。
   * 增量契约：updates 的顶层键必须是完整资源路径（如 "system.resources.rage.value"），
   * 值为 { delta: number }；只解析这一层顶层键，普通绝对值更新对嵌套对象的支持不受影响。
   * @param {Object} updates - 支持资源路径到 { delta: number } 的更新对象。
   * @returns {Object} 可直接交给 Actor.update 的绝对值更新对象。
   */
  _resolveResourceDeltaUpdates(updates = {}) {
    const resolvedUpdates = { ...updates };
    for (const [path, operation] of Object.entries(updates)) {
      if (!operation
        || typeof operation !== "object"
        || Array.isArray(operation)
        || !Object.prototype.hasOwnProperty.call(operation, "delta")) continue;

      const field = RESOURCE_FIELDS.find(resourceField =>
        (resourceField.updatePaths || [resourceField.path]).includes(path)
      );
      if (!field) throw new TypeError(`XJZL | 增量资源路径不受支持: ${path}`);

      const delta = operation.delta;
      if (typeof delta !== "number" || !Number.isFinite(delta)) {
        throw new TypeError(`XJZL | 资源增量必须是有限数字: ${path}`);
      }

      const current = this._readResourceValue(field);
      if (!Number.isFinite(current)) throw new TypeError(`XJZL | 无法读取资源当前值: ${path}`);
      resolvedUpdates[path] = current + delta;
    }
    return resolvedUpdates;
  }

  /**
   * 返回当前 Actor 实际持久化且适用的资源字段。
   * 依据 _source 而非派生后的 this.system，避免 creature 的 hp 由 tili 派生导致重复报告。
   */
  _getApplicableResourceFields() {
    if (this.type === "container") return [];
    const typeKeys = this.type === "creature"
      ? ["tili", "rage"]
      : ["hp", "mp", "rage", "huti", "morale"];
    return RESOURCE_FIELDS.filter(field => typeKeys.includes(field.key)
      && foundry.utils.getProperty(this._source, field.path) !== undefined);
  }

  /**
   * 读取一组资源字段的当前值并生成快照 Map。
   */
  _snapshotResources(fields) {
    return new Map(fields.map(field => [field.key, this._readResourceValue(field)]));
  }

  /**
   * 对比快照与当前值，返回有实际差值的资源变化；无效数值跳过并记录警告。
   */
  _computeResourceChanges(fields, before) {
    const changedResources = [];
    for (const field of fields) {
      const oldValue = before.get(field.key);
      const newValue = this._readResourceValue(field);
      if (!Number.isFinite(oldValue) || !Number.isFinite(newValue)) {
        console.warn(`XJZL | resourceChanged 跳过资源 [${field.key}]，读取值无效`, {
          actor: this.uuid,
          resource: field.key,
          oldValue,
          newValue
        });
        continue;
      }
      if (Object.is(oldValue, newValue)) continue;
      changedResources.push({
        resource: field.key,
        path: field.path,
        oldValue,
        newValue,
        delta: newValue - oldValue
      });
    }
    return changedResources;
  }

  /**
   * 判断同一更新是否会改变内功、架招或护甲脚本来源，以便在更新后重新收集脚本。
   */
  _changesResourceScriptSources(changes = {}) {
    const keys = Object.keys(changes);
    const hasFlatSourceChange = keys.some(key =>
      key === "system.martial"
      || key.startsWith("system.martial.")
      || key === "flags.xjzl-system.ignoreArmorEffects"
      || key === "flags.xjzl-system.-=ignoreArmorEffects"
    );
    if (hasFlatSourceChange || changes.system?.martial !== undefined) return true;
    const systemFlags = changes.flags?.["xjzl-system"];
    return systemFlags?.ignoreArmorEffects !== undefined
      || systemFlags?.["-=ignoreArmorEffects"] !== undefined;
  }

  /**
   * 读取派生数据中的当前资源值。
   */
  _readResourceValue(field) {
    let value = foundry.utils.getProperty(this, field.path);
    // 兼容旧世界中护体仍为 {value, max} 的数据形态。
    if (field.key === "huti" && value && typeof value === "object") value = value.value;
    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue : undefined;
  }

  /**
   * 惰性判断 Actor 是否拥有 resourceChanged 脚本；缓存会在所有脚本来源变化时失效。
   */
  _hasResourceScripts(contextItem = null) {
    const contextScripts = contextItem?.scripts;
    if (Array.isArray(contextScripts) && contextScripts.some(script =>
      script.trigger === SCRIPT_TRIGGERS.RESOURCE_CHANGED && script.active
    )) return true;

    if (this._resourceScriptCache !== undefined) return this._resourceScriptCache;
    this._resourceScriptCache = this.collectScripts(SCRIPT_TRIGGERS.RESOURCE_CHANGED).length > 0;
    return this._resourceScriptCache;
  }

  /**
   * 将一次或多次资源变化合并为一个脚本事件，并限制脚本递归深度。
   */
  async _dispatchResourceChanges(changes, context = {}) {
    if (!changes?.length) return;
    const inheritedContext = this._resourceEventContext;
    const depth = Number.isInteger(context.depth)
      ? context.depth
      : (inheritedContext ? inheritedContext.depth + 1 : 0);
    if (depth >= RESOURCE_SCRIPT_MAX_DEPTH) {
      console.error(`XJZL | resourceChanged 递归深度超过 ${RESOURCE_SCRIPT_MAX_DEPTH}，已终止。`);
      return;
    }

    const byResource = Object.fromEntries(changes.map(change => [change.resource, change]));
    const eventContext = {
      ...context,
      changes,
      byResource,
      cause: context.cause || "update",
      sourceActor: context.sourceActor || null,
      item: context.item || null,
      move: context.move || null,
      chainId: context.chainId || inheritedContext?.chainId || foundry.utils.randomID(),
      depth
    };
    const previousContext = this._resourceEventContext;
    this._resourceEventContext = eventContext;
    try {
      await this.runScripts(
        SCRIPT_TRIGGERS.RESOURCE_CHANGED,
        eventContext,
        eventContext.move || eventContext.item
      );
    } catch (err) {
      console.error("XJZL | resourceChanged 派发失败", {
        actor: this.uuid,
        cause: eventContext.cause,
        changes,
        error: err
      });
      if (isScriptAbortError(err) && (!err.actorUuid || err.actorUuid === this.uuid)) {
        // 宿主删除等中止必须保持可识别并继续向上传播（脚本可能经 changeResources
        // 再次进入运行器）；主更新已提交的事实随错误就地携带，调用端据此避免
        // 把整笔业务当成未提交而重试造成二次变动。其他宿主的中止仍按普通错误隔离。
        err.committed = true;
        err.phase = "resourceChangedDispatch";
        err.resourceChanges = changes;
        throw err;
      }
      // 普通脚本错误保持隔离：只记录并反馈派发失败，不向上抛出，避免调用方误判为未提交。
      ui.notifications.error(game.i18n.format("XJZL.Script.Notifications.ResourceDispatchFailed", { name: this.name }));
    } finally {
      this._resourceEventContext = previousContext;
    }
  }

  /* -------------------------------------------- */
  /*  生命周期钩子 (Lifecycle Hooks)              */
  /* -------------------------------------------- */

  /**
   * 监控内嵌文档更新 (装备/内功/Buff 变动)
   */
  _onUpdateEmbeddedDocuments(embeddedName, documents, result, options, userId) {
    super._onUpdateEmbeddedDocuments(embeddedName, documents, result, options, userId);
    this._resourceScriptCache = undefined;
    // 只由当前操作的用户执行，防止多客户端重复写入；合集同步只替换规则源，
    // 不应因新规则降低上限而顺带持久化截断角色当前气血/内力。
    if (userId !== game.user.id || options?.xjzlResourceSync) return;

    if (embeddedName === "Item" || embeddedName === "ActiveEffect") this._scheduleImmuneEffectCleanup();

    void this._enforceResourceIntegrity().catch(err => {
      console.error("XJZL | 内嵌文档更新后的资源完整性检查失败:", err);
    });
  }

  /** 创建物品/特效后，使资源脚本存在性缓存失效。 */
  _onCreateDescendantDocuments(parent, collection, documents, data, options, userId) {
    super._onCreateDescendantDocuments(parent, collection, documents, data, options, userId);
    this._resourceScriptCache = undefined;
    if (userId === game.user.id) this._scheduleImmuneEffectCleanup();
  }

  /** 删除物品/特效后，使资源脚本存在性缓存失效。 */
  _onDeleteDescendantDocuments(parent, collection, documents, ids, options, userId) {
    super._onDeleteDescendantDocuments(parent, collection, documents, ids, options, userId);
    this._resourceScriptCache = undefined;
    if (userId === game.user.id) this._scheduleImmuneEffectCleanup();
  }

  /** 修改物品/特效脚本或启用状态后，使资源脚本存在性缓存失效。 */
  _onUpdateDescendantDocuments(parent, collection, documents, changes, options, userId) {
    super._onUpdateDescendantDocuments(parent, collection, documents, changes, options, userId);
    this._resourceScriptCache = undefined;
    if (userId === game.user.id) this._scheduleImmuneEffectCleanup();
  }

  /** 在文档更新回调之后合并净化请求，避免派生期写入和同一批事件重复执行。 */
  _scheduleImmuneEffectCleanup() {
    if (this.type === "container" || this._immunityCleanseScheduled) return;
    if (!this._immunityRules?.some(({ rule }) => rule.kind === "exact" || rule.kind === "range")) return;
    this._immunityCleanseScheduled = true;
    setTimeout(() => {
      this._immunityCleanseScheduled = false;
      void this.cleanseImmuneEffects().catch(err => {
        console.error("XJZL | 状态免疫净化失败:", { actor: this.name, error: err });
      });
    }, 0);
  }

  /**
  * 数据库更新拦截器 (_preUpdate)
  * 在数据写入数据库前触发，用于验证逻辑或修改数据
  * @param {Object} changed - 即将更新的数据增量
  * @param {Object} options - 更新选项
  * @param {string} user - 操作用户 ID
  */
  async _preUpdate(changed, options, user) {
    await super._preUpdate(changed, options, user);
    // 如果是容器，跳过所有复杂的角色数据预处理
    if (this.type === "container") return;

    // 只有当 system 数据发生变化时才检查
    if (!changed.system) return;

    // 辅助函数：检查并阻止资源恢复
    // path: 资源的路径 (例如 "resources.hp.value")
    // flagKey: 对应的 Flag 键名 (例如 "noRecoverHP")
    // label: 报错时显示的资源名称
    const blockRecovery = (path, flagKey, label) => {
      // 1. 获取新值 (从 changed 对象中查找，支持嵌套或扁平写法)
      const newValue = foundry.utils.getProperty(changed.system, path);

      // 如果这次更新不包含这个属性，直接跳过
      if (newValue === undefined) return;

      // 2. 获取旧值 (当前 Actor 的值)
      const currentValue = foundry.utils.getProperty(this.system, path);

      // 3. 判断逻辑：如果数值增加 (New > Old) 且 有禁疗 Flag
      if (newValue > currentValue && this.xjzlStatuses[flagKey]) {
        // 4. 核心拦截：直接从 changed 对象中删除该字段
        // 这样 FVTT 就认为“这个字段没有变化”，从而阻止更新
        // 注意：我们需要处理 flatten 后的键名，通常 safe 的做法是直接操作 changed 对象结构

        // 简单处理：如果 changed 是扁平的 "system.resources.hp.value"
        if (`system.${path}` in changed) delete changed[`system.${path}`];

        // 如果 changed 是嵌套的 { system: { resources: { hp: { value: ... } } } }
        // 使用 delete foundry.utils.getProperty 是不行的，必须逐层查找删除，或者直接覆写为旧值
        // 最稳妥的做法：强制把新值改回旧值
        foundry.utils.setProperty(changed.system, path, currentValue);

        // 5. 提示用户
        ui.notifications.warn(`${this.name} 处于 [${game.i18n.localize("XJZL.Status." + capitalize(flagKey))}] 状态，无法恢复${label}！`);
      }
    };

    // 辅助：首字母大写用于匹配 Locale Key (noRecoverHP -> NoRecoverHP)
    const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

    // --- 执行检查 ---

    // 1. 禁疗 (HP)
    blockRecovery("resources.hp.value", "noRecoverHP", "气血");

    // 2. 气滞 (MP/Neili)
    blockRecovery("resources.mp.value", "noRecoverNeili", "内力");

    // 3. 不怒 (Rage)
    blockRecovery("resources.rage.value", "noRecoverRage", "怒气");
  }


  /**
   * 监控自身数据更新 (基础属性变动/升级)
   */
  _onUpdate(changed, options, userId) {
    // 如果是容器，直接终止，不再执行后续的资源检查
    if (this.type === "container") {
      super._onUpdate(changed, options, userId);
      return;
    }

    super._onUpdate(changed, options, userId);

    // 内功/架招和破衣状态会改变脚本来源；普通资源更新无需使缓存失效。
    if (this._changesResourceScriptSources(changed)) {
      this._resourceScriptCache = undefined;
      if (userId === game.user.id) this._scheduleImmuneEffectCleanup();
    }

    if (userId !== game.user.id) return;

    // 资源事务会在提交函数中等待完整性校正，避免这里发起无法等待的重复更新。
    if (!options?.xjzlResourceTransaction) {
      void this._enforceResourceIntegrity().catch(err => {
        console.error("XJZL | Actor 更新后的资源完整性检查失败:", err);
      });
    }

    // 醉意监控
    const newAlcohol = foundry.utils.getProperty(changed, "system.resources.alcohol.value");
    if (newAlcohol !== undefined) {
      const maxAlcohol = this.system.resources.alcohol.max;
      if (newAlcohol > maxAlcohol) {
        const hasZuidao = this.effects.some(e => e.getFlag("xjzl-system", "slug") === "zuidao" || e.statuses.has("zuidao"));

        // 如果醉意超标，且身上没醉倒，则自动施加系统醉倒
        if (!hasZuidao) {
          game.xjzl.api.effects.toggleStatus(this, "zuidao", true);
        }
      }
    }

    // =====================================================
    // 2. 濒死/死亡状态自动解除
    // =====================================================
    // 检查本次更新是否涉及 HP 变化
    const newHp = foundry.utils.getProperty(changed, "system.resources.hp.value");

    // 如果 HP 发生了变化，且当前 HP > 0
    // (注意：this.system.resources.hp.value 此时已经是更新后的新值了)
    if (newHp !== undefined && this.system.resources.hp.value > 0) {

      // 查找身上是否有 dying 或 dead 状态
      const effectsToDelete = [];
      this.effects.forEach(e => {
        if (e.statuses.has("dying") || e.statuses.has("dead")) {
          effectsToDelete.push(e.id);
        }
      });

      // 如果有，移除它们
      if (effectsToDelete.length > 0) {
        this.deleteEmbeddedDocuments("ActiveEffect", effectsToDelete);

        // 视觉反馈
        this.showFloatyText("脱离濒死", { fill: "#00FF00" });
      }
    }
  }

  /**
   * 将物资节点当前状态图同步到原型 Token，并按需更新已放置的关联 Token。
   * @param {Object} options - 同步选项
   * @param {boolean} options.includeLinkedTokens - 是否更新场景中已关联的 Token；模式切换时应为 false
   */
  async syncContainerAppearance({ includeLinkedTokens = false } = {}) {
    if (this.type !== "container") return;
    const isLoot = this.system.mode === "loot";
    const image = isLoot
      ? (this.system.status === "depleted"
        ? this.system.appearance?.depletedImg || DEFAULT_CONTAINER_IMAGES.depleted
        : this.system.appearance?.activeImg || DEFAULT_CONTAINER_IMAGES.active)
      : this.img;
    if (!image) return;

    const syncOptions = { xjzlContainerAppearanceSync: true };
    if (this.isToken) {
      if (this.token?.texture?.src !== image) {
        await this.token.update({ "texture.src": image }, syncOptions);
      }
      return;
    }

    if (this.prototypeToken?.texture?.src !== image) {
      await this.update({ "prototypeToken.texture.src": image }, syncOptions);
    }
    if (!includeLinkedTokens) return;

    for (const scene of game.scenes) {
      const updates = scene.tokens
        .filter(token => token.actorId === this.id && token.actorLink && token.texture.src !== image)
        .map(token => ({ _id: token.id, "texture.src": image }));
      if (updates.length > 0) {
        await scene.updateEmbeddedDocuments("Token", updates, syncOptions);
      }
    }
  }


  /** 
   * @override 
   * @description
   *  1. 根据角色类型设置默认token状态
   *  2. 统一设置（例如显示名字）
  */
  async _preCreate(data, options, user) {
    // 调用父类逻辑
    await super._preCreate(data, options, user);

    // 获取原型 Token 的初始数据
    const prototypeToken = {};

    // A. 容器/战利品 特殊初始化
    if (data.type === "container") {
      // 1. 默认权限：所有玩家可见 (Observer)
      // 这样玩家可以直接双击 Token 打开查看，或双击列表里的名字
      this.updateSource({
        "ownership.default": CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER
      });

      // 2. Token 设置：
      // - 敌对状态：中立 (0)
      // - 显示名字：总是显示 (或者悬停显示)
      // - 战利品 Token 各自保存库存；仓库/商铺 Token 关联世界 Actor，共享同一份持久库存。
      //   工作台切换模式时只同步原型；已经放置到场景中的 Token 保持原有关联状态。
      const mode = data.system?.mode || "loot";
      const actorImg = !data.img || data.img === "icons/svg/mystery-man.svg"
        ? DEFAULT_CONTAINER_IMAGES.active
        : data.img;
      const activeImg = data.system?.appearance?.activeImg || DEFAULT_CONTAINER_IMAGES.active;
      const depletedImg = data.system?.appearance?.depletedImg || DEFAULT_CONTAINER_IMAGES.depleted;
      const statusImg = data.system?.status === "depleted" ? depletedImg : activeImg;
      prototypeToken.actorLink = mode !== "loot";
      prototypeToken.disposition = CONST.TOKEN_DISPOSITIONS.NEUTRAL;
      prototypeToken.displayName = CONST.TOKEN_DISPLAY_MODES.HOVER;
      prototypeToken.texture = { src: mode === "loot" ? statusImg : actorImg };

      // 应用 Token 设置
      this.updateSource({ img: actorImg, prototypeToken });

      // 容器处理完毕，直接退出，不走下面角色的逻辑
      return;
    }

    // === 1. 根据角色类型设置默认关联状态 ===
    if (data.type === "character") {
      // 玩家角色：默认【关联】
      prototypeToken.actorLink = true;

      // 玩家角色：默认【友方】 (1 = Friendly, 0 = Neutral, -1 = Hostile)
      prototypeToken.disposition = CONST.TOKEN_DISPOSITIONS.FRIENDLY;

      // 可选：玩家默认开启视野
      // prototypeToken.sight = { enabled: true };
    }
    else if (data.type === "npc") {
      // NPC：默认【不关联】
      prototypeToken.actorLink = false;

      // NPC：默认【敌对】
      prototypeToken.disposition = CONST.TOKEN_DISPOSITIONS.HOSTILE;
    }

    // === 2. 统一设置 ===
    // 鼠标悬停时显示名字 (20 = Hover, 40 = Always, 0 = None)
    prototypeToken.displayName = CONST.TOKEN_DISPLAY_MODES.HOVER;

    // 默认显示血条 (50 = Always, 40 = Hover Owner, etc.)
    // prototypeToken.displayBars = CONST.TOKEN_DISPLAY_MODES.ALWAYS;

    // 将修改应用到当前正在创建的 Actor 上
    this.updateSource({ prototypeToken });
  }


  /**
   * 应用 Active Effects
   * 我们在这里拦截装备的特效。如果装备没穿上，就在内存里把特效“屏蔽”掉。
   * 应该不需要这个方法了，已经重写了ActiveEffects，在ActiveEffects里处理了抑制未装备物品的特效
   */
  // applyActiveEffects() {
  //   // ---------------------------------------------------------------
  //   // 阶段 1: 预处理 - 抑制未装备物品的特效 (Optimization Mode)
  //   // ---------------------------------------------------------------
  //   // 我们遍历 Items 而不是 Effects，因为 Item 数量通常更少且结构更清晰。
  //   // 这样避免了使用了耗时的 fromUuidSync。

  //   for (const item of this.items) {
  //     // 1. 检查是否是“可装备”的物品，且状态为“未装备”
  //     // 注意：不仅是 weapon/armor，奇珍也有 equipped 字段
  //     if ("equipped" in item.system && item.system.equipped === false) {
  //       // 2. 遍历该物品拥有的所有特效
  //       for (const effect of item.effects) {
  //         // 3. 只抑制 "Transfer" (被动) 特效
  //         // 触发类特效 (Transfer=false) 本来就不会自动挂在 Actor 身上，不用管
  //         if (effect.transfer) {
  //           // V13 中 isSuppressed 是只读 Getter，不能直接赋值。
  //           // 我们使用 defineProperty 强制在内存实例上覆盖它。
  //           // 这样既不会报错，又能让 super.applyActiveEffects 跳过它。
  //           try {
  //             Object.defineProperty(effect, "isSuppressed", {
  //               value: true,
  //               writable: true,
  //               configurable: true
  //             });
  //           } catch (err) {
  //             console.warn("无法抑制特效:", err);
  //           }
  //         }
  //       }
  //     }
  //   }

  //   // ---------------------------------------------------------------
  //   // 阶段 2: 执行核心应用逻辑
  //   // ---------------------------------------------------------------
  //   // 调用父类方法。Foundry 核心在遍历 effects 时，
  //   // 会自动跳过所有 isSuppressed === true 的特效。
  //   return super.applyActiveEffects();
  // }

  prepareBaseData() {
    super.prepareBaseData();
    // 容器类型的特殊处理：直接跳过后续复杂的初始化
    if (this.type === "container") {
      return;
    }
    // =====================================================
    // 检测让装备无效的flags，如果不在这里加载可能会因为加载AE顺序的问题导致flags生效的时候其他装备的AE已经被计算过了的问题
    // =====================================================

    // 我们不再检查 slug === 'poyi'
    // 而是检查：是否有任何未禁用的特效，试图修改 'ignoreArmorEffects' 这个 Flag
    const targetFlagKey = "flags.xjzl-system.ignoreArmorEffects";

    this.isArmorBroken = this.effects.some(e => {
      // 1. 基本过滤：特效必须是开启的
      if (e.disabled) return false;

      // 2. 扫描 Changes：看有没有针对目标 Flag 的修改
      // 注意：V14 起变更数组在 system.changes 下
      return e.system.changes.some(change => change.key === targetFlagKey);
    });
  }

  /**
   * 专门处理容器的数据准备 (如果有需要的话)
   */
  _prepareContainerData() {
    // 目前可能什么都不用做
    // 但如果未来要做什么，可以写在这里
  }

  /**
   * 数据准备流程的生命周期：
   * 1. prepareData()
   *    -> prepareBaseData()  (DataModel)
   *    -> applyActiveEffects() (Foundry Core)
   *    -> prepareDerivedData() (DataModel + Document)
   */
  prepareDerivedData() {
    // 容器类型的特殊处理：直接跳过
    // 容器没有属性、没有派生数值、不需要计算内功加成
    if (this.type === "container") {
      this._prepareContainerData();
      return;
    }
    // ----------------------------------------------------
    // PHASE 1: 基础计算 (Pass 1)
    // ----------------------------------------------------
    // 执行 DataModel.prepareDerivedData()
    // 此时：
    // - 内功的固定属性加成已生效
    super.prepareDerivedData();

    // 免疫只保存在本次派生计算的内存缓存中，避免把由装备/内功产生的结果写回 Actor 数据。
    // 先扫描已应用的 AE，再执行 passive 脚本，保证两种声明方式都能在本轮生效。
    this._effectImmunities = new Map();
    this._immunityRules = [];
    // 统计全局检定劣势（悟性及悟性系技能不吃全局优势，且优势不能抵消其劣势）
    let globalCheckAeTotal = 0;
    let globalCheckAeNeg = 0;
    let hasNonAddGlobalCheck = false;
    for (const effect of this.appliedEffects ?? []) {
      const immunities = effect.getFlag?.("xjzl-system", "immunities");
      if (immunities) this.registerEffectImmunities(immunities, effect);
      const rules = effect.getFlag?.("xjzl-system", "immunityRules");
      if (rules) this.registerImmunityRules(rules, effect);
      for (const change of effect.system?.changes ?? []) {
        if (change?.key !== "flags.xjzl-system.globalCheckLevel") continue;
        if (change.type !== "add") {
          hasNonAddGlobalCheck = true;
          continue;
        }
        const delta = parseInt(change.value, 10) || 0;
        globalCheckAeTotal += delta;
        if (delta < 0) globalCheckAeNeg += delta;
      }
    }

    // 初始化状态字典
    // 现在可以在其他地方直接写 if (this.xjzlStatuses.exposed) { ... } 
    // 而不需要写难看的 if (this.getFlag("xjzl-system", "exposed")) { ... }
    this.xjzlStatuses = {};
    const statusFlags = CONFIG.XJZL.statusFlags || {}; // 安全防空
    // 需要特殊处理为数字的 Key 列表 (战斗类)
    const numericCombatFlags = ["attackLevel", "grantAttackLevel", "feintLevel", "defendFeintLevel",
      "bleedOnHit", "wuxueBleedOnHit", "bloodLossLevel", "mpCostMultiplier", "takeBleedDamageTurnStart",
      "beastHitBonus"];
    for (const key of Object.keys(statusFlags)) {
      // 检查当前是否有这个 Flag
      // 如果是那数值型的 Key，单独处理，否则按布尔处理
      // 判定逻辑：如果是战斗计数器 OR 是自动回复(regen开头)，都转为数字
      if (numericCombatFlags.includes(key) || key.startsWith("regen")) {
        // 初始化数值计数器 (支持 AE 的 ADD 模式)
        // 注意：getFlag 读取出来的可能是 undefined，必须保底为 0
        this.xjzlStatuses[key] = parseInt(this.getFlag("xjzl-system", key)) || 0;
      } else {
        // 布尔型
        this.xjzlStatuses[key] = this.getFlag("xjzl-system", key) || false;
      }
    }

    // 处理检定状态 (Check Flags)
    // 来源: CONFIG.XJZL.checkFlags
    // 特性: 全部视为整数 (Level)
    const checkFlags = CONFIG.XJZL.checkFlags || {};

    for (const key of Object.keys(checkFlags)) {
      // 直接读取并转为 Int，默认为 0
      this.xjzlStatuses[key] = parseInt(this.getFlag("xjzl-system", key)) || 0;
    }

    // 让野兽 passive 读取本轮最新状态；与末尾重算一样，不向基础值累计修正。
    if (this.type === "creature") this.system.recalculate();

    const prePassiveGlobalCheck = this.xjzlStatuses.globalCheckLevel || 0;

    // ----------------------------------------------------
    // PHASE 2: 脚本干预 (Script Execution)
    // ----------------------------------------------------
    // 运行 [被动常驻] 类型的脚本 (内功、装备等)
    // 因为 Pass 1 已经执行，脚本可以安全地读取计算后的属性：
    // 此时不需要上下文 Item，传入空对象即可
    // 脚本可以修改 this.system 下的属性，也可以修改 this.xjzlStatuses
    this.runScripts(SCRIPT_TRIGGERS.PASSIVE, {});

    // 合并悟性系可用的全局检定层级：仅保留负值来源（AE 负项、Actor 基础负 flag 与 passive 负增量）
    const postPassiveGlobalCheck = this.xjzlStatuses.globalCheckLevel || 0;
    const baseGlobalCheckDelta = prePassiveGlobalCheck - globalCheckAeTotal;
    const scriptGlobalCheckDelta = postPassiveGlobalCheck - prePassiveGlobalCheck;
    this._wuxingGlobalCheckLevel = hasNonAddGlobalCheck
      ? Math.min(0, postPassiveGlobalCheck)
      : globalCheckAeNeg
        + (baseGlobalCheckDelta < 0 ? baseGlobalCheckDelta : 0)
        + (scriptGlobalCheckDelta < 0 ? scriptGlobalCheckDelta : 0);

    // ----------------------------------------------------
    // PHASE 3: 重算 (Pass 2)
    // ----------------------------------------------------
    // 因为脚本可能修改了 stats.mod，我们需要重新跑一遍公式。
    // 调用我们在 DataModel 里新写的 recalculate()。
    this.system.recalculate();
  }

  /**
   * 招式未限定武器子类型时，按当前装备的同类武器解析实际子类型。
   * @param {string} weaponType - 招式使用的武器类型。
   * @param {string} weaponSubtype - 招式显式限定的子类型。
   * @returns {string} 用于武器势匹配的子类型。
   */
  resolveWeaponStyleSubtype(weaponType, weaponSubtype = "") {
    if (weaponSubtype || !weaponType) return weaponSubtype;
    const equipped = this.itemTypes?.weapon?.find(item => item.system.equipped && item.system.type === weaponType);
    return equipped?.system.subtype ?? "";
  }

  /**
   * 计算当前武器套路适用的武器势命中加值；无绑定套路的武器势不提供命中加值。
   * @param {string} weaponType - 招式使用的武器类型。
   * @returns {number} 匹配套路的每层 +10 合计。
   */
  getWeaponStyleHitBonus(weaponType, weaponSubtype = "", moveType = null) {
    if (!weaponType) return 0;
    const matchedSubtype = this.resolveWeaponStyleSubtype(weaponType, weaponSubtype);
    return (this.appliedEffects ?? []).reduce((total, effect) => {
      if (effect.getFlag?.("xjzl-system", "slug") !== "wuqishi"
        || effect.getFlag("xjzl-system", "weaponType") !== weaponType) return total;
      const effectScripts = effect.getFlag("xjzl-system", "scripts");
      if (Array.isArray(effectScripts) && effectScripts.length) return total;
      const requiredSubtype = effect.getFlag("xjzl-system", "weaponSubtype");
      if (requiredSubtype && requiredSubtype !== matchedSubtype) return total;
      if (effect.getFlag("xjzl-system", "wuxueOnly") && moveType === "basic") return total;
      return total + (Number(effect.getFlag("xjzl-system", "stacks")) || 1) * 10;
    }, 0);
  }

  /** 使用不同武器套路时结束不匹配的武器势状态。 */
  async clearMismatchedWeaponStyle(weaponType, weaponSubtype = "") {
    const matchedSubtype = this.resolveWeaponStyleSubtype(weaponType, weaponSubtype);
    for (const effect of [...(this.effects ?? [])]) {
      if (effect.getFlag?.("xjzl-system", "slug") !== "wuqishi") continue;
      const requiredSubtype = effect.getFlag("xjzl-system", "weaponSubtype");
      if (effect.getFlag("xjzl-system", "weaponType") === weaponType
        && (!requiredSubtype || requiredSubtype === matchedSubtype)) continue;
      await ActiveEffectManager.removeEffect(this, effect.id, effect.getFlag("xjzl-system", "stacks") || 1);
    }
  }

  /**
   * 注册当前派生周期内的系统状态免疫；仅接受 CONFIG.statusEffects 中存在的 slug。
   * @param {string|string[]} slugs - 系统状态 slug 或 slug 数组
   * @param {object|null} [source=null] - 免疫来源文档，用于 UI 说明
   * @returns {void}
   */
  registerEffectImmunities(slugs, source = null) {
    const values = Array.isArray(slugs)
      ? slugs
      : slugs instanceof Set
        ? [...slugs]
        : slugs && typeof slugs === "object"
          ? Object.values(slugs)
          : [slugs];
    if (!this._effectImmunities) this._effectImmunities = new Map();
    this._immunityRules ??= [];

    const stack = this._scriptContextStack;
    const context = source ?? stack?.[stack.length - 1]?.item ?? stack?.[stack.length - 1]?.effect;
    const sourceDocument = context?.documentName === "ActiveEffect"
      && context.parent?.documentName === "Item"
      ? context.parent
      : context;
    const sourceLabel = sourceDocument?.name || "未知来源";

    for (const rawSlug of values) {
      const slug = typeof rawSlug === "string" ? rawSlug : String(rawSlug ?? "");
      if (!slug) continue;
      if (!CONFIG.statusEffects?.[slug]) {
        // 同一 Actor 实例只警告同一错误一次，避免每次派生计算反复刷屏。
        this._warnedUnknownImmunitySlugs ??= new Set();
        if (!this._warnedUnknownImmunitySlugs.has(slug)) {
          this._warnedUnknownImmunitySlugs.add(slug);
          console.warn(`XJZL | 忽略未知系统状态免疫 slug: ${slug}`, {
            actor: this.name,
            source: sourceLabel
          });
        }
        continue;
      }
      if (!this._effectImmunities.has(slug)) this._effectImmunities.set(slug, new Set());
      this._effectImmunities.get(slug).add(sourceLabel);
      const sourceUuid = context?.uuid ?? null;
      if (!this._immunityRules.some(entry => entry.sourceUuid === sourceUuid
        && (sourceUuid != null || entry.sourceLabel === sourceLabel)
        && entry.rule.kind === "exact" && entry.rule.slugs.length === 1 && entry.rule.slugs[0] === slug)) {
        this._immunityRules.push({ rule: { kind: "exact", enabled: true, slugs: [slug] }, source: context, sourceUuid, sourceInstanceUuid: context?.uuid ?? null, sourceLabel });
      }
    }
  }

  /** 注册已校验的自定义、范围、伤害和手动免疫，保留每条规则的 AE 来源。 */
  registerImmunityRules(rules, source = null) {
    if (!Array.isArray(rules)) return;
    const contextStack = this._scriptContextStack;
    const contextSource = source ?? contextStack?.[contextStack.length - 1]?.item
      ?? contextStack?.[contextStack.length - 1]?.effect ?? null;
    const sourceDocument = contextSource?.documentName === "ActiveEffect" && contextSource.parent?.documentName === "Item"
      ? contextSource.parent : contextSource;
    const sourceLabel = sourceDocument?.name ?? "未知来源";
    const sourceUuid = sourceDocument?.uuid ?? null;
    const sourceInstanceUuid = contextSource?.uuid ?? null;
    for (const rawRule of rules) {
      const rule = normalizeImmunityRule(rawRule);
      if (rule?.enabled === false) continue;
      if (!rule) {
        const warned = sourceDocument && typeof sourceDocument === "object"
          ? (this._warnedInvalidImmunityRules ??= new WeakSet())
          : (this._warnedSourceLessImmunityRules ??= new Set());
        const warningKey = sourceDocument && typeof sourceDocument === "object"
          ? sourceDocument : JSON.stringify(rawRule);
        if (!warned.has(warningKey)) {
          warned.add(warningKey);
          console.warn("XJZL | 忽略格式无效的免疫规则", { actor: this.name, source: sourceLabel });
        }
        continue;
      }
      const signature = JSON.stringify(rule);
      if (this._immunityRules.some(entry => entry.sourceInstanceUuid === sourceInstanceUuid
        && entry.signature === signature)) continue;
      this._immunityRules.push({ rule, source: sourceDocument, sourceUuid, sourceInstanceUuid, sourceLabel, signature });
      if (rule.kind === "exact" && !rule.durations && !rule.relations) {
        for (const slug of rule.slugs) {
          if (!this._effectImmunities.has(slug)) this._effectImmunities.set(slug, new Set());
          this._effectImmunities.get(slug).add(sourceLabel);
        }
      }
    }
  }

  /** 同步判定 AE 是否被当前来源免疫；仅使用实例字段，不猜名称或来源关系。 */
  checkEffectImmunity(effect, context = {}) {
    // 物品被动直接作用于持有者。Actor 上的独立实例不能仅凭 transfer 判为被动。
    if (effect?.parent?.documentName === "Item" && effect.transfer) {
      return { immune: false, matches: [], status: null };
    }
    const info = XJZLActiveEffect.getStatusInfo(effect, this);
    // 未分类技术标记不因稳定 slug 被误当状态；规则 AE 显式填写 statusCategory。
    const effectSlug = info?.slug ?? XJZLActiveEffect.getSystemStatusSlug(effect);
    if (!effectSlug) return { immune: false, matches: [], status: null };
    const relation = info?.relation ?? getEffectSourceRelation(effect, this);
    const matches = [];
    for (const entry of this._immunityRules ?? []) {
      if (context.excludeSourceUuid && entry.sourceUuid === context.excludeSourceUuid) continue;
      if (effect?.uuid && (entry.sourceInstanceUuid ?? entry.sourceUuid) === effect.uuid) continue;
      const rule = entry.rule;
      // 仅凭标识无法确定实例期限和施加者，不能把系统模板的默认期限当成实际期限。
      if (context.slugOnly && (rule.durations || rule.relations)) continue;
      let matched = false;
      if (rule.kind === "exact") {
        matched = rule.slugs.includes(effectSlug)
          && (!rule.durations || rule.durations.includes(getEffectDurationKind(effect)))
          && (!rule.relations || rule.relations.includes(relation));
      } else if (rule.kind === "range") {
        matched = matchesRangeImmunity(rule, info, effect, relation);
      }
      if (matched) matches.push({ rule, source: entry.source, sourceUuid: entry.sourceUuid, sourceLabel: entry.sourceLabel });
    }
    return { immune: matches.length > 0, matches, status: info };
  }

  /** 判断对指定伤害种类是否存在启用的常驻免疫。 */
  hasDamageImmunity(type) {
    return (this._immunityRules ?? []).some(({ rule }) => rule.kind === "damage" && rule.types.includes(type));
  }

  /** 判断内力流失免疫；普通内力支付不会调用此查询。 */
  hasMpLossImmunity() {
    return (this._immunityRules ?? []).some(({ rule }) => rule.kind === "damage" && rule.mpLoss);
  }

  /** 只查询手动判定项目，不自动拦截相关行动或伤害。 */
  hasManualImmunity(key) {
    return (this._immunityRules ?? []).some(({ rule }) => rule.kind === "manual" && rule.key === key);
  }

  /** 返回带来源身份的只读免疫摘要；展示层可按权限筛选来源。 */
  getImmunitySummary({ viewer = game.user } = {}) {
    return (this._immunityRules ?? []).map(({ rule, source, sourceUuid, sourceInstanceUuid, sourceLabel }) => {
      const canSeeSource = canViewImmunitySource(source, viewer);
      const sourceEffect = source?.documentName === "ActiveEffect"
        ? source
        : (sourceInstanceUuid ? globalThis.fromUuidSync?.(sourceInstanceUuid) : null);
      return {
        rule: foundry.utils.deepClone(rule),
        sourceLabel: canSeeSource ? sourceLabel : null,
        sourceUuid: canSeeSource ? sourceUuid : null,
        sourceDurationLabel: canSeeSource && sourceEffect?.documentName === "ActiveEffect"
          ? ActiveEffectManager.getDurationLabel(sourceEffect) : null
      };
    });
  }

  /** 由权威端串行净化已存在且仍被当前规则命中的 AE，不恢复此前移除的效果。 */
  cleanseImmuneEffects() {
    if (this.type === "container") return Promise.resolve([]);
    const key = this.uuid ?? this.id;
    const previous = effectImmunityCleanseQueues.get(key);
    const current = (previous ?? Promise.resolve()).catch(err => {
      console.error("XJZL | 上次免疫净化失败，继续处理后续请求:", err);
    }).then(async () => {
      if (!this.isOwner) return xjzlSocket.executeAsGM("cleanseImmuneEffects", this.uuid);
      const removed = [];
      // 每次文档变更后读取最新派生结果，局部重建 AE 缓存会丢失 passive 注册的规则。
      for (const { id } of [...(this.effects ?? [])]) {
        const effect = this.effects.get(id);
        if (!effect || !this.checkEffectImmunity(effect).immune) continue;
        const stacks = effect.getFlag?.("xjzl-system", "stacks") || 1;
        await ActiveEffectManager.removeEffect(this, effect.id, stacks);
        if (!this.effects.get(id)) {
          removed.push({ id: effect.id, slug: effect.getFlag?.("xjzl-system", "slug") ?? null, name: effect.name });
        }
      }
      return removed;
    }).finally(() => {
      if (effectImmunityCleanseQueues.get(key) === current) effectImmunityCleanseQueues.delete(key);
    });
    effectImmunityCleanseQueues.set(key, current);
    return current;
  }

  /**
   * 判断 Actor 是否免疫指定系统状态。
   * @param {string} slug - CONFIG.statusEffects 中的系统状态 slug
   * @returns {boolean}
   */
  hasEffectImmunity(slug) {
    if (!slug) return false;
    if (this._effectImmunities?.has(slug)) return true;
    const status = CONFIG.statusEffects?.[slug];
    return !!status && this.checkEffectImmunity({ ...status, statuses: [status.id] }, { slugOnly: true }).immune;
  }

  /**
   * 获取指定免疫的来源名称，返回副本以防止外部修改缓存。
   * @param {string} slug - 系统状态 slug
   * @returns {string[]}
   */
  getEffectImmunitySources(slug) {
    return [...(this._effectImmunities?.get(slug) ?? [])];
  }

  /**
   * 提供给角色面板的只读免疫摘要。
   * @returns {{slug: string, name: string, sources: string[]}[]}
   */
  get effectImmunities() {
    return [...(this._effectImmunities ?? [])].map(([slug, sources]) => ({
      slug,
      name: game.i18n.localize(CONFIG.statusEffects?.[slug]?.name ?? slug),
      sources: [...sources]
    }));
  }

  /**
   * 准备用于骰子检定的数据 (Roll Data)
   * 这决定了骰点公式中可通过 @ 引用的属性
   */
  getRollData() {
    // --- 容器直接返回基础数据，不进行属性映射 ---
    if (this.type === "container") return super.getRollData();
    const data = super.getRollData();
    const sys = this.system;

    // 1. 将七维属性添加到顶层，方便引用
    // 例如: @liliang 代替 @stats.liliang.total
    if (sys.stats) {
      for (const [key, stat] of Object.entries(sys.stats)) {
        if (stat && typeof stat === 'object') {
          data[key] = stat.total || 0;
        }
      }
    }

    // 2. 将资源添加到顶层
    // 例如: @hp, @mp, @rage
    // 【V14 升级 S1.16】V14 的 applyActiveEffects 与 TokenDocument._getReplacementData 会在
    // 数据准备中途（prepareEmbeddedDocuments 阶段，早于 prepareDerivedData）调用 getRollData
    // 解析变更里的 @ 引用；此时 creature 的鸭子类型资源尚未补建，直接读取会中断数据准备。
    // hp 缺失时映射 creature 的真实体力 tili.value（保持鸭子类型语义，避免初始阶段 @hp 取 0），
    // mp/rage 缺失按 mock 语义兜底 0。当前无任何脚本使用 @resources.hp.value，不做二级支持。
    if (sys.resources) {
      data.hp = sys.resources.hp?.value ?? sys.resources.tili?.value ?? 0;
      data.mp = sys.resources.mp?.value ?? 0;
      data.rage = sys.resources.rage?.value ?? 0;
    }

    // 3. 创建战斗属性的快捷方式 (Combat Shortcuts)
    // 派生结果以 xxxTotal 形式存储，此处映射为顶层快捷键供公式引用
    if (sys.combat) {
      // 先攻 (Initiative)
      // 映射后，公式里可以用 @init 或 @combat.initiativeTotal
      data.init = sys.combat.initiativeTotal || 0;

      // 速度 (Speed) -> @speed
      data.speed = sys.combat.speedTotal || 0;

      // 闪避 (Dodge) -> @dodge
      data.dodge = sys.combat.dodgeTotal || 0;

      // 命中 (Hit)
      data.hitWai = sys.combat.hitWaigongTotal || 0;
      data.hitNei = sys.combat.hitNeigongTotal || 0;

      // 暴击 (Crit)
      data.critWai = sys.combat.critWaigongTotal || 0;
      data.critNei = sys.combat.critNeigongTotal || 0;
    }

    return data;
  }

  /**
   * 重写：决定哪些特效应该显示在 Token 图标上，为了在token上显示那些没有持续时间的非被动的AE
   * 核心逻辑：显示所有“临时特效”以及所有“非被动传输的特效”
   */
  get temporaryEffects() {
    // 1. 获取所有当前生效的特效
    const effects = this.appliedEffects;

    // 2. 过滤
    return effects.filter(e => {
      // A. 如果特效被禁用，不显示
      if (e.disabled) return false;

      // B. 如果没有图标，或者图标是默认的神秘人，不显示
      if (!e.img || e.img === "icons/svg/mystery-man.svg") return false;

      // C. 核心修改：
      // 情况1: 是系统认定的临时特效 (有持续时间 或 是通用状态) -> 显示
      if (e.isTemporary) return true;

      // 情况2: 是“非传输”特效 (即 transfer: false) -> 显示
      // 这意味着它是通过脚本、消耗品或技能“施加”在身上的，而不是装备自带的
      // 满足“持续到战斗结束的Buff”这一需求
      if (e.transfer === false) return true;

      // 其他情况 (如装备自带的无时限被动) -> 不显示
      return false;
    });
  }

  /* -------------------------------------------- */
  /*  核心脚本引擎 (Script Engine)                 */
  /* -------------------------------------------- */

  /**
   * [核心] 收集当前 Actor 身上所有符合触发条件的脚本
   * @param {String} trigger - 触发时机 (来自 SCRIPT_TRIGGERS, 如 'attack')
   * @param {Object|Item} [contextItem] - (可选) 当前正在交互的具体对象 (如招式数据 move，或物品 item)
   * @param {Object} [options] - 附加收集选项
   * @param {Object|null} [options.brokenStance] - 本次受击刚被击破的原架招快照 { itemId, moveId }
   * @returns {Array} 脚本对象数组 [{ script, label, source }]
   */
  collectScripts(trigger, contextItem = null, options = {}) {
    // --- 容器没有脚本逻辑 ---
    if (this.type === "container") return [];
    const scripts = [];

    // 1. 内功 (Neigong) - 从 active_neigong 指向的 Item 中读取
    const neigongId = this.system.martial?.active_neigong;
    if (neigongId) {
      const neigong = this.items.get(neigongId);
      // 注意：读取的是 system.current.scripts (这是我们在 DataModel 里算好的当前阶段数据)
      if (neigong?.system?.current?.scripts) {
        neigong.system.current.scripts.forEach(s => {
          if (s.trigger === trigger && s.active) {
            scripts.push({
              script: s.script,
              label: s.label || neigong.name,
              source: neigong
            });
          }
        });
      }
    }

    // 2. 装备 (Weapon, Armor, Qizhen) - 筛选已装备的

    // 获取破衣标记
    // 注意：我们在 applyDamage 前已经把 flags 解析到 xjzlStatuses 里了
    // 但在 collectScripts 运行时机可能不同，最稳妥是用 getFlag
    const isArmorBroken = this.getFlag("xjzl-system", "ignoreArmorEffects");

    // 定义受破衣影响的部位
    const bodySlots = ["head", "top", "bottom", "shoes"];

    const equipments = this.items.filter(i =>
      ["weapon", "armor", "qizhen"].includes(i.type) &&
      i.system.equipped &&
      i.system.scripts // 确保有脚本字段
    );

    for (const item of equipments) {
      // --- 破衣拦截逻辑 ---
      if (isArmorBroken && item.type === "armor") {
        // 进一步检查是否属于身体部位 (排除掉护身符等可能也是 armor 类型的特殊物品)
        if (bodySlots.includes(item.system.type)) {
          continue; // 跳过此物品，不收集其脚本
        }
      }
      item.system.scripts.forEach(s => {
        if (s.trigger === trigger && s.active) {
          scripts.push({
            script: s.script,
            label: s.label || item.name,
            source: item
          });
        }
      });
    }

    // =====================================================
    // 2.5 特效/特性 (Trait) - 全局生效，无条件收集
    // =====================================================
    const traits = this.itemTypes.trait || [];
    for (const item of traits) {
      if (item.system.scripts) {
        item.system.scripts.forEach(s => {
          // 同样的，检查触发时机和开关
          if (s.trigger === trigger && s.active) {
            scripts.push({
              script: s.script,
              label: s.label || item.name,
              source: item
            });
          }
        });
      }
    }

    // =====================================================
    // 3. 当前激活的架招 (Active Stance) 或本次破架原架招快照
    // =====================================================
    // 架招开启后，应当视为常驻被动效果，直到关闭
    const martial = this.system.martial;
    // 架招背景触发器白名单见模块作用域的 STANCE_BACKGROUND_TRIGGERS
    // 检查：架招激活 + 有记录的 Move ID + 有记录的 Item ID
    const activeStanceRef = (martial?.stanceActive && martial?.stance && martial?.stanceItemId && STANCE_BACKGROUND_TRIGGERS.includes(trigger))
      ? { itemId: martial.stanceItemId, moveId: martial.stance }
      : null;
    // 破架补收：stopStance() 已在减伤前清空 martial 状态；
    // 仅对本次命中受击链显式传入的原架招快照按 STANCE_BROKEN_TRIGGERS 补收脚本，
    // 让监听 args.isBroken 的被破脚本仍能触发，且不恢复格挡或误触 checkStance()。
    const brokenStance = options?.brokenStance;
    const brokenStanceRef = (!activeStanceRef && brokenStance?.itemId && brokenStance?.moveId && STANCE_BROKEN_TRIGGERS.includes(trigger))
      ? brokenStance
      : null;
    const stanceRef = activeStanceRef || brokenStanceRef;

    if (stanceRef) {
      const wuxueItem = this.items.get(stanceRef.itemId);
      if (wuxueItem) {
        // 在该武学中找到对应的招式
        const stanceMove = wuxueItem.system.moves.find(m => m.id === stanceRef.moveId);
        // 新增校验：只有当招式等级 > 0 时才收集脚本，免得一些被动在没有领悟的情况下就生效
        if (stanceMove && stanceMove.scripts && (stanceMove.computedLevel || 0) > 0) {
          stanceMove.scripts.forEach(s => {
            // 同样检查触发器和开关
            if (s.trigger === trigger && s.active) {
              scripts.push({
                script: s.script,
                label: s.label || stanceMove.name,
                source: wuxueItem, // 源头依然归属于该武学物品
                contextData: stanceMove
              });
            }
          });
        }
      }
    }

    // ==========================================================
    // 4. 武学全局被动 (极少数武学存在被动效果)
    // ==========================================================
    // 只有在 PASSIVE 时机，我们才遍历所有武学，寻找是否有被动脚本。
    // 这样不会影响战斗时机 (ATTACK/HIT) 的性能。
    if (trigger === SCRIPT_TRIGGERS.PASSIVE) {
      // 仅筛选特定类型的物品，大幅减少循环次数
      const passiveItems = this.itemTypes.wuxue.filter(i =>
        ["qinggong", "sanshou", "zhenfa"].includes(i.system.category)
      );

      for (const item of passiveItems) {
        // 遍历这些物品下的所有招式
        for (const move of item.system.moves) {
          // 直接跳过未入门的招式，避免被动在未入门的时候就生效
          if ((move.computedLevel || 0) <= 0) continue;
          const moveScripts = move.scripts;
          if (!moveScripts || moveScripts.length === 0) continue;
          for (const s of move.scripts) {
            // 找到 passive 脚本并激活
            if (s.trigger === trigger && s.active) {
              scripts.push({
                script: s.script,
                label: `${s.label} (${move.name} - ${item.name})`,
                source: item, // 注意：源头依然是 Item，但在脚本里可以通过 args.move 获取招式详情
                contextData: move
              });
            }
          }
        }
      }
    }

    // 5. 上下文对象 (Context Item/Move)
    // 这是在 roll()或者其他调用的时候传进来的，比如当前正在施展的招式
    if (contextItem && Array.isArray(contextItem.scripts)) {
      const contextScripts = contextItem.scripts;
      contextScripts.forEach(s => {
        if (s.trigger === trigger && s.active) {
          scripts.push({
            script: s.script,
            label: s.label || "招式特效",
            source: contextItem
          });
        }
      });
    }

    // =====================================================
    // 6. 遍历 Active Effects (AE Scripting)
    // =====================================================
    // 使用 appliedEffects 自动获得过滤后的列表 (已剔除禁用/未装备/过期)
    // 如果没有 appliedEffects (旧版本)，使用 this.effects.filter(...)
    const activeEffects = this.appliedEffects || this.effects.filter(e => !e.disabled && !e.isSuppressed);

    for (const effect of activeEffects) {
      // 使用我们在 XJZLActiveEffect 中定义的 getter 和 helper
      // 预检查优化：如果这个特效压根没有这个时机的脚本，直接跳过
      if (!effect.hasScript || !effect.hasScript(trigger)) continue;

      const effectScripts = effect.scripts; // 获取数组

      effectScripts.forEach(s => {
        // AE 脚本存储在 flags 中，不经过其他来源相同的 Schema 默认值处理，
        // 因此缺少 active 时按启用兼容，只有明确为 false 才禁用。
        if (s.trigger === trigger && s.active !== false) {
          scripts.push({
            script: s.script,
            label: s.label || effect.name,
            source: effect // 源头指向 AE 文档
          });
        }
      });
    }

    // =====================================================
    // 7. 战斗开始、回合开始、回合结束，全部武学都可以触发
    // =====================================================
    if (GLOBAL_WUXUE_TRIGGERS.includes(trigger)) {
      // 获取这名角色身上所有的武学物品
      const wuxueItems = this.itemTypes.wuxue;
      for (const item of wuxueItems) {
        // 遍历这些武学下的所有招式
        for (const move of item.system.moves) {
          // 直接跳过未入门的招式 (层数<=0不生效)
          if ((move.computedLevel || 0) <= 0) continue;

          if (!move.scripts || move.scripts.length === 0) continue;
          for (const s of move.scripts) {
            // 匹配 trigger 且 脚本处于激活状态
            if (s.trigger === trigger && s.active) {
              scripts.push({
                script: s.script,
                label: `${s.label} (${move.name} - ${item.name})`,
                source: item, // 源头依然是 Item
                contextData: move
              });
            }
          }
        }
      }
    }

    return scripts;
  }

  /**
   * [核心] 执行指定时机的脚本
   * @param {String} trigger - 触发时机
   * @param {Object} context - 传递给脚本的上下文变量 (如 { actor, target, flags ... })
   * @param {Object|Item} [contextItem] - 用于 collectScripts 的上下文对象
   * @param {Object} [options] - 传递给 collectScripts 的附加收集选项
   */
  async runScripts(trigger, context = {}, contextItem = null, options = {}) {
    if (this.type === "container") return; //容器没有脚本
    // preAttack 是声明点：契约默认布尔 true。旧入口直接调用本方法时也在此提供真实默认值，
    // 调用方与后续脚本读取到的是布尔值而非 undefined。
    if (trigger === SCRIPT_TRIGGERS.PRE_ATTACK && context.allowDamageModifiers === undefined) {
      context.allowDamageModifiers = true;
    }
    // 1. 收集脚本
    const scriptsToRun = this.collectScripts(trigger, contextItem, options);
    if (!scriptsToRun.length) return;

    // 固定本次运行的动作上下文，避免后续为被动脚本注入的 contextData 被误判为正在出招。
    const actionContext = MOVE_ACTION_RESOURCE_TRIGGERS.has(trigger) && context?.move
      ? {
        item: context.item instanceof Item ? context.item : null,
        move: context.move,
        source: "move"
      }
      : null;

    // 2. 准备基础沙盒变量
    const sandbox = this._createScriptSandbox(trigger, context);

    // 为无权限对象注入本次运行专用的 Document Proxy；runScripts 结束后恢复上下文中的原文档引用。
    const restoreSandboxDocuments = this._proxifySandbox(sandbox);

    // 3. 决定执行模式 (同步/异步)
    // Passive 和 Calc  必须同步运行，不能 await，否则会阻塞数据计算
    const isSync = [SCRIPT_TRIGGERS.PASSIVE, SCRIPT_TRIGGERS.CALC].includes(trigger);

    try {
      if (isSync) {
        this._runScriptsSync(scriptsToRun, sandbox, actionContext);
      } else {
        await this._runScriptsAsync(scriptsToRun, sandbox, actionContext);
      }
    } finally {
      restoreSandboxDocuments?.();
    }
  }

  /**
   * [内部] 构建脚本基础沙盒。仅负责注入公共变量，供 runScripts 与动态固定值等
   * 局部同步执行路径复用；不包含脚本收集、权限代理和执行逻辑。
   * @param {String} trigger - 触发时机
   * @param {Object} context - 传给脚本的上下文变量；args 及其嵌套对象（如 output）保持原引用
   * @returns {Object} 基础沙盒；属性顺序即脚本函数参数顺序，新增公共变量只需改这里
   */
  _createScriptSandbox(trigger, context = {}) {
    return {
      ...context,           // 展开传入的上下文
      args: context,        // 将上下文打包为 args 对象，方便传递给辅助函数
      actor: this,          // 始终提供 actor
      system: this.system,  // 始终提供 system
      S: this.system,       // 简写别名
      console: console,     // 允许打印日志
      game: game,           // 允许访问 game
      ui: ui,               // 允许访问 ui
      trigger: trigger,      // 告诉脚本当前是什么时机
      // 注入宏工具（按本次沙盒绑定当前目标 Token UUID，避免异步并发与多 Token 混淆）
      Macros: this._createScriptMacros(trigger, context)
    };
  }

  /**
   * 为脚本沙盒构造上下文隔离的 Macros 代理：
   * 在 preDamage / hit / 受击等持有 targetTokenUuid 的脚本里，
   * 当脚本按常规只传入 target: args.target 或 defender: args.target 时自动补全 targetTokenUuid。
   * @param {String} trigger - 当前触发器
   * @param {Object} context - 脚本上下文对象
   * @param {String} [contestScope=""] - 当前脚本条目的闭包隔离对抗作用域
   * @returns {typeof XJZLMacros} 脚本内使用的 Macros 引用
   */
  _createScriptMacros(trigger, context, contestScope = "") {
    const hasTargetTokenUuid = typeof context?.targetTokenUuid === "string" && Boolean(context.targetTokenUuid);
    const contestRollCache = context?._contestRollCache instanceof Map ? context._contestRollCache : null;
    if (!hasTargetTokenUuid && !contestRollCache) return XJZLMacros;

    const isDefenderTrigger = DEFENSIVE_TARGET_TOKEN_TRIGGERS.has(trigger);
    const injectTargetTokenUuid = (options, docKey) => {
      const tokenUuid = hasTargetTokenUuid ? context.targetTokenUuid : null;
      if (!tokenUuid || !options || typeof options !== "object" || options.targetTokenUuid !== undefined) {
        return options;
      }
      const doc = options[docKey];
      // 已直接传入 Token / TokenDocument 时交由 macros 自身提取 Token UUID
      if (!doc || doc.document || doc.documentName === "Token") return options;
      const docActorUuid = doc.actor?.uuid ?? doc.uuid ?? null;
      if (!docActorUuid) return options;
      const contextTargetUuid = context?.target?.uuid || null;
      // 攻击阶段按 target 匹配当前目标；防御受击阶段无 target 时仅匹配受击宿主自身
      const matchesTarget = contextTargetUuid
        ? docActorUuid === contextTargetUuid
        : (isDefenderTrigger && docActorUuid === this.uuid);
      if (!matchesTarget) return options;
      return { ...options, targetTokenUuid: tokenUuid };
    };

    return new Proxy(XJZLMacros, {
      get: (target, prop, receiver) => {
        if (hasTargetTokenUuid && prop === "requestSave") {
          return (options, ...rest) => XJZLMacros.requestSave(injectTargetTokenUuid(options, "target"), ...rest);
        }
        if (hasTargetTokenUuid && prop === "requestContest") {
          return options => XJZLMacros.requestContest(injectTargetTokenUuid(options, "defender"), context._contestGroup);
        }
        if (contestRollCache && prop === "runContest") {
          return options => XJZLMacros.runContest(options, contestRollCache, contestScope);
        }
        return Reflect.get(target, prop, receiver);
      }
    });
  }

  /**
   * 构造脚本执行栈帧，集中记录来源物品、主动招式及当前目标 Token 关联。
   */
  _buildScriptStackFrame(trigger, sandbox, entry, thisItem, thisEffect, actionContext) {
    return {
      item: thisItem,
      effect: thisEffect,
      label: entry.label,
      contextData: entry.contextData || null,
      actionItem: actionContext?.item || null,
      actionMove: actionContext?.move || null,
      actionSource: actionContext?.source || null,
      targetUuid: sandbox.args?.target?.uuid || null,
      targetTokenUuid: sandbox.args?.targetTokenUuid || null,
      hostActorUuid: this.uuid || null,
      isDefenderTrigger: DEFENSIVE_TARGET_TOKEN_TRIGGERS.has(trigger)
    };
  }

  /**
   * 为当前脚本条目绑定闭包隔离的 ask，执行后恢复沙盒原状。
   * ask 闭包绑定本次宿主、触发器与脚本来源，不使用全局“当前异步脚本”变量；
   * passive/calc 绑定调用即同步抛错的桩函数，未知触发器在绑定时即报错。
   * 进战/回合触发器额外绑定事件 Combat 作用域，战斗删除时由管理器取消问询。
   * @param {Object} sandbox - 本次触发共享的脚本沙盒
   * @param {Object} entry - 当前脚本条目（含 label 与 source）
   * @returns {Function|null} 恢复函数；绑定失败（未知触发器）时返回 null
   */
  _bindScriptAsk(sandbox, entry) {
    let boundAsk;
    try {
      boundAsk = ScriptInteractionManager.createScriptAsk({
        actor: this,
        trigger: sandbox.trigger,
        label: entry.label,
        source: entry.source ?? null,
        // 普通受击不因 game.combat 存在就绑定战斗作用域；仅生命周期触发器
        // 且上下文确有事件 Combat 时携带。
        combat: GLOBAL_WUXUE_TRIGGERS.includes(sandbox.trigger)
          ? (sandbox.args?.combat ?? null)
          : null
      });
    } catch (err) {
      // 绑定即报错：交由当前条目的异常处理记录，不静默跳过。
      console.error(`XJZL | 脚本交互绑定失败 [${entry.label}] (${this.name}):`, err);
      return null;
    }
    const askExisted = Object.prototype.hasOwnProperty.call(sandbox, "ask");
    const previousAsk = sandbox.ask;
    sandbox.ask = boundAsk;
    return () => {
      if (askExisted) sandbox.ask = previousAsk;
      else delete sandbox.ask;
    };
  }

  /**
   * 为当前脚本条目绑定来源隔离的 counters 门面，执行后恢复沙盒原状。
   * 同步触发器（passive/calc）内调用任意写入口会在产生 Promise 前同步抛错。
   * 主动招式在 collectScripts 中以 move 对象作为 entry.source，此处复用已完成回退的
   * thisItem / thisEffect 作为实际归属文档，并将 move 保留为 contextData 供来源名称与图标解析。
   * @param {Object} sandbox - 本次触发共享的脚本沙盒
   * @param {Object} entry - 当前脚本条目（含 label、source 与可选 contextData）
   * @param {Item|ActiveEffect|null} [thisItem=null] - 解析后的所属物品或 AE 兼容别名
   * @param {ActiveEffect|null} [thisEffect=null] - 解析后的所属 AE
   * @returns {Function} 恢复函数
   */
  _bindScriptCounters(sandbox, entry, thisItem = null, thisEffect = null) {
    const ownerDoc = thisEffect ?? thisItem ?? entry.source ?? null;
    const contextData = entry.contextData
      ?? (entry.source && entry.source !== thisItem && entry.source !== thisEffect ? entry.source : null);
    const boundCounters = createScriptCounters(this, {
      source: ownerDoc,
      contextData,
      castId: sandbox.args?.castId ?? null,
      trigger: sandbox.trigger,
      label: entry.label
    });
    const countersExisted = Object.prototype.hasOwnProperty.call(sandbox, "counters");
    const previousCounters = sandbox.counters;
    sandbox.counters = boundCounters;
    return () => {
      if (countersExisted) sandbox.counters = previousCounters;
      else delete sandbox.counters;
    };
  }

  /**
   * 临时把脚本来源招式注入 sandbox.move / args.move，并返回精确恢复函数。
   * @param {Object} sandbox - 本次触发共享的脚本沙盒
   * @param {Object} contextData - 来源招式数据
   * @returns {Function} 恢复函数；未注入时返回 null
   */
  _injectContextMove(sandbox, contextData) {
    if (!contextData) return null;
    const args = sandbox.args;
    const moveExisted = Object.prototype.hasOwnProperty.call(sandbox, "move");
    const argsMoveExisted = args && Object.prototype.hasOwnProperty.call(args, "move");
    const previousMove = sandbox.move;
    const previousArgsMove = args?.move;

    sandbox.move = contextData;
    if (args) args.move = contextData;

    return () => {
      if (moveExisted) sandbox.move = previousMove;
      else delete sandbox.move;
      if (args) {
        if (argsMoveExisted) args.move = previousArgsMove;
        else delete args.move;
      }
    };
  }

  /**
   * [内部] 同步执行 (用于 Passive, Calc)
   * @param {Object[]} scripts - 已收集并按顺序执行的脚本条目
   * @param {Object} sandbox - 本次触发共享的脚本沙盒
   * @param {Object|null} actionContext - 仅在主动招式阶段存在的资源来源上下文
   */
  _runScriptsSync(scripts, sandbox, actionContext = null) {
    // 初始化执行上下文栈
    if (!this._scriptContextStack) this._scriptContextStack = [];
    // preAttack 的声明保护与 attack/preDamage 的数值拦截共用逐段快照机制：
    // 声明仅接纳本招式自身脚本；数值拦截的资格在阶段开始时锁定一次，脚本运行中
    // 改写只读标志不能解除核心限制。
    const externalDamageInputLocked = sandbox.trigger === SCRIPT_TRIGGERS.PRE_ATTACK
      || isExternalDamageInputLocked(sandbox.trigger, sandbox.args);
    // 原始动作招式引用：在临时注入（背景招式 contextData）前保存，用于区分自身与外部脚本来源。
    const actionMove = sandbox.move;
    for (const entry of scripts) {
      let restoreMove = null;
      let restoreAsk = null;
      let restoreCounters = null;
      // 无资格脚本运行前快照攻击输入，脚本结束后立即还原；finally 中也要可访问，须在 try 外声明。
      let externalDamageInput = null;
      // 同步写入防护的恢复函数：脚本执行期间（含嵌套派生/面板计算）保持生效，异常退出同样恢复。
      let exitSyncGuard = null;
      try {
        // 动态注入 thisItem，指向当前脚本所属的物品
        // 这样脚本里写 thisItem.system.xxx 就能读到自己的数据
        // 主要用于类似装备上带的受击特效等没有传入 contextItem 的情况，可以找到触发的物品
        let thisItem = null;
        let thisEffect = null;

        if (entry.source instanceof Item) {
          // 情况A: 源头是物品
          thisItem = entry.source;
        }
        else if (entry.source instanceof ActiveEffect) {
          // 情况B: 源头是特效
          thisEffect = entry.source;
          // 兼容性指向：让 thisItem 也指向 AE，防止脚本报错
          thisItem = entry.source;
        }
        // 如果此时 thisItem 仍为空，尝试从沙盒上下文(args)中获取
        // 招式脚本会将武学物品作为 'item' 传入上下文
        if (!thisItem && sandbox.item instanceof Item) {
          thisItem = sandbox.item;
        }
        // 临时注入来源招式，脚本执行后精确恢复，避免污染同一批后续脚本。
        restoreMove = this._injectContextMove(sandbox, entry.contextData);
        // 同步触发器绑定调用即抛错的 ask 桩：passive/calc 禁止交互，调用入口立即同步报错。
        restoreAsk = this._bindScriptAsk(sandbox, entry);
        // 绑定来源隔离的 counters 门面；同步期写入口在产生 Promise 前同步抛错。
        restoreCounters = this._bindScriptCounters(sandbox, entry, thisItem, thisEffect);
        sandbox.thisItem = thisItem;
        sandbox.thisEffect = thisEffect;
        // 每个脚本都可能通过 await 更新 Actor；重新绑定可避免同一触发批次中的后续脚本读取旧 system。
        sandbox.system = this.system;
        sandbox.S = this.system;
        // 入栈：记录当前正在执行的脚本来源
        this._scriptContextStack.push(
          this._buildScriptStackFrame(sandbox.trigger, sandbox, entry, thisItem, thisEffect, actionContext)
        );
        // 记录同步执行来源：本段脚本内的文档写入/资源消耗/GM 委托会被同步阻断
        exitSyncGuard = enterSyncScriptContext({
          actorName: this.name,
          trigger: sandbox.trigger,
          label: entry.label
        });
        if (externalDamageInputLocked) externalDamageInput = captureExternalDamageInput(sandbox, actionMove, entry);
        // 构建函数: new Function("变量名1", ..., "脚本内容")
        const paramNames = Object.keys(sandbox);
        const paramValues = Object.values(sandbox);
        // console.log(`[XJZL] 执行脚本 [${entry.label}]:`, entry.script);
        // 这里的 entry.script 就是用户填写的 JS 代码字符串
        const fn = getCompiledScript(Function, paramNames, entry.script);
        fn(...paramValues);
      } catch (err) {
        console.error(`[XJZL] 同步脚本错误 [${sandbox.trigger}] [${entry.label}] (${this.name}):`, err);
        // 写入防护的违规向操作者节流提示，避免每次渲染刷屏；普通脚本错误仍只写控制台
        notifySyncScriptViolation(err);
      }
      finally {
        exitSyncGuard?.();
        restoreExternalDamageInput(sandbox, externalDamageInput);
        restoreMove?.();
        restoreCounters?.();
        restoreAsk?.();
        // 出栈：无论成功失败，保证栈的清洁
        this._scriptContextStack.pop();
      }
    }
  }

  /**
   * [内部] 异步执行 (用于 Attack, Hit, TurnStart...)
   * @param {Object[]} scripts - 已收集并按顺序执行的脚本条目
   * @param {Object} sandbox - 本次触发共享的脚本沙盒
   * @param {Object|null} actionContext - 仅在主动招式阶段存在的资源来源上下文
   */
  async _runScriptsAsync(scripts, sandbox, actionContext = null) {
    // 初始化执行上下文栈
    if (!this._scriptContextStack) this._scriptContextStack = [];
    // preAttack 的声明保护与 attack/preDamage 的数值拦截共用逐段快照机制：
    // 声明仅接纳本招式自身脚本；数值拦截的资格在阶段开始时锁定一次，脚本运行中
    // 改写只读标志不能解除核心限制。
    const externalDamageInputLocked = sandbox.trigger === SCRIPT_TRIGGERS.PRE_ATTACK
      || isExternalDamageInputLocked(sandbox.trigger, sandbox.args);
    // 原始动作招式引用：在临时注入（背景招式 contextData）前保存，用于区分自身与外部脚本来源。
    const actionMove = sandbox.move;
    const hasContestRollCache = sandbox.args?._contestRollCache instanceof Map;
    const baseMacros = sandbox.Macros;
    const contestEntrySeq = hasContestRollCache ? new Map() : null;

    for (const entry of scripts) {
      let restoreMove = null;
      let restoreAsk = null;
      let restoreCounters = null;
      // 无资格脚本运行前快照攻击输入，脚本结束后立即还原；finally 中也要可访问，须在 try 外声明。
      let externalDamageInput = null;
      try {
        // 动态注入 thisItem，指向当前脚本所属的物品
        // 这样脚本里写 thisItem.system.xxx 就能读到自己的数据
        // 主要用于类似装备上带的受击特效等没有传入 contextItem 的情况，可以找到触发的物品
        let thisItem = null;
        let thisEffect = null;

        if (entry.source instanceof Item) {
          // 情况A: 源头是物品
          thisItem = entry.source;
        }
        else if (entry.source instanceof ActiveEffect) {
          // 情况B: 源头是特效
          thisEffect = entry.source;
          // 兼容性指向：让 thisItem 也指向 AE，防止脚本报错
          thisItem = entry.source;
        }
        // 如果此时 thisItem 仍为空，尝试从沙盒上下文(args)中获取
        // 招式脚本会将武学物品作为 'item' 传入上下文
        if (!thisItem && sandbox.item instanceof Item) {
          thisItem = sandbox.item;
        }
        // 临时注入来源招式，脚本执行后精确恢复，避免污染同一批后续脚本。
        restoreMove = this._injectContextMove(sandbox, entry.contextData);
        // 为当前条目绑定闭包隔离的 ask；passive/calc 为同步抛错桩。
        restoreAsk = this._bindScriptAsk(sandbox, entry);
        // 为当前条目绑定来源隔离的 counters 门面，执行后恢复。
        restoreCounters = this._bindScriptCounters(sandbox, entry, thisItem, thisEffect);
        if (hasContestRollCache) {
          const scopeBase = `${entry.source?.uuid ?? thisItem?.uuid ?? ""}|${entry.label ?? ""}|${entry.script ?? ""}`;
          const seq = (contestEntrySeq.get(scopeBase) ?? 0) + 1;
          contestEntrySeq.set(scopeBase, seq);
          sandbox.Macros = this._createScriptMacros(sandbox.trigger, sandbox.args, `${scopeBase}#${seq}`);
        }
        sandbox.thisItem = thisItem;
        sandbox.thisEffect = thisEffect;
        // 每个脚本都可能通过 await 更新 Actor；重新绑定可避免同一触发批次中的后续脚本读取旧 system。
        sandbox.system = this.system;
        sandbox.S = this.system;
        // 入栈：记录当前正在执行的脚本来源
        this._scriptContextStack.push(
          this._buildScriptStackFrame(sandbox.trigger, sandbox, entry, thisItem, thisEffect, actionContext)
        );
        if (externalDamageInputLocked) externalDamageInput = captureExternalDamageInput(sandbox, actionMove, entry);
        const paramNames = Object.keys(sandbox);
        const paramValues = Object.values(sandbox);
        // console.log(`[XJZL] 执行脚本 [${entry.label}]:`, entry.script);
        const fn = getCompiledScript(AsyncFunction, paramNames, entry.script);
        await fn(...paramValues);
      } catch (err) {
        // 中止可能被嵌套伤害入口包装为 XJZLResourceCommitError：按 scriptAbort 身份识别，
        // 只放行本宿主的中止（其他宿主的中止仍按普通脚本错误隔离，不误停当前业务）。
        if (isScriptAbortError(err) && (!err.actorUuid || err.actorUuid === this.uuid)) {
          // 宿主删除等中止：向上透传并停止该宿主余下脚本；伤害入口按资源提交语义包装。
          console.error(`XJZL | 脚本交互中止，停止余下脚本 [${entry.label}] (${this.name}):`, err);
          throw err;
        }
        console.error(`[XJZL] 异步脚本错误 [${entry.label}]:`, err);
        ui.notifications.error(game.i18n.format("XJZL.Script.Notifications.EffectExecutionFailed", { label: entry.label }));
      } finally {
        if (hasContestRollCache) sandbox.Macros = baseMacros;
        restoreExternalDamageInput(sandbox, externalDamageInput);
        restoreMove?.();
        restoreCounters?.();
        restoreAsk?.();
        // 出栈：无论成功失败，保证栈的清洁
        this._scriptContextStack.pop();
      }
    }
  }

  /* -------------------------------------------- */
  /*  其他辅助方法 (Helpers)                       */
  /* -------------------------------------------- */

  /**
   * 属性检定配置弹窗
   * @param {Object} context - 包含显示所需的数据
   */
  async _promptAttributeTestConfig(context) {
    const formId = `attr-test-${foundry.utils.randomID()}`;

    // 合并 ID 到上下文
    const templateData = { ...context, formId };

    const content = await renderTemplate("systems/xjzl-system/templates/apps/attribute-test-config.hbs", templateData);

    const title = typeof context.dialogTitle === "string" && context.dialogTitle.trim()
      ? context.dialogTitle.trim()
      : `${context.label} 检定配置`;
    return foundry.applications.api.DialogV2.wait({
      window: { title, icon: "fas fa-dice-d20" },
      content: content,

      render: (event) => {
        const root = document.getElementById(formId);
        if (!root) return;

        root.addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-action]");
          if (!btn) return;
          e.preventDefault();

          const action = btn.dataset.action;
          const targetName = btn.dataset.target;
          const input = root.querySelector(`input[name="${targetName}"]`);

          if (input) {
            let val = parseInt(input.value) || 0;
            if (action === "increase") val++;
            else if (action === "decrease") val--;
            input.value = val;
          }
        });
      },

      buttons: [{
        action: "ok",
        label: "投掷",
        icon: "fas fa-check",
        default: true,
        callback: () => {
          const root = document.getElementById(formId);
          if (!root) return { bonus: 0, level: 0 };

          return {
            bonus: parseInt(root.querySelector('[name="bonus"]').value) || 0,
            level: parseInt(root.querySelector('[name="level"]').value) || 0
          };
        }
      }],
      rejectClose: false,
      close: () => null
    });
  }

  /**
   * 经脚本交互通道向宿主控制者中继检定配置（promptTarget: "controller"）：
   * 只转发已算好的面板数据并收回答案，Roll/发卡/后果仍留在本端。
   * 交互资格已在 rollAttributeTest 同步入口校验（触发器/来源由脚本显式绑定），
   * 这里的管理器校验仅为防御性再检查。
   * @param {Object} context - _promptAttributeTestConfig 同形的面板数据
   * @param {Object} options - rollAttributeTest 的原始选项（interactionTrigger 等）
   * @returns {Promise<Object|null>} answered 时 { bonus, level }；取消/超时/失败返回 null
   */
  async _promptAttributeTestConfigViaController(context, options = {}) {
    const sourceDoc = options.interactionSource instanceof Item
      ? options.interactionSource
      : (options.interactionSource instanceof ActiveEffect ? options.interactionSource : null);
    // 事件 Combat 同样由脚本显式传入：异步交错下 Actor 共用的脚本栈顶不属于
    // 当前调用者，进战/回合触发器应传 args.combat 以绑定战斗作用域（删除时取消）。
    const answer = await ScriptInteractionManager.promptControllerAttributeTestConfig({
      actor: this,
      trigger: options.interactionTrigger,
      label: options.interactionLabel ?? context.label,
      source: sourceDoc,
      requester: options.interactionRequester ?? null,
      combat: options.interactionCombat ?? null,
      check: context
    });
    // 只有 answered 携带 action/values；取消/超时按既有契约返回 null，中止错误向上透传。
    if (answer.status !== "answered" || answer.action !== "roll") {
      options._onControllerCancel?.(answer);
      return null;
    }
    return { bonus: answer.values.bonus, level: answer.values.level };
  }

  /**
   * 执行属性或技能检定（同步入口）。
   * promptTarget: "controller" 的交互资格在调用语句本身同步校验：passive/calc
   * 与未知触发器立即抛错，不产生 rejected Promise（同步脚本不能 await）。
   * 剩余流程见 _rollAttributeTestAsync。
   *
   * @param {String} key 属性或技能的键名 (如 "liliang", "qiaoshou")
   * @param {Object} options 额外配置
   * @param {Number} options.level 临时优劣势层级 (正数=优, 负数=劣)
   * @param {Number} options.bonus 额外数值加值
   * @param {String} options.flavor 自定义 Flavor 文本
   * @param {Boolean} options.skipDialog 跳过配置弹窗，保持零交互
   * @param {String} options.promptTarget 配置弹窗归属："caller"（默认，本机弹窗）或
   *   "controller"（向宿主控制者中继配置，仅收集手动 bonus/level；Roll 与后果仍在本端）。
   * @param {String} options.interactionTrigger controller 中继必传：当前脚本触发器。
   *   异步脚本可交错执行，Actor 共用上下文栈的栈顶不属于当前调用者，必须由脚本
   *   显式绑定（沙盒变量 `trigger`），不得传其他触发器。
   * @param {Document} [options.interactionSource] controller 中继的脚本来源（Item/AE），
   *   用于来源删除中止与日志定位；省略时不做来源复核。
   * @param {Actor} [options.interactionRequester] 跨角色向受检目标控制者中继时的发起宿主（如攻击者）；
   *   提供时按目标控制者路由，并校验发送者对该发起宿主的所有权。
   * @param {String} [options.interactionLabel] controller 中继的脚本标签（日志用）。
   * @param {String} [options.dialogTitle] 仅本机配置弹窗使用的自定义窗口标题（不进入 controller 中继载荷）。
   * @returns {Promise<Roll>} 返回 Roll 实例；取消配置弹窗时返回 null
   */
  rollAttributeTest(key, options = {}) {
    // skipDialog 保持零交互契约：本次根本没有配置弹窗，交互资格校验不得阻断正常投骰。
    if (options.promptTarget === "controller" && !options.skipDialog) {
      // 与 ask 相同的同步入口阻断：同步脚本不能 await 检定 Promise，
      // 资格校验必须在调用处同步抛错，而不是等待后才出现的 rejected Promise。
      const interactionDecision = resolveInteractionDecision(options.interactionTrigger);
      if (!interactionDecision) {
        throw new Error(`XJZL | 未知触发器不能发起检定配置问询 [${this.name}, ${options.interactionTrigger}, ${key}]`);
      }
      if (interactionDecision === INTERACTION_DECISION.FORBIDDEN) {
        throw new XJZLScriptInteractionForbiddenError(
          `passive/calc 同步脚本禁止检定交互（promptTarget: "controller"）[${this.name}，${options.interactionTrigger}，${key}]。`,
          { actorName: this.name, trigger: options.interactionTrigger, label: key }
        );
      }
    }
    return this._rollAttributeTestAsync(key, options);
  }

  /** rollAttributeTest 的异步实现体；除同步检定交互阻断外与原行为一致。 */
  async _rollAttributeTestAsync(key, options = {}) {
    // --- 容器没有属性 ---
    if (this.type === "container") return null;

    const sys = this.system;

    let labelKey = "";
    let val = 0;          // 基础等级 (属性值/技能总值/技艺总值)
    let extraBonus = 0;   // 内部额外加值 (如技艺书提供的检定加值，非玩家临时输入的)
    let type = "unknown";

    // 1. 识别类型 (Stat vs Skill)
    // 直接使用 Config 判断，比检查 sys 对象更准确
    const isWuxingFamily = key === "wuxing" || ["wuxue", "jianding", "bagua", "shili"].includes(key);
    if (CONFIG.XJZL.attributes[key]) {
      val = sys.stats[key]?.total || 0;
      // 如果是属性(stat)且 key 不是 "wuxing"，则将数值除以 10 向下取整
      // 例如: 力量 165 -> 16
      if (key !== "wuxing") {
        val = Math.floor(val / 10);
      }
      labelKey = CONFIG.XJZL.attributes[key];
      // 读取属性专属的检定修正 + 全局属性/技能检定修正（排除悟性）
      extraBonus = (sys.stats[key]?.checkMod || 0) + (!isWuxingFamily ? (sys.checks?.checkMod || 0) : 0);
      type = "stat";
    }
    else if (CONFIG.XJZL.skills[key]) {
      val = sys.skills[key]?.total || 0;
      labelKey = CONFIG.XJZL.skills[key];
      // 全局属性/技能检定修正排除悟性系技能（wuxue / jianding / bagua / shili）
      extraBonus = (sys.skills[key]?.checkMod || 0) + (!isWuxingFamily ? (sys.checks?.checkMod || 0) : 0);
      type = "skill";
    }
    else if (CONFIG.XJZL.arts[key]) {
      const art = sys.arts[key];
      // 基础值 = 技艺等级
      val = art?.total || 0;

      // 技艺特有的检定加成 (Buff + 书籍 + 全局技艺检定)
      // 这些加成不加在等级上，但加在检定结果上
      extraBonus = (art?.checkMod || 0) + (art?.bookCheck || 0) + (sys.checks?.artMod || 0);

      labelKey = CONFIG.XJZL.arts[key];
      type = "art";
    }
    else if (CONFIG.XJZL.weaponTypes[key] && sys.combat?.weaponRanks?.[key]) {
      // --- D. 武器等级 (Weapon Ranks) ---
      // 只有在 Config 里有定义，且 Actor 数据里确实有这个 Rank 时才执行
      const rank = sys.combat.weaponRanks[key];
      val = rank.total || 0; // 直接取 Total

      // 武器等级检定是硬过的，不吃任何内置加成
      extraBonus = 0;

      labelKey = CONFIG.XJZL.weaponTypes[key];
      type = "weaponRank";
    }
    else {
      ui.notifications.warn(`未知的属性/技能键名: ${key}`);
      return null;
    }

    const label = game.i18n.localize(labelKey);

    // =====================================================
    // 1.5 玩家交互弹窗
    // =====================================================
    const rawGlobalLevel = this.xjzlStatuses.globalCheckLevel || 0;
    // 全局优势不作用于悟性及悟性系技能，也不能抵消其全局劣势；指定 CheckLevel 始终保留
    let sysLevel = isWuxingFamily
      ? (this._wuxingGlobalCheckLevel ?? (rawGlobalLevel > 0 ? 0 : rawGlobalLevel))
      : rawGlobalLevel;
    const selfFlagKey = `${key}CheckLevel`;
    sysLevel += (this.xjzlStatuses[selfFlagKey] || 0);

    let manualBonus = options.bonus || 0;
    let manualLevel = options.level || 0;

    // 除非显式跳过，否则弹出配置框
    if (!options.skipDialog) {

      // 将系统当前的状态传给弹窗显示
      const context = {
        label: label,
        baseVal: val,        // 当前面板等级
        sysBonus: extraBonus, // 系统额外修正
        sysLevel: sysLevel,   // 系统优劣势
        defaultBonus: manualBonus,
        defaultLevel: manualLevel
      };
      // controller 只中继配置（交互资格已在同步入口校验，触发器/来源由脚本显式绑定）；
      // caller 与未知取值保持原有本机弹窗体验，dialogTitle 仅传给本机弹窗以免污染跨端载荷。
      const localDialogTitle = typeof options.dialogTitle === "string" && options.dialogTitle.trim()
        ? options.dialogTitle.trim()
        : null;
      const dialogConfig = options.promptTarget === "controller"
        ? await this._promptAttributeTestConfigViaController(context, options)
        : await this._promptAttributeTestConfig(localDialogTitle ? { ...context, dialogTitle: localDialogTitle } : context);

      // 如果玩家点了关闭/取消，中止流程
      if (!dialogConfig) return null;

      // 这里的逻辑是：弹窗里的值 是 最终的手动修正值
      // 如果 options.bonus 传了 2，弹窗里默认显示 2。如果玩家改成了 3，那就是 3。
      // 所以我们直接覆盖，而不是累加 (因为 defaultBonus 已经传进去了)
      manualBonus = dialogConfig.bonus;
      manualLevel = dialogConfig.level;
    }

    // =====================================================
    // 2. 计算优劣势层级 (Level Calculation)
    // =====================================================
    // 最终层级 = 系统层级 + 手动层级
    const totalLevel = sysLevel + manualLevel;

    // =====================================================
    // 3. 构建骰子公式
    // =====================================================
    let dice = "1d20";
    let rollTypeLabel = "";

    if (totalLevel > 0) {
      dice = "2d20kh";
      rollTypeLabel = " (优势)";
    }
    else if (totalLevel < 0) {
      dice = "2d20kl";
      rollTypeLabel = " (劣势)";
    }

    // 构造公式: 1d20 + @val + @extra(内部加值) + @bonus(手动加值)
    // 为了公式整洁，只有当值不为0时才拼接到字符串里
    let formula = `${dice} + @val`;
    if (extraBonus !== 0) formula += " + @extra";
    if (manualBonus !== 0) formula += " + @bonus";

    const rollData = {
      val: val,
      extra: extraBonus,
      bonus: manualBonus
    };

    // 4. 执行投掷
    const roll = new Roll(formula, rollData);
    await roll.evaluate();

    // === 静默模式拦截 ===
    // 如果 options.chatMessage 为 false，则直接返回 roll 对象，不发消息
    // 这样 ChatManager 拿到 roll 后可以更新到对抗卡片里
    if (options.chatMessage === false) {
      // 既然不发卡片，最好在这里播放一下 3D 骰子，否则玩家不知道投了
      if (game.dice3d) game.dice3d.showForRoll(roll, game.user, true);
      return roll;
    }

    // 5. 准备消息
    const flavorText = options.flavor || `${this.name} 进行 ${label} 检定${rollTypeLabel}`;

    // 在下面的tomessage会自动调用动画，所以这里可以不用调用了
    // if (game.dice3d) game.dice3d.showForRoll(roll, game.user, true);

    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor: flavorText,
      flags: {
        "xjzl-system": {
          type: "attribute-test", // 消息类型
          attribute: key,         // 检定 Key
          testType: type,         // stat / skill
          level: totalLevel       // 最终层级 (方便 Debug)
        }
      }
    };

    await roll.toMessage(messageData);
    return roll;
  }

  /**
   * 辅助方法：获取当前角色可用的穴位列表
   */
  getAvailableAcupoints() {
    if (this.type === "container") return []; //容器直接返回
    const occupiedPoints = new Set();
    this.itemTypes.qizhen.forEach(i => {
      if (i.system.equipped && i.system.acupoint) {
        occupiedPoints.add(i.system.acupoint);
      }
    });

    const available = [];
    const standardJingmai = this.system.jingmai.standard;

    for (const [key, isOpen] of Object.entries(standardJingmai)) {
      // 这里记得要把 XJZL 配置对象引进来，或者通过 CONFIG.XJZL 访问
      const labelKey = CONFIG.XJZL.acupoints[key] || key;

      if (isOpen && !occupiedPoints.has(key)) {
        available.push({
          key: key,
          label: game.i18n.localize(labelKey)
        });
      }
    }
    return available;
  }


  /**
   * 验证属性点更新是否合法
   * @param {string} fieldName - 字段名 (如 "system.stats.liliang.assigned")
   * @param {number} newValue - 新的值
   * @returns {Object} { valid: boolean, message: string, oldValue: number }
   */
  canUpdateStat(fieldName, newValue) {
    if (this.type === "container") return { valid: false }; //容器直接返回
    // 1. 获取旧值
    const oldValue = foundry.utils.getProperty(this, fieldName) || 0;

    // 2. 负数检查
    if (newValue < 0) {
      return { valid: false, message: "分配值不能为负数。", oldValue };
    }

    // 3. 余额检查
    const currentFree = this.system.stats.freePoints.total; // 基于 DataModel 自动计算的
    const delta = newValue - oldValue;

    if (currentFree - delta < 0) {
      return {
        valid: false,
        message: `自由属性点不足！剩余: ${currentFree}, 需要: ${delta}`,
        oldValue
      };
    }

    return { valid: true };
  }

  /**
   * 根据当前 _source 与派生上限计算需要截断的资源更新。
   * 纯计算函数，不读取锁、不提交。
   */
  _computeResourceClampUpdates() {
    const res = this.system.resources;
    const updates = {};
    const getSource = (path) => foundry.utils.getProperty(this._source, path) || 0;

    // 怒气是野兽和侠客共有的
    if (res.rage) {
      const sourceRage = getSource("system.resources.rage.value");
      const maxRage = res.rage.max || 10;
      if (sourceRage > maxRage) updates["system.resources.rage.value"] = maxRage;
    }

    if (this.type === "creature") {
      if (res.tili) {
        const sourceTili = getSource("system.resources.tili.value");
        const maxTili = res.tili.max;
        if (sourceTili > maxTili) updates["system.resources.tili.value"] = maxTili;
      }
    } else {
      const sourceHP = getSource("system.resources.hp.value");
      if (sourceHP > res.hp.max) updates["system.resources.hp.value"] = res.hp.max;

      const sourceMP = getSource("system.resources.mp.value");
      if (sourceMP > res.mp.max) updates["system.resources.mp.value"] = res.mp.max;
    }

    return updates;
  }

  /**
   * 强制资源完整性检查 (Integrity Check)
   * 职责：如果 数据库原值 > 当前计算出的上限，则执行截断写入。
   * 覆盖范围：HP, MP, Tili (野兽), Rage (怒气)
   * @param {Object} [options] - resourceTransaction=true 时合并进当前资源事务，不另行派发。
   * @returns {Promise<void>}
   */
  async _enforceResourceIntegrity({ resourceTransaction = false } = {}) {
    // --- 容器没有这些资源，直接跳过 ---
    if (this.type === "container") return;

    // 事务路径：调用方已经持有资源锁，这里只计算并提交，不再次加锁，也不派发。
    if (resourceTransaction) {
      const updates = this._computeResourceClampUpdates();
      if (!foundry.utils.isEmpty(updates)) {
        await super.update(updates, { xjzlResourceTransaction: true });
      }
      return;
    }

    // 非事务路径：读取、计算、提交必须处于同一资源锁内，避免等待锁期间值已被其他业务修改。
    const { changes } = await this._withResourceCommitLock(async () => {
      const updates = this._computeResourceClampUpdates();
      if (foundry.utils.isEmpty(updates)) return { changes: [] };

      const applicableFields = this._getApplicableResourceFields();
      const before = this._snapshotResources(applicableFields);
      await super.update(updates, { xjzlResourceTransaction: true });
      return { changes: this._computeResourceChanges(applicableFields, before) };
    });

    if (changes.length > 0) {
      const clampContext = inheritScriptResourceContext(this, { cause: "resourceClamp" });
      await this._dispatchResourceChanges(changes, clampContext);
    }
  }

  /**
   * 执行伤害链中的单段脚本触发；宿主删除等脚本中止按既有资源错误语义包装，
   * committed 标记真实主资源提交状态：调用端不能把已提交后效的失败当作整笔未提交，
   * 也不会对可选费用（如 preTake 中已扣的内力）自动重试整笔业务。
   * 普通脚本错误仍由脚本执行器隔离，不会进入本方法。
   * @param {String} trigger - SCRIPT_TRIGGERS 中的触发器名
   * @param {Object} context - 传给脚本的阶段上下文
   * @param {Object} [options]
   * @param {boolean} options.committed - 主资源更新是否已提交
   * @param {Array} [options.resourceChanges] - 已提交时的实际资源变化
   * @param {Object|null} [options.brokenStance] - 本次破架刚解除的原架招快照 { itemId, moveId }
   */
  async _runDamageScripts(trigger, context, { committed, resourceChanges = null, brokenStance = null } = {}) {
    try {
      await this.runScripts(trigger, context, null, brokenStance ? { brokenStance } : undefined);
    } catch (err) {
      // 嵌套伤害传来的中止可能已带包装：识别 scriptAbort 身份并保留原始中止，
      // 使同一宿主的中止继续穿过外层调用（外层运行器同样按该身份识别）。
      if (!isScriptAbortError(err)) throw err;
      const wrapper = new XJZLResourceCommitError(`XJZL | 伤害流程因宿主删除中止 [${this.name}, ${trigger}]`, {
        committed,
        phase: `scriptAbort:${trigger}`,
        actorUuid: this.uuid,
        resourceChanges,
        originalError: err
      });
      wrapper.scriptAbort = isScriptAbortError(err) && err.name === "XJZLScriptAbortError" ? err : err.scriptAbort;
      throw wrapper;
    }
  }

  /**
   * [核心] 伤害结算处理函数
   * 流程：AVOIDED -> PRE_DEFENSE -> (计算暴击/防御) -> PRE_TAKE -> (扣血) -> DAMAGED
   * 结算完成后广播受击视觉反馈；特效失败不改变结算结果。
   * 入口保持同步：passive/calc 同步脚本调用时在任何 await 之前抛错阻断。
   * @param {Object} data - 伤害参数包
   * @returns {Object} 结算结果
   */
  applyDamage(data) {
    assertNoSyncScriptWrite("Actor.applyDamage", { document: this.name });
    return this._applyDamage(data);
  }

  /** 结算实际伤害，并按本次受击 Token 定位视觉反馈。 */
  async _applyDamage(data) {
    // [权限拦截]
    if (!this.isOwner) {
      // 统一走资源上下文序列化：attacker/item 等 Document 转 UUID，GM 端按 UUID 还原，避免跨 Socket 丢失。
      const socketData = serializeResourceContext(data);
      return unwrapResourceSocketResult(await xjzlSocket.executeAsGM("applyDamage", this.uuid, socketData));
    }

    const resolvedTargetTokenUuid = data?.targetTokenUuid || this.token?.uuid || null;
    const showDamageFloaty = (content, style) =>
      this.showFloatyText(content, style, resolvedTargetTokenUuid, true);

    // --- 容器受到攻击不处理，或者返回0伤害 ---
    if (this.type === "container") {
      showDamageFloaty("无效", { fill: "#cccccc" });
      return { finalDamage: 0 };
    }

    // =====================================================
    // 0. 野兽/怪物特化逻辑 (Creature Logic)
    // =====================================================
    if (this.type === "creature") {
      let { amount, isHit, isCrit, applyCritDamage } = data;
      const creatureDamageType = data.type || "waigong";

      // 1. 未命中直接返回
      if (!isHit) {
        showDamageFloaty("闪避", { fontSize: 32, fill: "#ffffff" });
        return { finalDamage: 0, isDead: false };
      }

      if (this.hasDamageImmunity?.(creatureDamageType)) {
        showDamageFloaty("免疫", { fill: "#ffff00" });
        return { finalDamage: 0, tiliLost: 0, hpLost: 0, hutiLost: 0, mpLost: 0,
          isDead: false, isDying: false, isHit: true, immune: true, immunityReason: creatureDamageType };
      }

      // 与标准伤害流程保持一致：把来源 item/move/source 一并交给资源事务与 resourceChanged，避免野兽伤害丢失物品溯源。
      const creatureResourceContext = {
        cause: "damage",
        attacker: data.attacker || null,
        target: this,
        type: creatureDamageType,
        damageType: creatureDamageType,
        move: data.move || null,
        item: data.item || null,
        source: data.source || "extra"
      };

      // 2. 获取配置
      const mode = game.settings.get("xjzl-system", "creatureDamageMode");
      const scalingBase = game.settings.get("xjzl-system", "creatureDamageScaling");
      const protection = this.system.combat.protectionTotal || 0;

      let tiliLost = 0;
      let actualTiliLost = 0;
      let isDead = false;

      // 3. 伤害计算
      if (isCrit && applyCritDamage !== false) {
        amount = Math.floor(amount * 2); // 暴击翻倍
      }
      if (amount > protection) {
        if (mode === "strict") {
          tiliLost = 1; // A. 规则书模式：固定扣 1
        } else {
          // B. 倍率模式：根据伤害量计算
          const divisor = Math.max(protection, scalingBase);
          tiliLost = Math.floor(amount / divisor);
          tiliLost = Math.max(1, tiliLost);
        }

        // 执行扣除
        const current = this.system.resources.tili.value;
        if (current > 0) {
          const actualLost = Math.min(current, tiliLost);
          const newVal = current - actualLost;

          const resourceTransaction = await this._commitResourceChanges(
            { "system.resources.tili.value": newVal },
            creatureResourceContext
          );
          actualTiliLost = Math.min(actualLost, Math.max(0, current - this.system.resources.tili.value));

          // 视觉反馈按更新后实际体力差值生成，避免取消或裁剪更新仍显示预估损失。
          if (actualTiliLost > 0) {
            let flavor = `-${actualTiliLost} 体力`;
            let color = "#ff0000";
            let size = 32;

            // 暴击时的视觉反馈
            if (isCrit) {
              flavor = `暴击! ${flavor}`;
              size = 48;
              color = "#ff4500";
            }

            showDamageFloaty(flavor, { fill: color, fontSize: size });
          }

          // 死亡检查
          if (newVal <= 0) {
            isDead = true;
            const hasDead = this.effects.some(e => e.statuses.has("dead"));
            if (!hasDead) {
              await this.toggleStatusEffect("dead", { overlay: true, active: true });
            }
          }

          await this._dispatchResourceChanges(resourceTransaction.changes, creatureResourceContext);
        }
      } else {
        // 未破防
        showDamageFloaty("未破防", { fill: "#cccccc" });
      }

      const finalDamageResult = {
        finalDamage: tiliLost, tiliLost: tiliLost, hpLost: 0, hutiLost: 0, mpLost: 0,
        isDead: isDead, isDying: false, isHit: true
      };

      // 野兽特化逻辑的溯源 Hook (仅限脚本引擎调用的伤害)，用于后续的数据统计功能
      const damageType = creatureDamageType;
      const attacker = data.attacker || null;
      let isScriptDamage = false; // 防重复拦截锁

      if (game.settings.get("xjzl-system", "enableCombatStats") && attacker && attacker._scriptContextStack?.length > 0) {
        isScriptDamage = true; // <== 锁上，后面的常规统计不再执行
        const ctx = attacker._scriptContextStack[attacker._scriptContextStack.length - 1];
        const sourceItem = ctx.item || ctx.effect || null;
        const sourceName = sourceItem ? sourceItem.name : ctx.label;

        Hooks.callAll("xjzl.scriptDamageDealt", {
          eventType: "script_damage",
          attacker: attacker,
          defender: this,
          damageType: damageType,
          sourceItem: sourceItem,
          sourceName: sourceName,
          result: finalDamageResult
        });
      }

      // === [战斗统计] 野兽伤害 ===
      if (game.settings.get("xjzl-system", "enableCombatStats") && !isScriptDamage) {
        Hooks.callAll("xjzl.combatStatRecord", {
          eventType: "damage",
          attacker: data.attacker || null,
          defender: this,
          source: data.source || "extra",
          move: data.move || null,
          item: data.item || null,
          damageType: damageType,
          amount: finalDamageResult.finalDamage,
          hutiLost: 0,
          mpLost: 0,
          tiliLost: finalDamageResult.tiliLost,
          isHit: finalDamageResult.isHit,
          isCrit: data.isCrit || false,
          isBroken: false,
          isDying: false,
          isDead: finalDamageResult.isDead
        });
      }

      // 原返回值保留理论体力损失；视觉只读取实际扣除，避免对零体力野兽误播受击。
      queueHitEffect(this, data, { finalDamage: tiliLost, tiliLost: actualTiliLost }, xjzlSocket);

      return finalDamageResult;
    }

    // =====================================================
    // 1. 初始化与解构
    // =====================================================
    const {
      amount,             // 原始伤害 (面板)
      type = "waigong",   // 伤害类型
      element = "none",       // 伤害元素类型（阴、柔、阳、刚、太极）
      attacker = null,    // 攻击者 Actor
      isHit = true,       // 是否命中
      isBroken = false,   // 是否被破防 (状态，不可逆)
      brokenStance = null,// 本次受击刚被击破的原架招快照 { itemId, moveId }
      targetKanpo = 0,    // 接收敌方看破值，用于战斗统计功能
      isSkill = true,     // false表示普通攻击
      move = null,
      item = null,
      source = "extra"    // 伤害来源标识 (move, basic, both, dot, extra)，默认是extra也就是额外伤害，用来处理哪些伤害应该触发濒死、易伤等问题
    } = data;

    const castAction = data.castAction ? normalizeCastAction(data.castAction, null) : null;

    // 仅当本次确实破架且传入了有效架招快照时补收原架招受击脚本；
    // 不挂 Actor 状态，确保多段后续跳与嵌套反伤不会重复触发。
    const effectiveBrokenStance = (isBroken && brokenStance?.itemId && brokenStance?.moveId)
      ? { itemId: String(brokenStance.itemId), moveId: String(brokenStance.moveId) }
      : null;

    // 魍魉心诀类能力：攻击者携带 dyingTargetMpAbsorbOneToOne 标记（由内功 passive 声明，随派生数据每轮重建），
    // 且目标在本笔结算开始前已处于濒死时，第一轮常规伤害的内力抵伤比例按 1:1。
    // 两项都在实际伤害入口读取：本笔伤害才使目标进入濒死的不享受，后续独立伤害重新判断；
    // 脚本追加伤害、延期请求卡后果只要正确传入 attacker，即经过同一判断。
    const hasDyingMpAbsorbOneToOne = attacker?.xjzlStatuses?.dyingTargetMpAbsorbOneToOne === true;
    // 按有效状态集合判断（appliedEffects 已剔除禁用/抑制），避免把已禁用的濒死效果当作生效状态
    const targetWasDying = (this.appliedEffects ?? this.effects).some(e => e.statuses.has("dying"));

    // 构建可配置对象 (Mutable Config)
    // 这里的属性允许被 PRE_DEFENSE 脚本修改
    const config = {
      // 穿透规则
      ignoreBlock: data.ignoreBlock || false,
      ignoreDefense: data.ignoreDefense || false,
      ignoreStance: data.ignoreStance || false,

      // 暴击规则 (允许脚本修改暴击状态)
      isCrit: data.isCrit || false,
      applyCritDamage: data.applyCritDamage ?? true,

      element: element
    };
    // =====================================================
    // 2. 闪避处理 (Trigger: AVOIDED)
    // =====================================================
    if (!isHit) {
      const avoidContext = {
        attacker: attacker,
        target: this,
        targetTokenUuid: resolvedTargetTokenUuid,
        type: type,
        baseDamage: amount,
        isCrit: config.isCrit, // 虽然未命中，但把暴击意图传过去也无妨
        move: move,
        item: item,
        outcome: { isHit: false, isBroken: isBroken } // 只读结果
      };

      injectCastActionArgs(avoidContext, castAction);
      await this._runDamageScripts(SCRIPT_TRIGGERS.AVOIDED, avoidContext, { committed: false });

      // 飘字：闪避
      showDamageFloaty("闪避", { fontSize: 32, fill: "#ffffff" });

      return { finalDamage: 0, hpLost: 0, isDead: false };
    }

    // =====================================================
    // 3. 防御前置脚本 (Trigger: PRE_DEFENSE)
    // =====================================================
    // 此时尚未计算暴击倍率，也未计算防御减伤
    // 目的：修改 config (如：免疫暴击、强制无视防御、获得临时抗性)，
    //       或通过 output.damage 在减伤结算前重写本笔伤害的基准值（"受到X类型伤害时+Y"类附加效果）
    const preDefContext = {
      attacker: attacker,
      target: this,
      targetTokenUuid: resolvedTargetTokenUuid,
      type: type,
      damageType: type, // 与 type 完全等价，确保脚本无论用 args.type 还是 args.damageType 都能取到
      baseDamage: amount, // 原始面板伤害
      element: config.element,
      isBroken: isBroken, // 本次是否破架（供 preDefense 阶段的被破架招脚本判断）
      move: move,
      item: item,
      // 可写容器：脚本改写 output.damage 后，暴击倍率与防御/格挡/抗性均按新值结算
      output: { damage: amount },
      // 允许修改的配置 (包括 isCrit)
      config: config
    };

    injectCastActionArgs(preDefContext, castAction);
    await this._runDamageScripts(SCRIPT_TRIGGERS.PRE_DEFENSE, preDefContext, { committed: false, brokenStance: effectiveBrokenStance });

    // 常驻伤害免疫在护盾和可消耗 PRE_TAKE 能力前结束此笔伤害；仍保留闪避与 PRE_DEFENSE 契约。
    if (this.hasDamageImmunity(type)) {
      showDamageFloaty("免疫", { fill: "#ffff00" });
      return { finalDamage: 0, hpLost: 0, hutiLost: 0, mpLost: 0, isDead: false,
        isDying: false, isHit: true, immune: true, immunityReason: type };
    }

    // PRE_DEFENSE 允许脚本修改效果和战斗属性；此处重新读取，避免后续减伤沿用旧快照。
    const combat = this.system.combat;

    // =====================================================
    // 4. 计算理论伤害 (Calculation)
    // =====================================================
    // 注意：这里的暴击计算必须在 PRE_DEFENSE 之后
    // 这样脚本里 config.isCrit = false 才能生效
    // PRE_DEFENSE 改写的基准值优先；脚本未提供有效数值时沿用原始 amount
    let calculatedDamage = amount;
    const scriptedBase = preDefContext.output?.damage;
    if (typeof scriptedBase === "number" && Number.isFinite(scriptedBase)) {
      calculatedDamage = scriptedBase;
    }

    if (config.isCrit && config.applyCritDamage) {
      calculatedDamage = Math.floor(calculatedDamage * 2);
    }
    // =====================================================
    // 5. 计算减伤 (Mitigation)
    // 逻辑：伤害 - 防御 - 格挡 - 抗性
    // =====================================================

    // A. 基础防御 (Defense)
    let defenseVal = 0;
    if (!config.ignoreDefense) { // 使用 config 中的值
      if (type === "waigong") defenseVal = combat.defWaigongTotal || 0;
      else if (type === "neigong") defenseVal = combat.defNeigongTotal || 0;
    }

    // B. 格挡 (Block)
    let blockVal = 0;
    if (type === "waigong" || type === "neigong") { //只有内外功才有格挡
      if (!config.ignoreBlock) { // 使用 config 中的值
        let total = combat.blockTotal || 0;
        // 无视架招处理：仅扣除架招加值，保留基础格挡
        if (config.ignoreStance) {
          const stancePart = combat.stanceBlockValue || 0;
          total = Math.max(0, total - stancePart);
        }
        blockVal = total;
      }
    }


    // C. 抗性 (Resistance)
    const resMap = combat.resistances;
    const globalRes = resMap.global.total || 0;
    let skillRes = 0
    if (type === "waigong" || type === "neigong") {
      skillRes = isSkill ? (resMap.skill?.total || 0) : 0;
    }
    let specificRes = 0;

    switch (type) {
      case "bleed": specificRes = resMap.bleed.total; break;
      case "poison": specificRes = resMap.poison.total; break;
      case "fire": specificRes = resMap.fire.total; break;
      case "mental": specificRes = resMap.mental.total; break;
      case "liushi": specificRes = resMap.liushi.total; break;
      case "neigong": specificRes = resMap.neigong.total; break;
      case "waigong": specificRes = resMap.waigong.total; break;
      default: specificRes = 0; break;
    }
    const totalRes = globalRes + specificRes + skillRes;
    // D. 执行减法
    let reducedDamage = calculatedDamage - defenseVal - blockVal - totalRes;
    // 检查是否允许伤害归零 (默认为 false，即保底 1)
    // 某些情况下我们允许伤害归零
    // 或者不是内外功伤害，保底也为0
    // 或者如果招式自带的面板基础伤害(amount)为 0，说明是纯控制/特殊机制招式，不触发保底 1 伤害！
    let minDamage = 0;
    if (amount > 0) {
      minDamage = (data.ignoreMinDamage || !["waigong", "neigong"].includes(type)) ? 0 : 1;
    }
    reducedDamage = Math.max(minDamage, reducedDamage);
    // =====================================================
    // 6. 受伤前置/护盾脚本 (Trigger: PRE_TAKE)
    // =====================================================
    // 此时已完成防御计算，准备扣血
    // 目的：护盾(Shields)、完全免疫(Abort)、最终数值修正
    const takeContext = {
      attacker: attacker,
      target: this,
      targetTokenUuid: resolvedTargetTokenUuid,
      type: type,
      damageType: type, // 与 type 完全等价，确保脚本无论用 args.type 还是 args.damageType 都能取到
      element: config.element,
      baseDamage: amount,        // 原始面板
      calcDamage: reducedDamage, // 减伤后理论值

      isCrit: config.isCrit,     // 使用最终确定的暴击状态
      isBroken: isBroken,
      move: move,
      item: item,
      config: config,            // 传入配置备查

      // 允许修改的输出对象
      output: {
        damage: reducedDamage, // 脚本修改这个值来做护盾
        abort: false           // 脚本设为 true 可完全免疫
      }
    };

    injectCastActionArgs(takeContext, castAction);
    await this._runDamageScripts(SCRIPT_TRIGGERS.PRE_TAKE, takeContext, { committed: false, brokenStance: effectiveBrokenStance });

    // 脚本可能强行中止 (如无敌)
    if (takeContext.output.abort) {
      showDamageFloaty("免疫", { fill: "#ffff00" });
      return { finalDamage: 0, hpLost: 0, isDead: false };
    }

    // 获取脚本修改后的最终伤害
    let finalDamage = Math.floor(takeContext.output.damage);

    // =====================================================
    // 7. 资源扣除 (Deduction)
    // =====================================================
    // PRE_TAKE 可能先消耗或恢复资源；扣除伤害必须基于脚本执行后的最新状态。
    const postTakeSystem = this.system;
    const resources = postTakeSystem.resources;
    const originalHP = resources.hp.value;

    // --- 计算流失伤害 ---
    let liushiDamage = 0;
    // 仅招式、普攻、复合、Dot 触发易伤，额外伤害(extra)不触发
    const validYishangSources = ["move", "basic", "both", "dot"];
    if (finalDamage > 0 && validYishangSources.includes(source)) {
      liushiDamage += (this.xjzlStatuses.bleedOnHit || 0);
      if (["waigong", "neigong"].includes(type)) {
        liushiDamage += (this.xjzlStatuses.wuxueBleedOnHit || 0);
      }
      if (liushiDamage > 0 && !this.hasDamageImmunity("liushi")) {
        const liushiRes = postTakeSystem.combat.resistances?.liushi?.total || 0;
        liushiDamage = Math.max(0, liushiDamage - liushiRes);
      } else if (this.hasDamageImmunity("liushi")) liushiDamage = 0;
    }

    // 准备更新
    const updates = {};
    let currentHuti = resources.huti ?? 0;
    let currentHP = resources.hp.value;
    let currentMP = resources.mp.value;

    let stdHutiLost = 0, stdHpLost = 0, stdMpLost = 0;
    let liuHutiLost = 0, liuHpLost = 0, liuMpLost = 0;
    let isDying = false;
    let isDead = false;

    // 内部辅助：扣除逻辑
    const applyDeduction = (dmg, ratio) => {
      let res = { h: 0, p: 0, m: 0 };
      if (dmg <= 0) return res;

      let remaining = dmg;

      // A. 扣护体
      if (currentHuti > 0 && remaining > 0) {
        const hTake = Math.min(currentHuti, remaining);
        currentHuti -= hTake;
        res.h += hTake;
        remaining -= hTake;
      }

      // B. 扣气血
      if (remaining > 0) {
        if (currentHP > remaining) {
          currentHP -= remaining;
          res.p += remaining;
          remaining = 0;
        } else {
          const hpTake = currentHP;
          currentHP = 0;
          res.p += hpTake;
          remaining -= hpTake;
          if (hpTake > 0) isDying = true; // 只有确实扣了血导致归零，才算“刚刚濒死”
        }
      }

      // C. 扣内力
      if (remaining > 0) {
        const mpDamage = Math.ceil(remaining / ratio);
        const mpTake = Math.min(currentMP, mpDamage);

        currentMP -= mpTake;
        res.m += mpTake;

        if (mpDamage > mpTake) isDead = true;
      }
      return res;
    }

    // 第一轮：常规伤害 (内/外功 5:1抵扣，其他 1:1)；攻击者具备能力且目标原已濒死时按 1:1
    const standardRatio = (hasDyingMpAbsorbOneToOne && targetWasDying) ? 1 : ((type === "waigong" || type === "neigong") ? 5 : 1);
    const stdRes = applyDeduction(finalDamage, standardRatio);
    stdHutiLost = stdRes.h; stdHpLost = stdRes.p; stdMpLost = stdRes.m;

    // 第二轮：流失伤害 (1:1)
    const liuRes = applyDeduction(liushiDamage, 1);
    liuHutiLost = liuRes.h; liuHpLost = liuRes.p; liuMpLost = liuRes.m;

    // 更新数据库
    const totalHutiLost = stdHutiLost + liuHutiLost;
    const totalHpLost = stdHpLost + liuHpLost;
    const totalMpLost = stdMpLost + liuMpLost;

    if (totalHutiLost > 0) updates["system.resources.huti"] = currentHuti;
    if (totalHpLost > 0) updates["system.resources.hp.value"] = currentHP;
    if (totalMpLost > 0) updates["system.resources.mp.value"] = currentMP;

    let resourceTransaction = { result: null, changes: [] };
    let actualDamageChanges = [];
    // committed 必须反映真实提交结果：更新被 preUpdate 取消或无实际差值时按未提交处理，
    // 不能因进入濒死/死亡/受击后效阶段就假定主资源已提交。
    let mainResourceCommitted = false;
    if (!foundry.utils.isEmpty(updates)) {
      // 采样与判定必须在同一资源锁内完成：锁外余额差会混入排队期间其他操作的变化，
      // 不能用锁外余额差证明本笔提交。快照在 preTake 脚本（可能已扣可选费用）之后、
      // 本笔提交边界内取值，只度量本次伤害提交本身的差值。
      await this._withResourceCommitLock(async () => {
        const applicableFields = this._getApplicableResourceFields();
        const beforeDamage = this._snapshotResources(applicableFields);
        // 先提交资源，待 DYING/DEATH/DAMAGED 原有流程完成后再派发资源后效。
        resourceTransaction = await this._commitResourceChanges(updates, {
          cause: "damage",
          attacker,
          target: this,
          type,
          damageType: type,
          element: config.element,
          move,
          item,
          source
        }, {}, { lockHeld: true });
        actualDamageChanges = this._computeResourceChanges(applicableFields, beforeDamage);
        mainResourceCommitted = actualDamageChanges.length > 0;
      });
    }

    // =====================================================
    // 8. 状态触发 (Status Triggers)
    // =====================================================
    const statusCtx = {
      attacker: attacker,
      target: this,
      targetTokenUuid: resolvedTargetTokenUuid,
      damage: finalDamage,
      isBroken: isBroken, // 供 dying / death 阶段的被破架招及常规防御脚本读取破架状态
      preventDying: false,
      preventDeath: false
    };

    const wasDead = this.effects.some(e => e.statuses.has("dead"));

    if (!wasDead) {
      // A. 濒死判定
      const isHitWhileDying = (originalHP <= 0 && finalDamage > 0);
      // 鞭尸有效性：只有来源是 招式、普攻 或 复合，鞭尸才发卡片/触发濒死
      const validWhipCorpse = ["move", "basic", "both"].includes(source);
      // 如果是“刚被打入濒死(isDying)” 必定触发
      // 如果是“躺着被鞭尸(isHitWhileDying)”，则必须来源有效才触发
      if (isDying || (isHitWhileDying && validWhipCorpse)) {
        await this._runDamageScripts(SCRIPT_TRIGGERS.DYING, statusCtx, { committed: mainResourceCommitted, resourceChanges: resourceTransaction.changes, brokenStance: effectiveBrokenStance });
        if (statusCtx.preventDying) {
          isDying = false;
        } else {
          const hasDying = this.effects.some(e => e.statuses.has("dying"));
          //因为可能存在一些脚本不阻止濒死，但会回血，所以不能挂上濒死状态（对，就是我们的合欢宗），但是需要发送濒死卡片
          if (!hasDying && this.system.resources.hp.value <= 0) {
            await this.toggleStatusEffect("dying", { active: true });
            // 濒死时自动解除架招
            if (this.system.martial?.stanceActive) {
              await this.stopStance();
            }
            // 濒死自动倒地
            await this.toggleStatusEffect("prone", { active: true });
          }

          const content = await renderTemplate("systems/xjzl-system/templates/chat/death-card.hbs", { isDead: false });
          ChatMessage.create({
            author: game.user.id,
            speaker: ChatMessage.getSpeaker({ actor: this }),
            content: content,
            flags: { "xjzl-system": { type: "death-card" } }
          });
        }
      }

      // B. 死亡判定
      if (isDead) {
        await this._runDamageScripts(SCRIPT_TRIGGERS.DEATH, statusCtx, { committed: mainResourceCommitted, resourceChanges: resourceTransaction.changes, brokenStance: effectiveBrokenStance });

        if (statusCtx.preventDeath) {
          isDead = false;
        } else {
          await this.toggleStatusEffect("dead", { overlay: true, active: true });
          const content = await renderTemplate("systems/xjzl-system/templates/chat/death-card.hbs", { isDead: true });
          ChatMessage.create({
            author: game.user.id,
            speaker: ChatMessage.getSpeaker({ actor: this }),
            content: content,
            flags: { "xjzl-system": { type: "death-card" } }
          });
        }
      }
    }

    // =====================================================
    // 9. 结算后/后效脚本 (Trigger: DAMAGED)
    // =====================================================
    // 目的：处理反伤、受击后特效。
    const damagedContext = {
      attacker: attacker,
      target: this,
      targetTokenUuid: resolvedTargetTokenUuid,
      type: type,
      damageType: type, // 与 type 完全等价，确保脚本无论用 args.type 还是 args.damageType 都能取到
      element: config.element,

      finalDamage: finalDamage, // 理论应扣
      hpLost: stdHpLost,        // 实际扣血
      mpLost: stdMpLost,
      hutiLost: stdHutiLost,

      config: config, // 把配置传进来，以便检查 ignoreStance
      isBroken: isBroken, // 把破防状态传进来

      isCrit: config.isCrit,    // 使用最终暴击状态
      isDying: isDying,
      isDead: isDead,
      // 与 applyDamage 的 source 一致 (move, basic, both, dot, extra)；
      // 防御侧脚本需要它区分“被攻击”与 dot 等非攻击性伤害。
      source: source,
      move: move,
      item: item
    };

    injectCastActionArgs(damagedContext, castAction);
    await this._runDamageScripts(SCRIPT_TRIGGERS.DAMAGED, damagedContext, { committed: mainResourceCommitted, resourceChanges: resourceTransaction.changes, brokenStance: effectiveBrokenStance });

    await this._dispatchResourceChanges(resourceTransaction.changes, {
      cause: "damage",
      attacker,
      target: this,
      type,
      damageType: type,
      element: config.element,
      move,
      item,
      source
    });

    // =====================================================
    // 10. 视觉与回怒 (Visuals & Rage)
    // =====================================================

    // A. 飘字由接收端在各自的场景中定位，结算端无需绘制目标 Token。
    // 同一资源可能先承受常规伤害再承受流失，按结算顺序将已提交损失归入两类飘字。
    const actualResourceLosses = new Map(actualDamageChanges.map(change => [
      change.resource,
      Math.max(0, -change.delta)
    ]));
    const actualHutiLost = Math.min(totalHutiLost, actualResourceLosses.get("huti") || 0);
    const actualHpLost = Math.min(totalHpLost, actualResourceLosses.get("hp") || 0);
    const actualMpLost = Math.min(totalMpLost, actualResourceLosses.get("mp") || 0);
    const actualStdHutiLost = Math.min(stdHutiLost, actualHutiLost);
    const actualStdHpLost = Math.min(stdHpLost, actualHpLost);
    const actualStdMpLost = Math.min(stdMpLost, actualMpLost);
    const actualLiuHutiLost = actualHutiLost - actualStdHutiLost;
    const actualLiuHpLost = actualHpLost - actualStdHpLost;
    const actualLiuMpLost = actualMpLost - actualStdMpLost;
    const actualStdTotal = actualStdHutiLost + actualStdHpLost;
    if (actualStdTotal > 0) {
      let flavor = `-${actualStdTotal}`;
      let color = "#ff0000";
      let size = 32;

      if (config.isCrit) { // 使用最终暴击状态判断颜色
        flavor = `暴击! ${flavor}`;
        size = 48;
        color = "#ff4500";
      }
      if (actualStdHutiLost > 0 && actualStdHpLost === 0) {
        color = "#00ffff";
        flavor = `护体 -${actualStdHutiLost}`;
      }

      showDamageFloaty(flavor, { fontSize: size, fill: color, anchor: 0 });
    }

    // --- 内力扣除  ---
    // 濒死抵扣或以蓝代血时触发
    if (actualStdMpLost > 0) {
      // 蓝色字体表示内力损耗
      let mpFlavor = `内力 -${actualStdMpLost}`;
      if (config.isCrit && actualStdTotal === 0) { // 如果全是暴击造成的内力伤，也可以加暴击前缀
        mpFlavor = `暴击! ${mpFlavor}`;
      }
      showDamageFloaty(mpFlavor, {
        fontSize: 32,
        fill: "#4444ff",
        anchor: CONST.TEXT_ANCHOR_POINTS.CENTER,
        jitter: 0.35 // 稍微增加抖动以错开位置
      });
    }

    // --- 流失伤害 (易伤/撕裂/中毒) 处理 ---
    // 包含内力流失检查，防止仅流失内力时不提示
    const liuTotal = liuHutiLost + liuHpLost + liuMpLost;
    const actualLiuTotal = actualLiuHutiLost + actualLiuHpLost + actualLiuMpLost;
    if (actualLiuTotal > 0) {
      const hpAndHutiLoss = actualLiuHutiLost + actualLiuHpLost;
      const flavor = hpAndHutiLoss > 0
        ? `流失 -${hpAndHutiLoss}${actualLiuMpLost > 0 ? `，内力 -${actualLiuMpLost}` : ""}`
        : `流失 内力 -${actualLiuMpLost}`;
      showDamageFloaty(flavor, { fontSize: 28, fill: "#8b0000", anchor: 1 });
    }

    // 仅对结算端画布上的合成 Token 发送流失聊天卡。
    if (actualLiuTotal > 0 && this.token?.object) {
      const parts = [];
      if (actualLiuHutiLost > 0) parts.push(`护体 <span style="font-weight:bold;">-${actualLiuHutiLost}</span>`);
      if (actualLiuHpLost > 0) parts.push(`气血 <span style="font-weight:bold;">-${actualLiuHpLost}</span>`);
      if (actualLiuMpLost > 0) parts.push(`内力 <span style="font-weight:bold;">-${actualLiuMpLost}</span>`);

      const cardContent = `
          <div class="xjzl-chat-card" style="padding: 4px 8px; border-left: 3px solid #8b0000; background: rgba(139, 0, 0, 0.05); font-size: 0.9em; color: #666;">
              <div style="font-weight: bold; color: #8b0000; margin-bottom: 2px;">
                  <i class="fas fa-tint"></i> 触发气血流失
              </div>
              <div style="display: flex; gap: 10px;">
                  ${parts.join('<span style="color:#ccc;">|</span>')}
              </div>
          </div>
      `;

      // 发送给所有玩家看 (type: OTHER)
      ChatMessage.create({
        author: game.user.id,
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: cardContent,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER
      });
    }

    // 必须所有类型的损失都为0才算无伤
    const totalLoss = actualStdTotal + actualStdMpLost + actualLiuTotal;
    if (totalLoss === 0 && isHit && stdHutiLost + stdHpLost + stdMpLost + liuTotal === 0) {
      showDamageFloaty("无伤", { fill: "#cccccc" });
    }

    // B. 被击回怒
    let rageGained = false;
    if (finalDamage > 0 && ["waigong", "neigong"].includes(type)) {
      // DAMAGED 和 resourceChanged 脚本可能已经修改怒气；这里必须读取最新值再计算系统回怒。
      const rage = this.system.resources.rage;
      const currentRage = rage.value;
      const maxRage = rage.max;
      const noRecover = this.xjzlStatuses?.noRecoverRage;
      // 读取受击不回怒标记
      const noRageOnHit = this.xjzlStatuses?.noRageOnHit;

      // 只有在没有“不怒”且没有“受击不回怒”时，才增加怒气
      if (currentRage < maxRage && !noRecover && !noRageOnHit) {
        await this.changeResources({ "system.resources.rage.value": currentRage + 1 }, {
          cause: "hitRage",
          attacker,
          target: this,
          type,
          move,
          item
        });
        rageGained = true;
      }
    }

    // =====================================================
    // 11. 返回结果
    // =====================================================
    const finalDamageResult = {
      finalDamage: finalDamage,
      hpLost: stdHpLost,
      hutiLost: stdHutiLost,
      mpLost: stdMpLost,
      tiliLost: 0,
      isDying: isDying,
      isDead: isDead,
      rageGained: rageGained,
      isHit: true
    };
    // 针对脚本触发伤害的隐式溯源 Hook (仅限脚本引擎调用的伤害)，用于后续的数据统计功能
    // 判定条件：没有通过标准卡片传入 data.item，且攻击者正处于脚本执行栈中
    let isScriptDamage = false; // 防重复拦截锁
    if (game.settings.get("xjzl-system", "enableCombatStats") && attacker && attacker._scriptContextStack?.length > 0) {
      isScriptDamage = true; // 锁定，防止重复统计
      const ctx = attacker._scriptContextStack[attacker._scriptContextStack.length - 1];
      const sourceItem = ctx.item || ctx.effect || null;
      const sourceName = sourceItem ? sourceItem.name : ctx.label;

      Hooks.callAll("xjzl.scriptDamageDealt", {
        eventType: "script_damage",
        attacker: attacker,
        defender: this,
        damageType: type,
        sourceItem: sourceItem,
        sourceName: sourceName,
        result: finalDamageResult
      });
    }

    // === [战斗统计] 常规伤害 ===
    if (game.settings.get("xjzl-system", "enableCombatStats") && !isScriptDamage) {
      Hooks.callAll("xjzl.combatStatRecord", {
        eventType: "damage",
        attacker: attacker || null, // 可能为null，如环境伤害/跌落
        defender: this,
        source: source,             // "move", "basic", "dot", "extra"
        move: move || null,
        item: item || null,
        damageType: type,
        amount: finalDamage,        // 造成了多少伤害（护甲折算后）
        hutiLost: stdHutiLost + liuHutiLost, // 破了多少护体
        mpLost: stdMpLost + liuMpLost,       // 扣了多少内力（以蓝代血）
        tiliLost: 0,
        isHit: isHit,
        isCrit: config.isCrit,      // 使用最终暴击状态
        isBroken: isBroken,
        targetKanpo: targetKanpo,  // 用于战斗统计功能
        isDying: isDying,
        isDead: isDead
      });
    }

    // 附带流失也可能穿透护体；只给视觉合并损失，不改变脚本和返回值中的常规伤害契约。
    queueHitEffect(this, data, {
      finalDamage,
      hpLost: actualHpLost,
      hutiLost: actualHutiLost,
      mpLost: actualMpLost
    }, xjzlSocket, config);

    return finalDamageResult;
  }

  /**
     * [核心] 治疗处理函数
     * @param {Object} data
     * @param {number} data.amount - 治疗数值 (正数=回复, 负数=流失)
     * @param {string} data.type - 类型: "hp" | "neili" | "mp" | "huti" | "tili" | "rage"
     * @param {boolean} [data.showScrolling=true] - 是否显示飘字
     * @param {Actor} [data.healer] - 施加治疗/流失的源头 Actor。传入此参数有助于底层脚本引擎精准溯源该效果是由哪件装备/Buff触发的（用于战斗统计）。
     * @param {Object} [data.move] - 当前招式；脚本内省略时会从正在执行的动作继承
     * @param {Item} [data.item] - 当前招式所属物品；脚本内省略时会从正在执行的动作继承
     * @param {string} [data.source="extra"] - 资源来源标识
     * @returns {Promise<Object>} 返回结果 { actualHeal, type, oldVal, newVal }
     */
  applyHealing(data) {
    assertNoSyncScriptWrite("Actor.applyHealing", { document: this.name });
    return this._applyHealing(data);
  }

  /** applyHealing 的异步实现体；除同步防护入口外与原行为一致。 */
  async _applyHealing(data) {
    // 在权限路由前固化来源，否则目标交由 GM 处理后，调用者的脚本栈已经不可见。
    const hasExplicitHealer = Object.prototype.hasOwnProperty.call(data, "healer");
    const inputHealer = data.healer ?? null;
    const scriptOwner = inputHealer instanceof Actor ? inputHealer : this;
    const scriptContext = inheritScriptResourceContext(scriptOwner, {});
    const {
      amount = 0,
      type = "hp",
      showScrolling = true,
      move = null,
      item = null,
      source = "extra",
      healer = null
    } = data;
    const resourceMove = move || scriptContext.move || null;
    const resourceItem = item || scriptContext.item || null;
    const resourceSource = source === "extra" ? (scriptContext.source || source) : source;
    const resourceHealer = hasExplicitHealer ? healer : (scriptContext.sourceActor || this);

    // [权限拦截]
    if (!this.isOwner) {
      const socketData = {
        ...data,
        move: resourceMove,
        source: resourceSource
      };
      if (resourceItem?.uuid) {
        socketData.itemUuid = resourceItem.uuid;
        delete socketData.item;
      }
      if (resourceHealer?.uuid) {
        socketData.healerUuid = resourceHealer.uuid;
        delete socketData.healer;
      }
      return unwrapResourceSocketResult(await xjzlSocket.executeAsGM("applyHealing", this.uuid, socketData));
    }
    // --- 容器无法治疗 ---
    if (this.type === "container") return { actualHeal: 0 };

    // 允许负数，只拦截 0
    if (amount === 0) return { actualHeal: 0 };
    if (type === "tili" && !this.system.resources.tili) {
      return { actualHeal: 0, type, overflow: amount, isBlocked: false, oldVal: null, newVal: null };
    }

    let actualHeal = 0; // 实际变动值 (正或负)
    let label = "";
    let color = "#00FF00"; // 默认绿色 (HP回复)
    let oldVal = 0;
    let newVal = 0;

    const resourceContext = {
      cause: amount > 0 ? "healing" : "resourceLoss",
      healer: resourceHealer,
      target: this,
      type,
      move: resourceMove,
      item: resourceItem,
      source: resourceSource
    };
    let resourceTransaction = { result: null, changes: [] };

    // 治疗值、上限和禁疗状态必须与提交处于同一锁内，避免等待资源锁期间读到的 current 失效。
    await this._withResourceCommitLock(async () => {
      const updates = {};

      // A. 气血 (HP)
      if (type === "hp") {
        const current = this.system.resources.hp.value;
        const max = this.system.resources.hp.max;
        oldVal = current;

        // 检查禁疗 (预检查，用于计算 actualHeal 显示 0 还是 真实值)
        // 虽然 _preUpdate 会拦截，但为了飘字准确，这里先判一下
        // 禁疗只阻止正向回复 (amount > 0)，不阻止扣血 (amount < 0)
        if (amount > 0 && this.xjzlStatuses.noRecoverHP) {
          actualHeal = 0;
          newVal = current;
        } else {
          // 兼容正负数逻辑
          // 如果是回复(>0): 限制不超过 max
          // 如果是流失(<0): 限制不低于 0
          if (amount > 0) {
            newVal = Math.min(max, current + amount);
          } else {
            newVal = Math.max(0, current + amount);
          }

          actualHeal = newVal - current;
          if (actualHeal !== 0) {
            updates["system.resources.hp.value"] = newVal;
          }
        }

        // 根据正负生成 Label 和 Color
        if (actualHeal > 0) {
          label = `+${actualHeal}`;
          color = "#00FF00"; // 绿
        } else if (actualHeal < 0) {
          label = `${actualHeal}`; // 自带负号
          color = "#FF0000"; // 红 (扣血)
        }
      }

      // B. 内力 (MP / Neili)
      else if (type === "mp" || type === "neili") {
        const current = this.system.resources.mp.value;
        const max = this.system.resources.mp.max;
        oldVal = current;

        // 气滞只阻止回复
        if (amount > 0 && this.xjzlStatuses.noRecoverNeili) {
          actualHeal = 0;
          newVal = current;
        } else {
          // 兼容正负数逻辑
          if (amount > 0) {
            newVal = Math.min(max, current + amount);
          } else {
            newVal = Math.max(0, current + amount);
          }

          actualHeal = newVal - current;
          if (actualHeal !== 0) {
            updates["system.resources.mp.value"] = newVal;
          }
        }

        // Label 和 Color
        label = `内力 ${actualHeal > 0 ? '+' : ''}${actualHeal}`;
        color = "#0000FF"; // 蓝色
      }

      // C. 护体真气 (Huti)
      else if (type === "huti") {
        const current = this.system.resources.huti || 0;
        oldVal = current;

        // 护体允许减少
        newVal = Math.max(0, current + amount);

        // 护体通常没有固定上限，或者由 DataModel 限制
        actualHeal = newVal - current;

        if (actualHeal !== 0) {
          updates["system.resources.huti"] = newVal;
        }

        label = `护体 ${actualHeal > 0 ? '+' : ''}${actualHeal}`;
        color = "#00FFFF"; // 青色/天蓝
      }

      // D. 野兽体力 (Tili)
      else if (type === "tili") {
        const resource = this.system.resources.tili;
        const current = resource.value;
        const max = resource.max;
        oldVal = current;
        newVal = amount > 0 ? Math.min(max, current + amount) : Math.max(0, current + amount);
        actualHeal = newVal - current;

        if (actualHeal !== 0) updates["system.resources.tili.value"] = newVal;
        label = `体力 ${actualHeal > 0 ? '+' : ''}${actualHeal}`;
        color = "#82C96F";
      }

      // E. 怒气 (Rage)
      else if (type === "rage") {
        const current = this.system.resources.rage.value;
        const max = this.system.resources.rage.max;
        oldVal = current;

        // 不怒 (怒气锁定) 只阻止获得怒气，不阻止扣除
        if (amount > 0 && this.xjzlStatuses.noRecoverRage) {
          actualHeal = 0;
          newVal = current;
        } else {
          // 回复不超过上限，扣除不低于 0
          newVal = amount > 0 ? Math.min(max, current + amount) : Math.max(0, current + amount);
          actualHeal = newVal - current;
          if (actualHeal !== 0) {
            updates["system.resources.rage.value"] = newVal;
          }
        }

        label = `怒气 ${actualHeal > 0 ? '+' : ''}${actualHeal}`;
        color = "#e67e22"; // 橙
      }

      // 执行更新；resourceChanged 必须在锁外派发，避免脚本回调形成锁内递归。
      if (!foundry.utils.isEmpty(updates)) {
        resourceTransaction = await this._commitResourceChanges(
          updates,
          resourceContext,
          {},
          { lockHeld: true }
        );
        // 事实值契约：actualHeal/newVal 必须反映真实提交的差值。更新被 preUpdate
        // 拦截取消或提交前资源已变化时，预计算值会失真；在锁内重读当前值修正，
        // 避免调用方按未发生的消耗兑现收益（如伏气护体按实际负向 actualHeal 抵伤）。
        const field = RESOURCE_FIELDS.find(candidate =>
          candidate.key === (type === "neili" ? "mp" : type));
        if (field) {
          const afterValue = this._readResourceValue(field);
          const committedDelta = Number.isFinite(afterValue) ? afterValue - oldVal : 0;
          if (committedDelta !== actualHeal) {
            actualHeal = committedDelta;
            newVal = oldVal + committedDelta;
          }
        }
      }
    });

    // 视觉效果
    // 逻辑：
    // 1. 如果 actualHeal != 0，说明数值变动了，飘数字。
    // 2. 如果 actualHeal == 0 且是因为被禁疗拦截了
    if (showScrolling) {
      if (actualHeal !== 0) {
        this.showFloatyText(label, {
          direction: actualHeal > 0 ? 0 : 1, // 0=Top, 1=Bottom
          fontSize: 32,
          fill: color
        });
      } else {
        // 可选：如果是因为禁疗导致加血失败，飘一个提示
        let blockLabel = "";
        // 只有正向治疗被拦截才提示
        if (amount > 0) {
          if (type === "hp" && this.xjzlStatuses.noRecoverHP) blockLabel = "禁疗";
          if ((type === "mp" || type === "neili") && this.xjzlStatuses.noRecoverNeili) blockLabel = "气滞";
          if (type === "rage" && this.xjzlStatuses.noRecoverRage) blockLabel = "怒气锁定";
        }

        if (blockLabel) {
          this.showFloatyText(blockLabel, { fontSize: 24, fill: "#cccccc" });
        }
      }
    }
    // 返回详细结果供调用者使用
    const isBlocked = amount > 0 && (
      (type === "hp" && !!this.xjzlStatuses.noRecoverHP)
      || ((type === "mp" || type === "neili") && !!this.xjzlStatuses.noRecoverNeili)
      || (type === "rage" && !!this.xjzlStatuses.noRecoverRage)
    );
    const finalHealResult = {
      actualHeal: actualHeal,
      type: type,
      overflow: amount - actualHeal, // 溢出/被浪费的治疗量
      isBlocked: isBlocked,
      oldVal: oldVal,
      newVal: newVal
    };
    // 针对脚本触发治疗的隐式溯源 Hook,用于后续的数据统计功能
    // 获取施法源：优先看有没有传入 healer，没有则默认是自己 (this) 身上挂的 Buff 触发的
    const actualHealer = resourceHealer;
    let isScriptHealing = false; // 防重复拦截锁
    if (game.settings.get("xjzl-system", "enableCombatStats") && actualHealer?._scriptContextStack?.length > 0) {
      isScriptHealing = true;
      const ctx = actualHealer._scriptContextStack[actualHealer._scriptContextStack.length - 1];
      // 兼容招式透传过来的 item
      const sourceItem = ctx.item || ctx.effect || resourceItem || null;
      const sourceName = sourceItem ? sourceItem.name : ctx.label;

      Hooks.callAll("xjzl.scriptHealingApplied", {
        eventType: "script_healing",
        healer: actualHealer,
        target: this,
        healType: type,
        sourceItem: sourceItem,
        sourceName: sourceName,
        result: finalHealResult,
        move: resourceMove || ctx.contextData || null,
        item: resourceItem || sourceItem
      });
    }

    // === [战斗统计] 治疗与流失 ===
    if (game.settings.get("xjzl-system", "enableCombatStats") && !isScriptHealing) {
      Hooks.callAll("xjzl.combatStatRecord", {
        eventType: "healing",
        healer: actualHealer,
        target: this,
        healType: type,
        amount: actualHeal,
        overflow: amount - actualHeal,
        isBlocked: finalHealResult.isBlocked,
        move: resourceMove,     // 透传招式对象
        item: resourceItem,     // 透传物品对象
        source: resourceSource  // 透传来源 (move/script/extra)
      });
    }

    await this._dispatchResourceChanges(resourceTransaction.changes, resourceContext);

    return finalHealResult;
  }

  /**
   * 处理自动化回复/消耗
   * @param {String} timing 时机标识: "TurnStart", "TurnEnd", "Attack"
   * @param {string|null} targetTokenUuid - 回合时传入参战 Token，用于精确定位回合流血飘字
   */
  async processRegen(timing, targetTokenUuid = null) {
    // --- 容器没有自动回复 ---
    if (this.type === "container") return;

    const messages = [];
    const regenDeltas = new Map();

    // 定义资源键名映射
    const resKeys = ["hp", "mp", "rage"];
    const labels = { hp: "气血", mp: "内力", rage: "怒气" };

    // 检查当前是否处于濒死状态
    const isDying = this.effects.some(e => e.statuses.has("dying"));
    let deathTriggered = false; // 防止单次结算触发多次死亡卡片

    for (const res of resKeys) {
      // 每轮都重新读取；前一轮的死亡状态切换可能刷新 Actor 或触发资源副作用。
      const resources = this.system.resources;
      // 拼接 Flag Key，例如: regenHpTurnStart
      // 注意大小写：配置里是 regenHp... 所以这里要把 res 首字母大写
      const capRes = res.charAt(0).toUpperCase() + res.slice(1);
      const flagKey = `regen${capRes}${timing}`;

      // 从 xjzlStatuses 读取数值 (我们在 prepareDerivedData 里已经转成 int 了)
      let delta = this.xjzlStatuses[flagKey] || 0;

      if (delta < 0 && ((res === "hp" && this.hasDamageImmunity("liushi"))
        || (res === "mp" && this.hasMpLossImmunity()))) delta = 0;

      // 负向 regen 视为流失，先按流失抗性减免再结算：流失抗性同时作用于气血与内力流失(不含怒气)。
      // 减免必须在下方濒死判死逻辑之前完成，否则抗性本可吸收的流失仍会触发濒死内力归零判死。
      if (delta < 0 && (res === "hp" || res === "mp")) {
        const liushiRes = this.system.combat?.resistances?.liushi?.total || 0;
        if (liushiRes > 0) delta = Math.min(0, delta + liushiRes);
      }

      if (delta !== 0) {
        const current = resources[res].value;
        const max = resources[res].max;

        // 计算新值 (限制在 0 ~ max 之间)
        // 注意：如果是负数(消耗)，也不能扣到负数
        let newVal = Math.max(0, Math.min(max, current + delta));

        if (newVal !== current) {
          // 先保存本轮实际变化量，最后再基于最新资源生成绝对更新，避免跨 await 覆盖其他修改。
          regenDeltas.set(res, newVal - current);

          // 记录日志文本
          const sign = delta > 0 ? "+" : "";
          messages.push(`${labels[res]} ${sign}${delta}`);

          // =====================================================
          // 濒死状态下的内力流失专项处理
          // =====================================================
          if (res === "mp" && delta < 0 && isDying && timing === "TurnStart") {

            // 1. 播报濒死内力流失卡片
            const mpLossContent = `
                  <div class="xjzl-chat-card" style="padding:4px 8px; border-left:3px solid #8b0000; background:rgba(139,0,0,0.05);">
                      <div style="color:#8b0000; font-weight:bold; font-size:0.9em; margin-bottom: 2px;">
                          <i class="fas fa-skull"></i> 濒死真气涣散
                      </div>
                      <div style="font-size:0.85em; color:#555;">
                          由于处于濒死状态，流失了 <b style="color:red;">${Math.abs(delta)}</b> 点内力。
                      </div>
                  </div>`;
            ChatMessage.create({
              speaker: ChatMessage.getSpeaker({ actor: this }),
              content: mpLossContent
            });

            // 2. 如果这波流失直接让内力归零，触发死亡！
            if (newVal === 0 && !deathTriggered) {
              deathTriggered = true; // 标记已触发，防止重复

              // 强制挂上死亡状态 (系统默认的 overlay 行为)
              await this.toggleStatusEffect("dead", { overlay: true, active: true });

              // 渲染并发送死检卡片
              renderTemplate("systems/xjzl-system/templates/chat/death-card.hbs", { isDead: true })
                .then(content => {
                  ChatMessage.create({
                    author: game.user.id,
                    speaker: ChatMessage.getSpeaker({ actor: this }),
                    content: content,
                    flags: { "xjzl-system": { type: "death-card" } }
                  });
                });
            }
          }
        }
      }
    }

    // 执行更新
    const updates = {};
    const latestResources = this.system.resources;
    for (const [res, delta] of regenDeltas) {
      const current = latestResources[res].value;
      const max = latestResources[res].max;
      const newVal = Math.max(0, Math.min(max, current + delta));
      if (newVal !== current) updates[`system.resources.${res}.value`] = newVal;
    }

    if (!foundry.utils.isEmpty(updates)) {
      await this.changeResources(updates, {
        cause: "regen",
        regenTiming: timing
      });

      // 发送飘字或提示 (仅当有变动时)
      if (messages.length > 0) {
        const flavor = `${timing === "Attack" ? "出招" : (timing === "TurnStart" ? "回合开始" : "回合结束")}: ${messages.join(", ")}`;

        // 飘字
        this.showFloatyText(messages.join(" "), {
          direction: 1,
          fontSize: 28,
          fill: "#00FF00"
        });

        // 发送个小的 ChatMessage 记录，防止玩家不知道为什么血变了

        ChatMessage.create({
          speaker: ChatMessage.getSpeaker({ actor: this }),
          content: `<div style="font-size:0.8em; color:#555;">${flavor}</div>`
        });

      }
    }
    // 专门处理回合初造成流血伤害
    if (timing === "TurnStart") {
      const bleedDmg = this.xjzlStatuses.takeBleedDamageTurnStart || 0;

      if (bleedDmg > 0) {
        // 调用 applyDamage，系统会自动减去目标的流血抗性 (凝血)
        const dmgRes = await this.applyDamage({
          amount: bleedDmg,
          type: "bleed",      // 设定为流血伤害
          isHit: true,        // 状态伤害必定命中
          ignoreBlock: true,  // 无法被格挡
          ignoreStance: true, // 无视架招反击
          ignoreDefense: true, // 无视常规内外功护甲，仅拼抗性
          source: "dot", // 这是一种dot伤害
          targetTokenUuid
        });

        // 构造专属的流血战报发送给聊天栏
        let contentHtml = "";
        if (dmgRes.finalDamage > 0) {
          contentHtml = `
            <div class="xjzl-chat-card" style="padding:4px 8px; border-left:3px solid #8b0000; background:rgba(139,0,0,0.05);">
                <div style="color:#8b0000; font-weight:bold; font-size:0.9em; margin-bottom: 2px;">
                    <i class="fas fa-tint"></i> 伤口流血
                </div>
                <div style="font-size:0.85em; color:#555;">
                    受到 <b style="color:red;">${dmgRes.finalDamage}</b> 点流血伤害。<br>
                    <span style="color:#888;">(面板伤害 ${bleedDmg} - 凝血抗性)</span>
                </div>
            </div>`;
        } else {
          // 如果被抗性完全抵挡，也发一条绿色的提示给玩家正反馈
          contentHtml = `
            <div class="xjzl-chat-card" style="padding:4px 8px; border-left:3px solid #27ae60; background:rgba(39,174,96,0.05);">
                <div style="color:#27ae60; font-weight:bold; font-size:0.9em; margin-bottom: 2px;">
                    <i class="fas fa-shield-alt"></i> 凝血生效
                </div>
                <div style="font-size:0.85em; color:#555;">
                    凭借强悍的凝血能力，完全止住了 <b>${bleedDmg}</b> 点流血伤害。
                </div>
            </div>`;
        }

        ChatMessage.create({
          speaker: ChatMessage.getSpeaker({ actor: this }),
          content: contentHtml
        });
      }
    }

  }

  /**
   * 纯检定特性的轻量命中判定（内部方法，由 useCreatureAbility 调用）。
   * 复刻普攻命中核心规则——骰 20 必中 / 骰 1 必失、1d20+命中 vs 目标闪避、
   * 优劣势（自身 attackLevel 与目标 grantAttackLevel 状态，普攻也读这两处）——
   * 但不产生攻击配置弹窗与攻击/伤害卡片，只发一条骰子消息并返回命中的目标。
   * 优劣势与普攻管线完全对齐：任一目标的合计优劣势（自身 + 目标授予）非零即掷
   * 2d20，优势取高骰、劣势取低骰、合计抵消为 0 取第一骰（不取最小值）。
   * @param {String} label 特性名（消息 flavor 用）
   * @param {Token[]} targets 瞄准目标
   * @param {Object} [panel] 使用面板收集的命中段参数 { bonus = 0, level = 0 }
   * @returns {Promise<Token[]>} 命中的目标（可能为空数组，调用方负责提示）
   */
  async _rollCreatureAbilityHitCheck(label, targets, { bonus = 0, level = 0 } = {}) {
    const selfLevel = (this.xjzlStatuses?.attackLevel || 0) + level;
    const hitMod = (this.system.combat?.hitWaigongTotal || 0) + bonus;
    // 每目标合计优劣势（自身 + 目标授予）；掷几骰由全部目标共同决定，与普攻一致
    const targetLevels = targets.map(token =>
      selfLevel + (token.actor?.xjzlStatuses?.grantAttackLevel || 0));
    const needsTwoDice = targets.length === 0
      ? selfLevel !== 0
      : targetLevels.some(l => l !== 0);
    const roll = new Roll(needsTwoDice ? "2d20 + @hit" : "1d20 + @hit", { hit: hitMod });
    await roll.evaluate();
    const dice = roll.dice[0].results.map(r => r.result);

    const hitTargets = [];
    for (const [i, token] of targets.entries()) {
      const target = token.actor;
      if (!target) continue;
      const targetLevel = targetLevels[i];
      // 合计为 0（自身与目标授予抵消）时取第一骰，与普攻管线的"平"分支一致
      const dieUsed = dice.length > 1
        ? (targetLevel > 0 ? Math.max(...dice) : targetLevel < 0 ? Math.min(...dice) : dice[0])
        : dice[0];
      const total = dieUsed + hitMod;
      const dodge = target.system.combat?.dodgeTotal ?? 10;
      const isHit = dieUsed === 20 ? true : (dieUsed === 1 ? false : total >= dodge);
      if (isHit) hitTargets.push(token);
    }

    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor: game.i18n.format("XJZL.Creature.Check.HitCheckFlavor", {
        label, hit: hitTargets.length, total: targets.length
      }),
      flags: { "xjzl-system": { type: "creature-ability-hit-check" } }
    });
    return hitTargets;
  }

  /* -------------------------------------------- */
  /*  普通攻击 (Basic Attack)                      */
  /* -------------------------------------------- */

  /**
   * 发起普通攻击
   * 逻辑：构建虚拟招式 -> 弹窗配置 -> 运行脚本 -> 命中检定 -> 发送卡片
   * @param {Object} options - 额外配置
   * @param {String} [options.mode="basic"] - "basic" | "opportunity"
   * @returns {Promise<ChatMessage|undefined>} 创建的攻击聊天消息（flags 含按目标命中快照
   *   targetsResultMap，供野兽"攻击+检定"融合特性读取命中结果）；容器 Actor、用户取消弹窗、
   *   晕眩阻断或脚本中止等所有未出招的情况一律返回 undefined（调用方以真值判断，不能把
   *   ui.notifications 的返回对象当作攻击消息——V14 中它是真值）
   */
  async rollBasicAttack(options = {}) {
    if (this.type === "container") return; //容器直接返回
    const mode = options.mode || "basic";
    const isOpportunity = mode === "opportunity";
    // 野兽攻击：复用本管线，但永不暴击、伤害值/类型由特性提供
    const isCreatureAttack = options.isCreatureAttack === true;
    const label = options.label || (isOpportunity ? "趁虚而入" : "普通攻击");
    // 0. 状态阻断检查 (Status Check)
    // 只提示不返回通知对象：V14 的 ui.notifications.warn 返回真值的通知实例，
    // 会被"以真值判断攻击消息"的调用方误当作攻击成功
    const s = this.xjzlStatuses || {};
    if (s.stun) {
      ui.notifications.warn(`${this.name} 处于晕眩状态，无法行动！`);
      return;
    }

    // 1. 获取当前主武器信息
    // 逻辑：寻找第一个已装备的武器，如果没有则视为徒手
    const weapon = this.itemTypes.weapon.find(i => i.system.equipped);
    const weaponType = weapon ? weapon.system.type : "unarmed";
    const weaponName = weapon ? weapon.name : "徒手";
    // 攻击侧脚本 args.weapon 快照：出招时定型并随攻击卡保存，结算阶段不受后续装备变化影响
    const weaponSnapshot = buildWeaponSnapshot(weapon);
    // 野兽攻击的伤害值由特性直接提供；人物普攻取武器基础伤害
    const baseDamage = options.baseDamage ?? (weapon ? (weapon.system.damage || 0) : 0); // 徒手基础伤害通常为0

    // 2. 弹窗配置 (Dialog)
    // 普攻需要选择：伤害类型 (内功/外功)、施展动作、手动修正
    const defaultCastAction = isCreatureAttack ? null : (isOpportunity ? "reaction" : "minor");
    const initialCastAction = isCreatureAttack
      ? null
      : (options.castAction ? normalizeCastAction(options.castAction, defaultCastAction) : defaultCastAction);

    let config = {
      damageType: options.damageType || "waigong",
      bonusAttack: 0,
      bonusDamage: 0,
      manualAttackLevel: 0,
      manualCritMod: 0,
      alwaysHit: false //必定命中，默认否
    };

    let explicitCanCrit = undefined;
    const targetMode = getTargetSelectionMode(options);
    const configureDuringTargeting = !options.config && !options.skipDialog && !isCreatureAttack && targetMode === "interactive";
    // options.config：外部面板（野兽特性使用面板）已收集完整攻击配置，跳过弹窗直接使用
    if (options.config) {
      if (typeof options.config.canCrit === "boolean") explicitCanCrit = options.config.canCrit;
      config = { ...config, ...options.config };
    } else if (!options.skipDialog && !configureDuringTargeting) {
      const dialogResult = await this._promptBasicAttackConfig(weaponName, {
        ...options,
        defaultCastAction,
        initialCastAction
      });
      if (!dialogResult) return; // 用户取消
      if (typeof dialogResult.canCrit === "boolean") explicitCanCrit = dialogResult.canCrit;
      config = { ...config, ...dialogResult };
    }

    config.canCrit = !isCreatureAttack && (explicitCanCrit ?? (initialCastAction !== "reaction"));

    // 3. 构建“虚拟招式”对象 (Virtual Move)
    // 这是一个临时对象，结构模仿 Item 中的 move，以便兼容脚本引擎和聊天模板
    const virtualMove = {
      id: isOpportunity ? "opportunity-attack" : (isCreatureAttack ? "creature-attack" : "basic-attack"),
      name: isCreatureAttack ? label : `${label} (${weaponName})`,
      type: "basic", // 新增加一种单独的类型，避免触发其他的特效
      damageType: config.damageType, // 由弹窗决定
      weaponType: weaponType,
      weaponSubtype: weapon?.system.subtype ?? "",
      isUltimate: false,
      img: isOpportunity ? "icons/skills/melee/strike-dagger-blood-red.webp" : (weapon ? weapon.img : "icons/skills/melee/unarmed-punch-fist.webp"), // 图标
      currentCost: { mp: 0, rage: 0, hp: 0 }, // 普攻无消耗
      description: isOpportunity ? "发起一次趁虚而入。" : "发起一次基础攻击。",
      automationNote: isCreatureAttack ? (options.creatureAbility?.automationNote || "") : ""
    };

    // 目标选择必须先于趁虚而入扣费，取消或权限失效时不能留下资源副作用。
    const targetResolution = await TargetManager.resolveActionTargets({
      actor: this,
      options,
      deferSync: configureDuringTargeting,
      onConfigure: configureDuringTargeting ? async (_snapshot, { setEditor } = {}) => {
        const dialogResult = await this._promptBasicAttackConfig(weaponName, {
          ...options,
          defaultDamageType: config.damageType,
          defaultCastAction,
          initialCastAction: config.castAction ?? initialCastAction,
          initialConfig: config,
          onDialog: setEditor
        });
        if (!dialogResult) return null;
        if (typeof dialogResult.canCrit === "boolean") explicitCanCrit = dialogResult.canCrit;
        config = { ...config, ...dialogResult };
        virtualMove.damageType = config.damageType;
        return { name: virtualMove.name, range: options.range || "", targetInfo: options.targetInfo || "", description: virtualMove.description };
      } : null,
      display: {
        settings: configureDuringTargeting ? () => ({
          config: { ...config, castAction: config.castAction ?? initialCastAction },
          values: {
            base: Number(baseDamage),
            hitTotal: (config.damageType === "waigong" ? this.system.combat.hitWaigongTotal : this.system.combat.hitNeigongTotal)
              + config.bonusAttack + this.getWeaponStyleHitBonus(weaponType, weapon?.system.subtype, "basic")
          },
          cost: isOpportunity ? { morale: this.system.resources.morale.value } : {},
          action: getCastActionLabel(initialCastAction),
          choices: isOpportunity ? null : getCastActionChoices(defaultCastAction),
          changeAction(action) {
            if (isOpportunity || !Object.hasOwn(getCastActionChoices(defaultCastAction), action)) return;
            if (action === "reaction" || (config.castAction ?? initialCastAction) === "reaction") {
              explicitCanCrit = config.canCrit = action !== "reaction";
            }
            config.castAction = action;
          }
        }) : null,
        name: virtualMove.name,
        range: options.range || "",
        targetInfo: options.targetInfo || "",
        description: virtualMove.description
      }
    });
    if (!targetResolution) return;
    const targets = targetResolution.targets;
    const targetSelectionResolved = targetResolution.resolved === true;
    if (this.xjzlStatuses?.stun) {
      ui.notifications.warn(`${this.name} 处于晕眩状态，无法行动！`);
      return;
    }
    if (configureDuringTargeting && targetSelectionResolved) {
      await TargetManager.syncTargets(targets);
      if (this.xjzlStatuses?.stun) {
        ui.notifications.warn(`${this.name} 处于晕眩状态，无法行动！`);
        return;
      }
    }

    // 目标与晕眩复核通过后才提交普攻的套路切换，避免被拒绝的行动清理旧势。
    if (!isCreatureAttack) await this.clearMismatchedWeaponStyle(weaponType, weapon?.system.subtype);

    const effectiveCastAction = isCreatureAttack
      ? null
      : normalizeCastAction(config.castAction ?? options.castAction, defaultCastAction);
    if (isCreatureAttack) {
      config.canCrit = false;
    } else if (typeof explicitCanCrit === "boolean") {
      config.canCrit = explicitCanCrit;
    } else {
      config.canCrit = effectiveCastAction !== "reaction";
    }
    const isCastActionOverridden = Boolean(effectiveCastAction && defaultCastAction && effectiveCastAction !== defaultCastAction);
    const castActionLabel = getCastActionLabel(effectiveCastAction);

    // 资源处理 (趁虚而入特供)
    let committedCostRefund = null;
    let castId = null;
    let castCardCreated = false;

    try {
    const resourceUpdates = {};
    let moraleSpent = 0;

    // 只有趁虚而入才消耗士气
    if (isOpportunity) {
      moraleSpent = this.system.resources.morale.value || 0;
      if (moraleSpent > 0) {
        resourceUpdates["system.resources.morale.value"] = 0;
        // 执行扣除
        try {
          const costResult = await this.changeResources(resourceUpdates, {
            cause: "moveCost",
            sourceActor: this,
            item: null,
            move: virtualMove,
            returnChanges: true
          });
          committedCostRefund = buildResourceRefundUpdates(costResult?.changes);
        } catch (costErr) {
          if (isScriptAbortError(costErr) && costErr.committed) {
            committedCostRefund = buildResourceRefundUpdates(costErr.resourceChanges);
          }
          throw costErr;
        }
      }
    }

    // 构造消耗记录对象 (普攻无蓝耗，但有士气耗)
    const costConsumed = {
      mp: 0, hp: 0, rage: 0,
      morale: moraleSpent
    };

    // =====================================================
    // 3.5 构建“虚拟物品”对象 (Virtual Item)
    // 目的: 填充脚本上下文中的 args.item，防止脚本报错
    // =====================================================
    const virtualItem = {
      id: "basic", // 固定 ID
      uuid: "Virtual.BasicAttack", // 虚拟 UUID
      name: "普通攻击",
      type: "basic", // 特殊类型，方便脚本判断
      img: virtualMove.img,
      actor: this, // 链接回 Actor
      system: {
        description: "基础攻击动作",
        moves: [virtualMove] // 包含招式
      },
      // 简单的 Mock 方法，防止脚本调用 getFlag 报错
      getFlag: (scope, key) => null,
      flags: {}
    };

    // === [战斗统计] 普攻出招 ===
    if (game.settings.get("xjzl-system", "enableCombatStats")) {
      Hooks.callAll("xjzl.combatStatRecord", {
        eventType: "cast",
        attacker: this,
        move: virtualMove,
        item: virtualItem,
        cost: costConsumed
      });
    }

    // =====================================================
    // 4. 触发 "出招" 回复 (Regen On Attack)
    // =====================================================
    if (isOpportunity) await this.processRegen("Attack");
    // TODO 暂时来说没有普通攻击触发的，以后会有吗？

    // 野兽特性不进入人物动作追踪；人物普攻与趁虚而入按实际施展动作消耗 ActionTracker
    if (!isCreatureAttack && effectiveCastAction) ActionTracker.consumeAction(this, effectiveCastAction);

    // =====================================================
    // 4·5 提前计算基础伤害
    // =====================================================
    // 理由：让脚本能获取并修改这个结果
    const calcResult = isCreatureAttack
      ? {
          damage: Math.max(0, Math.floor(baseDamage + (config.bonusDamage || 0))),
          feint: 0,
          breakdown: `野兽基础伤害: ${baseDamage}\n+ 本次手动修正: ${config.bonusDamage || 0}`,
          feintBreakdown: "",
          neigongBonus: "",
          cost: { mp: 0, rage: 0, hp: 0 },
          isWeaponMatch: false
        }
      : this._calculateBasicAttackDamage(virtualMove, baseDamage, config, mode, moraleSpent, virtualItem);

    if (!calcResult) {
      ui.notifications.error("伤害计算失败");
      return;
    }

    // 配置弹窗、趁虚而入资源处理和出招回复都可能异步刷新 Actor；攻击上下文应使用此时的最新状态。
    const attackStartStatuses = this.xjzlStatuses || {};

    // =====================================================
    // 5. 执行 ATTACK 阶段脚本
    // =====================================================
    // 单次出招稳定标识：贯穿普攻 attack → check → 聊天卡 → preDamage/hit/hit_once。
    castId = foundry.utils.randomID();
    const attackContext = {
      move: virtualMove,
      item: virtualItem, // 注入虚拟物品
      attacker: this,    // 明确 attacker
      // 与招式管线对齐：普攻恒为攻击动作；此前缺失该字段会让依赖 args.actionType 的脚本对普攻读到 undefined
      actionType: "attack",
      costConsumed: costConsumed,
      flags: {
        level: attackStartStatuses.attackLevel || 0,
        feintLevel: 0, // 普攻没有虚招
        abort: false,
        abortReason: "",
        autoApplied: false,    // 是否自动应用
        critThresholdMod: 0,   // 暴击阈值修正
        forceCrit: false,      // 允许脚本强制本次动作暴击（命中即视为暴击，无视骰子与阈值）
        bonusHit: 0,           // 脚本给予的命中加值
        bonusFeint: 0,         // 脚本给予的虚招加值(虽然普攻一般不用，但为了兼容性加上)
        forceHit: false, // 全局必中参数
        alwaysHit: config.alwaysHit || false, //必定命中，和上个参数的区别是这个不会跳过投掷，可以暴击
        damageResult: calcResult
      }
    };

    // 运行脚本：虽然没有招式但内功、装备等可能对“普通攻击”有特殊加成
    // 脚本中可以通过判断 trigger === 'attack' && args.move.type === 'basic' 来专门针对普攻写逻辑
    // 普攻不提供 preAttack 声明点：资格恒为 true 且只读，脚本改写不能影响后续阶段或卡片保存值
    Object.defineProperty(attackContext, "allowDamageModifiers", {
      get: () => true,
      enumerable: true
    });
    // 只读武器快照：徒手为 null；脚本按 args.weapon?.subtype 做子类型判断。
    // 不可枚举注入，避免沙盒顶层 weapon 与既有脚本的 const weapon 冲突。
    injectWeaponArg(attackContext, weaponSnapshot);
    injectCastActionArgs(attackContext, effectiveCastAction);
    injectCastIdArg(attackContext, castId);
    if (!isCreatureAttack) await this.runScripts(SCRIPT_TRIGGERS.ATTACK, attackContext, virtualMove);
    // 获取全局必中状态
    const isGlobalForceHit = attackContext.flags.forceHit || false;
    // 提取脚本计算出的命中修正
    const scriptBonusHit = attackContext.flags.bonusHit || 0;
    if (attackContext.flags.abort) {
      if (attackContext.flags.abortReason) ui.notifications.warn(attackContext.flags.abortReason);
      return;
    }

    const fxSpeaker = ChatMessage.getSpeaker({ actor: this });
    const fxDetailAccess = createAutomaticDetailAccess(this, fxSpeaker);
    queueActionEffect(this, {
      kind: "attack",
      moveType: isCreatureAttack ? "creature" : "basic",
      moveName: virtualMove.name,
      targets,
      hideNameForPlayers: shouldHideNameForPlayers(fxDetailAccess)
    }, xjzlSocket);

    // 出招阶段 flags 快照：attack 脚本写入的自定义键可被本卡的 check/hit/hit_once 读取（与武学招式一致）
    const attackFlagsSnapshot = foundry.utils.deepClone(attackContext.flags);

    // ATTACK 允许脚本异步施加状态；后续目标计算必须使用更新后的被动状态。
    const postAttackStatuses = this.xjzlStatuses || {};

    // =====================================================
    // 6. 伤害计算，应该不需要了，我们把伤害计算提前了
    // =====================================================
    // 我们需要把 moraleSpent 传给计算函数
    // const calcResult = this._calculateBasicAttackDamage(virtualMove, baseDamage, config, mode, moraleSpent, virtualItem);

    // =====================================================
    // 7. 目标命中检定 (Hit Check)
    // =====================================================
    const targetContexts = new Map();
    const selfLevel = attackContext.flags.level + config.manualAttackLevel;

    // 自身被动
    const baseIgnoreBlock = isOpportunity ? true : (postAttackStatuses.ignoreBlock || false); //趁虚而入必定无视格挡
    const baseIgnoreDefense = postAttackStatuses.ignoreDefense || false;
    const baseIgnoreStance = isOpportunity ? true : (postAttackStatuses.ignoreStance || false); //趁虚而入必定无视架招

    // 遍历目标运行 CHECK 脚本
    const checkContestRollCache = new Map();
    for (const targetToken of targets) {
      const targetActor = targetToken.actor;
      if (!targetActor) continue;

      const checkContext = {
        target: targetActor,
        attacker: this,
        item: virtualItem,
        move: virtualMove,
        // 攻击阶段脚本写入的自定义 flags 快照（只读）
        scriptFlags: attackFlagsSnapshot,
        flags: {
          grantLevel: 0,
          ignoreBlock: false,
          ignoreDefense: false,
          ignoreStance: false,
          ignoreDodge: false,
          grantFeintLevel: 0,  // 虚招等级修正
          targetKanpoLevel: 0, // 当前动作给予目标看破检定的层级修正
          critThresholdMod: 0, // 针对该目标的暴击阈值修正
          forceCrit: false,    // 允许脚本针对该目标强制暴击
          grantHit: 0,         // 针对该目标的命中加值
          grantFeint: 0,        // 针对该目标的虚招加值
          forceHit: false, // 添加单目标必中参数
          alwaysHit: false //必定命中，和上个参数的区别是这个不会跳过投掷，可以暴击
        }
      };

      // 野兽攻击隔离人物脚本；人物普攻仍触发原有 CHECK 脚本。
      // 与 attack 阶段同一份武器快照，不可枚举注入（契约见 utils.mjs injectWeaponArg）。
      Object.defineProperty(checkContext, "actionType", {
        value: "attack",
        enumerable: false,
        configurable: true
      });
      Object.defineProperty(checkContext, "_contestRollCache", {
        value: checkContestRollCache,
        enumerable: false
      });
      injectWeaponArg(checkContext, weaponSnapshot);
      injectCastActionArgs(checkContext, effectiveCastAction);
      injectCastIdArg(checkContext, castId);
      if (!isCreatureAttack) await this.runScripts(SCRIPT_TRIGGERS.CHECK, checkContext, virtualMove);

      const tStatus = targetActor.xjzlStatuses || {};
      const targetGrant = tStatus.grantAttackLevel || 0;
      const totalLevel = selfLevel + targetGrant + checkContext.flags.grantLevel;

      let attackState = 0;
      if (totalLevel > 0) attackState = 1;
      else if (totalLevel < 0) attackState = -1;

      targetContexts.set(targetToken.document.uuid, {
        attackState: attackState,
        feintState: 0, // 普攻不涉及虚招
        ignoreBlock: baseIgnoreBlock || checkContext.flags.ignoreBlock,
        ignoreDefense: baseIgnoreDefense || checkContext.flags.ignoreDefense,
        ignoreStance: baseIgnoreStance || checkContext.flags.ignoreStance,
        ignoreDodge: Boolean(checkContext.flags.ignoreDodge),
        critThresholdMod: checkContext.flags.critThresholdMod || 0,
        forceCrit: checkContext.flags.forceCrit || false,
        grantHit: checkContext.flags.grantHit || 0,
        grantFeint: checkContext.flags.grantFeint || 0,
        forceHit: checkContext.flags.forceHit || false,
        alwaysHit: checkContext.flags.alwaysHit || false
      });
    }

    // =====================================================
    // 8. 掷骰 (Roll)
    // =====================================================
    // 普攻必定需要命中检定
    let hitMod = (config.damageType === "waigong" ? this.system.combat.hitWaigongTotal : this.system.combat.hitNeigongTotal);
    hitMod += (config.bonusAttack + scriptBonusHit);
    hitMod += this.getWeaponStyleHitBonus(weaponType, weapon?.system.subtype, "basic");

    let attackRoll = null;
    let rollJSON = null;
    let rollTooltip = null;

    // 初始化显示数据
    let displayTotal = 0;
    let flavorSuffix = "";

    // 初始化骰子结果变量，供后面使用
    let d1 = 0;
    let d2 = 0;

    // 只有在 (非全局必中) 时才进行投掷
    if (!isGlobalForceHit) {

      // 判定骰子类型 (是否需要 2d20)
      let needsTwoDice = false;
      if (targets.length === 0) {
        if (selfLevel !== 0) needsTwoDice = true;
      } else {
        for (const ctx of targetContexts.values()) {
          if (ctx.attackState !== 0) {
            needsTwoDice = true;
            break;
          }
        }
      }

      const diceFormula = needsTwoDice ? "2d20" : "1d20";
      attackRoll = await new Roll(`${diceFormula} + @mod`, { mod: hitMod }).evaluate();
      rollJSON = attackRoll.toJSON();
      rollTooltip = await attackRoll.getTooltip();

      // 解析结果
      const diceResults = attackRoll.terms[0].results.map(r => r.result);
      d1 = diceResults[0];
      d2 = diceResults[1] || d1;

      // 计算主要显示的数值
      let primaryState = 0;
      if (targets.length > 0) {
        primaryState = targetContexts.get(targets[0].document.uuid)?.attackState || 0;
      } else {
        primaryState = (selfLevel > 0) ? 1 : ((selfLevel < 0) ? -1 : 0);
      }

      displayTotal = 0;
      flavorSuffix = "";
      if (primaryState === 1) {
        displayTotal = Math.max(d1, d2) + hitMod;
        flavorSuffix = "(优势)";
      } else if (primaryState === -1) {
        displayTotal = Math.min(d1, d2) + hitMod;
        flavorSuffix = "(劣势)";
      } else {
        displayTotal = d1 + hitMod;
      }
    } else {
      // 全局必中模式
      flavorSuffix = "(必中)";
      displayTotal = "-"; // 或者 0
      // attackRoll 保持 null
    }

    // 填充目标结果
    const targetsResults = {};
    targets.forEach(t => {
      const tokenUuid = t.document.uuid;
      const ctx = targetContexts.get(tokenUuid) || { attackState: 0 };
      const state = ctx.attackState;
      const isTargetForceHit = ctx.forceHit;

      let finalDie = "-";
      let outcomeLabel = "-";
      let total = "-";
      let isHit = false;
      let dodge = "-";

      // 判定逻辑
      if (!isGlobalForceHit && !isTargetForceHit) {

        finalDie = d1;
        outcomeLabel = "平";
        if (state === 1) { finalDie = Math.max(d1, d2); outcomeLabel = "优"; }
        else if (state === -1) { finalDie = Math.min(d1, d2); outcomeLabel = "劣"; }

        total = finalDie + hitMod + (ctx.grantHit || 0);
        dodge = ctx.ignoreDodge ? 0 : (t.actor?.system.combat.dodgeTotal ?? 10);
        // alwaysHit 干预
        const isGlobalAlwaysHit = attackContext.flags.alwaysHit || false;

        if (finalDie === 20) {
          isHit = true;
        } else if (isGlobalAlwaysHit || ctx.alwaysHit) {
          isHit = true; // 强制命中
          if (!outcomeLabel.includes("必中")) outcomeLabel += "(必中)"; // 界面提示
        } else if (finalDie === 1) {
          isHit = false;
        } else {
          isHit = total >= dodge;
        }
      } else {
        // 必中逻辑
        isHit = true;
        outcomeLabel = "必中";
        // total, finalDie 保持 "-"
      }

      targetsResults[tokenUuid] = {
        name: t.name,
        total: total,
        isHit: isHit,
        stateLabel: outcomeLabel,
        dodge: dodge,
        dieUsed: finalDie,
        feintState: 0,
        ignoreBlock: ctx.ignoreBlock,
        ignoreDefense: ctx.ignoreDefense,
        ignoreStance: ctx.ignoreStance,
        critThresholdMod: ctx.critThresholdMod || 0,
        forceCrit: ctx.forceCrit || false,
        forceHit: isTargetForceHit
      };
    });

    // =====================================================
    // 9. 发送聊天消息
    // =====================================================
    const isAutoApplied = attackContext.flags.autoApplied || false;
    // 仅为模板整理已有结算上下文；浅拷贝避免改变 targetsResults 或消息快照。
    const cardModifiers = [];
    const addSignedModifier = (list, label, value) => {
      if (!value) return;
      list.push({ label, value: `${value > 0 ? "+" : ""}${value}` });
    };
    const addThresholdModifier = (list, label, value) => {
      if (!value) return;
      list.push({ label, value: `${value > 0 ? "-" : "+"}${Math.abs(value)}` });
    };
    const showHitModifiers = !isGlobalForceHit;
    const showCritModifiers = showHitModifiers && config.canCrit && ["waigong", "neigong"].includes(config.damageType);
    if (showHitModifiers) {
      addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualHit", config.bonusAttack);
      addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ScriptHit", scriptBonusHit);
    }
    addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualDamage", config.bonusDamage);
    if (showCritModifiers) {
      addThresholdModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ScriptCritThreshold", attackContext.flags.critThresholdMod || 0);
      addThresholdModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualCritThreshold", config.manualCritMod || 0);
    }

    const displayTargetsResults = Object.fromEntries(Object.entries(targetsResults).map(([uuid, result]) => {
      const context = targetContexts.get(uuid);
      const targetModifiers = [];
      if (context && showHitModifiers) {
        addSignedModifier(targetModifiers, "XJZL.UI.Chat.MoveCard.Modifier.TargetHit", context.grantHit);
      }
      if (context && showCritModifiers) {
        addThresholdModifier(targetModifiers, "XJZL.UI.Chat.MoveCard.Modifier.TargetCritThreshold", context.critThresholdMod);
      }
      return [uuid, targetModifiers.length ? { ...result, modifiers: targetModifiers } : result];
    }));
    const speaker = ChatMessage.getSpeaker({ actor: this });
    const hiddenCreatureAttackName = game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenCreatureAttackName");
    const maskedBasicName = isCreatureAttack ? hiddenCreatureAttackName : label;
    const detailAccess = createAutomaticDetailAccess(this, speaker, isCreatureAttack
      ? {
        maskedName: hiddenCreatureAttackName,
        maskedMoveType: hiddenCreatureAttackName,
        maskedFlavor: `${game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.MaskedFlavor.CreatureAttack")}${flavorSuffix ? ` ${flavorSuffix}` : ""}`,
        maskedIcon: "fa-paw"
      }
      : {
        maskedName: maskedBasicName,
        maskedIcon: isOpportunity ? "fa-bolt" : "fa-fist-raised"
      });
    const templateData = {
      actor: this,
      item: null, // 普攻没有 Item
      move: virtualMove,
      calc: calcResult,
      cost: virtualMove.currentCost,
      isFeint: false,
      system: this.system,
      attackRoll: attackRoll,
      rollTooltip: rollTooltip,
      damageTypeLabel: game.i18n.localize(CONFIG.XJZL.damageTypes[config.damageType]),
      displayTotal: displayTotal,
      targetsResults: displayTargetsResults,
      cardModifiers: cardModifiers,
      hasTargets: Object.keys(targetsResults).length > 0,
      showFeintBtn: false, // 普攻不显示虚招
      autoApplied: isAutoApplied,
      detailsLocked: Boolean(detailAccess),
      isCastActionOverridden,
      castActionKey: effectiveCastAction,
      castActionLabel
    };

    const content = await renderTemplate(
      "systems/xjzl-system/templates/chat/move-card.hbs",
      templateData
    );

    const chatData = {
      author: game.user.id,
      speaker: speaker,
      flavor: `${isCreatureAttack ? ("发起" + label) : "发起普通攻击"} ${flavorSuffix}`,
      content: content,
      flags: {
        "xjzl-system": {
          castId, // 稳定出招标识，供聊天结算各阶段与多目标共享临时计数器
          actionType: "basic-attack", // 特殊标识
          // 这里不传 itemId 和 moveId，或者传特定的标记
          itemId: "basic",
          moveId: virtualMove.id, // 区分 ID
          moveType: "basic",
          castAction: effectiveCastAction,
          defaultCastAction,
          ...(detailAccess ? { detailAccess } : {}),
          scriptBonusHit: scriptBonusHit,
          critThresholdMod: attackContext.flags.critThresholdMod || 0,
          forceCrit: attackContext.flags.forceCrit || false,
          forceHit: isGlobalForceHit,
          alwaysHit: attackContext.flags.alwaysHit || false,

          costConsumed: costConsumed, // 记录消耗
          allowDamageModifiers: isCreatureAttack ? false : true, // 野兽固定伤害不读取人物增伤脚本
          scriptFlags: attackFlagsSnapshot, // 出招阶段自定义 flags 快照，供结算脚本只读
          weapon: weaponSnapshot, // 出招时武器快照，供结算阶段 args.weapon 复用
          damage: calcResult.damage,
          feint: 0,
          calc: calcResult,
          damageType: config.damageType,
          canCrit: config.canCrit,
          neverCrit: isCreatureAttack, // 野兽攻击永不暴击：抑制 isCrit 状态
          isCreatureAttack,
          creatureAbility: isCreatureAttack ? {
            ...foundry.utils.deepClone(options.creatureAbility || {}),
            hasDamage: Number(baseDamage) > 0
          } : null,
          manualCritMod: config.manualCritMod,
          attackBonus: config.bonusAttack,
          contextLevel: {
            selfLevel: selfLevel,
            selfFeintLevel: 0
          },
          rollJSON: rollJSON,
          targets: targets.map(t => t.document.uuid),
          ...(targetSelectionResolved ? {
            targetSelectionResolved: true,
            targetSelectionExplicitEmpty: targets.length === 0
          } : {}),
          targetsResultMap: Object.keys(targetsResults).reduce((acc, tokenId) => {
            const res = targetsResults[tokenId];
            const safeKey = tokenId.replaceAll(".", "_");
            acc[safeKey] = {
              stateLabel: res.stateLabel,
              isHit: res.isHit,
              forceHit: res.forceHit,
              alwaysHit: res.alwaysHit || false,
              critThresholdMod: res.critThresholdMod || 0,
              forceCrit: res.forceCrit || false,
              total: res.total,
              dieUsed: res.dieUsed,
              feintState: 0,
              ignoreBlock: res.ignoreBlock,
              ignoreDefense: res.ignoreDefense,
              ignoreStance: res.ignoreStance
            };
            return acc;
          }, {})
        }
      }
    };

    ChatMessage.applyMode(chatData, game.settings.get("core", "messageMode"));
    const message = await ChatMessage.create(chatData);
    if (!message?.id) return null;
    castCardCreated = true;
    committedCostRefund = null;

    if (attackRoll && game.dice3d) {
      game.dice3d.showForRoll(attackRoll, game.user, true);
    }

    // =====================================================
    // 10. Automated Animations 模组对接
    // =====================================================
    if (game.modules.get("autoanimations")?.active) {
      // 获取场景中的 Token 对象
      const tokens = this.isToken ? [this.token.object] : this.getActiveTokens();
      const sourceToken = tokens.length > 0 ? tokens[0] : null;

      if (sourceToken) {
        // 使用 virtualMove 的名称 (例如 "普通攻击 (徒手)" 或 "趁虚而入 (金蛇剑)")
        const safeName = virtualMove.name.trim();

        // 构建伪造 Item 对象
        const pseudoItem = {
          name: safeName,
          type: "weapon", // 普攻均视为物理武器攻击
          img: virtualMove.img,
          hasAttack: true,
          hasDamage: true,
          system: {
            actionType: "mwak" // mwak = 近战武器攻击
          }
        };

        // 播放动画
        AutomatedAnimations.playAnimation(sourceToken, pseudoItem, { targets: targets });
      }
    }

    // 插入 Hook：允许后续逻辑（如自动播放特效、自动化模组监听）
    Hooks.callAll("xjzl.basicAttack", this, virtualMove, message, calcResult);

    // 返回消息供融合流程读取命中快照（野兽检定型特性按 targetsResultMap 过滤发起对象）
    return message;
    } catch (err) {
      if (!isScriptAbortError(err)) throw err;
      let refunded = false;
      if (committedCostRefund && this.isOwner && await fromUuid(this.uuid)) {
        try {
          await this.changeResources(committedCostRefund, { cause: "moveCostRefund", sourceActor: this });
          refunded = true;
        } catch (refundErr) {
          console.warn("XJZL | 普攻中止后返还士气失败:", refundErr);
        }
      }
      console.warn("XJZL | 普攻执行已中止:", err);
      ui.notifications.warn(
        refunded
          ? "目标或脚本来源已移除，本次普攻已中止并返还士气消耗（动作与已触发效果请手动核对）。"
          : "目标或脚本来源已移除，本次普攻已中止。"
      );
      return null;
    } finally {
      // 发卡前中止/取消/异常退出时一并清理本次出招在自身及跨目标上的临时计数器，避免无效记录堆积；已发卡交由后续结算消费
      if (castId && !castCardCreated) {
        try {
          await CounterManager.removeByCastId(this, castId, { includeTrackedTargets: true });
        } catch (cleanErr) {
          console.warn("XJZL | 普攻中止后清理临时计数器失败:", cleanErr);
        }
      }
    }
  }

  /**
   * 使用野兽特性：攻击、命中与豁免/对抗检定的一体化流程（单一事实源）。
   * 角色卡按钮与 Token HUD 等所有发起入口都应调用本方法，保证融合语义一致：
   * 1. 普通调用进入统一目标选择；显式 options.targets、skipTargetSelection 与 skipDialog
   *    分别保留程序调用、无需 Token 招式和无人值守调用的既有语义；
   * 2. 纯 directEffects 特性直接对最终目标施加状态。攻击或检定特性可在瞄准中编辑临场参数，
   *    取消编辑保留已保存值。独立配置窗取消时中止本次使用。
   * 3. 配置了攻击段时走 rollBasicAttack 管线（d20 命中 + 攻击卡，配置由面板注入）；
   *    纯检定 + 需要命中时走轻量命中判定（无攻击弹窗与攻击卡）；
   * 4. 检定发起对象：requireHit=仅命中的目标，否则全部瞄准目标；
   * 5. 纯检定先发送原文与人工步骤，再逐目标发起请求卡，复用请求卡结算管线。
   * @param {Number} index 特性在 system.abilities 中的下标
   * @param {Object} options 目标与无人值守选项；options.targets 可为明确空数组
   * @returns {Promise<void>}
   */
  async useCreatureAbility(index, options = {}) {
    const ability = this.system.abilities?.[index];
    if (!ability) return;
    const check = ability.check?.enabled ? ability.check : null;
    const directEffects = ability.directEffects || [];
    const automationNote = ability.automationNote || ability.description?.match?.(/<strong>自动化：<\/strong>([^<]+)/)?.[1]?.trim() || "";
    const postAbilityDescription = async () => {
      const description = ability.description || automationNote || "无描述";
      const note = automationNote && !/<strong>自动化：<\/strong>/.test(description)
        ? `<div style="font-size:0.8em;color:#666;margin-top:6px;"><strong>自动化：</strong>${foundry.utils.escapeHTML(automationNote)}</div>`
        : "";
      await ChatMessage.create({
        author: game.user.id,
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: `<div class="xjzl-chat-card"><header class="card-header"><h3>${foundry.utils.escapeHTML(ability.name || "野兽特性")}</h3></header><div class="card-description">${description}</div>${note}</div>`
      });
    };
    if (!ability.isAttack && !check && directEffects.length === 0) {
      await postAbilityDescription();
      return;
    }

    // 纯检定没有攻击后的结算点，直接状态也不会有明确的先后语义；要求把状态
    // 配置到检定后果中，避免旧数据在运行时静默丢掉 directEffects。
    if (!ability.isAttack && check && directEffects.length > 0) {
      return ui.notifications.warn(game.i18n.localize("XJZL.Creature.Check.InvalidDirectEffectsWithCheck"));
    }

    // 行动限制在统一入口检查：晕眩时攻击段与纯检定段一并中止（普攻管线内另有同款检查）
    if (this.xjzlStatuses?.stun) {
      return ui.notifications.warn(`${this.name} 处于晕眩状态，无法行动！`);
    }

    const targetMode = getTargetSelectionMode(options);
    const configureDuringTargeting = targetMode === "interactive";
    const display = {
      name: ability.name || game.i18n.localize("XJZL.Creature.Check.DefaultLabel"),
      range: ability.range || "",
      targetInfo: ability.targetInfo || "",
      description: ability.description || automationNote
    };
    const createDefaultPanel = () => ({
      attack: ability.isAttack ? {
        damageType: ability.damageType || "waigong",
        bonusAttack: 0,
        bonusDamage: 0,
        manualAttackLevel: 0,
        alwaysHit: false
      } : null,
      hit: !ability.isAttack && check?.requireHit === true ? { bonus: 0, level: 0 } : null,
      check: check
        ? (check.mode === "contest"
          ? {
              defAttr: check.contest?.defAttr,
              attBonus: check.contest?.attBonus ?? 0,
              defBonus: check.contest?.defBonus ?? 0
            }
          : {
              dc: check.save?.dc ?? 0,
              level: check.save?.level ?? 0,
              bonus: check.save?.bonus ?? 0
            })
        : null
    });
    let panel = null;
    let targetResolution;
    if (configureDuringTargeting) {
      if (ability.isAttack || check) {
        panel = createDefaultPanel();
        display.settings = () => ({
          config: panel.attack ?? { bonusAttack: panel.hit?.bonus, manualAttackLevel: panel.hit?.level },
          values: ability.isAttack ? { base: Number(ability.damage || 0) } : {},
          check: panel.check
        });
      }
      targetResolution = await TargetManager.resolveActionTargets({
        actor: this,
        options,
        deferSync: configureDuringTargeting,
        display,
        onConfigure: ability.isAttack || check ? async (snapshot, { setEditor } = {}) => {
          const selectedTargets = snapshot.selected
            .map(target => canvas.tokens.placeables.find(token => token.document.uuid === target.uuid))
            .filter(Boolean);
          const updatedPanel = await this._promptCreatureAbilityPanel(ability, selectedTargets, panel, setEditor);
          if (!updatedPanel) return null;
          panel = updatedPanel;
          return display;
        } : null
      });
      if (!targetResolution) return;
    } else {
      const previewTargets = options.skipDialog === true ? TargetManager.getCurrentTargets() : [];
      if (ability.isAttack || check) {
        panel = options.skipDialog === true
          ? createDefaultPanel()
          : await this._promptCreatureAbilityPanel(ability, previewTargets);
        if (!panel) return;
      }
      targetResolution = await TargetManager.resolveActionTargets({ actor: this, options, display });
      if (!targetResolution) return;
    }
    if (!targetResolution) return;
    const targets = targetResolution.targets;
    if (this.xjzlStatuses?.stun) {
      ui.notifications.warn(`${this.name} 处于晕眩状态，无法行动！`);
      return;
    }
    if (configureDuringTargeting && targetResolution.resolved) {
      await TargetManager.syncTargets(targets);
      if (this.xjzlStatuses?.stun) {
        ui.notifications.warn(`${this.name} 处于晕眩状态，无法行动！`);
        return;
      }
    }
    if (targets.length === 0 && (ability.isAttack || check || directEffects.length > 0)) {
      return ui.notifications.warn(game.i18n.localize("XJZL.Creature.Check.NoTarget"));
    }

    // 直接附加状态不经过攻击/豁免管线，适用于咆哮、开屏等明确“直接生效”的特性。
    // 目标选择仍交给玩家，避免引入野兽专用范围扫描和友敌判断。
    const creatureFxSpeaker = ChatMessage.getSpeaker({ actor: this });
    const hideCreatureFxName = shouldHideNameForPlayers(createAutomaticDetailAccess(this, creatureFxSpeaker));
    if (!ability.isAttack && !check && directEffects.length > 0) {
      queueActionEffect(this, {
        kind: "cast",
        moveType: "creature",
        moveName: ability.name || "",
        targets,
        hideNameForPlayers: hideCreatureFxName
      }, xjzlSocket);
      const effects = buildCreatureEffectConfigs(directEffects, {
        stackable: ability.directEffectStackable === true,
        count: ability.directEffectCount,
        maxStacks: ability.directEffectMaxStacks,
        duration: ability.directEffectDuration
      });
      for (const token of targets) {
        const targetActor = token.actor;
        if (!targetActor) continue;
        for (const sourceEffect of effects) {
          const effect = foundry.utils.deepClone(sourceEffect);
          const count = Number(effect.count);
          delete effect.count;
          await ActiveEffectManager.addEffect(targetActor, effect, Number.isInteger(count) && count > 0 ? count : 1);
        }
      }
      if (automationNote) {
        await ChatMessage.create({
          author: game.user.id,
          speaker: ChatMessage.getSpeaker({ actor: this }),
          content: `<p><strong>${foundry.utils.escapeHTML(ability.name || "野兽特性")}</strong>：${foundry.utils.escapeHTML(automationNote)}</p>`
        });
      }
      return;
    }

    const label = ability.name || game.i18n.localize("XJZL.Creature.Check.DefaultLabel");

    // 2. 开头段：配置了攻击走完整攻击管线（配置由面板注入，不再弹普攻窗）；
    //    纯检定 + 需要命中只掷轻量命中判定，不产生攻击卡
    let attackMessage = null;
    let recipients = targets;
    if (ability.isAttack) {
      attackMessage = await this.rollBasicAttack({
        isCreatureAttack: true,
        baseDamage: ability.damage || 0,
        damageType: ability.damageType || "waigong",
        defaultDamageType: ability.damageType || "waigong",
        damageTypes: CONFIG.XJZL.damageTypes,
        label: ability.name || "野兽攻击",
        config: panel.attack,
        creatureAbility: {
          name: ability.name,
          automationNote,
          directEffects: foundry.utils.deepClone(ability.directEffects || []),
          directEffectStackable: ability.directEffectStackable === true,
          directEffectCount: ability.directEffectCount,
          directEffectMaxStacks: ability.directEffectMaxStacks,
          directEffectDuration: foundry.utils.deepClone(ability.directEffectDuration),
          check: check ? foundry.utils.mergeObject(
            foundry.utils.deepClone(check),
            check.mode === "contest"
              ? { contest: panel.check || {} }
              : { save: panel.check || {} },
            { inplace: false }
          ) : null
        },
        // 面板打开期间瞄准可能变化：显式传入快照，保证攻击与后续检定处理同一批目标
        targets
      });
      if (!attackMessage) return; // 攻击段被系统拦截中止（晕眩/取消/脚本 abort 均返回 undefined）
    } else {
      if (check) {
        queueActionEffect(this, {
          kind: check.requireHit === true ? "attack" : "cast",
          moveType: "creature",
          moveName: ability.name || "",
          targets,
          hideNameForPlayers: hideCreatureFxName
        }, xjzlSocket);
      }
      if (check?.requireHit === true) {
        recipients = await this._rollCreatureAbilityHitCheck(label, targets, panel.hit);
      }
    }

    // 延后检定只有攻击型特性存在“实际伤害后”这一结算点；旧数据即使残留
    // afterDamage=true，纯豁免/对抗特性也必须按普通检定继续结算。
    const deferCheck = ability.isAttack === true && (check?.requireHit === true || check?.afterDamage === true);
    if (!check || deferCheck) return;

    // 3. 攻击段要求命中时，从攻击消息的命中快照过滤发起对象；
    //    targetsResultMap 的键把 UUID 中的 "." 替换为 "_"（与写卡逻辑一致）
    if (ability.isAttack && check.requireHit) {
      const resultMap = attackMessage?.flags?.["xjzl-system"]?.targetsResultMap || {};
      recipients = recipients.filter(t => resultMap[t.document.uuid.replaceAll(".", "_")]?.isHit);
    }
    if (recipients.length === 0) {
      return ui.notifications.info(game.i18n.localize("XJZL.Creature.Check.NoHitRecipients"));
    }

    // 纯检定没有攻击卡承载说明，单独发一张公共说明卡，供目标玩家查看手动条件。
    if (!ability.isAttack) await postAbilityDescription();

    // 4. 按面板参数逐目标发起请求卡；后果配置经 schema 同构转换，非法数值由宏侧结算校验报告
    const originAccess = attackMessage?.flags?.["xjzl-system"]?.detailAccess;
    const followUpNameAccess = attackMessage
      ? createFollowUpDetailAccess(originAccess, {
        inheritName: true,
        inheritModifiers: true,
        maskedName: originAccess?.maskedName || game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenCreatureAttackName")
      })
      : null;
    const followUpLink = followUpNameAccess && attackMessage?.id
      ? { originMessageId: attackMessage.id, detailAccess: followUpNameAccess }
      : {};
    const contestGroup = check.mode === "contest" && recipients.length > 1 ? foundry.utils.randomID() : null;
    for (const token of recipients) {
      const targetActor = token.actor;
      if (!targetActor) continue;
      const targetTokenUuid = token.document?.uuid || token.uuid || null;

      if (check.mode === "contest") {
        await XJZLMacros.requestContest({
          attacker: this,
          defender: targetActor,
          ...(targetTokenUuid ? { targetTokenUuid } : {}),
          type: check.contest.attAttr,
          defType: panel.check.defAttr,
          attBonus: panel.check.attBonus,
          defBonus: panel.check.defBonus,
          label,
          ...followUpLink,
          outcome: {
            win: buildCreatureContestOutcome(check.contest.win),
            lose: buildCreatureContestOutcome(check.contest.lose)
          }
        }, contestGroup);
      } else {
        const success = buildCreatureSaveOutcome(check.save.success);
        const fail = buildCreatureSaveOutcome(check.save.fail);
        await XJZLMacros.requestSave({
          target: targetActor,
          ...(targetTokenUuid ? { targetTokenUuid } : {}),
          attacker: this,
          type: check.save.attr,
          dc: panel.check.dc,
          level: panel.check.level,
          bonus: panel.check.bonus,
          label,
          ...followUpLink,
          onSuccess: success.effects,
          damageOnSuccess: success.damage,
          successText: success.text,
          removeStanceOnSuccess: success.removeStance === true,
          onFail: fail.effects,
          damageOnFail: fail.damage,
          failureText: fail.text,
          removeStanceOnFail: fail.removeStance === true
        });
      }
    }
  }

  /**
   * 野兽特性使用面板（内部方法，由 useCreatureAbility 调用）。
   * 不复用普攻配置弹窗：按特性配置动态显示攻击段（有攻击）、命中段（纯检定要求
   * 命中时的轻量判定参数）与检定段（豁免 DC/优劣势/加值，或对抗双方属性加值），
   * 面板值仅作用于本次使用，不写回 Actor。
   * @param {Object} ability 特性数据
   * @param {Token[]} targets 瞄准目标（用于目标预览）
   * @param {Object|null} initialConfig 上次保存的草稿，取消本次编辑时原值不变
   * @returns {Promise<Object|null>} { attack, hit, check } 各段配置；
   *   未配置的段为 null；关闭/取消返回 null
   */
  async _promptCreatureAbilityPanel(ability, targets, initialConfig = null, onDialog = null) {
    const check = ability.check?.enabled ? ability.check : null;
    const showAttack = ability.isAttack === true;
    const showHit = !showAttack && check?.requireHit === true;
    const showCheck = !!check;
    const initialAttack = initialConfig?.attack ?? {};
    const initialHit = initialConfig?.hit ?? {};
    const initialCheck = initialConfig?.check ?? {};
    const inputValue = (value, fallback = 0) => foundry.utils.escapeHTML(String(value ?? fallback));

    const num = (fd, key, fallback) => {
      const raw = fd.get(key);
      if (raw === null || String(raw).trim() === "") return fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fallback;
    };

    // ---- 分区渲染（每段一个 .panel-section，标题 + 字段行） ----
    let sectionsHtml = "";

    if (showAttack) {
      const hasDamage = Number(ability.damage || 0) > 0;
      const damageTypes = Object.entries(CONFIG.XJZL.damageTypes)
        .map(([k, key]) => `<option value="${k}" ${k === (initialAttack.damageType || ability.damageType) ? "selected" : ""}>${game.i18n.localize(key)}</option>`)
        .join("");
      const damageBonusControl = hasDamage
        ? `<input type="number" name="attackDamageBonus" value="${inputValue(initialAttack.bonusDamage)}" />`
        : `<input type="number" name="attackDamageBonus" value="${inputValue(initialAttack.bonusDamage)}" disabled />
           <small>${game.i18n.localize("XJZL.Creature.Check.AttackDamageBonusDisabled")}</small>`;
      sectionsHtml += `
        <div class="panel-section">
            <div class="panel-section-title">${game.i18n.localize("XJZL.Creature.Check.PanelAttackSection")}</div>
            <div class="panel-fields">
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Wuxue.Moves.DamageType")}</label>
                    <select name="attackDamageType">${damageTypes}</select>
                </div>
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.AttackBonus")}</label>
                    <input type="number" name="attackBonus" value="${inputValue(initialAttack.bonusAttack)}" />
                </div>
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.AttackDamageBonus")}</label>
                    ${damageBonusControl}
                </div>
                <div class="edit-field">
                    <label data-tooltip="${game.i18n.localize("XJZL.Creature.Check.LevelHint")}">${game.i18n.localize("XJZL.Creature.Check.AttackLevel")}</label>
                    <input type="number" name="attackLevel" value="${inputValue(initialAttack.manualAttackLevel)}" />
                </div>
                <div class="edit-field">
                    <label data-tooltip="${game.i18n.localize("XJZL.Creature.Check.AlwaysHitHint")}">${game.i18n.localize("XJZL.Creature.Check.AlwaysHit")}</label>
                    <input type="checkbox" name="attackAlwaysHit" ${initialAttack.alwaysHit ? "checked" : ""} style="width:18px; height:18px; margin-top:5px;" />
                </div>
            </div>
        </div>`;
    }

    if (showHit) {
      sectionsHtml += `
        <div class="panel-section">
            <div class="panel-section-title">${game.i18n.localize("XJZL.Creature.Check.PanelHitSection")}</div>
            <div class="panel-fields">
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.HitBonus")}</label>
                    <input type="number" name="hitBonus" value="${inputValue(initialHit.bonus)}" />
                </div>
                <div class="edit-field">
                    <label data-tooltip="${game.i18n.localize("XJZL.Creature.Check.LevelHint")}">${game.i18n.localize("XJZL.Creature.Check.HitLevel")}</label>
                    <input type="number" name="hitLevel" value="${inputValue(initialHit.level)}" />
                </div>
            </div>
        </div>`;
    }

    if (showCheck) {
      let checkFields = "";
      if (check.mode === "contest") {
        // 属性下拉内联构建（与 getCheckAttrChoices 同源，避免静态依赖数据模型模块）
        const attrOptions = Object.entries({
          ...CONFIG.XJZL.attributes, ...CONFIG.XJZL.skills, ...CONFIG.XJZL.arts
        }).map(([k, key]) => `<option value="${k}" ${k === (initialCheck.defAttr || check.contest.defAttr) ? "selected" : ""}>${game.i18n.localize(key)}</option>`)
          .join("");
        checkFields = `
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.DefAttr")}</label>
                    <select name="checkDefAttr">${attrOptions}</select>
                </div>
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.AttBonus")}</label>
                    <input type="number" name="checkAttBonus" value="${inputValue(initialCheck.attBonus, check.contest.attBonus)}" />
                </div>
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.DefBonus")}</label>
                    <input type="number" name="checkDefBonus" value="${inputValue(initialCheck.defBonus, check.contest.defBonus)}" />
                </div>`;
      } else {
        checkFields = `
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.DC")}</label>
                    <input type="number" name="checkDc" value="${inputValue(initialCheck.dc, check.save.dc)}" min="0" />
                </div>
                <div class="edit-field">
                    <label data-tooltip="${game.i18n.localize("XJZL.Creature.Check.LevelHint")}">${game.i18n.localize("XJZL.Creature.Check.Level")}</label>
                    <input type="number" name="checkLevel" value="${inputValue(initialCheck.level, check.save.level)}" />
                </div>
                <div class="edit-field">
                    <label>${game.i18n.localize("XJZL.Creature.Check.Bonus")}</label>
                    <input type="number" name="checkBonus" value="${inputValue(initialCheck.bonus, check.save.bonus)}" />
                </div>`;
      }
      sectionsHtml += `
        <div class="panel-section">
            <div class="panel-section-title">${check.mode === "contest" ? game.i18n.localize("XJZL.Creature.Check.ModeContest") : game.i18n.localize("XJZL.Creature.Check.ModeSave")}</div>
            <div class="panel-fields">${checkFields}</div>
        </div>`;
    }

    const targetChips = targets.map(t => {
      const img = t.document?.texture?.src || t.actor?.img || "";
      return `<span class="target-chip"><img src="${img}" alt="" />${foundry.utils.escapeHTML(t.name)}</span>`;
    }).join("");

    const content = `
    <div class="xjzl-dialog-content xjzl-ability-panel">
        ${ability.automationNote ? `<p class="notes"><strong>${game.i18n.localize("XJZL.Creature.AbilityNotes")}：</strong>${foundry.utils.escapeHTML(ability.automationNote)}</p>` : ""}
        <div class="target-list">
            <span class="list-label">${game.i18n.localize("XJZL.Creature.Check.ConfirmTargets")}(${targets.length})</span>
            ${targetChips}
        </div>
        ${sectionsHtml}
    </div>`;

    const result = await foundry.applications.api.DialogV2.prompt({
        modal: Boolean(initialConfig),
        window: {
            title: `${ability.name || game.i18n.localize("XJZL.Creature.Check.DefaultLabel")}`,
            icon: "fas fa-dice",
            width: 480
        },
        content,
        render: (_event, dialog) => onDialog?.(dialog),
        ok: {
            label: game.i18n.localize(initialConfig ? "XJZL.TargetSelection.SaveAndAim" : "XJZL.Creature.Check.PanelLaunch"),
            icon: "fas fa-play",
            callback: (event, button) => {
                const fd = new FormData(button.form);
                const panel = { attack: null, hit: null, check: null };
                if (showAttack) {
                    panel.attack = {
                        damageType: String(fd.get("attackDamageType") || ability.damageType || "waigong"),
                        bonusAttack: num(fd, "attackBonus", 0),
                        bonusDamage: num(fd, "attackDamageBonus", 0),
                        manualAttackLevel: num(fd, "attackLevel", 0),
                        alwaysHit: fd.get("attackAlwaysHit") === "on"
                    };
                }
                if (showHit) {
                    panel.hit = { bonus: num(fd, "hitBonus", 0), level: num(fd, "hitLevel", 0) };
                }
                if (showCheck) {
                    panel.check = check.mode === "contest"
                        ? {
                            defAttr: String(fd.get("checkDefAttr") || check.contest.defAttr),
                            attBonus: num(fd, "checkAttBonus", check.contest.attBonus),
                            defBonus: num(fd, "checkDefBonus", check.contest.defBonus)
                        }
                        : {
                            dc: num(fd, "checkDc", check.save.dc),
                            level: num(fd, "checkLevel", check.save.level),
                            bonus: num(fd, "checkBonus", check.save.bonus)
                        };
                }
                return panel;
            }
        },
        rejectClose: false // 点击关闭或 ESC 返回 null
    });
    return result;
  }

  /**
   * [内部] 普攻配置弹窗
   * options 参数
   */
  async _promptBasicAttackConfig(weaponName, options = {}) {
    // 1. 生成唯一 ID
    const formId = `roll-config-${foundry.utils.randomID()}`;
    const isOpportunity = options.mode === "opportunity"; // 判断是否趁虚而入
    // 野兽攻击：隐藏暴击区、对所有伤害类型都显示命中区
    const isCreatureAttack = options.isCreatureAttack === true;
    const initialConfig = options.initialConfig ?? {};
    const defaultCastAction = isCreatureAttack
      ? null
      : (options.defaultCastAction ?? (isOpportunity ? "reaction" : "minor"));
    const initialCastAction = isCreatureAttack
      ? null
      : (options.initialCastAction
        ? normalizeCastAction(options.initialCastAction, defaultCastAction)
        : (options.castAction ? normalizeCastAction(options.castAction, defaultCastAction) : defaultCastAction));
    // 2. 准备基础数据
    // 必须提供 selectOptions 所需的列表，否则 Handlebars 会报错
    const moveTypes = {
      real: "实招", // 普攻只能是实招
    };

    // 伤害类型：野兽攻击用全量列表（由特性传入），人物普攻默认外功/内功
    const damageTypes = options.damageTypes || { waigong: "外功", neigong: "内功" };

    // 3. 准备模板上下文
    const context = {
      formId: formId,
      // --- 关键修复：传入下拉框数据 ---
      moveTypes: moveTypes,
      damageTypes: damageTypes,

      // 默认选中状态
      currentMoveType: "real",    // 普攻默认为实招
      currentDamageType: initialConfig.damageType || options.defaultDamageType || "waigong", // 默认外功（野兽取特性上的类型）

      // 施展动作
      showCastAction: !isCreatureAttack && !isOpportunity,
      castActionChoices: isCreatureAttack ? {} : getCastActionChoices(defaultCastAction),
      currentCastAction: initialCastAction || "",

      // 初始显隐控制
      hideDamageType: false,
      hideDesperate: true,
      hideFree: true,
      needsAttack: true,  // 实招默认显示攻击
      isFeint: false,     // 实招默认不显示虚招
      needsDamage: true,  // 普攻需要伤害
      isHeal: false,
      // 野兽攻击永不暴击 → 隐藏暴击区；反应动作默认不勾选暴击伤害，其余默认勾选
      showCritSection: !isCreatureAttack,
      canCrit: isCreatureAttack ? false : (initialConfig.canCrit ?? (initialCastAction !== "reaction")),
      bonusAttack: initialConfig.bonusAttack ?? 0,
      bonusDamage: initialConfig.bonusDamage ?? 0,
      manualAttackLevel: initialConfig.manualAttackLevel ?? 0,
      manualCritMod: initialConfig.manualCritMod ?? 0,
      alwaysHit: initialConfig.alwaysHit === true,

      // 额外标记
      weaponName: weaponName
    };
    // 4. 渲染模板
    const content = await renderTemplate("systems/xjzl-system/templates/apps/roll-config.hbs", context);

    // 注意：不再需要 extraContent 的字符串替换 Hack，因为新的 HBS 顶部已经包含了伤害类型选择器

    // 5. 调用 DialogV2
    return foundry.applications.api.DialogV2.wait({
      modal: Boolean(options.initialConfig),
      window: {
        title: `普通攻击配置 (${weaponName})`, // 将武器名显示在标题更合适
        icon: "fas fa-fist-raised"
      },
      content: content,

      render: (event, dialog) => {
        options.onDialog?.(dialog);
        const root = document.getElementById(formId);
        if (!root) return;

        // --- 复用显隐逻辑 (Copied from _promptRollConfiguration) ---
        // 这是为了当用户在普攻界面依然想切换成“虚招”时，界面能正确响应
        const refreshUI = () => {
          const mType = root.querySelector('[name="overrideMoveType"]').value;
          const dType = root.querySelector('[name="overrideDamageType"]').value;

          const setVisible = (el, isVisible, displayType = "block") => {
            if (!el) return;
            if (isVisible) {
              el.style.removeProperty("display");
              el.style.setProperty("display", displayType, "important");
            } else {
              el.style.setProperty("display", "none", "important");
            }
          };

          // 1. 虚招板块
          const feintSection = root.querySelector('[data-section="feint"]');
          setVisible(feintSection, mType === "feint", "block");

          // 2. 攻击板块 (实招且非反击)
          // 野兽攻击：无论何种伤害类型都先过命中，故始终显示攻击板块
          const needsAtk = isCreatureAttack || ((mType !== "counter") && ["waigong", "neigong"].includes(dType));
          const atkSection = root.querySelector('[data-section="attack"]');
          setVisible(atkSection, needsAtk, "block");

          // 3. 暴击板块（野兽攻击永不暴击，强制隐藏）
          const critSection = root.querySelector('[data-section="crit"]');
          setVisible(critSection, (mType !== "counter") && !isCreatureAttack, "flex");
        };

        // 绑定监听
        root.querySelector('[name="overrideMoveType"]').addEventListener("change", refreshUI);
        root.querySelector('[name="overrideDamageType"]').addEventListener("change", refreshUI);

        const castActionSelect = root.querySelector('[name="castAction"]');
        if (castActionSelect && !isCreatureAttack) {
          let prevAction = castActionSelect.value;
          castActionSelect.addEventListener("change", () => {
            const nextAction = castActionSelect.value;
            const canCritInput = root.querySelector('[name="canCrit"]');
            if (canCritInput) {
              if (nextAction === "reaction" && prevAction !== "reaction") {
                canCritInput.checked = false;
              } else if (prevAction === "reaction" && nextAction !== "reaction") {
                canCritInput.checked = true;
              }
            }
            prevAction = nextAction;
          });
        }

        // 初始化一次 UI 状态
        refreshUI();

        // 按钮点击监听 (计数器)
        root.addEventListener("click", (e) => {
          const btn = e.target.closest("button[data-action]");
          if (!btn) return;
          e.preventDefault();

          const action = btn.dataset.action;
          const targetName = btn.dataset.target;
          const input = root.querySelector(`input[name="${targetName}"]`);

          if (input) {
            let val = parseInt(input.value) || 0;
            if (action === "increase") val++;
            else if (action === "decrease") val--;
            input.value = val;
          }
        });
      },

      buttons: [{
        action: "ok",
        label: options.initialConfig ? game.i18n.localize("XJZL.TargetSelection.SaveAndAim") : "攻击",
        icon: "fas fa-check",
        default: true,
        callback: (event, button) => {
          const root = document.getElementById(formId);
          if (!root) return {};

          const getVal = (name) => {
            const el = root.querySelector(`[name="${name}"]`);
            if (!el) return 0;
            if (el.type === "checkbox") return el.checked;
            return el.value;
          };

          return {
            // 从 HBS 的新字段 overrideDamageType 获取值，并赋给 damageType
            damageType: getVal("overrideDamageType"),
            castAction: isCreatureAttack ? null : isOpportunity ? initialCastAction : getVal("castAction"),

            bonusAttack: parseInt(getVal("bonusAttack")) || 0,
            bonusDamage: parseInt(getVal("bonusDamage")) || 0,
            manualAttackLevel: parseInt(getVal("manualAttackLevel")) || 0,
            canCrit: getVal("canCrit") !== false,
            manualCritMod: parseInt(getVal("manualCritMod")) || 0, //手动暴击阈值

            // 如果普攻也能临时变更为虚招，可以在这里获取 overrideMoveType
            // 但目前的 rollBasicAttack 逻辑只处理 basic，这里仅作兼容
            isFeint: getVal("overrideMoveType") === "feint",
            alwaysHit: getVal("alwaysHit") === true // 必定命中
          };
        }
      }],
      rejectClose: false,
      close: () => null
    });
  }

  /**
   * [内部] 计算普攻伤害
   * 公式：武器伤害 + 武器等级加成 + 属性加成(无) + 通用/类型加成
   * 增加 moraleSpent 参数
   */
  _calculateBasicAttackDamage(virtualMove, baseDamage, config, mode, moraleSpent = 0, virtualItem = null) {
    const sys = this.system;
    const isOpportunity = mode === "opportunity";
    // 1. 武器基础伤害
    const weaponDmg = baseDamage;

    // 2. 武器等级加成 (Weapon Ranks)
    // 从 prepareDerivedData 里的 weaponRanks 中获取
    // 普攻完整享受该武器类型的等级加成
    let rankBonus = 0;
    if (virtualMove.weaponType && sys.combat?.weaponRanks) {
      const rankObj = sys.combat.weaponRanks[virtualMove.weaponType];
      if (rankObj) {
        const rank = rankObj.total || 0;
        // 伤害加成公式 (同 Actor 里的逻辑)
        if (rank <= 4) rankBonus = rank * 1;
        else if (rank <= 8) rankBonus = rank * 2;
        else rankBonus = rank * 3;
      }
    }

    // 3. 固定增伤 (Flat Bonuses)
    let cxBonus = 0;
    const wType = virtualMove.weaponType;
    let flatBonus = 0;
    if (sys.combat?.damages) {
      flatBonus += (sys.combat.damages.global?.total || 0); // 全局加成
      flatBonus += (sys.combat.damages.normal?.total || 0); // 专门针对普攻的加成
      // 只有当拿着兵器时才生效
      if (wType && wType !== 'none') {
        flatBonus += (sys.combat.damages.weapon?.total || 0); // 武器类伤害加成
      }
      // 特定武器类型伤害 (Specific Weapon Type Bonus)
      if (wType && sys.combat.damages.weaponTypes) {
        flatBonus += (sys.combat.damages.weaponTypes[wType]?.total || 0);
      }
      if (isOpportunity) {
        flatBonus += (sys.combat.damages.skill?.total || 0); //趁虚而入还能享受到招式伤害加成
        // 使用传入的已消耗士气，而不是读取 system
        flatBonus += moraleSpent;
        //处理趁虚而入的升级伤害加成
        // 查找身上是否有趁虚而入招式以获取升级加成
        for (const w of this.itemTypes.wuxue) {
          // 趁虚而入是散手，直接跳过普通武学、轻功等
          if (w.system.category !== "sanshou") continue;
          const cxMove = w.system.moves?.find(m => m.name === "趁虚而入");
          if (cxMove) {
            const lvl = Math.max(1, cxMove.computedLevel || 1);
            if (lvl > 1) {
              cxBonus = (lvl - 1) * 5;
              flatBonus += cxBonus;
            }
            break;
          }
        }
      }
      //新增了内功伤害和外功伤害的加成
      if (virtualMove.damageType && virtualMove.damageType === "neigong") {
        flatBonus += (sys.combat.damages.neigong?.total || 0);
      }
      if (virtualMove.damageType && virtualMove.damageType === "waigong") {
        flatBonus += (sys.combat.damages.waigong?.total || 0);
      }
      //应该是没有其他的伤害加成了
    }

    // 4. 计算前脚本干预 (CALC Trigger)
    let preScriptDmg = Math.floor(weaponDmg + rankBonus + flatBonus);

    // 运行 CALC 脚本 (允许内功/Buff 修改普攻面板)
    // 构造 context
    const calcOutput = {
      damage: preScriptDmg,
      feint: 0,
      bonusDesc: [],
      feintBonusDesc: [] // 让参数与招式保持一致
    };

    // 注入 item 到上下文
    const calcContext = {
      move: virtualMove,
      item: virtualItem,
      baseData: { base: weaponDmg, rank: rankBonus, weapon: weaponDmg, isWeaponMatch: true },
      output: calcOutput
    };

    // 同步执行
    this.runScripts(SCRIPT_TRIGGERS.CALC, calcContext, virtualMove);

    // 5. 应用手动修正
    let finalDamage = Math.floor(calcOutput.damage + config.bonusDamage);

    // 6. 生成 Breakdown
    let breakdownText = `武器基础: ${weaponDmg}\n`;
    breakdownText += `+ 武器等级: ${rankBonus}\n`;
    breakdownText += `+ 其他增伤: ${flatBonus}`;
    if (isOpportunity) {
      breakdownText += ` (含招式加成)`; // 提示文本
      if (cxBonus > 0) {
        breakdownText += `\n+ 趁虚而入升级加成: ${cxBonus}`;
      }
    }

    const scriptBonus = Math.floor(calcOutput.damage) - preScriptDmg;
    if (config.bonusDamage !== 0) {
      breakdownText += `\n+ 手动修正: ${config.bonusDamage}`;
    }
    if (isOpportunity && moraleSpent > 0) {
      breakdownText += ` (含士气 ${moraleSpent})`;
    }

    const hasScriptChange = scriptBonus !== 0;
    const hasScriptDesc = calcOutput.bonusDesc && calcOutput.bonusDesc.length > 0;

    if (hasScriptChange || hasScriptDesc) {
      const sign = scriptBonus > 0 ? "\n+" : "";
      // 显示总的数值变化
      breakdownText += `${sign} 特效修正: ${scriptBonus}`;

      // 如果有详细描述，遍历显示
      if (hasScriptDesc) {
        breakdownText += `\n`; // 换行开始列出详情
        calcOutput.bonusDesc.forEach(desc => {
          // 使用缩进符号 (└) 让层级更清晰
          breakdownText += `   └ ${desc}\n`;
        });
      } else {
        // 如果没有描述但有数值变化，保留原来的通用提示
        breakdownText += ` (计算/被动特效)\n`;
      }
    }

    return {
      damage: finalDamage,
      feint: 0,// 普攻无虚招值
      breakdown: breakdownText,
      feintBreakdown: "",
      neigongBonus: "", // 普攻通常不享受内功系数加成
      cost: { mp: 0, rage: 0, hp: 0 },
      isWeaponMatch: true
    };
  }

  /* -------------------------------------------- */
  /*  架招管理 (Stance Management)                */
  /* -------------------------------------------- */

  /**
   * 清理架招绑定特效（flags.xjzl-system.tiedToStance）
   * 供 stopStance 与开启新架招（切换架招）时调用，保证"持续至架招解除"的效果跟随架招生命周期。
   * @param {string|null} [excludeOrigin=null] - 豁免清理的 origin。
   *   切换架招时传入当前武学物品的 uuid：本次出招的 attack 脚本可能刚创建了新的绑定特效，
   *   重复添加时会由 addEffect 按 slug 复用刷新，不能在这里被清掉。
   * @returns {Promise<void>}
   */
  async clearStanceTiedEffects(excludeOrigin = null) {
    if (this.type === "container") return; //容器直接返回

    const effectIds = this.effects
      .filter(e => e.getFlag("xjzl-system", "tiedToStance") && (!excludeOrigin || e.origin !== excludeOrigin))
      .map(e => e.id);

    if (effectIds.length > 0) {
      await this.deleteEmbeddedDocuments("ActiveEffect", effectIds);
    }
  }

  /**
   * 主动解除当前架招
   * 1. 重置 martial 状态
   * 2. 移除源自该架招的临时特效 (如果有)
   * 3. 视觉反馈
   */
  async stopStance() {
    if (this.type === "container") return; //容器直接返回

    // ==========================================
    // 如果没权限，打包发给 GM 执行
    // ==========================================
    if (!this.isOwner) {
      return await xjzlSocket.executeAsGM("stopStance", this.uuid);
    }

    // 1. 检查当前是否有架招
    const martial = this.system.martial;
    if (!martial.stanceActive) return;

    // 2. 准备更新数据
    const updates = {
      "system.martial.stanceActive": false,
      "system.martial.stance": "",       // 清空招式ID
      "system.martial.stanceItemId": ""  // 清空物品ID
    };

    // 3. 执行更新
    await this.update(updates);

    // 4. 清理绑定特效 (只清理标记了 tiedToStance 标签的AE)
    await this.clearStanceTiedEffects();

    // 解除架招时同步销毁其光环；关招、被破和濒死均走此入口。
    await AuraManager.dismissBySource({sourceActorUuid: this.uuid, lifecycle: "stance"});

    // 5. 视觉反馈
    this.showFloatyText("解除架招", {
      direction: 1,
      fontSize: 28,
      fill: "#cccccc"
    });

    // 可选：发送一条聊天提示
    /*
    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<div style="font-size:0.8em; color:#555;">已解除架招姿态。</div>`
    });
    */
  }

  /**
   * 切换招式的“常用”状态 (Pin/Unpin)
   * 操作 flags.xjzl-system.pinnedMoves
   * @param {String} itemId - 武学物品 ID
   * @param {String} moveId - 招式 ID
   */
  async togglePinnedMove(itemId, moveId) {
    // 1. 获取当前列表 (Set 自动去重)
    const currentList = this.getFlag("xjzl-system", "pinnedMoves") || [];
    const targetRef = `${itemId}.${moveId}`;
    const newSet = new Set(currentList);

    // 2. 切换状态
    if (newSet.has(targetRef)) {
      newSet.delete(targetRef);
      // ui.notifications.info("已取消常用招式"); // 可选反馈
    } else {
      newSet.add(targetRef);
      // ui.notifications.info("已设为常用招式");
    }

    // 3. 保存
    await this.setFlag("xjzl-system", "pinnedMoves", Array.from(newSet));
  }

  /**
   * 手动修改修为池 (带审计日志) - [修正版]
   * @param {String} poolKey - 目标池 (general, neigong, wuxue, arts)
   * @param {Number} amount - 变动数值
   * @param {Object} details - 日志详情 { title, reason, gameDate }
   */
  async manualModifyXP(poolKey, amount, { title, reason, gameDate } = {}) {
    if (this.type === "container") return; //容器直接返回
    const system = this.system;

    // 1. 验证目标池
    if (!["general", "neigong", "wuxue", "arts"].includes(poolKey)) {
      ui.notifications.error(`无效的修为池类型: ${poolKey}`);
      return;
    }

    // 2. 计算新余额
    const currentBalance = system.cultivation[poolKey] || 0;
    const newBalance = currentBalance + amount;

    if (newBalance < 0) {
      ui.notifications.warn(`操作失败：${poolKey} 余额不足 (当前: ${currentBalance})`);
      return;
    }


    // 3. 构建历史日志 (History Object)
    const historyEntry = {
      id: foundry.utils.randomID(),
      realTime: Date.now(), // 现实时间永远记录，作为技术底层的排序依据

      // 玩家手动输入的游戏时间，留空则前端显示时通常会回退显示现实时间
      gameDate: gameDate || "",

      type: "resource",
      // 固定为 1 (正常显示)，因为手动调整通常都是值得记录的大事
      importance: 1,

      // 优先使用玩家输入的标题
      title: title || "修为调整",

      delta: (amount > 0 ? "+" : "") + amount,
      balance: `${poolKey}: ${newBalance}`,
      reason: reason || "手动调整",
      refId: this.uuid
    };

    // 4. 执行更新
    const updateData = {
      [`system.cultivation.${poolKey}`]: newBalance,
      "system.history": [historyEntry, ...system.history]
    };

    await this.update(updateData);
    ui.notifications.info(`修为已更新: ${poolKey} ${amount > 0 ? '+' : ''}${amount}`);
  }

  /**
   * 执行小憩 (Short Rest)
   */
  async shortRest() {
    if (this.type === "container") return; // 容器不能休息
    const res = this.system.resources;

    // 1. 检查次数
    if (res.rest.value <= 0) {
      ui.notifications.warn("今日小憩次数已用尽，请进行休整。");
      return;
    }

    // 先计算好数值，防止模板里出现 undefined
    const newRestValue = res.rest.value - 1;
    const maxRestValue = res.rest.max;

    // 2. 准备更新数据
    const updates = {
      "system.resources.mp.value": res.mp.max,      // 回满内力
      "system.resources.rage.value": 0,             // 清空怒气
      "system.resources.huti": 0,                   // 清空护体
      "system.resources.rest.value": newRestValue   // 扣除次数
    };

    // 3. 执行更新
    await this.changeResources(updates, { cause: "shortRest" });

    // 4. 发送聊天卡片
    const content = `
      <div class="xjzl-chat-card item-card">
        
        <header class="card-header" style="border-left: 4px solid var(--c-cinnabar);">
            <img src="${this.img}" style="border:none;" />
            <div>
                <h3 style="color: var(--c-cinnabar);">小憩 </h3>
                <div style="font-size: 0.8em; color: #555;">
                    <span style="background: #555; color: #fff; padding: 0 4px; border-radius: 2px;">休息</span>
                    耗时：半个时辰 (1小时)
                </div>
            </div>
        </header>

        <div class="card-content-wrapper">
            <div class="card-description" style="font-style: italic; color: #666; margin-bottom: 8px;">
                你聚精会神，搬运内功，顿觉神清气爽。
            </div>

            <div class="card-tags" style="margin-bottom: 5px;">
                <span style="background: rgba(0,0,0,0.05); border: 1px solid rgba(0,0,0,0.1);">
                    <strong>内力:</strong> 已回满
                </span>
                <span style="background: rgba(0,0,0,0.05); border: 1px solid rgba(0,0,0,0.1);">
                    <strong>怒气:</strong> 清零
                </span>
            </div>

            <div style="margin: 5px 0; padding: 4px; background: #fdf6e3; border: 1px solid #d6d6d6; border-radius: 3px; font-size: 0.9em; text-align: center;">
                 剩余次数: <b>${newRestValue}</b> / ${maxRestValue}
            </div>

            <div style="margin-top: 8px; border-top: 1px dashed #ccc; padding-top: 5px; font-size: 0.85em; color: #2c3e50;">
                <div style="margin-bottom: 3px;">
                    <i class="fas fa-exclamation-circle"></i> <b>可选行动:</b>
                </div>
                <ul style="margin: 0; padding-left: 20px; color: #555;">
                    <li>进行一次 <strong>[疗伤]</strong> 检定以回复气血。</li>
                    <li>尝试一次 <strong>[打通经脉]</strong>。</li>
                </ul>
            </div>
        </div>
      </div>
    `;

    ChatMessage.create({
      author: game.user.id,
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: content,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }

  /**
   * 执行休整 (Long Rest)
   */
  async longRest() {
    if (this.type === "container") return; //容器直接返回
    const res = this.system.resources;

    // 1. 准备更新数据
    const updates = {
      "system.resources.hp.value": res.hp.max,    // 回满气血
      "system.resources.mp.value": res.mp.max,    // 回满内力
      "system.resources.rage.value": 0,           // 清空怒气
      "system.resources.huti": 0,                 // 清空护体
      "system.resources.rest.value": res.rest.max // 重置小憩次数
    };

    // 2. 执行更新
    await this.changeResources(updates, { cause: "longRest" });

    // 3. 发送聊天卡片 (蓝色主题，区分于小憩)
    const content = `
      <div class="xjzl-chat-card item-card">
        
        <header class="card-header" style="border-left: 4px solid #2a506f;">
            <img src="${this.img}" style="border:none;" />
            <div>
                <h3 style="color: #2a506f;">休整</h3>
                <div style="font-size: 0.8em; color: #555;">
                    <span style="background: #2a506f; color: #fff; padding: 0 4px; border-radius: 2px;">睡眠</span>
                    耗时：四个时辰 (8小时)
                </div>
            </div>
        </header>

        <div class="card-content-wrapper">
            <div class="card-description" style="font-style: italic; color: #666; margin-bottom: 8px;">
                经过长时间的休息、进食与练功，你的状态已恢复巅峰。
            </div>

            <div class="card-tags" style="margin-bottom: 5px;">
                <span style="background: rgba(42, 80, 111, 0.1); border: 1px solid rgba(42, 80, 111, 0.2);">
                    <strong>气血/内力:</strong> 回满
                </span>
                <span style="background: rgba(42, 80, 111, 0.1); border: 1px solid rgba(42, 80, 111, 0.2);">
                    <strong>小憩次数:</strong> 重置
                </span>
            </div>

            <div style="margin-top: 8px; border-top: 1px dashed #aaa; padding-top: 5px; font-size: 0.85em; color: #2c3e50;">
                <div style="margin-bottom: 3px;">
                    <i class="fas fa-book-reader"></i> <b>休整期活动:</b>
                </div>
                <ul style="margin: 0; padding-left: 20px; color: #555;">
                    <li>打开界面 <strong>[分配修为]</strong> 提升武学。</li>
                    <li><strong>[研读]</strong> 技艺书籍。</li>
                    <li>尝试 <strong>[打通经脉]</strong>。</li>
                </ul>
            </div>
        </div>
      </div>
    `;

    ChatMessage.create({
      author: game.user.id,
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: content,
      style: CONST.CHAT_MESSAGE_STYLES.OTHER
    });
  }

  /**
   * 执行经脉操作 (Invest/Refund Jingmai)
   */

  /**
   * 增加突破经脉次数
   * @param {string} key - 经脉名
   */
  async investJingmai(key) {

    if (this.type === "container") return { applied: 0, cost: 0 }; //容器直接返回

    // 检查经脉是否是十二正经
    if (!CONFIG.XJZL.acupoints[key]) {
      ui?.notifications?.warn?.(`${key}不存在或无法突破，请选择十二正经之一`);
      return { applied: 0, cost: 0 };
    }

    const jingmaiPath = `system.jingmai.standard.${key}`;
    const attemptsPath = `system.jingmai.attempts.${key}`;

    const isOpened = !!foundry.utils.getProperty(this, jingmaiPath);
    const currentAttempts = Number(foundry.utils.getProperty(this, attemptsPath)) || 0;
    const actorGeneral = Number(this.system?.cultivation?.general) || 0;

    // 检查通用修为是否足够或者经脉是否已打通
    // 仅仅只是记录修为消耗用的，感觉没必要限制
    // if (isOpened) {
    //   ui?.notifications?.warn?.("此经脉已打通，不可再突破。");
    //   return { applied: 0, cost: 0 };
    // }

    if (actorGeneral < JINGMAI_ATTEMPT_COST) {
      ui?.notifications?.warn?.("通用修为不足。");
      return { applied: 0, cost: 0 };
    }

    // 执行更新
    await this.update({
      [attemptsPath]: currentAttempts + 1,
      "system.cultivation.general": actorGeneral - JINGMAI_ATTEMPT_COST,
    });

    console.log(`使用500修为尝试突破经脉: ${key}。`);

    return { applied: 1, cost: JINGMAI_ATTEMPT_COST };
  }

  /**
   * 减少突破经脉次数
   * @param {string} key - 经脉名
   */
  async refundJingmai(key) {
    if (this.type === "container") return { applied: 0, refund: 0 }; //容器直接返回
    // 检查经脉是否是十二正经
    if (!CONFIG.XJZL.acupoints[key]) {
      ui?.notifications?.warn?.(`${key}不存在或无法突破，请选择十二正经之一`);
      return { applied: 0, refund: 0 };
    }

    const jingmaiPath = `system.jingmai.standard.${key}`;
    const attemptsPath = `system.jingmai.attempts.${key}`;

    const isOpened = !!foundry.utils.getProperty(this, jingmaiPath);
    const currentAttempts = Number(foundry.utils.getProperty(this, attemptsPath)) || 0;
    const actorGeneral = Number(this.system?.cultivation?.general) || 0;

    // 扣除时还需检查是否为0
    if (currentAttempts <= 0) {
      ui?.notifications?.warn?.(`此经脉没有尝试过突破，无法退还。`);
      return { applied: 0, refund: 0 }
    }

    // 检查经脉是否已打通
    // 仅仅只是记录修为消耗用的，感觉没必要限制
    // if (isOpened) {
    //   ui?.notifications?.warn?.("此经脉已打通，请取消后再修改。");
    //   return { applied: 0, cost: 0 };
    // }

    // 执行更新
    await this.update({
      [attemptsPath]: currentAttempts - 1,
      "system.cultivation.general": actorGeneral + JINGMAI_ATTEMPT_COST,
    });

    console.log(`返还突破 ${key}使用的500修为。`);

    return { applied: 1, refund: JINGMAI_ATTEMPT_COST };
  }


  // ================= 权限辅助 =================

  /**
   * 获取 Actor 的第一个 owner 用户 ID
   * 优先读取 Token 的 ownership（处理 unlinked token 的独立 ownership），
   * 其次读取 Actor 的 ownership。
   * 优先返回玩家（非 GM），如果没有玩家 owner 才返回 GM。
   * @returns {string|null} owner userId，如果没有则返回 null
   */
  getFirstOwnerId() {
    // 优先读取 Token 的 ownership
    let ownership = null;
    if (this.isToken && this.token && this.token.actorLink === false && this.token.ownership) {
      ownership = this.token.ownership;
    } else if (this.ownership) {
      ownership = this.ownership;
    }

    if (!ownership) return null;

    // 一遍遍历：优先返回在线玩家，记录第一个 GM 作为兜底
    let firstGmOwnerId = null;
    for (const [userId, level] of Object.entries(ownership)) {
      if (userId === 'default') continue;
      if (level >= CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER) {
        const user = game.users.get(userId);
        if (!user) continue;

        // 如果是在线玩家，立即返回（优先级最高）
        if (!user.isGM && user.active) {
          return userId;
        }

        // 如果是 GM，记录第一个（作为兜底）
        if (user.isGM && !firstGmOwnerId) {
          firstGmOwnerId = userId;
        }
      }
    }

    // 如果没有在线玩家 owner，返回第一个 GM owner（让 GM 兜底执行）
    return firstGmOwnerId;
  }

  // ======= 添加代理工厂方法 =======
  /**
   * 为本次 runScripts 创建局部 Document Proxy，并替换 sandbox / args 中的非 owner 文档别名。
   * 不修改原始 Document 实例；返回恢复函数，runScripts 结束后还原上下文中的原文档引用。
   * @returns {Function} 恢复上下文文档引用的函数
   */
  _proxifySandbox(sandbox) {
    const host = this;
    const proxies = new WeakMap();
    const restorations = [];

    const getProxy = (doc) => {
      let proxy = proxies.get(doc);
      if (!proxy) {
        // 权限委托方法的异步实现体；对外暴露的必须是同步入口：先做写入防护检查再调用，
        // 否则同步脚本中的违规会在 async 包装内变成 rejected Promise，脚本无法被同步中断。
        const delegated = {
          update: async (data, context) => {
            const operation = { ...(context || {}) };
            operation.xjzlResourceContext = serializeResourceContext(inheritScriptResourceContext(
              host,
              inheritResourceChain(operation.xjzlResourceContext, host._resourceEventContext)
            ));
            return unwrapResourceSocketResult(await xjzlSocket.executeAsGM("updateDocument", doc.uuid, data, operation));
          },
          changeResources: async (data, context) => {
            const resourceContext = inheritScriptResourceContext(
              host,
              inheritResourceChain(context, host._resourceEventContext)
            );
            return unwrapResourceSocketResult(await xjzlSocket.executeAsGM(
              "changeResources",
              doc.uuid,
              data,
              serializeResourceContext(resourceContext)
            ));
          },
          createEmbeddedDocuments: async (type, data, context) => xjzlSocket.executeAsGM("createEmbedded", doc.uuid, type, data, context),
          deleteEmbeddedDocuments: async (type, ids, context) => xjzlSocket.executeAsGM("deleteEmbedded", doc.uuid, type, ids, context)
        };
        proxy = new Proxy(doc, {
          get(target, prop) {
            // 权限委托方法：同步入口先阻断同步脚本违规，再走 GM socket 并携带当前脚本宿主与资源链。
            if (prop === "update") {
              return (data, context) => {
                assertNoSyncScriptWrite("Actor.update（权限代理）", { document: target.name });
                return delegated.update(data, context);
              };
            }
            if (prop === "changeResources" && typeof target.changeResources === "function") {
              return (data, context) => {
                assertNoSyncScriptWrite("Actor.changeResources（权限代理）", { document: target.name });
                return delegated.changeResources(data, context);
              };
            }
            if (prop === "createEmbeddedDocuments") {
              return (type, data, context) => {
                assertNoSyncScriptWrite(`Actor.createEmbeddedDocuments(${type})（权限代理）`, { document: target.name });
                return delegated.createEmbeddedDocuments(type, data, context);
              };
            }
            if (prop === "deleteEmbeddedDocuments") {
              return (type, ids, context) => {
                assertNoSyncScriptWrite(`Actor.deleteEmbeddedDocuments(${type})（权限代理）`, { document: target.name });
                return delegated.deleteEmbeddedDocuments(type, ids, context);
              };
            }
            // 其他属性和方法转发到原文档，方法绑定到 target，避免 Proxy this 破坏私有字段。
            // updateEmbeddedDocuments 无对应委托通道，经 fall-through 调用真实方法，
            // 其类级防护覆写同样会在同步脚本中同步抛错。
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
        });
        proxies.set(doc, proxy);
      }
      return proxy;
    };

    const replaceDocuments = (obj) => {
      if (!obj || typeof obj !== "object") return;
      for (const [key, value] of Object.entries(obj)) {
        if (value instanceof foundry.abstract.Document && !value.isOwner) {
          const proxy = getProxy(value);
          restorations.push(() => { obj[key] = value; });
          obj[key] = proxy;
        }
      }
    };

    replaceDocuments(sandbox);
    replaceDocuments(sandbox.args);
    // targets 是目标 Actor 数组而非文档属性，上面的替换不会进入数组元素；不补做一次，
    // 脚本从 targets 中取出与 args.target 相同的角色再 update() 就会绕过代理而权限不足。
    // 仅替换直接元素并原位写回（不复制、不重建数组），恢复函数负责还原元素；
    // sandbox.targets 与 args.targets 在 _createScriptSandbox 中共用同一数组，处理一次即覆盖两处。
    if (Array.isArray(sandbox.args?.targets)) {
      replaceDocuments(sandbox.args.targets);
    }

    return () => {
      for (const restore of restorations.reverse()) restore();
    };
  }

  /**
   * 广播飘字效果 (Socket版)
   * 自动通过 Socket 通知所有客户端渲染。
   * @param {string} content - 显示的文本
   * @param {Object} [style] - 样式配置 (可覆盖默认值)
   * @param {number} [style.fontSize=32] - 字号
   * @param {string} [style.fill="#ffffff"] - 填充颜色
   * @param {string} [style.stroke="#000000"] - 描边颜色
   * @param {number} [style.strokeThickness=4] - 描边宽度
   * @param {number} [style.jitter=0.25] - 抖动幅度
   * @param {number} [style.anchor] - 锚点
   * @param {number} [style.direction] - 飘动方向
   * @param {string|null} [targetTokenUuid] - 指定的 TokenDocument UUID；缺省时由接收端通过 Actor 定位
   * @param {boolean} [linkedOnly=false] - Actor 回退定位时仅从关联 Token 中选择
   */
  async showFloatyText(content, style = {}, targetTokenUuid = null, linkedOnly = false) {
    // 1. 定义系统默认样式
    const defaults = {
      anchor: CONST.TEXT_ANCHOR_POINTS.CENTER,
      direction: CONST.TEXT_ANCHOR_POINTS.TOP,
      jitter: 0.25,
      stroke: "#000000",
      strokeThickness: 4,
      fontSize: 32,
      fill: "#ffffff" // 默认白色
    };

    // 2. 合并样式：传入的 style 会覆盖 defaults
    const finalStyle = { ...defaults, ...style };

    // 3. 调用 Socket 广播
    if (xjzlSocket) {
      await xjzlSocket.executeForEveryone("showScrollingText", targetTokenUuid || this.uuid, content, finalStyle, linkedOnly);
    } else {
      console.warn("XJZL | Socket 未初始化，无法飘字");
    }
  }
}
