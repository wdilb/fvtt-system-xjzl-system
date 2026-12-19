/**
 * ==============================================================================
 *  XJZL 江湖万卷阁 · 多人机缘派发与抽取事务管理器
 * ==============================================================================
 * 职责：
 * 1. 导出纯函数（数量/择取归一化、默认主题、权重抽取、品级表现、战利品卡数据），
 *    供 XJZLCompendiumBrowser 与 Node 回归单测共用。
 * 2. 在活动 GM 内存中维护活跃派发会话，通过串行队列防连点双抽、防刷新刷装备、
 *    支持全员不重复与「抽 N 选 K」。
 * 3. 在玩家端渲染非侵入式浮空宝匣入口，点击后衔接万卷阁全屏显形演出；
 *    在 GM 端渲染极简派发进度浮条与撤回入口。
 */

/** 单次随机抽取数量上限：宏参数、弹窗与 GM 派发共用，防止 Infinity/超大数卡死。 */
export const MAX_DRAW_AMOUNT = 100;

/** 野兽品级 → 品质序（与武学/内功 tier 1-3 同构）。 */
export const CREATURE_GRADE_RANK = { fan: 1, meng: 2, zhen: 3 };

/** 有效外观主题枚举（统一保留鎏金宝匣，保留常量以兼容旧调用方）。 */
export const DRAW_THEMES = new Set(["chest"]);

/**
 * 同品级体系可合池分类分组：
 * - tier：武学、内功同属人/地/天三阶，共用一套品阶权重
 * - quality：武器、防具、消耗品、奇珍、杂物同属凡/铜/银/金/玉五品，共用一套品质权重
 */
export const DRAW_POOL_GROUPS = Object.freeze({
    tier: Object.freeze(["wuxue", "neigong"]),
    quality: Object.freeze(["weapon", "armor", "consumable", "qizhen", "misc"])
});

/**
 * 返回与指定分类同属一个品级体系、可一起合池抽取的分类列表。
 * 未分组分类（如技艺书、特性、野兽）仅返回自身。
 * @param {string} tab 浏览器分类 ID
 * @returns {Array<string>}
 */
export function getCompatiblePoolTabs(tab) {
    for (const group of Object.values(DRAW_POOL_GROUPS)) {
        if (group.includes(tab)) return [...group];
    }
    return tab ? [tab] : [];
}

/** 归一化合池混合模式："ratio"（按分类权重配比） | "natural"（按条目自然混合）。 */
export function normalizeMixMode(mode) {
    return mode === "natural" ? "natural" : "ratio";
}

const DEFAULT_TIER_WEIGHTS = { 1: 100, 2: 20, 3: 5 };
const DEFAULT_QUALITY_WEIGHTS = { 0: 100, 1: 60, 2: 30, 3: 10, 4: 2 };

const INVITE_TEMPLATE = "systems/xjzl-system/templates/apps/compendiumbrowser/draw-invite.hbs";
const GM_DOCK_TEMPLATE = "systems/xjzl-system/templates/apps/compendiumbrowser/draw-gm-dock.hbs";
const LOOT_CARD_TEMPLATE = "systems/xjzl-system/templates/chat/loot-card.hbs";

const OPEN_TRANSITION_MS = 560;
const INVITE_ROOT_ID = "xjzl-draw-invite-root";
const GM_DOCK_ROOT_ID = "xjzl-draw-gm-dock-root";

const RARITY_COLOR_CLASS_BY_DRAW = {
    "quality-0": "quality-0",
    "quality-1": "quality-1",
    "quality-2": "quality-2",
    "quality-3": "quality-3",
    "quality-4": "quality-4",
    "tier-1": "tier-1",
    "tier-2": "tier-2",
    "tier-3": "tier-3",
    trait: "rank-jin"
};

/** 本地化辅助：带插值参数时优先走 game.i18n.format。 */
function t(key, data) {
    const i18n = globalThis.game?.i18n;
    if (!i18n) return key;
    if (data && typeof i18n.format === "function") return i18n.format(key, data);
    if (typeof i18n.localize === "function") return i18n.localize(key);
    return key;
}

/** 渲染 Handlebars 模板（兼容单测 mock）。 */
function renderTpl(path, data) {
    return foundry.applications.handlebars.renderTemplate(path, data);
}

/** 深拷贝辅助。 */
function cloneValue(value) {
    if (globalThis.foundry?.utils?.deepClone) return foundry.utils.deepClone(value);
    return structuredClone(value);
}

