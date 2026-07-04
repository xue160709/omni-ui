# Error Codes

OmniUI errors use the `OmniError` shape from `@xue160709/omni-ui-core`:

```ts
type OmniError = {
  code: string
  message: string
  stage: string
  recoverable: boolean
  retryable?: boolean
}
```

Errors are grouped by runtime stage. The codes below match the current `omniErrorCodes` registry.

## Runtime Setup

### OMNI_PROVIDER_MISSING

Meaning: A React hook that needs the OmniUI runtime was used outside `MultimodalProvider`.

Common causes:

- A feature component renders before the provider.
- Tests mount a hook consumer without the provider wrapper.

How to fix:

- Wrap the application or test harness in `MultimodalProvider`.
- Keep runtime hooks below the provider in the React tree.

### OMNI_PAGE_NOT_FOUND

Meaning: Navigation or scope logic referenced a page that is not registered in the current snapshot.

Common causes:

- The route has not mounted its `MultimodalPage`.
- A stale navigation action points at an old page id.

How to fix:

- Register each routable screen with a stable page id.
- Re-resolve commands after navigation changes.

### OMNI_ENTITY_ID_INVALID

Meaning: An entity reference is missing or malformed.

Common causes:

- A registered interaction object has an empty entity id.
- A resolver returned parameters for an entity that the page no longer exposes.

How to fix:

- Use stable non-empty entity ids.
- Keep resolver output aligned with current snapshot entities.

## Snapshot

### OMNI_SNAPSHOT_TOO_LARGE

Meaning: The generated interaction snapshot exceeded the configured size limit.

Common causes:

- Too many visible entities were registered.
- Large text blocks were included.
- Private or low-value fields were not filtered.

How to fix:

- Limit entity scope on dense pages.
- Redact or summarize large fields.
- Add snapshot filters before sending data to external resolvers.

## Manifest

### OMNI_ACTION_DUPLICATED

Meaning: Two actions were registered with the same action id.

Common causes:

- The same feature mounted duplicate action registration.
- Two packages reused a generic id such as `complete`.

How to fix:

- Use stable globally unique action ids such as `todo.complete`.
- Register shared actions once near the owning feature boundary.

### OMNI_ACTION_NOT_FOUND

Meaning: A resolver selected an action id that is not registered in the current runtime context.

Common causes:

- The page that owns the action is not mounted.
- A local rule or server resolver returned an old action id.

How to fix:

- Check action ids in `defineAction`, local rules, and server resolver output.
- Confirm the feature component that registers the action is mounted.

### OMNI_EXECUTOR_MISSING

Meaning: The action exists, but no executor is currently bound.

Common causes:

- The page registered an action without an executor.
- The owning feature unmounted before submission.

How to fix:

- Register the executor with the action-owning feature.
- Check DevTools for currently mounted action registrations.

## Voice

### OMNI_VOICE_UNSUPPORTED

Meaning: The current browser does not expose the Web Speech recognition API.

Common causes:

- The user is on a browser without `SpeechRecognition` or `webkitSpeechRecognition`.
- Voice was started during SSR or in a non-browser environment.

How to fix:

- Feature-detect `createWebSpeechAdapter().isSupported()` before showing voice controls.
- Provide text input as the fallback path.

### OMNI_VOICE_PERMISSION_DENIED

Meaning: Microphone access was denied by the user, browser, or OS.

Common causes:

- The user rejected the permission prompt.
- The page is not served from a secure origin.
- Browser or OS privacy settings block microphone access.

How to fix:

- Ask the user to grant microphone permission.
- Serve the app over HTTPS or localhost during development.
- Keep text commands available as a fallback.

### OMNI_VOICE_NO_SPEECH

Meaning: The recognizer started, but no speech was detected.

Common causes:

- The microphone did not capture audio.
- The user paused too long before speaking.

How to fix:

- Prompt the user to try again.
- Consider enabling adapter auto-restart for push-to-talk workflows.

### OMNI_VOICE_ABORTED

Meaning: Voice recognition was intentionally aborted.

Common causes:

- The caller stopped recognition.
- The component unmounted or an AbortSignal fired.

How to fix:

- No action is required for normal cancellation.
- Restart recognition if the user still wants to speak.

### OMNI_VOICE_RECOGNITION_FAILED

Meaning: Web Speech recognition reported an error that does not fit a more specific voice code.

Common causes:

- The browser speech service failed.
- Audio capture was interrupted.

