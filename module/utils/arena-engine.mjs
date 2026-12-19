/**
 * 演武擂台纯函数核心算法层
 * 严格禁止引用 game / ui / canvas / foundry 等 Foundry 全局对象，保证可在 Node 环境下独立运行。
 */

/**
 * 演武擂台业务规则拒绝错误（用于区分预期业务驳回与意外系统故障）。
 */
export class ArenaEngineError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArenaEngineError";
    this.isBusinessError = true;
  }
}

/**
 * 生成默认纯 JS 随机 ID（避免依赖 foundry.utils.randomID）。
 * @param {() => number} [rng=Math.random]
 * @returns {string}
 */
export function defaultIdGen(rng = Math.random) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < 16; i++) {
    out += chars[Math.floor(rng() * chars.length) % chars.length];
  }
  return out;
}

/**
 * 深拷贝纯 JSON 结构数据。
 * @template T
 * @param {T} value
 * @returns {T}
 */
function cloneData(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

/**
 * 默认玩家判定：快照中存在非 GM 的 OWNER 用户 ID 列表即视为玩家角色。
 * @param {object|null|undefined} contestant
 * @returns {boolean}
 */
export function defaultIsPlayerFn(contestant) {
  return Array.isArray(contestant?.ownerUserIds) && contestant.ownerUserIds.length > 0;
}

/**
 * 规范化抽签配置。
 * @param {object} [drawOptions]
 * @returns {{ avoidPlayerVsPlayer: boolean, allowPlayerBye: boolean }}
 */
export function normalizeDrawOptions(drawOptions = {}) {
  return {
    avoidPlayerVsPlayer: Boolean(drawOptions?.avoidPlayerVsPlayer),
    allowPlayerBye: drawOptions?.allowPlayerBye !== false
  };
}

/**
 * 计算单轮容量、对决场数与轮空分布。
 * @param {number} entrantCount - 本轮参赛总人数 N
 * @param {number} [manualByeCount=0] - GM 手动指定轮空人数 B_manual
 * @returns {{
 *   entrantCount: number,
 *   manualByeCount: number,
 *   remainingForDraw: number,
 *   matchCount: number,
 *   randomByeCount: number,
 *   totalByeCount: number,
 *   totalSlots: number
 * }}
 */
export function computeRoundCapacity(entrantCount, manualByeCount = 0) {
  if (!Number.isInteger(entrantCount) || entrantCount < 2) {
    throw new ArenaEngineError("本轮参赛人数至少需要 2 人。");
  }
  if (!Number.isInteger(manualByeCount) || manualByeCount < 0) {
    throw new ArenaEngineError("手动指定轮空人数必须为非负整数。");
  }
  if (manualByeCount > entrantCount - 2) {
    throw new ArenaEngineError(`最多只能指定 ${entrantCount - 2} 名选手轮空（至少须保留 2 人进行对决）。`);
  }

  const remainingForDraw = entrantCount - manualByeCount;
  const randomByeCount = remainingForDraw % 2;
  const matchCount = (remainingForDraw - randomByeCount) / 2;
  const totalByeCount = manualByeCount + randomByeCount;
  const totalSlots = matchCount + totalByeCount;

  return {
    entrantCount,
    manualByeCount,
    remainingForDraw,
    matchCount,
    randomByeCount,
    totalByeCount,
    totalSlots
  };
}

/**
 * 按跨半区均匀分散原则挑选指定数量尚未包含轮空的对子。
 * @param {number[]} items - 候选对子或空槽位列表
 * @param {number} count - 需要挑选的数量
 * @returns {number[]}
 */
function pickEvenlySpaced(items, count) {
  if (count <= 0 || items.length === 0) return [];
  if (count >= items.length) return [...items];
  const chosen = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor((i * items.length) / count);
    chosen.push(items[idx]);
  }
  return chosen;
}

/**
 * 规划本轮所有轮空席位（0-based）。
 * 先放置带 preferredSlot（1-based）的手动轮空，再对未指定位置的手动轮空与随机轮空
 * 按“跨半区均匀分散”原则放入尚未含轮空的相邻对子 [2k, 2k+1] 中。
 * @param {number} totalSlots - 本轮总席位数 S
 * @param {Record<string, number|null|undefined>} [manualByesMap={}] - contestantId -> 1-based 席位号或 null
 * @param {number} [randomByeCount=0] - 随机轮空数量（0 或 1）
 * @returns {{
 *   manualSlotByContestant: Record<string, number>,
 *   reservedByeSlots: number[],
 *   allByeSlots: number[]
 * }}
 */
export function planByeSlotIndices(totalSlots, manualByesMap = {}, randomByeCount = 0) {
  if (!Number.isInteger(totalSlots) || totalSlots < 1) {
    throw new ArenaEngineError("总席位数必须为正整数。");
  }
  if (!Number.isInteger(randomByeCount) || randomByeCount < 0) {
    throw new ArenaEngineError("随机轮空人数必须为非负整数。");
  }

  const entries = Object.entries(manualByesMap || {});
  if (entries.length + randomByeCount > totalSlots) {
    throw new ArenaEngineError("轮空总人数不能超过本轮总席位数。");
  }

  const occupiedSlots = new Set();
  const manualSlotByContestant = {};
  const unplacedManualIds = [];

  for (const [contestantId, preferredSlot] of entries) {
    if (preferredSlot === null || preferredSlot === undefined || preferredSlot === "") {
      unplacedManualIds.push(contestantId);
      continue;
    }
    const slotNum = Number(preferredSlot);
    if (!Number.isInteger(slotNum) || slotNum < 1 || slotNum > totalSlots) {
      throw new ArenaEngineError(`指定的轮空席位号 ${preferredSlot} 超出有效范围（1~${totalSlots}）。`);
    }
    const zeroBased = slotNum - 1;
    if (occupiedSlots.has(zeroBased)) {
      throw new ArenaEngineError(`轮空席位号 ${slotNum} 已被其他选手占用，不能重复指定。`);
    }
    occupiedSlots.add(zeroBased);
    manualSlotByContestant[contestantId] = zeroBased;
  }

  const totalUnplaced = unplacedManualIds.length + randomByeCount;
  const allocatedAutoSlots = [];

  if (totalUnplaced > 0) {
    const pairCount = Math.ceil(totalSlots / 2);
    const emptyPairs = [];

    for (let pairIdx = 0; pairIdx < pairCount; pairIdx++) {
      const slotA = pairIdx * 2;
      const slotB = pairIdx * 2 + 1;
      const hasByeA = occupiedSlots.has(slotA);
      const hasByeB = slotB < totalSlots && occupiedSlots.has(slotB);
      if (!hasByeA && !hasByeB) {
        emptyPairs.push(pairIdx);
      }
    }

    // 第一阶段：优先放入尚未含轮空的对子，跨半区等距分散，杜绝轮空扎堆互打。
    const firstBatchPairs = pickEvenlySpaced(emptyPairs, Math.min(totalUnplaced, emptyPairs.length));
    for (const pairIdx of firstBatchPairs) {
      const slot = pairIdx * 2;
      occupiedSlots.add(slot);
      allocatedAutoSlots.push(slot);
    }

    // 第二阶段：仅当极端情况 B > P（轮空比对决多）时，才将多余轮空放入剩余空槽。
    const remainingNeeded = totalUnplaced - allocatedAutoSlots.length;
    if (remainingNeeded > 0) {
      const freeSlots = [];
      for (let slot = 0; slot < totalSlots; slot++) {
        if (!occupiedSlots.has(slot)) freeSlots.push(slot);
      }
      const extraSlots = pickEvenlySpaced(freeSlots, remainingNeeded);
      for (const slot of extraSlots) {
        occupiedSlots.add(slot);
        allocatedAutoSlots.push(slot);
      }
    }
  }

  // 分配给未指定席位的手动轮空，再将剩余归入随机轮空预留槽。
  for (let i = 0; i < unplacedManualIds.length; i++) {
    manualSlotByContestant[unplacedManualIds[i]] = allocatedAutoSlots[i];
  }
  const reservedByeSlots = allocatedAutoSlots.slice(unplacedManualIds.length).sort((a, b) => a - b);
  const allByeSlots = Array.from(occupiedSlots).sort((a, b) => a - b);

  return {
    manualSlotByContestant,
    reservedByeSlots,
    allByeSlots
  };
}

