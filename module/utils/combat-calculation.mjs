/** 野兽被穿透防护后的理论体力损失，实际扣除仍取决于剩余体力。 */
export function creatureStaminaLoss(amount, protection, mode, scalingBase) {
  if (!(amount > protection)) return 0;
  if (mode === "strict") return 1;
  return Math.max(1, Math.floor(amount / Math.max(protection, scalingBase)));
}

/** 在 preDefense 完成后计算暴击与减伤。保底伤害取决于原始面板值。 */
export function mitigateDamage({ amount, scriptedBase, type, isSkill, config, combat, ignoreMinDamage }) {
  // PRE_DEFENSE 改写的基准值优先；脚本未提供有效数值时沿用原始 amount
  let calculatedDamage = amount;
  if (typeof scriptedBase === "number" && Number.isFinite(scriptedBase)) {
    calculatedDamage = scriptedBase;
  }

  if (config.isCrit && config.applyCritDamage) {
    calculatedDamage = Math.floor(calculatedDamage * 2);
  }

  // 只有内外功使用对应防御与格挡。
  let defenseVal = 0;
  if (!config.ignoreDefense) {
    if (type === "waigong") defenseVal = combat.defWaigongTotal || 0;
    else if (type === "neigong") defenseVal = combat.defNeigongTotal || 0;
  }

  // B. 格挡 (Block)
  let blockVal = 0;
  if (type === "waigong" || type === "neigong") { //只有内外功才有格挡
    if (!config.ignoreBlock) {
      let total = combat.blockTotal || 0;
      // 无视架招处理：仅扣除架招加值，保留基础格挡
      if (config.ignoreStance) {
        const stancePart = combat.stanceBlockValue || 0;
        total = Math.max(0, total - stancePart);
      }
      blockVal = total;
    }
  }

  // C. 抗性 (Resistance)
  const resMap = combat.resistances;
  const globalRes = resMap.global.total || 0;
  let skillRes = 0;
  if (type === "waigong" || type === "neigong") {
    skillRes = isSkill ? (resMap.skill?.total || 0) : 0;
  }
  let specificRes = 0;

  switch (type) {
    case "bleed": specificRes = resMap.bleed.total; break;
    case "poison": specificRes = resMap.poison.total; break;
    case "fire": specificRes = resMap.fire.total; break;
    case "mental": specificRes = resMap.mental.total; break;
    case "liushi": specificRes = resMap.liushi.total; break;
    case "neigong": specificRes = resMap.neigong.total; break;
    case "waigong": specificRes = resMap.waigong.total; break;
    default: specificRes = 0; break;
  }
  const totalRes = globalRes + specificRes + skillRes;
  // D. 执行减法
  const reducedDamage = calculatedDamage - defenseVal - blockVal - totalRes;
  let minDamage = 0;
  if (amount > 0) {
    minDamage = (ignoreMinDamage || !["waigong", "neigong"].includes(type)) ? 0 : 1;
  }
  return Math.max(minDamage, reducedDamage);
}

/** 根据 preTake 后的资源快照分配常规伤害和额外流失。结果为提交计划，实际扣除以文档为准。 */
export function planDamageLoss({ resources, finalDamage, liushiDamage, type, hasDyingMpAbsorbOneToOne, targetWasDying }) {
  const updates = {};
  let currentHuti = resources.huti ?? 0;
  let currentHP = resources.hp.value;
  let currentMP = resources.mp.value;

  let stdHutiLost = 0, stdHpLost = 0, stdMpLost = 0;
  let liuHutiLost = 0, liuHpLost = 0, liuMpLost = 0;
  let isDying = false;
  let isDead = false;

  // 内部辅助：扣除逻辑
  const applyDeduction = (dmg, ratio) => {
    const res = { h: 0, p: 0, m: 0 };
    if (dmg <= 0) return res;

    let remaining = dmg;

    // A. 扣护体
    if (currentHuti > 0 && remaining > 0) {
      const hTake = Math.min(currentHuti, remaining);
      currentHuti -= hTake;
      res.h += hTake;
      remaining -= hTake;
    }

    // B. 扣气血
    if (remaining > 0) {
      if (currentHP > remaining) {
        currentHP -= remaining;
        res.p += remaining;
        remaining = 0;
      } else {
        const hpTake = currentHP;
        currentHP = 0;
        res.p += hpTake;
        remaining -= hpTake;
        if (hpTake > 0) isDying = true; // 只有确实扣了血导致归零，才算“刚刚濒死”
      }
    }

    // C. 扣内力
    if (remaining > 0) {
      const mpDamage = Math.ceil(remaining / ratio);
      const mpTake = Math.min(currentMP, mpDamage);

      currentMP -= mpTake;
      res.m += mpTake;

      if (mpDamage > mpTake) isDead = true;
    }
    return res;
  }

  // 第一轮：常规伤害 (内/外功 5:1抵扣，其他 1:1)；攻击者具备能力且目标原已濒死时按 1:1
  const standardRatio = (hasDyingMpAbsorbOneToOne && targetWasDying) ? 1 : ((type === "waigong" || type === "neigong") ? 5 : 1);
  const stdRes = applyDeduction(finalDamage, standardRatio);
  stdHutiLost = stdRes.h; stdHpLost = stdRes.p; stdMpLost = stdRes.m;

  // 第二轮：流失伤害 (1:1)
  const liuRes = applyDeduction(liushiDamage, 1);
  liuHutiLost = liuRes.h; liuHpLost = liuRes.p; liuMpLost = liuRes.m;

  // 两轮扣除合并为一次资源更新。
  const totalHutiLost = stdHutiLost + liuHutiLost;
  const totalHpLost = stdHpLost + liuHpLost;
  const totalMpLost = stdMpLost + liuMpLost;

  if (totalHutiLost > 0) updates["system.resources.huti"] = currentHuti;
  if (totalHpLost > 0) updates["system.resources.hp.value"] = currentHP;
  if (totalMpLost > 0) updates["system.resources.mp.value"] = currentMP;

  return {
    updates, stdHutiLost, stdHpLost, stdMpLost, liuHutiLost, liuHpLost, liuMpLost,
    totalHutiLost, totalHpLost, totalMpLost, isDying, isDead
  };
}

/** 有目标时根据逐目标优劣势选择共用骰池，无目标时使用自身等级。 */
export function attackDiceFormula(targets, targetContexts, selfLevel) {
  if (targets.length === 0) return selfLevel !== 0 ? "2d20" : "1d20";
  for (const context of targetContexts.values()) {
    if (context.attackState !== 0) return "2d20";
  }
  return "1d20";
}
