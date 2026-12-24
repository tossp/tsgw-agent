# 通知单卡关闭回归

Pi Web v0.25.0 已提供关闭按钮、暂停与退出动画。沿用上游 NoticeShelf、useNoticeQueue 和 noticeReducer，移除 fork 的重复按钮与 Hook。关闭时按上游逻辑短暂淡出，页面隐藏时暂停计时。

唯一外部样式改动在 `app/globals.css` 的 `.notice-shelf-close`，保留桌面和触屏的 44px 点击区域。升级时检查按钮类名、焦点顺序、关闭动画和待显示通知补位。

在没有其他 Next 开发进程的工作树运行 `node tsgw/notice-dismiss/e2e.mjs`，通过夹具扩展的 `ctx.ui.notify` 验证桌面键盘和手机触屏关闭。队列和计时逻辑由上游 `hooks/useNoticeQueue.test.mjs` 覆盖。
