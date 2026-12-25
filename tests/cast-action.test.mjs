/**
 * 施展动作（Cast Action）底座回归测试：
 * 覆盖枚举归一化、等级公式映射、不可枚举只读脚本上下文注入、
 * ActionTracker 扣减与免动作跳过、旧聊天卡兜底推断、普攻/趁虚而入动作与暴击联动、
 * 以及防御侧与延期请求卡透传。
 *
 * 运行：node --experimental-vm-modules --test tests/cast-action.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { SourceTextModule, SyntheticModule } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));
let sequence = 0;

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
/*  Foundry 全局 mock（须先于受测模块链接）         */
/* -------------------------------------------- */

const translations = JSON.parse(readFileSync(resolve(root, "lang/zh-cn.json"), "utf8"));
const chatMessages = [];
const consumedActionCalls = [];
let actionTrackerEnabled = true;
let renderTemplateSpy = null;

globalThis.CONST = {
  DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 },
  CHAT_MESSAGE_STYLES: { OTHER: 0 },
  TEXT_ANCHOR_POINTS: { CENTER: 0, TOP: 2 }
};

globalThis.foundry = {
  data: { fields: {} },
  abstract: { Document: class MockDocument {} },
  utils: {
    randomID: () => `id${++sequence}`,
    getProperty,
    setProperty,
    deepClone: structuredClone,
    isEmpty: value => !value || Object.keys(value).length === 0
  },
  applications: {
    api: {
      ApplicationV2: class MockApplicationV2 {},
      HandlebarsApplicationMixin: Base => class extends Base {},
      DialogV2: { confirm: async () => true }
    },
    handlebars: {
      renderTemplate: async (tpl, ctx) => {
        renderTemplateSpy?.(tpl, ctx);
        return '<div class="card-buttons"></div>';
      }
    }
  }
};

globalThis.renderTemplate = async () => '<div class="card-buttons"></div>';
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({
    innerHTML: "",
    querySelector: () => ({ style: {}, outerHTML: "" })
  })
};

globalThis.Roll = class MockRoll {
  constructor(formula, data = {}) {
    this.formula = formula;
    this.data = data;
    this.terms = [{ results: [{ result: 15 }] }];
    this.total = 15 + (data.mod || 0);
  }
  async evaluate() { return this; }
  async getTooltip() { return "<div>tooltip</div>"; }
  toJSON() { return { formula: this.formula, total: this.total, terms: this.terms }; }
  static fromData(data) { return data; }
};

globalThis.CONFIG = {
  XJZL: {
    attributes: { liliang: "XJZL.Stats.Liliang" },
    skills: {},
    arts: {},
    weaponTypes: { unarmed: "XJZL.Combat.Rank.Unarmed" },
    damageTypes: {
      waigong: "XJZL.Damage.Waigong",
      neigong: "XJZL.Damage.Neigong",
      poison: "XJZL.Damage.Poison"
    }
  },
  statusEffects: {}
};

globalThis.game = {
  user: { id: "gm-1", isGM: true, targets: new Set() },
  users: { activeGM: { isSelf: true } },
  modules: { get: () => null },
  settings: {
    get: (_scope, key) => {
      if (key === "enableActionTracker") return actionTrackerEnabled;
      return false;
    }
  },
  i18n: {
    localize: key => getProperty(translations, key) ?? key,
    format: (key, values = {}) => (getProperty(translations, key) ?? key)
      .replace(/\{([^}]+)\}/g, (_, k) => values[k] ?? "")
  },
  xjzl: { api: { effects: {} } }
};

globalThis.ui = {
  notifications: {
    info: () => {},
    warn: () => {},
    error: () => {}
  }
};

globalThis.ChatMessage = {
  applyMode: () => {},
  getSpeaker: ({ actor }) => ({ actor: actor?.id ?? null }),
  create: async data => {
    const msg = {
      id: `chat-${chatMessages.length + 1}`,
      uuid: `ChatMessage.chat-${chatMessages.length + 1}`,
      ...data,
      getFlag: (scope, key) => data.flags?.[scope]?.[key],
      async update(updates) {
        for (const [k, v] of Object.entries(updates)) setProperty(this, k, v);
        return this;
      }
    };
    chatMessages.push(msg);
    return msg;
  }
};

globalThis.fromUuid = async () => null;
globalThis.fromUuidSync = () => null;
globalThis.Hooks = { on() {}, callAll() {}, call: () => true };
globalThis.Actor = class MockActorRoot {
  _onCreate() {}
  _onUpdate() {}
  _onCreateDescendantDocuments() {}
  _onUpdateDescendantDocuments() {}
  _onDeleteDescendantDocuments() {}
};
globalThis.Item = class MockItem {};
globalThis.ActiveEffect = class MockActiveEffect {};

/* -------------------------------------------- */
/*  加载受测模块                                  */
/* -------------------------------------------- */

const { XJZL } = await import("../module/config.mjs");
Object.assign(globalThis.CONFIG.XJZL, {
  castActions: XJZL.castActions,
  actionCostChoices: XJZL.actionCostChoices
});

const {
  normalizeCastAction,
  getCastActionLabel,
  getCastActionChoices,
  injectCastActionArgs
} = await import("../module/utils/utils.mjs");
const { resolveActionCostFormula } = await import("../module/utils/level-formula.mjs");
const { ActionTracker } = await import("../module/applications/action-tracker.mjs");

// 加载真实 actor.mjs / macros.mjs / chat-manager.mjs，并记录 ActionTracker.consumeAction 调用
const realActionTrackerConsume = ActionTracker.consumeAction.bind(ActionTracker);
const stubs = new Map([
  ["module/socket.mjs", { xjzlSocket: { executeAsGM: async () => ({ ok: true, result: {} }), executeAsUser: async () => true, executeForEveryone: async () => {} }, isContestOutcomeRunning: () => false, registerContestOutcomeExecutor() {}, registerContestOutcomeCardRefresher() {}, registerChatResolutionActivityChecker() {} }],
  ["module/managers/active-effect-manager.mjs", { ActiveEffectManager: { addEffect: async () => null } }],
  ["module/managers/script-interaction-manager.mjs", {
    ScriptInteractionManager: {
      cancelAllForActor: () => {},
      createScriptAsk: () => async () => ({ status: "cancelled", reason: "mock" }),
      promptControllerAttributeTestConfig: async () => null
    }
  }],
  ["module/managers/combat-fx-manager.mjs", { queueHitEffect: () => {} }],
  ["module/region/xjzl-aura-manager.mjs", { AuraManager: { dismissBySource: async () => {} } }],
  ["module/applications/action-tracker.mjs", {
    ActionTracker: {
      consumeAction: async (actor, actionCostStrOrKey) => {
        consumedActionCalls.push({ actorId: actor?.id, actionCostStrOrKey });
        return realActionTrackerConsume(actor, actionCostStrOrKey);
      }
    }
  }],
  ["module/managers/target-manager.mjs", {
    getTargetSelectionMode: options => Object.prototype.hasOwnProperty.call(options ?? {}, "targets") ? "explicit" : options?.skipDialog ? "current" : "interactive",
    TargetManager: {
      resolveActionTargets: async ({ options }) => ({
        targets: options?.targets ?? [],
        resolved: false
        }),
        syncTargets: async () => {}
    }
  }],
  ["module/data/actor/container.mjs", { DEFAULT_CONTAINER_IMAGES: {} }],
  ["module/utils/portrait.mjs", { resolveTargetPortrait: () => "" }],
  ["module/managers/ultimate-fx-manager.mjs", { queueUltimateEffect: () => {} }],
  ["module/documents/active-effect.mjs", { XJZLActiveEffect: class {} }],
  ["module/utils/chat-detail-access.mjs", {
    createAutomaticDetailAccess: () => null,
    createFollowUpDetailAccess: () => null,
    createFollowUpModifierAccess: () => null,
    getDetailAccessPolicy: () => null,
    resolveEffectiveDetailAccess: message => message?.flags?.["xjzl-system"]?.detailAccess,
    shouldHideModifiersForPlayers: () => false,
    shouldHideNameForPlayers: () => false
  }]
].map(([path, exports]) => [resolve(root, path), exports]));

const modules = new Map();
function loadModule(path) {
  if (modules.has(path)) return modules.get(path);
  const exports = stubs.get(path);
  const mod = exports
    ? new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { identifier: path })
    : new SourceTextModule(readFileSync(path, "utf8"), { identifier: path });
  modules.set(path, mod);
  return mod;
}
async function importModule(path) {
  const mod = loadModule(resolve(root, path));
  if (mod.status === "unlinked") {
    await mod.link((specifier, parent) => loadModule(resolve(dirname(parent.identifier), specifier)));
  }
  await mod.evaluate();
  return mod.namespace;
}

const { SCRIPT_TRIGGERS } = await importModule("module/data/common.mjs");
const { XJZLActor } = await importModule("module/documents/actor.mjs");
const { XJZLItem } = await importModule("module/documents/item.mjs");
const { XJZLMacros } = await importModule("module/utils/macros.mjs");
const { ChatCardManager } = await importModule("module/managers/chat-manager.mjs");
globalThis.Macros = XJZLMacros;

/* -------------------------------------------- */
/*  测试辅助夹具                                  */
/* -------------------------------------------- */

function makeTestActor({ id = "actor-1", name = "侠客甲", scripts = [], actions = null } = {}) {
  const flagStore = {
    "xjzl-system": {
      actions: actions ?? { major: true, minor: true, reaction: true, swift: true }
    }
  };
  const actor = Object.create(XJZLActor.prototype);
  Object.assign(actor, {
    id,
    uuid: `Actor.${id}`,
    name,
    type: "character",
    img: "icons/actor.png",
    isOwner: true,
    effects: [],
    appliedEffects: [],
    itemTypes: { weapon: [], armor: [], qizhen: [], trait: [], neigong: [], wuxue: [] },
    items: new Map(),
    xjzlStatuses: {},
    flags: flagStore,
    system: {
      stats: {
        liliang: { total: 10 },
        shenfa: { total: 10 },
        tipo: { total: 10 },
        neixi: { total: 10 },
        qigan: { total: 10 },
        shencai: { total: 10 },
        wuxing: { total: 10 }
      },
      resources: {
        hp: { value: 100, max: 100 },
        mp: { value: 100, max: 100 },
        rage: { value: 0, max: 10 },
        huti: 0,
        morale: { value: 0, max: 100 }
      },
      combat: {
        hitWaigongTotal: 5,
        hitNeigongTotal: 5,
        critWaigongTotal: 20,
        critNeigongTotal: 20,
        defWaigongTotal: 0,
        defNeigongTotal: 0,
        blockTotal: 0,
        dodgeTotal: 10,
        weaponRanks: { unarmed: { total: 0 } },
        damages: {
          global: { total: 0 },
          weapon: { total: 0 },
          normal: { total: 0 },
          skill: { total: 0 },
          waigong: { total: 0 },
          neigong: { total: 0 },
          weaponTypes: { unarmed: { total: 0 } }
        },
        resistances: {
          global: { total: 0 },
          skill: { total: 0 },
          bleed: { total: 0 },
          poison: { total: 0 },
          fire: { total: 0 },
          mental: { total: 0 },
          liushi: { total: 0 },
          neigong: { total: 0 },
          waigong: { total: 0 }
        }
      },
      martial: { stanceActive: false, stance: null, stanceItemId: null }
    },
    getFlag(scope, key) {
      return getProperty(this.flags?.[scope], key);
    },
    async setFlag(scope, key, value) {
      this.flags[scope] ??= {};
      setProperty(this.flags[scope], key, value);
      return this;
    },
    async update(changes) {
      for (const [k, v] of Object.entries(changes)) setProperty(this, k, v);
      return changes;
    },
    collectScripts(trigger) {
      return scripts.filter(s => s.trigger === trigger && s.active !== false);
    },
    showFloatyText() {},
    async toggleStatusEffect() {},
    async processRegen() {},
    async _commitResourceChanges(updates) {
      for (const [k, v] of Object.entries(updates)) setProperty(this, k, v);
      return { result: {}, changes: [] };
    },
    async _dispatchResourceChanges() {}
  });
  return actor;
}

/* -------------------------------------------- */
/*  1. normalizeCastAction & 等级公式映射         */
/* -------------------------------------------- */

