import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SourceTextModule, SyntheticModule } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));
const messageMap = new Map();
const actors = new Map();
const byUuid = new Map();
globalThis.foundry = {
  applications: { handlebars: { renderTemplate: async () => "" } }
};
globalThis.game = {
  user: { id: "player-a", isGM: false },
  users: { activeGM: { id: "gm" }, get: () => null },
  messages: { get: id => messageMap.get(id), get contents() { return [...messageMap.values()]; } },
  actors: { get: id => actors.get(id), tokens: {} },
  i18n: { localize: key => key }
};
globalThis.fromUuid = async uuid => byUuid.get(uuid) || null;
globalThis.ui = { notifications: { warn() {}, error() {}, info() {} } };

const stubs = new Map([
  [resolve(root, "module/data/common.mjs"), { SCRIPT_TRIGGERS: {} }],
  [resolve(root, "module/utils/macros.mjs"), {
    XJZLMacros: {}, buildCreatureSaveOutcome() {}, buildCreatureContestOutcome() {}, buildCreatureEffectConfigs() {}
  }],
  [resolve(root, "module/utils/utils.mjs"), {
    injectCastActionArgs() {}, injectWeaponArg() {}, normalizeCastAction: value => value, rollDisabilityTable() {}
  }],
  [resolve(root, "module/managers/active-effect-manager.mjs"), { ActiveEffectManager: {} }],
  [resolve(root, "module/socket.mjs"), { xjzlSocket: { executeAsUser: async () => true }, isContestOutcomeRunning: () => false, registerContestOutcomeExecutor() {}, registerContestOutcomeCardRefresher() {}, registerChatResolutionActivityChecker() {} }]
]);
const modules = new Map();
function loadModule(path) {
  if (modules.has(path)) return modules.get(path);
  const exports = stubs.get(path);
  const module = exports
    ? new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { identifier: path })
    : new SourceTextModule(readFileSync(path, "utf8"), { identifier: path });
  modules.set(path, module);
  return module;
}
async function importModule(path) {
  const module = loadModule(resolve(root, path));
  if (module.status === "unlinked") {
    await module.link((specifier, parent) => loadModule(resolve(dirname(parent.identifier), specifier)));
  }
  await module.evaluate();
  return module.namespace;
}
const { ChatCardManager } = await importModule("module/managers/chat-manager.mjs");

function actor(uuid, name, isOwner) {
  const value = { uuid, name, isOwner, hasPlayerOwner: true, ownership: { default: 0, "player-a": 3 }, system: {} };
  byUuid.set(uuid, value);
  actors.set(name, value);
  return value;
}

function card(id, flags, content, author = "player-a") {
  return { id, author, visible: true, content: `<div class="xjzl-chat-card">${content}</div>`, flags: { "xjzl-system": flags } };
}

test("豁免请求只向目标拥有者公开安全摘要与预设操作", async () => {
  const target = actor("Actor.target", "目标甲", true);
  const source = actor("Actor.source", "来源乙", false);
  const message = card("save-1", { type: "save-request", targetUuid: target.uuid, attackerUuid: source.uuid, dc: 20 }, '<button data-action="rollSave">');
  messageMap.set(message.id, message);

  const snapshot = await ChatCardManager.getSharedAction(message.id);
  assert.equal(snapshot.targetNames[0], "目标甲");
  assert.equal(snapshot.sourceName, "来源乙");
  assert.equal(snapshot.actions.length, 3);
  assert.equal("flags" in snapshot, false);
  assert.equal("content" in snapshot, false);

  target.isOwner = false;
  assert.equal(await ChatCardManager.getSharedAction(message.id), null);
  target.isOwner = true;
  target.ownership.otherPlayer = 3;
  assert.equal(await ChatCardManager.getSharedAction(message.id), null, "共享控制不自动分配到 HUD");
  delete target.ownership.otherPlayer;
  message.flags["xjzl-system"].resolution = { status: "completed", outcome: "failure", total: 4 };
  const completed = await ChatCardManager.getSharedAction(message.id);
  assert.equal(completed.status, "completed");
  assert.equal(completed.result, "failure");
  assert.deepEqual(completed.actions, []);
});

