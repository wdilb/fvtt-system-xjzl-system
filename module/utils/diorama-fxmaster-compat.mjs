/**
 * Rutz's Tactics View 与 FXMaster / FXMaster+ 的客户端渲染桥接。
 *
 * 由 `diorama-compat.mjs` 随 2.5D 视图和客户端设置挂载、卸载。
 * 内置天气粒子复用 WeatherOverlay，滤镜与其余已注册粒子使用独立 PIXI 层，区域遮罩按 2.5D 投影生成。
 * 共享场景灯光和全局粒子注册由原模组管理。
 */

const SYSTEM_ID = "xjzl-system";
const DIORAMA_MOD_ID = "rutz-diorama";
const FXMASTER_MOD_ID = "fxmaster";
const FXMASTER_PLUS_MOD_ID = "fxmaster-plus";
const BRIDGE_SETTING = "dioramaFxMasterBridge";
const BRIDGE_CANVAS_CLASS = "xjzl-diorama-fxm-canvas";
const MAX_MASK_CANVAS_DIM = 768;
const MAX_PIXI_DPR = 1.5;

const FXM_DEFAULT_DENSITY = Object.freeze({
    rain: 2.297,
    snow: 0.4,
    snowstorm: 0.72,
    hail: 0.6,
    autumnleaves: 0.5,
    summerleaves: 0.5,
    sakurablossoms: 0.5,
    embers: 0.7,
    fireflies: 0.01,
    clouds: 0.03,
    fog: 0.08,
    bubbles: 0.15,
    stars: 0.3,
    birds: 0.002,
    crows: 0.006,
    eagles: 0.002,
    bats: 0.05,
    rats: 0.006,
    spiders: 0.1,
    sandstorm: 0.5
});

const FXM_DEFAULT_SCALE = Object.freeze({
    sakurablossoms: 0.2,
    sakurabloom: 0.2,
    summerleaves: 0.3
});

// 精确匹配可用立体天气渲染的内置粒子。其余已注册粒子沿用 PIXI 效果，保留自身贴图与行为。
const BUILTIN_WEATHER_KIND_MAP = Object.freeze({
    rain: "rain",
    hail: "hail",
    snow: "snow",
    snowstorm: "snow",
    fog: "fog",
    sandstorm: "fog",
    clouds: "clouds",
    embers: "embers",
    fireflies: "embers",
    autumnleaves: "leaves",
    summerleaves: "leaves",
    sakurablossoms: "leaves",
    sakurabloom: "leaves",
    bubbles: "bubbles",
    stars: "stars",
    birds: "birds",
    crows: "crows",
    eagles: "eagles",
    bats: "bats",
    rats: "rats",
    spiders: "spiders"
});

const SUMMER_LEAF_VARIANT_IDS = Object.freeze([
    "aspen-leaf-1", "aspen-leaf-2",
    "beech-leaf-1", "beech-leaf-2",
    "birch-leaf-1", "birch-leaf-2",
    "dandelion-fluff-1", "dogwood-petal-1",
    "elm-leaf-1", "elm-leaf-2",
    "hackberry-leaf-1", "hackberry-leaf-2",
    "horse-chestnut-leaf-1", "horse-chestnut-leaf-2",
    "linden-leaf-1", "linden-leaf-2",
    "maple-leaf-1", "maple-leaf-2",
    "oak-leaf-1", "oak-leaf-2",
    "sweetgum-leaf-1", "sweetgum-leaf-2",
    "sycamore-leaf-1", "sycamore-leaf-2",
    "willow-leaf-1", "willow-leaf-2"
]);

const DEFAULT_SUMMER_LEAF_TEXTURES = Object.freeze(
    SUMMER_LEAF_VARIANT_IDS.map(
        id => `modules/${FXMASTER_PLUS_MOD_ID}/assets/particle-effects/effects/summer-leaves/${id}.webp`
    )
);

const SAKURA_TEXTURES = Object.freeze(
    Array.from({ length: 6 }, (_, i) => `modules/${FXMASTER_PLUS_MOD_ID}/assets/particle-effects/effects/sakura/sakura${i + 1}.webp`)
);

// 剥离 2D 世界空间区域辅助字段，避免独立 PIXI 滤镜按 2D 地图坐标裁切画面
const WORLD_REGION_OPTION_KEYS = new Set([
    "regionMinX",
    "regionMinY",
    "regionMaxX",
    "regionMaxY",
    "regionBounds",
    "regionPolygons",
    "regionShapes",
    "maskSampler",
    "hasMask",
    "maskReady",
    "maskWorldReady",
    "invertMask",
    "maskSoft",
    "uMaskUvFromWorld",
    "maskTexelUV",
    "uRegionShape",
    "uEdges",
    "uEdgeCount",
    "uSdf",
    "uUseSdf"
]);

const regionMaskGridCache = new Map();

/* -------------------------------------------- */
/*  状态探测与客户端设置                           */
/* -------------------------------------------- */

/** 检查第三方模块 `fxmaster` 是否已激活。 */
export function isFxMasterModuleActive() {
    return Boolean(globalThis.game?.modules?.get?.(FXMASTER_MOD_ID)?.active);
}

/** 检查第三方模块 `fxmaster-plus` 是否已激活。 */
export function isFxMasterPlusModuleActive() {
    return Boolean(globalThis.game?.modules?.get?.(FXMASTER_PLUS_MOD_ID)?.active);
}

/** 检查 2.5D × FXMaster 兼容增强客户端开关是否启用。 */
export function isDioramaFxMasterBridgeEnabled() {
    if (!isFxMasterModuleActive()) return false;
    const settings = globalThis.game?.settings;
    if (settings?.settings && typeof settings.settings.has === "function") {
        if (!settings.settings.has(`${SYSTEM_ID}.${BRIDGE_SETTING}`)) return true;
    }
    try {
        const val = settings?.get?.(SYSTEM_ID, BRIDGE_SETTING);
        return val !== false;
    } catch (err) {
        console.debug("XJZL | 读取 2.5D FXMaster 桥接设置失败，已按默认开启处理：", err);
        return true;
    }
}

/**
 * 注册客户端设置 `dioramaFxMasterBridge`。
 * 仅在同时启用 `rutz-diorama` 与 `fxmaster` 时注册，并支持运行时热启停。
 * @param {(enabled: boolean) => void} [onChange] - 设置切换回调
 */
export function registerDioramaFxMasterSetting(onChange) {
    const modActive = Boolean(globalThis.game?.modules?.get?.(DIORAMA_MOD_ID)?.active) && isFxMasterModuleActive();
    const settings = globalThis.game?.settings;
    if (!modActive || typeof settings?.register !== "function") return false;

    const fullKey = `${SYSTEM_ID}.${BRIDGE_SETTING}`;
    if (settings.settings?.has?.(fullKey)) return true;

    const i18n = globalThis.game?.i18n;
    const localize = (key, fallback) => {
        const text = i18n?.localize?.(key);
        return text && text !== key ? text : fallback;
    };

    try {
        settings.register(SYSTEM_ID, BRIDGE_SETTING, {
            name: localize("XJZL.Settings.DioramaFxMasterBridge.Name", "2.5D 视图 FXMaster 兼容增强"),
            hint: localize(
                "XJZL.Settings.DioramaFxMasterBridge.Hint",
                "增强 2.5D 视图中的 FXMaster / FXMaster+ 滤镜、粒子叠加和区域遮罩。仅影响本客户端，关闭后恢复 Rutz's Tactics View 的原有显示。"
            ),
            scope: "client",
            config: true,
            type: Boolean,
            default: true,
            requiresReload: false,
            onChange: value => {
                if (typeof onChange === "function") onChange(value !== false);
            }
        });
        return true;
    } catch (err) {
        console.warn("XJZL | 注册 2.5D FXMaster 兼容设置失败：", err);
        return false;
    }
}

/* -------------------------------------------- */
/*  基础转换与数据采集                             */
/* -------------------------------------------- */

function readOptionNumber(options, key, fallback) {
    const raw = options?.[key];
    const num = Number(raw && typeof raw === "object" && "value" in raw ? raw.value : raw);
    return Number.isFinite(num) ? num : fallback;
}

function readOptionColorHex(color) {
    if (!color) return null;
    if (typeof color === "string") return /^#[0-9a-f]{6}$/i.test(color) ? color : null;
    if (color.apply === false) return null;
    return readOptionColorHex(color.value);
}

function readDioramaWeatherSetting() {
    const settings = globalThis.game?.settings;
    const fullKey = `${DIORAMA_MOD_ID}.weather`;
    if (settings?.settings?.has?.(fullKey) === false) return true;
    try {
        return settings?.get?.(DIORAMA_MOD_ID, "weather") !== false;
    } catch (err) {
        console.debug("XJZL | 读取 rutz-diorama 天气设置失败，已按默认开启处理：", err);
        return true;
    }
}

function isFxMasterDisabledBySetting() {
    const settings = globalThis.game?.settings;
    const disableKey = `${FXMASTER_MOD_ID}.disableAll`;
    const enableKey = `${FXMASTER_MOD_ID}.enable`;
    if (settings?.settings?.has?.(disableKey)) {
        try {
            if (settings.get(FXMASTER_MOD_ID, "disableAll") === true) return true;
        } catch (err) {
            console.debug("XJZL | 读取 fxmaster.disableAll 失败：", err);
        }
    }
    if (settings?.settings?.has?.(enableKey)) {
        try {
            if (settings.get(FXMASTER_MOD_ID, "enable") === false) return true;
        } catch (err) {
            console.debug("XJZL | 读取 fxmaster.enable 失败：", err);
        }
    }
    return false;
}

function clonePlainOptions(value) {
    if (!value || typeof value !== "object") return {};
    try {
        if (typeof globalThis.foundry?.utils?.deepClone === "function") {
            return globalThis.foundry.utils.deepClone(value);
        }
    } catch (err) {
        console.debug("XJZL | deepClone 选项失败，已回退纯字段拷贝：", err);
    }
    if (typeof globalThis.structuredClone === "function") {
        try {
            return structuredClone(value);
        } catch (err) {
            console.debug("XJZL | structuredClone 选项失败，已回退浅拷贝：", err);
        }
    }
    const copy = {};
    for (const [k, v] of Object.entries(value)) {
        if (typeof v === "function" || typeof v === "symbol") continue;
        copy[k] = v;
    }
    return copy;
}

function stableOptionsSignature(value) {
    const seen = new WeakSet();
    try {
        return JSON.stringify(value ?? {}, (key, inner) => {
            if (key === "__fxmFilterContext" || key === "__fxmParticleContext" || WORLD_REGION_OPTION_KEYS.has(key)) {
                return undefined;
            }
            if (typeof inner === "function" || typeof inner === "symbol") return undefined;
            if (!inner || typeof inner !== "object") return inner;
            if (seen.has(inner)) return undefined;
            seen.add(inner);
            if (inner instanceof Set) return Array.from(inner.values());
            if (inner instanceof Map) return Array.from(inner.entries());
            return inner;
        });
    } catch (err) {
        console.debug("XJZL | 计算 FXMaster 选项签名失败，将强制刷新：", err);
        return String(Date.now());
    }
}

/**
 * 判断粒子类型是否归属 2.5D 立体天气层。
 * 使用精确内置白名单映射，确保烟花、特效粒子与用户自定义粒子走原生 PIXI 兜底。
 * @param {string} type - FXMaster 粒子类型名
 * @returns {string|null} WeatherOverlay 种类，返回 null 时转入 PIXI 兜底粒子层
 */
export function resolveWeatherKind(type) {
    const key = String(type ?? "").trim().toLowerCase();
    if (!key) return null;
    return BUILTIN_WEATHER_KIND_MAP[key] ?? null;
}

/**
 * 根据粒子类型补全 FXMaster / FXMaster+ 的贴图配置。
 * @param {string} type - 粒子类型名
 * @param {{ plusActive?: boolean, options?: object }} [opts]
 * @returns {{ tex?: string[], sheet?: { src: string, cols: number, rows: number, n: number } }}
 */
export function resolveFxMasterPictures(type, { plusActive = isFxMasterPlusModuleActive(), options = null } = {}) {
    const key = String(type ?? "").trim().toLowerCase();
    const fxmAssets = `modules/${FXMASTER_MOD_ID}/assets/particle-effects/effects/`;
    const seq = (dir, name, list, pad = 0) => list.map(
        i => `${fxmAssets}${dir}/${name}${pad ? String(i).padStart(pad, "0") : i}.webp`
    );
    const range = n => Array.from({ length: n }, (_, i) => i + 1);

    switch (key) {
        case "autumnleaves":
            return { tex: seq("autumnleaves", "leaf", range(6)) };
        case "clouds":
            return { tex: seq("clouds", "cloud", range(4)) };
        case "bubbles":
            return { tex: [`${fxmAssets}bubbles/bubble.webp`] };
        case "stars":
            return { tex: seq("stars", "star", range(8)) };
        case "birds":
            return { tex: seq("birds", "bird", [1, 2, 3, 2]) };
        case "crows":
            return { tex: seq("crows", "crow", [...Array(20).fill(1), 2, 2, 2, 3, 3, 4, 4, 3, 3, 2, 2, 2]) };
        case "bats":
            return { tex: seq("bats", "bat", [1, 2, 3, 4, 5, 5, 4, 3, 2]) };
        case "rats":
            return { tex: seq("rats", "rat", range(5)) };
        case "spiders":
            return { tex: seq("spiders", "spider", range(25), 2) };
        case "eagles":
            return { sheet: { src: `${fxmAssets}eagles/eagle.webp`, cols: 5, rows: 4, n: 20 } };
        case "sakurablossoms":
        case "sakurabloom":
            return plusActive ? { tex: Array.from(SAKURA_TEXTURES) } : {};
        case "summerleaves": {
            if (!plusActive) return {};
            try {
                const SummerLeavesClass = globalThis.CONFIG?.fxmaster?.particleEffects?.summerleaves;
                const dynamic = typeof SummerLeavesClass?.selectedLeafTextures === "function"
                    ? SummerLeavesClass.selectedLeafTextures(options ?? {})
                    : null;
                if (Array.isArray(dynamic) && dynamic.length > 0) return { tex: dynamic };
            } catch (err) {
                console.debug("XJZL | 读取 FXMaster+ 夏叶动态贴图列表失败，已使用内置列表：", err);
            }
            return { tex: Array.from(DEFAULT_SUMMER_LEAF_TEXTURES) };
        }
        default:
            return {};
    }
}

