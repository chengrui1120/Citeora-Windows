'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { scanFolder } = require('../src/core/harmony-folder.cjs')

const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
  '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n')
const alt = Buffer.from(pdf.toString().replace('1.4', '1.6'))
const hash = data => createHash('sha256').update(data).digest('hex')

async function workspace(t) {
  const temp = path.resolve(os.tmpdir())
  const base = await fs.mkdtemp(path.join(temp, 'citeora-harmony-scan-'))
  const root = path.join(base, '分类文库')
  await fs.mkdir(root)
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(base)), temp)
    assert.match(path.basename(base), /^citeora-harmony-scan-/)
    await fs.rm(base, { recursive: true, force: true })
  })
  return root
}

function source(id, withPdf = true) {
  const key = id.toString(16).padStart(8, '0').toUpperCase()
  const main = { id: key, itemId: id, fileName: '正 文.pdf', fileSize: pdf.length,
    isPrimary: true, relativePath: '../../elsewhere.pdf', mimeType: 'application/pdf' }
  return {
    schemaVersion: 1, itemKey: key, generatedAt: 1780000000000,
    item: {
      id, title: '文献 ' + id, itemType: 'book', author: '王一', year: 2026,
      doi: '10.1234/example', publication: '期刊', issue: '3', keywords: '数学',
      isStarred: true, bibKeyLocked: true, readStatus: 2, dateAdded: 100, dateModified: 200,
      filePath: 'C:\\outside.pdf', hasPrimaryAttachment: withPdf, link: 'https://example.test/item'
    },
    attachment: withPdf ? main : null,
    attachments: withPdf ? [{ ...main, id: 'CAFEFFFF', isPrimary: false, fileName: '附录.pdf' }, main] : [],
    collections: [], tags: [{ name: '技术' }, { name: '技术' }],
    notes: [{ articleId: id, type: 'item', content: '第一条' }, { articleId: 999, content: '无关笔记' },
      { articleId: id, type: 'standalone', content: '独立笔记' }, { articleId: id, content: '第二条' }]
  }
}

async function put(root, folder, meta, bytes) {
  const location = path.join(root, folder)
  await fs.mkdir(location, { recursive: true })
  await fs.writeFile(path.join(location, 'metadata.json'), typeof meta === 'string' ? meta : JSON.stringify(meta, null, 2))
  if (bytes) await fs.writeFile(path.join(location, '正 文.pdf'), bytes)
  return location
}

test('read-only preview resolves nested memberships, notes, tags and a deferred same-directory primary PDF', async t => {
  const root = await workspace(t)
  const meta = source(16)
  meta.collections = [{ id: 30, parentId: 20, name: '微积分' }, { id: 50, parentId: 0, name: '书单' }]
  meta.attachment.promotionDigest = hash(pdf)
  meta.publicationCopies = [{ id: meta.itemKey, fileName: '正 文.pdf', digest: hash(pdf) }]
  meta.item.reader = { annotations: ['ignored'] }
  meta.item.aiHistory = ['ignored']
  meta.item.hash = 'ignored'
  const location = await put(root, '理学/数学/微积分/00000010', meta, pdf)
  const before = await fs.readdir(location)
  const opened = t.mock.method(fs, 'open')
  const result = await scanFolder(root)
  assert.deepEqual(opened.mock.calls.map(c => path.basename(c.arguments[0])), ['metadata.json'])
  assert.deepEqual(result.warnings, [])
  assert.equal(result.markers, 1)
  assert.equal(result.available, 1)
  assert.equal(result.items.length, 1)
  assert.equal(result.collections.length, 4)
  const parent = result.collections.find(c => c.id === 20)
  assert.equal(parent.name, '数学')
  assert.equal(result.collections.find(c => c.id === parent.parentId).name, '理学')
  assert.equal(result.collections.find(c => c.id === 30).parentId, 20)
  const [item] = result.items
  assert.equal(item.id, 16)
  assert.equal(item.author, '王一')
  assert.equal(item.bibKeyLocked, true)
  assert.equal(item.year, 2026)
  assert.equal(item.issue, '3')
  assert.equal(item.readStatus, 2)
  assert.equal(item.pdfName, '正 文.pdf')
  assert.equal(item.hasPrimaryAttachment, true)
  assert.deepEqual(item.collectionIds, [30, 50])
  assert.deepEqual(item.tags, ['技术'])
  assert.equal(item.notes, '第一条\n\n第二条')
  for (const key of ['aiHistory', 'reader', 'hash', 'filePath', '_row']) assert.ok(!(key in item))
  assert.deepEqual(await item.getPdf(), pdf)
  assert.equal(result.revision, (await scanFolder(root)).revision)
  assert.deepEqual(await fs.readdir(location), before)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(location, 'metadata.json'), 'utf8')), meta)
})

