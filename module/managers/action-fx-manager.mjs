/**
 * 2.5D 战斗动作视觉广播管理器：在招式或特性通过检查后轻量广播动作事件。
 * 只服务于客户端视图（如 2.5D 立牌动作），不等待演出，也不参与任何规则、资源或伤害事务。
 */
import { invokeClientView, invokeRegisteredClientView, isClientViewActive } from "../utils/client-view-adapter.mjs";

const MAX_SEEN_EVENT_IDS = 512;
const MAX_TARGET_TOKENS = 64;
const seenEventIds = new Set();

function normalizeTargetTokenUuids(targets) {
  if (!Array.isArray(targets) || targets.length === 0) return [];
  const out = [];
  const seen = new Set();
  for (const target of targets) {
    const uuid = target?.document?.uuid || target?.uuid;
    if (typeof uuid !== "string" || !uuid || uuid.length > 256 || seen.has(uuid)) continue;
    seen.add(uuid);
    out.push(uuid);
    if (out.length >= MAX_TARGET_TOKENS) break;
  }
  return out;
}

/**
 * 在出招或使用特性通过全部拦截后广播动作事件；所有异常隔离，不阻断业务流程。
 * @param {Actor} actor - 施放者 Actor
 * @param {object} [options]
 * @param {"attack"|"cast"} [options.kind="attack"] - 动作槽类型
 * @param {string} [options.moveType=""] - 招式/动作子类型
 * @param {string} [options.moveName=""] - 招式/特性名称
 * @param {Array<Token>} [options.targets=[]] - 本次目标 Token 列表
 * @param {boolean} [options.hideNameForPlayers=false] - 是否向非 GM 玩家遮蔽名称
 * @param {object|null} [socket=null] - socketlib 系统实例
 */
export function queueActionEffect(actor, { kind = "attack", moveType = "", moveName = "", targets = [], hideNameForPlayers = false } = {}, socket = null) {
  try {
    if (!actor || actor.type === "container" || !globalThis.canvas?.ready || !canvas.scene?.id || !socket?.executeForEveryone) return;

    const candidates = actor.isToken ? [actor.token?.object] : actor.getActiveTokens?.() || [];
    const token = candidates.find(t => t?.controlled && t.document?.parent === canvas.scene)
      ?? candidates.find(t => t?.renderable && t.document?.parent === canvas.scene);
    if (!token?.document?.uuid) return;

    const eventId = globalThis.foundry?.utils?.randomID?.()
      ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const payload = {
      eventId,
      sceneId: canvas.scene.id,
      actorUuid: actor.uuid,
      tokenUuid: token.document.uuid,
      targetTokenUuids: normalizeTargetTokenUuids(targets),
      kind: kind === "cast" ? "cast" : "attack",
      moveType: String(moveType || "").slice(0, 32),
      moveName: String(moveName || "").slice(0, 96),
      ...(hideNameForPlayers ? { hideNameForPlayers: true } : {}),
      startedAt: globalThis.game?.time?.serverTime ?? Date.now()
    };

    Promise.resolve(socket.executeForEveryone("playActionEffect", payload)).catch(error => {
      console.error("XJZL | 广播战斗动作特效失败。", error);
    });
  } catch (error) {
    console.error("XJZL | 准备战斗动作特效失败，已跳过视觉反馈。", error);
  }
}

/**
 * Socket 接收端的战斗动作渲染入口；仅在客户端视图激活时派发给视图提供者。
 * @param {object} payload
 */
export async function renderActionEffect(payload = {}) {
  if (!globalThis.canvas?.ready || !payload || typeof payload !== "object") return;
  const scene = canvas.scene;
  if (!scene?.id || payload.sceneId !== scene.id) return;

  if (payload.eventId) {
    if (seenEventIds.has(payload.eventId)) return;
    seenEventIds.add(payload.eventId);
    if (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      seenEventIds.delete(seenEventIds.values().next().value);
    }
  }

  // 2D 模式当前无需播放此事件，直接跳过以节省 UUID 解析开销
  if (!isClientViewActive()) return;
  if (typeof payload.tokenUuid !== "string" || !payload.tokenUuid) return;

  const isGM = globalThis.game?.user?.isGM === true;
  const sourceDoc = await fromUuid(payload.tokenUuid).catch(() => null);
  const token = sourceDoc?.object ?? null;
  if (!globalThis.canvas?.ready || canvas.scene !== scene || !isClientViewActive()) return;
  if (sourceDoc?.parent !== scene || !token?.renderable || token.destroyed || (!token.visible && !isGM)) return;

  const targetUuids = Array.isArray(payload.targetTokenUuids) ? payload.targetTokenUuids.slice(0, MAX_TARGET_TOKENS) : [];
  const targetTokens = [];
  if (targetUuids.length > 0) {
    const resolvedTargets = await Promise.all(
      targetUuids
        .filter(uuid => typeof uuid === "string" && uuid.length > 0)
        .map(uuid => fromUuid(uuid).catch(() => null))
    );
    if (!globalThis.canvas?.ready || canvas.scene !== scene || !isClientViewActive()) return;
    if (!token.renderable || token.destroyed || (!token.visible && !isGM)) return;
    for (const targetDoc of resolvedTargets) {
      const targetToken = targetDoc?.object ?? null;
      if (targetDoc?.parent === scene && targetToken?.renderable && !targetToken.destroyed && (targetToken.visible || isGM)) {
        targetTokens.push(targetToken);
      }
    }
  }

  try {
    const displayMoveName = payload.hideNameForPlayers && !isGM
      ? (globalThis.game?.i18n?.localize?.("XJZL.UI.Chat.ProtectedDetails.HiddenMoveName") || "未知招式")
      : String(payload.moveName || "");
    invokeClientView("playActionEffect", {
      token,
      targetTokens,
      kind: payload.kind === "cast" ? "cast" : "attack",
      moveType: String(payload.moveType || ""),
      moveName: displayMoveName,
      photosafe: canvas.photosensitiveMode === true,
      payload
    });
  } catch (error) {
    console.error("XJZL | 客户端视图战斗动作分派失败，已跳过本次视觉反馈。", error);
  }
}

/** 停止客户端视图中的全部战斗动作视觉状态。 */
export function stopAllActionEffects() {
  invokeRegisteredClientView("stopActionEffects");
}

/** 注册战斗动作视觉的画布卸载清理钩子。 */
export function registerActionFxHooks() {
  Hooks.on("canvasTearDown", stopAllActionEffects);
}