function readBehaviorEdgeFade(behavior) {
    if (!behavior) return 0;
    const raw = behavior.system?._edgeFadePercent
        ?? behavior.system?.edgeFadePercent
        ?? behavior.getFlag?.(FXMASTER_MOD_ID, "edgeFadePercent")
        ?? behavior.flags?.[FXMASTER_MOD_ID]?.edgeFadePercent
        ?? 0;
    const num = Number(raw);
    return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0;
}

function readRegionDoc(placeableOrDoc) {
    if (!placeableOrDoc) return null;
    return placeableOrDoc.document ?? placeableOrDoc;
}

function readRegionPlaceable(regionOrDoc) {
    if (!regionOrDoc) return null;
    if (regionOrDoc.document) return regionOrDoc;
    if (regionOrDoc.object) return regionOrDoc.object;
    const id = regionOrDoc.id;
    return (id ? globalThis.canvas?.regions?.placeables?.find?.(p => p?.id === id || p?.document?.id === id) : null)
        ?? regionOrDoc;
}

function isRegionRelevantToCurrentLevel(regionDoc) {
    const levelId = globalThis.canvas?.level?.id;
    const levels = regionDoc?.levels;
    const count = levels?.size ?? levels?.length ?? 0;
    if (!levelId || !count) return true;
    return levels.has ? levels.has(levelId) : Boolean(levels.includes?.(levelId));
}

function fallbackParseBehaviorEffects(behavior, kind) {
    const system = behavior?.system;
    const registry = kind === "filter"
        ? (globalThis.CONFIG?.fxmaster?.filterEffects ?? {})
        : { ...(globalThis.CONFIG?.fxmaster?.legacyParticleEffects ?? {}), ...(globalThis.CONFIG?.fxmaster?.particleEffects ?? {}) };
    const results = {};

    if (system && typeof system === "object") {
        for (const [type, def] of Object.entries(registry)) {
            if (!system[`${type}_enabled`]) continue;
            const opts = {};
            const params = def?.parameters ?? {};
            for (const [pKey, schema] of Object.entries(params)) {
                if (schema?.sceneOnly || schema?.type === "filter-actions") continue;
                const flatKey = `${type}_${pKey}`;
                if (schema?.type === "color") {
                    if (flatKey in system || `${flatKey}_apply` in system) {
                        opts[pKey] = { apply: system[`${flatKey}_apply`], value: system[flatKey] };
                    }
                } else if (schema?.type === "range-dual") {
                    if (`${flatKey}_min` in system || `${flatKey}_max` in system) {
                        opts[pKey] = { min: system[`${flatKey}_min`], max: system[`${flatKey}_max`] };
                    }
                } else if (flatKey in system && system[flatKey] !== undefined && system[flatKey] !== null) {
                    opts[pKey] = system[flatKey];
                }
            }
            if (kind === "filter" && "fadePercent" in system && system.fadePercent != null) {
                opts.fadePercent = system.fadePercent;
            }
            results[type] = { type, options: opts };
        }
        if (Object.keys(results).length > 0) return results;
    }

    const flagKey = kind === "filter" ? "filters" : "particleEffects";
    const fromBehavior = behavior?.getFlag?.(FXMASTER_MOD_ID, flagKey) ?? behavior?.flags?.[FXMASTER_MOD_ID]?.[flagKey];
    if (fromBehavior && typeof fromBehavior === "object") return fromBehavior;
    return null;
}

function isDarknessActiveFallback(options, darkness) {
    const enabled = options?.darknessActivationEnabled === true
        || options?.darknessActivation?.enabled === true;
    if (!enabled) return true;
    const range = options?.darknessActivationRange ?? options?.darknessActivation;
    const min = Number(range?.min ?? 0);
    const max = Number(range?.max ?? 1);
    const d = Number.isFinite(Number(darkness)) ? Number(darkness) : 0;
    return d + 1e-4 >= min && d - 1e-4 <= max;
}

function fallbackCollectEffectDefs(scene) {
    const out = [];
    if (!scene) return out;
    const fxFlags = scene.flags?.[FXMASTER_MOD_ID] ?? {};
    const darkness = Number(globalThis.canvas?.environment?.darknessLevel ?? scene?.environment?.darknessLevel ?? scene?.darkness ?? 0);

    for (const [id, entry] of Object.entries(fxFlags.effects ?? {})) {
        if (!entry?.type) continue;
        const opts = entry.options ?? {};
        if (!isDarknessActiveFallback(opts, darkness)) continue;
        out.push({ scope: "scene", kind: "particle", id, type: entry.type, options: opts });
    }
    for (const [id, entry] of Object.entries(fxFlags.filters ?? {})) {
        if (!entry?.type) continue;
        const opts = entry.options ?? {};
        if (!isDarknessActiveFallback(opts, darkness)) continue;
        out.push({ scope: "scene", kind: "filter", id, type: entry.type, options: opts });
    }

    const regionSources = globalThis.canvas?.regions?.placeables?.length
        ? globalThis.canvas.regions.placeables
        : (scene.regions ?? []);

    for (const item of regionSources) {
        const regionDoc = readRegionDoc(item);
        const placeable = readRegionPlaceable(item);
        if (!regionDoc || !isRegionRelevantToCurrentLevel(regionDoc)) continue;

        const behaviors = regionDoc.behaviors?.contents ?? Array.from(regionDoc.behaviors ?? []);
        let foundBehaviorParticle = false;
        for (const behavior of behaviors) {
            if (!behavior || behavior.disabled) continue;
            const bType = String(behavior.type ?? "");
            if (bType === `${FXMASTER_MOD_ID}.particleEffectsRegion`) {
                foundBehaviorParticle = true;
                const defs = fallbackParseBehaviorEffects(behavior, "particle");
                for (const [type, entry] of Object.entries(defs ?? {})) {
                    const realType = entry?.type ?? type;
                    const opts = entry?.options ?? entry ?? {};
                    if (!isDarknessActiveFallback(opts, darkness)) continue;
                    out.push({
                        scope: "region",
                        kind: "particle",
                        type: realType,
                        options: opts,
                        placeable,
                        behavior
                    });
                }
            } else if (bType === `${FXMASTER_MOD_ID}.filterEffectsRegion`) {
                const defs = fallbackParseBehaviorEffects(behavior, "filter");
                for (const [type, entry] of Object.entries(defs ?? {})) {
                    const realType = entry?.type ?? type;
                    const opts = entry?.options ?? entry ?? {};
                    if (!isDarknessActiveFallback(opts, darkness)) continue;
                    out.push({
                        scope: "region",
                        kind: "filter",
                        type: realType,
                        options: opts,
                        placeable,
                        behavior
                    });
                }
            }
        }

        // 兼容早期将粒子直接写在 region.flags.fxmaster.particleEffects 的存档
        if (!foundBehaviorParticle) {
            const legacyPe = regionDoc.flags?.[FXMASTER_MOD_ID]?.particleEffects;
            const hasActiveFxmBehavior = behaviors.length === 0
                || behaviors.some(b => !b.disabled && String(b.type ?? "").startsWith(FXMASTER_MOD_ID));
            if (legacyPe && hasActiveFxmBehavior) {
                for (const [type, entry] of Object.entries(legacyPe)) {
                    const realType = entry?.type ?? type;
                    const opts = entry?.options ?? entry ?? {};
                    out.push({
                        scope: "region",
                        kind: "particle",
                        type: realType,
                        options: opts,
                        placeable,
                        behavior: null
                    });
                }
            }
        }
    }

    return out;
}

function collectSuppressionRegions(scene) {
    const suppressParticles = [];
    const suppressFilters = [];
    const suppressWeather = [];
    if (!scene) return { suppressParticles, suppressFilters, suppressWeather };

    const gateCheck = globalThis.CONFIG?.fxmaster?.computeRegionGatePass;
    const regionSources = globalThis.canvas?.regions?.placeables?.length
        ? globalThis.canvas.regions.placeables
        : (scene.regions ?? []);

    for (const item of regionSources) {
        const regionDoc = readRegionDoc(item);
        const placeable = readRegionPlaceable(item);
        if (!regionDoc || !isRegionRelevantToCurrentLevel(regionDoc)) continue;
        const behaviors = regionDoc.behaviors?.contents ?? Array.from(regionDoc.behaviors ?? []);
        for (const behavior of behaviors) {
            if (!behavior || behavior.disabled) continue;
            const bType = String(behavior.type ?? "");
            const isSuppressParticles = bType === `${FXMASTER_MOD_ID}.suppressSceneParticles`;
            const isSuppressFilters = bType === `${FXMASTER_MOD_ID}.suppressSceneFilters`;
            const isSuppressWeather = bType === "suppressWeather";
            if (!isSuppressParticles && !isSuppressFilters && !isSuppressWeather) continue;

            if (typeof gateCheck === "function") {
                try {
                    if (!gateCheck(placeable, { behaviorType: bType, behaviorId: behavior.id })) continue;
                } catch (err) {
                    console.debug("XJZL | FXMaster Region 门控判定异常，已默认放行：", err);
                }
            }

            const record = {
                region: regionDoc,
                regionId: regionDoc.id ?? placeable?.id ?? "",
                behavior,
                behaviorId: behavior.id ?? "",
                edgeFade: readBehaviorEdgeFade(behavior)
            };
            if (isSuppressParticles || isSuppressWeather) suppressParticles.push(record);
            if (isSuppressFilters || isSuppressWeather) suppressFilters.push(record);
            if (isSuppressWeather) suppressWeather.push(record);
        }
    }
    return { suppressParticles, suppressFilters, suppressWeather };
}

function buildDefinitionUid(def, index) {
    const kind = def.kind;
    const type = String(def.type ?? "");
    if (def.scope === "scene") {
        const id = def.id ?? `${type}_${index}`;
        return `scene:${kind}:${id}`;
    }
    const regionId = readRegionDoc(def.placeable)?.id ?? def.placeable?.id ?? "region";
    const behaviorId = def.behavior?.id ?? "behavior";
    return `region:${kind}:${regionId}:${behaviorId}:${type}`;
}

function buildWeatherLayerFromDef(def, uid, suppressionGrid, { plusActive } = {}) {
    const type = String(def.type ?? "");
    const t = type.toLowerCase();
    const kind = resolveWeatherKind(t);
    if (!kind) return null;

    const o = def.options ?? {};
    const baseDensity = FXM_DEFAULT_DENSITY[t] ?? 0.5;
    const baseScale = FXM_DEFAULT_SCALE[t] ?? 1;
    const dir = readOptionNumber(o, "direction", NaN);
    const regionDoc = def.scope === "region" ? readRegionDoc(def.placeable) : null;
    const area = regionDoc
        ? buildRegionMaskGrid(regionDoc, getDioramaGridMetrics())
        : (suppressionGrid ?? null);

    const layer = {
        uid,
        kind,
        density: Math.max(0.05, Math.min(4, readOptionNumber(o, "density", baseDensity) / baseDensity)),
        speed: readOptionNumber(o, "speed", 1),
        scale: Math.max(0.1, Math.min(5, readOptionNumber(o, "scale", baseScale) / baseScale)),
        alpha: readOptionNumber(o, "alpha", 1),
        dir: Number.isFinite(dir) ? (-dir * Math.PI) / 180 : null,
        tint: readOptionColorHex(o.tint),
        wind: t === "snowstorm" ? 2.6 : 1,
        area,
        ...resolveFxMasterPictures(t, { plusActive, options: o })
    };

    if (/sakura|blossom|petal/.test(t) && !layer.tint) layer.tint = "#f6b8cf";
    if (/firefl/.test(t) && !layer.tint) layer.tint = "#d8ff7a";
    if (/sand|dust/.test(t) && !layer.tint) layer.tint = "#c8a46a";
    return layer;
}

/**
 * 收集当前场景对本客户端生效的粒子、滤镜与抑制区域，供 2.5D 视图渲染。
 * @param {object} [scene] - 当前 Foundry 场景
 * @param {object} [options]
 * @returns {{ weatherLayers: object[], pixiParticles: object[], pixiFilters: object[], suppressParticles: object[], suppressFilters: object[], suppressWeather: object[] }}
 */
