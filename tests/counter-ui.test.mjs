import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SourceTextModule, SyntheticModule } from "node:vm";

import {
  addArrayItemAtPath,
  addObjectPropertyAtPath,
  buildCounterSnapshotMap,
  computeCounterDiffIds,
  deleteNodeAtPath,
  filterAndSortCounters,
  formatCounterValueSummary,
  formatSourceRichTextForTooltip,
  isCounterAtInitial,
  isCounterNonZero,
  isFoundryUuidLike,
  moveArrayItemAtPath,
  parseChoicesFromRows,
  parseFieldLabelsFromRows,
  parseNumberInput,
  preparePanelRows,
  prepareQuickbarItems,
  resolveCounterSourceTooltipInfo,
  setValueAtPath,
  shouldShowInQuickbar,
  toCounterViewModel,
  validateCustomCounterSpec
} from "../module/utils/counter-ui-utils.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function makeSampleRecords() {
  return [
    {
      id: "a_axe",
      key: "weapon_hunshifu_count",
      scope: "actor",
      custom: false,
      name: "连击蓄劲",
      type: "number",
      value: 2,
      initial: 0,
      min: 0,
      max: 3,
      reset: "turnStart",
      display: "pinned",
      source: { name: "混世斧", icon: "icons/weapons/axes/axe.svg", uuid: "Item.axe0000000000001" }
    },
    {
      id: "a_pill",
      key: "consumed_jinyinhua_count",
      scope: "actor",
      custom: false,
      name: "金银花次数",
      type: "number",
      value: 3,
      initial: 0,
      reset: "manual",
      display: "panel",
      source: { name: "金银花" }
    },
    {
      id: "a_lotus",
      key: "neigong_lianhualuo_first",
      scope: "actor",
      custom: false,
      name: "莲花落首击",
      type: "boolean",
      value: false,
      initial: false,
      reset: "combatStart",
      display: "nonzero",
      source: { name: "莲花落" }
    },
    {
      id: "a_weather",
      key: "wuxue_fuyu_weather",
      scope: "actor",
      custom: false,
      name: "浮雨天气",
      type: "select",
      value: "rain",
      initial: null,
      choices: { sunny: "晴", rain: "雨" },
      reset: "turnEnd",
      display: "nonzero",
      source: { name: "潮起潮落" }
    },
    {
      id: "c_favor1",
      key: "c_favor1",
      scope: "actor",
      custom: true,
      name: "人情债",
      type: "string",
      value: "",
      initial: "",
      reset: "manual",
      display: "nonzero"
    },
    {
      id: "c_list1",
      key: "c_list1",
      scope: "actor",
      custom: true,
      name: "待办清单",
      type: "array",
      value: ["买酒", "买酒", "送信"],
      initial: [],
      itemType: "string",
      reset: "manual",
      display: "pinned"
    },
    {
      id: "c_obj1",
      key: "c_obj1",
      scope: "actor",
      custom: true,
      name: "机关状态",
      type: "object",
      value: {},
      initial: {},
      fieldLabels: { phase: "阶段" },
      reset: "manual",
      display: "nonzero"
    }
  ];
}

test("可见性规则：pinned 始终显示，panel 仅面板，nonzero 覆盖六种类型", () => {
  assert.equal(isCounterNonZero({ type: "number", value: 0 }), false);
  assert.equal(isCounterNonZero({ type: "number", value: -1 }), true);
  assert.equal(isCounterNonZero({ type: "number", value: 0.5 }), true);

  assert.equal(isCounterNonZero({ type: "boolean", value: false }), false);
  assert.equal(isCounterNonZero({ type: "boolean", value: true }), true);

  assert.equal(isCounterNonZero({ type: "string", value: "" }), false);
  assert.equal(isCounterNonZero({ type: "string", value: "剑意" }), true);

  assert.equal(isCounterNonZero({ type: "select", value: null }), false);
  assert.equal(isCounterNonZero({ type: "select", value: "" }), false);
  assert.equal(isCounterNonZero({ type: "select", value: "yin" }), true);

  assert.equal(isCounterNonZero({ type: "array", value: [] }), false);
  assert.equal(isCounterNonZero({ type: "array", value: ["a"] }), true);

  assert.equal(isCounterNonZero({ type: "object", value: {} }), false);
  assert.equal(isCounterNonZero({ type: "object", value: { a: 1 } }), true);

  assert.equal(shouldShowInQuickbar({ type: "number", value: 0, display: "pinned" }), true);
  assert.equal(shouldShowInQuickbar({ type: "number", value: 99, display: "panel" }), false);
  assert.equal(shouldShowInQuickbar({ type: "number", value: 0, display: "nonzero" }), false);
  assert.equal(shouldShowInQuickbar({ type: "number", value: 2, display: "nonzero" }), true);

  const quickbar = prepareQuickbarItems(makeSampleRecords());
  assert.deepEqual(
    quickbar.map(i => i.id),
    ["c_list1", "a_axe", "a_weather"]
  );
});

test("筛选、搜索与隐藏初始值独立工作", () => {
  const records = makeSampleRecords();

  assert.equal(filterAndSortCounters(records, { filter: "all" }).length, 7);
  assert.deepEqual(
    filterAndSortCounters(records, { filter: "pinned" }).map(r => r.id),
    ["c_list1", "a_axe"]
  );
  assert.deepEqual(
    filterAndSortCounters(records, { filter: "custom" }).map(r => r.id),
    ["c_list1", "c_obj1", "c_favor1"]
  );
  assert.deepEqual(
    filterAndSortCounters(records, { filter: "auto" }).map(r => r.id),
    ["a_axe", "a_weather", "a_lotus", "a_pill"]
  );

  // 隐藏初始值独立于 display="nonzero"（a_axe/a_weather/a_pill/c_list1 均非初始值）
  assert.deepEqual(
    filterAndSortCounters(records, { filter: "all", hideInitial: true }).map(r => r.id),
    ["c_list1", "a_axe", "a_weather", "a_pill"]
  );
  assert.equal(isCounterAtInitial(records[0]), false);
  assert.equal(isCounterAtInitial(records[2]), true);

  // 搜索名称、来源与内部 key
  assert.deepEqual(
    filterAndSortCounters(records, { query: "混世" }).map(r => r.id),
    ["a_axe"]
  );
  assert.deepEqual(
    filterAndSortCounters(records, { query: "jinyinhua" }).map(r => r.id),
    ["a_pill"]
  );
  assert.deepEqual(
    filterAndSortCounters(records, { query: "潮起" }).map(r => r.id),
    ["a_weather"]
  );
});

test("视图模型与摘要格式化：选项中文标签、边界、不泄露原始存储结构", () => {
  const records = makeSampleRecords();
  const rows = preparePanelRows(records, {
    canEdit: true,
    selectedIds: new Set(["a_axe"]),
    highlightedIds: new Set(["a_weather"]),
    localize: (key) => ({
      "XJZL.Counters.BoolOn": "已启用",
      "XJZL.Counters.BoolOff": "未启用",
      "XJZL.Counters.Unselected": "未选",
      "XJZL.Counters.EmptyValue": "空"
    }[key] || key)
  });

  const axe = rows.find(r => r.id === "a_axe");
  assert.equal(axe.summary, "2 / 3");
  assert.equal(axe.boundsText, "0 ~ 3");
  assert.equal(axe.isSelected, true);
  assert.equal(axe.canIncrement, true);
  assert.equal(axe.canDecrement, true);

  const weather = rows.find(r => r.id === "a_weather");
  assert.equal(weather.summary, "雨");
  assert.equal(weather.isHighlighted, true);
  assert.equal(weather.hasUnselectedOption, true);

  const lotus = rows.find(r => r.id === "a_lotus");
  assert.equal(lotus.summary, "未启用");

  const list = rows.find(r => r.id === "c_list1");
  assert.equal(list.summary, "3 项：买酒、买酒、送信");
  assert.equal(list.collectionEntries.length, 3);

  const objSummary = formatCounterValueSummary({
    type: "object",
    value: { phase: 2, note: "开启" },
    fieldLabels: { phase: "阶段" }
  });
  assert.equal(objSummary, "2 字段：阶段:2 note:开启");

  const readonlyVm = toCounterViewModel(records[0], { canEdit: false });
  assert.equal(readonlyVm.canEdit, false);
  assert.equal(readonlyVm.canReset, false);
  assert.equal(readonlyVm.canIncrement, false);
  assert.equal(readonlyVm.canDecrement, false);
});

