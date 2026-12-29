'use strict';

// The HarmonyOS cloud catalog is a ZIP containing a metadata-only schema-2
// JSONL stream. The document bytes are separate cloud objects. This module
// is pure with respect to storage: no disk access, account state or HTTP.
const AdmZip = require('adm-zip');
const { randomUUID, createHash } = require('node:crypto');

const KIND = 'citeora-library';
const MiB = 1024 * 1024;
const MAX_META = 256 * MiB;
const MAX_LINE = 16 * MiB;
const MAX_ITEMS = 200000;
const HEX = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const textFields = 'itemType title author publication doi bibKey keywords summary volume issue pages publisher conference place edition accessDate link'.split(' ');
const array = v => Array.isArray(v) ? v : [];
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
const number = v => Number.isSafeInteger(v) && v > 0 ? v : 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const unique = a => [...new Set(a)];
const normalized = text => str(text).trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase().normalize('NFC');
const sha = text => createHash('sha256').update(text).digest('hex');
const check = (ok, detail = '格式错误') => {
  if (!ok) throw Error('Citeora 云文库' + detail);
};

function parse(text, label, literals) {
  try {
    // Future fields may carry integer identifiers too large for Number.
    // Keep their wire values separately so the public model stays cloneable.
    if (literals && /\d{16}/.test(text)) return JSON.parse(text, (_key, value, context) => {
      if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        const k = String(value);
        const literal = context?.source;
        literals[k] = !literal || (Object.hasOwn(literals, k) && literals[k] !== literal) ? null : literal;
      }
      return value;
    });
    return JSON.parse(text);
  }
  catch { throw Error('Citeora 云文库无法解析' + label); }
}

function memberName(value) {
  const name = value.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
  check(name.length <= 1500 && !/[:\x00-\x1f]/.test(name) &&
    name.split('/').every(p => p && p !== '.' && p !== '..'), '包含无效路径');
  return name;
}

function unzip(bytes, literals) {
  check(Buffer.isBuffer(bytes) && bytes.length >= 22 && bytes.length <= MAX_META, '压缩包大小无效');
  let zip;
  try { zip = new AdmZip(bytes); }
  catch { throw Error('无法打开 Citeora 云文库压缩包'); }
  check(zip.getEntryCount() <= 30000, '成员数量超过上限');
  const files = new Map();
  const roots = new Set();
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = memberName(entry.entryName);
    check(!files.has(name), '存在重名文件');
    files.set(name, entry);
    if (/(^|\/)library\.jsonl?$/.test(name)) roots.add(name.slice(0, name.lastIndexOf('/') + 1));
  }
  check(roots.size === 1, '缺少唯一的 library.jsonl 或 library.json');
  const [prefix] = roots;
  function read(name, max) {
    const entry = files.get(prefix + name);
    const h = entry?.header;
    check(h && !h.encrypted && number(h.size) && h.size <= max &&
      (h.method === 8 || (h.method === 0 && h.compressedSize === h.size)), '数据文件大小或压缩格式无效');
    const data = entry.getData();
    check(data.length === h.size, '目录文件损坏');
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  }
  const legacy = !files.has(prefix + 'library.jsonl');
  const manifest = files.has(prefix + 'manifest.json') ? parse(read('manifest.json', MiB), '清单', literals) : null;
  const source = legacy ? read('library.json', 32 * MiB) : read('library.jsonl', MAX_META);
  // Never silently strip unknown resources or a manual backup's bundled PDFs.
  return { source, prefix, manifest, legacy, extraFiles: files.size > (manifest ? 2 : 1) };
}

function* lines(text, literals) {
  let begin = 0;
  let index = 0;
  while (begin < text.length) {
    const newline = text.indexOf('\n', begin);
    const line = text.slice(begin, newline < 0 ? text.length : newline).trim();
    begin = newline < 0 ? text.length : newline + 1;
    index++;
    if (!line) continue;
    check(line.length <= MAX_LINE, '记录过长');
    const row = parse(line, '第 ' + index + ' 行', literals);
    check(object(row) && typeof row.recordType === 'string', '记录缺少类型');
    yield row;
  }
}