export function collectDioramaFxMasterState(scene = globalThis.canvas?.scene, options = {}) {
    const empty = {
        weatherLayers: [],
        pixiParticles: [],
        pixiFilters: [],
        suppressParticles: [],
        suppressFilters: [],
        suppressWeather: []
    };
    if (!scene || !isFxMasterModuleActive()) return empty;
    if (options.respectWeatherSetting !== false && (!readDioramaWeatherSetting() || isFxMasterDisabledBySetting())) return empty;

    const user = options.user ?? globalThis.game?.user;
    const hiddenParticles = new Set(
        (user?.getFlag?.(FXMASTER_MOD_ID, "hiddenParticleEffects") ?? []).map(v => String(v).toLowerCase())
    );
    const hiddenFilters = new Set(
        (user?.getFlag?.(FXMASTER_MOD_ID, "hiddenFilterEffects") ?? []).map(v => String(v).toLowerCase())
    );

    let rawDefs = null;
    const collectApi = globalThis.CONFIG?.fxmaster?.collectActiveEffectDefinitions;
    if (typeof collectApi === "function") {
        try {
            rawDefs = collectApi(scene);
        } catch (err) {
            console.warn("XJZL | 调用 FXMaster collectActiveEffectDefinitions 失败，已降级读取：", err);
            rawDefs = null;
        }
    }
    if (!Array.isArray(rawDefs)) {
        rawDefs = fallbackCollectEffectDefs(scene);
    }

    const { suppressParticles, suppressFilters, suppressWeather } = collectSuppressionRegions(scene);
    const metrics = getDioramaGridMetrics();
    const particleSuppressionGrid = suppressParticles.length > 0 && metrics
        ? buildSuppressionMaskGrid(suppressParticles.map(r => r.region), metrics)
        : null;

    const stackRaw = scene.getFlag?.(FXMASTER_MOD_ID, "stack") ?? scene.flags?.[FXMASTER_MOD_ID]?.stack;
    const stackOrder = new Map();
    if (Array.isArray(stackRaw)) {
        for (let i = 0; i < stackRaw.length; i++) {
            const uid = stackRaw[i]?.uid;
            if (typeof uid === "string" && !stackOrder.has(uid)) stackOrder.set(uid, i);
        }
    }

    const plusActive = options.plusActive ?? isFxMasterPlusModuleActive();
    const particleRegistry = globalThis.CONFIG?.fxmaster?.particleEffects ?? {};
    const filterRegistry = globalThis.CONFIG?.fxmaster?.filterEffects ?? {};

    const weatherLayers = [];
    const pixiParticles = [];
    const pixiFilters = [];

    for (let i = 0; i < rawDefs.length; i++) {
        const def = rawDefs[i];
        if (!def || !def.type) continue;
        const type = String(def.type);
        const typeLower = type.toLowerCase();
        const uid = buildDefinitionUid(def, i);
        const regionDoc = def.scope === "region" ? readRegionDoc(def.placeable) : null;
        const behaviorId = def.behavior?.id ?? null;
        const edgeFade = readBehaviorEdgeFade(def.behavior);

        if (def.kind === "particle") {
            if (hiddenParticles.has(typeLower)) continue;
            const layer = buildWeatherLayerFromDef(def, `fxm:${uid}`, particleSuppressionGrid, { plusActive });
            if (layer) {
                weatherLayers.push(layer);
            } else if (particleRegistry[type] || options.allowUnregisteredParticles) {
                pixiParticles.push({
                    uid,
                    type,
                    scope: def.scope,
                    options: def.options ?? {},
                    region: regionDoc,
                    regionId: regionDoc?.id ?? null,
                    behaviorId,
                    edgeFade,
                    stackIndex: stackOrder.has(uid) ? stackOrder.get(uid) : 10000 + i
                });
            }
        } else if (def.kind === "filter") {
            if (hiddenFilters.has(typeLower)) continue;
            if (!filterRegistry[type] && !options.allowUnregisteredFilters) continue;
            pixiFilters.push({
                uid,
                type,
                scope: def.scope,
                options: def.options ?? {},
                region: regionDoc,
                regionId: regionDoc?.id ?? null,
                behaviorId,
                edgeFade,
                stackIndex: stackOrder.has(uid) ? stackOrder.get(uid) : 10000 + i
            });
        }
    }

    pixiParticles.sort((a, b) => a.stackIndex - b.stackIndex);
    pixiFilters.sort((a, b) => a.stackIndex - b.stackIndex);

    return {
        weatherLayers,
        pixiParticles,
        pixiFilters,
        suppressParticles,
        suppressFilters,
        suppressWeather
    };
}

/* -------------------------------------------- */
/*  2.5D 网格度量和区域位图（立体天气裁切与挖洞）  */
/* -------------------------------------------- */

/** 获取与 `rutz-diorama` 一致的方格坐标基准。 */
export function getDioramaGridMetrics(dimensions = globalThis.canvas?.dimensions) {
    const d = dimensions;
    const size = Number(d?.size) || 0;
    if (!d || !(size > 0)) return null;
    const isSquare = (globalThis.canvas?.grid?.isSquare ?? true) && !globalThis.canvas?.grid?.isHexagonal;
    let ox = Number(d.sceneX) || 0;
    let oy = Number(d.sceneY) || 0;
    let sceneW = Number(d.sceneWidth) || 0;
    let sceneH = Number(d.sceneHeight) || 0;
    if (isSquare) {
        const fx = Math.floor(ox / size + 1e-6) * size;
        const fy = Math.floor(oy / size + 1e-6) * size;
        if (Math.abs(fx - ox) > 0.5 || Math.abs(fy - oy) > 0.5) {
            sceneW += ox - fx;
            sceneH += oy - fy;
            ox = fx;
            oy = fy;
        }
    }
    const cols = Math.max(1, Math.ceil(sceneW / size));
    const rows = Math.max(1, Math.ceil(sceneH / size));
    return { ox, oy, size, cols, rows };
}

function buildRegionContainsTester(region) {
    const tree = region?.polygonTree ?? region?.object?.polygonTree;
    if (typeof tree?.testPoint === "function") {
        return (x, y) => Boolean(tree.testPoint({ x, y }));
    }
    const polys = region?.polygons ?? region?.object?.polygons;
    if (Array.isArray(polys) && polys.length > 0) {
        return (x, y) => polys.some(p => p?.contains?.(x, y));
    }
    if (typeof region?.testPoint === "function") {
        const elev = Number.isFinite(region?.elevation?.bottom) ? region.elevation.bottom : 0;
        return (x, y) => {
            try {
                return Boolean(region.testPoint({ x, y, elevation: elev }));
            } catch (err) {
                console.debug("XJZL | Region testPoint 检测异常：", err);
                return false;
            }
        };
    }
    return null;
}

const regionShapeSigCache = new WeakMap();

function invalidateRegionShapeCache(region) {
    if (region && typeof region === "object") {
        regionShapeSigCache.delete(region);
    }
}

function shapeCacheSignature(region) {
    const shapes = region?._source?.shapes ?? region?.shapes ?? [];
    if (region && typeof region === "object") {
        const cached = regionShapeSigCache.get(region);
        if (cached && cached.shapesRef === shapes) return cached.sig;
    }
    let sig;
    try {
        sig = JSON.stringify(shapes);
    } catch (err) {
        console.debug("XJZL | 序列化 Region 形状签名失败：", err);
        sig = String(shapes?.length ?? 0);
    }
    if (region && typeof region === "object") {
        regionShapeSigCache.set(region, { shapesRef: shapes, sig });
    }
    return sig;
}

/**
 * 为单个 Region 构建半格步长的 2.5D 天气位图。
 * @param {object} region - RegionDocument
 * @param {object} metrics - `getDioramaGridMetrics()` 返回值
 * @param {{ invert?: boolean }} [opts]
 * @returns {{ key: string, res: number, cols: number, rows: number, bits: Uint8Array }|null}
 */
export function buildRegionMaskGrid(region, metrics, { invert = false } = {}) {
    if (!region || !metrics) return null;
    const test = buildRegionContainsTester(region);
    if (!test) return null;

    const res = 2;
    const w = metrics.cols * res;
    const h = metrics.rows * res;
    const key = `${region.id ?? "r"}:${metrics.cols}x${metrics.rows}:${metrics.ox},${metrics.oy}:${invert ? "inv" : "in"}:${shapeCacheSignature(region)}`;
    const cached = regionMaskGridCache.get(key);
    if (cached) return cached;

    const bits = new Uint8Array(w * h);
    for (let r = 0; r < h; r++) {
        const py = metrics.oy + ((r + 0.5) / res) * metrics.size;
        for (let c = 0; c < w; c++) {
            const px = metrics.ox + ((c + 0.5) / res) * metrics.size;
            let inside = false;
            try {
                inside = test(px, py);
            } catch (err) {
                console.debug("XJZL | 构建 Region 格网遮罩点测试异常：", err);
                inside = false;
            }
            bits[r * w + c] = (invert ? !inside : inside) ? 1 : 0;
        }
    }

    const area = { key, res, cols: w, rows: h, bits };
    if (regionMaskGridCache.size > 64) regionMaskGridCache.clear();
    regionMaskGridCache.set(key, area);
    return area;
}

/**
 * 为多个抑制区域构建联合反向挖洞位图（抑制区内为 0，外部为 1）。
 * @param {object[]} regions - 抑制 RegionDocument 数组
 * @param {object} metrics - `getDioramaGridMetrics()` 返回值
 */
export function buildSuppressionMaskGrid(regions, metrics) {
    if (!Array.isArray(regions) || regions.length === 0 || !metrics) return null;
    const grids = regions.map(r => buildRegionMaskGrid(r, metrics, { invert: false })).filter(Boolean);
    if (grids.length === 0) return null;

    const res = 2;
    const w = metrics.cols * res;
    const h = metrics.rows * res;
    const key = `sup:${grids.map(g => g.key).join("+")}`;
    const cached = regionMaskGridCache.get(key);
    if (cached) return cached;

    const bits = new Uint8Array(w * h);
    bits.fill(1);
    for (const g of grids) {
        const len = Math.min(bits.length, g.bits.length);
        for (let i = 0; i < len; i++) {
            if (g.bits[i]) bits[i] = 0;
        }
    }

    const area = { key, res, cols: w, rows: h, bits };
    if (regionMaskGridCache.size > 64) regionMaskGridCache.clear();
    regionMaskGridCache.set(key, area);
    return area;
}

/* -------------------------------------------- */
/*  2.5D 区域多边形屏幕空间投影                   */
/* -------------------------------------------- */

function extractShapePolygonPoints(shape) {
    if (!shape) return null;
    if (Array.isArray(shape.points) && shape.points.length >= 6) {
        return shape.points;
    }
    if (shape.type === "rectangle" || (Number.isFinite(shape.width) && Number.isFinite(shape.height))) {
        const x = Number(shape.x) || 0;
        const y = Number(shape.y) || 0;
        const w = Number(shape.width) || 0;
        const h = Number(shape.height) || 0;
        if (w <= 0 || h <= 0) return null;
        return [x, y, x + w, y, x + w, y + h, x, y + h];
    }
    if (shape.type === "circle" || Number.isFinite(shape.radius)) {
        const cx = Number(shape.x) || 0;
        const cy = Number(shape.y) || 0;
        const r = Number(shape.radius) || 0;
        if (r <= 0) return null;
        const segs = 32;
        const pts = [];
        for (let i = 0; i < segs; i++) {
            const a = (i / segs) * Math.PI * 2;
            pts.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        }
        return pts;
    }
    if (shape.type === "ellipse" || (Number.isFinite(shape.radiusX) && Number.isFinite(shape.radiusY))) {
        const cx = Number(shape.x) || 0;
        const cy = Number(shape.y) || 0;
        const rx = Number(shape.radiusX) || 0;
        const ry = Number(shape.radiusY) || 0;
        if (rx <= 0 || ry <= 0) return null;
        const segs = 32;
        const pts = [];
        for (let i = 0; i < segs; i++) {
            const a = (i / segs) * Math.PI * 2;
            pts.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
        }
        return pts;
    }
    return null;
}

function collectRegionRings(region) {
    const rings = [];
    const polys = region?.polygons ?? region?.object?.polygons;
    if (Array.isArray(polys) && polys.length > 0) {
        for (const poly of polys) {
            if (Array.isArray(poly?.points) && poly.points.length >= 6) {
                rings.push(poly.points);
            }
        }
    }
    if (rings.length === 0 && Array.isArray(region?.shapes)) {
        for (const shape of region.shapes) {
            const pts = extractShapePolygonPoints(shape);
            if (pts) rings.push(pts);
        }
    }
    return rings;
}

function sampleWorldHeight(renderer, gx, gz) {
    try {
        const top = renderer?.topAt?.(gx, gz);
        if (Number.isFinite(top)) return top;
        const ground = renderer?.groundAt?.(gx, gz, 1);
        if (Number.isFinite(ground)) return ground;
    } catch (err) {
        console.debug("XJZL | 采样 2.5D 地形高度失败，已回退地面高度 0：", err);
    }
    return 0;
}

function sampleSubdividedEdge(out, x0, z0, x1, z1, renderer, stepGrid = 0.75, maxSteps = 24) {
    const dist = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.min(maxSteps, Math.ceil(dist / stepGrid)));
    for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const gx = x0 + (x1 - x0) * t;
        const gz = z0 + (z1 - z0) * t;
        const gy = sampleWorldHeight(renderer, gx, gz);
        const p = renderer.project([gx, gy, gz]);
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
            out.push([p.x, p.y]);
        }
    }
}

/**
 * 将 Region 的 2D 多边形按 2.5D 地形表面高度细分并投影到屏幕 CSS 坐标。
 * 使用 `evenodd` 填充时可自动支持带孔洞（hole）的多边形与复合形状。
 * @param {object} region - RegionDocument
 * @param {object} renderer - DioramaRenderer 实例
 * @param {object} metrics - `getDioramaGridMetrics()` 返回值
 * @returns {Array<Array<[number, number]>>} 屏幕空间多边形环数组
 */
export function projectRegionPolygonsToScreen(region, renderer, metrics) {
    if (!region || typeof renderer?.project !== "function" || !metrics) return [];
    const rings = collectRegionRings(region);
    if (rings.length === 0) return [];

    const size = metrics.size;
    const projectedRings = [];

    for (const pts of rings) {
        const count = Math.floor(pts.length / 2);
        if (count < 3) continue;
        const out = [];
        for (let i = 0; i < count; i++) {
            const x0 = (pts[i * 2] - metrics.ox) / size;
            const z0 = (pts[i * 2 + 1] - metrics.oy) / size;
            const j = (i + 1) % count;
            const x1 = (pts[j * 2] - metrics.ox) / size;
            const z1 = (pts[j * 2 + 1] - metrics.oy) / size;
            sampleSubdividedEdge(out, x0, z0, x1, z1, renderer, 0.75, 24);
        }
        if (out.length >= 3) projectedRings.push(out);
    }

    return projectedRings;
}

