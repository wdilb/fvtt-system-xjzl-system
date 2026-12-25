import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("源码和模板中静态声明的中文键均已定义", () => {
  const root = new URL("../", import.meta.url);
  const language = JSON.parse(readFileSync(new URL("lang/zh-cn.json", root), "utf8"));
  const files = ["xjzl-system.mjs"];
  for (const directory of ["module", "templates"]) {
    for (const file of readdirSync(new URL(directory + "/", root), { recursive: true })) {
      if (/\.(mjs|hbs)$/.test(file)) files.push(directory + "/" + file.replaceAll("\\", "/"));
    }
  }
  const missing = [];
  for (const file of files) {
    const source = readFileSync(new URL(file, root), "utf8");
    for (const line of source.split("\n")) {
      if (line.trimStart().startsWith("//")) continue;
      for (const match of line.matchAll(/(?<!Symbol\()["'](XJZL\.\w+(?:\.\w+)*)["']/g)) {
        const key = match[1];
        if (key.split(".").reduce((obj, k) => obj?.[k], language) == null) missing.push({ file, key });
      }
    }
  }
  assert.deepEqual(missing, []);
});
