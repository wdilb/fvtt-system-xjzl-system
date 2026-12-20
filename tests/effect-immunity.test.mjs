/**
 * 免疫边界回归：在最小 Foundry mock 下运行真实文档、管理器和 UI 方法。
 * VM 只替换无关依赖，避免启动整个 Foundry；不模拟数据库/Socket 时序或页面渲染。
 * 运行：node --experimental-vm-modules tests/effect-immunity.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { SourceTextModule, SyntheticModule } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));
const messages = [];
const notifications = [];
const cards = [];
const registry = new Map();
let sequence = 0;

function getProperty(object, path) {
  return path.split(".").reduce((value, key) => value?.[key], object);
}

function setProperty(object, path, value) {
  const keys = path.split(".");
  let parent = object;
  for (const key of keys.slice(0, -1)) parent = parent[key] ??= {};
  parent[keys.at(-1)] = value;
}

class MockActor {
  prepareDerivedData() {}
  async onUpdateEffectDurations() {}
}
class MockItem {}
class MockEffect {
  static getEffectStart() { return { time: 0 }; }
  constructor(data, { parent } = {}) {
    Object.assign(this, structuredClone(data));
    this.parent = parent;
    this.id ??= `effect${++sequence}`;
    this.documentName = "ActiveEffect";
    this.system ??= { changes: [] };
    this.flags ??= {};
  }
  async _preCreate(data, options) { return options?.cancel ? false : undefined; }
  updateSource(updates) {
    for (const [key, value] of Object.entries(updates)) setProperty(this, key, value);
  }
  getFlag(scope, key) { return getProperty(this.flags[scope], key); }
  toObject() {
    return structuredClone({
      name: this.name, flags: this.flags, system: this.system,
      duration: this.duration, statuses: this.statuses
    });
  }
  async update(updates) { this.updateSource(updates); return this; }
  async delete() {
    // 模拟 Foundry 原地移除文档，保留集合上的 get 方法。
    const index = this.parent.effects.indexOf(this);
    if (index >= 0) this.parent.effects.splice(index, 1);
  }
}

globalThis.Actor = MockActor;
globalThis.Item = MockItem;
globalThis.ActiveEffect = MockEffect;
String.prototype.slugify = function () { return String(this).toLowerCase(); };
globalThis.foundry = {
  data: { fields: {} },
  applications: {
    api: { ApplicationV2: class {}, HandlebarsApplicationMixin: base => base },
    handlebars: { renderTemplate: async (path, data) => { cards.push(data); return "card"; } }
  },
  utils: {
    getProperty, setProperty,
    deepClone: structuredClone,
    randomID: () => `id${++sequence}`,
    isPlainObject: value => value?.constructor === Object,
    isEmpty: value => Object.keys(value).length === 0,
    mergeObject: (base, patch) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value?.constructor === Object && base[key]?.constructor === Object) {
          foundry.utils.mergeObject(base[key], value);
        } else base[key] = structuredClone(value);
      }
      return base;
    }
  }
};
const translations = JSON.parse(readFileSync(resolve(root, "lang/zh-cn.json"), "utf8"));
globalThis.game = {
  user: { id: "user" },
  settings: { get: () => false },
  i18n: {
    localize: key => getProperty(translations, key) ?? key,
    format: (key, values) => game.i18n.localize(key).replace(/\{([^}]+)\}/g, (_, name) => values[name])
  },
  xjzl: { api: {} }
};
globalThis.ui = { notifications: {
  info: message => notifications.push(message),
  warn: message => notifications.push(message),
  error: message => { throw new Error(message); }
} };
globalThis.ChatMessage = {
  getSpeaker: ({ actor }) => ({ actor: actor.uuid }),
  create: async message => { messages.push(message); }
};
globalThis.fromUuid = async uuid => registry.get(uuid);

// 仅隔离未参与本测试的服务，受测模块按原始 ESM 源码链接，不复制业务实现。
const stubs = new Map([
  ["module/utils/macros.mjs", { XJZLMacros: {} }],
  ["module/socket.mjs", { xjzlSocket: {} }],
  ["module/managers/combat-fx-manager.mjs", { queueHitEffect: () => {} }],
  ["module/region/xjzl-aura-manager.mjs", { AuraManager: {} }],
  ["module/applications/action-tracker.mjs", { ActionTracker: {} }],
  ["module/data/actor/container.mjs", { DEFAULT_CONTAINER_IMAGES: {} }],
  ["module/utils/portrait.mjs", { resolveTargetPortrait: () => "" }]
].map(([path, exports]) => [resolve(root, path), exports]));
const modules = new Map();

/** 载入真实模块，外部服务边界使用显式 mock；链接和执行失败直接传播。 */
function loadModule(path) {
  if (modules.has(path)) return modules.get(path);
  const exports = stubs.get(path);
  const module = exports
    ? new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { identifier: path })
    : new SourceTextModule(readFileSync(path, "utf8"), { identifier: path });
  modules.set(path, module);
  return module;
}

