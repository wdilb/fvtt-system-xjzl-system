import { GenericDamageTool } from "../applications/damage-tool.mjs";
import { EffectSelectionDialog } from "../applications/effect-selection-dialog.mjs";
import { CombatMeterUI } from "../applications/combat-meter-ui.mjs";
import { XJZLArenaApp } from "../applications/arena-app.mjs";
import { runResourceSync, isResourceSyncRunning } from "../managers/resource-sync-manager.mjs";
import { XJZLResourceSyncReport } from "../applications/resource-sync-report.mjs";

// 首次渲染登记前暂存伤害工具实例，供连续打开时复用。
let damageToolPending = null;
let resourceSyncPending = null;

/**
 * 统一打开伤害工具，复用已登记或首次渲染中的实例。
 * 关闭中的实例仍占用 ID，须等其注销后再打开。
 * @returns {Promise<GenericDamageTool|undefined>} 实例或 undefined；渲染失败时会关闭实例。
 */
async function openDamageTool() {
  const states = foundry.applications.api.ApplicationV2.RENDER_STATES;
  // 等待关闭期间可能有其他调用打开窗口，复用前须重新读取注册表。
  const readRegistered = () => {
    const registry = foundry.applications?.instances;
    return registry
      ? [...(registry instanceof Map ? registry.values() : Object.values(registry))]
          .filter((app) => app?.options?.id === "xjzl-damage-tool")
      : [];
  };
  for (const app of readRegistered()) {
    if (app.state <= states.CLOSING) {
      try {
        await app.close();
      } catch (error) {
        // 旧实例可能仍占用 ID；关闭失败时中止打开。
        console.error("XJZL | 伤害工具旧窗口关闭失败，本次打开中止:", error);
        ui.notifications.error(game.i18n.localize("XJZL.UI.DamageTool.OpenFailedOldClose"));
        return undefined;
      }
    }
  }
  const existingApp = readRegistered().find((app) => app.state >= states.RENDERING) ?? damageToolPending;
  if (existingApp) {
    // 核心按实例串行处理渲染，首次渲染期间的再次调用会排队。
    existingApp.render(true, { focus: true });
    return existingApp;
  }
  const app = new GenericDamageTool();
  damageToolPending = app;
  // 渲染完成后由核心登记；失败时关闭实例以清理构造时注册的监听器。
  return app.render(true).then(
    () => {
      if (damageToolPending === app) damageToolPending = null;
      return app;
    },
    (error) => {
      if (damageToolPending === app) damageToolPending = null;
      console.error("XJZL | 伤害工具打开失败:", error);
      return app.close().catch((closeError) => {
        console.error("XJZL | 伤害工具关闭失败:", closeError);
      });
    }
  );
}

/** 打开同步进度窗口；窗口可被用户提前关闭，后续更新必须容忍元素不存在。 */
async function showResourceSyncProgress() {
  // DialogV2 要求至少一个按钮（_initializeApplicationOptions 强制）；
  // “后台运行”同时满足该契约并给用户一条明确的关闭途径，同步继续不受影响。
  const dialog = new foundry.applications.api.DialogV2({
    id: "xjzl-resource-sync-progress",
    window: {
      title: game.i18n.localize("XJZL.Settings.ResourceSync.ProgressTitle"),
      icon: "fas fa-arrows-rotate"
    },
    content: `<div class="xjzl-rsync-progress">
      <p class="xjzl-rsync-progress-label">${game.i18n.localize("XJZL.Settings.ResourceSync.ProgressStarting")}</p>
      <div class="xjzl-rsync-progress-track"><div class="xjzl-rsync-progress-fill" style="width: 0%"></div></div>
    </div>`,
    buttons: [
      {
        action: "background",
        label: game.i18n.localize("XJZL.Settings.ResourceSync.ProgressBackground"),
        icon: "fas fa-down-left-and-up-right-to-center"
      }
    ],
    rejectClose: false
  });
  await dialog.render(true);
  return dialog;
}

/** 把 runResourceSync 的进度回调映射到进度窗口 DOM；窗口被提前关闭时跳过更新。 */
function makeProgressReporter(dialog) {
  // 进度刷新节流到 100ms：高频 DOM 写入在长报告窗口上没有必要，视觉上也分辨不出。
  let lastWriteAt = 0;
  return ({ label, percent }) => {
    const element = dialog.element;
    if (!element?.isConnected) return;
    const now = performance.now();
    if (now - lastWriteAt < 100 && percent < 100) return;
    lastWriteAt = now;
    const labelEl = element.querySelector(".xjzl-rsync-progress-label");
    const fill = element.querySelector(".xjzl-rsync-progress-fill");
    if (labelEl) labelEl.textContent = label;
    if (fill) fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  };
}

