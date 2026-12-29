'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');
const { patchReaders } = require('../src/core/compat-reader-wire.cjs');
const { decodeCatalog, encodeCatalog } = require('../src/core/compat-catalog.cjs');

const primary = 'a'.repeat(64), earlier = 'b'.repeat(64);
const future = 4000000000000;
const oldNote = { id: 'n0', type: 'note', page: 1, x: 0.4, y: 0.5, text: '旧便笺' };
const newMarks = [
  { id: 'n1', type: 'note', page: 2, x: 0.4, y: 0.5, text: '新增中文便笺' },
  { id: 2, type: 'textHighlight', positions: [{ pageIndex: 1, rects: [[30, 27, 42, 41]] }] },
  { id: 'under', type: 'underline', page: 3, rects: [{ x: '0.1', y: '0.2', w: '0.4', h: '0.3' }] },
  { id: 'ink', type: 'ink', page: 1, points: [{ x: 0, y: 0.2 }, { x: 0.9, y: 1 }] },
  { id: 'area', type: 'area', x: -0.1, y: 0.5, w: 0.3, h: 0.5, position: { pageIndex: 0 } },
  { id: 'vNext', type: 'future', extension: { unknown: true } }
];
const stream = 'original/library.jsonl';
const manifest = 'original/manifest.json';
const patch = (bytes, reader) => patchReaders(bytes, new Map([[1, reader]]));
const lines = zip => zip.readAsText(stream).split('\n');
const active = bytes => decodeCatalog(bytes).items[1]._row.item.pdfVersions[1];

function fixture(change = () => {}) {
  const zip = new AdmZip();
  const header = { recordType: 'header', kind: 'citeora-library', schemaVersion: 2,
    exportedAt: 42, organizationVersion: 1, explicitRelayDisputes: true };
  const first = { recordType: 'item', item: { sourceId: 1, item: { id: 1, title: '第一篇' }, attachments: [] } };
  const current = {
    archive: false, digest: primary, futureVersion: '保留',
    marks: { annotationsJson: JSON.stringify(JSON.stringify([oldNote])), modifiedTime: future, extra: '保留' },
    reading: { id: 40, articleId: 8, currentPage: 1, totalPages: 10, lastReadTime: 20,
      zoomScale: 1, fitMode: 'width', viewMode: 'continuous', extra: ['x"\\}]}', '保留'] }
  };
  const target = { recordType: 'item', origin: '32a72618-2a82-4bb7-a353-9fac3ab29c2a',
    item: {
      item: { id: 8, title: '文献 "复杂" [] {}', dateModified: 30, extraNumber: 101 },
      sourceId: 8, activeDigest: primary, annotationsJson: '[]', annotationsModifiedTime: 0, readingState: null,
      notes: [{ content: '普通笔记' }], attachments: [], pdfVersions: [
        { archive: true, digest: earlier, marks: { annotationsJson: '[]', modifiedTime: 100 }, reading: null }, current
      ]
    } };
  const end = { recordType: 'end', itemCount: 2, attachmentCount: 0 };
  change({ zip, header, first, target, current, end });
  const records = [header, first, { recordType: 'tombstone', tombstones: [{ key: 'doi:10.1234/x' }] },
    { recordType: 'future', extra: 'opaque' }, target, { recordType: 'readstate', addedKeys: ['one'] }, end];
  const raw = records.map(x => ' \t' + JSON.stringify(x) + ' ').join('\r\n\r\n')
    .replace('"extraNumber":101', '"extraNumber" : 90071992547409931234');
  zip.addFile(stream, Buffer.from('\ufeff' + raw + '\r\n'));
  zip.addFile(manifest, Buffer.from(JSON.stringify({ kind: header.kind, schemaVersion: 2,
    exportedAt: 42, itemCount: end.itemCount, attachmentCount: end.attachmentCount }, null, 2)));
  zip.addFile('original/future.dat', Buffer.from([0, 1, 2, 255]), '未知扩展');
  zip.addZipComment('保留注释');
  return zip.toBuffer();
}

