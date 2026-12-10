import test from "node:test";
import assert from "node:assert/strict";

import { queueActionEffect, renderActionEffect, stopAllActionEffects } from "../module/managers/action-fx-manager.mjs";
import { queueUltimateEffect, renderUltimateEffect, stopAllUltimateEffects } from "../module/managers/ultimate-fx-manager.mjs";
import { createClientViewAdapterApi } from "../module/utils/client-view-adapter.mjs";

function restoreGlobals(snapshot) {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
}

test("queueActionEffect 隔离 Socket 异常并正确封装目标 UUID", async () => {
  const prev = {
    canvas: globalThis.canvas,
    game: globalThis.game,
    foundry: globalThis.foundry,
    error: console.error
  };
  const scene = { id: "scene-act-1" };
  const actor = {
    uuid: "Actor.a1",
    type: "character",
    isToken: false,
    getActiveTokens: () => [
      { controlled: false, renderable: true, document: { uuid: "Scene.scene-act-1.Token.t1", parent: scene } },
      { controlled: true, renderable: true, document: { uuid: "Scene.scene-act-1.Token.t2", parent: scene } }
    ]
  };
  const sent = [];
  const socket = {
    executeForEveryone(name, payload) {
      sent.push({ name, payload });
      return Promise.reject(new Error("network simulated error"));
    }
  };

  globalThis.canvas = { ready: true, scene };
  globalThis.game = { time: { serverTime: 123456 } };
  globalThis.foundry = { utils: { randomID: () => "evt-act-1" } };
  console.error = () => {};

  try {
    queueActionEffect(actor, {
      kind: "attack",
      moveType: "real",
      moveName: "横扫千军",
      targets: [
        { document: { uuid: "Scene.scene-act-1.Token.tgt1" } },
        { document: { uuid: "Scene.scene-act-1.Token.tgt1" } },
        { uuid: "Scene.scene-act-1.Token.tgt2" }
      ]
    }, socket);

    await Promise.resolve();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].name, "playActionEffect");
    assert.equal(sent[0].payload.tokenUuid, "Scene.scene-act-1.Token.t2");
    assert.deepEqual(sent[0].payload.targetTokenUuids, [
      "Scene.scene-act-1.Token.tgt1",
      "Scene.scene-act-1.Token.tgt2"
    ]);
    assert.equal(sent[0].payload.kind, "attack");

    // container 类型与未就绪画布应安全跳过
    queueActionEffect({ type: "container" }, { kind: "cast" }, socket);
    assert.equal(sent.length, 1);
  } finally {
    restoreGlobals({ canvas: prev.canvas, game: prev.game, foundry: prev.foundry });
    console.error = prev.error;
  }
});

