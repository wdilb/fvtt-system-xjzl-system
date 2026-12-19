/**
 * 角色计数器编辑弹窗：
 * - XJZLCounterConfigDialog：新建自定义计数器 / 编辑计数器配置（含恢复默认配置）。
 * - XJZLCounterValueDialog：数组与对象类型的递归结构化编辑器（免写原始 JSON，支持中文标签、排序、重复项、引用名解析与冲突检测）。
 */
import {
  COUNTER_DISPLAYS,
  COUNTER_RESETS,
  COUNTER_TYPES,
  cloneCounterValue,
  deepEqualJson,
  defaultInitialForType,
  isPlainObject
} from "../utils/counter-utils.mjs";
import {
  COUNTER_DISPLAY_LABEL_KEYS,
  COUNTER_RESET_LABEL_KEYS,
  COUNTER_SCOPE_LABEL_KEYS,
  COUNTER_TYPE_LABEL_KEYS,
  addArrayItemAtPath,
  addObjectPropertyAtPath,
  defaultValueForItemType,
  deleteNodeAtPath,
  detectRuntimeValueType,
  isFoundryUuidLike,
  moveArrayItemAtPath,
  parseChoicesFromRows,
  parseFieldLabelsFromRows,
  parseNumberInput,
  setValueAtPath,
  validateCustomCounterSpec
} from "../utils/counter-ui-utils.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** 仅允许的安全数组元素类型 */
const ARRAY_ITEM_TYPES = ["", "string", "number", "boolean", "object", "array"];

/**
 * 将路径数组序列化为安全的 DOM data 属性字符串（JSON 数组）。
 * @param {Array<string|number>} path
 * @returns {string}
 */
function encodePath(path) {
  return JSON.stringify(path);
}

/**
 * 解析 DOM data-path 属性。
 * @param {string} raw
 * @returns {Array<string|number>}
 */
function decodePath(raw) {
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * 递归构造结构化值编辑器节点数组（供 Handlebars 模板渲染）。
 * @param {*} value
 * @param {object} options
 * @param {Array<string|number>} options.path
 * @param {object} options.fieldLabels
 * @param {string} options.itemType
 * @param {boolean} options.canEdit
 * @param {Map<string, string>} options.refNames
 * @param {string} options.scopeTag "value" | "initial"
 * @returns {object}
 */
function buildStructuredNodes(value, {
  path = [],
  fieldLabels = {},
  itemType = "",
  canEdit = true,
  refNames = new Map(),
  scopeTag = "value"
} = {}) {
  const pathKey = encodePath(path);
  const depth = path.length;

  if (Array.isArray(value)) {
    const items = value.map((entry, index) => {
      const childPath = [...path, index];
      const runtimeType = detectRuntimeValueType(entry);
      const refName = (runtimeType === "string" && isFoundryUuidLike(entry))
        ? (refNames.get(entry.trim()) || "")
        : "";
      return {
        index,
        label: `#${index + 1}`,
        pathKey: encodePath(childPath),
        runtimeType,
        isString: runtimeType === "string",
        isNumber: runtimeType === "number",
        isBoolean: runtimeType === "boolean",
        isArray: runtimeType === "array",
        isObject: runtimeType === "object",
        isNested: runtimeType === "array" || runtimeType === "object",
        primitiveValue: runtimeType === "boolean" ? Boolean(entry) : (entry === null || entry === undefined ? "" : String(entry)),
        refName,
        isUuidLike: runtimeType === "string" && isFoundryUuidLike(entry),
        canMoveUp: canEdit && index > 0,
        canMoveDown: canEdit && index < value.length - 1,
        child: (runtimeType === "array" || runtimeType === "object")
          ? buildStructuredNodes(entry, { path: childPath, fieldLabels, itemType: "", canEdit, refNames, scopeTag })
          : null
      };
    });
    return {
      kind: "array",
      isArray: true,
      isObject: false,
      depth,
      pathKey,
      scopeTag,
      isEmpty: items.length === 0,
      count: items.length,
      itemType: itemType || "",
      hasFixedItemType: Boolean(itemType),
      items,
      canEdit
    };
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(([k, entry]) => {
      const childPath = [...path, k];
      const runtimeType = detectRuntimeValueType(entry);
      const displayLabel = Object.hasOwn(fieldLabels, k) ? fieldLabels[k] : "";
      const refName = (runtimeType === "string" && isFoundryUuidLike(entry))
        ? (refNames.get(entry.trim()) || "")
        : "";
      return {
        key: k,
        displayLabel: displayLabel || k,
        hasLabel: Boolean(displayLabel),
        pathKey: encodePath(childPath),
        runtimeType,
        isString: runtimeType === "string",
        isNumber: runtimeType === "number",
        isBoolean: runtimeType === "boolean",
        isArray: runtimeType === "array",
        isObject: runtimeType === "object",
        isNested: runtimeType === "array" || runtimeType === "object",
        primitiveValue: runtimeType === "boolean" ? Boolean(entry) : (entry === null || entry === undefined ? "" : String(entry)),
        refName,
        isUuidLike: runtimeType === "string" && isFoundryUuidLike(entry),
        child: (runtimeType === "array" || runtimeType === "object")
          ? buildStructuredNodes(entry, { path: childPath, fieldLabels, itemType: "", canEdit, refNames, scopeTag })
          : null
      };
    });
    return {
      kind: "object",
      isArray: false,
      isObject: true,
      depth,
      pathKey,
      scopeTag,
      isEmpty: entries.length === 0,
      count: entries.length,
      entries,
      canEdit
    };
  }

  return {
    kind: "primitive",
    isArray: false,
    isObject: false,
    depth,
    pathKey,
    scopeTag,
    isEmpty: false,
    count: 0,
    canEdit
  };
}

/**
 * 收集复杂值内所有形似 Foundry UUID 的字符串。
 * @param {*} value
 * @param {Set<string>} [out]
 * @returns {Set<string>}
 */
function collectUuidStrings(value, out = new Set()) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (isFoundryUuidLike(trimmed)) out.add(trimmed);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUuidStrings(item, out);
  } else if (isPlainObject(value)) {
    for (const v of Object.values(value)) collectUuidStrings(v, out);
  }
  return out;
}

