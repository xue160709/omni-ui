# Confirmation Flow

Confirmation is the user approval layer for actions that should not execute immediately. It is separate from resolver confidence. A resolver may find a good target, but policy or action metadata can still require explicit confirmation before dispatch.

## Flow

1. Fusion produces a `ready` decision.
2. The runtime builds a frozen `CommandEnvelope` from that decision and the snapshot anchor.
3. Dispatcher validation or policy returns `confirmation_required`.
4. The Turn moves to `awaiting_confirmation` with a pending command.
5. The UI asks the user to approve or cancel.
6. Approval creates a `ConfirmationGrant` bound to the command fingerprint.
7. The Turn moves back to `ready`, then dispatch continues through validation, execution, and verification.

The default confirmation deadline is 30 seconds after command creation. Set `confirmation.expiresInMs` on the action to change it. The runtime checks the deadline and the grant expiry. Approving an old command cannot restart its lifetime.

Use `confirmTurn(turnId)` to approve the pending command and `cancelTurn(turnId)` to abandon it. The legacy `confirmedActionId` option alone cannot authorize dispatch. The React conversation hook connects both local and model proposals to the pending command. The React runtime only confirms the active pending turn. A new text command or final voice input supersedes an unanswered prompt. Partial speech only previews a possible next command.

## What Is Bound

Binding and validation cover the following fields.

- Turn id
- Command id
- Action id
- Target id
- Parameters, action kind, command source and creation time
- Snapshot version, context hash, context epoch, focus revision and captured target identity
- Expiration time

A changed target, source, parameter set or command id invalidates the approval. The local fingerprint checks consistency. Networked applications must enforce permissions and replay protection on the server.

## Anchor Drift

The command also carries a snapshot anchor. During dispatch, OmniUI validates whether the target still matches the state captured at resolution time.

The runtime checks the live target and anchor again after asynchronous authorization or policy evaluation. Common reasons to stop include the following.

- The target disappeared or its row now represents another business entity.
- The target is still present but disabled.
- A strict `contextEpoch` or `stateVersion` changed.
- A required action is no longer exposed by the target.
- The action schema no longer accepts the frozen params.

If an anchor becomes invalid, do not reuse the confirmation. Re-run resolution against the current snapshot and ask again if the action still requires approval.

## UI Guidelines

Keep a custom confirmation panel outside the set of business targets with `data-mm-ignore="true"`. This prevents the panel’s own status text and button changes from invalidating a strict command. The built-in `CommandInput` and `OmniDevTools` already use this attribute. See the [confirmation example](../../examples/react-llm-confirmation/src/App.tsx).

Show the action label, target label, and material params. Avoid asking for confirmation with only a generic prompt such as "Are you sure?" because users need to verify what will happen. If the Turn expires or is superseded, clear the pending confirmation UI and surface a short retry path.
