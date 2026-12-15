import test from "node:test";
import assert from "node:assert/strict";
import { TargetManager, isSelectableTarget } from "../module/managers/target-manager.mjs";

function withTargetView(run) {
  const previousGame = globalThis.game;
  const previousCanvas = globalThis.canvas;
  const previousHooks = globalThis.Hooks;
  let active = true;
  let forwarded = false;
  let targetable = true;
  let picked = null;
  const events = [];
  const view = {
    version: 1,
    isActive: () => active,
    invoke(capability, ...args) {
      if (!active) return { status: "unhandled" };
      const values = {
        isForwardedEvent: () => forwarded,
        isCanvasTarget: target => target === view.canvas,
        canTargetTokens: () => targetable,
        pickToken: () => picked,
        getCanvasRect: () => ({ left: 0, top: 0, right: 800, bottom: 600 }),
        cancelPendingGesture: () => events.push("cancel")
      };
      return capability in values ? { status: "handled", value: values[capability](...args) } : { status: "unhandled" };
    }
  };
  view.canvas = {};
  const game = {
    xjzl: { api: { viewAdapter: view } },
    settings: { get: () => true }
  };
  const canvas = { ready: true, scene: {}, tokens: { placeables: [], hover: null }, activeLayer: null };
  canvas.activeLayer = canvas.tokens;
  const Hooks = { off() {} };
  globalThis.game = game;
  globalThis.canvas = canvas;
  globalThis.Hooks = Hooks;
  try {
    return run({ view, canvas, events, setActive: value => { active = value; }, setForwarded: value => { forwarded = value; }, setTargetable: value => { targetable = value; }, setPicked: value => { picked = value; } });
  } finally {
    globalThis.game = previousGame;
    globalThis.canvas = previousCanvas;
    globalThis.Hooks = previousHooks;
    TargetManager._activeSelection = null;
  }
}

function makeToken(id, scene, calls) {
  return {
    id,
    name: id,
    actor: { type: "character" },
    document: { id, uuid: `Scene.${scene.id ?? "scene"}.Token.${id}`, parent: scene },
    setTarget(value, options) { calls.push([id, value, options]); }
  };
}

test("HUD 目标接口只接受当前会话中的可见 Token UUID", () => {
  withTargetView(({ canvas }) => {
    const calls = [];
    const token = makeToken("hud-target", canvas.scene, calls);
    const state = {
      id: "session-current", scene: canvas.scene, actor: { isOwner: true },
      candidates: [token], selected: [], mode: "multi", enteredMulti: true,
      editing: false, settled: false, hovered: null
    };
    const snapshots = [];
    const unsubscribe = TargetManager.subscribeSelection(snapshot => snapshots.push(snapshot));
    const originalToggle = TargetManager._toggleSelectionToken;
    const originalDraw = TargetManager._drawPreview;
    TargetManager._activeSelection = state;
    TargetManager._toggleSelectionToken = (_state, target) => calls.push(["select", target.document.uuid]);
    TargetManager._drawPreview = () => calls.push(["draw"]);
    try {
      TargetManager._notifySelection(state);
      assert.equal(TargetManager.selectSessionTarget("expired-session", token.document.uuid), false);
      assert.equal(TargetManager.selectSessionTarget(state.id, "Scene.scene.Token.missing"), false);
      assert.equal(TargetManager.selectSessionTarget(state.id, token.document.uuid), true);
      assert.equal(TargetManager.hoverSessionTarget(state.id, token.document.uuid), true);
      assert.equal(TargetManager.hoverSessionTarget(state.id, null), true);
      assert.deepEqual(calls, [["select", token.document.uuid], ["draw"], ["draw"]]);
      assert.equal(snapshots[0], null);
      assert.deepEqual(snapshots.at(-1).hovered, null);
    } finally {
      TargetManager._toggleSelectionToken = originalToggle;
      TargetManager._drawPreview = originalDraw;
      TargetManager._activeSelection = null;
      unsubscribe();
    }
  });
});

test("瞄准摘要展示实际动作、费用与手动配置，动态文字不会成为标记", () => {
  withTargetView(() => {
    const previous = globalThis.CONFIG;
    globalThis.CONFIG = { XJZL: { moveTypes: { feint: "虚招" }, damageTypes: {} } };
    game.i18n = { localize: key => key.split(".").at(-1) };
    try {
      const html = TargetManager._settingsMarkup({
        type: "feint", config: { castAction: "reaction", bonusAttack: -2, canCrit: false, manualFeintLevel: 1 },
        choices: { major: "主要动作", reaction: "反应动作" },
        values: { damage: 30, feintValue: 18 }, cost: { mp: 7, rage: 0 },
        check: { defAttr: "<img>" }
      });
      assert.match(html, /value="reaction" selected/);
      for (const value of ["虚招", "damage <b>30", "feintValue <b>18", "mp <b>7", "hit <b>-2", "feintLevel <b>\+1", "noCrit", "&lt;img&gt;"]) {
        assert.ok(html.includes(value), value);
      }
      assert.doesNotMatch(html, /<img>|rage/);
    } finally {
      globalThis.CONFIG = previous;
    }
  });
});

