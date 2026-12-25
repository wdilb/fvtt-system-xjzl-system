import test from "node:test";
import assert from "node:assert/strict";
import { XJZLContainerTransactionManager as Transactions } from "../module/managers/container-transaction-manager.mjs";

globalThis.Actor = class {};
globalThis.game = { users: { get: id => ({ id, isGM: !id.startsWith("player") }) } };
globalThis.Hooks = { on() {} };
globalThis.ActiveEffect = class {};
class ActorSheetV2 {
  _onDrop(_event, data) { return data; }
}
globalThis.foundry = {
  data: { fields: {} },
  abstract: { TypeDataModel: class {} },
  applications: {
    handlebars: {},
    sheets: { ActorSheetV2 },
    api: { ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base }
  },
  utils: { deepClone: structuredClone }
};
const { XJZLCharacterSheet } = await import("../module/sheets/character-sheet.mjs");
const { XJZLLootWorkbenchSheet } = await import("../module/sheets/loot-workbench-sheet.mjs");

function setup(operationId) {
  const node = Object.assign(new Actor(), {
    type: "container", uuid: "Actor.storage", system: { currency: 100, mode: "storage", isOpen: true },
    testUserPermission: () => true,
    async update(data) { this.system.currency = data["system.currency"]; }
  });
  const actor = Object.assign(new Actor(), {
    type: "character", uuid: "Actor.hero", system: { resources: { silver: 0 } },
    testUserPermission: () => true,
    async changeResources(data) { this.system.resources.silver = data["system.resources.silver"]; }
  });
  globalThis.fromUuid = async uuid => uuid === node.uuid ? node : actor;
  const request = { action: "currencyTransfer", direction: "take", amount: 10, operationId,
    actorUuid: actor.uuid, containerUuid: node.uuid };
  let broadcasts = 0;
  return {
    actor, node, broadcasts: () => broadcasts,
    submit: (changes = {}, user = "gm") => Transactions.executeAsGM({ ...request, ...changes }, user, () => broadcasts++)
  };
}

test("并发与完成后重放只提交并通知一次，结果彼此隔离", async () => {
  const { submit, actor, node, broadcasts } = setup("replay");
  const results = await Promise.all(Array.from({ length: 10 }, () => submit()));
  results[0].amount = 42;
  assert.equal(results[1].amount, 10);
  assert.equal((await submit()).amount, 10);
  assert.equal(node.system.currency, 90);
  assert.equal(actor.system.resources.silver, 10);
  assert.equal(broadcasts(), 1);
});

test("进行中和已完成的操作拒绝同 ID 不同内容，不同发起人互不干扰", async () => {
  const { submit, node } = setup("conflict");
  const first = submit();
  await assert.rejects(submit({ amount: 1 }), { code: "OPERATION_CONFLICT" });
  await first;
  await assert.rejects(submit({ direction: "deposit" }), { code: "OPERATION_CONFLICT" });
  await submit({}, "other");
  assert.equal(node.system.currency, 80);
});

test("失败释放占位并回滚银两，重试与其他操作仍按文档串行", async () => {
  const { submit, actor, node } = setup("retry");
  const original = actor.changeResources;
  actor.changeResources = async () => { throw Error("写入失败"); };
  const failed = await Promise.allSettled([submit(), submit()]);
  assert.ok(failed.every(result => result.reason?.message === "写入失败"));
  assert.equal(node.system.currency, 100);
  actor.changeResources = original;
  await Promise.all([submit(), submit({ operationId: "second" })]);
  assert.equal(node.system.currency, 80);
  assert.equal(actor.system.resources.silver, 20);
});

test("过期的需求超时空结果同样去重", async () => {
  const { submit, broadcasts } = setup("timeout");
  const request = { action: "needTimeout", needId: "expired" };
  assert.equal(await submit(request), null);
  assert.equal(await submit(request), null);
  assert.equal(broadcasts(), 1);
});