test("normalizeCastAction 正确映射 7 项枚举、中文别名、回退与全库等级公式", () => {
  // 7 项英文枚举（含大小写与空白）
  assert.equal(normalizeCastAction("swift"), "swift");
  assert.equal(normalizeCastAction("minor"), "minor");
  assert.equal(normalizeCastAction("major"), "major");
  assert.equal(normalizeCastAction("charge"), "charge");
  assert.equal(normalizeCastAction("full"), "full");
  assert.equal(normalizeCastAction("Reaction"), "reaction");
  assert.equal(normalizeCastAction(" free "), "free");

  // 中文标准名与常见别名
  assert.equal(normalizeCastAction("简要动作"), "swift");
  assert.equal(normalizeCastAction("简"), "swift");
  assert.equal(normalizeCastAction("次要动作"), "minor");
  assert.equal(normalizeCastAction("次"), "minor");
  assert.equal(normalizeCastAction("主要动作"), "major");
  assert.equal(normalizeCastAction("主"), "major");
  assert.equal(normalizeCastAction("蓄力动作"), "charge");
  assert.equal(normalizeCastAction("蓄"), "charge");
  assert.equal(normalizeCastAction("全回合动作"), "full");
  assert.equal(normalizeCastAction("全"), "full");
  assert.equal(normalizeCastAction("反应动作"), "reaction");
  assert.equal(normalizeCastAction("反"), "reaction");
  assert.equal(normalizeCastAction("无"), "free");
  assert.equal(normalizeCastAction("不消耗动作"), "free");
  assert.equal(normalizeCastAction("免费"), "free");
  assert.equal(normalizeCastAction("自由"), "free");

  // 未知值与空值回退
  assert.equal(normalizeCastAction(""), "major");
  assert.equal(normalizeCastAction(null), "major");
  assert.equal(normalizeCastAction(undefined, null), null);
  assert.equal(normalizeCastAction("未知动作", "major"), "major");
  assert.equal(normalizeCastAction("无效", null), null);

  // 扫描全库 18 个含等级公式的 actionCost，验证任意等级解析后都能归一化为标准动作
  const wuxueDir = resolve(root, "data/wuxue");
  let formulaMoveCount = 0;
  for (const file of readdirSync(wuxueDir)) {
    if (!file.endsWith(".json")) continue;
    const books = JSON.parse(readFileSync(resolve(wuxueDir, file), "utf8"));
    for (const book of books) {
      for (const move of book.system?.moves || []) {
        if (typeof move.actionCost === "string" && move.actionCost.includes("@{")) {
          formulaMoveCount++;
          for (const level of [1, 2, 3, 4, 5]) {
            const resolved = resolveActionCostFormula(move.actionCost, {
              level,
              up: level - 1,
              maxLevel: 5
            });
            const normalized = normalizeCastAction(resolved, null);
            assert.ok(
              ["swift", "minor", "major", "charge", "full"].includes(normalized),
              `${book.name}/${move.name} level=${level} 解析结果 ${resolved} 映射异常`
            );
          }
        }
      }
    }
  }
  assert.equal(formulaMoveCount, 18, "全库应包含 18 个使用等级公式的 actionCost");
});

/* -------------------------------------------- */
/*  2. getCastActionLabel & getCastActionChoices */
/* -------------------------------------------- */

test("getCastActionLabel 与 getCastActionChoices 按顺序返回本地化文案与默认后缀", () => {
  assert.equal(getCastActionLabel("reaction"), "反应动作");
  assert.equal(getCastActionLabel("free"), "不消耗动作");
  assert.equal(getCastActionLabel("unknown"), "");

  const choices = getCastActionChoices("charge");
  assert.deepEqual(Object.keys(choices), ["swift", "minor", "major", "charge", "full", "reaction", "free"]);
  assert.equal(choices.charge, "蓄力动作（默认）");
  assert.equal(choices.major, "主要动作");
  assert.equal(choices.free, "不消耗动作");
});

/* -------------------------------------------- */
/*  3. injectCastActionArgs 不可枚举与只读契约     */
/* -------------------------------------------- */

test("injectCastActionArgs 注入不可枚举只读属性且不与脚本局部变量冲突", () => {
  const ctx = { target: "t1", flags: {} };
  injectCastActionArgs(ctx, "reaction");

  assert.equal(ctx.castAction, "reaction");
  assert.equal(ctx.isReaction, true);
  assert.equal(ctx.isFreeAction, false);
  assert.deepEqual(Object.keys(ctx), ["target", "flags"]);
  assert.deepEqual({ ...ctx }, { target: "t1", flags: {} });

  // 严格模式下写入 getter-only 属性抛出 TypeError
  assert.throws(() => { ctx.castAction = "free"; }, TypeError);
  assert.throws(() => { ctx.isReaction = false; }, TypeError);
  assert.throws(() => { ctx.isFreeAction = true; }, TypeError);

  // 模拟脚本沙盒按 Object.keys(ctx) 展开参数：脚本内声明 const isReaction 不会 SyntaxError
  const paramNames = [...Object.keys(ctx), "args"];
  const scriptFn = new Function(
    ...paramNames,
    `
      const isReaction = false;
      const castAction = "custom";
      const isFreeAction = true;
      args.castAction = "free";
      return { local: [castAction, isReaction, isFreeAction], fromArgs: [args.castAction, args.isReaction, args.isFreeAction] };
    `
  );
  const res = scriptFn(...Object.keys(ctx).map(k => ctx[k]), ctx);
  assert.deepEqual(res.local, ["custom", false, true]);
  assert.deepEqual(res.fromArgs, ["reaction", true, false]);

  // 无来源时返回 null / false / false
  const nullCtx = injectCastActionArgs({}, null);
  assert.equal(nullCtx.castAction, null);
  assert.equal(nullCtx.isReaction, false);
  assert.equal(nullCtx.isFreeAction, false);
});

/* -------------------------------------------- */
/*  4. ActionTracker.consumeAction               */
/* -------------------------------------------- */

test("ActionTracker.consumeAction 兼容标准枚举、中文动作并跳过 free/无", async () => {
  actionTrackerEnabled = true;

  const a1 = makeTestActor({ id: "at-1" });
  await ActionTracker.consumeAction(a1, "reaction");
  assert.deepEqual(a1.getFlag("xjzl-system", "actions"), {
    major: true, minor: true, reaction: false, swift: true
  });

  const a2 = makeTestActor({ id: "at-2" });
  await ActionTracker.consumeAction(a2, "charge");
  assert.deepEqual(a2.getFlag("xjzl-system", "actions"), {
    major: false, minor: false, reaction: true, swift: true
  });

  const a3 = makeTestActor({ id: "at-3" });
  await ActionTracker.consumeAction(a3, "全回合动作");
  assert.deepEqual(a3.getFlag("xjzl-system", "actions"), {
    major: false, minor: false, reaction: false, swift: false
  });

  // free / 无 / 不消耗动作 / 未知值均不消耗任何动作
  let setFlagCalled = 0;
  const aFree = makeTestActor({ id: "at-free" });
  aFree.setFlag = async () => { setFlagCalled++; };
  await ActionTracker.consumeAction(aFree, "free");
  await ActionTracker.consumeAction(aFree, "无");
  await ActionTracker.consumeAction(aFree, "不消耗动作");
  await ActionTracker.consumeAction(aFree, "未知动作");
  assert.equal(setFlagCalled, 0);
});

/* -------------------------------------------- */
/*  5. ChatCardManager.resolveCardCastAction     */
/* -------------------------------------------- */

test("ChatCardManager.resolveCardCastAction 正确处理新卡、显式 null 与旧卡兜底", () => {
  assert.equal(ChatCardManager.resolveCardCastAction({ castAction: "reaction", moveId: "basic-attack" }), "reaction");
  assert.equal(ChatCardManager.resolveCardCastAction({ castAction: "蓄力动作" }), "charge");
  assert.equal(ChatCardManager.resolveCardCastAction({ castAction: null, moveId: "creature-attack" }), null);

  // 旧聊天卡缺失 castAction 时的历史兜底
  assert.equal(ChatCardManager.resolveCardCastAction({ moveId: "creature-attack" }), null);
  assert.equal(ChatCardManager.resolveCardCastAction({ moveId: "opportunity-attack" }), "reaction");
  assert.equal(ChatCardManager.resolveCardCastAction({ moveId: "basic-attack" }), "minor");
  assert.equal(
    ChatCardManager.resolveCardCastAction({ moveId: "m1" }, { id: "m1", actionCost: "蓄力动作" }),
    "charge"
  );
  assert.equal(
    ChatCardManager.resolveCardCastAction({ moveId: "m1" }, { id: "m1", actionCost: "无" }),
    "free"
  );
  assert.equal(
    ChatCardManager.resolveCardCastAction({ moveId: "m1" }, { id: "m1", actionCost: "@{max(1,4-@up)|蓄力动作}" }),
    "major"
  );
});

/* -------------------------------------------- */
/*  6. 普攻/趁虚而入、防御侧与延期请求卡透传链路    */
/* -------------------------------------------- */

