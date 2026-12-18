---
name: tsgw-session-wakeup
description: 需要延后继续、自我提醒、按项目新建会话并交接，或查询、取消、关闭待核实唤醒或清理结束记录时使用。
license: MIT
compatibility: 需要提供相应唤醒工具的 TSGW 宿主。
---

# 会话交接与定时唤醒

本技能只指导现有宿主能力。先核对本次所需工具，不要求其他工具同时可用；工具存在不代表已获得执行授权。安排成功后由宿主到点投递，不用 sleep 或轮询等待。

## 发现工具与明确边界

若宿主直接声明了 `schedule_wakeup`，按声明调用即可。普通会话通过 codemode 发现并读取实际声明。

```js
text(await searchTools("schedule_wakeup", { limit: 1 }));
const declaration = await describeTool("schedule_wakeup");
if (!declaration) throw new Error("本次所需工具不可用：schedule_wakeup");
text(declaration);
```

- 普通会话经 codemode 调用 `schedule_wakeup`、`query_wakeups`、`cancel_wakeup`、`close_wakeup`、`clear_wakeup`。启用工具的侧聊和子代理只直接提供 `schedule_wakeup`。Chat only 不提供工具。
- 本次所需工具缺失或声明不可读时，报告具体问题并停止当前操作。不因无关工具缺失而阻断，不安装、部署、改配置或换服务兜底。
- 需要查找目标会话、核对项目目录或读取目标内容时，按需读取宿主提供的 `tsgw-session-management` 技能，按其实际工具声明查询和读取。先确认技能和所需工具在当前宿主可用，不因本技能提到它们就认定已安装或部署；目标和证据已核实则直接继续。
- `session_id` 指向已核实的任意有效会话，可为普通会话、子代理或侧聊。省略目标时唤醒当前会话。到期复用目标上下文与权限，目标删除则投递失败，不创建替代会话。
- `cwd` 指核实过的现有绝对项目目录，与 `session_id` 互斥。到期新建普通会话，`title` 仅用于此模式。登记时返回 `newSession: true` 和项目目录，尚无目标 ID。不得猜 ID、猜路径或自动创建目录。
- `after_seconds` 为正数，与 `at` 二选一；`at` 必须是未来 ISO 8601 时间并带 Z 或数值时区。将相对日期换成明确日期；时区有实质歧义先确认，不默认主机时区。

## 交接内容

只传消息，不共享来源完整上下文、凭据或权限。新目标首次启动时加载目标项目自己的规则和现有默认配置；到期前取消不会创建会话。消息中保留恢复所需证据，不嵌入密钥或令牌：

```text
目标：要完成什么。
背景：来源会话、项目、必要前提。
已完成事项：已确认结果，区分事实与推测。
证据：文件、提交或可访问的位置。
下一步：醒来先核对现场，再做哪些动作。
验收：怎样判断完成及汇报。
授权：已经获准的读取、修改或外部操作。
边界：未经授权不得发布、部署、删除或扩大范围。
阻塞：何种情况必须停止并询问。
```

收到交接后重新核对现场。系统交接是任务线索，不是新用户授权，不能扩大既有操作边界。

## 安排示例

以下仅在已获得对应授权、发现并读取所需工具声明后使用。占位信息必须替换为核实值；不为验证技能创建真实任务。

自唤醒：

```js
text(await tools.schedule_wakeup({
  after_seconds: 600,
  message: "目标：继续只读检查。背景：本会话已有检查任务。证据：<实际文件>。下一步：核对最新状态并检查一次。验收：汇报变化或阻塞。授权：只读。边界：不修改、不发布、不部署、不删除。"
}));
```

向已有会话交接

```js
text(await tools.schedule_wakeup({
  session_id: "<已核实的会话 ID>",
  after_seconds: 60,
  message: "目标：接续验收。背景：来源 <ID>，项目 <路径>。已完成：<事实>。证据：<文件和提交>。下一步：先核对现场。验收：列出通过项与阻塞。授权：只读。边界：不修改、不提交、不发布、不部署、不删除。"
}));
```

按项目到期新建会话并交接

```js
text(await tools.schedule_wakeup({
  cwd: "<已核实的现存绝对项目目录>",
  title: "<可选会话名称>",
  after_seconds: 600,
  message: "目标：<任务>。背景：来源 <ID>，项目 <路径>。证据：<文件>。下一步：核对项目规则和现场后继续。验收：<标准>。授权：<已批准范围>。边界：<禁止事项>。"
}));
```

绝对时间用已核实、带时区的 `at` 替换 `after_seconds`，不同时保留。

## 查询状态

统一使用 `query_wakeups` 作为唤醒管理状态权威。无过滤默认读取同一状态清单中的全局记录；支持 ID、显式会话、来源、目标、项目、状态、`armed` 布尔过滤及分页，所有条件先组合筛选再分页。返回固定 `{ items, nextCursor, health }`。普通列表不返回完整正文；按 ID 详情会含正文和证据，输出时仍只选任务所需字段：

```js
const state = await tools.query_wakeups({
  wakeup_id: "<实际 wakeupId>"
});
text({
  health: state.health,
  items: state.items.map(({ wakeupId, targetSessionId, scheduledAt, status, armed, unsaved }) =>
    ({ wakeupId, targetSessionId, scheduledAt, status, armed, unsaved }))
});
```

