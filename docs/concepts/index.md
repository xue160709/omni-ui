# Concepts

OmniUI keeps the first integration path small, but the runtime uses a few stable concepts.

Core runtime flows:

- [Turn lifecycle](./turn-lifecycle.md)
- [Fusion scoring](./fusion-scoring.md)
- [Confirmation flow](./confirmation-flow.md)

## Action

An action is an app-owned capability such as `todo.complete`, `issue.close`, or `order.refund`. OmniUI validates and dispatches actions, but your app defines the action contract.

## Executor

An executor is the app-owned function that performs the action against your existing state, reducer, service, or router. Executors should return structured results such as `{ status: "changed" }`.

## Snapshot

The Interaction Snapshot is the current runtime view of the page: visible entities, labels, state, focus, and currently available actions. It is not your full app state or source code.

The React runtime exposes the snapshot two ways, and they are intentionally not always identical:

- `useInteractionSnapshot()` (and the `snapshot` field returned by `useInteractionApi()`) returns the **render-consistent** snapshot. It only updates when a structural or semantic DOM change (or an explicit `invalidateSnapshot()` call) forces a React re-render. Cosmetic changes and keystrokes mark the snapshot dirty without immediately re-rendering, so this value can briefly lag behind the live DOM.
- `getSnapshot()` returns the **submit-time** snapshot: it always rebuilds from the current DOM first if anything was marked dirty, then returns the result. Every internal call that anchors a command (`resolveText`, `submitVoice`, `dispatchResolution`, `dispatchBatchResolutions`, ...) uses `getSnapshot()`, never the rendered `snapshot` value.

This split exists so that fast, repeated changes (typing, hover-driven class/style churn) do not force a full snapshot rebuild and re-render on every change, while every action still anchors against a fully up-to-date snapshot at the moment it executes. If you are building UI that reflects live snapshot state, use `useInteractionSnapshot()`. If you are writing code that needs the latest possible view of the page before making a decision (e.g. custom pre-submit validation), call `getSnapshot()` instead of reading the hook's return value.

## Manifest

The App Manifest describes global capabilities such as registered routes and app-level commands. It lets resolvers understand what the app can do without scraping the whole project.

## Resolver

A resolver converts user input into candidate actions and targets. Local rules run offline. Optional server or LLM resolvers can propose candidates, but they still pass through local validation and policy.

## Target References

Resolvers can point at targets by explicit id, label, ordinal, recent GUI focus, semantic focus, or deictic language such as "this button." For ordinal phrases, prefer adding `state.index` to repeated business objects when the order is domain-significant. Within the target scope, an explicit index is authoritative. A missing number stays unmatched and duplicate numbers need clarification. When the scope has no explicit indexes, the resolver can use spoken ordinal aliases or visible order. The React list runtime counts visible rows in DOM order.

Selection, keyboard input focus and semantic focus can point to different objects. A new selection after the utterance window cannot supply the missing target of an older command. Recent and deictic references are intentionally time-bound. "The previous one" stops matching after the recent target window, and expressions such as "this button" filter focused/recent targets by role or entity type before dispatch.

## Fusion

Fusion combines resolver confidence with explicit ids, labels, ordinal references, focus, recent pointer events, model target hints and action compatibility. The runtime asks for clarification when credible alternatives remain close, required slots are missing or the recognition is unreliable.

Use `FusionRankerOptions.weights` when your UI needs different behavior. Dense dashboards usually benefit from lower label/contains weights and a higher `minConfidenceMargin`; voice-heavy flows may increase `eventWindowBeforeMs`, `pointerActivation`, or `recentGuiTargetHalfLifeMs` so a recent click remains meaningful while speech recognition finishes. Keep `modelSuggestedTarget` weak unless the model resolver is backed by server-side validation.

For a scoring walkthrough, see [Fusion scoring](./fusion-scoring.md).

## Turn

A Turn is the single record for one user intention: input, hypotheses, candidates, decision, pending command, confirmation, dispatch phases, and final result. The runtime updates it through explicit state transitions so late async work cannot rewrite a completed interaction.

For the state chart, see [Turn lifecycle](./turn-lifecycle.md).

## Confirmation

Confirmation binds a user approval to a frozen command fingerprint, not just to an action name. This lets the runtime reject stale or mismatched approvals when the target, params, or anchor changed after the user was asked.

For the full flow, see [Confirmation flow](./confirmation-flow.md).

## CommandEnvelope

A `CommandEnvelope` freezes the validated command, target anchor, provenance, and dispatch metadata before execution. This prevents late resolver changes from mutating the command that the executor receives.
