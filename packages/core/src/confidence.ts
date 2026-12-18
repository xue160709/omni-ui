/** Invalid external scores carry no evidence. Clamping 95 or Infinity to 1 would imply certainty. */
export function validConfidence(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0
}
