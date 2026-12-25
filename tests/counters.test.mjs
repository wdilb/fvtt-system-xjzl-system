/**
 * 角色计数器第一步专项回归测试。
 * 覆盖：V14 正式数据操作符（ForcedDeletion / ForcedReplacement）、Schema、空角色语义、
 * 全类型往返、首写与配置保留、恢复默认合法性校验、无变化跳过更新、清除再建、
 * 作用域（含同 ID 不同父物品的子 AE）与 castId 跨目标跟踪清理、
 * 安全校验、并发原子增减与列表/对象 mutate、动态 isOwner 权限校验、
 * 公开 forActor 与内部 createScriptCounters 授权分离、多 GM socketlib executeAsUser 路由、
 * 同步脚本写拦截（同步抛错）、来源解析、批量操作、战斗生命周期先重置后脚本
 * （含并发与失败时保留自动回复）、更新取消校验及 injectCastIdArg。
 *
 * 运行：node --experimental-vm-modules tests/counters.test.mjs
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { SourceTextModule, SyntheticModule } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));
let idSeq = 0;

/* -------------------------------------------- */
/*  Foundry V14 数据操作符与全局最小 mock          */
/* -------------------------------------------- */

class MockForcedDeletion {}
class MockForcedReplacement {
  constructor(value) { this.value = value; }
  static create(value) { return new MockForcedReplacement(value); }
}

function isPlain(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/** 模拟 Foundry V14 ObjectField 对嵌套对象带点键的展开改写 */
function expandDottedKeys(value) {
  if (Array.isArray(value)) return value.map(expandDottedKeys);
  if (!isPlain(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const expandedV = expandDottedKeys(v);
    const parts = k.split(".");
    let cur = out;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!isPlain(cur[parts[i]])) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts.at(-1)] = expandedV;
  }
  return out;
}

/** 模拟 Foundry V14 ActorDelta.applyDelta：将 base 与 delta 递归合并（对象合并，基本值覆盖） */
function applyDeltaMerge(base, delta) {
  const out = structuredClone(base ?? {});
  for (const [k, v] of Object.entries(delta ?? {})) {
    if (isPlain(v) && isPlain(out[k])) out[k] = applyDeltaMerge(out[k], v);
    else out[k] = structuredClone(v);
  }
  return out;
}

/** 模拟 Foundry V14 点路径更新：拒绝已废弃的 `-=` / `==` 前缀，展开嵌套对象带点键 */
function applyMockUpdate(target, flatData) {
  for (const [rawPath, rawValue] of Object.entries(flatData)) {
    const parts = rawPath.split(".");
    for (const seg of parts) {
      assert.equal(seg.startsWith("-="), false, `禁止使用已废弃的 -= 键语法: ${rawPath}`);
      assert.equal(seg.startsWith("=="), false, `禁止使用已废弃的 == 键语法: ${rawPath}`);
    }
    let cur = target;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!isPlain(cur[seg])) cur[seg] = {};
      cur = cur[seg];
    }
    const last = parts.at(-1);
    if (rawValue instanceof MockForcedDeletion) {
      delete cur[last];
    } else if (rawValue instanceof MockForcedReplacement) {
      cur[last] = expandDottedKeys(structuredClone(rawValue.value));
    } else if (isPlain(rawValue) && isPlain(cur[last])) {
      mergePlain(cur[last], expandDottedKeys(structuredClone(rawValue)));
    } else {
      cur[last] = isPlain(rawValue) ? expandDottedKeys(structuredClone(rawValue)) : structuredClone(rawValue);
    }
  }
}

function mergePlain(dest, src) {
  for (const [k, v] of Object.entries(src)) {
    if (v instanceof MockForcedDeletion) {
      delete dest[k];
    } else if (v instanceof MockForcedReplacement) {
      dest[k] = structuredClone(v.value);
    } else if (isPlain(v) && isPlain(dest[k])) {
      mergePlain(dest[k], v);
    } else {
      dest[k] = v;
    }
  }
}

class MockDocument { }
class MockItem extends MockDocument {
  constructor({ id, name, img, uuid, parent, effects = [] }) {
    super();
    this.id = id;
    this.name = name;
    this.img = img;
    this.uuid = uuid ?? `${parent?.uuid ?? "World"}.Item.${id}`;
    this.parent = parent ?? null;
    this.documentName = "Item";
    this.effects = effects;
  }
}
class MockActiveEffect extends MockDocument {
  constructor({ id, name, img, uuid, parent }) {
    super();
    this.id = id;
    this.name = name;
    this.img = img;
    this.uuid = uuid ?? `${parent?.uuid ?? "World"}.ActiveEffect.${id}`;
    this.parent = parent ?? null;
    this.documentName = "ActiveEffect";
  }
}

class MockObjectField {
  constructor(options = {}) {
    this.options = options;
  }
  getInitialValue() {
    return typeof this.options.initial === "function" ? this.options.initial() : this.options.initial;
  }
}

const actorRegistry = new Map();
let socketHandler = null;
const notices = [];

globalThis.foundry = {
  data: {
    fields: { ObjectField: MockObjectField },
    operators: {
      ForcedDeletion: MockForcedDeletion,
      ForcedReplacement: MockForcedReplacement
    }
  },
  abstract: { Document: MockDocument },
  utils: {
    randomID: () => `rid${++idSeq}`,
    deepClone: structuredClone,
    getProperty: (obj, path) => path.split(".").reduce((acc, k) => acc?.[k], obj)
  }
};
globalThis.Item = MockItem;
globalThis.ActiveEffect = MockActiveEffect;
globalThis.fromUuid = async uuid => actorRegistry.get(uuid) ?? null;

const users = new Map();
globalThis.game = {
  user: null,
  users: {
    activeGM: null,
    get: id => users.get(id) ?? null
  },
  combats: new Map(),
  i18n: { format: (k, d) => `${k}:${JSON.stringify(d)}` }
};
globalThis.ui = {
  notifications: {
    error: msg => notices.push({ level: "error", msg }),
    warn: msg => notices.push({ level: "warn", msg }),
    info: msg => notices.push({ level: "info", msg })
  }
};

/** 模拟本机真实 socketlib 行为：executeAsGM 在 GM 客户端本地直跑；executeAsUser 发往指定用户 */
const socketMock = {
  async executeAsGM(name, ...args) {
    assert.equal(name, "counterOperation");
    assert.ok(socketHandler, "socketHandler 未注册");
    const sender = game.user;
    if (sender?.isGM) {
      return socketHandler.call({ socketdata: { userId: sender.id } }, ...args);
    }
    const targetGM = game.users.activeGM;
    const prevUser = game.user;
    game.user = targetGM;
    game.users.activeGM = { ...targetGM, isSelf: true };
    try {
      return await socketHandler.call({ socketdata: { userId: sender.id } }, ...args);
    } finally {
      game.user = prevUser;
      game.users.activeGM = targetGM;
    }
  },
  async executeAsUser(name, userId, ...args) {
    assert.equal(name, "counterOperation");
    assert.ok(socketHandler, "socketHandler 未注册");
    const targetUser = users.get(userId);
    assert.ok(targetUser, `targetUser 不存在: ${userId}`);
    const sender = game.user;
    const prevUser = game.user;
    const prevActiveGM = game.users.activeGM;
    game.user = targetUser;
    game.users.activeGM = prevActiveGM?.id === targetUser.id ? { ...targetUser, isSelf: true } : prevActiveGM;
    try {
      return await socketHandler.call({ socketdata: { userId: sender.id } }, ...args);
    } finally {
      game.user = prevUser;
      game.users.activeGM = prevActiveGM;
    }
  }
};

/** 克隆 update 载荷用于记录（保留操作符类型信息） */
function snapshotUpdatePayload(data) {
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v instanceof MockForcedDeletion) out[k] = { __op: "ForcedDeletion" };
    else if (v instanceof MockForcedReplacement) out[k] = { __op: "ForcedReplacement", value: structuredClone(v.value) };
    else out[k] = structuredClone(v);
  }
  return out;
}

/** 创建模拟 Foundry V14 行为的 Actor（isOwner 始终动态计算 game.user 权限） */
function createActor({ uuid, name, type = "character", owners = new Set(), updateDelayMs = 0, items = null, effects = null }) {
  const actor = {
    documentName: "Actor",
    uuid,
    name,
    type,
    system: { counters: {} },
    updateCalls: [],
    regenCalls: [],
    ...(items !== null ? { items } : {}),
    ...(effects !== null ? { effects } : {}),
    get isOwner() {
      return this.testUserPermission(game.user, "OWNER");
    },
    testUserPermission(user, level) {
      if (!user || level !== "OWNER") return false;
      return Boolean(user.isGM) || owners.has(user.id);
    },
    async update(data) {
      this.updateCalls.push(snapshotUpdatePayload(data));
      if (updateDelayMs > 0) await new Promise(r => setTimeout(r, updateDelayMs));
      applyMockUpdate(this, data);
      return this;
    },
    async processRegen(timing) {
      this.regenCalls.push(timing);
    },
    async runScripts() {}
  };
  actorRegistry.set(uuid, actor);
  return actor;
}

