# 把现有 AI 助手接到 React 页面

用户点一下「写周报」，说「把这个改到周五」。OmniUI 记录这次指向，应用把当前可操作的对象和动作交给自己的助手。助手返回改期提议，由 OmniUI 复核目标和参数，再调用页面已有的改期函数。假如等待期间用户选了「买牛奶」，旧提议会被拦下。

## 桌面应用先核对加载方式

SDK 的包入口使用 ESM。Vite 渲染进程可直接静态导入。若 Electron 主进程或独立测试启动器使用 CommonJS，可以在异步初始化中调用 `await import("@xue160709/omni-ui-core/advanced")`，等加载完成再注册命令，或把依赖编入启动器。有的 TypeScript 加载器会把导入改写为 `require()`，此时运行会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。检查实际生成的代码，保留原生动态导入，避免依赖包内的私有路径。React Hook 仍由渲染端调用。

执行 `npm run verify:package-consumer` 时，仓库在临时外部项目安装两份 npm 实物包，编译并运行一份 CommonJS 入口，核对 Core 的来源序号、目的位置和 Bridge 导出。接入应用还需分别启动开发窗口和最终打包窗口。

## 先跑一遍 Todo

安装依赖后，如已按[本机配置](continuous-interaction.zh-CN.md)准备好 MLX 模型和 Python 环境，在项目根目录运行 `npm run dev:bridge:local`。这个示例不需要语音模型。输入“把写周报改到周五”，或选中一条待办后输入“归档这项”。文字和快捷按钮都会请求本机模型。展开结果可对比模型提议、执行回执和共享上下文。模型出错时不会自动切换到模拟回复。

模型负责理解原话。SDK 核对目标、动作、参数和确认状态。示例允许周五和周六，若模型给出一个合法但不符合原意的日期，单靠字段校验无法发现这个偏差。

没有本地模型时，可以运行离线示例。

```sh
npm run build:runtime
npm --workspace examples/react-ai-bridge run dev
```

[离线示例](../../examples/react-ai-bridge/src/App.tsx)用一个延迟返回的本地函数模拟助手。无需密钥、模型下载或后台服务。

1. 选「写周报」，点「改到周五」。只有这一行的日期变化。再点同一指令，检查没有变化的回执。
2. 点「归档这项」，先取消，再重新发起并确认。确认前页面保留原待办。
3. 刷新后选「写周报」，点「改到周五」，立即选「买牛奶」。两行都应保持「今天」。
4. 展开页面上的 JSON，对照本轮共享的上下文和实际回执。

## 已有业务页面要做什么

| 工作 | 应用开发者 | OmniUI |
| --- | --- | --- |
| 识别一条待办 | 给现有行一个稳定的对象 ID，绑定业务实体，提供可读标签 | 跟踪可见对象、点选、焦点和页面变化 |
| 允许哪些操作 | 注册已有函数，明确 `modelCallable: true`、风险、可用条件和权限 | 只提供当前可用且已开放的对象和动作，执行前再核对 |
| 接受哪些参数 | 用 `paramsSchema` 校验并选出可写字段，用 `paramsFrom` 或执行上下文绑定本地 ID | 解析提议，保留模型来源，走现有调度和校验流程 |
| 理解用户意图 | 应用选择模型、提示词、上下文历史、重试和超时策略 | 提供可序列化的本轮上下文，拒绝过期或有歧义的提议 |
| 确认与反馈 | 展示可信确认控件和结果，服务端执行最终鉴权 | 管理一次性提议和确认，返回执行回执 |

已经使用 `MultimodalProvider`、`MultimodalGroup` 和 `useInteractionActions` 的应用可以直接复用这些声明。普通页面需要先建立对象和业务动作的映射。SDK 不会从一个按钮的文案推断它能写哪条数据库记录。

## 连接自己的助手

在 `MultimodalProvider` 里的组件调用 Hook。把示例中的 `myAgent.resolve` 换成应用已有的接口。服务端保管模型密钥。只发送 `turn.context`，把 `turn`、快照、执行函数和确认方法留在页面内。

```tsx
import { useAiBridge, type AiBridgeTurn } from "@xue160709/omni-ui-react/ai-bridge"

const bridge = useAiBridge({
  allowedActionIds: ["todo.move", "todo.archive"],
  actionTerms: { "todo.move": ["改到", "改期"], "todo.archive": ["归档"] },
  paramHints: { "todo.move": { due: ["周五", "周六"] } },
})

async function submit(text: string) {
  let turn: AiBridgeTurn
  try {
    turn = bridge.begin({ text })
  } catch (error) {
    if (error instanceof RangeError) return { ask: "请缩小范围，或只点选一项。" }
    throw error
  }
  if (!turn.context.targets.length) {
    turn.cancel()
    return { ask: "请指定一项可操作的任务。" }
  }
  try {
    const proposal: unknown = await myAgent.resolve(turn.context)
    return await turn.propose(proposal)
  } catch (error) {
    turn.cancel()
    throw error
  }
}
```

