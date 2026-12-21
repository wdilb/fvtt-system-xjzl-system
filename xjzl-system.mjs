/**
 * 侠界之旅 - 系统主入口
 * Author: Tiwelee
 * Tech Stack: Foundry V14, ESM, DataModels
 */

// 导入 Document 类
import { XJZLActor } from "./module/documents/actor.mjs";
import { XJZLItem } from "./module/documents/item.mjs";
import { XJZLActiveEffect } from "./module/documents/active-effect.mjs";
import { XJZLCombat } from "./module/documents/combat.mjs";
import { registerEffectDurationSetting } from "./module/utils/effect-duration.mjs";
import {
  migrateLegacyHostileChatHideSetting,
  registerHostileChatHideSettings
} from "./module/utils/chat-detail-access.mjs";

// 导入 DataModels (数据结构)
import { XJZLCharacterData } from "./module/data/actor/character.mjs";
// import { XJZLNPCData } from "./module/data/actor/npc.mjs"; // npc就使用和character一样的数据好了
import { XJZLContainerData } from "./module/data/actor/container.mjs";
import { XJZLCreatureData } from "./module/data/actor/creature.mjs";
import { XJZLNeigongData } from "./module/data/item/neigong.mjs";
import { XJZLWuxueData } from "./module/data/item/wuxue.mjs"
import { XJZLWeaponData } from "./module/data/item/weapon.mjs";
import { XJZLArmorData } from "./module/data/item/armor.mjs";
import { XJZLQizhenData } from "./module/data/item/qizhen.mjs";
import { XJZLConsumableData } from "./module/data/item/consumable.mjs";
import { XJZLManualData } from "./module/data/item/manual.mjs";
import { XJZLMiscData } from "./module/data/item/misc.mjs";
import { XJZLArtBookData } from "./module/data/item/art-book.mjs";
import { XJZLPersonalityData } from "./module/data/item/personality.mjs";
import { XJZLBackgroundData } from "./module/data/item/background.mjs";
import { XJZLTraitData } from "./module/data/item/trait.mjs";
import { XJZLEncounterData } from "./module/data/item/encounter.mjs";

// 导入 Sheets (UI)
import { XJZLCharacterSheet } from "./module/sheets/character-sheet.mjs";
import { XJZLCreatureSheet } from "./module/sheets/creature-sheet.mjs";
import { XJZLLootWorkbenchSheet } from "./module/sheets/loot-workbench-sheet.mjs";
import { XJZLNeigongSheet } from "./module/sheets/neigong-sheet.mjs";
import { XJZLWuxueSheet } from "./module/sheets/wuxue-sheet.mjs";
import { XJZLEquipmentSheet } from "./module/sheets/equipment-sheet.mjs";
import { XJZLGeneralItemSheet } from "./module/sheets/general-item-sheet.mjs";
import { XJZLArtBookSheet } from "./module/sheets/art-book-sheet.mjs";
import { XJZLPersonalitySheet } from "./module/sheets/personality-sheet.mjs";
import { XJZLBackgroundSheet } from "./module/sheets/background-sheet.mjs";
import { XJZLActiveEffectConfig } from "./module/sheets/active-effect-config.mjs";
import { XJZLTraitSheet } from "./module/sheets/trait-sheet.mjs";
import { XJZLEncounterSheet } from "./module/sheets/encounter-sheet.mjs";

//导入管理器
import { ChatCardManager } from "./module/managers/chat-manager.mjs";
import { TargetManager } from "./module/managers/target-manager.mjs";
import { CombatReorderManager } from "./module/managers/combat-reorder-manager.mjs";
import { ActiveEffectManager } from "./module/managers/active-effect-manager.mjs";
import { CounterManager } from "./module/managers/counter-manager.mjs";
import { getEffectScopeKey } from "./module/utils/counter-utils.mjs";
import { CombatStatsManager } from "./module/managers/combat-stats-manager.mjs";
import { EncounterManager } from "./module/managers/encounter-manager.mjs";
import { ScriptInteractionManager, initScriptInteraction } from "./module/managers/script-interaction-manager.mjs";
import { SCRIPT_INTERACTION_QUERY_NAME } from "./module/utils/script-interaction-policy.mjs";
import { clearCombatStartResetState, getCombatResetEpoch, isCombatEventLive, runCombatEndCounterResets, runCombatLifecycleScripts } from "./module/utils/combat-lifecycle.mjs";

//导入工具
import { GenericDamageTool } from "./module/applications/damage-tool.mjs";
import { EffectSelectionDialog } from "./module/applications/effect-selection-dialog.mjs";
import { SeedingManager } from "./module/utils/seeding/index.mjs";  //合集包数据转换类
import { XJZLCompendiumBrowser } from "./module/applications/compendium-browser.mjs";
import { CompendiumDrawManager } from "./module/managers/compendium-draw-manager.mjs";
import { XJZLCharacterGeneratorApp } from "./module/applications/character-generator.mjs";
import { setupSocket } from "./module/socket.mjs";
import { XJZLMacros } from "./module/utils/macros.mjs";
import { ActionTracker } from "./module/applications/action-tracker.mjs";
import { normalizeCastAction } from "./module/utils/utils.mjs";
import { ToneTracker } from "./module/applications/tone-tracker.mjs";
import { CombatMeterUI } from "./module/applications/combat-meter-ui.mjs";
import { xjzlSocket } from "./module/socket.mjs";
import { registerAuraBehavior } from "./module/region/xjzl-aura-behavior.mjs";
import { AuraManager } from "./module/region/xjzl-aura-manager.mjs";
import { registerAuraQuick, openAuraQuick, placeAura } from "./module/region/xjzl-aura-quick.mjs";
import { registerAuraFxSetting } from "./module/region/xjzl-aura-fx.mjs";
import { registerCombatFxSetting } from "./module/managers/combat-fx-manager.mjs";
import { registerActionFxHooks } from "./module/managers/action-fx-manager.mjs";
import { registerUltimateFxSetting, openUltimatePreview, playUltimatePreview, stopAllUltimateEffects } from "./module/managers/ultimate-fx-manager.mjs";
import { parseBackgroundAssets, resolveBackgroundItems, grantAndTrack, revokeBackgroundGrants, grantSectAssets, revokeAllSectGrants } from "./module/utils/background-assets.mjs";
import { EncounterRuntimeApp } from "./module/applications/encounter-runtime.mjs";
import { ArenaManager } from "./module/managers/arena-manager.mjs";
import { registerArenaFxSetting } from "./module/managers/arena-fx-manager.mjs";
import { XJZLArenaApp } from "./module/applications/arena-app.mjs";
import { runResourceSync, isResourceSyncRunning } from "./module/managers/resource-sync-manager.mjs";
import { XJZLResourceSyncReport } from "./module/applications/resource-sync-report.mjs";
import { registerAEMigrationSetting, runAEMigrationsIfNeeded } from "./module/migration/ae-migration.mjs";
import { createClientViewAdapterApi } from "./module/utils/client-view-adapter.mjs";
import { readAuraVisual } from "./module/region/xjzl-aura-fx.mjs";

// 导入配置
import { XJZL } from "./module/config.mjs";

import { XJZLPause } from "./module/pause.mjs";

/* -------------------------------------------- */
/*  Init Hook (初始化钩子)                       */
/* -------------------------------------------- */

