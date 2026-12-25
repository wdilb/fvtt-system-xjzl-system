import { parseBackgroundAssets, resolveBackgroundItems, grantAndTrack, revokeBackgroundGrants, grantSectAssets, revokeAllSectGrants } from "../utils/background-assets.mjs";

/** 在 ready 时注册背景、门派赠品与物资节点外观同步。 */
export function registerAssetHooks() {
  Hooks.on("createItem", async (item, options, userId) => {
    if (userId !== game.user.id) return;
    if (item.type !== "background") return;
    const actor = item.parent;
    if (!actor || actor.type === "container") return;
    if (item.getFlag("xjzl-system", "_wizardCreated")) return;

    const assetsText = item.system.assets;
    if (!assetsText) return;

    const parsed = parseBackgroundAssets(assetsText);
    if (parsed.items.length === 0 && parsed.silver === 0) return;

    const resolved = await resolveBackgroundItems(parsed.items);
    for (const r of resolved) {
      if (!r.found) console.warn(`XJZL | 背景 "${item.name}" 赠品 "${r.name}" 在合集包中未找到`);
    }

    await grantAndTrack(actor, resolved.filter(r => r.found), parsed.silver, item.id);
  });

  Hooks.on("deleteItem", async (item, options, userId) => {
    if (userId !== game.user.id) return;
    if (item.type !== "background") return;
    const actor = item.parent;
    if (!actor || actor.type === "container") return;

    const assetsText = item.system?.assets || "";
    const silver = parseBackgroundAssets(assetsText).silver;
    const grantToken = item.getFlag("xjzl-system", "grantToken");
    await revokeBackgroundGrants(actor, item.id, silver, grantToken);
  });

  // 物资节点同步外观，角色按门派变更收发赠品。
  Hooks.on("updateActor", async (actor, changes, options, userId) => {
    if (userId !== game.user.id) return;
    if (actor.type === "container") {
      if (options?.xjzlContainerAppearanceSync) return;
      const hasChange = path => Object.hasOwn(changes, path)
        || foundry.utils.getProperty(changes, path) !== undefined;
      const statusChanged = hasChange("system.status");
      const appearanceChanged = hasChange("system.appearance")
        || hasChange("system.appearance.activeImg")
        || hasChange("system.appearance.depletedImg");
      const modeChanged = hasChange("system.mode");
      const actorImageChanged = hasChange("img");
      if (statusChanged || appearanceChanged || modeChanged || actorImageChanged) {
        try {
          await actor.syncContainerAppearance({
            includeLinkedTokens: statusChanged
              || appearanceChanged
              || (actorImageChanged && actor.system.mode !== "loot")
          });
        } catch (err) {
          console.error("XJZL | 同步物资节点状态外观失败:", { actorUuid: actor.uuid, err });
        }
      }
      return;
    }
    if (actor.type === "creature") return;

    const newSect = foundry.utils.getProperty(changes, "system.info.sect");
    if (newSect === undefined) return;  // 门派未变更
    // 向导流程中由向导手动处理，跳过自动发放
    if (actor.getFlag("xjzl-system", "_wizardActive")) return;

    // 先清理旧门派的赠品
    await revokeAllSectGrants(actor);
    // 发放新门派赠品（none 或空字符串跳过）
    if (newSect && newSect !== "none") {
      await grantSectAssets(actor, newSect);
    }
  });

  console.log("XJZL | 门派赠品自动化已就绪");
  console.log("XJZL | 背景赠品自动化已就绪");
}