test("rollBasicAttack 与 applyDamage 全链路正确消费动作、联动暴击并透传施展动作", async () => {
  chatMessages.length = 0;
  consumedActionCalls.length = 0;

  // A. 趁虚而入默认消耗 reaction 且 canCrit=false，attack/check 脚本可读 args.isReaction
  const seenAttack = [];
  const oppActor = makeTestActor({
    id: "opp-1",
    scripts: [
      {
        label: "记录attack",
        trigger: SCRIPT_TRIGGERS.ATTACK,
        active: true,
        script: `args.__seen = { castAction: args.castAction, isReaction: args.isReaction, isFreeAction: args.isFreeAction };`
      }
    ]
  });
  // 通过 spy 捕获传入 runScripts 的上下文（actor.runScripts 真实执行脚本）
  const origRunScripts = oppActor.runScripts.bind(oppActor);
  oppActor.runScripts = async (trigger, ctx, move) => {
    await origRunScripts(trigger, ctx, move);
    if (trigger === SCRIPT_TRIGGERS.ATTACK) {
      seenAttack.push({
        castAction: ctx.castAction,
        isReaction: ctx.isReaction,
        isFreeAction: ctx.isFreeAction,
        keys: Object.keys(ctx)
      });
    }
  };

  const regenTriggers = [];
  oppActor.processRegen = async trigger => regenTriggers.push(trigger);
  await oppActor.rollBasicAttack({ mode: "opportunity", skipDialog: true });
  assert.deepEqual(regenTriggers, ["Attack"]);
  assert.equal(consumedActionCalls.at(-1)?.actionCostStrOrKey, "reaction");
  assert.equal(oppActor.getFlag("xjzl-system", "actions").reaction, false);
  assert.equal(oppActor.getFlag("xjzl-system", "actions").minor, true);
  assert.equal(seenAttack[0].castAction, "reaction");
  assert.equal(seenAttack[0].isReaction, true);
  assert.equal(seenAttack[0].isFreeAction, false);
  assert.equal(seenAttack[0].keys.includes("castAction"), false);
  const oppFlags = chatMessages.at(-1).flags["xjzl-system"];
  assert.equal(oppFlags.castAction, "reaction");
  assert.equal(oppFlags.defaultCastAction, "reaction");
  assert.equal(oppFlags.canCrit, false);

  // B. 普通攻击通过 options.config.castAction="reaction" 未传 canCrit 时，默认关闭 canCrit
  const basicActor = makeTestActor({ id: "basic-1" });
  basicActor.processRegen = async trigger => regenTriggers.push(trigger);
  const basicTriggers = [];
  basicActor.runScripts = trigger => basicTriggers.push(trigger);
  await basicActor.rollBasicAttack({ mode: "basic", config: { castAction: "reaction" } });
  assert.deepEqual(regenTriggers, ["Attack"]);
  assert.equal(basicTriggers.filter(trigger => trigger === SCRIPT_TRIGGERS.ATTACK).length, 1);
  assert.ok(basicTriggers.includes(SCRIPT_TRIGGERS.CALC));
  const basicFlags = chatMessages.at(-1).flags["xjzl-system"];
  assert.equal(basicFlags.castAction, "reaction");
  assert.equal(basicFlags.defaultCastAction, "minor");
  assert.equal(basicFlags.canCrit, false);
  assert.equal(basicActor.getFlag("xjzl-system", "actions").reaction, false);
  assert.equal(basicActor.getFlag("xjzl-system", "actions").minor, true);

  // C. 普通攻击使用 free 动作时不消耗 ActionTracker 标记
  const freeActor = makeTestActor({ id: "free-1" });
  await freeActor.rollBasicAttack({ mode: "basic", config: { castAction: "free" } });
  assert.deepEqual(freeActor.getFlag("xjzl-system", "actions"), {
    major: true, minor: true, reaction: true, swift: true
  });
  assert.equal(chatMessages.at(-1).flags["xjzl-system"].canCrit, true);

  // D. 防御侧 avoided / preDefense / preTake / damaged 与延期结算均收到 castAction
  const observedDefenseStages = [];
  const defender = makeTestActor({
    id: "def-1",
    scripts: [
      {
        label: "avoided记录",
        trigger: SCRIPT_TRIGGERS.AVOIDED,
        active: true,
        script: `args.__log("avoided", args.castAction, args.isReaction, args.isFreeAction);`
      },
      {
        label: "preDefense记录",
        trigger: SCRIPT_TRIGGERS.PRE_DEFENSE,
        active: true,
        script: `args.__log("preDefense", args.castAction, args.isReaction, args.isFreeAction);`
      },
      {
        label: "preTake减伤",
        trigger: SCRIPT_TRIGGERS.PRE_TAKE,
        active: true,
        script: `
          args.__log("preTake", args.castAction, args.isReaction, args.isFreeAction);
          if (args.isReaction) args.output.damage = Math.max(0, args.output.damage - 10);
        `
      },
      {
        label: "damaged记录",
        trigger: SCRIPT_TRIGGERS.DAMAGED,
        active: true,
        script: `args.__log("damaged", args.castAction, args.isReaction, args.isFreeAction);`
      }
    ]
  });
  const origRunDamageScripts = defender._runDamageScripts.bind(defender);
  defender._runDamageScripts = async (trigger, context, opts) => {
    context.__log = (stage, castAction, isReaction, isFreeAction) => {
      observedDefenseStages.push({ stage, castAction, isReaction, isFreeAction });
    };
    return origRunDamageScripts(trigger, context, opts);
  };

  await defender.applyDamage({ amount: 25, type: "waigong", isHit: false, castAction: "reaction" });
  const hitRes = await defender.applyDamage({ amount: 25, type: "waigong", isHit: true, castAction: "reaction" });
  assert.equal(hitRes.finalDamage, 15);
  assert.deepEqual(observedDefenseStages, [
    { stage: "avoided", castAction: "reaction", isReaction: true, isFreeAction: false },
    { stage: "preDefense", castAction: "reaction", isReaction: true, isFreeAction: false },
    { stage: "preTake", castAction: "reaction", isReaction: true, isFreeAction: false },
    { stage: "damaged", castAction: "reaction", isReaction: true, isFreeAction: false }
  ]);

  // E. 延期对抗 _applyResourceHelper 透传 resourceConfig.castAction 到 applyDamage
  observedDefenseStages.length = 0;
  defender.system.resources.hp.value = 100;
  const logText = await ChatCardManager._applyResourceHelper(
    defender,
    { value: 30, type: "waigong", castAction: "reaction" },
    -1,
    { attacker: oppActor }
  );
  assert.ok(logText.includes("20 气血"), `清玉类 preTake 应对延期反应伤害减伤 10 点，实际日志: ${logText}`);
  assert.equal(observedDefenseStages.find(s => s.stage === "preTake")?.isReaction, true);

  // F. ChatCardManager._applyDamage 对新卡与缺失 castAction 的旧卡均完整注入并透传到防御侧
  observedDefenseStages.length = 0;
  defender.system.resources.hp.value = 100;
  const attStages = [];
  const wuxueAttacker = makeTestActor({
    id: "wuxue-att",
    scripts: [
      {
        label: "preDamage记录",
        trigger: SCRIPT_TRIGGERS.PRE_DAMAGE,
        active: true,
        script: `args.__logStage("preDamage", args.castAction, args.isReaction);`
      },
      {
        label: "hit记录",
        trigger: SCRIPT_TRIGGERS.HIT,
        active: true,
        script: `args.__logStage("hit", args.castAction, args.isReaction);`
      },
      {
        label: "hitOnce记录",
        trigger: SCRIPT_TRIGGERS.HIT_ONCE,
        active: true,
        script: `args.__logStage("hit_once", args.castAction, args.isReaction);`
      }
    ]
  });
  const origWuxueRun = wuxueAttacker.runScripts.bind(wuxueAttacker);
  wuxueAttacker.runScripts = async (trigger, ctx, move) => {
    ctx.__logStage = (stage, castAction, isReaction) => attStages.push({ stage, castAction, isReaction });
    return origWuxueRun(trigger, ctx, move);
  };
  const wuxueItem = {
    id: "item-w1",
    name: "测试武学",
    type: "wuxue",
    system: {
      moves: [{ id: "m-1", name: "破敌一式", type: "real", element: "none", actionCost: "主要动作" }]
    }
  };
  const targetDoc = { uuid: "Scene.1.Token.t1", name: "靶子", actor: defender };
  const newCardFlags = {
    actionType: "attack",
    itemId: "item-w1",
    moveId: "m-1",
    moveType: "real",
    castAction: "reaction",
    damage: 25,
    damageType: "waigong",
    canCrit: false,
    forceHit: true,
    targetsResultMap: {}
  };
  const fakeMsg = {
    flags: { "xjzl-system": newCardFlags },
    getFlag: (scope, key) => (scope === "xjzl-system" ? newCardFlags[key] : undefined),
    update: async () => {}
  };
  await ChatCardManager._applyDamage(wuxueAttacker, wuxueItem, newCardFlags, [targetDoc], fakeMsg);
  assert.deepEqual(attStages, [
    { stage: "preDamage", castAction: "reaction", isReaction: true },
    { stage: "hit", castAction: "reaction", isReaction: true },
    { stage: "hit_once", castAction: "reaction", isReaction: true }
  ]);
  assert.equal(observedDefenseStages.find(s => s.stage === "preTake")?.isReaction, true);
  assert.equal(defender.system.resources.hp.value, 85);

  // 旧卡缺失 flags.castAction 时，趁虚而入自动兜底为 reaction 并生效
  attStages.length = 0;
  observedDefenseStages.length = 0;
  defender.system.resources.hp.value = 100;
  const legacyOppItem = {
    id: "basic",
    name: "普通攻击",
    type: "basic",
    system: { moves: [{ id: "opportunity-attack", name: "趁虚而入", type: "basic", element: "none" }] }
  };
  const legacyFlags = {
    actionType: "basic-attack",
    itemId: "basic",
    moveId: "opportunity-attack",
    moveType: "basic",
    damage: 25,
    damageType: "waigong",
    canCrit: false,
    forceHit: true
  };
  const legacyMsg = {
    flags: { "xjzl-system": legacyFlags },
    getFlag: (scope, key) => (scope === "xjzl-system" ? legacyFlags[key] : undefined),
    update: async () => {}
  };
  await ChatCardManager._applyDamage(wuxueAttacker, legacyOppItem, legacyFlags, [targetDoc], legacyMsg);
  assert.deepEqual(attStages, [
    { stage: "preDamage", castAction: "reaction", isReaction: true },
    { stage: "hit", castAction: "reaction", isReaction: true },
    { stage: "hit_once", castAction: "reaction", isReaction: true }
  ]);
  assert.equal(defender.system.resources.hp.value, 85);
});

test("瞄准确认后新中的晕眩会阻止普攻与野兽直接状态", async () => {
  const targetManager = stubs.get(resolve(root, "module/managers/target-manager.mjs")).TargetManager;
  const originalResolve = targetManager.resolveActionTargets;
  const originalSync = targetManager.syncTargets;
  const target = { actor: {} };
  let syncCalls = 0;
  let actorToStun = null;
  try {
    targetManager.resolveActionTargets = async () => ({ targets: [target], resolved: true });
    targetManager.syncTargets = async () => {
      syncCalls += 1;
      actorToStun.xjzlStatuses.stun = true;
    };

    const attacker = makeTestActor({ id: "stunned-after-targeting" });
    attacker.system.resources.morale.value = 12;
    actorToStun = attacker;
    const initialMessages = chatMessages.length;
    const initialActions = consumedActionCalls.length;
    await attacker.rollBasicAttack({ mode: "opportunity" });
    assert.equal(syncCalls, 1);
    assert.equal(chatMessages.length, initialMessages);
    assert.equal(consumedActionCalls.length, initialActions);
    assert.equal(attacker.system.resources.morale.value, 12);

    syncCalls = 0;
    const beast = makeTestActor({ id: "beast-stunned-after-targeting" });
    actorToStun = beast;
    beast.system.abilities = [{ name: "咆哮", isAttack: false, directEffects: [{}] }];
    const messagesBeforeBeast = chatMessages.length;
    await beast.useCreatureAbility(0);
    assert.equal(syncCalls, 1);
    assert.equal(chatMessages.length, messagesBeforeBeast);
  } finally {
    targetManager.resolveActionTargets = originalResolve;
    targetManager.syncTargets = originalSync;
  }
});

/* -------------------------------------------- */
/*  7. 攻击气招命中规则与三组审阅招式修正回归      */
/* -------------------------------------------- */