async function importModule(path) {
  const module = loadModule(resolve(root, path));
  if (module.status === "unlinked") {
    await module.link((specifier, parent) => loadModule(resolve(dirname(parent.identifier), specifier)));
  }
  await module.evaluate();
  return module.namespace;
}

const { XJZL } = await importModule("module/config.mjs");
globalThis.CONFIG = { XJZL, statusEffects: Object.fromEntries(XJZL.statusEffects.map(effect => [effect.id, effect])) };
const { XJZLActiveEffect } = await importModule("module/documents/active-effect.mjs");
const { applySeedEffectTier, validateSeedEffectStatusData } = await importModule("module/utils/seeding/seed-effect-status.mjs");
const { normalizeImmunityRule } = await importModule("module/utils/effect-immunity.mjs");
const { ActiveEffectManager } = await importModule("module/managers/active-effect-manager.mjs");
const { XJZLActor } = await importModule("module/documents/actor.mjs");
const { XJZLItem } = await importModule("module/documents/item.mjs");
const { EffectSelectionDialog } = await importModule("module/applications/effect-selection-dialog.mjs");
const { prepareEffects } = await importModule("module/sheets/behaviors/effect-interactions.mjs");
game.xjzl.api.effects = ActiveEffectManager;

function makeActor() {
  const actor = Object.assign(Object.create(XJZLActor.prototype), {
    uuid: `Actor.${++sequence}`, name: "目标", type: "character", isOwner: true,
    effects: [], items: [],
    system: { resources: {}, skills: {}, recalculate: () => {} },
    getFlag: () => undefined,
    runScripts: () => {},
    showFloatyText: text => notifications.push(text),
    get appliedEffects() { return this.effects; }
  });
  Object.defineProperty(actor, "appliedEffects", { get: () => actor.effects });
  actor.createEmbeddedDocuments = async (type, data, options) => {
    const created = [];
    for (const source of data) {
      const effect = new XJZLActiveEffect(source, { parent: actor });
      if (await effect._preCreate(source, options) === false) continue;
      actor.effects.push(effect);
      created.push(effect);
    }
    return created;
  };
  actor.deleteEmbeddedDocuments = async (type, ids) => {
    actor.effects = actor.effects.filter(effect => !ids.includes(effect.id));
  };
  actor.updateEmbeddedDocuments = async () => {};
  return actor;
}

function hasSlug(actor, slug) {
  return actor.effects.some(effect => effect.getFlag("xjzl-system", "slug") === slug);
}

function makeConsumable(actor, effects, autoReplace = true) {
  const item = Object.assign(Object.create(XJZLItem.prototype), {
    actor, uuid: "Item.medicine", name: "药剂",
    system: { quantity: 2, type: "medicine", autoReplace },
    effects: effects.map(source => new XJZLActiveEffect(source))
  });
  item.update = async updates => {
    for (const [key, value] of Object.entries(updates)) setProperty(item, key, value);
  };
  return item;
}

function oldMedicine(actor) {
  const effect = new XJZLActiveEffect({
    name: "旧药效", flags: { "xjzl-system": { slug: "old_medicine", consumableType: "medicine" } }
  }, { parent: actor });
  actor.effects.push(effect);
  return effect;
}

const pain = { ...ActiveEffectManager.getStatus("pain"), duration: { value: 1, units: "rounds" } };
const blind = ActiveEffectManager.getStatus("blind");
let passed = 0;
function pass(label) { console.log(`  ✓ ${++passed}. ${label}`); }

