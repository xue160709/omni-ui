import type { ActionExecutionResult } from "./types"

export type OperationStatus = "in_flight" | "running" | "reconciling" |
  "succeeded" | "cancelled" | "failed" | "no_change" | "partial"

export interface OperationRecord {
  requestId: string
  commandId: string
  turnId: string
  actionId: string
  resource: string
  status: OperationStatus
  operationId?: string
  effectId?: string
  /** Field version assigned by this write, independent of receipt sequence. */
  fieldVersion?: string | number
  cancelRequestedAt?: number
  version: number
}

export type OperationReceipt = Pick<OperationRecord, "version" | "status" | "effectId" | "operationId" | "fieldVersion">
export type InteractionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">
export interface OperationOptions {
  /** A stable tenant, principal and workspace combination. Never reuse across accounts. */
  scope: string
  storage?: InteractionStorage
  /** Query interval while a watcher is attached. Zero uses only push/manual receipts. */
  pollMs?: number
  query?: (operation: Readonly<OperationRecord>) => Promise<OperationReceipt>
  cancel?: (operation: Readonly<OperationRecord>) => Promise<OperationReceipt | void>
  onStorageError?: (error: unknown) => void
}

export function interactionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
}

const active = new Set<OperationStatus>(["in_flight", "running", "reconciling"])
const known = new Set([...active, "succeeded", "cancelled", "failed", "no_change", "partial"])

function validRecord(row: OperationRecord) {
  return row && known.has(row.status) && Number.isSafeInteger(row.version) &&
    [row.requestId, row.commandId, row.turnId, row.actionId, row.resource].every(x => typeof x === "string" && x)
}

