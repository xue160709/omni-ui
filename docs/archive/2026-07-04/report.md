# OmniUI（MultiModal Components）开源项目评估报告

> 评估日期：2026-07-04
> 评估范围：`packages/core`、`packages/react`、`packages/shadcn`、`apps/demo-todo`、`examples/react-vite-minimal`、`docs/`
> 评估方法：全量源码精读（core 约 7,800 行 / react 约 6,200 行）、全部测试套件实跑（170 个用例全部通过）、构建产物验证、文档与代码一致性核对。报告中所有问题均已在源码中逐条验证，未经证实的猜测不收录。

---

## 总评

OmniUI 的核心架构设计**明显高于同类开源项目的平均水准**。「Snapshot 作为唯一事实源 → Resolver 产出假设 → Fusion 证据评分 → Turn 状态机 → CommandEnvelope + Anchor 校验 → Dispatcher 五阶段流水线 → 应用持有 Executor」这条主链路完整、自洽，且安全模型（模型只能提议、不能执行）贯彻得很彻底。这部分不需要推翻重来，值得肯定。

主要短板不在架构，而在三处：

1. **工程化断层**：构建产物在原生 Node ESM 下不可用（P0），npm 未发布导致 Quick Start 第一步就可能失败；
2. **双层解析路径并存**：core 已经有 V2 的多假设融合体系，但 React 运行时实际把所有 resolver 包成单个 legacy resolver 走旧路径，V2 的融合能力大部分时间是空转的；
3. **React 层的性能与订阅模型**：快照全量重建 + 单一巨型 Context，在大页面下会成为真实瓶颈。

综合评级：**架构设计 A-，实现鲁棒性 B，工程化/接入体验 B-（主要被未发布状态拖累）**。

---

## 一、多模态融合 Runtime 设计评估

### 1.1 设计合理的部分（无需改动）

| 设计点 | 位置 | 评价 |
|--------|------|------|
| Snapshot 快照锚定 | `packages/core/src/command.ts`、`dispatcher.ts:430-510` | `contextHash / contextEpoch / stateVersion / focusRevision` 四重锚 + `stalePolicy` 三档（strict / revalidate / 默认），对「命令解析时的界面 ≠ 执行时的界面」这一多模态核心难题给出了分层答案，是全项目最亮眼的设计 |
| 安全边界 | `dispatcher.ts:273-321`、`assistant.ts:109-200` | 模型生成的命令默认禁止 primitive、`modelCallable`/`voiceCallable` 显式 opt-in、policy 二道门、确认 grant 需匹配命令且有过期时间——「模型只能提议」的承诺在代码里真实成立 |
| Turn 状态机 | `turn.ts:252-313` | 显式转换表 + revision 乐观并发（`turn-store.ts:74-90`），非法转换会被拒绝，phaseHistory 留痕完整 |
| Fusion 证据模型 | `fusion.ts:243-294` | 语音/文本假设与 GUI 证据（selection、semanticFocus、pointer 事件时间衰减、label 匹配）融合评分，`needs_clarification` 的双阈值 + margin 判定思路正确 |
| LLM 输出防御 | `llm-resolver.ts:245-404` | 对模型输出做了完整的归一化、置信度裁剪、targetId/actionId/primitiveAction 逐项对照 snapshot 校验，容忍模型输出多余文本（JSON 片段提取兜底） |
| 隐私投影 | `snapshot.ts:200-241`、`privacy.ts` | 发给模型的 snapshot 限制对象数量、脱敏 state、隐藏被 domain action 覆盖的 primitiveActions，`sanitizeEventValue` 只上报输入长度不上报内容 |

### 1.2 设计漏洞与错误

#### R1【P1】resolver 身份靠 id 正则猜测，误判会改变执行语义

`packages/core/src/resolution.ts:416-418`：

```ts
function isModelResolverId(id: string): boolean {
  return /llm|model|openai|anthropic|assistant/i.test(id)
}
```

