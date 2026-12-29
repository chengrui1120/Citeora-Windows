'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')

const repo = 'chengrui1120/Citeora-Windows'
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest'
const releases = 'https://github.com/' + repo + '/releases/'
const assetHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'])
const maxMetadata = 2 * 1024 * 1024
const maxInstaller = 512 * 1024 * 1024
const messages = {
  UPDATE_NETWORK: '无法连接 GitHub，请检查网络后重试。',
  UPDATE_RELEASE: '未找到可用的 Windows 安装包，请稍后重新检查更新。',
  UPDATE_VERIFY: '安装包校验失败，请重新下载。',
  UPDATE_STORAGE: '无法保存安装包，请检查磁盘空间和文件夹权限。'
}
const failure = code => Object.assign(new Error(messages[code]), { code })
function versionOf(tag) {
  if (typeof tag !== 'string' || !/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) return null
  const version = tag.replace(/^v/, '')
  return version.split('.').every(n => Number.isSafeInteger(Number(n))) ? version : null
}
function newer(version, current) {
  const next = version.split('.').map(Number), now = current.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (next[i] !== now[i]) return next[i] > now[i]
  return false
}

const fileName = version => 'Citeora-Setup-' + version + '-x64.exe'
const validDigest = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/i.test(value)
function installer(release, current) {
  if (!release || typeof release.tag_name !== 'string') throw failure('UPDATE_RELEASE')
  const version = versionOf(release.tag_name)
  if (!version || release.draft || release.prerelease || !newer(version, current)) return null
  const name = fileName(version)
  const url = releases + 'download/' + release.tag_name + '/' + name
  const assets = Array.isArray(release.assets) ? release.assets.filter(a => a?.name === name) : []
  const asset = assets[0]
  if (assets.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxInstaller ||
      !validDigest(asset.digest)) throw failure('UPDATE_RELEASE')
  return { version, name, url, size: asset.size, digest: asset.digest.slice(7).toLowerCase() }
}

function request(fetchImpl, url, signal, accept) {
  return fetchImpl(url, {
    signal, redirect: 'manual', credentials: 'omit',
    headers: { 'User-Agent': 'Citeora-Windows', Accept: accept }
  })
}

// Only the pinned download URL may redirect, and only to GitHub's asset servers.
async function requestAsset(fetchImpl, url, signal) {
  for (let hop = 0; hop <= 3; hop++) {
    const response = await request(fetchImpl, url, signal, 'application/octet-stream')
    if (response.status === 200 && response.body) return response
    await response.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(response.status)) throw failure('UPDATE_NETWORK')
    const location = response.headers.get('location')
    if (!location || !URL.canParse(location, url)) throw failure('UPDATE_RELEASE')
    const next = new URL(location, url)
    if (next.protocol !== 'https:' || next.username || next.password || next.port || !assetHosts.has(next.hostname)) {
      throw failure('UPDATE_RELEASE')
    }
    url = next.href
  }
  throw failure('UPDATE_RELEASE')
}

async function readMetadata(response) {
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw failure('UPDATE_NETWORK')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxMetadata) throw failure('UPDATE_RELEASE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

// The public release page remains available when the unauthenticated API is
// rate-limited. Read only the exact tag redirect and that asset's own digest.
async function lookupPage(fetchImpl, current) {
  const signal = AbortSignal.timeout(15000)
  const latestPage = await request(fetchImpl, releases + 'latest', signal, 'text/html')
  await latestPage.body?.cancel()
  const href = latestPage.headers.get('location'), prefix = releases + 'tag/'
  if (![301, 302, 303, 307, 308].includes(latestPage.status)) throw failure('UPDATE_NETWORK')
  if (!href?.startsWith(prefix)) throw failure('UPDATE_RELEASE')
  const tag = href.slice(prefix.length), version = versionOf(tag)
  if (!version || !newer(version, current)) return null
  const html = await readMetadata(await request(fetchImpl, releases + 'expanded_assets/' + tag, signal, 'text/html'))
  const name = fileName(version), url = releases + 'download/' + tag + '/' + name
  const $ = require('cheerio/slim').load(html)
  const links = $('a[href="' + new URL(url).pathname + '"]')
  const copies = links.closest('li').find('clipboard-copy[value^="sha256:"]')
  const digest = copies.attr('value')
  if (links.length !== 1 || copies.length !== 1 || !validDigest(digest)) throw failure('UPDATE_RELEASE')
  return { version, name, url, size: null, digest: digest.slice(7).toLowerCase() }
}

async function lookup(fetchImpl, current) {
  let text
  try {
    const response = await request(fetchImpl, latest, AbortSignal.timeout(15000), 'application/vnd.github+json')
    if (response.status < 500 && ![200, 403, 429].includes(response.status)) {
      await response.body?.cancel()
      throw failure('UPDATE_RELEASE')
    }
    text = await readMetadata(response)
  } catch (error) {
    if (error?.code === 'UPDATE_RELEASE') throw error
    return lookupPage(fetchImpl, current)
  }
  let release
  try { release = JSON.parse(text) }
  catch { throw failure('UPDATE_RELEASE') }
  return installer(release, current)
}

async function verifyStream(stream, asset, write) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > (asset.size ?? maxInstaller)) throw failure('UPDATE_VERIFY')
    hash.update(chunk)
    if (write) await write(chunk, size)
  }
  if (!size || (asset.size !== null && size !== asset.size) || hash.digest('hex') !== asset.digest) throw failure('UPDATE_VERIFY')
  return size
}

