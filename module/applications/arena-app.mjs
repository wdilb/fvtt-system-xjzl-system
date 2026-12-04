import { ArenaManager } from "../managers/arena-manager.mjs";
import { computeRoundCapacity } from "../utils/arena-engine.mjs";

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
      playerDraw: XJZLArenaApp.prototype._onPlayerDraw,
      gmBatchDraw: XJZLArenaApp.prototype._onGmBatchDraw,
      inspectContestant: XJZLArenaApp.prototype._onInspectContestant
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
    this._lastKnownStatus = null;
    this.busy = false;
    this._hookId = null;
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
  }

  /**
   * 同步视图模式：仅在阶段首次切换时自动跟随到对应视图，不覆盖用户后续手动切换的回看页签。
   * @param {object|null} arena
   */
  _syncViewWithArena(arena) {
    if (!arena) {
      this.selectedArenaId = null;
      this.viewMode = "lobby";
      this._lastKnownStatus = null;
      return;
    }
    const prevStatus = this._lastKnownStatus;
    this._lastKnownStatus = arena.status;

    if (this.viewMode === "lobby") return;

    if (arena.status === "draft") {
      if (this.viewMode !== "bracket" || !(arena.rounds?.length > 0)) {
        this.viewMode = "draft";
      }
    } else if (arena.status === "drawing") {
      if (prevStatus !== "drawing" && this.viewMode === "draft") {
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
        isFinished: a.status === "finished"
      };
    });

    const activeOngoingList = arenaSummaries.filter(a => !a.isFinished);
    const quickArena = activeOngoingList.length === 1 ? activeOngoingList[0] : null;
    const hasRounds = (activeArena?.rounds?.length || 0) > 0;

    const context = {
      isGM,
      viewMode: this.viewMode,
      isLobby: this.viewMode === "lobby",
      isDraft: this.viewMode === "draft",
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
        canViewDraft: activeArena.status === "draft" && Boolean(activeArena.draft),
        canViewDrawing: activeArena.status === "drawing" || hasRounds,
        canViewBracket: hasRounds
      } : null,
      draftCtx: null,
      drawingCtx: null,
      bracketCtx: null
    };

    if (activeArena && this.viewMode === "draft") {
      context.draftCtx = this._prepareDraftContext(activeArena, isGM);
    } else if (activeArena && this.viewMode === "drawing") {
      context.drawingCtx = this._prepareDrawingContext(activeArena, isGM);
    } else if (activeArena && this.viewMode === "bracket") {
      context.bracketCtx = this._prepareBracketContext(activeArena, isGM);
    }

    return context;
  }

  _prepareDraftContext(arena, isGM) {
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
        canToggleManualBye: isManualBye || (entrantCount >= 2 && manualByeCount < entrantCount - 2)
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
      drawOptions: {
        avoidPlayerVsPlayer: Boolean(draft.drawOptions?.avoidPlayerVsPlayer),
        allowPlayerBye: draft.drawOptions?.allowPlayerBye !== false
      }
    };
  }

  _prepareDrawingContext(arena, isGM) {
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

    return {
      roundLabel: round.label,
      isRoundDrawing,
      hasMultipleRounds: roundOptions.length > 1,
      roundOptions,
      remainingCount: poolContestants.length,
      remainingRandomByes: round.drawState?.remainingRandomByes || 0,
      remainingPlayerCount,
      hasRemainingPlayers: remainingPlayerCount > 0,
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

  _prepareBracketContext(arena, isGM) {
    const rounds = (arena.rounds || []).map(round => {
      const slots = (round.nodes || []).map(node => {
        if (node.type === "bye") {
          return {
            slotNumber: node.slotIndex + 1,
            isBye: true,
            isManualBye: node.byeSource === "manual",
            fighter: node.contestantId
              ? ArenaManager.maskContestantForViewer(arena.contestants[node.contestantId], { isGM })
              : null
          };
        }
        return {
          slotNumber: node.slotIndex + 1,
          isBye: false,
          fighterA: node.contestantAId
            ? ArenaManager.maskContestantForViewer(arena.contestants[node.contestantAId], { isGM })
            : null,
          fighterB: node.contestantBId
            ? ArenaManager.maskContestantForViewer(arena.contestants[node.contestantBId], { isGM })
            : null,
          winnerId: node.winnerId,
          note: node.note
        };
      });
      return {
        id: round.id,
        label: round.label,
        status: round.status,
        slots
      };
    });
    return { rounds };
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
    this._lastKnownStatus = null;
    await this.render({ force: false });
  }

  async _onSwitchView(_event, target) {
    const view = target.dataset.view;
    if (!view || !this.selectedArenaId) return;
    this.viewMode = view;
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
    this.selectedArenaId = arenaId;
    this._lastKnownStatus = arena.status;
    if (arena.status === "draft") this.viewMode = "draft";
    else if (arena.status === "drawing") this.viewMode = "drawing";
    else this.viewMode = "bracket";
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
}
