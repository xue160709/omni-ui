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

Confirmation grants expire. The default helper creates grants with a short TTL so an old approval cannot be reused after the screen has changed.

## What Is Bound

A grant is tied to:

- Turn id
- Command id
- Action id
- Target id
- Params fingerprint
- Decision binding canonical payload
- Expiration time

This is stricter than checking "the user said yes." If the command is rebuilt with different params, a different target, or a different command id, the grant no longer matches.

## Anchor Drift

The command also carries a snapshot anchor. During dispatch, OmniUI validates whether the target still matches the state captured at resolution time.

Common invalidation scenarios:

- The target disappeared before the user confirmed.
- The target is still present but disabled.
- A strict `contextEpoch` or `stateVersion` changed.
- A required action is no longer exposed by the target.
- The action schema no longer accepts the frozen params.

If an anchor becomes invalid, do not reuse the confirmation. Re-run resolution against the current snapshot and ask again if the action still requires approval.

## UI Guidelines

Show the action label, target label, and material params. Avoid asking for confirmation with only a generic prompt such as "Are you sure?" because users need to verify what will happen. If the Turn expires or is superseded, clear the pending confirmation UI and surface a short retry path.