How to fix:

- Let the user retry.
- Inspect the error details passed to the adapter `onError` callback.

## Resolution

### OMNI_RESOLUTION_NO_MATCH

Meaning: No resolver could convert the user input into a valid command.

Common causes:

- No local rule matches the utterance.
- The target entity is not visible in the snapshot.
- The resolver confidence is too low.

How to fix:

- Add a local rule for deterministic commands.
- Improve action titles, descriptions, and entity labels.
- Check whether the target entity is visible and has a stable id.

### OMNI_RESOLUTION_STALE

Meaning: The command was resolved against an old context.

Common causes:

- The page changed after resolution.
- The snapshot or context epoch advanced before submission.

How to fix:

- Resolve the user input again.
- Avoid submitting cached turn ids after navigation or major state changes.

## Validation

### OMNI_FUSION_AMBIGUOUS_TARGET

Meaning: Fusion found multiple plausible targets and cannot safely choose one.

Common causes:

- Several visible objects share the same label.
- Recent GUI evidence and spoken text point at different targets.

How to fix:

- Ask the user to clarify.
- Improve labels, aliases, grouping, or local rules for dense views.

### OMNI_FUSION_AMBIGUOUS_ACTION

Meaning: Fusion found a target but cannot choose a single compatible action.

Common causes:

- The target exposes several low-risk implicit actions.
- The resolver omitted an action hint.

How to fix:

- Add an explicit action hint in rules or model output.
- Tighten `implicitSelection` settings on action specs.

### OMNI_ARGUMENT_VALIDATION_FAILED

Meaning: The resolver returned arguments that do not match the action schema.

Common causes:

- `paramsFrom` produced missing or invalid fields.
- A server resolver returned a candidate with outdated parameter names.

How to fix:

- Check the action `paramsSchema`.
- Inspect resolver output in DevTools.
- Keep local rules and server resolver output aligned with action schemas.

### OMNI_COMMAND_PROVENANCE_INVALID

Meaning: The command is missing required provenance for formal dispatch.

Common causes:

- Legacy code called low-level dispatch APIs with a hand-written command.
- A command was rebuilt without its turn or snapshot anchor metadata.

How to fix:

- Prefer `resolveText()` followed by `submitTurn()`.
- Keep command envelopes produced by the runtime intact.

### OMNI_COMMAND_CONFLICT_LOCKED

Meaning: Another command already holds the in-memory conflict lock for the same target or resource.

Common causes:

- The user submitted the same write twice.
- A long-running executor has not finished yet.

How to fix:

- Wait for the current operation to finish.
- Use domain-level idempotency for multi-tab or server-side conflicts.

## Policy and Confirmation

### OMNI_POLICY_REJECTED

Meaning: Runtime policy rejected the command before execution.

Common causes:

- A model proposed an action that is not allowed by policy.
- The action risk exceeds the configured policy.

How to fix:

- Review `modelCallable`, action risk, and runtime policy.
- Keep high-risk actions behind confirmation.

### OMNI_CONFIRMATION_REQUIRED

Meaning: The command is valid, but user confirmation is required.

Common causes:

- The action is medium or high risk.
- Policy requires confirmation for model-proposed writes.

How to fix:

- Show the confirmation UI for the pending turn.
- Call the runtime confirmation API before submission.

### OMNI_CONFIRMATION_INVALID

Meaning: A confirmation grant does not match the pending command or has expired.

Common causes:

- The UI confirmed a stale pending action.
- The command changed after the confirmation was created.

How to fix:

- Confirm the frozen pending command by turn id.
- Re-run resolution after the confirmation window expires.

## Execution

### OMNI_EXECUTION_FAILED

Meaning: The executor threw or returned a failed execution result.

Common causes:

- The underlying service failed.
- The action was valid, but the business state rejected it.

How to fix:

- Handle domain failures inside the executor.
- Return a structured rejected or pending result when the operation is not complete.

### OMNI_VERIFICATION_FAILED

Meaning: Execution finished, but the postcondition or verification step failed.

Common causes:

- The UI state did not reflect the expected side effect before timeout.
- The executor returned changed, but the domain operation was rolled back.

How to fix:

- Review the action postcondition.
- Increase verification timeout only when the state change is expected to be slow.

### Unverified Execution Result

Meaning: The executor returned `void` instead of a structured result.

Common causes:

- Legacy executor code mutates state but does not return a result.

