'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { XMLParser, XMLValidator } = require('fast-xml-parser')

const ROOT = 'Citeora-Windows-v1'
const DIRS = ['heads', 'objects']
const DAV_XML = '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
const MAX_LIST_BYTES = 16 * 1024 * 1024

class StorageError extends Error {}

function check(condition, message) {
  if (!condition) throw new StorageError(message)
}

function safeName(dir, name) {
  return typeof name === 'string' && /^[a-z0-9_-][a-z0-9_.-]{0,199}\.(?:pdf|json)$/i.test(name) &&
    name.endsWith(dir === 'heads' ? '.json' : '.pdf') && !name.includes('..') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)
}
function splitFile(file) {
  const [dir, name, ...extra] = typeof file === 'string' ? file.split('/') : []
  check(!extra.length && DIRS.includes(dir) && safeName(dir, name), '同步文件路径或类型不正确')
  return [dir, name]
}

async function boundedBody(stream, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of stream) {
    total += chunk.byteLength
    check(total <= maxBytes, '同步文件超过允许的大小')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

async function lstatOrNull(file) {
  try { return await fs.lstat(file) }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function folderStorage({ folder }) {
  check(typeof folder === 'string' && path.isAbsolute(folder) && !folder.includes('\0'),
    '请选择有效的同步文件夹绝对路径')
  const base = path.resolve(folder)
  const root = path.join(base, ROOT)

  async function probe() {
    const stat = await fs.stat(base)
    check(stat.isDirectory(), '所选同步位置不是文件夹')
    await fs.access(base, fs.constants.R_OK)
    return true
  }

  async function directory(dir, create = false) {
    const target = path.join(root, dir)
    for (const candidate of [root, target]) {
      if (create) {
        try { await fs.mkdir(candidate) }
        catch (error) { if (error.code !== 'EEXIST') throw error }
      }
      const stat = await lstatOrNull(candidate)
      if (!stat && !create) return null
      check(stat?.isDirectory() && !stat.isSymbolicLink(), '同步子目录无效，请检查目录名称或符号链接')
    }
    return target
  }
  async function regular(file) {
    const stat = await lstatOrNull(file)
    check(!stat || (stat.isFile() && !stat.isSymbolicLink()), '同步文件类型不正确，已跳过链接或目录')
    return stat
  }

  return {
    probe,
    async init() {
      await probe()
      for (const dir of DIRS) await directory(dir, true)
    },
    async list(dir) {
      const target = await directory(dir)
      if (!target) return []
      const entries = await fs.readdir(target, { withFileTypes: true })
      return entries.filter(entry => entry.isFile() && safeName(dir, entry.name)).map(entry => entry.name)
    },
    async get(dir, name, maxBytes) {
      const target = await directory(dir)
      if (!target) return null
      const file = path.join(target, name)
      const stat = await regular(file)
      if (!stat) return null
      check(stat.size <= maxBytes, '同步文件超过允许的大小')
      const handle = await fs.open(file, 'r')
      try {
        return await boundedBody(handle.createReadStream({ autoClose: false }), maxBytes)
      } finally { await handle.close() }
    },
    async put(dir, name, bytes) {
      const target = await directory(dir)
      check(target, '请先初始化同步文件夹')
      const file = path.join(target, name)
      if (await regular(file)) return false
      const stage = path.join(target, '.part-' + randomUUID())
      const handle = await fs.open(stage, 'wx', 0o600)
      try {
        try {
          await handle.writeFile(bytes)
          await handle.sync()
        } finally { await handle.close() }
        // Linking the flushed, closed file publishes all bytes in one step and,
        // unlike rename, atomically fails rather than replacing a competing writer.
        try { await fs.link(stage, file) }
        catch (error) {
          if (error.code === 'EEXIST' && await regular(file)) return false
          if (['ENOTSUP', 'ENOSYS', 'EXDEV', 'EPERM', 'EINVAL', 'EACCES', 'EIO', 'UNKNOWN'].includes(error.code)) {
            // Windows cloud providers can prohibit hard links. Publish with
            // exclusive creation, then the caller verifies the content digest
            // before committing the index. Partial files never pass validation.
            try { await fs.copyFile(stage,file,fs.constants.COPYFILE_EXCL) }
            catch(copyError){
              if(copyError.code==='EEXIST' && await regular(file))return false
              throw copyError
            }
            return true
          }
          throw error
        }
        return true
      } finally {
        // Only our own private staging name is ever removed.
        await fs.unlink(stage).catch(() => {})
      }
    }
  }
}

function davLocation(server, remoteDir) {
  const invalid = '请输入有效的 WebDAV 服务地址，不要在地址中包含账号、密码或查询参数'
  check(typeof server === 'string' && /^https?:\/\//i.test(server.trim()) &&
    !/[\\?#\u0000-\u001f]/.test(server), invalid)
  let base
  try { base = new URL(server.trim()) } catch { throw new StorageError(invalid) }
  check(!base.username && !base.password && base.hostname, invalid)
  check(base.protocol === 'https:' ||
    (base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)),
  'WebDAV 必须使用 HTTPS，仅本机回环地址允许 HTTP')
  const valid = part => part !== '.' && part !== '..' && !/[\\/\u0000-\u001f]/.test(part)
  const rawPath = server.trim().replace(/^https?:\/\/[^/]*/i, '')
  try {
    check(rawPath.split('/').every(part => valid(decodeURIComponent(part))), 'WebDAV 根路径不正确')
  } catch { throw new StorageError('WebDAV 根路径不正确') }
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  check(typeof remoteDir === 'string', '请输入有效的远程目录')
  const parts = remoteDir.trim().split('/').filter(Boolean)
  check(parts.length <= 32 && parts.every(p => valid(p) && p.length <= 200 && p.trim() === p &&
    !/[:?#%]/.test(p)), '远程目录不能包含路径跳转或特殊字符')
  return { base: base.href, dirs: [...parts.map(encodeURIComponent), ROOT] }
}

function davStatus(status) {
  if (status >= 300 && status < 400) return 'WebDAV 重定向已阻止，请填写最终服务地址'
  if (status === 401) return 'WebDAV 验证失败，请检查账号和应用专用密码'
  if (status === 403) return 'WebDAV 权限不足，请检查目录访问权限'
  if (status === 404) return '没有找到 WebDAV 服务或目录，请检查地址'
  if (status === 507) return 'WebDAV 存储空间不足'
  if (status === 429) return 'WebDAV 请求过于频繁，请稍后重试'
  return 'WebDAV 操作失败（HTTP ' + status + '）'
}

const asArray = value => value == null ? [] : Array.isArray(value) ? value : [value]
function parseDav(xml, target) {
  const invalid = 'WebDAV 返回的目录信息无效，请确认这是 WebDAV 服务地址'
  check(!/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) && XMLValidator.validate(xml) === true, invalid)
  let data
  try {
    data = new XMLParser({ removeNSPrefix: true, parseTagValue: false, ignoreAttributes: true }).parse(xml)
  } catch { throw new StorageError(invalid) }
  const entries = asArray(data?.multistatus?.response)
  check(entries.length > 0, invalid)
  const requested = new URL(target)
  const result = []
  for (const entry of entries) {
    if (typeof entry.href !== 'string' || !entry.href) continue
    let href, pathname
    try {
      href = new URL(entry.href, requested)
      if (href.origin !== requested.origin || href.search || href.hash || href.username || href.password) continue
      pathname = decodeURIComponent(href.pathname).replace(/\/$/, '')
    } catch { continue }
    const ok = status => !status || /\s2\d\d(?:\s|$)/.test(status)
    const props = asArray(entry.propstat).filter(s => ok(s.status))
    if (!ok(entry.status) || (entry.propstat && !props.length)) continue
    const collection = props.some(s => s.prop?.resourcetype?.collection != null) || href.pathname.endsWith('/')
    result.push({ pathname, collection })
  }
  check(result.length > 0, invalid)
  return result
}

function webdavStorage({ server, user = '', password = '', remoteDir = '' }) {
  const { base, dirs } = davLocation(server, remoteDir)
  check(typeof user === 'string' && typeof password === 'string' &&
    !/[:\r\n]/.test(user) && !/[\r\n]/.test(password), 'WebDAV 登录信息格式无效')
  const headers = { 'Accept-Encoding': 'identity' }
  if (user || password) headers.Authorization = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  const root = base + dirs.join('/') + '/'

  async function request(method, url, accepted, options = {}) {
    const response = await fetch(url, {
      method, redirect: 'manual', credentials: 'omit',
      signal: AbortSignal.timeout(['PUT', 'GET'].includes(method) ? 180000 : 30000),
      headers: { ...headers, ...options.headers }, body: options.body
    })
    const status = response.status
    if (!accepted.includes(status) || options.maxBytes === undefined || status === 404) {
      await response.body?.cancel()
      check(accepted.includes(status), davStatus(status))
      return status
    }
    if (Number(response.headers.get('content-length')) > options.maxBytes) {
      await response.body?.cancel()
      throw new StorageError('同步文件超过允许的大小')
    }
    return response.body ? boundedBody(response.body, options.maxBytes) : Buffer.alloc(0)
  }
  async function propfind(url, depth, missingOk = false) {
    const result = await request('PROPFIND', url, missingOk ? [207, 404] : [207], {
      body: DAV_XML, maxBytes: MAX_LIST_BYTES,
      headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }
    })
    return result === 404 ? null : parseDav(result.toString('utf8'), url)
  }
  async function verifyDirectory(url) {
    const rows = await propfind(url, 0)
    const name = decodeURIComponent(new URL(url).pathname).replace(/\/$/, '')
    check(rows.some(r => r.pathname === name && r.collection), 'WebDAV 服务未返回指定的目录')
    return true
  }
  async function mkdir(url) {
    const status = await request('MKCOL', url, [201, 405, 409])
    if (status !== 201) await verifyDirectory(url)
  }
  return {
    probe: () => verifyDirectory(base),
    async init() {
      let url = base
      for (const dir of dirs) {
        url += dir + '/'
        await mkdir(url)
      }
      for (const dir of DIRS) await mkdir(root + dir + '/')
    },
    async list(dir) {
      const url = root + dir + '/'
      const rows = await propfind(url, 1)
      const prefix = decodeURIComponent(new URL(url).pathname)
      const names = new Set()
      for (const { pathname, collection } of rows) {
        if (collection || !pathname.startsWith(prefix)) continue
        const name = pathname.slice(prefix.length)
        if (safeName(dir, name)) names.add(name)
      }
      return [...names]
    },
    async get(dir, name, maxBytes) {
      const data = await request('GET', root + dir + '/' + name, [200, 404], { maxBytes })
      return data === 404 ? null : data
    },
    async put(dir, name, bytes) {
      const url = root + dir + '/' + name
      // Avoid rewriting an existing object on servers that ignore preconditions.
      // The HTTP precondition also closes the race between two concurrent clients.
      if (await propfind(url, 0, true)) return false
      const status = await request('PUT', url, [200, 201, 204, 412], {
        body: bytes, headers: {
          'If-None-Match': '*',
          'Content-Type': dir === 'heads' ? 'application/json' : 'application/pdf'
        }
      })
      return status !== 412
    }
  }
}

function createStorage(config) {
  const local = config?.type === 'folder'
  check(local || config?.type === 'webdav', '请选择同步存储类型')
  const backend = local ? folderStorage(config) : webdavStorage(config)
  // Do not propagate raw network errors, response bodies, directory paths or credentials to the UI.
  async function run(task) {
    try { return await task() }
    catch (error) {
      if (error instanceof StorageError) throw error
      if (local) {
        if (error.code === 'ENOSPC') throw new StorageError('同步磁盘空间不足')
        throw new StorageError('无法读写同步文件夹，请检查路径、磁盘格式和权限')
      }
      if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new StorageError('WebDAV 请求超时，请稍后重试')
      throw new StorageError('无法访问 WebDAV，请检查网络、服务地址和证书')
    }
  }
  return {
    probe: () => run(() => backend.probe()),
    init: () => run(() => backend.init()),
    async list(dir) {
      check(DIRS.includes(dir), '同步子目录不正确')
      return run(() => backend.list(dir))
    },
    async get(file, maxBytes) {
      const [dir, name] = splitFile(file)
      check(Number.isSafeInteger(maxBytes) && maxBytes >= 0, '请指定有效的同步文件大小上限')
      return run(() => backend.get(dir, name, maxBytes))
    },
    async put(file, bytes) {
      const [dir, name] = splitFile(file)
      check(Buffer.isBuffer(bytes), '同步文件须为二进制数据')
      return run(() => backend.put(dir, name, bytes))
    }
  }
}

module.exports = { createStorage }
