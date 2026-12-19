import assert from "node:assert/strict";
import test from "node:test";

import {
    MAX_DRAW_AMOUNT,
    normalizeDrawAmount,
    normalizePickCount,
    getDefaultThemeForTab,
    getCompatiblePoolTabs,
    rollWeightedItems,
    rollFromSources,
    buildLootCardRenderData,
    CompendiumDrawManager
} from "../module/managers/compendium-draw-manager.mjs";

function createMockEnv() {
    const pushedEvents = [];
    const gmProgressEvents = [];
    const chatMessages = [];
    const renderedTemplates = [];
    const notices = { info: [], warn: [], error: [] };

    const gmUser = { id: "gm1", name: "司仪", isGM: true, active: true, avatar: "gm.png", character: null };
    const playerA = { id: "p1", name: "甲玩家", isGM: false, active: true, avatar: "p1.png", character: { name: "李逍遥", img: "hero1.png" } };
    const playerB = { id: "p2", name: "乙玩家", isGM: false, active: true, avatar: "p2.png", character: { name: "赵灵儿", img: "hero2.png" } };
    const playerOffline = { id: "p3", name: "离线侠", isGM: false, active: false, avatar: "p3.png", character: null };
    const users = [gmUser, playerA, playerB, playerOffline];
    users.activeGM = { ...gmUser, isSelf: true };
    users.get = id => users.find(u => u.id === id) || null;
    users.filter = fn => Array.prototype.filter.call(users, fn);

    globalThis.game = {
        user: gmUser,
        users,
        i18n: {
            localize: key => key,
            format: (key, data) => `${key}:${JSON.stringify(data || {})}`
        },
        settings: {
            get: () => true
        }
    };

    globalThis.CONFIG = {
        XJZL: { traitTypes: { positive: "正向特性" } }
    };

    globalThis.foundry = {
        utils: {
            deepClone: val => structuredClone(val),
            randomID: () => `id_${Math.random().toString(36).slice(2, 10)}`
        },
        applications: {
            handlebars: {
                renderTemplate: async (tpl, data) => {
                    renderedTemplates.push({ tpl, data: structuredClone(data) });
                    return JSON.stringify(data);
                }
            }
        }
    };

    globalThis.ChatMessage = {
        getSpeaker: ({ alias }) => ({ alias }),
        create: async payload => {
            chatMessages.push(structuredClone(payload));
            return payload;
        }
    };

    globalThis.ui = {
        notifications: {
            info: msg => notices.info.push(msg),
            warn: msg => notices.warn.push(msg),
            error: msg => notices.error.push(msg)
        }
    };

    const socket = {
        executeAsUser: async (name, userId, payload) => {
            pushedEvents.push({ name, userId, payload: structuredClone(payload) });
        },
        executeForAllGMs: async (name, payload) => {
            gmProgressEvents.push({ name, payload: structuredClone(payload) });
        }
    };

    CompendiumDrawManager._resetState();
    CompendiumDrawManager.registerSocket(socket);

    return { gmUser, playerA, playerB, playerOffline, pushedEvents, gmProgressEvents, chatMessages, renderedTemplates, notices };
}

const SAMPLE_WUXUE_POOL = [
    { uuid: "Compendium.wuxue.1", name: "独孤九剑", img: "1.png", type: "wuxue", system: { tier: 3 } },
    { uuid: "Compendium.wuxue.2", name: "降龙十八掌", img: "2.png", type: "wuxue", system: { tier: 3 } },
    { uuid: "Compendium.wuxue.3", name: "基础剑法", img: "3.png", type: "wuxue", system: { tier: 1 } },
    { uuid: "Compendium.wuxue.4", name: "基础刀法", img: "4.png", type: "wuxue", system: { tier: 1 } }
];