/**
 * 构建空淘汰赛席位节点。
 * @param {number} slotIndex
 * @param {"match"|"bye"} type
 * @param {() => string} idGen
 * @returns {object}
 */
function createEmptyNode(slotIndex, type, idGen) {
  return {
    id: idGen(),
    slotIndex,
    type,
    contestantAId: null,
    contestantBId: null,
    winnerId: null,
    note: "",
    sourceNodeIndices: null,
    contestantId: null,
    byeSource: null,
    sourceNodeIndex: null
  };
}

/**
 * 根据筹备草稿创建初始处于 drawing 状态的轮次对象。
 * @param {object} draft - ArenaData.draft
 * @param {Record<string, object>} contestants - 选手快照字典
 * @param {object} [options]
 * @param {() => string} [options.idGen=defaultIdGen]
 * @param {string} [options.label]
 * @returns {object} ArenaRound
 */
export function buildDrawingRound(draft, contestants = {}, options = {}) {
  if (!draft || typeof draft !== "object") {
    throw new ArenaEngineError("缺少有效的筹备草稿数据。");
  }
  const idGen = options.idGen || defaultIdGen;
  const entrantIds = Array.isArray(draft.entrantIds) ? [...draft.entrantIds] : [];
  const uniqueEntrants = new Set(entrantIds);
  if (uniqueEntrants.size !== entrantIds.length) {
    throw new ArenaEngineError("筹备名单中存在重复选手。");
  }
  for (const id of entrantIds) {
    if (!contestants[id]) {
      throw new ArenaEngineError(`找不到选手快照 [${id}]。`);
    }
  }

  const rawManualByes = draft.manualByes && typeof draft.manualByes === "object" ? draft.manualByes : {};
  const manualByes = {};
  for (const [id, slot] of Object.entries(rawManualByes)) {
    if (!uniqueEntrants.has(id)) {
      throw new ArenaEngineError(`轮空名单中的选手 [${id}] 不在本轮参赛名单中。`);
    }
    manualByes[id] = slot ?? null;
  }

  const capacity = computeRoundCapacity(entrantIds.length, Object.keys(manualByes).length);
  const { manualSlotByContestant, reservedByeSlots } = planByeSlotIndices(
    capacity.totalSlots,
    manualByes,
    capacity.randomByeCount
  );

  const manualByeAtSlot = new Map();
  for (const [contestantId, slotIndex] of Object.entries(manualSlotByContestant)) {
    manualByeAtSlot.set(slotIndex, contestantId);
  }
  const reservedSet = new Set(reservedByeSlots);

  const nodes = [];
  for (let slotIndex = 0; slotIndex < capacity.totalSlots; slotIndex++) {
    if (manualByeAtSlot.has(slotIndex)) {
      const node = createEmptyNode(slotIndex, "bye", idGen);
      node.contestantId = manualByeAtSlot.get(slotIndex);
      node.byeSource = "manual";
      nodes.push(node);
    } else if (reservedSet.has(slotIndex)) {
      const node = createEmptyNode(slotIndex, "bye", idGen);
      node.byeSource = "random";
      nodes.push(node);
    } else {
      nodes.push(createEmptyNode(slotIndex, "match", idGen));
    }
  }

  const poolIds = entrantIds.filter(id => !(id in manualByes));
  const roundNumber = Number.isInteger(draft.roundNumber) && draft.roundNumber >= 1 ? draft.roundNumber : 1;
  const drawState = {
    poolIds,
    remainingRandomByes: capacity.randomByeCount,
    reservedByeSlots: [...reservedByeSlots],
    log: []
  };
  const migratedRigging = normalizeRiggingConfig(draft.rigging, poolIds, {
    allowRandomBye: capacity.randomByeCount > 0
  });
  if (migratedRigging.pairs.length > 0 || migratedRigging.randomByeId) {
    drawState.rigging = migratedRigging;
  }

  return {
    id: idGen(),
    roundNumber,
    label: options.label || `第 ${roundNumber} 轮`,
    mode: "elimination",
    transitionType: draft.transitionType === "redraw" ? "redraw" : "initial",
    status: "drawing",
    drawOptions: normalizeDrawOptions(draft.drawOptions),
    drawState,
    nodes,
    robinMatches: [],
    robinRanking: []
  };
}

/**
 * 清洗暗签配置，过滤不在有效待抽池中、自配对或重复出现的条目。
 * 每个选手至多属于一对暗签或暗定随机轮空（配对优先于冲突的 randomByeId）。
 * @param {object|null|undefined} rigging
 * @param {string[]} validPoolIds
 * @param {object} [options]
 * @param {boolean} [options.allowRandomBye=false]
 * @returns {{ pairs: Array<[string, string]>, randomByeId: string|null }}
 */
export function normalizeRiggingConfig(rigging, validPoolIds = [], options = {}) {
  const allowRandomBye = Boolean(options.allowRandomBye);
  const poolSet = new Set(Array.isArray(validPoolIds) ? validPoolIds : []);
  const used = new Set();
  const pairs = [];

  const rawPairs = Array.isArray(rigging?.pairs) ? rigging.pairs : [];
  for (const item of rawPairs) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const idA = String(item[0] || "");
    const idB = String(item[1] || "");
    if (!idA || !idB || idA === idB) continue;
    if (!poolSet.has(idA) || !poolSet.has(idB)) continue;
    if (used.has(idA) || used.has(idB)) continue;
    used.add(idA);
    used.add(idB);
    pairs.push([idA, idB]);
  }

  let randomByeId = null;
  if (allowRandomBye && rigging?.randomByeId) {
    const candidate = String(rigging.randomByeId);
    if (poolSet.has(candidate) && !used.has(candidate)) {
      randomByeId = candidate;
    }
  }

  return { pairs, randomByeId };
}

/**
 * 严格校验暗签配置并生成不阻断的规则覆盖警告。
 * @param {object|null|undefined} rigging
 * @param {string[]} poolIds
 * @param {Record<string, object>} [contestants={}]
 * @param {object} [drawOptions={}]
 * @param {number} [remainingRandomByes=0]
 * @param {(c: object, id: string) => boolean} [isPlayerFn=defaultIsPlayerFn]
 * @returns {{ rigging: { pairs: Array<[string, string]>, randomByeId: string|null }, warnings: Array<{ code: string, message: string, pairIndex?: number, contestantId?: string }> }}
 */