// 通用状态和物品模板两种入口均须正确区分直接施加与未直接施加。
for (const cause of ["immune", "endurance", "chanshou", "xinhuo"]) {
  for (const entry of ["status", "item", "consumable"]) {
    const actor = makeActor();
    let source = structuredClone(pain);
    if (cause === "immune") actor.registerEffectImmunities(["pain"]);
    if (cause === "endurance") actor.system.skills.rennai = { total: 1 };
    if (cause === "chanshou" || cause === "xinhuo") {
      const slug = cause === "chanshou" ? "chanshou" : "wuxue_mingjiao_xinhuo";
      source = {
        name: slug, flags: { "xjzl-system": { slug, stackable: true, stacks: cause === "chanshou" ? 4 : 2 } },
        system: { changes: [] }
      };
      actor.effects.push(new XJZLActiveEffect(source, { parent: actor }));
    }
    const notificationStart = notifications.length;
    const cardStart = cards.length;
    if (entry === "consumable") {
      await makeConsumable(actor, [source])._useConsumable(actor);
      const result = cards[cardStart].resultText;
      assert.match(result, /未直接施加状态/);
      assert.doesNotMatch(result, /免疫状态/);
    } else {
      const dialog = Object.create(EffectSelectionDialog.prototype);
      dialog._getTargetActors = () => [actor];
      dialog._rememberStatus = async () => {};
      dialog._rememberSceneEffect = async () => {};
      dialog.render = () => {};
      if (entry === "status") {
        const slug = source.flags["xjzl-system"].slug;
        const original = CONFIG.statusEffects[slug];
        CONFIG.statusEffects[slug] = { ...source, id: slug };
        try {
          await dialog._onApplyStatus(null, { dataset: { slug } });
        } finally {
          if (original) CONFIG.statusEffects[slug] = original;
          else delete CONFIG.statusEffects[slug];
        }
      } else {
        registry.set("Effect.source", { ...new XJZLActiveEffect(source), parent: { uuid: "Item.source" } });
        const effect = registry.get("Effect.source");
        effect.toObject = () => structuredClone(source);
        await dialog._onApplyItemEffect(null, { dataset: { uuid: "Effect.source" } });
      }
      assert.ok(notifications.slice(notificationStart).some(text => text.includes("1 个目标未直接获得")));
      assert.ok(notifications.slice(notificationStart).every(text => !text.includes("1 个目标免疫")));
    }
    if (cause === "chanshou") assert.ok(hasSlug(actor, "jiaoxie"));
    if (cause === "xinhuo") assert.ok(hasSlug(actor, "rage"));
  }
  pass(`${cause}：三种结果汇总入口均不误报免疫，转化结果保留`);
}

for (const kind of ["all", "partial", "disabled", "none"]) {
  const actor = makeActor();
  actor.registerEffectImmunities(kind === "all" ? ["pain", "blind"] : kind === "none" ? [] : ["pain"]);
  const old = oldMedicine(actor);
  const item = makeConsumable(actor, [pain, blind], kind !== "disabled");
  await item._useConsumable(actor);
  assert.equal(actor.effects.includes(old), kind === "all" || kind === "disabled");
  assert.equal(hasSlug(actor, "pain"), kind === "none");
  assert.equal(hasSlug(actor, "blind"), kind !== "all");
  assert.equal(item.system.quantity, 1);
  pass(`药效替换 ${kind}：旧药效、实际新 AE 和数量扣减符合约定`);
}

const immuneTarget = makeActor();
const normalTarget = makeActor();
immuneTarget.registerEffectImmunities(["blind"]);
const dialog = Object.create(EffectSelectionDialog.prototype);
dialog._getTargetActors = () => [immuneTarget, normalTarget];
dialog._rememberStatus = async () => {};
dialog.render = () => {};
const notificationStart = notifications.length;
await dialog._onApplyStatus(null, { dataset: { slug: "blind" } });
const summary = notifications.slice(notificationStart);
assert.ok(summary.includes("已对 1 个目标应用 [目盲]"));
assert.ok(summary.includes("1 个目标未直接获得 [目盲]"));
assert.equal(hasSlug(immuneTarget, "blind"), false);
assert.equal(hasSlug(normalTarget, "blind"), true);
pass("混合目标准确统计两类结果，本地化替换实际数量和状态名");

const actor = makeActor();
const source = new XJZLActiveEffect({
  name: "免疫来源", flags: { "xjzl-system": { immunities: ["unknown_slug", "unknown_slug", "blind"] } }
}, { parent: actor });
actor.effects.push(source);
const warnings = [];
const originalWarn = console.warn;
console.warn = (...args) => warnings.push(args);
try {
  actor.prepareDerivedData();
  actor.prepareDerivedData();
  actor.prepareDerivedData();
} finally {
  console.warn = originalWarn;
}
assert.equal(warnings.length, 1);
assert.equal(actor.hasEffectImmunity("unknown_slug"), false);
assert.equal(actor.hasEffectImmunity("blind"), true);
actor.effects = [];
actor.prepareDerivedData();
assert.equal(actor.hasEffectImmunity("blind"), false);
pass("重复派生数据只告警一次，合法免疫随来源移除失效");

actor.registerEffectImmunities(["blind"], { name: "来源一" });
actor.registerEffectImmunities(["blind"], { name: "来源二" });
const context = {};
prepareEffects({ actor }, context);
assert.equal(context.effectImmunities[0].sourcesLabel, "来源一、来源二");
assert.deepEqual(actor.getEffectImmunitySources("blind"), ["来源一", "来源二"]);
pass("免疫来源按中文分隔符展示，原始来源数组保留");