/**
 * 计算 2D 地图世界像素 `(wx, wy)` 到 2.5D 屏幕 CSS 坐标 `(sx, sy)` 的精确正交仿射矩阵。
 * @param {object} renderer - DioramaRenderer 实例
 * @param {object} metrics - `getDioramaGridMetrics()` 返回值
 * @param {number} [floorY=0] - 平面基准高度
 * @returns {{ a: number, b: number, c: number, d: number, tx: number, ty: number }|null}
 */
export function computeDioramaPlaneMatrix(renderer, metrics, floorY = 0) {
    if (typeof renderer?.project !== "function" || !metrics || !(Number(metrics.size) > 0)) return null;
    const p0 = renderer.project([0, floorY, 0]);
    const px = renderer.project([1, floorY, 0]);
    const pz = renderer.project([0, floorY, 1]);
    if (
        !p0 || !px || !pz
        || !Number.isFinite(p0.x) || !Number.isFinite(p0.y)
        || !Number.isFinite(px.x) || !Number.isFinite(px.y)
        || !Number.isFinite(pz.x) || !Number.isFinite(pz.y)
    ) {
        return null;
    }
    const size = metrics.size;
    const ox = Number(metrics.ox) || 0;
    const oy = Number(metrics.oy) || 0;
    const a = (px.x - p0.x) / size;
    const b = (px.y - p0.y) / size;
    const c = (pz.x - p0.x) / size;
    const d = (pz.y - p0.y) / size;
    const det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
    const tx = p0.x - a * ox - c * oy;
    const ty = p0.y - b * ox - d * oy;
    return { a, b, c, d, tx, ty };
}

function computeDioramaPpu(renderer, cssH) {
    const zoom = Number(renderer?.cam?.zoom);
    if (Number.isFinite(zoom) && zoom > 0 && cssH > 0) {
        return cssH / (2 * zoom);
    }
    if (typeof renderer?.project === "function") {
        const p0 = renderer.project([0, 0, 0]);
        const p1 = renderer.project([1, 0, 0]);
        if (
            p0 && p1
            && Number.isFinite(p0.x) && Number.isFinite(p0.y)
            && Number.isFinite(p1.x) && Number.isFinite(p1.y)
        ) {
            return Math.hypot(p1.x - p0.x, p1.y - p0.y);
        }
    }
    return 0;
}

/**
 * 将 2.5D 棋盘外框按地形表面高度细分并投影到屏幕 CSS 坐标。
 * @param {object} renderer - DioramaRenderer 实例
 * @param {object} metrics - `getDioramaGridMetrics()` 返回值
 * @returns {Array<[number, number]>}
 */
export function projectBoardPolygonToScreen(renderer, metrics) {
    if (typeof renderer?.project !== "function" || !metrics) return [];
    const cols = Number(renderer?.cols) > 0 ? renderer.cols : metrics.cols;
    const rows = Number(renderer?.rows) > 0 ? renderer.rows : metrics.rows;
    if (!(cols > 0) || !(rows > 0)) return [];

    const corners = [
        [0, 0],
        [cols, 0],
        [cols, rows],
        [0, rows]
    ];
    const out = [];
    for (let i = 0; i < corners.length; i++) {
        const [x0, z0] = corners[i];
        const [x1, z1] = corners[(i + 1) % corners.length];
        sampleSubdividedEdge(out, x0, z0, x1, z1, renderer, 0.75, 64);
    }
    return out.length >= 3 ? out : [];
}

function cameraProjectionSignature(renderer, cssW, cssH) {
    const cam = renderer?._lastCam ?? renderer?.cam;
    if (cam?.vp && typeof cam.vp.length === "number") {
        const arr = [];
        for (let i = 0; i < Math.min(16, cam.vp.length); i++) {
            arr.push(Number(cam.vp[i] || 0).toFixed(4));
        }
        return `${cssW}x${cssH}|${arr.join(",")}`;
    }
    const c = renderer?.cam;
    if (!c) return `${cssW}x${cssH}|none`;
    return `${cssW}x${cssH}|${Number(c.x).toFixed(3)},${Number(c.z).toFixed(3)},${Number(c.zoom).toFixed(4)},${Number(c.yaw).toFixed(2)},${Number(c.pitch).toFixed(2)}`;
}

function drawScreenPolygonRings(ctx, rings, scale, fillRule = "evenodd") {
    ctx.beginPath();
    for (const ring of rings) {
        if (!Array.isArray(ring) || ring.length < 3) continue;
        ctx.moveTo(ring[0][0] * scale, ring[0][1] * scale);
        for (let k = 1; k < ring.length; k++) {
            ctx.lineTo(ring[k][0] * scale, ring[k][1] * scale);
        }
        ctx.closePath();
    }
    if (fillRule) ctx.fill(fillRule);
    else ctx.fill();
}

/**
 * 2.5D Region 屏幕空间遮罩缓存器。
 * 根据相机视角、画布尺寸、区域形状和羽化程度复用纹理，缓存失效时重绘并上传。
 */
class DioramaRegionMaskCache {
    constructor() {
        this.entries = new Map();
    }

    _acquireEntry(key, w, h) {
        const PIXI = globalThis.PIXI;
        if (!PIXI) return null;
        let entry = this.entries.get(key);
        if (!entry) {
            if (typeof globalThis.document?.createElement !== "function") return null;
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (!ctx) return null;
            const texture = PIXI.Texture.from(canvas);
            try {
                if (texture.baseTexture) {
                    if (PIXI.SCALE_MODES?.LINEAR !== undefined) texture.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
                    if (PIXI.MIPMAP_MODES?.OFF !== undefined) texture.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
                }
            } catch (err) {
                console.debug("XJZL | 设置 2.5D 遮罩纹理采样模式失败：", err);
            }
            entry = { canvas, ctx, texture, sig: "" };
            this.entries.set(key, entry);
        }
        if (entry.canvas.width !== w || entry.canvas.height !== h) {
            entry.canvas.width = w;
            entry.canvas.height = h;
        }
        return entry;
    }

    _commitEntry(entry, fullSig) {
        try {
            entry.texture.baseTexture?.update?.();
            entry.texture.source?.update?.();
        } catch (err) {
            console.debug("XJZL | 更新 2.5D 遮罩纹理失败：", err);
        }
        entry.sig = fullSig;
        return entry;
    }

    getMaskTexture(key, regions, renderer, metrics, cssW, cssH, { edgeFade = 0, invert = false } = {}) {
        const PIXI = globalThis.PIXI;
        if (!PIXI || !renderer || !metrics || !(cssW > 0) || !(cssH > 0)) return null;
        const list = (Array.isArray(regions) ? regions : [regions]).filter(Boolean);
        if (list.length === 0) return null;

        const scale = Math.min(1, MAX_MASK_CANVAS_DIM / Math.max(1, cssW, cssH));
        const w = Math.max(1, Math.round(cssW * scale));
        const h = Math.max(1, Math.round(cssH * scale));
        const camSig = cameraProjectionSignature(renderer, cssW, cssH);
        const regionsSig = list.map(r => `${r.id ?? ""}:${shapeCacheSignature(r)}`).join("|");
        const fullSig = `${camSig}|${w}x${h}|${edgeFade.toFixed(2)}|${invert ? 1 : 0}|${regionsSig}`;

        const cached = this.entries.get(key);
        if (cached?.sig === fullSig && cached.texture) return cached;

        const entry = this._acquireEntry(key, w, h);
        if (!entry) return null;

        const ctx = entry.ctx;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, w, h);

        if (invert) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, w, h);
        }

        const blurPx = edgeFade > 0 ? Math.max(1, Math.min(28, edgeFade * 24 * scale)) : 0;
        if (blurPx > 0 && "filter" in ctx) {
            ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
        }

        ctx.globalCompositeOperation = invert ? "destination-out" : "source-over";
        ctx.fillStyle = "#ffffff";

        for (const region of list) {
            const rings = projectRegionPolygonsToScreen(region, renderer, metrics);
            if (rings.length === 0) continue;
            drawScreenPolygonRings(ctx, rings, scale, "evenodd");
        }
        ctx.restore();

        return this._commitEntry(entry, fullSig);
    }

    /**
     * 生成 2.5D 棋盘外框（含可选抑制区域挖洞）的屏幕空间遮罩纹理。
     */
    getBoardMaskTexture(key, suppressRegions, renderer, metrics, cssW, cssH, { edgeFade = 0 } = {}) {
        const PIXI = globalThis.PIXI;
        if (!PIXI || !renderer || !metrics || !(cssW > 0) || !(cssH > 0)) return null;
        const supList = (Array.isArray(suppressRegions) ? suppressRegions : [suppressRegions]).filter(Boolean);
        const cols = Number(renderer?.cols) > 0 ? renderer.cols : metrics.cols;
        const rows = Number(renderer?.rows) > 0 ? renderer.rows : metrics.rows;

        const scale = Math.min(1, MAX_MASK_CANVAS_DIM / Math.max(1, cssW, cssH));
        const w = Math.max(1, Math.round(cssW * scale));
        const h = Math.max(1, Math.round(cssH * scale));
        const camSig = cameraProjectionSignature(renderer, cssW, cssH);
        const supSig = supList.map(r => `${r.id ?? ""}:${shapeCacheSignature(r)}`).join("|");
        const fullSig = `board|${camSig}|${w}x${h}|${cols}x${rows}|${edgeFade.toFixed(2)}|${supSig}`;

        const cached = this.entries.get(key);
        if (cached?.sig === fullSig && cached.texture) return cached;

        const boardPts = projectBoardPolygonToScreen(renderer, metrics);
        if (boardPts.length < 3) return null;

        const entry = this._acquireEntry(key, w, h);
        if (!entry) return null;

        const ctx = entry.ctx;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = "#ffffff";
        drawScreenPolygonRings(ctx, [boardPts], scale, null);

        if (supList.length > 0) {
            const blurPx = edgeFade > 0 ? Math.max(1, Math.min(28, edgeFade * 24 * scale)) : 0;
            if (blurPx > 0 && "filter" in ctx) {
                ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
            }
            ctx.globalCompositeOperation = "destination-out";
            ctx.fillStyle = "#ffffff";
            for (const region of supList) {
                const rings = projectRegionPolygonsToScreen(region, renderer, metrics);
                if (rings.length === 0) continue;
                drawScreenPolygonRings(ctx, rings, scale, "evenodd");
            }
        }
        ctx.restore();

        return this._commitEntry(entry, fullSig);
    }

    prune(activeKeys) {
        for (const [key, entry] of this.entries.entries()) {
            if (activeKeys.has(key)) continue;
            try {
                entry.texture?.destroy?.(true);
            } catch (err) {
                console.debug("XJZL | 释放 2.5D 遮罩纹理失败：", err);
            }
            this.entries.delete(key);
        }
    }

    destroy() {
        this.prune(new Set());
    }
}

/* -------------------------------------------- */
/*  2.5D WeatherOverlay 与 Provider 多开补丁       */
/* -------------------------------------------- */

function isCoreWeatherLayer(layer) {
    if (!layer || typeof layer !== "object") return false;
    if (layer.kind === "look" || layer.kind === "lightning") return false;
    // `rutz-diorama` 的 `coreWeather` 仅返回 { kind, density, wind, tint: null }，
    // 而 FXMaster 粒子与雾滤镜必定包含 speed / alpha / scale 字段。
    return !("speed" in layer) && !("alpha" in layer) && !("scale" in layer);
}

function serializeLayerTexturePaths(texList) {
    if (!Array.isArray(texList) || texList.length === 0) return "";
    return texList.map(item => {
        if (typeof item === "string") return item;
        return String(item?.src ?? item?.baseTexture?.resource?.url ?? item?.textureCacheIds?.[0] ?? "");
    }).join(",");
}

function buildWeatherLayerSig(list) {
    const fmt = (v, d = 1) => (Number.isFinite(v) ? v : d).toFixed(2);
    return (list || []).map(l => [
        l.uid ?? l.kind,
        l.kind,
        fmt(l.density),
        fmt(l.alpha),
        fmt(l.speed),
        fmt(l.scale),
        fmt(l.wind),
        l.dir == null ? "" : fmt(l.dir),
        l.tint || "",
        l.area?.key || "",
        serializeLayerTexturePaths(l.tex),
        l.sheet?.src || "",
        fmt(l.period, 0),
        fmt(l.duration, 0),
        fmt(l.brightness, 0),
        fmt(l.saturate),
        fmt(l.contrast),
        fmt(l.sepia, 0),
        fmt(l.tintA, 0)
    ].join(":")).join("|");
}

