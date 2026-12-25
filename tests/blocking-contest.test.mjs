/**
 * 阻塞式双端对抗（Macros.runContest）与跨角色检定配置中继回归测试：
 * 覆盖 check 阶段跨角色定力中继鉴权、多目标共用发起骰、防守方取消回退、
 * 野兽目标跳过、同步禁用入口、发起者中途删除中止、以及 ignoreDodge / actionType 接入。
 *
 * 运行：node --experimental-vm-modules --test tests/blocking-contest.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { SourceTextModule, SyntheticModule } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));

const getProperty = (object, path) => {
  if (!object || !path) return undefined;
  if (path in object) return object[path];
  return path.split(".").reduce((value, key) => value?.[key], object);
};

const setProperty = (object, path, value) => {
  const keys = path.split(".");
  let parent = object;
  for (const key of keys.slice(0, -1)) parent = parent[key] ??= {};
  parent[keys.at(-1)] = value;
};

/* -------------------------------------------- */
/*  Foundry 全局 mock                            */
/* -------------------------------------------- */

const hookHandlers = new Map();
globalThis.Hooks = {
  on(name, fn) {
    if (!hookHandlers.has(name)) hookHandlers.set(name, []);
    hookHandlers.get(name).push(fn);
  },
  call() {
    return true;
  },
  callAll(name, ...args) {
    for (const fn of hookHandlers.get(name) ?? []) fn(...args);
  }
};

globalThis.CONST = {
  DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 },
  TOKEN_DISPOSITIONS: { HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1, SECRET: -2 }
};

let serverTime = 1_700_000_000_000;
const registry = new Map();
const chatMessages = [];
const notices = [];
const rollCalls = [];
const closeCommands = [];

globalThis.foundry = {
  data: { fields: {} },
  abstract: { Document: class MockDocument {} },
  utils: {
    randomID: (() => {
      let seq = 0;
      return () => `id${++seq}`;
    })(),
    getProperty,
    setProperty,
    deepClone: value => structuredClone(value),
    isEmpty: value => !value || Object.keys(value).length === 0,
    isPlainObject: value => Boolean(value) && typeof value === "object" && !Array.isArray(value)
  },
  applications: {
    handlebars: {
      renderTemplate: async (path, data) => `<div data-template="${path}" data-label="${data?.label ?? ""}" data-default-bonus="${data?.defaultBonus ?? 0}"></div>`
    },
    api: {}
  },
  documents: {
    BaseActiveEffect: class {}
  }
};

globalThis.fromUuid = async uuid => registry.get(uuid) ?? null;

globalThis.CONFIG = {
  XJZL: {
    attributes: { dingli: "XJZL.Stats.Dingli" },
    skills: { yanzou: "XJZL.Skills.Yanzou" },
    arts: {},
    weaponTypes: {}
  }
};

globalThis.ChatMessage = {
  getSpeaker: ({ actor }) => ({ actor: actor?.name ?? null }),
  applyMode: (chatData, mode) => {
    chatData._messageMode = mode;
  },
  create: async data => {
    const msg = { id: `msg-${chatMessages.length + 1}`, ...data };
    chatMessages.push(msg);
    return msg;
  }
};

globalThis.ui = {
  notifications: {
    info: msg => notices.push(msg),
    warn: msg => notices.push(msg),
    error: msg => notices.push(msg)
  }
};

globalThis.document = { getElementById: () => null };

let nextRollDie = 10;
globalThis.Roll = class MockRoll {
  static fromData(data) {
    return data;
  }
  constructor(formula, data = {}) {
    this.formula = formula;
    this.data = data;
    this.die = typeof nextRollDie === "function" ? nextRollDie(formula, data) : nextRollDie;
    rollCalls.push(this);
  }
  async evaluate() {
    this.total = this.die + (this.data?.val ?? 0) + (this.data?.extra ?? 0) + (this.data?.bonus ?? 0);
    return this;
  }
  get dice() {
    return [{ results: [{ result: this.die }] }];
  }
  async getTooltip() {
    return `<div class="dice-tooltip">${this.formula}=${this.total}</div>`;
  }
  async toMessage() {
    return {};
  }
};

globalThis.Actor = class MockActorRoot {
  async update(changes) {
    for (const [key, value] of Object.entries(changes)) {
      setProperty(this, key, value);
      setProperty(this._source, key, value);
    }
    return { ...changes };
  }
};
globalThis.Item = class MockItem {};
globalThis.ActiveEffect = class MockActiveEffect {};

let dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
let dialogWaitCount = 0;
let remoteDialogScripted = [];

foundry.applications.api.DialogV2 = class MockDialogV2 {
  static async wait(config) {
    dialogWaitCount += 1;
    return await dialogWaitImpl(config);
  }
  constructor(config) {
    this.config = config;
    this.element = { querySelector: () => null };
    this._closeHandlers = [];
    this.closed = false;
  }
  addEventListener(name, handler) {
    if (name === "close") this._closeHandlers.push(handler);
  }
  async render() {
    void (async () => {
      const res = remoteDialogScripted.shift();
      if (res == null) {
        await this.close();
        return;
      }
      const btn = this.config.buttons.find(b => b.action === res.action);
      const elements = {};
      for (const [k, v] of Object.entries(res.values ?? {})) elements[k] = { value: String(v) };
      const out = await btn.callback(null, { form: { elements } });
      this.config.submit?.(out, this);
      await this.close();
    })();
    return this;
  }
  async close() {
    if (this.closed) return this;
    this.closed = true;
    const handlers = this._closeHandlers;
    this._closeHandlers = [];
    for (const h of handlers) h({});
    return this;
  }
};

let hostileHideLevel = "none";
let coreMessageMode = "public";
globalThis.game = {
  user: null,
  users: [],
  combats: new Map(),
  scenes: new Map(),
  settings: {
    settings: new Map([["xjzl-system.hostileChatHideLevel", {}]]),
    get: (scope, key) => {
      if (scope === "core" && key === "messageMode") return coreMessageMode;
      if (key === "hostileChatHideLevel") return hostileHideLevel;
      return undefined;
    }
  },
  time: {
    get serverTime() {
      return serverTime;
    }
  },
  i18n: {
    localize: key => ({
      "XJZL.Stats.Dingli": "定力",
      "XJZL.Skills.Yanzou": "演奏",
      "XJZL.ScriptInteraction.TestConfig.Roll": "投掷",
      "XJZL.ScriptInteraction.TestConfig.Bonus": "加值",
      "XJZL.ScriptInteraction.TestConfig.Level": "层级"
    }[key] ?? key),
    format: (key, values) => `${key}:${JSON.stringify(values ?? {})}`
  }
};

function makeUser(id, name, { isGM = false, active = true, character = null } = {}) {
  const user = {
    id,
    name,
    isGM,
    active,
    character,
    queryCalls: [],
    queryHandler: null,
    async query(queryName, data, options) {
      user.queryCalls.push({ queryName, data, options });
      if (user.queryHandler) return await user.queryHandler(data, options);
      throw new Error(`未配置 queryHandler: ${id}`);
    }
  };
  return user;
}

function setClient(activeUser, users, activeGMId = "gm1") {
  game.user = activeUser;
  const list = [...users];
  list.get = id => list.find(u => u.id === id) ?? null;
  list.activeGM = list.find(u => u.id === activeGMId) ?? null;
  game.users = list;
}

/* -------------------------------------------- */
/*  模块加载（真实 macros + actor + interaction）   */
/* -------------------------------------------- */

const stubs = new Map([
  ["module/socket.mjs", {
    xjzlSocket: {
      executeAsUser: async (...args) => { closeCommands.push(args); },
      executeAsGM: async () => {}
    },
    isContestOutcomeRunning: () => false,
    registerChatResolutionActivityChecker: () => {},
    registerContestOutcomeCardRefresher: () => {},
    registerContestOutcomeExecutor: () => {}
  }],
  ["module/managers/active-effect-manager.mjs", { ActiveEffectManager: {} }],
  ["module/managers/combat-fx-manager.mjs", { queueHitEffect: () => {} }],
  ["module/managers/action-fx-manager.mjs", { queueActionEffect: () => {} }],
  ["module/managers/ultimate-fx-manager.mjs", { queueUltimateEffect: () => {} }],
  ["module/documents/active-effect.mjs", { XJZLActiveEffect: class {} }],
  ["module/region/xjzl-aura-manager.mjs", { AuraManager: {} }],
  ["module/applications/action-tracker.mjs", { ActionTracker: { consumeAction: () => {} } }],
  ["module/managers/target-manager.mjs", {
    TargetManager: {
      resolveActionTargets: async ({ options }) => ({
        targets: options?.targets ?? [],
        resolved: Array.isArray(options?.targets)
      }),
      syncTargets: async () => {}
    },
    getTargetSelectionMode: () => "manual"
  }],
  ["module/data/actor/container.mjs", { DEFAULT_CONTAINER_IMAGES: {} }]
].map(([p, ex]) => [resolve(root, p), ex]));

stubs.set(resolve(root, "module/socket-client.mjs"), { xjzlSocket: stubs.get(resolve(root, "module/socket.mjs")).xjzlSocket });

