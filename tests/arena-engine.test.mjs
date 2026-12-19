import assert from "node:assert/strict";
import test from "node:test";
import {
  computeRoundCapacity,
  planByeSlotIndices,
  buildDrawingRound,
  performSingleDraw,
  performBatchDrawRemaining,
  swapRoundNodes,
  swapMatchContestants,
  setMatchWinner,
  clearMatchWinner,
  getRoundAdvancers,
  buildSequentialNextRound,
  buildRedrawDraftFromRound,
  buildRoundRobinRound,
  computeRobinStandings,
  getRoundRobinParticipants,
  computeArenaPodium,
  normalizeRiggingConfig,
  validateRiggingConfig
} from "../module/utils/arena-engine.mjs";

function makeContestants(specs) {
  const dict = {};
  for (const spec of specs) {
    const isPlayer = Boolean(spec.player);
    dict[spec.id] = {
      id: spec.id,
      actorUuid: `Actor.${spec.id}`,
      actorType: spec.type || "npc",
      name: spec.name || spec.id,
      title: "",
      img: "icons/svg/mystery-man.svg",
      gender: "",
      sect: "",
      realmLevel: 1,
      realmLabel: "不堪一击",
      hideDetails: false,
      ownerUserIds: isPlayer ? [`user-${spec.id}`] : []
    };
  }
  return dict;
}

function makeSeqIdGen(prefix = "id") {
  let n = 0;
  return () => `${prefix}_${++n}`;
}

function makeFixedRng(values) {
  let idx = 0;
  return () => {
    const val = values[idx % values.length];
    idx += 1;
    return val;
  };
}

test("容量计算：覆盖 2/3/6/10/21/22 人及非法边界", () => {
  assert.deepEqual(computeRoundCapacity(2, 0), {
    entrantCount: 2,
    manualByeCount: 0,
    remainingForDraw: 2,
    matchCount: 1,
    randomByeCount: 0,
    totalByeCount: 0,
    totalSlots: 1
  });

  assert.deepEqual(computeRoundCapacity(3, 0), {
    entrantCount: 3,
    manualByeCount: 0,
    remainingForDraw: 3,
    matchCount: 1,
    randomByeCount: 1,
    totalByeCount: 1,
    totalSlots: 2
  });

  assert.deepEqual(computeRoundCapacity(6, 0), {
    entrantCount: 6,
    manualByeCount: 0,
    remainingForDraw: 6,
    matchCount: 3,
    randomByeCount: 0,
    totalByeCount: 0,
    totalSlots: 3
  });

  assert.deepEqual(computeRoundCapacity(10, 2), {
    entrantCount: 10,
    manualByeCount: 2,
    remainingForDraw: 8,
    matchCount: 4,
    randomByeCount: 0,
    totalByeCount: 2,
    totalSlots: 6
  });

  assert.deepEqual(computeRoundCapacity(21, 0), {
    entrantCount: 21,
    manualByeCount: 0,
    remainingForDraw: 21,
    matchCount: 10,
    randomByeCount: 1,
    totalByeCount: 1,
    totalSlots: 11
  });

  assert.deepEqual(computeRoundCapacity(22, 2), {
    entrantCount: 22,
    manualByeCount: 2,
    remainingForDraw: 20,
    matchCount: 10,
    randomByeCount: 0,
    totalByeCount: 2,
    totalSlots: 12
  });

  assert.throws(() => computeRoundCapacity(1, 0), /至少需要 2 人/);
  assert.throws(() => computeRoundCapacity(2, 1), /最多只能指定 0 名选手轮空/);
  assert.throws(() => computeRoundCapacity(4, 3), /最多只能指定 2 名选手轮空/);
  assert.throws(() => computeRoundCapacity(4, -1), /非负整数/);
});

test("轮空排布：22 人指定 2 轮空自动分散至上下半区不同对子，绝不扎堆互打", () => {
  const { manualSlotByContestant, reservedByeSlots, allByeSlots } = planByeSlotIndices(
    12,
    { c1: null, c2: null },
    0
  );

  assert.deepEqual(reservedByeSlots, []);
  assert.deepEqual(allByeSlots, [0, 6]);
  assert.equal(manualSlotByContestant.c1, 0);
  assert.equal(manualSlotByContestant.c2, 6);
  // 校验两个轮空席位不在同一对子 [2k, 2k+1] 内
  assert.notEqual(Math.floor(allByeSlots[0] / 2), Math.floor(allByeSlots[1] / 2));
});

test("轮空排布：支持手动指定席位号，并防止跨半区与未指定位置冲突", () => {
  const plan = planByeSlotIndices(12, { c1: 2, c2: null }, 1);
  // c1 指定 2 号位（0-based index 1，属于对子 0 [0,1]）
  assert.equal(plan.manualSlotByContestant.c1, 1);
  // 未指定的 c2 与 1 个随机轮空，应分散到不包含对子 0 的其他对子中
  const otherSlots = [plan.manualSlotByContestant.c2, ...plan.reservedByeSlots];
  const pairIndices = new Set([Math.floor(1 / 2), ...otherSlots.map(s => Math.floor(s / 2))]);
  assert.equal(pairIndices.size, 3);

  assert.throws(() => planByeSlotIndices(6, { c1: 2, c2: 2 }, 0), /不能重复指定/);
  assert.throws(() => planByeSlotIndices(6, { c1: 7 }, 0), /超出有效范围/);
});

