# TSGW npm 发布与更新通道

## 范围与入口

本模块集中维护 fork 的版本派生、打包校验、安装冒烟、发布工作流契约测试，以及 CLI/Web 共用的包身份和更新通道规则。`tsgw` 是唯一正式发布分支，`latest` 和 `next` 指向同一个 npm 版本。操作说明见 [README.md](README.md)，CAT 归档与独立补传见 [BUILD.md](../cat-monitoring/BUILD.md)。

- `version.mjs`：`deriveRelease()`、`prepareVersion()`；默认以调用者工作目录为项目根，仅 CI 赋值版本字段。
- `verify-version.mjs`、`verify-artifact.mjs`、`publish-guard.mjs` 分别核验 CI 版本改动、发布产物与提交身份、registry 状态及防降级条件。
- `mirror.mjs`：独立验收官方 npm 与国内镜像，按需发一次同步请求，并回读标签、版本和完整性。运行仅依赖 Node 和仓库 manifest。
- `pack.mjs`：`verifyPack()`、`readPackResult()`、`packRelease()`；校验生产构建和包内容，生成原有归档与摘要。
- `smoke.mjs`：安装已打包产物，在独立临时 prefix 中验证 CLI、生产启动、登录和原生终端；`terminal-output.mjs` 重组 SSE 输出。
- `smoke-environment.mjs`：仅测试子进程的环境允许列表、私有 HOME/agent/npm cache/双 npmrc，以及基于已验 tgz 精确 file 来源的临时 npm 12 生命周期放行；不继承宿主运行时、代理或凭据。
- `smoke-lifecycle.mjs`：记录服务退出码/信号和主动关闭状态，收尾本次独立 CLI/Next 组，逐项复核 PID/PTY/端口并统一执行 smoke 成功判定。非预期晚期退出不能变成成功；leader 已退出也仍清理其组。
- `smoke-cat.mjs` / `smoke-cat-preload.cjs`：仅验收进程的回环收集器、Node 原生 HTTP/fetch 重定向、DNS 漏网失败记录和浏览器 context 路由；原始 envelope 只在内存中，不改产物/固定 DSN/默认监控。
- `smoke-isolation.test.mjs`：真实 Node SDK 默认 transport、未捕获异常退出码、环境及漏网失败封闭回归；`smoke-install-scripts.test.mjs` 核验当前 npm 的真实 matcher，并离线安装无依赖合成 tgz 验证 postinstall；`smoke-lifecycle.test.mjs` 使用真实晚期退出、独立组与持端口子进程验证清理及最终成功判定。`smoke-browser-regression.mjs` 为真实 browser-init/Next SDK 的独立 Chromium 回归，不由需要先装浏览器的普通源测试入口隐式执行。
- `index.js` / `index.d.ts`：原生 CommonJS 公共 API（外部使用模块根路径或显式 `index.js`，不保留旧文件转发壳）；包身份、SemVer、统一的 `latest` 更新检查、注册表元数据与源码链接。JS 保持原生 CommonJS，根 manifest 固定从 `../../package.json` 加载，不依赖 cwd、TypeScript 转译或 Next 编译。
- `*.test.mjs`：真实实现、工作流内联脚本及临时 fixture 测试；不向 npm/CAT 发布或请求真实镜像同步。

CAT 归档和补传属于 `../cat-monitoring/`；登录与 Playwright 登录辅助属于 `../login2/`。上游容器发布 job、触发条件、权限、OIDC、并发、网络参数和凭据边界保持原行为；Docker runtime 补齐 fork 运行期资源。不提供旧路径兼容空壳。

## 模块外接入与共享修改