export function validateRiggingConfig(
  rigging,
  poolIds = [],
  contestants = {},
  drawOptions = {},
  remainingRandomByes = 0,
  isPlayerFn = defaultIsPlayerFn
) {
  const safePoolIds = Array.isArray(poolIds) ? poolIds : [];
  const poolSet = new Set(safePoolIds);
  const used = new Set();
  const pairs = [];
  const normOpts = normalizeDrawOptions(drawOptions);
  const isPlayer = id => Boolean(isPlayerFn(contestants[id], id));

  const rawPairs = Array.isArray(rigging?.pairs) ? rigging.pairs : [];
  for (let i = 0; i < rawPairs.length; i++) {
    const item = rawPairs[i];
    if (!Array.isArray(item) || item.length !== 2) {
      throw new ArenaEngineError(`第 ${i + 1} 组暗签格式无效，必须包含两名选手。`);
    }
    const idA = String(item[0] || "");
    const idB = String(item[1] || "");
    if (!idA || !idB) {
      throw new ArenaEngineError(`第 ${i + 1} 组暗签存在空选手。`);
    }
    if (idA === idB) {
      throw new ArenaEngineError(`第 ${i + 1} 组暗签不能将同一选手与自己配对。`);
    }
    if (!poolSet.has(idA) || !poolSet.has(idB)) {
      throw new ArenaEngineError(`第 ${i + 1} 组暗签包含不在当前待抽池中的选手。`);
    }
    if (used.has(idA) || used.has(idB)) {
      throw new ArenaEngineError(`第 ${i + 1} 组暗签包含重复指定的选手。`);
    }
    used.add(idA);
    used.add(idB);
    pairs.push([idA, idB]);
  }

  let randomByeId = null;
  if (rigging?.randomByeId !== null && rigging?.randomByeId !== undefined && rigging?.randomByeId !== "") {
    const candidate = String(rigging.randomByeId);
    if (remainingRandomByes <= 0) {
      throw new ArenaEngineError("当前待抽池没有剩余随机轮空签，不可暗定随机轮空。");
    }
    if (!poolSet.has(candidate)) {
      throw new ArenaEngineError("暗定随机轮空的选手不在当前待抽池中。");
    }
    if (used.has(candidate)) {
      throw new ArenaEngineError("同一选手不能同时被暗签配对并暗定随机轮空。");
    }
    used.add(candidate);
    randomByeId = candidate;
  }

  if (used.size > safePoolIds.length) {
    throw new ArenaEngineError("暗签锁定人数不能超过当前待抽池人数。");
  }

  const warnings = [];
  if (normOpts.avoidPlayerVsPlayer) {
    pairs.forEach(([idA, idB], pairIndex) => {
      if (isPlayer(idA) && isPlayer(idB)) {
        const nameA = contestants[idA]?.name || idA;
        const nameB = contestants[idB]?.name || idB;
        warnings.push({
          code: "override_avoid_pvp",
          pairIndex,
          message: `暗签「${nameA}」对阵「${nameB}」包含两名玩家角色，将覆盖「避免玩家内战」规则。`
        });
      }
    });

    // 检查暗签是否间接抽干自由池的非玩家对手，迫使剩余玩家内战。
    if (used.size > 0) {
      const freeIds = safePoolIds.filter(id => !used.has(id));
      const freePlayers = freeIds.filter(isPlayer).length;
      const freeNonPlayers = freeIds.length - freePlayers;
      const effectiveFreeByes = randomByeId ? 0 : remainingRandomByes;
      const maxAvoidablePlayers = (!normOpts.allowPlayerBye && freeNonPlayers >= effectiveFreeByes)
        ? (freeNonPlayers - effectiveFreeByes)
        : (freeNonPlayers + effectiveFreeByes);
      if (freePlayers >= 2 && freePlayers > maxAvoidablePlayers) {
        warnings.push({
          code: "override_avoid_pvp_pool",
          message: "当前未锁定的自由待抽池中玩家多于可配对的非玩家，将不可避免地出现玩家内战。"
        });
      }
    }
  }

  if (!normOpts.allowPlayerBye && remainingRandomByes > 0) {
    if (randomByeId) {
      if (isPlayer(randomByeId)) {
        const name = contestants[randomByeId]?.name || randomByeId;
        warnings.push({
          code: "override_disallow_player_bye",
          contestantId: randomByeId,
          message: `暗定随机轮空「${name}」为玩家角色，将覆盖「禁止玩家抽中随机轮空」规则。`
        });
      }
    } else {
      const freeNonPlayers = safePoolIds.filter(id => !used.has(id) && !isPlayer(id)).length;
      if (freeNonPlayers < remainingRandomByes) {
        warnings.push({
          code: "override_disallow_player_bye",
          message: "当前未锁定的自由待抽池中已无非玩家角色，剩余随机轮空将不得不落到玩家身上。"
        });
      }
    }
  }

  return {
    rigging: { pairs, randomByeId },
    warnings
  };
}

/**
 * 统一筛选出单次抽签的合规候选对手，并遵守“玩家轮空禁令优先于回避内战”的不死锁约束。
 * @param {string[]} poolIds
 * @param {string} drawerId
 * @param {Record<string, object>} contestants
 * @param {{ avoidPlayerVsPlayer: boolean, allowPlayerBye: boolean }} drawOptions
 * @param {number} remainingRandomByes
 * @param {(c: object, id: string) => boolean} isPlayerFn
 * @returns {string[]}
 */
function selectLegalOpponents(poolIds, drawerId, contestants, drawOptions, remainingRandomByes, isPlayerFn) {
  const otherIds = poolIds.filter(id => id !== drawerId);
  if (otherIds.length === 0) return [];

  const isPlayer = id => Boolean(isPlayerFn(contestants[id], id));
  const drawerIsPlayer = isPlayer(drawerId);

  // 1. 若不允许玩家抽中随机轮空且尚有随机轮空未发，确保本次配对后池内仍留足非玩家来承接轮空。
  let legalCandidates = otherIds;
  if (!drawOptions.allowPlayerBye && remainingRandomByes > 0) {
    const safeForBye = otherIds.filter(oppId => {
      const remNonPlayers = otherIds.filter(id => id !== oppId && !isPlayer(id)).length;
      return remNonPlayers >= remainingRandomByes;
    });
    if (safeForBye.length > 0) {
      legalCandidates = safeForBye;
    }
  }

  // 2. 若启用避免玩家内战：
  //    - 玩家抽签时优先避开其他玩家；
  //    - 非玩家抽签时，如剩余池内玩家多于非玩家，优先配走玩家以免逼出玩家内战。
  if (drawOptions.avoidPlayerVsPlayer) {
    if (drawerIsPlayer) {
      const nonPlayers = legalCandidates.filter(id => !isPlayer(id));
      if (nonPlayers.length > 0) {
        return nonPlayers;
      }
    } else {
      const playersInLegal = legalCandidates.filter(id => isPlayer(id));
      const totalRemainingPlayers = otherIds.filter(id => isPlayer(id)).length;
      const totalRemainingNonPlayers = otherIds.length - totalRemainingPlayers;
      if (playersInLegal.length > 0 && totalRemainingPlayers > totalRemainingNonPlayers - 1) {
        return playersInLegal;
      }
    }
  }

  return legalCandidates;
}

/**
 * 将一位选手落位为已预留的随机轮空席位，或将两人写入首个空 match 席位。
 * @param {object} round
 * @param {string} drawerId
 * @param {string|null} opponentId
 * @param {string} actorUserId
 * @param {() => string} idGen
 * @param {number} timestamp
 * @returns {object} DrawLogEntry
 */
function commitDrawPairOrBye(round, drawerId, opponentId, actorUserId, idGen, timestamp) {
  const drawState = round.drawState;

  if (opponentId === null) {
    const slotIndex = drawState.reservedByeSlots.shift();
    if (slotIndex === undefined || !round.nodes[slotIndex]) {
      throw new ArenaEngineError("随机轮空预留席位不足，无法完成抽签。");
    }
    const byeNode = round.nodes[slotIndex];
    byeNode.contestantId = drawerId;
    byeNode.byeSource = "random";
    drawState.remainingRandomByes = Math.max(0, drawState.remainingRandomByes - 1);
    drawState.poolIds = drawState.poolIds.filter(id => id !== drawerId);

    const entry = {
      eventId: idGen(),
      timestamp,
      kind: "bye",
      actorUserId,
      drawerId,
      opponentId: null,
      slotIndex
    };
    drawState.log.push(entry);
    if (drawState.poolIds.length === 0) {
      round.status = "ongoing";
    }
    return entry;
  }

  const emptyMatch = round.nodes.find(
    node => node.type === "match" && !node.contestantAId && !node.contestantBId
  );
  if (!emptyMatch) {
    throw new ArenaEngineError("没有可用的空对决席位，无法落位本次抽签。");
  }
  emptyMatch.contestantAId = drawerId;
  emptyMatch.contestantBId = opponentId;
  drawState.poolIds = drawState.poolIds.filter(id => id !== drawerId && id !== opponentId);

  const entry = {
    eventId: idGen(),
    timestamp,
    kind: "pair",
    actorUserId,
    drawerId,
    opponentId,
    slotIndex: emptyMatch.slotIndex
  };
  drawState.log.push(entry);
  if (drawState.poolIds.length === 0) {
    round.status = "ongoing";
  }
  return entry;
}

