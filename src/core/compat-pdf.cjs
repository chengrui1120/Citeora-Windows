'use strict'

// The HarmonyOS attachment address is a hash of a *citation key*. It is not
// the PDF hash, and the shortened address alone never proves ownership.
const { createHash } = require('node:crypto')
const { crc32 } = require('node:zlib')
const { win32 } = require('node:path')
const AdmZip = require('adm-zip')
const { pdfHash } = require('./library.cjs')

const MIB = 1024 * 1024
const KIND = 'citeora-library'
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const SHA = /^[a-f0-9]{64}$/
const CITATION = ['publication', 'volume', 'issue', 'pages', 'publisher', 'conference']
const str = x => typeof x === 'string' || typeof x === 'number' ? String(x) : ''
const text = x => str(x).trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase().normalize('NFC')
const doi = x => str(x).trim().toLowerCase().replace(/^doi:\s*/, '').replace(/^https?:\/\/(dx\.)?doi\.org\/\s*/, '').trim()
const sparse = item => !str(item.author).trim() && !item.year
const meta = fields => 'meta2:' + JSON.stringify(fields)
const hash = key => createHash('sha256').update(key, 'utf8').digest('hex')
const uint = n => Number.isSafeInteger(n) && n > 0 ? n : 0

function publicKey(item) {
  const value = doi(item.doi)
  if (value) return 'doi:' + value
  const fields = [text(item.title), String(item.year ?? 0), text(item.author), str(item.link).trim()]
  if (!fields[0]) throw Error('PDF 缺少文献标识')
  const parts = CITATION.map(k => text(item[k]))
  if (parts.some(Boolean)) fields.push(...parts)
  if (sparse(item)) fields.push(item.itemType ?? 'journalArticle', text(item.summary))
  return meta(fields)
}

function owner(row) {
  const origin = row?.origin ?? ''
  if (origin !== '' && (typeof origin !== 'string' || !UUID.test(origin))) throw Error('PDF 文献来源标识无效')
  return origin
}

function bindings(row) {
  const origin = owner(row)
  if (!origin) return []
  const aliases = Array.isArray(row.aliases) && row.aliases.length <= 64 ? row.aliases : []
  return [...new Set([origin, ...aliases.filter(x => typeof x === 'string' && UUID.test(x))])]
}

function scoped(key, origin) {
  return key.startsWith('doi:') ? 'doi2:' + JSON.stringify([key, origin])
    : meta([...JSON.parse(key.slice(6)), 'origin:' + origin])
}

function itemKey(item) {
  const key = publicKey(item)
  const origin = owner(item._row)
  if (item._row?.artifactScoped && !origin) throw Error('PDF 缺少独立文献来源标识')
  return origin && (key.startsWith('doi:') || item._row.artifactScoped) ? scoped(key, origin) : key
}

// Legacy writers hashed raw, sometimes mixed NFC/NFD strings. Enumerate all
// combinations for up to six decomposable characters and bound longer names.
function spellings(value) {
  const nfc = value.normalize('NFC')
  const positions = []
  let offset = 0
  for (const c of nfc) {
    if (c !== c.normalize('NFD')) positions.push(offset)
    offset += c.length
  }
  const variants = new Set([nfc])
  for (let j = 0; j < positions.length && variants.size < 32; j++) {
    const pos = positions[j % 2 === 0 ? j / 2 : positions.length - Math.ceil(j / 2)]
    const c = String.fromCodePoint(nfc.codePointAt(pos))
    const left = nfc.slice(0, pos), right = nfc.slice(pos + c.length)
    variants.add(left + c.normalize('NFD') + right)
    variants.add(left.normalize('NFD') + c + right.normalize('NFD'))
  }
  const bits = positions.length <= 6 ? positions.length : 5
  for (let mask = 1; mask < (1 << bits); mask++) {
    let result = nfc
    for (let k = bits - 1; k >= 0; k--) if (mask & (1 << k)) {
      const pos = positions[k], c = String.fromCodePoint(nfc.codePointAt(pos))
      result = result.slice(0, pos) + c.normalize('NFD') + result.slice(pos + c.length)
    }
    variants.add(result)
  }
  return [...variants]
}