test("复杂值不可变编辑：保持顺序、允许合法重复项、支持空集合添加首项与嵌套修改", () => {
  // 空数组新增首项与重复项
  let arr = [];
  arr = addArrayItemAtPath(arr, [], "甲");
  arr = addArrayItemAtPath(arr, [], "甲");
  arr = addArrayItemAtPath(arr, [], "乙");
  assert.deepEqual(arr, ["甲", "甲", "乙"]);

  // 重排与删除
  const moved = moveArrayItemAtPath(arr, [], 2, -1);
  assert.deepEqual(moved, ["甲", "乙", "甲"]);
  const originalPreserved = arr;
  assert.deepEqual(originalPreserved, ["甲", "甲", "乙"]);

  const removed = deleteNodeAtPath(moved, [0]);
  assert.deepEqual(removed, ["乙", "甲"]);

  // 空对象新增字段与嵌套对象修改
  let obj = {};
  obj = addObjectPropertyAtPath(obj, [], "meta", {});
  obj = addObjectPropertyAtPath(obj, ["meta"], "Actor.abc1234567890123", 1);
  obj = setValueAtPath(obj, ["meta", "Actor.abc1234567890123"], 3);
  assert.deepEqual(obj, { meta: { "Actor.abc1234567890123": 3 } });

  // 防御原型污染与重复键
  assert.throws(() => addObjectPropertyAtPath(obj, [], "__proto__", 1), /危险名称/);
  assert.throws(() => addObjectPropertyAtPath(obj, ["meta"], "Actor.abc1234567890123", 9), /已存在/);

  const deletedObj = deleteNodeAtPath(obj, ["meta", "Actor.abc1234567890123"]);
  assert.deepEqual(deletedObj, { meta: {} });
});

test("引用 UUID 识别与配置表单解析校验", () => {
  assert.equal(isFoundryUuidLike("Actor.abcdef0123456789"), true);
  assert.equal(isFoundryUuidLike("Scene.abcdef0123456789.Token.0123456789abcdef"), true);
  assert.equal(isFoundryUuidLike("普通文本"), false);

  assert.equal(parseNumberInput(" -2.5 "), -2.5);
  assert.equal(parseNumberInput("-0"), 0);
  assert.throws(() => parseNumberInput("abc"), /无效数值/);
  assert.equal(parseNumberInput("", { allowEmpty: true }), undefined);

  assert.deepEqual(
    parseChoicesFromRows([{ value: "yin", label: "阴" }, { value: "yang", label: "阳" }]),
    { yin: "阴", yang: "阳" }
  );
  assert.throws(() => parseChoicesFromRows([{ value: "yin", label: "阴" }, { value: "yin", label: "重复" }]), /重复/);
  assert.throws(() => parseChoicesFromRows([{ value: "yin", label: "" }]), /缺少中文显示名/);

  assert.deepEqual(
    parseFieldLabelsFromRows([{ key: "phase", label: "阶段" }]),
    { phase: "阶段" }
  );
  assert.equal(parseFieldLabelsFromRows([]), undefined);

  const validSpec = validateCustomCounterSpec({
    name: "剑气",
    type: "number",
    min: "0",
    max: "10",
    initial: "1",
    value: "12",
    reset: "combatEnd",
    display: "pinned"
  });
  assert.equal(validSpec.value, 10);
  assert.equal(validSpec.initial, 1);

  assert.throws(() => validateCustomCounterSpec({
    name: "错误范围",
    type: "number",
    min: "5",
    max: "2"
  }), /不能大于上限/);

  assert.throws(() => validateCustomCounterSpec({
    name: "错误选项",
    type: "select",
    choiceRows: []
  }), /choices 不能为空|至少需要一个选项/);
});

test("差分高亮检测仅返回新增或发生变化的 ID", () => {
  const before = buildCounterSnapshotMap(makeSampleRecords());
  const next = makeSampleRecords();
  next[0].value = 3; // a_axe 变化
  next.push({
    id: "c_new",
    key: "c_new",
    scope: "actor",
    custom: true,
    name: "新记录",
    type: "boolean",
    value: true,
    initial: false,
    reset: "manual",
    display: "panel"
  });
  const diff = computeCounterDiffIds(before, next);
  assert.deepEqual([...diff].sort(), ["a_axe", "c_new"]);
});

async function loadCounterManagerWithStubs() {
  const cache = new Map();
  const resolveFile = (specifier, parentUrl) => {
    const abs = path.resolve(path.dirname(fileURLToPath(parentUrl)), specifier);
    return `file:///${abs.replaceAll("\\", "/")}`;
  };
  const linker = async (specifier, referencingModule) => {
    const url = resolveFile(specifier, referencingModule.identifier);
    if (cache.has(url)) return cache.get(url);
    if (url.endsWith("/module/socket-client.mjs") || url.endsWith("/module/socket.mjs")) {
      const mod = new SyntheticModule(["xjzlSocket"], function () {
        this.setExport("xjzlSocket", {
          executeAsGM: async () => { throw new Error("unexpected socket call"); },
          executeAsUser: async () => { throw new Error("unexpected socket call"); }
        });
      }, { identifier: url });
      cache.set(url, mod);
      return mod;
    }
    const source = readFileSync(fileURLToPath(url), "utf8");
    const mod = new SourceTextModule(source, { identifier: url });
    cache.set(url, mod);
    return mod;
  };
  const entryUrl = `file:///${path.join(ROOT, "module/managers/counter-manager.mjs").replaceAll("\\", "/")}`;
  const entry = new SourceTextModule(readFileSync(fileURLToPath(entryUrl), "utf8"), { identifier: entryUrl });
  cache.set(entryUrl, entry);
  await entry.link(linker);
  await entry.evaluate();
  return entry.namespace.CounterManager;
}

test("只读用户调用公开门面写入仍由 CounterManager 权限校验拒绝", async () => {
  const origGame = globalThis.game;
  const origFromUuid = globalThis.fromUuid;
  try {
    const CounterManager = await loadCounterManagerWithStubs();
    const actor = {
      uuid: "Actor.readonly00000001",
      id: "readonly00000001",
      name: "只读测试角色",
      documentName: "Actor",
      type: "character",
      isOwner: false,
      testUserPermission: () => false,
      system: {
        counters: {
          a_axe: JSON.stringify({
            key: "weapon_hunshifu_count",
            scope: "actor",
            custom: false,
            name: "连击蓄劲",
            type: "number",
            value: 1,
            initial: 0,
            min: 0,
            max: 3,
            reset: "turnStart",
            display: "pinned"
          })
        }
      },
      update: async () => {
        throw new Error("只读用户不应触发 actor.update");
      }
    };
    globalThis.game = {
      user: { id: "u_readonly", isGM: false },
      users: { find: () => null }
    };
    globalThis.fromUuid = async (uuid) => (uuid === actor.uuid ? actor : null);

    const api = CounterManager.forActor(actor);
    assert.equal(api.list().length, 1);
    await assert.rejects(() => api.set("weapon_hunshifu_count", 2, { id: "a_axe" }), /权限|GM/);
  } finally {
    globalThis.game = origGame;
    globalThis.fromUuid = origFromUuid;
  }
});

