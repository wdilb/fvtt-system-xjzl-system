/**
 * 战斗流转三时机（combatStart/turnStart/turnEnd）的活动 GM 本地执行。
 *
 * 第三步起系统战斗流转不再把脚本整批路由给 owner 客户端：活动 GM 在本地
 * 等待全部脚本（含 ask 问答）完成后，updateCombat 队列才继续战局后续阶段。
 * round/turn 是事件数值快照，由调用方在进入队列与任何 await 之前捕获；
 * 脚本内的活文档 round/turn 可能已变化，一律读取注入的快照值。
 */

import { SCRIPT_TRIGGERS } from "../data/common.mjs";
import { CounterManager } from "../managers/counter-manager.mjs";

/** 三时机的 processRegen 时机映射；combatStart 无自动回复阶段。 */
const REGEN_TIMING_BY_TRIGGER = Object.freeze({
  [SCRIPT_TRIGGERS.TURN_START]: "TurnStart",
  [SCRIPT_TRIGGERS.TURN_END]: "TurnEnd"
});

const COMBAT_START_RESET_FLAG = "combatStartResetActors";

/**
 * 记录每场进行中战斗的 combatStart 计数器重置 Promise（WeakMap 随战斗回收，不泄漏）。
 * - 同一角色的两个链接 Token 并发入战时共享同一个 Promise，避免后一个脚本读到重置前的旧值；
 * - 成功后同步持久化到 Combat flag，供 GM 刷新或活动 GM 接管后继续去重；
 * - 同一战斗回退到第 0 轮或重新开战（0 → 1）时由 clearCombatStartResetState 清空。
 */
const combatStartResetPromises = new WeakMap();
const combatResetFlagQueues = new WeakMap();
const combatClearedResetIds = new WeakMap();
const combatResetEpochs = new WeakMap();

/** 当前开战序号，用于识别回退重开前排队的旧事件。 */
export function getCombatResetEpoch(combat) {
  return combatResetEpochs.get(combat) ?? 0;
}

function getCombatStartResetMap(combat) {
  let map = combatStartResetPromises.get(combat);
  if (!map) {
    map = new Map();
    combatStartResetPromises.set(combat, map);
  }
  return map;
}

function readPersistedCombatStartResetActors(combat) {
  const raw = combat?.getFlag?.("xjzl-system", COMBAT_START_RESET_FLAG);
  return Array.isArray(raw) ? raw : [];
}

function queueCombatResetFlagWrite(combat, task) {
  if (!combat || typeof combat.setFlag !== "function") return Promise.resolve();
  const prev = combatResetFlagQueues.get(combat) || Promise.resolve();
  const next = prev.catch(err => console.error("XJZL | 上次战斗标记写入失败:", err)).then(task);
  let queued;
  queued = next.finally(() => {
    if (combatResetFlagQueues.get(combat) === queued) combatResetFlagQueues.delete(combat);
  });
  combatResetFlagQueues.set(combat, queued);
  return queued;
}

function persistCombatStartResetActors(combat, newlyResetUuids, epoch) {
  if (!newlyResetUuids.length || !combat || typeof combat.setFlag !== "function") return Promise.resolve();
  return queueCombatResetFlagWrite(combat, async () => {
    // 若旧开战写入排队期间已回退或重新开战（epoch 递增），丢弃过期写入。
    if (!isCombatEventLive(combat) || getCombatResetEpoch(combat) !== epoch) return;
    const merged = new Set(readPersistedCombatStartResetActors(combat));
    let changed = false;
    for (const uuid of newlyResetUuids) {
      if (!merged.has(uuid)) {
        merged.add(uuid);
        changed = true;
      }
    }
    if (!changed) return;
    try {
      await combat.setFlag("xjzl-system", COMBAT_START_RESET_FLAG, [...merged]);
    } catch (err) {
      console.warn("XJZL | 保存战斗进战重置去重标记失败:", err);
    }
  });
}

/**
 * 清空指定战斗的进战计数器重置去重状态（内存与持久化 flag 同步重置）。
 * 必须在开放本次开战处理（如等待选择战局弹窗）之前同步调用。
 */
