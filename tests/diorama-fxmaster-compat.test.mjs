/**
 * Rutz's Tactics View × FXMaster / FXMaster+ 兼容桥接回归测试。
 * 覆盖：零侵入开关控制、粒子分流与贴图补全、效果收集与降级解析、
 * 抑制挖洞与 2.5D 屏幕投影遮罩、多粒子共存不丢层、同步帧捕获与异常隔离卸载。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
    buildRegionMaskGrid,
    buildSuppressionMaskGrid,
    collectDioramaFxMasterState,
    computeDioramaPlaneMatrix,
    getDioramaFxMasterOverlayElement,
    getDioramaGridMetrics,
    installDioramaFxMasterBridge,
    isDioramaFxMasterBridgeEnabled,
    isFxMasterModuleActive,
    projectBoardPolygonToScreen,
    projectRegionPolygonsToScreen,
    registerDioramaFxMasterSetting,
    resolveFxMasterPictures,
    resolveWeatherKind
} from "../module/utils/diorama-fxmaster-compat.mjs";
import { getDioramaRecoilElements } from "../module/utils/diorama-compat.mjs";

function withGlobals(overrides, fn) {
    const keys = Object.keys(overrides);
    const previous = new Map();
    for (const key of keys) {
        previous.set(key, Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined);
        globalThis[key] = overrides[key];
    }
    try {
        return fn();
    } finally {
        for (const key of keys) {
            const val = previous.get(key);
            if (val === undefined) delete globalThis[key];
            else globalThis[key] = val;
        }
    }
}

test("未激活 fxmaster 或客户端开关关闭时零侵入并跳过桥接安装", () => {
    const registered = [];
    const view = {
        root: {},
        canvas: {},
        weather: { set() {} },
        cfg: { weatherProvider: () => [] },
        renderer: { render() {} }
    };
    const origProvider = view.cfg.weatherProvider;
    const origSet = view.weather.set;
    const origRender = view.renderer.render;

    // 1. fxmaster 未激活
    withGlobals({
        game: {
            modules: { get: id => ({ active: id === "rutz-diorama" }) },
            settings: {
                settings: new Map(),
                register: (ns, key, data) => registered.push([ns, key, data])
            }
        }
    }, () => {
        assert.equal(isFxMasterModuleActive(), false);
        assert.equal(isDioramaFxMasterBridgeEnabled(), false);
        assert.equal(registerDioramaFxMasterSetting(), false);
        assert.equal(registered.length, 0);
        const cleanup = installDioramaFxMasterBridge(view);
        assert.equal(view.cfg.weatherProvider, origProvider);
        assert.equal(view.weather.set, origSet);
        assert.equal(view.renderer.render, origRender);
        cleanup();
    });

    // 2. fxmaster 激活但客户端开关关闭
    withGlobals({
        game: {
            modules: { get: () => ({ active: true }) },
            settings: {
                settings: new Map([["xjzl-system.dioramaFxMasterBridge", {}]]),
                get: (_ns, k) => (k === "dioramaFxMasterBridge" ? false : true),
                register: (ns, key, data) => registered.push([ns, key, data])
            }
        }
    }, () => {
        assert.equal(isFxMasterModuleActive(), true);
        assert.equal(isDioramaFxMasterBridgeEnabled(), false);
        const cleanup = installDioramaFxMasterBridge(view);
        assert.equal(view.cfg.weatherProvider, origProvider);
        cleanup();
    });
});

test("resolveWeatherKind 与 resolveFxMasterPictures 正确路由立体天气与 PIXI 兜底粒子", () => {
    // 强制走 PIXI 兜底的 FXMaster+ 特有粒子与自定义粒子
    for (const t of ["fireworks", "fireparticles", "fish", "ghosts", "magiccrystals", "windwisps", "custom_petals_xyz"]) {
        assert.equal(resolveWeatherKind(t), null, `${t} 应走 PIXI 兜底而非立体天气`);
    }

    assert.equal(resolveWeatherKind("sakurablossoms"), "leaves");
    assert.equal(resolveWeatherKind("summerleaves"), "leaves");
    assert.equal(resolveWeatherKind("autumnleaves"), "leaves");
    assert.equal(resolveWeatherKind("fireflies"), "embers");
    assert.equal(resolveWeatherKind("embers"), "embers");
    assert.equal(resolveWeatherKind("sandstorm"), "fog");
    assert.equal(resolveWeatherKind("rain"), "rain");
    assert.equal(resolveWeatherKind("snowstorm"), "snow");

    const sakuraPics = resolveFxMasterPictures("sakurablossoms", { plusActive: true });
    assert.equal(sakuraPics.tex.length, 6);
    assert.match(sakuraPics.tex[0], /modules\/fxmaster-plus\/assets\/particle-effects\/effects\/sakura\/sakura1\.webp$/);

    const summerPics = resolveFxMasterPictures("summerleaves", { plusActive: true });
    assert.ok(summerPics.tex.length >= 20);
    assert.match(summerPics.tex[0], /modules\/fxmaster-plus\/assets\/particle-effects\/effects\/summer-leaves\/.+\.webp$/);
});

test("collectDioramaFxMasterState 支持官方 API、降级解析 Region behavior.system、隐藏过滤、栈排序与抑制", () => {
    const regionFilterDoc = {
        id: "regFilter",
        shapes: [{ type: "rectangle", x: 0, y: 0, width: 200, height: 200 }],
        polygonTree: { testPoint: ({ x, y }) => x >= 0 && x < 200 && y >= 0 && y < 200 }
    };
    const regionSuppressDoc = {
        id: "regSuppress",
        shapes: [{ type: "rectangle", x: 100, y: 100, width: 100, height: 100 }],
        polygonTree: { testPoint: ({ x, y }) => x >= 100 && x < 200 && y >= 100 && y < 200 },
        behaviors: [
            { id: "behSupP", type: "fxmaster.suppressSceneParticles", disabled: false, system: { _edgeFadePercent: 0.25 } },
            { id: "behSupF", type: "fxmaster.suppressSceneFilters", disabled: false, system: { _edgeFadePercent: 0.5 } }
        ]
    };

    const scene = {
        id: "scene1",
        flags: {
            fxmaster: {
                stack: [
                    { uid: "scene:filter:f2" },
                    { uid: "scene:filter:f1" }
                ]
            }
        },
        regions: [regionFilterDoc, regionSuppressDoc],
        getFlag: (mod, key) => (mod === "fxmaster" ? scene.flags.fxmaster[key] : undefined)
    };

    const user = {
        getFlag: (_mod, key) => (key === "hiddenParticleEffects" ? ["snow"] : key === "hiddenFilterEffects" ? ["oldfilm"] : [])
    };

    // 1. 通过 CONFIG.fxmaster.collectActiveEffectDefinitions 收集
    withGlobals({
        game: {
            user,
            modules: { get: id => ({ active: id === "fxmaster" || id === "fxmaster-plus" || id === "rutz-diorama" }) },
            settings: { settings: new Map(), get: () => true }
        },
        canvas: {
            scene,
            dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 400, sceneHeight: 400 }
        },
        CONFIG: {
            fxmaster: {
                particleEffects: {
                    sakurablossoms: function () {},
                    autumnleaves: function () {},
                    snow: function () {},
                    fireworks: function () {}
                },
                filterEffects: {
                    color: function () {},
                    aurora: function () {},
                    oldfilm: function () {},
                    water: function () {}
                },
                computeRegionGatePass: () => true,
                collectActiveEffectDefinitions: () => [
                    { scope: "scene", kind: "particle", id: "p1", type: "sakurablossoms", options: { density: 0.5, scale: 0.2 } },
                    { scope: "scene", kind: "particle", id: "p2", type: "summerleaves", options: { density: 0.5, scale: 0.3 } },
                    { scope: "scene", kind: "particle", id: "p3", type: "sakurablossoms", options: { density: 0.5, scale: 0.4 } },
                    { scope: "scene", kind: "particle", id: "pHidden", type: "snow", options: { density: 0.4 } },
                    { scope: "scene", kind: "particle", id: "pFw", type: "fireworks", options: { density: 1 } },
                    { scope: "scene", kind: "filter", id: "f1", type: "color", options: { saturation: 1.2 } },
                    { scope: "scene", kind: "filter", id: "f2", type: "aurora", options: { intensity: 0.8 } },
                    { scope: "scene", kind: "filter", id: "fHidden", type: "oldfilm", options: { sepia: 0.5 } },
                    {
                        scope: "region", kind: "filter", type: "water", options: {},
                        placeable: { document: regionFilterDoc },
                        behavior: { id: "behWater", system: { _edgeFadePercent: 0.3 } }
                    }
                ]
            }
        }
    }, () => {
        const state = collectDioramaFxMasterState(scene);
        // 樱花与夏叶同属 leaves，不再被去重；隐藏的 snow 被跳过；fireworks 分流到 PIXI 粒子
        assert.deepEqual(state.weatherLayers.map(l => l.uid), [
            "fxm:scene:particle:p1",
            "fxm:scene:particle:p2",
            "fxm:scene:particle:p3"
        ]);
        assert.equal(state.weatherLayers[0].kind, "leaves");
        assert.equal(state.weatherLayers[1].kind, "leaves");
        assert.equal(state.weatherLayers[0].scale, 1, "sakurablossoms 默认 scale=0.2 应归一化为 1");
        assert.equal(state.weatherLayers[1].scale, 1, "summerleaves 默认 scale=0.3 应归一化为 1");
        assert.equal(state.weatherLayers[2].scale, 2, "sakurablossoms scale=0.4 应归一化为 2");
        assert.ok(state.weatherLayers[0].area, "存在 suppressSceneParticles 时场景粒子应挂载挖洞遮罩");
        assert.equal(state.pixiParticles.map(p => p.type).join(","), "fireworks");
        // f2 在 stack 中排在 f1 前；oldfilm 被隐藏
        assert.deepEqual(state.pixiFilters.map(f => f.uid), [
            "scene:filter:f2",
            "scene:filter:f1",
            "region:filter:regFilter:behWater:water"
        ]);
        assert.equal(state.pixiFilters[2].edgeFade, 0.3);
        assert.equal(state.suppressParticles.length, 1);
        assert.equal(state.suppressFilters.length, 1);
    });

    // 2. 无 collectActiveEffectDefinitions 时降级读取 FXMaster 8.4.2 behavior.system 平铺字段
    const legacyRegion = {
        id: "reg842",
        behaviors: [
            {
                id: "bP",
                type: "fxmaster.particleEffectsRegion",
                disabled: false,
                system: { rain_enabled: true, rain_density: 2.297, _edgeFadePercent: 0.2 }
            },
            {
                id: "bF",
                type: "fxmaster.filterEffectsRegion",
                disabled: false,
                system: { glitch_enabled: true, glitch_offset: 80, _edgeFadePercent: 0.4 }
            }
        ]
    };
    const legacyScene = {
        id: "scene2",
        flags: {
            fxmaster: {
                effects: { e1: { type: "fireflies", options: {} } },
                filters: { fl1: { type: "sunlight", options: {} } }
            }
        },
        regions: [legacyRegion]
    };
    withGlobals({
        game: {
            user: { getFlag: () => [] },
            modules: { get: id => ({ active: id === "fxmaster" || id === "fxmaster-plus" }) },
            settings: { settings: new Map(), get: () => true }
        },
        canvas: {
            scene: legacyScene,
            dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 300, sceneHeight: 300 }
        },
        CONFIG: {
            fxmaster: {
                particleEffects: {
                    rain: { parameters: { density: { type: "range" } } },
                    fireflies: { parameters: {} }
                },
                filterEffects: {
                    sunlight: { parameters: {} },
                    glitch: { parameters: { offset: { type: "range" } } }
                }
            }
        }
    }, () => {
        const state = collectDioramaFxMasterState(legacyScene);
        assert.equal(state.weatherLayers.length, 2);
        assert.equal(state.weatherLayers[0].kind, "embers");
        assert.equal(state.weatherLayers[1].kind, "rain");
        assert.deepEqual(state.pixiFilters.map(f => f.type), ["sunlight", "glitch"]);
        assert.equal(state.pixiFilters[1].options.offset, 80);
        assert.equal(state.pixiFilters[1].edgeFade, 0.4);
    });
});

test("buildRegionMaskGrid 与 buildSuppressionMaskGrid 在抑制区内正确挖洞", () => {
    const metrics = getDioramaGridMetrics({ size: 100, sceneX: 0, sceneY: 0, sceneWidth: 200, sceneHeight: 200 });
    assert.deepEqual(metrics, { ox: 0, oy: 0, size: 100, cols: 2, rows: 2 });

    const region = {
        id: "hole1",
        shapes: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 100 }],
        polygonTree: { testPoint: ({ x, y }) => x >= 0 && x < 100 && y >= 0 && y < 100 }
    };

    const inGrid = buildRegionMaskGrid(region, metrics);
    // 4x4 半格矩阵，左上 2x2 为 1
    assert.equal(inGrid.cols, 4);
    assert.equal(inGrid.rows, 4);
    assert.equal(inGrid.bits[0], 1);
    assert.equal(inGrid.bits[1 * 4 + 1], 1);
    assert.equal(inGrid.bits[0 * 4 + 2], 0);
    assert.equal(inGrid.bits[2 * 4 + 0], 0);

    const supGrid = buildSuppressionMaskGrid([region], metrics);
    assert.equal(supGrid.bits[0], 0, "抑制区内应挖洞为 0");
    assert.equal(supGrid.bits[1 * 4 + 1], 0);
    assert.equal(supGrid.bits[0 * 4 + 2], 1, "抑制区外应保持为 1");
    assert.equal(supGrid.bits[3 * 4 + 3], 1);
});

test("projectRegionPolygonsToScreen 按 2.5D 地形高度准确投影多边形", () => {
    const metrics = { ox: 0, oy: 0, size: 100, cols: 4, rows: 4 };
    const region = {
        id: "polyR",
        polygons: [{ points: [0, 0, 100, 0, 100, 100, 0, 100] }]
    };
    const renderer = {
        topAt: (gx, gz) => (gx >= 0.5 && gz >= 0.5 ? 2 : 1),
        project: ([gx, gy, gz]) => ({ x: 100 + gx * 50, y: 200 + gz * 30 - gy * 20 })
    };

    const rings = projectRegionPolygonsToScreen(region, renderer, metrics);
    assert.equal(rings.length, 1);
    assert.ok(rings[0].length >= 8, "边长 1 格按 0.75 细分后每条边应有 2 个采样点");
    assert.deepEqual(rings[0][0], [100, 180]);
});

async function withGlobalsAsync(overrides, fn) {
    const keys = Object.keys(overrides);
    const previous = new Map();
    for (const key of keys) {
        previous.set(key, Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined);
        globalThis[key] = overrides[key];
    }
    try {
        return await fn();
    } finally {
        for (const key of keys) {
            const val = previous.get(key);
            if (val === undefined) delete globalThis[key];
            else globalThis[key] = val;
        }
    }
}

test("WeatherOverlay 多粒子补丁与 PIXI 滤镜/粒子桥接生命周期及卸载恢复", async () => {
    const hooks = new Map();
    const tickerListeners = [];
    const createdCanvasEls = [];
    const destroyedFilters = [];
    const destroyedParticles = [];

    const scene = {
        id: "sc1",
        flags: { fxmaster: {} },
        regions: []
    };

    // 模拟 rutz-diorama 原生 WeatherOverlay.set：会按 kind|area 去重！
    class FakeWeatherOverlay {
        constructor() {
            this.layers = [];
            this.sig = null;
            this.tint = { hidden: false };
            this.look = null;
            this.bolt = null;
        }
        set(list) {
            const seen = new Set();
            const old = new Map(this.layers.map(l => [`${l.kind}|${l.area?.key ?? ""}`, l]));
            this.layers = [];
            for (const l of list) {
                if (l.kind === "look") { this.look = l; continue; }
                if (l.kind === "lightning") { this.bolt = l; continue; }
                const k = `${l.kind}|${l.area?.key ?? ""}`;
                if (seen.has(k)) continue;
                seen.add(k);
                const prev = old.get(k);
                this.layers.push({ kind: l.kind, area: l.area ?? null, parts: prev?.parts ?? [`part_${l.uid ?? l.kind}`] });
            }
            this.sig = "orig";
        }
    }

    const rootChildren = [];
    const viewCanvas = {
        width: 300,
        height: 150,
        clientWidth: 800,
        clientHeight: 600,
        style: { filter: "sepia(0.5)" },
        after(el) { rootChildren.push(el); }
    };
    const root = {
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        appendChild(el) { rootChildren.push(el); }
    };
    viewCanvas.parentElement = root;

    let renderCalls = 0;
    const renderer = {
        cols: 1,
        rows: 1,
        _drawnSig: null,
        version: 1,
        cam: { x: 2, z: 2, zoom: 6, yaw: 45, pitch: 34 },
        canvas: viewCanvas,
        topAt: () => 1,
        project: ([gx, gy, gz]) => ({ x: 100 + gx * 40, y: 100 + gz * 30 - gy * 15 }),
        render() {
            renderCalls++;
            this.cols = 4;
            this.rows = 4;
            this._drawnSig = "drawn";
            viewCanvas.width = 800;
            viewCanvas.height = 600;
        }
    };

    const view = {
        root,
        canvas: viewCanvas,
        renderer,
        weather: new FakeWeatherOverlay(),
        cfg: {
            // 原 provider 返回核心雨 + FXMaster 假滤镜 look/lightning + 1 份被去重的雨
            weatherProvider: () => [
                { kind: "rain", density: 1, wind: 1, tint: null },
                { kind: "rain", density: 2, speed: 1, scale: 1, alpha: 1, dir: 0, tint: "#ff0000", area: null },
                { kind: "look", sepia: 0.4 },
                { kind: "lightning", period: 3000 }
            ]
        }
    };

    const origProvider = view.cfg.weatherProvider;
    const origRender = renderer.render;

    let filterApplyCalls = 0;
    let lastMaskUniforms = null;
    class GoodFilter {
        constructor(opts, id) {
            this.id = id;
            this.uniforms = {
                viewSize: new Float32Array([1, 1]),
                uRegionShape: 0,
                maskWorldReady: 1,
                maskSampler: null,
                hasMask: 0,
                maskReady: 0,
                invertMask: 0,
                maskSoft: 0,
                uUsePct: 1,
                uFadeWorld: 1,
                uFadePx: 1
            };
        }
        play() {}
        apply() {
            filterApplyCalls++;
            lastMaskUniforms = { ...this.uniforms };
        }
        stop() {}
        destroy() { destroyedFilters.push(this.id); }
    }
    class BrokenFilter {
        constructor() {
            throw new Error("boom filter");
        }
    }
    class GoodParticle {
        constructor(opts) {
            this.opts = opts;
        }
        play() {}
        destroy() { destroyedParticles.push(this.opts); }
    }

    let sourceTexUpdates = 0;
    let snapshotRenders = 0;
    let lastRealSize = null;
    let createdSnapshotRT = null;
    const stageChildren = [];
    const mockPixi = {
        SCALE_MODES: { LINEAR: 1 },
        MIPMAP_MODES: { OFF: 0 },
        Matrix: { IDENTITY: { clone: () => ({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }) } },
        Rectangle: class Rect { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } },
        RenderTexture: {
            create: opts => {
                createdSnapshotRT = {
                    isSnapshotRT: true,
                    width: opts.width,
                    height: opts.height,
                    resize(w, h) { this.width = w; this.height = h; },
                    destroy() {}
                };
                return createdSnapshotRT;
            }
        },
        Texture: {
            EMPTY: { id: "empty" },
            from: src => ({
                src,
                frame: { x: 0, y: 0, width: src?.width || 1, height: src?.height || 1 },
                updateUvs() {},
                baseTexture: {
                    resolution: 1,
                    realWidth: src?.width || 1,
                    realHeight: src?.height || 1,
                    setRealSize(w, h, res) {
                        this.realWidth = w;
                        this.realHeight = h;
                        this.resolution = res;
                        lastRealSize = [w, h, res];
                    },
                    update() { if (src === viewCanvas) sourceTexUpdates++; }
                },
                destroy() {}
            })
        },
        Sprite: class Sprite {
            constructor(tex) {
                this.texture = tex;
                this.position = { set() {} };
                this.filters = null;
                this.visible = true;
            }
            destroy() {}
        },
        Container: class Container {
            constructor() { this.children = []; this.mask = null; }
            addChild(c) { this.children.push(c); }
            destroy() {}
        },
        Application: class App {
            constructor() {
                this.ticker = { stop() {} };
                this.stage = {
                    children: stageChildren,
                    addChildAt(c, idx) { stageChildren.splice(idx, 0, c); },
                    addChild(c) { stageChildren.push(c); }
                };
                this.renderer = {
                    resolution: 1.5,
                    resize() {},
                    render(target, options) {
                        if (options?.renderTexture && options.renderTexture === createdSnapshotRT && options.clear === true) {
                            snapshotRenders++;
                            assert.equal(target.texture.src, viewCanvas, "同步抓帧应渲染绑定了 viewCanvas 的 captureSprite");
                            return;
                        }
                        for (const child of target.children ?? []) {
                            if (child.visible !== false && Array.isArray(child.filters)) {
                                for (const f of child.filters) f.apply();
                            }
                        }
                    }
                };
            }
            destroy() {}
        },
        Ticker: {
            shared: {
                add: fn => tickerListeners.push(fn),
                remove: fn => {
                    const idx = tickerListeners.indexOf(fn);
                    if (idx >= 0) tickerListeners.splice(idx, 1);
                }
            }
        }
    };

    const supFilterRegion = {
        id: "supF",
        shapes: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 100 }],
        polygonTree: { testPoint: ({ x, y }) => x >= 0 && x < 100 && y >= 0 && y < 100 },
        behaviors: [{ id: "bSF", type: "fxmaster.suppressSceneFilters", disabled: false, system: { _edgeFadePercent: 0.4 } }]
    };
    scene.regions = [supFilterRegion];

    let activeDefs = [
        // 两个同 kind("leaves") + 一个 embers + 两个同 kind("rain")，同时存在
        { scope: "scene", kind: "particle", id: "leaf1", type: "sakurablossoms", options: { density: 0.5 } },
        { scope: "scene", kind: "particle", id: "leaf2", type: "autumnleaves", options: { density: 0.5 } },
        { scope: "scene", kind: "particle", id: "fw1", type: "fireworks", options: { power: 2 } },
        { scope: "scene", kind: "filter", id: "fltGood", type: "good", options: { alpha: 1 } },
        { scope: "scene", kind: "filter", id: "fltBroken", type: "broken", options: {} }
    ];

    const origWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(" "));

    try {
        await withGlobalsAsync({
            window: { devicePixelRatio: 2 },
            document: {
                createElement: tag => {
                    const el = {
                        tag,
                        className: "",
                        style: {},
                        width: 0,
                        height: 0,
                        getContext: () => ({
                            save() {}, restore() {}, setTransform() {}, clearRect() {},
                            fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}
                        }),
                        remove() { el.removed = true; }
                    };
                    createdCanvasEls.push(el);
                    return el;
                }
            },
            PIXI: mockPixi,
            Hooks: {
                on: (n, fn) => {
                    if (!hooks.has(n)) hooks.set(n, []);
                    hooks.get(n).push(fn);
                },
                off: (n, fn) => {
                    const list = hooks.get(n);
                    if (!list) return;
                    const idx = list.indexOf(fn);
                    if (idx >= 0) list.splice(idx, 1);
                }
            },
            game: {
                user: { getFlag: () => [] },
                modules: { get: () => ({ active: true }) },
                settings: { settings: new Map(), get: () => true }
            },
            canvas: {
                scene,
                dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 400, sceneHeight: 400 }
            },
            CONFIG: {
                fxmaster: {
                    particleEffects: { sakurablossoms: function () {}, autumnleaves: function () {}, fireworks: GoodParticle },
                    filterEffects: { good: GoodFilter, broken: BrokenFilter },
                    collectActiveEffectDefinitions: () => activeDefs
                }
            }
        }, async () => {
            const cleanup = installDioramaFxMasterBridge(view, () => true);

            // 1. 验证多粒子共存不丢层，且核心天气保留，假滤镜 look/lightning 被剔除
            const provided = view.cfg.weatherProvider();
            assert.equal(provided.filter(l => l.kind === "look" || l.kind === "lightning").length, 0);
            assert.equal(provided.filter(l => l.kind === "leaves").length, 2, "樱花和秋叶应全部保留");
            assert.equal(provided.filter(l => l.kind === "rain").length, 1, "核心雨应保留");
            assert.equal(view.weather.layers.length, 3, "WeatherOverlay 应同时运行全部 3 层立体天气");
            assert.equal(viewCanvas.style.filter, "", "PIXI 滤镜启用时应清掉原生 CSS 假滤镜");
            assert.equal(view.weather.tint.hidden, true);

            // 验证更新时旧层粒子数组按 uid 精准保留
            const origLeaf1Parts = view.weather.layers.find(l => l.uid === "fxm:scene:particle:leaf1").parts;
            origLeaf1Parts.push("keep-me");
            view.weather.set([...provided, { uid: "extra-rain", kind: "rain", density: 1, speed: 1, scale: 1, alpha: 1, tint: "#00ff00" }]);
            assert.equal(view.weather.layers.length, 4);
            assert.ok(view.weather.layers.find(l => l.uid === "fxm:scene:particle:leaf1").parts.includes("keep-me"));

            // 2. 验证 loadScene 未首帧绘制前不抓空白帧、不遮挡底画布；首帧真实 render() 同步拷贝到 snapshotRT
            const sourceSprite = stageChildren.find(c => c.texture === createdSnapshotRT);
            assert.ok(sourceSprite, "sourceSprite 应绑定 RenderTexture 快照");
            assert.equal(sourceSprite.visible, false, "未抓到首帧前 sourceSprite 应保持隐藏避免黑屏");
            assert.equal(renderCalls, 0, "cols<=1 且未首帧绘制时不应提前主动触发 render(0)");
            assert.equal(snapshotRenders, 0);

            // 异步 ticker 在未捕获首帧前仅渲染透明粒子，不应用滤镜挡住底画布
            tickerListeners[0]();
            assert.equal(filterApplyCalls, 0, "未抓帧前不应执行滤镜渲染");
            assert.equal(sourceSprite.visible, false);

            // 模拟 DioramaView 加载完成并执行首帧真实渲染（画布从 300x150 变为 800x600）
            renderer.render(0.016);
            assert.equal(renderCalls, 1);
            assert.equal(sourceTexUpdates, 1, "renderer.render 同一同步栈内应立即标脏 captureTexture");
            assert.equal(snapshotRenders, 1, "renderer.render 同一同步栈内应立刻拷贝进 RenderTexture 快照");
            assert.deepEqual(lastRealSize, [800, 600, 1], "画布尺寸变更应同步调整 captureTexture 真实像素尺寸");
            assert.equal(sourceSprite.visible, true, "同步抓帧完成后应立即显示带滤镜的 sourceSprite");
            assert.equal(warnings.length >= 1, true, "broken 滤镜构造失败应记录告警且不拖垮好滤镜");
            assert.equal(tickerListeners.length, 1);

            tickerListeners[0]();
            assert.equal(filterApplyCalls, 1);
            assert.equal(lastMaskUniforms.hasMask, 1);
            assert.equal(lastMaskUniforms.maskReady, 1);
            assert.equal(lastMaskUniforms.maskWorldReady, 0);
            assert.equal(lastMaskUniforms.invertMask, 1, "存在 suppressSceneFilters 时场景滤镜应设置 invertMask=1");
            assert.equal(lastMaskUniforms.uRegionShape, -1);
            assert.equal(lastMaskUniforms.uUsePct, 0);

            // 3. 当清空全部滤镜与兜底粒子时，PIXI 层自动休眠隐藏
            activeDefs = [];
            for (const fn of hooks.get("lightingRefresh")) fn();
            await new Promise(resolve => queueMicrotask(resolve));
            assert.equal(tickerListeners.length, 0, "无活跃 PIXI 效果时应暂停 ticker");
            assert.equal(createdCanvasEls[0].style.display, "none", "无活跃 PIXI 效果时应隐藏叠加画布");
            assert.equal(destroyedFilters.length, 1);
            assert.equal(destroyedParticles.length, 1);

            // 4. 卸载恢复
            cleanup();
            assert.equal(view.cfg.weatherProvider, origProvider, "卸载应精确还原 weatherProvider");
            assert.equal(renderer.render, origRender, "卸载应精确还原 renderer.render");
            assert.equal(Object.prototype.hasOwnProperty.call(view.weather, "set"), false, "卸载应还原原型 weather.set");
            assert.equal(createdCanvasEls[0].removed, true, "卸载应移除注入的 canvas 元素");
            assert.equal(hooks.get("lightingRefresh").length, 0, "卸载应清理全部 Hook 监听");
        });
    } finally {
        console.warn = origWarn;
    }
});

test("computeDioramaPlaneMatrix 与 projectBoardPolygonToScreen 精确映射并拦截未就绪或退化投影", () => {
    const metrics = { ox: 100, oy: 200, size: 100, cols: 4, rows: 3 };
    const renderer = {
        cols: 4,
        rows: 3,
        topAt: (gx, gz) => (gx >= 3 && gz >= 2 ? 1.5 : 0),
        project: ([gx, gy, gz]) => ({
            x: 320 + gx * 60 - gz * 40,
            y: 120 + gx * 25 + gz * 35 - gy * 20
        })
    };

    const m = computeDioramaPlaneMatrix(renderer, metrics, 0);
    assert.ok(m, "有效正交投影应返回仿射矩阵");
    // 世界点 (wx=350, wy=450) -> gx=2.5, gz=2.5, gy=0
    const wx = 350;
    const wy = 450;
    const expected = renderer.project([(wx - metrics.ox) / metrics.size, 0, (wy - metrics.oy) / metrics.size]);
    const sx = m.a * wx + m.c * wy + m.tx;
    const sy = m.b * wx + m.d * wy + m.ty;
    assert.ok(Math.abs(sx - expected.x) < 1e-6);
    assert.ok(Math.abs(sy - expected.y) < 1e-6);

    const boardPts = projectBoardPolygonToScreen(renderer, metrics);
    assert.ok(boardPts.length > 8, "棋盘四边按步长细分应返回足够轮廓点");
    assert.deepEqual(boardPts[0], [320, 120]);
    const raisedCorner = renderer.project([4, 1.5, 3]);
    assert.ok(
        boardPts.some(([x, y]) => Math.abs(x - raisedCorner.x) < 1e-6 && Math.abs(y - raisedCorner.y) < 1e-6),
        "棋盘轮廓应采样高台角点的地形高度"
    );

    assert.equal(computeDioramaPlaneMatrix({ project: () => null }, metrics), null);
    assert.deepEqual(projectBoardPolygonToScreen({ project: () => null, cols: 4, rows: 3 }, metrics), []);
    // 共线退化（pitch=0 正侧视导致 dz 投影与 dx 完全共线）应返回 null
    const degenerate = { project: ([gx]) => ({ x: gx * 50, y: 100 }) };
    assert.equal(computeDioramaPlaneMatrix(degenerate, metrics), null);
});

test("fireparticles 与仿射平面粒子在 2.5D 下保持场景尺寸、贴合棋盘/地形/Region、支持缩放防抖及辉光同步", async () => {
    const tickerListeners = [];
    const hooks = new Map();
    const ctxOps = [];

    class MockPoint {
        constructor(x = 0, y = 0) {
            this.x = x;
            this.y = y;
        }
        set(x, y = x) {
            this.x = x;
            this.y = y;
        }
    }
    class MockMatrix {
        constructor() {
            this.a = 1;
            this.b = 0;
            this.c = 0;
            this.d = 1;
            this.tx = 0;
            this.ty = 0;
        }
        static get IDENTITY() {
            return { clone: () => new MockMatrix() };
        }
        set(a, b, c, d, tx, ty) {
            this.a = a;
            this.b = b;
            this.c = c;
            this.d = d;
            this.tx = tx;
            this.ty = ty;
            return this;
        }
    }
    class MockContainer {
        constructor() {
            this.children = [];
            this.position = new MockPoint(0, 0);
            this.scale = new MockPoint(1, 1);
            this.visible = true;
            this.mask = null;
            this.lastMatrix = null;
            this.transform = {
                setFromMatrix: m => {
                    this.lastMatrix = { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx, ty: m.ty };
                }
            };
        }
        addChild(c) {
            c.parent = this;
            this.children.push(c);
            return c;
        }
        destroy() {
            this.children = [];
        }
    }
    class MockSprite extends MockContainer {
        constructor(texture = null) {
            super();
            this.texture = texture;
        }
    }

    let camReady = false;
    let camPanX = 0;
    let camZoom = 3; // cssH=600 => ppu=100, zoomFactor=1.0
    const renderer = {
        cols: 4,
        rows: 4,
        _drawnSig: "ready",
        version: 1,
        cam: {
            get x() { return camPanX; },
            z: 0,
            get zoom() { return camZoom; },
            yaw: 45,
            pitch: 35
        },
        topAt: (gx, gz) => (gx >= 2 ? 2 : 0),
        project: ([gx, gy, gz]) => {
            if (!camReady) return null;
            const ppu = 600 / (2 * camZoom);
            return {
                x: 400 + (gx - camPanX) * ppu * 0.7 - gz * ppu * 0.3,
                y: 200 + gx * ppu * 0.25 + gz * ppu * 0.45 - gy * ppu * 0.5
            };
        },
        render() {}
    };

    const viewCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {}, after() {} };
    const root = { clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }), appendChild() {} };
    viewCanvas.parentElement = root;
    const view = {
        root,
        canvas: viewCanvas,
        renderer,
        weather: { set() {}, layers: [], tint: {} },
        cfg: { weatherProvider: () => [] }
    };

    const suppressRegion = {
        id: "supR",
        shapes: [{ type: "rectangle", x: 100, y: 200, width: 100, height: 100 }],
        polygons: [{ points: [100, 200, 200, 200, 200, 300, 100, 300] }],
        polygonTree: { testPoint: ({ x, y }) => x >= 100 && x < 200 && y >= 200 && y < 300 },
        behaviors: [{ id: "bSup", type: "fxmaster.suppressSceneParticles", disabled: false, system: { _edgeFadePercent: 0.2 } }]
    };
    const manualRegion = {
        id: "manR",
        shapes: [{ type: "rectangle", x: 200, y: 200, width: 200, height: 200 }],
        polygonTree: { testPoint: ({ x, y }) => x >= 200 && x < 400 && y >= 200 && y < 400 }
    };
    const scene = { id: "s25", flags: { fxmaster: {} }, regions: [suppressRegion, manualRegion] };

    // 1. 持久模式火焰模拟（含 wrapper 偏移与 glowLayer 兄弟容器）
    let capturedPersistentDimensions = null;
    const persistentSprites = [];
    const persistentGlowSprites = [];
    class FakePersistentFire extends MockContainer {
        constructor(opts) {
            super();
            this.opts = opts;
        }
        play() {
            capturedPersistentDimensions = this.__fxmParticleContext.dimensions;
            const wrapper = new MockContainer();
            wrapper.position.set(20, 10);
            this.addChild(wrapper);

            const glowLayer = new MockContainer();
            const fireLayer = new MockContainer();
            wrapper.addChild(glowLayer);
            wrapper.addChild(fireLayer);

            // (1) 棋盘外 (local 550+20=570 -> gx=4.7 > 4.05)；(2) 抑制区内 (local 130+20=150, 240+10=250)；
            // (3) 棋盘内高台区 (local 330+20=350, 290+10=300 -> gx=2.5, gz=1.0, gy=2)
            const points = [[550, 250], [130, 240], [330, 290]];
            for (const [x, y] of points) {
                const s = new MockSprite();
                s.position.set(x, y);
                s._fxmFireBaseScale = 0.3;
                s.scale.set(-0.3, 0.3);
                fireLayer.addChild(s);
                persistentSprites.push(s);

                const g = new MockSprite();
                g.position.set(x, y);
                g.scale.set(-0.3, 0.3);
                glowLayer.addChild(g);
                persistentGlowSprites.push(g);
            }
            this._fxmPersistentField = { wrapper, sprites: persistentSprites };
        }
    }

    // 2. 手动放置模式火焰模拟（每帧 sync 重设 placement.x/y，Region 内/外过滤 + glowSprite）
    let manualEffectRef = null;
    const manualPlacements = [
        { id: "mIn", x: 350, y: 350 },
        { id: "mOutRegion", x: 150, y: 250 }
    ];
    class FakeManualFire extends MockContainer {
        constructor(opts) {
            super();
            this.opts = opts;
            manualEffectRef = this;
        }
        play() {
            const wrapper = new MockContainer();
            this.addChild(wrapper);
            const fireLayer = new MockContainer();
            wrapper.addChild(fireLayer);
            const spriteMap = new Map();
            const sprites = [];
            for (const pl of manualPlacements) {
                const s = new MockSprite();
                s.position.set(pl.x, pl.y);
                s._fxmFireBaseScale = 0.5;
                s.scale.set(0.5, 0.5);
                fireLayer.addChild(s);
                sprites.push(s);
                const glowSprite = new MockSprite();
                spriteMap.set(pl.id, { sprite: s, glowSprite });
            }
            this._fxmManualField = {
                wrapper,
                sprites,
                spriteMap,
                sync() {
                    for (const pl of manualPlacements) {
                        const entry = spriteMap.get(pl.id);
                        entry.sprite.position.set(pl.x, pl.y);
                        entry.sprite.scale.set(entry.sprite._fxmFireBaseScale, entry.sprite._fxmFireBaseScale);
                    }
                }
            };
        }
    }

    // 3. 仿射平面粒子模拟（fish）
    let fishEffect = null;
    class FakeFishParticle extends MockContainer {
        constructor(opts) {
            super();
            this.opts = opts;
            fishEffect = this;
        }
        play() {}
    }

    const stageChildren = [];
    const mockPixi = {
        SCALE_MODES: { LINEAR: 1 },
        MIPMAP_MODES: { OFF: 0 },
        Matrix: MockMatrix,
        Rectangle: class Rect { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } },
        Texture: { EMPTY: { id: "empty" }, from: src => ({ src, baseTexture: { update() {} }, destroy() {} }) },
        Sprite: MockSprite,
        Container: MockContainer,
        Application: class App {
            constructor() {
                this.ticker = { stop() {} };
                this.stage = {
                    children: stageChildren,
                    addChildAt(c, idx) { stageChildren.splice(idx, 0, c); },
                    addChild(c) { stageChildren.push(c); }
                };
                this.renderer = { resolution: 1, resize() {}, render() {} };
            }
            destroy() {}
        },
        Ticker: {
            shared: {
                add: fn => tickerListeners.push(fn),
                remove: fn => {
                    const idx = tickerListeners.indexOf(fn);
                    if (idx >= 0) tickerListeners.splice(idx, 1);
                }
            }
        }
    };

    const defs = [
        { scope: "scene", kind: "particle", id: "fireP", type: "fireparticles", options: { manualPlacement: false } },
        { scope: "region", kind: "particle", id: "fireM", type: "fireparticles", options: { manualPlacement: true }, placeable: { document: manualRegion }, behavior: { id: "bM", system: {} } },
        { scope: "scene", kind: "particle", id: "fish1", type: "fish", options: {} }
    ];

    await withGlobalsAsync({
        window: { devicePixelRatio: 1 },
        document: {
            createElement: () => ({
                style: {},
                getContext: () => ({
                    save() {},
                    restore() {},
                    setTransform() {},
                    clearRect() {},
                    fillRect() {},
                    beginPath() { ctxOps.push("begin"); },
                    moveTo() {},
                    lineTo() {},
                    closePath() {},
                    fill(rule) { ctxOps.push(`fill:${rule ?? "nonzero"}:${this.globalCompositeOperation}`); }
                }),
                remove() {}
            })
        },
        PIXI: mockPixi,
        Hooks: {
            on: (n, fn) => {
                if (!hooks.has(n)) hooks.set(n, []);
                hooks.get(n).push(fn);
            },
            off: () => {}
        },
        game: {
            user: { getFlag: () => [] },
            modules: { get: () => ({ active: true }) },
            settings: { settings: new Map(), get: () => true }
        },
        canvas: {
            scene,
            dimensions: { size: 100, sceneX: 100, sceneY: 200, sceneWidth: 400, sceneHeight: 400, width: 600, height: 700 }
        },
        CONFIG: {
            fxmaster: {
                particleEffects: { fireparticles: FakePersistentFire, fish: FakeFishParticle },
                filterEffects: {},
                collectActiveEffectDefinitions: () => defs
            }
        }
    }, async () => {
        // 让第二项 region fire 使用 FakeManualFire：安装后用 manual 类替换再由第二个实例走 manual 构造，
        // 为此通过按 options.manualPlacement 分发的工厂类测试两条真实分支
        globalThis.CONFIG.fxmaster.particleEffects.fireparticles = class FireDispatch {
            constructor(opts) {
                const Cls = opts?.manualPlacement ? FakeManualFire : FakePersistentFire;
                return new Cls(opts);
            }
        };

        const cleanup = installDioramaFxMasterBridge(view, () => true);

        // 1. particleContext 保持真实 2D 场景尺寸
        assert.equal(capturedPersistentDimensions.sceneX, 100);
        assert.equal(capturedPersistentDimensions.sceneY, 200);
        assert.equal(capturedPersistentDimensions.sceneWidth, 400);
        assert.equal(capturedPersistentDimensions.sceneHeight, 400);
        assert.equal(capturedPersistentDimensions.size, 100);

        const persistentContainer = persistentSprites[0].parent.parent.parent.parent;
        const manualContainer = manualEffectRef.parent;
        const fishContainer = fishEffect.parent;

        // 2. 相机未就绪时全部粒子容器安全隐藏，不飘在视口上
        tickerListeners[0]();
        assert.equal(persistentContainer.visible, false);
        assert.equal(manualContainer.visible, false);
        assert.equal(fishContainer.visible, false);

        // 3. 相机就绪后首帧：直立火焰精准落点 + 边界/抑制过滤 + 辉光零滞后 + 仿射粒子棋盘遮罩
        camReady = true;
        tickerListeners[0]();

        assert.equal(persistentContainer.visible, true);
        assert.equal(persistentContainer.mask, null, "直立火焰不挂载像素遮罩以免切平火苗");
        assert.equal(persistentSprites[0].visible, false, "棋盘外火焰应隐藏");
        assert.equal(persistentGlowSprites[0].visible, false, "棋盘外辉光应同步隐藏");
        assert.equal(persistentSprites[1].visible, false, "抑制区内火焰应隐藏");
        assert.equal(persistentGlowSprites[1].visible, false, "抑制区内辉光应同步隐藏");
        assert.equal(persistentSprites[2].visible, true, "棋盘内高台火焰应可见");
        assert.equal(persistentEffectOffsetZeroed(persistentEffectWrapper(persistentSprites[2])), true);

        const expectedRaised = renderer.project([2.5, 2, 1.0]);
        assert.ok(Math.abs(persistentSprites[2].position.x - expectedRaised.x) < 1e-6);
        assert.ok(Math.abs(persistentSprites[2].position.y - expectedRaised.y) < 1e-6);
        assert.ok(Math.abs(persistentGlowSprites[2].position.x - expectedRaised.x) < 1e-6, "辉光克隆应同帧零滞后对齐");
        assert.ok(Math.abs(persistentGlowSprites[2].position.y - expectedRaised.y) < 1e-6);

        // 仿射粒子挂载了棋盘外框+抑制挖洞遮罩，并设置了正交仿射矩阵
        assert.ok(fishContainer.visible, "就绪后仿射粒子容器应可见");
        assert.ok(fishContainer.mask, "全图仿射粒子应挂载 2.5D 棋盘外框遮罩");
        assert.ok(ctxOps.includes("fill:nonzero:source-over"), "棋盘外框遮罩应先填充实心棋盘");
        assert.ok(ctxOps.includes("fill:evenodd:destination-out"), "存在抑制区时应挖去抑制多边形");
        const mExpected = computeDioramaPlaneMatrix(renderer, getDioramaGridMetrics(), 0);
        assert.ok(Math.abs(fishContainer.lastMatrix.a - mExpected.a) < 1e-6);
        assert.ok(Math.abs(fishContainer.lastMatrix.tx - mExpected.tx) < 1e-6);

        // 4. 手动模式在 field.sync() 重写 placement.x/y 且发生平移+2倍缩放时仍精准跟踪且无缩放累乘漂移
        camPanX = 1;
        camZoom = 1.5; // ppu = 600 / (2 * 1.5) = 200 => zoomFactor = 2.0
        manualEffectRef._fxmManualField.sync();
        tickerListeners[0]();

        // 缩放后持续第2帧再次 tick（验证静止缩放不会重复累乘2倍）
        manualEffectRef._fxmManualField.sync();
        tickerListeners[0]();

        const expectedRaisedZoom = renderer.project([2.5, 2, 1.0]);
        assert.ok(Math.abs(persistentSprites[2].position.x - expectedRaisedZoom.x) < 1e-6, "平移+缩放后高台火焰应贴合新投影点");
        assert.ok(Math.abs(persistentSprites[2].scale.x - (-0.6)) < 1e-6, "火焰水平镜像与2倍缩放应准确且不累乘");
        assert.ok(Math.abs(persistentSprites[2].scale.y - 0.6) < 1e-6);

        const manualSprites = manualEffectRef._fxmManualField.sprites;
        const manualInGlow = manualEffectRef._fxmManualField.spriteMap.get("mIn").glowSprite;
        const expectedManual = renderer.project([2.5, 2, 1.5]);
        assert.equal(manualSprites[0].visible, true, "Region 内手动火焰应显示");
        assert.equal(manualSprites[1].visible, false, "Region 外手动火焰应隐藏");
        assert.ok(Math.abs(manualSprites[0].position.x - expectedManual.x) < 1e-6, "手动火焰被 sync() 覆盖后仍应投影到 2.5D 坐标");
        assert.ok(Math.abs(manualSprites[0].scale.x - 1.0) < 1e-6, "手动火焰应随 2 倍缩放放大且不累乘");
        assert.ok(Math.abs(manualInGlow.position.x - expectedManual.x) < 1e-6, "手动火焰辉光应同帧对齐");

        cleanup();
    });

    function persistentEffectWrapper(sprite) {
        return sprite.parent.parent;
    }
    function persistentEffectOffsetZeroed(wrapper) {
        return wrapper.position.x === 0 && wrapper.position.y === 0;
    }
});

test("fireparticles 隔离场景灯光副作用并按实例透传 regionId/behaviorId 与只读手动点位", async () => {
    const hooks = new Map();
    const createdInstances = [];
    let staticSideEffectCalls = 0;

    class IsolatedFireStub {
        static get manualPlacementFlag() {
            return "fireParticlesManualPlacements";
        }
        static syncManualLights() {
            staticSideEffectCalls++;
        }
        static registerManualEffect() {
            staticSideEffectCalls++;
        }
        static unregisterManualEffect() {
            staticSideEffectCalls++;
        }
        static migrateManualPlacementDirections() {
            staticSideEffectCalls++;
        }
        constructor(opts) {
            this.opts = opts;
            this.ctxOnConstruct = opts.__fxmParticleContext;
            this.constructor.syncManualLights();
            if (!Array.isArray(opts.__fxmViewerManualPlacements)) {
                this.constructor.registerManualEffect(this);
            }
            createdInstances.push(this);
        }
        play() {
            if (this.opts?.manualPlacement) {
                this.constructor.registerManualEffect(this);
            }
        }
        stop() {
            this.constructor.unregisterManualEffect(this);
        }
        destroy() {
            this.constructor.unregisterManualEffect(this);
        }
    }

    const regionDoc = {
        id: "regFire",
        shapes: [{ type: "rectangle", x: 0, y: 0, width: 200, height: 200 }]
    };
    const scene = {
        id: "scIso",
        flags: {
            fxmaster: {},
            "fxmaster-plus": {
                fireParticlesManualPlacements: [
                    { id: "pScene", x: 50, y: 50 },
                    { id: "pRegA", x: 100, y: 100, regionId: "regFire", behaviorId: "behFire" },
                    { id: "pRegOther", x: 150, y: 150, regionId: "regFire", behaviorId: "behOther" }
                ]
            }
        },
        regions: [regionDoc],
        getFlag: (mod, key) => scene.flags?.[mod]?.[key]
    };

    const defs = [
        { scope: "scene", kind: "particle", id: "autoFire", type: "fireparticles", options: { manualPlacement: false } },
        {
            scope: "region",
            kind: "particle",
            type: "fireparticles",
            options: { manualPlacement: true },
            placeable: { document: regionDoc },
            behavior: { id: "behFire", system: {} }
        }
    ];

    const stageChildren = [];
    const mockPixi = {
        Matrix: { IDENTITY: { clone: () => ({}) } },
        Rectangle: class Rect { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } },
        Texture: { EMPTY: {}, from: () => ({ baseTexture: { update() {} }, destroy() {} }) },
        Sprite: class Sprite { constructor(t) { this.texture = t; this.position = { set() {} }; } destroy() {} },
        Container: class Container { constructor() { this.children = []; } addChild(c) { this.children.push(c); } destroy() {} },
        Application: class App {
            constructor() {
                this.ticker = { stop() {} };
                this.stage = { children: stageChildren, addChildAt(c, i) { stageChildren.splice(i, 0, c); }, addChild(c) { stageChildren.push(c); } };
                this.renderer = { resolution: 1, resize() {}, render() {} };
            }
            destroy() {}
        },
        Ticker: { shared: { add() {}, remove() {} } }
    };

    const viewCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {}, after() {} };
    const root = { clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }), appendChild() {} };
    viewCanvas.parentElement = root;
    const view = { root, canvas: viewCanvas, renderer: { render() {}, cols: 4, rows: 4 }, weather: { set() {} }, cfg: { weatherProvider: () => [] } };

    await withGlobalsAsync({
        window: { devicePixelRatio: 1 },
        document: { createElement: () => ({ style: {}, getContext: () => null, remove() {} }) },
        PIXI: mockPixi,
        Hooks: {
            on: (n, fn) => {
                if (!hooks.has(n)) hooks.set(n, []);
                hooks.get(n).push(fn);
            },
            off: (n, fn) => {
                const list = hooks.get(n);
                if (!list) return;
                const idx = list.indexOf(fn);
                if (idx >= 0) list.splice(idx, 1);
            }
        },
        game: {
            user: { isGM: true, getFlag: () => [] },
            modules: { get: () => ({ active: true }) },
            settings: { settings: new Map(), get: () => true }
        },
        canvas: { scene, dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 400, sceneHeight: 400 } },
        CONFIG: {
            fxmaster: {
                particleEffects: { fireparticles: IsolatedFireStub },
                filterEffects: {},
                collectActiveEffectDefinitions: () => defs
            }
        }
    }, async () => {
        const cleanup = installDioramaFxMasterBridge(view, () => true);
        assert.equal(staticSideEffectCalls, 0, "构造与启动阶段绝不能触发 FXMaster+ 灯光/全局注册写入");
        assert.equal(createdInstances.length, 2);
        assert.equal(createdInstances[0].ctxOnConstruct.regionId, undefined);
        assert.equal(createdInstances[1].ctxOnConstruct.regionId, "regFire");
        assert.equal(createdInstances[1].ctxOnConstruct.behaviorId, "behFire");
        assert.deepEqual(
            createdInstances[1].opts.__fxmViewerManualPlacements.map(p => p.id),
            ["pRegA"],
            "区域手动火焰应只接收归属当前 regionId+behaviorId 的手动点位"
        );

        // 在 2D 场景新增一个区域手动火焰点位后，updateScene(flags.fxmaster-plus) 应自动热刷新实例
        scene.flags["fxmaster-plus"].fireParticlesManualPlacements.push({
            id: "pRegB",
            x: 120,
            y: 120,
            regionId: "regFire",
            behaviorId: "behFire"
        });
        for (const fn of hooks.get("updateScene")) fn(scene, { flags: { "fxmaster-plus": {} } });
        await new Promise(resolve => queueMicrotask(resolve));
        assert.equal(staticSideEffectCalls, 0, "重建与销毁阶段同样不应触发 FXMaster+ 静态写场景方法");
        assert.equal(createdInstances.length, 3, "仅手动点位变化对应的区域实例应按新点位重建");
        assert.deepEqual(createdInstances[2].opts.__fxmViewerManualPlacements.map(p => p.id), ["pRegA", "pRegB"]);

        cleanup();
        assert.equal(staticSideEffectCalls, 0, "卸载清理同样不应触发静态写入");
    });
});

test("clientSettingChanged 关闭天气/Token 门控重算、绝招反冲画布列表与堆栈容器复用重排", async () => {
    const hooks = new Map();
    const createdCanvasEls = [];
    let weatherEnabled = true;
    let controlledTokens = [];
    let leafTextures = ["modules/fxmaster-plus/a1.webp", "modules/fxmaster-plus/a2.webp"];
    let weatherSetCount = 0;

    class SummerLeavesStub {
        static selectedLeafTextures() {
            return leafTextures.slice();
        }
    }
    const createdParticles = [];
    const destroyedParticles = [];
    class StackParticle {
        constructor(opts) {
            this.opts = opts;
            createdParticles.push(opts.tag);
        }
        play() {}
        destroy() { destroyedParticles.push(this.opts.tag); }
    }
    class SimpleFilter {
        constructor() { this.uniforms = {}; }
        play() {}
        destroy() {}
    }

    const stageChildren = [];
    const mockPixi = {
        Matrix: { IDENTITY: { clone: () => ({}) } },
        Rectangle: class Rect { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } },
        Texture: { EMPTY: {}, from: () => ({ frame: { width: 800, height: 600 }, updateUvs() {}, baseTexture: { update() {} }, destroy() {} }) },
        Sprite: class Sprite { constructor(t) { this.texture = t; this.position = { set() {} }; this.visible = true; this.filters = null; } destroy() {} },
        Container: class Container {
            constructor() { this.children = []; this.mask = null; this.parent = null; }
            addChild(c) { c.parent = this; this.children.push(c); }
            removeChild(c) {
                const idx = this.children.indexOf(c);
                if (idx >= 0) this.children.splice(idx, 1);
                if (c) c.parent = null;
            }
            setChildIndex(c, idx) {
                const cur = this.children.indexOf(c);
                if (cur < 0) return;
                this.children.splice(cur, 1);
                this.children.splice(idx, 0, c);
            }
            destroy() {
                this.parent?.removeChild?.(this);
                this.children = [];
            }
        },
        Application: class App {
            constructor() {
                this.ticker = { stop() {} };
                this.stage = {
                    children: stageChildren,
                    addChildAt(c, idx) { c.parent = this; stageChildren.splice(idx, 0, c); },
                    addChild(c) { c.parent = this; stageChildren.push(c); },
                    removeChild(c) {
                        const idx = stageChildren.indexOf(c);
                        if (idx >= 0) stageChildren.splice(idx, 1);
                        if (c) c.parent = null;
                    }
                };
                this.renderer = { resolution: 1, resize() {}, render() {} };
            }
            destroy() {}
        },
        Ticker: { shared: { add() {}, remove() {} } }
    };

    const gateRegion = { id: "regGate", shapes: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 100 }] };
    const scene = {
        id: "scStack",
        flags: {
            fxmaster: {
                stack: [{ uid: "scene:particle:fw1" }, { uid: "scene:particle:fw2" }]
            }
        },
        regions: [gateRegion],
        getFlag: (mod, key) => scene.flags?.[mod]?.[key]
    };

    const viewCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {}, after() {} };
    const root = { clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }), appendChild() {} };
    viewCanvas.parentElement = root;
    const weather = {
        layers: [],
        tint: { hidden: false },
        set(list) {
            weatherSetCount++;
            this.layers = list;
        }
    };
    const view = { root, canvas: viewCanvas, renderer: { render() {}, cols: 4, rows: 4 }, weather, cfg: { weatherProvider: () => [] } };

    await withGlobalsAsync({
        window: { devicePixelRatio: 1 },
        document: {
            createElement: () => {
                const el = { style: {}, getContext: () => null, remove() {} };
                createdCanvasEls.push(el);
                return el;
            }
        },
        PIXI: mockPixi,
        Hooks: {
            on: (n, fn) => {
                if (!hooks.has(n)) hooks.set(n, []);
                hooks.get(n).push(fn);
            },
            off: () => {}
        },
        game: {
            user: { getFlag: () => [] },
            modules: {
                get: id => ({
                    active: true,
                    api: id === "rutz-diorama" ? { isOpen: true, view } : undefined
                })
            },
            settings: {
                settings: new Map([["rutz-diorama.weather", {}], ["xjzl-system.dioramaFxMasterBridge", {}]]),
                get: (_ns, k) => (k === "weather" ? weatherEnabled : true)
            }
        },
        canvas: {
            scene,
            tokens: { get controlled() { return controlledTokens; } },
            dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 400, sceneHeight: 400 }
        },
        CONFIG: {
            fxmaster: {
                particleEffects: { summerleaves: SummerLeavesStub, fireworks: StackParticle },
                filterEffects: { oldfilm: SimpleFilter },
                collectActiveEffectDefinitions: () => {
                    const out = [
                        { scope: "scene", kind: "particle", id: "leafS", type: "summerleaves", options: {} },
                        { scope: "scene", kind: "particle", id: "fw1", type: "fireworks", options: { tag: "A" } },
                        { scope: "scene", kind: "particle", id: "fw2", type: "fireworks", options: { tag: "B" } },
                        { scope: "scene", kind: "filter", id: "flt1", type: "oldfilm", options: {} }
                    ];
                    if (controlledTokens.length > 0) {
                        out.push({
                            scope: "region",
                            kind: "particle",
                            type: "fireworks",
                            options: { tag: "GATED" },
                            placeable: { document: gateRegion },
                            behavior: { id: "bGate", system: {} }
                        });
                    }
                    return out;
                }
            }
        }
    }, async () => {
        const cleanup = installDioramaFxMasterBridge(view, () => true);

        // 1. 夏叶同数量不同贴图路径变化必须刷新 WeatherOverlay（不再被 tex.length 短路）
        const setsBefore = weatherSetCount;
        leafTextures = ["modules/fxmaster-plus/b1.webp", "modules/fxmaster-plus/b2.webp"];
        for (const fn of hooks.get("updateScene")) fn(scene, { flags: { fxmaster: {} } });
        await new Promise(resolve => queueMicrotask(resolve));
        assert.equal(weatherSetCount, setsBefore + 1, "同长度不同贴图路径应产生新签名并刷新天气");
        assert.deepEqual(weather.layers[0].tex, ["modules/fxmaster-plus/b1.webp", "modules/fxmaster-plus/b2.webp"]);

        // 2. 绝招反冲画布列表包含可见覆盖画布
        assert.deepEqual(getDioramaRecoilElements(), [viewCanvas, createdCanvasEls[0]]);
        assert.equal(getDioramaFxMasterOverlayElement(view), createdCanvasEls[0]);

        // 3. 调整 FXMaster stack 顺序时应原地重排容器而非销毁重建
        const tagIndex = tag => stageChildren.findIndex(c => c.children?.[0]?.opts?.tag === tag);
        assert.ok(tagIndex("A") < tagIndex("B"), "初始应为 A 在 B 下方");
        assert.deepEqual(createdParticles, ["A", "B"]);
        scene.flags.fxmaster.stack = [{ uid: "scene:particle:fw2" }, { uid: "scene:particle:fw1" }];
        for (const fn of hooks.get("updateScene")) fn(scene, { flags: { fxmaster: { stack: scene.flags.fxmaster.stack } } });
        await new Promise(resolve => queueMicrotask(resolve));
        assert.ok(tagIndex("B") < tagIndex("A"), "调整堆栈后 B 应排在 A 前方");
        assert.deepEqual(createdParticles, ["A", "B"], "栈重排应复用现有实例而不是重建");
        assert.equal(destroyedParticles.length, 0);

        // 4. controlToken 应重算 Token 门控区域
        controlledTokens = [{ document: { parent: scene } }];
        for (const fn of hooks.get("controlToken")) fn(controlledTokens[0]);
        await new Promise(resolve => queueMicrotask(resolve));
        assert.ok(tagIndex("GATED") >= 0, "选中 Token 后门控区域粒子应被创建");

        controlledTokens = [];
        for (const fn of hooks.get("controlToken")) fn({ document: { parent: scene } });
        await new Promise(resolve => queueMicrotask(resolve));
        assert.equal(tagIndex("GATED"), -1, "释放 Token 后门控区域粒子应被移除");

        // 5. clientSettingChanged 关闭 rutz-diorama.weather 时应同步清空滤镜与粒子并隐藏覆盖画布
        weatherEnabled = false;
        for (const fn of hooks.get("clientSettingChanged")) fn("rutz-diorama.weather", false);
        await new Promise(resolve => queueMicrotask(resolve));
        assert.equal(createdCanvasEls[0].style.display, "none", "关闭 Rutz 天气后应隐藏桥接覆盖画布");
        assert.equal(weather.layers.length, 0, "关闭 Rutz 天气后应清空天气层");
        assert.deepEqual(getDioramaRecoilElements(), [viewCanvas], "隐藏覆盖画布时反冲只作用于主画布");

        cleanup();
    });
});

test("PIXI 初始化失败时降级并保留 Rutz 原生 look/lightning 与 CSS 滤镜表现", async () => {
    const hooks = new Map();
    let disableAll = false;
    const viewCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: { filter: "sepia(0.4)" }, after() {} };
    const root = { clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }), appendChild() {} };
    viewCanvas.parentElement = root;
    const weather = {
        layers: [],
        tint: { hidden: false },
        look: null,
        bolt: null,
        set(list) {
            this.layers = [];
            this.look = null;
            this.bolt = null;
            for (const l of list) {
                if (l.kind === "look") this.look = l;
                else if (l.kind === "lightning") this.bolt = l;
                else this.layers.push(l);
            }
        }
    };
    const view = {
        root,
        canvas: viewCanvas,
        renderer: { canvas: viewCanvas, render() {} },
        weather,
        cfg: {
            weatherProvider: () => [
                { kind: "rain", density: 1, wind: 1, tint: null },
                // 同时存在带 alpha 的雾粒子与无 alpha 的雾滤镜时，降级分支应只保留后者避免雾粒子双绘
                { kind: "fog", density: 0.9, speed: 1, scale: 1, alpha: 0.8, tint: "#aaaaaa" },
                { kind: "fog", density: 1.2, speed: 0.8, scale: 1.5, dir: 0.5, tint: "#cccccc" },
                { kind: "look", sepia: 0.4, saturate: 1, contrast: 1, brightness: 1, tint: null, tintA: 0 },
                { kind: "lightning", period: 5000, duration: 300, brightness: 1.3 }
            ]
        }
    };

    const origWarn = console.warn;
    console.warn = () => {};
    try {
        await withGlobalsAsync({
            window: { devicePixelRatio: 1 },
            document: { createElement: () => ({ style: {}, remove() {} }) },
            Hooks: {
                on: (n, fn) => {
                    if (!hooks.has(n)) hooks.set(n, []);
                    hooks.get(n).push(fn);
                },
                off: () => {}
            },
            PIXI: {
                Application: class BrokenPixiApp {
                    constructor() {
                        throw new Error("webgl context lost");
                    }
                }
            },
            game: {
                user: { getFlag: () => [] },
                modules: { get: () => ({ active: true }) },
                settings: {
                    settings: new Map([["fxmaster.disableAll", {}], ["rutz-diorama.weather", {}]]),
                    get: (_ns, k) => (k === "disableAll" ? disableAll : true)
                }
            },
            canvas: {
                scene: { id: "sFail", flags: { fxmaster: {} }, regions: [] },
                dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 400, sceneHeight: 400 }
            },
            CONFIG: {
                fxmaster: {
                    particleEffects: { sandstorm: class {} },
                    filterEffects: { oldfilm: class {}, fog: class {} },
                    collectActiveEffectDefinitions: () => [
                        { scope: "scene", kind: "particle", id: "pSand", type: "sandstorm", options: {} },
                        { scope: "scene", kind: "filter", id: "f1", type: "oldfilm", options: {} },
                        { scope: "scene", kind: "filter", id: "f2", type: "fog", options: {} }
                    ]
                }
            }
        }, async () => {
            const cleanup = installDioramaFxMasterBridge(view, () => true);
            assert.ok(weather.look, "PIXI 初始化失败时应保留 Rutz 原生 look 表现");
            assert.ok(weather.bolt, "PIXI 初始化失败时应保留 Rutz 原生 lightning 表现");
            assert.equal(
                weather.layers.filter(l => l.kind === "fog").length,
                2,
                "应只有 1 层桥接雾粒子 + 1 层原生 fog 滤镜，不重复 Rutz 返回的雾粒子"
            );
            assert.ok(weather.layers.some(l => String(l.uid).startsWith("rutz:fog:")), "应保留无 alpha 的原生 fog 滤镜");
            assert.equal(viewCanvas.style.filter, "sepia(0.4)", "降级时不清除 Rutz 原有 CSS 滤镜");
            assert.equal(weather.tint.hidden, false, "降级时不隐藏 Rutz 原有色调遮罩");
            assert.equal(getDioramaFxMasterOverlayElement(view), null);

            // 降级状态下关闭 FXMaster 总开关时，清掉原生 FXMaster look/lightning/fog，但保留 Foundry 核心天气
            disableAll = true;
            for (const fn of hooks.get("updateSetting")) fn({ key: "fxmaster.disableAll" });
            await new Promise(resolve => queueMicrotask(resolve));
            assert.equal(weather.look, null, "disableAll=true 后降级分支不应再回传 FXMaster look");
            assert.equal(weather.bolt, null, "disableAll=true 后降级分支不应再回传 FXMaster lightning");
            assert.equal(weather.layers.some(l => String(l.uid).startsWith("rutz:fog:")), false, "disableAll=true 后不应再回传 FXMaster fog");
            assert.deepEqual(weather.layers.map(l => l.uid), ["core:rain"], "disableAll=true 后应继续保留 Foundry 原生核心天气");

            cleanup();
        });
    } finally {
        console.warn = origWarn;
    }
});

test("fxmaster.disableAll 通过 createSetting/updateSetting 同步并支持区域遮罩单帧复用与更新失效", async () => {
    const hooks = new Map();
    const tickerListeners = [];
    const createdCanvasEls = [];
    let disableAll = false;
    let serializeCount = 0;

    const regionShapes = [
        {
            type: "rectangle",
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            toJSON() {
                serializeCount++;
                return { type: this.type, x: this.x, y: this.y, width: this.width, height: this.height };
            }
        }
    ];
    const regionDoc = {
        id: "regCache",
        shapes: regionShapes
    };

    class RegionFilter {
        constructor() {
            this.uniforms = {
                viewSize: new Float32Array([1, 1]),
                uRegionShape: 0,
                maskWorldReady: 1,
                maskSampler: null,
                hasMask: 0,
                maskReady: 0,
                invertMask: 0,
                maskSoft: 0,
                uUsePct: 0,
                uFadeWorld: 0,
                uFadePx: 0
            };
        }
        play() {}
        apply() {}
        destroy() {}
    }

    const stageChildren = [];
    const viewCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {}, after() {} };
    const root = { clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }), appendChild() {} };
    viewCanvas.parentElement = root;
    const renderer = {
        cols: 4,
        rows: 4,
        _drawnSig: "drawn",
        version: 1,
        cam: { x: 2, z: 2, zoom: 4, yaw: 45, pitch: 35 },
        topAt: () => 0,
        project: ([gx, gy, gz]) => ({ x: 100 + gx * 50, y: 100 + gz * 30 - gy * 15 }),
        render() {}
    };
    const weather = { layers: [], tint: {}, set(list) { this.layers = list; } };
    const view = { root, canvas: viewCanvas, renderer, weather, cfg: { weatherProvider: () => [] } };
    const scene = { id: "scOpt", flags: { fxmaster: {} }, regions: [regionDoc] };

    const mockPixi = {
        SCALE_MODES: { LINEAR: 1 },
        MIPMAP_MODES: { OFF: 0 },
        Matrix: { IDENTITY: { clone: () => ({}) } },
        Rectangle: class Rect { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } },
        Texture: {
            EMPTY: { id: "empty" },
            from: src => ({
                src,
                frame: { x: 0, y: 0, width: 800, height: 600 },
                updateUvs() {},
                baseTexture: { resolution: 1, realWidth: 800, realHeight: 600, setRealSize() {}, update() {} },
                destroy() {}
            })
        },
        Sprite: class Sprite {
            constructor(t) { this.texture = t; this.position = { set() {} }; this.visible = true; this.filters = null; }
            destroy() {}
        },
        Container: class Container {
            constructor() { this.children = []; }
            addChild(c) { this.children.push(c); }
            destroy() {}
        },
        Application: class App {
            constructor() {
                this.ticker = { stop() {} };
                this.stage = { children: stageChildren, addChildAt(c, idx) { stageChildren.splice(idx, 0, c); }, addChild(c) { stageChildren.push(c); } };
                this.renderer = {
                    resolution: 1,
                    resize() {},
                    render(target) {
                        for (const child of target?.children ?? []) {
                            if (child.visible !== false && Array.isArray(child.filters)) {
                                for (const f of child.filters) f.apply();
                            }
                        }
                    }
                };
            }
            destroy() {}
        },
        Ticker: {
            shared: {
                add: fn => tickerListeners.push(fn),
                remove: fn => {
                    const idx = tickerListeners.indexOf(fn);
                    if (idx >= 0) tickerListeners.splice(idx, 1);
                }
            }
        }
    };

    await withGlobalsAsync({
        window: { devicePixelRatio: 1 },
        document: {
            createElement: () => {
                const el = {
                    style: {},
                    width: 0,
                    height: 0,
                    getContext: () => ({
                        save() {}, restore() {}, setTransform() {}, clearRect() {},
                        fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}
                    }),
                    remove() {}
                };
                createdCanvasEls.push(el);
                return el;
            }
        },
        PIXI: mockPixi,
        Hooks: {
            on: (n, fn) => {
                if (!hooks.has(n)) hooks.set(n, []);
                hooks.get(n).push(fn);
            },
            off: () => {}
        },
        game: {
            user: { getFlag: () => [] },
            modules: { get: () => ({ active: true }) },
            settings: {
                settings: new Map([["fxmaster.disableAll", {}], ["rutz-diorama.weather", {}], ["xjzl-system.dioramaFxMasterBridge", {}]]),
                get: (_ns, k) => (k === "disableAll" ? disableAll : true)
            }
        },
        canvas: { scene, dimensions: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 400, sceneHeight: 400 } },
        CONFIG: {
            fxmaster: {
                particleEffects: {},
                filterEffects: { regflt: RegionFilter },
                collectActiveEffectDefinitions: () => [
                    {
                        scope: "region",
                        kind: "filter",
                        type: "regflt",
                        options: {},
                        placeable: { document: regionDoc },
                        behavior: { id: "bReg", system: {} }
                    }
                ]
            }
        }
    }, async () => {
        const cleanup = installDioramaFxMasterBridge(view, () => true);
        assert.equal(createdCanvasEls[0].style.display, "block");

        // 1. 第 1 帧包含 _syncAllMasks() + filter.apply()，形状签名只序列化 1 次；第 2 帧静态命中缓存为 0 次额外序列化
        tickerListeners[0]();
        assert.equal(serializeCount, 1, "单帧内 _syncAllMasks 与 filter.apply 应共享当帧遮罩结果，避免重复序列化");
        tickerListeners[0]();
        assert.equal(serializeCount, 1, "区域未更新时下一帧应直接命中形状签名缓存");

        // 2. 原地修改形状并触发 updateRegion 后，缓存应立即失效重算 1 次
        regionShapes[0].width = 300;
        for (const fn of hooks.get("updateRegion")) fn(regionDoc);
        await new Promise(resolve => queueMicrotask(resolve));
        tickerListeners[0]();
        assert.equal(serializeCount, 2, "updateRegion 后应失效并重算 1 次形状签名");

        // 3. createSetting / updateSetting 切换 fxmaster.disableAll 应同步停用并恢复 2.5D 效果
        disableAll = true;
        for (const fn of hooks.get("createSetting")) fn({ key: "fxmaster.disableAll" });
        await new Promise(resolve => queueMicrotask(resolve));
        assert.equal(createdCanvasEls[0].style.display, "none", "首次保存 fxmaster.disableAll=true 应清空并隐藏 2.5D 效果");

        disableAll = false;
        for (const fn of hooks.get("updateSetting")) fn({ key: "fxmaster.disableAll" });
        await new Promise(resolve => queueMicrotask(resolve));
        assert.equal(createdCanvasEls[0].style.display, "block", "后续关闭 fxmaster.disableAll=false 应恢复 2.5D 效果");

        cleanup();
    });
});