How to fix:

- Return `{ status: "changed" }`, `{ status: "noop", reason }`, `{ status: "rejected", reason }`, or `{ status: "pending", operationId }`.

## Turn and Dispatch

### OMNI_TURN_NOT_FOUND

Meaning: A caller tried to submit, confirm, or cancel an unknown turn.

Common causes:

- The turn id is stale.
- The turn store was reset.

How to fix:

- Resolve the input again and use the returned turn id.

### OMNI_TURN_MISSING

Meaning: DevTools could not find an active or requested interaction turn.

Common causes:

- No command has been resolved yet.
- The inspected turn id was pruned from the store.

How to fix:

- Start a new interaction.
- Inspect a retained turn id.

### OMNI_TURN_NOT_SUBMITTABLE

Meaning: The turn exists but is not in a state that can be submitted.

Common causes:

- The turn has no accepted command.
- The turn is waiting for confirmation.

How to fix:

- Inspect the turn in DevTools.
- Confirm or resolve the command again.

### OMNI_TURN_TERMINAL

Meaning: The caller tried to submit or mutate a terminal turn.

Common causes:

- A committed, failed, cancelled, superseded, or expired turn was reused.
- UI state kept a stale turn id.

How to fix:

- Resolve the input again.
- Clear stale turn ids after terminal states.

### OMNI_TURN_REVISION_CONFLICT

Meaning: A turn mutation was based on an outdated revision.

Common causes:

- Concurrent async work completed out of order.
- A newer resolver, preview, or dispatch already updated the turn.

How to fix:

- Ignore late async results.
- Re-read the current turn before applying a transition.

### OMNI_TURN_SUPERSEDED

Meaning: A newer input replaced the current turn.

Common causes:

- The user spoke or typed another command before the previous one completed.
- Runtime cancellation superseded older resolver work.

How to fix:

- Treat the older result as stale.
- Continue with the newest active turn.

### OMNI_CONTEXT_EPOCH_CHANGED

Meaning: The UI context epoch changed between resolution and submission.

Common causes:

- Navigation, modal, or page context changed.
- The command was resolved against a stale snapshot.

How to fix:

- Re-resolve the command in the current context.
- Avoid submitting turns across major route changes.

### OMNI_VOICE_PARTIAL_NOT_SUBMITTABLE

Meaning: A voice partial preview was submitted before the final ASR event.

Common causes:

- The ASR adapter treated partial input as final.

How to fix:

- Submit only final `VoiceInput` events.
- Keep partials as UI previews.

### OMNI_DISPATCH_CANCELLED

Meaning: The dispatch was cancelled before completion.

Common causes:

- A newer turn superseded the current one.
- The caller aborted the operation.

How to fix:

- Re-run the command if it is still relevant.
- Avoid submitting obsolete turns after route changes.

## Adapter

### OMNI_ADAPTER_TIMEOUT

Meaning: An external adapter did not respond within the configured timeout.

Common causes:

- A model, ASR, or remote resolver request stalled.
- Network conditions exceeded the adapter timeout.

How to fix:

- Retry the operation if it is still relevant.
- Tune adapter timeout and cancellation handling.

## DevTools Diagnostics

### OMNI_DECISION_MISSING

Meaning: A ready turn has no decision.

Common causes:

- A custom transition marked the turn ready without a selected candidate.
- Fusion output was not copied onto the turn.

How to fix:

- Inspect resolver and fusion output.
- Keep ready transitions tied to a concrete decision.

### OMNI_PENDING_COMMAND_MISSING

Meaning: A confirmation turn has no frozen pending command.

Common causes:

- Confirmation state was created without the command envelope.
- A custom integration dropped pending command metadata.

How to fix:

- Preserve the command envelope returned by dispatch.
- Confirm by turn id rather than rebuilding commands.

### OMNI_RESULT_COMMAND_MISSING

Meaning: A dispatch result is missing command provenance.

Common causes:

- A custom dispatcher returned an incomplete result.
- Batch execution omitted item command ids.

How to fix:

- Return `commandId` and `turnId` from custom dispatch paths.
- Preserve batch item metadata.

### OMNI_PHASE_HISTORY_EMPTY

Meaning: A turn has no phase history.

Common causes:

- A custom test fixture constructed an incomplete turn.
- Runtime state was manually mutated.

How to fix:

- Create turns with `createInteractionTurn`.
- Apply transitions through the runtime or turn store.