test("多选移除、清空和模式变化同步到侧卡，卡内移动不清除悬停", () => {
  withTargetView(({ canvas }) => {
    const token = makeToken("one", canvas.scene, []);
    const state = { id: "now", scene: canvas.scene, candidates: [token], selected: [token], mode: "multi", hudHovered: token };
    const snapshots = [];
    TargetManager._activeSelection = state;
    const off = TargetManager.subscribeSelection(snapshot => snapshots.push(snapshot));
    try {
      TargetManager._onSelectionPointerMove({ target: { closest: () => ({ dataset: { xjzlTargetSession: "now" } }) } });
      assert.equal(state.hudHovered, token);
      TargetManager._onOverlayAction(state, "remove", token.document.uuid);
      assert.equal(snapshots.at(-1).selected.length, 0);
      TargetManager.selectSessionTarget("now", token.document.uuid);
      assert.equal(snapshots.at(-1).selected.length, 1);
      TargetManager._onOverlayAction(state, "clear");
      assert.equal(snapshots.at(-1).selected.length, 0);
      TargetManager._onOverlayAction(state, "mode");
      assert.equal(snapshots.at(-1).mode, "single");
    } finally {
      off();
      TargetManager._activeSelection = null;
    }
  });
});

test("GM 可沿用原有隐藏 Token 画布选人资格", () => {
  withTargetView(({ canvas }) => {
    const token = makeToken("hidden", canvas.scene, []);
    token.document.hidden = true;
    canvas.tokens.placeables = [token];
    assert.equal(isSelectableTarget(token, canvas.scene), true);
    assert.deepEqual(TargetManager._getCandidates(canvas.scene), [token]);
  });
});

test("配置面板按住 Enter 不会在保存后确认瞄准", () => {
  withTargetView(() => {
    const state = { editing: false, settled: false, shiftCodes: new Set() };
    let confirms = 0;
    const original = {
      active: TargetManager._activeSelection,
      confirm: TargetManager._confirmSelection
    };
    TargetManager._activeSelection = state;
    TargetManager._confirmSelection = () => { confirms += 1; };
    const event = repeat => ({
      key: "Enter", repeat, target: {},
      preventDefault() {}, stopPropagation() {}
    });
    try {
      TargetManager._onSelectionKeyDown(event(true));
      assert.equal(confirms, 0);
      TargetManager._onSelectionKeyDown(event(false));
      assert.equal(confirms, 1);
    } finally {
      TargetManager._activeSelection = original.active;
      TargetManager._confirmSelection = original.confirm;
    }
  });
});

test("瞄准条重绘后动作选择框保持焦点，Enter 不会确认出招", () => {
  withTargetView(() => {
    const previousDocument = globalThis.document;
    const previousI18n = game.i18n;
    const previousActive = TargetManager._activeSelection;
    const originals = {
      settingsMarkup: TargetManager._settingsMarkup,
      notify: TargetManager._notifySelection,
      confirm: TargetManager._confirmSelection
    };
    let confirms = 0;
    let focusOptions = null;
    const previousSelect = { dataset: { castAction: "" } };
    const nextSelect = {
      dataset: { castAction: "" },
      matches(selector) { return selector === "[data-cast-action]" || selector.includes("select"); },
      focus(options) {
        focusOptions = options;
        globalThis.document.activeElement = this;
      }
    };
    const overlay = {
      contains(element) { return element === previousSelect; },
      querySelector(selector) { return selector === "details" ? null : nextSelect; },
      querySelectorAll() { return []; },
      set innerHTML(value) {
        this.html = value;
        globalThis.document.activeElement = null;
      }
    };
    globalThis.document = { activeElement: previousSelect };
    game.i18n = { localize: key => key };
    TargetManager._settingsMarkup = () => '<select data-cast-action></select>';
    TargetManager._notifySelection = () => {};
    TargetManager._confirmSelection = () => { confirms += 1; };
    TargetManager._activeSelection = {
      overlay, selected: [], mode: "multi", enteredMulti: true, settings: () => ({}),
      onConfigure: null, name: "招式", actor: { name: "侠客" }, sourceToken: null,
      range: "", targetInfo: "", descriptionHtml: ""
    };

    try {
      TargetManager._renderSelection(TargetManager._activeSelection);
      assert.deepEqual(focusOptions, { preventScroll: true });
      assert.equal(globalThis.document.activeElement, nextSelect);

      const event = {
        key: "Enter", repeat: false, target: nextSelect,
        preventDefault() {}, stopPropagation() {}
      };
      TargetManager._onSelectionKeyDown(event);
      assert.equal(confirms, 0);
    } finally {
      TargetManager._settingsMarkup = originals.settingsMarkup;
      TargetManager._notifySelection = originals.notify;
      TargetManager._confirmSelection = originals.confirm;
      TargetManager._activeSelection = previousActive;
      globalThis.document = previousDocument;
      game.i18n = previousI18n;
    }
  });
});

