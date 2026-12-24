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

## 现有软件的 AI 界面发现与操作（本地实现）

[本地验收结果、命令与边界](docs/guides/interface-validation.zh-CN.md)。目标是让 AI 快速理解当前界面、跨页能力和授权范围内的真实数据，不生成 UI。见[端到端示例与验收映射](docs/guides/interface-examples.zh-CN.md)。

- [x] <a id="if-01"></a>**IF-01 清理产品边界**。不保留旧版兼容层。移除 `packages/shadcn/`（含 registry）、`public/r/`、工作区残留和锁文件关联。逐项核对 apps、examples 的依赖与导入，若有专用控件，先用原生控件或通用 React 组件接替并保持交互。保留框架中立 Core、可选 React 和 AI Bridge。删根构建及验证链的 registry 步骤、Pages 工作流、打包和发布中的第三包逻辑，更新现行指南、架构图与 Skill。保留历史记录及 npm 已发布版本。验收 [EX-09](docs/guides/interface-examples.zh-CN.md#ex-09)。
- [x] <a id="if-02"></a>**IF-02 定义开放格式**。标准独立于 OmniUI 品牌和 SDK。按[格式样例](docs/guides/interface-examples.zh-CN.md#format)规定版本、语义引用、批量模板、能力输入输出、后果和安全降级。默认用受限类 MDX，无 SDK 可生成和读取，不强制 JSON。验收 [EX-01](docs/guides/interface-examples.zh-CN.md#ex-01)、[EX-08](docs/guides/interface-examples.zh-CN.md#ex-08)。
- [x] <a id="if-03"></a>**IF-03 生成和维护站点入口**。构建时从路由、源码、DOM/AX 与可用的 SDK 声明生成公开描述和全局摘要，自动维护 `llms.txt`。支持自定义基址、保留已有入口、增删改及版本一致性检查。验收 [EX-01](docs/guides/interface-examples.zh-CN.md#ex-01)、[EX-08](docs/guides/interface-examples.zh-CN.md#ex-08)。
- [x] <a id="if-04"></a>**IF-04 实现发现与检索**。缓存含搜索能力的小型全局摘要，叠加当前页和目标的最少信息，只传变化。区分找功能和查业务记录，按意图、权限补取，落实[控件分级与退化](docs/guides/interface-examples.zh-CN.md#read)。验收 [EX-01](docs/guides/interface-examples.zh-CN.md#ex-01)、[EX-02](docs/guides/interface-examples.zh-CN.md#ex-02)、[EX-05](docs/guides/interface-examples.zh-CN.md#ex-05)、[EX-07](docs/guides/interface-examples.zh-CN.md#ex-07)。
- [x] <a id="if-05"></a>**IF-05 绑定实时会话和业务结果**。用宿主适配器对接选择、语音和动作，复用可选 Bridge。授权与确认前后复核窗口、页面、对象版本和参数，处理失效、取消、重复与迟到回执。验收 [EX-03](docs/guides/interface-examples.zh-CN.md#ex-03)、[EX-04](docs/guides/interface-examples.zh-CN.md#ex-04)、[EX-05](docs/guides/interface-examples.zh-CN.md#ex-05)、[EX-06](docs/guides/interface-examples.zh-CN.md#ex-06)、[EX-07](docs/guides/interface-examples.zh-CN.md#ex-07)。
- [x] <a id="if-06"></a>**IF-06 接入桌面**。随包分发同格式静态描述，通过本地授权 IPC 或 stdio MCP 只读发现，隔离应用版本、用户、窗口和会话，写入仍走宿主。验收 [EX-02](docs/guides/interface-examples.zh-CN.md#ex-02)、[EX-04](docs/guides/interface-examples.zh-CN.md#ex-04)。
- [x] <a id="if-07"></a>**IF-07 交付一个可安装 Skill**。扩充 `skills/omniui/`，同一入口提供生成、消费、检查、增量更新脚本和格式参考、正反例。输出来源与冲突清单，推断不授予权限。将可重复生成、链接、隐私和漂移校验接入 CI。验收 [EX-07](docs/guides/interface-examples.zh-CN.md#ex-07)、[EX-08](docs/guides/interface-examples.zh-CN.md#ex-08)、[EX-09](docs/guides/interface-examples.zh-CN.md#ex-09)。
- [x] <a id="if-08"></a>**IF-08 完成端到端验收**。按[全部九例及证据要求](docs/guides/interface-examples.zh-CN.md#cases)补齐夹具、故障注入与业务断言，分别记录模拟与真实链路，未跑项明确留空。不做格式或上下文方案对照实验。

[仓库地图](docs/README.md) · [当前变更](CHANGELOG.md) · [历史清单](docs/archive/2026-07-04/TODO.md)
