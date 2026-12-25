import test from "node:test";
import assert from "node:assert/strict";
import { parseBackgroundAssets, grantAndTrack, revokeBackgroundGrants } from "../module/utils/background-assets.mjs";
import { registerAssetHooks } from "../module/hooks/documents.mjs";

test("背景资产保留货币换算、数量、来源身份和回收下限", async () => {
  const parsed = parseBackgroundAssets("3两黄金，2两白银，药丸*3、衣物");
  assert.deepEqual(parsed, { silver: 32, items: [{ name: "药丸", quantity: 3 }, { name: "衣物", quantity: 1 }] });
  globalThis.foundry = { utils: { deepClone: structuredClone, setProperty: (obj, path, value) => { obj[path] = value; } } };
  const actor = {
    system: { resources: { silver: 0 } },
    items: ["background", "grantToken", "else"].map(id => ({ id, getFlag: () => id })),
    async update(data) { this.system.resources.silver = data["system.resources.silver"]; },
    async createEmbeddedDocuments(type, data) { this.created = data; },
    async deleteEmbeddedDocuments(type, ids) { this.removed = ids; }
  };
  const itemData = { system: { quantity: 1 } };
  await grantAndTrack(actor, [{ itemData, quantity: 3, found: true }], 32, "background");
  assert.equal(actor.created[0].system.quantity, 3);
  assert.equal(itemData.system.quantity, 1);
  assert.equal(actor.created[0]["flags.xjzl-system.grantedByBackground"], "background");
  assert.equal(actor.system.resources.silver, 32);
  await revokeBackgroundGrants(actor, "background", 40, "grantToken");
  assert.deepEqual(actor.removed, ["background", "grantToken"]);
  assert.equal(actor.system.resources.silver, 0);
});

test("向导生成的身世及门派不再由钩子重复发放", async () => {
  const hooks = new Map();
  globalThis.Hooks = { on: (name, handler) => hooks.set(name, handler) };
  globalThis.game = { user: { id: "user" } };
  globalThis.foundry = { utils: { getProperty: () => "emeipai" } };
  registerAssetHooks();
  const actor = { type: "character", getFlag: (_, key) => key === "_wizardActive" };
  await hooks.get("createItem")({ type: "background", parent: actor, getFlag: (_, key) => key === "_wizardCreated" }, {}, "user");
  await hooks.get("updateActor")(actor, {}, {}, "user");
});
