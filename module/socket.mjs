import { CombatStatsManager } from "./managers/combat-stats-manager.mjs";
import { EncounterManager } from "./managers/encounter-manager.mjs";
import { XJZLContainerTransactionManager } from "./managers/container-transaction-manager.mjs";
import { ScriptInteractionManager } from "./managers/script-interaction-manager.mjs";
import { wrapResourceSocketError, wrapResourceSocketResult } from "./utils/resource-commit-error.mjs";
import { installSocketClient, xjzlSocket } from "./socket-client.mjs";
import { executeCultivation } from "./utils/cultivation.mjs";
import { AuraLedger } from "./region/xjzl-aura-ledger.mjs";
import { renderHitEffect } from "./managers/combat-fx-manager.mjs";
import { renderActionEffect } from "./managers/action-fx-manager.mjs";
import { renderUltimateEffect } from "./managers/ultimate-fx-manager.mjs";
import { ArenaManager } from "./managers/arena-manager.mjs";
import { cancelArenaFx, queueArenaFx } from "./managers/arena-fx-manager.mjs";
import { CompendiumDrawManager } from "./managers/compendium-draw-manager.mjs";
import { invokeClientView } from "./utils/client-view-adapter.mjs";
import { _socketCounterOperation } from "./managers/counter-manager.mjs";

export { xjzlSocket };
let contestOutcomeExecutor = null;
let contestOutcomeCardRefresher = null;
let chatResolutionActivityChecker = null;

/** 注册由聊天卡管理器提供的对抗后果执行函数。 */
export function registerContestOutcomeExecutor(executor) {
    if (typeof executor !== "function") throw new TypeError("对抗后果执行器必须是函数。");
    contestOutcomeExecutor = executor;
}

/** 注册对抗结算状态写入后的聊天卡刷新函数。 */
export function registerContestOutcomeCardRefresher(refresher) {
    if (typeof refresher !== "function") throw new TypeError("对抗卡刷新器必须是函数。");
    contestOutcomeCardRefresher = refresher;
}

/** 注册本地聊天卡结算锁查询，供 GM 区分运行中的流程与刷新后遗留状态。 */
export function registerChatResolutionActivityChecker(checker) {
    if (typeof checker !== "function") throw new TypeError("结算活动查询器必须是函数。");
    chatResolutionActivityChecker = checker;
}

async function refreshContestOutcomeCard(message) {
    if (!contestOutcomeCardRefresher) return;
    try {
        await contestOutcomeCardRefresher(message);
    } catch (error) {
        console.error("XJZL | 刷新对抗结果卡失败:", error);
    }
}

// 仅供新增的原子数组更新入口使用；原有 socket 处理函数不共用这条队列，避免改变其时序。
const documentUpdateQueues = new Map();
const contestOutcomeQueues = new Map();

function queueContestOutcome(messageUuid, operation) {
    const previous = contestOutcomeQueues.get(messageUuid) || Promise.resolve();
    const current = previous.catch(error => {
        console.error(`XJZL | 对抗结算队列前序操作失败 [${messageUuid}]:`, error);
    }).then(operation);
    let queued;
    queued = current.finally(() => {
        if (contestOutcomeQueues.get(messageUuid) === queued) contestOutcomeQueues.delete(messageUuid);
    });
    contestOutcomeQueues.set(messageUuid, queued);
    return queued;
}

/** 活动 GM 只在本地队列已退出时允许核对遗留对抗。 */
export function isContestOutcomeRunning(messageUuid) {
    return contestOutcomeQueues.has(messageUuid);
}

