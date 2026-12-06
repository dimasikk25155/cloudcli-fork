import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FILE_OPEN_TEXT_LIMIT_BYTES,
  FILE_OPEN_WINDOWS_LIMIT_BYTES,
  fileTabRef,
  fileViewKindForPath,
  isWindowsPath,
  parseFileTabRef,
} from '../../../../shared/file-open.js';

test('fileViewKindForPath follows the extension table of the spec', () => {
  const table: Record<string, string> = {
    html: 'html,htm',
    image: 'png,jpg,jpeg,gif,webp,avif,svg,ico,bmp',
    pdf: 'pdf',
    video: 'mp4,webm,mov,m4v',
    audio: 'mp3,wav,ogg,oga,m4a,flac,aac,opus',
    markdown: 'md,markdown',
    text: 'txt,log,csv,tsv,json,jsonl,yaml,yml,toml,ini,xml,ts,tsx,js,jsx,mjs,cjs,py,rb,go,rs,java,kt,swift,c,h,cpp,hpp,cs,php,sh,zsh,bash,ps1,sql,css,scss,less,vue,svelte,conf,cfg',
  };
  for (const [kind, extensions] of Object.entries(table)) {
    for (const extension of extensions.split(',')) {
      assert.equal(fileViewKindForPath(`/a/b/file.${extension}`), kind, extension);
      assert.equal(fileViewKindForPath(`C:\\Папка\\FILE.${extension.toUpperCase()}`), kind, `${extension} upper, Windows path`);
    }
  }
  for (const name of ['.env.example', 'app.env.example', '.gitignore', 'Dockerfile', 'Makefile']) {
    assert.equal(fileViewKindForPath(`/p/${name}`), 'text', name);
  }
  for (const name of ['archive.zip', 'report.docx', 'noextension', 'trailing.']) {
    assert.equal(fileViewKindForPath(`/p/${name}`), 'binary', name);
  }
});

test('isWindowsPath: drive letters with either slash and UNC, not Mac paths', () => {
  for (const value of ['C:\\Users\\x.txt', 'c:/x.txt', 'D:\\', '\\\\server\\share\\a.txt']) assert.equal(isWindowsPath(value), true, value);
  for (const value of ['/Users/x', '~/x', 'docs/x.md', 'C:', 'http://x', '\\\\\\x']) assert.equal(isWindowsPath(value), false, value);
});

test('fileTabRef and parseFileTabRef are inverse for hard paths', () => {
  for (const [projectId, requested] of [
    ['p1', '/Volumes/Архив Mac/Antigravity Project/autoshop/report.html'],
    ['proj|with|pipes', '/a b/c|d.md'],
    ['x', 'C:\\Neo3 Файлы\\отчёт 1.pdf'],
    ['%41', '~/%20.txt'],
  ]) {
    const ref = fileTabRef(projectId, requested);
    assert.equal(ref.split('|').length, 2, ref);
    assert.deepEqual(parseFileTabRef(ref), { projectId, path: requested });
  }
  for (const broken of ['', 'nopipe', 'a|b|c', '|x', 'x|', '%E0%A4%A|x']) assert.equal(parseFileTabRef(broken), null, broken);
});

test('limits are 100 MB for Windows and 2 MB for text', () => {
  assert.equal(FILE_OPEN_WINDOWS_LIMIT_BYTES, 104857600);
  assert.equal(FILE_OPEN_TEXT_LIMIT_BYTES, 2097152);
});
