/**
 * 演武擂台全员演出队列管理器
 * 参考 ultimate-fx-manager.mjs 实现：按 eventId 去重 + FIFO 有界队列 + 纯 DOM/CSS 浮层播放与跳过。
 * 所有视觉元素挂载于 document.body 下的独立浮层 .xjzl-arena-fx-overlay，不侵入 Foundry 窗口定位。
 */

export const ARENA_FX_TIMING = {
  SINGLE_SUSPENSE_MS: 1450,
  SINGLE_HOLD_MS: 2100,
  SINGLE_FADE_MS: 350,
  BATCH_HOLD_MS: 1800,
  BATCH_FADE_MS: 300,
  CHAMPION_HOLD_MS: 3200,
  CHAMPION_FADE_MS: 450
};

const MAX_PENDING = 24;
const seenEvents = new Set();
const cancelledDecisions = new Set();
const pending = [];
let active = null;
let generation = 0;

/** 安全本地化辅助 */
function loc(key, data) {
  if (!globalThis.game?.i18n) return key;
  return data ? game.i18n.format(key, data) : game.i18n.localize(key);
}

/** 创建带类名与可选文本的 DOM 元素（纯 textContent 注入，杜绝 XSS） */
function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== "" && text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

/**
 * 构建选手卡片 DOM（用于抽签动画左侧抽签者与右侧对手揭晓）
 */
function buildContestantCard(contestant, roleLabel) {
  const card = el("div", "xjzl-arena-fx-fighter");
  if (roleLabel) {
    card.append(el("span", "xjzl-arena-fx-role", roleLabel));
  }

  const frame = el("div", "xjzl-arena-fx-portrait");
  const img = document.createElement("img");
  img.src = contestant?.img || "icons/svg/mystery-man.svg";
  img.alt = contestant?.name || "";
  frame.append(img);
  card.append(frame);

  const info = el("div", "xjzl-arena-fx-info");
  if (contestant?.title) {
    info.append(el("div", "xjzl-arena-fx-title", contestant.title));
  }
  info.append(el("div", "xjzl-arena-fx-name", contestant?.name || "无名侠客"));

  const metaParts = [contestant?.sect, contestant?.realmLabel].filter(Boolean);
  if (metaParts.length > 0) {
    info.append(el("div", "xjzl-arena-fx-meta", metaParts.join(" · ")));
  }
  card.append(info);
  return card;
}

class ArenaFxPresentation {
  constructor(payload, { reduced = false, onFinish }) {
    this.payload = payload;
    this.reduced = reduced;
    this.onFinish = onFinish;
    this.timers = [];
    this.root = null;
    this.closed = false;
  }

  _later(ms, fn) {
    const id = setTimeout(() => {
      if (!this.closed) fn();
    }, ms);
    this.timers.push(id);
    return id;
  }