function legacyKeys(item, key) {
  if (key.startsWith('doi:')) {
    const prior = str(item.doi).trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    return prior ? ['doi:' + prior] : []
  }
  const fields = JSON.parse(key.slice(6))
  const [title, year, author, url] = fields
  const addresses = new Set()
  const add = parts => {
    addresses.add(meta(parts))
    if (parts[3]) {
      const withoutUrl = parts.slice()
      withoutUrl[3] = ''
      addresses.add(meta(withoutUrl))
    }
  }
  if (fields.length > 4) add(fields.slice(0, 4))
  if (fields.length === 12) add(fields.slice(0, 10))
  add(fields)
  const old = (name, writer) => {
    add([name, year, writer, url])
    addresses.add('meta:' + name + '|' + year + '|' + writer.split(',')[0])
  }
  old(title, author)
  // Avoid multiplying oversized metadata from a remote catalog.
  if (key.length > 16384) return [...addresses]
  const raw = v => str(v).trim().toLowerCase().replace(/\s+/g, ' ')
  old(raw(item.title), raw(item.author))
  old(title.normalize('NFD'), author.normalize('NFD'))
  old(title, author.normalize('NFD'))
  old(title.normalize('NFD'), author)
  const titles = spellings(title), authors = spellings(author)
  let remaining = 64
  for (let n = 1; n < titles.length + authors.length - 1 && remaining; n++) {
    for (let j = 0; j <= n && remaining; j++) {
      if (j < titles.length && n - j < authors.length) {
        old(titles[j], authors[n - j])
        remaining--
      }
    }
  }
  // A later edit may have supplied any subset of the six citation fields.
  if (fields.length === 10) {
    const present = [4, 5, 6, 7, 8, 9].filter(i => fields[i])
    for (let mask = 1; mask < (1 << present.length) - 1; mask++) {
      const prior = fields.slice()
      present.forEach((i, n) => { if (!(mask & (1 << n))) prior[i] = '' })
      add(prior)
    }
  }
  return [...addresses].slice(0, fields.length === 10 ? 320 : fields.length > 4 ? 256 : 192)
}

function zipPaths(item) {
  const key = itemKey(item), base = publicKey(item)
  const paths = new Set()
  const add = digest => paths.add('attachments/' + digest.slice(0, 16) + '.zip')
  add(hash(key)) // Only this first address may be used for publishing.
  if (base.startsWith('meta2:')) {
    for (const origin of bindings(item._row)) add(hash(scoped(base, origin)))
    if (sparse(item)) {
      for (const [field, limit] of [
        ['artifactPublicHashes', 32], ['artifactHashes', 16],
        ['artifactExtraHashes', 16], ['artifactDerivedHashes', 32]
      ]) {
        const hints = item._row?.[field]
        if (Array.isArray(hints) && hints.length <= limit) {
          for (const hint of hints) if (typeof hint === 'string' && SHA.test(hint)) add(hint)
        }
      }
    }
  }
  if (key !== base) add(hash(base))
  else for (const alias of legacyKeys(item, base)) add(hash(alias))
  return [...paths]
}

