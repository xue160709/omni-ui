import { describe, expect, it } from "vitest"
import { createInteractionSnapshot, measureContext, type InteractionSnapshot } from "@xue160709/omni-ui-core/advanced"
import { buildTurnContext, detectProposalAmbiguity, validateProposalCandidate } from "../src/ai-bridge/internal"

const action = "work.archive"
function fixture(n: number, actions = [action]) {
  const snap: InteractionSnapshot = createInteractionSnapshot({
    stateVersion:1,
    actionSpecs: Object.fromEntries(actions.map(id => [id, {
      id, attachTo:{role:"row"}, executeScope:"object", risk:"medium",
      modelCallable:true, title:id, execute:()=>({status:"changed"}),
    }])),
    visibleObjects:Array.from({length:n}, (_,i) => ({
      id:"row."+i, label:i===n-1?"提交月报":"计划"+(i+1),
      parent:"list", role:"row", type:"composite",
      state:{disabled:i===2,index:i+1,note:"private"},
    })),
  })
  return snap
}
describe("projection is a budget, not the resolver", () => {
  it("never uses a requested destination rank to project, select or approve the first row", () => {
    const action = "work.move"
    const snap = fixture(12, [action])
    snap.visibleObjects[0].label = "第一位"
    snap.visibleObjects[1].label = "日报"
    snap.unifiedFocus.selectedObjectIds = ["row.1"]
    for (const text of ["请把日报排到第一位","把这个放在第一位","排到第一位","把第2条移到第1位","把第二个排到第一位"]) {
      const built = buildTurnContext(snap,text,{},"turn")
      const ambiguous = (targetId:string) => detectProposalAmbiguity({built,utterance:text,action,targetId,spec:snap.actionSpecs[action]}).ambiguous
      expect(built.context.targets.map(t=>t.id), text).toEqual(["row.1"])
      expect(validateProposalCandidate({action,selector:{kind:"ordinal",index:1}},built).ok, text).toBe(false)
      expect(ambiguous("row.0"), text).toBe(true)
      expect(ambiguous("row.1"), text).toBe(false)
    }
    for (const text of ["把其他目标排到第一位","把第2条移到第0位","把第2条移到第一位再删除第3条"]) {
      const built = buildTurnContext(snap,text,{},"turn")
      expect(detectProposalAmbiguity({built,utterance:text,action,targetId:"row.1",spec:snap.actionSpecs[action]}).ambiguous, text).toBe(true)
    }
  })
  it("keeps peers but only the relevant action for descriptive references, and never guesses focus", () => {
    const snap = fixture(4,["work.switch","work.pin",action])
    snap.visibleObjects.forEach((obj, i) => {
      obj.label = ["早会","日报","周报","周报"][i]
      obj.state = {index:i+1}
    })
    snap.unifiedFocus.selectedObjectIds = ["row.0"]
    const options = {actionTerms:{[action]:["收起来","归档","archive"]},budget:{maxBytes:1200}}
    for (const utterance of ["收起来之前写报告的那一条","把上周记录的那一项归档","archive the one we discussed"]) {
      const built = buildTurnContext(snap,utterance,options,"turn")
      expect(built.context.targets.map(t=>t.label)).toEqual(["早会","日报","周报"])
      expect(built.context.targets.every(t=>t.actions.length===1 && t.actions[0]===action)).toBe(true)
      expect(built.context.omittedActionCount).toBe(2)
      expect(built.context.omittedTargetCount).toBe(1)
      expect(measureContext(built.context).fits).toBe(true)
      expect(detectProposalAmbiguity({built,utterance,action,targetId:"row.0",spec:snap.actionSpecs[action]}).ambiguous).toBe(true)
    }
    for (const text of ["归档这个","把选中的那条归档"]) {
      const built = buildTurnContext(snap,text,options,"turn")
      expect(built.context.targets.map(t=>t.label)).toEqual(["早会"])
    }
  })
  it("does not concatenate adjacent lists or use ranking to disambiguate their ordinals", () => {
    const snap = fixture(8)
    snap.visibleObjects.forEach((obj,i) => {
      obj.parent = i < 4 ? "A" : "B"
      obj.state = {}
    })
    const utterance = "归档第2条"
    const built = buildTurnContext(snap,utterance,{},"turn")
    expect(built.context.targets.map(t=>t.id)).toEqual(["row.1","row.5"])
    expect(validateProposalCandidate({action,selector:{kind:"ordinal",index:2}},built).ok).toBe(false)
    expect(detectProposalAmbiguity({built,utterance,action,targetId:"row.1",spec:snap.actionSpecs[action]}).ambiguous).toBe(true)
  })
  it("keeps the thousandth name and twentieth ordinal without exposing the row list", () => {
    const snap = fixture(1000)
    const named = buildTurnContext(snap,"归档提交月报",{},"turn")
    expect(named.context.targets.map(t=>t.id)).toEqual(["row.999"])
    expect(named.context.omittedTargetCount).toBe(998)
    expect(measureContext(named.context).bytes).toBeLessThan(600)
    expect(JSON.stringify(named.context)).not.toContain("private")
    const result = validateProposalCandidate({action,selector:{kind:"query",text:"提交月报"}},named)
    expect(result).toMatchObject({ok:true,proposal:{target:"row.999"}})
    const byOrder = buildTurnContext(snap,"归档第20条",{},"turn")
    expect(byOrder.context.targets.map(t=>t.id)).toEqual(["row.19"])
    expect(validateProposalCandidate({action,selector:{kind:"ordinal",index:20}},byOrder)).toMatchObject({ok:true,proposal:{target:"row.19"}})
    expect(validateProposalCandidate({action,selector:{kind:"ordinal",index:3}},byOrder).ok).toBe(false)
  })
  it("does not send a misleading partial selection even after budget trimming", () => {
    const snap = fixture(1000)
    snap.unifiedFocus.selectedObjectIds = snap.visibleObjects.map(x=>x.id)
    const {context} = buildTurnContext(snap,"全部归档",{},"turn")
    expect(context.selectedCount).toBe(999)
    expect(context.targets).toEqual([])
    expect(context.focus.selectedTargetIds).toEqual([])
    expect(measureContext(context).fits).toBe(true)
  })
  it("narrows a large action table to whole relevant, allowed actions", () => {
    const ids = Array.from({length:50}, (_,i)=>"work."+i)
    const snap = fixture(1,ids)
    const built = buildTurnContext(snap,"添加标签",{actionTerms:{"work.49":["添加标签"]}},"turn")
    expect(built.context.actions.map(a=>a.id)).toContain("work.49")
    expect(built.context.omittedActionCount).toBeGreaterThan(0)
    expect(built.context.actions.every(a=>a.requiresConfirmation)).toBe(true)
    expect(built.exposedTargetsById.get("row.0")?.actions).toEqual(expect.arrayContaining(built.context.actions.map(a=>a.id)))
    expect(measureContext(built.context).fits).toBe(true)
  })
  it("finds the only relevant action outside the first rows, including when another row has focus", () => {
    const snap = fixture(50)
    snap.unifiedFocus.selectedObjectIds = ["row.0"]
    snap.actionSpecs["toolbar.preferences"] = {
      id:"toolbar.preferences", title:"偏好", risk:"low", executeScope:"object", modelCallable:true,
      attachTo:{id:"toolbar"}, execute:()=>({status:"changed"}),
    }
    snap.visibleObjects.push({id:"toolbar",type:"container",role:"toolbar",actions:["toolbar.preferences"]})
    const built = buildTurnContext(snap,"打开设置",{actionTerms:{"toolbar.preferences":["打开设置"]}},"turn")
    expect(built.context.targets.map(t=>t.id)).toEqual(["toolbar"])
    expect(built.context.actions.map(a=>a.id)).toEqual(["toolbar.preferences"])
  })
  it("keeps unavailable ordinal and name misses out of the generic fallback", () => {
    const snap = fixture(50)
    for (const text of ["归档计划3","归档第3条","归档第99条"]) {
      expect(buildTurnContext(snap,text,{},"turn").context.targets).toEqual([])
    }
    const shown = buildTurnContext(snap,"归档提交月报",{},"turn")
    expect(validateProposalCandidate({action,selector:{kind:"ordinal",index:50}},shown).ok).toBe(false)
  })
})
