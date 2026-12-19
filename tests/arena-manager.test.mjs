import assert from "node:assert/strict";
import test from "node:test";

let idCounter = 0;
let storedArenas = { version: 1, items: {} };
const createdChatCards = [];
const renderedChatCards = [];
const socketBroadcasts = [];
const registeredSockets = new Map();
const uiWarnings = [];
let dialogWaitImpl = async () => null;
let renderTemplateImpl = async (_tpl, data) => {
  renderedChatCards.push(structuredClone(data));
  return JSON.stringify(data);
};

globalThis.CONST = {
  DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 },
  TOKEN_DISPOSITIONS: { HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1, SECRET: -2 }
};

globalThis.CONFIG = {
  XJZL: {
    genders: {},
    sects: {}
  },
  statusEffects: {}
};

globalThis.Hooks = {
  on: () => 0,
  off: () => {},
  callAll: () => {}
};

globalThis.foundry = {
  data: {
    fields: new Proxy({}, { get: () => class MockField {} })
  },
  abstract: {
    Document: class {},
    TypeDataModel: class {}
  },
  documents: {
    Actor: class {},
    Item: class {},
    ActiveEffect: class {},
    Combat: class {}
  },
  helpers: {
    media: {
      VideoHelper: {
        hasVideoExtension: (src) => /\.(webm|mp4|m4v)$/i.test(String(src || ""))
      }
    }
  },
  utils: {
    randomID: () => `m_id_${++idCounter}`,
    deepClone: (val) => structuredClone(val),
    escapeHTML: (str) => String(str ?? "")
  },
  applications: {
    api: {
      ApplicationV2: class {},
      HandlebarsApplicationMixin: (Base) => Base,
      DialogV2: {
        wait: (...args) => dialogWaitImpl(...args)
      }
    },
    sheets: {
      ActorSheetV2: class {},
      ItemSheetV2: class {},
      ActiveEffectConfig: class {}
    },
    handlebars: {
      renderTemplate: (...args) => renderTemplateImpl(...args)
    }
  }
};

globalThis.ChatMessage = {
  create: async (payload) => {
    createdChatCards.push(structuredClone(payload));
    return payload;
  }
};

const playerUser1 = { id: "player1", isGM: false, isSelf: false };
const gmUser1 = { id: "gm1", isGM: true, isSelf: true };
const gmUser2 = { id: "gm2", isGM: true, isSelf: false };
const usersList = [gmUser1, gmUser2, playerUser1];
usersList.activeGM = gmUser1;
usersList.get = (id) => usersList.find(u => u.id === id) || null;
usersList.some = (fn) => Array.prototype.some.call(usersList, fn);
usersList.filter = (fn) => Array.prototype.filter.call(usersList, fn);

const actorDocs = new Map();
function makeMockActor(id, name) {
  const actor = {
    id,
    uuid: `Actor.${id}`,
    documentName: "Actor",
    type: "npc",
    name,
    img: "icons/svg/mystery-man.svg",
    system: { info: { title: "", sect: "none" }, cultivation: { realmLevel: 1 } },
    testUserPermission: () => false
  };
  actorDocs.set(actor.uuid, actor);
  return actor;
}

globalThis.fromUuid = async (uuid) => actorDocs.get(uuid) || null;
globalThis.fromUuidSync = (uuid) => actorDocs.get(uuid) || null;

let enableArenaAnimationsClient = true;
const appendedOverlays = [];
const registeredSettings = new Map();

globalThis.game = {
  world: { id: "world-a" },
  user: gmUser1,
  users: usersList,
  i18n: {
    localize: (k) => k,
    format: (k, data) => `${k}:${JSON.stringify(data || {})}`
  },
  settings: {
    settings: new Map([["xjzl-system.enableArenaAnimations", {}]]),
    register: (ns, key, cfg) => {
      registeredSettings.set(`${ns}.${key}`, cfg);
    },
    get: (_ns, key) => (key === "enableArenaAnimations" ? enableArenaAnimationsClient : storedArenas),
    set: async (_ns, key, val) => {
      if (key === "enableArenaAnimations") {
        enableArenaAnimationsClient = Boolean(val);
        registeredSettings.get("xjzl-system.enableArenaAnimations")?.onChange?.(enableArenaAnimationsClient);
        return;
      }
      storedArenas = structuredClone(val);
    }
  }
};

globalThis.ui = {
  notifications: {
    info: (msg) => uiWarnings.push(String(msg)),
    warn: (msg) => uiWarnings.push(String(msg)),
    error: (msg) => uiWarnings.push(String(msg))
  }
};

globalThis.requestAnimationFrame = () => 0;
globalThis.document = {
  createElement: () => ({
    className: "",
    textContent: "",
    innerHTML: "",
    style: {},
    dataset: {},
    classList: { add() {}, remove() {} },
    addEventListener() {},
    append() {},
    remove() {}
  }),
  body: {
    append(node) {
      appendedOverlays.push(node);
    }
  }
};

globalThis.socketlib = {
  registerSystem: () => ({
    register: (name, fn) => registeredSockets.set(name, fn),
    executeAsGM: async () => null,
    executeAsUser: async () => null,
    executeForEveryone: async (name, payload) => {
      socketBroadcasts.push({ name, payload: structuredClone(payload) });
      const handler = registeredSockets.get(name);
      if (handler) {
        await handler.call({ socketdata: { userId: gmUser1.id } }, payload);
      }
    }
  })
};

const socketModule = await import("../module/socket.mjs");
const { registerChatResolutionActivityChecker, registerContestOutcomeExecutor } = socketModule;
socketModule.setupSocket();
let contestOutcomeExecutions = 0;
registerContestOutcomeExecutor(async () => {
  contestOutcomeExecutions++;
  return [];
});

const { ArenaManager } = await import("../module/managers/arena-manager.mjs");
const { queueArenaFx, registerArenaFxSetting, stopAllArenaFx } = await import("../module/managers/arena-fx-manager.mjs");
const { XJZLArenaApp } = await import("../module/applications/arena-app.mjs");

registerArenaFxSetting();

function resetState() {
  idCounter = 0;
  storedArenas = { version: 1, items: {} };
  game.world = { id: "world-a" };
  createdChatCards.length = 0;
  renderedChatCards.length = 0;
  socketBroadcasts.length = 0;
  uiWarnings.length = 0;
  appendedOverlays.length = 0;
  contestOutcomeExecutions = 0;
  enableArenaAnimationsClient = true;
  game.user = gmUser1;
  actorDocs.clear();
  dialogWaitImpl = async () => null;
  renderTemplateImpl = async (_tpl, data) => {
    renderedChatCards.push(structuredClone(data));
    return JSON.stringify(data);
  };
  ArenaManager.nextFxStartAt = 0;
  ArenaManager.chatRevealChain = Promise.resolve();
  stopAllArenaFx();
}

