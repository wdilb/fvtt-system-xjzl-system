import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { normalizeImmunityRule } from "../module/utils/effect-immunity.mjs";

const root = path.resolve(import.meta.dirname, "..");

function readData(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));
}

function findItem(relativePath, name) {
  const item = readData(relativePath).find(entry => entry.name === name);
  assert.ok(item, `${relativePath} 中应存在物品 ${name}`);
  return item;
}

function rules(item, effectName = item.name) {
  const effect = item.effects.find(entry => entry.name === effectName);
  assert.ok(effect, `${item.name} 中应存在效果 ${effectName}`);
  return effect.flags?.["xjzl-system"]?.immunityRules ?? [];
}

function visit(value, callback) {
  if (Array.isArray(value)) return value.forEach(entry => visit(entry, callback));
  if (!value || typeof value !== "object") return;
  callback(value);
  Object.values(value).forEach(entry => visit(entry, callback));
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function executeScript(script, context) {
  const runner = new AsyncFunction("args", "actor", "thisEffect", "counters", "ask", "Item", "ui", "game", "fromUuid", "ChatMessage", script);
  return runner(context.args, context.actor, context.thisEffect, context.counters, context.ask,
    context.Item, context.ui, context.game, context.fromUuid, context.ChatMessage);
}

test("所有合集源数据均已将旧指定免疫迁移为 immunityRules", () => {
  const dataRoot = path.join(root, "data");
  const files = [];
  const collect = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) collect(fullPath);
      else if (entry.name.endsWith(".json")) files.push(fullPath);
    }
  };
  collect(dataRoot);

  assert.ok(files.length >= 109, "合集扫描范围不得小于已迁移的数据集");
  for (const file of files) {
    visit(JSON.parse(fs.readFileSync(file, "utf8")), value => {
      assert.equal(value.flags?.["xjzl-system"]?.immunities, undefined, file);
      for (const rule of value.flags?.["xjzl-system"]?.immunityRules ?? []) {
        assert.ok(normalizeImmunityRule(rule), `${file} ${value.name} 的免疫规则无效`);
      }
    });
  }
});

test("装备与药效的范围、期限和伤害免疫按原文配置", () => {
  assert.deepEqual(rules(findItem("data/armor/bottom.json", "五色袴")), [
    { kind: "exact", slugs: ["root"] },
    { kind: "manual", key: "knockback", name: "击飞", note: "依规则手动免疫击飞；状态未自动化。" }
  ]);
  assert.deepEqual(rules(findItem("data/armor/bottom.json", "湖荫裳")), [
    { kind: "exact", slugs: ["yinran"] }
  ]);

  for (const [name, slug] of [["流音帽", "deaf"], ["漆纱面巾", "blind"]]) {
    assert.deepEqual(rules(findItem("data/armor/head.json", name)), [
      { kind: "exact", slugs: [slug], durations: ["finite", "combatEnd"] }
    ]);
  }

  const ring = findItem("data/armor/ring.json", "日月戒");
  assert.deepEqual(rules(ring), [{ kind: "damage", types: ["mental"] }]);
  assert.equal(ring.effects[0].system.changes.some(change => change.key.includes("resistances.mental")), false);

  assert.deepEqual(rules(findItem("data/consumables/medicine.json", "【2025年共创】断妄汤"), "断妄汤"), [
    { kind: "range", categories: ["basic"], tiers: [1, 2] }
  ]);
  const cleansingMove = readData("data/wuxue/wanfosi.json").find(entry => entry.system.moves?.some(move => move.name === "诸法清净"));
  assert.ok(cleansingMove, "应存在诸法清净招式");
  assert.deepEqual(rules(cleansingMove, "清净"), [
    { kind: "range", categories: ["basic", "powerful", "custom"], tiers: [1, 2], relations: ["enemy"] }
  ]);
  assert.equal(cleansingMove.effects.find(effect => effect.name === "清净").duration.expiry, "combatEnd");
  for (const [itemName, effectName] of [["【2025年共创】鱼腥草", "鱼腥草"], ["普济解毒丸", "普济解毒"]]) {
    assert.deepEqual(rules(findItem("data/consumables/medicine.json", itemName), effectName), [{
      kind: "manual",
      key: "poison_quality_immunity",
      name: "铜品、凡品毒药",
      note: "只供手动判定毒药效果，不自动拦截毒药或毒素伤害。",
      consumableType: "poison",
      qualities: [0, 1]
    }]);
    assert.deepEqual(findItem("data/consumables/medicine.json", itemName).effects[0].duration, {
      value: 86400,
      units: "seconds",
      expiry: null
    });
  }
});

