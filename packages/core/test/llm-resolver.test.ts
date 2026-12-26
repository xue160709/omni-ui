import { describe, expect, it } from "vitest"
import {
  createAnthropicResolver,
  createInteractionSnapshot,
  createLlmResolver,
  createOpenAIResolver,
  normalizeLlmHypotheses,
  normalizeLlmOutput,
} from "../src/advanced"

describe("llm resolver", () => {
  it("does not turn an unpunctuated definition question into a command or strip a quoted search term", async () => {
    const snapshot = createInteractionSnapshot({stateVersion:1, visibleObjects:[]})
    const sent:string[] = []
    const resolver = createLlmResolver({complete:({utterance}) => {
      sent.push(utterance)
      return {status:"unsupported",confidence:0}
    }})
    for (const utterance of ["发送是什么意思","归档是干什么的啊","发送是啥意思","搜索支持哪些范围"]) {
      expect((await resolver.resolve({utterance,snapshot})).status).toBe("unsupported")
    }
    expect(sent).toEqual([])
    const query = "在订单里找“发送是什么意思”"
    await resolver.resolve({utterance:query,snapshot})
    expect(sent).toEqual([query])
  })
  it("validates the named or pointed source of a move independently from its resulting rank", async () => {
    const snapshot = createInteractionSnapshot({
      stateVersion:1, actionSpecs:{move:{id:"move",modelCallable:true,executeScope:"object",attachTo:{role:"row"}}},
      visibleObjects:["预算","日报","周报"].map((label,i) => ({label,role:"row",parent:"A",id:"r"+i,type:"composite"})),
    })
    let targetId = "r0"
    const resolver = createLlmResolver({complete:()=>({status:"resolved",actionId:"move",targetId,confidence:1})})
    const status = async (utterance:string) => (await resolver.resolve({utterance,snapshot})).status
    snapshot.unifiedFocus.selectedObjectIds = ["r1"]
    for (const text of ["请把日报排到第一位","把这个放在第一位","排到第一位","把第2条移到第1位"]) {
      targetId = "r0"
      expect(await status(text), text).toBe("needs_clarification")
      targetId = "r1"
      expect(await status(text), text).toBe("resolved")
    }
    for (const text of ["把未知排到第一位","把日报和周报排到第一位","把日报排到第一位再删除第二条"]) {
      expect(await status(text), text).toBe("needs_clarification")
    }
    snapshot.visibleObjects[2].label = "日报"
    expect(await status("把日报排到第一位")).toBe("needs_clarification")
    snapshot.unifiedFocus.selectedObjectIds = []
    expect(await status("排到第一位")).toBe("needs_clarification")
  })
  it("does not let one visible ID stand in for a set, another ordinal or two different lists", async () => {
    const snapshot = createInteractionSnapshot({
      stateVersion:1, actionSpecs:{work:{id:"work",modelCallable:true,executeScope:"object",attachTo:{role:"row"}}},
      visibleObjects:Array.from({length:8}, (_,i) => ({role:"row",parent:"A",id:"item"+i,type:"composite"})),
    })
    const resolver = createLlmResolver({complete:()=>({
      status:"resolved", utterance:"执行第一项", actionId:"work", targetId:"item0", confidence:1,
    })})
    snapshot.unifiedFocus.selectedObjectIds = ["item0","item1"]
    for (const utterance of ["全部执行", "处理每条", "处理所选项", "执行第八项", "执行第99项", "处理第一项和第二项"]) {
      expect((await resolver.resolve({utterance,snapshot})).status).toBe("needs_clarification")
    }
    expect((await resolver.resolve({utterance:"执行第一项",snapshot})).status).toBe("resolved")
    snapshot.visibleObjects[7].parent = "B"
    expect((await resolver.resolve({utterance:"执行第一项",snapshot})).status).toBe("needs_clarification")
  })
  it.each(["explicit_id", "label", "ordinal"])("allows full-list ambiguity checks but rejects a guessed hidden %s", async kind => {
    const snapshot = createInteractionSnapshot({
      stateVersion:1, actionSpecs:{ work:{ id:"work", modelCallable:true, executeScope:"object", attachTo:{role:"row"} } },
      visibleObjects:Array.from({length:8}, (_,i) => ({role:"row",id:"item"+i,type:"composite",label:"计划"+(i+1)})),
    })
    const targetReference = kind === "label" ? {kind,text:"计划8"} :
      kind === "ordinal" ? {kind,index:8} : {kind,objectId:"item7"}
    const output = {hypotheses:[{actionHint:"work",intent:"work",targetReference,confidence:1}]}
    const resolver = createLlmResolver({complete:()=>output})
    expect(await resolver.resolve({utterance:"执行计划",snapshot})).toMatchObject({status:"unsupported"})
    expect(await resolver.resolve({utterance:"执行第8条计划",snapshot})).toMatchObject({status:"resolved",targetId:"item7"})
    let prompt = ""
    const builtin = createOpenAIResolver({
      model:"test", env:{ OPENAI_API_KEY:"test" },
      fetch:async (_,init) => {
        prompt = JSON.parse(String(init?.body)).messages[1].content
        return Response.json({choices:[{message:{content:JSON.stringify(output)}}]})
      },
    })
    expect(await builtin.resolve({utterance:"执行计划",snapshot})).toMatchObject({status:"unsupported"})
    expect(JSON.parse(prompt).snapshot).toMatchObject({objectCount:8,omittedObjectCount:5})
    expect(prompt).not.toContain("item7")
    expect(await builtin.resolve({utterance:"执行第8条计划",snapshot})).toMatchObject({status:"resolved",targetId:"item7"})
    expect(prompt).toContain("item7")
  })
  it("does not trust callback edits to the projected actions, targets or focus", async () => {
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: { work: { id:"work", modelCallable:true, executeScope:"object", attachTo:{role:"row"} } },
      visibleObjects: Array.from({length:6}, (_, i) => ({id:"item"+i, type:"composite", role:"row"})),
    })
    const resolver = createLlmResolver({
      complete({snapshot: copy}) {
        copy.visibleObjects.push({id:"item5",type:"composite",role:"row",actions:["work"]})
        copy.unifiedFocus.selectedObjectIds.push("item5")
        return { status:"resolved", targetId:"item5", actionId:"work", confidence:1 }
      },
    })
    expect(await resolver.resolve({utterance:"处理任务",snapshot})).toMatchObject({status:"unsupported"})
    expect(snapshot.unifiedFocus.selectedObjectIds).toEqual([])
  })
  it("rejects a guessed primitive even if a local button supports it", async () => {
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      visibleObjects: [{ id: "b", type: "raw", role: "button", primitiveActions: ["press"] }],
    })
    const resolver = createLlmResolver({
      complete: () => ({ status: "resolved", targetId: "b", primitiveAction: "press", confidence: 0.95 }),
    })
    expect(await resolver.resolve({ utterance: "点击按钮", snapshot })).toMatchObject({ status: "unsupported" })
  })
  it("does not show or accept an unregistered model capability, including guessed action ids", async () => {
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "task.private": { id: "task.private", executeScope: "object", attachTo: { entityType: "task" } },
      },
      visibleObjects: [{ id: "t", type: "composite", role: "list_item", entity: { type: "task", id: "1" } }],
    })
    let projection = ""
    const resolver = createLlmResolver({
      complete: input => {
        projection = JSON.stringify(input.snapshot)
        return { status: "resolved", targetId: "t", actionId: "task.private", confidence: 1 }
      },
    })
    expect(snapshot.visibleObjects[0].actions).toContain("task.private")
    expect(await resolver.resolve({ utterance: "修改任务", snapshot })).toMatchObject({ status: "unsupported" })
    expect(projection).not.toBe("")
    expect(projection).not.toContain("task.private")
  })
  it("normalizes target candidates and picks the highest-confidence target", () => {
    expect(
      normalizeLlmOutput(
        {
          status: "resolved",
          utterance: "把评审方案那个完成",
          intent: "complete_task",
          actionId: "task.complete",
          targetCandidates: [
            { id: "task.item.task_2", confidence: 0.2 },
            { id: "task.item.task_1", confidence: 0.91 },
          ],
          confidence: 0.88,
        },
        "把评审方案那个完成"
      )
    ).toMatchObject({
      status: "resolved",
      targetId: "task.item.task_1",
      resolverId: "llm",
    })
  })

  it("normalizes semantic hypotheses from model output", () => {
    expect(
      normalizeLlmHypotheses(
        {
          hypotheses: [
            {
              intent: "todo.complete",
              actionHint: "todo.complete",
              targetReference: { kind: "label", text: "复盘" },
              slots: { source: "voice" },
              confidence: 0.91,
            },
          ],
        },
        "完成复盘"
      )
    ).toMatchObject([
      {
        resolverId: "llm",
        source: "llm",
        intent: "todo.complete",
        actionHint: "todo.complete",
        targetReference: { kind: "label", text: "复盘" },
        slots: { source: "voice" },
      },
    ])
  })

  it("ranks semantic hypotheses against the current snapshot before returning a legacy resolution", async () => {
    const resolver = createLlmResolver({
      complete: () => ({
        hypotheses: [
          {
            intent: "task.complete",
            actionHint: "task.complete",
            targetReference: { kind: "label", text: "评审方案" },
            slots: { priority: "normal" },
            confidence: 0.94,
          },
        ],
      }),
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "task.complete": {
          id: "task.complete",
          modelCallable: true,
          attachTo: { entityType: "task" },
          executeScope: "object",
        },
      },
      visibleObjects: [
        {
          id: "task.item.task_1",
          type: "composite",
          role: "list_item",
          label: "评审方案",
          entity: { type: "task", id: "task_1" },
        },
      ],
    })

    await expect(resolver.resolve({ utterance: "完成评审方案", snapshot })).resolves.toMatchObject({
      status: "resolved",
      intent: "task.complete",
      targetId: "task.item.task_1",
      actionId: "task.complete",
      params: { priority: "normal" },
      resolverId: "llm",
    })
  })

  it("keeps ambiguous semantic hypotheses in clarification instead of choosing the first target", async () => {
    const resolver = createLlmResolver({
      complete: () => ({
        hypotheses: [
          {
            intent: "task.complete",
            actionHint: "task.complete",
            targetReference: { kind: "label", text: "复盘" },
            confidence: 0.96,
          },
        ],
      }),
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "task.complete": {
          id: "task.complete",
          modelCallable: true,
          attachTo: { entityType: "task" },
          executeScope: "object",
        },
      },
      visibleObjects: [
        {
          id: "task.item.task_1",
          type: "composite",
          role: "list_item",
          label: "复盘",
          entity: { type: "task", id: "task_1" },
        },
        {
          id: "task.item.task_2",
          type: "composite",
          role: "list_item",
          label: "复盘",
          entity: { type: "task", id: "task_2" },
        },
      ],
    })

    await expect(resolver.resolve({ utterance: "完成复盘", snapshot })).resolves.toMatchObject({
      status: "needs_clarification",
      targetCandidates: [
        { id: "task.item.task_1" },
        { id: "task.item.task_2" },
      ],
    })
  })

  it("fails safely on invalid JSON", async () => {
    const resolver = createLlmResolver({
      complete: () => "not json",
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "task.complete": {
          id: "task.complete",
          modelCallable: true,
          attachTo: { entityType: "task" },
          executeScope: "object",
        },
      },
      visibleObjects: [
        {
          id: "task.item.task_1",
          type: "composite",
          role: "list_item",
          label: "评审方案",
          entity: { type: "task", id: "task_1" },
        },
      ],
    })

    await expect(resolver.resolve({ utterance: "do it", snapshot })).resolves.toMatchObject({
      status: "unsupported",
      confidence: 0,
    })
  })

  it("passes AbortSignal into custom completion callbacks", async () => {
    const controller = new AbortController()
    let receivedSignal: AbortSignal | undefined
    const resolver = createLlmResolver({
      complete: (input) => {
        receivedSignal = input.signal
        return {
          status: "resolved",
          utterance: "完成第一个",
          targetId: "task.item.task_1",
          actionId: "task.complete",
          confidence: 0.91,
        }
      },
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "task.complete": {
          id: "task.complete",
          modelCallable: true,
          attachTo: { entityType: "task" },
          executeScope: "object",
        },
      },
      visibleObjects: [
        {
          id: "task.item.task_1",
          type: "composite",
          role: "list_item",
          label: "评审方案",
          entity: { type: "task", id: "task_1" },
          actions: ["task.complete"],
        },
      ],
    })

    await expect(
      resolver.resolve({ utterance: "完成第一个", snapshot, signal: controller.signal })
    ).resolves.toMatchObject({
      status: "resolved",
      targetId: "task.item.task_1",
    })
    expect(receivedSignal).toBe(controller.signal)
  })

  it("calls OpenAI-compatible chat completions with env credentials", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const controller = new AbortController()
    const resolver = createOpenAIResolver({
      baseUrl: "https://llm.example/v1",
      model: "test-model",
      env: { OPENAI_API_KEY: "sk-test" },
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status: "resolved",
                    utterance: "完成第一个",
                    targetId: "task.item.task_1",
                    actionId: "task.complete",
                    confidence: 0.91,
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        )
      },
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "task.complete": {
          id: "task.complete",
          modelCallable: true,
          attachTo: { entityType: "task" },
          executeScope: "object",
        },
      },
      visibleObjects: [
        {
          id: "task.item.task_1",
          type: "composite",
          role: "list_item",
          label: "评审方案",
          entity: { type: "task", id: "task_1" },
        },
      ],
    })

    await expect(
      resolver.resolve({ utterance: "完成第一个", snapshot, signal: controller.signal })
    ).resolves.toMatchObject({
      status: "resolved",
      targetId: "task.item.task_1",
      actionId: "task.complete",
      resolverId: "openai",
    })
    expect(calls[0].url).toBe("https://llm.example/v1/chat/completions")
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe("Bearer sk-test")
    expect(calls[0].init?.signal).toBe(controller.signal)
  })

  it("calls Anthropic messages with env credentials", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const controller = new AbortController()
    const resolver = createAnthropicResolver({
      baseUrl: "https://anthropic.example/v1",
      model: "test-model",
      env: { ANTHROPIC_API_KEY: "sk-ant-test" },
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return new Response(
          JSON.stringify({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  status: "resolved",
                  utterance: "打开蓝牙",
                  targetId: "settings.bluetooth",
                  actionId: "settings.bluetooth.turnOn",
                  confidence: 0.9,
                }),
              },
            ],
          }),
          { status: 200 }
        )
      },
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      actionSpecs: {
        "settings.bluetooth.turnOn": {
          id: "settings.bluetooth.turnOn",
          modelCallable: true,
          attachTo: { id: "settings.bluetooth" },
          executeScope: "object",
        },
      },
      visibleObjects: [
        {
          id: "settings.bluetooth",
          type: "composite",
          role: "switch",
          label: "蓝牙",
        },
      ],
    })

    await expect(
      resolver.resolve({ utterance: "打开蓝牙", snapshot, signal: controller.signal })
    ).resolves.toMatchObject({
      status: "resolved",
      targetId: "settings.bluetooth",
      actionId: "settings.bluetooth.turnOn",
      resolverId: "anthropic",
    })
    expect(calls[0].url).toBe("https://anthropic.example/v1/messages")
    expect((calls[0].init?.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-test")
    expect(calls[0].init?.signal).toBe(controller.signal)
  })

  it("rejects model output that references targets or actions outside the snapshot", async () => {
    const resolver = createLlmResolver({
      complete: () => ({
        status: "resolved",
        utterance: "删除所有任务",
        targetId: "task.item.missing",
        actionId: "task.deleteAll",
        confidence: 0.99,
      }),
    })
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      visibleObjects: [
        {
          id: "task.item.task_1",
          type: "composite",
          role: "list_item",
          label: "评审方案",
          actions: ["task.complete"],
        },
      ],
    })

    await expect(resolver.resolve({ utterance: "删除所有任务", snapshot })).resolves.toMatchObject({
      status: "unsupported",
      confidence: 0,
      reason: "LLM resolver referenced a targetId that is not present in the snapshot.",
    })
  })
})