/** 异步解析 UUID 列表为可辨认名称映射（失败静默跳过，保留原 ID） */
async function resolveUuidNames(value, targetMap) {
  const uuids = collectUuidStrings(value);
  for (const uuid of uuids) {
    if (targetMap.has(uuid)) continue;
    try {
      const doc = await fromUuid(uuid);
      if (doc?.name) targetMap.set(uuid, doc.name);
      else targetMap.set(uuid, "");
    } catch {
      targetMap.set(uuid, "");
    }
  }
}

/** 根据控件 DOM 的 value 构造类型化值 */
function readPrimitiveFromInput(el, runtimeType) {
  if (runtimeType === "boolean") return Boolean(el.checked);
  if (runtimeType === "number") return parseNumberInput(el.value);
  return String(el.value ?? "");
}

/**
 * 将容器内的嵌套结构树以纯 DOM API 渲染进指定挂载点（免递归 partial，确保转义安全）。
 * @param {HTMLElement} container
 * @param {object} nodeData 来自 buildStructuredNodes
 * @param {object} handlers 交互回调
 */
function renderStructuredTree(container, nodeData, handlers) {
  container.replaceChildren();
  const buildElement = (node) => {
    const wrap = document.createElement("div");
    wrap.className = `xjzl-struct-node is-${node.kind}`;
    wrap.dataset.depth = String(node.depth);

    if (node.isArray) {
      const list = document.createElement("div");
      list.className = "xjzl-struct-list";

      if (node.isEmpty) {
        const empty = document.createElement("div");
        empty.className = "xjzl-struct-empty";
        empty.textContent = game.i18n.localize("XJZL.Counters.ValueEditor.EmptyArray");
        list.appendChild(empty);
      } else {
        for (const item of node.items) {
          const row = document.createElement("div");
          row.className = item.isNested ? "xjzl-struct-row is-nested" : "xjzl-struct-row";

          const head = document.createElement("div");
          head.className = "xjzl-struct-row-head";

          const idxBadge = document.createElement("span");
          idxBadge.className = "xjzl-struct-index";
          idxBadge.textContent = item.label;
          head.appendChild(idxBadge);

          if (!item.isNested) {
            head.appendChild(createPrimitiveEditorControl(item, node.canEdit, node.scopeTag, handlers));
          } else {
            const typeTag = document.createElement("span");
            typeTag.className = "xjzl-struct-type-tag";
            typeTag.textContent = item.isArray
              ? game.i18n.format("XJZL.Counters.ValueEditor.ArrayCount", { count: item.child.count })
              : game.i18n.format("XJZL.Counters.ValueEditor.ObjectCount", { count: item.child.count });
            head.appendChild(typeTag);
          }

          if (node.canEdit) {
            const tools = document.createElement("div");
            tools.className = "xjzl-struct-row-tools";

            const upBtn = makeIconButton("fas fa-arrow-up", game.i18n.localize("XJZL.Counters.ValueEditor.MoveUp"), () => {
              handlers.onMoveItem(node.scopeTag, decodePath(node.pathKey), item.index, -1);
            });
            upBtn.disabled = !item.canMoveUp;
            tools.appendChild(upBtn);

            const downBtn = makeIconButton("fas fa-arrow-down", game.i18n.localize("XJZL.Counters.ValueEditor.MoveDown"), () => {
              handlers.onMoveItem(node.scopeTag, decodePath(node.pathKey), item.index, 1);
            });
            downBtn.disabled = !item.canMoveDown;
            tools.appendChild(downBtn);

            const delBtn = makeIconButton("fas fa-trash", game.i18n.localize("XJZL.UI.Delete"), () => {
              handlers.onDeleteNode(node.scopeTag, decodePath(item.pathKey));
            }, "is-danger");
            tools.appendChild(delBtn);

            head.appendChild(tools);
          }

          row.appendChild(head);
          if (item.isNested && item.child) {
            const nestedWrap = document.createElement("div");
            nestedWrap.className = "xjzl-struct-nested";
            nestedWrap.appendChild(buildElement(item.child));
            row.appendChild(nestedWrap);
          }
          list.appendChild(row);
        }
      }

      wrap.appendChild(list);

      if (node.canEdit) {
        const addBar = document.createElement("div");
        addBar.className = "xjzl-struct-add-bar";

        let typeSelect = null;
        if (!node.hasFixedItemType) {
          typeSelect = document.createElement("select");
          typeSelect.className = "xjzl-struct-type-select";
          for (const t of ["string", "number", "boolean", "object", "array"]) {
            const opt = document.createElement("option");
            opt.value = t;
            opt.textContent = game.i18n.localize(COUNTER_TYPE_LABEL_KEYS[t]);
            typeSelect.appendChild(opt);
          }
          addBar.appendChild(typeSelect);
        }

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "xjzl-counter-btn is-subtle";
        const icon = document.createElement("i");
        icon.className = "fas fa-plus";
        icon.setAttribute("aria-hidden", "true");
        addBtn.appendChild(icon);
        const span = document.createElement("span");
        span.textContent = node.isEmpty
          ? game.i18n.localize("XJZL.Counters.ValueEditor.AddFirstItem")
          : game.i18n.localize("XJZL.Counters.ValueEditor.AddItem");
        addBtn.appendChild(span);
        addBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          const chosenType = node.hasFixedItemType ? node.itemType : (typeSelect?.value || "string");
          handlers.onAddArrayItem(node.scopeTag, decodePath(node.pathKey), chosenType);
        });
        addBar.appendChild(addBtn);
        wrap.appendChild(addBar);
      }

      return wrap;
    }

    if (node.isObject) {
      const list = document.createElement("div");
      list.className = "xjzl-struct-list";

      if (node.isEmpty) {
        const empty = document.createElement("div");
        empty.className = "xjzl-struct-empty";
        empty.textContent = game.i18n.localize("XJZL.Counters.ValueEditor.EmptyObject");
        list.appendChild(empty);
      } else {
        for (const entry of node.entries) {
          const row = document.createElement("div");
          row.className = entry.isNested ? "xjzl-struct-row is-nested" : "xjzl-struct-row";

          const head = document.createElement("div");
          head.className = "xjzl-struct-row-head";

          const keyWrap = document.createElement("div");
          keyWrap.className = "xjzl-struct-key-wrap";
          const labelSpan = document.createElement("span");
          labelSpan.className = "xjzl-struct-key-label";
          labelSpan.textContent = entry.displayLabel;
          keyWrap.appendChild(labelSpan);
          if (entry.hasLabel && entry.displayLabel !== entry.key) {
            const rawKeySpan = document.createElement("span");
            rawKeySpan.className = "xjzl-struct-key-raw";
            rawKeySpan.textContent = entry.key;
            keyWrap.appendChild(rawKeySpan);
          }
          head.appendChild(keyWrap);

          if (!entry.isNested) {
            head.appendChild(createPrimitiveEditorControl(entry, node.canEdit, node.scopeTag, handlers));
          } else {
            const typeTag = document.createElement("span");
            typeTag.className = "xjzl-struct-type-tag";
            typeTag.textContent = entry.isArray
              ? game.i18n.format("XJZL.Counters.ValueEditor.ArrayCount", { count: entry.child.count })
              : game.i18n.format("XJZL.Counters.ValueEditor.ObjectCount", { count: entry.child.count });
            head.appendChild(typeTag);
          }

          if (node.canEdit) {
            const tools = document.createElement("div");
            tools.className = "xjzl-struct-row-tools";
            const delBtn = makeIconButton("fas fa-trash", game.i18n.localize("XJZL.UI.Delete"), () => {
              handlers.onDeleteNode(node.scopeTag, decodePath(entry.pathKey));
            }, "is-danger");
            tools.appendChild(delBtn);
            head.appendChild(tools);
          }

          row.appendChild(head);
          if (entry.isNested && entry.child) {
            const nestedWrap = document.createElement("div");
            nestedWrap.className = "xjzl-struct-nested";
            nestedWrap.appendChild(buildElement(entry.child));
            row.appendChild(nestedWrap);
          }
          list.appendChild(row);
        }
      }

      wrap.appendChild(list);

      if (node.canEdit) {
        const addBar = document.createElement("div");
        addBar.className = "xjzl-struct-add-bar is-object-add";

        const keyInput = document.createElement("input");
        keyInput.type = "text";
        keyInput.className = "xjzl-struct-key-input";
        keyInput.placeholder = game.i18n.localize("XJZL.Counters.ValueEditor.NewFieldKeyPlaceholder");
        addBar.appendChild(keyInput);

        const typeSelect = document.createElement("select");
        typeSelect.className = "xjzl-struct-type-select";
        for (const t of ["string", "number", "boolean", "object", "array"]) {
          const opt = document.createElement("option");
          opt.value = t;
          opt.textContent = game.i18n.localize(COUNTER_TYPE_LABEL_KEYS[t]);
          typeSelect.appendChild(opt);
        }
        addBar.appendChild(typeSelect);

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "xjzl-counter-btn is-subtle";
        const icon = document.createElement("i");
        icon.className = "fas fa-plus";
        icon.setAttribute("aria-hidden", "true");
        addBtn.appendChild(icon);
        const span = document.createElement("span");
        span.textContent = node.isEmpty
          ? game.i18n.localize("XJZL.Counters.ValueEditor.AddFirstField")
          : game.i18n.localize("XJZL.Counters.ValueEditor.AddField");
        addBtn.appendChild(span);
        addBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          handlers.onAddObjectProperty(node.scopeTag, decodePath(node.pathKey), keyInput.value, typeSelect.value);
        });
        addBar.appendChild(addBtn);
        wrap.appendChild(addBar);
      }

      return wrap;
    }

    return wrap;
  };

  container.appendChild(buildElement(nodeData));
}

