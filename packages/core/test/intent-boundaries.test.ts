import { describe, expect, it } from "vitest"
import {
  adaptLegacyIntentResolver, createConfiguredRuleResolver, createInteractionSnapshot,
  createInteractionTurn, createSnapshotAnchor, createUnifiedFocus, extractOrdinal, hasUnsupportedOrdinal,
  resolveInteractionTurn, resolveUtterance, resolveWithResolvers, ruleResolver, setSemanticFocus,
  createLlmResolver, normalizeLlmOutput, normalizeLlmHypotheses, parseInteractionAssistantModelReply,
  type InteractionSnapshot, type IntentResolver,
} from "../src/advanced"

function tasks(labels = ["开会", "开会"]): InteractionSnapshot {
  return createInteractionSnapshot({
    stateVersion: 1,
    visibleObjects: labels.map((label, i) => ({
      id: "t" + (i + 1), type: "composite", role: "list_item", label,
      entity: { type: "task", id: String(i + 1) }, state: { index: i + 1 },
    })),
    actionSpecs: {
      "task.complete": { id: "task.complete", attachTo: { entityType: "task" }, executeScope: "object" },
      "task.delete": { id: "task.delete", attachTo: { entityType: "task" }, executeScope: "object" },
    },
  })
}

const configured = createConfiguredRuleResolver({
  rules: [{ patterns: ["完成{target}"], target: "entity.task.byLabelOrIndex", actionId: "task.complete" }],
})

function resolve(snapshot: InteractionSnapshot, text: string, resolvers: IntentResolver[]) {
  return resolveInteractionTurn({
    snapshot, contextEpoch: snapshot.contextEpoch,
    turn: createInteractionTurn({
      id: "turn", source: "text", input: { kind: "text", text, receivedAt: 100 },
      anchor: createSnapshotAnchor(snapshot),
    }),
    resolvers: resolvers.map(adaptLegacyIntentResolver),
  })
}

