import {
  parseInteractionAssistantModelReply,
  pruneUnifiedFocus,
  type InteractionSnapshot,
  type LlmSnapshotContext,
  type ResolvedInteraction,
  redactInteractionState,
  stableStringify,
  type CommandEnvelope,
  type DispatchResult,
  type InteractionSubmitResult,
} from "@xue160709/omni-ui-core/advanced"
import * as React from "react"
import {
  useInteractionAssistant,
  type AssistantChatMessage,
  type InteractionAssistantApi,
  type UseInteractionAssistantOptions,
} from "./assistant"
import { useInteractionApi } from "./runtime"

export type AssistantConversationStatus = "ready" | "sending" | "error"

export type AssistantConversationMessage = {
  id: string
  role: "assistant" | "user"
  content: string
  state?: AssistantConversationStatus | string
}

export type AssistantConversationMessageInput = Omit<AssistantConversationMessage, "id"> & {
  id?: string
}

export type PendingAssistantModelAction = {
  turnId: string
  command: CommandEnvelope
  summary: {
    actionLabel: string
    targetLabel?: string
    parameterSummary?: string
  }
  expiresAt: number
  /** @deprecated Pending confirmations dispatch the frozen command by turnId. */
  content?: string
  /** @deprecated Pending confirmations dispatch the frozen command by turnId. */
  utterance?: string
  /** @deprecated Use summary.actionLabel. */
  actionId: string
  targetLabel?: string
}

export type UseAssistantConversationOptions = {
  assistantOptions?: UseInteractionAssistantOptions
  assistant?: InteractionAssistantApi
  callModel?: (messages: AssistantChatMessage[], signal: AbortSignal) => Promise<string>
  /** Return undefined to delegate to the existing local/model pipeline. */
  handleInput?: (text: string) => Promise<string | undefined>
  /** Opt in only for requests whose target is independent of expired focus evidence. */
  focusIndependent?: (text: string, proposal: ResolvedInteraction, snapshot: InteractionSnapshot) => boolean
  onInterrupt?: () => void
  onDispatch?: (result: DispatchResult) => void
  initialDraft?: string
  initialMessages?: AssistantConversationMessageInput[]
  onMessagesChange?: (messages: AssistantConversationMessage[]) => void
  confirmationTexts?: RegExp
  cancelTexts?: RegExp
  loadingMessage?: string
  confirmingMessage?: string
  canceledMessage?: string
  expiredConfirmationMessage?: string
  pendingConfirmationTtlMs?: number
  missingModelMessage?: string
  emptyModelMessage?: string
  formatPendingAction?: (action: PendingAssistantModelAction) => string
}

export type AssistantConversationApi = {
  messages: AssistantConversationMessage[]
  status: AssistantConversationStatus
  draft: string
  setDraft: React.Dispatch<React.SetStateAction<string>>
  pendingModelAction: PendingAssistantModelAction | null
  interrupt: () => void
  submitMessage: (message?: string) => Promise<void>
  confirmPendingModelAction: (message?: string) => Promise<void>
  cancelPendingModelAction: (message?: string) => void
  addMessage: (message: AssistantConversationMessageInput) => void
  formatPendingAction: (action: PendingAssistantModelAction) => string
}

const defaultConfirmationTexts = /^(确认|确定|好的|好|执行|是的|yes|ok)$/i
const defaultCancelTexts = /^(取消|算了|不用|不要|否|no)$/i
const defaultEmptyModelMessage = "The assistant did not return a message."

