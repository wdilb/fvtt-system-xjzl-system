import { normalizeCastAction } from "../utils/utils.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class ActionTracker extends HandlebarsApplicationMixin(ApplicationV2) {
    static instance = null;
    static currentActor = null;
    static currentToken = null; // 新增：记录当前Token
    static debouncedRefresh = null; // 新增：防抖函数
    static presentationOwner = null;

    /**
     * 返回启用时指定 Actor 的动作快照；关闭动作计数设置时不恢复计数逻辑。
     * @param {Actor} actor - 当前用户有权操作的角色
     * @returns {{major:boolean,minor:boolean,reaction:boolean,swift:boolean}|null}
     */
    static getActions(actor) {
        if (!game.settings.get("xjzl-system", "enableActionTracker") || !actor?.isOwner || actor.type === "container") return null;
        const stored = actor.getFlag("xjzl-system", "actions") || {};
        return Object.fromEntries(["major", "minor", "reaction", "swift"].map(key => [
            key, typeof stored[key] === "boolean" ? stored[key] : true
        ]));
    }

    /**
     * 按系统既有权限语义手动切换动作状态。
     * @param {Actor} actor - 当前用户有权操作的角色
     * @param {string} type - major、minor、reaction 或 swift
     * @param {boolean} available - 是否可用
     * @returns {Promise<{major:boolean,minor:boolean,reaction:boolean,swift:boolean}>} 更新后的动作快照
     */
    static async setAction(actor, type, available) {
        if (!game.settings.get("xjzl-system", "enableActionTracker")) throw new Error("XJZL | 动作计数器已关闭");
        if (!actor?.isOwner || actor.type === "container") throw new Error("XJZL | 当前用户无权修改该角色的动作");
        if (!["major", "minor", "reaction", "swift"].includes(type) || typeof available !== "boolean") {
            throw new TypeError("XJZL | 无效的动作状态参数");
        }
        await actor.setFlag("xjzl-system", `actions.${type}`, available);
        return this.getActions(actor);
    }

    /**
     * 将动作状态呈现交给一个客户端界面；释放时恢复系统原窗口。
     * @param {string|null} owner - 稳定的界面标识，传 null 释放
     * @returns {boolean} 是否接管成功
     */
    static setPresentationOwner(owner) {
        if (owner !== null && (typeof owner !== "string" || !owner.trim())) return false;
        if (this.presentationOwner === owner) return true;
        if (owner && (this.presentationOwner || !game.settings.get("xjzl-system", "enableActionTracker"))) return false;
        this.presentationOwner = owner;
        this.debouncedRefresh?.();
        return true;
    }

    static DEFAULT_OPTIONS = {
        id: "xjzl-action-tracker",
        classes: ["xjzl-action-tracker-window"], // 挂上专属的 class
        tag: "div",
        window: {
            title: "XJZL.UI.ActionTracker.Title",
            icon: "",
            minimizable: false,
            resizable: false,
            frame: true
        },
        position: {
            width: 200, // 宽度固定，高度自适应
            height: "auto",
            top: 150,
            left: 150
        }
    };

    static PARTS = {
        main: {
            template: "systems/xjzl-system/templates/apps/action-tracker.hbs"
        }
    };

    /**
     * 界面初始化与全局事件监听
     */
    static init() {
        this.instance = new ActionTracker();

        // 借鉴你的 PlayerHUD，创建 50ms 的防抖刷新
        this.debouncedRefresh = foundry.utils.debounce(() => this.refreshUI(), 50);

        // 1. 监听选中 Token 变化 (使用防抖)
        Hooks.on("controlToken", () => this.debouncedRefresh());
        Hooks.on("canvasReady", () => this.debouncedRefresh());

        // 2. 监听 Actor 数据变化 (使用防抖)
        Hooks.on("updateActor", (actor, changes) => {
            if (this.currentActor && actor.id === this.currentActor.id) {
                if (foundry.utils.hasProperty(changes, "flags.xjzl-system.actions")) {
                    this.debouncedRefresh();
                }
            }
        });

        // 3. 战斗回合更新重置
        Hooks.on("updateCombat", async (combat, changed, options, userId) => {
            if (!game.user.isGM) return;
            if (changed.turn !== undefined || changed.round !== undefined) {
                const combatant = combat.combatant;
                if (combatant?.actor) {
                    await ActionTracker.resetActions(combatant.actor);
                }
            }
        });

        // 4. 删除 Token (强制刷新)
        Hooks.on("deleteToken", () => this.debouncedRefresh());
    }

    /**
     * 刷新 UI 显示状态
     */
    static refreshUI() {
        if (this.presentationOwner) {
            this.currentToken = null;
            this.currentActor = null;
            this.instance?.close();
            return;
        }
        const controlled = canvas.tokens.controlled;
        // 规则：只选中一个Token，且玩家有权限
        if (controlled.length === 1 && this.getActions(controlled[0].actor)) {
            this.currentToken = controlled[0];
            this.currentActor = controlled[0].actor;

            // 缺省动作在读取时视为可用，单纯切换显示界面不写角色。
            // AppV2 的 render 会自动处理更新，不需要删 DOM
            this.instance.render({ force: true });
        } else {
            this.currentToken = null;
            this.currentActor = null;
            this.instance.close(); // 没选中或选中多个时关闭悬浮窗
        }
    }

    /**
     * 准备传递给模板的数据
     */
    async _prepareContext(options) {
        if (!ActionTracker.currentActor) return {};

        const actions = ActionTracker.getActions(ActionTracker.currentActor);

        return {
            // 优先使用 Token 名称，如果没有则降级使用 Actor 名称
            tokenName: ActionTracker.currentToken?.document?.name || ActionTracker.currentActor.name,
            actions: actions
        };
    }

    /**
     * 绑定点击事件 (玩家手动切换状态)
     */
    _attachPartListeners(partId, htmlElement, options) {
        super._attachPartListeners(partId, htmlElement, options);

        const buttons = htmlElement.querySelectorAll(".action-btn");
        buttons.forEach(btn => {
            btn.addEventListener("click", async (e) => {
                e.preventDefault();
                if (!ActionTracker.currentActor) return;

                const type = e.currentTarget.dataset.type;
                const actor = ActionTracker.currentActor;
                const actions = ActionTracker.getActions(actor);
                if (actions) await ActionTracker.setAction(actor, type, !actions[type]);
            });
        });
    }

    // ==========================================
    // 自动化辅助方法
    // ==========================================

    /**
     * 重置所有动作为可用
     */
    static async resetActions(actor) {
        if (!actor || actor.type === "container") return;
        await actor.setFlag("xjzl-system", "actions", {
            major: true, minor: true, reaction: true, swift: true
        });
    }

    /**
     * 根据招式类型自动消耗动作
     * @param {Actor} actor
     * @param {String} actionCostStrOrKey (如 "major" / "主要动作" / "free" / "无")
     */
    static async consumeAction(actor, actionCostStrOrKey) {
        if (!actor || actor.type === "container" || !actionCostStrOrKey) return;
        if (!game.settings.get("xjzl-system", "enableActionTracker")) return;

        const actionKey = normalizeCastAction(actionCostStrOrKey, null);
        if (!actionKey || actionKey === "free") return;

        const current = actor.getFlag("xjzl-system", "actions") || {
            major: true, minor: true, reaction: true, swift: true
        };
        const updates = { ...current };

        switch (actionKey) {
            case "major": updates.major = false; break;
            case "minor": updates.minor = false; break;
            case "reaction": updates.reaction = false; break;
            case "swift": updates.swift = false; break;
            case "charge":
                updates.major = false;
                updates.minor = false;
                break;
            case "full":
                updates.major = false;
                updates.minor = false;
                updates.reaction = false;
                updates.swift = false;
                break;
            default:
                return; // 匹配不上就不做处理
        }

        // 判断是否有权更新（玩家只能更新自己的，NPC需要GM权限）
        if (actor.isOwner) {
            await actor.setFlag("xjzl-system", "actions", updates);
        } else {
            // 如果你使用了 xjzlSocket 代理：
            // await xjzlSocket.executeAsGM("updateDocument", actor.uuid, { "flags.xjzl-system.actions": updates });
        }
    }
}