Hooks.once("init", async function () {
  console.log(`侠界之旅系统 - v${game.system.version} 初始化中...`);

  // 1. 将自定义配置挂载到全局 CONFIG
  CONFIG.XJZL = XJZL;

  // 脚本交互（ask）问答通道：所有客户端都可能作为决策人接收问题。
  // 处理入口校验真实发送者、宿主、接收者与载荷后打开本地表单。
  CONFIG.queries[SCRIPT_INTERACTION_QUERY_NAME] = (data, context) =>
    ScriptInteractionManager.handleInteractionQuery(data, context);
  // 问答生命周期钩子：断线取消与宿主删除中止。
  initScriptInteraction();

  // 类型声明位于 system.json；客户端模型需在本地化扫描前注册。
  registerAuraBehavior();
  // 光环管理器钩子（来源生命周期、时限、维持）在此一并注册。
  AuraManager.init();
  // 快建工具：Region placeable 子类（自绘显示名标签）与工具栏按钮注册。
  registerAuraQuick();
  // 光环视觉增强（AURA-07）：圆轮廓随 Region 子类生效；粒子设置在此注册。
  registerAuraFxSetting();
  // 受击视觉反馈：每位玩家独立控制，开关切换无需刷新页面。
  registerCombatFxSetting();
  // 2.5D 战斗动作视觉清理钩子
  registerActionFxHooks();
  // 绝招演出独立于受击反馈，客户端可随时关闭，不参与战斗事务。
  registerUltimateFxSetting();

  // 替换系统的暂停类
  CONFIG.ui.pause = XJZLPause;

  // 原生回合标记未指定图片或图片加载失败时使用系统图；世界与 Token 均可配置专用图片。
  CONFIG.Combat.fallbackTurnMarker = "systems/xjzl-system/assets/picture/pause-bg.png";

  registerAEMigrationSetting();
  registerEffectDurationSetting();
  ArenaManager.registerSettings();
  registerArenaFxSetting();

  // 是否启用侠界自定义距离
  game.settings.register("xjzl-system", "customDistanceRule", {
    name: "启用侠界自定义距离规则 (1-2-2-2)",
    hint: "开启后，移动和测量将遵循：直行1，第一步斜行1，后续斜行2的规则，并按核心地形消耗倍率折算。仅对场景网格对角线规则为「等效 Equidistant (1)」的场景生效，其他对角线规则下沿用核心原生计算。\n如果关闭，将使用FVTT核心设置（如欧几里得或5-10-5）进行计算。建议开启以获得最佳体验。",
    scope: "world",      // 世界级设置，保持同步
    config: true,        // 显示在菜单里
    default: true,       // 默认开启
    type: Boolean,
    requiresReload: true // 重要！修改底层原型必须刷新页面才能生效/还原
  });
  // 获取用户设置
  const useCustomRule = game.settings.get("xjzl-system", "customDistanceRule");
  if (useCustomRule) {

    // 替换FVTT自带的一定距离计算方式
    const SquareGrid = foundry.grid.SquareGrid;

    if (!SquareGrid) {
      console.error("XJZL | 无法找到 SquareGrid 类，移动距离计算修改失败。");
      return;
    }

    // ==========================================
    // 第一部分：Token 拖拽计算
    // ==========================================
    // 保留核心测量，以取得路径段结构和原生地形成本。
    const originalMeasurePath = SquareGrid.prototype.measurePath;

    /**
     * 等效对角方格按家规改写每段距离/成本与总距离；其他规则返回核心结果。
     * 家规分支要求路径点含画布像素 x/y；总 cost 与路径点累计值保留核心语义。
     */
    SquareGrid.prototype.measurePath = function (waypoints, options = {}) {

      // 调用原始方法获取 segments 结构
      const result = originalMeasurePath.call(this, waypoints, options);

      if (!result || !result.segments || result.segments.length === 0) return result;
      if (this.diagonals !== CONST.GRID_DIAGONALS.EQUIDISTANT) return result;

      const d = canvas.dimensions;
      let globalDiagonalCount = 0; // 全局斜向计数 (跨越多个线段累加)
      let runningTotal = 0;

      for (let i = 0; i < result.segments.length; i++) {
        const s = result.segments[i];
        const p0 = waypoints[i];
        const p1 = waypoints[i + 1];

        if (!p0 || !p1) continue;

        // 计算像素差
        const dxPixels = p1.x - p0.x;
        const dyPixels = p1.y - p0.y;

        // 转换为格子数
        const nx = Math.round(Math.abs(dxPixels) / d.size);
        const ny = Math.round(Math.abs(dyPixels) / d.size);

        // 计算直行和斜行步数
        const diagonalSteps = Math.min(nx, ny);
        const straightSteps = Math.abs(ny - nx);

        // === 核心计费逻辑 (1-2-2-2...) ===
        // 每步斜向按 2 计算，第一步全局斜向扣除 1 (即 1-2-2-2 逻辑)
        let segGridCost = straightSteps + (diagonalSteps * 2);
        if (globalDiagonalCount === 0 && diagonalSteps > 0) {
          segGridCost -= 1;
        }
        globalDiagonalCount += diagonalSteps;

        // 提取地形倍率 (Terrain Factor)
        const standardGeometricSteps = Math.max(nx, ny);
        let terrainMultiplier = 1;

        if (standardGeometricSteps > 0 && typeof s.cost === "number") {
          terrainMultiplier = s.cost / standardGeometricSteps;
        }

        // 计算距离数值
        const finalSegCost = segGridCost * terrainMultiplier;
        // 核心 cost 已含每格单位距离，不能在地形倍率折算后再次相乘。
        const finalSegDistance = finalSegCost;

        // 回写数据
        s.distance = finalSegDistance;
        if (typeof s.cost !== "undefined") {
          s.cost = finalSegCost;
        }

        // 更新显示的标签
        s.label = String(Math.round(finalSegDistance * 100) / 100);

        runningTotal += finalSegDistance;
      }

      // 更新总结果
      result.distance = runningTotal;
      if (typeof result.totalDistance !== "undefined") result.totalDistance = runningTotal;

      return result;
    };


    // ==========================================
    //  第二部分：测量尺 (快捷键 R) 的表现层劫持补丁
    // ==========================================
    // 标尺会调用 measurePath（每段 distance/cost 已被劫持重写），但其标签
    // 读取的路径点累计距离不随劫持改写，多段斜线路径下与家规值不一致。
    // 在此拦截标签生成函数，按路径坐标以家规重新计算显示值。
    if (CONFIG.Canvas?.rulerClass?.prototype?._getWaypointLabelContext) {
      const originalGetLabel = CONFIG.Canvas.rulerClass.prototype._getWaypointLabelContext;

      CONFIG.Canvas.rulerClass.prototype._getWaypointLabelContext = function (waypoint, state) {
        // 非等效对角设置下测量沿用核心原生值，标签同样不做家规覆写
        if (canvas.grid?.diagonals !== CONST.GRID_DIAGONALS.EQUIDISTANT) {
          return originalGetLabel.call(this, waypoint, state);
        }
        // 先获取原生渲染上下文
        const context = originalGetLabel.call(this, waypoint, state);
        if (!context) return context;

        // 提取测量尺画出的所有路径点（核心存于 this.path 中）
        const points = this.path || [];
        if (points.length < 2) return context;
        const d = canvas.dimensions;
        let globalDiagonalCount = 0;
        let runningTotalGrid = 0;// 只记录纯格子数，延迟做乘法

        // 重新遍历路径，用侠界之旅的 1-2-2-2 逻辑强制覆写
        for (let i = 0; i < points.length - 1; i++) {
          const p0 = points[i];
          const p1 = points[i + 1];

          // 和 token 移动一样，通过除以 d.size 并取整 (Math.round)，
          // 强制将任何 0.5 格子这类的“物理距离”坍缩为整数“逻辑格子步数”
          const dxPixels = p1.x - p0.x;
          const dyPixels = p1.y - p0.y;
          const nx = Math.round(Math.abs(dxPixels) / d.size);
          const ny = Math.round(Math.abs(dyPixels) / d.size);

          const diagonalSteps = Math.min(nx, ny);
          const straightSteps = Math.abs(ny - nx);

          let segGridCost = straightSteps + (diagonalSteps * 2);
          if (globalDiagonalCount === 0 && diagonalSteps > 0) {
            segGridCost -= 1;
          }
          globalDiagonalCount += diagonalSteps;
          // 累加距离 (独立 Ruler 不算地形影响，直接乘以单位距离)
          runningTotalGrid += segGridCost;
          // 当算到当前需要显示的那个坐标节点时，拦截并替换它的显示文本
          if (Math.abs(p1.x - waypoint.x) < 1 && Math.abs(p1.y - waypoint.y) < 1) {
            const finalDist = Math.round((runningTotalGrid * d.distance) * 100) / 100;
            if (context.distance && typeof context.distance === "object") {
              context.distance.total = String(finalDist); // 修改内部的值
            } else {
              // 核心未提供距离对象时补齐同一结构，确保标签仍显示家规值。
              context.distance = { total: String(finalDist) };
            }

            // 同步已有的 label/text 字段，避免读取者取得不同的显示值。
            if (context.label !== undefined) {
              const unit = canvas.grid.units ? ` ${canvas.grid.units}` : "";
              context.label = `${finalDist}${unit}`;
            }
            if (context.text !== undefined) {
              context.text = String(finalDist);
            }
            break;
          }
        }
        return context;
      };
    }

    console.log("XJZL | 已成功应用自定义距离移动计算。");
  }

  // unregisterSheet 须传表单类才能注销核心 AE 表；已保存的失效默认表设置在 ready 阶段修正。
  foundry.applications.apps.DocumentSheetConfig.unregisterSheet(ActiveEffect, "core", foundry.applications.sheets.ActiveEffectConfig);

  foundry.applications.apps.DocumentSheetConfig.registerSheet(ActiveEffect, "xjzl-system", XJZLActiveEffectConfig, {
    makeDefault: true,
    label: "XJZL Active Effect Config"
  });

  // 保留核心状态表的数组迭代与 id 直查能力，清空默认条目后写入系统状态。
  CONFIG.statusEffects.length = 0;
  for (const status of CONFIG.XJZL.statusEffects) {
    CONFIG.statusEffects[status.id] = status;
  }

  // 修改世界时间配置
  CONFIG.time.roundTime = 2; // 1 轮 = 2 秒（侠界时长规则）
  // 一轮只推进 roundTime；AE 的战斗外 turns 换算在文档中单独处理。
  CONFIG.time.turnTime = 0;

  // 1. 配置 Combat 先攻设置
  CONFIG.Combat.initiative = {
    // 先攻公式（经 actor.getRollData() 解析 @ 引用）
    // @attributes.shenfa.value 必须能通过 actor.getRollData() 访问到
    formula: "1d20 + @init",
    decimals: 2 // 出现平局时保留2位小数
  };

  // 2. 注册自定义 Document 类 (逻辑层)
  CONFIG.Actor.documentClass = XJZLActor;
  CONFIG.Item.documentClass = XJZLItem;
  // ActiveEffect 子类承接装备抑制、战斗内外独立计时及系统效果规则。
  CONFIG.ActiveEffect.documentClass = XJZLActiveEffect;
  CONFIG.Combat.documentClass = XJZLCombat;
  // 使用核心过期事件物理删除特效，避免与系统回合逻辑重复清理。
  CONFIG.ActiveEffect.expiryAction = "delete";

  // 3. 注册 DataModels (数据层)
  // 将 system.json 中定义的类型与 JS 类绑定
  CONFIG.Actor.dataModels = {
    character: XJZLCharacterData,
    npc: XJZLCharacterData,
    creature: XJZLCreatureData,
    container: XJZLContainerData
  };

  CONFIG.Item.dataModels = {
    neigong: XJZLNeigongData,
    wuxue: XJZLWuxueData, // 注册武学数据
    weapon: XJZLWeaponData,
    armor: XJZLArmorData,
    qizhen: XJZLQizhenData,
    consumable: XJZLConsumableData,
    manual: XJZLManualData,
    misc: XJZLMiscData,
    art_book: XJZLArtBookData,
    personality: XJZLPersonalityData,
    background: XJZLBackgroundData,
    trait: XJZLTraitData,
    encounter: XJZLEncounterData
  };

  // 4. 注册 Sheets (表现层)
  // 使用命名空间访问 Actors 集合
  const Actors = foundry.documents.collections.Actors;
  // 使用命名空间访问 V1 ActorSheet (用于注销)
  const ActorSheet = foundry.applications.sheets.ActorSheet;
  // 注销默认 Sheet，注册我们需要用来渲染的 AppV2 Sheet
  Actors.unregisterSheet("core", ActorSheet);

  // AppV2 Sheet 仍通过 DocumentSheetConfig 注册。
  Actors.registerSheet("xjzl-system", XJZLCharacterSheet, {
    types: ["character", "npc"],
    makeDefault: true,
    label: "XJZL.Sheet.Character"
  });

  Actors.registerSheet("xjzl-system", XJZLCreatureSheet, {
    types: ["creature"],
    makeDefault: true,
    label: "XJZL.Sheet.Creature"
  });

  Actors.registerSheet("xjzl-system", XJZLLootWorkbenchSheet, {
    types: ["container"],
    makeDefault: true,
    label: "XJZL.Sheet.Container"
  });

  // ---注册 Item Sheet ---
  // 使用命名空间访问 Items 集合
  const Items = foundry.documents.collections.Items;
  // 使用命名空间访问 V1 ItemSheet (用于注销)
  const ItemSheet = foundry.applications.sheets.ItemSheet;
  Items.unregisterSheet("core", ItemSheet);
  // 注册内功表单
  Items.registerSheet("xjzl-system", XJZLNeigongSheet, {
    types: ["neigong"],
    makeDefault: true,
    label: "XJZL.Sheet.Neigong"
  });

  // 注册武学表单
  Items.registerSheet("xjzl-system", XJZLWuxueSheet, {
    types: ["wuxue"],
    makeDefault: true,
    label: "XJZL.Sheet.Wuxue"
  });

  // 注册装备表单 (复用同一个类)
  Items.registerSheet("xjzl-system", XJZLEquipmentSheet, {
    types: ["weapon", "armor", "qizhen"], // 同时绑定三种类型
    makeDefault: true,
    label: "XJZL.Sheet.Equipment" // 记得在 zh-cn.json 里加这个 label
  });

  // 注册物品表单
  Items.registerSheet("xjzl-system", XJZLGeneralItemSheet, {
    types: ["consumable", "manual", "misc"],
    makeDefault: true,
    label: "XJZL.Sheet.GeneralItem"
  });

  //注册技艺书籍
  Items.registerSheet("xjzl-system", XJZLArtBookSheet, {
    types: ["art_book"],
    makeDefault: true,
    label: "XJZL.Sheet.ArtBook"
  });

  //注册性格特质
  Items.registerSheet("xjzl-system", XJZLPersonalitySheet, {
    types: ["personality"],
    makeDefault: true,
    label: "XJZL.Sheet.Personality"
  });

  //注册身世背景
  Items.registerSheet("xjzl-system", XJZLBackgroundSheet, {
    types: ["background"],
    makeDefault: true,
    label: "XJZL.Sheet.Background"
  });

  //注册特性/特效
  Items.registerSheet("xjzl-system", XJZLTraitSheet, {
    types: ["trait"],
    makeDefault: true,
    label: "XJZL.Sheet.Trait"
  });

  // 战局使用专用 Sheet，避免通用 Item Sheet 暴露无关字段。
  Items.registerSheet("xjzl-system", XJZLEncounterSheet, {
    types: ["encounter"],
    makeDefault: true,
    label: "XJZL.Sheet.Encounter"
  });

  // ==========================================
  //  5.注册 常用Handlebars 辅助函数
  // ==========================================

  registerHandlebarsHelpers();

  // 预加载 Handlebars 模板,必须等待预加载完成
  await preloadHandlebarsTemplates();

  // ==========================================
  //  6.注册 配置菜单
  // ==========================================
  // 敌对阵营自动聊天卡片的信息隐藏程度（保留旧布尔设置做启动迁移）
  registerHostileChatHideSettings();

  // 是否允许玩家使用伤害与治疗工具
  game.settings.register("xjzl-system", "allowPlayerDamageTool", {
    name: "允许玩家使用伤害与治疗工具",
    hint: "如果开启，玩家也能在左侧 Token 工具栏看到并使用【通用伤害与治疗工具】。通常仅供 GM 或可信赖的助手使用。",
    scope: "world",      // 这是一个世界级设置，所有客户端同步
    config: true,        // 显示在设置菜单中
    type: Boolean,
    default: true,      // 默认开启，关闭则仅GM可用
    requiresReload: true // 修改后刷新页面生效
  });

  // 是否启用 Alt+左键 快速选择目标
  game.settings.register("xjzl-system", "enableAltTargeting", {
    name: "启用快速选择目标 (Alt + 左键)",
    hint: "开启后，按住 Alt 键并左键点击 Token，可以快速选择目标（增量选择）。",
    scope: "client",     // 客户端级设置，每个玩家可以自己决定是否开启
    config: true,        // 显示在设置菜单中
    type: Boolean,
    default: true,       // 默认开启
    requiresReload: false // 不需要刷新，即改即生效
  });

  // 伤害工具与状态盘读取目标的方式：框选（画布选中）还是瞄准（Alt+左键）
  game.settings.register("xjzl-system", "targetSelectionMode", {
    name: "目标选择模式",
    hint: "通用伤害工具与状态盘读取目标的方式：框选 = 读取画布当前选中的 Token；瞄准 = 读取 Alt+左键 瞄准的目标。可在工具窗口内直接切换。",
    scope: "client",     // 每个玩家可以自己决定习惯的目标选取方式
    config: false,       // 仅在工具窗口内切换，不暴露到设置菜单
    type: String,
    choices: {
      controlled: "框选（画布选中）",
      targeted: "瞄准（Alt+左键）"
    },
    default: "controlled",
    requiresReload: false
  });

  // 是否播放江湖万卷阁的抽取演出
  game.settings.register("xjzl-system", "enableCompendiumDrawAnimation", {
    name: "启用江湖万卷阁抽取动画",
    hint: "开启后，抽取物品时会播放全屏显形演出；关闭后将直接把抽取结果发送到聊天栏。",
    scope: "client",      // 演出偏好由每位玩家自行决定
    config: true,
    type: Boolean,
    default: true,
    requiresReload: false // 抽取时即时读取，无需刷新
  });

  // 江湖万卷阁：排序偏好（客户端持久化，在浏览器统计条内切换，不进设置菜单）
  game.settings.register("xjzl-system", "compendiumBrowserSort", {
    name: "万卷阁排序偏好",
    hint: "江湖万卷阁卡片列表的排序方式，可在浏览器右上角切换。",
    scope: "client",
    config: false,
    type: String,
    choices: {
      name: "名称",
      "quality-desc": "品质降序",
      "quality-asc": "品质升序"
    },
    default: "name",
    requiresReload: false
  });

  // 江湖万卷阁：视图偏好（紧凑列表 / 图鉴网格，客户端持久化）
  game.settings.register("xjzl-system", "compendiumBrowserView", {
    name: "万卷阁视图偏好",
    hint: "江湖万卷阁卡片列表的呈现形态（简洁列表 / 图鉴网格）。",
    scope: "client",
    config: false,
    type: String,
    choices: {
      compact: "简洁列表",
      grid: "图鉴网格"
    },
    default: "compact",
    requiresReload: false
  });

  // 是否允许玩家使用状态选取器
  game.settings.register("xjzl-system", "allowPlayerEffectPicker", {
    name: "允许玩家使用状态选取器",
    hint: "开启后，玩家可以在 Token 工具栏看到【状态选取器】，并能查看场景内公开的特效。",
    scope: "world",
    config: true,
    type: Boolean,
    default: true, // 默认开启，关闭则仅GM可用
    requiresReload: true
  });

  // 是否在聊天栏显示状态变更
  game.settings.register("xjzl-system", "showEffectChatCards", {
    name: "在聊天栏显示状态变更",
    hint: "开启后，当角色获得、叠加或移除状态特效时，会在聊天栏发送一张提示卡片。",
    scope: "world",      // 这是一个世界级设置，全部人同步
    config: true,        // 显示在设置菜单中
    type: Boolean,
    default: false,      // 默认不开启
    requiresReload: false
  });

  // --- 野兽伤害规则设置 ---

  // 1. 计算模式
  game.settings.register("xjzl-system", "creatureDamageMode", {
    name: "野兽伤害计算模式",
    hint: "定义野兽受到伤害时如何扣除体力。\n规则书模式: 伤害>防护值，固定扣1点。\n倍率模式: 伤害越高，扣除体力越多。",
    scope: "world",
    config: true,
    type: String,
    choices: {
      "strict": "规则书模式 (固定 1 点)",
      "scaling": "倍率模式 (基于伤害量)"
    },
    default: "strict", // 默认遵从规则书
    requiresReload: false
  });

  // 2. 倍率阈值 (仅在倍率模式下生效)
  game.settings.register("xjzl-system", "creatureDamageScaling", {
    name: "野兽伤害倍率阈值",
    hint: "仅在倍率模式下生效。计算公式: 体力损失 = 向下取整( 伤害 / Max(防护, 阈值) )。\n例如设为10: 伤害35打防护0的野兽 -> 35/10=3体力; 打防护20的野兽 -> 35/20=1体力。",
    scope: "world",
    config: true,
    type: Number,
    default: 10, // 默认每 10 点溢出伤害扣 1 体力
    requiresReload: false
  });

  // 是否打开动作计数器
  game.settings.register("xjzl-system", "enableActionTracker", {
    name: "开启战斗动作计数器",
    hint: "在屏幕上显示当前选中角色的动作状态（主/次/反/简），并在出招和回合开始时自动扣除/重置。",
    scope: "world", // 世界级别，GM统一开关
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true
  });

  // 是否打开音阶追踪器
  game.settings.register("xjzl-system", "enableToneTracker", {
    name: "开启五声音阶追踪器",
    hint: "在屏幕左上角显示五声音阶面板，支持手动快捷记录、轮换与推入。",
    scope: "world", // 世界级别，GM统一开关
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true
  });

  // 是否解除目盲视野遮挡
  game.settings.register("xjzl-system", "disableBlindVision", {
    name: "解除目盲视野遮挡",
    hint: "默认开启。开启后，赋予角色“目盲”状态时，不会触发 Foundry VTT 底层默认的 Token 视野完全变黑机制。关闭则保留系统原生行为。",
    scope: "world",      // 世界级设置，保持全场统一
    config: true,        // 显示在设置菜单中
    type: Boolean,
    default: true,       // 默认阻止 FVTT 的自带效果
    requiresReload: true // 因为涉及核心 CONFIG 变量的修改，需要刷新页面生效
  });

  // 是否启用战斗统计
  game.settings.register("xjzl-system", "enableCombatStats", {
    name: "开启战斗统计系统",
    hint: "开启后，系统将在战斗中精确记录伤害、治疗、承受伤害、闪避、看破以及资源消耗情况。",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true
  });

  // 隐形的持久化数据库，不在设置面板显示，专门用于存储战斗统计数据
  game.settings.register("xjzl-system", "combatStatsStorage", {
    name: "战斗统计缓存",
    hint: "开启后，将会在GM刷新之后也保存之前的战斗记录，但需要注意仅仅会在战斗开始与结束的瞬间保存。",
    scope: "world",     // 仅GM有权限写入世界级设置
    config: false,      // false: 不在系统的设置弹窗中显示给玩家看
    type: Object,       // 允许保存对象类型
    default: { active: null, history: [] }
  });
});

