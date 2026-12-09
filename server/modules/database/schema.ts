export const WORKSPACE_RECORDS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspace_records (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner_user_id INTEGER NOT NULL,
 project_id TEXT, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
 payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspace_owner_kind ON workspace_records(owner_user_id,kind);
CREATE INDEX IF NOT EXISTS idx_workspace_project_kind ON workspace_records(project_id,kind);
`;

const USER_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_login DATETIME,
    is_active BOOLEAN DEFAULT 1,
    git_name TEXT,
    git_email TEXT,
    has_completed_onboarding BOOLEAN DEFAULT 0,
    role TEXT NOT NULL DEFAULT 'user'
);
`;

export const API_KEYS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    key_name TEXT NOT NULL,
    api_key TEXT UNIQUE NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_used DATETIME,
    is_active BOOLEAN DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const USER_CREDENTIALS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_credentials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    credential_name TEXT NOT NULL,
    credential_type TEXT NOT NULL, -- 'github_token', 'gitlab_token', 'bitbucket_token', etc.
    credential_value TEXT NOT NULL,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_notification_preferences (
    user_id INTEGER PRIMARY KEY,
    preferences_json TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const VAPID_KEYS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vapid_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

export const PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    keys_p256dh TEXT NOT NULL,
    keys_auth TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS notification_channel_endpoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    channel TEXT NOT NULL,
    endpoint_id TEXT NOT NULL,
    label TEXT,
    metadata_json TEXT,
    enabled BOOLEAN DEFAULT 1,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, channel, endpoint_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const PROJECTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
    project_id TEXT PRIMARY KEY NOT NULL,
    project_path TEXT NOT NULL UNIQUE,
    custom_project_name TEXT DEFAULT NULL,
    isStarred BOOLEAN DEFAULT 0,
    isArchived BOOLEAN DEFAULT 0
);
`;

export const SESSIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'claude',
    -- The session id used by the provider CLI/SDK on disk (JSONL file name,
    -- store.db folder, sqlite row id, ...). \`session_id\` is the stable
    -- app-facing id that the frontend uses for the whole session lifetime;
    -- \`provider_session_id\` is filled in once the provider announces its own
    -- id mid-run, or equals \`session_id\` for sessions discovered on disk.
    provider_session_id TEXT,
    custom_name TEXT,
    project_path TEXT,
    jsonl_path TEXT,
    -- Per-session model/thinking-effort override: NULL means "no override
    -- for this session yet", so callers fall back to the user's account-wide
    -- default (see USER_PROVIDER_PREFERENCES_TABLE_SCHEMA_SQL below).
    model TEXT,
    effort TEXT,
    isArchived BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- Chat links (session-links): app session id of the parent chat and the
    -- kind of link ('relay' = continuation, 'thread'); both NULL = no parent.
    parent_session_id TEXT,
    relation TEXT,
    PRIMARY KEY (session_id),
    FOREIGN KEY (project_path) REFERENCES projects(project_path)
    ON DELETE SET NULL
    ON UPDATE CASCADE
);
`;

// Per-employee project allow-list for multi-user installs. Admins bypass
// this table entirely (see requireAdmin/role checks) — it only restricts
// non-admin users, and an empty result set means "no projects visible",
// not "all projects" (fail-closed default).
export const USER_PROJECT_ACCESS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_project_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    granted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    granted_by INTEGER,
    UNIQUE(user_id, project_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
    FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL
);
`;

export const LAST_SCANNED_AT_SQL = `
CREATE TABLE IF NOT EXISTS scan_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_scanned_at TIMESTAMP NULL
);
`;

export const APP_CONFIG_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

// Cross-device sync for the "which model / thinking effort should new
// messages use" choice: one row per user, JSON-encoded per-provider maps, so
// picking a model on the Mac shows up on the phone (and vice versa) instead
// of being stuck in that one browser's localStorage.
export const USER_PROVIDER_PREFERENCES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_provider_preferences (
    user_id INTEGER PRIMARY KEY,
    models_json TEXT NOT NULL DEFAULT '{}',
    efforts_json TEXT NOT NULL DEFAULT '{}',
    -- Work mode a new chat starts in (see server/shared/work-mode.ts). Not
    -- per-provider: only the Claude runtime carries it, and it describes how
    -- the user wants to be talked to rather than a property of an engine.
    work_mode TEXT,
    -- Engine every NEW chat opens on (e.g. 'grok'). NULL means the historic
    -- behaviour: a new chat sticks to whatever engine was used last.
    default_provider TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

// Cross-device sync for appearance/behavior toggles (theme, shader background,
// composer/sidebar toggles) that used to live only in that browser's
// localStorage and reset on every fresh install or new device.
export const USER_UI_PREFERENCES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_ui_preferences (
    user_id INTEGER PRIMARY KEY,
    preferences_json TEXT NOT NULL DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

// A saved chain of steps. Each step is { name, projectPath, prompt } and runs
// headlessly in its own project, so one chain can cross project boundaries.
export const PIPELINES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pipelines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    steps_json TEXT NOT NULL DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const PIPELINE_RUNS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pipeline_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pipeline_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    trigger TEXT NOT NULL DEFAULT 'manual',
    artifacts_dir TEXT,
    error TEXT,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME,
    FOREIGN KEY (pipeline_id) REFERENCES pipelines(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const PIPELINE_RUN_STEPS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pipeline_run_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL,
    step_index INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    project_path TEXT NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    session_id TEXT,
    output_preview TEXT NOT NULL DEFAULT '',
    error TEXT,
    started_at DATETIME,
    finished_at DATETIME,
    FOREIGN KEY (run_id) REFERENCES pipeline_runs(id) ON DELETE CASCADE
);
`;

