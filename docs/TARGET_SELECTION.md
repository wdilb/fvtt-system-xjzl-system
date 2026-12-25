# 目标选择接口

系统在 `ready` 阶段公开 `game.xjzl.api.targetSelection`，随后触发 `xjzl.targetSelectionReady`，唯一参数为该接口。模组可检查接口是否已存在，或监听该 Hook。缺少接口时，侧卡保留普通导航。

| 方法 | 行为 |
| --- | --- |
| `subscribe(listener)` | 立即发送当前快照，之后在会话或界面状态更新时通知。收到 `null` 表示当前无会话。返回取消订阅函数。 |
| `select(sessionId, tokenUuid)` | 按当前单选或多选规则点选候选。初始单选会直接确认。返回 `true` 表示输入已处理，无效候选返回 `false`。 |
| `hover(sessionId, tokenUuid)` | 设置本会话的悬停候选。省略 UUID 或传入 `null` 可清除悬停。有效会话中传入无效候选也会清除悬停并返回 `true`。 |
| `cancel(sessionId)` | 返回 `true` 表示已接受取消请求。清理预览、监听和编辑窗口可能异步完成。 |

快照的 `id` 用于操作校验，`phase` 为 `targeting` 或 `editing`，`mode` 为 `single` 或 `multi`，`enteredMulti` 表示是否曾进过多选。`candidates` 和按选取顺序排列的 `selected` 都是当前可见目标的 `{ uuid, name }` 列表，`hovered` 为同结构的单项或 `null`。`distances` 以场景 Token UUID 为键，有可用的 2D 格距时提供参考文本。其他视图接管时可为空。订阅方应按只读快照使用。

点选仍由系统校验候选和出招资格。编辑期间拒绝侧卡点选和悬停，过期会话的操作返回 `false`。模组应使用场景 Token UUID，并在收到 `null` 时清除选中序号和高亮。
