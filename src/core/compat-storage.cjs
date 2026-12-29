'use strict'

const { createStorage } = require('./cloud-storage.cjs')

const CONTROL = '.citeora-sync/'
const ARCHIVE = CONTROL + 'library.citeora'
const MANIFEST = CONTROL + 'manifest.json'
const PROBE = CONTROL + 'windows-backups/conditions.txt'
const BACKUP = /^\.citeora-sync\/windows-backups\/[a-f0-9]{64}\.citeora$/
const ATTACHMENT = /^attachments\/[A-Za-z0-9_-]{1,128}\.zip$/
const INDEX_LIMIT = 64 * 1024
const PART_LIMIT = 32 * 1024 * 1024
const SPLIT_READ_ONLY = '旧版 WebDAV 分片仅支持读取。请先使用鸿蒙版完成合并，再同步到此位置。'

class CompatError extends Error {
  constructor(message, status) {
    super(message)
    if (status) this.status = status
  }
}
function check(value, message) {
  if (!value) throw new CompatError(message)
}
function strong(value) {
  return typeof value === 'string' && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value)
}
function verifyPath(path) {
  check(typeof path === 'string' && (path === ARCHIVE || path === MANIFEST || path === PROBE || BACKUP.test(path) ||
    (ATTACHMENT.test(path) && !/\/(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(path))),
  '不允许读写此 WebDAV 文库路径')
}
function statusError(status) {
  if (status === 412) return 'WebDAV 版本冲突（HTTP 412），云端内容已变化，请重新同步'
  if (status >= 300 && status < 400) return '已阻止 WebDAV 重定向，请填写最终服务地址'
  if (status === 401 || status === 403) return 'WebDAV 验证失败，请检查账号、应用专用密码与目录权限'
  if (status === 429) return 'WebDAV 请求次数过多，请稍后重试'
  if (status === 507) return 'WebDAV 可用空间不足'
  return 'WebDAV 兼容传输失败（HTTP ' + status + '）'
}

// Stream each PDF and the ZIP headers without making fetch clone a large
// Buffer or advertising chunked transfer to servers requiring Content-Length.
async function * chunksOf(parts) {
  for (const part of parts) {
    for (let start = 0; start < part.length; start += 65536) yield part.subarray(start, start + 65536)
  }
}

function createCompatStorage({ server, user = '', password = '', remoteDir = '' }) {
  // Only reuse the existing transport's validation and read-only PROPFIND.
  // Its init, put and Windows-specific namespace are deliberately never used.
  const probeAt = (address, folder = '') => createStorage({
    type: 'webdav', server: address, user, password, remoteDir: folder
  })
  const baseProbe = probeAt(server, remoteDir)
  const base = new URL(server.trim())
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const segments = remoteDir.trim().split('/').filter(Boolean).map(encodeURIComponent)
  const root = base.href + segments.map(segment => segment + '/').join('')
  const headers = { 'Accept-Encoding': 'identity', 'User-Agent': 'Citeora/1.0 (Windows)' }
  if (user || password) headers.Authorization = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  const splitSources = new Set()

  async function request(method, url, accepted, { body, extra, maxBytes, headersOnly, compare } = {}) {
    const signal = AbortSignal.timeout(method === 'MKCOL' ? 30000 : 600000)
    try {
      const response = await fetch(url, {
        method, body, signal, ...(Array.isArray(body) ? { body: chunksOf(body), duplex: 'half' } : {}),
        headers: { ...headers, ...extra },
        redirect: 'manual', credentials: 'omit', cache: 'no-store'
      })
      const { status } = response
      const validator = response.headers.get('etag')
      const etag = strong(validator) ? validator : ''
      if (method !== 'GET' || status !== 200 || headersOnly) {
        await response.body?.cancel()
        if (!accepted.includes(status)) throw new CompatError(statusError(status), status)
        return status === 404 ? null : { status, etag }
      }
      const tooLarge = '云端文件超过本次允许的大小，已停止传输'
      const advertised = response.headers.get('content-length')
      const size = advertised === null ? null : Number(advertised)
      if (size !== null && (!Number.isSafeInteger(size) || size < 0 || size > maxBytes)) {
        await response.body?.cancel()
        throw new CompatError(tooLarge)
      }
      const identity = !response.headers.get('content-encoding') || response.headers.get('content-encoding') === 'identity'
      // Fill the sole destination directly where the transport size is
      // known. The incremental bounds check also covers chunked responses.
      const buffer = !compare && size !== null && identity ? Buffer.allocUnsafe(size) : null
      let length = 0, part = 0, offset = 0
      // A chunked response has no usable final size. A resizable buffer
      // commits pages as data arrives and avoids retaining every network
      // chunk plus a second contiguous copy at the end of a large transfer.
      const growing = !compare && !buffer ? new ArrayBuffer(0, { maxByteLength: maxBytes }) : null
      const target = growing ? new Uint8Array(growing) : buffer
      if (response.body) {
        for await (const chunk of response.body) {
          const end = length + chunk.byteLength
          check(end <= (buffer ? buffer.length : maxBytes), tooLarge)
          if (compare) {
            // Read back a just-written canonical PDF one chunk at a time.
            // Response chunks need not line up with any of the ZIP segments.
            let at = 0
            while (at < chunk.byteLength) {
              const expected = compare[part]
              const n = Math.min(expected.length - offset, chunk.byteLength - at)
              if (!expected.subarray(offset, offset + n).equals(chunk.subarray(at, at + n))) return null
              at += n
              offset += n
              if (offset === expected.length) { part++; offset = 0 }
            }
          } else {
            if (growing && growing.byteLength < end) {
              growing.resize(Math.min(maxBytes, Math.ceil(end / 65536) * 65536))
            }
            target.set(chunk, length)
          }
          length = end
        }
      }
      if (compare) return length === maxBytes ? { etag } : null
      check(!buffer || buffer.length === length, '云端文件未下载完整')
      if (growing) growing.resize(length)
      return { bytes: buffer || Buffer.from(growing), etag }
    } catch (error) {
      if (error instanceof CompatError) throw error
      if (signal.aborted) throw new CompatError('WebDAV 传输超时，请稍后重试')
      throw new CompatError('WebDAV 传输中断，请检查网络、服务地址和证书')
    }
  }
  const read = (path, maxBytes) => request('GET', root + path, [200, 404], { maxBytes })

  // Existence only. A server without HEAD support can still use GET without
  // downloading potentially large, unfinished multipart files.
  async function exists(path) {
    const result = await request('HEAD', root + path, [200, 404, 405, 501])
    if (!result || result.status === 200) return !!result
    return !!await request('GET', root + path, [200, 404], { headersOnly: true })
  }
  async function checkVacant() {
    if (await exists(ARCHIVE + '.p0') || await exists(MANIFEST) || await exists('citeora.manifest.json')) {
      throw new CompatError('发现旧版文库或未完成的分片，请先在鸿蒙版核对云端内容')
    }
  }

  async function mkdir(url) {
    const created = await request('MKCOL', url, [201, 405, 409])
    if (created.status !== 201) await probeAt(url).probe()
  }
  async function init() {
    let path = base.href
    for (const segment of segments) {
      path += segment + '/'
      await mkdir(path)
    }
    for (const dir of [CONTROL, CONTROL + 'windows-backups/', 'attachments/']) await mkdir(root + dir)
  }

  // HarmonyOS writes <file>.idx as {"parts": n, "size": totalBytes} and
  // <file>.p0 ... .p(n-1). The index does not authenticate individual parts.
  // Re-read them in reverse, then verify the index and canonical name again.
  async function splitRead(path, index, previous, maxBytes) {
    const badIndex = '旧版分片索引异常，已停止同步并保留原文件'
    const changed = '旧版分片不完整或读取期间发生变化，请稍后重试'
    let parsed
    try { parsed = JSON.parse(index.bytes.toString('utf8')) }
    catch { throw new CompatError(badIndex) }
    const { parts, size } = parsed || {}
    check(Number.isSafeInteger(parts) && parts > 0 && parts <= 128 && Number.isSafeInteger(size) &&
      size >= parts && size <= parts * PART_LIMIT, badIndex)
    check(size <= maxBytes, '云端分片总大小超过本次允许的上限')
    const assembled = Buffer.allocUnsafe(size)
    const loaded = []
    let length = 0
    for (let i = 0; i < parts; i++) {
      const part = await read(path + '.p' + i, Math.min(PART_LIMIT, size - length))
      check(part?.bytes.length, changed)
      part.bytes.copy(assembled, length)
      loaded.push({ etag: part.etag, bytes: assembled.subarray(length, length + part.bytes.length) })
      length += part.bytes.length
    }
    check(length === size, changed)
    for (let i = parts - 1; i >= 0; i--) {
      const first = loaded[i]
      const second = await read(path + '.p' + i, first.bytes.length)
      check(second && second.etag === first.etag && second.bytes.equals(first.bytes), changed)
    }
    const current = await read(path + '.idx', INDEX_LIMIT)
    check(current && current.etag === index.etag && current.bytes.equals(index.bytes), changed)
    const canonical = await read(path, 0)
    check((!previous && !canonical) || (previous && canonical && previous.etag === canonical.etag), changed)
    // Neither an index ETag nor a part ETag may authorize a canonical PUT.
    return { bytes: assembled, etag: '' }
  }

  async function get(path, maxBytes) {
    verifyPath(path)
    check(Number.isSafeInteger(maxBytes) && maxBytes >= 0, '请指定有效的文件大小上限')
    const result = await read(path, maxBytes)
    // A complete canonical object takes precedence over any stale index.
    if (result?.bytes.length || !(path === ARCHIVE || ATTACHMENT.test(path))) {
      splitSources.delete(path)
      return result
    }
    const index = await read(path + '.idx', INDEX_LIMIT)
    if (!index) return result
    splitSources.add(path)
    return splitRead(path, index, result, maxBytes)
  }

  async function write(path, bytes, expected, length) {
    verifyPath(path)
    check(!splitSources.has(path), SPLIT_READ_ONLY)
    const update = strong(expected)
    if (!update && (path === ARCHIVE || ATTACHMENT.test(path))) {
      // A missing canonical name may still represent a complete split library.
      const index = await read(path + '.idx', INDEX_LIMIT)
      check(!index, SPLIT_READ_ONLY)
      check(!await exists(path + '.p0'), '发现未完成的云端分片，已停止写入')
    }
    const extra = update ? { 'If-Match': expected } : { 'If-None-Match': '*' }
    extra['Content-Type'] = path === MANIFEST ? 'application/json; charset=utf-8' : 'application/octet-stream'
    if (length !== undefined) extra['Content-Length'] = String(length)
    const result = await request('PUT', root + path, [200, 201, 204], { body: bytes, extra })
    return result.etag
  }
  async function put(path, bytes, expected) {
    check(Buffer.isBuffer(bytes), '上传内容必须为二进制数据')
    return write(path, bytes, expected)
  }
  async function uploadPdf(path, parts) {
    check(ATTACHMENT.test(path) && Array.isArray(parts) && parts.length > 0 &&
      parts.every(p => Buffer.isBuffer(p) && p.length), '上传的 PDF 附件包无效')
    const length = parts.reduce((size, part) => size + part.length, 0)
    check(length <= 512 * 1024 * 1024, 'PDF 附件包过大')
    const written = await write(path, parts, '', length)
    const current = await request('GET', root + path, [200, 404], { maxBytes: length, compare: parts })
    check(current && (!written || current.etag === written), '云端 PDF 写入后校验失败，已停止同步文库')
  }
  // A reader update always starts with an existing archive. Do not create
  // the library, the user's configured root or any attachment directories.
  const initBackups = () => mkdir(root + CONTROL + 'windows-backups/')
  return { probe: baseProbe.probe, init, initBackups, checkVacant, get, put, uploadPdf }
}

module.exports = { createCompatStorage, isStrongEtag: strong, PROBE }