function installWeatherOverlayMultiLayerPatch(view, stateGetter, { canUsePixiFilters = () => true } = {}) {
    const weather = view?.weather;
    const cfg = view?.cfg;
    if (!weather || typeof weather.set !== "function" || !cfg || typeof cfg.weatherProvider !== "function") {
        return () => {};
    }

    const hadOwnSet = Object.prototype.hasOwnProperty.call(weather, "set");
    const origSet = weather.set;
    const origProvider = cfg.weatherProvider;
    const partsByUidKey = new Map();
    let lastFullSig = null;

    cfg.weatherProvider = function xjzlDioramaWeatherProvider() {
        if (!readDioramaWeatherSetting()) return [];
        const baseList = origProvider.call(this) ?? [];
        const state = stateGetter();
        const usePixiFilters = Boolean(canUsePixiFilters());
        const allowFxMasterFallback = !usePixiFilters && isFxMasterModuleActive() && !isFxMasterDisabledBySetting();
        const metrics = getDioramaGridMetrics();
        const weatherSupGrid = state.suppressWeather.length > 0 && metrics
            ? buildSuppressionMaskGrid(state.suppressWeather.map(r => r.region), metrics)
            : null;

        const out = [];
        let rutzFallbackIdx = 0;
        for (const item of baseList) {
            // Rutz 原生雾效滤镜带 speed 且无 alpha，雾粒子则同时带 alpha
            const isNativeFogFilter = item?.kind === "fog" && "speed" in item && !("alpha" in item);
            // PIXI 桥接初始化失败且 FXMaster 总开关未禁用时，保留 Rutz 原生 look / lightning / fog 降级滤镜
            if (allowFxMasterFallback && (item?.kind === "look" || item?.kind === "lightning" || isNativeFogFilter)) {
                out.push({ ...item, uid: `rutz:${item.kind}:${rutzFallbackIdx++}` });
                continue;
            }
            if (!isCoreWeatherLayer(item)) continue;
            out.push({
                ...item,
                uid: `core:${item.kind}`,
                area: item.area ?? weatherSupGrid ?? null
            });
        }
        for (const layer of state.weatherLayers) {
            out.push(layer);
        }
        return out;
    };

    weather.set = function xjzlDioramaWeatherSet(list) {
        const items = Array.isArray(list) ? list : [];
        const fullSig = buildWeatherLayerSig(items);
        if (fullSig === lastFullSig) return;
        lastFullSig = fullSig;

        const particles = [];
        const globals = [];
        for (const item of items) {
            if (!item || typeof item !== "object") continue;
            if (item.kind === "look" || item.kind === "lightning") globals.push(item);
            else particles.push(item);
        }

        // 将可能发生 `kind|area` 冲突的粒子拆分成多批，复用原生 `origSet` 构造物理与外观定义
        const batches = [];
        const remaining = particles.slice();
        while (remaining.length > 0) {
            const batch = [];
            const usedKeys = new Set();
            for (let i = 0; i < remaining.length;) {
                const item = remaining[i];
                const conflictKey = `${item.kind}|${item.area?.key ?? ""}`;
                if (usedKeys.has(conflictKey)) {
                    i++;
                    continue;
                }
                usedKeys.add(conflictKey);
                batch.push(item);
                remaining.splice(i, 1);
            }
            batches.push(batch);
        }
        if (batches.length === 0) batches.push([]);

        const assembledLayers = [];
        let finalLook = null;
        let finalBolt = null;

        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            const batch = bIdx === batches.length - 1 ? [...batches[bIdx], ...globals] : batches[bIdx];
            // 提前把上一轮的粒子数组放到原 `kind|area` 对应位置，使原生 `origSet` 继承已有粒子不闪烁
            this.layers = [];
            for (const item of batches[bIdx]) {
                const uidKey = `${item.uid ?? item.kind}|${item.area?.key ?? ""}`;
                const prevParts = partsByUidKey.get(uidKey);
                if (prevParts) {
                    this.layers.push({ kind: item.kind, area: item.area ?? null, parts: prevParts });
                }
            }
            this.sig = null;
            origSet.call(this, batch);
            const built = Array.isArray(this.layers) ? this.layers : [];
            for (let k = 0; k < batches[bIdx].length && k < built.length; k++) {
                const layerObj = built[k];
                const uidKey = `${batches[bIdx][k].uid ?? batches[bIdx][k].kind}|${batches[bIdx][k].area?.key ?? ""}`;
                layerObj.uid = batches[bIdx][k].uid ?? batches[bIdx][k].kind;
                partsByUidKey.set(uidKey, layerObj.parts ?? []);
                assembledLayers.push(layerObj);
            }
            if (bIdx === batches.length - 1) {
                finalLook = this.look ?? null;
                finalBolt = this.bolt ?? null;
            }
        }

        // 清理已下线层的缓存，避免长时间切天气积累内存
        const liveKeys = new Set(particles.map(item => `${item.uid ?? item.kind}|${item.area?.key ?? ""}`));
        for (const k of partsByUidKey.keys()) {
            if (!liveKeys.has(k)) partsByUidKey.delete(k);
        }

        this.layers = assembledLayers;
        this.look = finalLook;
        this.bolt = finalBolt;
        this.sig = fullSig;

        const state = stateGetter();
        if (canUsePixiFilters() && state.pixiFilters.length > 0) {
            if (view?.renderer?.canvas?.style) view.renderer.canvas.style.filter = "";
            if (this.tint) this.tint.hidden = true;
        }
    };

    // 立即按新 provider 刷新一次
    try {
        weather.set(cfg.weatherProvider());
    } catch (err) {
        console.warn("XJZL | 初始化 2.5D 多粒子天气同步失败：", err);
    }

    return () => {
        cfg.weatherProvider = origProvider;
        if (hadOwnSet) weather.set = origSet;
        else delete weather.set;
        weather.sig = null;
        partsByUidKey.clear();
        try {
            weather.set(origProvider.call(cfg));
        } catch (err) {
            console.debug("XJZL | 卸载天气补丁后重算天气跳过：", err);
        }
    };
}

/* -------------------------------------------- */
/*  独立 PIXI 滤镜 & 兜底粒子运行时                */
/* -------------------------------------------- */

function prepareViewerFilterOptions(rawOptions, filterContext) {
    const opts = clonePlainOptions(rawOptions);
    for (const key of WORLD_REGION_OPTION_KEYS) delete opts[key];
    // 注入屏幕视口参考矩形，使 Sunlight / Aurora / Fire 等世界坐标滤镜以 2.5D 视口中心对齐，
    // 实际区域边界裁切交由 `maskSampler` 的 2.5D 屏幕空间投影遮罩完成。
    const w = Math.max(1, Number(filterContext?.width) || 1);
    const h = Math.max(1, Number(filterContext?.height) || 1);
    opts.regionMinX = 0;
    opts.regionMinY = 0;
    opts.regionMaxX = w;
    opts.regionMaxY = h;
    opts.__fxmFilterContext = filterContext;
    return opts;
}

function syncFilterMaskUniforms(filter, texture, { invert = false, soft = false, cssW = 1, cssH = 1 } = {}) {
    const u = filter?.uniforms;
    if (!u || typeof u !== "object") return;
    const PIXI = globalThis.PIXI;
    if ("viewSize" in u) {
        if (u.viewSize && typeof u.viewSize.length === "number" && u.viewSize.length >= 2) {
            u.viewSize[0] = cssW;
            u.viewSize[1] = cssH;
        } else {
            u.viewSize = new Float32Array([cssW, cssH]);
        }
    }
    if ("uRegionShape" in u) u.uRegionShape = -1;
    if ("maskWorldReady" in u) u.maskWorldReady = 0;
    if ("uUsePct" in u) u.uUsePct = 0;
    if ("uFadeWorld" in u) u.uFadeWorld = 0;
    if ("uFadePx" in u) u.uFadePx = 0;

    if (texture) {
        if ("maskSampler" in u) u.maskSampler = texture;
        if ("hasMask" in u) u.hasMask = 1;
        if ("maskReady" in u) u.maskReady = 1;
        if ("invertMask" in u) u.invertMask = invert ? 1 : 0;
        if ("maskSoft" in u) u.maskSoft = soft ? 1 : 0;
    } else {
        if ("maskSampler" in u && PIXI?.Texture?.EMPTY) u.maskSampler = PIXI.Texture.EMPTY;
        if ("hasMask" in u) u.hasMask = 0;
        if ("maskReady" in u) u.maskReady = 0;
        if ("invertMask" in u) u.invertMask = 0;
        if ("maskSoft" in u) u.maskSoft = 0;
    }
}

function installFilterInstanceApplyGuard(filter, getMaskSpec) {
    if (!filter || typeof filter.apply !== "function" || filter._xjzlOrigApply) return;
    const origApply = filter.apply;
    filter._xjzlOrigApply = origApply;
    filter.apply = function xjzlDioramaFilterApply(filterManager, input, output, clear, currentState) {
        const spec = getMaskSpec();
        if (spec) syncFilterMaskUniforms(this, spec.texture, spec);
        return origApply.call(this, filterManager, input, output, clear, currentState);
    };
}

function buildSceneParticleDimensions(cssW, cssH) {
    const PIXI = globalThis.PIXI;
    const d = globalThis.canvas?.dimensions;
    const size = Number(d?.size);
    const hasSceneW = Number(d?.sceneWidth) > 0 || Number(d?.width) > 0;
    const hasSceneH = Number(d?.sceneHeight) > 0 || Number(d?.height) > 0;
    if (d && size > 0 && hasSceneW && hasSceneH) {
        const sceneX = Number(d.sceneX) || 0;
        const sceneY = Number(d.sceneY) || 0;
        const sceneWidth = Number(d.sceneWidth) > 0 ? Number(d.sceneWidth) : Number(d.width);
        const sceneHeight = Number(d.sceneHeight) > 0 ? Number(d.sceneHeight) : Number(d.height);
        const width = Number(d.width) > 0 ? Number(d.width) : sceneWidth;
        const height = Number(d.height) > 0 ? Number(d.height) : sceneHeight;
        return {
            width,
            height,
            sceneWidth,
            sceneHeight,
            sceneX,
            sceneY,
            size,
            sceneRect: PIXI?.Rectangle
                ? new PIXI.Rectangle(sceneX, sceneY, sceneWidth, sceneHeight)
                : { x: sceneX, y: sceneY, width: sceneWidth, height: sceneHeight }
        };
    }
    return {
        width: cssW,
        height: cssH,
        sceneWidth: cssW,
        sceneHeight: cssH,
        sceneX: 0,
        sceneY: 0,
        size: 100,
        sceneRect: PIXI?.Rectangle
            ? new PIXI.Rectangle(0, 0, cssW, cssH)
            : { x: 0, y: 0, width: cssW, height: cssH }
    };
}

function isUprightGroundParticle(rec) {
    if (String(rec?.type ?? "").toLowerCase() !== "fireparticles") return false;
    const effect = rec?.effect;
    return Boolean(
        Array.isArray(effect?._fxmManualField?.sprites)
        || Array.isArray(effect?._fxmPersistentField?.sprites)
    );
}

function syncGlowSpriteGeometry(src, glow) {
    if (!src || !glow || glow.destroyed) return;
    glow.visible = src.visible;
    if (src.position && glow.position) {
        if (typeof glow.position.set === "function") glow.position.set(src.position.x, src.position.y);
        else {
            glow.position.x = src.position.x;
            glow.position.y = src.position.y;
        }
    }
    if (src.scale && glow.scale) {
        if (typeof glow.scale.set === "function") glow.scale.set(src.scale.x, src.scale.y);
        else {
            glow.scale.x = src.scale.x;
            glow.scale.y = src.scale.y;
        }
    }
}

const ISOLATED_PARTICLE_STATICS = [
    "syncManualLights",
    "registerManualEffect",
    "unregisterManualEffect",
    "migrateManualPlacementDirections"
];

/**
 * 同步屏蔽粒子类在构造、播放与销毁阶段调用的共享场景写入 / 全局注册静态副作用，
 * 确保客户端 2.5D 视图桥接只作用于本地显示层，不污染 Foundry 共享灯光或标记。
 */
function withIsolatedParticleStatics(EffectClass, fn) {
    if (!EffectClass || typeof EffectClass !== "function") return fn();
    const backups = [];
    for (const methodName of ISOLATED_PARTICLE_STATICS) {
        if (typeof EffectClass[methodName] !== "function") continue;
        const hadOwn = Object.prototype.hasOwnProperty.call(EffectClass, methodName);
        const descriptor = hadOwn ? Object.getOwnPropertyDescriptor(EffectClass, methodName) : null;
        backups.push({ methodName, hadOwn, descriptor });
        Object.defineProperty(EffectClass, methodName, {
            value: () => {},
            configurable: true,
            writable: true,
            enumerable: false
        });
    }
    try {
        return fn();
    } finally {
        for (let i = backups.length - 1; i >= 0; i--) {
            const { methodName, hadOwn, descriptor } = backups[i];
            try {
                if (hadOwn && descriptor) {
                    Object.defineProperty(EffectClass, methodName, descriptor);
                } else {
                    delete EffectClass[methodName];
                }
            } catch (err) {
                console.debug(`XJZL | 还原粒子静态方法「${methodName}」失败：`, err);
            }
        }
    }
}

function resolveViewerManualPlacements(EffectClass, want, scene) {
    const manualOpt = want?.options?.manualPlacement;
    const isManual = manualOpt === true || manualOpt?.value === true;
    if (!isManual || !scene) return null;

    const flagKey = typeof EffectClass?.manualPlacementFlag === "string" && EffectClass.manualPlacementFlag
        ? EffectClass.manualPlacementFlag
        : (String(want?.type ?? "").toLowerCase() === "ghosts" ? "ghostsManualPlacements" : null);
    if (!flagKey) return null;

    let raw = null;
    try {
        raw = scene.getFlag?.(FXMASTER_PLUS_MOD_ID, flagKey) ?? scene.flags?.[FXMASTER_PLUS_MOD_ID]?.[flagKey];
    } catch (err) {
        console.debug("XJZL | 读取手动粒子点位标记失败：", err);
        raw = null;
    }
    const list = Array.isArray(raw) ? raw : [];
    const targetRegionId = want.scope === "region" ? String(want.regionId ?? "") : "";
    const targetBehaviorId = want.scope === "region" ? String(want.behaviorId ?? "") : "";

    return list.filter(p => {
        if (!p || typeof p !== "object") return false;
        const pRegionId = String(p.regionId ?? "");
        if (!targetRegionId) return !pRegionId;
        if (pRegionId !== targetRegionId) return false;
        const pBehaviorId = String(p.behaviorId ?? "");
        return !targetBehaviorId || !pBehaviorId || pBehaviorId === targetBehaviorId;
    });
}

function stableParticleSignature(want, manualPlacements) {
    return stableOptionsSignature({
        options: want?.options ?? {},
        scope: want?.scope ?? "scene",
        regionId: want?.regionId ?? null,
        behaviorId: want?.behaviorId ?? null,
        manualPlacements: manualPlacements ?? null
    });
}