这个正则决定了：resolver 排序（rule-first/llm-first）、短路条件、`rule-only` 模式下是否跳过、以及 hypothesis 的 `source` 字段（进而影响 `implicitSelection.modalities` 匹配，`fusion.ts:173-176`）。开发者自定义一个 id 为 `form-model-rules` 的纯规则 resolver 会被当成 LLM resolver 处理：在 `rule-only` 模式下被静默跳过，在 rule-first 下排序错误。

**方案**：给 `IntentResolver` / `IntentResolverV2` 增加显式 `kind: "rule" | "model"` 字段，正则仅作为向后兼容的 fallback 并打警告。

#### R2【P1】V2 融合体系与 legacy 路径双轨并存，V2 大部分时间空转

`packages/react/src/runtime.tsx:724-767`：React 运行时把 `localResolvers` + 用户 `resolvers` 全部包进**单个** id 为 `react-runtime-legacy` 的 resolver，再交给 `resolveInteractionTurn`。后果：

- core 中 `orderResolvers` / `shouldShortCircuitResolverGroup` / `shouldSkipResolver`（`resolution.ts:365-400`）收到的永远是单个 resolver，排序与短路逻辑形同虚设，实际的 mode 处理逻辑在 `runtime-resolution.ts` 的 `resolveCandidate` 里又实现了一遍；
- fusion 的多假设融合大部分时间只收到一条 legacy resolution 转换来的 `explicit_id` 假设（`resolution.ts:258-303`），证据评分退化为单候选打分；
- 同一件事存在两套代码路径（`ResolvedInteraction` legacy vs `SemanticIntentHypothesis` V2），维护成本翻倍，`legacyResolution` / `adaptLegacyIntentResolver` / `resolvedInteractionToHypotheses` 等适配层持续膨胀。

**方案**：让 React 运行时直接把每个 resolver 独立注册为 `IntentResolverV2`，删除 runtime 内的第二套 mode 处理；legacy `IntentResolver` 仅通过 `adaptLegacyIntentResolver` 进入。这是中期最值得做的一次架构收敛。

#### R3【P1】融合评分的证据权重全部硬编码

`fusion.ts:133` 的 `hypothesis.confidence * 0.55` 以及 `scoreEvidence` 中的 0.35 / 0.25 / 0.24 / 0.2 / 0.18 / 0.15 / 0.08 等十余个权重、`fusion-context.ts:86-88` 的语音-GUI 时间窗（前 1500ms / 后 300ms）、pointer 衰减半衰期 2500ms（`fusion.ts:278`）全部写死。阈值（`minAutoExecuteScore` 等）可配但权重不可配，意味着接入方无法针对自己的 UI 密度和语音识别质量调优融合行为，也无法做 A/B。

**方案**：把权重表提取为 `FusionWeights` 配置对象，随 `FusionRankerOptions` 传入，默认值保持现状；文档给出调参指引。

#### R4【P1】非法 Turn 转换被静默吞掉，且部分合法路径缺失

- `turn.ts:252-263`：`created` 状态不能直接转到 `expired` / `superseded`（转换表缺失），而语音场景下一个刚创建的 turn 完全可能立即被新输入取代；
- `runtime.tsx:1185-1187`、`1269-1271`：`publishDispatchResultTurn` / `publishDispatchPhaseTurn` 用空 `catch {}` 吞掉 `transitionTurn` 抛出的非法转换异常。状态机被破坏时开发者毫无感知，只会看到 turn「卡住」。

**方案**：补全转换表；catch 中至少通过 `onRegistryError` 或 observability 通道上报，DevTools 显示非法转换计数。

#### R5【P2】指代消解（deictic / ordinal / recent）实现较薄

- `ordinal` 依赖对象 `state.index` 约定（`fusion.ts:215-217`、`rule-resolver.ts:248-263`），未标 index 的列表「第 N 个」永远解析失败，且文档未强调此约定；
- `deictic`（"这个"）只回落到 `semanticFocus ?? recentTargets[0]`（`fusion.ts:219-222`），没有结合指代表达内容（"这个按钮" vs "这一行"）过滤 role；
- `recent` 的 offset 没有时间上限，10 分钟前点过的对象仍可能被「刚才那个」命中。