/**
 * 执行单次选手抽签（返回更新后的 round 副本、本次日志条目及本轮是否已完成抽签）。
 * @param {object} round
 * @param {string} drawerId
 * @param {Record<string, object>} contestants
 * @param {object} [options]
 * @param {() => number} [options.rng=Math.random]
 * @param {(c: object, id: string) => boolean} [options.isPlayerFn=defaultIsPlayerFn]
 * @param {string} [options.actorUserId=""]
 * @param {() => string} [options.idGen=defaultIdGen]
 * @param {number} [options.timestamp=Date.now()]
 * @param {object|null} [options.rigging=null]
 * @returns {{ round: object, entry: object, completed: boolean }}
 */
export function performSingleDraw(round, drawerId, contestants = {}, options = {}) {
  const rng = options.rng || Math.random;
  const isPlayerFn = options.isPlayerFn || defaultIsPlayerFn;
  const idGen = options.idGen || defaultIdGen;
  const actorUserId = String(options.actorUserId || "");
  const timestamp = Number.isFinite(options.timestamp) ? options.timestamp : Date.now();

  if (!round || round.status !== "drawing" || !round.drawState) {
    throw new ArenaEngineError("当前轮次未处于抽签阶段。");
  }

  const nextRound = cloneData(round);
  const drawState = nextRound.drawState;
  const drawOptions = normalizeDrawOptions(nextRound.drawOptions);

  if (!drawState.poolIds.includes(drawerId)) {
    throw new ArenaEngineError("该选手已完成配对或不在本轮待抽池中。");
  }

  const isPlayer = id => Boolean(isPlayerFn(contestants[id], id));
  const poolIds = drawState.poolIds;

  // 清洗暗签配置（优先使用显式传入的 options.rigging，否则读取轮次内的 drawState.rigging）。
  const rawRigging = options.rigging !== undefined ? options.rigging : drawState.rigging;
  const rigging = normalizeRiggingConfig(rawRigging, poolIds, {
    allowRandomBye: drawState.remainingRandomByes > 0
  });
  const finishDraw = (entry) => {
    if (nextRound.status === "ongoing") {
      delete drawState.rigging;
    } else {
      const nextRigging = normalizeRiggingConfig(rigging, drawState.poolIds, {
        allowRandomBye: drawState.remainingRandomByes > 0
      });
      if (nextRigging.pairs.length > 0 || nextRigging.randomByeId) {
        drawState.rigging = nextRigging;
      } else {
        delete drawState.rigging;
      }
    }
    return { round: nextRound, entry, completed: nextRound.status === "ongoing" };
  };

  const riggedPartnerMap = new Map();
  const lockedIds = new Set();
  for (const [idA, idB] of rigging.pairs) {
    riggedPartnerMap.set(idA, idB);
    riggedPartnerMap.set(idB, idA);
    lockedIds.add(idA);
    lockedIds.add(idB);
  }
  if (rigging.randomByeId) {
    lockedIds.add(rigging.randomByeId);
  }

  // 情况 1：抽签者被暗定抽中随机轮空
  if (rigging.randomByeId && drawerId === rigging.randomByeId && drawState.remainingRandomByes > 0) {
    return finishDraw(commitDrawPairOrBye(nextRound, drawerId, null, actorUserId, idGen, timestamp));
  }

  // 情况 2：抽签者存在暗签对手，跳过随机轮空判定直接配对
  if (riggedPartnerMap.has(drawerId)) {
    const opponentId = riggedPartnerMap.get(drawerId);
    return finishDraw(commitDrawPairOrBye(nextRound, drawerId, opponentId, actorUserId, idGen, timestamp));
  }

  // 情况 3：自由选手仅在自由待抽池范围内判定随机轮空与合规对手
  const freePoolIds = lockedIds.size > 0
    ? poolIds.filter(id => !lockedIds.has(id))
    : poolIds;
  const effectiveRandomByes = rigging.randomByeId ? 0 : drawState.remainingRandomByes;

  // 1. 判定随机轮空签
  if (effectiveRandomByes > 0) {
    const nonPlayersInPool = freePoolIds.filter(id => !isPlayer(id));
    const eligibleByeIds = (!drawOptions.allowPlayerBye && nonPlayersInPool.length > 0)
      ? nonPlayersInPool
      : freePoolIds;

    if (eligibleByeIds.includes(drawerId)) {
      const byeChance = effectiveRandomByes / eligibleByeIds.length;
      if (rng() < byeChance) {
        return finishDraw(commitDrawPairOrBye(nextRound, drawerId, null, actorUserId, idGen, timestamp));
      }
    }
  }

  // 2. 未抽中轮空，抽取合规对手
  const candidates = selectLegalOpponents(
    freePoolIds,
    drawerId,
    contestants,
    drawOptions,
    effectiveRandomByes,
    isPlayerFn
  );

  if (candidates.length === 0) {
    throw new ArenaEngineError("待抽池中没有可用的合法对手。");
  }

  const pickIndex = Math.floor(rng() * candidates.length) % candidates.length;
  const opponentId = candidates[pickIndex];
  return finishDraw(commitDrawPairOrBye(nextRound, drawerId, opponentId, actorUserId, idGen, timestamp));
}

/**
 * GM 一键/代抽完成待抽池中所有剩余选手的配对。
 * 先按规则均匀分配未发出的随机轮空，再优先为玩家角色撮合非玩家对手，防止顺序偏移引发无谓内战。
 * @param {object} round
 * @param {Record<string, object>} contestants
 * @param {object} [options]
 * @param {() => number} [options.rng=Math.random]
 * @param {(c: object, id: string) => boolean} [options.isPlayerFn=defaultIsPlayerFn]
 * @param {string} [options.actorUserId=""]
 * @param {() => string} [options.idGen=defaultIdGen]
 * @param {number} [options.timestamp=Date.now()]
 * @param {object|null} [options.rigging=null]
 * @returns {{ round: object, entry: object, addedMatches: object[], randomByeContestantId: string|null }}
 */