class DioramaPixiFxBridge {
    constructor(view) {
        this.view = view;
        this.destroyed = false;
        this.initFailed = false;
        this.canvasEl = null;
        this.app = null;
        this.sourceSprite = null;
        this.sourceTexture = null;
        this.captureSprite = null;
        this.captureTexture = null;
        this.snapshotRT = null;
        this.hasCapturedFrame = false;
        this.filters = new Map();
        this.particles = new Map();
        this.maskCache = new DioramaRegionMaskCache();
        this.state = {
            weatherLayers: [],
            pixiParticles: [],
            pixiFilters: [],
            suppressParticles: [],
            suppressFilters: [],
            suppressWeather: []
        };
        this.tickerFn = null;
        this.tickerActive = false;
        this.resizeObserver = null;
        this.origRender = null;
        this.hadOwnRender = false;
        this.renderWrapped = false;
        this.cssW = 1;
        this.cssH = 1;
        this.syncQueued = false;
    }

    init() {
        const root = this.view?.root;
        const viewCanvas = this.view?.canvas;
        if (!root || typeof globalThis.document?.createElement !== "function") return;

        const canvasEl = document.createElement("canvas");
        canvasEl.className = BRIDGE_CANVAS_CLASS;
        Object.assign(canvasEl.style, {
            position: "absolute",
            inset: "0",
            width: "100%",
            height: "100%",
            pointerEvents: "none",
            zIndex: "1",
            display: "none"
        });
        if (viewCanvas && viewCanvas.parentElement === root) {
            viewCanvas.after(canvasEl);
        } else {
            root.appendChild(canvasEl);
        }
        this.canvasEl = canvasEl;
        this._measureSize();
        this._installRenderCapture();

        if (typeof globalThis.ResizeObserver === "function") {
            this.resizeObserver = new ResizeObserver(() => this._handleResize());
            this.resizeObserver.observe(root);
        }
    }

    _measureSize() {
        const rect = this.view?.root?.getBoundingClientRect?.() ?? this.view?.canvas?.getBoundingClientRect?.();
        const w = Math.max(1, Math.round(rect?.width || this.view?.canvas?.clientWidth || 1));
        const h = Math.max(1, Math.round(rect?.height || this.view?.canvas?.clientHeight || 1));
        this.cssW = w;
        this.cssH = h;
        return { w, h };
    }

    _handleResize() {
        if (this.destroyed || !this.app) return;
        const prevW = this.cssW;
        const prevH = this.cssH;
        const { w, h } = this._measureSize();
        if (w === prevW && h === prevH) return;
        try {
            this.app.renderer?.resize?.(w, h);
        } catch (err) {
            console.warn("XJZL | 调整 2.5D PIXI 覆盖层尺寸失败：", err);
        }
        this._syncContextSizes();
        if (this.snapshotRT && typeof this.snapshotRT.resize === "function") {
            try {
                this.snapshotRT.resize(w, h);
            } catch (err) {
                console.debug("XJZL | 调整 2.5D 快照 RenderTexture 尺寸失败：", err);
            }
        }
        if (this.filters.size > 0) {
            this._reconcileFilters(this.state.pixiFilters, true);
        }
        if (this.sourceSprite) {
            this.sourceSprite.width = w;
            this.sourceSprite.height = h;
        }
        try {
            if (typeof this.view?.renderer?.version === "number") this.view.renderer.version++;
            this.view?.renderer?.render?.(0);
        } catch (err) {
            console.debug("XJZL | 缩放时主动刷新 2.5D 画面失败：", err);
        }
    }

    canUsePixiFilters() {
        if (this.destroyed || this.initFailed) return false;
        if (this.app && !this.sourceSprite) return false;
        return true;
    }

    _syncContextSizes() {
        if (this.filterContext) {
            this.filterContext.width = this.cssW;
            this.filterContext.height = this.cssH;
        }
        if (this.particleContext?.dimensions) {
            // 原地更新尺寸字段，确保所有已挂载单实例上下文共享同一实时尺寸引用
            Object.assign(this.particleContext.dimensions, buildSceneParticleDimensions(this.cssW, this.cssH));
        }
    }

    _buildParticleContextForSpec(want) {
        if (!this.particleContext) return null;
        if (want?.scope === "region" && want.regionId) {
            return {
                ...this.particleContext,
                regionId: want.regionId,
                behaviorId: want.behaviorId ?? ""
            };
        }
        return this.particleContext;
    }

    _ensureApp() {
        if (this.destroyed || this.initFailed) return false;
        if (this.app) return true;
        const PIXI = globalThis.PIXI;
        if (!PIXI?.Application || !this.canvasEl) {
            this.initFailed = true;
            if (this.canvasEl) this.canvasEl.style.display = "none";
            return false;
        }

        const { w, h } = this._measureSize();
        const dpr = Math.min(MAX_PIXI_DPR, Number(globalThis.window?.devicePixelRatio) || 1);
        try {
            this.app = new PIXI.Application({
                view: this.canvasEl,
                width: w,
                height: h,
                backgroundAlpha: 0,
                antialias: false,
                autoDensity: true,
                resolution: dpr,
                clearBeforeRender: true
            });
            this.app.ticker?.stop?.();
        } catch (err) {
            console.warn("XJZL | 初始化 2.5D FXMaster PIXI 桥接画布失败，已自动降级为模组原生表现：", err);
            this.app = null;
            this.initFailed = true;
            if (this.canvasEl) this.canvasEl.style.display = "none";
            return false;
        }

        const ticker = PIXI.Ticker?.shared ?? this.app.ticker;
        this.filterContext = {
            width: w,
            height: h,
            renderer: this.app.renderer,
            ticker,
            cssToWorld: PIXI.Matrix?.IDENTITY ? PIXI.Matrix.IDENTITY.clone() : null
        };
        this.particleContext = {
            dimensions: buildSceneParticleDimensions(w, h),
            renderer: this.app.renderer,
            ticker,
            cssToWorld: PIXI.Matrix?.IDENTITY ? PIXI.Matrix.IDENTITY.clone() : null
        };

        try {
            if (this.view?.canvas && typeof PIXI.Texture?.from === "function") {
                this.captureTexture = PIXI.Texture.from(this.view.canvas);
                this.captureSprite = new PIXI.Sprite(this.captureTexture);
                this.captureSprite.eventMode = "none";
                this.captureSprite.position?.set?.(0, 0);

                if (typeof PIXI.RenderTexture?.create === "function") {
                    this.snapshotRT = PIXI.RenderTexture.create({
                        width: w,
                        height: h,
                        resolution: this.app.renderer?.resolution ?? dpr
                    });
                    this.sourceTexture = this.snapshotRT;
                } else {
                    this.sourceTexture = this.captureTexture;
                }

                this.sourceSprite = new PIXI.Sprite(this.sourceTexture);
                this.sourceSprite.eventMode = "none";
                this.sourceSprite.position?.set?.(0, 0);
                this.sourceSprite.width = w;
                this.sourceSprite.height = h;
                this.sourceSprite.visible = false;
                this.app.stage.addChildAt(this.sourceSprite, 0);
            }
        } catch (err) {
            console.warn("XJZL | 创建 2.5D 画布捕获纹理失败：", err);
        }

        this.tickerFn = () => this._renderTick();
        return true;
    }

    _installRenderCapture() {
        const renderer = this.view?.renderer;
        if (!renderer || typeof renderer.render !== "function" || this.renderWrapped) return;
        this.hadOwnRender = Object.prototype.hasOwnProperty.call(renderer, "render");
        this.origRender = renderer.render;
        this.renderWrapped = true;
        const bridge = this;
        renderer.render = function xjzlDioramaCapturedRender(...args) {
            const res = bridge.origRender.apply(this, args);
            if (!bridge.destroyed && bridge.filters.size > 0) {
                bridge._captureSourceFrame();
            }
            return res;
        };
    }

    _syncCaptureTextureSize(cw, ch) {
        const tex = this.captureTexture;
        const bt = tex?.baseTexture;
        if (!tex || !bt) return;
        const res = bt.resolution || 1;
        const logicW = cw / res;
        const logicH = ch / res;
        if (bt.realWidth !== cw || bt.realHeight !== ch) {
            if (typeof bt.setRealSize === "function") bt.setRealSize(cw, ch, res);
            else {
                bt.width = logicW;
                bt.height = logicH;
            }
        }
        if (tex.frame && (tex.frame.width !== logicW || tex.frame.height !== logicH)) {
            tex.frame.x = 0;
            tex.frame.y = 0;
            tex.frame.width = logicW;
            tex.frame.height = logicH;
            tex.updateUvs?.();
        }
    }

    _captureSourceFrame() {
        const viewCanvas = this.view?.canvas;
        const renderer = this.app?.renderer;
        if (!this.captureTexture || !viewCanvas || !renderer) return;
        const cw = Number(viewCanvas.width) || 0;
        const ch = Number(viewCanvas.height) || 0;
        if (cw <= 0 || ch <= 0) return;

        try {
            this._syncCaptureTextureSize(cw, ch);
            this.captureTexture.baseTexture?.update?.();
            this.captureTexture.source?.update?.();

            if (this.snapshotRT && this.captureSprite) {
                if (this.snapshotRT.width !== this.cssW || this.snapshotRT.height !== this.cssH) {
                    this.snapshotRT.resize?.(this.cssW, this.cssH);
                }
                this.captureSprite.width = this.cssW;
                this.captureSprite.height = this.cssH;
                // 必须在 view.renderer.render() 同一同步调用栈内渲染到 RenderTexture，
                // 迫使 WebGL 立刻执行 texImage2D 抓帧，避免 preserveDrawingBuffer=false 被清零成黑屏。
                renderer.render(this.captureSprite, { renderTexture: this.snapshotRT, clear: true });
            } else if (typeof renderer.texture?.bind === "function" && this.captureTexture.baseTexture) {
                renderer.texture.bind(this.captureTexture.baseTexture, 0);
            }

            this.hasCapturedFrame = true;
            if (this.sourceSprite && this.filters.size > 0) {
                this.sourceSprite.visible = true;
            }
        } catch (err) {
            console.debug("XJZL | 捕获 2.5D 画布源纹理失败：", err);
        }
    }

    _setTickerActive(active) {
        const ticker = globalThis.PIXI?.Ticker?.shared ?? this.app?.ticker;
        if (!ticker || !this.tickerFn || this.tickerActive === active) return;
        try {
            if (active) ticker.add(this.tickerFn);
            else ticker.remove(this.tickerFn);
            this.tickerActive = active;
        } catch (err) {
            console.warn("XJZL | 切换 2.5D PIXI 渲染循环失败：", err);
        }
    }

    updateState(nextState) {
        if (this.destroyed) return;
        this.state = nextState;
        const needPixi = nextState.pixiFilters.length > 0 || nextState.pixiParticles.length > 0;

        if (!needPixi) {
            this._clearFilters();
            this._clearParticles();
            this.maskCache.destroy();
            this.hasCapturedFrame = false;
            if (this.sourceSprite) {
                this.sourceSprite.filters = null;
                this.sourceSprite.visible = false;
            }
            if (this.canvasEl) this.canvasEl.style.display = "none";
            this._setTickerActive(false);
            return;
        }

        if (!this._ensureApp()) return;
        this._measureSize();
        this._syncContextSizes();
        if (this.canvasEl) this.canvasEl.style.display = "block";

        this._reconcileFilters(nextState.pixiFilters);
        this._reconcileParticles(nextState.pixiParticles);

        if (this.sourceSprite) {
            const hasFilters = this.filters.size > 0;
            this.sourceSprite.width = this.cssW;
            this.sourceSprite.height = this.cssH;
            // 未抓到有效首帧前绝不显示遮挡底图的 sourceSprite
            this.sourceSprite.visible = hasFilters && this.hasCapturedFrame;
            const sceneLoaded = (this.view?.renderer?.cols || 0) > 1 || this.view?.renderer?._drawnSig != null;
            if (hasFilters && !this.hasCapturedFrame && sceneLoaded) {
                // 场景已加载完毕时主动触发一次同帧渲染并立刻抓帧；若仍在 loadScene 途中则等首次真实 render() 自动捕获
                try {
                    if (typeof this.view?.renderer?.version === "number") this.view.renderer.version++;
                    this.view?.renderer?.render?.(0);
                } catch (err) {
                    console.debug("XJZL | 主动触发 2.5D 首帧抓帧失败：", err);
                }
            }
        }

        this._setTickerActive(this.filters.size > 0 || this.particles.size > 0);
    }

    _reconcileFilters(desiredList, forceReconfigure = false) {
        if (!this.sourceSprite) {
            this._clearFilters();
            return;
        }
        const FilterMap = globalThis.CONFIG?.fxmaster?.filterEffects ?? {};
        const desiredByUid = new Map(desiredList.map(d => [d.uid, d]));

        for (const [uid, rec] of this.filters.entries()) {
            const want = desiredByUid.get(uid);
            if (!want || want.type !== rec.type || rec.failed) {
                this._destroyFilterRecord(rec);
                this.filters.delete(uid);
            }
        }

        const orderedFilters = [];
        for (const want of desiredList) {
            const sig = stableOptionsSignature(want.options);
            let rec = this.filters.get(want.uid);
            if (rec && !rec.failed) {
                rec.spec = want;
                rec.lastMaskSpec = null;
                if (forceReconfigure || rec.optionsSig !== sig) {
                    const opts = prepareViewerFilterOptions(want.options, this.filterContext);
                    try {
                        if (typeof rec.filter.configure === "function") rec.filter.configure(opts);
                        else if (typeof rec.filter.applyOptions === "function") rec.filter.applyOptions(opts);
                        rec.optionsSig = sig;
                    } catch (err) {
                        console.warn(`XJZL | 更新 2.5D 滤镜「${want.type}」参数失败，已跳过：`, err);
                        this._destroyFilterRecord(rec);
                        this.filters.delete(want.uid);
                        continue;
                    }
                }
                orderedFilters.push(rec.filter);
                continue;
            }

            const FilterClass = FilterMap[want.type];
            if (typeof FilterClass !== "function") continue;
            try {
                const opts = prepareViewerFilterOptions(want.options, this.filterContext);
                const runtimeCtx = { viewer: true, filterContext: this.filterContext };
                const filter = new FilterClass(opts, `xjzl-diorama-${want.uid}`, runtimeCtx);
                filter.__fxmFilterContext = this.filterContext;
                rec = {
                    uid: want.uid,
                    type: want.type,
                    spec: want,
                    filter,
                    optionsSig: sig,
                    lastMaskSpec: null,
                    failed: false
                };
                installFilterInstanceApplyGuard(filter, () => rec.lastMaskSpec ?? this._resolveMaskSpecForFilter(rec));
                filter.play?.({ prewarm: true });
                this.filters.set(want.uid, rec);
                orderedFilters.push(filter);
            } catch (err) {
                console.warn(`XJZL | 实例化 2.5D 滤镜「${want.type}」失败，已自动降级跳过：`, err);
            }
        }

        if (this.sourceSprite) {
            this.sourceSprite.filters = orderedFilters.length > 0 ? orderedFilters : null;
        }
    }

