import { XJZL } from "../config.mjs";
import { SCRIPT_TRIGGERS } from "../data/common.mjs";
import { XJZLMacros } from "../utils/macros.mjs";
import {
  createAutomaticDetailAccess,
  shouldHideNameForPlayers
} from "../utils/chat-detail-access.mjs";
import { ActionTracker } from "../applications/action-tracker.mjs";
import { CounterManager, createScriptCounters } from "../managers/counter-manager.mjs";
import { AuraManager } from "../region/xjzl-aura-manager.mjs";
import { xjzlSocket } from "../socket.mjs";
import { queueActionEffect } from "../managers/action-fx-manager.mjs";
import { queueUltimateEffect } from "../managers/ultimate-fx-manager.mjs";
import { unwrapResourceSocketResult } from "../utils/resource-commit-error.mjs";
import { isScriptAbortError } from "../utils/script-interaction-policy.mjs";
import { XJZLActiveEffect } from "./active-effect.mjs";
import { captureEffectSourceContext } from "../utils/effect-immunity.mjs";
import { assertNoSyncScriptWrite } from "../utils/sync-script-guard.mjs";
import {
  buildResourceRefundUpdates,
  buildWeaponSnapshot,
  getCastActionChoices,
  getCastActionLabel,
  injectCastActionArgs,
  injectCastIdArg,
  injectWeaponArg,
  normalizeCastAction
} from "../utils/utils.mjs";
import { TargetManager, getTargetSelectionMode } from "../managers/target-manager.mjs";
const renderTemplate = foundry.applications.handlebars.renderTemplate;


export class XJZLItem extends Item {
  /* -------------------------------------------- */
  /*  核心交互逻辑                                */
  /* -------------------------------------------- */

  /* ------------------------------------------------------------------
   * 同步脚本写入防护入口：以下覆写只在 passive/calc 执行期间生效，
   * 常规流程直接透传父类行为。入口必须同步（非 async），保证阻断时
   * 抛出的是可被同步执行器捕获的异常，而不是被丢弃的 rejected Promise。
   * ------------------------------------------------------------------ */

  update(changes, context) {
    assertNoSyncScriptWrite("Item.update", { document: this.name });
    return super.update(changes, context);
  }

  delete(options) {
    assertNoSyncScriptWrite("Item.delete", { document: this.name });
    return super.delete(options);
  }

  setFlag(scope, key, value) {
    assertNoSyncScriptWrite(`Item.setFlag(${scope}.${key})`, { document: this.name });
    return super.setFlag(scope, key, value);
  }

  unsetFlag(scope, key) {
    assertNoSyncScriptWrite(`Item.unsetFlag(${scope}.${key})`, { document: this.name });
    return super.unsetFlag(scope, key);
  }

  updateEmbeddedDocuments(embeddedName, documents, context) {
    assertNoSyncScriptWrite(`Item.updateEmbeddedDocuments(${embeddedName})`, { document: this.name });
    return super.updateEmbeddedDocuments(embeddedName, documents, context);
  }

  createEmbeddedDocuments(embeddedName, data, context) {
    assertNoSyncScriptWrite(`Item.createEmbeddedDocuments(${embeddedName})`, { document: this.name });
    return super.createEmbeddedDocuments(embeddedName, data, context);
  }

  deleteEmbeddedDocuments(embeddedName, ids, context) {
    assertNoSyncScriptWrite(`Item.deleteEmbeddedDocuments(${embeddedName})`, { document: this.name });
    return super.deleteEmbeddedDocuments(embeddedName, ids, context);
  }

  /**
   * @override
   * 在 Item 首次写库前补齐依赖初始配置生成的嵌入数据。
   * @returns {Promise<boolean|void>} 保留父类取消创建的返回值。
   */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if (allowed === false) return false;

    if (this.type === "personality") {
      const effectData = this.system.buildModifierEffectData();

      // 初始 chosen 不会触发 _onUpdate，因此必须在创建事务中直接嵌入 AE。
      // V14：变更数组由 buildModifierEffectData 输出在 system.changes 下
      if (effectData?.system?.changes.length > 0) {
        const effectSlug = effectData.flags["xjzl-system"].slug;
        const hasModifier = this.effects.some(
          effect => effect.getFlag("xjzl-system", "slug") === effectSlug
        );

        if (!hasModifier) {
          this.updateSource({
            effects: [...this.effects.map(effect => effect.toObject()), effectData]
          });
        }
      }
    }

