/**
 * 角色计数器管理窗口（独立 ApplicationV2，严格绑定单个 Actor UUID 或非链接 Token 合成 Actor）。
 *
 * 职责：
 * - 通过 `game.xjzl.api.counters.forActor(actor)` 读取与写入，不直接暴露 `system.counters` 原始字符串或墓碑。
 * - 切换画布选中 Token 不会切换窗口绑定的角色。
 * - 提供搜索、筛选（全部/置顶/自动化/自定义）、独立隐藏初始值、新建自定义、行内编辑、显示模式切换、
 *   单项重置、批量重置/清除/删除、恢复默认配置与来源跳转。
 * - 订阅文档变更实现多客户端同步；打开期间短暂高亮变化行，不覆盖正在编辑的输入，冲突时提示重读。
 */
import { cloneCounterValue, deepEqualJson } from "../utils/counter-utils.mjs";
import {
  COUNTER_DISPLAY_LABEL_KEYS,
  buildCounterSnapshotMap,
  computeCounterDiffIds,
  formatSourceRichTextForTooltip,
  parseNumberInput,
  preparePanelRows,
  prepareQuickbarItems,
  resolveCounterSourceTooltipInfo
} from "../utils/counter-ui-utils.mjs";
import { closeCounterContextMenu, openCounterContextMenu } from "./counter-context-menu.mjs";
import { XJZLCounterConfigDialog, XJZLCounterValueDialog } from "./counter-editor-dialog.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/** 来源悬浮提示的最大描述字符数（防止超长招式撑满无法滚动的 Tooltip） */
const SOURCE_TOOLTIP_MAX_DESC_LENGTH = 360;

/** 检查 updateActor 的变更 diff 是否触及 system.counters */
function changesTouchCounters(changes) {
  if (!changes || typeof changes !== "object") return false;
  if (foundry.utils.hasProperty(changes, "system.counters")) return true;
  return Object.keys(changes).some(k => k === "system.counters" || k.startsWith("system.counters."));
}

/** 检查 updateActor 的变更 diff 是否触及 ownership（可能影响嵌入来源文档的查看权限） */
function changesTouchOwnership(changes) {
  if (!changes || typeof changes !== "object") return false;
  if (foundry.utils.hasProperty(changes, "ownership")) return true;
  return Object.keys(changes).some(k => k === "ownership" || k.startsWith("ownership."));
}

/** 构造用于区分链接角色与各非链接合成 Token Actor 的单例键 */
function actorMatchKey(actor) {
  return actor?.uuid ?? actor?.id ?? "unknown";
}

/** 构造 DOM ID 可用的安全键 */
function actorWindowKey(actor) {
  return actorMatchKey(actor).replace(/[^a-zA-Z0-9]/g, "-");
}

/** 安全转义 HTML（用于 DialogV2 确认文案） */
function escapeText(value) {
  return foundry.utils.escapeHTML(String(value ?? ""));
}

