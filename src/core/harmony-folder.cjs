'use strict'

// Read the external projection written by HarmonyOS StorageService. This is
// deliberately independent of the Windows mirror and WebDAV transports.
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { pdfHash } = require('./library.cjs')

const MIB = 1024 * 1024
const reserved = name => /^(?:\.citeora-.*|Citeora-Windows-v1|Citeora-Export)$/i.test(name)
const number = n => Number.isSafeInteger(n) && n > 0 ? n : 0
const str = value => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
const list = values => Array.isArray(values) ? values : []
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const unique = values => [...new Set(values)]
const digest = data => createHash('sha256').update(data).digest('hex')
const stamp = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
const changed = () => Error('扫描后目录或文件已改变，请等云盘同步完成再重新扫描')
const offline = err => /^(?:EIO|ENODATA|EBUSY|ENETDOWN|EHOSTUNREACH|UNKNOWN|ERROR_CLOUD_FILE.*)$/.test(err?.code)

function validName(name) {
  return typeof name === 'string' && name.length <= 255 && /^.+\.pdf$/i.test(name) &&
    !/[\\/:*?"<>|\x00-\x1f]/.test(name) &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(?:\.|$)/i.test(name)
}

// Work only with enumerated children. Recheck both the real path and file
// identity when opening a deferred PDF, including after a sync-client rename.
async function inspect(root, file, directory = false) {
  const relative = path.relative(root, file)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw changed()
  const info = await fs.lstat(file, { bigint: true })
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink > 1n) ||
      path.relative(file, await fs.realpath(file)) !== '') throw changed()
  return { file, stamp: stamp(info), size: Number(info.size) }
}

async function unchanged(root, entry) {
  if ((await inspect(root, entry.file)).stamp !== entry.stamp) throw changed()
}

async function read(root, entry) {
  await unchanged(root, entry)
  const handle = await fs.open(entry.file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    if (stamp(await handle.stat({ bigint: true })) !== entry.stamp) throw changed()
    await unchanged(root, entry)
    const bytes = Buffer.allocUnsafe(entry.size)
    let offset = 0
    while (offset < entry.size) {
      const result = await handle.read(bytes, offset, entry.size - offset, offset)
      if (!result.bytesRead) throw changed()
      offset += result.bytesRead
    }
    if (stamp(await handle.stat({ bigint: true })) !== entry.stamp) throw changed()
    await unchanged(root, entry)
    return bytes
  } finally {
    await handle.close()
  }
}

function metadata(meta) {
  const source = meta?.item
  if (meta?.schemaVersion !== 1 || !object(source) || !number(source.id) ||
      !(str(source.title) || str(source.doi))) throw Error('文献格式无效')
  const item = { id: source.id }
  for (const field of ['title', 'author', 'itemType', 'publication', 'doi', 'bibKey', 'keywords',
    'summary', 'volume', 'issue', 'pages', 'publisher', 'conference', 'place', 'edition', 'accessDate']) {
    item[field] = str(source[field])
  }
  item.title ||= item.doi
  item.itemType ||= 'journalArticle'
  item.link = ''
  try {
    const url = new URL(str(source.link))
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) item.link = str(source.link)
  } catch {}
  item.year = number(Number(source.year))
  item.readStatus = [1, 2].includes(source.readStatus) ? source.readStatus : 0
  item.isStarred = source.isStarred === true
  item.bibKeyLocked = source.bibKeyLocked === true
  item.dateAdded = number(source.dateAdded)
  item.dateModified = number(source.dateModified)
  item.deletedAt = number(source.deletedAt)
  const groups = list(meta.collections).filter(c => number(c?.id) && str(c.name)).map(c => ({
    id: c.id, name: str(c.name), parentId: number(c.parentId), sortOrder: number(c.sortOrder), dateAdded: number(c.dateAdded)
  }))
  item.collectionIds = unique(groups.map(c => c.id)).sort((a, b) => a - b)
  item.tags = unique(list(meta.tags).map(t => str(t?.name ?? t)).filter(Boolean)).sort()
  item.notes = list(meta.notes)
    .filter(n => !n?.type || n.type === 'item')
    .filter(n => !n?.articleId || n.articleId === item.id)
    .map(n => str(n?.content ?? n)).filter(Boolean).join('\n\n')
  return { item, groups }
}