test("纯函数：数量、择取与默认主题归一化", () => {
    assert.equal(normalizeDrawAmount(Infinity), 1);
    assert.equal(normalizeDrawAmount(NaN), 1);
    assert.equal(normalizeDrawAmount(0), 1);
    assert.equal(normalizeDrawAmount(999), MAX_DRAW_AMOUNT);
    assert.equal(normalizeDrawAmount(3.9), 3);

    assert.equal(normalizePickCount(0, 3), 0);
    assert.equal(normalizePickCount(-1, 3), 0);
    assert.equal(normalizePickCount(3, 3), 0);
    assert.equal(normalizePickCount(5, 3), 0);
    assert.equal(normalizePickCount(1, 3), 1);
    assert.equal(normalizePickCount(2.8, 4), 2);

    assert.equal(getDefaultThemeForTab("wuxue"), "chest");
    assert.equal(getDefaultThemeForTab("neigong"), "chest");
    assert.equal(getDefaultThemeForTab("weapon"), "chest");
    assert.equal(getDefaultThemeForTab("consumable"), "chest");
});

test("rollWeightedItems：显式零权重排除、全零检测与去重耗尽回退", () => {
    // rng 恒为 0 时仍不得误选权重为 0 的排首条目
    const excluded = rollWeightedItems(SAMPLE_WUXUE_POOL, {
        amount: 2,
        weighted: true,
        customWeights: { 1: 10, 2: 0, 3: 0 },
        rng: () => 0
    });
    assert.equal(excluded.zeroWeight, false);
    assert.equal(excluded.items.length, 2);
    assert.ok(excluded.items.every(i => i.system.tier === 1));

    const allZero = rollWeightedItems(SAMPLE_WUXUE_POOL, {
        amount: 1,
        weighted: true,
        customWeights: { 1: 0, 2: 0, 3: 0 }
    });
    assert.equal(allZero.zeroWeight, true);
    assert.equal(allZero.items.length, 0);

    // 去重模式：pool 只有 2 个正权重条目，抽 3 个应先抽完不重复项再回退补齐
    const used = new Set();
    const dedup = rollWeightedItems(SAMPLE_WUXUE_POOL, {
        amount: 3,
        weighted: true,
        customWeights: { 1: 10, 2: 0, 3: 0 },
        excludeUuids: used,
        uniqueWithinDraw: true
    });
    assert.equal(dedup.items.length, 3);
    assert.equal(dedup.exhaustedFallback, true);
    assert.equal(used.size, 2);
});

