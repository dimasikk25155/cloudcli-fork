import assert from 'node:assert/strict';
import test from 'node:test';

import { describeCodeStatus, type CodeStatus } from './codeStatusView';

const git = { branch: 'main', mainBranch: 'main', uncommitted: 3, notInMain: 0, unpushed: 0, hasRemote: true };
const side = (pending: number) => ({ pending, files: [] });
const neo3 = (total: number, restartPending = false) => ({
  total, server: side(total), client: side(0), restartPending, serverStartedAt: '2026-12-02T10:00:00Z', clientBuiltAt: null,
});
const status = (extra: Partial<CodeStatus>): CodeStatus => ({ git, site: null, checkedAt: '2026-12-02T10:00:00Z', ...extra });

test('правки Neo3, которые ещё не работают, важнее несохранённых файлов', () => {
  assert.deepEqual(describeCodeStatus(status({ neo3: neo3(2) })), { label: 'Не доехало до Neo3: 2', tone: 'bad', count: 2 });
  assert.deepEqual(describeCodeStatus(status({ neo3: neo3(0, true) })), { label: 'Neo3 ждёт перезапуска', tone: 'bad', mark: 'alert' });
});

test('всё доехало или проект не Neo3 — прежний порядок', () => {
  assert.equal(describeCodeStatus(status({ neo3: neo3(0) }))?.label, 'Несохранённые правки: 3');
  assert.equal(describeCodeStatus(status({ neo3: null }))?.label, 'Несохранённые правки: 3');
});
