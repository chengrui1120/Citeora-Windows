'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const AdmZip = require('adm-zip')
const { startCompatDav } = require('./fixtures/compat-dav.cjs')
const { fixture } = require('./fixtures/cloud-pdf.cjs')
const { createCompatStorage, PROBE } = require('../src/core/compat-storage.cjs')
const { encodeCatalog, decodeCatalog } = require('../src/core/compat-catalog.cjs')
const { zipPaths, encodePdf } = require('../src/core/compat-pdf.cjs')
const { loadRemote, verifyRemote, publishRemote, ensurePdf, downloadPdf } = require('../src/core/dav-transfer.cjs')

const root = '/dav/文库/'
const index = root + '.citeora-sync/library.citeora'
const sha = data => createHash('sha256').update(data).digest('hex')
const pdf = fixture('first')
const other = fixture('second')
const catalog = bytes => encodeCatalog({ items: [{ title: '文章', doi: '10.1234/article', hash: sha(bytes) }] })
const original = catalog(pdf)
const rival = catalog(other)
const [paper] = decodeCatalog(original).items
const [second] = decodeCatalog(rival).items
const path = zipPaths(paper)[0]

async function local(t, intercept) {
  const requests = []
  const service = await startCompatDav({ intercept: op => {
    requests.push({ path: op.path, method: op.method, match: op.headers['if-match'], none: op.headers['if-none-match'] })
    return intercept?.(op)
  } })
  t.after(service.close)
  const client = () => createCompatStorage({ ...service, remoteDir: '文库' })
  const writes = name => requests.filter(r => r.method === 'PUT' && r.path === name)
  return { client, storage: client(), files: service.files, writes, requests }
}

test('fresh WebDAV creates a HarmonyOS PDF package before the index and protects the next revision', async t => {
  const { storage, files, client, writes, requests } = await local(t)
  assert.equal(await loadRemote(storage), null)
  assert.ok(requests.every(r => ['GET', 'HEAD'].includes(r.method)))
  const uploaded = await ensurePdf(storage, paper, pdf)
  assert.deepEqual(uploaded, { path, uploaded: true })
  assert.ok(!files.has(index))
  const created = await publishRemote(storage, null, original)
  assert.equal(created.etag, '"' + sha(original) + '"')
  assert.equal(writes(index)[0].none, '*')
  assert.equal(writes(root + path)[0].none, '*')
  assert.equal(writes(root + PROBE).length, 3)
  assert.ok(requests.every(r => !r.path.includes('Citeora-Windows-v1') && r.method !== 'DELETE'))
  const device = client()
  const revision = await loadRemote(device)
  assert.deepEqual(revision.bytes, original)
  assert.deepEqual(await downloadPdf(device, paper), pdf)
  assert.deepEqual(await ensurePdf(device, paper, pdf), { path, uploaded: false })
  assert.equal(writes(root + path).length, 1)
  const updated = encodeCatalog({ items: [{ ...paper, notes: '来自 Windows', _changed: true }] })
  const result = await publishRemote(device, revision, updated)
  assert.deepEqual(files.get(root + result.backupPath), original)
  assert.equal(writes(index)[1].match, revision.etag)
  assert.deepEqual(files.get(index), updated)
  await assert.rejects(verifyRemote(storage, revision), { status: 412 })
  await assert.rejects(verifyRemote(storage, null), { status: 412 })
  await verifyRemote(storage, await loadRemote(storage))
})

test('split, incomplete, unversioned, damaged or non-catalog data can never be initialized as a new library', async t => {
  const { storage, files, writes } = await local(t)
  for (const name of [index + '.p0', root + '.citeora-sync/manifest.json', root + 'citeora.manifest.json']) {
    files.set(name, Buffer.from('old'))
    await assert.rejects(loadRemote(storage), /分片|旧版/)
    await assert.rejects(publishRemote(storage, null, original))
    files.delete(name)
  }
  files.set(index + '.idx', Buffer.from(JSON.stringify({ parts: 1, size: original.length })))
  files.set(index + '.p0', original)
  await assert.rejects(loadRemote(storage), /分片/)
  await assert.rejects(publishRemote(storage, null, original))
  files.clear()
  for (const bytes of [Buffer.alloc(0), Buffer.from('bad archive'), encodePdf(paper, pdf)]) {
    files.set(index, bytes)
    await assert.rejects(loadRemote(storage))
    await assert.rejects(publishRemote(storage, null, original))
    files.clear()
    await assert.rejects(publishRemote(storage, null, bytes))
  }
  const weak = { get: async () => ({ bytes: original, etag: 'W/"legacy"' }) }
  await assert.rejects(loadRemote(weak), /ETag/)
  assert.equal(writes(index).length, 0)
})

test('a server ignoring either creation or update preconditions cannot receive live files', async t => {
  for (const condition of ['if-match', 'if-none-match']) {
    const { storage, files, writes } = await local(t, ({ path, method, headers, files, res }) => {
      if (method === 'PUT' && headers[condition] && files.has(path)) {
        res.writeHead(204)
        res.end()
        return true
      }
    })
    await assert.rejects(publishRemote(storage, null, original), /If-Match|If-None-Match/)
    await assert.rejects(ensurePdf(storage, paper, pdf), /If-Match|If-None-Match/)
    assert.equal(writes(index).length, 0)
    assert.equal(writes(root + path).length, 0)
    assert.deepEqual([...files.keys()], [root + PROBE])
  }
})