test("GM 派发 → 权限隔离 → 幂等启封 → 抽 N 选 K 校验与战利品卡归属", async () => {
    const env = createMockEnv();

    // 非 GM 不可派发
    const denied = await CompendiumDrawManager.handleDispatchAsGM({
        tab: "wuxue",
        pool: SAMPLE_WUXUE_POOL,
        amount: 3,
        pickCount: 1,
        recipientIds: ["p1"]
    }, "p1");
    assert.equal(denied.ok, false);

    // GM 派发给 p1、p2 及离线 p3（离线自动跳过）
    const dispatchRes = await CompendiumDrawManager.handleDispatchAsGM({
        tab: "wuxue",
        pool: SAMPLE_WUXUE_POOL,
        amount: 3,
        pickCount: 1,
        uniqueAcrossUsers: true,
        title: "剑冢遗珍",
        alias: "藏经阁",
        recipientIds: ["p1", "p2", "p3"]
    }, "gm1");
    assert.equal(dispatchRes.ok, true);
    assert.equal(dispatchRes.summary.total, 2);
    assert.equal(dispatchRes.summary.theme, "chest");
    // 推送给玩家的邀请绝不能泄露候选池
    const invites = env.pushedEvents.filter(e => e.name === "compendiumDrawInvite");
    assert.equal(invites.length, 2);
    assert.equal("pool" in invites[0].payload, false);

    const sessionId = dispatchRes.sessionId;

    // 未受邀者无法启封
    const uninvitedOpen = await CompendiumDrawManager.handleOpenAsGM({ sessionId }, "gm1");
    assert.equal(uninvitedOpen.ok, false);

    // 玩家 A 首次启封 + 刷新重开幂等返回完全相同的结果
    const openA1 = await CompendiumDrawManager.handleOpenAsGM({ sessionId }, "p1");
    assert.equal(openA1.ok, true);
    assert.equal(openA1.alreadyRolled, false);
    assert.equal(openA1.items.length, 3);
    assert.equal(openA1.pickCount, 1);

    const openA2 = await CompendiumDrawManager.handleOpenAsGM({ sessionId }, "p1");
    assert.equal(openA2.ok, true);
    assert.equal(openA2.alreadyRolled, true);
    assert.deepEqual(openA2.items.map(i => i.uuid), openA1.items.map(i => i.uuid));

    // N 选 K 校验：空选/多选/越界下标均拒绝
    assert.equal((await CompendiumDrawManager.handleClaimAsGM({ sessionId, selectedIndices: [] }, "p1")).ok, false);
    assert.equal((await CompendiumDrawManager.handleClaimAsGM({ sessionId, selectedIndices: [0, 1] }, "p1")).ok, false);
    assert.equal((await CompendiumDrawManager.handleClaimAsGM({ sessionId, selectedIndices: [9] }, "p1")).ok, false);

    // 合法提交只发 1 张卡，且归属为角色名「李逍遥」/ 玩家名「甲玩家」
    const claimA1 = await CompendiumDrawManager.handleClaimAsGM({ sessionId, selectedIndices: [1] }, "p1");
    assert.equal(claimA1.ok, true);
    assert.equal(claimA1.claimedCount, 1);
    assert.equal(env.chatMessages.length, 1);
    assert.equal(env.chatMessages[0].author, "p1");
    const cardData = env.renderedTemplates[0].data;
    assert.equal(cardData.drawer.name, "李逍遥");
    assert.equal(cardData.drawer.subName, "甲玩家");
    assert.equal(cardData.isPickMode, true);
    assert.equal(cardData.totalRolled, 3);
    assert.equal(cardData.items[0].uuid, openA1.items[1].uuid);

    // 重复确认幂等，不重复发卡
    const claimA2 = await CompendiumDrawManager.handleClaimAsGM({ sessionId, selectedIndices: [0] }, "p1");
    assert.equal(claimA2.ok, true);
    assert.equal(claimA2.alreadyCompleted, true);
    assert.equal(env.chatMessages.length, 1);

    // 撤回未领：不影响已完成者 p1，阻止 p2 继续启封
    const recallRes = await CompendiumDrawManager.handleRecallAsGM({ sessionId }, "gm1");
    assert.equal(recallRes.ok, true);
    assert.equal(recallRes.revokedCount, 1);
    assert.equal(recallRes.summary.completedCount, 1);
    assert.equal(recallRes.summary.recalledCount, 1);

    const openB = await CompendiumDrawManager.handleOpenAsGM({ sessionId }, "p2");
    assert.equal(openB.ok, false);
});