test("两门飞鸿踏雪共用手动规则，乌云盖雪破架时施加该状态", () => {
  const manualRule = {
    kind: "manual",
    key: "feihongtaxue_unwanted_status",
    name: "不想要的非特殊状态",
    note: "完全由玩家手动决定；手动删除状态不能撤销已结算的瞬时副作用。"
  };
  assert.deepEqual(rules(findItem("data/wuxue/emeipai.json", "霁雪飘云掌"), "飞鸿踏雪"), [manualRule]);

  const xueTuo = findItem("data/wuxue/tushou.json", "雪驼山掌");
  assert.deepEqual(rules(xueTuo, "飞鸿踏雪"), [manualRule]);
  assert.equal(xueTuo.effects.find(effect => effect.name === "飞鸿踏雪").flags["xjzl-system"].statusCategory, "custom");
  const move = xueTuo.system.moves.find(entry => entry.name === "乌云盖雪");
  const script = move.scripts.find(entry => entry.label === "被击破提示").script;
  assert.ok(script.includes("addEffect(actor, effectData)"));
  assert.doesNotThrow(() => new Function(`return async function() { ${script}\n}`));
  assert.equal(xueTuo.effects.filter(effect => effect.flags?.["xjzl-system"]?.slug === "feihongtaxue").length, 1);
  const cleanup = xueTuo.effects.find(effect => effect.name === "飞鸿踏雪·回合末清理");
  assert.deepEqual(cleanup.flags["xjzl-system"].scripts.map(entry => entry.trigger), ["turnEnd"]);
  assert.doesNotThrow(() => new Function(`return async function() { ${cleanup.flags["xjzl-system"].scripts[0].script}\n}`));
  assert.ok(script.includes('cleanupFlags.slug = "feihongtaxue_cleanup_" + applicationId'));
  const status = xueTuo.effects.find(effect => effect.name === "飞鸿踏雪");
  const moveScript = move.scripts.find(entry => entry.label === "被击破提示").script;
  assert.match(moveScript, /feihongtaxueApplicationId = applicationId/);
  assert.match(moveScript, /effectData\.duration = \{ expiry: "combatEnd" \}/);
  assert.match(status.flags["xjzl-system"].slug, /^feihongtaxue$/);
  const lifecycleSource = fs.readFileSync(path.join(root, "xjzl-system.mjs"), "utf8");
  assert.match(lifecycleSource, /Hooks\.on\("deleteCombatant", async[\s\S]*?cleanupFeihongTaxueForActor\(combatant\.actor\)/);
  assert.match(lifecycleSource, /for \(const combatant of combat\.combatants\) await cleanupFeihongTaxueForActor\(combatant\.actor\)/);
  const emeipai = findItem("data/wuxue/emeipai.json", "霁雪飘云掌");
  assert.equal(emeipai.effects.find(effect => effect.name === "飞鸿踏雪").flags["xjzl-system"].tiedToStance, true);
});

test("流失免疫由规则结算；蛊铃和青龙鳞只在成功条件满足时消费", () => {
  const earring = findItem("data/armor/earring.json", "龙凤双玉耳环");
  assert.deepEqual(rules(earring), [{ kind: "damage", types: ["liushi"], mpLoss: true }]);
  assert.deepEqual(rules(findItem("data/consumables/medicine.json", "素女玉锁丹")), [
    { kind: "damage", types: [], mpLoss: true }
  ]);

  const bell = findItem("data/armor/accessory.json", "【2025年共创】蛊铃");
  const bellScript = bell.effects[0].flags["xjzl-system"].scripts[0].script;
  assert.match(bellScript, /thisEffect\?\.parent/);
  assert.match(bellScript, /actor\.appliedEffects/);
  assert.match(bellScript, /args\.type !== "poison"/);
  assert.match(bellScript, /answer\.action !== "confirm"/);
  assert.match(bellScript, /counters\.addDetailed\("guling_successful_immunities"/);
  assert.match(bellScript, /deleteEmbeddedDocuments\("Item"/);
  assert.doesNotThrow(() => new Function(`return async function() { ${bellScript}\n}`));

  const scale = findItem("data/armor/accessory.json", "青龙鳞");
  const scaleScript = scale.effects[1].flags["xjzl-system"].scripts.find(entry => entry.label.startsWith("消耗内力")).script;
  assert.match(scaleScript, /thisEffect\?\.parent/);
  assert.match(scaleScript, /actor\.appliedEffects/);
  assert.match(scaleScript, /args\.type !== "neigong"/);
  assert.match(scaleScript, /answer\.action !== "confirm"/);
  assert.match(scaleScript, /delta: -30/);
  assert.match(scaleScript, /delta: -2/);
  assert.match(scaleScript, /args\.output\.abort = true/);
  assert.doesNotThrow(() => new Function(`return async function() { ${scaleScript}\n}`));
});

test("蛊铃并发只消费真正增加的次数，最终归零伤害不询问或扣费", async () => {
  const bell = findItem("data/armor/accessory.json", "【2025年共创】蛊铃");
  const script = bell.effects[0].flags["xjzl-system"].scripts[0].script;
  let count = 2;
  let removed = 0;
  let asks = 0;
  const item = { id: "bell", name: bell.name, effects: new Map([["effect", null]]) };
  class MockItem {}
  Object.setPrototypeOf(item, MockItem.prototype);
  const effect = { id: "effect", uuid: "Actor.a.Item.bell.ActiveEffect.effect", parent: item, disabled: false, isSuppressed: false };
  item.effects.set("effect", effect);
  const actor = {
    items: new Map([[item.id, item]]), appliedEffects: [effect],
    deleteEmbeddedDocuments: async () => { removed++; }
  };
  const counters = {
    addDetailed: async () => {
      const before = count;
      count = Math.min(3, count + 1);
      return { before, after: count };
    }
  };
  const ask = async () => { asks++; return { status: "answered", action: "confirm" }; };
  const shared = { actor, thisEffect: effect, counters, ask, Item: MockItem,
    ui: { notifications: { info() {} } }, game: {}, fromUuid: async () => null, ChatMessage: {} };
  const attacks = [0, 1].map(() => ({ type: "poison", output: { damage: 1, abort: false }, flags: {} }));
  await Promise.all(attacks.map(args => executeScript(script, { ...shared, args })));
  assert.equal(count, 3);
  assert.equal(removed, 1);
  assert.equal(attacks.filter(args => args.output.abort).length, 1);
  assert.equal(asks, 2);

  for (const [name, source, type] of [
    ["蛊铃", script, "poison"],
    ["青龙鳞", findItem("data/armor/accessory.json", "青龙鳞").effects[1].flags["xjzl-system"].scripts.find(entry => entry.label.startsWith("消耗内力")).script, "neigong"]
  ]) {
    let prompted = 0;
    const args = { type, output: { damage: 0.5, abort: false }, flags: {} };
    await executeScript(source, { ...shared, args, ask: async () => { prompted++; return { status: "answered", action: "confirm" }; } });
    assert.equal(prompted, 0, `${name} 不应为向下取整后为零的伤害弹窗`);
    assert.equal(args.output.abort, false);
  }
});

test("架招与装备免疫按生效条件注册，手动位移条目不扩大为状态免疫", async () => {
  assert.deepEqual(rules(findItem("data/wuxue/huashanpai.json", "虚寂剑法（地）"), "虚寂"),
    [{ kind: "exact", slugs: ["deaf"] }]);
  for (const [name, slug] of [["舍身夺命枪", "prone"], ["浑天棍", "root"], ["万钧护指", "prone"]]) {
    const item = findItem(name === "万钧护指" ? "data/weapons/unarmed.json" : "data/weapons/staff.json", name);
    const script = item.system.scripts.find(s => s.trigger === "passive" && s.active).script;
    for (const stanceActive of [false, true]) {
      const registered = [];
      const actor = { system: { martial: { stanceActive } }, registerImmunityRules: list => registered.push(...list) };
      await executeScript(script, { actor });
      const active = stanceActive || name === "万钧护指";
      assert.deepEqual(registered.filter(r => r.kind === "exact").flatMap(r => r.slugs), active ? [slug] : []);
      assert.ok(registered.every(r => normalizeImmunityRule(r)));
    }
  }
});

test("先天诀和至阳真经先注册常驻毒伤免疫，至阳真经保留各阶段减伤", async () => {
  for (const [file, name] of [["zhenwujiao", "《先天诀》"], ["jianghushili3", "《至阳真经》"]]) {
    const item = findItem(`data/neigong/${file}.json`, name);
    for (const level of [1, 2, 3]) {
      const { scripts } = item.system.config[`stage${level}`];
      const registered = [];
      const actor = { registerImmunityRules: list => registered.push(...list) };
      await executeScript(scripts.find(s => s.active && s.trigger === "passive" && s.script.includes("registerImmunityRules")).script, { actor });
      assert.deepEqual(registered[0], { kind: "damage", types: ["poison"] });
      assert.equal(registered.some(rule => rule.kind === "manual"), level > 1 || file === "jianghushili3");
      if (file === "jianghushili3") {
        const args = { type: "waigong", output: { damage: 40 } };
        await executeScript(scripts.find(s => s.trigger === "preTake").script, { args });
        assert.equal(args.output.damage, 40 - 10 * level);
      }
    }
  }
});

test("青龙鳞仅在确认且仍点亮、余额足够时支付一次", async () => {
  const source = findItem("data/armor/accessory.json", "青龙鳞").effects[1];
  const script = source.flags["xjzl-system"].scripts.find(s => s.label.startsWith("消耗内力")).script;
  for (const mode of ["confirm", "decline", "disabled", "short"]) {
    class Item {}
    const item = new Item();
    item.id = "scale";
    const effect = { id: "lit", uuid: "Item.scale.ActiveEffect.lit", parent: item };
    item.effects = new Map([[effect.id, effect]]);
    let paid = 0;
    const actor = {
      items: new Map([[item.id, item]]), appliedEffects: [effect],
      system: { resources: { mp: { value: 30 }, rage: { value: 2 } } },
      changeResources: async deltas => {
        paid++;
        assert.deepEqual(deltas, { "system.resources.mp.value": { delta: -30 }, "system.resources.rage.value": { delta: -2 } });
        return { changes: Object.entries(deltas).map(([path, { delta }]) => ({ path, delta })) };
      }
    };
    const ask = async () => {
      if (mode === "disabled") effect.disabled = true;
      if (mode === "short") actor.system.resources.mp.value = 29;
      return { status: "answered", action: mode === "decline" ? "decline" : "confirm" };
    };
    const args = { type: "neigong", output: { damage: 21, abort: false } };
    const context = { args, actor, Item, thisEffect: effect, ask, ui: { notifications: { info() {}, warn() {} } } };
    await executeScript(script, context);
    await executeScript(script, context);
    assert.equal(paid, mode === "confirm" ? 1 : 0);
    assert.equal(args.output.abort, mode === "confirm");
    assert.equal(args.output.damage, mode === "confirm" ? 0 : 21);
  }
});

test("飞鸿回合末只清理对应施加实例，并释放新旧标记", async () => {
  const item = findItem("data/wuxue/tushou.json", "雪驼山掌");
  const script = item.effects.find(effect => effect.name === "飞鸿踏雪·回合末清理")
    .flags["xjzl-system"].scripts.find(entry => entry.trigger === "turnEnd").script;
  let released = 0;
  const marker = targetApplicationId => ({
    getFlag: (_scope, key) => ({ targetActorUuid: "Actor.target", targetEffectId: "same-id", targetApplicationId })[key],
    delete: async () => { released++; }
  });
  let removed = 0;
  const refreshedEffect = {
    id: "same-id",
    getFlag: (_scope, key) => ({ slug: "feihongtaxue", feihongtaxueApplicationId: "new-app" })[key]
  };
  const target = { effects: new Map([["same-id", refreshedEffect]]) };
  const removeEffect = async (actor, id) => {
    assert.equal(actor, target);
    assert.equal(id, refreshedEffect.id);
    removed++;
  };
  const context = {
    game: { xjzl: { api: { effects: { removeEffect } } } },
    fromUuid: async () => target
  };
  await executeScript(script, { ...context, thisEffect: marker("old-app") });
  assert.equal(removed, 0);
  await executeScript(script, { ...context, thisEffect: marker("new-app") });
  assert.equal(removed, 1);
  assert.equal(released, 2);
});