test('collapses category references, keeps distinct IDs despite shared DOI and refuses conflicting identities', async t => {
  const root = await workspace(t)
  const ref = source(1)
  ref.collections = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }]
  await put(root, 'A/00000001', ref)
  ref.generatedAt++
  await put(root, 'B/00000001', ref, pdf)
  await put(root, '未分类/item-00000002', source(2, false))
  const collision = source(3)
  await put(root, 'C/00000003', collision, pdf)
  collision.item.title = '另一本书'
  await put(root, 'D/00000003', collision, alt)
  const catalog = await scanFolder(root)
  assert.equal(catalog.markers, 5)
  assert.equal(catalog.duplicates, 2)
  assert.equal(catalog.conflicts, 1)
  assert.equal(catalog.available, 1)
  assert.equal(catalog.missing, 0)
  assert.equal(catalog.items.length, 2)
  assert.equal(catalog.items.find(i => i.id === 2).hasPrimaryAttachment, false)
  assert.deepEqual(await catalog.items.find(i => i.id === 1).getPdf(), pdf)
  assert.match(catalog.warnings.join(' '), /重复/)
  assert.match(catalog.warnings.join(' '), /冲突/)
})

test('omits staging, trash, Windows mirrors, directory links, hard links and malformed or deleted entries', async t => {
  const root = await workspace(t)
  for (const name of ['.citeora-incoming', '.citeora-trash', '.Citeora-sync', 'Citeora-Windows-v1', 'Citeora-Export']) {
    await put(root, name + '/hidden', source(1), pdf)
  }
  const trash = source(7)
  trash.item.deletedAt = 101
  await put(root, 'misc/gone', trash, pdf)
  await put(root, 'misc/malformed', '{')
  await put(root, 'misc/future', { ...source(3), schemaVersion: 99 })
  const outside = await put(path.dirname(root), 'outside', source(5), pdf)
  const link = path.join(root, 'linked-folder')
  await fs.symlink(outside, link, 'junction')
  await assert.rejects(scanFolder(link), /目录/)
  await assert.rejects(scanFolder(path.join(root, '.citeora-incoming', 'hidden')), /文件夹/)
  const local = await put(root, 'local', source(6))
  await fs.link(path.join(outside, '正 文.pdf'), path.join(local, '正 文.pdf'))
  const catalog = await scanFolder(root)
  assert.deepEqual(catalog.items.map(i => i.id), [6])
  assert.equal(catalog.markers, 4)
  assert.equal(catalog.invalid, 2)
  assert.ok(catalog.skipped >= 2)
  assert.equal(catalog.missing, 1)
  assert.equal(catalog.items[0].getPdf, undefined)
})

