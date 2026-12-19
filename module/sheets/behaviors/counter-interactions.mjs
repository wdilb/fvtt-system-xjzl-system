/**
 * 角色卡与野兽卡共享的计数器入口辅助模块。
 *
 * 职责：
 * - 仅统计需要在「关注」页提示的记录数（`pinned` 置顶，或 `nonzero` 且当前有值），
 *   避免永久性服药记录等「仅面板」项目在角色卡入口产生红点干扰。
 * - 提供统一的 `openCounterManagerForActor(actor)` 入口。
 */
import { shouldShowInQuickbar } from "../../utils/counter-ui-utils.mjs";
import { XJZLCounterManagerApp } from "../../applications/counter-manager-app.mjs";

/**
 * 为角色卡 / 野兽卡准备计数器入口按钮角标数据。
 * @param {object} sheet Sheet 实例
 * @param {object} context 模板上下文
 */
export function prepareCounterBadge(sheet, context) {
  const api = game.xjzl?.api?.counters;
  if (!api || !sheet?.actor) {
    context.counterFocusCount = 0;
    return;
  }
  const records = api.forActor(sheet.actor).list();
  context.counterFocusCount = records.filter(shouldShowInQuickbar).length;
}

/**
 * 打开绑定到指定 Actor 的计数器管理窗口（无关注项也可打开）。
 * @param {Actor} actor 目标角色或野兽（支持合成 Token Actor）
 * @returns {XJZLCounterManagerApp|null}
 */
export function openCounterManagerForActor(actor) {
  return XJZLCounterManagerApp.openForActor(actor);
}