test("对抗双方按各自权限显示，并将进度与角色侧区分", async () => {
  const attacker = actor("Actor.attacker", "发起者", true);
  const defender = actor("Actor.defender", "防守者", false);
  const message = card("contest-1", {
    type: "contest-request",
    attackerUuid: attacker.uuid,
    defenderUuid: defender.uuid,
    config: { label: "内力比拼" },
    state: { attRoll: null, defRoll: { total: 9 }, isCompleted: false }
  }, '<button data-action="rollContest" data-role="attacker"><button data-action="rollContest" data-role="defender">');
  messageMap.set(message.id, message);

  const snapshot = await ChatCardManager.getSharedAction(message.id);
  assert.deepEqual(snapshot.progress, { completed: 1, total: 2 });
  assert.deepEqual([...new Set(snapshot.actions.map(action => action.role))], ["attacker"]);

  defender.isOwner = true;
  const both = await ChatCardManager.getSharedAction(message.id);
  assert.deepEqual([...new Set(both.actions.map(action => action.role))], ["attacker"]);
  message.flags["xjzl-system"].state.isCompleted = true;
  message.flags["xjzl-system"].state.winner = "attacker";
  const completed = await ChatCardManager.getSharedAction(message.id);
  assert.equal(completed.status, "completed");
  assert.equal(completed.result, "attacker");
  assert.deepEqual(completed.actions, []);
});

test("共享执行只接受当前快照中登记的操作，隐藏消息不可执行", async () => {
  const target = actor("Actor.exec", "执行目标", true);
  const message = card("save-2", { type: "save-request", targetUuid: target.uuid }, '<button data-action="rollSave">');
  messageMap.set(message.id, message);
  const calls = [];
  const originalDispatch = ChatCardManager._dispatchChatCardAction;
  ChatCardManager._dispatchChatCardAction = async (...args) => { calls.push(args); return true; };

  try {
    assert.deepEqual(await ChatCardManager.executeSharedAction(message.id, { action: "rollSave", intent: "default", total: 999 }), { status: "completed" });
    assert.deepEqual(calls[0].slice(0, 4), [message.id, "rollSave", undefined, "default"]);
    assert.deepEqual(await ChatCardManager.executeSharedAction(message.id, { action: "rollSave", intent: "manualTotal" }), { status: "rejected" });
    message.visible = false;
    assert.deepEqual(await ChatCardManager.executeSharedAction(message.id, { action: "rollSave" }), { status: "rejected" });
    assert.equal(calls.length, 1);
  } finally {
    ChatCardManager._dispatchChatCardAction = originalDispatch;
  }
});

test("重复看破请求按原卡、目标与轮次共享本地互斥键", async () => {
  ChatCardManager._settlingOutcomeMessages.clear();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const first = ChatCardManager._withCardActionGuard(
    { id: "defense-a" }, "rollDefendFeint", async () => { calls++; await pending; }, "defense:origin:Token_A:2"
  );
  const second = await ChatCardManager._withCardActionGuard(
    { id: "defense-b" }, "rollDefendFeint", async () => { calls++; }, "defense:origin:Token_A:2"
  );
  assert.equal(second, false);
  assert.equal(calls, 1);
  release();
  assert.equal(await first, true);
  assert.equal(ChatCardManager._settlingOutcomeMessages.size, 0);
});

