/** ProseMirror 的脏标记兼容方法与属性两种形态。读取失败时沿用允许关闭的行为。 */
export function isRichTextDirty(editor) {
    try {
        return typeof editor?.isDirty === "function" ? editor.isDirty() : Boolean(editor?.isDirty);
    } catch (error) {
        console.warn("XJZL | 无法读取富文本编辑状态:", error);
        return false;
    }
}

/** 未提交的富文本不会总是触发表单提交，关闭前让用户选择是否返回编辑。 */
export function confirmDiscardRichText(sheet) {
    const editors = Array.from(sheet.element?.querySelectorAll("prose-mirror") || []);
    if (!editors.some(editor => sheet._isRichTextDirty(editor))) return true;
    return foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("XJZL.UI.RichTextUnsavedTitle"), icon: "fas fa-triangle-exclamation" },
        content: `<p>${game.i18n.localize("XJZL.UI.RichTextUnsavedContent")}</p>`,
        rejectClose: false
    });
}

/** 删除武学或内功的内嵌特效，取消或条目已消失时不写入。 */
export async function confirmDeleteEffect(effect) {
    if (!effect) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("XJZL.UI.Delete") },
        content: `<p>${game.i18n.localize("XJZL.Wuxue.DeleteEffectConfirm", { name: effect.name })}</p>`,
        rejectClose: false
    });
    if (confirmed) await effect.delete();
}