    return allowed;
  }

  /**
   * @override
   * 数据库更新后的逻辑钩子
   * 用于处理“数据变动后的副作用”，例如性格同步 AE、自动计算价格等
   */
  async _onUpdate(changed, options, userId) {
    await super._onUpdate(changed, options, userId);

    // 1. 仅由触发更新的客户端执行 (防止多端冲突)
    if (game.user.id !== userId) return;

    // 2. 逻辑分流：性格 (Personality)
    // 选择或加值强度发生变化时，都要刷新对应 AE。
    const personalityChanged = foundry.utils.hasProperty(changed, "system.chosen")
      || foundry.utils.hasProperty(changed, "system.bonus");
    if (this.type === "personality" && personalityChanged) {
      // 调用 DataModel 中的同步方法
      // 注意：这里不需要 try-catch，让错误暴露出来反而利于调试
      await this.system.syncToEffect();
    }
  }

  /**
   * 统一的使用接口
   * 外部调用 item.use() 即可，无需关心具体类型
   * 入口保持同步：passive/calc 同步脚本调用时在任何 await 之前抛错阻断，
   * 防止面板计算触发消耗品扣减等资源消耗。
   */
  use(options = {}) {
    assertNoSyncScriptWrite("Item.use", { document: this.name });
    return this._use(options);
  }

  /** use 的异步实现体；除同步防护入口外与原行为一致。 */
  async _use(options = {}) {
    if (!this.actor) return ui.notifications.warn("该物品不在角色身上，无法使用。");

    // 1. 触发使用前钩子 (允许外部取消使用)
    if (Hooks.call("xjzl.preUseItem", this, this.actor) === false) return;

    let targetActor = options.targetActor || this.actor;

    // 1.5 如果是消耗品，且未静默，弹窗选择目标 (默认自己)
    if (this.type === "consumable" && !options.skipDialog) {
      const selectedActor = await this._promptTargetSelection();
      if (!selectedActor) return; // 用户点X取消
      targetActor = selectedActor;
    }

    let result;
    switch (this.type) {
      case "consumable":
        result = await this._useConsumable(targetActor);
        break;
      case "manual":
        result = await this._readManual();
        break;
      default:
        // 未来可以在这里扩展其他类型的默认行为，比如点击武器显示详情到聊天栏
        return ui.notifications.warn("该类型物品无法直接使用。");
    }

    // 2. 触发使用后钩子 (允许外部响应，比如播放音效)
    Hooks.callAll("xjzl.useItem", this, this.actor, result);

    return result;
  }

  /* -------------------------------------------- */
  /*  内部实现方法                                 */
  /* -------------------------------------------- */

  /**
   * 弹出目标选择框
   * 包含自己，以及当前场景中所有非隐藏的 Token
   */
  async _promptTargetSelection() {
    const owner = this.actor;
    // 获取场景中所有有效且非隐藏的 token
    const tokens = canvas.tokens.placeables.filter(t =>
      t.actor && !t.document.hidden
    );

    // 默认第一个是自己
    let optionsHtml = `<option value="${owner.uuid}">自身 (${owner.name})</option>`;

    // 使用 Set 记录 UUID，防止因为 owner 就在场景里导致出现两个一样的选项
    const addedUuids = new Set([owner.uuid]);

    for (const t of tokens) {
      if (!t.actor) continue;
      const actorUuid = t.actor.uuid;
      if (!addedUuids.has(actorUuid)) {
        optionsHtml += `<option value="${actorUuid}">${t.name}</option>`;
        addedUuids.add(actorUuid);
      }
    }

    // 必须包裹 form，保证兼容性
    const content = `
        <form>
            <div class="form-group" style="margin-bottom: 10px;">
                <label style="font-weight:bold;">使用目标</label>
                <div class="form-fields">
                    <select name="targetUuid" style="width: 100%; padding: 4px;">
                        ${optionsHtml}
                    </select>
                </div>
            </div>
        </form>
    `;

    const result = await foundry.applications.api.DialogV2.prompt({
      window: { title: `使用 ${this.name}`, icon: "fas fa-flask" },
      content: content,
      ok: {
        label: "使用",
        icon: "fas fa-check",
        callback: (event, button) => {
          // 最稳健的取值方式：不用 button.form，直接去 DOM 里找
          const dialogEl = button.closest('.dialog') || document;
          const selectEl = dialogEl.querySelector("select[name='targetUuid']");
          return selectEl ? selectEl.value : null;
        }
      },
      rejectClose: false
    });

    if (!result) return null;

    // 从 UUID 完美解析，兼容 Unlinked 的 Token
    const doc = await fromUuid(result);
    if (!doc) return null;

    // 如果是 TokenDocument，取它的 actor 属性
    const finalActor = (doc instanceof Actor) ? doc : doc.actor;

    if (!finalActor || !finalActor.system) {
      ui.notifications.error("无法获取目标角色数据。");
      return null;
    }

    return finalActor;
  }

  /**
   * 使用消耗品，按整份同类药效互斥替换；新 AE 全部被免疫时保留旧药效。
   * @param {Actor} target - 接受恢复、AE 和使用脚本的角色，可通过 GM 代理处理
   * @returns {Promise<void>} 完成结算与数量扣减；部分免疫仍按整份药效替换
   */
  async _useConsumable(target) {

    // 防空，确保传入的 target 具备所有需要的方法
    if (!target || !target.system || !target.effects) {
      return ui.notifications.error("无效的使用目标。");
    }
    // owner: 物品的实际持有者 (发起源)
    const owner = this.actor;
    const config = this.system;

    // 0. 检查物品数量
    if (this.system.quantity <= 0) {
      return ui.notifications.warn(`${this.name} 数量不足。`);
    }
    const willDestroy = this.system.quantity <= 1;

    const tags = [];
    const resultLines = [];

    // =====================================================
    // 1. 恢复资源 (作用于 target)
    // =====================================================
    const updates = {};
    if (config.recovery) {
      for (const [key, val] of Object.entries(config.recovery)) {
        if (val && val !== 0) {
          const current = target.system.resources?.[key]?.value || 0;
          const max = target.system.resources?.[key]?.max || 999;
          const newVal = Math.min(max, current + val);

          if (newVal !== current) {
            updates[`system.resources.${key}.value`] = newVal;
            const labelMap = { hp: "气血", mp: "内力", rage: "怒气" };
            resultLines.push(`${labelMap[key] || key} +${val}`);
            tags.push("恢复");
          }
        }
      }
    }

    // 跨权限更新目标数值
    // 如果目标是自己或自己有所有权的 Token，直接更新；否则呼叫 GM Socket 代理
    if (!foundry.utils.isEmpty(updates)) {
      if (target.isOwner) {
        await target.update(updates);
      } else {
        const updateResult = await xjzlSocket.executeAsGM("updateDocument", target.uuid, updates);
        unwrapResourceSocketResult(updateResult);
      }
    }

    // =====================================================
    // 2. 应用特效 (互斥逻辑)
    // =====================================================
    const consumableType = config.type || "other";
    const effectsToCreate = this.effects.map(e => {
      const data = e.toObject();
      foundry.utils.setProperty(data, "flags.xjzl-system.consumableType", consumableType);
      data.transfer = false;
      data.disabled = false;
      // 如果物品即将销毁，Origin 必须指向使用者的 Actor，否则特效会因为来源丢失而报错
      data.origin = willDestroy ? owner.uuid : this.uuid;
      return data;
    });

    // 新 AE 全被免疫时保留旧药效；部分免疫仍整份替换，避免叠加两份互斥的同类药效。
    const effectsAllImmune = effectsToCreate.length > 0 && effectsToCreate.every(effectData => {
      captureEffectSourceContext(effectData, target);
      const checked = target.checkEffectImmunity?.(effectData);
      const statusSlug = XJZLActiveEffect.getSystemStatusSlug(effectData);
      return checked?.immune ?? Boolean(statusSlug && target.hasEffectImmunity?.(statusSlug));
    });
    if ((config.autoReplace ?? true) && !effectsAllImmune) {
      // 找出目标身上同类型的旧消耗品特效
      const effectsToDelete = target.effects
        .filter(e => e.getFlag("xjzl-system", "consumableType") === consumableType)
        .map(e => e.id);

      if (effectsToDelete.length > 0) {
        // 同理，跨权限删除
        if (target.isOwner) {
          await target.deleteEmbeddedDocuments("ActiveEffect", effectsToDelete);
        } else {
          await xjzlSocket.executeAsGM("deleteEmbedded", target.uuid, "ActiveEffect", effectsToDelete);
        }
        ui.notifications.info(`目标旧的 [${game.i18n.localize(CONFIG.XJZL.consumableTypes[consumableType]) || consumableType}] 效果已被覆盖。`);
      }
    }

    // 创建新特效 (施加于目标)
    if (effectsToCreate.length > 0) {
      // 借用我们强大的 Manager 自动处理添加与权限穿透 (Manager 内部自带 Socket)
      const appliedNames = [];
      const notAppliedNames = [];
      for (const eff of effectsToCreate) {
        const applied = await game.xjzl.api.effects.addEffect(target, eff);
        // 无返回值也可能是忍耐豁免或状态转化，汇总不推断具体原因。
        (applied ? appliedNames : notAppliedNames).push(eff.name);
      }
      if (appliedNames.length > 0) {
        resultLines.push(`应用状态: [${appliedNames.join(", ")}]`);
        tags.push("状态");
      }
      if (notAppliedNames.length > 0) {
        resultLines.push(game.i18n.format("XJZL.UI.EffectsNotApplied", {
          names: notAppliedNames.join(", ")
        }));
      }
    }

    // =====================================================
    // 3. 执行脚本 (Usage Script)
    // =====================================================
    let scriptOutput = "";
    if (config.usageScript && config.usageScript.trim()) {
      try {
        const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;
        const argNames = ["actor", "item", "game", "ui", "Macros", "counters"];

        // 权限代理：仅在本次脚本调用期间把目标 Actor 包成局部 Proxy，不修改原始文档实例。
        let scriptTarget = target;
        if (!scriptTarget.isOwner) {
          scriptTarget = new Proxy(target, {
            get(proxyTarget, prop) {
              if (prop === "update") {
                return async (data, ctx) => unwrapResourceSocketResult(
                  await xjzlSocket.executeAsGM("updateDocument", proxyTarget.uuid, data, ctx)
                );
              }
              if (prop === "createEmbeddedDocuments") {
                return async (type, data, ctx) => xjzlSocket.executeAsGM("createEmbedded", proxyTarget.uuid, type, data, ctx);
              }
              if (prop === "deleteEmbeddedDocuments") {
                return async (type, ids, ctx) => xjzlSocket.executeAsGM("deleteEmbedded", proxyTarget.uuid, type, ids, ctx);
              }
              const value = Reflect.get(proxyTarget, prop, proxyTarget);
              return typeof value === "function" ? value.bind(proxyTarget) : value;
            }
          });
        }

        const fn = new AsyncFunction(...argNames, config.usageScript);
        const counters = createScriptCounters(target, {
          source: this,
          trigger: "usageScript",
          label: this.name,
          // 默认读写目标仍为用药对象 target，GM 跨目标委托来源使用物品持有者 owner
          originActorUuid: owner?.uuid ?? null
        });

        // 脚本上下文注入：
        // 这里的 scriptTarget 在脚本中对应变量名 "actor"
        // 这样消耗品的脚本就能精确作用于“目标”身上
        const result = await fn(scriptTarget, this, game, ui, XJZLMacros, counters);

        // 如果脚本 return 了一段文本，记录下来用于卡片显示
        if (typeof result === "string") scriptOutput = result;
        tags.push("特殊效果");
      } catch (err) {
        console.error("消耗品脚本执行错误:", err);
        ui.notifications.error(`脚本错误: ${err.message}`);
      }
    }

    // =====================================================
    // 4. 发送聊天卡片 (动态文案)
    // =====================================================
    const speaker = ChatMessage.getSpeaker({ actor: owner });
    const detailAccess = createAutomaticDetailAccess(owner, speaker, {
      maskedName: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenConsumableName"),
      maskedFlavor: game.i18n.format(
        owner.uuid === target.uuid
          ? "XJZL.UI.Chat.ProtectedDetails.MaskedFlavor.ConsumeSelf"
          : "XJZL.UI.Chat.ProtectedDetails.MaskedFlavor.ConsumeTarget",
        { actor: owner.name, target: target.name }
      ),
      maskedIcon: "fa-flask"
    });
    const templateData = {
      item: this,
      tags: tags,
      resultText: resultLines.join("，"),
      scriptOutput: scriptOutput,
      automationNote: config.automationNote,
      detailsLocked: Boolean(detailAccess)
    };

    const content = await renderTemplate(
      "systems/xjzl-system/templates/chat/item-card.hbs",
      templateData
    );

    // 文案区别：自用 vs 他用
    const flavorText = owner.uuid === target.uuid
      ? `${owner.name} 服用了 ${this.name}`
      : `${owner.name} 对 ${target.name} 使用了 ${this.name}`;

    ChatMessage.create({
      author: game.user.id,
      speaker: speaker,
      flavor: flavorText,
      content: content,
      ...(detailAccess ? { flags: { "xjzl-system": { detailAccess } } } : {})
    });

    // =====================================================
    // 5. 扣除拥有者的物品数量 (在自己包里，肯定有权限)
    // =====================================================
    if (willDestroy) {
      await this.delete();
    } else {
      await this.update({ "system.quantity": this.system.quantity - 1 });
    }
  }

  /**
   * 内部逻辑：阅读秘籍
   * 逻辑：检查目标 -> 复制创建 -> 消耗秘籍
   */
  async _readManual() {
    const targetUuid = this.system.learnItemUuid;
    if (!targetUuid) return ui.notifications.warn("这本秘籍是无字天书。");

    // 1. 获取目标物品
    let targetItem;
    try {
      targetItem = await fromUuid(targetUuid);
    } catch (err) {
      return ui.notifications.error("无法找到记载的武学。");
    }
    if (!targetItem) return ui.notifications.error("目标物品不存在。");

    // 优先检查 compendiumSource（V14 官方来源字段，替代已移除的 flags.core.sourceId），
    // 没有来源记录时退回 name+type 比对（覆盖旧世界数据）
    const alreadyLearned = this.actor.items.find(i =>
      (i._stats?.compendiumSource === targetUuid) ||
      (i.name === targetItem.name && i.type === targetItem.type)
    );
    if (alreadyLearned) {
      return ui.notifications.warn(`你已经学会了 ${targetItem.name}，无需重复阅读。`);
    }

    // 3. 学习
    const itemData = targetItem.toObject();
    delete itemData._id;
    delete itemData.folder;
    delete itemData.ownership;
    // 记录官方来源字段，以便下次查重（V14：flags.core.sourceId 已移除）
    foundry.utils.setProperty(itemData, "_stats.compendiumSource", targetUuid);

    await this.actor.createEmbeddedDocuments("Item", [itemData]);

    // 4. 发送聊天卡片
    const speaker = ChatMessage.getSpeaker({ actor: this.actor });
    const detailAccess = createAutomaticDetailAccess(this.actor, speaker, {
      maskedName: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenManualName"),
      maskedFlavor: game.i18n.format("XJZL.UI.Chat.ProtectedDetails.MaskedFlavor.ReadManual", {
        actor: this.actor.name
      }),
      maskedResultText: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.MaskedManualResult"),
      maskedIcon: "fa-book"
    });
    const content = await renderTemplate(
      "systems/xjzl-system/templates/chat/item-card.hbs", {
      item: this,
      tags: ["秘籍", targetItem.type === "neigong" ? "内功" : "武学"],
      resultText: `领悟了 <b>[${targetItem.name}]</b>`,
      detailsLocked: Boolean(detailAccess)
    });

    ChatMessage.create({
      author: game.user.id,
      speaker: speaker,
      flavor: `${this.actor.name} 阅读了 ${this.name}`,
      content: content,
      ...(detailAccess ? { flags: { "xjzl-system": { detailAccess } } } : {})
    });

    // 5. 消耗
    if (this.system.destroyOnUse) {
      if (this.system.quantity > 1) {
        await this.update({ "system.quantity": this.system.quantity - 1 });
      } else {
        await this.delete();
      }
    }
  }

  /**
   * 切换内功运行状态
   */
  async toggleNeigong() {
    if (this.type !== "neigong") return ui.notifications.warn("只能运行内功。");
    const actor = this.actor;
    if (!actor) return ui.notifications.warn("该内功不在角色身上，无法运行。");

    const isActive = this.system.active; // 当前状态
    const targetState = !isActive;       // 目标状态 (取反)

    // === 0. 记录切换前的资源状态 ===
    const res = actor.system.resources;
    const hpWasFull = res.hp.value >= res.hp.max;
    const mpWasFull = res.mp.value >= res.mp.max;
    const currentHp = res.hp.value;
    const currentMp = res.mp.value;

    // === 1. 准备 Item 的更新数据 (Batch Updates) ===
    const itemUpdates = [];

    // 如果是要开启新内功，需要先找到所有其他正在运行的内功，把它们关掉
    if (targetState) {
      // 遍历角色身上所有内功
      for (const i of actor.itemTypes.neigong) {
        // 排除自己，且只处理当前是 active 的
        if (i.id !== this.id && i.system.active) {
          itemUpdates.push({
            _id: i.id,
            "system.active": false
          });
        }
      }
    }

    // 把自己状态的更新也放进这个数组，一起提交！
    itemUpdates.push({
      _id: this.id,
      "system.active": targetState
    });

    // === 2. 执行数据库更新 ===

    // 2.1 批量更新所有涉及变动的 Item (关闭旧的 + 开启新的) -> 触发一次界面刷新
    if (itemUpdates.length > 0) {
      await actor.updateEmbeddedDocuments("Item", itemUpdates);
    }

    // 2.2 更新 Actor 自身的记录字段与资源 -> 合并为一次更新
    const newActiveId = targetState ? this.id : "";
    const actorUpdates = {};

    if (actor.system.martial.active_neigong !== newActiveId) {
      actorUpdates["system.martial.active_neigong"] = newActiveId;
    }

    // 切换内功后，上限可能变化，按规则处理当前值：
    // - 气血/内力：切换前满 → 切换后满；否则保留当前值，但不可超过新上限
    // - 怒气：必定清空
    const newRes = actor.system.resources;
    actorUpdates["system.resources.hp.value"] = hpWasFull
      ? newRes.hp.max
      : Math.min(currentHp, newRes.hp.max);
    actorUpdates["system.resources.mp.value"] = mpWasFull
      ? newRes.mp.max
      : Math.min(currentMp, newRes.mp.max);
    actorUpdates["system.resources.rage.value"] = 0;

    if (!foundry.utils.isEmpty(actorUpdates)) {
      await actor.changeResources(actorUpdates, {
        cause: "neigongToggle",
        sourceActor: actor,
        item: this
      });
    }

    // === 3. 提示信息 ===
    if (targetState) {
      ui.notifications.info(`${this.name} 开始运行。`);
    } else {
      ui.notifications.info(`${this.name} 停止运行。`);
    }
  }

  /**
   * 切换装备状态
   * @param {String} [acupoint] - (仅奇珍) 指定镶嵌的穴位 Key
   */
  async toggleEquip(acupoint = null) {
    const actor = this.actor;
    if (!actor) return ui.notifications.warn("该物品不在角色身上，无法装备。");;

    const equipableTypes = ["weapon", "armor", "qizhen"];
    if (!equipableTypes.includes(this.type)) {
      return ui.notifications.warn("该类型的物品无法被装备。");
    }

    const isEquipping = !this.system.equipped; // 目标状态

    // === 卸下逻辑 (简单) ===
    if (!isEquipping) {
      // 如果是奇珍，卸下时清空穴位记录
      if (this.type === "qizhen") {
        await this.update({ "system.equipped": false, "system.acupoint": "" });
      } else {
        await this.update({ "system.equipped": false });
      }
      return;
    }

    // === 装备逻辑 (复杂，含互斥) ===
    const updates = [];

    // 1. 武器 (互斥)
    if (this.type === "weapon") {
      // 找到所有已装备的武器
      const equippedWeapons = actor.itemTypes.weapon.filter(i => i.system.equipped);
      // 将它们全部加入卸下队列
      equippedWeapons.forEach(w => updates.push({ _id: w.id, "system.equipped": false }));
    }

    // 2. 防具 (同部位互斥，戒指限2，饰品限6)
    else if (this.type === "armor") {
      const type = this.system.type;
      // 设置不同部位的装备上限
      let limit = 1;
      if (type === "ring") {
        limit = 2;
      } else if (type === "accessory") {
        limit = 6;
      }
      // 找到同部位已装备的
      const equippedArmor = actor.itemTypes.armor.filter(i => i.system.equipped && i.system.type === type);

      // 如果满了，卸下最早的一个 (FIFO)
      if (equippedArmor.length >= limit) {
        // 按 sort 排序或直接取第一个
        // 如果戒指有2个，这里会卸下第1个，保留第2个，腾出位置给新戒指
        // 如果想做得更细(比如弹窗让用户选卸下哪个)，逻辑会复杂很多，这里采用自动替换
        updates.push({ _id: equippedArmor[0].id, "system.equipped": false });
      }
    }

    // 3. 奇珍 (穴位校验)
    else if (this.type === "qizhen") {
      // 必须传入穴位
      if (!acupoint) {
        return ui.notifications.error("装备奇珍必须指定穴位。");
      }
      // 增加校验逻辑：防止宏强行插入已占用的穴位
      const available = this.actor.getAvailableAcupoints();
      if (!available.find(a => a.key === acupoint)) {
        return ui.notifications.error("该穴位未打通或已被占用！");
      }
      // 这里进行最终的逻辑校验 (Sheet层可能已经校验过 UI，这里做数据兜底)
      // 比如检查穴位是否打通、是否被占用等，逻辑同 Sheet，建议封装 helper
      // 为简化，这里假设传入的 acupoint 是合法的，直接写入
      await this.update({
        "system.equipped": true,
        "system.acupoint": acupoint
      });
      ui.notifications.info(`已将 ${this.name} 储存至 ${game.i18n.localize(XJZL.acupoints[acupoint] || acupoint)}`);
      return; // 奇珍已独立处理，直接返回
    }
    // 把“自己”的更新也加入到 updates 数组中！
    // 这样 卸下旧的 + 装备新的 = 1 次数据库操作 = 1 次界面刷新
    // 注意：奇珍已经在前面 return 了，所以走到这里的一定是 weapon 或 armor
    updates.push({
      _id: this.id,
      "system.equipped": true
    });

    // 统一提交
    await actor.updateEmbeddedDocuments("Item", updates);
    ui.notifications.info(`已装备 ${this.name}`);
  }

  /* -------------------------------------------- */
  /*  修炼系统 (Cultivation Logic)                */
  /* -------------------------------------------- */

  /**
   * 获取当前物品对应的 Actor 专属修为池的 Key
   * @returns {string|null} "neigong" | "wuxue" | null
   */
  _getSpecificPoolKey() {
    if (this.type === "neigong") return "neigong";
    if (this.type === "wuxue") return "wuxue";
    if (this.type === "art_book") return "arts";
    return null;
  }

  /**
   * 内功修炼：投入修为
   * @param {Number|Object} amountOrAllocation - 可以是数字(自动分配)，也可以是对象(手动分配)
   */
  async investNeigong(amountOrAllocation) {
    if (this.type !== "neigong") return ui.notifications.warn("只能投入于内功。");;
    if (!this.actor) return ui.notifications.warn("物品不在角色身上。");

    // === 1. 参数归一化 (Normalization) ===
    let general = 0;
    let specific = 0;
    let totalTarget = 0;

    // A. 自动模式：传入的是数字
    if (typeof amountOrAllocation === "number" || typeof amountOrAllocation === "string") {
      totalTarget = parseInt(amountOrAllocation);
      if (isNaN(totalTarget) || totalTarget <= 0) return ui.notifications.warn("无效数字");

      // --- 核心逻辑：计算自动分配 (优先扣专属) ---
      const specificKey = this._getSpecificPoolKey(); // "neigong"
      // 获取 Actor 身上现有的专属修为余额
      const actorSpecificBalance = this.actor.system.cultivation[specificKey] || 0;

      // 既然优先扣专属，那就看专属够不够
      // 如果 需求 100，专属有 30，那就 specific=30, general=70
      specific = Math.min(totalTarget, actorSpecificBalance);
      general = totalTarget - specific;
    }
    // B. 手动模式：传入的是对象
    else {
      general = parseInt(amountOrAllocation.general) || 0;
      specific = parseInt(amountOrAllocation.specific) || 0;
      totalTarget = general + specific;
    }
    if (totalTarget <= 0) return ui.notifications.warn("请输入有效的投入数量。");

    // === 2. 上限检查与溢出钳制 (Clamping) ===
    const currentInvested = this.system.xpInvested;
    const maxXP = this.system.progressData.absoluteMax; // 来源于 DataModel prepareDerivedData

    // 检查是否已满
    if (currentInvested >= maxXP) {
      return ui.notifications.warn(`${this.name} 已达圆满境界，无需再投入。`);
    }

    // 如果投入总和超过了需求，我们需要“削减”投入量。
    // 策略：优先保留“专属修为”(specific)，削减“通用修为”(general)。
    const needed = maxXP - currentInvested;
    if (totalTarget > needed) {
      const overflow = totalTarget - needed;

      // 尝试从通用里扣除溢出部分
      if (general >= overflow) {
        general -= overflow;
      } else {
        // 如果通用不够扣，才扣专属
        const remainder = overflow - general;
        general = 0;
        specific -= remainder;
      }
      ui.notifications.info(`投入溢出，已自动调整为：通用 ${general} / 专属 ${specific}。`);
    }

    // 重新计算实际投入总额
    const finalTotal = general + specific;

    // === 3. 余额检查 (Balance Check) ===
    const specificKey = this._getSpecificPoolKey();
    const actorGeneral = this.actor.system.cultivation.general;
    const actorSpecific = this.actor.system.cultivation[specificKey] || 0;

    if (actorGeneral < general) {
      return ui.notifications.warn(`通用修为不足！需要 ${general}，拥有 ${actorGeneral}。`);
    }
    if (actorSpecific < specific) {
      return ui.notifications.warn(`专属修为不足！需要 ${specific}，拥有 ${actorSpecific}。`);
    }

    // === 4. 执行更新 ===
    // 更新成分池 (Breakdown)
    const currentBreakdown = this.system.sourceBreakdown || { general: 0, specific: 0 };
    const newBreakdown = {
      general: currentBreakdown.general + general,
      specific: currentBreakdown.specific + specific
    };

    const actorUpdates = {
      "system.cultivation.general": actorGeneral - general
    };
    // 只有当有专属消耗时才更新专属字段
    if (specific > 0) {
      actorUpdates[`system.cultivation.${specificKey}`] = actorSpecific - specific;
    }

    await Promise.all([
      this.actor.update(actorUpdates),
      this.update({
        "system.xpInvested": currentInvested + finalTotal,
        "system.sourceBreakdown": newBreakdown
      })
    ]);

    ui.notifications.info(`${this.name} 修为增加 ${finalTotal} (通用:${general}, 专属:${specific})。`);
  }

  /**
   * 内功回退：回收修为
   * 策略：优先退还通用修为 (LIFO)
   */
  async refundNeigong(amountOrAllocation) {
    if (this.type !== "neigong") return;
    if (!this.actor) return;

    // === 1. 参数归一化 ===
    let refundGeneral = 0;
    let refundSpecific = 0;
    let totalRefund = 0;

    // 获取 Item 内部当前的构成
    const breakdown = this.system.sourceBreakdown || { general: 0, specific: 0 };
    // A. 自动模式
    if (typeof amountOrAllocation === "number" || typeof amountOrAllocation === "string") {
      totalRefund = parseInt(amountOrAllocation);
      if (isNaN(totalRefund) || totalRefund <= 0) return ui.notifications.warn("请输入有效数字。");

      // --- 核心逻辑：优先退通用 ---
      // 假设要退 100。Item 里有 通用80，专属50。
      // general = min(100, 80) = 80
      // specific = 100 - 80 = 20
      refundGeneral = Math.min(totalRefund, breakdown.general);
      refundSpecific = totalRefund - refundGeneral;

      // 安全检查：如果 item 里没那么多专属
      if (refundSpecific > breakdown.specific) {
        refundSpecific = breakdown.specific;
        totalRefund = refundGeneral + refundSpecific; // 调整总数
      }
    }
    // B. 手动模式
    else {
      refundGeneral = parseInt(amountOrAllocation.general) || 0;
      refundSpecific = parseInt(amountOrAllocation.specific) || 0;
      totalRefund = refundGeneral + refundSpecific;

      // 存量检查
      if (refundGeneral > breakdown.general) return ui.notifications.warn("通用存量不足");
      if (refundSpecific > breakdown.specific) return ui.notifications.warn("专属存量不足");
    }

    // === 2. 执行更新 ===
    const specificKey = this._getSpecificPoolKey();
    const actorUpdates = {
      "system.cultivation.general": this.actor.system.cultivation.general + refundGeneral
    };
    if (refundSpecific > 0) {
      // 退回到对应的专属池
      const currentActorSpecific = this.actor.system.cultivation[specificKey] || 0;
      actorUpdates[`system.cultivation.${specificKey}`] = currentActorSpecific + refundSpecific;
    }

    const newBreakdown = {
      general: breakdown.general - refundGeneral,
      specific: breakdown.specific - refundSpecific
    };

    // 使用 Promise.all 同时发送请求，性能更好
    await Promise.all([
      this.actor.update(actorUpdates),
      this.update({
        "system.xpInvested": this.system.xpInvested - totalRefund,
        "system.sourceBreakdown": newBreakdown
      })
    ]);

    ui.notifications.info(`${this.name} 回退成功，返还 ${totalRefund} 点修为。(通:${refundGeneral}/专:${refundSpecific})`);
  }

  /**
   * 招式修炼
   * @param {String} moveId - 招式 ID
   * @param {Number|Object} amountOrAllocation - 数字(自动) 或 对象(手动 {general, specific})
   */
  async investMove(moveId, amountOrAllocation) {
    if (this.type !== "wuxue") return;
    if (!this.actor) return ui.notifications.warn("物品不在角色身上。");

    // === 1. 准备数据 ===
    // 必须使用 toObject 获取纯数据副本，因为我们要修改数组内部
    const itemData = this.system.toObject();
    const moveIndex = itemData.moves.findIndex(m => m.id === moveId);

    if (moveIndex === -1) return ui.notifications.error("未找到指定招式。");

    // moveDerived: 用于读取计算后的数据 (如 absoluteMax)
    // targetMove: 用于写入数据 (Source Data)
    const moveDerived = this.system.moves[moveIndex];
    const targetMove = itemData.moves[moveIndex];

    // === 2. 参数归一化 ===
    let general = 0;
    let specific = 0;
    let totalTarget = 0;

    // A. 自动模式
    if (typeof amountOrAllocation === "number" || typeof amountOrAllocation === "string") {
      totalTarget = parseInt(amountOrAllocation);
      if (isNaN(totalTarget) || totalTarget <= 0) return ui.notifications.warn("无效数字");

      // --- 核心逻辑：自动分配 (优先扣专属) ---
      const specificKey = this._getSpecificPoolKey(); // "wuxue"
      const actorSpecificBalance = this.actor.system.cultivation[specificKey] || 0;

      specific = Math.min(totalTarget, actorSpecificBalance);
      general = totalTarget - specific;
    }
    // B. 手动模式
    else {
      general = parseInt(amountOrAllocation.general) || 0;
      specific = parseInt(amountOrAllocation.specific) || 0;
      totalTarget = general + specific;
    }
    if (totalTarget <= 0) return ui.notifications.warn("请输入有效的投入数量。");


    // === 3. 上限检查与溢出钳制 (Clamping) ===
    const maxXP = moveDerived.progress.absoluteMax;
    const currentInvested = targetMove.xpInvested || 0;

    if (currentInvested >= maxXP) return ui.notifications.warn("该招式已修至化境。");

    const needed = maxXP - currentInvested;

    // 溢出策略：优先保留专属，削减通用
    if (totalTarget > needed) {
      const overflow = totalTarget - needed;

      if (general >= overflow) {
        general -= overflow;
      } else {
        const remainder = overflow - general;
        general = 0;
        specific -= remainder;
      }
      ui.notifications.info(`投入溢出，已自动调整为：通用 ${general} / 专属 ${specific}。`);
    }

    const finalTotal = general + specific;

    // === 4. 余额检查 ===
    const specificKey = this._getSpecificPoolKey();
    const actorGeneral = this.actor.system.cultivation.general;
    const actorSpecific = this.actor.system.cultivation[specificKey] || 0;

    if (actorGeneral < general) return ui.notifications.warn(`通用修为不足！需要 ${general}`);
    if (actorSpecific < specific) return ui.notifications.warn(`专属修为不足！需要 ${specific}`);

    // === 5. 执行更新 ===
    // 更新目标招式的数据
    targetMove.xpInvested = currentInvested + finalTotal;

    // 初始化/更新成分池
    if (!targetMove.sourceBreakdown) targetMove.sourceBreakdown = { general: 0, specific: 0 };
    targetMove.sourceBreakdown.general += general;
    targetMove.sourceBreakdown.specific += specific;

    // 准备 Actor 更新数据
    const actorUpdates = {
      "system.cultivation.general": actorGeneral - general
    };
    if (specific > 0) {
      actorUpdates[`system.cultivation.${specificKey}`] = actorSpecific - specific;
    }

    // 并发提交
    await Promise.all([
      this.actor.update(actorUpdates),
      this.update({ "system.moves": itemData.moves }) // 全量更新 moves 数组
    ]);

    ui.notifications.info(`${moveDerived.name} 获得 ${finalTotal} 点修为 (通:${general}/专:${specific})。`);
  }

  /**
   * 招式回退
   * @param {String} moveId - 招式 ID
   * @param {Number|Object} amountOrAllocation - 回收数量或分配对象
   */
  async refundMove(moveId, amountOrAllocation) {
    if (this.type !== "wuxue") return;
    if (!this.actor) return;

    // === 1. 获取数据 ===
    const itemData = this.system.toObject();
    const moveIndex = itemData.moves.findIndex(m => m.id === moveId);
    if (moveIndex === -1) return;

    const targetMove = itemData.moves[moveIndex];
    // 读取当前存量 (Component Check)
    const breakdown = targetMove.sourceBreakdown || { general: 0, specific: 0 };

    // === 2. 参数归一化 ===
    let refundGeneral = 0;
    let refundSpecific = 0;
    let totalRefund = 0;

    // A. 自动模式
    if (typeof amountOrAllocation === "number" || typeof amountOrAllocation === "string") {
      totalRefund = parseInt(amountOrAllocation);
      if (isNaN(totalRefund) || totalRefund <= 0) return ui.notifications.warn("请输入有效数字。");

      // --- 核心逻辑：优先退通用 (LIFO) ---
      refundGeneral = Math.min(totalRefund, breakdown.general);
      refundSpecific = totalRefund - refundGeneral;

      if (refundSpecific > breakdown.specific) {
        refundSpecific = breakdown.specific;
        totalRefund = refundGeneral + refundSpecific;
      }
    }
    // B. 手动模式
    else {
      refundGeneral = parseInt(amountOrAllocation.general) || 0;
      refundSpecific = parseInt(amountOrAllocation.specific) || 0;
      totalRefund = refundGeneral + refundSpecific;

      if (refundGeneral > breakdown.general) return ui.notifications.warn("通用修为存量不足");
      if (refundSpecific > breakdown.specific) return ui.notifications.warn("专属修为存量不足");
    }

    if (totalRefund <= 0) return;

    // === 3. 执行更新 ===
    // 扣除招式内数据
    targetMove.xpInvested -= totalRefund;
    targetMove.sourceBreakdown.general = breakdown.general - refundGeneral;
    targetMove.sourceBreakdown.specific = breakdown.specific - refundSpecific;

    // 准备 Actor 返还数据
    const specificKey = this._getSpecificPoolKey();
    const actorUpdates = {
      "system.cultivation.general": this.actor.system.cultivation.general + refundGeneral
    };
    if (refundSpecific > 0) {
      const currentActorSpecific = this.actor.system.cultivation[specificKey] || 0;
      actorUpdates[`system.cultivation.${specificKey}`] = currentActorSpecific + refundSpecific;
    }

    await Promise.all([
      this.actor.update(actorUpdates),
      this.update({ "system.moves": itemData.moves })
    ]);

    ui.notifications.info(`招式回退成功，返还 ${totalRefund} 点 (通:${refundGeneral}/专:${refundSpecific})。`);
  }

  /**
   * 技艺书篇章全量写路径：写篇章数组的同时清零书级字段的存储副本。
   * 必须使用 diff:false —— migrateData 已把内存 _source 的书级字段清零，
   * 默认 diff 会把与内存同值的清零字段当作"未变化"过滤掉，
   * 导致数据库残留旧总池，重载后被 migrateData 误判为未迁移旧数据
   * （表现为已全额返还的修为在重载后复活）。
   * @param {Array<object>} chapters 待写入的完整章节数组（source 形态）
   * @returns {Promise} 更新结果
   */
  async updateArtBookChapters(chapters) {
    if (this.type !== "art_book") return;
    return this.update({
      "system.chapters": chapters,
      "system.xpInvested": 0, // 书级字段为聚合展示值，存储副本恒清零
      "system.sourceBreakdown": { general: 0, specific: 0 }
    }, { diff: false });
  }

  /**
   * 技艺书修炼：向指定篇章投入修为 (篇章可任选，互不依赖)
   * 逻辑对齐: investMove
   * @param {String} chapterId - 篇章 ID
   * @param {Number|Object} amountOrAllocation - 数字(自动) 或 对象(手动 {general, specific})
   */
  async investArt(chapterId, amountOrAllocation) {
    if (this.type !== "art_book") return;
    if (!this.actor) return ui.notifications.warn("物品不在角色身上。");

    // === 1. 准备数据 ===
    // 修为记录在各章内部，必须使用 toObject 获取纯数据副本修改数组
    const itemData = this.system.toObject();
    const chapterIndex = itemData.chapters.findIndex(c => c.id === chapterId);
    if (chapterIndex === -1) return ui.notifications.error("未找到指定篇章。");

    // chapterDerived: 用于读取计算后的数据 (如 progress.max 已折算消耗系数)
    // targetChapter: 用于写入数据 (Source Data)
    const chapterDerived = this.system.chapters[chapterIndex];
    const targetChapter = itemData.chapters[chapterIndex];

    // === 2. 参数归一化 ===
    let general = 0;
    let specific = 0;
    let totalTarget = 0;

    // A. 自动模式
    if (typeof amountOrAllocation === "number" || typeof amountOrAllocation === "string") {
      totalTarget = parseInt(amountOrAllocation);
      if (isNaN(totalTarget) || totalTarget <= 0) return ui.notifications.warn("无效数字");

      // --- 核心逻辑：自动分配 (优先扣专属) ---
      const specificKey = this._getSpecificPoolKey(); // "arts"
      const actorSpecificBalance = this.actor.system.cultivation[specificKey] || 0;

      specific = Math.min(totalTarget, actorSpecificBalance);
      general = totalTarget - specific;
    }
    // B. 手动模式
    else {
      general = parseInt(amountOrAllocation.general) || 0;
      specific = parseInt(amountOrAllocation.specific) || 0;
      totalTarget = general + specific;
    }
    if (totalTarget <= 0) return ui.notifications.warn("请输入有效的投入数量。");

    // === 3. 上限检查与溢出钳制 (Clamping) ===
    // 上限直接读 DataModel 折算好的篇章消耗，避免重复 cost*ratio 公式
    const maxXP = chapterDerived.progress.max;
    const currentInvested = targetChapter.xpInvested || 0;

    if (currentInvested >= maxXP) return ui.notifications.warn("该篇章已研读完毕。");

    const needed = maxXP - currentInvested;

    // 溢出策略：优先保留专属，削减通用
    if (totalTarget > needed) {
      const overflow = totalTarget - needed;

      if (general >= overflow) {
        general -= overflow;
      } else {
        const remainder = overflow - general;
        general = 0;
        specific -= remainder;
      }
      ui.notifications.info(`投入溢出，已自动调整为：通用 ${general} / 专属 ${specific}。`);
    }

    const finalTotal = general + specific;
    if (finalTotal <= 0) return; // 调整后可能为0

    // === 4. 余额检查 ===
    const specificKey = this._getSpecificPoolKey();
    const actorGeneral = this.actor.system.cultivation.general;
    const actorSpecific = this.actor.system.cultivation[specificKey] || 0;

    if (actorGeneral < general) return ui.notifications.warn(`通用修为不足！需要 ${general}`);
    if (actorSpecific < specific) return ui.notifications.warn(`技艺修为不足！需要 ${specific}`);

    // === 5. 执行更新 ===
    // 更新目标篇章的数据
    targetChapter.xpInvested = currentInvested + finalTotal;

    // 初始化/更新成分池
    if (!targetChapter.sourceBreakdown) targetChapter.sourceBreakdown = { general: 0, specific: 0 };
    targetChapter.sourceBreakdown.general += general;
    targetChapter.sourceBreakdown.specific += specific;

    // 准备 Actor 更新数据
    const actorUpdates = {
      "system.cultivation.general": actorGeneral - general
    };
    if (specific > 0) {
      actorUpdates[`system.cultivation.${specificKey}`] = actorSpecific - specific;
    }

    // 并发提交
    await Promise.all([
      this.actor.update(actorUpdates),
      this.updateArtBookChapters(itemData.chapters)
    ]);

    ui.notifications.info(`${this.name} · ${chapterDerived.name} 研读进度 +${finalTotal} (通用:${general}, 专属:${specific})。`);
  }

  /**
   * 技艺书散功：从指定篇章回收修为
   * 逻辑对齐: refundMove (优先退还通用)
   * @param {String} chapterId - 篇章 ID
   * @param {Number|Object} amountOrAllocation - 回收数量或分配对象
   */
  async refundArt(chapterId, amountOrAllocation) {
    if (this.type !== "art_book") return;
    if (!this.actor) return;

    // === 1. 获取数据 ===
    const itemData = this.system.toObject();
    const chapterIndex = itemData.chapters.findIndex(c => c.id === chapterId);
    if (chapterIndex === -1) return ui.notifications.error("未找到指定篇章。");

    const targetChapter = itemData.chapters[chapterIndex];
    // 读取当前存量 (Component Check)
    const breakdown = targetChapter.sourceBreakdown || { general: 0, specific: 0 };

    // === 2. 参数归一化 ===
    let refundGeneral = 0;
    let refundSpecific = 0;
    let totalRefund = 0;

    // A. 自动模式
    if (typeof amountOrAllocation === "number" || typeof amountOrAllocation === "string") {
      totalRefund = parseInt(amountOrAllocation);
      if (isNaN(totalRefund) || totalRefund <= 0) return ui.notifications.warn("请输入有效数字。");

      // --- 核心逻辑：优先退通用 (LIFO) ---
      refundGeneral = Math.min(totalRefund, breakdown.general);
      refundSpecific = totalRefund - refundGeneral;

      // 如果通用不够退，才退专属
      if (refundSpecific > breakdown.specific) {
        refundSpecific = breakdown.specific;
        totalRefund = refundGeneral + refundSpecific;
      }
    }
    // B. 手动模式
    else {
      refundGeneral = parseInt(amountOrAllocation.general) || 0;
      refundSpecific = parseInt(amountOrAllocation.specific) || 0;
      totalRefund = refundGeneral + refundSpecific;

      if (refundGeneral > breakdown.general) return ui.notifications.warn("通用存量不足");
      if (refundSpecific > breakdown.specific) return ui.notifications.warn("专属存量不足");
    }

    if (totalRefund <= 0) return;

    // === 3. 执行更新 ===
    // 扣除篇章内数据
    targetChapter.xpInvested -= totalRefund;
    targetChapter.sourceBreakdown = {
      general: breakdown.general - refundGeneral,
      specific: breakdown.specific - refundSpecific
    };

    // 准备 Actor 返还数据
    const specificKey = this._getSpecificPoolKey(); // "arts"
    const actorUpdates = {
      "system.cultivation.general": this.actor.system.cultivation.general + refundGeneral
    };
    if (refundSpecific > 0) {
      const currentActorSpecific = this.actor.system.cultivation[specificKey] || 0;
      actorUpdates[`system.cultivation.${specificKey}`] = currentActorSpecific + refundSpecific;
    }

    await Promise.all([
      this.actor.update(actorUpdates),
      this.updateArtBookChapters(itemData.chapters)
    ]);

    ui.notifications.info(`${this.name} · ${targetChapter.name} 散功成功，返还 ${totalRefund} (通:${refundGeneral}/专:${refundSpecific})。`);
  }

  /* -------------------------------------------- */
  /*  核心战斗计算 (Core Combat Logic)            */
  /* -------------------------------------------- */

  /**
   * 计算招式的详细数值 (预览/结算通用)
   * @param {String} moveId - 招式 ID
   * @param {Object} options - 额外配置
   * @param {Number} options.overrideMorale - 强制指定使用的士气值(用于Roll时传递已消耗的值)
   * @param {Number} options.overrideType - 修改后的招式类型
   */
  calculateMoveDamage(moveId, options = {}) {
    // 1. 基础校验
    if (this.type !== "wuxue") return null;
    const actor = this.actor;
    if (!actor) return null;

    // 获取招式数据 (注意：读取的是 prepareDerivedData 后的 system.moves)
    const move = this.system.moves.find(m => m.id === moveId);
    if (!move) return null;

    // 2. 准备目标 (Target / Mock)
    // 已经不需要构建虚拟目标了，我们不再在这里使用目标

    // =====================================================
    //  核心计算流程
    // =====================================================
    // 获取有效类型 (优先使用传入的覆盖类型)
    const effectiveType = options.overrideType || move.type;

    // --- A. 招式自带基础 (Base + Growth) ---
    const lvl = Math.max(1, move.computedLevel || 1);
    const moveBaseDmg = (move.calculation.base || 0) + (move.calculation.growth || 0) * (lvl - 1);

    // 1. 架招：只看强度，不吃任何加成，不跑脚本
    if (effectiveType === "stance") {
      return {
        damage: Math.floor(moveBaseDmg),
        feint: 0, // 架招无虚招
        breakdown: `架招强度: ${Math.floor(moveBaseDmg)} (基础+成长)`,
        feintBreakdown: "",
        neigongBonus: "",
        cost: move.currentCost || { mp: 0, rage: 0, hp: 0 },
        isWeaponMatch: true // 架招默认匹配
      };
    }

    // =====================================================
    // 提前武器匹配判定 (仅用于伤害计算：武器基础伤害与武器等级增伤；
    // 虚招值已改为直接读取武器等级，不再要求装备匹配武器)
    // =====================================================
    let isWeaponMatch = false; // 标记：是否满足武器条件
    if (actor.itemTypes.weapon && move.weaponType && move.weaponType !== 'none') {
      const weapon = actor.itemTypes.weapon.find(w =>
        w.system.equipped === true &&
        w.system.type === move.weaponType
      );
      if (weapon) {
        isWeaponMatch = true;
      }
    }

    // =====================================================
    // 提前虚招值计算
    // =====================================================
    let feintVal = 0;
    let feintBreakdown = "";

    if (effectiveType === 'feint') {
      let base = move.baseFeint || 0; // DataModel 算好的基础值

      // 如果变成了虚招，但原数据里没有基础值 (说明是半路改的)，现场补算
      if (base === 0 && move.type !== 'feint') {
        const tier = move.tier ?? this.system.tier ?? 1;
        // 系数公式：人级2，地级3，天级4
        const feintCoef = (tier === 3) ? 4 : (tier === 2 ? 3 : 2);
        const lvlFeint = Math.max(1, move.computedLevel || 1);
        base = lvlFeint * feintCoef;
      }

      // 武器等级加成 (虚招吃武器等级加成；不要求装备匹配武器，直接读取该招式武器类型的等级)
      let wRankVal = 0;
      if (move.weaponType && actor.system.combat?.weaponRanks) {
        wRankVal = actor.system.combat.weaponRanks[move.weaponType]?.total || 0;
      }

      const actorBonus = actor.system.combat.xuzhaoTotal || 0;
      feintVal = base + wRankVal + actorBonus;

      // 生成提示文本
      feintBreakdown = `${game.i18n.localize("XJZL.Wuxue.Moves.BaseFeint")} ${base} + ${game.i18n.localize("XJZL.Combat.WeaponRanks")} ${wRankVal} + ${game.i18n.localize("XJZL.Combat.XuZhao")} ${actorBonus}`;
    }

    // 2. 无系数气招 (纯脚本)：直接归零，不跑计算流程
    // 判定条件：是气招 且 没有配置属性加成 (Scalings)
    // 先去掉气招的条件，无系数的应该都不吃加成
    const hasScalings = move.calculation.scalings && move.calculation.scalings.length > 0;
    if (!hasScalings) {
      // 2.1 动态固定值 (isFixed = true) -> 仅运行招式自身的 CALC 脚本获取数值
      if (move.calculation.isFixed) {
        const calcOutput = {
          damage: Math.floor(moveBaseDmg),
          feint: feintVal,
          bonusDesc: [],
          feintBonusDesc: []
        };

        // 仅提取该招式自带的 CALC 脚本，隔绝外界(内功/装备)的所有脚本
        if (move.scripts && move.scripts.length > 0) {
          const localScripts = move.scripts
            .filter(s => s.trigger === SCRIPT_TRIGGERS.CALC && s.active)
            .map(s => ({
              script: s.script,
              label: s.label,
              source: this,
              contextData: move
            }));

          if (localScripts.length > 0) {
            const context = {
              move: move,
              item: this,
              baseData: { base: moveBaseDmg, weapon: 0, level: lvl, isWeaponMatch: true },
              output: calcOutput
            };

            // 复用 Actor 的基础沙盒构建，直接调用内部同步执行器
            const sandbox = actor._createScriptSandbox(SCRIPT_TRIGGERS.CALC, context);

            actor._runScriptsSync(localScripts, sandbox);
          }
        }

        let breakdownText = `固定数值（不享受其他加成）: ${Math.floor(calcOutput.damage)}`;
        if (calcOutput.bonusDesc.length > 0) {
          breakdownText += `\n` + calcOutput.bonusDesc.map(d => `   └ ${d}`).join(`\n`);
        }
        // 避免非虚招也显示虚招值
        if (effectiveType !== 'feint') {
          calcOutput.feint = 0;
          feintBreakdown = "";
        } else {
          if (!feintBreakdown) {
            feintBreakdown = `基础虚招: ${feintVal}`;
          }
          const scriptFeintBonus = calcOutput.feint - feintVal;
          const hasFeintScriptChange = scriptFeintBonus !== 0;
          const hasFeintScriptDesc = calcOutput.feintBonusDesc && calcOutput.feintBonusDesc.length > 0;

          if (hasFeintScriptChange || hasFeintScriptDesc) {
            const sign = scriptFeintBonus > 0 ? "+" : "";
            feintBreakdown += `\n${sign} 特效修正: ${scriptFeintBonus}`;

            if (hasFeintScriptDesc) {
              calcOutput.feintBonusDesc.forEach(desc => {
                feintBreakdown += `\n   └ ${desc}`;
              });
            } else {
              feintBreakdown += ` (计算/被动特效)`;
            }
          }
        }

        return {
          damage: Math.floor(calcOutput.damage),
          feint: Math.floor(calcOutput.feint),
          breakdown: breakdownText,
          feintBreakdown: feintBreakdown,
          neigongBonus: "",
          cost: move.currentCost || { mp: 0, rage: 0, hp: 0 },
          isWeaponMatch: true
        };
      }

      // 2.2 纯固定值 (isFixed = false/undefined) -> 维持老逻辑，直接返回
      return {
        damage: Math.floor(moveBaseDmg),
        feint: feintVal,
        breakdown: "造成固定值或者不造成伤害，不享受一切通用加成", // 清晰的提示
        feintBreakdown: feintBreakdown,
        neigongBonus: "",
        cost: move.currentCost || { mp: 0, rage: 0, hp: 0 },
        isWeaponMatch: true
      };
    }

    // --- B. 武器基础伤害 (Weapon Item) & 装备判定 ---
    let weaponDmg = 0;
    // isWeaponMatch 已经在上方算过了，这里直接用
    if (isWeaponMatch && actor.itemTypes.weapon) {
      const weapon = actor.itemTypes.weapon.find(w =>
        w.system.equipped === true &&
        w.system.type === move.weaponType
      );
      if (weapon) {
        weaponDmg = weapon.system.damage || 0;
      }
    }

    // --- C. 内功系数加成 ---
    // getNeigongDamageBonus 定义在 Actor DataModel 中
    const neigongBonusRatio = actor.system.getNeigongDamageBonus ? actor.system.getNeigongDamageBonus(move.element) : 0;

    // --- D. 属性加成 (Scalings) ---
    let attrBonus = 0;
    if (move.calculation.scalings) {
      for (const scale of move.calculation.scalings) {
        const propVal = foundry.utils.getProperty(actor.system.stats, `${scale.prop}.total`) || 0;
        // 规则：内功加成直接加在属性系数上
        const finalRatio = (scale.ratio || 0) + neigongBonusRatio;
        attrBonus += propVal * finalRatio;
      }
    }

    // ============================================
    // 消除浮点数精度误差
    // 乘以 10000 再除以 10000，相当于保留4位小数的精度并四舍五入
    // 这会将 1.9999999998 修正回 2
    // ============================================
    attrBonus = Math.round(attrBonus * 10000) / 10000;

    // --- E. 固定增伤 (Flat Bonuses from Actor) ---
    let flatBonus = 0;
    if (actor.system.combat?.damages) {
      flatBonus += (actor.system.combat.damages.global?.total || 0);
      flatBonus += (actor.system.combat.damages.skill?.total || 0);
      if (move.weaponType && move.weaponType !== 'none') {
        flatBonus += (actor.system.combat.damages.weapon?.total || 0); // 武器类伤害加成
      }
      // 特定武器类型伤害修正
      if (move.weaponType && actor.system.combat.damages.weaponTypes) {
        const typeBonus = actor.system.combat.damages.weaponTypes[move.weaponType]?.total || 0;
        flatBonus += typeBonus;
      }
      if (move.element && move.element !== "none") {
        flatBonus += (actor.system.combat.damages[move.element]?.total || 0);
      }
      //新增了内功伤害和外功伤害的加成
      if (move.damageType && move.damageType === "neigong") {
        flatBonus += (actor.system.combat.damages.neigong?.total || 0);
      }
      if (move.damageType && move.damageType === "waigong") {
        flatBonus += (actor.system.combat.damages.waigong?.total || 0);
      }
    }

    // 武器等级增伤 (只有在武器匹配时生效)
    let weaponDmgBonus = 0;
    if (isWeaponMatch && move.weaponType && actor.system.combat?.weaponRanks) {
      const rankObj = actor.system.combat.weaponRanks[move.weaponType];
      if (rankObj) {
        const rank = rankObj.total || 0;
        let rankDmg = 0;
        if (rank <= 4) rankDmg = rank * 1;
        else if (rank <= 8) rankDmg = rank * 2;
        else rankDmg = rank * 3;
        weaponDmgBonus += rankDmg;
      }
    }

    // 士气增伤逻辑
    // 逻辑：如果 options 里传了 overrideMorale，就用传进来的(Roll阶段)
    // 否则读取 Actor 当前的士气(Preview阶段)
    let moraleBonus = 0;
    // 只有 武学(wuxue) 且 非普攻(basic) 非气招(qi) 非架招(stance) 才享受
    // 注意：趁虚而入虽然也是 basic 类型，但它是通过 rollBasicAttack 调用的，不走这里，所以这里不用管
    const isExcluded = ["basic", "qi", "stance"].includes(effectiveType);

    if (!isExcluded && actor.system.resources.morale) {
      if (options.overrideMorale !== undefined) {
        moraleBonus = options.overrideMorale;
      } else {
        moraleBonus = actor.system.resources.morale.value || 0;
      }
      flatBonus += moraleBonus;
    }

    // --- F. 初步汇总 (Pre-Script) ---
    let preScriptDmg = Math.floor(moveBaseDmg + weaponDmg + attrBonus + flatBonus + weaponDmgBonus);
    let scriptDmgBonus = 0;
    let scriptFeintBonus = 0;

    // ==========================================================
    // G. 执行 CALC 阶段脚本 (Script Execution)
    // ==========================================================
    // 替换了旧的 move.script 逻辑，现在统一调用 actor.runScripts
    // 1. 准备可变输出对象 (Output)
    // 脚本通过修改这个对象来影响最终结果
    const calcOutput = {
      damage: preScriptDmg, // 初始伤害
      feint: feintVal,      // 初始虚招
      bonusDesc: [],         // 允许脚本添加额外的描述文本
      feintBonusDesc: [],    // 虚招的额外的描述文本
    };

    // 2. 准备上下文 (Context)
    const context = {
      move: move,
      item: this,        //让脚本知道是用什么物品在算伤害
      // 传入基础数值供参考 (只读)
      baseData: {
        base: moveBaseDmg,
        weapon: weaponDmg,
        level: lvl,
        isWeaponMatch: isWeaponMatch
      },
      // 传入输出对象 (可写)
      output: calcOutput
    };

    // 3. 运行脚本 (同步)
    // 注意：这里把 move 作为 contextItem 传入而不是this，以便 collectScripts 能找到招式自身的脚本
    // 因为对于武学来说，脚本是挂在招式(move)上的，不是挂在物品(this)上的
    actor.runScripts(SCRIPT_TRIGGERS.CALC, context, move);

    // 4. 读取结果
    const finalDamage = Math.floor(calcOutput.damage);
    let finalFeint = Math.floor(calcOutput.feint);
    // 避免非虚招也显示虚招值
    if (effectiveType !== 'feint') {
      finalFeint = 0;
    }

    // 计算脚本带来的差值 (用于显示 Breakdown)
    scriptDmgBonus = finalDamage - preScriptDmg;
    scriptFeintBonus = finalFeint - feintVal;

    // --- H. 生成显示数据 (Breakdown) ---
    let breakdownText = `招式本身伤害: ${moveBaseDmg}\n`;
    breakdownText += `+ 武器伤害: ${weaponDmg}\n`;
    breakdownText += `+ 武器等级增伤: ${weaponDmgBonus}\n`;
    breakdownText += `+ 属性增伤: ${Math.floor(attrBonus)}\n`;
    if (moraleBonus > 0) {
      breakdownText += `+ 士气增伤: ${moraleBonus}\n`;
    }
    breakdownText += `+ 其他增伤: ${flatBonus - moraleBonus}\n`;

    const hasScriptChange = scriptDmgBonus !== 0;
    const hasScriptDesc = calcOutput.bonusDesc && calcOutput.bonusDesc.length > 0;

    if (hasScriptChange || hasScriptDesc) {
      const sign = scriptDmgBonus > 0 ? "+" : "";
      // 显示总的数值变化
      breakdownText += `${sign} 特效修正: ${scriptDmgBonus}`;

      // 如果有详细描述，遍历显示
      if (hasScriptDesc) {
        breakdownText += `\n`; // 换行开始列出详情
        calcOutput.bonusDesc.forEach(desc => {
          // 使用缩进符号 (└) 让层级更清晰
          breakdownText += `   └ ${desc}\n`;
        });
      } else {
        // 如果没有描述但有数值变化，保留原来的通用提示
        breakdownText += ` (计算/被动特效)\n`;
      }
    }
    // 避免非虚招也显示虚招值
    if (effectiveType !== 'feint') {
      feintBreakdown = "";
    } else {
      if (!feintBreakdown) {
        feintBreakdown = `基础虚招: ${feintVal}`;
      }
      const hasFeintScriptChange = scriptFeintBonus !== 0;
      const hasFeintScriptDesc = calcOutput.feintBonusDesc && calcOutput.feintBonusDesc.length > 0;

      if (hasFeintScriptChange || hasFeintScriptDesc) {
        const sign = scriptFeintBonus > 0 ? "+" : "";
        feintBreakdown += `\n${sign} 特效修正: ${scriptFeintBonus}`;

        if (hasFeintScriptDesc) {
          calcOutput.feintBonusDesc.forEach(desc => {
            feintBreakdown += `\n   └ ${desc}`;
          });
        } else {
          feintBreakdown += ` (计算/被动特效)`;
        }
      }
    }

    // 未匹配武器只影响伤害(武器基础伤害与等级增伤)；虚招值已直接读取武器等级，不再追加该提示
    if (!isWeaponMatch && move.weaponType && move.weaponType !== 'none') {
      breakdownText += `\n(⚠️ 未装备匹配武器)`;
    }

    // 返回结果包
    return {
      damage: finalDamage,
      feint: finalFeint,
      breakdown: breakdownText,
      feintBreakdown: feintBreakdown,
      neigongBonus: neigongBonusRatio > 0 ? `+${(neigongBonusRatio).toFixed(1)}系数` : "",
      cost: move.currentCost || { mp: 0, rage: 0, hp: 0 },
      // 把是否匹配武器也传出去，方便做 UI 变灰处理
      isWeaponMatch: isWeaponMatch
    };
  }

  /* -------------------------------------------- */
  /*  Roll: 核心招式执行                           */
  /* -------------------------------------------- */

  /**
   * 步骤 0: 动态配置弹窗
   * 根据招式类型显示不同的输入框
   */
  async _promptRollConfiguration(move, effectiveMode = "attack", options = {}) {
    if (move.type === "stance") return {};

    const formId = `roll-config-${foundry.utils.randomID()}`;

    // 1. 准备初始状态
    const isHeal = effectiveMode === "heal";
    const isAttack = effectiveMode === "attack";
    const initialConfig = options.initialConfig ?? {};
    const currentDamageType = initialConfig.overrideDamageType || move.damageType || "waigong";
    const moveActionType = move.actionType || "buff";
    const defaultCastAction = options.defaultCastAction ?? normalizeCastAction(move.actionCost, "major");
    const initialCastAction = options.initialCastAction
      ? normalizeCastAction(options.initialCastAction, defaultCastAction)
      : defaultCastAction;

    const isPureBuffQi = move.type === "qi" && moveActionType === "buff";

    // 初始显隐逻辑：生效模式为 attack 且非反击、伤害类型为内/外功时显示命中区；纯 Buff 气招仅保留招式类型、施展动作与无消耗出招；
    // 纯 Buff/治疗气招只初始隐藏暴击区，canCrit 默认勾选仍由非反击 + 非反应动作决定，以便临时切为实招/虚招时保留正确默认值。
    const needsAttack = isAttack && (move.type !== "counter") && ["waigong", "neigong"].includes(currentDamageType);
    const needsDamage = !isPureBuffQi && (isHeal || isAttack);
    const showCritSection = isAttack && (move.type !== "counter");
    const canCrit = (move.type !== "counter") && (initialCastAction !== "reaction");

    // 准备下拉框选项
    const moveTypes = {
      real: "实招",
      feint: "虚招",
      counter: "反击",
      qi: "气招"
    };

    // 过滤掉不需要显示的伤害类型(如果需要)或者直接使用全局配置
    const damageTypes = XJZL.damageTypes;

    const context = {
      formId: formId,
      // 下拉框数据
      moveTypes: moveTypes,
      damageTypes: damageTypes,
      currentMoveType: initialConfig.overrideMoveType || move.type,
      currentDamageType: currentDamageType,
      actionType: moveActionType,
      // 施展动作
      showCastAction: true,
      castActionChoices: getCastActionChoices(defaultCastAction),
      currentCastAction: initialConfig.castAction || initialCastAction,
      bonusAttack: initialConfig.bonusAttack ?? 0,
      bonusFeint: initialConfig.bonusFeint ?? 0,
      bonusDamage: initialConfig.bonusDamage ?? 0,
      manualAttackLevel: initialConfig.manualAttackLevel ?? 0,
      manualFeintLevel: initialConfig.manualFeintLevel ?? 0,
      manualCritMod: initialConfig.manualCritMod ?? 0,
      alwaysHit: initialConfig.alwaysHit === true,
      isFree: initialConfig.isFree === true,
      isDesperate: initialConfig.isDesperate === true,
      // 初始状态控制 (用于 Handlebars 里的 display: none)
      hideDamageType: isPureBuffQi,
      hideDesperate: isPureBuffQi,
      needsAttack: needsAttack,
      isFeint: move.type === "feint",
      needsDamage: needsDamage,
      isHeal: isHeal,
      showCritSection: showCritSection,
      canCrit: initialConfig.canCrit ?? canCrit
    };

    const content = await renderTemplate("systems/xjzl-system/templates/apps/roll-config.hbs", context);

    return foundry.applications.api.DialogV2.wait({
      modal: Boolean(options.initialConfig),
      window: { title: `施展: ${move.name}`, icon: isHeal ? "fas fa-heart" : "fas fa-dice" },
      content: content,

      render: (event, dialog) => {
        options.onDialog?.(dialog);
        const root = document.getElementById(formId);
        if (!root) return;

        // --- 动态显隐逻辑 ---
        const refreshUI = () => {
          const mType = root.querySelector('[name="overrideMoveType"]').value;
          const dType = root.querySelector('[name="overrideDamageType"]').value;
          const isQi = mType === "qi";
          const isPureBuff = isQi && moveActionType === "buff";
          const isHealMode = isQi && moveActionType === "heal";
          const isEffectiveAttack = !isPureBuff && !isHealMode;

          // 辅助函数：强制设置显示/隐藏，防止 CSS !important 干扰
          const setVisible = (el, isVisible, displayType = "block") => {
            if (!el) return;
            if (isVisible) {
              el.style.removeProperty("display"); // 先移除，尝试恢复默认
              el.style.setProperty("display", displayType, "important"); // 强制显示
            } else {
              el.style.setProperty("display", "none", "important"); // 强制隐藏
            }
          };

          // 0. 伤害类型字段: 纯 Buff 气招隐藏
          const damageTypeField = root.querySelector('[data-field="damageType"]');
          setVisible(damageTypeField, !isPureBuff, "block");

          // 1. 虚招板块: 只有类型是 feint 才显示
          const feintSection = root.querySelector('[data-section="feint"]');
          setVisible(feintSection, mType === "feint", "block");

          // 2. 攻击板块: 生效模式为攻击、非反击且为外功/内功才显示（包含攻击型气招）
          const needsAtk = isEffectiveAttack && (mType !== "counter") && ["waigong", "neigong"].includes(dType);
          const atkSection = root.querySelector('[data-section="attack"]');
          setVisible(atkSection, needsAtk, "block");

          // 3. 伤害板块: 纯 Buff 气招隐藏
          const dmgSection = root.querySelector('[data-section="damage"]');
          setVisible(dmgSection, !isPureBuff, "block");

          // 4. 暴击板块: 仅攻击生效模式且非反击可配置暴击
          const critSection = root.querySelector('[data-section="crit"]');
          setVisible(critSection, isEffectiveAttack && (mType !== "counter"), "flex");

          // 5. 濒死一击: 纯 Buff 气招隐藏
          const desperateSection = root.querySelector('[data-section="desperate"]');
          setVisible(desperateSection, !isPureBuff, "block");
        };

        // 绑定 Change 事件
        root.querySelector('[name="overrideMoveType"]').addEventListener("change", refreshUI);
        root.querySelector('[name="overrideDamageType"]').addEventListener("change", refreshUI);

        // 施展动作切入/切出 reaction 时自动取消/恢复 canCrit，尊重玩家后续手动勾选
        const castActionSelect = root.querySelector('[name="castAction"]');
        if (castActionSelect) {
          let prevAction = castActionSelect.value;
          castActionSelect.addEventListener("change", () => {
            const nextAction = castActionSelect.value;
            const canCritInput = root.querySelector('[name="canCrit"]');
            if (canCritInput) {
              if (nextAction === "reaction" && prevAction !== "reaction") {
                canCritInput.checked = false;
              } else if (prevAction === "reaction" && nextAction !== "reaction") {
                canCritInput.checked = true;
              }
            }
            prevAction = nextAction;
          });
        }
        // -------------------------
        refreshUI();
        // 点击计数器事件委托
        root.addEventListener("click", (event) => {
          const btn = event.target.closest("button[data-action]");
          if (!btn) return;
          event.preventDefault();
          const action = btn.dataset.action;
          const targetName = btn.dataset.target;
          const input = root.querySelector(`input[name="${targetName}"]`);
          if (!input) return;
          let val = parseInt(input.value) || 0;
          if (action === "increase") val++;
          else if (action === "decrease") val--;
          input.value = val;
        });
      },

      buttons: [{
        action: "ok",
        label: options.initialConfig ? game.i18n.localize("XJZL.TargetSelection.SaveAndAim") : "执行",
        icon: "fas fa-check",
        default: true,
        callback: (event, button, dialog) => {
          const root = document.getElementById(formId);
          if (!root) return {};

          const getVal = (name) => {
            const el = root.querySelector(`[name="${name}"]`);
            if (!el) return 0;
            if (el.type === "checkbox") return el.checked;
            return el.value; // select 也是 value
          };

          return {
            // 获取覆写的值
            overrideMoveType: getVal("overrideMoveType"),
            overrideDamageType: getVal("overrideDamageType"),
            castAction: getVal("castAction"),

            bonusAttack: parseInt(getVal("bonusAttack")) || 0,
            bonusFeint: parseInt(getVal("bonusFeint")) || 0,
            bonusDamage: parseInt(getVal("bonusDamage")) || 0,
            canCrit: getVal("canCrit") !== false,
            manualCritMod: parseInt(getVal("manualCritMod")) || 0,
            manualAttackLevel: parseInt(getVal("manualAttackLevel")) || 0,
            manualFeintLevel: parseInt(getVal("manualFeintLevel")) || 0,
            isFree: getVal("isFree") === true,
            isDesperate: getVal("isDesperate") === true,
            alwaysHit: getVal("alwaysHit") === true
          };
        }
      }],
      rejectClose: false,
      close: () => null
    });
  }

  /**
   * 执行招式 (Roll)
   * @param {String} moveId - 招式 ID
   * @param {Object} options - 额外配置 (如 targets, skipDialog 等)
   */
  async roll(moveId, options = {}) {
    // 0. 防连点/重入锁 (UI 层面防止重复点击导致资源连扣)
    // 这里的 _rolling 只是一个临时标记，不需要存入数据库
    if (this._rolling) return;
    this._rolling = true;
    const actor = this.actor;
    let committedCostRefund = null;
    let castId = null;
    let castCardCreated = false;

    try {
      //  基础校验
      if (this.type !== "wuxue") return;
      if (!actor) {
        ui.notifications.warn("该武学不在角色身上。");
        return;
      }

      const originalMove = this.system.moves.find(m => m.id === moveId);
      if (!originalMove) { ui.notifications.error("未找到招式数据。"); return; }

      // 浅拷贝 move 对象
      // 避免因为修改 move.type 而污染 Actor 身上存储的原始数据
      // 我们在这个函数生命周期内使用的是这个副本
      const move = { ...originalMove };

      // =====================================================
      // 0. 确定生效模式 (Effective Mode)
      // =====================================================
      // 预计算 effectiveMode 仅为了传给弹窗做初始显示
      // (后面应用了 override 之后会重新判断一次逻辑)
      let initialEffectiveMode = "attack";
      if (move.type === "stance") initialEffectiveMode = "buff";
      else if (move.type === "qi") {
        const at = move.actionType || "buff";
        if (at === "heal") initialEffectiveMode = "heal";
        else if (at === "attack") initialEffectiveMode = "attack";
        else initialEffectiveMode = "buff"; //兜底
      }

      // 解析招式默认动作与预选动作（严禁覆写 move.actionCost）
      const defaultCastAction = normalizeCastAction(originalMove.actionCost, "major");
      const initialCastAction = options.castAction
        ? normalizeCastAction(options.castAction, defaultCastAction)
        : defaultCastAction;

      // === 玩家配置弹窗 (Dialog) ===
      let config = {
        bonusAttack: 0,
        bonusFeint: 0,
        bonusDamage: 0,
        canCrit: true,
        manualAttackLevel: 0,
        manualFeintLevel: 0,
        manualCritMod: 0,
        isFree: false,
        isDesperate: false,
        alwaysHit: false,
        castAction: initialCastAction
      };
      // 纯 Buff 气招改走精简配置弹窗，架招保持不弹窗
      const needsDialog = move.type !== "stance";
      const targetMode = getTargetSelectionMode(options, move);
      const configureDuringTargeting = !options.skipDialog && needsDialog && targetMode === "interactive";

      if (!options.skipDialog && needsDialog && !configureDuringTargeting) {
        const dialogResult = await this._promptRollConfiguration(move, initialEffectiveMode, {
          defaultCastAction,
          initialCastAction
        });
        if (!dialogResult) return;
        config = dialogResult;

        // 应用配置覆写
        // 如果弹窗返回了新的类型，覆盖当前副本的属性
        if (config.overrideMoveType) move.type = config.overrideMoveType;
        if (config.overrideDamageType) move.damageType = config.overrideDamageType;
      } else {
        config.canCrit = (move.type !== "counter") && (initialCastAction !== "reaction");
      }

      // 预览和最终扣费共用减耗规则；真正出招时重新读取状态，再交给 preAttack 调整。
      const getCost = () => {
        const s = actor.xjzlStatuses || {};
        const costs = move.currentCost; // { mp: 10, rage: 0, hp: 0 }
        const costReductions = actor.system.combat.costs; // { mp: {total: 5}, rage: ... }
        // 获取内力消耗额外倍率 (默认为0。1层=1, 2层=2)
        const mpMultiplier = 1 + (s.mpCostMultiplier || 0);

        let finalCost = {
          // 先减耗，再乘倍率，防止出现负数
          mp: Math.max(0, Math.floor((costs.mp - (costReductions?.neili?.total || 0)) * mpMultiplier)),
          rage: Math.max(0, costs.rage - (costReductions?.rage?.total || 0)),
          hp: costs.hp // 气血通常不享受减耗
        };

        // --- 处理绝招特化减耗 (至少1) ---
        let finalRageCost = finalCost.rage;
        if (move.isUltimate && finalRageCost > 0) {
          const ultDiscount = costReductions?.ultimateRageDiscount?.total || 0;
          if (ultDiscount > 0) {
            // 绝招特化减免，下限保底为 1
            finalRageCost = Math.max(1, finalRageCost - ultDiscount);
          }
        }
        finalCost.rage = finalRageCost;

        if (config.isFree) {
          finalCost = { mp: 0, rage: 0, hp: 0 };
        }
        return finalCost;
      };
      let preview;
      const settings = () => {
        // 只在初次展示和配置变化时算面板，选人和悬停不会反复调用 calc。
        const cost = getCost();
        const resources = actor.system.resources;
        cost.morale = move.type !== "qi" && !config.isFree ? resources.morale.value : 0;
        const extra = config.isDesperate ? Math.max(0, resources.mp.value - cost.mp) : 0;
        cost.mp += extra;
        preview ??= this.calculateMoveDamage(moveId, { overrideType: move.type, overrideMorale: cost.morale }) || {};
        const mode = move.type === "qi" ? move.actionType || "buff" : "attack";
        const attack = mode === "attack" && move.type !== "counter";
        const damageType = move.damageType || "waigong";
        const needsHit = attack && ["waigong", "neigong"].includes(damageType);
        const values = {};
        if (needsHit) {
          const combat = actor.system.combat;
          values.hitTotal = (damageType === "waigong" ? combat.hitWaigongTotal : combat.hitNeigongTotal)
            + config.bonusAttack + (actor.getWeaponStyleHitBonus?.(move.weaponType, move.weaponSubtype, move.type) ?? 0);
        }
        if (mode !== "buff") values[mode === "heal" ? "heal" : "damage"] = preview.damage + config.bonusDamage + extra;
        if (move.type === "feint") values.feintValue = preview.feint + config.bonusFeint;
        const choices = getCastActionChoices(defaultCastAction);
        return {
          type: move.type, values, cost, choices,
          config: { ...config, damageType: mode === "attack" ? move.damageType || "waigong" : null,
            bonusAttack: needsHit ? config.bonusAttack : null, canCrit: needsHit ? config.canCrit : null },
          changeAction(action) {
            if (!Object.hasOwn(choices, action)) return;
            if (action === "reaction" || config.castAction === "reaction") config.canCrit = action !== "reaction";
            config.castAction = action;
          }
        };
      };

      // 人工瞄准期间按需打开同一配置表单，保持其余入口原有的弹窗时序。
      const resolveTargets = () => TargetManager.resolveActionTargets({
        actor,
        move,
        options,
        deferSync: configureDuringTargeting,
        display: {
          settings: configureDuringTargeting ? settings : null,
          name: move.name,
          range: move.range,
          targetInfo: move.targetInfo,
          description: move.description
        },
        onConfigure: configureDuringTargeting ? async (_snapshot, { setEditor } = {}) => {
          const dialogResult = await this._promptRollConfiguration(move, initialEffectiveMode, {
            defaultCastAction,
            initialCastAction,
            initialConfig: config,
            onDialog: setEditor
          });
          if (!dialogResult) return null;
          config = dialogResult;
          preview = null;
          if (config.overrideMoveType) move.type = config.overrideMoveType;
          if (config.overrideDamageType) move.damageType = config.overrideDamageType;
          return {
            name: move.name,
            range: move.range,
            targetInfo: move.targetInfo,
            description: move.description
          };
        } : null
      });
      // 只有瞄准中可改类型的入口需要提前启动，其余入口保持原先的阻断和 Hook 顺序。
      const selection = configureDuringTargeting ? await resolveTargets() : null;
      if (configureDuringTargeting && !selection) return;

      const effectiveCastAction = normalizeCastAction(config.castAction, initialCastAction);
      const isCastActionOverridden = Boolean(
        effectiveCastAction && defaultCastAction && effectiveCastAction !== defaultCastAction
      );
      const castActionLabel = getCastActionLabel(effectiveCastAction);

      // 重新定义 damageType，确保后续逻辑使用的是覆写后的值
      const damageType = move.damageType || "waigong";

      // =====================================================
      // 0.5 重新确定生效模式 (Effective Mode) - 基于覆写后的 move.type
      // =====================================================
      let effectiveMode = "attack";

      if (move.type === "stance") {
        effectiveMode = "buff";
      }
      else if (move.type === "qi") {
        const at = move.actionType || "buff";
        if (at === "heal") effectiveMode = "heal";
        else if (at === "attack") effectiveMode = "attack";
        else effectiveMode = "buff";
      }

      // =====================================================
      // 1. 状态阻断检查 (Status Check)
      // =====================================================
      const s = actor.xjzlStatuses || {};

      // 硬控：晕眩
      if (s.stun) return ui.notifications.warn(`${actor.name} 无法行动！`);

      // 沉默：无法施展任何招式
      if (s.silence) {
        return ui.notifications.warn(`${actor.name} 无法施展任何招式！`);
      }

      // 缴械：只能用徒手
      if (s.forceUnarmed && move.weaponType !== "unarmed") {
        return ui.notifications.warn(`${actor.name} 被缴械，只能使用徒手招式！`);
      }

      // 类型封锁
      if (s.blockShiZhao && move.type === "real" && !move.isUltimate) return ui.notifications.warn("无法施展实招！");
      if (s.blockXuZhao && move.type === "feint" && !move.isUltimate) return ui.notifications.warn("无法施展虚招！");
      if (s.blockQiZhao && move.type === "qi" && !move.isUltimate) return ui.notifications.warn("无法施展气招！");
      if (s.blockCounter && move.type === "counter" && !move.isUltimate) return ui.notifications.warn("无法施展反击！");
      if (s.blockStance && move.type === "stance" && !move.isUltimate) return ui.notifications.warn("无法开启架招！");
      if (s.blockUltimate && move.isUltimate) return ui.notifications.warn("无法施展绝招！");

      // 插入 Hook：允许模组在招式执行前进行干预 (例如：定身状态下无法攻击)
      // 如果 Hook 返回 false，则流程中止
      if (Hooks.call("xjzl.preRollMove", this, move, options, actor) === false) return;

      const targetResolution = selection ?? await resolveTargets();
      if (!targetResolution) return;
      const targets = targetResolution.targets;
      const targetSelectionResolved = targetResolution.resolved === true;
      if (configureDuringTargeting) await TargetManager.syncTargets(targets);

      // =====================================================
      // 3. 资源消耗检查 (Resource Check)
      // =====================================================
      // 计算实际消耗 (原消耗 - 减耗属性)
      // 注意：减耗不能把消耗减成负数
      // 应该放在执行出招脚本前面，资源不足直接出招失败了
      const finalCost = getCost();

      // =====================================================
      // 资源消耗前置干预 (Trigger: PRE_ATTACK)
      // 允许脚本在正式扣除资源前，修改 finalCost 对象
      // =====================================================
      // 单次出招稳定标识：贯穿 preAttack → attack → check → 聊天卡 → preDamage/hit/hit_once。
      // 多目标共享同一次出招记录，重复出招及乱序结算互不串值。
      castId = foundry.utils.randomID();

      const preAttackContext = {
        move: move,
        item: this,
        attacker: actor,
        costConfig: finalCost, // 传入引用，脚本内修改 args.costConfig 即可生效
        // 攻击侧数值修正资格声明点：默认 true；确需固定后果的招式在自身 preAttack 脚本中
        // 写 args.allowDamageModifiers = false，核心在该阶段结束后固定此布尔值并只读透传。
        allowDamageModifiers: true,
        // 允许出招前的用户选择随本次攻击卡传递到后续阶段。
        // 这是每次出招独立的临时容器，不写入 Actor，避免多张待结算卡片互相污染。
        scriptFlags: {},
        abort: false,
        abortReason: ""
      };

      // 异步执行
      injectCastActionArgs(preAttackContext, effectiveCastAction);
      injectCastIdArg(preAttackContext, castId);
      await actor.runScripts(SCRIPT_TRIGGERS.PRE_ATTACK, preAttackContext, move);
      if (preAttackContext.abort) {
        if (preAttackContext.abortReason) ui.notifications.warn(preAttackContext.abortReason);
        return;
      }
      // preAttack 结束后核心固定本次动作的资格布尔值：不按系数/伤害自动判定，
      // 之后 attack/卡片/preDamage 均以此为唯一来源，脚本改写不能解除限制或污染卡片。
      // 声明仅接纳本招式自身脚本：外部来源（AE/背景注入）对该字段的改写已由执行器逐段还原。
      const allowDamageModifiers = preAttackContext.allowDamageModifiers !== false;
      // PRE_ATTACK 允许脚本异步改变状态；攻击上下文的初始等级应读取脚本执行后的状态。
      const postPreAttackStatuses = actor.xjzlStatuses || {};
      // =====================================================

      // 检查余额 (这里改为 throw Error 以便跳出 try 块并由 catch 统一处理，或者你也可以保留 return)
      if (actor.system.resources.mp.value < finalCost.mp) {
        ui.notifications.warn("内力不足！");
        return;
      }
      // 仅当招式确实消耗怒气时，才判断怒气是否足够。
      // 怒气可能因"借贷"机制为负（如千道万法无岁月的 -10），此时不消耗怒气的招式应正常施展。
      if (finalCost.rage > 0 && actor.system.resources.rage.value < finalCost.rage) {
        ui.notifications.warn("怒气不足！");
        return;
      }
      // 仅当招式确实消耗气血时，才判断气血是否足够 (防止自杀)。
      // 如果消耗为0，则哪怕在濒死(气血=0)状态下也允许出招。
      if (finalCost.hp > 0 && actor.system.resources.hp.value <= finalCost.hp) {
        ui.notifications.warn("气血不足，无法施展！");
        return;
      }

      // 士气消耗计算
      // 只要不是 普攻/气招/架招，且没有开启无消耗，就全额消耗士气
      let moraleSpent = 0;
      const isExcludedMorale = ["basic", "qi", "stance"].includes(move.type);

      if (!isExcludedMorale && !config.isFree) {
        moraleSpent = actor.system.resources.morale.value || 0;
      }

      // 变量：用于存储濒死一击额外消耗的内力（即增加的伤害）
      let desperateBonus = 0;

      //扣除资源
      const resourceUpdates = {};
      let newMp = actor.system.resources.mp.value - finalCost.mp; // 暂存新值，稍后统一处理濒死
      if (finalCost.mp > 0) resourceUpdates["system.resources.mp.value"] = actor.system.resources.mp.value - finalCost.mp;
      if (finalCost.rage > 0) resourceUpdates["system.resources.rage.value"] = actor.system.resources.rage.value - finalCost.rage;
      if (finalCost.hp > 0) resourceUpdates["system.resources.hp.value"] = actor.system.resources.hp.value - finalCost.hp;

      // 濒死一击处理
      // 只有在内力足够支付基础消耗后，才执行濒死逻辑
      // 逻辑：当前剩余内力 (newMp) 全部清空，清空量 = 伤害加值
      if (config.isDesperate && newMp > 0) {
        desperateBonus = newMp; // 记录这一刀抽了多少蓝
        resourceUpdates["system.resources.mp.value"] = 0; // 强制归零
      }

      // 应用士气清空
      if (moraleSpent > 0) {
        resourceUpdates["system.resources.morale.value"] = 0;
      }

      if (!foundry.utils.isEmpty(resourceUpdates)) {
        try {
          const costResult = await actor.changeResources(resourceUpdates, {
            cause: "moveCost",
            sourceActor: actor,
            item: this,
            move,
            returnChanges: true
          });
          committedCostRefund = buildResourceRefundUpdates(costResult?.changes);
        } catch (costErr) {
          if (isScriptAbortError(costErr) && costErr.committed) {
            committedCostRefund = buildResourceRefundUpdates(costErr.resourceChanges);
          }
          throw costErr;
        }
      }

      // 构建一个对象，记录本次实际扣掉的数值，供撤回使用
      const costConsumed = {
        mp: finalCost.mp + desperateBonus,
        hp: finalCost.hp,
        rage: finalCost.rage,
        morale: moraleSpent,
        desperateBonus: desperateBonus
      };

      // 确认施展后才切换套路，取消选取、资源不足及无武器套路的招式不清除武器势。
      if (move.weaponType && move.weaponType !== "none") {
        await actor.clearMismatchedWeaponStyle?.(move.weaponType, move.weaponSubtype);
      }

      // 按实际施展动作消耗 ActionTracker（free / 无 / 不消耗动作 会自动跳过）
      if (effectiveCastAction) {
        ActionTracker.consumeAction(actor, effectiveCastAction);
      }

      // =====================================================
      // 3.5 触发 "出招" 特效 (Regen On Attack)
      // =====================================================
      // 这里的时机：资源已扣除，ATTACK 脚本尚未执行。
      await actor.processRegen("Attack");

      // === [战斗统计] 武学出招 ===
      if (game.settings.get("xjzl-system", "enableCombatStats")) {
        Hooks.callAll("xjzl.combatStatRecord", {
          eventType: "cast",
          attacker: actor,
          move: move,
          item: this,
          cost: costConsumed
        });
      }

      // =====================================================
      // 3.6 基础伤害计算 (提前到脚本前)
      // =====================================================
      // 必须先算出伤害，ATTACK 脚本才能对其进行"修改"

      // 此时 effectiveMode 必定是 attack 或 heal
      // 传入 overrideMorale，确保计算使用刚才消耗掉的值
      const calcResult = this.calculateMoveDamage(moveId, {
        overrideMorale: moraleSpent,
        overrideType: move.type // 此时 move.type 已经被弹窗配置修改过了 
      });
      if (!calcResult) {
        this._rolling = false; // 记得这里要手动解锁，因为还未进入 try/catch 的深层或者直接抛错
        return ui.notifications.error("数值计算失败。");
      }

      // 提前应用濒死一击伤害
      // 这样脚本就能看到加上濒死后的总伤害，方便做 "造成伤害x%" 的逻辑
      if (desperateBonus > 0) {
        calcResult.damage += desperateBonus;
        calcResult.breakdown += `\n+ 濒死一击: ${desperateBonus}`;
      }

      // 应用玩家弹窗的手动修正 (同样在脚本前应用)
      calcResult.damage += config.bonusDamage;

      // =====================================================
      // 4. 执行 ATTACK (Pre-Roll) 脚本
      // =====================================================
      // 这是“决策阶段”，用于决定是否优势、是否允许出招、消耗资源
      // 替代了旧的 executionScript

      // 架招招式：在新架招 attack 脚本执行前清理其他武学遗留的绑定特效（tiedToStance），
      // 避免旧绑定 AE 参与本次出招。豁免 origin 指向当前武学的特效：
      // 同武学切换/重开架招时由 addEffect 按 slug 复用刷新，不做删除。
      // 切换架招不经 stopStance（该入口只服务主动解除/被破/濒死），旧 stance 生命周期
      // 光环须在此一并销毁；必须先于新架招 attack 脚本建环，否则会误删新建的区域。
      if (move.type === "stance") {
        await actor.clearStanceTiedEffects(this.uuid);
        await AuraManager.dismissBySource({sourceActorUuid: actor.uuid, lifecycle: "stance"});
      }

      // 攻击侧脚本 args.weapon 快照：与武器伤害匹配同一解析——第一个已装备且大类
      // 匹配招式 weaponType 的武器；招式无武器大类或未装备匹配武器时为 null（徒手语义）。
      const attackWeapon = move.weaponType && move.weaponType !== "none"
        ? actor.itemTypes.weapon.find(w =>
            w.system.equipped === true &&
            w.system.type === move.weaponType
          )
        : null;
      const weaponSnapshot = buildWeaponSnapshot(attackWeapon);

      const attackContext = {
        move: move,
        item: this,
        attacker: actor, // 明确语义，方便 copy 脚本到其他地方
        // --- 新增参数 ---
        actionType: effectiveMode, //  动作类型，不再使用type，容易和其他的脚本阶段的type混淆
        damageType: damageType,    //  伤害类型 (waigong, neigong 等)
        type: damageType,          //  伤害类型，与防御端保持统一
        element: move.element || "none", //  招式的属性 (taiji, yin, yang 等)
        // 使用数值计数器，不再使用布尔值的flags
        // 核心 Flags (供脚本修改)
        costConsumed: costConsumed,
        flags: {
          // preAttack 阶段的用户选择在这里并入，随后随攻击卡快照提供给后续脚本阶段。
          ...preAttackContext.scriptFlags,
          level: postPreAttackStatuses.attackLevel || 0, // 使用数值计数器，不再使用布尔值的flags,初始值继承自 Actor
          feintLevel: postPreAttackStatuses.feintLevel || 0, // 虚招自身等级
          abort: false,       // 脚本设为 true 可阻断攻击
          abortReason: "",     // 阻断原因
          autoApplied: false, // 是否已经完成流程的标记
          critThresholdMod: 0, // 允许脚本修改暴击阈值,正数表示更容易暴击 (例如 2 表示阈值降低 2 点)
          forceCrit: false, // 允许脚本强制本次动作暴击（命中即视为暴击，无视骰子与阈值）
          bonusHit: 0,    // 自身命中加值
          bonusFeint: 0,   // 自身虚招数值加值
          forceHit: false, // 全局必中标记
          alwaysHit: config.alwaysHit || false, //必定命中，和上个参数的区别是这个不会跳过投掷，可以暴击
          damageResult: calcResult //提供伤害给脚本修改
        }
      };
      // 现在脚本里：
      // 增加优势: flags.level += 1
      // 增加劣势: flags.level -= 1
      // 强制普通: flags.level = 0
      // 执行异步脚本 (ATTACK)
      // 资格字段只读化：attack 阶段脚本改写 args.allowDamageModifiers 不能影响
      // 后续脚本读取或卡片保存值（非严格模式下对仅 getter 属性赋值是静默无操作）。
      Object.defineProperty(attackContext, "allowDamageModifiers", {
        get: () => allowDamageModifiers,
        enumerable: true
      });
      // 只读武器快照：脚本按 args.weapon?.subtype 做子类型判断。
      // 不可枚举注入，避免沙盒顶层 weapon 与既有脚本的 const weapon 冲突。
      injectWeaponArg(attackContext, weaponSnapshot);
      injectCastActionArgs(attackContext, effectiveCastAction);
      injectCastIdArg(attackContext, castId);
      await actor.runScripts(SCRIPT_TRIGGERS.ATTACK, attackContext, move);

      // 检查阻断
      if (attackContext.flags.abort) {
        // 如果脚本没有提供原因，则使用默认提示
        if (attackContext.flags.abortReason) ui.notifications.warn(attackContext.flags.abortReason);
        return;
      }

      // 已通过资源与出招脚本检查，架招、攻击、治疗和增益共用此视觉入口。
      // 广播在管理器内隔离且不等待，不改变后续掷骰、卡片和伤害流程。
      const fxSpeaker = ChatMessage.getSpeaker({ actor });
      const fxDetailAccess = createAutomaticDetailAccess(actor, fxSpeaker);
      const hideFxNameForPlayers = shouldHideNameForPlayers(fxDetailAccess);
      if (move.isUltimate) {
        queueUltimateEffect(actor, move, xjzlSocket, {
          targets,
          hideNameForPlayers: hideFxNameForPlayers
        });
      } else {
        queueActionEffect(actor, {
          kind: effectiveMode === "attack" ? "attack" : "cast",
          moveType: move.type,
          moveName: move.name,
          targets,
          hideNameForPlayers: hideFxNameForPlayers
        }, xjzlSocket);
      }

      // ATTACK 允许脚本异步施加状态；后续目标计算必须使用更新后的被动状态。
      const postAttackStatuses = actor.xjzlStatuses || {};

      // 提取 ATTACK 阶段产生的数值修正 (供后续使用)
      const scriptBonusHit = attackContext.flags.bonusHit || 0;
      const scriptBonusFeint = attackContext.flags.bonusFeint || 0;

      // =====================================================
      // 分流：架招 模式 (提前结束)
      // =====================================================
      // 只有 "架招" 这种完全不需要目标、不需要数值计算、只需要开关状态的招式，才提前结束。
      // 普通的 "buff" 类型气招（可能需要选队友、可能需要脚本判定距离），应该继续向下执行，
      // 走通用的 targets 遍历流程，并在最后发送带有 "应用效果" 按钮的卡片。

      if (move.type === "stance") {
        // 1. 切换状态
        await actor.update({
          "system.martial.stanceActive": true,
          "system.martial.stance": move.id,
          "system.martial.stanceItemId": this.id
        });

        // 2. 准备模板数据 (架招比较简单，不需要计算伤害和检定)
        // 这里的 finalCost 是在上面第4步就已经算好的
        const speaker = ChatMessage.getSpeaker({ actor: actor });
        const detailAccess = createAutomaticDetailAccess(actor, speaker, {
          maskedName: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenMoveName"),
          maskedFlavor: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.MaskedFlavor.Stance"),
          maskedIcon: "fa-shield-alt"
        });
        const templateData = {
          actor: actor,
          item: this,
          move: move,
          cost: finalCost,
          system: this.system,
          isStance: true, // [NEW] 标记为架招，供模板变色
          hasTargets: false,
          detailsLocked: Boolean(detailAccess),
          isCastActionOverridden,
          castActionKey: effectiveCastAction,
          castActionLabel
        };

        const content = await renderTemplate("systems/xjzl-system/templates/chat/move-card.hbs", templateData);

        // 3. 发送卡片
        ChatMessage.create({
          author: game.user.id,
          speaker: speaker,
          flavor: `开启架招: ${move.name}`,
          content: content,
          flags: {
            "xjzl-system": {
              actionType: "buff",
              moveType: "stance",
              itemId: this.id,
              moveId: move.id,
              castAction: effectiveCastAction,
              defaultCastAction,
              costConsumed: costConsumed, // 架招也要记录消耗
              ...(detailAccess ? { detailAccess } : {}) // 随消息持久化，刷新后仍保持锁定状态
            }
          }
        });

        return; // 架招流程结束
      }

      // =====================================================
      // 5. 虚招值计算，因为我们把伤害计算提前了，所以这里只剩下虚招了
      // =====================================================
      // 虚招值 = 基础 + 手动配置 + 脚本修正
      calcResult.feint += (config.bonusFeint + scriptBonusFeint);

      // =====================================================
      // 6. 目标状态预计算 (Target Pre-Calculation)
      // =====================================================
      // 将这部分逻辑移出 needsHitCheck，对所有目标执行

      const targetContexts = new Map(); // 存储每个目标的计算结果 (UUID -> Context)

      // 读取自身状态
      // 提前初始化自身优劣势计数，确保 flags 能读到
      // 直接读取 context 里的数字 (包含了 Actor 被动 + 脚本修改)
      const selfLevel = attackContext.flags.level + config.manualAttackLevel;;
      const selfFeintLevel = attackContext.flags.feintLevel + config.manualFeintLevel;

      // 获取攻击者自身的被动状态 (Base)
      // 这里的逻辑是：如果攻击者身上本来就有"无视格挡"的Buff，那打谁都无视
      const baseIgnoreBlock = postAttackStatuses.ignoreBlock || false;
      const baseIgnoreDefense = postAttackStatuses.ignoreDefense || false;
      const baseIgnoreStance = postAttackStatuses.ignoreStance || false;

      // 遍历目标进行脚本运算
      if (targets.length > 0) {
        // 出招阶段 flags 快照：attack 脚本写入的自定义键可被本卡的 check/hit/hit_once 读取
        const attackFlagsSnapshot = foundry.utils.deepClone(attackContext.flags);
        const checkContestRollCache = new Map();
        for (const targetToken of targets) {
          const targetActor = targetToken.actor;
          if (!targetActor) continue;

          // 运行 CHECK 脚本
          const checkContext = {
            target: targetActor,
            item: this,          // "我用什么打的他？"
            attacker: actor,     // 保持 args.attacker 恒为攻击者
            move: move,          // 招式数据
            // 攻击阶段脚本写入的自定义 flags 快照（只读）
            scriptFlags: attackFlagsSnapshot,
            flags: {
              grantLevel: 0,      // 攻击修正
              grantFeintLevel: 0,  // 虚招修正
              targetKanpoLevel: 0, // 当前动作给予目标看破检定的层级修正
              ignoreBlock: false,
              ignoreDefense: false,
              ignoreStance: false,
              ignoreDodge: false,
              critThresholdMod: 0, // 添加这个字段，让 CHECK 脚本可以修改
              forceCrit: false, // 允许脚本针对该目标强制暴击
              grantHit: 0,    // 针对该目标的命中加值
              grantFeint: 0,   // 针对该目标的虚招数值加值
              forceHit: false,
              alwaysHit: false
            }
          };

          // 即使是治疗，也跑一遍 CHECK 脚本 (脚本自己决定要不要对友方生效)
          // 与 attack 阶段同一份武器快照，不可枚举注入（契约见 utils.mjs injectWeaponArg）。
          Object.defineProperty(checkContext, "actionType", {
            value: effectiveMode,
            enumerable: false,
            configurable: true
          });
          Object.defineProperty(checkContext, "_contestRollCache", {
            value: checkContestRollCache,
            enumerable: false
          });
          injectWeaponArg(checkContext, weaponSnapshot);
          injectCastActionArgs(checkContext, effectiveCastAction);
          injectCastIdArg(checkContext, castId);
          await actor.runScripts(SCRIPT_TRIGGERS.CHECK, checkContext, move);

          // 最终状态 = 攻击者自身被动 OR 脚本临时赋予
          const finalIgnoreBlock = baseIgnoreBlock || checkContext.flags.ignoreBlock;
          const finalIgnoreDefense = baseIgnoreDefense || checkContext.flags.ignoreDefense;
          const finalIgnoreStance = baseIgnoreStance || checkContext.flags.ignoreStance;

          // 读取目标被动状态
          const tStatus = targetActor.xjzlStatuses || {};

          // --- A. 计算命中优劣势 --- (仅 Attack 模式)
          let attackState = 0;
          if (effectiveMode === 'attack') {
            const targetGrant = tStatus.grantAttackLevel || 0;
            const scriptGrant = checkContext.flags.grantLevel || 0;
            const totalAttackLevel = selfLevel + targetGrant + scriptGrant;

            if (totalAttackLevel > 0) attackState = 1;
            else if (totalAttackLevel < 0) attackState = -1;
          }

          // --- B. 计算虚招优劣势 ---
          const targetFeintGrant = tStatus.defendFeintLevel || 0;
          const scriptFeintGrant = checkContext.flags.grantFeintLevel || 0;
          const totalFeintLevel = selfFeintLevel + targetFeintGrant + scriptFeintGrant;

          let feintState = 0;
          if (totalFeintLevel > 0) feintState = 1;
          else if (totalFeintLevel < 0) feintState = -1;

          // 存入 Map
          targetContexts.set(targetToken.document.uuid, {
            attackState: attackState,
            feintState: feintState,
            // 这里还可以存一些中间值备查
            ignoreBlock: finalIgnoreBlock,
            ignoreDefense: finalIgnoreDefense,
            ignoreStance: finalIgnoreStance,
            ignoreDodge: Boolean(checkContext.flags.ignoreDodge),
            critThresholdMod: checkContext.flags.critThresholdMod || 0,
            forceCrit: checkContext.flags.forceCrit || false,
            grantHit: checkContext.flags.grantHit || 0,
            grantFeint: checkContext.flags.grantFeint || 0,
            // 保留原始计数，防守方点击看破时再与其自身状态合并。
            targetKanpoLevel: checkContext.flags.targetKanpoLevel || 0,
            forceHit: checkContext.flags.forceHit || false,
            alwaysHit: checkContext.flags.alwaysHit || false
          });
        }
      }
      // =====================================================
      // 7. 命中检定 (Hit Roll)
      // =====================================================
      let attackRoll = null;
      let rollJSON = null;
      let rollTooltip = null;
      let displayTotal = 0; // 卡片上显示的数字，用来处理复杂的优势劣势情况下该显示什么数字
      let needsHitCheck = false;
      // 初始化 targetsResults，防止 ReferenceError
      const targetsResults = {};
      // 判定是否需要命中检定
      // 规则:
      // 1. 治疗 / 纯 Buff 模式 (effectiveMode !== "attack") -> False
      // 2. 反击 (counter) 或全局必中 (forceHit) -> False
      // 3. 生效模式为 attack 且伤害类型为内功/外功（含攻击型气招） -> True
      // 4. none、精神、流失等非内/外功伤害类型 -> False（免骰，仍走攻击流程）
      const isGlobalForceHit = attackContext.flags.forceHit;
      if (effectiveMode === "attack" && move.type !== "counter" && !isGlobalForceHit) {
        if (["waigong", "neigong"].includes(damageType)) {
          needsHitCheck = true;
        }
      }
      // 将 flavorText 提到外层作用域，防止 needsHitCheck=false 时报错
      let flavorText = "";

      if (needsHitCheck) {
        // A. 确定检定加值
        let hitMod = (damageType === "waigong" ? actor.system.combat.hitWaigongTotal : actor.system.combat.hitNeigongTotal);
        hitMod += (config.bonusAttack + scriptBonusHit); //玩家手动加值和脚本加值
        hitMod += actor.getWeaponStyleHitBonus?.(move.weaponType, move.weaponSubtype, move.type) ?? 0;

        // B. 确定优势/劣势 (Advantage/Disadvantage)

        // 判断是否需要 2d20 (只要有一个目标导致自身非平局)
        // 逻辑：如果没有任何目标，就只看自身 selfLevel
        let needsTwoDice = false;
        if (targets.length === 0) {
          if (selfLevel !== 0) needsTwoDice = true;
        } else {
          // 检查 Map 里是否有任意一个 state != 0
          for (const ctx of targetContexts.values()) {
            if (ctx.attackState !== 0) {
              needsTwoDice = true;
              break;
            }
          }
        }

        // C. 执行投掷
        // 如果需要补骰，公式显示 2d20，方便玩家知道“哦，我有优势/劣势处理”
        const diceFormula = needsTwoDice ? "2d20" : "1d20";
        attackRoll = await new Roll(`${diceFormula} + @mod`, { mod: hitMod }).evaluate();
        // 生成 Tooltip HTML
        rollTooltip = await attackRoll.getTooltip();
        rollJSON = attackRoll.toJSON();

        // D. 分配结果
        const diceResults = attackRoll.terms[0].results.map(r => r.result);
        const d1 = diceResults[0];
        const d2 = diceResults[1] || d1;

        // 计算显示用的 flavorText (取首要目标状态或自身状态)
        let primaryState = 0;
        if (targets.length > 0) {
          primaryState = targetContexts.get(targets[0].document.uuid)?.attackState || 0;
        } else {
          primaryState = (selfLevel > 0) ? 1 : ((selfLevel < 0) ? -1 : 0);
        }

        // 根据主要状态计算大数字
        if (primaryState === 1) {
          displayTotal = Math.max(d1, d2) + hitMod;
          flavorText = "攻击 (优势)";
        } else if (primaryState === -1) {
          displayTotal = Math.min(d1, d2) + hitMod;
          flavorText = "攻击 (劣势)";
        } else {
          displayTotal = d1 + hitMod;
          flavorText = "攻击";
        }

        // 填充预判结果
        targets.forEach(t => {
          // 修改为使用 t.document.uuid 作为 Key，而不是 t.id
          // t.id 只是由 ID 组成的字符串，而 uuid 包含场景信息，更安全
          const tokenUuid = t.document.uuid;
          const ctx = targetContexts.get(tokenUuid) || {
            attackState: 0,
            grantHit: 0,
            grantFeint: 0,
            targetKanpoLevel: 0,
            forceHit: false
          };
          const state = ctx.attackState;
          // 核心命中判断逻辑
          let finalDie = "-";
          let outcomeLabel = "-";
          let total = "-";
          let isHit = false;
          let dodge = "-";
          // 情况1: 需要检定 (全局非必中) 且 这个目标也不是必中
          if (needsHitCheck && !ctx.forceHit) {
            finalDie = d1; // 默认
            // 根据每个目标的最终状态，从 d1/d2 中选一个
            if (state === 1) { finalDie = Math.max(d1, d2); outcomeLabel = "优"; }
            else if (state === -1) { finalDie = Math.min(d1, d2); outcomeLabel = "劣"; }
            else { outcomeLabel = "平"; } // 补上平局标签
            // 最终命中值 = 骰子 + 基础修正 + 针对该目标的修正
            total = finalDie + hitMod + (ctx.grantHit || 0);
            // 获取目标闪避
            // 这里只是预览命中，不做逻辑判定
            dodge = ctx.ignoreDodge ? 0 : (t.actor.system.combat.dodgeTotal ?? 10);
            // alwaysHit 干预
            const isGlobalAlwaysHit = attackContext.flags.alwaysHit || false;
            // 规则：20必中，1必失
            if (finalDie === 20) {
              isHit = true;
            } else if (isGlobalAlwaysHit || ctx.alwaysHit) {
              isHit = true;
              if (!outcomeLabel.includes("必中")) outcomeLabel += "(必中)";
            } else if (finalDie === 1) {
              isHit = false;
            } else {
              isHit = total >= dodge;
            }
          }
          // 情况2: 无需检定 (全局必中) OR 该目标被脚本强制必中
          else {
            isHit = true; // 强制命中
            outcomeLabel = "必中";
            total = "-";
            finalDie = "-";
            // 如果是单体 ForceHit 导致的跳过，dodge 也不显示了
          }

          // 最终虚招值 = 全局虚招值 + 针对该目标的修正
          const finalFeint = calcResult.feint + (ctx.grantFeint || 0);


          targetsResults[tokenUuid] = {
            name: t.name,
            total: total,
            isHit: isHit,
            stateLabel: outcomeLabel,
            dodge: dodge,
            dieUsed: finalDie, //显示用的哪个骰子
            feintState: ctx.feintState, //对每个目标的虚招优劣势 
            ignoreBlock: ctx.ignoreBlock,
            ignoreDefense: ctx.ignoreDefense,
            ignoreStance: ctx.ignoreStance,
            critThresholdMod: ctx.critThresholdMod,
            forceCrit: ctx.forceCrit || false,
            finalFeint: finalFeint,
            targetKanpoLevel: ctx.targetKanpoLevel || 0,
            forceHit: ctx.forceHit // 记录该目标是否触发了单体必中
          };
        });
      }
      else {
        // 不需要检定 (如反击)，但我们仍需填充 targetsResults 以便显示 "必中"
        // 同时，虽然没投攻击骰，但虚招优劣势 (feintState) 已经算好了存着了
        targets.forEach(t => {
          const tokenUuid = t.document.uuid;
          const ctx = targetContexts.get(tokenUuid) || { attackState: 0, targetKanpoLevel: 0 };
          const finalFeint = calcResult.feint + (ctx.grantFeint || 0);
          targetsResults[t.document.uuid] = {
            name: t.name,
            total: "-",
            isHit: true, // 默认必中
            stateLabel: "-",
            dodge: "-",
            dieUsed: "-",
            feintState: ctx.feintState,
            ignoreBlock: ctx.ignoreBlock,
            ignoreDefense: ctx.ignoreDefense,
            ignoreStance: ctx.ignoreStance,
            critThresholdMod: ctx.critThresholdMod,
            forceCrit: ctx.forceCrit || false,
            finalFeint: finalFeint,
            targetKanpoLevel: ctx.targetKanpoLevel || 0
          };
        });
        if (effectiveMode === "heal") flavorText = "施展治疗";
        else flavorText = "施展招式 (无需检定)";
      }

      // 仅为模板整理已有结算上下文；浅拷贝避免改变 targetsResults 或消息快照。
      const cardModifiers = [];
      const addSignedModifier = (list, label, value) => {
        if (!value) return;
        list.push({ label, value: `${value > 0 ? "+" : ""}${value}` });
      };
      const addThresholdModifier = (list, label, value) => {
        if (!value) return;
        list.push({
          label,
          value: `${value > 0 ? "-" : "+"}${Math.abs(value)}`
        });
      };
      const showHitModifiers = needsHitCheck;
      const showFeintModifiers = move.type !== "basic";
      const showCritModifiers = showHitModifiers && config.canCrit && ["waigong", "neigong"].includes(damageType);
      if (showHitModifiers) {
        addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualHit", config.bonusAttack);
        addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ScriptHit", scriptBonusHit);
      }
      if (showFeintModifiers) {
        addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualFeint", config.bonusFeint);
        addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ScriptFeint", scriptBonusFeint);
      }
      if (effectiveMode === "attack" || effectiveMode === "heal") {
        addSignedModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualDamage", config.bonusDamage);
      }
      if (showCritModifiers) {
        addThresholdModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ScriptCritThreshold", attackContext.flags.critThresholdMod || 0);
        addThresholdModifier(cardModifiers, "XJZL.UI.Chat.MoveCard.Modifier.ManualCritThreshold", config.manualCritMod || 0);
      }

      const displayTargetsResults = Object.fromEntries(Object.entries(targetsResults).map(([uuid, result]) => {
        const context = targetContexts.get(uuid);
        const targetModifiers = [];
        if (context && showHitModifiers) {
          addSignedModifier(targetModifiers, "XJZL.UI.Chat.MoveCard.Modifier.TargetHit", context.grantHit);
        }
        if (context && showFeintModifiers) {
          addSignedModifier(targetModifiers, "XJZL.UI.Chat.MoveCard.Modifier.TargetFeint", context.grantFeint);
        }
        if (context && showCritModifiers) {
          addThresholdModifier(targetModifiers, "XJZL.UI.Chat.MoveCard.Modifier.TargetCritThreshold", context.critThresholdMod);
        }
        return [uuid, targetModifiers.length ? { ...result, modifiers: targetModifiers } : result];
      }));

      // =====================================================
      // 8. 发送消息
      // =====================================================

      // --- 计算是否显示虚招对抗按钮 ---
      let showFeintBtn = false;

      // 只有虚招才需要判断
      if (move.type === "feint") {
        if (targets.length === 0) {
          // 情况 1: 没选目标 -> 默认显示 (允许玩家发卡后手动选人点按钮)
          showFeintBtn = true;
        } else {
          // 情况 2: 选了目标 -> 检查是否有任意一个目标开启了架招
          // 使用 .some() 方法，找到一个满足条件的就停止
          showFeintBtn = targets.some(t => t.actor?.system.martial?.stanceActive === true);
        }
      }

      // 检查是否自动应用
      // 如果脚本里写了 args.flags.autoApplied = true，这里就能读到
      const isAutoApplied = attackContext.flags.autoApplied || false;
      const speaker = ChatMessage.getSpeaker({ actor: actor });
      const moveIconMap = {
        feint: "fa-bolt",
        qi: "fa-wind",
        counter: "fa-reply"
      };
      const maskedIcon = effectiveMode === "heal"
        ? "fa-heart-pulse"
        : (moveIconMap[move.type] || "fa-fist-raised");
      const detailAccess = createAutomaticDetailAccess(actor, speaker, {
        maskedName: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.HiddenMoveName"),
        ...(flavorText ? {} : { maskedFlavor: game.i18n.localize("XJZL.UI.Chat.ProtectedDetails.MaskedFlavor.Move") }),
        maskedIcon
      });

      // 生成聊天卡片 (Chat Card)
      const templateData = {
        actor: actor,       // 施法者
        item: this,         // 武学物品
        move: move,         // 招式数据
        calc: calcResult,   // 伤害计算结果 (包含 breakdown, damage, feint)
        cost: finalCost,    // 实际消耗
        isFeint: move.type === "feint",
        isHeal: effectiveMode === "heal", // 传给 HBS 变色用
        isBuff: effectiveMode === "buff", // 标记是buff类型气招
        system: this.system,// 方便在模板里直接用 system.tier 等
        attackRoll: attackRoll, // 骰子实例
        rollTooltip: rollTooltip, // 骰子详情 HTML
        damageTypeLabel: game.i18n.localize(XJZL.damageTypes[damageType]),
        displayTotal: displayTotal,
        targetsResults: displayTargetsResults,
        cardModifiers: cardModifiers,
        hasTargets: Object.keys(targetsResults).length > 0,
        showFeintBtn: showFeintBtn,
        autoApplied: isAutoApplied,
        detailsLocked: Boolean(detailAccess),
        isCastActionOverridden,
        castActionKey: effectiveCastAction,
        castActionLabel
      };

      let content = await renderTemplate(
        "systems/xjzl-system/templates/chat/move-card.hbs",
        templateData
      );

      // =====================================================
      // 注入隐形锚点 (绝招)
      // =====================================================
      if (move.isUltimate) {
        // 追加隐形标签，确保不影响视觉，但能被模组读取
        content += `<div style="display:none;">【绝招标签】</div>`;
      }

      // 发送消息
      const chatData = {
        author: game.user.id,
        speaker: speaker,
        flavor: flavorText || `施展了招式: ${move.name}`,
        content: content,

        // 这里的 flags 存储了所有“生成伤害”所需的信息
        // 后续的“应用伤害”按钮将读取这些 info 来运行 On-Hit 脚本和扣血
        flags: {
          "xjzl-system": {
            // 1. 基础标识
            castId,                    // 稳定出招标识，供聊天结算各阶段与多目标共享临时计数器
            actionType: effectiveMode, // "attack" | "heal"
            itemId: this.id,           // 武学 Item ID
            moveId: move.id,           // 招式 ID
            moveName: move.name,
            moveType: move.type,       // 招式类型
            castAction: effectiveCastAction,
            defaultCastAction,
            ...(detailAccess ? { detailAccess } : {}), // 锁定状态只在发卡时按来源阵营计算一次
            costConsumed: costConsumed,// 记录消耗
            // 攻击侧数值修正资格：preAttack 声明后核心固定的布尔值，聊天结算层的 preDamage 按它重建只读上下文
            allowDamageModifiers,
            // attack 阶段脚本对 args.flags 的写入快照（如爆发决策等自定义标记）。
            // 应用伤害时由 chat-manager 以 args.scriptFlags 只读暴露给 hit/hit_once 脚本；
            // 每张卡片持有独立快照，多张待结算卡片互不干扰，未结算也不会残留 Actor 状态。
            scriptFlags: foundry.utils.deepClone(attackContext.flags),
            // 出招时武器快照：应用伤害时由 chat-manager 以 args.weapon 只读暴露给结算脚本
            weapon: weaponSnapshot,
            forceHit: isGlobalForceHit, // 存入全局必中状态
            alwaysHit: attackContext.flags.alwaysHit || false,
            // 2. 数值结果
            damage: calcResult.damage, // 最终伤害值 (整数)
            feint: calcResult.feint,   // 最终虚招值 (整数)
            calc: calcResult,          // 完整计算详情 (含 breakdown 文本)
            damageType: damageType,    // 伤害类型 (waigong/neigong/...)
            canCrit: config.canCrit,   //是否可以暴击（反应不能暴击）
            manualCritMod: config.manualCritMod, //手动暴击阈值
            attackBonus: config.bonusAttack,//传递手动加值，因为后面可能需要进行补骰
            scriptBonusHit: scriptBonusHit, // 保存 ATTACK 脚本算出的全局命中修正
            critThresholdMod: attackContext.flags.critThresholdMod || 0,
            forceCrit: attackContext.flags.forceCrit || false,
            contextLevel: {
              selfLevel: selfLevel,  // 存下 Roll 时的自身等级
              selfFeintLevel: selfFeintLevel //自身虚招等级
            },//只需要存数字了
            // 3. 掷骰结果
            // 我们存入 JSON，以便后续可以重新构建 Roll 对象 (roll = Roll.fromJSON(...))
            // 供后续脚本判断 roll.total 或 roll.isCritical
            rollJSON: rollJSON,

            // 4. 目标快照
            // 记录 UUID 列表，方便 GM 点击“一键应用”时自动寻找目标
            // 并不代表 ATTACK 脚本处理了这些目标，仅仅是 UI 层的记录
            targets: targets.map(t => t.document.uuid),
            ...(targetSelectionResolved ? {
              targetSelectionResolved: true,
              targetSelectionExplicitEmpty: targets.length === 0
            } : {}),
            // 存储预判结果 Map
            // 这里的 Key 是 Token ID，Value 是预判的状态
            // 这样在 Apply Damage 时，直接通过 Token ID 查表即可
            // Manager 如果要复用，会直接读这个；如果要重算，会读 contextFlags
            targetsResultMap: Object.keys(targetsResults).reduce((acc, tokenId) => {
              const res = targetsResults[tokenId];
              const safeKey = tokenId.replaceAll(".", "_");
              acc[safeKey] = {
                stateLabel: res.stateLabel, // "优", "劣", "平"
                isHit: res.isHit,           // 是否命中
                forceHit: res.forceHit, // 存入单体必中状态
                total: res.total,           // 最终数值
                dieUsed: res.dieUsed,           // 用的哪个骰子
                feintState: res.feintState,
                // 保存穿透标志到数据库
                ignoreBlock: res.ignoreBlock,
                ignoreDefense: res.ignoreDefense,
                ignoreStance: res.ignoreStance,
                critThresholdMod: res.critThresholdMod || 0,
                forceCrit: res.forceCrit || false,
                finalFeint: res.finalFeint || 0,
                targetKanpoLevel: res.targetKanpoLevel || 0
              };
              return acc;
            }, {})
          }
        }
      };

      // 如果配置了骰子声音
      if (attackRoll) {
        ChatMessage.applyMode(chatData, game.settings.get("core", "messageMode"));
      }
      const message = await ChatMessage.create(chatData);
      if (!message?.id) return;
      castCardCreated = true;
      committedCostRefund = null;

      // 播放 3D 骰子 (如果装了 Dice So Nice)
      if (attackRoll && game.dice3d) {
        game.dice3d.showForRoll(attackRoll, game.user, true);
      }

      // =====================================================
      // 9. Automated Animations 模组对接
      // =====================================================
      if (game.modules.get("autoanimations")?.active) {
        // 若直接传入 Actor 可能导致无法计算距离而报错
        // 这里显式获取场景中的 Token 对象 (Canvas Token)
        const tokens = actor.isToken ? [actor.token.object] : actor.getActiveTokens();
        const sourceToken = tokens.length > 0 ? tokens[0] : null;

        if (sourceToken) {
          // 1. 数据准备
          const safeName = move.name.trim(); // 去除首尾空格，确保匹配精准
          // 将 气招/治疗 归类为 Spell，实招 归类为 Weapon
          // 这决定了 A-A 自动去哪个菜单 (Melee/Spell) 查找匹配项
          const isSpell = move.type === "qi" || effectiveMode === "heal";

          // 2. 构建伪造 Item 对象
          const pseudoItem = {
            name: safeName,             // 设置里的匹配名称
            type: isSpell ? "spell" : "weapon",
            img: move.img || this.img,  // 优先使用招式图标
            hasAttack: effectiveMode === "attack",
            hasDamage: true,
            system: {
              // 显式指定动作类型，帮助 A-A 识别近战/远程 (mwak=近战武器, msak=近战法术)
              actionType: isSpell ? "msak" : "mwak"
            }
          };

          // 3. 播放动画
          // 传入 sourceToken 确保距离计算正常，传入 targets 确保能播放对敌特效
          AutomatedAnimations.playAnimation(sourceToken, pseudoItem, { targets: targets });
        }
      }

      // 插入 Hook：允许后续逻辑（如自动播放特效、自动化模组监听）
      Hooks.callAll("xjzl.rollMove", this, move, message, calcResult);

    } catch (err) {
      if (isScriptAbortError(err)) {
        let refunded = false;
        if (committedCostRefund && actor?.isOwner && await fromUuid(actor.uuid)) {
          try {
            await actor.changeResources(committedCostRefund, {
              cause: "moveCostRefund",
              sourceActor: actor
            });
            refunded = true;
          } catch (refundErr) {
            console.warn("XJZL | 出招中止后返还资源失败:", refundErr);
          }
        }
        console.warn("XJZL | 招式执行已中止:", err);
        ui.notifications.warn(
          refunded
            ? "目标或脚本来源已移除，本次出招已中止并返还资源消耗（动作与已触发效果请手动核对）。"
            : "目标或脚本来源已移除，本次出招已中止。"
        );
        return;
      }
      // 统一的错误捕获，防止报错后锁没有解开
      console.error(err);
      ui.notifications.error("招式执行过程中发生未知错误，请检查控制台。");
    } finally {
      // 发卡前中止/资源不足/发卡取消/异常退出时一并清理自身及跨目标的本次出招临时计数器；已发卡交由后续结算消费
      if (castId && !castCardCreated) {
        try {
          await CounterManager.removeByCastId(actor, castId, { includeTrackedTargets: true });
        } catch (cleanErr) {
          console.warn("XJZL | 出招中止后清理临时计数器失败:", cleanErr);
        }
      }
      // 无论成功还是失败，最后都解锁，允许下一次点击
      this._rolling = false;
    }
  }

  /**
   * 将物品详情发送到聊天窗口 (Info Card)
   */
  async postToChat() {
    const system = this.system;

    // 1. 准备通用数据
    const templateData = {
      item: this,
      system: system,
      subtitle: "",
      properties: [] // 结构: { label: "标签名", value: "值" }
    };

    // 辅助函数: 添加标签
    const addProp = (label, value) => {
      if (value !== undefined && value !== null && value !== "") {
        templateData.properties.push({ label, value });
      }
    };

    // 2. 通用属性处理
    // A. 价格与数量 (所有实体物品)
    if ("price" in system) addProp(game.i18n.localize("XJZL.Equipment.Price"), system.price);
    // if ("quantity" in system && system.quantity > 1) addProp(game.i18n.localize("XJZL.Equipment.Quantity"), system.quantity);

    // B. 品质 (Quality 0-4) vs 品阶 (Tier 1-3)
    if (["weapon", "armor", "qizhen", "consumable"].includes(this.type)) {
      if (system.quality !== undefined) {
        addProp(game.i18n.localize("XJZL.Qualities.Label"), game.i18n.localize(`XJZL.Qualities.${system.quality}`));
      }
    } else if (["neigong", "wuxue", "manual"].includes(this.type)) {
      if (system.tier !== undefined) {
        addProp(
          this.type === "manual" ? game.i18n.localize("XJZL.Tiers.Label") : game.i18n.localize("XJZL.Neigong.Tier"),
          game.i18n.localize(`XJZL.Tiers.${system.tier}`)
        );
      }
    }

    // 3. 特定类型处理
    switch (this.type) {
      case "weapon":
        // 武器类型
        if (system.type) addProp(game.i18n.localize("XJZL.Wuxue.Category"), game.i18n.localize(CONFIG.XJZL.weaponTypes[system.type]));
        if (system.subtype) addProp("", system.subtype); // 子类型直接显示，不带Label
        if (system.damage) addProp(game.i18n.localize("XJZL.Equipment.Damage"), system.damage);
        if (system.block) addProp(game.i18n.localize("XJZL.Equipment.Block"), system.block);
        if (system.equipped) templateData.subtitle = game.i18n.localize("XJZL.Equipment.Equipped");
        break;

      case "armor":
        // 防具部位
        if (system.type) addProp(game.i18n.localize("XJZL.Wuxue.Category"), game.i18n.localize(CONFIG.XJZL.armorTypes[system.type]));
        if (system.equipped) templateData.subtitle = game.i18n.localize("XJZL.Equipment.Equipped");
        break;

      case "qizhen":
        // 穴位
        if (system.acupoint) {
          addProp(game.i18n.localize("XJZL.Equipment.Acupoint"), game.i18n.localize(CONFIG.XJZL.acupoints[system.acupoint]));
        } else {
          addProp("", "未镶嵌");
        }
        if (system.equipped) templateData.subtitle = "已镶嵌";
        break;

      case "neigong":
        // 五行
        if (system.element) addProp(game.i18n.localize("XJZL.Neigong.Element"), game.i18n.localize(`XJZL.Neigong.Elements.${system.element.charAt(0).toUpperCase() + system.element.slice(1)}`));
        if (system.active) templateData.subtitle = "运行中";

        // === 修炼需求 ===
        if (system.requirement) {
          // 去除可能存在的 HTML 标签，保证在属性栏显示整洁
          const req = system.requirement.replace(/<[^>]+>/g, '').trim();
          addProp(game.i18n.localize("XJZL.Neigong.Requirement"), req);
        }

        // 境界
        if (system.progressData) {
          const stageLabels = ["未入门", "领悟", "小成", "圆满"];
          addProp("境界", stageLabels[this.system.stage || 0]);
        }

        // 构建阶段特效详情 (Custom Content)
        // 将三个阶段的特效拼成一个可折叠的列表
        let stagesHtml = "";
        const stageNames = ["领悟", "小成", "圆满"];
        const stageKeys = ["stage1", "stage2", "stage3"];

        stageKeys.forEach((key, index) => {
          const cfg = system.config[key];
          // 优先读取 description (新字段)，兼容 effect (旧字段) ===
          const desc = cfg?.description || cfg?.effect;

          // 只有当有特效描述时才显示
          if (desc) {
            // 检查是否已达到该境界 (用于高亮)
            const isUnlocked = (this.system.stage || 0) >= (index + 1);
            const color = isUnlocked ? "#2c3e50" : "#95a5a6";
            const icon = isUnlocked ? "fa-check-circle" : "fa-lock";
            const titleWeight = isUnlocked ? "bold" : "normal";
            // === 已解锁的境界默认展开 (open) ===
            const isOpen = isUnlocked ? "open" : "";

            stagesHtml += `
                    <details style="margin-top: 4px; border: 1px solid #eee; border-radius: 4px; padding: 4px;" ${isOpen}>
                        <summary style="cursor:pointer; color:${color}; font-weight:${titleWeight}; font-size:0.9em;">
                            <i class="fas ${icon}" style="width:16px;"></i> 第${index + 1}重 - ${stageNames[index]}
                        </summary>
                        <div style="margin-top:4px; padding-left:20px; font-size:0.85em; color:#555;">
                            ${desc}
                        </div>
                    </details>`;
          }
        });

        if (stagesHtml) {
          // 注入到模板中
          templateData.customContent = `
                <div style="margin-top:10px; border-top:1px dashed #ccc; padding-top:5px;">
                    <div style="font-weight:bold; font-size:0.9em; color:#8b0000; margin-bottom:5px;">境界特效:</div>
                    ${stagesHtml}
                </div>`;
        }
        break;

      case "wuxue":
        // 门派
        if (system.sect) addProp(game.i18n.localize("XJZL.Info.Sect"), system.sect);
        break;

      case "consumable":
        // 类型
        if (system.type) addProp(game.i18n.localize("XJZL.Consumable.TypeLabel"), game.i18n.localize(CONFIG.XJZL.consumableTypes[system.type]));
        // 恢复效果
        const rec = system.recovery;
        if (rec) {
          if (rec.hp) addProp("恢复", `${rec.hp} 气血`);
          if (rec.mp) addProp("恢复", `${rec.mp} 内力`);
          if (rec.rage) addProp("恢复", `${rec.rage} 怒气`);
        }
        break;

      case "art_book":
        // 技艺类型
        if (system.artType) addProp(game.i18n.localize("XJZL.ArtBook.ArtType"), game.i18n.localize(CONFIG.XJZL.arts[system.artType]));
        // 累计奖励
        if (this.totalLevelBonus) addProp("累计等级", `+${this.totalLevelBonus}`);
        break;

      case "manual":
        if (system.destroyOnUse) addProp("", "一次性消耗品");
        break;
    }

    // 4. 渲染模板
    const content = await renderTemplate("systems/xjzl-system/templates/chat/item-info.hbs", templateData);

    // 5. 发送消息
    ChatMessage.create({
      author: game.user.id,
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      // flavor: `展示物品: ${this.name}`, // 可选：如果觉得太啰嗦可以去掉
      content: content,
      flags: { "xjzl-system": { type: "item-info", itemId: this.id } }
    });
  }

  /**
   * 将单个招式的详情发送到聊天
   * @param {String} moveId 
   */
  async postMoveToChat(moveId) {
    const move = this.system.moves.find(m => m.id === moveId);
    if (!move) return ui.notifications.warn("招式不存在");

    // 1. 构造伪 Item 数据结构
    // 这样做是为了复用 item-info.hbs 模板，因为它预期的是 item.name, item.img 等
    const fakeItem = {
      name: move.name,
      img: move.img,
      type: "wuxue", // 用于图标或颜色识别
    };

    // 2. 构造伪 System 数据
    const fakeSystem = {
      description: move.description,
      automationNote: move.automationNote
    };

    // 3. 准备 Properties
    const properties = [];
    const addProp = (label, value, isFormula = false) => properties.push({ label, value, isFormula });

    // 招式类型
    addProp("类型", game.i18n.localize(CONFIG.XJZL.moveTypes[move.type]));

    // 伤害类型 (如果不是 None)
    if (move.damageType && move.damageType !== "none") {
      addProp("伤害", game.i18n.localize(CONFIG.XJZL.damageTypes[move.damageType]));
    }

    // 消耗
    const cost = move.currentCost; // DataModel 里算好的当前等级消耗
    const costs = [];
    if (cost.mp) costs.push(`${cost.mp}内力`);
    if (cost.rage) costs.push(`${cost.rage}怒气`);
    if (cost.hp) costs.push(`${cost.hp}气血`);
    if (costs.length > 0) addProp("消耗", costs.join(" / "));

    // 距离与范围
    if (move.range) addProp("距离", move.range, move.formulaFields?.range);

    // === 需求 ===
    if (move.requirements) {
      // 去除 HTML 标签，只显示纯文本
      const req = move.requirements.replace(/<[^>]+>/g, '').trim();
      addProp("需求", req);
    }

    // 4. 渲染模板
    const content = await renderTemplate("systems/xjzl-system/templates/chat/item-info.hbs", {
      item: fakeItem,
      system: fakeSystem,
      subtitle: `招式 (Lv.${move.computedLevel || 1})`,
      properties: properties
    });

    // 5. 发送
    ChatMessage.create({
      author: game.user.id,
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: content,
      flags: { "xjzl-system": { type: "move-info", itemId: this.id, moveId: move.id } }
    });
  }
}
