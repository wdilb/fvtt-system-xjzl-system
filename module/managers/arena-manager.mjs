import {
  ArenaEngineError,
  buildDrawingRound,
  buildRedrawDraftFromRound,
  buildRoundRobinRound,
  buildSequentialNextRound,
  clearMatchWinner,
  computeArenaPodium,
  computeRobinStandings,
  computeRoundCapacity,
  getRoundAdvancers,
  getRoundRobinParticipants,
  normalizeDrawOptions,
  normalizeRiggingConfig,
  performBatchDrawRemaining,
  performSingleDraw,
  setMatchWinner,
  swapMatchContestants,
  swapRoundNodes,
  validateRiggingConfig
} from "../utils/arena-engine.mjs";
import { resolveTargetPortrait } from "../utils/portrait.mjs";
import { xjzlSocket } from "../socket-client.mjs";
import { ARENA_FX_TIMING } from "./arena-fx-manager.mjs";

const SYSTEM_ID = "xjzl-system";
const SETTING_KEY = "arenas";
const CHAT_TEMPLATE = "systems/xjzl-system/templates/chat/arena-card.hbs";
const DEFAULT_STORE = { version: 1, items: {} };

/**
 * 演武擂台预期业务/权限拒绝错误（不作为未预期异常写入 console.error）。
 */
export class ArenaBusinessError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArenaBusinessError";
    this.isBusinessError = true;
  }
}

/** 活动 GM 端串行事务链，彻底避免多人同时抽签产生写入竞态。 */
let txQueue = Promise.resolve();

function clone(value) {
  return foundry.utils.deepClone(value);
}

function loc(key, data) {
  if (!globalThis.game?.i18n) return key;
  return data ? game.i18n.format(key, data) : game.i18n.localize(key);
}

function isBusinessRejection(err) {
  return Boolean(err?.isBusinessError || err?.name === "ArenaBusinessError" || err?.name === "ArenaEngineError");
}

/**
 * 将暗签配置归一化为与配对顺序无关的稳定字符串签名，用于多 GM 乐观并发比对。
 * @param {object|null|undefined} raw
 * @returns {string}
 */
function serializeRiggingSignature(raw) {
  const pairs = (Array.isArray(raw?.pairs) ? raw.pairs : [])
    .filter(p => Array.isArray(p) && p.length === 2)
    .map(([a, b]) => [String(a || ""), String(b || "")].sort())
    .sort((p1, p2) => p1[0].localeCompare(p2[0]) || p1[1].localeCompare(p2[1]));
  const randomByeId = raw?.randomByeId ? String(raw.randomByeId) : null;
  return JSON.stringify({ pairs, randomByeId });
}

/**
 * 解析 Actor 的性别展示文本。
 * @param {Actor} actor
 * @returns {string}
 */
function resolveGenderLabel(actor) {
  if (!actor || actor.type === "creature") return "";
  const raw = actor.system?.info?.gender || "";
  if (!raw) return "";
  const key = CONFIG.XJZL?.genders?.[raw];
  return key ? loc(key) : String(raw);
}

/**
 * 解析 Actor 的门派展示文本（参考 character-preview.mjs 规则，野兽标记为“异兽”）。
 * @param {Actor} actor
 * @returns {string}
 */
function resolveSectLabel(actor) {
  if (!actor) return "";
  if (actor.type === "creature") return loc("XJZL.Arena.CreatureLabel");
  const sectKey = actor.system?.info?.sect || "none";
  if (CONFIG.XJZL?.sects?.[sectKey]) {
    return loc(CONFIG.XJZL.sects[sectKey]);
  }
  if (sectKey && sectKey !== "none") {
    const translated = loc(sectKey);
    return translated === sectKey ? String(sectKey) : translated;
  }
  return loc("XJZL.Sect.None");
}

/**
 * 解析 Actor 的境界等级与文本。
 * @param {Actor} actor
 * @returns {{ realmLevel: number, realmLabel: string }}
 */
function resolveRealmInfo(actor) {
  if (!actor || actor.type === "creature") {
    return { realmLevel: 0, realmLabel: "" };
  }
  const realmLevel = Number(actor.system?.cultivation?.realmLevel || 0);
  const realmKey = `XJZL.Realm.${realmLevel}`;
  const translated = loc(realmKey);
  const realmLabel = translated === realmKey
    ? loc("XJZL.UI.CharacterPreview.RealmFallback", { level: realmLevel })
    : translated;
  return { realmLevel, realmLabel };
}

/**
 * 演武擂台业务管理器 & 活动 GM 串行事务层。
 */
export class ArenaManager {
  static SETTING_KEY = SETTING_KEY;
  static nextFxStartAt = 0;
  static chatRevealChain = Promise.resolve();

  /**
   * 在 init 阶段注册世界级隐藏设置存储所有擂台数据。
   */
  static registerSettings() {
    game.settings.register(SYSTEM_ID, SETTING_KEY, {
      name: "XJZL.Arena.SettingName",
      hint: "XJZL.Arena.SettingHint",
      scope: "world",
      config: false,
      type: Object,
      default: { version: 1, items: {} },
      requiresReload: false,
      onChange: () => {
        Hooks.callAll("xjzl.arenasUpdated");
      }
    });
  }

  /**
   * 读取完整擂台存储结构（返回深拷贝，避免直接修改缓存引用）。
   * @returns {{ version: number, items: Record<string, object> }}
   */
  static getStore() {
    const raw = game.settings.get(SYSTEM_ID, SETTING_KEY);
    if (!raw || typeof raw !== "object") {
      return clone(DEFAULT_STORE);
    }
    return {
      version: Number(raw.version) || 1,
      items: raw.items && typeof raw.items === "object" ? clone(raw.items) : {}
    };
  }

