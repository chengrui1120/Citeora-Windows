'use strict'

// Run with node test/dav-ui-smoke.cjs [path-to-Citeora.exe].
// Only a new profile, synthetic papers and a loopback WebDAV fixture are used.
const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { startCompatDav } = require('./fixtures/compat-dav.cjs')
const { fixture } = require('./fixtures/cloud-pdf.cjs')
const { createCompatStorage } = require('../src/core/compat-storage.cjs')
const { encodeCatalog, decodeCatalog } = require('../src/core/compat-catalog.cjs')
const { encodePdf, zipPaths } = require('../src/core/compat-pdf.cjs')
const { patchReaders } = require('../src/core/compat-reader-wire.cjs')
const { pdfHash } = require('../src/core/library.cjs')

const root = path.resolve('.scratch', 'dav-ui-' + Date.now())
const profile = path.join(root, 'profile')
const catalog = '/dav/Citeora/.citeora-sync/library.citeora'
const writes = [], errors = []
fs.mkdirSync(profile, { recursive: true })
let app, p, dav
const call = (...args) => p.evaluate(a => window.citeora.call(...a), args)
const status = () => call('cloudStatus')
const click = selector => p.locator(selector).first().click()
const cloud = async () => {
  await click('footer [data-do=cloud]')
  await p.locator('#cloudHeading').waitFor()
}
const dismiss = async () => {
  await p.keyboard.press('Escape')
  await p.locator('#modal').waitFor({ state: 'hidden' })
}
const remote = () => decodeCatalog(dav.files.get(catalog))
const remoteTitles = () => remote().items.map(x => x.title)
const shot = name => p.locator('#modal').screenshot({ path: path.join(root, name + '.png'), scale: 'css' })

async function seed() {
  dav = await startCompatDav({ intercept: ({ method, path }) => {
    if (method === 'PUT' || method === 'DELETE') writes.push(path)
  } })
  await createCompatStorage({ ...dav, remoteDir: 'Citeora' }).init()
  const pdf = fixture('from-harmony')
  const item = {
    id: 6, doi: '10.1000/dav-a', title: 'Harmony research', year: 2026, hash: pdfHash(pdf),
    tags: ['mobile'], notes: 'From the other device', collectionIds: [2],
    reader: { currentPage: 1, totalPages: 1, lastReadTime: 200, annotations: [
      { id: 'one', type: 'note', text: 'First note', page: 1, x: .1, y: .3, color: '#ffff00' }
    ] }
  }
  dav.files.set(catalog, encodeCatalog({ collections: [{ id: 2, name: 'Reading' }], items: [item] }))
  const wireItem = remote().items[0]
  dav.files.set('/dav/Citeora/' + zipPaths(wireItem)[0], encodePdf(wireItem, pdf))
}

