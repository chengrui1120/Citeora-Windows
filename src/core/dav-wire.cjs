'use strict';

// The cloud catalog is metadata only. Upload a separate attachment ZIP under
// the address derived from the *encoded* item, including its assigned origin.
const { isDeepStrictEqual: equal } = require('node:util');
const { encodeCatalog, decodeItem, metadata } = require('./compat-catalog.cjs');
const { readingPatch, validMarks, validProgress } = require('./compat-reader-wire.cjs');
const { itemKey } = require('./compat-pdf.cjs');
const { createHash } = require('node:crypto');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{64}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
function check(condition, message) {
  if (!condition) throw Error(message);
}

function advance(previous, requested, now) {
  const t = requested > previous ? requested : Math.max(previous + 1, now);
  check(positive(t), '同步时间无效，已停止写入');
  return t;
}

function updateReader(body, item, prior, now) {
  const digest = item.hash || '';
  const reader = item.reader ?? {};
  const previous = prior?.reader ?? {};
  if (prior && digest === prior.hash && equal(reader, previous)) return;
  check(!digest || HEX.test(digest), '主 PDF 标识无效');
  check(!prior?.hash || digest, '不支持通过清空文献标识删除云端 PDF');
  const switched = !!prior?.hash && prior.hash !== digest;
  const versions = body.pdfVersions ?? [];
  const seen = new Set();
  for (const version of versions) {
    check(HEX.test(version.digest) && !seen.has(version.digest) && typeof version.archive === 'boolean',
      'PDF 版本标识无效或重复');
    seen.add(version.digest);
  }
  check(!body.activeDigest || seen.has(body.activeDigest), '云端文库缺少主 PDF 阅读记录');
  const current = versions.find(v => v.digest === digest);
  const legacy = !body.activeDigest;
  let reading = current?.reading ?? (legacy ? body.readingState : null) ?? null;
  let marks = current?.marks ?? (legacy && (body.annotationsModifiedTime ||
    (body.annotationsJson && body.annotationsJson !== '[]')) ?
    { annotationsJson: body.annotationsJson || '[]', modifiedTime: body.annotationsModifiedTime || 0 } : null);
  check(!reading || validProgress(reading), '原 PDF 阅读位置无效');
  // If only the PDF digest was replaced, the view still contains the
  // previous document's annotations and page. Never rebind those by index.
  if (Object.hasOwn(reader, 'annotations') && !equal(reader.annotations, previous.annotations ?? [])) {
    check(validMarks(reader.annotations), 'PDF 批注格式无效，已停止写入');
    const annotationsJson = JSON.stringify(reader.annotations);
    check(validMarks(JSON.parse(annotationsJson)), 'PDF 批注无法保存');
    marks = { ...marks, annotationsJson, modifiedTime: advance(marks?.modifiedTime ?? 0, 0, now) };
  }
  const keys = ['currentPage', 'totalPages', 'zoomScale', 'viewMode', 'fitMode', 'lastReadTime'];
  const moved = keys.some(key => Object.hasOwn(reader, key) && reader[key] !== previous[key]);
  if (moved && (!switched || reader.lastReadTime !== previous.lastReadTime)) {
    const delta = readingPatch(reader, reading, body.sourceId, now);
    if (delta) {
      check(!reading || !reader.lastReadTime || reader.lastReadTime >= reading.lastReadTime,
        '云端已有更新的阅读位置，请先重新同步');
      reading = { ...reading, ...delta };
    }
  }
  if (digest) {
    if (digest !== body.activeDigest) {
      delete body.preservedPdfProof;
      if (body.supplementDigests) body.supplementDigests = body.supplementDigests.filter(d => d !== digest);
    }
    const version = { ...current, archive: false, digest, reading, marks };
    body.pdfVersions = current ? versions.map(v => v === current ? version : v) : [...versions, version];
    body.activeDigest = digest;
    body.readingState = null;
    body.annotationsJson = '[]';
    body.annotationsModifiedTime = 0;
  } else {
    body.readingState = reading;
    body.annotationsJson = marks?.annotationsJson ?? '[]';
    body.annotationsModifiedTime = marks?.modifiedTime ?? 0;
  }
}