**方案**：`MultimodalGroup` 支持 `indexBy="visible_order"` 时自动注入 `state.index`（目前已有 prop 但依赖 group 路径）；deictic 增加 role/entityType 过滤；`recentTargets` 匹配时叠加时间衰减。

#### R6【P2】fusion.ts 存在死代码与未用变量

`fusion.ts:156-164`：`resolveCandidateAction` 中第三个 `return snapshot.actionSpecs[actionHint] ? ... : ...` 的真分支不可达（上方已 return）；`fusion.ts:125` 的 `actionHint` 声明未使用。无行为影响，但暗示这段核心逻辑缺少 lint 严格度和 review 密度。

#### R7【P2】`CommandConflictLock` 仅进程内存有效

`dispatcher.ts:528-548`：冲突锁是单 Provider 实例内的 `Set<string>`，多 Provider、多标签页、或「本地执行 + 服务端 resolver」并存时不构成互斥。当前定位（客户端运行时）下可接受，但文档没有声明这个边界。

### 1.3 Runtime 优化空间小结

设计骨架不需要动。优先级最高的三件事：**R2 双轨收敛 > R1 resolver 身份显式化 > R3 权重可配**。做完这三件，V2 融合体系才算真正上线。

---

## 二、鲁棒性评估

### 2.1 现状（实测）

- **测试全绿**：core 96 用例 / react 44 用例 / shadcn 1 用例 / demo-todo 29 用例，共 170 个，本次评估实跑通过；
- **异步防污染设计完善**：`turnHandlesRef` 的 generation 计数 + AbortController + turn revision 三重校验（`runtime.tsx:619-715`），resolver / preview / dispatch 三条链路统一走 `canApplyTurnAsyncResult`，late resolver 不会复活已取消的 turn（有专门测试）；
- **注册表 owner 机制**：`ownerId` + `canAcceptRegistration` 正确处理 StrictMode 双挂载与重复注册；`MultimodalPage` / `useInteractionObject` / `useInteractionManifest` 等注册 hook 的 effect 均正确返回 disposer（本次评估逐一验证过，卸载清理无泄漏）；
- **MutationObserver 用 microtask 合并 bump**，避免 mutation 风暴；
- **语音 session 连续性**：partial/final 通过 sessionId 共享 turn，revision 递增有测试覆盖。

### 2.2 问题清单

#### B1【P0】构建产物在原生 Node ESM 下不可用

`packages/core/dist/index.js` 第一行是 `export * from "./assistant"`——无 `.js` 扩展名。根源：`tsconfig.base.json` 使用 `moduleResolution: "Bundler"`，tsc 不改写相对导入。实测 `node --input-type=module -e "import('...dist/index.js')"` 直接 `ERR_MODULE_NOT_FOUND`。

影响：所有产物只能被打包器（Vite/webpack）消费。但 `@xue160709/omni-ui-core/server`（server resolver 场景）的目标环境恰恰是纯 Node 服务端——这条官方宣传的路径当前是坏的。`scripts/verify-package-consumer.mjs` 只验证了打包器消费，没发现这个问题。

**方案**：源代码相对导入统一带 `.js` 扩展名（`moduleResolution: "NodeNext"` 可强制检查），或构建改用 tsup/rollup 输出。verify 流水线加一条「纯 Node import 冒烟测试」。

#### B2【P1】Turn 状态变更不驱动 Context 订阅者重渲染

`runtime.tsx:197` 声明 `const [, setTurnVersion] = React.useState(0)`——**值被丢弃**；`publishTurn`（`runtime.tsx:224-234`）只调用 `setTurnVersion`，而 Context value 的 useMemo deps（`runtime.tsx:2292-2317`）不含任何 turn 状态。`useActiveInteractionTurn` / `useInteractionTurn`（`runtime.tsx:2726-2736`）以 `snapshot` 引用变化作为重算依据。

