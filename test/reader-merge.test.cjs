'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { sharedReader, mergeReaders } = require('../src/core/reader-merge.cjs')

const note = (id, comment = '原文') => ({ id, page: 4, type: 'note', x: 0.1, y: 0.23, comment })
const ink = {
  id: 'ink', type: 'ink', page: 1, points: [{ x: 0.2, y: 0.7 }, { x: 0.1, y: 0.3 }, { x: 0.9, y: 0.8 }],
  color: '#b0c4de', custom: { pressure: [0.36, 0.82, 0.08], unknown: { version: 4, meta: null } }
}
const highlight = {
  id: 'highlight', type: 'textHighlight', schemaVersion: 2,
  positions: [{ pageIndex: 5, rects: [[26, 30, 98, 80], [31, 21, 40, 26]] },
    { pageIndex: 6, rects: [[20, 24, 60, 66]] }]
}
const prefs = {
  color: '#ffff00', theme: 'sepia', sidebarMode: 'annotations',
  zoomScale: 1.5, fitMode: 'custom', viewMode: 'spread', futureVisual: { font: 'local' }
}
const marks = (...annotations) => ({ annotations })
const progress = (currentPage, lastReadTime) => ({ currentPage, totalPages: 50, lastReadTime })

test('sharedReader makes a detached, stable baseline without Windows appearance settings or revision hints', () => {
  const local = { ...progress(5, 300), ...prefs, annotations: [ink, highlight], annotationsModifiedTime: 100 }
  const shared = sharedReader(local)
  assert.deepEqual(shared, { ...progress(5, 300), annotations: [ink, highlight] })
  assert.deepEqual(sharedReader({}), { currentPage: 0, totalPages: 0, lastReadTime: 0, annotations: [] })
  assert.equal(sharedReader({ page: 3 }).currentPage, 3)
  assert.deepEqual(sharedReader({ currentPage: 0, totalPages: 3, lastReadTime: 500 }), sharedReader({}))
  const differentOrder = Object.fromEntries(Object.entries(ink).reverse())
  assert.equal(JSON.stringify(shared), JSON.stringify(sharedReader({ ...local, annotations: [differentOrder, highlight] })))
  shared.annotations[0].points[1].x = 0.5
  shared.annotations[1].positions[0].rects.reverse()
  assert.equal(ink.points[1].x, 0.1)
  assert.equal(highlight.positions[0].rects[0][0], 26)
})

test('initial merge takes the union, normalizes IDs for lookup and ignores object field order', () => {
  const local = { ...prefs, ...marks(note(5), ink) }
  const remote = { theme: 'dark', ...marks({ ...note(' 5 ') }, highlight) }
  const { reader, conflicts } = mergeReaders(null, local, remote)
  assert.deepEqual(conflicts, [])
  assert.deepEqual(reader, { ...prefs, ...marks(note(5), ink, highlight) })
  assert.deepEqual(mergeReaders(null, {}, remote).reader, marks(note(' 5 '), highlight))
  const reordered = Object.fromEntries(Object.entries(ink).reverse())
  reordered.points = ink.points.map(({ x, y }) => ({ y, x }))
  assert.deepEqual(mergeReaders(null, marks(ink), marks(reordered)), { reader: marks(ink), conflicts: [] })
})

test('empty legacy defaults differ from confirmed clears without a baseline', () => {
  const edited = marks(ink), cleared = { ...marks(), annotationsModifiedTime: 1200 }
  for (const [local, remote] of [[edited, cleared], [cleared, edited]]) {
    const result = mergeReaders(null, local, remote)
    assert.equal(result.conflicts.length, 1)
    assert.match(result.conflicts[0], /清空/)
    assert.deepEqual(result.reader, local)
  }
  assert.deepEqual(mergeReaders(null, edited, { ...marks(), lastReadTime: 9999 }).reader.annotations, [ink])
  assert.deepEqual(mergeReaders(null, cleared, {}).conflicts, [])
  // The pull already observed the clear. The first subsequent local addition is independent.
  assert.deepEqual(mergeReaders(sharedReader(cleared), edited, cleared), { reader: edited, conflicts: [] })
})

test('three-way merge retains disjoint edits, deletions and simultaneous additions without mutating inputs', () => {
  const base = marks(note('a'), note('b'), note('c'), note('d'))
  const local = { ...prefs, ...marks(note('a', '本机修改'), note('b'), note('d'), ink) }
  const remote = marks(note('a'), note('b', '鸿蒙修改'), note('c'), highlight)
  const before = structuredClone([base, local, remote])
  const { reader, conflicts } = mergeReaders(base, local, remote)
  assert.deepEqual(conflicts, [])
  assert.deepEqual(reader, { ...prefs, ...marks(note('a', '本机修改'), note('b', '鸿蒙修改'), ink, highlight) })
  reader.annotations[2].custom.pressure[0] = 1
  reader.annotations[3].positions[1].rects[0][0] = 90
  reader.futureVisual.font = 'different'
  assert.deepEqual([base, local, remote], before)
  const common = mergeReaders(base, local, remote).reader
  assert.deepEqual(mergeReaders(sharedReader(common), common, sharedReader(common)), { reader: common, conflicts: [] })
})

