import { EncounterManager } from "../managers/encounter-manager.mjs";
import { clearCombatStartResetState, getCombatResetEpoch, isCombatEventLive, runCombatLifecycleScripts } from "../utils/combat-lifecycle.mjs";

/** 保持战斗事件入队前的快照时点，以及回合脚本和场地效果的等待顺序。 */
export function registerCombatHooks() {
  /**
   * 统一的战斗状态流转监听(将战斗开始、回合开始、回合结束统一监听，避免竞争执行产生的错误)
   */
  Hooks.on("updateCombat", async (combat, updateData, options, userId) => {
    // 战局副本、轮次或回合位置变化都会影响 HUD 的实时状态，所有客户端先行刷新显示。
    const shouldRefreshEncounter = ("round" in updateData)
      || ("turn" in updateData)
      || ("flags.xjzl-system.encounter" in updateData)
      || foundry.utils.hasProperty(updateData, "flags.xjzl-system.encounter");
    if (shouldRefreshEncounter) {
      Hooks.callAll("xjzl.encounterUpdated", combat);
    }

    // 1. 仅限主 GM 执行，防止多 GM 重复触发
    if (!game.users.activeGM?.isSelf) return;

    const isCombatStart = updateData.hasOwnProperty("round") && updateData.round === 1 && combat.previous.round === 0;
    const isTurnChange = ("turn" in updateData) || ("round" in updateData);
    const transition = {
      previousCombatantId: combat.previous.combatantId,
      currentCombatantId: combat.current.combatantId,
      previousRound: Number(combat.previous.round) || 0,
      currentRound: Number(combat.round) || 0,
      // 无有效回合位置时按约定保留 null（不使用 undefined）。
      previousTurn: combat.previous.turn ?? null,
      currentTurn: combat.turn ?? null
    };

    // 如果既不是战斗开始，也不是轮次流转，直接返回
    if (!isCombatStart && !isTurnChange) return;

    // 在等待战局选择弹窗与队列之前同步重置进战去重状态，
    // 确保等待期间 createCombatant 触发的中途入场与开战批次共用同一次重置，不会重复清零。
    if (isCombatStart || transition.currentRound <= 0) {
      clearCombatStartResetState(combat, { clearPersisted: true });
      if (transition.currentRound <= 0) return;
    }
    const eventEpoch = getCombatResetEpoch(combat);
    // 等待战局选择时加入的单位由 createCombatant 单独处理，避免重复执行进战脚本。
    const starters = isCombatStart ? [...combat.combatants.values()] : [];

    // Combat 更新 Hook 可能在快速切换回合时重入；按 Combat 串行化可保证六阶段顺序。
    await EncounterManager.queueCombatUpdate(combat, updateData, async () => {
      const isEventStale = () => !isCombatEventLive(combat) || getCombatResetEpoch(combat) !== eventEpoch;
      if (isEventStale()) return;

      if (isCombatStart && !EncounterManager.getState(combat)) {
        await EncounterManager.chooseEncounter(combat);
        // 等待战局选择期间若已回退或重新开战，丢弃本次过期开战流程。
        if (isEventStale()) return;
      }

      // 第 1 轮先完成系统进战，再结算战局 combatStart。
      if (isCombatStart) {
        console.log("XJZL | 战斗正式开始！正在触发所有参战者脚本...");
        // round/turn 已在 transition（进队列与任何 await 之前）捕获；
        // 进战保持各 Combatant 并行的原语义，活动 GM 本地等待全部脚本完成。
        await runCombatLifecycleScripts({
          combat,
          combatants: starters.filter(c => combat.combatants.get(c.id) === c),
          trigger: "combatStart",
          round: transition.currentRound,
          turn: transition.currentTurn,
          parallel: true,
          expectedEpoch: eventEpoch
        });
        if (isEventStale()) return;
        await EncounterManager.runFieldTrigger(combat, "combatStart", { round: 1, turn: transition.currentTurn });
        if (isEventStale()) return;
      }

      if (isTurnChange) {
        const prevId = transition.previousCombatantId;
        const currId = transition.currentCombatantId;
        const previousRound = transition.previousRound;
        const currentRound = transition.currentRound;
        const isNewRound = currentRound > previousRound;

        // 1-2. 上一个角色的系统与战局回合结束。
        if (prevId && !isCombatStart) {
          const prevCombatant = combat.combatants.get(prevId);
          if (prevCombatant?.actor) {
            // turnEnd 使用上一回合的事件轮次与位置快照。
            await runCombatLifecycleScripts({
              combat,
              combatants: prevCombatant,
              trigger: "turnEnd",
              round: transition.previousRound,
              turn: transition.previousTurn,
              expectedEpoch: eventEpoch
            });
            if (isEventStale()) return;
          }
          await EncounterManager.runFieldTrigger(combat, "combatantTurnEnd", { combatant: prevCombatant, round: previousRound, turn: transition.previousTurn });
          if (isEventStale()) return;
        }

        // 3. 只有自然进入下一轮时才结算上一轮结束。
        if (isNewRound && previousRound > 0) {
          await EncounterManager.runFieldTrigger(combat, "roundEnd", { round: previousRound, turn: transition.previousTurn });
          if (isEventStale()) return;
        }

        // 4. 新轮开始先刷新支援额度，再按 Item 顺序混合结算三类轮初效果。
        if (isCombatStart || isNewRound) {
          await EncounterManager.resetRoundSupport(combat);
          if (isEventStale()) return;
          await EncounterManager.runRoundStartTriggers(combat, { round: currentRound, turn: transition.currentTurn });
          if (isEventStale()) return;
        }

        // 5-6. 当前角色的系统与战局回合开始。
        if (currId) {
          // 等待核心计数和过期删除，再运行本回合脚本，避免新效果误计入这次开始事件。
          await combat.effectTurnEvents;
          if (isEventStale()) return;
          const currCombatant = combat.combatants.get(currId);
          if (currCombatant?.actor) {
            await runCombatLifecycleScripts({
              combat,
              combatants: currCombatant,
              trigger: "turnStart",
              round: transition.currentRound,
              turn: transition.currentTurn,
              expectedEpoch: eventEpoch
            });
            if (isEventStale()) return;
          }
          await EncounterManager.runFieldTrigger(combat, "combatantTurnStart", { combatant: currCombatant, round: currentRound, turn: transition.currentTurn });
        }
      }
    });
  });

  /**
   * 监听新成员加入 (处理中途拖入 Token)
   * 作用对象：新加入的那一个 Combatant，用来补充上面的钩子无法触发在中途加入战斗的token的战斗开始触发脚本的问题
   */
  Hooks.on("createCombatant", async (combatant, options, userId) => {
    if (!game.users.activeGM?.isSelf) return; // 仅主 GM 执行

    const combat = combatant.combat;

    // 只有当战斗“已经开始”后加入的人，才立即执行脚本
    // 如果战斗还在 Round 0，则不执行，等着上面那个 updateCombat 一起处理
    if (combat.round > 0) {
      // 事件数值在钩子入口（首次 await 之前）捕获，处理期间保持不变。
      console.log(`XJZL | 检测到中途加入战斗: ${combatant.name}`);
      await runCombatLifecycleScripts({
        combat,
        combatants: [combatant],
        trigger: "combatStart",
        round: Number(combat.round) || 0,
        turn: combat.turn
      });
    }
  });
}
