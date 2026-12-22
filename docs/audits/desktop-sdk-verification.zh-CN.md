# 桌面多模态 SDK 修复和验证记录

2026-12-22 · 基线 `02f0f00` · 0.3.0 发布前验证。回归用例见[输入](desktop-sdk-probes/input.probe.tsx)、[回执](desktop-sdk-probes/bridge.probe.tsx)和[桌面交互](desktop-sdk-probes/desktop.probe.tsx)。

## 七项问题及复验

| 优先级 | 原现象和原因 | 修改与验收结果 |
| --- | --- | --- |
| P0 | 输入框清空或切到按钮后丢失最后事件时间，迟到的聚焦会恢复旧对象 | [Core 焦点](../../packages/core/src/focus.ts#L172)按上下文保留时间和序号。Dream 顺序、乱序、切按钮、重新聚焦共五组符合预期。另测同毫秒和跨上下文 |
| P0 | 仅收到终稿时按当前页面重新解析序号，旧适配器也能回调 | [来源校验](../../packages/react/src/runtime.tsx#L1192)与[订阅隔离](../../packages/react/src/voice.ts#L57)阻止换页、列表重排、取消后重开及重复终稿误写。正常停止可接收最后一句。C1、C5 通过 |
| P0 | 同一动作在不同入口批准条件不同，裸词能跨会话批准，校验可能增加隐藏后果 | [统一策略](../../packages/core/src/dispatcher.ts#L475)要求中高风险确认。[Bridge](../../packages/react/src/ai-bridge/index.ts#L460)检查新增字段，未配置时拒绝，允许后展示。异步授权期间切换过期策略也拒绝执行。A1、B5、C7 通过 |
| P0 | 网络异常、本地返回与业务推送先后不定，首条回复可能与历史相反 | [结果判定](../../packages/core/src/dispatcher.ts#L185)优先使用终态。连接中断且没有终态时继续核实。未核实的执行仅凭当前值相等不能使账本成功。A4、B1、B2、B4 通过 |
| P0 | 写入 10 后协作者改为 30 再改回 10，迟到回执会把后一次 10 纳入旧撤销 | [连续任务结算](../../packages/react/src/continuous.ts#L58)要求回执字段版本与当前匹配。缺失、失败或版本不同均无撤销资格，匹配时保留撤销。A3、A5 通过 |
| P1 | 批次中止后开发者难以核对前面已提交的项目，复用行可能显示旧反馈 | [批次回执](../../packages/react/src/runtime.tsx#L2166)按项提供结果。验证中途取消及切页，第一项仍报告已提交，第二项未执行，新页面无旧反馈 |
| P1 | 损坏的条目中断后续恢复，离页期间终态丢失导致任务一直等待 | [逐条校验](../../packages/core/src/task.ts#L89)、[终态恢复](../../packages/core/src/operations.ts#L55)和[Todo 备份](../../apps/demo-todo/src/App.tsx#L2637)已覆盖混合坏行、重复 ID、损坏 JSON、离页结算后重开。C2、C3、C6 通过 |

同轮走查还验证了停播与取消分离、低置信语音保留草稿、确认过期通知、不可用对象不推荐其他行以及受控滑块不伪造属性变化。仅有 ARIA 属性的滑块返回 `unsupported`，需宿主提供实际值的变更处理。B3 保留对象标签可见这一接入边界，敏感标题须由宿主处理。

## 验证证据

- `npm run verify:release` 退出码 0。Core 231、React 198、组件注册表 1、Todo 56、Bridge 示例 7，共 493 项。另有 [20 项桌面回归](desktop-sdk-probes/)，合计 513 项。可用 `npm run test:desktop` 单跑桌面回归。
- 本地构建三个示例和 54 项注册表，验证 Node ESM 12 个入口及打包后 Bundler、NodeNext、Node16 类型消费。消费测试重跑 Todo 56 项和 Bridge 7 项，未重复计入总数。
- 在仓库根目录运行 `node ../dream/changes/active/chg-20261220-atomic-collaboration/evidence/focus-probe.mjs .`。前四组实时焦点与语音焦点均为空，最后一组均为 a。此脚本属于相邻 Dream 工作区。
- 隔离 Chromium 加载本地 Bridge 构建，在 1280 和 390 像素宽度下分别测试推理中换选、重新改期、取消归档、确认归档。换选时提示重新选择，取消后原行保留，确认后只归档目标行，两次均无页面异常。

## 适用范围

浏览器走查使用示例自带的模拟提议。真实麦克风、系统授权、读屏、原生多窗口同时提交及远端事务未实测。共享存储不能提供跨进程原子锁。上线前由宿主验证录音来源、幂等、版本校验和权限。接入变化见[连续交互](../guides/continuous-interaction.zh-CN.md)和[Bridge 确认摘要](../guides/ai-bridge.zh-CN.md#L95)。