async function createArenaWithEntrants(names, { playAnimations = false } = {}) {
  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "测试擂台",
    settings: {
      broadcastDraw: false,
      broadcastMatchResult: true,
      playAnimations
    }
  }, gmUser1.id);

  for (let i = 0; i < names.length; i++) {
    const actor = makeMockActor(`a${i + 1}`, names[i]);
    await ArenaManager.executeActionAsGM("addContestant", {
      arenaId,
      actorUuid: actor.uuid
    }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startDrawing", { arenaId }, gmUser1.id);
  await ArenaManager.executeActionAsGM("gmBatchDraw", { arenaId }, gmUser1.id);
  return arenaId;
}

test("对抗结算领取权由活动 GM 跨请求原子发放一次", async () => {
  resetState();
  const attacker = makeMockActor("contest-attacker", "甲");
  const defender = makeMockActor("contest-defender", "乙");
  attacker.testUserPermission = () => true;
  defender.testUserPermission = () => true;
  const state = { attRoll: { total: 12 }, defRoll: { total: 10 } };
  const message = {
    uuid: "ChatMessage.contest-claim",
    flags: { "xjzl-system": {
      type: "contest-request", attackerUuid: attacker.uuid, defenderUuid: defender.uuid, state
    } },
    update: async updates => {
      for (const [path, value] of Object.entries(updates)) {
        const key = path.replace("flags.xjzl-system.state.", "");
        state[key] = value;
      }
    }
  };
  actorDocs.set(message.uuid, message);
  const claim = registeredSockets.get("claimContestOutcome");

  const results = await Promise.all([
    claim.call({ socketdata: { userId: "player1" } }, message.uuid),
    claim.call({ socketdata: { userId: "gm1" } }, message.uuid)
  ]);
  assert.deepEqual(results, [true, true]);
  assert.equal(contestOutcomeExecutions, 1);
  assert.equal(state.resolution.status, "completed");
  assert.equal(state.isCompleted, true);
});

test("对抗 GM 核对排在活动 GM 的自动化之后，并复查最终状态", async () => {
  resetState();
  const attacker = makeMockActor("contest-review-attacker", "甲");
  const defender = makeMockActor("contest-review-defender", "乙");
  attacker.testUserPermission = () => true;
  defender.testUserPermission = () => true;
  const state = { attRoll: { total: 12 }, defRoll: { total: 10 } };
  const message = {
    uuid: "ChatMessage.contest-review",
    flags: { "xjzl-system": {
      type: "contest-request", attackerUuid: attacker.uuid, defenderUuid: defender.uuid,
      config: { outcome: {} }, state
    } },
    update: async updates => {
      for (const [path, value] of Object.entries(updates)) state[path.replace("flags.xjzl-system.state.", "")] = value;
    }
  };
  actorDocs.set(message.uuid, message);
  let startExecution;
  let finishExecution;
  const started = new Promise(resolve => { startExecution = resolve; });
  const pending = new Promise(resolve => { finishExecution = resolve; });
  registerContestOutcomeExecutor(async () => {
    startExecution();
    await pending;
    return [];
  });
  const claim = registeredSockets.get("claimContestOutcome").call({ socketdata: { userId: "player1" } }, message.uuid);
  await started;
  const review = registeredSockets.get("reviewContestOutcome").call({ socketdata: { userId: "gm1" } }, message.uuid);
  await Promise.resolve();
  finishExecution();

  const claimResult = await claim;
  const reviewResult = await review;
  registerContestOutcomeExecutor(async () => []);
  assert.equal(claimResult, true);
  assert.equal(reviewResult, false);
  assert.equal(state.resolution.status, "completed");
});

test("结算状态查询仅接受 GM，并核对执行者及实际本地锁", async t => {
  resetState();
  const previousMessages = game.messages;
  const previousUser = game.user;
  const message = {
    id: "recovery-gm-switch",
    flags: { "xjzl-system": { manualDamageResolution: { status: "inProgress", startedBy: playerUser1.id } } }
  };
  game.messages = { get: () => message };
  game.user = playerUser1;
  let running = true;
  registerChatResolutionActivityChecker((id, key) =>
    running && id === message.id && key === "manualDamageResolution"
  );
  t.after(() => {
    game.messages = previousMessages;
    game.user = previousUser;
    registerChatResolutionActivityChecker(() => false);
  });
  const probe = user => registeredSockets.get("isChatResolutionActive").call(
    { socketdata: { userId: user.id } }, message.id, "manualDamageResolution"
  );
  assert.equal(await probe(playerUser1), false);
  assert.equal(await probe(gmUser1), true);
  assert.equal(await probe(gmUser2), true);
  running = false;
  assert.equal(await probe(gmUser2), false);
  running = true;
  message.flags["xjzl-system"].manualDamageResolution.startedBy = gmUser1.id;
  assert.equal(await probe(gmUser1), false);
});

test("管理器事务：禁止两 GM 对同一场重复判胜覆盖，须先撤销再改判", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["甲", "乙", "丙", "丁"]);
  const arena = ArenaManager.getArena(arenaId);
  const r1 = arena.rounds[0];
  const match = r1.nodes[0];

  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: match.id,
    winnerId: match.contestantAId,
    note: "初判"
  }, gmUser1.id);

  await assert.rejects(
    ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId,
      roundId: r1.id,
      matchId: match.id,
      winnerId: match.contestantBId,
      note: "冲突覆盖"
    }, gmUser2.id),
    /如需改判请先撤销原结果/
  );

  await ArenaManager.chatRevealChain;
  assert.equal(ArenaManager.getArena(arenaId).rounds[0].nodes[0].winnerId, match.contestantAId);
  assert.equal(renderedChatCards.length, 1);
  assert.equal(renderedChatCards[0].winner.name, arena.contestants[match.contestantAId].name);

  // 撤销后再改判应成功
  await ArenaManager.executeActionAsGM("clearMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: match.id
  }, gmUser1.id);
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: match.id,
    winnerId: match.contestantBId,
    note: "改判"
  }, gmUser2.id);

  await ArenaManager.chatRevealChain;
  assert.equal(ArenaManager.getArena(arenaId).rounds[0].nodes[0].winnerId, match.contestantBId);
  assert.equal(renderedChatCards.length, 2);
});

test("管理器事务：5人循环赛3人并列第三自动落幕保留全部季军；手动排名拒绝重复项", async () => {
  resetState();
  const arena5Id = await createArenaWithEntrants(["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9", "P10"]);
  let a5 = ArenaManager.getArena(arena5Id);
  for (const node of a5.rounds[0].nodes) {
    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId: arena5Id,
      roundId: a5.rounds[0].id,
      matchId: node.id,
      winnerId: node.contestantAId
    }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startRoundRobin", { arenaId: arena5Id }, gmUser1.id);
  a5 = ArenaManager.getArena(arena5Id);
  const rr = a5.rounds[1];
  const ids = Object.values(rr.robinMatches).reduce((acc, m) => {
    if (!acc.includes(m.contestantAId)) acc.push(m.contestantAId);
    if (!acc.includes(m.contestantBId)) acc.push(m.contestantBId);
    return acc;
  }, []);
  const [p1, p2, p3, p4, p5] = ids;

  // p1=4胜, p2=3胜, p3/p4/p5 各1胜3负连环套并列第三
  for (const m of rr.robinMatches) {
    let winnerId = m.contestantAId;
    if (m.contestantAId === p1 || m.contestantBId === p1) winnerId = p1;
    else if (m.contestantAId === p2 || m.contestantBId === p2) winnerId = p2;
    else if ((m.contestantAId === p3 && m.contestantBId === p4) || (m.contestantAId === p4 && m.contestantBId === p3)) winnerId = p3;
    else if ((m.contestantAId === p4 && m.contestantBId === p5) || (m.contestantAId === p5 && m.contestantBId === p4)) winnerId = p4;
    else winnerId = p5;

    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId: arena5Id,
      roundId: rr.id,
      matchId: m.id,
      winnerId
    }, gmUser1.id);
  }

  // 含重复项且长度多 1 的非法手动排名必须被拒绝
  await assert.rejects(
    ArenaManager.executeActionAsGM("finalizeRoundRobin", {
      arenaId: arena5Id,
      manualRanking: [p1, p1, p2, p3, p4, p5]
    }, gmUser1.id),
    /InvalidManualRanking/
  );

  // 自动落幕必须保留全部 3 位并列季军
  const autoRes = await ArenaManager.executeActionAsGM("finalizeRoundRobin", {
    arenaId: arena5Id
  }, gmUser1.id);
  assert.equal(autoRes.podium.championId, p1);
  assert.equal(autoRes.podium.runnerUpId, p2);
  assert.deepEqual(new Set(autoRes.podium.thirdPlaceIds), new Set([p3, p4, p5]));
  assert.equal(ArenaManager.getArena(arena5Id).rounds[1].robinRankingManual, false);
});

