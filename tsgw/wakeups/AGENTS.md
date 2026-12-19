# Wakeups 模块规则

## 入口与文档

- 浏览器经 `@/tsgw/wakeups` 的 `index.ts` 使用 `WakeupPanelTrigger` 和纯数据类型。入口由宿主传入 `open/onToggle/onClose` 与 `panelHost`，模块将全局任务列表及已结束记录的清理操作挂入共享顶栏面板槽位，入口不依赖选中会话。
- Node 宿主经 `@/tsgw/wakeups/server` 使用工具注册、runtime、查询和终态清理；浏览器不得导入 Node 入口。
- 技能资源位于 `skills/tsgw-session-wakeup/SKILL.md`。当前行为、数据流和取舍见[设计文档](../../docs/tsgw-wakeups-design.md)；工具调用说明以技能为准。

全局顶栏入口常驻，首次成功读取后显示已加载数量。展开且页面可见时立即读取，随后每 2.5 秒刷新。`refreshKey` 变化仅在面板展开且页面可见时触发读取。收起或隐藏页面会停止轮询并取消在途列表读取，展开状态下回到可见页面会立即读取。

## 实现职责

| 文件 | 职责 |
| --- | --- |
| `extension.ts` | 普通会话的五个工具与技能资源，侧聊和子代理的单独调度工具。 |
| `scheduler.ts` | 进程内计时器；持久化和恢复由 runtime/store 负责。 |
| `types.ts`、`runtime.ts` | 状态和健康类型；调度、取消、投递、持久化、恢复、查询与终态自动清理。`hasPendingFrom()` 供[主会话状态查询](../session-activity/AGENTS.md)只读检查发起方的待投递和投递中任务，不读取文件。 |
| `store.ts`、`ownership.ts` | 版本化清单校验、原子保存、单 owner 锁和失锁通知。 |
| `host.ts` | 调用会话管理模块取得目标，发送 SDK 通知并确认接收或入队。 |
| `query.ts`、`server-query.ts` | 工具/API 共用过滤、分页、详情和健康投影，以及已有 owner 的终态清理入口；查询不初始化 runtime。 |
| `cleanup.ts` | 已保存终态的手动清理资格及正常结束／取消／核实关闭的自动清理资格；不包含服务端依赖。 |
| `ui.tsx`、`ui-view.ts`、`ui.module.css` | 全局面板、单条清理、按需详情、三语文案和响应式样式。模块无本地字典的界面语言回退到英文。 |
| `*.test.mjs` | 模块实现、SDK/宿主集成、UI、资源和存储验证。 |

恢复以 `getAgentDir()/integrations/wakeups/state.json` 为准。只恢复 pending，逾期补投一次。遗留 dispatching 转为 unknown，等待核实。失锁或状态写入失败暂停调度。目标接收或成功入队即完成，保存 submitted 后自动清理。不观察回复、分支或运行结果。旧状态兼容和异常记录处置见设计文档。普通会话的五个工具通过 codemode 调用。启用工具的侧聊和子代理只直接注册 `schedule_wakeup`。Chat only 仍不注册工具。

## 模块外接入清单

修改以下接入点时同步检查本表及其宿主升级契约；上游文件只保留必要接线。

| 文件 | 函数或位置 | 接入职责 |
| --- | --- | --- |
| `lib/rpc-manager.ts` | `initializeWakeups()`、`SUBAGENT_CONTROLLER`、`startRpcSession()` | 主会话事件总线通过 `peekWakeupRuntime()` 查询既有调度器。注入会话查找、严格重开和新建入口。普通会话注册管理工具，侧聊和重开子代理只增加调度工具。 |
| `lib/subagent-runtime.ts` | `SubagentRuntimeDependencies.wakeupExtension`、`start()` | 启用工具的子代理在启动时获得调度工具，维持原工具和资源范围。 |
| `lib/side-session.ts` | `sideExecutableToolNames()` | 侧聊边界消息及工具策略允许安排唤醒。直接声明可能使工具列表与父会话不同。 |
| `e2e/side-session.mjs`、`e2e/run.mjs` | 侧聊浏览器回归检查实际激活的工具声明及单独调度入口，执行权限由宿主策略集成测试核验。 |
| `lib/side-session.test.mjs`、`lib/rpc-manager-side.integration.test.mjs` | 侧聊工具及边界测试 | 同步新增调度工具的预期，保留写工具和 Chat only 限制。 |
| `lib/agent-session-wrapper.ts` | abort／`clear_queue` | Stop/Recall 只中止未提交的唤醒准备，常规 SDK 事件不接入唤醒模块。 |
| `lib/agent-session-wrapper.ts`、`lib/rpc-manager.ts` | `RpcSessionStartOptions.requireExistingSession` 及实际 open 前 | 定时投递严格重开并核对 ID，禁止 SDK 为已删目标创建替代文件；其他调用保持原语义。 |
| `lib/agent-session-wrapper.ts` | `acquirePromptAdmission()`、`shellRunning`、`beginCustomMessageSubmission()` | 共用宿主受理、shell 状态与 `finishPendingPrompt()` 收尾。压缩期间让出受理锁，等待宿主先恢复暂存消息。 |
| `tsgw/session-management/index.ts`、`notification-target.ts` | `createNotificationTargets()` | 会话管理模块负责目标解析和新建，详见[接入规则](../session-management/AGENTS.md)。 |
| `instrumentation-node.ts` | `registerNodeInstrumentation()` | Node 服务启动时初始化恢复；错误写日志，不改其他 instrumentation 初始化。 |
| `app/api/tsgw/wakeups/route.ts`、`[wakeupId]/route.ts` | GET；详情路径 DELETE | 查询统一投影、禁缓存、非法过滤返回 400；DELETE 仅由已有 owner 清理单条已保存终态，未知记录 404、非可清理状态 409、不可写 503，不访问会话。 |
| `components/AppShell.tsx` | 模块 import、全局顶栏、`activeTopPanel`/`toggleTopPanel`、共享面板槽位 | 接入独立 wakeup 按钮、受控开关及 portal 容器，沿用共享顶面板互斥和布局；任务列表与会话链接由模块渲染。 |
| `lib/message-display.ts` | `isMessageGroupAnchor()` | 让 wakeup 通知保持独立消息锚点，不改写其他上游分组语义。 |
| `Dockerfile`、`tsgw/release/pack.mjs` | `runtime`、`verifyPack()` | 验证调度技能同样进入容器和 npm 包。 |
| `package.json` | `scripts.test`、`files` | 发现 `tsgw/**/*.test.mjs` 并将技能资源包含在包中。 |
| `AGENTS.md`、`tsgw/AGENTS.md`、`docs/agents/tools.md`、`side-sessions.md`、`subagents.md` | 模块索引 | 记录调度工具可见范围和上游差异，链接模块规则。 |
| `docs/tsgw-wakeups-design.md` | 当前设计 | 维护用户目标、数据流、状态语义与设计限制。 |

