/**
 * 角色计数器第三步合集包脚本迁移专项回归测试。
 * 覆盖：
 * 1. 全仓 data 下全部 JSON 解析与迁移业务旧键零残留核对（含排除项与孤立清理检查）。
 * 2. 重点迁移脚本的真实编译与执行（混世斧、金银花、蕴脾血针、一念成魔、阎王棍、阎王不死印、引燃、魔临）。
 *
 * 运行：node --test tests/counter-migration.test.mjs
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/* -------------------------------------------- */
/*  工具：遍历 JSON 与极简计数器替身              */
/* -------------------------------------------- */

function walkJsonFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkJsonFiles(full, out);
    else if (entry.name.endsWith(".json")) out.push(full);
  }
  return out;
}

function loadJson(rel) {
  return JSON.parse(readFileSync(join(root, rel), "utf8"));
}

/** 构造与 CounterManager 公开语义一致的内存替身（支持 actor/item/effect/castId/target） */
function createCounterHarness(defaultActor, defaultSource = null) {
  const stores = new WeakMap();
  const getStore = actor => {
    if (!stores.has(actor)) stores.set(actor, new Map());
    return stores.get(actor);
  };
  const makeSlot = (key, opts = {}) => {
    const scope = opts.scope ?? "actor";
    if (opts.scopeId) return `${scope}:${opts.scopeId}:${opts.castId ?? ""}:${key}`;
    const scopeDoc = scope === "item"
      ? (opts.item ?? defaultSource)
      : (scope === "effect" ? (opts.effect ?? defaultSource) : null);
    const scopeId = scopeDoc?.uuid ?? scopeDoc?.id ?? "";
    const castId = opts.castId ?? "";
    return `${scope}:${scopeId}:${castId}:${key}`;
  };
  const queues = new WeakMap();
  const enqueue = (actor, fn) => {
    const prev = queues.get(actor) || Promise.resolve();
    const cur = prev.catch(() => {}).then(async () => {
      await Promise.resolve();
      return fn();
    });
    queues.set(actor, cur);
    return cur;
  };
  const makeFacade = (boundActor, boundSource) => ({
    get(key, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      const rec = getStore(target).get(slot);
      return rec ? structuredClone(rec.value) : undefined;
    },
    has(key, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      return getStore(target).has(slot);
    },
    getMeta(key, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      const rec = getStore(target).get(slot);
      return rec ? structuredClone({ id: slot, ...rec }) : undefined;
    },
    getRecord(key, opts = {}) {
      return this.getMeta(key, opts);
    },
    async configure(key, patch, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = opts.id || makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      return enqueue(target, () => {
        const rec = getStore(target).get(slot);
        if (!rec) return undefined;
        if (opts.expectedRecord && JSON.stringify({ id: slot, ...rec }) !== JSON.stringify(opts.expectedRecord)) {
          const err = new Error("CONFLICT"); err.code = "CONFLICT"; throw err;
        }
        Object.assign(rec, structuredClone(patch));
        return structuredClone({ id: slot, ...rec });
      });
    },
    async set(key, value, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = opts.id || makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      return enqueue(target, () => {
        const store = getStore(target);
        const prev = store.get(slot);
        if (opts.expectedRecord !== undefined) {
          const actual = prev ? { id: slot, ...prev } : null;
          if (JSON.stringify(actual) !== JSON.stringify(opts.expectedRecord ?? null)) {
            const err = new Error("CONFLICT"); err.code = "CONFLICT"; throw err;
          }
        }
        const val = structuredClone(value);
        if (!prev) {
          store.set(slot, { key, value: val, name: opts.name, min: opts.min, max: opts.max, reset: opts.reset ?? "manual", display: opts.display ?? "panel", type: opts.type, choices: opts.choices });
        } else {
          prev.value = val;
        }
        return structuredClone(val);
      });
    },
    async add(key, delta, opts = {}) {
      const res = await this.addDetailed(key, delta, opts);
      return res.after;
    },
    async addDetailed(key, delta, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      return enqueue(target, () => {
        const store = getStore(target);
        let prev = store.get(slot);
        const before = prev ? Number(prev.value) : Number(opts.initial ?? 0);
        let after = before + delta;
        const min = prev ? prev.min : opts.min;
        const max = prev ? prev.max : opts.max;
        if (min !== undefined) after = Math.max(min, after);
        if (max !== undefined) after = Math.min(max, after);
        if (!prev) {
          store.set(slot, { key, value: after, name: opts.name, min: opts.min, max: opts.max, reset: opts.reset ?? "manual", display: opts.display ?? "panel" });
        } else {
          prev.value = after;
        }
        return { before, after };
      });
    },
    async mutate(key, op, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      return enqueue(target, () => {
        const store = getStore(target);
        let prev = store.get(slot);
        if (!prev) {
          prev = { key, value: op.op.endsWith("Prop") ? {} : [], name: opts.name, reset: opts.reset ?? "manual", display: opts.display ?? "panel", fieldLabels: opts.fieldLabels ? structuredClone(opts.fieldLabels) : undefined };
          store.set(slot, prev);
        }
        const before = structuredClone(prev.value);
        let changed = false;
        if (op.op === "append") { prev.value.push(structuredClone(op.item)); changed = true; }
        else if (op.op === "appendUnique") { if (!prev.value.includes(op.item)) { prev.value.push(structuredClone(op.item)); changed = true; } }
        else if (op.op === "shift") { if (prev.value.length) { prev.value.shift(); changed = true; } }
        else if (op.op === "addProp") { prev.value[op.prop] = (prev.value[op.prop] ?? 0) + op.delta; changed = true; }
        return { before, value: structuredClone(prev.value), changed };
      });
    },
    async remove(key, opts = {}) {
      const target = opts.target ?? boundActor;
      const slot = makeSlot(key, { ...opts, item: opts.item ?? (boundSource?.documentName === "Item" ? boundSource : undefined), effect: opts.effect ?? (boundSource?.documentName === "ActiveEffect" ? boundSource : undefined) });
      return getStore(target).delete(slot);
    }
  });
  return { counters: makeFacade(defaultActor, defaultSource), getStore };
}

