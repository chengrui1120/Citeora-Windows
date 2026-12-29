'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createCompatStorage } = require('../src/core/compat-storage.cjs')
const { startCompatDav } = require('./fixtures/compat-dav.cjs')

const archive = '.citeora-sync/library.citeora'
const manifest = '.citeora-sync/manifest.json'
const attachment = 'attachments/0123456789abcdef.zip'
const backup = '.citeora-sync/windows-backups/' + 'a'.repeat(64) + '.citeora'
const oldRoot = '/dav/Citeora/'
const buf = value => Buffer.from(value, 'utf8')

async function local(t, intercept, remoteDir = 'Citeora') {
  const service = await startCompatDav({ intercept })
  t.after(service.close)
  const storage = createCompatStorage({ ...service, remoteDir })
  return { service, storage, files: service.files }
}

function seedParts(files, name) {
  files.set(oldRoot + name + '.idx', buf('{"parts":2,"size":6}'))
  files.set(oldRoot + name + '.p0', buf('ABC'))
  files.set(oldRoot + name + '.p1', buf('DEF'))
}

test('compatibility probe is read-only and uses the configured HarmonyOS root directly', async t => {
  const operations = []
  const { storage, files } = await local(t, ({ method, path }) => {
    operations.push([method, path])
  }, '/网盘 文档/文库/')
  await storage.probe()
  assert.deepEqual(operations, [['PROPFIND', '/dav']])
  await storage.init()
  await storage.init()
  const prefix = '/dav/网盘 文档/文库/'
  for (const name of [archive, manifest, attachment, backup, 'attachments/preserved-' + '3'.repeat(64) + '.zip']) {
    assert.equal(await storage.get(name, 100), null)
    const bytes = buf('文献 ' + name.slice(0, 10))
    const etag = await storage.put(name, bytes)
    assert.match(etag, /^"[a-f0-9]{64}"$/)
    assert.deepEqual(await storage.get(name, bytes.length), { bytes, etag })
    assert.deepEqual(files.get(prefix + name), bytes)
    await assert.rejects(storage.get(name, bytes.length - 1), /大小/)
  }
  assert.equal(files.size, 5)
  assert.ok(operations.every(([method, path]) => !path.includes('Citeora-Windows-v1') && method !== 'DELETE'))
})

test('weak validators create only, and stale or missing revisions cannot overwrite content', async t => {
  const puts = []
  const { storage, files } = await local(t, ({ method, headers }) => {
    if (method === 'PUT') puts.push([headers['if-match'], headers['if-none-match']])
  })
  await storage.init()
  const first = await storage.put(archive, buf('first'), '')
  const second = await storage.put(archive, buf('second'), first)
  assert.notEqual(first, second)
  for (const expected of [first, 'W/' + second, '*', '', 'bad\r\ntag']) {
    await assert.rejects(storage.put(archive, buf('stale'), expected), error =>
      error.status === 412 && /冲突/.test(error.message))
  }
  assert.equal(files.get(oldRoot + archive).toString(), 'second')
  assert.deepEqual(puts.slice(0, 3), [[undefined, '*'], [first, undefined], [first, undefined]])
  assert.ok(puts.slice(3).every(([match, none]) => !match && none === '*'))
})

test('two clients racing one revision preserve the winner and report the other as HTTP 412', async t => {
  const { storage, service, files } = await local(t)
  const another = createCompatStorage({ ...service, remoteDir: 'Citeora' })
  await storage.init()
  const etag = await storage.put(manifest, buf('{}'))
  const writers = [storage, another]
  const values = [buf('{"version":1}'), buf('{"version":2}')]
  const results = await Promise.allSettled(writers.map((writer, i) => writer.put(manifest, values[i], etag)))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 412)
  assert.deepEqual(files.get(oldRoot + manifest), values[results.findIndex(r => r.status === 'fulfilled')])
})

test('only approved archive, manifest, content-addressed backup and attachment paths are accessible', async t => {
  let calls = 0
  const { storage } = await local(t, () => { calls++ })
  for (const name of [archive + '.idx', attachment + '.p0', '.citeora-sync/other.json',
    '.citeora-sync/windows-backups/aaa.citeora', 'attachments/file.pdf', '/attachments/valid.zip',
    'attachments/../a.zip', 'attachments/%2fescape.zip', 'attachments/CON.zip',
    'attachments/abc.zip?download=1', 'attachments/a\\b.zip', '../' + archive, '//example.org/evil']) {
    await assert.rejects(storage.get(name, 100), /路径/)
    await assert.rejects(storage.put(name, buf('bad')), /路径/)
  }
  await assert.rejects(storage.get(archive, Infinity), /上限/)
  await assert.rejects(storage.put(archive, 'not a buffer'), /二进制/)
  assert.equal(calls, 0)
  for (const server of ['http://example.org', 'https://user:pw@example.org', 'https://example.org?key=token',
    'https://example.org/%2e%2e/dav', 'file:///library']) {
    assert.throws(() => createCompatStorage({ server }), /HTTPS|路径|地址/)
  }
})

test('multipart archives and attachment ZIPs reassemble and cannot be masked by a new canonical upload', async t => {
  const { storage, files, service } = await local(t)
  await storage.init()
  for (const name of [archive, attachment]) {
    seedParts(files, name)
    assert.deepEqual(await storage.get(name, 6), { bytes: buf('ABCDEF'), etag: '' })
    await assert.rejects(storage.put(name, buf('danger')), /分片仅支持读取/)
    const next = createCompatStorage({ ...service, remoteDir: 'Citeora' })
    await assert.rejects(next.put(name, buf('danger'), ''), /分片仅支持读取/)
    assert.equal(files.has(oldRoot + name), false)
    assert.equal(files.get(oldRoot + name + '.p1').toString(), 'DEF')
  }
  assert.equal(files.size, 6)
})