Hooks.once("setup", () => {
  // 读取系统设置，判断是否需要移除默认的盲目视野关联
  const disableBlind = game.settings.get("xjzl-system", "disableBlindVision");

  if (disableBlind) {
    if (CONFIG.specialStatusEffects.BLIND === "blind") {
      CONFIG.specialStatusEffects.BLIND = null;
    }
  }
});

// 在 Hooks.once("init") 之后的合适位置，添加这个钩子
Hooks.once("socketlib.ready", () => {
  setupSocket();
});

/** 战局 Item 使用统一内部图标，Sheet 不提供图片编辑入口。 */
Hooks.on("preCreateItem", (item) => {
  if (item.type === "encounter") item.updateSource({ img: "icons/svg/combat.svg" });
});

/* -------------------------------------------- */
/*  Ready Hook (就绪钩子)                        */
/* -------------------------------------------- */

Hooks.once("ready", async function () {
  // 等待系统完全加载后的操作，比如处理设置、欢迎弹窗等
  await migrateLegacyHostileChatHideSetting();
  // 监听聊天消息渲染，绑定按钮事件
  Hooks.on("renderChatMessageHTML", ChatCardManager.onRenderChatMessage);
  Hooks.on("createChatMessage", message => Hooks.callAll("xjzl.chatActionUpdated", message.id));
  Hooks.on("updateChatMessage", (message, changed) => {
    ChatCardManager.onUpdateChatMessage(message, changed);
    Hooks.callAll("xjzl.chatActionUpdated", message.id);
  });
  Hooks.on("deleteChatMessage", message => Hooks.callAll("xjzl.chatActionUpdated", message.id));

  // 已保存的 core.ActiveEffectConfig 注销后不可解析，且会使注册时的 makeDefault 被忽略。
  // 仅修正失效表单引用，保留有效选择；先修正内存默认标记，持久化失败不阻断初始化。
  {
    const ours = "xjzl-system.XJZLActiveEffectConfig";
    const saved = game.settings.get("core", "sheetClasses");
    const ae = saved?.ActiveEffect;
    if (foundry.utils.isPlainObject(ae)) {
      const correctedTypes = [];
      for (const [type, id] of Object.entries(ae)) {
        const registered = CONFIG.ActiveEffect.sheetClasses?.[type];
        if (id === "core.ActiveEffectConfig" || (registered && !registered[id])) {
          ae[type] = ours;
          correctedTypes.push(type);
        }
      }
      if (correctedTypes.length > 0) {
        for (const type of correctedTypes) {
          const group = CONFIG.ActiveEffect.sheetClasses?.[type];
          if (group?.[ours]) Object.values(group).forEach(s => s.default = s.id === ours);
        }
        if (game.user.isGM) {
          try {
            await game.settings.set("core", "sheetClasses", saved);
          } catch (err) {
            console.error("XJZL | AE 默认表设置持久化失败，本次会话内存已修正，下次会话将重试：", err);
          }
        }
        console.log(`XJZL | 已修正旧世界遗留的 AE 默认表设置（${correctedTypes.join(", ")}）。`);
      }
    }
  }

  //目标选择管理器，修改为按下ALT后左键点击选择目标
  TargetManager.init();

  //战斗追踪器先攻拖拽重排：GM 拖拽条目直接调整先攻顺序（整数取值，挤开级联）
  CombatReorderManager.init();

  // ready 后 game.user 已就绪，再初始化公开 API 容器。
  // 1. 初始化全局 API 容器
  // 注意：防止重复定义，先判断是否存在
  if (!game.xjzl) game.xjzl = {};

  // --- 实例化合集浏览器 ---
  const compendiumBrowser = new XJZLCompendiumBrowser();
  // 自动开始构建索引
  compendiumBrowser.loadData();

  // 2. 挂载通用 API (所有玩家可用)
  game.xjzl = {
    api: {
      // 将来可能有其他 API，所以这里放 effects 子命名空间
      effects: ActiveEffectManager, //这样就可以调用 game.xjzl.api.effects.addEffect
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

  // 3. 挂载 GM 专用 API (生成器)
  // 此时 game.user 已经不是 null 了，可以安全检查权限
  if (game.user.isGM) {
    game.xjzl.seed = SeedingManager;
  }

  // 4·加载动作计数器
  if (game.settings.get("xjzl-system", "enableActionTracker")) {
    ActionTracker.init();
  }

  // 5·加载音阶计数器
  if (game.settings.get("xjzl-system", "enableToneTracker")) {
    ToneTracker.init();
  }

  // 6·加载战斗统计工具
  if (game.settings.get("xjzl-system", "enableCombatStats")) {
    CombatStatsManager.init();
    CombatMeterUI.init();
    await CombatStatsManager.ready();
  }


  // 7·背景赠品自动化 — 监听物品创建/删除
  Hooks.on("createItem", async (item, options, userId) => {
    if (userId !== game.user.id) return;
    if (item.type !== "background") return;
    const actor = item.parent;
    if (!actor || actor.type === "container") return;
    if (item.getFlag("xjzl-system", "_wizardCreated")) return;

    const assetsText = item.system.assets;
    if (!assetsText) return;

    const parsed = parseBackgroundAssets(assetsText);
    if (parsed.items.length === 0 && parsed.silver === 0) return;

    const resolved = await resolveBackgroundItems(parsed.items);
    for (const r of resolved) {
      if (!r.found) console.warn(`XJZL | 背景 "${item.name}" 赠品 "${r.name}" 在合集包中未找到`);
    }

    await grantAndTrack(actor, resolved.filter(r => r.found), parsed.silver, item.id);
  });

  Hooks.on("deleteItem", async (item, options, userId) => {
    if (userId !== game.user.id) return;
    if (item.type !== "background") return;
    const actor = item.parent;
    if (!actor || actor.type === "container") return;

    const assetsText = item.system?.assets || "";
    const silver = parseBackgroundAssets(assetsText).silver;
    const grantToken = item.getFlag("xjzl-system", "grantToken");
    await revokeBackgroundGrants(actor, item.id, silver, grantToken);
  });

  // 8·门派赠品自动化 — 监听角色门派变更
  Hooks.on("updateActor", async (actor, changes, options, userId) => {
    if (userId !== game.user.id) return;
    if (actor.type === "container") {
      if (options?.xjzlContainerAppearanceSync) return;
      const hasChange = path => Object.hasOwn(changes, path)
        || foundry.utils.getProperty(changes, path) !== undefined;
      const statusChanged = hasChange("system.status");
      const appearanceChanged = hasChange("system.appearance")
        || hasChange("system.appearance.activeImg")
        || hasChange("system.appearance.depletedImg");
      const modeChanged = hasChange("system.mode");
      const actorImageChanged = hasChange("img");
      if (statusChanged || appearanceChanged || modeChanged || actorImageChanged) {
        try {
          await actor.syncContainerAppearance({
            includeLinkedTokens: statusChanged
              || appearanceChanged
              || (actorImageChanged && actor.system.mode !== "loot")
          });
        } catch (err) {
          console.error("XJZL | 同步物资节点状态外观失败:", { actorUuid: actor.uuid, err });
        }
      }
      return;
    }
    if (actor.type === "creature") return;

    const newSect = foundry.utils.getProperty(changes, "system.info.sect");
    if (newSect === undefined) return;  // 门派未变更
    // 向导流程中由向导手动处理，跳过自动发放
    if (actor.getFlag("xjzl-system", "_wizardActive")) return;

    // 先清理旧门派的赠品
    await revokeAllSectGrants(actor);
    // 发放新门派赠品（none 或空字符串跳过）
    if (newSect && newSect !== "none") {
      await grantSectAssets(actor, newSect);
    }
  });

  console.log("XJZL | 门派赠品自动化已就绪");
  console.log("XJZL | 背景赠品自动化已就绪");

  await runAEMigrationsIfNeeded();

  console.log("侠界之旅系统 - 准备就绪");
});

//  在 getSceneControlButtons 阶段注入按钮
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

/**
 * 渲染物品目录侧边栏钩子
 * 用于注入 "江湖万卷阁" 按钮
 */
Hooks.on("renderItemDirectory", (app, html, data) => {
  // 兼容原生 DOM 和 jQuery 包装形态，供下方 DOM 查询使用。
  const element = html instanceof HTMLElement ? html : html[0];

  // 2. 查找插入点 (.header-actions)
  const headerActions = element.querySelector(".header-actions");
  if (!headerActions) return;

  // 3. 创建按钮 (使用原生 DOM API)
  const button = document.createElement("button");
  button.type = "button"; // 防止意外提交表单
  button.className = "xjzl-browser-btn";
  // 使用内联样式，避免为单个入口按钮扩展全局样式表
  button.style.cssText = "min-width: 96%; margin: 0 2% 5px 2%; display: flex; align-items: center; justify-content: center; gap: 5px;";
  button.innerHTML = `<i class="fas fa-book-open"></i> ${game.i18n.localize("XJZL.UI.Toolbar.Compendium")}`;

  // 4. 绑定点击事件
  button.addEventListener("click", (ev) => {
    ev.preventDefault();
    // 调用 ready 阶段挂载的单例
    if (game.xjzl?.compendiumBrowser) {
      game.xjzl.compendiumBrowser.render(true);
    } else {
      ui.notifications.warn(game.i18n.localize("XJZL.UI.Toolbar.CompendiumNotReady"));
    }
  });

  // 5. 插入到界面中 (headerActions 之后)
  headerActions.after(button);
});

/**
 * 渲染合集包目录侧边栏钩子
 * 用于注入 "江湖万卷阁" 按钮
 */
Hooks.on("renderCompendiumDirectory", (app, html, data) => {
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
});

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

/**
 * 统一的战斗状态流转监听(将战斗开始、回合开始、回合结束统一监听，避免竞争执行产生的错误)
 */
Hooks.on("updateCombat", async (combat, updateData, options, userId) => {
  // 战局副本、轮次或回合位置变化都会影响 HUD 的实时状态，所有客户端先行刷新显示。
  const shouldRefreshEncounter = ("round" in updateData)
    || ("turn" in updateData)
    || ("flags.xjzl-system.encounter" in updateData)
    || foundry.utils.hasProperty(updateData, "flags.xjzl-system.encounter");
  if (shouldRefreshEncounter) {
    Hooks.callAll("xjzl.encounterUpdated", combat);
  }

  // 1. 仅限主 GM 执行，防止多 GM 重复触发
  if (!game.users.activeGM?.isSelf) return;

  const isCombatStart = updateData.hasOwnProperty("round") && updateData.round === 1 && combat.previous.round === 0;
  const isTurnChange = ("turn" in updateData) || ("round" in updateData);
  const transition = {
    previousCombatantId: combat.previous.combatantId,
    currentCombatantId: combat.current.combatantId,
    previousRound: Number(combat.previous.round) || 0,
    currentRound: Number(combat.round) || 0,
    // 无有效回合位置时按约定保留 null（不使用 undefined）。
    previousTurn: combat.previous.turn ?? null,
    currentTurn: combat.turn ?? null
  };

  // 如果既不是战斗开始，也不是轮次流转，直接返回
  if (!isCombatStart && !isTurnChange) return;

  // 在等待战局选择弹窗与队列之前同步重置进战去重状态，
  // 确保等待期间 createCombatant 触发的中途入场与开战批次共用同一次重置，不会重复清零。
  if (isCombatStart || transition.currentRound <= 0) {
    clearCombatStartResetState(combat, { clearPersisted: true });
    if (transition.currentRound <= 0) return;
  }
  const eventEpoch = getCombatResetEpoch(combat);
  // 等待战局选择时加入的单位由 createCombatant 单独处理，避免重复执行进战脚本。
  const starters = isCombatStart ? [...combat.combatants.values()] : [];

  // Combat 更新 Hook 可能在快速切换回合时重入；按 Combat 串行化可保证六阶段顺序。
  await EncounterManager.queueCombatUpdate(combat, updateData, async () => {
    const isEventStale = () => !isCombatEventLive(combat) || getCombatResetEpoch(combat) !== eventEpoch;
    if (isEventStale()) return;

    if (isCombatStart && !EncounterManager.getState(combat)) {
      await EncounterManager.chooseEncounter(combat);
      // 等待战局选择期间若已回退或重新开战，丢弃本次过期开战流程。
      if (isEventStale()) return;
    }

    // 第 1 轮先完成系统进战，再结算战局 combatStart。
    if (isCombatStart) {
      console.log("XJZL | 战斗正式开始！正在触发所有参战者脚本...");
      // round/turn 已在 transition（进队列与任何 await 之前）捕获；
      // 进战保持各 Combatant 并行的原语义，活动 GM 本地等待全部脚本完成。
      await runCombatLifecycleScripts({
        combat,
        combatants: starters.filter(c => combat.combatants.get(c.id) === c),
        trigger: "combatStart",
        round: transition.currentRound,
        turn: transition.currentTurn,
        parallel: true,
        expectedEpoch: eventEpoch
      });
      if (isEventStale()) return;
      await EncounterManager.runFieldTrigger(combat, "combatStart", { round: 1, turn: transition.currentTurn });
      if (isEventStale()) return;
    }

    if (isTurnChange) {
      const prevId = transition.previousCombatantId;
      const currId = transition.currentCombatantId;
      const previousRound = transition.previousRound;
      const currentRound = transition.currentRound;
      const isNewRound = currentRound > previousRound;

      // 1-2. 上一个角色的系统与战局回合结束。
      if (prevId && !isCombatStart) {
        const prevCombatant = combat.combatants.get(prevId);
        if (prevCombatant?.actor) {
          // turnEnd 使用上一回合的事件轮次与位置快照。
          await runCombatLifecycleScripts({
            combat,
            combatants: prevCombatant,
            trigger: "turnEnd",
            round: transition.previousRound,
            turn: transition.previousTurn,
            expectedEpoch: eventEpoch
          });
          if (isEventStale()) return;
        }
        await EncounterManager.runFieldTrigger(combat, "combatantTurnEnd", { combatant: prevCombatant, round: previousRound, turn: transition.previousTurn });
        if (isEventStale()) return;
      }

      // 3. 只有自然进入下一轮时才结算上一轮结束。
      if (isNewRound && previousRound > 0) {
        await EncounterManager.runFieldTrigger(combat, "roundEnd", { round: previousRound, turn: transition.previousTurn });
        if (isEventStale()) return;
      }

      // 4. 新轮开始先刷新支援额度，再按 Item 顺序混合结算三类轮初效果。
      if (isCombatStart || isNewRound) {
        await EncounterManager.resetRoundSupport(combat);
        if (isEventStale()) return;
        await EncounterManager.runRoundStartTriggers(combat, { round: currentRound, turn: transition.currentTurn });
        if (isEventStale()) return;
      }

      // 5-6. 当前角色的系统与战局回合开始。
      if (currId) {
        // 等待核心计数和过期删除，再运行本回合脚本，避免新效果误计入这次开始事件。
        await combat.effectTurnEvents;
        if (isEventStale()) return;
        const currCombatant = combat.combatants.get(currId);
        if (currCombatant?.actor) {
          await runCombatLifecycleScripts({
            combat,
            combatants: currCombatant,
            trigger: "turnStart",
            round: transition.currentRound,
            turn: transition.currentTurn,
            expectedEpoch: eventEpoch
          });
          if (isEventStale()) return;
        }
        await EncounterManager.runFieldTrigger(combat, "combatantTurnStart", { combatant: currCombatant, round: currentRound, turn: transition.currentTurn });
      }
    }
  });
});

/**
 * 监听新成员加入 (处理中途拖入 Token)
 * 作用对象：新加入的那一个 Combatant，用来补充上面的钩子无法触发在中途加入战斗的token的战斗开始触发脚本的问题
 */
Hooks.on("createCombatant", async (combatant, options, userId) => {
  if (!game.users.activeGM?.isSelf) return; // 仅主 GM 执行

  const combat = combatant.combat;

  // 只有当战斗“已经开始”后加入的人，才立即执行脚本
  // 如果战斗还在 Round 0，则不执行，等着上面那个 updateCombat 一起处理
  if (combat.round > 0) {
    // 事件数值在钩子入口（首次 await 之前）捕获，处理期间保持不变。
    console.log(`XJZL | 检测到中途加入战斗: ${combatant.name}`);
    await runCombatLifecycleScripts({
      combat,
      combatants: [combatant],
      trigger: "combatStart",
      round: Number(combat.round) || 0,
      turn: combat.turn
    });
  }
});

/**
 * 将画布上的 ActiveEffect 拖放路由到特效门面。
 * 必须同步返回 false 阻止核心直建；异步任务负责解析来源、查找 Token 并施加。
 * @param {Canvas} canvas 目标画布
 * @param {object} data 拖放数据，包含画布坐标
 * @param {DragEvent} event 拖放事件
 * @returns {boolean|undefined} ActiveEffect 拖放返回 false；其他类型交给核心处理
 */
Hooks.on("dropCanvasData", (canvas, data, event) => {
  if (data?.type !== "ActiveEffect") return;
  // 钩子无法等待异步施加；失败时须反馈，因为核心落点已被阻止。
  (async () => {
    try {
      const effect = await foundry.documents.ActiveEffect.fromDropData(data);
      if (!effect) return;
      // 落点判定与核心 TokensLayer._onDropActiveEffect 相同：取命中 Token 中索引最靠前者
      const collisionTest = ({ t: token }) => token.visible && token.renderable && token.interactive
        && token.hitArea?.contains(data.x - token.x, data.y - token.y);
      const target = Array.from(canvas.tokens.quadtree.getObjects(new PIXI.Rectangle(data.x, data.y, 0, 0), { collisionTest }))
        .sort((a, b) => a._lastSortedIndex - b._lastSortedIndex).at(0);
      if (target?.actor) await ActiveEffectManager.applyDraggedEffect(target.actor, effect);
    } catch (err) {
      console.error("XJZL | 画布拖放施加特效失败:", err);
      ui.notifications.error(game.i18n.localize("XJZL.Effect.DropFailed"));
    }
  })();
  return false;
});

/**
 * 在战斗追踪器中同步紧凑入口：先移除上次插入的控件，再按当前状态判断是否重建。
 * 每次渲染幂等清理，保证删除战斗、解绑或删除源战局后旧按钮不会残留。
 */
function renderEncounterTrackerControls(app, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;
  const combat = app.viewed ?? game.combat;
  root.querySelectorAll(".xjzl-encounter-tracker-controls").forEach(node => node.remove());
  if (!combat) return;
  const state = EncounterManager.getState(combat);
  const controls = document.createElement("div");
  controls.className = "xjzl-encounter-tracker-controls";
  controls.dataset.combatId = combat.id;
  // 战斗关联的是源 Item 的独立快照副本，因此已关联入口只以 flag 状态为准，不依赖源 Item 是否仍存在。
  if (state?.status === "linked") {
    const battle = document.createElement("button");
    battle.type = "button";
    battle.className = "encounter-linked";
    battle.innerHTML = `<i class="fas fa-shield-halved"></i> ${game.i18n.localize("XJZL.Encounter.BattleSituation")}`;
    battle.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      EncounterRuntimeApp.open(combat);
    });
    controls.append(battle);
  } else if (game.user.isGM && (combat.round ?? 0) <= 0 && game.items.some(item => item.type === "encounter")) {
    const link = document.createElement("button");
    link.type = "button";
    link.innerHTML = `<i class="fas fa-link"></i> ${game.i18n.localize("XJZL.Encounter.LinkEncounter")}`;
    link.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      await EncounterManager.chooseEncounter(combat);
      app.render({ force: true });
    });
    controls.append(link);
  }
  if (!controls.childElementCount) return;
  const anchor = root.querySelector(".combat-tracker-header, header");
  if (anchor) anchor.insertAdjacentElement("afterend", controls);
  else root.prepend(controls);
}

