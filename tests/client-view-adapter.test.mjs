import test from "node:test";
import assert from "node:assert/strict";
import {
  createClientViewAdapterApi,
  invokeClientView,
  invokeRegisteredClientView,
  isClientViewActive
} from "../module/utils/client-view-adapter.mjs";

function withViewApi(run, { getAuraVisual = null } = {}) {
  const previousGame = globalThis.game;
  const previousHooks = globalThis.Hooks;
  const events = [];
  globalThis.Hooks = { callAll: (...args) => events.push(args) };
  const api = createClientViewAdapterApi({ getAuraVisual });
  globalThis.game = { xjzl: { api: { viewAdapter: api } } };
  try {
    return run({ api, events });
  } finally {
    globalThis.game = previousGame;
    globalThis.Hooks = previousHooks;
  }
}

test("无视图提供者时系统继续 2D 路径", () => {
  withViewApi(({ api }) => {
    assert.equal(api.version, 1);
    assert.equal(api.invoke("pickToken", 10, 20).status, "unhandled");
    assert.equal(isClientViewActive(), false);
    assert.equal(invokeClientView("pickToken", 10, 20), undefined);
  });
});

test("注册后按能力分派，接管后的空命中仍是已处理结果", () => {
  withViewApi(({ api, events }) => {
    let active = true;
    const provider = {
      version: 1,
      isActive: () => active,
      pickToken: () => null
    };
    const remove = api.registerProvider(provider);
    assert.equal(events.at(-1)[0], "xjzl.viewAdapterProviderChanged");
    assert.equal(isClientViewActive(), true);
    assert.deepEqual(api.invoke("pickToken"), { status: "handled", value: null });
    assert.equal(invokeClientView("pickToken"), null);

    active = false;
    assert.equal(api.invoke("pickToken").status, "unhandled");
    assert.equal(isClientViewActive(), false);
    assert.equal(api.invokeRegistered("pickToken").status, "handled");
    remove();
    assert.equal(api.invokeRegistered("pickToken").status, "unhandled");
  });
});

test("先注销较早注册时，不会在当前提供者卸载后恢复已注销项", () => {
  withViewApi(({ api }) => {
    const first = { version: 1, isActive: () => true, name: "first", getName() { return this.name; } };
    const second = { version: 1, isActive: () => true, name: "second", getName() { return this.name; } };
    const removeFirst = api.registerProvider(first);
    const removeSecond = api.registerProvider(second);
    removeFirst();
    assert.equal(api.invokeRegistered("getName").value, "second");
    removeSecond();
    assert.equal(api.invokeRegistered("getName").status, "unhandled");
    assert.equal(isClientViewActive(), false);
  });
});

test("当前提供者先卸载时恢复仍有效的上一项注册", () => {
  withViewApi(({ api }) => {
    const first = { version: 1, isActive: () => true, name: "first", getName() { return this.name; } };
    const second = { version: 1, isActive: () => true, name: "second", getName() { return this.name; } };
    const removeFirst = api.registerProvider(first);
    const removeSecond = api.registerProvider(second);
    removeSecond();
    assert.equal(api.invokeRegistered("getName").value, "first");
    removeFirst();
    assert.equal(api.invokeRegistered("getName").status, "unhandled");
  });
});

test("数据读取保留系统现有的光环参数入口", () => {
  const visual = { radius: 4, color: 0x40d0c0 };
  withViewApi(({ api }) => assert.equal(api.data.getAuraVisual("region-1"), visual), {
    getAuraVisual: () => visual
  });
});

test("视觉偏好通知以通用接口事件广播能力名和布尔状态", () => {
  withViewApi(({ api, events }) => {
    assert.equal(api.notifyVisualSettingChanged("ultimateRecoil", false), true);
    assert.deepEqual(events.at(-1), ["xjzl.viewAdapterVisualSettingChanged", "ultimateRecoil", false]);
    assert.equal(api.notifyVisualSettingChanged("ultimateRecoil", true), true);
    assert.deepEqual(events.at(-1), ["xjzl.viewAdapterVisualSettingChanged", "ultimateRecoil", true]);
    assert.equal(api.notifyVisualSettingChanged("", false), false);
  });
});

test("异常与无效版本不会污染调用方", () => {
  withViewApi(({ api }) => {
    assert.throws(() => api.registerProvider({ version: 2, isActive: () => true }), /version 1/);
    const warn = console.warn;
    console.warn = () => {};
    try {
      api.registerProvider({ version: 1, isActive: () => true, fail() { throw new Error("provider failure"); } });
      assert.equal(api.invoke("fail").status, "error");
    } finally {
      console.warn = warn;
    }
  });
});