// The original writer can publish an inventory *before* the actual file
// installation. An entry in publicationCopies is only a digest, never proof
// that a file is present or an instruction to open an unregistered filename.
function primary(meta) {
  const files = list(meta.attachments).filter(object)
  const copies = list(meta.publicationCopies)
  const selected = files.filter(f => f.isPrimary === true)
  if (object(meta.attachment) && meta.attachment.isPrimary !== false) selected.push(meta.attachment)
  if (!selected.length && files.length === 1 && files[0].isPrimary === undefined) selected.push(files[0])
  if (!selected.length) {
    const pending = copies.some(c => !files.some(f => f.id === c?.id && f.fileName === c?.fileName))
    return { expected: meta.item.hasPrimaryAttachment === true || pending }
  }
  const main = selected[0]
  const name = main.fileName
  const bad = { expected: true, invalid: true }
  if (!validName(name)) return bad
  for (const row of files) {
    if (row.fileName !== name && (!main.id || row.id !== main.id)) continue
    if (row.isPrimary === false) return bad
    if (row.isPrimary === undefined && row !== main) selected.push(row)
  }
  const sizes = new Set(), proofs = new Set()
  for (const row of selected) {
    if (row.id !== main.id || row.fileName !== name || (row.itemId != null && row.itemId !== meta.item.id)) return bad
    if (row.fileSize != null && row.fileSize !== 0) {
      if (!number(row.fileSize)) return bad
      sizes.add(row.fileSize)
    }
    for (const value of [row.promotionDigest, row.sha256]) if (value) proofs.add(value)
  }
  if (meta.publicationCopies != null && !Array.isArray(meta.publicationCopies)) return bad
  for (const copy of copies) {
    if (copy?.id !== main.id && copy?.fileName !== name) continue
    if (!copy?.id || copy.id !== main.id || copy.fileName !== name) return bad
    proofs.add(copy.digest)
  }
  if (sizes.size > 1 || proofs.size > 1 ||
      [...proofs].some(v => typeof v !== 'string' || !/^[a-f0-9]{64}$/i.test(v))) return bad
  return { expected: true, name, id: str(main.id), size: [...sizes][0] || 0, proof: [...proofs][0]?.toLowerCase() || '' }
}

async function locate(root, directory, entries, meta) {
  const descriptor = primary(meta)
  if (!descriptor.name || !entries.some(e => e.name === descriptor.name)) return descriptor
  try {
    const pdf = await inspect(root, path.join(directory, descriptor.name))
    if (pdf.size === 0) return { ...descriptor, offline: true }
    if (pdf.size <= 100 || pdf.size > 256 * MIB || (descriptor.size && pdf.size !== descriptor.size)) {
      return { ...descriptor, invalid: true }
    }
    return { ...descriptor, pdf }
  } catch (err) {
    return { ...descriptor, invalid: true, offline: offline(err) }
  }
}

function lazyPdf(root, records, proof) {
  return async () => {
    let result, firstHash = proof
    for (const { marker, file } of records) {
      if (!file.pdf) continue
      let bytes
      try {
        await unchanged(root, marker)
        bytes = await read(root, file.pdf)
        await unchanged(root, marker)
      } catch (err) {
        if (!err.code) throw err
        throw Error('无法读取 PDF，请先在云盘中下载文件，再重新扫描')
      }
      const hash = pdfHash(bytes)
      if (firstHash && hash !== firstHash) throw Error('PDF 摘要校验失败或多个副本内容不同')
      firstHash = hash
      result ||= bytes
      if (proof) break
    }
    return result
  }
}