test("管理器事务：开启动画延迟期间撤销决赛，已排队的旧冠军战报必须作废不发送", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["决战甲", "决战乙"], { playAnimations: true });
  const arena = ArenaManager.getArena(arenaId);
  const r1 = arena.rounds[0];
  const finalMatch = r1.nodes[0];

  // 1. 先判甲夺冠（因 playAnimations=true，冠军卡片会进入延迟队列）
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id,
    winnerId: finalMatch.contestantAId,
    note: "误判夺冠"
  }, gmUser1.id);
  assert.equal(ArenaManager.getArena(arenaId).status, "finished");

  // 2. 在 600ms 延迟触发前立即撤销
  await ArenaManager.executeActionAsGM("clearMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id
  }, gmUser1.id);
  assert.equal(ArenaManager.getArena(arenaId).status, "ongoing");
  assert.equal(ArenaManager.getArena(arenaId).podium, null);

  await ArenaManager.chatRevealChain;
  assert.equal(createdChatCards.length, 0, "撤销后旧冠军战报不得再发送");

  // 3. 重新改判乙夺冠，应仅发送乙的新冠军战报
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id,
    winnerId: finalMatch.contestantBId,
    note: "实至名归"
  }, gmUser1.id);

  await ArenaManager.chatRevealChain;
  assert.equal(renderedChatCards.length, 1);
  assert.equal(renderedChatCards[0].cardType, "champion");
  assert.equal(renderedChatCards[0].champion.name, arena.contestants[finalMatch.contestantBId].name);
  assert.equal(renderedChatCards[0].finalNote, "实至名归");
});

test("管理器+视图上下文：3人并列第一经手动裁定后，积分榜按裁定名次展示且不再标红并列", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["一", "二", "三", "四", "五", "六"]);
  let arena = ArenaManager.getArena(arenaId);
  for (const node of arena.rounds[0].nodes) {
    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId,
      roundId: arena.rounds[0].id,
      matchId: node.id,
      winnerId: node.contestantAId
    }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startRoundRobin", { arenaId }, gmUser1.id);
  arena = ArenaManager.getArena(arenaId);
  const rr = arena.rounds[1];
  const [m12, m13, m23] = rr.robinMatches;
  const p1 = m12.contestantAId;
  const p2 = m12.contestantBId;
  const p3 = m13.contestantBId;

  // 制造 3 人各 1 胜 1 负连环套平局
  await ArenaManager.executeActionAsGM("setMatchWinner", { arenaId, roundId: rr.id, matchId: m12.id, winnerId: p1 }, gmUser1.id);
  await ArenaManager.executeActionAsGM("setMatchWinner", { arenaId, roundId: rr.id, matchId: m23.id, winnerId: p2 }, gmUser1.id);
  await ArenaManager.executeActionAsGM("setMatchWinner", { arenaId, roundId: rr.id, matchId: m13.id, winnerId: p3 }, gmUser1.id);

  // GM 手动裁定名次：[p3, p1, p2]
  const res = await ArenaManager.executeActionAsGM("finalizeRoundRobin", {
    arenaId,
    manualRanking: [p3, p1, p2]
  }, gmUser1.id);
  assert.equal(res.podium.championId, p3);
  assert.equal(res.podium.runnerUpId, p1);
  assert.deepEqual(res.podium.thirdPlaceIds, [p2]);
  assert.ok(res.podium.decisionId);

  const latestArena = ArenaManager.getArena(arenaId);
  assert.equal(latestArena.rounds[1].robinRankingManual, true);

  const app = new XJZLArenaApp();
  const bracketCtx = app._prepareBracketContext(latestArena, false);
  const rrCtx = bracketCtx.rounds[1];
  assert.equal(rrCtx.hasManualRanking, true);
  assert.deepEqual(
    rrCtx.standings.map(row => [row.contestantId, row.rank, row.wins, row.losses, row.isTied, row.isTopTied, row.isAdjudicated]),
    [
      [p3, 1, 1, 1, false, false, true],
      [p1, 2, 1, 1, false, false, true],
      [p2, 3, 1, 1, false, false, true]
    ]
  );
});

test("管理器事务：撤销决赛后原样重判同胜者同评语，旧演出必须作废且仅发出1张终章卡", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["卫冕者", "挑战者"], { playAnimations: true });
  const arena = ArenaManager.getArena(arenaId);
  const r1 = arena.rounds[0];
  const finalMatch = r1.nodes[0];

  // 1. 初判 A 夺冠
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id,
    winnerId: finalMatch.contestantAId,
    note: "一剑封喉"
  }, gmUser1.id);
  const firstDecisionId = ArenaManager.getArena(arenaId).podium.decisionId;

  // 2. 在 600ms 延迟战报发出前撤销
  await ArenaManager.executeActionAsGM("clearMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id
  }, gmUser1.id);

  // 3. 原样重判同一胜者与同一评语
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id,
    winnerId: finalMatch.contestantAId,
    note: "一剑封喉"
  }, gmUser1.id);
  const secondDecisionId = ArenaManager.getArena(arenaId).podium.decisionId;
  assert.notEqual(secondDecisionId, firstDecisionId);

  // 验证中间发送了作废旧判决演出的 arenaCancelFx，且旧演出停止后新演出继续
  const cancelCall = socketBroadcasts.find(b => b.name === "arenaCancelFx");
  assert.ok(cancelCall, "撤销决赛后必须广播 arenaCancelFx 作废旧演出");
  assert.equal(cancelCall.payload.decisionId, firstDecisionId);

  await ArenaManager.chatRevealChain;
  assert.equal(renderedChatCards.length, 1, "原样重判后只允许发出 1 张终章卡");
  assert.equal(renderedChatCards[0].cardType, "champion");
});

test("管理器+界面弹窗：奇数晋级弹窗打开后切换擂台再确认，仅推进原擂台且轮次变更会被拒绝", async () => {
  resetState();
  // 擂台 A 与擂台 B 均为 6 人 -> 首轮 3 场 -> 3 人晋级（奇数）
  const arenaAId = await createArenaWithEntrants(["A1", "A2", "A3", "A4", "A5", "A6"]);
  const arenaBId = await createArenaWithEntrants(["B1", "B2", "B3", "B4", "B5", "B6"]);

  for (const id of [arenaAId, arenaBId]) {
    const a = ArenaManager.getArena(id);
    for (const node of a.rounds[0].nodes) {
      await ArenaManager.executeActionAsGM("setMatchWinner", {
        arenaId: id,
        roundId: a.rounds[0].id,
        matchId: node.id,
        winnerId: node.contestantAId
      }, gmUser1.id);
    }
  }

  const app = new XJZLArenaApp();
  app.selectedArenaId = arenaAId;
  app.viewMode = "bracket";

  // 模拟打开擂台 A 的奇数轮空弹窗期间，用户切换到了擂台 B
  dialogWaitImpl = async () => {
    app.selectedArenaId = arenaBId;
    return { oddByeContestantId: null, oddByePreferredSlot: null };
  };

  await app._onAdvanceSequential();

  assert.equal(ArenaManager.getArena(arenaAId).rounds.length, 2, "原擂台 A 应被推进至第 2 轮");
  assert.equal(ArenaManager.getArena(arenaBId).rounds.length, 1, "切换后的擂台 B 不得被误推进");

  // 若携带过期 expectedRoundId 再次提交，后端必须拒绝
  const staleRoundId = ArenaManager.getArena(arenaAId).rounds[0].id;
  await assert.rejects(
    ArenaManager.executeActionAsGM("advanceSequential", {
      arenaId: arenaAId,
      expectedRoundId: staleRoundId
    }, gmUser1.id),
    /RoundChanged/
  );
});

