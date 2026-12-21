import express from 'express';

import {
  getClaudeUsage,
  resolveUsageGuardThreshold,
} from '../shared/claude-usage.js';
import { getKimiUsage } from '../shared/kimi-usage.js';
import { getSessionUsageHistory } from '../shared/session-usage.js';
import { getProjectStats } from '../shared/project-stats.js';
import { isAdminUser } from '../shared/project-access.js';
import {
  getUsageBreakdown,
  getUsageHistoryFromAudit,
  parseBreakdownRange,
} from '../shared/usage-breakdown.js';
import { projectsDb, userProjectAccessDb } from '../modules/database/index.js';
import { getCodexUsage, getGeminiUsage } from '../modules/providers/index.js';

const router = express.Router();

// A caller may only ask about a project they can actually open. Without this the
// endpoint would happily walk any absolute path on the server.
function canReadProject(user, projectPath) {
  const rows = projectsDb.getProjectPaths();
  const match = rows.find((row) => row.project_path === projectPath);
  if (!match) return false;
  if (!user || user.role === 'admin') return true;
  return userProjectAccessDb.getAccessibleProjectIds(user.id).includes(match.project_id);
}

// Live subscription usage (5h / 7d windows) + the run-guard threshold, for
// the composer badge and the pre-send confirmation. `kimi` is the same
// window pair for the separate Kimi Code subscription (null when no key).
router.get('/limits', async (req, res) => {
  try {
    if (req.query.provider === 'codex') {
      return res.json({ ok: true, codex: await getCodexUsage() });
    }
    if (req.query.provider === 'gemini') {
      const force = req.query.refresh === '1';
      return res.json({ ok: true, gemini: await getGeminiUsage({ force }) });
    }
    const [usage, kimi] = await Promise.all([getClaudeUsage(), getKimiUsage()]);
    const threshold = resolveUsageGuardThreshold();
    const fiveHourPct = usage?.fiveHour?.utilization ?? null;
    res.json({
      ok: true,
      usage,
      kimi,
      guard: {
        threshold,
        blocked: fiveHourPct !== null && fiveHourPct >= threshold,
      },
    });
  } catch (error) {
    console.error('Error fetching usage limits:', error);
    res.status(500).json({ ok: false, error: 'Failed to fetch usage limits' });
  }
});

// Per-session token history grouped by Moscow day (newest first), for the
// expandable "Token Usage" dashboard. Numbers are full API throughput per
// session, so they are larger than the single-turn `/cost` snapshot.
// A teammate sees only the sessions of projects granted to them (and totals
// counted from those): the history lists Dima's chat titles across every project.
function accessibleProjectPaths(user) {
  const allowed = new Set(userProjectAccessDb.getAccessibleProjectIds(user.id));
  return projectsDb.getProjectPaths()
    .filter((row) => allowed.has(row.project_id))
    .map((row) => row.project_path);
}

export function filterUsageHistoryForPaths(days, paths) {
  const inside = (projectPath) => typeof projectPath === 'string'
    && paths.some((root) => projectPath === root || projectPath.startsWith(`${root}/`));
  return days
    .map((day) => {
      const sessions = day.sessions.filter((session) => inside(session.projectPath));
      const priced = sessions.filter((session) => session.costUsd !== null);
      return {
        ...day,
        sessions,
        tokens: sessions.reduce((sum, session) => sum + session.tokens, 0),
        costUsd: priced.length ? priced.reduce((sum, session) => sum + (session.costUsd ?? 0), 0) : null,
      };
    })
    .filter((day) => day.sessions.length > 0);
}

router.get('/history', async (req, res) => {
  try {
    // Prefer the millisecond SQL audit log (covers Gemini, Claude, Grok, Codex);
    // fall back to scanning disk transcripts only on an empty audit table.
    const fromAudit = getUsageHistoryFromAudit();
    const all = fromAudit.length > 0 ? fromAudit : await getSessionUsageHistory();
    const days = !req.user || isAdminUser(req.user)
      ? all
      : filterUsageHistoryForPaths(all, accessibleProjectPaths(req.user));
    res.json({ ok: true, days });
  } catch (error) {
    console.error('Error building usage history:', error);
    res.status(500).json({ ok: false, error: 'Failed to build usage history' });
  }
});

// Drill-down User -> Project -> Session breakdown with API USD estimates and
// calibrated share of the live Antigravity weekly subscription limit.
// Admins see every user; teammates see only their own runs in granted projects.
router.get('/breakdown', async (req, res) => {
  try {
    const range = parseBreakdownRange(req.query.range);
    const forceLimitsRefresh = req.query.refresh === '1';
    const admin = !req.user || isAdminUser(req.user);
    const data = await getUsageBreakdown({
      range,
      forceLimitsRefresh,
      restrictToUserId: admin ? null : req.user.id,
      allowedProjectPaths: admin ? null : accessibleProjectPaths(req.user),
    });
    res.json({ ok: true, ...data });
  } catch (error) {
    console.error('Error building usage breakdown:', error);
    res.status(500).json({ ok: false, error: 'Failed to build usage breakdown' });
  }
});

// Everything the Statistics tab shows for one project: size on disk (files,
// lines, languages) plus the Claude work spent on it (sessions, tokens, cost).
router.get('/project-stats', async (req, res) => {
  const projectPath = String(req.query.path || '').trim();
  if (!projectPath) {
    return res.status(400).json({ ok: false, error: 'Missing project path' });
  }
  if (!canReadProject(req.user, projectPath)) {
    return res.status(403).json({ ok: false, error: 'Project not accessible' });
  }
  try {
    const stats = await getProjectStats(projectPath);
    return res.json({ ok: true, stats });
  } catch (error) {
    console.error('Error building project stats:', error);
    return res.status(500).json({ ok: false, error: 'Failed to build project stats' });
  }
});

export default router;
