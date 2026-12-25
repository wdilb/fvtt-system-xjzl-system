import test from "node:test";
import assert from "node:assert/strict";
import { XJZLContainerTransactionManager as Transactions } from "../module/managers/container-transaction-manager.mjs";

globalThis.Actor = class {};
globalThis.game = { users: { get: id => ({ id, isGM: !id.startsWith("player") }) } };
globalThis.foundry = { utils: { deepClone: structuredClone } };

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
