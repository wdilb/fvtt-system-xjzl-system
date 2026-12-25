# 动作计数器接口

系统在 `ready` 阶段公开 `game.xjzl.api.actionTracker`，随后触发 `xjzl.actionTrackerReady`，唯一参数为该接口。模组可直接检查接口是否已存在，或监听此 Hook 等待就绪。缺少接口时保留原有操作入口，跳过动作计数增强。

| 方法 | 行为 |
| --- | --- |
| `getActions(actor)` | 返回 `major`、`minor`、`reaction`、`swift` 四项布尔值，`true` 表示可用。未记录的动作默认为可用。计数关闭、角色无所有者权限或角色为容器时返回 `null`。 |
| `setAction(actor, type, available)` | 异步更新上述四类动作之一，`available` 须为布尔值。成功后返回当前快照，角色已不可读时返回 `null`。设置关闭、权限不足、参数无效或写入失败时拒绝。传入实际操作的 Actor，非链接 Token 使用 `token.actor`。 |
| `normalizeCastAction(value, fallback = "major")` | 将动作名称或键归一化为标准键。无法识别时返回 `fallback`。`charge` 消耗主、次，`full` 消耗四项，`free` 不消耗。 |
| `setPresentationOwner(owner)` | 传入稳定的非空字符串申请本客户端的唯一呈现权，成功返回 `true`。同一持有者重复申请返回 `true`。新申请在计数关闭或已被其他界面接管时返回 `false`。传入 `null` 释放，恢复原动作窗的显示规则。 |
| `hasActiveTargetSelection()` | 返回本客户端是否有活动的系统目标选择会话。模组可据此暂停自动切换 Token。 |

在界面可用且申请成功后显示动作按钮。折叠、卸载或来源失效时，由已接管的界面调用 `setPresentationOwner(null)` 释放。系统继续负责扣除和回合重置，动作仍保存在 `flags.xjzl-system.actions`。
