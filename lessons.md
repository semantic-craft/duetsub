# 项目教训

实现、评审或验收前阅读相关条目；用户纠正、返工或漏验暴露可复用教训后补记。

### 伴侣面板的浏览器激活与回执

**浏览器激活优先解析 WebSocket 对端所属应用，系统激活失败须回传失败回执。**

- 起因与后果：2026-12-02 Karios 实测「看画面」时，UA 推断导致拉起错误浏览器，Hub 吞掉激活错误导致成功提示失实。
- 修复与证据：服务端按真实对端端口解析 macOS 应用包，默认回退顺序为 Chrome、Tabbit，失败回执包含 `browser-focus-failed`。Hub、E2E 和超时回归测试已通过，Karios 本地 TCP 测试进程的嵌套应用包解析已通过，实际浏览器复验待核实。
- 正确做法（Done right）：见 [浏览器激活](antigravity-plugin/server/browser-focus.ts) 与 [Hub](antigravity-plugin/server/hub.ts)，命令超时后不得重复发送回执。
- 验证点：运行 `npm test`，检查 [Hub](antigravity-plugin/tests/companion-hub.test.ts)、[E2E](antigravity-plugin/tests/companion-e2e.test.ts) 和 [并发回归测试](antigravity-plugin/tests/companion-chaos.test.ts)。
- 复发记录：Seen 1x (2026-12-02)。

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
