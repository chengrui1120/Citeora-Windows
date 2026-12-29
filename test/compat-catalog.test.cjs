'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const AdmZip = require('adm-zip');
const { decodeCatalog, readCatalog, encodeCatalog } = require('../src/core/compat-catalog.cjs');

const primary = 'a'.repeat(64);
const older = 'b'.repeat(64);
const group = 'e79901c5-a3fd-4cd9-ac5d-6fd3bc63bc87';
const actor = '219e1122-5d17-4466-bcbd-d681aabd0f14';
const note = { id: 'n1', type: 'note', page: 1, x: 0.2, y: 0.1, text: '原批注' };
const revision = (key, value) => ({ key, value, clock: [actor + ':3'], time: 23 });

// Representative output from LibraryTransferService.exportLibrary(..., false, ..., true).
// The active PDF is deliberately not the first historical version.
function catalog(change = () => {}) {
  const rows = [
    { recordType: 'header', kind: 'citeora-library', schemaVersion: 2, exportedAt: 100,
      organizationVersion: 1, explicitRelayDisputes: true, feedRevisions: [], retainedFeature: { enabled: false } },
    { recordType: 'tombstone', tombstones: [{ key: 'doi:10.1000/gone', deletedAt: 50 }] },
    { recordType: 'collection', collection: { id: 8, name: '论文', parentId: 0, sortOrder: 0, dateAdded: 1 },
      placement: revision(group, JSON.stringify({ parent: '', name: '论文', order: 0 })) },
    { recordType: 'feed', feed: { id: 0, title: '新闻', url: 'https://example.invalid/rss', readRetentionDays: 5 } },
    { recordType: 'website', website: { id: 8, name: '网站', url: 'https://example.invalid/', iconUrl: 'retained' } },
    { recordType: 'item', artifactScoped: true, origin: '52176001-aae6-416c-84da-4d572c222215', item: {
      sourceId: 7, item: { id: 7, title: '研究论文', doi: '10.1234/sample', year: 2020, author: 'P', dateAdded: 1,
        dateModified: 4, hasPrimaryAttachment: false, filePath: '', custom: 'original' },
      activeDigest: primary, collectionIds: [8], attachments: [], annotationsJson: '[]',
      notes: [{ id: 1, content: '笔记一', dateModified: 20 }, { id: 2, content: '笔记二', dateModified: 21 }],
      noteRevisions: [], tags: [{ name: '重要', color: 4, id: 4 }],
      membershipHistory: [revision('c:' + group, '1'), revision('t:重要', '1')],
      tagHistory: [revision('g:21f0088c-3ae5-452e-a63e-e15d4bc0afc3', '1重要')],
      pdfVersions: [
        { archive: true, digest: older, marks: null, reading: { currentPage: 7, totalPages: 50, lastReadTime: 5 } },
        { archive: false, digest: primary, marks: { annotationsJson: JSON.stringify([note]), modifiedTime: 30 },
          reading: { currentPage: 1, totalPages: 50, lastReadTime: 20, zoomScale: 2 }, other: 'keep' }
      ]
    } },
    { recordType: 'readstate', feedUrl: 'https://example.invalid/rss', addedKeys: ['key1'], removedKeys: [] },
    { recordType: 'end', itemCount: 1, attachmentCount: 0 }
  ];
  const manifest = { kind: 'citeora-library', schemaVersion: 2, itemCount: 1, attachmentCount: 0, exportedAt: 100 };
  change(rows, manifest);
  const zip = new AdmZip();
  zip.addFile('Citeora_100/library.jsonl', Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n'));
  zip.addFile('Citeora_100/manifest.json', Buffer.from(JSON.stringify(manifest)));
  return zip.toBuffer();
}

test('Harmony catalog decodes the active PDF even if the item flag is false, including the source envelope', () => {
  const lib = readCatalog(catalog());
  assert.equal(lib.items.length, 1);
  const [item] = lib.items;
  assert.equal(item.hash, primary);
  assert.equal(item.hasPrimaryAttachment, true);
  assert.equal(item._row.item.item.hasPrimaryAttachment, false);
  assert.equal(item._row.artifactScoped, true);
  assert.equal(item._row.item.pdfVersions[0].digest, older);
  assert.deepEqual(item.reader.annotations, [note]);
  assert.equal(item.reader.currentPage, 1);
  assert.equal(item.notes, '笔记一\n\n笔记二');
  assert.deepEqual(item.tags, ['重要']);
  assert.deepEqual(item.collectionIds, [8]);
  assert.equal(lib.collections[0]._row.placement.key, group);
  assert.equal(lib.feeds[0].title, '新闻');
  assert.equal(lib.websites[0].name, '网站');
  assert.equal(lib.raw.tombstones[0].deletedAt, 50);
});

test('Opaque fields, current rows and auxiliary records survive a catalog round trip unchanged', () => {
  const source = decodeCatalog(catalog(rows => rows.splice(-1, 0, { recordType: 'future', feature: 'retain' })));
  const dest = decodeCatalog(encodeCatalog(source));
  for (const key of ['items', 'collections', 'feeds', 'websites']) assert.deepEqual(dest[key], source[key]);
  assert.deepEqual(dest.raw.extras, source.raw.extras);
  assert.deepEqual(dest.raw.header.retainedFeature, source.raw.header.retainedFeature);
  assert.equal(dest.raw.prefix, source.raw.prefix);
});

test('Changed rows retain PDF history, note retirement receipts and consistent organization clocks', () => {
  const lib = decodeCatalog(catalog());
  const original = structuredClone(lib.items[0]._row);
  const item = lib.items[0];
  Object.assign(item, { _changed: true, title: '新标题', notes: '当前笔记', tags: ['新标签'] });
  item.reader.currentPage = 2;
  item.reader.lastReadTime = 300;
  item.reader.annotations = [];
  Object.assign(lib.collections[0], { _changed: true, name: '改名' });
  const restored = decodeCatalog(encodeCatalog(lib));
  const row = restored.items[0]._row;
  assert.equal(row.origin, original.origin);
  assert.equal(row.item.item.custom, 'original');
  assert.equal(row.item.item.title, '新标题');
  assert.deepEqual(row.item.pdfVersions[0], original.item.pdfVersions[0]);
  const active = row.item.pdfVersions[1];
  assert.equal(active.other, 'keep');
  assert.equal(active.reading.currentPage, 2);
  assert.equal(active.marks.annotationsJson, '[]');
  assert.ok(active.marks.modifiedTime > 30);
  assert.equal(row.item.noteRevisions.length, 2);
  assert.equal(row.item.noteRevisions[0].digest, createHash('sha256').update('笔记一').digest('hex'));
  assert.deepEqual(row.item.membershipHistory.find(r => r.key === 'c:' + group), original.item.membershipHistory[0]);
  assert.equal(row.item.membershipHistory.find(r => r.key === 't:重要').value, '0');
  assert.equal(row.item.membershipHistory.find(r => r.key === 't:新标签').value, '1');
  assert.deepEqual(row.item.tagHistory.map(r => r.value), ['0重要', '1新标签']);
  const position = restored.collections[0]._row.placement;
  assert.equal(position.key, group);
  assert.equal(position.clock.length, 2);
  assert.equal(JSON.parse(position.value).name, '改名');
  assert.deepEqual(item._row, original);
});

test('New catalogs contain metadata and version references only, and trash is serialized separately', () => {
  const data = encodeCatalog({
    collections: [{ id: 1, name: '主类' }, { id: 2, name: '子类', parentId: 1 }],
    items: [
      { id: 2, title: '带附件', hash: primary, tags: ['重要'], collectionIds: [2],
        reader: { currentPage: 1, totalPages: 4, annotations: [note] } },
      { id: 3, title: '删除', doi: '10.1234/DELETED', deletedAt: 1000 }
    ],
    feeds: [{ title: 'RSS', url: 'https://example.invalid/feed' }],
    websites: [{ name: '站点', url: 'https://example.invalid/' }]
  });
  assert.deepEqual(new AdmZip(data).getEntries().map(e => e.entryName).sort(), ['library.jsonl', 'manifest.json']);
  const lib = decodeCatalog(data);
  assert.equal(lib.raw.header.organizationVersion, 1);
  assert.equal(lib.raw.tombstones[0].key, 'doi:10.1234/deleted');
  assert.equal(lib.items.length, 1);
  assert.equal(lib.items[0].hash, primary);
  assert.deepEqual(lib.items[0].reader.annotations, [note]);
  assert.deepEqual(lib.items[0]._row.item.attachments, []);
  assert.equal(lib.items[0]._row.item.membershipHistory.length, 2);
  assert.equal(JSON.parse(lib.collections[1]._row.placement.value).parent, lib.collections[0]._row.placement.key);
});

test('Broken catalogs fail before data can be applied to SQLite', () => {
  assert.throws(() => decodeCatalog(Buffer.from('unrecognized')), /压缩包/);
  assert.throws(() => decodeCatalog(catalog(rows => rows.pop())), /结束标记/);
  assert.throws(() => decodeCatalog(catalog((rows, m) => m.itemCount = 2)), /清单/);
  assert.throws(() => decodeCatalog(catalog(rows => rows[5].item.activeDigest = 'wrong')), /PDF/);
  assert.throws(() => decodeCatalog(catalog(rows => rows[0].kind = 'unrelated')), /头记录/);
});
