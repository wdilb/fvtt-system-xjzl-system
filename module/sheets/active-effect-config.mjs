const { ActiveEffectConfig } = foundry.applications.sheets;
import { TRIGGER_CHOICES } from "../data/common.mjs";
import { normalizeImmunityRule } from "../utils/effect-immunity.mjs";
import { XJZLActiveEffect } from "../documents/active-effect.mjs";

/**
 * ActiveEffect 配置窗口：保留核心页签，并提供叠层、架招绑定和脚本配置。
 * PARTS/TABS 在子类中遮蔽父类，因此核心部件与页签必须完整声明。
 */
export class XJZLActiveEffectConfig extends ActiveEffectConfig {

    /** @type {ApplicationConfiguration} */
    static DEFAULT_OPTIONS = {
        // active-effect-config：核心 CSS 以该类为作用域写了本套模板的布局修正
        // （duration 页标签 flex 比例、changes 页间距等），子类换类名会全部失配
        classes: ["xjzl-config", "active-effect-config"],
        position: { width: 580, height: 720 },
        actions: {
            addScript: XJZLActiveEffectConfig.prototype._onAddScript,
            deleteScript: XJZLActiveEffectConfig.prototype._onDeleteScript,
            addImmunityRule: XJZLActiveEffectConfig.prototype._onAddImmunityRule,
            deleteImmunityRule: XJZLActiveEffectConfig.prototype._onDeleteImmunityRule,
            addImmunitySlug: XJZLActiveEffectConfig.prototype._onAddImmunitySlug
        }
    };

    /** @type {Record<string, HandlebarsTemplatePart>} */
    static PARTS = {
        header: { template: "templates/sheets/active-effect/header.hbs" },
        tabs: { template: "templates/generic/tab-navigation.hbs" },
        details: { template: "templates/sheets/active-effect/details.hbs", scrollable: [""] },
        duration: { template: "templates/sheets/active-effect/duration.hbs" },
        changes: {
            template: "templates/sheets/active-effect/changes.hbs",
            templates: ["templates/sheets/active-effect/change.hbs"],
            scrollable: ["ol[data-changes]"]
        },
        xjzl: { template: "systems/xjzl-system/templates/apps/active-effect-xjzlconfig.hbs", scrollable: [""] },
        footer: { template: "templates/generic/form-footer.hbs" }
    };

    /** @type {Record<string, ApplicationTabsConfiguration>} */
    static TABS = {
        sheet: {
            tabs: [
                { id: "details", icon: "fa-solid fa-book" },
                { id: "duration", icon: "fa-solid fa-clock" },
                { id: "changes", icon: "fa-solid fa-gears" },
                { id: "xjzl", icon: "fa-solid fa-dragon", label: "XJZL.Effect.ConfigTitle" }
            ],
            initial: "details",
            labelPrefix: "EFFECT.TABS"
        }
    };

    /* -------------------------------------------- */

    /** @inheritDoc */
    async _preparePartContext(partId, context) {
        const partContext = await super._preparePartContext(partId, context);
        if (partId === "xjzl") partContext.xjzl = this.#prepareXjzlContext();
        return partContext;
    }

    /**
     * 准备"侠界配置"页上下文：flags 快照 + 脚本数组 + 变更 key 自动补全选项。
     * @returns {object} 供 active-effect-xjzlconfig.hbs 使用的 xjzl 子上下文
     */
    #prepareXjzlContext() {
        const effect = this.document;
        const flags = effect.flags["xjzl-system"] ?? {};
        const statusInfo = XJZLActiveEffect.getStatusInfo(effect);
        const systemStatus = !!XJZLActiveEffect.getSystemStatusSlug(effect);
        const immunityRules = Array.isArray(flags.immunityRules) ? flags.immunityRules.map(rule => {
            const normalized = normalizeImmunityRule(rule);
            return { ...(normalized ?? rule), isInvalid: !normalized };
        }) : [];

        // 历史数据可能把 scripts 存成数字键对象，统一还原为数组
        let rawScripts = flags.scripts ?? [];
        if (!Array.isArray(rawScripts)) rawScripts = Object.values(rawScripts ?? {});

        const scripts = rawScripts.map(s => ({ ...s, active: s.active !== false }));
        const listId = `xjzl-status-list-${effect.id ?? "new"}`;