test("攻击气招按生效模式与伤害类型统一命中规则，且送归咒/雷劈五岳/血遁配置正确", async () => {
  chatMessages.length = 0;

  const caster = makeTestActor({ id: "qi-caster", name: "气招侠" });
  caster.system.resources.morale.value = 50;
  const enemy1 = makeTestActor({ id: "qi-enemy-1", name: "木桩甲" });
  const enemy2 = makeTestActor({ id: "qi-enemy-2", name: "木桩乙" });
  const enemy3 = makeTestActor({ id: "qi-enemy-3", name: "木桩丙" });
  enemy1.system.combat.dodgeTotal = 12; // MockRoll 默认 1d20=15 + hitMod(5) = 20 >= 12 -> 命中

  const makeWuxueItem = (id, moves) => {
    const item = Object.create(XJZLItem.prototype);
    Object.assign(item, {
      id,
      uuid: `Item.${id}`,
      name: "测试武学",
      type: "wuxue",
      actor: caster,
      effects: { getName: () => ({ toObject: () => ({ name: "雷霆", flags: { "xjzl-system": { slug: "leiting", stackable: true } } }) }) },
      system: { tier: 2, moves },
      calculateMoveDamage(moveId) {
        const m = moves.find(x => x.id === moveId);
        return {
          damage: m?.actionType === "buff" ? 0 : 20,
          feint: 0,
          breakdown: "测试面板",
          feintBreakdown: "",
          cost: m?.currentCost || { mp: 0, rage: 0, hp: 0 }
        };
      }
    });
    return item;
  };

  // F. 武学在瞄准中打开配置后结束会话，配置窗应关闭并释放出招锁。
  const targetManager = stubs.get(resolve(root, "module/managers/target-manager.mjs")).TargetManager;
  const originalResolveTargets = targetManager.resolveActionTargets;
  const originalDialogWait = globalThis.foundry.applications.api.DialogV2.wait;
  let signalDialogReady;
  let registeredDialog = null;
  let closeCount = 0;
  const dialogReady = new Promise(resolve => { signalDialogReady = resolve; });
  const interruptedMove = makeWuxueItem("item-interrupted-config", [{
    id: "move-interrupted-config", name: "中断测试", type: "real", damageType: "waigong",
    weaponType: "unarmed", actionCost: "主要动作", currentCost: { mp: 0, rage: 0, hp: 0 }, scripts: []
  }]);
  try {
    targetManager.resolveActionTargets = async ({ onConfigure }) => {
      const configuration = onConfigure({}, { setEditor: editor => { registeredDialog = editor; } });
      await dialogReady;
      assert.ok(registeredDialog);
      await registeredDialog.close();
      assert.equal(await configuration, null);
      return null;
    };
    globalThis.foundry.applications.api.DialogV2.wait = options => new Promise(resolve => {
      const dialog = { close: async () => { closeCount += 1; resolve(null); } };
      options.render?.({}, dialog);
      signalDialogReady(dialog);
    });
    const rolling = interruptedMove.roll("move-interrupted-config");
    await dialogReady;
    assert.equal(interruptedMove._rolling, true);
    await rolling;
    assert.equal(interruptedMove._rolling, false);
    assert.equal(closeCount, 1);
  } finally {
    targetManager.resolveActionTargets = originalResolveTargets;
    globalThis.foundry.applications.api.DialogV2.wait = originalDialogWait;
  }

  // A. 攻击型气招 + 内功（如《血遁》）：正常掷命中骰、不耗士气，且 ChatCardManager._applyDamage 正常复核不报错
  const qiAttackItem = makeWuxueItem("item-qi-atk", [
    {
      id: "m-qi-neigong",
      name: "血遁测试",
      type: "qi",
      actionType: "attack",
      damageType: "neigong",
      element: "yang",
      weaponType: "none",
      actionCost: "次要动作",
      currentCost: { mp: 0, rage: 0, hp: 0 },
      scripts: []
    },
    {
      id: "m-qi-none",
      name: "无类型攻击气招",
      type: "qi",
      actionType: "attack",
      damageType: "none",
      element: "none",
      weaponType: "none",
      actionCost: "次要动作",
      currentCost: { mp: 0, rage: 0, hp: 0 },
      scripts: []
    },
    {
      id: "m-qi-heal",
      name: "治疗气招",
      type: "qi",
      actionType: "heal",
      damageType: "none",
      element: "none",
      weaponType: "none",
      actionCost: "主要动作",
      currentCost: { mp: 0, rage: 0, hp: 0 },
      scripts: []
    }
  ]);

  const targetDoc1 = { uuid: "Scene.1.Token.e1", name: enemy1.name, actor: enemy1 };
  const targetToken1 = { name: enemy1.name, actor: enemy1, document: targetDoc1 };
  await qiAttackItem.roll("m-qi-neigong", { skipDialog: true, targets: [targetToken1] });
  const neigongMsg = chatMessages.at(-1);
  const neigongFlags = neigongMsg.flags["xjzl-system"];
  assert.ok(neigongFlags.rollJSON, "内功攻击气招应生成命中骰 rollJSON");
  assert.equal(neigongFlags.costConsumed.morale, 0, "气招不应消耗士气");
  assert.equal(caster.system.resources.morale.value, 50);

  await ChatCardManager._applyDamage(caster, qiAttackItem, neigongFlags, [targetDoc1], neigongMsg);
  assert.equal(enemy1.system.resources.hp.value, 80, "内功攻击气招应正常复核命中并结算伤害");

  // B. 攻击型气招 + none：仍免骰，走攻击流程
  await qiAttackItem.roll("m-qi-none", { skipDialog: true, targets: [targetToken1] });
  const noneFlags = chatMessages.at(-1).flags["xjzl-system"];
  assert.equal(noneFlags.rollJSON, null, "damageType=none 的攻击气招应免骰");
  assert.equal(noneFlags.actionType, "attack");

  // C. 治疗气招：不掷命中骰
  await qiAttackItem.roll("m-qi-heal", { skipDialog: true, targets: [targetToken1] });
  const healFlags = chatMessages.at(-1).flags["xjzl-system"];
  assert.equal(healFlags.rollJSON, null, "治疗气招不应掷命中骰");
  assert.equal(healFlags.actionType, "heal");

  // D. 源数据断言与《雷劈五岳》空放不因隐式自身获层
  const yuepu = JSON.parse(readFileSync(resolve(root, "data/wuxue/yuepu.json"), "utf8"));
  const songguizhouBook = yuepu.find(b => b.name === "《送归咒-乐谱》");
  const sgzNormal = songguizhouBook.system.moves.find(m => m.name === "乐曲：送归咒");
  const sgzTianlai = songguizhouBook.system.moves.find(m => m.name === "乐曲：送归咒·天籁");
  assert.equal(sgzNormal.type, "real");
  assert.equal(sgzNormal.damageType, "neigong");
  assert.equal("actionType" in sgzNormal, false);
  assert.equal(sgzTianlai.type, "real");
  assert.equal(sgzTianlai.damageType, "neigong");
  assert.equal("actionType" in sgzTianlai, false);

  const other = JSON.parse(readFileSync(resolve(root, "data/wuxue/other.json"), "utf8"));
  const xuedunMove = other.find(b => b.name === "血遁").system.moves[0];
  assert.equal(xuedunMove.type, "qi");
  assert.equal(xuedunMove.actionType, "attack");
  assert.equal(xuedunMove.damageType, "neigong");

  const daofa = JSON.parse(readFileSync(resolve(root, "data/wuxue/daofa.json"), "utf8"));
  const leipiMove = daofa.find(b => b.name === "神雷九刀").system.moves.find(m => m.name === "雷劈五岳");
  assert.equal(leipiMove.type, "qi");
  assert.equal(leipiMove.actionType, "buff");
  assert.equal(leipiMove.damageType, "none");
  assert.equal(leipiMove.scripts.some(s => s.trigger === "calc"), false);

  // 运行真实《雷劈五岳》hit_once 脚本：验证 _applyHeal 隐式选中自身时获得 0 层，选 3 名敌人按 lvl=1 上限获得 2 层
  const addedStacks = [];
  const origAddEffect = globalThis.game.xjzl.api.effects.addEffect;
  globalThis.game.xjzl.api.effects.addEffect = async (_actor, _eff, count) => {
    addedStacks.push(count);
    return { name: "雷霆" };
  };
  try {
    const leipiRuntimeMove = { ...leipiMove, id: "m-leipi", computedLevel: 1, currentCost: { mp: 4, rage: 0, hp: 0 } };
    const leipiItem = makeWuxueItem("item-leipi", [leipiRuntimeMove]);
    const leipiFlags = { actionType: "buff", itemId: "item-leipi", moveId: "m-leipi", damage: 0 };
    const casterWithRealScripts = makeTestActor({
      id: caster.id,
      name: caster.name,
      scripts: leipiRuntimeMove.scripts
    });
    leipiItem.actor = casterWithRealScripts;

    const leipiMsg = { isOwner: true, update: async () => {} };
    // 空放场景（chat-manager 隐式回退将 targets 设为 [casterWithRealScripts]）
    await ChatCardManager._applyHeal(casterWithRealScripts, leipiItem, leipiFlags, [casterWithRealScripts], leipiMsg);
    assert.deepEqual(addedStacks, [], "《雷劈五岳》空放默认选中自身时不应获得雷霆");

    // 命中 3 名敌方目标（lvl=1 上限 2 层）
    await ChatCardManager._applyHeal(casterWithRealScripts, leipiItem, leipiFlags, [enemy1, enemy2, enemy3], leipiMsg);
    assert.deepEqual(addedStacks, [2], "《雷劈五岳》命中 3 名有效目标时应按等级上限获得 2 层雷霆");
  } finally {
    globalThis.game.xjzl.api.effects.addEffect = origAddEffect;
  }

  // E. _promptRollConfiguration 初始显隐与 canCrit 默认值验证：纯 Buff / 治疗气招仅隐藏暴击区，勾选默认值仍由施展动作决定
  const capturedContexts = [];
  const origWait = globalThis.foundry.applications.api.DialogV2.wait;
  globalThis.foundry.applications.api.DialogV2.wait = async () => ({});
  renderTemplateSpy = (tpl, ctx) => {
    if (tpl.endsWith("roll-config.hbs")) capturedContexts.push(ctx);
  };
  try {
    await qiAttackItem._promptRollConfiguration(
      { name: "纯Buff", type: "qi", actionType: "buff", damageType: "none", actionCost: "主要动作" },
      "buff"
    );
    await qiAttackItem._promptRollConfiguration(
      { name: "反应Buff", type: "qi", actionType: "buff", damageType: "none", actionCost: "反应动作" },
      "buff"
    );
    await qiAttackItem._promptRollConfiguration(
      { name: "治疗气招", type: "qi", actionType: "heal", damageType: "none", actionCost: "主要动作" },
      "heal"
    );
    await qiAttackItem._promptRollConfiguration(
      { name: "攻击气招", type: "qi", actionType: "attack", damageType: "neigong", actionCost: "次要动作" },
      "attack"
    );
    await qiAttackItem._promptRollConfiguration(
      { name: "反击", type: "counter", damageType: "waigong", actionCost: "反应动作" },
      "attack"
    );

    const [buffMajor, buffReaction, healMajor, atkQiMinor, counterMove] = capturedContexts;
    assert.equal(buffMajor.showCritSection, false);
    assert.equal(buffMajor.canCrit, true);
    assert.equal(buffMajor.hideDamageType, true);
    assert.equal(buffMajor.hideDesperate, true);
    assert.equal(buffReaction.showCritSection, false);
    assert.equal(buffReaction.canCrit, false);
    assert.equal(healMajor.showCritSection, false);
    assert.equal(healMajor.canCrit, true);
    assert.equal(atkQiMinor.showCritSection, true);
    assert.equal(atkQiMinor.canCrit, true);
    assert.equal(atkQiMinor.needsAttack, true);
    assert.equal(counterMove.showCritSection, false);
    assert.equal(counterMove.canCrit, false);
  } finally {
    globalThis.foundry.applications.api.DialogV2.wait = origWait;
    renderTemplateSpy = null;
  }
});

test("Phase 2 源数据静态校验：actionCost 修正、触发器合法、无重名顶层变量、A 类无二次动作弹窗", () => {
  const validTriggers = new Set([
    "passive", "calc", "preAttack", "attack", "check", "preDamage",
    "hit", "hit_once", "avoided", "preDefense", "preTake", "dying",
    "death", "damaged", "resourceChanged", "combatStart", "turnStart", "turnEnd"
  ]);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const commonParams = ["args", "actor", "system", "S", "console", "game", "ui", "trigger", "Macros", "thisItem", "thisEffect", "ask"];
  const triggerParams = {
    passive: ["args", "actor", "system", "S", "console", "game", "ui", "trigger", "Macros", "thisItem", "thisEffect", "move"],
    calc: ["move", "item", "baseData", "output", ...commonParams],
    preAttack: ["move", "item", "attacker", "costConfig", "scriptFlags", "abort", "abortReason", "allowDamageModifiers", ...commonParams],
    attack: ["move", "item", "attacker", "weapon", "actionType", "allowDamageModifiers", "damageType", "type", "element", "costConsumed", "flags", ...commonParams],
    check: ["target", "attacker", "item", "move", "weapon", "scriptFlags", "flags", ...commonParams],
    preDamage: ["allowDamageModifiers", "targetCount", "targets", "attacker", "target", "targetTokenUuid", "item", "move", "weapon", "scriptFlags", "element", "outcome", "targetKanpo", "config", "isManual", ...commonParams],
    hit: ["target", "attacker", "targetTokenUuid", "item", "move", "weapon", "actionType", "damageType", "type", "element", "isHit", "isCrit", "isBroken", "hpLost", "hutiLost", "mpLost", "baseDamage", "damageConfig", "targetKanpo", "finalDamage", "isDying", "isDead", "damageResult", "scriptFlags", "isAttack", "isHeal", "isBuff", "isManual", "baseAmount", "finalAmount", "healAmount", "ignoreBlock", "ignoreDefense", "ignoreStance", "isBuffOnly", ...commonParams],
    hit_once: ["targets", "hitCount", "attacker", "item", "move", "weapon", "actionType", "damageType", "type", "element", "baseDamage", "hasCrit", "totalHealAmount", "isHeal", "costConsumed", "isManual", "scriptFlags", ...commonParams],
    preTake: ["attacker", "target", "targetTokenUuid", "type", "damageType", "element", "baseDamage", "calcDamage", "isCrit", "isBroken", "move", "item", "config", "output", ...commonParams]
  };

  const loadJson = rel => JSON.parse(readFileSync(resolve(root, rel), "utf8"));
  const findMove = (rel, book, moveName) => {
    const arr = loadJson(rel);
    const b = arr.find(x => x.name.includes(book));
    assert.ok(b, `missing book ${book} in ${rel}`);
    const moves = b.system.moves.filter(m => m.name === moveName || m.name.includes(moveName));
    assert.ok(moves.length > 0, `missing move ${moveName} in ${book}`);
    return { book: b, moves };
  };
  const validateScripts = (scripts, loc) => {
    for (const s of (scripts || [])) {
      assert.ok(validTriggers.has(s.trigger), `${loc}: invalid trigger ${s.trigger}`);
      const params = Array.from(new Set(triggerParams[s.trigger] || commonParams)).join(", ");
      assert.doesNotThrow(() => {
        if (s.trigger === "passive" || s.trigger === "calc") {
          new Function(params, s.script || "");
        } else {
          new AsyncFunction(params, s.script || "");
        }
      }, `${loc} [${s.label}/${s.trigger}] failed sandbox compile`);
    }
  };

  // A1 & C7 actionCost 修正
  const { moves: hunshui } = findMove("data/wuxue/canglancaobang.json", "船拳", "浑水摸鱼");
  assert.equal(hunshui[0].actionCost, "主要动作");
  const { moves: guitiya } = findMove("data/wuxue/daofa.json", "三板斧", "鬼剔牙");
  assert.equal(guitiya[0].actionCost, "主要动作");

  // 全部 Phase 2 改造条目清单校验
  const moveTargets = [
    ["data/wuxue/canglancaobang.json", "船拳", "浑水摸鱼"],
    ["data/wuxue/emeipai.json", "玉女剑法", "青女素娥"],
    ["data/wuxue/gongchuagn2026.json", "皴山泼江九法", "悬泉飞瀑"],
    ["data/wuxue/jianfa.json", "万剑诀", "尘剑悠然"],
    ["data/wuxue/qimen.json", "天狼箭", "射天狼"],
    ["data/wuxue/sanshou.json", "鹿衔花", "鹿衔花"],
    ["data/wuxue/tushou.json", "空明掌法", "空空如也"],
    ["data/wuxue/xiao.json", "越瘴羽弓", "瘴羽劲射"],
    ["data/wuxue/qinwangfu.json", "鸳鸯双刀", "龙凤双笙"],
    ["data/wuxue/daofa.json", "正两仪双刀", "颠倒阴阳"],
    ["data/wuxue/huashanpai.json", "独孤剑诀", "破剑诀"],
    ["data/wuxue/huashanpai.json", "独孤剑诀", "破索诀（失传）"],
    ["data/wuxue/huashanpai.json", "独孤剑诀", "破掌诀（失传）"],
    ["data/wuxue/huashanpai.json", "独孤剑诀", "破刀诀（失传）"],
    ["data/wuxue/huashanpai.json", "独孤剑诀", "破枪诀（失传）"],
    ["data/wuxue/huashanpai.json", "独孤剑诀", "破鞭诀（失传）"],
    ["data/wuxue/qingtianmen.json", "玄铁五剑", "斩钢削铁"],
    ["data/wuxue/other2.json", "玄蛇索魂", "地蟒翻身"],
    ["data/wuxue/sihaibiaomeng.json", "地术拳", "海底跤龙"],
    ["data/wuxue/tushou.json", "螳螂拳", "螳螂叩首"],
    ["data/wuxue/xiao.json", "长生绝", "虚实相生"],
    ["data/wuxue/bishou.json", "百笔绘", "山坠石"],
    ["data/wuxue/bishou.json", "囚徒刺", "人入囚笼"],
    ["data/wuxue/canglancaobang.json", "孤峰狂剑", "石破天惊"],
    ["data/wuxue/canglancaobang.json", "破船锥法", "凿船破板"],
    ["data/wuxue/canglancaobang.json", "破船锥法", "恶蛟索命"],
    ["data/wuxue/canglancaobang.json", "破船锥法", "凿龙断骨"],
    ["data/wuxue/daofa.json", "三板斧", "鬼剔牙"],
    ["data/wuxue/fenghuayuan.json", "刃下心", "玄天引地"],
    ["data/wuxue/gaibang.json", "莲花掌法", "藕断丝连"],
    ["data/wuxue/gongchuagn2026.json", "四藤绞虎阵", "万藤穿心"],
    ["data/wuxue/gunfa.json", "疯魔棍法", "疯癫乱棍"],
    ["data/wuxue/huashanpai.json", "西岳三仙剑", "一命归阴"],
    ["data/wuxue/jianfa.json", "仙授剑法", "白骨成丘山"],
    ["data/wuxue/mingjiao.json", "鹰爪擒拿手", "鹰撮霆击"],
    ["data/wuxue/qimen.json", "六合圈", "羽飞双擎"],
    ["data/wuxue/qingtianmen.json", "神剑四式", "快势-惊雷闪电"],
    ["data/wuxue/sihaibiaomeng.json", "百鸟朝凤枪", "鸾凤分飞"],
    ["data/wuxue/tushou.json", "碎石脚", "碎石开山"],
    ["data/wuxue/tushou.json", "惊涛骇浪掌", "大浪淘沙"],
    ["data/wuxue/wanfosi.json", "八部天龙剑", "天人掷电"],
    ["data/wuxue/xiao.json", "沧澜水刃", "浪涌穿舟"],
    ["data/wuxue/xiao.json", "长生绝", "万象更新"],
    ["data/wuxue/xiao.json", "七秀七绝", "梨花飘雪"],
    ["data/wuxue/zhenwujiao.json", "太极剑法", "剑化阴阳"],
    ["data/wuxue/zhenwujiao.json", "全真剑法", "一叶扁舟"],
    ["data/wuxue/zhenwujiao.json", "青萍剑法", "古月沉江"],
    ["data/wuxue/zhenwujiao.json", "太极拳", "蛟龙出海"],
    ["data/wuxue/daofa.json", "三板斧", "掏耳朵"],
    ["data/wuxue/sanshou.json", "太阴伏魔掌", "太阴伏魔掌"],
    ["data/wuxue/tushou.json", "灭神掌", "苍生尽灭"],
    ["data/wuxue/qinwangfu.json", "五郎八卦棍", "挑纵手"],
    ["data/wuxue/yueqi.json", "清平曲", "白发谁家翁媪"],
    ["data/wuxue/gunfa.json", "极烈神枪", "焚江"],
    ["data/wuxue/tushou.json", "空明掌法", "司空见惯"]
  ];

  // A 类 10 项（前 10 个）须全部移除 DialogV2.confirm
  for (let i = 0; i < moveTargets.length; i++) {
    const [rel, book, mv] = moveTargets[i];
    const { moves } = findMove(rel, book, mv);
    for (const m of moves) {
      validateScripts(m.scripts, `${book}/${m.name}`);
      if (i < 10) {
        for (const s of (m.scripts || [])) {
          assert.equal(s.script.includes("DialogV2.confirm"), false, `A 类 ${book}/${m.name} 不应保留 DialogV2.confirm`);
        }
      }
    }
  }

  // D 类跨物品与 AE 脚本校验
  const gunfa = loadJson("data/wuxue/gunfa.json");
  const fenjiangAE = gunfa.find(b => b.name.includes("极烈神枪")).effects.find(e => e.name === "焚江煮海");
  validateScripts(fenjiangAE.flags["xjzl-system"].scripts, "焚江煮海 AE");

  const blade = loadJson("data/weapons/blade.json").find(i => i.name === "绣春刀");
  validateScripts(blade.system.scripts, "绣春刀");
  const unarmed = loadJson("data/weapons/unarmed.json").find(i => i.name === "破云指环");
  validateScripts(unarmed.system.scripts, "破云指环");
  for (const [f, n] of [
    ["data/armor/head.json", "清玉头饰"],
    ["data/armor/top.json", "清玉上衣"],
    ["data/armor/bottom.json", "清玉下衣"],
    ["data/armor/shoes.json", "清玉鞋"]
  ]) {
    const armor = loadJson(f).find(i => i.name === n);
    validateScripts(armor.system.scripts, n);
  }
  const wujue = loadJson("data/neigong/jianghushili3.json").find(i => i.name === "《五绝神典》");
  validateScripts(wujue.system.config.stage1.scripts, "五绝神典 stage1");
  validateScripts(wujue.system.config.stage2.scripts, "五绝神典 stage2");
  validateScripts(wujue.system.config.stage3.scripts, "五绝神典 stage3");
});

