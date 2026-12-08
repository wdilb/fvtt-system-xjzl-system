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
globalThis.Actor = class MockActorRoot {};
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
  ["module/socket.mjs", { xjzlSocket: { executeAsGM: async () => ({ ok: true, result: {} }), executeForEveryone: async () => {} } }],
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
    TargetManager: {
      resolveActionTargets: async ({ options }) => ({
        targets: options?.targets ?? [],
        resolved: false
      })
    }
  }],
  ["module/data/actor/container.mjs", { DEFAULT_CONTAINER_IMAGES: {} }],
  ["module/utils/portrait.mjs", { resolveTargetPortrait: () => "" }],
  ["module/managers/ultimate-fx-manager.mjs", { queueUltimateEffect: () => {} }],
  ["module/documents/active-effect.mjs", { XJZLActiveEffect: class {} }],
  ["module/utils/chat-detail-access.mjs", { createAutomaticDetailAccess: () => null }]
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

  await oppActor.rollBasicAttack({ mode: "opportunity", skipDialog: true });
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
  await basicActor.rollBasicAttack({ mode: "basic", config: { castAction: "reaction" } });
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