test('does not trust supplied paths, other owners, supplementary files, empty placeholders or unfinished publication inventory', async t => {
  const root = await workspace(t)
  const outside = path.join(path.dirname(root), 'outside.pdf')
  await fs.writeFile(outside, pdf)
  for (const [id, name] of [[1, outside], [2, '../outside.pdf'], [3, '..\\outside.pdf'], [4, 'NUL.pdf'], [5, 'paper.pdf:stream.pdf']]) {
    const meta = source(id)
    meta.attachment.fileName = name
    meta.item.filePath = outside
    meta.attachment.relativePath = outside
    await put(root, 'unsafe/' + id, meta, pdf)
  }
  const wrong = source(6)
  wrong.attachment.itemId = 15
  await put(root, 'wrong', wrong, pdf)
  const pending = source(7)
  pending.publicationCopies = [{ id: pending.itemKey, fileName: '正 文.pdf', digest: hash(pdf) }]
  pending.attachment = null
  pending.attachments = []
  await put(root, 'pending', pending, pdf)
  await put(root, 'zero', source(8), Buffer.alloc(0))
  await put(root, 'partial', source(9), pdf.subarray(0, -1))
  const supplement = source(10)
  supplement.attachment = supplement.attachments[0]
  supplement.attachments.pop()
  const location = await put(root, 'supplement', supplement)
  await fs.writeFile(path.join(location, '附录.pdf'), pdf)
  await put(root, 'missing', source(11))
  const catalog = await scanFolder(root)
  assert.equal(catalog.available, 0)
  assert.equal(catalog.missing, 11)
  assert.equal(catalog.offline, 1)
  assert.ok(catalog.items.every(i => i.hasPrimaryAttachment && !i.getPdf))
  assert.match(catalog.warnings.join(' '), /未下载/)
})

test('validates PDF content and all declared digests on demand, including conflicting unpinned copies', async t => {
  const root = await workspace(t)
  const promoted = source(1)
  promoted.attachment.promotionDigest = hash(alt)
  await put(root, 'one', promoted, pdf)
  const published = source(2)
  published.publicationCopies = [{ id: published.itemKey, fileName: '正 文.pdf', digest: hash(alt) }]
  await put(root, 'two', published, pdf)
  await put(root, 'three', source(3), Buffer.alloc(pdf.length))
  await put(root, 'four', source(4), alt)
  await put(root, 'fourbis', source(4), pdf)
  published.attachment.promotionDigest = hash(pdf)
  published.item.id = published.attachment.itemId = 5
  await put(root, 'five', published, pdf)
  const catalog = await scanFolder(root)
  assert.equal(catalog.available, 4)
  assert.equal(catalog.missing, 1)
  for (const id of [1, 2, 3, 4]) await assert.rejects(catalog.items.find(i => i.id === id).getPdf(), /PDF/)
})

test('rechecks metadata and PDF identities after preview and produces a stable revision for unchanged scans', async t => {
  const root = await workspace(t)
  const first = await put(root, 'first', source(1), pdf)
  const second = await put(root, 'second', source(2), pdf)
  const initial = await scanFolder(root)
  assert.equal(initial.revision, (await scanFolder(root)).revision)
  await fs.rename(path.join(first, '正 文.pdf'), path.join(first, 'old.pdf'))
  await fs.writeFile(path.join(first, '正 文.pdf'), alt)
  await fs.writeFile(path.join(second, 'metadata.json'), '{}')
  for (const item of initial.items) await assert.rejects(item.getPdf(), /改变/)
  assert.notEqual(initial.revision, (await scanFolder(root)).revision)
})

test('normalizes broken category hierarchies without creating a cycle or inventing links', async t => {
  const root = await workspace(t)
  const record = source(10, false)
  record.collections = [{ id: 10, parentId: 20, name: '数学' }, { id: 20, parentId: 10, name: '理学' },
    { id: 30, parentId: 40, name: '物理' }]
  await put(root, 'unmatched/item-00000010', record)
  const catalog = await scanFolder(root)
  const ids = new Set([0])
  for (const c of catalog.collections) {
    assert.ok(ids.has(c.parentId))
    ids.add(c.id)
  }
  assert.equal(catalog.collections.length, 3)
  assert.match(catalog.warnings.join(' '), /分类/)
})