const moduleCache = new Map();
function loadModule(path) {
  if (moduleCache.has(path)) return moduleCache.get(path);
  const stubExports = stubs.get(path);
  const mod = stubExports
    ? new SyntheticModule(Object.keys(stubExports), function () {
      for (const [k, v] of Object.entries(stubExports)) this.setExport(k, v);
    }, { identifier: path })
    : new SourceTextModule(readFileSync(path, "utf8"), { identifier: path });
  moduleCache.set(path, mod);
  return mod;
}
async function importModule(relPath) {
  const mod = loadModule(resolve(root, relPath));
  if (mod.status === "unlinked") {
    await mod.link((specifier, parent) => loadModule(resolve(dirname(parent.identifier), specifier)));
  }
  await mod.evaluate();
  return mod.namespace;
}

const policy = await importModule("module/utils/script-interaction-policy.mjs");
const manager = await importModule("module/managers/script-interaction-manager.mjs");
const { XJZLMacros } = await importModule("module/utils/macros.mjs");
const { XJZLActor } = await importModule("module/documents/actor.mjs");
const { XJZLItem } = await importModule("module/documents/item.mjs");
const { ChatCardManager } = await importModule("module/managers/chat-manager.mjs");
const { SCRIPT_TRIGGERS } = await importModule("module/data/common.mjs");
const { enterSyncScriptContext } = await importModule("module/utils/sync-script-guard.mjs");

const {
  SCRIPT_INTERACTION_STATUS,
  XJZLScriptInteractionForbiddenError,
  XJZLScriptAbortError
} = policy;
const {
  ScriptInteractionManager,
  initScriptInteraction
} = manager;

initScriptInteraction();

function createHost({ uuid, name, type = "character", ownership = {}, dingliTotal = 40, checkMod = 0, dodgeTotal = 10, morale = 0, scripts = [] }) {
  const actor = Object.assign(new XJZLActor(), {
    uuid,
    name,
    type,
    isOwner: true,
    ownership,
    system: type === "creature"
      ? {
          combat: { dodge: { total: 12 }, dodgeTotal },
          stats: {
            liliang: { value: 0, mod: 0, total: 0, assigned: 0 },
            dingli: { value: 0, mod: 0, total: 0, assigned: 0 }
          },
          skills: {
            yanzou: { base: 0, mod: 0, total: 0 },
            dingli: { base: 0, mod: 0, total: 0 }
          },
          arts: {}
        }
      : {
          stats: { dingli: { total: dingliTotal, checkMod } },
          skills: { yanzou: { total: 10, checkMod: 0 } },
          arts: {},
          resources: {
            hp: { value: 100, max: 100 },
            mp: { value: 100, max: 100 },
            rage: { value: 0, max: 100 },
            morale: { value: morale, max: 100 }
          },
          combat: {
            weaponRanks: {},
            hitWaigongTotal: 0,
            hitNeigongTotal: 0,
            dodgeTotal,
            costs: { mp: { total: 0 }, rage: { total: 0 }, hp: { total: 0 } }
          }
        },
    _source: { system: {} },
    xjzlStatuses: {},
    effects: [],
    itemTypes: { wuxue: [], neigong: [], armor: [], weapon: [], qizhen: [], trait: [] },
    collectScripts: () => scripts,
    _proxifySandbox: () => () => {}
  });
  registry.set(uuid, actor);
  return actor;
}

const playerA = makeUser("pA", "玩家A");
const playerB = makeUser("pB", "玩家B");
const playerC = makeUser("pC", "玩家C");
const gmUser = makeUser("gm1", "GM", { isGM: true });

/* -------------------------------------------- */
/*  1. 跨角色检定配置中继与安全鉴权                 */
/* -------------------------------------------- */

test("跨角色检定配置中继：check 阶段正确路由至目标玩家与 GM，且标题含目标名与来源", async () => {
  const attacker = createHost({ uuid: "Actor.att", name: "魔尊", ownership: { pA: 3 } });
  const defenderB = createHost({ uuid: "Actor.defB", name: "正道少侠", ownership: { pB: 3 }, dingliTotal: 35 });
  const npc = createHost({ uuid: "Actor.npc", name: "护法NPC", ownership: {}, dingliTotal: 30 });
  const sourceItem = Object.assign(new Item(), { uuid: "Item.tmc", name: "《天魔策-总纲》" });
  registry.set(sourceItem.uuid, sourceItem);

  // 场景 A：玩家 A 出招，向玩家 B 控制的 defenderB 中继
  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  playerB.queryCalls.length = 0;
  playerB.queryHandler = async payload => {
    // 模拟在玩家 B 客户端运行真实的 handleInteractionQuery
    setClient(playerB, [playerA, playerB, gmUser], "gm1");
    remoteDialogScripted.push({ action: "roll", values: { bonus: 2, level: 1 } });
    try {
      return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
    } finally {
      setClient(playerA, [playerA, playerB, gmUser], "gm1");
    }
  };

  nextRollDie = 12;
  const rollB = await defenderB.rollAttributeTest("dingli", {
    promptTarget: "controller",
    interactionTrigger: "check",
    interactionSource: sourceItem,
    interactionRequester: attacker,
    interactionLabel: "天魔策 - 定力对抗",
    chatMessage: false
  });
  assert.equal(playerB.queryCalls.length, 1);
  const sentPayload = playerB.queryCalls[0].data;
  assert.equal(sentPayload.requesterActorUuid, attacker.uuid);
  assert.equal(sentPayload.spec.title, "正道少侠 · 定力 检定配置（天魔策 - 定力对抗）");
  assert.equal(rollB.total, 12 + 3 + 2);
  assert.equal(rollB.formula, "2d20kh + @val + @bonus");

  // 场景 B：玩家 A 向无玩家 OWNER 的 NPC 中继，路由至活动 GM
  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  gmUser.queryCalls.length = 0;
  gmUser.queryHandler = async payload => {
    setClient(gmUser, [playerA, playerB, gmUser], "gm1");
    remoteDialogScripted.push({ action: "roll", values: { bonus: -1, level: 0 } });
    try {
      return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
    } finally {
      setClient(playerA, [playerA, playerB, gmUser], "gm1");
    }
  };
  nextRollDie = 10;
  const rollNpc = await npc.rollAttributeTest("dingli", {
    promptTarget: "controller",
    interactionTrigger: "check",
    interactionSource: sourceItem,
    interactionRequester: attacker,
    interactionLabel: "天魔策 - 定力对抗",
    chatMessage: false
  });
  assert.equal(gmUser.queryCalls.length, 1);
  assert.equal(rollNpc.total, 10 + 3 - 1);
});

test("跨角色中继安全边界：拒绝冒充发起者、普通表单携带 requesterActorUuid、非控制者接收", async () => {
  const attacker = createHost({ uuid: "Actor.att2", name: "魔尊", ownership: { pA: 3 } });
  const defenderB = createHost({ uuid: "Actor.defB2", name: "正道少侠", ownership: { pB: 3 } });

  const basePayload = {
    version: 1,
    requestId: "req-sec-1",
    actorUuid: defenderB.uuid,
    actorName: defenderB.name,
    recipientUserId: "pB",
    requesterUserId: "pC",
    requesterActorUuid: attacker.uuid,
    trigger: "check",
    formType: "attributeTestConfig",
    spec: {
      title: "正道少侠 · 定力 检定配置",
      buttons: [{ action: "roll", label: "投掷", default: true }],
      fields: [
        { name: "bonus", label: "加值", type: "integer", value: 0, min: -9999, max: 9999 },
        { name: "level", label: "层级", type: "integer", value: 0, min: -99, max: 99 }
      ],
      check: { label: "定力", baseVal: 3, sysBonus: 0, sysLevel: 0, defaultBonus: 0, defaultLevel: 0 }
    },
    expiresAt: serverTime + 30000
  };

  // 1. 玩家 C 不拥有 attacker，冒充发起者
  setClient(playerB, [playerA, playerB, playerC, gmUser], "gm1");
  const forgedSender = await ScriptInteractionManager.handleInteractionQuery(basePayload, { user: playerC });
  assert.equal(forgedSender.status, SCRIPT_INTERACTION_STATUS.UNAVAILABLE);
  assert.equal(forgedSender.reason, "sender-forbidden");

  // 2. 普通 form 不允许携带 requesterActorUuid
  const formRes = await ScriptInteractionManager.handleInteractionQuery({
    ...basePayload,
    requestId: "req-sec-2",
    requesterUserId: "pA",
    formType: "form",
    spec: {
      title: "普通问询",
      buttons: [{ action: "ok", label: "确定", default: true }],
      fields: []
    }
  }, { user: playerA });
  assert.equal(formRes.status, SCRIPT_INTERACTION_STATUS.ERROR);
  assert.equal(formRes.reason, "requester-not-allowed");

  // 3. 接收端当前用户不是目标控制者（pC 冒充 pB）
  setClient(playerC, [playerA, playerB, playerC, gmUser], "gm1");
  const wrongRecipient = await ScriptInteractionManager.handleInteractionQuery({
    ...basePayload,
    requestId: "req-sec-3",
    recipientUserId: "pC",
    requesterUserId: "pA"
  }, { user: playerA });
  assert.equal(wrongRecipient.status, SCRIPT_INTERACTION_STATUS.UNAVAILABLE);
  assert.equal(wrongRecipient.reason, "recipient-forbidden");
});

