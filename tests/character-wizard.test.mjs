import test from "node:test";
import assert from "node:assert/strict";

globalThis.foundry = {
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: Base => Base,
    DialogV2: { confirm: async () => true } } },
  utils: { randomID: () => "id", deepClone: structuredClone }
};
globalThis.game = { i18n: { localize: key => key } };
globalThis.ui = { notifications: { info() {}, success() {} } };
const { XJZLCharacterWizardApp } = await import("../module/applications/character-wizard.mjs");

function setup(failure) {
  const events = [];
  const actor = {
    items: [{ id: "old" }], system: {}, sheet: { render() { events.push("render"); } },
    async deleteEmbeddedDocuments(type, ids) { assert.deepEqual(ids, ["old"]); events.push("delete"); },
    async setFlag(scope, key, value) { this[key] = value; events.push("set"); },
    async unsetFlag(scope, key) { delete this[key]; events.push("unset"); },
    async update(data) {
      assert.equal(data.name, "侠客");
      events.push("update");
      if (failure === "update") throw Error(failure);
    },
    async createEmbeddedDocuments(type, data) {
      assert.deepEqual(data, [{ type: "personality" }]);
      events.push("create");
      if (failure === "create") throw Error(failure);
    }
  };
  const wizard = Object.assign(Object.create(XJZLCharacterWizardApp.prototype), {
    actor, _onRefreshBudget() {}, _onRefreshShoppingBudget() {}, close() {},
    wizardData: { info: { name: "侠客" }, budget: {}, shopping: { items: [] },
      assembly: { items: [] }, origins: { personality: { type: "personality" } } }
  });
  if (failure === "plan") wizard._buildCharacterPlan = () => { throw Error("plan"); };
  return { actor, wizard, events, finish: () => wizard._onFinishWizard({ preventDefault() {} }) };
}

test("向导重复点击只执行一次重建", async () => {
  const { events, finish } = setup();
  await Promise.all([finish(), finish()]);
  assert.deepEqual(events, ["delete", "set", "update", "create", "unset", "render"]);
});

for (const phase of ["plan", "update", "create"]) {
  test("向导失败清理临时状态 " + phase, async () => {
    const { actor, events, wizard, finish } = setup(phase);
    await assert.rejects(finish(), { message: phase });
    assert.equal(wizard._finishing, false);
    assert.equal(actor._wizardActive, undefined);
    if (phase === "plan") assert.deepEqual(events, []);
    else assert.equal(events.at(-1), "unset");
  });
}
