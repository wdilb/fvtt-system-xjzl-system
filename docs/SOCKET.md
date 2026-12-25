# Socket 开发契约

系统在 `socketlib.ready` 调用 `module/socket.mjs#setupSocket`，在 `ready` 公开 `game.xjzl.socket`。管理器通过 `module/socket-client.mjs` 的实时绑定访问实例，避免注册表反向依赖。此表用于维护现有入口，脚本作者可依赖的调用见 [脚本手册](SCRIPT_ENGINE.md)。

## 活动 GM

以下处理器经 `registerActiveGM` 注册。副 GM 调用 `executeAsGM` 时显式投递给当时的活动 GM，玩家沿用 socketlib 路由，接收端仍须核对活动身份。交接时不自动重放写请求。路由只选择执行端，业务权限由相应管理器核对。

| 名称 | 所有者与处理约束 |
| --- | --- |
| `applyDamage`、`applyHealing`、`changeResources` | Actor 结算。保留资源错误信封及真实提交状态。 |
| `addEffect`、`removeEffect`、`cleanseImmuneEffects`、`stopStance` | 状态和架招生命周期，保留目标 UUID 与效果身份。 |
| `updateDocument`、`createEmbedded`、`deleteEmbedded` | 既有通用文档代理。更新资源须解包错误。新资产业务使用专用交易。 |
| `updateDocumentAtomic` | 按文档 UUID 串行读写数组，操作格式见脚本手册及乐器合集脚本。 |
| `counterOperation` | CounterManager 核对操作并返回结果信封，调用方显式指定活动 GM。 |
| `claimContestOutcome`、`reviewContestOutcome` | 按聊天消息串行领取或复核，保留已领取状态。 |
| `auraLedger`、`auraCreate`、`auraDismiss` | 光环账本与区域写入，按来源 Token 区分。 |
| `recordCombatStat`、`requestCombatStats` | 战斗统计记录及同步快照。 |
| `useEncounterSupport` | 战局管理器校验支援请求。 |
| `executeContainerTransaction` | 以通信上下文的用户 ID 和操作 ID 去重。并发共享结果，成功缓存最近 256 笔，失败释放占位。缓存不跨 GM、刷新或重启。 |
| `arenaAction` | 擂台管理器按真实请求人执行事务。 |
| `compendiumDrawDispatch`、`compendiumDrawOpen`、`compendiumDrawClaim`、`compendiumDrawRecall`、`compendiumDrawDismiss`、`compendiumDrawSync` | 抽取会话仅在活动 GM 存续期间有效，交接后不能重放领取。 |

## 指定客户端和广播

| 名称 | 用途 |
| --- | --- |
| `isChatResolutionActive`、`scriptInteractionCloseUI` | 查询本地结算状态或关闭已终结请求的窗口。 |
| `broadcastCombatStats` | 同步统计显示。 |
| `containerNeedPrompt`、`containerConcedePrompt`、`containerNeedResult` | 需求、谦让及结算结果通知。 |
| `showScrollingText`、`playHitEffect`、`playActionEffect`、`playUltimateEffect` | 客户端表现，不重复结算。 |
| `arenaPlayFx`、`arenaCancelFx` | 擂台演出与取消。 |
| `compendiumDrawInvite`、`compendiumDrawRevoke`、`compendiumDrawProgress`、`compendiumDrawDismissed` | 活动 GM 的抽取通知。 |
| `runActorScript`、`runActorScriptWithRegen` | 兼容旧调用者。正式战斗流转由活动 GM 在本地等待脚本完成。 |

同步脚本期间两种委托方法都必须同步拒绝写入。新增处理器须区分请求与通知，明确请求人、权限、重复执行及部分提交语义，并更新此表。

## 物资交易的重试边界

[交易管理器](../module/managers/container-transaction-manager.mjs)以请求用户和 `operationId` 作为键。请求在首次异步读取前登记，重复请求等候同一结果。归一化参数不同则拒绝并返回 `OPERATION_CONFLICT`。发起一笔新交易必须分配新 ID。

- 同一活动 GM 实例保留最近 256 笔成功结果，包含过期超时请求的空结果。重放不会再次触发提交通知。
- 不同操作竞争同一文档时串行处理，入锁后重新验证权限与库存。失败会释放进行中的记录。
- 刷新、切换 GM 或缓存淘汰后无法依赖旧 ID 去重。响应丢失或补偿失败时先核实双方库存和余额，再决定是否重试。
