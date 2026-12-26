# OmniUI

[English](README.md) | [中文](README_CN.md)

让用户说「打开设置」就能直达页面，或选中一条待办后说「把这个改到周五」。**先安装 OmniUI Skill，再把接入和验证交给编程助手。** 无需预先选择或安装 SDK。

## 1. 在目标项目中安装 Skill

以 Codex 为例，在你的应用根目录运行以下命令。需要 Node.js 22 或更高版本。

```bash
npx --yes skills add xue160709/omni-ui --skill omniui --agent codex -y
```

## 2. 新开一个 Codex 会话，告诉它你想做什么

把「打开设置」换成你应用里的真实操作，发送下面这段话。

```text
$omniui 请在当前项目完成 OmniUI 接入，先跑通语音指令「打开设置」。
检查现有路由、组件和权限，复用已有操作，生成 llms.txt、公开界面目录和本地检索索引。
按需安装和配置 SDK，保留原有点击路径。运行构建和测试，验证是否真的打开了目标页面。
告诉我如何复现、哪些功能可以语音直达、哪些还不行及原因。区分文本模拟和真实语音测试。
```

[OmniUI Skill](skills/omniui/SKILL.md) 只在开发时使用。只需[生成界面目录](skills/omniui/references/discovery.md)时无需 SDK。需要执行操作时，应用仍负责权限检查、确认和业务逻辑。

[其他编程助手与手动安装](skills/README.md#在其他项目使用) · [语音直达验收](docs/guides/interface-validation.zh-CN.md) · [手动接入 SDK](#手动接入-sdk)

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
包版本：`0.4.0`。
协议版本：`1.0`。

[更新记录](CHANGELOG.md) · [从 0.3.x 升级](docs/release.md#upgrading-from-03x)

## 手动接入 SDK

大多数 React 项目只需要：

```bash
npm install @xue160709/omni-ui-react@0.4.0
```

AI Bridge 从 `0.2.0` 开始提供。已使用 `0.1.0` 的项目应同时升级直接依赖的 Core 和 React。

默认样式需要显式导入：

```ts
import "@xue160709/omni-ui-react/styles.css"
```

`@xue160709/omni-ui-react` 根入口不会自动导入 CSS。

## 应该使用哪个包？

- 大多数 React 应用：`@xue160709/omni-ui-react`
- 框架无关协议、校验、CommandEnvelope、resolver adapter 或服务端集成：`@xue160709/omni-ui-core`

React 应用通常也不需要手动安装 `@xue160709/omni-ui-core`，因为它已经是 `@xue160709/omni-ui-react` 的依赖，并由 React 包重新导出常用 API。

## 5 分钟本地命令

首次接入不需要 LLM API Key、麦克风权限或 server resolver。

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
- [`apps/demo-todo`](apps/demo-todo/)：更完整 demo 和 package-consumer 验证。

## 本地开发

```bash
npm install
npm run dev
npm run verify:release
```

配置好本机模型后，可用 `npm run dev:local` 启动 MLX 和 SenseVoice，见[本机接入与走查](docs/guides/continuous-interaction.zh-CN.md)。

`npm run dev` 启动 `apps/demo-todo` 开发服务器。在[设置页](docs/guides/continuous-interaction.zh-CN.md#在设置页连接模型)填写 API URL、模型和 API Key 即可连接硅基流动或其他兼容 OpenAI Chat Completions 的服务。

`npm run verify:release` 会运行类型检查、单测、构建、界面发现验收、最小示例和 package tarball consumer 验证。

各包的职责和开发说明见[组件包指南](packages/README.md)。