test("单人抽签：玩家 A 抽中玩家 B 后两人同时出池，B 无法重复抽签", () => {
  const specs = [
    { id: "pA", player: true },
    { id: "pB", player: true },
    { id: "n1", player: false },
    { id: "n2", player: false }
  ];
  const contestants = makeContestants(specs);
  const round = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: specs.map(s => s.id),
      manualByes: {},
      drawOptions: { avoidPlayerVsPlayer: false, allowPlayerBye: true }
    },
    contestants,
    { idGen: makeSeqIdGen("r1") }
  );

  // pA 抽签，rng 返回 0 选到候选池第一位 pB
  const res = performSingleDraw(round, "pA", contestants, {
    rng: makeFixedRng([0]),
    actorUserId: "user-pA",
    idGen: makeSeqIdGen("ev"),
    timestamp: 1000
  });

  assert.equal(res.entry.kind, "pair");
  assert.equal(res.entry.drawerId, "pA");
  assert.equal(res.entry.opponentId, "pB");
  assert.deepEqual(res.round.drawState.poolIds, ["n1", "n2"]);
  assert.equal(res.completed, false);

  // pB 已不在待抽池中，再抽应抛错
  assert.throws(
    () => performSingleDraw(res.round, "pB", contestants),
    /已完成配对或不在本轮待抽池中/
  );
});

test("avoidPlayerVsPlayer：存在合法非玩家对手时不内战；全玩家时不死锁自动回退", () => {
  // 1. 混合池：2 玩家 + 4 非玩家
  const mixedSpecs = [
    { id: "p1", player: true },
    { id: "p2", player: true },
    { id: "n1" },
    { id: "n2" },
    { id: "n3" },
    { id: "n4" }
  ];
  const mixedContestants = makeContestants(mixedSpecs);
  let round = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: mixedSpecs.map(s => s.id),
      manualByes: {},
      drawOptions: { avoidPlayerVsPlayer: true, allowPlayerBye: true }
    },
    mixedContestants,
    { idGen: makeSeqIdGen("mix") }
  );

  // 即使 rng 总取 0（p2 排在最前），p1 也应避开 p2 选到 n1
  const draw1 = performSingleDraw(round, "p1", mixedContestants, { rng: makeFixedRng([0]) });
  assert.equal(draw1.entry.opponentId, "n1");
  const draw2 = performSingleDraw(draw1.round, "p2", mixedContestants, { rng: makeFixedRng([0]) });
  assert.equal(draw2.entry.opponentId, "n2");

  // 2. 全玩家池：4 名玩家开启 avoidPlayerVsPlayer，仍应正常配对不死锁
  const allPlayerSpecs = [
    { id: "p1", player: true },
    { id: "p2", player: true },
    { id: "p3", player: true },
    { id: "p4", player: true }
  ];
  const allPlayerContestants = makeContestants(allPlayerSpecs);
  const allPlayerRound = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: allPlayerSpecs.map(s => s.id),
      manualByes: {},
      drawOptions: { avoidPlayerVsPlayer: true, allowPlayerBye: true }
    },
    allPlayerContestants,
    { idGen: makeSeqIdGen("ap") }
  );
  const batchRes = performBatchDrawRemaining(allPlayerRound, allPlayerContestants, { rng: makeFixedRng([0]) });
  assert.equal(batchRes.round.status, "ongoing");
  assert.equal(batchRes.round.nodes.length, 2);
  assert.ok(batchRes.round.nodes.every(n => n.contestantAId && n.contestantBId));
});

test("allowPlayerBye=false：玩家必不抽中轮空且非玩家接住轮空；全玩家时不死锁", () => {
  // 1. 3 人奇数池：2 玩家 + 1 非玩家，即使 rng=0 也不允许玩家拿轮空，且 p1 必打 p2，由 n1 拿轮空
  const specs3 = [
    { id: "p1", player: true },
    { id: "p2", player: true },
    { id: "n1", player: false }
  ];
  const c3 = makeContestants(specs3);
  const r3 = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: ["p1", "p2", "n1"],
      manualByes: {},
      drawOptions: { avoidPlayerVsPlayer: true, allowPlayerBye: false }
    },
    c3,
    { idGen: makeSeqIdGen("nb") }
  );

  // p1 抽签：即使 rng=0，也不应拿轮空，且为了保留 n1 给轮空，只能抽中 p2
  const d1 = performSingleDraw(r3, "p1", c3, { rng: makeFixedRng([0]) });
  assert.equal(d1.entry.kind, "pair");
  assert.equal(d1.entry.opponentId, "p2");

  // 剩下 n1 抽签，直接拿到随机轮空并完成抽签
  const d2 = performSingleDraw(d1.round, "n1", c3, { rng: makeFixedRng([0.99]) });
  assert.equal(d2.entry.kind, "bye");
  assert.equal(d2.entry.drawerId, "n1");
  assert.equal(d2.completed, true);

  // 2. 全玩家 3 人奇数池 + allowPlayerBye=false：自动放开避免死锁
  const allP3 = [
    { id: "p1", player: true },
    { id: "p2", player: true },
    { id: "p3", player: true }
  ];
  const cp3 = makeContestants(allP3);
  const rp3 = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: ["p1", "p2", "p3"],
      manualByes: {},
      drawOptions: { avoidPlayerVsPlayer: false, allowPlayerBye: false }
    },
    cp3,
    { idGen: makeSeqIdGen("ap3") }
  );
  const batchAllP = performBatchDrawRemaining(rp3, cp3, { rng: makeFixedRng([0]) });
  assert.equal(batchAllP.round.status, "ongoing");
  const byeNode = batchAllP.round.nodes.find(n => n.type === "bye");
  assert.ok(byeNode && byeNode.contestantId);
});

