import { describe, expect, it } from "vitest"
import {
  isRuntimeSchema,
  safeParseRuntimeSchema,
  type RuntimeSchema,
  type StandardSchemaV1,
} from "../src/advanced"

describe("runtime schema", () => {
  it("accepts safeParse-compatible schema adapters without adding a core dependency", () => {
    const schema: RuntimeSchema<{ todoId: string }> = {
      safeParse(input) {
        const value = input as Record<string, unknown>
        return typeof value.todoId === "string"
          ? { success: true, data: { todoId: value.todoId } }
          : { success: false, error: "todoId must be a string" }
      },
    }

    expect(isRuntimeSchema(schema)).toBe(true)
    expect(safeParseRuntimeSchema(schema, { todoId: "todo_1" })).toEqual({
      success: true,
      data: { todoId: "todo_1" },
    })
    expect(safeParseRuntimeSchema(schema, { todoId: 123 })).toMatchObject({
      success: false,
    })
  })

  it("accepts synchronous Standard Schema validators", () => {
    const schema: StandardSchemaV1<unknown, { todoId: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate(input) {
          const value = input as Record<string, unknown>
          return typeof value.todoId === "string"
            ? { value: { todoId: value.todoId } }
            : { issues: [{ message: "todoId must be a string" }] }
        },
      },
    }

    expect(isRuntimeSchema(schema)).toBe(true)
    expect(safeParseRuntimeSchema(schema, { todoId: "todo_1" })).toEqual({
      success: true,
      data: { todoId: "todo_1" },
    })
    expect(safeParseRuntimeSchema(schema, { todoId: 123 })).toMatchObject({
      success: false,
    })
  })

  it("rejects async Standard Schema validators in the synchronous dispatch seam", () => {
    const schema: StandardSchemaV1<unknown, { todoId: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        async validate() {
          return { value: { todoId: "todo_1" } }
        },
      },
    }

    expect(safeParseRuntimeSchema(schema, { todoId: "todo_1" })).toMatchObject({
      success: false,
    })
  })
})
