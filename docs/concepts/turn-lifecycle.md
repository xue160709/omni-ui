# Turn Lifecycle

A Turn is the runtime record for one user intention. It starts when text, voice, or assistant input enters the runtime and remains the source of truth for hypotheses, candidates, decisions, commands, confirmation, dispatch phases, and final results.

## State Chart

```mermaid
stateDiagram-v2
  [*] --> created
  created --> listening
  created --> resolving
  created --> cancelled
  created --> superseded
  created --> expired

  listening --> listening
  listening --> resolving
  listening --> cancelled
  listening --> superseded
  listening --> expired

  resolving --> needs_clarification
  resolving --> awaiting_confirmation
  resolving --> ready
  resolving --> rejected
  resolving --> failed
  resolving --> cancelled
  resolving --> superseded

  needs_clarification --> resolving
  needs_clarification --> cancelled
  needs_clarification --> superseded
  needs_clarification --> expired

  awaiting_confirmation --> ready
  awaiting_confirmation --> cancelled
  awaiting_confirmation --> superseded
  awaiting_confirmation --> expired

  ready --> awaiting_confirmation
  ready --> validating
  ready --> cancelled
  ready --> superseded

  validating --> awaiting_confirmation
  validating --> executing
  validating --> rejected
  validating --> failed
  validating --> cancelled

  executing --> verifying
  executing --> committed
  executing --> pending
  executing --> noop
  executing --> rejected
  executing --> failed
  executing --> cancelled

  verifying --> committed
  verifying --> unverified
  verifying --> pending
  verifying --> noop
  verifying --> failed
  verifying --> cancelled
```

Terminal states are `committed`, `unverified`, `pending`, `noop`, `rejected`, `failed`, `cancelled`, `superseded`, and `expired`. Once a Turn reaches a terminal state, the active pointer should not return to it and late async results should be ignored.

## Revisions

Each Turn has a `revision`, `inputRevision`, and `resolutionRevision`.

- `revision` increments on every accepted transition.
- `inputRevision` tracks transcript changes such as voice partials.
- `resolutionRevision` tracks resolver output and protects against stale candidate writes.

Runtime code should publish updates through Turn events rather than mutating a Turn directly. This keeps phase history, status, and revision checks aligned.

## Phase History

`phaseHistory` records the visible lifecycle for DevTools and trace export. Dispatch has nested phases (`validating`, `executing`, `verifying`) so users can see where a command stopped. Clarification and confirmation also get explicit phases because they are user-visible pauses, not resolver failures.

## Cancellation And Superseding

Every async path should check whether its Turn is still current before publishing:

- A new utterance can supersede a previous Turn.
- User cancellation should abort resolver, confirmation, and dispatch work.
- Expiration can close a Turn before the user answers clarification or confirmation.

This is why Turn IDs and revisions are passed through resolver, fusion, command, and dispatch APIs.