// 战斗追踪器按钮通过 V14 的 renderCombatTracker 钩子注入。
Hooks.on("renderCombatTracker", renderEncounterTrackerControls);
// 删除战局 Item 时只清理“未关联”的失效按钮；已关联战斗持有独立快照副本，不受源 Item 删除影响。
// 保留 linked 按钮是为了让已关联战斗的战局副本继续可访问、可运行。
Hooks.on("deleteItem", item => {
  if (item.type !== "encounter" || item.parent) return;
  const hasRemainingEncounter = game.items.some(entry => entry.type === "encounter" && entry.id !== item.id);
  if (hasRemainingEncounter) return;
  for (const controls of document.querySelectorAll(".xjzl-encounter-tracker-controls")) {
    if (!controls.querySelector(".encounter-linked")) controls.remove();
  }
});
// 删除角色所属物品时清理绑定到该物品实例（及其子 AE 实例）的计数器；禁用或卸下不清理。
Hooks.on("deleteItem", async (item, options, userId) => {
  const actor = item?.parent;
  if (!actor || actor.documentName !== "Actor" || actor.type === "container") return;
  const activeGM = game.users?.activeGM ?? null;
  if (activeGM ? !activeGM.isSelf : (userId !== game.user.id || !actor.isOwner)) return;
  try {
    await CounterManager.removeByScope(actor, "item", item.id);
    const effectKeys = [];
    for (const effect of item.effects ?? []) {
      if (effect?.uuid || effect?.id) effectKeys.push(getEffectScopeKey(effect));
    }
    if (effectKeys.length > 0) {
      await CounterManager.removeByScope(actor, "effect", effectKeys);
    }
  } catch (err) {
    console.error(`XJZL | 清理物品关联计数器失败 [${actor.name}] (${item.name}):`, err);
  }
});
// 删除角色或角色物品上的 AE 实例时清理绑定到该 AE 实例的计数器；禁用不清理。
Hooks.on("deleteActiveEffect", async (effect, options, userId) => {
  const parent = effect?.parent;
  const actor = parent?.documentName === "Actor"
    ? parent
    : (parent?.documentName === "Item" ? parent.parent : null);
  if (!actor || actor.documentName !== "Actor" || actor.type === "container") return;
  const activeGM = game.users?.activeGM ?? null;
  if (activeGM ? !activeGM.isSelf : (userId !== game.user.id || !actor.isOwner)) return;
  try {
    await CounterManager.removeByScope(actor, "effect", getEffectScopeKey(effect));
  } catch (err) {
    console.error(`XJZL | 清理效果关联计数器失败 [${actor.name}] (${effect.name}):`, err);
  }
});
/** 按本次施加标识清理飞鸿踏雪，避免旧标记移除同 ID 刷新后的新效果。 */
async function cleanupFeihongTaxueForActor(actor) {
  if (!actor?.isOwner) return;
  for (const marker of actor.effects.filter(effect =>
    effect.getFlag("xjzl-system", "slug")?.startsWith("feihongtaxue_cleanup_"))) {
    try {
      const targetUuid = marker.getFlag("xjzl-system", "targetActorUuid");
      const targetEffectId = marker.getFlag("xjzl-system", "targetEffectId");
      const targetApplicationId = marker.getFlag("xjzl-system", "targetApplicationId");
      const target = targetUuid ? await fromUuid(targetUuid) : null;
      const targetEffect = target?.effects?.get(targetEffectId);
      if (targetEffect?.getFlag("xjzl-system", "slug") === "feihongtaxue"
          && targetApplicationId
          && targetEffect.getFlag("xjzl-system", "feihongtaxueApplicationId") === targetApplicationId) {
        await game.xjzl.api.effects.removeEffect(target, targetEffect.id, 999);
      }
      if (actor.effects.has(marker.id)) await marker.delete();
    } catch (error) {
      // 个别标记清理失败不能中断其余参战者的怒气与计数器重置。
      console.error("XJZL | 飞鸿踏雪离场清理失败", marker.uuid, error);
    }
  }
}