  start() {
    const overlay = el("div", "xjzl-arena-fx-overlay");
    overlay.dataset.kind = this.payload.kind;
    if (this.reduced) overlay.classList.add("is-reduced");

    const backdrop = el("div", "xjzl-arena-fx-backdrop");
    const stage = el("div", "xjzl-arena-fx-stage");
    const skipBtn = el("button", "xjzl-arena-fx-skip", loc("XJZL.Arena.Fx.Skip"));
    skipBtn.type = "button";
    skipBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.stop(true);
    });

    const header = el("div", "xjzl-arena-fx-header");
    header.append(
      el("span", "xjzl-arena-fx-arena-name", this.payload.arenaName || loc("XJZL.Arena.Title")),
      el("span", "xjzl-arena-fx-round-label", this.payload.roundLabel || "")
    );

    stage.append(header);

    if (this.payload.kind === "batch_complete") {
      this._renderBatchStage(stage);
      const holdMs = this.reduced ? 900 : ARENA_FX_TIMING.BATCH_HOLD_MS;
      this._later(holdMs, () => this._fadeOutAndFinish());
    } else if (this.payload.kind === "champion") {
      this._renderChampionStage(stage);
      const holdMs = this.reduced ? 1400 : ARENA_FX_TIMING.CHAMPION_HOLD_MS;
      this._later(holdMs, () => this._fadeOutAndFinish());
    } else {
      this._renderSingleStage(stage);
      const suspenseMs = this.reduced ? 350 : ARENA_FX_TIMING.SINGLE_SUSPENSE_MS;
      const revealMs = this.reduced ? 1000 : ARENA_FX_TIMING.SINGLE_HOLD_MS;
      this._later(suspenseMs, () => {
        overlay.classList.add("is-revealed");
        this._later(revealMs, () => this._fadeOutAndFinish());
      });
    }

    overlay.append(backdrop, stage, skipBtn);
    this.root = overlay;
    document.body.append(overlay);

    // 下一帧激活入场过渡
    requestAnimationFrame(() => {
      if (!this.closed) overlay.classList.add("is-active");
    });
  }

  _renderSingleStage(stage) {
    const body = el("div", "xjzl-arena-fx-duel");
    const leftSide = buildContestantCard(this.payload.drawer, loc("XJZL.Arena.Fx.DrawerRole"));
    leftSide.classList.add("is-drawer");

    const center = el("div", "xjzl-arena-fx-center");
    const bamboo = el("div", "xjzl-arena-fx-tube");
    bamboo.innerHTML = `<i class="fas fa-scroll"></i><span>${foundry.utils.escapeHTML(loc("XJZL.Arena.Fx.DrawingSuspense"))}</span>`;
    const seal = el("div", "xjzl-arena-fx-vs", this.payload.kind === "bye" ? "签" : "战");
    center.append(bamboo, seal);

    const rightSide = el("div", "xjzl-arena-fx-right");
    const mystery = el("div", "xjzl-arena-fx-mystery");
    mystery.append(
      el("div", "xjzl-arena-fx-mystery-glyph", "？"),
      el("div", "xjzl-arena-fx-mystery-text", loc("XJZL.Arena.Fx.RollingOpponent"))
    );
    rightSide.append(mystery);

    if (this.payload.kind === "bye") {
      const byePlaque = el("div", "xjzl-arena-fx-bye-plaque");
      byePlaque.append(
        el("div", "xjzl-arena-fx-bye-seal", loc("XJZL.Arena.Fx.LuckyByeSeal")),
        el("div", "xjzl-arena-fx-bye-title", loc("XJZL.Arena.Fx.LuckyByeTitle")),
        el("div", "xjzl-arena-fx-bye-sub", loc("XJZL.Arena.Fx.SlotLabel", { slot: (this.payload.slotIndex ?? 0) + 1 }))
      );
      rightSide.append(byePlaque);
    } else {
      const oppCard = buildContestantCard(this.payload.opponent, loc("XJZL.Arena.Fx.OpponentRole"));
      oppCard.classList.add("is-opponent");
      rightSide.append(oppCard);
    }

    body.append(leftSide, center, rightSide);
    stage.append(body);
  }

  _renderBatchStage(stage) {
    const banner = el("div", "xjzl-arena-fx-batch");
    banner.append(
      el("div", "xjzl-arena-fx-batch-seal", "榜"),
      el("div", "xjzl-arena-fx-batch-title", loc("XJZL.Arena.Fx.BatchTitle")),
      el("div", "xjzl-arena-fx-batch-sub", loc("XJZL.Arena.Fx.BatchSub", {
        count: this.payload.summaryCount ?? 0,
        matches: this.payload.totalMatches ?? 0
      }))
    );
    stage.append(banner);
  }

  _renderChampionStage(stage) {
    const wrap = el("div", "xjzl-arena-fx-champion");
    wrap.append(
      el("div", "xjzl-arena-fx-champion-kicker", loc("XJZL.Arena.Fx.ChampionKicker")),
      buildContestantCard(this.payload.champion, loc("XJZL.Arena.Podium.Champion"))
    );

    const podiumExtras = [];
    if (this.payload.runnerUp?.name) {
      podiumExtras.push(`${loc("XJZL.Arena.Podium.RunnerUp")}：${this.payload.runnerUp.name}`);
    }
    const thirdNames = (this.payload.thirdPlaces || []).map(c => c?.name).filter(Boolean);
    if (thirdNames.length > 0) {
      podiumExtras.push(`${loc("XJZL.Arena.Podium.ThirdPlace")}：${thirdNames.join("、")}`);
    }
    if (podiumExtras.length > 0) {
      const subRow = el("div", "xjzl-arena-fx-podium-sub");
      for (const text of podiumExtras) {
        subRow.append(el("span", "xjzl-arena-fx-podium-chip", text));
      }
      wrap.append(subRow);
    }
    stage.append(wrap);
  }

  _fadeOutAndFinish() {
    if (this.closed) return;
    this.root?.classList.add("is-leaving");
    const defaultFade = this.payload.kind === "batch_complete"
      ? ARENA_FX_TIMING.BATCH_FADE_MS
      : this.payload.kind === "champion"
        ? ARENA_FX_TIMING.CHAMPION_FADE_MS
        : ARENA_FX_TIMING.SINGLE_FADE_MS;
    const fadeMs = this.reduced ? 150 : defaultFade;
    this._later(fadeMs, () => this.stop(true));
  }

  stop(notify = false) {
    if (this.closed) return;
    this.closed = true;
    for (const id of this.timers) clearTimeout(id);
    this.timers.length = 0;
    this.root?.remove();
    this.root = null;
    if (notify) this.onFinish?.();
  }
}

