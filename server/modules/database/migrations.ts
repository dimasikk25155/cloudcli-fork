import { Database } from 'better-sqlite3';

import {
  WORKSPACE_RECORDS_SCHEMA_SQL,
  AGENT_QUEUES_TABLE_SCHEMA_SQL,
  AGENT_RULES_TABLE_SCHEMA_SQL,
  AGENT_SESSIONS_TABLE_SCHEMA_SQL,
  AGENTS_TABLE_SCHEMA_SQL,
  ANSWER_TOKENS_TABLE_SCHEMA_SQL,
  APP_CONFIG_TABLE_SCHEMA_SQL,
  AUDIT_LOG_GUARD_SQL,
  AUDIT_LOG_INDEXES_SQL,
  AUDIT_LOG_TABLE_SCHEMA_SQL,
  LAST_SCANNED_AT_SQL,
  MEMORY_SUGGESTIONS_TABLE_SCHEMA_SQL,
  IMPROVEMENT_IDEAS_TABLE_SCHEMA_SQL,
  NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL,
  PROJECTS_TABLE_SCHEMA_SQL,
  PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL,
  SAFARI_LIVE_BINDINGS_TABLE_SCHEMA_SQL,
  SESSION_ATTENTION_SEEN_TABLE_SCHEMA_SQL,
  SIDEBAR_GROUPS_TABLE_SCHEMA_SQL,
  GOALS_BOARD_TABLE_SCHEMA_SQL,
  SESSION_ATTENTION_TABLE_SCHEMA_SQL,
  SESSION_AUTO_RELAY_TABLE_SCHEMA_SQL,
  SESSION_QUEUED_MESSAGES_TABLE_SCHEMA_SQL,
  SESSION_THREADS_TABLE_SCHEMA_SQL,
  SESSIONS_TABLE_SCHEMA_SQL,
  THREAD_TOKENS_TABLE_SCHEMA_SQL,
  USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL,
  USER_PROJECT_ACCESS_TABLE_SCHEMA_SQL,
  VAPID_KEYS_TABLE_SCHEMA_SQL,
} from '@/modules/database/schema.js';

const SQLITE_UUID_SQL = `
lower(hex(randomblob(4))) || '-' ||
lower(hex(randomblob(2))) || '-' ||
lower(hex(randomblob(2))) || '-' ||
lower(hex(randomblob(2))) || '-' ||
lower(hex(randomblob(6)))
`;

type TableInfoRow = {
  name: string;
  pk: number;
};

