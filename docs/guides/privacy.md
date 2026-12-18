# Privacy

## What reaches the model

`projectSnapshotForModel()` returns a filtered snapshot and defaults to actions with `modelCallable: true`. An explicit `allowedActionIds: []` permits no domain actions. An omitted list leaves the callable filter in charge. The same restrictions apply to action metadata, actions attached to objects, and routes in the manifest. Primitive actions and recent events are omitted by default.

`createLlmSnapshotContext()` limits the visible list to 80 objects by default and reports how many were omitted. Page context and manifest routes are separate. For compatibility, direct core context and resolver helpers can describe unflagged legacy actions. They omit actions explicitly marked `modelCallable: false`. Set `enforceModelCallable: true` when building a context for an external service. React assistant prompts enforce this flag, and model-generated domain dispatch always requires an explicit opt-in.

Input values are summarized as presence, length and type where available. The projection filters common credential fields and recognizable secrets in object state, labels, aliases, option values, route paths, context titles and opted-in events. A custom `createLlmResolver({ complete })` callback receives a projected snapshot without executors, authorization callbacks or parameter mappers. Local resolvers and executors still receive application data. Keep their implementations trusted.

## Limits

Pattern matching can miss free text or redact legitimate content. Use opaque identifiers and public labels. Keep secrets, personal information and authentication material out of identifiers, custom roles, prompts, logs and model-visible state. Review outgoing payloads in your integration, especially when supplying your own chat transport. Never put raw provider keys in client bundles.

The assistant encloses UI data in an escaped JSON block. Models can still misinterpret instructions embedded in content. Only complete structured replies are parsed as action proposals. Apply server-side access checks, parameter validation and confirmation independently of model text. See [OWASP guidance on prompt injection](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) and [server resolver boundaries](./server-resolver.md).

Trace summaries contain object ids, intent names and status details. Review these before sharing a bug report. Keep raw speech, model responses and command parameters out of public diagnostics.
