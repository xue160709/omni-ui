# Fusion Scoring

Fusion combines semantic hypotheses from resolvers with GUI evidence from the current Interaction Snapshot. It does not execute anything. Its job is to decide whether there is one safe candidate, multiple plausible candidates, or no useful target.

## Inputs

The ranker receives:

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

Temporal evidence decays with half-life values. Pointer activation defaults to a short half-life (`pointerActivationHalfLifeMs = 2500`) so a click near the utterance matters more than an old click. Recent target references stop matching after `recentGuiTargetMaxAgeMs`.

## Resolver-mode policy weights

These weights live in `FusionWeights` alongside evidence scores and are configurable through `fusion.weights` on `resolveInteractionTurn()`. Unlike evidence weights, they do not score a specific candidate — they control when the resolver loop short-circuits and how conflicting rule/model hypotheses are reconciled.

| Weight | Default | Meaning |
| --- | ---: | --- |
| `ruleFirstShortCircuitMinConfidence` | 0.80 | In `rule-first` mode, once rule hypotheses already produce a `ready` fusion decision, the model resolver group is skipped only if the winning hypothesis's own confidence is at least this value. Prevents skipping the (more expensive, often more accurate) model resolver when the rule match is technically "ready" but low-confidence. |
| `llmFirstShortCircuitMinConfidence` | 0.70 | Same idea for `llm-first` mode, guarding whether the rule resolver group gets skipped. |
| `modelFallbackMinConfidence` | 0.70 | In `rule-first` mode, once every resolver has run, an LLM hypothesis at or above this confidence is treated as a trustworthy fallback for turns the rule resolvers could not resolve confidently on their own. |
| `ruleFallbackDampingFactor` | 0.50 | When the model fallback condition above is met, rule hypotheses are **not discarded** — their confidence is multiplied by this factor before ranking. This keeps them in the pool so a rule candidate backed by strong GUI evidence (focus, selection, a very recent click) can still legitimately outscore the model's guess; it just starts from a disadvantage. |
| `explicitDomainWinnerMinScore` | 0.999 | A candidate that hits both `explicit_id` and `action_compatibility` evidence and reaches this score is allowed to win outright even if a second candidate is within `minConfidenceMargin`. This exists because manifest-declared domain targets (e.g. a navigation route) frequently share a label with an unrelated raw DOM fallback button (e.g. a nav link with the same visible text); without this rule such pairs would be forced into `needs_clarification` even though the domain target is unambiguous by construction. |

If you disable resolver-mode short-circuiting (`ruleFirstShortCircuitMinConfidence: 0` / `llmFirstShortCircuitMinConfidence: 0`) every configured resolver runs on every turn, which is more expensive but removes any chance of an early exit hiding a better candidate.

## Decision Thresholds

After scoring and hard rejection, the ranker returns:

- `ready` when the top candidate is above `minAutoExecuteScore` and sufficiently ahead of the second candidate.
- `needs_clarification` when at least one candidate is plausible but confidence or margin is not enough.
- `not_found` when no candidate survives hard validation or scores above `minClarificationCandidateScore`.

Hard rejection still wins over score. Disabled targets, missing actions, action-target mismatches, missing primitive capability, or scope denial cannot be rescued by high semantic confidence.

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

Useful starting points:

- Dense tables: reduce `labelContains` and increase `minConfidenceMargin`.
- Voice-first flows: increase `eventWindowBeforeMs` and pointer/recent half-lives.
- High-risk domains: keep `minAutoExecuteScore` high and require confirmation for risky actions.
- Model-heavy resolution: keep `modelSuggestedTarget` weak unless server-side validation also constrains targets.

Tune one axis at a time and inspect candidate evidence in DevTools before changing production thresholds.
