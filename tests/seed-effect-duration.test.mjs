/**
 * 合集包播种 AE duration 归一化回归测试：
 * 验证缺省或无时长模板会显式补齐 expiry: null，防止 Foundry V14 同物品末尾定时 AE 串扰；
 * 同时验证显式配置（含纯事件到期）原样保留、不被封禁。
 *
 * 运行：node --experimental-vm-modules --test tests/seed-effect-duration.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSeedEffectDuration } from "../module/utils/seeding/seed-effect-duration.mjs";

test("缺省、null 或空对象应补齐为显式无限时长（expiry: null）", () => {
    assert.deepEqual(normalizeSeedEffectDuration(undefined), {
        value: null,
        units: "seconds",
        expiry: null
    });
    assert.deepEqual(normalizeSeedEffectDuration(null), {
        value: null,
        units: "seconds",
        expiry: null
    });
    assert.deepEqual(normalizeSeedEffectDuration({}), {
        value: null,
        units: "seconds",
        expiry: null
    });
});

test("已显式配置的定时 duration 应原样保留且不修改原入参", () => {
    const input = { value: 3, units: "rounds", expiry: "turnStart" };
    const result = normalizeSeedEffectDuration(input);
    assert.deepEqual(result, { value: 3, units: "rounds", expiry: "turnStart" });
    assert.notEqual(result, input);
});

test("显式配置的纯事件到期 duration 应原样保留，不得封禁", () => {
    const input = { value: null, expiry: "turnStart" };
    assert.deepEqual(normalizeSeedEffectDuration(input), {
        value: null,
        expiry: "turnStart"
    });
});

test("秒制或显式 value:null 但缺省 expiry 时应补齐 expiry: null", () => {
    assert.deepEqual(normalizeSeedEffectDuration({ value: 60, units: "seconds" }), {
        value: 60,
        units: "seconds",
        expiry: null
    });
    assert.deepEqual(normalizeSeedEffectDuration({ value: null, units: "seconds" }), {
        value: null,
        units: "seconds",
        expiry: null
    });
});

test("仅配置回合数但未指定 expiry 时不强行覆写为 null", () => {
    assert.deepEqual(normalizeSeedEffectDuration({ value: 3, units: "rounds" }), {
        value: 3,
        units: "rounds"
    });
});