/** Application-owned. Storage refresh cannot replace a server-side atomic lock. */
export class OperationLedger {
  private readonly records = new Map<string, Readonly<OperationRecord>>()
  private readonly terminal = new Map<string, Readonly<OperationRecord>>()
  private readonly listeners = new Set<() => void>()
  private readonly key: string
  private readonly cancelling = new Set<string>()
  private readonly querying = new Set<string>()
  private readonly arbitration = new Set<string>()
  constructor(private readonly options: OperationOptions) {
    if (!options.scope.trim()) throw new Error("Operation scope is required")
    this.key = "omni.operations.v1." + options.scope
    for (const row of this.storedRows(this.key + ".terminal").slice(-100)) {
      if (!active.has(row.status)) this.terminal.set(row.requestId, Object.freeze(row))
    }
    for (const row of this.storedRows(this.key)) {
      if (active.has(row.status) && !this.terminal.has(row.requestId)) {
        this.records.set(row.requestId, Object.freeze({ ...row, status: "reconciling" }))
      }
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  get = (requestId: string) => this.records.get(requestId)
  settledReceipt = (requestId: string) => this.terminal.get(requestId)
  list = () => Array.from(this.records.values())
  pending = () => this.list().filter(op => active.has(op.status))
  locked = (resource: string) => this.pending().some(op => op.resource === resource)

  private storedRows(key: string): OperationRecord[] {
    try {
      const rows = JSON.parse(this.options.storage?.getItem(key) ?? "[]")
      return Array.isArray(rows) ? rows.filter(validRecord) : []
    } catch (error) { this.options.onStorageError?.(error); return [] }
  }

  private save(row: OperationRecord) {
    this.records.set(row.requestId, Object.freeze(row))
    const settled = this.list().filter(op => !active.has(op.status))
    for (const old of settled.slice(0, -100)) this.records.delete(old.requestId)
    try {
      const terminalKey = this.key + ".terminal"
      for (const saved of this.storedRows(terminalKey)) {
        if (!active.has(saved.status)) this.terminal.set(saved.requestId, Object.freeze(saved))
      }
      if (!active.has(row.status)) this.terminal.set(row.requestId, row)
      else this.terminal.delete(row.requestId)
      for (const key of [...this.terminal.keys()].slice(0, -100)) this.terminal.delete(key)
      if (this.options.storage) {
        // Merge only the changed request. An older view must not resurrect a sibling's settled work.
        const pending = this.storedRows(this.key).filter(op => active.has(op.status) &&
          op.requestId !== row.requestId && !this.terminal.has(op.requestId))
        if (active.has(row.status)) pending.push(row)
        // Under quota pressure, preserve outstanding work before optional history.
        this.options.storage.setItem(this.key, JSON.stringify(pending))
        this.options.storage.setItem(terminalKey, JSON.stringify([...this.terminal.values()]))
      }
    } catch (error) { this.options.onStorageError?.(error) }
    for (const listener of this.listeners) {
      try { listener() } catch { /* Observers cannot change execution outcomes. */ }
    }
    return row
  }

  begin(input: Pick<OperationRecord, "commandId" | "turnId" | "actionId" | "resource">) {
    if (this.locked(input.resource) || this.storedRows(this.key).some(op =>
      active.has(op.status) && op.resource === input.resource)) return undefined
    return this.save({ ...input, requestId: interactionId(), status: "in_flight", version: -1 })
  }

  // Only adapter receipts own the version sequence. Local timeouts and cancellation requests do not.
  receive(requestId: string, receipt: OperationReceipt) {
    return this.applyReceipt(requestId, receipt)
  }

  private applyReceipt(requestId: string, receipt: OperationReceipt, queried?: Readonly<OperationRecord>) {
    const op = this.get(requestId)
    if (this.arbitration.has(requestId) && queried !== op) return false
    // A fresh authoritative query may reaffirm the last settled version.
    // Pushes and stale queries never get this exception.
    const reconfirmed = op && queried === op && op.status === "reconciling" &&
      !active.has(receipt.status) && receipt.version === op.version
    if (!op || !known.has(receipt.status) || receipt.status === "in_flight" ||
        !Number.isSafeInteger(receipt.version) || (receipt.version <= op.version && !reconfirmed) ||
        (op.operationId && receipt.operationId && op.operationId !== receipt.operationId)) return false
    if (!active.has(op.status)) {
      if (!queried && this.options.query && !active.has(receipt.status) && op.status !== receipt.status) {
        // A contradictory push must be arbitrated by the authoritative query endpoint.
        this.arbitration.add(requestId)
        this.save({ ...op, status: "reconciling" })
        void this.query(requestId)
      }
      return false
    }
    this.arbitration.delete(requestId)
    this.save({ ...op, version: receipt.version, status: receipt.status, fieldVersion: receipt.fieldVersion,
      operationId: receipt.operationId ?? op.operationId, effectId: receipt.effectId ?? op.effectId })
    return true
  }

  finish(requestId: string, result: ActionExecutionResult) {
    const op = this.get(requestId)
    if (!op || !active.has(op.status)) return
    if (result.status === "pending") {
      if (op.operationId && op.operationId !== result.operationId) return this.uncertain(requestId)
      this.save({ ...op, status: "running", operationId: result.operationId })
      if (op.cancelRequestedAt !== undefined) void this.cancel(requestId)
      return
    }
    if (result.status === "unverified") return this.uncertain(requestId)
    const status = result.status === "changed" ? "succeeded" :
      result.status === "noop" || result.status === "unchanged" ? "no_change" : "failed"
    this.save({ ...op, status, effectId: result.status === "changed" ? result.effectId : undefined })
  }

  uncertain(requestId: string) {
    const op = this.get(requestId)
    if (op && active.has(op.status) && op.status !== "reconciling") this.save({ ...op, status: "reconciling" })
  }

  async cancel(requestId: string): Promise<Readonly<OperationRecord> | undefined> {
    const current = this.get(requestId)
    if (!current || !active.has(current.status) || this.cancelling.has(requestId)) return current
    this.cancelling.add(requestId)
    const op = current.cancelRequestedAt !== undefined ? current :
      this.save({ ...current, cancelRequestedAt: Date.now() })
    try {
      const receipt = await this.options.cancel?.(op)
      if (receipt) this.receive(requestId, receipt)
    } catch { this.uncertain(requestId) }
    finally { this.cancelling.delete(requestId) }
    // The server id may have arrived while the cancellation was in flight.
    if (!op.operationId && this.get(requestId)?.operationId && this.options.cancel) return this.cancel(requestId)
    return this.query(requestId)
  }

  async query(requestId: string) {
    const op = this.get(requestId)
    if (!op || !active.has(op.status) || !this.options.query || this.querying.has(requestId)) return op
    this.querying.add(requestId)
    try {
      this.applyReceipt(requestId, await this.options.query(op), op)
    } catch { if (op === this.get(requestId)) this.uncertain(requestId) }
    finally {
      this.querying.delete(requestId)
      // A conflict may have started during a previous poll, even with polling disabled.
      const current = this.get(requestId)
      if (current !== op && this.arbitration.has(requestId)) void this.query(requestId)
    }
    return this.get(requestId)
  }

  /** One subscription per mounted host. Never resubmit a business command during recovery. */
  watch() {
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const interval = this.options.pollMs ?? 2500
    const schedule = () => {
      if (disposed || timer !== undefined || !this.options.query || interval <= 0 ||
          !this.pending().some(op => op.status !== "in_flight")) return
      timer = setTimeout(async () => {
        await Promise.all(this.pending().filter(op => op.status !== "in_flight").map(op => this.query(op.requestId)))
        timer = undefined
        schedule()
      }, Math.max(interval, 100))
    }
    const unsubscribe = this.subscribe(schedule)
    schedule()
    return () => { disposed = true; unsubscribe(); clearTimeout(timer) }
  }

  async recover() {
    await Promise.all(this.pending().map(op => this.query(op.requestId)))
    return this.pending()
  }
}
