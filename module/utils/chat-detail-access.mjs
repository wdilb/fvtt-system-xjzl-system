const SYSTEM_ID = "xjzl-system";
const LEGACY_SETTING_KEY = "hideHostileChatDetails";
const HIDE_LEVEL_SETTING_KEY = "hostileChatHideLevel";

/** 敌对自动聊天卡片的隐藏程度枚举。 */
export const HOSTILE_CHAT_HIDE_LEVELS = Object.freeze({
  NONE: "none",
  DETAILS: "details",
  DETAILS_AND_NAME: "detailsAndName",
  DETAILS_AND_MODIFIERS: "detailsAndModifiers",
  ALL: "all"
});

const VALID_HIDE_LEVELS = new Set(Object.values(HOSTILE_CHAT_HIDE_LEVELS));

const MASKED_TEXT_KEYS = [
  "maskedName",
  "maskedMoveType",
  "maskedFlavor",
  "maskedResultText",
  "maskedIcon"
];

/**
 * 规范化隐藏级别配置；兼容旧布尔开关与非法输入。
 * @param {string|boolean|null|undefined} value 原始配置值。
 * @param {string} [fallback=HOSTILE_CHAT_HIDE_LEVELS.DETAILS] 无效时的回退级别。
 * @returns {string} 规范化后的隐藏级别枚举值。
 */
export function normalizeHideLevel(value, fallback = HOSTILE_CHAT_HIDE_LEVELS.DETAILS) {
  if (typeof value === "boolean") {
    return value ? HOSTILE_CHAT_HIDE_LEVELS.DETAILS : HOSTILE_CHAT_HIDE_LEVELS.NONE;
  }
  if (typeof value === "string" && VALID_HIDE_LEVELS.has(value)) {
    return value;
  }
  return VALID_HIDE_LEVELS.has(fallback) ? fallback : HOSTILE_CHAT_HIDE_LEVELS.DETAILS;
}

/**
 * 注册敌对阵营聊天卡片隐藏设置；保留旧布尔设置以防历史世界数据 Schema 报错。
 */
export function registerHostileChatHideSettings() {
  game.settings.register(SYSTEM_ID, LEGACY_SETTING_KEY, {
    name: game.i18n.localize("XJZL.Settings.HideHostileChatDetails.Name"),
    hint: game.i18n.localize("XJZL.Settings.HideHostileChatDetails.Hint"),
    scope: "world",
    config: false,
    type: Boolean,
    default: true,
    requiresReload: false
  });

  game.settings.register(SYSTEM_ID, HIDE_LEVEL_SETTING_KEY, {
    name: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Name"),
    hint: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Hint"),
    scope: "world",
    config: true,
    type: String,
    choices: {
      [HOSTILE_CHAT_HIDE_LEVELS.NONE]: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Choices.None"),
      [HOSTILE_CHAT_HIDE_LEVELS.DETAILS]: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Choices.Details"),
      [HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME]: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Choices.DetailsAndName"),
      [HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS]: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Choices.DetailsAndModifiers"),
      [HOSTILE_CHAT_HIDE_LEVELS.ALL]: game.i18n.localize("XJZL.Settings.HostileChatHideLevel.Choices.All")
    },
    default: HOSTILE_CHAT_HIDE_LEVELS.DETAILS,
    requiresReload: false
  });
}

/**
 * 由活动 GM 在 ready 阶段一次性将旧版布尔设置迁移到分级设置。
 * 仅当世界存储中尚未显式保存新设置且旧设置为 false 时写入 "none"。
 */
export async function migrateLegacyHostileChatHideSetting() {
  const isActiveGM = game.users?.activeGM
    ? game.user?.id === game.users.activeGM.id
    : Boolean(game.user?.isGM);
  if (!isActiveGM) return false;

  try {
    const worldStorage = game.settings.storage?.get?.("world");
    const fullKey = `${SYSTEM_ID}.${HIDE_LEVEL_SETTING_KEY}`;
    const existing = worldStorage?.getSetting?.(fullKey)
      ?? worldStorage?.find?.(entry => entry?.key === fullKey);
    if (existing) return false;

    const legacyEnabled = game.settings.get(SYSTEM_ID, LEGACY_SETTING_KEY);
    if (legacyEnabled === false) {
      await game.settings.set(SYSTEM_ID, HIDE_LEVEL_SETTING_KEY, HOSTILE_CHAT_HIDE_LEVELS.NONE);
      return true;
    }
    return false;
  } catch (error) {
    console.warn("XJZL | 迁移隐藏敌对阵营信息设置失败，将沿用默认级别。", error);
    return false;
  }
}

