'use strict'

// Read-only Drive Kit REST operations for accounts in the Chinese mainland service region.
// https://developer.huawei.com/consumer/cn/doc/HMSCore-Guides/server-managing-and-searching-0000001064818926
// https://developer.huawei.com/consumer/cn/doc/HMSCore-References/server-api-filesgetcontent-0000001050153651
const { createHash } = require('node:crypto')
const FILES = 'https://driveapis.cloud.huawei.com.cn/drive/v1/files'
const FOLDER = 'application/vnd.huawei-apps.folder'
const LIBRARY = '.citeora-sync/library.citeora'
const MANIFEST = '.citeora-sync/manifest.json'
const ZIP = /^attachments\/[a-zA-Z0-9_-]{1,128}\.zip$/
const MIB = 1024 * 1024
const FIELDS = ['id', 'fileName', 'mimeType', 'parentFolder', 'containers', 'recycled', 'size', 'editedTime']
const LIST_FIELDS = ['category', 'nextCursor', 'searchCompleted', ...FIELDS.map(field => 'files/' + field)].join(',')
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_+=-]{1,512}$/.test(id)
const archive = file => file && !file.folder && /^.+\.citeora$/i.test(file.fileName)

class DriveError extends Error {
  constructor(message, status) {
    super(message)
    if (status) this.status = status
  }
}
function check(condition, message) {
  if (!condition) throw new DriveError(message)
}
function statusText(code) {
  if (code >= 300 && code < 400) return '华为云盘重定向已阻止，未转发授权信息'
  if (code === 401) return '华为云盘授权无效或已过期，请重新授权'
  if (code === 403) return '没有读取此华为云盘目录或文件的权限，请检查应用与授权范围'
  if (code === 404) return '未找到所选华为云盘文件，请刷新列表'
  if (code === 429) return '华为云盘请求过于频繁，请稍后再试'
  return '华为云盘读取失败（HTTP ' + code + '）'
}
function validateSize(maxBytes) {
  check(Number.isSafeInteger(maxBytes) && maxBytes >= 0, '请指定有效的云盘文件大小上限')
  return Math.min(maxBytes, 512 * MIB)
}

// Keep only the fields used by the file chooser and directory matching.
// Never follow links supplied by a response or expose owner or sharing data.
function metadata(source, container, scoped) {
  if (!source || !validId(source.id) || source.recycled || source.directlyRecycled) return null
  if (!scoped || source.containers != null) {
    if (!Array.isArray(source.containers) || !source.containers.includes(container)) return null
  }
  const { id, fileName, editedTime, size } = source
  if (typeof fileName !== 'string' || fileName.length > 512 || /[\\/\x00-\x1f]/.test(fileName)) return null
  const parent = Array.isArray(source.parentFolder) && source.parentFolder.length === 1 && validId(source.parentFolder[0])
    ? source.parentFolder[0] : null
  return {
    id, fileName, parent, folder: source.mimeType === FOLDER,
    editedTime: typeof editedTime === 'string' && editedTime.length < 64 && Number.isFinite(Date.parse(editedTime)) ? editedTime : '',
    size: size != null && /^\d+$/.test(String(size)) && Number.isSafeInteger(Number(size)) ? Number(size) : null,
    sha256: /^[a-f0-9]{64}$/i.test(source.sha256) ? source.sha256.toLowerCase() : ''
  }
}

