'use strict'

const { createHash, randomUUID } = require('node:crypto')
const { isStrongEtag } = require('./compat-storage.cjs')

const ARCHIVE = '.citeora-sync/library.citeora'
const MAX_BYTES = 256 * 1024 * 1024

function failure(message, status, backupPath) {
  if (Number.isInteger(status)) message += '（HTTP ' + status + '）'
  if (backupPath) message += '。原版备份位于 ' + backupPath
  const error = new Error(message)
  if (Number.isInteger(status)) error.status = status
  if (backupPath) error.backupPath = backupPath
  return error
}

function sameBytes(resource, expected) {
  return Buffer.isBuffer(resource?.bytes) && resource.bytes.equals(expected)
}

async function verifyOriginal(storage, bytes, etag, backupPath) {
  const current = await storage.get(ARCHIVE, MAX_BYTES)
  if (!sameBytes(current, bytes) || current.etag !== etag) {
    throw failure('云端文库已变化或被移除，已停止写入，请重新同步', 412, backupPath)
  }
}

async function protectOriginal(storage, path, bytes) {
  let backup = await storage.get(path, MAX_BYTES)
  if (!backup) {
    await storage.initBackups?.()
    try {
      // Creation is conditional (If-None-Match: *), including when another
      // writer prepared the same content-addressed backup during MKCOL.
      await storage.put(path, bytes, '')
    } catch (error) {
      if (error.status !== 412) throw error
    }
    backup = await storage.get(path, MAX_BYTES)
  }
  if (!sameBytes(backup, bytes) || !isStrongEtag(backup.etag)) {
    throw failure('原文库备份内容或强 ETag 校验失败，未替换云端文库')
  }

  // A noncompliant server might ignore If-Match. Test only the backup with
  // its identical bytes, so even a successful probe preserves the original.
  let mismatch
  do { mismatch = '"citeora-check-' + randomUUID() + '"' } while (mismatch === backup.etag)
  let rejected = false
  try {
    await storage.put(path, bytes, mismatch)
  } catch (error) {
    if (error.status !== 412) throw failure('无法确认 WebDAV 执行 If-Match 条件，未替换云端文库', error.status)
    rejected = true
  }
  if (!rejected) throw failure('WebDAV 未拒绝错误的 If-Match 条件，已停止写入以保护云端文库')
  const verified = await storage.get(path, MAX_BYTES)
  if (!sameBytes(verified, bytes) || verified.etag !== backup.etag) {
    throw failure('校验期间原文库备份发生变化，未替换云端文库')
  }
}

// Publish a caller-validated replacement for the existing single-object
// HarmonyOS archive. Split archives have no canonical ETag and stay read-only.
async function publishReaders(storage, previous, nextBytes) {
  if (typeof storage?.get !== 'function' || typeof storage.put !== 'function') {
    throw failure('需要支持条件写入的 WebDAV 文库')
  }
  const etag = previous?.etag
  if (!isStrongEtag(etag)) throw failure('原文库缺少强 ETag，无法安全写入。旧版分片文库仅支持读取')
  for (const bytes of [previous.bytes, nextBytes]) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) {
      throw failure('文库内容无效或超过 256 MiB，已停止写入')
    }
  }
  // Freeze the input snapshots before the first network round trip.
  const before = Buffer.from(previous.bytes)
  const next = Buffer.from(nextBytes)
  await verifyOriginal(storage, before, etag)
  if (before.equals(next)) return { changed: false, etag, backupPath: '' }

  const digest = createHash('sha256').update(before).digest('hex')
  const backupPath = '.citeora-sync/windows-backups/' + digest + '.citeora'
  await protectOriginal(storage, backupPath, before)
  await verifyOriginal(storage, before, etag, backupPath)

  // This is the only write to the live library. On an ambiguous network
  // result or concurrent edit, never retry, restore, or force an overwrite.
  let written
  try {
    written = await storage.put(ARCHIVE, next, etag)
  } catch (error) {
    if (error.status === 412) throw failure('云端文库版本冲突，未覆盖其他设备的修改，请重新同步', 412, backupPath)
    throw failure('无法确认云端文库写入结果，请重新读取并核对，未自动重试', error.status, backupPath)
  }
  let current
  try {
    current = await storage.get(ARCHIVE, MAX_BYTES)
  } catch (error) {
    throw failure('写入后无法读回云端文库，请重新读取并核对，未自动回滚', error.status, backupPath)
  }
  // PUT may omit ETag. Require a fresh strong validator from GET regardless.
  if (!sameBytes(current, next) || !isStrongEtag(current.etag) ||
      current.etag === etag || (written && written !== current.etag)) {
    throw failure('写入后云端文库的内容或版本校验失败，请重新同步核对，未自动回滚', undefined, backupPath)
  }
  return { changed: true, etag: current.etag, backupPath }
}

module.exports = { publishReaders }
