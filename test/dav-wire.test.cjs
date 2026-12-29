'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Zip = require('adm-zip');
const { fixture } = require('./fixtures/cloud-pdf.cjs');
const { encodeRemote } = require('../src/core/dav-wire.cjs');
const { decodeCatalog } = require('../src/core/compat-catalog.cjs');
const { encodePdf, itemKey } = require('../src/core/compat-pdf.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pdf = fixture('WebDAV round trip');
const digest = hash(pdf);
const origin = '1b7848ef-3a9e-4c83-92e5-76c323bef657';
const note = { type: 'note', id: 'abc', page: 1, x: 0.3, y: 0.3, text: '批注 A' };
const start = 1700000000000;
const fresh = (doi = '') => ({
  collections: [{ id: 11, name: '研究' }, { id: 12, name: '方向', parentId: 11 }],
  items: [{ id: 33, _origin: origin, title: '论文', author: '张三', year: 2021, doi,
    pdfName: '原始文件.pdf', hash: digest, pdfSize: pdf.length, collectionIds: [12],
    tags: ['待阅'], notes: '第一条笔记',
    reader: { currentPage: 1, totalPages: 2, lastReadTime: start, annotations: [note] } }]
});

function edit(catalog) {
  const [item] = catalog.items;
  item.title = '修订论文';
  item.isStarred = true;
  item.collectionIds = [11];
  item.notes = '改过的笔记';
  item.tags = ['已阅'];
  item.reader.currentPage = 2;
  item.reader.annotations[0].text = '批注 B';
  catalog.collections[0].name = '研究组';
}

test('WebDAV catalog detects edits without private flags, keeps portable IDs, revisions and metadata-only PDF history', () => {
  const data = decodeCatalog(encodeRemote(fresh(), start));
  const [record] = data.items;
  assert.equal(record._row.origin, origin);
  assert.deepEqual(record._row.item.attachments, []);
  assert.equal(data.raw.header.exportedAt, start);
  const prior = structuredClone(data);
  edit(data);
  const next = decodeCatalog(encodeRemote(data, start));
  assert.deepEqual(record._row, prior.items[0]._row);
  const [updated] = next.items;
  assert.equal(updated.title, '修订论文');
  assert.equal(updated.dateModified, start + 1);
  assert.equal(updated._row.origin, origin);
  assert.equal(updated.reader.lastReadTime, start + 1);
  const body = updated._row.item;
  assert.equal(body.pdfVersions[0].marks.modifiedTime, start + 1);
  assert.deepEqual(body.noteRevisions, [{ digest: hash(prior.items[0].notes), through: start }]);
  assert.deepEqual(body.tagHistory.map(t => t.value).sort(), ['0待阅', '1已阅']);
  const group = data.collections[0]._row.placement;
  assert.equal(next.collections[0]._row.placement.key, group.key);
  assert.ok(next.collections[0]._row.placement.clock.includes(group.clock[0]));
  assert.equal(body.membershipHistory.find(t => t.key === 'c:' + group.key).value, '1');
  assert.deepEqual(decodeCatalog(encodeRemote(next, start + 20)).items, next.items);
});

test('Reader-only and PDF replacement changes retain separate clocks and cannot move old marks to another hash', () => {
  const data = decodeCatalog(encodeRemote(fresh('10.111/work'), start));
  const [item] = data.items;
  assert.equal(itemKey(item), 'doi:10.111/work');
  item._row.restoredRevision = start;
  item.reader = { currentPage: 2 };
  const edited = decodeCatalog(encodeRemote(data, start + 10));
  assert.equal(edited.items[0]._row.restoredRevision, start);
  assert.deepEqual(edited.items[0].reader.annotations, [note]);
  assert.equal(edited.items[0].reader.currentPage, 2);
  edited.items[0].hash = hash('another PDF');
  const [updated] = decodeCatalog(encodeRemote(edited, start + 20)).items;
  assert.deepEqual(updated.reader, {});
  assert.equal(updated._row.item.pdfVersions.length, 2);
  assert.equal(updated._row.item.pdfVersions[0].reading.currentPage, 2);
  assert.equal(updated._row.item.pdfVersions[0].marks.modifiedTime, start);
});

test('Rejects cycles, stale pages and invalid marks before writing', () => {
  const data = decodeCatalog(encodeRemote(fresh(), start));
  data.collections[0].parentId = 12;
  assert.throws(() => encodeRemote(data), /分类/);
  data.collections[0].parentId = 0;
  data.items[0].reader = { currentPage: 2, lastReadTime: 12 };
  assert.throws(() => encodeRemote(data), /阅读位置/);
  data.items[0].reader = { annotations: [{ type: 'ink', id: 'x', points: [] }] };
  assert.throws(() => encodeRemote(data), /批注/);
});

test('Unfamiliar fields and exact 64-bit extension identifiers survive updates and cloning', () => {
  const zip = new Zip(encodeRemote(fresh(), start));
  const withExtension = zip.readAsText('library.jsonl').replace('"recordType":"item"',
    '"recordType":"item","nextExtension":{"serverId":9234567890123456789}');
  zip.updateFile('library.jsonl', Buffer.from(withExtension));
  const catalog = structuredClone(decodeCatalog(zip.toBuffer()));
  edit(catalog);
  const saved = new Zip(encodeRemote(catalog, start + 1));
  assert.match(saved.readAsText('library.jsonl'), /"serverId":9234567890123456789/);
});

test('Editing a recent note preserves older native notes and their IDs and retires only the changed revision', () => {
  const data = decodeCatalog(encodeRemote(fresh(), start));
  const old = { id: 2, articleId: 33, content: '旧笔记', dateModified: start - 1, extra: { label: '保留' } };
  data.items[0]._row.item.notes.push(old);
  data.items[0].notes = '新正文\n\n旧笔记';
  const [next] = decodeCatalog(encodeRemote(data, start + 10)).items;
  assert.deepEqual(next._row.item.notes[1], old);
  assert.deepEqual(next._row.item.noteRevisions, [{ digest: hash('第一条笔记'), through: start }]);
  assert.equal(next.notes, data.items[0].notes);
  next.notes = '第一条笔记\n\n旧笔记';
  const [restored] = decodeCatalog(encodeRemote({ ...data, items: [next] }, start)).items;
  assert.equal(restored._row.item.notes[0].dateModified, start + 1);
  assert.equal(restored._row.item.noteRevisions.length, 2);
});

// Optional interoperability check. Use a trusted, read-only checkout of the
// matching HarmonyOS source; no source, devices or accounts required in CI.
const home = process.env.CITEORA_HARMONY_ROOT;
if (home) {
  const root = join(home, 'tools/regression');
  const source = readFileSync(join(root, 'auto-cloud-archive.cjs'), 'utf8')
    .split("test('only unchanged pinned PDF")[0];
  const device = Function('require', '__dirname', source + '\nreturn device')(require, root);

  function peer(t) {
    const a = device(t);
    a.scope = 'webdav|fixture';
    a.state.now = start;
    a.storage.sha256File = file => hash(a.files.get(file));
    // The stock fixture stores notes in memory but does not implement
    // note_revisions. Feed the production note retirement SQL into SQLite.
    a.run('CREATE TABLE note_revisions(articleId INTEGER,digest TEXT,through INTEGER,PRIMARY KEY(articleId,digest))');
    const { executeSql, querySql } = a.db.store;
    const { archiveHint, legacyReceiptValues } = a.db;
    a.db.archiveHint = key => a.all('SELECT metadataValue FROM citeora_app_metadata WHERE metadataKey=?', key)[0]?.metadataValue ?? archiveHint(key);
    a.db.legacyReceiptValues = prefix => new Map([...legacyReceiptValues(prefix),
      ...a.all('SELECT * FROM citeora_app_metadata WHERE metadataKey GLOB ?', prefix + '*')
        .map(row => [row.metadataKey.slice(prefix.length), row.metadataValue])]);
    a.db.queryLiteratureItemsFromSql = (sql, args) => {
      assert.match(sql, /FROM local_articles WHERE .*lower\(trim\(doi/);
      return [...a.rows.values()].filter(row => row.doi === args[0]).map(row => row.clone());
    };
    a.db.queryNoteRevisions = id => a.all('SELECT digest,through FROM note_revisions WHERE articleId=?', id);
    a.db.store.executeSql = (sql, args) => {
      if (sql.includes('citeora_app_metadata')) return a.run(sql, ...args);
      if (sql.includes('INTO note_revisions')) return a.run(sql, ...args);
      if (sql.startsWith('DELETE FROM notes WHERE id=')) return a.notes.delete(args[0]);
      return executeSql(sql, args);
    };
    a.db.store.querySql = (sql, args) => {
      let rows;
      if (sql.startsWith('SELECT 1 FROM local_articles')) rows = a.rows.has(args[0]) ? [{ ok: 1 }] : [];
      else if (sql.startsWith('SELECT id,content,dateModified FROM notes')) rows = a.db.queryNotesByArticleId(args[0]);
      else return querySql(sql, args);
      let i = -1;
      return { goToNextRow: () => ++i < rows.length, close() {}, getColumnIndex: key => key,
        getLong: key => rows[i][key], getString: key => rows[i][key], isColumnNull: key => rows[i][key] == null };
    };
    a.env.zlib.decompressFile = (path, dir) => {
      for (const entry of new Zip(a.files.get(path)).getEntries()) a.files.set(dir + '/' + entry.entryName, entry.getData());
    };
    const st = a.transfer;
    st.findArchivePackageRoot = root => root;
    st.readMetadataText = name => a.files.get(name).toString();
    st.readJsonlRecords = async (path, visit) => {
      const lines = a.files.get(path).toString().trim().split('\n');
      for (const [index, line] of lines.entries()) await visit(line, index + 1);
    };
    a.importZip = async (bytes, key = '', row) => {
      a.files.set('source', bytes);
      const result = await st.importLibraryFile('source', { cacheDir: 'cache' }, !key, key, row,
        false, undefined, undefined, key ? undefined : []);
      assert.ok(result.success, result.message);
      assert.equal(result.organizationConflicts?.length || 0, 0);
      return result;
    };
    return a;
  }

  test('Native HarmonyOS catalog and PDF traverse loopback WebDAV, Windows updates and another HarmonyOS merge', async t => {
    const { mkdtempSync, rmSync } = require('node:fs');
    const { tmpdir } = require('node:os');
    const { Library } = require('../src/core/library.cjs');
    const { startCompatDav } = require('./fixtures/compat-dav.cjs');
    const { createCompatStorage } = require('../src/core/compat-storage.cjs');
    const { syncHarmony } = require('../src/core/dav-sync.cjs');
    const dav = await startCompatDav();
    const dir = mkdtempSync(join(tmpdir(), 'citeora-native-dav-'));
    const lib = new Library(dir);
    t.after(async () => {
      await dav.close();
      lib.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    const storage = () => createCompatStorage({ type: 'webdav', server: dav.server, user: dav.user,
      password: dav.password, remoteDir: 'Citeora' });
    await storage().init();
    const sync = () => syncHarmony(lib, storage(), 'dav:native-test');
    const peerA = peer(t);
    peerA.add({ title: '鸿蒙原始文献', doi: '10.123/replay', dateAdded: start, dateModified: start });
    const file = peerA.pdf(1, 'AAABBBCD');
    file.promotionDigest = digest;
    file.fileSize = pdf.length;
    peerA.files.set(file.path, pdf);
    peerA.db.insertCollection('研究');
    peerA.run('INSERT INTO collection_articles VALUES (1,1)');
    peerA.run("INSERT INTO tags(name) VALUES ('待阅')");
    peerA.run('INSERT INTO article_tags VALUES (1,1)');
    peerA.db.insertNote(1, '原始笔记', start, start, 'item');
    Object.assign(peerA.state, { annotations: JSON.stringify([note]), revision: start,
      reading: { articleId: 1, currentPage: 1, totalPages: 2, lastReadTime: start,
        zoomScale: 1, viewMode: 'continuous', fitMode: 'width' } });
    const index = '/dav/Citeora/.citeora-sync/library.citeora';
    const publish = async () => {
      const catalog = new Zip();
      catalog.addFile('library.jsonl', Buffer.from((await peerA.saveCatalog(null)).text));
      dav.files.set(index, catalog.toBuffer());
      const key = await peerA.transfer.artifactIdentity(peerA.rows.get(1));
      const manifest = await peerA.transfer.buildSingleItemArchiveJson(1, {});
      const member = JSON.parse(manifest.split('\n')[1]).item.attachments[0].relativePath;
      const pkg = new Zip();
      pkg.addFile('library.jsonl', Buffer.from(manifest));
      pkg.addFile(member, pdf);
      dav.files.set('/dav/Citeora/attachments/' + hash(key).slice(0, 16) + '.zip', pkg.toBuffer());
    };
    await publish();
    const first = await sync();
    assert.equal(first.pdfDown, 1);
    assert.equal(first.up, 0);
    assert.deepEqual(readFileSync(lib.pdfPath(lib.get(1))), pdf);
    assert.deepEqual(lib.get(1).tags, ['待阅']);
    assert.equal(lib.get(1).reader.annotations[0].text, '批注 A');
    assert.equal(lib.get(1).notes, '原始笔记');
    peerA.state.reading.currentPage = 2;
    peerA.state.reading.lastReadTime += 100;
    peerA.rows.get(1).title = '鸿蒙修改';
    peerA.rows.get(1).dateModified += 100;
    await publish();
    assert.equal((await sync()).down, 1);
    assert.equal(lib.get(1).reader.currentPage, 2);
    assert.equal(lib.get(1).title, '鸿蒙修改');
    assert.equal(lib.snapshot().items.length, 1);
    lib.save({ title: 'Windows 再修改', notes: 'Windows 笔记', tags: ['已读'],
      reader: { ...lib.get(1).reader, currentPage: 1, lastReadTime: start + 200,
        annotations: [note, { ...note, id: 'new', text: 'Windows 批注' }] } }, 1);
    assert.equal((await sync()).up, 1);
    await peerA.importZip(dav.files.get(index));
    assert.equal(peerA.rows.size, 1);
    assert.equal(peerA.rows.get(1).title, 'Windows 再修改');
    assert.equal(peerA.state.reading.currentPage, 1);
    assert.equal(JSON.parse(peerA.state.annotations)[1].text, 'Windows 批注');
    assert.deepEqual(peerA.db.queryNotesByArticleId(1).map(n => n.content), ['Windows 笔记']);
    assert.deepEqual(peerA.db.queryTagsByArticleId(1).map(t => t.name), ['已读']);
    await publish();
    const final = await sync();
    assert.equal(final.up, 0);
    assert.equal(final.conflicts, 0);
    assert.equal(lib.snapshot().items.length, 1);
  });

  for (const mode of ['citation', 'doi', 'title only']) test('HarmonyOS 2.5.1 imports and replays a Windows catalog + PDF, ' + mode, async t => {
    const a = peer(t);
    const library = fresh(mode === 'doi' ? '10.111/dav' : '');
    if (mode === 'title only') Object.assign(library.items[0], { author: '', year: 0 });
    const initial = encodeRemote(library, start);
    const catalog = decodeCatalog(initial);
    const [item] = catalog.items;
    assert.equal((await a.importZip(initial)).imported, 1);
    assert.equal(a.rows.get(1).title, item.title);
    assert.deepEqual(a.db.queryCollectionIdsByArticleId(1), [2]);
    assert.deepEqual(a.db.queryTagsByArticleId(1).map(t => t.name), ['待阅']);
    assert.deepEqual(a.db.queryNotesByArticleId(1).map(n => n.content), ['第一条笔记']);
    const zip = encodePdf({ ...item, pdfName: '原始文件.pdf' }, pdf);
    const expected = await a.transfer.artifactIdentity(a.rows.get(1));
    assert.equal(expected, itemKey(item));
    await a.importZip(zip, expected, a.rows.get(1));
    assert.equal(hash(a.files.get(a.attachments[0].path)), digest);
    assert.equal(a.state.reading.currentPage, 1);
    assert.equal(JSON.parse(a.state.annotations)[0].text, '批注 A');
    edit(catalog);
    const updated = encodeRemote(catalog, start + 100);
    await a.importZip(updated);
    await a.importZip(updated);
    assert.equal(a.rows.size, 1);
    assert.equal(a.rows.get(1).title, '修订论文');
    assert.equal(a.rows.get(1).isStarred, true);
    assert.equal(a.db.queryAllCollections()[0].name, '研究组');
    assert.deepEqual(a.db.queryCollectionIdsByArticleId(1), [1]);
    assert.deepEqual(a.db.queryTagsByArticleId(1).map(t => t.name), ['已阅']);
    assert.deepEqual(a.db.queryNotesByArticleId(1).map(n => n.content), ['改过的笔记']);
    assert.equal(a.state.reading.currentPage, 2);
    assert.equal(JSON.parse(a.state.annotations)[0].text, '批注 B');
    const reply = await a.saveCatalog(null);
    const returned = new Zip();
    returned.addFile('library.jsonl', Buffer.from(reply.text));
    const back = decodeCatalog(returned.toBuffer());
    assert.equal(back.items.length, 1);
    assert.equal(back.items[0].title, '修订论文');
    assert.equal(back.items[0].notes, '改过的笔记');
    assert.deepEqual(back.items[0].tags, ['已阅']);
    assert.equal(back.items[0].reader.currentPage, 2);
    assert.equal(back.items[0].reader.annotations[0].text, '批注 B');
    assert.equal(back.items[0].hash, digest);
    assert.equal(itemKey(back.items[0]), itemKey(decodeCatalog(updated).items[0]));
    assert.equal(back.items[0]._row.origin, item._row.origin);
    back.items[0].reader.annotations = [];
    back.items[0].notes = '';
    back.items[0].tags = [];
    back.items[0].collectionIds = [];
    await a.importZip(encodeRemote(back, start + 300));
    assert.equal(a.rows.size, 1);
    assert.deepEqual(a.db.queryTagsByArticleId(1), []);
    assert.deepEqual(a.db.queryCollectionIdsByArticleId(1), []);
    assert.deepEqual(a.db.queryNotesByArticleId(1), []);
    assert.deepEqual(JSON.parse(a.state.annotations), []);
    assert.equal(a.state.reading.currentPage, 2);
  });
}