test("玩家发起的 NPC 看破、豁免和对抗由 GM 接收，私密正文与玩家目标除外", async t => {
  const player = actor("Actor.pc", "玩家", true);
  const npc = actor("Actor.npc", "山贼", true);
  npc.hasPlayerOwner = false;
  const previous = game.user;
  game.user = { id: "gm", isGM: true };
  t.after(() => { game.user = previous; });

  const origin = card("attack", {}, "");
  const defense = card("def", {
    type: "defense-request", originMessageId: origin.id, targetUuid: npc.uuid
  }, '<button data-action="rollDefendFeint">');
  const save = card("save", { type: "save-request", targetUuid: npc.uuid }, '<button data-action="rollSave">');
  const contest = card("contest", {
    type: "contest-request", attackerUuid: player.uuid, defenderUuid: npc.uuid
  }, '<button data-action="rollContest" data-role="attacker"><button data-action="rollContest" data-role="defender">');
  for (const msg of [origin, defense, save, contest]) messageMap.set(msg.id, msg);

  assert.equal((await ChatCardManager.getSharedAction(defense.id)).actions[0].action, "rollDefendFeint");
  assert.equal((await ChatCardManager.getSharedAction(save.id)).actions.length, 3);
  assert.deepEqual((await ChatCardManager.getSharedAction(contest.id)).actions.map(a => a.role),
    ["defender", "defender", "defender"]);
  npc.hasPlayerOwner = true;
  assert.equal(await ChatCardManager.getSharedAction(contest.id), null, "GM 不接收玩家之间的正常对抗");
  npc.hasPlayerOwner = false;
  origin.isContentVisible = false;
  origin.speaker = { alias: "隐藏来源" };
  origin.flags["xjzl-system"].feintResults = { Actor_npc: "broken" };
  const privateDefense = await ChatCardManager.getSharedAction(defense.id);
  assert.equal(privateDefense.sourceName, null);
  assert.equal(privateDefense.result, null);
  assert.equal(privateDefense.actions[0].action, "rollDefendFeint");
  assert.equal(await ChatCardManager._canExecuteCardAction(defense, defense.flags["xjzl-system"], "rollDefendFeint"), true);
  save.isContentVisible = false;
  assert.equal(await ChatCardManager.getSharedAction(save.id), null);
  assert.equal(await ChatCardManager._dispatchChatCardAction(save.id, "rollSave"), false);
  save.isContentVisible = true;
  npc.hasPlayerOwner = true;
  assert.equal(await ChatCardManager.getSharedAction(save.id), null);
});

test("私密来源的看破请求移除按钮后仍显示本轮结果，旧卡仅回退到可见来源", async () => {
  const target = actor("Actor.guard", "防守方", true);
  const origin = card("hidden-feint", { feintResults: { Actor_guard: { 1: "broken", 2: "resisted" } } }, "");
  origin.isContentVisible = false;
  origin.speaker = { alias: "私密来源" };
  messageMap.set(origin.id, origin);
  const flags = { type: "defense-request", targetUuid: target.uuid, originMessageId: origin.id, contestIndex: 2 };
  const request = card("guard-result", flags, "已展示看破结果");
  messageMap.set(request.id, request);
  const get = () => ChatCardManager.getSharedAction(request.id);
  assert.equal(await get(), null);
  flags.defenseResult = "resisted";
  const snapshot = await get();
  assert.equal(snapshot?.status, "completed");
  assert.equal(snapshot.result, "resisted");
  assert.equal(snapshot.sourceName, null);
  assert.deepEqual(snapshot.actions, []);
  origin.isContentVisible = true;
  origin.flags["xjzl-system"].feintResults.Actor_guard[2] = "broken";
  assert.equal((await get()).result, "resisted");
  delete flags.defenseResult;
  assert.equal((await get()).result, "broken");
});

test("GM 发出的濒死卡和消耗返还按角色控制权处理", async () => {
  const pc = actor("Actor.dying", "重伤者", true);
  const msg = card("dying", {}, "", "gm");
  msg.speaker = { actor: pc.name };
  for (const action of ["rollDeathSave", "rollDisability", "refundCost"]) {
    pc.isOwner = true;
    assert.equal(await ChatCardManager._canExecuteCardAction(msg, {}, action), true);
    pc.isOwner = false;
    assert.equal(await ChatCardManager._canExecuteCardAction(msg, {}, action), false);
  }
});

function attackCard(id, flags = {}, content = '<button data-action="applyDamage">') {
  const source = actor("Actor." + id, id, true);
  const message = card(id, { actionType: "basic-attack", ...flags }, content);
  message.speaker = { actor: source.name };
  messageMap.set(id, message);
  return message;
}

