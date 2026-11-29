// Foundry 的原生 pointerup 会先于 PIXI 收到真实事件；使用独立 ID 完成图块创建拖拽。
const TILE_POINTER_ID = 0x40000000;

/** 标记唯一的原生图块事件通路，避免它再次触发全局 Alt 目标快捷键。 */
export const DIORAMA_TILE_POINTER = Symbol("xjzlDioramaTilePointer");

function isDioramaToolActive(view) {
    return view.editing || view.stamping || view.wallMode || view.regionMode || view._pickOn
        || view._lightOn || view._tileOn || view.cfg.pick?.active?.() || view.cfg.lights?.active?.();
}

function isTokenSelectTool(view, isActive) {
    return isActive() && !isDioramaToolActive(view)
        && globalThis.canvas?.activeLayer === globalThis.canvas?.tokens
        && globalThis.game?.activeTool === "select";
}

function installTokenSelection(view, isActive, wrap) {
    wrap(view, "_down", original => function (event) {
        const result = original.call(this, event);
        if (event.button !== 0 || event.pointerType === "touch" || !isActive()
            || isDioramaToolActive(this) || globalThis.canvas?.activeLayer !== globalThis.canvas?.tokens) return result;

        const drag = this._drag;
        if (!drag || drag.button !== 0) return result;
        if (globalThis.game?.activeTool !== "select") return result;

        // 保留不可编辑模式、修饰键标尺和可拖 Token；空地或不可拖立牌都进入 Rutz 框选。
        drag.box = false;
        if (typeof this.cfg?.onBoxSelect === "function"
            && !event.altKey && !event.ctrlKey && !event.metaKey
            && !drag.ruler && !drag.tokenId
            && (drag.hit?.type === "cell" || drag.hit?.type === "token")) drag.box = true;
        return result;
    });

    wrap(view.cfg, "onBoxSelect", original => function (ids, event) {
        if (!isTokenSelectTool(view, isActive)) return original.call(this, ids, event);

        const layer = globalThis.canvas.tokens;
        const selected = new Set(ids);
        if (!event?.shiftKey) {
            for (const token of Array.from(layer.controlled)) {
                if (!selected.has(token.id)) token.release();
            }
        }
        for (const id of selected) {
            const token = layer.get(id);
            if (token?.isOwner && token.visible && token.renderable !== false && token.interactive !== false
                && !token.controlled) token.control({ releaseOthers: false });
        }
    });

    wrap(view.cfg, "onCellClick", original => function (col, row, event) {
        if (!isTokenSelectTool(view, isActive) || event?.ctrlKey || event?.metaKey) {
            return original.call(this, col, row, event);
        }
        // 保留 Rutz 可选的空地左键移动；否则按 Foundry 设置处理空地点击选区。
        if (globalThis.game.settings.get("rutz-diorama", "clickMove") === "left") {
            return original.call(this, col, row, event);
        }
        view.cfg.onTokenClick?.(null, event);
        if (globalThis.game.settings.get("core", "leftClickRelease") && !event?.shiftKey) {
            globalThis.canvas.tokens.releaseAll();
        }
    });
}

function getTilePlacementRoute(view) {
    const canvas = globalThis.canvas;
    const board = canvas?.app?.view ?? canvas?.app?.canvas;
    const features = canvas?.app?.renderer?.events?.features;
    const { sceneX, sceneY, size } = canvas?.dimensions ?? {};
    if (!canvas?.ready || canvas.activeLayer !== canvas.tiles || globalThis.game?.activeTool !== "tile"
        || isDioramaToolActive(view) || !board || !features || typeof globalThis.PointerEvent !== "function"
        || typeof board.dispatchEvent !== "function" || typeof board.getBoundingClientRect !== "function"
        || !canvas.stage?.toGlobal || !(size > 0)) return null;

    // Rutz 在背景偏移的方格场景中从左上方的网格线起算。
    const originX = Math.floor(sceneX / size + 1e-6) * size;
    const originY = Math.floor(sceneY / size + 1e-6) * size;
    const shifted = Math.abs(sceneX - originX) > 0.5 || Math.abs(sceneY - originY) > 0.5;
    return { canvas, board, features, size, ox: shifted ? originX : sceneX, oy: shifted ? originY : sceneY };
}

function getScenePoint(view, event, { ox, oy, size }) {
    const [x, y] = view._xy(event);
    const hit = view.renderer.pick(x, y, { tokens: false, doors: false });
    if (hit?.type !== "cell") return null;
    return {
        x: ox + (hit.col + (hit.fx ?? 0.5)) * size,
        y: oy + (hit.row + (hit.fz ?? 0.5)) * size
    };
}

/** 把 Foundry 已计算吸附、尺寸和旋转的图块轮廓换回 Rutz 的格坐标。 */
function getTilePreviewPoints(route) {
    const { canvas, owner, ox, oy, size } = route;
    if (!owner || canvas.currentMouseManager !== owner) return null;
    const { shape, preview } = owner.interactionData ?? {};
    if (preview?._previewType !== "creation" || !shape || shape.isEmpty) return null;
    const points = shape.polygons?.[0]?.points;
    if (!points || points.length < 6) return null;
    const outline = [];
    for (let i = 0; i < points.length; i += 2) {
        outline.push([(points[i] - ox) / size, (points[i + 1] - oy) / size]);
    }
    return outline;
}

