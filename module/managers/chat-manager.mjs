/**
 * 聊天卡片交互管理器
 * 职责：监听聊天消息渲染，处理按钮点击，执行战斗结算流程
 */
import { SCRIPT_TRIGGERS } from "../data/common.mjs";
import * as MacrosModule from "../utils/macros.mjs";
import {
    injectCastActionArgs,
    injectCastIdArg,
    injectWeaponArg,
    normalizeCastAction,
    rollDisabilityTable
} from "../utils/utils.mjs";
import { ActiveEffectManager } from "./active-effect-manager.mjs";
import {
    isContestOutcomeRunning,
    registerChatResolutionActivityChecker,
    registerContestOutcomeCardRefresher,
    registerContestOutcomeExecutor,
    xjzlSocket
} from "../socket.mjs";
import {
    createFollowUpDetailAccess,
    createFollowUpModifierAccess,
    getDetailAccessPolicy,
    resolveEffectiveDetailAccess,
    shouldHideNameForPlayers
} from "../utils/chat-detail-access.mjs";
const renderTemplate = foundry.applications.handlebars.renderTemplate;
const { XJZLMacros, buildCreatureSaveOutcome, buildCreatureContestOutcome, buildCreatureEffectConfigs } = MacrosModule;

const SAFE_ICON_RE = /^fa-[a-z0-9-]+$/;

function getHiddenNameFallback(flags) {
    if (flags?.isCreatureAttack) {
        return game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenCreatureAttackName");
    }
    if (flags?.moveId || flags?.moveType) {
        return game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenMoveName");
    }
    return game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenItemName");
}

/** 私密投骰可能只显示消息外壳，原卡与关联卡均须检查正文可见性。 */
function canReadCard(message) {
    return Boolean(message && message.visible !== false && message.isContentVisible !== false);
}

function isActiveGM() {
    return game.user.isGM && game.users.activeGM?.id === game.user.id;
}

// 手动裁定可以独立完成，但执行中和待核对时不能改走另一条路径重放。
const moveResolutions = [
    ["damageResolution", "applyDamage", "default"],
    ["manualDamageResolution", "applyDamage", "manualDamage"],
    ["healResolution", "applyHeal", "default"],
    ["feintResolution", "rollFeintContest", "default"]
];

/** 同一次出招只允许一个共用结果选择框，应对方仍逐卡独立投骰。 */
function contestRollKey(messageId, flags, role) {
    return role === "attacker" && flags.contestGroup ? `contest:${flags.contestGroup}` : `${messageId}:${role}`;
}

function pendingMoveResolution(flags) {
    return moveResolutions.find(([key]) => ["inProgress", "unknown"].includes(flags[key]?.status));
}

/** 旧卡可能只禁用了按钮而没有写入结算标记。仅匹配原卡按钮及对应的对抗方。 */
function hasCardButton(message, action, role) {
    return (message.content?.match(/<button\b[^>]*>/gi) || []).some(tag =>
        !/\sdisabled(?:\s|=|>)/i.test(tag)
        && /\sdata-action=["']([^"']+)["']/.exec(tag)?.[1] === action
        && (!role || /\sdata-role=["']([^"']+)["']/.exec(tag)?.[1] === role)
    );
}

/** 按真正收到请求的目标和轮次统计，排除闪避及无需看破者。 */
function feintProgress(flags, move) {
    const requested = flags.feintRequestSent || [];
    const count = flags.feintResolution?.rounds ?? (move?.doubleFeint ? 2 : 1);
    let completed = 0;
    const result = requested.map(targetUuid => {
        const value = flags.feintResults?.[targetUuid.replaceAll(".", "_")];
        const rounds = count === 2 ? [value?.[1] ?? null, value?.[2] ?? null] : [value ?? null];
        completed += rounds.filter(Boolean).length;
        return { targetUuid, rounds };
    });
    return { progress: { completed, total: requested.length * count }, result };
}

const resolutionKeys = {
    applyDamage: "damageResolution",
    applyHeal: "healResolution",
    rollFeintContest: "feintResolution",
    rollSave: "resolution"
};

function getResolutionKey(action, shift = false) {
    if (action === "applyDamage" && shift) return "manualDamageResolution";
    return resolutionKeys[action];
}

export class ChatCardManager {

    /* -------------------------------------------- */
    /*  Hooks & Event Listeners                     */
    /* -------------------------------------------- */

    /**
     * 钩子入口：当聊天消息渲染时触发
     * @param {ChatMessage} message 
     * @param {HTMLElement} html 
     * @param {Object} data 
     */
    static onRenderChatMessage(message, html, data) {
        // html 本身就是 li.chat-message 元素或者其内容容器
        const content = html.querySelector(".xjzl-chat-card");

        if (!content) return;

        // 1. 根据当前用户权限配置受保护详情、名称及加值遮蔽；GM 解锁按钮也在此处注入。
        ChatCardManager._configureProtectedDetails(message, html, content);
        ChatCardManager._configureContestRecoveryAction(message, content);

        // 2. 绑定功能按钮点击事件 (应用伤害、虚招对抗等)
        const buttons = content.querySelectorAll("button[data-action]");
        buttons.forEach(btn => {
            if (btn.dataset.action === "undoHealing" && !game.user.isGM && !message.isAuthor) {
                btn.hidden = true;
                return;
            }
            btn.addEventListener("click", (ev) => ChatCardManager._onChatCardAction(ev, message));
        });

        // 3. 绑定骰子详情展开/折叠
        const rollHeaders = content.querySelectorAll(".roll-header");
        rollHeaders.forEach(header => {
            header.addEventListener("click", (ev) => {
                ev.preventDefault();
                const tooltip = header.nextElementSibling;
                if (tooltip && tooltip.classList.contains("dice-tooltip")) {
                    tooltip.style.display = (tooltip.style.display === "none" || tooltip.style.display === "") ? "block" : "none";
                }
            });
        });
    }

