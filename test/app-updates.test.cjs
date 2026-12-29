'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { createUpdater } = require('../src/core/app-updates.cjs')

const base = 'https://github.com/chengrui1120/Citeora-Windows/releases/'
const latest = 'https://api.github.com/repos/chengrui1120/Citeora-Windows/releases/latest'
const version = '2.10.0', tag = 'v' + version, name = 'Citeora-Setup-' + version + '-x64.exe'
const url = base + 'download/' + tag + '/' + name
const bytes = Buffer.from('simulated installer contents')
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const asset = { name, state: 'uploaded', size: bytes.length, digest, browser_download_url: url }
const release = { tag_name: tag, prerelease: false, draft: false, assets: [asset] }
const redirect = location => new Response(null, { status: 302, headers: { location } })
const expected = { version, size: bytes.length }
const api = (fetchImpl, directory = os.tmpdir()) => createUpdater({ current: '2.9.9', directory, fetchImpl })
const check = metadata => api(async () => Response.json(metadata)).check()
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'citeora-test-updates-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('only newer stable numeric tags qualify, with optional v and exact EXE path', async () => {
  assert.deepEqual(await check(release), expected)
  assert.deepEqual(await check({ ...release, tag_name: version,
    assets: [{ ...asset, browser_download_url: url.replace(tag, version) }] }), expected)
  for (const tag_name of ['2.9.9', '1.100.0', 'v2.10.0-rc1', '2.010.0', '2.10', '2.10.0/file', 'main']) {
    assert.equal(await check({ ...release, tag_name }), null)
  }
  assert.equal(await check({ ...release, prerelease: true }), null)
  assert.equal(await check({ ...release, draft: true }), null)
  for (const assets of [[], [asset, asset], [{ ...asset, name: 'other.exe' }], [{ ...asset, state: 'open' }],
    [{ ...asset, size: 0 }], [{ ...asset, size: 512 * 1024 * 1024 + 1 }], [{ ...asset, digest: null }],
    [{ ...asset, digest: 'sha256:abcd' }], [{ ...asset, browser_download_url: url.replace('Citeora-Windows', 'Citeora') }]]) {
    await assert.rejects(check({ ...release, assets }), { code: 'UPDATE_RELEASE' })
  }
  await assert.rejects(api(async () => new Response(' '.repeat(2 * 1024 * 1024 + 1))).check(), { code: 'UPDATE_RELEASE' })
})

test('parallel checks and downloads share work, only verified bytes reach the EXE, and launch rechecks the file', async t => {
  const folder = await temp(t), seen = [], progress = []
  const cdn = 'https://release-assets.githubusercontent.com/test'
  const updater = api(async (link, options) => {
    seen.push(link)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.credentials, 'omit')
    assert.ok(options.signal instanceof AbortSignal)
    if (link === latest) return Response.json(release)
    if (link === url) return redirect(cdn)
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 10))
        controller.enqueue(bytes.subarray(10))
        controller.close()
      }
    }))
  }, folder)
  await assert.rejects(updater.download(version), { code: 'UPDATE_RELEASE' })
  assert.deepEqual(await Promise.all([updater.check(), updater.check()]), [expected, expected])
  await assert.rejects(updater.download('../other.exe'), { code: 'UPDATE_RELEASE' })
  await assert.rejects(updater.verify(version), { code: 'UPDATE_VERIFY' })
  const [a, b] = await Promise.all([updater.download(version, n => progress.push(n)), updater.download(version)])
  assert.deepEqual(seen, [latest, url, cdn])
  assert.equal(a, b)
  assert.equal(path.dirname(path.dirname(a)), folder)
  assert.equal(path.basename(a), name)
  assert.deepEqual(await fs.readdir(path.dirname(a)), [name])
  assert.deepEqual(await fs.readFile(a), bytes)
  assert.equal(progress[0], 0)
  assert.ok(progress[1] > 0 && progress[1] < 100)
  assert.equal(progress.at(-1), 100)
  assert.equal(await updater.verify(version), a)
  await assert.rejects(updater.verify('0.1.0'), { code: 'UPDATE_VERIFY' })
  await fs.writeFile(a, Buffer.alloc(bytes.length))
  await assert.rejects(updater.verify(version), { code: 'UPDATE_VERIFY' })
})