test("Phase 2 合集包脚本行为回归：A/B/C/D 类核心脚本在真实沙盒签名下的执行语义", async () => {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const loadJson = rel => JSON.parse(readFileSync(resolve(root, rel), "utf8"));
  const getMove = (rel, book, moveName, index = 0) => {
    const b = loadJson(rel).find(x => x.name.includes(book));
    const matches = b.system.moves.filter(m => m.name === moveName || m.name.includes(moveName));
    return { bookData: b, moveData: matches[index] };
  };

  const makeMockEffect = (name, slug, { stacks = 1, statuses = [], flags = {} } = {}) => ({
    name,
    statuses: new Set(statuses),
    flags: { "xjzl-system": { slug, stacks, ...flags } },
    getFlag(scope, key) { return this.flags?.[scope]?.[key]; },
    async setFlag(scope, key, val) {
      this.flags[scope] ??= {};
      this.flags[scope][key] = val;
    }
  });

  const makeSandboxActor = ({ id, name, uuid, effects = [], stats = {}, stanceActive = false, stopStanceSpy = null, applyDamageSpy = null } = {}) => {
    const actorObj = {
      id: id ?? `a-${++sequence}`,
      name: name ?? "测试角色",
      uuid: uuid ?? `Actor.${id ?? sequence}`,
      type: "character",
      effects: [...effects],
      statuses: new Set(effects.flatMap(e => [...(e.statuses ?? [])])),
      system: {
        stats: {
          liliang: { total: 50 },
          neixi: { total: 50 },
          shencai: { total: 50 },
          ...stats
        },
        arts: { zuohua: { total: 4 } },
        martial: { stanceActive },
        resources: { mp: { value: 100 }, rage: { value: 10 }, hp: { value: 100 } }
      },
      prototypeToken: { disposition: 1 },
      getActiveTokens: () => [],
      getFlag: () => undefined,
      showFloatyText: () => {},
      async stopStance() {
        this.system.martial.stanceActive = false;
        stopStanceSpy?.(this);
      },
      async applyDamage(data) {
        applyDamageSpy?.(this, data);
        return { finalDamage: data.amount };
      }
    };
    return actorObj;
  };

  const makeBookItem = (bookData, ownerActor) => ({
    id: `item-${++sequence}`,
    uuid: `Item.${sequence}`,
    name: bookData.name,
    type: bookData.type,
    img: bookData.img,
    actor: ownerActor,
    effects: {
      getName: n => {
        const raw = (bookData.effects || []).find(e => e.name === n);
        if (!raw) return null;
        return {
          ...structuredClone(raw),
          toObject: () => structuredClone(raw)
        };
      }
    }
  });

  const counterStore = new WeakMap();
  const makeMockCounters = (boundActor, boundEffect = null) => {
    const getMap = (a) => {
      if (!counterStore.has(a)) counterStore.set(a, new Map());
      return counterStore.get(a);
    };
    const slot = (key, opts = {}) => {
      const scope = opts.scope ?? "actor";
      const eff = opts.effect ?? boundEffect;
      const scopeId = scope === "effect" ? (eff?.id ?? eff?.getFlag?.("xjzl-system", "slug") ?? "") : "";
      return `${scope}:${scopeId}:${opts.castId ?? ""}:${key}`;
    };
    return {
      get(key, opts = {}) { return getMap(opts.target ?? boundActor).get(slot(key, opts)); },
      has(key, opts = {}) { return getMap(opts.target ?? boundActor).has(slot(key, opts)); },
      async set(key, value, opts = {}) { getMap(opts.target ?? boundActor).set(slot(key, opts), value); return value; },
      async remove(key, opts = {}) { return getMap(opts.target ?? boundActor).delete(slot(key, opts)); }
    };
  };

  const execScripts = async (scripts, trigger, { actor, context, castAction = null, thisItem = null, thisEffect = null, askFn = null, macrosMock = null, countersMock = null } = {}) => {
    const ctx = { ...context };
    if (castAction !== undefined) injectCastActionArgs(ctx, castAction);
    const sandbox = {
      ...ctx,
      args: ctx,
      actor,
      system: actor.system,
      S: actor.system,
      console,
      game: globalThis.game,
      ui: globalThis.ui,
      trigger,
      Macros: macrosMock ?? { requestContest: async () => ({}), requestSave: async () => ({}) },
      thisItem,
      thisEffect,
      counters: countersMock ?? makeMockCounters(actor, thisEffect),
      ask: askFn ?? (async () => ({ status: "cancelled" }))
    };
    for (const s of (scripts || [])) {
      if (s.trigger !== trigger || s.active === false) continue;
      const fn = new AsyncFunction(...Object.keys(sandbox), s.script);
      await fn(...Object.values(sandbox));
    }
    return ctx;
  };

  // 保存并替换可恢复的全局 mock
  const origAddEffect = globalThis.game.xjzl.api.effects.addEffect;
  const origRemoveEffect = globalThis.game.xjzl.api.effects.removeEffect;
  const origGetStatus = globalThis.game.xjzl.api.effects.getStatus;
  const origAura = globalThis.game.xjzl.aura;
  const origFromUuid = globalThis.fromUuid;
  const origTokenDisp = globalThis.CONST.TOKEN_DISPOSITIONS;
  const origDialogConfirm = globalThis.foundry.applications.api.DialogV2.confirm;

  const addedLog = [];
  const removedLog = [];
  const contestLog = [];
  const auraCreateLog = [];

  globalThis.CONST.TOKEN_DISPOSITIONS = { FRIENDLY: 1, NEUTRAL: 0, HOSTILE: -1 };
  globalThis.game.xjzl.api.effects.addEffect = async (targetActor, effOrId, count = 1) => {
    const slug = typeof effOrId === "string" ? effOrId : (effOrId.id || effOrId.flags?.["xjzl-system"]?.slug);
    const name = typeof effOrId === "string" ? effOrId : (effOrId.name || slug);
    addedLog.push({ actorId: targetActor.id, slug, count, effOrId });
    const existing = targetActor.effects.find(e => e.getFlag("xjzl-system", "slug") === slug);
    if (existing) {
      existing.flags["xjzl-system"].stacks = (existing.flags["xjzl-system"].stacks || 1) + count;
      return existing;
    }
    const created = makeMockEffect(name, slug, {
      stacks: count,
      statuses: slug === "prone" ? ["prone"] : [],
      flags: typeof effOrId === "object" ? (effOrId.flags?.["xjzl-system"] || {}) : {}
    });
    targetActor.effects.push(created);
    if (slug === "prone") targetActor.statuses.add("prone");
    return created;
  };
  globalThis.game.xjzl.api.effects.removeEffect = async (targetActor, slug, amount = 1) => {
    removedLog.push({ actorId: targetActor.id, slug, amount });
    const idx = targetActor.effects.findIndex(e => e.getFlag("xjzl-system", "slug") === slug);
    if (idx === -1) return;
    const eff = targetActor.effects[idx];
    const cur = eff.flags["xjzl-system"].stacks || 1;
    if (cur <= amount) {
      targetActor.effects.splice(idx, 1);
      if (slug === "prone") targetActor.statuses.delete("prone");
    } else {
      eff.flags["xjzl-system"].stacks = cur - amount;
    }
  };
  globalThis.game.xjzl.api.effects.getStatus = id => ({ id, name: id, flags: { "xjzl-system": { slug: id } } });
  globalThis.game.xjzl.aura = { create: async (_a, opts) => { auraCreateLog.push(opts); return { id: "reg-1" }; }, queryTokens: async () => [] };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => { throw new Error("Unexpected DialogV2.confirm!"); };

  try {
    const resetLogs = () => {
      addedLog.length = 0;
      removedLog.length = 0;
      contestLog.length = 0;
      auraCreateLog.length = 0;
      chatMessages.length = 0;
    };
    const macrosSpy = {
      requestContest: async opts => { contestLog.push(opts); return {}; },
      requestSave: async opts => { contestLog.push(opts); return {}; }
    };

    // 1. A1 浑水摸鱼
    {
      resetLogs();
      const { bookData, moveData } = getMove("data/wuxue/canglancaobang.json", "船拳", "浑水摸鱼");
      const actor = makeSandboxActor();
      const target = makeSandboxActor({ effects: [makeMockEffect("下盘不稳", "unstable")] });
      const ctxMajor = await execScripts(moveData.scripts, "check", {
        actor, castAction: "major", thisItem: makeBookItem(bookData, actor),
        context: { target, move: { ...moveData, computedLevel: 1 }, flags: { grantFeint: 0 } }
      });
      assert.equal(ctxMajor.flags.grantFeint, 0);
      const ctxReact = await execScripts(moveData.scripts, "check", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
        context: { target, move: { ...moveData, computedLevel: 1 }, flags: { grantFeint: 0 } }
      });
      assert.equal(ctxReact.flags.grantFeint, 1);
    }

    // 2. A2 青女素娥
    {
      const { bookData, moveData } = getMove("data/wuxue/emeipai.json", "玉女剑法", "青女素娥");
      const actor = makeSandboxActor();
      const ctxMajor = await execScripts(moveData.scripts, "attack", {
        actor, castAction: "major", thisItem: makeBookItem(bookData, actor),
        context: { move: { ...moveData, computedLevel: 2 }, flags: { damageResult: { damage: 20, breakdown: "" } } }
      });
      assert.equal(ctxMajor.flags.damageResult.damage, 20);
      const ctxCharge = await execScripts(moveData.scripts, "attack", {
        actor, castAction: "charge", thisItem: makeBookItem(bookData, actor),
        context: { move: { ...moveData, computedLevel: 2 }, flags: { damageResult: { damage: 20, breakdown: "" } } }
      });
      assert.equal(ctxCharge.flags.damageResult.damage, 30);
    }

    // 3. A3 悬泉飞瀑 & A4 尘剑悠然
    {
      resetLogs();
      const { bookData: b3, moveData: m3 } = getMove("data/wuxue/gongchuagn2026.json", "皴山泼江九法", "悬泉飞瀑");
      const actor = makeSandboxActor();
      const target = makeSandboxActor();
      await execScripts(m3.scripts, "hit", {
        actor, castAction: "major", thisItem: makeBookItem(b3, actor),
        context: { target, isHit: true, move: { ...m3, computedLevel: 1 } }
      });
      assert.equal(addedLog.filter(x => x.slug === "prone").length, 1);
      assert.equal(chatMessages.length, 0);

      await execScripts(m3.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(b3, actor),
        context: { target, isHit: true, move: { ...m3, computedLevel: 1 } }
      });
      assert.equal(chatMessages.length, 1);
      assert.equal(chatMessages[0].content.includes("手动扣除反应动作"), false);

      resetLogs();
      const { bookData: b4, moveData: m4 } = getMove("data/wuxue/jianfa.json", "万剑诀", "尘剑悠然");
      await execScripts(m4.scripts, "hit", {
        actor, castAction: "major", thisItem: makeBookItem(b4, actor), macrosMock: macrosSpy,
        context: { target, isHit: true, move: { ...m4, computedLevel: 1 } }
      });
      assert.equal(contestLog.length, 0);
      await execScripts(m4.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(b4, actor), macrosMock: macrosSpy,
        context: { target, isHit: true, move: { ...m4, computedLevel: 1 } }
      });
      assert.equal(contestLog.length, 1);
      assert.equal(contestLog[0].type, "wuxing");
    }

    // 4. A5 射天狼
    {
      resetLogs();
      const { bookData, moveData } = getMove("data/wuxue/qimen.json", "天狼箭", "射天狼");
      assert.equal(moveData.scripts.some(s => s.trigger === "attack"), false);
      const actor = makeSandboxActor();
      const stopped = [];
      const target = makeSandboxActor({ stanceActive: true, stopStanceSpy: t => stopped.push(t.id) });
      // 常规蓄力不弹窗
      await execScripts(moveData.scripts, "hit", {
        actor, castAction: "charge", thisItem: makeBookItem(bookData, actor),
        askFn: async () => { throw new Error("charge should not ask"); },
        context: { target, isHit: true, move: { ...moveData, computedLevel: 1 } }
      });
      // 反应且确认半空：破架 + pofang + prone
      await execScripts(moveData.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
        askFn: async () => ({ status: "answered", action: "airborne" }),
        context: { target, isHit: true, move: { ...moveData, computedLevel: 1 } }
      });
      assert.deepEqual(stopped, [target.id]);
      assert.deepEqual(addedLog.map(x => x.slug), ["pofang", "prone"]);
    }

    // 5. A6 鹿衔花（外功与内功两版）
    {
      for (const idx of [0, 1]) {
        resetLogs();
        const { bookData, moveData } = getMove("data/wuxue/sanshou.json", "鹿衔花", "鹿衔花", idx);
        const actor = makeSandboxActor();
        const target = makeSandboxActor();
        await execScripts(moveData.scripts, "hit", {
          actor, castAction: "major", thisItem: makeBookItem(bookData, actor),
          context: { target, isHit: true, move: { ...moveData, computedLevel: 1 } }
        });
        assert.deepEqual(addedLog.map(x => x.slug), ["prone"]);

        resetLogs();
        await execScripts(moveData.scripts, "hit", {
          actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
          context: { target, isHit: true, move: { ...moveData, computedLevel: 1 } }
        });
        assert.deepEqual(addedLog.map(x => x.slug), ["prone", "unstable"]);
      }
    }

    // 6. A7 空空如也 & D9 司空见惯
    {
      resetLogs();
      const { bookData, moveData: kongkong } = getMove("data/wuxue/tushou.json", "空明掌法", "空空如也");
      const { moveData: sikong } = getMove("data/wuxue/tushou.json", "空明掌法", "司空见惯");
      const actor = makeSandboxActor();
      const target = makeSandboxActor();
      const atkMajor = await execScripts(kongkong.scripts, "attack", {
        actor, castAction: "major", thisItem: makeBookItem(bookData, actor),
        context: { move: { ...kongkong, computedLevel: 1 }, flags: { forceHit: false, damageResult: { breakdown: "" } } }
      });
      assert.equal(atkMajor.flags.forceHit, false);

      const atkReact = await execScripts(kongkong.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
        context: { move: { ...kongkong, computedLevel: 1 }, flags: { forceHit: false, damageResult: { breakdown: "" } } }
      });
      assert.equal(atkReact.flags.forceHit, true);

      const preDmgReact = await execScripts(kongkong.scripts, "preDamage", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
        context: { target, move: { ...kongkong, computedLevel: 1 }, config: { skipDamage: false } }
      });
      assert.equal(preDmgReact.config.skipDamage, true);

      await execScripts(kongkong.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor), macrosMock: macrosSpy,
        context: {
          target, isHit: true, isCrit: false, isBroken: false, targetKanpo: 0,
          move: { ...kongkong, computedLevel: 1 },
          damageConfig: { amount: 40, type: "neigong", element: "rou" }
        }
      });
      assert.equal(contestLog[0].outcome.win.targetDamage.castAction, "reaction");

      resetLogs();
      await execScripts(sikong.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor), macrosMock: macrosSpy,
        context: {
          target, isHit: true, isCrit: false, isBroken: false, targetKanpo: 0, baseDamage: 30,
          move: { ...sikong, computedLevel: 1 },
          damageConfig: { amount: 30, type: "neigong", element: "rou" }
        }
      });
      assert.equal(contestLog[0].outcome.win.targetDamage.castAction, "reaction");
    }

    // 7. A8 瘴羽劲射（含无重名 target 变量回归 + 不传 castAction）
    {
      resetLogs();
      const { bookData, moveData } = getMove("data/wuxue/xiao.json", "越瘴羽弓", "瘴羽劲射");
      const actor = makeSandboxActor();
      const dmgCalls = [];
      const target = makeSandboxActor({ applyDamageSpy: (_t, d) => dmgCalls.push(d) });
      const atkReact = await execScripts(moveData.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
        context: { move: { ...moveData, computedLevel: 2 }, flags: { alwaysHit: false } }
      });
      assert.equal(atkReact.flags.alwaysHit, true);

      await execScripts(moveData.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor),
        context: { target, isHit: true, move: { ...moveData, computedLevel: 2 } }
      });
      assert.equal(dmgCalls.length, 1);
      assert.equal(dmgCalls[0].amount, 20);
      assert.equal(dmgCalls[0].type, "poison");
      assert.equal("castAction" in dmgCalls[0], false, "A8 额外毒伤不应透传 castAction");
      assert.ok(addedLog.some(x => x.slug === "prone"));
    }

    // 8. A9 龙凤双笙 & A10 颠倒阴阳
    {
      resetLogs();
      const { bookData: b9, moveData: m9 } = getMove("data/wuxue/qinwangfu.json", "鸳鸯双刀", "龙凤双笙");
      const actor = makeSandboxActor({ effects: [makeMockEffect("仁者", "renzhe", { stacks: 2 })] });
      const preCtx = await execScripts(m9.scripts, "preAttack", {
        actor, castAction: "charge", thisItem: makeBookItem(b9, actor),
        context: { move: { ...m9, computedLevel: 1 }, scriptFlags: {} }
      });
      assert.equal(preCtx.scriptFlags.consumeRenzhe, true);
      const atkCtx = await execScripts(m9.scripts, "attack", {
        actor, castAction: "charge", thisItem: makeBookItem(b9, actor),
        context: { move: { ...m9, computedLevel: 1 }, flags: { ...preCtx.scriptFlags, damageResult: { damage: 30, breakdown: "" } } }
      });
      assert.equal(atkCtx.flags.damageResult.damage, 50);
      assert.equal(removedLog[0].slug, "renzhe");

      resetLogs();
      const { bookData: b10, moveData: m10 } = getMove("data/wuxue/daofa.json", "正两仪双刀", "颠倒阴阳");
      const item10 = makeBookItem(b10, actor);
      const actor10 = makeSandboxActor({ effects: [makeMockEffect("阴阳调和", "yinyangtiaohe")] });
      const target10 = makeSandboxActor();
      const atk10 = await execScripts(m10.scripts, "attack", {
        actor: actor10, castAction: "charge", thisItem: item10,
        askFn: async () => ({ status: "answered", action: "team" }),
        context: { move: { ...m10, computedLevel: 1 }, flags: { damageResult: { damage: 40, breakdown: "" } } }
      });
      assert.equal(atk10.flags.damageResult.damage, 50); // + floor(50 * 0.2) = 10
      assert.equal(atk10.flags.isTeamAttack, true);

      // 非合击手动结算不应施加阴阳逆乱
      await execScripts(m10.scripts, "hit", {
        actor: actor10, castAction: "major", thisItem: item10,
        context: { target: target10, isHit: true, isManual: true, move: { ...m10, computedLevel: 1 }, scriptFlags: {} }
      });
      assert.equal(addedLog.some(x => x.slug === "yinyangniluan"), false, "单独出招即使手动结算也不应施加阴阳逆乱");

      // 自动与手动结算在持有合击标记时均应施加阴阳逆乱
      await execScripts(m10.scripts, "hit", {
        actor: actor10, castAction: "charge", thisItem: item10,
        context: { target: target10, isHit: true, isManual: false, move: { ...m10, computedLevel: 1 }, scriptFlags: { isTeamAttack: true } }
      });
      assert.ok(addedLog.some(x => x.slug === "yinyangniluan"));

      resetLogs();
      await execScripts(m10.scripts, "hit", {
        actor: actor10, castAction: "charge", thisItem: item10,
        context: { target: target10, isHit: true, isManual: true, move: { ...m10, computedLevel: 1 }, scriptFlags: { isTeamAttack: true } }
      });
      assert.ok(addedLog.some(x => x.slug === "yinyangniluan"));
    }

    // 9. B1-B6 独孤剑诀、B7 斩钢削铁、B8 地蟒翻身、B9 海底跤龙、B10 螳螂叩首、B11 虚实相生
    {
      resetLogs();
      const actor = makeSandboxActor({
        effects: [makeMockEffect("倒地", "prone", { statuses: ["prone"] }), makeMockEffect("展翅", "zhanchi")],
        stanceActive: true
      });
      const target = makeSandboxActor({ effects: [makeMockEffect("倒地", "prone", { statuses: ["prone"] })] });
      globalThis.game.user.targets = { first: () => ({ actor: target }) };
      try {
        for (const mvName of ["破剑诀", "破索诀（失传）", "破掌诀（失传）", "破刀诀（失传）", "破枪诀（失传）", "破鞭诀（失传）"]) {
          const { bookData, moveData } = getMove("data/wuxue/huashanpai.json", "独孤剑诀", mvName);
          await execScripts(moveData.scripts, "attack", {
            actor, castAction: "major", thisItem: makeBookItem(bookData, actor), macrosMock: macrosSpy,
            context: { move: { ...moveData, computedLevel: 1 }, flags: {} }
          });
          assert.equal(contestLog.length, 0, `${mvName} 主动不应发对抗`);
          await execScripts(moveData.scripts, "attack", {
            actor, castAction: "reaction", thisItem: makeBookItem(bookData, actor), macrosMock: macrosSpy,
            context: { move: { ...moveData, computedLevel: 1 }, flags: {} }
          });
          assert.equal(contestLog.length, 1, `${mvName} 反应应发对抗`);
          contestLog.length = 0;
        }
      } finally {
        globalThis.game.user.targets = new Set();
      }

      // B7
      resetLogs();
      const { bookData: b7, moveData: m7 } = getMove("data/wuxue/qingtianmen.json", "玄铁五剑", "斩钢削铁");
      await execScripts(m7.scripts, "hit", { actor, castAction: "major", thisItem: makeBookItem(b7, actor), context: { target, isHit: true, move: m7 } });
      assert.equal(addedLog.length, 0);
      await execScripts(m7.scripts, "hit", { actor, castAction: "reaction", thisItem: makeBookItem(b7, actor), context: { target, isHit: true, move: m7 } });
      assert.deepEqual(addedLog.map(x => x.slug), ["prone"]);

      // B8
      resetLogs();
      const { bookData: b8, moveData: m8 } = getMove("data/wuxue/other2.json", "玄蛇索魂", "地蟒翻身");
      await execScripts(m8.scripts, "attack", { actor, castAction: "charge", thisItem: makeBookItem(b8, actor), context: { move: m8, flags: {} } });
      assert.equal(removedLog.length, 0);
      assert.equal(auraCreateLog.length, 1);
      await execScripts(m8.scripts, "attack", { actor, castAction: "reaction", thisItem: makeBookItem(b8, actor), context: { move: m8, flags: {} } });
      assert.equal(removedLog[0].slug, "prone");
      assert.equal(auraCreateLog.length, 2);

      // B9
      const { bookData: b9, moveData: m9 } = getMove("data/wuxue/sihaibiaomeng.json", "地术拳", "海底跤龙");
      const actorProne = makeSandboxActor({ effects: [makeMockEffect("倒地", "prone", { statuses: ["prone"] })] });
      const pre9Major = await execScripts(m9.scripts, "preDamage", {
        actor: actorProne, castAction: "major", thisItem: makeBookItem(b9, actorProne),
        context: { target, move: m9, config: { amount: 25 } }
      });
      assert.equal(pre9Major.config.amount, 25);
      const pre9React = await execScripts(m9.scripts, "preDamage", {
        actor: actorProne, castAction: "reaction", thisItem: makeBookItem(b9, actorProne),
        context: { target, move: m9, config: { amount: 25 } }
      });
      assert.equal(pre9React.config.amount, 35);

      // B10
      resetLogs();
      const { bookData: b10, moveData: m10 } = getMove("data/wuxue/tushou.json", "螳螂拳", "螳螂叩首");
      const b10Item = makeBookItem(b10, actor);
      await execScripts(m10.scripts, "hit", { actor, castAction: "major", thisItem: b10Item, context: { target, isHit: true, move: m10, scriptFlags: {} } });
      assert.equal(addedLog.length, 0);
      await execScripts(m10.scripts, "hit", { actor, castAction: "reaction", thisItem: b10Item, context: { target, isHit: true, move: m10, scriptFlags: {} } });
      assert.deepEqual(addedLog.map(x => x.slug), ["cuogu"]);
      resetLogs();
      const atk10 = await execScripts(m10.scripts, "attack", { actor, castAction: "charge", thisItem: b10Item, context: { move: m10, flags: {} } });
      assert.equal(atk10.flags.tanglangAirborne, true);
      await execScripts(m10.scripts, "hit", { actor, castAction: "charge", thisItem: b10Item, context: { target, isHit: true, move: m10, scriptFlags: atk10.flags } });
      assert.deepEqual(addedLog.map(x => x.slug), ["prone"]);
      await execScripts(m10.scripts, "hit_once", { actor, castAction: "charge", thisItem: b10Item, context: { move: m10, scriptFlags: atk10.flags } });
      assert.deepEqual(removedLog.map(x => x.slug), ["zhanchi"]);

      // B11
      const { bookData: b11, moveData: m11 } = getMove("data/wuxue/xiao.json", "长生绝", "虚实相生");
      const b11Item = makeBookItem(b11, actor);
      const ctx11Major = await execScripts(m11.scripts, "attack", { actor, castAction: "major", thisItem: b11Item, context: { move: m11, flags: { feintLevel: 0 } } });
      assert.equal(ctx11Major.flags.feintLevel, 0);
      const ctx11Charge = await execScripts(m11.scripts, "attack", { actor, castAction: "charge", thisItem: b11Item, context: { move: m11, flags: { feintLevel: 0 } } });
      assert.equal(ctx11Charge.flags.feintLevel, 1);
    }

    // 10. C2 人入囚笼（恰好 6 层离恨与 5 层中止）
    {
      resetLogs();
      const { bookData, moveData } = getMove("data/wuxue/bishou.json", "囚徒刺", "人入囚笼");
      const actor5 = makeSandboxActor({ effects: [makeMockEffect("离恨", "lihen", { stacks: 5 })] });
      const pre5 = await execScripts(moveData.scripts, "preAttack", {
        actor: actor5, castAction: "reaction", thisItem: makeBookItem(bookData, actor5),
        context: { move: moveData, scriptFlags: {}, abort: false }
      });
      assert.equal(pre5.abort, true);

      const actor6 = makeSandboxActor({ effects: [makeMockEffect("离恨", "lihen", { stacks: 6 })] });
      const item6 = makeBookItem(bookData, actor6);
      const pre6 = await execScripts(moveData.scripts, "preAttack", {
        actor: actor6, castAction: "reaction", thisItem: item6,
        context: { move: moveData, scriptFlags: {}, abort: false }
      });
      assert.equal(pre6.abort, false);
      assert.equal(pre6.scriptFlags.consumeLihenStacks, 6);
      const atk6 = await execScripts(moveData.scripts, "attack", {
        actor: actor6, castAction: "reaction", thisItem: item6,
        context: { move: moveData, flags: { ...pre6.scriptFlags } }
      });
      assert.equal(removedLog[0].slug, "lihen");
      assert.equal(removedLog[0].amount, 6);
      assert.equal(atk6.flags.lihenStacksBeforeReaction, 6);
      await execScripts(moveData.scripts, "hit", {
        actor: actor6, castAction: "reaction", thisItem: item6,
        context: { target: makeSandboxActor(), isHit: true, move: moveData, scriptFlags: atk6.flags }
      });
      const xujinAdd = addedLog.find(x => x.slug === "xujin");
      assert.equal(xujinAdd?.count, 3, "恰好 6 层离恨以反应施展后仍应按原始层数获得 3 层蓄劲");
    }

    // 11. C7/C10/C15/C16/C19/C20/C21/C28/C29/C30/C31/C32
    {
      resetLogs();
      const actor = makeSandboxActor({
        effects: [
          makeMockEffect("惊涛", "jingtao", { stacks: 1 }),
          makeMockEffect("棍势", "wuqishi", { stacks: 3, flags: { weaponType: "staff" } }),
          makeMockEffect("起", "qingping_qi"),
          makeMockEffect("承", "qingping_cheng"),
          makeMockEffect("转", "qingping_zhuan")
        ]
      });
      const target = makeSandboxActor();

      const { bookData: bC7, moveData: mC7 } = getMove("data/wuxue/daofa.json", "三板斧", "鬼剔牙");
      const ctxC7 = await execScripts(mC7.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC7, actor),
        context: { move: { ...mC7, computedLevel: 2 }, flags: { bonusFeint: 0 } }
      });
      assert.equal(ctxC7.flags.bonusFeint, 2);

      const { bookData: bC10, moveData: mC10 } = getMove("data/wuxue/gongchuagn2026.json", "四藤绞虎阵", "万藤穿心");
      await execScripts(mC10.scripts, "hit", { actor, castAction: "reaction", thisItem: makeBookItem(bC10, actor), context: { target, isHit: true, move: mC10 } });
      await execScripts(mC10.scripts, "hit_once", { actor, castAction: "reaction", thisItem: makeBookItem(bC10, actor), context: { hitCount: 1, move: mC10 } });
      assert.ok(addedLog.some(x => x.slug === "prone"));
      assert.equal(chatMessages.length, 0);

      const { bookData: bC15, moveData: mC15 } = getMove("data/wuxue/qimen.json", "六合圈", "羽飞双擎");
      const ctxC15 = await execScripts(mC15.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC15, actor),
        context: { move: mC15, flags: { damageResult: { damage: 15, breakdown: "" } } }
      });
      assert.equal(ctxC15.flags.damageResult.damage, 25);

      const { bookData: bC16, moveData: mC16 } = getMove("data/wuxue/qingtianmen.json", "神剑四式", "快势-惊雷闪电");
      const ctxC16 = await execScripts(mC16.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC16, actor),
        context: { move: mC16, flags: { alwaysHit: false } }
      });
      assert.equal(ctxC16.flags.alwaysHit, true);

      // C19
      resetLogs();
      const { bookData: bC19, moveData: mC19 } = getMove("data/wuxue/tushou.json", "惊涛骇浪掌", "大浪淘沙");
      const pre19 = await execScripts(mC19.scripts, "preAttack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC19, actor),
        context: { move: mC19, scriptFlags: {}, abort: false }
      });
      assert.equal(pre19.abort, false);
      await execScripts(mC19.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC19, actor),
        context: { move: mC19, flags: { ...pre19.scriptFlags } }
      });
      assert.equal(removedLog[0].slug, "jingtao");

      // C20 hit_once 单次 1 层
      resetLogs();
      const { bookData: bC20, moveData: mC20 } = getMove("data/wuxue/wanfosi.json", "八部天龙剑", "天人掷电");
      await execScripts(mC20.scripts, "hit_once", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC20, actor),
        askFn: async () => ({ status: "answered", action: "airborne" }),
        context: { hitCount: 3, move: mC20 }
      });
      assert.equal(addedLog.length, 1);
      assert.equal(addedLog[0].slug, "wuxue_babu_huashen");
      assert.equal(addedLog[0].count, 1);

      // C21
      resetLogs();
      const { bookData: bC21, moveData: mC21 } = getMove("data/wuxue/xiao.json", "沧澜水刃", "浪涌穿舟");
      const atk21 = await execScripts(mC21.scripts, "attack", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC21, actor),
        context: { move: { ...mC21, computedLevel: 3 }, flags: { alwaysHit: false } }
      });
      assert.equal(atk21.flags.alwaysHit, true);
      await execScripts(mC21.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC21, actor),
        context: { target, isHit: true, move: { ...mC21, computedLevel: 3 } }
      });
      assert.equal(addedLog[0].effOrId.duration.value, 3);

      // C28
      const { bookData: bC28, moveData: mC28 } = getMove("data/wuxue/daofa.json", "三板斧", "掏耳朵");
      const atk28Free = await execScripts(mC28.scripts, "attack", {
        actor, castAction: "free", thisItem: makeBookItem(bC28, actor),
        askFn: async () => ({ status: "answered", action: "derived" }),
        context: { move: mC28, flags: { damageResult: { damage: 20, breakdown: "" } } }
      });
      assert.equal(atk28Free.flags.damageResult.damage, 70);

      // C29
      const { bookData: bC29, moveData: mC29 } = getMove("data/wuxue/sanshou.json", "太阴伏魔掌", "太阴伏魔掌");
      const atk29Full = await execScripts(mC29.scripts, "attack", {
        actor, castAction: "full", thisItem: makeBookItem(bC29, actor),
        context: { move: mC29, flags: { damageResult: { damage: 25, breakdown: "" } } }
      });
      assert.equal(atk29Full.flags.damageResult.damage, 35);

      // C30
      resetLogs();
      const { bookData: bC30, moveData: mC30 } = getMove("data/wuxue/tushou.json", "灭神掌", "苍生尽灭");
      const pre30Minor = await execScripts(mC30.scripts, "preDamage", {
        actor, castAction: "minor", thisItem: makeBookItem(bC30, actor),
        context: { target, move: mC30, config: { skipDamage: false } }
      });
      assert.equal(pre30Minor.config.skipDamage, true);
      await execScripts(mC30.scripts, "hit", {
        actor, castAction: "reaction", thisItem: makeBookItem(bC30, actor),
        askFn: async () => ({ status: "answered", action: "airborne" }),
        context: { target, isHit: true, move: mC30 }
      });
      assert.equal(chatMessages.length, 1);

      // C31
      resetLogs();
      const { bookData: bC31, moveData: mC31 } = getMove("data/wuxue/qinwangfu.json", "五郎八卦棍", "挑纵手");
      const pre31 = await execScripts(mC31.scripts, "preAttack", {
        actor, castAction: "free", thisItem: makeBookItem(bC31, actor),
        context: { move: mC31, scriptFlags: {} }
      });
      await execScripts(mC31.scripts, "attack", {
        actor, castAction: "free", thisItem: makeBookItem(bC31, actor),
        context: { move: mC31, flags: { ...pre31.scriptFlags } }
      });
      assert.deepEqual(removedLog, [{ actorId: actor.id, slug: "wuqishi", amount: 3 }]);

      // C32
      resetLogs();
      const { bookData: bC32, moveData: mC32 } = getMove("data/wuxue/yueqi.json", "清平曲", "白发谁家翁媪");
      const pre32 = await execScripts(mC32.scripts, "preAttack", {
        actor, castAction: "free", thisItem: makeBookItem(bC32, actor),
        context: { move: mC32, scriptFlags: {} }
      });
      await execScripts(mC32.scripts, "attack", {
        actor, castAction: "free", thisItem: makeBookItem(bC32, actor),
        context: { move: mC32, flags: { ...pre32.scriptFlags } }
      });
      assert.deepEqual(removedLog.map(x => x.slug), ["qingping_qi", "qingping_cheng", "qingping_zhuan"]);
    }

    // 12. C23 梨花飘雪（3 米敌方去重、透传 castAction、无网格降级）
    {
      resetLogs();
      const { bookData, moveData } = getMove("data/wuxue/xiao.json", "七秀七绝", "梨花飘雪");
      assert.equal(moveData.scripts.some(s => s.trigger === "attack"), false);
      const splashCalls = [];
      const attacker = makeSandboxActor({
        id: "atk-c23",
        uuid: "Actor.atk-c23",
        effects: [makeMockEffect("剑影", "jianying")],
        stats: { shencai: { total: 50 } }
      });
      const mainTarget = makeSandboxActor({ id: "main-c23", uuid: "Actor.main-c23", applyDamageSpy: (t, d) => splashCalls.push({ t, d }) });
      const enemyA = makeSandboxActor({ id: "enA", uuid: "Actor.enA", applyDamageSpy: (t, d) => splashCalls.push({ t, d }) });
      const allyB = makeSandboxActor({ id: "allyB", uuid: "Actor.allyB", applyDamageSpy: (t, d) => splashCalls.push({ t, d }) });
      const scene = {
        grid: { isGridless: false },
        tokens: [
          { uuid: "Token.atk", actor: attacker, disposition: 1 },
          { uuid: "Token.main", actor: mainTarget, disposition: -1 },
          { uuid: "Token.enA1", actor: enemyA, disposition: -1 },
          { uuid: "Token.enA2", actor: enemyA, disposition: -1 },
          { uuid: "Token.allyB", actor: allyB, disposition: 1 }
        ]
      };
      const mainTokenDoc = { uuid: "Token.main", parent: scene, actor: mainTarget };
      globalThis.fromUuid = async u => (u === "Token.main" ? mainTokenDoc : null);
      globalThis.game.xjzl.aura.queryTokens = async () => [attacker, mainTarget, enemyA, enemyA, allyB];

      await execScripts(moveData.scripts, "hit", {
        actor: attacker, castAction: "reaction", thisItem: makeBookItem(bookData, attacker),
        context: {
          target: mainTarget, targetTokenUuid: "Token.main", isHit: true, element: "yin",
          move: { ...moveData, computedLevel: 2 }
        }
      });
      assert.equal(splashCalls.length, 1);
      assert.equal(splashCalls[0].t.id, "enA");
      assert.equal(splashCalls[0].d.amount, 20);
      assert.equal(splashCalls[0].d.castAction, "reaction");
      assert.equal(removedLog[0].slug, "jianying");
      assert.equal(chatMessages.length, 1);

      // 无网格场景降级：不删剑影，不溅射，发手动提醒卡
      resetLogs();
      splashCalls.length = 0;
      attacker.effects.push(makeMockEffect("剑影", "jianying"));
      const gridlessTokenDoc = { uuid: "Token.gridless", parent: { grid: { isGridless: true } }, actor: mainTarget };
      globalThis.fromUuid = async () => gridlessTokenDoc;
      await execScripts(moveData.scripts, "hit", {
        actor: attacker, castAction: "reaction", thisItem: makeBookItem(bookData, attacker),
        context: {
          target: mainTarget, targetTokenUuid: "Token.gridless", isHit: true, element: "yin",
          move: { ...moveData, computedLevel: 2 }
        }
      });
      assert.equal(splashCalls.length, 0);
      assert.equal(removedLog.length, 0);
      assert.equal(chatMessages.length, 1);
      assert.ok(chatMessages[0].content.includes("未能解析主目标所在网格场景"));
    }

    // 13. D1-D8 跨物品联动
    {
      resetLogs();
      // D1 极烈神枪 / 焚江（lvl=2 刷新同步 dmgBonus=20 + 攻击加成 + 治疗与普攻不加 + 趁虚而入加成）
      const gunfa = loadJson("data/wuxue/gunfa.json");
      const jilie = gunfa.find(b => b.name.includes("极烈神枪"));
      const fenjiangMove = jilie.system.moves.find(m => m.name === "焚江");
      const fenjiangAE = jilie.effects.find(e => e.name === "焚江煮海");
      const actor = makeSandboxActor({
        effects: [makeMockEffect("焚江煮海", "fenjiang", { flags: { dmgBonus: 10 } })]
      });
      const existingFenjiang = actor.effects.find(e => e.getFlag("xjzl-system", "slug") === "fenjiang");
      const d1Counters = makeMockCounters(actor, existingFenjiang);
      await execScripts(fenjiangMove.scripts, "hit", {
        actor, castAction: "major", thisItem: makeBookItem(jilie, actor),
        countersMock: d1Counters,
        context: { target: actor, isHit: true, move: { ...fenjiangMove, computedLevel: 2 } }
      });
      const updatedAE = actor.effects.find(e => e.getFlag("xjzl-system", "slug") === "fenjiang");
      assert.equal(d1Counters.get("dmgBonus", { scope: "effect", effect: updatedAE }), 20, "刷新既有焚江煮海时也应同步最新 dmgBonus");

      const aeScripts = fenjiangAE.flags["xjzl-system"].scripts;
      const d1Atk = await execScripts(aeScripts, "attack", {
        actor, castAction: "reaction", thisEffect: updatedAE,
        countersMock: d1Counters,
        context: { actionType: "attack", move: { type: "real", id: "m1" }, flags: { damageResult: { damage: 10, breakdown: "" } } }
      });
      assert.equal(d1Atk.flags.damageResult.damage, 30);
      const d1Heal = await execScripts(aeScripts, "attack", {
        actor, castAction: "reaction", thisEffect: updatedAE,
        countersMock: d1Counters,
        context: { actionType: "heal", move: { type: "qi", actionType: "heal" }, flags: { damageResult: { damage: 10, breakdown: "" } } }
      });
      assert.equal(d1Heal.flags.damageResult.damage, 10, "反应治疗气招不应误加焚江伤害");
      const d1Basic = await execScripts(aeScripts, "attack", {
        actor, castAction: "reaction", thisEffect: updatedAE,
        countersMock: d1Counters,
        context: { actionType: "attack", move: { type: "basic", id: "basic-attack" }, flags: { damageResult: { damage: 10, breakdown: "" } } }
      });
      assert.equal(d1Basic.flags.damageResult.damage, 10);
      const d1Opp = await execScripts(aeScripts, "attack", {
        actor, castAction: "reaction", thisEffect: updatedAE,
        context: { actionType: "attack", move: { type: "basic", id: "opportunity-attack" }, flags: { damageResult: { damage: 10, breakdown: "" } } }
      });
      assert.equal(d1Opp.flags.damageResult.damage, 30);

      // D2 绣春刀
      const xiuchun = loadJson("data/weapons/blade.json").find(i => i.name === "绣春刀");
      const d2Wuxue = await execScripts(xiuchun.system.scripts, "preAttack", {
        actor, castAction: "reaction",
        context: { item: { type: "wuxue" }, costConfig: { mp: 3 } }
      });
      assert.equal(d2Wuxue.costConfig.mp, 0);
      const d2Major = await execScripts(xiuchun.system.scripts, "preAttack", {
        actor, castAction: "major",
        context: { item: { type: "wuxue" }, costConfig: { mp: 8 } }
      });
      assert.equal(d2Major.costConfig.mp, 8);

      // D3 破云指环
      const poyun = loadJson("data/weapons/unarmed.json").find(i => i.name === "破云指环");
      const d3Atk = await execScripts(poyun.system.scripts, "attack", {
        actor, castAction: "reaction",
        context: { actionType: "attack", move: { type: "real" }, flags: { damageResult: { damage: 10, breakdown: "" } } }
      });
      assert.equal(d3Atk.flags.damageResult.damage, 30);
      const d3Heal = await execScripts(poyun.system.scripts, "attack", {
        actor, castAction: "reaction",
        context: { actionType: "heal", move: { type: "qi" }, flags: { damageResult: { damage: 10, breakdown: "" } } }
      });
      assert.equal(d3Heal.flags.damageResult.damage, 10);

      // D4-D7 清玉套装 4 件叠加
      const qingyuScripts = [
        loadJson("data/armor/head.json").find(i => i.name === "清玉头饰").system.scripts,
        loadJson("data/armor/top.json").find(i => i.name === "清玉上衣").system.scripts,
        loadJson("data/armor/bottom.json").find(i => i.name === "清玉下衣").system.scripts,
        loadJson("data/armor/shoes.json").find(i => i.name === "清玉鞋").system.scripts
      ].flat();
      const d4React = await execScripts(qingyuScripts, "preTake", {
        actor, castAction: "reaction", context: { output: { damage: 35 } }
      });
      assert.equal(d4React.output.damage, 0);
      const d4Major = await execScripts(qingyuScripts, "preTake", {
        actor, castAction: "major", context: { output: { damage: 35 } }
      });
      assert.equal(d4Major.output.damage, 35);

      // D8 五绝神典（一/二阶无此脚本，圆满阶段覆盖武学/气招攻击/趁虚而入，排除普攻/反击/精神伤害）
      const wujue = loadJson("data/neigong/jianghushili3.json").find(i => i.name === "《五绝神典》");
      assert.equal(wujue.system.config.stage1.scripts.some(s => s.trigger === "preDamage"), false);
      assert.equal(wujue.system.config.stage2.scripts.some(s => s.trigger === "preDamage"), false);
      const stage3Scripts = wujue.system.config.stage3.scripts;
      for (const [label, castAction, move, type, isCrit, expected] of [
        ["武学实招反应暴击", "reaction", { type: "real", id: "m1" }, "waigong", true, true],
        ["攻击气招反应暴击", "reaction", { type: "qi", actionType: "attack", id: "m2" }, "neigong", true, true],
        ["趁虚而入反应暴击", "reaction", { type: "basic", id: "opportunity-attack" }, "waigong", true, true],
        ["普攻反应暴击不生效", "reaction", { type: "basic", id: "basic-attack" }, "waigong", true, false],
        ["反击反应暴击不生效", "reaction", { type: "counter", id: "m3" }, "waigong", true, false],
        ["精神伤害不需命中检定不生效", "reaction", { type: "real", id: "m4" }, "mental", true, false],
        ["主要动作暴击不生效", "major", { type: "real", id: "m1" }, "waigong", true, false]
      ]) {
        const res = await execScripts(stage3Scripts, "preDamage", {
          actor, castAction,
          context: { move, outcome: { isCrit }, config: { type, applyCritDamage: false } }
        });
        assert.equal(res.config.applyCritDamage, expected, label);
      }
    }
  } finally {
    globalThis.game.xjzl.api.effects.addEffect = origAddEffect;
    globalThis.game.xjzl.api.effects.removeEffect = origRemoveEffect;
    globalThis.game.xjzl.api.effects.getStatus = origGetStatus;
    globalThis.game.xjzl.aura = origAura;
    globalThis.fromUuid = origFromUuid;
    globalThis.CONST.TOKEN_DISPOSITIONS = origTokenDisp;
    globalThis.foundry.applications.api.DialogV2.confirm = origDialogConfirm;
  }
});

