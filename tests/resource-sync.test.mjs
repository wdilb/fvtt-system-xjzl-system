/**
 * 在 Foundry V14 文档替身上运行资源同步入口和系统 AE 生命周期钩子。
 * 运行：node --experimental-vm-modules --test tests/resource-sync.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const translations = JSON.parse(readFileSync(resolve(root, "lang/zh-cn.json"), "utf8"));

let idSeq = 0;
function nextId(prefix = "id") {
  return `${prefix}${++idSeq}`;
}

function getProperty(object, path) {
  if (!path) return object;
  return String(path).split(".").reduce((cur, key) => (cur == null ? undefined : cur[key]), object);
}

function setProperty(object, path, value) {
  const keys = String(path).split(".");
  let cur = object;
  for (const key of keys.slice(0, -1)) {
    if (!cur[key] || typeof cur[key] !== "object") cur[key] = {};
    cur = cur[key];
  }
  cur[keys.at(-1)] = value;
}

function deleteProperty(object, path) {
  const keys = String(path).split(".");
  let cur = object;
  for (const key of keys.slice(0, -1)) {
    if (!cur || typeof cur !== "object") return;
    cur = cur[key];
  }
  if (cur && typeof cur === "object") delete cur[keys.at(-1)];
}

function deepClone(value) {
  if (value instanceof DataOperator) return value;
  if (Array.isArray(value)) return value.map(deepClone);
  if (value && typeof value === "object" && value.constructor === Object) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepClone(v);
    return out;
  }
  return value;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && value.constructor === Object;
}

class DataOperator {}
class ForcedDeletion extends DataOperator {}

function applyPatchWithDeletion(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (key.includes(".")) {
      if (value instanceof ForcedDeletion) deleteProperty(target, key);
      else setProperty(target, key, deepClone(value));
      continue;
    }
    if (value instanceof ForcedDeletion) {
      delete target[key];
      continue;
    }
    if (isPlainObject(value) && isPlainObject(target[key])) {
      applyPatchWithDeletion(target[key], value);
      continue;
    }
    target[key] = deepClone(value);
  }
}

function canonicalString(value) {
  const sort = v => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])]));
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

class MockActiveEffectBase {
  constructor(data = {}, { parent = null } = {}) {
    const cloned = structuredClone(data);
    this._id = cloned._id || nextId("ae");
    this.id = this._id;
    this.parent = parent;
    this.name = cloned.name ?? "";
    this.img = cloned.img ?? "";
    this.description = cloned.description ?? "";
    this.transfer = cloned.transfer ?? false;
    this.disabled = cloned.disabled ?? false;
    this.showIcon = cloned.showIcon;
    this.origin = cloned.origin;
    this.system = cloned.system ?? { changes: [] };
    this.flags = cloned.flags ?? {};
    this.duration = cloned.duration ?? {};
    this.start = cloned.start;
    this._source = {
      _id: this._id,
      name: this.name,
      img: this.img,
      description: this.description,
      transfer: this.transfer,
      disabled: this.disabled,
      showIcon: this.showIcon,
      origin: this.origin,
      system: structuredClone(this.system),
      flags: structuredClone(this.flags),
      duration: structuredClone(this.duration),
      start: cloned.start
    };
  }

  _prepareCombatBasedDuration(duration) {
    return duration;
  }

  getFlag(scope, key) {
    return getProperty(this.flags?.[scope], key);
  }

  updateSource(updates) {
    applyPatchWithDeletion(this._source, updates);
    applyPatchWithDeletion(this, updates);
  }

  toObject() {
    return structuredClone({
      _id: this._id,
      name: this.name,
      img: this.img,
      description: this.description,
      transfer: this.transfer,
      disabled: this.disabled,
      ...(this.showIcon !== undefined ? { showIcon: this.showIcon } : {}),
      ...(this.origin !== undefined ? { origin: this.origin } : {}),
      ...(this.start !== undefined ? { start: this.start } : {}),
      system: this.system,
      flags: this.flags,
      duration: this.duration
    });
  }

  async _preCreate() { return true; }
  async _preUpdate(changed) {
    // Foundry V14 只在更新显式提交 null 时重置时长单位。
    if (changed.duration?.value === null) changed.duration.units = "seconds";
  }

  async update(changed, options = {}) {
    const draft = deepClone(changed);
    const allowed = await this._preUpdate(draft, options, "gm");
    if (allowed === false || options.forceCancelUpdate) return undefined;

    const before = canonicalString(this.toObject());
    const simulated = deepClone(this.toObject());
    applyPatchWithDeletion(simulated, draft);
    if (canonicalString(simulated) === before) {
      // 无实质差异时，Foundry 允许返回 undefined
      return undefined;
    }
    this.updateSource(draft);
    if (options.returnUndefinedOnUpdate) return undefined;
    return this;
  }
}

class MockEffectCollection extends Array {
  get(id) {
    return this.find(e => e.id === id);
  }
}

class MockItem {
  constructor(data = {}, { parent = null } = {}) {
    const cloned = structuredClone(data);
    this._id = cloned._id || nextId("item");
    this.id = this._id;
    this.parent = parent;
    this.name = cloned.name ?? "";
    this.type = cloned.type ?? "misc";
    this.img = cloned.img ?? "";
    this.system = cloned.system ?? {};
    this._source = {
      _id: this._id,
      name: this.name,
      type: this.type,
      img: this.img,
      system: structuredClone(this.system)
    };
    this.effects = new MockEffectCollection();
    for (const effData of cloned.effects || []) {
      this.effects.push(new XJZLActiveEffect(effData, { parent: this }));
    }
  }

  toObject() {
    return structuredClone({
      _id: this._id,
      name: this.name,
      type: this.type,
      img: this.img,
      system: this.system,
      effects: this.effects.map(e => e.toObject())
    });
  }

  async update(changed, options = {}) {
    if (options.forceCancelItemUpdate) return undefined;
    if (changed.name !== undefined) {
      this.name = changed.name;
      this._source.name = changed.name;
    }
    if (changed.img !== undefined) {
      this.img = changed.img;
      this._source.img = changed.img;
    }
    if (changed.system !== undefined) {
      // Foundry V14 NumberField 允许 null，但拒绝对象（例如误把 null 转成 {}）
      if (this.type === "consumable" && changed.system.quantity !== undefined
        && changed.system.quantity !== null && typeof changed.system.quantity !== "number") {
        throw new Error(`Invalid NumberField value for quantity: ${JSON.stringify(changed.system.quantity)}`);
      }
      // Foundry 的默认更新会递归合并 system，省略的字段保留原值。
      applyPatchWithDeletion(this._source.system, changed.system);
      this.system = structuredClone(this._source.system);
    }
    return this;
  }

  async createEmbeddedDocuments(embeddedName, docs = [], options = {}) {
    assert.equal(embeddedName, "ActiveEffect");
    const created = [];
    for (const raw of docs) {
      const data = structuredClone(raw);
      if (!options.keepId) data._id = nextId("ae");
      const eff = new XJZLActiveEffect(data, { parent: this });
      const allowed = await eff._preCreate(data, options, "gm");
      if (allowed === false) continue;
      this.effects.push(eff);
      created.push(eff);
    }
    return created;
  }

  async deleteEmbeddedDocuments(embeddedName, ids = []) {
    assert.equal(embeddedName, "ActiveEffect");
    const idSet = new Set(ids);
    const deleted = this.effects.filter(e => idSet.has(e.id));
    this.effects.splice(0, this.effects.length, ...this.effects.filter(e => !idSet.has(e.id)));
    return deleted;
  }
}

class MockItemCollection extends Array {
  get(id) {
    return this.find(i => i.id === id);
  }
}

// 注入最小全局 Foundry 环境后导入真实模块
globalThis.ActiveEffect = MockActiveEffectBase;
globalThis.Actor = class {};
globalThis.Item = MockItem;
globalThis.CONFIG = { time: { roundTime: 2 } };
globalThis.foundry = {
  applications: { api: { DialogV2: { wait: async () => null } } },
  data: { fields: {}, operators: { DataOperator, ForcedDeletion } },
  utils: {
    deepClone,
    getProperty,
    setProperty,
    isPlainObject,
    randomID: () => nextId("rnd")
  }
};
String.prototype.slugify = function () { return String(this).toLowerCase(); };

const uuidMap = new Map();
const packs = [];
const actors = [];
const scenes = [];

globalThis.fromUuid = async uuid => uuidMap.get(uuid) ?? null;
globalThis.game = {
  _documentsReady: true,
  combats: new Map(),
  combat: null,
  settings: { get: () => "initiative" },
  i18n: {
    localize: key => getProperty(translations, key) ?? key,
    pluralRules: new Intl.PluralRules("zh-CN"),
    format: (key, values) => String(getProperty(translations, key) ?? key).replace(/\{([^}]+)\}/g, (_, k) => values[k])
  },
  packs: {
    filter: predicate => packs.filter(predicate)
  },
  actors: {
    filter: predicate => actors.filter(predicate)
  },
  scenes
};

const { XJZLActiveEffect } = await import("../module/documents/active-effect.mjs");
const { runResourceSync } = await import("../module/managers/resource-sync-manager.mjs");

function registerPack(packName, packLabel, sourceItems) {
  const collection = `xjzl-system.${packName}`;
  const indexEntries = [];
  for (const raw of sourceItems) {
    const id = raw._id || nextId("src");
    const uuid = `Compendium.${collection}.${id}`;
    const doc = new MockItem({ ...raw, _id: id });
    uuidMap.set(uuid, doc);
    indexEntries.push({ _id: id, uuid, name: doc.name, type: doc.type });
  }
  packs.push({
    collection,
    metadata: { type: "Item", system: "xjzl-system", name: packName, label: packLabel },
    getIndex: async () => indexEntries
  });
}

function resetWorld() {
  uuidMap.clear();
  packs.length = 0;
  actors.length = 0;
  scenes.length = 0;
  game.combats.clear();
  game.combat = null;
}

test("XJZLActiveEffect._preUpdate 仅转换普通伪数组对象，不破坏 ForcedDeletion 与 null", async () => {
  const effect = new XJZLActiveEffect({
    name: "测试效果",
    flags: { "xjzl-system": { scripts: [{ label: "a", trigger: "hit", script: "" }] } }
  });

  // 1. 表单伪数组对象应转为纯数组
  const formChanged = { flags: { "xjzl-system": { scripts: { "0": { label: "b" }, "1": { label: "c" } } } } };
  await effect._preUpdate(formChanged, {}, "gm");
  assert.deepEqual(formChanged.flags["xjzl-system"].scripts, [{ label: "b" }, { label: "c" }]);

  // 2. ForcedDeletion 实例必须原样保留，不能被 Object.values() 变成 []
  const delChanged = { flags: { "xjzl-system": { scripts: new ForcedDeletion() } } };
  await effect._preUpdate(delChanged, {}, "gm");
  assert.ok(delChanged.flags["xjzl-system"].scripts instanceof ForcedDeletion);

  // 3. null 值不抛 TypeError 且原样保留
  const nullChanged = { flags: { "xjzl-system": { scripts: null } } };
  await effect._preUpdate(nullChanged, {}, "gm");
  assert.equal(nullChanged.flags["xjzl-system"].scripts, null);

  // 4. 普通数组保持不变
  const arr = [{ label: "keep" }];
  const arrChanged = { flags: { "xjzl-system": { scripts: arr } } };
  await effect._preUpdate(arrChanged, {}, "gm");
  assert.deepEqual(arrChanged.flags["xjzl-system"].scripts, arr);
});

test("春雨润物诀（随风潜入夜无 scripts，角色与 Token 含 scripts: []）正常识别与更新", async () => {
  resetWorld();

  // 合集源：随风潜入夜无 scripts 字段
  const wuxueSource = {
    name: "春雨润物诀",
    type: "wuxue",
    system: {
      category: "wuxue",
      sect: "baicaoge",
      tier: 2,
      moves: [{ id: "m1", name: "随风潜入夜", type: "stance", description: "新版描述" }],
      scripts: []
    },
    effects: [
      {
        name: "随风潜入夜",
        description: "周围队友残疾检定回怒。",
        transfer: false,
        flags: { "xjzl-system": { slug: "suifeng_stance_aura", stackable: false, tiedToStance: true } },
        system: { changes: [] },
        showIcon: 2
      }
    ]
  };
  registerPack("wuxue", "武学", [wuxueSource]);

  // 角色 1：内容完全一致，仅多出 _preCreate 生成的 slug/stacks/baseChanges/scripts: [] -> 应判定为 unchanged
  const actorSame = {
    id: "a1",
    uuid: "Actor.a1",
    name: "角色甲",
    type: "character",
    items: new MockItemCollection()
  };
  const sameItem = new MockItem({
    name: "春雨润物诀",
    type: "wuxue",
    system: {
      category: "wuxue",
      sect: "baicaoge",
      tier: 2,
      moves: [{ id: "m1", name: "随风潜入夜", type: "stance", description: "新版描述" }],
      scripts: []
    },
    effects: [
      {
        name: "随风潜入夜",
        description: "周围队友残疾检定回怒。",
        transfer: false,
        flags: {
          "xjzl-system": {
            slug: "suifeng_stance_aura",
            stackable: false,
            tiedToStance: true,
            stacks: 1,
            baseChanges: [],
            scripts: []
          }
        },
        system: { changes: [] },
        showIcon: 2
      }
    ]
  }, { parent: actorSame });
  let sameUpdateCalls = 0;
  const origSameEffUpdate = sameItem.effects[0].update.bind(sameItem.effects[0]);
  sameItem.effects[0].update = async (...args) => { sameUpdateCalls++; return origSameEffUpdate(...args); };
  actorSame.items.push(sameItem);

  // 角色 2：AE description 有旧值，且带 scripts: [] -> 应正常 updated，不触发“更新被取消”
  const actorOutdated = {
    id: "a2",
    uuid: "Actor.a2",
    name: "角色乙",
    type: "character",
    items: new MockItemCollection()
  };
  const outdatedItem = new MockItem({
    name: "春雨润物诀",
    type: "wuxue",
    system: {
      category: "wuxue",
      sect: "baicaoge",
      tier: 2,
      moves: [{ id: "m1", name: "随风潜入夜", type: "stance", description: "旧版描述" }],
      scripts: []
    },
    effects: [
      {
        name: "随风潜入夜",
        description: "旧版光环描述。",
        transfer: false,
        flags: {
          "xjzl-system": {
            slug: "suifeng_stance_aura",
            stackable: false,
            tiedToStance: true,
            stacks: 1,
            baseChanges: [],
            scripts: []
          }
        },
        system: { changes: [] },
        showIcon: 2
      }
    ]
  }, { parent: actorOutdated });
  actorOutdated.items.push(outdatedItem);
  actors.push(actorSame, actorOutdated);

  // 场景中的非关联 Token：delta 中也存在旧版春雨润物诀（带 scripts: []）
  const tokenActor = {
    id: "a2",
    uuid: "Scene.s1.Token.t1.Actor.a2",
    name: "百草弟子",
    items: new MockItemCollection()
  };
  const tokenItem = new MockItem({
    _id: "tokItem1",
    name: "春雨润物诀",
    type: "wuxue",
    system: {
      category: "wuxue",
      sect: "baicaoge",
      tier: 2,
      moves: [{ id: "m1", name: "随风潜入夜", type: "stance", description: "旧版描述" }],
      scripts: []
    },
    effects: [
      {
        name: "随风潜入夜",
        description: "Token 旧描述。",
        transfer: false,
        flags: {
          "xjzl-system": {
            slug: "suifeng_stance_aura",
            stackable: false,
            tiedToStance: true,
            stacks: 1,
            baseChanges: [],
            scripts: []
          }
        },
        system: { changes: [] },
        showIcon: 2
      }
    ]
  }, { parent: tokenActor });
  tokenActor.items.push(tokenItem);
  scenes.push({
    id: "s1",
    name: "百草谷",
    tokens: [
      {
        id: "t1",
        uuid: "Scene.s1.Token.t1",
        name: "百草弟子",
        actorLink: false,
        baseActor: actorOutdated,
        actor: tokenActor,
        _source: { delta: { items: [{ _id: "tokItem1", type: "wuxue" }] } }
      }
    ]
  });

  const report = await runResourceSync({ includeTokens: true });
  assert.equal(sameUpdateCalls, 0);
  assert.equal(report.actors[0].items[0].status, "unchanged");
  assert.equal(report.actors[1].items[0].status, "updated");
  assert.equal(outdatedItem.effects[0].description, "周围队友残疾检定回怒。");
  assert.equal(report.tokens[0].items[0].status, "updated");
  assert.equal(tokenItem.effects[0].description, "周围队友残疾检定回怒。");
});

test("现存 AE 含非空 scripts 而合集已移除时，ForcedDeletion 必须完整清除旧脚本", async () => {
  resetWorld();
  registerPack("wuxue", "武学", [{
    name: "测试剑法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "剑意",
        description: "新描述",
        transfer: false,
        flags: { "xjzl-system": { slug: "jianyi" } },
        system: { changes: [] }
      }
    ]
  }]);

  const actor = { id: "a1", uuid: "Actor.a1", name: "测试侠客", type: "character", items: new MockItemCollection() };
  const item = new MockItem({
    name: "测试剑法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "剑意",
        description: "旧描述",
        transfer: false,
        flags: {
          "xjzl-system": {
            slug: "jianyi",
            scripts: [{ label: "废弃脚本", trigger: "hit", script: "return;" }]
          }
        },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });
  actor.items.push(item);
  actors.push(actor);

  const report = await runResourceSync();
  assert.equal(report.actors[0].items[0].status, "updated");
  assert.equal(item.effects[0].flags["xjzl-system"].scripts, undefined);
  assert.equal(item.effects[0].description, "新描述");
});

test("AE update() 返回 undefined 时按最终状态核验：已生效则通过，真被取消则抛错并完整回滚", async () => {
  resetWorld();
  registerPack("wuxue", "武学", [{
    name: "核验拳法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "拳劲",
        description: "新拳劲",
        transfer: false,
        flags: { "xjzl-system": { slug: "quanjin" } },
        system: { changes: [] }
      }
    ]
  }]);

  // 1. 返回 undefined 但实际已经写入成功 -> 不误报失败
  const actorOk = { id: "a_ok", uuid: "Actor.a_ok", name: "正常返回Undefined", type: "character", items: new MockItemCollection() };
  const itemOk = new MockItem({
    name: "核验拳法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [{
      name: "拳劲", description: "旧拳劲", transfer: false,
      flags: { "xjzl-system": { slug: "quanjin", scripts: [] } }, system: { changes: [] }
    }]
  }, { parent: actorOk });
  const origOkUpdate = itemOk.effects[0].update.bind(itemOk.effects[0]);
  itemOk.effects[0].update = (changed, opts) => origOkUpdate(changed, { ...opts, returnUndefinedOnUpdate: true });
  actorOk.items.push(itemOk);

  // 2. 真正被 preUpdateActiveEffect 钩子取消 -> 核验不通过，触发回滚且标记为 recovered
  const actorBlocked = { id: "a_blk", uuid: "Actor.a_blk", name: "被钩子拦截", type: "character", items: new MockItemCollection() };
  const itemBlocked = new MockItem({
    name: "核验拳法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [{
      _id: "origAeId1",
      name: "拳劲", description: "旧拳劲", transfer: false,
      flags: { "xjzl-system": { slug: "quanjin", scripts: [] } }, system: { changes: [] }
    }]
  }, { parent: actorBlocked });
  const origBlkUpdate = itemBlocked.effects[0].update.bind(itemBlocked.effects[0]);
  itemBlocked.effects[0].update = (changed, opts) => origBlkUpdate(changed, { ...opts, forceCancelUpdate: true });
  actorBlocked.items.push(itemBlocked);
  actors.push(actorOk, actorBlocked);

  const origConsoleError = console.error;
  console.error = () => {};
  try {
    const report = await runResourceSync();
    assert.equal(report.actors[0].items[0].status, "updated");
    assert.equal(itemOk.effects[0].description, "新拳劲");
    assert.equal(report.actors[1].items[0].status, "recovered");
    assert.equal(itemBlocked.effects[0].id, "origAeId1");
    assert.equal(itemBlocked.effects[0].description, "旧拳劲");
  } finally {
    console.error = origConsoleError;
  }
});

test("消耗品同步保留正数/0/null 数量、缺失时沿用合集默认值，且支持 Token delta", async () => {
  resetWorld();
  registerPack("consumables", "消耗品", [
    {
      name: "金创药",
      type: "consumable",
      system: {
        quantity: 1,
        price: 50,
        quality: 1,
        type: "medicine",
        recovery: { hp: 30, mp: 0, rage: 0 },
        description: "新版金创药说明",
        autoReplace: true
      },
      effects: [
        {
          name: "止血",
          description: "持续止血",
          transfer: false,
          flags: { "xjzl-system": { slug: "med-zhixue", stackable: false } },
          system: { changes: [] }
        }
      ]
    }
  ]);

  const actor = { id: "a1", uuid: "Actor.a1", name: "携药角色", type: "character", items: new MockItemCollection() };
  const itemQty5 = new MockItem({
    name: "金创药",
    type: "consumable",
    system: { quantity: 5, price: 20, quality: 1, type: "medicine", recovery: { hp: 20, mp: 0, rage: 0 }, description: "旧版", autoReplace: true },
    effects: [{ name: "止血", description: "旧止血", transfer: false, flags: { "xjzl-system": { slug: "med-zhixue", scripts: [] } }, system: { changes: [] } }]
  }, { parent: actor });
  const itemQty0 = new MockItem({
    name: "金创药",
    type: "consumable",
    system: { quantity: 0, price: 20, quality: 1, type: "medicine", recovery: { hp: 20, mp: 0, rage: 0 }, description: "旧版", autoReplace: true },
    effects: [{ name: "止血", description: "旧止血", transfer: false, flags: { "xjzl-system": { slug: "med-zhixue", scripts: [] } }, system: { changes: [] } }]
  }, { parent: actor });
  const itemQtyNull = new MockItem({
    name: "金创药",
    type: "consumable",
    system: { quantity: null, price: 20, quality: 1, type: "medicine", recovery: { hp: 20, mp: 0, rage: 0 }, description: "旧版", autoReplace: true },
    effects: []
  }, { parent: actor });
  const itemQtyMissing = new MockItem({
    name: "金创药",
    type: "consumable",
    system: { price: 20, quality: 1, type: "medicine", recovery: { hp: 20, mp: 0, rage: 0 }, description: "旧版", autoReplace: true },
    effects: []
  }, { parent: actor });
  actor.items.push(itemQty5, itemQty0, itemQtyNull, itemQtyMissing);
  actors.push(actor);

  const tokenActor = { id: "a1", uuid: "Scene.s1.Token.t1.Actor.a1", name: "场景护卫", items: new MockItemCollection() };
  const tokenMed = new MockItem({
    _id: "tokMed1",
    name: "金创药",
    type: "consumable",
    system: { quantity: 3, price: 20, quality: 1, type: "medicine", recovery: { hp: 20, mp: 0, rage: 0 }, description: "旧版", autoReplace: true },
    effects: [{ name: "止血", description: "旧止血", transfer: false, flags: { "xjzl-system": { slug: "med-zhixue", scripts: [] } }, system: { changes: [] } }]
  }, { parent: tokenActor });
  tokenActor.items.push(tokenMed);
  scenes.push({
    id: "s1",
    name: "驿站",
    tokens: [{
      id: "t1", uuid: "Scene.s1.Token.t1", name: "场景护卫",
      actorLink: false, baseActor: actor, actor: tokenActor,
      _source: { delta: { items: [{ _id: "tokMed1", type: "consumable" }] } }
    }]
  });

  const report = await runResourceSync({ includeTokens: true });
  assert.deepEqual(report.actors[0].items.map(i => i.status), ["updated", "updated", "updated", "updated"]);
  assert.equal(itemQty5.system.quantity, 5);
  assert.equal(itemQty5.system.recovery.hp, 30);
  assert.equal(itemQty5.effects[0].description, "持续止血");

  assert.equal(itemQty0.system.quantity, 0);
  assert.equal(itemQtyNull.system.quantity, null);
  assert.equal(itemQtyMissing.system.quantity, 1);

  assert.equal(report.tokens[0].items[0].status, "updated");
  assert.equal(tokenMed.system.quantity, 3);
  assert.equal(tokenMed.effects[0].description, "持续止血");
});

test("八珍益母散同步将缺失和空使用脚本视为等价，并清空合集已移除的脚本", async () => {
  resetWorld();
  const resource = {
    name: "八珍益母散",
    type: "consumable",
    system: { quantity: 1, price: 100, recovery: { hp: 100, mp: 0, rage: 0 } }
  };
  registerPack("consumables", "消耗品", [resource]);
  const actor = { id: "a1", uuid: "Actor.a1", name: "携药角色", type: "character", items: new MockItemCollection() };
  const items = [
    { quantity: 5, usageScript: "" },
    { quantity: 3, usageScript: "", price: 80 },
    { quantity: 2, usageScript: "return;" }
  ].map(system => new MockItem({
    ...resource,
    system: { ...resource.system, ...system }
  }, { parent: actor }));
  actor.items.push(...items);
  actors.push(actor);

  const report = await runResourceSync();
  assert.deepEqual(report.actors[0].items.map(item => item.status), ["unchanged", "updated", "updated"]);
  assert.equal(report.backup.length, 2);
  assert.equal(items[1].system.price, 100);
  assert.deepEqual(items.map(item => item.system.quantity), [5, 3, 2]);
  assert.deepEqual(items.map(item => item.system.usageScript), ["", "", ""]);
  assert.deepEqual(items.map(item => item.effects.length), [0, 0, 0]);

  const repeatedReport = await runResourceSync();
  assert.deepEqual(repeatedReport.actors[0].items.map(item => item.status), ["unchanged", "unchanged", "unchanged"]);
  assert.equal(repeatedReport.backup.length, 0);
});

test("消耗品同步回滚时清空同步前缺失的使用脚本", async t => {
  resetWorld();
  t.mock.method(console, "error", () => {});
  const resource = {
    name: "测试药品",
    type: "consumable",
    system: { quantity: 1, price: 100, usageScript: "return;" },
    effects: [{ name: "药效", transfer: false }]
  };
  registerPack("consumables", "消耗品", [resource]);
  const actor = { id: "a1", uuid: "Actor.a1", name: "携药角色", type: "character", items: new MockItemCollection() };
  const item = new MockItem({
    name: resource.name,
    type: resource.type,
    system: { quantity: 5, price: 80 }
  }, { parent: actor });
  let scriptBeforeRollback;
  t.mock.method(item, "createEmbeddedDocuments", async () => {
    scriptBeforeRollback = item.system.usageScript;
    return [];
  });
  actor.items.push(item);
  actors.push(actor);

  const report = await runResourceSync();
  assert.equal(scriptBeforeRollback, resource.system.usageScript);
  assert.equal(report.actors[0].items[0].status, "recovered");
  assert.deepEqual(item.system, { quantity: 5, price: 80, usageScript: "" });
  assert.deepEqual(report.backup[0].data.system, { quantity: 5, price: 80 });
});

test("旧合集伪数组 scripts: {'0': ...} 同步后经 _preUpdate 转数组，写后核验与二次同步均正常", async () => {
  resetWorld();
  registerPack("wuxue", "武学", [{
    name: "旧式剑法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "剑气",
        description: "新版描述",
        transfer: false,
        flags: {
          "xjzl-system": {
            slug: "jianqi",
            scripts: {
              "0": { label: "剑气加伤", trigger: "calc", active: true, script: "args.output.damage += 5;" }
            }
          }
        },
        system: { changes: [] }
      }
    ]
  }]);

  const actor = { id: "a1", uuid: "Actor.a1", name: "测试剑客", type: "character", items: new MockItemCollection() };
  const item = new MockItem({
    name: "旧式剑法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "剑气",
        description: "旧版描述",
        transfer: false,
        flags: {
          "xjzl-system": {
            slug: "jianqi",
            scripts: []
          }
        },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });
  actor.items.push(item);
  actors.push(actor);

  const report1 = await runResourceSync();
  assert.equal(report1.actors[0].items[0].status, "updated");
  assert.ok(Array.isArray(item.effects[0].flags["xjzl-system"].scripts));
  assert.equal(item.effects[0].flags["xjzl-system"].scripts.length, 1);
  assert.equal(item.effects[0].flags["xjzl-system"].scripts[0].label, "剑气加伤");

  let secondUpdateCalls = 0;
  const origUpdate = item.effects[0].update.bind(item.effects[0]);
  item.effects[0].update = async (...args) => { secondUpdateCalls += 1; return origUpdate(...args); };

  const report2 = await runResourceSync();
  assert.equal(report2.actors[0].items[0].status, "unchanged");
  assert.equal(secondUpdateCalls, 0);
});

test("带 start 的 AE 与合集自带旧 effectTurnStart 快照时，写后核验与二次同步均不误判", async () => {
  resetWorld();
  const combatant = { id: "c1", roundJoined: 1, turnNumber: 0 };
  const combat = {
    id: "combat1",
    started: true,
    round: 2,
    turn: 0,
    combatants: new Map([[combatant.id, combatant]]),
    turns: [combatant],
    getFlag: () => 3
  };
  game.combats.set(combat.id, combat);

  registerPack("wuxue", "武学", [
    {
      name: "战斗内掌法",
      type: "wuxue",
      system: { moves: [], scripts: [] },
      effects: [
        {
          name: "内伤",
          description: "新版战斗内描述",
          transfer: false,
          start: { combat: combat.id, combatant: combatant.id, round: 2, turn: 0 },
          duration: { value: 3, units: "rounds", expiry: "turnStart" },
          flags: {
            "xjzl-system": {
              slug: "neishang",
              // 模拟合集意外携带旧战斗计数快照
              effectTurnStart: { combatId: "old_combat", combatantId: "old_c", count: 99 }
            }
          },
          system: { changes: [] }
        }
      ]
    },
    {
      name: "战斗外掌法",
      type: "wuxue",
      system: { moves: [], scripts: [] },
      effects: [
        {
          name: "余震",
          description: "新版战斗外描述",
          transfer: false,
          start: { combat: "missing_combat", combatant: "missing_c", round: 2, turn: 0 },
          duration: { value: 2, units: "rounds", expiry: "turnStart" },
          flags: { "xjzl-system": { slug: "yuzhen" } },
          system: { changes: [] }
        }
      ]
    },
    {
      name: "未变start带旧锚点",
      type: "wuxue",
      system: { moves: [], scripts: [] },
      effects: [
        {
          name: "暗劲",
          description: "新版暗劲描述",
          transfer: false,
          start: { combat: combat.id, combatant: combatant.id, round: 1, turn: 0 },
          duration: { value: 3, units: "rounds", expiry: "turnStart" },
          flags: {
            "xjzl-system": {
              slug: "anjin",
              effectTurnStart: { combatId: "old_combat", combatantId: "old_c", count: 88 }
            }
          },
          system: { changes: [] }
        }
      ]
    }
  ]);

  const actor = { id: "a1", uuid: "Actor.a1", name: "测试武者", type: "character", items: new MockItemCollection() };
  // 1. start 变化 + 合集带旧快照 -> _preUpdate 按当前战斗重算为 count: 3，不回滚
  const inCombatItem = new MockItem({
    name: "战斗内掌法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "内伤",
        description: "旧版战斗内描述",
        transfer: false,
        start: { combat: combat.id, combatant: combatant.id, round: 1, turn: 0 },
        duration: { value: 3, units: "rounds", expiry: "turnStart" },
        flags: { "xjzl-system": { slug: "neishang", scripts: [] } },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });
  // 2. start 变化 + 战斗外 -> _preUpdate 写入 effectTurnStart: null，不回滚
  const outCombatItem = new MockItem({
    name: "战斗外掌法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "余震",
        description: "旧版战斗外描述",
        transfer: false,
        start: { combat: "missing_combat", combatant: "missing_c", round: 1, turn: 0 },
        duration: { value: 2, units: "rounds", expiry: "turnStart" },
        flags: { "xjzl-system": { slug: "yuzhen", scripts: [] } },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });
  // 3. start 未变化 + 合集带旧快照 -> 不重复提交 start，保留角色现有 count: 1 锚点，不回滚
  const keepStartItem = new MockItem({
    name: "未变start带旧锚点",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "暗劲",
        description: "旧版暗劲描述",
        transfer: false,
        start: { combat: combat.id, combatant: combatant.id, round: 1, turn: 0 },
        duration: { value: 3, units: "rounds", expiry: "turnStart" },
        flags: {
          "xjzl-system": {
            slug: "anjin",
            effectTurnStart: { combatId: combat.id, combatantId: combatant.id, count: 1 },
            scripts: []
          }
        },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });
  const keepStartPayloads = [];
  const origKeepStartUpdate = keepStartItem.effects[0].update.bind(keepStartItem.effects[0]);
  keepStartItem.effects[0].update = async (changed, opts) => {
    keepStartPayloads.push(changed);
    return origKeepStartUpdate(changed, opts);
  };

  actor.items.push(inCombatItem, outCombatItem, keepStartItem);
  actors.push(actor);

  const report1 = await runResourceSync();
  assert.deepEqual(report1.actors[0].items.map(i => i.status), ["updated", "updated", "updated"]);
  assert.deepEqual(inCombatItem.effects[0].flags["xjzl-system"].effectTurnStart, {
    combatId: combat.id,
    combatantId: combatant.id,
    count: 3
  });
  assert.equal(outCombatItem.effects[0].flags["xjzl-system"].effectTurnStart, null);
  assert.equal("start" in keepStartPayloads[0], false);
  assert.deepEqual(keepStartItem.effects[0].flags["xjzl-system"].effectTurnStart, {
    combatId: combat.id,
    combatantId: combatant.id,
    count: 1
  });

  let secondUpdateCalls = 0;
  for (const eff of [inCombatItem.effects[0], outCombatItem.effects[0], keepStartItem.effects[0]]) {
    const orig = eff.update.bind(eff);
    eff.update = async (...args) => { secondUpdateCalls += 1; return orig(...args); };
  }

  const report2 = await runResourceSync();
  assert.deepEqual(report2.actors[0].items.map(i => i.status), ["unchanged", "unchanged", "unchanged"]);
  assert.equal(secondUpdateCalls, 0);
});

test("无时长 AE（duration.value 为 null 且 units 为 rounds）经核心转为 seconds 后不回滚且二次同步跳过", async () => {
  resetWorld();
  registerPack("wuxue", "武学", [
    {
      name: "无时长更新掌法",
      type: "wuxue",
      system: { moves: [], scripts: [] },
      effects: [
        {
          name: "常驻气息",
          description: "新版常驻描述",
          transfer: false,
          duration: { value: null, units: "rounds", expiry: null },
          flags: { "xjzl-system": { slug: "changzhu" } },
          system: { changes: [] }
        }
      ]
    },
    {
      name: "无时长等价掌法",
      type: "wuxue",
      system: { moves: [], scripts: [] },
      effects: [
        {
          name: "静态气息",
          description: "一致描述",
          transfer: false,
          duration: { value: null, units: "rounds", expiry: null },
          flags: { "xjzl-system": { slug: "jingtai" } },
          system: { changes: [] }
        }
      ]
    }
  ]);

  const actor = { id: "a1", uuid: "Actor.a1", name: "无时长测试角色", type: "character", items: new MockItemCollection() };
  const updateItem = new MockItem({
    name: "无时长更新掌法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "常驻气息",
        description: "旧版常驻描述",
        transfer: false,
        duration: { value: null, units: "rounds", expiry: null },
        flags: { "xjzl-system": { slug: "changzhu", scripts: [] } },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });
  const sameItem = new MockItem({
    name: "无时长等价掌法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "静态气息",
        description: "一致描述",
        transfer: false,
        duration: { value: null, units: "seconds", expiry: null },
        flags: { "xjzl-system": { slug: "jingtai", scripts: [] } },
        system: { changes: [] }
      }
    ]
  }, { parent: actor });

  let sameUpdateCalls = 0;
  const origSameUpdate = sameItem.effects[0].update.bind(sameItem.effects[0]);
  sameItem.effects[0].update = async (...args) => { sameUpdateCalls += 1; return origSameUpdate(...args); };

  actor.items.push(updateItem, sameItem);
  actors.push(actor);

  const report1 = await runResourceSync();
  assert.deepEqual(report1.actors[0].items.map(i => i.status), ["updated", "unchanged"]);
  assert.equal(updateItem.effects[0].description, "新版常驻描述");
  assert.equal(updateItem.effects[0].duration.units, "seconds");
  assert.equal(sameUpdateCalls, 0);

  let secondUpdateCalls = 0;
  const origSecondUpdate = updateItem.effects[0].update.bind(updateItem.effects[0]);
  updateItem.effects[0].update = async (...args) => { secondUpdateCalls += 1; return origSecondUpdate(...args); };

  const report2 = await runResourceSync();
  assert.deepEqual(report2.actors[0].items.map(i => i.status), ["unchanged", "unchanged"]);
  assert.equal(secondUpdateCalls, 0);
});

test("合集新增带 start 和旧 effectTurnStart 快照的 AE 时，剔除旧锚点后由真实 _preCreate 写入当前战斗计数", async () => {
  resetWorld();
  const combatant = { id: "c1", roundJoined: 1, turnNumber: 0 };
  const combat = {
    id: "combat1",
    started: true,
    round: 2,
    turn: 0,
    combatants: new Map([[combatant.id, combatant]]),
    turns: [combatant],
    getFlag: () => 3
  };
  game.combats.set(combat.id, combat);

  registerPack("wuxue", "武学", [{
    name: "新增特效掌法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: [
      {
        name: "新掌劲",
        description: "带战斗锚点的新特效",
        transfer: false,
        start: { combat: combat.id, combatant: combatant.id, round: 1, turn: 0 },
        duration: { value: 3, units: "rounds", expiry: "turnStart" },
        flags: {
          "xjzl-system": {
            slug: "xinzhangjin",
            effectTurnStart: { combatId: combat.id, combatantId: combatant.id, count: 1 }
          }
        },
        system: { changes: [] }
      }
    ]
  }]);

  const actor = { id: "a1", uuid: "Actor.a1", name: "测试侠客", type: "character", items: new MockItemCollection() };
  const item = new MockItem({
    name: "新增特效掌法",
    type: "wuxue",
    system: { moves: [], scripts: [] },
    effects: []
  }, { parent: actor });
  actor.items.push(item);
  actors.push(actor);

  const report1 = await runResourceSync();
  assert.equal(report1.actors[0].items[0].status, "updated");
  assert.equal(item.effects.length, 1);
  assert.deepEqual(item.effects[0].flags["xjzl-system"].effectTurnStart, {
    combatId: combat.id,
    combatantId: combatant.id,
    count: 3
  });

  let secondUpdateCalls = 0;
  let secondCreateCalls = 0;
  const origUpdate = item.effects[0].update.bind(item.effects[0]);
  item.effects[0].update = async (...args) => { secondUpdateCalls += 1; return origUpdate(...args); };
  const origCreate = item.createEmbeddedDocuments.bind(item);
  item.createEmbeddedDocuments = async (...args) => { secondCreateCalls += 1; return origCreate(...args); };

  const report2 = await runResourceSync();
  assert.equal(report2.actors[0].items[0].status, "unchanged");
  assert.equal(secondUpdateCalls, 0);
  assert.equal(secondCreateCalls, 0);
});