async function launch() {
  const exe = process.argv[2]
  app = await _electron.launch({ executablePath: exe ? path.resolve(exe) : require('electron'),
    args: [...(exe ? [] : ['.']), '--user-data-dir=' + profile, '--disable-gpu'], timeout: 25000 })
  p = await app.firstWindow()
  p.setDefaultTimeout(12000)
  p.on('pageerror', e => errors.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal((await call('info')).root, path.join(profile, 'Library'))
}

async function paper(title, doi) {
  await p.keyboard.press('Control+n')
  await p.fill('#modal [name=title]', title)
  await p.fill('#modal [name=doi]', doi)
  await p.fill('#modal [name=tags]', 'local')
  await p.fill('#modal [name=notes]', 'Windows notes')
  await click('#modal [type=submit]')
  await p.locator('.row', { hasText: title }).waitFor()
}

async function synchronized(since = 0) {
  const deadline = Date.now() + 45000
  let value
  do {
    value = await status()
    if (value.lastSync > since && !value.busy) return value
    if (!value.busy && value.lastMessage?.startsWith('上次未完成')) throw Error(value.lastMessage)
    await delay(150)
  } while (Date.now() < deadline)
  throw Error('Timed out waiting for sync. ' + value.lastMessage)
}

async function run() {
  console.log('WebDAV UI test', root)
  await seed()
  await launch()
  await paper('Windows research', '10.1000/dav-b')
  // A preexisting Windows configuration must not opt in to HarmonyOS.
  await call('cloudSave', { type: 'webdav', server: dav.server, user: dav.user,
    password: dav.password, remoteDir: 'Citeora', auto: true })
  await cloud()
  assert.ok(await p.isChecked('#windowsSync'))
  assert.ok(await p.isChecked('#cloudAuto'))
  assert.match(await p.innerText('#cloudDestination'), /Citeora-Windows-v1/)
  await click('#harmonySync')
  assert.ok(!await p.isChecked('#cloudAuto'))
  assert.ok(await p.isDisabled('#runCloud'))
  assert.ok(await p.isVisible('#pullLegacy') && await p.isVisible('#syncReading'))
  assert.match(await p.innerText('#cloudDestination'), /\/dav\/Citeora\/$/)
  assert.match(await p.innerText('#harmonyDetails'), /条件写入.*永久删除/)
  assert.equal(await p.inputValue('#davPassword'), '')
  await click('#probeCloud')
  await p.locator('#cloudMessage:not(:empty)').waitFor()
  await p.waitForFunction(() => !document.getElementById('cloudFields').disabled)
  assert.ok(!await p.locator('#cloudMessage').evaluate(el => el.classList.contains('error')))
  assert.match(await p.innerText('#cloudMessage'), /已找到鸿蒙文库/)
  await click('#cloudAuto')
  await click('#saveCloud')
  assert.match(await p.innerText('#cloudQuestion'), /鸿蒙双向自动同步/)
  assert.match(await p.innerText('#cloudWarning'), /备份.*WebDAV[\s\S]*3 分钟/)
  assert.doesNotMatch(await p.innerText('#cloudWarning'), /Citeora-Windows-v1/)
  await shot('confirmation')
  await click('#cloudBack')
  assert.ok(!(await status()).harmonySync)
  assert.deepEqual(writes, [])
  await click('#saveCloud')
  await click('#cloudAccept')
  await p.waitForFunction(() => document.getElementById('cloudHeading').textContent.includes('鸿蒙'))
  assert.ok((await status()).auto && (await status()).harmonySync)
  assert.equal(await p.inputValue('#davPassword'), '')
  // An incoming status event must leave an unsaved form intact.
  await p.fill('#davDir', 'Unsaved folder')
  assert.ok(!await p.isChecked('#cloudAuto'))
  const first = await synchronized()
  await p.locator('#cloudHistory:not(:empty)').waitFor()
  assert.equal(await p.inputValue('#davDir'), 'Unsaved folder')
  assert.equal((await status()).remoteDir, 'Citeora')
  assert.ok(await p.isDisabled('#runCloud'))
  assert.ok(remoteTitles().includes('Windows research'))
  assert.equal(remote().items.find(i => i.title === 'Windows research').notes, 'Windows notes')
  await dismiss()
  await p.locator('.row', { hasText: 'Harmony research' }).waitFor()
  const local = (await call('state')).items.find(it => it.title === 'Harmony research')
  assert.ok(local.hasPrimaryAttachment)
  assert.equal(local.markCount, 1)
  assert.equal(local.notes, 'From the other device')
  assert.ok(local.tags.includes('mobile'))
  assert.equal(local.collectionIds.length, 1)
  // A local edit should trigger a new round well before the 3-minute timer,
  // including remote additions discovered in the same round.
  const next = remote()
  next.items.push({ id: 100, doi: '10.1000/dav-c', title: 'Another remote paper' })
  dav.files.set(catalog, encodeCatalog(next))
  await paper('Another local paper', '10.1000/dav-d')
  const second = await synchronized(first.lastSync)
  await p.locator('.row', { hasText: 'Another remote paper' }).waitFor()
  assert.ok(remoteTitles().includes('Another local paper'))
  assert.equal(new Set(remoteTitles()).size, 4)
  assert.equal(remoteTitles().length, 4)
  // The reader owns its open annotation snapshot until the very last save.
  // A remote annotation must survive an inactive reader tab being closed.
  await p.locator('.row', { hasText: 'Harmony research' }).click()
  await click('#details [data-do=pdf]')
  await p.locator('.cr-total', { hasText: '1' }).waitFor()
  const index = remote().items.findIndex(i => i.doi === local.doi)
  const original = remote().items[index].reader.annotations[0]
  const added = { ...original, id: 'two', text: 'Other device', y: .7 }
  dav.files.set(catalog, patchReaders(dav.files.get(catalog), new Map([[index, { annotations: [original, added] }]])))
  const waiting = await synchronized(second.lastSync)
  assert.match(waiting.lastMessage, /正在阅读/)
  assert.equal((await call('state')).items.find(i => i.id === local.id).markCount, 1)
  await click('.tab[data-tab=library]')
  await click('[data-do=close-tab][data-arg="' + local.id + '"]')
  // Editing blocks the timer and preserves unsaved form input.
  await p.locator('.row', { hasText: 'Harmony research' }).click()
  await click('#details [data-do=edit]')
  await p.fill('#modal [name=title]', 'Uncommitted draft')
  await delay(5600)
  assert.equal((await status()).lastSync, waiting.lastSync)
  assert.equal(await p.inputValue('#modal [name=title]'), 'Uncommitted draft')
  await dismiss()
  const merged = await synchronized(waiting.lastSync)
  assert.equal((await call('state')).items.find(i => i.id === local.id).markCount, 2)
  assert.equal(remote().items[index].reader.annotations.length, 2)
  assert.ok(remoteTitles().includes('Harmony research'))
  await cloud()
  assert.ok(await p.isChecked('#harmonySync'))
  assert.ok(await p.isChecked('#cloudAuto'))
  await click('#cloudAuto')
  await click('#saveCloud')
  await p.waitForFunction(() => document.getElementById('cloudHeading').textContent.includes('手动'))
  assert.ok(!(await status()).auto)
  const manuallyChanged = remote()
  manuallyChanged.items.find(i => i.doi === '10.1000/dav-c')._row.item.item.year = 2024
  dav.files.set(catalog, encodeCatalog(manuallyChanged))
  const beforeManual = writes.length
  await click('#runCloud')
  assert.match(await p.innerText('#cloudQuestion'), /双向同步/)
  await click('#cloudBack')
  assert.equal(writes.length, beforeManual)
  await click('#runCloud')
  await click('#cloudAccept')
  await synchronized(merged.lastSync)
  assert.equal((await call('state')).items.find(i => i.doi === '10.1000/dav-c').year, 2024)
  await dismiss()
  await click('footer [data-do=settings]')
  await p.selectOption('[name=language]', 'en')
  await p.waitForFunction(() => document.documentElement.lang === 'en')
  await dismiss()
  await cloud()
  await p.waitForFunction(() => document.getElementById('runLabel').textContent.includes('HarmonyOS'))
  assert.match(await p.innerText('#cloudHistory'), /Received 1/)
  await click('#probeCloud')
  await p.locator('#cloudMessage', { hasText: 'HarmonyOS library found' }).waitFor()
  await shot('english')
  assert.doesNotMatch(await p.innerText('#modal'), /[\u3400-\u9fff]/)
  await click('#cloudAuto')
  await click('#saveCloud')
  assert.match(await p.innerText('#cloudAccept'), /Save and sync now/)
  assert.doesNotMatch(await p.innerText('#modal'), /[\u3400-\u9fff]/)
  await click('#cloudBack')
  await click('#windowsSync')
  assert.ok(!await p.isChecked('#cloudAuto'))
  assert.match(await p.innerText('#cloudDestination'), /Citeora-Windows-v1/)
  await click('#folderMode')
  assert.ok(!await p.isVisible('#harmonySync'))
  await dismiss()
  assert.ok((await status()).harmonySync)
  assert.equal((await status()).auto, false)
  assert.equal(writes.filter(name => name.includes('Citeora-Windows-v1')).length, 0)
  assert.deepEqual(errors, [])
  console.log('PASS opt-in, target choice, automatic and manual sync, pending editor and reader changes, English UI')
}

run().catch(async error => {
  console.error(error)
  process.exitCode = 1
  if (p && !p.isClosed()) await p.screenshot({ path: path.join(root, 'error.png'), scale: 'css' }).catch(() => {})
}).finally(async () => {
  if (app) await app.close().catch(() => {})
  if (dav) await dav.close()
})
