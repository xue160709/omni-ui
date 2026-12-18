# OmniUI 仓库地图 · Repository map

| 入口 | 职责 | 从这里开始 |
| --- | --- | --- |
| [SDK · Core](../packages/core/) | 交互协议、候选判断、调度、确认与回执 | [Turn 生命周期](concepts/turn-lifecycle.md) |
| [SDK · React](../packages/react/) | 注册页面、业务对象和动作，采集页面快照 | [中文快速开始](getting-started/quick-start.zh-CN.md) · [Quick start](getting-started/quick-start.md) |
| [AI Bridge](../packages/react/src/ai-bridge/) | React 的可选导出。将本轮上下文交给应用已有的助手，复核返回的提议 | [接入指南](guides/ai-bridge.zh-CN.md) · [公开接口](reference/public-api.md) |
| [OmniUI Skill](../skills/) | 编程助手在开发时读取的项目接入方法 | [SKILL.md](../skills/omniui/SKILL.md) |
| [可选 shadcn](../packages/shadcn/) | 组件源码与注册表生成 | [接入指南](guides/shadcn.md) |

## 按目标运行示例

在仓库根目录安装依赖并运行 `npm run build:runtime`。下列工作区均保留独立入口。

| 目标 | 源码 | 命令 |
| --- | --- | --- |
| 第一条本地命令 | [最小页面](../examples/react-vite-minimal/) | `npm -w examples/react-vite-minimal run dev` |
| 自带助手提议、校验和回执 | [轻量 Todo](../examples/react-ai-bridge/) | `npm -w examples/react-ai-bridge run dev` |
| 观察通用确认和取消 | [账户归档](../examples/react-llm-confirmation/) | `npm -w examples/react-llm-confirmation run dev` |
| 连续交互、语音、路由与自定义模型设置 | [完整 Todo](../apps/demo-todo/) | `npm run dev` |

完整 Todo 复用 SDK 的会话与连续交互能力。仅接入已有助手可直接看轻量 Todo，无需复制完整应用。[本机模型与语音](guides/continuous-interaction.zh-CN.md)另需本机资源。

## 状态与执行

- [交互图](architecture/runtime-architecture.svg)展示输入、校验和应用执行的关系。
- [Task、Turn、Operation](architecture/continuous-interaction.zh-CN.md)分别跟踪用户目标、单轮输入和已发出的业务操作。只接一个本地动作时不必引入全部机制。
- [AI Bridge 提议状态机](guides/ai-bridge.zh-CN.md#提议状态机)管理一次提议及其确认。模型理解原话，应用负责最终鉴权与写入。
- [融合审查与回放](audits/multimodal-fusion-audit.zh-CN.md)记录指向、时序与歧义的复现实验。

## 维护与历史

[发布流程](release.md)和[当前变更](../CHANGELOG.md)用于核对发布准备。[注册表生成脚本](../packages/shadcn/scripts/build-registry.mjs)同时写入 [Pages 发布目录](../public/r/) 和 [Todo 本地预览目录](../apps/demo-todo/public/r/)，修改源配方后统一生成。

- [2026 年 7 月评估](archive/2026-07-04/report.md) · [当时的任务清单](archive/2026-07-04/TODO.md) · [复查记录](archive/2026-07-04/建议.md)
- [运行时重构基线](archive/runtime-refactor/VUI_GUI_RUNTIME_REFACTOR_BASELINE.md) · [完成审计](archive/runtime-refactor/VUI_GUI_RUNTIME_REFACTOR_COMPLETION_AUDIT.md)

历史材料保留当时的文件名、版本和测试数字。当前入口以本页和包的 exports 为准。
