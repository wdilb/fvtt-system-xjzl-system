/** 打开图片选择器，按触发元素的 data-edit 路径写回当前文档，默认编辑头像。 */
export function browseSheetImage(sheet, target) {
    const attr = target.dataset.edit || "img";
    const picker = new foundry.applications.apps.FilePicker({
        type: "image",
        current: foundry.utils.getProperty(sheet.document, attr),
        callback: path => sheet.document.update({ [attr]: path })
    });
    return picker.browse();
}