export class XJZLCounterManagerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    tag: "div",
    classes: ["xjzl-counter-manager-window", "theme-dark"],
    position: { width: 820, height: 600 },
    window: {
      title: "XJZL.Counters.Manager.Title",
      icon: "fas fa-sliders-h",
      resizable: true
    },
    actions: {
      setTab: XJZLCounterManagerApp.prototype._onSetTab,
      createCustom: XJZLCounterManagerApp.prototype._onCreateCustom,
      setFilter: XJZLCounterManagerApp.prototype._onSetFilter,
      toggleHideInitial: XJZLCounterManagerApp.prototype._onToggleHideInitial,
      clearFilters: XJZLCounterManagerApp.prototype._onClearFilters,
      stepNumber: XJZLCounterManagerApp.prototype._onStepNumber,
      toggleBoolean: XJZLCounterManagerApp.prototype._onToggleBoolean,
      editComplexValue: XJZLCounterManagerApp.prototype._onEditComplexValue,
      resetRow: XJZLCounterManagerApp.prototype._onResetRow,
      openRowMenu: XJZLCounterManagerApp.prototype._onOpenRowMenu,
      openSource: XJZLCounterManagerApp.prototype._onOpenSource,
      batchReset: XJZLCounterManagerApp.prototype._onBatchReset,
      batchRemove: XJZLCounterManagerApp.prototype._onBatchRemove,
      clearSelection: XJZLCounterManagerApp.prototype._onClearSelection,
      reloadConflict: XJZLCounterManagerApp.prototype._onReloadConflict,
      dismissConflict: XJZLCounterManagerApp.prototype._onDismissConflict
    }
  };

  static PARTS = {
    main: {
      template: "systems/xjzl-system/templates/apps/counter-manager.hbs",
      scrollable: [".xjzl-cm-list-scroll"]
    }
  };

  /** 类级实例表：按 Actor UUID 去重（覆盖首次渲染完成前的窗口） */
  static #instances = new Set();

  /**
   * 打开或聚焦指定 Actor 的计数器管理窗口。
   * @param {Actor} actor 目标角色/NPC/野兽（可为合成 Token Actor）
   * @returns {XJZLCounterManagerApp|null}
   */
  static openForActor(actor) {
    if (!actor || actor.type === "container") return null;
    const states = this.RENDER_STATES;
    const key = actorMatchKey(actor);
    for (const app of this.#instances) {
      if (actorMatchKey(app.actor) !== key) continue;
      if (app.state === states.RENDERED) {
        app.bringToFront();
        return app;
      }
      if (app.state === states.RENDERING || app.state === states.NONE) return app;
      this.#instances.delete(app);
    }
    const app = new XJZLCounterManagerApp({ actor });
    app.render({ force: true });
    return app;
  }

  constructor(options = {}) {
    super(options);
    this.actor = options.actor;
    this._filter = "all";
    this._query = "";
    this._hideInitial = false;
    this._selectedIds = new Set();
    this._highlightedIds = new Set();
    this._highlightTimers = new Map();
    this._prevSnapshot = null;
    this._editSessions = new Map();
    this._conflictNotice = null;
    this._hookIds = [];
    this._sourceAccessibleCache = new Map();
    this._sourceDocCache = new Map();
    this._pendingRemoteRefresh = false;
    // 打开时若有关注项则直达「关注」速览页；无关注项则直接落在「全部管理」避免空屏
    const initialFocusCount = prepareQuickbarItems(this._listRecords()).length;
    this._activeTab = initialFocusCount > 0 ? "focus" : "manage";

    XJZLCounterManagerApp.#instances.add(this);
  }

  _initializeApplicationOptions(options) {
    const appOptions = super._initializeApplicationOptions(options);
    const actor = options.actor;
    appOptions.id = `xjzl-counter-manager-${actorWindowKey(actor)}-${foundry.utils.randomID()}`;
    appOptions.window.title = game.i18n.format("XJZL.Counters.Manager.WindowTitle", {
      name: actor?.name ?? "?"
    });
    const offset = (XJZLCounterManagerApp.#instances.size % 6) * 24;
    if (offset > 0) {
      const width = Number(appOptions.position?.width) || 820;
      const height = Number(appOptions.position?.height) || 600;
      appOptions.position.left = Math.max(0, Math.round((window.innerWidth - width) / 2)) + offset;
      appOptions.position.top = Math.max(0, Math.round((window.innerHeight - height) / 2)) + offset;
    }
    return appOptions;
  }

  _onFirstRender(context, options) {
    super._onFirstRender(context, options);
    this._bindDocumentHooks();
  }

  _bindDocumentHooks() {
    this._unbindDocumentHooks();
    const bind = (hookName, fn) => {
      const id = Hooks.on(hookName, fn);
      this._hookIds.push([hookName, id]);
    };

    const getBaseActorUuid = () => {
      if (!this.actor?.isToken || this.actor?.token?.actorLink === true) return null;
      return this.actor.token?.baseActor?.uuid
        ?? (this.actor.token?.actorId ? `Actor.${this.actor.token.actorId}` : null);
    };

    const invalidateSources = (doc) => {
      if (!doc?.uuid) return;
      const prefix = `${doc.uuid}.`;
      const invalidated = [];
      for (const key of [...this._sourceAccessibleCache.keys()]) {
        if (key === doc.uuid || key.startsWith(prefix)) {
          this._sourceAccessibleCache.delete(key);
          this._sourceDocCache?.delete(key);
          invalidated.push(key);
        }
      }
      if (invalidated.length === 0 || !this.rendered) return;
      // 行内编辑期间会延迟重绘，先就地清理已失效按钮上的旧提示，同时保留编辑草稿
      this._clearInvalidatedSourceTooltips(invalidated);
      this._scheduleSafeRender();
    };

    bind("updateActor", (doc, changes) => {
      // 任意来源所属角色的权限变更都可能撤销/授予嵌入物品与 AE 的查看权限
      if (changesTouchOwnership(changes)) invalidateSources(doc);
      const isSelf = doc?.uuid === this.actor?.uuid;
      const baseUuid = getBaseActorUuid();
      const isBase = Boolean(baseUuid && doc?.uuid === baseUuid);
      if (!isSelf && !isBase) return;
      if (isSelf && typeof doc.name === "string" && this.window?.title) {
        // 同步角色改名后的窗口标题（非破坏性）
        const expected = game.i18n.format("XJZL.Counters.Manager.WindowTitle", { name: doc.name });
        if (this.title !== expected) {
          this.options.window.title = expected;
        }
      }
      if (!changesTouchCounters(changes)) return;
      this._handleCountersChanged();
    });

    bind("deleteActor", (doc) => {
      invalidateSources(doc);
      if (doc?.uuid === this.actor?.uuid) {
        ui.notifications.warn(game.i18n.localize("XJZL.Counters.Errors.ActorDeleted"));
        this.close({ animate: false });
      }
    });

    bind("deleteToken", (tokenDoc) => {
      if (tokenDoc?.actor) invalidateSources(tokenDoc.actor);
      if (this.actor?.isToken && tokenDoc?.id === this.actor.token?.id && tokenDoc?.parent?.id === this.actor.token?.parent?.id) {
        ui.notifications.warn(game.i18n.localize("XJZL.Counters.Errors.ActorDeleted"));
        this.close({ animate: false });
      }
    });

    bind("deleteItem", invalidateSources);
    bind("deleteActiveEffect", invalidateSources);
    bind("updateItem", invalidateSources);
    bind("updateActiveEffect", invalidateSources);
  }

  _unbindDocumentHooks() {
    for (const [hookName, id] of this._hookIds) {
      Hooks.off(hookName, id);
    }
    this._hookIds = [];
  }

  _clearHighlightTimers() {
    for (const timer of this._highlightTimers.values()) {
      window.clearTimeout(timer);
    }
    this._highlightTimers.clear();
  }

  _markHighlightedIds(ids) {
    for (const id of ids) {
      this._highlightedIds.add(id);
      const prevTimer = this._highlightTimers.get(id);
      if (prevTimer) window.clearTimeout(prevTimer);
      const timer = window.setTimeout(() => {
        this._highlightedIds.delete(id);
        this._highlightTimers.delete(id);
        const escaped = CSS.escape(id);
        this.element?.querySelectorAll(`[data-counter-id="${escaped}"].is-just-updated`)
          .forEach(el => el.classList.remove("is-just-updated"));
      }, 1500);
      this._highlightTimers.set(id, timer);
    }
  }

  _handleCountersChanged() {
    const records = this._listRecords();
    const diffIds = this._prevSnapshot ? computeCounterDiffIds(this._prevSnapshot, records) : new Set();
    if (diffIds.size > 0) this._markHighlightedIds(diffIds);

    // 清理已不存在的选中 ID
    const liveIds = new Set(records.map(r => r.id));
    for (const id of [...this._selectedIds]) {
      if (!liveIds.has(id)) this._selectedIds.delete(id);
    }

    // 存在活跃行内编辑会话时，不直接重绘覆盖任何行的草稿与基线
    if (this._editSessions.size > 0) {
      let conflict = null;
      for (const session of this._editSessions.values()) {
        const latest = records.find(r => r.id === session.id) || null;
        if (!latest || !deepEqualJson(latest, session.baseRecord)) {
          session.conflict = { deleted: !latest };
          if (!conflict) {
            conflict = {
              id: session.id,
              name: session.baseRecord?.name || session.baseRecord?.key || "",
              deleted: !latest
            };
          }
        }
      }
      if (conflict) {
        this._conflictNotice = conflict;
        this._renderConflictBannerInPlace();
      }
      this._pendingRemoteRefresh = true;
      return;
    }

    this._scheduleSafeRender();
  }

  _scheduleSafeRender(afterRender = null) {
    if (!this.rendered) return;
    if (this._editSessions.size > 0) {
      this._pendingRemoteRefresh = true;
      return;
    }
    const scrollEl = this.element?.querySelector(".xjzl-cm-list-scroll");
    const scrollTop = scrollEl?.scrollTop ?? 0;
    this.render({ force: true })
      .then(() => {
        const nextScroll = this.element?.querySelector(".xjzl-cm-list-scroll");
        if (nextScroll) nextScroll.scrollTop = scrollTop;
        afterRender?.();
      })
      .catch(err => console.error("XJZL | 计数器管理窗口刷新失败:", err));
  }

  _syncConflictBanner() {
    let next = null;
    for (const session of this._editSessions.values()) {
      if (session.conflict) {
        next = {
          id: session.id,
          name: session.baseRecord?.name || session.baseRecord?.key || "",
          deleted: Boolean(session.conflict.deleted)
        };
        break;
      }
    }
    this._conflictNotice = next;
    this._renderConflictBannerInPlace();
  }

  _renderConflictBannerInPlace() {
    const banner = this.element?.querySelector(".xjzl-cm-conflict-banner");
    if (!banner) return;
    if (!this._conflictNotice) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    const textEl = banner.querySelector(".xjzl-cm-conflict-text");
    if (textEl) {
      textEl.textContent = this._conflictNotice.deleted
        ? game.i18n.format("XJZL.Counters.Conflict.DeletedInline", { name: this._conflictNotice.name })
        : game.i18n.format("XJZL.Counters.Conflict.UpdatedInline", { name: this._conflictNotice.name });
    }
  }

  async _preClose(options) {
    // 须在 _tearDown 置空 this.element 之前检查并关闭仍锚定在本窗口内的普通悬停提示
    if (game.tooltip?.element && this.element?.contains?.(game.tooltip.element)) {
      game.tooltip.deactivate?.();
    }
    return super._preClose(options);
  }

  _onClose(options) {
    closeCounterContextMenu();
    this._dismissOwnedSourceTooltips();
    this._unbindDocumentHooks();
    this._clearHighlightTimers();
    this._editSessions.clear();
    this._conflictNotice = null;
    this._sourceDocCache?.clear();
    XJZLCounterManagerApp.#instances.delete(this);
    return super._onClose(options);
  }

  /** 安全读取绑定 Actor 的全部计数器（经公开 API，绝不接触原始存储串） */
  _listRecords() {
    const api = game.xjzl?.api?.counters;
    if (!api || !this.actor) return [];
    return api.forActor(this.actor).list();
  }

  /** 校验当前用户是否可查看来源文档 */
  _canViewSourceDoc(doc) {
    return Boolean(doc && (game.user?.isGM || doc.testUserPermission?.(game.user, "LIMITED") !== false));
  }

  /** 校验当前用户是否可查看文档内未揭示的秘密段落 */
  _canViewSecretsOfDoc(doc) {
    if (game.user?.isGM) return true;
    if (!doc) return false;
    return Boolean(doc.isOwner || doc.testUserPermission?.(game.user, "OWNER") === true);
  }

  /** 关闭本窗口产生的已钉住来源 Tooltip 浮层（传入 uuidSet 时仅关闭对应来源） */
  _dismissOwnedSourceTooltips(uuidSet = null) {
    const ownerId = this.id || "";
    if (!ownerId && !uuidSet) return;
    const tooltipDoc = game.tooltip?.tooltip?.ownerDocument ?? this.element?.ownerDocument ?? globalThis.document;
    if (typeof tooltipDoc?.querySelectorAll !== "function" || typeof game.tooltip?.dismissLockedTooltip !== "function") return;
    tooltipDoc.querySelectorAll(".locked-tooltip [data-xjzl-source-uuid]").forEach(marker => {
      if (ownerId && marker.dataset?.xjzlSourceOwner !== ownerId) return;
      if (uuidSet && !uuidSet.has(marker.dataset?.xjzlSourceUuid)) return;
      const locked = marker.closest?.(".locked-tooltip");
      if (locked) game.tooltip.dismissLockedTooltip(locked);
    });
  }

  /** 就地清理已失效来源按钮上的旧 Tooltip，并关闭对应已钉住的独立浮层，避免权限撤销后仍显示旧描述 */
  _clearInvalidatedSourceTooltips(uuids) {
    if (!uuids?.length) return;
    const fallback = game.i18n.localize("XJZL.Counters.Actions.OpenSource");
    const uuidSet = new Set(uuids);
    this.element?.querySelectorAll?.(".xjzl-cm-source-link[data-source-uuid]").forEach(btn => {
      if (!uuidSet.has(btn.dataset?.sourceUuid)) return;
      btn.dataset.tooltip = fallback;
      btn.setAttribute?.("data-tooltip", fallback);
      if (game.tooltip?.element === btn) game.tooltip.deactivate?.();
    });
    this._dismissOwnedSourceTooltips(uuidSet);
  }

  /** 预检来源 UUID 是否可解析且当前用户有查看权限 */
  async _resolveSourceAccessibility(records) {
    const uuids = new Set();
    for (const r of records) {
      if (r.source?.uuid) uuids.add(r.source.uuid);
    }
    await Promise.all([...uuids].map(async (uuid) => {
      if (this._sourceAccessibleCache.has(uuid)) return;
      try {
        const doc = await fromUuid(uuid);
        const accessible = this._canViewSourceDoc(doc);
        this._sourceAccessibleCache.set(uuid, accessible);
        if (accessible) this._sourceDocCache.set(uuid, doc);
        else this._sourceDocCache.delete(uuid);
      } catch {
        this._sourceAccessibleCache.set(uuid, false);
        this._sourceDocCache.delete(uuid);
      }
    }));
  }

  async _prepareContext() {
    const records = this._listRecords();
    await this._resolveSourceAccessibility(records);

    // 同步快照（首次不触发高亮）
    this._prevSnapshot = buildCounterSnapshotMap(records);

    const canEdit = Boolean(this.actor?.isOwner);
    const decorateRow = (row) => {
      const cachedDoc = row.sourceUuid ? this._sourceDocCache?.get(row.sourceUuid) : null;
      const hasAccess = Boolean(row.sourceUuid && this._sourceAccessibleCache.get(row.sourceUuid) && this._canViewSourceDoc(cachedDoc));
      if (row.sourceUuid && !hasAccess && this._sourceDocCache?.has(row.sourceUuid)) {
        this._sourceAccessibleCache.set(row.sourceUuid, false);
        this._sourceDocCache.delete(row.sourceUuid);
      }
      return {
        ...row,
        sourceClickable: hasAccess,
        sourceTooltipHtml: hasAccess ? this._buildSourceTooltip(row) : "",
        resetLabel: game.i18n.localize(row.resetLabelKey),
        displayLabel: game.i18n.localize(row.displayLabelKey),
        scopeLabel: game.i18n.localize(row.scopeLabelKey),
        typeLabel: game.i18n.localize(row.typeLabelKey),
        tooltipHtml: this._buildRowTooltip(row)
      };
    };

    const focusItems = prepareQuickbarItems(records, {
      highlightedIds: this._highlightedIds,
      canEdit,
      localize: (key) => game.i18n.localize(key)
    }).map(decorateRow);

    const rows = preparePanelRows(records, {
      filter: this._filter,
      query: this._query,
      hideInitial: this._hideInitial,
      selectedIds: this._selectedIds,
      highlightedIds: this._highlightedIds,
      canEdit,
      localize: (key) => game.i18n.localize(key)
    }).map(decorateRow);

    const counts = {
      focus: focusItems.length,
      all: records.length,
      pinned: records.filter(r => r.display === "pinned").length,
      auto: records.filter(r => r.custom !== true).length,
      custom: records.filter(r => r.custom === true).length
    };

    const selectedRows = records.filter(r => this._selectedIds.has(r.id));
    const hasSelected = canEdit && selectedRows.length > 0;
    const hasAutoSelected = selectedRows.some(r => r.custom !== true);
    const hasCustomSelected = selectedRows.some(r => r.custom === true);

    return {
      actorName: this.actor?.name || "",
      actorImg: this.actor?.img || "icons/svg/mystery-man.svg",
      isSyntheticToken: Boolean(this.actor?.isToken && this.actor?.token?.actorLink !== true),
      canEdit,
      activeTab: this._activeTab,
      isFocusTab: this._activeTab === "focus",
      isManageTab: this._activeTab === "manage",
      isEmptyFocus: focusItems.length === 0,
      focusItems,
      filter: this._filter,
      query: this._query,
      hideInitial: this._hideInitial,
      hasActiveFilter: this._filter !== "all" || Boolean(this._query.trim()) || this._hideInitial,
      isEmptyAll: records.length === 0,
      isEmptyFiltered: records.length > 0 && rows.length === 0,
      counts,
      rows,
      displayChoices: [
        { value: "panel", label: game.i18n.localize(COUNTER_DISPLAY_LABEL_KEYS.panel) },
        { value: "pinned", label: game.i18n.localize(COUNTER_DISPLAY_LABEL_KEYS.pinned) },
        { value: "nonzero", label: game.i18n.localize(COUNTER_DISPLAY_LABEL_KEYS.nonzero) }
      ],
      hasSelected,
      selectedCount: selectedRows.length,
      removeBatchLabel: hasAutoSelected && hasCustomSelected
        ? game.i18n.localize("XJZL.Counters.Batch.ClearOrDelete")
        : (hasAutoSelected
          ? game.i18n.localize("XJZL.Counters.Batch.ClearAuto")
          : game.i18n.localize("XJZL.Counters.Batch.DeleteCustom")),
      conflictNotice: this._conflictNotice,
      conflictText: this._conflictNotice
        ? (this._conflictNotice.deleted
          ? game.i18n.format("XJZL.Counters.Conflict.DeletedInline", { name: this._conflictNotice.name })
          : game.i18n.format("XJZL.Counters.Conflict.UpdatedInline", { name: this._conflictNotice.name }))
        : ""
    };
  }

  _buildRowTooltip(row) {
    const lines = [];
    lines.push(`<strong>${escapeText(row.name)}</strong>`);
    if (row.description) {
      lines.push(`<div>${escapeText(row.description)}</div>`);
    }
    const meta = [
      `${escapeText(game.i18n.localize("XJZL.Counters.Fields.Type"))}：${escapeText(game.i18n.localize(row.typeLabelKey))}`,
      `${escapeText(game.i18n.localize("XJZL.Counters.Fields.Initial"))}：${escapeText(row.initialSummary)}`,
      `${escapeText(game.i18n.localize("XJZL.Counters.Fields.Reset"))}：${escapeText(game.i18n.localize(row.resetLabelKey))}`
    ];
    if (row.boundsText) {
      meta.push(`${escapeText(game.i18n.localize("XJZL.Counters.Fields.Bounds"))}：${escapeText(row.boundsText)}`);
    }
    if (row.sourceName) {
      meta.push(`${escapeText(game.i18n.localize("XJZL.Counters.Fields.Source"))}：${escapeText(row.sourceName)}`);
    }
    meta.push(`key：${escapeText(row.key)}`);
    lines.push(`<div class='xjzl-cm-tt-meta'>${meta.map(m => `<div>${m}</div>`).join("")}</div>`);
    if (!row.custom) {
      lines.push(`<div class='xjzl-cm-tt-note'>${escapeText(game.i18n.localize("XJZL.Counters.RuleHintShort"))}</div>`);
    }
    return lines.join("");
  }

  /**
   * 构造来源链接的悬浮 Tooltip（优先展示对应招式/物品/效果的名称、自动化说明与描述）。
   * 仅读取已通过权限检查并缓存的文档；缺失或不可用时回退为“打开来源文档”。
   * @param {object} row 计数器视图模型
   * @returns {string}
   */
  _buildSourceTooltip(row) {
    const fallback = escapeText(game.i18n.localize("XJZL.Counters.Actions.OpenSource"));
    if (!row?.sourceUuid || !this._sourceAccessibleCache?.get(row.sourceUuid)) return fallback;
    const doc = this._sourceDocCache?.get(row.sourceUuid);
    if (!this._canViewSourceDoc(doc)) {
      this._sourceAccessibleCache.set(row.sourceUuid, false);
      this._sourceDocCache?.delete(row.sourceUuid);
      return fallback;
    }
    const info = resolveCounterSourceTooltipInfo(row, doc);
    if (!info) return fallback;

    const title = escapeText(info.title || row.sourceName || row.name);
    const typeLabel = info.typeKey && (typeof game.i18n.has !== "function" || game.i18n.has(info.typeKey))
      ? escapeText(game.i18n.localize(info.typeKey))
      : "";
    const parts = [];
    parts.push(
      `<div style='border-bottom:1px solid rgba(255,255,255,0.2); margin-bottom:6px; padding-bottom:4px; font-weight:bold; color:#fff; display:flex; justify-content:space-between; align-items:center; gap:8px;'>`
      + `<span>${title}</span>`
      + (typeLabel ? `<span style='font-size:11px; font-weight:normal; color:#ccc; border:1px solid rgba(255,255,255,0.28); padding:0 5px; border-radius:4px; flex-shrink:0;'>${typeLabel}</span>` : "")
      + `</div>`
    );

    if (info.parentName) {
      const parentLine = info.fromParent
        ? game.i18n.format("XJZL.Counters.SourceTooltip.ParentDescriptionHint", { name: escapeText(info.parentName) })
        : game.i18n.format("XJZL.Counters.SourceTooltip.FromParent", { name: escapeText(info.parentName) });
      parts.push(`<div style='font-size:11px; color:#d5b57a; margin-bottom:5px;'>${parentLine}</div>`);
    }

    if (info.automationNote) {
      parts.push(
        `<div style='background:rgba(52,152,219,0.2); border-left:3px solid #3498db; padding:4px 6px; margin:4px 0 6px; font-size:11px; color:#aed6f1; display:flex; align-items:flex-start; gap:5px; line-height:1.3;'>`
        + `<i class='fas fa-robot' style='margin-top:2px; flex-shrink:0;'></i>`
        + `<span>${escapeText(info.automationNote)}</span>`
        + `</div>`
      );
    }

    const includeSecrets = this._canViewSecretsOfDoc(info.descriptionDoc || doc);
    const descHtml = formatSourceRichTextForTooltip(info.description, {
      maxLength: SOURCE_TOOLTIP_MAX_DESC_LENGTH,
      includeSecrets
    });
    if (descHtml) {
      parts.push(`<div style='font-size:11px; color:#ddd; line-height:1.45; white-space:pre-wrap; word-break:break-word;'>${descHtml}</div>`);
    } else {
      parts.push(`<div style='font-size:11px; color:#999;'>${escapeText(game.i18n.localize("XJZL.Counters.SourceTooltip.NoDescription"))}</div>`);
    }

    parts.push(
      `<div style='margin-top:6px; padding-top:4px; border-top:1px dashed rgba(255,255,255,0.2); font-size:10px; color:#aaa;'>`
      + `${escapeText(game.i18n.localize("XJZL.Counters.SourceTooltip.ClickToOpen"))}`
      + `</div>`
    );

    const ownerAttr = this.id ? ` data-xjzl-source-owner='${escapeText(this.id)}'` : "";
    return `<div data-xjzl-source-uuid='${escapeText(row.sourceUuid)}'${ownerAttr} style='text-align:left; min-width:200px; max-width:320px; white-space:normal; font-family:var(--font-serif);'>${parts.join("")}</div>`;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    // 顶部实时搜索（不丢焦；若存在活跃草稿/冲突则走安全刷新保护）
    const searchInput = root.querySelector(".xjzl-cm-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        this._query = searchInput.value;
        const pos = searchInput.selectionStart;
        if (this._editSessions.size > 0) {
          this._pendingRemoteRefresh = true;
          this._syncConflictBanner();
          return;
        }
        this._scheduleSafeRender(() => {
          const next = this.element?.querySelector(".xjzl-cm-search-input");
          if (next) {
            next.focus();
            if (typeof pos === "number") next.setSelectionRange(pos, pos);
          }
        });
      });
    }

    // 批量复选框
    root.querySelectorAll(".xjzl-cm-row-check").forEach(cb => {
      cb.addEventListener("change", () => {
        const id = cb.dataset.counterId;
        if (!id) return;
        if (cb.checked) this._selectedIds.add(id);
        else this._selectedIds.delete(id);
        this._scheduleSafeRender();
      });
    });

    // 行内数值/文本编辑（按行独立会话：防远端更新覆盖草稿、防重聚焦换基线、防在途竞态）
    root.querySelectorAll(".xjzl-cm-inline-input").forEach(input => {
      const id = input.dataset.counterId;
      const inputType = input.dataset.inputType;
      input.addEventListener("focus", () => {
        // 该行已有会话（含在途保存、未提交草稿或冲突态）时保留原基线
        if (this._editSessions.has(id)) return;
        const rec = this._getRecordById(id);
        if (!rec) return;
        this._editSessions.set(id, {
          id,
          inputType,
          draftValue: input.value,
          baseRecord: cloneCounterValue(rec),
          saving: false,
          conflict: null,
          requestSeq: 0
        });
      });
      input.addEventListener("input", () => {
        let session = this._editSessions.get(id);
        if (!session) {
          const rec = this._getRecordById(id);
          if (!rec) return;
          session = {
            id,
            inputType,
            draftValue: input.value,
            baseRecord: cloneCounterValue(rec),
            saving: false,
            conflict: null,
            requestSeq: 0
          };
          this._editSessions.set(id, session);
          return;
        }
        session.draftValue = input.value;
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          this._commitInlineInput(input, id, inputType);
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          this._cancelInlineEdit(input, id);
        }
      });
      input.addEventListener("blur", () => {
        const session = this._editSessions.get(id);
        if (!session) return;
        if (session.saving || session.conflict) return;
        const changed = String(session.draftValue) !== String(input.dataset.originalValue ?? "");
        if (!changed) {
          this._editSessions.delete(id);
          this._syncConflictBanner();
          if (this._editSessions.size === 0 && this._pendingRemoteRefresh) {
            this._pendingRemoteRefresh = false;
            this._scheduleSafeRender();
          }
          return;
        }
        this._commitInlineInput(input, id, inputType);
      });
    });

    // 行内选项下拉
    root.querySelectorAll(".xjzl-cm-inline-select").forEach(sel => {
      sel.addEventListener("change", async () => {
        const id = sel.dataset.counterId;
        const rec = this._getRecordById(id);
        if (!rec) return;
        const nextVal = sel.value === "" ? null : sel.value;
        try {
          await game.xjzl.api.counters.forActor(this.actor).set(rec.key, nextVal, { id: rec.id });
        } catch (err) {
          ui.notifications.error(err.message || String(err));
          this._scheduleSafeRender();
        }
      });
    });

    // 行内展示方式下拉
    root.querySelectorAll(".xjzl-cm-display-select").forEach(sel => {
      sel.addEventListener("change", async () => {
        const id = sel.dataset.counterId;
        const rec = this._getRecordById(id);
        if (!rec) return;
        try {
          await game.xjzl.api.counters.forActor(this.actor).configure(rec.key, { display: sel.value }, { id: rec.id });
        } catch (err) {
          ui.notifications.error(err.message || String(err));
          this._scheduleSafeRender();
        }
      });
    });

    // 每行/每卡右键菜单
    root.querySelectorAll(".xjzl-cm-row, .xjzl-cm-focus-card").forEach(rowEl => {
      rowEl.addEventListener("contextmenu", (ev) => {
        if (ev.target.closest("input, select, textarea")) return;
        ev.preventDefault();
        const id = rowEl.dataset.counterId;
        this._showRowMenu(id, { x: ev.clientX, y: ev.clientY });
      });
    });
  }

  _getRecordById(id) {
    if (!id || !this.actor) return null;
    return game.xjzl.api.counters.forActor(this.actor).getRecord(null, { id }) || null;
  }

  _cancelInlineEdit(input, id = input?.dataset?.counterId) {
    input.value = input.dataset.originalValue ?? "";
    if (id) this._editSessions.delete(id);
    this._syncConflictBanner();
    input.blur();
    if (this._editSessions.size === 0 && this._pendingRemoteRefresh) {
      this._pendingRemoteRefresh = false;
      this._scheduleSafeRender();
    }
  }

  async _commitInlineInput(input, id, inputType) {
    const existingSession = this._editSessions.get(id) || null;
    // 该行请求在途期间直接忽略重复 Enter/blur 提交
    if (existingSession?.saving) return;

    const rec = this._getRecordById(id);
    if (!rec) {
      this._editSessions.delete(id);
      this._syncConflictBanner();
      if (this._editSessions.size === 0) this._scheduleSafeRender();
      return;
    }

    // 已知冲突状态下禁止提交，等待用户点击“重新读取”或按 Esc 取消草稿
    if (existingSession?.conflict) {
      this._syncConflictBanner();
      ui.notifications.warn(game.i18n.format("XJZL.Counters.Conflict.UpdatedInline", { name: rec.name || rec.key }));
      return;
    }

    // 禁止在已有草稿却缺少基线时用最新记录补基线
    if (!existingSession && String(input.value) !== String(input.dataset.originalValue ?? "")) {
      this._conflictNotice = { id, name: rec.name || rec.key, deleted: false };
      this._renderConflictBannerInPlace();
      ui.notifications.warn(game.i18n.format("XJZL.Counters.Conflict.UpdatedInline", { name: rec.name || rec.key }));
      return;
    }

    // 远端冲突检查：若在聚焦后该条记录已被他人修改，提示重读而非静默覆盖
    if (existingSession?.baseRecord && !deepEqualJson(rec, existingSession.baseRecord)) {
      existingSession.conflict = { deleted: false };
      this._conflictNotice = { id, name: rec.name || rec.key, deleted: false };
      this._renderConflictBannerInPlace();
      ui.notifications.warn(game.i18n.format("XJZL.Counters.Conflict.UpdatedInline", { name: rec.name || rec.key }));
      return;
    }

    const submittedRaw = String(input.value ?? "");
    let nextValue;
    try {
      nextValue = inputType === "number" ? parseNumberInput(submittedRaw) : submittedRaw;
    } catch (err) {
      ui.notifications.warn(err.message || String(err));
      input.value = input.dataset.originalValue ?? "";
      this._editSessions.delete(id);
      this._syncConflictBanner();
      return;
    }

    const session = existingSession || {
      id,
      inputType,
      draftValue: submittedRaw,
      baseRecord: cloneCounterValue(rec),
      saving: false,
      conflict: null,
      requestSeq: 0
    };
    const expectedRecord = cloneCounterValue(session.baseRecord);

    if (deepEqualJson(rec.value, nextValue)) {
      this._editSessions.delete(id);
      this._syncConflictBanner();
      const syncedText = rec.value === null || rec.value === undefined ? "" : String(rec.value);
      input.value = syncedText;
      input.dataset.originalValue = syncedText;
      if (this._editSessions.size === 0) {
        this._pendingRemoteRefresh = false;
        this._scheduleSafeRender();
      }
      return;
    }

    session.saving = true;
    session.draftValue = submittedRaw;
    session.requestSeq = (session.requestSeq || 0) + 1;
    const seq = session.requestSeq;
    this._editSessions.set(id, session);

    try {
      const savedValue = await game.xjzl.api.counters.forActor(this.actor).set(rec.key, nextValue, {
        id: rec.id,
        expectedRecord
      });
      // 若用户已按 Esc 取消或替换为新会话，直接丢弃迟到回包
      if (this._editSessions.get(id) !== session || session.requestSeq !== seq) return;

      session.saving = false;
      const syncedText = savedValue === null || savedValue === undefined ? "" : String(savedValue);
      input.dataset.originalValue = syncedText;

      // Foundry 会在 set() 返回前先触发 updateActor；用本次已确认写入结果重核最新记录，
      // 消除本人写入造成的假冲突，同时保留真正的远端冲突
      const latest = this._getRecordById(id);
      const expectedAfterSave = { ...cloneCounterValue(expectedRecord), value: cloneCounterValue(savedValue) };
      const isOnlyOurWrite = Boolean(latest && deepEqualJson(latest, expectedAfterSave));
      if (isOnlyOurWrite) {
        session.conflict = null;
        session.baseRecord = cloneCounterValue(latest);
      } else {
        session.conflict = { deleted: !latest };
      }

      const userEditedDuringSave = String(session.draftValue) !== submittedRaw;
      if (userEditedDuringSave || !isOnlyOurWrite) {
        if (!userEditedDuringSave && isOnlyOurWrite) input.value = syncedText;
        this._syncConflictBanner();
        this._pendingRemoteRefresh = true;
        return;
      }

      input.value = syncedText;
      this._editSessions.delete(id);
      this._syncConflictBanner();
      const needRefresh = this._pendingRemoteRefresh || !deepEqualJson(savedValue, nextValue);
      if (this._editSessions.size === 0 && needRefresh) {
        this._pendingRemoteRefresh = false;
        this._scheduleSafeRender();
      } else if (needRefresh) {
        this._pendingRemoteRefresh = true;
      }
    } catch (err) {
      // 已取消或被新会话替代时，迟到异常不得重新激活旧会话或弹窗冲突
      if (this._editSessions.get(id) !== session || session.requestSeq !== seq) return;

      session.saving = false;
      if (err?.code === "CONFLICT") {
        session.conflict = { deleted: false };
        this._conflictNotice = { id, name: rec.name || rec.key, deleted: false };
        this._renderConflictBannerInPlace();
        ui.notifications.warn(err.message || String(err));
        return;
      }
      this._editSessions.delete(id);
      this._syncConflictBanner();
      if (this._editSessions.size === 0) {
        this._pendingRemoteRefresh = false;
        this._scheduleSafeRender();
      } else {
        this._pendingRemoteRefresh = true;
      }
      ui.notifications.error(err.message || String(err));
    }
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  _onSetTab(event, target) {
    event.preventDefault();
    const tab = target.dataset.tab;
    if (tab !== "focus" && tab !== "manage") return;
    if (this._activeTab === tab) return;
    this._activeTab = tab;
    this._scheduleSafeRender();
  }

  _onCreateCustom(event) {
    event.preventDefault();
    if (!this.actor?.isOwner) return;
    new XJZLCounterConfigDialog({
      actor: this.actor,
      mode: "create",
      onSaved: () => this._scheduleSafeRender()
    }).render({ force: true });
  }

  _onSetFilter(event, target) {
    event.preventDefault();
    const filter = target.dataset.filter;
    if (!filter) return;
    this._filter = filter;
    this._scheduleSafeRender();
  }

  _onToggleHideInitial(event) {
    event.preventDefault();
    this._hideInitial = !this._hideInitial;
    this._scheduleSafeRender();
  }

  _onClearFilters(event) {
    event.preventDefault();
    this._filter = "all";
    this._query = "";
    this._hideInitial = false;
    this._scheduleSafeRender();
  }

  _onClearSelection(event) {
    event.preventDefault();
    this._selectedIds.clear();
    this._scheduleSafeRender();
  }

  _onReloadConflict(event) {
    event.preventDefault();
    const targetId = this._conflictNotice?.id;
    if (!targetId) {
      this._conflictNotice = null;
      this._renderConflictBannerInPlace();
      return;
    }
    this._editSessions.delete(targetId);
    this._syncConflictBanner();
    if (this._editSessions.size === 0) {
      this._pendingRemoteRefresh = false;
      this._scheduleSafeRender();
      return;
    }
    // 其他行仍有未提交草稿：仅把当前冲突行的输入框重置为最新值，避免整体重绘丢草稿
    const latest = this._getRecordById(targetId);
    const input = this.element?.querySelector(`.xjzl-cm-inline-input[data-counter-id="${CSS.escape(targetId)}"]`);
    if (input && latest) {
      const nextText = latest.value === null || latest.value === undefined ? "" : String(latest.value);
      input.value = nextText;
      input.dataset.originalValue = nextText;
    }
    this._pendingRemoteRefresh = true;
  }

  _onDismissConflict(event) {
    event.preventDefault();
    this._conflictNotice = null;
    this._renderConflictBannerInPlace();
  }

  async _onStepNumber(event, target) {
    event.preventDefault();
    if (!this.actor?.isOwner) return;
    const id = target.dataset.counterId;
    const delta = Number(target.dataset.delta);
    const rec = this._getRecordById(id);
    if (!rec || !Number.isFinite(delta)) return;
    try {
      await game.xjzl.api.counters.forActor(this.actor).add(rec.key, delta, { id: rec.id });
    } catch (err) {
      ui.notifications.error(err.message || String(err));
    }
  }

  async _onToggleBoolean(event, target) {
    event.preventDefault();
    if (!this.actor?.isOwner) return;
    const id = target.dataset.counterId;
    const rec = this._getRecordById(id);
    if (!rec) return;
    try {
      await game.xjzl.api.counters.forActor(this.actor).toggle(rec.key, { id: rec.id });
    } catch (err) {
      ui.notifications.error(err.message || String(err));
    }
  }

  _onEditComplexValue(event, target) {
    event.preventDefault();
    const id = target.dataset.counterId;
    if (!id) return;
    new XJZLCounterValueDialog({
      actor: this.actor,
      recordId: id,
      onSaved: () => this._scheduleSafeRender()
    }).render({ force: true });
  }

  async _onResetRow(event, target) {
    event.preventDefault();
    if (!this.actor?.isOwner) return;
    const id = target.dataset.counterId;
    const rec = this._getRecordById(id);
    if (!rec) return;
    try {
      await game.xjzl.api.counters.forActor(this.actor).reset(rec.key, { id: rec.id });
      ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.ResetDone", { name: rec.name || rec.key }));
    } catch (err) {
      ui.notifications.error(err.message || String(err));
    }
  }

  _onOpenRowMenu(event, target) {
    event.preventDefault();
    event.stopPropagation();
    const id = target.dataset.counterId;
    this._showRowMenu(id, { anchor: target });
  }

  _showRowMenu(id, { x, y, anchor } = {}) {
    const rec = this._getRecordById(id);
    if (!rec) return;
    const canEdit = Boolean(this.actor?.isOwner);
    const isCustom = rec.custom === true;
    const hasDefaults = Boolean(rec.defaults && Object.keys(rec.defaults).length > 0);
    const items = [];

    if (rec.type === "array" || rec.type === "object") {
      items.push({
        label: game.i18n.localize(canEdit ? "XJZL.Counters.Actions.EditValue" : "XJZL.Counters.Actions.ViewValue"),
        icon: canEdit ? "fas fa-pen-to-square" : "fas fa-eye",
        onClick: () => {
          new XJZLCounterValueDialog({
            actor: this.actor,
            recordId: rec.id,
            onSaved: () => this._scheduleSafeRender()
          }).render({ force: true });
        }
      });
    }

    items.push({
      label: game.i18n.localize(canEdit ? "XJZL.Counters.Actions.Configure" : "XJZL.Counters.Actions.ViewConfig"),
      icon: "fas fa-sliders",
      onClick: () => {
        new XJZLCounterConfigDialog({
          actor: this.actor,
          mode: "configure",
          recordId: rec.id,
          onSaved: () => this._scheduleSafeRender()
        }).render({ force: true });
      }
    });

    if (canEdit) {
      items.push({ separator: true });
      for (const mode of ["pinned", "nonzero", "panel"]) {
        items.push({
          label: game.i18n.localize(`XJZL.Counters.DisplaySwitch.${mode}`),
          icon: mode === "pinned" ? "fas fa-thumbtack" : (mode === "nonzero" ? "fas fa-eye" : "fas fa-list"),
          active: rec.display === mode,
          onClick: async () => {
            try {
              await game.xjzl.api.counters.forActor(this.actor).configure(rec.key, { display: mode }, { id: rec.id });
            } catch (err) {
              ui.notifications.error(err.message || String(err));
            }
          }
        });
      }

      items.push({ separator: true });
      items.push({
        label: game.i18n.localize("XJZL.Counters.Actions.Reset"),
        icon: "fas fa-rotate-left",
        onClick: async () => {
          try {
            await game.xjzl.api.counters.forActor(this.actor).reset(rec.key, { id: rec.id });
            ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.ResetDone", { name: rec.name || rec.key }));
          } catch (err) {
            ui.notifications.error(err.message || String(err));
          }
        }
      });

      if (hasDefaults) {
        items.push({
          label: game.i18n.localize("XJZL.Counters.Actions.RestoreDefaults"),
          icon: "fas fa-clock-rotate-left",
          onClick: async () => {
            try {
              await game.xjzl.api.counters.forActor(this.actor).restoreDefaults(rec.key, { id: rec.id });
              ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.RestoredDefaults", { name: rec.name || rec.key }));
            } catch (err) {
              ui.notifications.error(err.message || String(err));
            }
          }
        });
      }

      items.push({ separator: true });
      items.push({
        label: game.i18n.localize(isCustom ? "XJZL.Counters.Actions.DeleteCustom" : "XJZL.Counters.Actions.ClearAuto"),
        icon: "fas fa-trash",
        danger: true,
        onClick: () => this._confirmRemoveSingle(rec)
      });
    }

    openCounterContextMenu({ x, y, anchor, items });
  }

  async _confirmRemoveSingle(rec) {
    const isCustom = rec.custom === true;
    const title = game.i18n.localize(isCustom ? "XJZL.Counters.Confirm.DeleteCustomTitle" : "XJZL.Counters.Confirm.ClearAutoTitle");
    const desc = game.i18n.format(
      isCustom ? "XJZL.Counters.Confirm.DeleteCustomBody" : "XJZL.Counters.Confirm.ClearAutoBody",
      { name: escapeText(rec.name || rec.key) }
    );
    const confirmed = await DialogV2.confirm({
      window: { title },
      content: `<p>${desc}</p>`,
      rejectClose: false,
      modal: true
    });
    if (!confirmed) return;
    try {
      await game.xjzl.api.counters.forActor(this.actor).remove(rec.key, { id: rec.id });
      this._selectedIds.delete(rec.id);
      ui.notifications.info(game.i18n.format(
        isCustom ? "XJZL.Counters.Notices.DeletedCustom" : "XJZL.Counters.Notices.ClearedAuto",
        { name: rec.name || rec.key }
      ));
    } catch (err) {
      ui.notifications.error(err.message || String(err));
    }
  }

  async _onOpenSource(event, target) {
    event.preventDefault();
    const uuid = target.dataset.sourceUuid;
    if (!uuid) return;
    try {
      const doc = await fromUuid(uuid);
      if (!doc || (doc.testUserPermission?.(game.user, "LIMITED") === false && !game.user?.isGM)) {
        this._sourceAccessibleCache.set(uuid, false);
        this._sourceDocCache.delete(uuid);
        ui.notifications.warn(game.i18n.localize("XJZL.Counters.Errors.SourceUnavailable"));
        this._scheduleSafeRender();
        return;
      }
      if (doc.sheet?.render) doc.sheet.render(true);
      else if (doc.parent?.sheet?.render) doc.parent.sheet.render(true);
    } catch {
      this._sourceAccessibleCache.set(uuid, false);
      this._sourceDocCache.delete(uuid);
      ui.notifications.warn(game.i18n.localize("XJZL.Counters.Errors.SourceUnavailable"));
      this._scheduleSafeRender();
    }
  }

  async _onBatchReset(event) {
    event.preventDefault();
    if (!this.actor?.isOwner || this._selectedIds.size === 0) return;
    const records = this._listRecords().filter(r => this._selectedIds.has(r.id));
    if (records.length === 0) return;

    const preview = records.slice(0, 8).map(r => `<li>${escapeText(r.name || r.key)}</li>`).join("");
    const more = records.length > 8 ? `<li>… ${game.i18n.format("XJZL.Counters.Confirm.MoreItems", { count: records.length - 8 })}</li>` : "";
    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("XJZL.Counters.Confirm.BatchResetTitle") },
      content: `<p>${game.i18n.format("XJZL.Counters.Confirm.BatchResetBody", { count: records.length })}</p><ul>${preview}${more}</ul>`,
      rejectClose: false,
      modal: true
    });
    if (!confirmed) return;

    try {
      const ops = records.map(r => ({ id: r.id, action: "reset" }));
      const result = await game.xjzl.api.counters.forActor(this.actor).batch(ops);
      const okCount = result?.succeeded?.length ?? 0;
      const failCount = result?.failed?.length ?? 0;
      if (failCount > 0) {
        ui.notifications.warn(game.i18n.format("XJZL.Counters.Notices.BatchPartial", { ok: okCount, fail: failCount }));
      } else {
        ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.BatchResetDone", { count: okCount }));
      }
      this._selectedIds.clear();
      this._scheduleSafeRender();
    } catch (err) {
      ui.notifications.error(err.message || String(err));
    }
  }

  async _onBatchRemove(event) {
    event.preventDefault();
    if (!this.actor?.isOwner || this._selectedIds.size === 0) return;
    const records = this._listRecords().filter(r => this._selectedIds.has(r.id));
    if (records.length === 0) return;

    const autoCount = records.filter(r => r.custom !== true).length;
    const customCount = records.filter(r => r.custom === true).length;
    const preview = records.slice(0, 8).map(r => {
      const tag = r.custom === true
        ? game.i18n.localize("XJZL.Counters.Badges.Custom")
        : game.i18n.localize("XJZL.Counters.Badges.Auto");
      return `<li>[${escapeText(tag)}] ${escapeText(r.name || r.key)}</li>`;
    }).join("");
    const more = records.length > 8 ? `<li>… ${game.i18n.format("XJZL.Counters.Confirm.MoreItems", { count: records.length - 8 })}</li>` : "";
    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("XJZL.Counters.Confirm.BatchRemoveTitle") },
      content: `<p>${game.i18n.format("XJZL.Counters.Confirm.BatchRemoveBody", { total: records.length, auto: autoCount, custom: customCount })}</p><ul>${preview}${more}</ul>`,
      rejectClose: false,
      modal: true
    });
    if (!confirmed) return;

    try {
      const ops = records.map(r => ({ id: r.id, action: "remove" }));
      const result = await game.xjzl.api.counters.forActor(this.actor).batch(ops);
      const okCount = result?.succeeded?.length ?? 0;
      const failCount = result?.failed?.length ?? 0;
      if (failCount > 0) {
        ui.notifications.warn(game.i18n.format("XJZL.Counters.Notices.BatchPartial", { ok: okCount, fail: failCount }));
      } else {
        ui.notifications.info(game.i18n.format("XJZL.Counters.Notices.BatchRemoveDone", { count: okCount }));
      }
      this._selectedIds.clear();
      this._scheduleSafeRender();
    } catch (err) {
      ui.notifications.error(err.message || String(err));
    }
  }
}