function createDrive({ token, container, fetchImpl = fetch }) {
  check(container === 'applicationData' || container === 'drive', '请选择华为云盘或应用数据目录')
  check(typeof token === 'string' && /^[\x21-\x7e]{1,32768}$/.test(token), '请先完成华为云盘授权')
  check(typeof fetchImpl === 'function', '华为云盘网络服务不可用')
  let candidates = null
  let controls = new Map()

  async function request(id, params, limit, content = false, timeoutMs = 30000) {
    check(id === null || validId(id), '华为云盘文件标识无效')
    const url = new URL(FILES + (id === null ? '' : '/' + encodeURIComponent(id)))
    url.search = new URLSearchParams(params)
    const signal = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetchImpl(url.href, {
        method: 'GET', signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
          'Accept-Encoding': 'identity', Accept: content ? 'application/octet-stream' : 'application/json'
        }
      })
      if (response.redirected || response.status !== 200) {
        await response.body?.cancel()
        const code = response.redirected ? 302 : response.status
        throw new DriveError(statusText(code), code)
      }
      const oversized = '华为云盘返回的内容超过大小上限，已停止读取'
      if (Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel()
        throw new DriveError(oversized)
      }
      const chunks = []
      let length = 0
      if (response.body) {
        for await (const chunk of response.body) {
          length += chunk.byteLength
          check(length <= limit, oversized)
          chunks.push(chunk)
        }
      }
      const bytes = Buffer.concat(chunks, length)
      if (content) {
        const tag = response.headers.get('etag')
        return { bytes, etag: tag && /^"[\x21\x23-\x7e]*"$/.test(tag) ? tag : '' }
      }
      try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
      catch { throw new DriveError('华为云盘返回的文件信息格式无效') }
    } catch (error) {
      if (error instanceof DriveError) throw error
      if (signal.aborted || ['AbortError', 'TimeoutError'].includes(error?.name)) {
        throw new DriveError('华为云盘读取超时，请稍后重试')
      }
      throw new DriveError('无法连接华为云盘，请检查网络或服务区域')
    }
  }

  // Empty pages are legal before nextCursor is exhausted. Never return partial
  // results as a complete listing or retain unrelated cloud metadata.
  async function scan(query, visit) {
    const seen = new Set()
    const deadline = Date.now() + 120000
    let cursor = '', count = 0
    for (let page = 0; page < 500; page++) {
      const remaining = deadline - Date.now()
      check(remaining > 0, '华为云盘目录查询超时，请稍后重试')
      const params = { containers: container, pageSize: '100', fields: LIST_FIELDS }
      if (query) params.queryParam = query
      if (cursor) params.cursor = cursor
      const data = await request(null, params, 2 * MIB, false, Math.min(remaining, 30000))
      check(data && typeof data === 'object' && !Array.isArray(data) &&
        (Array.isArray(data.files) || (data.files == null &&
          (data.nextCursor || data.searchCompleted === true || data.category === 'drive#fileList'))),
      '华为云盘返回的文件列表无效')
      for (const raw of data.files || []) {
        check(++count <= 50000, '云盘目录超过 50000 项，请改用本地导入')
        const file = metadata(raw, container, true)
        if (file) visit(file)
      }
      if (data.nextCursor == null || data.nextCursor === '') {
        check(data.searchCompleted !== false, '华为云盘未返回完整列表，请稍后重试')
        return
      }
      cursor = data.nextCursor
      check(typeof cursor === 'string' && cursor.length <= 4096 && !seen.has(cursor), '华为云盘分页信息异常')
      seen.add(cursor)
    }
    throw new DriveError('云盘目录超过分页上限，请改用本地导入')
  }

  async function list() {
    const found = new Map(), folders = new Map()
    // Drive Kit's fileName contains predicate matches prefixes, not suffixes.
    // Request minimal metadata and filter .citeora names locally across pages.
    await scan('', file => {
      if (archive(file)) found.set(file.id, file)
      if (file.folder && file.fileName === '.citeora-sync') folders.set(file.id, file)
    })
    candidates = found
    controls = folders
    return [...found.values()].map(({ id, fileName, editedTime, size }) => ({ id, fileName, editedTime, size }))
      .sort((a, b) => (Date.parse(b.editedTime) || 0) - (Date.parse(a.editedTime) || 0))
  }

  async function one(id) {
    check(validId(id), '华为云盘文件标识无效')
    const raw = await request(id, { fields: FIELDS.concat('sha256').join(',') }, 128 * 1024)
    check(raw?.id === id, '华为云盘返回的文件标识不匹配')
    return metadata(raw, container, false)
  }

  async function selected(id) {
    check(validId(id), '华为云盘文件标识无效')
    const entry = candidates ? candidates.get(id) : await one(id)
    check(archive(entry), '请选择当前华为云盘目录中的 Citeora 归档')
    return entry
  }

  async function content(file, limit) {
    check(file.size === null || file.size <= limit, '华为云盘文件超过大小上限')
    const result = await request(file.id, { form: 'content' }, limit, true, 180000)
    check(file.size === null || result.bytes.length === file.size, '云盘文件大小已变化或下载不完整，请刷新后重试')
    if (file.sha256) {
      check(createHash('sha256').update(result.bytes).digest('hex') === file.sha256,
        '华为云盘文件校验失败，请刷新后重试')
    }
    return result
  }

  async function download(id, maxBytes) {
    const limit = validateSize(maxBytes)
    return (await content(await selected(id), limit)).bytes
  }

  async function child(parent, name, folder) {
    // Both values are internal constants or validated IDs. Require a unique
    // parent match even if a service returns an unfiltered search response.
    check(validId(parent), '华为云盘父目录标识无效')
    const matches = new Map()
    await scan("'" + parent + "' in parentFolder and fileName = '" + name + "'", file => {
      if (file.parent === parent && file.fileName === name && file.folder === folder) matches.set(file.id, file)
    })
    check(matches.size <= 1, '华为云盘中有同名目录或文件，无法确定应读取哪一份')
    return matches.values().next().value || null
  }

  function storage(id) {
    check(validId(id), '华为云盘文件标识无效')
    let current, control, attachments
    return {
      async get(path, maxBytes) {
        const limit = validateSize(maxBytes)
        check(typeof path === 'string' && (path === LIBRARY || path === MANIFEST || ZIP.test(path)),
          '不支持此华为云盘文库路径')
        try {
          current ||= await selected(id)
          check(current.fileName.toLowerCase() === 'library.citeora', '请选择原文库中的 library.citeora')
          if (path === LIBRARY) return await content(current, limit)
          if (!current.parent) return null
          if (control === undefined) control = controls.get(current.parent) || await one(current.parent)
          if (!control?.folder || control.fileName !== '.citeora-sync') return null
          let file
          if (path === MANIFEST) {
            file = await child(control.id, 'manifest.json', false)
          } else {
            if (!control.parent) return null
            if (attachments === undefined) attachments = await child(control.parent, 'attachments', true)
            if (!attachments) return null
            file = await child(attachments.id, path.slice('attachments/'.length), false)
          }
          return file ? await content(file, limit) : null
        } catch (error) {
          if (error.status === 404) return null
          throw error
        }
      }
    }
  }
  return { list, download, storage }
}

module.exports = { createDrive }
