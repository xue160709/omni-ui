# Privacy

## What reaches the model

`projectSnapshotForModel()` returns a filtered snapshot and defaults to actions with `modelCallable: true`. An explicit `allowedActionIds: []` permits no domain actions. An omitted list leaves the callable filter in charge. The same restrictions apply to action metadata, actions attached to objects, and routes in the manifest. Primitive actions and recent events are omitted by default.

`createLlmSnapshotContext()` projects up to three candidates by default and reports omissions. The budget includes page and manifest data. Without a tokenizer the default limit is 1,200 UTF-8 bytes. Pass a synchronous `budget.countTokens` for a tokenizer-specific limit. Count additional instructions, history, tools and any custom serialization separately. Core contexts and the React assistant default to `enforceModelCallable: true`. A trusted local inspector can opt out when examining legacy registrations. Model-generated domain dispatch requires an explicit opt-in.

`useAssistantConversation` binds a reply to the exact candidate and action set used for its prompt and rejects a changed view. When calling `useInteractionAssistant` manually, capture the second callback argument of `createChatMessages(messages, view => { disclosed = view })` in a request-local variable. Pass that view as the fourth argument of `trySubmitModelReply(content, utterance, options, disclosed)`. Omission retains live policy checks but loses the per-request disclosure check. The host must also cancel outdated requests and recheck scope, focus and versions. Custom prompt formatters should preserve the same set of targets and actions.

Input values are summarized as presence, length and type where available. The projection filters common credential fields and recognizable secrets in object state, labels, aliases, option values, route paths, context titles and opted-in events. A custom `createLlmResolver({ complete })` callback receives a projected snapshot without executors, authorization callbacks or parameter mappers. Local resolvers and executors still receive application data. Keep their implementations trusted.

## Limits

Pattern matching can miss free text or redact legitimate content. Use opaque identifiers and public labels. Keep secrets, personal information and authentication material out of identifiers, custom roles, prompts, logs and model-visible state. Review outgoing payloads in your integration, especially when supplying your own chat transport. Never put raw provider keys in client bundles.

The assistant encloses UI data in an escaped JSON block. Models can still misinterpret instructions embedded in content. Only complete structured replies are parsed as action proposals. Apply server-side access checks, parameter validation and confirmation independently of model text. See [OWASP guidance on prompt injection](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) and [server resolver boundaries](./server-resolver.md).

Trace summaries contain object ids, intent names and status details. Review these before sharing a bug report. Keep raw speech, model responses and command parameters out of public diagnostics.