test("GM 批量补抽：只产生 1 条 batch_complete 日志并按约束完成配对", () => {
  const specs = Array.from({ length: 22 }, (_, idx) => ({
    id: `c${idx + 1}`,
    player: idx < 4 // 前 4 位为玩家
  }));
  const contestants = makeContestants(specs);
  const round = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: specs.map(s => s.id),
      manualByes: { c21: null, c22: null },
      drawOptions: { avoidPlayerVsPlayer: true, allowPlayerBye: false }
    },
    contestants,
    { idGen: makeSeqIdGen("b22") }
  );

  const res = performBatchDrawRemaining(round, contestants, {
    rng: makeFixedRng([0.1, 0.7, 0.3, 0.9]),
    actorUserId: "gm-1",
    idGen: makeSeqIdGen("ev")
  });

  assert.equal(res.round.status, "ongoing");
  assert.equal(res.round.drawState.poolIds.length, 0);
  assert.equal(res.round.drawState.log.length, 1);
  assert.equal(res.entry.kind, "batch_complete");
  assert.equal(res.entry.summaryCount, 10);

  // 4 名玩家在 16 名非玩家中抽签，不应产生玩家内战
  const matches = res.round.nodes.filter(n => n.type === "match");
  assert.equal(matches.length, 10);
  for (const m of matches) {
    const aPlayer = contestants[m.contestantAId].ownerUserIds.length > 0;
    const bPlayer = contestants[m.contestantBId].ownerUserIds.length > 0;
    assert.equal(aPlayer && bPlayer, false);
  }
});

test("排位微调：互换席位节点与互换对阵选手，已开打后禁止修改", () => {
  const specs = [
    { id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "c4" }, { id: "c5" }
  ];
  const contestants = makeContestants(specs);
  let round = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: specs.map(s => s.id),
      manualByes: { c5: 1 },
      drawOptions: { avoidPlayerVsPlayer: false, allowPlayerBye: true }
    },
    contestants,
    { idGen: makeSeqIdGen("sw") }
  );
  round = performBatchDrawRemaining(round, contestants, { rng: makeFixedRng([0]) }).round;
  assert.equal(round.nodes[0].type, "bye");

  // 交换席位 0 与席位 2
  const swappedNodes = swapRoundNodes(round, 0, 2);
  assert.equal(swappedNodes.nodes[2].type, "bye");
  assert.equal(swappedNodes.nodes[2].slotIndex, 2);
  assert.equal(swappedNodes.nodes[0].type, "match");
  assert.equal(swappedNodes.nodes[0].slotIndex, 0);

  // 交换两场中的选手
  const m0 = swappedNodes.nodes[0];
  const m1 = swappedNodes.nodes[1];
  const swappedFighters = swapMatchContestants(swappedNodes, m0.id, "A", m1.id, "B");
  assert.equal(swappedFighters.nodes[0].contestantAId, m1.contestantBId);
  assert.equal(swappedFighters.nodes[1].contestantBId, m0.contestantAId);

  // 判胜后禁止再调整排位，撤销后恢复可调整
  const decided = setMatchWinner(swappedFighters, m0.id, swappedFighters.nodes[0].contestantAId, "三招制敌");
  assert.throws(() => swapRoundNodes(decided, 0, 1), /已有场次决出胜负/);
  // 未撤销前不允许重复判胜覆盖原结果
  assert.throws(
    () => setMatchWinner(decided, m0.id, swappedFighters.nodes[0].contestantBId, "重复覆盖"),
    /如需改判请先撤销原结果/
  );

  const cleared = clearMatchWinner(decided, m0.id);
  assert.equal(cleared.nodes[0].winnerId, null);
  assert.equal(cleared.nodes[0].note, "");
  assert.doesNotThrow(() => swapRoundNodes(cleared, 0, 1));
});

