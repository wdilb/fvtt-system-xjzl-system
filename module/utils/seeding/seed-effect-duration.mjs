/* module/utils/seeding/seed-effect-duration.mjs */

/**
 * 规范化合集包播种用的 AE duration 字段。
 * 缺省或空对象显式补齐为无限时长（value: null, units: "seconds", expiry: null），
 * 避免 Foundry V14 批量创建含多条嵌入式 AE 的文档时，未显式声明的 expiry 被同物品末尾定时 AE 串扰为 "turnStart"。
 * 源数据已显式配置的 duration（含纯事件到期配置）原样保留。
 * @param {object|null|undefined} duration 源 JSON 中的 duration 字段
 * @returns {object} 可安全写入嵌入式 AE 的 duration 对象
 */
export function normalizeSeedEffectDuration(duration) {
    if (!duration || typeof duration !== "object" || Object.keys(duration).length === 0) {
        return { value: null, units: "seconds", expiry: null };
    }
    const normalized = { ...duration };
    if (normalized.value === undefined) normalized.value = null;
    if (normalized.expiry === undefined && (normalized.value === null || normalized.units === "seconds")) {
        normalized.expiry = null;
    }
    return normalized;
}
