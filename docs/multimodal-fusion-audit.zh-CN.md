# OmniUI 多模态融合审查与修复

本次以本地提交 `ee76e9331c` 为基线。最值得处理的问题是**指令含义和界面证据可能同时出错，系统仍然给出可执行的决定**。例如，原版能把“不要完成第一个任务”识别成完成任务，也能把“第十一项”匹配到第十项。还发现了同一次点击重复加分、语音回调迟到后指错对象、旧确认与新操作混用等问题。

## 这个项目融合了什么

OmniUI 为 React 应用提供一条用自然语言操作已有页面的路径。用户点击一行，再说“完成这个任务”，系统要把“完成”对应到应用注册的业务动作，把“这个”对应到刚才指过的那一行。开发者仍然掌握业务数据和执行逻辑。

1. React 采集可见控件、业务对象、选择、输入焦点、指向和页面上下文，生成[交互快照](../packages/react/src/runtime.tsx)。
2. 文本或语音转写进入同一轮交互。规则或可选模型提出动作、对象及参数。[融合层](../packages/core/src/fusion.ts)综合语言、时间、焦点和动作可用性，决定继续、澄清或放弃。
3. [调度器](../packages/core/src/dispatcher.ts)核对实时状态、权限和确认，由应用的执行器完成操作，并按配置检查结果。

这属于事件与决策层的融合。仓库可以接收外部标注的注视或手势事件，未内置眼动追踪、手势识别或音视频联合训练。待办示例把听写结果填入可编辑草稿，用户发送时走文本路径。接入方使用 `submitVoice` 或开启直接提交的 `useVoiceAdapter` 时，才会把语音时间和候选转写交给融合层。详见[语音接入指南](guides/voice.md)。

## 修复前后对照

[回放脚本](../scripts/replay-fusion-scenarios.mjs)把相同的合成任务、事件和固定时间交给两个版本。17 项走规则解析和完整的交互决策，另 5 项直接提供候选，单独考察融合排序。脚本没有注册执行器，也不请求模型服务。

| 22 个定向场景 | 原版 | 修复后 |
| --- | ---: | ---: |
| 符合预期 | 6 | 22 |
| 本应停止或追问，却给出 `ready` | 12 | 0 |
| 给出 `ready`，但选错目标 | 1 | 0 |
| 本应正确识别，却未找到或要求澄清 | 3 | 0 |

`ready` 表示融合层提出可以继续的动作，后面还有权限校验和确认。表中 13 次错误放行发生在决策层，并不代表发生了 13 次实际写入。这组样本专门覆盖发现的缺陷和少量正常对照，不能用来估计真实用户的准确率。

| 输入与当时的界面 | 原版决策 | 修复后决策 |
| --- | --- | --- |
| “完成第二项” | 完成第 2 项 | 完成第 2 项 |
| “把周报标记为未完成” | 追问 | 恢复第 2 项为未完成 |
| 11 行中说“完成第十一项” | 完成第 10 项 | 完成第 11 项 |
| “不要完成第一个任务” | 完成第 1 项 | 不匹配动作 |
| “先别把第二个任务删除” | 删除第 2 项 | 不匹配动作 |
| “怎么删除第一个任务” | 删除第 1 项 | 不匹配动作 |
| “完成第一项和第二项”，只支持单目标 | 只完成第 1 项 | 不匹配单个动作 |
| “完成第一项”，识别置信度 0.03，刚点过第 1 项 | 完成第 1 项 | 追问 |
| “完成这个”，唯一一次指向已过去 29 秒 | 完成第 1 项 | 不匹配动作 |
| 选中第 1 项，同时指向第 2 项，说“完成这个” | 完成第 2 项 | 追问 |
| 说话时点第 1 项，结束 1.9 秒后点第 2 项，转写再晚 0.1 秒返回 | 追问 | 完成第 1 项 |
| 同一次点击支持一个置信度仅 0.01 的规则候选 | 完成第 1 项 | 追问 |

