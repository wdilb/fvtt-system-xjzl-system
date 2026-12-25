/** 仅在切入或离开反应动作时调整暴击，其他切换保留玩家勾选。 */
export function bindReactionCritical(root) {
    const action = root.querySelector('[name="castAction"]');
    if (!action) return;
    let previous = action.value;
    action.addEventListener("change", () => {
        const next = action.value;
        const critical = root.querySelector('[name="canCrit"]');
        if (critical && (next === "reaction") !== (previous === "reaction")) {
            critical.checked = next !== "reaction";
        }
        previous = next;
    });
}
