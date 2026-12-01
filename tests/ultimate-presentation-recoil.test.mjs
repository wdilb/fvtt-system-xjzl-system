import test from "node:test";
import assert from "node:assert/strict";
import { resolveUltimateRecoilTargets, UltimatePresentation } from "../module/animations/ultimate-presentation.mjs";

test("绝招反冲区分普通 2D 回退与已接管视图的关闭状态", () => {
  const board = { name: "board" };
  const surface = { name: "surface" };
  const stage = { name: "stage" };
  assert.deepEqual(resolveUltimateRecoilTargets({ viewActive: false, board, surface }), [board, surface]);
  assert.deepEqual(resolveUltimateRecoilTargets({ viewActive: true, stageElements: [], board, surface }), []);
  assert.deepEqual(resolveUltimateRecoilTargets({ viewActive: true, stageElements: [stage], board, surface }), [stage, surface]);
});

test("关闭绝招反冲时取消并清空当前动画句柄", () => {
  const cancelled = [];
  const presentation = Object.create(UltimatePresentation.prototype);
  presentation.recoil = [
    { cancel: () => cancelled.push("board") },
    { cancel: () => cancelled.push("surface") }
  ];

  presentation.cancelRecoil();

  assert.deepEqual(cancelled, ["board", "surface"]);
  assert.deepEqual(presentation.recoil, []);
});

test("关闭客户端视图反冲只取消由接管视图启动的反冲", () => {
  const previousGame = globalThis.game;
  const target = {animate: () => ({pause() {}, cancel() {}})};
  const surface = {animate: () => ({pause() {}, cancel() {}})};
  const makePresentation = () => {
    const presentation = Object.create(UltimatePresentation.prototype);
    presentation.reduced = false;
    presentation.preset = {id: "stars", duration: 100};
    presentation.beats = [];
    presentation.unit = 1;
    presentation.surface = surface;
    presentation.board = {animate: () => ({pause() {}, cancel() {}})};
    presentation.recoil = [];
    return presentation;
  };

  try {
    const ordinary = makePresentation();
    globalThis.game = {};
    ordinary.startRecoil();
    assert.equal(ordinary.recoilSource, "2d");
    assert.equal(ordinary.cancelClientViewRecoil(), false);
    assert.equal(ordinary.recoil.length, 2, "关闭客户端视图反冲不得取消普通 2D 反冲");

    const clientView = makePresentation();
    globalThis.game = {
      xjzl: {api: {viewAdapter: {
        version: 1,
        isActive: () => true,
        invoke: capability => capability === "getUltimateRecoilElements"
          ? {status: "handled", value: [target]}
          : {status: "unhandled"}
      }}}
    };
    clientView.startRecoil();
    assert.equal(clientView.recoilSource, "client-view");
    assert.equal(clientView.cancelClientViewRecoil(), true);
    assert.deepEqual(clientView.recoil, []);
    assert.equal(clientView.recoilSource, null);
  } finally {
    if (previousGame === undefined) delete globalThis.game;
    else globalThis.game = previousGame;
  }
});
