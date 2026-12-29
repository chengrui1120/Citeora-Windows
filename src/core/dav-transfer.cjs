'use strict'

// Transfer only. The caller chooses which documents to merge, and commits its
// local changes only after publishing (or rechecking) the remote revision.
const { randomUUID } = require('node:crypto')
const { isStrongEtag, PROBE } = require('./compat-storage.cjs')
const { decodeCatalog } = require('./compat-catalog.cjs')
const { zipPaths, encodePdfParts, decodePdf, preservedPath, decodePreservedPdf } = require('./compat-pdf.cjs')
const { pdfHash } = require('./library.cjs')
const { publishReaders } = require('./reader-publish.cjs')

const INDEX = '.citeora-sync/library.citeora'
const INDEX_LIMIT = 256 * 1024 * 1024
const ZIP_LIMIT = 512 * 1024 * 1024
const MARKER = Buffer.from('Citeora WebDAV conditional write test\n')
const prepared = new WeakMap()

function failure(message, code, status) {
  const error = new Error(message)
  error.code = code
  if (status) error.status = status
  return error
}

function validateIndex(bytes) {
  const catalog = decodeCatalog(bytes)
  const { raw } = catalog
  if (raw.legacy || raw.extraFiles || raw.end.attachmentCount ||
      raw.end.missingPdfCount !== undefined || raw.header.pdfVersionFormat !== undefined ||
      ![undefined, 1].includes(raw.header.organizationVersion)) {
    throw Error('此文件不是可双向同步的鸿蒙文库索引，请先在鸿蒙版同步文库')
  }
  return catalog
}

async function loadRemote(storage, info) {
  const file = await storage.get(INDEX, INDEX_LIMIT)
  if (file === null) {
    await storage.checkVacant?.()
    return null
  }
  if (!isStrongEtag(file?.etag)) throw Error('云端文库缺少强 ETag 或仍为旧版分片，无法安全同步')
  const catalog = validateIndex(file.bytes)
  if (info) info.catalog = catalog
  return file
}

async function verifyRemote(storage, previous) {
  const current = await storage.get(INDEX, INDEX_LIMIT)
  if (current === null && previous === null) {
    await storage.checkVacant?.()
    return
  }
  if (!current || !previous || !isStrongEtag(previous.etag) ||
      current.etag !== previous.etag || !current.bytes.equals(previous.bytes)) {
    throw failure('云端文库已变化，请重新同步', 'DAV_VERSION_CONFLICT', 412)
  }
}

// Test creation and replacement on an inert file, never on a real attachment
// or catalog. A server may send an ETag yet ignore conditional requests.
async function checkConditions(storage) {
  await storage.init?.()
  const read = () => storage.get(PROBE, MARKER.length)
  let current = await read()
  if (!current) {
    try { await storage.put(PROBE, MARKER, '') }
    catch (error) { if (error.status !== 412) throw error }
    current = await read()
  }
  if (!current?.bytes.equals(MARKER) || !isStrongEtag(current.etag)) {
    throw Error('WebDAV 未返回有效的文件内容和强 ETag，无法安全同步')
  }
  const wrong = '"citeora-' + randomUUID() + '"'
  for (const condition of ['', wrong]) {
    try {
      await storage.put(PROBE, MARKER, condition)
    } catch (error) {
      if (error.status === 412) continue
      throw error
    }
    throw Error('WebDAV 未执行 ' + (condition ? 'If-Match' : 'If-None-Match') +
      ' 条件，已停止写入以保护云端资料')
  }
  const verified = await read()
  if (!verified?.bytes.equals(MARKER) || verified.etag !== current.etag) {
    throw Error('WebDAV 校验期间文件版本发生变化，请重新同步')
  }
}

function prepareCreates(storage) {
  // The WebDAV client is scoped to one sync. Share this probe across its PDFs.
  if (!prepared.has(storage)) {
    prepared.set(storage, checkConditions(storage).catch(error => {
      prepared.delete(storage)
      throw error
    }))
  }
  return prepared.get(storage)
}

