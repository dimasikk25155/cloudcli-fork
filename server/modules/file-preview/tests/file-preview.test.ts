import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';

import { createFilePreviewService } from '../file-preview.service.js';
import { createFilePreviewRoutes } from '../file-preview.routes.js';

test('HTTP preview serves HTML and relative assets without authentication credentials', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-preview-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'страницы с пробелами'));
  await fs.mkdir(path.join(root, 'assets'));
  await fs.writeFile(path.join(root, 'страницы с пробелами', 'страница.html'), '<link rel="stylesheet" href="../assets/style.css"><h1>Страница</h1><script type="module" src="../assets/app.js"></script>');
  await fs.writeFile(path.join(root, 'assets', 'style.css'), 'body{background:url(./pic.svg)}');
  await fs.writeFile(path.join(root, 'assets', 'app.js'), 'import "./other.js";');
  await fs.writeFile(path.join(root, 'assets', 'other.js'), 'document.title="works"');
  await fs.writeFile(path.join(root, 'assets', 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await fs.mkdir(path.join(root, '.secrets'));
  await fs.writeFile(path.join(root, '.secrets', 'config.js'), 'private');
  await fs.symlink(path.join(root, '.secrets'), path.join(root, 'assets', 'private'));
  await fs.writeFile(path.join(root, '.env.html'), 'private');
  await fs.writeFile(path.join(root, 'secrets.js'), 'private');
  await fs.writeFile(path.join(root, 'package.json'), '{}');
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'html-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.writeFile(path.join(outside, 'private.js'), 'private');
  await fs.symlink(path.join(outside, 'private.js'), path.join(root, 'assets', 'escape.js'));
  let clock = 10;
  let allowed = true;
  const service = createFilePreviewService({ now: () => clock, ttlMs: 100, canAccess: () => allowed });
  const routes = createFilePreviewRoutes({ service, projectRoot: async () => root, access: () => allowed, admin: () => false, resolve: async ({ filePath }: { filePath: string }) => ({ ok: true, resolved: path.resolve(root, filePath) }) });
  const app = express();
  app.use(express.json());
  app.use('/api/projects/:projectId/files/preview', (req, _res, next) => { Object.assign(req, { user: { id: 1 } }); next(); }, routes.create);
  app.use('/api/file-preview', routes.assets);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const create = (file: string) => fetch(`${origin}/api/projects/project/files/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: file }) });
  const response = await create('страницы с пробелами/страница.html');
  assert.equal(response.status, 200);
  const grant = await response.json() as { url: string };
  const url = new URL(grant.url, origin);
  const html = await fetch(url);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type')!, /text\/html/);
  assert.match(await html.text(), /<h1>Страница<\/h1>/);
  assert.match(html.headers.get('content-security-policy')!, /sandbox allow-scripts;/);
  assert.doesNotMatch(html.headers.get('content-security-policy')!, /allow-same-origin/);
  assert.equal(html.headers.get('cache-control'), 'no-store');
  const cssUrl = new URL('../assets/style.css', url);
  const css = await fetch(cssUrl);
  assert.match(css.headers.get('content-type')!, /text\/css/);
  assert.match(await css.text(), /url\(\.\/pic.svg\)/);
  assert.equal((await fetch(new URL('./pic.svg', cssUrl))).status, 200);
  const jsUrl = new URL('../assets/app.js', url);
  assert.match(await (await fetch(jsUrl)).text(), /import "\.\/other.js"/);
  assert.equal((await fetch(new URL('./other.js', jsUrl))).status, 200);
  for (const resource of ['../.env.html', '../secrets.js', '../package.json', '../assets/escape.js', '../assets/private/config.js']) {
    assert.equal((await fetch(new URL(resource, url))).status, 403, resource);
  }
  assert.equal((await create('.env.html')).status, 403);
  assert.equal((await create(path.join(outside, 'private.js'))).status, 403);
  const token = grant.url.split('/')[3];
  await assert.rejects(service.resource(token, '../private.js'), { status: 403 });
  await assert.rejects(service.resource(token, '/etc/passwd'), { status: 403 });
  assert.equal((await fetch(new URL('../missing.css', url))).status, 404);
  allowed = false;
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await create('страницы с пробелами/страница.html')).status, 403);
  allowed = true;
  clock = 111;
  assert.equal((await fetch(url)).status, 403);
});

test('admin file outside project scopes only its own directory', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-admin-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'project'));
  await fs.mkdir(path.join(root, 'external'));
  await fs.writeFile(path.join(root, 'external', 'index.htm'), 'hello');
  const service = createFilePreviewService();
  const grant = await service.issue({ file: path.join(root, 'external', 'index.htm'), projectRoot: path.join(root, 'project'), projectId: 'p', userId: 1, admin: true });
  const token = grant.url.split('/')[3];
  assert.equal(await service.resource(token, 'index.htm'), path.join(await fs.realpath(root), 'external', 'index.htm'));
  await assert.rejects(service.resource(token, '../project/file.js'), { status: 403 });
});

for (const directory of ['secrets', 'credentials', '.secrets']) {
  test(`admin cannot publish HTML from external ${directory} directory`, async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-private-root-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, 'project'));
    await fs.mkdir(path.join(root, directory, 'nested'), { recursive: true });
    const file = path.join(root, directory, 'nested', 'index.html');
    await fs.writeFile(file, '<h1>Private</h1>');
    const service = createFilePreviewService();
    await assert.rejects(service.issue({ file, projectRoot: path.join(root, 'project'), projectId: 'p', userId: 1, admin: true }), { status: 403 });
  });
}

test('a document grant serves the sent HTML at the file path under the same CSP, other files of the grant come from disk', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'html-document-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'site'));
  await fs.writeFile(path.join(root, 'site', 'page.html'), '<h1>on disk</h1>');
  await fs.writeFile(path.join(root, 'site', 'style.css'), 'h1{color:red}');
  let allowed = true;
  const service = createFilePreviewService({ canAccess: () => allowed });
  const routes = createFilePreviewRoutes({ service, resolve: async () => ({ ok: false, status: 400, error: 'unused' }) });
  const app = express();
  app.use('/api/file-preview', routes.assets);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;

  const grant = service.createDocumentGrant({ root, relPath: 'site/page.html', html: '<h1>копия с мостом</h1>', userId: 1, projectId: 'p' });
  assert.match(grant.url, new RegExp(`^/api/file-preview/${grant.token}/site/page\\.html$`));
  const page = await fetch(new URL(grant.url, origin));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await page.text(), '<h1>копия с мостом</h1>');
  const csp = page.headers.get('content-security-policy')!;
  assert.match(csp, /sandbox allow-scripts;/);
  assert.match(csp, /connect-src 'none'/);
  assert.doesNotMatch(csp, /allow-same-origin/);
  const css = await fetch(new URL('style.css', new URL(grant.url, origin)));
  assert.equal(css.status, 200);
  assert.equal(await css.text(), 'h1{color:red}');

  // The grant follows the project access rule like any other.
  allowed = false;
  assert.equal((await fetch(new URL(grant.url, origin))).status, 403);
  allowed = true;

  // Only a safe page path inside the root becomes a document.
  for (const relPath of ['../x.html', '.env.html', 'site/style.css', '/etc/passwd.html', 'secrets/a.html']) {
    assert.throws(() => service.createDocumentGrant({ root, relPath, html: '<p>', userId: 1, projectId: 'p' }), { status: 403 }, relPath);
  }
  // SVG artifacts are served as an HTML wrapper at their own path.
  const svg = service.createDocumentGrant({ root, relPath: 'site/pic.svg', html: '<!DOCTYPE html><svg></svg>', userId: 1, projectId: 'p' });
  assert.equal((await fetch(new URL(svg.url, origin))).headers.get('content-type'), 'text/html; charset=utf-8');
});

test('at most 20 document grants live at once: the oldest is dropped', async () => {
  const service = createFilePreviewService();
  const grants = Array.from({ length: 21 }, (_, index) => service.createDocumentGrant({ root: '/tmp/p', relPath: 'a.html', html: `<p>${index}</p>`, userId: 1, projectId: 'p' }));
  assert.equal(service.document(grants[0].token, 'a.html'), null);
  assert.equal(service.document(grants[1].token, 'a.html'), '<p>1</p>');
  assert.equal(service.document(grants[20].token, 'a.html'), '<p>20</p>');
  assert.equal(service.document(grants[20].token, 'b.html'), null, 'another path of the grant is not the document');
});

async function serveAssets(t: { after(fn: () => Promise<void>): void }, service: ReturnType<typeof createFilePreviewService>) {
  const routes = createFilePreviewRoutes({ service, resolve: async () => ({ ok: false, status: 400, error: 'unused' }) });
  const app = express();
  app.use('/api/file-preview', routes.assets);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

test('a single-file grant serves only its file, any type, with the sandbox only for html/svg', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'single-grant-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'отчёт.pdf'), '%PDF-1.4 body');
  await fs.writeFile(path.join(root, 'neighbour.png'), 'png');
  await fs.writeFile(path.join(root, 'clip.mp4'), Buffer.alloc(1000, 7));
  await fs.writeFile(path.join(root, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await fs.writeFile(path.join(root, 'main.ts'), 'export const a = 1;');
  await fs.writeFile(path.join(root, 'data.weird'), 'raw');
  let allowed = true;
  const service = createFilePreviewService({ canAccess: () => allowed });
  const origin = await serveAssets(t, service);
  const open = (file: string, kind: Parameters<typeof service.issueFile>[0]['kind']) => service.issueFile({ file: path.join(root, file), userId: 1, projectId: 'p', kind });

  const pdf = open('отчёт.pdf', 'pdf');
  assert.match(pdf.url, /^\/api\/file-preview\/[a-f0-9]+\/%D0%BE%D1%82%D1%87%D1%91%D1%82\.pdf$/);
  const pdfResponse = await fetch(new URL(pdf.url, origin));
  assert.equal(pdfResponse.status, 200);
  assert.equal(pdfResponse.headers.get('content-type'), 'application/pdf');
  assert.equal(pdfResponse.headers.get('content-security-policy'), null);
  assert.equal(pdfResponse.headers.get('content-disposition'), null);
  assert.equal(await pdfResponse.text(), '%PDF-1.4 body');
  const token = pdf.url.split('/')[3];
  assert.equal((await fetch(`${origin}/api/file-preview/${token}/neighbour.png`)).status, 403, 'another file of the folder');
  assert.equal((await fetch(`${origin}/api/file-preview/${token}/..%2Fx.pdf`)).status, 403);

  const download = await fetch(new URL(`${pdf.url}?download=1`, origin));
  assert.equal(download.status, 200);
  const disposition = download.headers.get('content-disposition')!;
  assert.match(disposition, /^attachment; filename="[^"]*\.pdf"; filename\*=UTF-8''%D0%BE%D1%82%D1%87%D1%91%D1%82\.pdf$/);

  const video = open('clip.mp4', 'video');
  const ranged = await fetch(new URL(video.url, origin), { headers: { Range: 'bytes=0-99' } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 0-99/1000');
  assert.equal(ranged.headers.get('content-type'), 'video/mp4');
  assert.equal((await ranged.arrayBuffer()).byteLength, 100);

  const svg = await fetch(new URL(open('pic.svg', 'image').url, origin));
  assert.match(svg.headers.get('content-security-policy')!, /^sandbox allow-scripts;/);
  const code = await fetch(new URL(open('main.ts', 'text').url, origin));
  assert.equal(code.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(code.headers.get('content-security-policy'), null);
  assert.equal(code.headers.get('x-content-type-options'), 'nosniff');
  const raw = await fetch(new URL(open('data.weird', 'binary').url, origin));
  assert.equal(raw.status, 200, 'any extension of a single-file grant');

  allowed = false;
  assert.equal((await fetch(new URL(pdf.url, origin))).status, 403);
});

test('an html file grant covers its folder (or the trusted root) and keeps the sandbox', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'html-file-grant-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'site', 'pages'), { recursive: true });
  await fs.writeFile(path.join(root, 'site', 'pages', 'report.html'), '<link href="../style.css">');
  await fs.writeFile(path.join(root, 'site', 'style.css'), 'h1{}');
  const service = createFilePreviewService();
  const origin = await serveAssets(t, service);
  const page = service.issueFile({ file: path.join(root, 'site', 'pages', 'report.html'), userId: 1, projectId: 'p', kind: 'html', root: path.join(root, 'site') });
  assert.match(page.url, /\/pages\/report\.html$/);
  const response = await fetch(new URL(page.url, origin));
  assert.match(response.headers.get('content-security-policy')!, /^sandbox allow-scripts;/);
  assert.equal((await fetch(new URL('../style.css', new URL(page.url, origin)))).status, 200);
});

test('a file grant refuses private paths: dot folders, secrets, credentials — below a trusted root or anywhere without one', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'private-file-grant-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createFilePreviewService();
  for (const relative of ['.env', '.secrets.env', 'credentials.json', '.hidden/a.png', 'secrets/a.txt', 'secret-plan.md']) {
    assert.throws(() => service.issueFile({ file: path.join(root, relative), userId: 1, projectId: 'p', kind: 'text' }), { status: 403 }, relative);
    assert.throws(() => service.issueFile({ file: path.join(root, relative), userId: 1, projectId: 'p', kind: 'text', root }), { status: 403 }, `${relative} below root`);
  }
  assert.throws(() => service.issueFile({ file: path.join(root, '.cache', 'x', 'a.png'), userId: 1, projectId: 'p', kind: 'image' }), { status: 403 });
  assert.doesNotThrow(() => service.issueFile({ file: path.join(root, '.cache', 'x', 'a.png'), userId: 1, projectId: 'p', kind: 'image', root: path.join(root, '.cache', 'x') }));
});

test('a single-file grant whose file is swapped for a link to another file answers 403', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'swap-grant-')));
  const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'swap-outside-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.writeFile(path.join(outside, 'secret.txt'), 'TOP-SECRET');
  await fs.writeFile(path.join(root, 'notes.txt'), 'notes');
  await fs.mkdir(path.join(root, 'dir'));
  await fs.writeFile(path.join(root, 'dir', 'clip.mp4'), 'clip');
  const service = createFilePreviewService();
  const origin = await serveAssets(t, service);
  const notes = service.issueFile({ file: path.join(root, 'notes.txt'), userId: 1, projectId: 'p', kind: 'text' });
  const clip = service.issueFile({ file: path.join(root, 'dir', 'clip.mp4'), userId: 1, projectId: 'p', kind: 'video' });
  assert.equal(await (await fetch(new URL(notes.url, origin))).text(), 'notes');

  await fs.rm(path.join(root, 'notes.txt'));
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'notes.txt'));
  const swapped = await fetch(new URL(notes.url, origin));
  assert.equal(swapped.status, 403);
  assert.doesNotMatch(await swapped.text(), /TOP-SECRET/);

  // The folder above the file swapped for a link out works the same way.
  await fs.rm(path.join(root, 'dir'), { recursive: true });
  await fs.writeFile(path.join(outside, 'clip.mp4'), 'TOP-SECRET');
  await fs.symlink(outside, path.join(root, 'dir'));
  assert.equal((await fetch(new URL(clip.url, origin))).status, 403);
});

test('types the browser runs as a page (.shtml, .xhtml, .xht, .svgz, .xml) never come without the sandbox', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'active-types-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createFilePreviewService();
  const origin = await serveAssets(t, service);
  for (const name of ['x.shtml', 'x.xhtml', 'x.xht', 'x.svgz', 'x.xml']) {
    await fs.writeFile(path.join(root, name), '<html xmlns="http://www.w3.org/1999/xhtml"><script>parent.x=1</script></html>');
    for (const kind of ['binary', 'image'] as const) {
      const response = await fetch(new URL(service.issueFile({ file: path.join(root, name), userId: 1, projectId: 'p', kind }).url, origin));
      assert.equal(response.status, 200, name);
      const type = response.headers.get('content-type') ?? '';
      const csp = response.headers.get('content-security-policy') ?? '';
      assert.ok(/^sandbox allow-scripts;/.test(csp) || type === 'application/octet-stream', `${name} (${kind}): ${type} without sandbox`);
    }
  }
});

test('secret and credential names are closed whole: secret_key.txt, credentials_backup.json', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'closed-names-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createFilePreviewService();
  for (const relative of ['secret_key.txt', 'credentials_backup.json', 'Secretkeys/a.txt', 'credential_store/b.json']) {
    assert.throws(() => service.issueFile({ file: path.join(root, relative), userId: 1, projectId: 'p', kind: 'text' }), { status: 403 }, relative);
    assert.throws(() => service.issueFile({ file: path.join(root, relative), userId: 1, projectId: 'p', kind: 'text', root }), { status: 403 }, `${relative} below root`);
  }
});