test("只计算需看破的目标，双轮各自回写，结束后仍可人工应用伤害", async () => {
  const flags = {
    targets: ["Actor.first", "Actor.second", "Actor.miss"],
    feintRequestSent: ["Actor.first", "Actor.second"],
    feintProcessed: true, feintResolution: { status: "completed", rounds: 2 }, feintResults: {}
  };
  const msg = attackCard("double", flags, '<button data-action="rollFeintContest"><button data-action="applyDamage">');
  const get = () => ChatCardManager.getSharedAction(msg.id);
  assert.deepEqual((await get()).progress, { completed: 0, total: 4 });
  flags.feintResults.Actor_first = { 1: "resisted" };
  flags.feintResults.Actor_second = { 2: "broken" };
  const halfway = await get();
  assert.deepEqual(halfway.progress, { completed: 2, total: 4 });
  assert.deepEqual(halfway.result[0].rounds, ["resisted", null]);
  assert.equal(halfway.status, "inProgress");
  flags.feintResults.Actor_first[2] = "broken";
  flags.feintResults.Actor_second[1] = "resisted";
  const complete = await get();
  assert.deepEqual(complete.progress, { completed: 4, total: 4 });
  assert.equal(complete.status, "pending");
  assert.ok(complete.actions.every(a => a.action === "applyDamage"));
  const single = attackCard("single", {
    feintProcessed: true, feintRequestSent: ["Actor.first"], feintResults: { Actor_first: "broken" }
  });
  assert.deepEqual((await ChatCardManager.getSharedAction(single.id)).progress, { completed: 1, total: 1 });
});

test("Shift 手动伤害状态与原卡伤害及虚招状态隔离", async () => {
  const msg = attackCard("manual-isolated", { feintProcessed: false });
  const flags = msg.flags["xjzl-system"];
  flags.manualDamageResolution = { status: "completed" };
  assert.equal(await ChatCardManager._canExecuteCardAction(msg, flags, "applyDamage", null, false), true);
  assert.equal(await ChatCardManager._canExecuteCardAction(msg, flags, "applyDamage", null, true), true);
  assert.equal(await ChatCardManager._canExecuteCardAction(msg, flags, "rollFeintContest"), true);
  assert.equal(flags.damageResolution, undefined);
  assert.equal((await ChatCardManager.getSharedAction(msg.id)).status, "pending");
});

test("伤害正在执行或结果不明时，禁止换用另一种方式重复处理", async t => {
  const previous = game.user;
  t.after(() => { game.user = previous; });
  for (const manual of [true, false]) {
    const key = manual ? "manualDamageResolution" : "damageResolution";
    const msg = attackCard("guard-" + key, { [key]: { status: "inProgress", startedBy: previous.id } });
    const flags = msg.flags["xjzl-system"];
    game.user = previous;
    const busy = await ChatCardManager.getSharedAction(msg.id);
    assert.equal(busy.status, "inProgress");
    assert.deepEqual(busy.actions, []);
    game.user = { id: "gm", isGM: true };
    assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
    assert.equal(await ChatCardManager._canExecuteCardAction(msg, flags, "applyDamage", null, !manual), false);
    flags[key].status = "unknown";
    assert.equal(await ChatCardManager._canExecuteCardAction(msg, flags, "applyDamage", null, !manual), false);
    game.user = previous;
    assert.deepEqual((await ChatCardManager.getSharedAction(msg.id)).actions, []);
  }
});

test("无操作按钮的自动处理出招卡显示为已完成", async () => {
  const msg = attackCard("auto-applied", { scriptFlags: { autoApplied: true } }, "自动结算结果");
  const snapshot = await ChatCardManager.getSharedAction(msg.id);
  assert.equal(snapshot.status, "completed");
  assert.deepEqual(snapshot.actions, []);
});