| 文件 / 位置 | 必要接线及原因 |
| --- | --- |
| `bin/pi-web-options.js`：`getHelpText()` | 从本模块原始 CJS 读取命令名，CLI 无需编译即可运行 |
| `bin/pi-web-update.js`：`fetchLatestVersion()`、`getInstallKind()`、`runNpmInstall()`、`runUpdate()` | 以当前包和通道检查及安装更新；仅解析 npm 全局根的链接，拒绝链接到源码的包自动更新；保留上游 `realpathOrSelf()`、npm 调用、运行状态与 npx 守卫 |
| `bin/run-records.js`：`isRecordProcess()` | launcher 在 POSIX 增加 `tsgw-agent` 识别，保留 `pi-web`、Next 子进程和 Windows 判定 |
| `app/api/app-update/route.ts`：`NPM_LATEST_URL`、`fetchLatestVersion()` | Web 更新端点以本模块选择包及通道，使用上游刷新缓存、超时及响应契约；`PI_OFFLINE` 或 `PI_WEB_SKIP_VERSION_CHECK=1` 时跳过请求 |
| `lib/rotate-preview-secrets.test.mjs` 的 `makeInstall()` | 模拟安装包含 CLI 所需的 `tsgw/release/index.js` 和 semver，验证完整安装能启动、轮换失败拒绝启动。 |
| `lib/pi-web-options.test.mjs`、`lib/pi-web-cli-commands.test.mjs` | CLI 名称随 manifest；宿主保留安装方式与更新决策测试，本模块 `release.test.mjs` 验证稳定版更新、版本比较和真实全局根链接及源码包链接场景 |
| `.github/workflows/publish.yml`：`jobs.npm.if` | 上游 npm job 只允许 `agegr/pi-web`；保留 `check-tag` 和 `container` job |
| `.github/workflows/tsgw-npm.yml`：`build`、`publish`、`alias`、`mirror`、`cat-upload` job | `0.1.<run_number>` 单版本双标签、源测试、版本派生、打包、安装冒烟、产物完整性、发布守卫及 OIDC；`Release helper tests` 逐模块确认 release/CAT 测试非空再显式运行；仅发布成功后启动独立镜像验收，CAT 归档和补传沿各自 job 边界 |
| `.github/workflows/tsgw-npm.yml` 的 `macos`、`windows`、`desktop-release` | 复用 npm 包并校验四个 zip，发布同提交的 GitHub Release。桌面工作流、打包脚本、启动器、资源及升级检查见[桌面接入清单](desktop.md) |
| `.github/workflows/tsgw-npm-bootstrap.yml`：新 `stage` job | 新包初始化使用已验收 artifact、精确身份校验和临时凭据一次性暂存，独立于日常 OIDC 发布 |
| `Dockerfile`：`runtime` stage 的 `COPY`、`RUN` | 定向补齐 CLI/CAT 原始入口及两模块技能资源；以最终镜像的非 root 用户、生产依赖执行 CLI `--version`、Next 生产配置加载和技能文件检查 |
| `package.json`：包身份、源版本、`bin`、`publishConfig`、`files`、`scripts.test` | 源代码持久化 `tsgw-agent` 包与命令名、仓库链接及独立版本；原始运行时文件与模块正式文档入包；`npm test` 发现 release 在内的全部模块 |
| `package-lock.json`：根 `name`、`version`、`packages[""].name/version/bin` | 与源 manifest 同步；CI 仅派生产物版本 |
| `e2e/run.mjs`：测试服务启动环境 | 设置 `PI_WEB_SKIP_VERSION_CHECK=1`，使导航回归独立于公开 registry 及初始占位版本 |
| `lib/plugin-updates.test.mjs`：项目 npmrc 回归 | 隔离 `npm test` 继承的 registry 环境覆盖，保留真实本地 registry 断言 |
| `tsgw/AGENTS.md`：公共入口、文档与测试发现约定 | 常规测试覆盖全部模块，CI 对 release 与 CAT 另保留显式非空测试入口 |
| 根 `README.md`、`AGENTS.md`、`e2e/README.md` | fork 包名、安装通道、发布说明与测试入口的索引；保留上游文档正文，登录与 CAT 说明链接对应模块 |

上游 `lib/app-update.ts` 及 `lib/app-update.test.mjs` 原样保留，fork 的稳定版 SemVer 行为由本模块负责。

## 宿主依赖与打包约束