/** 注册系统通信。专属处理器仍在接收端核对活动 GM，防止交接期间两端结算。 */
export function setupSocket() {
    const activeGMHandlers = new Set();
    installSocketClient(socketlib.registerSystem("xjzl-system"), activeGMHandlers);
    CompendiumDrawManager.registerSocket(xjzlSocket);
    const registerActiveGM = (name, handler) => {
        activeGMHandlers.add(name);
        activeGMHandlers.add(handler);
        xjzlSocket.register(name, handler);
    };

    // 注册所有需要 GM 权限的方法
    registerActiveGM("applyDamage", _socketApplyDamage);
    registerActiveGM("applyHealing", _socketApplyHealing);
    registerActiveGM("changeResources", _socketChangeResources);
    registerActiveGM("addEffect", _socketAddEffect);
    registerActiveGM("removeEffect", _socketRemoveEffect);
    registerActiveGM("cleanseImmuneEffects", _socketCleanseImmuneEffects);
    registerActiveGM("updateDocument", _socketUpdateDocument);
    registerActiveGM("updateDocumentAtomic", _socketUpdateDocumentAtomic);
    registerActiveGM("counterOperation", _socketCounterOperation);
    registerActiveGM("claimContestOutcome", _socketClaimContestOutcome);
    registerActiveGM("reviewContestOutcome", _socketReviewContestOutcome);
    xjzlSocket.register("isChatResolutionActive", _socketIsChatResolutionActive);
    registerActiveGM("createEmbedded", _socketCreateEmbedded);
    registerActiveGM("deleteEmbedded", _socketDeleteEmbedded);
    registerActiveGM("stopStance", _socketStopStance);
    // 非活动 GM 的 Region 事件经此委托活动 GM 结算。
    registerActiveGM("auraLedger", _socketAuraLedger);
    // 光环写入统一由活动 GM 处理，保留唯一性与账目清理。
    registerActiveGM("auraCreate", _socketAuraCreate);
    registerActiveGM("auraDismiss", _socketAuraDismiss);
    // 注册战斗动作计数器
    registerActiveGM("recordCombatStat", _socketRecordCombatStat);
    xjzlSocket.register("broadcastCombatStats", _socketBroadcastCombatStats);
    registerActiveGM("requestCombatStats", _socketRequestCombatStats);
    registerActiveGM("useEncounterSupport", _socketUseEncounterSupport);
    registerActiveGM("executeContainerTransaction", _socketExecuteContainerTransaction);
    registerActiveGM("cultivation", async function (request) {
        if (isNotActiveGM()) return null;
        try {
            return { ok: true, notices: await executeCultivation(request, this.socketdata.userId) };
        } catch (error) {
            console.error("XJZL | 修为结算失败", error);
            return { ok: false, error: error.message };
        }
    });
    xjzlSocket.register("containerNeedPrompt", _socketContainerNeedPrompt);
    xjzlSocket.register("containerConcedePrompt", _socketContainerConcedePrompt);
    xjzlSocket.register("containerNeedResult", _socketContainerNeedResult);
    // 脚本交互问答的纯 UI 关闭通知：只用于结束已终结请求的本地窗口。
    xjzlSocket.register("scriptInteractionCloseUI", ScriptInteractionManager.handleCloseNotification);
    // 演武擂台串行事务（仅活动 GM 执行，socketlib 自动覆盖发送者 ID）。
    registerActiveGM("arenaAction", _socketArenaAction);
    // 江湖万卷阁多人派发抽取事务（仅活动 GM 执行，身份取自 socketlib 上下文）。
    registerActiveGM("compendiumDrawDispatch", _socketCompendiumDrawDispatch);
    registerActiveGM("compendiumDrawOpen", _socketCompendiumDrawOpen);
    registerActiveGM("compendiumDrawClaim", _socketCompendiumDrawClaim);
    registerActiveGM("compendiumDrawRecall", _socketCompendiumDrawRecall);
    registerActiveGM("compendiumDrawDismiss", _socketCompendiumDrawDismiss);
    registerActiveGM("compendiumDrawSync", _socketCompendiumDrawSync);

    Hooks.on("xjzl.containerNeedTimeout", async request => {
        if (!game.user.isGM || !game.users.activeGM?.isSelf) return;
        try {
            const result = await XJZLContainerTransactionManager.executeAsGM({
                action: "needTimeout",
                containerUuid: request.containerUuid,
                needId: request.needId,
                operationId: foundry.utils.randomID()
            }, game.user.id);
            broadcastContainerTransactionData(result);
        } catch (err) {
            console.error("XJZL | 战利品需求超时结算失败:", { request, err });
        }
    });

    // === 视觉类 (所有人执行) ===
    // 注册飘字广播
    xjzlSocket.register("showScrollingText", _socketShowScrollingText);
    // 受击特效只在各客户端本地渲染，不参与权限结算。
    xjzlSocket.register("playHitEffect", _socketPlayHitEffect);
    xjzlSocket.register("playActionEffect", renderActionEffect);
    xjzlSocket.register("playUltimateEffect", renderUltimateEffect);
    xjzlSocket.register("arenaPlayFx", _socketArenaPlayFx);
    xjzlSocket.register("arenaCancelFx", _socketArenaCancelFx);
    xjzlSocket.register("compendiumDrawInvite", _socketCompendiumDrawInvite);
    xjzlSocket.register("compendiumDrawRevoke", _socketCompendiumDrawRevoke);
    xjzlSocket.register("compendiumDrawProgress", _socketCompendiumDrawProgress);
    xjzlSocket.register("compendiumDrawDismissed", _socketCompendiumDrawDismissed);

    // === 脚本执行路由 ===
    // 旧战斗流转路由入口：系统战斗流转已改为活动 GM 本地执行（combat-lifecycle），
    // 不再调用这两个注册名。仅作为外部调用边界保留，不承诺旧脚本兼容；
    // context 需自带 combat/combatant 等完整上下文，无上下文时脚本按缺省运行。
    xjzlSocket.register("runActorScript", _socketRunActorScript);
    xjzlSocket.register("runActorScriptWithRegen", _socketRunActorScriptWithRegen);

}