test('conflicting edits and concurrent delete/edit are blocked regardless of lastReadTime', () => {
  const old = marks(note('same')), changed = marks(note('same', '本机编辑'))
  for (const [base, local, remote] of [
    [old, changed, marks(note('same', '远端编辑'))], [old, marks(), changed],
    [old, changed, marks()], [null, old, changed],
    [marks(ink), marks({ ...ink, points: [...ink.points].reverse() }), marks({ ...ink, color: '#ff0000' })]
  ]) {
    const here = { ...local, ...progress(25, 100) }
    const result = mergeReaders(base, here, { ...remote, ...progress(4, 50000) })
    assert.ok(result.conflicts.length)
    assert.doesNotMatch(result.conflicts.join(' '), /本机编辑|远端编辑/)
    assert.deepEqual(result.reader, here)
    assert.notEqual(result.reader, here)
  }
})

test('all one-ID edit and delete combinations agree with the common snapshot', () => {
  const states = [undefined, 'original', 'edit A', 'edit B']
  const snapshot = x => x === undefined ? marks() : marks(note('entry', x))
  for (const base of states) for (const local of states) for (const remote of states) {
    const result = mergeReaders(snapshot(base), snapshot(local), snapshot(remote))
    const conflict = local !== remote && local !== base && remote !== base
    assert.equal(!!result.conflicts.length, conflict)
    const expected = conflict || remote === base ? local : remote
    assert.deepEqual(result.reader, snapshot(expected))
  }
})

test('an omitted collection is not an explicit removal, while an empty array can remove all baseline marks', () => {
  const base = marks(ink, highlight)
  assert.deepEqual(mergeReaders(base, {}, base).reader.annotations, [ink, highlight])
  assert.deepEqual(mergeReaders(base, base, {}).reader.annotations, [ink, highlight])
  assert.deepEqual(mergeReaders(base, marks(), base).reader.annotations, [])
  assert.deepEqual(mergeReaders(base, base, marks()).reader.annotations, [])
  assert.deepEqual(mergeReaders(base, marks(), marks()).reader.annotations, [])
})

test('duplicate and malformed mark identifiers never overwrite a valid snapshot', () => {
  const valid = marks(note('valid'))
  for (const bad of [marks(null), marks({}), marks(note(1.1)), marks(note(' ')),
    marks(note('1'), note(1)), marks(note('a'), note(' a ')), { annotations: '[]' }]) {
    for (const args of [[null, valid, bad], [valid, bad, valid], [bad, valid, valid]]) {
      assert.ok(mergeReaders(...args).conflicts.length)
    }
  }
  const unusual = marks(note(0), note('__proto__'), note('constructor'))
  assert.deepEqual(mergeReaders(null, {}, unusual), { reader: unusual, conflicts: [] })
})

test('preserves the order of newly inserted annotations and rejects ambiguous competing drawing orders', () => {
  const a = note('a'), b = note('b'), c = note('c'), fresh = note('new')
  const base = marks(a, b, c)
  assert.deepEqual(mergeReaders(base, base, marks(c, fresh, b, a)).reader.annotations, [c, fresh, b, a])
  assert.deepEqual(mergeReaders(base, marks(a, ink, b, c), marks(a, fresh, b, c)).reader.annotations, [a, ink, fresh, b, c])
  assert.ok(mergeReaders(base, marks(b, a, c), marks(a, c, b)).conflicts.length)
})

test('newer progress may move to an earlier page, with display preferences remaining local', () => {
  const base = progress(20, 100)
  const local = { ...progress(32, 200), ...prefs }
  const remote = { ...progress(2, 300), theme: 'dark', zoomScale: 3, fitMode: 'width', viewMode: 'continuous' }
  assert.deepEqual(mergeReaders(base, local, remote), { reader: { ...prefs, ...progress(2, 300) }, conflicts: [] })
  assert.deepEqual(mergeReaders(base, { ...local, lastReadTime: 400 }, remote).reader, { ...local, lastReadTime: 400 })
  assert.deepEqual(mergeReaders(null, {}, remote).reader, progress(2, 300))
  assert.deepEqual(mergeReaders(base, local, { currentPage: 3, lastReadTime: 301 }).reader, { ...prefs, ...progress(3, 301) })
  assert.deepEqual(mergeReaders(base, progress(15, 70), progress(18, 80)).reader, base)
})

test('ties accept an unambiguous change and block divergent simultaneous positions or invalid pages', () => {
  const base = progress(3, 10)
  assert.deepEqual(mergeReaders(base, base, progress(2, 10)).reader, progress(2, 10))
  assert.deepEqual(mergeReaders(base, progress(4, 10), base).reader, progress(4, 10))
  assert.ok(mergeReaders(base, progress(5, 20), progress(8, 20)).conflicts.length)
  for (const remote of [progress(51, 100), progress(1, -1), progress(1.3, 20)]) {
    assert.ok(mergeReaders(base, base, remote).conflicts.length)
  }
})