test("管理器+视图：4人循环赛第2名3人并列时禁止自动拆分名次，必须手动裁定", async () => {
  resetState();
  // 8 人首轮打 4 场 -> 4 人晋级循环赛
  const arenaId = await createArenaWithEntrants(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"]);
  let arena = ArenaManager.getArena(arenaId);
  for (const node of arena.rounds[0].nodes) {
    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId,
      roundId: arena.rounds[0].id,
      matchId: node.id,
      winnerId: node.contestantAId
    }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startRoundRobin", { arenaId }, gmUser1.id);
  arena = ArenaManager.getArena(arenaId);
  const rr = arena.rounds[1];
  const ids = rr.robinMatches.reduce((acc, m) => {
    if (!acc.includes(m.contestantAId)) acc.push(m.contestantAId);
    if (!acc.includes(m.contestantBId)) acc.push(m.contestantBId);
    return acc;
  }, []);
  const [p1, p2, p3, p4] = ids;

  // p1 全胜（3胜0负），p2/p3/p4 各1胜2负连环套并列第2名
  for (const m of rr.robinMatches) {
    let winnerId = m.contestantAId;
    if (m.contestantAId === p1 || m.contestantBId === p1) winnerId = p1;
    else if ((m.contestantAId === p2 && m.contestantBId === p3) || (m.contestantAId === p3 && m.contestantBId === p2)) winnerId = p2;
    else if ((m.contestantAId === p3 && m.contestantBId === p4) || (m.contestantAId === p4 && m.contestantBId === p3)) winnerId = p3;
    else winnerId = p4;

    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId,
      roundId: rr.id,
      matchId: m.id,
      winnerId
    }, gmUser1.id);
  }

  const app = new XJZLArenaApp();
  const bracketCtx = app._prepareBracketContext(ArenaManager.getArena(arenaId), true);
  assert.equal(bracketCtx.advanceCtx.hasTopTie, false);
  assert.equal(bracketCtx.advanceCtx.hasRunnerUpTie, true);

  await assert.rejects(
    ArenaManager.executeActionAsGM("finalizeRoundRobin", { arenaId }, gmUser1.id),
    /RoundRobinPodiumTie/
  );

  // 经 GM 手动裁定后可顺利落幕
  const res = await ArenaManager.executeActionAsGM("finalizeRoundRobin", {
    arenaId,
    manualRanking: [p1, p3, p4, p2]
  }, gmUser1.id);
  assert.deepEqual(res.podium, {
    championId: p1,
    runnerUpId: p3,
    thirdPlaceIds: [p4],
    decisionId: res.podium.decisionId
  });
});

test("管理器事务：关闭动画后再撤销决赛，仍应广播作废旧冠军演出", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["甲", "乙"], { playAnimations: true });
  const arena = ArenaManager.getArena(arenaId);
  const r1 = arena.rounds[0];
  const finalMatch = r1.nodes[0];

  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id,
    winnerId: finalMatch.contestantAId
  }, gmUser1.id);
  const revokedDecisionId = ArenaManager.getArena(arenaId).podium.decisionId;

  // 裁决后关闭擂台动画开关，再点击撤销
  await ArenaManager.executeActionAsGM("updateArenaSettings", {
    arenaId,
    settings: { playAnimations: false }
  }, gmUser1.id);

  await ArenaManager.executeActionAsGM("clearMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id
  }, gmUser1.id);

  const cancelCall = socketBroadcasts.find(
    b => b.name === "arenaCancelFx" && b.payload.decisionId === revokedDecisionId
  );
  assert.ok(cancelCall, "即使后续关闭动画设置，撤销仍应广播 arenaCancelFx 停止已播出的冠军演出");
});

test("管理器事务：在聊天模板异步渲染期间撤销决赛，渲染完成后不得再发送旧冠军卡", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["甲", "乙"], { playAnimations: false });
  const arena = ArenaManager.getArena(arenaId);
  const r1 = arena.rounds[0];
  const finalMatch = r1.nodes[0];

  let markRenderStarted;
  const renderStarted = new Promise(resolve => { markRenderStarted = resolve; });
  let releaseRender;
  const renderGate = new Promise(resolve => { releaseRender = resolve; });

  renderTemplateImpl = async (_tpl, data) => {
    renderedChatCards.push(structuredClone(data));
    markRenderStarted();
    await renderGate;
    return JSON.stringify(data);
  };

  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id,
    winnerId: finalMatch.contestantAId
  }, gmUser1.id);

  // 等待模板渲染进入异步挂起阶段
  await renderStarted;

  // 渲染尚未完成时撤销决赛结果
  await ArenaManager.executeActionAsGM("clearMatchWinner", {
    arenaId,
    roundId: r1.id,
    matchId: finalMatch.id
  }, gmUser1.id);

  // 放行渲染完成，验证不会创建聊天消息
  releaseRender();
  await ArenaManager.chatRevealChain;
  assert.equal(renderedChatCards.length, 1);
  assert.equal(createdChatCards.length, 0, "模板渲染期间撤销后，不得继续创建旧冠军聊天消息");
});

test("管理器+界面弹窗：打开判胜弹窗期间有人调整对位，旧弹窗提交必须被拒绝", async () => {
  resetState();
  const arenaId = await createArenaWithEntrants(["甲", "乙", "丙", "丁"]);
  const arena = ArenaManager.getArena(arenaId);
  const r1 = arena.rounds[0];
  const m0 = r1.nodes[0];
  const m1 = r1.nodes[1];

  const app = new XJZLArenaApp();
  app.selectedArenaId = arenaId;
  app.viewMode = "bracket";

  // 弹窗打开时为 m0 (A vs B)；等待确认期间另一位 GM 把 m0 的 B 与 m1 的 B 互换
  dialogWaitImpl = async () => {
    await ArenaManager.executeActionAsGM("swapMatchContestants", {
      arenaId,
      roundId: r1.id,
      matchIdA: m0.id,
      sideA: "B",
      matchIdB: m1.id,
      sideB: "B"
    }, gmUser2.id);
    return { note: `击败 ${arena.contestants[m0.contestantBId].name}` };
  };

  await app._onJudgeMatchWinner(null, {
    dataset: {
      roundId: r1.id,
      matchId: m0.id,
      winnerId: m0.contestantAId,
      loserId: m0.contestantBId,
      winnerName: arena.contestants[m0.contestantAId].name,
      loserName: arena.contestants[m0.contestantBId].name
    }
  });

  const latest = ArenaManager.getArena(arenaId);
  assert.equal(latest.rounds[0].nodes[0].winnerId, null, "对位变更后旧判胜弹窗不得写入胜者");
  assert.equal(latest.rounds[0].nodes[0].note, "");
  assert.ok(uiWarnings.some(msg => msg.includes("MatchPairChanged")));
});