// ================= GM 侧执行函数 =================
// 定义一个检查函数：如果我不是负责干活的主 GM，我就不管
function isNotActiveGM() {
    // game.users.activeGM 会自动指向当前在线的唯一的、ID最小的 GM
    // 如果那个 GM 不是我自己 (.isSelf)，那我就返回 true (表示我不执行)
    return !game.users.activeGM?.isSelf;
}

/**
 * 将 socket 传输的资源上下文字段中的 UUID 还原为文档引用。
 * 先浅拷贝，避免修改 socketlib 传入的对象；UUID 解析失败时对应字段安全置为 null。
 */
async function deserializeResourceContext(context = {}) {
    const restored = { ...(context || {}) };
    const uuidToDoc = [
        ["itemUuid", "item"],
        ["sourceActorUuid", "sourceActor"],
        ["targetUuid", "target"],
        ["attackerUuid", "attacker"],
        ["healerUuid", "healer"]
    ];
    for (const [uuidKey, docKey] of uuidToDoc) {
        const uuid = restored[uuidKey];
        if (uuid) {
            const doc = await fromUuid(uuid);
            if (doc) restored[docKey] = doc;
            else if (restored[docKey] === undefined) restored[docKey] = null;
        }
        delete restored[uuidKey];
    }
    return restored;
}

async function _socketApplyDamage(targetUuid, data) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const target = await fromUuid(targetUuid);
    if (!target) return null;
    data = await deserializeResourceContext(data);
    try {
        return wrapResourceSocketResult(await target.applyDamage(data));
    } catch (err) {
        return wrapResourceSocketError(err);
    }
}

async function _socketApplyHealing(targetUuid, data) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const target = await fromUuid(targetUuid);
    if (!target) return { actualHeal: 0 };
    data = await deserializeResourceContext(data);
    try {
        return wrapResourceSocketResult(await target.applyHealing(data));
    } catch (err) {
        return wrapResourceSocketError(err);
    }
}

/** 在主 GM 端恢复资源上下文中的文档引用，并执行统一资源事务。 */
async function _socketChangeResources(targetUuid, updates, context = {}) {
    if (isNotActiveGM()) return null;
    const target = await fromUuid(targetUuid);
    if (!target) return null;
    context = await deserializeResourceContext(context);
    try {
        return wrapResourceSocketResult(await target.changeResources(updates, context));
    } catch (err) {
        return wrapResourceSocketError(err);
    }
}

async function _socketAddEffect(targetUuid, effectData, count) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const target = await fromUuid(targetUuid);
    return await game.xjzl.api.effects.addEffect(target, effectData, count);
}

async function _socketRemoveEffect(targetUuid, targetId, amount) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const target = await fromUuid(targetUuid);
    return await game.xjzl.api.effects.removeEffect(target, targetId, amount);
}

async function _socketCleanseImmuneEffects(targetUuid) {
    if (isNotActiveGM()) return null;
    const target = await fromUuid(targetUuid);
    if (!target || typeof target.cleanseImmuneEffects !== "function") return [];
    return target.cleanseImmuneEffects();
}

// 供脚本代理使用的底层文档操作。
// 注意：若通过本通道更新 Actor 资源，调用端必须用 unwrapResourceSocketResult() 解包，
// 否则资源事务专用错误信封会被误当成成功结果。
async function _socketUpdateDocument(uuid, data, context) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const doc = await fromUuid(uuid);
    // 强制 context 为对象，防止 null 导致核心 update 方法崩溃
    const operation = { ...(context || {}) };
    if (operation.xjzlResourceContext) {
        operation.xjzlResourceContext = await deserializeResourceContext(operation.xjzlResourceContext);
    }
    try {
        return await doc?.update(data, operation);
    } catch (err) {
        // 仅资源事务错误需要保留 committed/phase 等字段；普通文档更新错误仍走 socketlib 异常通道。
        return wrapResourceSocketError(err);
    }
}

/**
 * 在主 GM 端执行通用的文档数组读改写，并按文档 UUID 串行化。
 * @param {string} documentUuid - 目标文档 UUID
 * @param {object} operation - 通用数组读写描述
 * @param {object} context - Foundry update 操作上下文
 * @returns {Promise<Array<object>|null>} 读取或写入后的数组
 */
