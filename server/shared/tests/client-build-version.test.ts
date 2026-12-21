import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { extractClientBuildIdFromHtml, extractClientBuildIdFromSrc } from '../../../shared/client-build.js';
import { createClientBuildReader } from '../client-build-version.js';

test('extractClientBuildIdFromSrc parses hashed Vite entry scripts and ignores dev/vendor scripts', () => {
  assert.equal(extractClientBuildIdFromSrc('/assets/index-DIMbzHHW.js'), 'index-DIMbzHHW.js');
  assert.equal(extractClientBuildIdFromSrc('/ai/assets/index-AbC_123.js?v=1'), 'index-AbC_123.js');
  assert.equal(extractClientBuildIdFromSrc('https://claude.neo3.ru/assets/index-DFkLfgkq.js'), 'index-DFkLfgkq.js');
  assert.equal(extractClientBuildIdFromSrc('/src/main.jsx'), null);
  assert.equal(extractClientBuildIdFromSrc('/assets/vendor-react-DDjTTKlc.js'), null);
  assert.equal(extractClientBuildIdFromSrc(''), null);
  assert.equal(extractClientBuildIdFromSrc(null), null);
});

test('extractClientBuildIdFromHtml finds the module entry bundle regardless of attribute order', () => {
  const html = `<!doctype html><html><head>
    <link rel="modulepreload" crossorigin href="/assets/vendor-react-DDjTTKlc.js">
    <script type="module" crossorigin src="/assets/index-DIMbzHHW.js"></script>
  </head></html>`;
  assert.equal(extractClientBuildIdFromHtml(html), 'index-DIMbzHHW.js');

  const swapped = `<script src='/sub/assets/index-99aA_z.js' type='module'></script>`;
  assert.equal(extractClientBuildIdFromHtml(swapped), 'index-99aA_z.js');

  assert.equal(extractClientBuildIdFromHtml('<script type="module" src="/src/main.jsx"></script>'), null);
});

test('createClientBuildReader caches by mtime/size and detects updated dist/index.html without restart', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo3-client-build-'));
  const indexPath = path.join(tmpDir, 'index.html');
  try {
    const read = createClientBuildReader(indexPath);
    assert.equal(read(), null);

    fs.writeFileSync(indexPath, '<script type="module" src="/assets/index-AAA111.js"></script>');
    assert.equal(read(), 'index-AAA111.js');
    assert.equal(read(), 'index-AAA111.js');

    // Simulate a fresh client build replacing dist/index.html with a new bundle hash.
    const nextContent = '<script type="module" crossorigin src="/assets/index-BBB222.js"></script>';
    fs.writeFileSync(indexPath, nextContent);
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(indexPath, future, future);

    assert.equal(read(), 'index-BBB222.js');

    fs.unlinkSync(indexPath);
    assert.equal(read(), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
