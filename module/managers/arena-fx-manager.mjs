/**
 * 演武擂台全员演出队列管理器
 * 参考绝招演出层（ultimate-presentation.mjs）与经典开箱长尾减速滚轮规范：
 * 按 eventId 去重 + FIFO 有界队列 + 全屏水墨剧场（玄机剑盘/长尾近失滚轮/3D翻牌升级/Canvas2D 粒子刀光），
 * 不侵入 Foundry 核心窗口定位。
 */

export const ARENA_FX_SETTING = "enableArenaAnimations";

export const ARENA_FX_TIMING = {
  SINGLE_SUSPENSE_MS: 3720,
  SINGLE_HOLD_MS: 2250,
  SINGLE_FADE_MS: 380,
  BATCH_HOLD_MS: 2200,
  BATCH_FADE_MS: 340,
  CHAMPION_HOLD_MS: 3400,
  CHAMPION_FADE_MS: 450
};

const REEL_ITEM_HEIGHT = 128;
const SLOW_CREEP_POOL = [0, 1, 1, 2, 2, 3];
const MAX_PENDING = 24;
const TAU = Math.PI * 2;
const seenEvents = new Set();
const cancelledDecisions = new Set();
const pending = [];
let active = null;
let generation = 0;

const clamp = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v));
const easeOutCubic = (t) => 1 - (1 - clamp(t)) ** 3;

/**
 * 构造随机变速「先急后缓再爬行」滚轮运动配置（纯正 C1 速度连续拼接）：
 * 进入慢速区后，随机再缓缓走过 0 / 1 / 2 / 3 名选手才停定，形成经典近失悬念。
 * @param {number} targetIndex
 * @param {number} [forcedExtraSlow] - 仅单测可指定 0..3；默认按权重随机抽取
 */
export function createReelMotionProfile(targetIndex, forcedExtraSlow = null) {
  const extraSlow = forcedExtraSlow !== null && forcedExtraSlow !== undefined
    ? Math.max(0, Math.min(3, Math.trunc(Number(forcedExtraSlow) || 0)))
    : SLOW_CREEP_POOL[Math.floor(Math.random() * SLOW_CREEP_POOL.length)];

  const tFast = 1150;
  const slowSteps = 1.15 + extraSlow * 1.1;
  const tSlow = 920 + extraSlow * 440;
  const slowExp = 2.0 + Math.random() * 0.25;
  const fastDist = Math.max(1, targetIndex - slowSteps);
  const endSlopeFactor = (slowSteps * slowExp * tFast) / tSlow;

  return {
    targetIndex,
    extraSlow,
    tFast,
    tSlow,
    slowSteps,
    slowExp,
    fastDist,
    endSlopeFactor,
    spinDuration: tFast + tSlow,
    revealAt: tFast + tSlow + 280
  };
}

/** 采样时刻 elapsed（ms）处的滚轮连续格位坐标 [0 .. targetIndex] */
export function evaluateReelPosition(elapsed, profile) {
  if (!profile || profile.targetIndex <= 0) return 0;
  if (elapsed <= 0) return 0;
  if (elapsed >= profile.spinDuration) return profile.targetIndex;

  if (elapsed <= profile.tFast) {
    const s = clamp(elapsed / profile.tFast);
    const k = Math.min(profile.fastDist * 0.85, profile.endSlopeFactor);
    return k * s + (profile.fastDist - k) * (1 - (1 - s) ** 2.2);
  }

  const u = clamp((elapsed - profile.tFast) / profile.tSlow);
  return profile.fastDist + profile.slowSteps * (1 - (1 - u) ** profile.slowExp);
}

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

/** 创建 SVG 矢量元素（兼容单测轻量 mock DOM） */
function svgEl(tag, attrs = {}) {
  const node = typeof document.createElementNS === "function"
    ? document.createElementNS("http://www.w3.org/2000/svg", tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof node.setAttribute === "function") node.setAttribute(k, String(v));
    else node[k] = v;
  }
  return node;
}