test('concurrent first creation is conditional and never retried or rolled back', async t => {
  const { storage, files, writes } = await local(t, op => {
    if (op.path === index && op.method === 'PUT') op.files.set(index, rival)
  })
  await assert.rejects(publishRemote(storage, null, original), { status: 412 })
  assert.deepEqual(files.get(index), rival)
  assert.equal(writes(index).length, 1)
})

test('a changed catalog or a mismatched readback is never committed as successful', async t => {
  let tamper = false
  const { storage, files, writes } = await local(t, op => {
    if (op.path !== index) return
    if (op.method === 'PUT') tamper = true
    else if (tamper && op.method === 'GET') op.files.set(index, rival)
  })
  await assert.rejects(publishRemote(storage, null, original), /核对/)
  tamper = false
  const previous = await loadRemote(storage)
  files.delete(index)
  await assert.rejects(verifyRemote(storage, previous), { status: 412 })
  await assert.rejects(publishRemote(storage, previous, original), { status: 412 })
  assert.equal(writes(index).length, 1)
})

test('PDF digest, owner, body changes and an invalid replacement are detected without overwriting', async t => {
  const { storage, files, writes } = await local(t)
  await assert.rejects(ensurePdf(storage, paper, other), /本机 PDF/)
  await assert.rejects(downloadPdf(storage, paper), { code: 'DAV_PDF_MISSING' })
  const existing = encodePdf(paper, pdf)
  files.set(root + path, existing)
  assert.equal(zipPaths(second)[0], path)
  await assert.rejects(ensurePdf(storage, second, other), { code: 'DAV_PDF_CONFLICT' })
  await assert.rejects(downloadPdf(storage, second), { code: 'DAV_PDF_CONFLICT' })
  assert.deepEqual(files.get(root + path), existing)
  for (const bad of [encodePdf({ ...paper, doi: '10.1234/foreign' }, pdf), Buffer.from('bad ZIP')]) {
    files.set(root + path, bad)
    await assert.rejects(ensurePdf(storage, paper, pdf), { code: 'DAV_PDF_CONFLICT' })
    await assert.rejects(downloadPdf(storage, paper), { code: 'DAV_PDF_CONFLICT' })
    assert.deepEqual(files.get(root + path), bad)
  }
  assert.equal(writes(root + path).length, 0)
})

test('competing PDF creation is reusable only for an identical, verified attachment', async t => {
  for (const same of [true, false]) {
    const zip = same ? encodePdf(paper, pdf) : encodePdf(second, other)
    const { storage, files, writes } = await local(t, op => {
      if (op.path === root + path && op.method === 'PUT') op.files.set(op.path, zip)
    })
    if (same) assert.equal((await ensurePdf(storage, paper, pdf)).uploaded, false)
    else await assert.rejects(ensurePdf(storage, paper, pdf), { code: 'DAV_PDF_CONFLICT' })
    assert.deepEqual(files.get(root + path), zip)
    assert.equal(writes(root + path).length, 1)
  }
})

test('a protected original binds the item, filename, size, role and contents of every ZIP member', async t => {
  const { storage, files, requests } = await local(t)
  const members = [pdf, other].map((data, i) => ({
    id: i ? 'DD000002' : 'DD000001', fileName: i ? '附录.pdf' : '正文.pdf', fileSize: data.length,
    isPrimary: !i, sha256: sha(data)
  }))
  const parts = members.map(m => JSON.stringify([m.fileName, String(m.fileSize), String(m.isPrimary), m.sha256]))
  const proof = sha(pdf) + ':' + sha(JSON.stringify(parts.sort()))
  const archive = { kind: 'citeora-preserved-pdf-v1', itemKey: 'doi:10.1234/article', digest: sha(pdf), files: members }
  const name = 'attachments/preserved-' + sha(archive.itemKey + '\n' + proof) + '.zip'
  const item = { ...paper, _row: { ...paper._row, item: { ...paper._row.item, preservedPdfProof: proof } } }
  function add(supplement) {
    const zip = new AdmZip()
    zip.addFile('unpacked/library.jsonl', Buffer.from(JSON.stringify(archive) + '\n'))
    zip.addFile('unpacked/files/DD000001/正文.pdf', pdf)
    zip.addFile('unpacked/files/DD000002/附录.pdf', supplement)
    files.set(root + name, zip.toBuffer())
  }
  files.set(root + path, encodePdf(paper, pdf))
  await assert.rejects(downloadPdf(storage, item), { code: 'DAV_PDF_MISSING' })
  add(other)
  assert.deepEqual(await downloadPdf(storage, item), pdf)
  assert.deepEqual(await ensurePdf(storage, item, pdf), { path: name, uploaded: false })
  add(pdf)
  await assert.rejects(downloadPdf(storage, item), { code: 'DAV_PDF_CONFLICT' })
  await assert.rejects(ensurePdf(storage, item, pdf), { code: 'DAV_PDF_CONFLICT' })
  assert.ok(requests.every(r => r.method === 'GET'))
})