export function clearCombatStartResetState(combat, { clearPersisted = false } = {}) {
  if (!combat) return Promise.resolve();
  const nextEpoch = getCombatResetEpoch(combat) + 1;
  combatResetEpochs.set(combat, nextEpoch);
  combatStartResetPromises.delete(combat);
  if (!clearPersisted) return Promise.resolve();
  const existing = readPersistedCombatStartResetActors(combat);
  // 若已有 flag 写入仍在队列中，即使当前可读值为空也须排队清空，防止迟到的旧标记残留。
  if (!existing.length && !combatResetFlagQueues.has(combat)) return Promise.resolve();
  combatClearedResetIds.set(combat, true);
  return queueCombatResetFlagWrite(combat, async () => {
    try {
      await combat.setFlag("xjzl-system", COMBAT_START_RESET_FLAG, []);
    } catch (err) {
      console.warn("XJZL | 清空战斗进战重置去重标记失败:", err);
    } finally {
      if (getCombatResetEpoch(combat) === nextEpoch) {
        combatClearedResetIds.delete(combat);
      }
    }
  });
}

/**
 * 事件作用域判定：战斗仍是删除前的活文档，且仍处于进行中的状态（round > 0）。
 * 删除与回退到战前状态（round 回到 0）同样使已排队事件与绑定问询过期；
 * 生命周期执行、问询发起与消费答案共用本判断，避免各处语义漂移。
 * @param {Combat} combat - 事件对应的 Combat 文档
 * @returns {boolean} 事件作用域仍有效时为 true
 */
export function isCombatEventLive(combat) {
  return Boolean(combat?.id)
    && game.combats?.get(combat.id) === combat
    && (Number(combat.round) || 0) > 0;
}

/**
 * 以活动 GM 身份在本地等待执行一个流转阶段的全部脚本。
 * 单个宿主的普通脚本错误保持既有隔离语义（记录后继续其他宿主）；
 * 宿主删除等中止错误同样按既有语义被捕获，不跨宿主传播。
 * @param {object} params
 * @param {Combat} params.combat - 事件对应的 Combat 文档（活引用，供脚本操作）
 * @param {Combatant|Combatant[]} params.combatants - 本阶段的 Combatant；
 *   combatStart 传全部参战者，turnStart/turnEnd 传单个
 * @param {string} params.trigger - combatStart/turnStart/turnEnd
 * @param {number} params.round - 事件轮次快照（进队列前捕获）
 * @param {number|null} params.turn - 事件零基回合位置快照；无有效位置为 null
 * @param {boolean} [params.parallel=false] - combatStart 为 true：保持原有
 *   各 Combatant 并行进战的语义；回合脚本串行
 * @param {number|null} [params.expectedEpoch=null] - 事件入口捕获的开战序号；
 *   用于在异步等待（如战局弹窗、标记写入）后丢弃已过期的旧开战流程
 */
