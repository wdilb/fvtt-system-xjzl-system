import { playAttackAnimation } from "../module/utils/attack-animation.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { attackDiceFormula, creatureStaminaLoss, mitigateDamage, planDamageLoss } from "../module/utils/combat-calculation.mjs";

test("无目标取自身，有目标按任意目标的独立优劣势选择共享骰池", () => {
  const roll = (self, ...states) => attackDiceFormula(states, states.map(attackState => ({ attackState })), self);
  assert.equal(roll(0), "1d20");
  assert.equal(roll(-1), "2d20");
  assert.equal(roll(1, 0, 0), "1d20");
  assert.equal(roll(0, 0, -1), "2d20");
});

test("暴击基准、无视架招、技能抗性与原始面板保底", () => {
  const combat = { defWaigongTotal: 2, blockTotal: 5, stanceBlockValue: 3,
    resistances: { global: { total: 1 }, skill: { total: 2 }, waigong: { total: 3 }, fire: { total: 2 } } };
  const config = { isCrit: true, applyCritDamage: true, ignoreStance: true };
  const calculate = options => mitigateDamage({ type: "waigong", amount: 1, isSkill: true, combat, config, ...options });
  assert.equal(calculate({ scriptedBase: 10.5 }), 11);
  assert.equal(calculate({ scriptedBase: NaN }), 1);
  assert.equal(calculate({ amount: 0 }), 0);
  assert.equal(calculate({ ignoreMinDamage: true }), 0);
  assert.equal(calculate({ type: "fire", amount: 4 }), 5);
});

test("护体、气血、内力依次承担伤害，流失独立按一比一抵扣，内力恰好耗尽不溢出", () => {
  const resources = { huti: 3, hp: { value: 2 }, mp: { value: 3 } };
  const calculate = options => planDamageLoss({ resources, type: "neigong", finalDamage: 11, liushiDamage: 1, ...options });
  const plan = calculate();
  assert.equal(plan.isDying, true);
  assert.equal(plan.isDead, false);
  assert.equal(plan.stdMpLost, 2);
  assert.equal(plan.liuMpLost, 1);
  assert.equal(plan.updates["system.resources.mp.value"], 0);
  assert.equal(resources.mp.value, 3);
  assert.equal(calculate({ liushiDamage: 2 }).isDead, true);
  assert.equal(calculate({ targetWasDying: true, hasDyingMpAbsorbOneToOne: true }).stdMpLost, 3);
  assert.equal(calculate({ hasDyingMpAbsorbOneToOne: true }).stdMpLost, 2);
});

test("野兽仅在穿透防护时损失体力，严格模式与倍率模式保持区别", () => {
  assert.equal(creatureStaminaLoss(10, 10, "strict", 5), 0);
  assert.equal(creatureStaminaLoss(30, 10, "strict", 5), 1);
  assert.equal(creatureStaminaLoss(30, 10, "scaled", 5), 3);
  assert.equal(creatureStaminaLoss(11, 10, "scaled", 20), 1);
});

test("动画适配保留普攻、气招与治疗的类型和目标，不等待动画结束", t => {
  const calls = [];
  const gameBefore = globalThis.game;
  const animationsBefore = globalThis.AutomatedAnimations;
  t.after(() => {
    globalThis.game = gameBefore;
    globalThis.AutomatedAnimations = animationsBefore;
  });
  globalThis.game = { modules: new Map() };
  globalThis.AutomatedAnimations = { playAnimation: (...args) => calls.push(args) };
  const move = { name: " 气 ", type: "qi" };
  const item = { img: "book" };
  const token = {};
  const targets = [{}];
  playAttackAnimation(null, move, targets);
  game.modules.set("autoanimations", { active: true });
  playAttackAnimation({ getActiveTokens: () => [] }, move, targets);
  playAttackAnimation({ getActiveTokens: () => [token] }, move, targets);
  const actor = { isToken: true, token: { object: token } };
  playAttackAnimation(actor, move, targets, item, "attack");
  playAttackAnimation(actor, { name: "治疗", img: "move" }, targets, item, "heal");
  assert.deepEqual(calls.map(([, m]) => [m.name, m.img, m.type, m.system.actionType, m.hasAttack]), [
    ["气", undefined, "weapon", "mwak", true],
    ["气", "book", "spell", "msak", true],
    ["治疗", "move", "spell", "msak", false]
  ]);
  for (const [source, , options] of calls) {
    assert.equal(source, token);
    assert.equal(options.targets, targets);
  }
});
