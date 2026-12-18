import {
  canTransitionTurn,
  omniErrorCodes,
  type InteractionTrace,
  type InteractionTurn,
  type InteractionTurnStatus,
} from "@xue160709/omni-ui-core/advanced"
import {
  useActiveInteractionTurn,
  useInteractionTrace,
  useInteractionTurn,
} from "./runtime"

export type OmniDevToolsProps = {
  turnId?: string
  className?: string
}

export function OmniDevTools({ turnId, className }: OmniDevToolsProps) {
  const activeTurn = useActiveInteractionTurn()
  const inspectedTurn = useInteractionTurn(turnId ?? activeTurn?.id)
  const trace = useInteractionTrace(inspectedTurn?.id)
  const diagnostics = diagnoseInteractionTurn(inspectedTurn)

  if (!inspectedTurn) {
    return (
      <section className={className} data-omni-devtools="" data-mm-ignore="true">
        <h2>OmniUI DevTools</h2>
        <p>No active turn</p>
      </section>
    )
  }

  return (
    <section className={className} data-omni-devtools="" data-mm-ignore="true">
      <h2>OmniUI DevTools</h2>
      <TurnSummary turn={inspectedTurn} />
      <TraceSummary trace={trace} />
      <DiagnosticSummary diagnostics={diagnostics} />
    </section>
  )
}

function TurnSummary({ turn }: { turn: InteractionTurn }) {
  const illegalTransitionCount = countIllegalTurnTransitions(turn)
  return (
    <div data-omni-devtools-panel="turn">
      <h3>Current Turn</h3>
      <dl>
        <dt>turnId</dt>
        <dd>{turn.id}</dd>
        <dt>revision</dt>
        <dd>{turn.revision}</dd>
        <dt>status</dt>
        <dd>{turn.status}</dd>
        <dt>contextEpoch</dt>
        <dd>{turn.contextEpoch}</dd>
        <dt>snapshot</dt>
        <dd>{turn.anchor.snapshotId}</dd>
        <dt>illegalTransitions</dt>
        <dd>{illegalTransitionCount}</dd>
      </dl>
      <h3>Fusion</h3>
      <ol>
        {turn.candidates.map((candidate) => (
          <li key={candidate.id}>
            <code>{candidate.targetId}</code>{" "}
            <span>{candidate.actionId ?? candidate.primitiveAction ?? "none"}</span>{" "}
            <strong>{candidate.score.toFixed(2)}</strong>
            {candidate.rejected ? <em>{candidate.rejected.code}</em> : null}
          </li>
        ))}
      </ol>
      {turn.decision ? (
        <p>
          <strong>decision</strong> <code>{turn.decision.targetId}</code>{" "}
          {turn.decision.actionId ?? turn.decision.primitiveAction}
        </p>
      ) : null}
    </div>
  )
}

function TraceSummary({ trace }: { trace?: InteractionTrace }) {
  if (!trace) return null
  return (
    <div data-omni-devtools-panel="trace">
      <h3>Trace</h3>
      <ol>
        {trace.phases.map((phase, index) => (
          <li key={`${phase.name}:${index}`}>
            <span>{phase.name}</span> <code>{phase.outcome ?? "started"}</code>
          </li>
        ))}
      </ol>
      {trace.resultStatus ? <p>{trace.resultStatus}</p> : null}
    </div>
  )
}