const addColumnToTableIfNotExists = (
  db: Database,
  tableName: string,
  columnNames: string[],
  columnName: string,
  columnType: string
) => {
  if (!columnNames.includes(columnName)) {
    console.log(`Running migration: Adding ${columnName} column to ${tableName} table`);
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnType}`);
  }
};

const tableExists = (db: Database, tableName: string): boolean =>
  Boolean(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName)
  );

const getTableInfo = (db: Database, tableName: string): TableInfoRow[] =>
  db.prepare(`PRAGMA table_info(${tableName})`).all() as TableInfoRow[];

const migrateLegacySessionNames = (db: Database): void => {
  const hasLegacySessionNamesTable = tableExists(db, 'session_names');
  const hasSessionsTable = tableExists(db, 'sessions');

  if (!hasLegacySessionNamesTable) {
    return;
  }

  if (hasSessionsTable) {
    console.log('Running migration: Merging session_names into sessions');
    db.exec(`
      INSERT INTO sessions (session_id, provider, custom_name, created_at, updated_at)
      SELECT
        session_id,
        COALESCE(provider, 'claude'),
        custom_name,
        COALESCE(created_at, CURRENT_TIMESTAMP),
        COALESCE(updated_at, CURRENT_TIMESTAMP)
      FROM session_names
      WHERE true
      ON CONFLICT(session_id) DO UPDATE SET
        provider = excluded.provider,
        custom_name = COALESCE(excluded.custom_name, sessions.custom_name),
        created_at = COALESCE(sessions.created_at, excluded.created_at),
        updated_at = COALESCE(excluded.updated_at, sessions.updated_at)
    `);
    db.exec('DROP TABLE session_names');
    return;
  }

  console.log('Running migration: Renaming session_names table to sessions');
  db.exec('ALTER TABLE session_names RENAME TO sessions');
};

const migrateLegacyWorkspaceTableIntoProjects = (db: Database): void => {
  db.exec(PROJECTS_TABLE_SCHEMA_SQL);

  if (!tableExists(db, 'workspace_original_paths')) {
    return;
  }

  console.log('Running migration: Migrating workspace_original_paths data into projects');
  db.exec(`
    INSERT INTO projects (project_id, project_path, custom_project_name, isStarred, isArchived)
    SELECT
      CASE
        WHEN workspace_id IS NULL OR trim(workspace_id) = ''
        THEN ${SQLITE_UUID_SQL}
        ELSE workspace_id
      END,
      workspace_path,
      custom_workspace_name,
      COALESCE(isStarred, 0),
      0
    FROM workspace_original_paths
    WHERE workspace_path IS NOT NULL AND trim(workspace_path) <> ''
    ON CONFLICT(project_path) DO UPDATE SET
      custom_project_name = COALESCE(projects.custom_project_name, excluded.custom_project_name),
      isStarred = COALESCE(projects.isStarred, excluded.isStarred)
  `);
};

const rebuildProjectsTableWithPrimaryKeySchema = (db: Database): void => {
  const hasProjectsTable = tableExists(db, 'projects');
  if (!hasProjectsTable) {
    db.exec(PROJECTS_TABLE_SCHEMA_SQL);
    return;
  }

  const projectsTableInfo = getTableInfo(db, 'projects');
  const columnNames = projectsTableInfo.map((column) => column.name);
  const hasProjectIdPrimaryKey = projectsTableInfo.some(
    (column) => column.name === 'project_id' && column.pk === 1,
  );

  if (hasProjectIdPrimaryKey) {
    addColumnToTableIfNotExists(db, 'projects', columnNames, 'custom_project_name', 'TEXT DEFAULT NULL');
    addColumnToTableIfNotExists(db, 'projects', columnNames, 'isStarred', 'BOOLEAN DEFAULT 0');
    addColumnToTableIfNotExists(db, 'projects', columnNames, 'isArchived', 'BOOLEAN DEFAULT 0');
    db.exec(`
      UPDATE projects
      SET project_id = ${SQLITE_UUID_SQL}
      WHERE project_id IS NULL OR trim(project_id) = ''
    `);
    return;
  }

  console.log('Running migration: Rebuilding projects table to enforce project_id primary key');

  const projectPathExpression = columnNames.includes('project_path')
    ? 'project_path'
    : columnNames.includes('workspace_path')
      ? 'workspace_path'
      : 'NULL';

  const customProjectNameExpression = columnNames.includes('custom_project_name')
    ? 'custom_project_name'
    : columnNames.includes('custom_workspace_name')
      ? 'custom_workspace_name'
      : 'NULL';

  const isStarredExpression = columnNames.includes('isStarred') ? 'COALESCE(isStarred, 0)' : '0';

  const isArchivedExpression = columnNames.includes('isArchived') ? 'COALESCE(isArchived, 0)' : '0';

  const projectIdExpression = columnNames.includes('project_id')
    ? `CASE
         WHEN project_id IS NULL OR trim(project_id) = ''
         THEN ${SQLITE_UUID_SQL}
         ELSE project_id
       END`
    : SQLITE_UUID_SQL;

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN TRANSACTION');
    db.exec('DROP TABLE IF EXISTS projects__new');
    db.exec(`
      CREATE TABLE projects__new (
        project_id TEXT PRIMARY KEY NOT NULL,
        project_path TEXT NOT NULL UNIQUE,
        custom_project_name TEXT DEFAULT NULL,
        isStarred BOOLEAN DEFAULT 0,
        isArchived BOOLEAN DEFAULT 0
      )
    `);
    db.exec(`
      WITH source_rows AS (
        SELECT
          ${projectPathExpression} AS project_path,
          ${customProjectNameExpression} AS custom_project_name,
          ${isStarredExpression} AS isStarred,
          ${isArchivedExpression} AS isArchived,
          ${projectIdExpression} AS candidate_project_id,
          rowid AS source_rowid
        FROM projects
        WHERE ${projectPathExpression} IS NOT NULL AND trim(${projectPathExpression}) <> ''
      ),
      deduped_paths AS (
        SELECT
          project_path,
          custom_project_name,
          isStarred,
          isArchived,
          candidate_project_id,
          source_rowid,
          ROW_NUMBER() OVER (PARTITION BY project_path ORDER BY source_rowid) AS project_path_rank
        FROM source_rows
      ),
      prepared_rows AS (
        SELECT
          CASE
            WHEN ROW_NUMBER() OVER (PARTITION BY candidate_project_id ORDER BY source_rowid) = 1
            THEN candidate_project_id
            ELSE ${SQLITE_UUID_SQL}
          END AS project_id,
          project_path,
          custom_project_name,
          isStarred,
          isArchived
        FROM deduped_paths
        WHERE project_path_rank = 1
      )
      INSERT INTO projects__new (
        project_id,
        project_path,
        custom_project_name,
        isStarred,
        isArchived
      )
      SELECT
        project_id,
        project_path,
        custom_project_name,
        isStarred,
        isArchived
      FROM prepared_rows
    `);
    db.exec('DROP TABLE projects');
    db.exec('ALTER TABLE projects__new RENAME TO projects');
    db.exec('COMMIT');
  } catch (migrationError) {
    db.exec('ROLLBACK');
    throw migrationError;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
};

const rebuildSessionsTableWithProjectSchema = (db: Database): void => {
  const hasSessions = tableExists(db, 'sessions');
  if (!hasSessions) {
    db.exec(SESSIONS_TABLE_SCHEMA_SQL);
    return;
  }

  const sessionsTableInfo = getTableInfo(db, 'sessions');
  const columnNames = sessionsTableInfo.map((column) => column.name);
  const primaryKeyColumns = sessionsTableInfo
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);

  const shouldRebuild =
    !columnNames.includes('project_path') ||
    primaryKeyColumns.length !== 1 ||
    primaryKeyColumns[0] !== 'session_id' ||
    !columnNames.includes('provider');

  if (!shouldRebuild) {
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'jsonl_path', 'TEXT');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'model', 'TEXT');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'effort', 'TEXT');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'isArchived', 'BOOLEAN DEFAULT 0');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'created_at', 'DATETIME');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'updated_at', 'DATETIME');
    db.exec('UPDATE sessions SET isArchived = COALESCE(isArchived, 0)');
    db.exec('UPDATE sessions SET created_at = COALESCE(created_at, CURRENT_TIMESTAMP)');
    db.exec('UPDATE sessions SET updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP)');
    return;
  }

  console.log('Running migration: Rebuilding sessions table to project-based schema');

  const projectPathExpression = columnNames.includes('project_path')
    ? 'project_path'
    : columnNames.includes('workspace_path')
      ? 'workspace_path'
      : 'NULL';

  const providerExpression = columnNames.includes('provider')
    ? "COALESCE(provider, 'claude')"
    : "'claude'";

  const customNameExpression = columnNames.includes('custom_name')
    ? 'custom_name'
    : 'NULL';

  const jsonlPathExpression = columnNames.includes('jsonl_path')
    ? 'jsonl_path'
    : 'NULL';

  const isArchivedExpression = columnNames.includes('isArchived')
    ? 'COALESCE(isArchived, 0)'
    : '0';

  const createdAtExpression = columnNames.includes('created_at')
    ? 'COALESCE(created_at, CURRENT_TIMESTAMP)'
    : 'CURRENT_TIMESTAMP';

  const updatedAtExpression = columnNames.includes('updated_at')
    ? 'COALESCE(updated_at, CURRENT_TIMESTAMP)'
    : 'CURRENT_TIMESTAMP';

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN TRANSACTION');
    db.exec('DROP TABLE IF EXISTS sessions__new');
    db.exec(`
      CREATE TABLE sessions__new (
        session_id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude',
        custom_name TEXT,
        project_path TEXT,
        jsonl_path TEXT,
        model TEXT,
        effort TEXT,
        isArchived BOOLEAN DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (session_id),
        FOREIGN KEY (project_path) REFERENCES projects(project_path)
        ON DELETE SET NULL
        ON UPDATE CASCADE
      )
    `);
    db.exec(`
      WITH source_rows AS (
        SELECT
          session_id,
          ${providerExpression} AS provider,
          ${customNameExpression} AS custom_name,
          ${projectPathExpression} AS project_path,
          ${jsonlPathExpression} AS jsonl_path,
          ${isArchivedExpression} AS isArchived,
          ${createdAtExpression} AS created_at,
          ${updatedAtExpression} AS updated_at,
          rowid AS source_rowid
        FROM sessions
        WHERE session_id IS NOT NULL AND trim(session_id) <> ''
      ),
      ranked_rows AS (
        SELECT
          session_id,
          provider,
          custom_name,
          project_path,
          jsonl_path,
          isArchived,
          created_at,
          updated_at,
          ROW_NUMBER() OVER (
            PARTITION BY session_id
            ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, source_rowid DESC
          ) AS session_rank
        FROM source_rows
      )
      INSERT INTO sessions__new (
        session_id,
        provider,
        custom_name,
        project_path,
        jsonl_path,
        model,
        effort,
        isArchived,
        created_at,
        updated_at
      )
      SELECT
        session_id,
        provider,
        custom_name,
        project_path,
        jsonl_path,
        NULL,
        NULL,
        isArchived,
        created_at,
        updated_at
      FROM ranked_rows
      WHERE session_rank = 1
    `);
    db.exec('DROP TABLE sessions');
    db.exec('ALTER TABLE sessions__new RENAME TO sessions');
    db.exec('COMMIT');
  } catch (migrationError) {
    db.exec('ROLLBACK');
    throw migrationError;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
};

/**
 * Adds the `provider_session_id` mapping column used by the session gateway.
 *
 * Rows that existed before this migration were always keyed directly by the
 * provider-native session id, so backfilling `provider_session_id` with
 * `session_id` keeps every legacy row resolvable through the new mapping.
 */
const addProviderSessionIdMapping = (db: Database): void => {
  const sessionsTableInfo = getTableInfo(db, 'sessions');
  const columnNames = sessionsTableInfo.map((column) => column.name);

  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'provider_session_id', 'TEXT');
  db.exec(`
    UPDATE sessions
    SET provider_session_id = session_id
    WHERE provider_session_id IS NULL
  `);
};

/**
 * Chat links (session-links): a session may hang off a parent session as its
 * continuation (`relay`) or as a thread (`thread`). Added after every sessions
 * rebuild above so both fresh and legacy tables end up with the columns.
 */
const addSessionLinkColumns = (db: Database): void => {
  const columnNames = getTableInfo(db, 'sessions').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'parent_session_id', 'TEXT');
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'relation', 'TEXT');
  // When the user last started a turn in this chat (sidebar order «по моим
  // сообщениям»); agent replies do not move it. NULL = never from Neo3.
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'last_prompt_at', 'TEXT');
};

/**
 * Adds the `role` column ('admin' | 'user'). This app was single-user until
 * now, so whichever user has the smallest id (the original owner, if any)
 * becomes admin — that keeps existing installs' access unchanged. New
 * installs mint their first admin explicitly via createUserWithRole in the
 * register route, not through this backfill.
 */
const addUserRoleColumn = (db: Database): void => {
  const usersTableInfo = getTableInfo(db, 'users');
  const columnNames = usersTableInfo.map((column) => column.name);

  addColumnToTableIfNotExists(db, 'users', columnNames, 'role', "TEXT NOT NULL DEFAULT 'user'");
  db.exec(`UPDATE users SET role = 'admin' WHERE id = (SELECT MIN(id) FROM users)`);
};

const ensureProjectsForSessionPaths = (db: Database): void => {
  if (!tableExists(db, 'sessions')) {
    return;
  }

  db.exec(`
    INSERT INTO projects (project_id, project_path, custom_project_name, isStarred, isArchived)
    SELECT
      ${SQLITE_UUID_SQL},
      project_path,
      NULL,
      0,
      0
    FROM sessions
    WHERE project_path IS NOT NULL AND trim(project_path) <> ''
    ON CONFLICT(project_path) DO NOTHING
  `);
};

export const runMigrations = (db: Database) => {
  db.exec(WORKSPACE_RECORDS_SCHEMA_SQL);
  try {
    const usersTableInfo = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
    const userColumnNames = usersTableInfo.map((column) => column.name);

    // is_active only ever existed in the fresh-install schema, so a database created
    // before it was introduced never gained the column — and the server crashed at
    // boot on `CREATE INDEX ... ON users(is_active)` long before reaching here.
    // The index moved out of INIT_SCHEMA_SQL for that reason; it is created below.
    addColumnToTableIfNotExists(db, 'users', userColumnNames, 'is_active', 'BOOLEAN DEFAULT 1');
    addColumnToTableIfNotExists(db, 'users', userColumnNames, 'git_name', 'TEXT');
    addColumnToTableIfNotExists(db, 'users', userColumnNames, 'git_email', 'TEXT');
    addColumnToTableIfNotExists(
      db,
      'users',
      userColumnNames,
      'has_completed_onboarding',
      'BOOLEAN DEFAULT 0'
    );
    addUserRoleColumn(db);
    db.exec('CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active)');

    db.exec(APP_CONFIG_TABLE_SCHEMA_SQL);
    db.exec(USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL);
    db.exec(VAPID_KEYS_TABLE_SCHEMA_SQL);
    db.exec(PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id)');
    db.exec(NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_user_channel ON notification_channel_endpoints(user_id, channel)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_enabled ON notification_channel_endpoints(enabled)');

    db.exec(PROJECTS_TABLE_SCHEMA_SQL);
    rebuildProjectsTableWithPrimaryKeySchema(db);

    db.exec(USER_PROJECT_ACCESS_TABLE_SCHEMA_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_user_project_access_user_id ON user_project_access(user_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_user_project_access_project_id ON user_project_access(project_id)');

    migrateLegacyWorkspaceTableIntoProjects(db);
    rebuildSessionsTableWithProjectSchema(db);
    migrateLegacySessionNames(db);
    addProviderSessionIdMapping(db);
    addSessionLinkColumns(db);
    ensureProjectsForSessionPaths(db);

    db.exec('CREATE INDEX IF NOT EXISTS idx_session_ids_lookup ON sessions(session_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_provider_session_id ON sessions(provider_session_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_project_path ON sessions(project_path)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_is_archived ON sessions(isArchived)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_parent_session_id ON sessions(parent_session_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_is_starred ON projects(isStarred)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_is_archived ON projects(isArchived)');

    db.exec('DROP INDEX IF EXISTS idx_session_names_lookup');
    db.exec('DROP INDEX IF EXISTS idx_sessions_workspace_path');
    db.exec('DROP INDEX IF EXISTS idx_workspace_original_paths_is_starred');
    db.exec('DROP INDEX IF EXISTS idx_workspace_original_paths_workspace_id');

    if (tableExists(db, 'workspace_original_paths')) {
      console.log('Running migration: Dropping legacy workspace_original_paths table');
      db.exec('DROP TABLE workspace_original_paths');
    }

    // Work mode a new chat starts in. The table itself is created by
    // INIT_SCHEMA_SQL with `IF NOT EXISTS`, so databases predating this column
    // would never gain it without an explicit ALTER.
    if (tableExists(db, 'user_provider_preferences')) {
      const preferencesColumnNames = getTableInfo(db, 'user_provider_preferences').map((column) => column.name);
      addColumnToTableIfNotExists(db, 'user_provider_preferences', preferencesColumnNames, 'work_mode', 'TEXT');
      // Engine every new chat opens on; NULL keeps the historic "sticks to the
      // last used engine" behaviour.
      addColumnToTableIfNotExists(db, 'user_provider_preferences', preferencesColumnNames, 'default_provider', 'TEXT');
    }

    // Telegram id of whoever sent /start: answer buttons in a group are
    // accepted from that person only. Older bindings keep NULL (username fallback).
    if (tableExists(db, 'telegram_bindings')) {
      const telegramColumnNames = getTableInfo(db, 'telegram_bindings').map((column) => column.name);
      addColumnToTableIfNotExists(db, 'telegram_bindings', telegramColumnNames, 'telegram_user_id', 'TEXT');
    }

    // Audit log. Created here as well as in INIT_SCHEMA_SQL so that an existing
    // ~/.cloudcli/auth.db gains the table (and its append-only triggers) on
    // upgrade — `CREATE TABLE IF NOT EXISTS` in the init script does nothing for
    // a database that already exists.
    db.exec(AUDIT_LOG_TABLE_SCHEMA_SQL);
    db.exec(AUDIT_LOG_INDEXES_SQL);
    db.exec(AUDIT_LOG_GUARD_SQL);

    // "Ждут тебя" session status — same reason as the audit log above: an
    // existing auth.db only gains new tables through an explicit migration.
    db.exec(SESSION_ATTENTION_TABLE_SCHEMA_SQL);
    db.exec(SESSION_ATTENTION_SEEN_TABLE_SCHEMA_SQL);
    // Prompt-cache timer: when the model last answered in the session.
    const attentionColumnNames = getTableInfo(db, 'session_attention').map((column) => column.name);
    addColumnToTableIfNotExists(db, 'session_attention', attentionColumnNames, 'last_model_at', 'TEXT');

    // One-time answer buttons for push / Telegram (pending-answers).
    db.exec(ANSWER_TOKENS_TABLE_SCHEMA_SQL);

    // Agent threads: run tokens and the thread list (threads module).
    db.exec(THREAD_TOKENS_TABLE_SCHEMA_SQL);
    db.exec(SESSION_THREADS_TABLE_SCHEMA_SQL);

    // Auto-relay switch and progress per chat (auto-relay module).
    db.exec(SESSION_AUTO_RELAY_TABLE_SCHEMA_SQL);
    const autoRelayColumnNames = getTableInfo(db, 'session_auto_relay').map((column) => column.name);
    addColumnToTableIfNotExists(db, 'session_auto_relay', autoRelayColumnNames, 'baseline_json', 'TEXT');
    addColumnToTableIfNotExists(db, 'session_auto_relay', autoRelayColumnNames, 'manual', 'INTEGER NOT NULL DEFAULT 0');

    // Vault-note suggestions (memory-suggestions).
    db.exec(MEMORY_SUGGESTIONS_TABLE_SCHEMA_SQL);
    db.exec(IMPROVEMENT_IDEAS_TABLE_SCHEMA_SQL);
    // Sidebar groups and chat pins (sidebar-groups module).
    db.exec(SIDEBAR_GROUPS_TABLE_SCHEMA_SQL);
    // «Доска целей» (goals-board module).
    db.exec(GOALS_BOARD_TABLE_SCHEMA_SQL);
    // «Браузер вживую»: chat → browser page binding (safari-live module). Older tables
    // (Safari windows) gain the page and its last address; their old rows are ignored.
    db.exec(SAFARI_LIVE_BINDINGS_TABLE_SCHEMA_SQL);
    const safariLiveColumnNames = getTableInfo(db, 'safari_live_bindings').map((column) => column.name);
    addColumnToTableIfNotExists(db, 'safari_live_bindings', safariLiveColumnNames, 'page_id', 'TEXT');
    addColumnToTableIfNotExists(db, 'safari_live_bindings', safariLiveColumnNames, 'url', 'TEXT');
    // «Очередь сообщений»: one queued message per chat, sent by the server (queued-messages module).
    db.exec(SESSION_QUEUED_MESSAGES_TABLE_SCHEMA_SQL);
    // «Агенты» and «Конвейер» (agents, agent-queue modules).
    db.exec(AGENTS_TABLE_SCHEMA_SQL);
    db.exec(AGENT_RULES_TABLE_SCHEMA_SQL);
    db.exec(AGENT_SESSIONS_TABLE_SCHEMA_SQL);
    db.exec(AGENT_QUEUES_TABLE_SCHEMA_SQL);
    // Routines: a schedule may run as an agent and send its result to Dima
    // (schedules module). The table predates these columns on every install.
    if (tableExists(db, 'schedules')) {
      const scheduleColumnNames = getTableInfo(db, 'schedules').map((column) => column.name);
      addColumnToTableIfNotExists(db, 'schedules', scheduleColumnNames, 'agent_id', 'TEXT');
      addColumnToTableIfNotExists(db, 'schedules', scheduleColumnNames, 'notify', 'INTEGER NOT NULL DEFAULT 0');
      addColumnToTableIfNotExists(db, 'schedules', scheduleColumnNames, 'last_result', 'TEXT');
      addColumnToTableIfNotExists(db, 'schedules', scheduleColumnNames, 'notified_at', 'TEXT');
    }

    // «Время размышления»: time the model spent thinking in a run. Older
    // run_durations tables only gain the column here (NULL = not measured).
    if (tableExists(db, 'run_durations')) {
      const runDurationColumnNames = getTableInfo(db, 'run_durations').map((column) => column.name);
      addColumnToTableIfNotExists(db, 'run_durations', runDurationColumnNames, 'thinking_ms', 'INTEGER DEFAULT NULL');
    }

    db.exec(LAST_SCANNED_AT_SQL);
    console.log('Database migrations completed successfully');
  } catch (error: any) {
    console.error('Error running migrations:', error.message);
    throw error;
  }
};
