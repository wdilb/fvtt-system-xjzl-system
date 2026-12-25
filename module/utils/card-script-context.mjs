import { injectCastActionArgs, injectCastIdArg, injectWeaponArg } from "./utils.mjs";

/** 从原卡恢复只读出招快照。旧消息缺少 castId 时，逐目标和整次结算共用消息 ID。 */
export function attachCardSnapshot(context, flags, message, castAction, contestGroup = null) {
    injectWeaponArg(context, flags.weapon ?? null);
    if (contestGroup) Object.defineProperty(context, "_contestGroup", { value: contestGroup });
    injectCastActionArgs(context, castAction);
    injectCastIdArg(context, flags.castId || (message?.id ? `msg_${message.id}` : null));
    return context;
}

/** 自动攻击提供消耗，手动裁定提供 isManual；两者的可枚举字段是既有脚本契约。 */
export function attackSummary({ summary, hitCount, baseDamage, attacker, item, move, flags, element, hasCrit, manual = false }) {
    return {
        targets: summary, hitCount, baseDamage, attacker, item, move,
        actionType: "attack", damageType: flags.damageType, type: flags.damageType,
        element, hasCrit,
        ...(manual ? { isManual: true } : { costConsumed: flags.costConsumed }),
        scriptFlags: flags.scriptFlags || {}
    };
}
