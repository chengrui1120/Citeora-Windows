'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createCompatStorage } = require('../src/core/compat-storage.cjs')
const { publishReaders } = require('../src/core/reader-publish.cjs')
const { startCompatDav } = require('./fixtures/compat-dav.cjs')

const root = '/dav/Citeora/'
const archive = '.citeora-sync/library.citeora'
const original = Buffer.from('original catalog')
const revised = Buffer.from('updated catalog with highlights')
const rival = Buffer.from('other reader')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const tag = bytes => '"' + hash(bytes) + '"'
const backup = '.citeora-sync/windows-backups/' + hash(original) + '.citeora'

async function local(t, intercept) {
  let ready = false
  const requests = []
  const service = await startCompatDav({ intercept(args) {
    if (!ready) return
    const { path, method, headers } = args
    requests.push({ path: path.slice(root.length), method, match: headers['if-match'], none: headers['if-none-match'] })
    return intercept?.(args)
  } })
  t.after(service.close)
  const storage = createCompatStorage({ ...service, remoteDir: 'Citeora' })
  // Start with only the control directory present, as on a HarmonyOS-only
  // installation. The publishing code must create the backup directory.
  const auth = 'Basic ' + Buffer.from(service.user + ':' + service.password).toString('base64')
  for (const dir of ['Citeora/', 'Citeora/.citeora-sync/']) {
    const response = await fetch(service.server + dir, {
      method: 'MKCOL', headers: { Authorization: auth }, redirect: 'error'
    })
    assert.equal(response.status, 201)
  }
  const { files } = service
  files.set(root + archive, Buffer.from(original))
  const previous = await storage.get(archive, 1024)
  ready = true
  const writes = path => requests.filter(op => op.method === 'PUT' && (!path || op.path === path))
  return { storage, previous, files, requests, writes }
}

function respond(res, status, body = '', headers = {}) {
  res.writeHead(status, headers)
  res.end(body)
  return true
}

test('backup, negative If-Match probe and final archive check precede the single guarded replacement', async t => {
  const { storage, previous, files, requests, writes } = await local(t)
  const manifest = root + '.citeora-sync/manifest.json'
  const attachment = root + 'attachments/123.zip'
  files.set(manifest, Buffer.from('{}'))
  files.set(attachment, Buffer.from('original PDF'))
  const result = await publishReaders(storage, previous, revised)
  assert.deepEqual(result, { changed: true, etag: tag(revised), backupPath: backup })
  assert.deepEqual(files.get(root + backup), original)
  assert.deepEqual(files.get(root + archive), revised)
  assert.equal(files.get(manifest).toString(), '{}')
  assert.equal(files.get(attachment).toString(), 'original PDF')
  assert.equal(files.size, 4)
  assert.equal(writes().length, 3)
  assert.deepEqual(writes(backup)[0], { path: backup, method: 'PUT', none: '*', match: undefined })
  assert.match(writes(backup)[1].match, /^"[^"]+"$/)
  assert.notEqual(writes(backup)[1].match, tag(original))
  assert.deepEqual(writes(archive), [{ path: archive, method: 'PUT', match: tag(original), none: undefined }])
  assert.deepEqual(requests.filter(op => ['GET', 'PUT'].includes(op.method)).map(op => [op.method, op.path]), [
    ['GET', archive], ['GET', backup], ['PUT', backup], ['GET', backup], ['PUT', backup],
    ['GET', backup], ['GET', archive], ['PUT', archive], ['GET', archive]
  ])
  assert.ok(requests.every(op => op.path === archive || op.path === backup || op.path === '.citeora-sync/windows-backups'))
})

test('unchanged catalog only verifies the current version', async t => {
  const { storage, previous, requests } = await local(t)
  assert.deepEqual(await publishReaders(storage, previous, original),
    { changed: false, etag: previous.etag, backupPath: '' })
  assert.deepEqual(requests.map(r => [r.method, r.path]), [['GET', archive]])
})

test('malformed or weak ETags and invalid data never reach the server', async t => {
  const { storage, previous, requests } = await local(t)
  for (const etag of ['', undefined, '*', 'plain', 'W/"rev"', '"a", "b"', '"a\r\nb"', '"a" ']) {
    await assert.rejects(publishReaders(storage, { ...previous, etag }, revised), /强 ETag/)
  }
  for (const bytes of [Buffer.alloc(0), 'data', null]) {
    await assert.rejects(publishReaders(storage, previous, bytes), /文库内容/)
    await assert.rejects(publishReaders(storage, { ...previous, bytes }, revised), /文库内容/)
  }
  await assert.rejects(publishReaders({ get: storage.get }, previous, revised), /条件写入/)
  assert.equal(requests.length, 0)
})

test('matching ETag alone or matching bytes alone do not authorize a write', async t => {
  const { storage, previous, files, writes } = await local(t)
  await assert.rejects(publishReaders(storage, { ...previous, etag: '"stale"' }, revised), { status: 412 })
  await assert.rejects(publishReaders(storage, { ...previous, bytes: rival }, revised), { status: 412 })
  files.delete(root + archive)
  await assert.rejects(publishReaders(storage, previous, revised), { status: 412 })
  assert.equal(writes().length, 0)
})

