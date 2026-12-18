import { createDecisionBinding, deepFreeze, stableStringify, type CommandEnvelope, type DecisionBinding, type DispatchPhaseEvent, type DispatchResult } from "./command"
import { dispatchCommand, validateBeforeExecution, validateCommand, type DispatchCommandOptions } from "./dispatcher"

export type BatchMode = "atomic" | "best_effort"

export type BatchCommandEnvelope = {
  batchId: string
  turnId: string
  mode: BatchMode
  commands: CommandEnvelope[]
  binding: DecisionBinding
}

export type BatchDispatchStatus = "committed" | "partial" | "rejected" | "failed"

export type BatchDispatchResult = {
  ok: boolean
  status: BatchDispatchStatus
  batchId: string
  turnId: string
  items: DispatchResult[]
}

export interface ActionTransactionAdapter {
  canHandle(commands: CommandEnvelope[]): boolean
  executeAtomic(commands: CommandEnvelope[]): Promise<BatchDispatchResult>
}

export function buildBatchCommandEnvelope(input: {
  batchId: string
  turnId: string
  mode: BatchMode
  commands: CommandEnvelope[]
}): BatchCommandEnvelope {
  const canonical = stableStringify({
    batchId: input.batchId,
    turnId: input.turnId,
    mode: input.mode,
    commands: input.commands.map(command => [command.commandId, command.decisionBinding.canonical]),
  })

  return deepFreeze({
    ...input,
    commands: [...input.commands],
    binding: {
      canonical,
      fingerprint: createDecisionBinding({
        turnId: input.turnId,
        kind: "domain",
        targetId: input.batchId,
        actionIdOrPrimitive: "batch",
        params: { canonical },
        anchor: input.commands[0]?.anchor ?? {
          stateVersion: 0,
          contextHash: "empty",
          focusRevision: 0,
        },
      }).fingerprint,
    },
  })
}

export async function dispatchBatchCommands(
  snapshot: Parameters<typeof validateCommand>[0],
  batch: BatchCommandEnvelope,
  options: DispatchCommandOptions & {
    transaction?: ActionTransactionAdapter
    onCommandPhase?: (command: CommandEnvelope, phase: DispatchPhaseEvent) => void
  } = {}
): Promise<BatchDispatchResult> {
  const preflight: DispatchResult[] = []
  const expected = buildBatchCommandEnvelope({
    batchId: batch.batchId, turnId: batch.turnId, mode: batch.mode, commands: batch.commands,
  })
  if (!batch.commands.length || (batch.mode !== "atomic" && batch.mode !== "best_effort") ||
      expected.binding.canonical !== batch.binding?.canonical ||
      expected.binding.fingerprint !== batch.binding?.fingerprint ||
      new Set(batch.commands.map(item => item.commandId)).size !== batch.commands.length) {
    return {
      ok: false, status: "rejected", batchId: batch.batchId, turnId: batch.turnId,
      items: batch.commands.map(command => ({
        ok: false, status: "rejected", commandId: command.commandId, turnId: command.turnId,
        error: { code: "invalid_binding", message: "Batch contents do not match the original decision." },
      })),
    }
  }
  batch = expected

  for (const command of batch.commands) {
    const validation = await validateCommand(snapshot, command, options)
    if (!validation.ok) {
      const reason = validation.code === "confirmation_required"
        ? "整批未执行。请单独提交并确认需要授权的操作。"
        : validation.reason
      preflight.push({
        ok: false,
        status: "rejected",
        commandId: command.commandId,
        turnId: command.turnId,
        targetId: command.targetId,
        actionId: command.kind === "domain" ? command.actionId : undefined,
        primitiveAction: command.kind === "primitive" ? command.primitiveAction : undefined,
        validation: { ...validation, reason },
        error: {
          code: validation.code ?? "rejected",
          message: reason,
        },
      })
    }
  }

  if (!preflight.length) {
    for (const command of batch.commands) {
      if (options.signal?.aborted) {
        preflight.push({
          ok: false, status: "cancelled", commandId: command.commandId, turnId: command.turnId,
          error: { code: "dispatch_cancelled", message: "Batch cancelled during preflight." },
        })
        continue
      }
      const entity = snapshot.visibleObjects.find(o => o.id === command.targetId)?.entity
      const resource = entity ? JSON.stringify([entity.type, entity.id]) : command.targetId
      if (command.kind === "domain" && options.operations?.locked(resource)) {
        preflight.push({
          ok: false, status: "rejected", commandId: command.commandId, turnId: command.turnId,
          error: { code: "conflict_locked", message: "A previous request on this entity is still unresolved." },
        })
        continue
      }
      const validation = validateBeforeExecution(snapshot, command, options)
      if (!validation.ok) {
        preflight.push({
          ok: false, status: "rejected", commandId: command.commandId, turnId: command.turnId,
          validation, error: { code: validation.code ?? "rejected", message: validation.reason },
        })
      }
    }
  }

  if (preflight.length > 0) {
    return {
      ok: false,
      status: "rejected",
      batchId: batch.batchId,
      turnId: batch.turnId,
      items: preflight,
    }
  }

  if (batch.mode === "atomic") {
    if (!options.transaction?.canHandle(batch.commands)) {
      return {
        ok: false,
        status: "rejected",
        batchId: batch.batchId,
        turnId: batch.turnId,
        items: batch.commands.map((command) => ({
          ok: false,
          status: "rejected",
          commandId: command.commandId,
          turnId: command.turnId,
          targetId: command.targetId,
          actionId: command.kind === "domain" ? command.actionId : undefined,
          primitiveAction: command.kind === "primitive" ? command.primitiveAction : undefined,
          error: {
            code: "atomic_not_supported",
            message: "Atomic batch execution requires a transaction adapter.",
          },
        })),
      }
    }

    if (options.signal?.aborted) return { ok: false, status: "rejected", batchId: batch.batchId, turnId: batch.turnId, items: [] }
    return options.transaction.executeAtomic(batch.commands)
  }

  const items: DispatchResult[] = []
  for (const command of batch.commands) {
    items.push(await dispatchCommand(snapshot, command, {
      ...options,
      onPhase: phase => {
        options.onCommandPhase?.(command, phase)
        options.onPhase?.(phase)
      },
    }))
  }

  const ok = items.every((item) => item.ok)
  return {
    ok,
    status: ok ? "committed" : "partial",
    batchId: batch.batchId,
    turnId: batch.turnId,
    items,
  }
}