describe("local references and resolver agreement", () => {
  it("does not execute indirect refusals, undo requests or instructions quoted in questions", () => {
    const snapshot = tasks()
    for (const text of [
      "先别把第二个任务删除", "千万不要把第一项删除", "第二个任务不能被删除", "我没让你删除第二项",
      "怎么删除第一个任务", "如何完成第二项", "删除第二个的步骤", "查看第一个是否完成",
      "取消删除第二个", "撤销删除第二项", "第2个已删除", "已完成第二项", "完成第一项，然后删除",
    ]) {
      expect(resolveUtterance(text, snapshot).status, text).not.toBe("resolved")
    }
    expect(resolveUtterance("删除第2个", snapshot)).toMatchObject({ status: "resolved", targetId: "t2" })
  })

  it("distinguishes an indirect refusal or question from an imperative with the same ordinal", async () => {
    const snapshot = tasks()
    const misleading: IntentResolver = {
      id: "archive", kind: "model", resolve: ({ utterance }) => ({
        status: "resolved", utterance, actionId: "task.delete", targetId: "t1", confidence: 0.98,
      }),
    }
    for (const text of [
      "我不想把第一个任务删除", "不需要删除第二项", "我希望你不要把第一项删除", "我不打算删除第一项",
      "我不要把第二项标记为完成", "我不希望删除第一项", "难道我要删除第一项", "删除第一项会有什么后果",
      "请告诉我删除第一项的办法", "刚才删除第一项失败了", "我刚刚删除了第一项", "这是删除第一项的示例",
      "我想知道能否完成第一项", "I don't want to archive Acme", "What happens if I archive Acme",
    ]) {
      expect((await resolve(snapshot, text, [ruleResolver, misleading])).fusion.status, text).not.toBe("ready")
    }
    for (const text of ["请你删除第一项", "帮我把第一项删除", "删除第一个吧"]) {
      expect(resolveUtterance(text, snapshot), text).toMatchObject({ actionId: "task.delete", targetId: "t1" })
    }
  })

  it("does not interpret a qualified subset index as a position in the full list", () => {
    const snapshot = tasks()
    snapshot.visibleObjects[0].state!.completed = true
    for (const text of ["打开第一个未完成的任务", "删除未完成任务中的第一项", "完成第一个未完成的任务", "删除第二季度的报告"]) {
      expect(resolveUtterance(text, snapshot).status, text).not.toBe("resolved")
    }
    expect(configured.resolve({ utterance: "完成第一个未完成的任务", snapshot })).not.toMatchObject({ status: "resolved" })
  })

  it("uses the requested verb even when the target name contains an action", () => {
    const snapshot = tasks(["删除旧文件", "未完成"])
    snapshot.visibleObjects[1].actions?.push("task.open")
    expect(resolveUtterance("完成删除旧文件", snapshot)).toMatchObject({ actionId: "task.complete", targetId: "t1" })
    expect(resolveUtterance("打开未完成", snapshot)).toMatchObject({ actionId: "task.open", targetId: "t2" })
  })

  it("understands explicit requests to restore incomplete status", () => {
    const snapshot = tasks(["预算", "周报"])
    snapshot.visibleObjects[1].actions?.push("task.uncomplete")
    for (const text of ["把第二项恢复为未完成", "把第二项标成未完成", "将周报设置成未完成", "取消完成第二项"]) {
      expect(resolveUtterance(text, snapshot), text).toMatchObject({ actionId: "task.uncomplete", targetId: "t2" })
    }
  })

  it("never chooses a domain action by registration order when two share a verb", () => {
    const snapshot = tasks()
    snapshot.visibleObjects[0].actions?.push("archive.delete")
    expect(resolveUtterance("删除第一项", snapshot)).toMatchObject({ status: "needs_clarification" })
  })

  it("does not choose a primitive toggle when a specific state-setting action is available", () => {
    const snapshot = tasks()
    snapshot.visibleObjects[0].actions = []
    snapshot.visibleObjects[0].primitiveActions = ["toggle", "check", "uncheck"]
    expect(resolveUtterance("完成第一项", snapshot)).toMatchObject({ primitiveAction: "check" })
    expect(resolveUtterance("取消完成第一项", snapshot)).toMatchObject({ primitiveAction: "uncheck" })
  })

  it("enforces original intent and score range on the legacy resolver chain", async () => {
    const snapshot = tasks()
    const resolver: IntentResolver = {
      id: "model", kind: "model", resolve: () => ({
        status: "resolved", utterance: "删除第一项", actionId: "task.delete", targetId: "t1", confidence: 0.98,
      }),
    }
    expect((await resolveWithResolvers({ utterance: "先别把第一项删除", snapshot }, [resolver])).status)
      .not.toBe("resolved")
    expect((await resolveWithResolvers({ utterance: "删除第一项", snapshot }, [{
      ...resolver, resolve: () => ({
        status: "resolved", utterance: "删除第一项", actionId: "task.delete", targetId: "t1", confidence: 98,
      }),
    }])).status).not.toBe("resolved")
  })

  it("keeps quoted action samples and incomplete batches out of executable replies", async () => {
    const json = JSON.stringify({ status: "resolved", targetId: "t1", actionId: "task.delete", confidence: 0.98 })
    const xml = '<invoke name="task.delete"><parameter name="targetId">t1</parameter></invoke>'
    for (const text of [
      "这是一个示例 " + json, json + " 仅供参考", "[" + json + ",", "示例 " + xml,
      "<minimax:tool_call>" + xml + '<invoke name="task.delete">',
      JSON.stringify({ type: "message", actionId: "task.delete", targetId: "t1" }),
    ]) {
      expect(parseInteractionAssistantModelReply(text, "提供例子").type, text).toBe("message")
    }
    const output = await createLlmResolver({ complete: () => "示例 " + json })
      .resolve({ utterance: "提供例子", snapshot: tasks() })
    expect(output).toMatchObject({ status: "unsupported" })
    expect(parseInteractionAssistantModelReply("\x60\x60\x60json\n" + json + "\n\x60\x60\x60", "删除第一项").type)
      .toBe("interaction_action")
  })

  it("keeps all matching configured targets instead of picking the first", async () => {
    const snapshot = tasks()
    expect(configured.resolve({ utterance: "完成开会", snapshot })).toMatchObject({
      status: "needs_clarification", targetCandidates: [{ id: "t1" }, { id: "t2" }],
    })
    expect((await resolve(snapshot, "完成开会", [configured, ruleResolver])).fusion.status)
      .toBe("needs_clarification")
  })

  it("does not silently choose between duplicate list indexes", () => {
    const snapshot = tasks()
    snapshot.visibleObjects[1].state = { index: 1 }
    expect(resolveUtterance("完成第一个", snapshot).status).toBe("needs_clarification")
    expect(configured.resolve({ utterance: "完成第一个", snapshot })).toMatchObject({ status: "needs_clarification" })
  })

  it("pairs spoken and digit ordinals with their negations for every position from 1 through 99", async () => {
    const snapshot = tasks(Array.from({ length: 99 }, (_, i) => "任务" + (i + 1)))
    const anchor = createSnapshotAnchor(snapshot)
    const digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"]
    for (let index = 1; index <= 99; index++) {
      const tens = Math.floor(index / 10)
      const spoken = (tens ? (tens === 1 ? "" : digits[tens]) + "十" : "") + digits[index % 10]
      for (const reference of [spoken, String(index)]) {
        for (const negative of [false, true]) {
          const text = (negative ? "不要完成第" : "完成第") + reference + "项"
          const turn = createInteractionTurn({
            id: "ordinal", source: "voice", anchor,
            input: { kind: "final", text, confidence: 0.96, receivedAt: 100 },
          })
          const result = await resolveInteractionTurn({
            snapshot, contextEpoch: snapshot.contextEpoch, turn, resolvers: [adaptLegacyIntentResolver(ruleResolver)],
          })
          if (negative) expect(result.fusion.status, text).not.toBe("ready")
          else expect(result.fusion, text).toMatchObject({
            status: "ready", decision: { targetId: "t" + index, actionId: "task.complete" },
          })
        }
      }
    }
  })

  it("never truncates a longer Chinese ordinal to its leading digit", () => {
    expect(extractOrdinal("第十一项")).toBe(11)
    expect(extractOrdinal("第二十三项")).toBe(23)
    expect(resolveUtterance("完成第十一项", tasks(Array.from({ length: 11 }, (_, i) => String(i)))))
      .toMatchObject({ targetId: "t11" })
    expect(resolveUtterance("完成第十一项", tasks()).status).toBe("not_found")
  })

  it("clarifies conflicting selection and pointing and supports typed references", () => {
    const snapshot = tasks(["预算", "周报"])
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "t2", { timestamp: 10 })
    expect(resolveUtterance("完成这个任务", snapshot)).toMatchObject({ status: "resolved", targetId: "t2" })
    snapshot.unifiedFocus.selectedObjectIds = ["t1"]
    expect(resolveUtterance("完成这个", snapshot).status).toBe("needs_clarification")
  })

  it("does not interpret negations, questions or a greeting as affirmative modal actions", () => {
    const snapshot = tasks()
    snapshot.contextStack = [{ type: "modal", id: "dialog" }]
    snapshot.visibleObjects.push(
      { id: "dialog", type: "composite", role: "dialog", children: ["confirm"] },
      { id: "confirm", type: "raw", role: "button", label: "确认", primitiveActions: ["press"] }
    )
    for (const text of ["不要确认", "我还没确认", "你好吗", "你好", "确认吗？", "不要删除第一个任务"]) {
      expect(resolveUtterance(text, snapshot).status, text).not.toBe("resolved")
    }
    expect(resolveUtterance("确认", snapshot)).toMatchObject({ status: "resolved", targetId: "confirm" })
  })

  it("does not use the ordinal of an unrelated slot as the target", () => {
    const rule = createConfiguredRuleResolver({
      rules: [{ patterns: ["把{target}移到{dest}"], target: "entity.task.byLabelOrIndex", actionId: "task.move" }],
    })
    expect(rule.resolve({ utterance: "把周报移到第一项", snapshot: tasks(["预算", "周报"]) }))
      .toMatchObject({ targetId: "t2" })
  })

  it("separates requested rank from the original row and rejects malformed or compound ranks", () => {
    for (const text of ["请把日报排到第一位", "把这个放到第一位", "移动至第3个位置", "排在第十名"]) {
      expect(extractOrdinal(text), text).toBeUndefined()
      expect(hasUnsupportedOrdinal(text), text).toBe(false)
      expect(resolveUtterance(text, tasks(["预算", "日报"])).targetId, text).not.toBe("t1")
    }
    for (const text of ["把第2条排到第1位", "把第二个放在第一位", "把第二项移到第3项", "选中第二位", "切换到第二个"]) {
      expect(extractOrdinal(text), text).toBe(2)
      expect(hasUnsupportedOrdinal(text), text).toBe(false)
    }
    for (const text of ["把第2条移到第零位", "把日报排到第一、二位", "把日报排到第一位再删除第二条", "把第1项和第2项排到第3位"]) {
      expect(hasUnsupportedOrdinal(text), text).toBe(true)
    }
  })

  it("does not promote a clarification or let losing suggestions replace a selected target", async () => {
    const snapshot = tasks()
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "t2", { timestamp: 10 })
    const resolver: IntentResolver = {
      id: "local", kind: "rule", resolve: ({ utterance }) => ({
        utterance, status: "needs_clarification", actionId: "task.delete", confidence: 0.95,
        targetCandidates: [{ id: "t1", confidence: 0.95 }],
      }),
    }
    expect((await resolve(snapshot, "删除", [resolver])).fusion.status).toBe("needs_clarification")
    const result = await resolve(snapshot, "删除", [{
      ...resolver, resolve: ({ utterance }) => ({
        utterance, status: "resolved", actionId: "task.delete", confidence: 0.95, targetId: "t1",
        targetCandidates: [{ id: "t2", confidence: 0.98 }],
      }),
    }])
    expect(result.fusion).toMatchObject({ status: "ready", decision: { targetId: "t1" } })
  })

  it("keeps competing n-best alternatives uniquely addressable", async () => {
    const snapshot = tasks(["预算", "周报"])
    const result = await resolveInteractionTurn({
      snapshot, contextEpoch: snapshot.contextEpoch,
      turn: createInteractionTurn({
        id: "turn", source: "voice", anchor: createSnapshotAnchor(snapshot),
        input: { kind: "final", text: "完成预算", confidence: 0.94, receivedAt: 100,
          nBest: [{ text: "完成周报", confidence: 0.91 }] },
      }),
      resolvers: [adaptLegacyIntentResolver(ruleResolver)],
    })
    expect(result.fusion.status).toBe("needs_clarification")
    expect(new Set(result.hypotheses.map(item => item.id)).size).toBe(2)
    expect(result.legacyResolution?.status).toBe("needs_clarification")
  })
})