把「写周报」改到周五时，助手只需要返回这条提议。

```json
{ "action": "todo.move", "target": "todo.report", "params": { "due": "周五" } }
```

`target` 必须出现在该轮的 `context.targets`，而且该对象的 `actions` 必须包含这个动作。不要把模型返回的业务 ID 直接传给写入接口。应用从 `context.target.entity` 取真实业务记录，服务端再校验操作者和数据版本。`paramHints` 只描述期望格式。只要提议带有非空参数，就要在本地声明 `paramsSchema`，并让解析结果只包含业务允许写入的字段。

默认上下文省略页面路由、业务实体 ID、页面状态和对象状态。需要共享到期日时，可设置 `stateKeys: ["due"]`。页面状态使用单独的 `pageStateKeys`。如果把客户编号直接写进界面对象 ID，它仍会出现在上下文中。标签、别名、动作说明、参数提示和用户原话也可能包含隐私。内置规则只能识别部分敏感字段，发送前仍要按业务要求审查这些内容。

`allowedActionIds` 可以进一步缩小已有动作范围，空数组会关闭所有动作。设置 `allowedRiskLevels` 时，动作需要明确标注允许的风险等级。默认最多三个相关候选，先按名称、序号和焦点匹配。`maxObjects` 可指定焦点优先上限，预算仍生效。`omittedTargetCount` 报告省略项，`selectedCount` 报告可操作的选区数量。按需传入 `actionTerms` 辅助大型动作表筛选。单条提议还可使用 selector。跨页查询、批量审批与预算详见[选择器示例](../../skills/omniui/references/selection.md)。

例如“归档第 20 条”可返回 `{"action":"todo.archive","selector":{"kind":"ordinal","index":20}}`。序号从 1 开始，按原展示顺序核实，禁用行也占位置。不要把候选数组的第一项当作原列表第一项。按名称使用 `{"kind":"query","text":"写周报"}`，单一当前指代使用 `{"kind":"selected"}`。一次只给 target 或 selector 其中一个。重名、跨列表歧义、未展示的目标和已裁掉的动作都需要重新定位。遇到“全部”先转入独立集合流程，禁止拆成多次单条提议。

默认预算限制最终紧凑序列化的界面上下文。没有分词器时最多 1,200 UTF-8 字节。提供 `budget: { maxBytes: 4800, maxTokens: 1200, countTokens: text => tokenizer.encode(text).length }` 时两道上限同时生效，分词器需要同步运行。先丢弃可选状态或整组候选。连最小描述都超限才抛出 RangeError，此时不要回退到全量快照。模型的额外提示词、历史和工具声明应在发送前另计。完整对照见[上下文与性能验证](../audits/omni-context-budget.zh-CN.md)。

## 提议状态机

[AI Bridge](../../packages/react/src/ai-bridge/index.ts) 在页面内维护四个阶段。图中的终点表示本次提议结束。业务结果由回执表达。只有通过本地初检的提议才会进入 [SDK 的 Turn 流程](../concepts/turn-lifecycle.md)。

```mermaid
stateDiagram-v2
    [*] --> open : begin
    open --> proposing : propose
    open --> [*] : 取消或新一轮取代
    proposing --> [*] : 无需确认或未通过检查
    proposing --> awaiting_confirmation : 需要用户确认
    awaiting_confirmation --> [*] : 取消、过期或上下文失效
    awaiting_confirmation --> confirming : 用户确认并通过复核
    confirming --> [*] : 返回调度结果
```

例如，点「归档这项」后收到 `needs_confirmation`，Bridge 停在 `awaiting_confirmation`。点击取消会结束这次提议。用户若改口，使用最新输入重新 `begin`。新一轮会使之前的提议失效，已发出的写入仍须核对业务回执。

## 确认和结果

中、高风险动作和显式要求确认的动作会先返回 `needs_confirmation`。未声明 `risk` 的动作默认按中风险确认。如果配置了 `allowedRiskLevels`，未分级动作会被过滤。用本地组件显示动作、目标和关键参数。确认按钮绑定当前展示的 `turnId`，不要把确认方法注册成模型工具。