/**
 * 读取当前世界生效的隐藏级别；若新设置未注册则回退读取旧设置。
 * @returns {string} 当前隐藏级别枚举值。
 */
export function getHostileChatHideLevel() {
  try {
    if (game.settings?.settings?.has?.(`${SYSTEM_ID}.${HIDE_LEVEL_SETTING_KEY}`)) {
      return normalizeHideLevel(game.settings.get(SYSTEM_ID, HIDE_LEVEL_SETTING_KEY));
    }
    if (game.settings?.settings?.has?.(`${SYSTEM_ID}.${LEGACY_SETTING_KEY}`)) {
      return normalizeHideLevel(game.settings.get(SYSTEM_ID, LEGACY_SETTING_KEY));
    }
    const value = game.settings?.get?.(SYSTEM_ID, HIDE_LEVEL_SETTING_KEY);
    if (value !== undefined) return normalizeHideLevel(value);
  } catch (_error) {
    // 测试或未注册 settings 时尝试回退旧键，再不行则默认仅隐藏详情。
    try {
      const legacy = game.settings?.get?.(SYSTEM_ID, LEGACY_SETTING_KEY);
      if (legacy !== undefined) return normalizeHideLevel(legacy);
    } catch (_nestedError) {
      return HOSTILE_CHAT_HIDE_LEVELS.DETAILS;
    }
  }
  return HOSTILE_CHAT_HIDE_LEVELS.DETAILS;
}

/**
 * 解析消息 flags 中的详情访问策略；兼容仅有 { state: "locked" } 的历史消息。
 * @param {object|null|undefined} access 消息 `flags["xjzl-system"].detailAccess`。
 * @returns {{state: "locked"|"unlocked", level: string, isLocked: boolean, isUnlocked: boolean, hideDetails: boolean, hideName: boolean, hideModifiers: boolean, followUp: boolean}|null}
 */
export function getDetailAccessPolicy(access) {
  if (!access || (access.state !== "locked" && access.state !== "unlocked")) return null;
  const level = normalizeHideLevel(access.level, HOSTILE_CHAT_HIDE_LEVELS.DETAILS);
  const isUnlocked = access.state === "unlocked";
  const isLocked = access.state === "locked";
  const hideDetails = level !== HOSTILE_CHAT_HIDE_LEVELS.NONE;
  const hideName = level === HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME
    || level === HOSTILE_CHAT_HIDE_LEVELS.ALL;
  const hideModifiers = level === HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS
    || level === HOSTILE_CHAT_HIDE_LEVELS.ALL;

  return {
    state: access.state,
    level,
    isLocked,
    isUnlocked,
    hideDetails,
    hideName,
    hideModifiers,
    followUp: Boolean(access.followUp)
  };
}

/**
 * 判断来源角色及说话者是否属于需要保护的敌对或秘密阵营。
 * @param {Actor} actor 信息来源角色；必须是实际发起动作的 Actor。
 * @param {object} speaker ChatMessage.getSpeaker() 生成的说话者快照。
 * @returns {boolean}
 */
export function isProtectedHostileSource(actor, speaker) {
  if (!actor) return false;
  // 以本次消息对应的场景 Token 为准，避免友善 NPC 因 actor.type 被误判为敌对。
  const scene = speaker?.scene ? game.scenes?.get?.(speaker.scene) : null;
  const speakerToken = scene?.tokens?.get?.(speaker?.token);
  const disposition = speakerToken?.disposition
    ?? actor.token?.disposition
    ?? actor.prototypeToken?.disposition;

  // SECRET 比 HOSTILE 更严格，同样不能向玩家公开自动卡片的规则详情。
  return disposition === CONST.TOKEN_DISPOSITIONS.HOSTILE
    || disposition === CONST.TOKEN_DISPOSITIONS.SECRET;
}

