# React Todo with a host-managed assistant

Run from the repository root after installing dependencies.

## Local model

On Apple Silicon, configure Python and an MLX model as described in the [local setup guide](../../docs/guides/continuous-interaction.zh-CN.md). This example requires no speech model.

```sh
npm run dev:bridge:local
```

Type a command such as “把写周报改到周五” or click a row and type “归档这项”. Both the input and the shortcuts call the local model. Expand the result to compare the model proposal, the SDK receipt and the submitted context. The timer measures the local inference request. The server only listens on loopback. Stop it with Ctrl+C.

The [development server](server/todo-model.ts) forwards the visible action targets, selection and current instruction to MLX. The [app](src/App.tsx) passes the returned proposal to the SDK without rewriting its target or date. There is no mock fallback on failure. In this example, a valid date proposal can still differ from the date a user intended.

## Offline demonstration

```sh
npm run build:runtime
npm --workspace examples/react-ai-bridge run dev
```

Select 写周报, then try 改到周五 to reschedule it. Choose 归档这项 to preview an archive action. Cancel with 取消 or approve with 确认归档. Switch rows while the assistant is thinking to see the stale proposal blocked. Expand the JSON view to inspect the shared context and execution receipt.

This mode uses a delayed local function and requires no API credentials. Both modes use the same action handlers, parameter validation and confirmation UI.

See the [public API](../../docs/reference/public-api.md#xue160709omni-ui-reactai-bridge) and [Chinese integration guide](../../docs/guides/ai-bridge.zh-CN.md).