// Only directly linked collections are serialized. Recover a missing parent
// name from the physical hierarchy when a known child matches that path.
function collections(records, warnings) {
  const groups = new Map(), byPath = new Map(), routes = []
  const reservedIds = new Set()
  const broken = new Set()
  const pathKey = parts => JSON.stringify(parts)
  const segment = name => name.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '') || '未命名分类'
  for (const record of records) {
    const parts = record.folders.slice()
    if (parts.length > 1 && ['Citeora', 'Collections'].includes(parts[0])) parts.shift()
    for (const c of record.groups) {
      reservedIds.add(c.id)
      reservedIds.add(c.parentId)
      const prev = groups.get(c.id)
      if (!prev) groups.set(c.id, { ...c })
      else if (prev.name !== c.name || prev.parentId !== c.parentId) broken.add(c.id)
      const last = parts.at(-1)
      if (last && (segment(c.name) === last || segment(c.name) + ' [' + c.id + ']' === last)) {
        routes.push({ id: c.id, parts })
        byPath.set(pathKey(parts), c.id)
        if (c.parentId && parts.length > 1) byPath.set(pathKey(parts.slice(0, -1)), c.parentId)
      }
    }
  }
  let next = 1
  function inferId(parts) {
    const key = pathKey(parts)
    if (byPath.has(key)) return byPath.get(key)
    while (reservedIds.has(next)) next++
    const id = next++
    byPath.set(key, id)
    return id
  }
  for (const { id, parts } of routes) {
    let current = groups.get(id)
    while (current?.parentId && parts.length > 1) {
      parts.pop()
      const parent = current.parentId
      if (!groups.has(parent)) {
        const name = parts.at(-1).replace(new RegExp(' \\[' + parent + '\\]$'), '')
        const parentId = parts.length > 1 ? inferId(parts.slice(0, -1)) : 0
        groups.set(parent, { id: parent, name, parentId, sortOrder: 0, dateAdded: 0 })
      }
      current = groups.get(parent)
    }
  }
  // Emit parents first. A stale projection can reference a deleted ancestor,
  // and damaged metadata must never introduce a cycle into the local library.
  const result = [], emitted = new Set()
  for (const c of groups.values()) {
    let current = c
    const chain = [], seen = new Set()
    while (current && !emitted.has(current.id)) {
      chain.push(current)
      seen.add(current.id)
      if (current.parentId && (!groups.has(current.parentId) || seen.has(current.parentId))) {
        broken.add(current.id)
        current.parentId = 0
      }
      current = groups.get(current.parentId)
    }
    for (const group of chain.reverse()) {
      result.push(group)
      emitted.add(group.id)
    }
  }
  if (broken.size) warnings.push(broken.size + ' 个分类的名称或上级信息不一致，已保留可识别的层级')
  return result
}

function combine(root, records, result) {
  const linked = []
  let invalidPdf = 0
  for (const copies of records.values()) {
    if (copies.some(c => c.item.deletedAt)) {
      result.skipped += copies.length
      continue
    }
    result.duplicates += copies.length - 1
    const item = copies[0].item
    const proofs = new Set(), names = new Set(), ids = new Set(), lengths = new Set()
    const content = new Set()
    for (const row of copies) {
      const file = row.file
      content.add(digest(JSON.stringify(row.item)))
      if (file.proof) proofs.add(file.proof)
      if (file.name) names.add(file.name)
      if (file.id) ids.add(file.id)
      if (file.size || file.pdf) lengths.add(file.size || file.pdf.size)
    }
    if ([content, proofs, names, ids, lengths].some(values => values.size > 1)) {
      result.conflicts++
      continue
    }
    item.hasPrimaryAttachment = copies.some(c => c.file.expected)
    item.pdfName = [...names][0] || ''
    if (copies.some(c => c.file.pdf)) {
      item.getPdf = lazyPdf(root, copies.map(({ marker, file }) => ({ marker, file })), [...proofs][0])
      result.available++
    } else if (item.hasPrimaryAttachment) {
      result.missing++
      if (copies.some(c => c.file.offline)) result.offline++
      if (copies.some(c => c.file.invalid)) invalidPdf++
    }
    linked.push(...copies)
    result.items.push(item)
  }
  if (result.conflicts) result.warnings.push(result.conflicts + ' 个文献编号有冲突副本，已跳过这些文献')
  if (result.missing) result.warnings.push(result.missing + ' 篇文献的主 PDF 缺失、未下载或不可用，将仅读取文献信息')
  if (invalidPdf) result.warnings.push(invalidPdf + ' 个 PDF 的文件名、归属、长度或校验信息无效')
  if (result.offline) result.warnings.push(result.offline + ' 个文件为空或暂时离线，请先在云盘中下载到本机')
  if (result.invalid) result.warnings.push(result.invalid + ' 份 metadata.json 格式无效、尚未下载或无法读取')
  if (result.duplicates) result.warnings.push('发现 ' + result.duplicates + ' 份重复元数据，同一文献只读取一次')
  if (result.skipped) result.warnings.push('跳过 ' + result.skipped + ' 个目录链接、无法访问的目录或回收站记录')
  result.collections = collections(linked, result.warnings)
}