function createCollection(entries = []) {
  const map = new Map(entries.map(e => [e.id, e]));
  return {
    get: id => map.get(id),
    has: id => map.has(id),
    set: (id, v) => map.set(id, v),
    delete: id => map.delete(id),
    [Symbol.iterator]: () => map.values()
  };
}

/* -------------------------------------------- */
/*  模块加载器（注入 socket mock）                 */
/* -------------------------------------------- */

const moduleCache = new Map();
async function loadModule(relPath) {
  const absPath = resolve(root, relPath);
  if (moduleCache.has(absPath)) return moduleCache.get(absPath);

  if (absPath === resolve(root, "module/socket-client.mjs")) {
    const mod = new SyntheticModule(["xjzlSocket"], function () {
      this.setExport("xjzlSocket", socketMock);
    }, { identifier: absPath });
    await mod.link(() => { throw new Error("unexpected import from socket mock"); });
    await mod.evaluate();
    moduleCache.set(absPath, mod);
    return mod;
  }

  const code = readFileSync(absPath, "utf8");
  const mod = new SourceTextModule(code, { identifier: absPath });
  moduleCache.set(absPath, mod);
  await mod.link(async specifier => {
    const nextPath = resolve(dirname(absPath), specifier);
    const nextRel = nextPath.slice(root.length).replaceAll("\\", "/");
    return loadModule(nextRel);
  });
  await mod.evaluate();
  return mod;
}

const schemaMod = await loadModule("module/data/actor/counters-schema.mjs");
const managerMod = await loadModule("module/managers/counter-manager.mjs");
const syncGuardMod = await loadModule("module/utils/sync-script-guard.mjs");
const lifecycleMod = await loadModule("module/utils/combat-lifecycle.mjs");
const utilsMod = await loadModule("module/utils/utils.mjs");
const counterUtilsMod = await loadModule("module/utils/counter-utils.mjs");

const { makeCountersField } = schemaMod.namespace;
const { CounterManager, createScriptCounters, _socketCounterOperation } = managerMod.namespace;
const { enterSyncScriptContext, XJZLSyncScriptWriteError } = syncGuardMod.namespace;
const { clearCombatStartResetState, getCombatResetEpoch, isCombatEventLive, runCombatLifecycleScripts, runCombatEndCounterResets } = lifecycleMod.namespace;
const { injectCastIdArg } = utilsMod.namespace;
const { resolveCounterSource, getEffectScopeKey, COUNTER_DELETED_TOMBSTONE } = counterUtilsMod.namespace;

socketHandler = _socketCounterOperation;

function setLocalGM(gmId = "gm1") {
  const gm = { id: gmId, isGM: true, isSelf: true };
  users.set(gmId, gm);
  game.user = gm;
  game.users.activeGM = gm;
}

function setPlayerClient(userId = "player1", { withActiveGM = true, activeGMId = "gm1" } = {}) {
  const player = { id: userId, isGM: false, isSelf: true };
  const gm = { id: activeGMId, isGM: true, isSelf: false };
  users.set(userId, player);
  users.set(activeGMId, gm);
  game.user = player;
  game.users.activeGM = withActiveGM ? gm : null;
}

function setSecondaryGMClient(gmId = "gm2", activeGMId = "gm1") {
  const gm1 = { id: activeGMId, isGM: true, isSelf: false };
  const gm2 = { id: gmId, isGM: true, isSelf: true };
  users.set(activeGMId, gm1);
  users.set(gmId, gm2);
  game.user = gm2;
  game.users.activeGM = gm1;
}

/* -------------------------------------------- */
/*  测试用例                                     */
/* -------------------------------------------- */

test("共享 Schema：默认空集合彼此独立", () => {
  const field = makeCountersField();
  const a = field.getInitialValue();
  const b = field.getInitialValue();
  assert.deepEqual(a, {});
  assert.deepEqual(b, {});
  assert.notEqual(a, b);
  a.test = 1;
  assert.equal(b.test, undefined);
});

test("空角色只读语义与零值/布尔/空串/null 区分", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.empty", name: "空角色" });

  assert.equal(CounterManager.get(actor, "missing"), undefined);
  assert.equal(CounterManager.has(actor, "missing"), false);
  assert.deepEqual(CounterManager.list(actor), []);
  assert.equal(actor.updateCalls.length, 0);

  await CounterManager.set(actor, "zero", 0, { name: "零" });
  await CounterManager.set(actor, "off", false, { name: "关" });
  await CounterManager.set(actor, "blank", "", { name: "空串" });
  await CounterManager.set(actor, "unselected", null, { name: "选项", choices: { feng: "锋针", da: "大针" } });

  assert.equal(CounterManager.has(actor, "zero"), true);
  assert.equal(CounterManager.get(actor, "zero"), 0);
  assert.equal(CounterManager.has(actor, "off"), true);
  assert.equal(CounterManager.get(actor, "off"), false);
  assert.equal(CounterManager.has(actor, "blank"), true);
  assert.equal(CounterManager.get(actor, "blank"), "");
  assert.equal(CounterManager.has(actor, "unselected"), true);
  assert.equal(CounterManager.get(actor, "unselected"), null);
});

test("V14 兼容：JSON 字符串存储保留带点对象键与带点选项键，更新无 -= / == 旧语法", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.types", name: "类型测试" });

  assert.equal(await CounterManager.set(actor, "freeNum", -3.5, { name: "自由数值" }), -3.5);
  assert.equal(await CounterManager.add(actor, "freeNum", 100.25), 96.75);
  assert.equal(typeof actor.system.counters.a_freeNum, "string", "存储值应为原子 JSON 字符串");

  await CounterManager.set(actor, "weather", "rain.heavy", {
    name: "天气", choices: { "sun.clear": "晴", "rain.heavy": "暴雨" }
  });
  assert.equal(CounterManager.get(actor, "weather"), "rain.heavy");
  assert.deepEqual(CounterManager.getRecord(actor, "weather").choices, { "sun.clear": "晴", "rain.heavy": "暴雨" });
  await assert.rejects(() => CounterManager.set(actor, "weather", "snow"), RangeError);

  const arrInput = ["阳", "阴", "阳"];
  await CounterManager.set(actor, "qiyao", arrInput, { name: "七爻", itemType: "string" });
  arrInput.push("污染");
  assert.deepEqual(CounterManager.get(actor, "qiyao"), ["阳", "阴", "阳"]);

  // 对象含带点键（如 first.key / Token UUID）经 V14 ObjectField 展开模拟后仍原样往返
  await CounterManager.set(actor, "yuyang", { "first.key": 1, "Scene.a.Token.1": 2, oldKey: 5 }, { name: "玉阳命中" });
  assert.deepEqual(CounterManager.get(actor, "yuyang"), { "first.key": 1, "Scene.a.Token.1": 2, oldKey: 5 });
  await CounterManager.set(actor, "yuyang", { "Scene.a.Token.2": 1 });
  assert.deepEqual(CounterManager.get(actor, "yuyang"), { "Scene.a.Token.2": 1 });
  assert.equal(Object.hasOwn(CounterManager.get(actor, "yuyang"), "first.key"), false);
  assert.equal(Object.hasOwn(CounterManager.get(actor, "yuyang"), "oldKey"), false);

  await CounterManager.remove(actor, "yuyang");
  assert.equal(actor.updateCalls.at(-1)["system.counters.a_yuyang"].__op, "ForcedDeletion");
});