    _destroyFilterRecord(rec) {
        if (!rec) return;
        rec.lastMaskSpec = null;
        if (!rec.filter) return;
        try {
            rec.filter.stop?.({ skipFading: true });
        } catch (err) {
            console.debug("XJZL | 停止 2.5D 滤镜渐隐异常：", err);
        }
        try {
            rec.filter.destroy?.();
        } catch (err) {
            console.debug("XJZL | 销毁 2.5D 滤镜实例异常：", err);
        }
    }

    _clearFilters() {
        for (const rec of this.filters.values()) this._destroyFilterRecord(rec);
        this.filters.clear();
        if (this.sourceSprite) this.sourceSprite.filters = null;
    }

    _reconcileParticles(desiredList) {
        const ParticleMap = globalThis.CONFIG?.fxmaster?.particleEffects ?? {};
        const scene = globalThis.canvas?.scene;
        const desiredMetaByUid = new Map();
        for (const want of desiredList) {
            const EffectClass = ParticleMap[want.type];
            const manualPlacements = resolveViewerManualPlacements(EffectClass, want, scene);
            const sig = stableParticleSignature(want, manualPlacements);
            desiredMetaByUid.set(want.uid, { want, EffectClass, manualPlacements, sig });
        }

        for (const [uid, rec] of this.particles.entries()) {
            const meta = desiredMetaByUid.get(uid);
            if (!meta || meta.want.type !== rec.type || rec.optionsSig !== meta.sig || rec.failed) {
                this._destroyParticleRecord(rec);
                this.particles.delete(uid);
            } else {
                rec.spec = meta.want;
            }
        }

        for (const want of desiredList) {
            const existing = this.particles.get(want.uid);
            if (existing) {
                existing.spec = want;
                continue;
            }
            const meta = desiredMetaByUid.get(want.uid);
            const EffectClass = meta?.EffectClass;
            if (typeof EffectClass !== "function") continue;
            const PIXI = globalThis.PIXI;
            if (!PIXI?.Container) continue;

            const container = new PIXI.Container();
            container.eventMode = "none";
            this.app.stage.addChild(container);

            const particleContext = this._buildParticleContextForSpec(want);
            const opts = clonePlainOptions(want.options);
            opts.__fxmParticleContext = particleContext;
            if (Array.isArray(meta.manualPlacements)) {
                opts.__fxmViewerManualPlacements = meta.manualPlacements;
            }

            // 部分 FXMaster 粒子在 super() 构造早期就从原型读取 `__fxmParticleContext`
            const proto = EffectClass.prototype;
            const hadOwnCtx = Object.prototype.hasOwnProperty.call(proto, "__fxmParticleContext");
            const prevProtoCtx = hadOwnCtx ? proto.__fxmParticleContext : undefined;
            proto.__fxmParticleContext = particleContext;

            let effect = null;
            try {
                effect = withIsolatedParticleStatics(EffectClass, () => new EffectClass(opts));
            } catch (err) {
                console.warn(`XJZL | 实例化 2.5D 粒子「${want.type}」失败，已自动跳过：`, err);
                try { container.destroy?.({ children: true }); } catch (destroyErr) { console.debug("XJZL | 清理空粒子容器失败：", destroyErr); }
                continue;
            } finally {
                if (hadOwnCtx) proto.__fxmParticleContext = prevProtoCtx;
                else delete proto.__fxmParticleContext;
            }

            try {
                effect.__fxmParticleContext = particleContext;
                effect.__fxmOptions = clonePlainOptions(want.options);
                if (Array.isArray(meta.manualPlacements)) {
                    effect.__fxmViewerManualPlacements = meta.manualPlacements;
                }
                container.addChild(effect);
                withIsolatedParticleStatics(EffectClass, () => effect.play?.({ prewarm: true }));
                this.particles.set(want.uid, {
                    uid: want.uid,
                    type: want.type,
                    EffectClass,
                    spec: want,
                    container,
                    effect,
                    maskSprite: null,
                    optionsSig: meta.sig,
                    failed: false
                });
            } catch (err) {
                console.warn(`XJZL | 启动 2.5D 粒子「${want.type}」失败，已自动跳过：`, err);
                this._destroyParticleRecord({ EffectClass, container, effect, maskSprite: null });
            }
        }

        this._syncParticleStageOrder(desiredList);
    }

    _syncParticleStageOrder(desiredList) {
        const stage = this.app?.stage;
        if (!stage || !Array.isArray(stage.children)) return;

        const orderedContainers = [];
        for (const want of desiredList) {
            const rec = this.particles.get(want.uid);
            if (rec?.container && !rec.failed) orderedContainers.push(rec.container);
        }
        if (orderedContainers.length <= 1 && !this.sourceSprite) return;

        const currentIndices = orderedContainers.map(c => stage.children.indexOf(c));
        const allAttached = currentIndices.every(idx => idx >= 0);
        const alreadyOrdered = allAttached && currentIndices.every((idx, i) => i === 0 || idx > currentIndices[i - 1]);
        const sourceIdx = this.sourceSprite ? stage.children.indexOf(this.sourceSprite) : -1;
        const sourceMisplaced = sourceIdx > 0;
        if (alreadyOrdered && !sourceMisplaced) return;

        if (this.sourceSprite && sourceIdx > 0) {
            if (typeof stage.setChildIndex === "function") {
                stage.setChildIndex(this.sourceSprite, 0);
            } else {
                stage.children.splice(sourceIdx, 1);
                stage.children.unshift(this.sourceSprite);
            }
        }

        for (const container of orderedContainers) {
            if (typeof stage.setChildIndex === "function" && stage.children.includes(container)) {
                stage.setChildIndex(container, stage.children.length - 1);
            } else {
                const idx = stage.children.indexOf(container);
                if (idx >= 0) stage.children.splice(idx, 1);
                stage.addChild(container);
            }
        }
    }

    _destroyParticleRecord(rec) {
        if (!rec) return;
        const EffectClass = rec.EffectClass ?? rec.effect?.constructor;
        try {
            if (rec.container) rec.container.mask = null;
            rec.maskSprite?.parent?.removeChild?.(rec.maskSprite);
            rec.maskSprite?.destroy?.({ texture: false, baseTexture: false });
            withIsolatedParticleStatics(EffectClass, () => {
                rec.effect?.stop?.();
                rec.effect?.destroy?.({ children: true });
            });
            rec.container?.parent?.removeChild?.(rec.container);
            rec.container?.destroy?.({ children: true });
        } catch (err) {
            console.debug("XJZL | 销毁 2.5D 粒子容器异常：", err);
        }
    }

    _clearParticles() {
        for (const rec of this.particles.values()) this._destroyParticleRecord(rec);
        this.particles.clear();
    }

    _resolveMaskSpecForFilter(rec) {
        if (!rec?.spec) return null;
        const renderer = this.view?.renderer;
        const metrics = getDioramaGridMetrics();
        if (!renderer || !metrics) return { texture: null, invert: false, soft: false, cssW: this.cssW, cssH: this.cssH };

        if (rec.spec.scope === "region" && rec.spec.region) {
            const key = `f:${rec.uid}`;
            const entry = this.maskCache.getMaskTexture(key, [rec.spec.region], renderer, metrics, this.cssW, this.cssH, {
                edgeFade: rec.spec.edgeFade,
                invert: false
            });
            return {
                texture: entry?.texture ?? null,
                invert: false,
                soft: rec.spec.edgeFade > 0,
                cssW: this.cssW,
                cssH: this.cssH
            };
        }

        if (rec.spec.scope === "scene" && this.state.suppressFilters.length > 0) {
            const regions = this.state.suppressFilters.map(r => r.region).filter(Boolean);
            const maxFade = Math.max(0, ...this.state.suppressFilters.map(r => r.edgeFade || 0));
            const entry = this.maskCache.getMaskTexture("sup:filters", regions, renderer, metrics, this.cssW, this.cssH, {
                edgeFade: maxFade,
                invert: false
            });
            return {
                texture: entry?.texture ?? null,
                invert: true,
                soft: maxFade > 0,
                cssW: this.cssW,
                cssH: this.cssH
            };
        }

        return { texture: null, invert: false, soft: false, cssW: this.cssW, cssH: this.cssH };
    }

    _syncAllMasks() {
        const renderer = this.view?.renderer;
        const metrics = getDioramaGridMetrics();
        const activeMaskKeys = new Set();

        for (const rec of this.filters.values()) {
            if (rec.failed) continue;
            const spec = this._resolveMaskSpecForFilter(rec);
            rec.lastMaskSpec = spec;
            syncFilterMaskUniforms(rec.filter, spec?.texture ?? null, spec ?? { cssW: this.cssW, cssH: this.cssH });
            if (rec.spec.scope === "region" && rec.spec.region) activeMaskKeys.add(`f:${rec.uid}`);
            else if (rec.spec.scope === "scene" && this.state.suppressFilters.length > 0) activeMaskKeys.add("sup:filters");
        }

        const PIXI = globalThis.PIXI;
        for (const rec of this.particles.values()) {
            if (rec.failed || !rec.container) continue;
            if (isUprightGroundParticle(rec)) {
                if (rec.container.mask) rec.container.mask = null;
                continue;
            }
            let maskEntry = null;
            if (rec.spec.scope === "region" && rec.spec.region && renderer && metrics) {
                const key = `p:${rec.uid}`;
                activeMaskKeys.add(key);
                maskEntry = this.maskCache.getMaskTexture(key, [rec.spec.region], renderer, metrics, this.cssW, this.cssH, {
                    edgeFade: rec.spec.edgeFade,
                    invert: false
                });
            } else if (rec.spec.scope === "scene" && renderer && metrics) {
                const boardMaskKey = "board:particles";
                activeMaskKeys.add(boardMaskKey);
                const supRegions = this.state.suppressParticles.map(r => r.region).filter(Boolean);
                const maxFade = supRegions.length > 0
                    ? Math.max(0, ...this.state.suppressParticles.map(r => r.edgeFade || 0))
                    : 0;
                maskEntry = this.maskCache.getBoardMaskTexture(boardMaskKey, supRegions, renderer, metrics, this.cssW, this.cssH, {
                    edgeFade: maxFade
                });
            }

            if (maskEntry?.texture && PIXI?.Sprite) {
                if (!rec.maskSprite) {
                    rec.maskSprite = new PIXI.Sprite(maskEntry.texture);
                    rec.maskSprite.eventMode = "none";
                    this.app.stage.addChild(rec.maskSprite);
                } else if (rec.maskSprite.texture !== maskEntry.texture) {
                    rec.maskSprite.texture = maskEntry.texture;
                }
                rec.maskSprite.position?.set?.(0, 0);
                rec.maskSprite.width = this.cssW;
                rec.maskSprite.height = this.cssH;
                rec.container.mask = rec.maskSprite;
            } else if (rec.container.mask) {
                rec.container.mask = null;
            }
        }

        this.maskCache.prune(activeMaskKeys);
    }

    _syncParticleTransforms() {
        const renderer = this.view?.renderer;
        const metrics = getDioramaGridMetrics();
        const canProject = Boolean(renderer && metrics && typeof renderer.project === "function");

        for (const rec of this.particles.values()) {
            if (rec.failed || !rec.container) continue;
            if (!canProject) {
                rec.container.visible = false;
                continue;
            }
            if (isUprightGroundParticle(rec)) {
                this._syncUprightFireParticle(rec, renderer, metrics);
            } else {
                this._syncAffinePlaneParticle(rec, renderer, metrics);
            }
        }
    }

    _syncUprightFireParticle(rec, renderer, metrics) {
        const origin = renderer.project([0, 0, 0]);
        if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) {
            rec.container.visible = false;
            return;
        }

        const ppu = computeDioramaPpu(renderer, this.cssH);
        const zoomFactor = ppu > 0 ? ppu / metrics.size : 1;
        const cols = Number(renderer?.cols) > 0 ? renderer.cols : metrics.cols;
        const rows = Number(renderer?.rows) > 0 ? renderer.rows : metrics.rows;

        const regionTest = rec.spec.scope === "region" && rec.spec.region
            ? buildRegionContainsTester(rec.spec.region)
            : null;
        const suppressTests = rec.spec.scope === "scene" && this.state.suppressParticles.length > 0
            ? this.state.suppressParticles.map(r => buildRegionContainsTester(r.region)).filter(Boolean)
            : [];

        const field = rec.effect?._fxmManualField || rec.effect?._fxmPersistentField;
        if (!field || !Array.isArray(field.sprites)) {
            rec.container.visible = false;
            return;
        }

        const wrapper = field.wrapper;
        if (wrapper && !wrapper._xjzlOffsetCaptured) {
            wrapper._xjzlWorldOffsetX = Number(wrapper.position?.x) || 0;
            wrapper._xjzlWorldOffsetY = Number(wrapper.position?.y) || 0;
            wrapper._xjzlOffsetCaptured = true;
            if (typeof wrapper.position?.set === "function") wrapper.position.set(0, 0);
            else if (wrapper.position) {
                wrapper.position.x = 0;
                wrapper.position.y = 0;
            }
        }
        const offsetX = Number(wrapper?._xjzlWorldOffsetX) || 0;
        const offsetY = Number(wrapper?._xjzlWorldOffsetY) || 0;