/** 生成随机 ID（兼容单测）。 */
function makeId() {
    if (globalThis.foundry?.utils?.randomID) return foundry.utils.randomID();
    return `draw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** 是否偏好减少动画。 */
function isReducedMotion() {
    return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/**
 * 归一化抽取数量：收敛到 [1, MAX_DRAW_AMOUNT] 的整数。
 * @param {number|string} value 原始数量
 * @returns {number} 合法整数
 */
export function normalizeDrawAmount(value) {
    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(MAX_DRAW_AMOUNT, Math.max(1, parsed));
}

/**
 * 归一化「抽 N 选 K」的择取件数：
 * 非正数、非有限值或 >= amount 时统一返回 0（表示全部领取）；
 * 其余收敛到 [1, amount - 1]。
 * @param {number|string} pickCount 期望择取件数
 * @param {number} amount 总抽取件数
 * @returns {number} 0 表示全领，正整数表示 N 选 K
 */
export function normalizePickCount(pickCount, amount) {
    const total = normalizeDrawAmount(amount);
    const parsed = Math.floor(Number(pickCount));
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= total) return 0;
    return parsed;
}

/**
 * 返回默认启封外观（统一使用鎏金宝匣，保留函数以兼容旧调用方）。
 * @returns {"chest"}
 */
export function getDefaultThemeForTab() {
    return "chest";
}

/**
 * 归一化主题标识（统一收敛为鎏金宝匣）。
 * @returns {"chest"}
 */
export function normalizeDrawTheme() {
    return "chest";
}

/**
 * 归一化权重表：仅保留有限非负数值，保留显式 0（用于排除特定品级）。
 * @param {Object<string|number, number>|null} customWeights
 * @returns {Object<number, number>|null}
 */
export function normalizeWeights(customWeights) {
    if (!customWeights || typeof customWeights !== "object") return null;
    const out = {};
    let hasEntry = false;
    for (const [key, raw] of Object.entries(customWeights)) {
        const grade = Number(key);
        const value = Number(raw);
        if (!Number.isFinite(grade) || !Number.isFinite(value)) continue;
        out[grade] = Math.max(0, value);
        hasEntry = true;
    }
    return hasEntry ? out : null;
}

/**
 * 计算单个候选条目的抽取权重。
 * 显式配置的 0 严格返回 0（排除该品级），仅在权重表未覆盖该品级时兜底为 10。
 */
export function getItemDrawWeight(item, { weighted = true, customWeights = null } = {}) {
    if (!weighted) return 1;
    const tierWeights = customWeights || DEFAULT_TIER_WEIGHTS;
    const qualityWeights = customWeights || DEFAULT_QUALITY_WEIGHTS;
    const sys = item?.system ?? {};
    const isTier = item?.type === "wuxue" || item?.type === "neigong" || item?.type === "creature";
    const grade = item?.type === "creature"
        ? (CREATURE_GRADE_RANK[sys.type] ?? 1)
        : (sys.tier ?? 1);
    const weight = isTier ? tierWeights[grade] : qualityWeights[sys.quality ?? 0];
    return Number.isFinite(weight) ? Math.max(0, weight) : 10;
}

/** 从候选列表按权重抽取 1 项；支持传入 precomputedTotal 避免重复计算总权重。 */
function pickOneWeighted(candidates, weightOptions, rng = Math.random, precomputedTotal = null) {
    let totalWeight = precomputedTotal;
    if (totalWeight === null) {
        totalWeight = 0;
        for (const item of candidates) totalWeight += getItemDrawWeight(item, weightOptions);
    }
    if (totalWeight <= 0) return null;

    let cursor = rng() * totalWeight;
    for (const item of candidates) {
        cursor -= getItemDrawWeight(item, weightOptions);
        // 严格小于：防止 rng() === 0 时误中排在前面的零权重项
        if (cursor < 0) return item;
    }
    return candidates.findLast(item => getItemDrawWeight(item, weightOptions) > 0) || null;
}

/**
 * 按权重从候选池抽取若干条目。
 * - 支持 excludeUuids 与 uniqueWithinDraw（去重模式下剩余池不足时，先抽完不重复项，不足部分回退完整正权重池，避免玩家空手）。
 * - 完整池为空时返回 { items: [], zeroWeight: false, exhaustedFallback: false }；
 *   完整池所有条目权重均为 0 时返回 { items: [], zeroWeight: true, exhaustedFallback: false }。
 * @param {Array<Object>} pool 候选条目列表
 * @param {Object} [options]
 * @param {number} [options.amount=1] 抽取数量
 * @param {boolean} [options.weighted=true] 是否按品级加权
 * @param {Object<number, number>|null} [options.customWeights=null] 自定义权重表
 * @param {Set<string>|null} [options.excludeUuids=null] 已占用的 UUID 集合（会被就地追加）
 * @param {boolean} [options.uniqueWithinDraw=false] 单次抽取内部是否尽量不重复
 * @param {Function} [options.rng=Math.random] 随机数函数（供测试注入）
 * @returns {{ items: Array<Object>, zeroWeight: boolean, exhaustedFallback: boolean }}
 */
export function rollWeightedItems(pool, {
    amount = 1,
    weighted = true,
    customWeights = null,
    excludeUuids = null,
    uniqueWithinDraw = false,
    rng = Math.random
} = {}) {
    if (!Array.isArray(pool) || pool.length === 0) {
        return { items: [], zeroWeight: false, exhaustedFallback: false };
    }
    const targetAmount = normalizeDrawAmount(amount);
    const useDedup = Boolean(excludeUuids || uniqueWithinDraw);
    const blocked = excludeUuids instanceof Set ? excludeUuids : (useDedup ? new Set() : null);

    // 无权重且不去重：直接 O(1) 随机下标直取，避免逐次线性扫池
    if (!weighted && !blocked) {
        const results = [];
        for (let i = 0; i < targetAmount; i++) {
            const idx = Math.floor(rng() * pool.length);
            results.push(cloneValue(pool[idx]));
        }
        return { items: results, zeroWeight: false, exhaustedFallback: false };
    }

    const weightOptions = { weighted, customWeights };

    let fullWeight = 0;
    for (const item of pool) fullWeight += getItemDrawWeight(item, weightOptions);
    if (fullWeight <= 0) {
        return { items: [], zeroWeight: true, exhaustedFallback: false };
    }

    const results = [];
    let exhaustedFallback = false;

    for (let i = 0; i < targetAmount; i++) {
        let selected = null;
        if (blocked) {
            const remaining = pool.filter(item => !item.uuid || !blocked.has(item.uuid));
            selected = pickOneWeighted(remaining, weightOptions, rng);
            if (!selected) {
                // 不重复池已耗尽，优雅回退到完整正权重池，保证受邀者不空手
                exhaustedFallback = true;
                selected = pickOneWeighted(pool, weightOptions, rng, fullWeight);
            }
        } else {
            selected = pickOneWeighted(pool, weightOptions, rng, fullWeight);
        }
        if (!selected) break;
        if (blocked && selected.uuid) blocked.add(selected.uuid);
        results.push(cloneValue(selected));
    }

    return { items: results, zeroWeight: false, exhaustedFallback };
}

/**
 * 按多分类来源抽取条目（兼容单来源与老版自然混合）。
 * - 仅 1 个来源或 mixMode === "natural" 时，直接合池调用 rollWeightedItems。
 * - mixMode === "ratio" 时，每次先按各来源 poolWeight 决定落入哪个分类，
 *   再在该分类内按条目品级权重抽取 1 件（避免数量多的分类如武学淹没数量少的内功）。
 * - 去重模式下优先从未占用的分类/条目抽取；若某分类耗尽则自动跳过，全部耗尽后再回退完整正权重池。
 * @param {Array<{tab: string, pool: Array<Object>, poolWeight?: number}>} sources 来源列表
 * @param {Object} [options]
 * @returns {{ items: Array<Object>, zeroWeight: boolean, exhaustedFallback: boolean }}
 */
export function rollFromSources(sources, {
    amount = 1,
    weighted = true,
    customWeights = null,
    mixMode = "ratio",
    excludeUuids = null,
    uniqueWithinDraw = false,
    rng = Math.random
} = {}) {
    const validSources = (Array.isArray(sources) ? sources : [])
        .filter(src => src && Array.isArray(src.pool) && src.pool.length > 0)
        .map(src => {
            const rawWeight = Number(src.poolWeight);
            const poolWeight = Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1;
            return { tab: String(src.tab || ""), pool: src.pool, poolWeight };
        });

    if (validSources.length === 0) {
        return { items: [], zeroWeight: false, exhaustedFallback: false };
    }

    const mode = normalizeMixMode(mixMode);
    if (validSources.length === 1 || mode === "natural") {
        const merged = validSources.flatMap(src => src.pool);
        return rollWeightedItems(merged, {
            amount,
            weighted,
            customWeights,
            excludeUuids,
            uniqueWithinDraw,
            rng
        });
    }

    const weightOptions = { weighted, customWeights };
    const positiveSources = validSources
        .map(src => {
            let fullWeight = 0;
            for (const item of src.pool) fullWeight += getItemDrawWeight(item, weightOptions);
            return { ...src, fullWeight };
        })
        .filter(src => src.poolWeight > 0 && src.fullWeight > 0);

    if (positiveSources.length === 0) {
        return { items: [], zeroWeight: true, exhaustedFallback: false };
    }

    const targetAmount = normalizeDrawAmount(amount);
    const useDedup = Boolean(excludeUuids || uniqueWithinDraw);
    const blocked = excludeUuids instanceof Set ? excludeUuids : (useDedup ? new Set() : null);
    const results = [];
    let exhaustedFallback = false;

    const pickSource = (list) => {
        let total = 0;
        for (const src of list) total += src.poolWeight;
        if (total <= 0) return null;
        let cursor = rng() * total;
        for (const src of list) {
            cursor -= src.poolWeight;
            if (cursor < 0) return src;
        }
        return list.findLast(src => src.poolWeight > 0) || null;
    };

    for (let i = 0; i < targetAmount; i++) {
        let selected = null;
        if (blocked) {
            const availSources = positiveSources
                .map(src => ({
                    ...src,
                    remaining: src.pool.filter(item => !item.uuid || !blocked.has(item.uuid))
                }))
                .filter(src => src.remaining.some(item => getItemDrawWeight(item, weightOptions) > 0));

            if (availSources.length > 0) {
                const chosenSrc = pickSource(availSources);
                selected = chosenSrc ? pickOneWeighted(chosenSrc.remaining, weightOptions, rng) : null;
            }
            if (!selected) {
                exhaustedFallback = true;
                const fallbackSrc = pickSource(positiveSources);
                selected = fallbackSrc ? pickOneWeighted(fallbackSrc.pool, weightOptions, rng) : null;
            }
        } else {
            const chosenSrc = pickSource(positiveSources);
            selected = chosenSrc ? pickOneWeighted(chosenSrc.pool, weightOptions, rng) : null;
        }
        if (!selected) break;
        if (blocked && selected.uuid) blocked.add(selected.uuid);
        results.push(cloneValue(selected));
    }

    return { items: results, zeroWeight: false, exhaustedFallback };
}

/**
 * 裁剪为网络传输所需的轻量候选快照，避免把整份武学 moves/描述等无关字段塞进 socket 负载。
 * @param {Object} item 索引条目
 * @returns {Object}
 */
export function compactDrawEntry(item) {
    const sys = item?.system ?? {};
    const compactSys = {};
    if (sys.quality !== undefined) compactSys.quality = sys.quality;
    if (sys.tier !== undefined) compactSys.tier = sys.tier;
    if (sys.type !== undefined) compactSys.type = sys.type;
    return {
        uuid: item.uuid,
        name: item.name,
        img: item.img || "icons/svg/item-bag.svg",
        type: item.type,
        system: compactSys
    };
}

/**
 * 将不同物品体系的品质统一为抽取演出与战利品卡所需的表现数据。
 * @param {Object} item 索引条目
 * @returns {{ colorClass: string, drawClass: string, label: string, nameKey: string, power: number }}
 */
export function buildRarityPresentation(item) {
    const sys = item?.system ?? {};

    if (item?.type === "wuxue" || item?.type === "neigong") {
        const rawTier = Number(sys.tier ?? 1);
        const tier = Number.isFinite(rawTier) ? Math.min(3, Math.max(1, rawTier)) : 1;
        const tiers = {
            1: {
                colorClass: "tier-1", drawClass: "tier-1", label: t("XJZL.Tiers.1").substring(0, 1),
                nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Tier1", power: 1
            },
            2: {
                colorClass: "tier-2", drawClass: "tier-2", label: t("XJZL.Tiers.2").substring(0, 1),
                nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Tier2", power: 4
            },
            3: {
                colorClass: "tier-3", drawClass: "tier-3", label: t("XJZL.Tiers.3").substring(0, 1),
                nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Tier3", power: 6
            }
        };
        return tiers[tier];
    }

    if (item?.type === "creature") {
        const rank = CREATURE_GRADE_RANK[sys.type] ?? 1;
        const grades = {
            1: {
                colorClass: "tier-1", drawClass: "tier-1", label: t("XJZL.Creature.Types.Fan").substring(0, 1),
                nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Beast1", power: 1
            },
            2: {
                colorClass: "tier-2", drawClass: "tier-2", label: t("XJZL.Creature.Types.Meng").substring(0, 1),
                nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Beast2", power: 4
            },
            3: {
                colorClass: "tier-3", drawClass: "tier-3", label: t("XJZL.Creature.Types.Zhen").substring(0, 1),
                nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Beast3", power: 6
            }
        };
        return grades[rank];
    }

    if (item?.type === "trait") {
        const typeKey = globalThis.CONFIG?.XJZL?.traitTypes?.[sys.type];
        return {
            colorClass: "rank-jin",
            drawClass: "trait",
            label: typeKey ? t(typeKey).substring(0, 2) : t("XJZL.Trait").substring(0, 2),
            nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Trait",
            power: 4
        };
    }

    const rawQuality = Number(sys.quality ?? 0);
    const quality = Number.isFinite(rawQuality) ? Math.min(4, Math.max(0, rawQuality)) : 0;
    const qualities = {
        0: {
            colorClass: "quality-0", drawClass: "quality-0", label: t("XJZL.Qualities.0").substring(0, 1),
            nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Quality0", power: 0
        },
        1: {
            colorClass: "quality-1", drawClass: "quality-1", label: t("XJZL.Qualities.1").substring(0, 1),
            nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Quality1", power: 1
        },
        2: {
            colorClass: "quality-2", drawClass: "quality-2", label: t("XJZL.Qualities.2").substring(0, 1),
            nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Quality2", power: 2
        },
        3: {
            colorClass: "quality-3", drawClass: "quality-3", label: t("XJZL.Qualities.3").substring(0, 1),
            nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Quality3", power: 4
        },
        4: {
            colorClass: "quality-4", drawClass: "quality-4", label: t("XJZL.Qualities.4").substring(0, 1),
            nameKey: "XJZL.CompendiumBrowser.Draw.Rarity.Quality4", power: 5
        }
    };
    return qualities[quality];
}

/** 解析用户用于战利品卡展示的头像与归属名。 */
export function resolveUserDrawerProfile(user) {
    if (!user) {
        return {
            userId: "",
            name: t("XJZL.CompendiumBrowser.Random.DefaultAlias"),
            subName: "",
            avatar: "icons/svg/mystery-man.svg",
            isPlayer: false
        };
    }
    const actor = user.character || null;
    const name = actor?.name || user.name || t("XJZL.CompendiumBrowser.Random.DefaultAlias");
    const subName = actor?.name && user.name && actor.name !== user.name ? user.name : "";
    const avatar = actor?.img || user.avatar || "icons/svg/mystery-man.svg";
    return {
        userId: user.id || "",
        name,
        subName,
        avatar,
        isPlayer: !user.isGM
    };
}

/**
 * 构造升级版战利品聊天卡渲染数据。
 * @param {Array<Object>} items 最终获得的物品列表
 * @param {Object} [options]
 * @param {string} [options.title] 卡片标题
 * @param {string} [options.alias] 聊天说话人别名
 * @param {"chest"|"archive"} [options.theme="archive"] 战利品来源主题
 * @param {Object|null} [options.drawer] 明确指定抽取者信息
 * @param {number} [options.totalRolled] 原始抽出的总数（N 选 K 时 > items.length）
 * @returns {Object}
 */
export function buildLootCardRenderData(items, {
    title = "",
    alias = "",
    theme = "archive",
    drawer = null,
    totalRolled = 0
} = {}) {
    const safeItems = Array.isArray(items) ? items : [];
    let highestRarity = "quality-0";
    let highestPower = -1;

    const mappedItems = safeItems.map(item => {
        const rarity = buildRarityPresentation(item);
        if (rarity.power > highestPower) {
            highestPower = rarity.power;
            highestRarity = rarity.drawClass;
        }
        const docPrefix = item.type === "creature" ? "Actor" : "Item";
        const rawRarityName = t(rarity.nameKey);
        return {
            uuid: item.uuid,
            name: item.name,
            img: item.img || "icons/svg/item-bag.svg",
            type: item.type,
            typeLabel: t(`TYPES.${docPrefix}.${item.type}`),
            dragType: docPrefix,
            colorClass: rarity.colorClass || RARITY_COLOR_CLASS_BY_DRAW[rarity.drawClass] || "quality-0",
            drawClass: rarity.drawClass,
            label: rarity.label,
            rarityName: rawRarityName.split("·")[0].trim()
        };
    });

    const normalizedTheme = theme === "chest" ? "chest" : "archive";
    const sealMap = { chest: "匣", archive: "阁" };
    const sourceLabelMap = {
        chest: t("XJZL.UI.Chat.LootCard.SourceChest"),
        archive: t("XJZL.UI.Chat.LootCard.SourceArchive")
    };

    const resolvedDrawer = drawer
        ? {
            name: drawer.name || drawer.userName || alias || t("XJZL.CompendiumBrowser.Random.DefaultAlias"),
            subName: drawer.subName || (drawer.actorName && drawer.userName && drawer.actorName !== drawer.userName ? drawer.userName : ""),
            avatar: drawer.avatar || "icons/svg/mystery-man.svg",
            isPlayer: Boolean(drawer.isPlayer)
        }
        : resolveUserDrawerProfile(globalThis.game?.user);

    // 若调用方未显式传入 drawer 且是 GM 自抽，标题副归属优先展示 alias，保留既有习惯
    if (!drawer && globalThis.game?.user?.isGM && alias) {
        resolvedDrawer.name = alias;
        resolvedDrawer.subName = globalThis.game?.user?.name || "";
        resolvedDrawer.isPlayer = false;
    }

    const pickedCount = mappedItems.length;
    const rolledTotal = Math.max(pickedCount, Math.floor(Number(totalRolled) || 0));
    const isPickMode = rolledTotal > pickedCount;
    const summaryText = isPickMode
        ? t("XJZL.UI.Chat.LootCard.PickedSummary", { total: rolledTotal, count: pickedCount })
        : t("XJZL.UI.Chat.LootCard.Success", { count: pickedCount });

    return {
        title: title || t("XJZL.CompendiumBrowser.Random.Title"),
        theme: normalizedTheme,
        sealChar: sealMap[normalizedTheme],
        sourceLabel: sourceLabelMap[normalizedTheme],
        highestRarity,
        drawer: resolvedDrawer,
        isPickMode,
        totalRolled: rolledTotal,
        pickedCount,
        summaryText,
        items: mappedItems
    };
}

/**
 * 渲染并发送升级版战利品聊天卡。
 * @param {Array<Object>} items 物品列表
 * @param {Object} [options] 见 buildLootCardRenderData + alias
 * @returns {Promise<ChatMessage>}
 */
export async function createLootChatCard(items, options = {}) {
    const alias = options.alias || options.drawer?.name || t("XJZL.CompendiumBrowser.Random.DefaultAlias");
    const renderData = buildLootCardRenderData(items, { ...options, alias });
    const content = await renderTpl(LOOT_CARD_TEMPLATE, renderData);
    const speaker = globalThis.ChatMessage?.getSpeaker
        ? ChatMessage.getSpeaker({ alias })
        : { alias };
    const author = options.drawer?.userId || globalThis.game?.user?.id;
    return ChatMessage.create({
        author,
        speaker,
        content,
        flags: { "xjzl-system": { type: "loot-card" } }
    });
}

/** 构造状态文案键映射（GM 进度浮条与提示共用）。 */
const STATUS_LABELS = {
    pending: "XJZL.CompendiumBrowser.Dispatch.StatusPending",
    rolled: "XJZL.CompendiumBrowser.Dispatch.StatusRolled",
    completed: "XJZL.CompendiumBrowser.Dispatch.StatusCompleted",
    recalled: "XJZL.CompendiumBrowser.Dispatch.StatusRecalled"
};

/**
 * 多人派发抽取管理器。
 * 活动 GM 持有 sessions（纯内存，不污染世界设置）；各客户端持有 pendingInvites 并管理浮空入口。
 */
export const CompendiumDrawManager = {
    /** @type {Map<string, Object>} 活动 GM 内存会话 */
    sessions: new Map(),
    /** @type {Map<string, Promise<unknown>>} 按 sessionId 串行化队列 */
    sessionQueues: new Map(),
    /** @type {Map<string, Object>} 本客户端待启封/待择取邀请 */
    pendingInvites: new Map(),
    /** @type {Map<string, Object>} GM 端进度浮条摘要 */
    gmSessionSummaries: new Map(),
    /** @type {Set<string>} 正在启封请求中的 sessionId */
    _openingSessionIds: new Set(),
    /** @type {Set<string>} 已展开详情的 GM 进度卡 ID */
    _gmDockExpandedIds: new Set(),
    /** @type {boolean} 玩家浮空入口是否折叠为角标 */
    _inviteMinimized: false,
    /** @type {Object|null} 注入的 socketlib 实例 */
    _socket: null,
    /** @type {string|null} 上次同步时记录的活动 GM ID */
    _lastActiveGmId: null,
    /** @type {number} 同步请求序号，丢弃 GM 交接后迟到的过期响应 */
    _syncSeq: 0,
    /** @type {boolean} 是否已绑定 userConnected 钩子 */
    _userConnectedBound: false,

    /** 注入 socketlib 实例（setupSocket 时调用；单测可直接替换）。 */
    registerSocket(socket) {
        this._socket = socket || null;
    },

    /** 获取当前可用 socketlib 实例。 */
    _getSocket() {
        return this._socket || globalThis.game?.xjzl?.socket || null;
    },

    /** 判断当前客户端是否为活动 GM。 */
    _isActiveGM() {
        return Boolean(globalThis.game?.users?.activeGM?.isSelf);
    },

    /**
     * 统一向活动 GM 发送事务请求：
     * - 活动 GM 本地直调；
     * - 副 GM 与玩家统一经 executeAsUser 显式投递给 activeGM.id（避免 socketlib v1.1.4 的
     *   executeAsGM 在副 GM 本地误执行并被 isNotActiveGM 拦截返回 null）。
     */
    async _callActiveGM(handlerName, localMethod, payload) {
        const activeGM = globalThis.game?.users?.activeGM;
        if (!activeGM) return null;
        if (activeGM.isSelf) {
            return localMethod === "handleSyncAsGM"
                ? this.handleSyncAsGM(globalThis.game.user?.id)
                : this[localMethod](payload, globalThis.game.user?.id);
        }
        const socket = this._getSocket();
        if (!socket?.executeAsUser) return null;
        return localMethod === "handleSyncAsGM"
            ? socket.executeAsUser(handlerName, activeGM.id)
            : socket.executeAsUser(handlerName, activeGM.id, payload);
    },

    /** 按 sessionId 串行执行事务，防止并发开启破坏去重池或重复发卡。 */
    _enqueueSession(sessionId, operation) {
        const previous = this.sessionQueues.get(sessionId) || Promise.resolve();
        const current = previous
            .catch(err => {
                console.error(`XJZL | 抽取会话队列前序操作失败 [${sessionId}]:`, err);
            })
            .then(operation);
        let queued;
        queued = current.finally(() => {
            if (this.sessionQueues.get(sessionId) === queued) this.sessionQueues.delete(sessionId);
        });
        this.sessionQueues.set(sessionId, queued);
        return queued;
    },

    /** 重置内存状态（仅供单测隔离使用）。 */
    _resetState() {
        this.sessions.clear();
        this.sessionQueues.clear();
        this.pendingInvites.clear();
        this.gmSessionSummaries.clear();
        this._openingSessionIds.clear();
        this._gmDockExpandedIds.clear();
        this._inviteMinimized = false;
        this._lastActiveGmId = null;
        this._syncSeq = 0;
    },

    /* -------------------------------------------- */
    /*  数据裁剪与摘要                              */
    /* -------------------------------------------- */

    /** 构建推送给受邀玩家的邀请摘要（严禁包含候选池或未揭晓结果）。 */
    _buildInvitePayload(session, recipient) {
        const pickCount = normalizePickCount(session.pickCount, session.amount);
        return {
            sessionId: session.id,
            title: session.title,
            alias: session.alias,
            theme: session.theme,
            amount: session.amount,
            pickCount,
            isPickMode: pickCount > 0,
            status: recipient.status,
            createdAt: session.createdAt
        };
    },

    /** 构建推送给 GM 进度浮条的会话摘要。 */
    _buildProgressSummary(session) {
        const recipients = Array.from(session.recipients.values()).map(r => {
            const firstClaimed = r.claimedItems?.[0] || null;
            const summaryItems = (r.claimedItems || []).map(item => item.name).join("、");
            return {
                userId: r.userId,
                displayName: r.actorName || r.userName,
                userName: r.userName,
                avatar: r.avatar,
                status: r.status,
                statusLabel: t(STATUS_LABELS[r.status] || STATUS_LABELS.pending),
                claimedSummary: summaryItems,
                highestRarity: firstClaimed ? buildRarityPresentation(firstClaimed).drawClass : ""
            };
        });

        let completedCount = 0;
        let rolledCount = 0;
        let pendingCount = 0;
        let recalledCount = 0;
        for (const r of recipients) {
            if (r.status === "completed") completedCount++;
            else if (r.status === "rolled") rolledCount++;
            else if (r.status === "recalled") recalledCount++;
            else pendingCount++;
        }

        const total = recipients.length;
        const activeRemaining = pendingCount + rolledCount;
        return {
            sessionId: session.id,
            title: session.title,
            theme: session.theme,
            amount: session.amount,
            pickCount: normalizePickCount(session.pickCount, session.amount),
            uniqueAcrossUsers: Boolean(session.uniqueAcrossUsers),
            createdAt: session.createdAt,
            total,
            completedCount,
            rolledCount,
            pendingCount,
            recalledCount,
            canRecall: activeRemaining > 0,
            allSettled: activeRemaining === 0,
            recipients
        };
    },

    /** 通知所有 GM 更新进度摘要（若无 socket 则本地回退更新）。 */
    async _broadcastProgress(session) {
        const summary = this._buildProgressSummary(session);
        const socket = this._getSocket();
        if (socket?.executeForAllGMs) {
            try {
                await socket.executeForAllGMs("compendiumDrawProgress", summary);
                return summary;
            } catch (err) {
                console.warn("XJZL | 广播抽取进度失败:", err);
            }
        }
        if (globalThis.game?.user?.isGM) this.handleProgressPush(summary);
        return summary;
    },

    /** 向指定用户推送事件。 */
    async _pushToUser(userId, handlerName, payload) {
        const socket = this._getSocket();
        if (!socket?.executeAsUser) return;
        try {
            await socket.executeAsUser(handlerName, userId, payload);
        } catch (err) {
            console.warn(`XJZL | 推送抽取消息给用户 [${userId}] 失败:`, err);
        }
    },

    /* -------------------------------------------- */
    /*  活动 GM 端权威事务                          */
    /* -------------------------------------------- */

    /**
     * 活动 GM：创建一次多人抽取派发会话。
     * @param {Object} request 派发请求
     * @param {string} senderId socketlib 提供的真实发送者 ID
     * @returns {Promise<Object>}
     */
    async handleDispatchAsGM(request, senderId) {
        if (!this._isActiveGM()) return null;
        const sender = game.users.get(senderId);
        if (!sender?.isGM) {
            return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorGmOnly") };
        }

        // 支持多分类 sources 与旧版单 pool 两种请求形态，统一规范化为 sources 数组
        let sources = [];
        if (Array.isArray(request?.sources) && request.sources.length > 0) {
            sources = request.sources
                .map(src => {
                    const pool = (Array.isArray(src?.pool) ? src.pool : [])
                        .filter(entry => entry && typeof entry === "object" && entry.uuid)
                        .map(compactDrawEntry);
                    const rawW = Number(src?.poolWeight);
                    const poolWeight = Number.isFinite(rawW) ? Math.max(0, rawW) : 1;
                    return { tab: String(src?.tab || ""), pool, poolWeight };
                })
                .filter(src => src.pool.length > 0);
        } else {
            const rawPool = Array.isArray(request?.pool) ? request.pool : [];
            const pool = rawPool
                .filter(entry => entry && typeof entry === "object" && entry.uuid)
                .map(compactDrawEntry);
            if (pool.length > 0) {
                sources = [{ tab: String(request?.tab || ""), pool, poolWeight: 1 }];
            }
        }

        if (sources.length === 0) {
            return { ok: false, error: t("XJZL.CompendiumBrowser.State.EmptyPool") };
        }

        const amount = normalizeDrawAmount(request?.amount);
        const pickCount = normalizePickCount(request?.pickCount, amount);
        const weights = normalizeWeights(request?.weights);
        const mixMode = normalizeMixMode(request?.mixMode);
        const primaryTab = sources[0]?.tab || String(request?.tab || "");
        const theme = normalizeDrawTheme(request?.theme, primaryTab);
        const title = String(request?.title || "").trim() || t("XJZL.CompendiumBrowser.Random.Title");
        const alias = String(request?.alias || "").trim() || t("XJZL.CompendiumBrowser.Random.DefaultAlias");
        const uniqueAcrossUsers = Boolean(request?.uniqueAcrossUsers);

        // 预先校验有效总权重，避免派发出去后所有人开箱都是空
        const checkSources = mixMode === "ratio" && sources.length > 1
            ? sources.filter(src => src.poolWeight > 0)
            : sources;
        let fullWeight = 0;
        for (const src of checkSources) {
            for (const item of src.pool) fullWeight += getItemDrawWeight(item, { weighted: true, customWeights: weights });
        }
        if (fullWeight <= 0) {
            return { ok: false, error: t("XJZL.CompendiumBrowser.State.ZeroWeight") };
        }

        const requestedIds = Array.isArray(request?.recipientIds)
            ? [...new Set(request.recipientIds.map(String))]
            : [];
        const recipients = new Map();
        for (const uid of requestedIds) {
            const user = game.users.get(uid);
            if (!user) continue;
            // 不在线玩家跳过（GM 自己测试除外——只要在 users 中存在且 active）
            if (user.active === false) continue;
            const profile = resolveUserDrawerProfile(user);
            recipients.set(uid, {
                userId: uid,
                userName: user.name || profile.name,
                actorName: user.character?.name || "",
                avatar: profile.avatar,
                isPlayer: !user.isGM,
                status: "pending",
                rolledItems: null,
                claimedItems: null,
                exhaustedFallback: false
            });
        }
        if (recipients.size === 0) {
            return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorNoRecipients") };
        }

        const session = {
            id: makeId(),
            tab: primaryTab,
            sources,
            mixMode,
            title,
            alias,
            theme,
            amount,
            pickCount,
            weights,
            uniqueAcrossUsers,
            pool: sources.flatMap(src => src.pool),
            usedUuids: new Set(),
            recipients,
            createdBy: senderId,
            createdAt: Date.now()
        };
        this.sessions.set(session.id, session);

        // 推送给所有受邀者（严禁携带候选池）
        const pushPromises = [];
        for (const [uid, recipient] of recipients) {
            pushPromises.push(this._pushToUser(uid, "compendiumDrawInvite", this._buildInvitePayload(session, recipient)));
        }
        await Promise.all(pushPromises);

        const summary = await this._broadcastProgress(session);
        return { ok: true, sessionId: session.id, summary };
    },

    /**
     * 活动 GM：玩家点击启封宝匣，串行抽取或幂等返回已抽取的结果。
     * @param {{ sessionId: string }} request
     * @param {string} senderId socketlib 提供的真实发送者 ID
     * @returns {Promise<Object>}
     */
    async handleOpenAsGM(request, senderId) {
        const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
        if (!sessionId) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };

        return this._enqueueSession(sessionId, async () => {
            if (!this._isActiveGM()) return null;
            const session = this.sessions.get(sessionId);
            if (!session) {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };
            }
            const recipient = session.recipients.get(senderId);
            if (!recipient) {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorNotInvited") };
            }
            if (recipient.status === "recalled") {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorRecalled") };
            }
            if (recipient.status === "completed") {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorCompleted") };
            }

            let alreadyRolled = true;
            if (recipient.status === "pending") {
                alreadyRolled = false;
                const drawSources = Array.isArray(session.sources) && session.sources.length > 0
                    ? session.sources
                    : [{ tab: session.tab, pool: session.pool, poolWeight: 1 }];
                const rolled = rollFromSources(drawSources, {
                    amount: session.amount,
                    weighted: true,
                    customWeights: session.weights,
                    mixMode: session.mixMode || "ratio",
                    excludeUuids: session.uniqueAcrossUsers ? session.usedUuids : null,
                    uniqueWithinDraw: session.uniqueAcrossUsers
                });
                if (rolled.items.length === 0) {
                    return {
                        ok: false,
                        error: rolled.zeroWeight
                            ? t("XJZL.CompendiumBrowser.State.ZeroWeight")
                            : t("XJZL.CompendiumBrowser.State.EmptyPool")
                    };
                }
                recipient.rolledItems = rolled.items;
                recipient.exhaustedFallback = rolled.exhaustedFallback;
                recipient.status = "rolled";
                await this._broadcastProgress(session);
            }

            const pickCount = normalizePickCount(session.pickCount, recipient.rolledItems.length);
            return {
                ok: true,
                sessionId: session.id,
                title: session.title,
                alias: session.alias,
                theme: session.theme,
                items: cloneValue(recipient.rolledItems),
                pickCount,
                alreadyRolled,
                exhaustedFallback: Boolean(recipient.exhaustedFallback)
            };
        });
    },

    /**
     * 活动 GM：确认领取（全领或 N 选 K 校验后）并发送升级版战利品聊天卡。
     * @param {{ sessionId: string, selectedIndices?: number[] }} request
     * @param {string} senderId socketlib 提供的真实发送者 ID
     * @returns {Promise<Object>}
     */
    async handleClaimAsGM(request, senderId) {
        const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
        if (!sessionId) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };

        return this._enqueueSession(sessionId, async () => {
            if (!this._isActiveGM()) return null;
            const session = this.sessions.get(sessionId);
            if (!session) {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };
            }
            const recipient = session.recipients.get(senderId);
            if (!recipient) {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorNotInvited") };
            }
            if (recipient.status === "completed") {
                return { ok: true, alreadyCompleted: true, claimedCount: recipient.claimedItems?.length || 0 };
            }
            if (recipient.status === "recalled") {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorRecalled") };
            }
            if (recipient.status !== "rolled" || !Array.isArray(recipient.rolledItems) || recipient.rolledItems.length === 0) {
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorNotOpened") };
            }

            const rolledItems = recipient.rolledItems;
            const pickCount = normalizePickCount(session.pickCount, rolledItems.length);
            let claimedItems;

            if (pickCount > 0) {
                const rawIndices = Array.isArray(request?.selectedIndices) ? request.selectedIndices : [];
                if (rawIndices.length !== pickCount) {
                    return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorInvalidPick", { count: pickCount }) };
                }
                const uniqueSet = new Set();
                for (const raw of rawIndices) {
                    const idx = Number(raw);
                    if (!Number.isInteger(idx) || idx < 0 || idx >= rolledItems.length || uniqueSet.has(idx)) {
                        return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorInvalidPick", { count: pickCount }) };
                    }
                    uniqueSet.add(idx);
                }
                claimedItems = [...uniqueSet].sort((a, b) => a - b).map(idx => cloneValue(rolledItems[idx]));
            } else {
                claimedItems = cloneValue(rolledItems);
            }

            recipient.claimedItems = claimedItems;
            recipient.status = "completed";

            const drawer = {
                userId: recipient.userId,
                name: recipient.actorName || recipient.userName,
                userName: recipient.userName,
                actorName: recipient.actorName,
                subName: recipient.actorName && recipient.userName && recipient.actorName !== recipient.userName
                    ? recipient.userName
                    : "",
                avatar: recipient.avatar,
                isPlayer: recipient.isPlayer
            };

            try {
                await createLootChatCard(claimedItems, {
                    alias: session.alias,
                    title: session.title,
                    theme: session.theme,
                    drawer,
                    totalRolled: rolledItems.length
                });
            } catch (err) {
                // 发卡失败回滚状态，允许玩家重试
                recipient.status = "rolled";
                recipient.claimedItems = null;
                console.error("XJZL | 发送战利品聊天卡失败:", err);
                return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorChatFailed") };
            }

            await this._broadcastProgress(session);
            return { ok: true, alreadyCompleted: false, claimedCount: claimedItems.length };
        });
    },

    /**
     * 活动 GM：撤回指定会话内所有尚未领取的邀请（不影响已完成者）。
     * @param {{ sessionId: string }} request
     * @param {string} senderId socketlib 提供的真实发送者 ID
     * @returns {Promise<Object>}
     */
    async handleRecallAsGM(request, senderId) {
        const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
        if (!sessionId) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };

        return this._enqueueSession(sessionId, async () => {
            if (!this._isActiveGM()) return null;
            const sender = game.users.get(senderId);
            if (!sender?.isGM) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorGmOnly") };

            const session = this.sessions.get(sessionId);
            if (!session) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };

            const revokedUsers = [];
            for (const recipient of session.recipients.values()) {
                if (recipient.status === "pending" || recipient.status === "rolled") {
                    recipient.status = "recalled";
                    revokedUsers.push(recipient.userId);
                }
            }

            await Promise.all(revokedUsers.map(uid =>
                this._pushToUser(uid, "compendiumDrawRevoke", { sessionId, title: session.title })
            ));
            const summary = await this._broadcastProgress(session);
            return { ok: true, revokedCount: revokedUsers.length, summary };
        });
    },

    /**
     * 活动 GM：关闭并清理已结束（或先撤回未领）的会话记录。
     * @param {{ sessionId: string }} request
     * @param {string} senderId
     * @returns {Promise<Object>}
     */
    async handleDismissAsGM(request, senderId) {
        const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
        if (!sessionId) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorSessionMissing") };

        return this._enqueueSession(sessionId, async () => {
            if (!this._isActiveGM()) return null;
            const sender = game.users.get(senderId);
            if (!sender?.isGM) return { ok: false, error: t("XJZL.CompendiumBrowser.Dispatch.ErrorGmOnly") };

            const session = this.sessions.get(sessionId);
            if (session) {
                const revokedUsers = [];
                for (const recipient of session.recipients.values()) {
                    if (recipient.status === "pending" || recipient.status === "rolled") {
                        recipient.status = "recalled";
                        revokedUsers.push(recipient.userId);
                    }
                }
                if (revokedUsers.length) {
                    await Promise.all(revokedUsers.map(uid =>
                        this._pushToUser(uid, "compendiumDrawRevoke", { sessionId, title: session.title })
                    ));
                }
                this.sessions.delete(sessionId);
            }

            const socket = this._getSocket();
            if (socket?.executeForAllGMs) {
                try {
                    await socket.executeForAllGMs("compendiumDrawDismissed", sessionId);
                } catch (err) {
                    console.warn("XJZL | 广播关闭抽取进度失败:", err);
                }
            } else if (globalThis.game?.user?.isGM) {
                this.handleDismissPush(sessionId);
            }
            return { ok: true };
        });
    },

    /**
     * 活动 GM：供客户端刷新重连后同步自己未完成的邀请与（GM）进度摘要。
     * @param {string} senderId socketlib 提供的真实发送者 ID
     * @returns {Promise<Object>}
     */
    async handleSyncAsGM(senderId) {
        if (!this._isActiveGM()) return null;
        const user = game.users.get(senderId);
        const invites = [];
        const summaries = [];

        for (const session of this.sessions.values()) {
            const recipient = session.recipients.get(senderId);
            if (recipient && (recipient.status === "pending" || recipient.status === "rolled")) {
                invites.push(this._buildInvitePayload(session, recipient));
            }
            if (user?.isGM) {
                summaries.push(this._buildProgressSummary(session));
            }
        }
        return { ok: true, invites, summaries };
    },

    /* -------------------------------------------- */
    /*  客户端启动与派发入口                        */
    /* -------------------------------------------- */

    /** ready 阶段调用：同步未启封宝匣/进度条，并监听 GM 交接以清理失效残留。 */
    async init() {
        if (!this._userConnectedBound && globalThis.Hooks?.on) {
            this._userConnectedBound = true;
            Hooks.on("userConnected", () => this.onActiveGMCheck());
        }
        await this.syncWithActiveGM();
    },

    /** 清空本客户端缓存的待启封邀请与 GM 进度摘要并刷新浮标。 */
    _clearClientCaches() {
        if (this.pendingInvites.size) {
            this.pendingInvites.clear();
            this.renderInviteDock();
        }
        if (this.gmSessionSummaries.size) {
            this.gmSessionSummaries.clear();
            this._gmDockExpandedIds.clear();
            this.renderGMDock();
        }
    },

    /** 活动 GM 变更时立即清理旧会话/界面并重新同步。 */
    async onActiveGMCheck() {
        // 本机失去活动 GM 身份即废弃本地内存会话，避免 A→B→A 交接后旧派发复活
        if (!this._isActiveGM() && this.sessions.size) {
            this.sessions.clear();
        }
        const nextGmId = globalThis.game?.users?.activeGM?.id || null;
        if (nextGmId === this._lastActiveGmId) return;
        await this.syncWithActiveGM({ clearFirst: true });
    },

    /** 向当前活动 GM 同步并覆盖刷新本客户端待启封邀请与 GM 进度摘要。 */
    async syncWithActiveGM({ clearFirst = false } = {}) {
        const seq = ++this._syncSeq;
        const activeGM = globalThis.game?.users?.activeGM;
        this._lastActiveGmId = activeGM?.id || null;

        if (clearFirst || !activeGM) {
            this._clearClientCaches();
            if (!activeGM) return;
        }

        try {
            const res = await this._callActiveGM("compendiumDrawSync", "handleSyncAsGM");
            // 丢弃 GM 交接后迟到的过期响应，防止旧宝匣写回界面
            if (seq !== this._syncSeq) return;
            if (!res?.ok) {
                this._lastActiveGmId = null;
                return;
            }

            this.pendingInvites.clear();
            for (const invite of res.invites || []) {
                this.pendingInvites.set(invite.sessionId, invite);
            }
            this.renderInviteDock();

            if (globalThis.game?.user?.isGM) {
                this.gmSessionSummaries.clear();
                for (const summary of res.summaries || []) {
                    this.gmSessionSummaries.set(summary.sessionId, summary);
                }
                this.renderGMDock();
            }
        } catch (err) {
            if (seq === this._syncSeq) this._lastActiveGmId = null;
            console.warn("XJZL | 同步未启封机缘失败:", err);
        }
    },

    /**
     * 从浏览器弹窗或公开宏 dispatchDraw 发起多人派发。
     * @param {Object} browser XJZLCompendiumBrowser 实例
     * @param {Object} config 派发配置（amount/pickCount/uniqueAcrossUsers/theme/alias/title/weights/recipientIds/snapshot）
     * @returns {Promise<Object|null>}
     */
    async dispatchFromBrowser(browser, config) {
        if (!game.user?.isGM) {
            ui.notifications?.error(t("XJZL.CompendiumBrowser.Dispatch.ErrorGmOnly"));
            return null;
        }
        const socket = this._getSocket();
        if (!socket || !game.users?.activeGM) {
            ui.notifications?.error(t("XJZL.CompendiumBrowser.Dispatch.ErrorSocketUnavailable"));
            return null;
        }

        const sourceConfigs = Array.isArray(config.sources) && config.sources.length > 0
            ? config.sources
            : (config.snapshot ? [{ ...config.snapshot, poolWeight: 1 }] : []);

        const builtSources = [];
        let totalPoolCount = 0;
        for (const src of sourceConfigs) {
            const filters = browser._normalizeFilters(src.filters || {});
            const rawItems = browser.cachedData?.[src.tab] || [];
            const pool = browser._filterItems(rawItems, filters, src.query ?? "");
            if (pool.length === 0) continue;
            const rawW = Number(src.poolWeight);
            builtSources.push({
                tab: src.tab,
                pool: pool.map(compactDrawEntry),
                poolWeight: Number.isFinite(rawW) ? Math.max(0, rawW) : 1
            });
            totalPoolCount += pool.length;
        }
        if (builtSources.length === 0) {
            ui.notifications?.warn(t("XJZL.CompendiumBrowser.State.EmptyPool"));
            return null;
        }

        const amount = normalizeDrawAmount(config.amount);
        const pickCount = normalizePickCount(config.pickCount, amount);
        const weights = normalizeWeights(config.weights);
        const mixMode = normalizeMixMode(config.mixMode);
        const uniqueAcrossUsers = Boolean(config.uniqueAcrossUsers);
        const recipientIds = Array.isArray(config.recipientIds) ? [...new Set(config.recipientIds.map(String))] : [];
        if (recipientIds.length === 0) {
            ui.notifications?.warn(t("XJZL.CompendiumBrowser.Dispatch.ErrorNoRecipients"));
            return null;
        }

        // 前置校验总权重
        const checkSources = mixMode === "ratio" && builtSources.length > 1
            ? builtSources.filter(src => src.poolWeight > 0)
            : builtSources;
        let totalWeight = 0;
        for (const src of checkSources) {
            for (const item of src.pool) totalWeight += getItemDrawWeight(item, { weighted: true, customWeights: weights });
        }
        if (totalWeight <= 0) {
            ui.notifications?.warn(t("XJZL.CompendiumBrowser.State.ZeroWeight"));
            return null;
        }

        if (uniqueAcrossUsers && totalPoolCount < recipientIds.length * amount) {
            ui.notifications?.warn(t("XJZL.CompendiumBrowser.Dispatch.WarnPoolTight", {
                poolCount: totalPoolCount,
                needed: recipientIds.length * amount
            }));
        }

        const primaryTab = builtSources[0].tab;
        const res = await this._callActiveGM("compendiumDrawDispatch", "handleDispatchAsGM", {
            tab: primaryTab,
            sources: builtSources,
            mixMode,
            amount,
            pickCount,
            weights,
            theme: normalizeDrawTheme(config.theme, primaryTab),
            uniqueAcrossUsers,
            alias: config.alias,
            title: config.title,
            recipientIds
        });

        if (!res?.ok) {
            ui.notifications?.error(res?.error || t("XJZL.CompendiumBrowser.Dispatch.ErrorDispatchFailed"));
            return null;
        }

        ui.notifications?.info(t("XJZL.CompendiumBrowser.Dispatch.Dispatched", {
            title: res.summary?.title || config.title,
            count: res.summary?.total || recipientIds.length
        }));
        return res;
    },

    /* -------------------------------------------- */
    /*  客户端推送接收与 UI 交互                    */
    /* -------------------------------------------- */

    /** 收到 GM 派发邀请。 */
    handleInvitePush(invite) {
        if (!invite?.sessionId) return;
        this.pendingInvites.set(invite.sessionId, invite);
        this._inviteMinimized = false;
        this.renderInviteDock();
    },

    /** 收到 GM 撤回通知。 */
    handleRevokePush(payload = {}) {
        const sessionId = payload.sessionId;
        if (!sessionId || !this.pendingInvites.has(sessionId)) return;
        this.pendingInvites.delete(sessionId);
        this._openingSessionIds.delete(sessionId);
        this.renderInviteDock();
        ui.notifications?.info(t("XJZL.CompendiumBrowser.Dispatch.RevokedNotice", {
            title: payload.title || t("XJZL.CompendiumBrowser.Random.Title")
        }));
    },

    /** GM 收到进度摘要更新。 */
    handleProgressPush(summary) {
        if (!summary?.sessionId || !globalThis.game?.user?.isGM) return;
        this.gmSessionSummaries.set(summary.sessionId, summary);
        this.renderGMDock();
    },

    /** GM 收到会话关闭通知。 */
    handleDismissPush(sessionId) {
        if (!sessionId) return;
        this.gmSessionSummaries.delete(sessionId);
        this._gmDockExpandedIds.delete(sessionId);
        this.renderGMDock();
    },

    /** 玩家点击浮空宝匣启封。 */
    async _onOpenInvite(sessionId) {
        if (this._openingSessionIds.has(sessionId)) return;
        const invite = this.pendingInvites.get(sessionId);
        const socket = this._getSocket();
        if (!invite || !socket) return;

        this._openingSessionIds.add(sessionId);
        const wasPending = invite.status === "pending";
        const card = globalThis.document?.querySelector(`.xjzl-draw-invite-card[data-session-id="${sessionId}"]`);
        if (card) card.classList.add("is-opening");

        try {
            const openPromise = this._callActiveGM("compendiumDrawOpen", "handleOpenAsGM", { sessionId });
            const delayPromise = wasPending && !isReducedMotion()
                ? new Promise(resolve => setTimeout(resolve, OPEN_TRANSITION_MS))
                : Promise.resolve();
            const [res] = await Promise.all([openPromise, delayPromise]);
            // 开箱过渡期间若发生 GM 交接或被撤回，本地邀请已失效，直接放弃后续演出与领取
            if (this.pendingInvites.get(sessionId) !== invite) return;

            if (!res?.ok) {
                ui.notifications?.warn(res?.error || t("XJZL.CompendiumBrowser.Dispatch.ErrorOpenFailed"));
                // 会话不存在或已被撤回/已完成时，清理本地浮标
                this.pendingInvites.delete(sessionId);
                this.renderInviteDock();
                return;
            }

            // 更新本地状态为 rolled（若玩家在 N 选 K 途中点稍后择取，刷新后仍是继续择取）
            invite.status = "rolled";
            invite.pickCount = res.pickCount || 0;
            invite.isPickMode = invite.pickCount > 0 && invite.pickCount < res.items.length;

            const animEnabled = (() => {
                try { return Boolean(game.settings.get("xjzl-system", "enableCompendiumDrawAnimation")); }
                catch { return true; }
            })();

            // 关闭动画且非择取模式：直接完成出卡，不弹全屏遮罩
            if (!animEnabled && !invite.isPickMode) {
                await this._submitClaim(sessionId, res.items.map((_, i) => i), res.title);
                return;
            }

            const browser = globalThis.game?.xjzl?.compendiumBrowser;
            if (!browser?._playDrawAnimation) {
                await this._submitClaim(sessionId, res.items.map((_, i) => i), res.title);
                return;
            }

            // 隐藏浮空卡片以免与全屏舞台重叠
            this._setInviteRootHidden(true);
            let outcome;
            try {
                outcome = await browser._playDrawAnimation(res.items, {
                    title: res.title,
                    pickCount: res.pickCount,
                    skipCinematic: !animEnabled || res.alreadyRolled,
                    allowCancel: invite.isPickMode
                });
            } finally {
                this._setInviteRootHidden(false);
            }

            if (outcome?.confirmed) {
                // 演出/择取期间若发生 GM 交接或撤回，放弃向新 GM 提交已失效的领取请求
                if (this.pendingInvites.get(sessionId) !== invite) return;
                await this._submitClaim(sessionId, outcome.selectedIndices, res.title);
            } else {
                this.renderInviteDock();
            }
        } catch (err) {
            console.error("XJZL | 启封机缘失败:", err);
            ui.notifications?.error(t("XJZL.CompendiumBrowser.Dispatch.ErrorOpenFailed"));
            this.renderInviteDock();
        } finally {
            this._openingSessionIds.delete(sessionId);
        }
    },

    /** 提交确认并移除本地邀请。 */
    async _submitClaim(sessionId, selectedIndices, title) {
        const res = await this._callActiveGM("compendiumDrawClaim", "handleClaimAsGM", {
            sessionId,
            selectedIndices
        });
        if (!res?.ok) {
            ui.notifications?.error(res?.error || t("XJZL.CompendiumBrowser.Dispatch.ErrorClaimFailed"));
            this.renderInviteDock();
            return;
        }
        this.pendingInvites.delete(sessionId);
        this.renderInviteDock();
        ui.notifications?.info(t("XJZL.CompendiumBrowser.Dispatch.ClaimedNotice", {
            title: title || t("XJZL.CompendiumBrowser.Random.Title")
        }));
    },

    /** 切换浮空容器临时显隐（全屏演出期间隐藏）。 */
    _setInviteRootHidden(hidden) {
        const root = globalThis.document?.getElementById(INVITE_ROOT_ID);
        if (root) root.classList.toggle("is-suspended", Boolean(hidden));
    },

    /** 渲染玩家浮空宝匣容器。 */
    async renderInviteDock() {
        const doc = globalThis.document;
        if (!doc?.body) return;
        const seq = (this._inviteRenderSeq = (this._inviteRenderSeq || 0) + 1);

        let root = doc.getElementById(INVITE_ROOT_ID);
        if (this.pendingInvites.size === 0) {
            root?.remove();
            return;
        }

        const invites = Array.from(this.pendingInvites.values())
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
            .map(invite => {
                const ruleText = invite.isPickMode
                    ? t("XJZL.CompendiumBrowser.Dispatch.InvitePickRule", { total: invite.amount, pick: invite.pickCount })
                    : t("XJZL.CompendiumBrowser.Dispatch.InviteCountRule", { count: invite.amount });
                return {
                    ...invite,
                    isChest: true,
                    isRolled: invite.status === "rolled",
                    ruleText,
                    actionLabel: invite.status === "rolled"
                        ? t("XJZL.CompendiumBrowser.Dispatch.ResumePick")
                        : t("XJZL.CompendiumBrowser.Dispatch.OpenChest")
                };
            });

        const html = await renderTpl(INVITE_TEMPLATE, {
            minimized: this._inviteMinimized,
            invites,
            count: invites.length,
            badgeLabel: t("XJZL.CompendiumBrowser.Dispatch.BadgeLabel", { count: invites.length }),
            minimizeLabel: t("XJZL.CompendiumBrowser.Dispatch.Minimize")
        });
        if (seq !== this._inviteRenderSeq) return;

        if (!root) {
            root = doc.createElement("div");
            root.id = INVITE_ROOT_ID;
            root.className = "xjzl-draw-invite-root";
            doc.body.append(root);
        }
        root.innerHTML = html;

        root.querySelectorAll("[data-invite-action='open']").forEach(btn => {
            btn.addEventListener("click", ev => {
                ev.preventDefault();
                this._onOpenInvite(btn.dataset.sessionId);
            });
        });
        root.querySelector("[data-invite-action='minimize']")?.addEventListener("click", ev => {
            ev.preventDefault();
            ev.stopPropagation();
            this._inviteMinimized = true;
            this.renderInviteDock();
        });
        root.querySelector("[data-invite-action='expand']")?.addEventListener("click", ev => {
            ev.preventDefault();
            this._inviteMinimized = false;
            this.renderInviteDock();
        });
    },

    /** 渲染 GM 端极简进度浮条。 */
    async renderGMDock() {
        const doc = globalThis.document;
        if (!doc?.body || !globalThis.game?.user?.isGM) return;
        const seq = (this._gmDockRenderSeq = (this._gmDockRenderSeq || 0) + 1);

        let root = doc.getElementById(GM_DOCK_ROOT_ID);
        if (this.gmSessionSummaries.size === 0) {
            root?.remove();
            return;
        }

        const sessions = Array.from(this.gmSessionSummaries.values())
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
            .map(s => ({
                ...s,
                isChest: true,
                expanded: this._gmDockExpandedIds.has(s.sessionId),
                progressText: t("XJZL.CompendiumBrowser.Dispatch.ProgressCount", {
                    done: s.completedCount,
                    total: s.total
                })
            }));

        const html = await renderTpl(GM_DOCK_TEMPLATE, {
            sessions,
            recallLabel: t("XJZL.CompendiumBrowser.Dispatch.RecallUnclaimed"),
            dismissLabel: t("XJZL.CompendiumBrowser.Dispatch.DismissSession")
        });
        if (seq !== this._gmDockRenderSeq) return;

        if (!root) {
            root = doc.createElement("div");
            root.id = GM_DOCK_ROOT_ID;
            root.className = "xjzl-draw-gm-dock-root";
            doc.body.append(root);
        }
        root.innerHTML = html;

        root.querySelectorAll("[data-dock-action='toggle']").forEach(btn => {
            btn.addEventListener("click", ev => {
                ev.preventDefault();
                const sid = btn.dataset.sessionId;
                if (this._gmDockExpandedIds.has(sid)) this._gmDockExpandedIds.delete(sid);
                else this._gmDockExpandedIds.add(sid);
                this.renderGMDock();
            });
        });
        root.querySelectorAll("[data-dock-action='recall']").forEach(btn => {
            btn.addEventListener("click", async ev => {
                ev.preventDefault();
                const res = await this._callActiveGM("compendiumDrawRecall", "handleRecallAsGM", { sessionId: btn.dataset.sessionId });
                if (!res?.ok) ui.notifications?.error(res?.error || t("XJZL.CompendiumBrowser.Dispatch.ErrorRecallFailed"));
            });
        });
        root.querySelectorAll("[data-dock-action='dismiss']").forEach(btn => {
            btn.addEventListener("click", async ev => {
                ev.preventDefault();
                await this._callActiveGM("compendiumDrawDismiss", "handleDismissAsGM", { sessionId: btn.dataset.sessionId });
            });
        });
    }
};