test("renderActionEffect 校验场景一致性、2D 跳过、去重与视图异常隔离", async () => {
  const prev = {
    canvas: globalThis.canvas,
    game: globalThis.game,
    fromUuid: globalThis.fromUuid,
    error: console.error
  };
  const scene = { id: "scene-act-2" };
  const caster = {
    renderable: true,
    visible: true,
    destroyed: false,
    document: { id: "c1", parent: scene }
  };
  const target = {
    renderable: true,
    visible: true,
    destroyed: false,
    document: { id: "t1", parent: scene }
  };
  const otherSceneTarget = {
    renderable: true,
    visible: true,
    destroyed: false,
    document: { id: "t2", parent: { id: "other-scene" } }
  };

  let viewActive = false;
  let fromUuidCalls = 0;
  let stopCalls = 0;
  const received = [];

  const adapter = createClientViewAdapterApi();
  adapter.registerProvider({
    version: 1,
    isActive: () => viewActive,
    playActionEffect: spec => {
      received.push(spec);
      if (spec.moveName === "boom") throw new Error("simulated view failure");
    },
    stopActionEffects: () => { stopCalls++; }
  });

  globalThis.canvas = { ready: true, scene, photosensitiveMode: false };
  globalThis.game = {
    user: { isGM: true },
    xjzl: { api: { viewAdapter: adapter } }
  };
  globalThis.fromUuid = async uuid => {
    fromUuidCalls++;
    if (uuid === "caster") return { parent: scene, object: caster };
    if (uuid === "target") return { parent: scene, object: target };
    if (uuid === "other") return { parent: otherSceneTarget.document.parent, object: otherSceneTarget };
    return null;
  };
  console.error = () => {};

  try {
    // 1. 2D 模式下直接跳过且不触发 fromUuid
    await renderActionEffect({
      eventId: "e-2d-skip",
      sceneId: scene.id,
      tokenUuid: "caster",
      targetTokenUuids: ["target"],
      kind: "attack"
    });
    assert.equal(fromUuidCalls, 0);
    assert.equal(received.length, 0);

    // 2. 开启 2.5D 视图后正常分派并过滤跨场景目标
    viewActive = true;
    await renderActionEffect({
      eventId: "e-3d-ok",
      sceneId: scene.id,
      tokenUuid: "caster",
      targetTokenUuids: ["target", "other"],
      kind: "cast",
      moveName: "真气护体"
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].kind, "cast");
    assert.equal(received[0].token, caster);
    assert.deepEqual(received[0].targetTokens, [target]);

    // 3. 同 eventId 去重
    await renderActionEffect({
      eventId: "e-3d-ok",
      sceneId: scene.id,
      tokenUuid: "caster",
      kind: "cast"
    });
    assert.equal(received.length, 1);

    // 4. 不同场景过滤
    await renderActionEffect({
      eventId: "e-wrong-scene",
      sceneId: "other-scene",
      tokenUuid: "caster",
      kind: "attack"
    });
    assert.equal(received.length, 1);

    // 5. 视图回调抛错不向上冒泡
    await renderActionEffect({
      eventId: "e-err-isolated",
      sceneId: scene.id,
      tokenUuid: "caster",
      kind: "attack",
      moveName: "boom"
    });
    assert.equal(received.length, 2);

    // 6. stopAllActionEffects 在视图关闭后也能通知清理
    viewActive = false;
    stopAllActionEffects();
    assert.equal(stopCalls, 1);
  } finally {
    restoreGlobals({ canvas: prev.canvas, game: prev.game, fromUuid: prev.fromUuid });
    console.error = prev.error;
  }
});

