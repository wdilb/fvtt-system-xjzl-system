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
  computeRobinStandings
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
});
