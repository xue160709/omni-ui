import type { InteractionObject } from "./types"

export function redactObjectState(object: InteractionObject): Record<string, unknown> | undefined {
  const state = object.state
  if (state && "value" in state && ["textbox", "searchbox", "textarea", "password"].includes(object.role)) {
    return redactInteractionState({ ...state, inputType: state.inputType ?? object.role })
  }
  return redactInteractionState(state)
}

export function redactInteractionState(value: unknown): Record<string, unknown> | undefined {
  const redacted = redactJsonValue(value, "$")
  return redacted && typeof redacted === "object" && !Array.isArray(redacted)
    ? (redacted as Record<string, unknown>)
    : undefined
}

export function redactText(text: string): string
export function redactText(text: string | undefined): string | undefined
export function redactText(text: string | undefined): string | undefined {
  if (!text) return text
  if (looksSensitive(text)) return "[redacted]"
  return text
}

export function isSensitiveFieldName(name: string): boolean {
  return /password|passcode|otp|token|api[_-]?key|secret|card|cvv|authorization|cookie|密码|验证码|动态码|密钥|令牌/i.test(name)
}

export function looksSensitive(value: string): boolean {
  return (
    /(?:sk|pk|api|token|secret)[_-]?[a-z0-9]{12,}/i.test(value) ||
    /(?:password|passcode|otp|token|api[_-]?key|secret|authorization|cookie)\s*[:=]\s*\S+/i.test(value) ||
    /\bBearer\s+\S+/i.test(value) ||
    (/\b\d{3,8}\b/.test(value) && /otp|code|验证码|动态码/i.test(value))
  )
}

export function redactJsonValue(value: unknown, key: string, seen = new WeakSet<object>()): unknown {
  if (isSensitiveFieldName(key)) return "[redacted]"

  if (value == null) return value
  if (typeof value === "string") return looksSensitive(value) ? "[redacted]" : value
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "boolean") return value
  if (typeof value === "bigint") return value.toString()
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "undefined") return undefined
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : undefined

  if (Array.isArray(value)) {
    if (seen.has(value)) return undefined
    seen.add(value)
    const output = value
      .map((item, index) => redactJsonValue(item, String(index), seen))
      .filter((item) => typeof item !== "undefined")
    seen.delete(value)
    return output
  }

  if (typeof value === "object") {
    if (seen.has(value)) return undefined
    seen.add(value)
    const record = value as Record<string, unknown>

    if (isInputState(record)) {
      seen.delete(value)
      return {
        hasValue: typeof record.value === "string" ? record.value.length > 0 : Boolean(record.value),
        length: typeof record.value === "string" ? record.value.length : undefined,
        inputType: typeof record.inputType === "string" ? record.inputType : undefined,
        required: typeof record.required === "boolean" ? record.required : undefined,
        invalid: typeof record.invalid === "boolean" ? record.invalid : undefined,
      }
    }

    const output: Record<string, unknown> = Object.create(null)
    Object.entries(record).forEach(([itemKey, item]) => {
      const redacted = redactJsonValue(item, itemKey, seen)
      if (typeof redacted !== "undefined") output[itemKey] = redacted
    })
    seen.delete(value)
    return output
  }

  return undefined
}

function isInputState(value: Record<string, unknown>): boolean {
  return (
    "value" in value &&
    (typeof value.inputType === "string" ||
      typeof value.required === "boolean" ||
      typeof value.invalid === "boolean" ||
      typeof value.hasValue === "boolean")
  )
}