test("V14 ActorDelta：非链接 Token 覆盖对象不合回旧键，删除继承记录写墓碑且自有临时记录不留墓碑", async () => {
  setLocalGM();
  const baseActor = createActor({ uuid: "Actor.baseNpc", name: "基础斧兵" });
  await CounterManager.set(baseActor, "inheritedObj", { "first.key": 1, keep: 2 }, { name: "继承对象" });
  await CounterManager.set(baseActor, "inheritedNum", 3, { name: "继承数值" });

  // 模拟 Foundry V14 非链接 Token Actor（baseActor + delta -> ActorDelta.applyDelta 合并视图）
  const delta = { system: { counters: {} } };
  const tokenActor = {
    documentName: "Actor",
    uuid: "Scene.s1.Token.tok1.Actor.baseNpc",
    name: "合成斧兵",
    type: "npc",
    isToken: true,
    token: { actorLink: false, actorId: "baseNpc", baseActor },
    system: { counters: applyDeltaMerge(baseActor.system.counters, delta.system.counters) },
    updateCalls: [],
    get isOwner() { return this.testUserPermission(game.user, "OWNER"); },
    testUserPermission(user, level) { return Boolean(user?.isGM) && level === "OWNER"; },
    async update(data) {
      this.updateCalls.push(snapshotUpdatePayload(data));
      applyMockUpdate(delta, data);
      // 模拟重载：重新通过 ActorDelta.applyDelta 合并基础 Actor 与 delta
      this.system.counters = applyDeltaMerge(baseActor.system.counters, delta.system.counters);
      return this;
    }
  };
  actorRegistry.set(tokenActor.uuid, tokenActor);

  // 1. 替换继承记录的对象值：重载后不得再把 baseActor 的 first.key / keep 合回
  await CounterManager.set(tokenActor, "inheritedObj", { "new.key": 9 });
  assert.deepEqual(CounterManager.get(tokenActor, "inheritedObj"), { "new.key": 9 });
  assert.deepEqual(CounterManager.get(baseActor, "inheritedObj"), { "first.key": 1, keep: 2 });

  // 2. 删除继承记录：delta 写墓碑，重载后不得复活；baseActor 不受影响
  assert.equal(await CounterManager.remove(tokenActor, "inheritedNum"), true);
  assert.equal(delta.system.counters.a_inheritedNum, COUNTER_DELETED_TOMBSTONE);
  assert.equal(CounterManager.has(tokenActor, "inheritedNum"), false);
  assert.equal(CounterManager.get(baseActor, "inheritedNum"), 3);

  // 3. 删除后再建：覆盖墓碑恢复有效
  await CounterManager.set(tokenActor, "inheritedNum", 8, { name: "继承数值" });
  assert.equal(CounterManager.get(tokenActor, "inheritedNum"), 8);

  // 4. 删除 Token 自有临时记录（不在 baseActor 上）：走 ForcedDeletion，delta 不留墓碑
  await CounterManager.set(tokenActor, "tmpCast", true, { name: "临时", castId: "tokCast1" });
  const tmpId = CounterManager.getRecord(tokenActor, "tmpCast", { castId: "tokCast1" }).id;
  await CounterManager.remove(tokenActor, "tmpCast", { castId: "tokCast1" });
  assert.equal(Object.hasOwn(delta.system.counters, tmpId), false);
});

test("P2-2(R2)：无变化操作跳过 actor.update，混世斧满层仍返回 {before:3, after:3}", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.noop", name: "无变化角色" });

  await CounterManager.set(actor, "axe", 3, { name: "蓄劲", min: 0, max: 3 });
  await CounterManager.set(actor, "flag", false, { name: "开关" });
  await CounterManager.set(actor, "atInit", 0, { name: "初始", initial: 0 });
  const before = actor.updateCalls.length;

  assert.deepEqual(await CounterManager.addDetailed(actor, "axe", 1), { before: 3, after: 3 });
  assert.equal(await CounterManager.add(actor, "axe", 1), 3);
  assert.equal(await CounterManager.set(actor, "flag", false), false);
  assert.equal(await CounterManager.reset(actor, "atInit"), 0);
  await CounterManager.configure(actor, "axe", { name: "蓄劲", max: 3 });
  assert.equal(actor.updateCalls.length, before, "无变化操作不应触发额外数据库更新");
});

test("首写保存定义、后续写入保留玩家配置、恢复默认合法性校验与清除再建", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.cfg", name: "配置测试" });

  await CounterManager.set(actor, "swordQi", 1, {
    name: "剑气", min: 0, max: 5, reset: "combatEnd", display: "panel"
  });

  const configured = await CounterManager.configure(actor, "swordQi", {
    name: "凌霄剑气", max: 8, reset: "turnStart", display: "pinned", description: "手改上限"
  });
  assert.equal(configured.name, "凌霄剑气");
  assert.equal(configured.max, 8);
  assert.equal(configured.defaults.name, "剑气");
  assert.equal(configured.defaults.max, 5);
  assert.equal(configured.defaults.description, null);

  assert.equal(await CounterManager.add(actor, "swordQi", 6, {
    name: "剑气", min: 0, max: 5, reset: "combatEnd", display: "panel"
  }), 7);
  const rec = CounterManager.getRecord(actor, "swordQi");
  assert.equal(rec.name, "凌霄剑气");
  assert.equal(rec.max, 8);
  assert.equal(rec.reset, "turnStart");
  assert.equal(rec.display, "pinned");

  await assert.rejects(() => CounterManager.configure(actor, "swordQi", { type: "string" }), TypeError);
  await assert.rejects(() => CounterManager.configure(actor, "swordQi", { key: "other" }), TypeError);

  const restored = await CounterManager.restoreDefaults(actor, "swordQi");
  assert.equal(restored.name, "剑气");
  assert.equal(restored.max, 5);
  assert.equal(restored.value, 5);
  assert.equal(restored.description, undefined);
  assert.equal(restored.defaults, undefined);

  await CounterManager.set(actor, "optTest", "a", { name: "选项", choices: { a: "甲" } });
  await CounterManager.configure(actor, "optTest", { choices: { a: "甲", b: "乙" } });
  await CounterManager.set(actor, "optTest", "b");
  await assert.rejects(() => CounterManager.restoreDefaults(actor, "optTest"), RangeError);
  assert.equal(CounterManager.get(actor, "optTest"), "b");

  await CounterManager.set(actor, "optTest", "a");
  const restoredOpt = await CounterManager.restoreDefaults(actor, "optTest");
  assert.deepEqual(restoredOpt.choices, { a: "甲" });

  await CounterManager.set(actor, "arrTest", ["x"], { name: "字符串列表", itemType: "string" });
  await CounterManager.configure(actor, "arrTest", { itemType: null });
  await CounterManager.set(actor, "arrTest", [123]);
  await assert.rejects(() => CounterManager.restoreDefaults(actor, "arrTest"), TypeError);
  assert.deepEqual(CounterManager.get(actor, "arrTest"), [123]);

  await CounterManager.set(actor, "needle", "feng", { name: "针具", choices: { feng: "锋针", da: "大针" } });
  await CounterManager.configure(actor, "needle", { initial: "da" });
  assert.equal((await CounterManager.restoreDefaults(actor, "needle")).initial, null);

  assert.equal(await CounterManager.reset(actor, "neverCreated"), undefined);
  assert.equal(await CounterManager.remove(actor, "swordQi"), true);
  assert.equal(await CounterManager.remove(actor, "swordQi"), false);
  await CounterManager.set(actor, "swordQi", 2, { name: "剑气", min: 0, max: 5 });
  assert.equal(CounterManager.getRecord(actor, "swordQi").name, "剑气");
});

test("不同父物品下相同 ID 的子 AE 完全隔离、删除不误伤且拒绝已删除实例重建", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.aeIso", name: "AE隔离", items: createCollection(), effects: createCollection() });

  const item1 = new MockItem({ id: "item1", name: "物品甲", img: "a.png", parent: actor });
  const item2 = new MockItem({ id: "item2", name: "物品乙", img: "b.png", parent: actor });
  const ae1 = new MockActiveEffect({ id: "sameEffectId", name: "子效果甲", img: "ae1.png", parent: item1 });
  const ae2 = new MockActiveEffect({ id: "sameEffectId", name: "子效果乙", img: "ae2.png", parent: item2 });
  item1.effects = [ae1];
  item2.effects = [ae2];
  actor.items.set(item1.id, item1);
  actor.items.set(item2.id, item2);

  const c1 = CounterManager.forActor(actor, { source: ae1 });
  const c2 = CounterManager.forActor(actor, { source: ae2 });
  await c1.set("storedDmg", 10, { name: "蓄伤", scope: "effect" });
  await c2.set("storedDmg", 99, { name: "蓄伤", scope: "effect" });
  assert.equal(c1.get("storedDmg", { scope: "effect" }), 10);
  assert.equal(c2.get("storedDmg", { scope: "effect" }), 99);

  actor.items.delete(item1.id);
  assert.equal(await CounterManager.removeByScope(actor, "effect", [getEffectScopeKey(ae1)]), 1);
  assert.equal(c1.has("storedDmg", { scope: "effect" }), false);
  assert.equal(c2.get("storedDmg", { scope: "effect" }), 99);

  await assert.rejects(() => c1.set("storedDmg", 50, { name: "蓄伤", scope: "effect" }), /已不存在/);
  await assert.rejects(
    () => CounterManager.forActor(actor, { source: item1 }).set("cnt", 1, { name: "计数", scope: "item" }),
    /已不存在/
  );
});