async function publishRemote(storage, previous, bytes) {
  validateIndex(bytes)
  if (previous !== null) {
    validateIndex(previous?.bytes)
    return publishReaders(storage, previous, bytes)
  }
  const next = Buffer.from(bytes)
  await verifyRemote(storage, null)
  await prepareCreates(storage)
  await verifyRemote(storage, null)
  // A competing first sync must win atomically. Never retry a lost response.
  const written = await storage.put(INDEX, next, '')
  const current = await storage.get(INDEX, INDEX_LIMIT)
  if (!current?.bytes.equals(next) || !isStrongEtag(current.etag) || (written && written !== current.etag)) {
    throw Error('新建文库后无法核对内容或版本，请重新同步')
  }
  return { changed: true, etag: current.etag, backupPath: '' }
}

function requireDigest(item) {
  const digest = item.hash || item._row?.item?.activeDigest
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('缺少主 PDF 的校验信息，请先在鸿蒙版同步附件')
  return digest
}

function pdfConflict() {
  return failure('云端附件与文献的归属或内容不符，已保留原文件', 'DAV_PDF_CONFLICT')
}

async function downloadPdf(storage, item, info) {
  requireDigest(item)
  let invalid = false
  const preserved = item._row?.item?.preservedPdfProof
  const paths = preserved ? [preservedPath(item)] : zipPaths(item)
  // Older devices may still use the public (pre-origin) key. Every candidate
  // must pass both full citation/owner checks and the catalog's SHA-256.
  for (const path of paths) {
    const file = await storage.get(path, ZIP_LIMIT)
    if (!file) continue
    try {
      if (preserved) return decodePreservedPdf(item, file.bytes)
      const pdf = decodePdf(item, file.bytes)
      if (info) info.pdfName = pdf.pdfName
      return pdf.bytes
    }
    catch { invalid = true }
  }
  if (invalid) throw pdfConflict()
  throw failure('云端尚未找到主 PDF，请在鸿蒙版完成附件同步', 'DAV_PDF_MISSING', 404)
}

async function ensurePdf(storage, item, bytes) {
  const digest = requireDigest(item)
  if (pdfHash(bytes) !== digest) throw Error('本机 PDF 与文献记录不符，已停止上传')
  if (item._row?.item?.preservedPdfProof) {
    if (!(await downloadPdf(storage, item)).equals(bytes)) throw pdfConflict()
    return { path: preservedPath(item), uploaded: false }
  }
  const [path] = zipPaths(item)
  // HarmonyOS addresses a ZIP by citation, not by PDF content. An existing
  // package may also contain supplementary files. Never replace it in place.
  function reuse(file) {
    try {
      if (decodePdf(item, file.bytes).bytes.equals(bytes)) return { path, uploaded: false }
    } catch { /* Damaged archives are protected in exactly the same way. */ }
    throw pdfConflict()
  }
  const existing = await storage.get(path, ZIP_LIMIT)
  if (existing) return reuse(existing)
  await prepareCreates(storage)
  const parts = encodePdfParts(item, bytes)
  let written, zip
  try {
    if (storage.uploadPdf) {
      await storage.uploadPdf(path, parts)
      return { path, uploaded: true }
    }
    zip = Buffer.concat(parts)
    written = await storage.put(path, zip, '')
  } catch (error) {
    if (error.status !== 412) throw error
    const winner = await storage.get(path, ZIP_LIMIT)
    if (!winner) throw error
    return reuse(winner)
  }
  const current = await storage.get(path, ZIP_LIMIT)
  if (!current?.bytes.equals(zip) || (written && written !== current.etag)) {
    throw Error('云端 PDF 写入后校验失败，已停止同步文库')
  }
  return { path, uploaded: true }
}

module.exports = { loadRemote, verifyRemote, publishRemote, ensurePdf, downloadPdf }