async function _socketUpdateDocumentAtomic(documentUuid, operation, context = {}) {
    if (!documentUuid || !operation || typeof operation !== "object") return null;

    const previous = documentUpdateQueues.get(documentUuid) || Promise.resolve();
    const current = previous
        .catch(error => {
            console.error(`XJZL | 文档原子更新队列前序操作失败 [${documentUuid}]:`, error);
        })
        .then(async () => {
            if (isNotActiveGM()) return null;
            const document = await fromUuid(documentUuid);
            if (!document || typeof operation.path !== "string" || !operation.path) return null;

            const stored = foundry.utils.getProperty(document, operation.path);
            const entries = Array.isArray(stored) ? foundry.utils.deepClone(stored) : [];
            if (operation.type === "arrayRead") return entries;

            const updated = operation.type === "arrayDelta"
                ? applyAtomicArrayDelta(entries, operation)
                : operation.type === "arraySnapshot"
                    ? applyAtomicArraySnapshot(entries, operation)
                    : null;
            if (!updated) return null;

            const updateContext = context && typeof context === "object" && !Array.isArray(context)
                ? { ...context }
                : {};
            await document.update({ [operation.path]: updated }, updateContext);
            return updated;
        });

    let queued;
    queued = current.finally(() => {
        if (documentUpdateQueues.get(documentUuid) === queued) documentUpdateQueues.delete(documentUuid);
    });
    documentUpdateQueues.set(documentUuid, queued);
    return queued;
}

/**
 * 在活动 GM 端串行领取对抗后果结算权，避免两名投掷者同时执行同一份后果。
 * @param {string} messageUuid 对抗请求卡 UUID
 * @returns {Promise<boolean>} 仅首次领取返回 true
 */
async function _socketClaimContestOutcome(messageUuid) {
    if (typeof messageUuid !== "string" || !messageUuid) return false;
    return queueContestOutcome(messageUuid, async () => {
        if (isNotActiveGM()) return false;
        const senderId = this?.socketdata?.userId;
        const sender = game.users.get(senderId);
        const message = await fromUuid(messageUuid);
        const flags = message?.flags?.["xjzl-system"];
        const state = flags?.state;
        if (!sender || flags?.type !== "contest-request" || !state?.attRoll || !state?.defRoll) return false;
        if (state.isCompleted || state.resolution?.status) return state.resolution?.status === "completed" || state.isCompleted;

        if (!contestOutcomeExecutor) return false;
        const participantUuids = [flags.attackerUuid, flags.defenderUuid];
        let isParticipantOwner = sender.isGM;
        for (const uuid of participantUuids) {
            const document = await fromUuid(uuid);
            const actor = document?.actor || document;
            if (actor?.testUserPermission?.(sender, "OWNER")) isParticipantOwner = true;
        }
        if (!isParticipantOwner) return false;

        await message.update({ "flags.xjzl-system.state.resolution": { status: "inProgress", claimedBy: senderId } });
        const winner = state.attRoll.total >= state.defRoll.total ? "attacker" : "defender";
        try {
            const executedLog = await contestOutcomeExecutor(winner, flags, message);
            await message.update({
                "flags.xjzl-system.state.isCompleted": true,
                "flags.xjzl-system.state.winner": winner,
                "flags.xjzl-system.state.executedLog": executedLog,
                "flags.xjzl-system.state.resolution": { status: "completed" }
            });
            await refreshContestOutcomeCard(message);
            return true;
        } catch (error) {
            try {
                await message.update({ "flags.xjzl-system.state.resolution.status": "unknown" });
                await refreshContestOutcomeCard(message);
            } catch (markError) {
                throw new AggregateError([error, markError], "XJZL | 对抗后果失败，且无法保存待核对状态。");
            }
            throw error;
        }
    });
}

/** 活动 GM 串行核对中断对抗；若结算仍在运行，此操作会排在其后再读取状态。 */
async function _socketReviewContestOutcome(messageUuid) {
    if (typeof messageUuid !== "string" || !messageUuid) return false;
    return queueContestOutcome(messageUuid, async () => {
        if (isNotActiveGM()) return false;
        const sender = game.users.get(this?.socketdata?.userId);
        if (!sender?.isGM || sender.id !== game.user.id) return false;
        const message = await fromUuid(messageUuid);
        const flags = message?.flags?.["xjzl-system"];
        const state = flags?.state;
        if (!message || flags?.type !== "contest-request" || !state?.attRoll || !state?.defRoll
            || state.isCompleted || !["inProgress", "unknown"].includes(state.resolution?.status)) return false;
        const winner = state.attRoll.total >= state.defRoll.total ? "attacker" : "defender";
        await message.update({
            "flags.xjzl-system.state.isCompleted": true,
            "flags.xjzl-system.state.winner": winner,
            "flags.xjzl-system.state.resolution": { status: "reviewed", reviewedBy: sender.id }
        });
        await refreshContestOutcomeCard(message);
        return true;
    });
}

