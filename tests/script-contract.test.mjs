import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { getDatabaseOperation, inheritResourceChain, serializeResourceContext } from "../module/utils/resource-context.mjs";

globalThis.foundry = { data: { fields: {} } };
const { SCRIPT_TRIGGERS, TRIGGER_CHOICES } = await import("../module/data/common.mjs");
const { captureActionContext, resolveScriptSource } = await import("../module/utils/script-execution.mjs");

test("触发器、编辑器、中文标签与脚本手册一一对应", () => {
  const manual = readFileSync(new URL("../docs/SCRIPT_ENGINE.md", import.meta.url), "utf8");
  const language = JSON.parse(readFileSync(new URL("../lang/zh-cn.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(TRIGGER_CHOICES).sort(), Object.values(SCRIPT_TRIGGERS).sort());
  for (const [trigger, key] of Object.entries(TRIGGER_CHOICES)) {
    assert.ok(manual.includes("### `" + trigger + "`"), trigger);
    assert.ok(key.split(".").reduce((obj, k) => obj?.[k], language), key);
  }
});

test("被动来源与主动动作分离，AE 继续兼容 thisItem", () => {
  globalThis.Item = class {};
  globalThis.ActiveEffect = class {};
  const item = new Item();
  const effect = new ActiveEffect();
  const move = { id: 1 };
  assert.equal(captureActionContext("passive", { item, move }), null);
  assert.deepEqual(captureActionContext("hit_once", { item, move }), { item, move, source: "move" });
  assert.deepEqual(resolveScriptSource(effect, item), { thisItem: effect, thisEffect: effect });
  assert.equal(resolveScriptSource(move, item).thisItem, item);
});

test("虚拟物品保留，文档按 UUID 传递，只继承连锁元数据", () => {
  const item = { type: "basic" };
  const context = inheritResourceChain({ item, attacker: { uuid: "Actor.a" } }, { chainId: "id", depth: 2, changes: [1] });
  const data = serializeResourceContext(context);
  assert.equal(data.item, item);
  assert.equal(data.attackerUuid, "Actor.a");
  assert.equal(data.depth, 3);
  assert.equal(data.changes, undefined);
  const operation = { diff: false };
  assert.equal(getDatabaseOperation(operation), operation);
  assert.deepEqual(getDatabaseOperation({ ...operation, xjzlResourceContext: context, xjzlResourceDelta: true }), operation);
});

test("合集内嵌触发脚本和脚本宏符合对应的同步或异步语法", () => {
  const base = new URL("../data/", import.meta.url);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  for (const file of readdirSync(base, { recursive: true })) {
    if (!file.endsWith(".json")) continue;
    const path = file.replaceAll("\\", "/");
    const data = JSON.parse(readFileSync(new URL(path, base), "utf8"));
    function check(entry, location) {
      if (!entry || typeof entry !== "object") return;
      if (entry.trigger && typeof entry.script === "string") {
        assert.ok(Object.hasOwn(TRIGGER_CHOICES, entry.trigger), location);
        let script = entry.script;
        // 春雨加值是施加时替换数值的 AE 模板，按生成脚本的实际占位符校验。
        if (path === "wuxue/baicaoge.json" && entry.label === "春雨加值") {
          const book = data.find(book => book.name === "春雨润物诀");
          const source = book.system.moves.flatMap(move => move.scripts ?? []).find(script => script.label === "施加春雨");
          assert.match(source.script, /replaceAll\("%VAL%",\s*snapshotVal\)/);
          script = script.replaceAll("%VAL%", "3");
        }
        const Compile = ["passive", "calc"].includes(entry.trigger) ? Function : AsyncFunction;
        assert.doesNotThrow(() => new Compile(script), location);
      }
      if (entry.type === "script" && typeof entry.command === "string") {
        assert.doesNotThrow(() => new AsyncFunction(entry.command), location);
      }
      for (const [key, child] of Object.entries(entry)) check(child, location + "." + key);
    }
    check(data, path);
  }
});