async function scanFolder(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /^[\\/]{2}/.test(root)) {
    throw Error('请选择本机已同步的鸿蒙版文库文件夹')
  }
  const chosen = path.resolve(root)
  if (chosen === path.parse(chosen).root || chosen.split(path.sep).some(reserved)) throw Error('请选择鸿蒙版文库专用的子文件夹')
  try {
    const start = await fs.lstat(chosen)
    if (!start.isDirectory() || start.isSymbolicLink()) throw changed()
    root = await fs.realpath(chosen)
    if (root.split(path.sep).some(reserved) || path.relative(chosen, root)) throw changed()
  } catch {
    throw Error('目录不存在、无法读取或是目录链接，请重新选择本机文库')
  }
  const result = {
    items: [], collections: [], warnings: [], markers: 0, duplicates: 0,
    conflicts: 0, missing: 0, invalid: 0, skipped: 0, available: 0, offline: 0
  }
  const records = new Map(), revision = createHash('sha256')
  const queue = [{ directory: root, depth: 0 }]
  let bytes = 0
  for (let i = 0; i < queue.length; i++) {
    const { directory, depth } = queue[i]
    let entries
    try {
      await inspect(root, directory, true)
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch (err) {
      if (directory === root) throw Error('无法读取鸿蒙版文库目录，请先下载到本机')
      result.skipped++
      if (offline(err)) result.offline++
      continue
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    for (const e of entries) {
      if (reserved(e.name)) continue
      if (e.isSymbolicLink()) { result.skipped++; continue }
      if (!e.isDirectory()) continue
      if (depth >= 64 || queue.length >= 100000) throw Error('目录过深或过多，请选择更具体的文库根目录')
      queue.push({ directory: path.join(directory, e.name), depth: depth + 1 })
    }
    if (!entries.some(e => e.name === 'metadata.json' && e.isFile())) continue
    result.markers++
    try {
      const marker = await inspect(root, path.join(directory, 'metadata.json'))
      if (!marker.size) result.offline++
      if (!marker.size || marker.size > 8 * MIB) { result.invalid++; continue }
      bytes += marker.size
      if (bytes > 128 * MIB) throw Error('文献元数据总量超过 128 MiB，请分目录读取')
      const raw = await read(root, marker)
      const meta = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
      const record = metadata(meta)
      record.marker = marker
      const parts = path.relative(root, directory).split(path.sep)
      record.folders = parts.slice(0, -1)
      record.file = await locate(root, directory, entries, meta)
      revision.update(JSON.stringify([parts, marker.stamp, digest(raw), record.file.pdf?.stamp]))
      if (!records.has(record.item.id)) records.set(record.item.id, [])
      records.get(record.item.id).push(record)
    } catch (err) {
      if (bytes > 128 * MIB) throw err
      result.invalid++
      if (offline(err)) result.offline++
    }
  }
  result.revision = revision.digest('hex')
  combine(root, records, result)
  return result
}

module.exports = { scanFolder }
