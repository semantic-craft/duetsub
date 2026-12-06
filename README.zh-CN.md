# DuetSub · 双语同幕

[English](README.md) | [简体中文](README.zh-CN.md)

### 继续看，也保留原文。看懂剧情，不错过语气。

DuetSub 是一款免费、开源的 Chrome 扩展，可在 Netflix、Prime Video、Max、Disney+ 和 YouTube 的播放画面中同步显示两种字幕。

有官方字幕时，DuetSub 默认永远优先使用官方字幕。你可以从当前节目真实提供的语言中任选两种，把原文和熟悉的语言放在一起，并直接在播放器内切换。AI 翻译完全可选：既可在英文或繁体中文字幕缺失时补位，也可由你主动要求以上方字幕为源，把下方字幕重译为英文、简体中文或繁体中文。

[从 Chrome 应用商店安装](https://chromewebstore.google.com/detail/gacjhmmjoinbahljhhnbimhdmpafhdkg) · [下载最新版本](https://github.com/semantic-craft/duetsub/releases/latest) · [隐私说明](PRIVACY.md) · [验证记录](docs/VERIFICATION.md)

如果 DuetSub 让你更轻松地看懂一部作品，欢迎[在 GitHub 为项目加星](https://github.com/semantic-craft/duetsub)，让更多需要双语字幕的人找到它。

## 为什么选择 DuetSub

- **官方字幕优先。** 播放器选单只列出当前节目经过验证的官方字幕语言。选择语言对本身不会调用机器翻译，AI 重译始终需要单独主动触发。
- **自由组合官方语言。** 英文在上、中文在下，日语在上、韩语在下，或当前节目实际提供的任意两种官方语言，都可以自由组合。
- **为真实播放场景设计。** DuetSub 跟随真实视频时钟，处理拖动进度和站内换集，并在关闭时恢复平台原生字幕。
- **可选本机伴侣面板与浮窗。** 通过本机回环 `127.0.0.1` 将实时双语字幕同步到 Antigravity 侧栏或 macOS 原生悬浮字幕条，支持点按台词跳转与远程控播。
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
- 切换原生画中画（Picture-in-Picture），以及
- 不离开视频即可打开设置。

选单内容来自当前节目，而不是预置的静态语言大全。如果 DuetSub 无法可靠确认字幕归属或时间轴，它会安全停止显示，并保留平台原生字幕。

## 可选本机伴侣侧栏与 macOS 原生浮窗

当存在活跃播放标签页时，DuetSub 可通过本机回环 WebSocket（`127.0.0.1:47821`）与仓库内置的两套桌面伴侣视图配对：

- **Antigravity 伴侣侧栏（`antigravity-plugin/`）**：MCP App 侧栏面板，提供实时双语滚动、显示模式切换（双语、仅原文、仅译文）、点击台词精准跳转、快退 5 秒、播放与暂停、标签锁定以及一键切回浏览器窗口。
- **macOS 原生浮窗（`macos-overlay/`）**：零外部依赖的 SwiftPM macOS 13+ 非抢焦 `NSPanel` 悬浮字幕条，带台词进度细线、点穿锁定与状态栏控制菜单。

两套伴侣均严格限制在 `127.0.0.1` 本机回环通信，并校验扩展 Origin 与本机 `0600` 会话令牌。未运行伴侣服务时，扩展在浏览器播放器内独立工作。

## 可选 AI 翻译

两条官方字幕都可用时，DuetSub 默认不会连接任何翻译服务。只有补位确有需要，或你主动点击 **“用 AI 重译下方字幕”** 时，才会连接已配置的端点。主动重译只发送当前上方字幕，并在已保存的下方语言偏好为英文、简体中文或繁体中文时按该语言生成结果。点击 **“重新加载官方字幕”** 即可恢复官方语言对。

只有标准的英文与繁体中文补位需要翻译时，DuetSub 才会把必要的字幕文本发送到你明确配置并授权的端点。千问使用 Responses API，Workspace ID 由用户自行填写。新建千问配置默认使用 `qwen3.7-plus`，已有模型选择保持不变，联网搜索默认关闭。API key、语言偏好和本地翻译缓存均保存在 `chrome.storage.local`。

设置界面支持简体中文、繁体中文和英文。

## 从 GitHub 安装

1. 从 [最新版本](https://github.com/semantic-craft/duetsub/releases/latest) 下载 `duetsub-0.4.1-chrome.zip`。
2. 解压到一个长期保留的文件夹。
3. 打开 `chrome://extensions`，启用 **开发者模式**，点击 **加载已解压的扩展程序**。
4. 选择刚才解压的文件夹。

GitHub 独立版本使用固定扩展 ID：

```text
nopbidmmkeonplhniidecfeibhnanmig
```

Chrome 应用商店版本（`gacjhmmjoinbahljhhnbimhdmpafhdkg`）单独构建且不包含 `manifest.key`，商店会分配并维护自己的项目身份。两套正式扩展 ID 均受本机伴侣 Hub 支持。

## 验证情况

自动化检查覆盖字幕解析、轨道归属、播放生命周期世代、拖动进度、原生字幕恢复、翻译批处理与取消回收、多标签伴侣仲裁、本机回环握手鉴权以及发布包边界。

`0.4.1` 版本将 macOS `DuetSubOverlay.app` 收敛为一套统一字幕与控制引擎：支持在 Chrome 画中画内部直接叠加 100% 鼠标点穿的透明淡黑底双语字幕，并在画框外侧 6px 处按需悬停呼出统一控制胶囊（`-5s`、播放/暂停、双语/仅原文/仅译文、吸附/悬浮、去浏览器、隐藏）；伴侣服务新增按需静默拉起 `DuetSubOverlay.app --hidden`，同时放大了 Antigravity 侧栏当前进度字幕字号。

详细证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 开发

需要当前版本的 Node.js 和 npm。构建 macOS 原生浮窗需要 macOS 13 及以上系统与 Swift 工具链。

```bash
npm ci
npm test
npm run check
npm run build
```

安装本机 Antigravity 伴侣侧栏插件：

```bash
npm run plugin:install
```

构建并测试 macOS 原生浮窗：

```bash
cd macos-overlay
swift test
swift build -c release
```

构建并验证 GitHub 独立发布包与 Chrome 应用商店发布包：

```bash
npm run release:build
npm run store:build
```

两个压缩包都会写入 `.output/`。推送 `v*` 标签后，GitHub Actions 会重新执行独立版本的发布检查，并把通过验证的压缩包附加到 GitHub Release。

## 仓库边界

- `src/` 和 `entrypoints/`：Chrome 扩展运行时代码与共享伴侣协议。
- `antigravity-plugin/`：Antigravity MCP 伴侣侧栏与本机回环 WebSocket Hub。
- `macos-overlay/`：独立 SwiftPM macOS `NSPanel` 双语悬浮字幕条。
- `tests/`：合成或最小化测试数据与行为测试。
- `research/upstream/`：保留原始许可证和来源记录的参考文件。
- `research/proprietary/`：除边界说明外均被忽略，专有研究材料不得公开发布。
- 带签名的字幕 URL、Cookie、Token、API key、完整专有载荷和私有签名密钥不得进入 Git。

DuetSub 使用 [MIT License](LICENSE) 开源；`research/upstream/` 中的文件保留各自原始许可证。