test("按序晋级（偶数与奇数避连空）及重抽草稿继承配置", () => {
  // 6 人首轮打 3 场剩 3 人 -> 奇数按序晋级避连空
  const specs6 = [{ id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "c4" }, { id: "c5" }, { id: "c6" }];
  const c6 = makeContestants(specs6);
  let r1 = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: specs6.map(s => s.id),
      manualByes: {},
      drawOptions: { avoidPlayerVsPlayer: true, allowPlayerBye: false }
    },
    c6,
    { idGen: makeSeqIdGen("seq") }
  );
  r1 = performBatchDrawRemaining(r1, c6, { rng: makeFixedRng([0]) }).round;

  // 每场判 A 胜
  for (const node of r1.nodes) {
    r1 = setMatchWinner(r1, node.id, node.contestantAId);
  }
  assert.equal(r1.status, "finished");

  const advancers = getRoundAdvancers(r1);
  assert.equal(advancers.length, 3);

  // 传入 prevByeIds 包含前两位晋级者，随机抽取应自动避开他们选第 3 位
  const r2 = buildSequentialNextRound(r1, {
    prevByeIds: [advancers[0], advancers[1]],
    rng: makeFixedRng([0]),
    idGen: makeSeqIdGen("seq2")
  });
  assert.equal(r2.transitionType, "sequential");
  assert.equal(r2.nodes.length, 2);
  const r2Bye = r2.nodes.find(n => n.type === "bye");
  const r2Match = r2.nodes.find(n => n.type === "match");
  assert.equal(r2Bye.contestantId, advancers[2]);
  assert.deepEqual([r2Match.contestantAId, r2Match.contestantBId], [advancers[0], advancers[1]]);
  assert.deepEqual(r2Match.sourceNodeIndices, [0, 1]);
  assert.equal(r2Bye.sourceNodeIndex, 2);

  // 验证重抽草稿继承 drawOptions
  const redrawDraft = buildRedrawDraftFromRound(r1);
  assert.equal(redrawDraft.roundNumber, 2);
  assert.equal(redrawDraft.transitionType, "redraw");
  assert.deepEqual(redrawDraft.entrantIds, advancers);
  assert.deepEqual(redrawDraft.drawOptions, { avoidPlayerVsPlayer: true, allowPlayerBye: false });
});

test("三强循环决胜赛：积分统计与连环套平局识别", () => {
  let robin = buildRoundRobinRound(
    { roundNumber: 3, drawOptions: { avoidPlayerVsPlayer: false, allowPlayerBye: true } },
    ["c1", "c2", "c3"],
    { idGen: makeSeqIdGen("rb") }
  );
  assert.equal(robin.robinMatches.length, 3);

  // 1. 连环套：c1 胜 c2，c2 胜 c3，c3 胜 c1 -> 各 1 胜 1 负
  const [m12, m13, m23] = robin.robinMatches;
  robin = setMatchWinner(robin, m12.id, "c1");
  robin = setMatchWinner(robin, m23.id, "c2");
  robin = setMatchWinner(robin, m13.id, "c3");

  assert.equal(robin.status, "finished");
  const tiedStats = computeRobinStandings(robin);
  assert.equal(tiedStats.allDecided, true);
  assert.equal(tiedStats.hasTopTie, true);
  assert.deepEqual(new Set(tiedStats.tiedTopIds), new Set(["c1", "c2", "c3"]));

  // 2. 改判 m13 为 c1 胜 -> c1 (2胜), c2 (1胜), c3 (0胜)
  robin = clearMatchWinner(robin, m13.id);
  assert.equal(robin.status, "ongoing");
  robin = setMatchWinner(robin, m13.id, "c1");
  const clearStats = computeRobinStandings(robin);
  assert.equal(clearStats.hasTopTie, false);
  assert.deepEqual(
    clearStats.standings.map(s => [s.contestantId, s.wins, s.losses, s.rank]),
    [
      ["c1", 2, 0, 1],
      ["c2", 1, 1, 2],
      ["c3", 0, 2, 3]
    ]
  );
  assert.deepEqual(getRoundRobinParticipants(robin), ["c1", "c2", "c3"]);
});