    /**
     * 读取当前用户对一张聊天卡可执行的最小摘要；不返回原始 flags 或正文。
     * HUD 等入口必须使用此快照展示操作，并在执行时重新读取消息。
     * @param {string} messageId ChatMessage ID
     * @returns {Promise<object|null>} 当前用户可见且可处理的摘要；不可见或无权限时返回 null
     */
    static async getSharedAction(messageId) {
        const message = game.messages.get(messageId);
        if (!canReadCard(message)) return null;

        const flags = message.flags?.["xjzl-system"];
        if (!flags || !message.content?.includes("xjzl-chat-card")) return null;

        const hasButton = (action, role) => hasCardButton(message, action, role);
        const resolveActor = async uuid => {
            if (!uuid) return null;
            const doc = await fromUuid(uuid);
            return doc?.actor || doc || null;
        };
        const nameOf = doc => doc?.token?.name || doc?.name || doc?.actor?.name || null;
        const authorId = message.author?.id || message.author;
        const isOwnMessage = message.isAuthor ?? (authorId === game.user.id);
        const userOwns = actor => {
            if (!actor?.isOwner) return false;
            // GM 的全局所有权不能代表其应替玩家接收请求。
            if (game.user.isGM) return !actor.hasPlayerOwner;
            if (game.user.character?.id && actor.id === game.user.character.id) return true;

            // 共享控制或默认全员 OWNER 无法确认当前请求实际归属，留给原卡处理。
            const ownership = actor.ownership || actor._source?.ownership;
            if (!ownership || typeof ownership !== "object") return false;
            const ownerLevel = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3;
            if (Number(ownership.default) >= ownerLevel) return false;
            const owners = Object.entries(ownership)
                .filter(([id, level]) => id !== "default" && Number(level) >= ownerLevel && !game.users.get(id)?.isGM)
                .map(([id]) => id);
            return owners.length === 1 && owners[0] === game.user.id;
        };
        const actions = [];
        let sourceName = null;
        let targetNames = [];
        let status = "pending";
        let progress = null;
        let result = null;
        let hitSummary;
        let contest;
        let title = message.flavor || "";

        if (flags.type === "damage-card" || flags.type === "healing-card") {
            if (!isOwnMessage && !game.user.isGM) return null;
            const undoData = flags.undoData;
            if (!flags.isUndone && !undoData) return null;
            const [target, source] = await Promise.all([
                undoData?.targetUuid ? fromUuid(undoData.targetUuid) : null,
                resolveActor(undoData?.attackerUuid || undoData?.healerUuid)
            ]);
            sourceName = nameOf(source);
            targetNames = [target?.name || target?.actor?.name].filter(Boolean);
            title = message.flavor || (flags.type === "damage-card" ? "伤害结算" : "治疗结算");
            if (flags.isUndone) {
                status = "completed";
                progress = { completed: 1, total: 1 };
                result = "undone";
            } else {
                const action = flags.type === "damage-card" ? "undoDamage" : "undoHealing";
                if (!hasButton(action)) return null;
                actions.push({ action, intent: "default" });
            }
        } else if (flags.type === "save-request") {
            const target = await resolveActor(flags.targetUuid);
            const canReview = isActiveGM() && flags.resolution?.status === "unknown";
            if (!target || (!userOwns(target) && !canReview)) return null;
            sourceName = nameOf(await resolveActor(flags.attackerUuid));
            targetNames = [(flags.targetTokenUuid && fromUuidSync(flags.targetTokenUuid)?.name) || nameOf(target)].filter(Boolean);
            const effectiveAccess = resolveEffectiveDetailAccess(message);
            title = (!game.user.isGM && shouldHideNameForPlayers(effectiveAccess))
                ? (effectiveAccess?.maskedName || game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenCreatureAttackName"))
                : (flags.label || "豁免请求");
            if (flags.resolution?.status === "completed") {
                status = "completed";
                progress = { completed: 1, total: 1 };
                result = flags.resolution.outcome;
            } else if (flags.resolution?.status) {
                status = flags.resolution.status;
                if (canReview && hasButton("rollSave")) {
                    actions.push({ action: "rollSave", intent: "default" }, { action: "rollSave", intent: "autoFail" }, { action: "rollSave", intent: "manualInput" });
                }
            } else if (hasButton("rollSave")) {
                actions.push({ action: "rollSave", intent: "default" }, { action: "rollSave", intent: "autoFail" }, { action: "rollSave", intent: "manualInput" });
            } else {
                return null;
            }
        } else if (flags.type === "defense-request") {
            const target = await resolveActor(flags.targetUuid);
            if (!target || !userOwns(target)) return null;
            const origin = game.messages.get(flags.originMessageId);
            // 看破卡已单独发给目标。正文可能来自私密出招，只需确认来源消息仍存在。
            if (!origin) return null;
            const originFlags = canReadCard(origin) ? origin.flags?.["xjzl-system"] : null;
            const safeKey = String(flags.targetUuid || "").replaceAll(".", "_");
            // 每张请求卡只保存本轮结果，旧卡仅回退到可见的出招卡。
            const roundResult = flags.defenseResult ?? (flags.contestIndex
                ? originFlags?.feintResults?.[safeKey]?.[flags.contestIndex]
                : originFlags?.feintResults?.[safeKey]);
            if (originFlags) sourceName = nameOf(await resolveActor(originFlags.attackerUuid)) || origin.speaker?.alias || null;
            targetNames = [fromUuidSync(flags.targetUuid)?.name || nameOf(target)].filter(Boolean);
            title = flags.contestIndex ? `看破请求 · 第 ${flags.contestIndex} 轮` : "看破请求";
            if (roundResult) {
                status = "completed";
                result = roundResult;
                progress = { completed: 1, total: 1 };
            } else if (hasButton("rollDefendFeint")) {
                actions.push({ action: "rollDefendFeint", intent: "default" });
            } else {
                return null;
            }
        } else if (flags.type === "contest-request") {
            const [attacker, defender] = await Promise.all([
                resolveActor(flags.attackerUuid), resolveActor(flags.defenderUuid)
            ]);
            const participants = [["attacker", attacker, "attRoll"], ["defender", defender, "defRoll"]];
            const state = flags.state || {};
            // 代控或共享角色出招时，由有控制权的发卡人投发起方。应对方仍按角色归属分配。
            const author = message.author?.id ? message.author : game.users.get?.(authorId);
            const authorControls = isOwnMessage ? attacker?.isOwner
                : author && attacker?.testUserPermission?.(author, "OWNER");
            const canReview = isActiveGM() && state.attRoll && state.defRoll && !state.isCompleted
                && state.resolution?.status === "unknown";
            let canView = canReview;
            for (const [role, actor, rollKey] of participants) {
                const responsible = role === "attacker" && authorControls ? isOwnMessage : userOwns(actor);
                if (!responsible) continue;
                canView = true;
                if (state.isCompleted || state[rollKey] || !hasButton("rollContest", role)) continue;
                actions.push(
                    { action: "rollContest", role, intent: "default" },
                    { action: "rollContest", role, intent: "autoFail" },
                    { action: "rollContest", role, intent: "manualInput" }
                );
            }
            if (!canView) return null;
            contest = {
                attacker: { rolled: Boolean(state.attRoll), label: flags.config?.attLabel || "" },
                defender: { rolled: Boolean(state.defRoll), label: flags.config?.defLabel || "" }
            };
            sourceName = nameOf(attacker);
            targetNames = [(flags.targetTokenUuid && fromUuidSync(flags.targetTokenUuid)?.name) || nameOf(defender)].filter(Boolean);
            const effectiveAccess = resolveEffectiveDetailAccess(message);
            title = (!game.user.isGM && shouldHideNameForPlayers(effectiveAccess))
                ? (effectiveAccess?.maskedName || game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenCreatureAttackName"))
                : (flags.config?.label || "属性对抗");
            const completed = Number(Boolean(state.attRoll)) + Number(Boolean(state.defRoll));
            progress = { completed, total: 2 };
            status = state.isCompleted ? "completed" : (completed ? "inProgress" : "pending");
            if (state.isCompleted) result = state.winner;
            else if (state.resolution?.status === "unknown") {
                status = "unknown";
                if (canReview) actions.push({ action: "reviewContest", intent: "default" });
            }
        } else {
            const pending = pendingMoveResolution(flags);
            const canReview = isActiveGM() && pending && flags[pending[0]].status === "unknown";
            if (!isOwnMessage && !canReview) return null;
            const speaker = message.speaker || {};
            const source = await resolveActor(flags.attackerUuid)
                || (speaker.token ? game.actors.tokens[speaker.token] : null)
                || game.actors.get(speaker.actor);
            // 出招者由消息作者确定。GM 操作玩家角色、玩家操作共享角色时仍要处理自己的攻击。
            if (!source?.isOwner) return null;
            sourceName = nameOf(source);
            const targetUuids = Array.isArray(flags.targets) ? flags.targets : [];
            // 多个 Token 可共用一个 Actor，目标列表应保留场景中的独立名称。
            const targets = await Promise.all(targetUuids.map(uuid => fromUuid(uuid)));
            targetNames = targets.map((target, i) => nameOf(target) || `目标 ${i + 1}`);
            if (flags.targetsResultMap && ["attack", "basic-attack"].includes(flags.actionType)) {
                hitSummary = targetUuids.map(uuid => {
                    const hit = flags.targetsResultMap[uuid.replaceAll(".", "_")];
                    if (typeof hit?.isHit !== "boolean") return "";
                    return (hit.isHit ? "命中" : "未命中") + (Number.isFinite(hit.total) ? ` ${hit.total}` : "");
                });
            }
            title = flags.moveName || flags.itemName || message.flavor || sourceName || "战斗行动";

            if (flags.feintRequestSent?.length) {
                const move = source.items?.get(flags.itemId)?.system?.moves?.find(entry => entry.id === flags.moveId);
                ({ progress, result } = feintProgress(flags, move));
                if (progress.completed < progress.total) status = "inProgress";
            }
            if (pending) {
                const [key, action, intent] = pending;
                status = flags[key].status;
                if (canReview && hasButton(action)) actions.push({ action, intent });
            } else {
                // 返还消耗不取消出招，原卡仍可继续对抗、应用伤害或治疗。
                const settled = flags.damageResolution?.status === "completed" || flags.healResolution?.status === "completed"
                    || flags.scriptFlags?.autoApplied === true;
                if (!settled) {
                    if (hasButton("rollFeintContest") && !flags.feintProcessed && !flags.feintResolution?.status) {
                        actions.push({ action: "rollFeintContest", intent: "default" }, { action: "rollFeintContest", intent: "temporaryBonus" });
                    }
                    if (hasButton("applyDamage")) {
                        actions.push({ action: "applyDamage", intent: "default" }, { action: "applyDamage", intent: "manualDamage" });
                    }
                    if (hasButton("applyHeal")) actions.push({ action: "applyHeal", intent: "default" });
                }
                if (!actions.length && (settled || flags.isCostRefunded)) {
                    status = "completed";
                    if (flags.isCostRefunded) result = "costRefunded";
                    progress ??= { completed: 1, total: 1 };
                }
                if (!flags.isCostRefunded && flags.costConsumed && hasButton("refundCost")) {
                    actions.push({ action: "refundCost", intent: "default" });
                }
                if (!actions.length && status !== "completed") return null;
            }
        }

        // 展示标题限纯文本，并过滤受保护详情的原卡；调用方不得从摘要获得规则 flags。
        title = String(title || "").replace(/<[^>]*>/g, "").slice(0, 160);
        return {
            messageId: message.id,
            type: flags.type || "move",
            title,
            sourceName,
            targetNames,
            ...(["damage-card", "healing-card"].includes(flags.type) && flags.originMessageId
                ? { originMessageId: flags.originMessageId } : {}),
            ...(hitSummary ? { hitSummary } : {}),
            ...(contest ? { contest } : {}),
            status,
            progress,
            result,
            actions
        };
    }

    /**
     * 通过聊天卡共享入口执行一个已登记的操作。参数只允许角色侧和预设意图，
     * 结算数值、目标与配置始终从最新消息读取。
     * @param {string} messageId ChatMessage ID
     * @param {{action:string, role?:string, intent?:string}} request 受限操作请求
     * @returns {Promise<{status:"completed"|"cancelled"|"busy"|"rejected"}>} 执行状态
     */
    static async executeSharedAction(messageId, request = {}) {
        const allowedIntents = new Set(["default", "autoFail", "manualInput", "manualDamage", "temporaryBonus"]);
        const { action, role, intent = "default" } = request;
        if (typeof action !== "string" || !allowedIntents.has(intent)) return { status: "rejected" };

        const snapshot = await ChatCardManager.getSharedAction(messageId);
        if (!snapshot || !snapshot.actions.some(entry => entry.action === action && entry.role === role && entry.intent === intent)) return { status: "rejected" };

        const message = game.messages.get(messageId);
        const flags = message?.flags?.["xjzl-system"] || {};
        const guardKeys = [messageId, `${messageId}:${action}`];
        if (action === "rollContest") guardKeys.push(contestRollKey(messageId, flags, role));
        if (action === "rollDefendFeint") {
            const targetKey = String(flags.targetUuid || "").replaceAll(".", "_");
            guardKeys.push(`defense:${flags.originMessageId}:${targetKey}:${flags.contestIndex || 1}`);
        }
        if (guardKeys.some(key => ChatCardManager._settlingOutcomeMessages.has(key))) return { status: "busy" };

        const completed = await ChatCardManager._dispatchChatCardAction(messageId, action, role, intent);
        if (completed === true) return { status: "completed" };
        const latest = await ChatCardManager.getSharedAction(messageId);
        return latest?.actions.some(entry => entry.action === action && entry.role === role && entry.intent === intent)
            ? { status: "cancelled" }
            : { status: "rejected" };
    }

    /**
     * 配置自动聊天卡片的详情、名称与加值访问状态。
     * @param {ChatMessage} message 当前消息；锁定状态以消息 flag 为准。
     * @param {HTMLElement} htmlOrContent 消息根元素或卡片根元素。
     * @param {HTMLElement|null} [contentArg=null] 当第 2 参数传入消息根元素时，指定卡片根元素。
     */
    static _configureProtectedDetails(message, htmlOrContent, contentArg = null) {
        const content = contentArg ?? htmlOrContent;
        const html = contentArg ? htmlOrContent : htmlOrContent?.closest?.(".chat-message, .message") ?? null;
        if (!content) return;

        const flags = message.flags?.["xjzl-system"] || {};
        const access = resolveEffectiveDetailAccess(message);
        const policy = getDetailAccessPolicy(access);
        if (!policy) return;

        const detailsBlocks = content.querySelectorAll("details.xjzl-protected-details");
        const isUnlocked = policy.isUnlocked;
        const canView = Boolean(game.user?.isGM) || isUnlocked;

        if (policy.hideDetails) {
            detailsBlocks.forEach(details => {
                const summary = details.querySelector(":scope > summary");
                const icon = summary?.querySelector("[data-protected-details-icon]");
                const label = summary?.querySelector("[data-protected-details-label]");

                details.classList.toggle("is-locked", !canView);
                if (!canView) {
                    details.open = false;
                    summary?.setAttribute("aria-disabled", "true");
                    if (summary) summary.title = game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.LockedHint");
                    if (label) label.textContent = game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.Locked");
                    icon?.classList.replace("fa-book-open", "fa-lock");

                    // 对无权查看的玩家移除正文节点，避免通过查看页面结构泄露规则描述。
                    Array.from(details.children).forEach(child => {
                        if (child !== summary) child.remove();
                    });

                    // details/summary 是浏览器原生交互，必须阻止默认行为才能真正保持折叠。
                    summary?.addEventListener("click", event => {
                        event.preventDefault();
                        event.stopImmediatePropagation();
                    });
                    return;
                }

                summary?.removeAttribute("aria-disabled");
                if (summary) summary.title = "";
                if (label) {
                    label.textContent = game.i18n.localize(
                        game.user?.isGM && !isUnlocked
                            ? "XJZL.UI.Chat.ProtectedDetails.GMOnly"
                            : "XJZL.UI.Chat.ProtectedDetails.Show"
                    );
                }
                icon?.classList.replace("fa-lock", "fa-book-open");

                // 架招原本默认展开；锁定只改变玩家权限，不改变 GM 的既有查看体验。
                if (flags.moveType === "stance") details.open = true;
            });
        }

        if (policy.hideName && !canView) {
            const safeIcon = SAFE_ICON_RE.test(access?.maskedIcon || "") ? access.maskedIcon : "fa-eye-slash";
            content.querySelectorAll("img[data-protected-card-img]").forEach(img => {
                const iconEl = document.createElement("span");
                iconEl.className = "xjzl-masked-card-icon";
                iconEl.setAttribute("aria-hidden", "true");
                const innerIcon = document.createElement("i");
                innerIcon.className = `fas ${safeIcon}`;
                iconEl.append(innerIcon);
                img.replaceWith(iconEl);
            });

            const maskedName = access?.maskedName || getHiddenNameFallback(flags);
            content.querySelectorAll("[data-protected-card-name]").forEach(el => {
                el.textContent = maskedName;
                el.removeAttribute("title");
            });

            if (access?.maskedMoveType) {
                content.querySelectorAll("[data-protected-move-type]").forEach(el => {
                    el.textContent = access.maskedMoveType;
                });
            }

            content.querySelectorAll("[data-protected-wuxue-sep], [data-protected-wuxue-name]").forEach(el => {
                el.remove();
            });

            if (access?.maskedResultText) {
                content.querySelectorAll("[data-protected-item-result]").forEach(el => {
                    el.textContent = access.maskedResultText;
                });
            }

            if (access?.maskedFlavor != null) {
                const flavorEl = html?.querySelector?.(".message-header .flavor-text");
                if (flavorEl) flavorEl.textContent = access.maskedFlavor;
            }
        }

        if (policy.hideModifiers && !canView) {
            // 仅移除包含加值的公式与修正明细，保留原始骰点与骰面详情供玩家核对。
            content.querySelectorAll(".card-roll .roll-header .formula").forEach(el => {
                el.remove();
            });

            content.querySelectorAll("details.move-card-modifiers, .move-card-target-modifiers").forEach(el => {
                el.remove();
            });
            content.querySelectorAll("[data-protected-stat-breakdown]").forEach(el => {
                el.removeAttribute("title");
            });
            content.querySelectorAll("[data-protected-roll-breakdown]").forEach(el => {
                el.remove();
            });
        }

        const hasHiddenContent = (policy.hideDetails && detailsBlocks.length > 0)
            || policy.hideName
            || policy.hideModifiers;
        if (!game.user?.isGM || isUnlocked || policy.followUp || !hasHiddenContent
            || content.querySelector(".xjzl-detail-unlock-controls")) {
            return;
        }

        const hiddenScopes = [];
        if (policy.hideDetails && detailsBlocks.length > 0) {
            hiddenScopes.push(game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.Scope.Details"));
        }
        if (policy.hideName) {
            hiddenScopes.push(game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.Scope.Name"));
        }
        if (policy.hideModifiers) {
            hiddenScopes.push(game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.Scope.Modifiers"));
        }

        const controls = document.createElement("div");
        controls.className = "xjzl-detail-unlock-controls";

        if (hiddenScopes.length > 0) {
            const scopeHint = document.createElement("div");
            scopeHint.className = "xjzl-protected-scope-hint";
            scopeHint.textContent = game.i18n.format("XJZL.UI.Chat.ProtectedDetails.ScopeHint", {
                scope: hiddenScopes.join(" / ")
            });
            controls.append(scopeHint);
        }

        const button = document.createElement("button");
        button.type = "button";
        button.dataset.action = "unlockDetails";
        button.className = "xjzl-detail-unlock";
        const unlockLabelKey = (policy.hideName || policy.hideModifiers)
            ? "XJZL.UI.Chat.ProtectedDetails.UnlockAll"
            : "XJZL.UI.Chat.ProtectedDetails.Unlock";
        button.innerHTML = `<i class="fas fa-lock-open"></i> ${game.i18n.localize(unlockLabelKey)}`;
        controls.append(button);

        if (detailsBlocks.length > 0) {
            detailsBlocks[detailsBlocks.length - 1].insertAdjacentElement("afterend", controls);
        } else {
            const wrapper = content.querySelector(".card-content-wrapper") || content;
            wrapper.prepend(controls);
        }
    }

    /** GM 可对未领取的对抗补领结算，或核对已中断的结算。 */
    static _configureContestRecoveryAction(message, content) {
        const flags = message.flags?.["xjzl-system"];
        const state = flags?.state;
        if (!isActiveGM() || flags?.type !== "contest-request" || state?.isCompleted
            || !state?.attRoll || !state.defRoll) return;
        if (state.resolution?.status === "inProgress" && isContestOutcomeRunning(message.uuid)) return;

        const button = document.createElement("button");
        button.type = "button";
        if (["inProgress", "unknown"].includes(state.resolution?.status)) {
            if (content.querySelector('button[data-action="reviewContest"]')) return;
            button.dataset.action = "reviewContest";
            button.textContent = game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ReviewContestButton");
        } else if (!state.resolution?.status) {
            if (content.querySelector('button[data-action="resumeContest"]')) return;
            button.dataset.action = "resumeContest";
            button.textContent = game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ResumeContestButton");
        } else {
            return;
        }
        button.className = "btn-heal";
        content.append(button);
    }

    /**
     * 统一点击处理分发
     */
    static async _onChatCardAction(event, message) {
        event.preventDefault();
        const button = event.currentTarget;
        return ChatCardManager._dispatchChatCardAction(
            message.id,
            button.dataset.action,
            button.dataset.role || null,
            event.shiftKey ? "manualDamage" : (event.ctrlKey ? "manualInput" : "default"),
            { isShiftPressed: event.shiftKey, isCtrlPressed: event.ctrlKey }
        );
    }

    /** 原卡点击与共享 HUD 操作共用的消息重载和业务分发入口。 */
    static async _dispatchChatCardAction(messageId, action, role = null, intent = "default", modifiers = {}) {
        const message = game.messages.get(messageId);
        if (!canReadCard(message)) return false;
        const flags = message.flags["xjzl-system"] || {};
        const isShiftPressed = modifiers.isShiftPressed ?? ["manualDamage", "autoFail", "temporaryBonus"].includes(intent);
        const isCtrlPressed = modifiers.isCtrlPressed ?? intent === "manualInput";

        if (action !== "unlockDetails" && action !== "reviewContest" && action !== "resumeContest" && !hasCardButton(message, action, role)) return false;
        if (!await ChatCardManager._canExecuteCardAction(message, flags, action, role, isShiftPressed)) {
            const running = flags[getResolutionKey(action, isShiftPressed)]?.status === "inProgress";
            ui.notifications.warn(game.i18n.localize(running
                ? "XJZL.UI.Chat.OutcomeGuard.StillRunning"
                : "XJZL.UI.Chat.OutcomeGuard.Unavailable"));
            return false;
        }

        // 解锁只允许 GM 直接更新消息，不进入通用角色、物品和目标解析流程。
        if (action === "unlockDetails") {
            await ChatCardManager._onUnlockDetails(message);
            return true;
        }
        if (action === "resumeContest") return ChatCardManager._requestContestOutcome(message.uuid);
        if (action === "reviewContest") return ChatCardManager._reviewInterruptedContest(message, flags);

        // 优先拦截撤回请求
        if (action === "refundCost") {
            return ChatCardManager._withCardActionGuard(message, action, () => ChatCardManager._onRefundCost(message));
        }

        // 0. 特殊处理：撤销伤害不需要选中任何目标，也不需要攻击者（只需要数据回滚）
        if (action === "undoDamage") {
            return ChatCardManager._withCardActionGuard(message, action, () => ChatCardManager._undoDamage(message));
        }
        // 通用治疗工具的卡片同样只依赖消息中的撤销快照，不要求当前选中目标。
        if (action === "undoHealing") {
            return ChatCardManager._withCardActionGuard(message, action, () => ChatCardManager._undoHealing(message));
        }
        // 0. 特殊处理2：属性判定请求处理 (前置拦截)
        // 判定是防御者自己的行为，不需要攻击者或源物品参与
        if (action === "rollSave") {
            return ChatCardManager._rollSave(flags, message, isShiftPressed, isCtrlPressed);
        }

        // 0. 特殊处理3：对抗投掷处理 (前置拦截)
        if (action === "rollContest") {
            return ChatCardManager._onContestRoll(role, flags, message, isShiftPressed, isCtrlPressed);
        }

        // 1. 获取攻击者 (Speaker)
        // 对于防御请求卡，Speaker 可能是防御者自己，也可能是 GM
        const speaker = message.speaker;
        let attacker = null;
        if (speaker.token) attacker = game.actors.tokens[speaker.token];
        if (!attacker) attacker = game.actors.get(speaker.actor);

        if (!attacker) return ui.notifications.warn("无法找到发起攻击的角色。");

        // 0. 特殊处理4：濒死/死亡卡按钮 (前置拦截)
        // 投掷者是 Speaker 对应角色，不需要源物品与目标；若落入通用目标解析，
        // 点击时未选中任何 Token 会被兜底校验拦截，导致投掷被静默中止。
        if (action === "rollDeathSave" || action === "rollDisability") {
            if (action === "rollDeathSave") await ChatCardManager._rollDeathSave(attacker);
            else await rollDisabilityTable(attacker);
            return true;
        }

        // 注意：如果是 _onDefendFeint，这里的 actor 是防御者

        // 2. 获取源物品
        // 如果 flags 里没 ID (比如防御卡)，则可能不需要 item
        let item = null;
        // 处理普通攻击
        if (flags.actionType === "basic-attack") {
            // 构造虚拟 Item 对象
            // 满足后续 _applyDamage 对 item.name, item.img, item.actor 的调用需求
            const moveId = flags.moveId || "basic-attack";
            item = {
                id: "basic",
                name: "普通攻击",
                type: "basic",
                img: "icons/skills/melee/unarmed-punch-fist.webp", // 或者从 message flags 里取
                actor: attacker, // 重要：链接回攻击者
                system: {
                    // 构造一个数组，里面放一个 ID 匹配的虚拟招式
                    moves: [
                        {
                            id: moveId,
                            name: "普通攻击",
                            type: "basic",
                            damageType: flags.damageType || "waigong",
                            calculation: {}, //以此防止读取属性报错
                            effects: []      //以此防止读取特效报错
                        }
                    ]
                }
            };
        }
        // 常规逻辑：从数据库获取
        else if (flags.itemId && attacker) {
            item = attacker.items.get(flags.itemId);
        }

        // 3. 获取目标
        // 逻辑：如果历史有记录，强制使用历史记录
        // 只有当历史记录为空时 (说明 Roll 的时候没选目标)，才允许使用当前选中的目标
        let targets = [];
        const historyUuids = flags.targets || [];
        const actionType = flags.actionType || "attack"; // 获取我们在 Item.roll 里存的类型
        const hasResolvedTargetSelection = flags.targetSelectionResolved === true;

        // 防御请求(rollDefendFeint)不需要目标
        if (action === "rollDefendFeint") {
            const safeTargetKey = String(flags.targetUuid || "").replaceAll(".", "_");
            return ChatCardManager._withCardActionGuard(
                message,
                action,
                () => ChatCardManager._onDefendFeint(attacker, flags, message),
                `defense:${flags.originMessageId}:${safeTargetKey}:${flags.contestIndex || 1}`
            );
        }

        if (!item) return ui.notifications.warn("源物品数据已丢失。");
        if (action === "applyDamage" && isShiftPressed) {
            // 手动裁定使用重新选中的目标，不重放原卡整组伤害。
            return ChatCardManager._withCardActionGuard(
                message,
                action,
                () => ChatCardManager._handleManualDamage(attacker, item, flags, message),
                null,
                true
            );
        }

        // --- 核心目标获取逻辑 ---
        if (historyUuids.length > 0) {
            // A. 优先使用历史记录
            targets = historyUuids.map(uuid => fromUuidSync(uuid)).filter(a => a);
            // 注意：如果历史目标被删了，这里 targets 可能会变空
            if (hasResolvedTargetSelection && targets.length !== historyUuids.length) {
                return ui.notifications.warn(game.i18n.localize("XJZL.TargetSelection.TargetInvalid"));
            }
        }

        // B. 旧卡仍可回退当前选中；新卡的目标快照即使为空也不能读取后来改变的原生瞄准。
        if (!hasResolvedTargetSelection && targets.length === 0) {
            targets = Array.from(game.user.targets).map(t => t.document).filter(t => t);
        }

        // --- 智能后置目标判断 (Implicit Self) ---
        // 如果此时目标依然为空
        if (targets.length === 0) {

            // 情况 A: 治疗(applyHeal) 或 Buff(applyBuff/applyEffect)
            // 逻辑: 没选人 -> 默认给自己
            if (action === "applyHeal" || actionType === "buff") {
                // 如果 attacker 存在 (通常是 TokenDocument 或 Actor)
                if (attacker) {
                    // 统一转为 TokenDocument (如果 attacker 是 Actor，尝试找他在当前场景的 Token)
                    const selfToken = attacker.token || attacker.getActiveTokens()[0] || null;

                    if (selfToken) {
                        targets = [selfToken];
                        ui.notifications.info("未选择目标，默认对自身生效。");
                    } else if (attacker.uuid) {
                        // 如果实在没 Token，就传 Actor 本身 (applyHeal 支持 Actor)
                        targets = [attacker];
                        ui.notifications.info("未选择目标，默认对自身生效。");
                    }
                }
            }
            // 情况 B: 攻击 (applyDamage)
            // 逻辑: 没选人 -> 报错 (防止误伤自己)
            else if (action === "applyDamage" && actionType !== "buff") {
                return ui.notifications.warn("请先在场景中选中目标。");
            }
        }

        // 最后再次检查（防止上述补救措施也失败）
        if (targets.length === 0 && action !== "rollDefendFeint") {
            return ui.notifications.warn("无法确定生效目标。");
        }

        // === 分发逻辑 ===
        return ChatCardManager._withCardActionGuard(message, action, () => {
            if (action === "applyDamage") return ChatCardManager._applyDamage(attacker, item, flags, targets, message);
            if (action === "applyHeal") return ChatCardManager._applyHeal(attacker, item, flags, targets, message);
            return ChatCardManager._rollFeintContest(attacker, item, flags, targets, message, isShiftPressed);
        });
    }

    /** 每次分发均按最新文档重新验证角色所有权与卡片操作类型。 */
    static async _canExecuteCardAction(message, flags, action, role, shift = false) {
        if (action === "unlockDetails") return game.user.isGM;
        if (action === "resumeContest") {
            const state = flags.state || {};
            return Boolean(isActiveGM() && flags.type === "contest-request" && state.attRoll && state.defRoll
                && !state.isCompleted && !state.resolution?.status);
        }
        if (action === "reviewContest") {
            const state = flags.state || {};
            if (!isActiveGM() || isContestOutcomeRunning(message.uuid) || flags.type !== "contest-request" || !state.attRoll || !state.defRoll
                || state.isCompleted || !["inProgress", "unknown"].includes(state.resolution?.status)) return false;
            const confirmed = await foundry.applications.api.DialogV2.confirm({
                    window: { title: game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.Review") },
                    content: game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ContestReview"),
                    rejectClose: false
                });
            if (!confirmed) return false;
            const currentState = game.messages.get(message.id)?.flags?.["xjzl-system"]?.state;
            return Boolean(currentState && !currentState.isCompleted
                && currentState.resolution?.status === state.resolution.status);
        }
        if (action === "undoHealing" || action === "undoDamage") return game.user.isGM || message.isAuthor;

        const speaker = message.speaker || {};
        const actor = (speaker.token && game.actors.tokens[speaker.token]) || game.actors.get(speaker.actor);
        if (["refundCost", "rollDeathSave", "rollDisability"].includes(action)) return Boolean(actor?.isOwner);
        if (action === "rollContest") {
            if (!["attacker", "defender"].includes(role)) return false;
            const doc = await fromUuid(role === "attacker" ? flags.attackerUuid : flags.defenderUuid);
            const stateKey = role === "attacker" ? "attRoll" : "defRoll";
            return Boolean((doc?.actor || doc)?.isOwner && !flags.state?.[stateKey] && !flags.state?.isCompleted);
        }
        if (action === "rollSave" || action === "rollDefendFeint") {
            const doc = await fromUuid(flags.targetUuid);
            if (!(doc?.actor || doc)?.isOwner) return false;
            if (action === "rollDefendFeint") return Boolean(game.messages.get(flags.originMessageId));
        } else if (!actor?.isOwner || !Object.hasOwn(resolutionKeys, action)) {
            return false;
        }

        if (action === "rollFeintContest" && (flags.feintProcessed || flags.damageResolution?.status)) return false;
        const resolutionKey = getResolutionKey(action, shift);
        const pending = pendingMoveResolution(flags);
        if (pending && pending[0] !== resolutionKey) return false;
        const resolution = flags[resolutionKey];
        if (!resolution?.status) return true;
        if (resolution.status === "completed") return action === "applyDamage" && shift;
        if (!isActiveGM() || !["unknown", "inProgress"].includes(resolution.status)) return false;

        // HUD 只主动提示已知异常。GM 从原卡处理刷新后遗留的执行中状态时才查询一次执行端。
        const { status, startedBy } = resolution;
        if (await ChatCardManager._isResolutionExecutorActive(message, resolution, resolutionKey)) return false;
        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: { title: game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.Review") },
            content: game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.Retry"),
            rejectClose: false
        });
        const latest = game.messages.get(message.id);
        const current = latest?.flags?.["xjzl-system"]?.[resolutionKey];
        return confirmed && isActiveGM() && canReadCard(latest)
            && current?.status === status && current.startedBy === startedBy;
    }

    /** 查询执行者当前页面是否仍持有结算锁；刷新重连后旧锁不会保留。 */
    static async _isResolutionExecutorActive(message, resolution, resolutionKey) {
        if (resolution?.status !== "inProgress" || !resolution.startedBy) return false;
        const executor = game.users.get(resolution.startedBy);
        if (!executor?.active) return false;
        if (!resolutionKey) return true;
        if (executor.id === game.user.id) return ChatCardManager._isLocalResolutionRunning(message.id, resolutionKey);
        try {
            return Boolean(await xjzlSocket.executeAsUser(
                "isChatResolutionActive", executor.id, message.id, resolutionKey
            ));
        } catch (error) {
            console.warn("XJZL | 无法确认结算执行端状态，暂不允许恢复:", error);
            return true;
        }
    }

    /** Socket 查询入口只读取本客户端现有的结算互斥锁。 */
    static _isLocalResolutionRunning(messageId, resolutionKey) {
        const guardKey = {
            damageResolution: `${messageId}:applyDamage`,
            manualDamageResolution: `${messageId}:applyDamage`,
            healResolution: `${messageId}:applyHeal`,
            feintResolution: `${messageId}:rollFeintContest`,
            resolution: messageId
        }[resolutionKey];
        return Boolean(guardKey && ChatCardManager._settlingOutcomeMessages.has(guardKey));
    }

    /** 已进入写入阶段时无法安全重放整组目标，交给 GM 核对后再决定。 */
    static async _markInterrupted(message, action, shift = false) {
        const key = getResolutionKey(action, shift);
        if (!key || message.flags?.["xjzl-system"]?.[key]?.status !== "inProgress") return;
        ui.notifications.error(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.Interrupted"));
        await ChatCardManager._safeUpdateMessage(message, {
            [`flags.xjzl-system.${key}.status`]: "unknown"
        });
    }

    /** 将对抗结算和中断核对明确路由到活动 GM。 */
    static async _requestContestOutcome(messageUuid) {
        const activeGM = game.users.activeGM;
        if (!activeGM?.id) return false;
        return xjzlSocket.executeAsUser("claimContestOutcome", activeGM.id, messageUuid);
    }

    /** 在活动 GM 队列中关闭已核对的对抗请求，不重放后果。 */
    static async _reviewInterruptedContest(message, flags) {
        const state = flags.state || {};
        if (!isActiveGM() || flags.type !== "contest-request" || !state.attRoll || !state.defRoll
            || state.isCompleted || !["inProgress", "unknown"].includes(state.resolution?.status)) return false;
        const currentState = game.messages.get(message.id)?.flags?.["xjzl-system"]?.state;
        if (currentState?.isCompleted || currentState?.resolution?.status !== state.resolution.status) return false;
        const activeGM = game.users.activeGM;
        if (!activeGM?.id) return false;
        return xjzlSocket.executeAsUser("reviewContestOutcome", activeGM.id, message.uuid);
    }

    /** 按最新对抗状态重绘原卡，供投骰、补结算和核对共用。 */
    static async _refreshContestCard(messageOrUuid) {
        const message = typeof messageOrUuid === "string"
            ? game.messages.get(messageOrUuid) || await fromUuid(messageOrUuid)
            : messageOrUuid;
        const flags = message?.flags?.["xjzl-system"];
        if (!message || flags?.type !== "contest-request") return false;
        const [attacker, defender] = await Promise.all([
            fromUuid(flags.attackerUuid),
            fromUuid(flags.defenderUuid)
        ]);
        const content = await renderTemplate("systems/xjzl-system/templates/chat/request-contest.hbs", {
            ...(flags.config || {}),
            attackerName: attacker?.name || "发起者",
            defenderName: (flags.targetTokenUuid && fromUuidSync(flags.targetTokenUuid)?.name) || defender?.name || "对抗者",
            attackerImg: attacker?.img,
            defenderImg: defender?.img,
            flags
        });
        await ChatCardManager._safeUpdateMessage(message, { content });
        return true;
    }

    /** 对抗配置只有当前胜负自动后果时才必须由 GM 接收。 */
    static _hasContestAutomation(flags, winner) {
        const outcomeKey = winner === "attacker" ? "win" : "lose";
        const outcome = flags.config?.outcome?.[outcomeKey];
        return Boolean(outcome && ["selfEffect", "targetEffect", "selfRecovery", "targetDamage", "selfDamage"]
            .some(key => Array.isArray(outcome[key]) ? outcome[key].length > 0 : Boolean(outcome[key])));
    }

    /** 对同一客户端的重复结算加锁；不作为跨客户端原子保证。 */
    static async _withCardActionGuard(message, action, callback, guardKey = null, shift = false) {
        const key = guardKey || `${message.id}:${action}`;
        if (ChatCardManager._settlingOutcomeMessages.has(key)) {
            ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ContestSettling"));
            return false;
        }
        ChatCardManager._settlingOutcomeMessages.add(key);
        try {
            return (await callback()) !== false;
        } catch (error) {
            await ChatCardManager._markInterrupted(message, action, shift);
            throw error;
        } finally {
            ChatCardManager._settlingOutcomeMessages.delete(key);
        }
    }

    /**
     * 将单条自动卡片的受保护信息永久解锁给所有可见用户。
     * 派生子卡以主卡的解锁状态为准，并尽力同步持久化已存在子卡，防止主卡被删后重载恢复锁定。
     * @param {ChatMessage} message 需要解锁的聊天消息；调用者必须是 GM。
     */
    static async _onUnlockDetails(message) {
        if (!game.user.isGM) {
            ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.GMOnlyUnlock"));
            return;
        }

        const access = message.flags?.["xjzl-system"]?.detailAccess;
        if (access?.state !== "locked") return;

        await message.update({ "flags.xjzl-system.detailAccess.state": "unlocked" });

        const linkedMessages = Array.from(game.messages ?? []).filter(entry => {
            if (!entry || entry.id === message.id) return false;
            const entryFlags = entry.flags?.["xjzl-system"];
            return entryFlags?.originMessageId === message.id
                && entryFlags?.detailAccess?.followUp
                && entryFlags?.detailAccess?.state === "locked";
        });
        if (linkedMessages.length > 0) {
            const results = await Promise.allSettled(
                linkedMessages.map(entry => entry.update({ "flags.xjzl-system.detailAccess.state": "unlocked" }))
            );
            for (const result of results) {
                if (result.status === "rejected") {
                    console.warn("XJZL | 同步关联子卡解锁状态失败。", result.reason);
                }
            }
        }

        ui.notifications.info(game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.UnlockedNotice"));
    }

    /**
     * 主卡解锁后在本地重绘关联的派生子卡，并通知 HUD 刷新标题摘要。
     * @param {ChatMessage} message 已更新的聊天消息。
     * @param {object} changed 本次变更数据。
     */
    static onUpdateChatMessage(message, changed) {
        if (foundry.utils?.getProperty?.(changed, "flags.xjzl-system.detailAccess.state") !== "unlocked") return;
        for (const entry of game.messages ?? []) {
            if (!entry || entry.id === message.id) continue;
            const entryFlags = entry.flags?.["xjzl-system"];
            if (entryFlags?.originMessageId !== message.id || !entryFlags?.detailAccess?.followUp) continue;
            globalThis.ui?.chat?.updateMessage?.(entry);
            Hooks.callAll("xjzl.chatActionUpdated", entry.id);
        }
    }

    /* -------------------------------------------- */
    /*  本地防重复点击 (Local Duplicate Guard)      */
    /* -------------------------------------------- */

    /**
     * 本地防重复点击的进行中标记：豁免卡存消息 ID（覆盖检定到后果结算全程），
     * 对抗卡另存 `${messageId}:${role}` 键拦截同一方连点，双方各自投掷互不影响。
     * 只做本地重复点击保护，不承诺跨客户端唯一执行：不同客户端同时点击仍可能重复结算。
     */
    static _settlingOutcomeMessages = new Set();

    /* -------------------------------------------- */
    /*  核心结算逻辑 (Resolution Logic)             */
    /* -------------------------------------------- */

    /**
     * 解析聊天卡记录的实际施展动作，并为缺失 castAction 的旧聊天卡提供历史兜底映射。
     * @param {Object|null|undefined} flags 消息 flags["xjzl-system"]
     * @param {Object|null} [move=null] 已解析的招式对象
     * @returns {String|null} 标准施展动作枚举 key，或无动作来源时返回 null
     */
    static resolveCardCastAction(flags, move = null) {
        if (flags?.castAction === null) return null;
        if (typeof flags?.castAction === "string" && flags.castAction.trim() !== "") {
            return normalizeCastAction(flags.castAction, null);
        }
        if (flags?.moveId === "creature-attack") return null;
        if (flags?.moveId === "opportunity-attack") return "reaction";
        if (flags?.moveId === "basic-attack") return "minor";
        return normalizeCastAction(move?.actionCost, "major");
    }

    /**
     * 辅助：解析命中结果 (含 CHECK 脚本和补骰)
     * 特性：检测是否需要补骰 -> 弹窗让玩家投 -> 更新消息 -> 返回结果
     */
    static async _resolveHitRoll(attacker, item, flags, targets, message) {
        // =====================================================
        // 0. 【拦截】读取已锁定的结果
        // =====================================================
        // 检查这张卡片是否已经有了“最终裁定结果”
        // 注意：这里读取的是 message 自身的 flag，而不是传入的 flags 参数
        // 我们存的是 Array，取出来转回 Object Map 以供后续代码使用
        const lockedArray = message.getFlag("xjzl-system", "finalResolvedHit");

        if (lockedArray && Array.isArray(lockedArray)) {
            // 如果存在，直接返回，不再执行任何脚本、弹窗或后续逻辑
            // 哪怕 targets 变了，也只返回第一次计算时的那批结果
            const restoredResults = {};
            lockedArray.forEach(entry => {
                // 解构取出 uuid，剩下的作为结果数据
                const { uuid, ...data } = entry;
                restoredResults[uuid] = data;
            });
            return restoredResults;
        }
        // =====================================================
        // 1. 基础数据准备 (Common Data)
        // =====================================================
        const damageType = flags.damageType || "waigong";
        // 如果 flags.moveType 是 counter，或者 damageType 不属于内外功，则不需要检定
        const isCounter = flags.moveType === "counter"; // 读取你新加的 flag
        const isValidDamage = ["waigong", "neigong"].includes(damageType);
        // 读取全局必中标记
        const isGlobalForceHit = flags.forceHit || false;
        const isGlobalAlwaysHit = flags.alwaysHit || false;
        // 野兽攻击：复用普攻管线，虚拟招式 moveId 为 "creature-attack"
        // 野兽无论何种伤害类型都先过命中检定（与人物"非内外功必中"的语义不同）
        const isCreatureAttack = flags.moveId === "creature-attack";
        // 反击(Counter) 或 非内外功招式 不需要投骰子比对闪避；野兽攻击即使非内外功类型也需要检定
        const needsCheck = (isValidDamage || isCreatureAttack) && !isCounter && !isGlobalForceHit;


        // 提前计算公共加值 (修复 ReferenceError 的关键)
        const hitMod = (damageType === "waigong" ? attacker.system.combat.hitWaigongTotal : attacker.system.combat.hitNeigongTotal);
        const manualBonus = flags.attackBonus || 0;
        const scriptGlobalHit = flags.scriptBonusHit || 0; // ATTACK 脚本修正
        // 汇总：全局命中修正
        const globalHitMod = hitMod + manualBonus + scriptGlobalHit;
        // 获取基础虚招值 (已包含 ATTACK 脚本修正，因为 roll 里存的是 calcResult.feint)
        const globalFeintBase = flags.feint || 0;
        // =====================================================
        // 1.5 安全获取骰子数据 (修正必中读取rolljson失败直接返回的问题)
        // =====================================================
        let d1 = "-"; // 默认值，用于必中情况显示
        let d2 = null;
        let isNativeDouble = false;// 标记：是否本来就是双骰
        // 只有在需要检定时，才去解析 rollJSON
        if (needsCheck) {
            // 如果需要检定但没有数据，说明出错了
            if (!flags.rollJSON) {
                console.error("XJZL | 命中检定需要 rollJSON 但数据缺失！");
                return null;
            }
            const baseRoll = Roll.fromData(flags.rollJSON);

            // D1: 第一个骰子 (永远存在)
            d1 = baseRoll.terms[0].results[0].result;

            // D2: 获取第二个骰子 (可能来自 2d20，也可能来自之前的补骰)
            d2 = null;
            if (baseRoll.terms[0].results.length > 1) {
                // 情况 A: 初始 Roll 就是 2d20
                d2 = baseRoll.terms[0].results[1].result;
                isNativeDouble = true;
            } else if (flags.supplementalDie !== undefined && flags.supplementalDie !== null) {
                // 情况 B: 初始 Roll 是 1d20，但 flag 里有补骰记录
                d2 = flags.supplementalDie;
            }
        }


        // =====================================================
        // 2. 预计算目标优劣势状态 (Pre-Calculate States)
        // =====================================================
        // 我们需要知道到底有没有人导致“优/劣势”，从而决定是否需要补骰
        const targetStates = new Map();
        let needsSupplemental = false;
        let hasNewTargets = false; // 标记是否有新目标参与计算

        const ctx = flags.contextLevel || {};
        const selfLevel = ctx.selfLevel || 0; // 读取数值等级
        const selfFeintLevel = ctx.selfFeintLevel || 0; // 虚招等级

        // 获取攻击者基础被动 (用于重算)
        const s = attacker.xjzlStatuses || {};
        const baseIgnoreBlock = s.ignoreBlock || false;
        const baseIgnoreDefense = s.ignoreDefense || false;
        const baseIgnoreStance = s.ignoreStance || false;

        const checkContestRollCache = new Map();
        for (const target of targets) {
            const uuid = target.uuid;
            const safeKey = uuid.replaceAll(".", "_");
            const targetActor = target.actor || target;
            if (!targetActor) continue;

            // A. 如果有缓存结果，直接跳过计算 (但在最终结算时直接用)
            if (flags.targetsResultMap?.[safeKey]) continue;

            // 只要进入这里，说明有新目标
            hasNewTargets = true;
            // B. 现场计算优劣势 (跑 CHECK 脚本)
            // const checkContext = { target: targetActor, flags: { grantAdvantage: false, grantDisadvantage: false } };
            const move = item.system.moves.find(m => m.id === (flags.moveId || "basic-attack"));
            const checkContext = {
                target: targetActor,
                attacker: attacker,    // 攻击者 (脚本中既可以用 args.actor 也可以用 args.attacker)
                item: item,            // 来源物品 (可能是实体Item，也可能是虚拟构造的Basic Attack对象)
                move: move,            // 具体招式数据
                // 卡片创建时持久化的出招阶段 flags 快照（只读），与 roll 时 check 读到的内容一致
                scriptFlags: flags.scriptFlags || {},
                flags: {
                    grantLevel: 0,
                    grantFeintLevel: 0,  // 虚招修正
                    targetKanpoLevel: 0, // 当前动作给予目标看破检定的层级修正
                    ignoreBlock: false,
                    ignoreDefense: false,
                    ignoreStance: false,
                    ignoreDodge: false,
                    critThresholdMod: 0, // 允许 CHECK 脚本针对特定目标修改暴击阈值
                    forceCrit: false,    // 允许 CHECK 脚本针对特定目标强制暴击
                    grantHit: 0,      // 针对此人的命中修正
                    grantFeint: 0,    // 针对此人的虚招修正
                    forceHit: false,   //必中标记
                    alwaysHit: false   //必定命中，和上个参数的区别是这个不会跳过投掷，可以暴击
                }
            }; //换成优劣势计数

            if (!isCreatureAttack) {
                const cardCastAction = ChatCardManager.resolveCardCastAction(flags, move);
                // 普攻聊天卡用 flags.actionType = "basic-attack" 区分卡片类型，脚本侧统一按 "attack" 对齐。
                const checkActionType = flags.actionType === "basic-attack" ? "attack" : (flags.actionType || "attack");
                // 出招时武器快照（随卡片持久化，只读），不可枚举注入避免顶层 weapon 与脚本冲突
                Object.defineProperty(checkContext, "actionType", {
                    value: checkActionType,
                    enumerable: false,
                    configurable: true
                });
                Object.defineProperty(checkContext, "_contestRollCache", {
                    value: checkContestRollCache,
                    enumerable: false
                });
                injectWeaponArg(checkContext, flags.weapon ?? null);
                injectCastActionArgs(checkContext, cardCastAction);
                injectCastIdArg(checkContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
                await attacker.runScripts(SCRIPT_TRIGGERS.CHECK, checkContext, move);
            }

            // 合并逻辑 (Base OR Script)
            let finalIgnoreBlock = baseIgnoreBlock || checkContext.flags.ignoreBlock;
            let finalIgnoreDefense = baseIgnoreDefense || checkContext.flags.ignoreDefense;
            let finalIgnoreStance = baseIgnoreStance || checkContext.flags.ignoreStance;

            // 强制修正趁虚而入
            // 这样即使是重算（没有缓存），也能保证无视架招生效
            if (flags.moveId === "opportunity-attack") {
                finalIgnoreBlock = true;
                finalIgnoreStance = true;
            }

            // --- 1. 计算命中优劣势 (Attack State) ---
            let attackState = 0;
            // 只有需要检定的招式才计算命中优劣
            if (needsCheck) {
                // 1. 目标给予 (当前时刻)
                const targetGrant = targetActor.xjzlStatuses?.grantAttackLevel || 0;
                // 2. 脚本临时修正
                const scriptGrant = checkContext.flags.grantLevel || 0;
                // 汇总
                const totalLevel = selfLevel + targetGrant + scriptGrant;

                if (totalLevel > 0) attackState = 1;
                else if (totalLevel < 0) attackState = -1;
            }

            // --- 2. 计算虚招优劣势 (Feint State) ---
            // 即使是必中招式，如果它是虚招，也需要这个状态
            const targetFeintGrant = targetActor.xjzlStatuses?.defendFeintLevel || 0;
            const scriptFeintGrant = checkContext.flags.grantFeintLevel || 0;
            const totalFeintLevel = selfFeintLevel + targetFeintGrant + scriptFeintGrant;

            let feintState = 0;
            if (totalFeintLevel > 0) feintState = 1;
            else if (totalFeintLevel < 0) feintState = -1;

            targetStates.set(uuid, {
                attackState: attackState,
                feintState: feintState,
                ignoreBlock: finalIgnoreBlock,
                ignoreDefense: finalIgnoreDefense,
                ignoreStance: finalIgnoreStance,
                ignoreDodge: Boolean(checkContext.flags.ignoreDodge),
                critThresholdMod: checkContext.flags.critThresholdMod || 0,
                forceCrit: checkContext.flags.forceCrit || false,
                grantHit: checkContext.flags.grantHit || 0,
                grantFeint: checkContext.flags.grantFeint || 0,
                // 新目标也必须生成同样的延迟看破快照，避免发卡后选目标时丢失修正。
                targetKanpoLevel: checkContext.flags.targetKanpoLevel || 0,
                forceHit: checkContext.flags.forceHit || false, // 存储单目标必中
                alwaysHit: checkContext.flags.alwaysHit || false
            });
            // 如果该目标是必中(forceHit)，那么即使 needsCheck=true (全局非必中)，也不需要对他进行补骰
            const isTargetForceHit = checkContext.flags.forceHit || false;
            // 关键判断：如果状态不平，且没有 D2，则需要补骰
            if (needsCheck && !isTargetForceHit && attackState !== 0 && d2 === null) {
                needsSupplemental = true;
            }
        }

        // =====================================================
        // 3. 交互式补骰 (Interactive Supplemental Roll)
        // =====================================================
        if (needsSupplemental) {
            const confirm = await foundry.applications.api.DialogV2.confirm({
                window: { title: "补投检定", icon: "fas fa-dice-d20" },
                content: `<p>部分目标的当前状态导致攻击具有 <b>优势</b> 或 <b>劣势</b>。</p>
                        <p>需要补投一个 <b>d20</b> 来进行最终裁定。</p>`,
                ok: { label: "投掷" },
                rejectClose: false
            });

            if (!confirm) return null; // 玩家取消，中断流程

            // 投掷 D2
            const r = await new Roll("1d20").evaluate();
            d2 = r.total;
            if (game.dice3d) game.dice3d.showForRoll(r, game.user, true);

            // 异步更新消息 (持久化 D2)
            await ChatCardManager._safeUpdateMessage(message, { "flags.xjzl-system.supplementalDie": d2 });
        }

        // =====================================================
        // 4. 发送结果汇总卡片 (New Targets Summary)
        // =====================================================

        // 只要有新目标参与计算，或者进行了补骰，就发送汇总卡片
        // 这样玩家就能看到新选中的这些人到底中没中
        if (needsSupplemental || hasNewTargets) {
            // --- 生成补骰结果卡片 (预览) ---
            let resultListHtml = "";

            for (const target of targets) {
                const uuid = target.uuid;
                const safeKey = uuid.replaceAll(".", "_");
                // 如果是旧缓存，跳过显示（因为已经在之前的卡片里显示过了）
                // 这里我们只显示本次新计算的目标
                if (flags.targetsResultMap?.[safeKey]) continue;

                const tActor = target.actor || target;
                if (!tActor) continue;

                const displayName = target.name || tActor.name;

                // 复用计算逻辑 (局部)
                const states = targetStates.get(uuid) || { attackState: 0, feintState: 0, targetKanpoLevel: 0 }; // 读取刚才算的状态
                const state = states.attackState;

                // --- 命中判定逻辑 ---
                let stateLabel = "-";
                let displayTotal = "-";
                let dodge = "-";
                let isHit = true; // 默认为中 (针对反击等)
                let color = "green";
                let label = "必中";
                const isTargetForceHit = states.forceHit;
                if (needsCheck && !isTargetForceHit) {
                    let finalDie = d1;
                    stateLabel = "平";

                    if (state === 1) { finalDie = Math.max(d1, d2); stateLabel = "优"; }
                    else if (state === -1) { finalDie = Math.min(d1, d2); stateLabel = "劣"; }

                    // 公式: 最终骰子 + 全局修正 + 目标修正
                    const targetHitMod = states.grantHit || 0;
                    const total = finalDie + globalHitMod + targetHitMod;
                    dodge = states.ignoreDodge ? 0 : (tActor.system.combat.dodgeTotal ?? 10);
                    displayTotal = total

                    // 判定命中 (含20必中/1必失)
                    if (finalDie === 20) {
                        isHit = true;
                    } else if (isGlobalAlwaysHit || states.alwaysHit) {
                        isHit = true;
                    } else if (finalDie === 1) {
                        isHit = false;
                    } else {
                        isHit = total >= dodge;
                    }

                    color = isHit ? "green" : "red";
                    label = isHit ? "命中" : "未中";
                }

                resultListHtml += `
                    <li style="display:flex; justify-content:space-between; font-size:0.9em; border-bottom:1px dashed #eee;">
                        <span>${displayName}</span>
                        <span>
                            <span style="color:#666;">[${stateLabel}]</span> 
                            ${displayTotal} vs ${dodge} 
                            <b style="color:${color};">(${label})</b>
                        </span>
                    </li>`;
            }
            // --- 优化标题显示 ---
            let headerHtml = "";
            // 发送卡片
            if (needsSupplemental) {
                // 场景：刚刚现投了一个补骰
                headerHtml = `补骰: <span style="font-weight:bold; color:var(--xjzl-gold); font-size:1.4em;">${d2}</span> <span style="font-size:0.8em; color:#666;">(原始: ${d1})</span>`;
            } else if (d2 !== null) {
                // 场景：不需要现投，但使用了 D2 (可能是原生双骰，也可能是历史补骰)
                const sourceText = isNativeDouble ? "双骰取值" : "历史补骰";
                headerHtml = `${sourceText} <span style="font-size:0.8em; color:#666;">(D1:${d1} / D2:${d2})</span>`;
            } else if (!needsCheck) {
                headerHtml = `无需检定 <span style="font-size:0.8em; color:#666;">(必中)</span>`;
            } else {
                // 场景：普通单骰
                headerHtml = `结算结果 <span style="font-size:0.8em; color:#666;">(D20: ${d1})</span>`;
            }
            if (resultListHtml) {
                ChatMessage.create({
                    author: game.user.id,
                    speaker: ChatMessage.getSpeaker({ actor: attacker }),
                    flavor: "命中结算详情",
                    content: `
                    <div class="xjzl-chat-card">
                        <div class="card-content-wrapper">
                            <div style="font-size:1.1em; text-align:center; padding:5px; border-bottom:1px solid #ccc;">
                                ${headerHtml}
                            </div>
                            <ul style="list-style:none; padding:5px; margin:0;">
                                ${resultListHtml}
                            </ul>
                        </div>
                    </div>`
                });
            }
        }

        // =====================================================
        // 5. 计算最终结果 (Final Resolution)
        // =====================================================
        const results = {};

        for (const target of targets) {
            const uuid = target.uuid;
            const safeKey = uuid.replaceAll(".", "_");
            const targetActor = target.actor || target;
            if (!targetActor) continue;

            // A. 已缓存目标在出招时已经完成逐目标判定；补骰只服务于本次新增目标。
            // 保留缓存也能避免重复执行 CHECK 脚本，并防止其快照字段在默认状态下丢失。
            const cached = flags.targetsResultMap?.[safeKey];
            if (cached) {
                results[uuid] = cached;
                continue;
            }

            // B. 确定最终使用的骰子 (Final Die)
            const states = targetStates.get(uuid) || {
                attackState: 0,
                feintState: 0,
                targetKanpoLevel: 0,
                forceHit: false
            };
            const state = states.attackState;
            const isTargetForceHit = states.forceHit;
            let finalDie = d1;
            let isHit = true;
            let total = 0;
            // 计算最终虚招值 (全局基础 + 目标修正)
            const finalFeint = globalFeintBase + (states.grantFeint || 0);
            if (needsCheck && !isTargetForceHit) {
                // 此时 d2 一定就位 (除非 state=0 或者用户取消了)
                if (state === 1 && d2 !== null) finalDie = Math.max(d1, d2);
                else if (state === -1 && d2 !== null) finalDie = Math.min(d1, d2);

                // C. 计算数值（与出招缓存及预览卡片一致：基础 + 手动 + 全局脚本 + 该目标脚本加值）
                total = finalDie + globalHitMod + (states.grantHit || 0);
                const dodge = states.ignoreDodge ? 0 : (targetActor.system.combat.dodgeTotal ?? 10);

                // D. 判定命中
                // 规则：20必中，1必失
                if (finalDie === 20) {
                    isHit = true;
                } else if (finalDie === 1) {
                    isHit = false;
                } else {
                    isHit = total >= dodge;
                }
            } else {
                // 全局必中 OR 单体必中
                isHit = true;
                finalDie = "-";
                total = 0; // 或者标识符
            }

            results[uuid] = {
                isHit: isHit,
                total: total, //total为0且isHit为true说明是不需要判断的必中攻击
                dieUsed: needsCheck ? finalDie : "-", // 这里的 Key 改为 dieUsed 比较明确
                stateLabel: state === 1 ? "优" : (state === -1 ? "劣" : "平"),
                feintState: states.feintState,
                ignoreBlock: states.ignoreBlock,
                ignoreDefense: states.ignoreDefense,
                ignoreStance: states.ignoreStance,
                critThresholdMod: states.critThresholdMod || 0,
                forceCrit: states.forceCrit || false,
                finalFeint: finalFeint,
                targetKanpoLevel: states.targetKanpoLevel ?? 0,
                forceHit: isTargetForceHit
            };
        }

        // 将计算出的 results 写入 Message Flag
        // 将 Results 对象转换为 Array，避免 Key 中包含 '.' 导致数据库存储为嵌套对象
        // 格式转换: { "Scene.x.Token.y": { isHit: true } } -> [ { uuid: "Scene.x.Token.y", isHit: true } ]
        const resultsArray = Object.entries(results).map(([uuid, res]) => ({
            uuid: uuid,
            ...res
        }));
        // 使用 setFlag 是原子操作，它会自动触发 update
        // 这一步之后，下次再调用这个函数，就会在第 0 步直接返回这个 results
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.finalResolvedHit": resultsArray
        });
        return results;
    }

    /* -------------------------------------------- */
    /*  虚招对抗 (Feint Contest)             */
    /* -------------------------------------------- */

    /** 仅在恢复中断的虚招时补查一次聊天记录，覆盖已发卡但尚未写入轮次记录的情况。 */
    static _sentFeintRequests(message, flags) {
        const sent = new Set();
        if (!["unknown", "inProgress"].includes(flags.feintResolution?.status)) return sent;
        for (const entry of Object.values(flags.feintRequestLedger || {})) {
            if (entry.status === "sent") sent.add(entry.requestId);
        }
        for (const card of game.messages.contents) {
            const request = card.flags?.["xjzl-system"];
            if (request?.originMessageId === message.id && request.feintRequestId) sent.add(request.feintRequestId);
        }
        return sent;
    }

    /**
     * 执行虚招对抗流程
     * 1. 复核命中 -> 2. 攻方投掷(仅一次) -> 3. 发送防御请求
     */
    static async _rollFeintContest(attacker, item, flags, targets, message, isShiftPressed = false) {
        // 如果标记显示已经处理过，直接提示并退出
        if (flags.feintProcessed) {
            ui.notifications.warn("该虚招对抗请求已处理完毕，请勿重复点击。");
            return false;
        }
        // 1. 命中复核 (包含潜在的补骰交互)
        // 这会返回一个 Map: { uuid: { isHit: true/false, ... } }
        const hitResults = await this._resolveHitRoll(attacker, item, flags, targets, message);

        // 如果返回 null，说明在补骰阶段玩家点击了取消，中断流程
        if (!hitResults) return false;

        // 1.5 双虚招探测: 仅当招式带 doubleFeint 标记时执行两轮对抗，其余招式保持原有单轮逻辑不变
        const feintMove = item?.system?.moves?.find(m => m.id === flags.moveId);
        const isDoubleFeint = feintMove?.doubleFeint === true;

        // const feintVal = flags.feint || 0; //每个人可能有不同的虚招，不读取这里的全局值了
        const alreadyRequested = flags.feintRequestSent || [];
        // 临时存储预筛选出来的有效目标，避免直接循环时无法判断是否需要投骰子
        const validTargetsToRequest = [];
        const skippedLog = []; // 用于记录无需对抗的目标及其原因

        let needsTwoDice = false; // 是否需要投掷 2 个骰子

        for (const target of targets) {
            const uuid = target.uuid;
            // 获取 Actor (TokenDocument 不包含 system 数据，必须取 actor)
            const targetActor = target.actor || target;
            if (!targetActor) continue;

            // 获取显示名称：优先用 Token 名字
            const displayName = target.name || targetActor.name;

            // A. 防刷检查：如果已经给这个人发过卡了，直接跳过
            if (alreadyRequested.includes(uuid)) {
                // 可选：提示一下用户
                // ui.notifications.info(`已经向 ${target.name} 发送过请求了。`);
                // skippedLog.push({ name: targetActor.name, reason: "已请求" });
                continue;
            }

            // B. 命中检查
            const res = hitResults[uuid];
            if (res && !res.isHit) {
                // ui.notifications.warn(`${target.name} 闪避了攻击，无需对抗。`);
                skippedLog.push({ name: displayName, reason: "已闪避" });  //改为在卡片里提醒
                continue;
            }

            // C. 架招检查
            if (!targetActor.system.martial.stanceActive) {
                // ui.notifications.info(`${target.name} 未开启架招。`);
                skippedLog.push({ name: displayName, reason: "未开启架招。" });
                continue;
            }

            // D. 检查该目标的虚招优劣势 (从结果中直接读取)
            // res.feintState 在 Item.roll 阶段已计算并存入 targetsResultMap
            if (res.feintState !== 0) {
                needsTwoDice = true;
            }

            // 每个目标可能存在不同的虚招值，如果 res 里没有 finalFeint，则降级使用全局 flags.feint
            const targetFeintVal = (res.finalFeint !== undefined) ? res.finalFeint : (flags.feint || 0);

            // 存入待处理列表
            validTargetsToRequest.push({
                uuid: uuid,
                actor: targetActor,
                target: target, // 保留原始target对象以获取纹理
                displayName: displayName,
                feintState: res.feintState || 0,
                targetKanpoLevel: res.targetKanpoLevel || 0,
                finalFeintVal: targetFeintVal
            });
        }

        // Shift+点击：为本次虚招对抗附加临时虚招值加成（可为负）。
        // 场景：招式结算后才能确定结果的对抗（如生财有道的[交易]对抗）获胜后，
        // 此时面板虚招已固化，由攻击者在此手动补入加成再进行看破对抗。
        let manualBonus = Number(flags.feintManualBonus) || 0;
        if (isShiftPressed && validTargetsToRequest.length > 0 && !Number.isFinite(flags.feintManualBonus)) {
            const bonus = await foundry.applications.api.DialogV2.prompt({
                window: { title: "临时虚招加成", icon: "fas fa-hand-fist" },
                content: `<p>为本次虚招对抗输入额外的虚招值加成（可为负数）：</p>
                          <input type="number" name="feintBonus" value="0" style="text-align:center; width:60%;"/>`,
                ok: { callback: (event, button) => parseInt(button.form.elements.feintBonus.value) || 0 },
                rejectClose: false
            });
            if (bonus === null) return false;
            manualBonus = bonus;
            await ChatCardManager._safeUpdateMessage(message, {
                "flags.xjzl-system.feintManualBonus": manualBonus
            });
        }
        if (manualBonus) {
            for (const entry of validTargetsToRequest) entry.finalFeintVal += manualBonus;
            ui.notifications.info(`本次虚招对抗附加虚招值 ${manualBonus >= 0 ? "+" : ""}${manualBonus}`);
        }

        // 准备更新到 message 的数据对象
        const updateData = {};
        const newlyRequested = validTargetsToRequest.map(target => target.uuid);

        if (validTargetsToRequest.length > 0) {
            // 双虚招: 两轮各自独立投骰并各发一张看破请求卡 (单轮时保持原有逻辑，只投一次、发一张)
            const contestCount = isDoubleFeint ? 2 : 1;
            const sent = ChatCardManager._sentFeintRequests(message, flags);
            await ChatCardManager._safeUpdateMessage(message, {
                "flags.xjzl-system.feintResolution": { status: "inProgress", startedBy: game.user.id }
            });
            for (let contestIdx = 1; contestIdx <= contestCount; contestIdx++) {
                const roundUpdates = {};
                let roundRoll = game.messages.get(message.id).flags["xjzl-system"]?.feintRoundRolls?.[contestIdx];
                if (!roundRoll) {
                    let d1 = 0;
                    let d2 = null;
                    if (needsTwoDice) {
                        // 优势或劣势：一次性投 2d20，生成合并动画
                        const r = await new Roll("2d20").evaluate();
                        if (game.dice3d) game.dice3d.showForRoll(r, game.user, true);

                        // 提取结果
                        d1 = r.terms[0].results[0].result;
                        d2 = r.terms[0].results[1].result;
                    } else {
                        // 普通：投 1d20
                        const r = await new Roll("1d20").evaluate();
                        if (game.dice3d) game.dice3d.showForRoll(r, game.user, true);

                        d1 = r.total;
                    }
                    roundRoll = { d1, d2 };
                    await ChatCardManager._safeUpdateMessage(message, {
                        [`flags.xjzl-system.feintRoundRolls.${contestIdx}`]: roundRoll
                    });
                }
                const { d1, d2 } = roundRoll;

                // 3. 遍历有效目标发送请求
                for (const tData of validTargetsToRequest) {
                    const {
                        uuid,
                        actor: targetActor,
                        target,
                        displayName,
                        feintState,
                        targetKanpoLevel,
                        finalFeintVal
                    } = tData;

                    const safeTargetKey = uuid.replaceAll(".", "_");
                    const requestId = `${message.id}:${safeTargetKey}:${contestIdx}`;
                    roundUpdates[`flags.xjzl-system.feintRequestLedger.${safeTargetKey}_${contestIdx}`] = { status: "sent", requestId };
                    if (sent.has(requestId)) continue;

                    // 计算针对该目标的最终点数
                    let finalDie = d1;
                    let rollDisplay = `${d1}`;

                    if (feintState === 1 && d2 !== null) {
                        finalDie = Math.max(d1, d2);
                        rollDisplay = `优势(${d1}, ${d2}) ➔ <b>${finalDie}</b>`;
                    } else if (feintState === -1 && d2 !== null) {
                        finalDie = Math.min(d1, d2);
                        rollDisplay = `劣势(${d1}, ${d2}) ➔ <b>${finalDie}</b>`;
                    }

                    const attackTotal = finalDie + finalFeintVal;

                    // 获取头像
                    const imgPath = targetActor.img || target.texture?.src;

                    // D. 渲染并发送防御请求卡
                    const templateData = {
                        attackerName: attacker.name,
                        targetName: displayName,
                        targetImg: imgPath,
                        rollTotal: rollDisplay,
                        feintVal: finalFeintVal,
                        attackTotal: attackTotal,
                        targetUuid: uuid,
                        originMessageId: message.id,
                        // 双虚招时标注第几轮，供请求卡显示 (单轮不传，保持旧卡片结构)
                        ...(isDoubleFeint ? { contestIndex: contestIdx } : {})
                    };

                    const content = await renderTemplate(
                        "systems/xjzl-system/templates/chat/request-defense.hbs",
                        templateData
                    );

                    const followUpAccess = createFollowUpModifierAccess(flags.detailAccess);
                    const created = await ChatMessage.create({
                        author: game.user.id,
                        speaker: ChatMessage.getSpeaker({ actor: targetActor }),
                        content: content,
                        flags: {
                            "xjzl-system": {
                                type: "defense-request",
                                targetUuid: uuid,
                                attackTotal: attackTotal,
                                originMessageId: message.id,
                                targetKanpoLevel: targetKanpoLevel,
                                feintRequestId: requestId,
                                ...(followUpAccess ? { detailAccess: followUpAccess } : {}),
                                // 双虚招标记: 供结果回写时按轮次存储与防重 (单轮不传，保持旧行为)
                                ...(isDoubleFeint ? { contestIndex: contestIdx, doubleFeint: true } : {})
                            }
                        }
                    });
                    if (!created) throw new Error(`看破请求卡创建失败 [${requestId}]`);
                }
                // 每轮合并写入，最后一轮与完成标记一起保存。
                if (contestIdx === contestCount) Object.assign(updateData, roundUpdates);
                else await ChatCardManager._safeUpdateMessage(message, roundUpdates);
            }
        }
        // 4. 发送“忽略名单”汇总卡片 (公开消息)
        // 无论有没有有效目标，只要有被忽略的（比如闪避了），都显示出来
        if (skippedLog.length > 0) {
            let summaryHtml = `
            <div class="xjzl-chat-card">
                <header class="card-header" style="border-bottom: 2px solid #aaa; padding-bottom: 5px; margin-bottom: 5px; display: flex; align-items: center; gap: 5px;">
                    <i class="fas fa-info-circle" style="color: #666;"></i>
                    <h3 style="margin: 0; font-weight: bold; color: #555; font-size: 1em;">无需对抗名单</h3>
                </header>
                <div style="font-size: 0.9em; color: #444; background: rgba(0,0,0,0.03); padding: 5px; border-radius: 4px;">
                    <ul style="margin: 0; padding-left: 20px;">
                        ${skippedLog.map(log => `<li><b>${log.name}</b>: ${log.reason}</li>`).join('')}
                    </ul>
                </div>
            </div>`;

            ChatMessage.create({
                author: game.user.id,
                speaker: { alias: "战斗提示" },
                content: summaryHtml
            });
        }

        // 提示无目标
        if (validTargetsToRequest.length === 0 && skippedLog.length === 0) {
            ui.notifications.warn("没有有效的目标进行对抗。");
        }

        // --- 5. 批量更新数据库 (包含防刷名单、骰子结果、以及最重要的“已处理”锁) ---

        // 更新已发送名单
        if (newlyRequested.length > 0) {
            const updatedList = [...alreadyRequested, ...newlyRequested];
            updateData["flags.xjzl-system.feintRequestSent"] = updatedList;
        }

        // 只要代码跑到了这里，无论是发了卡还是因为全部闪避而结束，都视为本次交互已完成
        updateData["flags.xjzl-system.feintProcessed"] = true;
        updateData["flags.xjzl-system.feintResolution"] = {
            status: "completed",
            rounds: isDoubleFeint ? 2 : 1,
            requestedTargets: newlyRequested.length,
            totalTargets: targets.length
        };

        // 执行一次性更新
        if (!foundry.utils.isEmpty(updateData)) {
            await ChatCardManager._safeUpdateMessage(message, updateData);
        }
    }

    /**
     * 响应虚招对抗，并合并防守者当前状态与攻击卡快照中的本次看破修正。
     */
    static async _onDefendFeint(defender, flags, message) {
        // =====================================================
        // 1. 基础校验 (Validation)
        // =====================================================

        // 获取文档对象 (可能是 TokenDocument 或 Actor)
        const targetDoc = await fromUuid(flags.targetUuid);
        if (!targetDoc) {
            ui.notifications.warn("目标已不存在。");
            return false;
        }

        // 统一获取 Actor 实例 (兼容性处理)
        const targetActor = targetDoc.actor || targetDoc;
        if (!targetActor || !targetActor.system) {
            ui.notifications.error("无法获取目标角色的数据。");
            return false;
        }

        const displayName = targetDoc.name || targetActor.name;
        // 将 UUID 中的点号替换为下划线，防止 update 时被解析为嵌套对象路径
        const safeKey = flags.targetUuid.replaceAll(".", "_");
        // 双虚招时的轮次序号 (1/2)；单轮对抗无此字段
        const contestIndex = flags.contestIndex;

        // =====================================================
        // 2. 防重复/状态校验 (Anti-Spam & State Check)
        // =====================================================

        const originMsg = game.messages.get(flags.originMessageId);

        if (originMsg) {
            // 读取原始攻击消息中的结果记录
            const currentResults = originMsg.flags["xjzl-system"]?.feintResults || {};

            // 如果该目标的 (本轮) 对抗结果已存在，说明已经处理过了
            // 双虚招时结果按轮次存为 { 1: "broken", 2: "resisted" }，须按轮次判断，避免第一轮写完就误锁第二轮
            const alreadyResolved = contestIndex
                ? currentResults[safeKey]?.[contestIndex]
                : currentResults[safeKey];
            if (alreadyResolved) {
                // [UX优化] 为了视觉同步，尝试将当前卡片的按钮置灰 (即使逻辑上已拦截)
                const div = document.createElement("div");
                div.innerHTML = message.content;
                const btn = div.querySelector('button[data-action="rollDefendFeint"]');

                // 如果按钮存在且未禁用，更新它
                if (btn && !btn.disabled) {
                    btn.disabled = true;
                    btn.style.background = "#555";
                    btn.style.color = "#999";
                    btn.style.cursor = "not-allowed";
                    btn.innerText = "已检定";
                    await ChatCardManager._safeUpdateMessage(message, { content: div.innerHTML });
                }
                ui.notifications.warn(`${displayName} 已经进行过对抗了。`);
                return false;
            }
        } else {
            ui.notifications.warn("原始攻击消息已丢失，无法记录对抗结果。");
            return false;
        }

        // =====================================================
        // 3. 上下文准备 & 自动优劣势计算 (Context & Auto Levels)
        // =====================================================

        // 获取攻击者实例 (用于读取 attacker.xjzlStatuses)
        let attackerActor = null;
        const speaker = originMsg.speaker;
        if (speaker.token) attackerActor = game.actors.tokens[speaker.token];
        if (!attackerActor) attackerActor = game.actors.get(speaker.actor);

        // A. 自身抗性: 防御者自身的看破能力修正
        const selfLevel = targetActor.xjzlStatuses?.feintLevel || 0;

        // B. 外来影响: 出招时已按目标计算并固化，避免延迟响应造成状态漂移或重复执行脚本。
        const grantLevel = Number(flags.targetKanpoLevel) || 0;

        // C. 汇总自动层级
        const autoLevel = selfLevel + grantLevel;
        // 获取基础看破值
        const kanpoBase = targetActor.system.combat.kanpoTotal || 0;

        // =====================================================
        // 4. 玩家交互弹窗 (Configuration Dialog)
        // =====================================================

        // 生成唯一 ID 用于 DOM 锚定
        const formId = `defend-config-${foundry.utils.randomID()}`;

        // 渲染弹窗内容 (HBS)
        // 使用 defend-config.hbs，它复用了 roll-config 的 CSS 样式
        const dialogHtml = await renderTemplate("systems/xjzl-system/templates/apps/defend-config.hbs", {
            formId: formId,
            attackTotal: flags.attackTotal, // 敌方虚招强度
            kanpoBase: kanpoBase,           // 我方基础看破
            autoLevel: autoLevel            // 当前自动优劣势
        });

        // 等待玩家操作 (DialogV2.wait)
        const dialogResult = await foundry.applications.api.DialogV2.wait({
            window: { title: `看破检定: ${displayName}`, icon: "fas fa-eye" },
            content: dialogHtml,

            // [交互] 绑定加减号按钮事件
            render: (event) => {
                const root = document.getElementById(formId);
                if (!root) return;

                // 使用事件委托 (Event Delegation) 监听根节点点击
                root.addEventListener("click", (e) => {
                    const btn = e.target.closest("button[data-action]");
                    if (!btn) return;
                    e.preventDefault();

                    const action = btn.dataset.action; // increase / decrease
                    const targetName = btn.dataset.target; // input name

                    const input = root.querySelector(`input[name="${targetName}"]`);
                    if (!input) return;

                    let val = parseInt(input.value) || 0;
                    if (action === "increase") val++;
                    else if (action === "decrease") val--;

                    input.value = val;
                });
            },

            buttons: [{
                action: "ok",
                label: "投掷",
                icon: "fas fa-dice",
                default: true,
                callback: (event, button, dialog) => {
                    // 使用 ID 稳健获取数据，不依赖 event.form
                    const root = document.getElementById(formId);
                    if (!root) return null;
                    return {
                        bonus: parseInt(root.querySelector('[name="bonus"]').value) || 0,
                        manualLevel: parseInt(root.querySelector('[name="manualLevel"]').value) || 0
                    };
                }
            }],
            rejectClose: false, // 允许点击 X 关闭返回 null
            close: () => null
        });

        if (!dialogResult) return false; // 用户取消操作

        // =====================================================
        // 5. 核心投掷与判定 (Core Roll & Resolution)
        // =====================================================

        // 最终层级 = 自动层级 + 手动调整
        const finalLevel = autoLevel + dialogResult.manualLevel;
        const bonus = dialogResult.bonus;

        // 确定骰子公式
        let diceFormula = "1d20";
        let flavorStatus = "";

        if (finalLevel > 0) {
            diceFormula = "2d20kh";
            flavorStatus = "(优势)";
        } else if (finalLevel < 0) {
            diceFormula = "2d20kl";
            flavorStatus = "(劣势)";
        }

        // 执行投掷
        const roll = await new Roll(`${diceFormula} + @kanpo + @bonus`, {
            kanpo: kanpoBase,
            bonus: bonus
        }).evaluate();

        // 播放 3D 骰子
        if (game.dice3d) game.dice3d.showForRoll(roll, game.user, true);

        const defTotal = roll.total;
        const atkTotal = flags.attackTotal;

        // 判定规则: 攻方 >= 守方 则破防 (Defender loses on ties)
        const isBroken = atkTotal >= defTotal;

        // === [战斗统计] 虚招对抗 ===
        if (game.settings.get("xjzl-system", "enableCombatStats")) {
            Hooks.callAll("xjzl.combatStatRecord", {
                eventType: "kanpo",
                attacker: attackerActor,
                defender: targetActor,
                isBroken: isBroken // false = 看破成功, true = 失败被击破
            });
        }

        // =====================================================
        // 6. 状态变更与视觉反馈 (State Updates & VFX)
        // =====================================================
        // 把击破架招放到应用伤害里，避免aoe虚招有一个人反击了
        if (!isBroken && !flags.doubleFeint) {
            // A. 判定成功：架招维持
            // B. 视觉反馈 (飘字: 绿色)
            // 双虚招时单轮看破不代表最终结果，抑制飘字避免误导，最终结果在应用伤害时统一反馈
            if (targetActor.showFloatyText) {
                targetActor.showFloatyText("看破！", { fill: "#00ff00" });
            }
        }

        // =====================================================
        // 7. 渲染结果 HTML (Render Result)
        // =====================================================

        // 解析骰子详情用于显示
        const diceTerm = roll.terms[0];
        const diceTotal = diceTerm.total; // 骰子结果 (不含加值)
        const rawResults = diceTerm.results.map(r => r.result).join(", ");
        let rollDisplay = "";

        // 格式化显示逻辑 (如果是优势/劣势，显示原始点数和最终取值)
        if (diceTerm.results.length > 1) {
            rollDisplay = `${diceFormula} <span style="color:#666; font-size:0.9em;">(${rawResults})</span> <i class="fas fa-arrow-right" style="font-size:0.8em"></i> <b>${diceTotal}</b>`;
        } else {
            rollDisplay = `${diceFormula} <i class="fas fa-arrow-right" style="font-size:0.8em"></i> <b>${diceTotal}</b>`;
        }

        // 准备模板数据
        const templateData = {
            rollDisplay: rollDisplay,
            kanpoBase: kanpoBase,
            bonus: bonus,
            defTotal: defTotal,
            isBroken: isBroken
        };

        // 渲染结果面板 (defend-result.hbs)
        const resultHtml = await renderTemplate(
            "systems/xjzl-system/templates/chat/defend-result.hbs",
            templateData
        );

        // =====================================================
        // 8. 数据回写 (Data Persistence)
        // =====================================================

        // 将结果写入原始攻击消息的 Flags 中
        // 这样后续应用伤害时，就能查到 "broken" 或 "resisted" 状态
        const resultValue = isBroken ? "broken" : "resisted";
        // 双虚招时按轮次写入子槽位 (feintResults.<safeKey>.1/.2)，单轮对抗保持写入原槽位不变
        const resultPath = contestIndex
            ? `flags.xjzl-system.feintResults.${safeKey}.${contestIndex}`
            : `flags.xjzl-system.feintResults.${safeKey}`;
        await ChatCardManager._safeUpdateMessage(originMsg, {
            [resultPath]: resultValue
        });

        // =====================================================
        // 9. 界面闭环更新 (UI In-Place Update)
        // =====================================================

        // 核心体验优化：直接替换请求卡片上的按钮，而不是发新消息
        // 使用 DOM 操作避免正则替换的脆弱性

        const div = document.createElement("div");
        div.innerHTML = message.content;

        // 查找按钮容器 (.card-buttons)
        const btnContainer = div.querySelector(".card-buttons");

        if (btnContainer) {
            // 用结果面板完全替换按钮区域
            btnContainer.outerHTML = resultHtml;

            await ChatCardManager._safeUpdateMessage(message, {
                content: div.innerHTML,
                "flags.xjzl-system.defenseResult": resultValue
            });
        } else {
            // 保底方案：如果因为模板变更找不到容器，则发送一条新消息
            console.warn("XJZL | 无法定位防御按钮进行原地更新，发送新卡片。");
            ChatMessage.create({
                author: game.user.id,
                speaker: ChatMessage.getSpeaker({ actor: targetActor }),
                content: resultHtml
            });
        }
    }

    /**
     * 从 Token / TokenDocument / 非链接合成 Actor 中解析具体的受击 Token UUID。
     * 链接 Actor 本体无法区分场景中多枚同名 Token，返回 null。
     * @param {Token|TokenDocument|Actor|null} target 目标对象
     * @returns {string|null} TokenDocument UUID 或 null
     */
    static _resolveTargetTokenUuid(target) {
        return target?.document?.uuid
            || (target?.documentName === "Token" ? target.uuid : null)
            || target?.token?.uuid
            || null;
    }

    /**
     * 野兽攻击最终结算后的轻量后效：直接状态和需要最终命中的检定都在这里处理。
     * @param {Actor} attacker 发起攻击的野兽
     * @param {Actor} targetActor 最终结算目标
     * @param {Object} ability 攻击卡保存的特性快照
     * @param {Object} damageResult applyDamage 返回的最终结果
     * @param {ChatMessage} message 原攻击卡
     * @param {boolean} isHit 最终命中结果
     * @param {string|null} [targetTokenUuid] 目标受击 Token UUID
     */
    static async _applyCreaturePostDamage(attacker, targetActor, ability, damageResult, message, isHit, targetTokenUuid = null, contestGroup = null) {
        if (!ability || !targetActor || !isHit) return;

        const directEffects = buildCreatureEffectConfigs(ability.directEffects, {
            stackable: ability.directEffectStackable === true,
            count: ability.directEffectCount,
            maxStacks: ability.directEffectMaxStacks,
            duration: ability.directEffectDuration
        });
        if (directEffects.length > 0) {
            for (const effect of directEffects) {
                await ChatCardManager._applyEffectHelper(targetActor, effect, message);
            }
        }

        const check = ability.check;
        if (!check?.enabled || (check.requireHit !== true && check.afterDamage !== true)) return;

        const originAccess = message?.flags?.["xjzl-system"]?.detailAccess;
        const followUpNameAccess = createFollowUpDetailAccess(originAccess, {
            inheritName: true,
            inheritModifiers: true,
            maskedName: originAccess?.maskedName || game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenCreatureAttackName")
        });
        const followUpLink = followUpNameAccess && message?.id
            ? { originMessageId: message.id, detailAccess: followUpNameAccess }
            : {};

        // 人物伤害结果已有实际资源损失字段；creature 分支只有理论体力损失，
        // 无法在不扩展公共返回结构的前提下准确判断，交给说明/手动处理。
        if (check.afterDamage === true) {
            if (targetActor.type === "creature") {
                const abilityName = foundry.utils.escapeHTML(String(ability.name || "野兽特性检定"));
                const targetName = foundry.utils.escapeHTML(String(targetActor.name || "野兽目标"));
                await ChatMessage.create({
                    author: game.user.id,
                    speaker: ChatMessage.getSpeaker({ actor: attacker || targetActor }),
                    content: `<div class="xjzl-chat-card" style="padding:4px 8px;border-left:3px solid #8b6f00;background:rgba(139,111,0,0.06);"><b style="color:#8b6f00;">${game.i18n.localize("XJZL.Creature.Check.AfterDamageCreatureManualTitle")}</b><div><span data-protected-card-name>${abilityName}</span>：${targetName}为野兽目标，${game.i18n.localize("XJZL.Creature.Check.AfterDamageCreatureManual")}</div></div>`,
                    style: CONST.CHAT_MESSAGE_STYLES.OTHER,
                    ...(followUpNameAccess ? {
                        flags: {
                            "xjzl-system": {
                                ...(message?.id ? { originMessageId: message.id } : {}),
                                detailAccess: followUpNameAccess
                            }
                        }
                    } : {})
                });
                return;
            }
            const resourceLoss = Number(damageResult?.hpLost || 0)
                + Number(damageResult?.hutiLost || 0)
                + Number(damageResult?.mpLost || 0);
            if (resourceLoss <= 0) return;
        }
        const label = ability.name || "野兽特性检定";
        if (check.mode === "contest") {
            const panel = check.contest || {};
            await XJZLMacros.requestContest({
                attacker,
                defender: targetActor,
                ...(targetTokenUuid ? { targetTokenUuid } : {}),
                type: panel.attAttr,
                defType: panel.defAttr,
                attBonus: panel.attBonus,
                defBonus: panel.defBonus,
                label,
                ...followUpLink,
                outcome: {
                    win: buildCreatureContestOutcome(panel.win),
                    lose: buildCreatureContestOutcome(panel.lose)
                }
            }, contestGroup);
            return;
        }

        const panel = check.save || {};
        const success = buildCreatureSaveOutcome(panel.success);
        const fail = buildCreatureSaveOutcome(panel.fail);
        await XJZLMacros.requestSave({
            target: targetActor,
            ...(targetTokenUuid ? { targetTokenUuid } : {}),
            attacker,
            type: panel.attr,
            dc: panel.dc,
            level: panel.level,
            bonus: panel.bonus,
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

    /**
     * 在击破架招时先快照看破值与原架招引用，再依次解除架招、施加破防状态并飘字。
     * stopStance() 会立即清空 system.martial；把快照传给本次 applyDamage() 可让受击链路
     * 补收原架招的被破脚本，同时不影响格挡归零与绑定特效清理时机。
     * @param {Actor} targetActor 受击目标
     * @param {Actor|null} attacker 攻击者
     * @param {ChatMessage|null} message 原攻击消息（origin 兜底）
     * @returns {Promise<{ targetKanpo: number, brokenStance: { itemId: string, moveId: string }|null }>}
     */
    static async _applyStanceBreak(targetActor, attacker, message) {
        const martial = targetActor?.system?.martial;
        if (!martial?.stanceActive) {
            return { targetKanpo: 0, brokenStance: null };
        }

        const targetKanpo = targetActor.system.combat?.kanpoTotal || 0;
        const brokenStance = (martial.stanceItemId && martial.stance)
            ? { itemId: martial.stanceItemId, moveId: martial.stance }
            : null;

        // 改为调用 stopStance，可以自动化处理持续到架招结束的 AE 与光环
        if (typeof targetActor.stopStance === "function") {
            await targetActor.stopStance();
        }

        // 应用 "破防" 状态
        const statusConfig = CONFIG.statusEffects.pofang;
        if (statusConfig) {
            const breakEffectData = {
                ...statusConfig,
                name: game.i18n.localize(statusConfig.name),
                description: game.i18n.localize(statusConfig.description),
                origin: attacker ? attacker.uuid : message?.uuid
            };
            await ChatCardManager._safeCreateEmbedded(targetActor, "ActiveEffect", [breakEffectData]);
        }

        targetActor.showFloatyText?.("被击破架招！", { fill: "#ff0000" });
        return { targetKanpo, brokenStance };
    }

    /** 应用聊天攻击卡伤害；野兽标记跳过人物攻击脚本并处理特性后效。 */
    static async _applyDamage(attacker, item, flags, targets, message) {
        const isCreatureAttack = flags.isCreatureAttack === true;
        // 1. 命中复核
        const hitResults = await this._resolveHitRoll(attacker, item, flags, targets, message);
        // 提前初始化暴击标记，在循环中一并计算，避免二次遍历
        let hasCrit = false;
        // 如果点取消，hitResults 为 null，中断流程
        if (!hitResults) return false;
        // 2. 虚招“漏网之鱼”检查
        // 检查是否有：目标开了架招 && 是虚招攻击 && 还没有对抗结果 && 被命中
        const move = item.system.moves.find(m => m.id === (flags.moveId || "basic-attack"));
        const cardCastAction = ChatCardManager.resolveCardCastAction(flags, move);
        const moveElement = move ? (move.element || "none") : "none";
        const feintResults = flags.feintResults || {};
        const isFeintMove = move?.type === "feint";
        // 双虚招: 两轮对抗都须完成才算"已对抗"，否则视为漏网，防止只打一轮就应用伤害
        const isDoubleFeint = move?.doubleFeint === true;
        let missingDefense = false;

        if (isFeintMove) {
            for (const target of targets) {
                const targetActor = target.actor || target; // 兼容 Token/Actor
                // 必须用 target.uuid (Token UUID) 来查表
                // 我们储存的时候把uuid的.替换成下划线来避免被视为嵌套对象，读取的时候也必须这样读取
                const safeKey = target.uuid.replaceAll(".", "_");
                const hasResult = isDoubleFeint
                    ? Boolean(feintResults[safeKey]?.[1] && feintResults[safeKey]?.[2])
                    : Boolean(feintResults[safeKey]);
                const stanceActive = targetActor.system?.martial?.stanceActive;
                const res = hitResults[target.uuid];
                // 如果没命中，不需要对抗，自然也不算漏网
                if (!res || !res.isHit) continue;

                // 如果开了架招，且没有对抗结果，视为“漏网”
                if (stanceActive && !hasResult) {
                    missingDefense = true;
                    break;
                }
            }
        }

        if (missingDefense) {
            const confirm = await foundry.applications.api.DialogV2.confirm({
                window: { title: "未对抗警告", icon: "fas fa-exclamation-triangle" },
                content: `<p>检测到<b>已命中</b>且<b>开启架招</b>的目标尚未进行虚招对抗。</p>
                          <p>直接应用伤害将导致<b>无法触发破防效果</b>（架招格挡值将正常生效）。</p>
                          <p>是否继续？</p>`,
                ok: { label: "强行应用", icon: "fas fa-skull" },
                reject: { label: "我再去点一下", icon: "fas fa-arrow-left" }
            });
            if (!confirm) return false;
        }

        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.damageResolution": { status: "inProgress", startedBy: game.user.id }
        });

        // 3. 准备全局统计 (用于 HIT_ONCE)
        const summary = [];
        const contestGroup = targets.length > 1 ? `${message.id}:${foundry.utils.randomID()}` : null;
        let hitCount = 0;
        let validRageHits = 0; // 用于统计实际有效的可以回复怒气的目标数

        // 4. 遍历目标
        for (const target of targets) {
            const uuid = target.uuid;
            const targetTokenUuid = ChatCardManager._resolveTargetTokenUuid(target);
            const targetActor = target.actor || target;
            if (!targetActor) continue;

            const displayName = target.name || targetActor.name;


            // A. 准备基础参数
            const res = hitResults[uuid];
            const isHit = res ? res.isHit : false;
            const die = res ? res.dieUsed : 0;

            const ignoreBlock = res.ignoreBlock || false;
            const ignoreDefense = res.ignoreDefense || false;
            const ignoreStance = res.ignoreStance || false;

            // B. 判定暴击 (Critical)
            // 逻辑：只要命中且骰子点数 >= 阈值，就算暴击 (触发暴击特效)
            // 至于是否造成双倍伤害，由 flags.canCrit 控制，传给 Actor 处理
            let isCrit = false;
            const damageType = flags.damageType;

            if (["waigong", "neigong"].includes(damageType)) {
                // 1. 获取基础阈值 (面板值)
                // 此时 Actor 数据类里的 prepareDerivedData 已经去掉了士气被动，所以这里取到的是纯面板
                const baseThreshold = (damageType === "neigong")
                    ? attacker.system.combat.critNeigongTotal
                    : attacker.system.combat.critWaigongTotal;

                // 2. 获取本次消耗的士气
                const moraleUsed = flags.costConsumed?.morale || 0;

                // 3. 计算动态阈值 (每10点士气 -1 阈值)
                const moraleMod = Math.floor(moraleUsed / 10);

                // 4. 修正1 (来自 ATTACK 脚本，存储在 message flags 中)
                const globalScriptMod = flags.critThresholdMod || 0;

                // 5. 修正2 (来自 CHECK 脚本，存储在 hitResults 中)
                const targetScriptMod = res.critThresholdMod || 0;

                // 6. 修正3 (来自 玩家弹窗手动输入)
                const manualMod = flags.manualCritMod || 0;

                // 7. 强制暴击标记 (来自 ATTACK/CHECK 脚本)：命中即视为暴击。
                // 基础阈值可被 AE 修正抬到 20 以上且无上限钳制，仅靠阈值修正在此之上无法保证必暴，
                // 因此提供直接开关；野兽攻击的 neverCrit 仍在下方统一抑制
                const forceCrit = flags.forceCrit || res.forceCrit || false;
                // 暴击以攻击骰为前提：反击/必中等无攻击骰的动作（dieUsed 为 "-"）即使被强制也不暴击
                const hasAttackDie = Number.isInteger(die) && die >= 1 && die <= 20;

                const finalThreshold = Math.max(0, baseThreshold - moraleMod - globalScriptMod - targetScriptMod - manualMod);

                // 4. 判定 (命中 且 存在攻击骰 且 [脚本强制暴击 或 骰子 >= 动态阈值])
                if (isHit && hasAttackDie && (forceCrit || die >= finalThreshold)) {
                    isCrit = true;
                }
            }

            // 野兽攻击永不暴击：强制抑制 isCrit 状态
            // (仅关 canCrit 只能去掉暴击伤害倍率，挡不住 isCrit 触发的暴击战报/特效)
            if (flags.neverCrit) isCrit = false;

            // 获取对抗结果 (broken / resisted / undefined)
            // 我们储存的时候把uuid的.替换成下划线来避免被视为嵌套对象，读取的时候也必须这样读取
            const safeKey = uuid.replaceAll(".", "_");
            const feintStatus = feintResults[safeKey];
            // 双虚招: 结果按轮次存为对象，按招式配置的模式合并判定；单轮对抗保持原有字符串判定
            let isBroken = false;
            if (isDoubleFeint && feintStatus && typeof feintStatus === "object") {
                const doubleMode = move?.doubleFeintMode || "both";
                const statuses = Object.values(feintStatus);
                if (doubleMode === "any") {
                    isBroken = statuses.includes("broken");
                } else {
                    isBroken = statuses.length >= 2 && statuses.every(s => s === "broken");
                }
            } else {
                isBroken = (feintStatus === "broken");
            }
            if (isHit && !isCreatureAttack) {
                const currentStance = targetActor.system.martial.stanceActive;
                // 如果没有开架招、击破了、或者忽略了才算是有效的回怒目标
                if (!currentStance || isBroken || ignoreStance) {
                    validRageHits++;
                }
            }
            // 提前声明用于统计与补收脚本的破架相关数据
            let targetKanpo = 0;
            let brokenStance = null;
            // =====================================================
            // 把击破架招移动到这里来处理
            // =====================================================
            if (isHit && isBroken && targetActor.system.martial.stanceActive) {
                ({ targetKanpo, brokenStance } = await ChatCardManager._applyStanceBreak(targetActor, attacker, message));
            }
            // =====================================================
            // 执行 PRE_DAMAGE 脚本 (Pre-Application Hook)
            // =====================================================
            // 此时：isHit, isCrit, isBroken 都已确定。
            // 目标：允许修改传给 applyDamage 的参数 (类型、穿透、数值)。

            // 1. 构建可变的伤害配置对象
            const damageConfig = {
                amount: flags.damage,           // 数值
                type: flags.damageType,         // 类型
                ignoreBlock: ignoreBlock,       // 无视格挡
                ignoreDefense: ignoreDefense,   // 无视防御
                ignoreStance: ignoreStance,     // 无视架招
                applyCritDamage: flags.canCrit,  // 是否应用暴击倍率
                element: moveElement,
                ignoreMinDamage: false          // 默认为 false (保底1点伤害)
            };

            // 2. 只有人物攻击命中了才跑攻击侧 PRE_DAMAGE；野兽攻击不读取人物脚本。
            if (isHit && !isCreatureAttack) {
                // 攻击侧数值修正资格：从卡片 flags 恢复 preAttack 声明后核心固定的布尔值；
                // 旧卡片未携带该标志时保持 true。preDamage 中只读，脚本改写不能影响后续脚本。
                const allowDamageModifiers = flags.allowDamageModifiers !== false;
                const preDamageContext = {
                    attacker: attacker,
                    target: targetActor,
                    targetTokenUuid: targetTokenUuid,
                    item: item,
                    move: move,
                    element: moveElement,
                    // 攻击卡在 attack 阶段保存的自定义决策，供逐目标伤害阶段继续读取。
                    scriptFlags: flags.scriptFlags || {},
                    // preDamage 才是逐目标的真实结算阶段，供目标数量限定的招式效果使用
                    targetCount: targets.length,
                    // 本次结算的全部目标（Actor），供跨目标统计类效果（如按持有某状态的个数增伤）使用
                    targets: targets.map(t => t?.actor || t).filter(Boolean),

                    // 状态 (只读)
                    outcome: {
                        isHit: true,
                        isCrit: isCrit,
                        isBroken: isBroken
                    },

                    // 破架统计用看破值：解除架招前保存，随延期请求卡传给真实后果（只读）
                    targetKanpo: targetKanpo,

                    // 配置 (可写)
                    config: damageConfig
                };
                Object.defineProperty(preDamageContext, "allowDamageModifiers", {
                    get: () => allowDamageModifiers,
                    enumerable: true
                });
                // 出招时武器快照（随卡片持久化，只读），不可枚举注入避免顶层 weapon 与脚本冲突
                injectWeaponArg(preDamageContext, flags.weapon ?? null);
                injectCastActionArgs(preDamageContext, cardCastAction);
                injectCastIdArg(preDamageContext, flags.castId || (message?.id ? `msg_${message.id}` : null));

                // 执行脚本
                await attacker.runScripts(SCRIPT_TRIGGERS.PRE_DAMAGE, preDamageContext, move);
            }

            // 本目标全部有效 preDamage 完成后的攻击输入快照：hit 脚本创建请求卡时读取。
            // amount 位于真实伤害的暴击倍率与防御计算之前，不是已扣资源的最终伤害。
            const hitDamageConfig = isHit ? {
                amount: damageConfig.amount,
                type: damageConfig.type,
                element: damageConfig.element,
                ignoreBlock: damageConfig.ignoreBlock,
                ignoreDefense: damageConfig.ignoreDefense,
                ignoreStance: damageConfig.ignoreStance,
                applyCritDamage: damageConfig.applyCritDamage,
                ignoreMinDamage: damageConfig.ignoreMinDamage
            } : null;

            // 延期伤害：preDamage 设 skipDamage 后由聊天结算层取消本笔默认提交，
            // 后果交给后续豁免、对抗或招式其他逻辑；不透传到 applyDamage，也不复制给请求卡真实后果。
            // 命中结果与 hit/hit_once 后效保留，只向攻击侧后续提供零损失结果。
            const skipDefaultDamage = isHit && damageConfig.skipDamage === true;
            // 判断是否是招式
            const isSkillDamage = move.type !== "basic";
            // 判定伤害来源 (source)
            let damageSource = "move";
            if (flags.actionType === "basic-attack") {
                damageSource = flags.moveId === "opportunity-attack" ? "both" : "basic";
            }
            // C. 调用 Actor 伤害处理
            const creatureHasDamage = flags.creatureAbility
                ? (flags.creatureAbility.hasDamage === true
                    || (flags.creatureAbility.hasDamage === undefined && Number(flags.damage) > 0))
                : false;
            const noCreatureDamage = isCreatureAttack && flags.creatureAbility && !creatureHasDamage;
            const damageResult = skipDefaultDamage || noCreatureDamage ? {
                finalDamage: 0,
                hpLost: 0,
                hutiLost: 0,
                mpLost: 0,
                tiliLost: 0,
                isDying: false,
                isDead: false,
                rageGained: false,
                isHit: true
            } : await targetActor.applyDamage({
                amount: damageConfig.amount,     // 面板伤害
                type: damageConfig.type,    // 伤害类型
                targetTokenUuid: targetTokenUuid,
                attacker: attacker,        // 攻击者
                isHit: isHit,              // 命中状态
                isCrit: isCrit,            // 暴击状态 (用于触发特效)
                applyCritDamage: damageConfig.applyCritDamage, // 配置: 是否应用暴击伤害倍率 (用于计算数值)
                isBroken: isBroken,        // 破防状态
                ...(brokenStance ? { brokenStance } : {}),
                targetKanpo: targetKanpo,               // 传入敌方看破值，用于数据统计功能
                ignoreBlock: damageConfig.ignoreBlock,    //无视格挡
                ignoreDefense: damageConfig.ignoreDefense, //无视内外功防御
                ignoreStance: damageConfig.ignoreStance,  //无视架招
                ignoreMinDamage: damageConfig.ignoreMinDamage, //是否无视保底伤害
                isSkill: isSkillDamage,
                element: damageConfig.element,
                move: move,
                item: item,
                castAction: cardCastAction,
                source: damageSource       // 注入来源标识
            });

            if (flags.creatureAbility) {
                await ChatCardManager._applyCreaturePostDamage(
                    attacker,
                    targetActor,
                    flags.creatureAbility,
                    damageResult,
                    message,
                    isHit,
                    targetTokenUuid,
                    contestGroup
                );
            }

            // 命中即计入命中数：skipDamage 只取消默认伤害提交，不取消命中结果本身
            if (isHit) hitCount++;

            // 结算卡片只反映实际提交的默认伤害；取消提交时本笔不发卡，
            // 后续豁免/对抗请求卡由 hit 脚本创建，避免出现“0 伤害”误导卡。
            if (isHit && !skipDefaultDamage && !noCreatureDamage) {
                const templateData = {
                    name: displayName,
                    img: targetActor.img || target.texture?.src, // 优先取 actor 图
                    finalDamage: damageResult.finalDamage,
                    hutiLost: damageResult.hutiLost,
                    hpLost: damageResult.hpLost,
                    mpLost: damageResult.mpLost,
                    tiliLost: damageResult.tiliLost, // 传递体力损失，仅用于野兽
                    isDead: damageResult.isDead,
                    isDying: damageResult.isDying,
                    rageGained: damageResult.rageGained, // 防御者是否回怒
                    isUndone: false,
                    isCrit: isCrit      // 把是否暴击传入模板
                };

                const content = await renderTemplate(
                    "systems/xjzl-system/templates/chat/damage-card.hbs",
                    templateData
                );

                // 准备单人份的 Undo 数据
                const undoData = {
                    attackerUuid: attacker.uuid, // 仅用于提示
                    targetUuid: uuid,
                    hpLost: damageResult.hpLost,
                    hutiLost: damageResult.hutiLost,
                    mpLost: damageResult.mpLost,
                    tiliLost: damageResult.tiliLost, // 记录体力损失，仅用于野兽
                    gainedDead: damageResult.isDead,
                    gainedDying: damageResult.isDying,
                    gainedRage: damageResult.rageGained // 防御者回怒状态
                };

                // 发送消息
                ChatMessage.create({
                    author: game.user.id,
                    speaker: ChatMessage.getSpeaker({ actor: targetActor }), // Speaker 设为受害者
                    content: content,
                    flags: {
                        "xjzl-system": {
                            type: "damage-card", // 标记类型
                            originMessageId: message.id,
                            undoData: undoData   // 存入数据
                        }
                    }
                });
            }



            // D. 收集结果
            // damageResult 应该包含: { finalDamage: 10, hpLost: 10, isDead: false ... }
            const resultEntry = {
                target: targetActor,
                isHit: isHit,
                isCrit: isCrit,
                isBroken: isBroken,
                // 破架统计用看破值：hit 脚本创建延期请求卡时随来源保存
                targetKanpo: targetKanpo,
                baseDamage: flags.damage, // 面板伤害 (吸血逻辑可能需要这个)

                // 展开 Actor 返回的结算数据
                finalDamage: damageResult.finalDamage,  //实际伤害
                hpLost: damageResult.hpLost,
                hutiLost: damageResult.hutiLost,
                mpLost: damageResult.mpLost,
                isDying: damageResult.isDying,
                isDead: damageResult.isDead,

                // 保留完整对象备查
                damageResult: damageResult
            };
            summary.push(resultEntry);
            // 只要 AOE 中有一个目标被暴击，就触发攻击者的暴击特效
            if (isCrit) hasCrit = true;

            // E. 执行攻击者脚本 (Trigger: HIT)
            // 将本目标的结算结果传给攻击侧 HIT 脚本。
            const hitContext = {
                ...resultEntry, // 展开上面的结果
                attacker: attacker,
                targetTokenUuid: targetTokenUuid,
                item: item,
                move: move,
                actionType: "attack",         //  动作类型，不再使用type，容易和其他的脚本阶段的type混淆
                damageType: flags.damageType, //  伤害类型 (waigong, neigong 等)
                type: flags.damageType,       //  伤害类型，与防御端保持统一
                element: moveElement,         //  招式的属性 (taiji, yin, yang 等)
                // 出招时 attack 阶段脚本写入的自定义 flags 快照（随卡片持久化），只读
                scriptFlags: flags.scriptFlags || {},
                // 本目标全部有效 preDamage 完成后的攻击输入快照（只读）；
                // 需要本次完整计算结果的延期伤害在此读取并创建请求卡。未命中或未运行 preDamage 时为 null。
                damageConfig: hitDamageConfig,
                // 添加一些参数和_applyHeal保持一致
                isAttack: true,       // 明确标记
                isHeal: false,
                isBuff: false,
                isManual: false,      // 默认非手动，如果是 _handleManualDamage 会覆盖这个
            };

            // 无论命中与否都执行，脚本内自己判断 if (args.isHit)
            // 出招时武器快照（随卡片持久化，只读），不可枚举注入避免顶层 weapon 与脚本冲突
            injectWeaponArg(hitContext, flags.weapon ?? null);
            if (contestGroup) Object.defineProperty(hitContext, "_contestGroup", { value: contestGroup });
            injectCastActionArgs(hitContext, cardCastAction);
            injectCastIdArg(hitContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
            if (!isCreatureAttack) await attacker.runScripts(SCRIPT_TRIGGERS.HIT, hitContext, move);
        }

        // =====================================================
        // 发送暴击信息，并且注入一个隐形锚点 (暴击)
        // =====================================================

        // 如果触发了暴击，发送一张简短的战报卡片
        if (hasCrit) {
            // 1. 构造具有武侠风范的提示语
            const flavorTexts = [
                "雷霆万钧，势不可挡！",
                "劲气透体，摧枯拉朽！",
                "正中要害，招招致命！",
                "气贯长虹，石破天惊！"
            ];
            // 随机取一句骚话
            const randomFlavor = flavorTexts[Math.floor(Math.random() * flavorTexts.length)];

            // 2. 构造轻量级卡片
            const critContent = `
    <div class="xjzl-chat-card" style="padding: 0;">
        <div style="border-left: 4px solid #ff4500; background: rgba(255, 69, 0, 0.05); padding: 8px 10px; display: flex; align-items: center; justify-content: space-between;">
            <div style="display:flex; align-items:center; gap:8px;">
                <img src="${attacker.img}" style="width:32px; height:32px; border:none; border-radius:4px; object-fit:cover;"/>
                <div>
                    <div style="font-weight:bold; color:#d35400; font-size:1.1em;">在此次攻击中造成了暴击！</div>
                    <div style="font-size:0.8em; color:#666; font-style:italic;">${randomFlavor}</div>
                </div>
            </div>
            <i class="fas fa-bahai" style="font-size:1.5em; color:rgba(255, 69, 0, 0.3);"></i>
        </div>
        
        <div style="display:none;">【暴击标签】</div>
    </div>`;

            // 3. 发送消息
            ChatMessage.create({
                author: game.user.id,
                speaker: ChatMessage.getSpeaker({ actor: attacker }),
                content: critContent,
                style: CONST.CHAT_MESSAGE_STYLES.OTHER
                // sound: "sounds/combat/hit_crit.ogg" // 可以考虑播放声音
            });
        }

        // =====================================================
        // 5. 攻击者后续处理 (Global Post-Process)
        // =====================================================

        // A. 攻击者回怒 (Attacker Rage)
        // 规则：只要本次出招命中了至少一个敌人，攻击者回复 1 点怒气
        // 放在这里执行满足 "AOE只回1点" 的需求
        // A. 攻击者回怒 (Attacker Rage)
        // 规则：只要本次出招命中了至少一个敌人，且是内外功伤害，攻击者回复 1 点怒气
        if (!isCreatureAttack && validRageHits > 0) {
            const attRage = attacker.system.resources.rage;
            // 检查封穴状态
            const attNoRecover = attacker.xjzlStatuses?.noRecoverRage;
            // 检查伤害类型
            const isValidType = ["waigong", "neigong"].includes(flags.damageType);

            if (isValidType && attRage.value < attRage.max && !attNoRecover) {
                // 执行更新
                await attacker.changeResources({ "system.resources.rage.value": attRage.value + 1 }, {
                    cause: "hitRage",
                    sourceActor: attacker,
                    item,
                    move
                });
            }
        }

        // B. 执行全局结算脚本 (Trigger: HIT_ONCE)
        const globalContext = {
            targets: summary,         // 包含所有目标的详细结果
            hitCount: hitCount,       // 总命中数
            baseDamage: flags.damage, // 面板伤害
            // totalDamageDealt: summary.reduce((a, b) => a + (b.finalDamage || 0), 0), // 总造成伤害，感觉用不到，先注释掉
            attacker: attacker,
            item: item,
            move: move,
            // --- 补充一些参数 ---
            actionType: "attack",//  动作类型，不再使用type，容易和其他的脚本阶段的type混淆
            damageType: flags.damageType,//  伤害类型 (waigong, neigong 等)
            type: flags.damageType,//  伤害类型，与防御端保持统一
            element: moveElement,//  招式的属性 (taiji, yin, yang 等)
            hasCrit: hasCrit, // 标记本次AOE中是否对任意目标产生了暴击
            costConsumed: flags.costConsumed,
            // 出招时 attack 阶段脚本写入的自定义 flags 快照（随卡片持久化），只读
            scriptFlags: flags.scriptFlags || {}
        };
        // 出招时武器快照（随卡片持久化，只读），不可枚举注入避免顶层 weapon 与脚本冲突
        injectWeaponArg(globalContext, flags.weapon ?? null);
        injectCastActionArgs(globalContext, cardCastAction);
        injectCastIdArg(globalContext, flags.castId || (message?.id ? `msg_${message.id}` : null));

        if (!isCreatureAttack) await attacker.runScripts(SCRIPT_TRIGGERS.HIT_ONCE, globalContext, move);
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.damageResolution": { status: "completed", targetCount: targets.length }
        });
    }

    /**
     * 动作: 撤销伤害 (Undo Damage)
     */
    static async _undoDamage(message) {
        const undoData = message.flags["xjzl-system"]?.undoData;
        if (!undoData) return ui.notifications.warn("无法读取撤销数据。");

        if (message.flags["xjzl-system"]?.isUndone) {
            return ui.notifications.warn("该次结算已撤销。");
        }

        // 1. 获取目标文档对象
        const doc = await fromUuid(undoData.targetUuid);
        if (!doc) return ui.notifications.warn("目标已不存在。");

        const actor = doc.actor || doc;

        const displayName = doc.name || actor.name;


        // 安全检查：确保 actor 存在且有 system 数据
        if (!actor || !actor.system) {
            return ui.notifications.error("无法获取目标角色的详细数据。");
        }

        // 2. 确认对话框
        const confirm = await foundry.applications.api.DialogV2.confirm({
            window: { title: `撤销结算: ${displayName}`, icon: "fas fa-undo" },
            content: `<p>确定要回退 <b>${displayName}</b> 的本次伤害结算吗？</p>
                      <ul style="font-size:0.9em; color:#555;">
                        <li>恢复损失的 HP/内力/护体</li>
                        ${undoData.gainedRage ? "<li>扣除获得的怒气 (1点)</li>" : ""}
                        ${undoData.gainedDead ? "<li>移除死亡状态</li>" : ""}
                      </ul>
                      <hr>
                      <p style="color:#e67e22; font-size:0.85em;">* 攻击者怒气需手动调整。</p>`,
            ok: { label: "撤销" }
        });
        if (!confirm) return false;

        // 3. 执行回退
        const updates = {};
        const sys = actor.system;

        // A. 恢复数值 (注意兼容 NumberField 和 SchemaField)
        if (undoData.hpLost > 0) updates["system.resources.hp.value"] = sys.resources.hp.value + undoData.hpLost;

        // 恢复体力，用于野兽
        if (undoData.tiliLost > 0) {
            const currentTili = sys.resources.tili.value;
            updates["system.resources.tili.value"] = currentTili + undoData.tiliLost;
        }

        // Huti 兼容
        const currentHuti = typeof sys.resources.huti === 'object' ? sys.resources.huti.value : sys.resources.huti;
        if (undoData.hutiLost > 0) {
            if (typeof sys.resources.huti === 'object') updates["system.resources.huti.value"] = (currentHuti || 0) + undoData.hutiLost;
            else updates["system.resources.huti"] = (currentHuti || 0) + undoData.hutiLost;
        }

        if (undoData.mpLost > 0) updates["system.resources.mp.value"] = sys.resources.mp.value + undoData.mpLost;

        // B. 恢复怒气 (防御者)
        if (undoData.gainedRage) {
            if (sys.resources.rage.value > 0) {
                updates["system.resources.rage.value"] = sys.resources.rage.value - 1;
            }
        }

        // 应用数值更新
        if (!foundry.utils.isEmpty(updates)) {
            await actor.changeResources(updates, {
                cause: "damageUndo",
                target: actor
            });
        }

        // =====================================================
        // C. 移除状态 (可以不用，因为已经在回血里处理了，所以删掉了)
        // =====================================================


        // 4. 更新卡片状态
        // const content = message.content.replace(
        //     /<button data-action="undoDamage".*?<\/button>/,
        //     `<div style="text-align:center; color:#888; border:1px solid #ccc; padding:5px; background:#eee;">已撤销</div>`
        // );

        // await ChatCardManager._safeUpdateMessage(message, {
        //     content: content,
        //     "flags.xjzl-system.isUndone": true
        // });
        const div = document.createElement("div");
        div.innerHTML = message.content;

        // 精准查找撤销按钮
        const undoBtn = div.querySelector('button[data-action="undoDamage"]');

        if (undoBtn) {
            // 创建替代的提示元素
            const replacement = document.createElement("div");
            replacement.style.cssText = "text-align:center; color:#888; border:1px solid #ccc; padding:5px; background:#eee; font-size:0.85em; margin-top:5px;";
            replacement.innerHTML = '<i class="fas fa-history"></i> 已撤销';

            // 执行替换
            undoBtn.replaceWith(replacement);

            // 更新消息
            await ChatCardManager._safeUpdateMessage(message, {
                content: div.innerHTML,
                "flags.xjzl-system.isUndone": true
            });
            ui.notifications.info("目标状态已回滚。但攻击者获得的怒气与触发的特效需要手动调整。");
        }


    }

    /**
     * 撤销通用治疗工具产生的一次有效资源恢复。
     * @param {ChatMessage} message 带有 targetUuid、资源类型和实际恢复量的治疗卡片。
     */
    static async _undoHealing(message) {
        if (!game.user.isGM && !message.isAuthor) {
            return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.HealCard.UndoForbidden"));
        }
        const flags = message.flags["xjzl-system"] || {};
        const undoData = flags.undoData;
        if (!undoData) return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.HealCard.NoUndoData"));
        if (flags.isUndone) return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.HealCard.AlreadyUndone"));

        const doc = await fromUuid(undoData.targetUuid);
        const actor = doc?.actor || doc;
        if (!actor?.system) return ui.notifications.error(game.i18n.localize("XJZL.UI.Chat.HealCard.TargetMissing"));

        const amount = Math.max(0, Number(undoData.amount) || 0);
        const type = undoData.type;
        if (amount <= 0 || !["hp", "mp", "huti", "tili"].includes(type)) {
            return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.HealCard.InvalidUndoData"));
        }

        const resourceLabel = game.i18n.localize({
            hp: "XJZL.Resources.HP",
            mp: "XJZL.Resources.MP",
            huti: "XJZL.Resources.Huti",
            tili: "XJZL.Creature.Tili"
        }[type]);
        const displayName = doc.name || actor.name;
        const safeName = foundry.utils.escapeHTML(String(displayName ?? ""));
        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: {
                title: game.i18n.localize("XJZL.UI.Chat.HealCard.UndoTitle", { name: displayName }),
                icon: "fas fa-undo"
            },
            content: `<p>${game.i18n.localize("XJZL.UI.Chat.HealCard.UndoConfirm", {
                name: `<strong>${safeName}</strong>`,
                amount,
                type: foundry.utils.escapeHTML(resourceLabel)
            })}</p>`,
            ok: { label: game.i18n.localize("XJZL.UI.Chat.HealCard.Undo") }
        });
        if (!confirmed) return false;

        const updates = {};
        if (type === "hp") {
            updates["system.resources.hp.value"] = Math.max(0, actor.system.resources.hp.value - amount);
        } else if (type === "mp") {
            updates["system.resources.mp.value"] = Math.max(0, actor.system.resources.mp.value - amount);
        } else if (type === "tili") {
            updates["system.resources.tili.value"] = Math.max(0, actor.system.resources.tili.value - amount);
        } else {
            const huti = actor.system.resources.huti;
            const current = Number(typeof huti === "object" ? huti?.value : huti) || 0;
            const path = typeof huti === "object" ? "system.resources.huti.value" : "system.resources.huti";
            updates[path] = Math.max(0, current - amount);
        }

        await actor.changeResources(updates, {
            cause: "healingUndo",
            target: actor
        });

        const div = document.createElement("div");
        div.innerHTML = message.content;
        const undoButton = div.querySelector('button[data-action="undoHealing"]');
        if (undoButton) {
            const replacement = document.createElement("div");
            replacement.style.cssText = "text-align:center; color:#888; border:1px solid #ccc; padding:5px; background:#eee; font-size:0.85em; margin-top:5px;";
            replacement.innerHTML = `<i class="fas fa-history"></i> ${game.i18n.localize("XJZL.UI.Chat.HealCard.Undone")}`;
            undoButton.replaceWith(replacement);
        }

        await ChatCardManager._safeUpdateMessage(message, {
            content: div.innerHTML,
            "flags.xjzl-system.isUndone": true
        });
        ui.notifications.info(game.i18n.localize("XJZL.UI.Chat.HealCard.UndoSuccess", {
            name: displayName,
            amount,
            type: resourceLabel
        }));
    }

    /**
     * Shift 手动结算野兽攻击。野兽不执行人物攻击侧脚本，也不进入人物怒气/动作流程；
     * 仍复用 Actor.applyDamage 和统一的野兽命中后效，保证自动与手动结果一致。
     * @param {Actor} attacker 发起攻击的野兽
     * @param {Item|null} item 虚拟或实际来源物品
     * @param {Object} flags 攻击卡快照
     * @param {ChatMessage} message 原攻击卡
     * @returns {Promise<void>}
     */
    static async _handleManualCreatureDamage(attacker, item, flags, message) {
        const targets = Array.from(game.user.targets).map(t => t.document);
        if (targets.length === 0) {
            ui.notifications.warn("【手动模式】请先在场景中选中至少一个目标。");
            return false;
        }

        const ability = flags.creatureAbility || null;
        // 兼容早于 hasDamage 快照的旧卡：旧卡有正数面板伤害时仍按伤害攻击处理。
        const hasDamage = ability
            ? (ability.hasDamage === true || (ability.hasDamage === undefined && Number(flags.damage) > 0))
            : Number(flags.damage) > 0;
        const baseDamage = hasDamage ? Math.max(0, Number(flags.damage) || 0) : 0;
        const config = await ChatCardManager._promptManualConfig(baseDamage, hasDamage, false);
        if (!config) return false;
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.manualDamageResolution": { status: "inProgress", startedBy: game.user.id }
        });

        const move = item?.system?.moves?.find(m => m.id === (flags.moveId || "basic-attack")) || null;
        const moveElement = move?.element || "none";
        const damageSource = flags.moveId === "opportunity-attack" ? "both" : "basic";
        const contestGroup = targets.length > 1 ? `${message.id}:${foundry.utils.randomID()}` : null;

        for (const target of targets) {
            const targetTokenUuid = ChatCardManager._resolveTargetTokenUuid(target);
            const targetActor = target?.actor || target;
            if (!targetActor) continue;

            const isHit = config.forceHit === true;
            const amount = hasDamage ? Math.max(0, baseDamage + (Number(config.damageMod) || 0)) : 0;
            let targetKanpo = 0;
            let brokenStance = null;
            if (isHit && config.isBroken && targetActor.system?.martial?.stanceActive) {
                ({ targetKanpo, brokenStance } = await ChatCardManager._applyStanceBreak(targetActor, attacker, message));
            }
            const damageResult = hasDamage
                ? await targetActor.applyDamage({
                    amount,
                    type: flags.damageType,
                    targetTokenUuid,
                    attacker,
                    isHit,
                    isCrit: false,
                    applyCritDamage: false,
                    isBroken: config.isBroken,
                    ...(brokenStance ? { brokenStance } : {}),
                    targetKanpo,
                    ignoreBlock: config.ignoreBlock,
                    ignoreDefense: config.ignoreDefense,
                    ignoreStance: config.ignoreStance,
                    ignoreMinDamage: false,
                    isSkill: move ? move.type !== "basic" : false,
                    element: moveElement,
                    move,
                    item,
                    source: damageSource
                })
                : {
                    finalDamage: 0,
                    hpLost: 0,
                    hutiLost: 0,
                    mpLost: 0,
                    tiliLost: 0,
                    isDying: false,
                    isDead: false,
                    rageGained: false,
                    isHit
                };

            if (ability) {
                await ChatCardManager._applyCreaturePostDamage(
                    attacker,
                    targetActor,
                    ability,
                    damageResult,
                    message,
                    isHit,
                    targetTokenUuid,
                    contestGroup
                );
            }

            // 无伤害控制能力只处理命中与后效，不制造 0 伤害结算卡。
            if (!isHit || amount <= 0) continue;
            const content = await renderTemplate(
                "systems/xjzl-system/templates/chat/damage-card.hbs",
                {
                    name: target.name || targetActor.name,
                    img: targetActor.img || target.texture?.src,
                    finalDamage: damageResult.finalDamage,
                    hutiLost: damageResult.hutiLost,
                    hpLost: damageResult.hpLost,
                    mpLost: damageResult.mpLost,
                    tiliLost: damageResult.tiliLost,
                    isDead: damageResult.isDead,
                    isDying: damageResult.isDying,
                    rageGained: damageResult.rageGained,
                    isUndone: false,
                    isCrit: false
                }
            );
            ChatMessage.create({
                author: game.user.id,
                speaker: ChatMessage.getSpeaker({ actor: targetActor }),
                content,
                flags: {
                    "xjzl-system": {
                        type: "damage-card",
                        originMessageId: message.id,
                        undoData: {
                            attackerUuid: attacker.uuid,
                            targetUuid: target.uuid,
                            hpLost: damageResult.hpLost,
                            hutiLost: damageResult.hutiLost,
                            mpLost: damageResult.mpLost,
                            tiliLost: damageResult.tiliLost,
                            gainedDead: damageResult.isDead,
                            gainedDying: damageResult.isDying,
                            gainedRage: damageResult.rageGained
                        }
                    }
                }
            });
        }
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.manualDamageResolution": { status: "completed", targetCount: targets.length }
        });
    }