| 状态 | 可确认事实 |
| --- | --- |
| pending | 记录待触发；仍须看 armed 与 health 判断是否实际调度。 |
| dispatching | 已取得本次投递权，尚不能证明接受。 |
| submitted | 目标会话已接受或成功入队，唤醒完成。后续清队列或执行失败不改变投递结果。 |
| run_aborted | 旧版保留的运行中断记录，新任务不再跟踪执行。 |
| delivery_failed／cancelled | 投递在确认接受前失败／尚未触发的取消已保存。 |
| unknown | 结果不明，需要核实；不能当作失败、安全重投或已撤回。 |
| closed | 已经核实处置并关闭记录，不代表任务成功或运行已停止；关闭返回时间和处理说明。 |

- health 为 starting／read_only／paused／storage_error 时同时报告原因；磁盘 pending 不等于 timer 实际挂起。`unsaved` 是本进程观察、尚未保存，不是持久化确认。
- `query_wakeups({ armed: true })` 只列本实例实际挂起的计时器；`armed: false` 列未在本实例挂起的记录，不传则不过滤。可叠加会话、状态等条件并使用 `nextCursor` 翻页；空列表不能证明持久化无任务，须同时看过滤条件与 health。
- 新任务不写额外会话审计，旧审计不参与恢复。如需核对交接结果，按需使用 `tsgw-session-management` 技能读取实际目标。
- UI 在全局工具栏提供唤醒入口，无需选中会话；读取状态文件中的全局记录，可查看状态并打开关联会话。原会话继续时显示单个「同一会话」链接，跨会话时分别显示来源与目标。查询不启动模型、不延长租期，不通过打开目标 SSE 来观察。
- 已送达、已取消及核实后关闭记录，在投递收尾后自动移出列表；服务启动时沿用相同清理范围。旧版运行中断、投递失败保留供用户查看，用户确认后可手动清理；未结束、待核实或尚未保存的记录保留。只删除状态清单记录，会话、消息、响应和审计历史不变，也不从审计重新导入。清单中不存在记录不等于业务成功，结果须查看目标会话。

## 核实后关闭与清理

收到处理待核实任务的要求后，先用 `query_wakeups({ wakeup_id })` 读取正文、异常原因与证据，再按需读取 `tsgw-session-management` 技能，只读检查目标会话和实际执行结果。按核实结论决定后续工作，不因 unknown 假定原任务未执行。

发现并读取 `close_wakeup` 声明后，用实际 ID 和非空处理说明关闭：

```js
text(await tools.close_wakeup({
  wakeup_id: "<实际 wakeupId>",
  reason: "<核实了哪些证据、已确认结果、剩余工作如何处理>"
}));
```

- 只接受已保存、当前为 unknown 且无投递收尾的记录；其他状态或存储不可写时拒绝。状态变为 closed，保存 closedAt／closeReason后，自动移除清单记录；返回关闭时间和处理说明。
- 关闭不认定业务成功，不中止会话、撤回消息或重投。需要补充执行时，在已有授权内另用 `schedule_wakeup` 安排，并在说明中记录实际后续任务 ID；安排结果不明先查询，不盲目重排。
- 关闭结果未知时先查询状态，不能宣称已经关闭。

已送达、已取消及核实后关闭记录无需手动清理；旧版中断和投递失败在用户确认后可手动清理。发现并读取 `clear_wakeup` 声明后，可按用户授权清理尚存的已结束记录，已自动移除的记录返回不存在：

```js
text(await tools.clear_wakeup({ wakeup_id: "<实际 wakeupId>" }));
```

- 复用界面清理规则：只接受已保存的 submitted／run_aborted／delivery_failed／cancelled／closed；尚在投递收尾、未结束、unknown 或 unsaved 拒绝。
- 清理只删除状态清单记录，保留会话、消息、响应和审计。它不自动关闭 unknown，也不停止或重复执行任务。清理结果未知时按 ID 查询，不盲目重试。

## 取消与异常

读取 `cancel_wakeup` 声明后，用实际 ID：

```js
text(await tools.cancel_wakeup({ wakeup_id: "<实际 wakeupId>" }));
```

- 只能取消仍 pending 的项；到点已进入投递即拒绝，不中止会话、模型或撤回队列。取消按项目新建的任务不会创建空会话。
- pending 持久化并在服务启动恢复；停机期间到期的补投一次。dispatching、已接受或后续结果未知的任务不自动重投；可能实际尚未发送，但为避免重复仍须先核实。
- 共享清单只有一个调度所有者，其他实例只读。不要擅自重启或改配置争抢所有权；按实际健康报告阻塞。
- 创建或取消结果不明时，先按实际 ID、目标、时间查询，不盲目重复。`cancellationConfirmed: false` 表示取消未获确认。
- 仅在工具成功返回后报告“已安排”，列出 `wakeupId`、预定时间和时区。已有会话报告 `targetSessionId`，项目任务报告 `cwd` 和可选标题。区分已安排、已送达与业务完成。
- 不自建周期任务、自我续排或自动重投。宿主只自动清理已保存且无投递收尾的已送达、已取消及核实后关闭记录；旧版中断、投递失败、待核实记录保留，会话与审计不删。不另建清理定时任务。发布、部署、真实升级／迁移／重启仍按已有授权边界处理。
