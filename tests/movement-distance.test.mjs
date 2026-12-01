import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, runInContext, SourceTextModule } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));

test("SquareGrid.prototype.measurePath 保留 2D 原算法：非整格中心偏差 1.25 格仍为 1 且支持地形倍率", async () => {
    const context = createContext({
        terrainDifficulty: 1,
        unitDist: 1
    });
    runInContext(`
        const hooks = [];
        globalThis.Hooks = {
            once: (event, callback) => hooks.push({ event, callback }),
            on: () => {}
        };
        globalThis.console = { log() {}, warn() {}, error(...args) { throw new Error(args.join(" ")); } };
        class Document {}
        class Actor extends Document {}
        class Item extends Document {}
        class ActiveEffect extends Document {}
        class Combat extends Document {}
        class ApplicationV2 { static DEFAULT_OPTIONS = {}; }
        class TypeDataModel {}
        class Field {}
        class SquareGrid {
            constructor() {
                this.diagonals = 1;
                this.distance = globalThis.unitDist;
            }
            measurePath(waypoints) {
                const segments = [];
                let totalDist = 0;
                let totalCost = 0;
                for (let i = 0; i < waypoints.length - 1; i++) {
                    const p0 = waypoints[i];
                    const p1 = waypoints[i + 1];
                    const dx = Math.abs(p1.x - p0.x) / 100;
                    const dy = Math.abs(p1.y - p0.y) / 100;
                    // 复现 Foundry 核心语义：distance 按像素中心欧氏距离，cost 按经过的整格步数计费
                    const dist = Math.hypot(dx, dy) * globalThis.unitDist;
                    const gridSteps = Math.max(Math.round(dx), Math.round(dy));
                    const cost = gridSteps * globalThis.unitDist * globalThis.terrainDifficulty;
                    segments.push({ distance: dist, cost });
                    totalDist += dist;
                    totalCost += cost;
                }
                return { segments, distance: totalDist, cost: totalCost };
            }
        }
        const collection = { registerSheet() {}, unregisterSheet() {} };
        globalThis.Actor = Actor;
        globalThis.Item = Item;
        globalThis.ActiveEffect = ActiveEffect;
        globalThis.CONFIG = {
            Actor: {}, Item: {}, ActiveEffect: {}, Combat: {}, ui: {}, time: {}, queries: {},
            Region: { objectClass: class Region {} }, Canvas: {},
            RegionBehavior: { dataModels: {}, typeIcons: {}, typeHints: {} },
            statusEffects: [], specialStatusEffects: { BLIND: "blind" }
        };
        globalThis.CONST = {
            GRID_DIAGONALS: { EQUIDISTANT: 1 },
            DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 },
            REGION_EVENTS: {}
        };
        globalThis.foundry = {
            abstract: { Document, TypeDataModel },
            data: { fields: new Proxy({}, { get: () => Field }), regionBehaviors: { RegionBehaviorType: class {} } },
            grid: { SquareGrid },
            documents: { Combat, collections: { Actors: collection, Items: collection } },
            applications: {
                api: { ApplicationV2, HandlebarsApplicationMixin: base => base, DialogV2: class {} },
                apps: { DocumentSheetConfig: { registerSheet() {}, unregisterSheet() {} } },
                sheets: new Proxy({}, { get: () => ApplicationV2 }),
                ui: { GamePause: ApplicationV2 },
                handlebars: { renderTemplate: async () => "", loadTemplates: async () => {} }
            },
            utils: {
                getProperty: (o, k) => k.split(".").reduce((v, p) => v?.[p], o),
                isPlainObject: v => v?.constructor === Object,
                deepClone: v => JSON.parse(JSON.stringify(v)),
                randomID: () => "test", debounce: fn => fn, mergeObject: (a, b) => Object.assign(a, b)
            }
        };
        globalThis.game = {
            system: { version: "test" },
            user: { id: "u1", isGM: true, targets: new Set() },
            users: { activeGM: null }, packs: [],
            i18n: { localize: k => k, format: k => k },
            settings: {
                register() {},
                get: (_s, k) => k === "customDistanceRule"
            }
        };
        globalThis.window = { innerWidth: 1600, innerHeight: 900, addEventListener() {} };
        globalThis.document = { addEventListener() {}, getElementById: () => null };
        globalThis.ui = { notifications: { info() {}, warn() {}, error(m) { throw new Error(m); } } };
        globalThis.canvas = { dimensions: { size: 100, distance: 1 } };
        globalThis.Handlebars = { registerHelper() {}, SafeString: class {} };
        globalThis.__emitInit = async () => {
            for (const h of hooks.filter(x => x.event === "init")) await h.callback();
        };
    `, context);

    const modules = new Map();
    const load = filename => {
        if (!modules.has(filename)) {
            modules.set(filename, new SourceTextModule(readFileSync(filename, "utf8"), {
                context,
                identifier: pathToFileURL(filename).href,
                initializeImportMeta(meta) { meta.url = pathToFileURL(filename).href; }
            }));
        }
        return modules.get(filename);
    };
    const entry = load(path.join(root, "xjzl-system.mjs"));
    await entry.link((specifier, mod) => load(fileURLToPath(new URL(specifier, mod.identifier))));
    await entry.evaluate({ timeout: 10000 });
    await context.__emitInit();

    const measure = (waypoints, { unitDist = 1, terrainDifficulty = 1 } = {}) => {
        context.unitDist = unitDist;
        context.terrainDifficulty = terrainDifficulty;
        context.canvas.dimensions.distance = unitDist;
        const grid = new context.foundry.grid.SquareGrid();
        return grid.measurePath(waypoints);
    };

    // 1. 复现不同体型 Token 中心相差 1.25 格（dx=125px, dy=0）-> 2D 距离严格为 1（不再退化成 0.8）
    assert.equal(measure([{ x: 0, y: 0 }, { x: 125, y: 0 }]).distance, 1);
    // 2. 1-2-2-2 对角线 + 2 倍困难地形 -> (1 + 2) * 2 = 6
    assert.equal(
        measure([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 200 }], { terrainDifficulty: 2 }).distance,
        6
    );
    // 3. 5 英尺每格，连续两步斜走 -> (1 + 2) * 5 = 15
    assert.equal(
        measure([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 200 }], { unitDist: 5 }).distance,
        15
    );
});