test('nonempty canonical data wins over a stale split index, but interrupted uploads use the split data', async t => {
  const { storage, files } = await local(t)
  await storage.init()
  seedParts(files, archive)
  files.set(oldRoot + archive, buf(''))
  assert.deepEqual(await storage.get(archive, 6), { bytes: buf('ABCDEF'), etag: '' })
  await assert.rejects(storage.put(archive, buf('unsafe'), '"unused"'), /分片/)
  files.set(oldRoot + archive, buf('newer'))
  files.set(oldRoot + archive + '.idx', buf('{bad'))
  const canonical = await storage.get(archive, 10)
  assert.equal(canonical.bytes.toString(), 'newer')
  await storage.put(archive, buf('newest'), canonical.etag)
  assert.equal(files.get(oldRoot + archive).toString(), 'newest')
  assert.equal(files.get(oldRoot + archive + '.idx').toString(), '{bad')
})

test('malformed split data, missing pieces, oversized indexes and moving parts fail closed', async t => {
  let tamper = false
  const { storage, files } = await local(t, ({ method, path, files }) => {
    if (tamper && method === 'GET' && path.endsWith('.p1')) files.set(oldRoot + archive + '.p0', buf('XYZ'))
  })
  await storage.init()
  for (const value of ['not json', '{"parts":0,"size":1}', '{"parts":1000000000,"size":1}', '{"parts":1,"size":-12}']) {
    files.set(oldRoot + archive + '.idx', buf(value))
    await assert.rejects(storage.get(archive, 32), /分片索引/)
  }
  files.set(oldRoot + archive + '.idx', Buffer.alloc(65537))
  await assert.rejects(storage.get(archive, 32), /大小/)
  seedParts(files, archive)
  await assert.rejects(storage.get(archive, 5), /上限/)
  files.delete(oldRoot + archive + '.p1')
  await assert.rejects(storage.get(archive, 32), /不完整/)
  seedParts(files, archive)
  tamper = true
  await assert.rejects(storage.get(archive, 32), /发生变化/)
  assert.equal(files.has(oldRoot + archive), false)
})

test('redirects, authentication errors and oversized streaming responses are safe failures', async t => {
  let calls = 0
  const { storage, service } = await local(t, ({ res }) => {
    calls++
    if (calls === 1) {
      res.writeHead(307, { Location: '/dav/redirected' })
      res.end()
    } else {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' })
      res.write('1234')
      res.end('5678')
    }
    return true
  })
  await assert.rejects(storage.get(archive, 4), /重定向/)
  assert.equal(calls, 1)
  await assert.rejects(storage.get(archive, 4), /大小/)
  const wrong = createCompatStorage({ ...service, password: service.password + '-wrong' })
  await assert.rejects(wrong.get(archive, 4), error => error.status === 401 &&
    !error.message.includes(service.password) && !error.message.includes(service.user))
})

test('weak server ETags cannot be reused as replacement validators', async t => {
  const { storage } = await local(t, ({ method, headers, res }) => {
    if (method === 'GET') {
      res.writeHead(200, { ETag: 'W/"weak"' })
      res.end('{}')
      return true
    }
    if (method === 'PUT' && headers['if-none-match'] === '*') {
      res.writeHead(412)
      res.end()
      return true
    }
  })
  const result = await storage.get(manifest, 100)
  assert.equal(result.etag, '')
  await assert.rejects(storage.put(manifest, buf('change'), result.etag), /412/)
})

test('streaming PDF upload sets Content-Length and compares re-chunked readback bytes and ETag', async t => {
  const parts=[buf('head'),Buffer.alloc(201012,0x43),buf('end')]
  const combined=Buffer.concat(parts)
  let bytes=combined
  let tag, length
  const {storage,files}=await local(t,({method,path,headers,res,files})=>{
    if(path!==oldRoot+attachment)return
    if(method==='PUT')length=headers['content-length']
    if(method==='GET'&&files.has(path)){
      const actual=tag||'"'+require('node:crypto').createHash('sha256').update(combined).digest('hex')+'"'
      res.writeHead(200,{ETag:actual,'Transfer-Encoding':'chunked'})
      res.write(bytes.subarray(0,2))
      res.write(bytes.subarray(2,79010))
      res.end(bytes.subarray(79010))
      return true
    }
  })
  await storage.init()
  await storage.uploadPdf(attachment,parts)
  assert.equal(length,String(combined.length))
  assert.deepEqual(files.get(oldRoot+attachment),combined)
  await assert.rejects(storage.uploadPdf(attachment,parts),{status:412})
  for(const bad of [Buffer.alloc(combined.length),combined.subarray(0,-1),combined]){
    files.delete(oldRoot+attachment)
    bytes=bad
    if(bad===combined)tag='"wrong"'
    await assert.rejects(storage.uploadPdf(attachment,parts),/校验/)
  }
  await assert.rejects(storage.uploadPdf(archive,parts))
})

test('chunked downloads grow a single bounded buffer and return only the received bytes',async t=>{
  const bytes=Buffer.alloc(550123,0x69)
  const {storage}=await local(t,({res})=>{
    res.writeHead(200,{'Transfer-Encoding':'chunked'})
    res.write(bytes.subarray(0,23001))
    res.end(bytes.subarray(23001))
    return true
  })
  const file=await storage.get(attachment,512*1024*1024)
  assert.deepEqual(file.bytes,bytes)
  assert.equal(file.bytes.buffer.byteLength,bytes.length)
  await assert.rejects(storage.get(attachment,bytes.length-1),/大小/)
})