test("P1-2(R2/R3)：跨目标 castId 清理支持部分失败隔离、保留失败跟踪供重试且不影响其他出招", async () => {
  setLocalGM();
  notices.length = 0;
  const attacker = createActor({ uuid: "Actor.att", name: "攻方" });
  const targetA = createActor({ uuid: "Actor.tgtA", name: "守方甲" });
  const targetB = createActor({ uuid: "Actor.tgtB", name: "守方乙" });
  const sc = createScriptCounters(attacker, { castId: "castAbort" });

  await sc.set("perm", 5, { name: "长期" });
  await sc.set("tmpSelf", "feng", { name: "己方临时", castId: "castAbort" });
  await sc.set("tmpA", true, { target: targetA, name: "甲临时", castId: "castAbort" });
  await sc.set("tmpB", true, { target: targetB, name: "乙临时", castId: "castAbort" });
  await sc.set("otherCast", "da", { target: targetB, name: "另一次出招", castId: "castLive" });

  // 中间目标 targetA 临时更新失败，不得阻断 attacker 与 targetB 清理
  const origUpdateA = targetA.update.bind(targetA);
  targetA.update = async () => { throw new Error("transient failure"); };
  const removedFirst = await CounterManager.removeByCastId(attacker, "castAbort", { includeTrackedTargets: true });
  assert.equal(removedFirst, 2);
  assert.equal(CounterManager.get(attacker, "perm"), 5);
  assert.equal(CounterManager.has(attacker, "tmpSelf", { castId: "castAbort" }), false);
  assert.equal(CounterManager.has(targetB, "tmpB", { castId: "castAbort" }), false);
  assert.equal(CounterManager.get(targetB, "otherCast", { castId: "castLive" }), "da");
  assert.equal(CounterManager.has(targetA, "tmpA", { castId: "castAbort" }), true, "失败目标暂保留原值");
  assert.equal(notices.some(n => n.level === "warn" && n.msg.includes("castAbort")), true);

  // 恢复 targetA 后重试，应能补清保留跟踪的失败目标
  targetA.update = origUpdateA;
  const removedRetry = await CounterManager.removeByCastId(attacker, "castAbort", { includeTrackedTargets: true });
  assert.equal(removedRetry, 1);
  assert.equal(CounterManager.has(targetA, "tmpA", { castId: "castAbort" }), false);
});

test("P1-1(R2)：公开 forActor 不授予跨目标能力；脚本通道严禁篡改他人自定义与物品专属记录", async () => {
  const playerActor = createActor({ uuid: "Actor.p1", name: "侠客", owners: new Set(["player1"]) });
  const enemyActor = createActor({ uuid: "Actor.enemy", name: "敌手", owners: new Set() });
  const otherActor = createActor({ uuid: "Actor.other", name: "他人", owners: new Set(["player2"]) });
  const enemyItem = new MockItem({ id: "ei1", name: "敌方内功", img: "ei.png", parent: enemyActor });
  const containerActor = createActor({ uuid: "Actor.box", name: "宝箱", type: "container", owners: new Set(["player1"]) });

  setLocalGM("gm1");
  const otherCustom = await CounterManager.createCustom(otherActor, { name: "私房钱", value: 100 });
  await CounterManager.forActor(enemyActor, { source: enemyItem }).set("privateItemCnt", 7, { name: "敌方物品计数", scope: "item" });

  setPlayerClient("player1", { withActiveGM: true, activeGMId: "gm1" });
  assert.throws(() => CounterManager.set(containerActor, "x", 1), /不支持角色计数器/);

  // 公开 CounterManager.forActor 即使伪传 allowCrossTarget: true 也不能获得跨目标权限
  const publicFacade = CounterManager.forActor(playerActor, { allowCrossTarget: true });
  await assert.rejects(() => publicFacade.set("illegal", 1, { target: enemyActor }), /没有权限/);

  // 内部 createScriptCounters 可进行合法的 actor 作用域跨目标自动化写入（如玄冥额外上限）
  const scriptCounters = createScriptCounters(playerActor);
  await scriptCounters.set("wuxue_xuanming_extra_cap", 20, { target: enemyActor, name: "玄冥额外上限" });
  assert.equal(CounterManager.get(enemyActor, "wuxue_xuanming_extra_cap"), 20);

  // 即使走内部脚本通道，仍禁止修改他人 item 作用域、custom 记录、configure 与 createCustom
  await assert.rejects(
    () => scriptCounters.set("privateItemCnt", 0, { target: enemyActor, scope: "item", item: enemyItem }),
    /没有权限/
  );
  await assert.rejects(
    () => scriptCounters.configure("wuxue_xuanming_extra_cap", { name: "篡改" }, { target: enemyActor }),
    /没有权限/
  );
  await assert.rejects(
    () => scriptCounters.createCustom({ name: "偷建" }, { target: enemyActor }),
    /没有权限/
  );

  // 直连 GM socket 模拟恶意篡改他人 custom 记录
  const customTamper = await socketMock.executeAsUser("counterOperation", "gm1", otherActor.uuid, {
    op: "set", id: otherCustom.id, value: 0, allowCrossTarget: true, originActorUuid: playerActor.uuid
  });
  assert.equal(customTamper.ok, false);
  assert.equal(customTamper.error.code, "PERMISSION_DENIED");
  assert.equal(CounterManager.get(otherActor, null, { id: otherCustom.id }), 100);

  // 权威端重算存储 ID：客户端提交的 id 与逻辑身份不一致必须被拒绝
  const mismatchId = await socketMock.executeAsUser("counterOperation", "gm1", enemyActor.uuid, {
    op: "set", id: "a_wrongKey", key: "realKey", scope: "actor", value: 1, def: {},
    allowCrossTarget: true, originActorUuid: playerActor.uuid
  });
  assert.equal(mismatchId.ok, false);
  assert.equal(mismatchId.error.code, "INVALID_ID");

  // 无在线 GM 时：非拥有者明确报错，拥有者可本地执行
  setPlayerClient("player1", { withActiveGM: false });
  await assert.rejects(() => CounterManager.set(enemyActor, "x", 1), /没有在线的 GM/);
  assert.equal(await CounterManager.set(playerActor, "self", 9, { name: "自有" }), 9);
});

test("多 GM 环境下非活动 GM 通过 executeAsUser 委托活动 GM 且并发不丢增量", async () => {
  const actor = createActor({ uuid: "Actor.multiGM", name: "共享木人", owners: new Set(["player1"]), updateDelayMs: 5 });
  const tasks = [];

  setLocalGM("gm1");
  tasks.push(CounterManager.add(actor, "hits", 1, { name: "命中数" }));
  setSecondaryGMClient("gm2", "gm1");
  tasks.push(CounterManager.add(actor, "hits", 1, { name: "命中数" }));
  setPlayerClient("player1", { withActiveGM: true, activeGMId: "gm1" });
  tasks.push(CounterManager.add(actor, "hits", 1, { name: "命中数" }));

  await Promise.all(tasks);
  setLocalGM("gm1");
  assert.equal(CounterManager.get(actor, "hits"), 3);
});

test("并发原子 addDetailed（混世斧 2→3 仅触发一次）、mutate 与非链接 Token 独立队列", async () => {
  setLocalGM();
  const token1 = createActor({ uuid: "Scene.s1.Token.t1.Actor.npc", name: "斧兵甲", updateDelayMs: 5 });
  const token2 = createActor({ uuid: "Scene.s1.Token.t2.Actor.npc", name: "斧兵乙", updateDelayMs: 5 });

  const results = await Promise.all(
    Array.from({ length: 5 }, () => CounterManager.addDetailed(token1, "weapon_hunshifu_count", 1, {
      name: "连击蓄劲", min: 0, max: 3, reset: "turnStart"
    }))
  );
  assert.equal(results.filter(r => r.before === 2 && r.after === 3).length, 1);
  assert.equal(CounterManager.get(token1, "weapon_hunshifu_count"), 3);
  assert.equal(CounterManager.has(token2, "weapon_hunshifu_count"), false);

  await Promise.all([
    CounterManager.mutate(token1, "moves", { op: "appendUnique", item: "轮转定魂" }, { name: "已用招式" }),
    CounterManager.mutate(token1, "moves", { op: "appendUnique", item: "轮转定魂" }, { name: "已用招式" }),
    CounterManager.mutate(token1, "moves", { op: "appendUnique", item: "楚江剥皮" }, { name: "已用招式" })
  ]);
  assert.deepEqual(CounterManager.get(token1, "moves"), ["轮转定魂", "楚江剥皮"]);
  assert.equal((await CounterManager.mutate(token1, "moves", { op: "pop" })).removed, "楚江剥皮");
  assert.deepEqual(CounterManager.get(token1, "moves"), ["轮转定魂"]);

  await Promise.all([
    CounterManager.mutate(token1, "hits", { op: "addProp", prop: "Actor.t1", delta: 1 }, { name: "玉阳计数" }),
    CounterManager.mutate(token1, "hits", { op: "addProp", prop: "Actor.t1", delta: 2 }, { name: "玉阳计数" })
  ]);
  assert.deepEqual(CounterManager.get(token1, "hits"), { "Actor.t1": 3 });
  assert.equal((await CounterManager.mutate(token1, "hits", { op: "deleteProp", prop: "Actor.t1" })).removed, 3);
  assert.deepEqual(CounterManager.get(token1, "hits"), {});
});

test("已删除角色不回退旧引用；actor.update 返回 null 时报 UPDATE_ABORTED", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.abort", name: "取消更新角色" });
  actor.update = async () => null;
  await assert.rejects(() => CounterManager.set(actor, "k", 1, { name: "K" }), err => err.code === "UPDATE_ABORTED");

  const deleted = createActor({ uuid: "Actor.gone", name: "已删角色" });
  actorRegistry.delete("Actor.gone");
  await assert.rejects(() => CounterManager.set(deleted, "k", 1, { name: "K" }), /不存在/);
});