/** 扫描并更新世界角色资源（可选包含场景非关联 Token），完成后打开报告窗口。 */
async function openResourceSync() {
  if (!game.user.isGM) return ui.notifications.warn(game.i18n.localize("XJZL.Settings.ResourceSync.GMOnly"));
  if (resourceSyncPending || isResourceSyncRunning()) {
    return ui.notifications.info(game.i18n.localize("XJZL.Settings.ResourceSync.AlreadyRunning"));
  }
  // 确认要点拆成短句列表：整段长文用户不会读，扫要点才能知情确认
  const confirmPoints = ["ConfirmScope", "ConfirmEffects", "ConfirmSkip", "ConfirmOut"]
    .map(key => `<li>${game.i18n.localize(`XJZL.Settings.ResourceSync.${key}`)}</li>`)
    .join("");
  // Token 选项做成一次性复选框而非持久设置：是否包含历史场景 Token 属于单次决策，
  // 持久化容易在后续轮次被无意沿用而覆盖刻意调整过的资源。
  const action = await foundry.applications.api.DialogV2.wait({
    classes: ["dialog", "xjzl-rsync-confirm-dialog"],
    window: {
      title: game.i18n.localize("XJZL.Settings.ResourceSync.ConfirmTitle"),
      icon: "fas fa-arrows-rotate"
    },
    content: `<div class="xjzl-rsync-confirm">
      <p>${game.i18n.localize("XJZL.Settings.ResourceSync.ConfirmIntro")}</p>
      <ul>${confirmPoints}</ul>
      <label class="xjzl-rsync-token-option">
        <input type="checkbox" id="xjzl-rsync-include-tokens">
        <span>${game.i18n.localize("XJZL.Settings.ResourceSync.ConfirmIncludeTokens")}</span>
      </label>
      <p class="xjzl-rsync-token-hint">${game.i18n.localize("XJZL.Settings.ResourceSync.ConfirmIncludeTokensHint")}</p>
    </div>`,
    buttons: [
      {
        action: "confirm",
        label: game.i18n.localize("XJZL.Settings.ResourceSync.ConfirmRun"),
        icon: "fas fa-arrows-rotate",
        // callback 返回值经 ?? button.action 后成为 wait 的 resolve 值：确认返回对象
        // 同时表达“确认执行”与“是否包含 Token”；取消/关闭返回 action 名或 null。
        callback: (_event, _button, dialog) => ({
          includeTokens: Boolean(dialog.element?.querySelector("#xjzl-rsync-include-tokens")?.checked)
        })
      },
      {
        action: "cancel",
        label: game.i18n.localize("XJZL.Settings.ResourceSync.CancelRun"),
        icon: "fas fa-xmark"
      }
    ],
    default: "confirm",
    rejectClose: false
  });
  // wait 的 resolve 值：确认按钮 callback 返回对象；取消按钮返回 action 名字符串
  // （truthy！）；点击关闭返回 null。三者中只有对象表示确认执行。
  if (!action || typeof action !== "object") return undefined;
  ui.notifications.info(game.i18n.localize("XJZL.Settings.ResourceSync.Starting"));
  let progress = null;
  try {
    progress = await showResourceSyncProgress();
    resourceSyncPending = runResourceSync({ includeTokens: action.includeTokens === true, onProgress: makeProgressReporter(progress) });
    const report = await resourceSyncPending;
    const app = new XJZLResourceSyncReport({ report });
    await app.render(true);
    return app;
  } catch (error) {
    console.error("XJZL | 角色资源同步失败:", error);
    ui.notifications.error(game.i18n.localize("XJZL.Settings.ResourceSync.Failed"));
    return undefined;
  } finally {
    // 关闭失败只留警告：它是非关键清理路径，不应把窗口问题误报成同步失败，也不能静默吞掉。
    await progress?.close().catch(error => console.warn("XJZL | 角色资源同步进度窗口关闭失败:", error));
    resourceSyncPending = null;
  }
}