test("跨角色中继：等待期间发起者被删除时原端中止并通知关闭远端窗口", async () => {
  const attacker = createHost({ uuid: "Actor.attDel", name: "将删魔尊", ownership: { pA: 3 } });
  const defenderB = createHost({ uuid: "Actor.defDel", name: "守方", ownership: { pB: 3 } });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  closeCommands.length = 0;

  let releaseRemote;
  playerB.queryHandler = () => new Promise(resolve => { releaseRemote = resolve; });

  const pending = defenderB.rollAttributeTest("dingli", {
    promptTarget: "controller",
    interactionTrigger: "check",
    interactionRequester: attacker,
    interactionLabel: "删除测试",
    chatMessage: false
  });

  await new Promise(r => setTimeout(r, 10));
  registry.delete(attacker.uuid);
  Hooks.callAll("deleteActor", attacker);

  await assert.rejects(pending, err => err instanceof XJZLScriptAbortError && err.abortReason === "requester-deleted");
  assert.ok(closeCommands.some(args => args[1] === "pB"), "已通知接收端关闭残留窗口");
  releaseRemote?.({ status: "cancelled" });
});

/* -------------------------------------------- */
/*  2. Macros.runContest 核心行为与边界           */
/* -------------------------------------------- */

test("Macros.runContest：同步禁用入口校验、平局判胜、战报卡、野兽跳过与取消回退", async () => {
  const attacker = createHost({ uuid: "Actor.mcAtt", name: "攻方", ownership: { pA: 3 }, dingliTotal: 40 });
  const defender = createHost({ uuid: "Actor.mcDef", name: "守方", ownership: { pB: 3 }, dingliTotal: 40 });
  const beast = createHost({ uuid: "Actor.mcBeast", name: "野猪", type: "creature", ownership: {} });

  // 1. 同步禁止与未知 trigger 立即同步抛错（先于弹窗）
  dialogWaitCount = 0;
  assert.throws(
    () => XJZLMacros.runContest({ attacker, defender, type: "dingli", trigger: "passive" }),
    err => err instanceof XJZLScriptInteractionForbiddenError
  );
  assert.throws(
    () => XJZLMacros.runContest({ attacker, defender, type: "dingli", trigger: "calc", skipDefenderDialog: true }),
    err => err instanceof XJZLScriptInteractionForbiddenError
  );
  const exitSync = enterSyncScriptContext({ actorName: attacker.name, trigger: "calc", label: "同步测试" });
  try {
    assert.throws(
      () => XJZLMacros.runContest({ attacker, defender, type: "dingli", skipDefenderDialog: true }),
      err => err instanceof XJZLScriptInteractionForbiddenError
    );
  } finally {
    exitSync();
  }
  assert.throws(
    () => XJZLMacros.runContest({ attacker, defender, type: "dingli", trigger: "bad_trigger" }),
    /未知触发器/
  );
  assert.equal(dialogWaitCount, 0);

  // 2. 野兽目标即便带零值 duck-typing stats/skills 仍跳过（覆盖属性与技能两条分支）；null 属性字段也跳过
  const beastRes = await XJZLMacros.runContest({
    attacker, defender: beast, type: "dingli", trigger: "check"
  });
  assert.equal(beastRes.status, "skipped");
  assert.equal(beastRes.reason, "unsupported-actor");

  const beastSkillRes = await XJZLMacros.runContest({
    attacker, defender: beast, type: "yanzou", trigger: "check"
  });
  assert.equal(beastSkillRes.status, "skipped");
  assert.equal(beastSkillRes.reason, "unsupported-actor");

  const nullStatDef = createHost({ uuid: "Actor.mcNullStat", name: "空定力", ownership: { pB: 3 } });
  nullStatDef.system.skills.dingli = null;
  nullStatDef.system.stats.dingli = null;
  const nullStatRes = await XJZLMacros.runContest({
    attacker, defender: nullStatDef, type: "dingli", trigger: "check"
  });
  assert.equal(nullStatRes.status, "skipped");
  assert.equal(nullStatRes.reason, "unsupported-actor");

  // 3. 正常双端对抗 + 平局判发起者胜 + 发送汇总战报卡
  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  chatMessages.length = 0;
  dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
  playerB.queryHandler = async payload => {
    setClient(playerB, [playerA, playerB, gmUser], "gm1");
    remoteDialogScripted.push({ action: "roll", values: { bonus: 0, level: 0 } });
    try {
      return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
    } finally {
      setClient(playerA, [playerA, playerB, gmUser], "gm1");
    }
  };
  nextRollDie = 10; // 双方同为 10 + 4 = 14
  const tieRes = await XJZLMacros.runContest({
    attacker,
    defender,
    type: "dingli",
    trigger: "check",
    label: "天魔策 - 定力对抗",
    winText: "目标精神陷入混沌！",
    loseText: "目标守住心神。"
  });
  assert.equal(tieRes.status, "completed");
  assert.equal(tieRes.winner, "attacker");
  assert.equal(tieRes.defenderFallback, false);
  assert.equal(chatMessages.length, 1);
  assert.match(chatMessages[0].content, /目标精神陷入混沌！/);

  // 4. 防守方取消：defenderFallbackOnCancel=true 回退默认直投；false 返回 cancelled
  playerB.queryHandler = async payload => ({ requestId: payload.requestId, status: "cancelled" });
  let callIndex = 0;
  nextRollDie = () => (++callIndex === 1 ? 8 : 15); // 攻方 12，守方回退直投 19
  const fallbackRes = await XJZLMacros.runContest({
    attacker, defender, type: "dingli", trigger: "check", label: "取消回退"
  });
  assert.equal(fallbackRes.status, "completed");
  assert.equal(fallbackRes.defenderFallback, true);
  assert.equal(fallbackRes.winner, "defender");
  assert.match(fallbackRes.message.content, /已按默认面板自动投掷/);

  const cancelRes = await XJZLMacros.runContest({
    attacker,
    defender,
    type: "dingli",
    trigger: "check",
    defenderFallbackOnCancel: false
  });
  assert.equal(cancelRes.status, "cancelled");
  assert.equal(cancelRes.reason, "defender-cancelled");

  // 5. 绑定战斗结束（combat-ended）取消时，即使开启默认回退也不得再投骰判胜
  const combat = { id: "combat-end-1", uuid: "Combat.combat-end-1", started: true, round: 1 };
  game.combats.set(combat.id, combat);
  let releaseCombatRemote;
  playerB.queryHandler = () => new Promise(resolve => { releaseCombatRemote = resolve; });
  const combatPending = XJZLMacros.runContest({
    attacker,
    defender,
    type: "dingli",
    trigger: "check",
    combat,
    defenderFallbackOnCancel: true
  });
  await new Promise(r => setTimeout(r, 10));
  game.combats.delete(combat.id);
  Hooks.callAll("deleteCombat", combat);
  const combatCancelled = await combatPending;
  assert.equal(combatCancelled.status, "cancelled");
  assert.equal(combatCancelled.reason, "combat-ended");
  assert.equal(combatCancelled.defenderFallback, false);
  releaseCombatRemote?.({ status: "cancelled" });

  // 6. 敌对阵营隐藏聊天卡详情：复用 detailAccess，隐藏标题名称与骰子公式详情
  hostileHideLevel = "all";
  const hostileAtt = createHost({ uuid: "Actor.hostileAtt", name: "魔教长老", ownership: { pA: 3 }, dingliTotal: 40 });
  hostileAtt.prototypeToken = { disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE };
  playerB.queryHandler = async payload => {
    setClient(playerB, [playerA, playerB, gmUser], "gm1");
    remoteDialogScripted.push({ action: "roll", values: { bonus: 0, level: 0 } });
    try {
      return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
    } finally {
      setClient(playerA, [playerA, playerB, gmUser], "gm1");
    }
  };
  chatMessages.length = 0;
  nextRollDie = 10;
  const hostileRes = await XJZLMacros.runContest({
    attacker: hostileAtt,
    defender,
    type: "dingli",
    trigger: "check",
    label: "天魔策 - 定力对抗"
  });
  assert.equal(hostileRes.status, "completed");
  assert.deepEqual(hostileRes.message.flags?.["xjzl-system"]?.detailAccess, {
    state: "locked",
    level: "all",
    maskedName: "属性对抗"
  });
  assert.match(hostileRes.message.content, /class="card-content-wrapper"/);
  assert.match(hostileRes.message.content, /data-protected-card-name/);
  const [publicResult, protectedDetails] = hostileRes.message.content.split("<details data-protected-roll-breakdown");
  assert.ok(protectedDetails);
  assert.equal((publicResult.match(/<b>14<\/b>（骰面 10）/g) ?? []).length, 2);
  assert.match(protectedDetails, /class="dice-tooltip"/);
  hostileHideLevel = "none";
});

