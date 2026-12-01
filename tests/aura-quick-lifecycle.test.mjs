import test from "node:test";
import assert from "node:assert/strict";
import { createClientViewAdapterApi } from "../module/utils/client-view-adapter.mjs";

test("视图暂时失活后按 Esc 清除固定光环预览并返回 null", async () => {
  const names = ["foundry", "CONFIG", "Hooks", "PIXI", "canvas", "window", "ui", "game"];
  const previous = new Map(names.map(name => [name, globalThis[name]]));
  const hooks = new Map();
  const stageListeners = new Map();
  const windowListeners = new Map();
  const previewCalls = [];
  let viewActive = true;
  let destroyed = false;

  class Graphics {
    clear() {}
    beginFill() {}
    drawCircle() {}
    endFill() {}
    lineStyle() {}
    moveTo() {}
    lineTo() {}
    destroy() { destroyed = true; }
  }

  globalThis.foundry = {
    applications: {
      api: {
        ApplicationV2: class {},
        HandlebarsApplicationMixin: Base => class extends Base {}
      }
    }
  };
  globalThis.CONFIG = {Region: {objectClass: class {}}};
  globalThis.Hooks = {
    on(name, callback) {
      if (!hooks.has(name)) hooks.set(name, []);
      hooks.get(name).push(callback);
    }
  };
  globalThis.PIXI = {Graphics};
  globalThis.canvas = {
    scene: {grid: {isGridless: false, getOffset: () => ({}), getCenterPoint: () => ({x: 50, y: 50})}},
    dimensions: {size: 100},
    regions: {addChild() {}},
    stage: {
      toLocal(point) { return point; },
      on(name, callback) {
        if (!stageListeners.has(name)) stageListeners.set(name, new Set());
        stageListeners.get(name).add(callback);
      },
      off(name, callback) { stageListeners.get(name)?.delete(callback); }
    }
  };
  globalThis.window = {
    addEventListener(name, callback) {
      if (!windowListeners.has(name)) windowListeners.set(name, new Set());
      windowListeners.get(name).add(callback);
    },
    removeEventListener(name, callback) { windowListeners.get(name)?.delete(callback); }
  };
  globalThis.ui = {notifications: {info() {}}};
  const viewAdapter = createClientViewAdapterApi();
  viewAdapter.registerProvider({
    version: 1,
    isActive: () => viewActive,
    setAuraPlacementPreview: preview => previewCalls.push(preview)
  });
  globalThis.game = {i18n: {localize: key => key}, xjzl: {api: {viewAdapter}}};

  try {
    const auraQuick = await import("../module/region/xjzl-aura-quick.mjs?canvas-teardown=" + Date.now());
    auraQuick.registerAuraQuick();
    const pending = auraQuick.placeAura({radius: 2});
    assert.equal(stageListeners.get("pointermove")?.size, 1);
    assert.equal(stageListeners.get("pointerdown")?.size, 2);
    assert.equal(windowListeners.get("keydown")?.size, 1);

    for (const callback of stageListeners.get("pointermove") ?? []) callback({global: {x: 50, y: 50}});
    assert.deepEqual(previewCalls, [{x: 50, y: 50, radiusPx: 200, color: "#40d0c0"}]);
    viewActive = false;
    assert.equal(viewAdapter.invoke("setAuraPlacementPreview", null).status, "unhandled");
    for (const callback of windowListeners.get("keydown") ?? []) callback({key: "Escape"});

    const result = await Promise.race([
      pending.then(value => ({settled: true, value})),
      new Promise(resolve => setTimeout(() => resolve({settled: false}), 30))
    ]);
    assert.deepEqual(result, {settled: true, value: null});
    assert.equal(previewCalls.at(-1), null, "视图失活时仍应收到清除预览调用");
    assert.equal(stageListeners.get("pointermove")?.size, 0);
    assert.equal(stageListeners.get("pointerdown")?.size, 0);
    assert.equal(windowListeners.get("keydown")?.size, 0);
    assert.equal(destroyed, true);

    const teardownPending = auraQuick.placeAura({radius: 2});
    for (const callback of hooks.get("canvasTearDown") ?? []) callback();
    assert.equal(await teardownPending, null, "画布卸载也应结束等待中的选点 Promise");
  } finally {
    for (const name of names) {
      if (previous.get(name) === undefined) delete globalThis[name];
      else globalThis[name] = previous.get(name);
    }
  }
});
