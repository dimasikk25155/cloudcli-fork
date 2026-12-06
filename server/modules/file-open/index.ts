/**
 * «Открыть файл где угодно»: `POST /api/projects/:projectId/file-open {path}`
 * finds the named file (Mac, T7 archive, elsewhere in the project, Windows)
 * and answers a `FileOpenResult` (`shared/file-open.ts`) with a token link of
 * `/api/file-preview`. Mounted in `server/index.js`.
 */
export { createFileOpenService } from './file-open.service.js';
export type { FileOpenRequest, FileOpenServiceDeps } from './file-open.service.js';
export { rankCandidates } from './file-open.rank.js';
export { createWindowsFileSource, windowsMirrorOnMac } from './windows-source.js';
export type { WindowsExec, WindowsFetch } from './windows-source.js';
export { createFileOpenRoutes } from './file-open.routes.js';
export { createFileOpenRouter } from './file-open.runtime.js';
