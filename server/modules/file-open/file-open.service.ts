import { promises as nodeFs } from 'node:fs';
import path from 'node:path';

import {
  FILE_OPEN_WINDOWS_LIMIT_BYTES,
  fileViewKindForPath,
  isWindowsPath,
  stripFileLineSuffix,
  unwrapFileUri,
  windowsChildPath,
  windowsParentOf,
  type FileOpenCandidate,
  type FileOpenResult,
  type FileOrigin,
  type FileViewKind,
} from '../../../shared/file-open.js';
import { isPreviewSafePath, PreviewError } from '../file-preview/index.js';

import { rankCandidates, type RankInput } from './file-open.rank.js';
import { windowsMirrorOnMac, type WindowsFetch, type WindowsSearchHit } from './windows-source.js';

/**
 * «Открыть файл где угодно»: finds the file a chat named — on the Mac, on the
 * T7 archive (directly or through a project link), elsewhere in the project
 * when the agent's path is off, or on Windows — and issues a token link of
 * `/api/file-preview` to show it. Every outcome is a `FileOpenResult`.
 */

type FsDeps = Pick<typeof nodeFs, 'stat' | 'realpath' | 'readdir' | 'lstat' | 'readlink'>;
type User = { id: number; role?: string };
type Previews = { issueFile(args: { file: string; userId: number; projectId: string; kind: FileViewKind; root?: string }): { url: string; expiresAt: number } };

export type FileOpenServiceDeps = {
  fs?: FsDeps;
  /** Roots the user may read besides the chat's project (= `getSearchRoots`). */
  searchRoots: (user: User, projectRoot: string) => Promise<string[]> | string[];
  /** `/Volumes/<name>` is mounted. */
  isMounted: (volume: string) => boolean;
  windows: {
    fetch(winPath: string): Promise<WindowsFetch>;
    search?: (fileName: string) => Promise<WindowsSearchHit[]>;
  } | null;
  previews: Previews;
  home: string;
  limits?: { depth?: number; dirs?: number; budgetMs?: number };
};

export type FileOpenRequest = { requested: string; projectRoot: string; projectId: string; user: User; admin: boolean };

// Same bounds and noise list as the chat path resolver (server/utils/file-reference-resolver.js).
const DEFAULT_DEPTH = 8;
const DEFAULT_DIRS = 4000;
const DEFAULT_BUDGET_MS = 1500;
const IGNORED_DIRS = new Set([
  'node_modules', 'dist', 'build', '.next', '.nuxt', '.cache', '.parcel-cache',
  '.git', '.svn', '.hg',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'venv', '.venv',
  'target', 'vendor',
  '.gradle', '.idea', 'coverage', '.nyc_output',
  'Library', 'Applications', 'Pictures', 'Music', 'Movies',
]);
/** Enough to rank; the answer carries at most ten. */
const MAX_CANDIDATES = 50;
const MAX_OTHERS = 9;
const MAX_CHOICES = 10;
/** A nearest folder this shallow (`/`, `/Users`, the home folder) is the whole disk, not a hint. */
const MIN_HINT_SEGMENTS = 3;
const VOLUME = /^\/Volumes\/([^/]+)/;

const PRIVATE_MESSAGE = 'Этот файл закрыт: секреты и служебные папки не открываются';
const NO_ACCESS_MESSAGE = 'Нет доступа';

const nfc = (value: string) => value.normalize('NFC');
const isInside = (root: string, candidate: string) => {
  const left = nfc(root);
  const right = nfc(candidate);
  return right === left || right.startsWith(left.endsWith(path.sep) ? left : left + path.sep);
};
const segmentCount = (value: string) => value.split(path.sep).filter(Boolean).length;
const editableKinds = new Set<FileViewKind>(['text', 'markdown', 'html']);

