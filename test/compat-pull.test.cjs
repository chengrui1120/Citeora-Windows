'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Library, pdfHash } = require('../src/core/library.cjs');
const { preferences } = require('../src/core/preferences.cjs');
const { decodeCatalog, encodeCatalog } = require('../src/core/compat-catalog.cjs');
const { zipPaths, encodePdf } = require('../src/core/compat-pdf.cjs');
const { pullCatalog, pullFolder } = require('../src/core/compat-pull.cjs');

const index = '.citeora-sync/library.citeora';
const pdf = Buffer.from('%PDF-1.4\n' + '% Test fixture\n'.repeat(30) + '%%EOF\n');
const paper = { id: 1, title: '原版文献', doi: '10.1000/sample' };
const mark = { id: 'n1', type: 'note', text: '原批注', page: 3, x: 0.4, y: 0.5 };
function profile(t) {
  const scratch = path.resolve(__dirname, '../.scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'compat-pull-'));
  let lib = new Library(root);
  t.after(async () => {
    lib.close();
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^compat-pull-[A-Za-z0-9]+$/);
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const files = new Map();
  const calls = [];
  // Deliberately expose GET only. No filesystem-backed or network transport.
  const storage = {
    async get(key, limit) {
      calls.push(key);
      assert.ok(limit > 0 && limit <= 512 * 1024 * 1024);
      return files.has(key) ? { bytes: files.get(key), etag: 'mock' } : null;
    }
  };
  function catalog(items, extra = {}) {
    const data = encodeCatalog({ items, ...extra });
    files.set(index, data);
    return decodeCatalog(data).items;
  }
  function attach(item, bytes = pdf, slot = 0) {
    const key = zipPaths(item)[slot];
    assert.ok(key);
    files.set(key, encodePdf({ ...item, pdfName: '原文.pdf' }, bytes));
    return key;
  }
  return { get lib() { return lib; }, restart() { lib.close(); lib = new Library(root); },
    files, calls, storage, catalog, attach, pull: () => pullCatalog(lib, storage, 'test-source') };
}

test('Read-only import remaps nested folders, notes, sites, feeds and the active PDF, then survives restart', async t => {
  const p = profile(t);
  p.lib.folder({ name: '本机分类' });
  const [remote] = p.catalog([{ ...paper, hash: pdfHash(pdf), tags: ['标签'], collectionIds: [2],
    reader: { currentPage: 3, totalPages: 15, annotations: [mark] }, isStarred: true, notes: '笔记' }], {
    collections: [{ id: 1, name: '论文' }, { id: 2, name: '资料', parentId: 1 }],
    feeds: [{ title: '新文献', url: 'https://example.invalid/rss' }],
    websites: [{ name: '网站', url: 'https://example.invalid/' }]
  });
  const key = p.attach(remote);
  assert.match(await p.pull(), /新增 1 篇.*下载 1 个 PDF/);
  assert.deepEqual(p.calls, [index, key]);
  const snapshot = p.lib.snapshot(true);
  const [item] = snapshot.items;
  const child = snapshot.collections.find(x => x.name === '资料');
  assert.deepEqual(item.collectionIds, [child.id]);
  assert.equal(child.parentId, snapshot.collections.find(x => x.name === '论文').id);
  assert.deepEqual(item.tags, ['标签']);
  assert.equal(item.notes, '笔记');
  assert.equal(item.reader.currentPage, 3);
  assert.deepEqual(item.reader.annotations, [mark]);
  assert.equal(item.isStarred, true);
  assert.equal(item.pdfName, '原文.pdf');
  assert.deepEqual(fs.readFileSync(p.lib.pdfPath(item)), pdf);
  assert.equal(snapshot.feeds[0].url, 'https://example.invalid/rss');
  assert.deepEqual(preferences(p.lib).websites, [{ name: '网站', url: 'https://example.invalid/' }]);
  p.restart();
  p.calls.length = 0;
  assert.match(await p.pull(), /新增 0 篇.*更新 0 篇.*下载 0 个 PDF/);
  assert.deepEqual(p.calls, [index]);
  assert.deepEqual(p.lib.snapshot(true), snapshot);
});

test('A remote edit applies to an untouched import, while divergent edits produce one persistent conflict copy', async t => {
  const p = profile(t);
  p.catalog([paper]);
  await p.pull();
  const id = p.lib.snapshot().items[0].id;
  p.catalog([{ ...paper, title: '更新标题', notes: '新笔记' }]);
  assert.match(await p.pull(), /更新 1 篇/);
  assert.equal(p.lib.get(id).title, '更新标题');
  p.lib.edit(id, { notes: '本机笔记' });
  p.catalog([{ ...paper, notes: '另一设备修改' }]);
  assert.match(await p.pull(), /1 个冲突副本/);
  const snapshot = p.lib.snapshot(true);
  assert.equal(snapshot.items.length, 2);
  assert.equal(p.lib.get(id).notes, '本机笔记');
  assert.equal(snapshot.items[0].notes, '另一设备修改');
  await p.pull();
  assert.deepEqual(p.lib.snapshot(true), snapshot);
});

test('An existing manual DOI match keeps local metadata and receives only additive fields', async t => {
  const p = profile(t);
  const id = p.lib.edit(0, { ...paper, title: '本机', tags: ['本机标签'], notes: '本机笔记' });
  p.catalog([{ ...paper, author: '作者', tags: ['原版标签'], notes: '原版笔记' }]);
  assert.match(await p.pull(), /合并 1 篇/);
  const item = p.lib.get(id);
  assert.equal(item.title, '本机');
  assert.equal(item.author, '作者');
  assert.deepEqual(item.tags, ['本机标签', '原版标签']);
  assert.equal(item.notes, '本机笔记\n\n原版笔记');
  p.catalog([{ ...paper, notes: '第二版' }]);
  assert.match(await p.pull(), /1 个冲突副本/);
  assert.deepEqual(p.lib.get(id), item);
});

test('A corrupt or missing PDF can be retried and a failed replacement cannot detach the previous file', async t => {
  const p = profile(t);
  const [remote] = p.catalog([{ ...paper, hash: pdfHash(pdf) }]);
  p.files.set(zipPaths(remote)[0], Buffer.from('bad zip'));
  assert.match(await p.pull(), /1 个 PDF 缺失/);
  const [old] = p.lib.snapshot(true).items;
  assert.equal(old.hash, '');
  p.attach(remote);
  assert.match(await p.pull(), /更新 1 篇.*下载 1 个 PDF/);
  const saved = p.lib.get(old.id);
  assert.equal(saved.hash, pdfHash(pdf));
  const other = Buffer.from(pdf.toString().replace('Test', 'New test'));
  const [next] = p.catalog([{ ...paper, hash: pdfHash(other), title: '新附件' }]);
  assert.match(await p.pull(), /1 个 PDF 缺失/);
  assert.deepEqual(p.lib.get(old.id), saved);
  p.attach(next, other);
  assert.match(await p.pull(), /1 个冲突副本/);
  assert.deepEqual(p.lib.get(old.id), saved);
  assert.deepEqual(fs.readFileSync(p.lib.pdfPath(saved)), pdf);
  assert.equal(p.lib.snapshot(true).items[0].hash, pdfHash(other));
});

test('Remote tombstones are ignored and local trash or purges are never resurrected', async t => {
  const p = profile(t);
  const [remote] = p.catalog([{ ...paper, hash: pdfHash(pdf) }]);
  p.attach(remote);
  await p.pull();
  const [old] = p.lib.snapshot(true).items;
  p.catalog([{ ...paper, deletedAt: 1000 }]);
  assert.match(await p.pull(), /未应用.*1 条删除记录/);
  assert.deepEqual(p.lib.get(old.id), old);
  p.catalog([{ ...paper, hash: pdfHash(pdf), title: '远程恢复' }]);
  p.lib.batch([old.id], 'trash');
  assert.match(await p.pull(), /保护 1 篇/);
  assert.ok(p.lib.get(old.id).deletedAt);
  p.lib.batch([old.id], 'purge');
  p.calls.length = 0;
  assert.match(await p.pull(), /保护 1 篇/);
  assert.deepEqual(p.lib.snapshot().items, []);
  assert.deepEqual(p.calls, [index]);
  assert.equal(fs.existsSync(p.lib.pdfPath(old)), false);
});

test('A relayed PDF reference with no activeDigest is still probed, even in an organization-v1 catalog', async t => {
  const p = profile(t);
  const [row] = p.catalog([paper]);
  row._row.item.pdfVersions = [{ digest: pdfHash(pdf), archive: false, cloud: true }];
  const [remote] = p.catalog([row]);
  assert.equal(remote.hash, '');
  assert.equal(remote.hasPrimaryAttachment, true);
  p.attach(remote);
  assert.match(await p.pull(), /下载 1 个 PDF/);
  assert.equal(p.lib.snapshot(true).items[0].hash, pdfHash(pdf));
});

test('Two origins with the same DOI remain distinct across reads, including legacy attachment path fallback', async t => {
  const p = profile(t);
  const rows = p.catalog([{ ...paper, hash: pdfHash(pdf) }, { ...paper, id: 2, title: '同 DOI 另一条' }]);
  for (const row of rows) row._row.origin = randomUUID();
  const [remote] = p.catalog(rows);
  const second = p.attach(remote, pdf, 1);
  await p.pull();
  assert.deepEqual(p.calls, [index, zipPaths(remote)[0], second]);
  const snapshot = p.lib.snapshot(true);
  assert.equal(snapshot.items.length, 2);
  assert.equal(snapshot.items[0].hash, '');
  assert.equal(snapshot.items[1].hash, pdfHash(pdf));
  await p.pull();
  assert.deepEqual(p.lib.snapshot(true), snapshot);
});

test('Unavailable or invalid catalogs never change SQLite, while raw Uint8Array responses work', async t => {
  const p = profile(t);
  p.lib.edit(0, { title: '本机' });
  const initial = p.lib.snapshot(true);
  await assert.rejects(p.pull(), /未找到/);
  p.storage.get = async () => ({ status: 404 });
  await assert.rejects(p.pull(), /未找到/);
  p.storage.get = async () => { throw Object.assign(Error('missing'), { status: 404 }); };
  await assert.rejects(p.pull(), /未找到/);
  p.storage.get = async () => ({ status: 503 });
  await assert.rejects(p.pull(), /读取.*失败/);
  p.storage.get = async () => Buffer.from('bad');
  await assert.rejects(p.pull(), /压缩包/);
  assert.deepEqual(p.lib.snapshot(true), initial);
  p.storage.get = async () => new Uint8Array(encodeCatalog({ items: [paper] }));
  assert.match(await p.pull(), /新增 1 篇/);
});

function folderData(overrides = {}) {
  return {
    items: [{ ...paper, title: '镜像文献', notes: '目录笔记', tags: ['目录标签'], collectionIds: [2],
      hasPrimaryAttachment: true, pdfName: '目录原文.pdf', getPdf: async () => pdf, ...overrides }],
    collections: [{ id: 2, name: '子分类', parentId: 1 }, { id: 1, name: '上级分类' }],
    warnings: []
  };
}
const readFolder = (p, overrides) => pullFolder(p.lib, folderData(overrides), 'external-root');

test('External folder reads are idempotent across restart and leave the source untouched', async t => {
  const p = profile(t);
  const dir = path.join(p.lib.root, '模拟鸿蒙目录');
  fs.mkdirSync(dir);
  const file = path.join(dir, '目录原文.pdf');
  fs.writeFileSync(file, pdf);
  const modified = fs.statSync(file).mtimeMs;
  p.lib.folder({ name: '本机另有分类' });
  const catalog = folderData({ getPdf: () => fs.promises.readFile(file), reader: { currentPage: 77 },
    aiHistory: ['忽略源端会话'], hash: 'a'.repeat(64) });
  catalog.warnings.push('扫描提醒');
  Object.freeze(catalog.items[0]);
  const msg = await pullFolder(p.lib, catalog, 'external-root');
  assert.match(msg, /鸿蒙外部目录 1 篇.*新增 1 篇.*复制 1 个 PDF.*1 条提醒/);
  const snapshot = p.lib.snapshot(true);
  const [item] = snapshot.items;
  assert.equal(item.title, '镜像文献');
  assert.equal(item.pdfName, '目录原文.pdf');
  assert.equal(item.notes, '目录笔记');
  assert.deepEqual(item.tags, ['目录标签']);
  assert.deepEqual(item.reader, {});
  assert.deepEqual(item.aiHistory, []);
  assert.deepEqual(item.collectionIds, [snapshot.collections.find(c => c.name === '子分类').id]);
  assert.equal(item.hash, pdfHash(pdf));
  assert.deepEqual(fs.readFileSync(p.lib.pdfPath(item)), pdf);
  p.restart();
  assert.match(await pullFolder(p.lib, catalog, 'external-root'), /新增 0 篇.*更新 0 篇.*复制 0 个 PDF/);
  assert.deepEqual(p.lib.snapshot(true), snapshot);
  assert.deepEqual(fs.readdirSync(dir), ['目录原文.pdf']);
  assert.equal(fs.statSync(file).mtimeMs, modified);
  assert.deepEqual(fs.readFileSync(file), pdf);
});

test('External refresh preserves local reading, highlights and AI history while updating imported metadata', async t => {
  const p = profile(t);
  await readFolder(p);
  const [first] = p.lib.snapshot(true).items;
  const reader = { currentPage: 9, annotations: [mark], theme: 'paper', zoomScale: 1.5 };
  const aiHistory = [{ role: 'user', content: '本机问题' }];
  p.lib.save({ reader, aiHistory }, first.id);
  const changes = { title: '目录改题', notes: '目录新笔记', doi: 'https://doi.org/10.1000/SAMPLE',
    reader: {}, aiHistory: [] };
  assert.match(await readFolder(p, changes), /更新 1 篇/);
  const [item] = p.lib.snapshot(true).items;
  assert.equal(item.id, first.id);
  assert.equal(item.title, '目录改题');
  assert.equal(item.notes, '目录新笔记');
  assert.deepEqual(item.reader, reader);
  assert.deepEqual(item.aiHistory, aiHistory);
  assert.match(await readFolder(p, changes), /更新 0 篇/);
  assert.equal(p.lib.snapshot().items.length, 1);
});

test('External edit concurrent with a local change produces just one conflict copy and never replaces the original', async t => {
  const p = profile(t);
  await readFolder(p);
  const [first] = p.lib.snapshot(true).items;
  const newer = { title: '来自另一台设备' };
  let original;
  const result = await readFolder(p, { ...newer, getPdf: async () => {
    p.lib.edit(first.id, { notes: '本机刚写入的笔记', tags: ['自己的标签'] });
    original = p.lib.get(first.id);
    return pdf;
  } });
  assert.match(result, /1 个冲突副本/);
  assert.deepEqual(p.lib.get(first.id), original);
  const snapshot = p.lib.snapshot(true);
  assert.equal(snapshot.items.length, 2);
  assert.match(snapshot.items[0].title, /来自另一台设备.*冲突副本/);
  await readFolder(p, newer);
  assert.deepEqual(p.lib.snapshot(true), snapshot);
});

test('Missing, unreadable and partial folder files can be retried without losing the last working PDF', async t => {
  const p = profile(t);
  const missing = { getPdf: undefined };
  assert.match(await readFolder(p, missing), /1 个 PDF 缺失/);
  const [first] = p.lib.snapshot(true).items;
  assert.equal(first.hash, '');
  assert.match(await readFolder(p), /更新 1 篇.*复制 1 个 PDF/);
  const full = p.lib.get(first.id);
  assert.equal(full.hash, pdfHash(pdf));
  for (const getPdf of [undefined, async () => { throw Error('暂未同步'); }, async () => Buffer.from('partial')]) {
    assert.match(await readFolder(p, { title: '未完成同步', getPdf }), /1 个 PDF 缺失/);
    assert.deepEqual(p.lib.get(first.id), full);
    assert.deepEqual(fs.readFileSync(p.lib.pdfPath(full)), pdf);
  }
  await readFolder(p, { hasPrimaryAttachment: false, getPdf: undefined });
  assert.deepEqual(p.lib.get(first.id), full);
  assert.match(await readFolder(p, { title: '已完成同步' }), /更新 1 篇/);
  const next = Buffer.from(pdf.toString().replace('Test', 'Revised'));
  assert.match(await readFolder(p, { title: '附件更新', getPdf: async () => next }), /1 个冲突副本/);
  assert.equal(p.lib.get(first.id).hash, full.hash);
  assert.equal(p.lib.snapshot(true).items[0].hash, pdfHash(next));
  assert.deepEqual(fs.readFileSync(p.lib.pdfPath(full)), pdf);
});

test('Reused folder IDs with distinct DOIs cannot replace each other, even if their PDF and title match', async t => {
  const p = profile(t);
  await readFolder(p);
  const [original] = p.lib.snapshot(true).items;
  const reused = { doi: '10.1000/new-article' };
  await readFolder(p, reused);
  const saved = p.lib.snapshot(true);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.items[0].doi, reused.doi);
  assert.deepEqual(p.lib.get(original.id), original);
  await readFolder(p);
  await readFolder(p, reused);
  assert.deepEqual(p.lib.snapshot(true), saved);
});

test('Absent and deleted folder records never delete Windows data or revive a local purge', async t => {
  const p = profile(t);
  await readFolder(p);
  const [first] = p.lib.snapshot(true).items;
  await pullFolder(p.lib, { items: [], collections: [], warnings: [] }, 'external-root');
  await readFolder(p, { deletedAt: Date.now() });
  assert.deepEqual(p.lib.get(first.id), first);
  p.lib.batch([first.id], 'trash');
  p.lib.batch([first.id], 'purge');
  let accessed = false;
  assert.match(await readFolder(p, { getPdf: async () => { accessed = true; return pdf; } }), /保护 1 篇/);
  assert.equal(accessed, false);
  assert.equal(p.lib.snapshot().items.length, 0);
  assert.ok(!fs.existsSync(p.lib.pdfPath(first)));
});

test('A local-only attachment cannot turn repeated metadata-only reads into conflicts', async t => {
  const p = profile(t);
  const metadata = { hasPrimaryAttachment: false, getPdf: undefined };
  await readFolder(p, metadata);
  const [first] = p.lib.snapshot(true).items;
  p.lib.save({ hash: p.lib.attach(pdf), pdfName: '仅在本机.pdf', notes: '本机批注' }, first.id);
  const snapshot = p.lib.snapshot(true);
  await readFolder(p, metadata);
  assert.deepEqual(p.lib.snapshot(true), snapshot);
});

test('HarmonyOS StorageService metadata.json flows through the real scanner into Windows SQLite', async t => {
  const { scanFolder } = require('../src/core/harmony-folder.cjs');
  const p = profile(t);
  const source = path.join(p.lib.root, '鸿蒙文库');
  const itemDir = path.join(source, '学术', '生物物理', 'ABC12345');
  fs.mkdirSync(itemDir, { recursive: true });
  const attachment = {
    id: 'ABC12345', itemId: paper.id, fileName: '原文.pdf', fileSize: pdf.length, isPrimary: true,
    relativePath: 'Storage/ABC12345/原文.pdf', mimeType: 'application/pdf'
  };
  const metadata = {
    schemaVersion: 1, itemKey: 'ABC12345', item: { ...paper, hasPrimaryAttachment: true },
    attachment, attachments: [attachment], generatedAt: 100,
    collections: [{ id: 21, name: '生物物理', parentId: 15 }],
    tags: [{ id: 13, name: '新标签' }], notes: [{ articleId: 1, type: 'item', content: '来自手机的笔记' }],
    publicationCopies: [{ id: attachment.id, fileName: attachment.fileName, digest: pdfHash(pdf) }]
  };
  const marker = path.join(itemDir, 'metadata.json');
  const file = path.join(itemDir, attachment.fileName);
  const descriptor = JSON.stringify(metadata);
  fs.writeFileSync(marker, descriptor);
  const preview = await scanFolder(source);
  assert.equal(preview.missing, 1);
  assert.match(await pullFolder(p.lib, preview, 'scanner'), /新增 1 篇.*1 个 PDF 缺失/);
  fs.writeFileSync(file, pdf);
  const available = await scanFolder(source);
  assert.equal(available.available, 1);
  assert.match(await pullFolder(p.lib, available, 'scanner'), /更新 1 篇.*复制 1 个 PDF/);
  const snapshot = p.lib.snapshot(true);
  const [item] = snapshot.items;
  const child = snapshot.collections.find(c => c.name === '生物物理');
  assert.equal(child.parentId, snapshot.collections.find(c => c.name === '学术').id);
  assert.deepEqual(item.collectionIds, [child.id]);
  assert.deepEqual(item.tags, ['新标签']);
  assert.equal(item.notes, '来自手机的笔记');
  assert.equal(item.hash, pdfHash(pdf));
  assert.deepEqual(fs.readFileSync(p.lib.pdfPath(item)), pdf);
  await pullFolder(p.lib, await scanFolder(source), 'scanner');
  assert.deepEqual(p.lib.snapshot(true), snapshot);
  assert.equal(fs.readFileSync(marker, 'utf8'), descriptor);
  assert.deepEqual(fs.readFileSync(file), pdf);
});