  /**
   * 列出按更新时间倒序排列的所有擂台。
   * @returns {object[]}
   */
  static listArenas() {
    const store = this.getStore();
    return Object.values(store.items).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  /**
   * 获取指定擂台快照。
   * @param {string} arenaId
   * @returns {object|null}
   */
  static getArena(arenaId) {
    if (!arenaId) return null;
    const store = this.getStore();
    return store.items[arenaId] || null;
  }

  /**
   * 构造轻量选手快照（自动过滤动态视频立绘、提取非 GM 的 OWNER 用户列表）。
   * @param {Actor} actor
   * @param {object} [existing] - 跨轮复用时保留 id 与 hideDetails
   * @returns {object} ContestantSnapshot
   */
  static buildContestantSnapshot(actor, existing = null) {
    if (!actor || actor.documentName !== "Actor") {
      throw new ArenaBusinessError(loc("XJZL.Arena.Errors.InvalidActor"));
    }
    if (actor.type === "container") {
      throw new ArenaBusinessError(loc("XJZL.Arena.Errors.ContainerRejected"));
    }
    if (!["character", "npc", "creature"].includes(actor.type)) {
      throw new ArenaBusinessError(loc("XJZL.Arena.Errors.UnsupportedActorType"));
    }

    const { realmLevel, realmLabel } = resolveRealmInfo(actor);
    const ownerUserIds = game.users
      .filter(u => !u.isGM && actor.testUserPermission(u, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER))
      .map(u => u.id);

    return {
      id: existing?.id || foundry.utils.randomID(),
      actorUuid: actor.uuid,
      actorType: actor.type,
      name: actor.name || "无名侠客",
      title: actor.type === "creature" ? "" : String(actor.system?.info?.title || ""),
      img: resolveTargetPortrait(null, actor),
      gender: resolveGenderLabel(actor),
      sect: resolveSectLabel(actor),
      realmLevel,
      realmLabel,
      hideDetails: Boolean(existing?.hideDetails),
      ownerUserIds
    };
  }

  /**
   * 按查看者权限在展示层屏蔽隐藏字段（GM 看完整快照；玩家/公开演出/聊天卡看到脱敏文案）。
   * @param {object} contestant
   * @param {{ isGM?: boolean }} [options]
   * @returns {object}
   */
  static maskContestantForViewer(contestant, { isGM = false } = {}) {
    if (!contestant) return null;
    const copy = { ...contestant };
    if (!isGM && copy.hideDetails) {
      copy.sect = loc("XJZL.Arena.HiddenSect");
      copy.realmLevel = 0;
      copy.realmLabel = loc("XJZL.Arena.HiddenRealm");
    }
    return copy;
  }

  /**
   * 判断选手是否归属至少一名非 GM 玩家（优先查实时权限，原卡不存在时回退快照）。
   * @param {object} contestant
   * @returns {boolean}
   */
  static isContestantPlayerControlled(contestant) {
    if (!contestant) return false;
    let liveActor = null;
    if (contestant.actorUuid && typeof fromUuidSync === "function") {
      try {
        const resolved = fromUuidSync(contestant.actorUuid);
        if (resolved?.documentName === "Actor" && typeof resolved.testUserPermission === "function") {
          liveActor = resolved;
        }
      } catch (_err) {
        liveActor = null;
      }
    }
    if (liveActor) {
      return game.users.some(
        u => !u.isGM && liveActor.testUserPermission(u, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER)
      );
    }
    return Array.isArray(contestant.ownerUserIds) && contestant.ownerUserIds.length > 0;
  }

  /**
   * 校验指定用户是否拥有该选手的抽签权限（GM 或实时 OWNER / 快照回退）。
   * @param {User} user
   * @param {object} contestant
   * @returns {Promise<boolean>}
   */
  static async canUserDrawContestant(user, contestant) {
    if (!user || !contestant) return false;
    if (user.isGM) return true;
    let liveActor = null;
    if (contestant.actorUuid && typeof fromUuid === "function") {
      try {
        const resolved = await fromUuid(contestant.actorUuid);
        if (resolved?.documentName === "Actor" && typeof resolved.testUserPermission === "function") {
          liveActor = resolved;
        }
      } catch (_err) {
        liveActor = null;
      }
    }
    if (liveActor) {
      return liveActor.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER);
    }
    return Array.isArray(contestant.ownerUserIds) && contestant.ownerUserIds.includes(user.id);
  }