/** 由 GM 查询原执行客户端当前是否仍持有对应聊天卡结算锁。 */
async function _socketIsChatResolutionActive(messageId, resolutionKey) {
    const requester = game.users.get(this?.socketdata?.userId);
    if (!requester?.isGM || typeof messageId !== "string" || typeof resolutionKey !== "string") return false;
    const message = game.messages.get(messageId) || await fromUuid(messageId);
    const resolution = message?.flags?.["xjzl-system"]?.[resolutionKey];
    if (resolution?.status !== "inProgress" || resolution.startedBy !== game.user.id) return false;
    return Boolean(await chatResolutionActivityChecker?.(message.id, resolutionKey));
}

/** 对数组中指定键的数值字段执行增量，结果归零的条目会被清理。 */
function applyAtomicArrayDelta(current, operation) {
    const key = operation.key;
    const keyValue = operation.keyValue;
    const valueField = operation.valueField || "count";
    const delta = Math.trunc(Number(operation.delta));
    if (typeof key !== "string" || !key || keyValue == null || keyValue === "" || !Number.isFinite(delta) || delta === 0) return null;

    const entries = current.filter(entry => entry && typeof entry === "object");
    const entry = entries.find(candidate => candidate[key] === keyValue);
    if (entry) {
        entry[valueField] = (Number(entry[valueField]) || 0) + delta;
    } else if (delta > 0) {
        const defaults = operation.entry && typeof operation.entry === "object"
            ? foundry.utils.deepClone(operation.entry)
            : {};
        entries.push({ ...defaults, [key]: keyValue, [valueField]: delta });
    }

    return entries.filter(candidate => Number(candidate[valueField]) > 0);
}

/** 按基线计算快照修改量，再合并到队列执行时的最新数组，避免覆盖并发增量。 */
function applyAtomicArraySnapshot(current, operation) {
    const key = operation.key;
    const valueField = operation.valueField || "count";
    const base = Array.isArray(operation.base)
        ? operation.base.filter(entry => entry && typeof entry === "object")
        : null;
    const desired = Array.isArray(operation.desired)
        ? operation.desired.filter(entry => entry && typeof entry === "object")
        : null;
    if (typeof key !== "string" || !key || !base || !desired) return null;

    const countOf = entry => Math.max(0, Math.trunc(Number(entry?.[valueField]) || 0));
    const hasKey = entry => entry?.[key] !== undefined && entry?.[key] !== null && entry?.[key] !== "";
    const currentByKey = new Map(current.filter(hasKey).map(entry => [entry[key], entry]));
    const baseByKey = new Map(base.filter(hasKey).map(entry => [entry[key], entry]));
    const desiredByKey = new Map(desired.filter(hasKey).map(entry => [entry[key], entry]));

    for (const [keyValue, baseEntry] of baseByKey) {
        const adjustment = countOf(desiredByKey.get(keyValue)) - countOf(baseEntry);
        if (!adjustment) continue;
        const currentEntry = currentByKey.get(keyValue);
        if (currentEntry) currentEntry[valueField] = Math.max(0, countOf(currentEntry) + adjustment);
        else if (adjustment > 0) {
            current.push({
                ...foundry.utils.deepClone(desiredByKey.get(keyValue) || baseEntry),
                [key]: keyValue,
                [valueField]: adjustment
            });
        }
    }

    for (const desiredEntry of desired.filter(entry => hasKey(entry) && !baseByKey.has(entry[key]))) {
        const count = countOf(desiredEntry);
        if (count > 0 && !currentByKey.has(desiredEntry[key])) current.push(foundry.utils.deepClone(desiredEntry));
    }

    const baseAnonymous = base.filter(entry => !hasKey(entry));
    const desiredAnonymous = desired.filter(entry => !hasKey(entry));
    const currentAnonymous = current.filter(entry => !hasKey(entry));
    for (let index = 0; index < baseAnonymous.length; index++) {
        const adjustment = countOf(desiredAnonymous[index]) - countOf(baseAnonymous[index]);
        if (!adjustment) continue;
        const currentEntry = currentAnonymous[index];
        if (currentEntry) currentEntry[valueField] = Math.max(0, countOf(currentEntry) + adjustment);
        else if (adjustment > 0) {
            current.push({
                ...foundry.utils.deepClone(desiredAnonymous[index] || baseAnonymous[index]),
                [valueField]: adjustment
            });
        }
    }
    for (const desiredEntry of desiredAnonymous.slice(baseAnonymous.length)) {
        if (countOf(desiredEntry) > 0) current.push(foundry.utils.deepClone(desiredEntry));
    }

    return current.filter(entry => countOf(entry) > 0);
}

