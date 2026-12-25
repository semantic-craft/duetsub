# DuetSub · 双语同幕

[English](README.md) | 简体中文 | [日本語（インストール・更新）](docs/releases/v0.7.0.md#日本語) | [한국어(설치 및 업데이트)](docs/releases/v0.7.0.md#한국어)

## 让 Agent 继续跑，你接着看

趁 Codex 或 Antigravity 在跑测试，打开画中画，接着看昨晚没看完的那一集。

DuetSub 是一款免费、开源的 Chrome 扩展，能在 Netflix、Prime Video、Max、Disney+ 和 YouTube 同步显示两种官方字幕。追剧或练听力，只装扩展就够了。

[从 Chrome 应用商店安装](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [安装可选桌面组件](#安装桌面组件) · [隐私说明](PRIVACY.md)

![Codex 和 Antigravity 的 DuetSub 观影面板与双语台词](store-assets/companion-panels-1280x800.png)

*桌面插件示意图使用虚构任务、示例字幕和原创海岸插图，项目名已遮罩。画中画内的双语字幕需要另装 macOS 助手，吸附到面板还需系统授权。*

[看 27 秒 Codex 演示](https://raw.githubusercontent.com/semantic-craft/duetsub/main/store-assets/codex-walkthrough.mp4)。选中四句，从草稿里删去一句，回看卡只保留余下三句。演示使用模拟播放器和宿主。

## 在 Chrome 里看双语字幕

播放视频后，开启 DuetSub，点播放器里的 **语言**。选单只列出当前账号在这部作品中可用、且能确认来源的官方字幕。选两种就能看，想换顺序可以直接交换上下两行。

**练英语时，把英文放在上面，母语放在下面。** 先听着原声跟读，没跟上再往下看一眼。比如 “I’ll call you tomorrow.” 到最后才说 tomorrow，中文却常说“明天我给你打电话”。两行都在眼前，就能按整句核对意思。

想练日语或韩语，也可以把日语或韩语换到上面。首次使用或重置后，上方默认英文，日语界面的下方默认日语，韩语界面默认韩语，其余界面默认繁体中文。保存过的组合优先。如果在设置页改了语言，保存后请刷新播放页。

拖动进度或换集时，字幕会跟随视频。字幕没跟上时，点 **重新加载官方字幕**。关闭 DuetSub 可恢复播放器原生字幕。Max 支持 `play.hbomax.com` 和 `www.hbomax.com`，YouTube 使用创作者提供的字幕。

## 在工作窗口旁边看

Chrome 负责播放、选轨和翻译。你可以单独安装一个桌面插件，也可以同时打开两个。两个面板共用同一播放进度、锁定的标签页和画中画窗口，各自滚动、选句和调整显示语言。

- **想跟读一句台词**，在面板里点那句回听，跟着说一遍。想留到明天练，就选中几句存到本机的「摘录」。离线也能搜到原文。打开摘录只显示台词，点「回放」才会跳转，前提是原剧集仍在播放页打开，且字幕语言和时间能对上。
- **想在 Codex 里问这句话的语气**，输入 `@DuetSub`，按 Tab 选中插件，再按 Tab 用任一字幕语言搜索，按时间选句。也可以在面板里选句，点「附到草稿」并确认「保存并附到草稿」。发送前能逐句移除，还可以请 Codex 为留下的台词生成回看卡片。
- **想在 Antigravity 里聊剧情**，在已有项目对话的侧栏里选句，点「另开讨论」，预览问题后确认。原对话的草稿会保留。单独发起讨论不会保存摘录。

点「选句」后，点击第一句，按住 Shift 点击最后一句即可连续选择。也可以用 ↑ / ↓ 移动焦点，用 Shift + ↑ / ↓ 调整范围，按空格选中或取消当前句。每次最多选 50 句。切集或换轨后会清空选区。

在对话中可以说「把刚才的两句加到选区，打开预览」。默认保留手选内容，要替换时请明确说「只留这两句」。如果对话给出编号，在目标面板核对编号并点「允许此对话选句」。绑定随面板关闭或断线失效。保存并附到草稿、发起新讨论仍需单独确认。

两个插件都能按需读取本机摘录。移除草稿里的引用会保留本机原件，可在「摘录」里单独删除或确认清空。调用 Agent 或发送对话时，相关内容可能交给客户端及其模型服务商处理。详见[隐私与删除说明](PRIVACY.md)。

## 安装桌面组件

### 从 GitHub Release 安装或更新

在[最新版本](https://github.com/semantic-craft/duetsub/releases/latest)下载文件名带有 **antigravity-installer** 或 **codex-installer** 的 ZIP。实时字幕需要同一台电脑上启用一份 Chrome 扩展。准备 Node.js 22+ 和对应的命令行工具（`agy` 或 `codex`）。macOS 上的 Codex 还需要命令行开发工具（`xcode-select --install`）。更新需要 Python 3。

解压后在含 `install.mjs` 的目录打开终端，运行 `node install.mjs`。更新时将新版解压至新文件夹，重复同一命令。安装后在 Antigravity 的 MCP 页重启 DuetSub，或在 Codex 的插件详情里重新连接。安装包和解压目录随后可以删除。

### 从源码构建或安装 macOS 助手

保留 Chrome 扩展，在同一台电脑上准备 Node.js 22 或更高版本、npm 和对应客户端的命令行工具（`codex` 或 `agy`）。macOS 构建需要命令行开发工具，升级已有组件时需要 Python 3。

```bash
git clone https://github.com/semantic-craft/duetsub.git
cd duetsub
npm ci
```

在仓库根目录按需运行对应命令。

| 组件 | 安装命令 | 打开方式 |
| --- | --- | --- |
| Codex 桌面插件 | `npm run codex:install` | 新标签页的「更多工具」→ DuetSub，或插件详情里的 Open plugin |
| Antigravity 插件与 CLI | `npm run plugin:install` | 对话侧栏的 Plugins → DuetSub，或左栏「DuetSub · 观影」 |
| macOS 画中画助手 | `npm run overlay:install` | 打开 `~/Applications/DuetSubOverlay.app`，在桌面插件中点「画中画并吸附」 |

### 画中画与首次吸附

Chrome 的「语言」选单可以单独打开浏览器原生画中画。想在小窗内看双语字幕，需要安装 macOS 助手。要让小窗跟着面板移动，请在前台面板点「画中画并吸附」，按系统提示允许 DuetSubOverlay 控制 Google Chrome 和当前客户端，再回到面板重试。换客户端时可能需要追加授权。手动移动小窗、查看面板字幕和摘录无需吸附权限。

如果没有弹窗，点菜单栏 **DS → 打开吸附权限设置…**。助手会在访达中选中自己并打开系统设置。请在 System & App Protection Override 或旧版系统的「辅助功能」页添加 DuetSubOverlay，按提示完成确认。

### 插件连接和偏好设置

Codex 使用本地插件市场 `duetsub-local`。安装后如果找不到服务，在插件详情里断开并重连 DuetSub，允许连接本机服务。Antigravity 升级后可在 MCP 页重启 duetsub 服务。项目排除列表会覆盖全局启用状态。

Chrome 界面支持英文、简体中文、繁体中文、日语和韩语。两个桌面面板可独立选择中文、日语或韩语。macOS 助手可跟随系统显示日语或韩语。在 Codex 设置里可用已有的语言代码（如 `zh` 和 `en`）调整两行顺序。更改后关闭并重新打开 DuetSub 标签页。调整显示顺序不会触发翻译。

## 可选的 AI 翻译

选择或重新加载两条官方字幕无需翻译服务。自行配置并授权服务后，英文与繁体中文组合缺一条时可以用 AI 补上。也可以点 **用 AI 重译下方字幕**，以当前上方字幕为原文，按保存的下方语言偏好译成英文、简体中文、繁体中文、日语或韩语。点 **重新加载官方字幕** 可恢复官方版本。

浏览器把翻译所需的字幕文本直接发给你选择的服务。可选 DeepSeek、阿里云百炼千问、火山方舟豆包、兼容 OpenAI 的 HTTPS 端点，或本机的 Ollama 和 LM Studio。千问使用 Responses API，需要填写 Workspace ID，默认关闭联网搜索。API 密钥与偏好保存在 `chrome.storage.local`，译文缓存在本机 IndexedDB。

## Agent 工具与命令行

`npm run plugin:install` 会把独立的 CLI 安装到 `~/.local/bin/duetsub`。只安装 Antigravity 插件可用 `npm run plugin:install -- --no-cli`。

两个插件还提供 `duetsub_selection`，让当前对话读取、调整和预览面板选区。两个插件共用 `open_duetsub_pane`、`duetsub_snapshot`、`duetsub_query` 和 `duetsub_act`，分别用于打开面板、查看播放状态、检索字幕或摘录、控制播放或浮窗。Codex 另有 `duetsub_card`。CLI 加 `--json` 返回 `{ ok, code, data, error }`。

```bash
duetsub status --json
duetsub snapshot --json
duetsub query --search "海港" --limit 10 --json
duetsub query --mode saved-search --search "海港" --json
duetsub query --mode saved-get --id "$EXCERPT_ID" --json
duetsub act seek-to --time-ms 6000 --json
duetsub act overlay-mode --mode top-only --json
```

macOS 助手通过 `AXIdentifier` 和 `AXValue` 提供面板、字幕与控件状态，标识使用 `duetsub.*` 前缀。详见[验证记录](docs/VERIFICATION.md)和 [0.7.0 发布说明](docs/releases/v0.7.0.md#简体中文)。

## 开发

使用 Node.js 22 或更新版本及 npm。构建 macOS 原生浮窗需要 macOS 13 及以上系统与 Swift 工具链。

```bash
npm ci
npm test
npm run check
npm run build
```

运行 MCP + CLI + Chrome 侧栏 + macOS 浮窗端到端验证

```bash
npm run verify:agent-e2e
```

构建、测试并签名 macOS 原生浮窗应用包

```bash
swift test --package-path macos-overlay
npm run overlay:build-app
```

构建并验证本地开发包与 Chrome 应用商店发布包

```bash
npm run release:build
npm run store:build
```

两个压缩包（含本地开发包 `duetsub-0.7.0-chrome.zip` 与商店上传包 `duetsub-0.7.0-chrome-web-store.zip`）都会写入 `.output/`。

只开发一个桌面插件时，在仓库根目录安装依赖后，运行 `npm run check -w codex-plugin` 检查类型，运行 `npm run package -w codex-plugin` 构建并打包该插件。开发 Antigravity 时，把两条命令中的 `codex-plugin` 换成 `antigravity-plugin`。

运行 `npm run plugin:package`，在 `.output/` 下分别生成 Antigravity 和 Codex 的桌面插件 ZIP。运行 `npm run verify:desktop -- --portable`，用 Google Chrome 中的模拟播放器和宿主测试两个压缩包。加上 `--reverse` 可让 Codex 先启动。

## 仓库边界

- `src/` 和 `entrypoints/` 包含 Chrome 扩展运行时代码与共享伴侣协议。
- `antigravity-plugin/` 提供 Antigravity 入口与 CLI。
- `codex-plugin/` 提供 Codex 原生扩展与安装包。
- `companion-core/` 提供共享本机服务、字幕面板和摘录库。
- `macos-overlay/` 包含独立的 SwiftPM macOS `NSPanel` 双语悬浮字幕条。
- `tests/` 包含合成或最小化测试数据与行为测试。
- `research/upstream/` 保留原始许可证和来源记录的参考文件。
- `research/proprietary/` 除边界说明外均被忽略，专有研究材料不得公开发布。
- 带签名的字幕 URL、Cookie、Token、API key、完整专有载荷和私有签名密钥不得进入 Git。

DuetSub 使用 [Semantic Craft No-Claude License 1.0 (Claude / Anthropic Prohibited)](LICENSE) 开源。`research/upstream/` 中的文件保留各自原始许可证。
