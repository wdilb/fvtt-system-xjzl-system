/** 自动投入先用专属池。手动分配沿用原输入解析规则，余额检查由各物品处理。 */
export function allocateCultivation(amount, specificBalance) {
  const automatic = typeof amount === "number" || typeof amount === "string";
  if (automatic) {
    const totalTarget = parseInt(amount);
    const specific = Math.min(totalTarget, specificBalance);
    return { general: totalTarget - specific, specific, totalTarget, automatic };
  }
  const general = parseInt(amount.general) || 0;
  const specific = parseInt(amount.specific) || 0;
  return { general, specific, totalTarget: general + specific, automatic };
}

/** 超出上限时先削减通用池，保持原有分摊顺序。 */
export function clampCultivation(general, specific, needed) {
  const overflow = general + specific - needed;
  if (overflow <= 0) return { general, specific };
  if (general >= overflow) return { general: general - overflow, specific };
  return { general: 0, specific: specific - (overflow - general) };
}

/** 自动回退先退通用池，最多退还实际记录的两类来源。 */
export function refundAllocation(amount, breakdown) {
  if (typeof amount === "number" || typeof amount === "string") {
    const requested = parseInt(amount);
    const refundGeneral = Math.min(requested, breakdown.general);
    const refundSpecific = Math.min(requested - refundGeneral, breakdown.specific);
    return { refundGeneral, refundSpecific, totalRefund: refundGeneral + refundSpecific, invalid: !(requested > 0) };
  }
  const refundGeneral = parseInt(amount.general) || 0;
  const refundSpecific = parseInt(amount.specific) || 0;
  return { refundGeneral, refundSpecific, totalRefund: refundGeneral + refundSpecific, manual: true };
}

const updating = new WeakSet();

function sameProgress(left, right) {
  return left && right && left.xpInvested === right.xpInvested
    && left.sourceBreakdown?.general === right.sourceBreakdown?.general
    && left.sourceBreakdown?.specific === right.sourceBreakdown?.specific;
}

/**
 * 在本客户端按角色互斥提交余额与单项进度。只在确认进度未变且余额仍匹配时补偿。
 * 已写入的后效异常、外部并发更改等不确定状态交由 GM 核对，避免盲目重试或覆盖。
 */
export async function commitCultivation(item, balances, progress, collection = null) {
  const actor = item.actor;
  if (updating.has(actor)) throw new Error("XJZL | 角色修为正在结算，请稍后重试。");
  const readProgress = () => {
    const data = item.system.toObject();
    return collection ? data[collection].find(row => row.id === progress.id) : data;
  };
  const before = readProgress();
  const readBalance = path => actor.system.cultivation[path.split(".").at(-1)];
  const previous = Object.fromEntries(Object.keys(balances).map(path => [path, readBalance(path)]));
  const matches = values => Object.entries(values).every(([path, value]) => readBalance(path) === value);
  updating.add(actor);
  try {
    await actor.update(balances);
    if (!matches(balances)) throw new Error("XJZL | 角色修为余额写入未生效。");
    if (!sameProgress(readProgress(), before)) throw new Error("XJZL | 修炼进度已变化。");

    if (collection) {
      // 余额写入期间其他招式或篇章可能被编辑，只替换本次进度字段。
      const rows = item.system.toObject()[collection];
      const row = rows.find(entry => entry.id === progress.id);
      row.xpInvested = progress.xpInvested;
      row.sourceBreakdown = progress.sourceBreakdown;
      if (collection === "chapters") await item.updateArtBookChapters(rows);
      else await item.update({ "system.moves": rows });
    } else {
      await item.update({
        "system.xpInvested": progress.xpInvested,
        "system.sourceBreakdown": progress.sourceBreakdown
      });
    }
    if (!sameProgress(readProgress(), progress) || !matches(balances)) {
      throw new Error("XJZL | 修炼进度或余额写入后不一致。");
    }
  } catch (error) {
    const unchanged = sameProgress(readProgress(), before);
    if (unchanged && matches(balances) && !matches(previous)) {
      try {
        await actor.update(previous);
        if (!matches(previous)) throw new Error("XJZL | 余额恢复未生效。");
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], "XJZL | 恢复修为失败，请核对角色余额与物品进度。");
      }
    } else if (!unchanged || !matches(previous)) {
      throw new Error("XJZL | 修为结算状态已变化，请核对角色余额与物品进度后再操作。", { cause: error });
    }
    throw error;
  } finally {
    updating.delete(actor);
  }
}
