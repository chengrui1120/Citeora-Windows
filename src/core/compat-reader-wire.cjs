'use strict';

// Pure in-memory update of an already matched HarmonyOS cloud catalog.
// The caller must bind each index to the same local PDF digest and use a
// strong If-Match on the original (non-split) object before publishing.
const AdmZip = require('adm-zip');
const { isDeepStrictEqual } = require('node:util');
const { decodeCatalog } = require('./compat-catalog.cjs');

const MAX_LINE = 16 * 1024 * 1024;
const MAX_BYTES = 256 * 1024 * 1024;
const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const integer = x => Number.isSafeInteger(x) && x >= 0;
function requireValid(ok, message) {
  if (!ok) throw Error(message || '原版云文库格式异常，已停止写入');
}
const numeric = x => (typeof x === 'number' || (typeof x === 'string' && x.trim())) &&
  Number.isFinite(Number(x)) && Math.abs(Number(x)) <= Number.MAX_SAFE_INTEGER;
const page = (x, min) => numeric(x) && Number.isSafeInteger(Number(x)) && Number(x) >= min;
const point = p => object(p) && numeric(p.x) && numeric(p.y);
const box = r => point(r) && numeric(r.w) && numeric(r.h);
const visible = r => box(r) && r.w > 0 && r.h > 0 && r.x < 1 && r.y < 1 &&
  Number(r.x) + Number(r.w) > 0 && Number(r.y) + Number(r.h) > 0;

// Corresponds to DBHelper.PdfAnnotationSnapshot.validPayload. Older marks
// use page-relative geometry. Modern text positions use PDF coordinates.
function validMarks(marks) {
  if (!Array.isArray(marks)) return false;
  const ids = new Set();
  for (const a of marks) {
    if (!object(a) || !(typeof a.id === 'string' || Number.isSafeInteger(a.id))) return false;
    const id = String(a.id).trim();
    if (!id || ids.has(id)) return false;
    ids.add(id);
    if (a.rects !== undefined && !(Array.isArray(a.rects) && a.rects.every(box))) return false;
    if (a.points !== undefined && !(Array.isArray(a.points) && a.points.every(point))) return false;
    const ink = a.type === 'ink';
    const text = a.type === 'textHighlight' || a.type === 'underline';
    const anchored = a.type === 'area' || a.type === 'note' || a.type === 'text';
    const paged = ink || text || anchored;
    if (ink && !(page(a.page, 1) && a.points?.length >= 2 &&
      a.points.every(p => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1))) return false;
    if (a.positions !== undefined && (!Array.isArray(a.positions) || (paged && !a.positions.length))) return false;
    const positions = [...(a.positions || [])];
    if (a.position !== undefined) positions.push(a.position);
    if (paged && !positions.length && !page(a.page, 1)) return false;
    if (anchored && !(a.type === 'area' ? visible(a) :
      point(a) && a.x >= 0 && a.x < 1 && a.y >= 0 && a.y < 1)) return false;
    if (text && !positions.length && !(a.rects?.length && a.rects.every(visible))) return false;
    for (const pos of positions) {
      if (!object(pos) || (paged && !page(pos.pageIndex, 0))) return false;
      if (!text && pos.rects === undefined) continue;
      if (!Array.isArray(pos.rects) || (text && !pos.rects.length)) return false;
      for (const coords of pos.rects) {
        if (!Array.isArray(coords) || coords.length < 4 || !coords.every(Number.isFinite)) return false;
        if (text && (coords[0] === coords[2] || coords[1] === coords[3])) return false;
      }
    }
  }
  return true;
}

function oldMarks(marks) {
  if (marks == null) return [];
  const error = '原版 PDF 的批注或时间戳无效，已停止写入';
  requireValid(object(marks) && integer(marks.modifiedTime) && typeof marks.annotationsJson === 'string', error);
  let values;
  try {
    values = JSON.parse(marks.annotationsJson);
    if (typeof values === 'string') values = JSON.parse(values);
  } catch { throw Error(error); }
  requireValid(validMarks(values), error);
  return values;
}