## 宿主依赖与升级复核

- `lib/session-reader.ts` 提供文件头读取、路径解析、会话路径缓存和列表缓存；`lib/allowed-roots.ts` 提供文件访问根。新会话仅调用现有 helper，不在模块外复制缓存或路径策略。
- 唤醒模块不解析会话记录，不追加审计。旧任务按原 ID 投递，只有明确指定项目时才允许到期新建。严格重开在 `SessionManager.open()` 前核对文件和 ID。沿用 `evictIfDiskAhead()` 淘汰落后于磁盘的空闲 wrapper，核对 CLI 追加后的分支连续性。
- SDK 的 `custom_message` 进入模型上下文。保持现有扩展 API，验证空闲和忙碌会话能及时确认，Stop 能中止未提交准备。
- `clearQueue()` 不提供逐条 custom 通知标识；不得据其结果展示逐条已撤回。调度 owner 锁不解决多进程同时写同一会话，也不保证恰好一次执行。
- Node instrumentation、进程信号、HMR 复用、`proper-lockfile` stale/update 与原子文件写入方式变化时，复核恢复、失锁暂停和旧 owner 禁写约束。
- codemode exposure、显式激活及恢复工具集、资源发现/重载和 launcher 包根 cwd 变化时，复核工具可见性。Pi 1.9 通过 `api()` 提供工具声明和调用指引，集成测试从真实 codemode 脚本核对。npm `files` 变化时，确认技能资源仍进入包。
- `message-display.ts` 的 wakeup 锚点应与上游通知分组逻辑并存。未来计时器不计入 `subagentsActive`，不改变上游轮次完成语义。
- 顶栏 `activeTopPanel`、共享容器定位、窄屏 More、Agents/侧聊和 MiniStrip 行为变化时，复核 wakeup 互斥接线；面板内部继续由模块实现。`ui.test.mjs` 运行真实 React 与隔离 Chromium；`e2e.mjs` 在本 worktree 独占 Next dev 中核验真实 AppShell，仅用合成会话、隔离状态文件与本地 CAT 拦截，验证真实查询／清理 API 及界面交互。

## 验证命令

以下命令在仓库根目录运行，按改动范围选用；开发工作树禁止执行 `next build`。

```bash
node --experimental-strip-types --test "tsgw/wakeups/*.test.mjs" "tsgw/session-management/*.test.mjs" lib/side-session.test.mjs lib/rpc-manager-side.integration.test.mjs app/api/sessions/rename-route.test.mjs lib/message-display.test.mjs
node_modules/.bin/tsc --noEmit --incremental false
npm run lint
npm test
git diff --check
# 显式浏览器回归：本 worktree 无其他开发服务，安装本地 Chromium
node tsgw/wakeups/e2e.mjs
```

存储性能测量为显式操作，不属于默认测试：

```bash
WAKEUP_STORE_BENCHMARK=1 node --experimental-strip-types --test tsgw/wakeups/store.performance.test.mjs
```

验证应覆盖持久化故障与暂停、owner 竞争和失锁、未知不重投、核实关闭及清理工具、已送达及 closed 重启不重投、目标删除不重建、SDK 空闲接收及忙碌入队后立即完成、Stop/MCP/admission、任意有效 ID 的投递、侧聊和子代理双向唤醒、项目到期新建与取消不建、只读 API 与健康分页、送达／取消／核实关闭实时及启动自动清理、旧版中断／投递失败重启仍保留并可手动清理、全程不追加会话审计、清理失败暂停及重启不复活、技能打包以及 UI。测试仅使用临时 agentDir、项目、faux provider 和隔离浏览器；不得向真实模型发送请求或操作真实 wakeup 状态。真实升级、pending 迁移、服务重启、发布和部署均按各自授权边界处理。