test('bad downloads are rejected without leaving files or following untrusted redirects', async t => {
  const folder = await temp(t)
  for (const response of [new Response(bytes.subarray(1)), new Response(Buffer.alloc(bytes.length)),
    new Response(Buffer.concat([bytes, bytes])), new Response(bytes, { headers: { 'content-length': '1' } })]) {
    const updater = api(async link => link === latest ? Response.json(release) : response, folder)
    await updater.check()
    await assert.rejects(updater.download(version), { code: 'UPDATE_VERIFY' })
    assert.deepEqual(await fs.readdir(folder), [])
  }
  for (const location of ['https://example.org/package', 'http://release-assets.githubusercontent.com/a',
    'https://user@objects.githubusercontent.com/a', 'https://release-assets.githubusercontent.com:8080/a']) {
    const seen = []
    const updater = api(async link => {
      seen.push(link)
      return link === latest ? Response.json(release) : redirect(location)
    }, folder)
    await updater.check()
    await assert.rejects(updater.download(version), { code: 'UPDATE_RELEASE' })
    assert.deepEqual(seen, [latest, url])
  }
  assert.deepEqual(await fs.readdir(folder), [])
})

const copy = '<clipboard-copy value="' + digest + '"></clipboard-copy>'
const link = '<a href="' + new URL(url).pathname + '">download</a>'
const row = '<li>' + link + copy + '</li>'
function pages({ status = 403, location = base + 'tag/' + tag, html = row, body = bytes, folder, seen = [] } = {}) {
  return api(async address => {
    seen.push(address)
    if (address === latest) {
      if (status === 0) throw new TypeError('offline')
      return new Response(null, { status })
    }
    if (address === base + 'latest') return redirect(location)
    if (address === base + 'expanded_assets/' + tag) return new Response(html)
    if (address === url) return new Response(body)
    throw new Error('Unexpected request')
  }, folder)
}

test('public release fallback uses the exact asset row and enforces its digest without content length', async t => {
  const folder = await temp(t), seen = []
  const updater = pages({ folder, seen })
  assert.deepEqual(await updater.check(), { version, size: null })
  assert.deepEqual(seen, [latest, base + 'latest', base + 'expanded_assets/' + tag])
  const downloaded = await updater.download(version)
  assert.equal(await updater.verify(version), downloaded)
  const bad = pages({ folder, status: 429, body: Buffer.from('unrelated') })
  await bad.check()
  await assert.rejects(bad.download(version), { code: 'UPDATE_VERIFY' })
  assert.deepEqual(await fs.readdir(folder), [path.basename(path.dirname(downloaded))])
  assert.equal(await pages({ status: 0, location: base + 'tag/2.9.9' }).check(), null)
})

test('fallback rejects cross-repository tags and missing, misplaced or ambiguous digests', async () => {
  const seen = []
  await assert.rejects(pages({ status: 404, seen }).check(), { code: 'UPDATE_RELEASE' })
  assert.deepEqual(seen, [latest])
  await assert.rejects(pages({ location: 'https://github.com/another/project/releases/tag/' + tag }).check(),
    { code: 'UPDATE_RELEASE' })
  for (const html of [row + row, '<li>' + link + '</li><li>' + copy + '</li>',
    '<li>' + link + copy + copy + '</li>', row.replace(digest, 'sha256:bad')]) {
    await assert.rejects(pages({ html }).check(), { code: 'UPDATE_RELEASE' })
  }
})

test('an unsuccessful recheck invalidates a previous update offer and omits service errors', async () => {
  let connected = true
  const updater = api(async () => {
    if (connected) return Response.json(release)
    throw new TypeError('network diagnostics')
  })
  assert.deepEqual(await updater.check(), expected)
  connected = false
  await assert.rejects(updater.check(), error => error.code === 'UPDATE_NETWORK' && !error.message.includes('diagnostics'))
  await assert.rejects(updater.download(version), { code: 'UPDATE_RELEASE' })
})