function validProgress(state) {
  const current = state.currentPage ?? 0, total = state.totalPages ?? 0;
  return object(state) && integer(current) && integer(total) && (!total || current <= total) &&
    integer(state.lastReadTime);
}

function nextTime(previous, requested = 0, now = Date.now()) {
  const next = requested > previous ? requested : Math.max(now, previous + 1);
  requireValid(integer(next), 'PDF 时间戳超过上限，已停止写入');
  return next;
}

function readingPatch(reader, original, owner, now) {
  if (!Object.hasOwn(reader, 'currentPage')) return null;
  const error = 'PDF 阅读位置或显示参数无效，已停止写入';
  const prior = original || {};
  const defaults = { currentPage: 0, totalPages: 0, zoomScale: 1, fitMode: 'width', viewMode: 'continuous' };
  const state = { ...defaults, ...prior, ...reader, lastReadTime: reader.lastReadTime ?? prior.lastReadTime ?? 0 };
  requireValid(integer(state.currentPage) && integer(state.totalPages) && validProgress(state), error);
  // A viewer with no loaded page must not reset a remote position.
  if (!state.currentPage) return null;
  const delta = {};
  // decodeCatalog supplies missing display defaults to the viewer. Do not
  // turn those defaults into a position edit on annotation-only saves.
  for (const key of Object.keys(defaults)) {
    if (!original || (Object.hasOwn(reader, key) && state[key] !== (prior[key] ?? defaults[key]))) {
      delta[key] = state[key];
    }
  }
  if (Object.hasOwn(delta, 'zoomScale')) requireValid(Number.isFinite(delta.zoomScale) && delta.zoomScale > 0, error);
  if (Object.hasOwn(delta, 'fitMode')) requireValid(['width', 'page', 'custom'].includes(delta.fitMode), error);
  if (Object.hasOwn(delta, 'viewMode')) requireValid(['continuous', 'spread'].includes(delta.viewMode), error);
  if (!Object.keys(delta).length && state.lastReadTime <= prior.lastReadTime) return null;
  delta.lastReadTime = nextTime(prior.lastReadTime || 0, state.lastReadTime, now);
  return original ? delta : { id: 0, articleId: owner, ...delta };
}

function itemPatch(item, reader) {
  const row = item._row.item;
  requireValid(!item.deletedAt && digest(row.activeDigest) && Array.isArray(row.pdfVersions),
    '无法确认文献的主 PDF 版本，已停止写入');
  // Never promote an old version to primary, synthesize a missing version,
  // or overwrite either side of a duplicate-digest history.
  const seen = new Set();
  let index = -1, previous;
  for (const [i, version] of row.pdfVersions.entries()) {
    requireValid(object(version) && digest(version.digest) && !seen.has(version.digest) &&
      typeof version.archive === 'boolean', '原版 PDF 版本记录无效或重复');
    seen.add(version.digest);
    const annotations = oldMarks(version.marks);
    if (version.reading != null) requireValid(validProgress(version.reading), '原版 PDF 阅读位置无效');
    if (version.digest === row.activeDigest) {
      index = i;
      previous = annotations;
    }
  }
  requireValid(index >= 0, '原版文库缺少主 PDF 阅读记录');
  const version = row.pdfVersions[index], update = {};
  if (Object.hasOwn(reader, 'annotations')) {
    requireValid(validMarks(reader.annotations), 'PDF 批注格式无效，已停止写入');
    if (!isDeepStrictEqual(previous, reader.annotations)) {
      const json = JSON.stringify(reader.annotations);
      requireValid(validMarks(JSON.parse(json)), 'PDF 批注不可序列化');
      update.marks = { annotationsJson: json, modifiedTime: nextTime(version.marks?.modifiedTime || 0) };
    }
  }
  const reading = readingPatch(reader, version.reading, item.id);
  if (reading) update.reading = reading;
  return Object.keys(update).length ? { item: { pdfVersions: { [index]: update } } } : null;
}

