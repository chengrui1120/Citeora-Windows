'use strict'

// Each call concerns one PDF version, identified by the caller. The original
// PdfAnnotationSnapshot stores complete objects, including unknown fields.
// Treat each mark as atomic: editing an ink path is not an array merge.
const { isDeepStrictEqual: equal } = require('node:util')

const integer = n => Number.isSafeInteger(n) && n >= 0 ? n : 0
const object = value => value && typeof value === 'object' && !Array.isArray(value)
function position(reader) {
  const currentPage = integer(reader?.currentPage ?? reader?.page)
  // A timestamp with no usable page cannot be written back as progress.
  return {
    currentPage,
    totalPages: currentPage ? integer(reader.totalPages) : 0,
    lastReadTime: currentPage ? integer(reader.lastReadTime) : 0
  }
}

// Ignore object insertion order, but keep the order of marks, stroke points,
// rectangles and all other arrays. Produce an independent JSON snapshot.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!object(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
}

function sharedReader(reader) {
  return {
    ...position(reader),
    annotations: Array.isArray(reader?.annotations) ? canonical(reader.annotations) : []
  }
}

function indexMarks(reader, label, conflicts) {
  const entries = new Map()
  if (reader == null) return entries
  if (!object(reader) || (reader.annotations !== undefined && !Array.isArray(reader.annotations))) {
    conflicts.push(label + '的批注记录格式无效')
    return entries
  }
  for (const mark of reader.annotations ?? []) {
    // The Windows viewer and HarmonyOS address both numeric and string IDs
    // by String(id).trim(). Never allow duplicates to overwrite one another.
    const id = object(mark) && (typeof mark.id === 'string' || Number.isSafeInteger(mark.id))
      ? String(mark.id).trim() : ''
    if (!id || entries.has(id)) {
      conflicts.push(label + '的批注编号缺失或重复')
      break
    }
    entries.set(id, mark)
  }
  return entries
}

function sameMark(left, right) {
  if (left === right) return true
  if (!left || !right) return false
  // Already keyed by normalized ID. Keep the selected original ID in output.
  return equal(left, right.id === left.id ? right : { ...right, id: left.id })
}

// Preserve either side's deliberate reordering of existing marks. Insert
// independent new marks before their next shared neighbour, or at the end.
function orderedMarks(base, local, remote, chosen, conflicts) {
  const surviving = entries => [...entries.keys()].filter(id => chosen.has(id) && base.has(id))
  const original = surviving(base), left = surviving(local), right = surviving(remote)
  let first = local, second = remote
  if (!equal(right, original) && !equal(left, right)) {
    if (!equal(left, original)) conflicts.push('两端调整了批注顺序，无法确定绘制层级')
    first = remote
    second = local
  }
  const before = new Map()
  let pending = []
  for (const id of second.keys()) {
    if (!chosen.has(id)) continue
    if (!first.has(id)) pending.push(chosen.get(id))
    else if (pending.length) {
      before.set(id, pending)
      pending = []
    }
  }
  const marks = []
  for (const id of first.keys()) {
    if (before.has(id)) for (const mark of before.get(id)) marks.push(mark)
    if (chosen.has(id)) marks.push(chosen.get(id))
  }
  return marks.concat(pending)
}

function mergeMarks(base, local, remote, conflicts) {
  const previous = indexMarks(base, '共同快照', conflicts)
  const here = indexMarks(local, '本机', conflicts)
  const there = indexMarks(remote, '鸿蒙端', conflicts)
  if (conflicts.length) return []
  // An empty legacy default does not prove deletion. A positive annotation
  // revision on an empty snapshot does. lastReadTime is not a marks revision.
  const cleared = reader => reader?.annotations?.length === 0 && reader.annotationsModifiedTime > 0
  if (base == null && ((cleared(local) && there.size) || (cleared(remote) && here.size))) {
    conflicts.push('一端曾清空批注，缺少共同快照，无法确认另一端的批注是否应保留')
    return []
  }
  // Missing state is different from an explicit empty array. Older readers
  // can publish a position without an annotation snapshot.
  const left = local?.annotations === undefined ? previous : here
  const right = remote?.annotations === undefined ? previous : there
  const chosen = new Map()
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const old = previous.get(id), a = left.get(id), b = right.get(id)
    let value
    if (sameMark(a, b)) value = a
    else if (sameMark(a, old)) value = b
    else if (sameMark(b, old)) value = a
    else {
      const page = integer((a || b).page)
      const name = page ? '第 ' + page + ' 页的批注' : '同一条批注'
      conflicts.push(name + (a && b ? '在两端有不同内容' : '在一端已删除，另一端有修改'))
    }
    if (value) chosen.set(id, value)
  }
  return orderedMarks(previous, left, right, chosen, conflicts)
}

function mergePosition(base, local, remote, conflicts) {
  const snapshots = [base, local, remote]
  for (const reader of snapshots) {
    if (!reader) continue
    const values = [reader.currentPage ?? reader.page, reader.totalPages, reader.lastReadTime]
    if (values.some(n => n != null && n !== integer(n)) || (values[1] > 0 && values[0] > values[1])) {
      conflicts.push('阅读页码、总页数或阅读时间无效')
      return null
    }
  }
  const [previous, left, right] = snapshots.map(position)
  const candidates = [left, right, previous].filter(p => p.currentPage > 0)
  if (!candidates.length) return null
  // A reader may return to an earlier page. Never use the highest page as
  // progress or combine a newer time with an older position.
  candidates.sort((a, b) => b.lastReadTime - a.lastReadTime)
  let winner = candidates[0]
  if (left.currentPage && right.currentPage && left.lastReadTime === right.lastReadTime &&
      left.lastReadTime === winner.lastReadTime && left.currentPage !== right.currentPage) {
    if (left.currentPage === previous.currentPage) winner = right
    else if (right.currentPage !== previous.currentPage) conflicts.push('两端阅读时间相同，页码不同')
  }
  const total = winner.totalPages || candidates.find(p => p.totalPages >= winner.currentPage)?.totalPages || 0
  return { ...winner, totalPages: total }
}

function mergeReaders(base, local, remote) {
  const conflicts = []
  const annotations = mergeMarks(base, local, remote, conflicts)
  const progress = mergePosition(base, local, remote, conflicts)
  // Callers must stop both writes on conflict. Return a detached local copy
  // so a partially merged state cannot accidentally replace either version.
  const reader = structuredClone(local ?? {})
  if (conflicts.length) return { reader, conflicts }
  if (progress) Object.assign(reader, progress)
  if (annotations.length || [base, local, remote].some(s => s?.annotations !== undefined)) {
    reader.annotations = structuredClone(annotations)
  }
  return { reader, conflicts }
}

module.exports = { sharedReader, mergeReaders }
