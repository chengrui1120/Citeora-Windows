'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const AdmZip = require('adm-zip');
const { readArchive, writeArchive } = require('../src/core/archive.cjs');

const pdf = Buffer.from('%PDF-1.7\n' + '% placeholder\n'.repeat(10) + '%%EOF\n');
const sha = createHash('sha256').update(pdf).digest('hex');
const kind = 'citeora-library';
const marks = [{ id: 'A1', type: 'note', page: 2, x: 0.25, y: 0.48, text: '复读' }];
const state = { currentPage: 2, totalPages: 7, lastReadTime: 99, viewMode: 'spread', fitMode: 'page', zoomScale: 2 };
const sample = { id: 3, title: '论文 A', author: '李四; 王五', doi: '10.1234/sample', year: 2020, readStatus: 1,
  isStarred: true, bibKey: 'Li2020', notes: '原文\n原文', tags: ['重点'], collectionIds: [8], pdfName: '原文 A.pdf',
  reader: { ...state, annotations: marks, theme: 'paper', sidebarMode: 'marks' } };
const snapshot = {
  items: [sample, { id: 5, title: '论文 B', deletedAt: 90210 }],
  collections: [{ id: 8, name: '子类', parentId: 1 }, { id: 1, name: '母类', parentId: 0 }],
  feeds: [{ id: 7, url: 'https://example.org/feed', title: '示例', articles: [{ guid: 'a', title: '今日', isRead: true }] }]
};

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citeora-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '文献库.citeora');
  const source = path.join(dir, '论文.pdf');
  fs.writeFileSync(source, pdf);
  return { dir, file, source };
}

