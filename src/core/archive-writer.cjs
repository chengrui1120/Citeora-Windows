'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');

const MAX_FILE = 256 * 1024 * 1024;
const MAX_ARCHIVE = 0xffffffff;
const MAX_ENTRIES = 30000;
const END_SIZE = 22;

function encodeName(name) {
  if (typeof name !== 'string' || name.length > 1500 || /[\\:*?"<>|\x00-\x1f]/.test(name) ||
      name.split('/').some(part => !part || /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
    throw new Error('备份文件路径无效');
  }
  const bytes = Buffer.from(name);
  if (bytes.toString() !== name) throw new Error('备份文件名无效');
  return bytes;
}

// Stream stored entries to a temporary archive, retaining only the directory
// and one reusable chunk. Publish only after the archive has been flushed.
function writeArchiveFile(filePath, populate) {
  const temporary = path.join(path.dirname(filePath), '.citeora-' + randomUUID() + '.tmp');
  const entries = [];
  const names = new Set();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((Math.min(2107, Math.max(1980, now.getFullYear())) - 1980) << 9) |
    ((now.getMonth() + 1) << 5) | now.getDate();
  let offset = 0, directoryBytes = 0, accepting = true, published = false, failure;
  let fd = fs.openSync(temporary, 'wx', 0o600);
  let scratch;
  function write(bytes, position) {
    for (let start = 0; start < bytes.length;) {
      const count = fs.writeSync(fd, bytes, start, bytes.length - start, position === undefined ? null : position + start);
      if (!count) throw new Error('无法写入备份，请检查磁盘空间');
      start += count;
      if (position === undefined) offset += count;
    }
  }
  function addPdf(name, file) {
    const source = fs.openSync(file, 'r');
    try {
      const stat = fs.fstatSync(source);
      if (!stat.isFile() || stat.size > MAX_FILE) throw new Error('PDF 不可用或超过 256 MiB');
      if (stat.size <= 100) throw new Error('PDF 文件无效');
      return addFile(name, null, { source, size: stat.size });
    } finally { fs.closeSync(source); }
  }
  function addFile(name, bytes, pdf) {
    if (!accepting) throw new Error('备份写入已结束');
    if (failure) throw failure;
    try {
      if (entries.length >= MAX_ENTRIES) throw new Error('备份文件数量超过 30000 个');
      const size = pdf ? pdf.size : bytes?.length;
      if (!pdf && (!Buffer.isBuffer(bytes) || size > MAX_FILE)) throw new Error('备份内容无效或单个文件超过 256 MiB');
      const filename = encodeName(name);
      const key = name.normalize('NFC').toLowerCase();
      if (names.has(key)) throw new Error('备份中含有重名文件');
      names.add(key);
      const local = Buffer.alloc(30 + filename.length);
      const central = Buffer.alloc(46 + filename.length);
      directoryBytes += central.length;
      if (offset + local.length + size + directoryBytes + END_SIZE > MAX_ARCHIVE) {
        throw new Error('备份包必须小于 4 GiB，请减少附件后重试');
      }
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // UTF-8, method 0 (stored)
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      if (!pdf) local.writeUInt32LE(crc32(bytes), 14);
      local.writeUInt32LE(size, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(filename.length, 26);
      filename.copy(local, 30);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      local.copy(central, 6, 4, 30);
      central.writeUInt32LE(offset, 42);
      filename.copy(central, 46);
      const header = offset;
      write(local);
      if (pdf) {
        // STORE: stream from the managed PDF and patch the CRC in the already
        // written header. No second pass and no full-PDF buffer in memory.
        scratch ||= Buffer.allocUnsafe(1024 * 1024);
        const sha = createHash('sha256');
        let crc = 0;
        for (let pos = 0; pos < size;) {
          const length = Math.min(scratch.length, size - pos);
          let count = 0;
          while (count < length) {
            const n = fs.readSync(pdf.source, scratch, count, length - count, pos + count);
            if (!n) throw new Error('PDF 已更改，未覆盖备份');
            count += n;
          }
          const chunk = scratch.subarray(0, length);
          if (!pos && !chunk.subarray(0, 1024).includes('%PDF-')) throw new Error('PDF 文件无效');
          crc = crc32(chunk, crc);
          sha.update(chunk);
          write(chunk);
          pos += length;
        }
        if (fs.fstatSync(pdf.source).size !== size) throw new Error('PDF 已更改，未覆盖备份');
        central.writeUInt32LE(crc, 16);
        write(central.subarray(16, 20), header + 14);
        entries.push(central);
        return { size, sha256: sha.digest('hex') };
      }
      write(bytes);
      entries.push(central);
    } catch (error) {
      failure = error;
      throw error;
    }
  }
  try {
    const result = populate({ addFile: (name, bytes) => addFile(name, bytes), addPdf });
    accepting = false;
    if (result && typeof result.then === 'function') throw new Error('备份写入必须同步完成');
    if (failure) throw failure;
    const end = Buffer.alloc(END_SIZE);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directoryBytes, 12);
    end.writeUInt32LE(offset, 16);
    for (const entry of entries) write(entry);
    write(end);
    fs.fsyncSync(fd);
    const complete = fd;
    fd = undefined;
    fs.closeSync(complete);
    fs.renameSync(temporary, filePath);
    published = true;
    return result;
  } finally {
    accepting = false;
    try {
      if (fd !== undefined) fs.closeSync(fd);
    } finally {
      if (!published) fs.rmSync(temporary, { force: true });
    }
  }
}

module.exports = { writeArchiveFile };
