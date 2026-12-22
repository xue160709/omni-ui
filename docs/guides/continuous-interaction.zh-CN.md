# 连续交互接入与待办走查

## 在设置页连接模型

运行 `npm run dev`，打开终端显示的 Todo 地址，进入「设置」。填写 API URL、模型 ID 和 API Key，点「保存」后打开 Chatbot 发送消息。默认使用硅基流动的 `https://api.siliconflow.cn/v1` 和 `MiniMaxAI/MiniMax-M2.5`。未配置模型时仍可使用本地规则。

接口需兼容 OpenAI Chat Completions。只填域名时会追加 `/v1/chat/completions`，填写带路径的基础地址时会追加 `/chat/completions`，也可以直接填完整请求地址。远端服务需使用 HTTPS，本机回环地址可使用 HTTP。不要在地址中放入密钥或查询参数。

配置保存在当前浏览器的 localStorage 中，按站点和端口隔离。切换请求地址后需重新填写密钥，保存新的连接配置会开启新对话。仅默认硅基流动接口可在页面密钥留空时使用服务端的 `SILICONFLOW_API_KEY`。配置表单不进入模型的页面快照。普通开发模式使用 Web Speech，语音数据的处理方式取决于浏览器。

## 本机模型与语音

已配置的 Apple Silicon 工作区在仓库根目录运行 `npm run dev:local`，打开命令行显示的地址，进入待办，打开 Chatbot。页面顶部显示具体模型名。使用“语音输入”开始录音，点“完成录音”后核对转写，按发送。也可从“导入语音”选择 30 秒内、12 MB 以内的浏览器支持的音频。转写先进入草稿。推理时说“停止”可以打断回复。用 Ctrl+C 停止服务。

[启动脚本](../../apps/demo-todo/scripts/local-demo.mjs)使用回环地址，先检查 MLX 健康状态，再启动 Vite。语音在浏览器解码成 16 kHz 单声道 PCM，传到本机 [SenseVoice 识别器](../../apps/demo-todo/scripts/sensevoice.py)，服务不保存录音。模型和识别器仅用于本地开发。此模式固定使用本机 MLX，无需填写 API Key。

其他机器需自行准备以下资源，本仓库不包含权重或 Python 环境。

- 在根目录用 `uv venv --python 3.12 .omni-local/env` 创建独立环境，运行 `uv pip install --python .omni-local/env/bin/python mlx-lm==0.32.2 sherpa-onnx==2.0.4 numpy==2.5.5`。也可用环境变量 `OMNI_PYTHON` 指定已有解释器。
- 将本地 MLX 模型目录的绝对路径写入 `.omni-local/model-path`，或使用 `OMNI_MLX_MODEL`。本次实测 Qwen3-4B-Instruct-2507-MLX-4bit。
- 将 sherpa-onnx SenseVoice 2024-07-17 的 `model.int8.onnx` 和 `tokens.txt` 放进 `.omni-local/sensevoice/`，或用 `OMNI_SENSEVOICE_DIR` 指定目录。可通过 `OMNI_DEMO_PORT` 指定应用端口。
- 开发时可用 `OMNI_SAMPLE_DIR` 指向只含测试 WAV 的目录，最多读取 12 个不超过 2 MB 的文件。样本会发送到该开发页面，禁止使用私人录音目录。默认关闭。

## 新增、删除与清空

