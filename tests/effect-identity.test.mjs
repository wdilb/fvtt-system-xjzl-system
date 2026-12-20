/** 通过合集源脚本核对状态身份，不依赖审计快照或已生成的合集。 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { XJZL } from "../module/config.mjs";

const books = readdirSync("data", { recursive: true })
  .filter(f => f.endsWith(".json"))
  .flatMap(f => Object.values(JSON.parse(readFileSync("data/" + f, "utf8"))))
  .filter(x => x?.system && x.name);
const book = name => books.find(i => i.name === name && ["wuxue", "neigong", "weapon"].includes(i.type));
const effect = (item, name) => book(item).effects.find(e => e.name === name);
const flags = (item, name) => effect(item, name).flags["xjzl-system"];
const AsyncScript = Object.getPrototypeOf(async function () {}).constructor;

test("系统状态使用标准入口，物品引用不再指向已删除的状态模板", () => {
  const ids = new Set(XJZL.statusEffects.map(s => s.id));
  const translations = JSON.parse(readFileSync("lang/zh-cn.json", "utf8"));
  const names = new Set(XJZL.statusEffects.map(s => s.name.split(".").reduce((o, k) => o[k], translations)));
  for (const item of books) {
    for (const e of item.effects ?? []) {
      const slug = e.flags?.["xjzl-system"]?.slug;
      if (slug !== "wuqishi") assert.ok(!ids.has(slug), item.name + " / " + e.name);
    }
    JSON.stringify(item, (key, value) => {
      if (key === "script" && typeof value === "string") {
        for (const [, name] of value.matchAll(/thisItem\.effects\.getName\(["']([^"']+)["']\)/g)) {
          if (names.has(name)) assert.ok(item.effects?.some(e => e.name === name), item.name + " / " + name);
        }
      }
      return value;
    });
  }
});

test("不同机制分开识别，动态捣衣与白骨皑皑不覆盖刀意和白骨", () => {
  for (const [a, b, name] of [["霓裳羽衣舞", "霓裳飘飘", "霓裳"], ["逍遥御风", "《列子御风-乐谱》", "御风"],
    ["《噬神录》", "《噬神录》（旧版）", "噬元"]]) {
    assert.notEqual(flags(a, name).slug, flags(b, name).slug);
  }
  assert.equal(flags("澜沧刀", "刀意").slug, flags("风息刀法", "刀意").slug);
  assert.match(JSON.stringify(book("《秋杵弄-乐谱》")), /qiuchu_daoyi/);
  assert.match(JSON.stringify(book("雪驼山掌")), /baigu_aiai/);
});

test("绵劲的柔属性伤害只由系统结算", () => {
  const moves = book("恒山剑法").system.moves;
  const move = moves.find(m => m.name === "北岳飞星");
  assert.ok(move);
  assert.ok(!move.scripts.some(s => s.trigger === "calc" && s.script.includes("mianjin")));
  assert.ok(moves.find(m => m.name === "仙府醉月").scripts.every(s => s.trigger !== "calc"));
});

test("愚公落泪的架招轻灵不覆盖系统层数规则", () => {
  const move = books.flatMap(item => item.system?.moves ?? []).find(m => m.name === "愚公落泪");
  assert.ok(move, "找不到愚公落泪");
  assert.ok(!move.scripts[0].script.includes("maxStacks"));
});

test("八卦、阴阳调和、毒共用标识，八卦保留各自施加方式", () => {
  for (const [a, b, name] of [["八卦剑法", "八卦掌", "八卦"], ["正两仪双刀", "四象掌法", "阴阳调和"],
    ["洪水刺法", "腐血掌", "毒"]]) {
    assert.equal(flags(a, name).slug, flags(b, name).slug);
  }
  assert.deepEqual(effect("八卦剑法", "八卦").system.changes, effect("八卦掌", "八卦").system.changes);
  assert.equal(flags("八卦掌", "八卦").tiedToStance, true);
  assert.deepEqual(flags("洪水刺法", "毒").scripts, flags("腐血掌", "毒").scripts);
});

test("鹰追的禁足未施加时仍为自身添加蓄劲", async () => {
  const script = book("鸳鸯腿").system.moves.find(m => m.name === "鹰追").scripts[0].script;
  const calls = [];
  const game = { xjzl: { api: { effects: { addEffect: (actor, data) => { calls.push([actor, data.id]); } } } } };
  const actor = {}, target = { system: { martial: {} } };
  await new AsyncScript("actor", "args", "thisItem", "game", script)(actor, { target, isHit: true }, {}, game);
  assert.deepEqual(calls, [[target, "root"], [actor, "xujin"]]);
});

test("北斗七星只按实际造成伤害触发一次流失，愿力只在 AE 计算一次", async () => {
  for (const [internal, martial, name, trigger] of [["《北斗真经》", "七星剑法", "北斗七星", "hit"],
    ["《地藏渡魂经》", "摩柯伏魔掌", "愿力", "calc"]]) {
    const shared = flags(internal, name);
    assert.equal(shared.slug, flags(martial, name).slug);
    assert.deepEqual(shared.scripts, flags(martial, name).scripts);
    for (const stage of Object.values(book(internal).system.config)) {
      assert.ok(!stage?.scripts?.some(s => s.trigger === trigger));
    }
    const run = new AsyncScript("args", "thisEffect", "actor", shared.scripts[0].script);
    const self = { getFlag: () => 2 };
    if (trigger === "hit") {
      const losses = [];
      for (const finalDamage of [0, 5]) {
        await run({ isHit: true, finalDamage, target: { applyHealing: d => losses.push(d.amount) } }, self, {});
      }
      assert.deepEqual(losses, [-20]);
    } else {
      const output = { damage: 0, bonusDesc: [] };
      await run({ move: { type: "feint" }, output }, self, {});
      assert.equal(output.damage, 20);
    }
  }
});

test("莲花真气共享内功命中，暴击骰加成仅由小成和圆满运功提供", () => {
  const lotus = flags("莲花掌法", "莲花真气");
  assert.equal(flags("《心莲真经》", "莲花真气").slug, lotus.slug);
  assert.equal(flags("驱蛇棍法", "莲花真气").slug, lotus.slug);
  const config = book("《心莲真经》").system.config;
  for (const key of ["stage1", "stage2", "stage3"]) {
    const system = { combat: { crit_waigong: 0, crit_neigong: 0 } };
    const actor = { appliedEffects: [{ getFlag: (_, k) => k === "slug" ? lotus.slug : 2 }] };
    for (const s of config[key].scripts.filter(s => s.trigger === "passive")) {
      new Function("actor", "system", s.script)(actor, system);
    }
    assert.deepEqual(Object.values(system.combat), key === "stage1" ? [0, 0] : [-4, -4]);
  }
});

test("五类合集生成器在内存中保留状态身份、监听和脚本", async t => {
  const generated = [];
  let seq = 0;
  const pack = { folders: [], configure: async () => {}, getIndex: async () => [] };
  const globals = {
    game: { packs: { get: () => pack } },
    ui: { notifications: { info() {}, error(message) { assert.fail(message); } } },
    Folder: { create: async () => ({ id: String(++seq) }) },
    Item: { createDocuments: async documents => generated.push(...documents) },
    foundry: { utils: { randomID: () => String(++seq) } }
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const paths = new Set(readdirSync("data", { recursive: true }).map(p => "data/" + p.replaceAll("\\", "/")));
  t.mock.method(globalThis, "fetch", async url => {
    const path = url.replace("systems/xjzl-system/", "");
    return { ok: paths.has(path), json: async () => JSON.parse(readFileSync(path, "utf8")) };
  });
  for (const type of ["weapons", "armor", "consumables", "neigong", "wuxue"]) {
    const module = await import(`../module/utils/seeding/seed-${type}.mjs`);
    const before = generated.length;
    await module["seed" + type[0].toUpperCase() + type.slice(1)]();
    assert.ok(generated.length > before, type);
    t.diagnostic(type + " " + (generated.length - before));
  }
  const all = generated.flatMap(i => i.effects ?? []);
  const burns = all.filter(e => e.flags?.["xjzl-system"]?.slug === "yinran");
  assert.equal(burns.length, 8);
  for (const e of burns) {
    assert.equal(e.duration.value, null);
    assert.equal(e.flags["xjzl-system"].scripts[0].trigger, "turnStart");
  }
  for (const slug of ["hushen_conversion", "qingling_conversion"]) {
    const e = all.find(e => e.flags?.["xjzl-system"]?.slug === slug);
    assert.equal(e.showIcon, 0);
    assert.equal(e.flags["xjzl-system"].scripts.length, 1);
    assert.deepEqual(e.system.changes, []);
  }
  const expected = new Set(["猛火油柜", "雪影衫", "澜沧刀", "血海丹", "《北斗真经》", "《神机军略》"]);
  for (const item of generated) expected.delete(item.name);
  assert.deepEqual([...expected], []);
});

test("无效免疫规则或品级在解锁或删除旧合集前被拒绝", async t => {
  const oldItems = ["old-a", "old-b"];
  let unlocks = 0;
  let deletes = 0;
  const pack = {
    folders: [{id: "old-folder"}],
    configure: async ({locked}) => { if (!locked) unlocks++; },
    getIndex: async () => ({size: oldItems.length, map: () => [...oldItems]})
  };
  const globals = {
    game: {packs: {get: () => pack}},
    ui: {notifications: {info() {}, error() {}}},
    Item: {deleteDocuments: async () => { deletes++; }},
    Folder: {deleteDocuments: async () => { deletes++; }}
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  let invalidEffect = {
    name: "坏免疫", flags: {"xjzl-system": {slug: "invalid", immunityRules: [{kind: "range", categories: ["special"]}]}}
  };
  t.mock.method(globalThis, "fetch", async url => ({
    ok: url.endsWith("medicine.json"),
    json: async () => [{name: "坏配置", type: "consumable", system: {type: "medicine"}, effects: [invalidEffect]}]
  }));
  const {seedConsumables} = await import("../module/utils/seeding/seed-consumables.mjs");
  await assert.rejects(seedConsumables(), /无效免疫规则/);
  invalidEffect = {name: "坏品级", flags: {"xjzl-system": {slug: "invalid-tier", statusCategory: "special", tier: 4}}};
  await assert.rejects(seedConsumables(), /品级无效/);
  assert.equal(unlocks, 0);
  assert.equal(deletes, 0);
  assert.deepEqual(oldItems, ["old-a", "old-b"]);
});
