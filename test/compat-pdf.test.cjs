'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const AdmZip = require('adm-zip')
const { itemKey, zipPaths, encodePdf, decodePdf } = require('../src/core/compat-pdf.cjs')

const sha = data => createHash('sha256').update(data).digest('hex')
const address = key => 'attachments/' + sha(key).slice(0, 16) + '.zip'
const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
  '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n')
const digest = sha(pdf)
const origin = '0b24ad3e-b1fb-462e-90b3-4c2af85e20f4'
const other = 'faf5bd3d-2196-4c98-8e62-062c60b5c639'
const item = { id: 10, title: '  CAFE\u0301  test ', year: 2021, author: 'Wang, Émile',
  link: 'https://EXAMPLE.org/a', issue: '2', publication: 'J', dateAdded: 500 }
const baseKey = 'meta2:["café test","2021","wang, émile","https://EXAMPLE.org/a","j","","2","","",""]'

// Independent facsimile of a HarmonyOS single-item package with a wrapped
// root, CRLF, a supplement and a compressed UTF-8 primary attachment.
function fixture(change = () => {}) {
  const zip = new AdmZip()
  const files = [
    { attachment: { isPrimary: false, fileName: 'supplement.pdf' }, relativePath: 'files/00000021/supplement.pdf' },
    { attachment: { isPrimary: true, id: 'BA77CAFE', fileName: '论文.pdf', fileSize: pdf.length },
      sha256: digest, relativePath: 'files/BA77CAFE/论文.pdf' }
  ]
  const header = { recordType: 'header', kind: 'citeora-library', schemaVersion: 2 }
  const row = { recordType: 'item', origin, item: {
    sourceId: 88, item: { ...item, id: 88 }, attachments: files, activeDigest: digest
  }}
  const end = { recordType: 'end', itemCount: 1, attachmentCount: 2 }
  const lines = [header, row, end]
  zip.addFile('unpacked/', Buffer.alloc(0))
  zip.addFile('unpacked/' + files[0].relativePath, Buffer.from('supplement'))
  zip.addFile('unpacked/' + files[1].relativePath, pdf)
  change({ zip, row, main: files[1], end, lines })
  zip.addFile('unpacked/library.jsonl', Buffer.from('\ufeff' + lines.map(x => JSON.stringify(x)).join('\r\n') + '\r\n'))
  return zip.toBuffer()
}

test('DOI normalization, scoped identities and legacy read-only aliases', () => {
  const a = { doi: ' DOI: https://dx.doi.org/ 10.1234/AbC ' }
  assert.equal(itemKey(a), 'doi:10.1234/abc')
  assert.deepEqual(zipPaths(a), ['attachments/13df6ab9583debca.zip', address('doi:doi: https://dx.doi.org/ 10.1234/abc')])
  const b = { ...a, _row: { origin } }
  const scoped = 'doi2:' + JSON.stringify(['doi:10.1234/abc', origin])
  assert.equal(itemKey(b), scoped)
  assert.deepEqual(zipPaths(b), [address(scoped), address('doi:10.1234/abc')])
  assert.throws(() => itemKey({ ...item, _row: { origin: '../x' } }))
  assert.throws(() => itemKey({ ...item, _row: { artifactScoped: true } }))
  assert.throws(() => itemKey({ title: ' ' }))
})

test('full citation keys, previous subsets, mixed Unicode and sparse history', () => {
  assert.equal(itemKey(item), baseKey)
  const paths = zipPaths(item)
  assert.equal(paths[0], 'attachments/887c0e8d12bce6a4.zip')
  for (const key of ['meta2:["café test","2021","wang, émile",""]',
    'meta2:["cafe\u0301 test","2021","wang, émile","https://EXAMPLE.org/a"]',
    'meta2:["café test","2021","wang, e\u0301mile",""]',
    'meta2:["café test","2021","wang, émile","","j","","","","",""]',
    'meta:café test|2021|wang']) assert.ok(paths.includes(address(key)), key)
  assert.equal(paths.length, new Set(paths).size)
  const simple = { title: 'Issue', summary: 'Évalué', _row: {
    origin, aliases: [other], artifactHashes: [digest, '../escape'], artifactDerivedHashes: ['ab'.repeat(32)]
  }}
  assert.equal(itemKey(simple), 'meta2:["issue","0","","","journalArticle","évalué"]')
  const old = zipPaths(simple)
  assert.equal(old[0], 'attachments/5d2ebd0ca00685c9.zip')
  assert.ok(old.includes('attachments/' + digest.slice(0, 16) + '.zip'))
  assert.ok(old.includes('attachments/abababababababab.zip'))
  assert.ok(old.every(p => /^attachments\/[a-f0-9]{16}\.zip$/.test(p)))
  const scoped = { ...simple, _row: { ...simple._row, artifactScoped: true } }
  assert.equal(itemKey(scoped), itemKey(simple).slice(0, -1) + ',"origin:' + origin + '"]')
  assert.deepEqual(zipPaths(scoped).slice(0, 2), old.slice(1, 3))
  assert.throws(() => decodePdf(scoped, encodePdf({ ...simple, _row: undefined }, pdf)), /归属/)
  assert.deepEqual(decodePdf(scoped, encodePdf({ ...simple, summary: 'old', _row: { origin: other } }, pdf)).bytes, pdf)
})