// A recurring run owned by the app itself. os_label ties the row to whatever the
// host scheduler created (launchd label on macOS, systemd timer unit on Linux),
// so the two can be reconciled after a crash or a manual deletion.
export const SCHEDULES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'prompt',
    project_path TEXT,
    prompt TEXT NOT NULL DEFAULT '',
    pipeline_id INTEGER,
    hour INTEGER NOT NULL,
    minute INTEGER NOT NULL,
    weekdays TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    os_label TEXT,
    last_run_at DATETIME,
    last_status TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (pipeline_id) REFERENCES pipelines(id) ON DELETE SET NULL
);
`;

// One Telegram chat bound to one app user. The binding is what grants access:
// an unbound chat gets nothing, so a stranger who finds the bot cannot reach
// any project.
export const TELEGRAM_BINDINGS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS telegram_bindings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    chat_id TEXT NOT NULL UNIQUE,
    telegram_username TEXT,
    telegram_user_id TEXT,
    project_path TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

// Append-only record of every run this installation performed, and what it cost.
//
// Two questions had no answer before this table existed:
//   1. "What did the agent do last night?" — unattended runs (schedules,
//      pipelines, Telegram) leave no trace anywhere.
//   2. "Where did the money go?" — token counts existed per session, but never
//      attributed to a run, a trigger or a project.
//
// `actor` is deliberately separate from `user_id`: a schedule runs *on behalf
// of* a user, but that user did not start it. Collapsing the two makes the
// central audit question unanswerable.
//
// `run_id` rather than `session_id` is the unit of grouping — one session hosts
// dozens of runs, and the feed answers "what did this one run do".
//
// Money is stored as integer micro-USD. Summing floats across thousands of rows
// drifts, and this number is what a spend cap will eventually be compared to.
export const AUDIT_LOG_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    day_msk TEXT NOT NULL,
    user_id INTEGER,
    actor TEXT NOT NULL,
    project_id TEXT,
    project_path TEXT,
    session_id TEXT,
    run_id TEXT,
    event TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    tool_name TEXT,
    detail TEXT NOT NULL DEFAULT '',
    outcome TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    cache_read INTEGER NOT NULL DEFAULT 0,
    cache_write_5m INTEGER NOT NULL DEFAULT 0,
    cache_write_1h INTEGER NOT NULL DEFAULT 0,
    cost_micro_usd INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
`;