test("管理器事务：6人循环赛真实并列触发2人加赛后落幕，断言加赛名单且保留两位并列季军", async () => {
  resetState();
  // 12 人首轮打 6 场 -> 6 人晋级循环赛
  const arenaId = await createArenaWithEntrants([
    "甲", "乙", "丙", "丁", "戊", "己",
    "庚", "辛", "壬", "癸", "子", "丑"
  ]);
  let arena = ArenaManager.getArena(arenaId);
  for (const node of arena.rounds[0].nodes) {
    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId,
      roundId: arena.rounds[0].id,
      matchId: node.id,
      winnerId: node.contestantAId
    }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startRoundRobin", { arenaId }, gmUser1.id);
  arena = ArenaManager.getArena(arenaId);
  const rr = arena.rounds[1];
  const ids = rr.robinMatches.reduce((acc, m) => {
    if (!acc.includes(m.contestantAId)) acc.push(m.contestantAId);
    if (!acc.includes(m.contestantBId)) acc.push(m.contestantBId);
    return acc;
  }, []);
  const [a, b, c, d, e, f] = ids;

  // a/b/c/d 同为 3 胜 2 负（相互战绩 a/b 各 2 胜并列第 1，c/d 各 1 胜并列第 3），e 2 胜、f 1 胜
  const winnerMatrix = new Map([
    [[a, b].sort().join("-"), a], [[a, c].sort().join("-"), a], [[a, d].sort().join("-"), d],
    [[a, e].sort().join("-"), a], [[a, f].sort().join("-"), f],
    [[b, c].sort().join("-"), b], [[b, d].sort().join("-"), b],
    [[b, e].sort().join("-"), e], [[b, f].sort().join("-"), b],
    [[c, d].sort().join("-"), c], [[c, e].sort().join("-"), c], [[c, f].sort().join("-"), c],
    [[d, e].sort().join("-"), d], [[d, f].sort().join("-"), d],
    [[e, f].sort().join("-"), e]
  ]);
  for (const m of rr.robinMatches) {
    const key = [m.contestantAId, m.contestantBId].sort().join("-");
    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId,
      roundId: rr.id,
      matchId: m.id,
      winnerId: winnerMatrix.get(key)
    }, gmUser1.id);
  }

  // 经管理器真实触发加赛，断言加赛仅包含 [a, b]
  await ArenaManager.executeActionAsGM("startTiebreakerRound", { arenaId }, gmUser1.id);
  arena = ArenaManager.getArena(arenaId);
  assert.equal(arena.rounds.length, 3);
  const tieRound = arena.rounds[2];
  assert.equal(tieRound.robinMatches.length, 1);
  assert.deepEqual(
    new Set([tieRound.robinMatches[0].contestantAId, tieRound.robinMatches[0].contestantBId]),
    new Set([a, b])
  );

  // 加赛 b 击败 a 后落幕，断言保留 c、d 两位并列季军
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: tieRound.id,
    matchId: tieRound.robinMatches[0].id,
    winnerId: b
  }, gmUser1.id);
  const finalRes = await ArenaManager.executeActionAsGM("finalizeRoundRobin", { arenaId }, gmUser1.id);
  assert.equal(finalRes.podium.championId, b);
  assert.equal(finalRes.podium.runnerUpId, a);
  assert.deepEqual(new Set(finalRes.podium.thirdPlaceIds), new Set([c, d]));
});

test("客户端动画开关：关闭 enableArenaAnimations 仅屏蔽本机浮层演出，不阻断他人广播与战报", async () => {
  resetState();
  enableArenaAnimationsClient = false;

  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "闭演测试",
    settings: { broadcastDraw: true, broadcastMatchResult: true, playAnimations: true }
  }, gmUser1.id);

  const pActor = makeMockActor("p_hero", "少侠");
  pActor.testUserPermission = (u, lvl) => u.id === playerUser1.id && lvl <= CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
  const npcActor = makeMockActor("npc_opp", "秘境高手");
  npcActor.system = { info: { title: "隐士", sect: "shaolin" }, cultivation: { realmLevel: 5 } };

  const c1 = await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: pActor.uuid }, gmUser1.id);
  const c2 = await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: npcActor.uuid }, gmUser1.id);
  await ArenaManager.executeActionAsGM("toggleContestantHideDetails", { arenaId, contestantId: c2.contestantId, hideDetails: true }, gmUser1.id);
  await ArenaManager.executeActionAsGM("startDrawing", { arenaId }, gmUser1.id);

  await ArenaManager.executeActionAsGM("playerDraw", { arenaId, drawerId: c1.contestantId }, playerUser1.id);

  // 关闭个人动画后，本机不得创建浮层
  assert.equal(appendedOverlays.length, 0);

  // 但活动 GM 仍必须广播 arenaPlayFx 给全员（供开启的客户端观看），且 reelCandidates 不得泄露隐藏门派/境界
  const fxCall = socketBroadcasts.find(b => b.name === "arenaPlayFx");
  assert.ok(fxCall);
  assert.ok(Array.isArray(fxCall.payload.reelCandidates));
  assert.equal(fxCall.payload.reelCandidates.length, 1);
  assert.equal(fxCall.payload.reelCandidates[0].name, "秘境高手");
  assert.equal("sect" in fxCall.payload.reelCandidates[0], false);
  assert.equal("realmLabel" in fxCall.payload.reelCandidates[0], false);

  // 重新开启后可正常播放；运行中关闭应立即清理
  enableArenaAnimationsClient = true;
  queueArenaFx({
    eventId: "manual_fx_1",
    kind: "batch_complete",
    arenaName: "闭演测试",
    roundLabel: "第 1 轮"
  });
  assert.equal(appendedOverlays.length, 1);
  await game.settings.set("xjzl-system", "enableArenaAnimations", false);

  await ArenaManager.chatRevealChain;
  assert.equal(createdChatCards.length, 1);
});

test("对阵表自身高亮：仅非 GM 玩家标记所属场次与缩放选项，GM 保持全局视图无冗余高亮", async () => {
  resetState();
  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "高亮测试",
    settings: { broadcastDraw: false, broadcastMatchResult: false, playAnimations: false }
  }, gmUser1.id);

  const a1 = makeMockActor("u1", "玩家甲");
  a1.testUserPermission = (u, lvl) => u.id === playerUser1.id && lvl <= CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
  const a2 = makeMockActor("u2", "江湖乙");
  const a3 = makeMockActor("u3", "江湖丙");
  const a4 = makeMockActor("u4", "江湖丁");

  for (const actor of [a1, a2, a3, a4]) {
    await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: actor.uuid }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startDrawing", { arenaId }, gmUser1.id);
  await ArenaManager.executeActionAsGM("gmBatchDraw", { arenaId }, gmUser1.id);

  const arena = ArenaManager.getArena(arenaId);
  const app = new XJZLArenaApp();

  // GM 视角不标红/蓝个人场次，并输出缩放读数
  game.user = gmUser1;
  const gmCtx = app._prepareBracketContext(arena, true);
  assert.equal(gmCtx.hasMyMatches, false);
  assert.equal(gmCtx.showToolbar, true);
  assert.equal(gmCtx.bracketZoom, 1);
  assert.equal(gmCtx.zoomPercent, 100);

  // 玩家视角准确命中玩家甲所在的那 1 场
  game.user = playerUser1;
  const playerCtx = app._prepareBracketContext(arena, false);
  assert.equal(playerCtx.hasMyMatches, true);
  assert.equal(playerCtx.showToolbar, true);
  const mySlots = playerCtx.rounds[0].slots.filter(s => s.isMyMatch);
  assert.equal(mySlots.length, 1);
});

