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
    sheets: { ActiveEffectConfig: class {
      constructor(options = {}) { Object.assign(this, options); }
      async _preparePartContext(partId, context) { return context; }
      _processFormData() { return {}; }
    } },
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
const { prepareEffects, openImmunityDetails } = await importModule("module/sheets/behaviors/effect-interactions.mjs");
const { XJZLActiveEffectConfig } = await importModule("module/sheets/active-effect-config.mjs");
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
assert.equal(context.effectImmunities[0].name, "目盲");
assert.equal(context.effectImmunities[0].kind, "automatic");
assert.equal(context.effectImmunities[0].details.includes("来源一"), false);
assert.deepEqual(actor.getEffectImmunitySources("blind"), ["来源一", "来源二"]);
{
  // GM 可见来源时才会执行来源拼接，普通玩家的隐藏来源路径无法覆盖此分支。
  const visible = {};
  const user = game.user;
  try {
    game.user = { ...user, isGM: true };
    prepareEffects({ actor }, visible);
  } finally {
    game.user = user;
  }
  assert.equal(visible.automaticImmunities.length, 1);
  assert.match(visible.automaticImmunities[0].details, /来源：来源一、来源二/);
  pass("仅提供免疫时，角色卡可合并并显示有权查看的来源");
}
pass("免疫摘要显示自动规则并遵守来源权限，原始来源数组保留");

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
assert.deepEqual(normalizeImmunityRule({ kind: "manual", key: "launch", name: "击飞", enabled: false }), {
  kind: "manual", enabled: false, key: "launch", name: "击飞"
});
assert.equal(normalizeImmunityRule({ kind: "range", categories: ["special"] }), null);
assert.equal(normalizeImmunityRule({ kind: "damage", types: [] }), null);
const savedMpLossRule = normalizeImmunityRule({ kind: "damage", mpLoss: true });
assert.deepEqual(savedMpLossRule, { kind: "damage", enabled: true, types: [], mpLoss: true });
assert.deepEqual(normalizeImmunityRule(savedMpLossRule), savedMpLossRule);
{
  const status = new XJZLActiveEffect({
    name: "自制状态", flags: { "xjzl-system": { slug: "world-custom", statusCategory: "custom" } }
  });
  const hiddenStatus = new XJZLActiveEffect({
    name: "隐藏状态", flags: { "xjzl-system": { slug: "hidden-custom", statusCategory: "custom" } }
  });
  game.items = [
    { name: "测试物品", visible: true, effects: [status] },
    { name: "不可见物品", visible: false, effects: [hiddenStatus] }
  ];
  const config = new XJZLActiveEffectConfig({ document: {
    id: "picker", name: "指定免疫",
    flags: { "xjzl-system": { immunityRules: [{ kind: "exact", slugs: ["blind"] }] } }
  } });
  const context = await config._preparePartContext("xjzl", {});
  assert.deepEqual(context.xjzl.immunityRules[0].availableItemStatusOptions, [
    { value: "world-custom", name: "自制状态", label: "测试物品 · 自制状态" }
  ]);
  assert.equal(XJZLActiveEffectConfig.DEFAULT_OPTIONS.actions.addImmunitySlug, XJZLActiveEffectConfig.prototype._onAddImmunitySlug);
  config._pendingImmunityRule = { kind: "range", enabled: true, categories: [] };
  const draft = await config._preparePartContext("xjzl", {});
  for (const row of draft.xjzl.immunityRules) {
    assert.deepEqual(row.categoryOptions.filter(choice => choice.selected).map(choice => choice.value),
      ["basic", "powerful", "custom"]);
    assert.equal(row.allTiers, false);
  }
  game.items = [];
  pass("指定免疫提供世界物品状态选择和手动 slug 入口");
}
{
  const config = new XJZLActiveEffectConfig({ document: {
    id: "legacy", name: "旧规则",
    flags: { "xjzl-system": { immunityRules: [
      { kind: "range", tiers: [1, 2] },
      { kind: "range", categories: ["basic", "special"], tiers: [1, 2] },
      { kind: "range", categories: { basic: true }, tiers: [1, 2] }
    ] } }
  } });
  const context = await config._preparePartContext("xjzl", {});
  assert.ok(context.xjzl.immunityRules.every(rule => rule.isInvalid));
  assert.ok(context.xjzl.immunityRules.every(rule => rule.categoryOptions === undefined));
  const rows = [0, 1, 2].map(index => ({
    dataset: { index: String(index), invalid: "true", draft: "false" },
    remove() { rows.splice(rows.indexOf(this), 1); }
  }));
  config.form = { querySelectorAll: () => rows };
  config.submit = async () => { throw new Error("删除时不应提交"); };
  while (rows.length) {
    const row = rows[0];
    await config._onDeleteImmunityRule(null, { dataset: { index: row.dataset.index }, closest: () => row });
  }
  const saved = config._processFormData(null, config.form, {});
  assert.deepEqual(saved.flags["xjzl-system"].immunityRules, []);
  pass("畸形无效规则只读显示；多条可连续删除并统一保存");
}
{
  const actor = makeActor();
  actor.system.resources = { hp: { value: 10, max: 10 }, mp: { value: 12, max: 20 }, rage: { value: 0, max: 10 } };
  actor.effects.push(new XJZLActiveEffect({
    name: "内力流失免疫", statuses: new Set(), flags: { "xjzl-system": { immunityRules: [savedMpLossRule] } }
  }, { parent: actor }));
  actor.prepareDerivedData();
  actor.xjzlStatuses = { regenMpTurnStart: -4 };
  actor.changeResources = async updates => {
    for (const [path, value] of Object.entries(updates)) setProperty(actor, path, value);
  };
  await actor.processRegen("TurnStart");
  assert.equal(actor.system.resources.mp.value, 12);
  pass("内力流失单项规则经 AE 加载后可拦截负恢复");
}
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
{
  const api = foundry.applications.api;
  const dialog = api.DialogV2;
  const escape = foundry.utils.escapeHTML;
  try {
    api.DialogV2 = { wait: options => options };
    foundry.utils.escapeHTML = text => text.replaceAll("<", "&lt;");
    const actor = { name: "测试角色", getImmunitySummary: () => [
      { rule: { kind: "exact", slugs: ["blind"] }, sourceLabel: "护目", sourceUuid: "Item.visible", sourceDurationLabel: "2回合" },
      { rule: { kind: "manual", name: "击飞", note: "<手动>" }, sourceLabel: null }
    ] };
    const options = openImmunityDetails.call({ actor });
    for (const text of ["测试角色", "目盲", "data-source-uuid=\"Item.visible\"", "护目 · 2回合", "手动判定", "击飞", "&lt;手动"]) assert.ok(options.content.includes(text), text);
    assert.ok(!options.content.includes("<手动>"));
    let clickHandler;
    const element = {
      dataset: {},
      addEventListener: (_type, handler) => { clickHandler = handler; }
    };
    options.render(null, { element });
    const opened = {
      visible: true,
      testUserPermission: (_user, level) => level === 2,
      sheet: { render: force => { opened.rendered = force; } }
    };
    registry.set("Item.visible", opened);
    await clickHandler({ target: { closest: () => ({ dataset: { sourceUuid: "Item.visible" } }) }, preventDefault() {} });
    assert.equal(opened.rendered, true);
    const unavailable = {
      visible: false,
      testUserPermission: () => false,
      sheet: { render() { throw new Error("不可见来源不应打开"); } }
    };
    registry.set("Item.hidden", unavailable);
    await clickHandler({ target: { closest: () => ({ dataset: { sourceUuid: "Item.hidden" } }) }, preventDefault() {} });
    assert.equal(notifications.at(-1), "来源文档已删除或当前账号无权查看。");
    registry.delete("Item.visible");
    registry.delete("Item.hidden");
    const viewer = game.user;
    try {
      game.user = { isGM: true };
      const before = notifications.length;
      await clickHandler({ target: { closest: () => ({ dataset: { sourceUuid: "Item.visible" } }) }, preventDefault() {} });
      assert.equal(notifications.length, before + 1);
      assert.equal(notifications.at(-1), "来源文档已删除或当前账号无权查看。");
    } finally {
      game.user = viewer;
    }
  } finally {
    api.DialogV2 = dialog;
    foundry.utils.escapeHTML = escape;
  }
  pass("免疫窗口分组展示状态、可见来源和转义后的手动说明");
}
{
  const api = foundry.applications.api;
  const dialog = api.DialogV2;
  const escape = foundry.utils.escapeHTML;
  const previousUser = game.user;
  let source;
  try {
    api.DialogV2 = { wait: options => options };
    foundry.utils.escapeHTML = text => text.replaceAll("<", "&lt;");
    const viewer = { id: "player", isGM: false, permission: 2 };
    game.user = viewer;
    let opened = 0;
    source = {
      documentName: "Item", uuid: "Item.permission-change", name: "护目",
      testUserPermission: (user, level) => user.permission >= level,
      sheet: { render: () => { opened++; } }
    };
    const actor = Object.assign(Object.create(XJZLActor.prototype), {
      name: "测试角色",
      _immunityRules: [{
        rule: { kind: "exact", enabled: true, slugs: ["blind"] },
        source, sourceUuid: source.uuid, sourceLabel: source.name
      }]
    });
    registry.set(source.uuid, source);
    const options = openImmunityDetails.call({ actor });
    assert.equal(actor.getImmunitySummary()[0].sourceUuid, source.uuid);
    let clickHandler;
    const element = { dataset: {}, addEventListener: (_type, handler) => { clickHandler = handler; } };
    options.render(null, { element });
    viewer.permission = 1;
    assert.equal(actor.getImmunitySummary()[0].sourceUuid, null);
    await clickHandler({
      target: { closest: () => ({ dataset: { sourceUuid: source.uuid } }) },
      preventDefault() {}
    });
    assert.equal(opened, 0);
    assert.equal(notifications.at(-1), "来源文档已删除或当前账号无权查看。");
  } finally {
    if (source) registry.delete(source.uuid);
    game.user = previousUser;
    api.DialogV2 = dialog;
    foundry.utils.escapeHTML = escape;
  }
  pass("免疫详情弹窗打开后来源权限降为 LIMITED 时旧链接仍会被拦截");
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
{
  const summary = {};
  prepareEffects({ actor: {
    appliedEffects: [],
    getImmunitySummary: () => [
      { rule: normalizeImmunityRule({ kind: "damage", types: ["all"], mpLoss: true }) },
      { rule: normalizeImmunityRule({ kind: "range", categories: ["basic", "powerful", "custom"], tiers: [1, 2] }) }
    ]
  } }, summary);
  assert.equal(summary.effectImmunities[0].name, "全部伤害及内力流失");
  assert.match(summary.effectImmunities[0].details, /毒素伤害/);
  assert.equal(summary.effectImmunities[1].name, "人级、地级状态");
  assert.match(summary.effectImmunities[1].details, /非特殊状态/);
  pass("免疫栏压缩长名称，详情保留伤害类型和特殊状态边界");
}
{
  const special = { transfer: true, flags: { "xjzl-system": { slug: "med-buff-yinjian", statusCategory: "special" } } };
  assert.equal(ruleActor.checkEffectImmunity({ ...special, parent: { documentName: "Item" } }).immune, false);
  assert.equal(ruleActor.checkEffectImmunity({ ...special, parent: { documentName: "Actor" } }).immune, true);
  pass("指名免疫只拦截实际状态，物品被动即使保留特殊分类也不受影响");
}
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
  const immune = await ActiveEffectManager._addEffectWithOutcome(ruleActor, pain);
  assert.equal(immune.status, "immune");
  const resilient = makeActor();
  resilient.system.skills.rennai = { total: 1 };
  const resisted = await ActiveEffectManager._addEffectWithOutcome(resilient, pain);
  assert.equal(resisted.status, "resisted");
  const transformed = makeActor();
  transformed.effects.push(new XJZLActiveEffect({
    name: "颤手", flags: { "xjzl-system": { slug: "chanshou", stackable: true, stacks: 4 } }, system: { changes: [] }
  }, { parent: transformed }));
  const result = await ActiveEffectManager._addEffectWithOutcome(transformed, {
    name: "颤手", flags: { "xjzl-system": { slug: "chanshou", stackable: true } }, system: { changes: [] }
  });
  assert.equal(result.status, "transformed");
  assert.equal(result.name, game.i18n.localize(CONFIG.statusEffects.jiaoxie.name));
  pass("状态施加结果直接区分免疫、忍耐豁免和状态转化");
}
for (const useOutcome of [false, true]) {
  const actor = makeActor();
  actor.registerEffectImmunities(["jiaoxie"]);
  const weapon = { id: "weapon", type: "weapon", system: { equipped: true } };
  actor.items = [weapon];
  actor.updateEmbeddedDocuments = async (_type, updates) => {
    for (const update of updates) {
      const item = actor.items.find(entry => entry.id === update._id);
      if (item) item.system.equipped = update["system.equipped"];
    }
  };
  actor.effects.push(new XJZLActiveEffect({
    name: "颤手", flags: { "xjzl-system": { slug: "chanshou", stackable: true, stacks: 4 } }, system: { changes: [] }
  }, { parent: actor }));
  const incoming = { name: "颤手", flags: { "xjzl-system": { slug: "chanshou", stackable: true } }, system: { changes: [] } };
  const outcome = useOutcome
    ? await ActiveEffectManager._addEffectWithOutcome(actor, incoming)
    : await ActiveEffectManager.addEffect(actor, incoming);
  assert.equal(weapon.system.equipped, false);
  assert.equal(hasSlug(actor, "chanshou"), false);
  if (useOutcome) assert.equal(outcome.status, "immune");
}
pass("缴械被免疫时，普通与结算结果入口仍都会按颤手规则卸下武器");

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

{
  const target = makeActor();
  target.prepareDerivedData();
  const apply = id => ActiveEffectManager.addEffect(target, {
    name: "飞鸿踏雪", system: { changes: [] },
    duration: id ? { expiry: "combatEnd" } : { value: 1, units: "rounds", expiry: "turnStart" },
    flags: { "xjzl-system": { slug: "feihongtaxue", statusCategory: "custom",
      tiedToStance: !id, feihongtaxueApplicationId: id } }
  });
  await apply("first");
  await apply("second");
  const effect = target.effects[0];
  assert.equal(effect.getFlag("xjzl-system", "feihongtaxueApplicationId"), "second");
  await apply(null);
  assert.equal(target.effects.length, 1);
  assert.equal(effect.getFlag("xjzl-system", "feihongtaxueApplicationId"), null);
  assert.equal(effect.getFlag("xjzl-system", "tiedToStance"), true);
  assert.equal(effect.duration.expiry, "turnStart");
  await apply("third");
  assert.equal(effect.getFlag("xjzl-system", "tiedToStance"), false);
  assert.equal(effect.duration.expiry, "combatEnd");
  pass("飞鸿踏雪刷新时替换清理标识、架招绑定和期限");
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
