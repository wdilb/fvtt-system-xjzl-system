/**
 * 将已结算的攻击适配给 Automated Animations。仅传场景 Token，维持原有非阻塞调用。
 * 普攻固定按武器处理，武学中的气招或治疗按法术处理。
 */
export function playAttackAnimation(actor, move, targets, item = null, mode) {
  if (!game.modules.get("autoanimations")?.active) return;
  const tokens = actor.isToken ? [actor.token.object] : actor.getActiveTokens();
  const sourceToken = tokens.length > 0 ? tokens[0] : null;
  if (!sourceToken) return;

  const isSpell = item && (move.type === "qi" || mode === "heal");
  const pseudoItem = {
    name: move.name.trim(),
    type: isSpell ? "spell" : "weapon",
    img: item ? move.img || item.img : move.img,
    hasAttack: !item || mode === "attack",
    hasDamage: true,
    system: { actionType: isSpell ? "msak" : "mwak" }
  };
  AutomatedAnimations.playAnimation(sourceToken, pseudoItem, { targets });
}
