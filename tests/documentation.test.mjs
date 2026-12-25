import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = file => readFileSync(new URL(file, root), "utf8").replaceAll("\r\n", "\n");
const manual = read("docs/SCRIPT_ENGINE.md");

test("脚本手册逐项覆盖可选触发器，并标明同步和异步", async () => {
  globalThis.foundry = { data: { fields: {} } };
  const { SCRIPT_TRIGGERS, TRIGGER_CHOICES } = await import("../module/data/common.mjs");
  const sections = [...manual.matchAll(/^### `(\w+)`（(同步|异步)/gm)];
  assert.deepEqual(sections.map(m => m[1]).sort(), Object.values(SCRIPT_TRIGGERS).sort());
  for (const [, name, timing] of sections) {
    assert.ok(TRIGGER_CHOICES[name], name);
    assert.equal(timing, ["passive", "calc"].includes(name) ? "同步" : "异步", name);
  }
});

test("脚本手册示例可解析，编译检查不执行示例", () => {
  const AsyncFunction = (async () => {}).constructor;
  const snippets = [...manual.matchAll(/^`{3}(js|javascript|json)\n([\s\S]*?)^`{3}/gm)];
  assert.ok(snippets.length > 0);
  for (const match of snippets) {
    const line = manual.slice(0, match.index).split("\n").length;
    assert.doesNotThrow(() => {
      if (match[1] !== "json") return new AsyncFunction(match[2]);
      const entry = JSON.parse(match[2]);
      if (typeof entry.script === "string") new AsyncFunction(entry.script);
    }, "脚本手册第 " + line + " 行");
  }
});

test("README 与文档的相对链接指向已有文件和标题", () => {
  const files = ["README.md", ...readdirSync(new URL("docs/", root)).filter(f => f.endsWith(".md")).map(f => "docs/" + f)];
  for (const file of files) {
    for (const [, path] of read(file).matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^[a-z]+:/i.test(path)) continue;
      const url = new URL(path, new URL(file, root));
      assert.ok(existsSync(url), file + " → " + path);
      if (!url.hash) continue;
      const headings = [...readFileSync(url, "utf8").matchAll(/^#+ (.+)$/gm)];
      const ids = headings.map(m => m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-"));
      assert.ok(ids.includes(decodeURIComponent(url.hash.slice(1))), file + " → " + path);
    }
  }
});