test("两名玩家同 ID 争取仓库最后一笔银两，只允许一人成功", async () => {
  const { submit, actor, node, broadcasts } = setup("last");
  const second = Object.assign(new Actor(), actor, { uuid: "Actor.other", system: { resources: { silver: 0 } } });
  const documents = new Map([actor, second, node].map(doc => [doc.uuid, doc]));
  globalThis.fromUuid = async uuid => documents.get(uuid);
  const results = await Promise.allSettled([
    submit({ amount: 100 }, "player1"),
    submit({ amount: 100, actorUuid: second.uuid }, "player2")
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.find(result => result.status === "rejected").reason.code, "INSUFFICIENT_NODE_CURRENCY");
  assert.equal(node.system.currency, 0);
  assert.equal(actor.system.resources.silver + second.system.resources.silver, 100);
  assert.equal(broadcasts(), 1);
});

test("入锁后重新核验仓库所有权，已撤权的请求不得写入或广播", async () => {
  const { submit, actor, node, broadcasts } = setup("revoked");
  let ownerChecks = 0;
  node.testUserPermission = (_, level) => level === "OBSERVER" || ++ownerChecks === 1;
  await assert.rejects(submit({}, "player1"), { code: "NO_STORAGE_PERMISSION" });
  assert.equal(ownerChecks, 2);
  assert.equal(node.system.currency, 100);
  assert.equal(actor.system.resources.silver, 0);
  assert.equal(broadcasts(), 0);
});


test("角色卡两个入口都拒绝旧物资载荷，普通外部物品仍交给父类", async () => {
  const sheet = new XJZLCharacterSheet();
  sheet.actor = { uuid: "Actor.hero", isOwner: true };
  const item = { type: "Item", uuid: "Actor.storage.Item.herb" };
  const legacy = { ...item, xjzlSource: "container" };
  const drag = data => ({ preventDefault() {}, dataTransfer: { getData: () => JSON.stringify(data) } });
  assert.equal(await sheet._onDrop(drag(legacy)), false);
  assert.equal(await sheet._onDropItem(drag(legacy), legacy), false);
  assert.deepEqual(await sheet._onDrop(drag(item)), item);
});

test("工作台连续点击只发送一次，通信失败和渲染结束后均允许重新提交", async () => {
  const { installSocketClient } = await import("../module/socket-client.mjs");
  const sheet = new XJZLLootWorkbenchSheet();
  sheet.document = { uuid: "Actor.storage" };
  sheet._selectedActorUuid = "Actor.hero";
  game.actors = [{ type: "character", uuid: sheet._selectedActorUuid, isOwner: true }];
  globalThis.canvas = { tokens: { controlled: [] } };
  let sequence = 0;
  foundry.utils.randomID = () => String(++sequence);
  const requests = [];
  installSocketClient({
    executeAsUser: assert.fail,
    async executeAsGM(handler, request) {
      assert.equal(handler, "executeContainerTransaction");
      requests.push(request);
      if (requests.length === 1) throw Error("通信失败");
      return { ok: true };
    }
  }, new Set());
  const click = () => sheet._onLootAll({ preventDefault() {} });
  const rendering = Promise.withResolvers();
  const finish = Promise.withResolvers();
  sheet.render = () => { rendering.resolve(); return finish.promise; };
  await assert.rejects(click(), { message: "通信失败" });
  const first = click();
  await click();
  await rendering.promise;
  await click();
  assert.equal(requests.length, 2);
  finish.resolve();
  await first;
  await click();
  assert.deepEqual(requests, ["1", "2", "3"].map(operationId => ({
    action: "lootAll", containerUuid: "Actor.storage", actorUuid: "Actor.hero", operationId
  })));
});

test("商铺拒绝直接存取银两，提示不否定正常买卖", async () => {
  const { submit, node, broadcasts } = setup("shopCurrency");
  node.system.mode = "shop";
  await assert.rejects(submit({}, "player1"), {
    code: "ACTION_NOT_ALLOWED", message: "此节点不支持直接存取银两。"
  });
  assert.equal(broadcasts(), 0);
  assert.equal(node.system.currency, 100);
});

test("角色卡图片选择器按默认头像或指定路径回写，保留浏览结果", async t => {
  const sheet = new XJZLCharacterSheet();
  const updates = [];
  sheet.document = { img: "a", icon: "b", update: patch => updates.push(patch) };
  t.after(() => {
    delete foundry.applications.apps;
    delete foundry.utils.getProperty;
  });
  foundry.utils.getProperty = (doc, key) => doc[key];
  foundry.applications.apps = { FilePicker: class {
    constructor(options) { this.options = options; }
    browse() {
      assert.equal(this.options.type, "image");
      this.options.callback("chosen");
      return this.options.current;
    }
  } };
  assert.equal(await sheet._onEditImage(null, { dataset: {} }), "a");
  assert.equal(await sheet._onEditImage(null, { dataset: { edit: "icon" } }), "b");
  assert.deepEqual(updates, [{ img: "chosen" }, { icon: "chosen" }]);
});
