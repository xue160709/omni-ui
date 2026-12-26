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
  signal?: AbortSignal
  before: InteractionSnapshot
  after: InteractionSnapshot
  targetBefore: InteractionObject
  execution?: ActionExecutionResult
  postcondition?: ActionPostcondition
}

export type WaitForCommandPostconditionOptions = Omit<VerifyCommandOptions, "after" | "signal"> & {
  /** Read the current in-memory snapshot synchronously. Do asynchronous work in postcondition. */
  getSnapshot: () => InteractionSnapshot
  timeoutMs?: number
  intervalMs?: number
}

export async function verifyCommandPostcondition(
  options: VerifyCommandOptions
): Promise<VerificationResult> {
  if (!options.postcondition) return { ok: true }

  try {
    const targetAfter = options.after.visibleObjects.find(
      (object) => object.id === options.command.targetId
    )
    const context: ActionPostconditionContext = {
      command: options.command,
      signal: options.signal,
      before: options.before,
      after: options.after,
      targetBefore: options.targetBefore,
      targetAfter,
      execution: options.execution,
    }
    return normalizeVerificationResult(await options.postcondition(context))
  } catch {
    return {
      ok: false,
      code: "verification_failed",
      reason: "Postcondition could not be verified.",
    }
  }
}

export async function waitForCommandPostcondition(
  options: WaitForCommandPostconditionOptions
): Promise<VerificationResult> {
  if (!options.postcondition) return { ok: true }
  const timeoutMs = options.timeoutMs ?? 0
  const intervalMs = options.intervalMs ?? 16
  if (![timeoutMs, intervalMs].every(ms => Number.isFinite(ms) && ms >= 0 && ms <= 2_147_483_647))
    return { ok: false, code: "verification_failed", reason: "Invalid verification timing." }
  const deadline = Date.now() + timeoutMs
  while (true) {
    let after: InteractionSnapshot
    try {
      after = options.getSnapshot()
    } catch {
      // Execution already returned. A missing observer is not a failed write.
      return { ok: false, code: "verification_unavailable", reason: "Result unavailable. Check the original operation." }
    }
    if (!timeoutMs) return verifyCommandPostcondition({ ...options, after })
    // Only race the read-back. A timeout says nothing about whether the write happened.
    const observer = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<VerificationResult>(resolve => {
      timer = setTimeout(() => {
        resolve({ ok: false, code: "verification_timeout", reason: "Result not verified before the deadline." })
        observer.abort()
      }, Math.max(0, deadline - Date.now()))
    })
    let result: VerificationResult
    try {
      result = await Promise.race([verifyCommandPostcondition({ ...options, after, signal: observer.signal }), expired])
    } finally {
      clearTimeout(timer)
    }
    const remaining = deadline - Date.now()
    if (result.ok || result.code === "verification_timeout" || remaining <= 0) return result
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
  if (result?.ok === true) return typeof result.reason === "string" ? { ok: true, reason: result.reason } : { ok: true }
  if (result?.ok === false && typeof result.reason === "string")
    return { ok: false, reason: result.reason, ...(typeof result.code === "string" ? { code: result.code } : {}) }
  return { ok: false, code: "verification_failed", reason: "Invalid postcondition result." }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function applyVerificationToDispatchResult(
  result: DispatchResult,
  verification: VerificationResult
): DispatchResult {
  if (verification.ok === true) {
    return {
      ...result,
      verification,
      status: result.status === "unverified" ? "committed" : result.status,
    }
  }

  return {
    ...result,
    ok: false,
    status: verification.code === "verification_timeout" || verification.code === "verification_unavailable"
      ? "unverified" : "failed",
    verification,
    error: {
      code: verification.code ?? "verification_failed",
      message: verification.reason,
    },
  }
}
