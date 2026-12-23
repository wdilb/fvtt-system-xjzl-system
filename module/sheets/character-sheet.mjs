/**
 * 角色卡片逻辑
 */
import { XJZL } from "../config.mjs";
// 引入工具函数
import { localizeConfig, rollDisabilityTable, promptDisabilityQuery, getModifierChoices } from "../utils/utils.mjs";
// 引入卡片管理器 (用于复用死检的逻辑)
import { ChatCardManager } from "../managers/chat-manager.mjs";
import { XJZLAuditLog } from "../applications/audit-log.mjs";
import { XJZLModifierPicker } from "../applications/modifier-picker.mjs";
import { XJZLManageXPDialog } from "../applications/manage-xp.mjs";
import { prepareEffects, openImmunityDetails, onEffectAction, promptEffectDuration, onDeleteEffect } from "./behaviors/effect-interactions.mjs";
import { ActiveEffectManager } from "../managers/active-effect-manager.mjs";
import { xjzlSocket } from "../socket.mjs";
import { XJZLCharacterPreviewApp } from "../applications/character-preview.mjs";
import { XJZLCharacterWizardApp } from "../applications/character-wizard.mjs";
import { EffectSelectionDialog } from "../applications/effect-selection-dialog.mjs";
import { prepareCounterBadge, openCounterManagerForActor } from "./behaviors/counter-interactions.mjs";

const { ActorSheetV2 } = foundry.applications.sheets;
const { HandlebarsApplicationMixin } = foundry.applications.api;