async function _socketCreateEmbedded(parentUuid, type, data, context) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const parent = await fromUuid(parentUuid);
    // 强制 context 为对象
    return await parent?.createEmbeddedDocuments(type, data, context || {});
}

async function _socketDeleteEmbedded(parentUuid, type, ids, context) {
    // 在此拦截：如果有多个GM 在线，只有 1 个会通过这个判断
    if (isNotActiveGM()) return null;
    const parent = await fromUuid(parentUuid);
    // 强制 context 为对象
    return await parent?.deleteEmbeddedDocuments(type, ids, context || {});
}

/**
 * 光环创建委托；返回 UUID，调用端再获取本地 RegionDocument。
 * 经 game.xjzl.aura 调用，避免 socket 与 manager 的循环导入。
 * @param {string} sceneUuid - 目标场景 uuid
 * @param {object} regionData - 完整 region 数据
 * @param {object|null} [replacement] - 刷新目标及原来源
 * @returns {Promise<string|null>} Region UUID；目标已失效时返回 null
 */
async function _socketAuraCreate(sceneUuid, regionData, replacement = null) {
    if (isNotActiveGM()) return null;
    const scene = await fromUuid(sceneUuid);
    return game.xjzl.aura.createOnGM(scene, regionData, replacement);
}

/**
 * 光环删除委托；GM 先释放清理账目，再删除匹配实例。
 * @param {string} sceneUuid - 目标场景 UUID
 * @param {string} labelOrRegionId - 标签或 Region ID
 * @param {string|null} [sourceTokenUuid] - null 表示不限来源
 * @returns {Promise<number>} 删除数量
 */
async function _socketAuraDismiss(sceneUuid, labelOrRegionId, sourceTokenUuid = null) {
    if (isNotActiveGM()) return 0;
    const scene = await fromUuid(sceneUuid);
    return game.xjzl.aura.dismissOnGM(scene, labelOrRegionId, sourceTokenUuid);
}

/**
 * 在客户端本地执行飘字渲染
 * @param {string} tokenUuid - 目标 Token (或 Actor) 的 UUID
 * @param {string} text - 显示文本
 * @param {Object} settings - 样式配置 (fill, stroke, jitter 等)
 */
async function _socketShowScrollingText(tokenUuid, text, settings, linkedOnly = false) {
    // 1. 解析目标
    // 尝试直接获取 Token，如果传入的是 Actor UUID，尝试获取其在当前场景的 Token
    const doc = await fromUuid(tokenUuid);
    let tokenObject = null;

    if (doc instanceof TokenDocument) {
        tokenObject = doc.object;
    } else if (doc instanceof Actor) {
        // 伤害飘字限制为关联 Token；其他 Actor 飘字保留原有的活动 Token 回退。
        // 合成 Actor 即使要求仅关联 Token，也会返回其所属的唯一 Token。
        const activeTokens = doc.getActiveTokens(linkedOnly);
        tokenObject = linkedOnly
            ? activeTokens.find(token => token?.renderable && (token.visible || game.user.isGM)) || null
            : activeTokens[0] || null;
    }

    // 2. 存在性检查
    // 如果当前场景没有这个 Token，直接放弃 (比如 GM 在 A 场景打架，玩家在 B 场景，玩家不需要看到飘字)
    if (!tokenObject || !tokenObject.renderable) return;

    // 3. 可见性检查 (防剧透关键)
    // 如果 Token 对当前用户不可见 (隐形/迷雾)，且当前用户不是 GM -> 不显示
    if (!tokenObject.visible && !game.user.isGM) return;

    // 4. 执行渲染
    // 2.5D 开启时转发给立牌头顶飘字，跳过被遮挡的 2D 画布绘制
    if (invokeClientView("showScrollingText", tokenObject, text, settings)) return;
    // 使用 interface.createScrollingText 确保是 UI 层面的绘制
    canvas.interface.createScrollingText(tokenObject.center, text, settings);
}

/** 在当前客户端渲染受击特效；特效失败不得影响伤害事务。 */
async function _socketPlayHitEffect(payload = {}) {
    try {
        await renderHitEffect(payload);
    } catch (error) {
        console.error("XJZL | 受击特效广播处理失败。", error);
    }
}

/**
 * 执行解除架招
 * @param {string} targetUuid
 */
async function _socketStopStance(targetUuid) {
    if (isNotActiveGM()) return null;

    // 1. 获取文档
    const targetDoc = await fromUuid(targetUuid);
    if (!targetDoc) return null;

    // 2. 兼容关联Actor与不关联Token
    // 如果 targetDoc 是 TokenDocument，取它的 .actor；否则它本身就是 Actor
    const actor = targetDoc.actor || targetDoc;

    if (!actor || typeof actor.stopStance !== "function") return null;

    // 3. 执行
    return await actor.stopStance();
}