export function createFileOpenService(deps: FileOpenServiceDeps): { open(args: FileOpenRequest): Promise<FileOpenResult> } {
  const fs: FsDeps = deps.fs ?? nodeFs;
  const maxDepth = deps.limits?.depth ?? DEFAULT_DEPTH;
  const maxDirs = deps.limits?.dirs ?? DEFAULT_DIRS;
  const budgetMs = deps.limits?.budgetMs ?? DEFAULT_BUDGET_MS;

  const realpathOr = async (value: string): Promise<string | null> => {
    try {
      return nfc(await fs.realpath(value));
    } catch {
      return null;
    }
  };
  const statOr = async (value: string) => {
    try {
      return await fs.stat(value);
    } catch {
      return null;
    }
  };
  const expandHome = (value: string) => {
    if (value === '~') return deps.home;
    if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(deps.home, value.slice(2));
    return value;
  };

  /** A path and the real path behind it — both count when checking a teammate's fence. */
  type Fence = string[];
  const fenceOf = async (roots: string[]): Promise<Fence> => {
    const all = new Set<string>();
    for (const root of roots) {
      all.add(nfc(path.resolve(root)));
      const real = await realpathOr(root);
      if (real) all.add(real);
    }
    return [...all];
  };
  const withinFence = (fence: Fence | null, value: string) => fence === null || fence.some((root) => isInside(root, value));

  /** Private below the fence root that holds it, or anywhere in the path when no root does. */
  const isPrivate = (value: string, anchors: string[]) => {
    const anchor = anchors.filter((root) => isInside(root, value)).sort((a, b) => b.length - a.length)[0];
    return !isPreviewSafePath(anchor ? path.relative(anchor, value) : value);
  };

  /** Name of an unmounted volume the path leads into — directly or through a link on its way — or null. */
  const offlineVolume = async (value: string): Promise<string | null> => {
    const direct = VOLUME.exec(nfc(value));
    if (direct) return deps.isMounted(direct[1]) ? null : direct[1];
    let current = path.resolve(value);
    while (current !== path.dirname(current)) {
      try {
        if ((await fs.lstat(current)).isSymbolicLink()) {
          const target = nfc(path.resolve(path.dirname(current), await fs.readlink(current)));
          const volume = VOLUME.exec(target);
          if (volume && !deps.isMounted(volume[1])) return volume[1];
        }
      } catch {
        // A missing component: the folders above it may still be links.
      }
      current = path.dirname(current);
    }
    return null;
  };

  const originOf = (real: string): FileOrigin => (VOLUME.test(real) ? 'archive' : 'mac');

  type Located = RankInput;
  const locate = async (shown: string, real: string, stats: { size: number; mtimeMs: number }): Promise<Located> => ({
    path: shown,
    name: path.basename(shown),
    dir: path.dirname(shown),
    origin: originOf(real),
    size: stats.size,
    mtime: stats.mtimeMs,
    realPath: real,
  });

  /**
   * Files named `name` (case-insensitive, NFC) under the seeds, breadth first
   * in seed order. Links to folders are followed (projects moved to T7 are
   * links); a real path is entered once, so link loops end. Private folders
   * (dot, `secret*`, `credential*`) are never entered: their paths stay out
   * of the list. Each tier of seeds gets its own folder and time budget and is
   * walked before the next one starts — the hint and the chat's project come
   * whole before roots like the home folder can eat the budget.
   */
  type SearchState = { target: string; entered: Set<string>; seen: Set<string>; found: Located[] };
  const searchTier = async (state: SearchState, seeds: string[], fence: Fence | null): Promise<void> => {
    const { target, entered, seen, found } = state;
    const deadline = Date.now() + budgetMs;
    const queue = seeds.map((dir) => ({ dir, depth: 0 }));
    let walked = 0;
    while (queue.length > 0 && walked < maxDirs && Date.now() <= deadline && found.length < MAX_CANDIDATES) {
      const { dir, depth } = queue.shift()!;
      const real = await realpathOr(dir);
      if (!real || entered.has(real) || !withinFence(fence, real)) continue;
      entered.add(real);
      walked += 1;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!isPreviewSafePath(entry.name)) continue;
        const full = path.join(dir, entry.name);
        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          const stats = await statOr(full);
          isDirectory = Boolean(stats?.isDirectory());
          isFile = Boolean(stats?.isFile());
        }
        if (isDirectory) {
          if (depth < maxDepth && !IGNORED_DIRS.has(entry.name)) queue.push({ dir: full, depth: depth + 1 });
          continue;
        }
        if (!isFile || nfc(entry.name).toLowerCase() !== target) continue;
        const realFile = await realpathOr(full);
        const stats = await statOr(full);
        if (!realFile || !stats || seen.has(realFile) || !withinFence(fence, realFile)) continue;
        seen.add(realFile);
        found.push(await locate(full, realFile, stats));
        if (found.length >= MAX_CANDIDATES) break;
      }
    }
  };
  const searchByName = async (name: string, tiers: string[][], fence: Fence | null): Promise<Located[]> => {
    const state: SearchState = { target: nfc(name).toLowerCase(), entered: new Set(), seen: new Set(), found: [] };
    for (const seeds of tiers) {
      if (state.found.length >= MAX_CANDIDATES) break;
      await searchTier(state, seeds, fence);
    }
    return state.found;
  };

  /** Nearest existing folder on the named path — the agent was usually right about where. */
  const nearestFolder = async (value: string): Promise<string | null> => {
    let current = path.dirname(value);
    while (current !== path.dirname(current)) {
      if ((await statOr(current))?.isDirectory()) return segmentCount(current) >= MIN_HINT_SEGMENTS ? current : null;
      current = path.dirname(current);
    }
    return null;
  };

  const found = (
    args: FileOpenRequest,
    exact: boolean,
    file: FileOpenCandidate,
    realFile: string,
    others: FileOpenCandidate[],
    trustedRoot?: string,
  ): FileOpenResult => {
    const kind = fileViewKindForPath(realFile);
    try {
      const grant = deps.previews.issueFile({ file: realFile, userId: args.user.id, projectId: args.projectId, kind, ...(trustedRoot ? { root: trustedRoot } : {}) });
      return {
        status: 'found',
        requested: args.requested,
        exact,
        file,
        view: {
          kind,
          url: grant.url,
          downloadUrl: `${grant.url}?download=1`,
          expiresAt: grant.expiresAt,
          editable: file.origin !== 'windows' && editableKinds.has(kind),
        },
        others,
      };
    } catch (error) {
      // The preview grant refuses private paths on its own as well: a link may lead into one.
      if (error instanceof PreviewError && error.status === 403) {
        return { status: 'forbidden', requested: args.requested, message: error.message === 'Нет доступа к проекту' ? NO_ACCESS_MESSAGE : PRIVATE_MESSAGE };
      }
      throw error;
    }
  };

  const openWindows = async (
    args: FileOpenRequest,
    winPath: string,
    options?: { exact?: boolean; others?: FileOpenCandidate[] },
  ): Promise<FileOpenResult> => {
    const { requested } = args;
    const exact = options?.exact ?? true;
    const others = options?.others ?? [];
    if (!args.admin) return { status: 'forbidden', requested, message: NO_ACCESS_MESSAGE };
    const parts = winPath.split(/[\\/]+/).filter(Boolean);
    if (!isPreviewSafePath(parts.slice(1).join('/'))) return { status: 'forbidden', requested, message: PRIVATE_MESSAGE };
    const projectReal = (await realpathOr(args.projectRoot)) ?? path.resolve(args.projectRoot);

    // Syncthing mirror: the same file is already on the Mac, no ssh needed.
    const mirror = windowsMirrorOnMac(winPath, deps.home);
    const mirrorStats = mirror ? await statOr(mirror) : null;
    if (mirror && mirrorStats?.isFile()) {
      const real = (await realpathOr(mirror)) ?? mirror;
      const located = await locate(mirror, real, mirrorStats);
      const { ranked } = rankCandidates(winPath, [located], projectReal);
      return found(args, false, ranked[0], real, others);
    }

    if (!deps.windows) return { status: 'windows_offline', requested };
    const name = parts[parts.length - 1] ?? winPath;
    const dir = winPath.slice(0, Math.max(0, winPath.length - name.length)).replace(/[\\/]+$/, '') || winPath;
    const candidate = (size: number | null, mtime: number | null): FileOpenCandidate => ({ path: winPath, name, dir, origin: 'windows', size, mtime, inProject: false });
    const fetched = await deps.windows.fetch(winPath);
    if (fetched.ok && fetched.folder) {
      // A folder: its listing, without private items (the same rule as for a named path).
      const below = parts.slice(1);
      const entries = fetched.folder.entries
        .filter((entry) => isPreviewSafePath([...below, entry.name].join('/')))
        .map((entry) => ({ name: entry.name, path: windowsChildPath(winPath, entry.name), isDir: entry.isDir, size: entry.size, mtime: entry.mtime }))
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' }));
      const folderName = parts.length > 1 ? name : winPath;
      return { status: 'folder', requested, folder: { path: winPath, name: folderName, origin: 'windows', parent: windowsParentOf(winPath), entries, truncated: fetched.folder.truncated } };
    }
    if (!fetched.ok) {
      if (fetched.reason === 'not_found') return { status: 'not_found', requested };
      if (fetched.reason === 'too_large') return { status: 'too_large', requested, file: candidate(fetched.size ?? null, null), limitBytes: FILE_OPEN_WINDOWS_LIMIT_BYTES };
      return { status: 'windows_offline', requested };
    }
    return found(args, exact, candidate(fetched.size, fetched.mtime), fetched.localPath, others, path.dirname(fetched.localPath));
  };

  return {
    async open(args) {
      const { requested } = args;
      const asked = stripFileLineSuffix(unwrapFileUri(String(requested ?? '').trim())).trim();
      if (!asked) return { status: 'not_found', requested };
      if (isWindowsPath(asked)) return openWindows(args, asked);

      const projectRoot = nfc(path.resolve(args.projectRoot));
      const projectReal = (await realpathOr(projectRoot)) ?? projectRoot;
      const expanded = nfc(expandHome(asked));
      const named = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(projectRoot, expanded);

      const otherRoots = (await deps.searchRoots(args.user, projectRoot)).map((root) => nfc(path.resolve(root)));
      const fence = args.admin ? null : await fenceOf([projectRoot, ...otherRoots]);
      const anchors = fence ?? await fenceOf([projectRoot]);
      if (isPrivate(named, anchors)) return { status: 'forbidden', requested, message: PRIVATE_MESSAGE };
      if (!withinFence(fence, named)) return { status: 'forbidden', requested, message: NO_ACCESS_MESSAGE };

      // The named path itself.
      const direct = await statOr(named);
      if (direct?.isFile()) {
        const real = (await realpathOr(named)) ?? named;
        if (!withinFence(fence, real)) return { status: 'forbidden', requested, message: NO_ACCESS_MESSAGE };
        if (isPrivate(real, anchors)) return { status: 'forbidden', requested, message: PRIVATE_MESSAGE };
        const { ranked } = rankCandidates(named, [await locate(named, real, direct)], projectReal);
        return found(args, true, ranked[0], real, [], isInside(projectReal, real) ? projectReal : undefined);
      }

      const volume = await offlineVolume(named);
      if (volume) return { status: 'archive_offline', requested, volume };

      // Not where the agent said: look for the name nearby, in the project, in ~/Neo3 Файлы
      // (admin), then in the other roots — each walked whole on its own budget.
      const nearest = await nearestFolder(named);
      const hint = nearest && withinFence(fence, nearest) && !isPrivate(nearest, anchors) ? nearest : null;
      const near = !hint ? [[projectRoot]] : isInside(hint, projectRoot) ? [[projectRoot], [hint]] : [[hint], [projectRoot]];
      const sharedFilesDir = args.admin ? nfc(path.join(deps.home, 'Neo3 Файлы')) : null;
      const sharedTier = sharedFilesDir && sharedFilesDir !== projectRoot && sharedFilesDir !== hint ? [[sharedFilesDir]] : [];
      const rest = [...new Set(otherRoots)].filter((root) => root !== projectRoot && root !== hint && root !== sharedFilesDir);
      const candidates = await searchByName(path.basename(named), [...near, ...sharedTier, rest], fence);
      if (candidates.length === 0) {
        if (args.admin && deps.windows?.search) {
          const winHits = await deps.windows.search(path.basename(named));
          const winCandidates: Located[] = winHits
            .filter((hit) => isPreviewSafePath(hit.path.split(/[\\/]+/).filter(Boolean).slice(1).join('/')))
            .map((hit) => {
              const parts = hit.path.split(/[\\/]+/).filter(Boolean);
              const name = parts[parts.length - 1] ?? hit.path;
              const dir = hit.path.slice(0, Math.max(0, hit.path.length - name.length)).replace(/[\\/]+$/, '') || hit.path;
              return { path: hit.path, realPath: hit.path, name, dir, origin: 'windows', size: hit.size, mtime: hit.mtime };
            });
          if (winCandidates.length > 0) {
            const { ranked, confident } = rankCandidates(named, winCandidates, projectReal);
            if (!confident) return { status: 'choose', requested, candidates: ranked.slice(0, MAX_CHOICES) };
            return openWindows(args, ranked[0].path, { exact: false, others: ranked.slice(1, 1 + MAX_OTHERS) });
          }
        }
        const projectVolume = await offlineVolume(projectRoot);
        return projectVolume ? { status: 'archive_offline', requested, volume: projectVolume } : { status: 'not_found', requested };
      }
      const { ranked, confident } = rankCandidates(named, candidates, projectReal);
      if (!confident) return { status: 'choose', requested, candidates: ranked.slice(0, MAX_CHOICES) };
      const best = candidates.find((candidate) => candidate.path === ranked[0].path)!;
      return found(args, false, ranked[0], best.realPath, ranked.slice(1, 1 + MAX_OTHERS), isInside(projectReal, best.realPath) ? projectReal : undefined);
    },
  };
}