- CLI 宿主：`bin/pi-web.js`、`pi-web-commands.js`、`pi-web-options.js`、`pi-web-update.js`、`run-records.js`、`process-lifecycle.js`；仍使用宿主的全局 npm / npx 判断、运行记录和进程生命周期。
- Web 宿主：更新路由、`lib/api-types.ts`、`NEXT_PUBLIC_APP_VERSION`、`PI_WEB_SKIP_VERSION_CHECK`、`PI_OFFLINE`、`createRefreshingCache()`；保留上游接口与缓存行为。
- 根 `package.json` / lock 持久化包身份、依赖和源版本；依赖既有 `semver`，不增加依赖。
- `files` 必须包含 `tsgw/release/index.js`、`tsgw/cat-monitoring/next-config.mjs`、`tsgw/login2/README.md`、`tsgw/release/README.md` 和 `tsgw/cat-monitoring/BUILD.md`，以及 wakeups 和 session-management 的 `skills/`。CAT 的原始配置由包内 `next.config.ts` 直接加载，CLI 直接 require release 的原生 CJS，技能由运行期扩展发现，不能只依赖 `.next` 编译结果。Docker runtime 同样定向复制这两个原始入口及两个技能目录，并在生产依赖裁剪后的最终阶段执行加载检查。
- 包内继续要求生产 `.next/BUILD_ID`、登录路由、既有公开资产（包括连线播报 `pi-connected.mp3` 在内的全部六段音频）和文档。`verifyPack()` 检查所有必需文件，smoke 通过 HTTP 检查六段音频实际可访问。归档/冒烟依赖 npm、Git、tar、Playwright Chromium、原生 PTY；构建与打包必须使用干净 CI 或隔离目录，不能污染开发 `.next`。
- CI 保持源测试先于版本派生、同一次产物打包/冒烟/发布、CAT 归档先于移除 map、CAT 补传与 npm 发布互不依赖；初始化仍仅消费已验收产物。
- smoke 的全局式 npm 安装仍联网解析公开 registry 依赖并执行必要生命周期；npm 12 只在临时 userconfig 精确允许已校验 tgz 的 `file:<绝对路径>` 来源与源 manifest 指定的 node-pty 版本，不用 manifest 名称/版本代替 file 来源，不全局放开。npm 11 保留原生命周期行为；本包的 macOS helper 权限修复不得跳过。安装阶段不拿到测试密码或 Node preload。
- 服务启动前传入测试 preload（经 NODE_OPTIONS 覆盖 CLI 的 Next 子进程），浏览器页面创建前安装 context route 并禁用夹具 Service Worker 绕过。当前 SDK `@sentry/node/build/cjs/transports/http.js` 使用原生 `https.request`；升级须重新核验，不能只拦 fetch。漏网 CAT DNS 或本地收集错误令验收失败，不吞原始 pageerror/退出码。
- smoke 使用回环临时端口；POSIX `detached:true` 使本次 CLI PID 成为 PGID，`bin/pi-web.js` 的非 detached Next 子进程继承该组。清理只对这个已知组执行有界 TERM/KILL，不发现或终止实际服务。无论 leader 是否活着，均清理该组，再逐项复查本次 Node PID、端口复用、PTY DELETE/404 与真实 shell PID 退出；一项失败不能跳过其余核查。报告写独立临时目录（含 `server-exit.json` 的退出码/信号/主动关闭状态），成功删除 HOME/prefix；失败保留 0700 fixture，包含随机测试凭据的可能性不能据此上传。日志只移除本次已知密码/Basic/Cookie 值，不新增产品脱敏策略。

## 升级检查

1. 核对 CLI 入口仍直接支持 Node CommonJS，根 manifest 定位正确；Web 编译能找到随文件迁移的 `.d.ts`。
2. 核对包身份/通道、版本派生、lock 字段以及工作流触发、权限、OIDC 和上游容器行为无漂移。
3. 检查 `next.config.ts` 原始导入、CLI 原始 require 及技能资源全部在 npm `files` 和 Docker runtime 定向复制清单中；Docker 最终阶段的生产配置加载与 CLI 检查必须成功。不要以 Next 编译成功替代安装后可用性检查。
4. 检查 `npm test` 的 `tsgw/**/*.test.mjs` 发现包括 release 在内的全部模块；CI 显式发布测试入口对 release 与 CAT 两模块均非空且不跳过既有用例。
5. 核对 smoke 的 `../login2/login2-start.mjs`、登录资产/API、终端 SSE 和安装目录契约仍符合宿主。
6. 核对模块文档、固定根索引和打包断言引用当前路径。

## 验证

在项目根运行：

```sh
node --test tsgw/release/*.test.mjs tsgw/cat-monitoring/*.test.mjs
# 单独运行；要求预装匹配的 Chromium，PLAYWRIGHT_BROWSERS_PATH 显式指向现有缓存。
node --test tsgw/release/smoke-browser-regression.mjs
node --test lib/pi-web-cli-commands.test.mjs lib/pi-web-options.test.mjs lib/app-update.test.mjs
node_modules/.bin/eslint tsgw/release bin/pi-web-options.js bin/pi-web-update.js app/api/app-update/route.ts lib/pi-web-cli-commands.test.mjs lib/pi-web-options.test.mjs
node_modules/.bin/tsc --noEmit
node bin/pi-web.js --version
node bin/pi-web.js --help
```

验收要求：上述测试保留既有发布契约与真实行为保障；稳定版更新、双标签验收、异常元数据拒绝、发布保护与包内原始 helper 校验通过。`npm test` 不排除 release，CI 同时显式执行 release 与 CAT，不能用单一入口通过冒充全部验证完成。

开发工作树不执行 build。真实打包安装冒烟、发布、部署或提交需对应授权；完整生产安装验收使用干净 CI/隔离环境。验证流程与发布结果核验见 [README.md](README.md)，CAT 收尾见 [BUILD.md](../cat-monitoring/BUILD.md)，不另建台账。
