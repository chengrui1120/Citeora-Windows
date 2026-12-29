'use strict';

// Read standard single-volume ZIPs by offset. No archive stays open between
// calls, and no entry is ever extracted to a path chosen by the archive.
const fs = require('node:fs');
const path = require('node:path');
const { inflateRawSync, createInflateRaw, crc32 } = require('node:zlib');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MiB = 1024 * 1024;
const MAX_DIRECTORY = 32 * MiB;
const MAX_ENTRY = 256 * MiB;
const ZIP64 = '暂不支持 ZIP64 格式的备份';
const CHANGED = '备份文件已更改，请等待下载完成后再导入';
const BROKEN = '备份压缩包不完整或已损坏';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function check(condition, message = BROKEN) {
  if (!condition) throw new Error(message);
}

function readAt(fd, offset, length, end) {
  check(offset >= 0 && length >= 0 && offset + length <= end);
  const data = Buffer.allocUnsafe(length);
  for (let n = 0; n < length;) {
    const got = fs.readSync(fd, data, n, length - n, offset + n);
    check(got > 0);
    n += got;
  }
  return data;
}

function directory(fd, size) {
  // The ZIP comment after the end record has an unsigned 16-bit length.
  const start = Math.max(0, size - 22 - 0xffff);
  const tail = readAt(fd, start, size - start, size);
  for (let p = tail.length - 22; p >= 0; p--) {
    if (tail.readUInt32LE(p) !== 0x06054b50 ||
        p + 22 + tail.readUInt16LE(p + 20) !== tail.length) continue;
    const count = tail.readUInt16LE(p + 10);
    const length = tail.readUInt32LE(p + 12);
    const offset = tail.readUInt32LE(p + 16);
    check(count !== 0xffff && length !== 0xffffffff && offset !== 0xffffffff, ZIP64);
    check(tail.readUInt32LE(p + 4) === 0 && tail.readUInt16LE(p + 8) === count,
      '不支持多卷备份压缩包');
    check(count <= 30000, '备份包文件过多');
    check(length <= MAX_DIRECTORY && length >= count * 46 && offset + length === start + p);
    return { count, offset, data: readAt(fd, offset, length, start + p) };
  }
  throw new Error(BROKEN);
}

function indexEntries({ count, offset, data }) {
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    check(p + 46 <= data.length && data.readUInt32LE(p) === 0x02014b50);
    const flags = data.readUInt16LE(p + 8);
    const method = data.readUInt16LE(p + 10);
    const crc = data.readUInt32LE(p + 16);
    const compressedSize = data.readUInt32LE(p + 20);
    const size = data.readUInt32LE(p + 24);
    const nameLength = data.readUInt16LE(p + 28);
    const local = data.readUInt32LE(p + 42);
    const next = p + 46 + nameLength + data.readUInt16LE(p + 30) + data.readUInt16LE(p + 32);
    check(local !== 0xffffffff && size !== 0xffffffff && compressedSize !== 0xffffffff, ZIP64);
    check(next <= data.length && nameLength > 0 && nameLength <= 8192 && data.readUInt16LE(p + 34) === 0);
    check((flags & ~0x080e) === 0 && (method === 0 || method === 8),
      '不支持加密或特殊压缩方式的备份');
    check(size <= MAX_ENTRY && compressedSize <= MAX_ENTRY + MiB,
      '备份中的单个文件超过 256 MiB');
    check(method !== 0 || size === compressedSize);
    const nameBytes = data.subarray(p + 46, p + 46 + nameLength);
    let name;
    try { name = utf8.decode(nameBytes); }
    catch { throw new Error('备份中的文件名不是有效的 UTF-8 文本'); }
    entries.push({ flags, method, crc, compressedSize, size, local, nameBytes, name });
    p = next;
  }
  check(p === data.length);
  // Central directory ordering need not match the order of local records.
  const sorted = [...entries].sort((a, b) => a.local - b.local);
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    e.end = sorted[i + 1]?.local ?? offset;
    const minimum = 30 + e.nameBytes.length + e.compressedSize + (e.flags & 8 ? 12 : 0);
    check(e.local + minimum <= e.end);
  }
  return entries;
}