  /**
   * 校验指定用户是否有权打开原角色卡（GM 或至少 OBSERVER 权限）。
   * @param {User} user
   * @param {object} contestant
   * @returns {Promise<Actor|null>}
   */
  static async resolveObservableActor(user, contestant) {
    if (!user || !contestant?.actorUuid) return null;
    let actor = null;
    try {
      actor = await fromUuid(contestant.actorUuid);
    } catch (_err) {
      return null;
    }
    if (!actor || actor.documentName !== "Actor") return null;
    if (user.isGM) return actor;
    return actor.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER) ? actor : null;
  }

  /**
   * 同步检查指定用户是否拥有该选手的 OWNER 权限（优先查实时权限，回退快照）。
   * @param {object} contestant
   * @param {User} [user=game.user]
   * @returns {boolean}
   */
  static isContestantOwnedByUser(contestant, user = game.user) {
    if (!contestant || !user) return false;
    if (contestant.actorUuid && typeof fromUuidSync === "function") {
      try {
        const doc = fromUuidSync(contestant.actorUuid);
        if (doc?.documentName === "Actor" && typeof doc.testUserPermission === "function") {
          return doc.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER);
        }
      } catch (error) {
        console.warn("XJZL | 参赛角色解析失败，沿用所有者快照", contestant.actorUuid, error);
      }
    }
    return Array.isArray(contestant.ownerUserIds) && contestant.ownerUserIds.includes(user.id);
  }

  /**
   * 获取当前用户在本轮待抽池中拥有抽签权的选手列表（同步检查，供签台 UI 使用）。
   * @param {object} arena
   * @param {User} [user=game.user]
   * @returns {object[]}
   */
  static getOwnedPoolContestants(arena, user = game.user) {
    if (!arena || arena.status !== "drawing" || !user) return [];
    const round = arena.rounds?.[arena.rounds.length - 1];
    if (!round || round.status !== "drawing") return [];
    const poolIds = round.drawState?.poolIds || [];
    const result = [];
    for (const id of poolIds) {
      const c = arena.contestants?.[id];
      if (c && this.isContestantOwnedByUser(c, user)) {
        result.push(c);
      }
    }
    return result;
  }

  /**
   * 统一事务派发入口：
   * - 活动 GM 本地直调并进入串行队列；
   * - 非活动 GM 与玩家统一通过 executeAsUser 显式发往 activeGM.id（避免 socketlib v1.1.4 executeAsGM 在副 GM 本地误执行）。
   * @param {string} action
   * @param {object} [payload={}]
   * @returns {Promise<any>}
   */
  static async dispatch(action, payload = {}) {
    const activeGM = game.users.activeGM;
    if (!activeGM) {
      throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NoActiveGM"));
    }
    if (activeGM.isSelf) {
      return this.executeActionAsGM(action, payload, game.user.id);
    }
    if (!xjzlSocket?.executeAsUser) {
      throw new Error(loc("XJZL.Arena.Errors.SocketUnavailable"));
    }
    const response = await xjzlSocket.executeAsUser("arenaAction", activeGM.id, { action, payload });
    if (!response) {
      throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NoActiveGM"));
    }
    if (!response.ok) {
      const msg = response.error?.message || loc("XJZL.Arena.Errors.ActionFailed");
      throw response.error?.isBusinessError ? new ArenaBusinessError(msg) : new Error(msg);
    }
    return response.data;
  }

  /**
   * Socket 处理器包装（仅由 socket.mjs 在 activeGM 上调用）。
   * 预期业务/并发拒绝静默透传给客户端提示，只有非预期故障才写入 console.error。
   * @param {object} request
   * @param {string} senderId
   * @returns {Promise<{ ok: boolean, data?: any, error?: { message: string, isBusinessError: boolean } }>}
   */
  static async handleSocketAction(request, senderId) {
    try {
      const data = await this.executeActionAsGM(request?.action, request?.payload || {}, senderId);
      return { ok: true, data };
    } catch (err) {
      const business = isBusinessRejection(err);
      if (!business) {
        console.error("XJZL | 演武擂台事务执行失败:", err);
      }
      return {
        ok: false,
        error: {
          message: err?.message || loc("XJZL.Arena.Errors.ActionFailed"),
          isBusinessError: business
        }
      };
    }
  }

  /**
   * 将所有状态写操作放入活动 GM 单线程串行 Promise 链中执行。
   * @param {() => Promise<any>} task
   * @returns {Promise<any>}
   */
  static enqueueTransaction(task) {
    const run = txQueue.then(task, task);
    txQueue = run.catch(() => {});
    return run;
  }

  /**
   * 活动 GM 端核心事务执行入口，包含严格的后端权限二次校验。
   * @param {string} action
   * @param {object} payload
   * @param {string} senderId
   * @returns {Promise<any>}
   */
  static async executeActionAsGM(action, payload = {}, senderId) {
    return this.enqueueTransaction(async () => {
      if (!game.users.activeGM?.isSelf) {
        throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotActiveGM"));
      }
      const sender = game.users.get(senderId);
      if (!sender) {
        throw new ArenaBusinessError(loc("XJZL.Arena.Errors.UnknownUser"));
      }

      const requireGM = () => {
        if (!sender.isGM) {
          throw new ArenaBusinessError(loc("XJZL.Arena.Errors.GMOnly"));
        }
      };

      const store = this.getStore();
      const getArenaOrThrow = (arenaId) => {
        const arena = store.items[arenaId];
        if (!arena) throw new ArenaBusinessError(loc("XJZL.Arena.Errors.ArenaNotFound"));
        return arena;
      };

      const saveStore = async () => {
        await game.settings.set(SYSTEM_ID, SETTING_KEY, store);
      };

      switch (action) {
        case "createArena": {
          requireGM();
          const name = String(payload.name || "").trim() || loc("XJZL.Arena.DefaultName");
          const id = foundry.utils.randomID();
          const now = Date.now();
          store.items[id] = {
            id,
            name,
            mode: "single_elimination",
            status: "draft",
            createdAt: now,
            updatedAt: now,
            settings: {
              broadcastDraw: payload.settings?.broadcastDraw !== false,
              broadcastMatchResult: payload.settings?.broadcastMatchResult !== false,
              playAnimations: payload.settings?.playAnimations !== false
            },
            contestants: {},
            draft: {
              roundNumber: 1,
              transitionType: "initial",
              entrantIds: [],
              manualByes: {},
              drawOptions: {
                avoidPlayerVsPlayer: false,
                allowPlayerBye: true
              }
            },
            rounds: [],
            podium: null
          };
          await saveStore();
          return { arenaId: id };
        }

        case "deleteArena": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          delete store.items[arena.id];
          await saveStore();
          if (xjzlSocket?.executeForEveryone) {
            Promise.resolve(xjzlSocket.executeForEveryone("arenaCancelFx", { arenaId: arena.id })).catch(err => {
              console.error("XJZL | 广播取消演武擂台演出失败:", err);
            });
          }
          return { deletedId: arena.id };
        }

        case "updateArenaSettings": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (typeof payload.name === "string" && payload.name.trim()) {
            arena.name = payload.name.trim();
          }
          if (payload.settings && typeof payload.settings === "object") {
            arena.settings = {
              broadcastDraw: payload.settings.broadcastDraw !== undefined
                ? Boolean(payload.settings.broadcastDraw)
                : arena.settings.broadcastDraw !== false,
              broadcastMatchResult: payload.settings.broadcastMatchResult !== undefined
                ? Boolean(payload.settings.broadcastMatchResult)
                : arena.settings.broadcastMatchResult !== false,
              playAnimations: payload.settings.playAnimations !== undefined
                ? Boolean(payload.settings.playAnimations)
                : arena.settings.playAnimations !== false
            };
          }
          arena.updatedAt = Date.now();
          await saveStore();
          return { arenaId: arena.id };
        }

        case "addContestant": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "draft" || !arena.draft) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
          }
          const actorUuid = String(payload.actorUuid || "").trim();
          if (!actorUuid) throw new ArenaBusinessError(loc("XJZL.Arena.Errors.InvalidActor"));

          const alreadyInDraft = arena.draft.entrantIds.some(
            id => arena.contestants[id]?.actorUuid === actorUuid
          );
          if (alreadyInDraft) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.DuplicateContestant"));
          }

          const actor = await fromUuid(actorUuid);
          const existingContestant = Object.values(arena.contestants).find(c => c.actorUuid === actorUuid) || null;
          const snapshot = this.buildContestantSnapshot(actor, existingContestant);

          arena.contestants[snapshot.id] = snapshot;
          arena.draft.entrantIds.push(snapshot.id);
          this._reconcileDraftRigging(arena.draft);
          arena.updatedAt = Date.now();
          await saveStore();
          return { contestantId: snapshot.id };
        }

        case "removeContestant": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "draft" || !arena.draft) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
          }
          const contestantId = String(payload.contestantId || "");
          arena.draft.entrantIds = arena.draft.entrantIds.filter(id => id !== contestantId);
          delete arena.draft.manualByes[contestantId];
          this._reconcileDraftByes(arena.draft);
          this._reconcileDraftRigging(arena.draft);
          arena.updatedAt = Date.now();
          await saveStore();
          return { contestantId };
        }

        case "toggleContestantHideDetails": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          const contestant = arena.contestants?.[payload.contestantId];
          if (!contestant) throw new ArenaBusinessError(loc("XJZL.Arena.Errors.ContestantNotFound"));

          // 仅切换隐藏开关，保留快照内原始门派与境界字段，确保换 GM 或原卡删除后仍可随时恢复显示。
          contestant.hideDetails = payload.hideDetails !== undefined
            ? Boolean(payload.hideDetails)
            : !contestant.hideDetails;
          arena.updatedAt = Date.now();
          await saveStore();
          return { contestantId: contestant.id, hideDetails: contestant.hideDetails };
        }

        case "setManualBye": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "draft" || !arena.draft) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
          }
          const contestantId = String(payload.contestantId || "");
          if (!arena.draft.entrantIds.includes(contestantId)) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.ContestantNotFound"));
          }

          const nextManualByes = { ...(arena.draft.manualByes || {}) };
          if (payload.enabled) {
            nextManualByes[contestantId] = payload.preferredSlot === null || payload.preferredSlot === undefined || payload.preferredSlot === ""
              ? null
              : Number(payload.preferredSlot);

            const cap = computeRoundCapacity(arena.draft.entrantIds.length, Object.keys(nextManualByes).length);
            const slotVal = nextManualByes[contestantId];
            if (slotVal !== null) {
              if (!Number.isInteger(slotVal) || slotVal < 1 || slotVal > cap.totalSlots) {
                throw new ArenaBusinessError(loc("XJZL.Arena.Errors.SlotOutOfRange", { max: cap.totalSlots }));
              }
              const takenByOther = Object.entries(nextManualByes).some(
                ([otherId, otherSlot]) => otherId !== contestantId && otherSlot === slotVal
              );
              if (takenByOther) {
                throw new ArenaBusinessError(loc("XJZL.Arena.Errors.SlotConflict", { slot: slotVal }));
              }
            }
          } else {
            delete nextManualByes[contestantId];
          }

          arena.draft.manualByes = nextManualByes;
          this._reconcileDraftByes(arena.draft);
          this._reconcileDraftRigging(arena.draft);
          arena.updatedAt = Date.now();
          await saveStore();
          return { manualByes: arena.draft.manualByes };
        }

        case "updateDraftDrawOptions": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "draft" || !arena.draft) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
          }
          arena.draft.drawOptions = normalizeDrawOptions({
            ...arena.draft.drawOptions,
            ...payload.drawOptions
          });
          arena.updatedAt = Date.now();
          await saveStore();
          return { drawOptions: arena.draft.drawOptions };
        }

        case "setRigging": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          const scope = payload.scope === "drawing" ? "drawing" : "draft";
          const isPlayerFn = (c) => this.isContestantPlayerControlled(c);
          let poolIds = [];
          let drawOptions = {};
          let remainingRandomByes = 0;
          let targetHolder = null;

          if (scope === "draft") {
            if (arena.status !== "draft" || !arena.draft) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
            }
            const poolInfo = this._getDraftRiggingPoolInfo(arena.draft);
            poolIds = poolInfo.poolIds;
            remainingRandomByes = poolInfo.randomByeCount;
            drawOptions = arena.draft.drawOptions || {};
            targetHolder = arena.draft;
          } else {
            if (arena.status !== "drawing" || arena.rounds.length === 0) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDrawing"));
            }
            const currentRound = arena.rounds[arena.rounds.length - 1];
            const targetRoundId = String(payload.roundId || currentRound?.id || "");
            if (!currentRound || currentRound.status !== "drawing" || currentRound.id !== targetRoundId) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.OnlyLatestRoundEditable"));
            }
            poolIds = currentRound.drawState?.poolIds || [];
            remainingRandomByes = currentRound.drawState?.remainingRandomByes || 0;
            drawOptions = currentRound.drawOptions || {};
            targetHolder = currentRound.drawState;
          }

          // 多 GM 并发编辑保护：提交附带打开弹窗时的基线快照时，先核对当前配置是否已被他人改动。
          if (payload.expectedRigging !== undefined) {
            const currentNormalized = normalizeRiggingConfig(targetHolder.rigging, poolIds, {
              allowRandomBye: remainingRandomByes > 0
            });
            const expectedNormalized = normalizeRiggingConfig(payload.expectedRigging, poolIds, {
              allowRandomBye: remainingRandomByes > 0
            });
            if (serializeRiggingSignature(currentNormalized) !== serializeRiggingSignature(expectedNormalized)) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RiggingChanged"));
            }
          }

          const { rigging, warnings } = validateRiggingConfig(
            payload.rigging,
            poolIds,
            arena.contestants,
            drawOptions,
            remainingRandomByes,
            isPlayerFn
          );

          if (rigging.pairs.length > 0 || rigging.randomByeId) {
            targetHolder.rigging = rigging;
          } else {
            delete targetHolder.rigging;
          }
          arena.updatedAt = Date.now();
          await saveStore();
          return { rigging, warnings };
        }

        case "startDrawing": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "draft" || !arena.draft) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
          }
          const roundLabel = loc("XJZL.Arena.RoundLabel", { num: arena.draft.roundNumber });
          const round = buildDrawingRound(arena.draft, arena.contestants, {
            idGen: () => foundry.utils.randomID(),
            label: roundLabel
          });
          arena.rounds.push(round);
          arena.draft = null;
          arena.status = "drawing";
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundId: round.id };
        }

        case "playerDraw": {
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "drawing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDrawing"));
          }
          const roundIdx = arena.rounds.length - 1;
          const currentRound = arena.rounds[roundIdx];
          const drawerId = String(payload.drawerId || "");
          const contestant = arena.contestants?.[drawerId];
          if (!contestant) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.ContestantNotFound"));
          }

          const allowed = await this.canUserDrawContestant(sender, contestant);
          if (!allowed) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NoDrawPermission"));
          }

          const result = performSingleDraw(currentRound, drawerId, arena.contestants, {
            isPlayerFn: (c) => this.isContestantPlayerControlled(c),
            actorUserId: senderId,
            idGen: () => foundry.utils.randomID(),
            timestamp: Date.now()
          });

          arena.rounds[roundIdx] = result.round;
          if (result.completed) {
            arena.status = "ongoing";
          }
          arena.updatedAt = Date.now();
          await saveStore();

          this._dispatchDrawPresentationAndChat(arena, result.round, result.entry);
          return { entry: result.entry, completed: result.completed };
        }

        case "gmBatchDraw": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "drawing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDrawing"));
          }
          const roundIdx = arena.rounds.length - 1;
          const currentRound = arena.rounds[roundIdx];

          const result = performBatchDrawRemaining(currentRound, arena.contestants, {
            isPlayerFn: (c) => this.isContestantPlayerControlled(c),
            actorUserId: senderId,
            idGen: () => foundry.utils.randomID(),
            timestamp: Date.now()
          });

          arena.rounds[roundIdx] = result.round;
          arena.status = "ongoing";
          arena.updatedAt = Date.now();
          await saveStore();

          this._dispatchBatchPresentationAndChat(arena, result.round, result.entry);
          return { entry: result.entry };
        }

        case "swapRoundNodes": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" && arena.status !== "drawing") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.CannotReorderNow"));
          }
          const roundIdx = arena.rounds.length - 1;
          const currentRound = arena.rounds[roundIdx];
          if (!currentRound || currentRound.id !== payload.roundId) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.OnlyLatestRoundEditable"));
          }

          arena.rounds[roundIdx] = swapRoundNodes(
            currentRound,
            Number(payload.slotIndexA),
            Number(payload.slotIndexB)
          );
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundId: currentRound.id };
        }

        case "swapMatchContestants": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" && arena.status !== "drawing") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.CannotReorderNow"));
          }
          const roundIdx = arena.rounds.length - 1;
          const currentRound = arena.rounds[roundIdx];
          if (!currentRound || currentRound.id !== payload.roundId) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.OnlyLatestRoundEditable"));
          }

          arena.rounds[roundIdx] = swapMatchContestants(
            currentRound,
            String(payload.matchIdA || ""),
            payload.sideA,
            String(payload.matchIdB || ""),
            payload.sideB
          );
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundId: currentRound.id };
        }

        case "setMatchWinner": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInOngoing"));
          }
          const roundIdx = arena.rounds.length - 1;
          const currentRound = arena.rounds[roundIdx];
          if (!currentRound || currentRound.id !== payload.roundId) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.OnlyLatestRoundEditable"));
          }

          if (payload.expectedLoserId) {
            const currentList = currentRound.mode === "round_robin" ? currentRound.robinMatches : currentRound.nodes;
            const targetMatch = (currentList || []).find(
              m => m.id === payload.matchId && (currentRound.mode === "round_robin" || m.type === "match")
            );
            const expectedPairMatches = Boolean(
              targetMatch
              && (
                (targetMatch.contestantAId === payload.winnerId && targetMatch.contestantBId === payload.expectedLoserId)
                || (targetMatch.contestantBId === payload.winnerId && targetMatch.contestantAId === payload.expectedLoserId)
              )
            );
            if (!expectedPairMatches) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.MatchPairChanged"));
            }
          }

          const nextRound = setMatchWinner(
            currentRound,
            String(payload.matchId || ""),
            String(payload.winnerId || ""),
            payload.note ?? ""
          );
          arena.rounds[roundIdx] = nextRound;

          const matchList = nextRound.mode === "round_robin" ? nextRound.robinMatches : nextRound.nodes;
          const decidedMatch = (matchList || []).find(m => m.id === payload.matchId);
          const decisionId = foundry.utils.randomID();
          if (decidedMatch) {
            decidedMatch.decisionId = decisionId;
          }

          let finished = false;
          let podium = null;
          if (nextRound.mode === "elimination" && nextRound.status === "finished") {
            const advancers = getRoundAdvancers(nextRound);
            if (advancers.length === 1) {
              podium = computeArenaPodium(arena.rounds);
              if (podium) {
                podium.decisionId = decisionId;
              }
              arena.podium = podium;
              arena.status = "finished";
              finished = true;
            }
          }

          arena.updatedAt = Date.now();
          await saveStore();

          if (finished && podium) {
            this._dispatchChampionPresentationAndChat(arena, podium, {
              decisionId,
              finalMatchId: decidedMatch?.id || null,
              finalNote: decidedMatch?.note || ""
            });
          } else if (decidedMatch && arena.settings?.broadcastMatchResult) {
            this._dispatchMatchResultChat(arena, nextRound, decidedMatch);
          }

          return { roundId: nextRound.id, finished, podium };
        }

        case "clearMatchWinner": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if ((arena.status !== "ongoing" && arena.status !== "finished") || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.CannotUndoNow"));
          }
          const roundIdx = arena.rounds.length - 1;
          const currentRound = arena.rounds[roundIdx];
          if (!currentRound || currentRound.id !== payload.roundId) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.OnlyLatestRoundEditable"));
          }

          const revokedPodiumDecisionId = arena.podium?.decisionId || null;
          const nextRound = clearMatchWinner(currentRound, String(payload.matchId || ""));
          const clearedList = nextRound.mode === "round_robin" ? nextRound.robinMatches : nextRound.nodes;
          const clearedMatch = (clearedList || []).find(m => m.id === payload.matchId);
          if (clearedMatch) {
            clearedMatch.decisionId = null;
          }
          if (nextRound.mode === "round_robin") {
            nextRound.robinRanking = [];
            nextRound.robinRankingManual = false;
            nextRound.robinDecisionId = null;
          }
          arena.rounds[roundIdx] = nextRound;
          arena.status = "ongoing";
          arena.podium = null;
          arena.updatedAt = Date.now();
          await saveStore();

          if (revokedPodiumDecisionId) {
            if (
              this._lastChampionFxReserve?.decisionId === revokedPodiumDecisionId
              && this.nextFxStartAt === this._lastChampionFxReserve.newNextFxStartAt
            ) {
              this.nextFxStartAt = this._lastChampionFxReserve.prevNextFxStartAt;
              this._lastChampionFxReserve = null;
            }
            // 取消演出必须无视当前动画开关：即使裁决后关闭了动画设置，也要停止已发出的旧演出。
            if (xjzlSocket?.executeForEveryone) {
              Promise.resolve(xjzlSocket.executeForEveryone("arenaCancelFx", {
                arenaId: arena.id,
                decisionId: revokedPodiumDecisionId
              })).catch(err => {
                console.error("XJZL | 广播作废演武擂台冠军演出失败:", err);
              });
            }
          }
          return { roundId: nextRound.id };
        }

        case "advanceSequential": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInOngoing"));
          }
          const lastRound = arena.rounds[arena.rounds.length - 1];
          if (payload.expectedRoundId && lastRound.id !== payload.expectedRoundId) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundChanged"));
          }
          if (lastRound.mode !== "elimination" || lastRound.status !== "finished") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundNotFinished"));
          }

          const nextRoundNumber = lastRound.roundNumber + 1;
          const nextRound = buildSequentialNextRound(lastRound, {
            oddByeContestantId: payload.oddByeContestantId || null,
            oddByePreferredSlot: payload.oddByePreferredSlot === "" || payload.oddByePreferredSlot === undefined
              ? null
              : payload.oddByePreferredSlot,
            idGen: () => foundry.utils.randomID(),
            label: loc("XJZL.Arena.RoundLabel", { num: nextRoundNumber })
          });

          arena.rounds.push(nextRound);
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundId: nextRound.id };
        }

        case "startRedrawDraft": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInOngoing"));
          }
          const lastRound = arena.rounds[arena.rounds.length - 1];
          if (lastRound.status !== "finished") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundNotFinished"));
          }

          arena.draft = buildRedrawDraftFromRound(lastRound);
          arena.status = "draft";
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundNumber: arena.draft.roundNumber };
        }

        case "cancelRedrawDraft": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "draft" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInDraft"));
          }
          arena.draft = null;
          arena.status = "ongoing";
          arena.updatedAt = Date.now();
          await saveStore();
          return { arenaId: arena.id };
        }

        case "startRoundRobin": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInOngoing"));
          }
          const lastRound = arena.rounds[arena.rounds.length - 1];
          if (lastRound.mode !== "elimination" || lastRound.status !== "finished") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundNotFinished"));
          }

          const advancers = getRoundAdvancers(lastRound);
          if (advancers.length < 3 || advancers.length > 6) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundRobinCountRange"));
          }

          const nextRound = buildRoundRobinRound(lastRound, advancers, {
            idGen: () => foundry.utils.randomID(),
            label: loc("XJZL.Arena.Bracket.RoundRobinLabel", { count: advancers.length })
          });
          arena.rounds.push(nextRound);
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundId: nextRound.id };
        }

        case "startTiebreakerRound": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInOngoing"));
          }
          const lastRound = arena.rounds[arena.rounds.length - 1];
          if (lastRound.mode !== "round_robin" || lastRound.status !== "finished") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundNotFinished"));
          }

          const standingsInfo = computeRobinStandings(lastRound);
          if (!standingsInfo.hasTopTie || standingsInfo.tiedTopIds.length < 2) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NoTopTieForTiebreaker"));
          }

          const nextRound = buildRoundRobinRound(lastRound, standingsInfo.tiedTopIds, {
            idGen: () => foundry.utils.randomID(),
            label: loc("XJZL.Arena.Bracket.TiebreakerLabel", { num: lastRound.roundNumber + 1 })
          });
          arena.rounds.push(nextRound);
          arena.updatedAt = Date.now();
          await saveStore();
          return { roundId: nextRound.id };
        }

        case "finalizeRoundRobin": {
          requireGM();
          const arena = getArenaOrThrow(payload.arenaId);
          if (arena.status !== "ongoing" || arena.rounds.length === 0) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.NotInOngoing"));
          }
          const lastRound = arena.rounds[arena.rounds.length - 1];
          if (payload.expectedRoundId && lastRound.id !== payload.expectedRoundId) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundChanged"));
          }
          if (lastRound.mode !== "round_robin" || lastRound.status !== "finished") {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundNotFinished"));
          }

          const participants = getRoundRobinParticipants(lastRound);
          const standingsInfo = computeRobinStandings(lastRound);

          if (Array.isArray(payload.manualRanking) && payload.manualRanking.length > 0) {
            const ranking = payload.manualRanking.map(id => String(id));
            const unique = new Set(ranking);
            if (
              ranking.length !== participants.length
              || unique.size !== participants.length
              || participants.some(id => !unique.has(id))
            ) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.InvalidManualRanking"));
            }
            lastRound.robinRanking = ranking;
            lastRound.robinRankingManual = true;
          } else {
            if (standingsInfo.hasTopTie || standingsInfo.hasRunnerUpTie) {
              throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundRobinPodiumTie"));
            }
            lastRound.robinRanking = standingsInfo.standings.map(s => s.contestantId);
            lastRound.robinRankingManual = false;
          }

          const podium = computeArenaPodium(arena.rounds);
          if (!podium) {
            throw new ArenaBusinessError(loc("XJZL.Arena.Errors.RoundNotFinished"));
          }
          const decisionId = foundry.utils.randomID();
          podium.decisionId = decisionId;
          lastRound.robinDecisionId = decisionId;
          arena.podium = podium;
          arena.status = "finished";
          arena.updatedAt = Date.now();
          await saveStore();

          this._dispatchChampionPresentationAndChat(arena, podium, { decisionId });
          return { finished: true, podium };
        }

        default:
          throw new ArenaBusinessError(loc("XJZL.Arena.Errors.UnknownAction", { action }));
      }
    });
  }

  /**
   * 筹备人数缩减或取消轮空后，同步清理越界的手动轮空及席位号，防止处于非法状态。
   * @param {object} draft
   */
  static _reconcileDraftByes(draft) {
    const n = draft.entrantIds.length;
    if (n < 2) {
      draft.manualByes = {};
      return;
    }
    const maxManual = Math.max(0, n - 2);
    const entries = Object.entries(draft.manualByes || {});
    if (entries.length > maxManual) {
      draft.manualByes = Object.fromEntries(entries.slice(0, maxManual));
    }
    const cap = computeRoundCapacity(n, Object.keys(draft.manualByes).length);
    for (const [id, slot] of Object.entries(draft.manualByes)) {
      if (slot !== null && slot !== undefined && (slot < 1 || slot > cap.totalSlots)) {
        draft.manualByes[id] = null;
      }
    }
  }

  /**
   * 计算筹备草稿的暗签有效待抽池与随机轮空数。
   * @param {object} draft
   * @returns {{ poolIds: string[], randomByeCount: number, allowRandomBye: boolean }}
   */
  static _getDraftRiggingPoolInfo(draft) {
    const entrantIds = Array.isArray(draft?.entrantIds) ? draft.entrantIds : [];
    const manualByes = draft?.manualByes && typeof draft.manualByes === "object" ? draft.manualByes : {};
    const poolIds = entrantIds.filter(id => !Object.hasOwn(manualByes, id));
    let randomByeCount = 0;
    if (entrantIds.length >= 2) {
      try {
        randomByeCount = computeRoundCapacity(entrantIds.length, Object.keys(manualByes).length).randomByeCount;
      } catch (_err) {
        randomByeCount = poolIds.length % 2;
      }
    }
    return {
      poolIds,
      randomByeCount,
      allowRandomBye: randomByeCount > 0
    };
  }

  /**
   * 筹备名单或手动轮空变更后，同步清洗草稿内的失效暗签；为空时直接删除字段。
   * @param {object} draft
   */
  static _reconcileDraftRigging(draft) {
    if (!draft?.rigging) return;
    const { poolIds, allowRandomBye } = this._getDraftRiggingPoolInfo(draft);
    const next = normalizeRiggingConfig(draft.rigging, poolIds, { allowRandomBye });
    if (next.pairs.length > 0 || next.randomByeId) {
      draft.rigging = next;
    } else {
      delete draft.rigging;
    }
  }

  /**
   * 为每一段即将广播的全员演出预占全局统一排队时间窗。
   * 所有已排队的演出（无论是否关闭了聊天播报）均须占用时间窗，保证后续战报不会提前揭晓。
   * @param {number} durationMs
   * @param {number} revealOffsetMs
   * @returns {number} 距离当前时刻需要等待的揭晓毫秒数
   */
  static _reserveFxTimeline(durationMs, revealOffsetMs) {
    const now = Date.now();
    const startAt = Math.max(now, this.nextFxStartAt);
    this.nextFxStartAt = startAt + durationMs;
    return Math.max(0, (startAt + revealOffsetMs) - now);
  }

  /**
   * 广播单人抽签全员演出并按统一演出队列时间线调度聊天卡。
   */
  static _dispatchDrawPresentationAndChat(arena, round, entry) {
    const drawer = this.maskContestantForViewer(arena.contestants[entry.drawerId], { isGM: false });
    const opponent = entry.opponentId
      ? this.maskContestantForViewer(arena.contestants[entry.opponentId], { isGM: false })
      : null;

    const playFx = Boolean(arena.settings?.playAnimations);
    let revealDelayMs = 0;

    if (playFx) {
      const totalMs = ARENA_FX_TIMING.SINGLE_SUSPENSE_MS + ARENA_FX_TIMING.SINGLE_HOLD_MS + ARENA_FX_TIMING.SINGLE_FADE_MS;
      revealDelayMs = this._reserveFxTimeline(totalMs, ARENA_FX_TIMING.SINGLE_SUSPENSE_MS + 150);

      if (xjzlSocket?.executeForEveryone) {
        const candidateIds = new Set(round.drawState?.poolIds || []);
        for (const node of round.nodes || []) {
          if (node.contestantAId) candidateIds.add(node.contestantAId);
          if (node.contestantBId) candidateIds.add(node.contestantBId);
          if (node.contestantId) candidateIds.add(node.contestantId);
        }
        candidateIds.delete(entry.drawerId);

        const reelCandidates = [];
        for (const id of candidateIds) {
          const raw = arena.contestants?.[id];
          if (!raw) continue;
          const masked = this.maskContestantForViewer(raw, { isGM: false });
          reelCandidates.push({
            id: masked.id,
            name: masked.name,
            img: masked.img
          });
          if (reelCandidates.length >= 12) break;
        }

        const fxPayload = {
          arenaId: arena.id,
          eventId: entry.eventId,
          kind: entry.kind,
          arenaName: arena.name,
          roundLabel: round.label,
          slotIndex: entry.slotIndex,
          drawer,
          opponent,
          reelCandidates
        };
        Promise.resolve(xjzlSocket.executeForEveryone("arenaPlayFx", fxPayload)).catch(err => {
          console.error("XJZL | 广播演武擂台抽签演出失败:", err);
        });
      }
    }

    if (arena.settings?.broadcastDraw) {
      const cardData = {
        cardType: entry.kind, // "pair" | "bye"
        arenaName: arena.name,
        roundLabel: round.label,
        slotNumber: (entry.slotIndex ?? 0) + 1,
        drawer,
        opponent
      };
      this._scheduleSyncedChatCard(arena.id, cardData, revealDelayMs);
    }
  }

  /**
   * 广播批量抽签过场演出并按统一演出队列时间线调度本轮对阵总榜聊天卡。
   */
  static _dispatchBatchPresentationAndChat(arena, round, entry) {
    const matches = (round.nodes || [])
      .filter(n => n.type === "match")
      .map(n => ({
        slotNumber: n.slotIndex + 1,
        fighterA: this.maskContestantForViewer(arena.contestants[n.contestantAId], { isGM: false }),
        fighterB: this.maskContestantForViewer(arena.contestants[n.contestantBId], { isGM: false })
      }));
    const byes = (round.nodes || [])
      .filter(n => n.type === "bye")
      .map(n => ({
        slotNumber: n.slotIndex + 1,
        fighter: this.maskContestantForViewer(arena.contestants[n.contestantId], { isGM: false }),
        isManual: n.byeSource === "manual"
      }));

    const playFx = Boolean(arena.settings?.playAnimations);
    let revealDelayMs = 0;

    if (playFx) {
      const totalMs = ARENA_FX_TIMING.BATCH_HOLD_MS + ARENA_FX_TIMING.BATCH_FADE_MS;
      revealDelayMs = this._reserveFxTimeline(totalMs, 700);

      if (xjzlSocket?.executeForEveryone) {
        const fxPayload = {
          arenaId: arena.id,
          eventId: entry.eventId,
          kind: "batch_complete",
          arenaName: arena.name,
          roundLabel: round.label,
          summaryCount: entry.summaryCount ?? matches.length,
          totalMatches: matches.length,
          totalByes: byes.length
        };
        Promise.resolve(xjzlSocket.executeForEveryone("arenaPlayFx", fxPayload)).catch(err => {
          console.error("XJZL | 广播演武擂台批量过场失败:", err);
        });
      }
    }

    if (arena.settings?.broadcastDraw) {
      const cardData = {
        cardType: "batch_complete",
        arenaName: arena.name,
        roundLabel: round.label,
        matches,
        byes,
        hasByes: byes.length > 0
      };
      this._scheduleSyncedChatCard(arena.id, cardData, revealDelayMs);
    }
  }

  /**
   * 广播单场胜负晋级聊天卡片（遵循 hideDetails 脱敏）。
   */
  static _dispatchMatchResultChat(arena, round, match) {
    if (!match?.winnerId) return;
    const loserId = match.contestantAId === match.winnerId ? match.contestantBId : match.contestantAId;
    const winner = this.maskContestantForViewer(arena.contestants[match.winnerId], { isGM: false });
    const loser = this.maskContestantForViewer(arena.contestants[loserId], { isGM: false });

    const cardData = {
      cardType: "match_result",
      arenaName: arena.name,
      roundLabel: round.label,
      winner,
      loser,
      note: match.note || ""
    };

    const expectedRoundId = round.id;
    const expectedMatchId = match.id;
    const expectedDecisionId = match.decisionId || null;
    this._scheduleSyncedChatCard(arena.id, cardData, 0, (latestArena) => {
      const latestRound = latestArena?.rounds?.find(r => r.id === expectedRoundId);
      if (!latestRound) return false;
      const list = latestRound.mode === "round_robin" ? latestRound.robinMatches : latestRound.nodes;
      const latestMatch = (list || []).find(m => m.id === expectedMatchId);
      if (!latestMatch || !latestMatch.winnerId) return false;
      return expectedDecisionId ? latestMatch.decisionId === expectedDecisionId : true;
    });
  }

  /**
   * 广播冠军加冕全员演出并按时间线发送终章英雄榜聊天卡片。
   */
  static _dispatchChampionPresentationAndChat(arena, podium, extra = {}) {
    const champion = podium?.championId
      ? this.maskContestantForViewer(arena.contestants[podium.championId], { isGM: false })
      : null;
    const runnerUp = podium?.runnerUpId
      ? this.maskContestantForViewer(arena.contestants[podium.runnerUpId], { isGM: false })
      : null;
    const thirdPlaces = (podium?.thirdPlaceIds || [])
      .map(id => this.maskContestantForViewer(arena.contestants[id], { isGM: false }))
      .filter(Boolean);

    const decisionId = extra.decisionId || podium?.decisionId || foundry.utils.randomID();
    const playFx = Boolean(arena.settings?.playAnimations);
    let revealDelayMs = 0;

    if (playFx && champion) {
      const totalMs = ARENA_FX_TIMING.CHAMPION_HOLD_MS + ARENA_FX_TIMING.CHAMPION_FADE_MS;
      const prevNextFxStartAt = this.nextFxStartAt;
      revealDelayMs = this._reserveFxTimeline(totalMs, 600);
      this._lastChampionFxReserve = {
        decisionId,
        prevNextFxStartAt,
        newNextFxStartAt: this.nextFxStartAt
      };

      if (xjzlSocket?.executeForEveryone) {
        const fxPayload = {
          arenaId: arena.id,
          decisionId,
          eventId: foundry.utils.randomID(),
          kind: "champion",
          arenaName: arena.name,
          roundLabel: loc("XJZL.Arena.Podium.BannerTitle"),
          champion,
          runnerUp,
          thirdPlaces
        };
        Promise.resolve(xjzlSocket.executeForEveryone("arenaPlayFx", fxPayload)).catch(err => {
          console.error("XJZL | 广播演武擂台冠军演出失败:", err);
        });
      }
    }

    if (arena.settings?.broadcastMatchResult !== false) {
      const cardData = {
        cardType: "champion",
        arenaName: arena.name,
        champion,
        runnerUp,
        thirdPlaces,
        hasPodiumExtras: Boolean(runnerUp || thirdPlaces.length > 0),
        finalNote: extra.finalNote || ""
      };

      this._scheduleSyncedChatCard(arena.id, cardData, revealDelayMs, (latestArena) => {
        if (!latestArena || latestArena.status !== "finished") return false;
        return latestArena.podium?.decisionId === decisionId;
      });
    }
  }

  /**
   * 沿 FIFO 链调度演武擂台聊天卡片。
   * 延迟仅由全员统一演出时间线决定，单端点击跳过不会提前释放全员战报，且单卡异常不阻断后续卡片。
   */
  static _scheduleSyncedChatCard(arenaId, cardData, revealDelayMs = 0, shouldSend = null) {
    const waitPromise = revealDelayMs > 0
      ? new Promise(resolve => setTimeout(resolve, revealDelayMs))
      : Promise.resolve();

    this.chatRevealChain = this.chatRevealChain
      .then(async () => {
        await waitPromise;
        const isStillValid = () => {
          const latestArena = this.getArena(arenaId);
          if (!latestArena) return false;
          return typeof shouldSend !== "function" || Boolean(shouldSend(latestArena));
        };

        // 模板渲染前与异步渲染完成后各复核一次，防止等待或渲染期间已删除或撤销结果。
        if (!isStillValid()) return;
        const content = await foundry.applications.handlebars.renderTemplate(CHAT_TEMPLATE, cardData);
        if (!isStillValid()) return;

        await ChatMessage.create({
          content,
          speaker: { alias: loc("XJZL.Arena.ChatSpeaker") },
          flags: {
            "xjzl-system": {
              arenaCard: true,
              arenaId
            }
          }
        });
      })
      .catch(err => {
        console.error("XJZL | 发送演武擂台聊天卡片失败:", err);
      });
  }
}