function makeIconButton(iconClass, tooltip, onClick, extraClass = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `xjzl-counter-icon-btn ${extraClass}`.trim();
  btn.dataset.tooltip = tooltip;
  btn.setAttribute("aria-label", tooltip);
  const icon = document.createElement("i");
  icon.className = iconClass;
  icon.setAttribute("aria-hidden", "true");
  btn.appendChild(icon);
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    onClick();
  });
  return btn;
}

function createPrimitiveEditorControl(item, canEdit, scopeTag, handlers) {
  const box = document.createElement("div");
  box.className = "xjzl-struct-value-box";

  if (item.isBoolean) {
    const label = document.createElement("label");
    label.className = "xjzl-counter-switch is-compact";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(item.primitiveValue);
    input.disabled = !canEdit;
    input.addEventListener("change", () => {
      handlers.onUpdatePrimitive(scopeTag, decodePath(item.pathKey), "boolean", input);
    });
    const text = document.createElement("span");
    text.textContent = input.checked
      ? game.i18n.localize("XJZL.Counters.BoolYes")
      : game.i18n.localize("XJZL.Counters.BoolNo");
    label.appendChild(input);
    label.appendChild(text);
    box.appendChild(label);
    return box;
  }

  const input = document.createElement("input");
  input.type = item.isNumber ? "number" : "text";
  if (item.isNumber) input.step = "any";
  input.className = "xjzl-struct-primitive-input";
  input.value = String(item.primitiveValue ?? "");
  input.disabled = !canEdit;
  input.addEventListener("change", () => {
    handlers.onUpdatePrimitive(scopeTag, decodePath(item.pathKey), item.runtimeType, input);
  });
  box.appendChild(input);

  if (item.isUuidLike && item.refName) {
    const refBadge = document.createElement("span");
    refBadge.className = "xjzl-struct-ref-badge";
    refBadge.dataset.tooltip = game.i18n.localize("XJZL.Counters.ValueEditor.ReferenceTooltip");
    const refIcon = document.createElement("i");
    refIcon.className = "fas fa-link";
    refIcon.setAttribute("aria-hidden", "true");
    refBadge.appendChild(refIcon);
    const refText = document.createElement("span");
    refText.textContent = item.refName;
    refBadge.appendChild(refText);
    box.appendChild(refBadge);
  }

  return box;
}