test("手动和自动攻击汇总保留各自字段，旧卡各阶段共用非枚举快照", async () => {
  const { attackSummary, attachCardSnapshot } = await import("../module/utils/card-script-context.mjs");
  const flags = { damageType: "waigong", weapon: { name: "剑" }, costConsumed: { mp: 3 } };
  const summary = [{ isCrit: true }];
  for (const manual of [true, false]) {
    const context = attackSummary({ summary, manual, flags, hasCrit: true });
    assert.equal("isManual" in context, manual);
    assert.equal("costConsumed" in context, !manual);
    assert.equal(context.targets, summary);
    const keys = Object.keys(context);
    attachCardSnapshot(context, flags, { id: "card" }, "reaction", { id: "group" });
    assert.deepEqual(Object.keys(context), keys);
    assert.equal(context.castId, "msg_card");
    assert.equal(context.isReaction, true);
    assert.equal(context.weapon, flags.weapon);
    assert.equal(context._contestGroup.id, "group");
  }
});

test("只有进入或退出反应动作时改变暴击开关", async () => {
  const { bindReactionCritical } = await import("../module/applications/attack-config.mjs");
  const action = { value: "major", addEventListener(name, fn) { this.change = fn; } };
  const critical = { checked: false };
  bindReactionCritical({ querySelector: key => key.includes("castAction") ? action : critical });
  action.value = "minor";
  action.change();
  assert.equal(critical.checked, false);
  critical.checked = true;
  action.value = "reaction";
  action.change();
  assert.equal(critical.checked, false);
  action.value = "major";
  action.change();
  assert.equal(critical.checked, true);
});

