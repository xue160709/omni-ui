import { describe, expect, it, vi } from "vitest"
import {
  fitContext, measureContext, parseSelector, resolveSelector, selectionMatches, selectionSession,
  type SelectionView,
} from "../src"

function view(): SelectionView {
  return {
    scope: "account/window/tasks/filter", revision: 5, complete: true, selectedIds: [999],
    rows: Array.from({length: 1000}, (_, i) => ({ id: i, version: 1, label: i === 999 ? "月报" : "任务"+i })),
  }
}
describe("local selectors", () => {
  it("resolves tail, ordinal and selected against the complete presentation, not a model sample", () => {
    const v = view()
    const rows = v.rows.map((row,i) => ({ ...row, disabled: i === 3 }))
    for (const selector of [{kind:"selected"}, {kind:"query",text:"月报"}]) {
      expect(resolveSelector(v, selector)).toMatchObject({status:"resolved",proof:{members:[{id:999}]}})
    }
    expect(resolveSelector({...v,rows},{kind:"ordinal",index:20})).toMatchObject({proof:{members:[{id:19}]}})
    expect(resolveSelector({...v,rows},{kind:"ordinal",index:4}).status).toBe("unavailable")
    expect(resolveSelector({...v,rows},{kind:"all"}).status).toBe("unavailable")
    expect(resolveSelector({...v,complete:false},{kind:"all"}).status).toBe("incomplete")
    expect(resolveSelector({...v,complete:false},{kind:"query",text:"月报"}).status).toBe("incomplete")
    expect(resolveSelector({...v,selectedIds:[1000]}, {kind:"selected"}).status).toBe("incomplete")
    expect(resolveSelector({...v,rows:[...rows,{id:1000,label:"月报",version:2}]},{kind:"query",text:"月报"}).status).toBe("ambiguous")
    expect(resolveSelector(v,{kind:"query",text:"月"}).status).toBe("missing")
    expect(resolveSelector({...v,rows:[...rows,rows[0]]},{kind:"all"}).status).toBe("invalid")
  })
  it("rejects extra, inherited, malformed and executable fields", () => {
    for (const x of [null, [], {kind:"all",approve:true},{kind:"selected",id:"a"},Object.create({kind:"selected"}),
      {kind:"ordinal",index:0},{kind:"query",text:" "},{kind:"ordinal",index:1.1},
      {get kind(){throw Error("getter should never run")}}]) expect(parseSelector(x)).toBeUndefined()
  })
  it("checks versions, order, membership, scope and generation even if count is unchanged", () => {
    const v = view()
    const a = resolveSelector(v,{kind:"all"})
    if(a.status!=="resolved") throw Error(a.status)
    expect(selectionMatches(a.proof, v)).toBe(true)
    for (const next of [{scope:"new window"},{revision:6},{rows:[...v.rows].reverse()},
      {rows:[...v.rows.slice(1),{id:1001,version:1}]},{rows:[{id:0,version:2},...v.rows.slice(1)]}])
      expect(selectionMatches(a.proof, {...v,...next})).toBe(false)
  })
  it("captures before inference, authorizes twice, requires a single local approval and detaches late receipts", async () => {
    let current = view()
    const authorize = vi.fn(() => true)
    const commit = vi.fn(async (_action,proof,requestId) => {
      expect(selectionMatches(proof,current)).toBe(true)
      return {requestId,committed:true}
    })
    const api = selectionSession({read:()=>current, authorize, commit})
    const turn = api.begin()
    current = {...current, revision:6}
    expect((await turn.propose("archive",{kind:"all"})).status).toBe("stale")
    const pending = await api.begin().propose("archive",{kind:"all"})
    if(pending.status!=="needs_confirmation") throw Error(pending.status)
    expect(pending.preview).toEqual({action:"archive",count:1000,selector:{kind:"all"}})
    expect(Object.isFrozen(pending.proof.members[0])).toBe(true)
    expect(commit).not.toHaveBeenCalled()
    current = {...current,rows:[...current.rows.slice(1),{id:1001,version:1}]}
    expect((await pending.approve()).status).toBe("stale")
    const good = await api.begin().propose("archive",{kind:"selected"})
    if(good.status!=="needs_confirmation") throw Error(good.status)
    const outcomes = await Promise.all([good.approve(),good.approve()])
    expect(outcomes.map(x=>x.status)).toEqual(["changed","stale"])
    expect(commit).toHaveBeenCalledOnce()
    expect(authorize).toHaveBeenCalledTimes(3)
    commit.mockImplementationOnce(async (_, __, requestId) => {
      api.begin()
      return { requestId, committed:true }
    })
    const late = await api.begin().propose("archive",{kind:"selected"})
    if(late.status!=="needs_confirmation") throw Error(late.status)
    expect((await late.approve()).status).toBe("detached")
  })
  it("rechecks the scope after async authorization, cancellation and expiration", async () => {
    const commit = vi.fn()
    let v = view()
    const authorize = vi.fn(async () => true)
    const api = selectionSession({read:()=>v,commit,authorize})
    for (const mode of ["changed","denied","cancel","expiry"]) {
      const turn = api.begin()
      const pending = await turn.propose("archive",{kind:"selected"})
      if(pending.status!=="needs_confirmation") throw Error(pending.status)
      if(mode==="denied") authorize.mockResolvedValueOnce(false)
      const result = pending.approve()
      if(mode==="changed") v = {...v,scope:"new"}
      if(mode==="cancel") turn.cancel()
      if(mode==="expiry") vi.spyOn(Date,"now").mockReturnValue(Date.now()+30001)
      try { expect((await result).status).toBe(mode==="denied"?"denied":"stale") }
      finally { vi.restoreAllMocks() }
    }
    expect(commit).not.toHaveBeenCalled()
  })
  it.each([1, 2])("settles a stalled authorization at gate %i on cancel, replacement or the original deadline", async gate => {
    vi.useFakeTimers()
    try {
      for (const end of ["cancel", "replace", "expire"] as const) {
        const frozen = view()
        const commit = vi.fn(async (_a, _p, requestId) => ({ requestId, committed: true }))
        let calls = 0
        let signal: AbortSignal | undefined
        let allow!: (ok: boolean) => void
        const session = selectionSession({
          read: () => frozen, commit,
          authorize: (_a, _p, check) => {
            if (++calls !== gate) return true
            signal = check
            // Simulate a host which never acts on its abort signal.
            return new Promise<boolean>(resolve => { allow = resolve })
          },
        })
        const turn = session.begin()
        const first = turn.propose("archive", {kind:"selected"})
        const pending = gate === 2 ? await first : undefined
        if (pending && pending.status !== "needs_confirmation") throw Error(pending.status)
        if (pending) await vi.advanceTimersByTimeAsync(29_990)
        const result = pending ? pending.approve() : first
        expect(signal?.aborted).toBe(false)
        expect(vi.getTimerCount()).toBe(1)
        if (end === "cancel") turn.cancel()
        if (end === "replace") session.begin()
        if (end === "expire") await vi.advanceTimersByTimeAsync(pending ? 10 : 30_000)
        expect(signal?.aborted).toBe(true)
        expect((await result).status).toBe("stale")
        expect(vi.getTimerCount()).toBe(0)
        const next = session.begin()
        allow(true)
        turn.cancel()
        if (pending) expect((await pending.approve()).status).toBe("stale")
        const ok = await next.propose("archive",{kind:"selected"})
        if (ok.status !== "needs_confirmation") throw Error(ok.status)
        expect(commit).not.toHaveBeenCalled()
        expect((await ok.approve()).status).toBe("changed")
        expect(commit).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
      }
    } finally { vi.useRealTimers() }
  })
  it("ignores an abort rejection and preserves the turn opened by a synchronous abort handler", async () => {
    let next: ReturnType<ReturnType<typeof selectionSession>["begin"]> | undefined
    const api = selectionSession({
      read: view,
      authorize: (_a, _p, signal) => next ? true : new Promise<boolean>((_, reject) => {
        signal?.addEventListener("abort", () => {
          next = api.begin()
          reject(new Error("cancelled lookup"))
        })
      }),
      commit: async () => { throw Error("unexpected commit") },
    })
    const previous = api.begin().propose("archive", {kind:"all"})
    const interrupted = api.begin()
    expect((await previous).status).toBe("stale")
    expect((await interrupted.propose("archive", {kind:"all"})).status).toBe("stale")
    expect((await next?.propose("archive", {kind:"all"}))?.status).toBe("needs_confirmation")
  })
  it("does not turn a submitted operation into an unsent cancellation", async () => {
    let finish!: () => void
    let started!: () => void
    const executing = new Promise<void>(resolve => { started = resolve })
    const api = selectionSession({
      read: view, authorize: () => true,
      commit: (_a, _p, requestId) => new Promise(resolve => {
        finish = () => resolve({requestId, committed:true})
        started()
      }),
    })
    const preview = await api.begin().propose("archive", {kind:"selected"})
    if (preview.status !== "needs_confirmation") throw Error(preview.status)
    const receipt = preview.approve()
    await executing
    api.cancel()
    finish()
    expect(await receipt).toEqual({status:"detached",requestId:expect.any(String)})
  })
  it("never attributes a lost receipt to a new or unreadable scope", async () => {
    for (const mode of ["same", "moved", "closed", "denied"]) {
      let current = view()
      let closed = false
      const commit = vi.fn(async () => {
        if (mode === "moved") current = {...current, scope:"other"}
        closed = mode === "closed"
        throw Error("receipt lost")
      })
      const api = selectionSession({
        read: () => { if (closed) throw Error("closed"); return current },
        authorize: async () => { if (mode === "denied") throw Error("denied"); return true },
        commit,
      })
      const proposal = await api.begin().propose("archive",{kind:"selected"})
      if (mode === "denied") {
        expect(proposal.status).toBe("denied")
        expect(commit).not.toHaveBeenCalled()
        continue
      }
      if (proposal.status !== "needs_confirmation") throw Error(proposal.status)
      expect((await proposal.approve()).status).toBe(mode === "same" ? "unverified" : "detached")
      expect(commit).toHaveBeenCalledOnce()
    }
  })
  it("requires literal true at both authorization gates and consumes denied approvals", async () => {
    const frozen = view()
    const commit = vi.fn(async (_action, _proof, requestId) => ({requestId,committed:true}))
    for (const grant of [{allowed:false}, "false", "true", 1, undefined, null, false, new Error("offline")]) {
      for (const gate of [1, 2]) {
        let calls = 0
        const session = selectionSession({
          read: () => frozen, commit,
          authorize: async () => {
            if (++calls !== gate) return true
            if (grant instanceof Error) throw grant
            // A JavaScript host may violate the TypeScript boolean contract.
            return grant as boolean
          },
        })
        const turn = session.begin()
        const pending = await turn.propose("archive",{kind:"selected"})
        if (gate === 1) expect(pending.status).toBe("denied")
        else {
          if (pending.status !== "needs_confirmation") throw Error(pending.status)
          expect((await pending.approve()).status).toBe("denied")
          expect((await pending.approve()).status).toBe("stale")
        }
        expect((await turn.propose("archive",{kind:"all"})).status).toBe("stale")
        expect(calls).toBe(gate)
      }
    }
    expect(commit).not.toHaveBeenCalled()
  })
  it("budgets serialized bytes and actual tokenizer counts independently", () => {
    const original = {title:"周五"}
    expect(measureContext(original).bytes).toBe(new TextEncoder().encode(JSON.stringify(original)).length)
    expect(fitContext([original,{}],{maxTokens:3})).toEqual({})
    expect(fitContext([original,{}],{maxTokens:3,countTokens:()=>2})).toBe(original)
    expect(fitContext([original,{}],{maxBytes:2,countTokens:()=>2})).toEqual({})
    expect(()=>fitContext([original],{maxTokens:0})).toThrow()
    expect(()=>fitContext([original],{maxBytes:3})).toThrow()
    const chinese = "试".repeat(600)
    expect(measureContext(chinese)).toEqual({bytes:1800, tokens:undefined, fits:false})
    expect(measureContext(chinese,{countTokens:()=>600})).toEqual({bytes:1800, tokens:600, fits:true})
    const escaped = {label:'换行\n"周五"'}
    const tokenizer = vi.fn(() => 7)
    expect(measureContext(escaped,{countTokens:tokenizer}).bytes).toBe(new TextEncoder().encode(JSON.stringify(escaped)).length)
    expect(tokenizer).toHaveBeenCalledWith(JSON.stringify(escaped))
  })
})