Hooks.on("updateCombatant", combatant => {
  if (combatant.combat) Hooks.callAll("xjzl.encounterUpdated", combatant.combat);
});
Hooks.on("deleteCombatant", async (combatant, options, userId) => {
  if (combatant.combat) Hooks.callAll("xjzl.encounterUpdated", combatant.combat);
  const activeGM = game.users?.activeGM ?? null;
  if (activeGM ? !activeGM.isSelf : (userId !== game.user.id || !combatant.actor?.isOwner)) return;
  await cleanupFeihongTaxueForActor(combatant.actor);
});

// 战斗流转三时机的执行端已收敛为活动 GM 本地等待（module/utils/combat-lifecycle.mjs）；
// 原按 owner 整批路由的 triggerCombatStartScripts 与 _routeActorTurnScript 已删除，
// socket 中同名的两个旧注册入口仅作为外部调用边界保留，系统流程不再调用。

// 应该没有必要浪费性能去实现这种功能
// 监听世界时间变化 (Seconds 变化)来清理过期AE
// 比如 GM 手动调整时间，或使用了 Calendar 模组
// Hooks.on("updateWorldTime", async (worldTime, dt) => {
//   if (!game.user.isGM) return;

//   // 性能优化：只检查当前场景中的 Actor
//   // 遍历画布上的所有 Token
//   const tokens = canvas.tokens.placeables;
//   for (const token of tokens) {
//     if (token.actor) {
//       await ActiveEffectManager.cleanExpiredEffects(token.actor);
//     }
//   }
// });