后果：turn 的纯状态转换（如 dispatch phase：validating → executing → verifying）若不伴随 `recordEvent`/`bumpVersion`，UI 不会更新。目前多数路径「恰好」伴随事件记录而被掩盖，属于靠巧合工作的订阅模型，重构时极易踩塌。

**方案**：把 `turnVersion` 纳入独立的 TurnContext（顺带解决 B3），或让 turn hooks 用 `useSyncExternalStore` 直接订阅 turnStore。

#### B3【P1】单一巨型 Context + 快照高频重建 = 全树重渲染

`snapshot` useMemo（`runtime.tsx:476-598`）依赖 `version / eventSequence / unifiedFocus`，其中任何一个变化（每次点击、聚焦、输入、DOM mutation）都会重建 snapshot → 重建 Context value → 所有 `useMultimodalRuntime` / `useInteractionApi` 消费者重渲染。`useVoiceAdapter` 依赖 `useInteractionApi` 返回值，snapshot 每变一次就重跑订阅 effect。

**方案**：拆分为 SnapshotContext / TurnContext / ApiContext（Api 部分全是稳定的 useCallback，可以做到引用永久稳定）；voice adapter 改用 ref 化的 api。

#### B4【P1】每次输入/变更全量遍历 DOM 构建快照

`runtime.tsx:503-510` + `dom.ts:30-34`：每次 version bump 都执行 `root.querySelectorAll(interactiveSelector)` 全量扫描 + 每元素 `isElementVisible`（内部 `getComputedStyle`）。输入框每个 keystroke 都触发（input 事件 → `scheduleRuntimeBump`）。大页面（数百个可交互元素）下每次按键都是一次 O(DOM) 的强制样式计算。

**方案**：三选一或组合——(a) 对 `extractDomNodes` 结果做 keyed 缓存，仅对 mutation 记录涉及的子树重扫；(b) 输入期间 debounce（快照只需在 resolve/dispatch 前最新即可，`snapshotRef` 的 pull 模型天然支持惰性重建）；(c) 把「重建快照」从 useMemo（渲染期）移到惰性 getter，`getSnapshot()` 时按 dirty 标记重建。

#### B5【P1】`dispatchBatchResolutions` 缺少并发防护

`runtime.tsx:1740-1759`：批量派发未使用 `startTurnDispatch` / `canApplyTurnAsyncResult`，与单条 `dispatchResolution` 的防护不一致。批量执行期间 turn 被取消/取代时，结果仍会无条件 `publishDispatchResultTurn` 并触发 feedback。

#### B6【P1】Provider 卸载后 async setState 无守卫

`resolveText` / `resolveVoice` 在 `await` 之后无条件调用 `setLastResolution` / `setUnifiedFocus`（如 `runtime.tsx:854-864`）；`useVoiceAdapter`（`voice.ts:34-45`）的 `.then(onTurn)` 同样无卸载保护。慢速 LLM resolver 返回时若 Provider 已卸载，产生 React 警告和多余回调。

**方案**：Provider 挂一个 `mountedRef`（或复用 AbortController），async 尾部统一守卫。

#### B7【P1】语音能力只有接缝，没有实现

全库无任何 `SpeechRecognition` 适配器（仅 demo-todo 应用层写了一份）。`VoiceAdapter`（`voice.ts:5-9`）作为 seam 设计是对的，但作为「多模态控件库」，浏览器语音是核心卖点，让每个接入方自己处理 Web Speech 的浏览器兼容、权限拒绝、错误恢复、Safari 前缀，是把最难的部分留给了用户。

**方案**：提供官方 `createWebSpeechAdapter()`（可放独立入口 `@xue160709/omni-ui-react/voice-web`），内置兼容检测、权限错误分类（对齐 `OMNI_VOICE_*` 错误码）、自动重启策略；demo 的实现直接下沉即可。

#### B8【P2】若干资源泄漏与生命周期弱点