const originalGetStatusSlug = XJZLActiveEffect.getSystemStatusSlug;
let lookups = 0;
XJZLActiveEffect.getSystemStatusSlug = function (data) {
  lookups += 1;
  return originalGetStatusSlug.call(this, data);
};
try {
  const template = new XJZLActiveEffect(blind, { parent: new MockItem() });
  assert.notEqual(await template._preCreate(blind, {}), false);
  assert.equal(lookups, 0);
  const direct = new XJZLActiveEffect(blind, { parent: actor });
  assert.equal(await direct._preCreate(blind, {}), false);
  assert.equal(lookups, 2);
  assert.equal(await direct._preCreate(blind, { cancel: true }), false);
  assert.equal(lookups, 2);
} finally {
  XJZLActiveEffect.getSystemStatusSlug = originalGetStatusSlug;
}
pass("Item 模板跳过免疫解析，Actor 原生创建仍拦截且保留父类取消");

assert.deepEqual(XJZLActiveEffect.getStatusInfo({ id: "yangxue", name: "养血" }), {
  slug: "yangxue", category: "basic", subtype: "stack", tier: 1,
  duration: "permanent", relation: null, sourceActorUuid: null, sourceUuid: null, name: "养血"
});
assert.equal(XJZLActiveEffect.getStatusInfo({
  name: "自定义状态", flags: { "xjzl-system": { slug: "custom_state", statusCategory: "custom", tier: 2 } }
}).tier, 2);
assert.equal(XJZLActiveEffect.getStatusInfo({
  name: "技术监听", flags: { "xjzl-system": { slug: "listener" } }
}), null);
const poisonData = JSON.parse(readFileSync(resolve(root, "data/consumables/poison.json"), "utf8"));
const wineData = JSON.parse(readFileSync(resolve(root, "data/consumables/wine.json"), "utf8"));
for (const file of ["food", "medicine", "poison", "tea", "wine"]) {
  const items = JSON.parse(readFileSync(resolve(root, `data/consumables/${file}.json`), "utf8"));
  for (const item of items) for (const effect of item.effects ?? []) {
    assert.equal(effect.flags?.["xjzl-system"]?.statusCategory, "special", `${file} / ${item.name} / ${effect.name}`);
  }
}
const sanduEffect = poisonData.find(item => item.name === "三毒三花粉").effects.find(effect => effect.name === "三毒三花粉");
const ganheEffect = wineData.find(item => item.name === "干和烧").effects.find(effect => effect.name === "干和烧");
assert.equal(sanduEffect.flags["xjzl-system"].statusCategory, "special");
assert.equal(ganheEffect.flags["xjzl-system"].statusCategory, "special");
const consumableImmuneActor = makeActor();
consumableImmuneActor.prepareDerivedData();
consumableImmuneActor.registerImmunityRules([{kind: "exact", slugs: [
  sanduEffect.flags["xjzl-system"].slug, ganheEffect.flags["xjzl-system"].slug
]}]);
assert.equal(consumableImmuneActor.checkEffectImmunity(sanduEffect).immune, true);
assert.equal(consumableImmuneActor.checkEffectImmunity(ganheEffect).immune, true);
const explicitTier = { name: "覆盖品级", flags: { "xjzl-system": { slug: "custom_state", statusCategory: "custom", tier: 1 } } };
const unmodifiedSource = { name: "继承品级", flags: { "xjzl-system": { slug: "custom_state", statusCategory: "custom" } } };
const inheritedTier = applySeedEffectTier(unmodifiedSource, 2);
assert.equal(inheritedTier.flags["xjzl-system"].tier, 2);
assert.equal(unmodifiedSource.flags["xjzl-system"].tier, undefined);
const specialSource = { flags: { "xjzl-system": { slug: "drug", statusCategory: "special" } } };
assert.equal(applySeedEffectTier(specialSource, 2).flags["xjzl-system"].tier, undefined);
assert.throws(() => applySeedEffectTier({ flags: { "xjzl-system": { slug: "invalid", statusCategory: "custom", tier: 4 } } }, 2), /品级/);
assert.throws(() => applySeedEffectTier({ flags: { "xjzl-system": {
  slug: "invalid-rule", immunityRules: [{ kind: "range", categories: ["special"] }]
} } }, 2), /免疫规则/);
const idOnlySystemEffect = {id: "blind", name: "目盲", flags: {"xjzl-system": {tier: 4}}};
assert.doesNotThrow(() => validateSeedEffectStatusData([{effects: [idOnlySystemEffect]}]));
const generatedIdOnlySystemEffect = applySeedEffectTier({name: "目盲", flags: idOnlySystemEffect.flags, statuses: []}, null, idOnlySystemEffect.id);
assert.deepEqual(generatedIdOnlySystemEffect.statuses, ["blind"]);
assert.equal(XJZLActiveEffect.getStatusInfo(generatedIdOnlySystemEffect).slug, "blind");
assert.equal(generatedIdOnlySystemEffect.id, undefined);
assert.equal(explicitTier.flags["xjzl-system"].tier, 1);
assert.equal(applySeedEffectTier({
  name: "系统状态", id: "yangxue", flags: { "xjzl-system": { slug: "yangxue", statusCategory: "basic", tier: 3 } }
}, 2).flags["xjzl-system"].tier, 3);
pass("系统与自定义状态分类、品级查询稳定，播种品级遵循显式覆盖且不改源模板");

