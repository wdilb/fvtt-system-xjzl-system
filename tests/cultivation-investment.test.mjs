import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SourceTextModule, SyntheticModule } from "node:vm";
import * as cultivation from "../module/utils/cultivation.mjs";
import { installSocketClient } from "../module/socket-client.mjs";

globalThis.game = { i18n: { localize: key => key } };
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
      // Foundry V14 会原地补入文档 ID，但不会把它写入修为池。
      data._id = "actor-id";
      for (const [path, value] of Object.entries(data)) {
        if (path !== "_id") this.system.cultivation[path.split(".").at(-1)] = value;
      }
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
  test(type + " 投入与返还拒绝负数分摊，不改余额或进度", async () => {
    const item = fixture(type, field);
    const args = field ? ["a"] : [];
    await item["invest" + name](...args, { general: 10, specific: 10 });
    const before = item.system.toObject();
    const balances = structuredClone(item.actor.system.cultivation);
    for (const action of ["invest", "refund"]) {
      for (const amount of [{ general: 6, specific: -5 }, { general: -5, specific: 6 }, -1, 0.5,
        { general: Number.MAX_SAFE_INTEGER, specific: Number.MAX_SAFE_INTEGER }]) {
        await assert.rejects(item[action + name](...args, amount), /InvalidAmount/);
        assert.deepEqual(item.system.toObject(), before);
        assert.deepEqual(item.actor.system.cultivation, balances);
      }
    }
  });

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
    await assert.rejects(item.investNeigong(20), cancel ? /写入后不一致/ : /^Error: 写入失败$/);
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

test("活动 GM 校验请求人及数量，同一角色同时投入只提交一次", async t => {
  const item = fixture("wuxue", "moves");
  Object.assign(item.actor, {
    documentName: "Actor", items: new Map([["book", item]]),
    testUserPermission: (user, level) => user.id !== "other" && level === "OWNER"
  });
  game.users = { activeGM: { isSelf: true }, get: id => ({ id, active: true }) };
  globalThis.fromUuid = async () => item.actor;
  t.after(() => { delete game.users; delete globalThis.fromUuid; });
  const request = { actorUuid: "Actor.a", itemId: "book", action: "invest", rowId: "a", amount: 10 };
  await assert.rejects(cultivation.executeCultivation(request, "other"), /无效/);
  await assert.rejects(cultivation.executeCultivation({ ...request, amount: { general: 6, specific: -5 } }, "p"), /无效/);
  const overflow = { general: Number.MAX_SAFE_INTEGER, specific: 1 };
  await assert.rejects(cultivation.executeCultivation({ ...request, amount: overflow }, "p"), /无效/);
  const [first, second] = await Promise.allSettled(["p", "q"].map(id => cultivation.executeCultivation(request, id)));
  assert.equal(first.value[0].level, "info");
  assert.match(second.reason.message, /正在结算/);
  assert.equal(item.actor.system.cultivation.wuxue, 20);
  assert.equal(item.system.moves[0].xpInvested, 10);
  await cultivation.executeCultivation({ ...request, action: "refund" }, "q");
  assert.equal(item.actor.system.cultivation.wuxue, 30);
  assert.equal(item.system.moves[0].xpInvested, 0);
});

test("委托超时释放本地锁，不重试、不本地扣款，忽略迟到的回执", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const item = fixture();
  game.users = { activeGM: { isSelf: false } };
  const errors = [];
  ui.notifications.error = message => errors.push(message);
  t.after(() => { delete game.users; delete ui.notifications.error; });
  const info = t.mock.method(ui.notifications, "info");
  const pending = [];
  installSocketClient({
    executeAsGM() { return new Promise(resolve => pending.push(resolve)); },
    async executeAsUser() { assert.fail(); }
  }, new Set(["cultivation"]));
  const first = item.investNeigong(10);
  t.mock.timers.tick(30_000);
  await assert.rejects(first, /Timeout/);
  assert.deepEqual(errors, ["XJZL.Cultivation.Timeout"]);
  assert.equal(pending.length, 1);
  assert.equal(item.actor.system.cultivation.neigong, 30);
  assert.equal(item.system.xpInvested, 0);

  const second = item.investNeigong(5);
  pending[0]({ ok: true, notices: [{ level: "info", message: "迟到回执" }] });
  await assert.rejects(item.investNeigong(5), /正在结算/);
  pending[1]({ ok: true, notices: [] });
  await second;
  assert.equal(info.mock.callCount(), 0);
});

test("玩家委托期间防连点，GM 离线时仅单一在线拥有者可本地结算", async t => {
  const item = fixture();
  game.users = { activeGM: { isSelf: false } };
  t.after(() => { delete game.users; });
  installSocketClient({
    async executeAsGM(name, request) {
      assert.equal(name, "cultivation");
      assert.equal(request.action, "invest");
      return { ok: true, notices: [] };
    },
    async executeAsUser() { assert.fail(); }
  }, new Set(["cultivation"]));
  const first = item.investNeigong(10);
  await assert.rejects(item.investNeigong(10), /正在结算/);
  await first;
  game.users = [{ active: true, isSelf: false }];
  item.actor.testUserPermission = () => true;
  await assert.rejects(item.investNeigong(10), /NeedGM/);
  assert.equal(item.actor.system.cultivation.neigong, 30);
  game.users = [];
  await item.investNeigong(10);
  assert.equal(item.actor.system.cultivation.neigong, 20);
});