test("check 阶段多目标 Macros.runContest 自动共用发起方骰果与取消状态", async () => {
  const results = [];
  const checkScript = `
    const res = await Macros.runContest({
      attacker: actor,
      defender: args.target,
      type: "dingli",
      trigger,
      label: "群体定力对抗"
    });
    results.push({ target: args.target.name, status: res.status, winner: res.winner, total: res.attRoll?.total ?? null });
    if (res.status === "completed" && res.winner === "attacker") {
      args.flags.ignoreDodge = true;
    }
  `;

  // 用 Function 包装避免改动真实沙盒编译，但经由真实 XJZLActor.runScripts 执行路径验证 Proxy 透传
  const attacker = createHost({
    uuid: "Actor.aoeAtt",
    name: "群体攻方",
    ownership: { pA: 3 },
    dingliTotal: 50,
    scripts: [{ label: "天魔策", trigger: "check", script: checkScript, active: true }]
  });
  const target1 = createHost({ uuid: "Actor.t1", name: "敌人1", ownership: { pB: 3 }, dingliTotal: 20 });
  const target2 = createHost({ uuid: "Actor.t2", name: "敌人2", ownership: { pB: 3 }, dingliTotal: 60 });

  // 注入 results 便于脚本记录断言结果
  const origCreateSandbox = attacker._createScriptSandbox.bind(attacker);
  attacker._createScriptSandbox = (trigger, context) => ({
    ...origCreateSandbox(trigger, context),
    results
  });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  dialogWaitCount = 0;
  dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
  playerB.queryHandler = async payload => {
    setClient(playerB, [playerA, playerB, gmUser], "gm1");
    remoteDialogScripted.push({ action: "roll", values: { bonus: 0, level: 0 } });
    try {
      return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
    } finally {
      setClient(playerA, [playerA, playerB, gmUser], "gm1");
    }
  };

  nextRollDie = 10; // 攻方 15，目标1=12（胜），目标2=16（负）
  const sharedCache = new Map();
  for (const t of [target1, target2]) {
    const ctx = {
      target: t,
      attacker,
      actionType: "attack",
      flags: { ignoreDodge: false }
    };
    Object.defineProperty(ctx, "_contestRollCache", { value: sharedCache, enumerable: false });
    await attacker.runScripts(SCRIPT_TRIGGERS.CHECK, ctx);
    results.at(-1).ignoreDodge = ctx.flags.ignoreDodge;
  }

  assert.equal(dialogWaitCount, 1, "同批次多目标只弹一次发起方检定窗口");
  assert.deepEqual(results, [
    { target: "敌人1", status: "completed", winner: "attacker", total: 15, ignoreDodge: true },
    { target: "敌人2", status: "completed", winner: "defender", total: 15, ignoreDodge: false }
  ]);

  // 发起方取消一次后，后续目标不重复弹窗，直接按 attacker-cancelled 返回
  results.length = 0;
  dialogWaitCount = 0;
  dialogWaitImpl = async () => null;
  const cancelCache = new Map();
  for (const t of [target1, target2]) {
    const ctx = { target: t, attacker, actionType: "attack", flags: { ignoreDodge: false } };
    Object.defineProperty(ctx, "_contestRollCache", { value: cancelCache, enumerable: false });
    await attacker.runScripts(SCRIPT_TRIGGERS.CHECK, ctx);
  }
  assert.equal(dialogWaitCount, 1, "发起方取消后第二个目标不再重复弹窗");
  assert.equal(results[0].status, "cancelled");
  assert.equal(results[1].status, "cancelled");

  // 缓存键区分 skipAttackerDialog：先 true 后 false，第二次必须开窗而不是复用前次直投
  dialogWaitCount = 0;
  dialogWaitImpl = async () => ({ bonus: 3, level: 0 });
  const skipCache = new Map();
  nextRollDie = 10;
  const firstAuto = await XJZLMacros.runContest({
    attacker, defender: target1, type: "dingli", trigger: "check", skipAttackerDialog: true, skipDefenderDialog: true, chatMessage: false
  }, skipCache);
  const secondPrompted = await XJZLMacros.runContest({
    attacker, defender: target1, type: "dingli", trigger: "check", skipAttackerDialog: false, skipDefenderDialog: true, chatMessage: false
  }, skipCache);
  assert.equal(dialogWaitCount, 1, "skipAttackerDialog 不同时不得复用前次自动骰果");
  assert.equal(firstAuto.attRoll.total, 15);
  assert.equal(secondPrompted.attRoll.total, 18);

  // 缓存键区分效果来源与脚本条目：同参数同默认标题下，取消来源 A 不得连带取消来源 B
  dialogWaitCount = 0;
  let callSrc = 0;
  dialogWaitImpl = async () => (++callSrc === 1 ? null : { bonus: 0, level: 0 });
  const sourceCache = new Map();
  nextRollDie = 10;
  const cancelledSrcA = await XJZLMacros.runContest({
    attacker,
    defender: target1,
    type: "dingli",
    trigger: "check",
    source: { uuid: "Item.srcA" },
    skipDefenderDialog: true,
    chatMessage: false
  }, sourceCache);
  const completedSrcB = await XJZLMacros.runContest({
    attacker,
    defender: target1,
    type: "dingli",
    trigger: "check",
    source: { uuid: "Item.srcB" },
    skipDefenderDialog: true,
    chatMessage: false
  }, sourceCache);
  assert.equal(dialogWaitCount, 2, "不同来源不得共用取消状态或发起骰");
  assert.equal(cancelledSrcA.status, "cancelled");
  assert.equal(completedSrcB.status, "completed");

  // 同一物品/来源上的两条同名 check 脚本条目同样各自独立，同时各自跨多目标共用自身发起骰
  const sameSourceItem = Object.assign(new Item(), { uuid: "Item.sameSrc" });
  const dualOut = [];
  const dualAttacker = createHost({
    uuid: "Actor.dualEntryAtt",
    name: "双效果攻方",
    ownership: { pA: 3 },
    dingliTotal: 50,
    scripts: [
      {
        label: "同名效果",
        source: sameSourceItem,
        trigger: "check",
        active: true,
        script: "dualOut.push((await Macros.runContest({ attacker: actor, defender: args.target, type: 'dingli', trigger, skipDefenderDialog: true, chatMessage: false })).status);"
      },
      {
        label: "同名效果",
        source: sameSourceItem,
        trigger: "check",
        active: true,
        script: "dualOut.push((await Macros.runContest({ attacker: actor, defender: args.target, type: 'dingli', trigger, skipDefenderDialog: true, chatMessage: false })).status);"
      }
    ]
  });
  const origDualSandbox = dualAttacker._createScriptSandbox.bind(dualAttacker);
  dualAttacker._createScriptSandbox = (trigger, context) => ({
    ...origDualSandbox(trigger, context),
    dualOut
  });
  dialogWaitCount = 0;
  callSrc = 0;
  dialogWaitImpl = async () => (++callSrc === 1 ? null : { bonus: 0, level: 0 });
  const dualSharedCache = new Map();
  for (const t of [target1, target2]) {
    const dualCtx = { target: t, attacker: dualAttacker, actionType: "attack", flags: {} };
    Object.defineProperty(dualCtx, "_contestRollCache", { value: dualSharedCache, enumerable: false });
    await dualAttacker.runScripts(SCRIPT_TRIGGERS.CHECK, dualCtx);
  }
  assert.equal(dialogWaitCount, 2, "同源同名两条脚本应各自独立弹窗 1 次并跨多目标复用自身结果");
  assert.deepEqual(dualOut, ["cancelled", "completed", "cancelled", "completed"]);
});

test("runContest 中途删除防守方或来源时中止归属攻击方，并阻断余下 check 脚本", async () => {
  let secondScriptRan = false;
  const attacker = createHost({
    uuid: "Actor.abortAtt",
    name: "攻击宿主",
    ownership: { pA: 3 },
    dingliTotal: 40,
    scripts: [
      {
        label: "天魔策对抗",
        trigger: "check",
        script: "await Macros.runContest({ attacker: actor, defender: args.target, type: 'dingli', trigger, source: thisItem });",
        active: true
      },
      {
        label: "后续check脚本",
        trigger: "check",
        script: "markSecondRan();",
        active: true
      }
    ]
  });
  const defender = createHost({ uuid: "Actor.abortDef", name: "被删守方", ownership: { pB: 3 }, dingliTotal: 40 });
  const sourceItem = Object.assign(new Item(), { uuid: "Item.abortSrc", name: "来源内功" });
  registry.set(sourceItem.uuid, sourceItem);

  const origCreateSandbox = attacker._createScriptSandbox.bind(attacker);
  attacker._createScriptSandbox = (trigger, context) => ({
    ...origCreateSandbox(trigger, context),
    markSecondRan: () => { secondScriptRan = true; }
  });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
  let releaseRemote;
  playerB.queryHandler = () => new Promise(resolve => { releaseRemote = resolve; });

  const ctx = { target: defender, attacker, item: sourceItem, flags: {} };
  const runPromise = attacker.runScripts(SCRIPT_TRIGGERS.CHECK, ctx, sourceItem);

  await new Promise(r => setTimeout(r, 10));
  registry.delete(defender.uuid);
  Hooks.callAll("deleteActor", defender);

  await assert.rejects(
    runPromise,
    err => err instanceof XJZLScriptAbortError && err.actorUuid === attacker.uuid && err.abortReason === "host-deleted"
  );
  assert.equal(secondScriptRan, false, "防守方删除中止后，攻击方余下 check 脚本不得继续执行");
  releaseRemote?.({ status: "cancelled" });
});