/**
 * 统一处理 Token 更新：名称/阵营变化刷新战局目标。
 */
Hooks.on("updateToken", (tokenDoc, change, options, userId) => {
  if (("name" in change) || ("disposition" in change)) {
    for (const combat of game.combats) {
      if (combat.scene?.id === tokenDoc.parent?.id && combat.combatants.some(combatant => combatant.tokenId === tokenDoc.id)) {
        Hooks.callAll("xjzl.encounterUpdated", combat);
      }
    }
  }

});

/**
 * 战斗删除后的统一收尾：先清理客户端战局 HUD/队列，再由删除发起者重置参战角色怒气。
 */
Hooks.on("deleteCombat", async (combat, options, userId) => {
  EncounterRuntimeApp.closeForCombat(combat);
  EncounterManager.cleanupCombat(combat);
  // 主动移除该战斗的追踪器入口，避免依赖 tracker 重渲染导致按钮残留。
  document.querySelectorAll(`.xjzl-encounter-tracker-controls[data-combat-id="${combat.id}"]`).forEach(node => node.remove());

  // 仅已开打战斗（round > 0）同步入队 combatEnd 重置；不阻塞下方原有怒气清理。
  const combatEndResetPromise = runCombatEndCounterResets(combat, userId);

  const activeGM = game.users?.activeGM ?? null;
  if (activeGM ? activeGM.isSelf : game.user.id === userId) {
    for (const combatant of combat.combatants) await cleanupFeihongTaxueForActor(combatant.actor);
  }

  // 这里确保只让“触发删除操作的用户（通常是GM）”来执行数据库写操作，防止并发冲突。
  if (game.user.id === userId) {
    let hasUpdated = false;

    // 遍历战斗追踪器中的所有参战者
    for (const combatant of combat.combatants) {
      // combatant.actor 是一个智能指针，可以处理关联和非关联的问题
      const actor = combatant.actor;

      // 安全检查：角色存在，且有资源结构，且怒气大于 0
      if (actor && actor.system.resources?.rage?.value > 0) {

        // 执行更新
        await actor.changeResources({
          "system.resources.rage.value": 0
        }, {
          cause: "combatEnd",
          sourceActor: actor
        });
        hasUpdated = true;
      }
    }

    // 给予 GM 视觉反馈
    if (hasUpdated) {
      ui.notifications.info(game.i18n.localize("XJZL.UI.Combat.RageClearedOnCombatEnd"));
    }
  }

  if (combatEndResetPromise) await combatEndResetPromise;
});

