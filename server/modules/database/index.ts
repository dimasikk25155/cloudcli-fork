export { initializeDatabase } from '@/modules/database/init-db.js';
export { runDurationsDb, answerHash } from './repositories/run-durations.db.js';
export type { RunDurationRow } from './repositories/run-durations.db.js';
export { closeConnection, getConnection, getDatabasePath } from '@/modules/database/connection.js';
export { agentQueueDb } from '@/modules/database/repositories/agent-queue.db.js';
export type {
  AgentQueueCounts,
  AgentQueueInsert,
  AgentQueueItemResult,
  AgentQueueItemRow,
  AgentQueueItemStatus,
  AgentQueueRow,
  AgentQueueStatus,
} from '@/modules/database/repositories/agent-queue.db.js';
export { agentsDb } from '@/modules/database/repositories/agents.db.js';
export type { AgentInsert, AgentOfSession, AgentPatch, AgentRow, AgentRuleRow } from '@/modules/database/repositories/agents.db.js';
export { answerTokensDb } from '@/modules/database/repositories/answer-tokens.db.js';
export type { AnswerTokenRow } from '@/modules/database/repositories/answer-tokens.db.js';
export { apiKeysDb } from '@/modules/database/repositories/api-keys.js';
export { appConfigDb } from '@/modules/database/repositories/app-config.js';
export { sessionAutoRelayDb } from '@/modules/database/repositories/auto-relay.db.js';
export type { AutoRelayPatch, AutoRelayState, SessionAutoRelayRow } from '@/modules/database/repositories/auto-relay.db.js';
export { auditDb } from '@/modules/database/repositories/audit.db.js';
export type {
  AppendAuditInput,
  AuditActor,
  AuditEvent,
  AuditOutcome,
  AuditRow,
} from '@/modules/database/repositories/audit.db.js';
export { credentialsDb } from '@/modules/database/repositories/credentials.js';
export { githubTokensDb } from '@/modules/database/repositories/github-tokens.js';
export { memorySuggestionsDb } from '@/modules/database/repositories/memory-suggestions.db.js';
export type {
  MemorySuggestionListRow,
  MemorySuggestionRow,
  MemorySuggestionStatus,
} from '@/modules/database/repositories/memory-suggestions.db.js';
export { notificationChannelEndpointsDb } from '@/modules/database/repositories/notification-channel-endpoints.js';
export { notificationPreferencesDb } from '@/modules/database/repositories/notification-preferences.js';
export { projectsDb } from '@/modules/database/repositories/projects.db.js';
export { providerPreferencesDb } from '@/modules/database/repositories/provider-preferences.js';
export { pushSubscriptionsDb } from '@/modules/database/repositories/push-subscriptions.js';
export { schedulesDb } from '@/modules/database/repositories/schedules.db.js';
export type { CreateScheduleInput, ScheduleKind, ScheduleRow, UpdateScheduleInput } from '@/modules/database/repositories/schedules.db.js';
export { pipelinesDb } from '@/modules/database/repositories/pipelines.db.js';
export { safariLiveBindingsDb } from '@/modules/database/repositories/safari-live-bindings.db.js';
export type { SafariLiveBindingRow } from '@/modules/database/repositories/safari-live-bindings.db.js';
export { queuedMessagesDb } from '@/modules/database/repositories/queued-messages.db.js';
export type { QueuedMessageInsert, QueuedMessageRow, QueuedMessagesDb } from '@/modules/database/repositories/queued-messages.db.js';
export { scanStateDb } from '@/modules/database/repositories/scan-state.db.js';
export { sessionsDb } from '@/modules/database/repositories/sessions.db.js';
export { sessionLinksDb } from '@/modules/database/repositories/session-links.db.js';
export type { SessionLinkRow } from '@/modules/database/repositories/session-links.db.js';
export { sessionAttentionDb } from '@/modules/database/repositories/session-attention.db.js';
export type {
  SessionAttentionListRow,
  SessionAttentionRow,
} from '@/modules/database/repositories/session-attention.db.js';
export { sidebarGroupsDb } from '@/modules/database/repositories/sidebar-groups.db.js';
export { goalsBoardDb } from '@/modules/database/repositories/goals-board.db.js';
export type { SidebarGroupRow, SidebarGroupItemRow } from '@/modules/database/repositories/sidebar-groups.db.js';
export { telegramDb } from '@/modules/database/repositories/telegram.db.js';
export type { TelegramBindingRow } from '@/modules/database/repositories/telegram.db.js';
export { sessionThreadsDb, threadTokensDb } from '@/modules/database/repositories/threads.db.js';
export type { SessionThreadRow, ThreadTokenRow } from '@/modules/database/repositories/threads.db.js';
export { uiPreferencesDb, isUiPreferenceKey } from '@/modules/database/repositories/ui-preferences.js';
export { userDb } from '@/modules/database/repositories/users.js';
export { userProjectAccessDb } from '@/modules/database/repositories/user-project-access.js';
export { vapidKeysDb } from '@/modules/database/repositories/vapid-keys.js';

export { improvementIdeasDb } from './repositories/improvement-ideas.db.js';
export type { IdeaRow } from './repositories/improvement-ideas.db.js';
export { WORKSPACE_RECORDS_SCHEMA_SQL } from './schema.js';
