import { ArenaManager } from "../managers/arena-manager.mjs";
import {
  computeRobinStandings,
  computeRoundCapacity,
  getRoundAdvancers,
  getRoundRobinParticipants,
  normalizeRiggingConfig,
  validateRiggingConfig
} from "../utils/arena-engine.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

function loc(key, data) {
  if (!globalThis.game?.i18n) return key;
  return data ? game.i18n.format(key, data) : game.i18n.localize(key);
}

function escapeHtml(value) {
  return foundry.utils.escapeHTML(String(value ?? ""));
}

/**
 * 演武擂台主界面（单实例 AppV2）
 * 内置四视图切换：lobby（擂台大厅）/ draft（筹备点将台）/ drawing（演武签台）/ bracket（对阵表树）。
 */
export class XJZLArenaApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "xjzl-arena-app",
    tag: "div",
    classes: ["xjzl-arena-app"],
    position: { width: 1040, height: 740 },
    window: {
      title: "XJZL.Arena.Title",
      icon: "fas fa-trophy",
      resizable: true
    },
    actions: {
      goLobby: XJZLArenaApp.prototype._onGoLobby,
      switchView: XJZLArenaApp.prototype._onSwitchView,
      createArena: XJZLArenaApp.prototype._onCreateArena,
      enterArena: XJZLArenaApp.prototype._onEnterArena,
      deleteArena: XJZLArenaApp.prototype._onDeleteArena,
      editArenaSettings: XJZLArenaApp.prototype._onEditArenaSettings,
      removeContestant: XJZLArenaApp.prototype._onRemoveContestant,
      toggleHideDetails: XJZLArenaApp.prototype._onToggleHideDetails,
      startDrawing: XJZLArenaApp.prototype._onStartDrawing,
      cancelRedrawDraft: XJZLArenaApp.prototype._onCancelRedrawDraft,
      manageRigging: XJZLArenaApp.prototype._onManageRigging,
      playerDraw: XJZLArenaApp.prototype._onPlayerDraw,
      gmBatchDraw: XJZLArenaApp.prototype._onGmBatchDraw,
      inspectContestant: XJZLArenaApp.prototype._onInspectContestant,
      toggleReorderMode: XJZLArenaApp.prototype._onToggleReorderMode,
      selectSwapSlot: XJZLArenaApp.prototype._onSelectSwapSlot,
      selectSwapFighter: XJZLArenaApp.prototype._onSelectSwapFighter,
      judgeMatchWinner: XJZLArenaApp.prototype._onJudgeMatchWinner,
      clearMatchWinner: XJZLArenaApp.prototype._onClearMatchWinner,
      advanceSequential: XJZLArenaApp.prototype._onAdvanceSequential,
      startRedrawDraft: XJZLArenaApp.prototype._onStartRedrawDraft,
      startRoundRobin: XJZLArenaApp.prototype._onStartRoundRobin,
      startTiebreakerRound: XJZLArenaApp.prototype._onStartTiebreakerRound,
      finalizeRoundRobin: XJZLArenaApp.prototype._onFinalizeRoundRobin,
      manualFinalizeRoundRobin: XJZLArenaApp.prototype._onManualFinalizeRoundRobin,
      zoomInBracket: XJZLArenaApp.prototype._onZoomInBracket,
      zoomOutBracket: XJZLArenaApp.prototype._onZoomOutBracket,
      resetBracketZoom: XJZLArenaApp.prototype._onResetBracketZoom,
      fitBracketView: XJZLArenaApp.prototype._onFitBracketView,
      locateMyMatch: XJZLArenaApp.prototype._onLocateMyMatch
    }
  };

  static PARTS = {
    main: {
      template: "systems/xjzl-system/templates/apps/arena-app.hbs",
      scrollable: [".arena-scroll-area"]
    }
  };

  /**
   * 统一打开或聚焦演武擂台单实例窗口。
   * @returns {Promise<XJZLArenaApp>}
   */
  static async open() {
    const existing = foundry.applications?.instances?.get?.("xjzl-arena-app");
    if (existing) {
      await existing.render({ force: true });
      existing.bringToFront?.();
      return existing;
    }
    const app = new this();
    await app.render({ force: true });
    return app;
  }

  constructor(options = {}) {
    super(options);
    this.selectedArenaId = null;
    this.viewMode = "lobby";
    this.selectedDrawerId = null;
    this.selectedDrawingRoundIdx = null;
    this.reorderMode = false;
    this.pendingSwap = null;
    this.bracketZoom = 1;
    this.bracketPan = { x: 0, y: 0 };
    this._bracketCameraKey = null;
    this._locateCycleIdx = 0;
    this._lastKnownStatus = null;
    this.busy = false;
    this._hookId = null;
    this._resizeObserver = null;
    this._panCleanup = null;
  }

  _onFirstRender(_context, _options) {
    if (this._hookId === null) {
      this._hookId = Hooks.on("xjzl.arenasUpdated", () => {
        if (this.rendered) {
          this.render({ force: false });
        }
      });
    }
  }

  _onClose(_options) {
    if (this._hookId !== null) {
      Hooks.off("xjzl.arenasUpdated", this._hookId);
      this._hookId = null;
    }
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this._panCleanup?.();
    this._panCleanup = null;
  }

  /**
   * 同步视图模式：仅在阶段首次切换时自动跟随到对应视图，不覆盖用户后续手动切换的回看页签。
   * @param {object|null} arena
   */
  _syncViewWithArena(arena) {
    if (!arena) {
      this.selectedArenaId = null;
      this.viewMode = "lobby";
      this.reorderMode = false;
      this.pendingSwap = null;
      this._lastKnownStatus = null;
      return;
    }
    const isGM = Boolean(game.user?.isGM);
    const hasRounds = (arena.rounds?.length || 0) > 0;
    const prevStatus = this._lastKnownStatus;
    this._lastKnownStatus = arena.status;

    // 筹备界面仅对 GM 开放：玩家若停留在首轮筹备中退回大厅，若为重抽筹备则看历史对阵表
    if (!isGM && (this.viewMode === "draft" || (arena.status === "draft" && !hasRounds))) {
      if (hasRounds) {
        this.viewMode = "bracket";
      } else {
        this.selectedArenaId = null;
        this.viewMode = "lobby";
        this.reorderMode = false;
        this.pendingSwap = null;
        this._lastKnownStatus = null;
        return;
      }
    }

    if (this.viewMode === "lobby") return;

    if (arena.status === "draft") {
      if (isGM && (prevStatus !== "draft" || this.viewMode !== "bracket" || !hasRounds)) {
        this.viewMode = "draft";
      }
    } else if (arena.status === "drawing") {
      if (prevStatus === "draft" && (this.viewMode === "draft" || this.viewMode === "bracket")) {
        this.viewMode = "drawing";
      }
    } else if (arena.status === "ongoing" || arena.status === "finished") {
      // 仅当状态首次从 drawing/draft 跃迁到 ongoing/finished 时自动跳转对阵表；
      // 之后用户手动切去「演武签台」回看记录时，不再强行拉回对阵表。
      if ((prevStatus === "drawing" || prevStatus === "draft") && (this.viewMode === "drawing" || this.viewMode === "draft")) {
        this.viewMode = "bracket";
      }
    }
  }

  async _prepareContext() {
    const isGM = Boolean(game.user?.isGM);
    const arenas = ArenaManager.listArenas();
    const activeArena = this.selectedArenaId ? ArenaManager.getArena(this.selectedArenaId) : null;
    this._syncViewWithArena(activeArena);

    const statusLabelMap = {
      draft: loc("XJZL.Arena.Status.Draft"),
      drawing: loc("XJZL.Arena.Status.Drawing"),
      ongoing: loc("XJZL.Arena.Status.Ongoing"),
      finished: loc("XJZL.Arena.Status.Finished")
    };

    const arenaSummaries = arenas.map(a => {
      const currentRound = a.rounds?.[a.rounds.length - 1] || null;
      const hasArenaRounds = (a.rounds?.length || 0) > 0;
      const entrantCount = a.status === "draft" && a.draft
        ? a.draft.entrantIds.length
        : Object.keys(a.contestants || {}).length;
      return {
        id: a.id,
        name: a.name,
        status: a.status,
        statusLabel: statusLabelMap[a.status] || a.status,
        roundLabel: currentRound?.label || (a.draft ? loc("XJZL.Arena.RoundLabel", { num: a.draft.roundNumber }) : ""),
        entrantCount,
        hasRounds: hasArenaRounds,
        canEnter: isGM || a.status !== "draft" || hasArenaRounds,
        isFinished: a.status === "finished"
      };
    });

    const activeOngoingList = arenaSummaries.filter(a => !a.isFinished && a.canEnter);
    const quickArena = activeOngoingList.length === 1 ? activeOngoingList[0] : null;
    const hasRounds = (activeArena?.rounds?.length || 0) > 0;

    const context = {
      isGM,
      viewMode: this.viewMode,
      isLobby: this.viewMode === "lobby",
      isDraft: isGM && this.viewMode === "draft",
      isDrawing: this.viewMode === "drawing",
      isBracket: this.viewMode === "bracket",
      busy: this.busy,
      arenas: arenaSummaries,
      hasArenas: arenaSummaries.length > 0,
      quickArena,
      activeArena: activeArena ? {
        id: activeArena.id,
        name: activeArena.name,
        status: activeArena.status,
        statusLabel: statusLabelMap[activeArena.status] || activeArena.status,
        settings: activeArena.settings || {},
        canViewDraft: isGM && activeArena.status === "draft" && Boolean(activeArena.draft),
        canViewDrawing: activeArena.status === "drawing" || hasRounds,
        canViewBracket: hasRounds
      } : null,
      draftCtx: null,
      drawingCtx: null,
      bracketCtx: null
    };

    if (activeArena && isGM && this.viewMode === "draft") {
      context.draftCtx = this._prepareDraftContext(activeArena, isGM, activeArena.draft?.rigging || null);
    } else if (activeArena && this.viewMode === "drawing") {
      const rounds = activeArena.rounds || [];
      const currentRound = rounds[rounds.length - 1] || null;
      const rigging = (isGM && activeArena.status === "drawing" && currentRound?.status === "drawing")
        ? (currentRound.drawState?.rigging || null)
        : null;
      context.drawingCtx = this._prepareDrawingContext(activeArena, isGM, rigging);
    } else if (activeArena && this.viewMode === "bracket") {
      context.bracketCtx = this._prepareBracketContext(activeArena, isGM);
    }

    return context;
  }

  _prepareDraftContext(arena, isGM, rawRigging = null) {
    const draft = arena.draft;
    if (!draft) return null;

    const entrantIds = draft.entrantIds || [];
    const manualByes = draft.manualByes || {};
    const entrantCount = entrantIds.length;
    const manualByeCount = Object.keys(manualByes).length;

    let capacity = null;
    let capacityError = "";
    if (entrantCount >= 2) {
      try {
        capacity = computeRoundCapacity(entrantCount, manualByeCount);
      } catch (err) {
        capacityError = err.message;
      }
    }

    const drawPoolIds = entrantIds.filter(id => !Object.hasOwn(manualByes, id));
    const rigging = isGM
      ? normalizeRiggingConfig(rawRigging, drawPoolIds, {
        allowRandomBye: Boolean(capacity && capacity.randomByeCount > 0)
      })
      : { pairs: [], randomByeId: null };
    const riggingPairByContestant = new Map();
    rigging.pairs.forEach(([idA, idB], idx) => {
      const pairNum = idx + 1;
      riggingPairByContestant.set(idA, { pairNum, opponentId: idB });
      riggingPairByContestant.set(idB, { pairNum, opponentId: idA });
    });
    const riggingCount = rigging.pairs.length + (rigging.randomByeId ? 1 : 0);

    const totalSlots = capacity?.totalSlots || 0;
    const halfSplit = Math.ceil(totalSlots / 2);
    const takenSlots = new Map();
    for (const [id, slot] of Object.entries(manualByes)) {
      if (slot !== null && slot !== undefined) {
        takenSlots.set(Number(slot), id);
      }
    }

    const contestants = entrantIds.map((id, idx) => {
      const raw = arena.contestants[id];
      const view = ArenaManager.maskContestantForViewer(raw, { isGM });
      const isPlayer = ArenaManager.isContestantPlayerControlled(raw);
      const isManualBye = Object.hasOwn(manualByes, id);
      const preferredSlot = isManualBye ? manualByes[id] : null;
      const pairInfo = isGM ? riggingPairByContestant.get(id) : null;
      const opponentName = pairInfo ? (arena.contestants[pairInfo.opponentId]?.name || "") : "";

      const slotOptions = [];
      if (isManualBye && totalSlots >= 1) {
        slotOptions.push({
          value: "",
          label: loc("XJZL.Arena.Draft.AutoSpread"),
          selected: preferredSlot === null || preferredSlot === undefined,
          disabled: false
        });
        for (let s = 1; s <= totalSlots; s++) {
          const halfTag = s <= halfSplit ? loc("XJZL.Arena.Draft.UpperHalf") : loc("XJZL.Arena.Draft.LowerHalf");
          const ownerOfSlot = takenSlots.get(s);
          slotOptions.push({
            value: String(s),
            label: loc("XJZL.Arena.Draft.SlotOption", { slot: s, half: halfTag }),
            selected: Number(preferredSlot) === s,
            disabled: Boolean(ownerOfSlot && ownerOfSlot !== id)
          });
        }
      }

      return {
        ...view,
        index: idx + 1,
        isPlayer,
        isManualBye,
        preferredSlot,
        slotOptions,
        canToggleManualBye: isManualBye || (entrantCount >= 2 && manualByeCount < entrantCount - 2),
        riggingPairLabel: pairInfo ? loc("XJZL.Arena.Rigging.PairBadge", { num: pairInfo.pairNum }) : "",
        riggingPairTip: pairInfo ? loc("XJZL.Arena.Rigging.PairBadgeTip", { opponent: opponentName }) : "",
        isRiggedRandomBye: Boolean(isGM && rigging.randomByeId === id)
      };
    });

    const formulaText = capacity
      ? loc("XJZL.Arena.Draft.CapacityFormula", {
        total: capacity.entrantCount,
        manualBye: capacity.manualByeCount,
        forDraw: capacity.remainingForDraw,
        matches: capacity.matchCount,
        randomBye: capacity.randomByeCount,
        slots: capacity.totalSlots
      })
      : (capacityError || loc("XJZL.Arena.Draft.NeedTwoEntrants"));

    return {
      roundNumber: draft.roundNumber,
      roundLabel: loc("XJZL.Arena.RoundLabel", { num: draft.roundNumber }),
      isRedraw: draft.transitionType === "redraw",
      contestants,
      hasContestants: contestants.length > 0,
      capacity,
      formulaText,
      canStartDrawing: isGM && Boolean(capacity) && !capacityError,
      hasRigging: riggingCount > 0,
      riggingCount,
      canManageRigging: isGM && Boolean(capacity) && !capacityError && capacity.remainingForDraw >= 2,
      drawOptions: {
        avoidPlayerVsPlayer: Boolean(draft.drawOptions?.avoidPlayerVsPlayer),
        allowPlayerBye: draft.drawOptions?.allowPlayerBye !== false
      }
    };
  }

  _prepareDrawingContext(arena, isGM, rawRigging = null) {
    const rounds = arena.rounds || [];
    if (rounds.length === 0) return null;

    let roundIdx = Number.isInteger(this.selectedDrawingRoundIdx) ? this.selectedDrawingRoundIdx : rounds.length - 1;
    if (roundIdx < 0 || roundIdx >= rounds.length) roundIdx = rounds.length - 1;
    if (arena.status === "drawing") roundIdx = rounds.length - 1;
    this.selectedDrawingRoundIdx = roundIdx;

    const round = rounds[roundIdx];
    const isRoundDrawing = round.status === "drawing";
    const roundOptions = rounds.map((r, idx) => ({
      index: idx,
      label: r.label,
      selected: idx === roundIdx
    }));

    const poolIds = round.drawState?.poolIds || [];
    const poolContestants = poolIds.map(id => {
      const raw = arena.contestants[id];
      const view = ArenaManager.maskContestantForViewer(raw, { isGM });
      return {
        ...view,
        isPlayer: ArenaManager.isContestantPlayerControlled(raw)
      };
    });

    const remainingPlayerCount = poolContestants.filter(c => c.isPlayer).length;

    // 玩家可抽角色（仅针对非 GM 玩家主操作区；GM 在中间面板提供一键/代抽控制）
    const ownedPool = (isGM || !isRoundDrawing) ? [] : ArenaManager.getOwnedPoolContestants(arena, game.user);
    if (ownedPool.length > 0) {
      const validSelection = ownedPool.some(c => c.id === this.selectedDrawerId);
      if (!validSelection) {
        this.selectedDrawerId = ownedPool[0].id;
      }
    } else {
      this.selectedDrawerId = null;
    }

    const ownedChoices = ownedPool.map(c => ({
      ...ArenaManager.maskContestantForViewer(c, { isGM }),
      selected: c.id === this.selectedDrawerId
    }));

    // 检查玩家名下角色是否已被他人连带配对
    const pairedPlayerMessages = [];
    if (!isGM && ownedPool.length === 0) {
      for (const node of round.nodes || []) {
        if (node.type === "match" && node.contestantAId && node.contestantBId) {
          const cA = arena.contestants[node.contestantAId];
          const cB = arena.contestants[node.contestantBId];
          const ownsA = cA?.ownerUserIds?.includes(game.user.id);
          const ownsB = cB?.ownerUserIds?.includes(game.user.id);
          if (ownsA) {
            pairedPlayerMessages.push(loc("XJZL.Arena.Drawing.PairedNotice", {
              self: cA.name,
              opponent: ArenaManager.maskContestantForViewer(cB, { isGM }).name
            }));
          }
          if (ownsB) {
            pairedPlayerMessages.push(loc("XJZL.Arena.Drawing.PairedNotice", {
              self: cB.name,
              opponent: ArenaManager.maskContestantForViewer(cA, { isGM }).name
            }));
          }
        } else if (node.type === "bye" && node.contestantId) {
          const c = arena.contestants[node.contestantId];
          if (c?.ownerUserIds?.includes(game.user.id)) {
            pairedPlayerMessages.push(loc("XJZL.Arena.Drawing.ByeNotice", { self: c.name }));
          }
        }
      }
    }

    const revealedSlots = (round.nodes || []).map(node => {
      if (node.type === "bye") {
        const fighter = node.contestantId
          ? ArenaManager.maskContestantForViewer(arena.contestants[node.contestantId], { isGM })
          : null;
        return {
          slotNumber: node.slotIndex + 1,
          isBye: true,
          isFilled: Boolean(fighter),
          isManualBye: node.byeSource === "manual",
          fighter
        };
      }
      const fighterA = node.contestantAId
        ? ArenaManager.maskContestantForViewer(arena.contestants[node.contestantAId], { isGM })
        : null;
      const fighterB = node.contestantBId
        ? ArenaManager.maskContestantForViewer(arena.contestants[node.contestantBId], { isGM })
        : null;
      return {
        slotNumber: node.slotIndex + 1,
        isBye: false,
        isFilled: Boolean(fighterA && fighterB),
        fighterA,
        fighterB
      };
    });

    const drawLog = (round.drawState?.log || []).map((entry, idx) => {
      const seq = idx + 1;
      const drawerName = entry.drawerId ? (arena.contestants[entry.drawerId]?.name || "") : "";
      const opponentName = entry.opponentId ? (arena.contestants[entry.opponentId]?.name || "") : "";
      let text = "";
      if (entry.kind === "pair") {
        text = loc("XJZL.Arena.Drawing.LogPair", {
          seq,
          drawer: drawerName,
          opponent: opponentName,
          slot: (entry.slotIndex ?? 0) + 1
        });
      } else if (entry.kind === "bye") {
        text = loc("XJZL.Arena.Drawing.LogBye", {
          seq,
          drawer: drawerName,
          slot: (entry.slotIndex ?? 0) + 1
        });
      } else {
        text = loc("XJZL.Arena.Drawing.LogBatch", {
          seq,
          count: entry.summaryCount ?? 0
        });
      }
      return {
        eventId: entry.eventId,
        kind: entry.kind,
        text
      };
    });

    const remainingRandomByes = round.drawState?.remainingRandomByes || 0;
    const rigging = (isGM && isRoundDrawing)
      ? normalizeRiggingConfig(rawRigging, poolIds, { allowRandomBye: remainingRandomByes > 0 })
      : { pairs: [], randomByeId: null };
    const riggingCount = rigging.pairs.length + (rigging.randomByeId ? 1 : 0);

    return {
      roundLabel: round.label,
      isRoundDrawing,
      hasMultipleRounds: roundOptions.length > 1,
      roundOptions,
      remainingCount: poolContestants.length,
      remainingRandomByes,
      remainingPlayerCount,
      hasRemainingPlayers: remainingPlayerCount > 0,
      hasRigging: riggingCount > 0,
      riggingCount,
      canManageRigging: isGM && isRoundDrawing && poolIds.length >= 2,
      poolContestants,
      ownedChoices,
      hasZeroOwned: ownedChoices.length === 0,
      hasSingleOwned: ownedChoices.length === 1,
      hasMultipleOwned: ownedChoices.length > 1,
      singleOwned: ownedChoices[0] || null,
      pairedPlayerMessages,
      revealedSlots,
      drawLog,
      hasDrawLog: drawLog.length > 0,
      drawOptions: round.drawOptions || { avoidPlayerVsPlayer: false, allowPlayerBye: true }
    };
  }

  /**
   * 识别当前非 GM 玩家在该擂台中拥有的选手 ID 集合，用于场次高亮与快捷定位。
   * GM 默认拥有全部世界角色，不做全盘高亮以免失去定位意义。
   * @param {object} arena
   * @param {boolean} isGM
   * @returns {Set<string>}
   */
  _getUserOwnedContestantIds(arena, isGM) {
    const owned = new Set();
    if (!arena || isGM || !game.user) return owned;
    for (const c of Object.values(arena.contestants || {})) {
      if (ArenaManager.isContestantOwnedByUser(c, game.user)) {
        owned.add(c.id);
      }
    }
    return owned;
  }

  _prepareBracketContext(arena, isGM) {
    const rawRounds = arena.rounds || [];
    const lastRound = rawRounds[rawRounds.length - 1] || null;
    const ownedIdSet = this._getUserOwnedContestantIds(arena, isGM);
    const hasAnyWinnerInLast = lastRound?.mode === "elimination"
      && (lastRound.nodes || []).some(n => n.type === "match" && Boolean(n.winnerId));

    const canReorder = isGM
      && Boolean(lastRound)
      && lastRound.mode === "elimination"
      && (arena.status === "ongoing" || arena.status === "drawing")
      && !hasAnyWinnerInLast
      && (lastRound.nodes?.length || 0) >= 2;

    if (!canReorder) {
      this.reorderMode = false;
      this.pendingSwap = null;
    }

    const roundStatusMap = {
      drawing: loc("XJZL.Arena.Status.Drawing"),
      ongoing: loc("XJZL.Arena.Status.Ongoing"),
      finished: loc("XJZL.Arena.Bracket.RoundFinished")
    };

    const maskById = id => (id && arena.contestants?.[id]
      ? ArenaManager.maskContestantForViewer(arena.contestants[id], { isGM })
      : null);

    let podium = null;
    if (arena.status === "finished" && arena.podium) {
      podium = {
        champion: maskById(arena.podium.championId),
        runnerUp: maskById(arena.podium.runnerUpId),
        thirdPlaces: (arena.podium.thirdPlaceIds || []).map(maskById).filter(Boolean)
      };
    }

    let advanceCtx = null;
    if (isGM && arena.status === "ongoing" && lastRound && lastRound.status === "finished") {
      if (lastRound.mode === "elimination") {
        const advancers = getRoundAdvancers(lastRound);
        if (advancers.length >= 2) {
          advanceCtx = {
            type: "elimination",
            advancerCount: advancers.length,
            isOddAdvancers: advancers.length % 2 === 1,
            canStartRoundRobin: advancers.length >= 3 && advancers.length <= 6
          };
        }
      } else if (lastRound.mode === "round_robin") {
        const rrInfo = computeRobinStandings(lastRound);
        if (rrInfo.allDecided) {
          advanceCtx = {
            type: "round_robin",
            hasTopTie: rrInfo.hasTopTie,
            tiedTopNames: rrInfo.tiedTopIds.map(id => arena.contestants?.[id]?.name).filter(Boolean).join("、"),
            hasRunnerUpTie: Boolean(rrInfo.hasRunnerUpTie),
            tiedRunnerUpNames: (rrInfo.tiedRunnerUpIds || []).map(id => arena.contestants?.[id]?.name).filter(Boolean).join("、"),
            hasThirdTie: rrInfo.standings.some(s => s.rank === 3 && s.isTied)
          };
        }
      }
    }

    const rounds = rawRounds.map((round, rIdx) => {
      const isLatest = rIdx === rawRounds.length - 1;
      const prevRound = rIdx > 0 ? rawRounds[rIdx - 1] : null;
      const showConnector = rIdx > 0 && round.transitionType === "sequential";
      const showRedrawDivider = rIdx > 0 && round.transitionType === "redraw";
      const showRobinDivider = rIdx > 0 && round.transitionType === "round_robin";
      const isTiebreaker = showRobinDivider && prevRound?.mode === "round_robin";

      let stageTag = "";
      if (round.mode === "round_robin") {
        stageTag = isTiebreaker
          ? loc("XJZL.Arena.Bracket.StageTiebreaker")
          : loc("XJZL.Arena.Bracket.StageRoundRobin");
      } else if (round.nodes?.length === 1 && round.nodes[0]?.type === "match") {
        stageTag = loc("XJZL.Arena.Bracket.StageFinal");
      } else if (round.nodes?.length === 2 && round.roundNumber > 1) {
        stageTag = loc("XJZL.Arena.Bracket.StageSemifinal");
      }

      if (round.mode === "round_robin") {
        const rrInfo = computeRobinStandings(round);
        const robinMatches = (round.robinMatches || []).map((m, mIdx) => {
          const fighterA = maskById(m.contestantAId);
          const fighterB = maskById(m.contestantBId);
          const isSelfA = Boolean(fighterA && ownedIdSet.has(fighterA.id));
          const isSelfB = Boolean(fighterB && ownedIdSet.has(fighterB.id));
          return {
            id: m.id,
            index: mIdx + 1,
            fighterA,
            fighterB,
            isSelfA,
            isSelfB,
            isMyMatch: isSelfA || isSelfB,
            winnerId: m.winnerId,
            isDecided: Boolean(m.winnerId),
            isAWinner: Boolean(m.winnerId && m.winnerId === m.contestantAId),
            isBWinner: Boolean(m.winnerId && m.winnerId === m.contestantBId),
            note: m.note || "",
            canJudge: isGM && isLatest && arena.status === "ongoing" && !m.winnerId,
            canUndo: isGM && isLatest && (arena.status === "ongoing" || arena.status === "finished") && Boolean(m.winnerId)
          };
        });

        const hasManualRanking = round.robinRankingManual === true
          || (round.robinRankingManual === undefined
            && Array.isArray(round.robinRanking)
            && round.robinRanking.length > 0);

        const statsById = new Map(rrInfo.standings.map(s => [s.contestantId, s]));
        const tiedTopSet = new Set(!hasManualRanking && rrInfo.hasTopTie ? rrInfo.tiedTopIds : []);
        const standings = hasManualRanking
          ? round.robinRanking.map((cid, idx) => {
            const base = statsById.get(cid) || { wins: 0, losses: 0, played: 0 };
            return {
              contestantId: cid,
              wins: base.wins,
              losses: base.losses,
              played: base.played,
              rank: idx + 1,
              isTied: false,
              isAdjudicated: true,
              isTopTied: false,
              isSelf: ownedIdSet.has(cid),
              fighter: maskById(cid)
            };
          })
          : rrInfo.standings.map(s => ({
            ...s,
            fighter: maskById(s.contestantId),
            isAdjudicated: false,
            isTopTied: tiedTopSet.has(s.contestantId),
            isSelf: ownedIdSet.has(s.contestantId)
          }));

        return {
          id: round.id,
          roundIndex: rIdx,
          prevRoundIndex: rIdx - 1,
          label: round.label,
          stageTag,
          mode: round.mode,
          status: round.status,
          statusLabel: roundStatusMap[round.status] || round.status,
          isLatest,
          isSequential: false,
          showConnector,
          showRedrawDivider,
          showRobinDivider,
          isTiebreaker,
          hasManualRanking,
          robinMatches,
          standings,
          slots: []
        };
      }

      const slots = (round.nodes || []).map(node => {
        const isSelectedSlot = this.reorderMode && isLatest
          && this.pendingSwap?.type === "slot"
          && this.pendingSwap.slotIndex === node.slotIndex;

        if (node.type === "bye") {
          const fighter = maskById(node.contestantId);
          const isSelf = Boolean(fighter && ownedIdSet.has(fighter.id));
          return {
            id: node.id,
            slotIndex: node.slotIndex,
            slotNumber: node.slotIndex + 1,
            isBye: true,
            isFilled: Boolean(fighter),
            isManualBye: node.byeSource === "manual",
            fighter,
            isSelf,
            isMyMatch: isSelf,
            isDecided: Boolean(fighter),
            canSelectSlot: this.reorderMode && isLatest,
            isSelectedSlot
          };
        }

        const fighterA = maskById(node.contestantAId);
        const fighterB = maskById(node.contestantBId);
        const isFilled = Boolean(fighterA && fighterB);
        const isSelfA = Boolean(fighterA && ownedIdSet.has(fighterA.id));
        const isSelfB = Boolean(fighterB && ownedIdSet.has(fighterB.id));

        return {
          id: node.id,
          slotIndex: node.slotIndex,
          slotNumber: node.slotIndex + 1,
          isBye: false,
          isFilled,
          fighterA,
          fighterB,
          isSelfA,
          isSelfB,
          isMyMatch: isSelfA || isSelfB,
          winnerId: node.winnerId,
          isDecided: Boolean(node.winnerId),
          isAWinner: Boolean(node.winnerId && node.winnerId === node.contestantAId),
          isBWinner: Boolean(node.winnerId && node.winnerId === node.contestantBId),
          note: node.note || "",
          canJudge: isGM && isLatest && arena.status === "ongoing" && round.status === "ongoing" && isFilled && !node.winnerId && !this.reorderMode,
          canUndo: isGM && isLatest && (arena.status === "ongoing" || arena.status === "finished") && Boolean(node.winnerId) && !this.reorderMode,
          canSelectSlot: this.reorderMode && isLatest,
          isSelectedSlot,
          canSwapFighter: isGM && this.reorderMode && isLatest && isFilled,
          isSelectedA: this.reorderMode && isLatest && this.pendingSwap?.type === "fighter" && this.pendingSwap.matchId === node.id && this.pendingSwap.side === "A",
          isSelectedB: this.reorderMode && isLatest && this.pendingSwap?.type === "fighter" && this.pendingSwap.matchId === node.id && this.pendingSwap.side === "B"
        };
      });

      return {
        id: round.id,
        roundIndex: rIdx,
        prevRoundIndex: rIdx - 1,
        label: round.label,
        stageTag,
        mode: round.mode,
        status: round.status,
        statusLabel: roundStatusMap[round.status] || round.status,
        isLatest,
        isSequential: round.transitionType === "sequential",
        showConnector,
        showRedrawDivider,
        showRobinDivider,
        isTiebreaker: false,
        slots,
        robinMatches: [],
        standings: []
      };
    });

    let reorderHint = loc("XJZL.Arena.Bracket.ReorderIdleHint");
    if (this.pendingSwap?.type === "slot") {
      reorderHint = loc("XJZL.Arena.Bracket.ReorderSlotSelectedHint", { slot: this.pendingSwap.slotIndex + 1 });
    } else if (this.pendingSwap?.type === "fighter") {
      reorderHint = loc("XJZL.Arena.Bracket.ReorderFighterSelectedHint");
    }

    const hasMyMatches = rounds.some(
      r => r.slots?.some(s => s.isMyMatch) || r.robinMatches?.some(m => m.isMyMatch)
    );

    return {
      podium,
      canReorder,
      reorderMode: this.reorderMode,
      reorderHint,
      advanceCtx,
      hasMyMatches,
      bracketZoom: this.bracketZoom,
      zoomPercent: Math.round((this.bracketZoom || 1) * 100),
      showToolbar: Boolean(hasMyMatches || canReorder || advanceCtx),
      rounds
    };
  }

  _onRender(_context, _options) {
    const root = this.element;
    if (!root) return;

    // 1. 拖放区仅在 GM 筹备界面激活
    const dropzone = root.querySelector(".xjzl-arena-dropzone");
    if (dropzone && game.user?.isGM && this.viewMode === "draft") {
      dropzone.addEventListener("dragover", (event) => {
        event.preventDefault();
        dropzone.classList.add("is-dragover");
      });
      dropzone.addEventListener("dragleave", () => {
        dropzone.classList.remove("is-dragover");
      });
      dropzone.addEventListener("drop", async (event) => {
        event.preventDefault();
        dropzone.classList.remove("is-dragover");
        await this._handleDropActor(event);
      });
    }

    // 2. 筹备期手动轮空与席位下拉变更
    root.querySelectorAll('[data-field="manualBye"]').forEach(input => {
      input.addEventListener("change", async (event) => {
        const contestantId = event.currentTarget.dataset.contestantId;
        const enabled = event.currentTarget.checked;
        await this._runAction("setManualBye", {
          arenaId: this.selectedArenaId,
          contestantId,
          enabled,
          preferredSlot: null
        });
      });
    });

    root.querySelectorAll('[data-field="preferredSlot"]').forEach(select => {
      select.addEventListener("change", async (event) => {
        const contestantId = event.currentTarget.dataset.contestantId;
        const val = event.currentTarget.value;
        await this._runAction("setManualBye", {
          arenaId: this.selectedArenaId,
          contestantId,
          enabled: true,
          preferredSlot: val === "" ? null : Number(val)
        });
      });
    });

    // 3. 筹备期抽签开关
    root.querySelectorAll('[data-field="avoidPlayerVsPlayer"], [data-field="allowPlayerBye"]').forEach(input => {
      input.addEventListener("change", async (event) => {
        const field = event.currentTarget.dataset.field;
        await this._runAction("updateDraftDrawOptions", {
          arenaId: this.selectedArenaId,
          drawOptions: { [field]: event.currentTarget.checked }
        });
      });
    });

    // 4. 签台多角色选择器与抽签轮次切换
    const drawerSelect = root.querySelector('select[name="drawerId"]');
    if (drawerSelect) {
      drawerSelect.addEventListener("change", (event) => {
        this.selectedDrawerId = event.currentTarget.value;
      });
    }

    const roundLogSelect = root.querySelector('select[name="drawingRoundIndex"]');
    if (roundLogSelect) {
      roundLogSelect.addEventListener("change", async (event) => {
        this.selectedDrawingRoundIdx = Number(event.currentTarget.value);
        await this.render({ force: false });
      });
    }

    // 5. 对阵表空间画布（滚轮缩放、左键平移、首次/新轮相机锚底、连线绘制）
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this._panCleanup?.();
    this._panCleanup = null;

    if (this.viewMode === "bracket") {
      const viewport = root.querySelector(".arena-bracket-viewport");
      const tree = root.querySelector(".arena-bracket-tree");
      const arena = ArenaManager.getArena(this.selectedArenaId);
      if (viewport) {
        this._bindBracketSpaceControls(viewport);
      }
      if (tree && arena) {
        const cameraKey = `${this.selectedArenaId}:${arena.rounds?.length || 0}:${arena.status === "finished" ? "fin" : "act"}`;
        const needsInitialFrame = this._bracketCameraKey !== cameraKey;
        this._applyBracketTransform();
        requestAnimationFrame(() => {
          if (needsInitialFrame) {
            this._bracketCameraKey = cameraKey;
            this._frameInitialCamera({ fitAll: false, smooth: false });
          } else {
            this._applyBracketTransform();
          }
          this._drawBracketConnectors();
        });
        if (typeof ResizeObserver === "function") {
          this._resizeObserver = new ResizeObserver(() => {
            this._applyBracketTransform();
            this._drawBracketConnectors();
          });
          this._resizeObserver.observe(tree);
        }
      }
    }
  }

  /**
   * 绑定对阵表二维空间控制：滚轮以光标为锚点平滑缩放，左键拖拽任意位置自由平移画布。
   * @param {HTMLElement} viewport
   */
  _bindBracketSpaceControls(viewport) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startPanX = 0;
    let startPanY = 0;
    let suppressClickUntil = 0;

    const onMouseDown = (event) => {
      if (event.button !== 0) return;
      if (event.target.closest("button, input, select, textarea, a, label, .arena-canvas-hud")) return;
      dragging = true;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      startPanX = this.bracketPan.x;
      startPanY = this.bracketPan.y;
    };

    const onMouseMove = (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 5) {
        moved = true;
        viewport.classList.add("is-panning");
      }
      if (moved) {
        event.preventDefault();
        this.bracketPan.x = startPanX + dx;
        this.bracketPan.y = startPanY + dy;
        this._applyBracketTransform();
      }
    };

    const onMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      viewport.classList.remove("is-panning");
      if (moved) {
        suppressClickUntil = Date.now() + 100;
      }
    };

    const onClickCapture = (event) => {
      if (Date.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    const onWheel = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const prevZoom = this.bracketZoom || 1;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextZoom = Math.min(1.8, Math.max(0.35, Number((prevZoom * factor).toFixed(4))));
      if (nextZoom === prevZoom) return;

      const vpRect = viewport.getBoundingClientRect();
      const mx = event.clientX - vpRect.left;
      const my = event.clientY - vpRect.top;
      const wx = (mx - this.bracketPan.x) / prevZoom;
      const wy = (my - this.bracketPan.y) / prevZoom;

      this.bracketZoom = nextZoom;
      this.bracketPan.x = mx - wx * nextZoom;
      this.bracketPan.y = my - wy * nextZoom;
      this._applyBracketTransform();
    };

    viewport.addEventListener("mousedown", onMouseDown);
    viewport.addEventListener("click", onClickCapture, true);
    viewport.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);

    this._panCleanup = () => {
      viewport.classList.remove("is-panning");
      viewport.removeEventListener("mousedown", onMouseDown);
      viewport.removeEventListener("click", onClickCapture, true);
      viewport.removeEventListener("wheel", onWheel);
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    };
  }

  /**
   * 仅更新变换矩阵与缩放读数，避免平移和滚轮缩放期间触发布局重排。
   */
  _applyBracketTransform() {
    const root = this.element;
    const canvas = root?.querySelector(".arena-bracket-canvas");
    if (!canvas) return;
    canvas.style.transform = `translate3d(${this.bracketPan.x.toFixed(1)}px, ${this.bracketPan.y.toFixed(1)}px, 0) scale(${this.bracketZoom})`;
    const readout = root.querySelector(".arena-zoom-readout");
    if (readout) {
      readout.textContent = `${Math.round((this.bracketZoom || 1) * 100)}%`;
    }
  }

  /**
   * 计算画布内任意节点相对于 .arena-bracket-canvas 左上角的未缩放局部布局坐标。
   * 优先沿 offsetParent 累加 offsetLeft/offsetTop，不依赖当前 CSS transform 或过渡动画中途插值；
   * 仅当节点不在 offsetParent 链上时才回退至实际已渲染矩形换算。
   */
  _getElementLayoutBoundsInCanvas(canvas, el) {
    if (!canvas || !el) return { left: 0, top: 0, width: 0, height: 0 };
    let left = 0;
    let top = 0;
    let cur = el;
    let guard = 0;
    while (cur && cur !== canvas && guard < 32) {
      left += (cur.offsetLeft || 0) + (cur !== el ? (cur.clientLeft || 0) : 0);
      top += (cur.offsetTop || 0) + (cur !== el ? (cur.clientTop || 0) : 0);
      cur = cur.offsetParent;
      guard += 1;
    }
    if (cur === canvas) {
      return {
        left,
        top,
        width: el.offsetWidth || 0,
        height: el.offsetHeight || 0
      };
    }

    // 兜底：当 offsetParent 链在测试环境或隐藏态断裂时，使用真实渲染矩形及当前 canvas 实际缩放换算
    const canvasRect = canvas.getBoundingClientRect?.() || { left: 0, top: 0, width: 0 };
    const elRect = el.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const renderedScale = canvas.offsetWidth > 0 && canvasRect.width > 0
      ? canvasRect.width / canvas.offsetWidth
      : (this.bracketZoom || 1);
    return {
      left: (elRect.left - canvasRect.left) / renderedScale,
      top: (elRect.top - canvasRect.top) / renderedScale,
      width: elRect.width / renderedScale,
      height: elRect.height / renderedScale
    };
  }

  /**
   * 自动计算初始视角或适屏视角：默认将当前最新轮次置于画布中央，清晰呈现上下晋级脉络。
   */
  _frameInitialCamera({ fitAll = false, smooth = false } = {}) {
    const root = this.element;
    const viewport = root?.querySelector(".arena-bracket-viewport");
    const canvas = root?.querySelector(".arena-bracket-canvas");
    const tree = root?.querySelector(".arena-bracket-tree");
    if (!viewport || !canvas || !tree) return;

    const vpW = viewport.clientWidth;
    const vpH = viewport.clientHeight;
    const treeW = tree.offsetWidth;
    const treeH = tree.offsetHeight;
    if (vpW <= 0 || vpH <= 0 || treeW <= 0 || treeH <= 0) return;

    let zoom;
    let panX;
    let panY;

    if (fitAll) {
      const fitW = (vpW - 72) / treeW;
      const fitH = (vpH - 56) / treeH;
      zoom = Math.min(1.05, Math.max(0.35, Math.min(fitW, fitH)));
      panX = (vpW - treeW * zoom) * 0.5;
      panY = Math.max(20, (vpH - treeH * zoom) * 0.5);
    } else {
      const rounds = Array.from(tree.querySelectorAll(".arena-round-row"));
      const currentRoundEl = rounds[rounds.length - 1] || null;
      const podiumEl = tree.querySelector(".arena-podium-banner");
      const focusEl = podiumEl || currentRoundEl || tree;

      const focusW = Math.max(currentRoundEl?.offsetWidth || treeW, 560);
      const fitFocusW = (vpW - 88) / focusW;
      zoom = Math.min(1, Math.max(0.62, fitFocusW));

      const focusBounds = this._getElementLayoutBoundsInCanvas(canvas, focusEl);
      const worldCenterX = focusBounds.left + focusBounds.width * 0.5;
      const worldCenterY = focusBounds.top + focusBounds.height * 0.5;

      // 当前轮放置在画布中央偏微下（预留上方问鼎徽记视野）
      const targetScreenY = rounds.length <= 1 ? vpH * 0.54 : vpH * 0.48;
      panX = vpW * 0.5 - worldCenterX * zoom;
      panY = targetScreenY - worldCenterY * zoom;
    }

    if (smooth) {
      canvas.classList.add("is-smooth-camera");
      setTimeout(() => canvas.classList.remove("is-smooth-camera"), 280);
    }
    this.bracketZoom = Number(zoom.toFixed(4));
    this.bracketPan = { x: panX, y: panY };
    this._applyBracketTransform();
  }

  _zoomBracketAroundCenter(nextZoom, smooth = true) {
    const root = this.element;
    const viewport = root?.querySelector(".arena-bracket-viewport");
    const canvas = root?.querySelector(".arena-bracket-canvas");
    if (!viewport || !canvas) return;

    const clamped = Math.min(1.8, Math.max(0.35, Number(nextZoom.toFixed(4))));
    const prevZoom = this.bracketZoom || 1;
    const cx = viewport.clientWidth * 0.5;
    const cy = viewport.clientHeight * 0.5;
    const wx = (cx - this.bracketPan.x) / prevZoom;
    const wy = (cy - this.bracketPan.y) / prevZoom;

    if (smooth) {
      canvas.classList.add("is-smooth-camera");
      setTimeout(() => canvas.classList.remove("is-smooth-camera"), 240);
    }
    this.bracketZoom = clamped;
    this.bracketPan = {
      x: cx - wx * clamped,
      y: cy - wy * clamped
    };
    this._applyBracketTransform();
  }

  /**
   * 依据 DOM 实际布局坐标动态绘制相邻按序晋级轮次之间的垂直（自下而上）SVG 折线连接（适配画布缩放）。
   */
  _drawBracketConnectors() {
    const root = this.element;
    if (!root || this.viewMode !== "bracket" || !this.selectedArenaId) return;
    const arena = ArenaManager.getArena(this.selectedArenaId);
    if (!arena?.rounds?.length) return;

    const canvas = root.querySelector(".arena-bracket-canvas");
    const svgNS = "http://www.w3.org/2000/svg";
    root.querySelectorAll(".arena-connector-band[data-from-round][data-to-round]").forEach(band => {
      const svg = band.querySelector(".arena-connector-svg");
      if (!svg) return;
      const fromIdx = Number(band.dataset.fromRound);
      const toIdx = Number(band.dataset.toRound);
      const fromRound = arena.rounds[fromIdx];
      const toRound = arena.rounds[toIdx];
      if (!fromRound || !toRound) return;

      const bandBounds = this._getElementLayoutBoundsInCanvas(canvas, band);
      const w = bandBounds.width;
      const h = bandBounds.height;
      if (w <= 0 || h <= 0) return;

      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      svg.replaceChildren();

      const pendingNodes = [];
      const decidedNodes = [];

      const queuePath = (x1, x2, decided) => {
        const cpY1 = h * 0.52;
        const cpY2 = h * 0.48;
        const d = `M ${x1.toFixed(1)} ${h.toFixed(1)} C ${x1.toFixed(1)} ${cpY1.toFixed(1)}, ${x2.toFixed(1)} ${cpY2.toFixed(1)}, ${x2.toFixed(1)} 0`;

        const bucket = decided ? decidedNodes : pendingNodes;
        if (decided) {
          const glow = document.createElementNS(svgNS, "path");
          glow.setAttribute("d", d);
          glow.setAttribute("class", "arena-connector-glow");
          bucket.push(glow);
        }

        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("d", d);
        path.setAttribute("class", `arena-connector-path ${decided ? "is-decided" : "is-pending"}`);
        bucket.push(path);

        const dotStart = document.createElementNS(svgNS, "circle");
        dotStart.setAttribute("cx", x1.toFixed(1));
        dotStart.setAttribute("cy", (h - 2.5).toFixed(1));
        dotStart.setAttribute("r", decided ? "3.2" : "2.4");
        dotStart.setAttribute("class", `arena-connector-dot ${decided ? "is-decided" : "is-pending"}`);

        const dotEnd = document.createElementNS(svgNS, "circle");
        dotEnd.setAttribute("cx", x2.toFixed(1));
        dotEnd.setAttribute("cy", "2.5");
        dotEnd.setAttribute("r", decided ? "3.2" : "2.4");
        dotEnd.setAttribute("class", `arena-connector-dot ${decided ? "is-decided" : "is-pending"}`);

        bucket.push(dotStart, dotEnd);
      };

      const isSourceDecided = (srcIdx) => {
        const srcNode = fromRound.nodes?.[srcIdx];
        if (!srcNode) return false;
        return srcNode.type === "bye" ? Boolean(srcNode.contestantId) : Boolean(srcNode.winnerId);
      };

      const centerXRelative = (el, ratio = 0.5) => {
        const bounds = this._getElementLayoutBoundsInCanvas(canvas, el);
        return (bounds.left + bounds.width * ratio) - bandBounds.left;
      };

      for (const node of toRound.nodes || []) {
        const dstEl = root.querySelector(
          `.arena-bracket-slot[data-round-index="${toIdx}"][data-slot-index="${node.slotIndex}"]`
        );
        if (!dstEl) continue;

        if (node.type === "bye" && Number.isInteger(node.sourceNodeIndex)) {
          const srcEl = root.querySelector(
            `.arena-bracket-slot[data-round-index="${fromIdx}"][data-slot-index="${node.sourceNodeIndex}"]`
          );
          if (srcEl) {
            queuePath(
              centerXRelative(srcEl, 0.5),
              centerXRelative(dstEl, 0.5),
              isSourceDecided(node.sourceNodeIndex)
            );
          }
        } else if (node.type === "match" && Array.isArray(node.sourceNodeIndices)) {
          const [srcAIdx, srcBIdx] = node.sourceNodeIndices;

          if (Number.isInteger(srcAIdx)) {
            const srcAEl = root.querySelector(
              `.arena-bracket-slot[data-round-index="${fromIdx}"][data-slot-index="${srcAIdx}"]`
            );
            if (srcAEl) {
              queuePath(
                centerXRelative(srcAEl, 0.5),
                centerXRelative(dstEl, 0.36),
                isSourceDecided(srcAIdx)
              );
            }
          }
          if (Number.isInteger(srcBIdx)) {
            const srcBEl = root.querySelector(
              `.arena-bracket-slot[data-round-index="${fromIdx}"][data-slot-index="${srcBIdx}"]`
            );
            if (srcBEl) {
              queuePath(
                centerXRelative(srcBEl, 0.5),
                centerXRelative(dstEl, 0.64),
                isSourceDecided(srcBIdx)
              );
            }
          }
        }
      }

      // 先绘待决细虚线，再绘已决鎏金贝塞尔丝线与锚点
      for (const node of pendingNodes) svg.append(node);
      for (const node of decidedNodes) svg.append(node);
    });
  }

  async _handleDropActor(event) {
    if (!this.selectedArenaId) return;
    let data = null;
    try {
      const TextEditorImpl = foundry.applications?.ux?.TextEditor?.implementation
        || foundry.applications?.ux?.TextEditor;
      if (typeof TextEditorImpl?.getDragEventData === "function") {
        data = TextEditorImpl.getDragEventData(event);
      }
    } catch (_err) {
      data = null;
    }
    if (!data || typeof data !== "object") {
      try {
        data = JSON.parse(event.dataTransfer?.getData("text/plain") || "{}");
      } catch (_err) {
        return;
      }
    }

    if (data?.type !== "Actor" || !data?.uuid) {
      ui.notifications.warn(loc("XJZL.Arena.Errors.DropActorOnly"));
      return;
    }

    await this._runAction("addContestant", {
      arenaId: this.selectedArenaId,
      actorUuid: data.uuid
    });
  }

  async _runAction(action, payload) {
    if (this.busy) return null;
    this.busy = true;
    try {
      const result = await ArenaManager.dispatch(action, payload);
      return result;
    } catch (err) {
      const msg = err?.message || loc("XJZL.Arena.Errors.ActionFailed");
      if (err?.isBusinessError || err?.name === "ArenaBusinessError" || err?.name === "ArenaEngineError") {
        ui.notifications.warn(msg);
      } else {
        ui.notifications.error(msg);
      }
      return null;
    } finally {
      this.busy = false;
      if (this.rendered) {
        await this.render({ force: false });
      }
    }
  }

  async _onGoLobby() {
    this.selectedArenaId = null;
    this.viewMode = "lobby";
    this.selectedDrawerId = null;
    this.selectedDrawingRoundIdx = null;
    this.reorderMode = false;
    this.pendingSwap = null;
    this._bracketCameraKey = null;
    this._lastKnownStatus = null;
    await this.render({ force: false });
  }

  async _onSwitchView(_event, target) {
    const view = target.dataset.view;
    if (!view || !this.selectedArenaId) return;
    if (view === "draft" && !game.user?.isGM) return;
    this.viewMode = view;
    if (view !== "bracket") {
      this.reorderMode = false;
      this.pendingSwap = null;
    }
    await this.render({ force: false });
  }

  async _onCreateArena() {
    if (!game.user?.isGM) return;
    const content = `
      <div class="xjzl-arena-dialog-form">
        <div class="form-group">
          <label>${escapeHtml(loc("XJZL.Arena.Lobby.NameLabel"))}</label>
          <input type="text" name="arenaName" value="${escapeHtml(loc("XJZL.Arena.DefaultName"))}" maxlength="60" autofocus>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" name="broadcastDraw" checked>
            <span>${escapeHtml(loc("XJZL.Arena.Settings.BroadcastDraw"))}</span>
          </label>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" name="broadcastMatchResult" checked>
            <span>${escapeHtml(loc("XJZL.Arena.Settings.BroadcastMatchResult"))}</span>
          </label>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" name="playAnimations" checked>
            <span>${escapeHtml(loc("XJZL.Arena.Settings.PlayAnimations"))}</span>
          </label>
        </div>
      </div>
    `;

    const result = await DialogV2.wait({
      classes: ["xjzl-arena-dialog"],
      window: { title: loc("XJZL.Arena.Lobby.CreateTitle"), icon: "fas fa-plus" },
      content,
      buttons: [
        {
          action: "confirm",
          label: loc("XJZL.Arena.Lobby.CreateConfirm"),
          icon: "fas fa-check",
          default: true,
          callback: (_ev, _btn, dialog) => {
            const el = dialog.element;
            return {
              name: el.querySelector('[name="arenaName"]')?.value?.trim() || loc("XJZL.Arena.DefaultName"),
              settings: {
                broadcastDraw: Boolean(el.querySelector('[name="broadcastDraw"]')?.checked),
                broadcastMatchResult: Boolean(el.querySelector('[name="broadcastMatchResult"]')?.checked),
                playAnimations: Boolean(el.querySelector('[name="playAnimations"]')?.checked)
              }
            };
          }
        },
        {
          action: "cancel",
          label: loc("Cancel"),
          icon: "fas fa-xmark"
        }
      ],
      rejectClose: false
    });

    if (!result || typeof result !== "object") return;
    const created = await this._runAction("createArena", result);
    if (created?.arenaId) {
      this.selectedArenaId = created.arenaId;
      this.viewMode = "draft";
      this._lastKnownStatus = "draft";
      await this.render({ force: false });
    }
  }

  async _onEnterArena(_event, target) {
    const arenaId = target.dataset.arenaId;
    const arena = ArenaManager.getArena(arenaId);
    if (!arena) return;
    const isGM = Boolean(game.user?.isGM);
    const hasRounds = (arena.rounds?.length || 0) > 0;

    if (!isGM && arena.status === "draft" && !hasRounds) {
      ui.notifications.info(loc("XJZL.Arena.Lobby.PlayerDraftLockedHint"));
      return;
    }

    this.selectedArenaId = arenaId;
    this.reorderMode = false;
    this.pendingSwap = null;
    this._bracketCameraKey = null;
    this._lastKnownStatus = arena.status;
    if (arena.status === "draft") {
      this.viewMode = isGM ? "draft" : "bracket";
    } else if (arena.status === "drawing") {
      this.viewMode = "drawing";
    } else {
      this.viewMode = "bracket";
    }
    await this.render({ force: false });
  }

  async _onDeleteArena(_event, target) {
    if (!game.user?.isGM) return;
    const arenaId = target.dataset.arenaId;
    const arena = ArenaManager.getArena(arenaId);
    if (!arena) return;

    const confirmed = await DialogV2.confirm({
      window: { title: loc("XJZL.Arena.Lobby.DeleteTitle"), icon: "fas fa-trash" },
      content: `<p>${escapeHtml(loc("XJZL.Arena.Lobby.DeleteConfirm", { name: arena.name }))}</p>`,
      rejectClose: false,
      modal: true
    });
    if (!confirmed) return;

    const res = await this._runAction("deleteArena", { arenaId });
    if (res && this.selectedArenaId === arenaId) {
      this.selectedArenaId = null;
      this.viewMode = "lobby";
      await this.render({ force: false });
    }
  }

  async _onEditArenaSettings() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const arena = ArenaManager.getArena(this.selectedArenaId);
    if (!arena) return;

    const content = `
      <div class="xjzl-arena-dialog-form">
        <div class="form-group">
          <label>${escapeHtml(loc("XJZL.Arena.Lobby.NameLabel"))}</label>
          <input type="text" name="arenaName" value="${escapeHtml(arena.name)}" maxlength="60">
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" name="broadcastDraw" ${arena.settings?.broadcastDraw !== false ? "checked" : ""}>
            <span>${escapeHtml(loc("XJZL.Arena.Settings.BroadcastDraw"))}</span>
          </label>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" name="broadcastMatchResult" ${arena.settings?.broadcastMatchResult !== false ? "checked" : ""}>
            <span>${escapeHtml(loc("XJZL.Arena.Settings.BroadcastMatchResult"))}</span>
          </label>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" name="playAnimations" ${arena.settings?.playAnimations !== false ? "checked" : ""}>
            <span>${escapeHtml(loc("XJZL.Arena.Settings.PlayAnimations"))}</span>
          </label>
        </div>
      </div>
    `;

    const result = await DialogV2.wait({
      classes: ["xjzl-arena-dialog"],
      window: { title: loc("XJZL.Arena.Settings.Title"), icon: "fas fa-gear" },
      content,
      buttons: [
        {
          action: "save",
          label: loc("Save"),
          icon: "fas fa-save",
          default: true,
          callback: (_ev, _btn, dialog) => {
            const el = dialog.element;
            return {
              arenaId: arena.id,
              name: el.querySelector('[name="arenaName"]')?.value?.trim() || arena.name,
              settings: {
                broadcastDraw: Boolean(el.querySelector('[name="broadcastDraw"]')?.checked),
                broadcastMatchResult: Boolean(el.querySelector('[name="broadcastMatchResult"]')?.checked),
                playAnimations: Boolean(el.querySelector('[name="playAnimations"]')?.checked)
              }
            };
          }
        },
        {
          action: "cancel",
          label: loc("Cancel"),
          icon: "fas fa-xmark"
        }
      ],
      rejectClose: false
    });

    if (result && typeof result === "object") {
      await this._runAction("updateArenaSettings", result);
    }
  }

  async _onRemoveContestant(_event, target) {
    const contestantId = target.dataset.contestantId;
    if (!contestantId || !this.selectedArenaId) return;
    await this._runAction("removeContestant", {
      arenaId: this.selectedArenaId,
      contestantId
    });
  }

  async _onToggleHideDetails(_event, target) {
    const contestantId = target.dataset.contestantId;
    if (!contestantId || !this.selectedArenaId) return;
    await this._runAction("toggleContestantHideDetails", {
      arenaId: this.selectedArenaId,
      contestantId
    });
  }

  async _onStartDrawing() {
    if (!this.selectedArenaId) return;
    const res = await this._runAction("startDrawing", { arenaId: this.selectedArenaId });
    if (res) {
      this.viewMode = "drawing";
      this._lastKnownStatus = "drawing";
      await this.render({ force: false });
    }
  }

  /**
   * 打开仅 GM 可见的「暗中定签」管理弹窗，支持筹备期与抽签进行中两步点选成对及暗定随机轮空。
   */
  async _onManageRigging() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const arenaId = this.selectedArenaId;
    const arena = ArenaManager.getArena(arenaId);
    if (!arena) return;

    let scope = "draft";
    let roundId = null;
    let poolIds = [];
    let remainingRandomByes = 0;
    let drawOptions = {};

    if (arena.status === "draft" && arena.draft) {
      scope = "draft";
      const manualByes = arena.draft.manualByes || {};
      poolIds = (arena.draft.entrantIds || []).filter(id => !Object.hasOwn(manualByes, id));
      if (arena.draft.entrantIds.length >= 2) {
        try {
          remainingRandomByes = computeRoundCapacity(
            arena.draft.entrantIds.length,
            Object.keys(manualByes).length
          ).randomByeCount;
        } catch (_err) {
          remainingRandomByes = poolIds.length % 2;
        }
      }
      drawOptions = arena.draft.drawOptions || {};
    } else if (arena.status === "drawing" && arena.rounds?.length > 0) {
      const currentRound = arena.rounds[arena.rounds.length - 1];
      if (!currentRound || currentRound.status !== "drawing") return;
      scope = "drawing";
      roundId = currentRound.id;
      poolIds = [...(currentRound.drawState?.poolIds || [])];
      remainingRandomByes = currentRound.drawState?.remainingRandomByes || 0;
      drawOptions = currentRound.drawOptions || {};
    } else {
      return;
    }

    if (poolIds.length < 2) return;

    const currentRigging = scope === "draft" ? arena.draft?.rigging : arena.rounds[arena.rounds.length - 1]?.drawState?.rigging;
    const initial = normalizeRiggingConfig(currentRigging, poolIds, {
      allowRandomBye: remainingRandomByes > 0
    });

    const isPlayerFn = (c) => ArenaManager.isContestantPlayerControlled(c);
    const contestantMeta = new Map();
    for (const id of poolIds) {
      const raw = arena.contestants?.[id];
      if (!raw) continue;
      contestantMeta.set(id, {
        id,
        name: raw.name || id,
        img: raw.img || "",
        sect: raw.sect || "",
        isPlayer: isPlayerFn(raw)
      });
    }

    let localPairs = initial.pairs.map(([a, b]) => [a, b]);
    let localRandomByeId = initial.randomByeId;
    let selectedId = null;
    let searchQuery = "";

    const renderBody = (container) => {
      if (!container) return;
      const lockedSet = new Set();
      for (const [a, b] of localPairs) {
        lockedSet.add(a);
        lockedSet.add(b);
      }
      if (localRandomByeId) lockedSet.add(localRandomByeId);

      if (selectedId && lockedSet.has(selectedId)) {
        selectedId = null;
      }

      const keyword = searchQuery.trim().toLowerCase();
      const freeList = poolIds
        .filter(id => !lockedSet.has(id))
        .map(id => contestantMeta.get(id))
        .filter(c => c && (!keyword || c.name.toLowerCase().includes(keyword)));

      const poolHtml = freeList.length > 0
        ? freeList.map(c => {
          const isSelected = c.id === selectedId;
          return `
            <button type="button" class="rigging-fighter-pill ${isSelected ? "is-selected" : ""}" data-rigging-pick="${escapeHtml(c.id)}">
              <img src="${escapeHtml(c.img)}" alt="${escapeHtml(c.name)}">
              <span class="rigging-pill-text">
                <strong>${escapeHtml(c.name)}</strong>
                ${c.isPlayer ? `<small class="rigging-player-tag">${escapeHtml(loc("XJZL.Arena.PlayerBadge"))}</small>` : ""}
              </span>
            </button>
          `;
        }).join("")
        : `<p class="rigging-empty-hint">${escapeHtml(loc("XJZL.Arena.Rigging.PoolEmpty"))}</p>`;

      const selectedMeta = selectedId ? contestantMeta.get(selectedId) : null;
      const pickHint = selectedMeta
        ? loc("XJZL.Arena.Rigging.SelectSecondHint", { name: selectedMeta.name })
        : loc("XJZL.Arena.Rigging.SelectFirstHint");

      const canAssignRandomBye = Boolean(selectedMeta && remainingRandomByes > 0 && !localRandomByeId);
      const randomByeActionHtml = canAssignRandomBye
        ? `
          <button type="button" class="rigging-bye-assign-btn" data-rigging-assign-bye="${escapeHtml(selectedMeta.id)}">
            <i class="fas fa-feather"></i> ${escapeHtml(loc("XJZL.Arena.Rigging.SetRandomByeBtn", { name: selectedMeta.name }))}
          </button>
        `
        : "";

      const pairRowsHtml = localPairs.map(([idA, idB], idx) => {
        const a = contestantMeta.get(idA) || { name: idA, img: "" };
        const b = contestantMeta.get(idB) || { name: idB, img: "" };
        return `
          <div class="rigging-list-row">
            <span class="rigging-row-index">#${idx + 1}</span>
            <span class="rigging-row-fighter">
              <img src="${escapeHtml(a.img)}" alt="${escapeHtml(a.name)}">
              <b>${escapeHtml(a.name)}</b>
            </span>
            <span class="rigging-row-vs">VS</span>
            <span class="rigging-row-fighter">
              <img src="${escapeHtml(b.img)}" alt="${escapeHtml(b.name)}">
              <b>${escapeHtml(b.name)}</b>
            </span>
            <button type="button" class="rigging-remove-btn" data-rigging-remove-pair="${idx}" title="${escapeHtml(loc("XJZL.Arena.Rigging.RemoveItem"))}">
              <i class="fas fa-xmark"></i>
            </button>
          </div>
        `;
      }).join("");

      const byeRowHtml = localRandomByeId
        ? (() => {
          const c = contestantMeta.get(localRandomByeId) || { name: localRandomByeId, img: "" };
          return `
            <div class="rigging-list-row is-bye">
              <span class="rigging-row-index"><i class="fas fa-feather"></i></span>
              <span class="rigging-row-fighter">
                <img src="${escapeHtml(c.img)}" alt="${escapeHtml(c.name)}">
                <b>${escapeHtml(c.name)}</b>
              </span>
              <span class="rigging-row-bye-label">${escapeHtml(loc("XJZL.Arena.Rigging.RandomByeItemLabel"))}</span>
              <button type="button" class="rigging-remove-btn" data-rigging-remove-bye="1" title="${escapeHtml(loc("XJZL.Arena.Rigging.RemoveItem"))}">
                <i class="fas fa-xmark"></i>
              </button>
            </div>
          `;
        })()
        : "";

      const hasItems = localPairs.length > 0 || Boolean(localRandomByeId);
      const listHtml = hasItems
        ? `${pairRowsHtml}${byeRowHtml}`
        : `<p class="rigging-empty-hint">${escapeHtml(loc("XJZL.Arena.Rigging.ListEmpty"))}</p>`;

      let warningsHtml = "";
      try {
        const check = validateRiggingConfig(
          { pairs: localPairs, randomByeId: localRandomByeId },
          poolIds,
          arena.contestants,
          drawOptions,
          remainingRandomByes,
          isPlayerFn
        );
        if (check.warnings.length > 0) {
          const warningItems = check.warnings.map(w => {
            let text = w.message;
            if (w.code === "override_avoid_pvp" && Number.isInteger(w.pairIndex)) {
              const pair = localPairs[w.pairIndex];
              if (pair) {
                text = loc("XJZL.Arena.Rigging.OverrideAvoidPvPWarn", {
                  a: contestantMeta.get(pair[0])?.name || pair[0],
                  b: contestantMeta.get(pair[1])?.name || pair[1]
                });
              }
            } else if (w.code === "override_avoid_pvp_pool") {
              text = loc("XJZL.Arena.Rigging.OverrideAvoidPvPPoolWarn");
            } else if (w.code === "override_disallow_player_bye" && w.contestantId) {
              text = loc("XJZL.Arena.Rigging.OverridePlayerByeSelfWarn", {
                name: contestantMeta.get(w.contestantId)?.name || w.contestantId
              });
            } else if (w.code === "override_disallow_player_bye") {
              text = loc("XJZL.Arena.Rigging.OverridePlayerByePoolWarn");
            }
            return `<li><i class="fas fa-triangle-exclamation"></i> ${escapeHtml(text)}</li>`;
          }).join("");
          warningsHtml = `<ul class="rigging-warnings">${warningItems}</ul>`;
        }
      } catch (err) {
        warningsHtml = `<ul class="rigging-warnings is-error"><li><i class="fas fa-circle-exclamation"></i> ${escapeHtml(err.message)}</li></ul>`;
      }

      const poolEl = container.querySelector(".rigging-pool-grid");
      if (poolEl) poolEl.innerHTML = poolHtml;
      const hintEl = container.querySelector(".rigging-pick-hint");
      if (hintEl) hintEl.textContent = pickHint;
      const byeSlotEl = container.querySelector(".rigging-bye-action-slot");
      if (byeSlotEl) byeSlotEl.innerHTML = randomByeActionHtml;
      const listEl = container.querySelector(".rigging-list-body");
      if (listEl) listEl.innerHTML = listHtml;
      const clearBtn = container.querySelector("[data-rigging-clear]");
      if (clearBtn) clearBtn.disabled = !hasItems;
      const warnSlotEl = container.querySelector(".rigging-warnings-slot");
      if (warnSlotEl) warnSlotEl.innerHTML = warningsHtml;
    };

    const content = `
      <div class="xjzl-arena-rigging-body">
        <p class="rigging-secret-note">
          <i class="fas fa-eye-slash"></i>
          <span>${escapeHtml(loc("XJZL.Arena.Rigging.SecretHint"))}</span>
        </p>

        <div class="rigging-section">
          <div class="rigging-section-head">
            <h4>${escapeHtml(loc("XJZL.Arena.Rigging.PoolTitle"))}</h4>
            <input type="search" class="rigging-search-input" placeholder="${escapeHtml(loc("XJZL.Arena.Rigging.SearchPlaceholder"))}">
          </div>
          <p class="rigging-pick-hint"></p>
          <div class="rigging-bye-action-slot"></div>
          <div class="rigging-pool-grid"></div>
        </div>

        <div class="rigging-section">
          <div class="rigging-section-head">
            <h4>${escapeHtml(loc("XJZL.Arena.Rigging.ListTitle"))}</h4>
            <button type="button" class="rigging-clear-btn" data-rigging-clear>
              <i class="fas fa-trash-can"></i> ${escapeHtml(loc("XJZL.Arena.Rigging.ClearAll"))}
            </button>
          </div>
          <div class="rigging-list-body"></div>
          <div class="rigging-warnings-slot"></div>
        </div>
      </div>
    `;

    const result = await DialogV2.wait({
      classes: ["xjzl-arena-dialog", "xjzl-arena-rigging-dialog"],
      position: { width: 640 },
      window: { title: loc("XJZL.Arena.Rigging.DialogTitle"), icon: "fas fa-user-secret" },
      content,
      render: (_ev, dialog) => {
        const container = dialog.element?.querySelector(".xjzl-arena-rigging-body");
        if (!container) return;

        renderBody(container);

        const searchInput = container.querySelector(".rigging-search-input");
        if (searchInput) {
          searchInput.addEventListener("input", (event) => {
            searchQuery = event.currentTarget.value || "";
            renderBody(container);
          });
        }

        container.addEventListener("click", (event) => {
          const pickBtn = event.target.closest("[data-rigging-pick]");
          if (pickBtn) {
            const id = pickBtn.dataset.riggingPick;
            if (!selectedId) {
              selectedId = id;
            } else if (selectedId === id) {
              selectedId = null;
            } else {
              localPairs.push([selectedId, id]);
              selectedId = null;
            }
            renderBody(container);
            return;
          }

          const assignByeBtn = event.target.closest("[data-rigging-assign-bye]");
          if (assignByeBtn) {
            localRandomByeId = assignByeBtn.dataset.riggingAssignBye || null;
            selectedId = null;
            renderBody(container);
            return;
          }

          const removePairBtn = event.target.closest("[data-rigging-remove-pair]");
          if (removePairBtn) {
            const idx = Number(removePairBtn.dataset.riggingRemovePair);
            if (Number.isInteger(idx) && idx >= 0 && idx < localPairs.length) {
              localPairs.splice(idx, 1);
              renderBody(container);
            }
            return;
          }

          if (event.target.closest("[data-rigging-remove-bye]")) {
            localRandomByeId = null;
            renderBody(container);
            return;
          }

          if (event.target.closest("[data-rigging-clear]")) {
            localPairs = [];
            localRandomByeId = null;
            selectedId = null;
            renderBody(container);
          }
        });
      },
      buttons: [
        {
          action: "save",
          label: loc("XJZL.Arena.Rigging.SaveBtn"),
          icon: "fas fa-save",
          default: true,
          callback: () => ({
            pairs: localPairs.map(([a, b]) => [a, b]),
            randomByeId: localRandomByeId
          })
        },
        {
          action: "cancel",
          label: loc("Cancel"),
          icon: "fas fa-xmark"
        }
      ],
      rejectClose: false
    });

    if (!result || typeof result !== "object") return;
    const saved = await this._runAction("setRigging", {
      arenaId,
      scope,
      roundId,
      rigging: result,
      expectedRigging: initial
    });
    if (saved) {
      ui.notifications.info(loc("XJZL.Arena.Rigging.SavedNotice"));
    }
  }

  async _onPlayerDraw(_event, target) {
    if (!this.selectedArenaId) return;
    const drawerId = target.dataset.drawerId
      || this.element?.querySelector('select[name="drawerId"]')?.value
      || this.selectedDrawerId;
    if (!drawerId) {
      ui.notifications.warn(loc("XJZL.Arena.Drawing.NoSelectedDrawer"));
      return;
    }
    const res = await this._runAction("playerDraw", {
      arenaId: this.selectedArenaId,
      drawerId
    });
    if (res?.completed) {
      this.viewMode = "bracket";
      this._lastKnownStatus = "ongoing";
      await this.render({ force: false });
    }
  }

  async _onGmBatchDraw() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const arena = ArenaManager.getArena(this.selectedArenaId);
    const round = arena?.rounds?.[arena.rounds.length - 1];
    if (!round) return;

    const remainingPlayers = (round.drawState?.poolIds || []).filter(
      id => ArenaManager.isContestantPlayerControlled(arena.contestants[id])
    ).length;

    if (remainingPlayers > 0) {
      const confirmed = await DialogV2.confirm({
        window: { title: loc("XJZL.Arena.Drawing.ForceBatchTitle"), icon: "fas fa-forward-fast" },
        content: `<p>${escapeHtml(loc("XJZL.Arena.Drawing.ForceBatchConfirm", { count: remainingPlayers }))}</p>`,
        rejectClose: false,
        modal: true
      });
      if (!confirmed) return;
    }

    const res = await this._runAction("gmBatchDraw", { arenaId: this.selectedArenaId });
    if (res) {
      this.viewMode = "bracket";
      this._lastKnownStatus = "ongoing";
      await this.render({ force: false });
    }
  }

  async _onInspectContestant(_event, target) {
    const contestantId = target.dataset.contestantId;
    const arena = ArenaManager.getArena(this.selectedArenaId);
    const raw = arena?.contestants?.[contestantId];
    if (!raw) return;

    const actor = await ArenaManager.resolveObservableActor(game.user, raw);
    if (actor) {
      actor.sheet?.render(true);
      return;
    }

    // 原卡不可解析或玩家无 OBSERVER 权限时展示快照浮层：GM 保留完整字段，玩家对 hideDetails 选手脱敏
    const view = ArenaManager.maskContestantForViewer(raw, { isGM: Boolean(game.user?.isGM) });
    const metaRows = [
      view.title ? `<div><b>${escapeHtml(loc("XJZL.Info.Title"))}：</b>${escapeHtml(view.title)}</div>` : "",
      view.gender ? `<div><b>${escapeHtml(loc("XJZL.Info.Gender"))}：</b>${escapeHtml(view.gender)}</div>` : "",
      view.sect ? `<div><b>${escapeHtml(loc("XJZL.Info.Sect"))}：</b>${escapeHtml(view.sect)}</div>` : "",
      view.realmLabel ? `<div><b>${escapeHtml(loc("XJZL.Cultivation.Realm"))}：</b>${escapeHtml(view.realmLabel)}</div>` : ""
    ].filter(Boolean).join("");

    await DialogV2.wait({
      classes: ["xjzl-arena-snapshot-dialog"],
      window: { title: view.name, icon: "fas fa-id-card" },
      content: `
        <div class="xjzl-arena-snapshot-body">
          <img class="xjzl-arena-snapshot-img" src="${escapeHtml(view.img)}" alt="${escapeHtml(view.name)}">
          <div class="xjzl-arena-snapshot-meta">
            <h3>${escapeHtml(view.name)}</h3>
            ${metaRows}
          </div>
        </div>
      `,
      buttons: [
        {
          action: "close",
          label: loc("Close"),
          icon: "fas fa-check",
          default: true
        }
      ],
      rejectClose: false
    });
  }

  async _onCancelRedrawDraft() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const res = await this._runAction("cancelRedrawDraft", { arenaId: this.selectedArenaId });
    if (res) {
      this.viewMode = "bracket";
      this._lastKnownStatus = "ongoing";
      await this.render({ force: false });
    }
  }

  async _onToggleReorderMode() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    this.reorderMode = !this.reorderMode;
    this.pendingSwap = null;
    await this.render({ force: false });
  }

  async _onSelectSwapSlot(_event, target) {
    if (!game.user?.isGM || !this.selectedArenaId || !this.reorderMode) return;
    const roundId = target.dataset.roundId;
    const slotIndex = Number(target.dataset.slotIndex);
    if (!roundId || !Number.isInteger(slotIndex)) return;

    if (this.pendingSwap?.type === "slot" && this.pendingSwap.roundId === roundId) {
      if (this.pendingSwap.slotIndex === slotIndex) {
        this.pendingSwap = null;
        await this.render({ force: false });
        return;
      }
      const slotA = this.pendingSwap.slotIndex;
      this.pendingSwap = null;
      await this._runAction("swapRoundNodes", {
        arenaId: this.selectedArenaId,
        roundId,
        slotIndexA: slotA,
        slotIndexB: slotIndex
      });
      return;
    }

    this.pendingSwap = { type: "slot", roundId, slotIndex };
    await this.render({ force: false });
  }

  async _onSelectSwapFighter(_event, target) {
    if (!game.user?.isGM || !this.selectedArenaId || !this.reorderMode) return;
    const roundId = target.dataset.roundId;
    const matchId = target.dataset.matchId;
    const side = target.dataset.side;
    if (!roundId || !matchId || (side !== "A" && side !== "B")) return;

    if (this.pendingSwap?.type === "fighter" && this.pendingSwap.roundId === roundId) {
      if (this.pendingSwap.matchId === matchId && this.pendingSwap.side === side) {
        this.pendingSwap = null;
        await this.render({ force: false });
        return;
      }
      const prev = this.pendingSwap;
      this.pendingSwap = null;
      await this._runAction("swapMatchContestants", {
        arenaId: this.selectedArenaId,
        roundId,
        matchIdA: prev.matchId,
        sideA: prev.side,
        matchIdB: matchId,
        sideB: side
      });
      return;
    }

    this.pendingSwap = { type: "fighter", roundId, matchId, side };
    await this.render({ force: false });
  }

  async _onJudgeMatchWinner(_event, target) {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const targetArenaId = this.selectedArenaId;
    const { roundId, matchId, winnerId, loserId, winnerName, loserName } = target.dataset;
    if (!roundId || !matchId || !winnerId) return;

    const content = `
      <div class="xjzl-arena-dialog-form">
        <p>${escapeHtml(loc("XJZL.Arena.Bracket.JudgeConfirmText", { winner: winnerName, loser: loserName }))}</p>
        <div class="form-group">
          <label>${escapeHtml(loc("XJZL.Arena.Bracket.NoteLabel"))}</label>
          <input type="text" name="note" maxlength="60" placeholder="${escapeHtml(loc("XJZL.Arena.Bracket.NotePlaceholder"))}" autofocus>
        </div>
      </div>
    `;

    const result = await DialogV2.wait({
      classes: ["xjzl-arena-dialog"],
      window: { title: loc("XJZL.Arena.Bracket.JudgeDialogTitle"), icon: "fas fa-gavel" },
      content,
      buttons: [
        {
          action: "confirm",
          label: loc("XJZL.Arena.Bracket.JudgeConfirmBtn"),
          icon: "fas fa-check",
          default: true,
          callback: (_ev, _btn, dialog) => ({
            note: dialog.element.querySelector('[name="note"]')?.value?.trim() || ""
          })
        },
        {
          action: "cancel",
          label: loc("Cancel"),
          icon: "fas fa-xmark"
        }
      ],
      rejectClose: false
    });

    if (!result || typeof result !== "object") return;
    await this._runAction("setMatchWinner", {
      arenaId: targetArenaId,
      roundId,
      matchId,
      winnerId,
      expectedLoserId: loserId || null,
      note: result.note
    });
  }

  async _onClearMatchWinner(_event, target) {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const { roundId, matchId } = target.dataset;
    if (!roundId || !matchId) return;

    await this._runAction("clearMatchWinner", {
      arenaId: this.selectedArenaId,
      roundId,
      matchId
    });
  }

  async _onAdvanceSequential() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const targetArenaId = this.selectedArenaId;
    const arena = ArenaManager.getArena(targetArenaId);
    const lastRound = arena?.rounds?.[arena.rounds.length - 1];
    if (!lastRound || lastRound.mode !== "elimination" || lastRound.status !== "finished") return;

    const targetRoundId = lastRound.id;
    const advancers = getRoundAdvancers(lastRound);
    if (advancers.length < 2) return;

    if (advancers.length % 2 === 0) {
      await this._runAction("advanceSequential", {
        arenaId: targetArenaId,
        expectedRoundId: targetRoundId
      });
      return;
    }

    // 奇数人按序晋级：弹出轮空指派或随机（避连空）配置窗
    const prevByeIds = new Set(
      (lastRound.nodes || []).filter(n => n.type === "bye" && n.contestantId).map(n => n.contestantId)
    );
    const totalSlots = (advancers.length - 1) / 2 + 1;
    const halfSplit = Math.ceil(totalSlots / 2);

    const contestantOptions = advancers.map(id => {
      const name = arena.contestants?.[id]?.name || id;
      const suffix = prevByeIds.has(id) ? `（${loc("XJZL.Arena.Bracket.PrevByeTag")}）` : "";
      return `<option value="${escapeHtml(id)}">${escapeHtml(name + suffix)}</option>`;
    }).join("");

    const slotOptions = [
      `<option value="">${escapeHtml(loc("XJZL.Arena.Draft.AutoSpread"))}</option>`,
      ...Array.from({ length: totalSlots }, (_, idx) => {
        const s = idx + 1;
        const halfTag = s <= halfSplit ? loc("XJZL.Arena.Draft.UpperHalf") : loc("XJZL.Arena.Draft.LowerHalf");
        return `<option value="${s}">${escapeHtml(loc("XJZL.Arena.Draft.SlotOption", { slot: s, half: halfTag }))}</option>`;
      })
    ].join("");

    const content = `
      <div class="xjzl-arena-dialog-form">
        <p>${escapeHtml(loc("XJZL.Arena.Bracket.OddByePrompt", { count: advancers.length }))}</p>
        <div class="form-group checkbox">
          <label>
            <input type="radio" name="oddByeMode" value="random" checked>
            <span>${escapeHtml(loc("XJZL.Arena.Bracket.OddByeRandom"))}</span>
          </label>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="radio" name="oddByeMode" value="manual">
            <span>${escapeHtml(loc("XJZL.Arena.Bracket.OddByeManual"))}</span>
          </label>
        </div>
        <div class="form-group">
          <label>${escapeHtml(loc("XJZL.Arena.Bracket.OddByePickerLabel"))}</label>
          <select name="oddByeContestantId" disabled>${contestantOptions}</select>
        </div>
        <div class="form-group">
          <label>${escapeHtml(loc("XJZL.Arena.Bracket.OddByeSlotLabel"))}</label>
          <select name="oddByePreferredSlot">${slotOptions}</select>
        </div>
      </div>
    `;

    const result = await DialogV2.wait({
      classes: ["xjzl-arena-dialog"],
      window: { title: loc("XJZL.Arena.Bracket.OddByeTitle"), icon: "fas fa-diagram-next" },
      content,
      render: (_ev, dialog) => {
        const el = dialog.element;
        const select = el.querySelector('select[name="oddByeContestantId"]');
        el.querySelectorAll('input[name="oddByeMode"]').forEach(radio => {
          radio.addEventListener("change", () => {
            if (select) select.disabled = radio.value !== "manual" || !radio.checked;
          });
        });
      },
      buttons: [
        {
          action: "confirm",
          label: loc("XJZL.Arena.Bracket.OddByeConfirm"),
          icon: "fas fa-check",
          default: true,
          callback: (_ev, _btn, dialog) => {
            const el = dialog.element;
            const mode = el.querySelector('input[name="oddByeMode"]:checked')?.value || "random";
            const contestantId = mode === "manual"
              ? el.querySelector('select[name="oddByeContestantId"]')?.value || null
              : null;
            const slotVal = el.querySelector('select[name="oddByePreferredSlot"]')?.value || "";
            return {
              oddByeContestantId: contestantId,
              oddByePreferredSlot: slotVal === "" ? null : Number(slotVal)
            };
          }
        },
        {
          action: "cancel",
          label: loc("Cancel"),
          icon: "fas fa-xmark"
        }
      ],
      rejectClose: false
    });

    if (!result || typeof result !== "object") return;
    await this._runAction("advanceSequential", {
      arenaId: targetArenaId,
      expectedRoundId: targetRoundId,
      ...result
    });
  }

  async _onStartRedrawDraft() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const res = await this._runAction("startRedrawDraft", { arenaId: this.selectedArenaId });
    if (res) {
      this.viewMode = "draft";
      this._lastKnownStatus = "draft";
      await this.render({ force: false });
    }
  }

  async _onStartRoundRobin() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    await this._runAction("startRoundRobin", { arenaId: this.selectedArenaId });
  }

  async _onStartTiebreakerRound() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    await this._runAction("startTiebreakerRound", { arenaId: this.selectedArenaId });
  }

  async _onFinalizeRoundRobin() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    await this._runAction("finalizeRoundRobin", { arenaId: this.selectedArenaId });
  }

  async _onManualFinalizeRoundRobin() {
    if (!game.user?.isGM || !this.selectedArenaId) return;
    const targetArenaId = this.selectedArenaId;
    const arena = ArenaManager.getArena(targetArenaId);
    const lastRound = arena?.rounds?.[arena.rounds.length - 1];
    if (!lastRound || lastRound.mode !== "round_robin") return;
    const targetRoundId = lastRound.id;

    const rrInfo = computeRobinStandings(lastRound);
    const participants = rrInfo.standings.length > 0
      ? rrInfo.standings.map(s => s.contestantId)
      : getRoundRobinParticipants(lastRound);

    const rowsHtml = participants.map((defaultId, idx) => {
      const rankLabel = idx === 0
        ? loc("XJZL.Arena.Podium.Champion")
        : idx === 1
          ? loc("XJZL.Arena.Podium.RunnerUp")
          : idx === 2
            ? loc("XJZL.Arena.Podium.ThirdPlace")
            : loc("XJZL.Arena.Bracket.NthPlace", { rank: idx + 1 });

      const optionsHtml = participants.map(cid => {
        const name = arena.contestants?.[cid]?.name || cid;
        const selected = cid === defaultId ? "selected" : "";
        return `<option value="${escapeHtml(cid)}" ${selected}>${escapeHtml(name)}</option>`;
      }).join("");

      return `
        <div class="form-group">
          <label>${escapeHtml(rankLabel)}</label>
          <select name="rank_${idx}">${optionsHtml}</select>
        </div>
      `;
    }).join("");

    const result = await DialogV2.wait({
      classes: ["xjzl-arena-dialog"],
      window: { title: loc("XJZL.Arena.Bracket.ManualRankTitle"), icon: "fas fa-gavel" },
      content: `
        <div class="xjzl-arena-dialog-form">
          <p>${escapeHtml(loc("XJZL.Arena.Bracket.ManualRankHint"))}</p>
          ${rowsHtml}
        </div>
      `,
      buttons: [
        {
          action: "confirm",
          label: loc("XJZL.Arena.Bracket.ManualRankConfirm"),
          icon: "fas fa-crown",
          default: true,
          callback: (_ev, _btn, dialog) => {
            const selects = Array.from(dialog.element.querySelectorAll('select[name^="rank_"]'));
            return selects.map(s => s.value);
          }
        },
        {
          action: "cancel",
          label: loc("Cancel"),
          icon: "fas fa-xmark"
        }
      ],
      rejectClose: false
    });

    if (!Array.isArray(result) || result.length === 0) return;
    if (new Set(result).size !== participants.length) {
      ui.notifications.warn(loc("XJZL.Arena.Errors.InvalidManualRanking"));
      return;
    }

    await this._runAction("finalizeRoundRobin", {
      arenaId: targetArenaId,
      expectedRoundId: targetRoundId,
      manualRanking: result
    });
  }

  _onZoomInBracket() {
    this._zoomBracketAroundCenter((this.bracketZoom || 1) * 1.2);
  }

  _onZoomOutBracket() {
    this._zoomBracketAroundCenter((this.bracketZoom || 1) / 1.2);
  }

  _onResetBracketZoom() {
    this._zoomBracketAroundCenter(1);
  }

  _onFitBracketView() {
    this._frameInitialCamera({ fitAll: true, smooth: true });
  }

  _onLocateMyMatch() {
    const root = this.element;
    const viewport = root?.querySelector(".arena-bracket-viewport");
    const canvas = root?.querySelector(".arena-bracket-canvas");
    if (!viewport || !canvas) return;

    const matches = Array.from(viewport.querySelectorAll(".arena-bracket-slot.is-my-match"));
    if (matches.length === 0) return;

    // 优先定位最新轮次与未决胜的自身场次，多场时循环切换
    const ordered = matches.slice().sort((a, b) => {
      const aDecided = a.classList.contains("is-decided") ? 1 : 0;
      const bDecided = b.classList.contains("is-decided") ? 1 : 0;
      if (aDecided !== bDecided) return aDecided - bDecided;
      const roundA = Number(a.closest(".arena-round-row")?.dataset.roundIndex ?? 0);
      const roundB = Number(b.closest(".arena-round-row")?.dataset.roundIndex ?? 0);
      return roundB - roundA;
    });

    const targetEl = ordered[this._locateCycleIdx % ordered.length];
    this._locateCycleIdx += 1;

    const prevZoom = this.bracketZoom || 1;
    const nextZoom = Math.max(prevZoom, 0.95);
    const bounds = this._getElementLayoutBoundsInCanvas(canvas, targetEl);
    const worldX = bounds.left + bounds.width * 0.5;
    const worldY = bounds.top + bounds.height * 0.5;

    canvas.classList.add("is-smooth-camera");
    setTimeout(() => canvas.classList.remove("is-smooth-camera"), 320);

    this.bracketZoom = nextZoom;
    this.bracketPan = {
      x: viewport.clientWidth * 0.5 - worldX * nextZoom,
      y: viewport.clientHeight * 0.5 - worldY * nextZoom
    };
    this._applyBracketTransform();

    matches.forEach(el => el.classList.remove("is-locate-pulse"));
    void targetEl.offsetWidth;
    targetEl.classList.add("is-locate-pulse");
    setTimeout(() => targetEl.classList.remove("is-locate-pulse"), 1800);
  }
}
