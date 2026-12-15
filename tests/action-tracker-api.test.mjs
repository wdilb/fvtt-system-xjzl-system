import assert from "node:assert/strict";
import test from "node:test";

globalThis.foundry = {
  applications: {
    api: {
      ApplicationV2: class ApplicationV2 {},
      HandlebarsApplicationMixin: Base => Base
    }
  }
};

let enabled = true;
globalThis.game = { settings: { get: () => enabled } };
const { ActionTracker } = await import("../module/applications/action-tracker.mjs");

test("动作读取只返回四类布尔状态并修复缺省值", () => {
  const actor = { isOwner: true, getFlag: () => ({ major: false, reaction: "bad", extra: false }) };
  assert.deepEqual(ActionTracker.getActions(actor), { major: false, minor: true, reaction: true, swift: true });
  assert.equal(ActionTracker.getActions({ ...actor, isOwner: false }), null);
  enabled = false;
  assert.equal(ActionTracker.getActions(actor), null);
  enabled = true;
});

test("动作切换沿用 Actor 权限并拒绝非法状态", async () => {
  const writes = [];
  const actor = {
    isOwner: true,
    getFlag: () => ({ major: true }),
    setFlag: async (...args) => writes.push(args)
  };
  await ActionTracker.setAction(actor, "major", false);
  assert.deepEqual(writes, [["xjzl-system", "actions.major", false]]);
  await assert.rejects(ActionTracker.setAction(actor, "unknown", true), /无效的动作状态参数/);
  await assert.rejects(ActionTracker.setAction({ ...actor, isOwner: false }, "major", true), /无权修改/);
});

test("呈现接管可以释放并恢复原窗口刷新路径", () => {
  let renders = 0;
  let closes = 0;
  const actor = { isOwner: true, getFlag: () => ({ major: false }) };
  globalThis.canvas = { tokens: { controlled: [{actor}] } };
  ActionTracker.instance = { render: () => renders++, close: () => closes++ };
  ActionTracker.debouncedRefresh = () => ActionTracker.refreshUI();
  assert.equal(ActionTracker.setPresentationOwner("xjzl-token-hud:player-hud"), true);
  assert.equal(ActionTracker.setPresentationOwner("xjzl-token-hud:player-hud"), true);
  assert.equal(ActionTracker.setPresentationOwner("other"), false);
  assert.equal(closes, 1);
  assert.equal(renders, 0);
  assert.equal(ActionTracker.setPresentationOwner(null), true);
  assert.equal(renders, 1);
  assert.equal(ActionTracker.currentActor, actor);
  assert.equal(ActionTracker.presentationOwner, null);
});

test("接管期间仍能消费和恢复动作，容器不参与", async () => {
  const actor = {
    isOwner: true, getFlag: () => actor.actions,
    setFlag: async (scope, key, value) => { actor.actions = value; }
  };
  ActionTracker.setPresentationOwner("hud");
  await ActionTracker.consumeAction(actor, "charge");
  assert.deepEqual(ActionTracker.getActions(actor), {major: false, minor: false, reaction: true, swift: true});
  await ActionTracker.resetActions(actor);
  assert.equal(ActionTracker.getActions(actor).major, true);
  const container = {...actor, type: "container"};
  assert.equal(ActionTracker.getActions(container), null);
  await assert.rejects(ActionTracker.setAction(container, "major", true), /无权修改/);
  ActionTracker.setPresentationOwner(null);
});
