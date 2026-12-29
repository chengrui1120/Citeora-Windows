'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../src/core/library.cjs');
const { writeArchive } = require('../src/core/archive.cjs');
const { importFiles } = require('../src/core/files.cjs');

function profiles(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citeora-profiles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const open = name => new Library(path.join(dir, name));
  const file = path.join(dir, '完整文献库.citeora');
  return { dir, open, file };
}

function save(db, file) {
  return writeArchive(file, db.snapshot(true,true), item => db.pdfPath(item));
}

const bytes = Buffer.from('%PDF-1.4\n' + '% example\n'.repeat(12) + '%%EOF\n');

test('Two SQLite profiles round-trip a library, retain data after restart and deduplicate another import', t => {
  const { dir, open, file } = profiles(t);
  const source = open('源库');
  const reader = {
    currentPage: 3, totalPages: 12, zoomScale: 1.5, fitMode: 'custom', viewMode: 'continuous',
    annotations: [{ id: 'note-id', page: 3, type: 'note', x: 0.2, y: 0.5, text: '复查方法' }],
    lastReadTime: Date.now(), theme: 'paper', sidebarMode: 'marks'
  };
  const subscription = {
    title: '期刊', url: 'https://example.com/feed', updatedAt: 1000,
    articles: [{ guid: 'abc', title: '新闻', date: 500, read: true }]
  };
  try {
    const parentId = source.folder({ name: '主题' });
    const childId = source.folder({ name: '实验', parentId });
    const id = source.save({
      title: '研究', author: '李明; Tang Hu', year: 2024, tags: ['科学', '重点'], collectionIds: [childId],
      doi: '10.1000/test', isStarred: true, readStatus: 1, notes: '读书笔记', bibKey: 'Li2024'
    });
    const pdf = path.join(dir, '论文原件.pdf');
    fs.writeFileSync(pdf, bytes);
    source.attachTo(id, pdf);
    source.save({ reader }, id);
    const trashed = source.save({ title: '已移除的文献' });
    source.batch([trashed], 'trash');
    source.setFeed(subscription);
    assert.equal(save(source, file).attachmentCount, 1);
  } finally { source.close(); }

  const target = open('接收库');
  try {
    target.folder({ name: '已有分类' });
    target.save({ title: '已有文献' });
    const result = importFiles(target, [file]);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.errors, []);
    assert.equal(result.added, 2);
    assert.equal(result.pdfs, 1);
    const again = importFiles(target, [file]);
    assert.equal(again.added, 0);
    assert.equal(again.merged, 2);
    assert.equal(again.pdfs, 0);
    assert.deepEqual(again.errors, []);
  } finally { target.close(); }

  const reopened = open('接收库');
  try {
    const { items, collections, feeds } = reopened.snapshot(true);
    assert.equal(items.length, 3);
    assert.equal(collections.length, 3);
    assert.equal(feeds.length, 1);
    assert.deepEqual({ ...feeds[0], id: undefined }, { ...subscription, id: undefined });
    const item = items.find(row => row.doi === '10.1000/test');
    const child = collections.find(row => row.name === '实验');
    assert.equal(collections.find(row => row.id === child.parentId).name, '主题');
    assert.deepEqual(item.collectionIds, [child.id]);
    assert.deepEqual(item.tags, ['科学', '重点']);
    assert.equal(item.notes, '读书笔记');
    assert.equal(item.bibKey, 'Li2024');
    assert.equal(item.readStatus, 1);
    assert.equal(item.isStarred, true);
    assert.deepEqual(item.reader, reader);
    assert.equal(item.pdfName, '论文原件.pdf');
    assert.deepEqual(fs.readFileSync(reopened.pdfPath(item)), bytes);
    assert.ok(items.find(row => row.title === '已移除的文献').deletedAt > 0);
    assert.equal(fs.readdirSync(reopened.storage).length, 1);
  } finally { reopened.close(); }
});