async function transfer(fetchImpl, root, asset, onProgress) {
  const signal = AbortSignal.timeout(15 * 60 * 1000)
  const response = await requestAsset(fetchImpl, asset.url, signal)
  const length = response.headers.get('content-length')
  const declared = length !== null && !response.headers.has('content-encoding') ? Number(length) : null
  if (declared !== null && (!Number.isSafeInteger(declared) || declared <= 0 || declared > maxInstaller ||
      (asset.size !== null && declared !== asset.size))) {
    await response.body.cancel()
    throw failure('UPDATE_VERIFY')
  }
  const total = asset.size ?? declared
  let folder, last = -1, size
  const progress = n => {
    if (last === n) return
    last = n
    try { onProgress?.(n) } catch { /* The window may have closed. */ }
  }
  try {
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    folder = await fs.mkdtemp(path.join(root, 'setup-'))
    const partial = path.join(folder, 'download.part')
    const file = await fs.open(partial, 'wx', 0o600)
    try {
      progress(0)
      size = await verifyStream(response.body, { ...asset, size: total }, async (chunk, count) => {
        await file.writeFile(chunk)
        if (total) progress(Math.min(99, Math.floor(count * 100 / total)))
      })
    } finally { await file.close() }
    const filePath = path.join(folder, asset.name)
    await fs.rename(partial, filePath)
    progress(100)
    return { ...asset, filePath, size }
  } catch (error) {
    await response.body.cancel().catch(() => {})
    if (folder) {
      await fs.unlink(path.join(folder, 'download.part')).catch(() => {})
      await fs.rmdir(folder).catch(() => {})
    }
    if (error.code === 'UPDATE_VERIFY') throw error
    throw failure(signal.aborted || error instanceof TypeError ? 'UPDATE_NETWORK' : 'UPDATE_STORAGE')
  }
}

// The renderer gets only the version and size. It never supplies a path, URL or digest.
function createUpdater({ current, directory, fetchImpl = globalThis.fetch }) {
  const installed = versionOf(current), root = path.resolve(directory)
  if (!installed) throw failure('UPDATE_RELEASE')
  let available, checking, downloading, ready
  const summary = () => available && { version: available.version, size: available.size }
  const networkError = error => { throw failure(Object.hasOwn(messages, error?.code) ? error.code : 'UPDATE_NETWORK') }
  async function check() {
    if (downloading) return summary()
    if (!checking) {
      available = null
      checking = lookup(fetchImpl, installed).then(asset => {
        available = asset
        return summary()
      }).catch(networkError).finally(() => { checking = null })
    }
    return checking
  }
  async function download(version, onProgress) {
    if (!available || version !== available.version) throw failure('UPDATE_RELEASE')
    if (!downloading) {
      const asset = available
      ready = null
      downloading = transfer(fetchImpl, root, asset, onProgress).then(saved => {
        ready = saved
        return saved.filePath
      }).catch(networkError).finally(() => { downloading = null })
    }
    return downloading
  }
  async function verify(version) {
    const saved = ready
    if (!saved || version !== saved.version || available?.version !== version || saved.digest !== available.digest) {
      throw failure('UPDATE_VERIFY')
    }
    try {
      const info = await fs.lstat(saved.filePath)
      if (!info.isFile() || info.size !== saved.size) throw failure('UPDATE_VERIFY')
      const handle = await fs.open(saved.filePath, 'r')
      try { await verifyStream(handle.createReadStream({ autoClose: false }), saved) }
      finally { await handle.close() }
      if (ready !== saved || available?.version !== version || available.digest !== saved.digest) throw failure('UPDATE_VERIFY')
      return saved.filePath
    } catch { throw failure('UPDATE_VERIFY') }
  }
  return { check, download, verify }
}

module.exports = { createUpdater }