test("权限隔离：非 GM 玩家不可进入筹备界面，首轮筹备中在大厅拦截、重抽筹备中退回对阵表", async () => {
  resetState();
  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "筹备隔离测试",
    settings: { broadcastDraw: false, broadcastMatchResult: false, playAnimations: false }
  }, gmUser1.id);

  const a1 = makeMockActor("p1", "甲");
  const a2 = makeMockActor("p2", "乙");
  await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: a1.uuid }, gmUser1.id);
  await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: a2.uuid }, gmUser1.id);

  // 1. 首轮筹备期：玩家在大厅看到 canEnter=false，尝试进入被拦截且保持在 lobby
  game.user = playerUser1;
  const playerApp = new XJZLArenaApp();
  playerApp.render = async () => playerApp;
  const lobbyCtx = await playerApp._prepareContext();
  assert.equal(lobbyCtx.arenas[0].canEnter, false);
  assert.equal(lobbyCtx.quickArena, null);

  await playerApp._onEnterArena(null, { dataset: { arenaId } });
  assert.equal(playerApp.viewMode, "lobby");
  assert.equal(playerApp.selectedArenaId, null);

  // 即使外部误置为 draft，_prepareContext 也必须重定向回 lobby 且不生成 draftCtx
  playerApp.selectedArenaId = arenaId;
  playerApp.viewMode = "draft";
  const redirectedCtx = await playerApp._prepareContext();
  assert.equal(redirectedCtx.isLobby, true);
  assert.equal(redirectedCtx.isDraft, false);
  assert.equal(redirectedCtx.draftCtx, null);

  // 2. 开启抽签后可进入，完赛并进入第 2 轮重抽筹备时，玩家仍不可看 draft，自动保持在 bracket
  game.user = gmUser1;
  await ArenaManager.executeActionAsGM("startDrawing", { arenaId }, gmUser1.id);
  await ArenaManager.executeActionAsGM("gmBatchDraw", { arenaId }, gmUser1.id);
  const arenaAfterDraw = ArenaManager.getArena(arenaId);
  await ArenaManager.executeActionAsGM("setMatchWinner", {
    arenaId,
    roundId: arenaAfterDraw.rounds[0].id,
    matchId: arenaAfterDraw.rounds[0].nodes[0].id,
    winnerId: arenaAfterDraw.rounds[0].nodes[0].contestantAId
  }, gmUser1.id);

  // 加一人后重开测试：用 4 人产生第 2 轮重抽
  const { arenaId: arena4Id } = await ArenaManager.executeActionAsGM("createArena", { name: "重抽隔离" }, gmUser1.id);
  for (let i = 1; i <= 4; i++) {
    const actor = makeMockActor(`r${i}`, `侠${i}`);
    await ArenaManager.executeActionAsGM("addContestant", { arenaId: arena4Id, actorUuid: actor.uuid }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startDrawing", { arenaId: arena4Id }, gmUser1.id);
  await ArenaManager.executeActionAsGM("gmBatchDraw", { arenaId: arena4Id }, gmUser1.id);
  const a4 = ArenaManager.getArena(arena4Id);
  for (const node of a4.rounds[0].nodes) {
    await ArenaManager.executeActionAsGM("setMatchWinner", {
      arenaId: arena4Id,
      roundId: a4.rounds[0].id,
      matchId: node.id,
      winnerId: node.contestantAId
    }, gmUser1.id);
  }
  await ArenaManager.executeActionAsGM("startRedrawDraft", { arenaId: arena4Id }, gmUser1.id);

  game.user = playerUser1;
  playerApp.selectedArenaId = arena4Id;
  playerApp.viewMode = "draft";
  const redrawPlayerCtx = await playerApp._prepareContext();
  assert.equal(redrawPlayerCtx.isBracket, true);
  assert.equal(redrawPlayerCtx.activeArena.canViewDraft, false);
  assert.equal(redrawPlayerCtx.draftCtx, null);
});

test("抽签演出防剧透与经典长尾滚轮：首帧错开目标、末段留缓冲位、揭晓面与战印默认隐藏", async () => {
  resetState();
  const fs = await import("node:fs");
  const css = fs.readFileSync(new URL("../styles/components/_arena-fx.css", import.meta.url), "utf8");

  // 确认揭晓面与战印在默认状态下均显式 display: none，且仅在 .is-revealed 后显示
  assert.match(css, /\.xjzl-arena-fx-overlay\s+\.xjzl-arena-fx-reveal-face\s*\{[^}]*display:\s*none\b/);
  assert.match(css, /\.xjzl-arena-fx-overlay\.is-revealed\s+\.xjzl-arena-fx-reveal-face\s*\{[^}]*display:\s*flex\b/);
  assert.match(css, /\.xjzl-arena-fx-overlay\s+\.xjzl-arena-fx-clash\s*\{[^}]*display:\s*none\b/);
  assert.match(css, /\.xjzl-arena-fx-overlay\.is-revealed\s+\.xjzl-arena-fx-clash\s*\{[^}]*display:\s*flex\b/);

  const prevCreate = document.createElement;
  const createdNodes = [];
  document.createElement = (tag) => {
    const classes = new Set();
    const node = {
      tag,
      _className: "",
      get className() {
        return [...classes].join(" ");
      },
      set className(val) {
        classes.clear();
        for (const c of String(val || "").split(/\s+/).filter(Boolean)) classes.add(c);
        this._className = [...classes].join(" ");
      },
      textContent: "",
      innerHTML: "",
      style: {},
      dataset: {},
      children: [],
      classList: {
        add: (...args) => args.forEach(a => classes.add(a)),
        remove: (...args) => args.forEach(a => classes.delete(a)),
        contains: (c) => classes.has(c)
      },
      setAttribute(k, v) {
        this[k] = v;
      },
      addEventListener() {},
      append(...nodes) {
        this.children.push(...nodes);
      },
      remove() {}
    };
    createdNodes.push(node);
    return node;
  };

  try {
    queueArenaFx({
      eventId: "no_spoiler_fx_1",
      kind: "pair",
      arenaName: "防剧透测试",
      roundLabel: "第 1 轮",
      drawer: { id: "c1", name: "程遗青", img: "a.png" },
      opponent: { id: "c2", name: "刘克猎", img: "b.png" },
      reelCandidates: [
        { id: "c2", name: "刘克猎", img: "b.png" },
        { id: "c3", name: "楚静尘", img: "c.png" },
        { id: "c4", name: "沐昂", img: "d.png" }
      ]
    });

    assert.equal(appendedOverlays.length, 1);
    const overlay = appendedOverlays[0];
    assert.equal(overlay.classList.contains("is-revealed"), false);
    assert.equal(overlay.classList.contains("is-locking"), false);

    // 验证中央已替换为玄机演武星盘，而非旧版竹筒
    const astrolabe = createdNodes.find(n => n.classList.contains("xjzl-arena-fx-astrolabe"));
    assert.ok(astrolabe, "中央应渲染玄机演武星盘徽记");

    const track = createdNodes.find(n => n.classList.contains("xjzl-arena-fx-reel-track"));
    assert.ok(track, "应构建悬念轮盘轨道");
    assert.ok(track.children.length >= 34, "轮盘序列应包含足够多候选人与尾部缓冲格以支撑长尾减速");
    assert.equal(track.children[0].classList.contains("is-target"), false, "轮盘起转首格不得停留在最终对手上");
    assert.equal(track.children[track.children.length - 2].classList.contains("is-target"), true, "最终目标应位于近失项之后并保有下缘缓冲格");
    assert.equal(track.children[track.children.length - 3].classList.contains("is-target"), false, "近失前格应为非目标对手以制造悬念");

    const revealFaces = createdNodes.filter(n => n.classList.contains("xjzl-arena-fx-reveal-face"));
    assert.equal(revealFaces.length, 1, "揭晓卡面必须仅由单一 .xjzl-arena-fx-reveal-face 统一承接");
  } finally {
    stopAllArenaFx();
    document.createElement = prevCreate;
  }

  // 验证随机变速慢速段：进入慢速后可分别再滑过 0/1/2/3 人，全程单调递增且停在目标格
  const { createReelMotionProfile, evaluateReelPosition, ARENA_FX_TIMING } = await import("../module/managers/arena-fx-manager.mjs");
  const prevEndPositions = [];
  for (const extra of [0, 1, 2, 3]) {
    const profile = createReelMotionProfile(34, extra);
    assert.equal(profile.extraSlow, extra);
    assert.ok(profile.revealAt < ARENA_FX_TIMING.SINGLE_SUSPENSE_MS, `慢速挡位 ${extra} 必须在聊天下发前完成揭晓`);

    const pStart = evaluateReelPosition(0, profile);
    const pFastEnd = evaluateReelPosition(profile.tFast, profile);
    const pMidSlow = evaluateReelPosition(profile.tFast + profile.tSlow * 0.5, profile);
    const pStop = evaluateReelPosition(profile.spinDuration, profile);

    assert.equal(pStart, 0);
    assert.equal(pStop, 34);
    assert.ok(pFastEnd < pMidSlow && pMidSlow < pStop, "进入慢速区后须持续向前爬行不可倒流或停滞");

    const remainingInSlow = 34 - pFastEnd;
    prevEndPositions.push(remainingInSlow);
  }
  assert.ok(prevEndPositions[0] < 1.5, "0 挡应接近立即刹停");
  assert.ok(prevEndPositions[1] > 2 && prevEndPositions[1] < 2.6, "1 挡进入慢速后应再多走过约 1 人");
  assert.ok(prevEndPositions[2] > 3 && prevEndPositions[2] < 3.6, "2 挡进入慢速后应再多走过约 2 人");
  assert.ok(prevEndPositions[3] > 4 && prevEndPositions[3] < 4.8, "3 挡进入慢速后应再多走过约 3 人");
});

