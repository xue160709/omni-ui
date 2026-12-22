# OmniUI

[English](README.md) | [中文](README_CN.md)

OmniUI lets existing React pages safely accept text, voice, and AI-assisted commands without replacing your UI kit or taking ownership of your business state.

OmniUI does not own your business state. Your app owns actions and executors. The model never calls business code directly; it can only propose commands that are validated locally.

## Choose a starting point

| Goal | Entry point | Example |
| --- | --- | --- |
| Add commands to an existing UI | **OmniUI SDK** · [React](packages/react/) and [Core](packages/core/) | [Local rules without a model](examples/react-vite-minimal/) |
| Connect an existing assistant | **OmniUI AI Bridge** · [Optional React subpath](packages/react/src/ai-bridge/) | [Proposals and confirmation](examples/react-ai-bridge/) |
| Have a coding agent integrate OmniUI | **[OmniUI Skill](skills/omniui/SKILL.md)** · Development only, outside the app bundle | [Use in another project](skills/README.md) |

Select “Write report” and say “Move this to Friday.” Your app declares stable IDs, writable fields, and its existing update function. The SDK tracks the selection and checks the command. With AI Bridge, your assistant gets the current targets and proposes a change. If the user selects a different row while waiting, the stale proposal is blocked.

Try `$omniui Add rescheduling to my existing todo list. Reuse the update function and test switching rows mid-request.`

## Bring your own assistant