test("首写与 resetByTiming 并发时，重置进入权威队列而不因旧快照短路跳过", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.raceReset", name: "并发重置", updateDelayMs: 10 });
  const pWrite = CounterManager.set(actor, "turnVal", 4, { name: "回合值", initial: 0, reset: "turnStart" });
  const pReset = CounterManager.resetByTiming(actor, "turnStart");
  await Promise.all([pWrite, pReset]);
  assert.equal(CounterManager.get(actor, "turnVal"), 0);
});

test("安全校验与同步脚本写入防护", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.sec", name: "安全测试" });

  assert.throws(() => CounterManager.set(actor, "__proto__", 1), TypeError);
  assert.throws(() => CounterManager.set(actor, "-=evil", 1), TypeError);
  assert.throws(() => CounterManager.set(actor, "badObj", { constructor: 1 }), TypeError);
  assert.throws(() => CounterManager.set(actor, "fn", () => {}), TypeError);
  assert.throws(() => CounterManager.set(actor, "nan", Number.NaN), TypeError);
  await assert.rejects(() => CounterManager.set(actor, "badBounds", 1, { min: 5, max: 2 }), RangeError);
  const circular = {};
  circular.self = circular;
  assert.throws(() => CounterManager.set(actor, "cyc", circular), TypeError);

  await CounterManager.set(actor, "count", 2, { name: "计数" });
  const c = CounterManager.forActor(actor);
  const exit = enterSyncScriptContext({ actorName: "安全测试", trigger: "passive", label: "测试被动" });
  try {
    assert.equal(c.get("count"), 2);
    assert.throws(() => c.set("count", 3), XJZLSyncScriptWriteError);
    assert.throws(() => c.add("count", 1), XJZLSyncScriptWriteError);
    assert.throws(() => c.addDetailed("count", 1), XJZLSyncScriptWriteError);
    assert.throws(() => c.toggle("flag"), XJZLSyncScriptWriteError);
    assert.throws(() => c.mutate("arr", { op: "append", item: 1 }), XJZLSyncScriptWriteError);
    assert.throws(() => c.configure("count", { name: "新名" }), XJZLSyncScriptWriteError);
    assert.throws(() => c.restoreDefaults("count"), XJZLSyncScriptWriteError);
    assert.throws(() => c.reset("count"), XJZLSyncScriptWriteError);
    assert.throws(() => c.remove("count"), XJZLSyncScriptWriteError);
    assert.throws(() => c.createCustom({ name: "自定义" }), XJZLSyncScriptWriteError);
    assert.throws(() => c.batch([]), XJZLSyncScriptWriteError);
    assert.throws(() => CounterManager.removeByScope(actor, "item", "i1"), XJZLSyncScriptWriteError);
    assert.throws(() => CounterManager.removeByCastId(actor, "c1"), XJZLSyncScriptWriteError);
    assert.throws(() => CounterManager.resetByTiming(actor, "turnStart"), XJZLSyncScriptWriteError);
  } finally {
    exit();
  }
});

test("来源快照解析与 batch 合并提交", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.batch", name: "批量角色" });
  const wuxue = new MockItem({ id: "w1", name: "太极剑法", img: "wuxue.png", parent: actor });
  const weapon = new MockItem({ id: "wp1", name: "混世斧", img: "axe.png", parent: actor });
  const effect = new MockActiveEffect({ id: "ae1", name: "魔临", img: "molin.png", parent: actor });

  assert.equal(resolveCounterSource(wuxue, { id: "m1", name: "揽雀尾", img: "" }).img, "wuxue.png");
  assert.equal(resolveCounterSource(weapon, null).name, "混世斧");
  assert.equal(resolveCounterSource(effect, null).kind, "effect");
  assert.equal(resolveCounterSource(wuxue, { id: "m1", name: "轮转定魂" }, "阎王庙").name, "阎王庙");
  assert.equal(resolveCounterSource(null, null), undefined);

  await CounterManager.set(actor, "k1", 5, { name: "K1", initial: 0 });
  await CounterManager.set(actor, "k2", 9, { name: "K2", initial: 0 });
  await CounterManager.set(actor, "kSame", 0, { name: "已在初值", initial: 0 });
  const id1 = CounterManager.getRecord(actor, "k1").id;
  const id2 = CounterManager.getRecord(actor, "k2").id;
  const idSame = CounterManager.getRecord(actor, "kSame").id;
  const beforeCalls = actor.updateCalls.length;
  const res = await CounterManager.batch(actor, [
    { id: id1, action: "reset" },
    { id: id1, action: "remove" },
    { id: id2, action: "remove" },
    { id: idSame, action: "reset" },
    { id: "c_not_exist", action: "reset" }
  ]);
  assert.equal(actor.updateCalls.length - beforeCalls, 1);
  assert.equal(res.succeeded.length, 3);
  assert.equal(res.succeeded.find(entry => entry.id === idSame)?.unchanged, true);
  assert.equal(res.failed.length, 2);

  // 全部操作均无变化时跳过 actor.update
  const beforeNoop = actor.updateCalls.length;
  const noopRes = await CounterManager.batch(actor, [{ id: idSame, action: "reset" }]);
  assert.equal(actor.updateCalls.length, beforeNoop);
  assert.equal(noopRes.succeeded[0].unchanged, true);
});

test("P2-1(R2)：重置失败时仍保留 processRegen 自动回复，跳过该角色脚本并通知 GM", async () => {
  setLocalGM();
  notices.length = 0;
  const actorOk = createActor({ uuid: "Actor.lifeOk", name: "正常角色" });
  const actorFail = createActor({ uuid: "Actor.lifeFail", name: "失败角色" });
  const order = [];
  await CounterManager.set(actorOk, "turnVal", 2, { name: "回合计数", initial: 0, reset: "turnStart" });
  await CounterManager.set(actorFail, "turnVal", 2, { name: "回合计数", initial: 0, reset: "turnStart" });

  actorFail.update = async () => { throw new Error("db error"); };
  actorOk.runScripts = async trigger => { order.push(`ok:${trigger}:${CounterManager.get(actorOk, "turnVal")}`); };
  actorFail.runScripts = async trigger => { order.push(`fail:${trigger}`); };

  const combat = { id: "combat2", round: 1, combatants: new Map() };
  const c1 = { id: "cb1", actor: actorOk, token: { uuid: "Token.1" } };
  const c2 = { id: "cb2", actor: actorFail, token: { uuid: "Token.2" } };
  combat.combatants.set("cb1", c1);
  combat.combatants.set("cb2", c2);
  game.combats.set("combat2", combat);

  await runCombatLifecycleScripts({ combat, combatants: [c1, c2], trigger: "turnStart", round: 1, turn: 0 });
  assert.deepEqual(actorFail.regenCalls, ["TurnStart"], "计数器重置失败不得阻断原有自动回复");
  assert.deepEqual(actorOk.regenCalls, ["TurnStart"]);
  assert.equal(order.includes("ok:turnStart:0"), true);
  assert.equal(order.includes("fail:turnStart"), false);
  assert.equal(notices.some(n => n.level === "error" && n.msg.includes("自动回复仍正常执行")), true);

  // resetByTiming 遇到单条损坏记录时应提交合法重置并抛出 RESET_PARTIAL_FAILURE
  const partialActor = createActor({ uuid: "Actor.partial", name: "部分损坏" });
  await CounterManager.set(partialActor, "good", 3, { name: "正常", initial: 0, reset: "turnStart" });
  partialActor.system.counters.a_corrupt = {
    key: "corrupt", scope: "actor", custom: false, name: "损坏选项",
    type: "select", value: "a", initial: "invalid", choices: { a: "甲" }, reset: "turnStart", display: "panel"
  };
  await assert.rejects(() => CounterManager.resetByTiming(partialActor, "turnStart"), err => err.code === "RESET_PARTIAL_FAILURE");
  assert.equal(CounterManager.get(partialActor, "good"), 0, "合法计数器应已完成重置");
});