        for (const sprite of field.sprites) {
            if (!sprite || sprite.destroyed) continue;
            const curX = Number(sprite.position?.x) || 0;
            const curY = Number(sprite.position?.y) || 0;
            if (sprite._xjzlLastScreenX !== curX || sprite._xjzlLastScreenY !== curY) {
                sprite._xjzlWorldX = curX + offsetX;
                sprite._xjzlWorldY = curY + offsetY;
            }

            const wx = sprite._xjzlWorldX;
            const wy = sprite._xjzlWorldY;
            const gx = (wx - metrics.ox) / metrics.size;
            const gz = (wy - metrics.oy) / metrics.size;

            const inBoard = gx >= -0.05 && gx <= cols + 0.05 && gz >= -0.05 && gz <= rows + 0.05;
            const inRegion = !regionTest || regionTest(wx, wy);
            const suppressed = suppressTests.some(fn => fn(wx, wy));

            if (!inBoard || !inRegion || suppressed) {
                sprite.visible = false;
                continue;
            }

            const clampedGx = Math.max(0, Math.min(cols, gx));
            const clampedGz = Math.max(0, Math.min(rows, gz));
            const gy = sampleWorldHeight(renderer, clampedGx, clampedGz);
            const p = renderer.project([gx, gy, gz]);
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
                sprite.visible = false;
                continue;
            }

            sprite.visible = true;
            if (typeof sprite.position?.set === "function") sprite.position.set(p.x, p.y);
            else if (sprite.position) {
                sprite.position.x = p.x;
                sprite.position.y = p.y;
            }
            sprite._xjzlLastScreenX = sprite.position ? Number(sprite.position.x) || 0 : p.x;
            sprite._xjzlLastScreenY = sprite.position ? Number(sprite.position.y) || 0 : p.y;

            if (Number.isFinite(sprite._fxmFireBaseScale) && sprite._fxmFireBaseScale > 0) {
                if (sprite._xjzlScaledBaseScale !== sprite._fxmFireBaseScale) {
                    sprite._xjzlOrigBaseScale = sprite._fxmFireBaseScale;
                }
                const nextBase = sprite._xjzlOrigBaseScale * zoomFactor;
                const ratio = sprite._fxmFireBaseScale > 0 ? nextBase / sprite._fxmFireBaseScale : 1;
                sprite._fxmFireBaseScale = nextBase;
                sprite._xjzlScaledBaseScale = nextBase;
                if (Math.abs(ratio - 1) > 1e-4 && sprite.scale) {
                    if (typeof sprite.scale.set === "function") {
                        sprite.scale.set(sprite.scale.x * ratio, sprite.scale.y * ratio);
                    } else {
                        sprite.scale.x *= ratio;
                        sprite.scale.y *= ratio;
                    }
                }
            }
        }

        // 同步辉光克隆精灵位置/缩放/显隐，避免原生 glowMirror.sync() 在不同 ticker 顺序下滞后一帧
        if (field.spriteMap instanceof Map) {
            for (const entry of field.spriteMap.values()) {
                syncGlowSpriteGeometry(entry?.sprite, entry?.glowSprite);
            }
        } else {
            const fireLayer = field.sprites[0]?.parent;
            const siblings = wrapper?.children;
            if (fireLayer && Array.isArray(siblings)) {
                for (const child of siblings) {
                    if (!child || child === fireLayer || !Array.isArray(child.children)) continue;
                    if (child.children.length !== field.sprites.length) continue;
                    for (let i = 0; i < field.sprites.length; i++) {
                        syncGlowSpriteGeometry(field.sprites[i], child.children[i]);
                    }
                }
            }
        }

        rec.container.visible = true;
    }

    _syncAffinePlaneParticle(rec, renderer, metrics) {
        const m = computeDioramaPlaneMatrix(renderer, metrics, 0);
        if (!m) {
            rec.container.visible = false;
            return;
        }
        rec.container.visible = true;
        const PIXI = globalThis.PIXI;
        if (typeof PIXI?.Matrix === "function" && typeof rec.container.transform?.setFromMatrix === "function") {
            if (!rec._planeMatrix) rec._planeMatrix = new PIXI.Matrix();
            rec._planeMatrix.set(m.a, m.b, m.c, m.d, m.tx, m.ty);
            rec.container.transform.setFromMatrix(rec._planeMatrix);
        }
    }

    _renderTick() {
        if (this.destroyed || !this.app?.renderer) return;
        if (this.filters.size === 0 && this.particles.size === 0) return;

        // 仅在 view.renderer.render() 同步帧捕获成功后才显示 sourceSprite；
        // 异步 ticker 回调禁止从 preserveDrawingBuffer=false 的画布抓帧，以免采样到全黑背缓冲。
        if (this.sourceSprite) {
            const readyForFilters = this.filters.size > 0 && this.hasCapturedFrame;
            this.sourceSprite.visible = readyForFilters;
            if (this.filters.size > 0 && !this.hasCapturedFrame && this.particles.size === 0) return;
        }

        this._syncAllMasks();
        this._syncParticleTransforms();

        try {
            this.app.renderer.render(this.app.stage);
        } catch (err) {
            console.warn("XJZL | 2.5D PIXI 桥接渲染失败，正在隔离异常滤镜：", err);
            this._isolateBrokenFilter();
        }
    }

    _isolateBrokenFilter() {
        if (!this.app?.renderer || !this.sourceSprite) return;
        const kept = [];
        for (const [uid, rec] of this.filters.entries()) {
            if (rec.failed) continue;
            this.sourceSprite.filters = [rec.filter];
            try {
                this.app.renderer.render(this.app.stage);
                kept.push(rec.filter);
            } catch (err) {
                rec.failed = true;
                console.warn(`XJZL | 已剔除在 2.5D 下渲染失败的滤镜「${rec.type}」：`, err);
                this._destroyFilterRecord(rec);
                this.filters.delete(uid);
            }
        }
        this.sourceSprite.filters = kept.length > 0 ? kept : null;
        if (kept.length === 0 && this.particles.size === 0) {
            this._setTickerActive(false);
            if (this.canvasEl) this.canvasEl.style.display = "none";
        }
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this._setTickerActive(false);

        if (this.resizeObserver) {
            try { this.resizeObserver.disconnect(); } catch (err) { console.debug("XJZL | 断开 2.5D 尺寸监听失败：", err); }
            this.resizeObserver = null;
        }

        const renderer = this.view?.renderer;
        if (renderer && this.renderWrapped) {
            if (this.hadOwnRender) renderer.render = this.origRender;
            else delete renderer.render;
            this.origRender = null;
            this.renderWrapped = false;
        }

        this._clearFilters();
        this._clearParticles();
        this.maskCache.destroy();

        try {
            if (this.sourceSprite) {
                this.sourceSprite.filters = null;
                this.sourceSprite.destroy?.({ texture: false, baseTexture: false });
            }
            this.captureSprite?.destroy?.({ texture: false, baseTexture: false });
            if (this.snapshotRT && this.snapshotRT !== this.captureTexture) {
                this.snapshotRT.destroy?.(true);
            }
            this.captureTexture?.destroy?.(false);
        } catch (err) {
            console.debug("XJZL | 释放 2.5D 源捕获纹理异常：", err);
        }
        this.sourceSprite = null;
        this.sourceTexture = null;
        this.captureSprite = null;
        this.captureTexture = null;
        this.snapshotRT = null;

        if (this.app) {
            try {
                this.app.destroy?.(false, { children: true, texture: true, baseTexture: true });
            } catch (err) {
                console.debug("XJZL | 销毁 2.5D PIXI 应用异常：", err);
            }
            this.app = null;
        }

        this.canvasEl?.remove?.();
        this.canvasEl = null;
    }
}

/* -------------------------------------------- */
/*  统一安装入口与生命周期                        */
/* -------------------------------------------- */

const activeBridgeByView = new WeakMap();

/**
 * 获取处于可见状态的 2.5D FXMaster PIXI 覆盖画布，供绝招反冲等外部动画同步位移。
 * @param {object} [view] - `rutz-diorama` 的 DioramaView 实例
 * @returns {HTMLCanvasElement|null}
 */
export function getDioramaFxMasterOverlayElement(view) {
    if (!view) return null;
    const bridge = activeBridgeByView.get(view);
    const el = bridge?.canvasEl ?? view.root?.querySelector?.(`.${BRIDGE_CANVAS_CLASS}`) ?? null;
    if (!el || el.style?.display === "none") return null;
    if (bridge) {
        const hasVisibleContent = !bridge.destroyed && !bridge.initFailed
            && (bridge.filters.size > 0 || bridge.particles.size > 0);
        if (!hasVisibleContent) return null;
    }
    return el;
}

/**
 * 为处于活动状态的 2.5D 视图安装 FXMaster / FXMaster+ 兼容桥接。
 * 返回卸载函数，用于恢复 Rutz 天气渲染并释放桥接资源。
 * @param {object} view - `rutz-diorama` 的 DioramaView 实例
 * @param {() => boolean} [isActive] - 视图有效性检查回调
 * @returns {() => void} 卸载清理函数
 */
export function installDioramaFxMasterBridge(view, isActive = () => true) {
    if (!view || !isFxMasterModuleActive() || !isDioramaFxMasterBridgeEnabled()) {
        return () => {};
    }

    const pixiBridge = new DioramaPixiFxBridge(view);
    pixiBridge.init();
    activeBridgeByView.set(view, pixiBridge);

    let latestState = collectDioramaFxMasterState(globalThis.canvas?.scene);
    const getState = () => latestState;

    // 先初始化并同步 PIXI 桥接，确保 PIXI 初始化失败时天气补丁可立即保留 Rutz 原生降级滤镜
    pixiBridge.updateState(latestState);
    const removeWeatherPatch = installWeatherOverlayMultiLayerPatch(view, getState, {
        canUsePixiFilters: () => pixiBridge.canUsePixiFilters()
    });

    let syncScheduled = false;
    const syncNow = () => {
        syncScheduled = false;
        if (!isActive() || pixiBridge.destroyed) return;
        latestState = collectDioramaFxMasterState(globalThis.canvas?.scene);
        pixiBridge.updateState(latestState);
        if (view.weather && typeof view.weather.set === "function" && typeof view.cfg?.weatherProvider === "function") {
            try {
                view.weather.set(view.cfg.weatherProvider());
            } catch (err) {
                console.debug("XJZL | 同步 2.5D 天气层跳过：", err);
            }
        }
    };

    const scheduleSync = () => {
        if (syncScheduled || pixiBridge.destroyed) return;
        syncScheduled = true;
        if (typeof globalThis.queueMicrotask === "function") globalThis.queueMicrotask(syncNow);
        else Promise.resolve().then(syncNow);
    };

    const hookEntries = [];
    if (typeof globalThis.Hooks?.on === "function" && typeof globalThis.Hooks?.off === "function") {
        const registerHook = (name, fn) => {
            globalThis.Hooks.on(name, fn);
            hookEntries.push([name, fn]);
        };
        registerHook("updateScene", (scene, change) => {
            if (scene !== globalThis.canvas?.scene) return;
            if (
                change?.flags?.[FXMASTER_MOD_ID] !== undefined
                || change?.flags?.[FXMASTER_PLUS_MOD_ID] !== undefined
                || change?.environment !== undefined
                || change?.darkness !== undefined
                || change?.weather !== undefined
            ) {
                scheduleSync();
            }
        });
        registerHook("updateUser", (user, change) => {
            if (user !== globalThis.game?.user) return;
            if (change?.flags?.[FXMASTER_MOD_ID] !== undefined) scheduleSync();
        });
        const onRegionMutated = region => {
            invalidateRegionShapeCache(readRegionDoc(region));
            invalidateRegionShapeCache(region);
            scheduleSync();
        };
        registerHook("updateRegion", onRegionMutated);
        registerHook("deleteRegion", onRegionMutated);
        for (const h of [
            "createRegion",
            "createRegionBehavior", "updateRegionBehavior", "deleteRegionBehavior",
            "lightingRefresh"
        ]) {
            registerHook(h, scheduleSync);
        }
        registerHook("controlToken", token => {
            const parent = token?.document?.parent;
            if (!parent || parent === globalThis.canvas?.scene) scheduleSync();
        });
        registerHook("updateToken", (tokenDoc, change) => {
            if (tokenDoc?.parent === globalThis.canvas?.scene && change?.elevation !== undefined) scheduleSync();
        });
        registerHook("deleteToken", tokenDoc => {
            const parent = tokenDoc?.parent;
            if (!parent || parent === globalThis.canvas?.scene) scheduleSync();
        });
        const isWatchedSettingKey = key => (
            key === `${DIORAMA_MOD_ID}.weather`
            || key === `${FXMASTER_MOD_ID}.enable`
            || key === `${FXMASTER_MOD_ID}.disableAll`
        );
        const onWorldSettingChange = setting => {
            if (isWatchedSettingKey(setting?.key)) scheduleSync();
        };
        registerHook("clientSettingChanged", key => {
            if (isWatchedSettingKey(key)) scheduleSync();
        });
        registerHook("createSetting", onWorldSettingChange);
        registerHook("updateSetting", onWorldSettingChange);
    }

    return function cleanupDioramaFxMasterBridge() {
        for (const [name, fn] of hookEntries) {
            try {
                globalThis.Hooks?.off?.(name, fn);
            } catch (err) {
                console.debug("XJZL | 卸载 2.5D FXMaster Hook 失败：", name, err);
            }
        }
        hookEntries.length = 0;
        removeWeatherPatch();
        pixiBridge.destroy();
        if (activeBridgeByView.get(view) === pixiBridge) activeBridgeByView.delete(view);
    };
}