/**
 * 光环结算队列入口：操作对象由行为 handler 组装（队列按 actorUuid 串行），
 * 只允许活动 GM 入队执行，多 GM 在线时其余端忽略。
 * @param {object} op - {op, behaviorId, regionUuid, tokenUuid, actorUuid, ...}
 */
async function _socketAuraLedger(op) {
    if (isNotActiveGM()) return null;
    return AuraLedger.enqueue(op);
}

/**
 * 战斗统计
 * @returns 
 */
async function _socketRecordCombatStat(data) {
    // 只有活跃的 GM 会处理数据汇总
    if (isNotActiveGM()) return null;
    // 直接交给管理器处理
    CombatStatsManager.processStatRecord(data);
}

/**
 * 接收 GM 广播的战斗统计最新数据 (仅非 GM 客户端会收到并处理)
 */
async function _socketBroadcastCombatStats(syncData) {
    CombatStatsManager.importSyncData(syncData);
    // 触发本地的 UI 刷新
    Hooks.callAll("xjzl.combatStatsUpdated");

}

/**
 * 非 GM 玩家登录时，向 GM 索要当前的统计数据
 * 因为 socketlib 的 executeAsGM 支持返回值，所以直接 return 即可
 */
async function _socketRequestCombatStats() {
    if (isNotActiveGM()) return null;
    return CombatStatsManager.exportSyncData();
}

/**
 * 保留旧客户端脚本接口。当前战斗流转由活动 GM 在 combat-lifecycle 中执行。
 * 此方法会在玩家端执行，不是 GM 专用，所以不需要 isNotActiveGM 检查
 * @param {string} actorUuid - Actor UUID
 * @param {string} trigger - 触发时机 (combatStart/turnStart/turnEnd)
 * @param {Object} context - 上下文对象
 */
async function _socketRunActorScript(actorUuid, trigger, context) {
    const actor = await fromUuid(actorUuid);
    if (!actor) {
        console.error(`XJZL | Socket 路由脚本失败：找不到 Actor [${actorUuid}]`);
        return;
    }
    try {
        await actor.runScripts(trigger, context);
    } catch (err) {
        console.error(`XJZL | Socket 路由脚本执行错误 [${actor.name}, ${trigger}]:`, err);
    }
}

/**
 * 旧客户端的回合脚本接口，按原顺序回复并运行脚本。
 * 此方法会在玩家端执行，不是 GM 专用，所以不需要 isNotActiveGM 检查
 * @param {string} actorUuid - Actor UUID
 * @param {string} trigger - 触发时机 (turnStart/turnEnd)
 * @param {string} regenTiming - processRegen 的时机 (TurnStart/TurnEnd)
 */
async function _socketRunActorScriptWithRegen(actorUuid, trigger, regenTiming) {
    const actor = await fromUuid(actorUuid);
    if (!actor) {
        console.error(`XJZL | Socket 路由脚本失败：找不到 Actor [${actorUuid}]`);
        return;
    }
    try {
        await actor.processRegen(regenTiming);
        await actor.runScripts(trigger, {});
    } catch (err) {
        console.error(`XJZL | Socket 路由脚本执行错误 [${actor.name}, ${trigger}]:`, err);
    }
}

/**
 * 将玩家的支援请求交给主 GM 串行复核和结算。
 * @param {object} request 仅包含 Combat、编组、NPC、动作和 Combatant ID
 */
async function _socketUseEncounterSupport(request) {
    if (isNotActiveGM()) return null;
    // socketlib 会把真实发送者写入调用上下文；覆盖客户端字段，避免伪造 GM 身份绕过编组权限。
    return EncounterManager.executeSupportAsGM({ ...request, userId: this.socketdata.userId });
}

function _socketContainerNeedPrompt(payload) {
    Hooks.callAll("xjzl.containerNeedPrompt", payload);
}

function _socketContainerConcedePrompt(payload) {
    Hooks.callAll("xjzl.containerConcedePrompt", payload);
}

function _socketContainerNeedResult(payload) {
    Hooks.callAll("xjzl.containerNeedResult", payload);
}

/**
 * 将 GM 端事务产出的需求提示/结果按类型广播给全部客户端。
 * 超时结算与普通事务入口共用，保证超时产生的谦让询问同样能送达玩家。
 */
function broadcastContainerTransactionData(data) {
    if (data?.action === "needStart") {
        xjzlSocket.executeForEveryone("containerNeedPrompt", data);
    } else if (data?.action === "concedePrompt") {
        xjzlSocket.executeForEveryone("containerConcedePrompt", data);
    } else if (data?.action === "needResult") {
        xjzlSocket.executeForEveryone("containerNeedResult", data);
    }
}