test("并发开启 uniqueAcrossUsers 不撞车 + 刷新重连同步", async () => {
    createMockEnv();
    const pool = [
        { uuid: "Compendium.weapon.a", name: "玄铁剑", img: "a.png", type: "weapon", system: { quality: 2 } },
        { uuid: "Compendium.weapon.b", name: "屠龙刀", img: "b.png", type: "weapon", system: { quality: 2 } }
    ];
    const dispatchRes = await CompendiumDrawManager.handleDispatchAsGM({
        tab: "weapon",
        pool,
        amount: 1,
        uniqueAcrossUsers: true,
        title: "兵器匣",
        recipientIds: ["p1", "p2"]
    }, "gm1");
    const sessionId = dispatchRes.sessionId;

    // 同步：p1 与 GM 刷新后都能找回未启封记录
    const syncPlayer = await CompendiumDrawManager.handleSyncAsGM("p1");
    assert.equal(syncPlayer.invites.length, 1);
    assert.equal(syncPlayer.summaries.length, 0);

    const syncGm = await CompendiumDrawManager.handleSyncAsGM("gm1");
    assert.equal(syncGm.invites.length, 0);
    assert.equal(syncGm.summaries.length, 1);

    // 并发启封经串行队列执行，两人抽到的武器必不重复
    const [r1, r2] = await Promise.all([
        CompendiumDrawManager.handleOpenAsGM({ sessionId }, "p1"),
        CompendiumDrawManager.handleOpenAsGM({ sessionId }, "p2")
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.notEqual(r1.items[0].uuid, r2.items[0].uuid);

    // buildLootCardRenderData 正常生成主题与印章
    const chestCard = buildLootCardRenderData(r1.items, { theme: "chest", title: "兵器匣" });
    assert.equal(chestCard.sealChar, "匣");
    assert.equal(chestCard.highestRarity, "quality-2");
});

test("多分类合池：getCompatiblePoolTabs、比例配比与去重耗尽", async () => {
    assert.deepEqual(getCompatiblePoolTabs("wuxue"), ["wuxue", "neigong"]);
    assert.deepEqual(getCompatiblePoolTabs("neigong"), ["wuxue", "neigong"]);
    assert.deepEqual(getCompatiblePoolTabs("weapon"), ["weapon", "armor", "consumable", "qizhen", "misc"]);
    assert.deepEqual(getCompatiblePoolTabs("creature"), ["creature"]);

    const wuxuePool = [
        { uuid: "w1", name: "剑法一", type: "wuxue", system: { tier: 1 } },
        { uuid: "w2", name: "剑法二", type: "wuxue", system: { tier: 1 } },
        { uuid: "w3", name: "剑法三", type: "wuxue", system: { tier: 1 } }
    ];
    const neigongPool = [
        { uuid: "n1", name: "心法一", type: "neigong", system: { tier: 2 } }
    ];

    // mixMode = "ratio" 且 poolWeight = 0:1 时必然全部抽自内功
    const onlyNeigong = rollFromSources([
        { tab: "wuxue", pool: wuxuePool, poolWeight: 0 },
        { tab: "neigong", pool: neigongPool, poolWeight: 1 }
    ], {
        amount: 2,
        mixMode: "ratio",
        customWeights: { 1: 10, 2: 10, 3: 10 }
    });
    assert.equal(onlyNeigong.items.length, 2);
    assert.ok(onlyNeigong.items.every(i => i.type === "neigong"));

    // 去重模式下内功只有 1 本，抽 2 件 1:1 应优先不重复抽到 1 本内功 + 1 本武学
    const seq = [0.9, 0.1, 0.9, 0.1];
    let si = 0;
    const mixed = rollFromSources([
        { tab: "wuxue", pool: wuxuePool, poolWeight: 1 },
        { tab: "neigong", pool: neigongPool, poolWeight: 1 }
    ], {
        amount: 2,
        mixMode: "ratio",
        uniqueWithinDraw: true,
        customWeights: { 1: 10, 2: 10, 3: 10 },
        rng: () => seq[si++ % seq.length]
    });
    assert.equal(mixed.items.length, 2);
    assert.equal(mixed.exhaustedFallback, false);
    assert.equal(new Set(mixed.items.map(i => i.uuid)).size, 2);
    assert.ok(mixed.items.some(i => i.type === "neigong"));
    assert.ok(mixed.items.some(i => i.type === "wuxue"));

    // GM 多来源合池派发全链验证
    createMockEnv();
    const res = await CompendiumDrawManager.handleDispatchAsGM({
        sources: [
            { tab: "wuxue", pool: wuxuePool, poolWeight: 1 },
            { tab: "neigong", pool: neigongPool, poolWeight: 1 }
        ],
        mixMode: "ratio",
        amount: 2,
        pickCount: 1,
        title: "功法合池",
        recipientIds: ["p1"]
    }, "gm1");
    assert.equal(res.ok, true);
    assert.equal(res.summary.theme, "chest");
    const open = await CompendiumDrawManager.handleOpenAsGM({ sessionId: res.sessionId }, "p1");
    assert.equal(open.ok, true);
    assert.equal(open.items.length, 2);
});

test("副 GM 路由走 executeAsUser(activeGM.id) 且 GM 交接清理残留邀请", async () => {
    const env = createMockEnv();
    const calls = [];
    const activeGmUser = { id: "gm_active", name: "主GM", isGM: true, isSelf: false, active: true };
    const subGmUser = { id: "gm_sub", name: "副GM", isGM: true, isSelf: true, active: true };
    globalThis.game.user = subGmUser;
    globalThis.game.users.activeGM = activeGmUser;
    CompendiumDrawManager.registerSocket({
        executeAsGM: async () => {
            throw new Error("副 GM 不应调用 executeAsGM");
        },
        executeAsUser: async (name, userId, payload) => {
            calls.push({ name, userId, payload });
            if (name === "compendiumDrawSync") return { ok: true, invites: [], summaries: [] };
            return { ok: true, sessionId: "s_remote", summary: { title: "测试", total: 1 } };
        }
    });

    const mockBrowser = {
        _normalizeFilters: () => ({}),
        _filterItems: items => items,
        cachedData: { weapon: [{ uuid: "w1", name: "长剑", img: "w1.png", type: "weapon", system: { quality: 1 } }] }
    };
    const dispatchRes = await CompendiumDrawManager.dispatchFromBrowser(mockBrowser, {
        amount: 1,
        title: "副GM派发",
        recipientIds: ["p1"],
        snapshot: { tab: "weapon", filters: {}, query: "" }
    });
    assert.equal(dispatchRes.ok, true);
    assert.equal(calls[0].name, "compendiumDrawDispatch");
    assert.equal(calls[0].userId, "gm_active");

    // 模拟 GM 交接后新活动 GM 返回空会话，客户端残留邀请与进度摘要必须被清空
    CompendiumDrawManager.pendingInvites.set("stale_1", { sessionId: "stale_1", title: "旧宝匣" });
    CompendiumDrawManager.gmSessionSummaries.set("stale_1", { sessionId: "stale_1", title: "旧宝匣" });
    await CompendiumDrawManager.syncWithActiveGM();
    assert.equal(CompendiumDrawManager.pendingInvites.size, 0);
    assert.equal(CompendiumDrawManager.gmSessionSummaries.size, 0);
    assert.equal(calls[1].name, "compendiumDrawSync");
    assert.equal(calls[1].userId, "gm_active");

    // 无活动 GM 时同样清空残留
    CompendiumDrawManager.pendingInvites.set("stale_2", { sessionId: "stale_2", title: "离线宝匣" });
    globalThis.game.users.activeGM = null;
    await CompendiumDrawManager.onActiveGMCheck();
    assert.equal(CompendiumDrawManager.pendingInvites.size, 0);
});

test("GM 交接边界：同步失败清空旧宝匣、迟到响应丢弃、失权 GM 清空权威会话", async () => {
    createMockEnv();
    let resolveLateSync;
    const gmA = { id: "gmA", name: "A", isGM: true, isSelf: false, active: true };
    const gmB = { id: "gmB", name: "B", isGM: true, isSelf: false, active: true };
    globalThis.game.user = { id: "p1", name: "玩家", isGM: false, active: true };
    globalThis.game.users.activeGM = gmA;

    CompendiumDrawManager.registerSocket({
        executeAsUser: (name, userId) => {
            if (name === "compendiumDrawSync" && userId === "gmA") {
                return new Promise(resolve => { resolveLateSync = resolve; });
            }
            return Promise.reject(new Error("模拟新 GM 同步失败"));
        }
    });

    CompendiumDrawManager.pendingInvites.set("old_s", { sessionId: "old_s", title: "旧宝匣" });
    const firstSync = CompendiumDrawManager.syncWithActiveGM();

    // 切到 gmB，同步失败但必须立刻清掉旧宝匣，且重置 _lastActiveGmId 允许后续重试
    globalThis.game.users.activeGM = gmB;
    await CompendiumDrawManager.onActiveGMCheck();
    assert.equal(CompendiumDrawManager.pendingInvites.size, 0);
    assert.equal(CompendiumDrawManager._lastActiveGmId, null);

    // 此时 gmA 的迟到响应到达，必须被序号拦截，不得恢复旧宝匣
    resolveLateSync({ ok: true, invites: [{ sessionId: "old_s", title: "旧宝匣" }], summaries: [] });
    await firstSync;
    assert.equal(CompendiumDrawManager.pendingInvites.size, 0);

    // A→B→A：本机失去活动 GM 身份时清空 sessions，切回后旧派发不会复活
    CompendiumDrawManager.sessions.set("local_s", { id: "local_s", recipients: new Map() });
    globalThis.game.user = { id: "gmA", name: "A", isGM: true, active: true };
    globalThis.game.users.activeGM = gmB;
    await CompendiumDrawManager.onActiveGMCheck();
    assert.equal(CompendiumDrawManager.sessions.size, 0);

    // 启封等待期间本地邀请被交接/撤回清除，旧 GM 返回成功也不得启动演出或提交领取
    let resolveOpen;
    let played = false;
    let claimed = false;
    globalThis.game.user = { id: "p1", name: "玩家", isGM: false, active: true };
    globalThis.game.users.activeGM = gmA;
    globalThis.game.xjzl = {
        compendiumBrowser: {
            _playDrawAnimation: async () => {
                played = true;
                return { confirmed: true, selectedIndices: [0] };
            }
        }
    };
    CompendiumDrawManager.registerSocket({
        executeAsUser: (name) => {
            if (name === "compendiumDrawOpen") return new Promise(resolve => { resolveOpen = resolve; });
            if (name === "compendiumDrawClaim") { claimed = true; return Promise.resolve({ ok: true }); }
            return Promise.resolve({ ok: false });
        }
    });
    const staleInvite = { sessionId: "opening_s", title: "旧宝匣", theme: "chest", amount: 2, pickCount: 1, isPickMode: true, status: "rolled" };
    CompendiumDrawManager.pendingInvites.set("opening_s", staleInvite);
    const openTask = CompendiumDrawManager._onOpenInvite("opening_s");
    CompendiumDrawManager.pendingInvites.delete("opening_s");
    resolveOpen({ ok: true, sessionId: "opening_s", title: "旧宝匣", items: [{ uuid: "x" }, { uuid: "y" }], pickCount: 1, alreadyRolled: true });
    await openTask;
    assert.equal(played, false);
    assert.equal(claimed, false);

    // 择取界面打开期间本地邀请被清除，确认后也不得向新 GM 提交领取
    let resolveAnim;
    played = false;
    claimed = false;
    globalThis.game.xjzl.compendiumBrowser._playDrawAnimation = () => new Promise(resolve => { resolveAnim = resolve; });
    CompendiumDrawManager.registerSocket({
        executeAsUser: (name) => {
            if (name === "compendiumDrawOpen") return Promise.resolve({ ok: true, sessionId: "pick_s", title: "旧宝匣", items: [{ uuid: "x" }, { uuid: "y" }], pickCount: 1, alreadyRolled: true });
            if (name === "compendiumDrawClaim") { claimed = true; return Promise.resolve({ ok: true }); }
            return Promise.resolve({ ok: false });
        }
    });
    const pickInvite = { sessionId: "pick_s", title: "旧宝匣", theme: "chest", amount: 2, pickCount: 1, isPickMode: true, status: "rolled" };
    CompendiumDrawManager.pendingInvites.set("pick_s", pickInvite);
    const pickTask = CompendiumDrawManager._onOpenInvite("pick_s");
    await Promise.resolve();
    await Promise.resolve();
    CompendiumDrawManager.pendingInvites.delete("pick_s");
    resolveAnim?.({ confirmed: true, selectedIndices: [0] });
    await pickTask;
    assert.equal(claimed, false);
});

test("rollWeightedItems 无权重直取与加权快路径", () => {
    const unweighted = rollWeightedItems(SAMPLE_WUXUE_POOL, {
        amount: 2,
        weighted: false,
        rng: () => 0.75
    });
    assert.equal(unweighted.zeroWeight, false);
    assert.equal(unweighted.items.length, 2);
    assert.equal(unweighted.items[0].uuid, SAMPLE_WUXUE_POOL[3].uuid);

    const weighted = rollWeightedItems(SAMPLE_WUXUE_POOL, {
        amount: 3,
        weighted: true,
        customWeights: { 1: 10, 2: 0, 3: 0 },
        rng: () => 0.5
    });
    assert.equal(weighted.items.length, 3);
    assert.ok(weighted.items.every(i => i.system.tier === 1));
});