function readPayload(fd, e, offsetOnly = false) {
  const local = readAt(fd, e.local, 30, e.end);
  check(local.readUInt32LE(0) === 0x04034b50 && local.readUInt16LE(6) === e.flags &&
    local.readUInt16LE(8) === e.method && local.readUInt16LE(26) === e.nameBytes.length);
  check(readAt(fd, e.local + 30, e.nameBytes.length, e.end).equals(e.nameBytes));
  const start = e.local + 30 + e.nameBytes.length + local.readUInt16LE(28);
  const after = start + e.compressedSize;
  const fields = [e.crc, e.compressedSize, e.size];
  const descriptor = !!(e.flags & 8);
  check(fields.every((expected, i) => {
    const actual = local.readUInt32LE(14 + i * 4);
    return expected === actual || (descriptor && !actual);
  }));
  if (descriptor) {
    const d = readAt(fd, after, Math.min(16, e.end - after), e.end);
    const matches = p => d.length >= p + 12 && fields.every((v, i) => d.readUInt32LE(p + i * 4) === v);
    check(matches(0) || (d.length === 16 && d.readUInt32LE(0) === 0x08074b50 && matches(4)));
  }
  return offsetOnly ? start : readAt(fd, start, e.compressedSize, e.end);
}

function decode(bytes, entry) {
  let output = bytes;
  if (entry.method === 8) {
    let result;
    try {
      result = inflateRawSync(bytes, { maxOutputLength: Math.max(1, entry.size), info: true });
    } catch { throw new Error(BROKEN); }
    check(result.engine.bytesWritten === bytes.length);
    output = result.buffer;
  }
  check(output.length === entry.size && crc32(output) === entry.crc, '备份中的文件校验失败');
  return output;
}

function openArchiveFile(filePath) {
  const file = path.resolve(filePath);
  let identity;
  function checkFile(fd) {
    const stat = fs.fstatSync(fd, { bigint: true });
    const key = [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':');
    if (identity === undefined) {
      check(stat.isFile() && stat.size < 0x100000000n, '请选择小于 4 GiB 的备份文件');
      identity = key;
    }
    check(key === identity, CHANGED);
    return Number(stat.size);
  }
  function readStable(action) {
    const fd = fs.openSync(file, 'r');
    try {
      const size = checkFile(fd);
      const result = action(fd, size);
      checkFile(fd);
      return result;
    } finally { fs.closeSync(fd); }
  }
  // For large PDFs the background worker writes validated chunks to a
  // staging file. Never hold a compressed and inflated copy simultaneously.
  async function streamEntry(e, accept) {
    const fd = fs.openSync(file, 'r');
    try {
      checkFile(fd);
      const start = readPayload(fd, e, true);
      function* chunks() {
        for (let p = 0; p < e.compressedSize; p += 256 * 1024) {
          yield readAt(fd, start + p, Math.min(256 * 1024, e.compressedSize - p), e.end);
        }
      }
      let size = 0, crc = 0;
      const sink = new Writable({ write(chunk, _encoding, done) {
        try {
          size += chunk.length;
          check(size <= e.size);
          crc = crc32(chunk, crc);
          accept(chunk);
        } catch (err) { done(err); return; }
        done();
      } });
      const source = Readable.from(chunks(), { objectMode: false });
      if (e.method === 8) {
        const decoder = createInflateRaw({ chunkSize: 128 * 1024 });
        await pipeline(source, decoder, sink);
        check(decoder.bytesWritten === e.compressedSize);
      } else await pipeline(source, sink);
      check(size === e.size && crc === e.crc, '备份中的文件校验失败');
      checkFile(fd);
    } finally { fs.closeSync(fd); }
  }
  const index = indexEntries(readStable(directory));
  const entries = index.map(e => ({
    entryName: e.name,
    isDirectory: /[\\/]$/.test(e.name),
    header: { size: e.size, compressedSize: e.compressedSize, method: e.method, encrypted: false },
    stream: accept => streamEntry(e, accept),
    getData: () => decode(readStable(fd => readPayload(fd, e)), e)
  }));
  return { getEntryCount: () => entries.length, getEntries: () => entries.slice() };
}

module.exports = { openArchiveFile };
