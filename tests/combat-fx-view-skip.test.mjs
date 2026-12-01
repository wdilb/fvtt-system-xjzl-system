import test from "node:test";
import assert from "node:assert/strict";
import { renderHitEffect } from "../module/managers/combat-fx-manager.mjs";
import { createClientViewAdapterApi } from "../module/utils/client-view-adapter.mjs";

test("2.5D 提供者主动跳过受击效果时不准备素材也不落入 2D", async () => {
  const previous = {
    game: globalThis.game,
    canvas: globalThis.canvas,
    fromUuid: globalThis.fromUuid,
    document: globalThis.document
  };
  const scene = { id: "scene-hit-skip" };
  const token = {
    renderable: true,
    visible: true,
    destroyed: false,
    document: { id: "token-hit-skip", parent: scene },
    center: { x: 10, y: 20 }
  };
  let playCalls = 0;
  let materialCalls = 0;
  const adapter = createClientViewAdapterApi();
  adapter.registerProvider({
    version: 1,
    isActive: () => true,
    getHitEffectMode: () => "skip",
    playHitEffect: () => { playCalls++; return false; }
  });
  globalThis.game = {
    user: { isGM: true },
    settings: { get: () => true },
    xjzl: { api: { viewAdapter: adapter } }
  };
  globalThis.canvas = { ready: true, scene };
  globalThis.fromUuid = async () => ({ parent: scene, object: token });
  globalThis.document = { createElement: () => { materialCalls++; throw new Error("hit materials must not be prepared"); } };

  try {
    await renderHitEffect({ eventId: "hit-skip-regression", tokenUuid: "Scene.scene-hit-skip.Token.token-hit-skip", kind: "impact" });
    assert.equal(playCalls, 0);
    assert.equal(materialCalls, 0);
  } finally {
    globalThis.game = previous.game;
    globalThis.canvas = previous.canvas;
    globalThis.fromUuid = previous.fromUuid;
    globalThis.document = previous.document;
  }
});


test("2.5D 受击绘制失败后不回退到后台 2D", async () => {
  const previous = {
    game: globalThis.game,
    canvas: globalThis.canvas,
    fromUuid: globalThis.fromUuid,
    document: globalThis.document,
    foundry: globalThis.foundry,
    PIXI: globalThis.PIXI,
    warn: console.warn
  };
  const scene = { id: "scene-hit-render-failure" };
  const mesh = { destroyed: false, x: 0, y: 0, scale: { x: 1, y: 1 }, angle: 0, tint: 0xFFFFFF };
  const token = {
    renderable: true,
    visible: true,
    destroyed: false,
    document: { id: "token-hit-render-failure", parent: scene },
    center: { x: 10, y: 20 },
    mesh,
    w: 100,
    h: 100
  };
  let playCalls = 0;
  let nativeAnimationCalls = 0;
  let tickerAdds = 0;
  const adapter = createClientViewAdapterApi();
  adapter.registerProvider({
    version: 1,
    isActive: () => true,
    getHitEffectMode: () => "view",
    playHitEffect: () => {
      playCalls++;
      throw new Error("simulated Diorama drawing failure");
    }
  });
  globalThis.game = {
    user: { isGM: true },
    settings: { get: () => true },
    xjzl: { api: { viewAdapter: adapter } }
  };
  globalThis.canvas = {
    ready: true,
    scene,
    photosensitiveMode: true,
    app: { ticker: { add() { tickerAdds++; }, remove() {} } }
  };
  const context = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    stroke() {}, fill() {}, setLineDash() {}, fillRect() {}, arc() {},
    createRadialGradient() { return { addColorStop() {} }; }
  };
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => context }) };
  globalThis.fromUuid = async () => ({ parent: scene, object: token });
  globalThis.foundry = {
    canvas: { animation: { CanvasAnimation: {
      animate() { nativeAnimationCalls++; return Promise.resolve(); },
      terminateAnimation() {}
    } } }
  };
  globalThis.PIXI = { UPDATE_PRIORITY: { HIGH: 50, OBJECTS: 25 } };
  console.warn = () => {};

  try {
    await renderHitEffect({
      eventId: "hit-view-render-failure-regression",
      tokenUuid: "Scene.scene-hit-render-failure.Token.token-hit-render-failure",
      kind: "impact"
    });
    assert.equal(playCalls, 1, "系统应尝试一次由活动视图负责的受击绘制");
    assert.equal(nativeAnimationCalls, 0, "视图绘制失败时不得回退到后台 2D Token 动画");
    assert.equal(tickerAdds, 0, "视图绘制失败时不得接入 2D 画布 ticker");
  } finally {
    globalThis.game = previous.game;
    globalThis.canvas = previous.canvas;
    globalThis.fromUuid = previous.fromUuid;
    globalThis.document = previous.document;
    globalThis.foundry = previous.foundry;
    globalThis.PIXI = previous.PIXI;
    console.warn = previous.warn;
  }
});