export function performBatchDrawRemaining(round, contestants = {}, options = {}) {
  const rng = options.rng || Math.random;
  const isPlayerFn = options.isPlayerFn || defaultIsPlayerFn;
  const idGen = options.idGen || defaultIdGen;
  const actorUserId = String(options.actorUserId || "");
  const timestamp = Number.isFinite(options.timestamp) ? options.timestamp : Date.now();

  if (!round || round.status !== "drawing" || !round.drawState) {
    throw new ArenaEngineError("当前轮次未处于抽签阶段。");
  }

  const nextRound = cloneData(round);
  const drawState = nextRound.drawState;
  const drawOptions = normalizeDrawOptions(nextRound.drawOptions);
  const isPlayer = id => Boolean(isPlayerFn(contestants[id], id));

  if (drawState.poolIds.length === 0) {
    delete drawState.rigging;
    nextRound.status = "ongoing";
    const emptyEntry = {
      eventId: idGen(),
      timestamp,
      kind: "batch_complete",
      actorUserId,
      drawerId: null,
      opponentId: null,
      slotIndex: null,
      summaryCount: 0
    };
    drawState.log.push(emptyEntry);
    return { round: nextRound, entry: emptyEntry, addedMatches: [], randomByeContestantId: null };
  }

  const rawRigging = options.rigging !== undefined ? options.rigging : drawState.rigging;
  const rigging = normalizeRiggingConfig(rawRigging, drawState.poolIds, {
    allowRandomBye: drawState.remainingRandomByes > 0
  });
  const hasRigging = rigging.pairs.length > 0 || Boolean(rigging.randomByeId);

  let randomByeContestantId = null;
  const addedMatches = [];
  const lockedPairIds = new Set();
  for (const [idA, idB] of rigging.pairs) {
    lockedPairIds.add(idA);
    lockedPairIds.add(idB);
  }

  // 1. 先处理随机轮空（有暗定轮空优先取用；否则在排除暗签对后的自由池中按原有规则抽取）。
  let pendingRiggedBye = rigging.randomByeId;
  while (drawState.remainingRandomByes > 0 && drawState.poolIds.length > 0) {
    let byeContestantId = null;
    if (pendingRiggedBye && drawState.poolIds.includes(pendingRiggedBye)) {
      byeContestantId = pendingRiggedBye;
      pendingRiggedBye = null;
    } else {
      const freePool = lockedPairIds.size > 0
        ? drawState.poolIds.filter(id => !lockedPairIds.has(id))
        : drawState.poolIds;
      const byePool = freePool.length > 0 ? freePool : drawState.poolIds;
      const nonPlayersInPool = byePool.filter(id => !isPlayer(id));
      const eligibleByeIds = (!drawOptions.allowPlayerBye && nonPlayersInPool.length > 0)
        ? nonPlayersInPool
        : byePool;
      const byeIdx = Math.floor(rng() * eligibleByeIds.length) % eligibleByeIds.length;
      byeContestantId = eligibleByeIds[byeIdx];
    }

    const slotIndex = drawState.reservedByeSlots.shift();
    if (slotIndex === undefined || !nextRound.nodes[slotIndex]) {
      throw new ArenaEngineError("随机轮空预留席位不足，无法完成批量补抽。");
    }
    nextRound.nodes[slotIndex].contestantId = byeContestantId;
    nextRound.nodes[slotIndex].byeSource = "random";
    drawState.remainingRandomByes = Math.max(0, drawState.remainingRandomByes - 1);
    drawState.poolIds = drawState.poolIds.filter(id => id !== byeContestantId);
    randomByeContestantId = byeContestantId;
  }

  // 2. 先组装暗签对（随机正反顺序），再按原有回避内战规则配对自由池剩余选手。
  const plannedPairs = [];
  for (const [idA, idB] of rigging.pairs) {
    if (!drawState.poolIds.includes(idA) || !drawState.poolIds.includes(idB)) continue;
    plannedPairs.push(rng() < 0.5 ? [idA, idB] : [idB, idA]);
    drawState.poolIds = drawState.poolIds.filter(id => id !== idA && id !== idB);
  }

  while (drawState.poolIds.length >= 2) {
    const playerPool = drawState.poolIds.filter(id => isPlayer(id));
    const drawerPool = (drawOptions.avoidPlayerVsPlayer && playerPool.length > 0)
      ? playerPool
      : drawState.poolIds;
    const drawerIdx = Math.floor(rng() * drawerPool.length) % drawerPool.length;
    const drawerId = drawerPool[drawerIdx];

    const candidates = selectLegalOpponents(
      drawState.poolIds,
      drawerId,
      contestants,
      drawOptions,
      drawState.remainingRandomByes,
      isPlayerFn
    );
    if (candidates.length === 0) {
      throw new ArenaEngineError("批量补抽时无法找到合法对手。");
    }
    const oppIdx = Math.floor(rng() * candidates.length) % candidates.length;
    const opponentId = candidates[oppIdx];

    plannedPairs.push([drawerId, opponentId]);
    drawState.poolIds = drawState.poolIds.filter(id => id !== drawerId && id !== opponentId);
  }

  // 3. 仅在存在暗签时洗牌席位顺序（避免暗签扎堆总榜前部，同时保持无暗签时 rng 消耗顺序不变）。
  if (hasRigging && plannedPairs.length > 1) {
    for (let i = plannedPairs.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1)) % (i + 1);
      [plannedPairs[i], plannedPairs[j]] = [plannedPairs[j], plannedPairs[i]];
    }
  }

  for (const [fighterAId, fighterBId] of plannedPairs) {
    const emptyMatch = nextRound.nodes.find(
      node => node.type === "match" && !node.contestantAId && !node.contestantBId
    );
    if (!emptyMatch) {
      throw new ArenaEngineError("没有可用的空对决席位，无法完成批量补抽。");
    }
    emptyMatch.contestantAId = fighterAId;
    emptyMatch.contestantBId = fighterBId;
    addedMatches.push(cloneData(emptyMatch));
  }

  if (drawState.poolIds.length !== 0) {
    throw new ArenaEngineError("批量补抽后仍有未配对选手，请检查本轮人数与轮空配置。");
  }

  delete drawState.rigging;
  nextRound.status = "ongoing";
  const entry = {
    eventId: idGen(),
    timestamp,
    kind: "batch_complete",
    actorUserId,
    drawerId: null,
    opponentId: null,
    slotIndex: null,
    summaryCount: addedMatches.length
  };
  drawState.log.push(entry);

  return {
    round: nextRound,
    entry,
    addedMatches,
    randomByeContestantId
  };
}

/**
 * 校验消除轮是否尚未产生任何胜者（用于排位微调保护）。
 * @param {object} round
 */
function assertRoundMatchesUnstarted(round) {
  if (!round || round.mode !== "elimination") {
    throw new ArenaEngineError("仅淘汰赛轮次支持调整席位与对位。");
  }
  if (round.status === "finished") {
    throw new ArenaEngineError("本轮已结束，不可再调整排位。");
  }
  const hasWinner = (round.nodes || []).some(node => node.type === "match" && Boolean(node.winnerId));
  if (hasWinner) {
    throw new ArenaEngineError("本轮已有场次决出胜负，不可再调整排位。");
  }
}

/**
 * 互换本轮任意两个席位节点在 nodes[] 中的顺序（决定下一轮对位）。
 * @param {object} round
 * @param {number} slotIndexA
 * @param {number} slotIndexB
 * @returns {object}
 */
export function swapRoundNodes(round, slotIndexA, slotIndexB) {
  assertRoundMatchesUnstarted(round);
  const nextRound = cloneData(round);
  const nodes = nextRound.nodes || [];

  if (
    !Number.isInteger(slotIndexA) || !Number.isInteger(slotIndexB)
    || slotIndexA < 0 || slotIndexB < 0
    || slotIndexA >= nodes.length || slotIndexB >= nodes.length
  ) {
    throw new ArenaEngineError("席位序号越界，无法交换。");
  }
  if (slotIndexA === slotIndexB) return nextRound;

  const temp = nodes[slotIndexA];
  nodes[slotIndexA] = nodes[slotIndexB];
  nodes[slotIndexB] = temp;
  nodes[slotIndexA].slotIndex = slotIndexA;
  nodes[slotIndexB].slotIndex = slotIndexB;

  if (Array.isArray(nextRound.drawState?.reservedByeSlots)) {
    nextRound.drawState.reservedByeSlots = nextRound.drawState.reservedByeSlots.map(slot => {
      if (slot === slotIndexA) return slotIndexB;
      if (slot === slotIndexB) return slotIndexA;
      return slot;
    });
  }

  return nextRound;
}

/**
 * 互换本轮未开打的两场对决（或同一场内双方）中的单个选手。
 * @param {object} round
 * @param {string} matchIdA
 * @param {"A"|"B"} sideA
 * @param {string} matchIdB
 * @param {"A"|"B"} sideB
 * @returns {object}
 */