describe("identity and model uncertainty", () => {
  it("keeps the original utterance when an assistant supplies different text", () => {
    const reply = { status: "resolved", utterance: "模型改写", actionId: "task.complete", targetId: "t1", confidence: 1 }
    expect(normalizeLlmOutput(reply, "原始指令").utterance).toBe("原始指令")
    expect(parseInteractionAssistantModelReply(JSON.stringify(reply), "原始指令"))
      .toMatchObject({ type: "interaction_action", resolution: { utterance: "原始指令" } })
  })

  it("does not execute contradictory or non-action model reply types", async () => {
    const action = { status: "resolved", targetId: "t1", actionId: "task.complete", confidence: 0.98 }
    for (const output of [
      { ...action, type: "message" },
      { ...action, hypotheses: [{ status: "unsupported" }] },
      { ...action, actionHint: "task.delete" },
    ]) {
      const result = await createLlmResolver({ complete: () => output }).resolve({ snapshot: tasks(), utterance: "开会" })
      expect(result, JSON.stringify(output)).not.toMatchObject({ status: "resolved" })
      expect(parseInteractionAssistantModelReply(JSON.stringify(output), "开会").type).toBe("message")
    }
  })

  it("rejects invalid resolver confidence before voice scaling or score saturation", async () => {
    const snapshot = tasks()
    const invalid: IntentResolver = {
      id: "invalid", kind: "model",
      resolve: ({ utterance }) => ({
        status: "resolved", utterance, targetId: "t1", actionId: "task.complete", confidence: 1.2,
      }),
    }
    expect((await resolve(snapshot, "完成任务", [invalid])).fusion.status).not.toBe("ready")
    const result = await resolveInteractionTurn({
      snapshot, contextEpoch: 0,
      turn: createInteractionTurn({
        id: "voice", source: "voice", anchor: createSnapshotAnchor(snapshot),
        input: { kind: "final", text: "完成任务", confidence: 0.8, receivedAt: 100 },
      }),
      resolvers: [adaptLegacyIntentResolver(invalid)],
    })
    expect(result.fusion.status).not.toBe("ready")
  })

  it("does not convert an out-of-range V2 confidence to maximum certainty", async () => {
    const snapshot = tasks()
    const result = await resolveInteractionTurn({
      snapshot, contextEpoch: 0,
      turn: createInteractionTurn({
        id: "text", source: "text", anchor: createSnapshotAnchor(snapshot),
        input: { kind: "text", text: "完成任务", receivedAt: 100 },
      }),
      resolvers: [{ id: "custom", kind: "model", resolve: () => ({
        kind: "hypotheses", resolverId: "custom",
        hypotheses: [{
          id: "custom:1", resolverId: "custom", source: "llm", intent: "task.complete",
          actionHint: "task.complete", targetReference: { kind: "explicit_id", objectId: "t1" },
          confidence: 120, slots: {},
        }],
      }) }],
    })
    expect(result.fusion.status).not.toBe("ready")
  })

  it("uses the visible row for a virtual and visual representation of one entity only", () => {
    const snapshot = tasks(["买牛奶", "周报"])
    snapshot.visibleObjects[0].source = "registered_group"
    snapshot.visibleObjects.unshift({
      ...snapshot.visibleObjects[0], id: "virtual", source: "registered_object", role: "task", state: {},
    })
    expect(resolveUtterance("完成买牛奶", snapshot)).toMatchObject({ status: "resolved", targetId: "t1" })
    expect(configured.resolve({ utterance: "完成买牛奶", snapshot })).toMatchObject({ status: "resolved", targetId: "t1" })
    snapshot.visibleObjects[0].entity = { type: "task", id: "else" }
    expect(resolveUtterance("完成买牛奶", snapshot).status).toBe("needs_clarification")
  })

  it("declines close model candidates when no target was specified", () => {
    const output = normalizeLlmOutput({
      status: "resolved", actionId: "task.complete", confidence: 0.99,
      targetCandidates: [{ id: "t1", confidence: 0.93 }, { id: "t2", confidence: 0.92 }],
    }, "完成开会")
    expect(output.status).toBe("needs_clarification")
    expect(output.targetId).toBeUndefined()
  })

  it.each(["needs_clarification", "unsupported", "not_found"])("respects a model's outer %s status", async status => {
    const output = {
      status, hypotheses: [{
        intent: "task.complete", actionHint: "task.complete", confidence: 0.99,
        targetReference: { kind: "explicit_id", objectId: "t1" },
      }],
    }
    const result = await createLlmResolver({ complete: () => output }).resolve({ snapshot: tasks(), utterance: "开会" })
    expect(result).toMatchObject({ status })
  })

  it("does not treat malformed explicit references as a request to infer a different target", () => {
    expect(normalizeLlmHypotheses({
      actionHint: "task.complete", confidence: 1, targetId: "t1",
      targetReference: { kind: "ordinal", index: "two" },
    }, "完成第二个")).toEqual([])
  })

  it("does not elevate non-finite confidence or hide low model certainty behind pointing", async () => {
    expect(normalizeLlmOutput({ confidence: Infinity }, "开会").confidence).toBe(0)
    const snapshot = tasks()
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "t1")
    const resolver = createLlmResolver({ complete: () => ({
      hypotheses: [{
        confidence: 0.08, intent: "task.complete", actionHint: "task.complete",
        targetReference: { kind: "explicit_id", objectId: "t1" },
      }],
    }) })
    const output = await resolver.resolve({ utterance: "开会", snapshot })
    expect(output).not.toMatchObject({ status: "resolved" })
  })

  it.each([{ status: "needs_clarification" }, { missingSlots: ["date"] }])("honors incomplete outer messages %j", fields => {
    const output = { ...fields, resolution: { targetId: "t1", actionId: "task.complete", confidence: 0.92 } }
    expect(parseInteractionAssistantModelReply(JSON.stringify(output), "开会").type).toBe("message")
  })
  it("does not reverse marking something incomplete or treat a status statement as completion", () => {
    const snapshot = tasks(["预算", "周报"])
    snapshot.visibleObjects[0].actions?.push("task.uncomplete")
    expect(resolveUtterance("把预算标记为未完成", snapshot)).toMatchObject({ actionId: "task.uncomplete", targetId: "t1" })
    for (const phrase of ["第一个还没有完成", "第一个未完成", "我并没有删除第一个"]) {
      expect(resolveUtterance(phrase, snapshot).status, phrase).not.toBe("resolved")
    }
  })

  it.each(["完成第一个和第二个", "完成第1.5个", "完成第一、二项"])("does not reduce %s to a single ordinal", phrase => {
    const snapshot = tasks()
    expect(resolveUtterance(phrase, snapshot).status).not.toBe("resolved")
    expect(configured.resolve({ utterance: phrase, snapshot })).not.toMatchObject({ status: "resolved" })
  })

  it("preserves a negative primary voice transcript over a contradictory lower alternative", async () => {
    const snapshot = tasks()
    const result = await resolveInteractionTurn({
      snapshot, contextEpoch: 0,
      turn: createInteractionTurn({
        id: "voice", source: "voice", anchor: createSnapshotAnchor(snapshot),
        input: { kind: "final", text: "不要完成第一个", confidence: 0.93, receivedAt: 100,
          nBest: [{ text: "完成第一个", confidence: 0.91 }] },
      }),
      resolvers: [adaptLegacyIntentResolver(ruleResolver)],
    })
    expect(result.fusion.status).not.toBe("ready")
  })

  it("asks for restatement on a close negative ASR alternative without penalizing a remote one", async () => {
    const snapshot = tasks()
    for (const [confidence, expected] of [[0.91, "needs_clarification"], [0.05, "ready"]] as const) {
      const result = await resolveInteractionTurn({
        snapshot, contextEpoch: 0,
        turn: createInteractionTurn({
          id: "voice", source: "voice", anchor: createSnapshotAnchor(snapshot),
          input: { kind: "final", text: "删除第一项", confidence: 0.93, receivedAt: 100,
            nBest: [{ text: "不要删除第一项", confidence }] },
        }),
        resolvers: [adaptLegacyIntentResolver(ruleResolver)],
      })
      expect(result.fusion.status).toBe(expected)
      if (expected === "needs_clarification") expect(result.fusion.candidates).toEqual([])
    }
  })

  it("uses an explicit raw button reference without promoting it to business focus", async () => {
    const snapshot = tasks()
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "t2", { timestamp: 11 })
    snapshot.visibleObjects.push({ id: "button", type: "raw", role: "button", primitiveActions: ["press"] })
    snapshot.recentEvents = [{ id: "e", modality: "gui", type: "gui.pointer.activated", target: "button",
      timestamp: 95, snapshotId: "s", baseStateVersion: 1, contextEpoch: 0 }]
    const output = await resolve(snapshot, "点击这个按钮", [ruleResolver])
    expect(output.fusion).toMatchObject({ status: "ready", decision: { targetId: "button", primitiveAction: "press" } })
  })
})