function* legacyLines(text) {
  const library = parse(text, '旧版目录');
  check(library?.kind === KIND && library.schemaVersion === 1 && Array.isArray(library.items) &&
    Array.isArray(library.collections), '旧版格式无效');
  yield { kind: KIND, schemaVersion: 1, recordType: 'header', exportedAt: library.exportedAt };
  for (const collection of library.collections) yield { recordType: 'collection', collection };
  let count = 0;
  for (const item of library.items) {
    count += array(item.attachments).length;
    yield { recordType: 'item', item };
  }
  yield { recordType: 'end', itemCount: library.items.length, attachmentCount: count };
}

function metadata(source) {
  const result = {};
  for (const field of textFields) result[field] = str(source[field]);
  result.itemType ||= 'journalArticle';
  return {
    ...result, year: number(Number(source.year)), readStatus: [1, 2].includes(source.readStatus) ? source.readStatus : 0,
    isStarred: !!source.isStarred, bibKeyLocked: !!source.bibKeyLocked, dateAdded: number(source.dateAdded),
    dateModified: number(source.dateModified), deletedAt: number(source.deletedAt)
  };
}

function annotations(raw) {
  let data = raw || [];
  for (let i = 0; i < 2 && typeof data === 'string'; i++) data = parse(data, '批注');
  check(Array.isArray(data) && data.every(object), '批注格式无效');
  return data;
}

function decodeItem(row) {
  const body = row.item;
  check(object(body?.item), '文献记录不完整');
  const id = number(body.sourceId) || number(body.item.id);
  const files = array(body.attachments);
  const primary = files.find(f => f?.attachment?.isPrimary === true) ??
    files.find(f => f?.attachment && f.attachment.isPrimary === undefined);
  const hash = str(body.activeDigest || primary?.sha256).toLowerCase();
  check(!hash || HEX.test(hash), '主 PDF 标识无效');
  const versions = array(body.pdfVersions);
  const active = hash && versions.find(v => v?.digest === hash);
  // Same test as LibraryTransferService.cloudPdfReference. A relaying
  // device can publish a cloud-only reader without the local attachment flag.
  const linked = !!hash || !!body.preservedPdfProof || body.item.hasPrimaryAttachment === true ||
    !!str(body.item.filePath).trim() || files.length > 0 || versions.some(v => v?.cloud === true);
  const progress = active?.reading ?? body.readingState;
  const marks = annotations(active?.marks?.annotationsJson ?? body.annotationsJson);
  const reader = {};
  if (progress) {
    Object.assign(reader, {
      currentPage: number(progress.currentPage), totalPages: number(progress.totalPages),
      lastReadTime: number(progress.lastReadTime), zoomScale: Number(progress.zoomScale) || 1,
      fitMode: str(progress.fitMode) || 'width', viewMode: str(progress.viewMode) || 'continuous'
    });
  }
  if (marks.length || progress || active?.marks || body.annotationsModifiedTime) reader.annotations = marks;
  const name = str(primary?.attachment?.fileName).split(/[\\/]/).pop();
  return {
    id, ...metadata(body.item), hash, hasPrimaryAttachment: linked,
    pdfName: name || (hash ? 'original.pdf' : ''), reader,
    collectionIds: unique(array(body.collectionIds).filter(number)),
    tags: unique(array(body.tags).map(t => str(t?.name ?? t)).filter(s => s.trim())),
    notes: array(body.notes).map(n => str(n?.content ?? n)).filter(Boolean).join('\n\n'),
    aiHistory: [], _row: row
  };
}