test("连续战斗时序：同步入队 combatEnd 重置先于紧随其后的 combatStart 重置与脚本", async () => {
  setLocalGM();
  const a1 = createActor({ uuid: "Actor.seq1", name: "甲", updateDelayMs: 15 });
  const a2 = createActor({ uuid: "Actor.seq2", name: "乙", updateDelayMs: 15 });
  await CounterManager.set(a1, "endVal", 5, { name: "战末重置", initial: 0, reset: "combatEnd" });
  await CounterManager.set(a2, "endVal", 6, { name: "战末重置", initial: 0, reset: "combatEnd" });
  await CounterManager.set(a1, "startVal", 9, { name: "进战重置", initial: 0, reset: "combatStart" });
  await CounterManager.set(a2, "startVal", 9, { name: "进战重置", initial: 0, reset: "combatStart" });

  const timeline = [];
  for (const actor of [a1, a2]) {
    actor.runScripts = async trigger => {
      timeline.push(`${actor.name}:${trigger}:end=${CounterManager.get(actor, "endVal")}:start=${CounterManager.get(actor, "startVal")}`);
    };
  }

  const combat2 = { id: "combatSeq2", round: 1, combatants: new Map() };
  const c1 = { id: "cb1", actor: a1, token: { uuid: "Token.s1" } };
  const c2 = { id: "cb2", actor: a2, token: { uuid: "Token.s2" } };
  combat2.combatants.set("cb1", c1);
  combat2.combatants.set("cb2", c2);
  game.combats.set("combatSeq2", combat2);

  // 模拟 deleteCombat：第 0 轮预备战斗删除不得重置进行中战斗的计数器
  const prepCombat = { id: "combatPrep", round: 0, combatants: [c1, c2] };
  assert.equal(runCombatEndCounterResets(prepCombat, "gm1"), null);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(CounterManager.get(a1, "endVal"), 5, "第 0 轮删除不得重置甲");
  assert.equal(CounterManager.get(a2, "endVal"), 6, "第 0 轮删除不得重置乙");

  // 模拟已开打战斗（round=1）删除：同步入队全部参战者的 combatEnd 重置，紧接着开启第二场战斗
  const combat1 = { id: "combatSeq1", round: 1, combatants: [c1, c2] };
  const endAll = runCombatEndCounterResets(combat1, "gm1");
  const startAll = runCombatLifecycleScripts({
    combat: combat2, combatants: [c1, c2], trigger: "combatStart", round: 1, turn: 0, parallel: true
  });
  await Promise.all([endAll, startAll]);

  assert.equal(timeline.includes("甲:combatStart:end=0:start=0"), true);
  assert.equal(timeline.includes("乙:combatStart:end=0:start=0"), true);
});

test("中途入战 combatStart 去重：同 Actor 第二链接 Token 不再重置但保留脚本，独立 Actor 与非链接 Token 正常重置", async () => {
  setLocalGM();
  const linked = createActor({ uuid: "Actor.midLinked", name: "链接侠客" });
  const newcomer = createActor({ uuid: "Actor.midNew", name: "新入战角色" });
  const unlinked2 = createActor({ uuid: "Scene.s1.Token.u2.Actor.midLinked", name: "非链接分身" });
  const scriptRuns = [];

  await CounterManager.set(linked, "qi", 4, { name: "进战计数", initial: 0, reset: "combatStart" });
  await CounterManager.set(newcomer, "qi", 3, { name: "进战计数", initial: 0, reset: "combatStart" });
  await CounterManager.set(unlinked2, "qi", 6, { name: "进战计数", initial: 0, reset: "combatStart" });
  linked.runScripts = async trigger => { scriptRuns.push(`linked:${trigger}:${CounterManager.get(linked, "qi")}`); };
  newcomer.runScripts = async trigger => { scriptRuns.push(`newcomer:${trigger}:${CounterManager.get(newcomer, "qi")}`); };
  unlinked2.runScripts = async trigger => { scriptRuns.push(`unlinked2:${trigger}:${CounterManager.get(unlinked2, "qi")}`); };

  const combat = { id: "combatMid", round: 1, combatants: new Map() };
  const c1 = { id: "cb1", actor: linked, token: { uuid: "Token.l1" } };
  const c2 = { id: "cb2", actor: linked, token: { uuid: "Token.l2" } };
  const c3 = { id: "cb3", actor: newcomer, token: { uuid: "Token.n1" } };
  const c4 = { id: "cb4", actor: unlinked2, token: { uuid: "Token.u2" } };
  for (const c of [c1, c2, c3, c4]) combat.combatants.set(c.id, c);
  game.combats.set("combatMid", combat);

  // 第 1 轮开战：linked 重置为 0
  await runCombatLifecycleScripts({ combat, combatants: [c1], trigger: "combatStart", round: 1, turn: 0, parallel: true });
  assert.equal(CounterManager.get(linked, "qi"), 0);

  // 战斗中累积到 5，随后第 2 轮同一 Actor 第二个链接 Token 中途入场：不得重置为 0，但脚本仍执行
  await CounterManager.set(linked, "qi", 5);
  combat.round = 2;
  await runCombatLifecycleScripts({ combat, combatants: [c2], trigger: "combatStart", round: 2, turn: 0 });
  assert.equal(CounterManager.get(linked, "qi"), 5, "第二个链接 Token 不得清零已有计数");
  assert.equal(scriptRuns.includes("linked:combatStart:5"), true, "中途入场脚本仍应执行");

  // 首次入场的独立 Actor 与非链接 Token 正常重置为 0
  await runCombatLifecycleScripts({ combat, combatants: [c3], trigger: "combatStart", round: 2, turn: 0 });
  await runCombatLifecycleScripts({ combat, combatants: [c4], trigger: "combatStart", round: 2, turn: 0 });
  assert.equal(CounterManager.get(newcomer, "qi"), 0);
  assert.equal(CounterManager.get(unlinked2, "qi"), 0);

  // 同一战斗回退到第 0 轮再开打（1 → 0 → 1）：清空去重状态后必须重新重置为 0
  await CounterManager.set(linked, "qi", 5);
  clearCombatStartResetState(combat);
  combat.round = 1;
  await runCombatLifecycleScripts({ combat, combatants: [c1], trigger: "combatStart", round: 1, turn: 0, parallel: true });
  assert.equal(CounterManager.get(linked, "qi"), 0, "重新开战必须重新重置");

  // 两个链接 Token 并发入战（重置写入有延迟）：后一个必须等待共享 Promise，不得读到旧值 5
  const slowLinked = createActor({ uuid: "Actor.midSlow", name: "慢写入链接", updateDelayMs: 25 });
  await CounterManager.set(slowLinked, "qi", 5, { name: "进战计数", initial: 0, reset: "combatStart" });
  const slowReads = [];
  slowLinked.runScripts = async trigger => { slowReads.push(`${trigger}:${CounterManager.get(slowLinked, "qi")}`); };
  const sc1 = { id: "sc1", actor: slowLinked, token: { uuid: "Token.sl1" } };
  const sc2 = { id: "sc2", actor: slowLinked, token: { uuid: "Token.sl2" } };
  const concCombat = { id: "combatConc", round: 1, combatants: new Map([["sc1", sc1], ["sc2", sc2]]) };
  game.combats.set("combatConc", concCombat);
  await Promise.all([
    runCombatLifecycleScripts({ combat: concCombat, combatants: [sc1], trigger: "combatStart", round: 1, turn: 0 }),
    runCombatLifecycleScripts({ combat: concCombat, combatants: [sc2], trigger: "combatStart", round: 1, turn: 0 })
  ]);
  assert.deepEqual(slowReads, ["combatStart:0", "combatStart:0"], "两个并发链接 Token 都应等待重置完成并读到 0");

  // GM 刷新或接管：用同 ID、共享 flags 的新 Combat 实例模拟刷新后，已有角色保持计数，新角色正常重置
  const sharedFlags = {};
  const makePersistedCombat = (round = 1) => ({
    id: "combatRefresh",
    round,
    combatants: new Map(),
    getFlag: (scope, key) => sharedFlags[`${scope}.${key}`],
    setFlag: async (scope, key, val) => { sharedFlags[`${scope}.${key}`] = structuredClone(val); }
  });
  const refActor = createActor({ uuid: "Actor.refLinked", name: "刷新前已入战" });
  const freshActor = createActor({ uuid: "Actor.refFresh", name: "刷新后新入战" });
  await CounterManager.set(refActor, "qi", 4, { name: "进战计数", initial: 0, reset: "combatStart" });
  await CounterManager.set(freshActor, "qi", 3, { name: "进战计数", initial: 0, reset: "combatStart" });

  const combatBeforeRefresh = makePersistedCombat(1);
  const rc1 = { id: "rc1", actor: refActor, token: { uuid: "Token.ref1" } };
  combatBeforeRefresh.combatants.set("rc1", rc1);
  game.combats.set("combatRefresh", combatBeforeRefresh);
  await runCombatLifecycleScripts({ combat: combatBeforeRefresh, combatants: [rc1], trigger: "combatStart", round: 1, turn: 0, parallel: true });
  assert.equal(CounterManager.get(refActor, "qi"), 0);

  // 战斗中累积到 5，模拟 GM 刷新创建新的 Combat 对象
  await CounterManager.set(refActor, "qi", 5);
  const combatAfterRefresh = makePersistedCombat(2);
  const rc2 = { id: "rc2", actor: refActor, token: { uuid: "Token.ref2" } };
  const rcNew = { id: "rcNew", actor: freshActor, token: { uuid: "Token.new" } };
  combatAfterRefresh.combatants.set("rc2", rc2);
  combatAfterRefresh.combatants.set("rcNew", rcNew);
  game.combats.set("combatRefresh", combatAfterRefresh);
  await runCombatLifecycleScripts({ combat: combatAfterRefresh, combatants: [rc2, rcNew], trigger: "combatStart", round: 2, turn: 0 });
  assert.equal(CounterManager.get(refActor, "qi"), 5, "刷新/接管后已有角色第二个链接 Token 不得重复清零");
  assert.equal(CounterManager.get(freshActor, "qi"), 0, "刷新/接管后首次入场的新角色应正常重置");

  // 模拟等待选择战局弹窗期间中途加入角色：开战前已同步清空状态，确认后开战批次不得再次清零
  const waitFlags = { "xjzl-system.combatStartResetActors": ["Actor.stale"] };
  const waitCombat = {
    id: "combatWait",
    round: 1,
    combatants: new Map(),
    getFlag: (scope, key) => waitFlags[`${scope}.${key}`],
    setFlag: async (scope, key, val) => { waitFlags[`${scope}.${key}`] = structuredClone(val); }
  };
  const midActor = createActor({ uuid: "Actor.waitMid", name: "弹窗期加入" });
  await CounterManager.set(midActor, "qi", 2, { name: "进战计数", initial: 0, reset: "combatStart" });
  const wc1 = { id: "wc1", actor: midActor, token: { uuid: "Token.w1" } };
  waitCombat.combatants.set("wc1", wc1);
  game.combats.set("combatWait", waitCombat);

  // 开战入口先同步清空旧去重状态，随后才进入 chooseEncounter 等待
  const clearPromise = clearCombatStartResetState(waitCombat, { clearPersisted: true });
  await runCombatLifecycleScripts({ combat: waitCombat, combatants: [wc1], trigger: "combatStart", round: 1, turn: 0 });
  assert.equal(CounterManager.get(midActor, "qi"), 0);
  await CounterManager.set(midActor, "qi", 5);
  await clearPromise;
  // chooseEncounter 结束后主批次运行：共用本次去重状态，不得再次清零为 0
  await runCombatLifecycleScripts({ combat: waitCombat, combatants: [wc1], trigger: "combatStart", round: 1, turn: 0, parallel: true });
  assert.equal(CounterManager.get(midActor, "qi"), 5, "等待战局期间已重置的角色在主批次确认后不得被再次清零");

  // 标记尚在延迟写入时回退到第 0 轮并重新开战（1 → 0 → 1）：迟到的旧标记不得阻止新开战重置
  const raceFlags = {};
  const raceReads = [];
  let releaseOldFlagWrite;
  const oldFlagGate = new Promise(resolve => { releaseOldFlagWrite = resolve; });
  let firstWrite = true;
  const raceCombat = {
    id: "combatFlagRace",
    round: 1,
    combatants: new Map(),
    getFlag: (scope, key) => raceFlags[`${scope}.${key}`],
    setFlag: async (scope, key, val) => {
      if (firstWrite) {
        firstWrite = false;
        await oldFlagGate;
      }
      raceFlags[`${scope}.${key}`] = structuredClone(val);
    }
  };
  const raceActor = createActor({ uuid: "Actor.flagRace", name: "标记竞态" });
  raceActor.runScripts = async trigger => { raceReads.push(`${trigger}:${CounterManager.get(raceActor, "qi")}`); };
  await CounterManager.set(raceActor, "qi", 4, { name: "进战计数", initial: 0, reset: "combatStart" });
  const rcb = { id: "rcb", actor: raceActor, token: { uuid: "Token.rcb" } };
  raceCombat.combatants.set("rcb", rcb);
  game.combats.set("combatFlagRace", raceCombat);

  const firstRun = runCombatLifecycleScripts({ combat: raceCombat, combatants: [rcb], trigger: "combatStart", round: 1, turn: 0, parallel: true });
  await new Promise(r => setTimeout(r, 10));
  // 趁旧写入尚未完成，回退到第 0 轮再重新开战
  await CounterManager.set(raceActor, "qi", 5);
  const clearAfterRollback = clearCombatStartResetState(raceCombat, { clearPersisted: true });
  releaseOldFlagWrite();
  await firstRun;
  await clearAfterRollback;
  await runCombatLifecycleScripts({ combat: raceCombat, combatants: [rcb], trigger: "combatStart", round: 1, turn: 0, parallel: true });
  assert.deepEqual(raceReads, ["combatStart:0"], "旧开战流程被回退/重开后既不得阻止新开战重置，也不得再执行旧脚本");

  // 模拟旧开战在等待战局选择弹窗期间被回退并重新开战：传入旧 expectedEpoch 的调用必须直接跳过
  const staleEpoch = getCombatResetEpoch(raceCombat);
  clearCombatStartResetState(raceCombat, { clearPersisted: true });
  const freshEpoch = getCombatResetEpoch(raceCombat);
  await CounterManager.set(raceActor, "qi", 5);
  raceReads.length = 0;
  await runCombatLifecycleScripts({ combat: raceCombat, combatants: [rcb], trigger: "combatStart", round: 1, turn: 0, parallel: true, expectedEpoch: staleEpoch });
  assert.deepEqual(raceReads, [], "等待战局期间过期的旧开战序号不得执行进战脚本");
  assert.equal(CounterManager.get(raceActor, "qi"), 5, "过期的旧开战序号不得执行重置");
  await runCombatLifecycleScripts({ combat: raceCombat, combatants: [rcb], trigger: "combatStart", round: 1, turn: 0, parallel: true, expectedEpoch: freshEpoch });
  assert.deepEqual(raceReads, ["combatStart:0"], "新开战序号应正常重置并执行一次进战脚本");
});