test('an existing valid backup is reused, including when its creation races another session', async t => {
  for (const concurrent of [true, false]) {
    const { storage, previous, files, writes } = await local(t, ({ path, method, headers, files }) => {
      if (concurrent && path === root + backup && method === 'PUT' && headers['if-none-match']) {
        files.set(path, original)
      }
    })
    if (!concurrent) {
      await storage.initBackups()
      files.set(root + backup, original)
    }
    const result = await publishReaders(storage, previous, revised)
    assert.equal(result.changed, true)
    assert.equal(writes(backup).length, concurrent ? 2 : 1)
    assert.deepEqual(files.get(root + backup), original)
  }
})

test('a damaged existing backup is never overwritten', async t => {
  const { storage, previous, files, writes } = await local(t)
  files.set(root + backup, rival)
  await assert.rejects(publishReaders(storage, previous, revised), /备份内容/)
  assert.equal(writes().length, 0)
  assert.deepEqual(files.get(root + backup), rival)
  assert.deepEqual(files.get(root + archive), original)
})

test('an acknowledgement without retrievable backup bytes is insufficient', async t => {
  const { storage, previous, files, writes } = await local(t, ({ method, path, res }) => {
    if (method === 'PUT' && path === root + backup) return respond(res, 201)
  })
  await assert.rejects(publishReaders(storage, previous, revised), /备份内容/)
  assert.equal(writes(archive).length, 0)
  assert.deepEqual(files.get(root + archive), original)
})

test('ignored If-Match or unexpected probe error leaves the archive unchanged', async t => {
  for (const status of [204, 403, 409, 503]) {
    const { storage, previous, files, writes } = await local(t, ({ method, path, headers, res }) => {
      if (method === 'PUT' && path === root + backup && headers['if-match']) return respond(res, status)
    })
    await assert.rejects(publishReaders(storage, previous, revised), /If-Match/)
    assert.equal(writes(archive).length, 0)
    assert.deepEqual(files.get(root + archive), original)
    assert.deepEqual(files.get(root + backup), original)
  }
})

test('tampered backup or changed cloud catalog during the probe blocks the live PUT', async t => {
  for (const changed of [backup, archive]) {
    const { storage, previous, files, writes } = await local(t, ({ method, path, headers, files }) => {
      if (method === 'PUT' && path === root + backup && headers['if-match']) files.set(root + changed, rival)
    })
    await assert.rejects(publishReaders(storage, previous, revised), /变化/)
    assert.equal(writes(archive).length, 0)
    assert.deepEqual(files.get(root + changed), rival)
  }
})

test('an edit between final GET and PUT wins atomically without a retry', async t => {
  const { storage, previous, files, writes } = await local(t, ({ method, path, files }) => {
    if (path === root + archive && method === 'PUT') files.set(path, rival)
  })
  await assert.rejects(publishReaders(storage, previous, revised), { status: 412, backupPath: backup })
  assert.equal(writes(archive).length, 1)
  assert.deepEqual(files.get(root + archive), rival)
  assert.deepEqual(files.get(root + backup), original)
})

test('unconfirmed writes and failed readbacks report the backup without rolling back or forcing a second write', async t => {
  for (const issue of ['put', 'get', 'changed', 'weak', 'wrong-tag']) {
    let submitted = false
    const { storage, previous, files, writes } = await local(t, ({ method, path, files, res }) => {
      if (path !== root + archive) return
      if (method === 'PUT') {
        submitted = true
        if (issue === 'put') return respond(res, 500)
      } else if (submitted && method === 'GET') {
        if (issue === 'get') return respond(res, 503)
        if (issue === 'changed') files.set(path, rival)
        if (issue === 'weak') return respond(res, 200, revised, { ETag: 'W/"weak"' })
        if (issue === 'wrong-tag') return respond(res, 200, revised, { ETag: '"other"' })
      }
    })
    await assert.rejects(publishReaders(storage, previous, revised), e =>
      e.backupPath === backup && e.message.includes(backup) && /未自动/.test(e.message))
    assert.equal(writes(archive).length, 1)
    assert.deepEqual(files.get(root + archive), issue === 'put' ? original : issue === 'changed' ? rival : revised)
    assert.deepEqual(files.get(root + backup), original)
  }
})

test('GET confirms a PUT with no returned ETag, using snapshots independent of caller mutations', async t => {
  const { storage, previous, files } = await local(t)
  const put = storage.put
  storage.put = async (...args) => {
    await put(...args)
    return ''
  }
  const next = Buffer.from(revised)
  const pending = publishReaders(storage, previous, next)
  previous.bytes.fill(0)
  previous.etag = '"changed"'
  next.fill(0)
  assert.deepEqual(await pending, { changed: true, etag: tag(revised), backupPath: backup })
  assert.deepEqual(files.get(root + archive), revised)
  assert.deepEqual(files.get(root + backup), original)
})