export function swapMatchContestants(round, matchIdA, sideA, matchIdB, sideB) {
  assertRoundMatchesUnstarted(round);
  if ((sideA !== "A" && sideA !== "B") || (sideB !== "A" && sideB !== "B")) {
    throw new ArenaEngineError("对位方向参数无效。");
  }

  const nextRound = cloneData(round);
  const nodeA = (nextRound.nodes || []).find(n => n.id === matchIdA);
  const nodeB = (nextRound.nodes || []).find(n => n.id === matchIdB);
  if (!nodeA || nodeA.type !== "match" || !nodeB || nodeB.type !== "match") {
    throw new ArenaEngineError("找不到可交换的对决场次。");
  }

  const keyA = sideA === "A" ? "contestantAId" : "contestantBId";
  const keyB = sideB === "A" ? "contestantAId" : "contestantBId";
  if (!nodeA[keyA] || !nodeB[keyB]) {
    throw new ArenaEngineError("存在尚未抽签落位的空位，暂不可交换选手。");
  }

  const temp = nodeA[keyA];
  nodeA[keyA] = nodeB[keyB];
  nodeB[keyB] = temp;

  // 若为按序晋级生成的对决，同步交换来源席位索引以保持树状连线指向准确。
  if (Array.isArray(nodeA.sourceNodeIndices) && Array.isArray(nodeB.sourceNodeIndices)) {
    const idxA = sideA === "A" ? 0 : 1;
    const idxB = sideB === "A" ? 0 : 1;
    const tempSrc = nodeA.sourceNodeIndices[idxA];
    nodeA.sourceNodeIndices[idxA] = nodeB.sourceNodeIndices[idxB];
    nodeB.sourceNodeIndices[idxB] = tempSrc;
  }

  return nextRound;
}

/**
 * 判断某轮是否全部对决均已决出胜者。
 * @param {object} round
 * @returns {boolean}
 */
function areAllRoundMatchesDecided(round) {
  if (!round || round.status === "drawing") return false;
  if (round.mode === "round_robin") {
    const matches = round.robinMatches || [];
    return matches.length > 0 && matches.every(m => Boolean(m.winnerId));
  }
  const nodes = round.nodes || [];
  const matches = nodes.filter(n => n.type === "match");
  const byes = nodes.filter(n => n.type === "bye");
  return matches.every(m => Boolean(m.winnerId)) && byes.every(b => Boolean(b.contestantId));
}

/**
 * 判定指定场次的胜者（兼容淘汰赛与循环赛）。
 * @param {object} round
 * @param {string} matchId
 * @param {string} winnerId
 * @param {string} [note=""]
 * @returns {object}
 */
export function setMatchWinner(round, matchId, winnerId, note = "") {
  if (!round || round.status === "drawing") {
    throw new ArenaEngineError("抽签尚未完成，暂不可判定胜负。");
  }
  const nextRound = cloneData(round);
  const list = nextRound.mode === "round_robin" ? nextRound.robinMatches : nextRound.nodes;
  const match = (list || []).find(
    m => m.id === matchId && (nextRound.mode === "round_robin" || m.type === "match")
  );
  if (!match) {
    throw new ArenaEngineError("找不到指定对决场次。");
  }
  if (!match.contestantAId || !match.contestantBId) {
    throw new ArenaEngineError("该场次选手尚未齐备，不可判定胜负。");
  }
  if (winnerId !== match.contestantAId && winnerId !== match.contestantBId) {
    throw new ArenaEngineError("指定的胜者并非本场参战选手。");
  }
  if (match.winnerId) {
    throw new ArenaEngineError("该场次已判定胜负，如需改判请先撤销原结果。");
  }

  match.winnerId = winnerId;
  match.note = String(note ?? "").trim();

  if (areAllRoundMatchesDecided(nextRound)) {
    nextRound.status = "finished";
  }
  return nextRound;
}

/**
 * 撤销指定场次的胜负判定（兼容淘汰赛与循环赛）。
 * 是否允许跨轮撤销由管理器检查下一轮存在性与开打状态后决定。
 * @param {object} round
 * @param {string} matchId
 * @returns {object}
 */
export function clearMatchWinner(round, matchId) {
  if (!round || round.status === "drawing") {
    throw new ArenaEngineError("抽签尚未完成，无需撤销胜负。");
  }
  const nextRound = cloneData(round);
  const list = nextRound.mode === "round_robin" ? nextRound.robinMatches : nextRound.nodes;
  const match = (list || []).find(
    m => m.id === matchId && (nextRound.mode === "round_robin" || m.type === "match")
  );
  if (!match) {
    throw new ArenaEngineError("找不到指定对决场次。");
  }
  if (!match.winnerId) {
    throw new ArenaEngineError("该场次尚未判定胜负。");
  }

  match.winnerId = null;
  match.note = "";
  nextRound.status = "ongoing";
  if (nextRound.mode === "round_robin") {
    nextRound.robinRanking = [];
    nextRound.robinRankingManual = false;
  }
  return nextRound;
}

/**
 * 统计循环赛积分榜，并识别胜负关系无法消解的头名连环套平局。
 * @param {object} round
 * @returns {{
 *   standings: Array<{
 *     contestantId: string,
 *     wins: number,
 *     losses: number,
 *     played: number,
 *     rank: number,
 *     isTied: boolean
 *   }>,
 *   hasTopTie: boolean,
 *   tiedTopIds: string[],
 *   topWinTiedIds: string[],
 *   allDecided: boolean
 * }}
 */
export function computeRobinStandings(round) {
  if (!round || round.mode !== "round_robin") {
    throw new ArenaEngineError("仅循环赛轮次可统计循环积分榜。");
  }

  const statsMap = new Map();
  const ensure = id => {
    if (!id) return null;
    if (!statsMap.has(id)) {
      statsMap.set(id, { contestantId: id, wins: 0, losses: 0, played: 0, beatSet: new Set() });
    }
    return statsMap.get(id);
  };

  const matches = round.robinMatches || [];
  let allDecided = matches.length > 0;

  for (const m of matches) {
    const a = ensure(m.contestantAId);
    const b = ensure(m.contestantBId);
    if (!m.winnerId) {
      allDecided = false;
      continue;
    }
    if (a && b) {
      a.played += 1;
      b.played += 1;
      if (m.winnerId === m.contestantAId) {
        a.wins += 1;
        b.losses += 1;
        a.beatSet.add(m.contestantBId);
      } else if (m.winnerId === m.contestantBId) {
        b.wins += 1;
        a.losses += 1;
        b.beatSet.add(m.contestantAId);
      }
    }
  }

  const entries = Array.from(statsMap.values());
  if (entries.length === 0) {
    return {
      standings: [],
      hasTopTie: false,
      tiedTopIds: [],
      hasRunnerUpTie: false,
      tiedRunnerUpIds: [],
      topWinTiedIds: [],
      allDecided: false
    };
  }

  // 按胜场分组，组内再按相互胜负净胜场排序，依然同分则标记并列。
  entries.sort((x, y) => y.wins - x.wins || x.losses - y.losses);

  const standings = [];
  let cursor = 0;
  let currentRank = 1;
  let hasTopTie = false;
  let tiedTopIds = [];
  let hasRunnerUpTie = false;
  let tiedRunnerUpIds = [];
  let topWinTiedIds = [];

  while (cursor < entries.length) {
    const tierWins = entries[cursor].wins;
    const group = [];
    while (cursor < entries.length && entries[cursor].wins === tierWins) {
      group.push(entries[cursor]);
      cursor++;
    }

    if (currentRank === 1 && group.length > 1) {
      topWinTiedIds = group.map(g => g.contestantId);
    }

    if (group.length === 1) {
      const g = group[0];
      standings.push({
        contestantId: g.contestantId,
        wins: g.wins,
        losses: g.losses,
        played: g.played,
        rank: currentRank,
        isTied: false
      });
      currentRank += 1;
      continue;
    }

    // 计算同分小组内部的相互胜场
    const groupIds = new Set(group.map(g => g.contestantId));
    const miniScored = group.map(g => {
      let miniWins = 0;
      for (const beaten of g.beatSet) {
        if (groupIds.has(beaten)) miniWins += 1;
      }
      return { ...g, miniWins };
    });
    miniScored.sort((x, y) => y.miniWins - x.miniWins || x.losses - y.losses);

    let subIdx = 0;
    while (subIdx < miniScored.length) {
      const subMiniWins = miniScored[subIdx].miniWins;
      const subGroup = [];
      while (subIdx < miniScored.length && miniScored[subIdx].miniWins === subMiniWins) {
        subGroup.push(miniScored[subIdx]);
        subIdx++;
      }
      const isSubTied = subGroup.length > 1;
      if (currentRank === 1 && isSubTied) {
        hasTopTie = true;
        tiedTopIds = subGroup.map(g => g.contestantId);
      } else if (currentRank === 2 && isSubTied) {
        hasRunnerUpTie = true;
        tiedRunnerUpIds = subGroup.map(g => g.contestantId);
      }
      for (const g of subGroup) {
        standings.push({
          contestantId: g.contestantId,
          wins: g.wins,
          losses: g.losses,
          played: g.played,
          rank: currentRank,
          isTied: isSubTied
        });
      }
      currentRank += subGroup.length;
    }
  }

  return {
    standings,
    hasTopTie,
    tiedTopIds,
    hasRunnerUpTie,
    tiedRunnerUpIds,
    topWinTiedIds,
    allDecided
  };
}