assert.equal(CONFIG.statusEffects.wuqishi.system.changes.length, 0);
const weaponStyleActor = makeActor();
weaponStyleActor.effects = [
  { getFlag: (scope, key) => ({ slug: "wuqishi", weaponType: "blade", stacks: 2 }[key]) },
  { getFlag: (scope, key) => ({ slug: "wuqishi", weaponType: "sword", stacks: 3 }[key]) }
];
assert.equal(weaponStyleActor.getWeaponStyleHitBonus("blade"), 20);
assert.equal(weaponStyleActor.getWeaponStyleHitBonus("sword"), 30);
assert.equal(weaponStyleActor.getWeaponStyleHitBonus("staff"), 0);
for (const file of ["daofa", "mingjiao", "beiyuan"]) {
  const items = JSON.parse(readFileSync(resolve(root, `data/wuxue/${file}.json`), "utf8"));
  const effect = items.flatMap(item => item.effects ?? []).find(entry => entry.name === "刀势");
  assert.equal(effect.flags["xjzl-system"].slug, "wuqishi");
  assert.equal(effect.flags["xjzl-system"].weaponType, "blade");
  assert.deepEqual(effect.system.changes, []);
}
const switchedStyleActor = makeActor();
const selectedStyleActor = makeActor();
selectedStyleActor.itemTypes = {weapon: [{system: {equipped: true, type: "sword", subtype: "单剑"}}]};
await ActiveEffectManager.addEffect(selectedStyleActor, {
  name: "武器势", system: { changes: [] },
  flags: { "xjzl-system": { slug: "wuqishi", stackable: true, maxStacks: 3 } }
});
assert.equal(selectedStyleActor.effects[0].getFlag("xjzl-system", "weaponType"), "sword");
assert.equal(selectedStyleActor.effects[0].getFlag("xjzl-system", "weaponSubtype"), "单剑");
assert.equal(selectedStyleActor.getWeaponStyleHitBonus("sword", "单剑"), 10);
assert.equal(selectedStyleActor.resolveWeaponStyleSubtype("sword", ""), "单剑");
assert.equal(selectedStyleActor.getWeaponStyleHitBonus("sword", ""), 10);
assert.equal(selectedStyleActor.getWeaponStyleHitBonus("blade", ""), 0);
const oldWeaponStyle = new XJZLActiveEffect({
  name: "武器势", flags: { "xjzl-system": { slug: "wuqishi", weaponType: "blade", stackable: true, stacks: 2 } }
}, { parent: switchedStyleActor });
switchedStyleActor.effects.push(oldWeaponStyle);
await ActiveEffectManager.addEffect(switchedStyleActor, {
  name: "武器势", system: { changes: [] },
  flags: { "xjzl-system": { slug: "wuqishi", weaponType: "sword", stackable: true, maxStacks: 0 } }
});
assert.equal(switchedStyleActor.effects.includes(oldWeaponStyle), false);
assert.equal(switchedStyleActor.effects.length, 1);
assert.equal(switchedStyleActor.effects[0].getFlag("xjzl-system", "weaponType"), "sword");
const basicSwitchedStyleActor = makeActor();
const staleBasicStyle = new XJZLActiveEffect({
  name: "刀势", flags: { "xjzl-system": { slug: "wuqishi", weaponType: "blade", stackable: true, stacks: 1 } }
}, { parent: basicSwitchedStyleActor });
basicSwitchedStyleActor.effects.push(staleBasicStyle);
basicSwitchedStyleActor.effects.get = id => basicSwitchedStyleActor.effects.find(effect => effect.id === id);
await basicSwitchedStyleActor.clearMismatchedWeaponStyle("sword", "单剑");
assert.equal(basicSwitchedStyleActor.effects.includes(staleBasicStyle), false);
pass("武器势统一身份并按招式 weaponType 计入每层命中，其他套路不获加值");