- `turnHandlesRef` 从不删除条目（已 grep 验证无 `delete`），长跑 SPA 中每个 turn 残留 3 个 AbortController；`maxRetainedTurns=50` 只约束 turnStore，不约束 handles；
- `applyFeedback`（`runtime.tsx:609-614`）的 setTimeout 不清理，高频 voice partial 下堆积 timer 并在卸载后写 DOM；
- `assistant-conversation.tsx:374-387`：pending 确认动作带 `expiresAt` 但从未检查，30 秒后仍可确认执行 stale command；
- `isElementVisible`（`dom.ts:363-377`）不检查 `opacity:0`、零尺寸、viewport 外，可能把视觉不可见目标暴露给 resolver。

#### B9【P2】测试缺口

现有 170 个用例覆盖面不错（竞态、n-best、clarification、policy、batch、confirmation 都有），但缺：Provider 卸载后的 async 安全、StrictMode 完整注册周期、SSR 无 DOM 环境、文本+语音并发交错、批量派发与取消的交互、大 DOM 快照性能基准、`dom.ts` primitive executor 单测。另外 B1 说明 verify 流水线缺纯 Node 消费冒烟。

### 2.3 鲁棒性小结

单机、单 Provider、打包器消费、中小页面的场景下，当前实现是可靠的（测试也证明了这一点）。真正的风险集中在：**发布链路（B1）、长跑应用（B2/B3/B8）、大页面（B4）、语音重度使用（B7）**。这些恰好都是 demo 测不出来、真实接入方第一周就会撞上的问题。

---

## 三、开发者接入难度评估

### 3.1 评级：中等

**最小接入路径本身设计得很好**——8 步、约 125 行、6 个概念（Action / Rule / Provider / Executor / Page+Group 标记 / CommandInput），无需 LLM key、麦克风和 shadcn 就能跑通第一条命令；中英双语 Quick Start 与 `examples/react-vite-minimal` 逐行对齐；`defineAction` 的安全默认值（`modelCallable: false`、`stalePolicy: strict`）减少了配置心智。这些都做对了。

拉高难度的因素：

| # | 问题 | 位置 | 影响 |
|---|------|------|------|
| D1 | **npm 未发布**，Quick Start 第一步 `npm install @xue160709/omni-ui-react` 即失败，tarball 流程藏在 README 一句话里 | README:25 | 第一印象直接劝退 |
| D2 | 最小示例不在 workspaces、无 `dev` 脚本，克隆后无法独立 `npm i && npm run dev` | 根 `package.json` / `examples/react-vite-minimal/package.json` | 「5 分钟上手」实际走不通 |
| D3 | 主入口 `export *` 暴露约 450+ 符号（core 源码约 317 处 export），无「公开 API vs 内部 API」边界 | `packages/react/src/index.ts:3`、`packages/core/src/index.ts` | IDE 补全噪音大，语义化版本承诺范围失控 |
| D4 | `paramsSchema` 需手写 `safeParse` + 显式泛型，无 Zod 等 Standard Schema 集成，且 schema 不能反推 `TParams` | `examples/.../App.tsx:28-35`、`core/src/schema.ts` | 每个 action 8 行样板代码 |
| D5 | 错误码文档缺 13/28（`OMNI_TURN_*`、`OMNI_FUSION_*` 等全部未写）；DevTools 诊断码与 `omniErrorCodes` 是两套体系 | `docs/troubleshooting/error-codes.md` vs `core/src/errors.ts:26-55` | 进阶排障要读源码 |
| D6 | demo-todo（2467 行）用 `useInteractionActions` 内联模式，与 Quick Start 的 `defineAction` 模式分叉，无中间难度示例 | `apps/demo-todo/src/App.tsx` | 从教程到 demo 的学习曲线断崖 |
| D7 | Concepts 文档只覆盖 6 个概念，Turn / Fusion / Confirmation / Focus / Scope / Privacy 无文档锚点，但 server-resolver、security 文档会提前引用它们 | `docs/concepts/index.md` | 进阶概念只能读源码注释 |
| D8 | 仅 ESM 无 CJS，且叠加 B1 的扩展名问题；文档未说明工具链要求 | `packages/*/package.json` | 旧工具链/纯 Node 接入方踩坑 |
| D9 | shadcn registry 只能从本地 dev server 安装，无公开 registry URL | `docs/guides/shadcn.md` | shadcn 路径实际不可远程使用 |