function DiagnosticSummary({ diagnostics }: { diagnostics: OmniDevToolsDiagnostic[] }) {
  if (diagnostics.length === 0) return null
  return (
    <div data-omni-devtools-panel="diagnostics">
      <h3>Diagnostics</h3>
      <ul>
        {diagnostics.map((diagnostic) => (
          <li key={diagnostic.code}>
            <strong>{diagnostic.severity}</strong> <code>{diagnostic.code}</code>{" "}
            {diagnostic.message}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function exportSanitizedInteractionTrace(trace: InteractionTrace): string {
  return JSON.stringify(
    {
      ...trace,
      candidateSummaries: trace.candidateSummaries.map((candidate) => ({
        ...candidate,
        evidenceTypes: candidate.evidenceTypes,
      })),
    },
    null,
    2
  )
}

export type OmniDevToolsDiagnostic = {
  code: string
  severity: "info" | "warning" | "error"
  message: string
}

export function diagnoseInteractionTurn(
  turn: InteractionTurn | undefined
): OmniDevToolsDiagnostic[] {
  if (!turn) {
    return [
      {
        code: omniErrorCodes.devtoolsTurnMissing,
        severity: "warning",
        message: "No active InteractionTurn is available.",
      },
    ]
  }

  const diagnostics: OmniDevToolsDiagnostic[] = []
  if (turn.status === "ready" && !turn.decision) {
    diagnostics.push({
      code: omniErrorCodes.devtoolsDecisionMissing,
      severity: "error",
      message: "Ready turn has no decision.",
    })
  }
  if (turn.status === "awaiting_confirmation" && !turn.pendingCommand) {
    diagnostics.push({
      code: omniErrorCodes.devtoolsPendingCommandMissing,
      severity: "error",
      message: "Confirmation turn has no frozen pending command.",
    })
  }
  if (turn.result && !turn.result.commandId) {
    diagnostics.push({
      code: omniErrorCodes.devtoolsResultCommandMissing,
      severity: "error",
      message: "Dispatch result is missing command provenance.",
    })
  }
  if (turn.phaseHistory.length === 0) {
    diagnostics.push({
      code: omniErrorCodes.devtoolsPhaseHistoryEmpty,
      severity: "warning",
      message: "Turn has no phase history.",
    })
  }
  return diagnostics
}

export function countIllegalTurnTransitions(turn: InteractionTurn): number {
  let previous: InteractionTurnStatus | undefined
  let count = 0
  for (const phase of turn.phaseHistory) {
    const next = phaseStatus(phase)
    if (!next) continue
    if (previous && previous !== next && !canTransitionDevToolsPhase(previous, next)) {
      count += 1
    }
    previous = next
  }
  return count
}

function canTransitionDevToolsPhase(
  from: InteractionTurnStatus,
  to: InteractionTurnStatus
): boolean {
  if (canTransitionTurn(from, to)) return true
  return (
    (from === "resolving" || from === "awaiting_confirmation") &&
    to === "validating"
  )
}

function phaseStatus(
  phase: InteractionTurn["phaseHistory"][number]
): InteractionTurnStatus | undefined {
  const outcome = phase.outcome ?? phase.state
  if (isInteractionTurnStatus(outcome)) return outcome
  if (phase.name === "created") return "created"
  if (phase.name === "listening") return "listening"
  if (phase.name === "resolution") return "resolving"
  if (phase.name === "clarification") return "needs_clarification"
  if (phase.name === "confirmation") return "awaiting_confirmation"
  if (phase.name === "validation") return "validating"
  if (phase.name === "execution") return "executing"
  if (phase.name === "verification") return "verifying"
  if (phase.name === "cancelled") return "cancelled"
  if (phase.name === "superseded") return "superseded"
  if (phase.name === "expired") return "expired"
  return undefined
}

function isInteractionTurnStatus(value: unknown): value is InteractionTurnStatus {
  return (
    typeof value === "string" &&
    interactionTurnStatuses.includes(value as InteractionTurnStatus)
  )
}

const interactionTurnStatuses: readonly InteractionTurnStatus[] = [
  "created",
  "listening",
  "resolving",
  "needs_clarification",
  "awaiting_confirmation",
  "ready",
  "validating",
  "executing",
  "verifying",
  "committed",
  "unverified",
  "pending",
  "noop",
  "rejected",
  "failed",
  "cancelled",
  "superseded",
  "expired",
]