## 发现、依据与改动

### 1. 一次点击被当成多份独立证据

同一个指向事件可能同时进入语义焦点、最近目标和点击历史。原版分别给它们最高 0.24、0.18 和 0.24 分。即使规则置信度仅有 0.01，叠加明确 ID 和动作匹配也能把总分推到上限 1。现在用事件 ID 追溯来源，只取同一事件最强的一份。该样例得分为 `0.01 × 0.55 + 0.35 + 0.15 + 0.24 = 0.7455`，低于默认通过线 0.82。重复别名同样只取最强的一项。外部提供的指向置信度会影响权重。

[Chai 等人的多模态指代研究](https://arxiv.org/abs/1109.6361)讨论了时间、语义和上下文约束怎样共同确定指代。此次保留不同来源的证据，单独处理同源重复问题。见[焦点归并](../packages/core/src/focus.ts)、[打分规则](concepts/fusion-scoring.md)和[融合测试](../packages/core/test/fusion-boundaries.test.ts)。

### 2. 发声、界面操作、识别回调的先后顺序被混淆

[Oviatt 等人的语音与笔输入研究](https://chi1997.acm.org/proceedings/paper/slo.html)观察到先后和同时出现的多种组合。[W3C EMMA](https://www.w3.org/TR/emma/)提供了表达模态、时间、置信度和备选解释的方式。本项目据此复核了事件记录和时间对齐。

[时间窗口](../packages/core/src/fusion-context.ts)默认从开始发声前 1.5 秒到结束发声后 0.3 秒。缺少发声时间时按已有时间回退。事件时间与回调接收时间分开处理，过滤其他页面、明显晚到的选择以及过期焦点。若较晚的点击先到，融合层会根据窗口内的记录还原当时的指向，保留当前页面的实时焦点。重建快照时，已选中的对象保持原始选中时间。语义焦点默认有效 15 秒，最近目标最多保留 60 秒，并受自身过期时间约束。这些窗口沿用项目设计，实际集成时要统一时钟。

依据 [Web Speech 累积结果列表](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionEvent/results)和 [resultIndex 语义](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionEvent/resultIndex)，[适配器](../packages/react/src/voice-web.ts)按结果位置去重，允许中间稿改写和下一句重复同样的话。正常 [stop](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/stop) 可以接收最后一段，取消则按 [abort](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/abort) 语义丢弃残留结果。聊天关闭、组件卸载、识别器替换或请求被新一轮取代后，旧回调不能继续提交。见[语音适配器测试](../packages/react/test/voice-web.test.tsx)和[待办集成测试](../apps/demo-todo/src/App.test.tsx)。

### 3. 指令里的否定、序号和歧义会被忽略

[指代解析](../packages/core/src/references.ts)和[规则解析器](../packages/core/src/resolver.ts)区分询问、否定、撤销与恢复未完成。中文序号按整个数词解析，支持一到九十九以及安全范围内的正整数数字。无法支持的多目标、分数或越界位置不再截取其中一部分执行。“打开第一个未完成的任务”里的序号只适用于未完成子集。通用规则无法确认子集时会停止匹配，避免把第一项标记为完成。存在业务序号时尊重业务序号，按界面顺序编号的列表只计算可见项。相同业务类型和实体 ID 的虚拟对象与界面行可合并，同名的不同实体仍需消歧。

依据 [WAI-ARIA 键盘交互指南](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/)，区分输入焦点和实际选择。冲突的选择与指向、缺失参数、多个同名动作、明确请求澄清或分差过小都不能靠注册顺序决定胜者。语音备选使用各自的识别质量，不能用肯定备选推翻首选中的否定。反过来，若首选“删除第一项”得分 0.93，备选“不要删除第一项”得分 0.91，两者分差小于 0.12，系统也会要求重述，不提供可以直接选定的动作。见[意图边界测试](../packages/core/test/intent-boundaries.test.ts)和[React 交互测试](../packages/react/test/interaction-safety.test.tsx)。

### 4. 模型提出的动作和用户批准的动作可能不一致

参照 [OWASP 对过度代理权限的建议](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)，模型生成的业务动作必须显式声明 `modelCallable: true`。空白名单允许零项。语音禁用标记在澄清续答时仍生效。模型改写的原话、示例文字里夹带的 JSON、矛盾动作及残缺批次不能直接成为执行依据。

[确认](concepts/confirmation-flow.md)绑定具体命令、参数、来源、目标身份和页面上下文。确认默认从命令创建起有效 30 秒，仅传动作 ID 无法授权。异步授权或策略返回后复核当前状态，防止列表行复用、切页或禁用后继续执行。批处理先检查整批资格，原子提交仍要求业务事务适配器。见[调度回归测试](../packages/core/test/dispatch-boundaries.test.ts)。

### 5. 发给模型的上下文有多条数据路径

根据 [OWASP 提示注入防护建议](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)，将界面数据与指令分隔，按允许范围投影快照，过滤常见密钥和输入框原值，覆盖页面备用信息、路由、选项、可选事件和对话消息。内置模型解析器交给外部补全回调的快照中不再包含执行器、授权函数或参数映射函数。详见[隐私规则](guides/privacy.md)和[出站数据测试](../packages/core/test/privacy-boundaries.test.ts)。

### 6. 调试面板和命令输入框会干扰正在处理的操作

在本轮浏览器复验中，模拟归档请求一发出，调试面板就显示新的诊断内容。运行时把这次刷新当成业务状态改变，导致严格校验拒绝了正常操作。现在 [OmniDevTools](../packages/react/src/devtools.tsx)、内置命令框和示例的确认面板默认从业务快照排除。真实业务行或权限变化仍会触发校验。用户发出另一条文本指令或语音终稿后，上一条待确认命令被标记为已取代，保留旧编号也不能继续确认。语音中间稿不提前撤销已有提示。

命令框按 [MDN 对输入法组合键的说明](https://developer.mozilla.org/en-US/docs/Web/API/Element/keydown_event)跳过选词用的回车。还修复了同步自定义提交后又调用默认解析、等待期间重复提交和旧响应清空新草稿。见[命令框与确认测试](../packages/react/test/command-surface.test.tsx)。

## 复验方法

在已安装依赖的仓库根目录依次运行。回放以 JSON 输出输入条件、实际决策和是否符合预期。指定目标时必须同时匹配动作和对象，明确要求澄清时必须返回 `needs_clarification`，其余应拦截的样本允许 `not_found` 或 `needs_clarification`。当前版本任一项不符合预期时退出码非零。

```sh
npm run build:runtime
node scripts/replay-fusion-scenarios.mjs
npm run verify:release
npm run benchmark:big-dom
```

有本次基线提交时，可将原版源码单独提取到临时目录，进行相同输入的双版本比较。

```sh
base=$(mktemp -d)
git archive ee76e9331c packages/core/src | tar -x -C "$base"
node_modules/.bin/esbuild "$base/packages/core/src/advanced.ts" --bundle --format=esm --platform=node --outfile="$base/before.mjs"
node scripts/replay-fusion-scenarios.mjs packages/core/dist/advanced.js "$base/before.mjs"
```

## 实际验证

| 工作区 | 基线用例 | 本次通过 | 新增 |
| --- | ---: | ---: | ---: |
| Core | 108 | 193 | 85 |
| React | 63 | 111 | 48 |
| shadcn | 1 | 1 | 0 |
| 待办示例 | 29 | 32 | 3 |
| 合计 | 201 | 337 | 136 |

基线用例数按工作区统计。原有待办测试在本机 Node 26 下遇到内置存储对象覆盖 jsdom 的问题，已用 Node 22 复核基线。调整仅作用于支持对应开关的测试进程。表中不重复计算打包后再次运行的同一组测试。

本地 Node 22.22.2 的 `npm run verify:release` 已通过，覆盖类型检查、工作区测试、构建、原生 ESM 导入、组件注册表、两个示例和本地打包文件的消费验证。待办示例在打包模式下再次通过全部 32 项。Node 26.8.1 的 `npm test` 也通过全部 337 项，另以严格 TypeScript 设置检查本次新增的 Core 和 React 测试。

[大页面基准](../scripts/benchmark-big-dom-snapshot.mjs)在 jsdom 中识别出 501 个交互对象。连续输入 20 次，期间读取计算样式 0 次、快照订阅组件重渲染 0 次，读取最新状态时按需重建 1 次。40 帧样式动画触发 1 次重渲染。首次扫描仅在本次同步遍历中复用父元素的计算样式，下一次扫描重新读取。另修复了带引号的控件 ID 破坏标签查询的问题，见 [DOM 测试](../packages/react/test/dom.test.tsx)。这些计数用于检查重复工作，真实设备的响应速度仍需单独测量。

### 组合测试

两项自动化测试在用例内部遍历多种输入，以下组合已计入上表相应的测试用例，不额外累加到测试总数。

- [序号与否定](../packages/core/test/intent-boundaries.test.ts)覆盖 1 至 99，每个位置分别使用中文数词和阿拉伯数字，并配对肯定与否定句。396 种组合均符合预期。
- [延迟识别](../packages/core/test/fusion-boundaries.test.ts)覆盖两个事件到达顺序、四个首次点击时间、四个延后点击时间以及两种指代说法。此前事件倒序时 32 种组合都找不到目标。修复后 64 种组合均选择说话时指向的第一行，实时焦点仍是第二行。另以 React 测试复核了原有选择在语音结果延迟 3 秒返回时仍然有效。

### 浏览器走查

开发环境和最终构建的两个示例均在本机浏览器走查。最终构建还验证了“我不想把第一个任务标记为完成”和“打开第一个未完成的任务”，两者均未改变勾选状态。

- [待办示例](../examples/react-vite-minimal/src/App.tsx)初始两项都没有勾选。输入“不要完成第一个任务”后保持不变。“完成第二个任务”只勾选第二项。把第一项点选后再取消勾选，输入“完成这个任务”，第一项被正确勾选，第二项保持完成。
- [模拟账户示例](../examples/react-llm-confirmation/src/App.tsx)先请求归档 Acme Corp 并取消，再次请求后改口“Do not archive Acme Corp”。两次都保持三条记录处于活动状态，确认按钮恢复禁用。输入“Archive Nova Labs”，页面展示指定目标，显式确认后只有 Nova Labs 变为归档。最终构建的两页在上述操作期间均未出现控制台警告或错误。所有账户均为示例内存数据。

## 适用边界

- 打分只用于排序。默认分差 0.12、模型置信度下限 0.70 和有分值时的语音识别下限 0.60 都是工程选择。浏览器提供的[识别置信度](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionAlternative/confidence)只是估计，缺失分值保留兼容行为。提高拦截强度可能增加追问，含“如何”等字样的真实任务名也可能被保守拦截。
- 这次没有采集用户音频、使用真实眼动设备或调用远端大模型。要评估真实误执行率和漏识别率，需在目标设备上用独立样本覆盖噪声、口音、识别延时、同名行和交互冲突，并按动作风险分别统计。
- 本地命令指纹只能检查一致性。服务端仍需独立授权、防重放并保证业务写入幂等。模式脱敏可能漏掉自由文本或自定义 ID 内的隐私信息。高级接口兼容未标记动作的旧元数据，外发前建议显式启用 `enforceModelCallable: true`。
- 待办示例保留了在本地存储用户自填密钥和显式开启模型调试日志的演示选项。生产系统应把密钥留在服务端，避免在日志记录私密输入。见[密钥与执行权限说明](architecture/security.md)。
