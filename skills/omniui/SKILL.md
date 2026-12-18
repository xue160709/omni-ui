---
name: omniui
description: 给已有 React 页面低改动接入 OmniUI SDK，或用 OmniUI AI Bridge 对接现有助手。适用于对象指向、文本和语音命令、业务动作声明、确认与过期回执排查。Use for OmniUI integration and migration in React.
---

# OmniUI Skill

从用户指定的一条真实操作开始，例如点选一行后说“把这个改到周五”。先在目标项目中找到列表渲染、稳定 ID、现有业务函数、权限检查和测试。用已有状态和写入函数，避免引入第二套业务状态。说明哪些绑定可以从代码确定，哪些风险、写入字段或权限仍需业务方决定。未确定的写入动作保持关闭。

## 选择接入方式

- 本地文本、语音或规则命令用 `@xue160709/omni-ui-react`。仅在需要跨轮补充、更正或恢复时评估 `useContinuousInteraction`。已有对话流程可保留。
- 已有助手需要获取当前可操作对象、提交结构化提议时，检查已安装包是否导出 `@xue160709/omni-ui-react/ai-bridge`。从这里单独导入 `useAiBridge`。先核对目标项目锁文件、包 exports 和类型声明。不要假设发布版本已包含工作树里的功能。
- 接入工作复用项目已有组件库和请求客户端。无需复制 Todo、安装 shadcn 或引入特定模型。只做审查时提供映射和缺口，保留工作树原状。

## 最小改动

1. 复用现有 `MultimodalProvider` 或在页面外添加一个。在每个可操作对象上用 `MultimodalGroup` 标注稳定的界面 id、label、role 和 entity。排序、过滤和重渲染后仍应定位同一条记录。
2. 在 Provider 内用 `useInteractionActions` 注册动作。声明 attachTo、executeScope、risk、availableWhen 和 execute。仅对明确允许助手调用的动作开启 `modelCallable`。用 `paramsSchema` 白名单校验参数。由本地 `context.target.entity` 绑定真实记录，复用现有业务写入及服务端鉴权。
3. 使用 Bridge 时限定 `allowedActionIds`。按需开放 stateKeys。调用 `const turn = bridge.begin({ text })`，审查标签和用户输入的隐私后只向助手传递 `turn.context`。接收形如 `{"action":"todo.move","target":"todo.report","params":{"due":"周五"}}` 的提议并调用 `await turn.propose(proposal)`。模型凭据由应用管理，异常时调用 `bridge.cancel(turn.turnId)`。
4. 对 `needs_confirmation` 显示本地可信控件，展示目标、动作和关键参数。用展示时绑定的 pending.turnId 调用 bridge.confirm 或 bridge.cancel。确认方法不交给模型。对澄清请求收集新输入；等待远端结果时根据 requestId 核对回执，避免重复提交。

## 验收

用目标项目的测试和构建命令验证。覆盖原点击路径、指向正确行、缺少目标、参数非法、等待时换行、取消与重复确认。分别说明模型提议、SDK 回执、业务数据变化。报告改动文件、保留的原逻辑和未验证项。

在 OmniUI 源码仓库内可对照 `examples/react-vite-minimal/src/App.tsx`、`examples/react-ai-bridge/src/App.tsx` 和 `docs/guides/ai-bridge.zh-CN.md`。在外部项目中以实际安装版本为准。