        return {
            slug: flags.slug ?? "",
            autoSlug: effect.name?.slugify ? effect.name.slugify() : (effect.name ?? "auto-slug"),
            isStackable: !!flags.stackable,
            maxStacks: Number.isFinite(flags.maxStacks) ? flags.maxStacks : 0,
            isTiedToStance: !!flags.tiedToStance,
            scripts,
            triggerChoices: TRIGGER_CHOICES,
            listId,
            autocompleteKeys: this.#buildAutocompleteKeys(),
            statusInfo,
            isSystemStatus: systemStatus,
            isItemPassive: effect.parent?.documentName === "Item" && effect.transfer,
            statusCategory: statusInfo?.category ?? "",
            statusSubtype: statusInfo?.subtype ?? "",
            tier: statusInfo?.tier ?? "",
            statusCategoryLabel: game.i18n.localize(`XJZL.Effect.${({ basic: "CategoryBasic", powerful: "CategoryPowerful", special: "CategorySpecial", custom: "CategoryCustom" })[statusInfo?.category] ?? "NotAStatus"}`),
            statusSubtypeLabel: statusInfo?.subtype ? game.i18n.localize(`XJZL.Effect.${statusInfo.subtype === "duration" ? "SubtypeDuration" : "SubtypeStack"}`) : "",
            tierLabel: game.i18n.localize(`XJZL.Effect.${statusInfo?.tier ? ["", "TierHuman", "TierEarth", "TierHeaven"][statusInfo.tier] : "TierUnspecified"}`),
            immunityRules: this.#prepareImmunityRuleRows([
                ...immunityRules,
                ...(this._pendingImmunityRule ? [{ ...this._pendingImmunityRule, isDraft: true }] : [])
            ]),
            consumableTypeChoices: CONFIG.XJZL.consumableTypes,
            qualityChoices: Object.fromEntries(Object.entries(CONFIG.XJZL.qualities).map(([key, label]) => [key, game.i18n.localize(label)]))
        };
    }

    /** 将当前规则展开为可直接编辑的控件上下文。 */
    #prepareImmunityRuleRows(rules) {
        const statusChoices = this.#buildStatusChoices();
        // 只列出可见物品中的主动状态，排除系统选择器中已有的标识。
        const systemSlugs = new Set(statusChoices.map(choice => choice.value));
        const itemStatusChoices = rules.some(rule => !rule.isInvalid) ? this.#buildItemStatusChoices(systemSlugs) : [];
        return rules.map((rule, index) => {
            // 无效记录只供用户识别并删除；不读取其中任何字段，避免畸形类型破坏整个配置页渲染。
            if (rule.isInvalid) return { index, isInvalid: true };
            return {
            ...rule,
            index,
            hasFilters: !!(rule.durations?.length || rule.relations?.length),
            systemStatusOptions: statusChoices.map(choice => ({ ...choice, selected: rule.slugs?.includes(choice.value) })),
            availableItemStatusOptions: itemStatusChoices.filter(choice => !rule.slugs?.includes(choice.value)),
            itemStatusOptions: (rule.slugs ?? []).filter(slug => !systemSlugs.has(slug))
                .map(value => ({ value, label: rule.labels?.[value] ?? value })),
            allTiers: rule.kind === "range" && !rule.isDraft && !rule.tiers?.length,
            limitedCategories: rule.categories?.length > 0 && rule.categories.length < 3,
            subtypeEnabled: rule.categories?.length === 1 && rule.categories[0] === "basic",
            tierChoices: [1, 2, 3].map(tier => ({ value: tier, label: game.i18n.localize(`XJZL.Effect.${["", "TierHuman", "TierEarth", "TierHeaven"][tier]}`), selected: rule.tiers?.includes(tier) })),
            // 新建或从其他规则切换时默认覆盖三类；无效存量规则已在上方单独拦截。
            categoryOptions: Object.entries({ basic: "CategoryBasic", powerful: "CategoryPowerful", custom: "CategoryCustom" })
                .map(([value, key]) => ({
                    value, label: game.i18n.localize(`XJZL.Effect.${key}`),
                    selected: rule.isDraft || rule.kind !== "range" || rule.categories.includes(value)
                })),
            durationOptions: Object.entries({ finite: "DurationFinite", combatEnd: "DurationCombatEnd", permanent: "DurationPermanent" })
                .map(([value, key]) => ({ value, label: game.i18n.localize(`XJZL.Effect.${key}`), selected: rule.durations?.includes(value) })),
            relationOptions: Object.entries({ self: "RelationSelf", ally: "RelationAlly", enemy: "RelationEnemy" })
                .map(([value, key]) => ({ value, label: game.i18n.localize(`XJZL.Effect.${key}`), selected: rule.relations?.includes(value) })),
            damageOptions: Object.entries(CONFIG.XJZL.damageTypes).filter(([key]) => key !== "none")
                .map(([value, label]) => ({ value, label: game.i18n.localize(label), selected: rule.types?.includes(value) })),
            allDamage: rule.types?.length === Object.keys(CONFIG.XJZL.damageTypes).filter(key => key !== "none").length,
            qualityOptions: Object.entries(CONFIG.XJZL.qualities)
                .map(([value, label]) => ({ value: Number(value), label: game.i18n.localize(label), selected: rule.qualities?.includes(Number(value)) })),
            consumableTypeOptions: Object.entries(CONFIG.XJZL.consumableTypes)
                .map(([value, label]) => ({ value, label: game.i18n.localize(label), selected: rule.consumableType === value }))
            };
        });
    }

    /** 提供可搜索的系统状态选择项。 */
    #buildStatusChoices() {
        return Object.entries(CONFIG.statusEffects ?? {}).flatMap(([key, status]) => {
            const slug = status.id ?? key;
            const info = XJZLActiveEffect.getStatusInfo(status);
            if (!info) return [];
            return [{ value: slug, label: game.i18n.localize(status.name ?? slug) }];
        }).sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
    }

    /** 提供当前世界物品中已明确分类的状态模板，不扫描合集包或技术 AE。 */
    #buildItemStatusChoices(systemSlugs) {
        const choices = new Map();
        for (const item of game.items ?? []) {
            if (item.visible === false) continue;
            for (const effect of item.effects ?? []) {
                if (effect.transfer) continue;
                const info = XJZLActiveEffect.getStatusInfo(effect);
                if (!info || systemSlugs.has(info.slug) || choices.has(info.slug)) continue;
                choices.set(info.slug, {
                    value: info.slug,
                    name: info.name,
                    label: `${item.name} · ${info.name}`
                });
            }
        }
        return [...choices.values()].sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
    }

    /**
     * 汇总变更 key 自动补全候选项：系统状态 flags + 常用数值字段。
     * @returns {{value: string, label: string}[]}
     */
    #buildAutocompleteKeys() {
        const keys = [];
        const statusFlags = CONFIG.XJZL?.statusFlags ?? {};
        for (const [key, label] of Object.entries(statusFlags)) {
            keys.push({ value: `flags.xjzl-system.${key}`, label: game.i18n.localize(label) });
        }
        keys.push(
            { value: "system.resources.hp.value", label: "气血 (HP)" },
            { value: "system.resources.mp.value", label: "内力 (MP)" },
            { value: "system.combat.speed", label: "速度" }
        );
        return keys;
    }

    /* -------------------------------------------- */

    /** @inheritDoc */
    _onRender(context, options) {
        super._onRender(context, options);
        // 变更 key 输入框位于核心 changes 页，渲染时按需挂上 datalist 实现自动补全
        const listId = context.xjzl?.listId;
        if (!listId) return;
        this.element.querySelectorAll('input[name$=".key"]').forEach(input => {
            if (!input.hasAttribute("list")) {
                input.setAttribute("list", listId);
                input.setAttribute("placeholder", "flags...");
            }
        });
        if (this._immunityEditorElement !== this.element) {
            this._immunityEditorElement = this.element;
            this.element.addEventListener("input", event => {
                const search = event.target.closest("[data-immunity-status-search]");
                if (!search) return;
                const rule = search.closest(".xjzl-immunity-rule");
                const query = search.value.trim().toLocaleLowerCase();
                rule.querySelectorAll("[data-immunity-search-option]").forEach(option => {
                    option.hidden = !!query && !option.textContent.toLocaleLowerCase().includes(query);
                });
            });
            this.element.addEventListener("change", event => {
                // 物品被动不作为状态施加。保留模板资料，以便切回主动时恢复。
                if (event.target.name === "transfer" && this.document.parent?.documentName === "Item") {
                    const fields = this.element.querySelector(".xjzl-effect-status-fields");
                    if (fields) fields.hidden = event.target.checked;
                }
                const selector = event.target.closest('[data-immunity-new-kind], [data-immunity-field="kind"]');
                if (selector) {
                    if (selector.value === "exact") selector.dataset.tooltip = "XJZL.Effect.ExactHelp";
                    else delete selector.dataset.tooltip;
                }
                const statusCategoryInput = event.target.closest('[name="flags.xjzl-system.statusCategory"]');
                if (statusCategoryInput) {
                    this.element.querySelector("[data-status-tier]").hidden = !statusCategoryInput.value;
                    const subtypeFields = this.element.querySelector("[data-status-subtype-fields]");
                    if (subtypeFields) {
                        subtypeFields.hidden = statusCategoryInput.value !== "basic";
                        if (subtypeFields.hidden) subtypeFields.querySelector("select").value = "";
                    }
                }
                const kindInput = event.target.closest('[data-immunity-field="kind"]');
                if (kindInput) {
                    const row = kindInput.closest(".xjzl-immunity-rule");
                    row.dataset.kind = kindInput.value;
                    row.querySelectorAll("[data-rule-kind-panel]").forEach(panel => {
                        panel.hidden = panel.dataset.ruleKindPanel !== kindInput.value;
                    });
                }
                const damage = event.target.closest('[data-immunity-field="allDamage"], [data-immunity-values="damageTypes"]');
                if (damage) {
                    const panel = damage.closest("[data-rule-kind-panel]");
                    const all = panel.querySelector('[data-immunity-field="allDamage"]');
                    const types = [...panel.querySelectorAll('[data-immunity-values="damageTypes"]')];
                    if (damage === all) types.forEach(input => { input.checked = all.checked; });
                    else all.checked = types.every(input => input.checked);
                }
                const tierChoice = event.target.closest('[data-immunity-values="tiers"], [data-immunity-field="allTiers"]');
                if (tierChoice && tierChoice.checked) {
                    const panel = tierChoice.closest("[data-rule-kind-panel]");
                    if (tierChoice.dataset.immunityField === "allTiers") {
                        panel.querySelectorAll('[data-immunity-values="tiers"]').forEach(input => { input.checked = false; });
                    } else panel.querySelector('[data-immunity-field="allTiers"]').checked = false;
                }
                const category = event.target.closest('[data-immunity-values="categories"]');
                if (category) {
                    const row = category.closest(".xjzl-immunity-rule");
                    const selected = [...row.querySelectorAll('[data-immunity-values="categories"]:checked')];
                    const subtype = row.querySelector('[data-immunity-field="subtype"]');
                    subtype.disabled = !(selected.length === 1 && selected[0].value === "basic");
                    subtype.closest("[data-range-subtype]").hidden = subtype.disabled;
                    if (subtype.disabled) subtype.value = "";
                    this.#updateRangePreview(row);
                }
                const itemStatus = event.target.closest("[data-immunity-item-status]");
                if (itemStatus?.value) {
                    const option = itemStatus.selectedOptions[0];
                    this.#appendCustomStatus(itemStatus.closest(".xjzl-immunity-rule"), itemStatus.value, option.dataset.label ?? option.textContent);
                    itemStatus.value = "";
                }
                const row = event.target.closest(".xjzl-immunity-rule");
                if (row?.dataset.kind === "range") this.#updateRangePreview(row);
            });
            this.element.addEventListener("dragover", event => {
                if (event.target.closest("[data-immunity-drop-zone]")) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                }
            });
            this.element.addEventListener("drop", event => this.#onDropImmunityEffect(event));
        }
        this.element.querySelectorAll('.xjzl-immunity-rule[data-kind="range"]').forEach(row => this.#updateRangePreview(row));
    }

    /* -------------------------------------------- */

    /** @inheritDoc */
    _processFormData(event, form, formData) {
        const submitData = super._processFormData(event, form, formData);
        const reject = message => {
            ui.notifications.error(message);
            throw new Error(message);
        };
        // 表单可能把数字索引字段展开为对象；持久化的 scripts 应为密集数组。
        const flags = submitData.flags?.["xjzl-system"];
        if (flags && flags.scripts !== undefined && !Array.isArray(flags.scripts)) {
            flags.scripts = Object.values(flags.scripts ?? {});
        }
        submitData.flags ??= {};
        submitData.flags["xjzl-system"] ??= {};
        submitData.flags["xjzl-system"].immunityRules = this.#currentImmunityRulesFromForm();
        this._pendingImmunityRule = null;
        const xjzlFlags = submitData.flags["xjzl-system"];
        // 非系统规则状态由 AE 实例显式分类；品级缺省时仅武学/内功生成器负责继承。
        if (xjzlFlags.statusCategory === "") {
            xjzlFlags.statusCategory = null;
            xjzlFlags.tier = null;
        }
        if (xjzlFlags.statusCategory !== undefined && xjzlFlags.statusCategory !== null
            && !["basic", "powerful", "special", "custom"].includes(xjzlFlags.statusCategory)) {
            reject("状态规则分类无效。");
        }
        if (xjzlFlags.statusCategory === "basic") {
            if (xjzlFlags.statusSubtype && !["duration", "stack"].includes(xjzlFlags.statusSubtype)) reject("基础状态子类无效。");
            if (!xjzlFlags.statusSubtype) xjzlFlags.statusSubtype = null;
        } else if (xjzlFlags.statusCategory !== undefined) xjzlFlags.statusSubtype = null;
        if (xjzlFlags.tier === "") xjzlFlags.tier = null;
        else if (xjzlFlags.tier !== undefined && xjzlFlags.tier !== null) {
            xjzlFlags.tier = Number(xjzlFlags.tier);
            if (![1, 2, 3].includes(xjzlFlags.tier)) reject("品级只能选择人级、地级或天级。");
        }
        return submitData;
    }

    /** 从表单控件构造并校验免疫规则，阻止空数组或非法条件落库。 */
    #currentImmunityRulesFromForm() {
        const rows = [...(this.form?.querySelectorAll(".xjzl-immunity-rule") ?? [])];
        const reject = message => {
            ui.notifications.error(message);
            throw new Error(message);
        };
        return rows.map((row, index) => {
            const field = name => row.querySelector(`[data-immunity-field="${name}"]`);
            if (row.dataset.invalid === "true") {
                reject(game.i18n.localize("XJZL.Effect.InvalidImmunityRule"));
            }
            // 指定与范围面板都有期限和来源控件，禁止合并隐藏面板的旧筛选值。
            const panel = row.querySelector("[data-rule-kind-panel]:not([hidden])");
            const checked = name => [...panel.querySelectorAll(`[data-immunity-values="${name}"]:checked`)].map(input => input.value);
            const rule = { kind: field("kind")?.value, enabled: field("enabled")?.checked !== false };
            if (rule.kind === "exact") {
                const custom = [...panel.querySelectorAll('[data-immunity-values="itemSlugs"]:checked')];
                rule.slugs = [...new Set([...checked("systemSlugs"), ...custom.map(input => input.value)])];
                if (custom.length) {
                    rule.labels = Object.fromEntries(custom.map(input => [input.value, input.dataset.label]));
                }
                const durations = checked("durations");
                const relations = checked("relations");
                if (durations.length) rule.durations = durations;
                if (relations.length) rule.relations = relations;
            } else if (rule.kind === "range") {
                const categories = checked("categories");
                if (categories.length) rule.categories = categories;
                const subtype = field("subtype")?.value;
                if (subtype) rule.subtype = subtype;
                const tiers = checked("tiers").map(Number);
                const durations = checked("durations");
                const relations = checked("relations");
                if (tiers.length) rule.tiers = tiers;
                else if (!field("allTiers")?.checked) reject(game.i18n.localize("XJZL.Effect.SelectTier"));
                if (durations.length) rule.durations = durations;
                if (relations.length) rule.relations = relations;
            } else if (rule.kind === "damage") {
                const types = checked("damageTypes");
                const all = field("allDamage")?.checked;
                if (all) rule.types = ["all"];
                else if (types.length) rule.types = types;
                if (field("mpLoss")?.checked) rule.mpLoss = true;
            } else if (rule.kind === "manual") {
                rule.key = field("key")?.value ?? "";
                rule.name = field("name")?.value ?? "";
                rule.note = field("note")?.value ?? "";
                const consumableType = field("consumableType")?.value;
                const qualities = checked("qualities").map(Number);
                if (consumableType) rule.consumableType = consumableType;
                if (qualities.length) rule.qualities = qualities;
            }
            const normalized = normalizeImmunityRule(rule);
            if (!normalized) reject(`第 ${index + 1} 条保护方式还没填完整。请补齐必填项，或删除这条未完成的保护方式。`);
            return normalized;
        });
    }

    /** 展示范围规则的人类可读预览，与实际 OR/AND 筛选字段一致。 */
    #updateRangePreview(row) {
        const preview = row.querySelector("[data-immunity-preview]");
        if (!preview) return;
        const panel = row.querySelector('[data-rule-kind-panel="range"]');
        const selected = name => [...panel.querySelectorAll(`[data-immunity-values="${name}"]:checked`)].map(input => input.value);
        const categories = selected("categories");
        if (!categories.length) {
            preview.textContent = game.i18n.localize("XJZL.Effect.RangeChooseCategory");
            return;
        }
        const categoryLabels = { basic: "CategoryBasic", powerful: "CategoryPowerful", custom: "CategoryCustom" };
        const relationLabels = { self: "RelationSelf", ally: "RelationAlly", enemy: "RelationEnemy" };
        const tierLabels = { 1: "TierHuman", 2: "TierEarth", 3: "TierHeaven" };
        const durationLabels = { finite: "DurationFinite", combatEnd: "DurationCombatEnd", permanent: "DurationPermanent" };
        const relations = selected("relations").map(value => game.i18n.localize(`XJZL.Effect.${relationLabels[value]}`));
        const tiers = selected("tiers").map(value => game.i18n.localize(`XJZL.Effect.${tierLabels[value]}`));
        if (!tiers.length && !panel.querySelector('[data-immunity-field="allTiers"]').checked) {
            preview.textContent = game.i18n.localize("XJZL.Effect.SelectTier");
            return;
        }
        const durations = selected("durations").map(value => game.i18n.localize(`XJZL.Effect.${durationLabels[value]}`));
        const subtype = row.querySelector('[data-immunity-field="subtype"]')?.value;
        preview.textContent = game.i18n.format("XJZL.Effect.RangePreview", {
            relations: relations.length ? game.i18n.format("XJZL.Effect.RelationPrefix", { values: relations.join("或") }) : "",
            tiers: tiers.length ? game.i18n.format("XJZL.Effect.TierPrefix", { values: tiers.join("、") }) : "",
            categories: categories.length === 3 ? game.i18n.localize("XJZL.Effect.NonSpecial") : categories.map(value => game.i18n.localize(`XJZL.Effect.${categoryLabels[value]}`)).join("或"),
            subtype: subtype ? game.i18n.format("XJZL.Effect.SubtypeSuffix", { subtype: game.i18n.localize(`XJZL.Effect.${subtype === "duration" ? "SubtypeDuration" : "SubtypeStack"}`) }) : "",
            durations: durations.length ? durations.join("或") : game.i18n.localize("XJZL.Effect.Unlimited")
        });
    }

    /** 处理拖入 AE：仅把已明确分类的规则状态身份加入指定免疫。 */
    async #onDropImmunityEffect(event) {
        const zone = event.target.closest("[data-immunity-drop-zone]");
        if (!zone) return;
        event.preventDefault();
        const row = zone.closest(".xjzl-immunity-rule");
        if (row?.dataset.kind !== "exact") return;
        event.stopPropagation();
        let info;
        try {
            const data = JSON.parse(event.dataTransfer.getData("text/plain"));
            const uuid = data?.uuid ?? data?.data?.uuid;
            const effect = uuid ? await fromUuid(uuid) : null;
            if (effect?.documentName === "ActiveEffect" && !(effect.parent?.documentName === "Item" && effect.transfer)) {
                info = XJZLActiveEffect.getStatusInfo(effect);
            }
        } catch (error) {
            console.warn("XJZL | 无法读取拖入的状态", error);
        }
        if (!info) {
            ui.notifications.warn(game.i18n.localize("XJZL.Effect.ImmunityDropRejected"));
            return;
        }
        const existing = [...row.querySelectorAll('[data-immunity-values="systemSlugs"], [data-immunity-values="itemSlugs"]')]
            .find(input => input.value === info.slug);
        if (existing) {
            existing.checked = true;
            const search = row.querySelector("[data-immunity-status-search]");
            search.value = "";
            search.dispatchEvent(new Event("input", { bubbles: true }));
            existing.scrollIntoView({ block: "nearest" });
            return;
        }
        this.#appendCustomStatus(row, info.slug, info.name);
    }

    /** 将自定义状态身份以已勾选项加入指定免疫规则。 */
    #appendCustomStatus(row, slug, labelText) {
        const existing = [...row.querySelectorAll('[data-immunity-values="systemSlugs"], [data-immunity-values="itemSlugs"]')]
            .find(input => input.value === slug);
        if (existing) {
            existing.checked = true;
            return existing;
        }
        const label = document.createElement("label");
        label.className = "checkbox";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = true;
        input.dataset.immunityValues = "itemSlugs";
        input.value = slug;
        input.dataset.label = labelText;
        label.append(input, labelText);
        row.querySelector("[data-custom-statuses]").append(label);
        return input;
    }

    /** 将手动输入的稳定 slug 加入当前指定免疫规则。 */
    _onAddImmunitySlug(_event, target) {
        const row = target.closest(".xjzl-immunity-rule");
        if (!row || row.dataset.kind !== "exact") return;
        const slugInput = row.querySelector("[data-immunity-custom-slug]");
        const slug = slugInput?.value.trim();
        if (!slug) {
            ui.notifications.warn(game.i18n.localize("XJZL.Effect.CustomStatusSlugRequired"));
            return;
        }
        const label = row.querySelector("[data-immunity-custom-label]")?.value.trim() || slug;
        const existing = [...row.querySelectorAll('[data-immunity-values="systemSlugs"], [data-immunity-values="itemSlugs"]')]
            .find(input => input.value === slug);
        if (existing) existing.checked = true;
        else this.#appendCustomStatus(row, slug, label);
        slugInput.value = "";
        const labelInput = row.querySelector("[data-immunity-custom-label]");
        if (labelInput) labelInput.value = "";
    }

    /* -------------------------------------------- */

    /**
     * 添加脚本：从当前表单读取未保存状态后追加一条空脚本再整体提交，
     * 保证其他页签（含核心 details/duration/changes）未保存的字段不丢失。
     * @param {PointerEvent} _event
     * @param {HTMLElement} _target
     * @this {XJZLActiveEffectConfig}
     */
    async _onAddScript(_event, _target) {
        const scripts = this.#currentScriptsFromForm();
        scripts.push({ label: "新特效", trigger: "passive", active: true, script: "" });
        return this.submit({ updateData: { flags: { "xjzl-system": { scripts } } } });
    }

    /**
     * 删除脚本：按行内 data-index 从当前表单状态中移除后整体提交。
     * 数组在 mergeObject 中是整体覆盖语义，长度缩短也能正确落库。
     * @param {PointerEvent} _event
     * @param {HTMLElement} target 触发删除的行内按钮（携带 data-index）
     * @this {XJZLActiveEffectConfig}
     */
    async _onDeleteScript(_event, target) {
        const index = Number(target.dataset.index);
        const scripts = this.#currentScriptsFromForm();
        if (!Number.isInteger(index) || index < 0 || index >= scripts.length) return;
        scripts.splice(index, 1);
        return this.submit({ updateData: { flags: { "xjzl-system": { scripts } } } });
    }

    /** 添加一条完整可编辑的免疫规则，并提交当前页其他未保存字段。 */
    async _onAddImmunityRule(_event, _target) {
        const rules = this.#currentImmunityRulesFromForm();
        const kind = this.form.querySelector("[data-immunity-new-kind]")?.value ?? "exact";
        const initial = {
            exact: { kind, enabled: true, slugs: [] },
            range: { kind, enabled: true, categories: [] },
            damage: { kind, enabled: true },
            manual: { kind, enabled: true, key: "", name: "", note: "" }
        }[kind];
        await this.submit({ updateData: { flags: { "xjzl-system": { immunityRules: rules } } } });
        this._pendingImmunityRule = initial;
        return this.render();
    }

    /** 先从当前表单移除规则，允许连续清理多条后再统一保存。 */
    async _onDeleteImmunityRule(_event, target) {
        const row = target.closest(".xjzl-immunity-rule");
        if (row?.dataset.draft === "true") {
            this._pendingImmunityRule = null;
            row.remove();
            return;
        }
        const index = Number(target.dataset.index);
        if (!row || !Number.isInteger(index)) return;
        row.remove();
    }

    /**
     * 从当前表单读取 scripts 的最新未保存状态。
     * @returns {object[]} 当前表单中的脚本数组（无脚本时为空数组）
     */
    #currentScriptsFromForm() {
        const FormDataClass = foundry.applications.ux?.FormDataExtended || FormDataExtended;
        const submitData = this._processFormData(null, this.form, new FormDataClass(this.form));
        const scripts = submitData.flags?.["xjzl-system"]?.scripts;
        if (Array.isArray(scripts)) return scripts;
        return Object.values(scripts ?? {});
    }
}
