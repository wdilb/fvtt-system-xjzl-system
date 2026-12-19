import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SourceTextModule, SyntheticModule } from "node:vm";

import {
  HOSTILE_CHAT_HIDE_LEVELS,
  createAutomaticDetailAccess,
  createFollowUpDetailAccess,
  createFollowUpModifierAccess,
  getDetailAccessPolicy,
  getHostileChatHideLevel,
  migrateLegacyHostileChatHideSetting,
  normalizeHideLevel,
  registerHostileChatHideSettings,
  resolveEffectiveDetailAccess,
  shouldHideModifiersForPlayers,
  shouldHideNameForPlayers
} from "../module/utils/chat-detail-access.mjs";
import { queueActionEffect, renderActionEffect } from "../module/managers/action-fx-manager.mjs";
import { queueUltimateEffect, renderUltimateEffect, stopAllUltimateEffects } from "../module/managers/ultimate-fx-manager.mjs";
import { createClientViewAdapterApi } from "../module/utils/client-view-adapter.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const zhCn = JSON.parse(readFileSync(resolve(root, "lang/zh-cn.json"), "utf8"));

function lookupI18n(key) {
  return key.split(".").reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), zhCn) ?? key;
}

class MiniClassList {
  constructor(el) {
    this.el = el;
  }
  _list() {
    return String(this.el.attributes.class || "").split(/\s+/).filter(Boolean);
  }
  _save(list) {
    if (list.length) this.el.attributes.class = list.join(" ");
    else delete this.el.attributes.class;
  }
  contains(token) {
    return this._list().includes(token);
  }
  add(...tokens) {
    const next = new Set(this._list());
    for (const token of tokens) if (token) next.add(token);
    this._save([...next]);
  }
  remove(...tokens) {
    const drop = new Set(tokens);
    this._save(this._list().filter(t => !drop.has(t)));
  }
  toggle(token, force) {
    const has = this.contains(token);
    const shouldAdd = force === undefined ? !has : Boolean(force);
    if (shouldAdd) this.add(token);
    else this.remove(token);
    return shouldAdd;
  }
  replace(oldToken, newToken) {
    if (!this.contains(oldToken)) return false;
    this._save(this._list().map(t => (t === oldToken ? newToken : t)));
    return true;
  }
}