// Sparse non-DOI papers can change their attachment address on a rename.
// HarmonyOS accepts at most two groups of 16 hashed addresses in these fields.
function rememberAddress(item, prior) {
  const row = prior._row;
  if (!prior.hash || prior.doi || item.doi || prior.author || prior.year) return row;
  const old = itemKey(prior);
  if (old === itemKey(item)) return row;
  const hash = createHash('sha256').update(old).digest('hex');
  const hashes = [...new Set([hash, ...(row.artifactHashes ?? []), ...(row.artifactExtraHashes ?? [])])];
  check(hashes.length <= 32, '原 PDF 的历史地址过多，请先使用鸿蒙版整理文库');
  const next = { ...row, artifactHashes: hashes.slice(0, 16) };
  if (hashes.length > 16) next.artifactExtraHashes = hashes.slice(16);
  return next;
}

function prepareItem(entry, now) {
  if (!entry._row) {
    if (entry._origin && !entry.doi) check(UUID.test(entry._origin), '文献来源标识无效');
    return entry;
  }
  const prior = decodeItem(entry._row);
  const item = { ...prior, ...entry };
  check(prior.id === entry.id, '文献编号与云端记录不匹配');
  const patch = {};
  for (const [key, value] of Object.entries(metadata(item))) {
    if (key !== 'dateModified' && key !== 'dateAdded' && value !== prior[key]) patch[key] = value;
  }
  if (Object.keys(patch).length || item.dateModified > prior.dateModified) {
    patch.dateModified = advance(prior.dateModified, item.dateModified, now);
  }
  const changed = Object.keys(patch).length > 0 || ['notes', 'tags', 'collectionIds', 'reader', 'hash']
    .some(key => !equal(item[key], prior[key]));
  if (!changed) return { ...entry, _changed: false };
  return { ...item, _row: rememberAddress(item, prior), _metaPatch: patch, _changed: true };
}

function encodeRemote(catalog, now = Date.now()) {
  check(positive(now), '同步时间无效');
  check(catalog?.raw?.end?.missingPdfCount === undefined && catalog?.raw?.header?.pdfVersionFormat === undefined,
    '这是完整备份，无法作为同步文库写入');
  const ids = new Set();
  const items = (catalog.items ?? []).map(item => {
    check(positive(item.id) && !ids.has(item.id), '文献编号无效或重复');
    ids.add(item.id);
    return prepareItem(item, now);
  });
  const collections = (catalog.collections ?? []).map(c => {
    const old = c._row?.collection;
    if (!old) return c;
    const changed = c.name !== old.name || c.parentId !== (old.parentId || 0) || c.sortOrder !== (old.sortOrder ?? 0);
    return { ...c, _changed: changed };
  });
  const parents = new Map(collections.map(c => [c.id, c.parentId || 0]));
  const done = new Set();
  for (const { id } of collections) {
    const path = new Set();
    for (let at = id; at && !done.has(at); at = parents.get(at)) {
      check(!path.has(at) && parents.has(at), '分类层级循环或缺少上级分类');
      path.add(at);
    }
    for (const at of path) done.add(at);
  }
  const feeds = (catalog.feeds ?? []).map(f => {
    const old = f._row?.feed;
    return { ...f, _changed: !old || f.url !== old.url || f.title !== (old.title || old.url) };
  });
  const websites = (catalog.websites ?? []).map(w => {
    const old = w._row?.website;
    return { ...w, _changed: !old || w.url !== old.url || w.name !== (old.name || old.url) ||
      w.sortOrder !== (old.sortOrder ?? 0) || !!w.isBuiltin !== !!old.isBuiltin };
  });
  return encodeCatalog({ ...catalog, items, collections, feeds, websites }, { now, remote: updateReader });
}

module.exports = { encodeRemote };