test("静态检查：新增模板已注册、样式已加入清单且未裸写 Foundry 全局选择器", async () => {
  const sysJson = JSON.parse(await readFile(path.join(ROOT, "system.json"), "utf8"));
  assert.ok(sysJson.styles.includes("styles/apps/_counters.css"), "system.json 应加载 styles/apps/_counters.css");

  const entry = await readFile(path.join(ROOT, "xjzl-system.mjs"), "utf8");
  for (const tpl of [
    "systems/xjzl-system/templates/apps/counter-manager.hbs",
    "systems/xjzl-system/templates/apps/counter-config-dialog.hbs",
    "systems/xjzl-system/templates/apps/counter-value-dialog.hbs"
  ]) {
    assert.ok(entry.includes(tpl), `xjzl-system.mjs 应预加载模板 ${tpl}`);
  }
  assert.equal(entry.includes("counter-quickbar.hbs"), false, "已移除角色卡内嵌快捷栏模板注册");

  const charHeader = await readFile(path.join(ROOT, "templates/actor/character/header.hbs"), "utf8");
  const creatureSheet = await readFile(path.join(ROOT, "templates/actor/creature/sheet.hbs"), "utf8");
  assert.equal(charHeader.includes("counter-quickbar"), false, "角色卡不应再内嵌快捷栏");
  assert.equal(creatureSheet.includes("counter-quickbar"), false, "野兽卡不应再内嵌快捷栏");
  assert.ok(charHeader.includes("counterFocusCount"), "角色卡角标应只统计关注项");
  assert.ok(creatureSheet.includes("counterFocusCount"), "野兽卡角标应只统计关注项");

  const css = await readFile(path.join(ROOT, "styles/apps/_counters.css"), "utf8");
  assert.equal(/(^|[,}\s])#tooltip\b/m.test(css), false, "禁止裸写 #tooltip");
  const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of strippedCss.matchAll(/([^{}]+)\{/g)) {
    const selectors = match[1].split(",").map(s => s.trim()).filter(Boolean);
    for (const sel of selectors) {
      if (sel.includes(".window-content") || sel.includes(".window-header")) {
        assert.match(
          sel,
          /^\.xjzl-counter-(manager|config|value)-window\b/,
          `Foundry 窗口选择器必须限定在本系统窗口类下: ${sel}`
        );
      }
    }
  }

  // 独立窗口不得挂载 xjzl-window 类（其 .window-content 是角色卡三栏网格）
  const managerSrc = await readFile(path.join(ROOT, "module/applications/counter-manager-app.mjs"), "utf8");
  const editorSrc = await readFile(path.join(ROOT, "module/applications/counter-editor-dialog.mjs"), "utf8");
  assert.equal(managerSrc.includes('"xjzl-window"'), false, "管理窗口禁止挂载 xjzl-window 类");
  assert.equal(editorSrc.includes('"xjzl-window"'), false, "编辑弹窗禁止挂载 xjzl-window 类");

  const lang = JSON.parse(await readFile(path.join(ROOT, "lang/zh-cn.json"), "utf8"));
  assert.ok(lang.XJZL?.Counters?.Manager?.WindowTitle, "lang/zh-cn.json 应包含 XJZL.Counters 本地化键");
  assert.ok(lang.XJZL?.Counters?.Config?.AutoRuleNotice, "应包含自动化显示配置提示文案");
  assert.ok(lang.XJZL?.Counters?.Conflict?.UpdatedInline, "应包含远端冲突提示文案");
});

test("权威队列编辑基线 expectedRecord：远端已变更时拒绝覆盖，数值截断返回实际值", async () => {
  const origGame = globalThis.game;
  const origFromUuid = globalThis.fromUuid;
  try {
    const CounterManager = await loadCounterManagerWithStubs();
    const actor = {
      uuid: "Actor.conflict00000001",
      id: "conflict00000001",
      name: "冲突测试角色",
      documentName: "Actor",
      type: "character",
      isOwner: true,
      testUserPermission: () => true,
      system: {
        counters: {
          a_axe: JSON.stringify({
            key: "weapon_hunshifu_count",
            scope: "actor",
            custom: false,
            name: "连击蓄劲",
            type: "number",
            value: 3,
            initial: 0,
            min: 0,
            max: 3,
            reset: "turnStart",
            display: "pinned"
          })
        }
      },
      update: async (flat) => {
        for (const [k, v] of Object.entries(flat)) {
          const id = k.split(".").at(-1);
          actor.system.counters[id] = v;
        }
        return actor;
      }
    };
    globalThis.game = {
      user: { id: "u_gm", isGM: true },
      users: { find: () => null }
    };
    globalThis.fromUuid = async (uuid) => (uuid === actor.uuid ? actor : null);

    const api = CounterManager.forActor(actor);
    const baseSnapshot = api.getRecord("weapon_hunshifu_count", { id: "a_axe" });

    // 数值到达上限时传入 4，返回实际截断值 3
    const saved = await api.set("weapon_hunshifu_count", 4, { id: "a_axe", expectedRecord: baseSnapshot });
    assert.equal(saved, 3);

    // 模拟远端更新后，携带旧基线的 set 与 configure 均应以 CONFLICT 拒绝且不覆盖新值
    await api.configure("weapon_hunshifu_count", { name: "远端新名称" }, { id: "a_axe" });
    await assert.rejects(
      () => api.set("weapon_hunshifu_count", 1, { id: "a_axe", expectedRecord: baseSnapshot }),
      (err) => err?.code === "CONFLICT"
    );
    await assert.rejects(
      () => api.configure("weapon_hunshifu_count", { name: "本地旧名称" }, { id: "a_axe", expectedRecord: baseSnapshot }),
      (err) => err?.code === "CONFLICT"
    );
    const finalRec = api.getRecord("weapon_hunshifu_count", { id: "a_axe" });
    assert.equal(finalRec.name, "远端新名称");
    assert.equal(finalRec.value, 3);
  } finally {
    globalThis.game = origGame;
    globalThis.fromUuid = origFromUuid;
  }
});

