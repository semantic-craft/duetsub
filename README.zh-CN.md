# DuetSub · 双语同幕

[English](README.md) | [简体中文](README.zh-CN.md)

### 继续看，也保留原文。看懂剧情，不错过语气。

DuetSub 是一款免费、开源的 Chrome 扩展，可在 Netflix、Prime Video、Max、Disney+ 和 YouTube 的播放画面中同步显示两种字幕。

有官方字幕时，DuetSub 默认永远优先使用官方字幕。你可以从当前节目真实提供的语言中任选两种，把原文和熟悉的语言放在一起，并直接在播放器内切换。AI 翻译完全可选：既可在英文或繁体中文字幕缺失时补位，也可由你主动要求以上方字幕为源，把下方字幕重译为英文、简体中文或繁体中文。

[从 Chrome 应用商店安装](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [隐私说明](PRIVACY.md) · [验证记录](docs/VERIFICATION.md)

如果 DuetSub 让你更轻松地看懂一部作品，欢迎[在 GitHub 为项目加星](https://github.com/semantic-craft/duetsub)，让更多需要双语字幕的人找到它。

## 为什么选择 DuetSub

- **官方字幕优先。** 播放器选单只列出当前节目经过验证的官方字幕语言。选择语言对本身不会调用机器翻译，AI 重译始终需要单独主动触发。
- **自由组合官方语言。** 英文在上、中文在下，日语在上、韩语在下，或当前节目实际提供的任意两种官方语言，都可以自由组合。
- **为真实播放场景设计。** DuetSub 跟随真实视频时钟，处理拖动进度和站内换集，并在关闭时恢复平台原生字幕。
- **贴合各站播放器的原生级控件。** YouTube 与 Max 采用紧凑无边框 `[=] ▾` 分体按钮嵌入原生控制栏；Netflix 与 Disney+ 采用右侧贴边半透明悬浮胶囊，不挤占底部进度条与原生按钮。
- **商店版纯粹开箱即用，接入 Antigravity 原地解锁桌面全功能。** Chrome 应用商店版无需任何后台程序，装上即是纯粹的站内官方双语字幕扩展；克隆本仓接入 Antigravity 与 macOS 原生组件后，无需卸载商店版即可原地激活 IDE 实时字幕侧栏、DRM 画中画自动吸附，以及画中画内透明点穿双语字幕与画框外悬停控制条。
- **翻译服务由你选择。** 可选补位支持 DeepSeek、阿里云百炼千问、火山方舟豆包、其他 OpenAI 兼容 HTTPS 端点，以及本机 Ollama 或 LM Studio。
- **隐私边界清楚。** 没有 DuetSub 云服务、订阅收费、行为分析、视频下载、DRM 绕过或远程代码执行。

## 支持的播放器

| 播放器 | 官方语言自由配对 |
| --- | --- |
| Netflix | 支持 |
| Prime Video | 支持 |
| Max（`play.hbomax.com` 与 `www.hbomax.com`） | 支持，含备用播放清单与经过验证的英文 CC 对齐策略 |
| Disney+ | 支持从当前节目完整的官方 HLS 字幕目录自由配对 |
| YouTube | 支持创作者提供的官方字幕 |

DuetSub 只使用当前登录账号本来就能访问的字幕轨，不会解锁地区限制字幕，也不会伪造平台没有提供的官方字幕。

## 播放器内的语言选单

点击独立的 **“语言”** 按钮，可以：

- 选择上方和下方的官方字幕语言，
- 一键交换上下位置，
- 播放器异常时重新载入官方字幕，
- 用 AI 以上方字幕为源重译下方字幕，
- 切换浏览器原生画中画（注：画中画小窗内叠加双语字幕需配合下方 macOS 伴侣组件），以及
- 不离开视频即可打开设置。

选单内容来自当前节目，而不是预置的静态语言大全。如果 DuetSub 无法可靠确认字幕归属或时间轴，它会安全停止显示，并保留平台原生字幕。

## Chrome 应用商店版 vs. 接入 Antigravity 后的独有功能

日常看剧直接从 Chrome 应用商店一键安装即可；如果你同时使用 Antigravity（或 macOS），无需重装扩展即可原地激活桌面增强组件：

| 功能维度 | Chrome 应用商店版（纯粹双语字幕 · 开箱即用） | 接入 Antigravity 与 GitHub 桌面组件后额外解锁 |
| --- | --- | --- |
| 五大平台（Netflix、Prime Video、Max、Disney+、YouTube）官方双语配对 | 开箱即用 | 包含 |
| 分站点定制控件（YouTube/Max 内嵌 `[=] ▾` 分体按钮、Netflix/Disney+ 右侧贴边胶囊） | 开箱即用 | 包含 |
| 可选自带端点 AI 缺轨补位与下方字幕重译 | 开箱即用 | 包含 |
| 浏览器原生画中画切换（纯浏览器小窗默认仅显示视频画面） | 开箱即用 | 包含 |
| Antigravity 实时歌词侧栏（大字高亮当前句、点台词跳播、`-5s`、控播、锁标签） | 未启用（纯网页运行，零后台进程） | 运行 `npm run plugin:install` 即刻激活 |
| 边写代码边看剧：DRM 画中画自动吸附侧栏 + 400ms 自动切回 IDE | 未启用 | macOS 安装 `antigravity-plugin/` + `DuetSubOverlay.app` 后激活 |
| 画中画内透明点穿双语字幕 + 画框外 6px 悬停全功能控制胶囊 | 未启用 | macOS 构建 `DuetSubOverlay.app` 后激活 |
| 独立 macOS 桌面悬浮字幕条（`⌃⌥D` 显隐、`⌃⌥L` 点穿锁定） | 未启用 | macOS 构建 `DuetSubOverlay.app` 后激活 |

### 如何用 Antigravity 激活上述进阶功能

保留已安装的 Chrome 应用商店版扩展，克隆本仓库并安装本机伴侣组件即可：

```bash
git clone https://github.com/semantic-craft/duetsub.git
cd duetsub
npm ci
npm run plugin:install
# macOS 13+（启用画中画自动吸附、画中画内透明双语字幕与外框悬停控制条）：
npm run overlay:install
```

本机伴侣服务（`127.0.0.1:47821`）会自动识别你的商店版扩展，并在打开侧栏或进入画中画时按需静默拉起 `DuetSubOverlay.app --hidden`。未安装本机伴侣时，扩展在网页播放器内纯粹独立工作。

### Agent 操控：MCP 工具、统一 CLI 与 macOS 辅助功能标识

`npm run plugin:install` 会复制 Antigravity MCP 插件与 `~/.local/bin/duetsub` 命令行工具，两者都能脱离源码目录运行。只安装插件可用 `npm run plugin:install -- --no-cli`。在 macOS 上，`npm run overlay:install` 会把签名后的浮窗应用安装到 `~/Applications`。替换已有插件或应用时，需要 Python 3 执行原子交换。

- **4 个模型可见 MCP 工具：** `open_duetsub_pane`（打开侧栏）、`duetsub_snapshot`（读取脱敏后的标签页、播放时钟、当前 3 句窗口、浮窗状态与允许动作）、`duetsub_query`（按 `window` / `search` / `range` 分页查字幕，单页上限 50 句）、`duetsub_act`（带策略门禁、支持 `dryRun` 与剧集防陈旧校验的控播/切标签/浮窗动作）。
- **统一命令行（`duetsub`）：** 提供 `status`、`snapshot`、`query`、`act` 四个子命令，与 MCP 复用同一套领域引擎与本机回环客户端。加 `--json` 固定输出 `{ ok, code, data, error }`，退出码严格区分（`0` 成功、`2` 参数错误、`3` 策略拒绝、`4` Hub 不可达、`5` 运行时/指令失败），且绝不回显 `sessionToken` 或 `wsUrl`。

```bash
duetsub status --json
duetsub snapshot --json
duetsub query --search "海港" --limit 10 --json
duetsub act seek-to --time-ms 6000 --json
duetsub act overlay-mode --mode top-only --json
```

- **macOS 辅助功能标识（`DuetSubOverlay.app`）：** 浮窗面板（`duetsub.panel.desktop`、`duetsub.panel.pip-caption`、`duetsub.panel.pip-control`）、字幕与状态文本（`duetsub.{desktop,pip}.caption.{top,bottom}`、`duetsub.desktop.status`）、菜单栏图标（`duetsub.status-item`）以及按钮控件（`duetsub.{desktop,pip}.tally`、`duetsub.{desktop,pip}.btn.{seek-back,play-pause,display-mode,context-toggle,focus-tab,close}`）均暴露稳定的 `AXIdentifier` 与语义化 `AXValue`，供原生自动化直接定位和断言。

## 可选 AI 翻译

两条官方字幕都可用时，DuetSub 默认不会连接任何翻译服务。只有补位确有需要，或你主动点击 **“用 AI 重译下方字幕”** 时，才会连接已配置的端点。主动重译只发送当前上方字幕，并在已保存的下方语言偏好为英文、简体中文或繁体中文时按该语言生成结果。点击 **“重新加载官方字幕”** 即可恢复官方语言对。

只有标准的英文与繁体中文补位需要翻译时，DuetSub 才会把必要的字幕文本发送到你明确配置并授权的端点。千问使用 Responses API，Workspace ID 由用户自行填写。新建千问配置默认使用 `qwen3.7-plus`，已有模型选择保持不变，联网搜索默认关闭。API key、语言偏好和本地翻译缓存均保存在 `chrome.storage.local`。

设置界面支持简体中文、繁体中文和英文。

## 验证情况

自动化检查覆盖字幕解析、轨道归属、播放生命周期世代、拖动进度、原生字幕恢复、翻译批处理与取消回收、多标签伴侣仲裁、本机回环握手鉴权以及发布包边界。

`0.5.0` 版本完成 DuetSub 伴侣侧栏与 macOS 原生浮窗的全面 Agent 友好化：提供 4 个模型可见深度领域 MCP 工具（`open_duetsub_pane`、`duetsub_snapshot`、`duetsub_query`、`duetsub_act`）、随 `npm run plugin:install` 安装至 `~/.local/bin/duetsub` 的统一 `--json` CLI、macOS `DuetSubOverlay.app` 集中式 `OverlayAccessibilityID`（`duetsub.*`）与语义 `AXValue` 注册表、Antigravity 侧栏 `data-testid` 与 `allow` 门控观测合约，以及 `pull_request` GitHub Actions CI 门禁，同时保持 Chrome 应用商店扩展核心运行时与权限白名单不变。

详细证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 开发

需要当前版本的 Node.js 和 npm。构建 macOS 原生浮窗需要 macOS 13 及以上系统与 Swift 工具链。

```bash
npm ci
npm test
npm run check
npm run build
```

安装本机 Antigravity 伴侣侧栏插件与 `~/.local/bin/duetsub` CLI：

```bash
npm run plugin:install
```

运行 MCP + CLI + Chrome 侧栏 + macOS 浮窗端到端验证：

```bash
npm run verify:agent-e2e
```

构建、测试并签名 macOS 原生浮窗应用包：

```bash
cd macos-overlay && swift test && cd ..
npm run overlay:build-app
```

构建并验证本地开发包与 Chrome 应用商店发布包：

```bash
npm run release:build
npm run store:build
```

两个压缩包（含本地开发包 `duetsub-0.5.0-chrome.zip` 与商店上传包 `duetsub-0.5.0-chrome-web-store.zip`）都会写入 `.output/`。

## 仓库边界

- `src/` 和 `entrypoints/`：Chrome 扩展运行时代码与共享伴侣协议。
- `antigravity-plugin/`：Antigravity MCP 伴侣侧栏与本机回环 WebSocket Hub。
- `macos-overlay/`：独立 SwiftPM macOS `NSPanel` 双语悬浮字幕条。
- `tests/`：合成或最小化测试数据与行为测试。
- `research/upstream/`：保留原始许可证和来源记录的参考文件。
- `research/proprietary/`：除边界说明外均被忽略，专有研究材料不得公开发布。
- 带签名的字幕 URL、Cookie、Token、API key、完整专有载荷和私有签名密钥不得进入 Git。

DuetSub 使用 [MIT License](LICENSE) 开源；`research/upstream/` 中的文件保留各自原始许可证。
