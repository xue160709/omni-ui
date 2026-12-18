import type {
  ActionExecutionResult,
  ActionPostcondition,
  ActionPostconditionContext,
  InteractionObject,
  InteractionSnapshot,
  VerificationResult,
} from "./types"
import type { CommandEnvelope, DispatchResult } from "./command"

export type VerifyCommandOptions = {
  command: CommandEnvelope
  before: InteractionSnapshot
  after: InteractionSnapshot
  targetBefore: InteractionObject
  execution?: ActionExecutionResult
  postcondition?: ActionPostcondition
}

export type WaitForCommandPostconditionOptions = Omit<VerifyCommandOptions, "after"> & {
  getSnapshot: () => InteractionSnapshot
  timeoutMs?: number
  intervalMs?: number
}

export async function verifyCommandPostcondition(
  options: VerifyCommandOptions
): Promise<VerificationResult> {
  if (!options.postcondition) return { ok: true }

  const targetAfter = options.after.visibleObjects.find(
    (object) => object.id === options.command.targetId
  )
  const context: ActionPostconditionContext = {
    command: options.command,
    before: options.before,
    after: options.after,
    targetBefore: options.targetBefore,
    targetAfter,
    execution: options.execution,
  }

  try {
    return normalizeVerificationResult(await options.postcondition(context))
  } catch (error) {
    return {
      ok: false,
      code: "verification_failed",
      reason: error instanceof Error ? error.message : "Postcondition threw an error.",
    }
  }
}

export async function waitForCommandPostcondition(
  options: WaitForCommandPostconditionOptions
): Promise<VerificationResult> {
  const timeoutMs = Math.max(0, options.timeoutMs ?? 0)
  const intervalMs = Math.max(0, options.intervalMs ?? 16)
  const startedAt = Date.now()
  while (true) {
    const result = await verifyCommandPostcondition({
      ...options,
      after: options.getSnapshot(),
    })
    const remaining = timeoutMs - (Date.now() - startedAt)
    if (result.ok || !Number.isFinite(remaining) || remaining <= 0) return result
    // Read once more after the last wait, even if the event loop woke at the deadline.
    await sleep(Math.min(intervalMs, remaining))
  }
}

export function normalizeVerificationResult(
  result: boolean | VerificationResult
): VerificationResult {
  if (typeof result === "boolean") {
    return result
      ? { ok: true }
      : { ok: false, code: "verification_failed", reason: "Postcondition returned false." }
  }
  return result
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function applyVerificationToDispatchResult(
  result: DispatchResult,
  verification: VerificationResult
): DispatchResult {
  if (verification.ok) {
    return {
      ...result,
      verification,
      status: result.status === "unverified" ? "committed" : result.status,
    }
  }

  return {
    ...result,
    ok: false,
    status: "failed",
    verification,
    error: {
      code: verification.code ?? "verification_failed",
      message: verification.reason,
    },
  }
}
