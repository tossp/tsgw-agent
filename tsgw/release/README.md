# TSGW npm 发布

`tsgw-agent` 由 `.github/workflows/tsgw-npm.yml` 发布。包名、CLI、仓库身份和源版本持久化在 manifest 与 lock 中；CI 只为产物赋版本号。上游发布说明见 [docs/release.md](../../docs/release.md)，fork 使用本指南。

## 日常发布

推送到 `tossp/tsgw-agent` 的 `tsgw` 分支触发正式发布。版本为 `0.1.<GITHUB_RUN_NUMBER>`，重试同次运行沿用原版本。源 manifest 和 lock 保持一致，版本只写入 CI 检出目录。完整提交 SHA 记录在 `release.json`。无需手动打标签。

```sh
git switch tsgw
git fetch origin
npm run lint
node_modules/.bin/tsc --noEmit
npm test
git push origin tsgw
```

推送前核对远端分支与 npm 可信发布权限。npm 只发布一次，先更新 `latest`，官方源可见后再将 `next` 指向同一版本。两个标签之间可能短暂存在传播延迟。CLI/Web 检查 `latest`。

安装使用 `npm install -g tsgw-agent`，已有 `@next` 安装可以继续使用原命令。旧 dev 版内置更新器会拒绝跨通道更新，首次切换请通过原 npm 安装方式升级。桌面端从 [GitHub Releases](https://github.com/tossp/tsgw-agent/releases/latest) 下载，[桌面构建说明](desktop.md) 记录打包与验证方式。

### 发布验收

从本次流水线读取实际版本和 SHA，分别检查构建、npm、镜像与 CAT job。需要手动核验时，回读 npm 和国内镜像：

```sh
gh run list --repo tossp/tsgw-agent --workflow tsgw-npm.yml --branch tsgw --limit 5
npm view tsgw-agent dist-tags --json --registry=https://registry.npmjs.org
# 将版本占位符替换为本次发布日志中的值。
npm view tsgw-agent@0.1.N version dist.integrity --json --registry=https://registry.npmjs.org
npm view tsgw-agent@next version dist.integrity --json --prefer-online --registry=https://registry.npmmirror.com
```

官方包元数据要同时包含精确版本和指向它的两个标签。国内镜像还要返回相同的 `dist.integrity`。发布已受理但仍在传播时，继续只读核验。镜像验收以 `mirror` job 摘要中的 `verified` 为准。

## 工作流与产物

工作流的 runner、Actions 和 npm 固定版本以 [YAML](../../.github/workflows/tsgw-npm.yml) 为准，不另维护“最新版本”快照。

| job | 流程与结果 |
| --- | --- |
| `build` | 干净安装 → lint、类型检查、全量源测试和 release/CAT 契约测试 → 派生版本并核对字段 → 生产构建 → 打包 → 从 tgz 全新安装并验证 CLI、登录和原生终端。 |
| `publish` | 只消费同次构建的 `tsgw-npm-<version>` artifact，校验唯一 tgz、`SHA256SUMS`、包身份、版本、通道和 `release.json` 后通过 OIDC 发布；不重新构建。artifact 保留 7 天。 |
| `alias` | 独立等待官方 latest 可见，执行 `npm dist-tag add` 设置 next。若缺少权限，先核实已发布版本仍是 latest，再仅重跑失败任务。 |
| `macos`、`windows` | 各自从同次 npm 产物构建 arm64 和 x64 压缩包。 |
| `desktop-release` | 两个平台及 alias 均成功后，校验四个 zip，创建指向本次提交的 `v0.1.N` GitHub Release。 |
| `mirror` | 双标签更新后，等待官方源可见，按需请求国内镜像同步并回读。验收结果写入本 job 的摘要。 |
| `cat-upload` | 仅 `tsgw` 分支消费同次构建的 S3 原始 JS/map，独立创建 CAT Release 并补传映射。见 [CAT 归档与补传](../cat-monitoring/BUILD.md)。 |

`tsgw` 构建先离线生成并归档 JS/map，S3 保存成功后才移除 npm 构建目录中的 map。S3 归档失败阻断构建；`publish` 和 `cat-upload` 都只依赖 `build`，CAT 上传失败不会阻止 npm 发布。

构建和发布保护覆盖源测试、正式版本、产物摘要和提交 SHA。发布前再次核对分支头，精确版本仅 HTTP 404 放行，禁止降低 latest。首次暂存占位值仅接受 `0.0.0-stage`。CAT 失败后独立补传，不重发 npm。

## 可信发布配置

维护者在 npm 的 Trusted Publisher 中核对：

| 字段 | 值 |
| --- | --- |
| Organization or user | `tossp` |
| Repository | `tsgw-agent` |
| Workflow filename | `tsgw-npm.yml` |
| Environment name | `npm` |
| Allowed actions | `Allow npm publish` 和 `Allow npm dist-tag` |

在 [npm 可信发布设置](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing) 同时启用直接发布与标签管理。CI 固定 npm 11.21.1。两项权限独立，公开读取标签不能验证写权限（2026-12-18 核验，Blinko #1220）。使用 GitHub 的 npm environment、托管 runner 和 OIDC，无长期 npm token 回退。历史初始化工作流仅用于旧版首次暂存，日常发布不使用。

## 排障与收尾

- **版本已存在或发布结果未知**：先核验精确版本、标签和原运行日志，不直接重跑发布或修改 dist-tag。
- **预检网络错误或 5xx**：尚不能确认版本是否存在；恢复后先只读核验，再决定是否重试尚未发布的任务。
- **`latest` 比目标版本新**：拒绝旧运行降级，使用更高的目标稳定版本。
- **`ENEEDAUTH`**：核对包是否存在、可信关系是否有效，以及仓库、工作流文件名、environment、`Allow npm publish`、托管 runner 和 OIDC 权限；不以本机登录或 token 回退绕过。
- **“origin/tsgw moved”**：该运行的提交已不是分支 head，应跟踪新提交对应的运行。
- **注册表 `404`、标签旧值或 `0.0.0-stage`**：区分新版本尚不可见与没有正式版；占位版本不能作为稳定版验收。
- **源测试失败或 `.next/dev`、`.next/server/route-cache` 污染**：修复或使用干净检出，不跳过检查、不从开发 `.next` 打包。
- **CAT job 失败**：分别报告 npm 和 CAT 结果；在其他已授权任务完成后按 [补传规则](../cat-monitoring/BUILD.md) 主动收尾。只使用同次 S3 原件，核实服务端状态后补传，不重建或重发 npm。

## 本地生产验收

优先使用发布 CI。需要本地构建时，使用最终提交的独立 worktree；不在正在开发的工作树运行 `next build`：

```sh
git worktree add --detach ../tsgw-build HEAD
```

未提交改动不在该快照中。验收前核对 HEAD、manifest/lock 和全部未跟踪文件；存在污染则停止，不删除他人成果。构建目录不得带有 `.next`、宿主 `.env*`、npmrc、共享依赖软链或活动 dev 锁。完成后移除干净的临时 worktree。

测试层隔离要求：

1. 使用 `createSmokeEnvironment()` 创建私有 HOME、agent、XDG、临时目录、npm cache 和双 npmrc；只显式传入工具链 PATH、语言和已安装的 Chromium 缓存。不继承宿主运行时、代理或凭据，依赖通过 `npm ci --include=dev` 独立安装。
2. 构建前异步启动 `startCatCapture()`，把 `capture.env` 传给构建子进程，保持父事件循环可用；结束时检查 `capture.assertClean()` 并关闭收集器。测试只重定向传输，不改变固定 DSN、默认监控或 tgz 字节，不向真实 CAT/S3 上传。
3. 对空产物目录依次运行 `node tsgw/release/pack.mjs <outDir>` 和 `node tsgw/release/smoke.mjs <outDir>`。pack 拒绝 dev/敏感文件并要求生产 BUILD_ID；smoke 从同一 tgz 全新联网安装，不软链源依赖、不跳过 PTY。
4. npm 12 的生命周期放行只在临时 userconfig 精确匹配已验 tgz 的 `file:<绝对路径>` 与 manifest 指定的 node-pty 版本；不全局放开脚本。必要的 macOS helper 权限修复仍须执行；npm 11 保持既有行为。
5. Node 原生 HTTP/fetch 与浏览器 CAT 请求均在测试层截获，漏网 DNS、pageerror、安装或服务异常仍失败。服务组、PID、端口及 PTY 分别核验清理；非预期晚期退出不能判成功，leader 退出也须回收其子进程。

隔离只约束测试启动器与夹具，不是操作系统沙箱，安装仍访问公开 npm registry。失败夹具保持私有权限，可能含随机测试凭据，不直接上传；成功移除安装/HOME 夹具。报告保留日志、退出状态、截图及仅含通道/条目类型的 CAT 摘要，不保存 envelope 正文。详细实现约束见 [模块规则](AGENTS.md#宿主依赖与打包约束)。

独立隔离回归不执行完整 build/pack/install smoke，也不向真实 CAT 上报：

```sh
node --test tsgw/release/smoke-isolation.test.mjs tsgw/release/smoke-install-scripts.test.mjs tsgw/release/smoke-lifecycle.test.mjs
# 必须预先提供已安装的 Chromium 缓存。
PLAYWRIGHT_BROWSERS_PATH=<现有浏览器缓存> node --test tsgw/release/smoke-browser-regression.mjs
```

浏览器回归在安装 Chromium 后单独执行，普通源测试不隐式要求浏览器。Linux 安装冒烟不能替代 macOS/Windows、真实供应商、生产 CAT 摄入或事件堆栈还原的专项验证。