`pendingConfirmation.paramsSummary` 只展示提议中由本地校验保留的字段，使用校验后的值，并排除 `paramsFrom` 绑定的业务字段。如果校验新增了提议之外的顶层字段，必须在本地配置中允许显示，例如 `confirmationKeys: { "todo.move": ["notifyAttendees"] }`。否则 Bridge 拒绝生成确认请求。可信界面要把这些字段翻译为实际后果，例如“改到周五并通知参会人”。不要把私密标识加入白名单。确认时会复核完整参数，校验结果发生变化就要重新发起操作。

```tsx
const pending = bridge.pendingConfirmation
return pending && (
  <section data-mm-ignore="true">
    <p>确认对「{pending.target.label ?? pending.target.id}」执行「{pending.actionTitle ?? pending.action}」？</p>
    {typeof pending.paramsSummary?.due === "string" && <p>新到期日为{pending.paramsSummary.due}</p>}
    <button onClick={async () => showReceipt(await bridge.confirm(pending.turnId))}>确认</button>
    <button onClick={() => bridge.cancel(pending.turnId)}>取消</button>
  </section>
)
```

每一轮只接受一次提议。若一次点名了多条待办，或名称与序号、指向冲突，请用户重新点选或答复，再用最新输入开启新一轮。默认确认有效期为 30 秒，可用 `confirmationTtlMs` 缩短。异步授权返回后会再次检查期限。取消和新输入能阻止尚未开始的写入，已交给业务系统的写入需要按其实际结果处理。不要用取消替代业务撤销。

直接调用 `dispatchCommand` 时，传入 `signal` 可以中止等待中的权限和策略检查。两种回调都能从上下文取得信号，用它取消昂贵的只读请求。动作和本次批准各有期限时取较早者。授权和策略回调抛错时拒绝本次请求。无确认期限又未传信号的调用，宿主仍要为外部服务设定超时。不要把写入移到授权回调中。

| 回执状态 | 给用户的反馈 |
| --- | --- |
| `committed` | 执行器报告状态已变化，已配置的后置校验通过 |
| `noop` | 目标已处于所需状态，未产生新变化 |
| `needs_clarification` | 需要用户明确指向 |
| `needs_confirmation` | 等待用户确认，再显示最终回执 |
| `pending` | 业务系统仍在处理 |
| `unverified` | 暂时无法核实，包括只返回 `void` 的旧执行器 |
| `rejected`、`cancelled`、`failed` | 根据拒绝、取消或失败原因处理，避免自动重试写入 |

有异步任务时，在 `MultimodalProvider` 上传入应用的 `operations={ledger}`。执行器返回 `{ status: "pending", operationId }` 后，按 `requestId` 对接服务端回执。通过 `ledger.receive(requestId, { status: "succeeded", version, effectId })` 写入带单调版本的结果，或使用账本的查询能力。用 `useAiBridge({ onOperationSettled })` 观察后续结果，也可调用 `bridge.getReceipt(requestId)`。跨页面恢复、向服务端请求取消和冲突处理见[连续交互指南](continuous-interaction.zh-CN.md)。

这个入口只处理单个业务动作。需要语音时，由应用把最终转写交给 `begin`。对话补充、改口和多步任务由应用维护。语言规则只能拦截部分明显的否定、疑问和指向冲突，重要写入仍应要求明确确认。

## 怎样核对压缩后的请求

把同一份发声快照分别交给新旧请求构造器，保存提交前的完整输入，再把模型原样输出交给各自的提议解析器。比较输入长度、首个 token 时间和保持业务含义的提议数。单独列出原本走本地路由的句子。强制这些句子经过模型时，禁止执行提议，避免把模型的猜测当成应用已经做出的操作。

- 给模型的临时代号与业务 ID 要区分清楚。如果宿主映射了 `t1`，应明确要求 `target` 只能取候选中的代号，禁止在 `params` 中填写业务 ID。不要只写“禁止 ID”。缺少必填值、拿标签代替代号、照抄整个枚举字符串都应拒绝。
- 当一句话可能表示打开页面、说明用途或带词检索，核对真实动作和解析出的原词。两个不同的词都可能查不到结果。原词边界不清或输入只剩提示语时，先澄清，不查询，不把请求交给更宽的作用域。
- 发声快照只能保证序号仍然对应原列表。当“第十个”被识别成“第一个”，两个数字都可能有效。优先提供稳定名称。识别候选对数字有分歧、只有低置信度的序号或动作有重要后果时，先读回目标名称并要求明确确认。不要猜回另一个数字。
- 核对回执后实际选中的页面、激活的链接和读回的字段值。回执和页面就绪分开计时。把恢复测试状态的操作与首次结果分开，详见[语音验收](../../skills/omniui/references/voice-validation.md)。