/** 构建中央玄机演武星盘与双剑矢量徽记（替代简陋贴图图标） */
function buildAstrolabeEmblem() {
  const wrap = el("div", "xjzl-arena-fx-astrolabe");

  const outerSvg = svgEl("svg", {
    class: "xjzl-arena-fx-astro-ring is-outer",
    viewBox: "0 0 120 120",
    "aria-hidden": "true"
  });
  outerSvg.append(
    svgEl("circle", { cx: 60, cy: 60, r: 54, fill: "none", stroke: "#d7b46a", "stroke-width": "1.2", "stroke-opacity": "0.65" }),
    svgEl("circle", { cx: 60, cy: 60, r: 47, fill: "none", stroke: "#f2cf7e", "stroke-width": "1.5", "stroke-dasharray": "6 5 2 5", "stroke-opacity": "0.85" }),
    svgEl("polygon", {
      points: "60,3 63,11 57,11",
      fill: "#f2cf7e"
    }),
    svgEl("polygon", {
      points: "60,117 63,109 57,109",
      fill: "#f2cf7e"
    }),
    svgEl("polygon", {
      points: "3,60 11,57 11,63",
      fill: "#e54e45"
    }),
    svgEl("polygon", {
      points: "117,60 109,57 109,63",
      fill: "#e54e45"
    })
  );

  const innerSvg = svgEl("svg", {
    class: "xjzl-arena-fx-astro-ring is-inner",
    viewBox: "0 0 120 120",
    "aria-hidden": "true"
  });
  innerSvg.append(
    svgEl("circle", { cx: 60, cy: 60, r: 36, fill: "none", stroke: "#d94c44", "stroke-width": "1.2", "stroke-dasharray": "10 4", "stroke-opacity": "0.8" }),
    svgEl("rect", {
      x: 36,
      y: 36,
      width: 48,
      height: 48,
      transform: "rotate(45 60 60)",
      fill: "rgba(215, 180, 106, 0.08)",
      stroke: "#e8c26b",
      "stroke-width": "1.1",
      "stroke-opacity": "0.7"
    }),
    svgEl("line", { x1: 24, y1: 24, x2: 96, y2: 96, stroke: "#f5dc96", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-opacity": "0.65" }),
    svgEl("line", { x1: 96, y1: 24, x2: 24, y2: 96, stroke: "#f5dc96", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-opacity": "0.65" })
  );

  const core = el("div", "xjzl-arena-fx-astro-core", "签");
  wrap.append(outerSvg, innerSvg, core);
  return wrap;
}

/** 原地洗牌，使每次抽签滚轮人选顺序具备随机临场感 */
function shuffleCopy(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 读取当前客户端是否启用演武擂台演出动画（默认开启；不影响其他客户端或聊天战报）。
 * @returns {boolean}
 */
export function isArenaFxEnabled() {
  try {
    if (globalThis.game?.settings?.settings?.has?.(`xjzl-system.${ARENA_FX_SETTING}`)) {
      return globalThis.game.settings.get("xjzl-system", ARENA_FX_SETTING) !== false;
    }
  } catch (_err) {
    return true;
  }
  return true;
}

/**
 * 注册本客户端独立的演武擂台演出开关，关闭时立即停止当前在播及待播演出。
 */
export function registerArenaFxSetting() {
  if (!globalThis.game?.settings?.register) return;
  game.settings.register("xjzl-system", ARENA_FX_SETTING, {
    name: "XJZL.Settings.ArenaAnimations.Name",
    hint: "XJZL.Settings.ArenaAnimations.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: false,
    onChange: (enabled) => {
      if (enabled === false) stopAllArenaFx();
    }
  });
}

/**
 * 构建双层立绘+金漆框选手卡 DOM（用于抽签者、揭晓对手与冠军殿堂）
 */
function buildContestantCard(contestant, roleLabel, extraClass = "") {
  const card = el("div", `xjzl-arena-fx-fighter${extraClass ? ` ${extraClass}` : ""}`);

  if (roleLabel) {
    card.append(el("span", "xjzl-arena-fx-role", roleLabel));
  }

  const frame = el("div", "xjzl-arena-fx-portrait");
  const src = contestant?.img || "icons/svg/mystery-man.svg";

  const backdrop = document.createElement("img");
  backdrop.className = "xjzl-arena-fx-portrait-backdrop";
  backdrop.src = src;
  backdrop.alt = "";

  const img = document.createElement("img");
  img.className = "xjzl-arena-fx-portrait-img";
  img.src = src;
  img.alt = contestant?.name || "";

  frame.append(backdrop, img);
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

/**
 * 构建三卡视窗的长尾缓停滚轮序列。
 * 经典机制：
 * 1) 起点必须停留在随机候选人（index=0），严禁在未开转前提前露底。
 * 2) 若候选池 >= 2，刻意安排近失对手（near-miss）位于终点前一格（targetIndex - 1），
 *    在最后 1 秒缓慢爬越中心线后，最终定格在 targetIndex（真实对手 / 轮空金签）。
 * 3) targetIndex 之后保留 1 格缓冲项填满三卡视窗下缘。
 */
function buildReelSequence(payload) {
  const rawPool = Array.isArray(payload.reelCandidates) && payload.reelCandidates.length > 0
    ? shuffleCopy(payload.reelCandidates)
    : [];

  const targetObj = payload.kind === "bye"
    ? { id: "__bye__", name: loc("XJZL.Arena.Fx.LuckyByeSeal"), img: null, isByeTarget: true, isTarget: true }
    : {
      id: payload.opponent?.id || "__opp__",
      name: payload.opponent?.name || "未知对手",
      img: payload.opponent?.img || "icons/svg/mystery-man.svg",
      isByeTarget: false,
      isTarget: true
    };

  const safePool = rawPool.length > 0
    ? rawPool
    : [{ id: "__mystery__", name: loc("XJZL.Arena.Fx.MysteryTarget"), img: "icons/svg/mystery-man.svg", isPlaceholder: true }];

  // 起点尽可能错开最终目标，杜绝第 0 帧即显露结果
  const nonTargetPool = safePool.filter(c => c.id !== targetObj.id && c.name !== targetObj.name);
  const startPool = nonTargetPool.length > 0 ? nonTargetPool : safePool;

  const spinSteps = 34;
  const items = [];
  let prevId = null;

  for (let i = 0; i < spinSteps; i++) {
    // 轮空局中后期偶现上上签金牌挑逗视线
    if (payload.kind === "bye" && i >= 14 && i <= 26 && i % 6 === 3) {
      items.push({
        id: `__bye_tease_${i}`,
        name: loc("XJZL.Arena.Fx.LuckyByeSeal"),
        img: null,
        isByeTarget: true,
        isTarget: false
      });
      prevId = null;
      continue;
    }

    // 倒数最后一格（紧贴落点之前）强制优先使用非目标候选制造经典近失张力
    const candidateSource = (i === 0 || i === spinSteps - 1) ? startPool : safePool;
    let pick = candidateSource[i % candidateSource.length];
    if (candidateSource.length >= 2 && pick?.id === prevId) {
      pick = candidateSource[(i + 1) % candidateSource.length];
    }
    prevId = pick?.id ?? null;
    items.push({
      id: pick?.id,
      name: pick?.name || "江湖侠客",
      img: pick?.img || "icons/svg/mystery-man.svg",
      isByeTarget: Boolean(pick?.isPlaceholder),
      isTarget: false
    });
  }

  const targetIndex = items.length;
  items.push(targetObj);

  // 尾部缓冲格，使三卡视窗在终点定格时下缘仍保有自然余影
  const tailCandidate = startPool[0];
  items.push({
    id: tailCandidate?.id,
    name: tailCandidate?.name || loc("XJZL.Arena.Fx.MysteryTarget"),
    img: tailCandidate?.img || "icons/svg/mystery-man.svg",
    isByeTarget: Boolean(tailCandidate?.isPlaceholder),
    isTarget: false
  });

  return { items, targetIndex };
}

class ArenaFxPresentation {
  constructor(payload, { reduced = false, onFinish }) {
    this.payload = payload;
    this.reduced = reduced;
    this.onFinish = onFinish;
    this.timers = [];
    this.root = null;
    this.canvas = null;
    this.ctx = null;
    this.stage = null;
    this.reelWindow = null;
    this.reelTrack = null;
    this.statusLabel = null;
    this.mysteryTitle = null;
    this.reelOffset = 0;
    this.targetIndex = 0;
    this.reelProfile = null;
    this.slowPhaseTriggered = false;
    this.lastReelStep = -1;
    this.rafId = 0;
    this.startedAt = 0;
    this.revealAt = 0;
    this.lockAt = 0;
    this.impactTriggered = false;
    this.lockedTriggered = false;
    this.closed = false;
    this.motes = [];
    this.bursts = [];
    this.slashes = [];
    this.rings = [];
    this._onKeyDown = null;
    this._onResize = null;
  }

  _later(ms, fn) {
    const id = setTimeout(() => {
      if (!this.closed) fn();
    }, ms);
    this.timers.push(id);
    return id;
  }

  _now() {
    return typeof performance?.now === "function" ? performance.now() : Date.now();
  }

  start() {
    const overlay = el("div", "xjzl-arena-fx-overlay");
    overlay.dataset.kind = this.payload.kind;
    if (this.reduced) overlay.classList.add("is-reduced");

    const backdrop = el("div", "xjzl-arena-fx-backdrop");
    const canvasNode = el("canvas", "xjzl-arena-fx-canvas");
    canvasNode.setAttribute?.("aria-hidden", "true");

    const stage = el("div", "xjzl-arena-fx-stage");
    const header = el("div", "xjzl-arena-fx-header");
    header.append(
      el("span", "xjzl-arena-fx-arena-name", this.payload.arenaName || loc("XJZL.Arena.Title")),
      el("span", "xjzl-arena-fx-round-dot", "◆"),
      el("span", "xjzl-arena-fx-round-label", this.payload.roundLabel || "")
    );
    stage.append(header);

    const skipBtn = el("button", "xjzl-arena-fx-skip", loc("XJZL.Arena.Fx.Skip"));
    skipBtn.type = "button";
    skipBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.stop(true);
    });

    this.root = overlay;
    this.canvas = canvasNode;
    this.stage = stage;

    if (this.payload.kind === "batch_complete") {
      this._renderBatchStage(stage);
      const holdMs = this.reduced ? 950 : ARENA_FX_TIMING.BATCH_HOLD_MS;
      this.revealAt = 320;
      this._later(holdMs, () => this._fadeOutAndFinish());
    } else if (this.payload.kind === "champion") {
      this._renderChampionStage(stage);
      const holdMs = this.reduced ? 1400 : ARENA_FX_TIMING.CHAMPION_HOLD_MS;
      this.revealAt = 240;
      this._later(holdMs, () => this._fadeOutAndFinish());
    } else {
      this._renderSingleStage(stage);
      const profile = this.reduced
        ? null
        : createReelMotionProfile(this.targetIndex || 34);
      this.reelProfile = profile;

      const suspenseMs = this.reduced ? 480 : profile.revealAt;
      const holdMs = this.reduced ? 1100 : ARENA_FX_TIMING.SINGLE_HOLD_MS;
      // 滚轮停稳后短暂停顿闪烁金色锁框，再翻牌升级并爆发战印刀光
      this.lockAt = this.reduced ? 220 : profile.spinDuration;
      this.revealAt = suspenseMs;

      if (!this.reduced) {
        this._later(profile.tFast, () => this._enterSlowCreepPhase());
        this._later(this.lockAt, () => this._triggerLockPhase());
      }
      this._later(suspenseMs, () => {
        this._triggerRevealPhase();
        this._later(holdMs, () => this._fadeOutAndFinish());
      });
    }

    overlay.append(backdrop, canvasNode, stage, skipBtn);
    document.body.append(overlay);

    if (typeof globalThis.window?.addEventListener === "function") {
      this._onKeyDown = (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          this.stop(true);
        }
      };
      this._onResize = () => this._resizeCanvas();
      window.addEventListener("keydown", this._onKeyDown);
      window.addEventListener("resize", this._onResize);
    }

    this._initParticles();
    this._resizeCanvas();

    requestAnimationFrame(() => {
      if (this.closed) return;
      overlay.classList.add("is-active");
      this.startedAt = this._now();
      this._scheduleTick();
    });
  }

  _enterSlowCreepPhase() {
    if (this.closed || this.slowPhaseTriggered || this.lockedTriggered || this.impactTriggered) return;
    this.slowPhaseTriggered = true;
    this.root?.classList.add("is-slowing");
    if (this.mysteryTitle) {
      this.mysteryTitle.textContent = loc("XJZL.Arena.Fx.SlowApproaching");
    }
  }

  _triggerLockPhase() {
    if (this.closed || this.lockedTriggered) return;
    this.lockedTriggered = true;
    this.root?.classList.remove("is-slowing");
    this.root?.classList.add("is-locking");
    if (this.statusLabel) {
      this.statusLabel.textContent = loc("XJZL.Arena.Fx.LockingSuspense");
    }
    if (this.mysteryTitle) {
      this.mysteryTitle.textContent = loc("XJZL.Arena.Fx.TargetLocked");
    }
    this._spawnRing(0.68, 0.52, 210, "rgba(247, 214, 131, 0.85)", 2.6);
    this._spawnBurst(0.68, 0.52, 18, "#f7d683");
  }

  _triggerRevealPhase() {
    if (this.closed || this.impactTriggered) return;
    this.impactTriggered = true;
    this.root?.classList.remove("is-slowing");
    this.root?.classList.remove("is-locking");
    this.root?.classList.add("is-revealed");

    if (!this.reduced) {
      if (this.payload.kind === "bye") {
        this._spawnSlash(0.54, 0.52, -0.58, 340, "rgba(255, 232, 160, 0.95)");
        this._spawnRing(0.68, 0.53, 360, "rgba(245, 206, 114, 0.85)", 3);
        this._spawnBurst(0.68, 0.53, 42, "#f7d683");
      } else {
        this._spawnSlash(0.5, 0.52, -0.64, 420, "rgba(255, 226, 152, 0.95)");
        this._spawnSlash(0.5, 0.52, 0.64, 420, "rgba(236, 98, 88, 0.92)");
        this._spawnRing(0.5, 0.52, 340, "rgba(245, 206, 114, 0.88)", 3);
        this._spawnRing(0.7, 0.53, 280, "rgba(220, 86, 76, 0.65)", 2.2);
        this._spawnBurst(0.5, 0.52, 36, "#f7d683");
        this._spawnBurst(0.7, 0.53, 28, "#ea6857");
      }
    }
  }

  _renderSingleStage(stage) {
    const body = el("div", "xjzl-arena-fx-duel");

    // 左侧：抽签者主将台
    const leftSide = buildContestantCard(this.payload.drawer, loc("XJZL.Arena.Fx.DrawerRole"), "is-drawer");

    // 中央：玄机演武星盘 -> 落签战印与剑气交锋
    const center = el("div", "xjzl-arena-fx-center");

    const emblemWrap = el("div", "xjzl-arena-fx-tube");
    const statusLabel = el("span", "xjzl-arena-fx-tube-text", loc("XJZL.Arena.Fx.DrawingSuspense"));
    this.statusLabel = statusLabel;
    emblemWrap.append(buildAstrolabeEmblem(), statusLabel);

    const clash = el("div", "xjzl-arena-fx-clash");
    clash.append(
      el("span", "xjzl-arena-fx-clash-halo"),
      el("span", "xjzl-arena-fx-slash is-left"),
      el("span", "xjzl-arena-fx-slash is-right"),
      el("span", "xjzl-arena-fx-shockwave"),
      el("div", "xjzl-arena-fx-vs", this.payload.kind === "bye" ? "签" : "战")
    );
    center.append(emblemWrap, clash);

    // 右侧：唯一双面 3D 翻牌席位（正面长尾缓停三卡轮盘；定格后 3D 升级为完整英雄卡/轮空金匾）
    const rightSide = el("div", "xjzl-arena-fx-right");
    const card3d = el("div", "xjzl-arena-fx-flip-card");

    const suspenseFace = el("div", "xjzl-arena-fx-suspense-face");
    suspenseFace.append(el("span", "xjzl-arena-fx-role is-mystery", loc("XJZL.Arena.Fx.MysteryRole")));

    if (this.reduced) {
      const reducedBox = el("div", "xjzl-arena-fx-reduced-mystery");
      reducedBox.append(
        el("div", "xjzl-arena-fx-seal-emblem", "签"),
        el("div", "xjzl-arena-fx-lock-caption", loc("XJZL.Arena.Fx.RollingOpponent"))
      );
      suspenseFace.append(reducedBox);
    } else {
      const reelWindow = el("div", "xjzl-arena-fx-reel-window");
      const reticle = el("div", "xjzl-arena-fx-reel-reticle");
      const reelTrack = el("div", "xjzl-arena-fx-reel-track");
      const { items, targetIndex } = buildReelSequence(this.payload);

      for (const item of items) {
        const cls = `xjzl-arena-fx-reel-item${item.isByeTarget ? " is-bye-tease" : ""}${item.isTarget ? " is-target" : ""}`;
        const slot = el("div", cls);
        if (item.isByeTarget) {
          slot.append(
            el("div", "xjzl-arena-fx-seal-emblem is-gold", "签"),
            el("div", "xjzl-arena-fx-reel-name", item.name)
          );
        } else {
          const thumb = el("div", "xjzl-arena-fx-reel-thumb");
          const img = document.createElement("img");
          img.src = item.img;
          img.alt = item.name;
          thumb.append(img);
          slot.append(thumb, el("div", "xjzl-arena-fx-reel-name", item.name));
        }
        reelTrack.append(slot);
      }

      this.reelWindow = reelWindow;
      this.reelTrack = reelTrack;
      this.targetIndex = targetIndex;
      this.reelOffset = Math.max(0, targetIndex * REEL_ITEM_HEIGHT);

      const mysteryTitle = el("div", "xjzl-arena-fx-mystery-text", loc("XJZL.Arena.Fx.RollingOpponent"));
      this.mysteryTitle = mysteryTitle;

      reelWindow.append(reelTrack, reticle);
      suspenseFace.append(reelWindow, mysteryTitle);
    }

    const revealFace = el("div", "xjzl-arena-fx-reveal-face");
    if (this.payload.kind === "bye") {
      const byePlaque = el("div", "xjzl-arena-fx-bye-plaque");
      byePlaque.append(
        el("div", "xjzl-arena-fx-bye-halo"),
        el("div", "xjzl-arena-fx-bye-seal", loc("XJZL.Arena.Fx.LuckyByeSeal")),
        el("div", "xjzl-arena-fx-bye-glyph", "免战"),
        el("div", "xjzl-arena-fx-bye-title", loc("XJZL.Arena.Fx.LuckyByeTitle")),
        el("div", "xjzl-arena-fx-bye-sub", loc("XJZL.Arena.Fx.SlotLabel", { slot: (this.payload.slotIndex ?? 0) + 1 }))
      );
      revealFace.append(byePlaque);
    } else {
      const oppCard = buildContestantCard(this.payload.opponent, loc("XJZL.Arena.Fx.OpponentRole"), "is-opponent");
      revealFace.append(oppCard);
    }

    card3d.append(suspenseFace, revealFace);
    rightSide.append(card3d);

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
    this._spawnRing(0.5, 0.5, 320, "rgba(232, 193, 108, 0.85)", 3);
    this._spawnBurst(0.5, 0.5, 34, "#f7d683");
  }

  _renderChampionStage(stage) {
    const wrap = el("div", "xjzl-arena-fx-champion");
    const heroBox = el("div", "xjzl-arena-fx-champion-hero");
    heroBox.append(
      el("div", "xjzl-arena-fx-champion-rays"),
      el("div", "xjzl-arena-fx-champion-seal", "魁"),
      buildContestantCard(this.payload.champion, loc("XJZL.Arena.Podium.Champion"), "is-champion")
    );

    wrap.append(
      el("div", "xjzl-arena-fx-champion-kicker", loc("XJZL.Arena.Fx.ChampionKicker")),
      heroBox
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
    this._spawnRing(0.5, 0.48, 380, "rgba(247, 214, 131, 0.9)", 3);
    this._spawnBurst(0.5, 0.48, 48, "#f7d683");
  }

  _initParticles() {
    if (this.reduced || typeof this.canvas?.getContext !== "function") return;
    const count = this.payload.kind === "champion" ? 96 : 64;
    this.motes = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.9 + Math.random() * 2.4,
      vx: (Math.random() - 0.5) * 0.018,
      vy: -(0.015 + Math.random() * 0.038),
      alpha: 0.2 + Math.random() * 0.6,
      phase: Math.random() * TAU,
      gold: Math.random() > 0.25
    }));
  }

  _resizeCanvas() {
    if (!this.canvas || typeof this.canvas.getContext !== "function") return;
    const width = Math.max(1, globalThis.window?.innerWidth || 1280);
    const height = Math.max(1, globalThis.window?.innerHeight || 720);
    const dpr = Math.min(globalThis.window?.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this._vpW = width;
    this._vpH = height;
    this._dpr = dpr;
    this.ctx = this.canvas.getContext("2d");
  }

  _spawnBurst(nx, ny, count, color) {
    if (this.reduced || !this.ctx) return;
    for (let i = 0; i < count; i++) {
      const angle = (TAU * i) / count + (Math.random() - 0.5) * 0.28;
      const speed = 120 + Math.random() * 340;
      this.bursts.push({
        nx,
        ny,
        x: 0,
        y: 0,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0,
        maxLife: 0.45 + Math.random() * 0.55,
        size: 1.5 + Math.random() * 3,
        color
      });
    }
  }

  _spawnRing(nx, ny, maxRadius, color, lineWidth = 2.4) {
    if (this.reduced || !this.ctx) return;
    this.rings.push({ nx, ny, maxRadius, color, lineWidth, life: 0, maxLife: 0.62 });
  }

  _spawnSlash(nx, ny, angle, length, color) {
    if (this.reduced || !this.ctx) return;
    this.slashes.push({ nx, ny, angle, length, color, life: 0, maxLife: 0.46 });
  }

  _scheduleTick() {
    if (this.closed) return;
    this.rafId = requestAnimationFrame(() => this._tick());
  }

  _tick() {
    if (this.closed) return;
    const elapsed = Math.max(0, this._now() - this.startedAt);
    const dt = Math.min(0.05, Math.max(0.008, this._lastElapsed !== undefined ? (elapsed - this._lastElapsed) / 1000 : 0.016));
    this._lastElapsed = elapsed;

    this._updateReel(elapsed);
    this._drawCanvas(elapsed, dt);
    this._scheduleTick();
  }

  _updateReel(elapsed) {
    if (!this.reelTrack?.style || this.reduced || this.reelOffset <= 0 || !this.reelProfile) return;

    const posIndex = evaluateReelPosition(elapsed, this.reelProfile);
    const currentY = posIndex * REEL_ITEM_HEIGHT;

    this.reelTrack.style.transform = `translate3d(0, -${currentY.toFixed(2)}px, 0)`;

    const inFast = elapsed < this.reelProfile.tFast;
    const progress = clamp(elapsed / this.reelProfile.spinDuration);
    const blurPx = inFast ? (1 - elapsed / this.reelProfile.tFast) * 2.8 : 0;
    this.reelTrack.style.filter = blurPx > 0.14 ? `blur(${blurPx.toFixed(2)}px)` : "none";

    const currentStep = Math.floor((currentY + REEL_ITEM_HEIGHT * 0.5) / REEL_ITEM_HEIGHT);
    if (currentStep !== this.lastReelStep) {
      this.lastReelStep = currentStep;
      if (this.reelWindow?.classList) {
        this.reelWindow.classList.remove("is-tick");
        void this.reelWindow.offsetWidth;
        this.reelWindow.classList.add("is-tick");
      }
      if (progress < 0.995) {
        this._spawnBurst(0.68, 0.5, inFast ? 3 : 7, "#f1c96f");
      }
    }
  }

  _drawCanvas(elapsed, dt) {
    const ctx = this.ctx;
    if (!ctx || !this._vpW || !this._vpH) return;

    const w = this._vpW;
    const h = this._vpH;
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    for (const m of this.motes) {
      m.x = (m.x + m.vx * dt + 1) % 1;
      m.y = (m.y + m.vy * dt + 1) % 1;
      const flicker = 0.55 + 0.45 * Math.sin(elapsed * 0.004 + m.phase);
      const px = m.x * w;
      const py = m.y * h;
      ctx.globalAlpha = m.alpha * flicker;
      ctx.fillStyle = m.gold ? "#ecc56e" : "#d96f5b";
      ctx.beginPath();
      ctx.arc(px, py, m.r, 0, TAU);
      ctx.fill();
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life += dt;
      if (r.life >= r.maxLife) {
        this.rings.splice(i, 1);
        continue;
      }
      const p = r.life / r.maxLife;
      const radius = 16 + easeOutCubic(p) * r.maxRadius;
      ctx.globalAlpha = 1 - p;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(0.5, r.lineWidth * (1 - p * 0.7));
      ctx.beginPath();
      ctx.arc(r.nx * w, r.ny * h, radius, 0, TAU);
      ctx.stroke();
    }

    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const s = this.slashes[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        this.slashes.splice(i, 1);
        continue;
      }
      const p = s.life / s.maxLife;
      const len = s.length * easeOutCubic(Math.min(1, p * 2.2));
      ctx.save();
      ctx.translate(s.nx * w, s.ny * h);
      ctx.rotate(s.angle);
      ctx.globalAlpha = p < 0.25 ? 1 : 1 - (p - 0.25) / 0.75;
      const grad = ctx.createLinearGradient(-len / 2, 0, len / 2, 0);
      grad.addColorStop(0, "rgba(255,255,255,0)");
      grad.addColorStop(0.45, "#fff8dc");
      grad.addColorStop(0.55, s.color);
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-len / 2, 0);
      ctx.quadraticCurveTo(0, -6 * (1 - p * 0.6), len / 2, 0);
      ctx.quadraticCurveTo(0, 6 * (1 - p * 0.6), -len / 2, 0);
      ctx.fill();
      ctx.restore();
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life += dt;
      if (b.life >= b.maxLife) {
        this.bursts.splice(i, 1);
        continue;
      }
      const p = b.life / b.maxLife;
      b.vx *= 0.94;
      b.vy = b.vy * 0.94 + 140 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      ctx.globalAlpha = 1 - p;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.nx * w + b.x, b.ny * h + b.y, Math.max(0.6, b.size * (1 - p * 0.5)), 0, TAU);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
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
    if (this.rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = 0;
    for (const id of this.timers) clearTimeout(id);
    this.timers.length = 0;

    if (typeof globalThis.window?.removeEventListener === "function") {
      if (this._onKeyDown) window.removeEventListener("keydown", this._onKeyDown);
      if (this._onResize) window.removeEventListener("resize", this._onResize);
    }
    this._onKeyDown = null;
    this._onResize = null;
    this.root?.remove();
    this.root = null;
    this.ctx = null;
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
  if (!isArenaFxEnabled()) {
    pending.length = 0;
    return;
  }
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
 * 接收并排队播放演武擂台全员演出（按 eventId 去重，FIFO 有界队列；遵循客户端个人动画开关）。
 * @param {object} payload
 */
export function queueArenaFx(payload = {}) {
  if (!isArenaFxEnabled()) return;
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