/** 注册工具栏、目录、Token HUD 及战利品聊天卡交互。 */
export function registerInterfaceHooks() {
  /** 注册 Token 栏高频目标工具，以及左侧「侠界系统工具」场景控件大类；保留先注册的同名工具。 */
  Hooks.on('getSceneControlButtons', (controls) => {
    const isGM = game.user.isGM;

    const tokenTools = controls.tokens?.tools;
    if (!tokenTools) {
      console.warn("XJZL | 无法找到 Token 控制层级，Token 工具按钮添加失败。");
    } else {
      if ((isGM || game.settings.get("xjzl-system", "allowPlayerDamageTool")) && !tokenTools["damage-tool"]) {
        tokenTools["damage-tool"] = {
          name: "damage-tool",
          order: 90,
          title: "XJZL.UI.DamageTool.Title",
          icon: "fas fa-meteor",
          visible: true,
          button: true,
          onChange: () => openDamageTool()
        };
      }

      if ((isGM || game.settings.get("xjzl-system", "allowPlayerEffectPicker")) && !tokenTools["effect-picker"]) {
        tokenTools["effect-picker"] = {
          name: "effect-picker",
          order: 91,
          title: "XJZL.UI.Toolbar.EffectPicker",
          icon: "fas fa-hand-sparkles",
          visible: true,
          button: true,
          onChange: () => EffectSelectionDialog.open()
        };
      }
    }

    const systemTools = controls.xjzl ??= {
      name: "xjzl",
      title: "XJZL.UI.Toolbar.SystemTools",
      icon: "fas fa-yin-yang",
      order: 99,
      visible: true,
      tools: {}
    };
    systemTools.tools ??= {};
    const tools = systemTools.tools;

    if (game.settings.get("xjzl-system", "enableCombatStats") && !tools["combat-meter"]) {
      tools["combat-meter"] = {
        name: "combat-meter",
        order: 1,
        title: "XJZL.UI.Toolbar.CombatMeter",
        icon: "fas fa-chart-bar",
        visible: true,
        button: true,
        onChange: () => {
          const app = CombatMeterUI.instance;
          if (app) {
            if (app.rendered) {
              app.close();
            } else {
              app.render({ force: true });
            }
          }
        }
      };
    }

    if (isGM && !tools["resource-sync"]) {
      tools["resource-sync"] = {
        name: "resource-sync",
        order: 2,
        title: "XJZL.Settings.ResourceSync.Toolbar",
        icon: "fas fa-arrows-rotate",
        visible: true,
        button: true,
        onChange: () => openResourceSync()
      };
    }

    if (!tools["compendium-browser"]) {
      tools["compendium-browser"] = {
        name: "compendium-browser",
        order: 3,
        title: "XJZL.UI.Toolbar.Compendium",
        icon: "fas fa-book-open",
        visible: true,
        button: true,
        onChange: () => {
          if (game.xjzl?.compendiumBrowser) {
            game.xjzl.compendiumBrowser.render(true);
          } else {
            ui.notifications.warn(game.i18n.localize("XJZL.UI.Toolbar.CompendiumNotReady"));
          }
        }
      };
    }

    if (isGM && !tools["character-generator"]) {
      tools["character-generator"] = {
        name: "character-generator",
        order: 4,
        title: "XJZL.UI.Toolbar.CharacterGenerator",
        icon: "fas fa-dice-d20",
        visible: true,
        button: true,
        onChange: () => {
          game.xjzl?.characterGenerator?.open();
        }
      };
    }

    if (!tools["arena"]) {
      tools["arena"] = {
        name: "arena",
        order: 5,
        title: "XJZL.UI.Toolbar.Arena",
        icon: "fas fa-trophy",
        visible: true,
        button: true,
        onChange: () => {
          XJZLArenaApp.open();
        }
      };
    }
  });

  /* -------------------------------------------- */
  /*  Token HUD 改造（实现左键叠层，右键减少层）     */
  /* -------------------------------------------- */
  Hooks.on("renderTokenHUD", (app, html, data) => {
    const actor = app.object.actor;
    if (!actor) return;

    const element = html instanceof HTMLElement ? html : html[0];
    const statusIcons = element.querySelectorAll(".status-effects .effect-control");

    statusIcons.forEach((icon) => {
      const slug = icon.dataset.statusId;
      const statusData = CONFIG.statusEffects[slug];
      if (!statusData) return;

      // 克隆节点移除旧事件
      const newIcon = icon.cloneNode(true);

      // 绑定左键 (添加/叠层)
      newIcon.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 深拷贝数据，避免污染 CONFIG
        const dataToAdd = foundry.utils.deepClone(statusData);
        await game.xjzl.api.effects.addEffect(actor, dataToAdd);
      });

      // 阻止浏览器在状态图标上打开右键菜单。
      newIcon.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });

      // Foundry V14 在 HUD 根节点处理 auxclick，在图标上拦截同一事件以免原生逻辑整条移除。
      newIcon.addEventListener("auxclick", async (event) => {
        if (event.button !== 2) return;
        event.preventDefault();
        event.stopPropagation();
        await game.xjzl.api.effects.removeEffect(actor, slug, 1);
      });

      icon.replaceWith(newIcon);
    });
  });

  Hooks.on("renderItemDirectory", renderBrowserButton);
  Hooks.on("renderCompendiumDirectory", renderBrowserButton);

  /**
   * 渲染角色目录时的钩子
   * 作用：对玩家隐藏 "container" 类型的 Actor，避免侧边栏剧透
   */
  Hooks.on("renderActorDirectory", (app, html, data) => {
    const element = html instanceof HTMLElement ? html : html[0];
    const headerActions = element?.querySelector(".header-actions");
    if (game.user.isGM && headerActions && !element.querySelector(".xjzl-character-generator-btn")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "xjzl-character-generator-btn";
      button.style.cssText = "min-width: 96%; margin: 0 2% 5px 2%; display: flex; align-items: center; justify-content: center; gap: 5px;";
      button.innerHTML = `<i class="fas fa-dice-d20"></i> ${game.i18n.localize("XJZL.CharacterGenerator.Open")}`;
      button.addEventListener("click", event => {
        event.preventDefault();
        game.xjzl?.characterGenerator?.open();
      });
      headerActions.after(button);
    }

    // GM 始终可见所有，且已经拥有随机人物入口。
    if (game.user.isGM) return;

    // 2. 筛选需要隐藏的 Actor ID
    // 逻辑：类型是 container 且 当前用户不是 Owner (即 Observer 或 None)
    const hiddenActorIds = game.actors
      .filter(a => a.type === "container" && !a.isOwner)
      .map(a => a.id);

    // 3. 获取或创建样式标签
    const styleId = "xjzl-hide-containers";
    let styleElement = document.getElementById(styleId);

    // 如果没有需要隐藏的（比如玩家买了仓库，有了 Owner 权限），且样式标签存在，则清空它
    if (hiddenActorIds.length === 0) {
      if (styleElement) styleElement.innerText = "";
      return;
    }

    // 4. 构建 CSS 规则
    const selector = hiddenActorIds.map(id => `.directory-item[data-entry-id="${id}"]`).join(", ");
    const cssRule = `${selector} { display: none !important; }`;

    // 5. 比对内容
    // 只有当规则发生变化时（比如新发现了战利品），才操作 DOM
    if (!styleElement) {
      styleElement = document.createElement("style");
      styleElement.id = styleId;
      document.head.appendChild(styleElement);
    }

    if (styleElement.innerText !== cssRule) {
      styleElement.innerText = cssRule;
    }
  });


  /**
   * 监听聊天消息渲染钩子
   * 用于修复自定义 Loot Card 的拖拽功能
   */
  Hooks.on("renderChatMessageHTML", (message, html) => {
    // 在消息容器上委托拖拽事件，覆盖动态插入的战利品条目。
    html.addEventListener("dragstart", (event) => {
      // 检查被拖动的元素是不是我们的 loot-item
      const target = event.target.closest(".loot-item[draggable='true']");

      if (target && target.dataset.dragData) {
        // 写入拖拽数据
        event.dataTransfer.setData("text/plain", target.dataset.dragData);
        event.dataTransfer.effectAllowed = "copy";

        // 阻止事件冒泡（可选，但在聊天栏里通常是个好习惯）
        event.stopPropagation();
      }
    });

    // 单击战利品条目直接打开对应物品/野兽详情表，便于先查看再拖拽分配。
    html.addEventListener("click", async (event) => {
      const target = event.target.closest(".loot-item[data-uuid]");
      if (!target?.dataset.uuid) return;
      event.preventDefault();
      try {
        const doc = await fromUuid(target.dataset.uuid);
        doc?.sheet?.render(true);
      } catch (err) {
        console.warn("XJZL | 打开战利品详情失败:", err);
      }
    });
  });
}

/** 物品与合集目录共享同一浏览器实例及入口样式。 */
function renderBrowserButton(app, html) {
  const element = html instanceof HTMLElement ? html : html[0];
  const headerActions = element.querySelector(".header-actions");
  if (!headerActions) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "xjzl-browser-btn";
  button.style.cssText = "min-width: 96%; margin: 0 2% 5px 2%; display: flex; align-items: center; justify-content: center; gap: 5px;";
  button.innerHTML = `<i class="fas fa-book-open"></i> ${game.i18n.localize("XJZL.UI.Toolbar.Compendium")}`;

  button.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (game.xjzl?.compendiumBrowser) {
      game.xjzl.compendiumBrowser.render(true);
    } else {
      ui.notifications.warn(game.i18n.localize("XJZL.UI.Toolbar.CompendiumNotReady"));
    }
  });

  headerActions.after(button);
}