### 3.2 值得保留的亮点

- `verify:release` 流水线（typecheck + test + build + registry 校验 + 示例构建 + tarball 消费检查）在同规模开源项目中少见；
- 错误码已文档化的 15 个条目质量高（含义 → 原因 → 修复三段式）；
- 安全文档（model key 不进浏览器、snapshot 隐私边界、server resolver 职责划分）写得清楚；
- `defineMultimodalConfig` / `LocalRuleTarget` 的模板字面量类型（`` `entity.${string}.byLabelOrIndex` ``）提供了不错的补全体验。

---

## 四、优化建议与方案

> 按「投入产出比 × 紧迫度」排序。已很好的部分（核心链路架构、安全模型、anchor 体系、测试习惯）**不建议动**。

### 第一优先级：让项目「能被用起来」（预计 1–2 周）

1. **修复 ESM 产物**（B1）：相对导入补 `.js` 扩展名或改用 bundler 构建；verify 流水线加纯 Node import 冒烟。这是发布前的硬门槛。
2. **发布 alpha 到 npm**（D1），并把 `examples/react-vite-minimal` 纳入 workspaces、补 `dev` 脚本（D2）。
3. **内置 Web Speech 适配器**（B7）：demo 里的实现下沉为 `createWebSpeechAdapter()`，补权限/兼容错误处理。

### 第二优先级：修正运行时的结构性弱点（预计 2–4 周）

4. **拆分 Context 并修复 turn 订阅**（B2+B3）：SnapshotContext / TurnContext / ApiContext 三分，turn hooks 改 `useSyncExternalStore` 订阅 turnStore。一次重构同时解决正确性和性能。
5. **快照惰性重建 + 增量扫描**（B4）：dirty 标记 + `getSnapshot()` 时重建；mutation 记录驱动子树级重扫。
6. **补齐并发防护缺口**（B5+B6+B8）：批量派发接入 generation 防护；async 尾部加卸载守卫；turnHandles 随 turnStore prune 一起清理；pending 确认检查 `expiresAt`。
7. **resolver 身份显式化**（R1）：加 `kind` 字段，正则降级为兼容 fallback。

### 第三优先级：架构收敛与调优能力（预计 1–2 月，可渐进）

8. **双轨解析收敛到 V2**（R2）：React 运行时逐 resolver 注册 `IntentResolverV2`，删除 runtime 内重复的 mode 逻辑，让 fusion 真正收到多假设。
9. **融合权重可配**（R3）：`FusionWeights` 配置对象 + 调参文档。
10. **补全 turn 转换表并上报非法转换**（R4）。
11. **指代消解增强**（R5）：自动 `state.index` 注入、deictic role 过滤、recent 时间衰减。

### 第四优先级：DX 打磨（可与上面并行）

12. **收窄公开 API**（D3）：index 改为显式命名导出（Day-1 API ≤ 40 个符号），其余移入 `advanced`。
13. **Standard Schema 集成**（D4）：`paramsSchema` 直接接受 Zod/Valibot schema 并反推 `TParams`。
14. **补全错误码文档、统一 DevTools 诊断码**（D5）。
15. **补 Concepts 文档**（D7）：Turn 生命周期、Fusion 评分、Confirmation 流程三篇最优先。
16. **增加中间难度示例**（D6）：在 minimal 与 demo-todo 之间加一个「LLM resolver + 确认流」的 300 行级示例。

具体任务拆解见 [TODO.md](./TODO.md)。

---

## 附：本次评估的验证说明

- 全部 170 个测试用例实跑通过（`npm test`，2026-07-04）；
- B1 通过 `node --input-type=module` 实际 import 产物复现；
- 曾怀疑注册类 hook（`MultimodalPage` / `useInteractionObject` / `useInteractionManifest`）缺卸载清理，逐一核对后确认其 effect 均正确返回 disposer，**不构成问题**，特此说明以免误改；
- B2（turn 不驱动重渲染）、B8（turnHandles 无清理）均经源码逐行核实。