export function useAssistantConversation(
  options: UseAssistantConversationOptions = {}
): AssistantConversationApi {
  const createdAssistant = useInteractionAssistant(options.assistantOptions)
  const interaction = useInteractionApi()
  const assistant = options.assistant ?? createdAssistant
  const optionsRef = React.useRef(options)
  optionsRef.current = options
  const nextMessageId = React.useRef(1)
  const createMessage = React.useCallback(
    (message: AssistantConversationMessageInput): AssistantConversationMessage => ({
      id: message.id ?? `${message.role}_${nextMessageId.current++}`,
      role: message.role,
      content: message.content,
      state: message.state ?? "ready",
    }),
    []
  )
  const [draft, setDraft] = React.useState(options.initialDraft ?? "")
  const [status, setStatus] = React.useState<AssistantConversationStatus>("ready")
  const [pendingModelAction, setPendingModelAction] =
    React.useState<PendingAssistantModelAction | null>(null)
  const [messages, setMessages] = React.useState<AssistantConversationMessage[]>(() =>
    (options.initialMessages ?? []).map(createMessage)
  )
  const messagesRef = React.useRef(messages)
  const mounted = React.useRef(true)
  const submitting = React.useRef<AbortController | undefined>(undefined)
  const confirming = React.useRef<string | undefined>(undefined)
  const interrupt = React.useCallback(() => {
    confirming.current = undefined
    const request = submitting.current
    submitting.current = undefined
    request?.abort()
    optionsRef.current.onInterrupt?.()
    const active = interaction.getActiveTurn()
    if (active && (request || active.id === pendingModelAction?.turnId)) interaction.cancelTurn(active.id, "interrupted")
    setPendingModelAction(null)
    setStatus("ready")
    setMessages(current => current.filter(m => m.state !== "sending").concat(
      createMessage({ role: "assistant", content: "已停止后续步骤，已提交的操作需核实结果。" })
    ))
  }, [interaction, pendingModelAction, createMessage])
  React.useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; submitting.current?.abort(); submitting.current = undefined }
  }, [])

  React.useEffect(() => {
    messagesRef.current = messages
    optionsRef.current.onMessagesChange?.(messages)
  }, [messages])

  const addMessage = React.useCallback(
    (message: AssistantConversationMessageInput) => {
      setMessages((current) => [...current, createMessage(message)])
    },
    [createMessage]
  )

  const replaceMessage = React.useCallback(
    (id: string, message: Omit<AssistantConversationMessageInput, "role">) => {
      setMessages((current) =>
        current.map((item) =>
          item.id === id
            ? {
                ...item,
                content: message.content,
                state: message.state ?? item.state,
              }
            : item
        )
      )
    },
    []
  )

  const formatPendingAction = React.useCallback((action: PendingAssistantModelAction) => {
    const formatter = optionsRef.current.formatPendingAction
    if (formatter) return formatter(action)

    const target = action.summary.targetLabel ? ` (${action.summary.targetLabel})` : ""
    const params = action.summary.parameterSummary ? ` ${action.summary.parameterSummary}` : ""
    return `This action requires confirmation: ${action.summary.actionLabel}${target}${params}.`
  }, [])

  const confirmPendingModelAction = React.useCallback(
    async (message = "确认执行") => {
      if (!pendingModelAction || status === "sending" || confirming.current) return

      const pending = pendingModelAction

      if (pending.expiresAt <= Date.now()) {
        setPendingModelAction(null)
        interaction.cancelTurn(pending.turnId, "assistant conversation confirmation expired")
        setMessages((current) => [
          ...current,
          createMessage({ role: "user", content: message }),
          createMessage({
            role: "assistant",
            content:
              optionsRef.current.expiredConfirmationMessage ??
              "This pending action expired. Please ask again.",
            state: "error",
          }),
        ])
        setDraft(current => current.trim() === message.trim() ? "" : current)
        setStatus("error")
        return
      }

      confirming.current = pending.turnId
      setStatus("sending")
      try {
        const snapshot = interaction.getSnapshot()
        const dispatch = await interaction.confirmTurn(pending.turnId)
        if (!mounted.current || confirming.current !== pending.turnId) return
        optionsRef.current.onDispatch?.(dispatch)
        const nextState = dispatch.ok ? "ready" : "error"
        const replyContent = formatDispatchConfirmationReply(
          dispatch,
          pending,
          snapshot,
          optionsRef.current.assistantOptions?.localReply
        )

        setPendingModelAction(null)
        setMessages((current) => [
          ...current,
          createMessage({ role: "user", content: message }),
          createMessage({
            role: "assistant",
            content: replyContent,
            state: nextState,
          }),
        ])
        setDraft(current => current.trim() === message.trim() ? "" : current)
        setStatus(nextState)
      } catch (error) {
        if (!mounted.current || confirming.current !== pending.turnId) return
        setPendingModelAction(null)
        setMessages((current) => [
          ...current,
          createMessage({ role: "user", content: message }),
          createMessage({
            role: "assistant",
            content: error instanceof Error ? error.message : "Request failed",
            state: "error",
          }),
        ])
        setDraft(current => current.trim() === message.trim() ? "" : current)
        setStatus("error")
      } finally {
        if (confirming.current === pending.turnId) confirming.current = undefined
      }
    },
    [createMessage, interaction, pendingModelAction, status]
  )

  const cancelPendingModelAction = React.useCallback(
    (message = "取消") => {
      if (!pendingModelAction) return
      if (confirming.current) { interrupt(); return }

      setPendingModelAction(null)
      interaction.cancelTurn(pendingModelAction.turnId, "assistant conversation canceled")
      setMessages((current) => [
        ...current,
        createMessage({ role: "user", content: message }),
        createMessage({
          role: "assistant",
          content: optionsRef.current.canceledMessage ?? "Canceled pending action.",
          state: "ready",
        }),
      ])
      setDraft(current => current.trim() === message.trim() ? "" : current)
      setStatus("ready")
    },
    [createMessage, interaction, pendingModelAction, interrupt]
  )

  const processMessage = React.useCallback(
    async (signal: AbortSignal, message = draft, preserveDraft = false) => {
      const trimmed = message.trim()
      if (!trimmed || status === "sending") return

      const confirmationTexts = optionsRef.current.confirmationTexts ?? defaultConfirmationTexts
      const cancelTexts = optionsRef.current.cancelTexts ?? defaultCancelTexts

      if (pendingModelAction && cancelTexts.test(trimmed)) {
        if (!preserveDraft) setDraft("")
        cancelPendingModelAction(trimmed)
        return
      }

      if (pendingModelAction && confirmationTexts.test(trimmed)) {
        if (!preserveDraft) setDraft("")
        await confirmPendingModelAction(trimmed)
        return
      }

      if (pendingModelAction) {
        interaction.cancelTurn(pendingModelAction.turnId, "superseded by a new message")
        setPendingModelAction(null)
      }

      const userMessage = createMessage({ role: "user", content: trimmed })
      const baseMessages = [...messagesRef.current, userMessage]

      setMessages(baseMessages)
      setStatus("sending")
      if (!preserveDraft) setDraft("")

      if (optionsRef.current.handleInput) {
        const reply = await optionsRef.current.handleInput(trimmed)
        if (!mounted.current || signal.aborted) return
        if (reply !== undefined) {
          if (reply) addMessage({ role: "assistant", content: reply })
          setStatus("ready")
          return
        }
      }
      const localInteraction = await assistant.trySubmitLocal(trimmed)
      if (!mounted.current || signal.aborted) return
      if (localInteraction.result?.dispatch) optionsRef.current.onDispatch?.(localInteraction.result.dispatch)
      const localPending = createPendingModelAction(
        "", trimmed, localInteraction.result, optionsRef.current.pendingConfirmationTtlMs
      )
      if (localPending || localInteraction.reply) {
        if (localPending) setPendingModelAction(localPending)
        const nextState = !localPending && localInteraction.reply?.state === "error" ? "error" : "ready"
        const reply = localPending ? formatPendingAction(localPending) : localInteraction.reply!.content
        setMessages((current) => [
          ...current,
          createMessage({
            role: "assistant",
            content: reply,
            state: nextState,
          }),
        ])
        setStatus(nextState)
        return
      }

      const callModel = optionsRef.current.callModel
      if (!callModel) {
        setMessages((current) => [
          ...current,
          createMessage({
            role: "assistant",
            content:
              localInteraction.result?.error ??
              optionsRef.current.missingModelMessage ??
              "No local action matched and no model callback is configured.",
            state: "error",
          }),
        ])
        setStatus("error")
        return
      }

      const pendingId = `assistant_${nextMessageId.current++}`
      const requestSnapshot = interaction.getSnapshot()
      let disclosed: LlmSnapshotContext | undefined
      const apiMessages = assistant.createChatMessages(
        baseMessages
          .filter((item) => item.state !== "sending" && item.state !== "error")
          .map((item): AssistantChatMessage => ({ role: item.role, content: item.content })),
        view => { disclosed = view }
      )

      setMessages((current) => [
        ...current,
        createMessage({
          id: pendingId,
          role: "assistant",
          content: optionsRef.current.loadingMessage ?? "Generating reply...",
          state: "sending",
        }),
      ])
      setStatus("sending")

      try {
        const content = (await callModel(apiMessages, signal)).trim()
        if (!mounted.current || signal.aborted) return
        const current = interaction.getSnapshot()
        // Loading indicators can bump stateVersion without changing a single interaction object.
        const proposal = parseInteractionAssistantModelReply(content, trimmed)
        const focusChanged = current.focusRevision !== requestSnapshot.focusRevision
        // Expiry alone can advance a revision during inference. Never excuse actual focus events.
        const expiryOnly = focusChanged && proposal.type === "interaction_action" &&
          optionsRef.current.focusIndependent?.(trimmed, proposal.resolution, requestSnapshot) &&
          stableStringify(pruneUnifiedFocus(requestSnapshot.unifiedFocus, requestSnapshot.visibleObjects)) ===
            stableStringify(current.unifiedFocus)
        if (proposal.type !== "message" &&
            (current.contextEpoch !== requestSnapshot.contextEpoch ||
             current.contextHash !== requestSnapshot.contextHash ||
             (focusChanged && !expiryOnly) ||
             current.actionSpecs !== requestSnapshot.actionSpecs ||
             (current.stateVersion !== requestSnapshot.stateVersion &&
              stableStringify(current.visibleObjects) !== stableStringify(requestSnapshot.visibleObjects)))) {
          throw new Error("界面或操作目标已变化，请重新发起指令。")
        }
        const modelInteraction = await assistant.trySubmitModelReply(content, trimmed, {}, disclosed)
        if (!mounted.current || signal.aborted) return
        for (const result of modelInteraction.results ?? [modelInteraction.result]) {
          if (result?.dispatch) optionsRef.current.onDispatch?.(result.dispatch)
        }
        const pendingAction = createPendingModelAction(
          content,
          trimmed,
          modelInteraction.result,
          optionsRef.current.pendingConfirmationTtlMs
        )
        const nextState = pendingAction
          ? "ready"
          : modelInteraction.reply?.state === "error"
            ? "error"
            : "ready"

        if (pendingAction) {
          setPendingModelAction(pendingAction)
        }

        const replyContent =
          modelInteraction.reply?.content ||
          modelInteraction.content ||
          content ||
          optionsRef.current.emptyModelMessage ||
          defaultEmptyModelMessage

        replaceMessage(pendingId, {
          content: pendingAction ? formatPendingAction(pendingAction) : replyContent,
          state: nextState,
        })
        setStatus(nextState)
      } catch (error) {
        if (!mounted.current || signal.aborted) return
        replaceMessage(pendingId, {
          content: error instanceof Error ? error.message : "Request failed",
          state: "error",
        })
        setStatus("error")
      }
    },
    [
      assistant,
      cancelPendingModelAction,
      confirmPendingModelAction,
      createMessage,
      draft,
      formatPendingAction,
      interaction,
      pendingModelAction,
      replaceMessage,
      status,
    ]
  )

  // A second submit can arrive before React commits the sending state.
  const submitMessage = React.useCallback(async (message?: string) => {
    if (!mounted.current || submitting.current || confirming.current) return
    const request = new AbortController()
    submitting.current = request
    try {
      await processMessage(request.signal, message, message !== undefined && message !== draft)
    } catch (error) {
      if (mounted.current && !request.signal.aborted) {
        addMessage({ role: "assistant", state: "error", content: error instanceof Error ? error.message : "Request failed" })
        setStatus("error")
      }
    } finally {
      if (submitting.current === request) submitting.current = undefined
    }
  }, [processMessage, addMessage, draft])

  return React.useMemo(
    () => ({
      messages,
      interrupt,
      status,
      draft,
      setDraft,
      pendingModelAction,
      submitMessage,
      confirmPendingModelAction,
      cancelPendingModelAction,
      addMessage,
      formatPendingAction,
    }),
    [
      addMessage,
      cancelPendingModelAction,
      confirmPendingModelAction,
      draft,
      formatPendingAction,
      messages,
      interrupt,
      pendingModelAction,
      status,
      submitMessage,
    ]
  )
}

