# OmniUI 发布待办

- [x] 核实 0.1.0 已发布，React 包缺少 AI Bridge 入口。原始记录见 [D1](docs/archive/2026-07-04/TODO.md)。
- [x] 2026-12-18 已发布 0.2.0。按[发布流程](docs/release.md)确认当时三个包均为 latest，SHA-512 与验收包一致。已从 npm 空缓存安装、用锁文件重装并验证 AI Bridge。

- [x] 2026-12-18 通过 [GitHub Actions](https://github.com/xue160709/omni-ui/actions/runs/50270446048) 发布 0.2.1。三个包的来源证明、SHA-512 和全新安装验证均已通过。

## 0.3.0 修复记录

[七项修复和验证记录](docs/audits/desktop-sdk-verification.zh-CN.md)

- [x] 绑定语音来源，拦截过期终稿、重复提交和已取消的收音回调。
- [x] 统一中高风险动作的确认要求，核对参数与批准来源。
- [x] 按请求统一回执，处理业务推送早于本地返回的情况。
- [x] 异步撤销需要本次写入的字段版本。

- [x] 修复 Core 焦点事件乱序导致已清空的输入焦点恢复。反馈基线为 `02f0f0099099f27c23416e46952baa21d996b691`、core 0.2.1。在同一 `contextEpoch=2` 中，依次处理 textbox A 的 `gui.focus.changed`（t=100，seq=1）、`gui.focus.cleared`（t=300，seq=3）、迟到的 A 的 `gui.focus.changed`（t=200，seq=2），随后构建发声时间为 500–600、final 到达时间为 650 的融合上下文，`live.inputFocus` 和 `ctx.focus.inputFocus` 错误恢复为 A。按事件时间处理时两者均为空；将清空事件换为聚焦非输入按钮 B 也会复现。`packages/core/src/focus.ts` 在清空焦点后失去时间比较水位，建议按 epoch 保留最后处理的焦点时间和序号，包括清空事件，并回归正常重新聚焦、同毫秒乱序和跨 epoch 场景。反馈方通过直接加载 `packages/core/src/advanced.ts` 验证了 Core reducer 与融合上下文，未断言 React 真实事件必然乱序或已造成业务误写。复现脚本由反馈方保留在 Dream 仓库 `changes/active/chg-20261220-atomic-collaboration/evidence/focus-probe.mjs`。
- [x] 批量操作中途取消时，向开发者展示已提交项的回执，避免在新页面重放旧页面反馈。
- [x] 增强损坏的本地任务记录恢复，并补充异步授权期间切换 `stalePolicy` 的测试。

## 下个版本评估

- [ ] 检查跨平台构建、网络超时配置和其余入口的类型消费场景。

[仓库地图](docs/README.md) · [当前变更](CHANGELOG.md) · [历史清单](docs/archive/2026-07-04/TODO.md)