test("阶段三全链：22人大会（指定2轮空->按序12->6->3->三强循环->加赛/荣誉榜）", () => {
  const specs = Array.from({ length: 22 }, (_, i) => ({ id: `f${i + 1}` }));
  const contestants = makeContestants(specs);
  const idGen = makeSeqIdGen("t22");

  // 第 1 轮：22 人指定 2 轮空 -> 10 场 + 2 轮空 = 12 席位，轮空分散在 0 与 6 号位
  let r1 = buildDrawingRound(
    {
      roundNumber: 1,
      transitionType: "initial",
      entrantIds: specs.map(s => s.id),
      manualByes: { f21: null, f22: null },
      drawOptions: { avoidPlayerVsPlayer: false, allowPlayerBye: true }
    },
    contestants,
    { idGen }
  );
  r1 = performBatchDrawRemaining(r1, contestants, { rng: makeFixedRng([0.2, 0.6]), idGen }).round;
  assert.equal(r1.nodes.length, 12);
  assert.equal(r1.nodes[0].type, "bye");
  assert.equal(r1.nodes[6].type, "bye");

  for (const node of r1.nodes) {
    if (node.type === "match") {
      r1 = setMatchWinner(r1, node.id, node.contestantAId, "首轮告捷");
    }
  }
  assert.equal(r1.status, "finished");
  assert.equal(computeArenaPodium([r1]), null);

  // 第 2 轮：12 -> 6 场按序晋级，并互换两场中的选手验证 sourceNodeIndices 跟随
  let r2 = buildSequentialNextRound(r1, { idGen });
  assert.equal(r2.nodes.length, 6);
  const origM0Src = [...r2.nodes[0].sourceNodeIndices];
  const origM1Src = [...r2.nodes[1].sourceNodeIndices];
  r2 = swapMatchContestants(r2, r2.nodes[0].id, "B", r2.nodes[1].id, "A");
  assert.equal(r2.nodes[0].sourceNodeIndices[1], origM1Src[0]);
  assert.equal(r2.nodes[1].sourceNodeIndices[0], origM0Src[1]);

  for (const node of r2.nodes) {
    r2 = setMatchWinner(r2, node.id, node.contestantAId);
  }
  assert.equal(getRoundAdvancers(r2).length, 6);

  // 第 3 轮：6 -> 3 场
  let r3 = buildSequentialNextRound(r2, { idGen });
  assert.equal(r3.nodes.length, 3);
  for (const node of r3.nodes) {
    r3 = setMatchWinner(r3, node.id, node.contestantAId);
  }
  const top3 = getRoundAdvancers(r3);
  assert.equal(top3.length, 3);

  // 第 4 轮：切三强循环赛 -> 连环套 -> 加赛决出冠亚季军
  let r4 = buildRoundRobinRound(r3, top3, { idGen });
  assert.equal(r4.robinMatches.length, 3);
  r4 = setMatchWinner(r4, r4.robinMatches[0].id, top3[0]);
  r4 = setMatchWinner(r4, r4.robinMatches[2].id, top3[1]);
  r4 = setMatchWinner(r4, r4.robinMatches[1].id, top3[2]);
  assert.equal(computeRobinStandings(r4).hasTopTie, true);

  let r5 = buildRoundRobinRound(r4, top3, { idGen, label: "三强加赛" });
  r5 = setMatchWinner(r5, r5.robinMatches[0].id, top3[1]); // top3[1] 胜 top3[0]
  r5 = setMatchWinner(r5, r5.robinMatches[1].id, top3[2]); // top3[2] 胜 top3[0] -> 1胜第二
  r5 = setMatchWinner(r5, r5.robinMatches[2].id, top3[1]); // top3[1] 胜 top3[2] -> 2胜第一

  const podium = computeArenaPodium([r1, r2, r3, r4, r5]);
  assert.deepEqual(podium, {
    championId: top3[1],
    runnerUpId: top3[2],
    thirdPlaceIds: [top3[0]]
  });
});

