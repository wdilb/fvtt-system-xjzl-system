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
  i18n: {
    localize: key => key,
    format: (key, data) => `${key}:${data.target}:${data.effect}`
  }
};
globalThis.fromUuid = async uuid => byUuid.get(uuid) || null;
globalThis.fromUuidSync = uuid => byUuid.get(uuid) || null;
globalThis.ui = { notifications: { warn() {}, error() {}, info() {} } };
globalThis.CONFIG = { XJZL: { damageTypes: { poison: "毒素" } }, statusEffects: { pain: { id: "pain", name: "剧痛" } } };

const stubs = new Map([
  [resolve(root, "module/data/common.mjs"), { SCRIPT_TRIGGERS: {} }],
  [resolve(root, "module/utils/macros.mjs"), {
    XJZLMacros: {}, buildCreatureSaveOutcome() {}, buildCreatureContestOutcome() {}, buildCreatureEffectConfigs() {}
  }],
  [resolve(root, "module/utils/utils.mjs"), {
    injectCastActionArgs() {}, injectCastIdArg() {}, injectWeaponArg() {}, normalizeCastAction: value => value, rollDisabilityTable() {}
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

test("状态结算卡区分已施加、免疫与未施加，结果不带隐藏来源", () => {
  assert.equal(ChatCardManager._formatEffectOutcome("对抗者", { status: "applied", name: "目盲" }),
    "XJZL.UI.EffectOutcomeApplied:对抗者:目盲");
  assert.equal(ChatCardManager._formatEffectOutcome("对抗者", { status: "immune", name: "目盲" }),
    "XJZL.UI.EffectOutcomeImmune:对抗者:目盲");
  assert.equal(ChatCardManager._formatEffectOutcome("对抗者", { status: "unapplied", name: "目盲" }),
    "XJZL.UI.EffectOutcomeUnapplied:对抗者:目盲");
  assert.equal(ChatCardManager._formatEffectOutcome("对抗者", { status: "resisted", name: "剧痛" }),
    "XJZL.UI.EffectOutcomeResisted:对抗者:剧痛");
  assert.equal(ChatCardManager._formatEffectOutcome("对抗者", { status: "transformed", name: "缴械" }),
    "XJZL.UI.EffectOutcomeTransformed:对抗者:缴械");
  assert.equal(ChatCardManager._formatEffectOutcome("对抗者", { status: "unknown", name: "目盲" }),
    "XJZL.UI.EffectOutcomeUnknown:对抗者:目盲");
});

test("状态结算直接使用管理器结果，伤害卡区分免疫与防御抵消", async () => {
  const effectManager = stubs.get(resolve(root, "module/managers/active-effect-manager.mjs")).ActiveEffectManager;
  effectManager._addEffectWithOutcome = async () => ({ status: "transformed", name: "缴械" });
  const outcome = await ChatCardManager._applyEffectHelper({ isOwner: true }, "pain", { uuid: "ChatMessage.test" });
  assert.deepEqual(outcome, [{ status: "transformed", name: "缴械" }]);

  const immune = await ChatCardManager._applyResourceHelper({
    applyDamage: async () => ({ hpLost: 0, mpLost: 0, hutiLost: 0, immune: true })
  }, { value: 10, type: "poison" }, -1);
  assert.match(immune, /免疫/);
  const defended = await ChatCardManager._applyResourceHelper({
    applyDamage: async () => ({ hpLost: 0, mpLost: 0, hutiLost: 0, immune: false })
  }, { value: 10, type: "poison" }, -1);
  assert.match(defended, /防御或抗性抵消/);
});

function actor(uuid, name, isOwner) {
  const value = { uuid, name, isOwner, hasPlayerOwner: true, ownership: { default: 0, "player-a": 3 }, system: {} };
  byUuid.set(uuid, value);
  actors.set(name, value);
  return value;
}

function card(id, flags, content, author = "player-a") {
  return { id, author, visible: true, content: `<div class="xjzl-chat-card">${content}</div>`, flags: { "xjzl-system": flags } };
}

test("豁免和看破按链接 Token 区分同一角色，豁免目标离场后回退角色名", async () => {
  const target = actor("Actor.linked", "护卫", true);
  const first = "Scene.s.Token.first";
  const second = "Scene.s.Token.second";
  byUuid.set(first, { actor: target, name: "东门护卫" });
  byUuid.set(second, { actor: target, name: "西门护卫" });
  const origin = card("linked-origin", {}, "");
  const save = card("linked-save", {
    type: "save-request", targetUuid: target.uuid, targetTokenUuid: first
  }, '<button data-action="rollSave">');
  const defense = card("linked-defense", {
    type: "defense-request", targetUuid: second, originMessageId: origin.id
  }, '<button data-action="rollDefendFeint">');
  for (const message of [origin, save, defense]) messageMap.set(message.id, message);
  assert.equal((await ChatCardManager.getSharedAction(save.id)).targetNames[0], "东门护卫");
  assert.equal((await ChatCardManager.getSharedAction(defense.id)).targetNames[0], "西门护卫");
  byUuid.delete(first);
  assert.equal((await ChatCardManager.getSharedAction(save.id)).targetNames[0], "护卫");
});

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

test("绑定的共享角色可响应本人请求，失去所有权后不可响应", async t => {
  const previous = game.user;
  t.after(() => { game.user = previous; });
  const target = actor("Actor.bound", "绑定角色", true);
  target.id = "bound";
  target.ownership.default = 3;
  game.user = { ...previous, character: target };
  const msg = card("bound-save", { type: "save-request", targetUuid: target.uuid }, '<button data-action="rollSave">', "gm");
  messageMap.set(msg.id, msg);
  assert.equal((await ChatCardManager.getSharedAction(msg.id)).actions[0].action, "rollSave");
  target.isOwner = false;
  assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
});

test("GM 代控共享角色群体对抗时，每个目标独立投骰，玩家不重复代投发起方", async t => {
  const player = game.user;
  const gm = { id: "gm", isGM: true };
  t.after(() => { game.user = player; });
  t.mock.method(game.users, "get", id => id === gm.id ? gm : player);
  const source = actor("Actor.group-source", "发招者", true);
  source.testUserPermission = user => user === gm;
  const pc = actor("Actor.group-pc", "玩家目标", true);
  const npc = actor("Actor.group-npc", "野兽", true);
  npc.hasPlayerOwner = false;
  const create = target => {
    const msg = card(target.uuid, {
      type: "contest-request", attackerUuid: source.uuid, defenderUuid: target.uuid,
      config: { attLabel: "神采", defLabel: "定力" }, state: {}
    }, '<button data-action="rollContest" data-role="attacker"><button data-action="rollContest" data-role="defender">', gm.id);
    messageMap.set(msg.id, msg);
    return msg.flags["xjzl-system"].state;
  };
  const state = create(pc);
  create(npc);
  const roles = async target => (await ChatCardManager.getSharedAction(target.uuid)).actions
    .filter(a => a.intent === "default").map(a => a.role);
  assert.deepEqual(await roles(pc), ["defender"]);
  state.defRoll = { total: 8 };
  assert.deepEqual(await roles(pc), []);
  game.user = gm;
  assert.deepEqual(await roles(pc), ["attacker"]);
  const snapshot = await ChatCardManager.getSharedAction(pc.uuid);
  assert.equal(snapshot.contest.attacker.rolled, false);
  assert.deepEqual(snapshot.contest.defender, { rolled: true, label: "定力" });
  assert.deepEqual(await roles(npc), ["attacker", "defender"]);
  state.attRoll = { total: 12 };
  state.isCompleted = true;
  assert.equal((await ChatCardManager.getSharedAction(pc.uuid)).status, "completed");
  assert.equal((await ChatCardManager.getSharedAction(npc.uuid)).progress.completed, 0);
});

test("群体对抗只询问一次，同次同条件可共用发起骰，分别结算已投的应对方", async t => {
  const source = actor("Actor.shared-roll", "发起者", true);
  let rolls = 0;
  source.rollAttributeTest = async () => ({ total: ++rolls + 10, formula: "1d20" });
  const originalApi = foundry.applications.api;
  const originalFormat = game.i18n.format;
  t.after(() => { foundry.applications.api = originalApi; game.i18n.format = originalFormat; });
  let choice = "share";
  const prompt = t.mock.fn(async () => choice);
  game.i18n.format = (_, { count }) => String(count);
  foundry.applications.api = { DialogV2: { wait: prompt } };
  t.mock.method(ChatCardManager, "_safeUpdateMessage", async (msg, changes) => {
    msg.flags["xjzl-system"].state.attRoll = changes["flags.xjzl-system.state.attRoll"];
  });
  t.mock.method(ChatCardManager, "_refreshContestCard", async () => {});
  const settle = t.mock.method(ChatCardManager, "_requestContestOutcome", async () => true);
  const create = (group, n, bonus = 0) => {
    const id = group + "-" + n;
    const msg = card(id, {
      type: "contest-request", contestGroup: group, attackerUuid: source.uuid, defenderUuid: "Actor." + n,
      config: { attAttr: "shencai", attBonus: bonus, label: "倾城一笑" },
      state: { defRoll: n < 3 ? { total: 9 } : null }
    }, '<button data-action="rollContest" data-role="attacker">');
    msg.uuid = "ChatMessage." + id;
    messageMap.set(id, msg);
    return msg;
  };
  const roll = msg => ChatCardManager.executeSharedAction(msg.id, { action: "rollContest", role: "attacker" });
  const total = msg => msg.flags["xjzl-system"].state.attRoll?.total;
  const group = [1, 2, 3, 4, 5].map(n => create("group", n));
  const different = create("group", 6, 2);
  const single = create("single", 1);
  await roll(group[2]);
  assert.deepEqual(group.map(total), [11, 11, 11, 11, 11]);
  assert.equal(prompt.mock.calls[0].arguments[0].content, "5");
  assert.equal(settle.mock.callCount(), 2);
  assert.equal(total(different), undefined);
  assert.equal(total(single), undefined);
  await roll(single);
  assert.equal(prompt.mock.callCount(), 1);
  const separate = [1, 2, 3].map(n => create("separate", n));
  choice = null;
  assert.equal((await roll(separate[0])).status, "cancelled");
  assert.equal(rolls, 2);
  choice = "separate";
  for (const msg of separate) await roll(msg);
  assert.deepEqual(separate.map(total), [13, 14, 15]);
  assert.equal(prompt.mock.callCount(), 3);
});

test("对抗双方按各自权限显示，并将进度与角色侧区分", async () => {
  const attacker = actor("Actor.attacker", "发起者", true);
  const defender = actor("Actor.defender", "防守者", false);
  const targetTokenUuid = "Scene.s.Token.defender";
  byUuid.set(targetTokenUuid, { name: "防守者乙", actor: defender });
  const message = card("contest-1", {
    type: "contest-request",
    targetTokenUuid,
    attackerUuid: attacker.uuid,
    defenderUuid: defender.uuid,
    config: { label: "内力比拼" },
    state: { attRoll: null, defRoll: { total: 9 }, isCompleted: false }
  }, '<button data-action="rollContest" data-role="attacker"><button data-action="rollContest" data-role="defender">');
  messageMap.set(message.id, message);

  const snapshot = await ChatCardManager.getSharedAction(message.id);
  assert.deepEqual(snapshot.targetNames, ["防守者乙"]);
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

test("本人发起的攻击按作者与操作权限展示，GM 代控和共享角色都可直接结算", async t => {
  const previous = game.user;
  t.after(() => { game.user = previous; });
  const target = actor("Scene.s.Token.t", "目标", false);
  const msg = attackCard("shared-source", {
    targets: [target.uuid],
    targetsResultMap: { Scene_s_Token_t: { isHit: true, total: 23 } }
  });
  const source = actors.get(msg.speaker.actor);
  source.ownership.default = 3;
  const apply = t.mock.method(ChatCardManager, "_applyDamage", async () => true);
  for (const user of [previous, { id: "gm", isGM: true }]) {
    game.user = user;
    msg.author = user;
    const summary = await ChatCardManager.getSharedAction(msg.id);
    assert.deepEqual(summary.hitSummary, ["命中 23"]);
    assert.equal(summary.actions[0].action, "applyDamage");
    assert.equal((await ChatCardManager.executeSharedAction(msg.id, summary.actions[0])).status, "completed");
  }
  assert.equal(apply.mock.callCount(), 2);
  msg.author = previous;
  assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
  game.user = previous;
  source.isOwner = false;
  assert.equal(await ChatCardManager.getSharedAction(msg.id), null);
});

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

test("同一角色的伤害撤回按结算卡保留各自的 Token 名称", async () => {
  const target = actor("Actor.undo-linked", "护卫", true);
  for (const [id, name] of [["east", "东门护卫"], ["west", "西门护卫"], ["unnamed", ""]]) {
    const targetUuid = `Scene.s.Token.${id}`;
    byUuid.set(targetUuid, { actor: target, name });
    const damage = card(`undo-${id}`, {
      type: "damage-card", undoData: { targetUuid }
    }, '<button data-action="undoDamage">');
    messageMap.set(damage.id, damage);
    const snapshot = await ChatCardManager.getSharedAction(damage.id);
    assert.equal(snapshot.messageId, damage.id);
    assert.equal(snapshot.targetNames[0], name || target.name);
  }
});

test("伤害、治疗和出招消耗的撤回通过共享 API 按原权限暴露", async t => {
  const target = actor("Actor.undo-target", "受击角色", true);
  const attacker = actor("Actor.undo-attacker", "出手角色", true);
  const damage = card("undo-damage", {
    type: "damage-card",
    originMessageId: "refund-move",
    undoData: { targetUuid: target.uuid, attackerUuid: attacker.uuid, hpLost: 4 }
  }, '<button data-action="undoDamage">');
  const healing = card("undo-healing", {
    type: "healing-card",
    undoData: { targetUuid: target.uuid, healerUuid: attacker.uuid, type: "hp", amount: 3 }
  }, '<button data-action="undoHealing">');
  const move = card("refund-move", {
    type: "move", attackerUuid: attacker.uuid, moveName: "破剑式", costConsumed: { mp: 2 },
    damageResolution: { status: "completed" }
  }, '<button data-action="refundCost">');
  for (const message of [damage, healing, move]) messageMap.set(message.id, message);

  const damageSnapshot = await ChatCardManager.getSharedAction(damage.id);
  const healingSnapshot = await ChatCardManager.getSharedAction(healing.id);
  const moveSnapshot = await ChatCardManager.getSharedAction(move.id);
  assert.deepEqual(damageSnapshot.actions, [{ action: "undoDamage", intent: "default" }]);
  assert.equal(damageSnapshot.originMessageId, move.id);
  assert.deepEqual(healingSnapshot.actions, [{ action: "undoHealing", intent: "default" }]);
  assert.deepEqual(moveSnapshot.actions, [{ action: "refundCost", intent: "default" }]);
  assert.equal("undoData" in damageSnapshot, false);
  assert.equal(damageSnapshot.targetNames[0], "受击角色");

  const previous = game.user;
  game.user = { id: "other-player", isGM: false };
  t.after(() => { game.user = previous; });
  assert.equal(await ChatCardManager.getSharedAction(damage.id), null, "只向结算卡作者或 GM 暴露伤害撤回");
});

test("返还消耗不结束尚未应用的攻击，场景目标保留 Token 名称", async () => {
  const uuid = "Scene.s.Token.renamed";
  byUuid.set(uuid, { name: "山贼乙", actor: { name: "山贼" } });
  const msg = attackCard("refunded", {
    targets: [uuid], costConsumed: { mp: 2 }, isCostRefunded: true
  }, '<button data-action="applyDamage"><button data-action="refundCost">');
  const snapshot = await ChatCardManager.getSharedAction(msg.id);
  assert.deepEqual(snapshot.targetNames, ["山贼乙"]);
  assert.equal(snapshot.status, "pending");
  assert.deepEqual(snapshot.actions.map(option => option.intent), ["default", "manualDamage"]);
  msg.flags["xjzl-system"].damageResolution = { status: "completed" };
  const done = await ChatCardManager.getSharedAction(msg.id);
  assert.equal(done.status, "completed");
  assert.equal(done.result, "costRefunded");
  assert.deepEqual(done.actions, []);
});

test("已撤回结算卡只提供结果摘要，不再暴露撤回操作", async () => {
  const target = actor("Actor.undo-done-target", "受击角色", true);
  const damage = card("undo-done", {
    type: "damage-card", isUndone: true,
    undoData: { targetUuid: target.uuid, hpLost: 4 }
  }, "已撤回");
  messageMap.set(damage.id, damage);
  const snapshot = await ChatCardManager.getSharedAction(damage.id);
  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.result, "undone");
  assert.deepEqual(snapshot.actions, []);
});
