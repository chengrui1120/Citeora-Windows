'use strict';

// Portable .citeora ZIP layout follows LibraryTransferService's schema 2.
// Read named members only. Never extract an archive into the filesystem.
const path = require('node:path');
const { createHash } = require('node:crypto');
const AdmZip = require('adm-zip');
const { readRdf } = require('./zotero.cjs');

const MiB = 1024 * 1024;
const { openArchiveFile } = require('./archive-file.cjs');
const { writeArchiveFile } = require('./archive-writer.cjs');
const MAX_BUFFER = 512 * MiB;
const MAX_PDF = 256 * MiB;
const MAX_METADATA = 64 * MiB;
const MAX_LINE = 16 * MiB;
const MAX_ITEMS = 200000;
const MAX_ENTRIES = 30000;
const KIND = 'citeora-library';
const TEXT_FIELDS = [
  'itemType', 'title', 'author', 'publication', 'doi', 'bibKey', 'keywords', 'summary',
  'volume', 'issue', 'pages', 'publisher', 'conference', 'place', 'edition', 'accessDate', 'link'
];
const digest = data => createHash('sha256').update(data).digest('hex');
const list = data => Array.isArray(data) ? data : [];
const object = data => data && typeof data === 'object' && !Array.isArray(data);
const str = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const uint = n => Number.isSafeInteger(n) && n > 0 ? n : 0;

function metadata(source, id) {
  const out = { id };
  for (const field of TEXT_FIELDS) out[field] = str(source[field]);
  out.itemType ||= 'journalArticle';
  if (!out.title.trim()) out.title = out.doi.trim() || out.link.trim() || '未命名文献';
  return {
    ...out, year: uint(Number(source.year)), readStatus: [1, 2].includes(source.readStatus) ? source.readStatus : 0,
    isStarred: !!source.isStarred, bibKeyLocked: !!source.bibKeyLocked,
    dateAdded: uint(source.dateAdded), dateModified: uint(source.dateModified), deletedAt: uint(source.deletedAt)
  };
}

function collection(data, index) {
  if (!uint(data?.id) || !str(data.name).trim()) throw new Error('收藏夹数据不完整');
  return {
    id: data.id, name: str(data.name), parentId: uint(data.parentId),
    sortOrder: Number.isSafeInteger(data.sortOrder) ? data.sortOrder : index,
    dateAdded: uint(data.dateAdded)
  };
}

function checkTree(collections) {
  const byId = new Map(collections.map(c => [c.id, c]));
  if (byId.size !== collections.length) throw new Error('收藏夹编号重复');
  const done = new Set();
  for (let item of collections) {
    const branch = new Set();
    while (item && !done.has(item.id)) {
      if (branch.has(item.id)) throw new Error('收藏夹存在循环引用');
      branch.add(item.id);
      item = byId.get(item.parentId);
    }
    for (const id of branch) done.add(id);
  }
}