assert.deepEqual(normalizeImmunityRule({ kind: "exact", slugs: ["pain", "pain"], durations: ["finite"] }), {
  kind: "exact", enabled: true, slugs: ["pain"], durations: ["finite"]
});
assert.equal(normalizeImmunityRule({ kind: "range", categories: ["special"] }), null);
assert.equal(normalizeImmunityRule({ kind: "damage", types: [] }), null);
assert.equal(normalizeImmunityRule({ kind: "damage", mpLoss: true }).mpLoss, true);
{
  const target = makeActor();
  target.prepareDerivedData();
  target.registerImmunityRules([
    { kind: "exact", slugs: ["blind"], durations: ["permanent"] },
    { kind: "range", categories: ["basic"], durations: ["permanent"] }
  ]);
  for (const id of ["blind", "yangxue"]) {
    assert.equal(target.hasEffectImmunity(id), false);
    assert.equal(target.checkEffectImmunity({ id, duration: { value: null, expiry: null } }).immune, true);
    assert.equal(target.checkEffectImmunity({ id, duration: { value: 1, units: "rounds" } }).immune, false);
  }
  pass("仅按标识查询不推断实例期限，完整状态仍按期限匹配");
}
const ruleActor = makeActor();
const ruleSource = new XJZLActiveEffect({
  name: "免疫来源", statuses: new Set(), flags: { "xjzl-system": { immunityRules: [
    { kind: "range", categories: ["basic"], tiers: [1, 2] },
    { kind: "exact", slugs: ["pain", "med-buff-yinjian"] },
    { kind: "damage", types: ["all"], mpLoss: true },
    { kind: "manual", key: "launch", name: "击飞" },
    { kind: "manual", key: "ignored", name: "不生效", enabled: false }
  ] } }
}, { parent: ruleActor });
ruleActor.effects.push(ruleSource);
ruleActor.prepareDerivedData();
assert.equal(ruleActor.checkEffectImmunity({ id: "yangxue", statuses: ["yangxue"] }).immune, true);
assert.equal(ruleActor.checkEffectImmunity({ id: "blind", statuses: ["blind"] }).immune, false);
assert.equal(ruleActor.checkEffectImmunity({ id: "unconscious", statuses: ["unconscious"] }).immune, false);
assert.equal(ruleActor.checkEffectImmunity({ name: "剧痛", flags: { "xjzl-system": { slug: "pain", statusCategory: "special" } } }).immune, true);
assert.equal(ruleActor.checkEffectImmunity({
  name: "引剑丹-剑势", flags: { "xjzl-system": { slug: "med-buff-yinjian", statusCategory: "special" } }
}).immune, true);
assert.equal(ruleActor.hasDamageImmunity("fire"), true);
assert.equal(ruleActor.hasMpLossImmunity(), true);
assert.equal(ruleActor.hasManualImmunity("launch"), true);
assert.equal(ruleActor.hasManualImmunity("ignored"), false);
assert.equal(ruleActor.getImmunitySummary().length, 4);
const damageScriptTriggers = [];
ruleActor._runDamageScripts = async trigger => { damageScriptTriggers.push(trigger); };
const immuneDamage = await ruleActor.applyDamage({ amount: 30, type: "mental", isHit: true });
assert.equal(immuneDamage.finalDamage, 0);
assert.equal(immuneDamage.immune, true);
assert.deepEqual(damageScriptTriggers, ["preDefense"]);
const existingPain = new XJZLActiveEffect({
  name: "剧痛", statuses: new Set(["pain"]), flags: { "xjzl-system": { slug: "pain", stackable: true, stacks: 3 } }
}, { parent: ruleActor });
ruleActor.effects.push(existingPain);
ruleActor.effects.get = id => ruleActor.effects.find(effect => effect.id === id);
// 模拟 passive 在派生阶段额外注册，净化不能只保留 AE flags 声明的规则。
ruleActor.registerImmunityRules([{ kind: "exact", slugs: ["marker", "blind"] }]);
assert.equal(ruleActor.checkEffectImmunity({ flags: { "xjzl-system": { slug: "marker" } } }).immune, false);
assert.equal(ruleActor.checkEffectImmunity({ flags: { "xjzl-system": { slug: "marker", statusCategory: "custom" } } }).immune, true);
const cleansed = await ruleActor.cleanseImmuneEffects();
assert.deepEqual(cleansed.map(effect => effect.id), [existingPain.id]);
assert.equal(ruleActor.effects.includes(existingPain), false);
assert.deepEqual(await ruleActor.cleanseImmuneEffects(), []);
assert.equal(ruleActor.checkEffectImmunity({ statuses: ["blind"] }).immune, true);
pass("规则免疫严格校验、范围排除特殊状态，支持伤害、内力流失及只读手动查询");

{
  const target = makeActor();
  target.prepareDerivedData();
  const addStack = relation => ActiveEffectManager.addEffect(target, {
    name: "混合来源", system: { changes: [] },
    flags: { "xjzl-system": { slug: "mixed", statusCategory: "custom", tier: 1,
      sourceRelation: relation, stackable: true } }
  });
  await addStack("enemy");
  await addStack("ally");
  target.registerImmunityRules([{ kind: "range", categories: ["custom"], relations: ["enemy"] }]);
  assert.equal(target.effects.length, 1);
  assert.equal(target.checkEffectImmunity(target.effects[0]).immune, false);
  await addStack("enemy");
  assert.equal(target.effects[0].getFlag("xjzl-system", "stacks"), 2);
  pass("混合来源已有层不按敌方整体净化，新敌方层仍被拦截");
}