/**
 * 监听宏栏放置事件 (Hotbar Drop Hook)
 */
/**
 * 1. 同步钩子：负责拦截
 * 只要是 Item，立即拦截 Foundry 的默认宏生成流程，转交给下方异步处理函数。
 */
Hooks.on("hotbarDrop", (bar, data, slot) => {

  // 只拦截 Item 类型，且必须包含 UUID
  if (data.type === "Item" && data.uuid) {
    // 不加 await，直接触发异步逻辑
    handleSystemMacro(data, slot);

    // 立刻返回 false，阻止 Foundry 生成默认宏
    return false;
  }

  // 其他类型（如 Actor, Journal）放行
  return true;
});

/**
 * 2. 异步处理函数：负责脏活累活
 */
async function handleSystemMacro(data, slot) {
  try {
    const uuid = data.uuid;
    // 从 data.data 中获取信息，避免查询数据库
    // 注意：item.toObject() 产生的数据结构中，type 在顶层
    const itemData = data.data || {};

    let name = data.name || itemData.name || "未命名";
    let img = itemData.img || "icons/svg/item-bag.svg";
    let command = "";

    // === 逻辑分流 ===

    // A. 招式 (Move)
    if (data.moveId) {
      command = `
// 招式宏: ${name}
const item = await fromUuid("${uuid}");
if (!item) return ui.notifications.warn(game.i18n.localize("XJZL.UI.Macro.ItemMissing"));
if (typeof item.roll === "function") {
    await item.roll("${data.moveId}");
} else {
    ui.notifications.error(game.i18n.localize("XJZL.UI.Macro.MoveUnavailable"));
}
`;
    }
    // B. 消耗品 (Consumable)
    // 检查 itemData.type (对应 item.type)
    else if (itemData.type === "consumable") {
      command = `
// 物品宏: ${name}
const item = await fromUuid("${uuid}");
if (!item) return ui.notifications.warn(game.i18n.localize("XJZL.UI.Macro.ItemMissing"));
if (typeof item.use === "function") {
    await item.use();
} else {
    ui.notifications.error(game.i18n.localize("XJZL.UI.Macro.MoveUnavailable"));
}
`;
    }
    // C. 其他物品 (发送详情)
    else {
      command = `
// 物品展示宏: ${name}
const item = await fromUuid("${uuid}");
if (item) item.postToChat();
`;
    }

    // === 创建宏 ===

    // 查重：找一个名字、指令都一样，且属于当前玩家的宏
    let macro = game.macros.find(m =>
      m.name === name &&
      m.command === command &&
      m.isOwner
    );

    if (!macro) {
      macro = await Macro.create({
        name: name,
        type: "script",
        img: img,
        command: command,
        flags: { "xjzl.macro": true }
      });
    }

    // 分配
    await game.user.assignHotbarMacro(macro, slot);
    console.log("XJZL | 宏创建成功:", name);

  } catch (err) {
    console.error("XJZL | 宏创建失败:", err);
    ui.notifications.error(game.i18n.localize("XJZL.UI.Macro.CreateFailed"));
  }
}

/**
 * 在物品创建前进行预处理
 * 用于解决从角色身上拖拽已装备物品到物品栏时，状态依然是"已装备"的问题
 */
Hooks.on("preCreateItem", (item, data, options, userId) => {
  // 1. 只有“世界物品”（没有 Parent Actor）才需要清洗
  // 如果 item.parent 存在，说明是往角色身上添加物品，这时候通常需要保留数据（比如复制/导入）
  if (item.parent) return;

  // 准备一个更新对象，用于批量清洗
  const updates = {};

  // 2. 通用清洗：装备状态
  // 任何放在物品栏的东西都不应该是“已装备”的
  if (item.system.equipped) {
    updates["system.equipped"] = false;
  }

  // 3. 类型 A：内功 (Neigong) 清洗
  if (item.type === "neigong") {
    // 如果有投入修为，重置为 0
    if (item.system.xpInvested > 0) {
      updates["system.xpInvested"] = 0;
      updates["system.sourceBreakdown"] = { general: 0, specific: 0 };
    }
    // 如果正在运行，强制停止
    if (item.system.active) {
      updates["system.active"] = false;
    }
  }

  // 4. 类型 B：武学 (Wuxue) 清洗
  else if (item.type === "wuxue") {
    // 武学比较特殊，因为数据藏在 system.moves 数组里
    // 我们需要遍历每一个招式，把它们的修为清零

    // 获取原始 moves 数组的副本
    const rawMoves = item.system.toObject().moves || [];

    // 标记是否有数据被修改
    let hasChanges = false;

    const cleanMoves = rawMoves.map(move => {
      // 检查该招式是否有脏数据
      if (move.xpInvested > 0) {
        hasChanges = true;
        // 返回清洗后的新对象 (保留其他字段，仅重置修为)
        return foundry.utils.mergeObject(move, {
          xpInvested: 0,
          sourceBreakdown: { general: 0, specific: 0 }
        });
      }
      return move;
    });

    // 只有当確實发生了清洗时，才写入 updates，节省性能
    if (hasChanges) {
      updates["system.moves"] = cleanMoves;
    }
  }

  // 5. 类型 C：技艺书 (Art Book) 清洗 (如果有的话)
  else if (item.type === "art_book") {
    // 修为记录在各章内部，遍历清零（对齐武学 moves 的清洗方式）
    const rawChapters = item.system.toObject().chapters || [];
    let hasChapterChanges = false;
    const cleanChapters = rawChapters.map(chapter => {
      if ((chapter.xpInvested || 0) > 0) {
        hasChapterChanges = true;
        // 返回清洗后的新对象 (保留其他字段，仅重置修为)
        return foundry.utils.mergeObject(chapter, {
          xpInvested: 0,
          sourceBreakdown: { general: 0, specific: 0 }
        });
      }
      return chapter;
    });
    if (hasChapterChanges) {
      updates["system.chapters"] = cleanChapters;
    }
    // 书级字段现为各章聚合的派生值，一并清零避免残留旧结构数据
    if (item.system.xpInvested > 0) {
      updates["system.xpInvested"] = 0;
      updates["system.sourceBreakdown"] = { general: 0, specific: 0 };
    }
  }

  // 6. 执行更新
  // updateSource 会直接修改即将写入数据库的内存对象，不会触发额外的 update 钩子，非常高效
  if (!foundry.utils.isEmpty(updates)) {
    item.updateSource(updates);
    // console.log(`XJZL | 已清洗物品数据: ${item.name}`, updates);
  }
});

/* -------------------------------------------- */
/*  辅助函数                                    */
/* -------------------------------------------- */
/**
 * 注册 Handlebars 辅助函数
 */
function registerHandlebarsHelpers() {
  Handlebars.registerHelper("or", function (...args) {
    args.pop();
    return args.some(Boolean);
  });
  Handlebars.registerHelper("gt", (a, b) => a > b);
  Handlebars.registerHelper("capitalize", function (value) {
    if (typeof value !== "string") return "";
    return value.charAt(0).toUpperCase() + value.slice(1);
  });

  Handlebars.registerHelper("eq", function (a, b) {
    return a === b;
  });

  Handlebars.registerHelper("concat", function (...args) {
    args.pop();
    return args.join("");
  });

  // 用于 checkbox 的选中状态
  Handlebars.registerHelper("checked", function (value) {
    return value ? "checked" : "";
  });
  //计算百分比
  Handlebars.registerHelper("calculatePercentage", function (value, max) {
    if (!max || max === 0) return 0;
    return Math.min(100, Math.floor((value / max) * 100));
  });

  Handlebars.registerHelper("ne", function (a, b) {
    return a !== b;
  });

  Handlebars.registerHelper("log", function (context) {
    console.log("HBS Context:", context);
  });

  Handlebars.registerHelper("array", (...args) => {
    args.pop(); // 移除最后一个 Handlebars 传入的 options 对象
    return args;
  });

  // 截取字符串: {{substring "string" 0 1}}
  Handlebars.registerHelper('substring', function (string, start, end) {
    if (typeof string !== 'string') return "";
    return string.substring(start, end);
  });

  Handlebars.registerHelper("split", function (string, separator) {
    if (typeof string !== "string") return [];
    return string.split(separator);
  });

  /* math 帮助函数 */
  Handlebars.registerHelper("math", function (lvalue, operator, rvalue, options) {
    lvalue = parseFloat(lvalue);
    rvalue = parseFloat(rvalue);

    return {
      "+": lvalue + rvalue,
      "-": lvalue - rvalue,
      "*": lvalue * rvalue,
      "/": lvalue / rvalue,
      "%": lvalue % rvalue
    }[operator];
  });

  // 支持分组的 Select
  Handlebars.registerHelper("selectOptionsGrouped", (groupedChoices, options) => {
    const selected = String(options.hash.selected ?? "");
    let html = "";

    // 遍历每一个组
    for (const [groupLabel, choices] of Object.entries(groupedChoices)) {
      html += `<optgroup label="${groupLabel}">`;

      // 遍历组内选项
      for (const [key, label] of Object.entries(choices)) {
        const isSelected = String(key) === selected ? " selected" : "";
        html += `<option value="${key}"${isSelected}>${label}</option>`;
      }

      html += `</optgroup>`;
    }

    return new Handlebars.SafeString(html);
  });

  Handlebars.registerHelper('includes', function (array, value) {
    if (!Array.isArray(array)) return false;
    return array.includes(value);
  });
}
/**
 * 预加载模板片段
 * 使用 foundry.applications.handlebars.loadTemplates
 */