Import `useAiBridge` from `@xue160709/omni-ui-react/ai-bridge` to connect an existing agent. Your app handles the conversation and model calls. OmniUI exposes a filtered view of the current targets and actions, checks proposals locally and returns execution receipts. See the [API reference](docs/reference/public-api.md#xue160709omni-ui-reactai-bridge) and [Todo example with local MLX and offline modes](examples/react-ai-bridge/).

## How a command runs

These are common paths through the [Turn state machine](docs/concepts/turn-lifecycle.md). A Turn handles one input. A task can span several Turns, and a remote write can finish after its Turn ends.

```mermaid
stateDiagram-v2
    [*] --> created
    created --> listening : voice
    listening --> resolving
    created --> resolving : text or assistant
    resolving --> needs_clarification : ambiguous
    needs_clarification --> resolving : clarified
    resolving --> ready
    ready --> validating
    validating --> awaiting_confirmation : approval required
    awaiting_confirmation --> ready : approved
    awaiting_confirmation --> cancelled : cancelled by user
    validating --> rejected : invalid
    validating --> executing : valid
    executing --> verifying : check result
    verifying --> committed
    executing --> committed
    executing --> pending : remote job
```

`ready` means a candidate is available. Only `committed` reports a committed change. A `pending` receipt ends the Turn. Follow the operation by `requestId`. Cancelling the conversation cannot undo a submitted write.

Explore [all 18 states and transitions](docs/concepts/turn-lifecycle.md), [AI Bridge proposals](docs/guides/ai-bridge.zh-CN.md#提议状态机), and [tasks and operations](docs/architecture/continuous-interaction.zh-CN.md).

## Status

Current status: alpha.
Package version: `0.3.0`.
Protocol version: `1.0`.

[Changelog](CHANGELOG.md) · [Upgrading from 0.1.0](docs/release.md#upgrading-from-010)

## Installation

For most React apps:

```bash
npm install @xue160709/omni-ui-react@0.3.0
```

AI Bridge requires version `0.2.0` or later. Upgrade any direct Core, React, and shadcn dependencies together.

Default styles are explicit:

```ts
import "@xue160709/omni-ui-react/styles.css"
```

The root `@xue160709/omni-ui-react` entry does not import CSS for you.

## Which Package Should I Use?

- Most React apps: `@xue160709/omni-ui-react`
- Framework-agnostic protocols, validation, command envelopes, resolver adapters, or server integration: `@xue160709/omni-ui-core`
- Optional shadcn/ui source components and registry recipes: `@xue160709/omni-ui-shadcn`

You do not need shadcn to use the OmniUI runtime. React apps usually do not install `@xue160709/omni-ui-core` directly because `@xue160709/omni-ui-react` depends on it and re-exports the common APIs.

## 5-Minute Local Command

The first command needs no LLM API key, microphone permission, shadcn dependency, or server resolver.

Import styles once in your app entry:

```tsx
import "@xue160709/omni-ui-react/styles.css"
```

Then register a local rule, mark visible Todo rows, and bind an app-owned executor:

```tsx
import * as React from "react"
import {
  CommandInput,
  MultimodalGroup,
  MultimodalPage,
  MultimodalProvider,
  defineAction,
  defineMultimodalConfig,
  useActionExecutor,
} from "@xue160709/omni-ui-react"

type Todo = {
  id: string
  title: string
  completed: boolean
}

const completeTodo = defineAction<{ todoId: string }>({
  id: "todo.complete",
  title: "Complete todo",
  description: "Mark one todo as complete",
  attachTo: { entityType: "todo" },
  executeScope: "object",
  risk: "low",
  voiceCallable: true,
  modelCallable: false,
  paramsFrom: ({ target }) => ({ todoId: target.entity?.id }),
  paramsSchema: {
    safeParse(input) {
      const value = input as Record<string, unknown>
      return typeof value.todoId === "string"
        ? { success: true, data: { todoId: value.todoId } }
        : { success: false, error: "todoId must be a string" }
    },
  },
})

// If your app already uses Zod or another Standard Schema-compatible validator,
// `paramsSchema` can be the schema itself, for example:
// paramsSchema: z.object({ todoId: z.string() })

const config = defineMultimodalConfig({
  rules: [
    {
      id: "todo.complete",
      patterns: ["完成第{item}个任务", "完成{target}"],
      target: "entity.todo.byLabelOrIndex",
      actionId: "todo.complete",
    },
  ],
})

export function App() {
  return (
    <MultimodalProvider config={config}>
      <TodoPage />
    </MultimodalProvider>
  )
}

function TodoPage() {
  const [todos, setTodos] = React.useState<Todo[]>([
    { id: "todo_1", title: "Review launch checklist", completed: false },
    { id: "todo_2", title: "Send design notes", completed: false },
  ])

  useActionExecutor(completeTodo, async ({ todoId }) => {
    setTodos((current) =>
      current.map((todo) =>
        todo.id === todoId ? { ...todo, completed: true } : todo
      )
    )
    return { status: "changed" }
  })

  return (
    <MultimodalPage id="page.todos" title="Todos" route="/todos">
      <CommandInput aria-label="Command" placeholder="完成第一个任务" />
      <ul>
        {todos.map((todo) => (
          <MultimodalGroup
            key={todo.id}
            id={`todo.item.${todo.id}`}
            role="list_item"
            label={todo.title}
            entity={{ type: "todo", id: todo.id }}
            state={{ completed: todo.completed }}
          >
            <li>{todo.title}</li>
          </MultimodalGroup>
        ))}
      </ul>
    </MultimodalPage>
  )
}
```

Type `完成第一个任务` into `CommandInput`. The local rule resolves the visible first Todo, validates `todo.complete`, runs your executor, and the row state changes.

The same flow is kept as a build-checked example in [`examples/react-vite-minimal`](examples/react-vite-minimal/).

## Examples

- [Repository map and archived reviews](docs/README.md)
- [External assistant](examples/react-ai-bridge/) and [standalone confirmation flow](examples/react-llm-confirmation/)
- [`examples/react-vite-minimal`](examples/react-vite-minimal/) is the first integration path and does not require a model key.
- [`apps/demo-todo`](apps/demo-todo/) exercises the richer demo app, optional registry output, and package-consumer checks.

## Documentation

- [Quick Start](docs/getting-started/quick-start.md)
- [Chinese Quick Start](docs/getting-started/quick-start.zh-CN.md)
- [Concepts](docs/concepts/index.md)
- [Multimodal fusion audit and replay instructions (Chinese)](docs/audits/multimodal-fusion-audit.zh-CN.md)
- [Public API](docs/reference/public-api.md)
- [DevTools](docs/guides/devtools.md)
- [Error Codes](docs/troubleshooting/error-codes.md)
- [Security and Model Keys](docs/architecture/security.md)
- [Server Resolver](docs/guides/server-resolver.md)
- [Release Process](docs/release.md)

## Development

```bash
npm install
npm run dev
npm run verify:release
```

`npm run dev` starts the `apps/demo-todo` development server. In Settings, enter the API URL, model ID, and API key for SiliconFlow or another OpenAI Chat Completions compatible service. The demo stores these settings in the current browser.

`npm run verify:release` runs typecheck, unit tests, builds, registry validation, the minimal example, and package-consumer tarball checks.

See the [package guide](packages/README.md) for contributor-oriented package details.
