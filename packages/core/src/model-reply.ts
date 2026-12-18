const proposalTypes = new Set(["interaction_action", "interaction_actions", "interaction_hypotheses"])

export function isModelActionRecord(value: Record<string, unknown>): boolean {
  if (value.type !== undefined && (typeof value.type !== "string" || !proposalTypes.has(value.type))) return false
  const actions = [value.actionId, value.action, value.actionHint, value.primitiveAction]
    .filter(action => action !== undefined)
  if (actions.some(action => typeof action !== "string" || !action.trim())) return false
  if (value.primitiveAction && (value.actionId || value.action)) return false
  if (value.targetId !== undefined && (typeof value.targetId !== "string" || !value.targetId.trim())) return false
  return new Set(actions).size <= 1
}

/** Only a complete structured reply can propose an action. Prose may quote examples. */
export function stripMarkdownFence(content: string): string {
  const match = content.match(/^```(?:json|xml)?\s*([\s\S]*?)\s*```$/i)
  return match?.[1]?.trim() ?? content
}

export function parseStructuredReply(content: string): unknown {
  try {
    return JSON.parse(stripMarkdownFence(content.trim()))
  } catch {
    return undefined
  }
}