test("瞄准中的配置回调暂停输入并在保存后恢复同一会话", async () => {
  await withTargetView(async ({ canvas }) => {
    const state = {
      id: "session-config", scene: canvas.scene, sceneId: "scene", actor: { isOwner: true },
      candidates: [], selected: [], mode: "single", enteredMulti: false, hovered: null,
      shiftCodes: new Set(["ShiftLeft"]), edgeScroll: { x: 1, y: 1 }, settled: false,
      onConfigure: async snapshot => {
        assert.equal(snapshot.phase, "editing");
        return { name: "保存后的招式名", range: "4 格" };
      },
      overlay: { classList: { add() {}, remove() {} } }
    };
    const originals = {
      render: TargetManager._renderSelection,
      draw: TargetManager._drawPreview,
      notify: TargetManager._notifySelection,
      enrich: TargetManager._enrichDescription
    };
    TargetManager._renderSelection = () => {};
    TargetManager._drawPreview = () => {};
    TargetManager._notifySelection = () => {};
    TargetManager._enrichDescription = async value => value;
    try {
      await TargetManager._openSelectionConfiguration(state);
      assert.equal(state.editing, false);
      assert.equal(state.name, "保存后的招式名");
      assert.equal(state.range, "4 格");
      assert.deepEqual([...state.shiftCodes], []);
      assert.deepEqual(state.edgeScroll, { x: 0, y: 0 });
    } finally {
      TargetManager._renderSelection = originals.render;
      TargetManager._drawPreview = originals.draw;
      TargetManager._notifySelection = originals.notify;
      TargetManager._enrichDescription = originals.enrich;
    }
  });
});

test("编辑期间重绘已选连线并清除悬停引导", () => {
  withTargetView(({ canvas }) => {
    const previousI18n = globalThis.game.i18n;
    globalThis.game.i18n = { localize: key => key };
    const source = makeToken("preview-source", canvas.scene, []);
    const selected = makeToken("preview-selected", canvas.scene, []);
    const hovered = makeToken("preview-hovered", canvas.scene, []);
    const state = {
      scene: canvas.scene, sourceToken: source, candidates: [selected, hovered],
      selected: [selected], editing: true, pointer: null, hudHovered: null, hovered,
      publishedHoverUuid: hovered.document.uuid, previewSignature: "",
      preview: { innerHTML: "旧悬停线" }
    };
    const arrows = [];
    const originals = {
      bounds: TargetManager._getScreenBounds,
      arrow: TargetManager._arrowMarkup,
      reticle: TargetManager._reticleMarkup,
      notify: TargetManager._notifySelection
    };
    TargetManager._getScreenBounds = token => ({ x: token.id === source.id ? 0 : 100, y: 0, width: 20, height: 20 });
    TargetManager._arrowMarkup = (_from, _to, pending) => {
      arrows.push(pending);
      return pending ? "hover-arrow" : "selected-arrow";
    };
    TargetManager._reticleMarkup = () => "reticle";
    TargetManager._notifySelection = () => {};
    try {
      TargetManager._drawPreview(state);
      assert.equal(state.hovered, null);
      assert.deepEqual(arrows, [false]);
      assert.match(state.preview.innerHTML, /selected-arrow/);
      assert.doesNotMatch(state.preview.innerHTML, /hover-arrow/);

      state.selected = [];
      state.previewSignature = "";
      TargetManager._drawPreview(state);
      assert.deepEqual(arrows, [false]);
      assert.doesNotMatch(state.preview.innerHTML, /selected-arrow|hover-arrow/);
    } finally {
      TargetManager._getScreenBounds = originals.bounds;
      TargetManager._arrowMarkup = originals.arrow;
      TargetManager._reticleMarkup = originals.reticle;
      TargetManager._notifySelection = originals.notify;
      globalThis.game.i18n = previousI18n;
    }
  });
});