test("淘汰赛终局荣誉榜与4人循环加赛名次回溯", () => {
  const idGen = makeSeqIdGen("pod");
  const specs4 = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const c4 = makeContestants(specs4);
  let r1 = buildDrawingRound(
    { roundNumber: 1, transitionType: "initial", entrantIds: ["a", "b", "c", "d"], manualByes: {} },
    c4,
    { idGen }
  );
  r1 = performBatchDrawRemaining(r1, c4, { rng: makeFixedRng([0]), idGen }).round;
  const semiA = r1.nodes[0].contestantAId;
  const semiLoserA = r1.nodes[0].contestantBId;
  const semiB = r1.nodes[1].contestantAId;
  const semiLoserB = r1.nodes[1].contestantBId;
  r1 = setMatchWinner(r1, r1.nodes[0].id, semiA);
  r1 = setMatchWinner(r1, r1.nodes[1].id, semiB);

  let r2 = buildSequentialNextRound(r1, { idGen });
  r2 = setMatchWinner(r2, r2.nodes[0].id, semiA, "夺魁");

  const elimPodium = computeArenaPodium([r1, r2]);
  assert.deepEqual(elimPodium, {
    championId: semiA,
    runnerUpId: semiB,
    thirdPlaceIds: [semiLoserA, semiLoserB]
  });

  // 4 人循环赛中前 3 名同分 2 胜 1 负、d 为 0 胜 3 负，加赛仅前 3 人参加时应保留第 4 名
  let rr1 = buildRoundRobinRound(null, ["a", "b", "c", "d"], { idGen });
  for (const m of rr1.robinMatches) {
    if (m.contestantBId === "d") rr1 = setMatchWinner(rr1, m.id, m.contestantAId);
    else if (m.contestantAId === "a" && m.contestantBId === "b") rr1 = setMatchWinner(rr1, m.id, "a");
    else if (m.contestantAId === "b" && m.contestantBId === "c") rr1 = setMatchWinner(rr1, m.id, "b");
    else if (m.contestantAId === "a" && m.contestantBId === "c") rr1 = setMatchWinner(rr1, m.id, "c");
  }
  const rr1Stats = computeRobinStandings(rr1);
  assert.equal(rr1Stats.hasTopTie, true);
  assert.deepEqual(new Set(rr1Stats.tiedTopIds), new Set(["a", "b", "c"]));

  let rr2 = buildRoundRobinRound(rr1, rr1Stats.tiedTopIds, { idGen });
  for (const m of rr2.robinMatches) {
    if (m.contestantAId === "b" || m.contestantBId === "b") rr2 = setMatchWinner(rr2, m.id, "b");
    else rr2 = setMatchWinner(rr2, m.id, "c");
  }
  const rrPodium = computeArenaPodium([rr1, rr2]);
  assert.deepEqual(rrPodium, {
    championId: "b",
    runnerUpId: "c",
    thirdPlaceIds: ["a"]
  });

  // 5 人循环赛：a=4胜, b=3胜, c/d/e 各1胜3负连环套并列第3名；自动落幕应保留全部3名并列季军
  let rr5 = buildRoundRobinRound(null, ["a", "b", "c", "d", "e"], { idGen });
  for (const m of rr5.robinMatches) {
    if (m.contestantAId === "a" || m.contestantBId === "a") {
      rr5 = setMatchWinner(rr5, m.id, "a");
    } else if (m.contestantAId === "b" || m.contestantBId === "b") {
      rr5 = setMatchWinner(rr5, m.id, "b");
    } else if (m.contestantAId === "c" && m.contestantBId === "d") {
      rr5 = setMatchWinner(rr5, m.id, "c");
    } else if (m.contestantAId === "d" && m.contestantBId === "e") {
      rr5 = setMatchWinner(rr5, m.id, "d");
    } else if (m.contestantAId === "c" && m.contestantBId === "e") {
      rr5 = setMatchWinner(rr5, m.id, "e");
    }
  }
  rr5.robinRanking = computeRobinStandings(rr5).standings.map(s => s.contestantId);
  rr5.robinRankingManual = false;
  const rr5AutoPodium = computeArenaPodium([rr5]);
  assert.equal(rr5AutoPodium.championId, "a");
  assert.equal(rr5AutoPodium.runnerUpId, "b");
  assert.deepEqual(new Set(rr5AutoPodium.thirdPlaceIds), new Set(["c", "d", "e"]));

  // 若手动裁定，则严格按裁定顺序保留第3名
  rr5.robinRanking = ["a", "b", "e", "d", "c"];
  rr5.robinRankingManual = true;
  const rr5ManualPodium = computeArenaPodium([rr5]);
  assert.deepEqual(rr5ManualPodium, {
    championId: "a",
    runnerUpId: "b",
    thirdPlaceIds: ["e"]
  });

  // 4 人循环赛：a=3胜，b/c/d 并列第2（各1胜2负连环套）；禁止自动拆分名次，必须手动裁定
  let rr4 = buildRoundRobinRound(null, ["a", "b", "c", "d"], { idGen });
  for (const m of rr4.robinMatches) {
    if (m.contestantAId === "a" || m.contestantBId === "a") rr4 = setMatchWinner(rr4, m.id, "a");
    else if (m.contestantAId === "b" && m.contestantBId === "c") rr4 = setMatchWinner(rr4, m.id, "b");
    else if (m.contestantAId === "c" && m.contestantBId === "d") rr4 = setMatchWinner(rr4, m.id, "c");
    else if (m.contestantAId === "b" && m.contestantBId === "d") rr4 = setMatchWinner(rr4, m.id, "d");
  }
  const rr4Stats = computeRobinStandings(rr4);
  assert.equal(rr4Stats.hasTopTie, false);
  assert.equal(rr4Stats.hasRunnerUpTie, true);
  assert.deepEqual(new Set(rr4Stats.tiedRunnerUpIds), new Set(["b", "c", "d"]));
  assert.equal(computeArenaPodium([rr4]), null);

  // 6 人循环赛真实并列触发加赛：a、b、c、d 同为 3 胜 2 负（相互战绩 a/b 各 2 胜并列第一，c/d 各 1 胜并列第 3），e 2 胜、f 1 胜；
  // 经真实 hasTopTie 触发 a/b 2 人加赛由 b 夺魁后，仍应保留原循环轮的并列季军 c/d
  let rr6 = buildRoundRobinRound(null, ["a", "b", "c", "d", "e", "f"], { idGen });
  const rr6Winners = {
    "a-b": "a", "a-c": "a", "a-d": "d", "a-e": "a", "a-f": "f",
    "b-c": "b", "b-d": "b", "b-e": "e", "b-f": "b",
    "c-d": "c", "c-e": "c", "c-f": "c",
    "d-e": "d", "d-f": "d",
    "e-f": "e"
  };
  for (const m of rr6.robinMatches) {
    const key = [m.contestantAId, m.contestantBId].sort().join("-");
    rr6 = setMatchWinner(rr6, m.id, rr6Winners[key]);
  }
  const rr6Stats = computeRobinStandings(rr6);
  assert.equal(rr6Stats.hasTopTie, true);
  assert.deepEqual(new Set(rr6Stats.tiedTopIds), new Set(["a", "b"]));

  let rr6Tie2 = buildRoundRobinRound(rr6, rr6Stats.tiedTopIds, { idGen, label: "冠亚加赛" });
  rr6Tie2 = setMatchWinner(rr6Tie2, rr6Tie2.robinMatches[0].id, "b");

  const rr6Podium = computeArenaPodium([rr6, rr6Tie2]);
  assert.equal(rr6Podium.championId, "b");
  assert.equal(rr6Podium.runnerUpId, "a");
  assert.deepEqual(new Set(rr6Podium.thirdPlaceIds), new Set(["c", "d"]));
});