test("相机重定位：非 100% 旧缩放状态下新渲染画布不得因未缩放 DOM 坐标产生偏移", () => {
  resetState();
  const app = new XJZLArenaApp();
  app.viewMode = "bracket";
  app.bracketZoom = 0.55; // 模拟此前缩放比例不为 100%
  app.bracketPan = { x: -320, y: -180 };

  // 模拟新渲染后尚未应用 transform 的 DOM（getBoundingClientRect 为未缩放 1.0 尺寸）
  const canvasEl = {
    offsetWidth: 1600,
    offsetHeight: 900,
    style: {},
    classList: { add() {}, remove() {} },
    getBoundingClientRect: () => ({ left: 100, top: 80, width: 1600, height: 900 })
  };
  const round2El = {
    offsetLeft: 300,
    offsetTop: 220,
    offsetWidth: 1000,
    offsetHeight: 200,
    clientLeft: 0,
    clientTop: 0,
    offsetParent: canvasEl,
    getBoundingClientRect: () => ({ left: 400, top: 300, width: 1000, height: 200 })
  };
  const round1El = {
    offsetLeft: 200,
    offsetTop: 520,
    offsetWidth: 1200,
    offsetHeight: 200,
    clientLeft: 0,
    clientTop: 0,
    offsetParent: canvasEl,
    getBoundingClientRect: () => ({ left: 300, top: 600, width: 1200, height: 200 })
  };
  const treeEl = {
    offsetWidth: 1600,
    offsetHeight: 900,
    offsetLeft: 0,
    offsetTop: 0,
    offsetParent: canvasEl,
    querySelectorAll: (sel) => (sel === ".arena-round-row" ? [round1El, round2El] : []),
    querySelector: () => null
  };
  const viewportEl = {
    clientWidth: 1000,
    clientHeight: 600,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    classList: { add() {}, remove() {} }
  };
  const readoutEl = { textContent: "" };

  app.element = {
    querySelector: (sel) => {
      if (sel === ".arena-bracket-viewport") return viewportEl;
      if (sel === ".arena-bracket-canvas") return canvasEl;
      if (sel === ".arena-bracket-tree") return treeEl;
      if (sel === ".arena-zoom-readout") return readoutEl;
      return null;
    },
    querySelectorAll: () => []
  };

  app._frameInitialCamera({ fitAll: false, smooth: false });

  // 正确焦点：round2El 局部中心 (300 + 500 = 800, 220 + 100 = 320)，目标缩放 (1000-88)/1000 = 0.912
  const expectedZoom = 0.912;
  const expectedPanX = 1000 * 0.5 - 800 * expectedZoom;
  const expectedPanY = 600 * 0.48 - 320 * expectedZoom;

  assert.equal(app.bracketZoom, expectedZoom);
  assert.ok(Math.abs(app.bracketPan.x - expectedPanX) < 0.01, `panX=${app.bracketPan.x} 应精确居中于 ${expectedPanX}`);
  assert.ok(Math.abs(app.bracketPan.y - expectedPanY) < 0.01, `panY=${app.bracketPan.y} 应精确居中于 ${expectedPanY}`);
  assert.match(canvasEl.style.transform, /scale\(0\.912\)/);
});

test("暗签权限与多 GM 交接：非 GM 拒绝，主/副 GM 共享且玩家视图不暴露", async () => {
  resetState();
  ArenaManager.registerSettings();
  assert.equal(registeredSettings.has("xjzl-system.arenaRigging"), false);

  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "暗签共享测试",
    settings: { broadcastDraw: false, broadcastMatchResult: false, playAnimations: false }
  }, gmUser1.id);
  const a1 = makeMockActor("rig1", "张无忌");
  const a2 = makeMockActor("rig2", "赵敏");
  const a3 = makeMockActor("rig3", "周芷若");
  const a4 = makeMockActor("rig4", "小昭");
  const ids = [];
  for (const actor of [a1, a2, a3, a4]) {
    const r = await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: actor.uuid }, gmUser1.id);
    ids.push(r.contestantId);
  }

  // 非 GM 调用被拒绝
  await assert.rejects(
    () => ArenaManager.executeActionAsGM("setRigging", {
      arenaId,
      scope: "draft",
      rigging: { pairs: [[ids[0], ids[1]]], randomByeId: null }
    }, playerUser1.id),
    /GM/
  );

  // 副 GM 也能设置暗签，交接后活动 GM 读取到同一份配置
  const saved = await ArenaManager.executeActionAsGM("setRigging", {
    arenaId,
    scope: "draft",
    rigging: { pairs: [[ids[0], ids[1]]], randomByeId: null }
  }, gmUser2.id);
  assert.deepEqual(saved.rigging.pairs, [[ids[0], ids[1]]]);
  assert.deepEqual(ArenaManager.getArena(arenaId).draft.rigging.pairs, [[ids[0], ids[1]]]);

  // 玩家视图上下文不暴露任何暗签字段
  const app = new XJZLArenaApp();
  const arena = ArenaManager.getArena(arenaId);
  const playerDraftCtx = app._prepareDraftContext(arena, false, arena.draft.rigging);
  assert.equal(playerDraftCtx.hasRigging, false);
  assert.equal(playerDraftCtx.riggingCount, 0);
  assert.equal(playerDraftCtx.canManageRigging, false);
  assert.equal(playerDraftCtx.contestants.some(c => Boolean(c.riggingPairLabel) || c.isRiggedRandomBye), false);
});

