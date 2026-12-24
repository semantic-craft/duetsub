# DuetSub · 双语同幕

[English](README.md) | [简体中文](README.zh-CN.md)

### 继续看，也保留原文。看懂剧情，不错过语气。

DuetSub 是一款免费、开源的 Chrome 扩展，可在 Netflix、Prime Video、Max、Disney+ 和 YouTube 的播放画面中同步显示两种字幕。

有官方字幕时，DuetSub 默认永远优先使用官方字幕。你可以从当前节目真实提供的语言中任选两种，把原文和熟悉的语言放在一起，并直接在播放器内切换。AI 翻译完全可选：既可在英文或繁体中文字幕缺失时补位，也可由你主动要求以上方字幕为源，把下方字幕重译为英文、简体中文、繁体中文、日语或韩语。

[从 Chrome 应用商店安装](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [隐私说明](PRIVACY.md) · [验证记录](docs/VERIFICATION.md)

如果 DuetSub 让你更轻松地看懂一部作品，欢迎[在 GitHub 为项目加星](https://github.com/semantic-craft/duetsub)，让更多需要双语字幕的人找到它。

## 为什么选择 DuetSub

- **官方字幕优先。** 播放器选单只列出当前节目经过验证的官方字幕语言。选择语言对本身不会调用机器翻译，AI 重译始终需要单独主动触发。
- **自由组合官方语言。** 英文在上、中文在下，日语在上、韩语在下，或当前节目实际提供的任意两种官方语言，都可以自由组合。
- **为真实播放场景设计。** DuetSub 跟随真实视频时钟，处理拖动进度和站内换集，并在关闭时恢复平台原生字幕。
- **贴合各站播放器的原生级控件。** YouTube 与 Max 采用紧凑无边框 `[=] ▾` 分体按钮嵌入原生控制栏；Netflix 与 Disney+ 采用右侧贴边半透明悬浮胶囊，不挤占底部进度条与原生按钮。
- **Chrome 可单独使用，桌面端可选 Codex 和 Antigravity。** Chrome 应用商店版无需任何后台程序，装上即是纯粹的站内官方双语字幕扩展；接入任一桌面插件与 macOS 原生组件后，无需卸载商店版即可原地激活 IDE 实时字幕侧栏、DRM 画中画自动吸附，以及画中画内透明点穿双语字幕与画框外悬停控制条。
- **翻译服务由你选择。** 可选补位支持 DeepSeek、阿里云百炼千问、火山方舟豆包、其他 OpenAI 兼容 HTTPS 端点，以及本机 Ollama 或 LM Studio。
- **隐私边界清楚。** 没有 DuetSub 云服务、订阅收费、行为分析、视频下载、DRM 绕过或远程代码执行。

## 为什么默认把英文放在上面？

练英语时，先看上面一行跟读，没听清再向下看一眼。英文 “I’ll call you tomorrow.” 把时间放在最后，日语 “明日、電話するね” 和韩语 “내일 전화할게” 都可以先说“明天”。两行同时保留，遇到语序差异，你可以按整句核对意思，随时回到英文。

首次使用或重置时，日语界面默认上英下日，韩语界面默认上英下韩，其他界面沿用上英下繁中。保存过的选择始终优先。看韩剧学韩语时，也可以把韩语放上面。实际选择以节目提供的字幕轨为准，设置页保存后请刷新播放页。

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

## 选择桌面伴侣

Chrome 负责播放、选轨和翻译。只用浏览器时无需启动桌面应用。安装任一伴侣后，当前播放、锁定标签和画中画窗口由两个客户端共享。各个面板独立滚动、选句和显示语言。

| 客户端 | 打开方式 | 适合的操作 |
| --- | --- | --- |
| Antigravity App | 对话侧栏的 Plugins → DuetSub，或左栏「DuetSub · 观影」 | 在已有项目对话里选句，点「另开讨论」，预览问题并确认。原对话草稿会保留。单独发起讨论不会保存摘录。 |
| Codex 桌面版 | 新标签的更多工具 → DuetSub，或插件详情的 Open plugin | 输入 `@DuetSub`，按 Tab 选中插件，再按 Tab 搜中英文台词，按时间选中其中一句。也可在侧栏选句后点「附到草稿」。确认时保存本机原件，发送前可以逐句移除。可让 AI 为保留的台词生成回看卡片。 |

从源码目录运行 `npm ci`，然后选择需要的安装命令。需要 Node.js 22 或更高版本、相应客户端的 CLI、macOS 命令行开发工具，以及用于原子升级的 Python 3。

```bash
npm run plugin:install
npm run codex:install
npm run overlay:install
```

Codex 使用独立本地市场 `duetsub-local`。如果首次安装后当前桌面窗口还找不到服务，在插件详情断开并重连 DuetSub。请允许插件连接本机服务。反重力升级后可在插件 MCP 页重启 duetsub 服务。项目排除列表会覆盖全局启用状态。

更改偏好后，请关闭并重新打开 DuetSub 标签页。在 Codex 设置中填入已有的语言代码（如 `zh` 与 `en`）即可调整顺序。找不到对应轨道时保留实际语言。偏好不会触发翻译或抢占停靠。只有手动请求停靠的可见窗口能接管画中画。使用旧版扩展时，无法验证来源的命令会被拒绝。

#### 首次吸附授权

已有完整授权可直接使用。首次在前台点击吸附时，助手会检查权限。用新版 SDK 构建的助手在 macOS 27.3 及以上只请求控制 Google Chrome 和当前客户端。系统提示时可以选「选择应用」并允许这两个应用。换客户端时可能需补选另一个。授权后回到原面板重试。只看字幕、查摘录或手动移动小窗无需授权。

若没有弹窗，点菜单栏 **DS → 打开吸附权限设置…**。助手会在访达中选中自己并打开系统设置。在新版系统的 System & App Protection Override 或旧版的辅助功能页添加 DuetSubOverlay。系统确认和 Touch ID 仍由你完成。

「摘录」支持离线检索、删除和确认清空。两端 AI 都能按需读取本机保存内容。每次最多 50 句、64 KiB，不能选择整集。打开回看链接只展示引用，点击回放才跳转。关闭来源、切换剧集或轨道、无法确认剧集身份时只允许阅读。[隐私与删除说明](PRIVACY.md)

### Agent 操控：MCP 工具、统一 CLI 与 macOS 辅助功能标识

`npm run plugin:install` 会复制 Antigravity MCP 插件与 `~/.local/bin/duetsub` 命令行工具，两者都能脱离源码目录运行。只安装插件可用 `npm run plugin:install -- --no-cli`。在 macOS 上，`npm run overlay:install` 会把签名后的浮窗应用安装到 `~/Applications`。替换已有插件或应用时，需要 Python 3 执行原子交换。

- **4 个共享 MCP 工具，Codex 另有 duetsub_card：** `open_duetsub_pane`（打开侧栏）、`duetsub_snapshot`（读取脱敏后的标签页、播放时钟、当前 3 句窗口、浮窗状态与允许动作）、`duetsub_query`（按 `window` / `search` / `range` 分页查字幕，单页上限 50 句）、`duetsub_act`（带策略门禁、支持 `dryRun` 与剧集防陈旧校验的控播/切标签/浮窗动作）。
- **统一命令行（`duetsub`）：** 提供 `status`、`snapshot`、`query`、`act` 四个子命令，与 MCP 复用同一套领域引擎与本机回环客户端。加 `--json` 固定输出 `{ ok, code, data, error }`，退出码严格区分（`0` 成功、`2` 参数错误、`3` 策略拒绝、`4` Hub 不可达、`5` 运行时/指令失败），且绝不回显 `sessionToken` 或 `wsUrl`。

```bash
duetsub query --mode saved-search --search harbor --json
duetsub query --mode saved-get --id "$EXCERPT_ID" --json
duetsub status --json
duetsub snapshot --json
duetsub query --search "海港" --limit 10 --json
duetsub act seek-to --time-ms 6000 --json
duetsub act overlay-mode --mode top-only --json
```

- **macOS 辅助功能标识（`DuetSubOverlay.app`）：** 浮窗面板（`duetsub.panel.desktop`、`duetsub.panel.pip-caption`、`duetsub.panel.pip-control`）、字幕与状态文本（`duetsub.{desktop,pip}.caption.{top,bottom}`、`duetsub.desktop.status`）、菜单栏图标（`duetsub.status-item`）以及按钮控件（`duetsub.{desktop,pip}.tally`、`duetsub.{desktop,pip}.btn.{seek-back,play-pause,display-mode,context-toggle,focus-tab,close}`）均暴露稳定的 `AXIdentifier` 与语义化 `AXValue`，供原生自动化直接定位和断言。

## 可选 AI 翻译

两条官方字幕都可用时，DuetSub 默认不会连接任何翻译服务。只有补位确有需要，或你主动点击 **“用 AI 重译下方字幕”** 时，才会连接已配置的端点。主动重译只发送当前上方字幕，并在已保存的下方语言偏好为英文、简体中文、繁体中文、日语或韩语时按该语言生成结果。点击 **“重新加载官方字幕”** 即可恢复官方语言对。

只有标准的英文与繁体中文补位需要翻译时，DuetSub 才会把必要的字幕文本发送到你明确配置并授权的端点。千问使用 Responses API，Workspace ID 由用户自行填写。新建千问配置默认使用 `qwen3.7-plus`，已有模型选择保持不变，联网搜索默认关闭。API key、语言偏好和本地翻译缓存均保存在 `chrome.storage.local`。

Chrome 界面支持简体中文、繁体中文、英文、日语和韩语。Codex 与 Antigravity 面板可独立选择中文、日语和韩语，不改变播放中的字幕。macOS 字幕助手会跟随系统首选语言显示日语或韩语。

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
- `antigravity-plugin/`：反重力入口与 CLI。
- `codex-plugin/` 提供 Codex 原生扩展与安装包。
- `companion-core/` 提供共享本机服务、字幕面板和摘录库。
- `macos-overlay/`：独立 SwiftPM macOS `NSPanel` 双语悬浮字幕条。
- `tests/`：合成或最小化测试数据与行为测试。
- `research/upstream/`：保留原始许可证和来源记录的参考文件。
- `research/proprietary/`：除边界说明外均被忽略，专有研究材料不得公开发布。
- 带签名的字幕 URL、Cookie、Token、API key、完整专有载荷和私有签名密钥不得进入 Git。

DuetSub 使用 [MIT License](LICENSE) 开源；`research/upstream/` 中的文件保留各自原始许可证。