/* -------------------------------------------- */
/*  1. 全仓数据静态检查                          */
/* -------------------------------------------- */

const MIGRATED_KEYS = [
  "weapon_hunshifu_count", "weapon_qinglong_used", "weapon_xihun_bonus", "weapon_qixing_daily",
  "consumed_jinyinhua_count", "consumed_lianhun_count", "consumed_xuebaotang", "consumed_jinyingao",
  "consumed_jinfengyulu", "consumed_longhudan", "consumed_kaihuidan", "consumed_dingxin_today",
  "consumed_cuiti_count", "consumed_yigu", "consumed_bailian", "consumed_xiya", "consumed_siwu",
  "consumed_tongsheng_today", "consumed_huangfeng_today", "triggered",
  "neigong_lianhualuo_first", "neigong_yuyang_hits_", "hitCount", "neigong_shuyin",
  "neigong_sanzijing_count", "neigong_anxiang_triggered", "neigong_bingxuan_step",
  "neigong_bibo_attackCount", "neigong_jinglei_critTriggered", "neigong_xuemang_count",
  "neigong_wuqian_count", "neigong_savedSpeed", "neigong_xunzhen_counter",
  "neigong_lingyun_shield_granted", "neigong_qisha_count", "neigong_wudu_count",
  "neigong_wudu_active", "dusheng_active", "neigong_fuqi_count",
  "xumingRecords", "xumingCombatId", "zizaiHealCombatId", "neigong_chunyang_count",
  "selectedElement", "temp_lock_used", "lastBleedMilestone",
  "temp_needle_spleen", "temp_needle_lung", "temp_needle_kidney", "temp_needle_liver", "temp_richen",
  "mohuTrack", "lastShayiConsumed", "wuxue_western_combo_flag",
  "fengyi_at_cast", "dmgBonus", "pojun_primed", "delayedValue", "tempBloodLoss",
  "qiren_bei_consumed", "wuxue_ranzhi_used", "wuxue_chichengHpLossCount", "xieqiRoundStacks",
  "wuxue_bingji_jinqiTargets", "wuxue_yanbingChangeCount", "wuxue_yanbingType",
  "wuxue_fuyu_weather", "wuxue_fuyu_weatherLeft", "yiwofeng_count", "wuxue_chenzhouDmg",
  "zhuiying_huihen_queue", "qiyao", "qimai", "ticks", "tempJianyue",
  "yuanyangjiao_last_hit", "shuidishichuan_last_hit", "storedDmg", "wuxue_juehu_sterilized",
  "wuxue_liuqi_used", "wuxue_wuxiang_wuyi", "wuxue_wuxiang_wunian", "wuxue_wuxiang_mowang",
  "bahuang_bonus", "wuxue_bahuang_free", "wuxue_bahuang_wuji", "wuxue_xuanming_extra_cap",
  "wuxue_yanwang_moves", "wuxue_undyingQi", "wuxue_shiquan", "wuxue_guanghanqi", "wuxue_liangyi_state"
];

/** 保留作为静态 AE changes 参数的同名键（仅限指定文件） */
const STATIC_PARAM_ALLOWLIST = new Map([
  ["dmgBonus", new Set(["data/wuxue/putong.json", "data/wuxue/qimen.json", "data/wuxue/qinwangfu.json"])]
]);

