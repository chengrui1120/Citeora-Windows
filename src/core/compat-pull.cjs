'use strict';

// Read-only bridge from a HarmonyOS catalog or its external folder. There is no upload,
// delete, initialization, discovery or automatic credential use in this path.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { win32 } = require('node:path');
const { decodeCatalog } = require('./compat-catalog.cjs');
const { itemKey, zipPaths, decodePdf } = require('./compat-pdf.cjs');
const { readPdf, pdfHash } = require('./library.cjs');
const { preferences, savePrefs, validPreference } = require('./preferences.cjs');

const MiB = 1024 * 1024;
const running = new WeakSet();
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const sha = input => createHash('sha256').update(input).digest('hex');
const norm = text => String(text ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const sort = list => [...list].sort();
const signature = data => sha(JSON.stringify(data, (_, value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
}));

function fingerprint(item, fromFolder = false) {
  const { id, dateAdded, dateModified, aiHistory, pdfName, hasPrimaryAttachment, _row, ...content } = item;
  // The external folder does not carry reading data. Local highlights and
  // page changes must neither trigger a conflict nor be replaced on refresh.
  if (fromFolder) delete content.reader;
  content.collectionIds = sort(content.collectionIds || []);
  content.tags = sort(content.tags || []);
  return signature(content);
}

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch { return false; }
}