test("暗签配置：normalizeRiggingConfig 清洗非法/重复/越界条目且配对优先于轮空", () => {
  const pool = ["a", "b", "c", "d", "e"];
  const raw = {
    pairs: [
      ["a", "b"],
      ["b", "c"],
      ["c", "c"],
      ["d", "ghost"],
      ["d"],
      ["d", "e"]
    ],
    randomByeId: "a"
  };

  assert.deepEqual(normalizeRiggingConfig(raw, pool, { allowRandomBye: true }), {
    pairs: [["a", "b"], ["d", "e"]],
    randomByeId: null
  });

  assert.deepEqual(normalizeRiggingConfig({ pairs: [["a", "b"]], randomByeId: "c" }, pool, { allowRandomBye: true }), {
    pairs: [["a", "b"]],
    randomByeId: "c"
  });

  assert.deepEqual(normalizeRiggingConfig({ pairs: [["a", "b"]], randomByeId: "c" }, pool, { allowRandomBye: false }), {
    pairs: [["a", "b"]],
    randomByeId: null
  });
});

test("暗签配置：validateRiggingConfig 硬校验报错与软警告提示", () => {
  const contestants = makeContestants([
    { id: "p1", name: "甲", player: true },
    { id: "p2", name: "乙", player: true },
    { id: "n1", name: "丙", player: false },
    { id: "n2", name: "丁", player: false },
    { id: "n3", name: "戊", player: false }
  ]);
  const pool = ["p1", "p2", "n1", "n2", "n3"];

  assert.throws(
    () => validateRiggingConfig({ pairs: [["p1", "p1"]] }, pool, contestants, {}, 1),
    /不能将同一选手与自己配对/
  );
  assert.throws(
    () => validateRiggingConfig({ pairs: [["p1", "n1"], ["n1", "n2"]] }, pool, contestants, {}, 1),
    /重复指定/
  );
  assert.throws(
    () => validateRiggingConfig({ pairs: [["p1", "out"]] }, pool, contestants, {}, 1),
    /不在当前待抽池/
  );
  assert.throws(
    () => validateRiggingConfig({ pairs: [], randomByeId: "n1" }, pool, contestants, {}, 0),
    /没有剩余随机轮空签/
  );
  assert.throws(
    () => validateRiggingConfig({ pairs: [["p1", "n1"]], randomByeId: "p1" }, pool, contestants, {}, 1),
    /不能同时/
  );

  // 玩家互配覆盖 avoidPlayerVsPlayer + 暗定玩家随机轮空覆盖 disallowPlayerBye
  const res1 = validateRiggingConfig(
    { pairs: [["p1", "p2"]], randomByeId: "n1" },
    pool,
    contestants,
    { avoidPlayerVsPlayer: true, allowPlayerBye: false },
    1
  );
  assert.equal(res1.warnings.length, 1);
  assert.equal(res1.warnings[0].code, "override_avoid_pvp");

  const res2 = validateRiggingConfig(
    { pairs: [["n1", "n2"]], randomByeId: "p1" },
    pool,
    contestants,
    { avoidPlayerVsPlayer: false, allowPlayerBye: false },
    1
  );
  assert.equal(res2.warnings.length, 1);
  assert.equal(res2.warnings[0].code, "override_disallow_player_bye");
  assert.equal(res2.warnings[0].contestantId, "p1");

  // NPC 全部被配对锁定，自由池只剩玩家，无法避免玩家随机轮空
  const res3 = validateRiggingConfig(
    { pairs: [["n1", "n2"], ["n3", "p1"]], randomByeId: null },
    pool,
    contestants,
    { avoidPlayerVsPlayer: false, allowPlayerBye: false },
    1
  );
  assert.equal(res3.warnings.length, 1);
  assert.equal(res3.warnings[0].code, "override_disallow_player_bye");
  assert.equal(res3.warnings[0].contestantId, undefined);

  // 2 玩家 + 2 NPC：暗签锁死两 NPC，迫使两名玩家在自由池内战
  const res4 = validateRiggingConfig(
    { pairs: [["n1", "n2"]], randomByeId: null },
    ["p1", "p2", "n1", "n2"],
    contestants,
    { avoidPlayerVsPlayer: true, allowPlayerBye: true },
    0
  );
  assert.equal(res4.warnings.length, 1);
  assert.equal(res4.warnings[0].code, "override_avoid_pvp_pool");

  // 允许玩家轮空时，2 玩家 + 3 NPC（1 个随机轮空）仍可由玩家轮空避免内战，不应误报
  const res5 = validateRiggingConfig(
    { pairs: [["n1", "n2"]], randomByeId: null },
    pool,
    contestants,
    { avoidPlayerVsPlayer: true, allowPlayerBye: true },
    1
  );
  assert.equal(res5.warnings.some(w => w.code === "override_avoid_pvp_pool"), false);
});

