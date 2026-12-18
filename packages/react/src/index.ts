export { taskControl, TaskSession, OperationLedger } from "@xue160709/omni-ui-core"
export type { TaskPlan, TaskEffect, TaskOptions, TaskIntent, TaskDraft, TaskChange, TaskField, TaskValue, DialogueTask, FieldSnapshot, OperationRecord, OperationOptions } from "@xue160709/omni-ui-core"
export * from "./continuous"
// 中文：React 主入口只暴露常用接入面；低层运行时与诊断工具在 ./advanced、./devtools、./voice-web。
// English: The React main entry exposes the common integration surface; low-level runtime tools live in ./advanced, ./devtools, and ./voice-web.
export {
  NAVIGATION_BACK_ACTION_ID,
  NAVIGATION_FORWARD_ACTION_ID,
  NAVIGATION_GOTO_ACTION_ID,
  createAnthropicResolver,
  createLlmResolver,
  createOpenAIResolver,
  createOmniError,
  createLocalInteractionReply,
  defineAction,
  defineInteractionManifest,
  defineMultimodalConfig,
  omniErrorCodes,
} from "@xue160709/omni-ui-core"
export {
  CommandInput,
  MultimodalGroup,
  MultimodalPage,
  MultimodalProvider,
  useActionExecutor,
  useInteractionActions,
  useInteractionApi,
  useInteractionHint,
  useInteractionManifest,
  useInteractionNode,
  useInteractionObject,
  useInteractionObjects,
  useInteractionSnapshot,
  useLastResolution,
  useSubmitUtterance,
} from "./runtime"
export { useInteractionAssistant } from "./assistant"
export { useAssistantConversation } from "./assistant-conversation"
export { useInteractionNavigationHistory, useInteractionRoutes } from "./routes"
export { useVoiceAdapter } from "./voice"

export type {
  ActionContext,
  ActionDefinition,
  ActionExecutionResult,
  ActionExecutor,
  ActionPayload,
  AppInteractionManifest,
  CommandEnvelope,
  CommandSource,
  ConfirmationGrant,
  DispatchPhaseEvent,
  DispatchResult,
  DomainActionSpec,
  EntityRef,
  ExecuteScope,
  IntentResolver,
  IntentResolverContext,
  InteractionAssistantPromptOptions,
  InteractionAssistantReply,
  InteractionHint,
  InteractionObject,
  InteractionResolutionResult,
  InteractionSnapshot,
  InteractionSubmitOptions,
  InteractionSubmitResult,
  InteractionTurn,
  InteractionTurnStatus,
  LocalExecutionPolicy,
  LocalInteractionReplyContext,
  LocalInteractionReplyOptions,
  LocalInteractionRule,
  ModelActionPolicy,
  MultimodalConfig,
  OmniError,
  PageObject,
  PrimitiveAction,
  PrimitiveActionId,
  RegisteredActionSpec,
  ResolvedInteraction,
  ResolverMode,
  RiskLevel,
  RuntimeSchema,
  StandardSchemaV1,
  ValidationResult,
  VoiceInput,
} from "@xue160709/omni-ui-core"
export type {
  CommandInputProps,
  InteractionApi,
  MultimodalGroupProps,
  MultimodalPageProps,
  MultimodalProviderProps,
  SubmitTurnResult,
  UseActionExecutorOptions,
  UseInteractionActionsOptions,
  UseInteractionNodeOptions,
} from "./runtime"
export type {
  AssistantChatMessage,
  InteractionAssistantApi,
  LocalAssistantSubmitResult,
  UseInteractionAssistantOptions,
} from "./assistant"
export type {
  AssistantConversationApi,
  AssistantConversationMessage,
  AssistantConversationMessageInput,
  AssistantConversationStatus,
  PendingAssistantModelAction,
  UseAssistantConversationOptions,
} from "./assistant-conversation"
export type {
  InteractionRoute,
  NavigationActionPayload,
  NavigationHistoryActionPayload,
  NavigationHistoryAvailability,
  NavigationHistoryExecutor,
  UseInteractionNavigationHistoryOptions,
  UseInteractionRoutesOptions,
} from "./routes"
export type {
  UseVoiceAdapterOptions,
  VoiceAdapter,
  VoiceAdapterController,
} from "./voice"