function pdfName(value) {
  const name = win32.basename(str(value)).trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
  if (!/^[\s\S]+\.pdf$/i.test(name) || Buffer.byteLength(name) > 240 ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return 'original.pdf'
  return name
}

function verifyPdf(item, bytes, ...digests) {
  const actual = pdfHash(bytes)
  if (bytes.length <= 100) throw Error('PDF 文件不完整')
  for (const value of [item.hash, item._row?.item?.activeDigest, ...digests]) {
    if (value != null && value !== '' && (typeof value !== 'string' || value.toLowerCase() !== actual)) {
      throw Error('PDF 校验失败，内容与文献记录不一致')
    }
  }
  return actual
}

function encodePdfParts(item, bytes) {
  const sha256 = verifyPdf(item, bytes)
  const id = uint(item.id) || 1, key = sha256.slice(0, 8).toUpperCase()
  const fileName = pdfName(item.pdfName)
  const exportedAt = Date.now()
  // Only bibliographic fields belong in this transport. Local paths, AI
  // conversations, reading history and notes must not leak into a public ZIP.
  const data = { id, year: uint(item.year), filePath: '', fileType: 'pdf', hasPrimaryAttachment: true,
    dateAdded: uint(item.dateAdded), dateModified: uint(item.dateModified) }
  for (const field of ['title', 'author', 'itemType', 'doi', 'bibKey', 'keywords', 'summary',
    'place', 'edition', 'accessDate', 'link', ...CITATION]) data[field] = str(item[field])
  data.itemType ||= 'journalArticle'
  if (itemKey({ ...data, _row: item._row }) !== itemKey(item)) throw Error('无法保持原版 PDF 文献标识')
  const relativePath = 'files/' + key + '/' + fileName
  const attachment = {
    id: key, itemId: id, fileName, relativePath: 'Storage/' + key + '/' + fileName,
    fileSize: bytes.length, mimeType: 'application/pdf', isPrimary: true, createdTime: data.dateAdded || exportedAt
  }
  const row = {
    recordType: 'item', origin: owner(item._row) || undefined,
    item: {
      sourceId: id, item: data, collectionIds: [], tags: [], notes: [], annotationsJson: '[]',
      annotationsModifiedTime: 0, readingState: null, activeDigest: sha256,
      // Manual sync calls stagePdfVersions only with an explicit version.
      // Its digest binds the pending reader data already in the catalog.
      pdfVersions: [{ archive: false, digest: sha256, marks: null, reading: null }],
      attachments: [{ attachment, relativePath, sha256 }]
    }
  }
  const records = [
    { recordType: 'header', kind: KIND, schemaVersion: 2, exportedAt },
    row, { recordType: 'end', itemCount: 1, attachmentCount: 1 }
  ]
  const json = Buffer.from(records.map(x => JSON.stringify(x)).join('\n') + '\n')
  if (json.length > 16 * MIB) throw Error('PDF 文献信息过大')
  const zip = new AdmZip()
  const metadata = zip.addFile('library.jsonl', json)
  const pdf = zip.addFile(relativePath, bytes)
  pdf.header.method = 0
  pdf.header.compressedSize = bytes.length
  // adm-zip normally copies a stored member to a new buffer and then into a
  // second, contiguous ZIP. Keep the original PDF as a separate body segment.
  const packed = metadata.getCompressedData()
  metadata.header.offset = 0
  const head = metadata.packLocalHeader()
  pdf.header.offset = head.length + packed.length
  const fileHead = pdf.packLocalHeader()
  const directory = Buffer.concat([metadata.packCentralHeader(), pdf.packCentralHeader()])
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(2, 8)
  end.writeUInt16LE(2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(pdf.header.offset + fileHead.length + bytes.length, 16)
  return [head, packed, fileHead, bytes, directory, end]
}

function encodePdf(item, bytes) {
  return Buffer.concat(encodePdfParts(item, bytes))
}

function checkPath(value) {
  if (typeof value !== 'string' || value.length > 1500 || /[\\:\x00-\x1f]/.test(value) ||
      value.split('/').some(p => !p || p === '.' || p === '..')) throw Error('PDF 附件路径无效')
  return value
}

function readRecord(name, data) {
  const content = new TextDecoder('utf-8', {fatal: true}).decode(data)
  if (name.endsWith('.json')) {
    const old = JSON.parse(content)
    if (old?.kind === KIND && old.schemaVersion === 1 && Array.isArray(old.items) && old.items.length === 1) {
      return { item: old.items[0] }
    }
  } else {
    const lines = content.trim().split(/\r?\n/, 4)
    if (lines.length === 3) {
      const [header, row, end] = lines.map(line => JSON.parse(line))
      if (header?.recordType === 'header' && header.kind === KIND && header.schemaVersion === 2 &&
          row?.recordType === 'item' && end?.recordType === 'end' && end.itemCount === 1 &&
          end.attachmentCount > 0 && end.attachmentCount === row.item?.attachments?.length) return row
    }
  }
  throw Error('PDF 附件包清单不完整或包含多篇文献')
}

function openZip(bytes, parse = readRecord) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 512 * MIB) throw Error('PDF 附件包无效或过大')
  const zip = new AdmZip(bytes)
  if (zip.getEntryCount() > 4096) throw Error('PDF 附件包文件过多')
  const entries = new Map(), names = new Set()
  let manifest, total = 0
  for (const entry of zip.getEntries()) {
    const name = checkPath(entry.entryName.replace(/\/$/, ''))
    const key = name.normalize('NFC').toLowerCase()
    if (names.has(key)) throw Error('PDF 附件包存在重名文件')
    names.add(key)
    const { size, compressedSize, method, encrypted } = entry.header
    total += size
    if ((entry.attr >>> 16 & 0xf000) === 0xa000 || encrypted || ![0, 8].includes(method) ||
        !Number.isSafeInteger(size) || size < 0 || total > 512 * MIB ||
        (method === 0 && compressedSize !== size)) throw Error('PDF 附件包文件无效或过大')
    if (entry.isDirectory) continue
    if (/(^|\/)library\.jsonl?$/.test(name)) {
      if (manifest || name.split('/').length > 4) throw Error('PDF 附件包清单路径无效或重复')
      manifest = name
    }
    entries.set(name, entry)
  }
  if (!manifest) throw Error('缺少 PDF 附件包清单')
  function read(name, max) {
    const entry = entries.get(name)
    if (!entry || !entry.header.size || entry.header.size > max) throw Error('附件包文件缺失或过大')
    // Uncompressed PDFs are already a contiguous slice of the received ZIP.
    // Verify their CRC directly, including the local header when it has one.
    const h = entry.header
    const raw = h.method === 0 ? entry.getCompressedData() : entry.getData()
    if (raw.length !== h.size) throw Error('附件包文件大小不符')
    if (h.method === 0 && (crc32(raw) !== h.crc ||
        (!h.flags_desc && !h.localHeader.flags_desc && h.localHeader.crc !== h.crc))) {
      throw Error('附件包文件校验失败')
    }
    return raw
  }
  const root = manifest.slice(0, manifest.lastIndexOf('/') + 1)
  return {
    row: parse(manifest, read(manifest, 16 * MIB)),
    memberCount: entries.size,
    pdf: name => read(root + name, 256 * MIB)
  }
}