/**
 * 为自动发送的聊天卡片生成详情访问状态。
 * @param {Actor} actor 信息来源角色；必须是实际发起动作的 Actor。
 * @param {object} speaker ChatMessage.getSpeaker() 生成的说话者快照。
 * @param {object} [options] 遮蔽展示所需的可选掩码文本与图标。
 * @returns {object|null} 仅敌对/秘密来源且世界隐藏级别非 none 时返回锁定策略。
 */
export function createAutomaticDetailAccess(actor, speaker, options = {}) {
  const level = getHostileChatHideLevel();
  if (level === HOSTILE_CHAT_HIDE_LEVELS.NONE) return null;
  if (!isProtectedHostileSource(actor, speaker)) return null;

  const access = {
    state: "locked",
    level
  };
  const policy = getDetailAccessPolicy(access);
  if (policy?.hideName && options && typeof options === "object") {
    for (const key of MASKED_TEXT_KEYS) {
      const value = options[key];
      if (typeof value === "string" && value.length > 0) {
        access[key] = value;
      }
    }
  }
  return access;
}

/**
 * 为出招关联的子卡片继承名称或加值隐藏策略。
 * @param {object|null|undefined} originAccess 原消息的 detailAccess。
 * @param {object} [options]
 * @param {boolean} [options.inheritName=false] 是否继承名称隐藏策略。
 * @param {boolean} [options.inheritModifiers=false] 是否继承加值隐藏策略。
 * @param {string} [options.maskedName=""] 继承名称隐藏时的替代名称。
 * @returns {{state: "locked", level: string, followUp: true, maskedName?: string}|null}
 */
export function createFollowUpDetailAccess(originAccess, {
  inheritName = false,
  inheritModifiers = false,
  maskedName = ""
} = {}) {
  const policy = getDetailAccessPolicy(originAccess);
  if (!policy || !policy.isLocked) return null;

  const needName = Boolean(inheritName && policy.hideName);
  const needModifiers = Boolean(inheritModifiers && policy.hideModifiers);
  if (!needName && !needModifiers) return null;

  let level = HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS;
  if (needName && needModifiers) level = HOSTILE_CHAT_HIDE_LEVELS.ALL;
  else if (needName) level = HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME;

  const access = {
    state: "locked",
    level,
    followUp: true
  };
  if (needName && typeof maskedName === "string" && maskedName.length > 0) {
    access.maskedName = maskedName;
  }
  return access;
}

/**
 * 为出招关联的看破防御请求卡继承加值隐藏策略。
 * @param {object|null|undefined} originAccess 原消息的 detailAccess。
 * @returns {{state: "locked", level: string, followUp: true}|null}
 */
export function createFollowUpModifierAccess(originAccess) {
  return createFollowUpDetailAccess(originAccess, { inheritModifiers: true });
}

/**
 * 解析消息当前生效的 detailAccess；派生子卡以关联主卡的解锁状态为准。
 * @param {ChatMessage|object|null|undefined} message 聊天消息。
 * @returns {object|null|undefined}
 */
export function resolveEffectiveDetailAccess(message) {
  const flags = message?.flags?.["xjzl-system"];
  const access = flags?.detailAccess;
  if (access?.followUp && flags?.originMessageId) {
    const originAccess = game.messages?.get?.(flags.originMessageId)?.flags?.["xjzl-system"]?.detailAccess;
    if (originAccess?.state === "unlocked") {
      return { ...access, state: "unlocked" };
    }
  }
  return access;
}

/** 判断当前策略是否需要对非 GM 玩家隐藏名称。 */
export function shouldHideNameForPlayers(access) {
  const policy = getDetailAccessPolicy(access);
  return Boolean(policy?.isLocked && policy.hideName);
}

/** 判断当前策略是否需要对非 GM 玩家隐藏加值、公式与骰面明细。 */
export function shouldHideModifiersForPlayers(access) {
  const policy = getDetailAccessPolicy(access);
  return Boolean(policy?.isLocked && policy.hideModifiers);
}
