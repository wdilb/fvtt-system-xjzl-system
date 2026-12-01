import test from "node:test";
import assert from "node:assert/strict";
import { TargetManager } from "../module/managers/target-manager.mjs";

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
    actor: { type: "character" },
    document: { id, parent: scene },
    setTarget(value, options) { calls.push([id, value, options]); }
  };
}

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
