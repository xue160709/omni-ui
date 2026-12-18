# Fusion Scoring

Fusion combines resolver hypotheses with GUI evidence from the current Interaction Snapshot. It returns a decision, a request for clarification or a failed match. Execution still requires the dispatcher to validate the command against the live application.

## Inputs

The ranker uses three inputs.

- `SemanticIntentHypothesis[]` from rule, model, or legacy resolvers.
- A `FusionContext` or `InteractionSnapshot`.
- Optional `FusionRankerOptions` for thresholds, timing, and weights.

Each hypothesis provides intent, optional action hint, target reference, params, confidence, and source. The snapshot provides visible objects, actions, focus, and recent GUI events.

## Evidence

The default evidence weights are exposed as `defaultFusionWeights`.

| Evidence | Default | Meaning |
| --- | ---: | --- |
| `hypothesisConfidence` | 0.55 | Base contribution from resolver confidence |
| `explicitId` | 0.35 | Resolver named an object id |
| `exactLabel` | 0.25 | Label exactly matches user text |
| `exactAlias` | 0.22 | Alias exactly matches user text |
| `ordinal` | 0.24 | Target came from an ordinal reference |
| `labelContains` | 0.14 | Label contains the user text or vice versa |
| `aliasContains` | 0.12 | Alias contains the user text or vice versa |
| `guiSelection` | 0.20 | Target is currently selected |
| `semanticFocus` | 0.24 | Target is current semantic focus |
| `inputFocus` | 0.08 | Target is current input focus |
| `recentGuiTarget` | 0.18 | Target was recently focused or activated |
| `pointerActivation` | 0.24 | Target has a recent pointer activation event |
| `modelSuggestedTarget` | 0.08 | Model suggested a concrete target id |
| `actionCompatibility` | 0.15 | Target exposes the hinted action |

A label and its aliases contribute only the strongest lexical match per object. Duplicating an alias cannot increase its weight. The resolver prefers exact names over partial matches. A registered virtual object and its rendered group can represent one entity when both the entity type and id agree. Two distinct rows with the same name still need disambiguation.

A single activation may appear as semantic focus, a recent target and a pointer event. The reducer carries its event id into focus history so only its strongest contribution counts. A supplied event confidence scales that contribution. For example, an application can report a gaze-based activation with a confidence of 0.05. The runtime does not capture gaze itself. Preserve unique event ids and use the same clock for every input.

The default event window starts 1,500 ms before `startedAt` and ends 300 ms after `endedAt`. Missing speech times fall back to the end or receipt time. Events with a different recorded context epoch are excluded. The focus view also excludes later focus and selection changes. Semantic focus defaults to a 15 s lifetime. Recent-target evidence has a 60 s age limit and can expire earlier with its focus entry. Supply `referenceAt` or `now` when passing a bare snapshot with a synthetic clock. Use `resolveInteractionTurn` for live speech timing.

Temporal evidence decays with half-life values. Pointer activation defaults to a short half-life (`pointerActivationHalfLifeMs = 2500`) so a click near the utterance matters more than an old click. Recent target references stop matching after `recentGuiTargetMaxAgeMs`.

## Resolver-mode policy weights

Configure `fusion.weights` on `resolveInteractionTurn()` to control resolver order and how much influence each group has on the final ranking.

| Weight | Default | Meaning |
| --- | ---: | --- |
| `ruleFirstShortCircuitMinConfidence` | 0.80 | In `rule-first` mode, once rule hypotheses already produce a `ready` fusion decision, the model resolver group is skipped only if the winning hypothesis's own confidence is at least this value. Prevents skipping the (more expensive, often more accurate) model resolver when the rule match is technically "ready" but low-confidence. |
| `llmFirstShortCircuitMinConfidence` | 0.70 | Same idea for `llm-first` mode, guarding whether the rule resolver group gets skipped. |
| `modelFallbackMinConfidence` | 0.70 | In `rule-first` mode, once every resolver has run, an LLM hypothesis at or above this confidence is treated as a trustworthy fallback for turns the rule resolvers could not resolve confidently on their own. |
| `ruleFallbackDampingFactor` | 0.50 | Multiply rule confidence by this factor when a model fallback qualifies. A rule with strong GUI evidence can still win. |
| `explicitDomainWinnerMinScore` | 0.999 | An explicit, compatible domain action at this score may outrank a strictly lower-scoring raw primitive with the same normalized label. Every other close competitor still triggers clarification. |

With a short-circuit threshold of `0`, any ready first group can skip the second group. A value above `1` prevents that early exit for valid confidence scores. `rule-only` always skips model resolvers.

## Decision Thresholds

Scores combine weighted evidence and are capped at one. Use them only for ranking. The defaults have no probability calibration. Input confidence must be finite and in the range zero to one. A zero-confidence hypothesis contributes no candidate.

| Setting | Default | Decision |
| --- | ---: | --- |
| `minClarificationCandidateScore` | 0.45 | A weaker top match returns `not_found`. |
| `minAutoExecuteScore` | 0.82 | Reaching this score is one requirement for `ready`. |
| `minConfidenceMargin` | 0.12 | Compare the winner against every other accepted candidate. |
| `minModelConfidence` | 0.70 | A weaker winning model hypothesis needs clarification even with strong GUI evidence. |
| Voice confidence check | 0.60 | When ASR provides a score, check the actual transcript that produced the candidate. An absent score carries no quality guarantee. |

The model and speech thresholds are conservative engineering defaults. Check them against representative interactions from your app before tuning. Missing slots and explicit clarification requests prevent automatic execution. Disabled targets, unavailable actions, incompatible targets and scope violations are rejected. A tie between two business actions always needs clarification under the default margin. A `ready` decision is still subject to policy, authorization and any required user confirmation.

## Tuning

Pass `FusionRankerOptions` to `rankInteractionCandidates()` or `resolveInteractionTurn()`.

```ts
const bundle = await resolveInteractionTurn({
  turn,
  snapshot,
  contextEpoch: snapshot.contextEpoch,
  resolvers,
  fusion: {
    minAutoExecuteScore: 0.86,
    minConfidenceMargin: 0.16,
    weights: {
      eventWindowBeforeMs: 5000,
      pointerActivation: 0.35,
      recentGuiTargetHalfLifeMs: 20000,
    },
  },
})
```

For dense tables, reduce `labelContains` and increase `minConfidenceMargin`. For voice, compare recognition delay and pointing times before widening event windows. Require confirmation for risky writes even with a strong score. Keep `modelSuggestedTarget` weak and validate target access on the server.

Tune one axis at a time and inspect candidate evidence in DevTools before changing production thresholds.
