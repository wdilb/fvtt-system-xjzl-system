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

const gmUser1 = { id: "gm1", isGM: true, isSelf: true };
const gmUser2 = { id: "gm2", isGM: true, isSelf: false };
const usersList = [gmUser1, gmUser2];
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

globalThis.game = {
  user: gmUser1,
  users: usersList,
  i18n: {
    localize: (k) => k,
    format: (k, data) => `${k}:${JSON.stringify(data || {})}`
  },
  settings: {
    register: () => {},
    get: (_ns, _key) => storedArenas,
    set: async (_ns, _key, val) => {
      storedArenas = structuredClone(val);
    }
  }
};

globalThis.ui = {
  notifications: {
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
    dataset: {},
    classList: { add() {}, remove() {} },
    addEventListener() {},
    append() {},
    remove() {}
  }),
  body: { append() {} }
};

globalThis.socketlib = {
  registerSystem: () => ({
    register: (name, fn) => registeredSockets.set(name, fn),
    executeAsGM: async () => null,
    executeForEveryone: async (name, payload) => {
      socketBroadcasts.push({ name, payload: structuredClone(payload) });
      const handler = registeredSockets.get(name);
      if (handler) {
        await handler.call({ socketdata: { userId: gmUser1.id } }, payload);
      }
    }
  })
};

const { setupSocket } = await import("../module/socket.mjs");
setupSocket();

const { ArenaManager } = await import("../module/managers/arena-manager.mjs");
const { stopAllArenaFx } = await import("../module/managers/arena-fx-manager.mjs");
const { XJZLArenaApp } = await import("../module/applications/arena-app.mjs");

function resetState() {
  idCounter = 0;
  storedArenas = { version: 1, items: {} };
  createdChatCards.length = 0;
  renderedChatCards.length = 0;
  socketBroadcasts.length = 0;
  uiWarnings.length = 0;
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