test("GM 可查看玩家目标的遗留豁免和对抗恢复操作", async t => {
  const previous = game.user;
  game.user = { id: "gm", isGM: true };
  t.after(() => { game.user = previous; });
  const target = actor("Actor.stalled-save", "玩家甲", true);
  const save = card("stalled-save", {
    type: "save-request", targetUuid: target.uuid, resolution: { status: "inProgress" }
  }, '<button data-action="rollSave">');
  const contest = card("stalled-contest", {
    type: "contest-request", attackerUuid: target.uuid, defenderUuid: target.uuid,
    state: { attRoll: { total: 8 }, defRoll: { total: 7 }, resolution: { status: "inProgress" } }
  }, '<button data-action="rollContest" data-role="attacker"><button data-action="rollContest" data-role="defender">');
  messageMap.set(save.id, save);
  messageMap.set(contest.id, contest);
  assert.equal(await ChatCardManager.getSharedAction(save.id), null);
  assert.equal(await ChatCardManager.getSharedAction(contest.id), null);
  save.flags["xjzl-system"].resolution.status = "unknown";
  contest.flags["xjzl-system"].state.resolution.status = "unknown";

  const saveSnapshot = await ChatCardManager.getSharedAction(save.id);
  assert.equal(saveSnapshot.status, "unknown");
  assert.deepEqual(saveSnapshot.actions.map(action => action.action), ["rollSave", "rollSave", "rollSave"]);
  const contestSnapshot = await ChatCardManager.getSharedAction(contest.id);
  assert.equal(contestSnapshot.status, "unknown");
  assert.deepEqual(contestSnapshot.actions, [{ action: "reviewContest", intent: "default" }]);
});

test("对抗恢复动作按未领取、已领取和完成状态区分", async t => {
  const previousUser = game.user;
  const previousUsers = game.users;
  game.user = { id: "gm", isGM: true };
  game.users = { activeGM: { id: "gm" } };
  t.after(() => { game.user = previousUser; game.users = previousUsers; });
  const socket = stubs.get(resolve(root, "module/socket.mjs")).xjzlSocket;
  const originalExecuteAsUser = socket.executeAsUser;
  let route;
  socket.executeAsUser = async (...args) => { route = args; return true; };
  t.after(() => { socket.executeAsUser = originalExecuteAsUser; });
  const player = actor("Actor.contest-recovery", "玩家甲", true);
  const msg = card("contest-resume", {
    type: "contest-request", attackerUuid: player.uuid, defenderUuid: player.uuid,
    state: { attRoll: { total: 7 }, defRoll: { total: 8 }, isCompleted: false }
  }, '<button data-action="rollContest" data-role="attacker"><button data-action="rollContest" data-role="defender">');
  msg.uuid = "ChatMessage.contest-resume";
  messageMap.set(msg.id, msg);

  assert.equal(await ChatCardManager.getSharedAction(msg.id), null, "双方刚投完时不向 GM 推送恢复");
  assert.equal(await ChatCardManager._dispatchChatCardAction(msg.id, "resumeContest"), true, "原卡保留补结算");
  assert.deepEqual(route, ["claimContestOutcome", "gm", msg.uuid]);
  msg.flags["xjzl-system"].state.resolution = { status: "inProgress" };
  assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
  msg.flags["xjzl-system"].state.resolution.status = "unknown";
  assert.deepEqual((await ChatCardManager.getSharedAction(msg.id)).actions, [{ action: "reviewContest", intent: "default" }]);
  msg.flags["xjzl-system"].state.isCompleted = true;
  assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
});

test("恢复摘要指向自己的中断操作，不受其他操作完成标记遮盖", async t => {
  const previous = game.user;
  game.user = { id: "gm", isGM: true };
  t.after(() => { game.user = previous; });
  const damage = attackCard("feint-damage-recovery", {
    feintProcessed: true, feintResolution: { status: "completed" }, damageResolution: { status: "unknown" }
  });
  const manual = attackCard("normal-manual-recovery", {
    damageResolution: { status: "completed" }, manualDamageResolution: { status: "unknown" }
  });
  assert.deepEqual((await ChatCardManager.getSharedAction(damage.id)).actions, [{ action: "applyDamage", intent: "default" }]);
  assert.equal((await ChatCardManager.getSharedAction(manual.id)).status, "unknown");
  assert.deepEqual((await ChatCardManager.getSharedAction(manual.id)).actions, [{ action: "applyDamage", intent: "manualDamage" }]);
});

