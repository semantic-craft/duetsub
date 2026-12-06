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

## Chrome 应用商店版 vs. Antigravity 与 GitHub 桌面增强版

DuetSub 的浏览器扩展在商店渠道与 GitHub 渠道运行同一套核心代码，并在本仓库开源提供桌面伴侣组件：

| 功能维度 | Chrome 应用商店版（`gacjhmmjoinbahljhhnbimhdmpafhdkg`） | 商店版或 GitHub 扩展 + 本仓桌面伴侣（`antigravity-plugin/` + `macos-overlay/`） | GitHub 独立解压版（`nopbidmmkeonplhniidecfeibhnanmig`） |
| --- | --- | --- | --- |
| 五大平台（Netflix、Prime Video、Max、Disney+、YouTube）官方双语配对 | 开箱即用 | 支持 | 开箱即用 |
| 分站点定制控件（YouTube/Max 内嵌 `[=] ▾` 分体按钮、Netflix/Disney+ 右侧贴边胶囊） | 开箱即用 | 支持 | 开箱即用 |
| 可选自带端点 AI 缺轨补位与下方字幕重译 | 开箱即用 | 支持 | 开箱即用 |
| 浏览器原生画中画切换（纯浏览器默认仅显示视频画面） | 开箱即用 | 支持 | 开箱即用 |
| Antigravity 实时歌词侧栏（大字高亮当前句、点台词跳播、`-5s`、控播、锁标签） | 安装 `antigravity-plugin/` 后原地激活 | 内置支持 | 安装 `antigravity-plugin/` 后原地激活 |
| 边写代码边看剧：DRM 画中画自动吸附侧栏 + 400ms 自动切回 IDE | 安装 `antigravity-plugin/` + `DuetSubOverlay.app` 后激活（macOS） | 内置支持（macOS） | 安装 `antigravity-plugin/` + `DuetSubOverlay.app` 后激活（macOS） |
| 画中画内透明点穿双语字幕 + 画框外 6px 悬停全功能控制胶囊 | 构建 `DuetSubOverlay.app` 后激活（macOS） | 内置支持（macOS） | 构建 `DuetSubOverlay.app` 后激活（macOS） |
| 独立 macOS 桌面悬浮字幕条（`⌃⌥D` 显隐、`⌃⌥L` 点穿锁定） | 构建 `DuetSubOverlay.app` 后激活（macOS） | 内置支持（macOS） | 构建 `DuetSubOverlay.app` 后激活（macOS） |
| 免等待商店审核排队、发版即刻获取更新 | 需等待 Chrome 商店审核 | 取决于所用扩展渠道 | 下载 `duetsub-0.4.1-chrome.zip` 即刻更新 |

### 在保留商店版的前提下激活 Antigravity 与 macOS 伴侣功能

本机伴侣 Hub（`127.0.0.1:47821`）对扩展连接严格校验精确 `chrome-extension://` Origin（同时信任商店版 ID `gacjhmmjoinbahljhhnbimhdmpafhdkg` 与 GitHub 固定 ID `nopbidmmkeonplhniidecfeibhnanmig`），对侧栏与原生浮窗校验本机 `0600` 会话令牌。已安装 Chrome 应用商店版的用户**无需卸载重装**，只需在本地执行：

```bash
git clone https://github.com/semantic-craft/duetsub.git
cd duetsub
npm ci
npm run plugin:install
# macOS 13+（启用画中画自动吸附、画中画内透明双语字幕与外框悬停控制条）：
npm run overlay:build-app
```

安装完成后，在 Antigravity 打开 DuetSub 侧栏或在浏览器进入画中画，伴侣服务就会按需后台静默拉起 `DuetSubOverlay.app --hidden`。未安装桌面伴侣时，浏览器扩展在网页播放器内完全独立运行。

## 可选 AI 翻译

两条官方字幕都可用时，DuetSub 默认不会连接任何翻译服务。只有补位确有需要，或你主动点击 **“用 AI 重译下方字幕”** 时，才会连接已配置的端点。主动重译只发送当前上方字幕，并在已保存的下方语言偏好为英文、简体中文或繁体中文时按该语言生成结果。点击 **“重新加载官方字幕”** 即可恢复官方语言对。

只有标准的英文与繁体中文补位需要翻译时，DuetSub 才会把必要的字幕文本发送到你明确配置并授权的端点。千问使用 Responses API，Workspace ID 由用户自行填写。新建千问配置默认使用 `qwen3.7-plus`，已有模型选择保持不变，联网搜索默认关闭。API key、语言偏好和本地翻译缓存均保存在 `chrome.storage.local`。

设置界面支持简体中文、繁体中文和英文。

## 从 GitHub 安装独立解压版（可选免审抢先渠道）

如果你希望在 Chrome 应用商店审核通过前第一时间体验新版本，或进行本地二次开发，可使用独立解压包：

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

构建、测试并签名 macOS 原生浮窗应用包：

```bash
cd macos-overlay && swift test && cd ..
npm run overlay:build-app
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