test('publishing creates a single schema 2 item and never includes Windows-only fields', () => {
  const local = { ...item, hash: digest, pdfName: 'C:\\private\\论文.pdf', notes: 'SECRET',
    reader: { annotations: [{ text: 'SECRET2' }] }, aiHistory: ['SECRET3'], _row: { origin, item: { activeDigest: digest } } }
  const bytes = encodePdf(local, pdf)
  const zip = new AdmZip(bytes)
  const data = zip.readAsText('library.jsonl')
  assert.doesNotMatch(data, /SECRET|private|_row|aiHistory/)
  const [header, row, end] = data.trim().split('\n').map(JSON.parse)
  assert.equal(header.kind, 'citeora-library')
  assert.equal(header.schemaVersion, 2)
  assert.equal(row.recordType, 'item')
  assert.equal(row.origin, origin)
  assert.equal(row.item.item.filePath, '')
  assert.equal(row.item.activeDigest, digest)
  assert.equal(row.item.item.hasPrimaryAttachment, true)
  const [main] = row.item.attachments
  assert.equal(main.sha256, digest)
  assert.equal(main.attachment.fileSize, pdf.length)
  assert.equal(main.attachment.isPrimary, true)
  assert.match(main.relativePath, /^files\/[A-F0-9]{8}\/论文\.pdf$/)
  assert.deepEqual(zip.readFile(main.relativePath), pdf)
  assert.deepEqual(end, { recordType: 'end', itemCount: 1, attachmentCount: 1 })
  assert.deepEqual(decodePdf(local, bytes), { bytes: pdf, pdfName: '论文.pdf' })
  assert.throws(() => encodePdf({ ...local, hash: '0'.repeat(64) }, pdf), /校验/)
  assert.throws(() => encodePdf(item, Buffer.alloc(200)), /PDF/)
})

test('imports a wrapped original ZIP, old unmarked primary and schema 1', () => {
  const local = { ...item, _row: { origin }, hash: digest }
  assert.deepEqual(decodePdf(local, fixture()), { bytes: pdf, pdfName: '论文.pdf' })
  const old = fixture(({ row, main }) => {
    delete row.origin
    delete main.attachment.isPrimary
    delete row.item.activeDigest
    delete main.sha256
  })
  assert.deepEqual(decodePdf(item, old).bytes, pdf)
  const legacy = new AdmZip()
  legacy.addFile('library.json', Buffer.from(JSON.stringify({ kind: 'citeora-library', schemaVersion: 1,
    items: [{ item, attachments: [{ attachment: { fileName: '文献.pdf' }, relativePath: 'files/a.pdf' }] }]
  })))
  legacy.addFile('files/a.pdf', pdf)
  assert.deepEqual(decodePdf(item, legacy.toBuffer()), { bytes: pdf, pdfName: '文献.pdf' })
})

test('different owners, author lists and conflicting issue metadata never match a path hint', () => {
  const bytes = fixture()
  const local = { ...item, hash: digest, _row: { origin } }
  for (const change of [{ author: 'Wang, Emily' }, { issue: '3' }, { link: 'https://wrong.test' },
    { title: 'Unrelated' }, { doi: '10.0/different' }, { _row: { origin: other } }]) {
    assert.throws(() => decodePdf({ ...local, ...change }, bytes), /归属/)
  }
  const missing = fixture(({ row }) => { delete row.item.item.issue })
  assert.deepEqual(decodePdf(local, missing).bytes, pdf)
  const anonymous = fixture(({ row }) => { delete row.origin })
  assert.throws(() => decodePdf({ ...local, dateAdded: 501 }, anonymous), /归属/)
  assert.throws(() => decodePdf({ ...local, _row: { origin, artifactCollision: true } }, anonymous), /归属/)
  assert.throws(() => decodePdf(local, fixture(({ row }) => { row.origin = other; row.aliases = [origin] })), /归属/)
})

test('scoped DOI allows a pre-split package only with a known matching primary digest', () => {
  const a = { ...item, doi: '10.5555/abc', hash: digest }
  const b = { ...a, _row: { origin } }
  const bytes = encodePdf(a, pdf)
  assert.deepEqual(decodePdf(b, bytes).bytes, pdf)
  assert.throws(() => decodePdf({ ...b, hash: '' }, bytes), /归属/)
  const scoped = encodePdf(b, pdf)
  assert.throws(() => decodePdf(a, scoped), /归属/)
  assert.throws(() => decodePdf({ ...a, _row: { origin: other } }, scoped), /归属/)
  assert.throws(() => decodePdf({ ...b, doi: '10.5555/xyz' }, scoped), /归属/)
})

test('rejects unsafe paths, inconsistent sizes, mismatched digests and ambiguous packages', () => {
  const local = { ...item, hash: digest, _row: { origin } }
  for (const change of [
    ({ main }) => { main.relativePath = 'files/../outside.pdf' },
    ({ main }) => { main.relativePath = 'C:\\outside.pdf' },
    ({ main }) => { main.relativePath = 'files/BA77CAFE/missing.pdf' },
    ({ main }) => { main.sha256 = '0'.repeat(64) },
    ({ main }) => { main.attachment.fileSize++ },
    ({ main }) => { main.attachment.itemId = 999 },
    ({ row }) => { row.item.activeDigest = 'a'.repeat(64) },
    ({ row }) => { row.item.attachments[0].attachment.isPrimary = true },
    ({ main }) => { main.attachment.isPrimary = false },
    ({ end }) => { end.attachmentCount++ },
    ({ lines, row }) => { lines.splice(1, 0, row) },
    ({ zip }) => { zip.addFile('other/library.jsonl', pdf) },
    ({ zip }) => { zip.addFile('unpacked/files/ba77cafe/论文.PDF', pdf) },
    ({ zip }) => { zip.addFile('unpacked/files/BA77CAFE/论文.pdf', Buffer.alloc(pdf.length)) }
  ]) assert.throws(() => decodePdf(local, fixture(change)))
  assert.throws(() => decodePdf({ ...local, _row: { origin, item: { activeDigest: '0'.repeat(64) } } }, fixture()), /校验/)
  assert.throws(() => decodePdf(local, Buffer.from('not a zip')))
})