test("ultimate-fx-manager 在视图接管返回 true 时跳过全屏演出，返回 false 时保留回退", async () => {
  const prev = {
    canvas: globalThis.canvas,
    game: globalThis.game,
    fromUuid: globalThis.fromUuid,
    foundry: globalThis.foundry,
    document: globalThis.document,
    error: console.error
  };
  const scene = { id: "scene-ult-1" };
  const actor = { uuid: "Actor.ult1", type: "character", isToken: false, getActiveTokens: () => [] };
  const caster = {
    renderable: true,
    visible: true,
    destroyed: false,
    actor,
    document: { id: "uc1", uuid: "Scene.scene-ult-1.Token.uc1", parent: scene }
  };
  actor.getActiveTokens = () => [caster];
  const target = {
    renderable: true,
    visible: true,
    destroyed: false,
    document: { id: "ut1", uuid: "Scene.scene-ult-1.Token.ut1", parent: scene }
  };

  let handleResult = true;
  let viewActive = true;
  let stopUltCalls = 0;
  let domCreations = 0;
  let fromUuidCalls = 0;
  const ultSpecs = [];
  const sentUlt = [];

  const adapter = createClientViewAdapterApi();
  adapter.registerProvider({
    version: 1,
    isActive: () => viewActive,
    playUltimateEffect: spec => {
      ultSpecs.push(spec);
      return handleResult;
    },
    stopUltimateEffects: () => { stopUltCalls++; }
  });

  globalThis.canvas = { ready: true, scene, photosensitiveMode: false };
  globalThis.game = {
    user: { isGM: true },
    time: { serverTime: 2000 },
    settings: { get: () => true },
    xjzl: { api: { viewAdapter: adapter } }
  };
  globalThis.foundry = { utils: { randomID: () => "ult-evt-1" } };
  globalThis.fromUuid = async uuid => {
    fromUuidCalls++;
    if (uuid === caster.document.uuid) return { parent: scene, object: caster };
    if (uuid === target.document.uuid) return { parent: scene, object: target };
    return null;
  };
  globalThis.document = {
    createElement: () => {
      domCreations++;
      throw new Error("fullscreen UltimatePresentation constructed");
    }
  };
  console.error = () => {};

  try {
    queueUltimateEffect(actor, { isUltimate: true, name: "降龙十八掌" }, {
      executeForEveryone: (name, payload) => {
        sentUlt.push({ name, payload });
        return Promise.resolve();
      }
    }, { targets: [target] });

    assert.equal(sentUlt.length, 1);
    assert.deepEqual(sentUlt[0].payload.targetTokenUuids, [target.document.uuid]);

    // 0. 2D 视图（isClientViewActive === false）下只解析施放者，不解析目标 UUID
    viewActive = false;
    renderUltimateEffect({
      ...sentUlt[0].payload,
      eventId: "ult-evt-2d"
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fromUuidCalls, 1, "2D 视图下不得额外解析 targetTokenUuids");
    assert.equal(ultSpecs.length, 0);
    assert.equal(domCreations, 1);

    // 0.5 旧版 2.5D 提供者（已激活但缺少 playUltimateEffect 能力）同样跳过目标 UUID 解析直接回退全屏
    const legacyApi = createClientViewAdapterApi();
    legacyApi.registerProvider({ version: 1, isActive: () => true });
    globalThis.game.xjzl.api.viewAdapter = legacyApi;
    renderUltimateEffect({
      ...sentUlt[0].payload,
      eventId: "ult-evt-legacy-provider"
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fromUuidCalls, 2, "缺少 playUltimateEffect 能力的旧提供者不得额外解析 targetTokenUuids");
    assert.equal(domCreations, 2);
    globalThis.game.xjzl.api.viewAdapter = adapter;

    // 1. viewAdapter 返回 true -> 接管并跳过全屏 UltimatePresentation（无 DOM 创建）
    viewActive = true;
    handleResult = true;
    renderUltimateEffect(sentUlt[0].payload);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(ultSpecs.length, 1);
    assert.equal(ultSpecs[0].moveName, "降龙十八掌");
    assert.deepEqual(ultSpecs[0].targetTokens, [target]);
    assert.equal(domCreations, 2);

    // 2. viewAdapter 返回 false -> 回退创建系统全屏 UltimatePresentation
    handleResult = false;
    renderUltimateEffect({
      ...sentUlt[0].payload,
      eventId: "ult-evt-fallback"
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(ultSpecs.length, 2);
    assert.equal(domCreations, 3);

    // 3. viewAdapter 返回 rejected Promise -> 隔离拒绝并回退系统全屏（不得中断队列或丢失演出）
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const rejectApi = createClientViewAdapterApi();
      rejectApi.registerProvider({
        version: 1,
        isActive: () => true,
        playUltimateEffect: () => Promise.reject(new Error("async takeover rejected"))
      });
      globalThis.game.xjzl.api.viewAdapter = rejectApi;
      renderUltimateEffect({
        ...sentUlt[0].payload,
        eventId: "ult-evt-rejected"
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(domCreations, 4, "异步接管被拒时应回退创建系统全屏演出");
    } finally {
      console.warn = origWarn;
      globalThis.game.xjzl.api.viewAdapter = adapter;
    }

    stopAllUltimateEffects();
    assert.ok(stopUltCalls >= 1);
  } finally {
    stopAllUltimateEffects();
    restoreGlobals({
      canvas: prev.canvas,
      game: prev.game,
      fromUuid: prev.fromUuid,
      foundry: prev.foundry,
      document: prev.document
    });
    console.error = prev.error;
  }
});
