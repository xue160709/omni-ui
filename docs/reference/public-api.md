# Public API

OmniUI keeps the Day-1 integration surface on package root entries. Symbols listed here are the semver-supported public interface for application code.

Low-level runtime modules remain available from `./advanced` for framework adapters, experiments, and migration work. Advanced exports can change during the alpha series when the root interface stays compatible.

## `@xue160709/omni-ui-react`

Core React integration:

- `MultimodalProvider`
- `MultimodalPage`
- `MultimodalGroup`
- `CommandInput`
- `useInteractionNode`
- `useInteractionObject`
- `useInteractionObjects`
- `useInteractionManifest`
- `useInteractionActions`
- `useActionExecutor`
- `useInteractionRoutes`
- `useInteractionNavigationHistory`
- `useInteractionAssistant`
- `useAssistantConversation`
- `useContinuousInteraction` for opt-in task continuity, interruption and reversible field changes
- `OperationLedger`, `TaskSession`, `taskControl`
- `useVoiceAdapter`
- `useSubmitUtterance`
- `useInteractionApi`
- `useInteractionHint`
- `useInteractionSnapshot`
- `useLastResolution`

The built-in `CommandInput` skips IME composition and repeat keys. A custom `onSubmit` takes full responsibility for submission, including when the handler returns synchronously. Completing a previous request leaves a newer draft intact. The input is excluded from the application's interaction snapshot by default. Set `data-mm-ignore="false"` if the input itself needs to be a command target.

Configuration and action helpers re-exported from core:

- `defineAction`
- `defineMultimodalConfig`
- `defineInteractionManifest`
- `createLlmResolver`
- `createOpenAIResolver`
- `createAnthropicResolver`
- `createLocalInteractionReply`
- `createOmniError`
- `omniErrorCodes`
- `NAVIGATION_GOTO_ACTION_ID`
- `NAVIGATION_BACK_ACTION_ID`
- `NAVIGATION_FORWARD_ACTION_ID`

Common public types include action, resolver, assistant policy, manifest, object, route, voice, validation, and submit-result types used by the functions above.

## `@xue160709/omni-ui-react/ai-bridge`

Use `useAiBridge(options?)` inside `MultimodalProvider` to connect an assistant your application already runs. This optional entry has no model client, transport or conversation store. It accepts a single domain action per turn.

```ts
const bridge = useAiBridge({ allowedActionIds: ["todo.move", "todo.archive"] })

async function submit(text: string) {
  const turn = bridge.begin({ text })
  const candidate: unknown = await myAgent.resolve(turn.context)
  return turn.propose(candidate)
}
```

- Share only the serialized `AiBridgeContext`. It includes the utterance, eligible targets, relevant focus and available actions. Treat labels, identifiers and application-supplied hints as data you are explicitly sharing.
- An `AiBridgeProposal` contains `action`, `target` and optional JSON object `params`. The target is a UI object ID. Use local `paramsFrom` or the executor's target to identify the business record. Only explicitly `modelCallable` actions are eligible. Register a local `paramsSchema` to accept model parameters.
- Render `bridge.pendingConfirmation` in trusted UI excluded from the snapshot with `data-mm-ignore="true"`. Only that UI should call `bridge.confirm(turnId)` or `bridge.cancel(turnId)`. Medium, high and unclassified risk actions require approval. An explicit `allowedRiskLevels` filter excludes unclassified actions. A new turn retires the previous proposal. Cancellation cannot undo a write that already happened.
- Use `AiBridgeReceipt.status` for feedback. Only `committed` indicates a confirmed change. For asynchronous operations supply an `OperationLedger` on the provider, observe `onOperationSettled` or call `bridge.getReceipt(requestId)`. Keep authorization and business validation on your own server.

See the [Todo example with local MLX and offline modes](../../examples/react-ai-bridge/) and [integration guide in Chinese](../guides/ai-bridge.zh-CN.md).

## `@xue160709/omni-ui-react/voice-web`

- `createWebSpeechAdapter`
- `WebSpeechAdapter`
- `WebSpeechAdapterOptions`

## `@xue160709/omni-ui-react/devtools`

- `OmniDevTools`
- `exportSanitizedInteractionTrace`
- `diagnoseInteractionTurn`
- `countIllegalTurnTransitions`

## `@xue160709/omni-ui-core`

Core is public for non-React adapters, server resolvers, and policy tooling. The root entry exports:

- Continuous interaction uses `OperationLedger`, `TaskSession` and `taskControl`. See the [integration guide](../guides/continuous-interaction.zh-CN.md).
- Action helpers: `defineAction`, `actionMatchesObject`
- Config helpers: `defineMultimodalConfig`, `createConfiguredRuleResolver`
- Assistant helpers: `createAssistantSnapshotContext`, `createInteractionAssistantSystemPrompt`, `parseInteractionAssistantModelReply`, `shouldSubmitResolvedInteraction`, `validateResolvedInteractionPolicy`, `createLocalInteractionReply`
- LLM resolver helpers: `createLlmResolver`, `createOpenAIResolver`, `createAnthropicResolver`
- Manifest helpers and navigation action ids
- Schema helpers: `isRuntimeSchema`, `safeParseRuntimeSchema`
- Primitive normalization helpers
- `createSnapshotAnchor`
- `omniErrorCodes`, `createOmniError`
- Public types for actions, objects, snapshots, resolvers, turns, commands, voice input, assistant policy, schema validation, and submit results

## Advanced Entries

Use these only when building an adapter or extending the runtime itself:

- `@xue160709/omni-ui-core/advanced`
- `@xue160709/omni-ui-react/advanced`

These entries expose implementation-level modules such as dispatcher, fusion, snapshots, turn store, traces, and low-level runtime hooks. They are intentionally a deeper seam with less semver stability during alpha releases.
