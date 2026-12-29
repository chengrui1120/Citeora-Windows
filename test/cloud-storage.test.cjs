'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createStorage } = require('../src/core/cloud-storage.cjs')
const { startWebDav } = require('./fixtures/webdav.cjs')

const ROOT = 'Citeora-Windows-v1'
async function local(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'citeora-storage-test-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  return { folder, storage: createStorage({ type: 'folder', folder }) }
}
async function dav(t, intercept, remoteDir = '资料库/实验 1/') {
  const service = await startWebDav({ intercept })
  t.after(service.close)
  const storage = createStorage({ type: 'webdav', ...service, remoteDir })
  return { service, storage }
}

for (const [label, setup] of [['folder', local], ['WebDAV', dav]]) {
  test(label + ' supports bounded reads, repeated initialization and immutable writes', async t => {
    const { storage } = await setup(t)
    assert.equal(await storage.probe(), true)
    await storage.init()
    assert.deepEqual(await storage.list('objects'), [])
    assert.deepEqual(await storage.list('heads'), [])
    assert.equal(await storage.get('heads/missing.json', 32), null)
    const json = Buffer.from('{"title":"学术"}')
    const pdf = Buffer.from([0, 1, 2, 255, 254])
    assert.equal(await storage.put('heads/2025_01-A.json', json), true)
    assert.equal(await storage.put('objects/abc123.pdf', pdf), true)
    await storage.init()
    assert.equal(await storage.put('heads/2025_01-A.json', Buffer.from('change')), false)
    assert.deepEqual(await storage.get('heads/2025_01-A.json', json.length), json)
    assert.deepEqual(await storage.get('objects/abc123.pdf', pdf.length), pdf)
    await assert.rejects(storage.get('objects/abc123.pdf', pdf.length - 1), /大小/)
    assert.deepEqual(await storage.list('heads'), ['2025_01-A.json'])
    assert.deepEqual(await storage.list('objects'), ['abc123.pdf'])
  })

  test(label + ' competing writers publish exactly one complete payload', async t => {
    const { storage } = await setup(t)
    await storage.init()
    const blobs = [Buffer.alloc(128 * 1024, 0x31), Buffer.alloc(256 * 1024, 0x32)]
    const results = await Promise.all(blobs.map(data => storage.put('objects/collision.pdf', data)))
    assert.equal(results.filter(Boolean).length, 1)
    assert.deepEqual(await storage.get('objects/collision.pdf', 256 * 1024), blobs[results.indexOf(true)])
  })

  test(label + ' rejects invalid file names, reserved device paths, extensions and sizes', async t => {
    const { storage } = await setup(t)
    await storage.init()
    for (const name of [
      'objects/../file.pdf', '../foo', 'heads/Foo.PDF', 'objects/file.json',
      'heads/Foo\\file.json', 'heads/a%2fb.json', 'heads/CON.json', 'objects/aux.pdf',
      'objects/:ads.pdf', 'objects//bad.pdf', 'heads/?a.json', 'objects/.hidden.pdf',
      'heads/aa\0bb.json', 'objects/bad.pdf\n', 'heads/foo.json/extra', 'heads/file.json.'
    ]) {
      await assert.rejects(storage.get(name, 1024), /路径/)
      await assert.rejects(storage.put(name, Buffer.alloc(1)), /路径/)
    }
    await assert.rejects(storage.list('..'), /子目录/)
    await assert.rejects(storage.put('objects/file.pdf', 'text'), /二进制/)
    for (const limit of [-1, 2.5, undefined, Infinity]) {
      await assert.rejects(storage.get('heads/file.json', limit), /上限/)
    }
  })
}

test('folder probe is read-only, legacy files stay untouched, and temporary files are hidden', async t => {
  const { folder, storage } = await local(t)
  const legacy = path.join(folder, 'library.json')
  await fs.writeFile(legacy, 'legacy')
  await storage.probe()
  assert.deepEqual(await fs.readdir(folder), ['library.json'])
  await storage.init()
  const target = path.join(folder, ROOT, 'heads')
  await fs.writeFile(path.join(target, '.part-other-device'), 'incomplete')
  await storage.put('heads/test.json', Buffer.from('{}'))
  assert.deepEqual(await storage.list('heads'), ['test.json'])
  assert.deepEqual((await fs.readdir(target)).sort(), ['.part-other-device', 'test.json'])
  assert.equal(await fs.readFile(legacy, 'utf8'), 'legacy')
})