function isValidPayload(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (typeof payload.eventId !== "string" || !payload.eventId) return false;
  return ["pair", "bye", "batch_complete", "champion"].includes(payload.kind);
}

function startNext() {
  if (active || !pending.length) return;
  const payload = pending.shift();
  const epoch = generation;
  const reduced = Boolean(
    globalThis.canvas?.photosensitiveMode === true
    || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  );
  const presentation = new ArenaFxPresentation(payload, {
    reduced,
    onFinish: () => {
      if (epoch !== generation || active !== presentation) return;
      active = null;
      startNext();
    }
  });
  active = presentation;
  try {
    presentation.start();
  } catch (err) {
    console.error("XJZL | 播放演武擂台演出失败:", err);
    active = null;
    presentation.stop(false);
    startNext();
  }
}

/**
 * 接收并排队播放演武擂台全员演出（按 eventId 去重，FIFO 有界队列）。
 * @param {object} payload
 */
export function queueArenaFx(payload = {}) {
  if (!isValidPayload(payload)) return;
  if (payload.decisionId && cancelledDecisions.has(payload.decisionId)) return;
  if (seenEvents.has(payload.eventId)) return;
  seenEvents.add(payload.eventId);
  if (seenEvents.size > 512) {
    seenEvents.delete(seenEvents.values().next().value);
  }
  if (pending.length >= MAX_PENDING) pending.shift();
  pending.push(payload);
  startNext();
}

/**
 * 作废并停止与已撤销裁决关联的待播及在播演出。
 * @param {{ arenaId?: string|null, decisionId?: string|null }} [options]
 */
export function cancelArenaFx({ arenaId = null, decisionId = null } = {}) {
  if (decisionId) {
    cancelledDecisions.add(decisionId);
    if (cancelledDecisions.size > 512) {
      cancelledDecisions.delete(cancelledDecisions.values().next().value);
    }
  }

  for (let i = pending.length - 1; i >= 0; i--) {
    const item = pending[i];
    const matchDecision = Boolean(decisionId && item?.decisionId === decisionId);
    const matchArena = Boolean(!decisionId && arenaId && item?.arenaId === arenaId);
    if (matchDecision || matchArena) {
      pending.splice(i, 1);
    }
  }

  if (active) {
    const payload = active.payload;
    const matchDecision = Boolean(decisionId && payload?.decisionId === decisionId);
    const matchArena = Boolean(!decisionId && arenaId && payload?.arenaId === arenaId);
    if (matchDecision || matchArena) {
      active.stop(true);
    }
  }
}

/**
 * 停止当前正在播放的演出并清空待播队列。
 */
export function stopAllArenaFx() {
  generation += 1;
  pending.length = 0;
  const current = active;
  active = null;
  current?.stop(false);
}
