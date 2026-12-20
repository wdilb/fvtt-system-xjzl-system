import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const items = readdirSync("data", { recursive: true })
  .filter(path => path.endsWith(".json"))
  .flatMap(path => Object.values(JSON.parse(readFileSync("data/" + path, "utf8"))));
const burns = items.flatMap(item => item.effects?.filter(e => e.name === "引燃") ?? []);
const moveOf = name => items.flatMap(item => item.system?.moves ?? []).find(move => move.name === name);

test("各来源引燃共用非叠层规则，每回合一次火伤，每五回合一次损毁提示", async () => {
  assert.equal(burns.length, 8);
  for (const burn of burns) {
    const flags = burn.flags["xjzl-system"];
    assert.equal(flags.slug, "yinran");
    assert.equal(flags.stackable, false);
    assert.deepEqual(burn.system.changes, []);
    assert.equal(burn.duration, undefined);
    assert.deepEqual(flags.scripts.map(s => s.trigger), ["turnStart"]);
    const run = new AsyncFunction("actor", "counters", "ChatMessage", flags.scripts[0].script);
    let ticks = 0;
    const hits = [], messages = [];
    for (let i = 1; i <= 10; i++) {
      await run({ applyDamage: data => hits.push(data) }, { add: () => ++ticks },
        { create: m => messages.push(m), getSpeaker: () => ({}) });
      assert.equal(hits.length, i);
      assert.deepEqual(hits.at(-1), { amount: 10, type: "fire", source: "dot" });
      assert.equal(messages.length, Math.floor(i / 5));
    }
  }
});

test("猛火油柜各等级检定失败全伤并引燃，成功仅半伤", async () => {
  const move = moveOf("猛火油柜");
  const run = new AsyncFunction("actor", "args", "move", "thisItem", "Macros",
    move.scripts.find(s => s.trigger === "hit").script);
  const item = { uuid: "Item.fire", effects: { getName: () => ({ toObject: () => structuredClone(burns[0]) }) } };
  for (const level of [1, 2, 3]) {
    let save;
    await run({}, { target: {}, move }, { computedLevel: level }, item, { requestSave: data => { save = data; } });
    assert.equal(save.type, "qinggong");
    assert.equal(save.dc, 15 + level * 2);
    assert.equal(save.damageOnFail.value, 20 + level * 20);
    assert.equal(save.damageOnFail.type, "fire");
    assert.deepEqual(save.damageOnSuccess, { ...save.damageOnFail, value: save.damageOnFail.value / 2 });
    assert.equal(save.onFail.flags["xjzl-system"].slug, "yinran");
    assert.equal(save.onFail.origin, item.uuid);
    assert.equal(save.onSuccess, undefined);
  }
});

test("风林火山对其他来源的引燃增伤一次", async () => {
  const run = new AsyncFunction("args", "ui", moveOf("风林火山").scripts.find(s => s.trigger === "preDamage").script);
  for (const slug of ["yinran", "daomu"]) {
    const args = { target: { effects: [{ getFlag: () => slug }] }, config: { amount: 30 } };
    await run(args, { notifications: { info() {} } });
    assert.equal(args.config.amount, slug === "yinran" ? 50 : 30);
  }
});
test("钻木取火未施加成功时不提示引燃，成功时只提示一次", async () => {
  const run = new AsyncFunction("args", "thisItem", "game", "ui",
    moveOf("钻木取火").scripts.find(s => s.trigger === "hit").script);
  const args = { isHit: true, target: { effects: [{ getFlag: () => "daomu" }] } };
  const item = { uuid: "Item.fire", effects: { getName: () => ({ toObject: () => structuredClone(burns[0]) }) } };
  for (const applied of [undefined, burns[0]]) {
    const messages = [];
    const game = { xjzl: { api: { effects: { addEffect: () => applied } } } };
    await run(args, item, game, { notifications: { info: text => messages.push(text) } });
    assert.equal(messages.length, applied ? 1 : 0);
  }
});