test("暗签单抽：A 必中 B、B 必中 A、无关 C 排除锁定池、暗定随机轮空生效", () => {
  const contestants = makeContestants([
    { id: "a", name: "甲" },
    { id: "b", name: "乙" },
    { id: "c", name: "丙" },
    { id: "d", name: "丁" },
    { id: "e", name: "戊" }
  ]);
  const baseRound = buildDrawingRound(
    { roundNumber: 1, entrantIds: ["a", "b", "c", "d", "e"], manualByes: {}, drawOptions: {} },
    contestants,
    { idGen: makeSeqIdGen("s") }
  );
  const rigging = { pairs: [["a", "b"]], randomByeId: "e" };

  // 1. A 先抽，即使 rng 固定返回 0（否则会中轮空），也必须直接配对 B
  const rA = performSingleDraw(baseRound, "a", contestants, {
    rng: () => 0,
    idGen: makeSeqIdGen("da"),
    rigging
  });
  assert.equal(rA.entry.kind, "pair");
  assert.equal(rA.entry.drawerId, "a");
  assert.equal(rA.entry.opponentId, "b");

  // 2. B 先抽，同样必中 A
  const rB = performSingleDraw(baseRound, "b", contestants, {
    rng: () => 0,
    idGen: makeSeqIdGen("db"),
    rigging
  });
  assert.equal(rB.entry.kind, "pair");
  assert.equal(rB.entry.drawerId, "b");
  assert.equal(rB.entry.opponentId, "a");

  // 3. E 先抽，即使 rng 返回 0.9999，也必须命中暗定随机轮空
  const rE = performSingleDraw(baseRound, "e", contestants, {
    rng: () => 0.9999,
    idGen: makeSeqIdGen("de"),
    rigging
  });
  assert.equal(rE.entry.kind, "bye");
  assert.equal(rE.entry.drawerId, "e");

  // 4. 无关选手 C 先抽：不能抽中 A/B，也不能抢走 E 的随机轮空签，必中 D
  const rC = performSingleDraw(baseRound, "c", contestants, {
    rng: () => 0,
    idGen: makeSeqIdGen("dc"),
    rigging
  });
  assert.equal(rC.entry.kind, "pair");
  assert.equal(rC.entry.drawerId, "c");
  assert.equal(rC.entry.opponentId, "d");

  // 5. 未暗定随机轮空时，自由选手抽轮空的分母只包含自由池（C/D/E 共 3 人）
  const rCBye = performSingleDraw(baseRound, "c", contestants, {
    rng: () => 0.3, // 0.3 < 1/3 应中轮空；若误用总池 5 人则 0.3 >= 1/5 不会中
    idGen: makeSeqIdGen("dcb"),
    rigging: { pairs: [["a", "b"]], randomByeId: null }
  });
  assert.equal(rCBye.entry.kind, "bye");
  assert.equal(rCBye.entry.drawerId, "c");
});

test("暗签批量补抽：暗签对与暗定随机轮空正确落位，且会洗牌席位顺序", () => {
  const contestants = makeContestants([
    { id: "a", name: "甲" },
    { id: "b", name: "乙" },
    { id: "c", name: "丙" },
    { id: "d", name: "丁" },
    { id: "e", name: "戊" },
    { id: "f", name: "己" },
    { id: "g", name: "庚" }
  ]);
  const baseRound = buildDrawingRound(
    { roundNumber: 1, entrantIds: ["a", "b", "c", "d", "e", "f", "g"], manualByes: {}, drawOptions: {} },
    contestants,
    { idGen: makeSeqIdGen("b") }
  );
  const rigging = { pairs: [["a", "b"], ["c", "d"]], randomByeId: "g" };

  const res = performBatchDrawRemaining(baseRound, contestants, {
    rng: makeFixedRng([0.1, 0.9, 0.2, 0.8, 0.3, 0.7]),
    idGen: makeSeqIdGen("bb"),
    rigging
  });

  assert.equal(res.round.status, "ongoing");
  assert.equal(res.randomByeContestantId, "g");
  assert.equal(res.round.drawState.poolIds.length, 0);

  const pairKeys = res.round.nodes
    .filter(n => n.type === "match")
    .map(n => [n.contestantAId, n.contestantBId].sort().join("-"));
  assert.ok(pairKeys.includes("a-b"));
  assert.ok(pairKeys.includes("c-d"));
  assert.ok(pairKeys.includes("e-f"));

  const byeNode = res.round.nodes.find(n => n.type === "bye");
  assert.equal(byeNode.contestantId, "g");
  assert.equal(byeNode.byeSource, "random");

  // 验证日志里没有任何暗签标识泄露
  assert.equal(res.entry.kind, "batch_complete");
  assert.equal(JSON.stringify(res.round).includes("rigging"), false);

  // 用多组 rng 验证暗签对不会死板固定在第 1 个 match 席位
  const firstMatchKeys = new Set();
  for (let seed = 1; seed <= 20; seed++) {
    let s = seed;
    const pseudoRng = () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
    const run = performBatchDrawRemaining(baseRound, contestants, {
      rng: pseudoRng,
      idGen: makeSeqIdGen(`s${seed}`),
      rigging
    });
    const firstMatch = run.round.nodes.find(n => n.type === "match");
    firstMatchKeys.add([firstMatch.contestantAId, firstMatch.contestantBId].sort().join("-"));
  }
  assert.ok(firstMatchKeys.size >= 2, `期望洗牌后首场出现多种对阵，实际: ${Array.from(firstMatchKeys).join(",")}`);
});