test("数值增量溢出保护：无上限溢出抛 RangeError 并保留原值，有上限按上限截断", async () => {
  setLocalGM();
  const actor = createActor({ uuid: "Actor.overflow", name: "溢出测试" });

  await CounterManager.set(actor, "unbounded", 1e308, { name: "无上限" });
  await assert.rejects(() => CounterManager.add(actor, "unbounded", 1e308), RangeError);
  await assert.rejects(() => CounterManager.addDetailed(actor, "unbounded", 1e308), RangeError);
  assert.equal(CounterManager.get(actor, "unbounded"), 1e308, "溢出失败应保留原值而非存成 null");

  await CounterManager.set(actor, "obj", { k: 1e308 }, { name: "对象计数" });
  await assert.rejects(() => CounterManager.mutate(actor, "obj", { op: "addProp", prop: "k", delta: 1e308 }), RangeError);
  assert.deepEqual(CounterManager.get(actor, "obj"), { k: 1e308 }, "addProp 溢出失败应保留原值");

  // 有上限时仍正常截断为有限上限值
  await CounterManager.set(actor, "bounded", 1e308, { name: "有上限", max: 1e308 });
  assert.equal(await CounterManager.add(actor, "bounded", 1e308), 1e308);
});

test("玩家给无所有权目标使用消耗品（真实 _useConsumable）：目标计数写入、使用者不变、药品只扣一次", async () => {
  const owner = createActor({ uuid: "Actor.herbOwner", name: "送药玩家", owners: new Set(["player1"]) });
  const target = createActor({ uuid: "Actor.herbTarget", name: "无权限目标", owners: new Set() });
  owner.effects = [];
  target.effects = [];
  owner.token = null;
  target.token = null;

  // 最小化加载真实 module/documents/item.mjs（仅替换无关 UI/宏/配置依赖）
  const itemStubs = new Map([
    [resolve(root, "module/config.mjs"), { XJZL: {} }],
    [resolve(root, "module/data/common.mjs"), { SCRIPT_TRIGGERS: {} }],
    [resolve(root, "module/utils/macros.mjs"), { XJZLMacros: {} }],
    [resolve(root, "module/utils/chat-detail-access.mjs"), { createAutomaticDetailAccess: () => null, shouldHideNameForPlayers: () => false }],
    [resolve(root, "module/applications/action-tracker.mjs"), { ActionTracker: {} }],
    [resolve(root, "module/region/xjzl-aura-manager.mjs"), { AuraManager: {} }],
    [resolve(root, "module/socket-client.mjs"), { xjzlSocket: socketMock }],
    [resolve(root, "module/socket.mjs"), { xjzlSocket: socketMock }],
    [resolve(root, "module/managers/action-fx-manager.mjs"), { queueActionEffect() {} }],
    [resolve(root, "module/managers/ultimate-fx-manager.mjs"), { queueUltimateEffect() {} }],
    [resolve(root, "module/utils/resource-commit-error.mjs"), { unwrapResourceSocketResult: v => v }],
    [resolve(root, "module/utils/script-interaction-policy.mjs"), { isScriptAbortError: () => false }],
    [resolve(root, "module/documents/active-effect.mjs"), { XJZLActiveEffect: MockActiveEffect }],
    [resolve(root, "module/managers/target-manager.mjs"), { TargetManager: {}, getTargetSelectionMode: () => "auto" }],
    [resolve(root, "module/managers/counter-manager.mjs"), managerMod.namespace]
  ]);
  const itemModCache = new Map();
  const loadForItem = async absPath => {
    if (itemModCache.has(absPath)) return itemModCache.get(absPath);
    if (itemStubs.has(absPath)) {
      const exports = itemStubs.get(absPath);
      const mod = new SyntheticModule(Object.keys(exports), function () {
        for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
      }, { identifier: absPath });
      await mod.link(() => { throw new Error("unexpected import"); });
      await mod.evaluate();
      itemModCache.set(absPath, mod);
      return mod;
    }
    if (absPath === resolve(root, "module/utils/sync-script-guard.mjs")) return syncGuardMod;
    if (absPath === resolve(root, "module/utils/utils.mjs")) return utilsMod;
    const mod = new SourceTextModule(readFileSync(absPath, "utf8"), { identifier: absPath });
    itemModCache.set(absPath, mod);
    await mod.link(spec => loadForItem(resolve(dirname(absPath), spec)));
    await mod.evaluate();
    return mod;
  };

  globalThis.foundry.applications = { handlebars: { renderTemplate: async () => "<div></div>" } };
  globalThis.foundry.utils.isEmpty ??= value => !value || Object.keys(value).length === 0;
  globalThis.game.i18n.localize ??= key => key;
  globalThis.ChatMessage = { getSpeaker: ({ actor }) => ({ actor: actor?.uuid }), create: async () => ({ id: "msgHerb" }) };
  globalThis.CONFIG = { XJZL: {} };

  const itemMod = await loadForItem(resolve(root, "module/documents/item.mjs"));
  const { XJZLItem } = itemMod.namespace;

  const qtyUpdates = [];
  const consumable = Object.assign(Object.create(XJZLItem.prototype), {
    documentName: "Item",
    id: "herb1",
    uuid: `${owner.uuid}.Item.herb1`,
    name: "金银花",
    img: "herb.png",
    type: "consumable",
    actor: owner,
    parent: owner,
    effects: [],
    system: {
      quantity: 2,
      recovery: {},
      usageScript: `await counters.add("consumed_jinyinhua_count", 1, { name: "金银花服用次数" });`
    },
    async update(data) {
      qtyUpdates.push(structuredClone(data));
      if (data["system.quantity"] !== undefined) this.system.quantity = data["system.quantity"];
      return this;
    },
    async delete() { throw new Error("quantity=2 不应销毁物品"); }
  });

  setPlayerClient("player1", { withActiveGM: true, activeGMId: "gm1" });
  await consumable._useConsumable(target);

  assert.equal(CounterManager.get(target, "consumed_jinyinhua_count"), 1, "目标计数应成功写入");
  assert.equal(CounterManager.getRecord(target, "consumed_jinyinhua_count").source.name, "金银花");
  assert.equal(CounterManager.has(owner, "consumed_jinyinhua_count"), false, "使用者计数应保持不变");
  assert.equal(qtyUpdates.length, 1, "药品数量只应扣除一次");
  assert.equal(consumable.system.quantity, 1);
});

