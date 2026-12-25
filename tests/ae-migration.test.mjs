import test from "node:test";
import assert from "node:assert/strict";
import { runAEMigrationsIfNeeded } from "../module/migration/ae-migration.mjs";

test("活动 GM 迁移部分失败不推进版本，重试只更新剩余合成文档", async () => {
  let version = 0;
  let failures = 0;
  let attempts = 0;
  const effect = id => ({
    _source: { _id: id, transfer: false, showIcon: 1 },
    async update(data) {
      attempts++;
      if (id === "delta" && attempts === 2) throw Error("模拟中断");
      Object.assign(this._source, data);
    }
  });
  const world = effect("world");
  const delta = effect("delta");
  const token = { actorLink: false, uuid: "Scene.s.Token.t", _source: { delta: { effects: [delta._source] } },
    actor: { effects: new Map([["delta", delta]]) } };
  globalThis.foundry = { utils: { deepClone: structuredClone } };
  globalThis.ui = { notifications: { error() { failures++; }, info() {} } };
  globalThis.game = {
    user: { isGM: true }, users: { activeGM: { isSelf: false } },
    actors: [{ effects: [world], items: [] }], items: [], scenes: [{ tokens: [token] }],
    settings: { get: () => version, set: async (system, key, value) => { version = value; } }
  };
  await runAEMigrationsIfNeeded();
  assert.equal(attempts, 0);
  game.users.activeGM.isSelf = true;
  await runAEMigrationsIfNeeded();
  assert.equal(version, 0);
  assert.equal(failures, 1);
  assert.equal(world._source.showIcon, 2);
  await runAEMigrationsIfNeeded();
  assert.equal(version, 1);
  assert.equal(delta._source.showIcon, 2);
  await runAEMigrationsIfNeeded();
  assert.equal(attempts, 3);
});
