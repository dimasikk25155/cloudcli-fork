import path from 'node:path';

import type { FileOpenCandidate } from '../../../shared/file-open.js';

export type RankInput = Omit<FileOpenCandidate, 'inProject'> & { realPath: string };

const segments = (value: string) => value.normalize('NFC').toLowerCase().split(/[\\/]+/).filter(Boolean);

/** How many path segments two paths share counting from the end (the name is the first). */
function sharedTail(requested: string[], candidate: string): number {
  const other = segments(candidate);
  let shared = 0;
  while (shared < requested.length && shared < other.length
    && requested[requested.length - 1 - shared] === other[other.length - 1 - shared]) {
    shared += 1;
  }
  return shared;
}

const isInside = (root: string, candidate: string) => {
  const left = root.normalize('NFC');
  const right = candidate.normalize('NFC');
  return right === left || right.startsWith(left.endsWith(path.sep) ? left : left + path.sep);
};

/**
 * Order of files found by name for a path the agent named: inside the chat's
 * project first, then the longer matching tail of the path, then the newer.
 * `confident` — open the first without asking: it is the only one, or it is in
 * the project, or its tail is longer than the name alone and strictly longer
 * than the second's.
 */
export function rankCandidates(
  requested: string,
  candidates: RankInput[],
  projectRealRoot: string,
): { ranked: FileOpenCandidate[]; confident: boolean } {
  const wanted = segments(requested);
  const scored = candidates.map((candidate) => ({
    candidate,
    inProject: isInside(projectRealRoot, candidate.realPath),
    tail: Math.max(sharedTail(wanted, candidate.path), sharedTail(wanted, candidate.realPath)),
  }));
  scored.sort((a, b) => Number(b.inProject) - Number(a.inProject)
    || b.tail - a.tail
    || (b.candidate.mtime ?? 0) - (a.candidate.mtime ?? 0));
  const [first, second] = scored;
  const confident = scored.length === 1
    || (first !== undefined && (first.inProject || (first.tail > 1 && first.tail > (second?.tail ?? 0))));
  const ranked = scored.map(({ candidate, inProject }) => ({
    path: candidate.path,
    name: candidate.name,
    dir: candidate.dir,
    origin: candidate.origin,
    size: candidate.size,
    mtime: candidate.mtime,
    inProject,
  }));
  return { ranked, confident };
}