const durationActor = makeActor();
let durationRenders = 0;
durationActor.render = () => { durationRenders++; };
await durationActor.onUpdateEffectDurations([{
  updateDuration() { throw new Error("时长回调不应再次计算 AE"); }
}], "turnStart", {});
assert.equal(durationRenders, 1);
durationActor.type = "container";
await durationActor.onUpdateEffectDurations([], "turnStart", {});
assert.equal(durationRenders, 1);
pass("时长通知仅刷新角色卡，不重复计算 AE；物资节点不参与战斗时长显示");

// 使用真实物品脚本，避免只测试手写的状态数据。
const AsyncScript = Object.getPrototypeOf(async function () {}).constructor;
function moveScript(file, name, trigger, ...bindings) {
  const items = JSON.parse(readFileSync(resolve(root, "data/wuxue", file + ".json"), "utf8"));
  const move = items.flatMap(item => item.system.moves).find(move => move.name === name);
  return new AsyncScript("actor", "args", "thisItem", "move", ...bindings, move.scripts.find(s => s.trigger === trigger).script);
}

{
  const books = JSON.parse(readFileSync(resolve(root, "data/neigong/emeipai.json"), "utf8"));
  const script = books.find(book => book.name === "《五符经》").system.config.stage3.scripts
    .find(entry => entry.label === "五符经-反噬").script;
  const run = new AsyncScript("actor", "args", "thisItem", "move", script);
  let writes = 0;
  const attacker = {
    system: { resources: { mp: { value: 20 } } },
    applyDamage: async () => {},
    hasMpLossImmunity: () => true,
    changeResources: async updates => { writes++; attacker.system.resources.mp.value = updates["system.resources.mp.value"]; }
  };
  const actor = { system: { resources: { huti: 0 } }, showFloatyText() {} };
  await run(actor, { attacker, hutiLost: 1 }, {}, undefined);
  assert.equal(attacker.system.resources.mp.value, 20);
  attacker.hasMpLossImmunity = () => false;
  await run(actor, { attacker, hutiLost: 1 }, {}, undefined);
  assert.equal(attacker.system.resources.mp.value, 10);
  assert.equal(writes, 2);
}
pass("五符经反噬只免疫内力流失，不影响无免疫时的扣减");

{
  const actor = makeActor();
  const target = makeActor();
  target.system.martial = {};
  const hit = { isHit: true, target };
  const base = structuredClone(CONFIG.statusEffects.gangjin);
  const grant = moveScript("daofa", "刀舞乱麻", "hit");
  await grant(actor, hit, { uuid: "Item.a" });
  await moveScript("daofa", "闭门挥刀", "hit")(actor, hit, { uuid: "Item.b" });
  assert.equal(actor.effects.length, 1);
  const [effect] = actor.effects;
  assert.equal(effect.getFlag("xjzl-system", "stacks"), 2);
  assert.equal(effect.getFlag("xjzl-system", "maxStacks"), 3);
  assert.equal(Number(effect.system.changes[0].value), 10);
  assert.deepEqual(CONFIG.statusEffects.gangjin, base);
  const output = { damage: 0, bonusDesc: [] };
  await moveScript("daofa", "云龙九现", "calc")(actor, { output });
  assert.equal(output.damage, 30);
  foundry.applications.api.DialogV2 = { confirm: async () => true };
  actor.effects.get = id => actor.effects.find(e => e.id === id);
  const spend = moveScript("daofa", "刀疾风逝", "attack");
  await spend(actor, {});
  assert.equal(Number(effect.system.changes[0].value), 5);
  await spend(actor, {});
  assert.equal(actor.effects.length, 0);
  actor.checkEffectImmunity = effect => ({
    immune: XJZLActiveEffect.getSystemStatusSlug(effect) === "gangjin"
  });
  await grant(actor, hit, { uuid: "Item.a" });
  assert.equal(actor.effects.length, 0);
}
pass("追风双刀与胡家刀诀共用刚劲，跨来源叠层、查询、消耗和免疫");

{
  const target = makeActor();
  target.system.martial = {};
  const item = { uuid: "Item.xue", effects: { getName: name => {
    assert.equal(name, "震伤");
    return { toObject: () => ({ name, flags: { "xjzl-system": { slug: "zhenshang" } } }) };
  } } };
  target.changeResources = () => assert.fail("血流不止不能清空内力");
  await moveScript("tushou", "神驼夺命", "hit")(makeActor(), { isHit: true, target }, item);
  assert.ok(hasSlug(target, "zhenshang"));
  const bleed = target.effects.find(e => e.getFlag("xjzl-system", "slug") === "endless_bleed");
  assert.equal(bleed.duration.value, 2);
  assert.deepEqual(bleed.system.changes, []);
  await moveScript("zhenwujiao", "化为绕指柔", "hit")(makeActor(), { isBroken: true, target }, item);
  assert.equal(target.effects.length, 2);
  assert.equal(bleed.duration.value, null);
}
pass("血流不止不清空或锁定内力，百炼剑法可续至脱战");