test("会话结束时关闭仍打开的配置窗口", async () => {
  await withTargetView(async () => {
    let closed = 0;
    let resolveEditor;
    const state = {
      id: "session-editor", candidates: [], selected: [], mode: "single", enteredMulti: false,
      editing: false, settled: false, shiftCodes: new Set(), edgeScroll: { x: 0, y: 0 },
      hookHandlers: [], frame: null, refreshFrame: null,
      onConfigure: (_snapshot, { setEditor }) => {
        setEditor({ close: async () => { closed += 1; resolveEditor(null); } });
        return new Promise(resolve => { resolveEditor = resolve; });
      },
      preview: { remove() {} }, backdrop: { remove() {} },
      overlay: { classList: { add() {}, remove() {} }, remove() {} }
    };
    const originals = {
      active: TargetManager._activeSelection,
      render: TargetManager._renderSelection,
      draw: TargetManager._drawPreview,
      notify: TargetManager._notifySelection,
      enrich: TargetManager._enrichDescription
    };
    TargetManager._activeSelection = state;
    TargetManager._renderSelection = () => {};
    TargetManager._drawPreview = () => {};
    TargetManager._notifySelection = () => {};
    TargetManager._enrichDescription = async value => value;
    try {
      const editing = TargetManager._openSelectionConfiguration(state);
      await Promise.resolve();
      await TargetManager._finishSelection(state, null);
      await editing;
      assert.equal(closed, 1);
    } finally {
      TargetManager._activeSelection = originals.active;
      TargetManager._renderSelection = originals.render;
      TargetManager._drawPreview = originals.draw;
      TargetManager._notifySelection = originals.notify;
      TargetManager._enrichDescription = originals.enrich;
    }
  });
});

test("Alt 点选按当前视图命中；无命中不回落，2D 沿用原生悬停", () => {
  withTargetView(({ view, canvas, setActive, setForwarded, setTargetable, setPicked }) => {
    const calls = [];
    const hit = makeToken("hit", canvas.scene, calls);
    const hovered = makeToken("hovered", canvas.scene, calls);
    canvas.tokens.placeables = [hit, hovered];
    canvas.tokens.hover = hovered;
    const event = (target = view.canvas) => ({
      button: 0, altKey: true, target, clientX: 10, clientY: 20,
      preventDefault() {}, stopPropagation() {}
    });

    setPicked(hit);
    TargetManager._onPointerDown(event());
    setPicked(null);
    TargetManager._onPointerDown(event());
    setTargetable(false);
    TargetManager._onPointerDown(event());
    setTargetable(true);
    setForwarded(true);
    TargetManager._onPointerDown(event());
    setActive(false);
    TargetManager._onPointerDown(event());

    assert.deepEqual(calls, [
      ["hit", true, { releaseOthers: false }],
      ["hovered", true, { releaseOthers: false }]
    ]);
  });
});

test("目标选择右键轻点复位当前视图；右拖保留平移，2D 事件继续原生收尾", async () => {
  withTargetView(({ view, events, setActive }) => {
    const resolved = [];
    const makeState = () => ({
      settled: false,
      frame: null,
      hookHandlers: [],
      candidates: [],
      selected: [],
      rightPointer: null,
      rightDragMoved: false,
      resolve: value => resolved.push(value)
    });
    const event = (button, extra = {}) => {
      const flags = { prevented: false, stopped: false };
      return {
        button, buttons: button === 2 ? 2 : 0, clientX: 400, clientY: 300,
        target: view.canvas,
        preventDefault() { flags.prevented = true; },
        stopImmediatePropagation() { flags.stopped = true; },
        stopPropagation() {}, flags, ...extra
      };
    };

    const tap = makeState();
    TargetManager._activeSelection = tap;
    TargetManager._onPointerDown(event(2));
    const pointerUp = event(2, { buttons: 0 });
    TargetManager._onSelectionPointerUp(pointerUp);
    assert.equal(pointerUp.flags.prevented, true);
    assert.equal(pointerUp.flags.stopped, true);
    assert.deepEqual(events, ["cancel"]);
    assert.deepEqual(resolved, [null]);

    const drag = makeState();
    TargetManager._activeSelection = drag;
    TargetManager._onPointerDown(event(2));
    TargetManager._onSelectionPointerMove(event(2, { clientX: 420, clientY: 315 }));
    const dragUp = event(2, { buttons: 0, clientX: 420, clientY: 315 });
    TargetManager._onSelectionPointerUp(dragUp);
    assert.equal(drag.settled, false);
    assert.equal(drag.rightDragMoved, true);
    assert.equal(dragUp.flags.prevented, false);

    const native2d = makeState();
    TargetManager._activeSelection = native2d;
    setActive(false);
    TargetManager._onPointerDown(event(2));
    const nativeUp = event(2, { buttons: 0 });
    TargetManager._onSelectionPointerUp(nativeUp);
    assert.equal(nativeUp.flags.prevented, false);
    assert.equal(native2d.settled, false);
  });
});
