'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createDrive } = require('../src/core/huawei-drive.cjs')

const origin = 'https://driveapis.cloud.huawei.com.cn'
const route = '/drive/v1/files'
const token = 'test-only-never-a-real-token'
const library = '.citeora-sync/library.citeora'
const manifest = '.citeora-sync/manifest.json'
const attachment = 'attachments/ab12345678901234.zip'
const mime = 'application/vnd.huawei-apps.folder'
const json = value => Response.json(value)
const bytes = value => Buffer.from(value)
const ok = (value, etag) => new Response(value, { headers: etag ? { ETag: etag } : {} })

// Every request is intercepted in memory. Both selected containers use only synthetic data.
function fixture(reply, container = 'applicationData') {
  const calls = []
  const fetchImpl = async (address, options) => {
    const url = new URL(address)
    calls.push({ url, options })
    return reply(url, options, calls.length)
  }
  return { client: createDrive({ token, container, fetchImpl }), calls }
}

function file(id, name, parent, extra = {}) {
  return {
    id, fileName: name, containers: ['applicationData'], parentFolder: [parent],
    mimeType: 'application/octet-stream', ...extra
  }
}

function archiveTree(extra = []) {
  const records = [
    file('catalog', 'library.citeora', 'sync', { size: 3, editedTime: '2025-01-01T00:00:00Z' }),
    file('sync', '.citeora-sync', 'my-folder', { mimeType: mime }),
    file('archives', 'attachments', 'my-folder', { mimeType: mime }),
    file('child', 'ab12345678901234.zip', 'archives', { size: 4 }),
    file('manifest', 'manifest.json', 'sync'),
    file('foreign', 'attachments', 'another-folder', { mimeType: mime }),
    file('foreign-child', 'ab12345678901234.zip', 'foreign', { size: 4 }),
    file('unrelated', 'paper.txt', 'my-folder'),
    ...extra
  ]
  const content = { catalog: 'lib', child: 'data', manifest: '{}', 'foreign-child': 'oops' }
  return fixture(url => {
    if (url.pathname === route) {
      // Intentionally return several same-name files from different folders.
      return json({ files: records, searchCompleted: true })
    }
    const id = url.pathname.split('/').at(-1)
    const row = records.find(r => r.id === id)
    if (!row) return new Response(null, { status: 404 })
    if (url.searchParams.get('form') !== 'content') return json(row)
    return ok(content[id], '"version"')
  })
}

test('Drive Kit pages through empty results and exposes only Citeora candidates and selected metadata', async () => {
  const { client, calls } = fixture((url, options, count) => {
    if (count === 1) return json({ files: [], nextCursor: 'A+/==' })
    if (count === 2) return json({
      files: [
        file('old', 'Old.CITEORA', 'first', { editedTime: '2024-10-01T12:00:00Z', size: '43', description: 'private' }),
        file('trash', 'trashed.citeora', 'first', { recycled: true }),
        file('different', 'other.citeora', 'first', { containers: ['drive'] }),
        file('folder', 'folder.citeora', 'first', { mimeType: mime }),
        file('not-archive', 'x.citeora.p0', 'first'),
        file('bad/id', 'not-a-valid-id.citeora', 'first')
      ], nextCursor: 'end'
    })
    return json({ files: [file('new', 'library.citeora', 'second', { editedTime: '2025-10-01T12:00:00Z' })] })
  })
  assert.deepEqual(await client.list(), [
    { id: 'new', fileName: 'library.citeora', editedTime: '2025-10-01T12:00:00Z', size: null },
    { id: 'old', fileName: 'Old.CITEORA', editedTime: '2024-10-01T12:00:00Z', size: 43 }
  ])
  assert.equal(calls.length, 3)
  assert.equal(calls[1].url.searchParams.get('cursor'), 'A+/==')
  assert.equal(calls[2].url.searchParams.get('cursor'), 'end')
  for (const { url, options } of calls) {
    assert.equal(url.origin, origin)
    assert.equal(url.pathname, route)
    assert.equal(url.searchParams.get('containers'), 'applicationData')
    assert.equal(url.searchParams.get('pageSize'), '100')
    assert.match(url.searchParams.get('fields'), /files\/parentFolder/)
    assert.ok(!url.href.includes(token))
    assert.equal(options.method, 'GET')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers.Authorization, 'Bearer ' + token)
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(options.body, undefined)
  }
  await assert.rejects(client.download('trash', 100), /归档/)
  assert.equal(calls.length, 3)
})

test('public drive uses the configured container and GET files/{id}?form=content', async () => {
  const { client, calls } = fixture((url, _, count) => count === 1
    ? json({ files: [{ id: 'a+b=', containers: ['drive'], fileName: 'Research.citeora', size: 3 }] })
    : ok('zip'), 'drive')
  await client.list()
  assert.deepEqual(await client.download('a+b=', 3), bytes('zip'))
  assert.equal(calls[0].url.searchParams.get('containers'), 'drive')
  assert.equal(calls[1].url.href, origin + route + '/a%2Bb%3D?form=content')
  await assert.rejects(client.download('a+b=', 2), /上限/)
  assert.equal(calls.length, 2)
})