function mockBackup(file, change = () => {}) {
  const header = { kind, schemaVersion: 2, exportedAt: 285, pdfVersionFormat: 1, recordType: 'header' };
  const manifest = { kind, schemaVersion: 2, exportedAt: 285, itemCount: 1, attachmentCount: 2 };
  const row = {
    sourceId: 25, item: { title: '鸿蒙文献', issue: 9, filePath: 'Storage/00000001/x.pdf' }, collectionIds: [9],
    tags: [{ id: 30, name: '光学' }], notes: [{ content: '甲' }, { content: '乙' }],
    activeDigest: sha, pdfVersions: [
      { digest: sha, archive: false, reading: state, marks: { annotationsJson: JSON.stringify(marks), modifiedTime: 100 } }
    ],
    attachments: [
      { attachment: { fileName: 'other.pdf', isPrimary: false }, relativePath: 'files/x/other.pdf' },
      { attachment: { fileName: '测试.pdf', fileSize: pdf.length, isPrimary: true },
        relativePath: 'files/00000001/测试.pdf', sha256: sha }
    ]
  };
  const lines = [
    header, { recordType: 'collection', collection: { id: 9, name: '论文' } },
    { recordType: 'feed', feed: { title: '期刊', url: 'https://example.org/feed' } },
    { recordType: 'website' }, { recordType: 'tombstone' }, { recordType: 'item', item: row },
    { recordType: 'readstate' }, { recordType: 'end', itemCount: 1, attachmentCount: 2 }
  ];
  const zip = new AdmZip();
  change({ header, manifest, row, lines });
  zip.addFile('备份/manifest.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('备份/library.jsonl', Buffer.from('\ufeff' + lines.map(r => JSON.stringify(r)).join('\r\n')));
  zip.addFile('备份/files/00000001/测试.pdf', pdf);
  zip.addFile('备份/files/x/other.pdf', pdf);
  zip.writeZip(file);
}

test('Windows backup roundtrip preserves PDF, collection links, notes, reader and feed articles', t => {
  const { file, source } = temp(t);
  const m = writeArchive(file, snapshot, item => item.id === 3 ? source : null);
  assert.equal(m.attachmentCount, 1);
  assert.equal(m.itemCount, 2);
  const zip = new AdmZip(file);
  const sourceData = zip.readAsText('library.jsonl');
  assert.equal(sourceData.includes(source), false);
  const lines = sourceData.trim().split('\n').map(x => JSON.parse(x));
  const row = lines.find(l => l.recordType === 'item').item;
  assert.equal(row.activeDigest, sha);
  assert.equal(row.pdfVersions[0].reading.currentPage, 2);
  assert.deepEqual(JSON.parse(row.pdfVersions[0].marks.annotationsJson), marks);
  assert.deepEqual(zip.readFile(row.attachments[0].relativePath), pdf);
  const restored = readArchive(file);
  assert.deepEqual(restored.warnings, []);
  for (const [key, value] of Object.entries(sample)) assert.deepEqual(restored.items[0][key], value, key);
  assert.equal(restored.items[1].deletedAt, 90210);
  assert.deepEqual(restored.items[0].getPdf(), pdf);
  assert.deepEqual(restored.feeds[0].articles, snapshot.feeds[0].articles);
  assert.equal(restored.collections[0].parentId, 1);
});

test('HarmonyOS schema 2 nested ZIP loads active version by digest and ignores auxiliary records', t => {
  const { file } = temp(t);
  mockBackup(file);
  const { items, warnings, collections, feeds } = readArchive(file);
  assert.equal(collections[0].name, '论文');
  assert.equal(feeds[0].title, '期刊');
  assert.equal(items[0].title, '鸿蒙文献');
  assert.equal(items[0].issue, '9');
  assert.equal(items[0].notes, '甲\n\n乙');
  assert.equal(items[0].filePath, undefined);
  assert.deepEqual(items[0].tags, ['光学']);
  assert.deepEqual(items[0].reader, { ...state, annotations: marks });
  assert.deepEqual(items[0].getPdf(), pdf);
  assert.match(warnings.join(' '), /跳过 1/);
});

test('Legacy schema 1 supports direct reading state and first unmarked PDF', t => {
  const { file } = temp(t);
  const zip = new AdmZip();
  zip.addFile('library.json', Buffer.from(JSON.stringify({
    kind, schemaVersion: 1, collections: [], items: [{
      item: { id: 7, title: 'Legacy' }, readingState: state,
      annotationsJson: JSON.stringify(marks),
      attachments: [{ attachment: { fileName: 'a.pdf' }, relativePath: 'files/a.pdf' }]
    }]
  })));
  zip.addFile('files/a.pdf', pdf);
  zip.writeZip(file);
  const item = readArchive(file).items[0];
  assert.equal(item.id, 7);
  assert.deepEqual(item.reader, { ...state, annotations: marks });
  assert.deepEqual(item.getPdf(), pdf);
});

test('Malformed headers, truncation, unsafe paths, inconsistent counts and corrupt PDFs are rejected', t => {
  const { file } = temp(t);
  mockBackup(file, ({ header }) => header.kind = 'something-else');
  assert.throws(() => readArchive(file), /格式/);
  mockBackup(file, ({ manifest }) => manifest.itemCount++);
  assert.throws(() => readArchive(file), /清单/);
  mockBackup(file, ({ lines }) => lines.pop());
  assert.throws(() => readArchive(file), /不完整/);
  mockBackup(file, ({ row }) => row.attachments[1].relativePath = '../x.pdf');
  assert.throws(() => readArchive(file), /路径/);
  mockBackup(file, ({ row }) => row.activeDigest = row.attachments[1].sha256 = 'a'.repeat(64));
  assert.throws(() => readArchive(file).items[0].getPdf(), /校验/);
});

test('Backup failures leave the original package intact', t => {
  const { file, source } = temp(t);
  fs.writeFileSync(file, 'previous');
  assert.throws(() => writeArchive(file, snapshot, () => null), /找不到/);
  fs.writeFileSync(source, 'not a pdf');
  assert.throws(() => writeArchive(file, snapshot, () => source), /无效/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'previous');
  assert.throws(() => writeArchive(file, { items: [], collections: [{ id: 1, name: '循环', parentId: 1 }] }), /循环/);
});

test('Zotero RDF resolves collections, creators, journal, notes, tags and in-folder attachments', t => {
  const { dir } = temp(t);
  const file = path.join(dir, 'test.rdf');
  fs.mkdirSync(path.join(dir, 'files', '2'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'files', '2', 'a b.pdf'), pdf);
  const raw = [
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '<z:Collection rdf:about="#c1"><dc:title>Parent</dc:title><dcterms:hasPart rdf:resource="#c2"/></z:Collection>',
    '<z:Collection rdf:about="#c2"><dc:title>Child</dc:title><dcterms:hasPart rdf:resource="#a"/></z:Collection>',
    '<bib:Article rdf:about="#a"><z:itemType>journalArticle</z:itemType><dc:title>A &amp; B</dc:title>',
    '<bib:authors><rdf:Seq><rdf:li><foaf:Person><foaf:givenName>John</foaf:givenName><foaf:surname>Li</foaf:surname></foaf:Person></rdf:li>',
    '<rdf:li rdf:resource="#person"/></rdf:Seq></bib:authors>',
    '<dc:date>2024-05</dc:date><dc:identifier>DOI 10.1234/zotero</dc:identifier>',
    '<dc:subject>Review</dc:subject><dcterms:isPartOf rdf:resource="#j"/>',
    '<link:link rdf:resource="#file"/><dcterms:isReferencedBy rdf:resource="#note"/></bib:Article>',
    '<foaf:Person rdf:about="#person"><foaf:name>张三</foaf:name></foaf:Person>',
    '<bib:Journal rdf:about="#j"><dc:title>Journal</dc:title><prism:volume>2</prism:volume></bib:Journal>',
    '<bib:Memo rdf:about="#note"><z:itemType>note</z:itemType><rdf:value>&lt;p&gt;笔记&lt;/p&gt;</rdf:value></bib:Memo>',
    '<z:Attachment rdf:about="#file"><z:itemType>attachment</z:itemType><rdf:resource rdf:resource="files/2/a%20b.pdf"/></z:Attachment>',
    '</rdf:RDF>'
  ].join('');
  fs.writeFileSync(file, raw);
  const { items, collections, warnings } = readArchive(file);
  assert.deepEqual(warnings, []);
  assert.equal(items.length, 1);
  assert.equal(collections[1].parentId, collections[0].id);
  assert.deepEqual(items[0].collectionIds, [collections[1].id]);
  assert.equal(items[0].title, 'A & B');
  assert.equal(items[0].author, 'John Li; 张三');
  assert.equal(items[0].year, 2024);
  assert.equal(items[0].publication, 'Journal');
  assert.equal(items[0].volume, '2');
  assert.equal(items[0].notes, '笔记');
  assert.equal(items[0].doi, '10.1234/zotero');
  assert.deepEqual(items[0].tags, ['Review']);
  assert.deepEqual(items[0].getPdf(), pdf);
  fs.writeFileSync(file, raw.replace('files/2/a%20b.pdf', 'files/%2e%2e/论文.pdf'));
  assert.equal(readArchive(file).items[0].getPdf, undefined);
  assert.match(readArchive(file).warnings.join(' '), /未找到/);
  fs.writeFileSync(file, '<!DOCTYPE rdf:RDF>' + raw);
  assert.throws(() => readArchive(file), /DTD/);
});