/** 将 2.5D 拾取点映射到 Foundry 原生画布，让核心处理图块尺寸、吸附和创建。 */
function dispatchTilePointer(route, type, point, source, button, buttons) {
    const { canvas, board, features } = route;
    const screen = canvas.stage.toGlobal(point);
    const rect = board.getBoundingClientRect();
    const resolution = canvas.app.renderer.events.resolution ?? canvas.app.renderer.resolution ?? 1;
    const savedMove = features.move;
    const savedGlobalMove = features.globalMove;
    try {
        features.move = features.globalMove = true;
        const event = new globalThis.PointerEvent(type, {
            clientX: rect.left + screen.x * resolution * rect.width / board.width,
            clientY: rect.top + screen.y * resolution * rect.height / board.height,
            pointerId: TILE_POINTER_ID,
            pointerType: source.pointerType ?? "mouse",
            isPrimary: true,
            button,
            buttons,
            shiftKey: source.shiftKey,
            ctrlKey: source.ctrlKey,
            altKey: source.altKey,
            metaKey: source.metaKey,
            bubbles: true,
            cancelable: true
        });
        Object.defineProperty(event, DIORAMA_TILE_POINTER, { value: true });
        board.dispatchEvent(event);
    } finally {
        features.move = savedMove;
        features.globalMove = savedGlobalMove;
    }
}

/** 仅为 Foundry「放置图块」工具转发左键，并在工具切换或视图关闭时清理该指针。 */
function installTilePlacement(view, isActive, signal, setTilePreview) {
    const element = view.canvas;
    if (!element?.addEventListener || !view._xy || !view.renderer?.pick) return () => {};

    let gesture;
    let hoverRoute;
    const dispatch = (route, type, point, source, button, buttons) => {
        dispatchTilePointer(route, type, point, source, button, buttons);
        if (type === "pointerleave") hoverRoute = null;
        else hoverRoute = { route, point: { x: point.x, y: point.y }, source };
    };
    const releaseHover = () => {
        if (!hoverRoute) return;
        const previous = hoverRoute;
        hoverRoute = null;
        // PIXI 按 pointerId 记录悬停目标；关闭 2.5D 前释放合成指针，免得污染后续 2D 点击。
        dispatch(previous.route, "pointerleave", previous.point, previous.source, -1, 0);
    };
    const clear = () => {
        const route = gesture;
        gesture = null;
        setTilePreview(null);
        releaseHover();
        if (route?.owner && route.canvas.currentMouseManager === route.owner) {
            if (route.owner.interactionData) route.owner.interactionData.cancelled = true;
            route.owner.cancel();
        }
    };
    const currentRoute = () => isActive() ? getTilePlacementRoute(view) : null;
    const sameRoute = (a, b) => a && b && a.canvas === b.canvas
        && a.board === b.board && a.features === b.features;
    const consume = event => event.stopImmediatePropagation();
    const listen = (name, handler) => element.addEventListener(name, handler, { capture: true, signal });

    listen("pointerdown", event => {
        if (event.button !== 0 || event.pointerType === "touch" || event.isPrimary === false) return;
        const route = currentRoute();
        if (gesture || !route) return;
        consume(event);
        if (route.canvas.currentMouseManager) return;
        const point = getScenePoint(view, event, route);
        if (!point) return;
        gesture = { ...route, point, id: event.pointerId, owner: null };
        element.setPointerCapture?.(event.pointerId);
        dispatch(gesture, "pointermove", point, event, -1, 0);
        dispatch(gesture, "pointerdown", point, event, 0, 1);
        gesture.owner = route.canvas.currentMouseManager;
    });

    listen("pointermove", event => {
        const route = gesture;
        if (!route || event.pointerId !== route.id) return;
        if (!sameRoute(route, currentRoute())) return clear();
        consume(event);
        const point = getScenePoint(view, event, route);
        if (!point) return;
        route.point = point;
        dispatch(route, "pointermove", point, event, -1, 1);
        setTilePreview(getTilePreviewPoints(route));
    });

    listen("pointerup", event => {
        const route = gesture;
        if (!route || event.button !== 0 || event.pointerId !== route.id) return;
        consume(event);
        if (!sameRoute(route, currentRoute())) return clear();
        const point = getScenePoint(view, event, route) ?? route.point;
        gesture = null;
        if (point.x !== route.point.x || point.y !== route.point.y) {
            dispatch(route, "pointermove", point, event, -1, 1);
        }
        dispatch(route, "pointerup", point, event, 0, 0);
        setTilePreview(null);
    });

    listen("dblclick", event => {
        if (event.button === 0 && currentRoute()) consume(event);
    });
    for (const name of ["pointercancel", "lostpointercapture"]) {
        listen(name, event => {
            if (gesture?.id === event.pointerId) clear();
        });
    }
    return clear;
}

/** 安装 Token 空地框选和图块放置补丁；返回清理函数以便视图关闭时完整撤销。 */
export function installDioramaLeftPointer(view, isActive, setTilePreview = () => {}) {
    if (!view?.cfg || typeof view._down !== "function") return null;
    const controller = new AbortController();
    const restore = [];
    const wrap = (object, key, build) => {
        const original = object[key];
        if (typeof original !== "function") return;
        const own = Object.hasOwn(object, key);
        const wrapped = build(original);
        object[key] = wrapped;
        restore.push(() => {
            if (object[key] !== wrapped) return;
            if (own) object[key] = original;
            else delete object[key];
        });
    };

    installTokenSelection(view, isActive, wrap);
    const clearTilePlacement = installTilePlacement(view, isActive, controller.signal, setTilePreview);
    return () => {
        controller.abort();
        try {
            clearTilePlacement();
            if (view._drag?.box) {
                view._drag = null;
                clearTimeout(view._pingTimer);
                view._drawBox?.(null);
            }
        } finally {
            for (const undo of restore) undo();
        }
    };
}