    /**
     * 处理 Shift+点击 的手动伤害应用
     * 特点：使用当前目标，忽略命中检定，允许 GM 强行覆盖参数
     */
    static async _handleManualDamage(attacker, item, flags, message) {
        if (flags.isCreatureAttack === true) {
            return this._handleManualCreatureDamage(attacker, item, flags, message);
        }

        // 1. 强制获取当前选中的目标
        const targets = Array.from(game.user.targets).map(t => t.document);

        if (targets.length === 0) {
            ui.notifications.warn("【手动模式】请先在场景中选中至少一个目标。");
            return false;
        }

        // 2. 弹出配置窗口 (使用 DialogV2)
        // 默认值逻辑：
        // - 伤害: 0 (修正值)
        // - 暴击: false (是否强制暴击)
        // - 暴击倍率: true (如果暴击了，是否乘倍率)
        // - 击破架招: false
        // - 强制命中: true
        // - 无视格挡/防御: false
        const config = await ChatCardManager._promptManualConfig(flags.damage);
        if (!config) return false;
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.manualDamageResolution": { status: "inProgress", startedBy: game.user.id }
        });

        // 3. 准备数据
        // 基础伤害 = (面板伤害 + 手动修正)，不能小于0
        const finalBaseDamage = Math.max(0, flags.damage + config.damageMod);

        // 4. 循环应用
        const summary = [];
        const contestGroup = targets.length > 1 ? `${message.id}:${foundry.utils.randomID()}` : null;
        let hitCount = 0;
        const move = item.system.moves.find(m => m.id === (flags.moveId || "basic-attack"));
        const cardCastAction = ChatCardManager.resolveCardCastAction(flags, move);
        const moveElement = move ? (move.element || "none") : "none";

        for (const target of targets) {
            const targetTokenUuid = ChatCardManager._resolveTargetTokenUuid(target);
            const targetActor = target.actor || target;
            if (!targetActor) continue;

            // “是否命中（默认命中）”，之所以需要配置这个，是为了触发可能存在的未命中特效
            const isHit = config.forceHit;

            // 构造初始配置 (来源于 GM 弹窗)
            const damageConfig = {
                amount: finalBaseDamage,
                type: flags.damageType,
                ignoreBlock: config.ignoreBlock,
                ignoreDefense: config.ignoreDefense,
                ignoreStance: config.ignoreStance,
                applyCritDamage: config.applyCritDamage,
                // 与自动结算一致：初始化招式属性，preDamage 改写前伤害结算按招式属性取抗性
                element: moveElement,
                ignoreMinDamage: false  // 默认为 false (保底1点伤害)
            };

            // =====================================================
            // 处理手动应用伤害时击破架招效果
            // =====================================================
            // 声明用于统计与补收脚本的破架相关变量
            let targetKanpo = 0;
            let brokenStance = null;
            if (isHit && config.isBroken && targetActor.system.martial?.stanceActive) {
                ({ targetKanpo, brokenStance } = await ChatCardManager._applyStanceBreak(targetActor, attacker, message));
            }
            // =====================================================

            // 执行 PRE_DAMAGE 脚本
            if (isHit) {
                // 与自动结算一致：资格从卡片 flags 恢复，preDamage 中只读
                const allowDamageModifiers = flags.allowDamageModifiers !== false;
                const preDamageContext = {
                    attacker: attacker,
                    target: targetActor,
                    targetTokenUuid: targetTokenUuid,
                    item: item,
                    move: move,
                    element: moveElement,
                    // 与自动结算一致：补传出招时 attack 阶段保存的自定义 flags 快照，出招选择在手动结算中继续生效
                    scriptFlags: flags.scriptFlags || {},
                    // 手动结算同样在逐目标阶段执行 preDamage
                    targetCount: targets.length,
                    // 与自动结算保持一致：提供本次全部目标（Actor）
                    targets: targets.map(t => t?.actor || t).filter(Boolean),
                    outcome: {
                        isHit: true,
                        isCrit: config.isCrit,
                        isBroken: config.isBroken
                    },
                    // 与自动结算一致：破架统计用看破值（只读），供 preDamage 创建的延期请求卡读取
                    targetKanpo: targetKanpo,
                    config: damageConfig,
                    isManual: true
                };
                Object.defineProperty(preDamageContext, "allowDamageModifiers", {
                    get: () => allowDamageModifiers,
                    enumerable: true
                });
                // 与自动结算一致：出招时武器快照（只读），不可枚举注入避免顶层 weapon 与脚本冲突
                injectWeaponArg(preDamageContext, flags.weapon ?? null);
                injectCastActionArgs(preDamageContext, cardCastAction);
                injectCastIdArg(preDamageContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
                await attacker.runScripts(SCRIPT_TRIGGERS.PRE_DAMAGE, preDamageContext, move);
            }

            // 本目标全部有效 preDamage 完成后的攻击输入快照（与自动结算同构），供 hit 脚本创建请求卡。
            const hitDamageConfig = isHit ? {
                amount: damageConfig.amount,
                type: damageConfig.type,
                element: damageConfig.element,
                ignoreBlock: damageConfig.ignoreBlock,
                ignoreDefense: damageConfig.ignoreDefense,
                ignoreStance: damageConfig.ignoreStance,
                applyCritDamage: damageConfig.applyCritDamage,
                ignoreMinDamage: damageConfig.ignoreMinDamage
            } : null;

            // 与自动结算使用同一提交判断：preDamage 设 skipDamage 后取消本笔默认伤害提交
            const skipDefaultDamage = isHit && damageConfig.skipDamage === true;

            // 判断是否为招式
            const isSkillDamage = move.type !== "basic";

            // 判定伤害来源 (source)
            let damageSource = "move";
            if (flags.actionType === "basic-attack") {
                // 如果是趁虚而入，既算普攻也算招式
                damageSource = flags.moveId === "opportunity-attack" ? "both" : "basic";
            }

            // 调用 Actor 伤害接口
            const damageResult = skipDefaultDamage ? {
                finalDamage: 0,
                hpLost: 0,
                hutiLost: 0,
                mpLost: 0,
                tiliLost: 0,
                isDying: false,
                isDead: false,
                rageGained: false,
                isHit: true
            } : await targetActor.applyDamage({
                amount: damageConfig.amount,
                type: damageConfig.type,    // 沿用招式类型
                targetTokenUuid: targetTokenUuid,
                attacker: attacker,
                isHit: isHit,
                isCrit: config.isCrit,     // 强制暴击状态
                applyCritDamage: damageConfig.applyCritDamage, // 是否计算双倍
                isBroken: config.isBroken, // 强制破防
                ...(brokenStance ? { brokenStance } : {}),
                targetKanpo: targetKanpo,               // 用于战斗统计功能
                ignoreBlock: damageConfig.ignoreBlock,
                ignoreDefense: damageConfig.ignoreDefense,
                ignoreStance: damageConfig.ignoreStance,
                ignoreMinDamage: damageConfig.ignoreMinDamage, //是否无视保底伤害
                isSkill: isSkillDamage,
                element: damageConfig.element,
                move: move,
                item: item,
                castAction: cardCastAction,
                source: damageSource       // 注入来源标识
            });

            if (isHit) hitCount++;

            // 与自动结算一致：取消提交时本笔不发结算卡片
            if (isHit && !skipDefaultDamage) {
                // 发送伤害卡片 (复用 damage-card.hbs)
                const templateData = {
                    name: target.name,
                    img: targetActor.img || target.texture?.src,
                    finalDamage: damageResult.finalDamage,
                    hutiLost: damageResult.hutiLost,
                    hpLost: damageResult.hpLost,
                    mpLost: damageResult.mpLost,
                    isDead: damageResult.isDead,
                    isDying: damageResult.isDying,
                    rageGained: damageResult.rageGained,
                    isUndone: false,
                    isCrit: config.isCrit
                };

                const content = await renderTemplate(
                    "systems/xjzl-system/templates/chat/damage-card.hbs",
                    templateData
                );

                // 构造 Undo 数据
                const undoData = {
                    attackerUuid: attacker.uuid,
                    targetUuid: target.uuid,
                    hpLost: damageResult.hpLost,
                    hutiLost: damageResult.hutiLost,
                    mpLost: damageResult.mpLost,
                    gainedDead: damageResult.isDead,
                    gainedDying: damageResult.isDying,
                    gainedRage: damageResult.rageGained
                };

                ChatMessage.create({
                    author: game.user.id,
                    speaker: ChatMessage.getSpeaker({ actor: targetActor }),
                    content: content,
                    flags: {
                        "xjzl-system": {
                            type: "damage-card",
                            originMessageId: message.id,
                            undoData: undoData
                        }
                    }
                });
            }

            // 收集结果用于触发脚本
            const resultEntry = {
                target: targetActor,
                isHit: isHit,
                isCrit: config.isCrit,
                isBroken: config.isBroken,
                // 与自动结算一致：破架统计用看破值，hit 脚本创建延期请求卡时随来源保存
                targetKanpo: targetKanpo,
                baseDamage: finalBaseDamage,
                ...damageResult,
                damageResult: damageResult
            };
            summary.push(resultEntry);

            // 触发 attacker 的 HIT 脚本
            // 即使是手动应用，我们也希望吸血、附毒等特效能触发，这样最符合直觉
            const hitContext = {
                ...resultEntry,
                attacker: attacker,
                targetTokenUuid: targetTokenUuid,
                item: item,
                move: move,
                actionType: "attack", //  动作类型，不再使用type，容易和其他的脚本阶段的type混淆
                damageType: flags.damageType,//  伤害类型 (waigong, neigong 等)
                type: flags.damageType,//  伤害类型，与防御端保持统一
                element: moveElement,//  招式的属性 (taiji, yin, yang 等)
                // 与自动结算的 hit 上下文保持同构，动作分类标记脚本才能统一判断
                scriptFlags: flags.scriptFlags || {},
                // 与自动结算一致：本目标全部有效 preDamage 后的攻击输入快照（只读）
                damageConfig: hitDamageConfig,
                isAttack: true,
                isHeal: false,
                isBuff: false,
                isManual: true // 给脚本一个标记，万一脚本需要区分
            };
            // 与自动结算一致：出招时武器快照（只读），不可枚举注入避免顶层 weapon 与脚本冲突
            injectWeaponArg(hitContext, flags.weapon ?? null);
            if (contestGroup) Object.defineProperty(hitContext, "_contestGroup", { value: contestGroup });
            injectCastActionArgs(hitContext, cardCastAction);
            injectCastIdArg(hitContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
            await attacker.runScripts(SCRIPT_TRIGGERS.HIT, hitContext, move);
        }

        // 5. 触发全局 HIT_ONCE 脚本 & 攻击者回怒
        if (hitCount > 0) {
            // 手动模式也回怒
            const attRage = attacker.system.resources.rage;
            const attNoRecover = attacker.xjzlStatuses?.noRecoverRage;
            const isValidType = ["waigong", "neigong"].includes(flags.damageType);

            if (isValidType && attRage.value < attRage.max && !attNoRecover) {
                await attacker.changeResources({ "system.resources.rage.value": attRage.value + 1 }, {
                    cause: "hitRage",
                    sourceActor: attacker,
                    item,
                    move
                });
            }
        }

        const globalContext = {
            targets: summary,
            hitCount: hitCount,
            baseDamage: finalBaseDamage,
            attacker: attacker,
            item: item,
            move: move,
            // --- 补充一些参数 ---
            actionType: "attack",//  动作类型，不再使用type，容易和其他的脚本阶段的type混淆
            damageType: flags.damageType,//  伤害类型 (waigong, neigong 等)
            type: flags.damageType,//  伤害类型，与防御端保持统一
            element: moveElement,//  招式的属性 (taiji, yin, yang 等)
            hasCrit: summary.some(t => t.isCrit), // 与自动结算对齐：本次动作是否有任一目标暴击
            isManual: true,
            scriptFlags: flags.scriptFlags || {}
        };
        // 与自动结算一致：出招时武器快照（只读），不可枚举注入避免顶层 weapon 与脚本冲突
        injectWeaponArg(globalContext, flags.weapon ?? null);
        injectCastActionArgs(globalContext, cardCastAction);
        injectCastIdArg(globalContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
        await attacker.runScripts(SCRIPT_TRIGGERS.HIT_ONCE, globalContext, move);
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.manualDamageResolution": { status: "completed", targetCount: targets.length }
        });
    }

    /**
     * 弹出详细的手动伤害配置窗口
     */
    static async _promptManualConfig(baseDamage, allowDamageModifier = true, allowCritical = true) {
        const damageModifierControl = allowDamageModifier
            ? `<input type="number" name="damageMod" value="0" style="text-align:center; background:rgba(0,0,0,0.05);"/>
                <p class="notes">在原伤害基础上增减数值</p>`
            : `<input type="number" name="damageMod" value="0" disabled style="text-align:center; background:rgba(0,0,0,0.05);"/>
                <p class="notes">该特性没有伤害，手动结算只处理命中与后效。</p>`;
        const criticalControl = allowCritical
            ? `<div class="form-group">
                <label>是否暴击</label>
                <input type="checkbox" name="isCrit"/>
            </div>

            <div class="form-group">
                <label>可以造成暴击伤害</label>
                <input type="checkbox" name="applyCritDamage" checked/>
            </div>`
            : `<div class="form-group">
                <label>暴击</label>
                <input type="checkbox" disabled/>
                <p class="notes">${game.i18n.localize("XJZL.Creature.Check.BeastNoCritical")}</p>
            </div>`;
        const content = `
        <div class="xjzl-dialog-content" style="padding:5px;">
            <div class="form-group">
                <label style="font-weight:bold;">当前面板伤害</label>
                <div style="font-family:monospace; font-size:1.2em; text-align:right;">${baseDamage}</div>
            </div>
            
            <hr>

            <div class="form-group">
                <label>伤害修正</label>
                ${damageModifierControl}
            </div>

            <div class="form-group">
                <label>是否命中</label>
                <input type="checkbox" name="forceHit" checked/>
            </div>

            ${criticalControl}

            <div class="form-group">
                <label>强制破架(击破架招)</label>
                <input type="checkbox" name="isBroken"/>
            </div>

            <div class="form-group">
                <label>无视格挡</label>
                <input type="checkbox" name="ignoreBlock"/>
            </div>

            <div class="form-group">
                <label>无视防御 (内/外)</label>
                <input type="checkbox" name="ignoreDefense"/>
            </div>

            <div class="form-group">
                <label>无视架招</label>
                <input type="checkbox" name="ignoreStance"/>
            </div>
        </div>
        `;

        return foundry.applications.api.DialogV2.prompt({
            window: { title: "手动应用伤害 (GM干预)", icon: "fas fa-wrench", width: 360 },
            content: content,
            ok: {
                label: "执行",
                icon: "fas fa-check",
                callback: (event, button) => {
                    const formData = new FormData(button.form);
                    return {
                        damageMod: parseInt(formData.get("damageMod")) || 0,
                        forceHit: formData.get("forceHit") === "on",
                        isCrit: formData.get("isCrit") === "on",
                        applyCritDamage: formData.get("applyCritDamage") === "on",
                        isBroken: formData.get("isBroken") === "on",
                        ignoreBlock: formData.get("ignoreBlock") === "on",
                        ignoreDefense: formData.get("ignoreDefense") === "on",
                        ignoreStance: formData.get("ignoreStance") === "on"
                    };
                }
            },
            rejectClose: false // 点击关闭或ESC返回 null
        });
    }

    /**
     * 执行属性判定
     * 响应 requestSave 卡片上的判定按钮
     * 1. 验证权限并读取 Actor 属性进行投掷 (或按 Ctrl 手动录入结果)
     * 2. 比对 DC 确定成功/失败
     * 3. 根据结果执行封装好的 Effect / Damage 逻辑
     * 4. 原地刷新卡片 UI
     * @param {Boolean} autoFail 按住 Shift 时为 true，跳过弹窗直接判定失败
     * @param {Boolean} manualInput 按住 Ctrl 时为 true，弹窗手动录入结果 (GM 线下实体骰等场景)
     */
    static async _rollSave(flags, message, autoFail = false, manualInput = false) {
        // 本地重复点击保护：检定与后果结算全程互斥，连点在投掷前即被拦截。
        // 不承诺跨客户端唯一执行：不同客户端同时点击同一张卡片仍可能重复结算。
        if (ChatCardManager._settlingOutcomeMessages.has(message.id)) {
            return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.SaveSettling"));
        }
        ChatCardManager._settlingOutcomeMessages.add(message.id);
        try {
            // 1. 获取防御者 (Flags 里存的是 targetUuid)
            const targetUuid = flags.targetUuid;
            const doc = await fromUuid(targetUuid);
            const actor = doc?.actor || doc;

            if (!actor) return ui.notifications.warn("目标已不存在。");

            // 权限检查：只有拥有者或GM可以点
            if (!actor.isOwner) return ui.notifications.warn("你没有权限操作此角色。");

            const dc = flags.dc || 10;
            let total;
            // 手动录入没有真实骰子与属性加值拆分，置空后结果块改用"手动输入"格式显示
            let attrVal = null;
            let extraVal = 0;
            let bonusVal = 0;
            let diceFormula = "1d20";
            let diceResult = null;

            if (manualInput) {
                // Ctrl+点击：直接录入一个结果数值；null=取消，NaN=输入无效
                // (DialogV2 ok 回调返回 nullish 时 promise 会 resolve 成按钮 action 字符串，无效输入必须用 NaN 哨兵)
                const labelKey = CONFIG.XJZL.attributes[flags.attribute] ||
                    CONFIG.XJZL.skills[flags.attribute] ||
                    CONFIG.XJZL.arts[flags.attribute] ||
                    CONFIG.XJZL.weaponTypes[flags.attribute] ||
                    flags.attribute;
                const attrLabel = game.i18n.localize(labelKey);
                total = await ChatCardManager._promptManualCheckResult(actor, `${attrLabel} · DC ${dc}`);
                if (total === null || !Number.isFinite(total)) return;
            } else {
                // 2. 调用 Actor 的检定方法
                // 这会弹出一个新的聊天卡片显示骰子结果
                // 读取 flags.level (发起请求时设定的优劣势)
                const requestBonus = flags.bonus || 0;
                const roll = await actor.rollAttributeTest(flags.attribute, {
                    level: flags.level || 0,
                    skipDialog: autoFail,      // 如果按了Shift，直接跳过弹窗
                    bonus: autoFail ? -999 : requestBonus
                });

                if (!roll) return; // 防呆，万一取消了

                // 3. 比对结果
                total = roll.total;

                // 这是我们在 Actor.rollAttributeTest 里传入的
                attrVal = roll.data.val || 0;
                extraVal = roll.data.extra || 0;
                bonusVal = roll.data.bonus || 0;
                diceFormula = roll.formula?.split(" ")[0] || "1d20";
                diceResult = roll.terms[0].total; // 骰子本身的结果
            }

            const isSuccess = total >= dc;
            await ChatCardManager._safeUpdateMessage(message, {
                "flags.xjzl-system.resolution": { status: "inProgress", startedBy: game.user.id }
            });

                // 4. 处理结果 (组装 HTML)
                let resultHtml = "";
                let color = "";

                // ==========================================================
                // 内部辅助函数：统一处理 AE 的施加与 伤害/资源的扣除
                // ==========================================================
                const processEffectsAndDamage = async (effectsConfig, damageConfig, removeStance = false) => {
                    let html = "";

                    // --- A. 应用状态 (Effects) ---
                    if (effectsConfig) {
                        // 标准化为数组
                        const effectsData = Array.isArray(effectsConfig) ? effectsConfig : [effectsConfig];
                        // 用于收集成功应用的名字，显示在卡片上
                        const appliedNames = [];

                        // 使用管理器逐个添加，自动处理本地化、叠层和刷新
                        for (const e of effectsData) {
                            let effectData;
                            // 支持直接传入字符串 ID (如 "dianxue")
                            if (typeof e === "string") {
                                effectData = { id: e, origin: message.uuid, disabled: false };
                            } else {
                                // 是对象，直接展开
                                effectData = { ...e, origin: message.uuid, disabled: false };
                            }

                            const count = Number(effectData.count);
                            delete effectData.count;

                            // 调用核心管理器
                            const createdEffect = await ActiveEffectManager.addEffect(
                                actor,
                                effectData,
                                Number.isInteger(count) && count > 0 ? count : 1
                            );
                            if (createdEffect) {
                                appliedNames.push(createdEffect.name);
                            }
                        }

                        // 在卡片上追加一行小字
                        if (appliedNames.length > 0) {
                            const appliedLabel = game.i18n.localize("XJZL.UI.Chat.RequestSave.EffectApplied");
                            html += `<div style="font-size:0.8em; margin-top:5px; padding:2px; background:rgba(0,0,0,0.05); border-radius:4px;">
                                ${appliedLabel}: <b>${appliedNames.join(", ")}</b>
                            </div>`;
                        }
                    }

                    // --- B. 应用数值惩罚 (扣资源或造成伤害) ---
                    if (damageConfig) {
                        // 1. 解析参数：类型与空值检查必须先于数值转换——Number() 会把
                        // null、""、false、[] 折算为 0、把 true 折算为 1，这些是录入错误
                        // 而不是合法零。只有 number 类型的有限非负数值（含明确合法的零）
                        // 才调用伤害/流失 API，不得触发受击后效，不能作为延期标记过滤。
                        const amount = damageConfig.value;
                        const valueInvalid = typeof amount !== "number"
                          || !Number.isFinite(amount) || amount < 0;
                        const typeKey = damageConfig.type || "hp";    // 默认为气血

                        // 判断 typeKey 是否在系统定义的伤害类型中 (如 poison, fire, waigong)
                        // 注意：CONFIG.XJZL.damageTypes 包含了 liushi, none 等
                        const isDamageType = CONFIG.XJZL.damageTypes && (typeKey in CONFIG.XJZL.damageTypes);

                        // 尝试解析发起者：检定卡结算已脱离攻击者脚本栈，来源必须显式恢复，
                        // 否则伤害/资源变化会把目标自己当成来源，污染统计与 resourceChanged。
                        let attacker = null;
                        if (flags.attackerUuid) {
                            const attDoc = await fromUuid(flags.attackerUuid);
                            attacker = attDoc?.actor || attDoc;
                        }

                        // 原攻击来源恢复：Item 按 UUID 在本地或 GM 路径还原，招式为随卡普通字段。
                        // 使[空]、北冥护体、洛神反噬等受击脚本在真实结算阶段读到正确来源；
                        // 无来源请求这些值保持 null，沿用原缺省行为。
                        let sourceItem = null;
                        if (flags.sourceItemUuid) {
                            sourceItem = await fromUuid(flags.sourceItemUuid);
                        }
                        const sourceMove = flags.sourceMove || null;

                        if (valueInvalid) {
                            // 录入错误：拒绝本笔结算并报告；状态等其他后果照常执行
                            ChatCardManager._reportInvalidOutcomeValue(damageConfig);
                            html += `<div style="font-size:0.8em; margin-top:5px; padding:2px; background:rgba(255,0,0,0.15); color:#8b0000; border-radius:4px;">
                                <i class="fas fa-triangle-exclamation"></i> 后果数值非法，已拒绝结算（请检查招式脚本录入）
                            </div>`;
                        } else if (isDamageType) {
                            // === 分支 1: 造成伤害 (走 applyDamage) ===
                            // 这样可以计算抗性、护体抵扣、触发受击特效等

                            // 调用伤害逻辑
                            // 判定触发的伤害为真实伤害：默认命中；单笔字段按契约默认值读取，
                            // 不再保留请求层的默认穿透/保底豁免，需要时在后果内显式配置。
                            const damageResult = await actor.applyDamage({
                                amount: amount,
                                type: typeKey,
                                targetTokenUuid: flags.targetTokenUuid || ChatCardManager._resolveTargetTokenUuid(doc),
                                attacker: attacker,
                                isHit: true,
                                isCrit: damageConfig.isCrit === true,
                                applyCritDamage: damageConfig.applyCritDamage !== false,
                                ignoreBlock: damageConfig.ignoreBlock === true,
                                ignoreDefense: damageConfig.ignoreDefense === true,
                                ignoreStance: damageConfig.ignoreStance === true,
                                element: damageConfig.element || "none",
                                ignoreMinDamage: damageConfig.ignoreMinDamage === true,
                                // 延期原攻击的显式映射；无来源请求不覆盖 applyDamage 缺省值
                                ...(damageConfig.castAction ? { castAction: damageConfig.castAction } : {}),
                                ...(flags.source ? { source: flags.source } : {}),
                                ...(flags.isBroken ? { isBroken: true } : {}),
                                ...(flags.isSkill === false ? { isSkill: false } : {}),
                                ...(Number.isFinite(flags.targetKanpo) ? { targetKanpo: flags.targetKanpo } : {}),
                                ...(sourceItem ? { item: sourceItem } : {}),
                                ...(sourceMove ? { move: sourceMove } : {})
                            });

                            // 构造显示文本 (显示实际损失)
                            const losses = [];
                            if (damageResult.hutiLost > 0) losses.push(`${damageResult.hutiLost} 护体`);
                            if (damageResult.hpLost > 0) losses.push(`${damageResult.hpLost} 气血`);
                            if (damageResult.mpLost > 0) losses.push(`${damageResult.mpLost} 内力`);

                            const typeLabel = game.i18n.localize(CONFIG.XJZL.damageTypes[typeKey]);
                            // 实际损失优先展示：零输入仍可能因目标受击脚本（如肝肠断）产生实际扣减，
                            // 不能被"零输入"提示遮盖；仅在确认无任何损失时才给出零输入/被抵消说明
                            const lossText = losses.length > 0
                                ? losses.join(", ")
                                : (damageResult.immune ? "免疫" : (amount === 0 ? "零输入" : "被防御或抗性抵消"));

                            html += `<div style="font-size:0.8em; margin-top:5px; padding:2px; background:rgba(255,0,0,0.1); color:#8b0000; border-radius:4px;">
                                <i class="fas fa-bolt"></i> 受到 <b>${amount}</b> 点${typeLabel}伤害<br>
                                <span style="color:#555;">(实际结算: -${lossText})</span>
                            </div>`;

                        }
                        else if (amount > 0) {
                            // === 分支 2: 直接资源流失 (走 applyHealing) ===
                            // 用于 hp, mp, rage, tili 等非伤害类型的直接扣除 (Cost)；零流失不产生实际变更

                            // 流失来源是检定发起者；不传 healer 会被系统当成目标自己，resourceChanged/统计随之失真
                            await actor.applyHealing({
                                amount: -amount,
                                type: typeKey,
                                showScrolling: true,
                                healer: attacker,
                                ...(sourceItem ? { item: sourceItem } : {}),
                                ...(sourceMove ? { move: sourceMove } : {})
                            });

                            // 简单的字典映射
                            const typeLabels = {
                                hp: "气血", mp: "内力", neili: "内力",
                                rage: "怒气", huti: "护体", tili: "体力"
                            };
                            const label = typeLabels[typeKey] || typeKey;

                            html += `<div style="font-size:0.8em; margin-top:5px; padding:2px; background:rgba(255,0,0,0.1); color:#8b0000; border-radius:4px;">
                                <i class="fas fa-heart-broken"></i> <b>${amount}</b> 点${label}流失
                            </div>`;
                        }
                    }

                    if (removeStance && actor.system.martial?.stanceActive) {
                        await actor.stopStance();
                        html += `<div style="font-size:0.8em; margin-top:5px; padding:2px; background:rgba(192,57,43,0.1); color:#8b0000; border-radius:4px;">
                            <i class="fas fa-shield-halved"></i> 架招已解除
                        </div>`;
                    }
                    return html;
                };

                if (isSuccess) {
                    color = "#27ae60"; // Green
                    resultHtml = `
                        <div style="color:${color}; font-weight:bold; font-size:1.2em;">
                            <i class="fas fa-check-circle"></i> ${game.i18n.localize("XJZL.UI.Chat.RequestSave.Success")}
                        </div>
                        <div style="font-size:0.8em; color:#666;">${game.i18n.localize("XJZL.UI.Chat.RequestSave.SuccessHint")}</div>
                    `;
                    // === 成功文本 ===
                    if (flags.successText) {
                        resultHtml += `
                        <div style="margin-top:5px; padding:5px; background:rgba(39, 174, 96, 0.1); border-radius:4px; font-size:0.9em; color:#1e8449;">
                            <i class="fas fa-info-circle"></i> ${flags.successText}
                        </div>`;
                    }
                    // 执行成功的 Effect 与 伤害
                    resultHtml += await processEffectsAndDamage(flags.onSuccess, flags.damageOnSuccess, flags.removeStanceOnSuccess);

                } else {
                    color = "#c0392b"; // Red
                    resultHtml = `
                        <div style="color:${color}; font-weight:bold; font-size:1.2em;">
                            <i class="fas fa-times-circle"></i> ${game.i18n.localize("XJZL.UI.Chat.RequestSave.Failure")}
                        </div>
                        <div style="font-size:0.8em; color:#666;">${game.i18n.localize("XJZL.UI.Chat.RequestSave.FailureHint")}</div>
                    `;
                    // === 失败文本 ===
                    if (flags.failureText) {
                        resultHtml += `
                        <div style="margin-top:5px; padding:5px; background:rgba(192, 57, 43, 0.1); border-radius:4px; font-size:0.9em; color:#922b21;">
                            <i class="fas fa-exclamation-circle"></i> ${flags.failureText}
                        </div>`;
                    }
                    // 执行失败的 Effect 与 伤害
                    resultHtml += await processEffectsAndDamage(flags.onFail, flags.damageOnFail, flags.removeStanceOnFail);
                }

                // 5. 更新卡片 (禁用按钮，显示结果)
                // 构造替换 HTML
                // 手动录入没有骰式拆分，摘要行显示"手动输入 = 总值"
                const formatModTerm = (val) => (val >= 0 ? ` + ${val}` : ` - ${Math.abs(val)}`);
                const extraTerms = `${extraVal ? formatModTerm(extraVal) : ""}${bonusVal ? formatModTerm(bonusVal) : ""}`;
                const rollSummary = diceResult === null
                    ? `${game.i18n.localize("XJZL.UI.ManualInput")} = <span style="font-size:1.5em; font-weight:bold;">${total}</span> vs DC ${dc}`
                    : `${diceFormula}(${diceResult})${formatModTerm(attrVal)}${extraTerms} = <span style="font-size:1.5em; font-weight:bold;">${total}</span> vs DC ${dc}`;
                const resultBlock = `
                    <div style="text-align:center; padding:8px; background:#fff; border:1px solid ${color}; border-radius:4px; margin-top:5px;">
                        <div style="font-size:0.9em; color:#555; margin-bottom:4px;">
                            ${rollSummary}
                        </div>
                        ${resultHtml}
                    </div>
                `;

                // 替换原来放置按钮的 .card-buttons 区域
                const div = document.createElement("div");
                div.innerHTML = message.content;

                const btnContainer = div.querySelector(".card-buttons");

                if (btnContainer) {
                    btnContainer.outerHTML = resultBlock;
                    await ChatCardManager._safeUpdateMessage(message, {
                        content: div.innerHTML,
                        "flags.xjzl-system.resolution": {
                            status: "completed",
                            outcome: isSuccess ? "success" : "failure",
                            total
                        }
                    });
                } else {
                    throw new Error("XJZL | 无法在卡片中找到 .card-buttons 容器");
                }
            return true;
        } catch (error) {
            await ChatCardManager._markInterrupted(message, "rollSave");
            throw error;
        } finally {
            ChatCardManager._settlingOutcomeMessages.delete(message.id);
        }
    }
    /** 只合并同一次出招、同一发起条件的不同目标。已分别投过时不再追问。 */
    static _contestPeers(message, flags) {
        if (!flags.contestGroup) return [];
        const config = flags.config;
        const peers = game.messages.contents.filter(card => {
            const f = card.flags?.["xjzl-system"];
            return f?.type === "contest-request" && f.contestGroup === flags.contestGroup
                && f.attackerUuid === flags.attackerUuid && card.author === message.author
                && f.config.attAttr === config.attAttr && f.config.attBonus === config.attBonus
                && f.config.label === config.label && canReadCard(card);
        });
        const targets = new Set();
        for (const card of peers) {
            const f = card.flags["xjzl-system"];
            const target = f.targetTokenUuid || f.defenderUuid;
            if (targets.has(target) || f.state.attRoll || f.state.isCompleted || !hasCardButton(card, "rollContest", "attacker")) return [];
            targets.add(target);
        }
        return peers.length > 1 ? peers : [];
    }


    /**
     * 处理对抗中的单方投掷
     * @param {String} role "attacker" | "defender"
     * @param {Boolean} autoFail 按住 Shift 时为 true，跳过弹窗直接判定失败
     * @param {Boolean} manualInput 按住 Ctrl 时为 true，弹窗手动录入结果
     *                              (用于 AOE 对抗发起者只掷一次、或 GM 线下实体骰的场景)
     */
    static async _onContestRoll(role, flags, message, autoFail = false, manualInput = false) {
        // 1. 获取当前内存中的状态（仅用于初步检查，防止重复点击）
        const currentState = message.flags["xjzl-system"]?.state || {};
        const updateKey = role === "attacker" ? "attRoll" : "defRoll";

        // 如果本地状态显示已经投过了，阻止点击
        if (currentState[updateKey]) return;

        // 本地重复点击保护（按方）：同一方连点在投掷前即被拦截，避免二次检定覆盖骰值。
        // 双方独立投掷；自动化结算另由活动 GM 原子领取一次执行权。
        const rollGuardKey = contestRollKey(message.id, flags, role);
        // 逐目标脚本可能还在发卡。只限制发起方，任何目标都可提前应对。
        if (role === "attacker" && flags.contestGroup) {
            const originId = flags.contestGroup.split(":")[0];
            if (["applyDamage", "applyHeal"].some(action => this._settlingOutcomeMessages.has(`${originId}:${action}`))) {
                ui.notifications.info(game.i18n.localize("XJZL.UI.ContestGroupPending"));
                return false;
            }
        }
        if (ChatCardManager._settlingOutcomeMessages.has(rollGuardKey)) {
            return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.SideRolling"));
        }
        ChatCardManager._settlingOutcomeMessages.add(rollGuardKey);
        try {

            // 2. 获取 Actor
            const uuid = role === "attacker" ? flags.attackerUuid : flags.defenderUuid;
            const doc = await fromUuid(uuid);
            const actor = doc?.actor || doc;

            if (!actor) return ui.notifications.warn("角色已不存在。");
            if (!actor.isOwner) return ui.notifications.warn("你没有权限操作此角色。");

            // 3. 执行属性检定 (或手动录入结果)
            const config = flags.config || {};
            const attrKey = role === "attacker" ? config.attAttr : config.defAttr;

            // 直接失败仍只作用于当前卡。共用模式也支持手输一次结果。
            const peers = role === "attacker" && !autoFail ? this._contestPeers(message, flags) : [];
            let cards = [message];
            if (peers.length) {
                const choice = await foundry.applications.api.DialogV2.wait({
                    window: { title: game.i18n.localize("XJZL.UI.ContestGroupTitle") },
                    content: game.i18n.format("XJZL.UI.ContestGroupHint", { count: peers.length }),
                    buttons: [
                        { action: "share", label: game.i18n.localize("XJZL.UI.ContestGroupShare"), default: true, callback: () => "share" },
                        { action: "separate", label: game.i18n.localize("XJZL.UI.ContestGroupSeparate"), callback: () => "separate" }
                    ],
                    rejectClose: false,
                    close: () => null
                });
                if (!choice) return false;
                if (choice === "share") cards = peers;
            }
            let rollData;
            if (manualInput) {
                // 手动模式只负责产出一个 total；后续写卡、完成检查与自动化结算和正常投掷共用同一条路径，
                // 所以无论哪一方后补的结果，都会正常触发对抗结算
                const manualTotal = await ChatCardManager._promptManualCheckResult(
                    actor,
                    (role === "attacker" ? config.attLabel : config.defLabel) || attrKey
                );
                // null = 用户取消；NaN = 输入为空或非法 (DialogV2 回调返回 nullish 时会 resolve 成按钮 action 字符串，
                // 所以无效输入必须用 NaN 哨兵传递，不能返回 null)
                if (manualTotal === null || !Number.isFinite(manualTotal)) return;
                rollData = {
                    total: manualTotal,
                    formula: game.i18n.localize("XJZL.UI.ManualInput")
                };
            } else {
                // === 提取对应的临时修正值 ===
                const specificBonus = role === "attacker" ? (config.attBonus || 0) : (config.defBonus || 0);
                const roll = await actor.rollAttributeTest(attrKey, {
                    chatMessage: false,
                    skipDialog: autoFail, // 按住 Shift 直接跳过弹窗
                    // 如果没按 Shift，传入特定的 bonus；如果按了，强制 -999
                    bonus: autoFail ? -999 : specificBonus
                });

                if (!roll) return;

                rollData = {
                    total: roll.total,
                    formula: roll.formula
                };
            }

            // 只共用发起方骰值。各卡独立保留应对方结果、胜负和 GM 后果领取。
            for (const card of cards) {
                const latest = game.messages.get(card.id);
                const state = latest?.flags?.["xjzl-system"]?.state;
                if (!canReadCard(latest) || !actor.isOwner || state?.[updateKey] || state?.isCompleted) continue;
                await this._recordContestRoll(latest, updateKey, rollData);
            }
            return true;
        } finally {
            ChatCardManager._settlingOutcomeMessages.delete(rollGuardKey);
        }
    }

    /** 只更新当前方，双方均已投骰时沿用原卡的独立结算流程。 */
    static async _recordContestRoll(message, updateKey, rollData) {
        const updatePath = `flags.xjzl-system.state.${updateKey}`;

        await ChatCardManager._safeUpdateMessage(message, {
            [updatePath]: rollData
        });

        // =====================================================
        // 5. 重新获取最新状态 (Re-fetch State)
        // =====================================================
        // 等待数据库更新完毕后，重新从 game.messages 获取该消息的最新实例
        // 这样能确保我们看到的是 双方都更新后（如果有的话）的状态
        const freshMessage = game.messages.get(message.id);
        const freshFlags = freshMessage.flags["xjzl-system"];
        const freshState = freshFlags.state;

        // 6. 双方骰值齐备后，请求活动 GM 在串行队列中领取并完成后果。
        let outcomeCompletedByGM = false;
        if (freshState.attRoll && freshState.defRoll && !freshState.isCompleted && !freshState.resolution?.status) {
            const winner = freshState.attRoll.total >= freshState.defRoll.total ? "attacker" : "defender";
            const activeGM = game.users.activeGM;
            if (!activeGM && freshMessage.isAuthor && !ChatCardManager._hasContestAutomation(freshFlags, winner)) {
                await ChatCardManager._safeUpdateMessage(freshMessage, {
                    "flags.xjzl-system.state.isCompleted": true,
                    "flags.xjzl-system.state.winner": winner,
                    "flags.xjzl-system.state.executedLog": [],
                    "flags.xjzl-system.state.resolution": { status: "completed" }
                });
            } else {

                // 本地重复点击保护减少同客户端重复 socket 请求；跨客户端唯一性由 GM 侧领取保证。
                if (ChatCardManager._settlingOutcomeMessages.has(message.id)) {
                    return ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ContestSettling"));
                }
                ChatCardManager._settlingOutcomeMessages.add(message.id);
                try {
                    outcomeCompletedByGM = await ChatCardManager._requestContestOutcome(freshMessage.uuid);
                    if (!outcomeCompletedByGM) ui.notifications.warn(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ContestClaimFailed"));
                } catch (error) {
                    console.error("XJZL | 无法将对抗后果交给活动 GM:", error);
                    ui.notifications.error(game.i18n.localize("XJZL.UI.Chat.OutcomeGuard.ContestClaimFailed"));
                } finally {
                    ChatCardManager._settlingOutcomeMessages.delete(message.id);
                }
            }
        }

        // 活动 GM 的领取处理器已刷新完成卡；其他路径统一从最新状态重绘。
        if (!outcomeCompletedByGM) await ChatCardManager._refreshContestCard(game.messages.get(message.id));
    }

    /**
     * 弹窗读取手动输入的检定结果 (对抗卡与豁免卡共用)
     * @param {Actor} actor 检定者 (仅用于显示名字)
     * @param {String} attrLabel 已本地化的属性/对抗标签 (豁免卡可附带 DC 提示)
     * @returns {Promise<Number|null>} 输入的数值；关闭/ESC 返回 null，空输入或非法输入返回 NaN
     *   (DialogV2 约定 ok 回调返回 nullish 时 promise 会 resolve 成按钮 action 字符串，因此无效输入用 NaN 哨兵)
     */
    static async _promptManualCheckResult(actor, attrLabel) {
        const nameText = foundry.utils.escapeHTML(actor.name);
        const label = foundry.utils.escapeHTML(String(attrLabel));
        return foundry.applications.api.DialogV2.prompt({
            window: { title: game.i18n.localize("XJZL.UI.ManualResultTitle"), icon: "fas fa-dice", width: 320 },
            content: `
            <div class="xjzl-dialog-content" style="padding:5px;">
                <p style="margin:0 0 6px; font-weight:bold;">${nameText} · ${label}</p>
                <input type="number" name="manualResult" autofocus
                    style="width:100%; text-align:center; font-size:1.2em;" />
            </div>`,
            ok: {
                label: game.i18n.localize("XJZL.UI.Confirm"),
                icon: "fas fa-check",
                callback: (event, button) => {
                    const raw = new FormData(button.form).get("manualResult");
                    // 空输入不能落到 Number(""): 0，必须是 NaN 哨兵 (见 JSDoc)
                    if (raw === null || String(raw).trim() === "") return NaN;
                    return Number(raw);
                }
            },
            rejectClose: false // 点击关闭或 ESC 返回 null
        });
    }

    /**
     * 执行对抗的自动化后果
     * @param {String} winner "attacker" | "defender"
     * @param {Object} flags 原始 flags
     * @returns {Array<String>} 执行结果日志数组
     */
    static async _executeContestAutomation(winner, flags, message) {
        const outcomeConfig = flags.config.outcome || {};
        const logs = [];

        // 1. 确定使用的是 win 配置还是 lose 配置
        // outcome 配置是基于“发起者视角”的
        // 如果 attacker 赢，用 outcome.win
        // 如果 defender 赢，用 outcome.lose
        const config = (winner === "attacker") ? outcomeConfig.win : outcomeConfig.lose;
        if (!config) return logs; // 没有配置

        // 2. 获取 Actor 实例（保留 Token 文档引用，以便延期对抗伤害定位精确受击 Token）
        const attackerDoc = await fromUuid(flags.attackerUuid);
        const defenderDoc = await fromUuid(flags.defenderUuid);
        const attacker = attackerDoc?.actor || attackerDoc;
        const defender = defenderDoc?.actor || defenderDoc;

        if (!attacker || !defender) return ["错误：无法找到参与者，自动化中止。"];

        // 原攻击来源恢复：Item 按 UUID 在本地或 GM 路径还原，招式为随卡普通字段；
        // 仅延期的原攻击后果 (targetDamage) 与发起者自身恢复继承该来源，
        // 反噬 (selfDamage) 按自己的语义配置来源，不因保存了原攻击来源就无条件继承。
        let sourceItem = null;
        if (flags.sourceItemUuid) {
            sourceItem = await fromUuid(flags.sourceItemUuid);
        }
        const moveSourceContext = {
            attacker,
            item: sourceItem,
            move: flags.sourceMove || null,
            source: flags.source,
            isBroken: flags.isBroken,
            isSkill: flags.isSkill,
            targetTokenUuid: flags.targetTokenUuid || ChatCardManager._resolveTargetTokenUuid(defenderDoc),
            // 破架统计所需的看破值：随延期请求卡保存，真实后果按原值计入统计
            targetKanpo: flags.targetKanpo
        };

        // === A. 处理 AE (Case 1 & 2) ===

        // 给发起者加状态 (Self Effect)
        if (config.selfEffect) {
            const results = await ChatCardManager._applyEffectHelper(attacker, config.selfEffect, message);
            logs.push(...results.map(result => ChatCardManager._formatEffectOutcome("发起者", result)));
        }

        // 给对抗者加状态 (Target Effect)
        if (config.targetEffect) {
            const results = await ChatCardManager._applyEffectHelper(defender, config.targetEffect, message);
            logs.push(...results.map(result => ChatCardManager._formatEffectOutcome("对抗者", result)));
        }

        // === B. 处理资源 (Case 3 & 4) ===

        // 发起者获得资源 (Self Recovery)
        if (config.selfRecovery) {
            const res = await ChatCardManager._applyResourceHelper(attacker, config.selfRecovery, 1, moveSourceContext); // 1 = 加
            if (res) logs.push(`发起者恢复: ${res}`);
        }

        // 对抗者扣除资源 (Target Damage)
        if (config.targetDamage) {
            const res = await ChatCardManager._applyResourceHelper(defender, config.targetDamage, -1, moveSourceContext); // -1 = 减
            if (res) logs.push(`对抗者受到: ${res}`);
        }

        // 发起者受到反噬 (Self Damage - 如果配置了的话)
        if (config.selfDamage) {
            const res = await ChatCardManager._applyResourceHelper(attacker, config.selfDamage, -1);
            if (res) logs.push(`发起者反噬: ${res}`);
        }

        return logs;
    }

    // --- 辅助：安全应用 AE ---
    static async _applyEffectHelper(actor, effectRef, message) {
        // JSDoc 声明支持数组（如 ["prone", "fushen"]），保留每项实际结算结果供卡片说明。
        if (Array.isArray(effectRef)) {
            const results = [];
            for (const ref of effectRef) {
                results.push(...await ChatCardManager._applyEffectHelper(actor, ref, message));
            }
            return results;
        }

        let effectData = {};

        // 情况 A: 传入的是字符串 ID (如 "prone", "dianxue")
        if (typeof effectRef === "string") {
            // 1. 从系统配置中查找完整数据
            const statusConfig = CONFIG.statusEffects[effectRef];

            if (statusConfig) {
                // 2. 找到预设：进行合并
                effectData = {
                    ...statusConfig, // 展开预设 (包含 icon, changes, etc.)
                    name: game.i18n.localize(statusConfig.name), // 确保本地化
                    // 如果系统有描述字段，也带上
                    description: statusConfig.description ? game.i18n.localize(statusConfig.description) : ""
                };
            } else {
                // 3. 没找到预设：做一个保底对象
                console.warn(`XJZL | 未在 CONFIG.statusEffects 中找到 ID 为 "${effectRef}" 的状态。`);
                effectData = {
                    id: effectRef,
                    name: effectRef, // 只能用 ID 当名字了
                    icon: "icons/svg/mystery-man.svg"
                };
            }
        }
        // 情况 B: 传入的是对象 (自定义 Effect 数据)
        else {
            effectData = foundry.utils.deepClone(effectRef);
        }

        // 4. 注入来源 (必须步骤)
        effectData.origin = message.uuid;

        // 5. 调用你的管理器；请求卡可在对象中携带一次性叠层数。
        const count = Number(effectData.count);
        delete effectData.count;
        const outcome = await ActiveEffectManager._addEffectWithOutcome(
            actor,
            effectData,
            Number.isInteger(count) && count > 0 ? count : 1
        );
        return [{ status: outcome.status, name: outcome.name ?? effectData.name ?? effectData.id ?? "状态" }];
    }

    /** 把实际状态施加结果写入当前结算日志，不把未知失败归类为免疫。 */
    static _formatEffectOutcome(targetLabel, result) {
        const key = result.status === "applied" ? "XJZL.UI.EffectOutcomeApplied"
            : result.status === "immune" ? "XJZL.UI.EffectOutcomeImmune"
                : result.status === "resisted" ? "XJZL.UI.EffectOutcomeResisted"
                    : result.status === "transformed" ? "XJZL.UI.EffectOutcomeTransformed"
                        : result.status === "unknown" ? "XJZL.UI.EffectOutcomeUnknown" : "XJZL.UI.EffectOutcomeUnapplied";
        return game.i18n.format(key, { target: targetLabel, effect: result.name });
    }

    /**
     * 请求后果数值非法时的统一报告：拒绝结算、控制台留痕并提示操作者。
     * @param {Object} config 非法的后果配置（用于控制台定位录入位置）
     * @returns {String} 写入卡片日志的短文本
     */
    static _reportInvalidOutcomeValue(config) {
        console.warn("XJZL | 请求后果数值非法，已拒绝结算:", config);
        ui.notifications.error(`请求后果数值非法（value: ${config?.value ?? "缺失"}），已拒绝结算。`);
        return "数值非法，已拒绝结算";
    }

    /**
     * 辅助：安全应用资源变动 (支持 恢复、流失、伤害)
     * @param {Actor} actor 目标角色
     * @param {Object} resourceConfig 配置 { value, type, isCrit, applyCritDamage, ignoreBlock/Defense/Stance, element, ignoreMinDamage }
     * @param {Number} multiplier 系数 (1=获得/恢复, -1=失去/伤害)
     * @param {Object} [context] 请求级来源恢复：{ attacker, item, move, source, isBroken, isSkill, targetKanpo }；无来源请求省略
     * @returns {String} 简短的日志文本
     */
    static async _applyResourceHelper(actor, resourceConfig, multiplier, context = {}) {
        // 1. 基础解析：类型与空值检查必须先于数值转换——Number() 会把 null、""、
        // false、[] 折算为 0、把 true 折算为 1，这些是录入错误而不是合法零。
        // 只有 number 类型的有限非负数值（含明确合法的零）才调用伤害/流失 API。
        const val = resourceConfig.value;
        const valueInvalid = typeof val !== "number" || !Number.isFinite(val) || val < 0;
        const typeKey = resourceConfig.type || "hp";

        // 获取本地化标签 (尝试从伤害类型或通用标签中找)
        let typeLabel = typeKey;
        if (CONFIG.XJZL.damageTypes && CONFIG.XJZL.damageTypes[typeKey]) {
            typeLabel = game.i18n.localize(CONFIG.XJZL.damageTypes[typeKey]);
        } else {
            // 简单的资源字典映射
            const map = { hp: "气血", mp: "内力", neili: "内力", rage: "怒气", tili: "体力", huti: "护体" };
            typeLabel = map[typeKey] || typeKey;
        }

        // 来源恢复字段：无来源请求不传，保留 applyDamage/applyHealing 的缺省行为
        const sourceParams = {
            ...(context.attacker ? { attacker: context.attacker } : {}),
            ...(context.item ? { item: context.item } : {}),
            ...(context.move ? { move: context.move } : {}),
            ...(context.source ? { source: context.source } : {}),
            ...(context.isBroken ? { isBroken: true } : {}),
            ...(context.isSkill === false ? { isSkill: false } : {}),
            ...(context.targetTokenUuid ? { targetTokenUuid: context.targetTokenUuid } : {}),
            ...(Number.isFinite(context.targetKanpo) ? { targetKanpo: context.targetKanpo } : {})
        };

        // =====================================================
        // 情况 A: 恢复/获得 (Multiplier > 0)；零恢复不产生实际变更
        // =====================================================
        if (multiplier > 0) {
            if (valueInvalid) return ChatCardManager._reportInvalidOutcomeValue(resourceConfig);
            if (val === 0) return null;
            // 恢复永远走 applyHealing
            await actor.applyHealing({
                amount: val, // 正数
                type: typeKey,
                showScrolling: true,
                // 恢复自身时 healer 缺省即目标自己，不额外覆盖
                ...(context.attacker && context.attacker !== actor ? { healer: context.attacker } : {}),
                ...(context.item ? { item: context.item } : {}),
                ...(context.move ? { move: context.move } : {})
            });
            return `恢复 ${val} ${typeLabel}`;
        }

        // =====================================================
        // 情况 B: 失去/伤害 (Multiplier < 0)
        // =====================================================

        // 检查是否为伤害类型 (poison, fire, mental, waigong 等)
        const isDamageType = CONFIG.XJZL.damageTypes && (typeKey in CONFIG.XJZL.damageTypes);

        if (isDamageType) {
            // --- 分支 B1: 造成伤害 (走 applyDamage, 计算抗性/护体) ---
            if (valueInvalid) return ChatCardManager._reportInvalidOutcomeValue(resourceConfig);

            // 真实伤害按标准流程结算：单笔字段按契约默认值读取
            const damageResult = await actor.applyDamage({
                amount: val, // applyDamage 接收正数作为面板伤害
                type: typeKey,
                isHit: true, // 结果伤害默认命中
                isCrit: resourceConfig.isCrit === true,
                applyCritDamage: resourceConfig.applyCritDamage !== false,
                ignoreBlock: resourceConfig.ignoreBlock === true,
                ignoreDefense: resourceConfig.ignoreDefense === true,
                ignoreStance: resourceConfig.ignoreStance === true,
                element: resourceConfig.element || "none",
                ignoreMinDamage: resourceConfig.ignoreMinDamage === true,
                ...(resourceConfig.castAction ? { castAction: resourceConfig.castAction } : {}),
                ...sourceParams
            });

            // 构建详细反馈 (显示实际损失)
            const losses = [];
            if (damageResult.hpLost > 0) losses.push(`${damageResult.hpLost} 气血`);
            if (damageResult.mpLost > 0) losses.push(`${damageResult.mpLost} 内力`);
            if (damageResult.hutiLost > 0) losses.push(`${damageResult.hutiLost} 护体`);

            if (damageResult.immune) return `承受 ${val} ${typeLabel}伤害 (免疫)`;

            // 如果数值全为0，说明被防御或抗性完全抵消
            if (losses.length === 0) {
                return `承受 ${val} ${typeLabel}伤害 (被防御或抗性抵消)`;
            }
            return `承受 ${val} ${typeLabel}伤害 (实扣: ${losses.join(", ")})`;

        } else {
            // --- 分支 B2: 直接流失 (走 applyHealing, 强制扣除) ---
            // 适用于 hp, mp, rage 等非伤害类型；零流失不产生实际变更
            if (valueInvalid) return ChatCardManager._reportInvalidOutcomeValue(resourceConfig);
            if (val === 0) return null;

            await actor.applyHealing({
                amount: -val, // 传入负数
                type: typeKey,
                showScrolling: true,
                // 流失来源是请求发起者；无来源请求不传 healer，保持缺省（目标自己）
                ...(context.attacker ? { healer: context.attacker } : {}),
                ...(context.item ? { item: context.item } : {}),
                ...(context.move ? { move: context.move } : {})
            });

            return `流失 ${val} ${typeLabel}`;
        }
    }

    /**
     * 应用治疗 / Buff
     * 同时也负责触发 HIT 脚本 (用于添加 ActiveEffect)
     */
    static async _applyHeal(attacker, item, flags, targets, message) {
        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.healResolution": { status: "inProgress", startedBy: game.user.id }
        });
        // 1. 准备数据
        // 从 flags 中读取“面板数值”。对于 Buff 招式，这里可能是 0。
        const baseAmount = flags.damage || 0;
        const move = item.system.moves.find(m => m.id === (flags.moveId || "basic-attack"));
        const cardCastAction = ChatCardManager.resolveCardCastAction(flags, move);

        // 检查动作类型
        const isBuffType = flags.actionType === "buff";

        // 2. 循环处理目标
        const summaryData = [];
        const contestGroup = targets.length > 1 ? `${message.id}:${foundry.utils.randomID()}` : null;

        for (const target of targets) {
            const targetTokenUuid = ChatCardManager._resolveTargetTokenUuid(target);
            const targetActor = target.actor || target;
            if (!targetActor) continue;

            const displayName = target.name || targetActor.name;
            let finalRealHeal = 0; // 实际回血量
            let isHealAction = false;

            // A. 执行治疗 (仅当数值 > 0 时) 且 不是纯 Buff 类型时，才执行回血
            if (baseAmount > 0 && !isBuffType) {
                isHealAction = true;
                // 默认治疗类型为 HP，除非我们未来扩展，其他暂时用脚本来处理
                // 调用 Actor 的 applyHealing (会处理飘字和数据库更新)
                const result = await targetActor.applyHealing({
                    amount: baseAmount,
                    type: "hp", // 默认回血
                    showScrolling: true,
                    healer: attacker,
                    move: move,
                    item: item,
                    source: "move"      // 明确来源是武学招式
                });

                // 获取实际加了多少
                finalRealHeal = result.actualHeal;
            }
            else if (isBuffType && baseAmount > 0) {
                // 如果是 Buff 且有数值，我们视作“强度”，虽然不回血，但我们要把数值传下去
                // 这里 finalRealHeal 保持 0，代表“没有恢复生命”，但 baseAmount 依然存在
                // 这样可以在脚本里检查 baseAmount > 0，来判断是否有 Buff 作用
            }

            // B. 记录结果（保留 target Actor 引用供 hit_once 区分实际目标与隐式自身回退）
            summaryData.push({
                target: targetActor,
                name: displayName,
                amount: finalRealHeal, // 显示实际值
                baseAmount: baseAmount, // (可选) 保留原始值备查
                isHeal: isHealAction,
                isBlocked: (isHealAction && finalRealHeal === 0) // 标记是否被完全阻挡(禁疗)
            });

            // C. 构造高兼容性的上下文 (Safe Context)
            // 补全了标准战斗参数，防止通用脚本报错
            const hitContext = {
                // 1. 核心身份
                target: targetActor,
                targetTokenUuid: targetTokenUuid,
                attacker: attacker,
                item: item,
                move: move,

                // 2. 行为标识
                actionType: isBuffType ? "buff" : "heal", // 用 actionType 表达动作
                damageType: "none",                       // 明确没有伤害类型
                type: "none",                             // 维持 type 语义统一
                element: move.element || "none",          // 传递五行
                isHeal: !isBuffType,
                isAttack: false,      // 明确不是攻击
                isBuff: isBuffType, // 方便脚本判断

                // 3. 战斗状态 (Polyfill)
                // 治疗/Buff 视为“必中”、“无暴击”、“无破防”
                // 这样脚本如果写了 if (args.isHit) 也能正常工作
                isHit: true,
                isCrit: false,
                isBroken: false,
                ignoreBlock: false,    // 治疗无视格挡
                ignoreDefense: false,  // 治疗无视防御

                // 4. 数值结果
                // 提供多套语义，方便脚本取用
                baseAmount: baseAmount,     // 原始面板
                finalAmount: isBuffType ? baseAmount : finalRealHeal, // 如果是Buff，finalAmount=强度；如果是奶，finalAmount=实际回血
                healAmount: finalRealHeal,   // 语义化名称

                // 兼容性字段：攻击脚本通常找 hpLost，这里显式给 0，防止 undefined
                hpLost: 0,
                hutiLost: 0,
                mpLost: 0,

                // 5. 额外标记
                isBuffOnly: isBuffType || (baseAmount === 0),

                // 6. 出招时 attack 阶段脚本写入的自定义 flags 快照（随卡片持久化），只读
                scriptFlags: flags.scriptFlags || {},
                // 治疗/Buff 不运行 preDamage，无攻击输入快照
                damageConfig: null
            };

            //  D.无论有没有数值，都执行 HIT 脚本
            // 与攻击卡一致：出招时武器快照（只读），不可枚举注入避免顶层 weapon 与脚本冲突
            injectWeaponArg(hitContext, flags.weapon ?? null);
            if (contestGroup) Object.defineProperty(hitContext, "_contestGroup", { value: contestGroup });
            injectCastActionArgs(hitContext, cardCastAction);
            injectCastIdArg(hitContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
            await attacker.runScripts(SCRIPT_TRIGGERS.HIT, hitContext, move);
        }

        // 3. 全局脚本 (HIT_ONCE)
        // 比如：群奶后，自己获得 1 点怒气 (不管奶了多少人)
        // 同样补全结构
        const globalContext = {
            targets: summaryData,
            hitCount: targets.length, // 治疗视为全部命中

            attacker: attacker,
            item: item,
            move: move,

            actionType: isBuffType ? "buff" : "heal", // 用 actionType 表达动作
            damageType: "none",                       // 明确没有伤害类型
            type: "none",                             // 维持 type 语义统一
            element: move.element || "none",          // 传递五行
            isHeal: !isBuffType,
            totalHealAmount: summaryData.reduce((acc, cur) => acc + cur.amount, 0), // 方便统计总奶量
            costConsumed: flags.costConsumed,
            // 出招时 attack 阶段脚本写入的自定义 flags 快照（随卡片持久化），只读
            scriptFlags: flags.scriptFlags || {}
        };
        // 与攻击卡一致：出招时武器快照（只读），不可枚举注入避免顶层 weapon 与脚本冲突
        injectWeaponArg(globalContext, flags.weapon ?? null);
        injectCastActionArgs(globalContext, cardCastAction);
        injectCastIdArg(globalContext, flags.castId || (message?.id ? `msg_${message.id}` : null));
        await attacker.runScripts(SCRIPT_TRIGGERS.HIT_ONCE, globalContext, move);
        // =====================================================
        // 4. 发送汇总卡片
        // =====================================================
        let listHtml = "";
        for (const entry of summaryData) {
            let valStr = "";

            if (entry.isHeal) {
                if (entry.amount > 0) {
                    valStr = `<span style="color:green; font-weight:bold;">+${entry.amount} HP</span>`;
                } else {
                    // 如果是治疗操作，但实际回血0，显示无效/禁疗/满血
                    valStr = `<span style="color:#888;">无效 (0)</span>`;
                }
            } else {
                valStr = `<span style="color:#666;">效果已应用</span>`;
            }

            listHtml += `
            <li style="display:flex; justify-content:space-between; border-bottom:1px dashed #eee; padding:3px 0;">
                <span>${entry.name}</span>
                ${valStr}
            </li>`;
        }

        await ChatCardManager._safeUpdateMessage(message, {
            "flags.xjzl-system.healResolution": { status: "completed", targetCount: targets.length }
        });
        const flavorText = (baseAmount > 0) ? "治疗结算" : "BUFF结算";

        ChatMessage.create({
            author: game.user.id,
            speaker: ChatMessage.getSpeaker({ actor: attacker }),
            flavor: flavorText,
            content: `
            <div class="xjzl-chat-card">
                <div class="card-content-wrapper">
                    <div class="card-header" style="border-bottom:1px solid #ccc; margin-bottom:5px; padding-bottom:3px;">
                        <h3 style="margin:0;">${move?.name || "未知招式"}</h3>
                    </div>
                    <ul style="list-style:none; padding:0; margin:0; font-size:0.9em;">
                        ${listHtml}
                    </ul>
                </div>
            </div>`
        });

        // 5. 更新原始卡片按钮 (防止重复点击)
        // 获取包含按钮的 DOM
        const div = document.createElement("div");
        div.innerHTML = message.content;
        const btn = div.querySelector('button[data-action="applyHeal"]');

        if (btn) {
            btn.disabled = true;
            btn.style.backgroundColor = "#78909c"; // 变灰
            btn.style.cursor = "not-allowed";
            btn.innerHTML = `<i class="fas fa-check"></i> ${game.i18n.localize("XJZL.UI.Chat.MoveCard.TargetSelected") || "已应用"}`;

            // 更新回消息中
            await ChatCardManager._safeUpdateMessage(message, { content: div.innerHTML });
        }
    }

    /**
     * 死检 (Death Save)
     * d20 == 20: 堪破生死 (回1血1内，提示打通玄关)
     * 10 <= d20 < 20: 活 (回1内，昏迷，提示投昏迷时辰)
     * d20 < 10: 死 (播报)
     */
    static async _rollDeathSave(actor) {
        // 1. 投掷
        const roll = await new Roll("1d20").evaluate();

        // 2. 展示骰子
        const total = roll.total;
        const isCritSuccess = total === 20;
        const isSuccess = total >= 10 && total < 20;
        const isFail = total < 10;

        // 3. 构建结果内容
        let flavor = "";
        let color = "";
        let desc = "";
        let extraHtml = "";

        if (isCritSuccess) {
            flavor = "堪破生死！";
            color = "#ff4500"; // 橙红
            desc = "心脉护住了最后一口气，不仅脱离死亡，更有机缘由死入生！";
            extraHtml = `
            <div style="margin-top:5px; padding:5px; background:rgba(255, 69, 0, 0.1); border-left:3px solid #ff4500; font-size:0.85em; text-align:left; color:#8b0000;">
                <b>生死玄关机缘：</b><br>如果你的丹田存储有 1000 修为，且已经打通至少一条第二关经脉，你可以手动消耗 1000 通用修为，直接打通【生死玄关】！
            </div>`;
        } else if (isSuccess) {
            flavor = "回光返照！";
            color = "green";
            desc = "心脉护住了一口气，保住了性命，但陷入了深度的昏迷。";
            extraHtml = `
            <div style="margin-top:5px; padding:5px; background:rgba(0, 128, 0, 0.1); border-left:3px solid green; font-size:0.85em; text-align:left; color:#006400;">
                <b>陷入昏迷：</b><br>你未恢复气血，仅恢复了 1 点内力。请手动投掷 <b>1d20</b>，结果为你在醒来前需要昏迷的时辰数。
            </div>`;
        } else {
            flavor = "回天乏术...";
            color = "black";
            desc = "彻底气绝身亡。";
        }

        // 4. 发送结果消息
        // roll.toMessage 会自动处理 rolls 数组和 3D 骰子
        await roll.toMessage({
            author: game.user.id,
            speaker: ChatMessage.getSpeaker({ actor: actor }),
            flavor: flavor,
            content: `
            <div class="xjzl-chat-card">
                <div style="font-size:1.5em; text-align:center; font-weight:bold; color:${color}; margin-bottom:5px;">
                    ${total}
                </div>
                <div style="text-align:center; color:#555; margin-bottom: 5px;">${desc}</div>
                ${extraHtml}
            </div>`
        });

        // 5. 自动化处理 (仅成功时)
        if (isCritSuccess) {
            // A. 大成功: 回1血1内，移除死亡状态
            await actor.applyHealing({ amount: 1, type: "hp" });
            await actor.applyHealing({ amount: 1, type: "mp" });
            await actor.toggleStatusEffect("dead", { active: false });
            await actor.toggleStatusEffect("dying", { active: false });
        } else if (isSuccess) {
            // B. 普通成功: 仅回1内，移除死亡，挂上昏迷
            await actor.applyHealing({ amount: 1, type: "mp" });
            await actor.toggleStatusEffect("dead", { active: false });//不脱离濒死，只脱离死亡

            const unconscious = CONFIG.statusEffects.unconscious;
            if (unconscious) {
                // 调用系统统一的特效管理器发放“昏迷”状态
                await game.xjzl.api.effects.addEffect(actor, unconscious);
            }
        }
    }

    /**
     * 动作: 撤回出招消耗 (Refund Cost)
     * 针对误操作，返还 MP/HP/Rage
     */
    static async _onRefundCost(message) {
        const flags = message.flags["xjzl-system"] || {};

        // 1. 检查是否已撤回
        if (flags.isCostRefunded) {
            return ui.notifications.warn("该次出招的消耗已撤回。");
        }

        // 2. 获取消耗数据
        const cost = flags.costConsumed;
        if (!cost) return ui.notifications.warn("无法读取消耗数据，记录已丢失。");

        // 3. 获取 Actor
        const speaker = message.speaker;
        let actor = null;
        if (speaker.token) actor = game.actors.tokens[speaker.token];
        if (!actor) actor = game.actors.get(speaker.actor);

        if (!actor) return ui.notifications.error("找不到该角色，无法返还资源。");

        // 4. 确认弹窗 (防止误触)
        const confirm = await foundry.applications.api.DialogV2.confirm({
            window: { title: "撤回消耗", icon: "fas fa-undo" },
            content: `<p>确定要返还出招消耗吗？</p>
                      <ul style="color:#555;">
                        ${cost.mp ? `<li>内力: +${cost.mp}</li>` : ""}
                        ${cost.rage ? `<li>怒气: +${cost.rage}</li>` : ""}
                        ${cost.hp ? `<li>气血: +${cost.hp}</li>` : ""}
                        ${cost.morale ? `<li>士气: +${cost.morale}</li>` : ""}
                      </ul>`,
            ok: { label: "返还" }
        });
        if (!confirm) return false;

        // 5. 执行返还
        const updates = {};
        const res = actor.system.resources;

        if (cost.mp) {
            // 简单相加，允许溢出（防止因为濒死一击导致上限判断问题），会被 Actor 的 _preUpdate 截断
            // 濒死一击的消耗可能很大，直接加回去即可
            updates["system.resources.mp.value"] = res.mp.value + cost.mp;
        }
        if (cost.rage) {
            updates["system.resources.rage.value"] = res.rage.value + cost.rage;
        }
        if (cost.hp) {
            updates["system.resources.hp.value"] = res.hp.value + cost.hp;
        }
        if (cost.morale) {
            updates["system.resources.morale.value"] = res.morale.value + cost.morale;
        }

        if (!actor.isOwner) {
            return ui.notifications.warn("权限不足：请让该角色的控制者进行操作。");
        }

        // 提交更新
        if (!foundry.utils.isEmpty(updates)) {
            await actor.changeResources(updates, {
                cause: "moveCostRefund",
                sourceActor: actor
            });
            ui.notifications.info(`${actor.name} 的出招消耗已返还（特殊的buff与执行的脚本无法回退）。`);
        }

        // ==========================================================
        // 特殊处理：如果是架招，撤回消耗通常意味着也要关闭架招状态
        // ==========================================================
        if (flags.moveType === "stance") {
            // 检查当前架招是否正是这个物品
            if (actor.system.martial.stanceActive && actor.system.martial.stanceItemId === flags.itemId) {
                await actor.stopStance(); // 调用 Actor 里现成的停止架招方法
                ui.notifications.info("关联的架招状态已自动解除。");
            }
        }

        // 6. 更新 UI (禁用按钮)
        const div = document.createElement("div");
        div.innerHTML = message.content;
        const btn = div.querySelector('button[data-action="refundCost"]');

        if (btn) {
            // 替换为提示文本
            const replacement = document.createElement("div");
            replacement.style.cssText = "text-align:center; color:#888; font-size:0.85em; margin-top:5px; padding:4px; background:#f3f3f3; border-radius:4px;";
            replacement.innerHTML = '<i class="fas fa-check"></i> 消耗已返还';

            btn.parentNode.replaceWith(replacement);

            await ChatCardManager._safeUpdateMessage(message, {
                content: div.innerHTML,
                "flags.xjzl-system.isCostRefunded": true
            });
        }
    }

    /**
     * 自动判断权限的消息更新方法
     * @param {ChatMessage} message 目标消息文档
     * @param {Object} updates 更新数据
     */
    static async _safeUpdateMessage(message, updates) {
        if (!message) return;

        if (game.user.isGM || message.isAuthor) {
            // 修正：这里应该调用消息原本的 update 方法，而不是递归调用自己
            return await message.update(updates);
        } else {
            // 委托 GM 更新
            return await xjzlSocket.executeAsGM("updateDocument", message.uuid, updates);
        }
    }

    /**
     * 更新文档 (自动判断权限，无权则走Socket)
     */
    static async _safeUpdateDocument(doc, data) {
        if (!doc) return;
        // 如果我是拥有者（GM或该角色的玩家），直接更新
        if (doc.isOwner) return doc.update(data);
        // 否则，发给 GM 帮我更新
        return await xjzlSocket.executeAsGM("updateDocument", doc.uuid, data);
    }

    /**
     * 创建内嵌文档 (自动判断权限，无权则走Socket)
     */
    static async _safeCreateEmbedded(parent, type, data) {
        if (!parent) return;
        if (parent.isOwner) return parent.createEmbeddedDocuments(type, data);
        return await xjzlSocket.executeAsGM("createEmbedded", parent.uuid, type, data);
    }
}

registerContestOutcomeExecutor((winner, flags, message) =>
    ChatCardManager._executeContestAutomation(winner, flags, message)
);
registerContestOutcomeCardRefresher(message => ChatCardManager._refreshContestCard(message));
registerChatResolutionActivityChecker((messageId, resolutionKey) =>
    ChatCardManager._isLocalResolutionRunning(messageId, resolutionKey)
);
