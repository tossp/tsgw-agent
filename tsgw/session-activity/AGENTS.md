# 主会话后台状态

`index.ts` 通过 Pi 已有事件总线提供 `tsgw/v1/session-activity`。仅供普通主会话的扩展读取当前会话，查询不激活模型、不触发唤醒、不续租。没有新增模型工具、HTTP 路由或 Pi SDK 字段。

```ts
pi.events.emit("tsgw/v1/session-activity", {
  respond({ subagentsActive, wakeupsPending }) {
    // 仅两个字段都明确为 false 时，才可判定当前没有这两类后台工作。
  },
});
```

读取为同步快照。无响应代表宿主没有提供结果，不能按空闲处理。`subagentsActive` 包含尚未交付的子代理结果。`wakeupsPending` 按发起会话统计 pending 和 dispatching，调度器不存在、初始化中、失去所有权或不可用时为 null。投递成功或失败均结束等待，快照不代表任务成功，也不会通知源会话。

## 接入清单与升级核对

- `lib/rpc-manager.ts` 的 `startRpcSession()` 在会话专属总线创建后绑定一次，使用当前 SessionManager 的 ID。保持与现有同文件 Node 引入方式一致，供不解析路径别名的 jiti 加载。上游升级时检查新建、重载、侧聊、子代理和 Chat only 的装配边界。
- `lib/agent-session-wrapper.ts` 的 `AgentSessionWrapperOptions`、构造器及 `send` 在命令开始等待前调用 `startRpcSession()` 绑定的 `onUserControl`。prompt、steer、follow_up 经 `tsgw/v1/session-input` 只通知输入到达，不传递正文。普通主会话通过 `tsgw/v1/session-stop` 通知扩展撤销判断，空闲时同样有效。检查重载后单次投递，不替代宿主的停止和清队列行为。
- `tsgw/wakeups/runtime.ts` 的 `WakeupRuntime.hasPendingFrom()` 读取调度器现有内存表。`tsgw/wakeups/AGENTS.md` 与 `tsgw/AGENTS.md` 记录模块职责和索引。
- 未修改的依赖包括 `lib/subagent-runtime.ts` 的 `hasUnsettledSubagentRun()` 和 `tsgw/wakeups/server.ts` 的 `peekWakeupRuntime()`。核对主动取回、通知在途和调度器接管语义。不要在此维护另一份计数、订阅或作业表。

## 验证

```bash
node --experimental-strip-types --test 'tsgw/session-activity/*.test.mjs' tsgw/wakeups/runtime.test.mjs lib/subagent-runtime.test.mjs lib/subagent-parent-completion.integration.test.mjs
node_modules/.bin/tsc --noEmit --incremental false
node_modules/.bin/eslint lib/rpc-manager.ts tsgw/session-activity tsgw/wakeups/runtime.ts
git diff --check
```

使用临时会话、合成模型和隔离调度器。核对事件回调次数、当前会话隔离、待投递与投递中状态，以及调度不可用时的未知结果。查询测试不证明 Goal 自动续跑或真实通道已接通。