// HarmonyOS stores a separately protected original under a proof-bound key.
// Its single JSON object is not a regular library.jsonl. This path may only
// be read; the normal attachment package cannot reproduce an original receipt.
function preservedPath(item) {
  const proof = item._row?.item?.preservedPdfProof
  if (typeof proof !== 'string' || !/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(proof) ||
      !proof.startsWith(item.hash + ':')) throw Error('历史附件的校验信息无效')
  return 'attachments/preserved-' + hash(itemKey(item) + '\n' + proof) + '.zip'
}

function decodePreservedPdf(item, bytes) {
  const invalid = '历史附件的内容或归属无法核对'
  const pkg = openZip(bytes, (manifest, content) => {
    if (!/^(?:unpacked\/)?library\.jsonl$/.test(manifest)) throw Error(invalid)
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content))
  })
  const copy = pkg.row
  if (copy?.kind !== 'citeora-preserved-pdf-v1' || copy.itemKey !== itemKey(item) ||
      copy.digest !== item.hash || !Array.isArray(copy.files) ||
      copy.files.length + 1 !== pkg.memberCount) throw Error(invalid)
  const ids = new Set(), names = new Set(), parts = []
  let primary
  for (const file of copy.files) {
    const { id, fileName, fileSize, isPrimary, sha256 } = file || {}
    if (typeof id !== 'string' || !/^[a-f0-9]{8}$/i.test(id) || ids.has(id.toLowerCase()) ||
        typeof fileName !== 'string' || !fileName || fileName !== fileName.trim() ||
        /[\\/:*?"<>|]/.test(fileName) || names.has(fileName.toLowerCase()) ||
        typeof isPrimary !== 'boolean' || (isPrimary && primary) ||
        !Number.isSafeInteger(fileSize) || fileSize <= 100) throw Error(invalid)
    ids.add(id.toLowerCase())
    names.add(fileName.toLowerCase())
    const data = pkg.pdf(checkPath('files/' + id + '/' + fileName))
    if (data.length !== fileSize || hash(data) !== sha256) throw Error(invalid)
    parts.push(JSON.stringify([fileName, String(fileSize), String(isPrimary), sha256]))
    if (isPrimary) primary = data
  }
  const proof = copy.digest + ':' + hash(JSON.stringify(parts.sort()))
  if (!primary || proof !== item._row?.item?.preservedPdfProof) throw Error(invalid)
  verifyPdf(item, primary, copy.digest)
  return primary
}