export class XJZLCharacterSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
    static DEFAULT_OPTIONS = {
        tag: "form",
        classes: ["xjzl-window", "actor", "character", "theme-dark"],
        position: { width: 1100, height: 750 },
        window: { resizable: true },
        // 输入变更自动保存；提交后保持角色卡打开。
        form: {
            submitOnChange: true,
            closeOnSubmit: false
        },
        // 拖拽配置，用于wuxue自定义排序
        dragDrop: [{
            // 排序的拖拽
            dragSelector: ".wuxue-group[draggable='true']",
            dropSelector: ".wuxue-list"
        }, {
            // 针对招式卡片和物品卡片的拖拽监听
            dragSelector: ".move-card, .item-grid-card",
            dropSelector: null
        }],
        actions: {
            // --- 核心切换 ---
            toggleNeigong: XJZLCharacterSheet.prototype._onToggleNeigong,
            toggleSubTab: XJZLCharacterSheet.prototype._onToggleSubTab,
            selectCultivationEntry: XJZLCharacterSheet.prototype._onSelectCultivationEntry,
            clearCultivationSearch: XJZLCharacterSheet.prototype._onClearCultivationSearch,

            // --- 物品基础操作 ---
            editItem: XJZLCharacterSheet.prototype._onEditItem,
            deleteItem: XJZLCharacterSheet.prototype._onDeleteItem,
            createItem: XJZLCharacterSheet.prototype._onCreateItem,

            // --- 物品功能交互 (逻辑在 Item 中) ---
            toggleEquip: XJZLCharacterSheet.prototype._onToggleEquip,
            useConsumable: XJZLCharacterSheet.prototype._onUseConsumable,
            readManual: XJZLCharacterSheet.prototype._onReadManual,
            // 添加搜索监听
            searchInventory: XJZLCharacterSheet.prototype._onSearchInventory,

            // --- 修炼系统 (统一使用辅助方法) ---
            investXP: XJZLCharacterSheet.prototype._onInvestXP,
            refundXP: XJZLCharacterSheet.prototype._onRefundXP,
            investMoveXP: XJZLCharacterSheet.prototype._onInvestMoveXP,
            refundMoveXP: XJZLCharacterSheet.prototype._onRefundMoveXP,
            investArtXP: XJZLCharacterSheet.prototype._onInvestArtXP,
            refundArtXP: XJZLCharacterSheet.prototype._onRefundArtXP,
            investJingmaiXP: XJZLCharacterSheet.prototype._onInvestJingmaiXP,
            refundJingmaiXP: XJZLCharacterSheet.prototype._onRefundJingmaiXP,

            togglePin: XJZLCharacterSheet.prototype._onTogglePin, //标记常用武学
            manageXP: XJZLCharacterSheet.prototype._onManageXP,  //管理修为
            viewHistory: XJZLCharacterSheet.prototype._onViewHistory, //查看修为日志
            // 修炼物品专用删除（带返还逻辑）
            deleteCultivationItem: XJZLCharacterSheet.prototype._onDeleteCultivationItem,

            // --- 其他 ---
            //删除状态
            openImmunityDetails,
            deleteEffect: XJZLCharacterSheet.prototype._onDeleteEffect,
            openStatusPicker: XJZLCharacterSheet.prototype._onOpenStatusPicker,

            //切换经脉显示
            toggleJingmaiAttemptMode: XJZLCharacterSheet.prototype._onToggleJingmaiAttemptMode,

            //使用招式
            rollMove: XJZLCharacterSheet.prototype._onRollMove,

            // 通用属性/技能/技艺检定
            rollAttribute: XJZLCharacterSheet.prototype._onRollAttribute,

            // 发送物品详情卡片到聊天
            postItem: XJZLCharacterSheet.prototype._onPostItem,
            postMove: XJZLCharacterSheet.prototype._onPostMove,
            // 交易系统
            buyItem: XJZLCharacterSheet.prototype._onTradeItem,
            sellItem: XJZLCharacterSheet.prototype._onTradeItem,

            //手工修正
            addGroup: XJZLCharacterSheet.prototype._onAction,
            deleteGroup: XJZLCharacterSheet.prototype._onAction,
            copyGroup: XJZLCharacterSheet.prototype._onAction,
            importGroup: XJZLCharacterSheet.prototype._onAction,
            addChange: XJZLCharacterSheet.prototype._onAction,
            deleteChange: XJZLCharacterSheet.prototype._onAction,
            openModifierPicker: XJZLCharacterSheet.prototype._onOpenModifierPicker,
            //处理关系
            addRelation: XJZLCharacterSheet.prototype._onAction,
            deleteRelation: XJZLCharacterSheet.prototype._onAction,

            // 濒死/死亡交互
            rollDisability: XJZLCharacterSheet.prototype._onRollDisability,
            rollDeathSave: XJZLCharacterSheet.prototype._onRollDeathSave,
            queryDisability: XJZLCharacterSheet.prototype._onQueryDisability,
            //休息
            "shortRest": XJZLCharacterSheet.prototype._onShortRest,
            "longRest": XJZLCharacterSheet.prototype._onLongRest,
            // 计数器管理窗口
            openCounters: XJZLCharacterSheet.prototype._onOpenCounters,

            //普通攻击
            rollBasicAttack: XJZLCharacterSheet.prototype._onRollBasicAttack,
            //趁虚而入
            rollOpportunityAttack: XJZLCharacterSheet.prototype._onRollOpportunityAttack,
            // 解除架招
            stopStance: XJZLCharacterSheet.prototype._onStopStance,
            // 更换图片
            editImage: XJZLCharacterSheet.prototype._onEditImage,
            // 是否进入排序模式
            toggleSort: XJZLCharacterSheet.prototype._onToggleSort
        }
    };

    /* 
     * 2. 定义部件 (PARTS)
     * V2 会把这些模板渲染出来并塞进 window-content
     * 我们需要给每个模板最外层加 CSS 类，以便 Grid 布局识别
     */
    static PARTS = {
        // 左侧栏
        header: {
            template: "systems/xjzl-system/templates/actor/character/header.hbs",
            classes: ["xjzl-sidebar"] // 自动加类名
        },
        // 右侧导航
        tabs: {
            template: "systems/xjzl-system/templates/actor/character/tabs.hbs",
            classes: ["xjzl-nav"]
        },
        // --- 中间 Tab 内容 (Tab Body) ---
        // V2 会自动处理 Tab 的显示/隐藏，我们只需要标记它们是 Body 的一部分
        combat: {
            template: "systems/xjzl-system/templates/actor/character/tab-combat.hbs",
            scrollable: [""],
            classes: ["xjzl-body"]
        },
        cultivation: {
            template: "systems/xjzl-system/templates/actor/character/tab-cultivation.hbs",
            scrollable: [""],
            classes: ["xjzl-body"]
        },
        skills: {
            template: "systems/xjzl-system/templates/actor/character/tab-skills.hbs",
            scrollable: [""],
            classes: ["xjzl-body"]
        },
        jingmai: {
            template: "systems/xjzl-system/templates/actor/character/tab-jingmai.hbs",
            scrollable: [""],
            classes: ["xjzl-body"]
        },
        inventory: {
            template: "systems/xjzl-system/templates/actor/character/tab-inventory.hbs",
            scrollable: [".inventory-list-container"],
            classes: ["xjzl-body"]
        },
        bio: {
            template: "systems/xjzl-system/templates/actor/character/tab-bio.hbs",
            scrollable: [""],
            classes: ["xjzl-body"]
        },
        config: {
            template: "systems/xjzl-system/templates/actor/character/tab-config.hbs",
            scrollable: [""],
            classes: ["xjzl-body"]
        }
    };

    tabGroups = { primary: "combat" };

    /* -------------------------------------------- */
    /*  数据准备 (Data Preparation)                  */
    /* -------------------------------------------- */

    async _prepareContext(options) {
        // =====================================================
        // ✦ 0. 内部辅助函数定义 (Local Helpers)
        // -----------------------------------------------------
        // 定义在最前面，供后续所有模块复用，确保风格统一

        /**
         * 文本清洗器：将富文本转为适合 Tooltip 显示的纯文本
         * 保留换行，去除标签，转义引号
         */
        const cleanRichText = (text) => {
            if (!text) return "";
            return text
                .replace(/<br\s*\/?>/gi, '\n') // 换行转 \n
                .replace(/<\/(p|div|h[1-6]|li|ul|ol)>/gi, '\n')
                .replace(/<[^>]+>/g, '')       // 删掉剩余所有标签
                .replace(/&nbsp;/g, ' ')       // 修复空格
                .replace(/"/g, '&quot;')       // 修复双引号
                .replace(/'/g, '&apos;')       // 修复单引号
                .trim();
        };

        /**
         * Tooltip 仍以纯文本为主，但保留系统生成的公式结果标记。
         */
        const cleanFormulaDescription = (description) => {
            const formulaResults = [];
            const tokenized = description.replace(
                /<span class="xjzl-level-formula-result">([^<]*)<\/span>/g,
                (_match, result) => `XJZLFORMULARESULT${formulaResults.push(result) - 1}END`
            );
            let text = cleanRichText(tokenized);
            for (const [index, result] of formulaResults.entries()) {
                text = text.replace(
                    `XJZLFORMULARESULT${index}END`,
                    `<span class='xjzl-level-formula-result'>${result}</span>`
                );
            }
            return text;
        };

        /**
         * 构建自动化说明的 HTML 片段 (蓝色框)
         */
        const buildAutomationHTML = (note) => {
            if (!note) return "";
            // 使用 cleanRichText 处理内容，防止双引号破坏 HTML 结构
            // 样式：Flex布局，左对齐，强制 normal 换行覆盖外层的 pre-wrap
            return `<div style='background:rgba(52, 152, 219, 0.2); border-left:3px solid #3498db; padding:4px 6px; margin:6px 0; font-size:11px; color:#aed6f1; display:flex; align-items:center; white-space:normal; line-height:1.2;'>
                        <i class='fas fa-robot' style='margin-right:4px;'></i><span>${note.replace(/"/g, '&quot;')}</span>
                    </div>`;
        };

        /**
         * 构建普通描述的 HTML 片段 (灰色文字)
         */
        const buildDescriptionHTML = (description, maxLength = 0) => {
            if (!description) return "";
            let text = cleanFormulaDescription(description);
            if (maxLength > 0 && text.length > maxLength) {
                text = text.substring(0, maxLength) + "...";
            }
            // 样式：pre-wrap 保留 cleanRichText 生成的换行符
            return `<div style='font-size:11px; color:#ccc; line-height:1.4; white-space: pre-wrap;'>${text}</div>`;
        };

        // =====================================================
        // ✦ 1. 核心上下文初始化 (Core Initialization)
        // -----------------------------------------------------
        const context = await super._prepareContext(options);
        const actor = this.document;
        const system = actor.system;

        context.system = system;
        context.tabs = this.tabGroups;

        // =====================================================
        // ✦ 2. 表单下拉选项配置 (Form Choices & Config)
        // -----------------------------------------------------
        context.choices = {
            genders: localizeConfig(XJZL.genders),
            sects: localizeConfig(XJZL.sects),
            attitudes: localizeConfig(XJZL.attitudes),
            hobbies: localizeConfig(XJZL.hobbies)
        };

        // =====================================================
        // ✦ 3. 角色状态与基础信息 (Status & Bio)
        // -----------------------------------------------------
        context.percents = {
            hp: system.resources.hp.max ? Math.min(100, (system.resources.hp.value / system.resources.hp.max) * 100) : 0,
            huti: system.resources.hp.max ? Math.min(100, (system.resources.huti / system.resources.hp.max) * 100) : 0,
            mp: system.resources.mp.max ? Math.min(100, (system.resources.mp.value / system.resources.mp.max) * 100) : 0,
            rage: (system.resources.rage.value / 10) * 100
        };

        context.backgroundItem = actor.itemTypes.background?.[0] || null;
        context.personalityItem = actor.itemTypes.personality?.[0] || null;

        const currentHobbies = system.social.shihao || [];
        context.hobbySlots = [0, 1, 2].map(i => ({
            index: i,
            value: currentHobbies[i] || ""
        }));

        // =====================================================
        // ✦ 4. 属性技能面板 (Attributes & Skills Tab)
        // -----------------------------------------------------
        if (!["neigong", "wuxue", "arts", "traits"].includes(this._cultivationSubTab)) {
            this._cultivationSubTab = "neigong";
        }
        context.cultivationSubTab = this._cultivationSubTab;
        context.cultivationSearchTerm = this._cultivationSearchTerm || "";

        const allSkillGroups = [
            { key: "wuxing", label: "XJZL.Stats.Wuxing", skills: ["wuxue", "jianding", "bagua", "shili"] },
            { key: "liliang", label: "XJZL.Stats.Liliang", skills: ["jiaoli", "zhengtuo", "paozhi", "qinbao"] },
            { key: "shenfa", label: "XJZL.Stats.Shenfa", skills: ["qianxing", "qiaoshou", "qinggong", "mashu"] },
            { key: "tipo", label: "XJZL.Stats.Tipo", skills: ["renxing", "biqi", "rennai", "ningxue"] },
            { key: "neixi", label: "XJZL.Stats.Neixi", skills: ["liaoshang", "chongxue", "lianxi", "duqi"] },
            { key: "qigan", label: "XJZL.Stats.Qigan", skills: ["dianxue", "zhuizong", "tancha", "dongcha"] },
            { key: "shencai", label: "XJZL.Stats.Shencai", skills: ["jiaoyi", "qiman", "shuofu", "dingli"] }
        ];

        context.wuxingGroup = allSkillGroups.find(g => g.key === 'wuxing');
        context.standardSkillGroups = allSkillGroups.filter(g => g.key !== 'wuxing');

        // =====================================================
        // [编辑器] 获取属性调整选项
        // -----------------------------------------------------
        const modifierChoices = getModifierChoices();
        const flatModifiers = {};
        for (const group of Object.values(modifierChoices)) {
            Object.assign(flatModifiers, group);
        }

        if (context.system.customModifiers) {
            context.system.customModifiers.forEach(group => {
                if (group.changes) {
                    group.changes.forEach(change => {
                        change.displayLabel = flatModifiers[change.key] || change.key || "请选择属性...";
                    });
                }
            });
        }

        // =====================================================
        // ✦ 5. 战斗核心数据 (Combat & Martial Arts)
        // -----------------------------------------------------

        // --- 内功列表处理 ---
        let neigongs = actor.itemTypes.neigong || [];
        neigongs.sort((a, b) => {
            if (a.system.active !== b.system.active) return a.system.active ? -1 : 1;
            return b.system.tier - a.system.tier;
        });

        context.neigongs = neigongs;
        context.neigongs.forEach(item => {
            item.isRunning = item.system.active;

            // === 分阶段进度计算 ===
            const sys = item.system;
            const tier = sys.tier;
            const config = sys.config;
            item.elementLabel = game.i18n.localize(XJZL.elements[sys.element] || XJZL.elements.none);
            item.tierLabel = game.i18n.localize(XJZL.tiers[tier] || XJZL.tiers[1]);

            const r1 = config.stage1?.xpCostRatio ?? 1;
            const r2 = config.stage2?.xpCostRatio ?? 1;
            const r3 = config.stage3?.xpCostRatio ?? 1;

            let baseCosts = [0, 0, 0];
            if (tier === 1) baseCosts = [0, 1000, 2000];
            else if (tier === 2) baseCosts = [1000, 3000, 6000];
            else if (tier === 3) baseCosts = [2000, 10000, 18000];

            const c1 = Math.floor(baseCosts[0] * r1);
            const c2 = Math.floor(baseCosts[1] * r2);
            const c3 = Math.floor(baseCosts[2] * r3);

            let remaining = sys.xpInvested;
            const v1 = Math.min(remaining, c1); remaining = Math.max(0, remaining - c1);
            const v2 = Math.min(remaining, c2); remaining = Math.max(0, remaining - c2);
            const v3 = Math.min(remaining, c3);

            const getCol = (v, max) => {
                if (max === 0) return "#2ecc71";
                return v >= max ? "#2ecc71" : (v > 0 ? "#f1c40f" : "#999");
            };

            // --- 构建 Tooltip HTML ---
            let html = `<div style='text-align:left; min-width:180px; max-width:250px; font-family:var(--font-serif);'>`;

            html += `<div style='border-bottom:1px solid rgba(255,255,255,0.2); margin-bottom:6px; padding-bottom:4px; font-weight:bold; color:#fff; display:flex; justify-content:space-between;'>
                        <span>${item.name}</span>
                        <span style='font-family:Consolas; color:var(--c-highlight);'>${sys.xpInvested} / ${sys.progressData.absoluteMax}</span>
                     </div>`;

            if (sys.requirement) {
                html += `<div style='color:#ff6b6b; font-size:11px; margin-bottom:8px; display:flex; align-items:flex-start; line-height:1.4;'>
                    <i class='fas fa-exclamation-circle' style='margin-top:2px; margin-right:4px; flex-shrink:0;'></i>
                    <span>${cleanRichText(sys.requirement)}</span>
                </div>`;
            }

            // 进度显示
            html += `<div style='display:flex; justify-content:space-between; margin-bottom:3px; font-size:12px;'>
                        <span style='color:#ccc'>领悟:</span> <span style='font-family:Consolas; color:${getCol(v1, c1)}'>${v1} / ${c1}</span>
                     </div>`;
            html += `<div style='display:flex; justify-content:space-between; margin-bottom:3px; font-size:12px;'>
                        <span style='color:#ccc'>小成:</span> <span style='font-family:Consolas; color:${getCol(v2, c2)}'>${v2} / ${c2}</span>
                     </div>`;
            html += `<div style='display:flex; justify-content:space-between; font-size:12px;'>
                        <span style='color:#ccc'>圆满:</span> <span style='font-family:Consolas; color:${getCol(v3, c3)}'>${v3} / ${c3}</span>
                     </div>`;

            // 境界特效
            const currentStage = Math.max(1, sys.stage || 0);
            const stageConfig = config[`stage${currentStage}`];
            const stageLabels = { 1: "领悟", 2: "小成", 3: "圆满" };
            item.stageLabel = stageLabels[currentStage] || "境界";

            if (stageConfig && stageConfig.description) {
                html += `<div style='margin-top:8px; background:rgba(255,255,255,0.05); padding:6px; border-radius:4px; border-left:2px solid var(--c-highlight);'>
                    <div style='font-weight:bold; color:var(--c-highlight); font-size:11px; margin-bottom:2px;'>
                        ${stageLabels[currentStage] || "境界"}特效
                    </div>
                    <div style='color:#ddd; font-size:11px; line-height:1.4;'>
                        ${cleanRichText(stageConfig.description)}
                    </div>
                 </div>`;
            }

            // 自动化说明 (使用辅助函数)
            if (sys.automationNote) {
                html += buildAutomationHTML(sys.automationNote);
            }

            // 描述 (使用辅助函数)
            if (sys.description) {
                html += `<div style='margin-top:6px; padding-top:4px; border-top:1px dashed rgba(255,255,255,0.1);'>
                            ${buildDescriptionHTML(sys.description, 50)}
                         </div>`;
            }

            html += `</div>`;
            item.xpTooltip = html;
        });

        // =====================================================
        // [当前运行内功] 状态处理 (使用 cleanRichText)
        // =====================================================
        context.activeNeigong = null;
        if (system.martial.active_neigong) {
            const ng = actor.items.get(system.martial.active_neigong);
            if (ng) {
                const currentStage = Math.max(1, ng.system.stage || 0);
                const stageConfig = ng.system.config[`stage${currentStage}`];
                const stageLabels = { 1: "领悟", 2: "小成", 3: "圆满" };

                const effectText = cleanRichText(stageConfig?.description || "");
                const loreText = cleanRichText(ng.system.description || "");

                context.activeNeigong = {
                    name: ng.name,
                    id: ng.id,
                    stageLabel: stageLabels[currentStage] || "境界",
                    effect: effectText,
                    description: loreText,
                    hasEffect: !!effectText,
                    automationNote: ng.system.automationNote
                };
            }
        }

        // =====================================================
        // [架招] 状态处理 (使用 cleanRichText)
        // =====================================================
        context.activeStance = null;
        const martial = system.martial;
        if (martial.stanceActive && martial.stanceItemId && martial.stance) {
            const stanceItem = actor.items.get(martial.stanceItemId);
            const move = stanceItem?.system.moves.find(m => m.id === martial.stance);
            if (move) {
                context.activeStance = {
                    name: move.name,
                    description: cleanRichText(move.description),
                    automationNote: move.automationNote
                };
            }
        }

        // =====================================================
        // [外功/武学] 预计算招式伤害
        // =====================================================
        const pinnedList = actor.getFlag("xjzl-system", "pinnedMoves") || [];
        const pinnedSet = new Set(pinnedList);

        let wuxueItems = actor.itemTypes.wuxue || [];
        wuxueItems.sort((a, b) => (a.sort || 0) - (b.sort || 0));
        context.wuxues = wuxueItems;

        for (const wuxue of context.wuxues) {
            const moves = wuxue.system.moves || [];

            moves.forEach(move => {
                // 1. 基础计算
                const result = wuxue.calculateMoveDamage(move.id);
                move.derived = result || { damage: 0, breakdown: "无数据", cost: { mp: 0, rage: 0, hp: 0 }, isWeaponMatch: true };

                const refKey = `${wuxue.id}.${move.id}`;
                move.isPinned = pinnedSet.has(refKey);

                // 2. 进度分级计算
                const tier = move.computedTier;
                const ratio = move.xpCostRatio ?? 1;

                let rawThresholds = [];
                let labels = [];
                if (move.progression.mode === "custom" && move.progression.customThresholds.length > 0) {
                    // 使用自定义门槛
                    rawThresholds = move.progression.customThresholds;
                    // 自定义模式没有固定的"领悟/小成"叫法，生成通用标签
                    labels = rawThresholds.map((_, i) => `阶段 ${i + 1}`);
                }
                else if (wuxue.system.category === "qinggong" || wuxue.system.category === "zhenfa") {
                    if (tier === 1) rawThresholds = [1000];
                    else if (tier === 2) rawThresholds = [3000];
                    else rawThresholds = [6000];
                    labels = ["习得"];
                } else {
                    if (tier === 1) { rawThresholds = [0, 500, 1000]; labels = ["领悟", "掌握", "精通"]; }
                    else if (tier === 2) { rawThresholds = [500, 1500, 3000]; labels = ["领悟", "掌握", "精通"]; }
                    else { rawThresholds = [1000, 3000, 6000, 10000]; labels = ["领悟", "掌握", "精通", "合一"]; }
                }

                const thresholds = rawThresholds.map(t => Math.floor(t * ratio));
                const xp = move.xpInvested;
                const absoluteMax = thresholds.length > 0 ? thresholds[thresholds.length - 1] : 0;

                if (!move.progress) move.progress = {};
                move.progress.currentMax = absoluteMax;
                move.progress.percent = absoluteMax > 0 ? Math.min(100, Math.max(0, Math.round((xp / absoluteMax) * 100))) : 100;

                // 3. 构建招式 Tooltip
                // 注意：这里应用了 white-space: pre-wrap 和 max-width
                let tooltipHTML = `<div style='text-align:left; min-width:180px; max-width:300px; white-space: pre-wrap; font-family:var(--font-serif);'>`;

                const typeLabel = game.i18n.localize(`XJZL.Wuxue.Type.${move.type}`);
                tooltipHTML += `<div style='border-bottom:1px solid rgba(255,255,255,0.2); margin-bottom:6px; padding-bottom:4px; font-weight:bold; color:#fff; display:flex; justify-content:space-between;'>
                                    <span>${move.name}</span>
                                    <span style='font-size:11px; color:#aaa; border:1px solid #555; padding:0 4px; border-radius:4px;'>${typeLabel}</span>
                                 </div>`;

                if (move.requirements) {
                    tooltipHTML += `<div style='color:#ff6b6b; font-size:11px; margin-bottom:8px; display:flex; align-items:flex-start; line-height:1.4;'>
                        <i class='fas fa-exclamation-circle' style='margin-top:2px; margin-right:4px; flex-shrink:0;'></i>
                        <span>${cleanRichText(move.requirements)}</span>
                    </div>`;
                }

                if (move.progression.mappedStage && move.progression.mappedStage !== 0 && move.progression.mappedStage !== 5) {
                    const stageNames = ["", "领悟", "掌握", "精通", "合一"];
                    tooltipHTML += `<div style='margin-bottom:8px; padding:6px; background:rgba(255,215,0,0.1); border:1px solid #ffd700; border-radius:4px; text-align:center;'>
                                        <div style='color:#ffd700; font-weight:bold;'>境界锁定</div>
                                        <div style='font-size:12px; color:#fff;'>视为：${stageNames[move.progression.mappedStage] || "未知"}</div>
                                    </div>`;
                } else {
                    for (let i = 0; i < thresholds.length; i++) {
                        const currentT = thresholds[i];
                        const prevT = i > 0 ? thresholds[i - 1] : 0;
                        const segmentMax = currentT - prevT;
                        let segmentVal = (segmentMax === 0) ? ((xp >= currentT) ? 0 : 0) : Math.max(0, Math.min(segmentMax, xp - prevT));

                        let color = "#999";
                        if (segmentMax === 0) color = "#2ecc71";
                        else if (segmentVal >= segmentMax) color = "#2ecc71";
                        else if (segmentVal > 0) color = "#f1c40f";

                        tooltipHTML += `<div style='display:flex; justify-content:space-between; margin-bottom:3px; font-size:12px;'>
                                            <span style='color:#ccc'>${labels[i]}:</span>
                                            <span style='font-family:Consolas; color:${color}'>${segmentVal} / ${segmentMax}</span>
                                        </div>`;
                    }
                }

                tooltipHTML += `<div style='font-size:11px; color:#aaa; margin-top:6px; padding-top:4px; border-top:1px dashed #555;'>总投入: ${move.xpInvested}</div>`;

                // 自动化说明 (使用辅助函数)
                if (move.automationNote) {
                    tooltipHTML += buildAutomationHTML(move.automationNote);
                }

                // 描述 (使用辅助函数)
                if (move.description) {
                    tooltipHTML += `<hr style='border:0; border-top:1px dashed rgba(255,255,255,0.1); margin:4px 0;'>`;
                    tooltipHTML += buildDescriptionHTML(move.description);
                }

                tooltipHTML += `</div>`;
                move.tooltip = tooltipHTML;

                if (move.derived.damage) {
                    const bdHtml = move.derived.breakdown.replace(/\n/g, "<br>");
                    move.derived.breakdownTooltip = `<div style='text-align:left; font-family:Consolas; font-size:11px;'>${bdHtml}</div>`;
                }

                if (move.derived.feint) {
                    // 防空处理，确保有数据
                    const rawFeintBd = move.derived.feintBreakdown || "基础虚招值";
                    const feintBdHtml = rawFeintBd.replace(/\n/g, "<br>");
                    move.derived.feintBreakdownTooltip = `<div style='text-align:left; font-family:Consolas; font-size:11px;'>${feintBdHtml}</div>`;
                }
            });

            // --- 5. 构建武学书本 Tooltip ---
            let bookTooltip = `<div style='text-align:left; max-width:250px; font-family:var(--font-serif);'>`;
            bookTooltip += `<div style='font-weight:bold; margin-bottom:5px; color:#fff; border-bottom:1px solid rgba(255,255,255,0.2);'>${wuxue.name}</div>`;

            if (wuxue.system.description) {
                // 使用 buildDescriptionHTML，它包含了 white-space: pre-wrap
                bookTooltip += buildDescriptionHTML(wuxue.system.description);
            }

            if (wuxue.system.requirements) {
                // 需求描述也建议清洗一下
                bookTooltip += `<hr style='border-color:#555;'><div style='font-size:10px; color:#e74c3c;'>${cleanRichText(wuxue.system.requirements)}</div>`;
            }
            bookTooltip += `</div>`;
            wuxue.tooltip = bookTooltip;
        }

        // =====================================================
        // [Helper] 动态构建战斗属性 Breakdown Tooltip
        // =====================================================
        const buildBreakdown = (label, total, mod, extra = "") => {
            const safeMod = mod || 0;
            const base = total - safeMod;
            return `
            <div style="text-align:left; min-width:150px; font-family:var(--font-serif);">
                <div style="border-bottom:1px solid rgba(255,255,255,0.2); margin-bottom:6px; padding-bottom:2px; font-weight:bold; font-size:14px; color:#fff;">
                    ${label} <span style="float:right; color:var(--c-highlight); font-family:Consolas;">${total}</span>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:12px; color:#ccc; line-height:1.6;">
                    <span>基础能力:</span> <span style="font-family:Consolas;">${base}</span>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:12px; color:#ccc; line-height:1.6;">
                    <span>装备/状态:</span> 
                    <span style="font-family:Consolas; color:${safeMod > 0 ? '#2ecc71' : (safeMod < 0 ? '#e74c3c' : '#ccc')}">
                        ${safeMod >= 0 ? '+' : ''}${safeMod}
                    </span>
                </div>
                ${extra ? `<div style="margin-top:6px; padding-top:4px; border-top:1px dashed rgba(255,255,255,0.1); font-size:11px; color:#aaa;">${extra}</div>` : ''}
            </div>`;
        };

        const contestMod = system.checks?.contestMod || 0;
        const contestNote = contestMod
            ? `<div style='color:#f1c40f'>其中全局虚招/看破对抗: ${contestMod >= 0 ? '+' : ''}${contestMod}</div>`
            : "";

        // 构建 combatStats
        context.combatStats = {
            attributesLeft: [], attributesRight: [], wuxing: null,
            hitWaigong: { val: system.combat.hitWaigongTotal, tooltip: buildBreakdown("外功命中", system.combat.hitWaigongTotal, system.combat.hit_waigong) },
            critWaigong: { val: system.combat.critWaigongTotal, tooltip: buildBreakdown("外功暴击", system.combat.critWaigongTotal, system.combat.crit_waigong, "<div style='color:#e74c3c; font-size:10px;'>*越低越容易暴击</div>") },
            hitNeigong: { val: system.combat.hitNeigongTotal, tooltip: buildBreakdown("内功命中", system.combat.hitNeigongTotal, system.combat.hit_neigong) },
            critNeigong: { val: system.combat.critNeigongTotal, tooltip: buildBreakdown("内功暴击", system.combat.critNeigongTotal, system.combat.crit_neigong, "<div style='color:#e74c3c; font-size:10px;'>*越低越容易暴击</div>") },
            defWaigong: { val: system.combat.defWaigongTotal, tooltip: buildBreakdown("外功防御", system.combat.defWaigongTotal, system.combat.def_waigong) },
            defNeigong: { val: system.combat.defNeigongTotal, tooltip: buildBreakdown("内功防御", system.combat.defNeigongTotal, system.combat.def_neigong) },
            block: { val: system.combat.blockTotal, tooltip: buildBreakdown("格挡值", system.combat.blockTotal, (system.combat.block || 0), system.combat.stanceBlockValue ? `<div style='color:#f1c40f'>架招加成: +${system.combat.stanceBlockValue}</div>` : "") },
            speed: { val: system.combat.speedTotal, tooltip: buildBreakdown("移动速度", system.combat.speedTotal, system.combat.speed) },
            initiative: { val: system.combat.initiativeTotal, tooltip: buildBreakdown("先攻值", system.combat.initiativeTotal, system.combat.initiative) },
            dodge: { val: system.combat.dodgeTotal, tooltip: buildBreakdown("闪避值", system.combat.dodgeTotal, system.combat.dodge) },
            kanpo: { val: system.combat.kanpoTotal, tooltip: buildBreakdown("看破", system.combat.kanpoTotal, (system.combat.kanpo || 0) + contestMod, contestNote) },
            xuzhao: { val: system.combat.xuzhaoTotal, tooltip: buildBreakdown("虚招", system.combat.xuzhaoTotal, (system.combat.xuzhao || 0) + contestMod, contestNote) },
            weaponRanks: [], resistances: {}, damages: {}
        };

        // --- 普通攻击 / 趁虚而入 预计伤害 Tooltip ---
        // 体量较小且只在本处使用，直接构建标记，避免为单一组件增加模板预加载依赖。
        const buildBasicAttackPreview = (mode, title) => {
            try {
                const weapon = actor.itemTypes.weapon.find(i => i.system.equipped);
                const weaponType = weapon ? weapon.system.type : "unarmed";
                const weaponName = weapon ? weapon.name : "徒手";
                const baseDamage = weapon ? (weapon.system.damage || 0) : 0;
                const isOpportunity = mode === "opportunity";
                const moraleSpent = isOpportunity ? (system.resources.morale?.value || 0) : 0;

                const buildPreview = (damageType) => {
                    const move = {
                        id: isOpportunity ? "opportunity-attack" : "basic-attack",
                        name: `${title} (${weaponName})`,
                        type: "basic",
                        damageType,
                        weaponType,
                        isUltimate: false,
                        img: isOpportunity
                            ? "icons/skills/melee/strike-dagger-blood-red.webp"
                            : (weapon ? weapon.img : "icons/skills/melee/unarmed-punch-fist.webp"),
                        currentCost: { mp: 0, rage: 0, hp: 0 },
                        description: isOpportunity ? "发起一次趁虚而入。" : "发起一次基础攻击。"
                    };
                    const item = {
                        id: "basic",
                        uuid: "Virtual.BasicAttackPreview",
                        name: title,
                        type: "basic",
                        img: move.img,
                        actor: actor,
                        system: { description: "", moves: [move] },
                        getFlag: () => null,
                        flags: {}
                    };
                    return actor._calculateBasicAttackDamage(move, baseDamage, { bonusDamage: 0 }, mode, moraleSpent, item);
                };

                return {
                    title,
                    weaponName,
                    isOpportunity,
                    waigong: buildPreview("waigong") || { damage: 0, breakdown: "" },
                    neigong: buildPreview("neigong") || { damage: 0, breakdown: "" }
                };
            } catch (err) {
                console.error("XJZL | 普攻伤害预览计算失败", err);
                return null;
            }
        };

        /**
         * 构建普攻预览 Tooltip；动态名称与脚本拆解必须转义后才能进入 HTML。
         * @param {"basic"|"opportunity"} mode - 攻击模式。
         * @param {string} title - 已本地化的攻击名称。
         * @returns {string} 可供 Foundry Tooltip 使用的 HTML；计算失败时为空字符串。
         */
        const buildBasicAttackTooltip = (mode, title) => {
            const preview = buildBasicAttackPreview(mode, title);
            if (!preview) return "";
            const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
            const previewLabel = game.i18n.localize("XJZL.Combat.DmgPreview");
            const waigongLabel = game.i18n.localize("XJZL.Combat.Dmg.Waigong");
            const neigongLabel = game.i18n.localize("XJZL.Combat.Dmg.Neigong");
            const mitigationKey = preview.isOpportunity
                ? "XJZL.Combat.BasicAttackTooltip.OpportunityMitigationNote"
                : "XJZL.Combat.BasicAttackTooltip.MitigationNote";
            const mitigationNote = game.i18n.localize(mitigationKey);
            const modeClass = preview.isOpportunity ? " xjzl-basic-attack-tooltip__content--opportunity" : "";

            return `
                <div class="xjzl-basic-attack-tooltip__content${modeClass}">
                    <div class="xjzl-basic-attack-tooltip__header">
                        <div class="xjzl-basic-attack-tooltip__heading">
                            <span class="xjzl-basic-attack-tooltip__eyebrow">${escape(previewLabel)}</span>
                            <span class="xjzl-basic-attack-tooltip__title">${escape(preview.title)}</span>
                        </div>
                        <span class="xjzl-basic-attack-tooltip__weapon">${escape(preview.weaponName)}</span>
                    </div>
                    <div class="xjzl-basic-attack-tooltip__channels">
                        <div class="xjzl-basic-attack-tooltip__channel xjzl-basic-attack-tooltip__channel--waigong">
                            <div class="xjzl-basic-attack-tooltip__channel-head">
                                <span class="xjzl-basic-attack-tooltip__label">${escape(waigongLabel)}</span>
                                <span class="xjzl-basic-attack-tooltip__value">${escape(preview.waigong.damage)}</span>
                            </div>
                            <div class="xjzl-basic-attack-tooltip__breakdown">${escape(preview.waigong.breakdown)}</div>
                        </div>
                        <div class="xjzl-basic-attack-tooltip__channel xjzl-basic-attack-tooltip__channel--neigong">
                            <div class="xjzl-basic-attack-tooltip__channel-head">
                                <span class="xjzl-basic-attack-tooltip__label">${escape(neigongLabel)}</span>
                                <span class="xjzl-basic-attack-tooltip__value">${escape(preview.neigong.damage)}</span>
                            </div>
                            <div class="xjzl-basic-attack-tooltip__breakdown">${escape(preview.neigong.breakdown)}</div>
                        </div>
                    </div>
                    <div class="xjzl-basic-attack-tooltip__note">
                        <span aria-hidden="true">◇</span>
                        <span>${escape(mitigationNote)}</span>
                    </div>
                </div>`;
        };

        context.basicAttackTooltip = buildBasicAttackTooltip("basic", game.i18n.localize("XJZL.Combat.BasicAttack"));
        context.opportunityAttackTooltip = buildBasicAttackTooltip("opportunity", game.i18n.localize("XJZL.Combat.OpportunityAttack"));

        // --- 填充属性与悟性 (Attributes) ---
        const statsSchema = system.schema.fields.stats.fields;
        const attrKeys = ["liliang", "shenfa", "tipo", "wuxing", "neixi", "qigan", "shencai"];

        attrKeys.forEach((key, index) => {
            const stat = system.stats[key];
            const labelKey = statsSchema[key]?.label || `XJZL.Stats.${key}`;
            const label = game.i18n.localize(labelKey).charAt(0);
            const base = stat.value ?? 0;
            const mod = stat.mod ?? 0;
            let tooltip = "";

            if (key === "wuxing") {
                const cultBonus = system.cultivation?.wuxingBonus || 0;
                tooltip = `
                <div style="text-align:left; min-width:140px;">
                    <strong style="border-bottom:1px solid #555; display:block; margin-bottom:4px;">${game.i18n.localize(labelKey)}: ${stat.total}</strong>
                    <table style="width:100%; font-size:11px; color:#ddd;">
                        <tr><td>先天根骨:</td><td style="text-align:right">${base}</td></tr>
                        <tr><td>境界/武学:</td><td style="text-align:right; color:#ffd700;">+${cultBonus}</td></tr>
                        <tr><td>奇遇修正:</td><td style="text-align:right">${mod >= 0 ? '+' : ''}${mod}</td></tr>
                    </table>
                    <div style="font-size:10px; color:#999; margin-top:4px;">*悟性不可自由分配</div>
                </div>`;
            } else {
                const assigned = stat.assigned ? `<tr><td>分配:</td><td style="text-align:right">+${stat.assigned}</td></tr>` : "";
                const neigongBonus = stat.neigongBonus ? `<tr><td>内功:</td><td style="text-align:right">+${stat.neigongBonus}</td></tr>` : "";
                const identity = stat.identityBonus ? `<tr><td>身份:</td><td style="text-align:right">+${stat.identityBonus}</td></tr>` : "";
                tooltip = `
                <div style="text-align:left; min-width:120px;">
                    <strong style="border-bottom:1px solid #555; display:block; margin-bottom:4px;">${game.i18n.localize(labelKey)}: ${stat.total}</strong>
                    <table style="width:100%; font-size:11px; color:#ddd;">
                        <tr><td>基础:</td><td style="text-align:right">${base}</td></tr>
                        ${assigned}${neigongBonus}${identity}
                        <tr><td>修正:</td><td style="text-align:right">${mod >= 0 ? '+' : ''}${mod}</td></tr>
                    </table>
                </div>`;
            }
            const data = { key: key, label: label, total: stat.total, assigned: stat.assigned, tooltip: tooltip };
            if (key === "wuxing") context.combatStats.wuxing = data;
            else if (index < 3) context.combatStats.attributesLeft.push(data);
            else context.combatStats.attributesRight.push(data);
        });

        // --- 填充武器等级, 抗性, 伤害 (保持逻辑不变) ---
        const weaponChars = { sword: "剑", blade: "刀", staff: "棍", dagger: "匕", hidden: "暗", unarmed: "拳", instrument: "乐", special: "奇" };
        const orderedWeaponKeys = Object.keys(CONFIG.XJZL.weaponTypes || {});
        for (const key of orderedWeaponKeys) {
            if (key === 'none') continue;
            const rankData = system.combat.weaponRanks[key];
            if (!rankData) continue;

            context.combatStats.weaponRanks.push({
                label: game.i18n.localize(`XJZL.Combat.Rank.${key.charAt(0).toUpperCase() + key.slice(1)}`),
                val: rankData.total,
                char: weaponChars[key] || "武"
            });
        }
        for (const [key, stat] of Object.entries(system.combat.resistances)) {
            const capKey = key.charAt(0).toUpperCase() + key.slice(1);
            const labelKey = `XJZL.Combat.Res.${capKey}`;

            context.combatStats.resistances[key] = {
                label: game.i18n.localize(labelKey),
                total: stat.total
            };
        }
        for (const [key, stat] of Object.entries(system.combat.damages)) {
            if (key === 'weaponTypes') continue;

            const capKey = key.charAt(0).toUpperCase() + key.slice(1);
            const labelKey = `XJZL.Combat.Dmg.${capKey}`;

            context.combatStats.damages[key] = {
                label: game.i18n.localize(labelKey),
                total: stat.total
            };
        }
        if (system.combat.damages.weaponTypes) {
            for (const [subKey, subStat] of Object.entries(system.combat.damages.weaponTypes)) {
                if (subStat.total !== 0) {
                    const capKey = subKey.charAt(0).toUpperCase() + subKey.slice(1);
                    const baseLabel = game.i18n.localize(`XJZL.Combat.Rank.${capKey}`);
                    context.combatStats.damages[subKey] = {
                        label: baseLabel + '伤害',
                        total: subStat.total
                    };
                }
            }
        }

        // --- 常用招式 (Pinned Moves) ---
        const pinnedRefs = actor.getFlag("xjzl-system", "pinnedMoves") || [];
        context.pinnedMoves = [];
        for (const ref of pinnedRefs) {
            try {
                const parts = ref.split(".");
                const moveId = parts.pop();
                const itemId = parts.pop();
                const item = actor.items.get(itemId);
                if (item) {
                    const move = item.system.moves.find(m => m.id === moveId);
                    if (move) {
                        context.pinnedMoves.push({
                            name: move.name, type: move.type, isUltimate: move.isUltimate, computedLevel: move.computedLevel,
                            range: move.range, derived: move.derived, tooltip: move.tooltip, currentCost: move.currentCost,
                            parentName: item.name, itemId: item.id, moveId: moveId, isPinned: true, actionCost: move.actionCost,
                            formulaFields: move.formulaFields
                        });
                    }
                }
            } catch (e) { console.error("解析常用招式失败:", ref, e); }
        }

        // =====================================================
        // ✦ 6. 技艺与身份系统 (Arts & Identities)
        // -----------------------------------------------------
        const allArts = [];
        const activeIdentities = system.activeIdentities || {};
        for (const [key, labelKey] of Object.entries(XJZL.arts)) {
            const artData = system.arts[key];
            if (!artData) continue;
            const artObj = { key: key, label: labelKey, total: artData.total || 0, identity: null };

            const identityData = activeIdentities[key];
            if (identityData && identityData.highest) {
                const capKey = key.charAt(0).toUpperCase() + key.slice(1);
                const badgeTitle = game.i18n.localize(`XJZL.Identity.${capKey}.${identityData.highest.titleKey}`);
                const tooltipRows = identityData.all.map(id => `
                <div style="margin-bottom: 8px;">
                    <div style="color:var(--c-highlight); font-weight:bold; font-size:1.1em;">
                        <i class="fas fa-caret-right" style="font-size:0.8em;"></i> ${game.i18n.localize(`XJZL.Identity.${capKey}.${id.titleKey}`)} <span style="opacity:0.6; font-size:0.8em;">(Lv.${id.level})</span>
                    </div>
                    <div style="padding-left: 10px; line-height: 1.4; color: #ddd; font-size: 0.9em;">${game.i18n.localize(`XJZL.Identity.${capKey}.${id.descKey}`)}</div>
                </div>`).join("<hr style='border-color:#444; margin: 4px 0;'>");

                artObj.identity = {
                    title: badgeTitle,
                    tooltip: `<div style="text-align:left; max-width:400px; padding:2px;">${tooltipRows}</div>`,
                    level: identityData.highest.level
                };
            }
            allArts.push(artObj);
        }
        context.learnedArts = allArts.filter(a => a.total > 0);
        context.unlearnedArts = allArts.filter(a => a.total === 0);

        // =====================================================
        // ✦ 7. 经脉可视化数据 (Jingmai Visualization)
        // -----------------------------------------------------
        const MERIDIAN_COORDS = {
            "hand_taiyin": { x: 36, y: 28 }, "hand_jueyin": { x: 24, y: 40 }, "hand_shaoyin": { x: 32, y: 52 },
            "foot_taiyin": { x: 42, y: 66 }, "foot_jueyin": { x: 28, y: 78 }, "foot_shaoyin": { x: 38, y: 92 },
            "foot_taiyang": { x: 50, y: 19 },
            "hand_taiyang": { x: 66, y: 32 }, "hand_yangming": { x: 74, y: 46 }, "hand_shaoyang": { x: 60, y: 56 },
            "foot_yangming": { x: 54, y: 72 }, "foot_shaoyang": { x: 64, y: 86 },
        };
        const equippedQizhenMap = {};
        (actor.itemTypes.qizhen || []).forEach(item => {
            if (item.system.equipped && item.system.acupoint) equippedQizhenMap[item.system.acupoint] = item;
        });
        const standardMeta = {
            "hand_shaoyin": { t: 1, type: "yin" }, "foot_shaoyin": { t: 1, type: "yin" },
            "hand_shaoyang": { t: 1, type: "yang" }, "foot_shaoyang": { t: 1, type: "yang" },
            "hand_jueyin": { t: 2, type: "yin" }, "foot_jueyin": { t: 2, type: "yin" },
            "hand_yangming": { t: 2, type: "yang" }, "foot_yangming": { t: 2, type: "yang" },
            "hand_taiyin": { t: 3, type: "yin" }, "foot_taiyin": { t: 3, type: "yin" },
            "hand_taiyang": { t: 3, type: "yang" }, "foot_taiyang": { t: 3, type: "yang" }
        };

        context.jingmaiStandardList = Object.entries(standardMeta).map(([key, meta]) => {
            const isOpen = system.jingmai.standard[key];
            const coord = MERIDIAN_COORDS[key] || { x: 50, y: 50 };
            const equippedItem = equippedQizhenMap[key];
            const fullName = game.i18n.localize(`XJZL.Jingmai.${key.charAt(0).toUpperCase() + key.slice(1)}`);
            const shortLabel = fullName.match(/\(([^)]+)\)/)?.[1] || fullName;

            let tooltip = `
            <div style='text-align:left; min-width:200px;'>
                <div style='font-weight:bold; color:var(--c-highlight); font-size:14px;'>${fullName}</div>
                <div style='font-size:10px; color:#ccc; margin-bottom:6px;'>${game.i18n.localize(`XJZL.Jingmai.T${meta.t}`)} · ${meta.type === 'yin' ? '阴脉' : '阳脉'}</div>
                <div style='padding:4px; background:rgba(255,255,255,0.1); border-radius:4px;'>${game.i18n.localize(`XJZL.Jingmai.Effects.${key.charAt(0).toUpperCase() + key.slice(1)}`)}</div>
            </div>`;

            if (equippedItem) {
                tooltip += `<hr style='border-color:#555; margin:8px 0;'>
                <div style='color:#a2e8dd; font-weight:bold; margin-bottom:4px;'><i class='fas fa-gem'></i> ${equippedItem.name}</div>
                <div style='font-size:11px; color:#aaa; line-height:1.4;'>${equippedItem.system.description || "暂无描述"}</div>`;
            }

            return { key, label: shortLabel, isActive: isOpen, tooltip, x: coord.x, y: coord.y, equippedItem, type: meta.type, tierLabel: `XJZL.Jingmai.T${meta.t}` };
        });

        const extraOrder = ["du", "ren", "chong", "dai", "yangwei", "yinwei", "yangqiao", "yinqiao"];
        context.jingmaiExtraList = extraOrder.map(key => {
            const capKey = key.charAt(0).toUpperCase() + key.slice(1);
            return {
                key: key, label: `XJZL.Jingmai.${capKey}`, isActive: system.jingmai.extra[key],
                tooltip: `<div style='text-align:left; max-width:250px;'><div style='margin-bottom:4px;'><b>条件:</b> ${game.i18n.localize(`XJZL.Jingmai.Conditions.${capKey}`)}</div><div style='color:#ccc;'><b>效果:</b> ${game.i18n.localize(`XJZL.Jingmai.Effects.${capKey}`)}</div></div>`
            };
        });

        // 将当前的视图模式状态传给 HBS
        context.jingmaiAttemptMode = this._jingmaiAttemptMode || false;

        // =====================================================
        // ✦ 8. 物品清单(Inventory)
        // -----------------------------------------------------
        context.inventory = [
            { label: "TYPES.Item.weapon", type: "weapon", items: actor.itemTypes.weapon },
            { label: "TYPES.Item.armor", type: "armor", items: actor.itemTypes.armor },
            { label: "TYPES.Item.qizhen", type: "qizhen", items: actor.itemTypes.qizhen },
            { label: "TYPES.Item.consumable", type: "consumable", items: actor.itemTypes.consumable },
            { label: "TYPES.Item.manual", type: "manual", items: actor.itemTypes.manual },
            { label: "TYPES.Item.misc", type: "misc", items: actor.itemTypes.misc }
        ];

        // =====================================================
        // ✦ 9. 装备架数据 (Equipment Rack)
        // -----------------------------------------------------
        const equipped = { weapon: null, head: null, top: null, bottom: null, shoes: null, necklace: null, earring: null, hidden: null, rings: [], accessories: [] };
        if (actor.items) {
            for (const item of actor.items) {
                if (!item.system.equipped) continue;
                const type = item.type;
                const armorType = item.system.type;
                if (type === "weapon") { if (!equipped.weapon) equipped.weapon = item; }
                else if (type === "armor") {
                    switch (armorType) {
                        case "head": equipped.head = item; break;
                        case "top": equipped.top = item; break;
                        case "bottom": equipped.bottom = item; break;
                        case "shoes": equipped.shoes = item; break;
                        case "necklace": equipped.necklace = item; break;
                        case "earring": equipped.earring = item; break;
                        case "hidden": equipped.hidden = item; break;
                        case "ring": if (equipped.rings.length < 2) equipped.rings.push(item); break;
                        case "accessory": if (equipped.accessories.length < 6) equipped.accessories.push(item); break;
                    }
                }
            }
        }
        while (equipped.rings.length < 2) equipped.rings.push(null);
        while (equipped.accessories.length < 6) equipped.accessories.push(null);
        context.equipped = equipped;

        // =====================================================
        // 动态背景 (根据性别)
        // =====================================================
        const gender = actor.system.info.gender;
        context.dollBg = (gender === "female") ? "systems/xjzl-system/assets/icons/character/zhanli-f.svg" : "systems/xjzl-system/assets/icons/character/zhanli.svg";

        // =====================================================
        // ✦ 10. 技艺书籍 (Art Books)
        // -----------------------------------------------------
        const rawArtBooks = actor.itemTypes.art_book || [];
        context.artBooks = rawArtBooks.map(book => {
            // maxXP 直接读 DataModel 算好的各章 progress.max (已折算消耗系数)，避免重复公式
            const maxXP = (book.system.chapters || []).reduce((sum, c) => sum + (c.progress?.max ?? 0), 0);
            // 研读进度用各篇钳制后的进度求和：空章节旧书残留在书级的余额是待返还存量而非研读进度，
            // 计入会把未读的整书虚标为 100%；真实投入总额 (system.xpInvested) 仍用于统计与返还
            const investedXP = (book.system.chapters || []).reduce((sum, c) => sum + (c.progress?.current ?? 0), 0);
            let completedCount = 0;
            if (book.system.chapters) {
                for (const ch of book.system.chapters) if (ch.progress && ch.progress.isCompleted) completedCount++;
            }
            const totalChap = book.system.chapters.length;
            const isCompleted = (totalChap > 0 && completedCount >= totalChap);
            const progressColor = isCompleted ? "#2ecc71" : "var(--c-highlight)";
            const progressText = isCompleted ? "已通读" : `完成: ${completedCount} / ${totalChap} 章`;

            // 构建 Tooltip
            let tooltip = `<div style='text-align:left; max-width:250px; font-family:var(--font-serif);'>`;
            tooltip += `<div style='font-weight:bold; margin-bottom:5px; color:#fff; border-bottom:1px solid rgba(255,255,255,0.2);'>${book.name}</div>`;
            if (book.system.description) tooltip += buildDescriptionHTML(book.system.description, 150);
            else tooltip += `<div style='font-size:12px; color:#999; font-style:italic;'>暂无描述</div>`;
            tooltip += `<div style='margin-top:8px; padding-top:4px; border-top:1px dashed rgba(255,255,255,0.1); font-size:11px; color:${progressColor};'>进度: ${progressText}</div></div>`;

            book.derived = {
                maxXP: maxXP, investedXP: investedXP, tooltip: tooltip,
                percent: maxXP > 0 ? Math.min(100, (investedXP / maxXP) * 100) : 0,
                isCompleted: isCompleted
            };
            return book;
        });

        /* -------------------------------------------- */
        /*  11. 统一构建通用物品 Tooltip          */
        /* -------------------------------------------- */
        // 使用局部定义的 cleanRichText 和 buildAutomationHTML
        const buildGeneralTooltip = (item) => {
            let html = `<div style='text-align:left; max-width:250px; font-family:var(--font-serif);'>`;
            html += `<div style='font-weight:bold; margin-bottom:5px; color:#fff; border-bottom:1px solid rgba(255,255,255,0.2);'>${item.name}</div>`;

            if (item.system.automationNote) html += buildAutomationHTML(item.system.automationNote);

            if (item.system.description) {
                html += buildDescriptionHTML(item.system.description, 200);
            } else {
                html += `<div style='font-size:12px; color:#999; font-style:italic;'>暂无描述</div>`;
            }

            if (item.type === "weapon" || item.type === "armor") {
                const qualityLabel = game.i18n.localize(`XJZL.Qualities.${item.system.quality}`);
                html += `<div style='margin-top:6px; padding-top:4px; border-top:1px dashed rgba(255,255,255,0.1); font-size:10px; color:#e67e22;'>${qualityLabel}</div>`;
            }

            html += `</div>`;
            return html;
        };

        const inventoryTypes = ["weapon", "armor", "qizhen", "consumable", "manual", "misc"];
        inventoryTypes.forEach(type => {
            const items = actor.itemTypes[type] || [];
            items.forEach(item => { item.derivedTooltip = buildGeneralTooltip(item); });
        });

        // =====================================================
        // ✦ 12. 特效/特性 (Traits)   
        // -----------------------------------------------------
        const rawTraits = actor.itemTypes.trait || [];
        context.traits = rawTraits.map(trait => {
            let tooltip = `<div style='text-align:left; max-width:250px; font-family:var(--font-serif);'>`;
            tooltip += `<div style='font-weight:bold; margin-bottom:5px; color:#fff; border-bottom:1px solid rgba(255,255,255,0.2);'>${trait.name}</div>`;

            // 类型标签
            const typeLabelKey = XJZL.traitTypes?.[trait.system.type] || "XJZL.Trait.Type.General";
            const typeLabel = game.i18n.localize(typeLabelKey);
            tooltip += `<div style='font-size:10px; color:#1abc9c; margin-bottom:6px;'>[${typeLabel}]</div>`;

            if (trait.system.automationNote) tooltip += buildAutomationHTML(trait.system.automationNote);

            if (trait.system.description) {
                tooltip += buildDescriptionHTML(trait.system.description, 200);
            } else {
                tooltip += `<div style='font-size:12px; color:#999; font-style:italic;'>暂无描述</div>`;
            }
            tooltip += `</div>`;

            trait.derived = { tooltip: tooltip };
            return trait;
        });

        // =====================================================
        // 修为工作区状态：只记录当前分类与选中条目，不改变任何业务数据。
        // =====================================================
        if (!this._cultivationSelection || typeof this._cultivationSelection !== "object") {
            this._cultivationSelection = {};
        }

        const ensureSelection = (key, items) => {
            const current = this._cultivationSelection[key];
            if (current && items.some(item => item?.id === current)) return current;
            const next = items[0]?.id || "";
            this._cultivationSelection[key] = next;
            return next;
        };

        // 默认优先选中当前运行内功，让角色卡打开后直接落在最重要的状态上。
        if (!this._cultivationSelection.neigong && context.activeNeigong?.id) {
            this._cultivationSelection.neigong = context.activeNeigong.id;
        }

        const selectedNeigongId = ensureSelection("neigong", context.neigongs);
        const selectedWuxueId = ensureSelection("wuxue", context.wuxues);
        const selectedArtBookId = ensureSelection("arts", context.artBooks);
        const selectedTraitId = ensureSelection("traits", context.traits);

        context.selectedNeigong = context.neigongs.find(item => item.id === selectedNeigongId) || null;
        context.selectedWuxue = context.wuxues.find(item => item.id === selectedWuxueId) || null;
        context.selectedArtBook = context.artBooks.find(item => item.id === selectedArtBookId) || null;
        context.selectedTrait = context.traits.find(item => item.id === selectedTraitId) || null;

        context.cultivationCategories = [
            { key: "neigong", label: "XJZL.Cultivation.SectionNeigong", count: context.neigongs.length, icon: "fa-yin-yang" },
            { key: "wuxue", label: "XJZL.Cultivation.SectionWuxue", count: context.wuxues.length, icon: "fa-khanda" },
            { key: "arts", label: "XJZL.Cultivation.Workbench.Categories.Arts", count: context.artBooks.length, icon: "fa-book-open" },
            { key: "traits", label: "XJZL.Cultivation.Workbench.Categories.Traits", count: context.traits.length, icon: "fa-seal" }
        ];


        // [特效计算]
        this._prepareEffects(context);
        // [计数器入口角标：仅统计置顶及激活的有值项]
        prepareCounterBadge(this, context);
        context.isSorting = this._isSorting || false;

        return context;
    }

    /**
     * 准备特效数据，处理分类逻辑
     * 委托给共享模块（野兽卡复用同一逻辑）
     */
    _prepareEffects(context) {
        prepareEffects(this, context);
    }

    /* -------------------------------------------- */
    /*  事件监听与自动保存                           */
    /* -------------------------------------------- */

    _onRender(context, options) {
        super._onRender(context, options);
        const html = this.element; // AppV2 中 this.element 就是根节点
        if (!(this._cultivationScrollPositions instanceof Map)) {
            this._cultivationScrollPositions = new Map();
        }
        // =====================================================
        // Header 滚动条记忆修复 (Capture + Passive)
        // Header 滚动容器不由 AppV2 的 scrollable 管理，重绘后需自行恢复位置。
        // =====================================================

        // 1. RAF 确保在 CSS 布局计算完成后执行
        window.requestAnimationFrame(() => {
            const sidebar = this.element.querySelector(".sidebar-scroll-wrapper");
            if (sidebar && this._sidebarScrollPos > 0) {
                // 只有偏差较大时才修正，避免微小抖动
                if (Math.abs(sidebar.scrollTop - this._sidebarScrollPos) > 5) {
                    sidebar.scrollTop = this._sidebarScrollPos;
                }
            }

            // 修炼页每个分类的左侧目录独立滚动，重绘后分别恢复原位置。
            for (const directory of this.element.querySelectorAll(".cultivation-panel[data-cultivation-panel] .directory-list")) {
                const category = directory.closest(".cultivation-panel")?.dataset.cultivationPanel;
                const scrollTop = category ? this._cultivationScrollPositions.get(category) || 0 : 0;
                if (scrollTop > 0 && Math.abs(directory.scrollTop - scrollTop) > 5) {
                    directory.scrollTop = scrollTop;
                }
            }
        });

        // 2. [绑定监听] 检查当前 DOM 引用是否已绑定
        if (this._boundScrollElement !== this.element) {
            this.element.addEventListener("scroll", (event) => {
                // 过滤目标：只记录 sidebar 的滚动
                if (event.target.classList?.contains("sidebar-scroll-wrapper")) {
                    this._sidebarScrollPos = event.target.scrollTop;
                }

                if (event.target.classList?.contains("directory-list")) {
                    const panel = event.target.closest(".cultivation-panel[data-cultivation-panel]");
                    const category = panel?.dataset.cultivationPanel;
                    if (category) this._cultivationScrollPositions.set(category, event.target.scrollTop);
                }
            }, { capture: true, passive: true }); // passive: true 确保零性能损耗

            this._boundScrollElement = this.element;
        }
        // --- 折叠状态记忆 (Accordion Memory) ---
        // 初始化存储容器 (如果不存在)
        if (!this._collapsedDetails || !(this._collapsedDetails instanceof Map)) {
            this._collapsedDetails = new Map();
        }

        const details = html.querySelectorAll("details[data-uid]");
        details.forEach(el => {
            const uid = el.dataset.uid;
            const userState = this._collapsedDetails.get(uid);

            // A. 恢复状态
            // 如果这个ID在"已关闭"名单里，这就移除 open 属性
            if (userState !== undefined) {
                // 1. 如果用户操作过，以用户最后的状态为准 (无论 HTML 默认是什么)
                if (userState) {
                    el.setAttribute("open", "");
                } else {
                    el.removeAttribute("open");
                }
            }
            // 如果 userState 是 undefined (用户没动过)
            // -> 什么都不做！直接保留 HTML 模板里的默认状态。

            // B. 绑定监听
            // 使用 toggle 事件监听用户开关操作
            el.addEventListener("toggle", (event) => {
                // 只要状态变了，就记录下来
                // 注意：这里我们记录的是"当前是开还是关"，这就完美兼容了两种默认情况
                this._collapsedDetails.set(uid, el.open);
            });
        });

        // =====================================================
        // 特效交互：左键加层，右键减层
        // =====================================================
        const effectsContainer = html.querySelector(".active-effects-row");
        if (effectsContainer) {
            // 左键委托
            effectsContainer.addEventListener("click", (event) => this._onEffectAction(event, 1));
            // 右键委托
            effectsContainer.addEventListener("contextmenu", (event) => this._onEffectAction(event, -1));
            this._activateEffectRibbonScroll(effectsContainer);
        }

        // 1. 绑定即时搜索 (Live Search)
        const searchInput = html.querySelector(".inventory-search-input");

        if (searchInput) {
            // 使用 "input" 事件，能在打字的同时触发
            searchInput.addEventListener("input", (event) => {
                this._onSearchInventory(event, event.target);
            });

            // 可选：恢复之前的搜索词（防止重绘后清空，虽然如果是纯客户端过滤一般不需要）
            // searchInput.value = this._lastSearchTerm || "";
        }

        // 2. 绑定属性分配输入框
        // 这里的 input 没有 name 属性，所以不会触发 form 的 submitOnChange
        // 我们手动监听 change 事件来处理业务逻辑
        const assignInputs = html.querySelectorAll(".seal-assign-input");
        assignInputs.forEach(input => {
            input.addEventListener("change", (event) => this._onStatAssign(event));
        });

        // 3· 修练界面搜索
        const cultSearch = this.element.querySelector(".cultivation-search-input");
        if (cultSearch) {
            if (!cultSearch.dataset.xjzlSearchBound) {
                cultSearch.dataset.xjzlSearchBound = "true";
                cultSearch.addEventListener("input", (event) => {
                    this._onSearchCultivation(event, event.target);
                });
            }
            if (this._cultivationSearchTerm) {
                this._onSearchCultivation({ target: cultSearch }, cultSearch);
            }
        }

        // =====================================================
        // 手动绑定拖拽事件 (Drag & Drop fix)
        // =====================================================
        // 1. 选取所有需要拖拽的元素类名
        const dragSelectors = [
            ".wuxue-group",       // 武学分组（排序拖拽）
            ".move-card",         // 招式
            ".item-grid-card",    // 物品/消耗品
            ".neigong-card",      // 内功
            ".art-book-card",     // 技艺书
            ".trait-card"         // 特效
        ];

        // 2. 遍历并绑定
        this._boundDragStart ??= this._onDragStart.bind(this);
        dragSelectors.forEach(selector => {
            const elements = html.querySelectorAll(selector);
            elements.forEach(el => {
                // 强制确保有 draggable 属性（双重保险）
                el.setAttribute("draggable", "true");

                // 移除旧的监听器 (防止重绘多次绑定，虽说 AppV2 重绘是替换节点，但好习惯)
                el.removeEventListener("dragstart", this._boundDragStart);

                // 绑定我们自己的处理函数
                // bind(this) 确保在 _onDragStart 里能用 this.actor
                el.addEventListener("dragstart", this._boundDragStart);
            });
        });

        // =====================================================
        // 武学拖拽视觉反馈：事件委托在 .wuxue-list 上
        // 只在排序模式下显示 ghost + 落点指示器
        // =====================================================
        if (!this._wuxueDragHandlers) {
            this._wuxueDragHandlers = {
                dragover: this._onWuxueDragOver.bind(this),
                dragleave: this._onWuxueDragLeave.bind(this),
                dragend: this._onWuxueDragEnd.bind(this),
            };
        }
        const wuxueList = html.querySelector(".wuxue-list");
        if (wuxueList) {
            wuxueList.addEventListener("dragover", this._wuxueDragHandlers.dragover);
            wuxueList.addEventListener("dragleave", this._wuxueDragHandlers.dragleave);
            wuxueList.addEventListener("dragend", this._wuxueDragHandlers.dragend);
        }

        // =====================================================
        // 计算并显示丹田占用情况
        // =====================================================
        // 直接从 system.cultivation 读取我们在 DataModel 算好的百分比
        const percent = this.actor.system.cultivation.storagePercent || 0;

        html.querySelectorAll(".xp-pool").forEach(poolEl => {
            // 防止重复绑定
            if (poolEl.dataset.ttBound) return;
            poolEl.dataset.ttBound = "true";

            // 只在鼠标进入时设置一次变量，而不是 move 时疯狂设置
            poolEl.addEventListener("mouseenter", () => {
                const tt = document.getElementById("tooltip");
                if (!tt) return;
                // CSS 变量传递百分比
                tt.style.setProperty("--progress", String(percent));
            });
        });
    }

    /**
     * 处理自由属性点分配 (完全接管逻辑)
     */
    async _onStatAssign(event) {
        event.preventDefault();
        event.stopPropagation(); // 阻止冒泡，虽然没有name也不会提交，但好习惯

        const input = event.target;
        const field = input.dataset.prop; // 从 data-prop 获取字段路径

        // 1. 强制转为数字 (解决 must be an integer 报错的根源)
        let value = Number(input.value);
        if (isNaN(value)) value = 0;

        // 2. 调用 Actor 的验证逻辑
        // 注意：这里我们不需要判断 name.includes，因为这个函数只绑定在分配框上
        if (typeof this.actor.canUpdateStat === "function") {
            const validation = this.actor.canUpdateStat(field, value);
            if (!validation.valid) {
                ui.notifications.warn(validation.message || "无法分配属性点。");
                input.value = validation.oldValue ?? 0; // 回滚界面显示
                return;
            }
        }

        // 3. 手动提交更新
        // 这会绕过 Form 的全量验证，直接点对点更新数据
        await this.document.update({ [field]: value });
    }

    /* -------------------------------------------- */
    /*  通用动作处理 (Action Handler)                */
    /* -------------------------------------------- */


    // 图片编辑
    async _onEditImage(event, target) {
        const attr = target.dataset.edit || "img";
        const current = foundry.utils.getProperty(this.document, attr);
        const fp = new foundry.applications.apps.FilePicker({
            type: "image",
            current: current,
            callback: path => this.document.update({ [attr]: path })
        });
        return fp.browse();
    }

    async _onAction(event, target) {
        const action = target.dataset.action;
        console.log("XJZL | Action Triggered:", action); // 调试用

        // === 修正组操作 (Group Operations) ===

        if (action === "addGroup") {
            const groups = this.document.system.customModifiers || [];
            // 创建一个新组，默认带一条数据
            await this.document.update({
                "system.customModifiers": [...groups, {
                    name: "新修正组",
                    enabled: true,
                    changes: [{ key: "stats.liliang.mod", value: 0 }]
                }]
            });
            return;
        }

        if (action === "deleteGroup") {
            const index = Number(target.dataset.index);
            // 数组没有 toObject，使用 deepClone 获取副本
            const groups = foundry.utils.deepClone(this.document.system.customModifiers);
            groups.splice(index, 1);
            await this.document.update({ "system.customModifiers": groups });
            return;
        }

        if (action === "copyGroup") {
            const index = Number(target.dataset.index);
            const source = foundry.utils.deepClone(this.document.system.customModifiers[index]);
            if (!source) return;

            // 只复制必要字段，避免把 DataModel 内部结构写进剪贴板
            const groupData = {
                id: source.id,
                name: source.name,
                enabled: source.enabled,
                changes: (source.changes || []).map(change => ({
                    key: change.key,
                    value: change.value
                }))
            };

            await game.clipboard.copyPlainText(JSON.stringify(groupData, null, 2));
            ui.notifications.info(game.i18n.localize("XJZL.Modifier.CopySuccess"));
            return;
        }

        if (action === "importGroup") {
            return this._onImportGroup();
        }

        // === 条目操作 (Change Operations) ===

        if (action === "addChange") {
            const groupIndex = Number(target.dataset.groupIndex);
            const groups = foundry.utils.deepClone(this.document.system.customModifiers);

            // 向指定组的 changes 数组追加
            if (groups[groupIndex]) {
                groups[groupIndex].changes.push({ key: "stats.liliang.mod", value: 0 });
                await this.document.update({ "system.customModifiers": groups });
            }
            return;
        }

        if (action === "deleteChange") {
            const groupIndex = Number(target.dataset.groupIndex);
            const changeIndex = Number(target.dataset.changeIndex);
            const groups = foundry.utils.deepClone(this.document.system.customModifiers);

            // 从指定组移除指定条目
            if (groups[groupIndex] && groups[groupIndex].changes) {
                groups[groupIndex].changes.splice(changeIndex, 1);
                await this.document.update({ "system.customModifiers": groups });
            }
            return;
        }

        // === 人际关系操作 ===
        if (action === "addRelation") {
            // 获取当前数组副本
            const relations = this.document.system.social.relations || [];

            // 创建新条目
            const newRel = {
                id: foundry.utils.randomID(),
                name: "新相识",
                type: "普通",
                value: 0
            };

            // 更新 Actor
            await this.document.update({ "system.social.relations": [...relations, newRel] });
            return;
        }

        if (action === "deleteRelation") {
            const index = Number(target.dataset.index);
            // 复制数组进行剪接
            const relations = foundry.utils.deepClone(this.document.system.social.relations);
            relations.splice(index, 1);

            await this.document.update({ "system.social.relations": relations });
            return;
        }
    }

    /**
     * 导入修正组：优先尝试读取剪贴板中的 JSON，也允许用户手动粘贴或输入。
     * 解析成功后向 customModifiers 追加一个修正组。
     */
    async _onImportGroup() {
        const title = game.i18n.localize("XJZL.Modifier.ImportTitle");
        const hint = game.i18n.localize("XJZL.Modifier.ImportHint");
        const confirmLabel = game.i18n.localize("XJZL.UI.Confirm");

        const content = `
            <form>
                <div class="form-group" style="margin-bottom: 8px;">
                    <label style="font-weight: bold;">${title}</label>
                    <textarea name="importData" rows="8" style="width: 100%; resize: vertical; font-family: Consolas, monospace;"
                        placeholder='{"name":"导入修正组","enabled":true,"changes":[{"key":"stats.liliang.mod","value":1}]}'></textarea>
                    <p class="hint" style="font-size: 11px; color: #888; margin-top: 4px;">${hint}</p>
                </div>
            </form>
        `;

        const raw = await foundry.applications.api.DialogV2.prompt({
            window: { title, icon: "fas fa-file-import" },
            content,
            render: (event) => {
                const html = event.target.element;
                const textarea = html.querySelector("textarea[name='importData']");
                if (!textarea || !navigator.clipboard?.readText) return;

                (async () => {
                    try {
                        const text = await navigator.clipboard.readText();
                        // 仅在用户尚未输入时自动填入，避免覆盖手动粘贴的内容
                        if (text && text.trim() && !textarea.value.trim()) textarea.value = text;
                    } catch (err) {
                        // 读取失败时保持空输入框，让用户手动粘贴或输入。
                        console.debug("XJZL | 无法自动读取剪贴板", err);
                    }
                })();
            },
            ok: {
                label: confirmLabel,
                callback: (event, button) => {
                    const dialogEl = button.closest(".dialog") || document;
                    const textarea = dialogEl.querySelector("textarea[name='importData']");
                    return textarea ? textarea.value : "";
                }
            }
        });

        if (!raw || !raw.trim()) return;

        let data;
        try {
            data = JSON.parse(raw);
        } catch (err) {
            console.warn("XJZL | 导入修正组解析失败", err);
            ui.notifications.warn(game.i18n.localize("XJZL.Modifier.ImportInvalid"));
            return;
        }

        if (!data || typeof data !== "object" || Array.isArray(data)) {
            ui.notifications.warn(game.i18n.localize("XJZL.Modifier.ImportInvalid"));
            return;
        }

        const changes = (Array.isArray(data.changes) ? data.changes : [])
            .filter(change => change && typeof change.key === "string" && change.key.trim())
            .map(change => ({
                key: change.key.trim(),
                value: Number.isFinite(Number(change.value)) ? Number(change.value) : 0
            }));

        if (!changes.length) {
            ui.notifications.warn(game.i18n.localize("XJZL.Modifier.ImportNoChanges"));
            return;
        }

        const groups = foundry.utils.deepClone(this.document.system.customModifiers);
        groups.push({
            name: (typeof data.name === "string" && data.name.trim()) ? data.name.trim() : "导入修正组",
            enabled: data.enabled !== false,
            changes
        });

        await this.document.update({ "system.customModifiers": groups });
        ui.notifications.info(game.i18n.localize("XJZL.Modifier.ImportSuccess"));
    }

    /* -------------------------------------------- */
    /*  窗口顶部按钮 (Header Controls)               */
    /* -------------------------------------------- */
    _getHeaderControls() {
        const controls = super._getHeaderControls();

        // 往菜单里塞入"预览角色卡"按钮
        controls.push({
            action: "previewCharacter",
            label: "预览角色卡",
            icon: "fas fa-id-card",
            onClick: this._onPreviewCharacter.bind(this)
        });

        // 建卡向导按钮
        // 只有 Owner 才能看到这个按钮
        if (this.document.isOwner) {
            controls.unshift({ // 用 unshift 放在最前面，更显眼
                action: "openWizard",
                label: "建卡向导",
                icon: "fas fa-hat-wizard",
                // 添加高亮样式使其引人注目
                class: "xjzl-wizard-btn", 
                onClick: this._onOpenWizard.bind(this)
            });
        }

        return controls;
    }

    /**
     * 点击"预览角色卡"时的处理逻辑
     */
    async _onPreviewCharacter(event) {
        event.preventDefault();
        // 实例化新 App
        // 传入当前的角色 document
        new XJZLCharacterPreviewApp({ actor: this.document }).render(true);
    }

    /**
     * 点击"向导建卡"时的处理逻辑
     */
    async _onOpenWizard(event) {
        event.preventDefault();
        
        // 弹出免责警告：向导建卡会清空当前数据
        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: { title: "进入建卡向导", icon: "fas fa-exclamation-triangle" },
            content: `
                <p style="color:#ff6b6b; font-weight:bold;">警告：进入建卡向导并完成结算后，将清空当前角色卡上的所有物品和数据！</p>
                <p>建议仅对新建立的【空白角色】使用此功能。</p>
                <p>是否继续？</p>
            `,
            rejectClose: false
        });

        if (confirmed) {
            // 实例化并渲染向导，将当前 Actor 传进去
            new XJZLCharacterWizardApp({ actor: this.document }).render(true);
            // 关闭角色卡，避免遮挡建卡向导。
            this.close();
        }
    }

    /* -------------------------------------------- */
    /*  Drag & Drop 核心逻辑                        */
    /* -------------------------------------------- */

    /**
     * @override
     * 拖拽事件的总入口
     * 职责：
     * 1. 解析拖拽数据。
     * 2. 区分是"外来物品"(新建/堆叠) 还是 "内部物品"(排序/移动)。
     * 3. 对于外来物品，绝对禁止在此处使用 await 数据库操作，必须直接交给父类。
     */
    async _onDrop(event) {
        event.preventDefault();

        // 1. 数据解析 (Standard Foundry Parsing)
        let data;
        try {
            data = JSON.parse(event.dataTransfer.getData("text/plain"));
        } catch (err) {
            return super._onDrop(event, data);
        }

        // =====================================================
        // 拦截容器数据
        // =====================================================
        // 检查是否有我们的自定义标记 "xjzlSource"
        // 如果有，说明这是我们自己封装的数据，直接交给 _onDropItem 处理
        // 从而跳过 super._onDrop (因为它会清洗掉 containerUuid 等关键字段)
        if (data && data.xjzlSource === "container") {
            return this._onDropItem(event, data);
        }

        // 如果不是物品，直接甩锅给父类处理 (比如可能是 Actor 或 Folder)
        if (data.type !== "Item") return super._onDrop(event, data);

        // =====================================================
        // 同步判定来源 (Synchronous Check)
        // =====================================================
        // 直接对比字符串。如果 UUID 以当前 Actor 的 UUID 开头，说明是自己身上的东西。
        const actorUuid = this.actor.uuid;
        // 判定：data.uuid 存在，且格式为 "ActorID.Item.ItemID"
        const isInternal = data.uuid && data.uuid.startsWith(actorUuid + ".Item.");

        // =====================================================
        // 情况 A：外来物品 (External Item)
        // =====================================================
        // 逻辑：如果是外面的东西，直接调用父类 super._onDrop。
        // 父类会自动处理异步数据加载，并回调下方的 _onDropItem 方法。
        if (!isInternal) {
            return super._onDrop(event, data);
        }

        // =====================================================
        // 情况 B：内部物品拖拽排序（整数重排）
        // =====================================================

        // 1. 检查排序开关
        if (!this._isSorting) {
            return false;
        }

        // 2. 获取源物品对象
        const itemId = data.uuid.split(".").pop();
        const sourceItem = this.actor.items.get(itemId);
        if (!sourceItem) return false;

        // 3. 找到拖放目标行（间隙中按 Y 吸附最近项）
        const wuxueList = this.element.querySelector(".wuxue-list");
        let targetRow = event.target.closest(".wuxue-group");
        const markedTargetId = wuxueList?.dataset.xjzlDropItemId;
        if (markedTargetId && wuxueList) {
            targetRow = [...wuxueList.querySelectorAll(".wuxue-group")].find(row => row.dataset.itemId === markedTargetId) || targetRow;
        } else if (!targetRow && wuxueList) {
            targetRow = this._findClosestWuxueGroup(wuxueList, event.clientY);
        }
        if (!targetRow) return false;

        const targetId = targetRow.dataset.itemId;
        if (!targetId || targetId === sourceItem.id) return false;

        // 4. 获取同类所有兄弟，按 sort 稳定排序（防御 NaN/undefined → 视为 0）
        const normalize = (s) => { const n = Number(s); return Number.isFinite(n) ? n : 0; };
        const siblings = [...this.actor.itemTypes[sourceItem.type]]
            .sort((a, b) => normalize(a.sort) - normalize(b.sort));

        // 5. 确定插入位置
        const srcIdx = siblings.findIndex(i => i.id === sourceItem.id);
        const tgtIdx = siblings.findIndex(i => i.id === targetId);
        if (srcIdx === -1 || tgtIdx === -1) return;

        // 优先采用 dragover 已稳定计算的落点；只有没有视觉落点时才按中线兜底。
        const markedPosition = wuxueList?.dataset.xjzlDropPosition;
        const box = targetRow.getBoundingClientRect();
        const insertBefore = markedPosition === "before" ? true : markedPosition === "after" ? false : event.clientY < (box.top + box.height * 0.5);

        // 确认落点后再清理拖拽视觉状态。
        this._clearDragVisuals();
        this._wuxueDragSnapshot = null;

        // 6. 构建新顺序：先移除自己，再插入到目标位置
        const reordered = [...siblings];
        reordered.splice(srcIdx, 1);
        let insertAt = reordered.findIndex(i => i.id === targetId);
        if (!insertBefore) insertAt++;
        reordered.splice(insertAt, 0, siblings[srcIdx]);

        // 7. 整数重排：所有 sort = 新索引，一次性批量更新
        const updates = reordered.map((item, i) => ({ _id: item.id, sort: i }));
        return this.actor.updateEmbeddedDocuments("Item", updates);
    }

    /**
     * @override
     * 通过特效门面处理角色卡拖放，保留被动效果拦截、架招判定和叠层语义。
     * @param {DragEvent} event 拖放事件
     * @param {ActiveEffect} effect 来源特效
     * @returns {Promise<ActiveEffect|undefined>} 施加结果；被拦截时返回 undefined
     */
    async _onDropActiveEffect(event, effect) {
        return ActiveEffectManager.applyDraggedEffect(this.actor, effect);
    }

    /**
     * @override
     * 物品处理逻辑
     * 职责：
     * 1. 仅当 _onDrop 判定为"外来物品"并调用 super 时，此方法才会被触发。
     * 2. 处理"互斥替换"(背景/性格)。
     * 3. 处理"堆叠数量"(消耗品等)。
     * 4. 执行最终的创建逻辑。
     */
    async _onDropItem(event, data) {
        // 1. 基础检查
        if (!this.actor.isOwner) return false;

        // =====================================================
        // 特殊处理从【箱子/战利品】拿取
        // =====================================================
        // 检查 sourceItem 是否存在，且其 parent 是 container
        if (data.xjzlSource === "container" && data.data) {

            // 1. 锁检查 (需要手动获取容器，因为不能依赖 uuid 解析)
            let container = null;
            try {
                if (data.containerUuid) container = await fromUuid(data.containerUuid);
            } catch (e) { }

            // 如果连容器都找不到，或者是上锁的，直接拒绝
            if (container) {
                const isGM = game.user.isGM;
                if (!isGM && container.system.locked) {
                    ui.notifications.warn("箱子已上锁，无法拿取。");
                    return false;
                }
            }

            const itemData = data.data; // 直接使用纯数据

            // 2. 堆叠逻辑
            const stackableTypes = ["consumable", "misc", "manual"];
            if (stackableTypes.includes(itemData.type)) {
                const existingItem = this.actor.items.find(i => i.type === itemData.type && i.name === itemData.name);
                if (existingItem) {
                    const addQty = itemData.system.quantity || 1;
                    const newQty = (existingItem.system.quantity || 0) + addQty;
                    await existingItem.update({ "system.quantity": newQty });

                    // 删除源物品
                    if (data.uuid && data.containerUuid) {
                        const itemId = data.uuid.split(".").pop();
                        await xjzlSocket.executeAsGM("deleteEmbedded", data.containerUuid, "Item", [itemId]);
                        ui.notifications.info(`已堆叠: ${itemData.name}`);
                    }
                    return false; // 结束，不往下走
                }
            }

            // 3. 创建新物品
            const createdItems = await this.actor.createEmbeddedDocuments("Item", [itemData]);

            // 4. 删源
            if (createdItems && createdItems.length > 0 && data.uuid && data.containerUuid) {
                const itemId = data.uuid.split(".").pop();
                try {
                    await xjzlSocket.executeAsGM("deleteEmbedded", data.containerUuid, "Item", [itemId]);
                    ui.notifications.info(`已拿取: ${itemData.name}`);
                } catch (err) { console.error(err); }
            }

            // 直接返回，不让代码往下执行到 super._onDropItem
            return createdItems;
        }

        // 2. 加载完整数据
        // 这一步是异步的，但因为是在 _onDropItem 里，这里的等待是安全的，不会阻塞外层事件。
        const itemData = await Item.implementation.fromDropData(data);
        if (!itemData) return false;

        // =====================================================
        // 逻辑 A. 互斥替换逻辑 (背景 & 性格)
        // =====================================================
        const singletonTypes = ["background", "personality"];
        if (singletonTypes.includes(itemData.type)) {
            // 获取已存在的同类物品
            const existingItems = this.actor.itemTypes[itemData.type];

            if (existingItems && existingItems.length > 0) {
                // 如果拖进来的是自己 (同一个 UUID)，什么都不做
                if (existingItems.some(i => i.uuid === itemData.uuid)) return false;

                // 核心：删除旧的
                const idsToDelete = existingItems.map(i => i.id);
                await this.actor.deleteEmbeddedDocuments("Item", idsToDelete);

                // 可选：提示用户
                // ui.notifications.info(`已替换新的${game.i18n.localize("TYPES.Item." + itemData.type)}`);
            }
            // 逻辑继续向下，交给 super._onDropItem 去创建新的
            return super._onDropItem(event, data);
        }

        // =====================================================
        // 逻辑 B. 堆叠逻辑 (消耗品/材料)
        // =====================================================
        const stackableTypes = ["consumable", "misc", "manual"];
        if (stackableTypes.includes(itemData.type)) {
            // 查找是否已存在同名同类物品
            const existingItem = this.actor.items.find(i => i.type === itemData.type && i.name === itemData.name);

            if (existingItem) {
                // 计算新数量 (默认加1，如果拖拽数据里有quantity则加quantity)
                const addQty = itemData.system.quantity || 1;
                const newQty = (existingItem.system.quantity || 0) + addQty;

                // 更新现有物品
                await existingItem.update({ "system.quantity": newQty });

                // 【关键】返回 false 阻断默认创建，否则会多出一个新物品
                return false;
            }
        }

        // =====================================================
        // 逻辑 C. 默认逻辑 (创建新物品)
        // =====================================================
        // 如果上面都没拦截，就执行 Foundry 默认的创建流程
        const created = await super._onDropItem(event, data);

        // 新拖入的武学默认排到列表最下方
        // 原因：武学拖拽排序会把 sort 压缩成 0,1,2...，而 Foundry 新建物品默认 sort=0，
        // 若不补 sort 会导致新书跑到顶部。这里把新书 sort 补到当前最大值之后。
        if (created) {
            const createdArr = Array.isArray(created) ? created : [created];
            if (createdArr.length > 0 && createdArr[0].type === "wuxue") {
                const createdIds = new Set(createdArr.map(doc => doc.id));
                const maxSort = this.actor.itemTypes.wuxue.reduce(
                    (mx, item) => (createdIds.has(item.id) ? mx : Math.max(mx, Number(item.sort) || 0)),
                    0
                );
                await this.actor.updateEmbeddedDocuments("Item",
                    createdArr.map((doc, i) => ({ _id: doc.id, sort: maxSort + i + 1 }))
                );
            }
        }

        return created;
    }

    /**
     * 处理拖拽开始，打包数据
     */
    _onDragStart(event) {
        const el = event.currentTarget;

        // 武学分组不阻止冒泡：让 Foundry DragDrop 也能处理，保证兼容性
        // 其他元素阻止冒泡：避免触发父级 .wuxue-group 的拖拽逻辑
        if (!el.classList.contains("wuxue-group")) {
            event.stopPropagation();
        }
        const itemId = el.dataset.itemId;

        // 非物品卡片由核心生成对应文档的拖拽数据。
        if (!itemId) return super._onDragStart(event);

        const item = this.actor.items.get(itemId);
        if (!item) return;

        // 2. 构建标准 Foundry 拖拽数据
        const dragData = {
            type: "Item",       // 必须是 "Item"
            uuid: item.uuid,    // 核心功能（复制/宏）全靠这个 UUID
            data: item.toObject() // 兼容性数据，以防某些模块需要完整数据
        };

        // 3. 特殊处理：如果是招式 (Move)
        // 我们在数据里夹带私货 moveId，这样主程序的 Hook 就能识别它是招式而不是书
        if (el.dataset.moveId) {
            dragData.moveId = el.dataset.moveId;
            dragData.name = el.dataset.name || item.name; // 用于宏的名字
        }

        // 4. 将数据写入浏览器事件
        event.dataTransfer.setData("text/plain", JSON.stringify(dragData));

        const iconImg = el.querySelector("img"); // 尝试在卡片里找图片元素
        if (iconImg) {
            // 设置拖拽图像：图像元素, X偏移, Y偏移
            // 25, 25 意味着鼠标指针位于图标中心
            event.dataTransfer.setDragImage(iconImg, 25, 25);
        }

        // 5. 排序模式：先记录未变形布局，再让源项进入 ghost 态。
        if (el.classList.contains("wuxue-group") && this._isSorting) {
            const wuxueList = el.closest(".wuxue-list");
            if (wuxueList) {
                // 搜索可能暂时隐藏部分秘籍；排序快照只纳入实际可见的行，
                // 避免 display:none 的零尺寸元素干扰落点判定与让位动画。
                const groups = [...wuxueList.querySelectorAll(".wuxue-group:not([hidden])")];
                const listStyle = getComputedStyle(wuxueList);
                const gap = Number.parseFloat(listStyle.rowGap || listStyle.gap) || 0;
                const listRect = wuxueList.getBoundingClientRect();
                const entries = groups.map(group => {
                    const rect = group.getBoundingClientRect();
                    return { group, center: rect.top - listRect.top + wuxueList.scrollTop + rect.height / 2, height: rect.height };
                });
                const sourceEntry = entries.find(entry => entry.group === el);
                this._wuxueDragSnapshot = {
                    list: wuxueList,
                    source: el,
                    sourceIndex: groups.indexOf(el),
                    entries
                };
                wuxueList.style.setProperty("--xjzl-sort-shift", `${(sourceEntry?.height || 59) + gap}px`);
            }
            el.classList.add("xjzl-drag-ghost");
        }
    }

    /* -------------------------------------------- */
    /*  武学拖拽视觉反馈 (事件委托, 轻量 DOM 操作)     */
    /* -------------------------------------------- */

    /**
     * 拖拽悬停：计算落点位置并渲染指示器
     * 使用稳定的中线阈值，避免拖拽反馈改变布局后反复穿越落点。
     */
    _onWuxueDragOver(event) {
        event.preventDefault();
        if (!this._isSorting) return;

        const wuxueList = event.currentTarget;
        if (this._wuxueDragSnapshot?.source) this._wuxueDragSnapshot.source.classList.add("xjzl-drag-ghost");

        // 始终基于拖拽开始时记录的静态位置找落点；让位动画不会反过来改变判定区域。
        const targetEl = this._findClosestWuxueGroup(wuxueList, event.clientY);
        if (!targetEl) return;

        const snapshot = this._wuxueDragSnapshot?.list === wuxueList ? this._wuxueDragSnapshot : null;
        const targetEntry = snapshot?.entries.find(entry => entry.group === targetEl);
        const pointerY = (() => {
            const listRect = wuxueList.getBoundingClientRect();
            return event.clientY - listRect.top + wuxueList.scrollTop;
        })();
        const targetCenter = targetEntry?.center ?? (() => {
            const box = targetEl.getBoundingClientRect();
            const listRect = wuxueList.getBoundingClientRect();
            return box.top - listRect.top + wuxueList.scrollTop + box.height * 0.5;
        })();
        const insertBefore = pointerY < targetCenter;
        const marker = insertBefore ? "xjzl-drop-before" : "xjzl-drop-after";

        if (wuxueList.dataset.xjzlDropItemId !== targetEl.dataset.itemId || wuxueList.dataset.xjzlDropPosition !== (insertBefore ? "before" : "after")) {
            wuxueList.querySelectorAll(".xjzl-drop-before, .xjzl-drop-after, .xjzl-drag-shift-up, .xjzl-drag-shift-down").forEach(group => {
                group.classList.remove("xjzl-drop-before", "xjzl-drop-after", "xjzl-drag-shift-up", "xjzl-drag-shift-down");
            });
            targetEl.classList.add(marker);
            wuxueList.dataset.xjzlDropItemId = targetEl.dataset.itemId || "";
            wuxueList.dataset.xjzlDropPosition = insertBefore ? "before" : "after";

            // 恢复原先的自动让位感，但只移动源项与落点之间的条目。
            const groups = [...wuxueList.querySelectorAll(".wuxue-group:not([hidden])")];
            const sourceIndex = snapshot?.sourceIndex ?? groups.findIndex(group => group.classList.contains("xjzl-drag-ghost"));
            const targetIndex = groups.indexOf(targetEl);
            const insertionIndex = targetIndex + (insertBefore ? 0 : 1);
            if (sourceIndex >= 0) {
                if (insertionIndex <= sourceIndex) {
                    for (let index = insertionIndex; index < sourceIndex; index++) groups[index]?.classList.add("xjzl-drag-shift-down");
                } else if (insertionIndex > sourceIndex + 1) {
                    for (let index = sourceIndex + 1; index < insertionIndex; index++) groups[index]?.classList.add("xjzl-drag-shift-up");
                }
            }
        }

    }

    /**
     * 按鼠标 Y 坐标找最近的武学分组（用于间隙吸附）
     * 无视 ghost 项，按垂直中心点距离排序
     */
    _findClosestWuxueGroup(wuxueList, mouseY) {
        const snapshot = this._wuxueDragSnapshot?.list === wuxueList ? this._wuxueDragSnapshot : null;
        if (snapshot) {
            const listRect = wuxueList.getBoundingClientRect();
            const pointerY = mouseY - listRect.top + wuxueList.scrollTop;
            let closestEntry = null;
            let minDistance = Infinity;
            for (const entry of snapshot.entries) {
                if (entry.group === snapshot.source) continue;
                const distance = Math.abs(pointerY - entry.center);
                if (distance < minDistance) {
                    minDistance = distance;
                    closestEntry = entry;
                }
            }
            return closestEntry?.group || null;
        }

        const groups = [...wuxueList.querySelectorAll(".wuxue-group:not([hidden])")];
        let closest = null;
        let minDist = Infinity;
        for (const g of groups) {
            if (g.classList.contains("xjzl-drag-ghost")) continue;
            const box = g.getBoundingClientRect();
            const center = box.top + box.height / 2;
            const dist = Math.abs(mouseY - center);
            if (dist < minDist) {
                minDist = dist;
                closest = g;
            }
        }
        return closest;
    }

    /**
     * 拖拽离开某个武学项：清除该项上的指示器
     * 注意过滤子元素间的 dragleave 事件（经典坑）
     */
    _onWuxueDragLeave(event) {
        if (!this._isSorting) return;
        const wuxueList = event.currentTarget;
        if (event.relatedTarget && wuxueList.contains(event.relatedTarget)) return;
        const rect = wuxueList.getBoundingClientRect();
        const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
        if (!inside) this._clearDragVisuals();
    }

    /**
     * 拖拽结束（兜底清理）：移除所有拖拽视觉状态
     */
    _onWuxueDragEnd(_event) {
        this._clearDragVisuals();
        this._wuxueDragSnapshot = null;
    }

    /**
     * 清除所有拖拽相关 CSS 类
     */
    _clearDragVisuals() {
        const html = this.element;
        if (!html) return;
        html.querySelectorAll(".xjzl-drag-ghost, .xjzl-drop-before, .xjzl-drop-after, .xjzl-drag-shift-up, .xjzl-drag-shift-down").forEach(el => {
            el.classList.remove("xjzl-drag-ghost", "xjzl-drop-before", "xjzl-drop-after", "xjzl-drag-shift-up", "xjzl-drag-shift-down");
        });
        html.querySelectorAll(".wuxue-list").forEach(list => {
            delete list.dataset.xjzlDropItemId;
            delete list.dataset.xjzlDropPosition;
            list.style.removeProperty("--xjzl-sort-shift");
        });
    }

    /* -------------------------------------------- */
    /*  辅助方法 (Helpers)                          */
    /* -------------------------------------------- */

    /**
     * 核心交互：通用修炼/散功弹窗构建器
     * @param {Object} params - 配置参数
     */
    async _promptInvest({
        title,
        mode = "invest",
        currentInvested,
        maxXP,
        poolGeneral = 0,
        poolSpecific = 0,
        breakdown = { general: 0, specific: 0 }
    }) {
        const isInvest = mode === "invest";
        const remainingXP = Math.max(0, maxXP - currentInvested);
        const isComplete = isInvest && remainingXP <= 0;
        const targetLabel = isComplete ? "修炼已圆满" : (isInvest ? "距离圆满还需" : "可取回总额");
        const targetValue = isInvest ? remainingXP : currentInvested;
        const confirmIcon = isInvest ? "fas fa-arrow-up" : "fas fa-undo";
        const confirmLabel = isComplete ? "已圆满" : (isInvest ? "投入" : "取回");
        const fieldId = foundry.utils.randomID(8);

        const content = `
        <div class="xjzl-invest-dialog">
            <div class="invest-hero">
                <div class="invest-kicker"><span><i class="fas fa-yin-yang"></i> ${isInvest ? "修炼进度" : "修为回溯"}</span><span class="invest-state ${isComplete ? "is-complete" : ""}">${isComplete ? "已圆满" : (isInvest ? "可继续投入" : "可取回")}</span></div>
                <div class="invest-summary">
                    <div class="invest-target"><span>${targetLabel}</span><strong>${targetValue}</strong><em>点修为</em><div class="invest-target-rule" aria-hidden="true"></div></div>
                    <div class="invest-pools">
                        ${isInvest ? `
                            <div class="invest-pool pool-general"><span><i class="fas fa-circle"></i> 通用修为</span><strong>${poolGeneral}</strong><small>可自由分配</small></div>
                            <div class="invest-pool pool-specific"><span><i class="fas fa-star"></i> 专属修为</span><strong>${poolSpecific}</strong><small>优先投入</small></div>
                        ` : `
                            <div class="invest-pool pool-general"><span><i class="fas fa-circle"></i> 通用修为</span><strong>${breakdown.general}</strong><small>可返还</small></div>
                            <div class="invest-pool pool-specific"><span><i class="fas fa-star"></i> 专属修为</span><strong>${breakdown.specific}</strong><small>优先返还</small></div>
                        `}
                    </div>
                </div>
            </div>

            <form class="invest-form">
                <div class="invest-mode-block">
                    <span class="invest-field-label">分配方式</span>
                    <div class="invest-mode-switch">
                        <label class="invest-mode-option">
                            <input type="radio" name="mode" value="auto" checked>
                            <span><i class="fas fa-wand-magic-sparkles"></i> 自动分配</span>
                        </label>
                        <label class="invest-mode-option">
                            <input type="radio" name="mode" value="manual">
                            <span><i class="fas fa-sliders"></i> 手动分配</span>
                        </label>
                    </div>
                </div>

                <div class="auto-mode-container">
                    <label class="invest-field-label" for="xjzl-invest-total-${fieldId}">
                        <span>${isInvest ? "投入总数" : "取回总数"}</span><small>${isInvest ? "优先扣除专属修为" : "优先取回通用修为"}</small>
                    </label>
                    <div class="invest-number-field"><input id="xjzl-invest-total-${fieldId}" type="number" name="totalAmount" value="${targetValue}" autofocus class="xjzl-input"/><span>修为</span></div>
                </div>

                <div class="manual-mode-container" style="display:none;">
                    <div class="invest-manual-grid">
                        <div class="invest-manual-field">
                            <label class="invest-field-label" for="xjzl-invest-general-${fieldId}">通用部分</label>
                            <div class="invest-number-field"><input id="xjzl-invest-general-${fieldId}" type="number" name="manualGeneral" value="0" class="xjzl-input"/><span>修为</span></div>
                        </div>
                        <div class="invest-manual-field is-specific">
                            <label class="invest-field-label" for="xjzl-invest-specific-${fieldId}">专属部分</label>
                            <div class="invest-number-field"><input id="xjzl-invest-specific-${fieldId}" type="number" name="manualSpecific" value="0" class="xjzl-input"/><span>修为</span></div>
                        </div>
                    </div>
                </div>
                <p class="invest-form-hint"><i class="fas fa-info-circle"></i> ${isInvest ? "自动分配会优先消耗专属修为，再使用通用修为。" : "自动取回会优先返还通用修为，再返还专属修为。"}</p>
            </form>
        </div>
      `;

        return foundry.applications.api.DialogV2.prompt({
            window: { title: title, icon: confirmIcon },
            content: content,

            // 参数只有一个 event，DOM 元素是 event.target
            render: (event) => {
                const html = event.target.element; // 获取弹窗的根 DOM 元素
                html.classList.add("xjzl-invest-window");

                const autoDiv = html.querySelector(".auto-mode-container");
                const manualDiv = html.querySelector(".manual-mode-container");
                const radios = html.querySelectorAll('input[name="mode"]');

                // 定义切换逻辑
                const toggleMode = () => {
                    // 注意：这里需要再次在 html 里查找选中的元素
                    const selectedInput = html.querySelector('input[name="mode"]:checked');
                    if (!selectedInput) return;

                    const selected = selectedInput.value;

                    if (selected === "auto") {
                        autoDiv.style.display = "block";
                        manualDiv.style.display = "none";
                        autoDiv.querySelector("input")?.focus();
                    } else {
                        autoDiv.style.display = "none";
                        manualDiv.style.display = "block"; // 或 grid
                        manualDiv.querySelector("input")?.focus();
                    }
                };

                // 绑定监听
                radios.forEach(radio => {
                    radio.addEventListener("change", toggleMode);
                });

                // 初始化
                toggleMode();
            },

            ok: {
                label: confirmLabel,
                icon: confirmIcon,
                callback: (event, button) => {
                    if (isComplete) return null;
                    const form = button.closest(".window-content")?.querySelector("form") || button.form;
                    if (!form) return null;

                    const formData = new FormData(form);
                    const inputMode = formData.get("mode");

                    if (inputMode === "auto") {
                        const val = parseInt(formData.get("totalAmount"));
                        return isNaN(val) ? null : val;
                    } else {
                        const g = parseInt(formData.get("manualGeneral")) || 0;
                        const s = parseInt(formData.get("manualSpecific")) || 0;
                        if (g === 0 && s === 0) return null;
                        return { general: g, specific: s };
                    }
                }
            },
            rejectClose: false
        });
    }

    /* -------------------------------------------- */
    /*  交互 Actions                                */
    /* -------------------------------------------- */

    // --- 物品管理 ---

    async _onEditItem(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (item) item.sheet.render(true);
    }

    async _onDeleteItem(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (!item) return;
        const confirm = await foundry.applications.api.DialogV2.confirm({
            window: { title: "删除物品" },
            content: `<p>确定要删除 <b>${item.name}</b> 吗？</p>`,
            rejectClose: false
        });
        if (confirm) await item.delete();
    }

    async _onCreateItem(event, target) {
        const type = target.dataset.type;
        await Item.create({ name: `新${type}`, type: type }, { parent: this.document });
    }

    // --- 物品功能 (委托给 Item) ---

    async _onToggleNeigong(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (item) item.toggleNeigong();
    }

    async _onToggleEquip(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (!item) return;

        // 卸下直接执行
        if (item.system.equipped) return item.toggleEquip();

        // 装备奇珍需要选穴位
        if (item.type === "qizhen") {
            const availableSlots = this.actor.getAvailableAcupoints(); // 逻辑在 Actor
            if (availableSlots.length === 0) return ui.notifications.warn("没有可用的已打通穴位。");

            const content = `
            <div class="form-group">
                <label>选择放入穴位:</label>
                <div class="form-fields">
                    <select name="acupoint" style="width: 100%; min-width: 250px; height: 30px; font-size: 1.1em;">
                        ${availableSlots.map(slot => `<option value="${slot.key}">${slot.label}</option>`).join("")}
                    </select>
                </div>
            </div>`;

            const acupoint = await foundry.applications.api.DialogV2.prompt({
                window: { title: `装备: ${item.name}`, icon: "fas fa-gem" },
                content: content,
                ok: { label: "放入", callback: (event, button) => new FormData(button.form).get("acupoint") }
            });

            if (acupoint) item.toggleEquip(acupoint);
        } else {
            // 普通装备
            item.toggleEquip();
        }
    }

    async _onUseConsumable(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (item) item.use();
    }

    async _onReadManual(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (item) item.use();
    }

    /**
     * 点击触发检定 (属性、技能、技艺)
     */
    async _onRollAttribute(event, target) {
        event.preventDefault();
        const key = target.dataset.key;
        if (!key) return;

        // 调用 Actor 的核心检定方法
        await this.document.rollAttributeTest(key);
    }
    // --- 修炼系统 (使用 _promptInvest 简化) ---

    /**
   * 内功修炼
   */
    async _onInvestXP(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (!item) return;

        // 准备参数
        const maxXP = item.system.progressData.absoluteMax;

        const result = await this._promptInvest({
            title: `修炼: ${item.name}`,
            mode: "invest",
            currentInvested: item.system.xpInvested,
            maxXP: maxXP,
            poolGeneral: this.document.system.cultivation.general,
            poolSpecific: this.document.system.cultivation.neigong || 0
        });

        if (result !== null) await item.investNeigong(result);
    }

    /**
     * 内功散功
     */
    async _onRefundXP(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (!item) return;

        const result = await this._promptInvest({
            title: `散功: ${item.name}`,
            mode: "refund",
            currentInvested: item.system.xpInvested,
            // 散功不需要 maxXP，但需要 breakdown
            breakdown: item.system.sourceBreakdown || { general: 0, specific: 0 }
        });

        if (result !== null) await item.refundNeigong(result);
    }

    /**
     * 招式修炼
     */
    async _onInvestMoveXP(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        const moveId = target.dataset.moveId;
        if (!item) return;
        const move = item.system.moves.find(m => m.id === moveId);
        if (!move) return;

        // 注意：move.progress.absoluteMax 是我们在 DataModel 里算好的
        const result = await this._promptInvest({
            title: `修炼招式: ${move.name}`,
            mode: "invest",
            currentInvested: move.xpInvested,
            maxXP: move.progress.absoluteMax,
            poolGeneral: this.document.system.cultivation.general,
            poolSpecific: this.document.system.cultivation.wuxue || 0
        });

        if (result !== null) await item.investMove(move.id, result);
    }

    /**
     * 招式散功
     */
    async _onRefundMoveXP(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        const moveId = target.dataset.moveId;
        if (!item) return;
        const move = item.system.moves.find(m => m.id === moveId);
        if (!move) return;

        const result = await this._promptInvest({
            title: `散功: ${move.name}`,
            mode: "refund",
            currentInvested: move.xpInvested,
            breakdown: move.sourceBreakdown || { general: 0, specific: 0 }
        });

        if (result !== null) await item.refundMove(move.id, result);
    }

    /**
     * 技艺书修炼 (按篇章投入，篇章可任选)
     */
    async _onInvestArtXP(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        const chapterId = target.dataset.chapterId;
        if (!item || !chapterId) return;
        const chapter = item.system.chapters.find(c => c.id === chapterId);
        if (!chapter) return;

        // 篇章上限由 DataModel 折算消耗系数后算好 (chapter.progress.max)，此处无需重复公式
        const result = await this._promptInvest({
            title: `研读: ${chapter.name}`,
            mode: "invest",
            currentInvested: chapter.xpInvested,
            maxXP: chapter.progress.max,
            poolGeneral: this.document.system.cultivation.general,
            poolSpecific: this.document.system.cultivation.arts || 0 // 传入技艺专属池
        });

        if (result !== null) {
            // 调用 Item 中的标准方法
            await item.investArt(chapter.id, result);
        }
    }

    /**
     * 技艺书回退 (按篇章返还)
     */
    async _onRefundArtXP(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        const chapterId = target.dataset.chapterId;
        if (!item || !chapterId) return;
        const chapter = item.system.chapters.find(c => c.id === chapterId);
        if (!chapter) return;

        const result = await this._promptInvest({
            title: `返还: ${chapter.name}`,
            mode: "refund",
            currentInvested: chapter.xpInvested,
            // 传入该篇章的 breakdown 供弹窗校验上限
            breakdown: chapter.sourceBreakdown || { general: 0, specific: 0 }
        });

        if (result !== null) {
            // 调用 Item 中的标准方法
            await item.refundArt(chapter.id, result);
        }
    }

    /**
     * 经脉突破尝试
     */
    async _onInvestJingmaiXP(event, target) {
        event.preventDefault();
        event.stopPropagation();

        const key = target?.dataset?.jingmaiKey;
        if (!key) return;

        await this.document.investJingmai(key);
    }

    /**
     * 经脉回退（只用于意外点错的情况）
     */
    async _onRefundJingmaiXP(event, target) {
        event.preventDefault();
        event.stopPropagation();

        const key = target?.dataset?.jingmaiKey;
        if (!key) return;

        await this.document.refundJingmai(key);
    }


    // --- 其他 ---

    async _onToggleSubTab(event, target) {
        const next = target.dataset.target;
        if (!["neigong", "wuxue", "arts", "traits"].includes(next)) return;
        this._cultivationSubTab = next;
        this.render();
    }

    /**
     * 修为工作区目录选中：只改变当前界面焦点，物品名称/图标仍由 editItem 打开编辑器。
     */
    _onSelectCultivationEntry(event, target) {
        event.preventDefault();
        event.stopPropagation();
        const category = target.dataset.category;
        const itemId = target.dataset.itemId;
        if (!category || !itemId) return;

        if (!this._cultivationSelection || typeof this._cultivationSelection !== "object") {
            this._cultivationSelection = {};
        }
        this._cultivationSelection[category] = itemId;
        this._cultivationSubTab = category;
        this.render();
    }

    _onClearCultivationSearch(event, target) {
        event.preventDefault();
        this._cultivationSearchTerm = "";
        const input = this.element?.querySelector(".cultivation-search-input");
        if (input) input.value = "";
        this._onSearchCultivation({ target: input || { value: "" } }, input || { value: "" });
        target?.remove();
    }

    async _onRollMove(event, target) {
        event.preventDefault();

        const itemId = target.dataset.itemId;
        const moveId = target.dataset.moveId;

        // 1. 获取物品
        const item = this.document.items.get(itemId);
        if (!item) return;

        // 2. 调用 Item 的核心 Roll 方法
        // Item 会负责：资源检查 -> 脚本执行 -> 伤害计算 -> 发送聊天卡片
        await item.roll(moveId);
    }

    async _onDeleteEffect(event, target) {
        return onDeleteEffect(this, event, target);
    }

    async _onOpenStatusPicker(event, target) {
        event.preventDefault();
        EffectSelectionDialog.openForActor(this.document);
    }

    _onOpenCounters(event) {
        event.preventDefault();
        openCounterManagerForActor(this.document);
    }

    _activateEffectRibbonScroll(row) {
        if (!row || row.dataset.xjzlRibbonScrollBound) return;
        row.dataset.xjzlRibbonScrollBound = "true";

        let pointerX = 0;
        let frameId = null;
        let lastFrameTime = 0;
        let isHovering = false;
        let autoDirection = 1;
        let resizeObserver = null;
        const edgeSize = 86;
        const autoSpeed = 44;
        const maxManualSpeed = 620;

        const hasOverflow = () => row.scrollWidth > row.clientWidth + 2;

        const start = () => {
            if (!frameId) frameId = requestAnimationFrame(tick);
        };

        const stop = () => {
            if (frameId) cancelAnimationFrame(frameId);
            frameId = null;
            lastFrameTime = 0;
        };

        const tick = (time) => {
            if (!row.isConnected) {
                resizeObserver?.disconnect();
                frameId = null;
                lastFrameTime = 0;
                return;
            }

            if (!hasOverflow()) {
                frameId = null;
                lastFrameTime = 0;
                return;
            }

            const dt = lastFrameTime ? Math.min(48, time - lastFrameTime) / 1000 : 0.016;
            lastFrameTime = time;
            const maxScroll = row.scrollWidth - row.clientWidth;
            const rect = row.getBoundingClientRect();
            let speed = isHovering ? 0 : autoSpeed * autoDirection;

            if (isHovering) {
                if (pointerX < rect.left + edgeSize) {
                    speed = -maxManualSpeed * (1 - Math.max(0, pointerX - rect.left) / edgeSize);
                } else if (pointerX > rect.right - edgeSize) {
                    speed = maxManualSpeed * (1 - Math.max(0, rect.right - pointerX) / edgeSize);
                }
            }

            if (speed) {
                row.scrollLeft += speed * dt;
                if (!isHovering) {
                    if (row.scrollLeft >= maxScroll - 1) autoDirection = -1;
                    else if (row.scrollLeft <= 1) autoDirection = 1;
                }
            }

            frameId = requestAnimationFrame(tick);
        };

        row.addEventListener("mouseenter", (event) => {
            isHovering = true;
            pointerX = event.clientX;
            start();
        });

        row.addEventListener("mousemove", (event) => {
            pointerX = event.clientX;
        });

        row.addEventListener("mouseleave", () => {
            isHovering = false;
            start();
        });

        row.addEventListener("wheel", (event) => {
            if (!hasOverflow()) return;
            const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            if (!delta) return;
            row.scrollLeft += delta;
            event.preventDefault();
        }, { passive: false });

        const ensureStarted = () => {
            if (hasOverflow()) start();
            else stop();
        };

        row.querySelectorAll("img").forEach(img => {
            if (!img.complete) img.addEventListener("load", ensureStarted, { once: true });
        });

        const ResizeObserverClass = globalThis.ResizeObserver;
        if (ResizeObserverClass) {
            resizeObserver = new ResizeObserverClass(ensureStarted);
            resizeObserver.observe(row);
        }

        for (const delay of [0, 80, 240, 600]) setTimeout(ensureStarted, delay);
    }

    /**
     * 触发普通攻击
     */
    async _onRollBasicAttack(event, target) {
        event.preventDefault();
        // 直接调用 Actor 中写好的方法
        await this.document.rollBasicAttack();
    }

    /**
     * 触发趁虚而入
     */
    async _onRollOpportunityAttack(event, target) {
        event.preventDefault();
        await this.document.rollBasicAttack({ mode: "opportunity" });
    }

    /**
     * 解除当前架招
     */
    async _onStopStance(event, target) {
        event.preventDefault();
        // 调用 Actor 的方法
        await this.document.stopStance();
    }

    /* -------------------------------------------- */
    /*  濒死与死亡交互 (Death & Dying)               */
    /* -------------------------------------------- */

    /**
     * 主动投掷残疾表
     */
    async _onRollDisability(event, target) {
        event.preventDefault();
        // 调用 utils 中的函数
        await rollDisabilityTable(this.actor);
    }

    /**
     * 主动投掷生死一念
     */
    async _onRollDeathSave(event, target) {
        event.preventDefault();
        // 复用 ChatCardManager 中的静态逻辑，保证判定规则(>10活)一致
        await ChatCardManager._rollDeathSave(this.actor);
    }

    /**
     * 查询残疾表 (打开弹窗)
     */
    async _onQueryDisability(event, target) {
        event.preventDefault();
        await promptDisabilityQuery();
    }

    /* -------------------------------------------- */
    /*  聊天卡片交互 (Chat Integration)             */
    /* -------------------------------------------- */

    /**
     * 发送物品详情卡片
     * 需要 HTML: data-action="postItem" data-item-id="..."
     */
    async _onPostItem(event, target) {
        event.preventDefault();
        const itemId = target.dataset.itemId;
        const item = this.document.items.get(itemId);

        if (item) {
            await item.postToChat();
        }
    }

    /**
     * 发送招式详情卡片
     * 需要 HTML: data-action="postMove" data-item-id="..." data-move-id="..."
     */
    async _onPostMove(event, target) {
        event.preventDefault();
        // 需要同时获取 父物品ID 和 招式ID
        const itemId = target.dataset.itemId;
        const moveId = target.dataset.moveId;

        const item = this.document.items.get(itemId);
        if (item) {
            // 调用我们在 Item 类里刚写好的方法
            await item.postMoveToChat(moveId);
        }
    }

    /**
     * 简单的纯前端搜索过滤
     */
    _onSearchInventory(event, target) {
        event.preventDefault();
        const query = target.value.toLowerCase();

        // 保存搜索词（可选，如果希望切换 Tab 回来还在的话）
        // this._lastSearchTerm = query;

        const html = this.element;
        // 找到所有物品卡片
        const items = html.querySelectorAll(".item-grid-card");

        items.forEach(item => {
            // 找到名字元素
            const nameEl = item.querySelector(".item-name");
            if (!nameEl) return;

            const name = nameEl.innerText.toLowerCase();
            // 包含搜索词则显示，否则隐藏
            if (name.includes(query)) {
                item.style.display = "flex"; // 恢复为 Flex 布局
            } else {
                item.style.display = "none";
            }
        });
    }

    /**
     * 切换常用招式 (Pin)
     * HTML: <a data-action="togglePin" data-item-id="..." data-move-id="...">
     */
    async _onTogglePin(event, target) {
        const itemId = target.dataset.itemId;
        const moveId = target.dataset.moveId;

        // 视觉反馈 (可选，为了极速响应，可以先改 DOM class，再等后端更新)
        // target.classList.toggle("active"); 

        await this.document.togglePinnedMove(itemId, moveId);
    }

    /**
     * 手动管理修为 (XP Manager Dialog) - [最终样式修复版]
     * HTML: <a data-action="manageXP">
     */
    async _onManageXP(event, target) {
        new XJZLManageXPDialog({ actor: this.actor }).render(true);
    }

    /**
      * 打开或聚焦当前角色的审计日志窗口。
      */
    _onViewHistory(event, target) {
        // 首次渲染中的窗口也需要参与单例判断。
        if (XJZLAuditLog.focusActorWindow(this.document)) return;

        // 窗口清理和异常详情由 render 处理，此处提示用户打开失败。
        new XJZLAuditLog({ actor: this.document }).render(true).catch(() => {
            ui.notifications.error(game.i18n.localize("XJZL.History.OpenFailed"));
        });
    }
    /**
     * 修炼工作区即时搜索（内功、武学/招式、技艺书、特性）
     */
    _onSearchCultivation(_event, target) {
        const rawQuery = String(target?.value ?? "");
        const query = rawQuery.toLowerCase().trim();
        this._cultivationSearchTerm = rawQuery;
        const html = this.element;
        if (!html) return;

        const contains = (value) => String(value || "").toLowerCase().includes(query);
        const candidates = [
            { key: "neigong", items: this.document.itemTypes.neigong || [], match: item => contains(item.name) },
            { key: "wuxue", items: this.document.itemTypes.wuxue || [], match: item => contains(item.name) || (item.system.moves || []).some(move => contains(move.name)) },
            { key: "arts", items: this.document.itemTypes.art_book || [], match: item => contains(item.name) },
            { key: "traits", items: this.document.itemTypes.trait || [], match: item => contains(item.name) }
        ];

        // 工作区只渲染当前分类；搜索命中其他分类时自动切换卷签并定位首个结果。
        if (query) {
            const current = candidates.find(group => group.key === this._cultivationSubTab);
            const destination = current?.items.some(current.match)
                ? current
                : candidates.find(group => group.items.some(group.match));
            const selectedId = this._cultivationSelection?.[destination?.key];
            const selected = destination?.items.find(item => item.id === selectedId);
            const selectedMatches = selected ? destination.match(selected) : false;
            const firstMatch = destination?.items.find(destination.match);

            if (destination && firstMatch && (destination.key !== this._cultivationSubTab || !selectedMatches)) {
                if (!this._cultivationSelection || typeof this._cultivationSelection !== "object") this._cultivationSelection = {};
                this._cultivationSubTab = destination.key;
                this._cultivationSelection[destination.key] = firstMatch.id;
                this.render();
                return;
            }
        }

        const current = candidates.find(group => group.key === this._cultivationSubTab);
        const visibleIds = new Set((current?.items || []).filter(item => !query || current.match(item)).map(item => item.id));
        html.querySelectorAll(".directory-entry[data-category]").forEach(entry => {
            entry.hidden = query ? !visibleIds.has(entry.dataset.itemId) : false;
        });

        // 武学详情独立于目录，按当前秘籍名称或招式名称过滤招式行。
        if (this._cultivationSubTab === "wuxue") {
            const selectedWuxue = this.document.items.get(this._cultivationSelection?.wuxue);
            const bookMatches = !query || contains(selectedWuxue?.name);
            html.querySelectorAll(".workbench-moves-grid .move-record").forEach(move => {
                move.hidden = !bookMatches && !contains(move.dataset.name);
            });
        }
    }


    /**
     * 切换排序模式
     */
    _onToggleSort(event, target) {
        event.preventDefault();
        this._isSorting = !this._isSorting;
        this.render(); // 重绘界面以应用 draggable 属性
    }

    /**
     * 删除修炼物品 (内功/武学/技艺书) 并自动返还投入的修为
     */
    async _onDeleteCultivationItem(event, target) {
        event.preventDefault();
        const itemId = target.dataset.itemId;
        const item = this.document.items.get(itemId);
        if (!item) return;

        // 1. 计算待返还的修为统计 (总额与分池)
        let totalInvested = 0;
        let refundBreakdown = { general: 0, specific: 0 };
        let poolKey = "general"; // 默认只返还通用，特定类型会覆盖

        // 根据物品类型提取数据
        if (item.type === "neigong") {
            // --- 内功 ---
            totalInvested = item.system.xpInvested || 0;
            // 获取记录在 item 上的投入来源 (如果有的话)，否则全算通用或按比例估算
            const bd = item.system.sourceBreakdown || { general: totalInvested, specific: 0 };
            refundBreakdown = { general: bd.general, specific: bd.specific };
            poolKey = "neigong"; // 对应 system.cultivation.neigong

        } else if (item.type === "wuxue") {
            // --- 武学 (特殊：需要累加所有招式) ---
            poolKey = "wuxue"; // 对应 system.cultivation.wuxue
            const moves = item.system.moves || [];

            for (const move of moves) {
                const moveInvested = move.xpInvested || 0;
                if (moveInvested > 0) {
                    totalInvested += moveInvested;
                    // 累加每个招式的来源
                    const bd = move.sourceBreakdown || { general: moveInvested, specific: 0 };
                    refundBreakdown.general += (bd.general || 0);
                    refundBreakdown.specific += (bd.specific || 0);
                }
            }

        } else if (item.type === "art_book") {
            // --- 技艺书 ---
            totalInvested = item.system.xpInvested || 0;
            const bd = item.system.sourceBreakdown || { general: totalInvested, specific: 0 };
            refundBreakdown = { general: bd.general, specific: bd.specific };
            poolKey = "arts"; // 对应 system.cultivation.arts
        }

        // 2. 构建确认弹窗内容
        let content = `<div style="margin-bottom:10px;">确定要废弃并删除 <b>${item.name}</b> 吗？</div>`;

        if (totalInvested > 0) {
            content += `
            <div style="background:rgba(255,255,255,0.1); padding:10px; border-radius:4px; border:1px solid #555;">
                <div style="font-weight:bold; color:#ff4444; margin-bottom:5px;"><i class="fas fa-exclamation-triangle"></i> 散功警示</div>
                <div style="font-size:0.9em; color:#ccc; margin-bottom:8px;">
                    删除该条目将导致所有进度丢失，但已投入的修为将返还至丹田。
                </div>
                <ul style="list-style:none; padding:0; margin:0; font-family:Consolas;">
                    <li><i class="fas fa-undo"></i> 返还通用修为: <span style="color:#fff;">${refundBreakdown.general}</span></li>
                    <li><i class="fas fa-undo"></i> 返还专属修为: <span style="color:var(--xjzl-gold);">${refundBreakdown.specific}</span></li>
                </ul>
            </div>`;
        } else {
            content += `<div style="font-size:0.9em; color:#aaa;">该条目尚未投入修为，删除后不可恢复。</div>`;
        }

        // 3. 弹窗确认
        const confirm = await foundry.applications.api.DialogV2.confirm({
            window: { title: `废弃: ${item.name}`, icon: "fas fa-trash" },
            content: content,
            rejectClose: false,
            ok: { label: "废弃并返还", icon: "fas fa-trash" }
        });

        if (!confirm) return;

        // 4. 执行逻辑：更新 Actor 修为池 -> 删除物品
        if (totalInvested > 0) {
            // 获取当前 Actor 的修为数据
            const cult = foundry.utils.deepClone(this.document.system.cultivation);

            // 加回通用池
            cult.general = (cult.general || 0) + refundBreakdown.general;

            // 加回专属池 (如果有)
            if (poolKey && refundBreakdown.specific > 0) {
                cult[poolKey] = (cult[poolKey] || 0) + refundBreakdown.specific;
            }


            // 更新 Actor
            await this.document.update({ "system.cultivation": cult });

            ui.notifications.info(`已删除 ${item.name}，返还修为: ${totalInvested}`);
        } else {
            ui.notifications.info(`已删除 ${item.name}`);
        }

        // 最后删除物品
        await item.delete();
    }

    /**
     * 打开属性选择器
     */
    async _onOpenModifierPicker(event, target) {
        event.preventDefault();

        // 1. 获取索引
        const groupIndex = Number(target.dataset.groupIndex);
        const changeIndex = Number(target.dataset.changeIndex);

        // 2. 从 DOM 抓取当前可能未保存的数值 (防数据回滚逻辑)
        const row = target.closest(".change-row");
        // 注意：这里要对应你在 HBS 里写的 name
        const valInput = row.querySelector(`input[name="system.customModifiers.${groupIndex}.changes.${changeIndex}.value"]`);

        // 优先取输入框的实时值，取不到则回退到文档已有值
        // 注意：这里需要做一个深拷贝或者直接读取文档，防止引用问题
        const currentDocValue = this.document.system.customModifiers[groupIndex].changes[changeIndex].value;
        const currentValue = valInput ? Number(valInput.value) : (currentDocValue || 0);

        // 3. 打开选择器
        new XJZLModifierPicker({
            choices: getModifierChoices(), // 确保你的工具函数引入了
            selected: this.document.system.customModifiers[groupIndex].changes[changeIndex].key,
            callback: async (newKey) => {

                // 1. 深拷贝整个 customModifiers 数组
                // 这样我们就在操作一个普通的 JS 对象，没有任何 DataModel 的束缚
                const newModifiers = foundry.utils.deepClone(this.document.system.customModifiers);

                // 2. 修改目标项
                // 确保路径存在 (防卫性编程)
                if (newModifiers[groupIndex] && newModifiers[groupIndex].changes[changeIndex]) {
                    newModifiers[groupIndex].changes[changeIndex].key = newKey;
                    newModifiers[groupIndex].changes[changeIndex].value = currentValue;
                }

                // 3. 将整个数组写回
                // 这会覆盖旧数组，Foundry 会完美处理整个数组的验证，不会报 undefined
                await this.document.update({
                    "system.customModifiers": newModifiers
                });
            }
        }).render(true);
    }

    /**
 * 处理小憩按钮点击
 * @param {Event} event 
 */
    async _onShortRest(event) {
        event.preventDefault();
        // 直接调用 Actor 的逻辑
        await this.actor.shortRest();
    }

    /**
     * 处理休整按钮点击
     *包含确认弹窗逻辑
     * @param {Event} event 
     */
    async _onLongRest(event) {
        event.preventDefault();

        // 使用 foundry.applications.api.DialogV2
        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: {
                title: "确认休整",
                icon: "fas fa-bed"
            },
            content: `
                <p>休整将花费 <strong>四个时辰（8小时）</strong>。</p>
                <p>这将回复满气血与内力，重置小憩次数。</p>
                <p>确定要进行吗？</p>
            `,
            rejectClose: false, // 允许关闭
            modal: true         // 模态窗口，强制玩家聚焦
        });

        // 只有确认为 true 时才执行
        if (confirmed) {
            await this.actor.longRest();
        }
    }

    /**
     * 处理物品的购买与出售
     * @param {Event} event 
     * @param {HTMLElement} target 
     */
    async _onTradeItem(event, target) {
        event.preventDefault();
        const action = target.dataset.action; // "buyItem" 或 "sellItem"
        const isBuy = action === "buyItem";

        const item = this.document.items.get(target.dataset.itemId);
        if (!item) return;

        // 1. 获取基础数据
        const price = item.system.price || 0;
        const quantity = item.system.quantity || 1;
        const currentSilver = Number(this.document.system.resources.silver) || 0;

        // 2. 默认配置
        const defaultModifier = isBuy ? 1.0 : 0.5;
        const titleText = isBuy ? `支付: ${item.name}` : `出售: ${item.name}`;
        const confirmIcon = isBuy ? "fas fa-shopping-cart" : "fas fa-hand-holding-dollar";
        const confirmBtnLabel = isBuy ? "支付" : "出售并移除";

        // 3. 构建 HTML 内容
        const content = `
            <div class="trade-dialog-content" style="font-family: var(--font-primary); padding: 5px;">
                <div style="display:flex; justify-content:space-between; margin-bottom: 8px; border-bottom: 1px solid #444; padding-bottom: 4px;">
                    <label style="font-weight:bold;">单价</label>
                    <span style="font-family:Consolas;">${price}</span>
                </div>
                
                <div style="display:flex; justify-content:space-between; margin-bottom: 8px; border-bottom: 1px solid #444; padding-bottom: 4px;">
                    <label style="font-weight:bold;">数量</label>
                    <span style="font-family:Consolas;">x ${quantity}</span>
                </div>

                <div class="form-group" style="margin-bottom: 15px;">
                    <label style="display:block; margin-bottom:5px;">价格倍率 / 折扣</label>
                    <div class="form-fields">
                        <input type="number" name="modifier" value="${defaultModifier}" step="0.1" 
                               style="width:100%; text-align:right; background:rgba(0,0,0,0.3); border:1px solid #555; padding:4px; color:#fff;" autofocus/>
                    </div>
                    <p class="notes" style="font-size:0.8em; color:#aaa; margin-top:4px; text-align:right;">
                        ${isBuy ? "1.0 = 原价购买" : "0.5 = 半价出售"}
                    </p>
                </div>

                <div style="text-align: right; font-size: 1.3em; margin-top: 10px; padding-top:10px; border-top: 2px dashed #444;">
                    <label style="margin-right: 10px; font-size:0.8em; color:#ccc;">总金额:</label>
                    <span id="trade-total" style="color: ${isBuy ? '#e67e22' : '#2ecc71'}; font-weight:bold; font-family:Consolas;">
                        ${Math.floor(price * quantity * defaultModifier)}
                    </span>
                </div>
            </div>
        `;

        // 4. 使用DialogV2
        const result = await foundry.applications.api.DialogV2.wait({
            window: {
                title: titleText,
                icon: confirmIcon,
                resizable: false
            },
            content: content,
            buttons: [{
                action: "confirm",
                label: confirmBtnLabel,
                icon: confirmIcon,
                default: true,
                callback: (event, button) => {
                    // button 是 DOM 元素，向上寻找容器
                    const container = button.closest(".window-content");
                    const input = container.querySelector("input[name='modifier']");
                    return parseFloat(input.value) || 0;
                }
            }, {
                action: "cancel",
                label: "取消",
                icon: "fas fa-times",
                callback: () => null
            }],
            // 渲染回调：处理动态总价计算
            render: (event) => {
                const html = event.target.element;

                const input = html.querySelector("input[name='modifier']");
                const totalSpan = html.querySelector("#trade-total");

                if (!input || !totalSpan) return;

                // 定义计算函数
                const calc = () => {
                    const mod = parseFloat(input.value) || 0;
                    const total = Math.floor(price * quantity * mod);
                    totalSpan.textContent = total;
                };

                // 绑定输入事件
                input.addEventListener("input", calc);

                // 自动聚焦并选中
                input.focus();
                input.select();
            }
        });

        // 5. 如果用户取消
        if (result === null || result === undefined || typeof result !== "number") return;

        // 6. 执行交易逻辑
        const modifier = result;
        const totalCost = Math.floor(price * quantity * modifier);

        // 防止 NaN 导致后续崩溃
        if (isNaN(totalCost) || totalCost < 0) {
            return ui.notifications.error("交易金额异常，无法结算！");
        }


        // 防止负数 Bug
        if (totalCost < 0) {
            return ui.notifications.error("交易金额不能为负数！");
        }

        if (isBuy) {
            // --- 购买逻辑 ---
            if (currentSilver < totalCost) {
                return ui.notifications.warn(`银两不足！需要 ${totalCost}，你只有 ${currentSilver}。`);
            }
            // 扣钱
            await this.document.update({ "system.resources.silver": currentSilver - totalCost });
            ui.notifications.info(`已购买 ${item.name} (x${quantity})，花费 ${totalCost} 银两。`);
        } else {
            // --- 出售逻辑 ---
            // 1. 加钱
            await this.document.update({ "system.resources.silver": currentSilver + totalCost });
            // 2. 删物品
            await item.delete();

            ui.notifications.info(`已出售 ${item.name} (x${quantity})，获得 ${totalCost} 银两。`);
        }
    }

    /** 
     * 经脉栏显示切换
     */
    async _onToggleJingmaiAttemptMode(event) {
        event.preventDefault();

        // 1. 先切换内存中的状态变量
        this._jingmaiAttemptMode = !this._jingmaiAttemptMode;

        // 2. 找到经脉 Tab 的 DOM 元素
        const tab = this.element.querySelector('section.tab[data-tab="jingmai"]');
        if (!tab) return;

        // 3. 根据【状态】强制设置 CSS 类
        // 设置css而不是重绘性能更好
        tab.classList.toggle("attempt-mode", this._jingmaiAttemptMode);

        // 4. 切换按钮图标
        const btnIcon = event.currentTarget.querySelector("i");
        if (btnIcon) {
            if (this._jingmaiAttemptMode) {
                // 进入突破模式 -> 显示返回图标
                btnIcon.classList.remove("fa-right-left");
                btnIcon.classList.add("fa-rotate-left");
            } else {
                // 回到正常模式 -> 显示切换图标
                btnIcon.classList.remove("fa-rotate-left");
                btnIcon.classList.add("fa-right-left");
            }
        }
    }

    /**
     * 统一处理特效交互 (委托模式)
     * @param {Event} event
     * @param {Number} change 1(左键/增加) 或 -1(右键/减少)
     */
    async _onEffectAction(event, change) {
        return onEffectAction(this, event, change);
    }

    /**
     * [辅助] 修改特效持续时间弹窗
     * @param {ActiveEffect} effect
     */
    async _promptEffectDuration(effect) {
        return promptEffectDuration(this, effect);
    }
}