test("injectCastIdArg 不可枚举且只读", () => {
  const ctx = { target: "t1" };
  injectCastIdArg(ctx, "cast_abc");
  assert.equal(ctx.castId, "cast_abc");
  assert.equal(Object.keys(ctx).includes("castId"), false);
  const desc = Object.getOwnPropertyDescriptor(ctx, "castId");
  assert.equal(desc.enumerable, false);
  assert.equal(desc.set, undefined);
});

test("updateCombat 真实回调：战局 combatStart 等待期间回退重开，旧流程不得继续执行轮初效果", async () => {
  setLocalGM();
  const sysSrc = readFileSync(resolve(root, "module/hooks/combat.mjs"), "utf8").replaceAll("\r\n", "\n");
  const startIdx = sysSrc.indexOf('Hooks.on("updateCombat",');
  const endIdx = sysSrc.indexOf('Hooks.on("createCombatant",', startIdx);
  assert.ok(startIdx >= 0 && endIdx > startIdx, "应能定位真实 updateCombat 回调");

  let registeredHandler = null;
  const mockHooks = {
    on(name, fn) {
      if (name === "updateCombat") registeredHandler = fn;
    },
    callAll() {}
  };

  let releaseOldFieldStart;
  const oldFieldStartGate = new Promise(resolve => { releaseOldFieldStart = resolve; });
  let firstFieldStart = true;
  const events = [];

  const EncounterManager = {
    getState: () => ({}),
    chooseEncounter: async () => {},
    queueCombatUpdate: async (_combat, _updateData, fn) => await fn(),
    runFieldTrigger: async (_combat, trigger) => {
      events.push(`field:${trigger}`);
      if (trigger === "combatStart" && firstFieldStart) {
        firstFieldStart = false;
        await oldFieldStartGate;
      }
    },
    resetRoundSupport: async () => { events.push("resetRoundSupport"); },
    runRoundStartTriggers: async () => { events.push("roundStart"); }
  };

  const runner = new Function(
    "Hooks",
    "EncounterManager",
    "clearCombatStartResetState",
    "getCombatResetEpoch",
    "isCombatEventLive",
    "runCombatLifecycleScripts",
    sysSrc.slice(startIdx, endIdx)
  );
  runner(mockHooks, EncounterManager, clearCombatStartResetState, getCombatResetEpoch, isCombatEventLive, runCombatLifecycleScripts);
  assert.equal(typeof registeredHandler, "function");

  const actor = createActor({ uuid: "Actor.ucEpoch", name: "进战测试" });
  actor.runScripts = async trigger => { events.push(`actor:${trigger}`); };
  const combatant = { id: "c1", actor, token: { uuid: "Token.uc1" } };
  const combat = {
    id: "combatUpdateEpoch",
    round: 1,
    turn: 0,
    previous: { round: 0, turn: null, combatantId: null },
    current: { combatantId: "c1" },
    combatants: new Map([["c1", combatant]]),
    effectTurnEvents: Promise.resolve(),
    getFlag: () => undefined,
    setFlag: async () => {}
  };
  game.combats.set(combat.id, combat);

  // 第一次开战卡在战局 combatStart
  const firstStart = registeredHandler(combat, { round: 1, turn: 0 }, {}, "gm1");
  await new Promise(r => setTimeout(r, 10));

  // 回退到第 0 轮并重新开战（1 → 0 → 1）
  combat.previous = { round: 1, turn: 0, combatantId: "c1" };
  combat.round = 0;
  combat.turn = null;
  await registeredHandler(combat, { round: 0, turn: null }, {}, "gm1");

  combat.previous = { round: 0, turn: null, combatantId: null };
  combat.round = 1;
  combat.turn = 0;
  const secondStart = registeredHandler(combat, { round: 1, turn: 0 }, {}, "gm1");
  await secondStart;

  // 放行旧开战的战局进战效果
  releaseOldFieldStart();
  await firstStart;

  assert.equal(events.filter(e => e === "resetRoundSupport").length, 1, "旧开战不得重复刷新支援额度");
  assert.equal(events.filter(e => e === "roundStart").length, 1, "旧开战不得重复执行轮初效果");
  assert.equal(events.filter(e => e === "field:combatantTurnStart").length, 1, "旧开战不得重复执行回合开始战局效果");

  // 普通回合也可能在队列中跨过一次回退重开，不能在新战斗执行旧事件。
  events.length = 0;
  let queuedTurn;
  EncounterManager.queueCombatUpdate = async (_combat, _update, fn) => { queuedTurn = fn; };
  combat.previous = { round: 1, turn: 0, combatantId: "c1" };
  await registeredHandler(combat, { turn: 1 }, {}, "gm1");
  clearCombatStartResetState(combat);
  await queuedTurn();
  assert.deepEqual(events, []);

  // 战局选择期间新增的单位由 createCombatant 处理，不进入开战快照。
  EncounterManager.queueCombatUpdate = async (_combat, _update, fn) => fn();
  EncounterManager.getState = () => null;
  const newcomer = createActor({ uuid: "Actor.late", name: "中途加入" });
  newcomer.runScripts = async trigger => events.push("late:" + trigger);
  EncounterManager.chooseEncounter = async () => {
    const late = { id: "late", actor: newcomer };
    combat.combatants.set(late.id, late);
    await runCombatLifecycleScripts({ combat, combatants: [late], trigger: "combatStart", round: 1, turn: 0 });
  };
  combat.previous = { round: 0, turn: null, combatantId: null };
  await registeredHandler(combat, { round: 1, turn: 0 }, {}, "gm1");
  assert.equal(events.filter(e => e === "late:combatStart").length, 1);
  assert.equal(events.filter(e => e === "actor:combatStart").length, 1);

  // 自动回复期间重开后，旧回合不再调用脚本或后续战局效果。
  events.length = 0;
  actor.processRegen = async () => { clearCombatStartResetState(combat); };
  combat.previous = { round: 1, turn: 0, combatantId: "c1" };
  await registeredHandler(combat, { turn: 1 }, {}, "gm1");
  assert.deepEqual(events, []);
});