async function preloadHandlebarsTemplates() {
  const SYSTEM_ID = "xjzl-system";
  const templatePaths = [
    // 角色卡
    "systems/xjzl-system/templates/actor/character/header.hbs",
    "systems/xjzl-system/templates/actor/character/tabs.hbs",
    "systems/xjzl-system/templates/actor/character/tab-cultivation.hbs",
    "systems/xjzl-system/templates/actor/character/tab-combat.hbs",
    "systems/xjzl-system/templates/actor/character/tab-jingmai.hbs",
    "systems/xjzl-system/templates/actor/character/tab-inventory.hbs",
    "systems/xjzl-system/templates/actor/character/tab-bio.hbs",
    "systems/xjzl-system/templates/actor/character/tab-config.hbs",
    "systems/xjzl-system/templates/actor/character/audit-log.hbs",
    "systems/xjzl-system/templates/actor/character/manage-xp.hbs",
    "systems/xjzl-system/templates/apps/resource-sync-report.hbs",
    // NPC Sheets (未来添加)
    // "systems/xjzl-system/templates/actor/npc/header.hbs",
    "systems/xjzl-system/templates/actor/container/loot-workbench.hbs",

    // 内功
    "systems/xjzl-system/templates/item/neigong/header.hbs",
    "systems/xjzl-system/templates/item/neigong/tabs.hbs",
    "systems/xjzl-system/templates/item/neigong/tab-config.hbs",
    "systems/xjzl-system/templates/item/neigong/tab-effects.hbs",
    //武学
    "systems/xjzl-system/templates/item/wuxue/header.hbs",
    "systems/xjzl-system/templates/item/wuxue/tabs.hbs",
    "systems/xjzl-system/templates/item/wuxue/tab-details.hbs",
    "systems/xjzl-system/templates/item/wuxue/tab-effects.hbs",
    //装备
    "systems/xjzl-system/templates/item/equipment/header.hbs",
    "systems/xjzl-system/templates/item/equipment/tabs.hbs",
    "systems/xjzl-system/templates/item/equipment/tab-details.hbs",
    "systems/xjzl-system/templates/item/equipment/tab-effects.hbs",
    //特效/特性
    "systems/xjzl-system/templates/item/trait/header.hbs",
    "systems/xjzl-system/templates/item/trait/tabs.hbs",
    "systems/xjzl-system/templates/item/trait/tab-details.hbs",
    "systems/xjzl-system/templates/item/trait/tab-effects.hbs",
    //物品
    "systems/xjzl-system/templates/item/general/header.hbs",
    "systems/xjzl-system/templates/item/general/tabs.hbs",
    "systems/xjzl-system/templates/item/general/tab-details.hbs",
    "systems/xjzl-system/templates/item/general/tab-effects.hbs",
    //技艺书
    "systems/xjzl-system/templates/item/art-book/header.hbs",
    "systems/xjzl-system/templates/item/art-book/details.hbs",
    //性格和背景
    "systems/xjzl-system/templates/item/background/header.hbs",
    "systems/xjzl-system/templates/item/background/tabs.hbs",
    "systems/xjzl-system/templates/item/background/tab-details.hbs",
    "systems/xjzl-system/templates/item/background/tab-effects.hbs",
    "systems/xjzl-system/templates/item/personality/header.hbs",
    "systems/xjzl-system/templates/item/personality/details.hbs",
    // 战局 Item 与聊天卡片
    "systems/xjzl-system/templates/item/encounter/header.hbs",
    "systems/xjzl-system/templates/item/encounter/tabs.hbs",
    "systems/xjzl-system/templates/item/encounter/tab-overview.hbs",
    "systems/xjzl-system/templates/item/encounter/tab-fields.hbs",
    "systems/xjzl-system/templates/item/encounter/tab-support.hbs",
    "systems/xjzl-system/templates/chat/encounter-card.hbs",
    //野兽检定特性配置 partial（配置编辑器内复用）
    "systems/xjzl-system/templates/apps/partials/check-damage.hbs",
    "systems/xjzl-system/templates/apps/partials/check-outcome.hbs",
    //聊天卡片
    "systems/xjzl-system/templates/chat/item-card.hbs", //物品使用
    "systems/xjzl-system/templates/chat/move-card.hbs", //招式使用
    "systems/xjzl-system/templates/chat/request-defense.hbs", //虚招对抗
    "systems/xjzl-system/templates/chat/damage-card.hbs", //伤害卡片
    "systems/xjzl-system/templates/chat/heal-card.hbs", //伤害卡片
    "systems/xjzl-system/templates/chat/defend-result.hbs", //看破结果
    "systems/xjzl-system/templates/chat/request-save.hbs", //属性判定
    "systems/xjzl-system/templates/chat/request-contest.hbs", //属性对抗
    "systems/xjzl-system/templates/chat/loot-card.hbs", //随机抽取卡片
    "systems/xjzl-system/templates/chat/arena-card.hbs", //演武擂台战报卡片
    //应用窗口
    "systems/xjzl-system/templates/apps/arena-app.hbs", // 演武擂台主框
    "systems/xjzl-system/templates/apps/arena-lobby.hbs", // 演武擂台大厅
    "systems/xjzl-system/templates/apps/arena-draft.hbs", // 演武擂台筹备点将台
    "systems/xjzl-system/templates/apps/arena-drawing.hbs", // 演武擂台签台
    "systems/xjzl-system/templates/apps/arena-bracket.hbs", // 演武擂台对阵表
    "systems/xjzl-system/templates/apps/damage-tool.hbs", //伤害工具
    "systems/xjzl-system/templates/apps/roll-config.hbs", //roll设置窗口
    "systems/xjzl-system/templates/apps/defend-config.hbs", //看破设置窗口
    "systems/xjzl-system/templates/apps/effect-selection.hbs", //特效选择
    "systems/xjzl-system/templates/apps/attribute-test-config.hbs", //属性检定设置窗口
    "systems/xjzl-system/templates/apps/modifier-picker.hbs", //属性修正选择器
    "systems/xjzl-system/templates/apps/status-id-picker.hbs", //系统状态ID选择器（野兽检定特性等配置场景）
    "systems/xjzl-system/templates/apps/creature-check-editor.hbs", //野兽检定特性配置编辑器
    "systems/xjzl-system/templates/apps/compendiumbrowser/content.hbs", // 合集浏览器
    "systems/xjzl-system/templates/apps/compendiumbrowser/navigation.hbs", // 合集浏览器
    "systems/xjzl-system/templates/apps/compendiumbrowser/sidebar.hbs", // 合集浏览器
    "systems/xjzl-system/templates/apps/compendiumbrowser/card-list.hbs", // 合集浏览器卡片列表（含增量追加）
    "systems/xjzl-system/templates/apps/compendiumbrowser/random-dialog.hbs", // 合集浏览器随机抽取对话框
    "systems/xjzl-system/templates/apps/compendiumbrowser/draw-reveal.hbs", // 合集浏览器抽取演出
    "systems/xjzl-system/templates/apps/compendiumbrowser/draw-invite.hbs", // 合集浏览器玩家待启封宝匣
    "systems/xjzl-system/templates/apps/compendiumbrowser/draw-gm-dock.hbs", // 合集浏览器 GM 派发进度浮条
    "systems/xjzl-system/templates/apps/character-generator.hbs", // 随机人物生成器
    "systems/xjzl-system/templates/apps/character-resource-picker.hbs", // 随机人物生成器资源选择器
    "systems/xjzl-system/templates/apps/character-preview.hbs", //角色预览
    "systems/xjzl-system/templates/apps/tone-tracker.hbs",//音阶计数器
    "systems/xjzl-system/templates/apps/action-tracker.hbs",//动作计数器
    "systems/xjzl-system/templates/apps/combat-meter.hbs",//数据统计
    "systems/xjzl-system/templates/apps/combat-score.hbs",//数据评分
    "systems/xjzl-system/templates/apps/encounter-runtime.hbs", // 战局运行 HUD
    "systems/xjzl-system/templates/apps/counter-manager.hbs", // 角色计数器管理窗口
    "systems/xjzl-system/templates/apps/counter-config-dialog.hbs", // 角色计数器配置/新建弹窗
    "systems/xjzl-system/templates/apps/counter-value-dialog.hbs", // 角色计数器复杂值编辑器
    // 向导界面
    "systems/xjzl-system/templates/apps/character-wizard/sidebar.hbs",
    "systems/xjzl-system/templates/apps/character-wizard/main.hbs",
    "systems/xjzl-system/templates/apps/character-wizard/footer.hbs",
    //暂停按钮的界面
    "systems/xjzl-system/templates/system/pause.hbs",
  ];
  // 使用命名空间访问，避免依赖全局 loadTemplates
  return foundry.applications.handlebars.loadTemplates(templatePaths);
}