test("check 阶段 actionType 不可枚举注入：脚本可读取 args.actionType 且可声明 const actionType", async () => {
  let observed = null;
  const attacker = createHost({
    uuid: "Actor.actionTypeAtt",
    name: "声明测试者",
    ownership: { pA: 3 },
    scripts: [
      {
        label: "冲突声明测试",
        trigger: "check",
        script: "const actionType = args.actionType; recordActionType(actionType);",
        active: true
      }
    ]
  });
  const origCreateSandbox = attacker._createScriptSandbox.bind(attacker);
  attacker._createScriptSandbox = (trigger, context) => ({
    ...origCreateSandbox(trigger, context),
    recordActionType: v => { observed = v; }
  });

  const ctx = { target: attacker, attacker, flags: {} };
  Object.defineProperty(ctx, "actionType", { value: "attack", enumerable: false, configurable: true });
  await attacker.runScripts(SCRIPT_TRIGGERS.CHECK, ctx);
  assert.equal(observed, "attack");
});

/* -------------------------------------------- */
/*  3. checkContext 接线与 ignoreDodge 命中语义    */
/* -------------------------------------------- */

test("item.mjs / actor.mjs / chat-manager.mjs 均在 check 阶段注入 actionType、ignoreDodge 与 _contestRollCache", () => {
  const itemSrc = readFileSync(resolve(root, "module/documents/item.mjs"), "utf8");
  const actorSrc = readFileSync(resolve(root, "module/documents/actor.mjs"), "utf8");
  const chatSrc = readFileSync(resolve(root, "module/managers/chat-manager.mjs"), "utf8");

  assert.match(itemSrc, /Object\.defineProperty\(checkContext,\s*"actionType"/);
  assert.match(itemSrc, /ignoreDodge:\s*false/);
  assert.match(itemSrc, /Object\.defineProperty\(checkContext,\s*"_contestRollCache"/);
  assert.match(itemSrc, /dodge\s*=\s*ctx\.ignoreDodge\s*\?\s*0\s*:/);

  assert.match(actorSrc, /Object\.defineProperty\(checkContext,\s*"actionType"/);
  assert.match(actorSrc, /ignoreDodge:\s*false/);
  assert.match(actorSrc, /Object\.defineProperty\(checkContext,\s*"_contestRollCache"/);
  assert.match(actorSrc, /dodge\s*=\s*ctx\.ignoreDodge\s*\?\s*0\s*:/);

  assert.match(chatSrc, /Object\.defineProperty\(checkContext,\s*"actionType"/);
  assert.match(chatSrc, /ignoreDodge:\s*false/);
  assert.match(chatSrc, /Object\.defineProperty\(checkContext,\s*"_contestRollCache"/);
  assert.match(chatSrc, /dodge\s*=\s*states\.ignoreDodge\s*\?\s*0\s*:/);
});

test("ignoreDodge 命中公式：闪避按 0 计算但保留 1 必失与 20 必中", () => {
  const judgeHit = (finalDie, hitMod, targetDodge, ignoreDodge) => {
    const dodge = ignoreDodge ? 0 : targetDodge;
    if (finalDie === 20) return true;
    if (finalDie === 1) return false;
    return (finalDie + hitMod) >= dodge;
  };
  assert.equal(judgeHit(5, 0, 25, false), false);
  assert.equal(judgeHit(5, 0, 25, true), true);
  assert.equal(judgeHit(1, 30, 25, true), false, "1 依然必失");
  assert.equal(judgeHit(20, -30, 25, false), true, "20 依然必中");
});

test("敌对隐藏名称开启时，玩家端防守弹窗标题遮蔽来源名称而 GM 端仍可见", async () => {
  const hostileAtt = createHost({ uuid: "Actor.maskAtt", name: "魔教护法", ownership: { pA: 3 }, dingliTotal: 40 });
  hostileAtt.prototypeToken = { disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE };
  const playerDef = createHost({ uuid: "Actor.maskDef", name: "正道弟子", ownership: { pB: 3 }, dingliTotal: 40 });
  const npcDef = createHost({ uuid: "Actor.maskNpc", name: "敌方傀儡", ownership: {}, dingliTotal: 40 });

  hostileHideLevel = "all";
  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  try {
    let playerSeenTitle = null;
    playerB.queryHandler = async payload => {
      playerSeenTitle = payload.spec.title;
      return { requestId: payload.requestId, status: "cancelled" };
    };
    await playerDef.rollAttributeTest("dingli", {
      promptTarget: "controller",
      interactionTrigger: "check",
      interactionRequester: hostileAtt,
      interactionLabel: "天魔策 - 定力对抗",
      chatMessage: false
    });
    assert.equal(playerSeenTitle, "正道弟子 · 定力 检定配置");

    let gmSeenTitle = null;
    gmUser.queryHandler = async payload => {
      gmSeenTitle = payload.spec.title;
      return { requestId: payload.requestId, status: "cancelled" };
    };
    await npcDef.rollAttributeTest("dingli", {
      promptTarget: "controller",
      interactionTrigger: "check",
      interactionRequester: hostileAtt,
      interactionLabel: "天魔策 - 定力对抗",
      chatMessage: false
    });
    assert.equal(gmSeenTitle, "敌方傀儡 · 定力 检定配置（天魔策 - 定力对抗）");
  } finally {
    hostileHideLevel = "none";
  }
});

test("Macros.runContest 回退边界：仅取消/超时/离线或无控制者回退，错误与鉴权拒绝返回 error", async () => {
  const attacker = createHost({ uuid: "Actor.fbAtt", name: "攻方", ownership: { pA: 3 }, dingliTotal: 40 });
  const defender = createHost({ uuid: "Actor.fbDef", name: "守方", ownership: { pB: 3 }, dingliTotal: 40 });
  const ownerless = createHost({ uuid: "Actor.fbNoCtrl", name: "无主方", ownership: {}, dingliTotal: 40 });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
  nextRollDie = 10;

  // 1. 中继传输失败（error/transport）不得回退直投
  playerB.queryHandler = async () => { throw new Error("socket broken"); };
  const errRes = await XJZLMacros.runContest({
    attacker, defender, type: "dingli", trigger: "check", chatMessage: false
  });
  assert.equal(errRes.status, SCRIPT_INTERACTION_STATUS.ERROR);
  assert.equal(errRes.reason, "transport");
  assert.equal(errRes.defenderFallback, false);

  // 2. 鉴权拒绝（unavailable/recipient-forbidden）不得回退直投
  playerB.queryHandler = async payload => ({
    requestId: payload.requestId,
    status: SCRIPT_INTERACTION_STATUS.UNAVAILABLE,
    reason: "recipient-forbidden"
  });
  const forbRes = await XJZLMacros.runContest({
    attacker, defender, type: "dingli", trigger: "check", chatMessage: false
  });
  assert.equal(forbRes.status, SCRIPT_INTERACTION_STATUS.ERROR);
  assert.equal(forbRes.reason, "recipient-forbidden");
  assert.equal(forbRes.defenderFallback, false);

  // 3. 超时（timedOut）回退直投
  playerB.queryHandler = async payload => ({
    requestId: payload.requestId,
    status: SCRIPT_INTERACTION_STATUS.TIMED_OUT,
    reason: "deadline"
  });
  const timedOutRes = await XJZLMacros.runContest({
    attacker, defender, type: "dingli", trigger: "check", chatMessage: false
  });
  assert.equal(timedOutRes.status, "completed");
  assert.equal(timedOutRes.defenderFallback, true);

  // 4. 离线/无控制者（no-available-controller）回退直投
  setClient(playerA, [playerA, playerB], null);
  const offlineRes = await XJZLMacros.runContest({
    attacker, defender: ownerless, type: "dingli", trigger: "check", chatMessage: false
  });
  assert.equal(offlineRes.status, "completed");
  assert.equal(offlineRes.defenderFallback, true);
  setClient(playerA, [playerA, playerB, gmUser], "gm1");
});

test("ChatCardManager._resolveHitRoll：普攻卡片补目标 actionType 归一为 attack 且 ignoreDodge 生效", async () => {
  const observedActionTypes = [];
  const attacker = createHost({
    uuid: "Actor.hitAtt",
    name: "普攻手",
    ownership: { pA: 3 },
    scripts: [{
      trigger: "check",
      active: true,
      script: "recordActionType(args.actionType); if (args.actionType === 'attack') args.flags.ignoreDodge = true;"
    }]
  });
  const origCreateSandbox = attacker._createScriptSandbox.bind(attacker);
  attacker._createScriptSandbox = (trigger, context) => ({
    ...origCreateSandbox(trigger, context),
    recordActionType: v => observedActionTypes.push(v)
  });

  const cachedTarget = createHost({ uuid: "Actor.hitCached", name: "初始目标", dodgeTotal: 25 });
  const addedTarget = createHost({ uuid: "Actor.hitAdded", name: "后补目标", dodgeTotal: 25 });
  const item = {
    id: "basic",
    system: { moves: [{ id: "basic-attack", type: "basic", actionType: "attack" }] }
  };
  const message = { getFlag: () => null };
  const cachedKey = "Scene_1_Token_cached";
  const baseFlags = {
    actionType: "basic-attack",
    moveId: "basic-attack",
    moveType: "basic",
    damageType: "waigong",
    feint: 0,
    targetsResultMap: {
      [cachedKey]: { stateLabel: "平", isHit: false, total: 5, dieUsed: 5 }
    }
  };

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  chatMessages.length = 0;

  // 骰面 5 vs 闪避 25：缓存目标沿用原未中，后补目标因 ignoreDodge=true 命中
  const resolvedHit = await ChatCardManager._resolveHitRoll(
    attacker,
    item,
    { ...baseFlags, rollJSON: { terms: [{ results: [{ result: 5 }] }] } },
    [
      { uuid: "Scene.1.Token.cached", name: cachedTarget.name, actor: cachedTarget },
      { uuid: "Scene.1.Token.added", name: addedTarget.name, actor: addedTarget }
    ],
    message
  );
  assert.deepEqual(observedActionTypes, ["attack"]);
  assert.equal(resolvedHit["Scene.1.Token.cached"].isHit, false);
  assert.equal(resolvedHit["Scene.1.Token.added"].isHit, true);

  // 骰面 1：即使 ignoreDodge=true 依然 1 必失
  const resolvedCritFail = await ChatCardManager._resolveHitRoll(
    attacker,
    item,
    { ...baseFlags, rollJSON: { terms: [{ results: [{ result: 1 }] }] } },
    [{ uuid: "Scene.1.Token.added", name: addedTarget.name, actor: addedTarget }],
    message
  );
  assert.equal(resolvedCritFail["Scene.1.Token.added"].isHit, false);
});

function runChangeResourcesStub(targetActor, updates, context) {
  const changes = [];
  for (const [path, val] of Object.entries(updates)) {
    const oldValue = getProperty(targetActor, path) ?? 0;
    const newValue = (val && typeof val === "object" && "delta" in val) ? oldValue + val.delta : val;
    setProperty(targetActor, path, newValue);
    if (!Object.is(oldValue, newValue)) {
      changes.push({ path, oldValue, newValue, delta: newValue - oldValue });
    }
  }
  return context?.returnChanges === true ? { result: targetActor, changes } : targetActor;
}

test("check 中止返还：趁虚而入删守方时不抛错且按 returnChanges 实际差值返还士气", async () => {
  const refundCalls = [];
  const attacker = createHost({
    uuid: "Actor.abortRefundAtt",
    name: "趁虚者",
    ownership: { pA: 3 },
    morale: 40,
    scripts: [{
      label: "趁虚定力对抗",
      trigger: "check",
      active: true,
      script: "await Macros.runContest({ attacker: actor, defender: args.target, type: 'dingli', trigger });"
    }]
  });
  attacker.changeResources = async (updates, context) => {
    refundCalls.push({ updates, context });
    return runChangeResourcesStub(attacker, updates, context);
  };
  attacker.processRegen = async () => {};
  attacker._calculateBasicAttackDamage = () => ({ damage: 10 });
  attacker.getActiveTokens = () => [];
  attacker.getRollData = () => ({});

  const defender = createHost({ uuid: "Actor.abortRefundDef", name: "被删目标", ownership: { pB: 3 } });
  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
  let releaseRemote;
  playerB.queryHandler = () => new Promise(resolve => { releaseRemote = resolve; });

  const attackPromise = attacker.rollBasicAttack({
    mode: "opportunity",
    skipDialog: true,
    targets: [{ name: defender.name, actor: defender, document: { uuid: "Scene.1.Token.abortDef", name: defender.name } }]
  });

  await new Promise(r => setTimeout(r, 10));
  // 模拟等待期间其他效果变动了士气与气血，返还只能增量追加，不能覆盖
  attacker.system.resources.morale.value = 15;
  attacker.system.resources.hp.value = 80;
  registry.delete(defender.uuid);
  Hooks.callAll("deleteActor", defender);

  const result = await attackPromise;
  assert.equal(result, null);
  assert.equal(attacker.system.resources.morale.value, 55);
  assert.equal(attacker.system.resources.hp.value, 80);
  assert.equal(refundCalls[0]?.context?.returnChanges, true);
  assert.deepEqual(refundCalls.at(-1)?.updates, { "system.resources.morale.value": { delta: 40 } });
  releaseRemote?.({ status: "cancelled" });
});

test("XJZLItem.roll 中止返还：仅返还 moveCost 实际扣减，不误退 preAttack 脚本扣费", async () => {
  // 场景 A：XJZLItem.roll 在 check 阶段等待对抗时删除防守方（验证 actor 作用域、实际差值返还与 _rolling 解锁）
  const refundCalls = [];
  const attacker = createHost({
    uuid: "Actor.itemRollAbortAtt",
    name: "招式攻方",
    ownership: { pA: 3 },
    morale: 30,
    scripts: [{
      label: "招式定力对抗",
      trigger: "check",
      active: true,
      script: "await Macros.runContest({ attacker: actor, defender: args.target, type: 'dingli', trigger });"
    }]
  });
  attacker.changeResources = async (updates, context) => {
    if (context?.cause === "moveCostRefund") refundCalls.push(updates);
    return runChangeResourcesStub(attacker, updates, context);
  };
  attacker.processRegen = async () => {};
  attacker.getActiveTokens = () => [];

  const item = Object.assign(new XJZLItem(), {
    id: "item-abort-1",
    uuid: "Item.abortMove1",
    name: "魔门武学",
    type: "wuxue",
    actor: attacker,
    system: {
      moves: [{
        id: "move1",
        name: "天魔裂魂",
        type: "real",
        damageType: "waigong",
        actionCost: "major",
        weaponType: "none",
        currentCost: { mp: 20, rage: 0, hp: 0 },
        description: ""
      }]
    },
    calculateMoveDamage: () => ({ damage: 25, feint: 0, breakdown: "" })
  });
  const defender = createHost({ uuid: "Actor.itemRollAbortDef", name: "被删守方", ownership: { pB: 3 } });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  chatMessages.length = 0;
  dialogWaitImpl = async () => ({ bonus: 0, level: 0 });
  let releaseRemote;
  playerB.queryHandler = () => new Promise(resolve => { releaseRemote = resolve; });

  const rollPromise = item.roll("move1", {
    skipDialog: true,
    targets: [{ name: defender.name, actor: defender, document: { uuid: "Scene.1.Token.itemAbortDef", name: defender.name } }]
  });

  await new Promise(r => setTimeout(r, 10));
  // 模拟等待期间其他效果变动了内力、士气和气血
  attacker.system.resources.mp.value = 60;
  attacker.system.resources.morale.value = 5;
  attacker.system.resources.hp.value = 75;
  registry.delete(defender.uuid);
  Hooks.callAll("deleteActor", defender);

  await rollPromise;
  assert.equal(item._rolling, false, "中止后必须释放 _rolling 锁");
  assert.equal(chatMessages.length, 0, "中止后不应发出出招卡");
  assert.equal(attacker.system.resources.mp.value, 80);
  assert.equal(attacker.system.resources.morale.value, 35);
  assert.equal(attacker.system.resources.hp.value, 75);
  assert.deepEqual(refundCalls.at(-1), {
    "system.resources.mp.value": { delta: 20 },
    "system.resources.morale.value": { delta: 30 }
  });
  releaseRemote?.({ status: "cancelled" });

  // 场景 B：moveCost 已提交但在随后的 resourceChanged 阶段因来源/宿主删除中止（err.committed = true）
  const committedRefunds = [];
  const att2 = createHost({ uuid: "Actor.commitAbortAtt", name: "扣费中止攻方", ownership: { pA: 3 }, morale: 0 });
  att2.changeResources = async (updates, context) => {
    if (context?.cause === "moveCost") {
      runChangeResourcesStub(att2, updates, { ...context, returnChanges: false });
      const err = new XJZLScriptAbortError("resourceChanged 中止", { requestId: "req-rc", actorUuid: att2.uuid, reason: "source-deleted" });
      err.committed = true;
      err.resourceChanges = [{ path: "system.resources.mp.value", delta: -15 }];
      throw err;
    }
    if (context?.cause === "moveCostRefund") committedRefunds.push(updates);
    return runChangeResourcesStub(att2, updates, context);
  };
  const item2 = Object.assign(new XJZLItem(), {
    id: "item-abort-2",
    uuid: "Item.abortMove2",
    name: "魔门武学2",
    type: "wuxue",
    actor: att2,
    system: {
      moves: [{
        id: "move2",
        name: "扣费中止",
        type: "real",
        damageType: "waigong",
        actionCost: "major",
        weaponType: "none",
        currentCost: { mp: 15, rage: 0, hp: 0 },
        description: ""
      }]
    },
    calculateMoveDamage: () => ({ damage: 10, feint: 0, breakdown: "" })
  });

  await item2.roll("move2", { skipDialog: true, targets: [] });
  assert.equal(item2._rolling, false);
  assert.equal(att2.system.resources.mp.value, 100);
  assert.deepEqual(committedRefunds, [{ "system.resources.mp.value": { delta: 15 } }]);

  // 场景 C：preAttack 脚本自身扣 15 点内力后触发 committed 中止（moveCost 尚未执行），绝不能误返还
  const preAttackRefunds = [];
  const att3 = createHost({
    uuid: "Actor.preAttackAbortAtt",
    name: "前摇自扣攻方",
    ownership: { pA: 3 },
    morale: 0,
    scripts: [{
      label: "前摇自扣内力",
      trigger: "preAttack",
      active: true,
      script: "await actor.changeResources({ 'system.resources.mp.value': { delta: -15 } }, { cause: 'script' });"
    }]
  });
  att3.changeResources = async (updates, context) => {
    if (context?.cause === "script") {
      runChangeResourcesStub(att3, updates, { ...context, returnChanges: false });
      const err = new XJZLScriptAbortError("preAttack resourceChanged 中止", { requestId: "req-pre", actorUuid: att3.uuid, reason: "source-deleted" });
      err.committed = true;
      err.resourceChanges = [{ path: "system.resources.mp.value", delta: -15 }];
      throw err;
    }
    if (context?.cause === "moveCostRefund") preAttackRefunds.push(updates);
    return runChangeResourcesStub(att3, updates, context);
  };
  const item3 = Object.assign(new XJZLItem(), {
    id: "item-abort-3",
    uuid: "Item.abortMove3",
    name: "魔门武学3",
    type: "wuxue",
    actor: att3,
    system: {
      moves: [{
        id: "move3",
        name: "前摇中止",
        type: "real",
        damageType: "waigong",
        actionCost: "major",
        weaponType: "none",
        currentCost: { mp: 20, rage: 0, hp: 0 },
        description: ""
      }]
    },
    calculateMoveDamage: () => ({ damage: 10, feint: 0, breakdown: "" })
  });

  await item3.roll("move3", { skipDialog: true, targets: [] });
  assert.equal(item3._rolling, false);
  assert.equal(preAttackRefunds.length, 0, "preAttack 脚本自身扣费不应走 moveCostRefund 返还");
  assert.equal(att3.system.resources.mp.value, 85, "内力应保持 preAttack 扣除后的 85，而非退回 100");
});

test("Macros.runContest 合并战报公开发送，不受投掷模式或原攻击卡可见范围影响", async () => {
  const attacker = createHost({ uuid: "Actor.modeAtt", name: "攻方", ownership: { pA: 3 }, dingliTotal: 40 });
  const defender = createHost({ uuid: "Actor.modeDef", name: "守方", ownership: { pB: 3 }, dingliTotal: 40 });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  coreMessageMode = "gmroll";
  nextRollDie = 10;
  try {
    const res = await XJZLMacros.runContest({
      attacker,
      defender,
      type: "dingli",
      skipAttackerDialog: true,
      skipDefenderDialog: true
    });
    assert.equal(res.status, "completed");
    assert.equal(res.message._messageMode, undefined);
    assert.equal(res.message.whisper, undefined);
    assert.equal(res.message.blind, undefined);
  } finally {
    coreMessageMode = "public";
  }

  // 补算新目标时，对抗战报仍公开发送。
  const privAtt = createHost({
    uuid: "Actor.privAtt",
    name: "暗袭者",
    ownership: { pA: 3 },
    dingliTotal: 40,
    scripts: [{
      label: "补目标对抗",
      trigger: "check",
      active: true,
      script: "await Macros.runContest({ attacker: actor, defender: args.target, type: 'dingli', trigger, skipAttackerDialog: true, skipDefenderDialog: true });"
    }]
  });
  const privTarget = createHost({ uuid: "Actor.privTgt", name: "补选目标", dodgeTotal: 10, dingliTotal: 40 });
  const privMessage = { whisper: ["gm1"], blind: true, getFlag: () => null };
  chatMessages.length = 0;
  coreMessageMode = "public";

  await ChatCardManager._resolveHitRoll(
    privAtt,
    { id: "basic", system: { moves: [{ id: "basic-attack", type: "basic", actionType: "attack" }] } },
    {
      actionType: "basic-attack",
      moveId: "basic-attack",
      moveType: "basic",
      damageType: "waigong",
      feint: 0,
      rollJSON: { terms: [{ results: [{ result: 15 }] }] }
    },
    [{ uuid: "Scene.1.Token.privTgt", name: privTarget.name, actor: privTarget }],
    privMessage
  );

  const contestMsg = chatMessages.find(m => m.content?.includes("属性对抗"));
  assert.ok(contestMsg, "应生成对抗战报消息");
  assert.equal(contestMsg.whisper, undefined);
  assert.equal(contestMsg.blind, undefined);
  assert.equal(contestMsg._messageMode, undefined);
});

test("Macros.runContest 发送战报异常时不丢弃已算出的胜负并给出提示", async () => {
  const attacker = createHost({ uuid: "Actor.chatErrAtt", name: "攻方", ownership: { pA: 3 }, dingliTotal: 40 });
  const defender = createHost({ uuid: "Actor.chatErrDef", name: "守方", ownership: { pB: 3 }, dingliTotal: 40 });

  setClient(playerA, [playerA, playerB, gmUser], "gm1");
  notices.length = 0;
  nextRollDie = 10;
  const origCreate = ChatMessage.create;
  ChatMessage.create = async () => { throw new Error("chat create failed"); };
  try {
    const res = await XJZLMacros.runContest({
      attacker,
      defender,
      type: "dingli",
      skipAttackerDialog: true,
      skipDefenderDialog: true
    });
    assert.equal(res.status, "completed");
    assert.equal(res.winner, "attacker");
    assert.equal(res.message, null);
    assert.ok(notices.some(n => n.includes("发送战报消息失败")));
  } finally {
    ChatMessage.create = origCreate;
  }
});

test("《天魔策-总纲》真实合集数据：三阶段定力加值、过滤、破除架招与命中移除混沌全流程", async () => {
  const neigongList = JSON.parse(readFileSync(resolve(root, "data/neigong/jianghushili4.json"), "utf8"));
  const tianmo = neigongList.find(n => n.name === "《天魔策-总纲》");
  assert.ok(tianmo, "data/neigong/jianghushili4.json 中应存在《天魔策-总纲》");

  const hundunTemplate = tianmo.effects.find(e => e.name === "混沌");
  assert.ok(hundunTemplate);
  assert.equal(hundunTemplate.transfer, false);
  assert.equal(hundunTemplate.showIcon, 2);
  assert.ok(hundunTemplate.system.changes.some(c => c.key === "flags.xjzl-system.forceDodgeZero"));
  assert.equal(hundunTemplate.system.changes.some(c => c.key === "flags.xjzl-system.blockStance"), false, "【混沌】不应禁用架招，原规则为解除架招");

  const prevXjzl = game.xjzl;
  const wrapEffect = data => Object.assign(new ActiveEffect(), {
    ...structuredClone(data),
    getFlag: (scope, key) => data.flags?.[scope]?.[key],
    toObject: () => structuredClone(data)
  });
  game.xjzl = {
    api: {
      effects: {
        addEffect: async (targetActor, data) => {
          const slug = data.flags?.["xjzl-system"]?.slug ?? "hundun";
          targetActor.effects = targetActor.effects.filter(e => e.getFlag("xjzl-system", "slug") !== slug);
          const created = wrapEffect(data);
          targetActor.effects.push(created);
          return created;
        },
        removeEffect: async (targetActor, slug) => {
          targetActor.effects = targetActor.effects.filter(e => e.getFlag("xjzl-system", "slug") !== slug);
        }
      }
    }
  };

  try {
    const buildAttackerWithStage = (stageKey, uuidSuffix) => {
      const stageScripts = tianmo.system.config[stageKey].scripts;
      assert.equal(stageScripts.length, 2, `${stageKey} 应包含 check 与 hit 两条脚本`);
      let neigongItem;
      const att = createHost({
        uuid: `Actor.tmc${uuidSuffix}`,
        name: `天魔策-${stageKey}`,
        ownership: { pA: 3 },
        dingliTotal: 40, // base = 4
        scripts: stageScripts.map(s => ({
          ...s,
          source: null // 下方绑定为实体 Item
        }))
      });
      neigongItem = Object.assign(new XJZLItem(), {
        id: `item-tmc-${stageKey}`,
        uuid: `Item.tmc${uuidSuffix}`,
        name: tianmo.name,
        type: "neigong",
        actor: att,
        effects: Object.assign([wrapEffect(hundunTemplate)], {
          getName(name) { return this.find(e => e.name === name); }
        })
      });
      registry.set(neigongItem.uuid, neigongItem);
      att.collectScripts = t => stageScripts.filter(s => s.trigger === t).map(s => ({ ...s, source: neigongItem }));
      return { att, neigongItem };
    };

    const makeDefender = (uuidSuffix, dingliTotal = 60) => {
      let stopStanceCount = 0;
      const def = createHost({
        uuid: `Actor.tmcDef${uuidSuffix}`,
        name: `守方${uuidSuffix}`,
        ownership: { pB: 3 },
        dingliTotal
      });
      def.system.martial = { stanceActive: true };
      def.stopStance = async () => {
        stopStanceCount += 1;
        def.system.martial.stanceActive = false;
      };
      def.getStopStanceCount = () => stopStanceCount;
      return def;
    };

    setClient(playerA, [playerA, playerB, gmUser], "gm1");
    dialogWaitImpl = async config => ({
      bonus: Number(config?.content?.match(/data-default-bonus="([^"]+)"/)?.[1] ?? 0),
      level: 0
    });
    playerB.queryHandler = async payload => {
      setClient(playerB, [playerA, playerB, gmUser], "gm1");
      remoteDialogScripted.push({ action: "roll", values: { bonus: 0, level: 0 } });
      try {
        return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
      } finally {
        setClient(playerA, [playerA, playerB, gmUser], "gm1");
      }
    };

    // 1. 过滤语义：heal / buff / 普通普攻不触发对抗；趁虚而入触发对抗
    const { att: att1 } = buildAttackerWithStage("stage1", "1");
    const def1 = makeDefender("1", 20); // base = 2
    dialogWaitCount = 0;
    nextRollDie = 10; // stage1: 14 vs 12
    await att1.runScripts(SCRIPT_TRIGGERS.CHECK, { target: def1, attacker: att1, actionType: "heal", move: { type: "qi" }, flags: { ignoreDodge: false } });
    await att1.runScripts(SCRIPT_TRIGGERS.CHECK, { target: def1, attacker: att1, actionType: "attack", move: { id: "basic-attack", type: "basic" }, flags: { ignoreDodge: false } });
    await att1.runScripts(SCRIPT_TRIGGERS.CHECK, { target: att1, attacker: att1, actionType: "attack", move: { id: "m1", type: "real" }, flags: { ignoreDodge: false } });
    assert.equal(dialogWaitCount, 0, "heal、普通普攻与自指目标不应触发天魔策对抗");

    const oppCtx = { target: def1, attacker: att1, actionType: "attack", move: { id: "opportunity-attack", type: "basic" }, flags: { ignoreDodge: false } };
    await att1.runScripts(SCRIPT_TRIGGERS.CHECK, oppCtx);
    assert.equal(dialogWaitCount, 1, "趁虚而入应触发天魔策对抗");
    assert.equal(oppCtx.flags.ignoreDodge, true);
    assert.equal(def1.getStopStanceCount(), 1);
    assert.equal(def1.effects.length, 1);

    // 2. 阶段加值对比（攻方定力4 vs 守方定力6，固定骰面10）：领悟(+0)败、小成(+3)胜、圆满(+5)胜
    const defLose = makeDefender("Stage1Lose", 60);
    const s1Ctx = { target: defLose, attacker: att1, actionType: "attack", move: { id: "m1", type: "real" }, flags: { ignoreDodge: false } };
    await att1.runScripts(SCRIPT_TRIGGERS.CHECK, s1Ctx);
    assert.equal(s1Ctx.flags.ignoreDodge, false, "领悟无加值 14 vs 16 应失败");
    assert.equal(defLose.getStopStanceCount(), 0);
    assert.equal(defLose.effects.length, 0);

    const { att: att2 } = buildAttackerWithStage("stage2", "2");
    const defWin2 = makeDefender("Stage2Win", 60);
    const s2Ctx = { target: defWin2, attacker: att2, actionType: "attack", move: { id: "m1", type: "real" }, flags: { ignoreDodge: false } };
    await att2.runScripts(SCRIPT_TRIGGERS.CHECK, s2Ctx);
    assert.equal(s2Ctx.flags.ignoreDodge, true, "小成 +3 后 17 vs 16 应胜出");
    assert.equal(defWin2.getStopStanceCount(), 1);
    assert.equal(defWin2.effects.length, 1);
    const expectedSlug2 = `hundun_${att2.uuid.replaceAll(".", "_")}`;
    assert.equal(defWin2.effects[0].getFlag("xjzl-system", "slug"), expectedSlug2);

    const { att: att3 } = buildAttackerWithStage("stage3", "3");
    const defWin3 = makeDefender("Stage3Win", 60);
    const s3Ctx = { target: defWin3, attacker: att3, actionType: "attack", move: { id: "m1", type: "real" }, flags: { ignoreDodge: false } };
    await att3.runScripts(SCRIPT_TRIGGERS.CHECK, s3Ctx);
    assert.equal(s3Ctx.flags.ignoreDodge, true, "圆满 +5 后 19 vs 16 应胜出");
    assert.equal(defWin3.effects.length, 1);

    // 3. hit 解除混沌：未命中保留，命中解除自身混沌，不影响其他施加者
    await att2.runScripts(SCRIPT_TRIGGERS.HIT, { target: defWin2, attacker: att2, actionType: "attack", isHit: false, move: { id: "m1", type: "real" } });
    assert.equal(defWin2.effects.length, 1, "未命中时应继续保留【混沌】");

    await att3.runScripts(SCRIPT_TRIGGERS.HIT, { target: defWin2, attacker: att3, actionType: "attack", isHit: true, move: { id: "m1", type: "real" } });
    assert.equal(defWin2.effects.length, 1, "第三者命中不应误删原施加者的【混沌】");

    await att2.runScripts(SCRIPT_TRIGGERS.HIT, { target: defWin2, attacker: att2, actionType: "attack", isHit: true, move: { id: "m1", type: "real" } });
    assert.equal(defWin2.effects.length, 0, "原施加者命中后应移除对应的【混沌】");

    // 4. 【混沌】AE damaged 兜底移除：dot 与第三者不移除，原施加者 move 伤害时移除
    const appliedAE = defWin3.effects[0];
    defWin3.collectScripts = t => appliedAE.flags["xjzl-system"].scripts
      .filter(s => s.trigger === t)
      .map(s => ({ ...s, source: appliedAE }));
    await defWin3.runScripts(SCRIPT_TRIGGERS.DAMAGED, { attacker: att3, source: "dot" });
    assert.equal(defWin3.effects.length, 1, "持续伤害 dot 不应移除【混沌】");
    await defWin3.runScripts(SCRIPT_TRIGGERS.DAMAGED, { attacker: att2, source: "move" });
    assert.equal(defWin3.effects.length, 1, "他人攻击不应移除【混沌】");
    await defWin3.runScripts(SCRIPT_TRIGGERS.DAMAGED, { attacker: att3, source: "move" });
    assert.equal(defWin3.effects.length, 0, "原施加者造成受击时应兜底移除【混沌】");
  } finally {
    game.xjzl = prevXjzl;
  }
});

test("Macros.runContest：default OWNER 下仍路由给 user.character 绑定玩家，且发起方标题明确标识", async () => {
  const prevCharB = playerB.character;
  const prevWaitImpl = dialogWaitImpl;
  const prevQueryB = playerB.queryHandler;
  const attacker = createHost({ uuid: "Actor.defaultOwnerAtt", name: "天魔宿主", ownership: { default: 3 }, dingliTotal: 40 });
  const defender = createHost({ uuid: "Actor.defaultOwnerDef", name: "守方少侠", ownership: { default: 3 }, dingliTotal: 30 });
  playerB.character = { uuid: defender.uuid };

  let attackerDialogTitle = null;
  let defenderQueried = false;
  try {
    setClient(playerA, [playerA, playerB, gmUser], "gm1");
    dialogWaitImpl = async config => {
      attackerDialogTitle = config?.window?.title ?? null;
      return { bonus: 0, level: 0 };
    };
    playerB.queryHandler = async payload => {
      defenderQueried = true;
      setClient(playerB, [playerA, playerB, gmUser], "gm1");
      remoteDialogScripted.push({ action: "roll", values: { bonus: 0, level: 0 } });
      try {
        return await ScriptInteractionManager.handleInteractionQuery(payload, { user: playerA });
      } finally {
        setClient(playerA, [playerA, playerB, gmUser], "gm1");
      }
    };

    const res = await XJZLMacros.runContest({
      attacker,
      defender,
      type: "dingli",
      trigger: "check",
      label: "天魔策 - 定力对抗"
    });
    assert.equal(res.status, "completed");
    assert.equal(defenderQueried, true, "default OWNER 场景下仍应把防守弹窗发给绑定该角色的 playerB");
    assert.equal(attackerDialogTitle, "天魔宿主 · 定力 检定配置（天魔策 - 定力对抗 · 发起方）");
  } finally {
    playerB.character = prevCharB;
    dialogWaitImpl = prevWaitImpl;
    playerB.queryHandler = prevQueryB;
  }
});