test('read-only catalog adapter follows the exact .citeora-sync parent and sibling attachment folder', async () => {
  const { client, calls } = archiveTree()
  await client.list()
  const storage = client.storage('catalog')
  assert.deepEqual(Object.keys(storage), ['get'])
  assert.deepEqual(await storage.get(library, 3), { bytes: bytes('lib'), etag: '"version"' })
  assert.deepEqual(await storage.get(manifest, 8), { bytes: bytes('{}'), etag: '"version"' })
  assert.deepEqual(await storage.get(attachment, 4), { bytes: bytes('data'), etag: '"version"' })
  assert.equal(await storage.get('attachments/missing.zip', 20), null)
  const queries = calls.map(c => c.url.searchParams.get('queryParam')).filter(Boolean)
  assert.ok(queries.includes("'sync' in parentFolder and fileName = 'manifest.json'"))
  assert.ok(queries.includes("'my-folder' in parentFolder and fileName = 'attachments'"))
  assert.ok(queries.includes("'archives' in parentFolder and fileName = 'ab12345678901234.zip'"))
  assert.ok(!calls.some(c => c.url.pathname.endsWith('/foreign-child')))
  assert.ok(calls.every(c => c.url.origin === origin && c.options.method === 'GET'))
})

test('a new instance checks metadata and container before reading a selected file', async () => {
  const { client, calls } = archiveTree()
  assert.deepEqual((await client.storage('catalog').get(attachment, 10)).bytes, bytes('data'))
  assert.equal(calls[0].url.pathname, route + '/catalog')
  assert.ok(calls[0].url.searchParams.get('fields').includes('containers'))
  await assert.rejects(client.download('unrelated', 10), /归档/)
  const other = fixture(() => json(file('abc', 'other.citeora', 'folder', { containers: ['drive'] })))
  await assert.rejects(other.client.download('abc', 1024), /归档/)
  assert.equal(other.calls.length, 1)
})

test('ambiguous or missing parent links cannot select a different library', async () => {
  const { client } = archiveTree([file('duplicate', 'attachments', 'my-folder', { mimeType: mime })])
  await assert.rejects(client.storage('catalog').get(attachment, 10), /同名/)
  const missing = fixture(() => json(file('a', 'library.citeora', 'folder', { parentFolder: ['x', 'y'] })))
  assert.equal(await missing.client.storage('a').get(attachment, 100), null)
  assert.equal(missing.calls.length, 1)
  const gone = fixture(() => new Response(null, { status: 404 }))
  assert.equal(await gone.client.storage('a').get(library, 512), null)
  await assert.rejects(gone.client.download('a', 512), /未找到/)
})

test('illegal identifiers, attachment paths and invalid resource limits never trigger network access', async () => {
  const { client, calls } = fixture(() => { throw Error('unexpected') })
  for (const id of ['../other', 'a/b', 'a?query', 'https://example.org', 'a b', "bad'id", '%2e%2e']) {
    assert.throws(() => client.storage(id), /标识/)
    await assert.rejects(client.download(id, 32), /标识/)
  }
  for (const path of ['attachments/../a.zip', 'attachments/%2e%2e.zip', 'attachments/name.pdf', '.citeora-sync/other.citeora']) {
    await assert.rejects(client.storage('catalog').get(path, 32), /路径/)
  }
  await assert.rejects(client.download('a', Infinity), /上限/)
  assert.throws(() => createDrive({ token, container: 'drive,applicationData' }), /目录/)
  assert.throws(() => createDrive({ token: 'bad\r\nheader', container: 'drive' }), /授权/)
  assert.equal(calls.length, 0)
})

test('size limits, digest mismatches and interrupted downloads cannot yield valid archives', async () => {
  for (const [extra, value, error] of [
    [{ size: 5 }, ok('tiny'), /不完整/],
    [{}, ok(Buffer.alloc(12)), /上限/],
    [{}, new Response('', { headers: { 'Content-Length': '9999999' } }), /上限/],
    [{ sha256: createHash('sha256').update('different').digest('hex') }, ok('tiny'), /校验/]
  ]) {
    const { client } = fixture((_, __, count) => count === 1 ?
      json(file('a', 'work.citeora', 'folder', extra)) : value)
    await assert.rejects(client.download('a', 6), error)
  }
})

test('incomplete pages, repeated cursors and malformed metadata fail instead of returning temporary results', async () => {
  const bad = fixture(() => json({ files: [], searchCompleted: false }))
  await assert.rejects(bad.client.list(), /完整列表/)
  const loop = fixture(() => json({ files: [], nextCursor: 'cursor' }))
  await assert.rejects(loop.client.list(), /分页/)
  assert.equal(loop.calls.length, 2)
  const malformed = fixture(() => ok('<html>Invalid</html>'))
  await assert.rejects(malformed.client.list(), /格式/)
})

test('redirects and network errors never expose authentication data or response bodies', async () => {
  for (const [reply, expected] of [
    [() => new Response(token, { status: 302, headers: { Location: 'https://other.example.org/' } }), /重定向/],
    [() => new Response(token, { status: 401 }), /授权/],
    [() => new Response(token, { status: 403 }), /权限/],
    [() => new Response(token, { status: 429 }), /频繁/],
    [() => { throw new DOMException(token, 'TimeoutError') }, /超时/],
    [() => { throw new Error(token) }, /网络/]
  ]) {
    const { client, calls } = fixture(reply)
    await assert.rejects(client.list(), e => expected.test(e.message) && !e.message.includes(token))
    assert.equal(calls.length, 1)
  }
})
