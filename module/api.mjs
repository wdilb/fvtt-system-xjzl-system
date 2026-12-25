import { ChatCardManager } from "./managers/chat-manager.mjs";
import { TargetManager } from "./managers/target-manager.mjs";
import { ActiveEffectManager } from "./managers/active-effect-manager.mjs";
import { CounterManager } from "./managers/counter-manager.mjs";
import { EncounterManager } from "./managers/encounter-manager.mjs";
import { GenericDamageTool } from "./applications/damage-tool.mjs";
import { EffectSelectionDialog } from "./applications/effect-selection-dialog.mjs";
import { SeedingManager } from "./utils/seeding/index.mjs";
import { XJZLCompendiumBrowser } from "./applications/compendium-browser.mjs";
import { CompendiumDrawManager } from "./managers/compendium-draw-manager.mjs";
import { XJZLCharacterGeneratorApp } from "./applications/character-generator.mjs";
import { XJZLMacros } from "./utils/macros.mjs";
import { ActionTracker } from "./applications/action-tracker.mjs";
import { normalizeCastAction } from "./utils/utils.mjs";
import { xjzlSocket } from "./socket.mjs";
import { AuraManager } from "./region/xjzl-aura-manager.mjs";
import { openAuraQuick, placeAura } from "./region/xjzl-aura-quick.mjs";
import { openUltimatePreview, playUltimatePreview, stopAllUltimateEffects } from "./managers/ultimate-fx-manager.mjs";
import { EncounterRuntimeApp } from "./applications/encounter-runtime.mjs";
import { ArenaManager } from "./managers/arena-manager.mjs";
import { XJZLArenaApp } from "./applications/arena-app.mjs";
import { createClientViewAdapterApi } from "./utils/client-view-adapter.mjs";
import { readAuraVisual } from "./region/xjzl-aura-fx.mjs";

/** 在 ready 阶段安装公开 API，三个就绪通知仅保证对应子接口可用。 */
export function installPublicApi() {
  // 合集浏览器启动时保留已有命名空间，完成实例化后按原顺序安装公开接口。
  if (!game.xjzl) game.xjzl = {};

  // --- 实例化合集浏览器 ---
  const compendiumBrowser = new XJZLCompendiumBrowser();
  // 自动开始构建索引
  compendiumBrowser.loadData();

  game.xjzl = {
    api: {
      effects: ActiveEffectManager,
      // 角色计数器公开门面，供 UI、宏与脚本共用
      counters: CounterManager,
      viewAdapter: createClientViewAdapterApi({ getAuraVisual: readAuraVisual }),
      // 动作计数交给客户端 HUD 呈现时仍由系统验证角色权限并写入原 flags。
      actionTracker: {
        normalizeCastAction,
        getActions: actor => ActionTracker.getActions(actor),
        setAction: (actor, type, available) => ActionTracker.setAction(actor, type, available),
        setPresentationOwner: owner => ActionTracker.setPresentationOwner(owner),
        hasActiveTargetSelection: () => TargetManager.hasActiveSelection()
      },
      targetSelection: {
        subscribe: listener => TargetManager.subscribeSelection(listener),
        select: (sessionId, tokenUuid) => TargetManager.selectSessionTarget(sessionId, tokenUuid),
        hover: (sessionId, tokenUuid) => TargetManager.hoverSessionTarget(sessionId, tokenUuid),
        cancel: sessionId => TargetManager.cancelSelectionSession(sessionId)
      },
      // 仅公开当前用户可见、可执行的聊天卡摘要及白名单操作；消息本身仍为事实源。
      chatActions: {
        get: messageId => ChatCardManager.getSharedAction(messageId),
        execute: (messageId, request) => ChatCardManager.executeSharedAction(messageId, request)
      },
      // 状态盘在发布构建后会打包进主入口，对外提供稳定窗口入口避免模块按源码路径动态导入。
      effectPicker: {
        open: () => EffectSelectionDialog.open(),
        openForActor: actor => EffectSelectionDialog.openForActor(actor)
      }
    }
  };
  globalThis.Hooks?.callAll?.("xjzl.actionTrackerReady", game.xjzl.api.actionTracker);
  globalThis.Hooks?.callAll?.("xjzl.targetSelectionReady", game.xjzl.api.targetSelection);
  globalThis.Hooks?.callAll?.("xjzl.viewAdapterReady", game.xjzl.api.viewAdapter);

  // 合集浏览器实例供目录入口和宏复用。
  game.xjzl.compendiumBrowser = compendiumBrowser;
  // 生成器复用同一个浏览器实例，保证范围快照、来源缓存和普通浏览入口一致。
  game.xjzl.characterGenerator = {
    open: options => XJZLCharacterGeneratorApp.open({ browser: compendiumBrowser, ...options })
  };
  // Socket 引用供系统内需要 GM 权限的客户端请求使用。
  game.xjzl.socket = xjzlSocket;
  // 刷新重连后同步尚未启封的机缘宝匣及 GM 进度浮条。
  CompendiumDrawManager.init();
  // 保留 encounters 作为兼容 API，仅暴露战局 HUD 的稳定打开与关联入口。
  game.xjzl.encounters = {
    open: (combat = game.combat) => EncounterRuntimeApp.open(combat),
    link: (combat = game.combat) => EncounterManager.chooseEncounter(combat)
  };
  // 对外保留原有可扩展应用类入口。
  game.xjzl.applications = {
    XJZLCompendiumBrowser,
    XJZLCharacterGeneratorApp,
    XJZLArenaApp,
    EffectSelectionDialog
  };
  // 演武擂台公开入口：打开窗口与事务管理器。
  game.xjzl.arena = {
    open: () => XJZLArenaApp.open(),
    manager: ArenaManager
  };

  // 伤害工具宏只依赖稳定的纯数据入口，不暴露窗口实例或内部状态。
  game.xjzl.damageTool = {
    executePreset: preset => GenericDamageTool.executePreset(preset)
  };

  game.xjzl.Macros = XJZLMacros;

  // 脚本和宏通过此入口创建、查询、重建或消除 Region 光环。
  game.xjzl.aura = AuraManager;

  // 区域工具栏和脚本共用快建入口；脚本可用 place 等待玩家选点。
  game.xjzl.auraQuick = {open: openAuraQuick, place: placeAura};

  // 宏可点播视觉预览；它不施展招式或更改角色资源，默认仅本机播放。
  game.xjzl.ultimateEffects = {openPreview: openUltimatePreview, playPreview: playUltimatePreview, stop: stopAllUltimateEffects};

  if (game.user.isGM) {
    game.xjzl.seed = SeedingManager;
  }
}