// An audit log that can be edited is not an audit log. UPDATE and DELETE are
// refused at the database level, so neither a bug nor a future feature can
// quietly rewrite history — only the file itself can be tampered with, and that
// is outside what the app can defend against.
export const AUDIT_LOG_GUARD_SQL = `
CREATE TRIGGER IF NOT EXISTS audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
`;

// Indexes and the idempotency guard, kept next to the table so migrations and
// fresh installs apply exactly the same set.
//
// The unique index on run.finish is what makes metering safe to retry: a run
// that is re-reported (transient retry, reconnect) cannot bill twice.
export const AUDIT_LOG_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_audit_day ON audit_log(day_msk, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_run ON audit_log(run_id);
CREATE INDEX IF NOT EXISTS idx_audit_project ON audit_log(project_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user_day ON audit_log(user_id, day_msk);
CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_run_finish
    ON audit_log(run_id) WHERE event = 'run.finish' AND run_id IS NOT NULL;
`;

// Short-lived codes a user pastes into the bot to prove the chat is theirs.
export const TELEGRAM_LINK_CODES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS telegram_link_codes (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

// "Ждут тебя": the persisted status of every app session (working / waiting /
// done / failed). The run registry lives in memory for five minutes; this row
// is what survives a page reload and a server restart. `user_id` is who
// started the last run; visibility is decided by project access, not by it.
// No foreign keys on purpose: a status row must never block deleting a user
// or a session, and orphans are filtered out by the list query.
export const SESSION_ATTENTION_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_attention (
    session_id TEXT PRIMARY KEY NOT NULL,
    user_id INTEGER,
    project_id TEXT,
    provider TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    detail_json TEXT,
    updated_at TEXT NOT NULL,
    -- Last model output of the session (prompt-cache timer); NULL = unknown.
    last_model_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_attention_state ON session_attention(state);
`;

// Per-user "I have looked at this session" marks. Unread = the status row was
// updated after the user's seen_at; kept per user so one employee opening a
// session does not clear it for another.
export const SESSION_ATTENTION_SEEN_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_attention_seen (
    user_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (user_id, session_id)
);
`;

// Threads (тредов агента): a token per run of a chat lets the Neo3 MCP server
// act for that chat's user. Only the SHA-256 of the token is stored. Valid
// while the run is going and 24 hours after it ended (`expires_at` is set at
// the end; runs cut short by a restart get it at the next boot).
export const THREAD_TOKENS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS thread_tokens (
    token_hash TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    permission_mode TEXT,
    issued_at TEXT NOT NULL,
    expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_thread_tokens_session ON thread_tokens(session_id);
`;

// Threads opened by an agent: one row per thread chat (the link itself lives
// in sessions.parent_session_id). `seen_at` — the parent already read the
// settled result through thread_status; `notified_at` — included in the
// automatic «Треды готовы» message. Both reset when the thread runs again.
export const SESSION_THREADS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_threads (
    thread_session_id TEXT PRIMARY KEY NOT NULL,
    parent_session_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    model TEXT,
    permission_mode TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT NOT NULL,
    seen_at TEXT,
    notified_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_threads_parent ON session_threads(parent_session_id);
`;

// Auto-relay («Авто-перенос»): per chat. `enabled` — the switch (off by
// default); `state` — NULL idle, 'collecting' (the handoff request is running
// in the chat), 'creating' (the note is being checked / the continuation
// created), 'done' (moved — at most once per chat), 'failed' (told once, the
// switch went off). `nonce` tags the request; `child_session_id` is the
// continuation; `baseline_json` — a continuation's measures after its first
// turn (it must grow past them before it moves again). No foreign keys, same
// reason as session_attention.
export const SESSION_AUTO_RELAY_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_auto_relay (
    session_id TEXT PRIMARY KEY NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    state TEXT,
    nonce TEXT,
    user_id INTEGER,
    child_session_id TEXT,
    error TEXT,
    baseline_json TEXT,
    manual INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
`;

// One-time answer buttons (push actions, Telegram callbacks). The token itself
// is the right to answer: 16 random bytes, bound to one user, one pending
// request and one choice, valid for 24 hours. Answering a request by any
// channel spends every token of that request. No foreign keys, same reason as
// session_attention: a stale button must never block deleting anything.
export const ANSWER_TOKENS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS answer_tokens (
    token TEXT PRIMARY KEY NOT NULL,
    request_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    choice_id TEXT NOT NULL,
    label TEXT NOT NULL,
    decision_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_answer_tokens_request ON answer_tokens(request_id);
`;

// Vault-note suggestions (memory-suggestions): one row per app session, so a
// session is reviewed by the local model at most once. `status`:
//   ineligible — quiet but not worth a look (re-checked only after new activity,
//                tracked by source_updated_at);
//   pending    — model failed, retried on the next tick (attempts < 3);
//   ready      — note proposed, shown in the session and the hub;
//   writing    — «Записать» claimed the row, file being created (ready → writing → written);
//   skipped    — model said not worth it; failed — 3 failed attempts;
//   written / dismissed — Dima pressed «Записать» / «Не надо».
// No foreign keys, same reason as session_attention.
export const MEMORY_SUGGESTIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS memory_suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL UNIQUE,
    user_id INTEGER,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    source_updated_at TEXT NOT NULL,
    title TEXT,
    folder TEXT,
    body TEXT,
    written_path TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_suggestions_status ON memory_suggestions(status);
`;

export const SIDEBAR_GROUPS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sidebar_groups (
 id TEXT PRIMARY KEY NOT NULL,
 user_id INTEGER NOT NULL,
 name TEXT NOT NULL,
 position INTEGER NOT NULL DEFAULT 0,
 collapsed INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sidebar_groups_user ON sidebar_groups(user_id);
CREATE TABLE IF NOT EXISTS sidebar_group_items (
 group_id TEXT NOT NULL,
 item_type TEXT NOT NULL CHECK (item_type IN ('project','session')),
 item_id TEXT NOT NULL,
 position INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY (group_id, item_type, item_id),
 FOREIGN KEY (group_id) REFERENCES sidebar_groups(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS session_pins (
 user_id INTEGER NOT NULL,
 session_id TEXT NOT NULL,
 pinned_at TEXT NOT NULL,
 PRIMARY KEY (user_id, session_id)
);
`;

// «Доска целей»: the user's own goals/tasks, optionally tied to a project and a chat.
// done_at NULL = on the board; deleting a row is «Стереть».
export const GOALS_BOARD_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS goals_board (
 id TEXT PRIMARY KEY NOT NULL,
 user_id INTEGER NOT NULL,
 text TEXT NOT NULL,
 project_id TEXT,
 session_id TEXT,
 position INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL,
 done_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_goals_board_user ON goals_board(user_id, done_at);
`;

// «Браузер вживую»: which page of the Neo3 browser a chat shows on the workbench canvas.
// `window_id` is left from the Safari version (always 0 now); rows without `page_id` are ignored.
export const SAFARI_LIVE_BINDINGS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS safari_live_bindings (
 session_id TEXT PRIMARY KEY,
 window_id INTEGER NOT NULL,
 title TEXT NOT NULL DEFAULT '',
 bound_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 page_id TEXT,
 url TEXT
);
`;

// «Очередь сообщений»: the one message a chat holds while its agent is busy
// (queued-messages module). The server sends it when the turn ends, so no tab
// has to be open. `hold_reason` NULL = goes out by itself; `send_now` = the
// user asked to interrupt the turn and send. No foreign keys, same reason as
// session_attention.
export const SESSION_QUEUED_MESSAGES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_queued_messages (
    session_id TEXT PRIMARY KEY NOT NULL,
    user_id INTEGER,
    content TEXT NOT NULL,
    options_json TEXT,
    images_json TEXT,
    hold_reason TEXT,
    last_error TEXT,
    send_now INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
`;

export const IMPROVEMENT_IDEAS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS improvement_ideas (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 session_id TEXT NOT NULL,
 project_path TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 text TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'proposed',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 vault_path TEXT,
 vault_error TEXT,
 UNIQUE(user_id, project_path, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_improvement_ideas_session ON improvement_ideas(session_id);
`;

// «Агенты»: named agents with a role, self-check rules, an engine and a
// project folder (agents module). One name per user, case-insensitive.
export const AGENTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agents (
 id TEXT PRIMARY KEY NOT NULL,
 user_id INTEGER NOT NULL,
 name TEXT NOT NULL,
 role TEXT NOT NULL,
 checks TEXT NOT NULL DEFAULT '',
 provider TEXT NOT NULL,
 model TEXT NOT NULL,
 effort TEXT,
 project_path TEXT NOT NULL,
 files TEXT NOT NULL DEFAULT '[]',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_user_name ON agents(user_id, name COLLATE NOCASE);
`;

// Agent memory with versions: every add or removal makes the next version
// (Vn = max(version_added, version_removed)); version n = rules alive at n.
export const AGENT_RULES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_rules (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 agent_id TEXT NOT NULL,
 text TEXT NOT NULL,
 added_by TEXT NOT NULL DEFAULT 'user',
 created_at TEXT NOT NULL,
 removed_at TEXT,
 version_added INTEGER NOT NULL,
 version_removed INTEGER,
 FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_rules_agent ON agent_rules(agent_id);
`;

// Which chat belongs to which agent (chat with an agent, agent thread, queue
// item). No foreign key to sessions: a chat row may be created later or gone.
export const AGENT_SESSIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_sessions (
 session_id TEXT PRIMARY KEY NOT NULL,
 agent_id TEXT NOT NULL,
 user_id INTEGER NOT NULL,
 created_at TEXT NOT NULL,
 FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent ON agent_sessions(agent_id);
`;

// «Конвейер»: a queue of items worked by an agent (agent-queue module).
export const AGENT_QUEUES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_queues (
 id TEXT PRIMARY KEY NOT NULL,
 user_id INTEGER NOT NULL,
 agent_id TEXT NOT NULL,
 title TEXT NOT NULL,
 template TEXT NOT NULL,
 parallel INTEGER NOT NULL DEFAULT 1,
 max_attempts INTEGER NOT NULL DEFAULT 2,
 status TEXT NOT NULL DEFAULT 'running',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 finished_at TEXT,
 notified_at TEXT,
 FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_queues_user ON agent_queues(user_id);
CREATE INDEX IF NOT EXISTS idx_agent_queues_status ON agent_queues(status);
CREATE TABLE IF NOT EXISTS agent_queue_items (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 queue_id TEXT NOT NULL,
 position INTEGER NOT NULL,
 input TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending',
 attempts INTEGER NOT NULL DEFAULT 0,
 pass INTEGER NOT NULL DEFAULT 1,
 verdict TEXT,
 reason TEXT,
 excerpt TEXT,
 session_id TEXT,
 manual INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL,
 FOREIGN KEY (queue_id) REFERENCES agent_queues(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_queue_items_queue ON agent_queue_items(queue_id, status, position);
`;

export const INIT_SCHEMA_SQL = `
-- Initialize authentication database
PRAGMA foreign_keys = ON;

${USER_TABLE_SCHEMA_SQL}
-- Indexes for performance for user lookups
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
-- NOTE: idx_users_active is created in migrations, after is_active is added.
-- Creating it here crashes the server on upgraded installs whose users table predates
-- that column — CREATE TABLE IF NOT EXISTS leaves the old shape untouched.

${API_KEYS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_api_keys_key ON api_keys(api_key);
CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys(is_active);

${USER_CREDENTIALS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_credentials_user_id ON user_credentials(user_id);
CREATE INDEX IF NOT EXISTS idx_user_credentials_type ON user_credentials(credential_type);
CREATE INDEX IF NOT EXISTS idx_user_credentials_active ON user_credentials(is_active);

${USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_notification_preferences_user_id ON user_notification_preferences(user_id);

${VAPID_KEYS_TABLE_SCHEMA_SQL}

${PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id);

${NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_user_channel ON notification_channel_endpoints(user_id, channel);
CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_enabled ON notification_channel_endpoints(enabled);

${PROJECTS_TABLE_SCHEMA_SQL}
-- NOTE: These indexes are created in migrations after legacy table-shape repairs.
-- Creating them here can fail on upgraded installs where projects lacks those columns.

${USER_PROJECT_ACCESS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_project_access_user_id ON user_project_access(user_id);
CREATE INDEX IF NOT EXISTS idx_user_project_access_project_id ON user_project_access(project_id);

${SESSIONS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_session_ids_lookup ON sessions(session_id);
-- NOTE: This index is created in migrations after sessions is rebuilt to include project_path.
-- Creating it here can fail on upgraded installs where the legacy sessions table has no project_path.

${USER_PROVIDER_PREFERENCES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_provider_preferences_user_id ON user_provider_preferences(user_id);

${USER_UI_PREFERENCES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_ui_preferences_user_id ON user_ui_preferences(user_id);

${PIPELINES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_pipelines_user_id ON pipelines(user_id);

${PIPELINE_RUNS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_pipeline_id ON pipeline_runs(pipeline_id);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_user_id ON pipeline_runs(user_id);

${PIPELINE_RUN_STEPS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_pipeline_run_steps_run_id ON pipeline_run_steps(run_id);

${SCHEDULES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_schedules_user_id ON schedules(user_id);
CREATE INDEX IF NOT EXISTS idx_schedules_enabled ON schedules(enabled);

${TELEGRAM_BINDINGS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_telegram_bindings_chat_id ON telegram_bindings(chat_id);
CREATE INDEX IF NOT EXISTS idx_telegram_bindings_user_id ON telegram_bindings(user_id);

${TELEGRAM_LINK_CODES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_telegram_link_codes_user_id ON telegram_link_codes(user_id);

${AUDIT_LOG_TABLE_SCHEMA_SQL}
${AUDIT_LOG_INDEXES_SQL}
${AUDIT_LOG_GUARD_SQL}

${SESSION_ATTENTION_TABLE_SCHEMA_SQL}
${SESSION_ATTENTION_SEEN_TABLE_SCHEMA_SQL}

${ANSWER_TOKENS_TABLE_SCHEMA_SQL}

${THREAD_TOKENS_TABLE_SCHEMA_SQL}
${SESSION_THREADS_TABLE_SCHEMA_SQL}
${SESSION_AUTO_RELAY_TABLE_SCHEMA_SQL}

${MEMORY_SUGGESTIONS_TABLE_SCHEMA_SQL}
${IMPROVEMENT_IDEAS_TABLE_SCHEMA_SQL}
${SIDEBAR_GROUPS_TABLE_SCHEMA_SQL}
${GOALS_BOARD_TABLE_SCHEMA_SQL}
${SAFARI_LIVE_BINDINGS_TABLE_SCHEMA_SQL}
${SESSION_QUEUED_MESSAGES_TABLE_SCHEMA_SQL}
${AGENTS_TABLE_SCHEMA_SQL}
${AGENT_RULES_TABLE_SCHEMA_SQL}
${AGENT_SESSIONS_TABLE_SCHEMA_SQL}
${AGENT_QUEUES_TABLE_SCHEMA_SQL}

${LAST_SCANNED_AT_SQL}

${APP_CONFIG_TABLE_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS run_durations (
    run_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    answer_hash TEXT NOT NULL,
    thinking_ms INTEGER DEFAULT NULL CHECK (thinking_ms IS NULL OR thinking_ms >= 0),
    FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_run_durations_session ON run_durations(session_id);

${WORKSPACE_RECORDS_SCHEMA_SQL}
`;
