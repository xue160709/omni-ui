import { afterEach, describe, expect, it, vi } from "vitest"
import { executeDomPrimitiveAction } from "../src/primitive-executor"
import { extractDomNodes, isElementVisible } from "../src/dom"

afterEach(() => {
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

describe("DOM snapshot extraction", () => {
  it("reads shared ancestor styles once per scan and refreshes them on the next scan", () => {
    const root = document.createElement("section")
    root.innerHTML = "<button>One</button><button>Two</button><button>Three</button>"
    document.body.append(root)
    const styles = vi.spyOn(window, "getComputedStyle")
    expect(extractDomNodes(root)).toHaveLength(3)
    expect(styles.mock.calls.filter(([element]) => element === root)).toHaveLength(1)

    root.style.opacity = "0"
    expect(extractDomNodes(root)).toHaveLength(0)
  })

  it("uses native label associations for control IDs containing CSS punctuation", () => {
    const root = document.createElement("section")
    const label = document.createElement("label")
    const input = document.createElement("input")
    input.id = label.htmlFor = 'task"editor[1]'
    label.textContent = "任务标题"
    root.append(label, input)
    document.body.append(root)
    expect(extractDomNodes(root)[0]?.object.label).toBe("任务标题")
  })
})

describe("DOM primitive executor", () => {
  it("presses clickable elements", () => {
    const button = document.createElement("button")
    const onClick = vi.fn()
    button.textContent = "Save"
    button.addEventListener("click", onClick)
    document.body.append(button)

    expect(executeDomPrimitiveAction(button, "press")).toMatchObject({ status: "changed" })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it("sets text and dispatches input/change events", () => {
    const input = document.createElement("input")
    const onInput = vi.fn()
    const onChange = vi.fn()
    input.value = "before"
    input.addEventListener("input", onInput)
    input.addEventListener("change", onChange)
    document.body.append(input)

    expect(executeDomPrimitiveAction(input, "setText", { value: "after" })).toMatchObject({
      status: "changed",
      data: { length: 5 },
    })
    expect(input.value).toBe("after")
    expect(onInput).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it("selects native options by label", () => {
    const select = document.createElement("select")
    const onChange = vi.fn()
    select.innerHTML = `
      <option value="todo">Todo</option>
      <option value="done">Done</option>
    `
    select.addEventListener("change", onChange)
    document.body.append(select)

    expect(executeDomPrimitiveAction(select, "selectByLabel", { label: "Done" })).toMatchObject({
      status: "changed",
      data: { value: "done" },
    })
    expect(select.value).toBe("done")
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it("rejects hidden primitive targets", () => {
    const button = document.createElement("button")
    button.style.opacity = "0"
    document.body.append(button)

    expect(isElementVisible(button)).toBe(false)
    expect(executeDomPrimitiveAction(button, "press")).toMatchObject({
      status: "rejected",
      code: "target_hidden",
    })
  })
})

describe("isElementVisible", () => {
  it("treats explicitly zero-size elements as hidden", () => {
    const button = document.createElement("button")
    button.style.width = "0px"
    button.style.height = "0px"
    document.body.append(button)

    expect(isElementVisible(button)).toBe(false)
  })

  it("treats off-viewport elements as hidden when layout information is available", () => {
    const button = document.createElement("button")
    document.body.append(button)
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue({
      x: 2000,
      y: 10,
      width: 20,
      height: 20,
      top: 10,
      right: 2020,
      bottom: 30,
      left: 2000,
      toJSON: () => ({}),
    } as DOMRect)

    expect(isElementVisible(button)).toBe(false)
  })
})