function decodeCatalog(bytes) {
  const literals = {};
  const { source, prefix, manifest, legacy, extraFiles } = unzip(bytes, literals);
  const raw = { header: null, end: null, prefix, manifest, legacy, extraFiles, extras: [], tombstones: [] };
  const result = { items: [], collections: [], feeds: [], websites: [], raw };
  let attachments = 0;
  const collectionIds = new Set();
  for (const row of legacy ? legacyLines(source) : lines(source, literals)) {
    check(!raw.end, '结束标记之后包含多余数据');
    if (!raw.header) {
      check(row.recordType === 'header' && row.kind === KIND && row.schemaVersion === (legacy ? 1 : 2),
        '版本或头记录无效');
      raw.header = row;
      continue;
    }
    switch (row.recordType) {
      case 'header': throw Error('Citeora 云文库重复的头记录');
      case 'collection': {
        const c = row.collection;
        check(number(c?.id) && str(c.name).trim() && !collectionIds.has(c.id), '分类记录无效或重复');
        collectionIds.add(c.id);
        result.collections.push({ id: c.id, name: c.name, parentId: number(c.parentId),
          sortOrder: Number.isSafeInteger(c.sortOrder) ? c.sortOrder : 0, dateAdded: number(c.dateAdded), _row: row });
        break;
      }
      case 'item':
        check(result.items.length < MAX_ITEMS, '文献条目过多');
        result.items.push(decodeItem(row));
        attachments += array(row.item.attachments).length;
        break;
      case 'feed': {
        const f = row.feed;
        if (!object(f) || !/^https?:\/\//i.test(str(f.url))) { raw.extras.push(row); break; }
        result.feeds.push({ id: number(f.id), title: str(f.title) || f.url, url: f.url,
          updatedAt: number(f.lastSyncTime), articles: [], _row: row });
        break;
      }
      case 'website': {
        const site = row.website;
        if (!object(site) || !/^https?:\/\//i.test(str(site.url))) { raw.extras.push(row); break; }
        result.websites.push({ id: number(site.id), name: str(site.name) || site.url, url: site.url,
          sortOrder: site.sortOrder ?? 0, isBuiltin: !!site.isBuiltin, _row: row });
        break;
      }
      case 'end':
        check(row.itemCount === result.items.length && row.attachmentCount === attachments, '记录数与尾记录不匹配');
        raw.end = row;
        break;
      default:
        if (row.recordType === 'tombstone') {
          check(Array.isArray(row.tombstones), '回收站记录无效');
          for (const marker of row.tombstones) raw.tombstones.push(marker);
        }
        raw.extras.push(row);
    }
  }
  check(raw.header && raw.end, '不完整，缺少结束标记');
  if (manifest && !legacy) {
    check(manifest.kind === KIND && manifest.schemaVersion === 2 &&
      manifest.itemCount === result.items.length && manifest.attachmentCount === attachments &&
      manifest.exportedAt === raw.header.exportedAt, '清单与实际内容不一致');
  }
  if (Object.keys(literals).length) raw.literals = literals;
  return result;
}

function envelope(recordType, fields = {}) {
  return {
    recordType, kind: '', schemaVersion: 0, exportedAt: 0, itemCount: 0, attachmentCount: 0,
    collection: null, item: null, feed: null, website: null, feedUrl: '', addedKeys: [], removedKeys: [],
    tombstones: [], ...fields
  };
}

// Organization v1 peers validate the UUID-based placement, tag identities and
// membership revisions together. Never rewrite clocks for unchanged relations.
function revise(old, key, value, ctx) {
  if (old && old.key === key && old.value === value) return old;
  const vector = new Map();
  for (const pair of array(old?.clock)) {
    const actor = str(pair).slice(0, 36);
    const version = Number(str(pair).slice(37));
    check(UUID.test(actor) && pair[36] === ':' && number(version) && !vector.has(actor), '分类修订格式不正确');
    vector.set(actor, version);
  }
  const version = (vector.get(ctx.actor) || 0) + 1;
  check(number(version), '分类修订次数超过上限');
  vector.set(ctx.actor, version);
  const clock = [...vector.keys()].sort().map(k => k + ':' + vector.get(k));
  return { ...old, key, value, clock, time: ctx.now };
}

function makeCollections(collections, ctx) {
  for (const c of collections) {
    const key = c._row?.placement?.key || c._origin || randomUUID();
    check(number(c.id) && !ctx.keys.has(c.id) && (!ctx.org || UUID.test(key)), '分类编号重复或无效');
    ctx.keys.set(c.id, key);
  }
  return collections.map((c, index) => {
    if (c._row && !c._changed) return c._row;
    const old = c._row?.collection;
    const row = c._row ? { ...c._row } : envelope('collection');
    const name = str(c.name);
    const parentId = number(c.parentId);
    const parent = ctx.keys.get(parentId) || '';
    const sortOrder = Number.isSafeInteger(c.sortOrder) ? c.sortOrder : index;
    check(name.trim() && (!parentId || parent), '分类名称或父级无效');
    row.collection = { ...old, id: c.id, name, parentId, sortOrder, dateAdded: number(c.dateAdded) || ctx.now };
    if (ctx.org) {
      const value = JSON.stringify({ parent, name, order: sortOrder });
      row.placement = revise(row.placement, ctx.keys.get(c.id), value, ctx);
    }
    return row;
  });
}

function relations(body, ctx) {
  const active = new Set(body.tags.map(tag => 't:' + tag.name));
  for (const id of body.collectionIds) {
    const key = ctx.keys.get(id);
    check(key, '文献引用了不存在的分类');
    active.add('c:' + key);
  }
  const links = new Map(array(body.membershipHistory).map(r => [r.key, r]));
  for (const key of active) if (!links.has(key)) links.set(key, undefined);
  body.membershipHistory = [...links].map(([key, row]) => revise(row, key, active.has(key) ? '1' : '0', ctx));

  const pending = new Set(body.tags.map(tag => tag.name));
  const prior = array(body.tagHistory);
  const known = new Set(prior.filter(r => r.value[0] === '1').map(r => r.value.slice(1)));
  const history = prior.map(r => {
    const name = r.value.slice(1);
    const live = pending.has(name) && (r.value[0] === '1' || !known.has(name));
    if (live) pending.delete(name);
    return revise(r, r.key, (live ? '1' : '0') + name, ctx);
  });
  for (const name of pending) {
    // One tag may have been renamed on a sibling. Do not reuse a key
    // already taken by this article's historical tag with another name.
    if (!ctx.tagKeys.has(name) || history.some(r => r.key === ctx.tagKeys.get(name))) {
      ctx.tagKeys.set(name, 'g:' + randomUUID());
    }
    history.push(revise(null, ctx.tagKeys.get(name), '1' + name, ctx));
  }
  body.tagHistory = history;
}

function updateNotes(body, notes, now) {
  const prior = array(body.notes);
  // Windows shows one text field. HarmonyOS can have multiple complete
  // notes sorted newest first. Keep unchanged older notes intact when the
  // user edits the latest note or prepends another one.
  let end = prior.length;
  while (end > 0) {
    const previous = prior[end - 1]?.content;
    if (!previous || !previous.trim()) break;
    if (notes === previous) {
      notes = '';
      end--;
      break;
    }
    if (!notes.endsWith('\n\n' + previous)) break;
    notes = notes.slice(0, -previous.length - 2);
    end--;
  }
  const kept = prior.slice(end);
  const revisions = new Map(array(body.noteRevisions).map(r => [r.digest, r]));
  for (const note of prior.slice(0, end)) {
    if (!str(note?.content).trim()) continue;
    const digest = sha(note.content.trim().replace(/\r\n/g, '\n'));
    const through = number(note.dateModified);
    const old = revisions.get(digest);
    if (!old || through > old.through) revisions.set(digest, { ...old, digest, through });
  }
  body.noteRevisions = [...revisions.values()];
  const first = end ? prior[0] : undefined;
  const retired = revisions.get(sha(notes.trim().replace(/\r\n/g, '\n')));
  body.notes = kept;
  if (!notes.trim()) return;
  const stamp = Math.max(now, (retired?.through || 0) + 1, number(kept[0]?.dateModified) + 1);
  const id = number(first?.id) || kept.reduce((last, note) => Math.max(last, number(note.id)), 0) + 1;
  check(number(stamp) && number(id), '笔记版本超出范围');
  body.notes.unshift({ ...first, id, articleId: body.sourceId, type: 'item', content: notes,
    dateAdded: number(first?.dateAdded) || now, dateModified: stamp });
}

function updateReader(body, data, previous, ctx) {
  const digest = data.hash || body.activeDigest || '';
  check(!digest || HEX.test(digest), '主 PDF 标识无效');
  const reader = data.reader || {};
  const previousState = previous?.reader || {};
  const oldVersion = array(body.pdfVersions).find(row => row.digest === digest);
  const oldMarks = oldVersion?.marks || (body.annotationsModifiedTime || (body.annotationsJson && body.annotationsJson !== '[]') ?
    { annotationsJson: body.annotationsJson || '[]', modifiedTime: body.annotationsModifiedTime || 0 } : null);
  let marks = oldMarks;
  const changedMarks = !same(array(reader.annotations), array(previousState.annotations));
  if (changedMarks) {
    marks = { ...oldMarks, annotationsJson: JSON.stringify(array(reader.annotations)),
      modifiedTime: Math.max(ctx.now, (oldMarks?.modifiedTime || 0) + 1) };
  }
  let reading = oldVersion?.reading ?? body.readingState ?? null;
  const page = number(reader.currentPage);
  const total = number(reader.totalPages);
  const positionChanged = ['currentPage', 'totalPages', 'viewMode', 'fitMode', 'zoomScale', 'lastReadTime']
    .some(key => reader[key] !== previousState[key]);
  if (page && positionChanged) {
    reading = {
      ...reading, id: number(reading?.id), articleId: body.sourceId,
      currentPage: total ? Math.min(page, total) : page, totalPages: total,
      lastReadTime: number(reader.lastReadTime) || ctx.now, zoomScale: Number(reader.zoomScale) || 1,
      viewMode: str(reader.viewMode) || 'continuous', fitMode: str(reader.fitMode) || 'width'
    };
  }
  if (digest) {
    if (digest !== body.activeDigest) {
      delete body.preservedPdfProof;
      if (body.supplementDigests) body.supplementDigests = body.supplementDigests.filter(value => value !== digest);
    }
    const next = { archive: false, cloud: false, ...oldVersion, digest, marks, reading };
    body.pdfVersions = oldVersion ? body.pdfVersions.map(v => v.digest === digest ? next : v) :
      [...array(body.pdfVersions), next];
    body.activeDigest = digest;
    body.annotationsJson = '[]';
    body.annotationsModifiedTime = 0;
    body.readingState = null;
  } else {
    body.annotationsJson = marks?.annotationsJson ?? '[]';
    body.annotationsModifiedTime = marks?.modifiedTime ?? 0;
    body.readingState = reading;
  }
}

function makeItem(item, ctx, index) {
  if (item._row && !item._changed) return item._row;
  const prev = item._row ? decodeItem(item._row) : null;
  const data = { ...prev, ...item };
  const id = number(prev?.id) || number(data.id) || index + 1;
  const row = item._row ? { ...item._row } : envelope('item');
  const body = {
    sourceId: id, collectionIds: [], tags: [], notes: [], noteRevisions: [], attachments: [],
    annotationsJson: '[]', annotationsModifiedTime: 0, readingState: null, ...row.item
  };
  const meta = metadata(data);
  check(meta.title.trim() || meta.doi.trim(), '文献缺少标题和 DOI');
  if (!meta.dateAdded && !prev) meta.dateAdded = ctx.now;
  if (!meta.dateModified) meta.dateModified = ctx.now;
  if (!meta.doi && !row.origin && (!ctx.remote || !prev)) row.origin = item._origin || randomUUID();
  if (ctx.remote && prev) {
    // An annotation-only edit must not turn a restored article into an
    // authored bibliographic change, or fill absent fields with defaults.
    body.item = { ...row.item.item, ...item._metaPatch };
    if (item._metaPatch?.dateModified) row.restoredRevision = 0;
  } else {
    body.item = {
      ...body.item, ...meta, id: number(body.item?.id) || id, filePath: '', fileType: 'pdf', hasPrimaryAttachment: false
    };
    row.restoredRevision = 0;
  }
  if (!prev || !same(data.tags, prev.tags) || !same(data.collectionIds, prev.collectionIds)) {
    body.collectionIds = unique(array(data.collectionIds).filter(number));
    const priorTags = new Map(array(body.tags).map(t => [t.name, t]));
    body.tags = unique(array(data.tags).map(t => str(t).trim()).filter(Boolean)).map(name => {
      if (priorTags.has(name)) return priorTags.get(name);
      if (!ctx.tagIds.has(name)) ctx.tagIds.set(name, ++ctx.tagCount);
      return { id: ctx.tagIds.get(name), name, color: 0, count: 0 };
    });
    if (ctx.org) relations(body, ctx);
  }
  if (str(data.notes) !== (prev?.notes ?? '')) updateNotes(body, str(data.notes), ctx.now);
  if (ctx.remote) {
    ctx.remote(body, data, prev, ctx.now);
  } else if (!prev || (data.hash && data.hash !== prev.hash) || !same(data.reader, prev.reader)) {
    updateReader(body, data, prev, ctx);
  }
  row.item = body;
  return row;
}

function tombstone(data) {
  const m = metadata(data);
  const doi = normalized(m.doi).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, '');
  const key = doi ? 'doi:' + doi : 'meta:' + normalized(m.title) + '|' + m.year + '|' + normalized(m.author).split(',')[0];
  const value = { key, doi: m.doi, link: m.link, title: m.title, author: m.author, year: m.year, deletedAt: m.deletedAt };
  if (data._row?.origin) value.origin = data._row.origin;
  if (data._row?.aliases) value.aliases = data._row.aliases;
  if (!doi) {
    const parts = [m.publication, m.volume, m.issue, m.pages, m.publisher, m.conference].map(normalized);
    value.citation = parts.some(Boolean) ? JSON.stringify(parts) : '';
  }
  return value;
}

function encodeCatalog({ items = [], collections = [], feeds = [], websites = [], raw = {} } = {}, options = {}) {
  check(!raw.legacy && !raw.extraFiles && !raw.end?.attachmentCount && !raw.header?.pdfVersionFormat,
    '包含旧版或完整备份数据，仅支持读取');
  const ctx = {
    now: options.now ?? Date.now(), actor: options.actor ?? randomUUID(), remote: options.remote,
    keys: new Map(), tagIds: new Map(), tagKeys: new Map(), tagCount: 0,
    org: !raw.header || raw.header.organizationVersion === 1
  };
  check(!raw.header?.organizationVersion || ctx.org, '分类版本不支持写入');
  check(items.length <= MAX_ITEMS, '文献条目过多');
  const header = raw.header ? { ...raw.header, exportedAt: ctx.now } : envelope('header', {
    kind: KIND, schemaVersion: 2, organizationVersion: 1, explicitRelayDisputes: true, feedRevisions: [], exportedAt: ctx.now
  });
  const extras = array(raw.extras);
  const rows = [header, ...extras.filter(r => r.recordType === 'tombstone')];
  const removals = items.filter(i => i.deletedAt).map(tombstone);
  if (removals.length) rows.push(envelope('tombstone', { tombstones: removals }));
  for (const folder of makeCollections(collections, ctx)) rows.push(folder);
  for (const f of feeds) {
    if (f._row && !f._changed) { rows.push(f._row); continue; }
    const old = f._row?.feed;
    const data = {
      description: '', link: '', autoRefreshInterval: 30, unreadRetentionDays: 30, readRetentionDays: 3,
      refreshIntervalMinutes: 60, ...old, id: 0, title: str(f.title), url: str(f.url),
      settingsAt: ctx.now, lastSyncTime: 0, etag: '', lastModified: ''
    };
    rows.push({ ...(f._row || envelope('feed')), feed: data });
  }
  for (const [i, site] of websites.entries()) {
    if (site._row && !site._changed) { rows.push(site._row); continue; }
    const old = site._row?.website;
    const website = { iconUrl: '', dateAdded: ctx.now, ...old, id: number(site.id) || i + 1,
      url: str(site.url), name: str(site.name), sortOrder: site.sortOrder ?? i, isBuiltin: !!site.isBuiltin };
    rows.push({ ...(site._row || envelope('website')), website });
  }
  for (const item of items) {
    for (const t of array(item._row?.item?.tags)) {
      if (number(t.id)) {
        ctx.tagIds.set(t.name, t.id);
        ctx.tagCount = Math.max(ctx.tagCount, t.id);
      }
    }
    for (const revision of array(item._row?.item?.tagHistory)) {
      if (revision.value[0] === '1') ctx.tagKeys.set(revision.value.slice(1), revision.key);
    }
  }
  let itemCount = 0;
  for (const item of items) if (!item.deletedAt) rows.push(makeItem(item, ctx, itemCount++));
  for (const row of extras) if (row.recordType !== 'tombstone') rows.push(row);
  rows.push({ ...(raw.end || envelope('end')), itemCount, attachmentCount: 0 });
  const manifest = { ...raw.manifest, kind: KIND, schemaVersion: 2, exportedAt: ctx.now, itemCount, attachmentCount: 0 };
  const prefix = raw.prefix ? memberName(raw.prefix + 'library.jsonl').slice(0, -'library.jsonl'.length) : '';
  const restore = raw.literals && ((_key, value) => {
    if (typeof value !== 'number' || Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value;
    const literal = raw.literals[String(value)];
    check(literal && typeof JSON.rawJSON === 'function' && Number(literal) === value, '无法无损保留超长数值标识，已停止写入');
    return JSON.rawJSON(literal);
  });
  let size = 0;
  const lines = rows.map(row => {
    const line = JSON.stringify(row, restore);
    size += Buffer.byteLength(line) + 1;
    check(line.length <= MAX_LINE && size <= MAX_META, '元数据过大');
    return line + '\n';
  });
  const zip = new AdmZip();
  zip.addFile(prefix + 'library.jsonl', Buffer.from(lines.join('')));
  zip.addFile(prefix + 'manifest.json', Buffer.from(JSON.stringify(manifest, restore, 2)));
  const bytes = zip.toBuffer();
  check(bytes.length <= MAX_META, '备份包过大');
  return bytes;
}

module.exports = { decodeCatalog, readCatalog: decodeCatalog, encodeCatalog, decodeItem, metadata };