[待办历史](../../apps/demo-todo/src/todo-history.ts#L36)只保存受影响条目的内容、原位置及列表 ID 顺序。与改期、改优先级和完成状态共用同一条历史，最多 100 条。恢复时核对列表顺序、内容、版本和持久化状态。撤销新增只移除原 ID。重做删除或清空只处理原来那一组，清空指清空已完成项。新修改会截断重做分支。历史保存在当前标签页的 sessionStorage，可能包含被删除条目的标题、描述和项目，关闭标签页后不保证保留。业务数据仍使用 localStorage。

### 本机走查与修复记录

| 严重度 | 现象与复现 | 原因、处理与复验 |
| --- | --- | --- |
| P1 | 清空两条等待确认时，手动勾选第三条，提示扩大到三条 | [确认范围](../../apps/demo-todo/src/App.tsx#L2011)原来读取实时集合。现在冻结原 ID 并再次校验，提示仍为两条，旧确认未删除任何数据。 |
| P1 | 语音将“周报”识别成“周宝” | [语音提交](../../apps/demo-todo/src/App.tsx#L1868)拦截未匹配的“把…改到…”类转写，保留草稿。实测未写入，编辑后日期改为周五。 |
| P1 | 新增、改期、连续撤销、刷新后重做可能丢失字段版本 | [反向操作](../../apps/demo-todo/src/todo-history.ts#L61)同步经验证的字段版本，自动化验证恢复原 ID 和后续日期，手动改动过的新增项不会被误撤销。 |
| P2 | 等待模型期间旧焦点自然过期，明确的删除、清空也被拦截 | [快照比较](../../packages/react/src/assistant-conversation.tsx#L381)仅允许应用声明的独立目标，且旧快照按时效清理后必须与当前焦点完全一致。延迟回归中“删除写周报”进入确认，“删除这个”仍被拦截。 |
| P2 | 大提示首次处理约 35 秒且新增目标错误，查询有时被当作操作 | [本地提示](../../apps/demo-todo/src/App.tsx#L1948)压缩已过滤快照，区分问答与操作。实测语音新增“取快递”、删除确认、两条清空、读取三条任务及完成状态。耗时只代表本机单次记录。 |

实测使用 macOS 普通话合成的四段音频，在浏览器内回放并送入同一识别流程。新增由 Qwen 推理，撤销和重做由本地控制词处理。浏览器走查还覆盖停止生成后立即改期、暂停插话、确认取消、跨刷新恢复。未采集现场麦克风，权限弹窗和环境噪声仍需真机验证。

## 走查发现与修复

| 优先级 | 复现与影响 | 原因、修复和验收 |
| --- | --- | --- |
| 高 | 批量操作执行中停止，迟到的成功反馈可能出现在新页面 | [运行时](../../packages/react/src/runtime.tsx#L2116)曾把回执和界面反馈一起发布。现在保留业务结果，已中止的批次不能闪烁成功提示或移动焦点。 |
| 高 | 准备修改但没指定日期，补上日期后可能跳过确认 | [任务状态](../../packages/core/src/task.ts#L224)在补参时丢失了确认要求。现在沿用草稿的要求，补齐后仍要确认。原请求结果未明时，即使改换对象也先暂存。 |
| 高 | 关闭聊天再打开，旧请求未返回时新指令可能被忽略 | [聊天面板](../../apps/demo-todo/src/App.tsx#L1928)只中止网络请求，传输层可能迟迟不返回。关闭时同步解除会话提交限制。[回归测试](../../apps/demo-todo/src/App.test.tsx#L1032)先完成第二项，再送达旧回复，第一项保持不变。 |
| 中 | 选中另一条待办说“这个也一样”，可能沿用上次目标 | [目标解析](../../apps/demo-todo/src/continuous-todos.ts#L46)检查指向来源、时效与选择冲突。面板选择只用于一次指令，指向不明确时列出候选。 |
| 中 | 说“算了，把前一个也恢复”未继续撤销，点撤销可能清空正在编辑的文字 | [控制词](../../packages/core/src/task.ts#L66)按整句识别连续撤销。[会话提交](../../packages/react/src/assistant-conversation.tsx#L278)区分快捷按钮和输入框提交。验收时检查两条待办及未发送草稿。 |

## 本地复验

在仓库根目录运行 `npm run dev`，打开待办页面的 Chatbot。以下流程使用默认数据，无需配置模型。先在“这次指向的待办”选择“写周报”。

| 输入或动作 | 应观察到的结果 |
| --- | --- |
| 把这个移到明天 → 不对，改成周五 | 只有写周报的日期变化，最后为周五 |
| 等一下 → 先看看周五有什么安排 → 继续刚才的 | 查询不写入，已生效的修改无需再执行 |
| 指向买牛奶 → 这个也一样 | 买牛奶也改到周五 |
| 撤销最后一个 → 算了，把前一个也恢复 | 买牛奶恢复今天，写周报回到明天 |
| 重做 → 输入草稿后点撤销 → 再撤销 | 草稿保留，两条回到初始日期 |
| 准备把买牛奶改到明天 → 不对，是第二个 → 确认执行 | 只有写周报变化。撤销后进行下一段 |
| 准备把周报改到周五 → 暂停 → 刷新 → 继续 | 重新出现确认，取消后再说确认也不能写入 |
| 把周报改到 → 周五 → 打开日历 → 返回上一页 | 只补缺少的日期，核对日历和待办的同一条记录 |
| 撤销 → 完成第二个任务 → 撤销 | 日期和完成状态各自恢复 |

已写入后再改指别的对象，系统暂存新目标。先撤销原效果，再继续并确认新目标。手动改过同一字段后，旧撤销会被拒绝。多项暂停任务用“继续第一个”等方式选择，最近暂停的排在前面。

## 组件如何接入

现有单轮调用可以继续使用。连续交互按应用启用，保留原有 Turn 的解析、权限、确认、执行和验证流程。[设计说明](../architecture/continuous-interaction.zh-CN.md)列出了各阶段的决策依据。

```tsx
import { useAssistantConversation, useContinuousInteraction } from "@xue160709/omni-ui-react"
import { todoContinuity, type EditableTodo } from "./continuous-todos"

function useTodoChat(todos: EditableTodo[]) {
  const tasks = useContinuousInteraction(todoContinuity(() => todos))
  return useAssistantConversation({
    handleInput: text => tasks.submit(text),
    onInterrupt: tasks.interrupt,
  })
}
```

片段需放在已经注册待办对象和动作的 InteractionProvider 下。完整接线见[待办面板](../../apps/demo-todo/src/App.tsx#L1793)及[业务适配器](../../apps/demo-todo/src/continuous-todos.ts)。

1. 用 `interpret` 识别新任务、补答、纠正、重复、追问或插话。返回 undefined 可交给原助手。指代默认有效 120 秒。用 `question` 和 `describe` 呈现候选与具体改动。
2. 用 `validate` 限制可保存字段和值域，`read` 提供当前值和版本。所有写入路径，包括手动编辑，都要更新相应版本。执行器写入时再次比较预期版本，远端应用应在服务端完成原子比较与更新。
3. 用 `resolve` 把可信的本地规则映射到已有动作。模型建议继续走模型权限与确认流程。用 `receipt` 返回实际写入后的值和版本。撤销和重做同样经过动作校验。没有可靠反向操作时清空跨越该操作的历史。
4. 语音可传 `tasks.submit(voiceInput)`。部分识别可停止播放或暂停可中止的准备工作，不能写入。最终识别去重并检查置信度及候选分歧。待办面板先把最终识别放入输入框，允许用户编辑。停止播放需宿主提供 `stopPlayback`。
5. 远端写入时给 Provider 的 `operations` 传入稳定的 [OperationLedger](../../packages/core/src/operations.ts)，按租户、账号和工作区隔离 scope。后端按 requestId 去重，提供 query 和可选 cancel，推送回执用 receive，并提供递增版本。查询成功时先更新业务快照。请求取消后仍可能收到成功回执。刷新后只核实未结请求，不能自动重发。若没有查询能力，须接入推送或人工核实。
6. 任务与操作存储都是可选的。待办使用当前标签页的 sessionStorage 保存结构化任务和效果，不恢复确认权限。只允许存储适合本地保存的数据。切换用户时更换 scope 和账本实例。

## 验证范围

自动化用例覆盖[任务与异步回执](../../packages/core/test/continuous.test.ts)、[React 交互](../../packages/react/test/continuous.test.tsx)和[待办场景](../../apps/demo-todo/src/continuous.test.tsx)。运行 `npm test`、`node scripts/replay-fusion-scenarios.mjs` 和 `npm run verify:release` 可分别复验工作区、融合场景及打包消费。

待办可撤销的字段为日期、优先级、完成状态。日期沿用应用的今天、明天、本周和星期标签。新增、删除与清空的反向操作由待办应用实现。其他应用的批量提交原子性由业务执行器提供。外部云模型和远端服务的取消、查询能力需要在对应环境另行验证。

## 0.3.0 接入变化

- 声音开始时，`useVoiceAdapter` 记录可见对象、顺序、选区和输入焦点的版本。持续收音的适配器可在每句开始时调用 `start` 收到的 `onSpeechStart`。正常停止仍接受最后一句。取消时中止信号，并在适配器内部隔离旧识别器，避免把旧事件发给新订阅者。
- 直接使用 `submitVoice` 或 `tasks.submit` 时，在发声开始保存 `api.getSnapshot().voiceRevision`，随输入传回。也可传与 `Date.now()` 同时基的 `startedAt`。切页后若只有终稿，且缺少可核对的来源，需重新选择。切换租户时应重建 Provider 和账本。
- 中高风险动作都要确认。连续任务中的高风险动作要用文字或可信按钮确认。其他允许语音确认的任务要求发起和批准具有相同的非空 `sessionId`。提供 `stopPlayback` 后，“停”只停播，“取消操作”才请求取消业务。
- 异步成功回执的 `fieldVersion` 是这笔写入生成的字段版本。`version` 只给回执排序。比如接收 `ledger.receive(id, { status: "succeeded", version: 7, fieldVersion: "rev-42" })` 时，只有当前字段也在 `rev-42`、值符合计划且版本确实变化，才记录撤销。缺少归属证据仍可显示成功。服务端写入和撤销都需比较预期版本。
- 启用存储时，账本按 scope 保留最近 100 条终态，供离页期间结算的任务重开核对。超出窗口或存储丢失时，需用原请求号向业务端核实。共享存储可发现已写入的锁。真正并发的多窗口写入仍要由服务端保证原子性和幂等。
- 在 Provider 配置 `onBatchReceipt={batch => log(batch.items)}`，其中 `log` 为宿主的开发日志函数。开发者可按 `commandId`、`requestId` 和 `status` 核对已提交、取消及拒绝项。回调不含执行器的原始 data。请勿将上一页的回执用作当前页成功提示。