// JSON.parse has already validated this line. Locate only the requested
// members and splice their values in the original text. Re-serializing the
// complete row can silently round unknown numeric identifiers above 2^53.
function valueEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++;
      if (i >= text.length) break;
      if (!depth) return i + 1;
    } else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      if (!depth) return i;
      if (!--depth) return i + 1;
    } else if (!depth && (c === ',' || /\s/.test(c))) return i;
  }
  throw Error('无法定位原版文库字段');
}

function spliceValues(text, patch) {
  if (!object(patch) || text === 'null') return JSON.stringify(patch);
  const array = text[0] === '[';
  requireValid(array || text[0] === '{');
  const seen = new Set(), result = [];
  let index = 0, offset = 0, i = 1;
  const spaces = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  spaces();
  while (i < text.length - 1) {
    let key;
    if (array) key = String(index);
    else {
      const end = valueEnd(text, i);
      key = JSON.parse(text.slice(i, end));
      i = end;
      spaces();
      requireValid(text[i++] === ':');
      spaces();
    }
    requireValid(!seen.has(key), '原版文库存在重复字段，已停止写入');
    seen.add(key);
    const end = valueEnd(text, i);
    if (Object.hasOwn(patch, key)) {
      result.push(text.slice(offset, i), spliceValues(text.slice(i, end), patch[key]));
      offset = end;
    }
    index++;
    i = end;
    spaces();
    if (i === text.length - 1) break;
    requireValid(text[i++] === ',');
    spaces();
  }
  result.push(text.slice(offset, -1));
  for (const [key, value] of Object.entries(patch)) if (!seen.has(key)) {
    requireValid(!array);
    result.push(index++ ? ',' : '', JSON.stringify(key), ':', JSON.stringify(value));
  }
  return result.join('') + text.at(-1);
}

function patchReaders(bytes, changes) {
  requireValid(changes instanceof Map, '阅读修改列表无效');
  const { items, raw } = decodeCatalog(bytes);
  requireValid(!raw.legacy && raw.header.pdfVersionFormat === undefined && raw.end.missingPdfCount === undefined &&
    raw.end.attachmentCount === 0 && [undefined, 1].includes(raw.header.organizationVersion),
  '旧版文库、完整备份或未知版本仅支持读取');
  const zip = new AdmZip(bytes, { noSort: true });
  let stream;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
    requireValid(!entry.header.encrypted && !/(^|\/)(?:library\.json|files\/.*|.*\.pdf|.*\.idx|.*\.p\d+)$/i.test(name),
      '旧分片、完整备份或加密文库仅支持读取');
    if (name === raw.prefix + 'library.jsonl') stream = entry;
  }
  requireValid(stream);
  const patches = new Map();
  for (const [index, reader] of changes) {
    requireValid(integer(index) && index < items.length && object(reader), '阅读修改的文献序号或数据无效');
    const patch = itemPatch(items[index], reader);
    if (patch) patches.set(index, patch);
  }
  if (!patches.size) return bytes;

  let index = 0;
  const jsonl = stream.getData().toString('utf8').replace(/[^\n]+/g, line => {
    const trimmed = line.trim();
    if (!trimmed || JSON.parse(trimmed).recordType !== 'item') return line;
    const patch = patches.get(index++);
    if (!patch) return line;
    const start = line.indexOf(trimmed);
    const next = line.slice(0, start) + spliceValues(trimmed, patch) + line.slice(start + trimmed.length);
    requireValid(next.length <= MAX_LINE, '修改后的单篇文献或批注过大');
    return next;
  });
  requireValid(index === items.length && Buffer.byteLength(jsonl) <= MAX_BYTES, '文库过大或文献数量不一致');
  stream.setData(Buffer.from(jsonl));
  const result = zip.toBuffer();
  requireValid(result.length <= MAX_BYTES, '修改后的文库过大');
  return result;
}

module.exports = { patchReaders, readingPatch, validMarks, validProgress };
