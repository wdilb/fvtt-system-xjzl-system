import { normalizeSeedEffectDuration } from "./seed-effect-duration.mjs";

const PACK_NAME = "xjzl-system.traits";

export async function seedTraits() {
    ui.notifications.info("XJZL | 正在读取特效数据...");

    const filePath = "systems/xjzl-system/data/traits/traits.json";
    let traitsData = [];

    try {
        const response = await fetch(filePath);
        if (!response.ok) {
            return ui.notifications.error(`XJZL Seeder | 无法加载特效数据文件: ${filePath}`);
        }

        const data = await response.json();
        // 兼容单对象和数组
        traitsData = Array.isArray(data) ? data : [data];

    } catch (err) {
        console.error("XJZL Seeder | 读取特效 JSON 出错:", err);
        return ui.notifications.error("读取 traits.json 失败，请检查控制台。");
    }

    if (traitsData.length === 0) {
        return ui.notifications.warn("XJZL | traits.json 数据为空。");
    }

    const pack = game.packs.get(PACK_NAME);
    if (!pack) return ui.notifications.error(`错误：未找到合集包 ${PACK_NAME}`);

    await pack.configure({ locked: false });

    let createdCount = 0;

    try {
        // 清空旧数据
        const index = await pack.getIndex();
        if (index.size > 0) {
            await Item.deleteDocuments(index.map(d => d._id), { pack: PACK_NAME });
        }

        // 构建 Item 数组
        const items = traitsData.map(t => {
            return {
                name: t.name || "未命名特效",
                type: "trait",
                img: t.img || "icons/magic/light/explosion-star-glow-green.webp",
                system: {
                    // 如果没有则兜底为 "general"
                    type: t.system?.type || "general",

                    description: t.system?.description || t.description || "",
                    automationNote: t.system?.automationNote || t.automationNote || "",

                    // 脚本同理
                    scripts: Array.isArray(t.system?.scripts) ? t.system.scripts.map(s => ({
                        label: s.label || "特效",
                        trigger: s.trigger || "passive",
                        script: s.script || "",
                        active: s.active ?? true
                    })) : []
                },
                effects: Array.isArray(t.effects) ? t.effects.map(e => ({
                    ...e,
                    duration: normalizeSeedEffectDuration(e.duration)
                })) : []
            };
        });

        console.log(`XJZL Seeder | 正在写入 ${items.length} 个特效...`);
        await Item.createDocuments(items, { pack: PACK_NAME, keepId: false });

        createdCount = items.length;
    } finally {
        // 写入完成后回锁：系统合集包在 Foundry 中默认锁定，保持只读可避免 GM 浏览时误改源数据
        await pack.configure({ locked: true });
    }

    ui.notifications.info(`XJZL | 成功生成 ${createdCount} 个特效！`);
}