// Backups need not expose local paths, HTTP cache validators, or SQLite identifiers for PDFs.
function feed(data) {
  if (!/^https?:\/\//i.test(str(data?.url))) throw new Error('订阅地址无效');
  const out = {
    id: uint(data.id), title: str(data.title) || data.url, url: data.url, description: str(data.description),
    link: str(data.link), lastSyncTime: uint(data.updatedAt) || uint(data.lastSyncTime), autoRefreshInterval: data.autoRefreshInterval ?? 30,
    refreshIntervalMinutes: data.refreshIntervalMinutes ?? 60, unreadRetentionDays: data.unreadRetentionDays ?? 30,
    readRetentionDays: data.readRetentionDays ?? 3, settingsAt: uint(data.settingsAt), etag: '', lastModified: ''
  };
  return out;
}

function parseJson(text, name) {
  try {
    return JSON.parse(text, (key, value) =>
      ['__proto__', 'constructor', 'prototype'].includes(key) ? undefined : value);
  } catch {
    throw new Error('无法解析备份内容 · ' + name);
  }
}

function memberName(value) {
  const name = str(value).replaceAll('\\', '/').replace(/^(\.\/)+/, '');
  if (name.length > 1500 || /[:\x00-\x1f]/.test(name) ||
      name.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('归档路径无效');
  return name;
}

function openPackage(filePath) {
  const inMemory = Buffer.isBuffer(filePath);
  if (inMemory && filePath.length > MAX_BUFFER) throw new Error('在线备份超过 512 MiB，请先下载到本机再导入');
  const zip = inMemory ? new AdmZip(filePath) : openArchiveFile(filePath);
  if (zip.getEntryCount() > MAX_ENTRIES) throw new Error('备份包文件过多');
  const index = new Map();
  const roots = new Set();
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = memberName(entry.entryName);
    if (index.has(name)) throw new Error('备份包包含重名文件');
    index.set(name, entry);
    if (/(^|\/)library\.jsonl?$/.test(name)) roots.add(name.slice(0, name.lastIndexOf('/') + 1));
  }
  if (roots.size !== 1) throw new Error('请选择包含唯一 Citeora 文献库的 .citeora 或 ZIP 文件');
  const root = [...roots][0];
  function get(name, max) {
    const entry = index.get(root + memberName(name));
    if (!entry) throw new Error('备份包缺少文件 · ' + name);
    const { size, method, compressedSize, encrypted } = entry.header;
    if (encrypted || ![0, 8].includes(method)) throw new Error('不支持加密或特殊压缩方式的备份');
    if (!uint(size) || size > max || (method === 0 && size !== compressedSize)) {
      throw new Error('归档文件大小无效或超过 ' + max / MiB + ' MiB · ' + name);
    }
    return entry;
  }
  function text(name, max) {
    const entry = get(name, max);
    const data = entry.getData();
    if (data.length !== entry.header.size) throw new Error('备份数据损坏 · ' + name);
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  }
  return { has: name => index.has(root + name), get, text };
}

function readerData(record, sha) {
  if (object(record.windowsReader)) {
    const state = record.windowsReader;
    if (state.annotations !== undefined && (!Array.isArray(state.annotations) || !state.annotations.every(object))) {
      throw new Error('PDF 批注格式不正确');
    }
    return state;
  }
  const active = list(record.pdfVersions).find(v => v?.digest === (record.activeDigest || sha));
  const reading = active?.reading ?? record.readingState;
  let notes = active?.marks?.annotationsJson || record.annotationsJson || '[]';
  if (typeof notes === 'string') notes = parseJson(notes, 'PDF 批注');
  // Older ArkWeb releases sometimes serialized this array twice.
  if (typeof notes === 'string') notes = parseJson(notes, '旧版 PDF 批注');
  if (!Array.isArray(notes) || !notes.every(object)) throw new Error('PDF 批注格式不正确');
  return {
    currentPage: uint(reading?.currentPage) || 1, totalPages: uint(reading?.totalPages),
    lastReadTime: uint(reading?.lastReadTime),
    zoomScale: Number(reading?.zoomScale) || 1, fitMode: str(reading?.fitMode) || 'width',
    viewMode: str(reading?.viewMode) || 'continuous', annotations: notes
  };
}

function validPdf(data) {
  return data.length > 100 && data.subarray(0, 1024).includes('%PDF-');
}

function readArchive(filePath) {
  if (!Buffer.isBuffer(filePath) && path.extname(filePath).toLowerCase() === '.rdf') {
    const rdf = readRdf(filePath, MAX_PDF, validPdf);
    checkTree(rdf.collections);
    return rdf;
  }
  const pkg = openPackage(filePath);
  const result = { items: [], collections: [], feeds: [], warnings: [], isBackup: true };
  let attachments = 0, skipped = 0, totalBytes = 0, histories = 0;
  let header, end;

  function addItem(row) {
    if (!object(row?.item) || result.items.length >= MAX_ITEMS) throw new Error('文献记录无效或过多');
    const files = list(row.attachments);
    attachments += files.length;
    const primary = files.filter(f => f?.attachment?.isPrimary === true);
    if (primary.length > 1) throw new Error('主 PDF 附件重复');
    const main = primary[0] ?? files.find(f => f?.attachment && f.attachment.isPrimary === undefined);
    const linked = new Set();
    const item = {
      ...metadata(row.item, uint(row.sourceId) || uint(row.item.id)),
      tags: [...new Set(list(row.tags).map(t => str(t?.name ?? t)).filter(Boolean))],
      collectionIds: [...new Set(list(row.collectionIds).filter(uint))],
      notes: list(row.notes).map(n => str(n?.content ?? n)).filter(Boolean).join('\n\n'),
      reader: readerData(row, main?.sha256), aiHistory: list(row.windowsAiHistory), pdfName: ''
    };
    function pdfAttachment(file, primary) {
      const entry = pkg.get(file.relativePath, MAX_PDF);
      const size = entry.header.size;
      totalBytes += size;
      if (totalBytes > 4 * 1024 * MiB) throw new Error('解压后 PDF 总大小超过 4 GiB');
      const statedSize = uint(file.attachment.fileSize);
      const sha = str(file.sha256).toLowerCase();
      if ((statedSize && statedSize !== size) || (primary && row.activeDigest && row.activeDigest !== sha) ||
          ((sha || header?.pdfVersionFormat === 1) && !/^[a-f0-9]{64}$/.test(sha))) {
        throw new Error('PDF 与备份清单不符 · ' + item.title);
      }
      const pdfName = path.win32.basename(str(file.attachment.fileName) || file.relativePath);
      const getPdf = () => {
        const data = entry.getData();
        if (data.length !== size || (sha && digest(data) !== sha) || !validPdf(data)) {
          throw new Error('PDF 附件校验失败 · ' + item.title);
        }
        return data;
      };
      linked.add(sha);
      if (entry.stream && size >= 2 * MiB) {
        return { pdfName, getPdf, largePdf: { size, sha, stream: entry.stream } };
      }
      return { pdfName, getPdf };
    }
    if (main) Object.assign(item, pdfAttachment(main, true));
    for (const file of files) {
      if (file === main) continue;
      const a = file?.attachment;
      const sha = str(file?.sha256).toLowerCase();
      if (!a || !/^[a-f0-9]{64}$/.test(sha) ||
          !(a.mimeType === 'application/pdf' || /\.pdf$/i.test(str(a.fileName) || str(file.relativePath)))) {
        skipped++;
        continue;
      }
      // An older PDF may have its own annotations. Never inherit the active version's state.
      const version = list(row.pdfVersions).find(v => v?.digest === sha);
      const reader = readerData({ windowsReader: file.windowsReader, pdfVersions: version ? [version] : [] }, sha);
      (item.extraPdfs ||= []).push({ ...pdfAttachment(file, false), reader });
    }
    if (list(row.pdfVersions).some(v => !linked.has(v?.digest)) || list(row.unlinkedReaders).length) histories++;
    result.items.push(item);
  }

  if (pkg.has('library.jsonl')) {
    const source = pkg.text('library.jsonl', MAX_METADATA);
    let cursor = 0, number = 0;
    while (cursor < source.length) {
      const newline = source.indexOf('\n', cursor);
      const line = source.slice(cursor, newline < 0 ? source.length : newline).trim();
      cursor = newline < 0 ? source.length : newline + 1;
      number++;
      if (!line) continue;
      if (line.length > MAX_LINE || end) throw new Error('备份内容异常 · 第 ' + number + ' 行');
      const part = parseJson(line, '第 ' + number + ' 行');
      if (!header) {
        if (part?.recordType !== 'header' || part.kind !== KIND || part.schemaVersion !== 2 ||
            (part.pdfVersionFormat !== undefined && part.pdfVersionFormat !== 1)) {
          throw new Error('不支持的 Citeora 备份格式');
        }
        header = part;
        continue;
      }
      switch (part?.recordType) {
        case 'collection': result.collections.push(collection(part.collection, result.collections.length)); break;
        case 'feed': {
          if (!/^https?:\/\//i.test(str(part.feed?.url))) {
            result.warnings.push('跳过一个不支持的订阅地址');
            break;
          }
          const info = feed(part.feed);
          result.feeds.push({ ...info, updatedAt: info.lastSyncTime, articles: list(part.windowsArticles).filter(object) });
          break;
        }
        case 'item': addItem(part.item); break;
        // A library import is additive. Never apply remote deletes to local records.
        case 'readstate': case 'tombstone': case 'website': break;
        case 'end': end = part; break;
        default: throw new Error('未知的备份记录 · 第 ' + number + ' 行');
      }
    }
    if (!end || end.itemCount !== result.items.length || end.attachmentCount !== attachments) {
      throw new Error('备份不完整或条目数与清单不符');
    }
    if (pkg.has('manifest.json')) {
      const m = parseJson(pkg.text('manifest.json', MiB), 'manifest.json');
      if (m?.kind !== KIND || m.schemaVersion !== 2 || m.exportedAt !== header.exportedAt ||
          m.itemCount !== end.itemCount || m.attachmentCount !== attachments) throw new Error('备份清单与内容不一致');
    } else if (header.pdfVersionFormat === 1) throw new Error('缺少备份清单');
    if (uint(end.missingPdfCount)) result.warnings.push('原备份有 ' + end.missingPdfCount + ' 个缺失附件');
  } else {
    const legacy = parseJson(pkg.text('library.json', 32 * MiB), 'library.json');
    if (legacy?.kind !== KIND || legacy.schemaVersion !== 1 || !Array.isArray(legacy.items) ||
        !Array.isArray(legacy.collections)) throw new Error('旧版文献库格式无效');
    result.collections = legacy.collections.map(collection);
    legacy.items.forEach(addItem);
  }
  checkTree(result.collections);
  if (skipped) result.warnings.push('跳过 ' + skipped + ' 个格式不支持或没有校验信息的附件');
  if (histories) result.warnings.push(histories + ' 篇文献含有未关联到 PDF 的历史阅读记录');
  return result;
}

function pdfVersion(row, source, exportedAt) {
  const state = source.reader || {};
  const currentPage = uint(state.currentPage) || 1;
  const totalPages = uint(state.totalPages);
  const reading = state.currentPage ? {
    id: 0, articleId: row.sourceId, currentPage: totalPages ? Math.min(currentPage, totalPages) : currentPage,
    totalPages, lastReadTime: uint(state.lastReadTime) || exportedAt,
    zoomScale: Number(state.zoomScale) || 1, viewMode: str(state.viewMode) || 'continuous',
    fitMode: str(state.fitMode) || 'width'
  } : null;
  const annotations = list(state.annotations);
  const marks = annotations.length ? {
    annotationsJson: JSON.stringify(annotations), modifiedTime: uint(source.dateModified) || exportedAt
  } : null;
  return { archive: false, digest: row.activeDigest, reading, marks };
}

function writeArchive(filePath, { items, collections = [], feeds = [] }, getPdfPath, onProgress) {
  if (!Array.isArray(items) || items.length > MAX_ITEMS) throw new Error('文献数量无效');
  return writeArchiveFile(filePath, zip => writeContents(zip, items, collections, feeds, getPdfPath, onProgress));
}

function writeContents(zip, items, collections, feeds, getPdfPath, onProgress) {
  const exportedAt = Date.now();
  const manifest = { kind: KIND, schemaVersion: 2, exportedAt, itemCount: items.length, attachmentCount: 0 };
  const lines = [];
  let metadataBytes = 0;
  function put(data) {
    const line = JSON.stringify(data) + '\n';
    metadataBytes += Buffer.byteLength(line);
    if (line.length > MAX_LINE || metadataBytes > MAX_METADATA) throw new Error('备份元数据过大');
    lines.push(Buffer.from(line));
  }
  put({ recordType: 'header', kind: KIND, schemaVersion: 2, exportedAt, pdfVersionFormat: 1 });
  const folders = collections.map(collection);
  checkTree(folders);
  for (const folder of folders) put({ recordType: 'collection', collection: folder });
  for (const f of feeds) put({ recordType: 'feed', feed: feed(f), windowsArticles: list(f.articles) });

  const tags = new Map();
  for (const [index, source] of items.entries()) {
    const id = uint(source.id) || index + 1;
    const item = metadata(source, id);
    item.filePath = '';
    item.fileType = 'pdf';
    item.hasPrimaryAttachment = false;
    const row = {
      sourceId: id, item, collectionIds: list(source.collectionIds).filter(uint),
      tags: list(source.tags).map(name => {
        if (!tags.has(name)) tags.set(name, tags.size + 1);
        return { id: tags.get(name), name, color: 0, count: 0 };
      }),
      notes: source.notes ? [{
        id, articleId: id, type: 'item', content: source.notes, dateAdded: item.dateAdded, dateModified: item.dateModified
      }] : [],
      attachments: [], annotationsJson: '[]', annotationsModifiedTime: 0, readingState: null,
      windowsReader: source.reader || {}, windowsAiHistory: list(source.aiHistory)
    };
    const allPdfs = [source, ...list(source.extraPdfs)];
    row.pdfVersions = [];
    for (const attachmentSource of allPdfs) {
      const primary = attachmentSource === source;
      const file = getPdfPath?.(attachmentSource);
      if (!file) {
        if (!primary || source.pdfName || source.hasPrimaryAttachment) {
          throw new Error('找不到 PDF，未覆盖备份 · ' + item.title);
        }
        continue;
      }
      const key = (manifest.attachmentCount + 1).toString(16).padStart(8, '0').toUpperCase();
      const relativePath = 'files/' + key + '/original.pdf';
      const { size, sha256 } = zip.addPdf(relativePath, file);
      if (attachmentSource.hash && sha256 !== attachmentSource.hash) throw new Error('PDF 已更改，无法验证，未覆盖备份 · ' + item.title);
      const fileName = path.win32.basename(str(attachmentSource.pdfName) || file);
      const attachment = {
        id: key, itemId: id, fileName, relativePath: 'Storage/' + key + '/original.pdf',
        fileSize: size, mimeType: 'application/pdf', isPrimary: primary, createdTime: item.dateAdded || exportedAt
      };
      const extraState = primary ? {} : { windowsReader: attachmentSource.reader || {} };
      row.attachments.push({ attachment, relativePath, sha256, ...extraState });
      if (primary) {
        row.activeDigest = sha256;
        item.hasPrimaryAttachment = true;
      }
      if (!row.pdfVersions.some(v => v.digest === sha256)) {
        row.pdfVersions.push(pdfVersion({ sourceId: id, activeDigest: sha256 }, attachmentSource, exportedAt));
      }
      manifest.attachmentCount++;
    }
    put({ recordType: 'item', item: row });
    onProgress?.(index + 1, items.length);
  }
  put({ recordType: 'end', itemCount: items.length, attachmentCount: manifest.attachmentCount, missingPdfCount: 0 });
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('library.jsonl', Buffer.concat(lines, metadataBytes));
  return manifest;
}

module.exports = { readArchive, writeArchive };