export async function runCombatLifecycleScripts({ combat, combatants, trigger, round, turn, parallel = false, expectedEpoch = null }) {
  const list = Array.isArray(combatants) ? combatants : [combatants];
  const regenTiming = REGEN_TIMING_BY_TRIGGER[trigger] ?? null;
  const isCombatStart = trigger === SCRIPT_TRIGGERS.COMBAT_START;
  const resetEpoch = expectedEpoch ?? getCombatResetEpoch(combat);
  const isEpochCurrent = () => getCombatResetEpoch(combat) === resetEpoch;
  const failedResetActors = new Set();
  const runOne = async combatant => {
    const actor = combatant?.actor;
    if (!actor) return;
    // 事件作用域复核：等待期间战斗被删除、回退或重新开战时，跳过该宿主及后续全部宿主。
    if (!isCombatEventLive(combat) || !isEpochCurrent()) return;
    // 上下文在排队与任何 await 之前捕获的快照值；args.combat 仍是活文档。
    const context = { combat, combatant, round, turn };
    try {
      if (regenTiming) {
        await actor.processRegen(regenTiming, combatant.token?.uuid ?? null);
        // 自动回复内部可能等待资源事件中的问询或死亡结算；期间事件作用域
        // 或本次参战者身份可能失效，不得继续扣资源、施加效果或弹窗。
        if (!isCombatEventLive(combat) || !isEpochCurrent() || combat.combatants.get(combatant.id) !== combatant) return;
      }
      // 计数器重置失败时仍保留原有自动回复，仅跳过依赖新计数值的本阶段流转脚本。
      if (actor.uuid && failedResetActors.has(actor.uuid)) return;
      await actor.runScripts(trigger, context);
    } catch (err) {
      console.error(`XJZL | [GM] ${trigger} 流转脚本执行错误 [${actor.name}]:`, err);
    }
  };
  if (!isCombatEventLive(combat) || !isEpochCurrent()) return;
  // 同阶段先按实际 Actor UUID 去重重置计数器，再执行自动回复与依赖新值的脚本。
  // combatStart 额外跨调用按「同一场战斗 + Actor UUID」共享重置 Promise，避免并发入战读到旧值或链接 Token 重复清零。
  if (isCombatStart || trigger === SCRIPT_TRIGGERS.TURN_START || trigger === SCRIPT_TRIGGERS.TURN_END) {
    const combatResetMap = isCombatStart ? getCombatStartResetMap(combat) : null;
    const persistedSet = combatResetMap && !combatClearedResetIds.get(combat)
      ? new Set(readPersistedCombatStartResetActors(combat))
      : null;
    const seenActorUuids = new Set();
    const resetTasks = [];
    const newlyResetUuids = [];
    const runReset = async (actor, onError = null) => {
      try {
        await CounterManager.resetByTiming(actor, trigger);
        return true;
      } catch (err) {
        onError?.();
        console.error(`XJZL | [GM] ${trigger} 计数器重置失败 [${actor.name}]:`, err);
        globalThis.ui?.notifications?.error?.(
          `角色「${actor.name}」在 ${trigger} 阶段计数器重置失败，已跳过该角色本阶段流转脚本（自动回复仍正常执行）。`
        );
        return false;
      }
    };
    for (const combatant of list) {
      const actor = combatant?.actor;
      if (!actor || actor.type === "container" || !actor.uuid) continue;
      if (seenActorUuids.has(actor.uuid)) continue;
      seenActorUuids.add(actor.uuid);
      if (combatResetMap) {
        // GM 刷新或接管后从 Combat 持久化 flag 恢复已完成进战重置的角色集合
        if (!combatResetMap.has(actor.uuid) && persistedSet?.has(actor.uuid)) continue;
        let task = combatResetMap.get(actor.uuid);
        if (!task) {
          let created;
          created = runReset(actor, () => {
            if (combatResetMap.get(actor.uuid) === created) combatResetMap.delete(actor.uuid);
          }).then(ok => {
            if (ok) newlyResetUuids.push(actor.uuid);
            return ok;
          });
          combatResetMap.set(actor.uuid, created);
          task = created;
        }
        resetTasks.push({ uuid: actor.uuid, task });
      } else {
        if (!isCombatEventLive(combat)) return;
        const ok = await runReset(actor);
        if (!ok) failedResetActors.add(actor.uuid);
      }
    }
    if (resetTasks.length > 0) {
      const results = await Promise.all(resetTasks.map(async entry => ({ uuid: entry.uuid, ok: await entry.task })));
      for (const { uuid, ok } of results) {
        if (!ok) failedResetActors.add(uuid);
      }
      if (combatResetMap && newlyResetUuids.length > 0 && isEpochCurrent()) {
        await persistCombatStartResetActors(combat, newlyResetUuids, resetEpoch);
      }
    }
    if (!isCombatEventLive(combat) || !isEpochCurrent()) return;
  }
  if (parallel) {
    await Promise.all(list.map(runOne));
    return;
  }
  for (const combatant of list) {
    await runOne(combatant);
  }
}

/**
 * 战斗删除时同步将已开打战斗（round > 0）的全部参战角色 combatEnd 重置压入各自权威队列。
 * 未开打（round <= 0）的预备战斗不触发重置，避免误清角色在另一场进行中战斗里的计数。
 * @param {Combat} combat 被删除的 Combat 文档
 * @param {string} userId 删除操作发起者 ID
 * @returns {Promise<void>|null} 同步入队后返回统一等待 Promise；无需重置时返回 null
 */
export function runCombatEndCounterResets(combat, userId) {
  clearCombatStartResetState(combat);
  if ((Number(combat?.round) || 0) <= 0) return null;
  const activeGM = globalThis.game?.users?.activeGM ?? null;
  if (!(activeGM ? activeGM.isSelf : globalThis.game?.user?.id === userId)) return null;
  const seenActors = new Set();
  const resetTasks = [];
  for (const combatant of combat.combatants ?? []) {
    const actor = combatant?.actor;
    if (!actor || actor.type === "container" || !actor.uuid || seenActors.has(actor.uuid)) continue;
    seenActors.add(actor.uuid);
    resetTasks.push(
      CounterManager.resetByTiming(actor, "combatEnd").catch(err => {
        console.error(`XJZL | 战斗结束重置计数器失败 [${actor.name}]:`, err);
      })
    );
  }
  return resetTasks.length > 0 ? Promise.all(resetTasks) : null;
}