test("全仓 data/**/*.json 合法、迁出业务键不再走旧 Flag 读写、孤立清理已移除", () => {
  const files = walkJsonFiles(join(root, "data"));
  const oldCallRe = /\.(?:getFlag|setFlag|unsetFlag)\s*\(\s*["']xjzl-system["']\s*,\s*["']([^"']+)["']/g;
  const oldUpdatePathRe = /flags\.xjzl-system\.([a-zA-Z0-9_]+)/g;
  const migratedSet = new Set(MIGRATED_KEYS);
  const violations = [];
  const compileErrors = [];

  const scan = (val, rel, ctx) => {
    if (!val || typeof val !== "object") return;
    if (Array.isArray(val)) { val.forEach((v, i) => scan(v, rel, `${ctx}[${i}]`)); return; }
    if (val.flags?.["xjzl-system"]) {
      for (const k of ["neigong_chunyang_count", "storedDmg", "delayedValue", "wuxue_yanbingType", "ticks"]) {
        if (Object.hasOwn(val.flags["xjzl-system"], k)) {
          violations.push(`${rel} ${ctx}: 模板仍含冗余初值 flags.xjzl-system.${k}`);
        }
      }
    }
    if (typeof val.script === "string" && val.script.trim()) {
      const isSync = val.trigger === "passive" || val.trigger === "calc";
      // 春雨润物诀使用既有模板占位符 %VAL%，非本次迁移范围
      if (!val.script.includes("%VAL%")) {
        try {
          if (isSync) new Function("actor", "system", "S", "args", "trigger", "thisItem", "thisEffect", "Macros", "counters", "ask", val.script);
          else new AsyncFunction("actor", "system", "S", "args", "trigger", "thisItem", "thisEffect", "Macros", "counters", "ask", val.script);
        } catch (err) {
          compileErrors.push(`${rel} ${ctx}: ${err.message}`);
        }
      }
      oldCallRe.lastIndex = 0;
      let m;
      while ((m = oldCallRe.exec(val.script)) !== null) {
        const key = m[1];
        if (!migratedSet.has(key)) continue;
        if (STATIC_PARAM_ALLOWLIST.get(key)?.has(rel)) continue;
        violations.push(`${rel} ${ctx}: 仍使用旧 Flag 调用 ${key}`);
      }
      if (/yuanyangjiao_last_hit|shuidishichuan_last_hit/.test(val.script)) {
        violations.push(`${rel} ${ctx}: 孤立清理键仍存在`);
      }
      oldUpdatePathRe.lastIndex = 0;
      while ((m = oldUpdatePathRe.exec(val.script)) !== null) {
        if (m[1] === "wuxue_juehu_sterilized" || m[1] === "bahuang_bonus" || m[1] === "ticks" || m[1] === "selectedElement") {
          violations.push(`${rel} ${ctx}: 仍使用旧 Flag 路径 flags.xjzl-system.${m[1]}`);
        }
      }
    }
    if (typeof val.usageScript === "string" && val.usageScript.trim()) {
      new AsyncFunction("actor", "item", "counters", val.usageScript);
      oldCallRe.lastIndex = 0;
      let m;
      while ((m = oldCallRe.exec(val.usageScript)) !== null) {
        if (migratedSet.has(m[1])) violations.push(`${rel} ${ctx}: usageScript 仍使用旧 Flag 调用 ${m[1]}`);
      }
    }
    for (const [k, v] of Object.entries(val)) {
      if (k === "script" || k === "usageScript") continue;
      if (v && typeof v === "object") scan(v, rel, `${ctx}.${k}`);
    }
  };

  for (const full of files) {
    const rel = relative(root, full).replace(/\\/g, "/");
    const parsed = JSON.parse(readFileSync(full, "utf8"));
    scan(parsed, rel, "$");
  }

  assert.deepEqual(compileErrors, [], `脚本编译失败:\n${compileErrors.join("\n")}`);
  assert.deepEqual(violations, [], `发现未迁移或冗余残留:\n${violations.join("\n")}`);
});

/* -------------------------------------------- */
/*  2. 重点迁移脚本真实执行验证                   */
/* -------------------------------------------- */

test("混世斧：addDetailed 仅在 2→3 授予蓄劲，且 display=nonzero / reset=turnStart", async () => {
  const blades = loadJson("data/weapons/blade.json");
  const axe = blades.find(x => x.name === "混世斧");
  assert.equal(axe.system.scripts.length, 1, "应已移除重复清零的 turnStart 脚本");
  const fn = new AsyncFunction("actor", "args", "counters", "game", "ui", axe.system.scripts[0].script);

  const actor = { name: "测试侠客" };
  const added = [];
  const infos = [];
  const { counters } = createCounterHarness(actor);
  const game = { xjzl: { api: { effects: { addEffect: async (_a, id) => added.push(id) } } } };
  const ui = { notifications: { info: m => infos.push(m) } };

  // 普通基础攻击不计入
  await fn(actor, { move: { type: "basic", id: "basic-attack" } }, counters, game, ui);
  assert.equal(counters.has("weapon_hunshifu_count"), false);

  // 连续 4 次合法出招（含趁虚而入）
  for (const mv of [
    { type: "real", id: "m1" },
    { type: "basic", id: "opportunity-attack" },
    { type: "real", id: "m2" },
    { type: "real", id: "m3" }
  ]) {
    await fn(actor, { move: mv }, counters, game, ui);
  }
  assert.equal(counters.get("weapon_hunshifu_count"), 3);
  assert.deepEqual(added, ["xujin"], "第 3 次触发一次，第 4 次上限封顶不重复发");
  const meta = counters.getMeta("weapon_hunshifu_count");
  assert.equal(meta.display, "nonzero");
  assert.equal(meta.reset, "turnStart");
  assert.equal(meta.max, 3);

  // 手改回 2 后再次出招可重新触发
  await counters.set("weapon_hunshifu_count", 2);
  await fn(actor, { move: { type: "real", id: "m4" } }, counters, game, ui);
  assert.deepEqual(added, ["xujin", "xujin"]);
});

test("金银花：先按旧次数计算修为再递增计数器", async () => {
  const meds = loadJson("data/consumables/medicine.json");
  const item = meds.find(x => x.name === "【2025年共创】金银花");
  const fn = new AsyncFunction("actor", "counters", "ui", item.system.usageScript);

  const xpLog = [];
  const actor = {
    name: "试药人",
    manualModifyXP: async (_t, amt) => xpLog.push(amt)
  };
  const { counters } = createCounterHarness(actor);
  const ui = { notifications: { info: () => {} } };

  await fn(actor, counters, ui);
  await fn(actor, counters, ui);
  assert.deepEqual(xpLog, [10, 9]);
  assert.equal(counters.get("consumed_jinyinhua_count"), 2);
  assert.equal(counters.getMeta("consumed_jinyinhua_count").reset, "manual");
  assert.equal(counters.getMeta("consumed_jinyinhua_count").display, "panel");
});

test("蕴脾血针：按 item + castId 隔离，且未选值不误走大针分支", async () => {
  const books = loadJson("data/wuxue/baicaoge.json");
  const book = books.find(x => x.name === "五脏针诀");
  const move = book.system.moves.find(m => m.name === "蕴脾血针");
  const hitScript = move.scripts.find(s => s.trigger === "hit").script;
  const hitOnceScript = move.scripts.find(s => s.trigger === "hit_once").script;
  const hitFn = new AsyncFunction("actor", "args", "thisItem", "counters", "game", hitScript);
  const hitOnceFn = new AsyncFunction("args", "counters", hitOnceScript);

  const actor = { name: "医者" };
  const itemDoc = { id: "item1", documentName: "Item", uuid: "Item.1", effects: { getName: () => null } };
  const heals = [];
  const target = { applyHealing: async p => heals.push(p.amount) };
  const { counters } = createCounterHarness(actor, itemDoc);

  await counters.set("temp_needle_spleen", "da", { scope: "item", castId: "castA", name: "蕴脾血针针具选择" });
  await counters.set("temp_needle_spleen", "feng", { scope: "item", castId: "castB", name: "蕴脾血针针具选择" });

  // castA 结算走大针
  await hitFn(actor, { target, move: { computedLevel: 1 }, castId: "castA" }, itemDoc, counters, { xjzl: { api: { effects: { addEffect: async () => {} } } } });
  assert.deepEqual(heals, [30]);
  await hitOnceFn({ castId: "castA" }, counters);
  assert.equal(counters.has("temp_needle_spleen", { scope: "item", castId: "castA" }), false);
  assert.equal(counters.get("temp_needle_spleen", { scope: "item", castId: "castB" }), "feng", "清理 castA 不应影响 castB");

  // 未选值直接返回，不误走大针
  await hitFn(actor, { target, move: { computedLevel: 1 }, castId: "missing" }, itemDoc, counters, { xjzl: { api: { effects: { addEffect: async () => {} } } } });
  assert.deepEqual(heals, [30]);
});

test("一念成魔：按 item + castId 隔离血祭流失值，手改只影响后续目标", async () => {
  const gunfa = loadJson("data/wuxue/gunfa.json");
  const book = gunfa.find(x => x.name === "佛陀六诀");
  const move = book.system.moves.find(m => m.name === "一念成魔");
  const hitFn = new AsyncFunction("actor", "args", "counters", "ui", move.scripts.find(s => s.trigger === "hit").script);

  const actor = { name: "武僧" };
  const itemDoc = { id: "gun1", documentName: "Item" };
  const { counters } = createCounterHarness(actor, itemDoc);
  const losses = [];
  const target = { name: "敌", applyHealing: async p => losses.push(p.amount) };
  const ui = { notifications: { info: () => {} } };

  await counters.set("tempBloodLoss", 86, { scope: "item", castId: "c1", name: "一念成魔血祭流失值" });
  await counters.set("tempBloodLoss", 40, { scope: "item", castId: "c2", name: "一念成魔血祭流失值" });

  await hitFn(actor, { target, castId: "c1" }, counters, ui);
  await counters.set("tempBloodLoss", 50, { scope: "item", castId: "c1" });
  await hitFn(actor, { target, castId: "c1" }, counters, ui);
  await hitFn(actor, { target, castId: "c2" }, counters, ui);
  assert.deepEqual(losses, [-86, -50, -40]);

  const hitOnceScript = move.scripts.find(s => s.trigger === "hit_once").script;
  const hitOnceFn = new AsyncFunction("args", "counters", hitOnceScript);
  await hitOnceFn({ castId: "c1" }, counters);
  assert.equal(counters.has("tempBloodLoss", { scope: "item", castId: "c1" }), false);
  assert.equal(counters.get("tempBloodLoss", { scope: "item", castId: "c2" }), 40);
});

test("阎王棍与阎王不死印：招式去重记录、不死气 display=nonzero 与动态内力上限（含降上限与消费先建记录）", async () => {
  const ywm = loadJson("data/wuxue/yanwangmiaomiao.json");
  const stick = ywm.find(x => x.name === "阎王棍");
  const recFn = new AsyncFunction("move", "counters", stick.system.moves[0].scripts[0].script);
  const calcFn = new Function("move", "args", "counters", stick.system.moves.find(m => m.name === "十殿定生死").scripts.find(s => s.trigger === "calc").script);

  const actor = { name: "阎王", system: { resources: { mp: { max: 50 } } } };
  const { counters } = createCounterHarness(actor);
  await recFn({ name: "轮转定魂" }, counters);
  await recFn({ name: "轮转定魂" }, counters);
  await recFn({ name: "阿鼻降难" }, counters);
  assert.deepEqual(counters.get("wuxue_yanwang_moves"), ["轮转定魂", "阿鼻降难"]);

  const out = { damage: 0, bonusDesc: [] };
  calcFn({ name: "十殿定生死", computedLevel: 1 }, { output: out }, counters);
  assert.equal(out.damage, 40);

  const seal = ywm.find(x => x.name === "阎王不死印");
  const gainFn = new AsyncFunction("actor", "args", "counters", "ChatMessage", "game", seal.effects[0].flags["xjzl-system"].scripts[0].script);
  const cm = { create: () => {}, getSpeaker: () => ({}) };
  await gainFn(actor, { hpLost: 60, hutiLost: 0 }, counters, cm, { user: { id: "u1" } });
  await gainFn(actor, { hpLost: 60, hutiLost: 0 }, counters, cm, { user: { id: "u1" } });
  assert.equal(counters.get("wuxue_undyingQi"), 50, "应被动态内力上限 50 截断");
  assert.equal(counters.getMeta("wuxue_undyingQi").display, "nonzero");

  // 路径 1：内力上限从 50 降到 20，再次受伤应按 20 截断
  actor.system.resources.mp.max = 20;
  await gainFn(actor, { hpLost: 20, hutiLost: 0 }, counters, cm, { user: { id: "u1" } });
  assert.equal(counters.get("wuxue_undyingQi"), 20, "内力上限降低后应同步新上限并截断");

  // 路径 2：由消费脚本先创建无 max 的记录，后续受伤也应按当前内力上限截断
  const actor2 = { name: "阎王二", system: { resources: { mp: { max: 25 } } } };
  const h2 = createCounterHarness(actor2);
  await h2.counters.set("wuxue_undyingQi", 0, { name: "不死气", min: 0, reset: "manual", display: "nonzero" });
  await gainFn(actor2, { hpLost: 100, hutiLost: 0 }, h2.counters, cm, { user: { id: "u1" } });
  assert.equal(h2.counters.get("wuxue_undyingQi"), 25, "消费先建记录后仍应受当前内力上限限制");

  // 路径 3：玩家手调 max=15（低于内力上限 50），受伤后保留玩家上限且不被覆盖
  const actor3 = { name: "阎王三", system: { resources: { mp: { max: 50 } } } };
  const h3 = createCounterHarness(actor3);
  await h3.counters.set("wuxue_undyingQi", 0, { name: "不死气", min: 0, max: 15, reset: "manual", display: "nonzero" });
  await gainFn(actor3, { hpLost: 60, hutiLost: 0 }, h3.counters, cm, { user: { id: "u1" } });
  assert.equal(h3.counters.get("wuxue_undyingQi"), 15, "应遵守玩家手调上限 15");
  assert.equal(h3.counters.getRecord("wuxue_undyingQi").max, 15, "不得覆盖玩家手调上限配置");

  // 路径 4：首次以内力上限 20 建记录，之后内力上限升到 50，不死气应可继续积到 50
  const actor4 = { name: "阎王四", system: { resources: { mp: { max: 20 } } } };
  const h4 = createCounterHarness(actor4);
  await gainFn(actor4, { hpLost: 60, hutiLost: 0 }, h4.counters, cm, { user: { id: "u1" } });
  assert.equal(h4.counters.get("wuxue_undyingQi"), 20);
  assert.equal(h4.counters.getRecord("wuxue_undyingQi").max, undefined, "首次创建不应把实时内力上限固化为静态 max");
  actor4.system.resources.mp.max = 50;
  await gainFn(actor4, { hpLost: 60, hutiLost: 0 }, h4.counters, cm, { user: { id: "u1" } });
  assert.equal(h4.counters.get("wuxue_undyingQi"), 50, "内力上限升高后应可积到 50");

  // 路径 5：记录 max=50、当前内力上限=20，两次伤害并发结算仍截断在 20
  const actor5 = { name: "阎王五", system: { resources: { mp: { max: 20 } } } };
  const h5 = createCounterHarness(actor5);
  await h5.counters.set("wuxue_undyingQi", 0, { name: "不死气", min: 0, max: 50, reset: "manual", display: "nonzero" });
  await Promise.all([
    gainFn(actor5, { hpLost: 40, hutiLost: 0 }, h5.counters, cm, { user: { id: "u1" } }),
    gainFn(actor5, { hpLost: 40, hutiLost: 0 }, h5.counters, cm, { user: { id: "u1" } })
  ]);
  assert.equal(h5.counters.get("wuxue_undyingQi"), 20, "并发受伤也不得突破当前内力上限 20");

  // 路径 6：记录尚未建立、内力上限=20，两次各应+20的受伤并发写入，中间提交值也不得超过 20
  const actor6 = { name: "阎王六", system: { resources: { mp: { max: 20 } } } };
  const h6 = createCounterHarness(actor6);
  const committedValues = [];
  const origSet6 = h6.counters.set.bind(h6.counters);
  h6.counters.set = async (key, val, opts) => {
    const res = await origSet6(key, val, opts);
    committedValues.push(res);
    return res;
  };
  await Promise.all([
    gainFn(actor6, { hpLost: 40, hutiLost: 0 }, h6.counters, cm, { user: { id: "u1" } }),
    gainFn(actor6, { hpLost: 40, hutiLost: 0 }, h6.counters, cm, { user: { id: "u1" } })
  ]);
  assert.ok(committedValues.every(v => v <= 20), `不得出现超上限中间提交值: ${JSON.stringify(committedValues)}`);
  assert.equal(h6.counters.get("wuxue_undyingQi"), 20);
});

test("八荒凝聚：跨目标 socket 返回序列化对象且本地未同步时经 scopeId 提交", async () => {
  const xiao = loadJson("data/wuxue/xiao.json");
  const book = xiao.find(x => x.name === "灵脉九针");
  const move = book.system.moves.find(m => m.name === "八荒凝聚");
  const fn = new AsyncFunction("actor", "args", "thisItem", "counters", "game", move.scripts[0].script);

  const realEffect = { id: "eff-99", uuid: "Scene.s1.Token.t1.Actor.a1.ActiveEffect.eff-99", documentName: "ActiveEffect" };
  // 模拟玩家端 target.effects 尚未同步到新效果
  const target = { name: "无所有权队友", uuid: "Scene.s1.Token.t1.Actor.a1", effects: { get: () => undefined } };
  const itemDoc = { id: "it-9", uuid: "Item.9", effects: { getName: () => ({ toObject: () => ({ name: "八荒之气", system: { changes: [] } }) }) } };
  const { counters } = createCounterHarness({ name: "施法者" }, itemDoc);
  const origSet = counters.set.bind(counters);
  let capturedOpts = null;
  counters.set = async (key, value, opts) => {
    capturedOpts = opts;
    return origSet(key, value, opts);
  };
  const game = {
    xjzl: {
      api: {
        effects: {
          addEffect: async () => ({ _id: "eff-99", name: "八荒之气" })
        }
      }
    }
  };
  await fn({ name: "施法者" }, { target, costConsumed: { mp: 30 } }, itemDoc, counters, game);
  assert.equal(capturedOpts?.scopeId, realEffect.uuid, "本地未同步时应传完整 AE UUID scopeId");
  assert.equal(counters.get("bahuang_bonus", { target, scope: "effect", effect: realEffect }), 30);
});

test("爻变：1~2 爻反转必须写回计数器，凑满三爻成卦后清空", async () => {
  const mg = loadJson("data/wuxue/mingguiqianmen.json");
  const book = mg.find(x => x.name === "奇爻异术");
  const move = book.system.moves.find(m => m.name === "爻变");
  const fn = new AsyncFunction("actor", "args", "thisItem", "counters", "foundry", "ui", "ChatMessage", "game", move.scripts[1].script);

  const actor = { name: "卦师", changeResources: async () => {} };
  const itemDoc = { id: "it-q", uuid: "Item.q", effects: { getName: () => null } };
  const { counters } = createCounterHarness(actor, itemDoc);
  const foundry = { applications: { api: { DialogV2: { prompt: async () => 0 } } } };
  const ui = { notifications: { warn: () => {}, info: () => {} } };
  const cm = { create: () => {}, getSpeaker: () => ({}) };
  const game = { xjzl: { api: { effects: { addEffect: async () => {} } } } };

  await counters.set("qiyao", ["yin"], { name: "奇爻卦列", type: "array", itemType: "string", reset: "manual" });
  await fn(actor, { costConsumed: { mp: 0 } }, itemDoc, counters, foundry, ui, cm, game);
  assert.deepEqual(counters.get("qiyao"), ["yang"], "单爻反转后应写回计数器");

  await counters.set("qiyao", ["yang", "yin", "yin"], { name: "奇爻卦列", type: "array", itemType: "string", reset: "manual" });
  await fn(actor, { costConsumed: { mp: 0 } }, itemDoc, counters, foundry, ui, cm, game);
  assert.deepEqual(counters.get("qiyao"), [], "凑满三爻成卦后应清空");
});

test("玉阳诀：已有 1 次命中时后两次并发结算仍触发第 3 次弹窗且仅弹一次", async () => {
  const gb = loadJson("data/neigong/gaibang.json");
  const book = gb.find(x => x.name === "《玉阳诀》");
  const hitScript = book.system.config.stage2.scripts.find(s => s.trigger === "hit").script;
  const fn = new AsyncFunction("actor", "S", "args", "thisItem", "move", "counters", "foundry", "game", "ui", "ChatMessage", hitScript);

  const actor = { name: "丐帮弟子", system: { resources: { mp: { value: 20 } }, stats: { liliang: { total: 20 } } }, changeResources: async () => {} };
  const target = { id: "proto-1", uuid: "Scene.s1.Token.a.Actor.proto-1", name: "甲", applyDamage: async () => {} };
  const target2 = { id: "proto-1", uuid: "Scene.s1.Token.b.Actor.proto-1", name: "乙", applyDamage: async () => {} };
  const { counters } = createCounterHarness(actor);

  let dialogCount = 0;
  let resolveDialog;
  const dialogPromise = new Promise(res => { resolveDialog = res; });
  const foundry = {
    utils: { deepClone: v => structuredClone(v) },
    applications: { api: { DialogV2: { confirm: async () => { dialogCount++; return dialogPromise; } } } }
  };
  const game = { xjzl: { api: { effects: { getStatus: () => ({}), addEffect: async () => {} } } } };
  const ui = { notifications: { warn: () => {}, info: () => {} } };
  const cm = { create: async () => {}, getSpeaker: () => ({}) };

  // 对非链接同原型 ID 的甲、乙同时首次命中（测试并发 fieldLabels 冲突重试不丢标签）
  await Promise.all([
    fn(actor, actor.system, { actionType: "attack", isHit: true, target: target2 }, null, null, counters, foundry, game, ui, cm),
    fn(actor, actor.system, { actionType: "attack", isHit: true, target }, null, null, counters, foundry, game, ui, cm)
  ]);
  // 再对甲并发命中 2 次到达 3 次触发弹窗
  const p1 = fn(actor, actor.system, { actionType: "attack", isHit: true, target }, null, null, counters, foundry, game, ui, cm);
  const p2 = fn(actor, actor.system, { actionType: "attack", isHit: true, target }, null, null, counters, foundry, game, ui, cm);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(dialogCount, 1, "并发命中到达 3 次时必须弹出且仅弹出一次确认窗");
  resolveDialog(false);
  await Promise.all([p1, p2]);
  const map = counters.get("neigong_yuyang_hits");
  assert.equal(map[target.uuid], 0, "放弃决策后应消耗甲的 3 层计数");
  assert.equal(map[target2.uuid], 1, "同原型 ID 的乙不应与甲串计");
  const rec = counters.getRecord("neigong_yuyang_hits");
  assert.equal(rec.fieldLabels[target.uuid], "甲");
  assert.equal(rec.fieldLabels[target2.uuid], "乙");
});

test("五毒真经：第 3 张与第 4 张卡的本次生效标记按 castId 隔离并在 hit_once 清理", async () => {
  const tm = loadJson("data/neigong/tangmen.json");
  const wudu = tm.find(x => x.name === "《五毒真经》");
  const s1 = wudu.system.config.stage1.scripts;
  const atkFn = new AsyncFunction("actor", "args", "counters", s1.find(s => s.trigger === "attack").script);
  const hitFn = new AsyncFunction("args", "thisItem", "counters", "game", "ChatMessage", s1.find(s => s.trigger === "hit").script);
  const hitOnceFn = new AsyncFunction("args", "counters", s1.find(s => s.trigger === "hit_once").script);

  const actor = { name: "唐门", showFloatyText: () => {} };
  const target = { name: "敌" };
  const itemDoc = { uuid: "Item.tm", effects: { getName: () => ({ toObject: () => ({ name: "五毒", flags: { "xjzl-system": {} } }) }) } };
  const { counters } = createCounterHarness(actor);
  const applied = [];
  const game = { xjzl: { api: { effects: { addEffect: async (_t, e) => applied.push(e.name) } } } };
  const cm = { create: async () => {}, getSpeaker: () => ({}) };

  // 已有 2 次进度，第 3、4 张卡并行执行 attack：仅 1 张生效，且进度归零后留下 1 次
  for (const id of ["c1", "c2"]) {
    await atkFn(actor, { actionType: "attack", move: { type: "real", id: "m" }, castId: id }, counters);
  }
  await Promise.all([
    atkFn(actor, { actionType: "attack", move: { type: "real", id: "m" }, castId: "c3" }, counters),
    atkFn(actor, { actionType: "attack", move: { type: "real", id: "m" }, castId: "c4" }, counters)
  ]);
  assert.equal(counters.get("neigong_wudu_count"), 1, "并发第 3、4 张卡后当前周期进度应为 1");
  await hitFn({ actionType: "attack", move: { type: "real", id: "m" }, target, attacker: actor, castId: "c3" }, itemDoc, counters, game, cm);
  await hitFn({ actionType: "attack", move: { type: "real", id: "m" }, target, attacker: actor, castId: "c4" }, itemDoc, counters, game, cm);
  assert.deepEqual(applied, ["五毒"], "并发第 3、4 张卡中应且仅应有 1 张触发施毒");
  await hitOnceFn({ castId: "c3" }, counters);
  assert.equal(counters.has("neigong_wudu_active", { castId: "c3" }), false);
  assert.equal(counters.has("neigong_wudu_active", { castId: "c4" }), true, "清理第 3 张不应影响第 4 张");

  // 领悟第 3 次触发后切换小成：进度已归零，小成需累计满 2 次才再次触发
  const s2Atk = new AsyncFunction("actor", "args", "counters", wudu.system.config.stage2.scripts.find(s => s.trigger === "attack").script);
  await counters.set("neigong_wudu_count", 2, { name: "五毒运转计数", min: 0, reset: "manual" });
  await atkFn(actor, { actionType: "attack", move: { type: "real", id: "m" }, castId: "s1-3" }, counters);
  assert.equal(counters.get("neigong_wudu_active", { castId: "s1-3" }), true);
  assert.equal(counters.get("neigong_wudu_count"), 0, "领悟触发后应归零");
  await s2Atk(actor, { actionType: "attack", move: { type: "real", id: "m" }, castId: "s2-1" }, counters);
  assert.equal(counters.get("neigong_wudu_active", { castId: "s2-1" }), false, "切小成后第 1 招不应立即再次触发");
  assert.equal(counters.get("neigong_wudu_count"), 1);
  await s2Atk(actor, { actionType: "attack", move: { type: "real", id: "m" }, castId: "s2-2" }, counters);
  assert.equal(counters.get("neigong_wudu_active", { castId: "s2-2" }), true, "切小成后第 2 招应触发");
  assert.equal(counters.get("neigong_wudu_count"), 0);
});

test("引燃 ticks 与魔临 storedDmg：按 AE 实例独立隔离", async () => {
  const other = loadJson("data/wuxue/other.json");
  const yinran = other.find(x => x.name === "神火剑法").effects.find(e => e.name === "引燃");
  const yrFn = new AsyncFunction("actor", "counters", "ChatMessage", yinran.flags["xjzl-system"].scripts[0].script);

  const tushou = loadJson("data/wuxue/tushou.json");
  const molin = tushou.find(x => x.name === "心魔连环掌").effects.find(e => e.name === "魔临");
  const mlFn = new AsyncFunction("actor", "args", "counters", "ChatMessage", molin.flags["xjzl-system"].scripts[0].script);

  const actor = { name: "目标", applyDamage: async () => {} };
  const effA = { id: "ea", documentName: "ActiveEffect" };
  const effB = { id: "eb", documentName: "ActiveEffect" };
  const msgs = [];
  const cm = { create: m => msgs.push(m.content), getSpeaker: () => ({}) };

  const hA = createCounterHarness(actor, effA);
  for (let i = 0; i < 5; i++) await yrFn(actor, hA.counters, cm);
  assert.equal(hA.counters.get("ticks", { scope: "effect" }), 5);
  assert.equal(msgs.length, 1, "第 5 回合应发送损毁提醒");
  assert.equal(hA.counters.get("ticks", { scope: "effect", effect: effB }), undefined, "不同 AE 实例互不串值");

  const out = { damage: 100 };
  await mlFn(actor, { type: "waigong", calcDamage: 100, output: out }, hA.counters, cm);
  assert.equal(out.damage, 50);
  assert.equal(hA.counters.get("storedDmg", { scope: "effect" }), 50);
  assert.equal(hA.counters.get("storedDmg", { scope: "effect", effect: effB }), undefined);
});