test('Only the indexed active PDF changes. Opaque fields, ZIP members and untouched JSONL bytes survive', () => {
  const input = fixture(), copy = Buffer.from(input);
  const result = patch(input, { annotations: newMarks, currentPage: 3, totalPages: 10,
    zoomScale: 1.25, fitMode: 'custom', viewMode: 'spread', lastReadTime: 60,
    sidebarMode: 'local', theme: 'paper', aiHistory: ['never upload'] });
  assert.deepEqual(input, copy);
  const before = new AdmZip(input), after = new AdmZip(result);
  assert.equal(after.getZipComment(), before.getZipComment());
  assert.equal(after.getEntry('original/future.dat').comment, before.getEntry('original/future.dat').comment);
  for (const member of [manifest, 'original/future.dat']) assert.deepEqual(after.readFile(member), before.readFile(member));
  const a = lines(before), b = lines(after);
  assert.equal(a.length, b.length);
  assert.deepEqual(a.map((line, i) => line === b[i] ? null : i).filter(x => x !== null), [8]);
  assert.match(b[8], /"extraNumber" : 90071992547409931234/);
  assert.match(b[8], /^ \t.* \r$/);
  const original = decodeCatalog(input).items[1]._row;
  const updated = decodeCatalog(result).items[1]._row;
  const data = updated.item.pdfVersions[1];
  assert.deepEqual(JSON.parse(data.marks.annotationsJson), newMarks);
  assert.equal(data.marks.modifiedTime, future + 1);
  assert.equal(data.marks.extra, '保留');
  assert.deepEqual(data.reading, { ...original.item.pdfVersions[1].reading, currentPage: 3,
    zoomScale: 1.25, fitMode: 'custom', viewMode: 'spread', lastReadTime: 60 });
  original.item.pdfVersions[1] = data;
  assert.deepEqual(updated, original);
});

test('A clear is a timestamped edit. It cannot roll the page back, and a duplicate replay returns the original bytes', () => {
  const input = fixture();
  const cleared = patch(input, { annotations: [] });
  assert.deepEqual(active(cleared).reading, active(input).reading);
  assert.equal(active(cleared).marks.annotationsJson, '[]');
  assert.equal(active(cleared).marks.modifiedTime, future + 1);
  assert.deepEqual(patch(cleared, { annotations: [] }), cleared);
  assert.deepEqual(patch(input, { annotations: [{ text: '旧便笺', y: 0.5, x: 0.4, page: 1, type: 'note', id: 'n0' }] }), input);
  assert.deepEqual(patchReaders(input, new Map()), input);
});

test('Reading and annotation clocks advance independently, including ties and future timestamps', () => {
  const input = fixture(({ current }) => { current.reading.lastReadTime = future; });
  const moved = patch(input, { currentPage: 4, lastReadTime: future });
  assert.deepEqual(active(moved).marks, active(input).marks);
  assert.equal(active(moved).reading.currentPage, 4);
  assert.equal(active(moved).reading.lastReadTime, future + 1);
  assert.deepEqual(patch(moved, { currentPage: 4, lastReadTime: future }), moved);
  assert.deepEqual(patch(moved, { currentPage: 0, lastReadTime: future + 3 }), moved);
  assert.equal(active(patch(moved, { currentPage: 4, lastReadTime: future + 2 })).reading.lastReadTime, future + 2);
});

test('Viewer defaults do not rewrite missing display fields or refresh the page clock on an annotation-only edit', () => {
  const input = fixture(({ current }) => {
    current.reading = { lastReadTime: 24, currentPage: 1, totalPages: 10 };
  });
  const reader = decodeCatalog(input).items[1].reader;
  const output = patch(input, { ...reader, annotations: newMarks });
  assert.deepEqual(active(output).reading, active(input).reading);
  assert.deepEqual(JSON.parse(active(output).marks.annotationsJson), newMarks);
});