test("GM 确认恢复前重新读取消息，已完成的结算不会被重跑", async t => {
  const previousUser = game.user;
  const oldApi = foundry.applications.api;
  game.user = { id: "gm", isGM: true };
  foundry.applications.api = { DialogV2: { confirm: async () => {
    message.flags["xjzl-system"].resolution.status = "completed";
    return true;
  } } };
  const target = actor("Actor.recovery-race", "玩家甲", true);
  const message = card("recovery-race", {
    type: "save-request", targetUuid: target.uuid, resolution: { status: "inProgress" }
  }, '<button data-action="rollSave">');
  messageMap.set(message.id, message);
  try {
    assert.equal(await ChatCardManager._canExecuteCardAction(message, message.flags["xjzl-system"], "rollSave"), false);
  } finally {
    game.user = previousUser;
    foundry.applications.api = oldApi;
  }
});

test("双虚招正常发卡不扫描历史，末轮写入失败时只补查一次且不重复发卡", async t => {
  const msg = attackCard("feint-once", {
    moveId: "double", feintRoundRolls: { 1: { d1: 12 }, 2: { d1: 17 } }
  });
  msg.isAuthor = true;
  const flags = msg.flags["xjzl-system"];
  const targets = ["a", "b"].map(id => ({
    uuid: "Actor." + id, name: id, system: { martial: { stanceActive: true } }
  }));
  const hits = Object.fromEntries(targets.map(target => [target.uuid, { isHit: true, feintState: 0 }]));
  t.mock.method(ChatCardManager, "_resolveHitRoll", async () => hits);
  const created = [];
  const oldChat = globalThis.ChatMessage;
  const oldUtils = foundry.utils;
  globalThis.ChatMessage = {
    getSpeaker: () => ({}),
    create: async data => { created.push(data); return data; }
  };
  foundry.utils = { isEmpty: obj => !Object.keys(obj).length };
  t.after(() => { globalThis.ChatMessage = oldChat; foundry.utils = oldUtils; });
  const scans = t.mock.getter(game.messages, "contents", () => created);
  const batches = [];
  let failOnce = true;
  msg.update = async updates => {
    const ledger = Object.keys(updates).filter(path => path.includes(".feintRequestLedger."));
    if (ledger.length) batches.push(ledger.length);
    if (failOnce && updates["flags.xjzl-system.feintProcessed"]) {
      failOnce = false;
      throw Error("source card update failed");
    }
    for (const [path, value] of Object.entries(updates)) {
      const [, , key, subkey] = path.split(".");
      if (subkey) (flags[key] ??= {})[subkey] = value;
      else flags[key] = value;
    }
  };
  const item = { system: { moves: [{ id: "double", doubleFeint: true }] } };
  const run = () => ChatCardManager._withCardActionGuard(msg, "rollFeintContest", () =>
    ChatCardManager._rollFeintContest({ name: "发起者" }, item, flags, targets, msg));
  await assert.rejects(run(), /source card update failed/);
  assert.equal(scans.mock.callCount(), 0);
  assert.deepEqual(batches, [2, 2]);
  assert.equal(flags.feintResolution.status, "unknown");
  assert.equal(created.length, 4);
  assert.equal(await run(), true);
  assert.equal(scans.mock.callCount(), 1);
  assert.equal(created.length, 4);
  assert.equal(flags.feintProcessed, true);
  assert.equal(Object.keys(flags.feintRequestLedger).length, 4);
});

test("旧治疗卡禁用的按钮不会被 HUD 或原卡重新执行", async () => {
  const msg = attackCard("old-heal", {}, '<button data-action="applyHeal" disabled="">已应用</button>');
  assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
  assert.equal(await ChatCardManager._dispatchChatCardAction(msg.id, "applyHeal"), false);
});

test("手动伤害分发反映取消、忙碌与成功，完成后只允许原卡 Shift 修正", async t => {
  const msg = attackCard("manual");
  const request = { action: "applyDamage", intent: "manualDamage" };
  const execute = () => ChatCardManager.executeSharedAction(msg.id, request);
  const manual = t.mock.method(ChatCardManager, "_handleManualDamage", async () => false);
  assert.deepEqual(await execute(), { status: "cancelled" });
  let release;
  manual.mock.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  const first = execute();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await execute(), { status: "busy" });
  release();
  assert.deepEqual(await first, { status: "completed" });
  msg.flags["xjzl-system"].damageResolution = { status: "completed" };
  assert.deepEqual(await execute(), { status: "rejected" });
  assert.equal(await ChatCardManager._dispatchChatCardAction(msg.id, "applyDamage"), false);
  manual.mock.mockImplementation(async () => true);
  assert.equal(await ChatCardManager._onChatCardAction({
    preventDefault() {}, currentTarget: { dataset: { action: "applyDamage" } }, shiftKey: true
  }, msg), true);
  assert.equal(manual.mock.callCount(), 3);
});