class MiniElement {
  constructor(tagName, attrs = {}) {
    this.tagName = String(tagName).toUpperCase();
    this.attributes = { ...attrs };
    this.children = [];
    this.parentNode = null;
    this._text = "";
    this.open = Boolean(attrs.open);
    this.listeners = new Map();
    this.dataset = new Proxy({}, {
      get: (_t, key) => this.attributes[`data-${String(key).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`],
      set: (_t, key, value) => {
        this.attributes[`data-${String(key).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`] = String(value);
        return true;
      }
    });
    this.classList = new MiniClassList(this);
  }
  get className() {
    return this.attributes.class || "";
  }
  set className(val) {
    if (val) this.attributes.class = String(val);
    else delete this.attributes.class;
  }
  get title() {
    return this.attributes.title || "";
  }
  set title(val) {
    if (val === undefined || val === null || val === "") delete this.attributes.title;
    else this.attributes.title = String(val);
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map(c => c.textContent).join("");
  }
  set textContent(val) {
    this.children = [];
    this._text = String(val ?? "");
  }
  set innerHTML(val) {
    this._innerHTML = String(val ?? "");
    this._text = this._innerHTML.replace(/<[^>]*>/g, "");
  }
  get innerHTML() {
    return this._innerHTML ?? this.textContent;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return this.attributes[name];
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  append(...nodes) {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }
  prepend(...nodes) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      nodes[i].parentNode = this;
      this.children.unshift(nodes[i]);
    }
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  replaceWith(node) {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx < 0) return;
    node.parentNode = this.parentNode;
    this.parentNode.children.splice(idx, 1, node);
    this.parentNode = null;
  }
  insertAdjacentElement(position, node) {
    if (!this.parentNode || position !== "afterend") return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx < 0) return;
    node.parentNode = this.parentNode;
    this.parentNode.children.splice(idx + 1, 0, node);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  matches(selector) {
    return selector.split(",").map(s => s.trim()).some(part => {
      const tokens = part.split(/\s+/).filter(Boolean);
      const last = tokens[tokens.length - 1];
      if (!matchSimple(this, last)) return false;
      if (tokens.length === 1) return true;
      let cur = this.parentNode;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (cur && !matchSimple(cur, tokens[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    });
  }
  querySelectorAll(selector) {
    const out = [];
    for (const part of selector.split(",").map(s => s.trim())) {
      if (part.startsWith(":scope > ")) {
        const simple = part.slice(":scope > ".length).trim();
        for (const child of this.children) {
          if (matchSimple(child, simple)) out.push(child);
        }
        continue;
      }
      const walk = node => {
        for (const child of node.children) {
          if (child.matches(part)) out.push(child);
          walk(child);
        }
      };
      walk(this);
    }
    return [...new Set(out)];
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}

function matchSimple(el, simple) {
  let rest = simple;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const attrMatches = [...rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)];
  for (const m of attrMatches) {
    const key = m[1];
    const val = m[2];
    if (!(key in el.attributes)) return false;
    if (val !== undefined && el.attributes[key] !== val) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");
  const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
  for (const m of classMatches) {
    if (!el.classList.contains(m[1])) return false;
  }
  return true;
}

function el(tag, attrs = {}, children = [], text = "") {
  const node = new MiniElement(tag, attrs);
  if (text) node.textContent = text;
  if (children.length) node.append(...children);
  return node;
}

function createFakeSettings(initial = {}, storageEntries = {}) {
  const registered = new Map();
  const values = new Map(Object.entries(initial));
  const worldMap = new Map(Object.entries(storageEntries));
  return {
    registered,
    values,
    worldMap,
    settings: registered,
    storage: {
      get: scope => (scope === "world" ? { getSetting: key => worldMap.get(key) ?? null } : null)
    },
    register(ns, key, cfg) {
      registered.set(`${ns}.${key}`, cfg);
      if (!values.has(`${ns}.${key}`)) values.set(`${ns}.${key}`, cfg.default);
    },
    get(ns, key) {
      return values.get(`${ns}.${key}`);
    },
    async set(ns, key, val) {
      values.set(`${ns}.${key}`, val);
      worldMap.set(`${ns}.${key}`, { key: `${ns}.${key}`, value: val });
    }
  };
}

function installGlobals({ isGM = false, settings = createFakeSettings(), messages = new Map() } = {}) {
  const prev = {
    game: globalThis.game,
    CONST: globalThis.CONST,
    document: globalThis.document,
    ui: globalThis.ui,
    foundry: globalThis.foundry,
    Hooks: globalThis.Hooks,
    canvas: globalThis.canvas,
    fromUuid: globalThis.fromUuid,
    fromUuidSync: globalThis.fromUuidSync
  };
  globalThis.CONST = {
    TOKEN_DISPOSITIONS: { SECRET: -2, HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1 }
  };
  globalThis.document = {
    createElement: tag => new MiniElement(tag)
  };
  globalThis.ui = {
    notifications: { info() {}, warn() {}, error() {} },
    chat: { updateMessage() {} }
  };
  globalThis.Hooks = {
    callAll() {}
  };
  globalThis.foundry = {
    applications: { handlebars: { renderTemplate: async () => "" } },
    utils: {
      randomID: () => "fx-evt-1",
      getProperty: (obj, path) => String(path || "").split(".").reduce((cur, key) => cur?.[key], obj)
    }
  };
  const usersList = [{ id: "gm-1", isGM: true }, { id: "player-1", isGM: false }];
  globalThis.game = {
    time: { serverTime: 1000 },
    user: { id: isGM ? "gm-1" : "player-1", isGM },
    users: {
      activeGM: { id: "gm-1" },
      filter: fn => usersList.filter(fn),
      get: id => usersList.find(u => u.id === id) ?? null
    },
    settings,
    scenes: new Map(),
    messages: Object.assign([...messages.values()], {
      get: id => messages.get(id),
      [Symbol.iterator]: () => messages.values()
    }),
    i18n: {
      localize: key => lookupI18n(key),
      format: (key, data = {}) => lookupI18n(key).replace(/\{(\w+)\}/g, (_m, k) => data[k] ?? "")
    }
  };
  return () => {
    globalThis.game = prev.game;
    globalThis.CONST = prev.CONST;
    globalThis.document = prev.document;
    globalThis.ui = prev.ui;
    globalThis.foundry = prev.foundry;
    globalThis.Hooks = prev.Hooks;
    globalThis.canvas = prev.canvas;
    globalThis.fromUuid = prev.fromUuid;
    globalThis.fromUuidSync = prev.fromUuidSync;
  };
}

async function importChatManager() {
  globalThis.foundry ??= { applications: { handlebars: { renderTemplate: async () => "" } } };
  const stubs = new Map([
    [resolve(root, "module/data/common.mjs"), { SCRIPT_TRIGGERS: {} }],
    [resolve(root, "module/utils/macros.mjs"), {
      XJZLMacros: {}, buildCreatureSaveOutcome() {}, buildCreatureContestOutcome() {}, buildCreatureEffectConfigs() {}
    }],
    [resolve(root, "module/utils/utils.mjs"), {
      injectCastActionArgs() {}, injectCastIdArg() {}, injectWeaponArg() {}, normalizeCastAction: value => value, rollDisabilityTable() {}
    }],
    [resolve(root, "module/managers/active-effect-manager.mjs"), { ActiveEffectManager: {} }],
    [resolve(root, "module/socket.mjs"), {
      xjzlSocket: {}, isContestOutcomeRunning: () => false,
      registerContestOutcomeExecutor() {}, registerContestOutcomeCardRefresher() {}, registerChatResolutionActivityChecker() {}
    }]
  ]);
  const modules = new Map();
  const load = path => {
    if (modules.has(path)) return modules.get(path);
    const exports = stubs.get(path);
    const mod = exports
      ? new SyntheticModule(Object.keys(exports), function () {
        for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
      }, { identifier: path })
      : new SourceTextModule(readFileSync(path, "utf8"), { identifier: path });
    modules.set(path, mod);
    return mod;
  };
  const entry = load(resolve(root, "module/managers/chat-manager.mjs"));
  await entry.link((specifier, parent) => load(resolve(dirname(parent.identifier), specifier)));
  await entry.evaluate();
  return entry.namespace.ChatCardManager;
}

test("隐藏级别规范化、策略解析与历史数据兼容", () => {
  assert.equal(normalizeHideLevel(true), HOSTILE_CHAT_HIDE_LEVELS.DETAILS);
  assert.equal(normalizeHideLevel(false), HOSTILE_CHAT_HIDE_LEVELS.NONE);
  assert.equal(normalizeHideLevel("invalid", HOSTILE_CHAT_HIDE_LEVELS.ALL), HOSTILE_CHAT_HIDE_LEVELS.ALL);

  // 历史消息仅有 { state: "locked" } 时应回退为仅隐藏规则详情
  const legacyLocked = getDetailAccessPolicy({ state: "locked" });
  assert.deepEqual(legacyLocked, {
    state: "locked",
    level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS,
    isLocked: true,
    isUnlocked: false,
    hideDetails: true,
    hideName: false,
    hideModifiers: false,
    followUp: false
  });

  const allLocked = getDetailAccessPolicy({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL });
  assert.equal(allLocked.hideDetails, true);
  assert.equal(allLocked.hideName, true);
  assert.equal(allLocked.hideModifiers, true);

  const unlocked = getDetailAccessPolicy({ state: "unlocked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL });
  assert.equal(unlocked.isUnlocked, true);
  assert.equal(shouldHideNameForPlayers({ state: "unlocked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL }), false);
  assert.equal(shouldHideModifiersForPlayers({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME }), false);
  assert.equal(shouldHideModifiersForPlayers({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS }), true);

  // 仅当隐藏加值生效时才派生加值子卡访问策略
  assert.equal(createFollowUpModifierAccess({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME }), null);
  assert.deepEqual(createFollowUpModifierAccess({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL }), {
    state: "locked",
    level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS,
    followUp: true
  });

  // createFollowUpDetailAccess 支持按需求继承名称与加值，解锁后返回 null
  assert.deepEqual(
    createFollowUpDetailAccess({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME }, {
      inheritName: true,
      maskedName: "未知野兽攻击"
    }),
    {
      state: "locked",
      level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_NAME,
      followUp: true,
      maskedName: "未知野兽攻击"
    }
  );
  assert.deepEqual(
    createFollowUpDetailAccess({ state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL }, {
      inheritName: true,
      inheritModifiers: true,
      maskedName: "未知野兽攻击"
    }),
    {
      state: "locked",
      level: HOSTILE_CHAT_HIDE_LEVELS.ALL,
      followUp: true,
      maskedName: "未知野兽攻击"
    }
  );
  assert.equal(createFollowUpDetailAccess({ state: "unlocked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL }, {
    inheritName: true,
    inheritModifiers: true
  }), null);
});

test("旧版 hideHostileChatDetails 设置迁移：仅未显式保存新设置且旧值为 false 时迁移为 none", async () => {
  // 1. 旧值为 false 且新设置尚未持久化 -> 迁移为 none
  {
    const settings = createFakeSettings({ "xjzl-system.hideHostileChatDetails": false });
    const restore = installGlobals({ isGM: true, settings });
    try {
      registerHostileChatHideSettings();
      assert.equal(settings.registered.get("xjzl-system.hideHostileChatDetails").config, false);
      assert.equal(settings.registered.get("xjzl-system.hostileChatHideLevel").config, true);
      const migrated = await migrateLegacyHostileChatHideSetting();
      assert.equal(migrated, true);
      assert.equal(getHostileChatHideLevel(), HOSTILE_CHAT_HIDE_LEVELS.NONE);
    } finally {
      restore();
    }
  }

  // 2. 新设置已保存过 -> 不覆盖
  {
    const settings = createFakeSettings(
      { "xjzl-system.hideHostileChatDetails": false, "xjzl-system.hostileChatHideLevel": "all" },
      { "xjzl-system.hostileChatHideLevel": { key: "xjzl-system.hostileChatHideLevel", value: "all" } }
    );
    const restore = installGlobals({ isGM: true, settings });
    try {
      registerHostileChatHideSettings();
      const migrated = await migrateLegacyHostileChatHideSetting();
      assert.equal(migrated, false);
      assert.equal(getHostileChatHideLevel(), HOSTILE_CHAT_HIDE_LEVELS.ALL);
    } finally {
      restore();
    }
  }

  // 3. 非活动 GM 不执行迁移
  {
    const settings = createFakeSettings({ "xjzl-system.hideHostileChatDetails": false });
    const restore = installGlobals({ isGM: false, settings });
    try {
      registerHostileChatHideSettings();
      const migrated = await migrateLegacyHostileChatHideSetting();
      assert.equal(migrated, false);
      assert.equal(getHostileChatHideLevel(), HOSTILE_CHAT_HIDE_LEVELS.DETAILS);
    } finally {
      restore();
    }
  }
});

test("createAutomaticDetailAccess 按阵营与隐藏级别生成锁定快照", () => {
  const settings = createFakeSettings({ "xjzl-system.hostileChatHideLevel": HOSTILE_CHAT_HIDE_LEVELS.ALL });
  const restore = installGlobals({ isGM: true, settings });
  try {
    registerHostileChatHideSettings();
    const hostileActor = { prototypeToken: { disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE } };
    const secretActor = { prototypeToken: { disposition: CONST.TOKEN_DISPOSITIONS.SECRET } };
    const friendlyActor = { prototypeToken: { disposition: CONST.TOKEN_DISPOSITIONS.FRIENDLY } };
    const neutralActor = { prototypeToken: { disposition: CONST.TOKEN_DISPOSITIONS.NEUTRAL } };

    assert.equal(createAutomaticDetailAccess(friendlyActor, {}), null);
    assert.equal(createAutomaticDetailAccess(neutralActor, {}), null);

    const access = createAutomaticDetailAccess(hostileActor, {}, {
      maskedName: "未知招式",
      maskedFlavor: "施展了招式",
      maskedIcon: "fa-fist-raised"
    });
    assert.deepEqual(access, {
      state: "locked",
      level: HOSTILE_CHAT_HIDE_LEVELS.ALL,
      maskedName: "未知招式",
      maskedFlavor: "施展了招式",
      maskedIcon: "fa-fist-raised"
    });
    assert.equal(createAutomaticDetailAccess(secretActor, {})?.state, "locked");

    // 仅隐藏详情时，不附带名称掩码
    settings.values.set("xjzl-system.hostileChatHideLevel", HOSTILE_CHAT_HIDE_LEVELS.DETAILS);
    const detailsOnly = createAutomaticDetailAccess(hostileActor, {}, { maskedName: "未知招式" });
    assert.deepEqual(detailsOnly, {
      state: "locked",
      level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS
    });
  } finally {
    restore();
  }
});

function buildSampleMoveMessageHtml({ withDetails = true, withModifiers = true } = {}) {
  const flavorEl = el("span", { class: "flavor-text" }, [], "施展了招式: 血海魔刀");
  const header = el("header", { class: "message-header" }, [flavorEl]);

  const img = el("img", { src: "icons/blade.webp", title: "血海魔刀", "data-protected-card-img": "" });
  const cardName = el("span", { "data-protected-card-name": "" }, [], "血海魔刀");
  const h3 = el("h3", {}, [cardName]);
  const moveType = el("span", { "data-protected-move-type": "" }, [], "实招");
  const wuxueSep = el("span", { "data-protected-wuxue-sep": "" }, [], " - ");
  const wuxueName = el("span", { "data-protected-wuxue-name": "" }, [], "血刀心法");
  const actionBadge = el("span", { class: "move-card-action-badge is-major" }, [], "主要动作");
  const subtitle = el("div", { class: "move-card-subtitle" }, [moveType, wuxueSep, wuxueName, actionBadge]);
  const cardHeader = el("header", { class: "card-header" }, [img, el("div", {}, [h3, subtitle])]);

  const wrapperChildren = [];
  if (withDetails) {
    const icon = el("i", { class: "fas fa-lock", "data-protected-details-icon": "" });
    const label = el("span", { "data-protected-details-label": "" }, [], "详情已被锁定");
    const summary = el("summary", {}, [icon, label]);
    const desc = el("div", { class: "card-description" }, [el("div", {}, [], "命中后附加流血 3 层")]);
    const details = el("details", { class: "card-details xjzl-protected-details is-locked" }, [summary, desc]);
    wrapperChildren.push(details);
  }

  const rollHeader = el("div", { class: "roll-header" }, [
    el("div", { class: "label" }, [], "外功命中"),
    el("div", { class: "value" }, [], "23"),
    el("div", { class: "formula" }, [], "1d20 + 8"),
    el("div", { class: "hint" }, [], "点击展开骰子详情")
  ]);
  const diceTooltip = el("div", { class: "dice-tooltip" }, [], "1d20: 15");
  const targetMod = el("div", { class: "move-card-target-modifiers" }, [
    el("span", { class: "move-card-modifier" }, [], "目标命中 +2")
  ]);
  const cardRoll = el("div", { class: "card-roll" }, [rollHeader, diceTooltip, targetMod]);
  wrapperChildren.push(cardRoll);

  if (withModifiers) {
    const modSummary = el("summary", { class: "move-card-modifiers-label" }, [], "本次修正");
    const modList = el("div", { class: "move-card-modifiers-list" }, [
      el("span", { class: "move-card-modifier" }, [], "特效命中 +3")
    ]);
    wrapperChildren.push(el("details", { class: "move-card-modifiers" }, [modSummary, modList]));
  }

  const dmgValue = el("div", {
    class: "stat-value",
    title: "招式本身伤害: 12\n+ 属性增伤: 8",
    "data-protected-stat-breakdown": ""
  }, [], "20");
  wrapperChildren.push(el("div", { class: "card-stats" }, [
    el("div", { class: "stat-block" }, [el("div", { class: "stat-label" }, [], "伤害"), dmgValue])
  ]));

  const card = el("div", { class: "xjzl-chat-card move-card" }, [
    cardHeader,
    el("div", { class: "card-content-wrapper" }, wrapperChildren)
  ]);
  const rootLi = el("li", { class: "chat-message" }, [header, card]);
  return { rootLi, card, flavorEl };
}

test("ChatCardManager._configureProtectedDetails 在玩家/GM/解锁态下按隐藏级别正确遮蔽与恢复", async () => {
  const ChatCardManager = await importChatManager();

  // 1. 玩家视角 - ALL 级别：隐藏详情、名称、图标、武学名、flavor、公式、骰子详情、修正条与伤害 breakdown title，保留数值与类别
  {
    const restore = installGlobals({ isGM: false });
    try {
      const { rootLi, card, flavorEl } = buildSampleMoveMessageHtml();
      const message = {
        id: "msg-all-1",
        flags: {
          "xjzl-system": {
            moveType: "real",
            detailAccess: {
              state: "locked",
              level: HOSTILE_CHAT_HIDE_LEVELS.ALL,
              maskedName: "未知招式",
              maskedFlavor: "施展了招式",
              maskedIcon: "fa-fist-raised"
            }
          }
        }
      };

      ChatCardManager._configureProtectedDetails(message, rootLi, card);

      // 名称与武学归属已遮蔽，类别与动作保留
      assert.equal(card.querySelector("[data-protected-card-name]").textContent, "未知招式");
      assert.equal(card.querySelector("[data-protected-move-type]").textContent, "实招");
      assert.equal(card.querySelector("[data-protected-wuxue-name]"), null);
      assert.equal(card.querySelector("[data-protected-wuxue-sep]"), null);
      assert.equal(card.querySelector(".move-card-action-badge").textContent, "主要动作");
      assert.equal(card.querySelector("img[data-protected-card-img]"), null);
      assert.ok(card.querySelector(".xjzl-masked-card-icon .fa-fist-raised"));
      assert.equal(flavorEl.textContent, "施展了招式");

      // 详情内容节点已从 DOM 移除
      const details = card.querySelector("details.xjzl-protected-details");
      assert.equal(details.querySelector(".card-description"), null);
      assert.equal(details.querySelector("[data-protected-details-label]").textContent, "详情已被锁定");

      // 投掷总值与原始骰面保留，含加值的公式与修正明细已清理
      assert.equal(card.querySelector(".roll-header .value").textContent, "23");
      assert.equal(card.querySelector(".roll-header").classList.contains("is-roll-locked"), false);
      assert.equal(card.querySelector(".roll-header .formula"), null);
      assert.equal(card.querySelector(".dice-tooltip").textContent, "1d20: 15");
      assert.equal(card.querySelector(".roll-header .hint").textContent, "点击展开骰子详情");
      assert.equal(card.querySelector("details.move-card-modifiers"), null);
      assert.equal(card.querySelector(".move-card-target-modifiers"), null);
      assert.equal(card.querySelector("[data-protected-stat-breakdown]").textContent, "20");
      assert.equal(card.querySelector("[data-protected-stat-breakdown]").attributes.title, undefined);
      // 玩家侧不应出现 GM 解锁按钮
      assert.equal(card.querySelector(".xjzl-detail-unlock-controls"), null);
    } finally {
      restore();
    }
  }

  // 2. 玩家视角 - DETAILS_AND_MODIFIERS 级别：保留名称与武学名，仅隐藏详情与加值
  {
    const restore = installGlobals({ isGM: false });
    try {
      const { rootLi, card, flavorEl } = buildSampleMoveMessageHtml();
      const message = {
        id: "msg-mod-1",
        flags: {
          "xjzl-system": {
            moveType: "real",
            detailAccess: {
              state: "locked",
              level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS
            }
          }
        }
      };
      ChatCardManager._configureProtectedDetails(message, rootLi, card);
      assert.equal(card.querySelector("[data-protected-card-name]").textContent, "血海魔刀");
      assert.equal(card.querySelector("[data-protected-wuxue-name]").textContent, "血刀心法");
      assert.equal(flavorEl.textContent, "施展了招式: 血海魔刀");
      assert.equal(card.querySelector(".roll-header .formula"), null);
      assert.equal(card.querySelector("details.xjzl-protected-details .card-description"), null);
    } finally {
      restore();
    }
  }

  // 3. GM 视角 - 无详情的 ALL 卡片仍应渲染作用域提示与解锁按钮，并可完整查看名称和加值
  {
    const restore = installGlobals({ isGM: true });
    try {
      const { rootLi, card } = buildSampleMoveMessageHtml({ withDetails: false });
      const message = {
        id: "msg-gm-nodesc",
        flags: {
          "xjzl-system": {
            moveType: "real",
            detailAccess: {
              state: "locked",
              level: HOSTILE_CHAT_HIDE_LEVELS.ALL,
              maskedName: "未知招式"
            }
          }
        }
      };
      ChatCardManager._configureProtectedDetails(message, rootLi, card);
      assert.equal(card.querySelector("[data-protected-card-name]").textContent, "血海魔刀");
      assert.equal(card.querySelector(".roll-header .formula").textContent, "1d20 + 8");
      const controls = card.querySelector(".xjzl-detail-unlock-controls");
      assert.ok(controls);
      assert.equal(controls.querySelector(".xjzl-protected-scope-hint").textContent, "当前对玩家隐藏：名称 / 加值明细");
      assert.ok(controls.querySelector('button[data-action="unlockDetails"]'));
    } finally {
      restore();
    }
  }

  // 4. 单一事实源联动解锁 + 尽力持久化子卡：主卡解锁不因部分子卡失败受阻，子卡在主卡删除后仍保持公开
  {
    const updates = [];
    const refreshedChatIds = [];
    const hookEvents = [];
    const childOk = {
      id: "child-defense-ok",
      flags: {
        "xjzl-system": {
          originMessageId: "parent-move-1",
          detailAccess: { state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS, followUp: true }
        }
      },
      async update(data) {
        updates.push({ id: this.id, data });
        this.flags["xjzl-system"].detailAccess.state = "unlocked";
      }
    };
    const childFail = {
      id: "child-defense-fail",
      flags: {
        "xjzl-system": {
          originMessageId: "parent-move-1",
          detailAccess: { state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS, followUp: true }
        }
      },
      async update() {
        throw new Error("simulated child update error");
      }
    };
    const parentMsg = {
      id: "parent-move-1",
      flags: {
        "xjzl-system": {
          detailAccess: { state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.ALL }
        }
      },
      async update(data) {
        updates.push({ id: this.id, data });
        this.flags["xjzl-system"].detailAccess.state = "unlocked";
      }
    };
    const messages = new Map([
      [parentMsg.id, parentMsg],
      [childOk.id, childOk],
      [childFail.id, childFail]
    ]);
    const restore = installGlobals({ isGM: true, messages });
    const prevWarn = console.warn;
    console.warn = () => {};
    globalThis.ui.chat.updateMessage = msg => refreshedChatIds.push(msg.id);
    globalThis.Hooks.callAll = (name, arg) => hookEvents.push({ name, arg });
    try {
      await ChatCardManager._onUnlockDetails(parentMsg);
      // 主卡与可持久化子卡均已解锁，且单条子卡失败不影响主卡或其他子卡
      assert.deepEqual(updates, [
        { id: "parent-move-1", data: { "flags.xjzl-system.detailAccess.state": "unlocked" } },
        { id: "child-defense-ok", data: { "flags.xjzl-system.detailAccess.state": "unlocked" } }
      ]);

      // updateChatMessage 钩子应刷新关联子卡 UI 并派发 HUD 刷新事件
      ChatCardManager.onUpdateChatMessage(parentMsg, {
        flags: { "xjzl-system": { detailAccess: { state: "unlocked" } } }
      });
      assert.deepEqual(refreshedChatIds, ["child-defense-ok", "child-defense-fail"]);
      assert.deepEqual(hookEvents, [
        { name: "xjzl.chatActionUpdated", arg: "child-defense-ok" },
        { name: "xjzl.chatActionUpdated", arg: "child-defense-fail" }
      ]);

      // 即使 childFail 未持久化成功，只要主卡存在，其生效状态仍为 unlocked
      globalThis.game.user = { id: "player-1", isGM: false };
      assert.equal(resolveEffectiveDetailAccess(childFail).state, "unlocked");

      // 锁定态看破请求卡：保留原始骰点 1d20(15)，仅移除 + 12 加值部分
      const lockedDefenseMsg = {
        id: "child-defense-locked",
        flags: {
          "xjzl-system": {
            detailAccess: { state: "locked", level: HOSTILE_CHAT_HIDE_LEVELS.DETAILS_AND_MODIFIERS, followUp: true }
          }
        }
      };
      const lockedBreakdownRow = el("div", {}, [
        el("span", { "data-protected-roll-breakdown": "" }, [], " + 12")
      ], "1d20(15)");
      const lockedDefenseCard = el("div", { class: "xjzl-chat-card request-card" }, [
        el("div", { class: "card-content-wrapper" }, [lockedBreakdownRow])
      ]);
      ChatCardManager._configureProtectedDetails(lockedDefenseMsg, lockedDefenseCard);
      assert.equal(lockedBreakdownRow.textContent, "1d20(15)");
      assert.equal(lockedDefenseCard.querySelector("[data-protected-roll-breakdown]"), null);

      // 删除主卡后，已持久化解锁的 childOk 依然保持 unlocked，看破请求卡完整显示 1d20(15) + 12
      messages.delete(parentMsg.id);
      assert.equal(resolveEffectiveDetailAccess(childOk).state, "unlocked");

      const unlockedBreakdownRow = el("div", {}, [
        el("span", { "data-protected-roll-breakdown": "" }, [], " + 12")
      ], "1d20(15)");
      const defenseCard = el("div", { class: "xjzl-chat-card request-card" }, [
        el("div", { class: "card-content-wrapper" }, [unlockedBreakdownRow])
      ]);
      ChatCardManager._configureProtectedDetails(childOk, defenseCard);
      assert.equal(unlockedBreakdownRow.textContent, "1d20(15) + 12");
    } finally {
      console.warn = prevWarn;
      restore();
    }
  }
});

test("野兽攻击衍生对抗/豁免卡名称与敌方加值遮蔽（含 title 属性与防守方 HUD 标题）", async () => {
  const ChatCardManager = await importChatManager();
  const attacker = { uuid: "Actor.boss", name: "血狼王", isOwner: false, hasPlayerOwner: false };
  const defender = {
    uuid: "Actor.player",
    name: "少侠",
    isOwner: true,
    hasPlayerOwner: true,
    ownership: { default: 0, "player-1": 3 }
  };
  const originMsg = {
    id: "creature-atk-1",
    visible: true,
    flags: {
      "xjzl-system": {
        isCreatureAttack: true,
        detailAccess: {
          state: "locked",
          level: HOSTILE_CHAT_HIDE_LEVELS.ALL,
          maskedName: "未知野兽攻击"
        }
      }
    }
  };
  const contestMsg = {
    id: "creature-contest-1",
    author: "gm-1",
    visible: true,
    content: '<div class="xjzl-chat-card request-card"><button data-action="rollContest" data-role="defender">抵抗</button></div>',
    flags: {
      "xjzl-system": {
        type: "contest-request",
        originMessageId: "creature-atk-1",
        attackerUuid: attacker.uuid,
        defenderUuid: defender.uuid,
        detailAccess: {
          state: "locked",
          level: HOSTILE_CHAT_HIDE_LEVELS.ALL,
          followUp: true,
          maskedName: "未知野兽攻击"
        },
        config: { label: "嗜血撕咬", attLabel: "体魄", defLabel: "身法", attBonus: 5, defBonus: 2 },
        state: {
          attRoll: { total: 18, formula: "1d20 + 5" },
          defRoll: { total: 16, formula: "1d20 + 2" },
          isCompleted: true
        }
      }
    }
  };
  const messages = new Map([[originMsg.id, originMsg], [contestMsg.id, contestMsg]]);
  const restore = installGlobals({ isGM: false, messages });
  globalThis.fromUuid = async uuid => (uuid === attacker.uuid ? attacker : uuid === defender.uuid ? defender : null);
  globalThis.fromUuidSync = () => null;

  try {
    // 1. DOM 遮蔽应替换 h3 文本并移除 title="{{label}}"，同时仅隐藏发起方加值与公式，保留双方总值及防守方加值与公式
    const h3 = el("h3", { title: "嗜血撕咬", "data-protected-card-name": "" }, [], "嗜血撕咬");
    const attBonus = el("span", { "data-protected-roll-breakdown": "" }, [], "(+5)");
    const attTotal = el("div", { class: "stat-value" }, [], "18");
    const attFormula = el("div", { "data-protected-roll-breakdown": "" }, [], "1d20 + 5");
    const defBonus = el("span", { class: "def-bonus" }, [], "(+2)");
    const defTotal = el("div", { class: "stat-value" }, [], "16");
    const defFormula = el("div", { class: "def-formula" }, [], "1d20 + 2");
    const contestCard = el("div", { class: "xjzl-chat-card request-card" }, [
      el("header", { class: "card-header" }, [h3]),
      el("div", { class: "card-content-wrapper" }, [
        el("div", { class: "card-stats" }, [
          el("div", { class: "stat-block" }, [el("div", { class: "stat-label" }, [attBonus], "体魄"), attTotal, attFormula]),
          el("div", { class: "stat-block" }, [el("div", { class: "stat-label" }, [defBonus], "身法"), defTotal, defFormula])
        ])
      ])
    ]);
    ChatCardManager._configureProtectedDetails(contestMsg, contestCard);
    assert.equal(h3.textContent, "未知野兽攻击");
    assert.equal(h3.attributes.title, undefined);
    assert.equal(contestCard.querySelector("[data-protected-roll-breakdown]"), null);
    assert.equal(attTotal.textContent, "18");
    assert.equal(contestCard.querySelector(".def-bonus").textContent, "(+2)");
    assert.equal(defTotal.textContent, "16");
    assert.equal(contestCard.querySelector(".def-formula").textContent, "1d20 + 2");

    // 2. 非 GM 防守方的 HUD 摘要标题应显示掩码名，不泄露 "嗜血撕咬"
    const playerSummary = await ChatCardManager.getSharedAction(contestMsg.id);
    assert.equal(playerSummary.title, "未知野兽攻击");

    // 3. GM 解锁主卡后，HUD 摘要标题恢复真实特性名
    originMsg.flags["xjzl-system"].detailAccess.state = "unlocked";
    const unlockedSummary = await ChatCardManager.getSharedAction(contestMsg.id);
    assert.equal(unlockedSummary.title, "嗜血撕咬");
  } finally {
    restore();
  }
});

test("视觉特效广播在 hideNameForPlayers 时仅对非 GM 玩家遮蔽招式与绝招名", async () => {
  const restore = installGlobals({ isGM: false });
  const prevApi = globalThis.game.xjzl;
  const scene = { id: "scene-hide-fx" };
  const caster = {
    renderable: true, visible: true, destroyed: false,
    document: { id: "c1", uuid: "Scene.scene-hide-fx.Token.c1", parent: scene }
  };
  const actor = {
    uuid: "Actor.enemy",
    type: "npc",
    isToken: false,
    getActiveTokens: () => [{ controlled: true, renderable: true, document: caster.document }]
  };
  caster.actor = actor;
  globalThis.canvas = { ready: true, scene, photosensitiveMode: false };
  globalThis.fromUuid = async uuid => (uuid === caster.document.uuid ? caster.document : null);
  caster.document.object = caster;

  const received = [];
  const api = createClientViewAdapterApi();
  api.registerProvider({
    version: 1,
    isActive: () => true,
    playActionEffect: payload => received.push({ type: "action", moveName: payload.moveName }),
    playUltimateEffect: payload => {
      received.push({ type: "ultimate", moveName: payload.moveName });
      return true;
    }
  });
  globalThis.game.xjzl = { api: { viewAdapter: api } };

  try {
    const sent = [];
    const socket = {
      executeForEveryone(name, payload) {
        sent.push({ name, payload });
        return Promise.resolve();
      }
    };

    queueActionEffect(actor, {
      kind: "attack",
      moveType: "real",
      moveName: "灭绝剑法",
      hideNameForPlayers: true
    }, socket);
    queueUltimateEffect(actor, { isUltimate: true, name: "天外飞仙" }, socket, { hideNameForPlayers: true });
    await Promise.resolve();

    assert.equal(sent.length, 2);
    assert.equal(sent[0].payload.hideNameForPlayers, true);
    assert.equal(sent[1].payload.hideNameForPlayers, true);

    // 玩家端渲染应接收掩码名称
    await renderActionEffect(sent[0].payload);
    renderUltimateEffect(sent[1].payload);
    await new Promise(resolveDelay => setTimeout(resolveDelay, 20));
    assert.deepEqual(received, [
      { type: "action", moveName: "未知招式" },
      { type: "ultimate", moveName: "未知绝招" }
    ]);

    // GM 端渲染应保留真实名称
    globalThis.game.user = { id: "gm-1", isGM: true };
    received.length = 0;
    await renderActionEffect({ ...sent[0].payload, eventId: "evt-gm-1" });
    renderUltimateEffect({ ...sent[1].payload, eventId: "evt-gm-2" });
    await new Promise(resolveDelay => setTimeout(resolveDelay, 20));
    assert.deepEqual(received, [
      { type: "action", moveName: "灭绝剑法" },
      { type: "ultimate", moveName: "天外飞仙" }
    ]);
  } finally {
    stopAllUltimateEffects();
    globalThis.game.xjzl = prevApi;
    restore();
  }
});