/**
 * 将物资节点请求交给活动 GM 串行复核和执行。
 * @param {Object} request - 仅包含业务请求数据，用户身份由 socketlib 上下文覆盖
 * @returns {Promise<Object|null>} 结构化成功或失败结果
 */
async function _socketExecuteContainerTransaction(request) {
    if (isNotActiveGM()) return null;

    try {
        const response = {
            ok: true,
            data: await XJZLContainerTransactionManager.executeAsGM(
                request,
                this.socketdata.userId,
                broadcastContainerTransactionData
            )
        };
        return response;
    } catch (err) {
        if (err?.name !== "XJZLContainerTransactionError") {
            console.error("XJZL | 物资节点交易执行异常:", err);
        }
        return {
            ok: false,
            error: {
                code: err?.code || "TRANSACTION_FAILED",
                message: err?.message || "物资节点交易失败。",
                details: err?.details || {}
            }
        };
    }
}

/**
 * 演武擂台事务网关：仅活动 GM 串行执行，玩家身份取自 socketlib 上下文防止伪造。
 */
async function _socketArenaAction(request) {
    if (isNotActiveGM()) return null;
    return ArenaManager.handleSocketAction(request, this.socketdata.userId);
}

/**
 * 演武擂台全员演出广播接收端：仅接收当前活动 GM 广播的演出请求，异常不影响事务状态。
 */
async function _socketArenaPlayFx(payload = {}) {
    const activeGM = game.users.activeGM;
    const senderId = this?.socketdata?.userId;
    if (!activeGM) return;
    if (senderId ? senderId !== activeGM.id : !activeGM.isSelf) return;

    try {
        queueArenaFx(payload);
    } catch (error) {
        console.error("XJZL | 演武擂台演出广播处理失败:", error);
    }
}

/**
 * 演武擂台演出作废广播接收端：仅接收当前活动 GM 发出的取消指令。
 */
async function _socketArenaCancelFx(payload = {}) {
    const activeGM = game.users.activeGM;
    const senderId = this?.socketdata?.userId;
    if (!activeGM) return;
    if (senderId ? senderId !== activeGM.id : !activeGM.isSelf) return;

    try {
        cancelArenaFx(payload);
    } catch (error) {
        console.error("XJZL | 演武擂台演出取消处理失败:", error);
    }
}

/** 校验当前客户端推送是否来自当前活动 GM。 */
function isFromActiveGM(ctx) {
    const activeGM = game.users.activeGM;
    const senderId = ctx?.socketdata?.userId;
    if (!activeGM) return false;
    return senderId ? senderId === activeGM.id : Boolean(activeGM.isSelf);
}

/** 江湖万卷阁多人抽取：GM 权威事务网关。 */
async function _socketCompendiumDrawDispatch(request) {
    if (isNotActiveGM()) return null;
    return CompendiumDrawManager.handleDispatchAsGM(request, this.socketdata.userId);
}

async function _socketCompendiumDrawOpen(request) {
    if (isNotActiveGM()) return null;
    return CompendiumDrawManager.handleOpenAsGM(request, this.socketdata.userId);
}

async function _socketCompendiumDrawClaim(request) {
    if (isNotActiveGM()) return null;
    return CompendiumDrawManager.handleClaimAsGM(request, this.socketdata.userId);
}

async function _socketCompendiumDrawRecall(request) {
    if (isNotActiveGM()) return null;
    return CompendiumDrawManager.handleRecallAsGM(request, this.socketdata.userId);
}

async function _socketCompendiumDrawDismiss(request) {
    if (isNotActiveGM()) return null;
    return CompendiumDrawManager.handleDismissAsGM(request, this.socketdata.userId);
}

async function _socketCompendiumDrawSync() {
    if (isNotActiveGM()) return null;
    return CompendiumDrawManager.handleSyncAsGM(this.socketdata.userId);
}

/** 江湖万卷阁多人抽取：活动 GM → 客户端推送接收端。 */
function _socketCompendiumDrawInvite(payload = {}) {
    if (!isFromActiveGM(this)) return;
    CompendiumDrawManager.handleInvitePush(payload);
}

function _socketCompendiumDrawRevoke(payload = {}) {
    if (!isFromActiveGM(this)) return;
    CompendiumDrawManager.handleRevokePush(payload);
}

function _socketCompendiumDrawProgress(payload = {}) {
    if (!isFromActiveGM(this)) return;
    CompendiumDrawManager.handleProgressPush(payload);
}

function _socketCompendiumDrawDismissed(sessionId) {
    if (!isFromActiveGM(this)) return;
    CompendiumDrawManager.handleDismissPush(sessionId);
}