for (const [bookName, move, slug, outputSlug, trigger] of [
  ["醉仙剑法", "举杯邀月", "hushen", "xianniang", "damaged"],
  ["醉八仙", "仙姑献酒", "qingling", "zui_ba_xian", "avoided"]
]) {
  const source = JSON.parse(readFileSync(resolve(root, "data/wuxue/bixiaoshishen.json"), "utf8"))
    .find(i => i.name === bookName);
  const item = { uuid: "Item.drink", effects: { getName: name => {
    const data = source.effects.find(e => e.name === name);
    return data && new XJZLActiveEffect(data);
  } } };
  const actor = makeActor();
  actor.effects.get = id => actor.effects.find(e => e.id === id);
  actor.system.resources.alcohol = { max: 40, value: 0 };
  actor.update = async () => {};
  const grant = moveScript("bixiaoshishen", move, "hit");
  await ActiveEffectManager.addEffect(actor, slug);
  await grant(actor, {}, item, { computedLevel: 1 });
  await grant(actor, {}, item, { computedLevel: 1 });
  await ActiveEffectManager.addEffect(actor, { id: slug, origin: "Item.other" });
  assert.equal(actor.effects.length, 1);
  const [buff] = actor.effects;
  assert.equal(buff.getFlag("xjzl-system", "stacks"), 3);
  assert.equal(buff.scripts.length, 1);
  assert.equal(buff.scripts[0].trigger, trigger);
  const run = new AsyncScript("actor", "args", "thisEffect", "fromUuid", buff.scripts[0].script);
  await run(actor, { type: "waigong", finalDamage: 10 }, buff, async uuid => uuid === item.uuid ? item : null);
  assert.ok(!hasSlug(actor, slug));
  assert.ok(hasSlug(actor, outputSlug));
  assert.equal(actor.effects[0].getFlag("xjzl-system", "stacks"), 3);
  const fresh = await ActiveEffectManager.addEffect(actor, slug);
  assert.equal(fresh.scripts.length, 0);
  pass(bookName + "与普通状态叠层，重复施加只转化一次，移除后不残留监听");
}

for (const [file, move, slug, granted] of [
  ["gongchuagn2026", "三叠瓦黛", "hushen", 3],
  ["gunfa", "愚公落泪", "qingling", 1]
]) {
  const grant = moveScript(file, move, "attack");
  const defend = slug === "hushen" ? moveScript(file, move, "preDefense", "Macros") : null;
  for (const stanceFirst of [true, false]) {
    const actor = makeActor();
    actor.effects.get = id => actor.effects.find(e => e.id === id);
    if (!stanceFirst) await ActiveEffectManager.addEffect(actor, slug);
    await grant(actor, {}, { uuid: "Item.stance" });
    await actor.clearStanceTiedEffects("Item.stance");
    if (stanceFirst) await ActiveEffectManager.addEffect(actor, slug);
    assert.equal(actor.effects.length, 1);
    const [effect] = actor.effects;
    assert.equal(effect.getFlag("xjzl-system", "stacks"), granted + 1);
    assert.equal(!!effect.getFlag("xjzl-system", "tiedToStance"), stanceFirst);
    if (defend) {
      await defend(actor, {}, { uuid: "Item.stance" }, null, { checkStance: () => true });
    } else {
      await ActiveEffectManager.removeEffect(actor, slug, 1);
    }
    assert.equal(effect.getFlag("xjzl-system", "stacks"), granted + (defend && !stanceFirst ? 1 : 0));
    await actor.clearStanceTiedEffects("Item.otherStance");
    assert.equal(actor.effects.length, stanceFirst ? 0 : 1);
  }
}
pass("护身、轻灵沿用同 slug 刷新，切换架招时整条移除绑定效果");

{
  const actor = makeActor();
  actor.effects.get = id => actor.effects.find(e => e.id === id);
  await ActiveEffectManager.addEffect(actor, {
    id: "qingling", flags: { "xjzl-system": { tiedToStance: true } }
  }, 4);
  assert.equal(actor.effects[0].getFlag("xjzl-system", "stacks"), 4);
  await ActiveEffectManager.addEffect(actor, "qingling");
  assert.equal(actor.effects[0].getFlag("xjzl-system", "stacks"), 5);
}
pass("架招轻灵不设置额外层数上限，后续普通轻灵仍可继续叠层");

console.log(`\n全部 ${passed} 组断言通过。`);
