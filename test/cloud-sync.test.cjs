'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Library } = require('../src/core/library.cjs');
const { createStorage } = require('../src/core/cloud-storage.cjs');
const { syncLibrary } = require('../src/core/cloud-sync.cjs');
const { startWebDav } = require('./fixtures/webdav.cjs');

const scope = 'test-root';
const articleDoi = '10.1000/test-a';
const otherDoi = '10.1000/test-b';
const feedUrl = 'https://journal.example.invalid/rss';

// Every test has an isolated, project-local directory for both real SQLite
// profiles. The only HTTP requests are to the ephemeral WebDAV loopback server.
async function pair(t, { webdav = false, intercept } = {}) {
  const scratch = path.resolve(__dirname, '..', '.scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'cloud-sync-'));
  const profiles = new Set();
  t.after(async () => {
    for (const connection of profiles) connection.close();
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^cloud-sync-[A-Za-z0-9_-]+$/);
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  let config;
  if (webdav) {
    const { server, user, password, close } = await startWebDav({ intercept });
    t.after(close);
    assert.equal(new URL(server).hostname, '127.0.0.1');
    config = { type: 'webdav', server, user, password, remoteDir: 'Citeora' };
  } else {
    const folder = path.join(root, '模拟同步目录');
    fs.mkdirSync(folder);
    config = { type: 'folder', folder };
  }

  function device(name) {
    const home = path.join(root, name);
    let storage, lib;
    function restart() {
      if (lib) {
        lib.close();
        profiles.delete(lib);
      }
      lib = new Library(home);
      profiles.add(lib);
      storage = createStorage({ ...config });
    }
    restart();
    return {
      get lib() { return lib; },
      get storage() { return storage; },
      restart,
      async sync() {
        const summary = await syncLibrary(lib, storage, scope);
        for (const field of ['uploaded', 'downloaded', 'conflicts']) {
          assert.ok(Number.isSafeInteger(summary[field]) && summary[field] >= 0, 'Invalid ' + field);
        }
        assert.equal(typeof summary.changed, 'boolean');
        return summary;
      }
    };
  }
  return { a: device('设备甲'), b: device('设备乙') };
}

function pdf(name = 'Citeora') {
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> >>',
    '<< /Title (' + name + ') >>'
  ];
  let text = '%PDF-1.4\n';
  const positions = [];
  for (const obj of parts) {
    positions.push(text.length);
    text += positions.length + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const xref = text.length;
  text += 'xref\n0 5\n0000000000 65535 f \n';
  for (const offset of positions) text += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(text + 'trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}

function reader(text) {
  return {
    currentPage: 1, totalPages: 1, fitMode: 'page', viewMode: 'continuous', zoomScale: 1,
    annotations: [{ id: 'n-1', page: 1, type: 'note', x: 0.2, y: 0.3, text }]
  };
}

function seed(lib) {
  const parentId = lib.folder({ name: '课题' });
  const folder = lib.folder({ name: '方法', parentId });
  const id = lib.save({
    title: '论文甲', author: '李明; 王五', year: 2024, doi: articleDoi, notes: '初读笔记',
    readStatus: 1, tags: ['重点', '中文标签'], collectionIds: [folder], isStarred: true,
    hash: lib.attach(pdf()), pdfName: '原论文.pdf', reader: reader('重点段落')
  });
  lib.setFeed({
    title: '示例期刊', url: feedUrl, updatedAt: 100,
    articles: [{ title: '新文章', guid: 'g-1', date: 50, read: false }]
  });
  return id;
}

function byDoi(lib, doi = articleDoi) {
  const hits = lib.snapshot(true).items.filter(row => row.doi === doi);
  assert.equal(hits.length, 1, 'Expected one matching document for ' + doi);
  return hits[0];
}

function verifyPdf(lib, item, expected = pdf()) {
  assert.ok(item.hasPrimaryAttachment);
  assert.deepEqual(fs.readFileSync(lib.pdfPath(item)), expected);
}

function verifySeed(lib) {
  const { collections, feeds } = lib.snapshot();
  const item = byDoi(lib);
  assert.equal(item.title, '论文甲');
  assert.equal(item.author, '李明; 王五');
  assert.equal(item.year, 2024);
  assert.equal(item.notes, '初读笔记');
  assert.deepEqual(item.tags.sort(), ['中文标签', '重点'].sort());
  assert.equal(item.readStatus, 1);
  assert.equal(item.isStarred, true);
  assert.equal(item.reader.currentPage, 1);
  assert.deepEqual(item.reader.annotations, reader('重点段落').annotations);
  assert.equal(item.pdfName, '原论文.pdf');
  verifyPdf(lib, item);
  const folder = collections.find(c => c.name === '方法');
  assert.equal(collections.find(c => c.id === folder.parentId).name, '课题');
  assert.deepEqual(item.collectionIds, [folder.id]);
  assert.equal(feeds.length, 1);
  assert.equal(feeds[0].url, feedUrl);
  assert.equal(feeds[0].title, '示例期刊');
}

async function unchanged(device) {
  const before = device.lib.snapshot(true);
  const result = await device.sync();
  assert.equal(result.uploaded, 0);
  assert.equal(result.downloaded, 0);
  assert.equal(result.conflicts, 0);
  assert.equal(result.changed, false);
  assert.deepEqual(device.lib.snapshot(true), before);
}

test('Folder sync merges offline additions despite colliding SQLite IDs and remains idle after restart', async t => {
  const { a, b } = await pair(t);
  seed(a.lib);
  const originalFolder = b.lib.folder({ name: '乙端分类' });
  b.lib.edit(0, { title: '论文乙', doi: otherDoi, notes: '乙端新增', collectionIds: [originalFolder] });
  const first = await a.sync();
  assert.ok(first.uploaded > 0);
  const second = await b.sync();
  assert.ok(second.downloaded > 0 && second.uploaded > 0);
  assert.equal(second.conflicts, 0);
  assert.ok((await a.sync()).downloaded > 0);
  for (const d of [a, b]) {
    assert.equal(d.lib.snapshot().items.length, 2);
    verifySeed(d.lib);
    const other = byDoi(d.lib, otherDoi);
    assert.equal(other.notes, '乙端新增');
    assert.deepEqual(other.collectionIds, [d.lib.collections().find(c => c.name === '乙端分类').id]);
    assert.equal(d.lib.collections().length, 3);
    d.restart();
    await unchanged(d);
  }
});

test('A second device can rename, move and edit synced data and return all changes to the first', async t => {
  const { a, b } = await pair(t);
  seed(a.lib);
  await a.sync();
  await b.sync();
  const item = byDoi(b.lib);
  const category = item.collectionIds[0];
  const newParentId = b.lib.folder({ name: '新课题' });
  b.lib.folder({ id: category, name: '修订方法', parentId: newParentId });
  b.lib.edit(item.id, {
    title: '论文甲修订', tags: ['仅保留新标签'], readStatus: 2, isStarred: false,
    notes: '第二次阅读', summary: '新增摘要'
  });
  b.lib.save({ reader: reader('乙端批注') }, item.id);
  const [subscription] = b.lib.snapshot().feeds;
  b.lib.setFeed({ ...subscription, title: '修订期刊' });
  assert.ok((await b.sync()).uploaded > 0);
  assert.ok((await a.sync()).downloaded > 0);
  const updated = byDoi(a.lib);
  verifyPdf(a.lib, updated);
  assert.equal(updated.title, '论文甲修订');
  assert.equal(updated.notes, '第二次阅读');
  assert.equal(updated.summary, '新增摘要');
  assert.deepEqual(updated.tags, ['仅保留新标签']);
  assert.equal(updated.isStarred, false);
  assert.equal(updated.readStatus, 2);
  assert.deepEqual(updated.reader.annotations, reader('乙端批注').annotations);
  const { collections, feeds } = a.lib.snapshot();
  assert.equal(collections.length, 3);
  assert.ok(!collections.some(c => c.name === '方法'));
  const moved = collections.find(c => c.name === '修订方法');
  assert.deepEqual(updated.collectionIds, [moved.id]);
  assert.equal(collections.find(c => c.id === moved.parentId).name, '新课题');
  assert.equal(feeds.length, 1);
  assert.equal(feeds[0].title, '修订期刊');
  await unchanged(b);
  await unchanged(a);
});

test('Trash and restore travel both ways, while permanent removal never purges the other local PDF', async t => {
  const { a, b } = await pair(t);
  const id = seed(a.lib);
  await a.sync();
  await b.sync();
  a.lib.batch([id], 'trash');
  await a.sync();
  await b.sync();
  const trashed = byDoi(b.lib);
  assert.ok(trashed.deletedAt > 0);
  verifyPdf(b.lib, trashed);
  b.lib.batch([trashed.id], 'restore');
  await b.sync();
  await a.sync();
  assert.equal(byDoi(a.lib).deletedAt, 0);
  a.lib.batch([id], 'trash');
  a.lib.batch([id], 'purge');
  await a.sync();
  await b.sync();
  const remote = byDoi(b.lib);
  assert.ok(remote.deletedAt > 0);
  verifyPdf(b.lib, remote);
  assert.equal(a.lib.snapshot().items.length, 0);
  await unchanged(b);
  await unchanged(a);
});

test('Diverging edits on one document preserve both versions and do not multiply conflict copies', async t => {
  const { a, b } = await pair(t);
  const id = seed(a.lib);
  await a.sync();
  await b.sync();
  a.lib.edit(id, { notes: '甲端离线修订' });
  b.lib.edit(byDoi(b.lib).id, { notes: '乙端离线修订' });
  await a.sync();
  const merged = await b.sync();
  assert.ok(merged.conflicts >= 1);
  await a.sync();
  for (const d of [a, b]) {
    const { items } = d.lib.snapshot(true);
    assert.equal(items.length, 2);
    assert.ok(items.some(row => row.notes.includes('甲端离线修订')));
    assert.ok(items.some(row => row.notes.includes('乙端离线修订')));
    for (const item of items) verifyPdf(d.lib, item);
    d.restart();
    await unchanged(d);
    assert.equal(d.lib.snapshot().items.length, 2);
  }
});

test('Loopback WebDAV uploads PDFs once, restores on another profile and sends edits back', async t => {
  let objectPuts = 0;
  const { a, b } = await pair(t, {
    webdav: true,
    intercept({ method, path }) {
      if (method === 'PUT' && path.endsWith('.pdf')) objectPuts++;
    }
  });
  seed(a.lib);
  await a.sync();
  await b.sync();
  verifySeed(b.lib);
  b.lib.edit(byDoi(b.lib).id, { notes: '来自 WebDAV 的修订' });
  b.lib.edit(0, { title: '另一个远程新增', doi: otherDoi });
  await b.sync();
  await a.sync();
  assert.equal(byDoi(a.lib).notes, '来自 WebDAV 的修订');
  assert.equal(byDoi(a.lib, otherDoi).title, '另一个远程新增');
  verifyPdf(a.lib, byDoi(a.lib));
  await unchanged(a);
  await unchanged(b);
  assert.equal(objectPuts, 1);
});

test('WebDAV catalog upload and PDF download errors retain local work and a retry converges', async t => {
  let fail = 'upload';
  let failures = 0;
  const { a, b } = await pair(t, {
    webdav: true,
    intercept({ method, path, res }) {
      if ((fail === 'upload' && method === 'PUT' && path.endsWith('.json')) ||
          (fail === 'download' && method === 'GET' && path.endsWith('.pdf'))) {
        failures++;
        res.writeHead(503);
        res.end('Service unavailable');
        return true;
      }
    }
  });
  seed(a.lib);
  const local = a.lib.snapshot(true);
  await assert.rejects(() => a.sync());
  assert.ok(failures > 0);
  assert.deepEqual(a.lib.snapshot(true), local);
  fail = '';
  a.restart();
  assert.ok((await a.sync()).uploaded > 0);
  b.lib.edit(0, { title: '未联网时录入', doi: otherDoi });
  const before = b.lib.snapshot(true);
  failures = 0;
  fail = 'download';
  await assert.rejects(() => b.sync());
  assert.ok(failures > 0);
  assert.deepEqual(b.lib.snapshot(true), before);
  fail = '';
  b.restart();
  await b.sync();
  await a.sync();
  verifySeed(b.lib);
  assert.equal(byDoi(a.lib, otherDoi).title, '未联网时录入');
  assert.equal(b.lib.snapshot().items.length, 2);
  await unchanged(a);
  await unchanged(b);
});

test('Unrelated offline edits merge cleanly, including a title change on a record without DOI', async t => {
  const { a, b } = await pair(t);
  const first = a.lib.edit(0, { title: '无 DOI 条目', author: '李明', notes: '原有笔记' });
  a.lib.edit(0, { title: '另一条', doi: otherDoi });
  await a.sync();
  await b.sync();
  a.lib.edit(first, { title: '更新后的标题', notes: '甲端保留' });
  b.lib.edit(byDoi(b.lib, otherDoi).id, { notes: '乙端保留', tags: ['离线标记'] });
  for (const device of [a, b, a]) assert.equal((await device.sync()).conflicts, 0);
  for (const device of [a, b]) {
    const { items } = device.lib.snapshot();
    assert.equal(items.length, 2);
    const untitled = items.find(item => !item.doi);
    assert.equal(untitled.title, '更新后的标题');
    assert.equal(untitled.notes, '甲端保留');
    assert.equal(byDoi(device.lib, otherDoi).notes, '乙端保留');
    assert.deepEqual(byDoi(device.lib, otherDoi).tags, ['离线标记']);
    await unchanged(device);
  }
});

test('A different valid PDF served under the expected object name cannot replace the original', async t => {
  let wrongPdf = false;
  const { a, b } = await pair(t, {
    webdav: true,
    intercept({ method, path, res }) {
      if (wrongPdf && method === 'GET' && path.endsWith('.pdf')) {
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        res.end(pdf('Changed'));
        return true;
      }
    }
  });
  seed(a.lib);
  await a.sync();
  const before = b.lib.snapshot(true);
  wrongPdf = true;
  await assert.rejects(() => b.sync());
  assert.deepEqual(b.lib.snapshot(true), before);
  wrongPdf = false;
  await b.sync();
  verifySeed(b.lib);
  await unchanged(b);
});


test('Portable preferences and saved sites sync without exporting local service settings', async t => {
  const { preferences, savePrefs } = require('../src/core/preferences.cjs');
  const { a, b } = await pair(t);
  const initial = {
    language: 'en', accent: 'teal', density: 'compact', readerLayout: 'spread', bibPattern: 'yearAuthor',
    websites: [{ name: '期刊', url: 'https://journal.example.invalid/' }]
  };
  savePrefs(a.lib, initial);
  a.lib.db.prepare('INSERT INTO local_services(name,data) VALUES (?,?)')
    .run('mirror', JSON.stringify({ folder: 'device-only-example', auto: false }));
  await a.sync();
  const heads = await a.storage.list('heads');
  assert.ok(heads.length > 0);
  for (const name of heads) {
    const bytes = await a.storage.get('heads/' + name, 1024 * 1024);
    assert.equal(bytes.includes('device-only-example'), false);
  }
  await b.sync();
  assert.deepEqual(preferences(b.lib), initial);
  assert.deepEqual(b.lib.db.prepare('SELECT * FROM local_services').all(), []);
  savePrefs(b.lib, { language: 'zh', readerTheme: 'mint' });
  await b.sync();
  await a.sync();
  assert.deepEqual(preferences(a.lib), { ...initial, language: 'zh', readerTheme: 'mint' });
  assert.equal(JSON.parse(a.lib.db.prepare('SELECT data FROM local_services').get().data).folder, 'device-only-example');
  await unchanged(a);
  await unchanged(b);
});

test('A library edited during network transfer keeps the edit and converges on retry', async t => {
  let edit = null;
  const { a, b } = await pair(t, {
    webdav: true,
    intercept({ method, path }) {
      if (edit && method === 'GET' && path.endsWith('.pdf')) {
        edit();
        edit = null;
      }
    }
  });
  seed(a.lib);
  await a.sync();
  const original = b.lib.edit(0, { title: '本机', doi: otherDoi });
  edit = () => b.lib.edit(original, { notes: '传输期间编辑' });
  await assert.rejects(() => b.sync(), /新编辑|重新同步/);
  assert.equal(b.lib.get(original).notes, '传输期间编辑');
  await b.sync();
  await a.sync();
  verifySeed(b.lib);
  assert.equal(byDoi(a.lib, otherDoi).notes, '传输期间编辑');
  await unchanged(a);
  await unchanged(b);
});
