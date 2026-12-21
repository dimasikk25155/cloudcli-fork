import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronRight,
  Folder,
  Loader2,
  MessageSquare,
  RefreshCw,
  User,
  Users,
} from 'lucide-react';

import {
  fetchUsageBreakdown,
  formatActivityMsk,
  formatLimitPct,
  formatResetMsk,
  type BreakdownRange,
  type PoolLimitSummary,
  type ProjectBreakdownItem,
  type SessionBreakdownItem,
  type UsageBreakdownData,
  type UserBreakdownItem,
} from '../../../../utils/usageBreakdown';
import { formatTokensShort, formatUsd } from '../../../../utils/usageHistory';

const RANGE_OPTIONS: Array<{ value: BreakdownRange; label: string }> = [
  { value: 'week', label: 'Неделя лимита' },
  { value: 'today', label: 'Сегодня' },
  { value: '7d', label: '7 дней' },
  { value: '30d', label: '30 дней' },
];

function pluralRuns(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ход`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} хода`;
  return `${n} ходов`;
}

function pluralProjects(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} проект`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} проекта`;
  return `${n} проектов`;
}

function pluralSessions(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} сессия`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} сессии`;
  return `${n} сессий`;
}

function barTone(pct: number | null): string {
  if (pct === null) return 'bg-primary';
  if (pct >= 85) return 'bg-rose-500';
  if (pct >= 65) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function PoolCard({ title, pool }: { title: string; pool: PoolLimitSummary }) {
  const weeklyUsed = pool.weeklyUsedPct;
  const fiveHourUsed = pool.fiveHourUsedPct;
  const weeklyReset = formatResetMsk(pool.weeklyResetsAt);
  const fiveHourReset = formatResetMsk(pool.fiveHourResetsAt);

  return (
    <div className="rounded-xl border border-border/60 bg-muted/20 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold text-foreground">{title}</span>
        {weeklyUsed !== null && (
          <span className="shrink-0 font-mono text-xs font-semibold text-foreground">
            {formatLimitPct(weeklyUsed)} нед.
          </span>
        )}
      </div>

      {weeklyUsed !== null && (
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
          <div
            className={`h-full rounded-full transition-all ${barTone(weeklyUsed)}`}
            style={{ width: `${Math.min(100, Math.max(0, weeklyUsed))}%` }}
          />
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
        <span>
          {pool.weeklyRemainingPct !== null ? `ост. ${formatLimitPct(pool.weeklyRemainingPct)}` : ''}
          {weeklyReset ? ` · сброс ${weeklyReset}` : ''}
        </span>
        {fiveHourUsed !== null && (
          <span className="font-mono">
            5ч: {formatLimitPct(fiveHourUsed)}
            {fiveHourReset ? ` (${fiveHourReset})` : ''}
          </span>
        )}
      </div>

      {pool.estimatedWeeklyBudgetUsd !== null && pool.estimatedWeeklyBudgetUsd > 0 && (
        <p className="mt-1 text-[10px] text-muted-foreground/80">
          100% нед. ≈ {formatUsd(pool.estimatedWeeklyBudgetUsd)} по тарифам API
        </p>
      )}
    </div>
  );
}

function MetricColumn({
  weeklyLimitPct,
  thirdPartyLimitPct,
  sharePct,
  costUsd,
  priced,
  tokens,
  compact = false,
}: {
  weeklyLimitPct: number | null;
  thirdPartyLimitPct: number | null;
  sharePct: number;
  costUsd: number;
  priced: boolean;
  tokens: number;
  compact?: boolean;
}) {
  const limitLabel = formatLimitPct(weeklyLimitPct);
  const tpLabel = thirdPartyLimitPct && thirdPartyLimitPct > 0 ? formatLimitPct(thirdPartyLimitPct) : null;
  const usdLabel = priced ? `≈${formatUsd(costUsd)}` : '—';

  return (
    <div className="shrink-0 text-right">
      <div className="flex items-baseline justify-end gap-2">
        {limitLabel !== null ? (
          <span
            className={`font-mono font-semibold text-foreground ${compact ? 'text-xs' : 'text-sm'}`}
            title="Оценка доли недельного лимита пула Gemini Models"
          >
            {limitLabel}
            <span className="ml-0.5 text-[10px] font-normal text-muted-foreground">лимита</span>
          </span>
        ) : (
          <span className={`font-mono font-semibold text-foreground ${compact ? 'text-xs' : 'text-sm'}`}>
            {formatLimitPct(sharePct) ?? '0%'}
          </span>
        )}
        <span
          className={`font-mono font-semibold text-emerald-500 ${compact ? 'text-xs' : 'text-sm'}`}
          title="Сколько это стоило бы по публичным тарифам API"
        >
          {usdLabel}
        </span>
      </div>
      <div className="mt-0.5 flex items-center justify-end gap-1.5 font-mono text-[11px] text-muted-foreground">
        {limitLabel !== null && <span>{formatLimitPct(sharePct)} доли</span>}
        {limitLabel !== null && <span>·</span>}
        <span>{formatTokensShort(tokens)}</span>
        {tpLabel && (
          <span className="rounded bg-primary/10 px-1 py-0.2 text-[10px] text-primary">
            Claude {tpLabel}
          </span>
        )}
      </div>
    </div>
  );
}

function SessionRow({ session }: { session: SessionBreakdownItem }) {
  const displayTitle = session.title || `Сессия ${session.sessionId.slice(0, 8)}`;
  const activity = formatActivityMsk(session.lastActivity);

  return (
    <div className="flex items-center justify-between gap-3 border-b border-border/40 px-3 py-2 last:border-b-0">
      <div className="flex min-w-0 items-center gap-2.5">
        <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-foreground" title={displayTitle}>
            {displayTitle}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">
            {session.model || session.provider || '—'} · {pluralRuns(session.runs)}
            {activity ? ` · ${activity}` : ''}
          </p>
        </div>
      </div>
      <MetricColumn
        weeklyLimitPct={session.weeklyLimitPct}
        thirdPartyLimitPct={session.thirdPartyLimitPct}
        sharePct={session.sharePct}
        costUsd={session.costUsd}
        priced={session.priced}
        tokens={session.tokens}
        compact
      />
    </div>
  );
}

function ProjectNode({
  project,
  expanded,
  onToggle,
}: {
  project: ProjectBreakdownItem;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="border-b border-border/50 last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/30"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <ChevronRight
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
              expanded ? 'rotate-90 text-foreground' : ''
            }`}
          />
          <Folder className="h-4 w-4 shrink-0 text-primary/80" />
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-foreground" title={project.projectPath || project.project}>
              {project.project}
            </p>
            <p className="truncate text-[11px] text-muted-foreground">
              {pluralSessions(project.sessions.length)} · {pluralRuns(project.runs)}
            </p>
          </div>
        </div>
        <MetricColumn
          weeklyLimitPct={project.weeklyLimitPct}
          thirdPartyLimitPct={project.thirdPartyLimitPct}
          sharePct={project.sharePct}
          costUsd={project.costUsd}
          priced={project.priced}
          tokens={project.tokens}
          compact
        />
      </button>

      {expanded && project.sessions.length > 0 && (
        <div className="ml-5 mr-2 mb-2 overflow-hidden rounded-xl border border-border/50 bg-background/60">
          {project.sessions.map((session) => (
            <SessionRow key={session.sessionId} session={session} />
          ))}
        </div>
      )}
    </div>
  );
}

function UserNode({
  user,
  expanded,
  onToggle,
  expandedProjects,
  onToggleProject,
}: {
  user: UserBreakdownItem;
  expanded: boolean;
  onToggle: () => void;
  expandedProjects: Set<string>;
  onToggleProject: (projectKey: string) => void;
}) {
  const userKey = user.userId !== null ? `u:${user.userId}` : `u:${user.username}`;
  const barWidth = Math.min(100, Math.max(2, user.sharePct));

  return (
    <div className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ChevronRight
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
              expanded ? 'rotate-90 text-foreground' : ''
            }`}
          />
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
            <User className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">{user.username}</span>
              {user.isAdmin && (
                <span className="rounded-md bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  админ
                </span>
              )}
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {pluralProjects(user.projects.length)} · {pluralRuns(user.runs)}
            </p>
            <div className="mt-1.5 h-1 w-full max-w-[14rem] overflow-hidden rounded-full bg-border/50">
              <div
                className="h-full rounded-full bg-primary/80"
                style={{ width: `${barWidth}%` }}
              />
            </div>
          </div>
        </div>

        <MetricColumn
          weeklyLimitPct={user.weeklyLimitPct}
          thirdPartyLimitPct={user.thirdPartyLimitPct}
          sharePct={user.sharePct}
          costUsd={user.costUsd}
          priced={user.priced}
          tokens={user.tokens}
        />
      </button>

      {expanded && user.projects.length > 0 && (
        <div className="ml-6 mr-3 mb-3 overflow-hidden rounded-xl border border-border/60 bg-muted/15">
          {user.projects.map((project) => {
            const pKey = `${userKey}::${project.projectPath ?? project.project}`;
            return (
              <ProjectNode
                key={pKey}
                project={project}
                expanded={expandedProjects.has(pKey)}
                onToggle={() => onToggleProject(pKey)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Pure presentation component so SSR/unit tests can render it directly without
 * network calls, while the default export manages range switching and fetching.
 */
export function UsageBreakdownView({
  data,
  range,
  loading,
  error,
  expandedUsers,
  expandedProjects,
  onRangeChange,
  onRefresh,
  onToggleUser,
  onToggleProject,
}: {
  data: UsageBreakdownData | null;
  range: BreakdownRange;
  loading: boolean;
  error: string | null;
  expandedUsers: Set<string>;
  expandedProjects: Set<string>;
  onRangeChange: (next: BreakdownRange) => void;
  onRefresh: () => void;
  onToggleUser: (userKey: string) => void;
  onToggleProject: (projectKey: string) => void;
}) {
  const totalLimitLabel = formatLimitPct(data?.totals.weeklyLimitPct);

  return (
    <div className="overflow-hidden rounded-2xl border border-border/70 bg-background/75">
      {/* Header + range tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
            <Users className="h-4 w-4" />
          </span>
          <div>
            <p className="text-sm font-semibold text-foreground">По пользователям и проектам</p>
            <p className="text-[11px] text-muted-foreground">
              Нажми на пользователя → проекты → сессии
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex rounded-xl border border-border/70 bg-muted/30 p-0.5">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onRangeChange(opt.value)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  range === opt.value
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Обновить лимиты и расход"
            className="grid h-7 w-7 place-items-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Live subscription pool meters */}
      {data && (data.limits.gemini || data.limits.thirdParty) && (
        <div className="grid gap-2 border-b border-border/60 px-4 py-3 sm:grid-cols-2">
          {data.limits.gemini && <PoolCard title="Gemini Models" pool={data.limits.gemini} />}
          {data.limits.thirdParty && (
            <PoolCard title="Claude / GPT 5.5" pool={data.limits.thirdParty} />
          )}
        </div>
      )}

      {/* Totals strip */}
      {data && data.totals.runs > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-4 py-2 text-xs">
          <span className="font-medium text-muted-foreground">
            {data.window.label} · {pluralRuns(data.totals.runs)} · {formatTokensShort(data.totals.tokens)} ток.
          </span>
          <div className="flex items-center gap-2 font-mono font-semibold">
            {totalLimitLabel !== null && (
              <span className="text-foreground">{totalLimitLabel} нед. лимита</span>
            )}
            <span className="text-emerald-500">
              {data.totals.priced ? `≈${formatUsd(data.totals.costUsd)} по API` : '—'}
            </span>
          </div>
        </div>
      )}

      {/* Body */}
      {error ? (
        <div className="px-4 py-6 text-center text-xs text-destructive">{error}</div>
      ) : loading && !data ? (
        <div className="flex items-center justify-center gap-2 px-4 py-8 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Собираю расход по пользователям и лимитам…
        </div>
      ) : !data || data.users.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-muted-foreground">
          За выбранный период («{RANGE_OPTIONS.find((r) => r.value === range)?.label}») запусков не было.
        </div>
      ) : (
        <div>
          {data.users.map((user) => {
            const userKey = user.userId !== null ? `u:${user.userId}` : `u:${user.username}`;
            return (
              <UserNode
                key={userKey}
                user={user}
                expanded={expandedUsers.has(userKey)}
                onToggle={() => onToggleUser(userKey)}
                expandedProjects={expandedProjects}
                onToggleProject={onToggleProject}
              />
            );
          })}
        </div>
      )}

      {/* Honest footnote */}
      <div className="border-t border-border/50 bg-muted/10 px-4 py-2 text-[11px] leading-4 text-muted-foreground">
        % недельного лимита откалиброван по реальному счётчику{' '}
        <span className="font-mono text-foreground/80">agy usage</span> пропорционально стоимости токенов.
        Доллары — эквивалент по текущим тарифам API (на подписке не списываются).
      </div>
    </div>
  );
}

export default function UsageBreakdownSection() {
  const [range, setRange] = useState<BreakdownRange>('week');
  const [data, setData] = useState<UsageBreakdownData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedUsers, setExpandedUsers] = useState<Set<string>>(() => new Set());
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());

  const load = useCallback((targetRange: BreakdownRange, refresh = false) => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchUsageBreakdown(targetRange, { refresh })
      .then((result) => {
        if (!active) return;
        setData(result);
        // Auto-expand when there is only one user so projects are immediately visible.
        if (result.users.length === 1) {
          const only = result.users[0];
          const key = only.userId !== null ? `u:${only.userId}` : `u:${only.username}`;
          setExpandedUsers(new Set([key]));
        } else {
          setExpandedUsers(new Set());
        }
        setExpandedProjects(new Set());
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Не удалось загрузить статистику.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => load(range, false), [range, load]);

  const handleToggleUser = (userKey: string) => {
    setExpandedUsers((prev) => {
      const next = new Set(prev);
      if (next.has(userKey)) next.delete(userKey);
      else next.add(userKey);
      return next;
    });
  };

  const handleToggleProject = (projectKey: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      return next;
    });
  };

  return (
    <UsageBreakdownView
      data={data}
      range={range}
      loading={loading}
      error={error}
      expandedUsers={expandedUsers}
      expandedProjects={expandedProjects}
      onRangeChange={setRange}
      onRefresh={() => load(range, true)}
      onToggleUser={handleToggleUser}
      onToggleProject={handleToggleProject}
    />
  );
}
