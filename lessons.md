# 项目教训

实现、评审或验收前阅读相关条目；用户纠正、返工或漏验暴露可复用教训后补记。

### 伴侣面板的浏览器激活与回执

**浏览器激活优先解析 WebSocket 对端所属应用，系统激活失败须回传失败回执。**

- 起因与后果：2026-12-02 实机测试「看画面」时，UA 推断导致拉起错误浏览器，Hub 吞掉激活错误导致成功提示失实。
- 修复与证据：服务端按真实对端端口解析 macOS 应用包，默认回退顺序为 Chrome、Tabbit，失败回执包含 `browser-focus-failed`。Hub、E2E 和超时回归测试已通过，本地 TCP 测试进程的嵌套应用包解析已通过，实际浏览器复验待核实。
- 正确做法（Done right）：见 [浏览器激活](antigravity-plugin/server/browser-focus.ts) 与 [Hub](antigravity-plugin/server/hub.ts)，命令超时后不得重复发送回执。
- 验证点：运行 `npm test`，检查 [Hub](antigravity-plugin/tests/companion-hub.test.ts)、[E2E](antigravity-plugin/tests/companion-e2e.test.ts) 和 [并发回归测试](antigravity-plugin/tests/companion-chaos.test.ts)。
- 复发记录：Seen 1x (2026-12-02)。

### Disney+ 的节目时钟与远程控播

**Disney+ 用原生播放器 API 跳转节目时间，并从同一个播放器核验落点与播放状态。**

- 起因与后果：实机测试《安道尔》时，侧栏按节目时钟计算目标，随后写入媒体元素的分段时钟。连续实测中一次后退命令令媒体时间从 88,000 ms 跳到 104,000 ms，播放器原生控件的暂停状态也与媒体元素不同步。
- 修复与证据：MAIN-world 路径使用 `mediaPlayer.seek/play/pause`，等节目时钟与状态确认后回传。实机探针验证原生 seek 将节目时钟从 255,227 ms 移到 250,227 ms。
- 正确做法（Done right）：见 [Disney+ 播放控制](src/main/disney-hook.ts) 与 [扩展桥接](src/content/companion-bridge.ts)。
- 验证点：在[桥接回归](tests/companion-extension-bridge.test.ts)中使用独立的节目时钟与媒体时钟，验证相对跳转、绝对跳转、暂停续播及原生接口缺失时的失败回执。
- 复发记录：Seen 1x (2026-12-03)。

### 验证用 Hub 的会话发现文件

**验证用 Hub 必须同时隔离监听端口与会话发现文件。**

- 起因与后果：V1–V6 验证脚本指定临时端口后沿用共享的发现路径，覆盖并在退出时删除现有文件。原生浮窗在 Antigravity Hub 继续监听时仍显示等待服务。
- 修复与证据：每个验证服务用私有临时文件，启动后校验文件与其 bootstrap 一致，关闭时清理。修复前隔离探针执行完整验证脚本后丢失其哨兵文件。
- 正确做法（Done right）：见 [V1–V6 验证器](antigravity-plugin/scripts/verify-v1-v6.mjs)。
- 验证点：用 `DUETSUB_SESSION_FILE` 指向受控哨兵文件运行验证脚本，检查脚本退出 0 且文件内容保持原样。
- 复发记录：Seen 1x (2026-12-03)。

### 伴侣会话发现的模块依赖

**会话发现层提供 bootstrap 类型，Hub 依赖发现层并重导出类型。**

- 起因与后果：双窗口复用让会话探针从 Hub 反向导入类型，宿主结构门禁报 `module-cycle`。
- 修复与证据：将类型移到[会话发现层](antigravity-plugin/server/session-file.ts)，由 [Hub](antigravity-plugin/server/hub.ts) 重导出。
- 验证点：运行 `npm run check` 与 `npm test`，确认会话发现层不反向导入 Hub。
- 复发记录：Seen 1x (2026-12-03)。

### Max 播放域名与备用清单

**用实际播放页确认注入域名，并以已观察的清单匹配同一分支的官方字幕目录。**