test("暗签全流程：筹备清理、开启抽签迁移、单抽生效、战报零泄露与抽完即焚", async () => {
  resetState();
  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "暗签全流程测试",
    settings: { broadcastDraw: true, broadcastMatchResult: false, playAnimations: true }
  }, gmUser1.id);

  const p1 = makeMockActor("fp1", "令狐冲");
  p1.testUserPermission = (u) => u.id === playerUser1.id;
  const n2 = makeMockActor("fn2", "东方不败");
  const n3 = makeMockActor("fn3", "任我行");
  const n4 = makeMockActor("fn4", "岳不群");
  const n5 = makeMockActor("fn5", "左冷禅");

  const ids = [];
  for (const actor of [p1, n2, n3, n4, n5]) {
    const r = await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: actor.uuid }, gmUser1.id);
    ids.push(r.contestantId);
  }

  // 设暗签：[p1, n2] 配对，暗定随机轮空 n5，再设 [n3, n4] 后勾手动轮空检查原子清理
  await ArenaManager.executeActionAsGM("setRigging", {
    arenaId,
    scope: "draft",
    rigging: { pairs: [[ids[0], ids[1]], [ids[2], ids[3]]], randomByeId: ids[4] }
  }, gmUser1.id);

  await ArenaManager.executeActionAsGM("setManualBye", {
    arenaId,
    contestantId: ids[3],
    enabled: true,
    preferredSlot: null
  }, gmUser1.id);

  assert.deepEqual(ArenaManager.getArena(arenaId).draft.rigging, {
    pairs: [[ids[0], ids[1]]],
    randomByeId: null
  });

  // 取消 n4 手动轮空并把 n5 设为暗定随机轮空
  await ArenaManager.executeActionAsGM("setManualBye", {
    arenaId,
    contestantId: ids[3],
    enabled: false
  }, gmUser1.id);
  await ArenaManager.executeActionAsGM("setRigging", {
    arenaId,
    scope: "draft",
    rigging: { pairs: [[ids[0], ids[1]]], randomByeId: ids[4] }
  }, gmUser1.id);

  // 开启抽签：draft.rigging 自动迁移到 round.drawState.rigging
  const { roundId } = await ArenaManager.executeActionAsGM("startDrawing", { arenaId }, gmUser1.id);
  assert.equal(ArenaManager.getArena(arenaId).draft, null);
  assert.deepEqual(ArenaManager.getArena(arenaId).rounds[0].drawState.rigging, {
    pairs: [[ids[0], ids[1]]],
    randomByeId: ids[4]
  });

  // 玩家亲自抽签：必中 n2
  const draw1 = await ArenaManager.executeActionAsGM("playerDraw", { arenaId, drawerId: ids[0] }, playerUser1.id);
  assert.equal(draw1.entry.kind, "pair");
  assert.equal(draw1.entry.opponentId, ids[1]);
  assert.equal(draw1.completed, false);
  // [p1, n2] 已消化，仅保留 randomByeId: n5
  assert.deepEqual(ArenaManager.getArena(arenaId).rounds[0].drawState.rigging, {
    pairs: [],
    randomByeId: ids[4]
  });

  // 演出广播 payload 不含任何暗签字段
  const fxPayloads = socketBroadcasts.filter(b => b.name === "arenaPlayFx");
  assert.equal(fxPayloads.length, 1);
  assert.equal(JSON.stringify(fxPayloads[0].payload).includes("rigging"), false);

  // drawing 阶段中途增设暗签并由 GM 一键补抽剩余
  await ArenaManager.executeActionAsGM("setRigging", {
    arenaId,
    scope: "drawing",
    roundId,
    rigging: { pairs: [[ids[2], ids[3]]], randomByeId: ids[4] }
  }, gmUser1.id);
  await ArenaManager.executeActionAsGM("gmBatchDraw", { arenaId }, gmUser1.id);

  const arenaAfter = ArenaManager.getArena(arenaId);
  assert.equal(arenaAfter.status, "ongoing");
  const roundAfter = arenaAfter.rounds[0];
  const byeNode = roundAfter.nodes.find(n => n.type === "bye");
  assert.equal(byeNode.contestantId, ids[4]);
  assert.equal(byeNode.byeSource, "random");

  // 整轮抽签完成后抽完即焚，drawState.rigging 被彻底删除
  assert.equal(roundAfter.drawState.rigging, undefined);
  assert.equal(JSON.stringify(arenaAfter).includes("rigging"), false);
});

test("暗签新增选手清理：3人暗定轮空→加第4人立刻清除→加第5人不会复活旧暗轮空", async () => {
  resetState();
  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "新增选手清理测试",
    settings: { broadcastDraw: false, broadcastMatchResult: false, playAnimations: false }
  }, gmUser1.id);

  const ids = [];
  for (let i = 1; i <= 3; i++) {
    const actor = makeMockActor(`add_rig_${i}`, `侠客${i}`);
    const r = await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: actor.uuid }, gmUser1.id);
    ids.push(r.contestantId);
  }

  await ArenaManager.executeActionAsGM("setRigging", {
    arenaId,
    scope: "draft",
    rigging: { pairs: [], randomByeId: ids[2] }
  }, gmUser1.id);
  assert.equal(ArenaManager.getArena(arenaId).draft.rigging.randomByeId, ids[2]);

  const a4 = makeMockActor("add_rig_4", "侠客4");
  await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: a4.uuid }, gmUser1.id);
  assert.equal(ArenaManager.getArena(arenaId).draft.rigging, undefined);

  const a5 = makeMockActor("add_rig_5", "侠客5");
  await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: a5.uuid }, gmUser1.id);
  assert.equal(ArenaManager.getArena(arenaId).draft.rigging, undefined);
});

test("暗签并发保护与末位轮空只读：旧基线保存被拒绝，仅剩暗定轮空时不可再点开编辑", async () => {
  resetState();
  const { arenaId } = await ArenaManager.executeActionAsGM("createArena", {
    name: "暗签并发测试",
    settings: { broadcastDraw: false, broadcastMatchResult: false, playAnimations: false }
  }, gmUser1.id);

  const ids = [];
  for (let i = 1; i <= 3; i++) {
    const actor = makeMockActor(`conc_rig_${i}`, `选手${i}`);
    const r = await ArenaManager.executeActionAsGM("addContestant", { arenaId, actorUuid: actor.uuid }, gmUser1.id);
    ids.push(r.contestantId);
  }

  // GM A 打开空白弹窗得到 expectedRigging = { pairs: [], randomByeId: null }
  const snapshotA = { pairs: [], randomByeId: null };

  // GM B 先保存了一组暗签
  await ArenaManager.executeActionAsGM("setRigging", {
    arenaId,
    scope: "draft",
    rigging: { pairs: [[ids[0], ids[1]]], randomByeId: ids[2] },
    expectedRigging: snapshotA
  }, gmUser2.id);

  // GM A 用旧基线保存空白配置，必须被拒绝，GM B 的暗签完好保留
  await assert.rejects(
    () => ArenaManager.executeActionAsGM("setRigging", {
      arenaId,
      scope: "draft",
      rigging: { pairs: [], randomByeId: null },
      expectedRigging: snapshotA
    }, gmUser1.id),
    /RiggingChanged/
  );
  assert.deepEqual(ArenaManager.getArena(arenaId).draft.rigging, {
    pairs: [[ids[0], ids[1]]],
    randomByeId: ids[2]
  });

  // 开启抽签并抽掉 [ids[0], ids[1]] 后，仅剩暗定轮空者 ids[2]，界面应只读显示
  await ArenaManager.executeActionAsGM("startDrawing", { arenaId }, gmUser1.id);
  await ArenaManager.executeActionAsGM("playerDraw", { arenaId, drawerId: ids[0] }, gmUser1.id);

  const arenaAfterDraw = ArenaManager.getArena(arenaId);
  const app = new XJZLArenaApp();
  const drawingCtx = app._prepareDrawingContext(
    arenaAfterDraw,
    true,
    arenaAfterDraw.rounds[0].drawState.rigging
  );
  assert.equal(drawingCtx.remainingCount, 1);
  assert.equal(drawingCtx.hasRigging, true);
  assert.equal(drawingCtx.canManageRigging, false);
});