async function getBytes(storage, key, limit) {
  let response;
  try { response = await storage.get(key, limit); }
  catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
  if (response == null || response.status === 404) return null;
  if (response.status && (response.status < 200 || response.status >= 300)) {
    throw Error('读取原版云文库失败，请检查服务和授权');
  }
  const data = response.bytes ?? response;
  if (!(data instanceof Uint8Array) || !data.length || data.length > limit) {
    throw Error('原版云文库文件为空、格式无法识别或超过大小限制');
  }
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function folderOrder(collections) {
  const byId = new Map(collections.map(c => [c.id, c]));
  const ordered = [], done = new Set();
  function visit(c, depth) {
    if (!c || done.has(c.id)) return;
    if (depth > 256) throw Error('原版文库的分类层级过深或存在循环引用');
    visit(byId.get(c.parentId), depth + 1);
    ordered.push(c);
    done.add(c.id);
  }
  for (const c of collections) visit(c, 1);
  return ordered;
}

// Merge collection paths and URL-keyed subscriptions using the same additive
// policy as archive import. Never adopt remote IDs or replace local settings.
function mergeStructure(lib, catalog, totals) {
  const collections = folderOrder(catalog.collections);
  const feeds = catalog.feeds.filter(f => safeUrl(f.url));
  const before = { folders: lib.collections().length, feeds: lib.db.prepare('SELECT COUNT(*) AS n FROM feeds').get().n };
  const result = lib.mergeArchive({ items: [], collections, feeds });
  const local = lib.collections(), mapping = new Map([[0, 0]]);
  const index = new Map(local.map(c => [c.parentId + ':' + norm(c.name), c.id]));
  for (const c of collections) {
    const id = index.get((mapping.get(c.parentId) || 0) + ':' + norm(c.name));
    if (!id) throw Error('无法匹配导入分类');
    mapping.set(c.id, id);
  }
  totals.folders = local.length - before.folders;
  totals.feeds = lib.db.prepare('SELECT COUNT(*) AS n FROM feeds').get().n - before.feeds;
  totals.skipped += result.warnings.length + catalog.feeds.length - feeds.length;
  const sites = preferences(lib).websites || [];
  const known = new Set(sites.map(s => s.url));
  for (const { name, url } of catalog.websites) {
    if (known.has(url)) continue;
    if (sites.length >= 1000 || !validPreference('websites', [{ name, url }])) { totals.skipped++; continue; }
    known.add(url);
    sites.push({ name, url });
    totals.websites++;
  }
  if (totals.websites) savePrefs(lib, { websites: sites });
  return mapping;
}

function incomingRows(catalog) {
  const rows = [];
  const byKey = new Map();
  for (const remote of catalog.items) {
    if (remote.deletedAt || (!remote.title.trim() && !remote.doi.trim())) continue;
    const base = uuid.test(remote._row.origin) ? 'origin:' + remote._row.origin.toLowerCase() : itemKey(remote);
    const row = { remote, base, pdf: null };
    rows.push(row);
    byKey.set(base, (byKey.get(base) || 0) + 1);
  }
  const seen = new Set();
  for (const row of rows) {
    const { remote, base } = row;
    row.ambiguous = byKey.get(base) > 1;
    row.identity = sha(row.ambiguous ? JSON.stringify([base, remote.hash, remote.id]) : base);
    if (seen.has(row.identity)) throw Error('原版文库中存在不能区分的同名记录，已保留本机文库');
    seen.add(row.identity);
  }
  return rows;
}

// Readers, AI history, paths and file digests are never taken from external
// folder metadata. The scanner supplies a read-only, checked PDF callback.
const folderFields = ('itemType title author publication doi bibKey keywords summary volume issue pages ' +
  'publisher conference place edition accessDate link notes year readStatus isStarred bibKeyLocked dateAdded dateModified').split(' ');

function folderRows(catalog) {
  const rows = [], seen = new Set();
  for (const item of catalog.items) {
    if (!item || item.deletedAt || !Number.isSafeInteger(item.id) || item.id <= 0) continue;
    const remote = {};
    for (const key of folderFields) if (Object.hasOwn(item, key)) remote[key] = item[key];
    remote.title = String(item.title ?? '').trim();
    remote.doi = norm(item.doi).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, '');
    if (!remote.title && !remote.doi) continue;
    remote.collectionIds = Array.isArray(item.collectionIds) ? item.collectionIds : [];
    remote.tags = Array.isArray(item.tags) ? item.tags : [];
    remote.hasPrimaryAttachment = !!item.hasPrimaryAttachment || typeof item.getPdf === 'function';
    const name = win32.basename(String(item.pdfName ?? '')).trim();
    remote.pdfName = name.length <= 240 && /^[^\\/:*?"<>|\x00-\x1f]+\.pdf$/i.test(name) ? name : '原文.pdf';
    // A rebuilt library can reuse numeric IDs for completely different papers.
    // Keep each DOI's receipt so switching back to a previous export is safe.
    const identity = sha(JSON.stringify(['folder', item.id, remote.doi]));
    if (seen.has(identity)) continue;
    seen.add(identity);
    rows.push({ remote, identity, pdf: null, getPdf: typeof item.getPdf === 'function' ? () => item.getPdf() : null });
  }
  return rows;
}

// Never redownload bytes that a user has intentionally purged. Check again
// in the final transaction in case a record changed during the transfer.
function filterRemoved(lib, rows, source, totals) {
  if (!lib.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='compat_pulls'").get()) return rows;
  const lookup = lib.db.prepare('SELECT i.id, i.data FROM compat_pulls p LEFT JOIN items i ON p.itemId=i.id ' +
    'WHERE p.source=? AND p.identity=?');
  return rows.filter(row => {
    const local = lookup.get(source, row.identity);
    if (!local || (local.id && !JSON.parse(local.data).deletedAt)) return true;
    totals.protected++;
    return false;
  });
}

async function loadPdf(lib, storage, record, context) {
  const { remote, ambiguous } = record;
  if (ambiguous && !remote.hash) return null;
  if (remote.hash) {
    const location = lib.pdfPath(remote);
    if (fs.existsSync(location)) {
      const bytes = readPdf(location);
      if (pdfHash(bytes) !== remote.hash) throw Error('本机 PDF 内容与索引不符');
      return { hash: remote.hash, pdfName: remote.pdfName };
    }
  }
  // Old metadata-only catalogs had no activeDigest. Probe the public address
  // and a few historical aliases, without treating an absent file as an error.
  const candidates = zipPaths(remote);
  const paths = remote.hash || remote.hasPrimaryAttachment ? candidates : candidates.slice(0, 4);
  let bad = false;
  for (const key of paths) {
    if (context.absent.has(key)) continue;
    const response = await getBytes(storage, key, 512 * MiB);
    if (!response) { context.absent.add(key); continue; }
    let file;
    try { file = decodePdf(remote, response); }
    catch { bad = true; continue; }
    // Managed storage is content-addressed. Keep only the digest in memory
    // while reading the rest of a large library, never every PDF at once.
    const hash = lib.attach(file.bytes);
    context.totals.pdfs++;
    return { hash, pdfName: file.pdfName };
  }
  if (bad || remote.hasPrimaryAttachment || remote.hash) throw Error('原版 PDF 不可用或校验失败');
  return null;
}

async function readFolderPdf(lib, row, totals) {
  if (!row.getPdf) throw Error('外部目录中的 PDF 未同步到本机');
  const bytes = await row.getPdf();
  const hash = pdfHash(bytes);
  const localPath = lib.pdfPath({ hash });
  if (fs.existsSync(localPath)) {
    if (pdfHash(readPdf(localPath)) !== hash) throw Error('本机 PDF 内容与索引不符');
  } else {
    lib.attach(bytes);
    totals.pdfs++;
  }
  return { hash, pdfName: row.remote.pdfName };
}

function mergeRows(lib, catalog, rows, source, totals) {
  const mapping = mergeStructure(lib, catalog, totals);
  const digest = record => fingerprint(record, catalog.fromFolder);
  lib.db.exec('CREATE TABLE IF NOT EXISTS compat_pulls (' +
    'source TEXT NOT NULL, identity TEXT NOT NULL, itemId INTEGER NOT NULL, ' +
    'localDigest TEXT NOT NULL, remoteDigest TEXT NOT NULL, owned INTEGER NOT NULL, ' +
    'PRIMARY KEY(source,identity))');
  const receipt = lib.db.prepare('SELECT * FROM compat_pulls WHERE source=? AND identity=?');
  const put = lib.db.prepare('INSERT OR REPLACE INTO compat_pulls VALUES(?,?,?,?,?,?)');
  const exists = lib.db.prepare('SELECT 1 FROM items WHERE id=?');
  const bound = lib.db.prepare('SELECT 1 FROM compat_pulls WHERE source=? AND itemId=?');
  for (const { remote, identity, pdf, ambiguous } of rows) {
    const { id, _row, aiHistory, ...record } = remote;
    record.title = record.title.trim() || record.doi;
    record.collectionIds = record.collectionIds.map(key => mapping.get(key)).filter(Boolean);
    record.hash = pdf?.hash || '';
    record.pdfName = pdf?.pdfName || '';
    if (record.link && !safeUrl(record.link)) record.link = '';
    let current = digest(record);
    const prior = receipt.get(source, identity);
    let target, owned = true;
    if (prior) {
      // Do not resurrect records purged locally, or disturb the user's trash.
      if (!exists.get(prior.itemId)) { totals.protected++; continue; }
      const local = lib.get(prior.itemId);
      if (local.deletedAt) { totals.protected++; continue; }
      if (current === prior.remoteDigest) { totals.same++; continue; }
      if (catalog.fromFolder && local.hash && !record.hash) {
        // A partial mirror may omit the attachment reference itself. Missing
        // bytes never indicate a deletion; do not manufacture a new revision.
        record.hash = local.hash;
        record.pdfName = local.pdfName;
        current = digest(record);
        if (current === prior.remoteDigest) { totals.same++; continue; }
      }
      const unchanged = digest(local) === prior.localDigest;
      if ((remote.hash || (catalog.fromFolder && remote.hasPrimaryAttachment)) && !pdf && local.hash) {
        // A failed transfer must never detach a working PDF. Leave this
        // receipt untouched so a later pull retries the new version.
        totals.protected++;
        continue;
      }
      if (local.hash && !record.hash) {
        record.hash = local.hash;
        record.pdfName = local.pdfName;
        record.reader = local.reader;
      }
      if (prior.owned && unchanged && (!local.hash || local.hash === record.hash)) {
        if (record.hash && local.hash === record.hash) record.pdfName = local.pdfName;
        target = lib.save(record, local.id);
        totals.updated++;
      } else if (digest(local) === digest(record)) {
        target = local.id;
        owned = !!prior.owned;
        totals.same++;
      } else {
        // Future pulls track the separate remote copy, not the locally edited original.
        target = lib.save({ ...record, title: record.title + '（鸿蒙冲突副本）' });
        totals.conflicts++;
      }
    } else {
      const match = !ambiguous && lib.match(record, record.hash);
      if (match && !bound.get(source, match.id)) {
        if (match.deletedAt) { totals.protected++; continue; }
        const differentPdf = match.hash && record.hash && match.hash !== record.hash;
        const differentMarks = match.reader?.annotations?.length && record.reader?.annotations?.length &&
          signature(match.reader.annotations) !== signature(record.reader.annotations);
        if (differentPdf || differentMarks) {
          target = lib.save({ ...record, title: record.title + '（鸿蒙冲突副本）' });
          totals.conflicts++;
        } else {
          // Existing local entries only receive missing fields and additive relations.
          const imported = lib.importItems([{
            ...record, getPdf: record.hash ? () => readPdf(lib.pdfPath(record)) : undefined
          }]);
          if (imported.errors.length || imported.ids.length !== 1) throw Error('无法合并原版文献，已保留本机记录');
          target = imported.ids[0];
          totals.skipped += imported.warnings.length;
          totals.merged++;
          owned = false;
        }
      } else {
        target = lib.save(record);
        totals.added++;
      }
    }
    const saved = lib.get(target);
    put.run(source, identity, target, digest(saved), current, owned ? 1 : 0);
    if (catalog.captureReaderBase && owned && !ambiguous && saved.title === record.title) {
      require('./reader-base.cjs').fromPull(lib, source, saved, remote, identity, fingerprint);
    }
  }
}

async function runPull(lib, sourceKey, storage, folder) {
  const fromFolder = storage === null;
  const label = fromFolder ? '鸿蒙外部目录' : '原版云文库';
  if (running.has(lib)) throw Error('正在读取' + label + '，请稍候');
  if (typeof sourceKey !== 'string' || !sourceKey.trim()) throw Error('缺少' + label + '来源标识');
  running.add(lib);
  try {
    let catalog;
    if (fromFolder) {
      if (!Array.isArray(folder?.items) || !Array.isArray(folder.collections)) throw Error('外部目录扫描结果无效');
      catalog = { fromFolder, items: folder.items, collections: folder.collections, feeds: [], websites: [] };
    } else {
      const index = await getBytes(storage, '.citeora-sync/library.citeora', 256 * MiB);
      if (!index) throw Error('未找到原版云文库，请选择包含 .citeora-sync 的上级目录');
      catalog = decodeCatalog(index);
      catalog.captureReaderBase = sourceKey.startsWith('dav:');
    }
    const incoming = fromFolder ? folderRows(catalog) : incomingRows(catalog);
    const source = sha(fromFolder ? 'folder:' + sourceKey : sourceKey);
    const totals = {
      added: 0, merged: 0, updated: 0, conflicts: 0, protected: 0, same: 0,
      folders: 0, feeds: 0, websites: 0, pdfs: 0, missing: 0, skipped: catalog.items.length - incoming.length
    };
    const rows = filterRemoved(lib, incoming, source, totals);
    const context = { totals, absent: new Set() };
    const known = new Map();
    for (const row of rows) {
      const item = row.remote;
      if (fromFolder) {
        if (item.hasPrimaryAttachment) {
          try { row.pdf = await readFolderPdf(lib, row, totals); }
          catch { totals.missing++; }
        }
        continue;
      }
      if (!(item.hash || item.hasPrimaryAttachment || !catalog.raw.header.organizationVersion)) continue;
      if (known.has(item.hash)) { row.pdf = known.get(item.hash); continue; }
      try {
        row.pdf = await loadPdf(lib, storage, row, context);
        if (item.hash && row.pdf) known.set(item.hash, row.pdf);
      } catch {
        totals.missing++;
      }
    }
    // No await inside this transaction. Resolve local edits against the latest
    // committed state, even when a long-running network transfer preceded it.
    lib.transaction(() => mergeRows(lib, catalog, rows, source, totals));
    const report = [
      '已读取' + label + ' ' + catalog.items.length + ' 篇',
      '新增 ' + totals.added + ' 篇', '更新 ' + totals.updated + ' 篇', '合并 ' + totals.merged + ' 篇',
      (fromFolder ? '复制 ' : '下载 ') + totals.pdfs + ' 个 PDF'
    ];
    if (totals.folders) report.push('新增 ' + totals.folders + ' 个分类');
    if (totals.feeds) report.push('新增 ' + totals.feeds + ' 个订阅');
    if (totals.websites) report.push('新增 ' + totals.websites + ' 个网站');
    if (totals.conflicts) report.push('保留本机修改并另存 ' + totals.conflicts + ' 个冲突副本');
    if (totals.protected) report.push('保护 ' + totals.protected + ' 篇本机记录');
    if (totals.missing) report.push(totals.missing + ' 个 PDF 缺失、' +
      (fromFolder ? '读取' : '下载') + '失败或校验未通过，可稍后重试');
    if (totals.skipped) report.push('跳过 ' + totals.skipped + ' 项');
    if (fromFolder && folder.warnings?.length) report.push('扫描时有 ' + folder.warnings.length + ' 条提醒');
    if (catalog.raw?.tombstones.length) report.push('未应用原版回收站中的 ' + catalog.raw.tombstones.length + ' 条删除记录');
    return report.join('，');
  } finally { running.delete(lib); }
}

async function pullCatalog(lib, storage, sourceKey) {
  return runPull(lib, sourceKey, storage);
}

async function pullFolder(lib, catalog, sourceKey) {
  return runPull(lib, sourceKey, null, catalog);
}

module.exports = { pullCatalog, pullFolder, fingerprint };