test("行内冲突保护与弹窗就地提示：重聚焦不换基线，弹窗冲突不触发重绘丢草稿", async () => {
  const managerSrc = await readFile(path.join(ROOT, "module/applications/counter-manager-app.mjs"), "utf8");
  assert.match(managerSrc, /if\s*\(this\._editSessions\.has\(id\)\)\s*return;/, "重聚焦不应覆盖已存在的行编辑会话与基线");
  assert.match(
    managerSrc,
    /async _commitInlineInput[\s\S]*?if\s*\(existingSession\?\.conflict\)\s*\{/,
    "已知冲突态下提交应直接拦截"
  );
  assert.match(
    managerSrc,
    /xjzl-cm-search-input[\s\S]*?if\s*\(this\._editSessions\.size\s*>\s*0\)\s*\{/,
    "存在活跃草稿/冲突时搜索不得直接重绘丢弃草稿"
  );

  const editorSrc = await readFile(path.join(ROOT, "module/applications/counter-editor-dialog.mjs"), "utf8");
  for (const name of ["XJZLCounterConfigDialog", "XJZLCounterValueDialog"]) {
    const body = editorSrc.split("export class " + name)[1].split("export class ")[0];
    assert.match(body, /this\._updateHookId = watchCounterRecord\(this\)/);
    assert.match(body, /if \(this\._hasRemoteConflict\)/);
  }
  assert.match(editorSrc, /dialog\._hasRemoteConflict\s*=\s*true;[\s\S]{0,120}?dialog\._showConflictBannerInPlace\(\);/);
  assert.doesNotMatch(editorSrc.slice(editorSrc.indexOf("function watchCounterRecord")), /dialog\.render\(/);
});

test("行为回归：重复 Enter、A→B→A 在途切回、保存中继续输入、Esc 后迟到冲突回包、冲突态搜索保护", async () => {
  const origGame = globalThis.game;
  const origFoundry = globalThis.foundry;
  const origUi = globalThis.ui;
  const origFromUuid = globalThis.fromUuid;
  const origCss = globalThis.CSS;
  try {
    class MockApp { constructor() {} _onRender() {} }
    globalThis.foundry = {
      applications: {
        api: {
          ApplicationV2: MockApp,
          HandlebarsApplicationMixin: (Base) => Base,
          DialogV2: { confirm: async () => false }
        }
      },
      utils: { escapeHTML: (s) => String(s), hasProperty: () => false, randomID: () => "mockid" }
    };
    globalThis.ui = { notifications: { warn: () => {}, error: () => {}, info: () => {} } };

    const cache = new Map();
    const resolveFile = (specifier, parentUrl) => {
      const abs = path.resolve(path.dirname(fileURLToPath(parentUrl)), specifier);
      return `file:///${abs.replaceAll("\\", "/")}`;
    };
    const linker = async (specifier, referencingModule) => {
      const url = resolveFile(specifier, referencingModule.identifier);
      if (cache.has(url)) return cache.get(url);
      if (url.endsWith("/module/applications/counter-context-menu.mjs")) {
        const mod = new SyntheticModule(["closeCounterContextMenu", "openCounterContextMenu"], function () {
          this.setExport("closeCounterContextMenu", () => {});
          this.setExport("openCounterContextMenu", () => {});
        }, { identifier: url });
        cache.set(url, mod);
        return mod;
      }
      if (url.endsWith("/module/applications/counter-editor-dialog.mjs")) {
        const mod = new SyntheticModule(["XJZLCounterConfigDialog", "XJZLCounterValueDialog"], function () {
          this.setExport("XJZLCounterConfigDialog", class {});
          this.setExport("XJZLCounterValueDialog", class {});
        }, { identifier: url });
        cache.set(url, mod);
        return mod;
      }
      const mod = new SourceTextModule(readFileSync(fileURLToPath(url), "utf8"), { identifier: url });
      cache.set(url, mod);
      return mod;
    };
    const entryUrl = `file:///${path.join(ROOT, "module/applications/counter-manager-app.mjs").replaceAll("\\", "/")}`;
    const entry = new SourceTextModule(readFileSync(fileURLToPath(entryUrl), "utf8"), { identifier: entryUrl });
    cache.set(entryUrl, entry);
    await entry.link(linker);
    await entry.evaluate();
    const XJZLCounterManagerApp = entry.namespace.XJZLCounterManagerApp;

    const makeMockInput = (id, inputType, val) => {
      const listeners = new Map();
      return {
        value: val,
        dataset: { counterId: id, inputType, originalValue: val },
        selectionStart: 0,
        addEventListener: (ev, fn) => {
          const list = listeners.get(ev) || [];
          list.push(fn);
          listeners.set(ev, list);
        },
        dispatch: (ev, payload = {}) => {
          for (const fn of (listeners.get(ev) || [])) fn({ preventDefault() {}, stopPropagation() {}, ...payload });
        },
        blur() { this.dispatch("blur"); },
        focus() { this.dispatch("focus"); },
        setSelectionRange() {}
      };
    };

    const recA = { id: "a_one", key: "k_a", scope: "actor", custom: false, name: "甲", type: "number", value: 3, initial: 0, reset: "manual", display: "pinned" };
    const recB = { id: "a_two", key: "k_b", scope: "actor", custom: false, name: "乙", type: "number", value: 10, initial: 0, reset: "manual", display: "pinned" };
    let db = { a_one: { ...recA }, a_two: { ...recB } };
    const pending = [];
    let renderCount = 0;

    globalThis.game = {
      i18n: { localize: (k) => k, format: (k) => k },
      xjzl: {
        api: {
          counters: {
            forActor: () => ({
              list: () => Object.values(db).map(r => ({ ...r })),
              getRecord: (_k, opts) => (db[opts?.id] ? { ...db[opts.id] } : undefined),
              set: (key, value, opts) => new Promise((resolve, reject) => {
                pending.push({
                  id: opts.id,
                  key,
                  value,
                  expectedValue: opts?.expectedRecord?.value,
                  resolve: (v) => {
                    db[opts.id] = { ...db[opts.id], value: v };
                    resolve(v);
                  },
                  rejectConflict: () => {
                    const err = new Error("CONFLICT");
                    err.code = "CONFLICT";
                    reject(err);
                  }
                });
              })
            })
          }
        }
      }
    };
    globalThis.fromUuid = async () => null;

    const app = Object.create(XJZLCounterManagerApp.prototype);
    app.actor = { uuid: "Actor.session00000001", isOwner: true };
    app._editSessions = new Map();
    app._conflictNotice = null;
    app._pendingRemoteRefresh = false;
    app._query = "";
    app.rendered = true;
    globalThis.CSS = { escape: (s) => String(s) };
    app._renderConflictBannerInPlace = () => {};
    app._scheduleSafeRender = () => { renderCount += 1; };
    app._markHighlightedIds = () => {};
    app.render = async () => { renderCount += 1; };

    const inputA = makeMockInput("a_one", "number", "3");
    const inputB = makeMockInput("a_two", "number", "10");
    const searchInput = {
      value: "",
      selectionStart: 0,
      listeners: new Map(),
      addEventListener(ev, fn) { this.listeners.set(ev, fn); }
    };
    app.element = {
      querySelector: (sel) => (sel === ".xjzl-cm-search-input" ? searchInput : (sel === ".xjzl-cm-conflict-banner" ? { hidden: true, querySelector: () => ({ textContent: "" }) } : null)),
      querySelectorAll: (sel) => (sel === ".xjzl-cm-inline-input" ? [inputA, inputB] : [])
    };
    app._onRender({}, {});

    // 场景 1：A→B→A，远端先把 A 改为 2，本地重聚焦 A 再提交不得换基线或覆盖 2
    inputA.focus();
    inputA.value = "1";
    inputA.dispatch("input");
    const reqA1 = app._commitInlineInput(inputA, "a_one", "number");
    // 重复 Enter 被忽略
    await app._commitInlineInput(inputA, "a_one", "number");
    assert.equal(pending.length, 1, "同一行请求在途时重复 Enter 不得再发请求");

    inputB.focus();
    inputB.value = "11";
    inputB.dispatch("input");
    const reqB1 = app._commitInlineInput(inputB, "a_two", "number");
    assert.equal(pending.length, 2);

    // 远端将 A 改为 2；用户切回 A 重聚焦并按 Enter
    db.a_one = { ...db.a_one, value: 2 };
    inputA.focus();
    assert.equal(app._editSessions.get("a_one").baseRecord.value, 3, "切回 A 重聚焦不得将基线换成 2");
    await app._commitInlineInput(inputA, "a_one", "number");
    assert.equal(pending.length, 2, "A 请求仍在途不得发起第二次提交");

    pending[0].rejectConflict();
    await reqA1;
    assert.equal(db.a_one.value, 2, "远端值 2 必须保留");
    assert.equal(app._editSessions.get("a_one")?.conflict?.deleted, false, "A 应保持冲突状态");

    // 场景 2：冲突态输入搜索词不得直接重绘丢草稿
    const rendersBeforeSearch = renderCount;
    searchInput.value = "甲";
    searchInput.listeners.get("input")();
    assert.equal(renderCount, rendersBeforeSearch, "存在冲突草稿时搜索不得强制重绘");

    // 场景 3：B 保存期间继续输入 "99"，回包不得覆盖新草稿
    inputB.value = "99";
    inputB.dispatch("input");
    pending[1].resolve(11);
    await reqB1;
    assert.equal(inputB.value, "99", "保存回包不得覆盖保存期间继续输入的新草稿");
    assert.equal(app._editSessions.get("a_two")?.draftValue, "99", "B 新草稿应保留在会话中");
    assert.equal(app._editSessions.get("a_two")?.baseRecord?.value, 11, "B 基线应推进到已保存值 11");

    // 场景 4：按 Esc 取消 B 后，迟到的冲突回包不得重新激活会话
    const reqB2 = app._commitInlineInput(inputB, "a_two", "number");
    const lateB = pending[2];
    inputB.dispatch("keydown", { key: "Escape" });
    assert.equal(app._editSessions.has("a_two"), false, "Esc 应取消 B 会话");
    lateB.rejectConflict();
    await reqB2;
    assert.equal(app._editSessions.has("a_two"), false, "Esc 后的迟到冲突回包不得重新激活已取消会话");
  } finally {
    globalThis.game = origGame;
    globalThis.foundry = origFoundry;
    globalThis.ui = origUi;
    globalThis.fromUuid = origFromUuid;
    globalThis.CSS = origCss;
  }
});

test("选项型计数器：新建显式未选保存为 null，且已有带空格选项键原样保留", () => {
  const created = validateCustomCounterSpec({
    name: "测试选项",
    type: "select",
    choiceRows: [{ value: "a", label: "甲" }, { value: "b", label: "乙" }],
    initial: "a",
    value: ""
  });
  assert.equal(created.initial, "a");
  assert.equal(created.value, null, "显式选择未选应保存为 null，而非回退到 initial");

  const fallback = validateCustomCounterSpec({
    name: "缺省当前值",
    type: "select",
    choiceRows: [{ value: "a", label: "甲" }],
    initial: "a"
  });
  assert.equal(fallback.value, "a", "未传 value 时才应回退到 initial");

  const preserved = parseChoicesFromRows(
    [{ value: " one ", label: " 一 " }, { value: " two ", label: "二" }],
    { preserveKeys: [" one "] }
  );
  assert.deepEqual(preserved, { " one ": "一", two: "二" }, "已有选项键应原样保留，标签仍清理首尾空白");
});

test("行为回归：updateActor 先于 set() 返回时不误判假冲突；重读单行不丢其他行草稿；选项键/数字初值匹配一致", async () => {
  const origGame = globalThis.game;
  const origFoundry = globalThis.foundry;
  const origUi = globalThis.ui;
  const origFromUuid = globalThis.fromUuid;
  const origCss = globalThis.CSS;
  try {
    class MockApp { constructor() {} _onRender() {} }
    globalThis.foundry = {
      applications: {
        api: {
          ApplicationV2: MockApp,
          HandlebarsApplicationMixin: (Base) => Base,
          DialogV2: { confirm: async () => false }
        }
      },
      utils: { escapeHTML: (s) => String(s), hasProperty: () => false, randomID: () => "mockid" }
    };
    globalThis.ui = { notifications: { warn: () => {}, error: () => {}, info: () => {} } };

    const cache = new Map();
    const resolveFile = (specifier, parentUrl) => {
      const abs = path.resolve(path.dirname(fileURLToPath(parentUrl)), specifier);
      return `file:///${abs.replaceAll("\\", "/")}`;
    };
    const linker = async (specifier, referencingModule) => {
      const url = resolveFile(specifier, referencingModule.identifier);
      if (cache.has(url)) return cache.get(url);
      if (url.endsWith("/module/applications/counter-context-menu.mjs")) {
        const mod = new SyntheticModule(["closeCounterContextMenu", "openCounterContextMenu"], function () {
          this.setExport("closeCounterContextMenu", () => {});
          this.setExport("openCounterContextMenu", () => {});
        }, { identifier: url });
        cache.set(url, mod);
        return mod;
      }
      const mod = new SourceTextModule(readFileSync(fileURLToPath(url), "utf8"), { identifier: url });
      cache.set(url, mod);
      return mod;
    };

    const managerUrl = `file:///${path.join(ROOT, "module/applications/counter-manager-app.mjs").replaceAll("\\", "/")}`;
    const managerMod = new SourceTextModule(readFileSync(fileURLToPath(managerUrl), "utf8"), { identifier: managerUrl });
    cache.set(managerUrl, managerMod);
    await managerMod.link(linker);
    await managerMod.evaluate();
    const XJZLCounterManagerApp = managerMod.namespace.XJZLCounterManagerApp;

    const editorUrl = `file:///${path.join(ROOT, "module/applications/counter-editor-dialog.mjs").replaceAll("\\", "/")}`;
    const editorMod = cache.get(editorUrl);
    const XJZLCounterConfigDialog = editorMod.namespace.XJZLCounterConfigDialog;

    const recA = { id: "a_one", key: "k_a", scope: "actor", custom: false, name: "甲", type: "number", value: 3, initial: 0, reset: "manual", display: "pinned" };
    const recB = { id: "a_two", key: "k_b", scope: "actor", custom: false, name: "乙", type: "number", value: 10, initial: 0, reset: "manual", display: "pinned" };
    let db = { a_one: { ...recA }, a_two: { ...recB } };
    let releaseA;
    let savedAValue = 1;
    let renderCount = 0;

    globalThis.game = {
      i18n: { localize: (k) => k, format: (k) => k },
      xjzl: {
        api: {
          counters: {
            forActor: () => ({
              list: () => Object.values(db).map(r => ({ ...r })),
              getRecord: (_k, opts) => (db[opts?.id] ? { ...db[opts.id] } : undefined),
              set: (_k, value, opts) => new Promise((resolve) => {
                releaseA = () => {
                  db[opts.id] = { ...db[opts.id], value };
                  // 模拟 Foundry：先同步触发 updateActor，再 resolve set()
                  app._handleCountersChanged();
                  resolve(value);
                };
              })
            })
          }
        }
      }
    };
    globalThis.fromUuid = async () => null;

    const inputA = { value: "1", dataset: { counterId: "a_one", originalValue: "3" } };
    const app = Object.create(XJZLCounterManagerApp.prototype);
    app.actor = { uuid: "Actor.order00000000001", isOwner: true };
    app._prevSnapshot = new Map([["a_one", { ...recA }], ["a_two", { ...recB }]]);
    app._editSessions = new Map([
      ["a_one", { id: "a_one", inputType: "number", draftValue: "1", baseRecord: { ...recA }, saving: false, conflict: null, requestSeq: 0 }]
    ]);
    app._conflictNotice = null;
    app._pendingRemoteRefresh = false;
    app._highlightedIds = new Set();
    app._highlightTimers = new Map();
    app._selectedIds = new Set();
    app.rendered = true;
    app.element = {
      querySelector: (sel) => (sel.includes("a_one") ? inputA : { hidden: true, querySelector: () => ({ textContent: "" }) })
    };
    globalThis.CSS = { escape: (s) => String(s) };
    app._renderConflictBannerInPlace = () => {};
    app._scheduleSafeRender = () => { renderCount += 1; };
    app._markHighlightedIds = () => {};

    // 1. 保存 1 期间继续输入 2；Foundry 先触发 updateActor 再返回 set(1)
    const reqA = app._commitInlineInput(inputA, "a_one", "number");
    inputA.value = "2";
    app._editSessions.get("a_one").draftValue = "2";
    releaseA();
    await reqA;

    assert.equal(app._editSessions.get("a_one")?.conflict, null, "本人保存触发的 updateActor 不得误判为冲突");
    assert.equal(app._conflictNotice, null, "假冲突提示应被清除");
    assert.equal(app._editSessions.get("a_one")?.baseRecord?.value, savedAValue, "基线应推进到本次已保存值 1");
    assert.equal(app._editSessions.get("a_one")?.draftValue, "2", "继续输入的新草稿 2 必须保留");

    // 2. A 冲突、B 有未提交草稿时，重读 A 不得清掉 B 会话也不得全量重绘
    app._editSessions.get("a_one").conflict = { deleted: false };
    app._editSessions.set("a_two", { id: "a_two", inputType: "number", draftValue: "11", baseRecord: { ...recB }, saving: false, conflict: null, requestSeq: 0 });
    app._conflictNotice = { id: "a_one", name: "甲", deleted: false };
    const beforeReloadRenders = renderCount;
    app._onReloadConflict({ preventDefault() {} });
    assert.equal(app._editSessions.has("a_one"), false, "应移除冲突行 A 的会话");
    assert.equal(app._editSessions.get("a_two")?.draftValue, "11", "必须保留 B 行的草稿");
    assert.equal(renderCount, beforeReloadRenders, "有其他草稿时重读单行不得触发整体重绘");

    // 3. 配置弹窗选项匹配：带空格键 " one " 与数字初始值 1 均保持匹配且不丢失原始类型
    const cfg = Object.create(XJZLCounterConfigDialog.prototype);
    cfg._baseRecord = { type: "select", name: "旧名", reset: "manual", display: "panel", choices: { " one ": "一", 1: "数字一" }, initial: 1 };
    cfg._draft = {
      name: "旧名",
      description: "",
      reset: "manual",
      display: "panel",
      choiceRows: [{ value: " one ", label: "一新" }, { value: "1", label: "数字一新" }],
      initialSelect: 1,
      valueSelect: ""
    };
    const preview = cfg._getSelectPreviewOptions();
    assert.equal(preview.find(o => o.value === " one ")?.label, "一新", "带空格已有键应原样匹配");
    assert.equal(preview.find(o => o.value === "1")?.selectedInitial, true, "数字初始值 1 应匹配字符串选项 '1'");

    const patch = cfg._buildConfigPatch(cfg._baseRecord);
    assert.equal(Object.hasOwn(patch, "initial"), false, "未改选数字初始值时不得将其改成字符串或 null");
    assert.deepEqual(patch.choices, { " one ": "一新", 1: "数字一新" });
  } finally {
    globalThis.game = origGame;
    globalThis.foundry = origFoundry;
    globalThis.ui = origUi;
    globalThis.fromUuid = origFromUuid;
    globalThis.CSS = origCss;
  }
});

test("来源 Tooltip：招式/物品/状态提取、富文本清洗与管理窗口 HTML 渲染", async () => {
  const vm = toCounterViewModel({
    id: "a_ywg",
    key: "yanwanggun_used",
    scope: "actor",
    custom: false,
    name: "阎王棍已用招式",
    type: "array",
    value: [],
    initial: [],
    reset: "manual",
    display: "panel",
    source: {
      name: "轮转定魂",
      uuid: "Actor.a1.Item.w1",
      moveId: "m_lz",
      kind: "move"
    }
  });
  assert.equal(vm.sourceMoveId, "m_lz");
  assert.equal(vm.sourceKind, "move");

  // 富文本清洗：保留换行与公式结果标记，转义正文 HTML 与实体，避免 XSS 与二次反转义
  const rich = `<p>造成 <span class="xjzl-level-formula-result">15 &amp; 20</span> 点伤害<br/>&lt;script&gt;alert(1)&lt;/script&gt;</p><p>第二段 &nbsp; 文本</p>`;
  const cleaned = formatSourceRichTextForTooltip(rich, { maxLength: 360 });
  assert.equal(cleaned.includes("<script>"), false);
  assert.equal(cleaned.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
  assert.equal(cleaned.includes("<span class='xjzl-level-formula-result'>15 &amp; 20</span>"), true);
  assert.equal(cleaned.includes("点伤害\n"), true);
  assert.equal(cleaned.includes("第二段   文本"), true);

  // 未揭示秘密段落：非所有者过滤（含嵌套 section），所有者保留；已揭示 secret revealed 均保留
  const secretRich = `<p>公开前段</p><section class="secret"><p>隐藏秘密</p><section><p>嵌套秘密</p></section></section><section class="secret revealed"><p>已揭示秘密</p></section><p>公开后段</p>`;
  const hiddenView = formatSourceRichTextForTooltip(secretRich, { includeSecrets: false });
  assert.equal(hiddenView.includes("公开前段"), true);
  assert.equal(hiddenView.includes("隐藏秘密"), false);
  assert.equal(hiddenView.includes("嵌套秘密"), false);
  assert.equal(hiddenView.includes("已揭示秘密"), true);
  assert.equal(hiddenView.includes("公开后段"), true);
  const ownerView = formatSourceRichTextForTooltip(secretRich, { includeSecrets: true });
  assert.equal(ownerView.includes("隐藏秘密"), true);
  assert.equal(ownerView.includes("嵌套秘密"), true);

  // 长描述摘要截断
  const longDesc = `<p>${"机".repeat(500)}</p>`;
  const truncated = formatSourceRichTextForTooltip(longDesc, { maxLength: 360 });
  assert.equal(truncated.endsWith("…"), true);
  assert.equal(Array.from(truncated).length, 360);

  // 招式精确匹配（moveId）
  const wuxueDoc = {
    documentName: "Item",
    type: "wuxue",
    name: "阎王棍",
    isOwner: false,
    testUserPermission: (_user, level) => level === "LIMITED",
    system: {
      description: "<p>武学总述</p>",
      moves: [
        { id: "m_lz", name: "轮转定魂", type: "real", automationNote: "自动记录已用招式", description: "<p>记录本场已施展招式。</p><section class=\"secret\"><p>招式暗注</p></section>" },
        { id: "m_dup1", name: "同名招", type: "qi", description: "<p>第一个</p>" },
        { id: "m_dup2", name: "同名招", type: "feint", description: "<p>第二个</p>" },
        { id: "m_uniq", name: "唯一招", type: "stance", description: "<p>旧记录回退</p>" }
      ]
    }
  };
  const moveInfo = resolveCounterSourceTooltipInfo(vm, wuxueDoc);
  assert.equal(moveInfo?.kind, "move");
  assert.equal(moveInfo?.title, "轮转定魂");
  assert.equal(moveInfo?.typeKey, "XJZL.Wuxue.Type.real");
  assert.equal(moveInfo?.parentName, "阎王棍");
  assert.equal(moveInfo?.automationNote, "自动记录已用招式");
  assert.equal(moveInfo?.descriptionDoc, wuxueDoc);

  // 旧记录无 moveId：同名唯一匹配可回退招式，同名不唯一时回退为武学物品本身
  const uniqInfo = resolveCounterSourceTooltipInfo({ sourceName: "唯一招", sourceMoveId: "", sourceKind: "move" }, wuxueDoc);
  assert.equal(uniqInfo?.kind, "move");
  assert.equal(uniqInfo?.title, "唯一招");

  const dupInfo = resolveCounterSourceTooltipInfo({ sourceName: "同名招", sourceMoveId: "", sourceKind: "move" }, wuxueDoc);
  assert.equal(dupInfo?.kind, "item");
  assert.equal(dupInfo?.title, "阎王棍");

  // 明确标为 item 时，即使旧名恰好撞上某招式名也不得误匹配招式
  const explicitItemInfo = resolveCounterSourceTooltipInfo({ sourceName: "唯一招", sourceMoveId: "", sourceKind: "item" }, wuxueDoc);
  assert.equal(explicitItemInfo?.kind, "item");
  assert.equal(explicitItemInfo?.title, "阎王棍");

  // ActiveEffect 无自身描述时回退所属 Item，并指向父 Item 作为秘密权限归属文档
  const parentItem = {
    documentName: "Item",
    name: "阎王不死印",
    isOwner: false,
    system: { automationNote: "自动积攒不死气", description: "<p>濒死时消耗不死气。</p><section class=\"secret\"><p>父秘密</p></section>" }
  };
  const aeNoDesc = {
    documentName: "ActiveEffect",
    name: "阎王不死印-被动",
    description: "",
    parent: parentItem
  };
  const aeFallback = resolveCounterSourceTooltipInfo({ sourceName: "阎王不死印-被动" }, aeNoDesc);
  assert.equal(aeFallback?.kind, "effect");
  assert.equal(aeFallback?.fromParent, true);
  assert.equal(aeFallback?.parentName, "阎王不死印");
  assert.equal(aeFallback?.automationNote, "自动积攒不死气");
  assert.equal(aeFallback?.descriptionDoc, parentItem);

  // ActiveEffect 有自身描述时优先使用自身描述
  const aeWithDesc = { ...aeNoDesc, description: "<p>效果自身描述。</p>" };
  const aeOwn = resolveCounterSourceTooltipInfo({ sourceName: "阎王不死印-被动" }, aeWithDesc);
  assert.equal(aeOwn?.fromParent, false);
  assert.equal(aeOwn?.description, "<p>效果自身描述。</p>");
  assert.equal(aeOwn?.descriptionDoc, aeWithDesc);

  // 验证 XJZLCounterManagerApp._buildSourceTooltip 渲染、秘密过滤、实时权限复核与 ownership 缓存失效
  const origGame = globalThis.game;
  const origFoundry = globalThis.foundry;
  const origHooks = globalThis.Hooks;
  try {
    const hookHandlers = new Map();
    globalThis.Hooks = {
      on: (name, fn) => {
        const list = hookHandlers.get(name) || [];
        list.push(fn);
        hookHandlers.set(name, list);
        return list.length;
      },
      off: () => {}
    };
    globalThis.foundry = {
      applications: {
        api: {
          ApplicationV2: class {
            async _preClose() {}
            _onClose() {}
          },
          HandlebarsApplicationMixin: (Base) => Base,
          DialogV2: { confirm: async () => false }
        }
      },
      utils: {
        hasProperty: (obj, prop) => prop.split(".").reduce((acc, k) => (acc && Object.hasOwn(acc, k) ? acc[k] : undefined), obj) !== undefined,
        escapeHTML: (s) => String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;")
      }
    };
    globalThis.game = {
      user: { isGM: false },
      i18n: {
        has: (k) => k === "XJZL.Wuxue.Type.real",
        localize: (k) => ({
          "XJZL.Wuxue.Type.real": "实招",
          "XJZL.Counters.Actions.OpenSource": "打开来源文档",
          "XJZL.Counters.SourceTooltip.ClickToOpen": "点击打开来源文档",
          "XJZL.Counters.SourceTooltip.NoDescription": "暂无描述",
          "XJZL.Counters.SourceTooltip.Effect": "状态效果"
        }[k] || k),
        format: (k, data) => {
          if (k === "XJZL.Counters.SourceTooltip.FromParent") return `所属：${data.name}`;
          if (k === "XJZL.Counters.SourceTooltip.ParentDescriptionHint") return `来自所属文档「${data.name}」`;
          return k;
        }
      }
    };

    const resolveFile = (specifier, parentUrl) => new URL(specifier, parentUrl).href;
    const cache = new Map();
    const linker = async (specifier, referencingModule) => {
      const url = resolveFile(specifier, referencingModule.identifier);
      if (cache.has(url)) return cache.get(url);
      if (url.endsWith("/module/applications/counter-context-menu.mjs")) {
        const mod = new SyntheticModule(["closeCounterContextMenu", "openCounterContextMenu"], function () {
          this.setExport("closeCounterContextMenu", () => {});
          this.setExport("openCounterContextMenu", () => {});
        }, { identifier: url });
        cache.set(url, mod);
        return mod;
      }
      if (url.endsWith("/module/applications/counter-editor-dialog.mjs")) {
        const mod = new SyntheticModule(["XJZLCounterConfigDialog", "XJZLCounterValueDialog"], function () {
          this.setExport("XJZLCounterConfigDialog", class {});
          this.setExport("XJZLCounterValueDialog", class {});
        }, { identifier: url });
        cache.set(url, mod);
        return mod;
      }
      const mod = new SourceTextModule(readFileSync(fileURLToPath(url), "utf8"), { identifier: url });
      cache.set(url, mod);
      return mod;
    };
    const entryUrl = `file:///${path.join(ROOT, "module/applications/counter-manager-app.mjs").replaceAll("\\", "/")}`;
    const entry = new SourceTextModule(readFileSync(fileURLToPath(entryUrl), "utf8"), { identifier: entryUrl });
    cache.set(entryUrl, entry);
    await entry.link(linker);
    await entry.evaluate();
    const XJZLCounterManagerApp = entry.namespace.XJZLCounterManagerApp;

    const app = Object.create(XJZLCounterManagerApp.prototype);
    app.id = "xjzl-cm-win-1";
    app.actor = { uuid: "Actor.other", isToken: false };
    app._hookIds = [];
    app._editSessions = new Map();
    app._pendingRemoteRefresh = false;
    app.rendered = true;
    let rerendered = 0;
    app.render = async () => { rerendered += 1; };
    app._sourceAccessibleCache = new Map([["Actor.a1.Item.w1", true]]);
    app._sourceDocCache = new Map([["Actor.a1.Item.w1", wuxueDoc]]);

    // 优先走 DOMParser 路径时，按 Foundry 选择器 section.secret:not(.revealed) 过滤未揭示秘密
    const origDOMParser = globalThis.DOMParser;
    try {
      let usedSelector = "";
      let removedCount = 0;
      globalThis.DOMParser = class {
        parseFromString(raw) {
          return {
            body: {
              innerHTML: "<p>公开内容</p>",
              querySelectorAll(sel) {
                usedSelector = sel;
                assert.ok(raw.includes("隐藏秘密"));
                return [{ remove() { removedCount += 1; } }];
              }
            }
          };
        }
      };
      const domCleaned = formatSourceRichTextForTooltip(`<p>公开内容</p><section class="secret"><p>隐藏秘密</p></section>`, { includeSecrets: false });
      assert.equal(usedSelector, "section.secret:not(.revealed)");
      assert.equal(removedCount, 1);
      assert.equal(domCleaned, "公开内容");
    } finally {
      globalThis.DOMParser = origDOMParser;
    }

    // 非所有者不得看到招式内的未揭示秘密，且 Tooltip 携带来源 UUID 与窗口实例标记
    const nonOwnerHtml = app._buildSourceTooltip(vm);
    assert.ok(nonOwnerHtml.includes("data-xjzl-source-uuid='Actor.a1.Item.w1'"));
    assert.ok(nonOwnerHtml.includes("data-xjzl-source-owner='xjzl-cm-win-1'"));
    assert.ok(nonOwnerHtml.includes("轮转定魂"));
    assert.ok(nonOwnerHtml.includes("实招"));
    assert.ok(nonOwnerHtml.includes("所属：阎王棍"));
    assert.ok(nonOwnerHtml.includes("自动记录已用招式"));
    assert.ok(nonOwnerHtml.includes("记录本场已施展招式。"));
    assert.equal(nonOwnerHtml.includes("招式暗注"), false);
    assert.ok(nonOwnerHtml.includes("点击打开来源文档"));

    // 所有者可见未揭示秘密
    const ownerDoc = { ...wuxueDoc, isOwner: true };
    app._sourceDocCache.set("Actor.a1.Item.w1", ownerDoc);
    assert.ok(app._buildSourceTooltip(vm).includes("招式暗注"));

    // 权限在渲染前被撤销时，立即回退为“打开来源文档”并清缓存
    const revokedDoc = { ...wuxueDoc, isOwner: false, testUserPermission: () => false };
    app._sourceDocCache.set("Actor.a1.Item.w1", revokedDoc);
    assert.equal(app._buildSourceTooltip(vm), "打开来源文档");
    assert.equal(app._sourceDocCache.has("Actor.a1.Item.w1"), false);
    assert.equal(app._sourceAccessibleCache.get("Actor.a1.Item.w1"), false);

    // 行内编辑期间任意来源所属 Actor 变更 ownership：保留草稿并延迟重绘，同时立即清掉旧来源 Tooltip、关闭悬停与对应已钉住浮层
    const revokedBtn = {
      dataset: { sourceUuid: "Actor.a1.Item.w1", tooltip: "<div>旧秘密描述</div>" },
      attrs: { "data-tooltip": "<div>旧秘密描述</div>" },
      setAttribute(name, val) { this.attrs[name] = val; }
    };
    const unrelatedBtn = {
      dataset: { sourceUuid: "Actor.a2.Item.w2", tooltip: "<div>其他来源描述</div>" },
      attrs: { "data-tooltip": "<div>其他来源描述</div>" },
      setAttribute(name, val) { this.attrs[name] = val; }
    };
    const revokedLocked = { id: "locked-a1-win1" };
    const otherWinSameUuidLocked = { id: "locked-a1-win2" };
    const unrelatedLocked = { id: "locked-a2-win1" };
    const lockedMarkers = [
      { dataset: { xjzlSourceUuid: "Actor.a1.Item.w1", xjzlSourceOwner: "xjzl-cm-win-1" }, closest: (sel) => (sel === ".locked-tooltip" ? revokedLocked : null) },
      { dataset: { xjzlSourceUuid: "Actor.a1.Item.w1", xjzlSourceOwner: "xjzl-cm-win-2" }, closest: (sel) => (sel === ".locked-tooltip" ? otherWinSameUuidLocked : null) },
      { dataset: { xjzlSourceUuid: "Actor.a2.Item.w2", xjzlSourceOwner: "xjzl-cm-win-1" }, closest: (sel) => (sel === ".locked-tooltip" ? unrelatedLocked : null) }
    ];
    let tooltipDeactivated = 0;
    const dismissedLocked = [];
    globalThis.game.tooltip = {
      element: revokedBtn,
      tooltip: {
        ownerDocument: {
          querySelectorAll: (sel) => (sel === ".locked-tooltip [data-xjzl-source-uuid]" ? lockedMarkers : [])
        }
      },
      deactivate() { tooltipDeactivated += 1; },
      dismissLockedTooltip(el) { dismissedLocked.push(el); }
    };
    app.element = {
      querySelectorAll(sel) {
        if (sel === ".xjzl-cm-source-link[data-source-uuid]") return [revokedBtn, unrelatedBtn];
        return [];
      },
      querySelector() { return null; }
    };
    app._editSessions.set("c1", { id: "c1", draftValue: "编辑中草稿" });
    app._sourceAccessibleCache.set("Actor.a1.Item.w1", true);
    app._sourceDocCache.set("Actor.a1.Item.w1", wuxueDoc);
    app._sourceAccessibleCache.set("Actor.a2.Item.w2", true);
    app._sourceDocCache.set("Actor.a2.Item.w2", wuxueDoc);
    app._bindDocumentHooks();
    for (const fn of (hookHandlers.get("updateActor") || [])) {
      fn({ uuid: "Actor.a1" }, { ownership: { default: 0 } });
    }
    assert.equal(app._sourceAccessibleCache.has("Actor.a1.Item.w1"), false);
    assert.equal(app._sourceDocCache.has("Actor.a1.Item.w1"), false);
    assert.equal(app._pendingRemoteRefresh, true, "行内编辑中应标记延迟重绘");
    assert.equal(rerendered, 0, "行内编辑中不得立刻重绘丢弃草稿");
    assert.equal(app._editSessions.get("c1")?.draftValue, "编辑中草稿");
    assert.equal(revokedBtn.dataset.tooltip, "打开来源文档");
    assert.equal(revokedBtn.attrs["data-tooltip"], "打开来源文档");
    assert.equal(tooltipDeactivated, 1, "若正悬停在被撤销来源上应立即关闭 Tooltip");
    assert.deepEqual(dismissedLocked, [revokedLocked], "仅关闭本窗口已撤销来源的钉住浮层，保留其他来源与其他窗口的提示");
    assert.equal(unrelatedBtn.dataset.tooltip, "<div>其他来源描述</div>", "无关来源提示不应被误清");

    // 关闭流程：_preClose 阶段（element 仍存在）关闭锚定在本窗口的悬停提示；_onClose 阶段（element 已置空）仅清理本窗口钉住浮层
    tooltipDeactivated = 0;
    dismissedLocked.length = 0;
    app.element.contains = (el) => el === revokedBtn;
    globalThis.game.tooltip.element = revokedBtn;
    await app._preClose({});
    assert.equal(tooltipDeactivated, 1, "_preClose 应关闭仍锚定在本窗口内的普通悬停提示");
    app.element = null;
    app._highlightTimers = new Map();
    app._onClose({});
    assert.deepEqual(dismissedLocked, [revokedLocked, unrelatedLocked], "关闭窗口应清理本窗口全部钉住提示并保留其他窗口提示");

    // 模板绑定检查：两处来源链接均绑定 sourceTooltipHtml
    const tpl = await readFile(path.join(ROOT, "templates/apps/counter-manager.hbs"), "utf8");
    assert.ok(tpl.includes('data-tooltip="{{item.sourceTooltipHtml}}"'));
    assert.ok(tpl.includes('data-tooltip="{{row.sourceTooltipHtml}}"'));
  } finally {
    globalThis.game = origGame;
    globalThis.foundry = origFoundry;
    globalThis.Hooks = origHooks;
  }
});