test("真实豁免分发取消时不写入，执行后果失败时停止重复投骰", async () => {
  const pc = actor("Actor.save-error", "豁免者", true);
  pc.system.martial = { stanceActive: true };
  const flags = { type: "save-request", targetUuid: pc.uuid, removeStanceOnFail: true };
  const msg = card("save-error", flags, '<button data-action="rollSave">');
  msg.isAuthor = true;
  msg.update = async updates => {
    if (updates["flags.xjzl-system.resolution"]) flags.resolution = updates["flags.xjzl-system.resolution"];
    else flags.resolution.status = updates["flags.xjzl-system.resolution.status"];
  };
  messageMap.set(msg.id, msg);
  const execute = () => ChatCardManager.executeSharedAction(msg.id, { action: "rollSave" });
  pc.rollAttributeTest = async () => null;
  assert.deepEqual(await execute(), { status: "cancelled" });
  assert.equal(flags.resolution, undefined);
  pc.rollAttributeTest = async () => ({ total: 1, data: { val: 0 }, terms: [{ total: 1 }] });
  pc.stopStance = async () => { throw Error("stop stance"); };
  await assert.rejects(execute(), /stop stance/);
  assert.equal(flags.resolution.status, "unknown");
  assert.deepEqual(await execute(), { status: "rejected" });
  assert.equal(ChatCardManager._settlingOutcomeMessages.has(msg.id), false);
});

test("写入前失败可重试；中途失败标记待核对，仅 GM 明确确认后允许重试", async t => {
  const msg = attackCard("partial");
  const flags = msg.flags["xjzl-system"];
  msg.isAuthor = true;
  msg.update = async updates => {
    flags.manualDamageResolution.status = updates["flags.xjzl-system.manualDamageResolution.status"];
  };
  const manual = t.mock.method(ChatCardManager, "_handleManualDamage", async () => { throw Error("before"); });
  const run = () => ChatCardManager._dispatchChatCardAction(msg.id, "applyDamage", null, "manualDamage");
  await assert.rejects(run(), /before/);
  manual.mock.mockImplementation(async () => {
    flags.manualDamageResolution = { status: "inProgress" };
    throw Error("partial");
  });
  await assert.rejects(run(), /partial/);
  assert.equal(flags.manualDamageResolution.status, "unknown");
  assert.equal((await ChatCardManager.getSharedAction(msg.id)).status, "unknown");
  assert.equal(await run(), false);
  const oldApi = foundry.applications.api;
  const oldUsers = game.users;
  const socket = stubs.get(resolve(root, "module/socket.mjs")).xjzlSocket;
  const oldExecuteAsUser = socket.executeAsUser;
  const recoveryCalls = [];
  t.after(() => {
    game.user.isGM = false;
    game.users = oldUsers;
    foundry.applications.api = oldApi;
    socket.executeAsUser = oldExecuteAsUser;
  });
  game.user.isGM = true;
  game.users = { activeGM: { id: "another" }, get: id => ({ id, isGM: true, active: true }) };
  socket.executeAsUser = async (...args) => { recoveryCalls.push(args); return true; };
  foundry.applications.api = { DialogV2: { confirm: async () => true } };
  assert.equal(await run(), false, "非活动 GM 不得恢复");
  game.users.activeGM = game.user;
  foundry.applications.api = { DialogV2: { confirm: async () => false } };
  assert.equal(await run(), false);
  foundry.applications.api.DialogV2.confirm = async () => true;
  manual.mock.mockImplementation(async () => true);
  assert.equal(await run(), true);
  assert.equal(manual.mock.callCount(), 3);
  assert.deepEqual(recoveryCalls, [], "已知异常由活动 GM 直接核对");
});