test('Preserve the previous backup when a managed PDF has changed on disk', t => {
  const { dir, open, file } = profiles(t);
  const source = open('来源');
  try {
    const pdf = path.join(dir, 'study.pdf');
    fs.writeFileSync(pdf, bytes);
    assert.equal(importFiles(source, [pdf]).pdfs, 1);
    save(source, file);
    const original = fs.readFileSync(file);
    const [item] = source.snapshot(true).items;
    fs.appendFileSync(source.pdfPath(item), '\n% changed');
    assert.throws(() => save(source, file), /已更改/);
    assert.deepEqual(fs.readFileSync(file), original);
  } finally { source.close(); }
});
test('An empty Windows library restores distinct manual records with identical DOI', t => {
  const {open,file}=profiles(t)
  const a=open('source'), b=open('restored')
  try {
    a.save({title:'Author manuscript',doi:'10.1000/x',notes:'Draft',dateModified:12345678})
    a.save({title:'Final article',doi:'10.1000/x',notes:'Published'})
    save(a,file)
    const report=importFiles(b,[file])
    assert.equal(report.added,2)
    const items=b.snapshot().items
    assert.equal(items.find(x=>x.notes==='Draft').dateModified,12345678)
    assert.ok(items.some(x=>x.notes==='Published'))
  } finally {a.close();b.close()}
})

test('Multiple PDFs survive restoration, progress edits and re-export without entering cloud snapshots', t => {
  const { open, file } = profiles(t);
  const a = open('withExtras'), b = open('restore');
  try {
    const extraBytes = Buffer.concat([Buffer.from('%PDF-1.7\n% supplement\n'), bytes]);
    const record = { title: '主文献', pdfName: '主文.pdf', getPdf: () => bytes, reader: { currentPage: 2 },
      extraPdfs: [{ pdfName: '补充.pdf', getPdf: () => extraBytes, reader: { currentPage: 7, annotations: [{id:'a'}] } }] };
    const result = a.importItems([record]);
    assert.equal(result.pdfs, 2);
    assert.equal(a.snapshot(true).items[0].extraPdfs, undefined);
    assert.equal(save(a,file).attachmentCount, 2);
    const progress = [];
    const restored = importFiles(b,[file],0,(n,total)=>progress.push([n,total]));
    assert.deepEqual(progress, [[1,1]]);
    assert.equal(restored.backup, true);
    assert.equal(restored.pdfs, 2);
    const [main] = b.snapshot().items;
    const [extra] = main.extraPdfs;
    assert.ok(extra.id < 0);
    assert.equal(extra.page, 7);
    assert.equal(extra.markCount, 1);
    assert.equal(main.page, 2);
    assert.equal(extra.hash, undefined);
    const f = b.pdfPath(b.readerItem(extra.id));
    assert.deepEqual(fs.readFileSync(f), extraBytes);
    b.saveReader(extra.id, { currentPage: 8, annotations: [{id:'new'}] });
    assert.equal(importFiles(b,[file]).pdfs, 0);
    assert.equal(b.readerItem(extra.id).reader.currentPage, 8);
    assert.equal(b.readerItem(main.id).reader.currentPage, 2);
    assert.equal(b.snapshot().items[0].extraPdfs.length, 1);
    const other = b.importItems([{ title: '共享附件', getPdf: () => extraBytes }]).ids[0];
    b.batch([other],'trash');
    b.batch([other],'purge');
    assert.equal(fs.existsSync(f),true);
    b.batch([main.id],'trash');
    b.batch([main.id],'purge');
    assert.throws(()=>b.readerItem(extra.id), /找不到/);
    assert.equal(fs.existsSync(f),false);
  } finally { a.close(); b.close(); }
});

test('Re-import uses the exact PDF for repeated DOIs and keeps each distinct backup row', t => {
  const {open,file}=profiles(t);
  const a=open('duplicates'), b=open('existing');
  try {
    const rows = [1,2].map(n=>({ title:'Same', doi:'10.1000/same', notes:'note '+n,
      pdfName:n+'.pdf', getPdf:()=>Buffer.concat([Buffer.from('%'+n+'\n'),bytes]) }));
    a.importItems(rows,0,true);
    save(a,file);
    b.save({title:'existing'});
    assert.equal(importFiles(b,[file]).added,2);
    const before=b.snapshot(true).items.map(x=>[x.hash,x.notes]);
    const r=importFiles(b,[file]);
    assert.equal(new Set(r.ids).size,2);
    assert.equal(r.added,0);
    assert.equal(r.warnings.length,0);
    assert.deepEqual(b.snapshot(true).items.map(x=>[x.hash,x.notes]),before);
  } finally { a.close(); b.close(); }
});