function createPendingModelAction(
  content: string,
  utterance: string,
  result?: InteractionSubmitResult,
  ttlMs = 30_000
): PendingAssistantModelAction | null {
  if (!result?.validation || result.validation.ok) return null
  if (result.validation.code !== "confirmation_required") return null
  if (!result.pendingCommand) return null

  const actionId =
    result.pendingCommand.kind === "domain"
      ? result.pendingCommand.actionId
      : result.pendingCommand.primitiveAction

  return {
    turnId: result.pendingCommand.turnId,
    command: result.pendingCommand,
    summary: {
      actionLabel: actionId,
      targetLabel: result.target?.label,
      parameterSummary: summarizeCommandParams(result.pendingCommand.params),
    },
    expiresAt: result.pendingCommand.createdAt + Math.min(ttlMs,
      result.snapshot.actionSpecs[actionId]?.confirmation?.expiresInMs ?? 30_000),
    content,
    utterance,
    actionId,
    targetLabel: result.target?.label,
  }
}

function summarizeCommandParams(params: Readonly<Record<string, unknown>>): string | undefined {
  const entries = Object.entries(redactInteractionState(params) ?? {}).filter(([, value]) => value != null)
  if (!entries.length) return undefined
  return entries
    .slice(0, 3)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(", ")
}