/* ================================================================ */
/*  1. 新建自定义 / 编辑配置弹窗                                      */
/* ================================================================ */

export class XJZLCounterConfigDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["xjzl-counter-config-window", "theme-dark"],
    position: { width: 540, height: "auto" },
    window: {
      title: "XJZL.Counters.Config.CreateTitle",
      icon: "fas fa-sliders",
      resizable: true
    },
    form: {
      closeOnSubmit: false,
      submitOnChange: false
    },
    actions: {
      submitConfig: XJZLCounterConfigDialog.prototype._onSubmitConfig,
      cancelConfig: XJZLCounterConfigDialog.prototype._onCancel,
      restoreDefaults: XJZLCounterConfigDialog.prototype._onRestoreDefaults,
      addChoiceRow: XJZLCounterConfigDialog.prototype._onAddChoiceRow,
      removeChoiceRow: XJZLCounterConfigDialog.prototype._onRemoveChoiceRow,
      addLabelRow: XJZLCounterConfigDialog.prototype._onAddLabelRow,
      removeLabelRow: XJZLCounterConfigDialog.prototype._onRemoveLabelRow,
      reloadFromRemote: XJZLCounterConfigDialog.prototype._onReloadFromRemote
    }
  };

  static PARTS = {
    main: {
      template: "systems/xjzl-system/templates/apps/counter-config-dialog.hbs",
      scrollable: [".xjzl-counter-config-scroll"]
    }
  };

  constructor(options = {}) {
    super(options);
    this.actor = options.actor;
    this.mode = options.mode === "configure" ? "configure" : "create";
    this.recordId = options.recordId || null;
    this._onSaved = typeof options.onSaved === "function" ? options.onSaved : null;
    this._errorMessage = "";
    this._hasRemoteConflict = false;
    this._refNames = new Map();
    this._updateHookId = null;

    const existing = this.mode === "configure" && this.recordId
      ? game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id: this.recordId })
      : null;
    this._baseRecord = existing ? cloneCounterValue(existing) : null;
    this._draft = this._buildInitialDraft(existing);
  }

  _initializeApplicationOptions(options) {
    const appOptions = super._initializeApplicationOptions(options);
    const mode = options.mode === "configure" ? "configure" : "create";
    appOptions.id = `xjzl-counter-config-${mode}-${foundry.utils.randomID()}`;
    appOptions.window.title = mode === "configure"
      ? game.i18n.localize("XJZL.Counters.Config.EditTitle")
      : game.i18n.localize("XJZL.Counters.Config.CreateTitle");
    return appOptions;
  }

  _buildInitialDraft(existing) {
    if (existing) {
      const choices = isPlainObject(existing.choices) ? existing.choices : {};
      const fieldLabels = isPlainObject(existing.fieldLabels) ? existing.fieldLabels : {};
      return {
        name: existing.name || existing.key || "",
        type: existing.type || "number",
        description: existing.description || "",
        reset: existing.reset || "manual",
        display: existing.display || "panel",
        min: typeof existing.min === "number" ? String(existing.min) : "",
        max: typeof existing.max === "number" ? String(existing.max) : "",
        initialNumber: existing.type === "number" ? String(existing.initial ?? 0) : "0",
        initialBool: existing.type === "boolean" ? Boolean(existing.initial) : false,
        initialString: existing.type === "string" ? String(existing.initial ?? "") : "",
        initialSelect: existing.type === "select" ? (existing.initial ?? "") : "",
        initialComplex: (existing.type === "array" || existing.type === "object")
          ? cloneCounterValue(existing.initial ?? defaultInitialForType(existing.type))
          : null,
        itemType: existing.itemType || "",
        choiceRows: Object.entries(choices).map(([value, label]) => ({ value, label: String(label) })),
        fieldLabelRows: Object.entries(fieldLabels).map(([key, label]) => ({ key, label: String(label) }))
      };
    }
    return {
      name: "",
      type: "number",
      description: "",
      reset: "manual",
      display: "pinned",
      min: "",
      max: "",
      initialNumber: "0",
      valueNumber: "0",
      initialBool: false,
      valueBool: false,
      initialString: "",
      valueString: "",
      initialSelect: "",
      valueSelect: "",
      initialComplex: [],
      valueComplex: [],
      itemType: "",
      choiceRows: [
        { value: "option_a", label: "选项一" },
        { value: "option_b", label: "选项二" }
      ],
      fieldLabelRows: []
    };
  }

  _matchesActorOrBase(doc) {
    if (!doc?.uuid || !this.actor?.uuid) return false;
    if (doc.uuid === this.actor.uuid) return true;
    if (!this.actor.isToken || this.actor.token?.actorLink === true) return false;
    const baseUuid = this.actor.token?.baseActor?.uuid
      ?? (this.actor.token?.actorId ? `Actor.${this.actor.token.actorId}` : null);
    return Boolean(baseUuid && doc.uuid === baseUuid);
  }

  _showConflictBannerInPlace() {
    const banner = this.element?.querySelector(".xjzl-cm-conflict-banner");
    if (banner) banner.hidden = false;
  }

  _onFirstRender(context, options) {
    super._onFirstRender(context, options);
    if (this.mode === "configure" && this.actor?.uuid) {
      this._updateHookId = Hooks.on("updateActor", (doc, changes) => {
        if (!this._matchesActorOrBase(doc)) return;
        if (!foundry.utils.hasProperty(changes, "system.counters")) return;
        const latest = game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id: this.recordId });
        if (!latest || !deepEqualJson(latest, this._baseRecord)) {
          this._hasRemoteConflict = true;
          // 就地显示冲突条，避免重绘丢弃尚未失焦的嵌套输入草稿
          this._showConflictBannerInPlace();
        }
      });
    }
  }

  _onClose(options) {
    if (this._updateHookId !== null) {
      Hooks.off("updateActor", this._updateHookId);
      this._updateHookId = null;
    }
    return super._onClose(options);
  }

  async _prepareContext() {
    const isEdit = this.mode === "configure";
    const type = this._draft.type;
    if (type === "array" || type === "object") {
      await resolveUuidNames(this._draft.initialComplex, this._refNames);
      if (!isEdit) await resolveUuidNames(this._draft.valueComplex, this._refNames);
    }

    const base = this._baseRecord;
    const canEdit = Boolean(this.actor?.isOwner);
    const hasDefaults = Boolean(isEdit && isPlainObject(base?.defaults) && Object.keys(base.defaults).length > 0);
    const isAutomated = Boolean(isEdit && base?.custom !== true);

    return {
      isEdit,
      isCreate: !isEdit,
      canEdit,
      actorName: this.actor?.name || "",
      errorMessage: this._errorMessage,
      hasRemoteConflict: this._hasRemoteConflict,
      isAutomated,
      hasDefaults,
      immutableKey: base?.key || "",
      immutableScopeLabel: base ? game.i18n.localize(COUNTER_SCOPE_LABEL_KEYS[base.scope] || COUNTER_SCOPE_LABEL_KEYS.actor) : "",
      immutableTypeLabel: game.i18n.localize(COUNTER_TYPE_LABEL_KEYS[type] || COUNTER_TYPE_LABEL_KEYS.string),
      immutableSourceName: base?.source?.name || "",
      draft: this._draft,
      isNumber: type === "number",
      isBoolean: type === "boolean",
      isString: type === "string",
      isSelect: type === "select",
      isArray: type === "array",
      isObject: type === "object",
      isComplex: type === "array" || type === "object",
      typeOptions: COUNTER_TYPES.map(t => ({
        value: t,
        label: game.i18n.localize(COUNTER_TYPE_LABEL_KEYS[t]),
        selected: t === type
      })),
      resetOptions: COUNTER_RESETS.map(r => ({
        value: r,
        label: game.i18n.localize(COUNTER_RESET_LABEL_KEYS[r]),
        selected: r === this._draft.reset
      })),
      displayOptions: COUNTER_DISPLAYS.map(d => ({
        value: d,
        label: game.i18n.localize(COUNTER_DISPLAY_LABEL_KEYS[d]),
        selected: d === this._draft.display
      })),
      itemTypeOptions: ARRAY_ITEM_TYPES.map(it => ({
        value: it,
        label: it ? game.i18n.localize(COUNTER_TYPE_LABEL_KEYS[it]) : game.i18n.localize("XJZL.Counters.Config.AnyItemType"),
        selected: it === (this._draft.itemType || "")
      })),
      selectPreviewOptions: this._getSelectPreviewOptions()
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    // 同步文本/选择/复选输入至 _draft（不触发重绘）
    root.querySelectorAll("[data-draft-field]").forEach(el => {
      const field = el.dataset.draftField;
      const evName = (el.tagName === "SELECT" || el.type === "checkbox") ? "change" : "input";
      el.addEventListener(evName, () => {
        if (field === "type" && this.mode === "create") {
          const nextType = el.value;
          this._draft.type = nextType;
          if (nextType === "array") {
            this._draft.initialComplex = [];
            this._draft.valueComplex = [];
          } else if (nextType === "object") {
            this._draft.initialComplex = {};
            this._draft.valueComplex = {};
          }
          this._errorMessage = "";
          this.render({ force: true });
          return;
        }
        if (field === "itemType") {
          this._draft.itemType = el.value;
          this.render({ force: true });
          return;
        }
        if (el.type === "checkbox") this._draft[field] = el.checked;
        else this._draft[field] = el.value;
      });
    });

    // 同步选项行
    root.querySelectorAll("[data-choice-idx]").forEach(el => {
      const idx = Number(el.dataset.choiceIdx);
      const part = el.dataset.choicePart;
      el.addEventListener("input", () => {
        if (this._draft.choiceRows[idx]) this._draft.choiceRows[idx][part] = el.value;
      });
      el.addEventListener("change", () => {
        if (this._draft.choiceRows[idx]) this._draft.choiceRows[idx][part] = el.value;
        this._syncSelectDropdowns(root);
      });
    });

    // 同步字段中文标签行
    root.querySelectorAll("[data-label-idx]").forEach(el => {
      const idx = Number(el.dataset.labelIdx);
      const part = el.dataset.labelPart;
      el.addEventListener("input", () => {
        if (this._draft.fieldLabelRows[idx]) this._draft.fieldLabelRows[idx][part] = el.value;
      });
    });

    // 复杂初值 / 当前值结构化编辑树
    const fieldLabels = this._safeFieldLabelsMap();
    const handlers = this._buildTreeHandlers();
    const initMount = root.querySelector("[data-struct-mount='initial']");
    if (initMount && (this._draft.type === "array" || this._draft.type === "object")) {
      const node = buildStructuredNodes(this._draft.initialComplex, {
        path: [],
        fieldLabels,
        itemType: this._draft.type === "array" ? this._draft.itemType : "",
        canEdit: Boolean(this.actor?.isOwner),
        refNames: this._refNames,
        scopeTag: "initial"
      });
      renderStructuredTree(initMount, node, handlers);
    }

    const valMount = root.querySelector("[data-struct-mount='value']");
    if (valMount && this.mode === "create" && (this._draft.type === "array" || this._draft.type === "object")) {
      const node = buildStructuredNodes(this._draft.valueComplex, {
        path: [],
        fieldLabels,
        itemType: this._draft.type === "array" ? this._draft.itemType : "",
        canEdit: Boolean(this.actor?.isOwner),
        refNames: this._refNames,
        scopeTag: "value"
      });
      renderStructuredTree(valMount, node, handlers);
    }
  }

  _safeFieldLabelsMap() {
    try {
      return parseFieldLabelsFromRows(this._draft.fieldLabelRows) || {};
    } catch {
      return {};
    }
  }

  /** 统一计算选项键（原样保留已有键，仅对新增键去除首尾空白）及下拉选中态 */
  _getSelectPreviewOptions() {
    const preserved = new Set(Object.keys(this._baseRecord?.choices || {}));
    const resolveKey = (raw) => {
      const str = String(raw ?? "");
      return preserved.has(str) ? str : str.trim();
    };
    const initStr = this._draft.initialSelect === null || this._draft.initialSelect === undefined
      ? ""
      : String(this._draft.initialSelect);
    const valStr = this._draft.valueSelect === null || this._draft.valueSelect === undefined
      ? ""
      : String(this._draft.valueSelect);
    return this._draft.choiceRows
      .map(r => ({ value: resolveKey(r.value), label: String(r.label ?? "").trim() }))
      .filter(r => r.value && r.label)
      .map(r => ({
        ...r,
        selectedInitial: initStr !== "" && r.value === initStr,
        selectedValue: valStr !== "" && r.value === valStr
      }));
  }

  _syncSelectDropdowns(root) {
    const validRows = this._getSelectPreviewOptions();
    for (const sel of root.querySelectorAll("select[data-draft-field='initialSelect'], select[data-draft-field='valueSelect']")) {
      const field = sel.dataset.draftField;
      const prevRaw = this._draft[field];
      const prevStr = prevRaw === null || prevRaw === undefined ? "" : String(prevRaw);
      sel.replaceChildren();
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = game.i18n.localize("XJZL.Counters.Unselected");
      sel.appendChild(emptyOpt);
      for (const r of validRows) {
        const opt = document.createElement("option");
        opt.value = r.value;
        opt.textContent = r.label;
        if (prevStr !== "" && opt.value === prevStr) opt.selected = true;
        sel.appendChild(opt);
      }
      if (prevStr !== "" && !validRows.some(r => r.value === prevStr)) {
        this._draft[field] = "";
      }
    }
  }

  _buildTreeHandlers() {
    const targetFor = (scopeTag) => scopeTag === "initial" ? "initialComplex" : "valueComplex";
    return {
      onUpdatePrimitive: (scopeTag, path, runtimeType, inputEl) => {
        try {
          const prop = targetFor(scopeTag);
          const nextVal = readPrimitiveFromInput(inputEl, runtimeType);
          this._draft[prop] = setValueAtPath(this._draft[prop], path, nextVal);
          this._errorMessage = "";
          if (runtimeType === "boolean" || isFoundryUuidLike(nextVal)) {
            this.render({ force: true });
          }
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onAddArrayItem: (scopeTag, path, itemType) => {
        try {
          const prop = targetFor(scopeTag);
          this._draft[prop] = addArrayItemAtPath(this._draft[prop], path, defaultValueForItemType(itemType));
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onMoveItem: (scopeTag, path, index, delta) => {
        try {
          const prop = targetFor(scopeTag);
          this._draft[prop] = moveArrayItemAtPath(this._draft[prop], path, index, delta);
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onDeleteNode: (scopeTag, path) => {
        try {
          const prop = targetFor(scopeTag);
          this._draft[prop] = deleteNodeAtPath(this._draft[prop], path);
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onAddObjectProperty: (scopeTag, path, rawKey, valueType) => {
        try {
          const prop = targetFor(scopeTag);
          this._draft[prop] = addObjectPropertyAtPath(this._draft[prop], path, rawKey, defaultValueForItemType(valueType));
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      }
    };
  }

  _onAddChoiceRow(event) {
    event.preventDefault();
    this._draft.choiceRows.push({ value: "", label: "" });
    this.render({ force: true });
  }

  _onRemoveChoiceRow(event, target) {
    event.preventDefault();
    const idx = Number(target.dataset.index);
    if (Number.isInteger(idx)) this._draft.choiceRows.splice(idx, 1);
    this.render({ force: true });
  }

  _onAddLabelRow(event) {
    event.preventDefault();
    this._draft.fieldLabelRows.push({ key: "", label: "" });
    this.render({ force: true });
  }

  _onRemoveLabelRow(event, target) {
    event.preventDefault();
    const idx = Number(target.dataset.index);
    if (Number.isInteger(idx)) this._draft.fieldLabelRows.splice(idx, 1);
    this.render({ force: true });
  }

  _onCancel(event) {
    event.preventDefault();
    this.close();
  }

  _onReloadFromRemote(event) {
    event.preventDefault();
    if (this.mode !== "configure") return;
    const latest = game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id: this.recordId });
    if (!latest) {
      ui.notifications.warn(game.i18n.localize("XJZL.Counters.Errors.RecordDeleted"));
      this.close();
      return;
    }
    this._baseRecord = cloneCounterValue(latest);
    this._draft = this._buildInitialDraft(latest);
    this._hasRemoteConflict = false;
    this._errorMessage = "";
    this.render({ force: true });
  }

  async _onRestoreDefaults(event) {
    event.preventDefault();
    if (this.mode !== "configure" || !this._baseRecord) return;
    try {
      await game.xjzl.api.counters.forActor(this.actor).restoreDefaults(this._baseRecord.key, { id: this._baseRecord.id });
      ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.RestoredDefaults", { name: this._baseRecord.name }));
      this._onSaved?.();
      this.close();
    } catch (err) {
      this._errorMessage = err.message || String(err);
      ui.notifications.error(this._errorMessage);
      this.render({ force: true });
    }
  }

  async _onSubmitConfig(event) {
    event.preventDefault();
    const api = game.xjzl.api.counters.forActor(this.actor);
    try {
      if (this.mode === "create") {
        const spec = this._buildCreateSpec();
        const created = await api.createCustom(spec);
        ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.Created", { name: created.name }));
        this._onSaved?.(created);
        this.close();
        return;
      }

      if (!this._baseRecord) throw new Error(game.i18n.localize("XJZL.Counters.Errors.RecordDeleted"));
      if (this._hasRemoteConflict) {
        this._errorMessage = game.i18n.localize("XJZL.Counters.Conflict.ConfigUpdated");
        this.render({ force: true });
        return;
      }
      const patch = this._buildConfigPatch(this._baseRecord);
      if (Object.keys(patch).length === 0) {
        this.close();
        return;
      }
      const updated = await api.configure(this._baseRecord.key, patch, {
        id: this._baseRecord.id,
        expectedRecord: this._baseRecord
      });
      ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.ConfigSaved", { name: updated.name }));
      this._onSaved?.(updated);
      this.close();
    } catch (err) {
      if (err?.code === "CONFLICT") this._hasRemoteConflict = true;
      this._errorMessage = err.message || String(err);
      this.render({ force: true });
    }
  }

  _buildCreateSpec() {
    const d = this._draft;
    const raw = {
      name: d.name,
      type: d.type,
      description: d.description,
      reset: d.reset,
      display: d.display
    };
    if (d.type === "number") {
      raw.min = d.min;
      raw.max = d.max;
      raw.initial = d.initialNumber;
      raw.value = d.valueNumber;
    } else if (d.type === "boolean") {
      raw.initial = d.initialBool;
      raw.value = d.valueBool;
    } else if (d.type === "string") {
      raw.initial = d.initialString;
      raw.value = d.valueString;
    } else if (d.type === "select") {
      raw.choiceRows = d.choiceRows;
      raw.initial = d.initialSelect;
      raw.value = d.valueSelect;
    } else if (d.type === "array") {
      raw.itemType = d.itemType || undefined;
      raw.fieldLabelRows = d.fieldLabelRows;
      raw.initial = d.initialComplex;
      raw.value = d.valueComplex;
    } else {
      raw.fieldLabelRows = d.fieldLabelRows;
      raw.initial = d.initialComplex;
      raw.value = d.valueComplex;
    }
    return validateCustomCounterSpec(raw);
  }

  _buildConfigPatch(base) {
    const d = this._draft;
    const patch = {};
    const nextName = String(d.name ?? "").trim();
    if (!nextName) throw new TypeError(game.i18n.localize("XJZL.Counters.Errors.EmptyName"));
    if (nextName !== base.name) patch.name = nextName;

    const nextDesc = String(d.description ?? "").trim() || null;
    if ((nextDesc || undefined) !== base.description) patch.description = nextDesc;

    if (d.reset !== base.reset) patch.reset = d.reset;
    if (d.display !== base.display) patch.display = d.display;

    if (base.type === "number") {
      const nextMin = d.min.trim() === "" ? null : parseNumberInput(d.min);
      const nextMax = d.max.trim() === "" ? null : parseNumberInput(d.max);
      if ((nextMin ?? undefined) !== base.min) patch.min = nextMin;
      if ((nextMax ?? undefined) !== base.max) patch.max = nextMax;
      const nextInit = parseNumberInput(d.initialNumber);
      if (nextInit !== base.initial) patch.initial = nextInit;
    } else if (base.type === "boolean") {
      const nextInit = Boolean(d.initialBool);
      if (nextInit !== base.initial) patch.initial = nextInit;
    } else if (base.type === "string") {
      const nextInit = String(d.initialString ?? "");
      if (nextInit !== base.initial) patch.initial = nextInit;
    } else if (base.type === "select") {
      const nextChoices = parseChoicesFromRows(d.choiceRows, {
        preserveKeys: Object.keys(base.choices || {})
      });
      if (!deepEqualJson(nextChoices, base.choices || {})) patch.choices = nextChoices;
      let nextInit;
      if (d.initialSelect === "" || d.initialSelect === null || d.initialSelect === undefined) {
        nextInit = null;
      } else if (base.initial !== null && base.initial !== undefined && String(base.initial) === String(d.initialSelect)) {
        // 用户未改选初始项时保留原始类型（例如数字 1 而非字符串 "1"）
        nextInit = base.initial;
      } else {
        nextInit = d.initialSelect;
      }
      if (!deepEqualJson(nextInit, base.initial)) patch.initial = nextInit;
    } else if (base.type === "array") {
      const nextItemType = d.itemType || null;
      if ((nextItemType ?? undefined) !== base.itemType) patch.itemType = nextItemType;
      const nextLabels = parseFieldLabelsFromRows(d.fieldLabelRows) || null;
      if (!deepEqualJson(nextLabels ?? undefined, base.fieldLabels)) patch.fieldLabels = nextLabels;
      if (!deepEqualJson(d.initialComplex, base.initial)) patch.initial = cloneCounterValue(d.initialComplex);
    } else if (base.type === "object") {
      const nextLabels = parseFieldLabelsFromRows(d.fieldLabelRows) || null;
      if (!deepEqualJson(nextLabels ?? undefined, base.fieldLabels)) patch.fieldLabels = nextLabels;
      if (!deepEqualJson(d.initialComplex, base.initial)) patch.initial = cloneCounterValue(d.initialComplex);
    }
    return patch;
  }
}

/* ================================================================ */
/*  2. 数组 / 对象 复杂值结构化编辑弹窗                                */
/* ================================================================ */

export class XJZLCounterValueDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["xjzl-counter-value-window", "theme-dark"],
    position: { width: 520, height: "auto" },
    window: {
      title: "XJZL.Counters.ValueEditor.Title",
      icon: "fas fa-list",
      resizable: true
    },
    form: {
      closeOnSubmit: false,
      submitOnChange: false
    },
    actions: {
      saveValue: XJZLCounterValueDialog.prototype._onSave,
      cancelValue: XJZLCounterValueDialog.prototype._onCancel,
      reloadFromRemote: XJZLCounterValueDialog.prototype._onReloadFromRemote
    }
  };

  static PARTS = {
    main: {
      template: "systems/xjzl-system/templates/apps/counter-value-dialog.hbs",
      scrollable: [".xjzl-counter-value-scroll"]
    }
  };

  constructor(options = {}) {
    super(options);
    this.actor = options.actor;
    this.recordId = options.recordId;
    this._onSaved = typeof options.onSaved === "function" ? options.onSaved : null;
    this._errorMessage = "";
    this._hasRemoteConflict = false;
    this._refNames = new Map();
    this._updateHookId = null;

    const existing = game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id: this.recordId });
    this._baseRecord = existing ? cloneCounterValue(existing) : null;
    this._draftValue = existing ? cloneCounterValue(existing.value) : null;
  }

  _initializeApplicationOptions(options) {
    const appOptions = super._initializeApplicationOptions(options);
    appOptions.id = `xjzl-counter-value-${foundry.utils.randomID()}`;
    const existing = game.xjzl.api.counters.forActor(options.actor).getRecord(null, { id: options.recordId });
    appOptions.window.title = game.i18n.format("XJZL.Counters.ValueEditor.WindowTitle", {
      name: existing?.name || existing?.key || ""
    });
    return appOptions;
  }

  _matchesActorOrBase(doc) {
    if (!doc?.uuid || !this.actor?.uuid) return false;
    if (doc.uuid === this.actor.uuid) return true;
    if (!this.actor.isToken || this.actor.token?.actorLink === true) return false;
    const baseUuid = this.actor.token?.baseActor?.uuid
      ?? (this.actor.token?.actorId ? `Actor.${this.actor.token.actorId}` : null);
    return Boolean(baseUuid && doc.uuid === baseUuid);
  }

  _showConflictBannerInPlace() {
    const banner = this.element?.querySelector(".xjzl-cm-conflict-banner");
    if (banner) banner.hidden = false;
  }

  _onFirstRender(context, options) {
    super._onFirstRender(context, options);
    if (this.actor?.uuid) {
      this._updateHookId = Hooks.on("updateActor", (doc, changes) => {
        if (!this._matchesActorOrBase(doc)) return;
        if (!foundry.utils.hasProperty(changes, "system.counters")) return;
        const latest = game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id: this.recordId });
        if (!latest || !deepEqualJson(latest, this._baseRecord)) {
          this._hasRemoteConflict = true;
          // 就地显示冲突条，避免重绘丢弃尚未失焦的嵌套输入草稿
          this._showConflictBannerInPlace();
        }
      });
    }
  }

  _onClose(options) {
    if (this._updateHookId !== null) {
      Hooks.off("updateActor", this._updateHookId);
      this._updateHookId = null;
    }
    return super._onClose(options);
  }

  async _prepareContext() {
    if (this._draftValue !== null && this._draftValue !== undefined) {
      await resolveUuidNames(this._draftValue, this._refNames);
    }
    const base = this._baseRecord;
    return {
      missing: !base,
      canEdit: Boolean(this.actor?.isOwner) && Boolean(base),
      recordName: base?.name || base?.key || "",
      recordKey: base?.key || "",
      recordDescription: base?.description || "",
      sourceName: base?.source?.name || "",
      typeLabel: base ? game.i18n.localize(COUNTER_TYPE_LABEL_KEYS[base.type] || COUNTER_TYPE_LABEL_KEYS.string) : "",
      hasRemoteConflict: this._hasRemoteConflict,
      errorMessage: this._errorMessage
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const mount = this.element.querySelector("[data-struct-mount='main']");
    if (!mount || !this._baseRecord) return;
    const base = this._baseRecord;
    const fieldLabels = isPlainObject(base.fieldLabels) ? base.fieldLabels : {};
    const node = buildStructuredNodes(this._draftValue, {
      path: [],
      fieldLabels,
      itemType: base.type === "array" ? (base.itemType || "") : "",
      canEdit: Boolean(this.actor?.isOwner),
      refNames: this._refNames,
      scopeTag: "main"
    });
    renderStructuredTree(mount, node, {
      onUpdatePrimitive: (_tag, path, runtimeType, inputEl) => {
        try {
          const nextVal = readPrimitiveFromInput(inputEl, runtimeType);
          this._draftValue = setValueAtPath(this._draftValue, path, nextVal);
          this._errorMessage = "";
          if (runtimeType === "boolean" || isFoundryUuidLike(nextVal)) {
            this.render({ force: true });
          }
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onAddArrayItem: (_tag, path, itemType) => {
        try {
          this._draftValue = addArrayItemAtPath(this._draftValue, path, defaultValueForItemType(itemType));
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onMoveItem: (_tag, path, index, delta) => {
        try {
          this._draftValue = moveArrayItemAtPath(this._draftValue, path, index, delta);
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onDeleteNode: (_tag, path) => {
        try {
          this._draftValue = deleteNodeAtPath(this._draftValue, path);
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      },
      onAddObjectProperty: (_tag, path, rawKey, valueType) => {
        try {
          this._draftValue = addObjectPropertyAtPath(this._draftValue, path, rawKey, defaultValueForItemType(valueType));
          this._errorMessage = "";
          this.render({ force: true });
        } catch (err) {
          this._errorMessage = err.message || String(err);
          this.render({ force: true });
        }
      }
    });
  }

  _onReloadFromRemote(event) {
    event.preventDefault();
    const latest = game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id: this.recordId });
    if (!latest) {
      ui.notifications.warn(game.i18n.localize("XJZL.Counters.Errors.RecordDeleted"));
      this.close();
      return;
    }
    this._baseRecord = cloneCounterValue(latest);
    this._draftValue = cloneCounterValue(latest.value);
    this._hasRemoteConflict = false;
    this._errorMessage = "";
    this.render({ force: true });
  }

  _onCancel(event) {
    event.preventDefault();
    this.close();
  }

  async _onSave(event) {
    event.preventDefault();
    if (!this._baseRecord) return;
    if (this._hasRemoteConflict) {
      this._errorMessage = game.i18n.localize("XJZL.Counters.Conflict.ValueUpdated");
      this.render({ force: true });
      return;
    }
    try {
      await game.xjzl.api.counters.forActor(this.actor).set(
        this._baseRecord.key,
        cloneCounterValue(this._draftValue),
        { id: this._baseRecord.id, expectedRecord: this._baseRecord }
      );
      this._onSaved?.();
      this.close();
    } catch (err) {
      if (err?.code === "CONFLICT") this._hasRemoteConflict = true;
      this._errorMessage = err.message || String(err);
      this.render({ force: true });
    }
  }
}
