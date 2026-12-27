# TSGW Agent 桌面打包

macOS 与 Windows 桌面版使用 TSGW npm 流水线已经构建及验收的同一份 `tsgw-agent` npm tarball。桌面工作流负责平台打包和验收，由调用方统一发布四个 zip。

## 工作流契约

`.github/workflows/macos-app.yml` 和 `.github/workflows/windows-app.yml` 仅提供 `workflow_call`，共同接受必填字符串 `version`。调用方传入 npm build job 实际派生的版本，并依赖该 job 成功完成。两者下载当前 workflow run 的 `tsgw-npm-<version>` artifact，以 `packaging/verify-tarball.sh` 确认唯一的 `tsgw-agent-<version>.tgz`、匹配该文件的 `SHA256SUMS` 和 tarball 内的包名、版本，然后把绝对路径交给原有 `PI_WEB_TARBALL` 打包入口。安装生产依赖时保留上游的目标 `--os`、`--cpu` 选择。无需读取 checkout 的源版本来选取产物，无须重新构建、npm pack 或独立发布。

| 工作流 | 上传 artifact | 内部平铺文件 |
| --- | --- | --- |
| macOS | `desktop-macos` | `TSGW-Agent-macos-arm64.zip`、`TSGW-Agent-macos-x64.zip` |
| Windows | `desktop-windows` | `TSGW-Agent-windows-x64.zip`、`TSGW-Agent-windows-arm64.zip` |

调用方可在全部打包 job 成功后下载这两个 artifact 并合并到同一目录。四个 zip 文件名不带版本，桌面 updater 使用 GitHub `tossp/tsgw-agent` 的 `releases/latest` 并按自身架构寻找对应 asset。沿用上游面向稳定版本的更新比较方式。

## 接入清单

| 位置 | fork 接入内容 |
| --- | --- |
| `packaging/macos/build-app.sh` | `TSGW Agent.app`、`TSGWAgent` 可执行文件、`io.github.tossp.tsgw-agent` bundle ID、`tsgw-agent` npm 安装及裁剪排除目录、对应 zip 名称；保留 Node 官方摘要、目标架构、spawn-helper 权限、Mach-O 签名及解压复验。 |
| `packaging/macos/launcher/main.swift` | `releasesURL` 指向 fork 发布页，`appName` 决定缓存、日志和窗口品牌，`prepareRuntime()`、`startServer()`、`serverEnvironment()` 使用 `app/node_modules/tsgw-agent`，更新后重启使用 `Contents/MacOS/TSGWAgent`。`RemoteAccess` 继续通过 `appName` 定位 Application Support 数据。 |
| `packaging/macos/launcher/updater.swift` | `Updater` 的 GitHub feed 和按架构选 zip 的名称；保留 GitHub SHA256 digest、解压后签名、bundle ID 与版本验证。 |
| `packaging/windows/build-app.sh` | `TSGW Agent` 解压顶层目录及 exe、`tsgw-agent` npm 安装与裁剪排除目录、对应 zip 名称；保留 Node 官方摘要、目标架构、180 字符 Explorer 路径检查、要求 launcher 构建成功。 |
| `packaging/windows/launcher/PiWeb.csproj`、`app.manifest` | Windows exe 组装名、产品、公司、图标和 assembly identity；`PiWeb` 内部项目名与 namespace 仍为上游源码内部名称。 |
| `packaging/windows/launcher/Program.cs` | `ReleasesUrl` 指向 fork 发布页，`TrayApp.AppName`、独立 mutex `Local\io.github.tossp.tsgw-agent`、启动脚本及 `.next` 目录、日志和更新提示；保留进程关闭和远程访问逻辑。 |
| `packaging/windows/launcher/Support.cs` | `Settings` 注册表 `HKCU\Software\TSGW Agent` 与 `%LOCALAPPDATA%\TSGW Agent` 数据目录；DPAPI entropy `io.github.tossp.tsgw-agent remote access`；`UpdateCheck` feed、user-agent 和 asset 名称。 |
| `packaging/locales/*.lproj/Localizable.strings` | 5 种语言统一产品名称，保留翻译 key 与占位符校验。 |
| `packaging/desktop-icon.png`、`packaging/windows/launcher/tsgw-agent.ico` | 取 fork 已有三色 Pi 品牌 SVG `public/icons/pi-blocks.svg` 生成 macOS 图标源与 Windows 6 尺寸 ICO，替换原 Windows 图标资源。更新品牌图标时重新生成两份。 |
| `packaging/exit-with-app.cjs` | 更新注释品牌，保留实际的 `PI_WEB_APP_PID` 和进程监测行为。 |
| `packaging/verify-tarball.sh`、`verify-tarball.test.mjs` | 同次 npm artifact 的共享校验入口与真实 tarball fixture 回归。 |
| `.github/workflows/{macos,windows}-app.yml` | `workflow_call`、同次 artifact 下载及验证、四架构平台 zip 上传，由调用方发布；通过 `npm ci --ignore-scripts` 提供手机访问打包所需的 qrcode-generator，运行 macOS 启动器测试；Windows 保留上游 x64 启动和手机访问冒烟并换用 TSGW 品牌、存储身份和 `/login2` 路由。 |

CLI 文件仍是包内 `bin/pi-web.js`。保留宿主默认端口 `30141`、`PORT` 和 `PI_WEB_*` 环境变量，以及默认 pi Agent 数据位置；桌面自己的设置、密码、日志和 macOS payload cache 使用 TSGW 身份。

## 升级与验证

上游升级时重新核对 Node 版本、目标架构的原生依赖、包裁剪对 TSGW 文档和技能的影响、真实 CLI 入口、macOS 签名与 updater 的身份/摘要检查，以及 Windows exe、注册表、DPAPI 和进程关闭检查。调用方持续使用同次 npm artifact 的 `SHA256SUMS` 和稳定版本，保持两个 desktop artifact 的名称与四个平铺 zip 名称一致。

本地静态及行为回归（在项目根运行）：

```sh
for script in packaging/verify-tarball.sh packaging/{macos,windows}/build-app.sh; do
  bash -n "$script" || exit
done
node --test 'packaging/**/*.test.mjs'
node packaging/locales/strings.mjs
node_modules/.bin/eslint packaging
node_modules/.bin/tsc --noEmit --incremental false
actionlint .github/workflows/macos-app.yml .github/workflows/windows-app.yml
```

平台验证由对应 runner 执行。macOS 两个架构生成 zip、签名验证并解压复验；Windows 两个架构生成 zip，x64 实际解压运行，检查本地页面可访问、模拟更新提示且无弹窗、强制关闭时 Node/Next 及端口消失、远程访问开启后监听地址和 LAN 登录保护。Windows arm64 仍沿用上游构建验证。最终调用方验收四个 zip 完整后才能发布。

Linux 环境只能验证脚本、工作流与平台无关的行为。实际编译、签名、Windows 启动及 GitHub artifact 传递由对应 CI 验收。
