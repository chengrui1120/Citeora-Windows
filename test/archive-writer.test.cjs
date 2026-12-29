'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { writeArchiveFile } = require('../src/core/archive-writer.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citeora-write-'));
  const file = path.join(dir, '备份.citeora');
  fs.writeFileSync(file, 'original');
  t.after(() => {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function unchanged() {
    assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  }
  return { dir, file, unchanged };
}

test('Portable ZIP writes UTF-8 STORE entries immediately and tolerates short writes', t => {
  const { file, dir } = fixture(t);
  const write = fs.writeSync;
  const stub = t.mock.method(fs, 'writeSync', (fd, bytes, from, count) =>
    write(fd, bytes, from, Math.min(count, 17)));
  let retained;
  const result = writeArchiveFile(file, zip => {
    retained = zip;
    const bytes = Buffer.from('模拟内容');
    zip.addFile('附件/论文.pdf', bytes);
    bytes.fill(0);
    zip.addFile('第二个.pdf', bytes);
    zip.addFile('manifest.json', Buffer.from('{"value":123}'));
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
    return 'done';
  });
  stub.mock.restore();
  assert.equal(result, 'done');
  assert.throws(() => retained.addFile('late', Buffer.from('x')), /结束/);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
  const zip = new AdmZip(file);
  assert.equal(zip.getEntryCount(), 3);
  assert.equal(zip.readAsText('附件/论文.pdf'), '模拟内容');
  assert.deepEqual(zip.readFile('第二个.pdf'), Buffer.alloc(Buffer.byteLength('模拟内容')));
  assert.equal(zip.readAsText('manifest.json'), '{"value":123}');
  for (const entry of zip.getEntries()) {
    assert.equal(entry.header.method, 0);
    assert.equal(entry.header.flags & 0x0800, 0x0800);
    assert.equal(entry.header.compressedSize, entry.header.size);
  }
});

test('Invalid names, duplicate entries and callback errors never replace a prior backup', t => {
  const { file, unchanged } = fixture(t);
  const bytes = Buffer.from('abc');
  for (const name of ['', 'a//b', '../bad', 'nested/./bad', 'C:/a', '/a', 'a\\b', 'a\0b', 'COM1.pdf', 'x/']) {
    assert.throws(() => writeArchiveFile(file, zip => zip.addFile(name, bytes)), /路径/);
    unchanged();
  }
  assert.throws(() => writeArchiveFile(file, zip => {
    zip.addFile('a.pdf', bytes);
    assert.throws(() => zip.addFile('A.pdf', bytes), /重名/);
  }), /重名/);
  assert.throws(() => writeArchiveFile(file, zip => {
    zip.addFile('valid.pdf', bytes);
    throw new Error('missing PDF');
  }), /missing PDF/);
  assert.throws(() => writeArchiveFile(file, zip => zip.addFile('bad', null)), /无效/);
  unchanged();
});

test('Short disk writes, flush failures and replacement errors leave no temporary files', t => {
  const { file, unchanged } = fixture(t);
  for (const method of ['writeSync', 'fsyncSync', 'renameSync']) {
    const stub = t.mock.method(fs, method, () => {
      if (method === 'writeSync') return 0;
      throw new Error('disk error');
    });
    try {
      assert.throws(() => writeArchiveFile(file, zip => zip.addFile('x', Buffer.from('x'))), /磁盘|disk error/);
    } finally {
      stub.mock.restore();
    }
    unchanged();
  }
});

test('Classic ZIP size includes local headers and the entire central directory', t => {
  const { file, unchanged } = fixture(t);
  // Count bytes without writing 4 GiB of dummy PDFs to the test disk.
  const repeated = Buffer.alloc(2 ** 20);
  const stub = t.mock.method(fs, 'writeSync', (_fd, _bytes, _start, count) => count);
  try {
    assert.throws(() => writeArchiveFile(file, zip => {
      for (let i = 0; i < 4095; i++) zip.addFile(String(i), repeated);
      // The next member fits by itself, but leaves too little room for the directory.
      zip.addFile('tail', repeated.subarray(0, repeated.length - 200000));
    }), /4 GiB/);
  } finally {
    stub.mock.restore();
  }
  unchanged();
});
