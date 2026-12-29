'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Library } = require('../src/core/library.cjs');
const { mirrorLibrary } = require('../src/core/mirror.cjs');

const pdf = Buffer.from('%PDF-1.4\n' + '% sample data\n'.repeat(15) + '%%EOF\n');
const reader = { currentPage: 2, annotations: [{ id: 'mark', page: 2, type: 'note', text: '我的批注' }] };

function setup(t) {
  const scratch = path.resolve(__dirname, '..', '.scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'mirror-'));
  const local = path.join(root, '本机');
  const target = path.join(root, '输出');
  const output = path.join(target, 'Citeora-Export');
  fs.mkdirSync(target);
  let lib = new Library(local);
  t.after(async () => {
    lib.close();
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^mirror-[A-Za-z0-9_-]+$/);
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    root, target, output,
    get lib() { return lib; },
    restart() { lib.close(); lib = new Library(local); },
    write: () => mirrorLibrary(lib, target),
    docs: () => fs.readdirSync(output, { recursive: true })
      .filter(name => path.basename(name) === 'metadata.json').map(name => path.join(output, name)),
    seed: (values = {}) => lib.save({
      title: '中文文献', author: '张三', year: 2024, tags: ['需要复核'], notes: '文献笔记',
      hash: lib.attach(pdf), pdfName: '论文.pdf', reader, ...values
    })
  };
}

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const original = file => path.join(path.dirname(file), 'original.pdf');
const stamp = file => {
  const info = fs.statSync(file, { bigint: true });
  return [info.ino, info.size, info.mtimeNs, info.ctimeNs];
};

test('Browseable mirror exports nested collections, tags, notes, annotations and original PDF without editing the library', async t => {
  const s = setup(t);
  const parentId = s.lib.folder({ name: '课题' });
  const folder = s.lib.folder({ name: '实验', parentId });
  const other = s.lib.folder({ name: '参考资料' });
  s.seed({ collectionIds: [folder, other], aiHistory: [{ prompt: '私人对话' }] });
  s.lib.edit(0, { title: '无附件' });
  const excluded = s.lib.edit(0, { title: '已删除的文献' });
  s.lib.batch([excluded], 'trash');
  const before = s.lib.snapshot(true);
  const result = await s.write();
  assert.match(result, /已镜像 2 篇/);
  assert.match(result, /写入 3 份元数据、2 个 PDF/);
  assert.deepEqual(s.lib.snapshot(true), before);
  assert.deepEqual(fs.readdirSync(s.target), ['Citeora-Export']);
  const files = s.docs();
  assert.equal(files.length, 3);
  const plain = files.find(file => file.includes('未分类'));
  assert.equal(json(plain).item.title, '无附件');
  assert.equal(json(plain).attachment, null);
  assert.equal(fs.existsSync(original(plain)), false);
  assert.ok(files.some(file => file.includes('参考资料')));
  assert.ok(files.some(file => file.includes('课题') && file.includes('实验')));
  for (const file of files.filter(f => f !== plain)) {
    const doc = json(file);
    assert.equal(doc.item.title, '中文文献');
    assert.equal(doc.tags[0].name, '需要复核');
    assert.equal(doc.notes[0].content, '文献笔记');
    assert.deepEqual(doc.reader, reader);
    assert.deepEqual(doc.collectionPaths, [['课题', '实验'], ['参考资料']]);
    assert.equal(doc.attachment.originalName, '论文.pdf');
    assert.equal(doc.item.aiHistory, undefined);
    assert.deepEqual(fs.readFileSync(original(file)), pdf);
  }
});

test('Repeat runs are incremental across process restarts and metadata edits do not duplicate the PDF', async t => {
  const s = setup(t);
  const id = s.seed();
  await s.write();
  const [file] = s.docs();
  const metadataStamp = stamp(file), pdfStamp = stamp(original(file));
  s.restart();
  assert.match(await s.write(), /写入 0 份元数据、0 个 PDF/);
  assert.deepEqual(stamp(file), metadataStamp);
  assert.deepEqual(stamp(original(file)), pdfStamp);
  s.lib.edit(id, { notes: '本机更新后的笔记' });
  assert.match(await s.write(), /写入 1 份元数据、0 个 PDF/);
  assert.deepEqual(s.docs(), [file]);
  assert.equal(json(file).notes[0].content, '本机更新后的笔记');
  assert.deepEqual(stamp(original(file)), pdfStamp);
  const history = path.join(path.dirname(file), '.history');
  assert.equal(json(path.join(history, fs.readdirSync(history)[0])).notes[0].content, '文献笔记');
});

test('User changes to metadata and PDF are retained in place with a separate copy for local changes', async t => {
  const s = setup(t);
  const id = s.seed();
  await s.write();
  const [first] = s.docs();
  fs.writeFileSync(first, '{"edited":"用户编辑"}');
  s.lib.edit(id, { notes: '应用中的修改' });
  assert.match(await s.write(), /另存 1 份副本/);
  assert.deepEqual(json(first), { edited: '用户编辑' });
  const second = s.docs().find(f => f !== first);
  assert.equal(json(second).notes[0].content, '应用中的修改');
  const modified = Buffer.from(pdf);
  modified[30]++;
  fs.writeFileSync(original(second), modified);
  assert.match(await s.write(), /另存 1 份副本/);
  assert.deepEqual(fs.readFileSync(original(second)), modified);
  assert.deepEqual(fs.readFileSync(s.lib.pdfPath(s.lib.get(id))), pdf);
  const third = s.docs().find(f => f !== first && f !== second);
  assert.deepEqual(fs.readFileSync(original(third)), pdf);
  assert.match(await s.write(), /写入 0 份元数据、0 个 PDF/);
  assert.equal(s.docs().length, 3);
});

test('Renames and trash keep stale copies, newly attached PDFs are added without duplicating a directory', async t => {
  const s = setup(t);
  const id = s.lib.edit(0, { title: '旧题名' });
  await s.write();
  const [first] = s.docs();
  s.lib.save({ hash: s.lib.attach(pdf), pdfName: '论文附件.pdf' }, id);
  await s.write();
  assert.equal(s.docs().length, 1);
  assert.deepEqual(fs.readFileSync(original(first)), pdf);
  s.lib.edit(id, { title: '新题名' });
  await s.write();
  assert.equal(s.docs().length, 2);
  assert.equal(json(first).item.title, '旧题名');
  s.lib.batch([id], 'trash');
  assert.match(await s.write(), /已镜像 0 篇/);
  assert.equal(s.docs().length, 2);
});

test('Windows path sanitization keeps all distinct records under the chosen directory', async t => {
  const s = setup(t);
  const category = s.lib.folder({ name: '..\\..\\库/CON:*?|. ' });
  for (const title of ['../论文', '../论文', 'CON.pdf', 'ＡＵＸ', 'LPT1', 'C:\\path\\..\\中文', '长'.repeat(400)]) {
    s.lib.edit(0, { title, collectionIds: [category] });
  }
  await s.write();
  const files = s.docs();
  assert.equal(files.length, 7);
  assert.equal(new Set(files.map(file => file.toLowerCase())).size, 7);
  for (const file of files) {
    const relative = path.relative(s.output, file);
    assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative));
    for (const part of relative.split(path.sep)) {
      assert.doesNotMatch(part, /[. ]$|[<>:"/\\|?*]|^(?:con|aux|com1|lpt1)(?:\.|$)/i);
      assert.ok(part.length <= 90);
    }
  }
  assert.deepEqual(fs.readdirSync(s.root).sort(), ['本机', '输出'].sort());
});

test('Pre-existing third-party folders, directory junctions and private storage cannot be overwritten', async t => {
  const s = setup(t);
  const id = s.seed();
  const existing = path.join(s.output, '未分类', '中文文献 [' + id + ']');
  fs.mkdirSync(existing, { recursive: true });
  const note = path.join(existing, 'metadata.json');
  fs.writeFileSync(note, 'already here');
  await s.write();
  assert.equal(fs.readFileSync(note, 'utf8'), 'already here');
  assert.equal(s.docs().length, 2);
  await assert.rejects(() => mirrorLibrary(s.lib, s.lib.storage), /内部文献库/);
  const empty = path.join(s.root, '其他目录');
  fs.mkdirSync(empty);
  const folder = s.lib.folder({ name: '测试链接' });
  const link = path.join(s.output, '测试链接 [' + folder + ']');
  fs.symlinkSync(empty, link, process.platform === 'win32' ? 'junction' : 'dir');
  s.lib.edit(0, { title: '不应写入链接', collectionIds: [folder] });
  await assert.rejects(() => s.write(), /目录链接/);
  assert.deepEqual(fs.readdirSync(empty), []);
});

test('A second simultaneous run fails safely and a missing source attachment is reported', async t => {
  const s = setup(t);
  s.seed();
  const running = s.write();
  await assert.rejects(() => s.write(), /正在制作/);
  await running;
  s.lib.save({ title: '缺失附件', hash: 'a'.repeat(64), pdfName: 'missing.pdf' });
  await assert.rejects(() => s.write(), /主 PDF 缺失/);
  assert.equal(s.docs().length, 1);
});
