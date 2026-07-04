# OmniUI 优化 TODO

> 来源：[report.md](./report.md)（2026-07-04 评估）。编号与报告中的问题编号对应（R=Runtime 设计，B=鲁棒性，D=开发者体验）。
> 标注 ✅ 验收标准，便于逐项关闭。
> 2026-07-04 修复复查新增 M0 段（N=复查新发现，详见 [建议.md](./建议.md)）。

## M0 — 修复复查新发现（2026-07-04，须在 alpha 发布前处理）

- [x] **[P0][N1] StrictMode 下 `mountedRef` 永久 false，所有命令失效**
  - `runtime.tsx` 卸载 effect 的 setup 阶段补 `mountedRef.current = true`；`voice.ts` 的 `useVoiceAdapter` 同样修复
  - 新增回归测试 `runtime.test.tsx`：「still resolves and executes commands after the StrictMode double-invoke mount cycle」，修复前用临时禁用验证确认会失败
  - ✅ StrictMode 下提交文本/语音命令可正常解析执行；`useVoiceAdapter` 的 `onTurn`/`onError` 回调正常触发
- [x] **[P1][N2] `rule-first` 高置信 LLM 假设整体丢弃规则假设的策略已改为降权**
  - `resolution.ts` 的 `applyResolverModeHypothesisPolicy` 改为按 `ruleFallbackDampingFactor`（默认 0.5）衰减规则假设置信度而非丢弃，裁决交给 fusion 评分
  - `modelFallbackMinConfidence`（0.7）、`ruleFirstShortCircuitMinConfidence`（0.8）、`llmFirstShortCircuitMinConfidence`（0.7）均已纳入 `FusionWeights` / `FusionRankerOptions.weights` 可配
  - ✅ 规则假设 + 强 GUI 证据仍可在 fusion 中胜过中等置信 LLM 假设；阈值已写入 [fusion-scoring.md](./docs/concepts/fusion-scoring.md#resolver-mode-policy-weights)
- [x] **[P1][N3] `class`/`style` 变更触发最高级 state bump 的性能回退风险已修复**
  - `class`/`style` 从 `stateVersionMutationAttributes` 移除（不再触发 `"state"` 级 bump / 不再使 pending 命令 anchor 失效），改走 `"refresh"` 通道
  - 新增 `REFRESH_BUMP_THROTTLE_MS`（120ms）节流：连续 style/class churn 期间只标记 dirty，由尾随定时器合并成一次真正的 `refreshSnapshot()`
  - `benchmark:big-dom` 新增「40 帧 style/class 动画」场景并断言渲染次数上限；实测 40 帧、~387ms 动画只产生 1 次渲染（阈值 6）
  - ✅ 高频动画页面上 Provider 重渲染次数有基线约束（见 `scripts/benchmark-big-dom-snapshot.mjs`）
- [x] **[P2][N4] `isPerfectExplicitDomainWinner` 魔法数已泛化为可配置权重并写明动机**
  - 阈值提为 `FusionWeights.explicitDomainWinnerMinScore`（默认 0.999），函数增加中英文注释说明「manifest 声明的领域目标 vs 同名裸 DOM 回退按钮」场景
  - 复查时曾误判此特例为「非必要」，经临时禁用后跑全量测试证实它是 1 个 core 测试 + demo-todo 2 个聊天机器人导航测试的必要条件，因此选择泛化而非删除
- [x] **[P2][N5] 已删除死代码 `shouldRetryConfirmedCommandAfterIrrelevantStateDrift`**（`runtime-dispatch.ts`，确认无内部调用方且未出现在任何公开导出中）
- [x] **[P2][N6] 已在 [concepts/index.md](./docs/concepts/index.md#snapshot) 文档化 `useInteractionSnapshot()`（渲染一致视图）与 `getSnapshot()`（提交时最新视图）的双轨语义**

## M1 — 发布可用性（目标：alpha 可被真实项目安装使用）

- [x] **[P0][B1] 修复 ESM 构建产物扩展名**
  - 源码相对导入统一补 `.js` 后缀（建议 `moduleResolution: "NodeNext"` 强制约束），或将 `packages/core`、`packages/react` 构建切换到 tsup
  - `scripts/` 增加纯 Node 冒烟：`node --input-type=module -e "import('@xue160709/omni-ui-core/server')"` 纳入 `verify:release`
  - ✅ 纯 Node 22 环境可 import 全部子路径入口
- [ ] **[P0][D1] 发布 `@xue160709/omni-ui-core` / `@xue160709/omni-ui-react` alpha 版到 npm**
  - ✅ Quick Start 第一步 `npm install @xue160709/omni-ui-react` 可执行
- [x] **[P1][D2] 最小示例可独立运行**
  - `examples/react-vite-minimal` 纳入根 workspaces；补 `dev` 脚本（vite）
  - ✅ 克隆仓库后 `npm i && npm -w examples/react-vite-minimal run dev` 可预览
- [x] **[P1][B7] 提供官方 Web Speech 适配器**
  - 将 `apps/demo-todo` 中的 SpeechRecognition 实现下沉为 `createWebSpeechAdapter()`（建议入口 `@xue160709/omni-ui-react/voice-web`）
  - 包含：浏览器兼容检测（含 Safari 前缀）、麦克风权限拒绝分类（映射 `OMNI_VOICE_*` 错误码）、识别错误自动重启策略、continuous/interimResults 配置
  - ✅ demo-todo 改为消费官方适配器；voice 指南更新

## M2 — 运行时结构性修复

- [x] **[P1][B2+B3] 拆分 Context 并修复 turn 订阅模型**
  - 拆为 SnapshotContext / TurnContext / ApiContext；Api 部分保证引用稳定
  - `useActiveInteractionTurn` / `useInteractionTurn` 改用 `useSyncExternalStore` 订阅 turnStore（删除 `const [, setTurnVersion]` 的丢值写法，`runtime.tsx:197`）
  - ✅ 新增测试：dispatch phase（validating→executing→verifying）期间 hook 返回值逐步更新；snapshot 变化不触发纯 Api 消费者重渲染
- [x] **[P1][B4] 快照惰性重建与增量扫描**
  - 快照重建从渲染期 useMemo 移到 dirty 标记 + `getSnapshot()` 惰性重建
  - MutationObserver 记录受影响子树，`extractDomNodes` 支持子树级重扫与缓存
  - ✅ 基准：500 个可交互元素页面上连续输入 20 字符，快照重建次数 ≤ 2 且无逐键全量 `getComputedStyle`
- [x] **[P1][B5] `dispatchBatchResolutions` 接入并发防护**
  - 使用 `startTurnDispatch` + `canApplyTurnAsyncResult`，与单条派发一致（`runtime.tsx:1740-1804`）
  - ✅ 新增测试：批量执行中取消 turn，结果不发布、无 feedback
- [x] **[P1][B6] async 路径卸载守卫**
  - Provider 级 `mountedRef`；`resolveText` / `resolveVoice` / `useVoiceAdapter` 回调尾部统一检查
  - ✅ 新增测试：卸载后慢 resolver 返回不产生 setState 警告
- [x] **[P1][R1] resolver 身份显式化**
  - `IntentResolver` / `IntentResolverV2` 增加 `kind: "rule" | "model"`；`isModelResolverId` 正则降级为 fallback 并在命中时 console.warn（`resolution.ts:416-418`）
  - ✅ id 含 "model" 的规则 resolver 在 `rule-only` 模式下不再被跳过
- [x] **[P2][B8] 资源生命周期清理**
  - `turnHandlesRef` / `partialVoiceTurnIdsRef` 随 turnStore prune 同步清理
  - `applyFeedback` 的 timer 记录并在卸载时清除（`runtime.tsx:609-614`）
  - `assistant-conversation` 确认前检查 `expiresAt`，过期则拒绝并提示（`assistant-conversation.tsx:374-387`）
  - ✅ 长跑压测（1000 turns）后 handles Map 大小与 turnStore 一致

## M3 — 架构收敛与融合能力

- [x] **[P1][R2] 解析双轨收敛到 V2**
  - React 运行时将每个 resolver 独立注册为 `IntentResolverV2`，不再包成单个 `react-runtime-legacy`（`runtime.tsx:724-767`）
  - 删除 `runtime-resolution.ts` 中与 core `orderResolvers` / `shouldShortCircuitResolverGroup` 重复的 mode 逻辑
  - legacy `IntentResolver` 仅经 `adaptLegacyIntentResolver` 进入
  - ✅ fusion 在多 resolver 场景下收到多条独立假设；现有 170 测试保持绿
- [x] **[P2][R3] 融合权重可配**
  - 提取 `FusionWeights`（hypothesis 系数、各 evidence 权重、时间窗、衰减半衰期）进 `FusionRankerOptions`，默认值不变（`fusion.ts:133,257-291`；`fusion-context.ts:86-88`）
  - ✅ 文档新增调参指引章节
- [x] **[P2][R4] Turn 状态机补全与可观测**
  - 转换表补 `created → superseded/expired`（`turn.ts:252-263`）
  - `publishDispatchResultTurn` / `publishDispatchPhaseTurn` 的空 catch 改为经 observability 通道上报（`runtime.tsx:1185,1269`）
  - ✅ DevTools 显示非法转换计数
- [x] **[P2][R5] 指代消解增强**
  - ordinal：无 `state.index` 时按快照可见顺序回退；文档强调 index 约定
  - deictic：按表达内容过滤 role/entityType（`fusion.ts:219-222`）
  - recent：匹配叠加时间衰减，超时（如 60s）不命中
- [x] **[P2][R6] 清理 fusion.ts 死代码**（`fusion.ts:125,156-164`），并在 CI 启用 `noUnusedLocals` 级别 lint
- [x] **[P2][R7] 文档声明 `CommandConflictLock` 的单实例边界**（多标签页/多 Provider 不互斥）

## M4 — 开发者体验

- [x] **[P1][D3] 收窄公开 API 表面**
  - `packages/core/src/index.ts`、`packages/react/src/index.ts` 从 `export *` 改为显式命名导出；Day-1 API 控制在 ~40 符号，其余移 `./advanced`
  - ✅ 文档新增「公开 API 列表」，声明 semver 承诺范围
- [x] **[P1][D5] 错误码体系补全**
  - `docs/troubleshooting/error-codes.md` 补齐缺失的 13 个码（`OMNI_TURN_*`、`OMNI_FUSION_*`、`OMNI_COMMAND_CONFLICT_LOCKED` 等）
  - DevTools 诊断码（`OMNI_TURN_MISSING` 等）并入 `omniErrorCodes` 注册表
  - ✅ 加一条测试：`omniErrorCodes` 每个码在文档中有锚点
- [x] **[P2][D4] Standard Schema / Zod 集成**
  - `paramsSchema` 接受实现 Standard Schema 接口的对象；`defineAction` 从 schema 反推 `TParams`
  - ✅ Quick Start 的 8 行手写 `safeParse` 样板可替换为 1 行 zod schema
- [x] **[P2][D7] 补 Concepts 文档**
  - 优先三篇：Turn 生命周期（状态图）、Fusion 证据评分（评分示例）、Confirmation 流程（含 anchor 失效场景）
- [x] **[P2][D6] 增加中间难度示例**
  - 300 行级 `examples/react-llm-confirmation`：LLM resolver + 高风险 action 确认流 + DevTools
- [x] **[P2][D8] 文档说明模块格式要求**（纯 ESM、打包器/Node 版本矩阵），或评估补 CJS 产物
- [x] **[P2][D9] shadcn registry 公开托管**（GitHub Pages / Vercel 静态托管 `public/r`），文档替换 localhost URL

## M5 — 测试补强（伴随以上各项）

- [x] **[P1][B9] 关键缺口用例**
  - Provider 卸载后 async 安全（配合 B6）
  - 文本 + 语音并发交错时 `lastResolution` 顺序
  - 批量派发与取消交互（配合 B5）
  - StrictMode 完整注册/注销周期
  - SSR / 无 DOM 环境 graceful degrade（`typeof document` 守卫 + 测试）
- [x] **[P2] `dom.ts` primitive executor 单测**（press / setText / select 等）
- [x] **[P2] 大 DOM 快照性能基准脚本**（配合 B4 的验收）
- [x] **[P2] `isElementVisible` 增强**：`opacity:0`、零尺寸、viewport 外判定（`dom.ts:363-377`），并补对应用例