function formatDispatchConfirmationReply(
  dispatch: DispatchResult,
  pending: PendingAssistantModelAction,
  snapshot: InteractionSubmitResult["snapshot"],
  localReply?: UseInteractionAssistantOptions["localReply"]
): string {
  if (dispatch.ok) {
    const formatter = localReply?.actionReplies?.[pending.actionId]
    try {
      const formatted = formatConfiguredConfirmationReply(formatter, pending, dispatch, snapshot)
      if (formatted) return formatted
    } catch {
      // A presentation error cannot turn a completed write into a failed operation.
    }
    if (dispatch.status === "committed") return "Action completed."
    if (dispatch.status === "unverified") return "Action submitted."
    if (dispatch.status === "pending") return "Action is pending."
    if (dispatch.status === "noop") return executionReason(dispatch) ?? "No change was needed."
  }

  return (
    dispatch.error?.message ??
    (dispatch.validation && !dispatch.validation.ok ? dispatch.validation.reason : undefined) ??
    defaultEmptyModelMessage
  )
}

function formatConfiguredConfirmationReply(
  formatter:
    | NonNullable<
        NonNullable<UseInteractionAssistantOptions["localReply"]>["actionReplies"]
      >[string]
    | undefined,
  pending: PendingAssistantModelAction,
  dispatch: DispatchResult,
  snapshot: InteractionSubmitResult["snapshot"]
): string | undefined {
  if (!formatter) return undefined
  const targetLabel = pending.summary.targetLabel ? `「${pending.summary.targetLabel}」` : "目标"
  if (typeof formatter === "string") {
    return formatter
      .replace(/\{target\}/g, targetLabel)
      .replace(/\{action\}/g, pending.actionId)
  }

  const result: InteractionSubmitResult = {
    snapshot, dispatch, ok: dispatch.ok, executed: dispatch.ok,
    execution: pending.command.kind === "domain" ? "domain-action" : "primitive-action",
    target: snapshot.visibleObjects.find(object => object.id === pending.command.targetId),
    validation: dispatch.validation,
    resolution: {
      status: "resolved",
      utterance: pending.utterance ?? "",
      targetId: pending.command.targetId,
      actionId: pending.command.kind === "domain" ? pending.command.actionId : undefined,
      primitiveAction:
        pending.command.kind === "primitive" ? pending.command.primitiveAction : undefined,
      confidence: 1,
    },
    action: {
      ...pending.command.params,
      type: pending.actionId,
    },
  }
  const reply = formatter({
    result,
    resolution: result.resolution,
    action: result.action,
    actionType: pending.actionId,
    targetLabel,
  })

  if (!reply) return undefined
  return typeof reply === "string" ? reply : reply.content
}

function executionReason(dispatch: DispatchResult): string | undefined {
  const execution = dispatch.execution
  if (!execution) return undefined
  return "reason" in execution ? execution.reason : undefined
}
