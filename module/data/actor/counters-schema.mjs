/**
 * 角色计数器共享 Schema 定义。
 * 供 character（含 npc）与 creature 数据模型共用；container 不参与角色自动化数据，禁止引入。
 */

/**
 * 构建持久化于 actor.system.counters 的动态计数器集合字段。
 * 使用工厂函数返回空对象，保证不同角色实例之间不共享默认值引用。
 * 存储键为安全单段 ID；每个条目值存为 JSON 字符串（非链接合成 Token 删除继承记录时存墓碑字符串），
 * 避免 Foundry V14 ObjectField 展开带点键，并保证 ActorDelta.applyDelta 整条原子覆盖。
 * @returns {foundry.data.fields.ObjectField} 计数器集合字段定义
 */
export function makeCountersField() {
  const fields = foundry.data.fields;
  return new fields.ObjectField({
    initial: () => ({}),
    nullable: false
  });
}
