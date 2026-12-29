'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc32, deflateRawSync } = require('node:zlib');
const AdmZip = require('adm-zip');
const { openArchiveFile } = require('../src/core/archive-file.cjs');

function tempFile(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'citeora-zip-'));
  const file = path.join(folder, '模拟备份.citeora');
  t.after(() => {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(folder);
  });
  return file;
}

// Construct a streamed ZIP entry with and without the optional descriptor signature.
function fixture({ method = 8, descriptor = true, signature = true, original = Buffer.from('文献'.repeat(500)) } = {}) {
  const name = Buffer.from('备份/files/论文.pdf');
  const bytes = method === 8 ? deflateRawSync(original) : original;
  const local = Buffer.alloc(30);
  const fields = Buffer.alloc(12);
  fields.writeUInt32LE(crc32(original));
  fields.writeUInt32LE(bytes.length, 4);
  fields.writeUInt32LE(original.length, 8);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800 | (descriptor ? 8 : 0), 6);
  local.writeUInt16LE(method, 8);
  if (!descriptor) fields.copy(local, 14);
  local.writeUInt16LE(name.length, 26);
  const dataDescriptor = descriptor ? Buffer.concat([
    Buffer.from(signature ? [0x50, 0x4b, 0x07, 0x08] : []), fields
  ]) : Buffer.alloc(0);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  local.copy(central, 6, 4, 30);
  fields.copy(central, 16);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + bytes.length + dataDescriptor.length, 16);
  const comment = Buffer.from('ZIP comment PK\x05\x06');
  end.writeUInt16LE(comment.length, 20);
  return { local, bytes, central, dataDescriptor, end, original,
    build: () => Buffer.concat([local, name, bytes, dataDescriptor, central, name, end, comment]) };
}

test('local backup reader handles UTF-8 names, deflate, stored entries and streaming descriptors', t => {
  const file = tempFile(t);
  for (const method of [0, 8]) for (const descriptor of [true, false]) for (const signature of [true, false]) {
    const f = fixture({ method, descriptor, signature });
    fs.writeFileSync(file, f.build());
    const zip = openArchiveFile(file);
    assert.equal(zip.getEntryCount(), 1);
    const [entry] = zip.getEntries();
    assert.equal(entry.entryName, '备份/files/论文.pdf');
    assert.equal(entry.isDirectory, false);
    assert.deepEqual(entry.header, { size: f.original.length, compressedSize: f.bytes.length, encrypted: false, method });
    assert.deepEqual(entry.getData(), f.original);
    assert.deepEqual(entry.getData(), f.original);
  }
});

test('no whole-archive reads, and lazy file access detects changes after metadata inspection', t => {
  const file = tempFile(t);
  const zip = new AdmZip();
  zip.addFile('文件/', Buffer.alloc(0));
  zip.addFile('library.jsonl', Buffer.from('header'));
  zip.addFile('文件/main.pdf', Buffer.alloc(2 * 1024 * 1024, 5)).header.method = 0;
  zip.writeZip(file);
  let count = 0;
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', function(fd, buffer, offset, length, position) {
    count += length;
    return read(fd, buffer, offset, length, position);
  });
  t.mock.method(fs, 'readFileSync', () => { throw Error('unexpected whole-file read'); });
  const entries = openArchiveFile(file).getEntries();
  assert.equal(entries.length, 3);
  assert.ok(entries.some(x => x.isDirectory));
  assert.equal(entries.find(e => e.entryName === 'library.jsonl').getData().toString(), 'header');
  assert.ok(count < 70000);
  fs.appendFileSync(file, 'changed');
  assert.throws(() => entries.find(e => e.entryName.endsWith('.pdf')).getData(), /已更改/);
  t.mock.restoreAll();
});

test('large ZIP offsets are read as unsigned integers above 2 GiB using simulated file positions', t => {
  const file = tempFile(t);
  const f = fixture();
  const offset = 0x90000000;
  f.end.writeUInt32LE(f.end.readUInt32LE(16) + offset, 16);
  f.central.writeUInt32LE(offset, 42);
  fs.writeFileSync(file, f.build());
  const stat = fs.fstatSync;
  const read = fs.readSync;
  t.mock.method(fs, 'fstatSync', (fd, options) => {
    const s = stat(fd, options);
    s.size += BigInt(offset);
    return s;
  });
  t.mock.method(fs, 'readSync', (fd, buf, start, length, pos) => {
    const pad = Math.max(0, offset - pos);
    buf.fill(0, start, start + pad);
    return pad + read(fd, buf, start + pad, length - pad, pos + pad - offset);
  });
  assert.deepEqual(openArchiveFile(file).getEntries()[0].getData(), f.original);
  t.mock.restoreAll();
});

test('local backup rejects unsupported formats and invalid directory lengths before reading payloads', t => {
  const file = tempFile(t);
  for (const change of [
    f => f.end.writeUInt32LE(0xffffffff, 16),
    f => f.end.writeUInt16LE(1, 4),
    f => { f.end.writeUInt16LE(30001, 8); f.end.writeUInt16LE(30001, 10); },
    f => f.end.writeUInt32LE(40 * 1024 * 1024, 12),
    f => f.central.writeUInt32LE(257 * 1024 * 1024, 24),
    f => f.central.writeUInt32LE(258 * 1024 * 1024, 20),
    f => f.central.writeUInt16LE(0xffff, 28),
    f => f.central.writeUInt32LE(99, 42),
    f => f.central.writeUInt16LE(1, 8),
    f => f.central.writeUInt16LE(99, 10)
  ]) {
    const f = fixture();
    change(f);
    fs.writeFileSync(file, f.build());
    assert.throws(() => openArchiveFile(file), /备份|压缩包/);
  }
  fs.writeFileSync(file, fixture().build().subarray(0, -1));
  assert.throws(() => openArchiveFile(file), /不完整/);
});

test('lazy entry reads verify local headers, descriptors, decompressed length and CRC', t => {
  const file = tempFile(t);
  for (const change of [
    f => f.local.writeUInt16LE(0, 8),
    f => f.local.writeUInt16LE(0xffff, 28),
    f => f.local.writeUInt32LE(1, 14),
    f => f.dataDescriptor.writeUInt32LE(0, 4),
    f => { f.central.writeUInt32LE(5, 24); f.dataDescriptor.writeUInt32LE(5, 12); },
    f => { f.central.writeUInt32LE(0, 16); f.dataDescriptor.writeUInt32LE(0, 4); }
  ]) {
    const f = fixture();
    change(f);
    fs.writeFileSync(file, f.build());
    assert.throws(() => openArchiveFile(file).getEntries()[0].getData(), /损坏|校验/);
  }
});