// Candidate addresses can overlap for unrelated papers. Compare the full
// owner and citation before accepting bytes. Only catalog aliases are trusted.
function matches(item, row, main) {
  const source = row.item.item, origin = owner(row), expected = owner(item._row)
  const key = publicKey(item)
  if (item._row?.artifactScoped && !expected) return false
  const same = key === publicKey(source)
  if (key.startsWith('doi:')) {
    if (!same) return false
    if (origin) return origin === expected
    if (!expected) return true
    // A pre-split ZIP is safe for a scoped DOI only with an independently
    // known digest, exactly one explicitly primary file and matching bytes.
    return row.item.attachments.length === 1 && main.attachment.isPrimary === true &&
      !!main.sha256 && main.sha256 === (item.hash || item._row?.item?.activeDigest)
  }
  if (doi(source.doi)) return false
  const bound = !!origin && bindings(item._row).includes(origin)
  if (origin && expected && !bound) return false
  if (!bound && (item._row?.artifactScoped || item._row?.artifactCollision || item._row?.artifactContested)) return false
  if (!origin) {
    if ((source.itemType ?? 'journalArticle') !== (item.itemType ?? 'journalArticle')) return false
    const sameDate = source.dateAdded > 0 && source.dateAdded === item.dateAdded
    if (source.dateAdded > 0 && item.dateAdded > 0 && !sameDate) return false
    const edited = text(source.keywords) !== text(item.keywords) || text(source.summary) !== text(item.summary)
    if (edited && !(same && sameDate && source.dateModified > 0 && source.dateModified < item.dateModified)) return false
  }
  if (same) return true
  if (bound && sparse(source) && sparse(item)) {
    return text(source.title) === text(item.title) && str(source.link).trim() === str(item.link).trim()
  }
  // Fill omissions of older four-field records, never conflicting fields.
  // This stateless codec needs a known origin or PDF digest to resolve them.
  if (sparse(source) || (!bound && !item.hash && !item._row?.item?.activeDigest) ||
      ((!text(source.author) || !source.year) && !str(source.link).trim())) return false
  const enriched = { ...source }
  for (const k of ['link', ...CITATION]) if (!str(enriched[k]).trim()) enriched[k] = item[k]
  return publicKey(enriched) === key
}

function decodePdf(item, zipBytes) {
  const pkg = openZip(zipBytes)
  const row = pkg.row, files = row?.item?.attachments
  if (!row?.item?.item || !Array.isArray(files) || !files.length) throw Error('PDF 附件包没有文献记录')
  const seen = new Set()
  const sourceId = uint(row.item.sourceId) || uint(row.item.item.id)
  for (const file of files) {
    const path = checkPath(file?.relativePath)
    const key = path.normalize('NFC').toLowerCase()
    if (!/^files\/(?:[^/]+\/)?[^/]+$/.test(path) || seen.has(key)) throw Error('PDF 附件路径无效或重复')
    const attachment = file.attachment
    if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment) ||
        (sourceId && uint(attachment.itemId) && sourceId !== attachment.itemId)) throw Error('PDF 附件归属无效')
    seen.add(key)
  }
  const primary = files.filter(f => f.attachment.isPrimary === true)
  const main = primary[0] || files.find(f => f.attachment.isPrimary === undefined)
  if (!main || primary.length > 1) throw Error('PDF 附件包没有唯一主文件')
  if (!matches(item, row, main)) throw Error('PDF 附件包归属与文献不符')
  const bytes = pkg.pdf(main.relativePath)
  const { fileSize, fileName } = main.attachment
  if (fileSize != null && fileSize !== 0 && fileSize !== bytes.length) throw Error('PDF 大小与文献记录不一致')
  verifyPdf(item, bytes, row.item.activeDigest, main.sha256)
  return { bytes, pdfName: pdfName(fileName || main.relativePath) }
}

module.exports = { itemKey, zipPaths, encodePdf, encodePdfParts, decodePdf, preservedPath, decodePreservedPdf }