/**
 * 提取本轮所有晋级条目（包含来源席位号，供按序晋级连线使用）。
 * @param {object} round
 * @returns {Array<{ contestantId: string, sourceNodeIndex: number|null, wasBye: boolean }>}
 */
export function getRoundAdvancerEntries(round) {
  if (!round || round.status === "drawing") {
    throw new ArenaEngineError("本轮抽签尚未完成。");
  }
  if (round.mode === "round_robin") {
    const info = computeRobinStandings(round);
    if (!info.allDecided) {
      throw new ArenaEngineError("循环赛尚有未决胜负的场次。");
    }
    const ranking = Array.isArray(round.robinRanking) && round.robinRanking.length > 0
      ? round.robinRanking
      : info.standings.map(s => s.contestantId);
    return ranking.map(id => ({ contestantId: id, sourceNodeIndex: null, wasBye: false }));
  }

  const nodes = round.nodes || [];
  const advancers = [];
  for (const node of nodes) {
    if (node.type === "bye") {
      if (!node.contestantId) {
        throw new ArenaEngineError(`第 ${node.slotIndex + 1} 号轮空席位尚未落位选手。`);
      }
      advancers.push({ contestantId: node.contestantId, sourceNodeIndex: node.slotIndex, wasBye: true });
    } else if (node.type === "match") {
      if (!node.winnerId) {
        throw new ArenaEngineError(`第 ${node.slotIndex + 1} 号对决尚未判定胜者。`);
      }
      advancers.push({ contestantId: node.winnerId, sourceNodeIndex: node.slotIndex, wasBye: false });
    }
  }
  return advancers;
}

/**
 * 校验本轮全场次完赛后，按席位顺序返回晋级选手 ID 列表（或循环赛排名）。
 * @param {object} round
 * @returns {string[]}
 */
export function getRoundAdvancers(round) {
  return getRoundAdvancerEntries(round).map(entry => entry.contestantId);
}

/**
 * 按序直接晋级生成下一轮淘汰赛（不重抽）。
 * 偶数人直接相邻配对；奇数人须指定或随机抽取 1 人轮空（默认避开上一轮轮空者），其余按序两两合并。
 * @param {object} prevRound
 * @param {object} [options]
 * @param {string|null} [options.oddByeContestantId=null]
 * @param {number|null} [options.oddByePreferredSlot=null]
 * @param {string[]} [options.prevByeIds]
 * @param {() => number} [options.rng=Math.random]
 * @param {() => string} [options.idGen=defaultIdGen]
 * @param {string} [options.label]
 * @returns {object} ArenaRound
 */
export function buildSequentialNextRound(prevRound, options = {}) {
  const rng = options.rng || Math.random;
  const idGen = options.idGen || defaultIdGen;
  const advancers = getRoundAdvancerEntries(prevRound);
  if (advancers.length < 2) {
    throw new ArenaEngineError("晋级人数不足 2 人，已决出最终冠军，无需生成下一轮。");
  }

  const nextRoundNumber = prevRound.roundNumber + 1;
  const drawOptions = normalizeDrawOptions(prevRound.drawOptions);

  // 收集上一轮轮空者 ID，供随机挑选轮空时优先避让
  const prevByeIds = new Set(
    Array.isArray(options.prevByeIds)
      ? options.prevByeIds
      : (prevRound.nodes || []).filter(n => n.type === "bye" && n.contestantId).map(n => n.contestantId)
  );

  if (advancers.length % 2 === 0) {
    const nodes = [];
    for (let i = 0; i < advancers.length; i += 2) {
      const left = advancers[i];
      const right = advancers[i + 1];
      const node = createEmptyNode(nodes.length, "match", idGen);
      node.contestantAId = left.contestantId;
      node.contestantBId = right.contestantId;
      node.sourceNodeIndices = [left.sourceNodeIndex, right.sourceNodeIndex];
      nodes.push(node);
    }

    return {
      id: idGen(),
      roundNumber: nextRoundNumber,
      label: options.label || `第 ${nextRoundNumber} 轮`,
      mode: "elimination",
      transitionType: "sequential",
      status: "ongoing",
      drawOptions,
      drawState: { poolIds: [], remainingRandomByes: 0, reservedByeSlots: [], log: [] },
      nodes,
      robinMatches: [],
      robinRanking: []
    };
  }

  // 奇数人：选定 1 人轮空
  let chosenEntry = null;
  let byeSource = "random";
  if (options.oddByeContestantId) {
    chosenEntry = advancers.find(a => a.contestantId === options.oddByeContestantId) || null;
    if (!chosenEntry) {
      throw new ArenaEngineError("指定的轮空选手不在本轮晋级名单中。");
    }
    byeSource = "manual";
  } else {
    const nonPrevBye = advancers.filter(a => !prevByeIds.has(a.contestantId));
    const candidatePool = nonPrevBye.length > 0 ? nonPrevBye : advancers;
    const pickIdx = Math.floor(rng() * candidatePool.length) % candidatePool.length;
    chosenEntry = candidatePool[pickIdx];
    byeSource = "random";
  }

  const totalSlots = (advancers.length - 1) / 2 + 1;
  const { manualSlotByContestant } = planByeSlotIndices(
    totalSlots,
    { [chosenEntry.contestantId]: options.oddByePreferredSlot ?? null },
    0
  );
  const byeSlotIndex = manualSlotByContestant[chosenEntry.contestantId];
  const remaining = advancers.filter(a => a.contestantId !== chosenEntry.contestantId);

  const nodes = [];
  let pairCursor = 0;
  for (let slotIndex = 0; slotIndex < totalSlots; slotIndex++) {
    if (slotIndex === byeSlotIndex) {
      const byeNode = createEmptyNode(slotIndex, "bye", idGen);
      byeNode.contestantId = chosenEntry.contestantId;
      byeNode.byeSource = byeSource;
      byeNode.sourceNodeIndex = chosenEntry.sourceNodeIndex;
      nodes.push(byeNode);
    } else {
      const left = remaining[pairCursor++];
      const right = remaining[pairCursor++];
      const matchNode = createEmptyNode(slotIndex, "match", idGen);
      matchNode.contestantAId = left.contestantId;
      matchNode.contestantBId = right.contestantId;
      matchNode.sourceNodeIndices = [left.sourceNodeIndex, right.sourceNodeIndex];
      nodes.push(matchNode);
    }
  }

  return {
    id: idGen(),
    roundNumber: nextRoundNumber,
    label: options.label || `第 ${nextRoundNumber} 轮`,
    mode: "elimination",
    transitionType: "sequential",
    status: "ongoing",
    drawOptions,
    drawState: { poolIds: [], remainingRandomByes: 0, reservedByeSlots: [], log: [] },
    nodes,
    robinMatches: [],
    robinRanking: []
  };
}

