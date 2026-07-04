// 中文：RuntimeSchema 是 core 的最小参数校验接口，兼容 safeParse 与 Standard Schema v1。
// English: RuntimeSchema is core's minimal parameter validation seam for safeParse and Standard Schema v1 adapters.
export type RuntimeSchemaResult<T> =
  | { success: true; data: T }
  | { success: false; error: unknown }

export interface SafeParseRuntimeSchema<T> {
  safeParse(input: unknown): RuntimeSchemaResult<T>
}

export type StandardSchemaIssue = {
  message: string
  path?: readonly (string | number | symbol)[]
  [key: string]: unknown
}

export type StandardSchemaResult<T> =
  | { value: T; issues?: undefined }
  | { issues: readonly StandardSchemaIssue[] }

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: Input
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>
    readonly types?: {
      readonly input: Input
      readonly output: Output
    }
  }
}

export type RuntimeSchema<T> = SafeParseRuntimeSchema<T> | StandardSchemaV1<unknown, T>

export type InferRuntimeSchemaOutput<TSchema> =
  TSchema extends StandardSchemaV1<unknown, infer Output>
    ? Output
    : TSchema extends SafeParseRuntimeSchema<infer Output>
      ? Output
      : never

export function isRuntimeSchema<T = unknown>(value: unknown): value is RuntimeSchema<T> {
  return Boolean(
    value &&
      typeof value === "object" &&
      (
        typeof (value as SafeParseRuntimeSchema<T>).safeParse === "function" ||
        typeof (value as Partial<StandardSchemaV1>)["~standard"]?.validate === "function"
      )
  )
}

export function safeParseRuntimeSchema<T>(
  schema: RuntimeSchema<T>,
  input: unknown
): RuntimeSchemaResult<T> {
  try {
    if ("safeParse" in schema) return schema.safeParse(input)
    const result = schema["~standard"].validate(input)
    if (isPromiseLike(result)) {
      return {
        success: false,
        error: new Error("Async Standard Schema validation is not supported in synchronous dispatch."),
      }
    }
    return "issues" in result
      ? { success: false, error: result.issues }
      : { success: true, data: result.value }
  } catch (error) {
    return {
      success: false,
      error,
    }
  }
}

function isPromiseLike<T>(value: unknown): value is Promise<T> {
  return Boolean(value && typeof (value as Promise<T>).then === "function")
}
