import { afterEach, describe, expect, it, vi } from "vitest"
import { executeDomPrimitiveAction } from "../src/primitive-executor"
import { isElementVisible } from "../src/dom"

afterEach(() => {
  document.body.innerHTML = ""
  vi.restoreAllMocks()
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
