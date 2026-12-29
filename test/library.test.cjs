'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/core/library.cjs');
const { importFiles, importWeb, pullFeed } = require('../src/core/files.cjs');
const bibliography = require('../src/core/bibliography.cjs');

function profile(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citeora-library-'));
  const lib = new Library(path.join(root, '文献库'));
  t.after(() => {
    lib.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function fixture(name, content) {
    const file = path.join(root, name);
    fs.writeFileSync(file, content);
    return file;
  }
  return { lib, fixture, root };
}

// Small valid one-page PDFs with different metadata. Generate the xref offsets
// so these fixtures also work if PDF validation later parses the document.
function pdf(label = 'Example') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> >>',
    '<< /Title (' + label + ') >>'
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += offsets.length + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const xref = Buffer.byteLength(body);
  body += 'xref\n0 5\n0000000000 65535 f \n';
  for (const n of offsets) body += String(n).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(body + 'trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}

test('Manual metadata edits normalize input and preserve managed files, dates and annotations', t => {
  const { lib, fixture } = profile(t);
  const category = lib.folder({ name: '研究' });
  const id = lib.edit(0, {
    title: ' 文献 A ', author: '张三; 李四', year: '2025', doi: 'HTTPS://doi.org/10.1234/ABC',
    tags: [' 综述 ', '', '综述', '参考'], collectionIds: [category, String(category), 99999],
    summary: '摘要', publication: '示例期刊', bibKey: 'Zhang25', readStatus: '1'
  });
  lib.attachTo(id, fixture('原文.pdf', pdf()));
  const reader = { currentPage: 1, annotations: [{ id: 'n1', text: '复查' }] };
  lib.save({ reader }, id);
  const before = lib.get(id);
  assert.equal(before.year, 2025);
  assert.equal(before.doi, '10.1234/abc');
  assert.deepEqual(before.collectionIds, [category]);
  assert.deepEqual(before.tags, ['综述', '参考']);
  assert.equal(before.readStatus, 1);
  assert.equal(before.title, '文献 A');
  assert.equal(lib.edit(id, {
    id: 777, title: '文献 A 修订版', notes: '新笔记', isStarred: true, readStatus: 2,
    dateAdded: 1, dateModified: 2, deletedAt: 3, hash: 'a'.repeat(64), reader: {}, pdfName: '其他.pdf'
  }), id);
  const after = lib.get(id);
  for (const key of ['id', 'year', 'hash', 'dateAdded', 'deletedAt', 'pdfName', 'reader', 'summary', 'publication', 'bibKey']) {
    assert.deepEqual(after[key], before[key], key);
  }
  assert.equal(after.title, '文献 A 修订版');
  assert.equal(after.notes, '新笔记');
  assert.equal(after.isStarred, true);
  assert.equal(after.readStatus, 2);
  assert.equal(after.hasPrimaryAttachment, true);
  const [summary] = lib.snapshot().items;
  assert.equal(summary.markCount, 1);
  assert.equal(summary.page, 1);
  assert.equal(summary.reader, undefined);
  assert.equal(summary.hash, undefined);
  assert.throws(() => lib.edit(id, { title: '  ' }), /标题/);
  assert.throws(() => lib.edit(0, { notes: '缺少标题' }), /标题/);
  assert.throws(() => lib.edit(999, { title: '过期的编辑' }), /找不到/);
  assert.throws(() => lib.attachTo(id, fixture('替换.pdf', pdf('New'))), /已有/);
  assert.deepEqual(lib.snapshot(true).items, [after]);
  assert.deepEqual(fs.readFileSync(lib.pdfPath(after)), pdf());
});

test('Moving and reordering collections rejects cycles, missing parents and normalized duplicate names', t => {
  const { lib } = profile(t);
  const a = lib.folder({ name: 'Ａ组' });
  const b = lib.folder({ name: 'B组' });
  const c = lib.folder({ name: 'C组' });
  const sub = lib.folder({ name: '子组', parentId: a });
  const leaf = lib.folder({ name: '文献', parentId: sub });
  const rows = lib.collections();
  assert.throws(() => lib.folder({ id: a, name: 'A组', parentId: a }), /子分类/);
  assert.throws(() => lib.folder({ id: a, name: 'A组', parentId: leaf }), /子分类/);
  assert.throws(() => lib.folder({ id: b, name: 'B组', parentId: 8888 }), /上级/);
  assert.throws(() => lib.folder({ name: ' a组 ' }), /同名/);
  assert.throws(() => lib.folder({ name: '  ' }), /名称/);
  assert.deepEqual(lib.collections(), rows);
  const siblings = parent => lib.collections().filter(c => c.parentId === parent).map(c => c.id);
  lib.folder({ id: c, name: 'C组', before: a });
  assert.deepEqual(siblings(0), [c, a, b]);
  lib.folder({ id: sub, name: '重命名', parentId: b });
  assert.deepEqual(siblings(a), []);
  assert.deepEqual(siblings(b), [sub]);
  assert.deepEqual(siblings(sub), [leaf]);
  assert.equal(lib.collections().find(c => c.id === sub).name, '重命名');
});

test('Deleting a collection promotes children and removes just its memberships including trashed rows', t => {
  const { lib } = profile(t);
  const top = lib.folder({ name: '主题' });
  const middle = lib.folder({ name: '分组', parentId: top });
  const child = lib.folder({ name: '专题', parentId: middle });
  const one = lib.edit(0, { title: 'One', collectionIds: [middle, child] });
  const two = lib.edit(0, { title: 'Two', collectionIds: [top, middle] });
  lib.batch([two], 'trash');
  lib.folder({ id: middle, remove: true });
  assert.deepEqual(lib.get(one).collectionIds, [child]);
  assert.deepEqual(lib.get(two).collectionIds, [top]);
  assert.ok(lib.get(two).deletedAt);
  assert.equal(lib.collections().find(c => c.id === child).parentId, top);
  assert.equal(lib.collections().length, 2);
});

test('Drag targets and bulk actions add, remove or label selected entries atomically', t => {
  const { lib } = profile(t);
  const first = lib.folder({ name: '甲' });
  const second = lib.folder({ name: '乙' });
  const a = lib.edit(0, { title: 'A', collectionIds: [first] });
  const b = lib.edit(0, { title: 'B', collectionIds: [first] });
  const c = lib.edit(0, { title: 'C' });
  const selection = [a, b, a];
  lib.batch(selection, 'collect', second);
  lib.batch(selection, 'collect', second);
  lib.batch(selection, 'tag', '重要');
  lib.batch(selection, 'tag', '重要');
  lib.batch(selection, 'status', 2);
  lib.batch(selection, 'star', true);
  lib.batch([a], 'uncollect', first);
  assert.deepEqual(lib.get(a).collectionIds, [second]);
  assert.deepEqual(lib.get(b).collectionIds, [first, second]);
  for (const id of [a, b]) {
    const item = lib.get(id);
    assert.deepEqual(item.tags, ['重要']);
    assert.equal(item.readStatus, 2);
    assert.equal(item.isStarred, true);
  }
  assert.deepEqual(lib.get(c).tags, []);
  assert.equal(lib.get(c).isStarred, false);
  const snapshot = lib.snapshot(true);
  assert.throws(() => lib.batch([a, 99999], 'star', false), /找不到/);
  assert.throws(() => lib.batch([a], 'invalid'), /未知/);
  assert.deepEqual(lib.snapshot(true), snapshot);
  lib.batch([a, b], 'star', false);
  assert.equal(lib.get(a).isStarred, false);
});

test('File imports join a PDF to its title, deduplicate renamed copies and enrich by canonical DOI', t => {
  const { lib, fixture } = profile(t);
  const one = lib.folder({ name: '分类一' });
  const two = lib.folder({ name: '分类二' });
  const bib = fixture('论文.bib', '@article{Li2022, title={Study A}, year={2022}, doi={10.1234/Example}}');
  const ris = fixture('文献.ris', 'TY  - JOUR\nTI  - Other title\nDO  - 10.1234/example\nAB  - Import summary\nER  -\n');
  const r1 = importFiles(lib, [bib], one);
  assert.deepEqual(r1.errors, []);
  assert.equal(r1.added, 1);
  const id = r1.ids[0];
  lib.edit(id, { notes: '用户备注', isStarred: true });
  const files = [fixture('Study A.PDF', pdf()), fixture('副本.pdf', pdf()), ris];
  const r2 = importFiles(lib, files, two);
  assert.deepEqual(r2.errors, []);
  assert.deepEqual(r2.warnings, []);
  assert.equal(r2.added, 0);
  assert.equal(r2.merged, 3);
  assert.equal(r2.pdfs, 1);
  assert.deepEqual(r2.ids, [id, id, id]);
  const item = lib.get(id);
  assert.equal(item.title, 'Study A');
  assert.equal(item.doi, '10.1234/example');
  assert.equal(item.notes, '用户备注');
  assert.equal(item.summary, 'Import summary');
  assert.equal(item.isStarred, true);
  assert.deepEqual(item.collectionIds, [one, two]);
  assert.equal(item.pdfName, 'Study A.PDF');
  assert.deepEqual(fs.readFileSync(lib.pdfPath(item)), pdf());
  assert.equal(fs.readdirSync(lib.storage).length, 1);
  lib.batch([id], 'trash');
  const again = importFiles(lib, [bib]);
  assert.equal(again.added, 0);
  assert.match(again.warnings.join(' '), /回收站/);
  assert.ok(lib.get(id).deletedAt > 0);
});

test('Matching handles homonyms and preserves local PDF, notes and annotations on a DOI conflict', t => {
  const { lib } = profile(t);
  const reader = { currentPage: 1, annotations: [{ id: 'left' }] };
  const a = lib.importItems([
    { title: '同名', year: 2023, author: 'A', doi: '10.1234/a', notes: '甲', reader, getPdf: () => pdf() },
    { title: '同名', year: 2024, author: 'A' },
    { title: '同名', year: 2023, author: 'B' },
    { title: '同名', year: 2023, author: 'A', doi: '10.1234/b' }
  ]);
  assert.equal(a.added, 4);
  const update = {
    doi: 'doi: 10.1234/A', title: '更改后的标题', notes: '乙', tags: ['新标签'], getPdf: () => pdf('different'),
    reader: { currentPage: 2, annotations: [{ id: 'right' }] }
  };
  const b = lib.importItems([update, update]);
  assert.equal(b.merged, 2);
  assert.equal(b.pdfs, 0);
  assert.match(b.warnings.join(' '), /附件/);
  assert.match(b.warnings.join(' '), /批注/);
  const item = lib.get(a.ids[0]);
  assert.equal(item.notes, '甲\n\n乙');
  assert.equal(item.title, '同名');
  assert.deepEqual(item.reader, reader);
  assert.deepEqual(item.tags, ['新标签']);
  assert.deepEqual(fs.readFileSync(lib.pdfPath(item)), pdf());
});

test('Trash restoration and permanent deletion respect shared PDF references and original files', t => {
  const { lib, fixture } = profile(t);
  const file = fixture('原件.pdf', pdf());
  const one = lib.edit(0, { title: '第一篇' });
  const two = lib.edit(0, { title: '第二篇' });
  lib.attachTo(one, file);
  lib.attachTo(two, file);
  const managed = lib.pdfPath(lib.get(one));
  assert.equal(lib.pdfPath(lib.get(two)), managed);
  assert.notEqual(file, managed);
  assert.equal(fs.readdirSync(lib.storage).length, 1);
  lib.batch([one, two], 'trash');
  lib.batch([two], 'restore');
  assert.equal(lib.get(two).deletedAt, 0);
  assert.throws(() => lib.batch([one, two], 'purge'), /回收站/);
  assert.ok(lib.get(one).deletedAt > 0);
  assert.deepEqual(fs.readFileSync(managed), pdf());
  lib.batch([one], 'purge');
  assert.throws(() => lib.get(one), /找不到/);
  assert.deepEqual(fs.readFileSync(managed), pdf());
  assert.ok(lib.get(two).hasPrimaryAttachment);
  lib.batch([two], 'trash');
  lib.batch([two], 'purge');
  assert.equal(fs.existsSync(managed), false);
  assert.deepEqual(fs.readFileSync(file), pdf());
  assert.deepEqual(lib.snapshot().items, []);
});

test('Malformed files are reported per file without replacing records or blocking the next import', t => {
  const { lib, fixture, root } = profile(t);
  const id = lib.edit(0, { title: '保留', notes: '原样保留' });
  const before = lib.get(id);
  const invalid = [
    fixture('保留.pdf', '<html>This is not a PDF</html>'),
    fixture('空文献.bib', 'not bibtex'),
    fixture('无标题.ris', 'TY  - JOUR\nER  -\n'),
    fixture('损坏.json', '{"items": '),
    fixture('损坏.rdf', '<rdf:RDF>'),
    fixture('损坏.citeora', 'not a ZIP'),
    fixture('不支持.txt', 'unsupported'),
    path.join(root, '找不到.pdf')
  ];
  const result = importFiles(lib, [...invalid, fixture('有效.PDF', pdf())]);
  assert.equal(result.errors.length, invalid.length, JSON.stringify(result));
  assert.equal(result.added, 1);
  assert.equal(result.merged, 0);
  assert.equal(result.pdfs, 1);
  assert.deepEqual(lib.get(id), before);
  assert.equal(lib.snapshot().items.length, 2);
  assert.equal(fs.readdirSync(lib.storage).length, 1);
  assert.throws(() => lib.attachTo(id, invalid[0]), /PDF/);
  assert.equal(lib.get(id).hasPrimaryAttachment, false);
});

test('A failed optional online PDF still imports metadata and a retry only fills the missing attachment', async t => {
  const { lib } = profile(t);
  const record = { title: '联网导入', doi: '10.1234/retry', pdfUrl: 'https://example.org/test.pdf' };
  const download = t.mock.method(bibliography, 'downloadPdf', async () => { throw new Error('模拟超时'); });
  const initial = await importWeb(lib, record, 0, true);
  assert.equal(initial.added, 1);
  assert.match(initial.warnings.join(' '), /模拟超时/);
  assert.equal(lib.get(initial.ids[0]).hasPrimaryAttachment, false);
  download.mock.mockImplementation(async () => pdf());
  const retry = await importWeb(lib, record, 0, true);
  assert.equal(retry.merged, 1);
  assert.equal(retry.pdfs, 1);
  assert.equal(lib.get(initial.ids[0]).hasPrimaryAttachment, true);
  await importWeb(lib, record, 0, true);
  assert.equal(download.mock.callCount(), 2);
});

test('Refreshing a feed retains read state, sorts by publication date and rejects duplicate subscriptions', async t => {
  const { lib } = profile(t);
  const url = 'https://example.org/feed';
  const first = { guid: 'a', title: '第一篇', date: 100 };
  const fetch = t.mock.method(bibliography, 'readFeed', async () => ({ title: '示例', articles: [first] }));
  const id = await pullFeed(lib, { url });
  const feed = lib.feed(id);
  feed.articles[0].read = true;
  lib.setFeed(feed);
  fetch.mock.mockImplementation(async () => ({
    title: '示例', articles: [{ ...first, title: '勘误' }, { guid: 'b', date: 200, title: '第二篇' }]
  }));
  await pullFeed(lib, { id, url });
  assert.deepEqual(lib.feed(id).articles.map(a => [a.title, a.read]), [['第二篇', false], ['勘误', true]]);
  await assert.rejects(() => pullFeed(lib, { url }), /已添加/);
  assert.equal(lib.snapshot().feeds.length, 1);
  lib.removeFeed(id);
  assert.throws(() => lib.feed(id), /不存在/);
});

test('Deleting a parent with a promoted name collision leaves folders and memberships intact', t => {
  const { lib } = profile(t);
  lib.folder({ name: 'A组' });
  const container = lib.folder({ name: 'B组' });
  const child = lib.folder({ name: 'Ａ组', parentId: container });
  const id = lib.edit(0, { title: '分类测试', collectionIds: [container, child] });
  const before = lib.snapshot(true);
  assert.throws(() => lib.folder({ id: container, remove: true }), /同名/);
  assert.deepEqual(lib.snapshot(true), before);
  lib.folder({ id: child, name: 'A组文献', parentId: container });
  lib.folder({ id: container, remove: true });
  assert.deepEqual(lib.get(id).collectionIds, [child]);
  assert.equal(lib.collections().find(c => c.id === child).parentId, 0);
});

test('Different explicit DOIs retain distinct records even when they reference identical bytes', t => {
  const { lib } = profile(t);
  const records = ['10.1000/alpha', '10.1000/beta'].map(doi => ({
    title: '同一期刊整期 PDF', year: 2023, doi, getPdf: () => pdf()
  }));
  const initial = lib.importItems(records);
  assert.equal(initial.added, 2);
  assert.equal(initial.merged, 0);
  assert.deepEqual(initial.errors, []);
  assert.deepEqual(initial.ids.map(id => lib.get(id).doi), records.map(row => row.doi));
  assert.equal(fs.readdirSync(lib.storage).length, 1);
  const again = lib.importItems(records);
  assert.equal(again.added, 0);
  assert.equal(again.merged, 2);
  assert.deepEqual(again.ids, initial.ids);
});

test('A truncated PDF with only a header or without EOF cannot enter storage', t => {
  const { lib, fixture } = profile(t);
  const files = [
    fixture('只有开头.pdf', '%PDF-1.5\n'),
    fixture('中断.pdf', pdf().subarray(0, -6))
  ];
  const result = importFiles(lib, files);
  assert.equal(result.errors.length, 2);
  assert.equal(result.added, 0);
  assert.equal(result.pdfs, 0);
  assert.deepEqual(lib.snapshot().items, []);
  assert.deepEqual(fs.readdirSync(lib.storage), []);
});