/**
 * 基于上一轮完赛结果生成下一轮重抽草稿（默认继承上一轮抽签配置）。
 * @param {object} prevRound
 * @returns {object} ArenaData.draft
 */
export function buildRedrawDraftFromRound(prevRound) {
  const entrantIds = getRoundAdvancers(prevRound);
  if (entrantIds.length < 2) {
    throw new ArenaEngineError("晋级人数不足 2 人，无需开启新一轮抽签。");
  }
  return {
    roundNumber: prevRound.roundNumber + 1,
    transitionType: "redraw",
    entrantIds,
    manualByes: {},
    drawOptions: normalizeDrawOptions(prevRound.drawOptions)
  };
}

/**
 * 构建循环决胜赛轮次（生成全部两两对阵 M*(M-1)/2 场）。
 * @param {object|null} prevRound
 * @param {string[]} advancerIds
 * @param {object} [options]
 * @param {() => string} [options.idGen=defaultIdGen]
 * @param {string} [options.label]
 * @returns {object} ArenaRound
 */
export function buildRoundRobinRound(prevRound, advancerIds, options = {}) {
  const idGen = options.idGen || defaultIdGen;
  const ids = Array.isArray(advancerIds) ? [...advancerIds] : [];
  if (new Set(ids).size !== ids.length || ids.length < 2) {
    throw new ArenaEngineError("循环决胜赛至少需要 2 名不重复选手。");
  }

  const roundNumber = prevRound ? prevRound.roundNumber + 1 : 1;
  const robinMatches = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      robinMatches.push({
        id: idGen(),
        contestantAId: ids[i],
        contestantBId: ids[j],
        winnerId: null,
        note: ""
      });
    }
  }

  return {
    id: idGen(),
    roundNumber,
    label: options.label || `${ids.length}强循环决胜`,
    mode: "round_robin",
    transitionType: "round_robin",
    status: "ongoing",
    drawOptions: normalizeDrawOptions(prevRound?.drawOptions),
    drawState: { poolIds: [], remainingRandomByes: 0, reservedByeSlots: [], log: [] },
    nodes: [],
    robinMatches,
    robinRanking: [],
    robinRankingManual: false
  };
}

/**
 * 提取循环赛轮次中所有参战选手 ID（去重保序）。
 * @param {object} round
 * @returns {string[]}
 */
export function getRoundRobinParticipants(round) {
  if (!round || round.mode !== "round_robin") return [];
  const seen = new Set();
  const ids = [];
  for (const m of round.robinMatches || []) {
    if (m.contestantAId && !seen.has(m.contestantAId)) {
      seen.add(m.contestantAId);
      ids.push(m.contestantAId);
    }
    if (m.contestantBId && !seen.has(m.contestantBId)) {
      seen.add(m.contestantBId);
      ids.push(m.contestantBId);
    }
  }
  return ids;
}

/**
 * 根据完整轮次列表计算落幕荣誉榜（冠军、亚军、季军）。
 * 未达到终局条件时返回 null；兼容淘汰赛终局与循环决胜（含加赛回溯补全名次）。
 * @param {object[]} rounds
 * @returns {{ championId: string|null, runnerUpId: string|null, thirdPlaceIds: string[] } | null}
 */
export function computeArenaPodium(rounds = []) {
  if (!Array.isArray(rounds) || rounds.length === 0) return null;
  const lastRound = rounds[rounds.length - 1];
  if (!lastRound || lastRound.status !== "finished") return null;

  if (lastRound.mode === "elimination") {
    const advancers = getRoundAdvancers(lastRound);
    if (advancers.length !== 1) return null;

    const championId = advancers[0];
    const finalMatch = (lastRound.nodes || []).find(n => n.type === "match");
    const runnerUpId = finalMatch
      ? (finalMatch.contestantAId === championId ? finalMatch.contestantBId : finalMatch.contestantAId)
      : null;

    const thirdPlaceIds = [];
    const prevRound = rounds.length >= 2 ? rounds[rounds.length - 2] : null;
    if (prevRound && prevRound.mode === "elimination") {
      for (const node of prevRound.nodes || []) {
        if (node.type !== "match" || !node.winnerId) continue;
        const loserId = node.contestantAId === node.winnerId ? node.contestantBId : node.contestantAId;
        if (loserId && loserId !== championId && loserId !== runnerUpId && !thirdPlaceIds.includes(loserId)) {
          thirdPlaceIds.push(loserId);
        }
      }
    }

    return { championId, runnerUpId, thirdPlaceIds };
  }

  if (lastRound.mode === "round_robin") {
    const info = computeRobinStandings(lastRound);
    if (!info.allDecided) return null;

    const hasManual = lastRound.robinRankingManual === true
      || (lastRound.robinRankingManual === undefined
        && Array.isArray(lastRound.robinRanking)
        && lastRound.robinRanking.length > 0);
    // 若未经过手动裁定且冠/亚军席位存在同分并列，禁止按列表顺序强行拆分奖项。
    if (!hasManual && (info.hasTopTie || info.hasRunnerUpTie)) {
      return null;
    }
    const combinedEntries = [];
    const seenIds = new Set();

    const appendRoundEntries = (round, standingsInfo, isManualRound) => {
      if (isManualRound) {
        for (const id of round.robinRanking || []) {
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          combinedEntries.push({
            contestantId: id,
            rank: combinedEntries.length + 1,
            isTied: false
          });
        }
        return;
      }

      const remaining = standingsInfo.standings.filter(s => !seenIds.has(s.contestantId));
      let cursor = 0;
      while (cursor < remaining.length) {
        const origRank = remaining[cursor].rank;
        const tier = [];
        while (cursor < remaining.length && remaining[cursor].rank === origRank) {
          tier.push(remaining[cursor]);
          cursor++;
        }
        const assignedRank = combinedEntries.length + 1;
        const isTied = tier.length > 1;
        for (const item of tier) {
          seenIds.add(item.contestantId);
          combinedEntries.push({
            contestantId: item.contestantId,
            rank: assignedRank,
            isTied
          });
        }
      }
    };

    appendRoundEntries(lastRound, info, hasManual);

    // 若最后一轮是仅限头名同分者的加赛，向前回溯循环轮补全未参与加赛的后续名次及并列关系。
    for (let idx = rounds.length - 2; idx >= 0; idx--) {
      const earlier = rounds[idx];
      if (!earlier || earlier.mode !== "round_robin") break;
      const earlierInfo = computeRobinStandings(earlier);
      const earlierManual = earlier.robinRankingManual === true
        || (earlier.robinRankingManual === undefined
          && Array.isArray(earlier.robinRanking)
          && earlier.robinRanking.length > 0);
      appendRoundEntries(earlier, earlierInfo, earlierManual);
    }

    const championId = combinedEntries[0]?.contestantId || null;
    const runnerUpId = combinedEntries[1]?.contestantId || null;

    let thirdPlaceIds = [];
    const rank3Entries = combinedEntries.filter(e => e.rank === 3).map(e => e.contestantId);
    if (rank3Entries.length > 0) {
      thirdPlaceIds = rank3Entries;
    } else if (combinedEntries[2]?.contestantId) {
      thirdPlaceIds = [combinedEntries[2].contestantId];
    }

    return { championId, runnerUpId, thirdPlaceIds };
  }

  return null;
}