test('folder storage refuses directory links pointing outside its own tree', async t => {
  const { folder, storage } = await local(t)
  const other = path.join(folder, 'other')
  await fs.mkdir(other)
  await fs.symlink(other, path.join(folder, ROOT), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(storage.init(), /子目录/)
  await assert.rejects(storage.put('heads/test.json', Buffer.from('{}')), /子目录/)
  assert.deepEqual(await fs.readdir(other), [])
})

test('WebDAV requires HTTPS outside loopback and accepts only plain directory segments', () => {
  const make = (server, remoteDir) => createStorage({ type: 'webdav', server, remoteDir })
  for (const invalid of [
    'http://example.com/', 'http://localhost.example.com/', 'http://127.0.0.2/',
    'file:///dav', 'https://name:secret@example.org/dav', 'https://example.org/?path=/dav',
    'https://example.org/#abc', 'https://example.org/../a', 'https://example.org/%2e%2e/x'
  ]) assert.throws(() => make(invalid), /地址|路径|HTTPS/)
  for (const invalid of ['..', 'a/../b', 'a\\b', 'a#b', '%2e%2e', 'file://evil', 'a?key']) {
    assert.throws(() => make('https://example.org/', invalid), /目录/)
  }
  for (const server of ['https://example.org/dav', 'http://localhost/', 'http://[::1]/', 'http://127.0.0.1:9999/']) {
    assert.doesNotThrow(() => make(server, '/我的论文/'))
  }
  assert.throws(() => createStorage({ type: 'folder', folder: 'relative' }), /绝对路径/)
  assert.throws(() => createStorage({ type: 'other' }), /存储类型/)
})

test('WebDAV probe does not write and init creates only nested application directories', async t => {
  const calls = []
  const { storage } = await dav(t, ({ method, path }) => { calls.push([method, path]) })
  await storage.probe()
  assert.deepEqual(calls, [['PROPFIND', '/dav']])
  await storage.init()
  assert.deepEqual(calls.slice(1).map(c => c[1]), [
    '/dav/资料库', '/dav/资料库/实验 1', '/dav/资料库/实验 1/' + ROOT,
    '/dav/资料库/实验 1/' + ROOT + '/heads', '/dav/资料库/实验 1/' + ROOT + '/objects'
  ])
  assert.ok(calls.slice(1).every(c => c[0] === 'MKCOL'))
})

test('WebDAV authentication failures, malformed responses and redirects do not expose credentials', async t => {
  let mode = 'redirect'
  let requests = 0
  const { service, storage } = await dav(t, ({ res }) => {
    requests++
    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/dav/somewhere-else' })
      res.end()
    } else {
      res.writeHead(207)
      res.end(mode === 'invalid' ? '<html>Login</html>' : '<!DOCTYPE x><multistatus/>')
    }
    return true
  })
  await assert.rejects(storage.probe(), /重定向/)
  assert.equal(requests, 1)
  mode = 'invalid'
  await assert.rejects(storage.probe(), /目录信息/)
  mode = 'doctype'
  await assert.rejects(storage.probe(), /目录信息/)
  const bad = createStorage({ ...service, type: 'webdav', password: service.password + '-wrong' })
  await assert.rejects(bad.probe(), error => {
    assert.match(error.message, /验证失败/)
    assert.ok(!error.message.includes(service.password) && !error.message.includes(service.user))
    return true
  })
})

test('WebDAV filters nested, foreign, unrelated and invalid object names', async t => {
  const folder = '/dav/' + ROOT + '/heads/'
  const { storage } = await dav(t, ({ res }) => {
    const entries = [folder, folder + 'valid.json', folder + 'valid.json', folder + 'bad.pdf',
      'https://example.org' + folder + 'a.json', folder + 'dir/foo.json', folder + '%2fescape.json',
      '/dav/not-our-data.json', folder + 'folder.json/']
    res.writeHead(207, { 'Content-Type': 'application/xml' })
    res.end('<multistatus xmlns="DAV:">' + entries.map(href =>
      '<response><href>' + href + '</href></response>').join('') + '</multistatus>')
    return true
  }, '')
  assert.deepEqual(await storage.list('heads'), ['valid.json'])
})

test('WebDAV enforces size limits on responses without Content-Length', async t => {
  const { storage } = await dav(t, ({ method, res }) => {
    if (method !== 'GET') return
    res.writeHead(200, { 'Transfer-Encoding': 'chunked' })
    res.write(Buffer.alloc(80))
    res.end(Buffer.alloc(80))
    return true
  })
  await assert.rejects(storage.get('heads/chunked.json', 100), /大小/)
})
test('Cloud folders that block hard links use exclusive copy without overwriting files', async t=>{
  const {storage}=await local(t)
  await storage.init()
  t.mock.method(fs,'link',async()=>{throw Object.assign(new Error('Cloud file provider'),{code:'EPERM'})})
  const value=Buffer.from('{"schema":1}')
  assert.equal(await storage.put('heads/immutable.json',value),true)
  assert.equal(await storage.put('heads/immutable.json',Buffer.from('other')),false)
  assert.deepEqual(await storage.get('heads/immutable.json',128),value)
})
