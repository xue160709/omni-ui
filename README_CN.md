# OmniUI

[English](README.md) | [中文](README_CN.md)

OmniUI 让已有 React 页面在不更换 UI 组件库、不接管业务状态的前提下，安全支持文本、语音和 AI 辅助命令。

OmniUI 不拥有你的业务状态。业务 action 和 executor 由应用自己拥有。模型不能直接调用业务代码，只能提出候选命令，再由本地校验、策略、确认和 executor 执行。

## 从哪里开始

| 你的目标 | 入口 | 可运行示例 |
| --- | --- | --- |
| 让已有页面支持“完成这个”等指令 | **OmniUI SDK** · [React](packages/react/) 和 [Core](packages/core/) | [本地规则，无需模型](examples/react-vite-minimal/) |
| 让现有助手操作页面 | **OmniUI AI Bridge** · [React 的可选子路径](packages/react/src/ai-bridge/) | [助手提议和确认](examples/react-ai-bridge/) |
| 让编程助手帮你改项目 | **[OmniUI Skill](skills/omniui/SKILL.md)** · 开发时使用，不进入应用包 | [在其他项目使用](skills/README.md) |

例如，用户点选「写周报」，再说「把这个改到周五」。应用声明待办的稳定 ID、允许修改的字段和改期函数。SDK 记录指向并校验动作。需要模型时，AI Bridge 将本轮可操作的对象交给已有助手，收到提议后重新核对目标。等待期间选中了另一行，旧提议会被拦截。

在支持项目 Skill 的编程助手中可输入 `$omniui 给现有待办列表接入改期，复用原有更新函数，验证切换目标时不会改错行。`

## 已经有自己的 AI 助手？

从 `@xue160709/omni-ui-react/ai-bridge` 引入 `useAiBridge`。应用管理模型调用和对话，OmniUI 提供本轮可用的对象与动作，复核助手的提议，并把执行结果交还应用。普通 React 入口无需引入这个模块。

参见[外部助手接入指南](docs/guides/ai-bridge.zh-CN.md)和[待办示例](examples/react-ai-bridge/)。配置好 MLX 后可用 `npm run dev:bridge:local` 运行真实本机模型，也可使用离线模拟模式。

## 一条指令如何执行

下面是 [Turn 状态机](docs/concepts/turn-lifecycle.md)的常见路径。一次 Turn 处理一轮输入。任务可以跨轮延续，远端写入也可以在本轮结束后才返回结果。

```mermaid
stateDiagram-v2
    [*] --> created
    created --> listening : 语音
    listening --> resolving
    created --> resolving : 文本或助手
    resolving --> needs_clarification : 指向不明
    needs_clarification --> resolving : 补充信息
    resolving --> ready
    ready --> validating
    validating --> awaiting_confirmation : 需确认
    awaiting_confirmation --> ready : 用户确认
    awaiting_confirmation --> cancelled : 用户取消
    validating --> rejected : 校验未通过
    validating --> executing : 校验通过
    executing --> verifying : 检查执行结果
    verifying --> committed
    executing --> committed
    executing --> pending : 等待远端回执
```

`ready` 表示已有候选命令，`committed` 才表示变更已提交。`pending` 会结束本轮，后续通过 `requestId` 核对写入结果。取消对话不会撤回已发出的写入。

查看 [18 个状态与完整转换](docs/concepts/turn-lifecycle.md)、[AI Bridge 的提议与确认](docs/guides/ai-bridge.zh-CN.md#提议状态机)和[跨轮任务与写入回执](docs/architecture/continuous-interaction.zh-CN.md)。

## 状态

当前状态：alpha。
包版本：`0.2.1`。
协议版本：`1.0`。

[更新记录](CHANGELOG.md) · [从 0.1.0 升级](docs/release.md#upgrading-from-010)

## 安装

大多数 React 项目只需要：

```bash
npm install @xue160709/omni-ui-react@0.2.1
```

AI Bridge 从 `0.2.0` 开始提供。已使用 `0.1.0` 的项目应同时升级直接依赖的 Core、React 和可选的 shadcn 包。

默认样式需要显式导入：

```ts
import "@xue160709/omni-ui-react/styles.css"
```

`@xue160709/omni-ui-react` 根入口不会自动导入 CSS。

## 应该使用哪个包？

- 大多数 React 应用：`@xue160709/omni-ui-react`
- 框架无关协议、校验、CommandEnvelope、resolver adapter 或服务端集成：`@xue160709/omni-ui-core`
- 可选的 shadcn/ui 源码组件和 registry recipe：`@xue160709/omni-ui-shadcn`

使用 OmniUI runtime 不需要 shadcn。React 应用通常也不需要手动安装 `@xue160709/omni-ui-core`，因为它已经是 `@xue160709/omni-ui-react` 的依赖，并由 React 包重新导出常用 API。

## 5 分钟本地命令

首次接入不需要 LLM API Key、麦克风权限、shadcn 或 server resolver。

完整教程见 [中文 Quick Start](docs/getting-started/quick-start.zh-CN.md)，可构建示例见 [`examples/react-vite-minimal`](examples/react-vite-minimal/)。

核心路径是：

```text
用户输入
  -> Snapshot + Manifest
  -> Resolver Chain
  -> Validation / Policy / Confirmation
  -> CommandEnvelope
  -> Dispatcher
  -> 应用自己的 Executor
  -> Feedback / DevTools
```

输入 `完成第一个任务` 时，本地 rule 会解析当前可见 Todo，校验 `todo.complete`，执行应用自己的 executor，并返回 `{ status: "changed" }`。

## 文档

- [Quick Start](docs/getting-started/quick-start.md)
- [中文 Quick Start](docs/getting-started/quick-start.zh-CN.md)
- [概念说明](docs/concepts/index.md)
- [连续交互、打断与恢复](docs/guides/continuous-interaction.zh-CN.md)
- [多模态融合审查与修复报告](docs/audits/multimodal-fusion-audit.zh-CN.md)
- [DevTools](docs/guides/devtools.md)
- [错误码](docs/troubleshooting/error-codes.md)
- [安全与模型密钥](docs/architecture/security.md)
- [Server Resolver](docs/guides/server-resolver.md)
- [发布流程](docs/release.md)

## 示例

- [仓库目录与历史资料](docs/README.md)
- [外部助手接入](examples/react-ai-bridge/) 和 [独立确认流程](examples/react-llm-confirmation/)
- [`examples/react-vite-minimal`](examples/react-vite-minimal/)：首条本地命令路径，不需要模型 key。
- [`apps/demo-todo`](apps/demo-todo/)：更完整 demo、可选 registry 输出和 package-consumer 验证。

## 本地开发

```bash
npm install
npm run dev
npm run verify:release
```

配置好本机模型后，可用 `npm run dev:local` 启动 MLX 和 SenseVoice，见[本机接入与走查](docs/guides/continuous-interaction.zh-CN.md)。

`npm run dev` 启动 `apps/demo-todo` 开发服务器。在[设置页](docs/guides/continuous-interaction.zh-CN.md#在设置页连接模型)填写 API URL、模型和 API Key 即可连接硅基流动或其他兼容 OpenAI Chat Completions 的服务。

`npm run verify:release` 会运行类型检查、单测、构建、registry 验证、最小示例和 package tarball consumer 验证。

各包的职责和开发说明见[组件包指南](packages/README.md)。