test("人物和 NPC 的七项最终属性低于零致死，零值、自由点与野兽除外", async () => {
  const actor = makeTestActor();
  const applied = [];
  actor.toggleStatusEffect = async (key, options) => applied.push([key, options.active, options.overlay]);
  for (const stat of Object.values(actor.system.stats)) {
    stat.total = -1;
    assert.equal(actor._hasFatalStat(), true);
    stat.total = 0;
    assert.equal(actor._hasFatalStat(), false);
  }
  actor.system.stats.freePoints = { total: -1 };
  assert.equal(actor._hasFatalStat(), false);
  actor.system.stats.tipo.total = -1;
  actor.type = "creature";
  assert.equal(actor._hasFatalStat(), false);
  actor.type = "npc";
  const user = game.user.id;
  actor._onCreate({}, {}, "other");
  actor._onDeleteDescendantDocuments(actor, "items", [], [], { xjzlWizardRebuild: true }, user);
  assert.ok(!actor._statDeathPending);
  actor._onCreateDescendantDocuments(actor, "effects", [], [], {}, user);
  actor._onUpdateDescendantDocuments(actor, "effects", [], [], {}, user);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied, [["dead", true, true]]);
  assert.equal(actor.system.resources.hp.value, 100);

  actor.effects.push({ id: "death", statuses: new Set(["dead"]) });
  const removed = [];
  actor.deleteEmbeddedDocuments = (_, ids) => removed.push(...ids);
  const heal = () => actor._onUpdate({ system: { resources: { hp: { value: 100 } } } }, { xjzlResourceTransaction: true }, user);
  heal();
  assert.deepEqual(removed, []);
  actor.system.stats.tipo.total = 0;
  heal();
  assert.deepEqual(removed, ["death"]);
});