test('Multiple ordinal changes seed empty snapshots with the correct originating article ID', () => {
  const input = encodeCatalog({ items: [
    { id: 10, title: 'A', hash: earlier }, { id: 20, title: 'B', hash: primary }
  ] });
  const result = patchReaders(input, new Map([
    [1, { currentPage: 2, totalPages: 9, lastReadTime: 100 }],
    [0, { annotations: newMarks }]
  ]));
  const [a, b] = decodeCatalog(result).items;
  assert.deepEqual(a.reader.annotations, newMarks);
  assert.ok(a._row.item.pdfVersions[0].marks.modifiedTime > 0);
  assert.equal(a._row.item.pdfVersions[0].reading, null);
  assert.equal(b._row.item.pdfVersions[0].marks, null);
  assert.deepEqual(b._row.item.pdfVersions[0].reading, { id: 0, articleId: 20,
    currentPage: 2, totalPages: 9, zoomScale: 1, fitMode: 'width', viewMode: 'continuous', lastReadTime: 100 });
});

test('Backups, legacy ZIPs, split markers and ambiguous or missing version links are refused', () => {
  const old = new AdmZip();
  old.addFile('library.json', Buffer.from(JSON.stringify({ kind: 'citeora-library', schemaVersion: 1,
    items: [], collections: [] })));
  assert.throws(() => patch(old.toBuffer(), { annotations: [] }), /仅支持读取/);
  for (const change of [
    ({ header }) => { header.pdfVersionFormat = 1; },
    ({ end }) => { end.missingPdfCount = 0; },
    ({ header }) => { header.organizationVersion = 2; },
    ({ zip }) => zip.addFile('original/files/x/source.pdf', Buffer.from('backup')),
    ({ zip }) => zip.addFile('library.citeora.idx', Buffer.from('{}')),
    ({ target, end }) => { target.item.attachments = [{}]; end.attachmentCount = 1; },
    ({ target }) => { delete target.item.activeDigest; },
    ({ target }) => { target.item.activeDigest = '3'.repeat(64); },
    ({ target }) => { target.item.item.deletedAt = 100; },
    ({ target, current }) => target.item.pdfVersions.push(current),
    ({ current }) => { current.marks.modifiedTime = Number.MAX_SAFE_INTEGER; }
  ]) assert.throws(() => patch(fixture(change), { annotations: newMarks }));
  assert.throws(() => patchReaders(fixture(), new Map([[2, { annotations: [] }]])), /序号/);
  assert.throws(() => patchReaders(fixture(), new Map([[0, { annotations: [] }]])), /主 PDF/);
});

test('Malformed annotations and invalid page geometry fail before any replacement is returned', () => {
  const bytes = fixture();
  for (const annotations of [
    null, [null], [{ id: 2 }, { id: ' 2 ' }], [{ text: 'missing id' }],
    [{ ...oldNote, x: 1 }], [{ ...oldNote, page: 0 }],
    [{ id: 'a', type: 'textHighlight', positions: [] }],
    [{ id: 'a', type: 'textHighlight', position: { pageIndex: -1, rects: [[1, 2, 3, 4]] } }],
    [{ id: 'a', type: 'underline', position: { pageIndex: 1, rects: [[1, 2, 1, 5]] } }],
    [{ id: 'a', type: 'ink', page: 1, points: [{ x: 0, y: 1 }] }],
    [{ id: 'a', type: 'area', page: 1, x: -0.5, y: 0, w: 0.1, h: 0.1 }]
  ]) assert.throws(() => patch(bytes, { annotations }), /批注/);
  for (const reader of [
    { currentPage: 11 }, { currentPage: 2.2 }, { currentPage: -2 }, { currentPage: 2, totalPages: 1 },
    { currentPage: 2, lastReadTime: -1 }, { currentPage: 1, zoomScale: Infinity }
  ]) assert.throws(() => patch(bytes, reader), /阅读位置/);
  const badPrior = fixture(({ current }) => { current.marks.annotationsJson = '[{"id":"a","type":"note"}]'; });
  assert.throws(() => patch(badPrior, { annotations: [] }), /原版 PDF 的批注/);
});
