import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SourceTextModule, SyntheticModule } from "node:vm";
import * as cultivation from "../module/utils/cultivation.mjs";

globalThis.foundry = { applications: { handlebars: {} } };
globalThis.Item = class {};
globalThis.ui = { notifications: { info() {}, warn(text) { throw Error(text); } } };

// 运行真实 Item 方法，隔离与修炼无关的 Foundry 画布和应用依赖。
const source = readFileSync(new URL("../module/documents/item.mjs", import.meta.url), "utf8");
const itemModule = new SourceTextModule(source);
await itemModule.link(specifier => {
  const bindings = [...source.matchAll(/import\s*\{([^{}]+)\}\s*from "([^"]+)"/g)]
    .filter(match => match[2] === specifier)
    .flatMap(match => match[1].split(",").map(name => name.trim()));
  return new SyntheticModule(bindings, function () {
    for (const name of bindings) this.setExport(name, specifier.endsWith("/cultivation.mjs") ? cultivation[name] : undefined);
  });
});
await itemModule.evaluate();

function fixture(type = "neigong", field = null) {
  const actor = {
    system: { cultivation: { general: 60, neigong: 30, wuxue: 30, arts: 30 } },
    async update(data) {
      for (const [path, value] of Object.entries(data)) this.system.cultivation[path.split(".").at(-1)] = value;
    }
  };
  const row = { id: "a", xpInvested: 0, sourceBreakdown: { general: 0, specific: 0 },
    progress: { absoluteMax: 50, max: 50 }, progressData: { absoluteMax: 50 } };
  const data = field ? { [field]: [row] } : row;
  const system = Object.create(data, { toObject: { value: () => structuredClone(data) } });
  return Object.assign(new itemModule.namespace.XJZLItem(), {
    type, actor, system,
    async update(updates, options) {
      if (type === "art_book") assert.equal(options.diff, false);
      for (const [path, value] of Object.entries(updates)) data[path.slice(7)] = value;
    }
  });
}

for (const [type, name, field, pool] of [
  ["neigong", "Neigong", null, "neigong"], ["wuxue", "Move", "moves", "wuxue"], ["art_book", "Art", "chapters", "arts"]
]) {
  test(type + " 专属优先、溢出裁剪、通用优先返还与手动分摊", async () => {
    const item = fixture(type, field);
    const args = field ? ["a"] : [];
    const read = () => field ? item.system[field][0] : item.system;
    await item["invest" + name](...args, "90");
    assert.equal(read().xpInvested, 50);
    assert.deepEqual(read().sourceBreakdown, { general: 20, specific: 30 });
    assert.equal(item.actor.system.cultivation[pool], 0);
    await item["refund" + name](...args, 22);
    assert.deepEqual(read().sourceBreakdown, { general: 0, specific: 28 });
    await item["invest" + name](...args, { general: 3, specific: 1 });
    await item["refund" + name](...args, { general: 3, specific: 29 });
    assert.equal(read().xpInvested, 0);
    assert.equal(item.actor.system.cultivation.general, 60);
    assert.equal(item.actor.system.cultivation[pool], 30);
  });
}

test("物品更新拒绝或取消时恢复余额", async () => {
  for (const cancel of [false, true]) {
    const item = fixture();
    item.update = async () => { if (!cancel) throw Error("写入失败"); };
    await assert.rejects(item.investNeigong(20));
    assert.equal(item.actor.system.cultivation.neigong, 30);
  }
});

test("物品已写入后报错不重复返还；外部余额变化不覆盖", async () => {
  const item = fixture();
  const original = item.update;
  item.update = async data => { await original(data); throw Error("后效异常"); };
  await assert.rejects(item.investNeigong(20), /核对/);
  assert.equal(item.actor.system.cultivation.neigong, 10);
  item.update = async () => { item.actor.system.cultivation.neigong = 7; throw Error("外部变更"); };
  await assert.rejects(item.investNeigong(5), /核对/);
  assert.equal(item.actor.system.cultivation.neigong, 7);
});

test("余额取消写入时不改物品，同角色并发操作互斥", async () => {
  const item = fixture();
  const first = item.investNeigong(10);
  await assert.rejects(item.investNeigong(5), /正在结算/);
  await first;
  item.actor.update = async () => undefined;
  await assert.rejects(item.refundNeigong(3), /未生效/);
  assert.equal(item.system.xpInvested, 10);
});
