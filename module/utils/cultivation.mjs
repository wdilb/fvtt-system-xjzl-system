import { xjzlSocket } from "../socket-client.mjs";

const GM_RESPONSE_TIMEOUT_MS = 30_000;

/** 手动分配允许单池为零，不能用负数抵消另一池。 */
function validAmount(amount) {
  const integer = value => (typeof value === "number" || typeof value === "string")
    && Number.isSafeInteger(Number(value)) && Number(value) >= 0
    && Number(value) === parseInt(value);
  if (!amount || typeof amount !== "object") return integer(amount) && Number(amount) > 0;
  const { general = 0, specific = 0 } = amount;
  if (!integer(general) || !integer(specific)) return false;
  const total = Number(general) + Number(specific);
  return Number.isSafeInteger(total) && total > 0;
}

/** 返回 null 时由本机继续结算。多人共管时仅活动 GM 可提交，不重放失败请求。 */
export function routeCultivation(item, action, amount, rowId) {
  if (!validAmount(amount)) {
    ui.notifications.warn(game.i18n.localize("XJZL.Cultivation.InvalidAmount"));
    return Promise.resolve();
  }
  const users = globalThis.game?.users;
  if (!users || users.activeGM?.isSelf) return null;
  if (!users.activeGM) {
    if (!users.some(user => user.active && !user.isSelf && item.actor.testUserPermission(user, "OWNER"))) return null;
    ui.notifications.warn(game.i18n.localize("XJZL.Cultivation.NeedGM"));
    return Promise.resolve();
  }
  return delegateCultivation(item.actor, { actorUuid: item.actor.uuid, itemId: item.id, action, amount, rowId });
}

/** 本机等待 GM 回执期间也防止连点，通信失败时不能改走本地写入。 */
async function delegateCultivation(actor, request) {
  if (updating.has(actor)) throw new Error("XJZL | 角色修为正在结算，请稍后重试。");
  updating.add(actor);
  let timer;
  try {
    // 超时只结束本机等待，GM 端仍可能完成写入，不能据此重试或补偿。
    const result = await Promise.race([
      xjzlSocket.executeAsGM("cultivation", request),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(game.i18n.localize("XJZL.Cultivation.Timeout"))), GM_RESPONSE_TIMEOUT_MS);
      })
    ]);
    if (!result?.ok) throw new Error(result?.error || game.i18n.localize("XJZL.Cultivation.CheckState"));
    for (const { level, message } of result.notices) ui.notifications[level](message);
  } catch (error) {
    ui.notifications.error(error.message);
    throw error;
  } finally {
    clearTimeout(timer);
    updating.delete(actor);
  }
}

/** GM 只接收操作意图，按真实请求人权限及当前物品类型重新计算余额与进度。 */
export async function executeCultivation({ actorUuid, itemId, action, amount, rowId }, userId) {
  const user = game.users.get(userId);
  const actor = await fromUuid(actorUuid);
  if (!game.users.activeGM?.isSelf || !user?.active || actor?.documentName !== "Actor" || actor.pack
    || !actor.testUserPermission(user, "OWNER") || !validAmount(amount)
    || !["invest", "refund"].includes(action)) throw new Error("XJZL | 无效的修为请求。");

  const item = actor.items.get(itemId);
  const notices = [];
  const notify = {
    info: message => notices.push({ level: "info", message }),
    warn: message => notices.push({ level: "warn", message }),
    error: message => notices.push({ level: "error", message })
  };
  if (item?.type === "neigong") await item[action + "Neigong"](amount, notify);
  else if (item?.type === "wuxue" && typeof rowId === "string") await item[action + "Move"](rowId, amount, notify);
  else if (item?.type === "art_book" && typeof rowId === "string") await item[action + "Art"](rowId, amount, notify);
  else throw new Error("XJZL | 无效的修炼物品。");
  return notices;
}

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
    // Foundry 会向更新参数写入 _id，提交和补偿都传副本，保留原始余额供核验。
    await actor.update({ ...balances });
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
        await actor.update({ ...previous });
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