- 起因与后果：Max 正常播放入口迁移到 `www.hbomax.com`。补齐域名后，《黑帮领地》仍无法加载双语字幕，因为主 `manifest` 没有 URL，实际播放清单和可用字幕轨在 `fallback` 中。从首页进入播放时，网络日志还有 `playbackInfo` 请求，但当前剧集仅收到清单，观察器在 watch 路由建立前丢弃了元数据。
- 修复与证据：两条注入入口、权限清单、剧集识别和发布校验都接受两个精确域名。轨道映射按观测到的清单路径选择对应的元数据分支。观察器保存有限的未关联预取结果，仅在 watch 页实际观察到匹配的清单后发布。
- 验证点：检查 [Manifest 测试](tests/wxt-config.test.ts)、[剧集 URL 测试](tests/max-location.test.ts)、[备用清单回归](tests/max-track-mapping.test.ts)和[预取归属回归](tests/max-main-hook.test.ts)。用 Max 首页进入《黑帮领地》并核对官方语言配对。
- 复发记录：Seen 1x (2026-12-03)。

### Netflix 伴侣面板的节目标题

**浏览器文档标题只有服务名时，使用播放器的剧集标题，并将缓存绑定到当前内容代次。**

- 起因与后果：在已登录档案实测《怪奇物语》S2E5 时，播放器给出了剧集标题，文档标题只有 `Netflix`，侧栏因此无法标明当前剧集。
- 修复与证据：从播放页的 `video-title` 读取标题，在控件隐藏期间保留同一内容代次的标题。双端实测显示「怪奇物語第 5 集：第 5 章：挖掘」。
- 验证点：运行 [伴侣桥接回归](tests/companion-extension-bridge.test.ts)，再在播放页显示及隐藏原生控件时检查侧栏标题。
- 复发记录：Seen 1x (2026-12-03)。

### Live DRM 站点防限流与 WAF 熔断

**实机联调只抓一次现场样本并离线迭代，遇 `Access Denied` / `403` / `429` 立即熔断停手，严禁连续重载或直刷深链。**

- 起因与后果：2026-12-03 实机联调 HBO Max 时，多轮扩展重载叠加直访深链 `play.hbomax.com/video/watch/...` 与 `www.hbomax.com/video/watch/...` 刷新，首次出现 `Access Denied` 后仍继续切回首页重试，触发 Akamai EdgeSuite 全站限流（Akamai EdgeSuite Access Denied），导致用户账号当场无法访问 HBO Max。
- 修复与证据：用 [wxt-config.test.ts](tests/wxt-config.test.ts) 锁死 manifest / content script / 发布校验 / URL 解析四处域名一致，用 [session-file.ts](antigravity-plugin/server/session-file.ts) 阻断验证进程污染实机 `session.json`，消除迫使重复重载实机站点的代码漂移诱因，并在 [AGENTS.md](AGENTS.md) 规则表写死离线优先与零重试熔断规则。
- 正确做法（Done right）：先查已有 Chrome 标签页并复用；发现实机故障时仅采集一次原始响应/DOM 样本，在 `npm test` 与 [smoke/video.html](smoke/video.html) 完全离线修绿后再做至多一次温和实机确认；首次见到 `Access Denied`、`errors.edgesuite.net`、`403`/`429` 或反爬页即刻停手并冷却至少 30 分钟，绝不重试首页或切换 URL 探测。
- 验证点：检查 [AGENTS.md](AGENTS.md) 的 `Rules and enforcers` 表与 `npm test` 中的 [wxt-config.test.ts](tests/wxt-config.test.ts) / [companion-hub.test.ts](antigravity-plugin/tests/companion-hub.test.ts) 均全绿。
- 复发记录：Seen 1x (2026-12-03)。

## 记录模板

复制下列模板新增条目，已有同类条目则更新原条。未知的提交、原因或验收结果明确写“待核实”。
同一事件的多次修复、测试重跑不增加复发次数；只统计有独立证据的再次发生。
记录保留可复用的原因与证据定位；凭据、私人资料及完整日志留在各自获准的位置。

```markdown
### <教训标题>

**<一句话说明下次应遵守的规则。>**

- 起因与后果：<触发条件、原因、用户可感知的影响；关联 issue 或引入提交，未知则写待核实。>
- 修复与证据：<修复提交或 PR、回归检查与实际验收证据；区分已验证和未验证的部分。>
- 正确做法（Done right）：<下次的具体做法；链接到防复发代码、检查或所属规范。>
- 验证点：<写明之后怎么核对这条已改到位（看哪个文件、跑什么命令、查什么结果）。>
- 复发记录：Seen <N>x (<YYYY-MM-DD, ...>)；<每次独立发生的证据；修复提交数与重试次数不计入。>
```
